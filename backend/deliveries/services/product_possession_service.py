"""Product possession tracking service."""
from __future__ import annotations

from datetime import date as date_cls

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from subscriptions.models import (
    AuditLog,
    PlanType,
    PossessionStatus,
    ProductPossession,
    Subscription,
    SubscriptionStatus,
)
from subscriptions.services.audit_service import log_audit


def _add_months(anchor, months: int):
    """Same day-of-month arithmetic the rent schedule uses, clamped to 28."""
    year = anchor.year + (anchor.month - 1 + months) // 12
    month = (anchor.month - 1 + months) % 12 + 1
    day = min(anchor.day, 28)
    return anchor.replace(year=year, month=month, day=day)


def derive_expected_return_date(subscription: Subscription):
    """Contract end = start date + tenure. Pure arithmetic, no judgement.

    Leaving this blank made every rent contract look like it had no end date,
    so nothing could tell an operator a return was due.
    """
    start = getattr(subscription, "start_date", None)
    tenure = int(getattr(subscription, "tenure_months", 0) or 0)
    if start is None or tenure <= 0:
        return None
    return _add_months(start, tenure)


def resolve_serial_number(subscription: Subscription) -> str:
    """Serial of the rental asset linked to this contract, when there is one."""
    from subscriptions.models import RentalAsset

    asset = (
        RentalAsset.objects.filter(current_subscription=subscription)
        .exclude(serial_no="")
        .order_by("id")
        .first()
    )
    return asset.serial_no if asset else ""


@transaction.atomic
def create_possession_record(
    *,
    subscription: Subscription,
    handover_date=None,
    expected_return_date=None,
    serial_number: str = "",
    handover_condition_notes: str = "",
    performed_by,
) -> ProductPossession:
    """Create a PENDING_HANDOVER possession record. Idempotent."""
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValidationError("Possession tracking is only for RENT and LEASE contracts.")

    existing = ProductPossession.objects.filter(subscription=subscription).first()
    if existing:
        return existing

    # Derive rather than leave blank: the caller rarely passes these, and both
    # are computable from the contract itself.
    resolved_return_date = expected_return_date or derive_expected_return_date(subscription)
    resolved_serial = (serial_number or "").strip() or resolve_serial_number(subscription)

    possession = ProductPossession.objects.create(
        subscription=subscription,
        product=subscription.product,
        customer=subscription.customer,
        status=PossessionStatus.PENDING_HANDOVER,
        handover_date=handover_date,
        expected_return_date=resolved_return_date,
        serial_number=resolved_serial,
        handover_condition_notes=(handover_condition_notes or "").strip(),
    )

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_POSSESSION_CREATED,
        instance=subscription,
        performed_by=performed_by,
        metadata={"possession_id": possession.pk},
    )
    return possession


@transaction.atomic
def record_handover(
    *,
    possession: ProductPossession,
    handed_over_by,
    handover_date=None,
    handover_condition_notes: str = "",
) -> ProductPossession:
    if possession.status != PossessionStatus.PENDING_HANDOVER:
        raise ValidationError(
            f"Cannot record handover; current status is '{possession.status}'."
        )

    possession.status = PossessionStatus.WITH_CUSTOMER
    possession.handover_date = handover_date or possession.handover_date or timezone.localdate()
    possession.handed_over_by = handed_over_by
    if handover_condition_notes:
        possession.handover_condition_notes = handover_condition_notes.strip()

    updated = [
        "status", "handover_date", "handed_over_by", "handover_condition_notes", "updated_at",
    ]

    # Backfill derived fields at handover time. The rental asset is usually
    # linked between contract creation and handover, so the serial only becomes
    # knowable now; the expected return date may also have moved if the contract
    # start was rebased.
    if not possession.serial_number:
        serial = resolve_serial_number(possession.subscription)
        if serial:
            possession.serial_number = serial
            updated.append("serial_number")
    if not possession.expected_return_date:
        derived = derive_expected_return_date(possession.subscription)
        if derived:
            possession.expected_return_date = derived
            updated.append("expected_return_date")

    possession.save(update_fields=updated)

    subscription = possession.subscription
    if subscription.status not in (
        SubscriptionStatus.HANDED_OVER, SubscriptionStatus.COMPLETED, SubscriptionStatus.CLOSED
    ):
        from subscriptions.services.state_machine import change_subscription_status
        try:
            change_subscription_status(subscription, SubscriptionStatus.HANDED_OVER)
        except ValidationError:
            pass

    if subscription.plan_type in (PlanType.RENT, PlanType.LEASE):
        from contracts.services.rent_lease_billing_service import ensure_minimum_first_month_demand
        from inventory.services.delivery_bridge_service import sync_delivery_inventory_bridge
        from subscriptions.models import DeliveryStatus, SubscriptionDelivery

        ensure_minimum_first_month_demand(subscription=subscription, performed_by=handed_over_by)

        # Ensure any already-DELIVERED SubscriptionDelivery for this contract
        # has its stock-ledger handover entry synced (idempotent).
        for del_row in SubscriptionDelivery.objects.filter(
            subscription=subscription,
            status=DeliveryStatus.DELIVERED,
        ):
            sync_delivery_inventory_bridge(
                delivery=del_row,
                performed_by=handed_over_by,
            )

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_POSSESSION_UPDATED,
        instance=subscription,
        performed_by=handed_over_by,
        metadata={"status": "WITH_CUSTOMER", "handover_date": str(possession.handover_date)},
    )
    return possession


@transaction.atomic
def initiate_return(
    *,
    possession: ProductPossession,
    performed_by,
    actual_return_date=None,
    return_condition_notes: str = "",
) -> ProductPossession:
    from deliveries.services.delivery_service import get_current_subscription_delivery
    from subscriptions.models import DeliveryStatus

    subscription = possession.subscription
    if possession.status == PossessionStatus.PENDING_HANDOVER:
        delivery = get_current_subscription_delivery(subscription)
        delivered = bool(
            (delivery is not None and delivery.status == DeliveryStatus.DELIVERED)
            or subscription.status == SubscriptionStatus.HANDED_OVER
        )
        if not delivered:
            raise ValidationError(
                f"Cannot initiate return; current status is '{possession.status}'."
            )
        possession.handover_date = possession.handover_date or (
            timezone.localdate(delivery.delivered_at) if (delivery and delivery.delivered_at) else timezone.localdate()
        )
    elif possession.status not in (PossessionStatus.WITH_CUSTOMER, PossessionStatus.RETURN_DUE):
        raise ValidationError(
            f"Cannot initiate return; current status is '{possession.status}'."
        )

    possession.status = PossessionStatus.UNDER_INSPECTION
    possession.actual_return_date = actual_return_date or timezone.localdate()
    possession.returned_to = performed_by
    if return_condition_notes:
        possession.return_condition_notes = return_condition_notes.strip()
    possession.save(update_fields=[
        "status", "handover_date", "actual_return_date", "returned_to", "return_condition_notes", "updated_at",
    ])

    # The product is back but not yet inspected, so the contract is
    # RETURN_PENDING. It used to jump straight to RETURNED, which the state
    # machine rejects from HANDED_OVER — the error was swallowed and the
    # contract stayed HANDED_OVER. RETURNED is set when the inspection is
    # approved (return_inspection_service.complete_inspected_return).
    subscription = possession.subscription
    from subscriptions.services.state_machine import ALLOWED_TRANSITIONS, change_subscription_status

    if SubscriptionStatus.RETURN_PENDING in ALLOWED_TRANSITIONS.get(subscription.status, set()):
        change_subscription_status(subscription, SubscriptionStatus.RETURN_PENDING)

    # Queue the pickup on the delivery so the delivery desk sees it. Stock comes
    # back in when that delivery is marked RETURNED.
    from deliveries.services.delivery_service import (
        get_current_subscription_delivery,
        request_subscription_delivery_return,
    )
    from subscriptions.models import DeliveryStatus

    delivery = get_current_subscription_delivery(subscription)
    if delivery is not None and delivery.status == DeliveryStatus.DELIVERED:
        request_subscription_delivery_return(
            delivery=delivery,
            performed_by=performed_by,
            notes="Return initiated from contract lifecycle.",
        )

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_POSSESSION_UPDATED,
        instance=subscription,
        performed_by=performed_by,
        metadata={"status": "UNDER_INSPECTION", "return_date": str(possession.actual_return_date)},
    )
    return possession


def _parse_optional_iso_date(value, field_label: str):
    if value is None or value == "":
        return None
    if isinstance(value, date_cls):
        return value
    try:
        return date_cls.fromisoformat(str(value).strip())
    except ValueError as exc:
        raise ValidationError(f"Invalid {field_label}. Use YYYY-MM-DD format.") from exc


@transaction.atomic
def amend_return_date(
    *,
    possession: ProductPossession,
    performed_by,
    expected_return_date=None,
    actual_return_date=None,
    reason: str = "",
    return_condition_notes: str = "",
) -> ProductPossession:
    """Amend or delay expected/actual return date with full audit history."""
    from subscriptions.models import InspectionStatus, RentLeaseReturnInspection

    clean_reason = (reason or "").strip()
    if not clean_reason:
        raise ValidationError("A reason is required to amend or delay a return date.")

    if possession.status == PossessionStatus.CLOSED:
        raise ValidationError("Cannot amend return date after possession is CLOSED.")

    parsed_expected = _parse_optional_iso_date(expected_return_date, "expected_return_date")
    parsed_actual = _parse_optional_iso_date(actual_return_date, "actual_return_date")

    if parsed_expected is None and parsed_actual is None:
        raise ValidationError("Provide expected_return_date or actual_return_date to amend.")

    changes: dict[str, dict[str, str | None]] = {}
    update_fields: list[str] = []

    if parsed_expected is not None:
        if possession.handover_date and parsed_expected < possession.handover_date:
            raise ValidationError("Expected return date cannot be earlier than the handover date.")
        if parsed_expected != possession.expected_return_date:
            changes["expected_return_date"] = {
                "old": possession.expected_return_date.isoformat() if possession.expected_return_date else None,
                "new": parsed_expected.isoformat(),
            }
            possession.expected_return_date = parsed_expected
            update_fields.append("expected_return_date")

    if parsed_actual is not None:
        if possession.status not in (
            PossessionStatus.UNDER_INSPECTION,
            PossessionStatus.RETURNED,
            PossessionStatus.MAINTENANCE,
        ):
            raise ValidationError(
                f"Actual return date can only be amended after return has been initiated (current status: '{possession.status}')."
            )
        inspection = RentLeaseReturnInspection.objects.filter(subscription_id=possession.subscription_id).first()
        if inspection and inspection.status == InspectionStatus.APPROVED:
            raise ValidationError("Cannot amend actual return date after return inspection is APPROVED.")
        if possession.handover_date and parsed_actual < possession.handover_date:
            raise ValidationError("Actual return date cannot be earlier than the handover date.")
        if parsed_actual != possession.actual_return_date:
            changes["actual_return_date"] = {
                "old": possession.actual_return_date.isoformat() if possession.actual_return_date else None,
                "new": parsed_actual.isoformat(),
            }
            possession.actual_return_date = parsed_actual
            update_fields.append("actual_return_date")

    if not changes:
        raise ValidationError("New return date must differ from the current return date.")

    clean_notes = (return_condition_notes or "").strip()
    if clean_notes:
        existing_notes = (possession.return_condition_notes or "").strip()
        possession.return_condition_notes = f"{existing_notes}\n{clean_notes}" if existing_notes else clean_notes
        update_fields.append("return_condition_notes")

    update_fields.append("updated_at")
    possession.save(update_fields=update_fields)

    log_audit(
        action_type=AuditLog.ActionType.CONTRACT_POSSESSION_UPDATED,
        instance=possession.subscription,
        performed_by=performed_by,
        metadata={
            "event": "RETURN_DATE_AMENDED",
            "status": possession.status,
            "reason": clean_reason,
            "changes": changes,
        },
    )
    return possession


def get_return_date_history(subscription_id: int) -> list[dict]:
    """Return chronological (newest-first) return date amendment history from AuditLog."""
    rows = (
        AuditLog.objects.filter(
            action_type=AuditLog.ActionType.CONTRACT_POSSESSION_UPDATED,
            model_name="Subscription",
            object_id=subscription_id,
        )
        .select_related("performed_by")
        .order_by("-created_at", "-id")[:25]
    )
    history: list[dict] = []
    for row in rows:
        meta = row.metadata or {}
        if meta.get("event") != "RETURN_DATE_AMENDED":
            continue
        user = row.performed_by
        history.append(
            {
                "at": row.created_at.isoformat() if row.created_at else None,
                "by": getattr(user, "username", None) if user else None,
                "reason": meta.get("reason", ""),
                "changes": meta.get("changes", {}),
            }
        )
    return history
