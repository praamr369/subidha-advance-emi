from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Iterable

from django.db import transaction
from django.db.models import Count, Prefetch, Q
from django.utils import timezone
from django.utils.crypto import get_random_string

from subscriptions.models import (
    AuditLog,
    BusinessEventType,
    DeliveryStatus,
    FulfillmentStatus,
    MONEY_ZERO,
    Subscription,
    SubscriptionDelivery,
    q2,
)
from subscriptions.services.business_event_service import append_business_event
from subscriptions.services.audit_service import log_audit


from subscriptions.models import EmiStatus, SubscriptionStatus
from subscriptions.enums import PlanType

ACTIVE_DELIVERY_STATUSES = tuple(SubscriptionDelivery.ACTIVE_STATUSES)
TERMINAL_DELIVERY_STATUSES = tuple(SubscriptionDelivery.TERMINAL_STATUSES)

DELIVERY_ELIGIBILITY_THRESHOLD = Decimal("0.70")


@dataclass
class DeliveryEligibility:
    eligible: bool
    reason: str
    paid_emi_count: int = 0
    total_emi_count: int = 0
    paid_ratio: Decimal = Decimal("0")
    is_winner: bool = False
    is_completed: bool = False
    # RENT / LEASE only — the security deposit is the gate, not EMI progress.
    gate: str = "EMI_ADVANCE"
    deposit_due: Decimal = MONEY_ZERO
    deposit_collected: Decimal = MONEY_ZERO


def _check_rent_lease_delivery_eligibility(
    subscription: Subscription,
) -> DeliveryEligibility:
    """
    RENT and LEASE hand the asset over at the START of the term, against a
    security deposit — there is no advance-EMI build-up to wait for. The gate is
    therefore: has the security deposit actually been collected?

    Truth comes from the SECURITY_DEPOSIT billing demand's ``collected_amount``,
    not from the contract's expected deposit figure, so an uncollected deposit
    cannot release an asset.
    """
    from payments.models import RentLeaseBillingDemand
    from subscriptions.enums import RentLeaseDemandType

    deposit_rows = RentLeaseBillingDemand.objects.filter(
        subscription=subscription,
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
    )
    deposit_due = q2(sum((row.amount for row in deposit_rows), MONEY_ZERO))
    deposit_collected = q2(sum((row.collected_amount for row in deposit_rows), MONEY_ZERO))

    base = {
        "gate": "SECURITY_DEPOSIT",
        "deposit_due": deposit_due,
        "deposit_collected": deposit_collected,
    }

    if not deposit_rows.exists():
        return DeliveryEligibility(
            eligible=False,
            reason=(
                "No security deposit demand has been raised for this contract. "
                "Raise and collect the deposit before handover."
            ),
            **base,
        )

    if deposit_collected <= MONEY_ZERO:
        return DeliveryEligibility(
            eligible=False,
            reason=(
                f"Security deposit not collected (0 of {deposit_due} due). "
                "Collect the deposit before handover."
            ),
            **base,
        )

    if deposit_collected < deposit_due:
        return DeliveryEligibility(
            eligible=False,
            reason=(
                f"Security deposit only part-collected ({deposit_collected} of {deposit_due}). "
                "Collect the balance before handover."
            ),
            **base,
        )

    return DeliveryEligibility(
        eligible=True,
        reason=f"Security deposit collected ({deposit_collected} of {deposit_due}) — delivery eligible.",
        **base,
    )


def check_delivery_eligibility(subscription: Subscription) -> DeliveryEligibility:
    """Check if a subscription meets delivery window eligibility criteria.

    The rule is plan-specific. EMI (Advance EMI / SFEMI) releases the asset
    once enough of the plan is pre-paid or the customer wins the draw. RENT and
    LEASE release it against a collected security deposit — applying the EMI
    threshold there would block every rent contract forever, since rent
    contracts raise no EMI rows at all.
    """
    from payments.models import Emi

    if subscription.plan_type in (PlanType.RENT, PlanType.LEASE):
        return _check_rent_lease_delivery_eligibility(subscription)

    is_winner = subscription.status == SubscriptionStatus.WON
    is_completed = subscription.status == SubscriptionStatus.COMPLETED

    total_emi_count = Emi.objects.filter(subscription=subscription).count()
    paid_emi_count = Emi.objects.filter(
        subscription=subscription,
        status__in=[EmiStatus.PAID, EmiStatus.WAIVED],
    ).count()

    paid_ratio = (
        Decimal(paid_emi_count) / Decimal(total_emi_count)
        if total_emi_count > 0
        else Decimal("0")
    )

    if is_winner:
        return DeliveryEligibility(
            eligible=True,
            reason="Promotional benefit beneficiary — delivery eligible immediately.",
            paid_emi_count=paid_emi_count,
            total_emi_count=total_emi_count,
            paid_ratio=paid_ratio,
            is_winner=True,
        )

    if is_completed:
        return DeliveryEligibility(
            eligible=True,
            reason="All EMIs completed — delivery eligible.",
            paid_emi_count=paid_emi_count,
            total_emi_count=total_emi_count,
            paid_ratio=paid_ratio,
            is_completed=True,
        )

    if paid_ratio >= DELIVERY_ELIGIBILITY_THRESHOLD:
        pct = int(paid_ratio * 100)
        return DeliveryEligibility(
            eligible=True,
            reason=f"{pct}% EMIs paid ({paid_emi_count}/{total_emi_count}) — advance-paid threshold met.",
            paid_emi_count=paid_emi_count,
            total_emi_count=total_emi_count,
            paid_ratio=paid_ratio,
        )

    pct = int(paid_ratio * 100) if total_emi_count > 0 else 0
    return DeliveryEligibility(
        eligible=False,
        reason=f"Only {pct}% EMIs paid ({paid_emi_count}/{total_emi_count}). Need 70%+ or promotional benefit waiver.",
        paid_emi_count=paid_emi_count,
        total_emi_count=total_emi_count,
        paid_ratio=paid_ratio,
    )


def _enforce_delivery_kyc_gate(
    subscription: Subscription, *, delivery_address_snapshot: str | None = None
) -> None:
    """Block delivery/handover when the KYC gate fails (no-op unless enabled).

    Raises a controlled HTTP 400 (``KycGateError``) — never a 500. Direct sale
    and non-gated plans pass straight through.
    """
    from customers.services.kyc_readiness_service import enforce_contract_kyc_gate
    from contracts.services.contract_activation_readiness_service import (
        assert_contract_activation_ready,
    )

    customer_address = (getattr(subscription.customer, "address", "") or "").strip().lower()
    snapshot = (delivery_address_snapshot or "").strip().lower()
    differs = bool(snapshot) and bool(customer_address) and snapshot != customer_address

    enforce_contract_kyc_gate(
        subscription=subscription,
        stage="deliver",
        delivery_address_differs=differs,
    )
    # Additive P0 milestone gate: before the asset leaves the shop, rent/lease
    # also require a collected deposit receipt (and lease an asset-condition
    # proof), EMI an identity proof + signed consent. No-op unless gating is on.
    assert_contract_activation_ready(subscription, stage="handover")

ALLOWED_DELIVERY_TRANSITIONS: dict[str, set[str]] = {
    DeliveryStatus.PENDING: {
        DeliveryStatus.SCHEDULED,
        DeliveryStatus.CANCELLED,
    },
    DeliveryStatus.SCHEDULED: {
        DeliveryStatus.DISPATCHED,
        DeliveryStatus.FAILED,
        DeliveryStatus.CANCELLED,
    },
    DeliveryStatus.DISPATCHED: {
        DeliveryStatus.OUT_FOR_DELIVERY,
        DeliveryStatus.SCHEDULED,
        DeliveryStatus.FAILED,
        DeliveryStatus.CANCELLED,
    },
    DeliveryStatus.OUT_FOR_DELIVERY: {
        DeliveryStatus.DELIVERED,
        DeliveryStatus.FAILED,
    },
    DeliveryStatus.DELIVERED: {
        DeliveryStatus.RETURN_REQUESTED,
    },
    DeliveryStatus.RETURN_REQUESTED: {
        DeliveryStatus.RETURNED,
    },
    DeliveryStatus.FAILED: set(),
    DeliveryStatus.CANCELLED: set(),
    DeliveryStatus.RETURNED: set(),
}


@dataclass(frozen=True)
class DeliverySummary:
    total: int
    pending: int
    scheduled: int
    in_transit: int
    delivered: int
    failed: int
    cancelled: int
    return_requested: int
    returned: int


def get_delivery_queryset():
    return SubscriptionDelivery.objects.select_related(
        "subscription",
        "subscription__customer",
        "subscription__product",
        "subscription__batch",
        "subscription__partner",
        "subscription__lucky_id",
        "created_by",
        "updated_by",
        "admin_override_by",
    ).order_by("-created_at", "-id")


def get_subscription_delivery_prefetch():
    return Prefetch(
        "deliveries",
        queryset=get_delivery_queryset(),
    )


def _money(value) -> str:
    return f"{q2(value or MONEY_ZERO):.2f}"


def _date(value):
    return value.isoformat() if value else None


def _datetime(value):
    return value.isoformat() if value else None


def _subscription_number(subscription: Subscription | None) -> str | None:
    if subscription is None or subscription.pk is None:
        return None
    return f"SUB-{subscription.pk}"


def _generate_delivery_reference() -> str:
    timestamp = timezone.now().strftime("%Y%m%d")
    return f"DLV-{timestamp}-{get_random_string(6).upper()}"


def get_subscription_item_delivery_progress(subscription: Subscription) -> dict:
    """Calculate item-level delivery progress across all delivery batches for a subscription."""
    from deliveries.models import SubscriptionDeliveryItem
    from inventory.services.demand_planning_service import stock_status_for_delivery

    contract_items = (
        list(subscription.contract_items.exclude(status="CLOSED").select_related("product").all())
        if hasattr(subscription, "contract_items") and subscription.contract_items.exclude(status="CLOSED").exists()
        else []
    )

    all_deliveries = list(
        SubscriptionDelivery.objects.filter(subscription=subscription)
        .prefetch_related("delivery_items", "delivery_items__product")
        .order_by("batch_number", "id")
    )

    max_batch = max((getattr(d, "batch_number", 1) for d in all_deliveries), default=0)
    next_batch_number = max_batch + 1

    delivered_qty_by_prod: dict[int, int] = {}
    in_transit_qty_by_prod: dict[int, int] = {}

    for d in all_deliveries:
        is_delivered = d.status == DeliveryStatus.DELIVERED
        is_in_transit = d.status in (
            DeliveryStatus.PENDING,
            DeliveryStatus.SCHEDULED,
            DeliveryStatus.DISPATCHED,
            DeliveryStatus.OUT_FOR_DELIVERY,
        )
        if not (is_delivered or is_in_transit):
            continue

        d_items = list(d.delivery_items.all())
        if d_items:
            for item in d_items:
                pid = item.product_id
                if is_delivered:
                    delivered_qty_by_prod[pid] = delivered_qty_by_prod.get(pid, 0) + item.quantity
                elif is_in_transit:
                    in_transit_qty_by_prod[pid] = in_transit_qty_by_prod.get(pid, 0) + item.quantity
        else:
            pid = subscription.product_id
            if pid:
                if is_delivered:
                    delivered_qty_by_prod[pid] = delivered_qty_by_prod.get(pid, 0) + 1
                elif is_in_transit:
                    in_transit_qty_by_prod[pid] = in_transit_qty_by_prod.get(pid, 0) + 1

    item_rows = []
    total_ordered = 0
    total_delivered = 0
    total_in_transit = 0
    total_remaining = 0

    if contract_items:
        for c_item in contract_items:
            p = c_item.product
            ordered = c_item.quantity
            delivered = delivered_qty_by_prod.get(p.id, 0)
            in_transit = in_transit_qty_by_prod.get(p.id, 0)
            remaining = max(0, ordered - (delivered + in_transit))
            try:
                stock = stock_status_for_delivery(product_id=p.id)
                available_quantity = int(Decimal(str(stock.get("available", 0))))
                stock_status = stock.get("status") or "not available"
            except Exception:
                available_quantity = 0
                stock_status = "not available"

            total_ordered += ordered
            total_delivered += delivered
            total_in_transit += in_transit
            total_remaining += remaining

            item_rows.append({
                "contract_item_id": c_item.id,
                "product_id": p.id,
                "product_name": p.name,
                "product_code": getattr(p, "product_code", "") or "",
                "ordered_quantity": ordered,
                "delivered_quantity": delivered,
                "in_transit_quantity": in_transit,
                "remaining_quantity": remaining,
                "available_quantity": max(0, available_quantity),
                "stock_status": stock_status,
            })
    elif subscription.product:
        from contracts.services.subscription_service import get_subscription_selected_accessories
        from products_core.models import Product

        p = subscription.product
        single_items = [
            {
                "product": p,
                "product_id": p.id,
                "product_name": p.name,
                "product_code": getattr(p, "product_code", "") or "",
                "ordered": 1,
                "is_accessory": False,
                "parent_product_id": None,
            }
        ]
        selected_accessories = get_subscription_selected_accessories(subscription)
        if selected_accessories:
            acc_qty_by_pid: dict[int, int] = {}
            for acc in selected_accessories:
                pid = int(acc["product_id"])
                qty = max(1, int(acc.get("quantity") or 1))
                acc_qty_by_pid[pid] = acc_qty_by_pid.get(pid, 0) + qty
            acc_products = {
                ap.id: ap for ap in Product.objects.filter(id__in=list(acc_qty_by_pid.keys()))
            }
            for acc_pid, acc_qty in acc_qty_by_pid.items():
                ap = acc_products.get(acc_pid)
                if not ap:
                    continue
                single_items.append(
                    {
                        "product": ap,
                        "product_id": ap.id,
                        "product_name": ap.name,
                        "product_code": getattr(ap, "product_code", "") or "",
                        "ordered": acc_qty,
                        "is_accessory": True,
                        "parent_product_id": p.id,
                    }
                )

        for entry in single_items:
            pid = entry["product_id"]
            ordered = entry["ordered"]
            delivered = delivered_qty_by_prod.get(pid, 0)
            in_transit = in_transit_qty_by_prod.get(pid, 0)
            remaining = max(0, ordered - (delivered + in_transit))
            try:
                stock = stock_status_for_delivery(product_id=pid)
                available_quantity = int(Decimal(str(stock.get("available", 0))))
                stock_status = stock.get("status") or "not available"
            except Exception:
                available_quantity = 0
                stock_status = "not available"

            total_ordered += ordered
            total_delivered += delivered
            total_in_transit += in_transit
            total_remaining += remaining

            item_rows.append({
                "contract_item_id": None,
                "product_id": pid,
                "product_name": entry["product_name"],
                "product_code": entry["product_code"],
                "is_accessory": entry["is_accessory"],
                "parent_product_id": entry["parent_product_id"],
                "ordered_quantity": ordered,
                "delivered_quantity": delivered,
                "in_transit_quantity": in_transit,
                "remaining_quantity": remaining,
                "available_quantity": max(0, available_quantity),
                "stock_status": stock_status,
            })

    if total_ordered > 0 and total_delivered >= total_ordered:
        fulfillment_status = FulfillmentStatus.DELIVERED
    elif total_delivered > 0:
        fulfillment_status = FulfillmentStatus.PARTIALLY_DELIVERED
    else:
        fulfillment_status = FulfillmentStatus.PENDING

    return {
        "items": item_rows,
        "total_ordered": total_ordered,
        "total_delivered": total_delivered,
        "total_in_transit": total_in_transit,
        "total_remaining": total_remaining,
        "fulfillment_status": fulfillment_status,
        "next_batch_number": next_batch_number,
        "is_multi_item": len(item_rows) > 1 or total_ordered > 1,
        "has_remaining": total_remaining > 0,
        "batches_count": len(all_deliveries),
    }


def _next_fulfillment_status(subscription: Subscription, delivery: SubscriptionDelivery | None = None) -> str:
    all_deliveries = list(subscription.deliveries.all())
    if any(d.status == DeliveryStatus.RETURNED for d in all_deliveries):
        return FulfillmentStatus.RETURNED
    if any(d.status == DeliveryStatus.RETURN_REQUESTED for d in all_deliveries):
        return FulfillmentStatus.RETURN_REQUESTED

    progress = get_subscription_item_delivery_progress(subscription)
    return progress["fulfillment_status"]


def _get_prefetched_deliveries(subscription: Subscription) -> list[SubscriptionDelivery] | None:
    prefetched = getattr(subscription, "_prefetched_objects_cache", {})
    if "deliveries" not in prefetched:
        return None
    deliveries = prefetched["deliveries"]
    return list(deliveries) if isinstance(deliveries, Iterable) else None


def get_current_subscription_delivery(subscription: Subscription) -> SubscriptionDelivery | None:
    deliveries = _get_prefetched_deliveries(subscription)
    if deliveries is None:
        deliveries = list(
            get_delivery_queryset().filter(subscription=subscription)
        )

    active = [delivery for delivery in deliveries if delivery.status in ACTIVE_DELIVERY_STATUSES]
    if active:
        return sorted(active, key=lambda row: (row.created_at, row.id), reverse=True)[0]

    if not deliveries:
        return None

    return sorted(deliveries, key=lambda row: (row.created_at, row.id), reverse=True)[0]


def sync_subscription_fulfillment_status(subscription: Subscription) -> Subscription:
    prefetched = getattr(subscription, "_prefetched_objects_cache", None)
    if isinstance(prefetched, dict):
        prefetched.pop("deliveries", None)

    next_status = _next_fulfillment_status(subscription)

    if subscription.fulfillment_status != next_status:
        subscription.fulfillment_status = next_status
        subscription.save(update_fields=["fulfillment_status"])

    if next_status in {
        FulfillmentStatus.DELIVERED,
        FulfillmentStatus.PARTIALLY_DELIVERED,
        FulfillmentStatus.RETURN_REQUESTED,
        FulfillmentStatus.RETURNED,
    }:
        from inventory.services.purchase_need_reconciliation_service import (
            reconcile_contract_needs_after_delivery,
        )

        reconcile_contract_needs_after_delivery(subscription_id=subscription.id)

    return subscription


def serialize_delivery_record(
    delivery: SubscriptionDelivery,
    *,
    include_subscription: bool = True,
) -> dict:
    subscription = delivery.subscription if include_subscription else None

    d_items = (
        [
            {
                "id": it.id,
                "product_id": it.product_id,
                "product_name": it.product.name,
                "product_code": getattr(it.product, "product_code", "") or "",
                "quantity": it.quantity,
                "contract_item_id": it.contract_item_id,
                "notes": it.notes,
            }
            for it in delivery.delivery_items.select_related("product").all()
        ]
        if hasattr(delivery, "delivery_items")
        else []
    )

    return {
        "id": delivery.id,
        "subscription": delivery.subscription_id,
        "subscription_id": delivery.subscription_id,
        "subscription_number": _subscription_number(subscription),
        "batch_number": getattr(delivery, "batch_number", 1),
        "customer_id": getattr(subscription, "customer_id", None),
        "customer_name": getattr(getattr(subscription, "customer", None), "name", None),
        "customer_phone": getattr(getattr(subscription, "customer", None), "phone", None),
        "plan_type": getattr(subscription, "plan_type", None),
        "product_id": getattr(subscription, "product_id", None),
        "product_name": getattr(getattr(subscription, "product", None), "name", None),
        "product_code": getattr(getattr(subscription, "product", None), "product_code", None),
        "batch_id": getattr(subscription, "batch_id", None),
        "batch_code": getattr(getattr(subscription, "batch", None), "batch_code", None),
        "partner_id": getattr(subscription, "partner_id", None),
        "partner_username": getattr(getattr(subscription, "partner", None), "username", None),
        "lucky_id": getattr(subscription, "lucky_id_id", None),
        "lucky_number": getattr(getattr(subscription, "lucky_id", None), "lucky_number", None),
        "status": delivery.status,
        "delivery_reference": delivery.delivery_reference,
        "scheduled_date": _date(delivery.scheduled_date),
        "dispatched_at": _datetime(delivery.dispatched_at),
        "out_for_delivery_at": _datetime(delivery.out_for_delivery_at),
        "delivered_at": _datetime(delivery.delivered_at),
        "failed_at": _datetime(delivery.failed_at),
        "cancelled_at": _datetime(delivery.cancelled_at),
        "return_requested_at": _datetime(delivery.return_requested_at),
        "returned_at": _datetime(delivery.returned_at),
        "receiver_name": delivery.receiver_name,
        "receiver_phone": delivery.receiver_phone,
        "delivery_address_snapshot": delivery.delivery_address_snapshot,
        "notes": delivery.notes,
        "failure_reason": delivery.failure_reason,
        "created_by_id": delivery.created_by_id,
        "created_by_username": getattr(delivery.created_by, "username", None),
        "updated_by_id": delivery.updated_by_id,
        "updated_by_username": getattr(delivery.updated_by, "username", None),
        "created_at": _datetime(delivery.created_at),
        "updated_at": _datetime(delivery.updated_at),
        "is_terminal": delivery.is_terminal,
        "is_active_delivery": delivery.is_active_delivery,
        "fulfillment_status": getattr(subscription, "fulfillment_status", None),
        "delivery_items": d_items,
    }


def build_subscription_delivery_summary(subscription: Subscription) -> dict | None:
    current = get_current_subscription_delivery(subscription)
    if current is None:
        return None

    payload = serialize_delivery_record(current)
    payload["history_count"] = (
        len(_get_prefetched_deliveries(subscription) or [])
        if _get_prefetched_deliveries(subscription) is not None
        else subscription.deliveries.count()
    )
    payload["delivery_status"] = current.status
    return payload


def build_subscription_delivery_history(subscription: Subscription) -> list[dict]:
    deliveries = _get_prefetched_deliveries(subscription)
    if deliveries is None:
        deliveries = list(get_delivery_queryset().filter(subscription=subscription))
    return [serialize_delivery_record(delivery) for delivery in deliveries]


def build_delivery_report_summary(queryset) -> dict:
    summary = queryset.aggregate(
        total=Count("id"),
        pending=Count("id", filter=Q(status=DeliveryStatus.PENDING)),
        scheduled=Count("id", filter=Q(status=DeliveryStatus.SCHEDULED)),
        dispatched=Count("id", filter=Q(status=DeliveryStatus.DISPATCHED)),
        out_for_delivery=Count("id", filter=Q(status=DeliveryStatus.OUT_FOR_DELIVERY)),
        delivered=Count("id", filter=Q(status=DeliveryStatus.DELIVERED)),
        failed=Count("id", filter=Q(status=DeliveryStatus.FAILED)),
        cancelled=Count("id", filter=Q(status=DeliveryStatus.CANCELLED)),
        return_requested=Count(
            "id",
            filter=Q(status=DeliveryStatus.RETURN_REQUESTED),
        ),
        returned=Count("id", filter=Q(status=DeliveryStatus.RETURNED)),
    )

    return {
        "total": summary["total"] or 0,
        "pending": summary["pending"] or 0,
        "scheduled": summary["scheduled"] or 0,
        "in_transit": (summary["dispatched"] or 0) + (summary["out_for_delivery"] or 0),
        "dispatched": summary["dispatched"] or 0,
        "out_for_delivery": summary["out_for_delivery"] or 0,
        "delivered": summary["delivered"] or 0,
        "failed": summary["failed"] or 0,
        "cancelled": summary["cancelled"] or 0,
        "return_requested": summary["return_requested"] or 0,
        "returned": summary["returned"] or 0,
    }


def _active_delivery_for_subscription(subscription: Subscription) -> SubscriptionDelivery | None:
    return (
        get_delivery_queryset()
        .filter(
            subscription=subscription,
            status__in=ACTIVE_DELIVERY_STATUSES,
        )
        .first()
    )


def _write_delivery_audit(
    *,
    action_type: str,
    delivery: SubscriptionDelivery,
    performed_by,
    metadata: dict | None = None,
):
    payload = {
        "delivery_id": delivery.id,
        "subscription_id": delivery.subscription_id,
        "delivery_reference": delivery.delivery_reference,
        "actor_id": getattr(performed_by, "id", None),
    }
    if metadata:
        payload.update(metadata)

    log_audit(
        action_type=action_type,
        instance=delivery,
        performed_by=performed_by,
        metadata=payload,
    )


@transaction.atomic
def create_subscription_delivery(
    *,
    subscription: Subscription,
    performed_by=None,
    status: str = DeliveryStatus.PENDING,
    delivery_reference: str | None = None,
    scheduled_date=None,
    receiver_name: str = "",
    receiver_phone: str = "",
    delivery_address_snapshot: str = "",
    notes: str = "",
    admin_override: bool = False,
    admin_override_reason: str = "",
    batch_number: int | None = None,
    items: list[dict] | None = None,
    van_number: str | None = None,
    transport_boy_name: str | None = None,
    transport_boy_phone: str | None = None,
    van_fare=None,
    transport_notes: str | None = None,
):
    progress = get_subscription_item_delivery_progress(subscription)
    if progress["total_remaining"] <= 0:
        if progress["total_delivered"] >= progress["total_ordered"] and progress["total_ordered"] > 0:
            raise ValueError(
                "All items for this subscription are already delivered. Use the audited return workflow "
                "instead of creating another delivery."
            )
        raise ValueError(
            "All remaining items for this subscription are already scheduled or in transit."
        )

    # Determine batch number
    if batch_number is not None and int(batch_number) > 0:
        batch_num = int(batch_number)
        if SubscriptionDelivery.objects.filter(subscription=subscription, batch_number=batch_num).exists():
            raise ValueError(f"Delivery batch #{batch_num} already exists for this subscription.")
    else:
        batch_num = progress["next_batch_number"]

    # Validate or compute items to include in this delivery batch
    target_items = []
    if items:
        for it in items:
            p_id = it.get("product_id")
            qty = int(it.get("quantity", 0))
            if qty <= 0:
                continue
            matching = next((r for r in progress["items"] if r["product_id"] == p_id), None)
            if not matching:
                raise ValueError(f"Product ID {p_id} does not belong to this subscription contract.")
            if qty > matching["remaining_quantity"]:
                raise ValueError(
                    f"Requested quantity ({qty}) for {matching['product_name']} exceeds remaining "
                    f"undelivered quantity ({matching['remaining_quantity']})."
                )
            target_items.append({
                "product_id": p_id,
                "quantity": qty,
                "contract_item_id": it.get("contract_item_id") or matching.get("contract_item_id"),
                "is_accessory": bool(matching.get("is_accessory", False)),
                "parent_product_id": matching.get("parent_product_id"),
                "notes": it.get("notes", "") or "",
            })
    else:
        # Default: auto-populate all remaining items
        for r in progress["items"]:
            if r["remaining_quantity"] > 0:
                target_items.append({
                    "product_id": r["product_id"],
                    "quantity": r["remaining_quantity"],
                    "contract_item_id": r.get("contract_item_id"),
                    "is_accessory": bool(r.get("is_accessory", False)),
                    "parent_product_id": r.get("parent_product_id"),
                    "notes": "",
                })

    if not target_items:
        raise ValueError("No items selected or available for this delivery batch.")

    # A scheduled batch must be ready item-by-item.  Pending batches may contain
    # unavailable lines, allowing the operator to keep one contract visible while
    # scheduling only the lines that can actually move today.
    if str(status or "").strip().upper() == DeliveryStatus.SCHEDULED:
        for item in target_items:
            progress_item = next(
                row for row in progress["items"]
                if row["product_id"] == item["product_id"]
                and row.get("contract_item_id") == item.get("contract_item_id")
            )
            if item["quantity"] > progress_item.get("available_quantity", 0):
                raise ValueError(
                    f"{progress_item['product_name']} has only "
                    f"{progress_item.get('available_quantity', 0)} available; "
                    "leave it out of this scheduled batch and deliver it later."
                )

    _enforce_delivery_kyc_gate(
        subscription, delivery_address_snapshot=delivery_address_snapshot
    )

    eligibility = check_delivery_eligibility(subscription)
    if not eligibility.eligible and not admin_override:
        raise ValueError(
            f"Delivery not eligible: {eligibility.reason} "
            f"Admin can force-release with override."
        )

    if admin_override and not eligibility.eligible:
        if not admin_override_reason.strip():
            raise ValueError("Admin override reason is required when force-releasing delivery.")

    normalized_status = (status or DeliveryStatus.PENDING).strip().upper()
    if normalized_status not in {DeliveryStatus.PENDING, DeliveryStatus.SCHEDULED}:
        raise ValueError("New deliveries can start only in PENDING or SCHEDULED status.")

    override_at = None
    override_by = None
    if admin_override and not eligibility.eligible:
        override_at = timezone.now()
        override_by = performed_by

    from deliveries.models import TransportFareSourceType
    from deliveries.services.transport_finance_service import (
        sync_transport_fare_for_source,
        to_fare_decimal,
    )

    resolved_van_number = (
        van_number.strip()
        if van_number is not None
        else (getattr(subscription, "van_number", "") or "").strip()
    )
    resolved_boy_name = (
        transport_boy_name.strip()
        if transport_boy_name is not None
        else (getattr(subscription, "transport_boy_name", "") or "").strip()
    )
    resolved_boy_phone = (
        transport_boy_phone.strip()
        if transport_boy_phone is not None
        else (getattr(subscription, "transport_boy_phone", "") or "").strip()
    )
    resolved_van_fare = (
        to_fare_decimal(van_fare)
        if van_fare is not None
        else to_fare_decimal(getattr(subscription, "van_fare", "0.00"))
    )
    resolved_transport_notes = (
        transport_notes.strip()
        if transport_notes is not None
        else (getattr(subscription, "transport_notes", "") or "").strip()
    )

    delivery = SubscriptionDelivery.objects.create(
        subscription=subscription,
        batch_number=batch_num,
        status=normalized_status,
        delivery_reference=(delivery_reference or _generate_delivery_reference()),
        scheduled_date=scheduled_date,
        receiver_name=receiver_name or subscription.customer.name,
        receiver_phone=receiver_phone or subscription.customer.phone,
        delivery_address_snapshot=delivery_address_snapshot or subscription.customer.address,
        notes=notes or "",
        van_number=resolved_van_number,
        transport_boy_name=resolved_boy_name,
        transport_boy_phone=resolved_boy_phone,
        van_fare=resolved_van_fare,
        transport_notes=resolved_transport_notes,
        admin_override=bool(admin_override and not eligibility.eligible),
        admin_override_reason=admin_override_reason.strip() if (admin_override and not eligibility.eligible) else "",
        admin_override_by=override_by,
        admin_override_at=override_at,
        created_by=performed_by,
        updated_by=performed_by,
    )
    sync_transport_fare_for_source(
        source_type=TransportFareSourceType.SUBSCRIPTION_DELIVERY,
        source_instance=delivery,
        performed_by=performed_by,
    )

    from deliveries.models import SubscriptionDeliveryItem
    from contracts.models import ContractItem
    contract_item_map = {
        ci.id: ci
        for ci in ContractItem.objects.filter(
            id__in=[it.get("contract_item_id") for it in target_items if it.get("contract_item_id")]
        ).select_related("parent_item")
    }
    for it in target_items:
        ci = contract_item_map.get(it.get("contract_item_id"))
        SubscriptionDeliveryItem.objects.create(
            delivery=delivery,
            product_id=it["product_id"],
            quantity=it["quantity"],
            contract_item_id=it.get("contract_item_id"),
            is_accessory=bool(getattr(ci, "is_accessory", False)) if ci else bool(it.get("is_accessory", False)),
            parent_product_id=(
                (ci.parent_item.product_id if (ci and ci.parent_item_id) else None)
                if ci
                else it.get("parent_product_id")
            ),
            notes=it.get("notes", ""),
        )

    sync_subscription_fulfillment_status(subscription)

    _write_delivery_audit(
        action_type=AuditLog.ActionType.DELIVERY_CREATED,
        delivery=delivery,
        performed_by=performed_by,
        metadata={
            "status": delivery.status,
            "scheduled_date": _date(delivery.scheduled_date),
            "batch_number": delivery.batch_number,
            "items_count": len(target_items),
        },
    )
    append_business_event(
        event_type=BusinessEventType.DELIVERY_CREATED,
        source_module="subscriptions.services.delivery_service.create_subscription_delivery",
        actor_user=performed_by,
        customer=subscription.customer,
        subscription=subscription,
        batch=subscription.batch,
        lucky_id=subscription.lucky_id,
        payload={
            "delivery_id": delivery.id,
            "status": delivery.status,
            "delivery_reference": delivery.delivery_reference,
            "batch_number": delivery.batch_number,
        },
    )

    return delivery


@transaction.atomic
def update_subscription_delivery_metadata(
    *,
    delivery: SubscriptionDelivery,
    performed_by=None,
    scheduled_date=None,
    receiver_name: str | None = None,
    receiver_phone: str | None = None,
    delivery_address_snapshot: str | None = None,
    notes: str | None = None,
    failure_reason: str | None = None,
    van_number: str | None = None,
    transport_boy_name: str | None = None,
    transport_boy_phone: str | None = None,
    van_fare=None,
    transport_notes: str | None = None,
):
    changed_fields: dict[str, str | None] = {}

    for field, value in {
        "scheduled_date": scheduled_date,
        "receiver_name": receiver_name,
        "receiver_phone": receiver_phone,
        "delivery_address_snapshot": delivery_address_snapshot,
        "notes": notes,
        "failure_reason": failure_reason,
    }.items():
        if value is None:
            continue

        current = getattr(delivery, field)
        next_value = value.strip() if isinstance(value, str) else value
        if current != next_value:
            setattr(delivery, field, next_value)
            changed_fields[field] = (
                next_value.isoformat() if hasattr(next_value, "isoformat") else str(next_value)
            )

    from deliveries.models import TransportFareSourceType
    from deliveries.services.transport_finance_service import (
        apply_transport_fields,
        sync_transport_fare_for_source,
    )

    transport_changed = apply_transport_fields(
        delivery,
        van_number=van_number,
        transport_boy_name=transport_boy_name,
        transport_boy_phone=transport_boy_phone,
        van_fare=van_fare,
        transport_notes=transport_notes,
    )
    for t_field in transport_changed:
        t_val = getattr(delivery, t_field)
        changed_fields[t_field] = str(t_val) if t_val is not None else None

    if not changed_fields:
        return delivery

    delivery.updated_by = performed_by
    delivery.save()
    sync_transport_fare_for_source(
        source_type=TransportFareSourceType.SUBSCRIPTION_DELIVERY,
        source_instance=delivery,
        performed_by=performed_by,
    )

    _write_delivery_audit(
        action_type=AuditLog.ActionType.DELIVERY_UPDATED,
        delivery=delivery,
        performed_by=performed_by,
        metadata={"changed_fields": changed_fields},
    )

    return delivery


def _transition_action_type(next_status: str) -> str:
    mapping = {
        DeliveryStatus.DISPATCHED: AuditLog.ActionType.DELIVERY_DISPATCHED,
        DeliveryStatus.DELIVERED: AuditLog.ActionType.DELIVERY_COMPLETED,
        DeliveryStatus.FAILED: AuditLog.ActionType.DELIVERY_FAILED,
        DeliveryStatus.CANCELLED: AuditLog.ActionType.DELIVERY_CANCELLED,
        DeliveryStatus.RETURN_REQUESTED: AuditLog.ActionType.DELIVERY_RETURN_REQUESTED,
        DeliveryStatus.RETURNED: AuditLog.ActionType.DELIVERY_RETURNED,
    }
    return mapping.get(next_status, AuditLog.ActionType.DELIVERY_STATUS_CHANGED)


@transaction.atomic
def transition_subscription_delivery_status(
    *,
    delivery: SubscriptionDelivery,
    next_status: str,
    performed_by=None,
    scheduled_date=None,
    receiver_name: str | None = None,
    receiver_phone: str | None = None,
    notes: str | None = None,
    failure_reason: str | None = None,
    van_number: str | None = None,
    transport_boy_name: str | None = None,
    transport_boy_phone: str | None = None,
    van_fare=None,
    transport_notes: str | None = None,
):
    next_status = (next_status or "").strip().upper()
    if next_status not in DeliveryStatus.values:
        raise ValueError("Unsupported delivery status.")

    if next_status == delivery.status:
        return delivery

    allowed = ALLOWED_DELIVERY_TRANSITIONS.get(delivery.status, set())
    if next_status not in allowed:
        raise ValueError(
            f"Invalid delivery status transition from {delivery.status} to {next_status}."
        )

    # Re-check the KYC gate at the actual handover/delivery completion point so a
    # delivery created before documents were ready still cannot be completed.
    if next_status == DeliveryStatus.DELIVERED:
        _enforce_delivery_kyc_gate(
            delivery.subscription,
            delivery_address_snapshot=delivery.delivery_address_snapshot,
        )

    if next_status in {DeliveryStatus.FAILED, DeliveryStatus.CANCELLED}:
        normalized_reason = (failure_reason or "").strip()
        if not normalized_reason:
            raise ValueError("A reason is required when failing or cancelling a delivery.")
        delivery.failure_reason = normalized_reason

    if next_status == DeliveryStatus.SCHEDULED and not (
        scheduled_date or delivery.scheduled_date
    ):
        raise ValueError("Scheduled date is required before moving a delivery to SCHEDULED.")

    if scheduled_date is not None:
        delivery.scheduled_date = scheduled_date
    if receiver_name is not None:
        delivery.receiver_name = receiver_name.strip()
    if receiver_phone is not None:
        delivery.receiver_phone = receiver_phone.strip()
    if notes is not None:
        delivery.notes = notes.strip()

    from deliveries.models import TransportFareSourceType
    from deliveries.services.transport_finance_service import (
        apply_transport_fields,
        sync_transport_fare_for_source,
    )

    apply_transport_fields(
        delivery,
        van_number=van_number,
        transport_boy_name=transport_boy_name,
        transport_boy_phone=transport_boy_phone,
        van_fare=van_fare,
        transport_notes=transport_notes,
    )

    now = timezone.now()
    if next_status == DeliveryStatus.DISPATCHED:
        delivery.dispatched_at = delivery.dispatched_at or now
    elif next_status == DeliveryStatus.OUT_FOR_DELIVERY:
        delivery.out_for_delivery_at = delivery.out_for_delivery_at or now
    elif next_status == DeliveryStatus.DELIVERED:
        delivery.delivered_at = delivery.delivered_at or now
    elif next_status == DeliveryStatus.FAILED:
        delivery.failed_at = delivery.failed_at or now
    elif next_status == DeliveryStatus.CANCELLED:
        delivery.cancelled_at = delivery.cancelled_at or now
    elif next_status == DeliveryStatus.RETURN_REQUESTED:
        delivery.return_requested_at = delivery.return_requested_at or now
    elif next_status == DeliveryStatus.RETURNED:
        delivery.returned_at = delivery.returned_at or now

    previous_status = delivery.status
    delivery.status = next_status
    delivery.updated_by = performed_by
    delivery.save()
    sync_transport_fare_for_source(
        source_type=TransportFareSourceType.SUBSCRIPTION_DELIVERY,
        source_instance=delivery,
        performed_by=performed_by,
    )

    sync_subscription_fulfillment_status(delivery.subscription)

    _write_delivery_audit(
        action_type=_transition_action_type(next_status),
        delivery=delivery,
        performed_by=performed_by,
        metadata={
            "old_status": previous_status,
            "new_status": next_status,
            "scheduled_date": _date(delivery.scheduled_date),
            "failure_reason": delivery.failure_reason or "",
            "notes": delivery.notes or "",
        },
    )
    if next_status == DeliveryStatus.DELIVERED:
        if delivery.subscription.plan_type in (PlanType.RENT, PlanType.LEASE):
            from contracts.services.rent_lease_billing_service import ensure_minimum_first_month_demand
            from subscriptions.models import PossessionStatus, ProductPossession
            from subscriptions.services.state_machine import ALLOWED_TRANSITIONS, change_subscription_status

            ensure_minimum_first_month_demand(subscription=delivery.subscription, performed_by=performed_by)
            possession = ProductPossession.objects.filter(subscription=delivery.subscription).first()
            if possession is not None and possession.status == PossessionStatus.PENDING_HANDOVER:
                possession.status = PossessionStatus.WITH_CUSTOMER
                possession.handover_date = possession.handover_date or timezone.localdate()
                if performed_by is not None and possession.handed_over_by_id is None:
                    possession.handed_over_by = performed_by
                possession.save(update_fields=["status", "handover_date", "handed_over_by", "updated_at"])
            if (
                delivery.subscription.status in {SubscriptionStatus.ACTIVE, SubscriptionStatus.DELIVERY_PENDING}
                and SubscriptionStatus.HANDED_OVER in ALLOWED_TRANSITIONS.get(delivery.subscription.status, set())
            ):
                change_subscription_status(delivery.subscription, SubscriptionStatus.HANDED_OVER)
        append_business_event(
            event_type=BusinessEventType.DELIVERY_COMPLETED,
            source_module="subscriptions.services.delivery_service.transition_subscription_delivery_status",
            actor_user=performed_by,
            customer=delivery.subscription.customer,
            subscription=delivery.subscription,
            batch=delivery.subscription.batch,
            lucky_id=delivery.subscription.lucky_id,
            payload={
                "delivery_id": delivery.id,
                "delivery_reference": delivery.delivery_reference,
                "old_status": previous_status,
                "new_status": next_status,
            },
        )

    if next_status in {DeliveryStatus.DELIVERED, DeliveryStatus.RETURNED}:
        from inventory.services.delivery_bridge_service import sync_delivery_inventory_bridge

        sync_delivery_inventory_bridge(
            delivery=delivery,
            performed_by=performed_by,
        )

        # Keep the rental asset in step with the stock ledger: both describe the
        # same physical unit, so a handover/return must move both or neither.
        # Never fatal — asset bookkeeping must not block a delivery transition.
        try:
            from deliveries.services.rental_asset_lifecycle_service import (
                sync_delivery_rental_asset,
            )

            sync_delivery_rental_asset(delivery=delivery, performed_by=performed_by)
        except Exception:  # pragma: no cover - best-effort asset mirror
            pass

    # Prepare the customer's WhatsApp update for this status (click-to-send).
    # Never blocks the transition.
    try:
        from reminders.services.whatsapp_outbox_service import queue_delivery_update

        queue_delivery_update(delivery)
    except Exception:  # pragma: no cover - best-effort outbox
        pass

    try:
        from billing.services.billing_sync_service import sync_delivery_into_billing

        sync_delivery_into_billing(
            delivery=delivery,
            performed_by=performed_by,
        )
    except Exception:  # pragma: no cover - best-effort mirror sync
        pass

    return delivery


def mark_subscription_delivery_delivered(
    *,
    delivery,
    performed_by=None,
    receiver_name=None,
    receiver_phone=None,
    notes=None,
    van_number=None,
    transport_boy_name=None,
    transport_boy_phone=None,
    van_fare=None,
    transport_notes=None,
):
    return transition_subscription_delivery_status(
        delivery=delivery,
        next_status=DeliveryStatus.DELIVERED,
        performed_by=performed_by,
        receiver_name=receiver_name,
        receiver_phone=receiver_phone,
        notes=notes,
        van_number=van_number,
        transport_boy_name=transport_boy_name,
        transport_boy_phone=transport_boy_phone,
        van_fare=van_fare,
        transport_notes=transport_notes,
    )


@transaction.atomic
def split_subscription_delivery(*, delivery, delivered_items, remaining_scheduled_date=None, performed_by=None, notes=""):
    """Split an active batch into delivered-today and later items.

    The source batch is retained as a cancelled audit record. New child batches
    own the actual delivered and remaining quantities, so progress and stock
    posting remain item-accurate without mutating history.
    """
    if delivery.status not in SubscriptionDelivery.ACTIVE_STATUSES:
        raise ValueError("Only pending, scheduled, dispatched, or out-for-delivery batches can be split.")
    source_items = list(delivery.delivery_items.select_related("product").all())
    requested = {int(row.get("delivery_item_id")): int(row.get("quantity", 0)) for row in delivered_items}
    delivered_rows = []
    remaining_rows = []
    for item in source_items:
        qty = requested.get(item.id, 0)
        if qty < 0 or qty > item.quantity:
            raise ValueError(f"Delivered quantity for {item.product.name} must be between 0 and {item.quantity}.")
        if qty:
            delivered_rows.append({"product_id": item.product_id, "quantity": qty, "contract_item_id": item.contract_item_id, "notes": notes or item.notes})
        if item.quantity - qty:
            remaining_rows.append({"product_id": item.product_id, "quantity": item.quantity - qty, "contract_item_id": item.contract_item_id, "notes": item.notes})
    if not delivered_rows or not remaining_rows:
        raise ValueError("Split requires at least one item delivered today and one item remaining.")
    cancel_subscription_delivery(delivery=delivery, performed_by=performed_by, reason="Batch split: item-level partial delivery", notes=notes)
    subscription = delivery.subscription
    delivered = create_subscription_delivery(
        subscription=subscription, performed_by=performed_by, status=DeliveryStatus.PENDING,
        delivery_reference=f"{delivery.delivery_reference}-PARTIAL", scheduled_date=delivery.scheduled_date,
        receiver_name=delivery.receiver_name, receiver_phone=delivery.receiver_phone,
        delivery_address_snapshot=delivery.delivery_address_snapshot, notes=notes or "Partial delivery from split batch",
        admin_override=True, admin_override_reason="Approved item-level split of existing delivery batch",
        batch_number=None, items=delivered_rows,
    )
    mark_subscription_delivery_delivered(delivery=delivered, performed_by=performed_by, receiver_name=delivery.receiver_name, receiver_phone=delivery.receiver_phone, notes=notes)
    remaining = create_subscription_delivery(
        subscription=subscription, performed_by=performed_by, status=DeliveryStatus.SCHEDULED if remaining_scheduled_date else DeliveryStatus.PENDING,
        delivery_reference=f"{delivery.delivery_reference}-REMAINING", scheduled_date=remaining_scheduled_date,
        receiver_name=delivery.receiver_name, receiver_phone=delivery.receiver_phone,
        delivery_address_snapshot=delivery.delivery_address_snapshot, notes=notes or "Remaining items from split batch",
        admin_override=True, admin_override_reason="Approved item-level split of existing delivery batch",
        batch_number=None, items=remaining_rows,
    )
    return delivery, delivered, remaining


def mark_subscription_delivery_failed(*, delivery, performed_by=None, failure_reason: str, notes=None):
    return transition_subscription_delivery_status(
        delivery=delivery,
        next_status=DeliveryStatus.FAILED,
        performed_by=performed_by,
        failure_reason=failure_reason,
        notes=notes,
    )


def cancel_subscription_delivery(*, delivery, performed_by=None, reason: str, notes=None):
    return transition_subscription_delivery_status(
        delivery=delivery,
        next_status=DeliveryStatus.CANCELLED,
        performed_by=performed_by,
        failure_reason=reason,
        notes=notes,
    )


def request_subscription_delivery_return(*, delivery, performed_by=None, notes=None):
    return transition_subscription_delivery_status(
        delivery=delivery,
        next_status=DeliveryStatus.RETURN_REQUESTED,
        performed_by=performed_by,
        notes=notes,
    )


def mark_subscription_delivery_returned(*, delivery, performed_by=None, notes=None):
    return transition_subscription_delivery_status(
        delivery=delivery,
        next_status=DeliveryStatus.RETURNED,
        performed_by=performed_by,
        notes=notes,
    )


def get_delivery_kitting_checklist(delivery: SubscriptionDelivery) -> list[dict]:
    """Compile a complete kitting checklist for warehouse truck dispatch.

    Lists parent finished goods and all attached accessories (both Free/Bundled
    and Chargeable/Outsourced) with serial numbers and vendor warranty information.
    """
    from products_core.models import ProductRelationship
    from deliveries.models import SubscriptionDeliveryItem

    checklist = []
    seen_keys = set()

    delivery_items = list(delivery.delivery_items.select_related("product").all())
    if not delivery_items and delivery.subscription_id and delivery.subscription.product_id:
        # Fallback to subscription product
        p = delivery.subscription.product
        key = f"fg_{p.id}_0"
        checklist.append({
            "item_key": key,
            "is_parent": True,
            "product_id": p.id,
            "product_name": p.name,
            "product_code": getattr(p, "product_code", "") or "",
            "quantity": 1,
            "sourcing_type": "FINISHED_GOOD",
            "sourcing_type_display": "Finished Good (Main Unit)",
            "sourcing_vendor_name": "",
            "charge_mode": "BASE",
            "charge_mode_display": "Main Product",
            "isolation_mode": "N/A",
            "serial_number": "",
            "warranty_months": getattr(p, "warranty_months", 12) or 12,
            "warranty_card_number": "",
            "verified": delivery.kitting_checklist_verified,
            "kitting_status": "VERIFIED" if delivery.kitting_checklist_verified else "PENDING",
        })
        seen_keys.add(key)
        # Find accessories
        rels = ProductRelationship.objects.filter(
            product=p, relationship_type="ACCESSORY"
        ).select_related("related_product", "sourcing_vendor")
        for rel in rels:
            acc = rel.related_product
            acc_key = f"acc_{p.id}_{acc.id}"
            if acc_key in seen_keys:
                continue
            seen_keys.add(acc_key)
            checklist.append({
                "item_key": acc_key,
                "is_parent": False,
                "parent_product_id": p.id,
                "parent_product_name": p.name,
                "product_id": acc.id,
                "product_name": acc.name,
                "product_code": getattr(acc, "product_code", "") or "",
                "quantity": int(rel.quantity or 1),
                "sourcing_type": rel.sourcing_type,
                "sourcing_type_display": rel.get_sourcing_type_display(),
                "sourcing_vendor_id": rel.sourcing_vendor_id,
                "sourcing_vendor_name": rel.sourcing_vendor.name if rel.sourcing_vendor else "",
                "charge_mode": rel.charge_mode,
                "charge_mode_display": rel.get_charge_mode_display(),
                "sale_price": str(rel.sale_price or "0.00"),
                "isolation_mode": rel.isolation_mode,
                "isolation_mode_display": rel.get_isolation_mode_display(),
                "serial_number": "",
                "warranty_months": 12 if rel.sourcing_type == "OUTSOURCED_SEPARATE" else 0,
                "warranty_card_number": "",
                "verified": delivery.kitting_checklist_verified,
                "kitting_status": "VERIFIED" if delivery.kitting_checklist_verified else "PENDING",
            })
    else:
        for d_item in delivery_items:
            p = d_item.product
            key = f"fg_{p.id}_{d_item.id}"
            checklist.append({
                "item_key": key,
                "delivery_item_id": d_item.id,
                "is_parent": not d_item.is_accessory,
                "product_id": p.id,
                "product_name": p.name,
                "product_code": getattr(p, "product_code", "") or "",
                "quantity": d_item.quantity,
                "sourcing_type": "ACCESSORY" if d_item.is_accessory else "FINISHED_GOOD",
                "sourcing_type_display": "Accessory Item" if d_item.is_accessory else "Finished Good (Main Unit)",
                "sourcing_vendor_name": "",
                "charge_mode": "CHARGEABLE" if d_item.is_accessory else "BASE",
                "charge_mode_display": "Add-on" if d_item.is_accessory else "Main Product",
                "isolation_mode": "N/A",
                "serial_number": d_item.serial_number or "",
                "warranty_months": d_item.warranty_months or (getattr(p, "warranty_months", 12) or 12),
                "warranty_card_number": d_item.warranty_card_number or "",
                "verified": delivery.kitting_checklist_verified or d_item.kitting_status == "VERIFIED",
                "kitting_status": "VERIFIED" if (delivery.kitting_checklist_verified or d_item.kitting_status == "VERIFIED") else "PENDING",
            })
            seen_keys.add(key)
            # Linked accessories for this item if it's a finished good (only if explicit accessory items weren't configured)
            sub_snapshot = getattr(delivery.subscription, "product_snapshot", None) or {}
            has_explicit_acc = any(di.is_accessory for di in delivery_items) or bool(
                sub_snapshot.get("accessories_configured")
            )
            if not d_item.is_accessory and not has_explicit_acc:
                rels = ProductRelationship.objects.filter(
                    product=p, relationship_type="ACCESSORY"
                ).select_related("related_product", "sourcing_vendor")
                for rel in rels:
                    acc = rel.related_product
                    acc_key = f"acc_{p.id}_{acc.id}_{d_item.id}"
                    if acc_key in seen_keys:
                        continue
                    seen_keys.add(acc_key)
                    checklist.append({
                        "item_key": acc_key,
                        "is_parent": False,
                        "parent_product_id": p.id,
                        "parent_product_name": p.name,
                        "product_id": acc.id,
                        "product_name": acc.name,
                        "product_code": getattr(acc, "product_code", "") or "",
                        "quantity": int((rel.quantity or 1) * d_item.quantity),
                        "sourcing_type": rel.sourcing_type,
                        "sourcing_type_display": rel.get_sourcing_type_display(),
                        "sourcing_vendor_id": rel.sourcing_vendor_id,
                        "sourcing_vendor_name": rel.sourcing_vendor.name if rel.sourcing_vendor else "",
                        "charge_mode": rel.charge_mode,
                        "charge_mode_display": rel.get_charge_mode_display(),
                        "sale_price": str(rel.sale_price or "0.00"),
                        "isolation_mode": rel.isolation_mode,
                        "isolation_mode_display": rel.get_isolation_mode_display(),
                        "serial_number": "",
                        "warranty_months": 12 if rel.sourcing_type == "OUTSOURCED_SEPARATE" else 0,
                        "warranty_card_number": "",
                        "verified": delivery.kitting_checklist_verified,
                        "kitting_status": "VERIFIED" if delivery.kitting_checklist_verified else "PENDING",
                    })

    return checklist


@transaction.atomic
def verify_delivery_kitting(
    *,
    delivery: SubscriptionDelivery,
    verified_items: list[dict] | None = None,
    performed_by=None,
    notes: str = "",
) -> SubscriptionDelivery:
    """Verify and approve the warehouse kitting & packing checklist before dispatch."""
    from deliveries.models import SubscriptionDeliveryItem

    delivery.kitting_checklist_verified = True
    delivery.kitting_verified_at = timezone.now()
    delivery.kitting_verified_by = performed_by
    if notes:
        delivery.kitting_notes = notes.strip()
    delivery.save(update_fields=[
        "kitting_checklist_verified",
        "kitting_verified_at",
        "kitting_verified_by",
        "kitting_notes",
        "updated_at",
    ])

    if verified_items:
        for it in verified_items:
            d_id = it.get("delivery_item_id")
            sn = (it.get("serial_number") or "").strip()
            wn = int(it.get("warranty_months") or 0)
            wc = (it.get("warranty_card_number") or "").strip()
            if d_id:
                SubscriptionDeliveryItem.objects.filter(pk=d_id, delivery=delivery).update(
                    serial_number=sn,
                    warranty_months=wn,
                    warranty_card_number=wc,
                    kitting_status="VERIFIED",
                )

    log_audit(
        action_type="DELIVERY_KITTING_VERIFIED",
        performed_by=performed_by,
        user=performed_by,
        subscription=delivery.subscription,
        delivery=delivery,
        metadata={
            "delivery_id": delivery.id,
            "reference": delivery.delivery_reference,
            "notes": notes,
        },
    )

    return delivery
