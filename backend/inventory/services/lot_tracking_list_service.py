"""
Lot Tracking Enterprise Service

InventoryLot model fields (after restructure):
  inventory_item   FK → InventoryItem → product (Product)
  stock_location   FK → StockLocation
  quantity_on_hand DecimalField (was: quantity)
  source_model     CharField  (Django model name of the source document)
  source_id        CharField  (PK of the source document)
  barcode, lot_code, status, received_date, expiry_date — unchanged
  (no more: product FK, warehouse FK, quantity, reorder_point, source, priority)
"""

from decimal import Decimal

from django.db.models import Count, DecimalField, F, Q, Sum
from django.db.models.functions import Coalesce

from inventory.models import InventoryLot


def _base_qs():
    return InventoryLot.objects.select_related(
        "inventory_item",
        "inventory_item__product",
        "stock_location",
        "vendor",
    )


def build_lot_tracking_list(
    search_query: str = "",
    status_filter: str = "",
    source_model_filter: str = "",
    source_type_filter: str = "",
    item_type_filter: str = "",
    vendor_id: int | None = None,
    page: int = 1,
    page_size: int = 50,
):
    qs = _base_qs()

    if search_query:
        qs = qs.filter(
            Q(lot_code__icontains=search_query)
            | Q(qr_code__icontains=search_query)
            | Q(inventory_item__product__name__icontains=search_query)
            | Q(inventory_item__product__product_code__icontains=search_query)
            | Q(inventory_item__sku__icontains=search_query)
            | Q(barcode__icontains=search_query)
            | Q(vendor__name__icontains=search_query)
        )

    if status_filter:
        qs = qs.filter(status=status_filter.upper())

    if source_model_filter:
        qs = qs.filter(source_model__iexact=source_model_filter)

    if source_type_filter:
        qs = qs.filter(source_type=source_type_filter.upper())

    if item_type_filter:
        qs = qs.filter(inventory_item__stock_item_type=item_type_filter.upper())

    if vendor_id:
        qs = qs.filter(vendor_id=vendor_id)

    # KPI summary (before pagination)
    summary_agg = qs.aggregate(
        total_lots=Count("id"),
        active_lots=Count("id", filter=Q(status="ACTIVE")),
        depleted_lots=Count("id", filter=Q(status__in=["CLOSED", "DEPLETED"]) | Q(quantity_on_hand=0)),
        quarantined_lots=Count("id", filter=Q(status="QUARANTINED")),
        expired_lots=Count("id", filter=Q(status="EXPIRED")),
        total_quantity=Coalesce(
            Sum("quantity_on_hand"), Decimal("0"), output_field=DecimalField()
        ),
    )
    summary = {
        "total_lots": summary_agg["total_lots"],
        "active_lots": summary_agg["active_lots"],
        "depleted_lots": summary_agg["depleted_lots"],
        "quarantined_lots": summary_agg["quarantined_lots"],
        "expired_lots": summary_agg["expired_lots"],
        "total_quantity": str(summary_agg["total_quantity"]),
        "critical_shortage_count": qs.filter(
            quantity_on_hand__lte=F("inventory_item__reorder_level_qty")
        ).count(),
    }

    total_count = summary_agg["total_lots"]
    num_pages = max(1, (total_count + page_size - 1) // page_size) if total_count else 0
    page = max(1, min(page, num_pages)) if num_pages else 1
    start = (page - 1) * page_size
    page_qs = qs.order_by("-created_at")[start : start + page_size]

    results = []
    for lot in page_qs:
        item = lot.inventory_item
        product = item.product if item else None
        results.append(
            {
                "id": lot.id,
                "lot_code": lot.lot_code,
                "product_id": product.id if product else None,
                "product_name": product.name if product else (item.inventory_code if item else ""),
                "product_code": product.product_code if product else "",
                "sku": item.sku if item else "",
                "item_type": item.stock_item_type if item else "",
                "item_type_display": item.get_stock_item_type_display() if item else "",
                "barcode": lot.barcode or "",
                "qr_code": lot.qr_code or (f"SUBIDHA-LOT:{lot.lot_code}" if lot.lot_code else ""),
                "quantity_on_hand": str(lot.quantity_on_hand or Decimal("0")),
                "quantity_received": str(lot.quantity_received or Decimal("0")),
                "unit_cost": str(lot.unit_cost or Decimal("0.00")),
                "source_type": lot.source_type or "",
                "source_type_display": lot.get_source_type_display() if lot.source_type else "",
                "vendor_id": lot.vendor_id,
                "vendor_name": lot.vendor.name if lot.vendor_id else "",
                "status": lot.status,
                "source_model": lot.source_model or "",
                "source_id": lot.source_id or "",
                "location_name": lot.stock_location.name if lot.stock_location else "",
                "location_code": lot.stock_location.code if lot.stock_location else "",
                "received_date": lot.received_date.isoformat() if lot.received_date else None,
                "expiry_date": lot.expiry_date.isoformat() if lot.expiry_date else None,
                "created_at": lot.created_at.isoformat() if lot.created_at else None,
                "updated_at": lot.updated_at.isoformat() if lot.updated_at else None,
            }
        )

    return {
        "count": total_count,
        "page": page,
        "page_size": page_size,
        "num_pages": num_pages,
        "has_next": page < num_pages,
        "has_previous": page > 1 and num_pages > 0,
        "range_start": start + 1 if results else 0,
        "range_end": start + len(results),
        "summary": summary,
        "results": results,
    }


def export_lots_csv(
    search_query: str = "",
    status_filter: str = "",
    source_model_filter: str = "",
    source_type_filter: str = "",
    item_type_filter: str = "",
    vendor_id: int | None = None,
):
    qs = _base_qs()

    if search_query:
        qs = qs.filter(
            Q(lot_code__icontains=search_query)
            | Q(qr_code__icontains=search_query)
            | Q(inventory_item__product__name__icontains=search_query)
            | Q(barcode__icontains=search_query)
            | Q(vendor__name__icontains=search_query)
        )
    if status_filter:
        qs = qs.filter(status=status_filter.upper())
    if source_model_filter:
        qs = qs.filter(source_model__iexact=source_model_filter)
    if source_type_filter:
        qs = qs.filter(source_type=source_type_filter.upper())
    if item_type_filter:
        qs = qs.filter(inventory_item__stock_item_type=item_type_filter.upper())
    if vendor_id:
        qs = qs.filter(vendor_id=vendor_id)

    rows = []
    for lot in qs.order_by("-created_at"):
        item = lot.inventory_item
        product = item.product if item else None
        rows.append(
            {
                "Lot Code": lot.lot_code,
                "Product Code": product.product_code if product else "",
                "Product Name": product.name if product else (item.inventory_code if item else ""),
                "SKU": item.sku if item else "",
                "Item Type": item.get_stock_item_type_display() if item else "",
                "Barcode": lot.barcode or "",
                "QR Code": lot.qr_code or (f"SUBIDHA-LOT:{lot.lot_code}" if lot.lot_code else ""),
                "Qty on Hand": str(lot.quantity_on_hand or ""),
                "Qty Received": str(lot.quantity_received or ""),
                "Unit Cost": str(lot.unit_cost or ""),
                "Source Type": lot.get_source_type_display() if lot.source_type else "",
                "Vendor": lot.vendor.name if lot.vendor_id else "",
                "Status": lot.status,
                "Source Model": lot.source_model or "",
                "Source ID": lot.source_id or "",
                "Location": lot.stock_location.code if lot.stock_location else "",
                "Received": lot.received_date.isoformat() if lot.received_date else "",
                "Expiry": lot.expiry_date.isoformat() if lot.expiry_date else "",
                "Created At": lot.created_at.isoformat() if lot.created_at else "",
            }
        )
    return rows


def auto_generate_lot_code(product_code: str, sequence: int = 1) -> str:
    code = product_code.strip().upper()
    seq = str(sequence).zfill(4)
    return f"LOT-{code}-{seq}"


def _serialize_verified_lot(lot: InventoryLot) -> dict:
    item = lot.inventory_item
    product = item.product if item else None
    vendor = lot.vendor
    return {
        "id": lot.id,
        "lot_code": lot.lot_code,
        "qr_code": lot.qr_code or (f"SUBIDHA-LOT:{lot.lot_code}" if lot.lot_code else ""),
        "barcode": lot.barcode or "",
        "inventory_item_id": item.id if item else None,
        "item_type": item.stock_item_type if item else "",
        "item_type_display": item.get_stock_item_type_display() if item else "",
        "sku": item.sku if item else "",
        "product_id": product.id if product else None,
        "product_name": product.name if product else (item.inventory_code if item else ""),
        "product_code": product.product_code if product else "",
        "unit_of_measure": getattr(item, "unit_of_measure", "") or "",
        "source_type": lot.source_type or "",
        "source_type_display": lot.get_source_type_display() if lot.source_type else "",
        "vendor_id": vendor.id if vendor else None,
        "vendor_name": vendor.name if vendor else "",
        "vendor_phone": getattr(vendor, "phone", "") if vendor else "",
        "source_model": lot.source_model or "",
        "source_id": lot.source_id or "",
        "unit_cost": str(lot.unit_cost or Decimal("0.00")),
        "quantity_received": str(lot.quantity_received or Decimal("0.000")),
        "quantity_on_hand": str(lot.quantity_on_hand or Decimal("0.000")),
        "status": lot.status,
        "location_name": lot.stock_location.name if lot.stock_location else "",
        "location_code": lot.stock_location.code if lot.stock_location else "",
        "received_date": lot.received_date.isoformat() if lot.received_date else None,
        "expiry_date": lot.expiry_date.isoformat() if lot.expiry_date else None,
        "notes": lot.notes or "",
    }


def verify_stock_qr_code(raw_code: str) -> dict | None:
    """
    Resolve ANY scanned QR code, lot code, barcode, SKU, or product code
    across Finished Goods, Raw Materials, and Accessories.
    Returns origin vendor/manufacturing details, full StockLedger movement trail,
    and linked customer Direct Sale / Invoice usage trace.
    """
    from billing.models import DirectSaleLine
    from inventory.models import InventoryItem, StockLedger

    code = (raw_code or "").strip()
    if not code:
        return None
    stripped = code[len("SUBIDHA-LOT:"):].strip() if code.upper().startswith("SUBIDHA-LOT:") else code

    matched_by = None
    lots: list[InventoryLot] = []
    qs = _base_qs()

    lot = qs.filter(qr_code__iexact=code).first()
    if lot is not None:
        matched_by = "LOT_QR"
        lots = [lot]
    else:
        lot = qs.filter(lot_code__iexact=stripped).first()
        if lot is not None:
            matched_by = "LOT_CODE"
            lots = [lot]
    if not lots:
        lot = qs.filter(qr_code__iexact=f"SUBIDHA-LOT:{stripped}").first()
        if lot is not None:
            matched_by = "LOT_QR"
            lots = [lot]
    if not lots:
        lot = qs.filter(barcode__iexact=stripped).first()
        if lot is not None:
            matched_by = "LOT_BARCODE"
            lots = [lot]

    if not lots:
        item = InventoryItem.objects.select_related("product").filter(
            Q(sku__iexact=stripped)
            | Q(qr_code__iexact=code)
            | Q(barcode__iexact=stripped)
            | Q(product__product_code__iexact=stripped)
        ).first()
        if item is not None:
            if (item.sku or "").strip().lower() == stripped.lower():
                matched_by = "ITEM_SKU"
            elif (item.qr_code or "").strip().lower() == code.lower():
                matched_by = "ITEM_QR"
            else:
                matched_by = "PRODUCT_CODE"
            lots = list(qs.filter(inventory_item=item).order_by("-received_date", "-id")[:100])
            if not lots:
                # Item exists with no lots yet — still return helpful item header
                return {
                    "matched_by": matched_by,
                    "query": code,
                    "lot": None,
                    "lots": [],
                    "item": {
                        "id": item.id,
                        "sku": item.sku or "",
                        "item_type": item.stock_item_type,
                        "item_type_display": item.get_stock_item_type_display(),
                        "product_id": item.product_id,
                        "product_name": item.product.name if item.product_id else "",
                        "product_code": item.product.product_code if item.product_id else "",
                        "lot_tracking_enabled": item.lot_tracking_enabled,
                        "current_stock_quantity": str(item.current_stock_quantity()),
                    },
                    "movements": [],
                    "sales_trace": [],
                }
        else:
            return None

    lot_ids = [ln.id for ln in lots]
    movements_qs = (
        StockLedger.objects.select_related("stock_location", "posted_by", "inventory_lot")
        .filter(inventory_lot_id__in=lot_ids)
        .order_by("-movement_date", "-id")[:100]
    )
    movements = [
        {
            "id": m.id,
            "lot_code": m.inventory_lot.lot_code if m.inventory_lot_id else "",
            "movement_type": m.movement_type,
            "movement_type_display": m.get_movement_type_display(),
            "movement_date": m.movement_date.isoformat() if m.movement_date else None,
            "quantity_in": str(m.quantity_in or Decimal("0.000")),
            "quantity_out": str(m.quantity_out or Decimal("0.000")),
            "reference_model": m.reference_model,
            "reference_id": m.reference_id,
            "warehouse_name": m.warehouse_name or (m.stock_location.name if m.stock_location_id else ""),
            "notes": m.notes or "",
            "posted_by_username": m.posted_by.username if m.posted_by_id else "",
        }
        for m in movements_qs
    ]

    sales_qs = (
        DirectSaleLine.objects.select_related("direct_sale", "direct_sale__customer", "inventory_lot")
        .filter(inventory_lot_id__in=lot_ids)
        .order_by("-created_at", "-id")[:50]
    )
    sales_trace = [
        {
            "id": sl.id,
            "sale_id": sl.direct_sale_id,
            "sale_no": sl.direct_sale.sale_no if sl.direct_sale_id else "",
            "sale_date": sl.direct_sale.sale_date.isoformat() if sl.direct_sale and sl.direct_sale.sale_date else None,
            "customer_name": (
                sl.direct_sale.customer.name
                if sl.direct_sale_id and sl.direct_sale.customer_id
                else (getattr(sl.direct_sale, "customer_name_snapshot", "") or "")
            ),
            "lot_code": sl.lot_code_snapshot or (sl.inventory_lot.lot_code if sl.inventory_lot_id else ""),
            "quantity": str(sl.quantity or Decimal("0.000")),
            "line_total": str(sl.line_total or Decimal("0.00")),
        }
        for sl in sales_qs
    ]

    serialized_lots = [_serialize_verified_lot(ln) for ln in lots]
    return {
        "matched_by": matched_by,
        "query": code,
        "lot": serialized_lots[0] if serialized_lots else None,
        "lots": serialized_lots,
        "movements": movements,
        "sales_trace": sales_trace,
    }
