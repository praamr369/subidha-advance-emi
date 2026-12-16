from __future__ import annotations

from decimal import Decimal
from typing import Any

from django.db.models import F, Q, Sum
from django.utils import timezone

from billing.models import (
    B2BVendorSale,
    B2BVendorSaleStatus,
    DirectSale,
    DirectSaleStatus,
)
from contracts.models import Subscription
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    PurchaseNeed,
    PurchaseNeedStatus,
    SOFT_HOLD_MOVEMENT_TYPES,
    StockLedger,
    StockMovementType,
)
from subscriptions.enums import DeliveryStatus, FulfillmentStatus, SubscriptionStatus
from subscriptions.models import Product


QUANTITY_ZERO = Decimal("0.000")

ACTIVE_NEED_STATUSES = [
    PurchaseNeedStatus.OPEN,
    PurchaseNeedStatus.IN_REVIEW,
    PurchaseNeedStatus.ORDERED,
    PurchaseNeedStatus.PARTIALLY_FULFILLED,
]

TRACKABLE_ITEM_TYPES = [
    InventoryItemType.FINISHED_GOOD,
    InventoryItemType.ACCESSORY,
    InventoryItemType.RAW_MATERIAL,
]

ITEM_TYPE_LABELS = {
    InventoryItemType.FINISHED_GOOD: "Finished Goods",
    InventoryItemType.ACCESSORY: "Accessories",
    InventoryItemType.RAW_MATERIAL: "Raw Materials",
}

CHANNEL_LABELS = {
    "CONTRACT": "Contracts (SFEMI / Rent / Lease)",
    "DIRECT_SALE": "Direct Sale",
    "B2B_SALE": "B2B Wholesale / Vendor Sale",
    "LOW_STOCK": "Low Stock / Refill Alert",
    "OTHER": "General Inventory",
}

PIPELINE_STAGE_ORDER = [
    "SOLD_OR_CONTRACTED",
    "NEEDS_REFILL",
    "PROCUREMENT_ORDERED",
    "STOCK_CLEARED_READY",
    "IN_DELIVERY",
    "DELIVERED",
]


def _qty(value) -> Decimal:
    return Decimal(str(value or QUANTITY_ZERO)).quantize(Decimal("0.001"))


def _resolve_item_type(product: Product | None, inv_item: InventoryItem | None = None) -> str:
    raw = (
        getattr(inv_item, "stock_item_type", None)
        or getattr(product, "item_type", None)
        or InventoryItemType.FINISHED_GOOD
    )
    normalized = str(raw).strip().upper()
    if normalized in {
        InventoryItemType.FINISHED_GOOD,
        InventoryItemType.ACCESSORY,
        InventoryItemType.RAW_MATERIAL,
        "SERVICE",
    }:
        return normalized
    return InventoryItemType.FINISHED_GOOD


def _resolve_need_channel(need: PurchaseNeed) -> str:
    snap = need.demand_snapshot if isinstance(need.demand_snapshot, dict) else {}
    origin = str(snap.get("origin_channel") or "").strip().upper()
    if origin in {"EMI", "RENT", "LEASE", "CONTRACT", "SUBSCRIPTION_DEMAND", "WINNER_DELIVERY"}:
        return "CONTRACT"
    if origin in {"DIRECT_SALE", "B2B_SALE"}:
        return origin

    src_mod = (need.source_module or "").strip().upper()
    src_obj = (need.source_object_id or "").strip().lower()
    if src_mod in {PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND, PurchaseNeed.SourceModule.WINNER_DELIVERY}:
        return "CONTRACT"
    if src_mod == PurchaseNeed.SourceModule.DIRECT_SALE or src_obj.startswith("ds:"):
        return "DIRECT_SALE"
    if src_mod == PurchaseNeed.SourceModule.B2B_SALE or src_obj.startswith("b2b:"):
        return "B2B_SALE"
    if src_obj.startswith("sub:") or src_obj.startswith("low:emi:") or src_obj.startswith("low:rent:") or src_obj.startswith("low:lease:") or src_obj.startswith("select:contract:"):
        return "CONTRACT"
    if src_obj.startswith("select:direct_sale:") or src_obj.startswith("low:direct_sale:"):
        return "DIRECT_SALE"
    if src_obj.startswith("select:b2b_sale:") or src_obj.startswith("low:b2b_sale:"):
        return "B2B_SALE"
    if src_mod == PurchaseNeed.SourceModule.LOW_STOCK:
        return "LOW_STOCK"
    return "OTHER"


def _compute_bulk_inventory_metrics(*, branch_id: int | None = None) -> dict[int, dict[str, Any]]:
    """
    Compute live physical on-hand, reserved, and available quantities across active
    tracked products without per-item N+1 SQL queries.
    """
    ledger_qs = StockLedger.objects.exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
    res_qs = StockLedger.objects.filter(
        movement_type__in=[StockMovementType.SALE_RESERVE, StockMovementType.SALE_RELEASE]
    )
    if branch_id is not None:
        ledger_qs = ledger_qs.filter(stock_location__branch_id=branch_id)
        res_qs = res_qs.filter(stock_location__branch_id=branch_id)

    net_ledger_map: dict[int, Decimal] = {}
    for row in ledger_qs.values("inventory_item_id").annotate(
        total_in=Sum("quantity_in"),
        total_out=Sum("quantity_out"),
    ):
        net_ledger_map[int(row["inventory_item_id"])] = _qty(row["total_in"]) - _qty(row["total_out"])

    reserved_map: dict[int, Decimal] = {}
    for row in res_qs.values("inventory_item_id").annotate(
        res_in=Sum("quantity_in"),
        res_out=Sum("quantity_out"),
    ):
        reserved_map[int(row["inventory_item_id"])] = max(
            QUANTITY_ZERO,
            _qty(row["res_in"]) - _qty(row["res_out"]),
        )

    metrics_by_product: dict[int, dict[str, Any]] = {}
    products = (
        Product.objects.filter(is_active=True)
        .select_related("inventory_profile", "inventory_profile__default_stock_location")
        .order_by("name", "id")
    )
    for product in products:
        inv_item = getattr(product, "inventory_profile", None)
        item_type = _resolve_item_type(product, inv_item)
        if item_type == "SERVICE":
            continue
        if inv_item is not None and not inv_item.stock_tracking_enabled:
            continue

        if inv_item is None:
            on_hand = QUANTITY_ZERO
            reserved = QUANTITY_ZERO
            available = QUANTITY_ZERO
            reorder_level = QUANTITY_ZERO
            sku = (product.sku or "").strip().upper() or None
            inv_id = None
            tracking_ready = False
        else:
            opening = QUANTITY_ZERO
            if branch_id is None or getattr(inv_item.default_stock_location, "branch_id", None) == branch_id:
                opening = _qty(inv_item.opening_stock_qty)
            on_hand = max(QUANTITY_ZERO, net_ledger_map.get(inv_item.id, QUANTITY_ZERO) + opening)
            reserved = reserved_map.get(inv_item.id, QUANTITY_ZERO)
            available = max(QUANTITY_ZERO, on_hand - reserved)
            reorder_level = _qty(inv_item.reorder_level_qty)
            sku = (inv_item.sku or product.sku or "").strip().upper() or None
            inv_id = inv_item.id
            tracking_ready = True

        is_low_stock = bool(
            available > QUANTITY_ZERO
            and reorder_level > QUANTITY_ZERO
            and available <= reorder_level
        )
        if available <= QUANTITY_ZERO:
            stock_health = "OUT_OF_STOCK"
            recommended_refill = max(reorder_level, Decimal("1.000"))
        elif is_low_stock:
            stock_health = "LOW_STOCK"
            recommended_refill = max((reorder_level * Decimal("2")) - available, Decimal("1.000"))
        else:
            stock_health = "IN_STOCK"
            recommended_refill = QUANTITY_ZERO

        metrics_by_product[int(product.id)] = {
            "product_id": int(product.id),
            "inventory_item_id": inv_id,
            "product_name": product.name,
            "product_code": product.product_code,
            "sku": sku,
            "item_type": item_type,
            "tracking_ready": tracking_ready,
            "on_hand_qty": on_hand,
            "reserved_qty": reserved,
            "available_qty": available,
            "reorder_level_qty": reorder_level,
            "is_in_stock": available > QUANTITY_ZERO,
            "is_low_stock": is_low_stock,
            "stock_health": stock_health,
            "recommended_refill_qty": recommended_refill,
        }
    return metrics_by_product


def _serialize_need_brief(need: PurchaseNeed) -> dict[str, Any]:
    snap = need.demand_snapshot if isinstance(need.demand_snapshot, dict) else {}
    inv_item = getattr(need.product, "inventory_profile", None)
    return {
        "id": need.id,
        "need_no": need.need_no,
        "product_id": need.product_id,
        "product_name": need.product_name_snapshot or getattr(need.product, "name", ""),
        "product_code": snap.get("product_code") or getattr(need.product, "product_code", ""),
        "sku": snap.get("sku") or getattr(inv_item, "sku", None) or getattr(need.product, "sku", None),
        "item_type": snap.get("item_type") or _resolve_item_type(need.product, inv_item),
        "status": need.status,
        "priority": need.priority,
        "source_module": need.source_module,
        "source_object_id": need.source_object_id,
        "channel": _resolve_need_channel(need),
        "trigger_reason": snap.get("trigger_reason") or "",
        "required_quantity": f"{_qty(need.required_quantity):.3f}",
        "available_quantity": f"{_qty(need.available_quantity):.3f}",
        "shortage_quantity": f"{_qty(need.shortage_quantity):.3f}",
        "purchase_request_id": snap.get("purchase_request_id"),
        "purchase_request_no": snap.get("purchase_request_no"),
        "purchase_order_id": snap.get("purchase_order_id"),
        "purchase_order_no": snap.get("purchase_order_no"),
        "created_at": need.created_at.isoformat() if need.created_at else None,
        "updated_at": need.updated_at.isoformat() if need.updated_at else None,
    }


def get_stock_refill_inventory_posture(
    *,
    branch_id: int | None = None,
    item_type: str | None = None,
    search: str = "",
    limit: int = 120,
) -> dict[str, Any]:
    """
    Live stock vs refill report across Finished Goods, Accessories, and Raw Materials:
    how many products are healthy in stock, low stock, out of stock, and how many need refill.
    """
    metrics = _compute_bulk_inventory_metrics(branch_id=branch_id)
    open_needs_qs = PurchaseNeed.objects.filter(status__in=ACTIVE_NEED_STATUSES).select_related(
        "product",
        "product__inventory_profile",
    )
    if branch_id is not None:
        open_needs_qs = open_needs_qs.filter(Q(branch_id=branch_id) | Q(branch__isnull=True))

    needs_by_product: dict[int, list[PurchaseNeed]] = {}
    for need in open_needs_qs.order_by("-created_at", "-id"):
        needs_by_product.setdefault(int(need.product_id), []).append(need)

    clean_type = (item_type or "ALL").strip().upper()
    clean_search = (search or "").strip().lower()

    by_type_acc: dict[str, dict[str, Any]] = {
        t: {
            "item_type": t,
            "label": ITEM_TYPE_LABELS[t],
            "total_products": 0,
            "in_stock_count": 0,
            "healthy_in_stock_count": 0,
            "low_stock_count": 0,
            "out_of_stock_count": 0,
            "needs_refill_count": 0,
            "total_on_hand_qty": QUANTITY_ZERO,
            "total_available_qty": QUANTITY_ZERO,
            "total_refill_qty_needed": QUANTITY_ZERO,
            "open_refill_requests_count": 0,
        }
        for t in TRACKABLE_ITEM_TYPES
    }

    summary = {
        "total_products": 0,
        "in_stock_count": 0,
        "healthy_in_stock_count": 0,
        "low_stock_count": 0,
        "out_of_stock_count": 0,
        "needs_refill_count": 0,
        "total_on_hand_qty": QUANTITY_ZERO,
        "total_reserved_qty": QUANTITY_ZERO,
        "total_available_qty": QUANTITY_ZERO,
        "total_refill_qty_needed": QUANTITY_ZERO,
        "open_refill_requests_count": 0,
    }

    refill_rows: list[dict[str, Any]] = []
    stock_rows: list[dict[str, Any]] = []

    for prod_id, row in metrics.items():
        itype = row["item_type"]
        if itype not in by_type_acc:
            continue
        if clean_type not in {"", "ALL"} and itype != clean_type:
            continue
        if clean_search:
            haystack = f"{row['product_name']} {row['product_code']} {row['sku'] or ''}".lower()
            if clean_search not in haystack:
                continue

        prod_needs = needs_by_product.get(prod_id, [])
        open_shortage = sum((_qty(n.shortage_quantity) for n in prod_needs), QUANTITY_ZERO)
        refill_qty_needed = max(row["recommended_refill_qty"], open_shortage)
        needs_refill = row["stock_health"] in {"OUT_OF_STOCK", "LOW_STOCK"} or len(prod_needs) > 0

        bucket = by_type_acc[itype]
        bucket["total_products"] += 1
        summary["total_products"] += 1
        bucket["total_on_hand_qty"] += row["on_hand_qty"]
        bucket["total_available_qty"] += row["available_qty"]
        summary["total_on_hand_qty"] += row["on_hand_qty"]
        summary["total_reserved_qty"] += row["reserved_qty"]
        summary["total_available_qty"] += row["available_qty"]

        if row["is_in_stock"]:
            bucket["in_stock_count"] += 1
            summary["in_stock_count"] += 1
        if row["stock_health"] == "IN_STOCK":
            bucket["healthy_in_stock_count"] += 1
            summary["healthy_in_stock_count"] += 1
        elif row["stock_health"] == "LOW_STOCK":
            bucket["low_stock_count"] += 1
            summary["low_stock_count"] += 1
        else:
            bucket["out_of_stock_count"] += 1
            summary["out_of_stock_count"] += 1

        if needs_refill:
            bucket["needs_refill_count"] += 1
            bucket["total_refill_qty_needed"] += refill_qty_needed
            summary["needs_refill_count"] += 1
            summary["total_refill_qty_needed"] += refill_qty_needed

        bucket["open_refill_requests_count"] += len(prod_needs)
        summary["open_refill_requests_count"] += len(prod_needs)

        latest_need = prod_needs[0] if prod_needs else None
        latest_snap = latest_need.demand_snapshot if latest_need and isinstance(latest_need.demand_snapshot, dict) else {}
        serialized_row = {
            "product_id": prod_id,
            "inventory_item_id": row["inventory_item_id"],
            "product_name": row["product_name"],
            "product_code": row["product_code"],
            "sku": row["sku"],
            "item_type": itype,
            "tracking_ready": row["tracking_ready"],
            "on_hand_qty": f"{row['on_hand_qty']:.3f}",
            "reserved_qty": f"{row['reserved_qty']:.3f}",
            "available_qty": f"{row['available_qty']:.3f}",
            "reorder_level_qty": f"{row['reorder_level_qty']:.3f}",
            "stock_health": row["stock_health"],
            "needs_refill": needs_refill,
            "recommended_refill_qty": f"{refill_qty_needed:.3f}",
            "open_needs_count": len(prod_needs),
            "open_shortage_qty": f"{open_shortage:.3f}",
            "latest_need_id": latest_need.id if latest_need else None,
            "latest_need_no": latest_need.need_no if latest_need else None,
            "latest_need_status": latest_need.status if latest_need else None,
            "purchase_request_no": latest_snap.get("purchase_request_no"),
            "purchase_order_no": latest_snap.get("purchase_order_no"),
            "_sort_rank": (
                0 if row["stock_health"] == "OUT_OF_STOCK" else (1 if row["stock_health"] == "LOW_STOCK" else 2),
                -len(prod_needs),
                -float(refill_qty_needed),
                row["product_name"],
            ),
        }
        stock_rows.append(serialized_row)
        if needs_refill:
            refill_rows.append(serialized_row)

    refill_rows.sort(key=lambda item: item["_sort_rank"])
    stock_rows.sort(key=lambda item: item["_sort_rank"])
    for item in stock_rows:
        item.pop("_sort_rank", None)

    by_item_type_payload = []
    for t in TRACKABLE_ITEM_TYPES:
        entry = dict(by_type_acc[t])
        entry["total_on_hand_qty"] = f"{entry['total_on_hand_qty']:.3f}"
        entry["total_available_qty"] = f"{entry['total_available_qty']:.3f}"
        entry["total_refill_qty_needed"] = f"{entry['total_refill_qty_needed']:.3f}"
        by_item_type_payload.append(entry)

    formatted_summary = {
        **summary,
        "total_on_hand_qty": f"{summary['total_on_hand_qty']:.3f}",
        "total_reserved_qty": f"{summary['total_reserved_qty']:.3f}",
        "total_available_qty": f"{summary['total_available_qty']:.3f}",
        "total_refill_qty_needed": f"{summary['total_refill_qty_needed']:.3f}",
    }

    return {
        "generated_at": timezone.now().isoformat(),
        "summary": formatted_summary,
        "by_item_type": by_item_type_payload,
        "refill_products": refill_rows[: max(1, min(int(limit or 120), 500))],
    }


def _index_needs_for_orders() -> tuple[dict[int, list[PurchaseNeed]], dict[int, list[PurchaseNeed]], dict[int, list[PurchaseNeed]]]:
    """
    Map PurchaseNeed rows to Subscription ID, DirectSale ID, and B2BVendorSale ID via
    their canonical source_object_id patterns (`sub:<id>:...`, `ds:<id>:...`, `b2b:<id>:...`,
    and `low:<origin>:<ref>:p:<prod>`).
    """
    sub_needs: dict[int, list[PurchaseNeed]] = {}
    ds_needs: dict[int, list[PurchaseNeed]] = {}
    b2b_needs: dict[int, list[PurchaseNeed]] = {}

    needs = (
        PurchaseNeed.objects.select_related("product", "product__inventory_profile")
        .order_by("-created_at", "-id")[:1500]
    )
    for need in needs:
        src = (need.source_object_id or "").strip()
        snap = need.demand_snapshot if isinstance(need.demand_snapshot, dict) else {}
        parts = src.split(":")

        # Contracts
        if src.startswith("sub:") and len(parts) >= 2 and parts[1].isdigit():
            sub_needs.setdefault(int(parts[1]), []).append(need)
            continue
        if need.source_module in {PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND, PurchaseNeed.SourceModule.WINNER_DELIVERY} and src.isdigit():
            sub_needs.setdefault(int(src), []).append(need)
            continue
        if src.startswith("low:") and len(parts) >= 3 and parts[1] in {"emi", "rent", "lease", "contract"} and parts[2].isdigit():
            sub_needs.setdefault(int(parts[2]), []).append(need)
            continue
        if snap.get("subscription_id") and str(snap["subscription_id"]).isdigit():
            sub_needs.setdefault(int(snap["subscription_id"]), []).append(need)
            continue

        # Direct Sales
        if src.startswith("ds:") and len(parts) >= 2 and parts[1].isdigit():
            ds_needs.setdefault(int(parts[1]), []).append(need)
            continue
        if need.source_module == PurchaseNeed.SourceModule.DIRECT_SALE and src.isdigit():
            ds_needs.setdefault(int(src), []).append(need)
            continue
        if src.startswith("low:direct_sale:") and len(parts) >= 3 and parts[2].isdigit():
            ds_needs.setdefault(int(parts[2]), []).append(need)
            continue

        # B2B Sales
        if src.startswith("b2b:") and len(parts) >= 2 and parts[1].isdigit():
            b2b_needs.setdefault(int(parts[1]), []).append(need)
            continue
        if src.startswith("low:b2b_sale:") and len(parts) >= 3 and parts[2].isdigit():
            b2b_needs.setdefault(int(parts[2]), []).append(need)
            continue

    return sub_needs, ds_needs, b2b_needs


def _resolve_need_rollup(linked_needs: list[PurchaseNeed]) -> dict[str, Any]:
    active = [n for n in linked_needs if n.status in ACTIVE_NEED_STATUSES]
    blocking_open = [
        n
        for n in active
        if n.status in {PurchaseNeedStatus.OPEN, PurchaseNeedStatus.IN_REVIEW}
        and (
            n.source_module != PurchaseNeed.SourceModule.LOW_STOCK
            or Decimal(str(n.shortage_quantity or QUANTITY_ZERO)) > QUANTITY_ZERO
        )
    ]
    ordered_active = [
        n for n in active if n.status in {PurchaseNeedStatus.ORDERED, PurchaseNeedStatus.PARTIALLY_FULFILLED}
    ]
    pr_numbers = []
    po_numbers = []
    for n in linked_needs:
        snap = n.demand_snapshot if isinstance(n.demand_snapshot, dict) else {}
        if snap.get("purchase_request_no") and snap["purchase_request_no"] not in pr_numbers:
            pr_numbers.append(str(snap["purchase_request_no"]))
        if snap.get("purchase_order_no") and snap["purchase_order_no"] not in po_numbers:
            po_numbers.append(str(snap["purchase_order_no"]))
    return {
        "active_needs": active,
        "blocking_open": blocking_open,
        "ordered_active": ordered_active,
        "open_needs_count": len(active),
        "total_shortage_qty": sum((_qty(n.shortage_quantity) for n in active), QUANTITY_ZERO),
        "primary_need_id": active[0].id if active else (linked_needs[0].id if linked_needs else None),
        "primary_need_no": active[0].need_no if active else (linked_needs[0].need_no if linked_needs else None),
        "pr_numbers": pr_numbers,
        "po_numbers": po_numbers,
    }


def _stock_posture_for_items(product_qtys: list[tuple[Product | None, Decimal]], metrics: dict[int, dict[str, Any]]) -> tuple[str, list[str], list[dict[str, Any]]]:
    has_missing = False
    has_low = False
    item_types: list[str] = []
    line_items: list[dict[str, Any]] = []
    for product, req_qty in product_qtys:
        if product is None:
            continue
        inv_item = getattr(product, "inventory_profile", None)
        itype = _resolve_item_type(product, inv_item)
        if itype not in item_types:
            item_types.append(itype)
        metric = metrics.get(int(product.id))
        available = metric["available_qty"] if metric else QUANTITY_ZERO
        reorder = metric["reorder_level_qty"] if metric else QUANTITY_ZERO
        health = metric["stock_health"] if metric else "OUT_OF_STOCK"
        if health == "OUT_OF_STOCK" or available < _qty(req_qty):
            has_missing = True
        elif health == "LOW_STOCK":
            has_low = True
        line_items.append(
            {
                "product_id": product.id,
                "product_name": product.name,
                "product_code": product.product_code,
                "item_type": itype,
                "quantity": f"{_qty(req_qty):.3f}",
                "available_qty": f"{available:.3f}",
                "reorder_level_qty": f"{reorder:.3f}",
                "stock_health": health,
            }
        )
    if has_missing:
        return "SHORTAGE", item_types, line_items
    if has_low:
        return "LOW_STOCK", item_types, line_items
    return "IN_STOCK", item_types, line_items


def get_sell_to_delivered_pipeline(
    *,
    channel: str = "ALL",
    stage: str = "ALL",
    item_type: str = "ALL",
    search: str = "",
    branch_id: int | None = None,
    limit: int = 120,
) -> dict[str, Any]:
    """
    Track full end-to-end procedure across Contracts (SFEMI / Rent / Lease), Direct Sale, and B2B Sale:
    Sold/Contracted -> Refill Requested -> PR / PO Procurement -> Stock Cleared / Ready -> In Delivery -> Delivered.
    """
    clean_channel = (channel or "ALL").strip().upper()
    clean_stage = (stage or "ALL").strip().upper()
    clean_item_type = (item_type or "ALL").strip().upper()
    clean_search = (search or "").strip().lower()

    metrics = _compute_bulk_inventory_metrics(branch_id=branch_id)
    sub_needs, ds_needs, b2b_needs = _index_needs_for_orders()

    all_rows: list[dict[str, Any]] = []

    # 1. Contracts (SFEMI, RENT, LEASE)
    if clean_channel in {"ALL", "CONTRACT"}:
        subs_qs = (
            Subscription.objects.exclude(status=SubscriptionStatus.CANCELLED)
            .select_related("customer", "product", "product__inventory_profile", "branch")
            .prefetch_related("contract_items__product__inventory_profile", "deliveries")
            .order_by("-created_at", "-id")
        )
        if branch_id is not None:
            subs_qs = subs_qs.filter(branch_id=branch_id)
        for sub in subs_qs[:150]:
            c_items = [ci for ci in sub.contract_items.all() if getattr(ci, "status", "ACTIVE") != "CLOSED"]
            product_qtys = (
                [(ci.product, Decimal(str(ci.quantity or 1))) for ci in c_items]
                if c_items
                else [(sub.product, Decimal("1.000"))]
            )
            stock_badge, item_types, items_detail = _stock_posture_for_items(product_qtys, metrics)
            linked = sub_needs.get(int(sub.id), [])
            rollup = _resolve_need_rollup(linked)

            deliveries = sorted(sub.deliveries.all(), key=lambda d: (d.created_at or sub.created_at, d.id), reverse=True)
            latest_delivery = deliveries[0] if deliveries else None
            delivery_status = latest_delivery.status if latest_delivery else DeliveryStatus.PENDING

            if sub.fulfillment_status == FulfillmentStatus.DELIVERED or delivery_status == DeliveryStatus.DELIVERED:
                wf_stage = "DELIVERED"
                wf_label = "Delivered"
            elif delivery_status in {DeliveryStatus.DISPATCHED, DeliveryStatus.OUT_FOR_DELIVERY}:
                wf_stage = "IN_DELIVERY"
                wf_label = "Out for Delivery / Dispatched"
            elif rollup["ordered_active"]:
                wf_stage = "PROCUREMENT_ORDERED"
                wf_label = "PO Ordered — Awaiting Receipt"
            elif rollup["blocking_open"] or delivery_status == DeliveryStatus.BLOCKED_STOCK_UNAVAILABLE:
                wf_stage = "NEEDS_REFILL"
                wf_label = "Stock Blocked — Needs Refill"
            elif rollup["active_needs"]:
                wf_stage = "NEEDS_REFILL"
                wf_label = "Low Stock Refill Requested"
            else:
                wf_stage = "STOCK_CLEARED_READY"
                wf_label = "Stock Cleared — Ready to Deliver"

            ref_code = sub.subscription_number or sub.contract_reference or f"SUB-{sub.id}"
            all_rows.append(
                {
                    "record_key": f"CONTRACT:{sub.id}",
                    "channel": "CONTRACT",
                    "sub_channel": sub.plan_type,
                    "source_id": sub.id,
                    "reference_no": ref_code,
                    "party_name": getattr(sub.customer, "name", None) or "Customer",
                    "party_phone": getattr(sub.customer, "phone", None) or "",
                    "order_status": sub.status,
                    "fulfillment_status": sub.fulfillment_status,
                    "delivery_status": delivery_status,
                    "delivery_reference": getattr(latest_delivery, "delivery_reference", "") or "",
                    "workflow_stage": wf_stage,
                    "workflow_stage_label": wf_label,
                    "stock_badge": stock_badge,
                    "item_types": item_types,
                    "items_count": len(items_detail),
                    "items_summary": ", ".join(f"{i['product_name']} x{i['quantity']}" for i in items_detail[:3]),
                    "items_detail": items_detail,
                    "open_needs_count": rollup["open_needs_count"],
                    "open_shortage_qty": f"{rollup['total_shortage_qty']:.3f}",
                    "primary_need_id": rollup["primary_need_id"],
                    "primary_need_no": rollup["primary_need_no"],
                    "pr_numbers": rollup["pr_numbers"],
                    "po_numbers": rollup["po_numbers"],
                    "detail_route": f"/admin/subscriptions/{sub.id}",
                    "created_at": sub.created_at.isoformat() if sub.created_at else None,
                    "_sort_ts": sub.created_at.timestamp() if sub.created_at else 0.0,
                }
            )

    # 2. Direct Sales
    if clean_channel in {"ALL", "DIRECT_SALE"}:
        excluded_ds_statuses = {
            DirectSaleStatus.CANCELLED,
            DirectSaleStatus.CANCELLED_PRE_INVOICE,
            DirectSaleStatus.CANCELLED_AFTER_DELIVERY,
            DirectSaleStatus.REVERSED_POST_INVOICE,
            DirectSaleStatus.ARCHIVED,
        }
        ds_qs = (
            DirectSale.objects.exclude(status__in=list(excluded_ds_statuses))
            .select_related("customer", "branch")
            .prefetch_related("lines__product__inventory_profile")
            .order_by("-created_at", "-id")
        )
        if branch_id is not None:
            ds_qs = ds_qs.filter(branch_id=branch_id)
        for sale in ds_qs[:150]:
            lines = list(sale.lines.all())
            product_qtys = [(ln.product, Decimal(str(ln.quantity or 1))) for ln in lines]
            stock_badge, item_types, items_detail = _stock_posture_for_items(product_qtys, metrics)
            linked = ds_needs.get(int(sale.id), [])
            rollup = _resolve_need_rollup(linked)
            blocking_ds = [
                n for n in rollup["blocking_open"] if n.source_module == PurchaseNeed.SourceModule.DIRECT_SALE
            ]
            ordered_ds = [
                n for n in rollup["ordered_active"] if n.source_module == PurchaseNeed.SourceModule.DIRECT_SALE
            ]

            if sale.status == DirectSaleStatus.DELIVERED or sale.delivered_at is not None or (
                not sale.delivery_required and sale.status == DirectSaleStatus.INVOICED
            ):
                wf_stage = "DELIVERED"
                wf_label = "Delivered" if (sale.delivery_required or sale.delivered_at) else "Invoiced / Handed Over"
            elif ordered_ds or rollup["ordered_active"]:
                wf_stage = "PROCUREMENT_ORDERED"
                wf_label = "PO Ordered — Awaiting Stock"
            elif blocking_ds:
                wf_stage = "NEEDS_REFILL"
                wf_label = "Shortage — Delivery Blocked"
            elif rollup["active_needs"]:
                wf_stage = "NEEDS_REFILL"
                wf_label = "Low Stock Refill Requested"
            elif sale.delivery_required and (sale.delivery_reference or "").strip():
                wf_stage = "IN_DELIVERY"
                wf_label = "Delivery Scheduled / Dispatched"
            else:
                wf_stage = "STOCK_CLEARED_READY"
                wf_label = (
                    "Stock Cleared — Ready to Deliver"
                    if sale.delivery_required
                    else "Stock Ready — Pending Confirmation/Invoice"
                )

            ref_code = sale.sale_no or f"DS-{sale.id}"
            party_name = sale.customer_name_snapshot or getattr(sale.customer, "name", None) or "Walk-in Customer"
            party_phone = sale.customer_phone_snapshot or getattr(sale.customer, "phone", None) or ""
            all_rows.append(
                {
                    "record_key": f"DIRECT_SALE:{sale.id}",
                    "channel": "DIRECT_SALE",
                    "sub_channel": "HOME_DELIVERY" if sale.delivery_required else "COUNTER_SALE",
                    "source_id": sale.id,
                    "reference_no": ref_code,
                    "party_name": party_name,
                    "party_phone": party_phone,
                    "order_status": sale.status,
                    "fulfillment_status": "DELIVERED" if wf_stage == "DELIVERED" else ("DISPATCHED" if wf_stage == "IN_DELIVERY" else "PENDING"),
                    "delivery_status": "DELIVERED" if wf_stage == "DELIVERED" else ("BLOCKED_STOCK" if blocking_ds else ("SCHEDULED" if sale.delivery_required else "COUNTER")),
                    "delivery_reference": sale.delivery_reference or "",
                    "workflow_stage": wf_stage,
                    "workflow_stage_label": wf_label,
                    "stock_badge": stock_badge,
                    "item_types": item_types,
                    "items_count": len(items_detail),
                    "items_summary": ", ".join(f"{i['product_name']} x{i['quantity']}" for i in items_detail[:3]),
                    "items_detail": items_detail,
                    "open_needs_count": rollup["open_needs_count"],
                    "open_shortage_qty": f"{rollup['total_shortage_qty']:.3f}",
                    "primary_need_id": rollup["primary_need_id"],
                    "primary_need_no": rollup["primary_need_no"],
                    "pr_numbers": rollup["pr_numbers"],
                    "po_numbers": rollup["po_numbers"],
                    "detail_route": f"/admin/billing/direct-sale?saleId={sale.id}",
                    "created_at": sale.created_at.isoformat() if sale.created_at else None,
                    "_sort_ts": sale.created_at.timestamp() if sale.created_at else 0.0,
                }
            )

    # 3. B2B Vendor Sales
    if clean_channel in {"ALL", "B2B_SALE"}:
        b2b_qs = (
            B2BVendorSale.objects.exclude(status=B2BVendorSaleStatus.CANCELLED)
            .select_related("vendor", "branch")
            .prefetch_related("lines__product__inventory_profile")
            .order_by("-created_at", "-id")
        )
        if branch_id is not None:
            b2b_qs = b2b_qs.filter(branch_id=branch_id)
        for sale in b2b_qs[:150]:
            lines = list(sale.lines.all())
            product_qtys = [(ln.product, Decimal(str(ln.quantity or 1))) for ln in lines]
            stock_badge, item_types, items_detail = _stock_posture_for_items(product_qtys, metrics)
            linked = b2b_needs.get(int(sale.id), [])
            rollup = _resolve_need_rollup(linked)

            if sale.status == B2BVendorSaleStatus.POSTED:
                wf_stage = "DELIVERED"
                wf_label = "Posted & Stock Dispatched"
            elif rollup["ordered_active"]:
                wf_stage = "PROCUREMENT_ORDERED"
                wf_label = "PO Ordered — Awaiting Stock"
            elif rollup["active_needs"]:
                wf_stage = "NEEDS_REFILL"
                wf_label = "Needs Refill Before Posting"
            else:
                wf_stage = "STOCK_CLEARED_READY"
                wf_label = "Stock Cleared — Ready to Post"

            ref_code = sale.bill_no or f"B2B-{sale.id}"
            party_name = sale.vendor_name_snapshot or getattr(sale.vendor, "name", None) or "B2B Buyer"
            party_phone = sale.vendor_phone_snapshot or ""
            all_rows.append(
                {
                    "record_key": f"B2B_SALE:{sale.id}",
                    "channel": "B2B_SALE",
                    "sub_channel": sale.transaction_kind,
                    "source_id": sale.id,
                    "reference_no": ref_code,
                    "party_name": party_name,
                    "party_phone": party_phone,
                    "order_status": sale.status,
                    "fulfillment_status": "DELIVERED" if sale.status == B2BVendorSaleStatus.POSTED else "PENDING",
                    "delivery_status": "POSTED" if sale.status == B2BVendorSaleStatus.POSTED else ("BLOCKED_STOCK" if rollup["blocking_open"] else "READY"),
                    "delivery_reference": sale.reference_no or "",
                    "workflow_stage": wf_stage,
                    "workflow_stage_label": wf_label,
                    "stock_badge": stock_badge,
                    "item_types": item_types,
                    "items_count": len(items_detail),
                    "items_summary": ", ".join(f"{i['product_name']} x{i['quantity']}" for i in items_detail[:3]),
                    "items_detail": items_detail,
                    "open_needs_count": rollup["open_needs_count"],
                    "open_shortage_qty": f"{rollup['total_shortage_qty']:.3f}",
                    "primary_need_id": rollup["primary_need_id"],
                    "primary_need_no": rollup["primary_need_no"],
                    "pr_numbers": rollup["pr_numbers"],
                    "po_numbers": rollup["po_numbers"],
                    "detail_route": f"/admin/billing/b2b-sales?saleId={sale.id}",
                    "created_at": sale.created_at.isoformat() if sale.created_at else None,
                    "_sort_ts": sale.created_at.timestamp() if sale.created_at else 0.0,
                }
            )

    # Apply item_type & search filters before computing stage funnel counts
    scoped_rows: list[dict[str, Any]] = []
    for row in all_rows:
        if clean_item_type not in {"", "ALL"} and clean_item_type not in row["item_types"]:
            continue
        if clean_search:
            haystack = (
                f"{row['reference_no']} {row['party_name']} {row['party_phone']} "
                f"{row['items_summary']} {row['primary_need_no'] or ''}"
            ).lower()
            if clean_search not in haystack:
                continue
        scoped_rows.append(row)

    stage_counts = {
        "SOLD_OR_CONTRACTED": len(scoped_rows),
        "NEEDS_REFILL": sum(1 for r in scoped_rows if r["workflow_stage"] == "NEEDS_REFILL"),
        "PROCUREMENT_ORDERED": sum(1 for r in scoped_rows if r["workflow_stage"] == "PROCUREMENT_ORDERED"),
        "STOCK_CLEARED_READY": sum(1 for r in scoped_rows if r["workflow_stage"] == "STOCK_CLEARED_READY"),
        "IN_DELIVERY": sum(1 for r in scoped_rows if r["workflow_stage"] == "IN_DELIVERY"),
        "DELIVERED": sum(1 for r in scoped_rows if r["workflow_stage"] == "DELIVERED"),
    }

    if clean_stage not in {"", "ALL"}:
        filtered_rows = [r for r in scoped_rows if r["workflow_stage"] == clean_stage]
    else:
        filtered_rows = scoped_rows

    filtered_rows.sort(
        key=lambda r: (
            0 if r["workflow_stage"] == "NEEDS_REFILL" else (1 if r["workflow_stage"] == "PROCUREMENT_ORDERED" else 2),
            -r["_sort_ts"],
        )
    )
    capped = filtered_rows[: max(1, min(int(limit or 120), 300))]
    for r in capped:
        r.pop("_sort_ts", None)

    return {
        "stage_counts": stage_counts,
        "total_matching": len(filtered_rows),
        "items": capped,
    }


def get_dashboard_stock_refill_summary(*, branch_id: int | None = None) -> dict[str, Any]:
    """
    Compact live summary for `/admin` Dashboard: stock posture, open refill requests by
    channel & item type, sell-to-delivered funnel counts, and top urgent refill items.
    """
    posture = get_stock_refill_inventory_posture(branch_id=branch_id, limit=25)
    pipeline = get_sell_to_delivered_pipeline(branch_id=branch_id, limit=40)

    open_needs_qs = PurchaseNeed.objects.filter(status__in=ACTIVE_NEED_STATUSES).select_related(
        "product",
        "product__inventory_profile",
    )
    if branch_id is not None:
        open_needs_qs = open_needs_qs.filter(Q(branch_id=branch_id) | Q(branch__isnull=True))

    by_channel = {
        "CONTRACT": 0,
        "DIRECT_SALE": 0,
        "B2B_SALE": 0,
        "LOW_STOCK": 0,
        "OTHER": 0,
    }
    by_item_type = {
        InventoryItemType.FINISHED_GOOD: 0,
        InventoryItemType.ACCESSORY: 0,
        InventoryItemType.RAW_MATERIAL: 0,
    }
    urgent_list: list[dict[str, Any]] = []

    needs_ordered = list(open_needs_qs.order_by("-created_at", "-id")[:200])
    for need in needs_ordered:
        ch = _resolve_need_channel(need)
        by_channel[ch] = by_channel.get(ch, 0) + 1
        snap = need.demand_snapshot if isinstance(need.demand_snapshot, dict) else {}
        inv_item = getattr(need.product, "inventory_profile", None)
        itype = str(snap.get("item_type") or _resolve_item_type(need.product, inv_item)).upper()
        if itype in by_item_type:
            by_item_type[itype] += 1

    # Prioritize OPEN/IN_REVIEW HIGH/URGENT items first for the urgent dashboard list
    priority_rank = {"URGENT": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3}
    sorted_urgent = sorted(
        needs_ordered,
        key=lambda n: (
            0 if n.status in {PurchaseNeedStatus.OPEN, PurchaseNeedStatus.IN_REVIEW} else 1,
            priority_rank.get(n.priority, 4),
            -(n.id or 0),
        ),
    )
    for need in sorted_urgent[:10]:
        urgent_list.append(_serialize_need_brief(need))

    return {
        "generated_at": posture["generated_at"],
        "stock_posture": posture["summary"],
        "stock_by_item_type": posture["by_item_type"],
        "open_requests_total": len(needs_ordered),
        "open_requests_by_channel": by_channel,
        "open_requests_by_item_type": by_item_type,
        "pipeline_stage_counts": pipeline["stage_counts"],
        "urgent_requests": urgent_list,
    }
