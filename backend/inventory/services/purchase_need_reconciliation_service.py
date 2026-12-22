"""
Reconcile PurchaseNeed rows against current ATP (available-to-promise) quantities.

Read-only with respect to stock ledgers: only updates PurchaseNeed snapshots and status.
"""

from __future__ import annotations

from collections.abc import Iterable
from decimal import Decimal

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from inventory.models import InventoryItem, PurchaseNeed, PurchaseNeedStatus
from subscriptions.models import Product
from subscriptions.models import AuditLog
from subscriptions.services.audit_service import log_audit

QUANTITY_ZERO = Decimal("0.000")


def parse_direct_sale_id_from_need_source(source_object_id: str | None) -> int | None:
    token = (source_object_id or "").strip()
    if token.isdigit():
        return int(token)
    if token.startswith("ds:") and ":p:" in token:
        try:
            return int(token.split(":")[1])
        except (ValueError, IndexError):
            return None
    return None


def resolve_subscription_id_from_need(need: PurchaseNeed) -> int | None:
    """Resolve linked Subscription ID for contract/winner stock needs."""
    if need.source_module not in {
        PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
        PurchaseNeed.SourceModule.WINNER_DELIVERY,
    }:
        return None
    snapshot = (need.demand_snapshot or {}) if isinstance(need.demand_snapshot, dict) else {}
    raw_id = snapshot.get("subscription_id") or snapshot.get("subscriptionId")
    if raw_id not in (None, "", 0, "0"):
        try:
            return int(raw_id)
        except (TypeError, ValueError):
            pass
    token = (need.source_object_id or "").strip()
    if token.isdigit():
        return int(token)
    return None


def _is_contract_need_already_fulfilled(*, need: PurchaseNeed) -> tuple[bool, str, str]:
    """Return (resolved, target_status, reason) if a contract/winner need is already delivered or closed."""
    sub_id = resolve_subscription_id_from_need(need)
    if sub_id is None:
        return False, "", ""
    from django.db.models import Sum

    from deliveries.models import SubscriptionDeliveryItem
    from subscriptions.enums import DeliveryStatus, FulfillmentStatus, SubscriptionStatus
    from subscriptions.models import Subscription

    sub = Subscription.objects.filter(pk=sub_id).only(
        "id",
        "subscription_number",
        "status",
        "fulfillment_status",
        "product_id",
    ).first()
    if sub is None:
        return False, "", ""

    ref = sub.subscription_number or f"SUB-{sub.id}"
    if sub.status == SubscriptionStatus.CANCELLED:
        return True, PurchaseNeedStatus.CANCELLED, f"Contract {ref} is cancelled."
    if sub.status in {
        SubscriptionStatus.CLOSED,
        SubscriptionStatus.COMPLETED,
        SubscriptionStatus.RETURNED,
        SubscriptionStatus.HANDED_OVER,
    }:
        return True, PurchaseNeedStatus.FULFILLED, f"Contract {ref} is already {sub.status}."
    if sub.fulfillment_status in {
        FulfillmentStatus.DELIVERED,
        FulfillmentStatus.RETURN_REQUESTED,
        FulfillmentStatus.RETURNED,
    }:
        return True, PurchaseNeedStatus.FULFILLED, f"Contract {ref} is already {sub.fulfillment_status}."
    if sub.fulfillment_status == FulfillmentStatus.PARTIALLY_DELIVERED and need.product_id:
        delivered_qty = (
            SubscriptionDeliveryItem.objects.filter(
                delivery__subscription_id=sub.id,
                delivery__status=DeliveryStatus.DELIVERED,
                product_id=need.product_id,
            ).aggregate(total=Sum("quantity"))["total"]
            or 0
        )
        if _qty(delivered_qty) >= _qty(need.required_quantity) and _qty(need.required_quantity) > QUANTITY_ZERO:
            return (
                True,
                PurchaseNeedStatus.FULFILLED,
                f"Product already delivered on contract {ref} ({delivered_qty} unit(s)).",
            )
    return False, "", ""


def _qty(value) -> Decimal:
    return Decimal(str(value or QUANTITY_ZERO)).quantize(Decimal("0.001"))


def _clean_token(value: object | None) -> str:
    return str(value or "").strip().upper()


def _resolve_inventory_item_for_need(*, need: PurchaseNeed) -> tuple[InventoryItem | None, dict]:
    """
    Resolve the InventoryItem used for ATP calculation.

    Priority (matches UI + requirements):
    - inventory_item_id from need.demand_snapshot (if present)
    - need.product_id (canonical FK)
    - product_code / sku fallback from need.demand_snapshot

    This does NOT mutate need.product_id (auditability).
    """
    snapshot = (need.demand_snapshot or {}) if isinstance(need.demand_snapshot, dict) else {}
    snap_item_id = snapshot.get("inventory_item_id") or snapshot.get("inventoryItemId")
    try:
        snap_item_id_int = int(snap_item_id) if snap_item_id not in (None, "", 0, "0") else None
    except (TypeError, ValueError):
        snap_item_id_int = None

    if snap_item_id_int:
        item = InventoryItem.objects.filter(pk=snap_item_id_int).first()
        if item is not None:
            return item, {"strategy": "INVENTORY_ITEM_ID", "inventory_item_id": item.id, "product_id": item.product_id}

    if need.product_id:
        item = InventoryItem.objects.filter(product_id=need.product_id).first()
        if item is not None:
            return item, {"strategy": "PRODUCT_ID", "inventory_item_id": item.id, "product_id": need.product_id}

    product_code = _clean_token(snapshot.get("product_code") or snapshot.get("product_code_snapshot") or snapshot.get("productCode"))
    sku = _clean_token(snapshot.get("sku") or snapshot.get("sku_snapshot") or snapshot.get("display_sku"))
    candidate = product_code or sku
    if candidate:
        product = Product.objects.filter(product_code__iexact=candidate).first() or Product.objects.filter(sku__iexact=candidate).first()
        if product is not None:
            item = InventoryItem.objects.filter(product_id=product.id).first()
            if item is not None:
                return item, {
                    "strategy": "SKU_OR_PRODUCT_CODE_FALLBACK",
                    "matched_token": candidate,
                    "inventory_item_id": item.id,
                    "product_id": product.id,
                }

    return None, {
        "strategy": "NOT_RESOLVED",
        "reason": "No inventory item resolved for this need (product has no inventory profile or snapshot lacks SKU/product_code).",
    }


def available_quantity_for_product(*, product_id: int) -> Decimal:
    item = InventoryItem.objects.filter(product_id=product_id).first()
    if item is None:
        return QUANTITY_ZERO
    return _qty(item.available_qty())


def direct_sale_need_q(sale_id: int) -> Q:
    return Q(source_module=PurchaseNeed.SourceModule.DIRECT_SALE) & (
        Q(source_object_id=str(int(sale_id))) | Q(source_object_id__startswith=f"ds:{int(sale_id)}:p:")
    )


@transaction.atomic
def recheck_purchase_need_availability(
    *,
    need_id: int,
    actor=None,
    allow_ordered_fulfill: bool = False,
) -> dict:
    need = (
        PurchaseNeed.objects.select_for_update(of=("self",))
        .select_related("product", "warehouse")
        .filter(pk=need_id)
        .first()
    )
    if need is None:
        return {
            "updated": False,
            "outcome": "NOT_FOUND",
            "message": "Stock need not found.",
        }

    if need.status in {
        PurchaseNeedStatus.FULFILLED,
        PurchaseNeedStatus.CANCELLED,
        PurchaseNeedStatus.CLOSED,
    }:
        return {
            "updated": False,
            "outcome": "NO_CHANGE",
            "status": need.status,
            "purchase_need_id": need.id,
            "need_no": need.need_no,
            "message": "Need is already closed or fulfilled.",
        }

    if need.status not in {
        PurchaseNeedStatus.OPEN,
        PurchaseNeedStatus.IN_REVIEW,
        PurchaseNeedStatus.ORDERED,
        PurchaseNeedStatus.PARTIALLY_FULFILLED,
    }:
        return {
            "updated": False,
            "outcome": "SKIP_STATUS",
            "status": need.status,
            "purchase_need_id": need.id,
            "need_no": need.need_no,
            "message": "Recheck only updates operational purchase-need rows.",
        }

    contract_done, contract_target_status, contract_reason = _is_contract_need_already_fulfilled(need=need)
    if contract_done:
        now_ts = timezone.now()
        need.status = contract_target_status
        need.shortage_quantity = QUANTITY_ZERO
        need.fulfilled_at = need.fulfilled_at or now_ts
        need.demand_snapshot = {
            **(need.demand_snapshot or {}),
            "recheck_at": now_ts.isoformat(),
            "shortage_quantity": "0.000",
            "blocks_delivery": False,
            "resolved_reason": contract_reason,
        }
        need.save(update_fields=["status", "shortage_quantity", "fulfilled_at", "demand_snapshot", "updated_at"])
        outcome = (
            "RESOLVED_BY_CONTRACT_CANCELLED"
            if contract_target_status == PurchaseNeedStatus.CANCELLED
            else "RESOLVED_BY_DELIVERY"
        )
        log_audit(
            action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
            instance=need,
            performed_by=actor,
            metadata={
                "event": "CONTRACT_NEED_CLOSED_BY_DELIVERY",
                "purchase_need_id": need.id,
                "need_no": need.need_no,
                "product_id": need.product_id,
                "reason": contract_reason,
                "new_status": need.status,
            },
        )
        return {
            "updated": True,
            "outcome": outcome,
            "purchase_need_id": need.id,
            "need_no": need.need_no,
            "status": need.status,
            "required_quantity": str(_qty(need.required_quantity)),
            "available_quantity": str(_qty(need.available_quantity)),
            "shortage_quantity": "0.000",
            "message": contract_reason,
        }

    resolved_item, resolution = _resolve_inventory_item_for_need(need=need)
    available = _qty(resolved_item.available_qty()) if resolved_item is not None else QUANTITY_ZERO
    required = _qty(need.required_quantity)
    reorder_level = _qty(getattr(resolved_item, "reorder_level_qty", QUANTITY_ZERO)) if resolved_item is not None else QUANTITY_ZERO

    if need.source_module == PurchaseNeed.SourceModule.LOW_STOCK:
        if reorder_level > QUANTITY_ZERO:
            shortage = max(QUANTITY_ZERO, reorder_level - available)
            # If available strictly exceeds reorder_level (or >= required when reorder==0), low stock is cleared
            if available > reorder_level and available >= required:
                shortage = QUANTITY_ZERO
            elif available <= reorder_level and shortage == QUANTITY_ZERO:
                shortage = Decimal("1.000")
        else:
            shortage = max(QUANTITY_ZERO, required - available)
    else:
        shortage = max(QUANTITY_ZERO, required - available)

    need.available_quantity = available
    need.shortage_quantity = shortage
    need.demand_snapshot = {
        **(need.demand_snapshot or {}),
        "recheck_at": timezone.now().isoformat(),
        "available_quantity": f"{available:.3f}",
        "required_quantity": f"{required:.3f}",
        "shortage_quantity": f"{shortage:.3f}",
        "availability_resolution": resolution,
    }
    update_fields = ["available_quantity", "shortage_quantity", "demand_snapshot", "updated_at"]

    outcome = "STILL_SHORT"
    allowed_statuses = {PurchaseNeedStatus.OPEN, PurchaseNeedStatus.IN_REVIEW}
    if allow_ordered_fulfill:
        allowed_statuses |= {PurchaseNeedStatus.ORDERED, PurchaseNeedStatus.PARTIALLY_FULFILLED}
    allow_auto_fulfill = need.status in allowed_statuses

    if allow_auto_fulfill and shortage <= QUANTITY_ZERO:
        need.status = PurchaseNeedStatus.FULFILLED
        need.fulfilled_at = timezone.now()
        update_fields.extend(["status", "fulfilled_at"])
        outcome = "RESOLVED_BY_AVAILABLE_STOCK"
        log_audit(
            action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
            instance=need,
            performed_by=actor,
            metadata={
                "event": "STOCK_REQUIREMENT_RESOLVED_BY_AVAILABLE_STOCK",
                "purchase_need_id": need.id,
                "need_no": need.need_no,
                "product_id": need.product_id,
                "required_quantity": str(required),
                "available_quantity": str(available),
            },
        )
    elif not allow_auto_fulfill:
        outcome = "SNAPSHOT_ONLY"

    need.save(update_fields=update_fields)
    if outcome == "RESOLVED_BY_AVAILABLE_STOCK":
        _unblock_deliveries_for_product(product_id=need.product_id, actor=actor)

    return {
        "updated": True,
        "outcome": outcome,
        "purchase_need_id": need.id,
        "need_no": need.need_no,
        "status": need.status,
        "required_quantity": str(required),
        "available_quantity": str(available),
        "shortage_quantity": str(shortage),
        "message": (
            "Requirement covered by current available stock."
            if outcome == "RESOLVED_BY_AVAILABLE_STOCK"
            else (
                "Availability snapshot updated (purchase workflow may still be active)."
                if outcome == "SNAPSHOT_ONLY"
                else "Stock still short for this requirement."
            )
        ),
    }


@transaction.atomic
def reconcile_direct_sale_stock_requirements(*, direct_sale_id: int, actor=None) -> dict:
    need_ids = list(PurchaseNeed.objects.filter(direct_sale_need_q(direct_sale_id)).values_list("id", flat=True))
    results = [
        recheck_purchase_need_availability(need_id=nid, actor=actor, allow_ordered_fulfill=True)
        for nid in need_ids
    ]
    return {"direct_sale_id": direct_sale_id, "count": len(results), "results": results}


def _unblock_deliveries_for_product(*, product_id: int, actor=None) -> int:
    """Move BLOCKED_STOCK_UNAVAILABLE deliveries back to PENDING when ATP covers the product."""
    unblocked = 0
    try:
        from subscriptions.models import DeliveryStatus, SubscriptionDelivery

        avail = available_quantity_for_product(product_id=product_id)
        if avail <= QUANTITY_ZERO:
            return 0
        blocked = (
            SubscriptionDelivery.objects.select_related("subscription")
            .filter(status=DeliveryStatus.BLOCKED_STOCK_UNAVAILABLE)
            .filter(
                Q(subscription__product_id=product_id)
                | Q(subscription__contract_items__product_id=product_id)
            )
            .distinct()
        )
        for delivery in blocked:
            delivery.status = DeliveryStatus.PENDING
            delivery.stock_blocked_reason = ""
            delivery.save(update_fields=["status", "stock_blocked_reason", "updated_at"])
            log_audit(
                action_type=AuditLog.ActionType.DELIVERY_STATUS_CHANGED,
                instance=delivery,
                performed_by=actor,
                metadata={
                    "event": "DELIVERY_UNBLOCKED_AFTER_STOCK_REFILL",
                    "delivery_id": delivery.id,
                    "product_id": product_id,
                    "available_quantity": str(avail),
                },
            )
            unblocked += 1
    except Exception:
        pass
    return unblocked


def reconcile_open_needs_for_product(*, product_id: int, actor=None) -> dict:
    """Reconcile all active PurchaseNeed rows (Direct Sale, Contract, B2B, Low Stock, Winner) after stock-in."""
    need_rows = list(
        PurchaseNeed.objects.filter(
            product_id=product_id,
            status__in=[
                PurchaseNeedStatus.OPEN,
                PurchaseNeedStatus.IN_REVIEW,
                PurchaseNeedStatus.ORDERED,
                PurchaseNeedStatus.PARTIALLY_FULFILLED,
            ],
        ).values("id", "source_module", "source_object_id")
    )
    sale_ids: set[int] = set()
    for row in need_rows:
        if row.get("source_module") == PurchaseNeed.SourceModule.DIRECT_SALE:
            sid = parse_direct_sale_id_from_need_source(row.get("source_object_id"))
            if sid is not None:
                sale_ids.add(sid)

    results = [
        recheck_purchase_need_availability(
            need_id=row["id"],
            actor=actor,
            allow_ordered_fulfill=True,
        )
        for row in need_rows
    ]
    if sale_ids:
        try:
            from billing.models import DirectSale
            from billing.services.direct_sale_delivery_bridge_service import sync_direct_sale_delivery_case

            for sid in sale_ids:
                sale = DirectSale.objects.filter(pk=sid).first()
                if sale is not None:
                    sync_direct_sale_delivery_case(sale=sale, actor=actor)
        except Exception:
            pass

    unblocked_deliveries = _unblock_deliveries_for_product(product_id=product_id, actor=actor)
    return {
        "product_id": product_id,
        "count": len(results),
        "unblocked_deliveries": unblocked_deliveries,
        "results": results,
    }


def reconcile_open_direct_sale_needs_for_product(*, product_id: int, actor=None) -> dict:
    """Backward-compatible wrapper that now reconciles all open needs for the SKU."""
    return reconcile_open_needs_for_product(product_id=product_id, actor=actor)


def reconcile_open_needs_after_inventory_in(*, product_ids: Iterable[int], actor=None) -> None:
    seen: set[int] = set()
    for raw in product_ids:
        try:
            pid = int(raw)
        except (TypeError, ValueError):
            continue
        if pid <= 0 or pid in seen:
            continue
        seen.add(pid)
        reconcile_open_needs_for_product(product_id=pid, actor=actor)


def reconcile_direct_sale_needs_after_inventory_in(*, product_ids: Iterable[int], actor=None) -> None:
    reconcile_open_needs_after_inventory_in(product_ids=product_ids, actor=actor)


@transaction.atomic
def reconcile_contract_needs_after_delivery(*, subscription_id: int, actor=None) -> dict:
    """Close open contract/winner PurchaseNeed rows once the subscription or item is delivered."""
    active_needs = list(
        PurchaseNeed.objects.filter(
            source_module__in=[
                PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
                PurchaseNeed.SourceModule.WINNER_DELIVERY,
            ],
            status__in=[
                PurchaseNeedStatus.OPEN,
                PurchaseNeedStatus.IN_REVIEW,
                PurchaseNeedStatus.ORDERED,
                PurchaseNeedStatus.PARTIALLY_FULFILLED,
            ],
        ).filter(
            Q(source_object_id=str(int(subscription_id)))
            | Q(demand_snapshot__subscription_id=int(subscription_id))
        )
    )
    results = [
        recheck_purchase_need_availability(need_id=n.id, actor=actor, allow_ordered_fulfill=True)
        for n in active_needs
    ]
    return {"subscription_id": subscription_id, "count": len(results), "results": results}
