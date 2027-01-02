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
    *,
    subscription: Subscription,
    start_date: date,
    deposit_due_date: date | None = None,
    collection_start_date: date | None = None,
    performed_by=None,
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

    profile = _get_rent_lease_profile_optional(subscription)
    if profile is not None:
        profile_updates = []
        if collection_start_date is not None:
            profile.collection_start_date = collection_start_date
            profile_updates.append("collection_start_date")
        elif profile.collection_start_date is None or profile.collection_start_date == previous_start:
            profile.collection_start_date = start_date
            profile_updates.append("collection_start_date")
        if deposit_due_date is not None:
            profile.security_deposit_date = deposit_due_date
            profile_updates.append("security_deposit_date")
        if profile_updates:
            profile_updates.append("updated_at")
            profile.save(update_fields=profile_updates)

    snap = dict(subscription.pricing_snapshot) if isinstance(subscription.pricing_snapshot, dict) else None
    if snap is not None and collection_start_date is not None:
        snap["collection_start_date"] = collection_start_date.isoformat()
        subscription.pricing_snapshot = snap
        subscription.save(update_fields=["pricing_snapshot"])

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
            "new_collection_start_date": collection_start_date.isoformat() if collection_start_date else None,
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
    profile = _get_rent_lease_profile_optional(subscription)
    collection_start_date = getattr(profile, "collection_start_date", None) or start_date
    tenure = max(int(subscription.tenure_months or 0), 0)
    amount = q2(Decimal(str(subscription.monthly_amount or MONEY_ZERO)))
    created_count = 0

    for month_idx in range(tenure):
        period_start = _add_months(start_date, month_idx)
        if not generate_full_schedule and period_start > through:
            break
        period_end = _add_months(start_date, month_idx + 1)
        due_date = _add_months(collection_start_date, month_idx)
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
        used_approval_ids = {
            str((tx.metadata or {}).get("approval_transaction_id"))
            for tx in txs
            if tx.transaction_type in _REFUND_PAID_TYPES
            and (tx.metadata or {}).get("approval_transaction_id")
        }
        pending_refund_approvals = [
            {
                "id": tx.id,
                "transaction_number": tx.transaction_number,
                "amount": f"{q2(tx.amount):.2f}",
                "date": (tx.transaction_date or timezone.localdate(tx.created_at)).isoformat(),
            }
            for tx in txs
            if tx.transaction_type == RentLeaseDepositTransactionType.REFUND_APPROVED
            and str(tx.id) not in used_approval_ids
            and balance > MONEY_ZERO
        ]
        settlements[demand.id] = {
            "received": f"{received:.2f}",
            "deducted": f"{deducted:.2f}",
            "deductions": [
                {
                    "transaction_number": tx.transaction_number,
                    "type": tx.transaction_type,
                    "amount": f"{q2(tx.amount):.2f}",
                    "reason": (tx.reason or "").strip(),
                    "date": (tx.transaction_date or timezone.localdate(tx.created_at)).isoformat(),
                }
                for tx in txs
                if tx.transaction_type
                in {
                    RentLeaseDepositTransactionType.DEDUCTION,
                    RentLeaseDepositTransactionType.RENT_OFFSET,
                    RentLeaseDepositTransactionType.OVERSTAY_CHARGE,
                }
            ],
            "pending_refund_approvals": pending_refund_approvals,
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


# ---------------------------------------------------------------------------
# Unified Contract Dates Setup, Date Amendment & Per-Item Overstay Charge
# ---------------------------------------------------------------------------

_DATE_TERMINAL_STATUSES = {
    SubscriptionStatus.CLOSED,
    SubscriptionStatus.CANCELLED,
}

_DEPOSIT_RECEIPT_TX_TYPES = (
    RentLeaseDepositTransactionType.DEPOSIT_RECEIPT,
    RentLeaseDepositTransactionType.COLLECTED,
)


def _get_rent_lease_profile_optional(subscription: Subscription):
    if subscription.plan_type == PlanType.RENT:
        profile = getattr(subscription, "rent_profile", None)
        if profile is None:
            profile = RentSubscriptionProfile.objects.filter(subscription_id=subscription.pk).first()
        return profile
    if subscription.plan_type == PlanType.LEASE:
        profile = getattr(subscription, "lease_profile", None)
        if profile is None:
            profile = LeaseSubscriptionProfile.objects.filter(subscription_id=subscription.pk).first()
        return profile
    return None


def _parse_iso_date_optional(value, field_name: str) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value).strip()[:10])
    except ValueError as exc:
        raise ValidationError({field_name: f"Invalid {field_name}. Use YYYY-MM-DD format."}) from exc


def _resolve_deposit_date(subscription: Subscription, profile, deposit_demand) -> date | None:
    if profile is not None and getattr(profile, "security_deposit_date", None):
        return profile.security_deposit_date
    if deposit_demand is not None and deposit_demand.due_date:
        return deposit_demand.due_date
    snap = subscription.pricing_snapshot if isinstance(subscription.pricing_snapshot, dict) else {}
    raw = snap.get("deposit_due_date")
    if raw:
        try:
            return date.fromisoformat(str(raw).strip()[:10])
        except ValueError:
            pass
    return subscription.start_date


def _resolve_contract_end_date(subscription: Subscription, possession) -> date | None:
    if possession is not None and possession.expected_return_date:
        return possession.expected_return_date
    if subscription.start_date and int(subscription.tenure_months or 0) > 0:
        return _add_months(subscription.start_date, int(subscription.tenure_months))
    return None


def _build_date_amendment_history(subscription_id: int) -> list[dict]:
    rows = (
        AuditLog.objects.filter(
            action_type=AuditLog.ActionType.CONTRACT_POSSESSION_UPDATED,
            model_name="Subscription",
            object_id=subscription_id,
        )
        .select_related("performed_by")
        .order_by("-created_at", "-id")[:50]
    )
    history: list[dict] = []
    for row in rows:
        meta = row.metadata or {}
        event = meta.get("event")
        if event not in {"RENT_LEASE_DATES_AMENDED", "RETURN_DATE_AMENDED"}:
            continue
        user = row.performed_by
        history.append(
            {
                "event": event,
                "at": row.created_at.isoformat() if row.created_at else None,
                "by": getattr(user, "username", None) if user else None,
                "reason": meta.get("reason", ""),
                "changes": meta.get("changes", {}),
                "updated_demands": meta.get("updated_demands"),
                "skipped_collected_demands": meta.get("skipped_collected_demands"),
            }
        )
    return history


def _format_rate_4dp(value: Decimal) -> str:
    from decimal import ROUND_HALF_UP

    return str(Decimal(str(value)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


def _normalize_item_rate_overrides(raw_overrides) -> dict[int, Decimal]:
    """Accept dict {item_id: pct} or list [{contract_item_id, overstay_daily_yield_percent}]."""
    result: dict[int, Decimal] = {}
    if not raw_overrides:
        return result
    from decimal import InvalidOperation, ROUND_HALF_UP

    if isinstance(raw_overrides, dict):
        items = raw_overrides.items()
        for raw_key, raw_pct in items:
            if raw_pct in (None, ""):
                continue
            try:
                item_id = int(raw_key)
                pct = Decimal(str(raw_pct)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
            except (TypeError, ValueError, InvalidOperation) as exc:
                raise ValidationError({"item_rate_overrides": "Invalid item daily yield override."}) from exc
            if pct <= Decimal("0.0000"):
                raise ValidationError(
                    {"item_rate_overrides": "Overstay daily yield % must be greater than zero."}
                )
            result[item_id] = pct
        return result

    if isinstance(raw_overrides, list):
        for entry in raw_overrides:
            if not isinstance(entry, dict):
                continue
            raw_id = entry.get("contract_item_id") or entry.get("id")
            raw_pct = entry.get("overstay_daily_yield_percent")
            if raw_id in (None, "") or raw_pct in (None, ""):
                continue
            try:
                item_id = int(raw_id)
                pct = Decimal(str(raw_pct)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
            except (TypeError, ValueError, InvalidOperation) as exc:
                raise ValidationError({"item_rate_overrides": "Invalid item daily yield override."}) from exc
            if pct <= Decimal("0.0000"):
                raise ValidationError(
                    {"item_rate_overrides": "Overstay daily yield % must be greater than zero."}
                )
            result[item_id] = pct
    return result


def get_contract_dates_snapshot(subscription: Subscription) -> dict | None:
    """Canonical actual dates snapshot for a RENT or LEASE contract."""
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        return None

    from subscriptions.models import ProductPossession, RentLeaseReturnInspection
    from subscriptions.models import RentLeaseDepositTransactionStatus

    profile = _get_rent_lease_profile_optional(subscription)
    possession = ProductPossession.objects.filter(subscription_id=subscription.pk).first()
    inspection = RentLeaseReturnInspection.objects.filter(subscription_id=subscription.pk).first()
    deposit_demand = RentLeaseBillingDemand.objects.filter(
        subscription_id=subscription.pk, demand_type=RentLeaseDemandType.SECURITY_DEPOSIT
    ).first()
    deposit_paid_tx = (
        RentLeaseDepositTransaction.objects.filter(
            subscription_id=subscription.pk,
            transaction_type__in=_DEPOSIT_RECEIPT_TX_TYPES,
            status=RentLeaseDepositTransactionStatus.ACTIVE,
        )
        .order_by("transaction_date", "id")
        .first()
    )

    rent_start = subscription.start_date
    collection_start = getattr(profile, "collection_start_date", None) or rent_start
    security_deposit_date = _resolve_deposit_date(subscription, profile, deposit_demand)
    handover_date = possession.handover_date if possession else None
    expected_return_date = _resolve_contract_end_date(subscription, possession)
    actual_return_date = possession.actual_return_date if possession else None
    days_basis = int(getattr(profile, "overstay_days_basis", None) or 30)

    effective_end_ref = actual_return_date or timezone.localdate()
    overstay_days = (
        max((effective_end_ref - expected_return_date).days, 0)
        if expected_return_date is not None
        else 0
    )

    monthly_type = _monthly_demand_type(subscription)
    has_collected_rent = RentLeaseBillingDemand.objects.filter(
        subscription_id=subscription.pk,
        demand_type=monthly_type,
        collected_amount__gt=MONEY_ZERO,
    ).exists()
    deposit_collected = bool(
        deposit_demand is not None and q2(deposit_demand.collected_amount or MONEY_ZERO) > MONEY_ZERO
    )

    items_payload = []
    for item in subscription.contract_items.exclude(status="CLOSED").select_related("product").order_by("id"):
        total_base = q2(Decimal(str(item.total_base_price or MONEY_ZERO)))
        monthly_yield = Decimal(str(item.monthly_yield_percent or Decimal("5.00")))
        custom_daily = item.overstay_daily_yield_percent
        if custom_daily is not None:
            effective_daily_pct = Decimal(str(custom_daily))
            daily_line_rate = q2(total_base * effective_daily_pct / Decimal("100.00"))
        else:
            effective_daily_pct = monthly_yield / Decimal(days_basis)
            daily_line_rate = q2((total_base * monthly_yield / Decimal("100.00")) / Decimal(days_basis))
        items_payload.append(
            {
                "id": item.id,
                "product_id": item.product_id,
                "product_name": item.product.name if item.product else f"Item #{item.id}",
                "product_code": getattr(item.product, "product_code", ""),
                "quantity": item.quantity,
                "returned_quantity": item.returned_quantity,
                "unit_base_price": f"{q2(item.unit_base_price or MONEY_ZERO):.2f}",
                "total_base_price": f"{total_base:.2f}",
                "monthly_yield_percent": f"{q2(monthly_yield):.2f}",
                "overstay_daily_yield_percent": _format_rate_4dp(custom_daily) if custom_daily is not None else None,
                "effective_daily_yield_percent": _format_rate_4dp(effective_daily_pct),
                "daily_rate_line": f"{daily_line_rate:.2f}",
                "is_accessory": bool(item.is_accessory),
                "charge_mode": item.charge_mode or "",
                "status": item.status,
            }
        )

    return {
        "subscription_id": subscription.pk,
        "plan_type": subscription.plan_type,
        "status": subscription.status,
        "rent_start_date": rent_start.isoformat() if rent_start else None,
        "collection_start_date": collection_start.isoformat() if collection_start else None,
        "security_deposit_date": security_deposit_date.isoformat() if security_deposit_date else None,
        "security_deposit_due_date": deposit_demand.due_date.isoformat() if (deposit_demand and deposit_demand.due_date) else None,
        "security_deposit_paid_date": (
            (deposit_paid_tx.transaction_date or timezone.localdate(deposit_paid_tx.created_at)).isoformat()
            if deposit_paid_tx
            else None
        ),
        "handover_date": handover_date.isoformat() if handover_date else None,
        "expected_return_date": expected_return_date.isoformat() if expected_return_date else None,
        "contract_end_date": expected_return_date.isoformat() if expected_return_date else None,
        "actual_return_date": actual_return_date.isoformat() if actual_return_date else None,
        "possession_status": possession.status if possession else None,
        "inspection_status": inspection.status if inspection else None,
        "overstay_days_basis": days_basis,
        "overstay_days": overstay_days,
        "is_overstay": bool(overstay_days > 0 and subscription.status not in _DATE_TERMINAL_STATUSES),
        "has_collected_rent": has_collected_rent,
        "deposit_collected": deposit_collected,
        "can_amend_dates": subscription.status not in _DATE_TERMINAL_STATUSES,
        "can_amend_actual_return_date": (
            subscription.status not in _DATE_TERMINAL_STATUSES
            and (inspection is None or inspection.status != "APPROVED")
        ),
        "items": items_payload,
        "date_amendment_history": _build_date_amendment_history(subscription.pk),
    }


@transaction.atomic
def amend_rent_lease_contract_dates(
    *,
    subscription: Subscription,
    performed_by,
    reason: str,
    rent_start_date=None,
    collection_start_date=None,
    security_deposit_date=None,
    handover_date=None,
    expected_return_date=None,
    actual_return_date=None,
    overstay_days_basis=None,
    item_overstay_rates=None,
    notes: str = "",
) -> dict:
    """Amend any subset of actual dates & overstay yield settings on a RENT/LEASE contract.

    Strictly append-only for financial history:
    - Refuses moving ``rent_start_date`` if any monthly demand already carries collected money.
    - Updates uncollected monthly demands IN-PLACE (zero DELETEs) when shifting
      ``rent_start_date`` or ``collection_start_date``.
    - Never alters collected/paid/partial/waived/cancelled monthly demands.
    - Never alters collected security deposit demand due dates or receipt dates.
    - Writes an AuditLog entry capturing every before -> after change and mandatory reason.
    """
    from decimal import InvalidOperation, ROUND_HALF_UP
    from deliveries.services.product_possession_service import create_possession_record
    from subscriptions.models import (
        ContractItem,
        InspectionStatus,
        PossessionStatus,
        ProductPossession,
        RentLeaseReturnInspection,
    )

    locked_sub = Subscription.objects.select_for_update(of=("self",)).get(pk=subscription.pk)
    if locked_sub.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError({"subscription": "Date amendments apply only to RENT and LEASE contracts."})
    if locked_sub.status in _DATE_TERMINAL_STATUSES:
        raise ValidationError(
            {"detail": f"Cannot amend dates on a contract in terminal status '{locked_sub.status}'."}
        )
    clean_reason = (reason or "").strip()
    if not clean_reason:
        raise ValidationError({"reason": "A reason is required to amend contract dates."})

    profile = _get_rent_lease_profile_optional(locked_sub)
    if profile is None:
        raise ValidationError({"detail": f"{locked_sub.plan_type} profile is missing on this contract."})

    possession = ProductPossession.objects.select_for_update(of=("self",)).filter(subscription=locked_sub).first()
    if possession is None:
        possession = create_possession_record(subscription=locked_sub, performed_by=performed_by)
        possession = ProductPossession.objects.select_for_update(of=("self",)).get(pk=possession.pk)

    parsed_rent_start = _parse_iso_date_optional(rent_start_date, "rent_start_date")
    parsed_collection_start = _parse_iso_date_optional(collection_start_date, "collection_start_date")
    parsed_deposit_date = _parse_iso_date_optional(security_deposit_date, "security_deposit_date")
    parsed_handover = _parse_iso_date_optional(handover_date, "handover_date")
    parsed_expected_return = _parse_iso_date_optional(expected_return_date, "expected_return_date")
    parsed_actual_return = _parse_iso_date_optional(actual_return_date, "actual_return_date")

    parsed_basis = None
    if overstay_days_basis not in (None, ""):
        try:
            parsed_basis = int(str(overstay_days_basis).strip())
        except (TypeError, ValueError) as exc:
            raise ValidationError({"overstay_days_basis": "Overstay days basis must be a whole number (1–31)."}) from exc
        if parsed_basis < 1 or parsed_basis > 31:
            raise ValidationError({"overstay_days_basis": "Overstay days basis must be between 1 and 31."})

    # Validate date ordering against effective values
    effective_handover = parsed_handover if parsed_handover is not None else possession.handover_date
    effective_expected = parsed_expected_return if parsed_expected_return is not None else possession.expected_return_date
    effective_actual = parsed_actual_return if parsed_actual_return is not None else possession.actual_return_date

    if effective_handover and effective_expected and effective_expected < effective_handover:
        raise ValidationError(
            {"expected_return_date": "Expected return / contract end date cannot be earlier than handover date."}
        )
    if effective_handover and effective_actual and effective_actual < effective_handover:
        raise ValidationError(
            {"actual_return_date": "Actual return date cannot be earlier than handover date."}
        )
    if parsed_actual_return is not None:
        inspection = RentLeaseReturnInspection.objects.filter(subscription_id=locked_sub.pk).first()
        if inspection and inspection.status == InspectionStatus.APPROVED:
            raise ValidationError(
                {"actual_return_date": "Cannot amend actual return date after return inspection is APPROVED."}
            )
        if possession.status == PossessionStatus.CLOSED:
            raise ValidationError(
                {"actual_return_date": "Cannot amend actual return date after possession is CLOSED."}
            )

    monthly_type = _monthly_demand_type(locked_sub)
    monthly_demands = list(
        RentLeaseBillingDemand.objects.select_for_update(of=("self",))
        .filter(subscription=locked_sub, demand_type=monthly_type)
        .order_by("billing_period_start", "due_date", "id")
    )

    changes: dict[str, dict[str, str | int | None]] = {}
    updated_demands = 0
    skipped_collected_demands = 0
    old_rent_start = locked_sub.start_date
    old_derived_end = (
        _add_months(old_rent_start, int(locked_sub.tenure_months))
        if old_rent_start and int(locked_sub.tenure_months or 0) > 0
        else None
    )

    # 1. Rent start date (updates billing period & reference_key in-place — zero DELETEs)
    rent_start_changed = parsed_rent_start is not None and parsed_rent_start != locked_sub.start_date
    if rent_start_changed:
        collected_rows = [d for d in monthly_demands if q2(d.collected_amount or MONEY_ZERO) > MONEY_ZERO]
        if collected_rows:
            raise ValidationError(
                {
                    "rent_start_date": (
                        "Cannot move rent start date because "
                        f"{len(collected_rows)} monthly demand(s) already have collected payments."
                    )
                }
            )
        changes["rent_start_date"] = {
            "old": old_rent_start.isoformat() if old_rent_start else None,
            "new": parsed_rent_start.isoformat(),
        }
        locked_sub.start_date = parsed_rent_start
        locked_sub.save(update_fields=["start_date"])

        # Auto-shift expected return date only when caller did not supply one explicitly
        # and the existing expected_return_date matched the previous derived end date.
        if (
            parsed_expected_return is None
            and possession.expected_return_date == old_derived_end
            and int(locked_sub.tenure_months or 0) > 0
        ):
            new_derived_end = _add_months(parsed_rent_start, int(locked_sub.tenure_months))
            if new_derived_end != possession.expected_return_date:
                parsed_expected_return = new_derived_end

        # Two-pass in-place update avoids unique reference_key collisions (e.g. same-month shifts)
        effective_coll_for_shift = (
            parsed_collection_start
            if parsed_collection_start is not None
            else (profile.collection_start_date or parsed_rent_start)
        )
        active_to_shift = [
            d for d in monthly_demands if d.status not in {RentLeaseDemandStatus.CANCELLED, RentLeaseDemandStatus.WAIVED}
        ]
        # Pass 1: temporary unique keys so no collisions during shift
        for demand in active_to_shift:
            demand.reference_key = f"TMP-{locked_sub.pk}-{demand.pk}"
            demand.save(update_fields=["reference_key"])
        # Pass 2: assign final period dates, due dates, and canonical keys
        for idx, demand in enumerate(active_to_shift):
            month_num = (demand.metadata or {}).get("billing_month_number")
            month_idx = (month_num - 1) if isinstance(month_num, int) and month_num >= 1 else idx
            p_start = _add_months(parsed_rent_start, month_idx)
            p_end = _add_months(parsed_rent_start, month_idx + 1)
            d_date = _add_months(effective_coll_for_shift, month_idx)
            demand.billing_period_start = p_start
            demand.billing_period_end = p_end
            demand.due_date = d_date
            demand.reference_key = _monthly_reference_key(locked_sub, p_start)
            demand.metadata = {**(demand.metadata or {}), "billing_month_number": month_idx + 1}
            demand.save(update_fields=["billing_period_start", "billing_period_end", "due_date", "reference_key", "metadata", "updated_at"])
            updated_demands += 1

    # 2. Collection start date (shifts uncollected monthly due dates only)
    old_collection_start = profile.collection_start_date or old_rent_start
    collection_start_changed = (
        parsed_collection_start is not None and parsed_collection_start != profile.collection_start_date
    )
    if collection_start_changed:
        changes["collection_start_date"] = {
            "old": old_collection_start.isoformat() if old_collection_start else None,
            "new": parsed_collection_start.isoformat(),
        }
        profile.collection_start_date = parsed_collection_start
        snap = dict(locked_sub.pricing_snapshot) if isinstance(locked_sub.pricing_snapshot, dict) else {}
        snap["collection_start_date"] = parsed_collection_start.isoformat()
        locked_sub.pricing_snapshot = snap
        locked_sub.save(update_fields=["pricing_snapshot"])

        if not rent_start_changed:
            for idx, demand in enumerate(monthly_demands):
                if demand.status in {RentLeaseDemandStatus.CANCELLED, RentLeaseDemandStatus.WAIVED}:
                    continue
                if q2(demand.collected_amount or MONEY_ZERO) > MONEY_ZERO or demand.status in {
                    RentLeaseDemandStatus.PAID,
                    RentLeaseDemandStatus.PARTIAL,
                }:
                    skipped_collected_demands += 1
                    continue
                month_num = (demand.metadata or {}).get("billing_month_number")
                month_idx = (month_num - 1) if isinstance(month_num, int) and month_num >= 1 else idx
                new_due = _add_months(parsed_collection_start, month_idx)
                if demand.due_date != new_due:
                    demand.due_date = new_due
                    demand.save(update_fields=["due_date", "updated_at"])
                    updated_demands += 1

    if rent_start_changed or collection_start_changed:
        recalculate_rent_lease_demand_statuses(subscription=locked_sub)

    # 3. Security deposit date
    profile_update_fields: list[str] = []
    if collection_start_changed:
        profile_update_fields.append("collection_start_date")

    deposit_demand = (
        RentLeaseBillingDemand.objects.select_for_update(of=("self",))
        .filter(subscription=locked_sub, demand_type=RentLeaseDemandType.SECURITY_DEPOSIT)
        .first()
    )
    old_deposit_date = _resolve_deposit_date(locked_sub, profile, deposit_demand)
    if parsed_deposit_date is not None and parsed_deposit_date != profile.security_deposit_date:
        changes["security_deposit_date"] = {
            "old": old_deposit_date.isoformat() if old_deposit_date else None,
            "new": parsed_deposit_date.isoformat(),
        }
        profile.security_deposit_date = parsed_deposit_date
        profile_update_fields.append("security_deposit_date")
        snap = dict(locked_sub.pricing_snapshot) if isinstance(locked_sub.pricing_snapshot, dict) else {}
        snap["deposit_due_date"] = parsed_deposit_date.isoformat()
        locked_sub.pricing_snapshot = snap
        locked_sub.save(update_fields=["pricing_snapshot"])
        if deposit_demand is not None and q2(deposit_demand.collected_amount or MONEY_ZERO) <= MONEY_ZERO:
            deposit_demand.due_date = parsed_deposit_date
            deposit_demand.save(update_fields=["due_date", "updated_at"])

    # 4. Overstay days basis
    if parsed_basis is not None and parsed_basis != profile.overstay_days_basis:
        changes["overstay_days_basis"] = {
            "old": profile.overstay_days_basis,
            "new": parsed_basis,
        }
        profile.overstay_days_basis = parsed_basis
        profile_update_fields.append("overstay_days_basis")

    if profile_update_fields:
        profile_update_fields.append("updated_at")
        profile.save(update_fields=profile_update_fields)

    # 5. Possession dates: handover, expected return (contract end), actual return
    poss_fields: list[str] = []
    if parsed_handover is not None and parsed_handover != possession.handover_date:
        changes["handover_date"] = {
            "old": possession.handover_date.isoformat() if possession.handover_date else None,
            "new": parsed_handover.isoformat(),
        }
        possession.handover_date = parsed_handover
        poss_fields.append("handover_date")

    if parsed_expected_return is not None and parsed_expected_return != possession.expected_return_date:
        changes["expected_return_date"] = {
            "old": possession.expected_return_date.isoformat() if possession.expected_return_date else None,
            "new": parsed_expected_return.isoformat(),
        }
        possession.expected_return_date = parsed_expected_return
        poss_fields.append("expected_return_date")

    if parsed_actual_return is not None and parsed_actual_return != possession.actual_return_date:
        changes["actual_return_date"] = {
            "old": possession.actual_return_date.isoformat() if possession.actual_return_date else None,
            "new": parsed_actual_return.isoformat(),
        }
        possession.actual_return_date = parsed_actual_return
        poss_fields.append("actual_return_date")

    clean_notes = (notes or "").strip()
    if clean_notes and poss_fields:
        existing_notes = (possession.return_condition_notes or "").strip()
        possession.return_condition_notes = f"{existing_notes}\n{clean_notes}" if existing_notes else clean_notes
        poss_fields.append("return_condition_notes")

    if poss_fields:
        poss_fields.append("updated_at")
        possession.save(update_fields=poss_fields)

    # 6. Per-item overstay daily yield % setup/amendment
    if isinstance(item_overstay_rates, list):
        item_changes = []
        for entry in item_overstay_rates:
            if not isinstance(entry, dict):
                continue
            raw_id = entry.get("contract_item_id") or entry.get("id")
            if raw_id in (None, ""):
                continue
            try:
                item_obj = ContractItem.objects.select_for_update(of=("self",)).get(
                    pk=int(raw_id), subscription=locked_sub
                )
            except (ContractItem.DoesNotExist, TypeError, ValueError) as exc:
                raise ValidationError({"item_overstay_rates": f"Contract item #{raw_id} not found on this contract."}) from exc
            raw_rate = entry.get("overstay_daily_yield_percent")
            if raw_rate in (None, ""):
                new_rate = None
            else:
                try:
                    new_rate = Decimal(str(raw_rate)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
                except (InvalidOperation, ValueError) as exc:
                    raise ValidationError({"item_overstay_rates": "Invalid overstay daily yield %."}) from exc
                if new_rate <= Decimal("0.0000"):
                    raise ValidationError({"item_overstay_rates": "Overstay daily yield % must be greater than zero."})
            if new_rate != item_obj.overstay_daily_yield_percent:
                old_rate = item_obj.overstay_daily_yield_percent
                item_obj.overstay_daily_yield_percent = new_rate
                item_obj.save(update_fields=["overstay_daily_yield_percent"])
                item_changes.append(
                    {
                        "contract_item_id": item_obj.pk,
                        "product_name": item_obj.product.name if item_obj.product else f"Item #{item_obj.pk}",
                        "old": _format_rate_4dp(old_rate) if old_rate is not None else None,
                        "new": _format_rate_4dp(new_rate) if new_rate is not None else None,
                    }
                )
        if item_changes:
            changes["item_overstay_rates"] = item_changes

    if not changes:
        raise ValidationError({"detail": "At least one date or overstay setting must differ from the current value."})

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_POSSESSION_UPDATED,
        instance=locked_sub,
        performed_by=performed_by,
        metadata={
            "event": "RENT_LEASE_DATES_AMENDED",
            "reason": clean_reason,
            "notes": clean_notes,
            "changes": changes,
            "updated_demands": updated_demands,
            "skipped_collected_demands": skipped_collected_demands,
        },
    )

    locked_sub.refresh_from_db()
    snapshot = get_contract_dates_snapshot(locked_sub)
    snapshot["updated_demands"] = updated_demands
    snapshot["skipped_collected_demands"] = skipped_collected_demands
    return snapshot


def calculate_rent_lease_overstay_preview(
    *,
    subscription: Subscription,
    as_of_date=None,
    days_basis=None,
    item_rate_overrides=None,
) -> dict:
    """Read-only per-item daily yield overstay calculation against the contract end date."""
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        return {
            "applicable": False,
            "reason": "Overstay charges apply only to RENT and LEASE contracts.",
        }

    from subscriptions.models import ProductPossession, RentLeaseDepositTransactionStatus

    profile = _get_rent_lease_profile_optional(subscription)
    possession = ProductPossession.objects.filter(subscription_id=subscription.pk).first()
    contract_end_date = _resolve_contract_end_date(subscription, possession)

    parsed_as_of = _parse_iso_date_optional(as_of_date, "as_of_date")
    if parsed_as_of is not None:
        effective_return_date = parsed_as_of
        as_of_source = "EXPLICIT"
    elif possession is not None and possession.actual_return_date is not None:
        effective_return_date = possession.actual_return_date
        as_of_source = "ACTUAL_RETURN_DATE"
    else:
        effective_return_date = timezone.localdate()
        as_of_source = "TODAY"

    if days_basis not in (None, ""):
        try:
            resolved_basis = int(str(days_basis).strip())
        except (TypeError, ValueError) as exc:
            raise ValidationError({"days_basis": "Days basis must be a whole number (1–31)."}) from exc
        if resolved_basis < 1 or resolved_basis > 31:
            raise ValidationError({"days_basis": "Days basis must be between 1 and 31."})
    else:
        resolved_basis = int(getattr(profile, "overstay_days_basis", None) or 30)

    overrides = _normalize_item_rate_overrides(item_rate_overrides)
    basis_dec = Decimal(resolved_basis)

    contract_items = list(
        subscription.contract_items.exclude(status="CLOSED").select_related("product").order_by("id")
    )

    items_breakdown: list[dict] = []
    gross_total = MONEY_ZERO
    max_overstay_days = 0

    def _compute_segment_charge(
        base_value: Decimal,
        days: int,
        monthly_yield_pct: Decimal,
        override_daily_pct: Decimal | None,
    ) -> Decimal:
        if days <= 0 or base_value <= MONEY_ZERO:
            return MONEY_ZERO
        if override_daily_pct is not None:
            return q2(base_value * override_daily_pct / Decimal("100.00") * Decimal(days))
        return q2((base_value * monthly_yield_pct / Decimal("100.00")) * Decimal(days) / basis_dec)

    if contract_items:
        for item in contract_items:
            qty = max(int(item.quantity or 1), 1)
            returned_qty = min(max(int(item.returned_quantity or 0), 0), qty)
            remaining_qty = max(qty - returned_qty, 0)
            unit_base = q2(Decimal(str(item.unit_base_price or MONEY_ZERO)))
            total_base = q2(Decimal(str(item.total_base_price or (unit_base * Decimal(qty)))))
            monthly_yield = Decimal(str(item.monthly_yield_percent or Decimal("5.00")))
            monthly_amount = q2(total_base * monthly_yield / Decimal("100.00"))

            if item.pk in overrides:
                custom_daily_pct = overrides[item.pk]
                rate_source = "OVERRIDE"
            elif item.overstay_daily_yield_percent is not None:
                custom_daily_pct = Decimal(str(item.overstay_daily_yield_percent))
                rate_source = "ITEM_DAILY_RATE"
            else:
                custom_daily_pct = None
                rate_source = "MONTHLY_YIELD_DERIVED"

            effective_daily_pct = (
                custom_daily_pct if custom_daily_pct is not None else (monthly_yield / basis_dec)
            )
            daily_rate_per_unit = (
                q2(unit_base * custom_daily_pct / Decimal("100.00"))
                if custom_daily_pct is not None
                else q2((unit_base * monthly_yield / Decimal("100.00")) / basis_dec)
            )
            daily_rate_line = (
                q2(total_base * custom_daily_pct / Decimal("100.00"))
                if custom_daily_pct is not None
                else q2(monthly_amount / basis_dec)
            )

            returned_date = (
                timezone.localdate(item.returned_at)
                if item.returned_at is not None
                else None
            )
            if contract_end_date is None:
                item_days = 0
                returned_days = 0
                line_charge = MONEY_ZERO
                item_end_ref = effective_return_date
            elif returned_qty >= qty and returned_date is not None:
                item_end_ref = min(returned_date, effective_return_date)
                item_days = max((item_end_ref - contract_end_date).days, 0)
                returned_days = item_days
                line_charge = _compute_segment_charge(
                    total_base, item_days, monthly_yield, custom_daily_pct
                )
            elif returned_qty > 0 and returned_date is not None:
                item_end_ref = effective_return_date
                returned_end = min(returned_date, effective_return_date)
                returned_days = max((returned_end - contract_end_date).days, 0)
                item_days = max((effective_return_date - contract_end_date).days, 0)
                returned_base = q2(unit_base * Decimal(returned_qty))
                remaining_base = q2(unit_base * Decimal(remaining_qty))
                line_charge = q2(
                    _compute_segment_charge(returned_base, returned_days, monthly_yield, custom_daily_pct)
                    + _compute_segment_charge(remaining_base, item_days, monthly_yield, custom_daily_pct)
                )
            else:
                item_end_ref = effective_return_date
                item_days = max((effective_return_date - contract_end_date).days, 0)
                returned_days = 0
                line_charge = _compute_segment_charge(
                    total_base, item_days, monthly_yield, custom_daily_pct
                )

            max_overstay_days = max(max_overstay_days, item_days)
            gross_total = q2(gross_total + line_charge)
            items_breakdown.append(
                {
                    "contract_item_id": item.pk,
                    "product_id": item.product_id,
                    "product_name": item.product.name if item.product else f"Item #{item.pk}",
                    "product_code": getattr(item.product, "product_code", ""),
                    "is_accessory": bool(item.is_accessory),
                    "charge_mode": item.charge_mode or "",
                    "quantity": qty,
                    "returned_quantity": returned_qty,
                    "billable_quantity": remaining_qty if remaining_qty > 0 else qty,
                    "unit_base_price": f"{unit_base:.2f}",
                    "total_base_price": f"{total_base:.2f}",
                    "monthly_yield_percent": f"{q2(monthly_yield):.2f}",
                    "monthly_amount": f"{monthly_amount:.2f}",
                    "overstay_daily_yield_percent": _format_rate_4dp(item.overstay_daily_yield_percent)
                    if item.overstay_daily_yield_percent is not None
                    else None,
                    "daily_yield_percent": _format_rate_4dp(effective_daily_pct),
                    "rate_source": rate_source,
                    "daily_rate_per_unit": f"{daily_rate_per_unit:.2f}",
                    "daily_rate_line": f"{daily_rate_line:.2f}",
                    "item_effective_end_date": item_end_ref.isoformat() if item_end_ref else None,
                    "returned_part_days": returned_days,
                    "overstay_days": item_days,
                    "overstay_amount": f"{line_charge:.2f}",
                }
            )
    else:
        # Backward-compatible fallback for legacy contracts with no ContractItem rows
        prod = subscription.product
        base_value = q2(Decimal(str(getattr(prod, "base_price", None) or MONEY_ZERO)))
        monthly_yield = Decimal(str(getattr(profile, "monthly_yield_percent", None) or Decimal("5.00")))
        monthly_amount = q2(Decimal(str(subscription.monthly_amount or (base_value * monthly_yield / Decimal("100.00")))))
        item_days = max((effective_return_date - contract_end_date).days, 0) if contract_end_date else 0
        line_charge = q2(monthly_amount * Decimal(item_days) / basis_dec) if item_days > 0 else MONEY_ZERO
        max_overstay_days = item_days
        gross_total = line_charge
        items_breakdown.append(
            {
                "contract_item_id": None,
                "product_id": subscription.product_id,
                "product_name": prod.name if prod else f"Product #{subscription.product_id}",
                "product_code": getattr(prod, "product_code", ""),
                "is_accessory": False,
                "charge_mode": "",
                "quantity": 1,
                "returned_quantity": 0,
                "billable_quantity": 1,
                "unit_base_price": f"{base_value:.2f}",
                "total_base_price": f"{base_value:.2f}",
                "monthly_yield_percent": f"{q2(monthly_yield):.2f}",
                "monthly_amount": f"{monthly_amount:.2f}",
                "overstay_daily_yield_percent": None,
                "daily_yield_percent": _format_rate_4dp(monthly_yield / basis_dec),
                "rate_source": "MONTHLY_YIELD_DERIVED",
                "daily_rate_per_unit": f"{q2(monthly_amount / basis_dec):.2f}",
                "daily_rate_line": f"{q2(monthly_amount / basis_dec):.2f}",
                "item_effective_end_date": effective_return_date.isoformat(),
                "returned_part_days": 0,
                "overstay_days": item_days,
                "overstay_amount": f"{line_charge:.2f}",
            }
        )

    # Prior active overstay charges on this contract (prevents double-charging)
    prior_txs = list(
        RentLeaseDepositTransaction.objects.filter(
            subscription_id=subscription.pk,
            transaction_type=RentLeaseDepositTransactionType.OVERSTAY_CHARGE,
            status=RentLeaseDepositTransactionStatus.ACTIVE,
        ).order_by("created_at", "id")
    )
    already_charged_amount = q2(sum((Decimal(str(t.amount or MONEY_ZERO)) for t in prior_txs), MONEY_ZERO))
    through_dates = [
        str((t.metadata or {}).get("as_of_date"))
        for t in prior_txs
        if (t.metadata or {}).get("as_of_date")
    ]
    already_charged_through_date = max(through_dates) if through_dates else None

    net_chargeable = q2(max(gross_total - already_charged_amount, MONEY_ZERO))

    deposit_demand = RentLeaseBillingDemand.objects.filter(
        subscription_id=subscription.pk,
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
    ).first()
    deposit_collected = q2(deposit_demand.collected_amount if deposit_demand else MONEY_ZERO)
    deposit_deducted = q2(deposit_demand.deducted_amount if deposit_demand else MONEY_ZERO)
    deposit_refundable_remaining = q2(max(deposit_collected - deposit_deducted, MONEY_ZERO))

    suggested_deduction = q2(min(net_chargeable, deposit_refundable_remaining))
    customer_shortfall = q2(max(net_chargeable - deposit_refundable_remaining, MONEY_ZERO))
    projected_deposit_after = q2(max(deposit_refundable_remaining - suggested_deduction, MONEY_ZERO))

    blockers: list[str] = []
    if subscription.status in _DATE_TERMINAL_STATUSES:
        blockers.append(f"Contract is already {subscription.status}.")
    elif contract_end_date is None:
        blockers.append("Contract end / expected return date is not set.")
    elif max_overstay_days <= 0:
        blockers.append("Contract has not passed its end / expected return date.")
    elif net_chargeable <= MONEY_ZERO:
        blockers.append("Overstay charge through this date has already been deducted from the security deposit.")
    elif deposit_refundable_remaining <= MONEY_ZERO:
        blockers.append(
            f"No refundable security deposit remains (customer shortfall: ₹{customer_shortfall:.2f})."
        )

    return {
        "applicable": True,
        "subscription_id": subscription.pk,
        "plan_type": subscription.plan_type,
        "status": subscription.status,
        "contract_end_date": contract_end_date.isoformat() if contract_end_date else None,
        "effective_return_date": effective_return_date.isoformat() if effective_return_date else None,
        "as_of_source": as_of_source,
        "days_basis": resolved_basis,
        "overstay_days": max_overstay_days,
        "is_overstay": max_overstay_days > 0,
        "items": items_breakdown,
        "gross_overstay_amount": f"{gross_total:.2f}",
        "already_charged_amount": f"{already_charged_amount:.2f}",
        "already_charged_through_date": already_charged_through_date,
        "already_charged_transactions": [
            {
                "id": t.id,
                "transaction_number": t.transaction_number,
                "amount": f"{q2(t.amount or MONEY_ZERO):.2f}",
                "as_of_date": (t.metadata or {}).get("as_of_date"),
                "overstay_days": (t.metadata or {}).get("overstay_days"),
                "reason": t.reason,
                "transaction_date": (
                    (t.transaction_date or timezone.localdate(t.created_at)).isoformat()
                ),
            }
            for t in prior_txs
        ],
        "net_chargeable_amount": f"{net_chargeable:.2f}",
        "deposit_collected": f"{deposit_collected:.2f}",
        "deposit_deducted": f"{deposit_deducted:.2f}",
        "deposit_refundable_remaining": f"{deposit_refundable_remaining:.2f}",
        "suggested_deposit_deduction": f"{suggested_deduction:.2f}",
        "customer_shortfall": f"{customer_shortfall:.2f}",
        "projected_deposit_after": f"{projected_deposit_after:.2f}",
        "can_charge": len(blockers) == 0 and suggested_deduction > MONEY_ZERO,
        "blockers": blockers,
    }


@transaction.atomic
def charge_overstay_from_security_deposit(
    *,
    subscription: Subscription,
    performed_by,
    as_of_date=None,
    days_basis=None,
    item_rate_overrides=None,
    charge_amount=None,
    reason: str = "",
    idempotency_key: str = "",
    inspection=None,
) -> dict:
    """Deduct per-item daily-yield overstay charges from held security deposit.

    - Strictly append-only (`RentLeaseDepositTransaction(type=OVERSTAY_CHARGE)`).
    - Idempotent via `idempotency_key` and prior charged-amount subtraction.
    - Posts through `post_security_deposit_overstay_charge` (Dr Liability / Cr Rent/Lease Income).
    """
    from subscriptions.models import RentLeaseDepositTransactionStatus

    if not performed_by:
        raise ValidationError({"detail": "performed_by is required."})

    locked_sub = Subscription.objects.select_for_update(of=("self",)).get(pk=subscription.pk)
    if locked_sub.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError({"subscription": "Overstay charges apply only to RENT and LEASE contracts."})
    if locked_sub.status in _DATE_TERMINAL_STATUSES:
        raise ValidationError({"detail": f"Cannot charge overstay on a contract in status '{locked_sub.status}'."})

    norm_key = (idempotency_key or "").strip()
    if norm_key:
        existing_tx = RentLeaseDepositTransaction.objects.filter(
            subscription=locked_sub,
            transaction_type=RentLeaseDepositTransactionType.OVERSTAY_CHARGE,
            status=RentLeaseDepositTransactionStatus.ACTIVE,
            idempotency_key=norm_key,
        ).first()
        if existing_tx is not None:
            dep_after = ensure_security_deposit_demand(subscription=locked_sub, performed_by=performed_by)
            return {
                "created": False,
                "transaction_id": existing_tx.id,
                "transaction_number": existing_tx.transaction_number,
                "deducted_amount": f"{q2(existing_tx.amount or MONEY_ZERO):.2f}",
                "shortfall_amount": str((existing_tx.metadata or {}).get("shortfall_amount", "0.00")),
                "bridge_result": {"status": "ALREADY_POSTED", "reason": "Idempotent replay."},
                "deposit_after": {
                    "collected_amount": f"{q2(dep_after.collected_amount):.2f}",
                    "deducted_amount": f"{q2(dep_after.deducted_amount):.2f}",
                    "held_amount": f"{q2(dep_after.held_amount):.2f}",
                    "refundable_amount": f"{q2(dep_after.refundable_amount):.2f}",
                },
                "preview": calculate_rent_lease_overstay_preview(
                    subscription=locked_sub,
                    as_of_date=as_of_date,
                    days_basis=days_basis,
                    item_rate_overrides=item_rate_overrides,
                ),
            }

    preview = calculate_rent_lease_overstay_preview(
        subscription=locked_sub,
        as_of_date=as_of_date,
        days_basis=days_basis,
        item_rate_overrides=item_rate_overrides,
    )
    net_chargeable = q2(Decimal(str(preview["net_chargeable_amount"])))
    if preview["overstay_days"] <= 0:
        raise ValidationError({"as_of_date": "Contract has not passed its end / expected return date."})
    if net_chargeable <= MONEY_ZERO:
        raise ValidationError(
            {"detail": "No uncharged overstay amount remains for this date."}
        )

    deposit_demand = RentLeaseBillingDemand.objects.select_for_update(of=("self",)).filter(
        subscription=locked_sub,
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
    ).first()
    if deposit_demand is None:
        deposit_demand = ensure_security_deposit_demand(subscription=locked_sub, performed_by=performed_by)
        deposit_demand = RentLeaseBillingDemand.objects.select_for_update(of=("self",)).get(pk=deposit_demand.pk)

    refundable_before = q2(max(deposit_demand.collected_amount - deposit_demand.deducted_amount, MONEY_ZERO))
    if charge_amount not in (None, ""):
        deduct_amount = q2(Decimal(str(charge_amount)))
        if deduct_amount <= MONEY_ZERO:
            raise ValidationError({"charge_amount": "Charge amount must be greater than zero."})
        if deduct_amount > net_chargeable:
            raise ValidationError(
                {
                    "charge_amount": (
                        f"Charge amount (₹{deduct_amount:.2f}) exceeds net chargeable overstay "
                        f"(₹{net_chargeable:.2f})."
                    )
                }
            )
        if deduct_amount > refundable_before:
            raise ValidationError(
                {
                    "charge_amount": (
                        f"Charge amount (₹{deduct_amount:.2f}) exceeds refundable security deposit "
                        f"(₹{refundable_before:.2f})."
                    )
                }
            )
    else:
        deduct_amount = q2(min(net_chargeable, refundable_before))
        if deduct_amount <= MONEY_ZERO:
            raise ValidationError(
                {
                    "detail": (
                        f"No refundable security deposit remains to deduct overstay charge "
                        f"(customer shortfall: ₹{net_chargeable:.2f})."
                    )
                }
            )

    shortfall_amount = q2(max(net_chargeable - deduct_amount, MONEY_ZERO))
    profile = _require_rent_lease_profile(locked_sub)

    deposit_demand.deducted_amount = q2(deposit_demand.deducted_amount + deduct_amount)
    deposit_demand.refundable_amount = q2(max(deposit_demand.collected_amount - deposit_demand.deducted_amount, MONEY_ZERO))
    deposit_demand.held_amount = deposit_demand.refundable_amount
    deposit_demand.save(update_fields=["deducted_amount", "refundable_amount", "held_amount", "updated_at"])

    profile.deduction_amount = q2(Decimal(str(profile.deduction_amount or MONEY_ZERO)) + deduct_amount)
    profile.refundable_security_deposit = deposit_demand.refundable_amount
    profile.refund_status = ContractRefundStatus.PARTIAL
    profile.save(update_fields=["deduction_amount", "refundable_security_deposit", "refund_status", "updated_at"])

    auto_reason = (
        f"Overstay charge: {preview['overstay_days']} day(s) past {preview['contract_end_date']} "
        f"(as of {preview['effective_return_date']}) across {len(preview['items'])} item(s) "
        f"@ daily yield ({preview['days_basis']}-day basis)"
    )
    user_reason = (reason or "").strip()
    final_reason = f"{auto_reason} — {user_reason}" if user_reason else auto_reason

    overstay_tx = RentLeaseDepositTransaction.objects.create(
        subscription=locked_sub,
        demand=deposit_demand,
        inspection=inspection,
        customer=locked_sub.customer,
        plan_type=locked_sub.plan_type,
        transaction_type=RentLeaseDepositTransactionType.OVERSTAY_CHARGE,
        amount=deduct_amount,
        transaction_date=timezone.localdate(),
        idempotency_key=norm_key,
        reason=final_reason[:500],
        performed_by=performed_by,
        created_by=performed_by,
        metadata={
            "event": "OVERSTAY_DAILY_YIELD_CHARGE",
            "contract_end_date": preview["contract_end_date"],
            "as_of_date": preview["effective_return_date"],
            "overstay_days": preview["overstay_days"],
            "days_basis": preview["days_basis"],
            "gross_overstay_amount": preview["gross_overstay_amount"],
            "previously_charged_amount": preview["already_charged_amount"],
            "net_chargeable_amount": preview["net_chargeable_amount"],
            "deducted_amount": f"{deduct_amount:.2f}",
            "shortfall_amount": f"{shortfall_amount:.2f}",
            "items": preview["items"],
        },
    )

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=locked_sub,
        performed_by=performed_by,
        metadata={
            "event": "RENT_LEASE_OVERSTAY_CHARGE_DEDUCTED",
            "deposit_transaction_id": overstay_tx.id,
            "transaction_number": overstay_tx.transaction_number,
            "contract_end_date": preview["contract_end_date"],
            "as_of_date": preview["effective_return_date"],
            "overstay_days": preview["overstay_days"],
            "deducted_amount": f"{deduct_amount:.2f}",
            "shortfall_amount": f"{shortfall_amount:.2f}",
        },
    )

    from contracts.services.rent_lease_accounting_bridge_service import (
        post_security_deposit_overstay_charge,
    )

    bridge_result = post_security_deposit_overstay_charge(overstay_tx, performed_by=performed_by)
    updated_preview = calculate_rent_lease_overstay_preview(
        subscription=locked_sub,
        as_of_date=as_of_date,
        days_basis=days_basis,
        item_rate_overrides=item_rate_overrides,
    )

    return {
        "created": True,
        "transaction_id": overstay_tx.id,
        "transaction_number": overstay_tx.transaction_number,
        "deducted_amount": f"{deduct_amount:.2f}",
        "shortfall_amount": f"{shortfall_amount:.2f}",
        "bridge_result": bridge_result,
        "deposit_after": {
            "collected_amount": f"{q2(deposit_demand.collected_amount):.2f}",
            "deducted_amount": f"{q2(deposit_demand.deducted_amount):.2f}",
            "held_amount": f"{q2(deposit_demand.held_amount):.2f}",
            "refundable_amount": f"{q2(deposit_demand.refundable_amount):.2f}",
        },
        "preview": updated_preview,
    }
