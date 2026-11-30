"""Product Timeline & Profit/Loss Intelligence Service.

Aggregates a unified chronological sheet for any Product (FINISHED_GOOD,
RAW_MATERIAL, ACCESSORY, SERVICE, ADD_ON) regardless of how selling price,
base price, or cost are configured:
- Pricing & cost posture across Product, PIM, InventoryItem, and ServiceCatalogItem
- Vendor sourcing & purchase price timeline (VendorProduct, VendorQuote, PO, GRN,
  PurchaseBill, VendorBill, OpeningStockEntry) with price up/down variance
- Manufacturing recipes & production jobs (BOMs, ProductionJob costs, or for
  raw materials/services: where they were consumed)
- Sales & contract timeline (DirectSaleLine, BillingInvoiceLine, BillingCreditNote,
  Subscription / ContractItem) with margin & profit/loss calculation
- Stock movements, audit trail, price-trend series, and unified timeline rows
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from django.db.models import Q
from django.utils import timezone

from accounting.models import VendorProduct, VendorQuote
from audit.models import AuditLog
from billing.models import (
    BillingCreditNoteLine,
    BillingDocumentStatus,
    BillingInvoiceLine,
    DirectSaleLine,
    DirectSaleStatus,
)
from contracts.models import ContractItem, Subscription
from inventory.models import (
    GoodsReceiptLine,
    GoodsReceiptStatus,
    InventoryItem,
    OpeningStockEntry,
    OpeningStockEntryStatus,
    PurchaseBillLine,
    PurchaseBillStatus,
    PurchaseOrderLine,
    PurchaseOrderStatus,
    SOFT_HOLD_MOVEMENT_TYPES,
    ServiceCatalogItem,
    StockAdjustmentLine,
    StockAdjustmentStatus,
    StockLedger,
    VendorBillLine,
    VendorBillStatus,
)
from manufacturing.models import (
    ManufacturingBom,
    ManufacturingBomLine,
    ManufacturingBomServiceLine,
    ProductionJob,
    ProductionLaborLine,
    ProductionMaterialIssueLine,
)
from products_core.models import Product
from products_pim.models import PimProduct

ZERO = Decimal("0.00")
QTY_ZERO = Decimal("0.000")


def _dec(val: Any, default: Decimal = ZERO) -> Decimal:
    if val is None or val == "":
        return default
    try:
        return Decimal(str(val))
    except Exception:
        return default


def _money_str(val: Any) -> str:
    return f"{_dec(val).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)}"


def _qty_str(val: Any) -> str:
    q = _dec(val, QTY_ZERO).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
    normalized = q.normalize()
    s = f"{normalized:f}"
    return s if "." not in s else s.rstrip("0").rstrip(".") or "0"


def _opt_money_str(val: Any) -> str | None:
    if val is None or val == "":
        return None
    return _money_str(val)


def _date_iso(val: date | datetime | None) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return timezone.localtime(val).date().isoformat()
    return val.isoformat()


def _ts_iso(val: date | datetime | None) -> str:
    if val is None:
        return ""
    if isinstance(val, datetime):
        return val.isoformat()
    return f"{val.isoformat()}T00:00:00"


def _compute_price_delta(
    current: Decimal | None,
    previous: Decimal | None,
) -> tuple[str | None, str | None, str]:
    """Return (delta_amount, delta_percent, direction) comparing current vs previous."""
    if current is None:
        return None, None, "NONE"
    if previous is None:
        return None, None, "INITIAL"
    diff = (current - previous).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if diff > ZERO:
        direction = "UP"
    elif diff < ZERO:
        direction = "DOWN"
    else:
        direction = "FLAT"
    if previous > ZERO:
        pct = ((diff / previous) * Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        pct_str = f"{pct}"
    else:
        pct_str = None
    return f"{diff}", pct_str, direction


def _annotate_chronological_deltas(
    rows: list[dict[str, Any]],
    *,
    price_key: str,
    date_key: str = "date",
    id_key: str = "id",
) -> list[dict[str, Any]]:
    """Annotate price_delta / price_delta_percent / price_direction oldest-to-newest."""
    ordered = sorted(
        rows,
        key=lambda r: (r.get(date_key) or "", str(r.get("timestamp") or ""), str(r.get(id_key) or "")),
    )
    prev_price: Decimal | None = None
    for row in ordered:
        raw_price = row.get(price_key)
        curr_price = _dec(raw_price) if raw_price is not None else None
        delta_amt, delta_pct, direction = _compute_price_delta(curr_price, prev_price)
        row["previous_unit_price"] = _opt_money_str(prev_price)
        row["price_delta"] = delta_amt
        row["price_delta_percent"] = delta_pct
        row["price_direction"] = direction
        if curr_price is not None:
            prev_price = curr_price
    return list(reversed(ordered))


def _resolve_related_profiles(
    product: Product,
) -> tuple[InventoryItem | None, PimProduct | None, ServiceCatalogItem | None]:
    inventory_item = getattr(product, "inventory_profile", None)
    if inventory_item is None:
        inventory_item = InventoryItem.objects.filter(product=product).first()

    pim_product = (
        PimProduct.objects.filter(Q(source_product=product) | Q(code=product.product_code))
        .order_by("id")
        .first()
    )

    service_item = None
    if product.product_code:
        service_item = ServiceCatalogItem.objects.filter(code=product.product_code.upper()).first()
    if service_item is None and product.item_type == "SERVICE":
        service_item = ServiceCatalogItem.objects.filter(name__iexact=product.name).first()

    return inventory_item, pim_product, service_item


def _build_pricing_posture(
    product: Product,
    inventory_item: InventoryItem | None,
    pim_product: PimProduct | None,
    service_item: ServiceCatalogItem | None,
) -> dict[str, Any]:
    base_price = _dec(product.base_price)
    pim_base_price = _dec(pim_product.base_price) if pim_product and pim_product.base_price is not None else None
    pim_cost_price = _dec(pim_product.cost_price) if pim_product and pim_product.cost_price is not None else None
    service_price = _dec(service_item.standard_price) if service_item else None

    std_cost = (
        _dec(inventory_item.standard_unit_cost)
        if inventory_item and inventory_item.standard_unit_cost is not None
        else None
    )
    purchase_cost = (
        _dec(inventory_item.purchase_unit_cost)
        if inventory_item and inventory_item.purchase_unit_cost is not None
        else None
    )

    mfg_unit_cost: Decimal | None = None
    mfg_total_batch_cost = ZERO
    mfg_output_qty = Decimal("1.000")
    if inventory_item and inventory_item.manufacturing_cost_enabled:
        mfg_total_batch_cost = (
            _dec(inventory_item.manufacturing_raw_material_cost)
            + _dec(inventory_item.manufacturing_labour_cost)
            + _dec(inventory_item.manufacturing_overhead_cost)
        )
        mfg_output_qty = _dec(inventory_item.manufacturing_finished_goods_output_qty, Decimal("1.000"))
        if mfg_output_qty > QTY_ZERO:
            mfg_unit_cost = (mfg_total_batch_cost / mfg_output_qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    effective_selling_price = (
        base_price
        if base_price > ZERO
        else (pim_base_price if pim_base_price and pim_base_price > ZERO else (service_price or ZERO))
    )

    configured_cost_candidates = [
        ("Purchase Unit Cost", purchase_cost),
        ("Standard Unit Cost", std_cost),
        ("PIM Cost Price", pim_cost_price),
        ("Manufacturing Unit Cost", mfg_unit_cost),
    ]
    configured_unit_cost: Decimal | None = None
    configured_cost_source = "Not Configured"
    for label, candidate in configured_cost_candidates:
        if candidate is not None and candidate > ZERO:
            configured_unit_cost = candidate
            configured_cost_source = label
            break

    current_stock_qty = inventory_item.current_stock_quantity() if inventory_item else QTY_ZERO
    rent_yield = _dec(product.rent_monthly_yield_percent)
    lease_yield = _dec(product.lease_monthly_yield_percent)

    return {
        "product_id": product.id,
        "product_code": product.product_code,
        "name": product.name,
        "item_type": product.item_type,
        "stock_type": product.stock_type,
        "sku": product.sku,
        "brand": product.brand,
        "category": product.category,
        "subcategory": product.subcategory,
        "unit_of_measure": product.unit_of_measure,
        "hsn_sac_code": product.hsn_sac_code,
        "gst_rate": _money_str(product.gst_rate or ZERO),
        "is_active": bool(product.is_active),
        "is_published": bool(pim_product.is_published) if pim_product else False,
        "capabilities": {
            "emi": bool(product.is_emi_enabled),
            "direct_sale": bool(product.is_direct_sale_enabled),
            "rent": bool(product.is_rent_enabled),
            "lease": bool(product.is_lease_enabled),
        },
        "base_price": _money_str(base_price),
        "pim_id": pim_product.id if pim_product else None,
        "pim_base_price": _opt_money_str(pim_base_price),
        "pim_cost_price": _opt_money_str(pim_cost_price),
        "pim_is_published": bool(pim_product.is_published) if pim_product else False,
        "inventory_item_id": inventory_item.id if inventory_item else None,
        "stock_tracking_status": inventory_item.stock_tracking_status if inventory_item else "NOT_PREPARED",
        "valuation_method": inventory_item.valuation_method if inventory_item else None,
        "current_stock_qty": _qty_str(current_stock_qty),
        "reorder_level_qty": _qty_str(inventory_item.reorder_level_qty) if inventory_item else "0",
        "standard_unit_cost": _opt_money_str(std_cost),
        "purchase_unit_cost": _opt_money_str(purchase_cost),
        "manufacturing_cost_enabled": bool(inventory_item.manufacturing_cost_enabled) if inventory_item else False,
        "manufacturing_raw_material_cost": _money_str(inventory_item.manufacturing_raw_material_cost) if inventory_item else "0.00",
        "manufacturing_labour_cost": _money_str(inventory_item.manufacturing_labour_cost) if inventory_item else "0.00",
        "manufacturing_overhead_cost": _money_str(inventory_item.manufacturing_overhead_cost) if inventory_item else "0.00",
        "manufacturing_output_qty": _qty_str(mfg_output_qty) if inventory_item else "1",
        "manufacturing_unit_cost": _opt_money_str(mfg_unit_cost),
        "service_catalog_code": service_item.code if service_item else None,
        "service_standard_price": _opt_money_str(service_price),
        "effective_selling_price": _money_str(effective_selling_price),
        "configured_unit_cost": _opt_money_str(configured_unit_cost),
        "configured_cost_source": configured_cost_source,
        "rent_monthly_yield_percent": _money_str(rent_yield),
        "lease_monthly_yield_percent": _money_str(lease_yield),
        "estimated_monthly_rent": _money_str((effective_selling_price * rent_yield) / Decimal("100")),
        "estimated_monthly_lease": _money_str((effective_selling_price * lease_yield) / Decimal("100")),
        "created_at": _date_iso(product.created_at),
        "updated_at": _date_iso(getattr(product, "updated_at", None) or product.created_at),
    }


def _collect_vendor_sourcing(
    product: Product,
    inventory_item: InventoryItem | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (vendor_catalog_links, vendor_quotes, purchase_events, open_po_opening_events)."""
    vendor_catalog: list[dict[str, Any]] = []
    for vp in VendorProduct.objects.filter(internal_product=product).select_related("vendor").order_by("vendor__name"):
        vendor_catalog.append(
            {
                "id": f"vp-{vp.id}",
                "vendor_id": vp.vendor_id,
                "vendor_code": getattr(vp.vendor, "vendor_code", "") or f"VND-{vp.vendor_id}",
                "vendor_name": vp.vendor.name,
                "vendor_sku": vp.vendor_sku,
                "base_quote_price": _money_str(vp.base_quote_price),
                "min_order_qty": _qty_str(vp.min_order_qty),
                "lead_time_days": vp.lead_time_days,
                "warranty_months": vp.warranty_months,
                "active": bool(vp.active),
                "updated_at": _date_iso(vp.updated_at),
            }
        )

    vendor_quotes: list[dict[str, Any]] = []
    for vq in (
        VendorQuote.objects.filter(quote_request__product=product)
        .select_related("vendor", "quote_request")
        .order_by("-created_at", "-id")
    ):
        q_date = _date_iso(vq.submitted_at or vq.created_at)
        vendor_quotes.append(
            {
                "id": f"vq-{vq.id}",
                "date": q_date,
                "timestamp": _ts_iso(vq.submitted_at or vq.created_at),
                "request_no": vq.quote_request.request_no,
                "vendor_id": vq.vendor_id,
                "vendor_name": vq.vendor.name,
                "quoted_price": _money_str(vq.quoted_price),
                "available_quantity": _qty_str(vq.available_quantity),
                "delivery_charge": _money_str(vq.delivery_charge),
                "lead_time_days": vq.lead_time_days,
                "status": vq.status,
            }
        )

    purchase_events: list[dict[str, Any]] = []
    po_and_opening: list[dict[str, Any]] = []

    if inventory_item is not None:
        # 1. PurchaseBillLine
        pb_lines = (
            PurchaseBillLine.objects.filter(inventory_item=inventory_item)
            .exclude(purchase_bill__status=PurchaseBillStatus.CANCELLED)
            .select_related("purchase_bill__vendor", "purchase_bill__branch")
            .order_by("purchase_bill__bill_date", "id")
        )
        for line in pb_lines:
            bill = line.purchase_bill
            qty = _dec(line.quantity, QTY_ZERO)
            unit_cost = _dec(line.unit_cost)
            purchase_events.append(
                {
                    "id": f"pb-{line.id}",
                    "source_type": "PURCHASE_BILL",
                    "source_model": "PurchaseBillLine",
                    "source_id": line.id,
                    "doc_id": bill.id,
                    "date": _date_iso(bill.bill_date),
                    "timestamp": _ts_iso(bill.bill_date),
                    "ref_no": bill.bill_no,
                    "status": bill.status,
                    "vendor_id": bill.vendor_id,
                    "vendor_name": bill.vendor.name if bill.vendor else "Unknown Vendor",
                    "vendor_code": getattr(bill.vendor, "vendor_code", "") if bill.vendor else "",
                    "branch_name": bill.branch.name if bill.branch else "",
                    "quantity": _qty_str(qty),
                    "unit_price": _money_str(unit_cost),
                    "taxable_value": _money_str(line.taxable_value),
                    "tax_amount": _money_str(line.tax_amount),
                    "line_total": _money_str(line.line_total),
                    "notes": bill.notes or line.description,
                }
            )

        # 2. Legacy/PO-linked VendorBillLine
        vb_lines = (
            VendorBillLine.objects.filter(inventory_item=inventory_item)
            .exclude(vendor_bill__status=VendorBillStatus.CANCELLED)
            .select_related("vendor_bill__vendor")
            .order_by("vendor_bill__bill_date", "id")
        )
        for line in vb_lines:
            bill = line.vendor_bill
            qty = _dec(line.quantity, QTY_ZERO)
            unit_cost = _dec(line.unit_cost)
            purchase_events.append(
                {
                    "id": f"vb-{line.id}",
                    "source_type": "VENDOR_BILL",
                    "source_model": "VendorBillLine",
                    "source_id": line.id,
                    "doc_id": bill.id,
                    "date": _date_iso(bill.bill_date),
                    "timestamp": _ts_iso(bill.bill_date),
                    "ref_no": bill.bill_no,
                    "status": bill.status,
                    "vendor_id": bill.vendor_id,
                    "vendor_name": bill.vendor.name if bill.vendor else "Unknown Vendor",
                    "vendor_code": getattr(bill.vendor, "vendor_code", "") if bill.vendor else "",
                    "branch_name": "",
                    "quantity": _qty_str(qty),
                    "unit_price": _money_str(unit_cost),
                    "taxable_value": _money_str(line.taxable_value),
                    "tax_amount": _money_str(line.tax_amount),
                    "line_total": _money_str(line.line_total),
                    "notes": bill.notes or line.description,
                }
            )

        # 3. GoodsReceiptLine (if not cancelled, shows when stock arrived from vendor PO even before bill)
        gr_lines = (
            GoodsReceiptLine.objects.filter(inventory_item=inventory_item)
            .exclude(goods_receipt__status=GoodsReceiptStatus.CANCELLED)
            .select_related("goods_receipt__purchase_order__vendor", "goods_receipt__branch")
            .order_by("goods_receipt__receipt_date", "id")
        )
        for line in gr_lines:
            gr = line.goods_receipt
            po = gr.purchase_order
            vendor = po.vendor if po else None
            qty = _dec(line.quantity_received, QTY_ZERO)
            unit_cost = _dec(line.unit_cost)
            total = (qty * unit_cost).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            purchase_events.append(
                {
                    "id": f"gr-{line.id}",
                    "source_type": "GOODS_RECEIPT",
                    "source_model": "GoodsReceiptLine",
                    "source_id": line.id,
                    "doc_id": gr.id,
                    "date": _date_iso(gr.receipt_date),
                    "timestamp": _ts_iso(gr.receipt_date),
                    "ref_no": f"{gr.receipt_no} (PO {po.po_no})" if po else gr.receipt_no,
                    "status": gr.status,
                    "vendor_id": vendor.id if vendor else None,
                    "vendor_name": vendor.name if vendor else "Unknown Vendor",
                    "vendor_code": getattr(vendor, "vendor_code", "") if vendor else "",
                    "branch_name": gr.branch.name if gr.branch else "",
                    "quantity": _qty_str(qty),
                    "unit_price": _money_str(unit_cost),
                    "taxable_value": _money_str(total),
                    "tax_amount": "0.00",
                    "line_total": _money_str(total),
                    "notes": line.notes or gr.notes,
                }
            )

        # 4. Purchase Orders (pipeline / reference view so unbilled orders are still traceable)
        po_lines = (
            PurchaseOrderLine.objects.filter(inventory_item=inventory_item)
            .exclude(purchase_order__status=PurchaseOrderStatus.CANCELLED)
            .select_related("purchase_order__vendor")
            .order_by("-purchase_order__po_date", "-id")
        )
        for line in po_lines:
            po = line.purchase_order
            vendor = po.vendor
            qty = _dec(line.quantity, QTY_ZERO)
            unit_cost = _dec(line.unit_cost)
            tax_amt = _dec(line.tax_amount)
            total = (qty * unit_cost + tax_amt).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            po_and_opening.append(
                {
                    "id": f"po-{line.id}",
                    "kind": "PURCHASE_ORDER",
                    "date": _date_iso(po.po_date),
                    "timestamp": _ts_iso(po.po_date),
                    "ref_no": po.po_no,
                    "status": po.status,
                    "vendor_id": vendor.id if vendor else None,
                    "vendor_name": vendor.name if vendor else "Unknown Vendor",
                    "quantity": _qty_str(qty),
                    "unit_price": _money_str(unit_cost),
                    "tax_amount": _money_str(tax_amt),
                    "line_total": _money_str(total),
                    "notes": po.notes or line.description,
                }
            )

        # 5. Posted OpeningStockEntry
        opening_entries = (
            OpeningStockEntry.objects.filter(
                inventory_item=inventory_item,
                status=OpeningStockEntryStatus.POSTED,
            )
            .select_related("stock_location")
            .order_by("effective_date", "id")
        )
        for oe in opening_entries:
            qty = _dec(oe.quantity, QTY_ZERO)
            unit_cost = _dec(oe.unit_cost_snapshot) if oe.unit_cost_snapshot is not None else None
            val_amt = (
                _dec(oe.valuation_amount_snapshot)
                if oe.valuation_amount_snapshot is not None
                else ((qty * unit_cost).quantize(Decimal("0.01")) if unit_cost is not None else ZERO)
            )
            po_and_opening.append(
                {
                    "id": f"open-{oe.id}",
                    "kind": "OPENING_STOCK",
                    "date": _date_iso(oe.effective_date),
                    "timestamp": _ts_iso(oe.effective_date),
                    "ref_no": f"OPENING-{oe.id}",
                    "status": oe.status,
                    "vendor_id": None,
                    "vendor_name": oe.stock_location.name if oe.stock_location else "Opening Stock",
                    "quantity": _qty_str(qty),
                    "unit_price": _opt_money_str(unit_cost),
                    "tax_amount": "0.00",
                    "line_total": _money_str(val_amt),
                    "notes": oe.note or "Posted opening stock entry",
                }
            )

    purchase_events = _annotate_chronological_deltas(purchase_events, price_key="unit_price")
    return vendor_catalog, vendor_quotes, purchase_events, po_and_opening


def _build_vendor_summary(
    vendor_catalog: list[dict[str, Any]],
    vendor_quotes: list[dict[str, Any]],
    purchase_events: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    by_vendor: dict[str, dict[str, Any]] = {}

    def _slot(vendor_id: int | None, vendor_name: str, vendor_code: str = "") -> dict[str, Any]:
        key = str(vendor_id) if vendor_id is not None else vendor_name
        if key not in by_vendor:
            by_vendor[key] = {
                "vendor_id": vendor_id,
                "vendor_name": vendor_name,
                "vendor_code": vendor_code,
                "vendor_sku": "",
                "base_quote_price": None,
                "latest_rfq_price": None,
                "lead_time_days": None,
                "min_order_qty": None,
                "purchase_count": 0,
                "total_qty_bought": QTY_ZERO,
                "total_spend": ZERO,
                "unit_prices": [],
                "latest_buy_date": None,
                "latest_buy_unit_price": None,
                "is_catalog_linked": False,
            }
        return by_vendor[key]

    for vc in vendor_catalog:
        s = _slot(vc["vendor_id"], vc["vendor_name"], vc.get("vendor_code", ""))
        s["vendor_sku"] = vc.get("vendor_sku", "")
        s["base_quote_price"] = vc.get("base_quote_price")
        s["lead_time_days"] = vc.get("lead_time_days")
        s["min_order_qty"] = vc.get("min_order_qty")
        s["is_catalog_linked"] = True

    for vq in vendor_quotes:
        s = _slot(vq["vendor_id"], vq["vendor_name"])
        if s["latest_rfq_price"] is None:
            s["latest_rfq_price"] = vq.get("quoted_price")

    # Avoid double counting GRN when PurchaseBill/VendorBill already exists? Keep bill rows authoritative for spend,
    # or include GRN only if no bills exist for that vendor — even better: track bill events first for spend and qty,
    # while showing GRN receipts count cleanly.
    bill_events = [p for p in purchase_events if p["source_type"] in {"PURCHASE_BILL", "VENDOR_BILL"}]
    events_for_rollup = bill_events if bill_events else purchase_events

    for p in events_for_rollup:
        s = _slot(p.get("vendor_id"), p.get("vendor_name") or "Unknown Vendor", p.get("vendor_code", ""))
        s["purchase_count"] += 1
        s["total_qty_bought"] += _dec(p.get("quantity"), QTY_ZERO)
        s["total_spend"] += _dec(p.get("line_total"), ZERO)
        up = _dec(p.get("unit_price"))
        s["unit_prices"].append(up)
        p_date = p.get("date")
        if p_date and (s["latest_buy_date"] is None or p_date >= s["latest_buy_date"]):
            s["latest_buy_date"] = p_date
            s["latest_buy_unit_price"] = _money_str(up)

    summary_rows: list[dict[str, Any]] = []
    for s in by_vendor.values():
        prices = s.pop("unit_prices")
        qty_total = s.pop("total_qty_bought")
        spend_total = s.pop("total_spend")
        avg_price = (
            (sum(prices, ZERO) / Decimal(len(prices))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if prices
            else None
        )
        summary_rows.append(
            {
                **s,
                "total_qty_bought": _qty_str(qty_total),
                "total_spend": _money_str(spend_total),
                "min_buy_unit_price": _money_str(min(prices)) if prices else None,
                "max_buy_unit_price": _money_str(max(prices)) if prices else None,
                "avg_buy_unit_price": _opt_money_str(avg_price),
            }
        )

    summary_rows.sort(
        key=lambda r: (
            -(_dec(r["total_spend"])),
            r["vendor_name"],
        )
    )
    return summary_rows


def _collect_manufacturing(
    inventory_item: InventoryItem | None,
    service_item: ServiceCatalogItem | None,
) -> dict[str, Any]:
    boms_data: list[dict[str, Any]] = []
    jobs_data: list[dict[str, Any]] = []
    used_in_boms: list[dict[str, Any]] = []
    consumed_in_jobs: list[dict[str, Any]] = []

    if inventory_item is not None:
        boms = (
            ManufacturingBom.objects.filter(finished_good_inventory_item=inventory_item)
            .prefetch_related(
                "lines__inventory_item__product",
                "service_lines__service",
                "service_lines__default_employee",
            )
            .order_by("-is_default", "-revision_no", "-id")
        )
        for bom in boms:
            materials: list[dict[str, Any]] = []
            est_material_cost = ZERO
            for line in bom.lines.all():
                comp = line.inventory_item
                comp_product = comp.product
                comp_unit_cost = (
                    _dec(comp.purchase_unit_cost)
                    if comp.purchase_unit_cost is not None
                    else (_dec(comp.standard_unit_cost) if comp.standard_unit_cost is not None else ZERO)
                )
                qty_per = _dec(line.quantity_per_unit, QTY_ZERO)
                wastage = _dec(line.wastage_percent)
                effective_qty = qty_per * (Decimal("1") + wastage / Decimal("100"))
                est_line_cost = (effective_qty * comp_unit_cost).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                est_material_cost += est_line_cost
                materials.append(
                    {
                        "id": line.id,
                        "product_id": comp_product.id,
                        "product_code": comp_product.product_code,
                        "product_name": comp_product.name,
                        "item_type": comp_product.item_type,
                        "unit_of_measure": comp_product.unit_of_measure,
                        "quantity_per_unit": _qty_str(qty_per),
                        "wastage_percent": _money_str(wastage),
                        "est_unit_cost": _money_str(comp_unit_cost),
                        "est_line_cost": _money_str(est_line_cost),
                        "notes": line.notes,
                    }
                )

            services: list[dict[str, Any]] = []
            est_service_cost = ZERO
            for sline in bom.service_lines.all():
                svc = sline.service
                svc_rate = _dec(svc.standard_price)
                svc_qty = _dec(sline.quantity, QTY_ZERO)
                svc_cost = (svc_qty * svc_rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                est_service_cost += svc_cost
                services.append(
                    {
                        "id": sline.id,
                        "service_code": svc.code,
                        "service_name": svc.name,
                        "quantity": _qty_str(svc_qty),
                        "standard_rate": _money_str(svc_rate),
                        "est_cost": _money_str(svc_cost),
                        "notes": sline.notes,
                    }
                )

            boms_data.append(
                {
                    "id": bom.id,
                    "bom_no": bom.bom_no,
                    "revision_no": bom.revision_no,
                    "status": bom.status,
                    "is_default": bool(bom.is_default),
                    "effective_from": _date_iso(bom.effective_from),
                    "effective_to": _date_iso(bom.effective_to),
                    "est_material_cost_per_unit": _money_str(est_material_cost),
                    "est_service_cost_per_unit": _money_str(est_service_cost),
                    "est_total_bom_cost_per_unit": _money_str(est_material_cost + est_service_cost),
                    "materials": materials,
                    "services": services,
                    "notes": bom.notes,
                }
            )

        jobs = (
            ProductionJob.objects.filter(finished_good_inventory_item=inventory_item)
            .select_related("bom")
            .prefetch_related("material_issue_lines__inventory_item__product", "labor_lines")
            .order_by("job_date", "id")
        )
        for job in jobs:
            unit_cost = job.finished_goods_unit_cost
            materials_used = [
                {
                    "id": m.id,
                    "product_id": m.inventory_item.product_id,
                    "product_code": m.inventory_item.product.product_code,
                    "product_name": m.inventory_item.product.name,
                    "entry_kind": m.entry_kind,
                    "quantity": _qty_str(m.quantity),
                    "unit_cost": _opt_money_str(m.unit_cost_snapshot),
                    "line_total_cost": _money_str(m.line_total_cost),
                    "is_posted": bool(m.is_posted),
                }
                for m in job.material_issue_lines.all()
            ]
            labor_items = [
                {
                    "id": l.id,
                    "activity_name": l.activity_name,
                    "hours_worked": _qty_str(l.hours_worked) if l.hours_worked is not None else None,
                    "piece_count": l.piece_count,
                    "wage_amount": _money_str(l.wage_amount),
                }
                for l in job.labor_lines.all()
            ]
            jobs_data.append(
                {
                    "id": f"job-{job.id}",
                    "job_id": job.id,
                    "job_no": job.job_no,
                    "date": _date_iso(job.job_date),
                    "timestamp": _ts_iso(job.job_date),
                    "job_type": job.job_type,
                    "status": job.status,
                    "bom_no": job.bom.bom_no if job.bom else None,
                    "planned_output_qty": _qty_str(job.planned_output_qty),
                    "completed_output_qty": _qty_str(job.completed_output_qty),
                    "total_issued_cost": _money_str(job.total_issued_cost),
                    "total_scrap_cost": _money_str(job.total_scrap_cost),
                    "labor_cost": _money_str(job.labor_cost),
                    "overhead_cost": _money_str(job.overhead_cost),
                    "total_production_cost": _money_str(job.total_production_cost),
                    "unit_cost": _opt_money_str(unit_cost),
                    "materials_used": materials_used,
                    "labor_items": labor_items,
                    "notes": job.notes,
                }
            )
        jobs_data = _annotate_chronological_deltas(jobs_data, price_key="unit_cost")

        # Where this item (raw material / accessory) is used in Finished Good BOMs
        for bom_line in (
            ManufacturingBomLine.objects.filter(inventory_item=inventory_item)
            .select_related("bom__finished_good_inventory_item__product")
            .order_by("bom__finished_good_inventory_item__product__name", "-bom__revision_no")
        ):
            fg_prod = bom_line.bom.finished_good_inventory_item.product
            used_in_boms.append(
                {
                    "id": f"bomline-{bom_line.id}",
                    "bom_no": bom_line.bom.bom_no,
                    "bom_status": bom_line.bom.status,
                    "revision_no": bom_line.bom.revision_no,
                    "finished_good_product_id": fg_prod.id,
                    "finished_good_code": fg_prod.product_code,
                    "finished_good_name": fg_prod.name,
                    "quantity_per_unit": _qty_str(bom_line.quantity_per_unit),
                    "wastage_percent": _money_str(bom_line.wastage_percent),
                    "notes": bom_line.notes,
                }
            )

        # Production jobs where this item was consumed
        for issue_line in (
            ProductionMaterialIssueLine.objects.filter(inventory_item=inventory_item)
            .select_related("production_job__finished_good_inventory_item__product")
            .order_by("-production_job__job_date", "-id")
        ):
            job = issue_line.production_job
            fg_prod = job.finished_good_inventory_item.product
            consumed_in_jobs.append(
                {
                    "id": f"issue-{issue_line.id}",
                    "date": _date_iso(job.job_date),
                    "timestamp": _ts_iso(job.job_date),
                    "job_id": job.id,
                    "job_no": job.job_no,
                    "job_status": job.status,
                    "entry_kind": issue_line.entry_kind,
                    "finished_good_product_id": fg_prod.id,
                    "finished_good_code": fg_prod.product_code,
                    "finished_good_name": fg_prod.name,
                    "quantity": _qty_str(issue_line.quantity),
                    "unit_cost": _opt_money_str(issue_line.unit_cost_snapshot),
                    "line_total_cost": _money_str(issue_line.line_total_cost),
                    "is_posted": bool(issue_line.is_posted),
                }
            )

    if service_item is not None:
        for svc_bom in (
            ManufacturingBomServiceLine.objects.filter(service=service_item)
            .select_related("bom__finished_good_inventory_item__product")
            .order_by("bom__finished_good_inventory_item__product__name")
        ):
            fg_prod = svc_bom.bom.finished_good_inventory_item.product
            used_in_boms.append(
                {
                    "id": f"svcbom-{svc_bom.id}",
                    "bom_no": svc_bom.bom.bom_no,
                    "bom_status": svc_bom.bom.status,
                    "revision_no": svc_bom.bom.revision_no,
                    "finished_good_product_id": fg_prod.id,
                    "finished_good_code": fg_prod.product_code,
                    "finished_good_name": fg_prod.name,
                    "quantity_per_unit": _qty_str(svc_bom.quantity),
                    "wastage_percent": "0.00",
                    "notes": svc_bom.notes,
                }
            )

        for labor_line in (
            ProductionLaborLine.objects.filter(service=service_item)
            .select_related("production_job__finished_good_inventory_item__product")
            .order_by("-production_job__job_date", "-id")
        ):
            job = labor_line.production_job
            fg_prod = job.finished_good_inventory_item.product
            consumed_in_jobs.append(
                {
                    "id": f"labor-{labor_line.id}",
                    "date": _date_iso(job.job_date),
                    "timestamp": _ts_iso(job.job_date),
                    "job_id": job.id,
                    "job_no": job.job_no,
                    "job_status": job.status,
                    "entry_kind": "SERVICE_LABOR",
                    "finished_good_product_id": fg_prod.id,
                    "finished_good_code": fg_prod.product_code,
                    "finished_good_name": fg_prod.name,
                    "quantity": _qty_str(labor_line.hours_worked or labor_line.piece_count or 1),
                    "unit_cost": None,
                    "line_total_cost": _money_str(labor_line.wage_amount),
                    "is_posted": bool(labor_line.is_posted),
                }
            )

    return {
        "boms": boms_data,
        "production_jobs": jobs_data,
        "used_in_boms": used_in_boms,
        "consumed_in_jobs": consumed_in_jobs,
    }


def _lookup_cost_at_date(
    cost_points: list[tuple[str, Decimal]],
    target_date: str | None,
    fallback_cost: Decimal | None,
) -> Decimal | None:
    """Find latest known buy/manufacturing unit cost on or before target_date."""
    if not cost_points:
        return fallback_cost
    if target_date:
        earlier = [c for d, c in cost_points if d <= target_date]
        if earlier:
            return earlier[-1]
    return fallback_cost or cost_points[0][1]


def _collect_sales_and_contracts(
    product: Product,
    inventory_item: InventoryItem | None,
    cost_points: list[tuple[str, Decimal]],
    fallback_unit_cost: Decimal | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (sales_rows, credit_note_rows, contract_rows)."""
    sales_rows: list[dict[str, Any]] = []

    cancelled_sale_statuses = {
        DirectSaleStatus.CANCELLED,
        DirectSaleStatus.CANCELLED_PRE_INVOICE,
        DirectSaleStatus.CANCELLED_AFTER_DELIVERY,
        DirectSaleStatus.REVERSED_POST_INVOICE,
    }
    ds_filter = Q(product=product)
    if inventory_item is not None:
        ds_filter |= Q(inventory_item=inventory_item)

    ds_lines = (
        DirectSaleLine.objects.filter(ds_filter)
        .exclude(direct_sale__status__in=cancelled_sale_statuses)
        .select_related("direct_sale__customer")
        .order_by("direct_sale__sale_date", "id")
    )
    for line in ds_lines:
        sale = line.direct_sale
        sale_date = _date_iso(sale.sale_date)
        qty = _dec(line.quantity, QTY_ZERO)
        taxable = _dec(line.taxable_value)
        tax_amt = _dec(line.cgst_amount) + _dec(line.sgst_amount) + _dec(line.igst_amount)
        line_total = _dec(line.line_total)
        net_unit_price = (taxable / qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if qty > QTY_ZERO else _dec(line.unit_price)
        unit_cost_est = _lookup_cost_at_date(cost_points, sale_date, fallback_unit_cost)
        est_cogs = (qty * unit_cost_est).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if unit_cost_est is not None else None
        est_profit = (taxable - est_cogs).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if est_cogs is not None else None
        margin_pct = (
            ((est_profit / taxable) * Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if est_profit is not None and taxable > ZERO
            else None
        )
        cust_name = (
            sale.customer.name
            if sale.customer
            else (sale.customer_name_snapshot or "Walk-in Customer")
        )
        sales_rows.append(
            {
                "id": f"ds-{line.id}",
                "channel": "DIRECT_SALE",
                "source_model": "DirectSaleLine",
                "source_id": line.id,
                "doc_id": sale.id,
                "date": sale_date,
                "timestamp": _ts_iso(sale.sale_date),
                "ref_no": sale.sale_no or f"SALE-{sale.id}",
                "status": sale.status,
                "customer_id": sale.customer_id,
                "customer_name": cust_name,
                "quantity": _qty_str(qty),
                "list_unit_price": _money_str(line.unit_price),
                "discount_amount": _money_str(line.discount_amount),
                "unit_price": _money_str(net_unit_price),
                "taxable_value": _money_str(taxable),
                "tax_amount": _money_str(tax_amt),
                "line_total": _money_str(line_total),
                "est_unit_cost": _opt_money_str(unit_cost_est),
                "est_cogs": _opt_money_str(est_cogs),
                "est_profit": _opt_money_str(est_profit),
                "margin_percent": f"{margin_pct}" if margin_pct is not None else None,
            }
        )

    # Include BillingInvoiceLine items NOT already tied to a DirectSale (prevents double-counting revenue)
    inv_filter = Q(product=product)
    if inventory_item is not None:
        inv_filter |= Q(inventory_item=inventory_item)
    inv_lines = (
        BillingInvoiceLine.objects.filter(inv_filter)
        .filter(invoice__direct_sale__isnull=True)
        .exclude(invoice__status__in=[BillingDocumentStatus.CANCELLED, BillingDocumentStatus.VOID])
        .select_related("invoice__customer", "invoice__subscription")
        .order_by("invoice__invoice_date", "id")
    )
    for line in inv_lines:
        inv = line.invoice
        inv_date = _date_iso(inv.invoice_date)
        qty = _dec(line.quantity, QTY_ZERO)
        taxable = _dec(line.taxable_value)
        tax_amt = _dec(line.cgst_amount) + _dec(line.sgst_amount) + _dec(line.igst_amount)
        line_total = _dec(line.line_total)
        net_unit_price = (taxable / qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if qty > QTY_ZERO else _dec(line.unit_price)
        unit_cost_est = _lookup_cost_at_date(cost_points, inv_date, fallback_unit_cost)
        est_cogs = (qty * unit_cost_est).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if unit_cost_est is not None else None
        est_profit = (taxable - est_cogs).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if est_cogs is not None else None
        margin_pct = (
            ((est_profit / taxable) * Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if est_profit is not None and taxable > ZERO
            else None
        )
        cust_name = (
            inv.customer.name
            if inv.customer
            else (inv.customer_name_snapshot or "Customer")
        )
        sales_rows.append(
            {
                "id": f"inv-{line.id}",
                "channel": inv.billing_channel or "INVOICE",
                "source_model": "BillingInvoiceLine",
                "source_id": line.id,
                "doc_id": inv.id,
                "date": inv_date,
                "timestamp": _ts_iso(inv.invoice_date),
                "ref_no": inv.document_no or f"INV-{inv.id}",
                "status": inv.status,
                "customer_id": inv.customer_id,
                "customer_name": cust_name,
                "quantity": _qty_str(qty),
                "list_unit_price": _money_str(line.unit_price),
                "discount_amount": _money_str(line.discount_amount),
                "unit_price": _money_str(net_unit_price),
                "taxable_value": _money_str(taxable),
                "tax_amount": _money_str(tax_amt),
                "line_total": _money_str(line_total),
                "est_unit_cost": _opt_money_str(unit_cost_est),
                "est_cogs": _opt_money_str(est_cogs),
                "est_profit": _opt_money_str(est_profit),
                "margin_percent": f"{margin_pct}" if margin_pct is not None else None,
            }
        )

    sales_rows = _annotate_chronological_deltas(sales_rows, price_key="unit_price")

    credit_notes: list[dict[str, Any]] = []
    if inventory_item is not None:
        cn_lines = (
            BillingCreditNoteLine.objects.filter(inventory_item=inventory_item)
            .exclude(credit_note__status__in=[BillingDocumentStatus.CANCELLED, BillingDocumentStatus.VOID])
            .select_related("credit_note__original_invoice__customer")
            .order_by("-credit_note__note_date", "-id")
        )
        for line in cn_lines:
            cn = line.credit_note
            orig = cn.original_invoice
            cust_name = (
                orig.customer.name
                if orig and orig.customer
                else (orig.customer_name_snapshot if orig else "Customer")
            )
            credit_notes.append(
                {
                    "id": f"cn-{line.id}",
                    "date": _date_iso(cn.note_date),
                    "timestamp": _ts_iso(cn.note_date),
                    "ref_no": cn.note_no or f"CN-{cn.id}",
                    "original_invoice_no": orig.document_no if orig else None,
                    "status": cn.status,
                    "customer_name": cust_name,
                    "quantity": _qty_str(line.quantity),
                    "taxable_value": _money_str(line.taxable_value),
                    "tax_amount": _money_str(line.tax_amount),
                    "line_total": _money_str(line.line_total),
                    "reason": cn.reason,
                }
            )

    # Contracts: Subscription primary product + multi-item ContractItem attachments
    contract_rows: list[dict[str, Any]] = []
    seen_sub_ids: set[int] = set()

    for sub in (
        Subscription.objects.filter(product=product)
        .select_related("customer")
        .order_by("start_date", "id")
    ):
        seen_sub_ids.add(sub.id)
        snap = sub.product_snapshot if isinstance(sub.product_snapshot, dict) else {}
        unit_base = _dec(snap.get("base_price"), _dec(sub.total_amount))
        contract_rows.append(
            {
                "id": f"sub-{sub.id}",
                "subscription_id": sub.id,
                "subscription_number": sub.subscription_number or f"SUB-{sub.id}",
                "plan_type": sub.plan_type,
                "status": sub.status,
                "date": _date_iso(sub.start_date),
                "timestamp": _ts_iso(sub.start_date),
                "tenure_months": sub.tenure_months,
                "quantity": "1",
                "customer_id": sub.customer_id,
                "customer_name": sub.customer.name if sub.customer else "Customer",
                "unit_price": _money_str(unit_base),
                "monthly_amount": _money_str(sub.monthly_amount),
                "total_amount": _money_str(sub.total_amount),
                "role": "PRIMARY",
            }
        )

    for ci in (
        ContractItem.objects.filter(product=product)
        .select_related("subscription__customer")
        .order_by("subscription__start_date", "id")
    ):
        sub = ci.subscription
        if sub.id in seen_sub_ids:
            continue
        contract_rows.append(
            {
                "id": f"ci-{ci.id}",
                "subscription_id": sub.id,
                "subscription_number": sub.subscription_number or f"SUB-{sub.id}",
                "plan_type": sub.plan_type,
                "status": ci.status or sub.status,
                "date": _date_iso(sub.start_date),
                "timestamp": _ts_iso(sub.start_date),
                "tenure_months": sub.tenure_months,
                "quantity": str(ci.quantity),
                "customer_id": sub.customer_id,
                "customer_name": sub.customer.name if sub.customer else "Customer",
                "unit_price": _money_str(ci.unit_base_price),
                "monthly_amount": _money_str(ci.monthly_amount),
                "total_amount": _money_str(ci.total_base_price),
                "role": "ACCESSORY_ITEM" if ci.is_accessory else "LINE_ITEM",
            }
        )

    contract_rows = _annotate_chronological_deltas(contract_rows, price_key="unit_price")
    return sales_rows, credit_notes, contract_rows


def _collect_stock_and_audit(
    product: Product,
    inventory_item: InventoryItem | None,
    pim_product: PimProduct | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    stock_movements: list[dict[str, Any]] = []
    if inventory_item is not None:
        ledger_qs = (
            StockLedger.objects.filter(inventory_item=inventory_item)
            .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
            .select_related("stock_location")
            .order_by("-movement_date", "-id")[:100]
        )
        for sl in ledger_qs:
            stock_movements.append(
                {
                    "id": f"sl-{sl.id}",
                    "date": _date_iso(sl.movement_date),
                    "timestamp": _ts_iso(sl.movement_date),
                    "movement_type": sl.movement_type,
                    "quantity_in": _qty_str(sl.quantity_in),
                    "quantity_out": _qty_str(sl.quantity_out),
                    "location_name": sl.stock_location.name if sl.stock_location else (sl.warehouse_name or "Default"),
                    "reference_model": sl.reference_model,
                    "reference_id": sl.reference_id,
                    "notes": sl.notes,
                }
            )

        for adj in (
            StockAdjustmentLine.objects.filter(
                inventory_item=inventory_item,
                stock_adjustment__status=StockAdjustmentStatus.POSTED,
            )
            .select_related("stock_adjustment")
            .order_by("-stock_adjustment__adjustment_date", "-id")[:50]
        ):
            hdr = adj.stock_adjustment
            stock_movements.append(
                {
                    "id": f"adj-{adj.id}",
                    "date": _date_iso(hdr.adjustment_date),
                    "timestamp": _ts_iso(hdr.adjustment_date),
                    "movement_type": "ADJUSTMENT",
                    "quantity_in": _qty_str(adj.quantity_delta) if _dec(adj.quantity_delta) > QTY_ZERO else "0",
                    "quantity_out": _qty_str(abs(_dec(adj.quantity_delta))) if _dec(adj.quantity_delta) < QTY_ZERO else "0",
                    "location_name": "Adjustment",
                    "reference_model": "StockAdjustment",
                    "reference_id": hdr.adjustment_no,
                    "unit_cost": _opt_money_str(adj.unit_cost_snapshot),
                    "notes": adj.notes or hdr.reason,
                }
            )

    audit_q = Q(model_name="Product", object_id=product.id)
    if pim_product is not None:
        audit_q |= Q(model_name="PimProduct", object_id=pim_product.id)
    if inventory_item is not None:
        audit_q |= Q(model_name="InventoryItem", object_id=inventory_item.id)

    audit_rows: list[dict[str, Any]] = []
    for log in AuditLog.objects.filter(audit_q).select_related("performed_by").order_by("-created_at")[:50]:
        actor = ""
        if log.performed_by:
            actor = (
                getattr(log.performed_by, "name", "")
                or getattr(log.performed_by, "email", "")
                or str(log.performed_by_id)
            )
        audit_rows.append(
            {
                "id": f"audit-{log.id}",
                "date": _date_iso(log.created_at),
                "timestamp": _ts_iso(log.created_at),
                "action_type": log.action_type,
                "model_name": log.model_name,
                "actor": actor,
                "metadata": log.metadata or {},
            }
        )

    return stock_movements, audit_rows


def _build_price_trend_series(
    purchase_events: list[dict[str, Any]],
    production_jobs: list[dict[str, Any]],
    sales_rows: list[dict[str, Any]],
    contract_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    series: list[dict[str, Any]] = []
    for p in purchase_events:
        series.append(
            {
                "id": p["id"],
                "date": p["date"],
                "channel": f"BUY ({p['source_type'].replace('_', ' ')})",
                "kind": "BUY",
                "ref_no": p["ref_no"],
                "party_name": p["vendor_name"],
                "unit_price": p["unit_price"],
                "previous_unit_price": p.get("previous_unit_price"),
                "price_delta": p.get("price_delta"),
                "price_delta_percent": p.get("price_delta_percent"),
                "price_direction": p.get("price_direction", "NONE"),
            }
        )
    for j in production_jobs:
        if j.get("unit_cost") is None:
            continue
        series.append(
            {
                "id": j["id"],
                "date": j["date"],
                "channel": "MANUFACTURE",
                "kind": "MANUFACTURE",
                "ref_no": j["job_no"],
                "party_name": j.get("bom_no") or "Production Job",
                "unit_price": j["unit_cost"],
                "previous_unit_price": j.get("previous_unit_price"),
                "price_delta": j.get("price_delta"),
                "price_delta_percent": j.get("price_delta_percent"),
                "price_direction": j.get("price_direction", "NONE"),
            }
        )
    for s in sales_rows:
        series.append(
            {
                "id": s["id"],
                "date": s["date"],
                "channel": f"SELL ({s['channel'].replace('_', ' ')})",
                "kind": "SELL",
                "ref_no": s["ref_no"],
                "party_name": s["customer_name"],
                "unit_price": s["unit_price"],
                "previous_unit_price": s.get("previous_unit_price"),
                "price_delta": s.get("price_delta"),
                "price_delta_percent": s.get("price_delta_percent"),
                "price_direction": s.get("price_direction", "NONE"),
            }
        )
    for c in contract_rows:
        series.append(
            {
                "id": c["id"],
                "date": c["date"],
                "channel": f"CONTRACT ({c['plan_type']})",
                "kind": "CONTRACT",
                "ref_no": c["subscription_number"],
                "party_name": c["customer_name"],
                "unit_price": c["unit_price"],
                "previous_unit_price": c.get("previous_unit_price"),
                "price_delta": c.get("price_delta"),
                "price_delta_percent": c.get("price_delta_percent"),
                "price_direction": c.get("price_direction", "NONE"),
            }
        )

    series.sort(key=lambda r: (r.get("date") or "", r.get("kind") or "", r.get("id") or ""), reverse=True)
    return series


def _build_unified_timeline(
    posture: dict[str, Any],
    purchase_events: list[dict[str, Any]],
    po_and_opening: list[dict[str, Any]],
    vendor_quotes: list[dict[str, Any]],
    manufacturing: dict[str, Any],
    sales_rows: list[dict[str, Any]],
    credit_notes: list[dict[str, Any]],
    contract_rows: list[dict[str, Any]],
    stock_movements: list[dict[str, Any]],
    audit_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []

    rows.append(
        {
            "id": f"setup-{posture['product_id']}",
            "date": posture["created_at"] or "",
            "timestamp": _ts_iso(datetime.fromisoformat(posture["created_at"])) if posture.get("created_at") else "",
            "event_type": "PRICE_SETUP",
            "category_label": "Catalog Price & Cost Setup",
            "ref_no": posture["product_code"] or f"PRD-{posture['product_id']}",
            "party_name": posture.get("configured_cost_source") or "Master Setup",
            "party_type": "SYSTEM",
            "status": "ACTIVE" if posture["is_active"] else "INACTIVE",
            "quantity": posture.get("current_stock_qty") or "0",
            "unit_price": posture["effective_selling_price"],
            "unit_cost": posture.get("configured_unit_cost"),
            "tax_amount": "0.00",
            "total_amount": posture["base_price"],
            "price_delta": None,
            "price_delta_percent": None,
            "price_direction": "INITIAL",
            "estimated_profit": None,
            "notes": f"Type {posture['item_type']} · GST {posture['gst_rate']}%",
            "link_href": f"/admin/products/{posture['product_id']}/edit",
        }
    )

    for p in purchase_events:
        rows.append(
            {
                "id": p["id"],
                "date": p["date"] or "",
                "timestamp": p["timestamp"],
                "event_type": "PURCHASE",
                "category_label": p["source_type"].replace("_", " ").title(),
                "ref_no": p["ref_no"],
                "party_name": p["vendor_name"],
                "party_type": "VENDOR",
                "status": p["status"],
                "quantity": p["quantity"],
                "unit_price": p["unit_price"],
                "unit_cost": p["unit_price"],
                "tax_amount": p["tax_amount"],
                "total_amount": p["line_total"],
                "price_delta": p.get("price_delta"),
                "price_delta_percent": p.get("price_delta_percent"),
                "price_direction": p.get("price_direction", "NONE"),
                "estimated_profit": None,
                "notes": p.get("notes") or "",
                "link_href": f"/admin/vendors/{p['vendor_id']}" if p.get("vendor_id") else None,
            }
        )

    for po in po_and_opening:
        rows.append(
            {
                "id": po["id"],
                "date": po["date"] or "",
                "timestamp": po["timestamp"],
                "event_type": "PURCHASE",
                "category_label": po["kind"].replace("_", " ").title(),
                "ref_no": po["ref_no"],
                "party_name": po["vendor_name"],
                "party_type": "VENDOR" if po["kind"] == "PURCHASE_ORDER" else "SYSTEM",
                "status": po["status"],
                "quantity": po["quantity"],
                "unit_price": po.get("unit_price"),
                "unit_cost": po.get("unit_price"),
                "tax_amount": po["tax_amount"],
                "total_amount": po["line_total"],
                "price_delta": None,
                "price_delta_percent": None,
                "price_direction": "NONE",
                "estimated_profit": None,
                "notes": po.get("notes") or "",
                "link_href": f"/admin/vendors/{po['vendor_id']}" if po.get("vendor_id") else None,
            }
        )

    for vq in vendor_quotes:
        rows.append(
            {
                "id": vq["id"],
                "date": vq["date"] or "",
                "timestamp": vq["timestamp"],
                "event_type": "VENDOR_QUOTE",
                "category_label": "Vendor RFQ Quote",
                "ref_no": vq["request_no"],
                "party_name": vq["vendor_name"],
                "party_type": "VENDOR",
                "status": vq["status"],
                "quantity": vq["available_quantity"],
                "unit_price": vq["quoted_price"],
                "unit_cost": vq["quoted_price"],
                "tax_amount": "0.00",
                "total_amount": vq["quoted_price"],
                "price_delta": None,
                "price_delta_percent": None,
                "price_direction": "NONE",
                "estimated_profit": None,
                "notes": f"Lead {vq['lead_time_days']}d · Delivery {vq['delivery_charge']}",
                "link_href": f"/admin/vendors/{vq['vendor_id']}" if vq.get("vendor_id") else None,
            }
        )

    for j in manufacturing["production_jobs"]:
        rows.append(
            {
                "id": j["id"],
                "date": j["date"] or "",
                "timestamp": j["timestamp"],
                "event_type": "MANUFACTURE",
                "category_label": f"Production Job ({j['job_type']})",
                "ref_no": j["job_no"],
                "party_name": j["bom_no"] or "In-house Production",
                "party_type": "MANUFACTURING",
                "status": j["status"],
                "quantity": j["completed_output_qty"] if _dec(j["completed_output_qty"], QTY_ZERO) > QTY_ZERO else j["planned_output_qty"],
                "unit_price": j.get("unit_cost"),
                "unit_cost": j.get("unit_cost"),
                "tax_amount": "0.00",
                "total_amount": j["total_production_cost"],
                "price_delta": j.get("price_delta"),
                "price_delta_percent": j.get("price_delta_percent"),
                "price_direction": j.get("price_direction", "NONE"),
                "estimated_profit": None,
                "notes": f"Mat {j['total_issued_cost']} · Lab {j['labor_cost']} · OH {j['overhead_cost']}",
                "link_href": None,
            }
        )

    for c in manufacturing["consumed_in_jobs"]:
        rows.append(
            {
                "id": c["id"],
                "date": c["date"] or "",
                "timestamp": c["timestamp"],
                "event_type": "MATERIAL_CONSUMPTION",
                "category_label": f"Used in Production ({c['entry_kind']})",
                "ref_no": c["job_no"],
                "party_name": f"{c['finished_good_name']} ({c['finished_good_code']})",
                "party_type": "MANUFACTURING",
                "status": c["job_status"],
                "quantity": c["quantity"],
                "unit_price": c.get("unit_cost"),
                "unit_cost": c.get("unit_cost"),
                "tax_amount": "0.00",
                "total_amount": c["line_total_cost"],
                "price_delta": None,
                "price_delta_percent": None,
                "price_direction": "NONE",
                "estimated_profit": None,
                "notes": "Consumed for Finished Good",
                "link_href": f"/admin/products/{c['finished_good_product_id']}/timeline",
            }
        )

    for s in sales_rows:
        rows.append(
            {
                "id": s["id"],
                "date": s["date"] or "",
                "timestamp": s["timestamp"],
                "event_type": "SALE",
                "category_label": s["channel"].replace("_", " ").title(),
                "ref_no": s["ref_no"],
                "party_name": s["customer_name"],
                "party_type": "CUSTOMER",
                "status": s["status"],
                "quantity": s["quantity"],
                "unit_price": s["unit_price"],
                "unit_cost": s.get("est_unit_cost"),
                "tax_amount": s["tax_amount"],
                "total_amount": s["line_total"],
                "price_delta": s.get("price_delta"),
                "price_delta_percent": s.get("price_delta_percent"),
                "price_direction": s.get("price_direction", "NONE"),
                "estimated_profit": s.get("est_profit"),
                "notes": f"Taxable {s['taxable_value']} · Disc {s['discount_amount']}",
                "link_href": (
                    f"/admin/billing/direct-sales"
                    if s["source_model"] == "DirectSaleLine"
                    else "/admin/billing/invoices"
                ),
            }
        )

    for cn in credit_notes:
        rows.append(
            {
                "id": cn["id"],
                "date": cn["date"] or "",
                "timestamp": cn["timestamp"],
                "event_type": "CREDIT_NOTE",
                "category_label": "Sales Return / Credit Note",
                "ref_no": cn["ref_no"],
                "party_name": cn["customer_name"],
                "party_type": "CUSTOMER",
                "status": cn["status"],
                "quantity": cn["quantity"],
                "unit_price": None,
                "unit_cost": None,
                "tax_amount": cn["tax_amount"],
                "total_amount": f"-{cn['line_total']}",
                "price_delta": None,
                "price_delta_percent": None,
                "price_direction": "NONE",
                "estimated_profit": f"-{cn['taxable_value']}",
                "notes": cn.get("reason") or f"Ref {cn.get('original_invoice_no') or 'Invoice'}",
                "link_href": "/admin/billing/credit-notes",
            }
        )

    for c in contract_rows:
        rows.append(
            {
                "id": c["id"],
                "date": c["date"] or "",
                "timestamp": c["timestamp"],
                "event_type": "CONTRACT",
                "category_label": f"{c['plan_type']} Contract ({c['tenure_months']}m)",
                "ref_no": c["subscription_number"],
                "party_name": c["customer_name"],
                "party_type": "CUSTOMER",
                "status": c["status"],
                "quantity": c["quantity"],
                "unit_price": c["unit_price"],
                "unit_cost": None,
                "tax_amount": "0.00",
                "total_amount": c["total_amount"],
                "price_delta": c.get("price_delta"),
                "price_delta_percent": c.get("price_delta_percent"),
                "price_direction": c.get("price_direction", "NONE"),
                "estimated_profit": None,
                "notes": f"Monthly {c['monthly_amount']} · Role {c['role']}",
                "link_href": f"/admin/subscriptions/{c['subscription_id']}",
            }
        )

    for sm in stock_movements:
        qty_net = _dec(sm["quantity_in"], QTY_ZERO) - _dec(sm["quantity_out"], QTY_ZERO)
        sign = "+" if qty_net > QTY_ZERO else ""
        rows.append(
            {
                "id": sm["id"],
                "date": sm["date"] or "",
                "timestamp": sm["timestamp"],
                "event_type": "STOCK_MOVEMENT",
                "category_label": sm["movement_type"].replace("_", " ").title(),
                "ref_no": f"{sm['reference_model']} #{sm['reference_id']}",
                "party_name": sm["location_name"],
                "party_type": "SYSTEM",
                "status": "POSTED",
                "quantity": f"{sign}{_qty_str(qty_net)}",
                "unit_price": sm.get("unit_cost"),
                "unit_cost": sm.get("unit_cost"),
                "tax_amount": "0.00",
                "total_amount": None,
                "price_delta": None,
                "price_delta_percent": None,
                "price_direction": "NONE",
                "estimated_profit": None,
                "notes": sm.get("notes") or "",
                "link_href": None,
            }
        )

    for a in audit_rows:
        rows.append(
            {
                "id": a["id"],
                "date": a["date"] or "",
                "timestamp": a["timestamp"],
                "event_type": "AUDIT",
                "category_label": a["action_type"].replace("_", " ").title(),
                "ref_no": a["model_name"],
                "party_name": a["actor"] or "System",
                "party_type": "SYSTEM",
                "status": "LOGGED",
                "quantity": None,
                "unit_price": None,
                "unit_cost": None,
                "tax_amount": None,
                "total_amount": None,
                "price_delta": None,
                "price_delta_percent": None,
                "price_direction": "NONE",
                "estimated_profit": None,
                "notes": str(a["metadata"])[:160] if a["metadata"] else "",
                "link_href": None,
            }
        )

    rows.sort(
        key=lambda r: (r.get("date") or "", r.get("timestamp") or "", str(r.get("id") or "")),
        reverse=True,
    )
    return rows


def _filter_timeline_rows(
    rows: list[dict[str, Any]],
    *,
    event_type: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
) -> list[dict[str, Any]]:
    filtered = rows
    if event_type:
        want = event_type.strip().upper()
        if want and want != "ALL":
            filtered = [r for r in filtered if r.get("event_type") == want]
    if date_from:
        filtered = [r for r in filtered if (r.get("date") or "") >= date_from]
    if date_to:
        filtered = [r for r in filtered if not r.get("date") or r["date"] <= date_to]
    return filtered


def _build_summary(
    posture: dict[str, Any],
    purchase_events: list[dict[str, Any]],
    vendor_summary: list[dict[str, Any]],
    manufacturing: dict[str, Any],
    sales_rows: list[dict[str, Any]],
    credit_notes: list[dict[str, Any]],
    contract_rows: list[dict[str, Any]],
    effective_unit_cost: Decimal | None,
) -> dict[str, Any]:
    # Authoritative purchase rollup: bills if present, else goods receipts
    bill_purchases = [p for p in purchase_events if p["source_type"] in {"PURCHASE_BILL", "VENDOR_BILL"}]
    auth_purchases = bill_purchases if bill_purchases else purchase_events
    purchase_prices = [_dec(p["unit_price"]) for p in auth_purchases]
    total_purchased_qty = sum((_dec(p["quantity"], QTY_ZERO) for p in auth_purchases), QTY_ZERO)
    total_purchased_taxable = sum((_dec(p["taxable_value"]) for p in auth_purchases), ZERO)
    total_purchased_cost = sum((_dec(p["line_total"]) for p in auth_purchases), ZERO)
    avg_buy = (
        (sum(purchase_prices, ZERO) / Decimal(len(purchase_prices))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if purchase_prices
        else None
    )
    latest_buy_row = purchase_events[0] if purchase_events else None

    jobs = manufacturing["production_jobs"]
    mfg_prices = [_dec(j["unit_cost"]) for j in jobs if j.get("unit_cost") is not None]
    total_mfg_qty = sum(
        (
            _dec(j["completed_output_qty"], QTY_ZERO)
            if _dec(j["completed_output_qty"], QTY_ZERO) > QTY_ZERO
            else _dec(j["planned_output_qty"], QTY_ZERO)
            for j in jobs
        ),
        QTY_ZERO,
    )
    total_mfg_cost = sum((_dec(j["total_production_cost"]) for j in jobs), ZERO)
    avg_mfg = (
        (sum(mfg_prices, ZERO) / Decimal(len(mfg_prices))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if mfg_prices
        else None
    )
    latest_job_row = jobs[0] if jobs else None
    active_bom = next((b for b in manufacturing["boms"] if b["status"] == "ACTIVE"), None) or (
        manufacturing["boms"][0] if manufacturing["boms"] else None
    )

    sell_prices = [_dec(s["unit_price"]) for s in sales_rows]
    total_sold_qty = sum((_dec(s["quantity"], QTY_ZERO) for s in sales_rows), QTY_ZERO)
    gross_sales_taxable = sum((_dec(s["taxable_value"]) for s in sales_rows), ZERO)
    gross_sales_total = sum((_dec(s["line_total"]) for s in sales_rows), ZERO)
    cn_taxable = sum((_dec(c["taxable_value"]) for c in credit_notes), ZERO)
    cn_total = sum((_dec(c["line_total"]) for c in credit_notes), ZERO)
    net_sales_revenue = (gross_sales_taxable - cn_taxable).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    net_sales_gross_incl_tax = (gross_sales_total - cn_total).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    avg_sell = (
        (sum(sell_prices, ZERO) / Decimal(len(sell_prices))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if sell_prices
        else None
    )
    latest_sale_row = sales_rows[0] if sales_rows else None

    total_contract_value = sum((_dec(c["total_amount"]) for c in contract_rows), ZERO)

    realized_cogs = sum(
        (_dec(s["est_cogs"]) for s in sales_rows if s.get("est_cogs") is not None),
        ZERO,
    )
    # Subtract returned credit-note qty at effective cost if applicable
    cn_qty = sum((_dec(c["quantity"], QTY_ZERO) for c in credit_notes), QTY_ZERO)
    if effective_unit_cost is not None and cn_qty > QTY_ZERO:
        realized_cogs = max(ZERO, realized_cogs - (cn_qty * effective_unit_cost).quantize(Decimal("0.01")))

    realized_gross_profit = (net_sales_revenue - realized_cogs).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    realized_margin_pct = (
        ((realized_gross_profit / net_sales_revenue) * Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if net_sales_revenue > ZERO
        else None
    )

    selling_benchmark = _dec(posture["effective_selling_price"])
    current_unit_spread = (
        (selling_benchmark - effective_unit_cost).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if effective_unit_cost is not None and selling_benchmark > ZERO
        else None
    )
    current_margin_pct = (
        ((current_unit_spread / selling_benchmark) * Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if current_unit_spread is not None and selling_benchmark > ZERO
        else None
    )

    net_cash_spread = (net_sales_revenue + total_contract_value - total_purchased_cost - total_mfg_cost).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )

    return {
        "distinct_vendors_count": len(vendor_summary),
        "purchase_count": len(purchase_events),
        "total_purchased_qty": _qty_str(total_purchased_qty),
        "total_purchased_taxable": _money_str(total_purchased_taxable),
        "total_purchased_cost": _money_str(total_purchased_cost),
        "latest_buy_unit_price": latest_buy_row["unit_price"] if latest_buy_row else None,
        "previous_buy_unit_price": latest_buy_row.get("previous_unit_price") if latest_buy_row else None,
        "buy_price_change_amount": latest_buy_row.get("price_delta") if latest_buy_row else None,
        "buy_price_change_percent": latest_buy_row.get("price_delta_percent") if latest_buy_row else None,
        "buy_price_trend": latest_buy_row.get("price_direction", "NONE") if latest_buy_row else "NONE",
        "avg_buy_unit_price": _opt_money_str(avg_buy),
        "min_buy_unit_price": _money_str(min(purchase_prices)) if purchase_prices else None,
        "max_buy_unit_price": _money_str(max(purchase_prices)) if purchase_prices else None,
        "bom_count": len(manufacturing["boms"]),
        "active_bom_no": active_bom["bom_no"] if active_bom else None,
        "production_jobs_count": len(jobs),
        "total_manufactured_qty": _qty_str(total_mfg_qty),
        "total_manufacturing_cost": _money_str(total_mfg_cost),
        "latest_mfg_unit_cost": latest_job_row["unit_cost"] if latest_job_row else None,
        "avg_mfg_unit_cost": _opt_money_str(avg_mfg),
        "min_mfg_unit_cost": _money_str(min(mfg_prices)) if mfg_prices else None,
        "max_mfg_unit_cost": _money_str(max(mfg_prices)) if mfg_prices else None,
        "used_in_boms_count": len(manufacturing["used_in_boms"]),
        "consumed_in_jobs_count": len(manufacturing["consumed_in_jobs"]),
        "sales_count": len(sales_rows),
        "credit_notes_count": len(credit_notes),
        "contracts_count": len(contract_rows),
        "total_sold_qty": _qty_str(total_sold_qty),
        "gross_sales_revenue": _money_str(gross_sales_taxable),
        "credit_notes_total": _money_str(cn_taxable),
        "net_sales_revenue": _money_str(net_sales_revenue),
        "net_sales_incl_tax": _money_str(net_sales_gross_incl_tax),
        "total_contract_value": _money_str(total_contract_value),
        "latest_sell_unit_price": latest_sale_row["unit_price"] if latest_sale_row else None,
        "previous_sell_unit_price": latest_sale_row.get("previous_unit_price") if latest_sale_row else None,
        "sell_price_change_amount": latest_sale_row.get("price_delta") if latest_sale_row else None,
        "sell_price_change_percent": latest_sale_row.get("price_delta_percent") if latest_sale_row else None,
        "sell_price_trend": latest_sale_row.get("price_direction", "NONE") if latest_sale_row else "NONE",
        "avg_sell_unit_price": _opt_money_str(avg_sell),
        "min_sell_unit_price": _money_str(min(sell_prices)) if sell_prices else None,
        "max_sell_unit_price": _money_str(max(sell_prices)) if sell_prices else None,
        "effective_unit_cost": _opt_money_str(effective_unit_cost),
        "current_selling_price": posture["effective_selling_price"],
        "current_unit_spread": _opt_money_str(current_unit_spread),
        "current_margin_percent": f"{current_margin_pct}" if current_margin_pct is not None else None,
        "realized_cogs": _money_str(realized_cogs),
        "realized_gross_profit": _money_str(realized_gross_profit),
        "realized_gross_margin_percent": f"{realized_margin_pct}" if realized_margin_pct is not None else None,
        "net_cash_spread": _money_str(net_cash_spread),
    }


def build_product_timeline_sheet(
    product: Product,
    *,
    event_type: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict[str, Any]:
    """Build complete sourcing, manufacturing, selling, price-trend, and P&L timeline for a Product."""
    inventory_item, pim_product, service_item = _resolve_related_profiles(product)
    posture = _build_pricing_posture(product, inventory_item, pim_product, service_item)

    vendor_catalog, vendor_quotes, purchase_events, po_and_opening = _collect_vendor_sourcing(
        product, inventory_item
    )
    vendor_summary = _build_vendor_summary(vendor_catalog, vendor_quotes, purchase_events)
    manufacturing = _collect_manufacturing(inventory_item, service_item)

    # Build chronological cost points (oldest -> newest) for historical COGS on sales
    cost_points: list[tuple[str, Decimal]] = []
    for p in purchase_events:
        if p.get("date") and p.get("unit_price") is not None:
            cost_points.append((p["date"], _dec(p["unit_price"])))
    for j in manufacturing["production_jobs"]:
        if j.get("date") and j.get("unit_cost") is not None:
            cost_points.append((j["date"], _dec(j["unit_cost"])))
    cost_points.sort(key=lambda item: item[0])

    # Determine effective unit cost: latest transaction cost -> configured cost
    configured_cost = _dec(posture["configured_unit_cost"]) if posture.get("configured_unit_cost") else None
    effective_unit_cost = cost_points[-1][1] if cost_points else configured_cost

    sales_rows, credit_notes, contract_rows = _collect_sales_and_contracts(
        product, inventory_item, cost_points, effective_unit_cost
    )
    stock_movements, audit_rows = _collect_stock_and_audit(product, inventory_item, pim_product)

    price_history = _build_price_trend_series(
        purchase_events, manufacturing["production_jobs"], sales_rows, contract_rows
    )
    summary = _build_summary(
        posture,
        purchase_events,
        vendor_summary,
        manufacturing,
        sales_rows,
        credit_notes,
        contract_rows,
        effective_unit_cost,
    )

    timeline = _build_unified_timeline(
        posture,
        purchase_events,
        po_and_opening,
        vendor_quotes,
        manufacturing,
        sales_rows,
        credit_notes,
        contract_rows,
        stock_movements,
        audit_rows,
    )
    filtered_timeline = _filter_timeline_rows(
        timeline,
        event_type=event_type,
        date_from=date_from,
        date_to=date_to,
    )

    counts_by_type: dict[str, int] = defaultdict(int)
    for row in timeline:
        counts_by_type[row["event_type"]] += 1

    return {
        "product": posture,
        "summary": summary,
        "vendors": vendor_summary,
        "vendor_quotes": vendor_quotes,
        "purchases": purchase_events,
        "open_po_and_opening": po_and_opening,
        "manufacturing": manufacturing,
        "sales": sales_rows,
        "credit_notes": credit_notes,
        "contracts": contract_rows,
        "stock_movements": stock_movements,
        "price_history": price_history,
        "audit_logs": audit_rows,
        "timeline_counts": dict(counts_by_type),
        "timeline": filtered_timeline,
    }


def build_all_products_timeline_overview(
    *,
    q: str = "",
    item_type: str = "",
) -> dict[str, Any]:
    """Lightweight catalog-wide Price, Sourcing, Manufacturing & P&L overview across all product types."""
    products_qs = Product.objects.select_related("inventory_profile").order_by("item_type", "name", "id")
    if q:
        q_clean = q.strip()
        products_qs = products_qs.filter(
            Q(name__icontains=q_clean)
            | Q(product_code__icontains=q_clean)
            | Q(sku__icontains=q_clean)
            | Q(category__icontains=q_clean)
        )
    if item_type and item_type.upper() != "ALL":
        products_qs = products_qs.filter(item_type=item_type.strip().upper())

    products = list(products_qs)
    product_ids = [p.id for p in products]
    inv_id_to_prod_id: dict[int, int] = {}
    for p in products:
        inv = getattr(p, "inventory_profile", None)
        if inv:
            inv_id_to_prod_id[inv.id] = p.id
    inv_ids = list(inv_id_to_prod_id.keys())

    # Batch PIM & Service lookup
    pim_by_prod: dict[int, PimProduct] = {}
    for pim in PimProduct.objects.filter(source_product_id__in=product_ids).only("id", "source_product_id", "base_price", "cost_price", "is_published"):
        if pim.source_product_id:
            pim_by_prod[pim.source_product_id] = pim

    service_by_code = {
        s.code: s for s in ServiceCatalogItem.objects.all().only("code", "standard_price")
    }

    # Vendors per product (catalog + purchases)
    vendors_by_prod: dict[int, set[str]] = defaultdict(set)
    for pid, vname in VendorProduct.objects.filter(internal_product_id__in=product_ids).values_list("internal_product_id", "vendor__name"):
        if pid and vname:
            vendors_by_prod[pid].add(vname)

    # Purchases stats per product
    buy_stats: dict[int, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "qty": QTY_ZERO, "spend": ZERO, "prices": [], "latest_date": "", "latest_price": None, "prev_price": None}
    )
    if inv_ids:
        for inv_id, qty, unit_cost, total, bdate, vname in (
            PurchaseBillLine.objects.filter(inventory_item_id__in=inv_ids)
            .exclude(purchase_bill__status=PurchaseBillStatus.CANCELLED)
            .values_list(
                "inventory_item_id",
                "quantity",
                "unit_cost",
                "line_total",
                "purchase_bill__bill_date",
                "purchase_bill__vendor__name",
            )
            .order_by("purchase_bill__bill_date", "id")
        ):
            pid = inv_id_to_prod_id.get(inv_id)
            if not pid:
                continue
            st = buy_stats[pid]
            st["count"] += 1
            st["qty"] += _dec(qty, QTY_ZERO)
            st["spend"] += _dec(total)
            up = _dec(unit_cost)
            st["prices"].append(up)
            st["prev_price"] = st["latest_price"]
            st["latest_price"] = up
            st["latest_date"] = _date_iso(bdate) or ""
            if vname:
                vendors_by_prod[pid].add(vname)

        for inv_id, qty, unit_cost, total, bdate, vname in (
            VendorBillLine.objects.filter(inventory_item_id__in=inv_ids)
            .exclude(vendor_bill__status=VendorBillStatus.CANCELLED)
            .values_list(
                "inventory_item_id",
                "quantity",
                "unit_cost",
                "line_total",
                "vendor_bill__bill_date",
                "vendor_bill__vendor__name",
            )
            .order_by("vendor_bill__bill_date", "id")
        ):
            pid = inv_id_to_prod_id.get(inv_id)
            if not pid:
                continue
            st = buy_stats[pid]
            st["count"] += 1
            st["qty"] += _dec(qty, QTY_ZERO)
            st["spend"] += _dec(total)
            up = _dec(unit_cost)
            st["prices"].append(up)
            st["prev_price"] = st["latest_price"]
            st["latest_price"] = up
            st["latest_date"] = _date_iso(bdate) or ""
            if vname:
                vendors_by_prod[pid].add(vname)

    # Active BOMs / Production Jobs per product
    bom_fg_inv_ids: set[int] = set()
    if inv_ids:
        bom_fg_inv_ids = set(
            ManufacturingBom.objects.filter(finished_good_inventory_item_id__in=inv_ids)
            .values_list("finished_good_inventory_item_id", flat=True)
        )
    mfg_stats: dict[int, dict[str, Any]] = defaultdict(
        lambda: {"jobs": 0, "qty": QTY_ZERO, "cost": ZERO, "latest_unit_cost": None}
    )
    if inv_ids:
        for job in (
            ProductionJob.objects.filter(finished_good_inventory_item_id__in=inv_ids)
            .order_by("job_date", "id")
        ):
            pid = inv_id_to_prod_id.get(job.finished_good_inventory_item_id)
            if not pid:
                continue
            st = mfg_stats[pid]
            st["jobs"] += 1
            out_q = job.completed_output_qty if _dec(job.completed_output_qty, QTY_ZERO) > QTY_ZERO else job.planned_output_qty
            st["qty"] += _dec(out_q, QTY_ZERO)
            st["cost"] += _dec(job.total_production_cost)
            if job.finished_goods_unit_cost is not None:
                st["latest_unit_cost"] = _dec(job.finished_goods_unit_cost)

    # Sales stats per product
    cancelled_sale_statuses = {
        DirectSaleStatus.CANCELLED,
        DirectSaleStatus.CANCELLED_PRE_INVOICE,
        DirectSaleStatus.CANCELLED_AFTER_DELIVERY,
        DirectSaleStatus.REVERSED_POST_INVOICE,
    }
    sell_stats: dict[int, dict[str, Any]] = defaultdict(
        lambda: {"count": 0, "qty": QTY_ZERO, "revenue": ZERO, "latest_price": None, "prev_price": None}
    )
    for pid, inv_id, qty, taxable in (
        DirectSaleLine.objects.filter(Q(product_id__in=product_ids) | Q(inventory_item_id__in=inv_ids))
        .exclude(direct_sale__status__in=cancelled_sale_statuses)
        .values_list("product_id", "inventory_item_id", "quantity", "taxable_value")
        .order_by("direct_sale__sale_date", "id")
    ):
        resolved_pid = pid or (inv_id_to_prod_id.get(inv_id) if inv_id else None)
        if not resolved_pid:
            continue
        q_val = _dec(qty, QTY_ZERO)
        rev = _dec(taxable)
        up = (rev / q_val).quantize(Decimal("0.01")) if q_val > QTY_ZERO else ZERO
        st = sell_stats[resolved_pid]
        st["count"] += 1
        st["qty"] += q_val
        st["revenue"] += rev
        st["prev_price"] = st["latest_price"]
        st["latest_price"] = up

    for pid, inv_id, qty, taxable in (
        BillingInvoiceLine.objects.filter(Q(product_id__in=product_ids) | Q(inventory_item_id__in=inv_ids))
        .filter(invoice__direct_sale__isnull=True)
        .exclude(invoice__status__in=[BillingDocumentStatus.CANCELLED, BillingDocumentStatus.VOID])
        .values_list("product_id", "inventory_item_id", "quantity", "taxable_value")
        .order_by("invoice__invoice_date", "id")
    ):
        resolved_pid = pid or (inv_id_to_prod_id.get(inv_id) if inv_id else None)
        if not resolved_pid:
            continue
        q_val = _dec(qty, QTY_ZERO)
        rev = _dec(taxable)
        up = (rev / q_val).quantize(Decimal("0.01")) if q_val > QTY_ZERO else ZERO
        st = sell_stats[resolved_pid]
        st["count"] += 1
        st["qty"] += q_val
        st["revenue"] += rev
        st["prev_price"] = st["latest_price"]
        st["latest_price"] = up

    # Contract totals per product
    contract_stats: dict[int, dict[str, Any]] = defaultdict(lambda: {"count": 0, "value": ZERO})
    for pid, total in Subscription.objects.filter(product_id__in=product_ids).values_list("product_id", "total_amount"):
        if pid:
            contract_stats[pid]["count"] += 1
            contract_stats[pid]["value"] += _dec(total)

    items: list[dict[str, Any]] = []
    totals = {
        "products_count": len(products),
        "total_purchased_spend": ZERO,
        "total_manufacturing_cost": ZERO,
        "total_sales_revenue": ZERO,
        "total_contract_value": ZERO,
        "total_est_gross_profit": ZERO,
    }
    by_item_type: dict[str, int] = defaultdict(int)

    for p in products:
        by_item_type[p.item_type] += 1
        inv = getattr(p, "inventory_profile", None)
        pim = pim_by_prod.get(p.id)
        svc = service_by_code.get((p.product_code or "").upper())
        bs = buy_stats[p.id]
        ms = mfg_stats[p.id]
        ss = sell_stats[p.id]
        cs = contract_stats[p.id]

        base_price = _dec(p.base_price)
        if base_price <= ZERO and pim and pim.base_price:
            base_price = _dec(pim.base_price)
        if base_price <= ZERO and svc:
            base_price = _dec(svc.standard_price)

        effective_cost: Decimal | None = bs["latest_price"] or ms["latest_unit_cost"]
        if effective_cost is None and inv:
            if inv.purchase_unit_cost is not None and _dec(inv.purchase_unit_cost) > ZERO:
                effective_cost = _dec(inv.purchase_unit_cost)
            elif inv.standard_unit_cost is not None and _dec(inv.standard_unit_cost) > ZERO:
                effective_cost = _dec(inv.standard_unit_cost)
        if effective_cost is None and pim and pim.cost_price is not None and _dec(pim.cost_price) > ZERO:
            effective_cost = _dec(pim.cost_price)

        buy_delta, buy_pct, buy_dir = _compute_price_delta(bs["latest_price"], bs["prev_price"])
        sell_delta, sell_pct, sell_dir = _compute_price_delta(ss["latest_price"], ss["prev_price"])

        est_cogs = (ss["qty"] * effective_cost).quantize(Decimal("0.01")) if (effective_cost is not None and ss["qty"] > QTY_ZERO) else ZERO
        est_profit = (ss["revenue"] - est_cogs).quantize(Decimal("0.01"))
        margin_pct = (
            ((est_profit / ss["revenue"]) * Decimal("100")).quantize(Decimal("0.01"))
            if ss["revenue"] > ZERO
            else None
        )

        is_manufactured = bool(inv and (inv.id in bom_fg_inv_ids or ms["jobs"] > 0 or inv.manufacturing_cost_enabled))
        vendors_list = sorted(vendors_by_prod.get(p.id, set()))
        sourcing_mode = (
            "BOTH"
            if (is_manufactured and (vendors_list or bs["count"] > 0))
            else ("MANUFACTURED" if is_manufactured else ("VENDOR" if (vendors_list or bs["count"] > 0) else "UNCONFIGURED"))
        )

        totals["total_purchased_spend"] += bs["spend"]
        totals["total_manufacturing_cost"] += ms["cost"]
        totals["total_sales_revenue"] += ss["revenue"]
        totals["total_contract_value"] += cs["value"]
        totals["total_est_gross_profit"] += est_profit

        items.append(
            {
                "product_id": p.id,
                "product_code": p.product_code,
                "name": p.name,
                "item_type": p.item_type,
                "stock_type": p.stock_type,
                "category": p.category,
                "unit_of_measure": p.unit_of_measure,
                "base_price": _money_str(base_price),
                "configured_cost": _opt_money_str(effective_cost),
                "sourcing_mode": sourcing_mode,
                "vendors": vendors_list,
                "purchase_count": bs["count"],
                "purchased_qty": _qty_str(bs["qty"]),
                "purchased_spend": _money_str(bs["spend"]),
                "latest_buy_price": _opt_money_str(bs["latest_price"]),
                "buy_price_direction": buy_dir,
                "buy_price_delta": buy_delta,
                "buy_price_delta_percent": buy_pct,
                "production_jobs_count": ms["jobs"],
                "manufactured_qty": _qty_str(ms["qty"]),
                "latest_mfg_unit_cost": _opt_money_str(ms["latest_unit_cost"]),
                "sales_count": ss["count"],
                "sold_qty": _qty_str(ss["qty"]),
                "sales_revenue": _money_str(ss["revenue"]),
                "latest_sell_price": _opt_money_str(ss["latest_price"]),
                "sell_price_direction": sell_dir,
                "sell_price_delta": sell_delta,
                "contracts_count": cs["count"],
                "contract_value": _money_str(cs["value"]),
                "est_cogs": _money_str(est_cogs),
                "est_gross_profit": _money_str(est_profit),
                "margin_percent": f"{margin_pct}" if margin_pct is not None else None,
            }
        )

    return {
        "totals": {
            "products_count": totals["products_count"],
            "total_purchased_spend": _money_str(totals["total_purchased_spend"]),
            "total_manufacturing_cost": _money_str(totals["total_manufacturing_cost"]),
            "total_sales_revenue": _money_str(totals["total_sales_revenue"]),
            "total_contract_value": _money_str(totals["total_contract_value"]),
            "total_est_gross_profit": _money_str(totals["total_est_gross_profit"]),
        },
        "item_type_counts": dict(by_item_type),
        "results": items,
    }

