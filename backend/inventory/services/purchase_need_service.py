from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
import secrets

from django.db import transaction
from django.utils import timezone

from inventory.models import (
    InventoryItem,
    PurchaseNeed,
    PurchaseNeedStatus,
    PurchaseRequest,
    PurchaseRequestLine,
    StockAdjustment,
    StockAdjustmentLine,
    StockLocation,
    Warehouse,
)
from subscriptions.models import AuditLog, Product
from subscriptions.services.audit_service import log_audit


QUANTITY_ZERO = Decimal("0.000")
MONEY_ZERO = Decimal("0.00")


def _qty(value) -> Decimal:
    return Decimal(str(value or QUANTITY_ZERO)).quantize(Decimal("0.001"))


def _money(value) -> Decimal:
    return Decimal(str(value or MONEY_ZERO)).quantize(Decimal("0.01"))


def direct_sale_purchase_need_source_key(*, sale_id: int, product_id: int) -> str:
    """Stable idempotency key: one open DIRECT_SALE need per sale + product."""
    return f"ds:{int(sale_id)}:p:{int(product_id)}"


def b2b_sale_purchase_need_source_key(*, b2b_sale_id: int, product_id: int) -> str:
    """Stable idempotency key: one open B2B_SALE need per B2B bill + product."""
    return f"b2b:{int(b2b_sale_id)}:p:{int(product_id)}"


def low_stock_purchase_need_source_key(*, origin_channel: str, source_ref_id: int | str, product_id: int) -> str:
    """Stable idempotency key for low-stock refill alerts triggered during sale/contract creation."""
    clean_origin = (origin_channel or "general").strip().lower()
    return f"low:{clean_origin}:{source_ref_id}:p:{int(product_id)}"


def selection_purchase_need_source_key(*, channel: str, product_id: int) -> str:
    """Stable idempotency key for live inline refill requests created at product selection time."""
    clean_channel = (channel or "general").strip().lower()
    return f"select:{clean_channel}:p:{int(product_id)}"


@dataclass
class StockNeedSignal:
    product_id: int
    required_quantity: Decimal
    available_quantity: Decimal
    shortage_quantity: Decimal
    source_object_id: str
    customer_id: int | None = None
    note: str = ""
    priority: str = PurchaseNeed.Priority.MEDIUM
    allow_zero_shortage: bool = False


def ensure_primary_warehouse() -> Warehouse:
    """
    PurchaseNeed rows require a warehouse FK. Bootstrap a single primary warehouse when none exists
    so operational flows (direct-sale requirements) do not silently drop records.
    """
    existing = Warehouse.objects.filter(is_active=True).order_by("id").first()
    if existing is not None:
        return existing
    warehouse, _ = Warehouse.objects.get_or_create(
        code="PRIMARY",
        defaults={
            "name": "Primary warehouse",
            "is_active": True,
            "notes": "Auto-created because no active warehouse existed.",
        },
    )
    return warehouse


def _resolve_product_inventory_snapshot(product_id: int) -> dict:
    product = Product.objects.select_related("inventory_profile").filter(pk=int(product_id)).first()
    inv = getattr(product, "inventory_profile", None) if product is not None else None
    if inv is None:
        inv = InventoryItem.objects.filter(product_id=int(product_id)).first()
    item_type = (
        (getattr(inv, "stock_item_type", None) or getattr(product, "item_type", None) or "FINISHED_GOOD")
        .strip()
        .upper()
    )
    if inv is not None and inv.stock_tracking_enabled:
        available = _qty(inv.available_qty())
        on_hand = _qty(inv.current_stock_quantity())
        reorder_level = _qty(inv.reorder_level_qty)
    else:
        available = QUANTITY_ZERO
        on_hand = QUANTITY_ZERO
        reorder_level = _qty(getattr(inv, "reorder_level_qty", QUANTITY_ZERO)) if inv else QUANTITY_ZERO
    return {
        "product": product,
        "product_name": (getattr(product, "name", "") or "")[:255],
        "product_code": (getattr(product, "product_code", "") or "").strip().upper() or None,
        "sku": (getattr(inv, "sku", None) or getattr(product, "sku", "") or "").strip().upper() or None,
        "inventory_item": inv,
        "inventory_item_id": getattr(inv, "id", None),
        "stock_tracking_enabled": bool(getattr(inv, "stock_tracking_enabled", False)) if inv else False,
        "item_type": item_type,
        "on_hand_quantity": on_hand,
        "available_quantity": available,
        "reorder_level_qty": reorder_level,
    }


def supersede_selection_needs(*, product_id: int, channel: str, superseded_by_ref: str = "") -> int:
    """Close pre-save product-selection refill requests once a real order/contract need takes over."""
    key = selection_purchase_need_source_key(channel=channel, product_id=product_id)
    now_ts = timezone.now()
    qs = PurchaseNeed.objects.filter(
        product_id=product_id,
        source_module=PurchaseNeed.SourceModule.LOW_STOCK,
        source_object_id=key,
        status__in=[PurchaseNeedStatus.OPEN, PurchaseNeedStatus.IN_REVIEW],
    )
    updated = 0
    for need in qs:
        suffix = f"Superseded by {superseded_by_ref}." if superseded_by_ref else "Superseded by saved transaction."
        need.note = f"{(need.note or '').strip()}\n{suffix}".strip()
        need.status = PurchaseNeedStatus.CLOSED
        need.fulfilled_at = now_ts
        need.save(update_fields=["status", "fulfilled_at", "note", "updated_at"])
        updated += 1
    return updated


def upsert_low_stock_alert_need(
    *,
    product_id: int,
    origin_channel: str,
    source_ref_id: int | str,
    required_quantity: Decimal,
    available_quantity: Decimal,
    reorder_level: Decimal,
    customer_id: int | None = None,
    branch_id: int | None = None,
    created_by=None,
    note: str = "",
    extra_snapshot: dict | None = None,
) -> tuple[PurchaseNeed | None, bool]:
    """Create or update a non-blocking LOW_STOCK refill request when stock drops at/below reorder level."""
    warehouse = ensure_primary_warehouse()
    snap = _resolve_product_inventory_snapshot(product_id)
    product = snap["product"]
    if product is None or getattr(product, "item_type", None) == "SERVICE":
        return None, False

    remaining_after_order = max(QUANTITY_ZERO, _qty(available_quantity) - _qty(required_quantity))
    refill_target = max(_qty(reorder_level), Decimal("1.000"))
    refill_shortage = max(Decimal("1.000"), refill_target - remaining_after_order)
    src_key = low_stock_purchase_need_source_key(
        origin_channel=origin_channel,
        source_ref_id=source_ref_id,
        product_id=product_id,
    )
    existing = PurchaseNeed.objects.filter(
        product_id=product_id,
        warehouse=warehouse,
        source_module=PurchaseNeed.SourceModule.LOW_STOCK,
        source_object_id=src_key,
        status__in=[
            PurchaseNeedStatus.OPEN,
            PurchaseNeedStatus.IN_REVIEW,
            PurchaseNeedStatus.ORDERED,
            PurchaseNeedStatus.PARTIALLY_FULFILLED,
        ],
    ).first()

    demand_snapshot = {
        **(existing.demand_snapshot if existing and isinstance(existing.demand_snapshot, dict) else {}),
        "inventory_item_id": snap["inventory_item_id"],
        "sku": snap["sku"],
        "product_code": snap["product_code"],
        "item_type": snap["item_type"],
        "origin_channel": origin_channel,
        "trigger_reason": "LOW_STOCK",
        "blocks_delivery": False,
        "reorder_level_qty": f"{_qty(reorder_level):.3f}",
        "required_quantity": f"{_qty(required_quantity):.3f}",
        "available_quantity": f"{_qty(available_quantity):.3f}",
        "remaining_after_order": f"{remaining_after_order:.3f}",
        "shortage_quantity": f"{refill_shortage:.3f}",
        **(extra_snapshot or {}),
    }

    if existing is not None:
        existing.required_quantity = _qty(required_quantity)
        existing.available_quantity = _qty(available_quantity)
        existing.shortage_quantity = refill_shortage
        if customer_id and not existing.customer_id:
            existing.customer_id = customer_id
        if branch_id and not existing.branch_id:
            existing.branch_id = branch_id
        if note:
            existing.note = note
        existing.demand_snapshot = demand_snapshot
        existing.save(
            update_fields=[
                "required_quantity",
                "available_quantity",
                "shortage_quantity",
                "customer",
                "branch",
                "note",
                "demand_snapshot",
                "updated_at",
            ]
        )
        return existing, False

    need = PurchaseNeed.objects.create(
        product_id=product_id,
        warehouse=warehouse,
        status=PurchaseNeedStatus.OPEN,
        source_module=PurchaseNeed.SourceModule.LOW_STOCK,
        source_object_id=src_key,
        required_quantity=_qty(required_quantity),
        available_quantity=_qty(available_quantity),
        shortage_quantity=refill_shortage,
        customer_id=customer_id,
        branch_id=branch_id,
        priority=PurchaseNeed.Priority.MEDIUM,
        created_by=created_by if getattr(created_by, "pk", None) else None,
        note=note or f"Low stock refill alert from {origin_channel} ({snap['product_name']})",
        product_name_snapshot=snap["product_name"],
        demand_snapshot=demand_snapshot,
    )
    return need, True


def upsert_direct_sale_purchase_need(*, signal: StockNeedSignal, created_by=None) -> tuple[PurchaseNeed | None, bool]:
    if signal.shortage_quantity <= QUANTITY_ZERO and not signal.allow_zero_shortage:
        return None, False
    warehouse = ensure_primary_warehouse()

    snap = _resolve_product_inventory_snapshot(signal.product_id)
    pname = snap["product_name"]
    trigger_reason = (
        "OUT_OF_STOCK"
        if _qty(signal.available_quantity) <= QUANTITY_ZERO
        else ("INSUFFICIENT" if _qty(signal.shortage_quantity) > QUANTITY_ZERO else "MANUAL_REQUIREMENT")
    )
    priority = PurchaseNeed.Priority.HIGH if _qty(signal.available_quantity) <= QUANTITY_ZERO else signal.priority

    need, created = PurchaseNeed.objects.update_or_create(
        product_id=signal.product_id,
        warehouse=warehouse,
        status=PurchaseNeedStatus.OPEN,
        source_module=PurchaseNeed.SourceModule.DIRECT_SALE,
        source_object_id=signal.source_object_id,
        defaults={
            "required_quantity": signal.required_quantity,
            "available_quantity": signal.available_quantity,
            "shortage_quantity": signal.shortage_quantity,
            "customer_id": signal.customer_id,
            "priority": priority,
            "created_by": created_by if getattr(created_by, "pk", None) else None,
            "note": signal.note,
            "product_name_snapshot": pname,
            "demand_snapshot": {
                "inventory_item_id": snap["inventory_item_id"],
                "sku": snap["sku"],
                "product_code": snap["product_code"],
                "item_type": snap["item_type"],
                "origin_channel": "DIRECT_SALE",
                "trigger_reason": trigger_reason,
                "blocks_delivery": _qty(signal.shortage_quantity) > QUANTITY_ZERO,
                "reorder_level_qty": f"{snap['reorder_level_qty']:.3f}",
                "required_quantity": f"{signal.required_quantity:.3f}",
                "available_quantity": f"{signal.available_quantity:.3f}",
                "shortage_quantity": f"{signal.shortage_quantity:.3f}",
            },
        },
    )
    supersede_selection_needs(
        product_id=signal.product_id,
        channel="DIRECT_SALE",
        superseded_by_ref=signal.source_object_id,
    )
    return need, created


def upsert_subscription_demand_purchase_need(
    *,
    subscription_id: int,
    product_id: int,
    required_quantity: Decimal,
    customer_id: int | None = None,
    created_by=None,
    plan_type: str = "",
    subscription_number: str = "",
    branch_id: int | None = None,
    note: str = "",
    is_accessory: bool = False,
) -> tuple[PurchaseNeed | None, bool]:
    warehouse = ensure_primary_warehouse()
    snap = _resolve_product_inventory_snapshot(product_id)
    inventory = snap["inventory_item"]
    if not inventory or not snap["stock_tracking_enabled"]:
        return None, False

    req_qty = _qty(required_quantity)
    if req_qty <= QUANTITY_ZERO:
        return None, False

    available = snap["available_quantity"]
    reorder_level = snap["reorder_level_qty"]
    shortage = max(QUANTITY_ZERO, req_qty - available)

    if shortage <= QUANTITY_ZERO:
        if reorder_level > QUANTITY_ZERO and (available - req_qty) <= reorder_level:
            return upsert_low_stock_alert_need(
                product_id=product_id,
                origin_channel="CONTRACT",
                source_ref_id=subscription_id,
                required_quantity=req_qty,
                available_quantity=available,
                reorder_level=reorder_level,
                customer_id=customer_id,
                branch_id=branch_id,
                created_by=created_by,
                note=note or f"Low stock refill alert from contract {subscription_number or f'#{subscription_id}'}",
                extra_snapshot={
                    "subscription_id": int(subscription_id),
                    "subscription_number": subscription_number or None,
                    "plan_type": (plan_type or "").upper() or None,
                    "is_accessory": bool(is_accessory),
                },
            )
        return None, False

    trigger_reason = "OUT_OF_STOCK" if available <= QUANTITY_ZERO else "INSUFFICIENT"
    priority = PurchaseNeed.Priority.HIGH if available <= QUANTITY_ZERO else PurchaseNeed.Priority.MEDIUM

    need, created = PurchaseNeed.objects.update_or_create(
        product_id=product_id,
        warehouse=warehouse,
        status=PurchaseNeedStatus.OPEN,
        source_module=PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
        source_object_id=str(subscription_id),
        defaults={
            "required_quantity": req_qty,
            "available_quantity": available,
            "shortage_quantity": shortage,
            "customer_id": customer_id,
            "branch_id": branch_id,
            "priority": priority,
            "created_by": created_by if getattr(created_by, "pk", None) else None,
            "note": note or f"Auto-flagged from {plan_type or 'contract'} {subscription_number or f'#{subscription_id}'}",
            "product_name_snapshot": snap["product_name"],
            "demand_snapshot": {
                "inventory_item_id": snap["inventory_item_id"],
                "sku": snap["sku"],
                "product_code": snap["product_code"],
                "item_type": snap["item_type"],
                "origin_channel": "CONTRACT",
                "trigger_reason": trigger_reason,
                "blocks_delivery": True,
                "subscription_id": int(subscription_id),
                "subscription_number": subscription_number or None,
                "plan_type": (plan_type or "").upper() or None,
                "is_accessory": bool(is_accessory),
                "reorder_level_qty": f"{reorder_level:.3f}",
                "required_quantity": f"{req_qty:.3f}",
                "available_quantity": f"{available:.3f}",
                "shortage_quantity": f"{shortage:.3f}",
            },
        },
    )
    supersede_selection_needs(
        product_id=product_id,
        channel="CONTRACT",
        superseded_by_ref=subscription_number or f"SUB-{subscription_id}",
    )
    return need, created


def upsert_b2b_sale_purchase_need(
    *,
    b2b_sale,
    product_id: int,
    required_quantity: Decimal,
    created_by=None,
) -> tuple[PurchaseNeed | None, bool]:
    warehouse = ensure_primary_warehouse()
    snap = _resolve_product_inventory_snapshot(product_id)
    inventory = snap["inventory_item"]
    if not inventory or not snap["stock_tracking_enabled"]:
        return None, False

    req_qty = _qty(required_quantity)
    if req_qty <= QUANTITY_ZERO:
        return None, False

    available = snap["available_quantity"]
    reorder_level = snap["reorder_level_qty"]
    shortage = max(QUANTITY_ZERO, req_qty - available)
    extra = {
        "b2b_sale_id": int(b2b_sale.id),
        "bill_no": (getattr(b2b_sale, "bill_no", "") or "").strip(),
        "vendor_id": getattr(b2b_sale, "vendor_id", None),
        "vendor_name": (getattr(b2b_sale, "vendor_name_snapshot", "") or "").strip(),
        "branch_id": getattr(b2b_sale, "branch_id", None),
    }

    if shortage <= QUANTITY_ZERO:
        if reorder_level > QUANTITY_ZERO and (available - req_qty) <= reorder_level:
            return upsert_low_stock_alert_need(
                product_id=product_id,
                origin_channel="B2B_SALE",
                source_ref_id=b2b_sale.id,
                required_quantity=req_qty,
                available_quantity=available,
                reorder_level=reorder_level,
                branch_id=getattr(b2b_sale, "branch_id", None),
                created_by=created_by,
                note=f"Low stock refill alert from B2B bill {b2b_sale.bill_no or b2b_sale.id} ({snap['product_name']})",
                extra_snapshot=extra,
            )
        return None, False

    source_key = b2b_sale_purchase_need_source_key(b2b_sale_id=int(b2b_sale.id), product_id=int(product_id))
    trigger_reason = "OUT_OF_STOCK" if available <= QUANTITY_ZERO else "INSUFFICIENT"
    priority = PurchaseNeed.Priority.HIGH if available <= QUANTITY_ZERO else PurchaseNeed.Priority.MEDIUM

    need, created = PurchaseNeed.objects.update_or_create(
        product_id=product_id,
        warehouse=warehouse,
        status=PurchaseNeedStatus.OPEN,
        source_module=PurchaseNeed.SourceModule.B2B_SALE,
        source_object_id=source_key,
        defaults={
            "required_quantity": req_qty,
            "available_quantity": available,
            "shortage_quantity": shortage,
            "branch_id": getattr(b2b_sale, "branch_id", None),
            "priority": priority,
            "created_by": created_by if getattr(created_by, "pk", None) else None,
            "note": f"Auto-created from B2B bill {b2b_sale.bill_no or b2b_sale.id} for {snap['product_name']}",
            "product_name_snapshot": snap["product_name"],
            "demand_snapshot": {
                "inventory_item_id": snap["inventory_item_id"],
                "sku": snap["sku"],
                "product_code": snap["product_code"],
                "item_type": snap["item_type"],
                "origin_channel": "B2B_SALE",
                "trigger_reason": trigger_reason,
                "blocks_delivery": True,
                "reorder_level_qty": f"{reorder_level:.3f}",
                "required_quantity": f"{req_qty:.3f}",
                "available_quantity": f"{available:.3f}",
                "shortage_quantity": f"{shortage:.3f}",
                **extra,
            },
        },
    )
    supersede_selection_needs(
        product_id=product_id,
        channel="B2B_SALE",
        superseded_by_ref=b2b_sale.bill_no or f"B2B-{b2b_sale.id}",
    )
    return need, created


@transaction.atomic
def create_selection_refill_request(
    *,
    product_id: int,
    channel: str,
    requested_quantity: Decimal | None = None,
    customer_id: int | None = None,
    branch_id: int | None = None,
    note: str = "",
    created_by=None,
) -> tuple[PurchaseNeed, bool]:
    """
    Create or update an inline refill request when a user selects a low-stock or out-of-stock item
    in Contract, Direct Sale, or B2B Sale before or alongside saving the order.
    """
    clean_channel = (channel or "DIRECT_SALE").strip().upper()
    if clean_channel not in {"CONTRACT", "DIRECT_SALE", "B2B_SALE"}:
        clean_channel = "DIRECT_SALE"

    warehouse = ensure_primary_warehouse()
    snap = _resolve_product_inventory_snapshot(product_id)
    if snap["product"] is None:
        raise ValueError(f"Product #{product_id} was not found.")

    available = snap["available_quantity"]
    reorder_level = snap["reorder_level_qty"]
    req_qty = _qty(requested_quantity) if requested_quantity and _qty(requested_quantity) > QUANTITY_ZERO else max(reorder_level, Decimal("1.000"))

    if available <= QUANTITY_ZERO:
        trigger_reason = "OUT_OF_STOCK"
        shortage = max(req_qty, Decimal("1.000"))
        priority = PurchaseNeed.Priority.HIGH
    elif available < req_qty:
        trigger_reason = "INSUFFICIENT"
        shortage = max(Decimal("1.000"), req_qty - available)
        priority = PurchaseNeed.Priority.HIGH
    elif reorder_level > QUANTITY_ZERO and available <= reorder_level:
        trigger_reason = "LOW_STOCK"
        shortage = max(Decimal("1.000"), reorder_level - available + req_qty)
        priority = PurchaseNeed.Priority.MEDIUM
    else:
        trigger_reason = "MANUAL_REFILL"
        shortage = req_qty
        priority = PurchaseNeed.Priority.LOW

    source_key = selection_purchase_need_source_key(channel=clean_channel, product_id=product_id)
    existing = PurchaseNeed.objects.filter(
        product_id=product_id,
        warehouse=warehouse,
        source_module=PurchaseNeed.SourceModule.LOW_STOCK,
        source_object_id=source_key,
        status__in=[
            PurchaseNeedStatus.OPEN,
            PurchaseNeedStatus.IN_REVIEW,
            PurchaseNeedStatus.ORDERED,
            PurchaseNeedStatus.PARTIALLY_FULFILLED,
        ],
    ).first()

    demand_snapshot = {
        **(existing.demand_snapshot if existing and isinstance(existing.demand_snapshot, dict) else {}),
        "inventory_item_id": snap["inventory_item_id"],
        "sku": snap["sku"],
        "product_code": snap["product_code"],
        "item_type": snap["item_type"],
        "origin_channel": clean_channel,
        "trigger_reason": trigger_reason,
        "blocks_delivery": False,
        "selection_request": True,
        "reorder_level_qty": f"{reorder_level:.3f}",
        "required_quantity": f"{req_qty:.3f}",
        "available_quantity": f"{available:.3f}",
        "shortage_quantity": f"{shortage:.3f}",
    }

    resolved_note = (note or "").strip() or (
        f"Refill requested on product selection ({clean_channel} · {trigger_reason.replace('_', ' ').title()})"
    )

    if existing is not None:
        existing.required_quantity = max(existing.required_quantity, req_qty)
        existing.available_quantity = available
        existing.shortage_quantity = max(existing.shortage_quantity, shortage)
        existing.priority = priority
        if customer_id and not existing.customer_id:
            existing.customer_id = customer_id
        if branch_id and not existing.branch_id:
            existing.branch_id = branch_id
        existing.note = resolved_note
        existing.demand_snapshot = demand_snapshot
        existing.save(
            update_fields=[
                "required_quantity",
                "available_quantity",
                "shortage_quantity",
                "priority",
                "customer",
                "branch",
                "note",
                "demand_snapshot",
                "updated_at",
            ]
        )
        return existing, False

    need = PurchaseNeed.objects.create(
        product_id=product_id,
        warehouse=warehouse,
        status=PurchaseNeedStatus.OPEN,
        source_module=PurchaseNeed.SourceModule.LOW_STOCK,
        source_object_id=source_key,
        required_quantity=req_qty,
        available_quantity=available,
        shortage_quantity=shortage,
        customer_id=customer_id,
        branch_id=branch_id,
        priority=priority,
        created_by=created_by if getattr(created_by, "pk", None) else None,
        note=resolved_note,
        product_name_snapshot=snap["product_name"],
        demand_snapshot=demand_snapshot,
    )
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=need,
        performed_by=created_by,
        metadata={
            "event": "SELECTION_STOCK_REFILL_REQUESTED",
            "purchase_need_id": need.id,
            "need_no": need.need_no,
            "product_id": product_id,
            "channel": clean_channel,
            "trigger_reason": trigger_reason,
            "shortage_quantity": str(shortage),
        },
    )
    return need, True


@transaction.atomic
def quick_refill_purchase_need(
    *,
    need_id: int,
    quantity=None,
    unit_cost=None,
    stock_location_id: int | None = None,
    notes: str = "",
    performed_by=None,
) -> dict:
    """
    Post an immediate approved StockAdjustment (ADJUSTMENT_IN + accounting bridge),
    reconcile open needs for the product, and mark the targeted PurchaseNeed fulfilled if covered.
    """
    from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product
    from inventory.services.purchase_need_reconciliation_service import (
        recheck_purchase_need_availability,
        reconcile_open_needs_after_inventory_in,
    )
    from inventory.services.stock_service import (
        approve_stock_adjustment,
        generate_stock_adjustment_number,
        post_stock_adjustment,
    )

    need = (
        PurchaseNeed.objects.select_for_update(of=("self",))
        .select_related("product", "warehouse", "branch")
        .filter(pk=int(need_id))
        .first()
    )
    if need is None:
        raise ValueError("Stock need not found.")
    if need.status in {PurchaseNeedStatus.CANCELLED, PurchaseNeedStatus.CLOSED}:
        raise ValueError(f"Cannot refill a {need.status.lower()} stock request.")

    qty = _qty(quantity) if quantity not in (None, "") else max(_qty(need.shortage_quantity), Decimal("1.000"))
    if qty <= QUANTITY_ZERO:
        raise ValueError("Refill quantity must be greater than zero.")

    inv_item, _ = prepare_inventory_profile_for_product(
        product_id=need.product_id,
        actor=performed_by,
        stock_tracking_enabled=True,
    )

    resolved_cost = _money(unit_cost) if unit_cost not in (None, "") else MONEY_ZERO
    if resolved_cost <= MONEY_ZERO:
        for cand in (
            inv_item.purchase_unit_cost,
            inv_item.standard_unit_cost,
            getattr(need.product, "wholesale_price", None),
            getattr(need.product, "base_price", None),
        ):
            if cand is not None and _money(cand) > MONEY_ZERO:
                resolved_cost = _money(cand)
                break

    loc = None
    if stock_location_id:
        loc = StockLocation.objects.filter(pk=int(stock_location_id), is_active=True).first()
    if loc is None:
        loc = inv_item.default_stock_location
    if loc is None and need.warehouse_id and need.warehouse.stock_location_id:
        loc = need.warehouse.stock_location
    if loc is None:
        loc = (
            StockLocation.objects.filter(is_active=True, is_default_receiving_location=True).first()
            or StockLocation.objects.filter(is_active=True).order_by("id").first()
        )
    if loc is None:
        raise ValueError("No active stock location exists. Configure a stock location first.")

    if resolved_cost > MONEY_ZERO and _money(inv_item.standard_unit_cost) <= MONEY_ZERO:
        inv_item.standard_unit_cost = resolved_cost
        inv_item.save(update_fields=["standard_unit_cost", "updated_at"])

    today = timezone.localdate()
    clean_notes = (notes or "").strip() or f"Quick stock refill for {need.need_no} ({need.product_name_snapshot or need.product.name})"
    adjustment = StockAdjustment.objects.create(
        adjustment_no=generate_stock_adjustment_number(adjustment_date=today),
        adjustment_date=today,
        reason=clean_notes[:255],
        stock_location=loc,
        created_by=performed_by if getattr(performed_by, "is_authenticated", False) else None,
    )
    StockAdjustmentLine.objects.create(
        stock_adjustment=adjustment,
        inventory_item=inv_item,
        quantity_delta=qty,
        unit_cost_snapshot=resolved_cost,
        notes=clean_notes[:255],
    )
    approve_stock_adjustment(stock_adjustment_id=adjustment.id, approved_by=performed_by)
    post_stock_adjustment(stock_adjustment_id=adjustment.id, posted_by=performed_by)

    # Ensure all needs for this product (including ORDERED/IN_REVIEW) are reconciled
    reconcile_open_needs_after_inventory_in(product_ids=[need.product_id], actor=performed_by)
    recheck_result = recheck_purchase_need_availability(
        need_id=need.id,
        actor=performed_by,
        allow_ordered_fulfill=True,
    )
    need.refresh_from_db()

    # For LOW_STOCK / selection alerts, mark fulfilled once stock exceeds reorder or covers requested qty
    if need.status not in {PurchaseNeedStatus.FULFILLED, PurchaseNeedStatus.CLOSED, PurchaseNeedStatus.CANCELLED}:
        avail_now = _qty(inv_item.available_qty())
        reorder_now = _qty(inv_item.reorder_level_qty)
        if need.source_module == PurchaseNeed.SourceModule.LOW_STOCK and (reorder_now <= QUANTITY_ZERO or avail_now > reorder_now):
            need.status = PurchaseNeedStatus.FULFILLED
            need.shortage_quantity = QUANTITY_ZERO
            need.available_quantity = avail_now
            need.fulfilled_at = timezone.now()
            need.save(update_fields=["status", "shortage_quantity", "available_quantity", "fulfilled_at", "updated_at"])

    snapshot = dict(need.demand_snapshot or {})
    snapshot.update(
        {
            "resolution_mode": "QUICK_REFILL",
            "last_stock_adjustment_id": adjustment.id,
            "last_stock_adjustment_no": adjustment.adjustment_no,
            "last_refill_qty": f"{qty:.3f}",
            "last_refill_at": timezone.now().isoformat(),
        }
    )
    need.demand_snapshot = snapshot
    need.save(update_fields=["demand_snapshot", "updated_at"])

    log_audit(
        action_type=AuditLog.ActionType.STOCK_ADJUSTMENT_POSTED,
        instance=need,
        performed_by=performed_by,
        metadata={
            "event": "PURCHASE_NEED_QUICK_REFILLED",
            "purchase_need_id": need.id,
            "need_no": need.need_no,
            "stock_adjustment_id": adjustment.id,
            "adjustment_no": adjustment.adjustment_no,
            "quantity_added": str(qty),
            "new_status": need.status,
        },
    )

    return {
        "updated": True,
        "purchase_need_id": need.id,
        "need_no": need.need_no,
        "new_status": need.status,
        "stock_adjustment_id": adjustment.id,
        "adjustment_no": adjustment.adjustment_no,
        "stock_location_id": loc.id,
        "stock_location_name": loc.name,
        "added_quantity": f"{qty:.3f}",
        "unit_cost": f"{resolved_cost:.2f}",
        "new_on_hand": f"{_qty(inv_item.current_stock_quantity()):.3f}",
        "new_available": f"{_qty(inv_item.available_qty()):.3f}",
        "recheck": recheck_result,
    }


@transaction.atomic
def create_purchase_request_from_needs(
    *,
    need_ids: list[int],
    vendor_id: int | None = None,
    stock_location_id: int | None = None,
    notes: str = "",
    auto_approve: bool = True,
    auto_convert_to_po: bool = False,
    expected_date=None,
    performed_by=None,
) -> dict:
    """
    Convert one or more open PurchaseNeed rows into a canonical PurchaseRequest
    (and optionally approve + convert to PurchaseOrder when vendor is provided).
    """
    from accounting.models import Vendor
    from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product
    from inventory.services.procurement_service import (
        approve_purchase_request,
        convert_purchase_request_to_po,
    )

    clean_ids = []
    for raw in need_ids or []:
        try:
            nid = int(raw)
        except (TypeError, ValueError):
            continue
        if nid > 0 and nid not in clean_ids:
            clean_ids.append(nid)
    if not clean_ids:
        raise ValueError("Select at least one open stock need to convert to a Purchase Request.")

    needs = list(
        PurchaseNeed.objects.select_for_update(of=("self",))
        .select_related("product", "warehouse", "branch")
        .filter(pk__in=clean_ids)
        .order_by("id")
    )
    if not needs:
        raise ValueError("No matching stock needs found.")

    ineligible = [
        n.need_no
        for n in needs
        if n.status in {PurchaseNeedStatus.FULFILLED, PurchaseNeedStatus.CANCELLED, PurchaseNeedStatus.CLOSED}
    ]
    if ineligible:
        raise ValueError(f"Already closed/fulfilled stock needs cannot be converted: {', '.join(ineligible)}")

    vendor = None
    if vendor_id:
        vendor = Vendor.objects.filter(pk=int(vendor_id)).first()
        if vendor is None:
            raise ValueError(f"Vendor #{vendor_id} was not found.")
    if auto_convert_to_po and vendor is None:
        raise ValueError("Vendor is required when converting directly to a Purchase Order.")

    loc = None
    if stock_location_id:
        loc = StockLocation.objects.filter(pk=int(stock_location_id), is_active=True).first()
        if loc is None:
            raise ValueError(f"Stock location #{stock_location_id} was not found.")
    if loc is None:
        loc = (
            StockLocation.objects.filter(is_active=True, is_default_receiving_location=True).first()
            or StockLocation.objects.filter(is_active=True).order_by("id").first()
        )

    primary_need = needs[0]
    branch = primary_need.branch or (getattr(loc, "branch", None) if loc else None)
    need_numbers = ", ".join(n.need_no for n in needs)
    pr_notes = (notes or "").strip() or f"Auto-created from Stock Request(s): {need_numbers}"

    pr = PurchaseRequest.objects.create(
        request_date=timezone.localdate(),
        requested_by=performed_by if getattr(performed_by, "is_authenticated", False) else None,
        branch=branch,
        stock_location=loc,
        vendor=vendor,
        source_purchase_need=primary_need,
        notes=pr_notes[:1000],
    )

    qty_by_item: dict[int, Decimal] = {}
    notes_by_item: dict[int, list[str]] = {}
    item_by_id: dict[int, InventoryItem] = {}
    for need in needs:
        inv_item, _ = prepare_inventory_profile_for_product(
            product_id=need.product_id,
            actor=performed_by,
            stock_tracking_enabled=True,
        )
        req_q = _qty(need.shortage_quantity)
        if req_q <= QUANTITY_ZERO:
            req_q = max(_qty(need.required_quantity), Decimal("1.000"))
        qty_by_item[inv_item.id] = qty_by_item.get(inv_item.id, QUANTITY_ZERO) + req_q
        notes_by_item.setdefault(inv_item.id, []).append(need.need_no)
        item_by_id[inv_item.id] = inv_item

    for item_id, total_q in qty_by_item.items():
        PurchaseRequestLine.objects.create(
            purchase_request=pr,
            inventory_item=item_by_id[item_id],
            quantity_requested=total_q,
            notes=f"Stock needs: {', '.join(notes_by_item[item_id])}"[:255],
        )

    po = None
    if auto_approve or auto_convert_to_po:
        pr, _ = approve_purchase_request(purchase_request_id=pr.id, performed_by=performed_by)
    if auto_convert_to_po:
        po, pr = convert_purchase_request_to_po(
            purchase_request_id=pr.id,
            performed_by=performed_by,
            expected_date=expected_date,
        )

    next_need_status = PurchaseNeedStatus.ORDERED if po is not None else PurchaseNeedStatus.IN_REVIEW
    for need in needs:
        need.status = next_need_status
        snap = dict(need.demand_snapshot or {})
        snap.update(
            {
                "purchase_request_id": pr.id,
                "purchase_request_no": pr.request_no,
                "purchase_request_status": pr.status,
                "purchase_order_id": po.id if po else snap.get("purchase_order_id"),
                "purchase_order_no": po.po_no if po else snap.get("purchase_order_no"),
                "procurement_linked_at": timezone.now().isoformat(),
            }
        )
        need.demand_snapshot = snap
        need.save(update_fields=["status", "demand_snapshot", "updated_at"])

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=pr,
        performed_by=performed_by,
        metadata={
            "event": "PURCHASE_REQUEST_CREATED_FROM_STOCK_NEEDS",
            "purchase_request_id": pr.id,
            "request_no": pr.request_no,
            "purchase_order_id": po.id if po else None,
            "po_no": po.po_no if po else None,
            "need_ids": [n.id for n in needs],
            "need_nos": [n.need_no for n in needs],
        },
    )

    return {
        "created": True,
        "purchase_request_id": pr.id,
        "request_no": pr.request_no,
        "purchase_request_status": pr.status,
        "purchase_order_id": po.id if po else None,
        "po_no": po.po_no if po else None,
        "updated_need_ids": [n.id for n in needs],
        "new_need_status": next_need_status,
    }
