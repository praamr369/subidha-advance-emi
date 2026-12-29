"""Live rent/lease billing, deposit demand, and deposit workflow services."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.db.models import Sum
from django.utils import timezone

from accounting.services.non_gst_document_service import build_non_gst_snapshot
from subscriptions.models import (
    AuditLog,
    ContractRefundStatus,
    LeaseSubscriptionProfile,
    MONEY_ZERO,
    PlanType,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    RentLeaseDemandType,
    RentLeaseDepositTransaction,
    RentLeaseDepositTransactionType,
    RentSubscriptionProfile,
    Subscription,
    SubscriptionStatus,
    q2,
)
from subscriptions.services.audit_service import log_audit


@dataclass(frozen=True)
class DepositSnapshot:
    deposit_amount: Decimal
    collected_amount: Decimal
    held_amount: Decimal
    refundable_amount: Decimal
    deducted_amount: Decimal
    refunded_amount: Decimal
    refund_status: str


def _add_months(anchor: date, months: int) -> date:
    if months == 0:
        return anchor
    year = anchor.year + (anchor.month - 1 + months) // 12
    month = (anchor.month - 1 + months) % 12 + 1
    day = min(anchor.day, 28)
    return date(year, month, day)


def _active_rent_lease_subscriptions():
    return Subscription.objects.select_related("customer", "product").filter(
        plan_type__in=[PlanType.RENT, PlanType.LEASE],
        status__in=[SubscriptionStatus.ACTIVE, SubscriptionStatus.APPROVED, SubscriptionStatus.PENDING_APPROVAL],
    )


def _monthly_reference_key(subscription: Subscription, period_start: date) -> str:
    bucket = period_start.strftime("%Y%m")
    return f"RL-{subscription.id}-{subscription.plan_type}-M-{bucket}"


def _deposit_reference_key(subscription: Subscription) -> str:
    return f"RL-{subscription.id}-{subscription.plan_type}-DEPOSIT"


def _monthly_demand_type(subscription: Subscription) -> str:
    return (
        RentLeaseDemandType.RENT_MONTHLY
        if subscription.plan_type == PlanType.RENT
        else RentLeaseDemandType.LEASE_MONTHLY
    )


def _demand_tax_snapshot(*, subscription: Subscription, document_date: date, document_type: str) -> dict:
    return build_non_gst_snapshot(
        document_type=document_type,
        document_date=document_date,
        party_type="CUSTOMER",
        party_id=subscription.customer_id,
        product_id=subscription.product_id,
    )


def _normal_reference(value: str | None) -> str:
    return (value or "").strip().upper()


def _normal_method(value: str | None) -> str:
    return (value or "CASH").strip().upper()


def _payment_date(value):
    if not value:
        return timezone.localdate()
    if isinstance(value, str):
        from datetime import date as _date

        try:
            return _date.fromisoformat(value.strip())
        except ValueError as exc:
            raise ValidationError({"payment_date": "Invalid payment date. Use YYYY-MM-DD format."}) from exc
    return value


def _find_existing_deposit_source(
    *,
    subscription: Subscription,
    transaction_type: str,
    amount_q: Decimal,
    payment_method: str,
    finance_account_id,
    transaction_date,
    reference_no: str = "",
    idempotency_key: str = "",
    demand_id=None,
) -> RentLeaseDepositTransaction | None:
    normalized_reference = _normal_reference(reference_no)
    normalized_idempotency = (idempotency_key or "").strip()
    if not normalized_reference and not normalized_idempotency:
        return None

    qs = RentLeaseDepositTransaction.objects.select_related("demand", "subscription").filter(
        status="ACTIVE",
        transaction_type=transaction_type,
    )
    existing = None
    if normalized_idempotency:
        existing = qs.filter(idempotency_key=normalized_idempotency).first()
    if existing is None and normalized_reference:
        existing = qs.filter(external_reference_no=normalized_reference).first()
    if existing is None:
        return None

    errors = {}
    if existing.subscription_id != subscription.id:
        errors["subscription"] = "Existing deposit source evidence belongs to another subscription."
    if existing.plan_type != subscription.plan_type:
        errors["plan_type"] = "Existing deposit source evidence has a different plan type."
    if q2(existing.amount) != amount_q:
        errors["amount"] = "Existing deposit source evidence has a different amount."
    if existing.payment_method != payment_method:
        errors["payment_method"] = "Existing deposit source evidence has a different payment method."
    if finance_account_id and existing.finance_account_id != int(finance_account_id):
        errors["finance_account"] = "Existing deposit source evidence has a different finance account."
    if transaction_date and existing.transaction_date != transaction_date:
        errors["transaction_date"] = "Existing deposit source evidence has a different transaction date."
    if demand_id is not None and existing.demand_id != int(demand_id):
        errors["demand"] = "Existing deposit source evidence belongs to another demand."
    if errors:
        raise ValidationError(errors)
    return existing


@transaction.atomic
def ensure_security_deposit_demand(*, subscription: Subscription, performed_by=None) -> RentLeaseBillingDemand:
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError("Security deposit demands are only supported for RENT/LEASE contracts.")

    profile = (
        getattr(subscription, "rent_profile", None)
        if subscription.plan_type == PlanType.RENT
        else getattr(subscription, "lease_profile", None)
    )
    if not profile:
        try:
            if subscription.plan_type == PlanType.RENT:
                from contracts.models import RentSubscriptionProfile
                profile = RentSubscriptionProfile.objects.filter(subscription_id=subscription.id).first()
            else:
                from contracts.models import LeaseSubscriptionProfile
                profile = LeaseSubscriptionProfile.objects.filter(subscription_id=subscription.id).first()
        except Exception:
            profile = None

    deposit_amount = q2(Decimal(str(getattr(profile, "security_deposit_amount", None) or MONEY_ZERO)))
    if deposit_amount == MONEY_ZERO:
        try:
            items_dep = sum((it.security_deposit_amount or MONEY_ZERO) for it in subscription.contract_items.exclude(status="CLOSED"))
            if items_dep > MONEY_ZERO:
                deposit_amount = q2(items_dep)
                if profile:
                    profile.security_deposit_amount = deposit_amount
                    profile.refundable_security_deposit = deposit_amount
                    profile.save(update_fields=["security_deposit_amount", "refundable_security_deposit"])
        except Exception:
            pass

    due_date = subscription.start_date or timezone.localdate()
    snap = subscription.pricing_snapshot or {}
    if isinstance(snap, dict):
        deposit_due_date_str = snap.get("deposit_due_date")
        buffer_days = snap.get("deposit_buffer_days")
        if deposit_due_date_str:
            try:
                from datetime import date as _dt
                due_date = _dt.fromisoformat(str(deposit_due_date_str))
            except Exception:
                pass
        elif buffer_days and int(buffer_days) > 0:
            created_base = subscription.created_at.date() if subscription.created_at else timezone.localdate()
            from datetime import timedelta
            due_date = (subscription.start_date or created_base) + timedelta(days=int(buffer_days))
        else:
            # Full upfront: due at creation or contract start date, whichever is earlier
            created_base = subscription.created_at.date() if subscription.created_at else timezone.localdate()
            due_date = min(created_base, subscription.start_date or created_base)

    demand, created = RentLeaseBillingDemand.objects.get_or_create(
        reference_key=_deposit_reference_key(subscription),
        defaults={
            "subscription": subscription,
            "demand_type": RentLeaseDemandType.SECURITY_DEPOSIT,
            "status": RentLeaseDemandStatus.PENDING,
            "due_date": due_date,
            "amount": deposit_amount,
            "collected_amount": MONEY_ZERO,
            "held_amount": MONEY_ZERO,
            "refundable_amount": deposit_amount,
            "deducted_amount": MONEY_ZERO,
            "metadata": {
                "contract_number": subscription.subscription_number,
                "customer_id": subscription.customer_id,
                "product_id": subscription.product_id,
                "security_deposit_percent": str(getattr(profile, "security_deposit_percent", "20.00")),
                "deposit_payment_option": snap.get("deposit_payment_option", "FULL"),
                "deposit_buffer_days": snap.get("deposit_buffer_days", 30),
            },
            "tax_profile_snapshot": _demand_tax_snapshot(
                subscription=subscription,
                document_date=subscription.start_date or timezone.localdate(),
                document_type="NON_GST_DEPOSIT_RECEIPT",
            ),
        },
    )
    if not created and demand.due_date != due_date and demand.collected_amount <= MONEY_ZERO:
        demand.due_date = due_date
        demand.save(update_fields=["due_date", "updated_at"])

    if created:
        RentLeaseDepositTransaction.objects.create(
            subscription=subscription,
            demand=demand,
            transaction_type=RentLeaseDepositTransactionType.DEMAND_CREATED,
            amount=deposit_amount,
            performed_by=performed_by,
            metadata={"reference_key": demand.reference_key},
        )
        log_audit(
            action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
            instance=subscription,
            performed_by=performed_by,
            metadata={
                "event": "RENT_LEASE_DEPOSIT_DEMAND_CREATED",
                "reference_key": demand.reference_key,
                "amount": str(deposit_amount),
            },
        )
    return demand


@transaction.atomic
def rebase_rent_lease_schedule(
    *, subscription: Subscription, start_date: date, deposit_due_date: date | None = None, performed_by=None
) -> dict:
    """Move a rent/lease contract's whole schedule onto a new start date.

    ``generate_monthly_demands_for_subscription`` keys rows by billing period,
    so simply regenerating after changing the start date LEAVES THE OLD ROWS
    BEHIND and adds a second, overlapping schedule. Rebasing clears the
    uncollected rows first so the ledger matches the contract.

    Rows that carry money are never moved or deleted: if anything has been
    collected against a monthly demand, the schedule is frozen and the caller is
    told why, because silently re-dating collected periods would break the
    payment-to-period audit trail.
    """
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError("Only RENT/LEASE contracts have a rent schedule.")

    monthly_type = _monthly_demand_type(subscription)
    monthly_qs = RentLeaseBillingDemand.objects.filter(
        subscription=subscription, demand_type=monthly_type
    )
    collected = monthly_qs.filter(collected_amount__gt=MONEY_ZERO)
    if collected.exists():
        raise ValidationError(
            {
                "start_date": (
                    "This schedule already has collected rent, so its dates cannot be "
                    f"moved ({collected.count()} collected row(s)). Reverse or refund "
                    "those collections first if the start date is genuinely wrong."
                )
            }
        )

    removed = monthly_qs.count()
    monthly_qs.delete()

    previous_start = subscription.start_date
    subscription.start_date = start_date
    subscription.save(update_fields=["start_date"])

    # The deposit is due upfront (on contract creation / activation / today).
    # If uncollected, ensure its due date does not fall after the new rent start date.
    deposit = RentLeaseBillingDemand.objects.filter(
        subscription=subscription,
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
        collected_amount__lte=MONEY_ZERO,
    ).first()
    if deposit is not None:
        target_dep_date = deposit_due_date or min(deposit.due_date or start_date, start_date)
        if deposit.due_date != target_dep_date:
            deposit.due_date = target_dep_date
            deposit.save(update_fields=["due_date", "updated_at"])
        if isinstance(subscription.pricing_snapshot, dict):
            subscription.pricing_snapshot["deposit_due_date"] = target_dep_date.isoformat()
            subscription.save(update_fields=["pricing_snapshot"])

    result = generate_monthly_demands_for_subscription(
        subscription=subscription,
        generate_full_schedule=True,
        performed_by=performed_by,
    )

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "RENT_LEASE_SCHEDULE_REBASED",
            "previous_start_date": previous_start.isoformat() if previous_start else None,
            "new_start_date": start_date.isoformat(),
            "removed_demand_count": removed,
            "created_demand_count": result.get("created_count", 0),
        },
    )
    result["removed_count"] = removed
    result["start_date"] = start_date.isoformat()
    return result


def is_first_billing_month(demand: RentLeaseBillingDemand, subscription: Subscription) -> bool:
    """Return True if *demand* represents Month 1 of *subscription*.

    Under the minimum 1-month rental policy, once goods leave the shop even
    for 1 day, 2 days, or 1 week, Month 1 must never be auto-cancelled.
    """
    meta = demand.metadata or {}
    if meta.get("billing_month_number") == 1:
        return True
    if subscription.start_date is not None and demand.billing_period_start == subscription.start_date:
        return True
    return False


@transaction.atomic
def ensure_minimum_first_month_demand(
    *, subscription: Subscription, performed_by=None
) -> RentLeaseBillingDemand | None:
    """Guarantee Month 1 rent/lease demand exists and is active once goods go out.

    Covers short-term rentals (1 day / 2 days / 1 week) and contracts whose
    ``start_date`` was set in the future at creation time.
    """
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        return None
    if int(subscription.tenure_months or 0) <= 0:
        return None
    amount = q2(Decimal(str(subscription.monthly_amount or MONEY_ZERO)))
    if amount <= MONEY_ZERO:
        return None

    ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    period_start = subscription.start_date or timezone.localdate()
    period_end = _add_months(period_start, 1)
    reference_key = _monthly_reference_key(subscription, period_start)
    demand, created = RentLeaseBillingDemand.objects.get_or_create(
        reference_key=reference_key,
        defaults={
            "subscription": subscription,
            "demand_type": _monthly_demand_type(subscription),
            "status": RentLeaseDemandStatus.PENDING,
            "billing_period_start": period_start,
            "billing_period_end": period_end,
            "due_date": period_start,
            "amount": amount,
            "metadata": {
                "billing_month_number": 1,
                "contract_number": subscription.subscription_number,
                "customer_id": subscription.customer_id,
                "product_id": subscription.product_id,
                "minimum_one_month_rule": True,
            },
            "tax_profile_snapshot": _demand_tax_snapshot(
                subscription=subscription,
                document_date=period_start,
                document_type="NON_GST_RENT_RECEIPT"
                if subscription.plan_type == PlanType.RENT
                else "NON_GST_LEASE_RECEIPT",
            ),
        },
    )
    if not created and demand.status == RentLeaseDemandStatus.CANCELLED and q2(demand.collected_amount or MONEY_ZERO) <= MONEY_ZERO:
        meta = dict(demand.metadata or {})
        meta.pop("cancelled_reason", None)
        meta["reactivated_reason"] = "MINIMUM_ONE_MONTH_RENT_POLICY"
        demand.status = RentLeaseDemandStatus.PENDING
        demand.amount = amount
        demand.metadata = meta
        demand.save(update_fields=["status", "amount", "metadata", "updated_at"])
    recalculate_rent_lease_demand_statuses(subscription=subscription)
    demand.refresh_from_db()
    return demand


@transaction.atomic
def generate_monthly_demands_for_subscription(
    *,
    subscription: Subscription,
    through_date: date | None = None,
    generate_full_schedule: bool = False,
    reactivate_shortened: bool = False,
    performed_by=None,
) -> dict:
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError("Monthly rent/lease demands are only supported for RENT/LEASE contracts.")

    ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    through = through_date or timezone.localdate()
    start_date = subscription.start_date or through
    tenure = max(int(subscription.tenure_months or 0), 0)
    amount = q2(Decimal(str(subscription.monthly_amount or MONEY_ZERO)))
    created_count = 0

    for month_idx in range(tenure):
        period_start = _add_months(start_date, month_idx)
        if not generate_full_schedule and period_start > through:
            break
        period_end = _add_months(period_start, 1)
        due_date = period_start
        reference_key = _monthly_reference_key(subscription, period_start)

        demand, created = RentLeaseBillingDemand.objects.get_or_create(
            reference_key=reference_key,
            defaults={
                "subscription": subscription,
                "demand_type": _monthly_demand_type(subscription),
                "status": RentLeaseDemandStatus.PENDING,
                "billing_period_start": period_start,
                "billing_period_end": period_end,
                "due_date": due_date,
                "amount": amount,
                "metadata": {
                    "billing_month_number": month_idx + 1,
                    "contract_number": subscription.subscription_number,
                    "customer_id": subscription.customer_id,
                    "product_id": subscription.product_id,
                },
                "tax_profile_snapshot": _demand_tax_snapshot(
                    subscription=subscription,
                    document_date=due_date,
                    document_type="NON_GST_RENT_RECEIPT"
                    if subscription.plan_type == PlanType.RENT
                    else "NON_GST_LEASE_RECEIPT",
                ),
            },
        )
        if (
            not created
            and reactivate_shortened
            and demand.status == RentLeaseDemandStatus.CANCELLED
            and (demand.metadata or {}).get("cancelled_reason") == "CONTRACT_TENURE_SHORTENED"
        ):
            meta = dict(demand.metadata or {})
            meta.pop("cancelled_reason", None)
            meta["reactivated_reason"] = "CONTRACT_TENURE_EXTENDED"
            demand.status = RentLeaseDemandStatus.PENDING
            demand.amount = amount
            demand.metadata = meta
            demand.save(update_fields=["status", "amount", "metadata", "updated_at"])
            created_count += 1
        if created:
            created_count += 1
            log_audit(
                action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
                instance=subscription,
                performed_by=performed_by,
                metadata={
                    "event": "RENT_LEASE_MONTHLY_DEMAND_CREATED",
                    "reference_key": demand.reference_key,
                    "billing_period_start": period_start.isoformat(),
                    "amount": str(amount),
                },
            )
    recalculate_rent_lease_demand_statuses(subscription=subscription)
    return {"subscription_id": subscription.id, "created_count": created_count}


@transaction.atomic
def generate_rent_lease_demands(*, through_date: date | None = None, performed_by=None) -> dict:
    created = 0
    for subscription in _active_rent_lease_subscriptions():
        result = generate_monthly_demands_for_subscription(
            subscription=subscription,
            through_date=through_date,
            performed_by=performed_by,
        )
        created += int(result["created_count"])
    return {"created_count": created}


@transaction.atomic
def recalculate_rent_lease_demand_statuses(*, subscription: Subscription) -> None:
    today = timezone.localdate()
    monthly_qs = (
        RentLeaseBillingDemand.objects.filter(
            subscription=subscription,
            demand_type__in=[RentLeaseDemandType.RENT_MONTHLY, RentLeaseDemandType.LEASE_MONTHLY],
        )
        .exclude(status__in=[RentLeaseDemandStatus.CANCELLED, RentLeaseDemandStatus.WAIVED])
    )
    for demand in monthly_qs:
        if demand.collected_amount >= demand.amount:
            demand.status = RentLeaseDemandStatus.PAID
        elif demand.collected_amount > MONEY_ZERO:
            demand.status = RentLeaseDemandStatus.PARTIAL
        elif demand.due_date < today:
            demand.status = RentLeaseDemandStatus.OVERDUE
        else:
            demand.status = RentLeaseDemandStatus.PENDING
        if not demand.tax_profile_snapshot:
            demand.tax_profile_snapshot = _demand_tax_snapshot(
                subscription=subscription,
                document_date=demand.due_date,
                document_type="NON_GST_RENT_RECEIPT"
                if demand.demand_type == RentLeaseDemandType.RENT_MONTHLY
                else "NON_GST_LEASE_RECEIPT",
            )
            demand.save(update_fields=["status", "tax_profile_snapshot", "updated_at"])
        else:
            demand.save(update_fields=["status", "updated_at"])


@transaction.atomic
def collect_security_deposit(
    *, subscription: Subscription, amount: Decimal, performed_by=None, reference_no: str = ""
) -> RentLeaseBillingDemand:
    demand = ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    amount_q = q2(Decimal(str(amount or MONEY_ZERO)))
    if amount_q <= MONEY_ZERO:
        raise ValidationError({"amount": "Collected deposit amount must be greater than zero."})
    outstanding = q2(demand.amount - demand.collected_amount)
    if amount_q > outstanding:
        raise ValidationError({"amount": "Collected amount exceeds deposit outstanding balance."})

    demand.collected_amount = q2(demand.collected_amount + amount_q)
    demand.held_amount = demand.collected_amount
    demand.refundable_amount = q2(max(demand.collected_amount - demand.deducted_amount, MONEY_ZERO))
    demand.status = (
        RentLeaseDemandStatus.PAID
        if demand.collected_amount >= demand.amount
        else RentLeaseDemandStatus.PARTIAL
    )
    if not demand.tax_profile_snapshot:
        demand.tax_profile_snapshot = _demand_tax_snapshot(
            subscription=subscription,
            document_date=demand.due_date,
            document_type="NON_GST_DEPOSIT_RECEIPT",
        )
    demand.save(update_fields=["collected_amount", "held_amount", "refundable_amount", "status", "tax_profile_snapshot", "updated_at"])

    RentLeaseDepositTransaction.objects.create(
        subscription=subscription,
        demand=demand,
        transaction_type=RentLeaseDepositTransactionType.COLLECTED,
        amount=amount_q,
        performed_by=performed_by,
        metadata={"reference_no": (reference_no or "").strip()},
    )
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "RENT_LEASE_DEPOSIT_COLLECTED",
            "reference_key": demand.reference_key,
            "amount": str(amount_q),
        },
    )
    return demand


def _require_rent_lease_profile(subscription: Subscription):
    if subscription.plan_type == PlanType.RENT:
        return subscription.rent_profile
    if subscription.plan_type == PlanType.LEASE:
        return subscription.lease_profile
    raise ValidationError("Deposit workflow is available only for RENT/LEASE subscriptions.")


@transaction.atomic
def record_damage_deduction(
    *,
    subscription: Subscription,
    amount: Decimal,
    reason: str,
    performed_by=None,
    inspection=None,
) -> RentLeaseBillingDemand:
    if not (reason or "").strip():
        raise ValidationError({"reason": "Deduction reason is required."})
    amount_q = q2(Decimal(str(amount or MONEY_ZERO)))
    if amount_q <= MONEY_ZERO:
        raise ValidationError({"amount": "Deduction amount must be greater than zero."})

    demand = ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    refundable_before = q2(max(demand.collected_amount - demand.deducted_amount, MONEY_ZERO))
    if amount_q > refundable_before:
        raise ValidationError({"amount": "Deduction cannot exceed refundable deposit amount."})

    profile = _require_rent_lease_profile(subscription)
    demand.deducted_amount = q2(demand.deducted_amount + amount_q)
    demand.refundable_amount = q2(max(demand.collected_amount - demand.deducted_amount, MONEY_ZERO))
    demand.held_amount = demand.refundable_amount
    demand.save(update_fields=["deducted_amount", "refundable_amount", "held_amount", "updated_at"])

    profile.deduction_amount = q2(Decimal(str(profile.deduction_amount or MONEY_ZERO)) + amount_q)
    profile.refundable_security_deposit = demand.refundable_amount
    profile.refund_status = ContractRefundStatus.PARTIAL
    profile.return_inspection_notes = reason.strip()
    profile.save(update_fields=["deduction_amount", "refundable_security_deposit", "refund_status", "return_inspection_notes", "updated_at"])

    deduction_tx = RentLeaseDepositTransaction.objects.create(
        subscription=subscription,
        demand=demand,
        inspection=inspection,
        transaction_type=RentLeaseDepositTransactionType.DEDUCTION,
        amount=amount_q,
        reason=reason,
        performed_by=performed_by,
    )
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "RENT_LEASE_DEPOSIT_DEDUCTION_RECORDED",
            "amount": str(amount_q),
            "reason": reason.strip(),
        },
    )
    # Post the damage deduction to the canonical accounting bridge
    # (Dr Security Deposit Liability / Cr Damage Recovery Income). This replaces
    # the legacy direct-journal sync (source_model="Subscription") with the
    # idempotent AccountingBridgePosting path (source = the DEDUCTION transaction).
    # No-op (DEFERRED) unless the rent/lease posting bridge is explicitly enabled.
    from contracts.services.rent_lease_accounting_bridge_service import (
        post_security_deposit_damage_deduction,
    )

    post_security_deposit_damage_deduction(deduction_tx, performed_by=performed_by)
    return demand


@transaction.atomic
def record_rent_offset_deduction(
    *,
    subscription: Subscription,
    amount: Decimal,
    reason: str = "Unpaid rent offset from security deposit",
    performed_by=None,
    inspection=None,
) -> RentLeaseDepositTransaction:
    """Deduct unpaid monthly rent/lease dues from the held security deposit.

    Strictly separate from Damage Recovery Income:
    - Creates append-only RentLeaseDepositTransaction(type=RENT_OFFSET).
    - Settles oldest unpaid RENT_MONTHLY / LEASE_MONTHLY demands FIFO.
    - Posts through post_security_deposit_rent_offset (Dr Liability / Cr Rent Income).
    """
    amount_q = q2(Decimal(str(amount or MONEY_ZERO)))
    if amount_q <= MONEY_ZERO:
        raise ValidationError({"unpaid_rent_deduction_amount": "Rent offset amount must be greater than zero."})

    demand = ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    refundable_before = q2(max(demand.collected_amount - demand.deducted_amount, MONEY_ZERO))
    if amount_q > refundable_before:
        raise ValidationError({"unpaid_rent_deduction_amount": "Rent offset cannot exceed refundable deposit amount."})

    profile = _require_rent_lease_profile(subscription)
    demand.deducted_amount = q2(demand.deducted_amount + amount_q)
    demand.refundable_amount = q2(max(demand.collected_amount - demand.deducted_amount, MONEY_ZERO))
    demand.held_amount = demand.refundable_amount
    demand.save(update_fields=["deducted_amount", "refundable_amount", "held_amount", "updated_at"])

    profile.deduction_amount = q2(Decimal(str(profile.deduction_amount or MONEY_ZERO)) + amount_q)
    profile.refundable_security_deposit = demand.refundable_amount
    profile.refund_status = ContractRefundStatus.PARTIAL
    profile.save(update_fields=["deduction_amount", "refundable_security_deposit", "refund_status", "updated_at"])

    # Allocate FIFO against oldest unpaid monthly rent/lease demands
    remaining = amount_q
    settled_refs: list[str] = []
    unpaid_qs = (
        RentLeaseBillingDemand.objects.select_for_update(of=("self",))
        .filter(
            subscription=subscription,
            demand_type__in=[RentLeaseDemandType.RENT_MONTHLY, RentLeaseDemandType.LEASE_MONTHLY],
        )
        .exclude(status__in=[RentLeaseDemandStatus.PAID, RentLeaseDemandStatus.CANCELLED, RentLeaseDemandStatus.WAIVED])
        .order_by("billing_period_start", "due_date", "id")
    )
    for m_demand in unpaid_qs:
        if remaining <= MONEY_ZERO:
            break
        bal = q2(max(Decimal(str(m_demand.amount or MONEY_ZERO)) - Decimal(str(m_demand.collected_amount or MONEY_ZERO)), MONEY_ZERO))
        if bal <= MONEY_ZERO:
            continue
        apply_amt = min(remaining, bal)
        m_demand.collected_amount = q2(Decimal(str(m_demand.collected_amount or MONEY_ZERO)) + apply_amt)
        if m_demand.collected_amount >= Decimal(str(m_demand.amount or MONEY_ZERO)):
            m_demand.status = RentLeaseDemandStatus.PAID
        else:
            m_demand.status = RentLeaseDemandStatus.PARTIAL
        m_demand.metadata = {
            **(m_demand.metadata or {}),
            "settled_via_deposit_offset": True,
            "offset_amount_applied": str(apply_amt),
        }
        m_demand.save(update_fields=["collected_amount", "status", "metadata", "updated_at"])
        settled_refs.append(m_demand.reference_key or f"DEM-{m_demand.id}")
        remaining = q2(remaining - apply_amt)

    offset_tx = RentLeaseDepositTransaction.objects.create(
        subscription=subscription,
        demand=demand,
        inspection=inspection,
        transaction_type=RentLeaseDepositTransactionType.RENT_OFFSET,
        amount=amount_q,
        reason=(reason or "Unpaid rent offset from security deposit").strip()
        + (f" [Settled: {', '.join(settled_refs)}]" if settled_refs else ""),
        performed_by=performed_by,
    )
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "RENT_LEASE_DEPOSIT_RENT_OFFSET_RECORDED",
            "amount": str(amount_q),
            "settled_demands": settled_refs,
        },
    )
    from contracts.services.rent_lease_accounting_bridge_service import (
        post_security_deposit_rent_offset,
    )

    post_security_deposit_rent_offset(offset_tx, performed_by=performed_by)
    return offset_tx


def approvable_deposit_refund_amount(*, subscription: Subscription) -> Decimal:
    """Refundable deposit not already covered by an open refund approval.

    REFUND_APPROVED is a non-cash marker: it does not reduce refundable_amount,
    only the actual payout does. Checking against refundable_amount alone let
    the same deposit be approved twice — once by the return inspection and
    again from the deposits page.
    """
    from subscriptions.models import RentLeaseDepositTransactionStatus

    demand = RentLeaseBillingDemand.objects.filter(
        subscription=subscription,
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
    ).first()
    if demand is None:
        return MONEY_ZERO
    live = RentLeaseDepositTransaction.objects.filter(subscription=subscription).exclude(
        status__in=[RentLeaseDepositTransactionStatus.VOIDED, RentLeaseDepositTransactionStatus.REVERSED]
    )
    approved = live.filter(
        transaction_type=RentLeaseDepositTransactionType.REFUND_APPROVED
    ).aggregate(total=Sum("amount"))["total"] or MONEY_ZERO
    paid = live.filter(
        transaction_type__in=[
            RentLeaseDepositTransactionType.REFUNDED,
            RentLeaseDepositTransactionType.DEPOSIT_REFUND,
        ]
    ).aggregate(total=Sum("amount"))["total"] or MONEY_ZERO
    open_approvals = max(q2(approved - paid), MONEY_ZERO)
    return max(q2(demand.refundable_amount - open_approvals), MONEY_ZERO)


@transaction.atomic
def approve_deposit_refund(
    *, subscription: Subscription, amount: Decimal, approved_by=None, inspection=None
) -> RentLeaseDepositTransaction:
    demand = ensure_security_deposit_demand(subscription=subscription, performed_by=approved_by)
    amount_q = q2(Decimal(str(amount or MONEY_ZERO)))
    if amount_q <= MONEY_ZERO:
        raise ValidationError({"amount": "Refund amount must be greater than zero."})
    if amount_q > demand.refundable_amount:
        raise ValidationError({"amount": "Refund cannot exceed refundable deposit."})
    approvable = approvable_deposit_refund_amount(subscription=subscription)
    if amount_q > approvable:
        raise ValidationError(
            {
                "amount": (
                    "Refund is already approved for this deposit. "
                    f"Only ₹{approvable:.2f} is left to approve; record the payout of the existing approval instead."
                )
            }
        )
    tx = RentLeaseDepositTransaction.objects.create(
        subscription=subscription,
        demand=demand,
        inspection=inspection,
        transaction_type=RentLeaseDepositTransactionType.REFUND_APPROVED,
        amount=amount_q,
        approved_by=approved_by,
        performed_by=approved_by,
    )
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=approved_by,
        metadata={"event": "RENT_LEASE_DEPOSIT_REFUND_APPROVED", "amount": str(amount_q)},
    )
    return tx


@transaction.atomic
def record_deposit_refund(
    *,
    subscription: Subscription,
    amount: Decimal,
    performed_by=None,
    approval_transaction_id: int | None = None,
    reference_no: str = "",
    finance_account_id=None,
    payment_method: str = "",
    payment_date=None,
    idempotency_key: str = "",
) -> RentLeaseBillingDemand:
    demand = ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    profile = _require_rent_lease_profile(subscription)
    amount_q = q2(Decimal(str(amount or MONEY_ZERO)))
    if amount_q <= MONEY_ZERO:
        raise ValidationError({"amount": "Refund amount must be greater than zero."})
    resolved_payment_method = _normal_method(payment_method)
    resolved_payment_date = _payment_date(payment_date)
    source_enabled = bool(finance_account_id)
    if source_enabled:
        existing = _find_existing_deposit_source(
            subscription=subscription,
            transaction_type=RentLeaseDepositTransactionType.DEPOSIT_REFUND,
            amount_q=amount_q,
            payment_method=resolved_payment_method,
            finance_account_id=finance_account_id,
            transaction_date=resolved_payment_date,
            reference_no=reference_no,
            idempotency_key=idempotency_key,
            demand_id=demand.id,
        )
        if existing is not None:
            setattr(demand, "_deposit_source_transaction", existing)
            setattr(demand, "_deposit_source_transaction_created", False)
            return demand
    if amount_q > demand.refundable_amount:
        raise ValidationError({"amount": "Refund cannot exceed refundable deposit."})

    demand.refundable_amount = q2(demand.refundable_amount - amount_q)
    demand.held_amount = q2(max(demand.held_amount - amount_q, MONEY_ZERO))
    demand.save(update_fields=["refundable_amount", "held_amount", "updated_at"])

    profile.refund_amount = q2(Decimal(str(profile.refund_amount or MONEY_ZERO)) + amount_q)
    profile.refundable_security_deposit = demand.refundable_amount
    profile.refund_status = (
        ContractRefundStatus.REFUNDED
        if demand.refundable_amount <= MONEY_ZERO
        else ContractRefundStatus.PARTIAL
    )
    profile.save(update_fields=["refund_amount", "refundable_security_deposit", "refund_status", "updated_at"])

    tx_defaults = {
        "subscription": subscription,
        "demand": demand,
        "amount": amount_q,
        "performed_by": performed_by,
        "metadata": {"approval_transaction_id": approval_transaction_id},
    }
    if source_enabled:
        tx_defaults.update(
            {
                "customer": subscription.customer,
                "plan_type": subscription.plan_type,
                "transaction_type": RentLeaseDepositTransactionType.DEPOSIT_REFUND,
                "transaction_date": resolved_payment_date,
                "payment_method": resolved_payment_method,
                "finance_account_id": finance_account_id,
                "external_reference_no": _normal_reference(reference_no),
                "idempotency_key": (idempotency_key or "").strip(),
                "created_by": performed_by,
                "metadata": {
                    "approval_transaction_id": approval_transaction_id,
                    "reference_no": (reference_no or "").strip(),
                    "finance_account_id": finance_account_id,
                    "payment_method": resolved_payment_method,
                    "payment_date": resolved_payment_date.isoformat() if hasattr(resolved_payment_date, "isoformat") else None,
                    "amount": str(amount_q),
                    "demand_id": demand.id,
                    "demand_type": demand.demand_type,
                    "reference_key": demand.reference_key,
                },
            }
        )
    else:
        tx_defaults["transaction_type"] = RentLeaseDepositTransactionType.REFUNDED
    try:
        tx = RentLeaseDepositTransaction.objects.create(**tx_defaults)
        created = True
    except IntegrityError:
        if not source_enabled:
            raise
        tx = _find_existing_deposit_source(
            subscription=subscription,
            transaction_type=RentLeaseDepositTransactionType.DEPOSIT_REFUND,
            amount_q=amount_q,
            payment_method=resolved_payment_method,
            finance_account_id=finance_account_id,
            transaction_date=resolved_payment_date,
            reference_no=reference_no,
            idempotency_key=idempotency_key,
            demand_id=demand.id,
        )
        if tx is None:
            raise
        created = False
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "RENT_LEASE_DEPOSIT_REFUNDED",
            "amount": str(amount_q),
            "deposit_source_transaction_id": tx.id,
            "deposit_source_reference": tx.transaction_number,
        },
    )
    setattr(demand, "_deposit_source_transaction", tx)
    setattr(demand, "_deposit_source_transaction_created", created)
    if created:
        from accounting.services.accounting_bridge_security_deposit_service import auto_post_deposit_transaction

        setattr(demand, "_deposit_bridge_post_result", auto_post_deposit_transaction(tx, actor=performed_by))
    return demand


def build_deposit_snapshot(*, subscription: Subscription) -> DepositSnapshot:
    demand = RentLeaseBillingDemand.objects.filter(
        subscription=subscription,
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
    ).first()
    refunded = (
        RentLeaseDepositTransaction.objects.filter(
            subscription=subscription,
            transaction_type__in=[
                RentLeaseDepositTransactionType.REFUNDED,
                RentLeaseDepositTransactionType.DEPOSIT_REFUND,
            ],
        )
        .aggregate(total=Sum("amount"))
        .get("total")
    )
    profile = _require_rent_lease_profile(subscription)
    deposit_amount = q2(Decimal(str(profile.security_deposit_amount or MONEY_ZERO)))
    if demand is None:
        return DepositSnapshot(
            deposit_amount=deposit_amount,
            collected_amount=MONEY_ZERO,
            held_amount=MONEY_ZERO,
            refundable_amount=deposit_amount,
            deducted_amount=MONEY_ZERO,
            refunded_amount=q2(refunded or MONEY_ZERO),
            refund_status=profile.refund_status,
        )
    return DepositSnapshot(
        deposit_amount=q2(demand.amount),
        collected_amount=q2(demand.collected_amount),
        held_amount=q2(demand.held_amount),
        refundable_amount=q2(demand.refundable_amount),
        deducted_amount=q2(demand.deducted_amount),
        refunded_amount=q2(refunded or MONEY_ZERO),
        refund_status=profile.refund_status,
    )


def _compute_deposit_posture(row: RentLeaseBillingDemand) -> dict:
    collected = q2(row.collected_amount or MONEY_ZERO)
    held = q2(row.held_amount or MONEY_ZERO)
    refundable = q2(row.refundable_amount or MONEY_ZERO)
    amount = q2(row.amount or MONEY_ZERO)
    sub_status = getattr(row.subscription, "status", "").upper()

    can_collect = (collected < amount) and (sub_status not in ["CANCELLED", "CLOSED", "TERMINATED", "REJECTED"])
    can_deduct = (held > MONEY_ZERO)
    can_record_refund = (refundable > MONEY_ZERO) or (held > MONEY_ZERO and sub_status in ["CANCELLED", "CLOSED", "TERMINATED", "RETURNED", "INSPECTION"])
    can_approve_refund = can_record_refund

    disabled_reason = None
    if not (can_collect or can_deduct or can_record_refund or can_approve_refund):
        disabled_reason = "Deposit fully collected and settled or closed."

    return {
        "can_collect": can_collect,
        "can_deduct": can_deduct,
        "can_approve_refund": can_approve_refund,
        "can_record_refund": can_record_refund,
        "disabled_reason": disabled_reason,
    }


_REFUND_PAID_TYPES = (
    RentLeaseDepositTransactionType.REFUNDED,
    RentLeaseDepositTransactionType.DEPOSIT_REFUND,
)


def _settlement_status(*, received: Decimal, balance: Decimal, approved: Decimal, paid: Decimal) -> str:
    if received <= MONEY_ZERO:
        return "NOT_COLLECTED"
    if paid > MONEY_ZERO and balance <= MONEY_ZERO:
        return "SETTLED"
    if approved > paid:
        return "REFUND_PENDING"
    return "HELD"


def _deposit_settlements_by_demand(demands) -> dict[int, dict]:
    """Plain deposit statement per SECURITY_DEPOSIT demand: received, less each
    deduction (with its reason), refund due, approved, paid, still payable.
    One transaction query for the whole batch."""
    from subscriptions.models import RentLeaseDepositTransactionStatus

    txs_by_demand: dict[int, list] = {}
    for tx in RentLeaseDepositTransaction.objects.filter(
        demand_id__in=[d.id for d in demands],
        status=RentLeaseDepositTransactionStatus.ACTIVE,
    ).order_by("created_at", "id"):
        txs_by_demand.setdefault(tx.demand_id, []).append(tx)

    settlements = {}
    for demand in demands:
        txs = txs_by_demand.get(demand.id, [])
        received = q2(demand.collected_amount or MONEY_ZERO)
        deducted = q2(demand.deducted_amount or MONEY_ZERO)
        approved = q2(sum((tx.amount for tx in txs if tx.transaction_type == RentLeaseDepositTransactionType.REFUND_APPROVED), MONEY_ZERO))
        paid = q2(sum((tx.amount for tx in txs if tx.transaction_type in _REFUND_PAID_TYPES), MONEY_ZERO))
        refund_due = q2(max(received - deducted, MONEY_ZERO))
        balance = q2(max(refund_due - paid, MONEY_ZERO))
        settlements[demand.id] = {
            "received": f"{received:.2f}",
            "deducted": f"{deducted:.2f}",
            "deductions": [
                {
                    "transaction_number": tx.transaction_number,
                    "amount": f"{q2(tx.amount):.2f}",
                    "reason": (tx.reason or "").strip(),
                    "date": (tx.transaction_date or timezone.localdate(tx.created_at)).isoformat(),
                }
                for tx in txs
                if tx.transaction_type == RentLeaseDepositTransactionType.DEDUCTION
            ],
            "refund_due": f"{refund_due:.2f}",
            "refund_approved": f"{approved:.2f}",
            "refund_paid": f"{paid:.2f}",
            "refund_balance": f"{balance:.2f}",
            "status": _settlement_status(received=received, balance=balance, approved=approved, paid=paid),
        }
    return settlements


def build_deposit_settlement(subscription: Subscription) -> dict | None:
    demand = RentLeaseBillingDemand.objects.filter(
        subscription=subscription,
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
    ).first()
    if demand is None:
        return None
    return _deposit_settlements_by_demand([demand])[demand.id]


def list_admin_deposit_register(*, subscription_id: int | None = None, limit: int = 200) -> dict:
    qs = RentLeaseBillingDemand.objects.filter(
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT
    ).select_related("subscription", "subscription__customer", "subscription__product")
    if subscription_id:
        qs = qs.filter(subscription_id=subscription_id)
    rows = list(qs.order_by("-created_at", "-id")[:limit])
    latest_sources = {}
    for tx in (
        RentLeaseDepositTransaction.objects.filter(
            demand_id__in=[row.id for row in rows],
            transaction_type__in=[
                RentLeaseDepositTransactionType.DEPOSIT_RECEIPT,
                RentLeaseDepositTransactionType.DEPOSIT_REFUND,
                RentLeaseDepositTransactionType.DEPOSIT_ADJUSTMENT,
            ],
        )
        .select_related("finance_account")
        .order_by("demand_id", "-transaction_date", "-created_at", "-id")
    ):
        latest_sources.setdefault(tx.demand_id, tx)
    # Determine which deposit source transactions already have a POSTED bridge
    # journal, so the register can show an accurate Posted vs Deferred posture
    # instead of a hardcoded "Deferred" label.
    posted_tx_journal: dict[str, int] = {}
    if latest_sources:
        from accounting.models import JournalEntry, JournalEntryStatus

        tx_ids = [str(tx.id) for tx in latest_sources.values()]
        for je in JournalEntry.objects.filter(
            source_model="RentLeaseDepositTransaction",
            source_id__in=tx_ids,
            status=JournalEntryStatus.POSTED,
        ).values("source_id", "id"):
            posted_tx_journal.setdefault(str(je["source_id"]), je["id"])
    settlements = _deposit_settlements_by_demand(rows)
    return {
        "count": qs.count(),
        "results": [
            {
                "demand_id": row.id,
                "reference_key": row.reference_key,
                "subscription_id": row.subscription_id,
                "subscription_number": getattr(row.subscription, "subscription_number", None),
                "plan_type": row.subscription.plan_type,
                "customer_name": row.subscription.customer.name,
                "product_name": getattr(row.subscription.product, "name", ""),
                "deposit_amount": f"{q2(row.amount):.2f}",
                "collected_amount": f"{q2(row.collected_amount):.2f}",
                "held_amount": f"{q2(row.held_amount):.2f}",
                "refundable_amount": f"{q2(row.refundable_amount):.2f}",
                "deducted_amount": f"{q2(row.deducted_amount):.2f}",
                "status": row.status,
                "due_date": row.due_date,
                "latest_transaction": (
                    {
                        "transaction_id": latest_sources[row.id].id,
                        "transaction_number": latest_sources[row.id].transaction_number,
                        "source_reference": latest_sources[row.id].transaction_number,
                        "transaction_type": latest_sources[row.id].transaction_type,
                        "amount": f"{q2(latest_sources[row.id].amount):.2f}",
                        "reference_no": latest_sources[row.id].external_reference_no,
                        "payment_method": latest_sources[row.id].payment_method,
                        "payment_date": latest_sources[row.id].transaction_date,
                        "finance_account_id": latest_sources[row.id].finance_account_id,
                        "finance_account_name": getattr(latest_sources[row.id].finance_account, "name", None),
                        "status": latest_sources[row.id].status,
                        "created_at": latest_sources[row.id].created_at,
                        "bridge_posted": str(latest_sources[row.id].id) in posted_tx_journal,
                        "posted_journal_entry_id": posted_tx_journal.get(str(latest_sources[row.id].id)),
                    }
                    if row.id in latest_sources
                    else None
                ),
                "settlement": settlements[row.id],
                **_compute_deposit_posture(row),
            }
            for row in rows
        ],
    }
