"""
Purchase Needs List Service

Server-side filtering, pagination, and KPI aggregation for the Purchase Needs workbench.
Provides accurate counts directly from the database, not from browser-side row filtering.
"""

from __future__ import annotations

from decimal import Decimal

from django.db.models import Count, Q

from inventory.models import InventoryItem, PurchaseNeed

PRIORITY_RANK = {"URGENT": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1}


def _resolve_unit_cost_map(product_ids: list[int]) -> dict[int, Decimal]:
    """
    Look up real DB purchase/standard unit cost per product_id from InventoryItem.
    Returns only products that actually have a positive cost recorded (zero fake fallback).
    """
    if not product_ids:
        return {}
    cost_map: dict[int, Decimal] = {}
    items = (
        InventoryItem.objects.filter(product_id__in=product_ids, is_active=True)
        .values("product_id", "purchase_unit_cost", "standard_unit_cost")
    )
    for item in items:
        pid = item["product_id"]
        if pid in cost_map:
            continue
        raw = item.get("purchase_unit_cost") or item.get("standard_unit_cost")
        if raw is not None and Decimal(str(raw)) > Decimal("0"):
            cost_map[pid] = Decimal(str(raw))
    return cost_map


def build_purchase_needs_list(
    status: str | None = None,
    source_module: str | None = None,
    search: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> dict:
    """
    Build paginated purchase needs list with server-side filtering and KPI aggregation.

    Args:
        status: Filter by status (OPEN, ORDER_PLACED, DISMISSED, RESOLVED)
        source_module: Filter by source (DIRECT_SALE, WINNER_DELIVERY, SUBSCRIPTION_DEMAND, GENERAL)
        search: Search by customer name or product name
        page: Page number (1-indexed)
        page_size: Items per page (max 500)

    Returns:
        {
            "count": total_filtered_count,
            "page": current_page,
            "page_size": page_size,
            "num_pages": total_pages,
            "summary": {
                "total_open": int,
                "total_all": int,
                "by_source": {
                    "DIRECT_SALE": int,
                    "WINNER_DELIVERY": int,
                    "SUBSCRIPTION_DEMAND": int,
                    "GENERAL": int,
                }
            },
            "results": [purchase_need_row, ...]
        }
    """
    # Start with all purchase needs
    queryset = PurchaseNeed.objects.select_related("product", "customer").all()

    # Apply status filter
    if status:
        queryset = queryset.filter(status=status.upper())

    # Apply source module filter
    if source_module:
        queryset = queryset.filter(source_module=source_module.upper())

    # Apply search filter (customer name or product name)
    if search:
        queryset = queryset.filter(
            Q(customer__name__icontains=search) |
            Q(product__name__icontains=search) |
            Q(product__product_code__icontains=search) |
            Q(product_name_snapshot__icontains=search)
        )

    # Get total count BEFORE pagination
    filtered_count = queryset.count()

    # Calculate KPI summary (from ENTIRE dataset, not just this page)
    open_qs = PurchaseNeed.objects.select_related("product", "customer").filter(status="OPEN")
    open_rows = list(open_qs)
    open_product_ids = list({n.product_id for n in open_rows if n.product_id})
    cost_map = _resolve_unit_cost_map(open_product_ids)

    total_open_shortage_qty = Decimal("0")
    total_open_estimated_cost = Decimal("0")
    missing_cost_product_ids: set[int] = set()
    grouped_map: dict[int | str, dict] = {}

    for need in open_rows:
        shortage = Decimal(str(need.shortage_quantity or 0))
        required = Decimal(str(need.required_quantity or 0))
        total_open_shortage_qty += shortage
        pid = need.product_id
        pname = need.product.name if need.product else (need.product_name_snapshot or "Unnamed Product")
        pcode = need.product.product_code if need.product else ""
        key = pid if pid is not None else pname.strip().lower()

        unit_cost = cost_map.get(pid) if pid is not None else None
        if unit_cost is not None:
            line_est = shortage * unit_cost
            total_open_estimated_cost += line_est
        else:
            line_est = None
            if pid is not None:
                missing_cost_product_ids.add(pid)

        entry = grouped_map.get(key)
        if entry is None:
            entry = {
                "product_id": pid,
                "product_code": pcode,
                "product_name": pname,
                "request_count": 0,
                "total_required_qty": Decimal("0"),
                "total_shortage_qty": Decimal("0"),
                "available_quantity": Decimal(str(need.available_quantity or 0)),
                "highest_priority": need.priority or "LOW",
                "unit_cost": unit_cost,
                "estimated_cost": Decimal("0") if unit_cost is not None else None,
                "customers": [],
                "need_ids": [],
                "sources": set(),
            }
            grouped_map[key] = entry

        entry["request_count"] += 1
        entry["total_required_qty"] += required
        entry["total_shortage_qty"] += shortage
        if PRIORITY_RANK.get(need.priority or "LOW", 1) > PRIORITY_RANK.get(entry["highest_priority"], 1):
            entry["highest_priority"] = need.priority
        if unit_cost is not None and entry["estimated_cost"] is not None:
            entry["estimated_cost"] += shortage * unit_cost
        if need.customer and need.customer.name and need.customer.name not in entry["customers"] and len(entry["customers"]) < 5:
            entry["customers"].append(need.customer.name)
        entry["need_ids"].append(need.id)
        if need.source_module:
            entry["sources"].add(need.source_module)

    grouped_by_product = []
    for item in sorted(
        grouped_map.values(),
        key=lambda x: (-PRIORITY_RANK.get(x["highest_priority"], 1), -x["total_shortage_qty"], x["product_name"]),
    ):
        grouped_by_product.append({
            "product_id": item["product_id"],
            "product_code": item["product_code"],
            "product_name": item["product_name"],
            "request_count": item["request_count"],
            "total_required_qty": f"{item['total_required_qty']:.3f}",
            "total_shortage_qty": f"{item['total_shortage_qty']:.3f}",
            "available_quantity": f"{item['available_quantity']:.3f}",
            "highest_priority": item["highest_priority"],
            "unit_cost": f"{item['unit_cost']:.2f}" if item["unit_cost"] is not None else None,
            "estimated_cost": f"{item['estimated_cost']:.2f}" if item["estimated_cost"] is not None else None,
            "customers": item["customers"],
            "need_ids": item["need_ids"],
            "sources": sorted(item["sources"]),
        })

    summary = {
        "total_open": len(open_rows),
        "total_all": PurchaseNeed.objects.count(),
        "total_open_shortage_qty": f"{total_open_shortage_qty:.3f}",
        "total_open_estimated_cost": f"{total_open_estimated_cost:.2f}",
        "missing_cost_count": len(missing_cost_product_ids),
        "grouped_product_count": len(grouped_by_product),
        "by_source": {},
    }

    # Get count by source module
    source_counts = (
        PurchaseNeed.objects
        .values("source_module")
        .annotate(count=Count("id"))
    )
    for item in source_counts:
        summary["by_source"][item["source_module"]] = item["count"]

    # Apply pagination
    start_idx = (page - 1) * page_size
    end_idx = start_idx + page_size
    paginated_queryset = queryset.order_by("-created_at", "-id")[start_idx:end_idx]
    page_rows = list(paginated_queryset)
    page_cost_map = {**cost_map, **_resolve_unit_cost_map([n.product_id for n in page_rows if n.product_id and n.product_id not in cost_map])}

    # Calculate pagination info
    num_pages = (filtered_count + page_size - 1) // page_size if filtered_count > 0 else 1

    # Build result rows
    results = []
    for need in page_rows:
        uc = page_cost_map.get(need.product_id) if need.product_id else None
        shortage_dec = Decimal(str(need.shortage_quantity or 0))
        result = {
            "id": need.id,
            "need_no": need.need_no,
            "product_id": need.product_id,
            "product_name": need.product.name if need.product else need.product_name_snapshot,
            "product_code": need.product.product_code if need.product else "",
            "source_module": need.source_module,
            "required_quantity": f"{need.required_quantity:.3f}",
            "available_quantity": f"{need.available_quantity:.3f}",
            "shortage_quantity": f"{need.shortage_quantity:.3f}",
            "unit_cost": f"{uc:.2f}" if uc is not None else None,
            "estimated_cost": f"{(shortage_dec * uc):.2f}" if uc is not None else None,
            "customer_name": need.customer.name if need.customer else None,
            "priority": need.priority,
            "status": need.status,
            "created_at": need.created_at.isoformat() if need.created_at else None,
        }
        results.append(result)

    return {
        "count": filtered_count,
        "page": page,
        "page_size": page_size,
        "num_pages": num_pages,
        "summary": summary,
        "grouped_by_product": grouped_by_product,
        "results": results,
    }
