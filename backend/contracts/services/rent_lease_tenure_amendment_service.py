"""Rent and Lease contract tenure extension & shortening service.

Supports post-activation tenure amendments on RENT and LEASE contracts:
- Extending tenure (e.g. 6 months -> +3, +6, +9, +12 months = 9, 12, 15, 18 months)
- Shortening tenure (e.g. 12 months -> 6 months, minimum 1 month enforced)

Advance EMI (Lucky Plan) contracts remain strictly blocked from tenure
mutations here to preserve batch/draw snapshot integrity.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from contracts.models import Subscription
from contracts.services.rent_lease_billing_service import (
    _add_months,
    _monthly_demand_type,
    generate_monthly_demands_for_subscription,
    recalculate_rent_lease_demand_statuses,
)
from subscriptions.models import (
    AuditLog,
    ContractAmendment,
    PlanType,
    PossessionStatus,
    ProductPossession,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    SubscriptionStatus,
)
from subscriptions.services.audit_service import log_audit

MONEY_ZERO = Decimal("0.00")
MAX_RENT_LEASE_TENURE_MONTHS = 120

_TERMINAL_STATUSES = {
    SubscriptionStatus.CANCELLED,
    SubscriptionStatus.CLOSED,
    SubscriptionStatus.COMPLETED,
    SubscriptionStatus.DEFAULTED,
    SubscriptionStatus.RETURN_PENDING,
    SubscriptionStatus.RETURNED,
    "TERMINATED",
    "REVERSED",
}


def _q2(val: Decimal) -> Decimal:
    return Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _to_int(val: Any, field_name: str) -> int:
    if isinstance(val, bool):
        raise ValidationError(f"{field_name} must be a whole number of months.")
    try:
        parsed = int(str(val).strip())
    except (TypeError, ValueError):
        raise ValidationError(f"{field_name} must be a whole number of months.")
    if str(val).strip() != str(parsed):
        # Catch floats like "3.5"
        try:
            if Decimal(str(val).strip()) != Decimal(parsed):
                raise ValidationError(f"{field_name} must be a whole number of months.")
        except Exception:
            raise ValidationError(f"{field_name} must be a whole number of months.")
    return parsed


def resolve_requested_tenure(
    *,
    subscription: Subscription,
    amendment_type: str,
    raw_values: dict[str, Any] | None,
) -> dict[str, Any]:
    """Parse and validate target tenure months from amendment values."""
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError(
            f"Tenure amendments are only supported for RENT and LEASE contracts (got {subscription.plan_type})."
        )
    if subscription.status in _TERMINAL_STATUSES:
        raise ValidationError(
            f"Contract SUB-{subscription.id} is in terminal status '{subscription.status}' and cannot be amended."
        )

    values = raw_values if isinstance(raw_values, dict) else {}
    current_tenure = int(subscription.tenure_months or 0)
    if current_tenure <= 0:
        raise ValidationError("Current contract tenure must be greater than zero.")

    explicit_target = None
    for key in ("new_tenure_months", "target_tenure_months", "tenure_months", "lease_term"):
        if values.get(key) not in (None, ""):
            explicit_target = _to_int(values.get(key), key)
            break

    extension_delta = None
    for key in ("requested_tenure_extension_months", "extension_months", "additional_months"):
        if values.get(key) not in (None, ""):
            extension_delta = _to_int(values.get(key), key)
            break

    reduction_delta = None
    for key in ("shorten_by_months", "reduction_months"):
        if values.get(key) not in (None, ""):
            reduction_delta = _to_int(values.get(key), key)
            break

    if explicit_target is not None:
        new_tenure = explicit_target
    elif extension_delta is not None:
        if amendment_type == "TENURE_EXTENSION" and extension_delta <= 0:
            raise ValidationError("Additional tenure extension months must be greater than zero.")
        new_tenure = current_tenure + extension_delta
    elif reduction_delta is not None:
        if reduction_delta <= 0:
            raise ValidationError("Reduction months must be greater than zero.")
        new_tenure = current_tenure - reduction_delta
    else:
        raise ValidationError(
            "Specify 'new_tenure_months' or 'requested_tenure_extension_months' (e.g. 3, 6, 9, 12)."
        )

    if new_tenure < 1:
        raise ValidationError(
            "Contract tenure must be at least 1 month. Short-term rentals under 1 month still require minimum 1 month rental."
        )
    if new_tenure > MAX_RENT_LEASE_TENURE_MONTHS:
        raise ValidationError(
            f"Contract tenure cannot exceed {MAX_RENT_LEASE_TENURE_MONTHS} months."
        )
    if new_tenure == current_tenure:
        raise ValidationError(
            f"Requested tenure ({new_tenure} months) is already the current contract tenure."
        )
    if amendment_type == "TENURE_EXTENSION" and new_tenure < current_tenure:
        raise ValidationError(
            "Tenure extension must increase tenure beyond current "
            f"{current_tenure} month(s). Use 'LEASE_TERM_CHANGE' to shorten contract tenure."
        )

    direction = "EXTEND" if new_tenure > current_tenure else "SHORTEN"
    delta = new_tenure - current_tenure
    start_date = subscription.start_date or timezone.localdate()
    monthly_type = _monthly_demand_type(subscription)
    cutoff_date = _add_months(start_date, new_tenure)

    existing_demands = list(
        RentLeaseBillingDemand.objects.filter(
            subscription=subscription,
            demand_type=monthly_type,
        ).order_by("billing_period_start", "id")
    )

    demands_to_cancel: list[RentLeaseBillingDemand] = []
    if direction == "SHORTEN":
        blocking_paid: list[RentLeaseBillingDemand] = []
        for demand in existing_demands:
            if demand.status == RentLeaseDemandStatus.CANCELLED:
                continue
            month_num = (demand.metadata or {}).get("billing_month_number")
            beyond_by_month = isinstance(month_num, int) and month_num > new_tenure
            beyond_by_date = (
                demand.billing_period_start is not None
                and demand.billing_period_start >= cutoff_date
            )
            if beyond_by_month or beyond_by_date:
                if _q2(demand.collected_amount or MONEY_ZERO) > MONEY_ZERO:
                    blocking_paid.append(demand)
                elif demand.status in (
                    RentLeaseDemandStatus.PENDING,
                    RentLeaseDemandStatus.OVERDUE,
                    RentLeaseDemandStatus.DRY_RUN,
                ):
                    demands_to_cancel.append(demand)

        if blocking_paid:
            raise ValidationError(
                f"Cannot shorten tenure to {new_tenure} month(s): "
                f"{len(blocking_paid)} month(s) beyond month {new_tenure} already have collected rent."
            )

        today = timezone.localdate()
        if cutoff_date < today and subscription.status in {
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.HANDED_OVER,
            SubscriptionStatus.RETURN_PENDING,
        }:
            raise ValidationError(
                f"Cannot shorten tenure to {new_tenure} month(s) (end date {cutoff_date.isoformat()}) "
                f"while goods are still out past that date (today is {today.isoformat()}). "
                "Record return inspection first or choose a tenure covering elapsed months."
            )

    return {
        "current_tenure": current_tenure,
        "new_tenure": new_tenure,
        "delta": delta,
        "direction": direction,
        "start_date": start_date,
        "current_end_date": _add_months(start_date, current_tenure),
        "new_end_date": cutoff_date,
        "demands_to_cancel": demands_to_cancel,
        "existing_demands": existing_demands,
    }


def preview_rent_lease_tenure_amendment(amendment: ContractAmendment) -> dict[str, Any]:
    """Read-only preview for RENT/LEASE tenure extension or shortening."""
    source = amendment.source_contract()
    if not source:
        raise ValidationError({"detail": "Source rent/lease contract is required for preview."})

    if source.status in _TERMINAL_STATUSES:
        raise ValidationError({"detail": f"Amendment is blocked for terminal contract status '{source.status}'."})

    raw_values = (
        amendment.approved_values
        if (amendment.status == "APPROVED" and amendment.approved_values)
        else amendment.requested_values or amendment.new_values or {}
    )
    monthly_amount = _q2(Decimal(str(source.monthly_amount or MONEY_ZERO)))
    current_tenure = int(source.tenure_months or 0)
    current_total = _q2(Decimal(str(source.total_amount or MONEY_ZERO)))
    start_date = source.start_date or timezone.localdate()
    current_end_date = _add_months(start_date, current_tenure) if current_tenure > 0 else start_date

    profile = (
        getattr(source, "rent_profile", None)
        if source.plan_type == PlanType.RENT
        else getattr(source, "lease_profile", None)
    )
    current_deposit = _q2(Decimal(str(getattr(profile, "security_deposit_amount", None) or MONEY_ZERO)))

    blockers: list[str] = []
    parsed: dict[str, Any] | None = None
    try:
        parsed = resolve_requested_tenure(
            subscription=source,
            amendment_type=amendment.amendment_type,
            raw_values=raw_values,
        )
    except ValidationError as exc:
        if hasattr(exc, "message_dict"):
            blockers.extend(f"{k}: {v}" for k, v in exc.message_dict.items())
        elif hasattr(exc, "messages"):
            blockers.extend(exc.messages)
        else:
            blockers.append(str(exc))

    requested_tenure = parsed["new_tenure"] if parsed else current_tenure
    proposed_total = _q2(monthly_amount * Decimal(requested_tenure))
    proposed_end_date = parsed["new_end_date"] if parsed else current_end_date
    delta = requested_tenure - current_tenure
    direction = parsed["direction"] if parsed else ("EXTEND" if delta > 0 else "SHORTEN")
    demands_to_cancel = parsed["demands_to_cancel"] if parsed else []

    monthly_type = _monthly_demand_type(source)
    all_demands = list(
        RentLeaseBillingDemand.objects.filter(subscription=source, demand_type=monthly_type)
    )
    paid_count = sum(1 for d in all_demands if d.status == RentLeaseDemandStatus.PAID)
    pending_count = sum(
        1
        for d in all_demands
        if d.status in (RentLeaseDemandStatus.PENDING, RentLeaseDemandStatus.OVERDUE, RentLeaseDemandStatus.PARTIAL)
    )

    if parsed:
        if direction == "EXTEND":
            schedule_summary = (
                f"Extends contract by +{delta} month(s) ({current_tenure} → {requested_tenure} months). "
                f"New end date: {proposed_end_date.isoformat()}; future monthly bills continue at ₹{monthly_amount}."
            )
        else:
            schedule_summary = (
                f"Shortens contract by {delta} month(s) ({current_tenure} → {requested_tenure} months). "
                f"Cancels {len(demands_to_cancel)} future uncollected monthly demand(s); new end date: {proposed_end_date.isoformat()}."
            )
    else:
        schedule_summary = "Unable to compute schedule impact until blockers are resolved."

    return {
        "amendment_id": amendment.pk,
        "amendment_type": amendment.amendment_type,
        "amendment_status": amendment.status,
        "contract_type": amendment.contract_type,
        "current_contract_id": source.pk,
        "current_contract_reference": source.contract_reference or source.subscription_number,
        "customer_id": source.customer_id,
        "customer_name": source.customer.name if source.customer else None,
        "current_product": getattr(source.product, "name", None),
        "requested_product_id": None,
        "current_monthly_amount": str(monthly_amount),
        "proposed_monthly_amount": str(monthly_amount),
        "monthly_amount_difference": "0.00",
        "current_tenure_months": current_tenure,
        "requested_tenure_months": requested_tenure,
        "tenure_delta_months": delta,
        "tenure_change_direction": direction,
        "current_total_amount": str(current_total),
        "proposed_total_amount": str(proposed_total),
        "total_amount_difference": str(proposed_total - current_total),
        "current_deposit_amount": str(current_deposit),
        "proposed_deposit_amount": str(current_deposit),
        "deposit_difference": "0.00",
        "current_start_date": start_date.isoformat(),
        "current_end_date": current_end_date.isoformat(),
        "proposed_end_date": proposed_end_date.isoformat(),
        "paid_demand_count": str(paid_count),
        "pending_demand_count": str(pending_count),
        "demands_to_cancel_count": len(demands_to_cancel),
        "demand_schedule_impact_summary": schedule_summary,
        "deposit_liability_risk": "Security deposit unchanged (held until final return & inspection).",
        "accounting_impact_category": "Contract total & future monthly demand schedule updated; collected receipts preserved.",
        "reconciliation_impact_category": "Tenure and expected return date aligned across contract and possession tracking.",
        "delivery_possession_risk": (
            f"Expected return date shifts from {current_end_date.isoformat()} to {proposed_end_date.isoformat()}."
        ),
        "execution_supported": len(blockers) == 0,
        "blocker_reasons": blockers,
    }


@transaction.atomic
def apply_rent_lease_tenure_amendment(
    *,
    amendment: ContractAmendment,
    performed_by,
) -> ContractAmendment:
    """Execute an approved RENT/LEASE tenure extension or shortening."""
    locked_amendment = ContractAmendment.objects.select_for_update(of=("self",)).get(pk=amendment.pk)
    if locked_amendment.status == "IMPLEMENTED":
        raise ValidationError({"detail": "This amendment is already implemented."})
    if locked_amendment.status != "APPROVED":
        raise ValidationError(
            {"detail": f"Cannot implement amendment in status '{locked_amendment.status}'. Must be APPROVED."}
        )
    if locked_amendment.contract_type != "RENT_LEASE" or locked_amendment.amendment_type not in {
        "TENURE_EXTENSION",
        "LEASE_TERM_CHANGE",
    }:
        raise ValidationError({"detail": "Only RENT_LEASE tenure amendments can be executed here."})

    source = locked_amendment.source_contract()
    if not source:
        raise ValidationError({"detail": "Source contract is missing on amendment."})

    subscription = Subscription.objects.select_for_update(of=("self",)).get(pk=source.pk)
    raw_values = (
        locked_amendment.approved_values
        if (locked_amendment.approved_values and len(locked_amendment.approved_values) > 0)
        else locked_amendment.requested_values or locked_amendment.new_values or {}
    )

    parsed = resolve_requested_tenure(
        subscription=subscription,
        amendment_type=locked_amendment.amendment_type,
        raw_values=raw_values,
    )

    old_tenure = parsed["current_tenure"]
    new_tenure = parsed["new_tenure"]
    direction = parsed["direction"]
    old_total = _q2(Decimal(str(subscription.total_amount or MONEY_ZERO)))
    monthly_amount = _q2(Decimal(str(subscription.monthly_amount or MONEY_ZERO)))
    new_total = _q2(monthly_amount * Decimal(new_tenure))
    old_end_date: date = parsed["current_end_date"]
    new_end_date: date = parsed["new_end_date"]

    # Update subscription tenure & total amount
    subscription.tenure_months = new_tenure
    subscription.total_amount = new_total
    subscription.pricing_snapshot = {
        **(subscription.pricing_snapshot or {}),
        "tenure_months": new_tenure,
        "total_amount": str(new_total),
        "previous_tenure_months": old_tenure,
    }
    subscription.save(update_fields=["tenure_months", "total_amount", "pricing_snapshot"])

    # Update possession expected return date
    possession = ProductPossession.objects.select_for_update(of=("self",)).filter(subscription=subscription).first()
    old_expected_return = possession.expected_return_date.isoformat() if (possession and possession.expected_return_date) else None
    if possession is not None:
        possession_update_fields = ["expected_return_date", "updated_at"]
        possession.expected_return_date = new_end_date
        if (
            direction == "EXTEND"
            and possession.status == PossessionStatus.RETURN_DUE
            and new_end_date > timezone.localdate()
        ):
            possession.status = PossessionStatus.WITH_CUSTOMER
            possession_update_fields.append("status")
        possession.save(update_fields=possession_update_fields)

    cancelled_demand_ids: list[int] = []
    created_demands_count = 0

    if direction == "SHORTEN":
        for demand in parsed["demands_to_cancel"]:
            demand.status = RentLeaseDemandStatus.CANCELLED
            demand.metadata = {
                **(demand.metadata or {}),
                "cancelled_reason": "CONTRACT_TENURE_SHORTENED",
                "amendment_id": locked_amendment.pk,
                "new_tenure_months": new_tenure,
            }
            demand.save(update_fields=["status", "metadata", "updated_at"])
            cancelled_demand_ids.append(demand.id)
        recalculate_rent_lease_demand_statuses(subscription=subscription)
    else:
        today = timezone.localdate()
        had_future_schedule = any(
            d.billing_period_start is not None and d.billing_period_start > today
            for d in parsed["existing_demands"]
        )
        gen_result = generate_monthly_demands_for_subscription(
            subscription=subscription,
            generate_full_schedule=had_future_schedule,
            reactivate_shortened=True,
            performed_by=performed_by,
        )
        created_demands_count = int(gen_result.get("created_count", 0))

    now = timezone.now()
    locked_amendment.status = "IMPLEMENTED"
    locked_amendment.implemented_by = performed_by
    locked_amendment.implemented_at = now
    locked_amendment.implemented_values = {
        "phase": "RENT_LEASE_TENURE_AMENDMENT",
        "contract_type": "RENT_LEASE",
        "direction": direction,
        "before": {
            "tenure_months": old_tenure,
            "total_amount": str(old_total),
            "expected_return_date": old_expected_return or old_end_date.isoformat(),
        },
        "after": {
            "tenure_months": new_tenure,
            "total_amount": str(new_total),
            "expected_return_date": new_end_date.isoformat(),
        },
        "cancelled_demand_ids": cancelled_demand_ids,
        "created_or_reactivated_demands_count": created_demands_count,
    }
    locked_amendment.metadata = {
        **(locked_amendment.metadata or {}),
        "implementation_phase": "RENT_LEASE_TENURE_AMENDMENT",
        "tenure_change_direction": direction,
        "cancelled_demand_ids": cancelled_demand_ids,
        "created_or_reactivated_demands_count": created_demands_count,
    }
    locked_amendment.save(
        update_fields=[
            "status",
            "implemented_by",
            "implemented_at",
            "implemented_values",
            "metadata",
            "updated_at",
        ]
    )

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_AMENDMENT_IMPLEMENTED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "amendment_id": locked_amendment.pk,
            "amendment_no": locked_amendment.amendment_no,
            "amendment_type": locked_amendment.amendment_type,
            "contract_type": "RENT_LEASE",
            "direction": direction,
            "old_tenure_months": old_tenure,
            "new_tenure_months": new_tenure,
            "old_total_amount": str(old_total),
            "new_total_amount": str(new_total),
            "new_expected_return_date": new_end_date.isoformat(),
            "cancelled_demands_count": len(cancelled_demand_ids),
            "created_or_reactivated_demands_count": created_demands_count,
        },
    )
    return locked_amendment
