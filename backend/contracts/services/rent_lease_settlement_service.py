"""Settle a rent/lease contract in one step: deposit refund + close or cancel.

The contract page used to need three trips (deposits page for the refund,
lifecycle endpoint for close/cancel, and nothing at all for the unused rent
months). This service does it together, atomically, so a closed or cancelled
contract is left with nothing to collect:

* months nobody will use (after the return, or all of them when the goods
  never went out) are cancelled;
* rent already earned but unpaid must be collected first, or explicitly
  waived by the operator;
* the refundable deposit (after an optional damage deduction) is paid out;
* the contract moves to CLOSED (goods back) or CANCELLED.

Stock never moves here: goods still with the customer block the settlement,
because stock only comes back through the delivery return.
"""
from __future__ import annotations

from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from contracts.services.rent_lease_billing_service import (
    MONEY_ZERO,
    build_deposit_settlement,
    calculate_rent_lease_overstay_preview,
    is_first_billing_month,
    q2,
    record_damage_deduction,
    record_deposit_refund,
)
from subscriptions.models import (
    AuditLog,
    DeliveryStatus,
    InspectionStatus,
    PlanType,
    PossessionStatus,
    ProductPossession,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    RentLeaseDemandType,
    RentLeaseDepositTransaction,
    RentLeaseDepositTransactionStatus,
    RentLeaseDepositTransactionType,
    RentLeaseReturnInspection,
    Subscription,
    SubscriptionDelivery,
    SubscriptionStatus,
)
from subscriptions.services.audit_service import log_audit

ACTION_CLOSE = "CLOSE"
ACTION_CANCEL = "CANCEL"

# Goods are with the customer (or on the way) — stock has not come back.
GOODS_OUT_DELIVERY_STATUSES = {
    DeliveryStatus.DISPATCHED,
    DeliveryStatus.OUT_FOR_DELIVERY,
    DeliveryStatus.DELIVERED,
    DeliveryStatus.RETURN_REQUESTED,
}
# Goods went out at some point.
GOODS_WENT_OUT_STATUSES = GOODS_OUT_DELIVERY_STATUSES | {DeliveryStatus.RETURNED}

CLOSABLE_STATUSES = {SubscriptionStatus.RETURNED, SubscriptionStatus.COMPLETED}
# The contract itself says the goods are out, whatever the delivery rows say.
GOODS_OUT_CONTRACT_STATUSES = {SubscriptionStatus.HANDED_OVER, SubscriptionStatus.RETURN_PENDING}
TERMINAL_STATUSES = {SubscriptionStatus.CLOSED, SubscriptionStatus.CANCELLED}
CANCEL_BLOCKED_STATUSES = TERMINAL_STATUSES | {SubscriptionStatus.WON, SubscriptionStatus.COMPLETED}

OPEN_DEMAND_STATUSES = [
    RentLeaseDemandStatus.PENDING,
    RentLeaseDemandStatus.OVERDUE,
    RentLeaseDemandStatus.DRY_RUN,
    RentLeaseDemandStatus.PARTIAL,
]
MONTHLY_TYPES = [RentLeaseDemandType.RENT_MONTHLY, RentLeaseDemandType.LEASE_MONTHLY]


def _money(value) -> str:
    return f"{q2(value or MONEY_ZERO):.2f}"


def _goods_state(subscription: Subscription) -> tuple[bool, bool, str | None, object]:
    """(goods_with_customer, goods_went_out, blocking_delivery_ref, returned_on)."""
    deliveries = list(
        SubscriptionDelivery.objects.filter(subscription=subscription).order_by("-id")
    )
    out = next((d for d in deliveries if d.status in GOODS_OUT_DELIVERY_STATUSES), None)
    went_out = any(d.status in GOODS_WENT_OUT_STATUSES for d in deliveries)
    returned_at = max((d.returned_at for d in deliveries if d.returned_at), default=None)
    returned_on = timezone.localdate(returned_at) if returned_at else None

    possession = ProductPossession.objects.filter(subscription=subscription).first()
    possession_out = bool(
        possession is not None
        and subscription.status not in (CLOSABLE_STATUSES | TERMINAL_STATUSES)
        and possession.status
        in {
            PossessionStatus.WITH_CUSTOMER,
            PossessionStatus.RETURN_DUE,
            PossessionStatus.UNDER_INSPECTION,
        }
    )
    possession_went_out = bool(
        possession is not None
        and (
            possession.handover_date is not None
            or possession.actual_return_date is not None
            or possession.status
            in {
                PossessionStatus.WITH_CUSTOMER,
                PossessionStatus.RETURN_DUE,
                PossessionStatus.UNDER_INSPECTION,
                PossessionStatus.RETURNED,
                PossessionStatus.CLOSED,
            }
        )
    )
    if returned_on is None and possession is not None and possession.actual_return_date is not None:
        returned_on = possession.actual_return_date

    inspection = (
        RentLeaseReturnInspection.objects.filter(
            subscription=subscription,
            status__in=[InspectionStatus.COMPLETED, InspectionStatus.APPROVED],
        )
        .order_by("-id")
        .first()
    )
    if returned_on is None and inspection is not None and inspection.inspection_date is not None:
        returned_on = inspection.inspection_date

    ref = None
    if out is not None:
        ref = f"delivery {getattr(out, 'delivery_reference', '') or f'DEL-{out.id}'} ({out.status})"
    elif subscription.status in GOODS_OUT_CONTRACT_STATUSES:
        ref = f"contract is {subscription.status}"
    elif possession_out and possession is not None:
        ref = f"possession is {possession.status}"

    with_customer = ref is not None
    any_went_out = (
        went_out
        or with_customer
        or possession_went_out
        or (inspection is not None)
        or (subscription.status in CLOSABLE_STATUSES)
    )
    return with_customer, any_went_out, ref, returned_on


def _split_open_demands(subscription: Subscription, *, went_out: bool, returned_on):
    """Open monthly demands split into (not owed → cancel, earned & unpaid).

    Under the minimum 1-month rental policy, once goods leave the shop even for
    1 day, 2 days, or 1 week, Month 1 is never treated as unused/cancellable.
    """
    open_demands = list(
        RentLeaseBillingDemand.objects.select_for_update()
        .filter(subscription=subscription, demand_type__in=MONTHLY_TYPES, status__in=OPEN_DEMAND_STATUSES)
        .order_by("billing_period_start", "id")
    )
    cutoff = returned_on or timezone.localdate()
    to_cancel, earned = [], []
    for demand in open_demands:
        untouched = q2(demand.collected_amount or MONEY_ZERO) <= MONEY_ZERO
        if went_out and is_first_billing_month(demand, subscription):
            earned.append(demand)
            continue
        not_used = (not went_out) or (
            demand.billing_period_start is not None and demand.billing_period_start > cutoff
        )
        (to_cancel if untouched and not_used else earned).append(demand)
    return to_cancel, earned


def _balance(demand) -> Decimal:
    return q2(max(q2(demand.amount or MONEY_ZERO) - q2(demand.collected_amount or MONEY_ZERO), MONEY_ZERO))


def _open_refund_approval_id(subscription: Subscription) -> int | None:
    return (
        RentLeaseDepositTransaction.objects.filter(
            subscription=subscription,
            transaction_type=RentLeaseDepositTransactionType.REFUND_APPROVED,
            status=RentLeaseDepositTransactionStatus.ACTIVE,
        )
        .order_by("-id")
        .values_list("id", flat=True)
        .first()
    )


def _deposit_demand(subscription: Subscription):
    return RentLeaseBillingDemand.objects.filter(
        subscription=subscription, demand_type=RentLeaseDemandType.SECURITY_DEPOSIT
    ).first()


def build_settlement_preview(subscription: Subscription) -> dict:
    """What settling this contract would do. Read-only."""
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        return {"applicable": False, "reason": "Only rent and lease contracts are settled here."}

    with_customer, went_out, blocking_ref, returned_on = _goods_state(subscription)
    with transaction.atomic():
        to_cancel, earned = _split_open_demands(subscription, went_out=went_out, returned_on=returned_on)
    deposit = _deposit_demand(subscription)
    refundable = q2(deposit.refundable_amount if deposit else MONEY_ZERO)
    status = subscription.status

    allowed = []
    blockers = []
    if status in TERMINAL_STATUSES:
        blockers.append(f"Contract is already {status}.")
    elif with_customer:
        blockers.append(
            f"The product is still with the customer — {blocking_ref}. "
            "Record the return (delivery RETURNED / return inspection) first so stock comes back."
        )
    else:
        if status in CLOSABLE_STATUSES:
            allowed.append(ACTION_CLOSE)
        elif went_out and status not in CANCEL_BLOCKED_STATUSES:
            blockers.append(
                f"Goods went out and were returned on delivery, but contract status is still {status}. "
                "Approve the return inspection first so the contract moves to RETURNED before closing."
            )
        if status not in CANCEL_BLOCKED_STATUSES and not went_out:
            allowed.append(ACTION_CANCEL)
        if not allowed and not blockers:
            blockers.append(f"A contract in status {status} cannot be closed or cancelled here.")

    cancelled_ids = {d.id for d in to_cancel}
    active_billed_months = (
        RentLeaseBillingDemand.objects.filter(
            subscription=subscription,
            demand_type__in=MONTHLY_TYPES,
        )
        .exclude(status__in=[RentLeaseDemandStatus.CANCELLED])
        .exclude(id__in=cancelled_ids)
        .count()
    )
    rental_days_used = None
    if went_out and subscription.start_date:
        end_ref = returned_on or timezone.localdate()
        rental_days_used = max((end_ref - subscription.start_date).days + 1, 1)
    minimum_one_month_applied = bool(
        went_out and rental_days_used is not None and rental_days_used < 30
    )

    unpaid_total = q2(sum((_balance(d) for d in earned), MONEY_ZERO))
    overstay_preview = calculate_rent_lease_overstay_preview(subscription=subscription)
    net_uncharged_overstay = q2(Decimal(str(overstay_preview.get("net_chargeable_amount") or "0.00")))
    total_charges_due = q2(unpaid_total + net_uncharged_overstay)
    projected_refund_after_overstay = q2(max(refundable - net_uncharged_overstay, MONEY_ZERO))
    customer_shortfall = q2(max(total_charges_due - refundable, MONEY_ZERO))
    cust = getattr(subscription, "customer", None)
    cust_user = getattr(cust, "user", None) if (cust is not None and getattr(cust, "user_id", None)) else None

    return {
        "applicable": True,
        "contract_number": getattr(subscription, "subscription_number", None) or f"SUB-{subscription.pk}",
        "plan_type": subscription.plan_type,
        "customer_id": subscription.customer_id,
        "customer_name": getattr(cust, "name", "") or "",
        "customer_phone": getattr(cust, "phone", "") or "",
        "customer_email": (getattr(cust_user, "email", "") or "").strip() if cust_user is not None else "",
        "status": status,
        "allowed_actions": allowed,
        "recommended_action": allowed[0] if allowed else None,
        "blockers": blockers,
        "goods_with_customer": with_customer,
        "goods_went_out": went_out,
        "returned_on": returned_on.isoformat() if returned_on else None,
        "contract_tenure_months": int(subscription.tenure_months or 0),
        "monthly_rent_amount": _money(subscription.monthly_amount),
        "months_billed_count": active_billed_months,
        "rental_days_used": rental_days_used,
        "minimum_one_month_applied": minimum_one_month_applied,
        "months_to_cancel": len(to_cancel),
        "months_to_cancel_amount": _money(sum((_balance(d) for d in to_cancel), MONEY_ZERO)),
        "unpaid_rent_months": [
            {
                "demand_id": d.id,
                "reference_key": d.reference_key,
                "period_start": d.billing_period_start.isoformat() if d.billing_period_start else None,
                "amount": _money(d.amount),
                "collected": _money(d.collected_amount),
                "balance": _money(_balance(d)),
                "is_first_month": is_first_billing_month(d, subscription),
            }
            for d in earned
        ],
        "unpaid_rent_amount": _money(unpaid_total),
        "net_uncharged_overstay": _money(net_uncharged_overstay),
        "total_charges_due": _money(total_charges_due),
        "projected_refund_after_overstay": _money(projected_refund_after_overstay),
        "customer_shortfall": _money(customer_shortfall),
        "deposit_refundable": _money(refundable),
        "deposit_held": _money(deposit.held_amount if deposit else MONEY_ZERO),
        "deposit_settlement": build_deposit_settlement(subscription),
        "overstay": overstay_preview,
    }


@transaction.atomic
def settle_rent_lease_contract(
    *,
    subscription_id: int,
    action: str,
    performed_by,
    reason: str = "",
    waive_unpaid_rent: bool = False,
    deduction_amount=None,
    deduction_reason: str = "",
    finance_account_id=None,
    payment_method: str = "CASH",
    payment_date=None,
    reference_no: str = "",
) -> dict:
    """Refund the deposit, clear what is not owed, and close or cancel."""
    if not performed_by:
        raise ValidationError("performed_by is required.")
    action = (action or "").strip().upper()
    subscription = Subscription.objects.select_for_update(of=("self",)).get(pk=subscription_id)
    preview = build_settlement_preview(subscription)
    if not preview.get("applicable"):
        raise ValidationError({"detail": preview.get("reason")})
    if preview["blockers"]:
        raise ValidationError({"detail": " ".join(preview["blockers"])})
    if action not in preview["allowed_actions"]:
        raise ValidationError(
            {"action": f"{action or 'No action'} is not allowed now. Allowed: {', '.join(preview['allowed_actions'])}."}
        )
    reason = (reason or "").strip()
    if action == ACTION_CANCEL and not reason:
        raise ValidationError({"reason": "A reason is required to cancel the contract."})

    # 1. Rent: cancel months nobody used; earned-but-unpaid must be paid or waived.
    _, went_out, _, returned_on = _goods_state(subscription)
    to_cancel, earned = _split_open_demands(subscription, went_out=went_out, returned_on=returned_on)
    unpaid = q2(sum((_balance(d) for d in earned), MONEY_ZERO))
    if unpaid > MONEY_ZERO and not waive_unpaid_rent:
        raise ValidationError(
            {
                "waive_unpaid_rent": (
                    f"₹{unpaid:.2f} rent is still unpaid for months already used. "
                    "Collect it first, or tick 'waive unpaid rent' to write it off."
                )
            }
        )
    cancel_tag = "CONTRACT_CANCELLED" if action == ACTION_CANCEL else "CONTRACT_CLOSED"
    for demand in to_cancel:
        demand.status = RentLeaseDemandStatus.CANCELLED
        demand.metadata = {**(demand.metadata or {}), "cancelled_reason": cancel_tag}
        demand.save(update_fields=["status", "metadata", "updated_at"])
    for demand in earned:
        demand.status = RentLeaseDemandStatus.WAIVED
        demand.metadata = {
            **(demand.metadata or {}),
            "waived_reason": "SETTLEMENT_WAIVER",
            "waived_amount": _money(_balance(demand)),
            "waived_by_id": getattr(performed_by, "pk", None),
        }
        demand.save(update_fields=["status", "metadata", "updated_at"])

    # 2. Deposit: optional deduction, then pay out whatever is refundable.
    deduction = q2(Decimal(str(deduction_amount or "0") or "0"))
    if deduction > MONEY_ZERO:
        record_damage_deduction(
            subscription=subscription,
            amount=deduction,
            reason=(deduction_reason or "").strip(),
            performed_by=performed_by,
        )
    deposit = _deposit_demand(subscription)
    refund = q2(deposit.refundable_amount if deposit else MONEY_ZERO)
    refund_tx = None
    if refund > MONEY_ZERO:
        if not finance_account_id:
            raise ValidationError(
                {"finance_account_id": f"Pick the Cash/Bank account the ₹{refund:.2f} deposit refund is paid from."}
            )
        demand = record_deposit_refund(
            subscription=subscription,
            amount=refund,
            performed_by=performed_by,
            approval_transaction_id=_open_refund_approval_id(subscription),
            reference_no=reference_no,
            finance_account_id=finance_account_id,
            payment_method=payment_method or "CASH",
            payment_date=payment_date,
            idempotency_key=f"SETTLE-{subscription.pk}-{action}",
        )
        refund_tx = getattr(demand, "_deposit_source_transaction", None)

    # 3. Contract status.
    previous_status = subscription.status
    if action == ACTION_CLOSE:
        from contracts.services.contract_lifecycle_service import close_contract

        close_contract(subscription=subscription, performed_by=performed_by)
    else:
        from contracts.services.operational_cancellation_service import cancel_subscription

        cancel_subscription(
            subscription_id=subscription.pk,
            actor=performed_by,
            reason=reason,
            internal_note="Settled from the contract page (deposit refund + cancel).",
            force_after_activation=True,
        )
    subscription.refresh_from_db()

    result = {
        "action": action,
        "previous_status": previous_status,
        "status": subscription.status,
        "cancelled_demand_ids": [d.id for d in to_cancel],
        "waived_demand_ids": [d.id for d in earned],
        "waived_rent_amount": _money(unpaid),
        "deposit_deducted": _money(deduction),
        "deposit_refunded": _money(refund),
        "refund_reference": getattr(refund_tx, "transaction_number", "") or "",
    }
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={"event": "RENT_LEASE_CONTRACT_SETTLED", "reason": reason[:300], **result},
    )
    return result
