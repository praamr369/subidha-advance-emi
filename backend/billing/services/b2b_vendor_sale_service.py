from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP

from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from django.utils.dateparse import parse_date

from accounting.models import (
    ChartOfAccount,
    FinanceAccount,
    FinanceAccountCoaMapping,
    FinanceAccountMappingPurpose,
    JournalEntryType,
    Vendor,
)
from accounting.services.accounting_bridge_readiness_service import COLLECTION_PURPOSE_BY_KIND
from accounting.services.bridge_posting_service import post_bridge_entry
from accounting.services.document_sequence_service import (
    DocumentNumberingSetupError,
    DocumentType,
    allocate_document_number,
    get_or_create_sequence_for_document_type,
    legacy_financial_year_code,
)
from accounting.services.finance_account_collection_guard import assert_finance_account_allowed_for_payment_collection
from accounting.services.gst_document_posting_service import ensure_document_sequence
from accounting.services.journal_posting_service import _log_accounting_event, create_journal_entry, post_journal_entry
from accounting.services.operational_accounts_service import ensure_phase3_system_accounts
from accounting.services.tax_guard_service import current_tax_mode, is_gst_registered_mode
from accounting.services.tax_profile_service import build_tax_profile_snapshot, get_active_business_tax_profile
from accounting.services.vendor_ledger_service import append_vendor_ledger_entry, get_vendor_outstanding
from billing.models import (
    B2BBuyerType,
    B2BTransactionKind,
    B2BVendorSale,
    B2BVendorSaleLine,
    B2BVendorSalePayment,
    B2BVendorSalePaymentKind,
    B2BVendorSalePaymentStatus,
    B2BVendorSaleStatus,
    BillingTaxMode,
    DirectSale,
)
from branch_control.services.branch_service import default_branch_for_model
from crm.services.party_service import sync_party_for_vendor
from inventory.models import (
    InventoryItem,
    SOFT_HOLD_MOVEMENT_TYPES,
    StockAdjustment,
    StockAdjustmentLine,
    StockLedger,
    StockLocation,
    StockMovementType,
)
from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product
from inventory.services.stock_service import (
    approve_stock_adjustment,
    create_stock_ledger_entry,
    generate_stock_adjustment_number,
    post_stock_adjustment,
)
from inventory.services.valuation_service import _resolve_inventory_unit_cost, weighted_average_unit_cost
from products_core.models import Product
from subscriptions.models import AuditLog
from subscriptions.services.audit_service import log_audit

MONEY_ZERO = Decimal("0.00")
QTY_ZERO = Decimal("0.000")
HUNDRED = Decimal("100.00")


def _money(value) -> Decimal:
    return Decimal(str(value if value not in (None, "") else "0.00")).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )


def _qty(value) -> Decimal:
    return Decimal(str(value if value not in (None, "") else "0.000")).quantize(
        Decimal("0.001"), rounding=ROUND_HALF_UP
    )


def _coerce_date(value, *, default: date | None = None, field_name: str = "date") -> date | None:
    """Safely normalize date / datetime / ISO YYYY-MM-DD strings into date."""
    if value in (None, ""):
        return default
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        parsed = parse_date(value.strip())
        if parsed is not None:
            return parsed
    raise ValueError(f"Invalid {field_name}: expected YYYY-MM-DD date.")


def _ensure_b2b_sale_sequence(reference_date):
    eff_date = _coerce_date(reference_date, default=timezone.localdate(), field_name="sale_date")
    try:
        return get_or_create_sequence_for_document_type(DocumentType.B2B_VENDOR_SALE, eff_date)
    except DocumentNumberingSetupError:
        return ensure_document_sequence(
            series_code="B2B_SALE",
            financial_year=legacy_financial_year_code(eff_date),
            prefix="B2B",
            padding=5,
        )


def _ensure_b2b_receipt_sequence(reference_date):
    eff_date = _coerce_date(reference_date, default=timezone.localdate(), field_name="payment_date")
    try:
        return get_or_create_sequence_for_document_type(DocumentType.B2B_VENDOR_RECEIPT, eff_date)
    except DocumentNumberingSetupError:
        return ensure_document_sequence(
            series_code="B2B_RCT",
            financial_year=legacy_financial_year_code(eff_date),
            prefix="B2BR",
            padding=5,
        )


def _resolve_mapped_chart_account(
    purpose: str,
    fallback: ChartOfAccount | None = None,
    *,
    finance_account: FinanceAccount | None = None,
) -> ChartOfAccount | None:
    base_qs = FinanceAccountCoaMapping.objects.filter(purpose=purpose, is_active=True).select_related("chart_account")
    if finance_account is not None:
        base_qs = base_qs.filter(finance_account=finance_account)
    mapping = base_qs.filter(is_default=True).first()
    if mapping is None:
        mapping = base_qs.order_by("id").first()
    if mapping and mapping.chart_account_id and mapping.chart_account.is_active:
        return mapping.chart_account
    return fallback


def _resolve_b2b_unit_cost(
    product: Product,
    inventory_item: InventoryItem | None,
    *,
    as_of_date: date | None = None,
) -> tuple[Decimal, str]:
    """Resolve authoritative unit cost: WAC -> Inventory cost -> PIM Variant cost -> PIM Product cost."""
    if inventory_item is not None:
        has_history = (
            inventory_item.purchase_bill_lines.exists()
            or inventory_item.opening_stock_entries.filter(status="POSTED").exists()
        )
        if has_history:
            wac = _money(weighted_average_unit_cost(inventory_item, as_of_date=as_of_date))
            if wac > MONEY_ZERO:
                return wac, "WEIGHTED_AVERAGE"
        inv_cost = _money(_resolve_inventory_unit_cost(inventory_item))
        if inv_cost > MONEY_ZERO:
            return inv_cost, "INVENTORY_COST"
    try:
        pv = getattr(product, "pim_variant", None)
        if pv is not None and getattr(pv, "cost_price", None) is not None:
            pv_cost = _money(pv.cost_price)
            if pv_cost > MONEY_ZERO:
                return pv_cost, "PIM_VARIANT_COST"
        pim = product.pim.first()
        if pim is not None and getattr(pim, "cost_price", None) is not None:
            pim_cost = _money(pim.cost_price)
            if pim_cost > MONEY_ZERO:
                return pim_cost, "PIM_COST"
    except Exception:
        pass
    if getattr(product, "cost_price", None) is not None:
        prod_cost = _money(product.cost_price)
        if prod_cost > MONEY_ZERO:
            return prod_cost, "PRODUCT_COST"
    return MONEY_ZERO, ""


def _available_stock_for_item(
    inventory_item: InventoryItem,
    stock_location: StockLocation | None = None,
) -> Decimal:
    global_available = _qty(inventory_item.available_qty())
    if stock_location is None:
        return global_available
    agg = (
        StockLedger.objects.filter(inventory_item=inventory_item, stock_location=stock_location)
        .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
        .aggregate(total_in=Sum("quantity_in"), total_out=Sum("quantity_out"))
    )
    total_in = _qty(agg["total_in"])
    total_out = _qty(agg["total_out"])
    opening = (
        _qty(inventory_item.opening_stock_qty)
        if inventory_item.default_stock_location_id == stock_location.id
        else QTY_ZERO
    )
    loc_on_hand = max(QTY_ZERO, total_in - total_out + opening)
    return min(loc_on_hand, global_available)


def _sync_pim_variant_quantity(inv_item: InventoryItem, product_id: int | None) -> None:
    if not product_id:
        return
    try:
        from products_pim.models import ProductVariant

        inv_item._physical_stock_cache = None
        new_qty = int(max(QTY_ZERO, inv_item.current_stock_quantity()))
        ProductVariant.objects.filter(operational_product_id=product_id).update(quantity_on_hand=new_qty)
    except Exception:
        pass


def build_b2b_channel_ledger_overview() -> list[dict]:
    accounts = ensure_phase3_system_accounts()
    specs = [
        ("WHOLESALE_B2B", "B2B Wholesale & Unregistered Sales", FinanceAccountMappingPurpose.WHOLESALE_INCOME, accounts.get("WHOLESALE_INCOME") or accounts["SALES_REVENUE"]),
        ("DIRECT_SALE", "Retail Direct Sales", FinanceAccountMappingPurpose.DIRECT_SALE_INCOME, accounts["SALES_REVENUE"]),
        ("SFEMI", "Subidha EMI (SFEMI) Collections", FinanceAccountMappingPurpose.EMI_INCOME, accounts["EMI_INCOME"]),
        ("RENT", "Furniture Rent Contracts", FinanceAccountMappingPurpose.RENT_INCOME, accounts["RENT_INCOME"]),
        ("LEASE", "Furniture Lease Contracts", FinanceAccountMappingPurpose.LEASE_INCOME, accounts["LEASE_INCOME"]),
        ("COGS", "Cost of Goods Sold (COGS)", None, accounts["COGS"]),
        ("INVENTORY_ASSET", "Inventory Asset (Stock Relief)", FinanceAccountMappingPurpose.INVENTORY_ASSET, accounts["INVENTORY_ASSET"]),
    ]
    rows: list[dict] = []
    for key, label, purpose, fallback in specs:
        chart = _resolve_mapped_chart_account(purpose, fallback) if purpose else fallback
        rows.append(
            {
                "channel": key,
                "label": label,
                "purpose": purpose,
                "chart_account_id": getattr(chart, "id", None),
                "code": getattr(chart, "code", ""),
                "name": getattr(chart, "name", ""),
                "account_type": getattr(chart, "account_type", ""),
            }
        )
    return rows


def _resolve_wholesale_price(product: Product) -> Decimal:
    """Resolve dedicated wholesale price if configured, else fallback to base_price."""
    if getattr(product, "wholesale_price", None) is not None:
        return _money(product.wholesale_price)
    try:
        pv = getattr(product, "pim_variant", None)
        if pv is not None and pv.wholesale_price is not None:
            return _money(pv.wholesale_price)
        pim = product.pim.first()
        if pim is not None and pim.wholesale_price is not None:
            return _money(pim.wholesale_price)
    except Exception:
        pass
    return _money(product.base_price)


def _resolve_vendor_state_code(vendor: Vendor, explicit_pos: str = "") -> str:
    pos = (explicit_pos or "").strip().upper()
    if pos:
        return pos[:5]
    if getattr(vendor, "state_code", None):
        return str(vendor.state_code).strip().upper()[:5]
    gstin = (getattr(vendor, "gstin", None) or "").strip().upper()
    if len(gstin) >= 2 and gstin[:2].isdigit():
        return gstin[:2]
    return ""


def _resolve_vendor_address_snapshot(vendor: Vendor) -> str:
    if (vendor.address or "").strip():
        return vendor.address.strip()
    primary = vendor.addresses.order_by("-is_primary", "id").first()
    if not primary:
        return ""
    parts = [
        primary.address_line1,
        primary.address_line2,
        primary.city,
        primary.district,
        primary.state,
        primary.pincode,
    ]
    return ", ".join(str(p).strip() for p in parts if p and str(p).strip())


def _resolve_buyer_and_snapshots(
    *,
    payload: dict,
    performed_by,
    existing_sale: B2BVendorSale | None = None,
) -> dict:
    party_mode = str(payload.get("party_mode") or "").strip().upper()
    explicit_pos = str(payload.get("place_of_supply_state_code") or payload.get("buyer_state_code") or "").strip().upper()
    if not party_mode:
        if payload.get("vendor") or payload.get("vendor_id"):
            party_mode = "EXISTING"
        elif payload.get("buyer_type") == B2BBuyerType.WALKIN_UNREGISTERED:
            party_mode = "WALK_IN"
        elif any(payload.get(k) for k in ("new_vendor_name", "buyer_name", "vendor_name_snapshot")):
            party_mode = "NEW" if payload.get("new_vendor_name") and not payload.get("buyer_name") else "WALK_IN"
        elif existing_sale is not None:
            party_mode = "EXISTING" if existing_sale.vendor_id else "WALK_IN"
        else:
            party_mode = "EXISTING"

    if party_mode == "NEW" or (party_mode == "WALK_IN" and bool(payload.get("walkin_create_vendor_profile", False))):
        name = str(
            payload.get("new_vendor_name")
            or payload.get("buyer_name")
            or payload.get("vendor_name_snapshot")
            or ""
        ).strip()
        if not name:
            raise ValueError("Vendor / business name is required to create a new vendor profile.")
        phone = str(payload.get("new_vendor_phone") or payload.get("buyer_phone") or "").strip()[:20]
        email = str(payload.get("new_vendor_email") or "").strip()
        gstin = str(payload.get("new_vendor_gstin") or payload.get("buyer_gstin") or "").strip().upper()[:15]
        address = str(payload.get("new_vendor_address") or payload.get("buyer_address") or "").strip()
        state_code = str(payload.get("new_vendor_state_code") or explicit_pos or "").strip().upper()
        if not state_code and len(gstin) >= 2 and gstin[:2].isdigit():
            state_code = gstin[:2]
        state_name = str(payload.get("new_vendor_state_name") or "").strip()[:80]
        vendor = Vendor.objects.create(
            name=name[:160],
            display_name=name[:160],
            phone=phone,
            email=email,
            address=address,
            gstin=gstin,
            state_code=state_code[:10],
            state_name=state_name,
            is_active=True,
        )
        sync_party_for_vendor(vendor, performed_by=performed_by)
        buyer_state_code = _resolve_vendor_state_code(vendor, explicit_pos)
        return {
            "vendor": vendor,
            "buyer_type": B2BBuyerType.REGISTERED_VENDOR,
            "vendor_name_snapshot": (vendor.display_name or vendor.name or "")[:160],
            "vendor_code_snapshot": (vendor.vendor_code or "")[:40],
            "vendor_phone_snapshot": (vendor.phone or "")[:20],
            "vendor_gstin_snapshot": (vendor.gstin or "")[:20],
            "vendor_address_snapshot": _resolve_vendor_address_snapshot(vendor),
            "vendor_state_code_snapshot": (vendor.state_code or buyer_state_code or "")[:5],
            "buyer_state_code": buyer_state_code[:5],
        }

    if party_mode == "WALK_IN":
        fallback_name = existing_sale.vendor_name_snapshot if existing_sale else ""
        fallback_phone = existing_sale.vendor_phone_snapshot if existing_sale else ""
        fallback_gstin = existing_sale.vendor_gstin_snapshot if existing_sale else ""
        fallback_addr = existing_sale.vendor_address_snapshot if existing_sale else ""
        fallback_state = existing_sale.vendor_state_code_snapshot if existing_sale else ""
        name = str(
            payload.get("buyer_name")
            or payload.get("vendor_name_snapshot")
            or payload.get("new_vendor_name")
            or fallback_name
            or ""
        ).strip()
        if not name:
            raise ValueError("Buyer or business name is required for walk-in / unregistered B2B sales.")
        phone = str(payload.get("buyer_phone") or payload.get("new_vendor_phone") or fallback_phone or "").strip()[:20]
        gstin = str(payload.get("buyer_gstin") or payload.get("new_vendor_gstin") or fallback_gstin or "").strip().upper()[:20]
        address = str(payload.get("buyer_address") or payload.get("new_vendor_address") or fallback_addr or "").strip()
        buyer_state_code = explicit_pos or fallback_state
        if not buyer_state_code and len(gstin) >= 2 and gstin[:2].isdigit():
            buyer_state_code = gstin[:2]
        return {
            "vendor": None,
            "buyer_type": B2BBuyerType.WALKIN_UNREGISTERED,
            "vendor_name_snapshot": name[:160],
            "vendor_code_snapshot": "WALKIN",
            "vendor_phone_snapshot": phone,
            "vendor_gstin_snapshot": gstin,
            "vendor_address_snapshot": address,
            "vendor_state_code_snapshot": buyer_state_code[:5],
            "buyer_state_code": buyer_state_code[:5],
        }

    vendor = payload.get("vendor") or (existing_sale.vendor if existing_sale else None)
    if not isinstance(vendor, Vendor):
        vendor_id = payload.get("vendor_id") or (existing_sale.vendor_id if existing_sale else None)
        if not vendor_id:
            raise ValueError("Vendor is required for registered B2B sales, or switch party mode to Walk-in / New Vendor.")
        vendor = Vendor.objects.filter(pk=int(vendor_id)).first()
        if vendor is None:
            raise ValueError(f"Vendor #{vendor_id} was not found.")
    buyer_state_code = _resolve_vendor_state_code(vendor, explicit_pos)
    return {
        "vendor": vendor,
        "buyer_type": B2BBuyerType.REGISTERED_VENDOR,
        "vendor_name_snapshot": (vendor.display_name or vendor.name or "")[:160],
        "vendor_code_snapshot": (vendor.vendor_code or "")[:40],
        "vendor_phone_snapshot": (vendor.phone or "")[:20],
        "vendor_gstin_snapshot": (vendor.gstin or "")[:20],
        "vendor_address_snapshot": _resolve_vendor_address_snapshot(vendor),
        "vendor_state_code_snapshot": (vendor.state_code or buyer_state_code or "")[:5],
        "buyer_state_code": buyer_state_code[:5],
    }


def _compute_b2b_line_payloads(
    *,
    lines: list[dict],
    tax_mode: str,
    tax_calculation_mode: str,
    seller_state_code: str,
    buyer_state_code: str,
    sale_date: date | None = None,
) -> list[dict]:
    if not lines:
        raise ValueError("At least one product line is required.")

    normalized_tax_mode = (tax_mode or BillingTaxMode.NON_GST).strip().upper()
    if normalized_tax_mode not in {BillingTaxMode.GST, BillingTaxMode.NON_GST}:
        raise ValueError("tax_mode must be GST or NON_GST.")

    normalized_calc_mode = (tax_calculation_mode or DirectSale.TaxCalculationMode.NON_GST).strip().upper()
    if normalized_tax_mode == BillingTaxMode.NON_GST:
        normalized_calc_mode = DirectSale.TaxCalculationMode.NON_GST
    elif normalized_calc_mode == DirectSale.TaxCalculationMode.NON_GST:
        normalized_calc_mode = DirectSale.TaxCalculationMode.GST_EXCLUSIVE

    is_inter_state = bool(
        seller_state_code
        and buyer_state_code
        and seller_state_code.strip().upper() != buyer_state_code.strip().upper()
    )

    payloads: list[dict] = []
    for raw in lines:
        product = raw.get("product")
        if not isinstance(product, Product):
            product_id = raw.get("product_id")
            if not product_id:
                raise ValueError("Each line must specify a product.")
            product = Product.objects.select_related("inventory_profile").filter(pk=int(product_id)).first()
            if product is None:
                raise ValueError(f"Product #{product_id} was not found.")

        inventory_item = raw.get("inventory_item")
        if inventory_item is None:
            inventory_item = getattr(product, "inventory_profile", None)
        elif not isinstance(inventory_item, InventoryItem):
            inventory_item = InventoryItem.objects.filter(pk=int(inventory_item)).first()

        quantity = _qty(raw.get("quantity"))
        if quantity <= QTY_ZERO:
            raise ValueError(f"Quantity must be greater than zero for {product.name}.")

        retail_snap = _money(product.base_price)
        wholesale_snap = _resolve_wholesale_price(product)
        unit_price = (
            _money(raw.get("unit_price"))
            if raw.get("unit_price") not in (None, "")
            else wholesale_snap
        )
        if unit_price < MONEY_ZERO:
            raise ValueError("Unit price cannot be negative.")

        discount_amount = _money(raw.get("discount_amount"))
        if discount_amount < MONEY_ZERO:
            raise ValueError("Discount amount cannot be negative.")

        gross = (quantity * unit_price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if discount_amount > gross:
            raise ValueError(f"Discount ({discount_amount}) cannot exceed line subtotal ({gross}).")
        net_after_disc = (gross - discount_amount).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

        hsn_sac_code = (raw.get("hsn_sac_code") or getattr(product, "hsn_sac_code", None) or "").strip().upper()
        description = (raw.get("description") or getattr(product, "full_name", None) or product.name or "").strip()[:255]

        if normalized_tax_mode == BillingTaxMode.NON_GST:
            gst_rate = None
            taxable_value = net_after_disc
            cgst = MONEY_ZERO
            sgst = MONEY_ZERO
            igst = MONEY_ZERO
            line_total = taxable_value
        else:
            raw_rate = raw.get("gst_rate")
            if raw_rate in (None, ""):
                raw_rate = getattr(product, "gst_rate", None)
            gst_rate = Decimal(str(raw_rate or "0.00")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if gst_rate < MONEY_ZERO:
                raise ValueError("GST rate cannot be negative.")

            if normalized_calc_mode == DirectSale.TaxCalculationMode.GST_INCLUSIVE and gst_rate > MONEY_ZERO:
                divisor = Decimal("1.00") + (gst_rate / HUNDRED)
                taxable_value = (net_after_disc / divisor).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                tax_amount = (net_after_disc - taxable_value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            else:
                taxable_value = net_after_disc
                tax_amount = (taxable_value * gst_rate / HUNDRED).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

            if is_inter_state:
                igst = tax_amount
                cgst = MONEY_ZERO
                sgst = MONEY_ZERO
            else:
                cgst = (tax_amount / Decimal("2")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                sgst = (tax_amount - cgst).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                igst = MONEY_ZERO
            line_total = (taxable_value + cgst + sgst + igst).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

        item_type = (
            getattr(inventory_item, "stock_item_type", None)
            or getattr(product, "item_type", None)
            or "FINISHED_GOOD"
        )
        unit_cost, cost_source = _resolve_b2b_unit_cost(
            product,
            inventory_item,
            as_of_date=sale_date,
        )
        line_cogs = (unit_cost * quantity).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        line_profit = (taxable_value - line_cogs).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        payloads.append(
            {
                "product": product,
                "inventory_item": inventory_item,
                "item_type_snapshot": str(item_type).strip().upper()[:20],
                "product_code_snapshot": (product.product_code or "").strip().upper()[:50],
                "sku_snapshot": (getattr(inventory_item, "sku", None) or product.sku or "").strip().upper()[:60],
                "unit_of_measure_snapshot": (
                    getattr(inventory_item, "unit_of_measure", None)
                    or getattr(product, "unit_of_measure", None)
                    or "PCS"
                ).strip().upper()[:30],
                "hsn_sac_code": hsn_sac_code[:20],
                "description": description,
                "quantity": quantity,
                "retail_price_snapshot": retail_snap,
                "wholesale_price_snapshot": wholesale_snap,
                "cost_price_snapshot": unit_cost,
                "cost_source": cost_source[:40],
                "unit_price": unit_price,
                "discount_amount": discount_amount,
                "taxable_value": taxable_value,
                "gst_rate": gst_rate,
                "cgst_amount": cgst,
                "sgst_amount": sgst,
                "igst_amount": igst,
                "line_total": line_total,
                "cogs_total": line_cogs,
                "gross_profit": line_profit,
            }
        )
    return payloads


def _rollup_b2b_totals(line_payloads: list[dict]) -> dict[str, Decimal]:
    subtotal = MONEY_ZERO
    discount_total = MONEY_ZERO
    taxable_total = MONEY_ZERO
    cgst_total = MONEY_ZERO
    sgst_total = MONEY_ZERO
    igst_total = MONEY_ZERO
    grand_total = MONEY_ZERO
    cogs_total = MONEY_ZERO
    gross_profit = MONEY_ZERO
    for p in line_payloads:
        subtotal += (p["quantity"] * p["unit_price"]).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        discount_total += p["discount_amount"]
        taxable_total += p["taxable_value"]
        cgst_total += p["cgst_amount"]
        sgst_total += p["sgst_amount"]
        igst_total += p["igst_amount"]
        grand_total += p["line_total"]
        cogs_total += p["cogs_total"]
        gross_profit += p["gross_profit"]
    tax_total = (cgst_total + sgst_total + igst_total).quantize(Decimal("0.01"))
    return {
        "subtotal": subtotal.quantize(Decimal("0.01")),
        "discount_total": discount_total.quantize(Decimal("0.01")),
        "taxable_total": taxable_total.quantize(Decimal("0.01")),
        "cgst_total": cgst_total.quantize(Decimal("0.01")),
        "sgst_total": sgst_total.quantize(Decimal("0.01")),
        "igst_total": igst_total.quantize(Decimal("0.01")),
        "tax_total": tax_total,
        "grand_total": grand_total.quantize(Decimal("0.01")),
        "cogs_total": cogs_total.quantize(Decimal("0.01")),
        "gross_profit": gross_profit.quantize(Decimal("0.01")),
    }


def _replace_b2b_lines(*, sale: B2BVendorSale, line_payloads: list[dict]) -> None:
    sale.lines.all().delete()
    for p in line_payloads:
        B2BVendorSaleLine.objects.create(b2b_sale=sale, **p)


@transaction.atomic
def create_b2b_vendor_sale(*, payload: dict, created_by, auto_post: bool = False) -> B2BVendorSale:
    buyer_info = _resolve_buyer_and_snapshots(payload=payload, performed_by=created_by)
    vendor = buyer_info["vendor"]

    sale_date = _coerce_date(payload.get("sale_date"), default=timezone.localdate(), field_name="sale_date")
    due_date = _coerce_date(payload.get("due_date"), default=None, field_name="due_date")
    tax_mode = (payload.get("tax_mode") or BillingTaxMode.NON_GST).strip().upper()
    tax_calculation_mode = (
        payload.get("tax_calculation_mode")
        or (
            DirectSale.TaxCalculationMode.GST_EXCLUSIVE
            if tax_mode == BillingTaxMode.GST
            else DirectSale.TaxCalculationMode.NON_GST
        )
    ).strip().upper()

    seller_profile = get_active_business_tax_profile(on_date=sale_date)
    seller_state_code = (seller_profile.state_code or "").strip().upper()
    buyer_state_code = buyer_info["buyer_state_code"]

    line_payloads = _compute_b2b_line_payloads(
        lines=payload.get("lines") or [],
        tax_mode=tax_mode,
        tax_calculation_mode=tax_calculation_mode,
        seller_state_code=seller_state_code,
        buyer_state_code=buyer_state_code,
        sale_date=sale_date,
    )
    totals = _rollup_b2b_totals(line_payloads)

    doc_series = _ensure_b2b_sale_sequence(sale_date)
    bill_no = allocate_document_number(DocumentType.B2B_VENDOR_SALE, sale_date)
    branch = payload.get("branch") or default_branch_for_model()
    stock_location = payload.get("stock_location")
    if stock_location is not None and not isinstance(stock_location, StockLocation):
        loc_id = int(stock_location)
        stock_location = StockLocation.objects.filter(pk=loc_id).first()
        if stock_location is None:
            raise ValueError(f"Stock location #{loc_id} was not found.")

    tax_snapshot = build_tax_profile_snapshot(on_date=sale_date)
    tax_snapshot["buyer_gstin"] = buyer_info["vendor_gstin_snapshot"]
    tax_snapshot["buyer_state_code"] = buyer_state_code
    tax_snapshot["buyer_type"] = buyer_info["buyer_type"]
    tax_snapshot["is_inter_state"] = bool(
        seller_state_code and buyer_state_code and seller_state_code != buyer_state_code
    )

    sale = B2BVendorSale.objects.create(
        bill_no=bill_no,
        sale_date=sale_date,
        due_date=due_date,
        financial_year=(doc_series.financial_year or legacy_financial_year_code(sale_date))[:9],
        doc_series=doc_series,
        vendor=vendor,
        buyer_type=buyer_info["buyer_type"],
        branch=branch,
        stock_location=stock_location,
        transaction_kind=(payload.get("transaction_kind") or B2BTransactionKind.WHOLESALE_SALE).strip().upper(),
        status=B2BVendorSaleStatus.DRAFT,
        tax_mode=tax_mode,
        tax_calculation_mode=(
            DirectSale.TaxCalculationMode.NON_GST
            if tax_mode == BillingTaxMode.NON_GST
            else tax_calculation_mode
        ),
        **totals,
        received_total=MONEY_ZERO,
        balance_total=totals["grand_total"],
        vendor_name_snapshot=buyer_info["vendor_name_snapshot"],
        vendor_code_snapshot=buyer_info["vendor_code_snapshot"],
        vendor_phone_snapshot=buyer_info["vendor_phone_snapshot"],
        vendor_gstin_snapshot=buyer_info["vendor_gstin_snapshot"],
        vendor_address_snapshot=buyer_info["vendor_address_snapshot"],
        vendor_state_code_snapshot=buyer_info["vendor_state_code_snapshot"],
        place_of_supply_state_code=buyer_state_code[:5],
        tax_profile_snapshot=tax_snapshot,
        reference_no=(payload.get("reference_no") or "").strip()[:80],
        notes=(payload.get("notes") or "").strip(),
        terms=(payload.get("terms") or "").strip(),
        created_by=created_by if getattr(created_by, "is_authenticated", False) else None,
    )
    _replace_b2b_lines(sale=sale, line_payloads=line_payloads)
    if not auto_post:
        _sync_b2b_purchase_needs(sale=sale, line_payloads=line_payloads, actor=created_by)

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=sale,
        performed_by=created_by,
        metadata={
            "event": "B2B_VENDOR_SALE_CREATED",
            "b2b_sale_id": sale.id,
            "bill_no": sale.bill_no,
            "vendor_id": vendor.id if vendor else None,
            "buyer_type": sale.buyer_type,
            "grand_total": str(sale.grand_total),
        },
    )

    if auto_post:
        sale, _ = post_b2b_vendor_sale(
            b2b_sale_id=sale.id,
            posted_by=created_by,
            allow_negative_stock=bool(payload.get("allow_negative_stock", False)),
        )
        initial_payment = payload.get("initial_payment")
        if isinstance(initial_payment, dict) and _money(initial_payment.get("amount")) > MONEY_ZERO:
            init_payment_date = _coerce_date(
                initial_payment.get("payment_date"),
                default=sale.sale_date,
                field_name="initial_payment.payment_date",
            )
            record_b2b_vendor_payment(
                b2b_sale_id=sale.id,
                payment_date=init_payment_date,
                amount=_money(initial_payment.get("amount")),
                payment_kind=(initial_payment.get("payment_kind") or B2BVendorSalePaymentKind.RECEIPT).strip().upper(),
                finance_account_id=initial_payment.get("finance_account_id"),
                payment_method=(initial_payment.get("payment_method") or "CASH").strip().upper(),
                reference_no=(initial_payment.get("reference_no") or "").strip(),
                notes=(initial_payment.get("notes") or "").strip(),
                created_by=created_by,
            )
            sale.refresh_from_db()

    return sale


@transaction.atomic
def update_b2b_vendor_sale(*, b2b_sale_id: int, payload: dict, updated_by) -> B2BVendorSale:
    sale = B2BVendorSale.objects.select_for_update(of=("self",)).select_related("vendor").get(pk=b2b_sale_id)
    if sale.status not in {B2BVendorSaleStatus.DRAFT, B2BVendorSaleStatus.CONFIRMED}:
        raise ValueError("Only draft or confirmed B2B bills can be edited.")

    buyer_info = _resolve_buyer_and_snapshots(payload=payload, performed_by=updated_by, existing_sale=sale)
    vendor = buyer_info["vendor"]

    sale_date = _coerce_date(payload.get("sale_date"), default=sale.sale_date, field_name="sale_date")
    tax_mode = (payload.get("tax_mode") or sale.tax_mode).strip().upper()
    tax_calculation_mode = (payload.get("tax_calculation_mode") or sale.tax_calculation_mode).strip().upper()

    seller_profile = get_active_business_tax_profile(on_date=sale_date)
    seller_state_code = (seller_profile.state_code or "").strip().upper()
    buyer_state_code = buyer_info["buyer_state_code"]

    lines_input = payload.get("lines")
    if lines_input is not None:
        line_payloads = _compute_b2b_line_payloads(
            lines=lines_input,
            tax_mode=tax_mode,
            tax_calculation_mode=tax_calculation_mode,
            seller_state_code=seller_state_code,
            buyer_state_code=buyer_state_code,
            sale_date=sale_date,
        )
    else:
        existing_lines = [
            {
                "product": ln.product,
                "inventory_item": ln.inventory_item,
                "description": ln.description,
                "quantity": ln.quantity,
                "unit_price": ln.unit_price,
                "discount_amount": ln.discount_amount,
                "gst_rate": ln.gst_rate,
                "hsn_sac_code": ln.hsn_sac_code,
            }
            for ln in sale.lines.select_related("product", "inventory_item").all()
        ]
        line_payloads = _compute_b2b_line_payloads(
            lines=existing_lines,
            tax_mode=tax_mode,
            tax_calculation_mode=tax_calculation_mode,
            seller_state_code=seller_state_code,
            buyer_state_code=buyer_state_code,
            sale_date=sale_date,
        )

    totals = _rollup_b2b_totals(line_payloads)
    sale.vendor = vendor
    sale.buyer_type = buyer_info["buyer_type"]
    sale.sale_date = sale_date
    if "due_date" in payload:
        sale.due_date = _coerce_date(payload.get("due_date"), default=None, field_name="due_date")
    if "transaction_kind" in payload and payload.get("transaction_kind"):
        sale.transaction_kind = str(payload["transaction_kind"]).strip().upper()
    if "stock_location" in payload:
        sl = payload.get("stock_location")
        if sl is not None and not isinstance(sl, StockLocation):
            sl_id = int(sl)
            resolved_sl = StockLocation.objects.filter(pk=sl_id).first()
            if resolved_sl is None:
                raise ValueError(f"Stock location #{sl_id} was not found.")
            sale.stock_location = resolved_sl
        else:
            sale.stock_location = sl
    if "reference_no" in payload:
        sale.reference_no = str(payload.get("reference_no") or "").strip()[:80]
    if "notes" in payload:
        sale.notes = str(payload.get("notes") or "").strip()
    if "terms" in payload:
        sale.terms = str(payload.get("terms") or "").strip()

    sale.tax_mode = tax_mode
    sale.tax_calculation_mode = (
        DirectSale.TaxCalculationMode.NON_GST
        if tax_mode == BillingTaxMode.NON_GST
        else tax_calculation_mode
    )
    for k, v in totals.items():
        setattr(sale, k, v)
    sale.vendor_name_snapshot = buyer_info["vendor_name_snapshot"]
    sale.vendor_code_snapshot = buyer_info["vendor_code_snapshot"]
    sale.vendor_phone_snapshot = buyer_info["vendor_phone_snapshot"]
    sale.vendor_gstin_snapshot = buyer_info["vendor_gstin_snapshot"]
    sale.vendor_address_snapshot = buyer_info["vendor_address_snapshot"]
    sale.vendor_state_code_snapshot = buyer_info["vendor_state_code_snapshot"]
    sale.place_of_supply_state_code = buyer_state_code[:5]
    sale.save()

    _replace_b2b_lines(sale=sale, line_payloads=line_payloads)
    _sync_b2b_purchase_needs(sale=sale, line_payloads=line_payloads, actor=updated_by)
    return sale


@transaction.atomic
def post_b2b_vendor_sale(
    *,
    b2b_sale_id: int,
    posted_by,
    allow_negative_stock: bool = False,
) -> tuple[B2BVendorSale, bool]:
    B2BVendorSale.objects.select_for_update(of=("self",)).get(pk=b2b_sale_id)
    sale = (
        B2BVendorSale.objects.select_related("vendor", "stock_location", "posted_journal_entry")
        .prefetch_related("lines", "lines__product", "lines__inventory_item")
        .get(pk=b2b_sale_id)
    )
    if sale.status == B2BVendorSaleStatus.POSTED and sale.posted_journal_entry_id:
        return sale, False
    if sale.status == B2BVendorSaleStatus.CANCELLED:
        raise ValueError("Cancelled B2B bills cannot be posted.")
    if not sale.lines.exists():
        raise ValueError("B2B bill requires at least one product line before posting.")
    if _money(sale.grand_total) <= MONEY_ZERO:
        raise ValueError("B2B bill grand total must be greater than zero before posting.")

    if current_tax_mode() == "GST_UNREGISTERED" and (
        (sale.tax_mode or "").upper() == BillingTaxMode.GST or _money(sale.tax_total) > MONEY_ZERO
    ):
        raise ValueError("GST B2B invoice posting is blocked while business tax mode is GST_UNREGISTERED.")

    # 1. Verify and deduct inventory stock for tracked items + finalize COGS
    total_cogs = MONEY_ZERO
    total_profit = MONEY_ZERO
    for line in sale.lines.all():
        inv_item = line.inventory_item
        if inv_item is None and line.product_id:
            inv_item = getattr(line.product, "inventory_profile", None)
        unit_cost = _money(line.cost_price_snapshot)
        if unit_cost <= MONEY_ZERO and line.product_id:
            resolved_cost, resolved_source = _resolve_b2b_unit_cost(
                line.product,
                inv_item,
                as_of_date=sale.sale_date,
            )
            if resolved_cost > MONEY_ZERO:
                unit_cost = resolved_cost
                line.cost_price_snapshot = resolved_cost
                line.cost_source = resolved_source[:40]
                line.cogs_total = (resolved_cost * line.quantity).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                line.gross_profit = (_money(line.taxable_value) - line.cogs_total).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                line.save(update_fields=["cost_price_snapshot", "cost_source", "cogs_total", "gross_profit", "updated_at"])
        else:
            expected_cogs = (unit_cost * line.quantity).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            expected_profit = (_money(line.taxable_value) - expected_cogs).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if _money(line.cogs_total) != expected_cogs or _money(line.gross_profit) != expected_profit:
                line.cogs_total = expected_cogs
                line.gross_profit = expected_profit
                line.save(update_fields=["cogs_total", "gross_profit", "updated_at"])
        total_cogs += _money(line.cogs_total)
        total_profit += _money(line.gross_profit)

        if inv_item is None or not inv_item.stock_tracking_enabled:
            continue
        if not allow_negative_stock:
            available = _available_stock_for_item(inv_item, sale.stock_location)
            if available < line.quantity:
                loc_hint = f" at {sale.stock_location.name}" if sale.stock_location_id else ""
                raise ValueError(
                    f"Insufficient physical stock for '{line.description}' ({line.product_code_snapshot}){loc_hint}: "
                    f"available {available:.3f}, requested {line.quantity:.3f}."
                )
        loc = sale.stock_location or inv_item.default_stock_location
        create_stock_ledger_entry(
            inventory_item=inv_item,
            movement_type=StockMovementType.SALE_OUT,
            movement_date=sale.sale_date,
            stock_location=loc,
            quantity_out=line.quantity,
            reference_model="B2BVendorSaleLine",
            reference_id=f"{sale.id}:{line.id}",
            notes=f"B2B {sale.get_transaction_kind_display()} {sale.bill_no} to {sale.vendor_name_snapshot}",
            posted_by=posted_by,
        )
        _sync_pim_variant_quantity(inv_item, line.product_id)

    total_cogs = total_cogs.quantize(Decimal("0.01"))
    total_profit = total_profit.quantize(Decimal("0.01"))

    # 2. Accounting Journal Entry — Revenue (Dr AR, Cr B2B-4000 WHOLESALE_INCOME, Cr Output GST)
    accounts = ensure_phase3_system_accounts()
    wholesale_income_account = _resolve_mapped_chart_account(
        FinanceAccountMappingPurpose.WHOLESALE_INCOME,
        accounts.get("WHOLESALE_INCOME") or accounts["SALES_REVENUE"],
    )
    tax_total = _money(sale.tax_total)
    journal_lines = [
        {
            "chart_account": accounts["ACCOUNTS_RECEIVABLE"],
            "description": f"{sale.bill_no} ({sale.vendor_name_snapshot})",
            "debit_amount": sale.grand_total,
            "credit_amount": MONEY_ZERO,
        },
        {
            "chart_account": wholesale_income_account,
            "description": f"B2B Wholesale {sale.bill_no}",
            "debit_amount": MONEY_ZERO,
            "credit_amount": sale.taxable_total,
        },
    ]
    if tax_total > MONEY_ZERO:
        journal_lines.append(
            {
                "chart_account": accounts["OUTPUT_GST"],
                "description": f"Output GST {sale.bill_no}",
                "debit_amount": MONEY_ZERO,
                "credit_amount": tax_total,
            }
        )

    posted_journal, _ = post_bridge_entry(
        source_instance=sale,
        purpose="B2B_VENDOR_SALE",
        entry_date=sale.sale_date,
        memo=f"B2B {sale.get_transaction_kind_display()} {sale.bill_no} — {sale.vendor_name_snapshot}",
        lines=journal_lines,
        voucher_type="SALES_INVOICE",
        source_type="B2B_VENDOR_SALE",
        source_reference=sale.bill_no or f"B2B-{sale.id}",
        source_document_no=sale.bill_no or "",
        source_event_date=sale.sale_date,
        trace_metadata={
            "b2b_sale_id": sale.id,
            "vendor_id": sale.vendor_id,
            "buyer_type": sale.buyer_type,
            "revenue_channel": "WHOLESALE_B2B",
            "revenue_account_code": wholesale_income_account.code,
            "transaction_kind": sale.transaction_kind,
            "tax_mode": sale.tax_mode,
            "cogs_total": str(total_cogs),
            "gross_profit": str(total_profit),
        },
        posted_by=posted_by,
    )

    # 2b. Immediate COGS Journal Entry (Dr COGS-5000 / Cr INV-1200)
    cogs_journal = None
    if total_cogs > MONEY_ZERO:
        inv_asset_account = _resolve_mapped_chart_account(
            FinanceAccountMappingPurpose.INVENTORY_ASSET,
            accounts["INVENTORY_ASSET"],
        )
        cogs_account = accounts["COGS"]
        cogs_journal, _ = post_bridge_entry(
            source_instance=sale,
            purpose="B2B_VENDOR_SALE_COGS",
            entry_date=sale.sale_date,
            memo=f"B2B Wholesale COGS {sale.bill_no} — {sale.vendor_name_snapshot}",
            lines=[
                {
                    "chart_account": cogs_account,
                    "description": f"COGS B2B {sale.bill_no}",
                    "debit_amount": total_cogs,
                    "credit_amount": MONEY_ZERO,
                },
                {
                    "chart_account": inv_asset_account,
                    "description": f"Inventory relief B2B {sale.bill_no}",
                    "debit_amount": MONEY_ZERO,
                    "credit_amount": total_cogs,
                },
            ],
            voucher_type="JOURNAL",
            source_type="B2B_VENDOR_SALE_COGS",
            source_reference=f"{sale.bill_no or f'B2B-{sale.id}'}:COGS",
            source_document_no=sale.bill_no or "",
            source_event_date=sale.sale_date,
            trace_metadata={
                "b2b_sale_id": sale.id,
                "vendor_id": sale.vendor_id,
                "buyer_type": sale.buyer_type,
                "revenue_channel": "WHOLESALE_B2B",
                "cogs_total": str(total_cogs),
            },
            posted_by=posted_by,
        )

    sale.posted_journal_entry = posted_journal
    sale.cogs_journal_entry = cogs_journal
    sale.cogs_total = total_cogs
    sale.gross_profit = total_profit
    sale.status = B2BVendorSaleStatus.POSTED
    sale.posted_by = posted_by if getattr(posted_by, "is_authenticated", False) else None
    sale.posted_at = timezone.now()
    sale.save(
        update_fields=[
            "posted_journal_entry",
            "cogs_journal_entry",
            "cogs_total",
            "gross_profit",
            "status",
            "posted_by",
            "posted_at",
            "updated_at",
        ]
    )

    # 3. Vendor Ledger Entry (only for registered Vendors)
    if sale.vendor_id:
        append_vendor_ledger_entry(
            vendor_id=sale.vendor_id,
            entry_type="B2B_SALE",
            source_type="B2B_VENDOR_SALE",
            source_id=sale.id,
            source_reference=sale.bill_no or f"B2B-{sale.id}",
            debit=MONEY_ZERO,
            credit=sale.grand_total,
            created_by=posted_by if getattr(posted_by, "is_authenticated", False) else None,
            notes=f"{sale.get_transaction_kind_display()} ({sale.tax_mode}) posted via journal {posted_journal.entry_no}.",
        )

    _log_accounting_event(
        event="B2B_VENDOR_SALE_POSTED",
        instance=sale,
        performed_by=posted_by,
        metadata={
            "b2b_sale_id": sale.id,
            "bill_no": sale.bill_no,
            "vendor_id": sale.vendor_id,
            "buyer_type": sale.buyer_type,
            "journal_entry_id": posted_journal.id,
            "cogs_journal_entry_id": cogs_journal.id if cogs_journal else None,
            "grand_total": str(sale.grand_total),
            "cogs_total": str(total_cogs),
            "gross_profit": str(total_profit),
        },
    )
    _reconcile_b2b_needs_after_post(sale=sale, actor=posted_by)
    return sale, True


@transaction.atomic
def record_b2b_vendor_payment(
    *,
    b2b_sale_id: int,
    payment_date: date | None = None,
    amount,
    payment_kind: str = B2BVendorSalePaymentKind.RECEIPT,
    finance_account_id: int | None = None,
    payment_method: str = "CASH",
    reference_no: str = "",
    notes: str = "",
    created_by=None,
) -> B2BVendorSalePayment:
    sale = B2BVendorSale.objects.select_for_update(of=("self",)).select_related("vendor").get(pk=b2b_sale_id)
    if sale.status != B2BVendorSaleStatus.POSTED:
        raise ValueError("Payments can only be recorded against posted B2B bills.")

    amt = _money(amount)
    if amt <= MONEY_ZERO:
        raise ValueError("Payment amount must be greater than zero.")
    if amt > _money(sale.balance_total):
        raise ValueError(f"Payment amount ({amt:.2f}) exceeds remaining B2B bill balance ({sale.balance_total:.2f}).")

    eff_date = _coerce_date(payment_date, default=timezone.localdate(), field_name="payment_date")
    kind = (payment_kind or B2BVendorSalePaymentKind.RECEIPT).strip().upper()
    if kind not in {B2BVendorSalePaymentKind.RECEIPT, B2BVendorSalePaymentKind.PAYABLE_OFFSET}:
        raise ValueError("Unsupported B2B payment_kind.")

    accounts = ensure_phase3_system_accounts()
    finance_account = None
    if kind == B2BVendorSalePaymentKind.RECEIPT:
        if not finance_account_id:
            raise ValueError("Finance account is required for receiving payment.")
        finance_account = FinanceAccount.objects.select_related("chart_account").filter(pk=int(finance_account_id)).first()
        if finance_account is None:
            raise ValueError(f"Finance account #{finance_account_id} was not found.")
        assert_finance_account_allowed_for_payment_collection(finance_account)
        collection_purpose = COLLECTION_PURPOSE_BY_KIND.get((finance_account.kind or "").strip().upper())
        debit_account = (
            _resolve_mapped_chart_account(
                collection_purpose,
                finance_account.chart_account,
                finance_account=finance_account,
            )
            if collection_purpose
            else finance_account.chart_account
        )
        if debit_account is None:
            raise ValueError(f"Finance account '{finance_account.name}' has no active mapped chart account.")
        resolved_method = (payment_method or finance_account.kind or "CASH").strip().upper()
    else:
        if not sale.vendor_id:
            raise ValueError("Payable offset is only available for registered vendor bills.")
        payable_outstanding = _money(get_vendor_outstanding(sale.vendor)["outstanding"])
        if amt > payable_outstanding:
            raise ValueError(
                f"Payable offset ({amt:.2f}) exceeds vendor payable outstanding ({payable_outstanding:.2f})."
            )
        debit_account = accounts["ACCOUNTS_PAYABLE"]
        resolved_method = "PAYABLE_OFFSET"

    _ensure_b2b_receipt_sequence(eff_date)
    receipt_no = allocate_document_number(DocumentType.B2B_VENDOR_RECEIPT, eff_date)

    payment = B2BVendorSalePayment.objects.create(
        receipt_no=receipt_no,
        b2b_sale=sale,
        vendor=sale.vendor,
        payment_date=eff_date,
        payment_kind=kind,
        finance_account=finance_account,
        payment_method=resolved_method,
        reference_no=(reference_no or "").strip()[:80],
        amount=amt,
        status=B2BVendorSalePaymentStatus.POSTED,
        notes=(notes or "").strip(),
        created_by=created_by if getattr(created_by, "is_authenticated", False) else None,
    )

    posted_journal, _ = post_bridge_entry(
        source_instance=payment,
        purpose="B2B_VENDOR_PAYMENT",
        entry_date=eff_date,
        memo=f"B2B payment {receipt_no} for {sale.bill_no} ({sale.vendor_name_snapshot})",
        lines=[
            {
                "chart_account": debit_account,
                "description": f"{receipt_no} ({sale.bill_no})",
                "debit_amount": amt,
                "credit_amount": MONEY_ZERO,
            },
            {
                "chart_account": accounts["ACCOUNTS_RECEIVABLE"],
                "description": f"{sale.bill_no} ({sale.vendor_name_snapshot})",
                "debit_amount": MONEY_ZERO,
                "credit_amount": amt,
            },
        ],
        voucher_type="RECEIPT" if kind == B2BVendorSalePaymentKind.RECEIPT else "JOURNAL",
        source_type="B2B_VENDOR_SALE_PAYMENT",
        source_reference=receipt_no,
        source_document_no=receipt_no,
        source_event_date=eff_date,
        trace_metadata={
            "b2b_sale_id": sale.id,
            "b2b_payment_id": payment.id,
            "vendor_id": sale.vendor_id,
            "payment_kind": kind,
        },
        posted_by=created_by,
    )
    payment.posted_journal_entry = posted_journal
    payment.save(update_fields=["posted_journal_entry", "updated_at"])

    sale.received_total = (_money(sale.received_total) + amt).quantize(Decimal("0.01"))
    sale.balance_total = max(_money(sale.grand_total) - sale.received_total, MONEY_ZERO).quantize(Decimal("0.01"))
    sale.save(update_fields=["received_total", "balance_total", "updated_at"])

    if sale.vendor_id:
        if kind == B2BVendorSalePaymentKind.RECEIPT:
            append_vendor_ledger_entry(
                vendor_id=sale.vendor_id,
                entry_type="B2B_SALE_RECEIPT",
                source_type="B2B_VENDOR_SALE_PAYMENT",
                source_id=payment.id,
                source_reference=receipt_no,
                debit=amt,
                credit=MONEY_ZERO,
                created_by=created_by if getattr(created_by, "is_authenticated", False) else None,
                notes=f"Payment received for {sale.bill_no} via {finance_account.name} ({resolved_method}).",
            )
        else:
            append_vendor_ledger_entry(
                vendor_id=sale.vendor_id,
                entry_type="B2B_PAYABLE_OFFSET",
                source_type="B2B_VENDOR_SALE_PAYMENT",
                source_id=payment.id,
                source_reference=receipt_no,
                debit=MONEY_ZERO,
                credit=MONEY_ZERO,
                created_by=created_by if getattr(created_by, "is_authenticated", False) else None,
                notes=f"Contra offset ₹{amt:.2f} of {sale.bill_no} against vendor payable.",
            )

    _log_accounting_event(
        event="B2B_VENDOR_PAYMENT_RECORDED",
        instance=payment,
        performed_by=created_by,
        metadata={
            "b2b_sale_id": sale.id,
            "b2b_payment_id": payment.id,
            "receipt_no": receipt_no,
            "amount": str(amt),
            "payment_kind": kind,
        },
    )
    return payment


@transaction.atomic
def cancel_b2b_vendor_sale(*, b2b_sale_id: int, performed_by, reason: str = "") -> tuple[B2BVendorSale, bool]:
    sale = (
        B2BVendorSale.objects.select_for_update(of=("self",))
        .select_related("vendor", "stock_location", "posted_journal_entry", "cogs_journal_entry")
        .prefetch_related(
            "lines",
            "lines__inventory_item",
            "lines__product",
            "posted_journal_entry__lines",
            "cogs_journal_entry__lines",
        )
        .get(pk=b2b_sale_id)
    )
    if sale.status == B2BVendorSaleStatus.CANCELLED:
        return sale, False

    clean_reason = (reason or "").strip()
    if sale.status == B2BVendorSaleStatus.POSTED:
        if not clean_reason:
            raise ValueError("Cancellation reason is required to reverse a posted B2B bill.")
        if _money(sale.received_total) > MONEY_ZERO:
            raise ValueError("Cannot cancel a posted B2B bill that already has payments recorded.")

        # 1. Restore stock
        for line in sale.lines.all():
            inv_item = line.inventory_item or (getattr(line.product, "inventory_profile", None) if line.product_id else None)
            if inv_item is None or not inv_item.stock_tracking_enabled:
                continue
            loc = sale.stock_location or inv_item.default_stock_location
            create_stock_ledger_entry(
                inventory_item=inv_item,
                movement_type=StockMovementType.SALE_RETURN_IN,
                movement_date=timezone.localdate(),
                stock_location=loc,
                quantity_in=line.quantity,
                reference_model="B2BVendorSaleLineCancel",
                reference_id=f"{sale.id}:{line.id}",
                notes=f"Reversal of B2B bill {sale.bill_no}: {clean_reason}",
                posted_by=performed_by,
            )
            _sync_pim_variant_quantity(inv_item, line.product_id)

        # 2. Reverse revenue & COGS accounting journals
        if sale.posted_journal_entry_id:
            orig = sale.posted_journal_entry
            rev_lines = [
                {
                    "chart_account": ln.chart_account,
                    "description": f"Reversal of {orig.entry_no} ({sale.bill_no})",
                    "debit_amount": ln.credit_amount,
                    "credit_amount": ln.debit_amount,
                }
                for ln in orig.lines.select_related("chart_account").all()
            ]
            rev_je = create_journal_entry(
                entry_date=timezone.localdate(),
                entry_type=JournalEntryType.SYSTEM_BRIDGE,
                memo=f"B2B reversal {sale.bill_no}: {clean_reason}",
                source_model="B2BVendorSaleCancel",
                source_id=str(sale.id),
                lines=rev_lines,
            )
            post_journal_entry(journal_entry_id=rev_je.id, posted_by=performed_by)

        if sale.cogs_journal_entry_id:
            orig_cogs = sale.cogs_journal_entry
            rev_cogs_lines = [
                {
                    "chart_account": ln.chart_account,
                    "description": f"COGS reversal of {orig_cogs.entry_no} ({sale.bill_no})",
                    "debit_amount": ln.credit_amount,
                    "credit_amount": ln.debit_amount,
                }
                for ln in orig_cogs.lines.select_related("chart_account").all()
            ]
            rev_cogs_je = create_journal_entry(
                entry_date=timezone.localdate(),
                entry_type=JournalEntryType.SYSTEM_BRIDGE,
                memo=f"B2B COGS reversal {sale.bill_no}: {clean_reason}",
                source_model="B2BVendorSaleCogsCancel",
                source_id=str(sale.id),
                lines=rev_cogs_lines,
            )
            post_journal_entry(journal_entry_id=rev_cogs_je.id, posted_by=performed_by)

        # 3. Vendor ledger reversal entry
        if sale.vendor_id:
            append_vendor_ledger_entry(
                vendor_id=sale.vendor_id,
                entry_type="B2B_SALE_REVERSAL",
                source_type="B2B_VENDOR_SALE_CANCEL",
                source_id=sale.id,
                source_reference=sale.bill_no or f"B2B-{sale.id}",
                debit=sale.grand_total,
                credit=MONEY_ZERO,
                created_by=performed_by if getattr(performed_by, "is_authenticated", False) else None,
                notes=f"B2B bill {sale.bill_no} cancelled: {clean_reason}",
            )

    sale.status = B2BVendorSaleStatus.CANCELLED
    sale.cancelled_by = performed_by if getattr(performed_by, "is_authenticated", False) else None
    sale.cancelled_at = timezone.now()
    sale.cancel_reason = clean_reason
    sale.save(update_fields=["status", "cancelled_by", "cancelled_at", "cancel_reason", "updated_at"])

    _log_accounting_event(
        event="B2B_VENDOR_SALE_CANCELLED",
        instance=sale,
        performed_by=performed_by,
        metadata={
            "b2b_sale_id": sale.id,
            "bill_no": sale.bill_no,
            "reason": clean_reason,
        },
    )
    _cancel_b2b_purchase_needs(sale=sale)
    return sale, True


def _sync_b2b_purchase_needs(*, sale: B2BVendorSale, line_payloads: list[dict], actor) -> None:
    try:
        from inventory.services.purchase_need_service import upsert_b2b_sale_purchase_need

        qty_by_product: dict[int, Decimal] = {}
        for payload in line_payloads:
            prod = payload.get("product")
            pid = getattr(prod, "id", None)
            if not pid:
                continue
            qty_by_product[pid] = qty_by_product.get(pid, QTY_ZERO) + _qty(payload.get("quantity"))

        for pid, req_q in qty_by_product.items():
            upsert_b2b_sale_purchase_need(
                b2b_sale=sale,
                product_id=pid,
                required_quantity=req_q,
                created_by=actor,
            )
    except Exception:
        pass


def _reconcile_b2b_needs_after_post(*, sale: B2BVendorSale, actor) -> None:
    try:
        from inventory.models import PurchaseNeed, PurchaseNeedStatus
        from inventory.services.purchase_need_service import (
            b2b_sale_purchase_need_source_key,
            upsert_low_stock_alert_need,
        )

        now_ts = timezone.now()
        for line in sale.lines.select_related("product", "inventory_item").all():
            if not line.product_id:
                continue
            source_key = b2b_sale_purchase_need_source_key(b2b_sale_id=sale.id, product_id=line.product_id)
            for need in PurchaseNeed.objects.filter(
                source_module=PurchaseNeed.SourceModule.B2B_SALE,
                source_object_id=source_key,
                status__in=[PurchaseNeedStatus.OPEN, PurchaseNeedStatus.IN_REVIEW, PurchaseNeedStatus.ORDERED, PurchaseNeedStatus.PARTIALLY_FULFILLED],
            ):
                need.status = PurchaseNeedStatus.FULFILLED
                need.shortage_quantity = QTY_ZERO
                need.fulfilled_at = now_ts
                need.save(update_fields=["status", "shortage_quantity", "fulfilled_at", "updated_at"])

            inv_item = line.inventory_item or getattr(line.product, "inventory_profile", None)
            if inv_item is not None and inv_item.stock_tracking_enabled:
                inv_item._physical_stock_cache = None
                inv_item._reserved_stock_cache = None
                avail = _qty(inv_item.available_qty())
                reorder = _qty(inv_item.reorder_level_qty)
                if avail <= QTY_ZERO or (reorder > QTY_ZERO and avail <= reorder):
                    upsert_low_stock_alert_need(
                        product_id=line.product_id,
                        origin_channel="B2B_SALE",
                        source_ref_id=sale.id,
                        required_quantity=line.quantity,
                        available_quantity=avail,
                        reorder_level=max(reorder, Decimal("1.000")),
                        branch_id=sale.branch_id,
                        created_by=actor,
                        note=f"Post-sale stock alert after B2B bill {sale.bill_no}: remaining {avail:.3f}",
                        extra_snapshot={
                            "b2b_sale_id": int(sale.id),
                            "bill_no": sale.bill_no,
                            "vendor_name": sale.vendor_name_snapshot,
                        },
                    )
    except Exception:
        pass


def _cancel_b2b_purchase_needs(*, sale: B2BVendorSale) -> None:
    try:
        from inventory.models import PurchaseNeed, PurchaseNeedStatus

        now_ts = timezone.now()
        qs = PurchaseNeed.objects.filter(
            source_module=PurchaseNeed.SourceModule.B2B_SALE,
            source_object_id__startswith=f"b2b:{sale.id}:p:",
            status__in=[
                PurchaseNeedStatus.OPEN,
                PurchaseNeedStatus.IN_REVIEW,
                PurchaseNeedStatus.ORDERED,
                PurchaseNeedStatus.PARTIALLY_FULFILLED,
            ],
        )
        for need in qs:
            existing_note = (need.note or "").strip()
            need.note = f"{existing_note}\nCancelled because linked B2B sale was cancelled.".strip()
            need.status = PurchaseNeedStatus.CANCELLED
            need.fulfilled_at = now_ts
            need.save(update_fields=["status", "fulfilled_at", "note", "updated_at"])
    except Exception:
        pass


@transaction.atomic
def quick_stock_in_for_b2b(
    *,
    product_id: int,
    quantity,
    unit_cost=None,
    stock_location_id: int | None = None,
    notes: str = "",
    performed_by=None,
) -> dict:
    """Create, approve, and post a positive StockAdjustment inline from B2B Sales."""
    qty = _qty(quantity)
    if qty <= QTY_ZERO:
        raise ValueError("Stock-in quantity must be greater than zero.")

    inv_item, _ = prepare_inventory_profile_for_product(
        product_id=int(product_id),
        actor=performed_by,
        stock_tracking_enabled=True,
    )
    today = timezone.localdate()
    resolved_cost = _money(unit_cost) if unit_cost not in (None, "") else MONEY_ZERO
    if resolved_cost <= MONEY_ZERO:
        resolved_cost, _ = _resolve_b2b_unit_cost(inv_item.product, inv_item, as_of_date=today)
    if resolved_cost <= MONEY_ZERO:
        raise ValueError(
            "Positive unit cost is required for inventory valuation when adding stock."
        )

    loc = None
    if stock_location_id:
        loc = StockLocation.objects.filter(pk=int(stock_location_id), is_active=True).first()
    if loc is None:
        loc = inv_item.default_stock_location
    if loc is None:
        loc = (
            StockLocation.objects.filter(is_active=True, is_default_receiving_location=True).first()
            or StockLocation.objects.filter(is_active=True).order_by("id").first()
        )
    if loc is None:
        raise ValueError("No active stock location exists. Configure a Warehouse / Stock Location first.")

    if _money(inv_item.standard_unit_cost) <= MONEY_ZERO:
        inv_item.standard_unit_cost = resolved_cost
        inv_item.save(update_fields=["standard_unit_cost", "updated_at"])

    clean_notes = (notes or "").strip() or f"Quick B2B stock-in for {inv_item.product.product_code}"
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
        notes=clean_notes,
    )
    approve_stock_adjustment(stock_adjustment_id=adjustment.id, approved_by=performed_by)
    post_stock_adjustment(stock_adjustment_id=adjustment.id, posted_by=performed_by)
    inv_item.refresh_from_db()
    inv_item._physical_stock_cache = None
    inv_item._reserved_stock_cache = None
    return {
        "product_id": inv_item.product_id,
        "inventory_item_id": inv_item.id,
        "stock_adjustment_id": adjustment.id,
        "adjustment_no": adjustment.adjustment_no,
        "stock_location_id": loc.id,
        "stock_location_name": loc.name,
        "added_quantity": f"{qty:.3f}",
        "unit_cost": f"{resolved_cost:.2f}",
        "new_on_hand": f"{_qty(inv_item.current_stock_quantity()):.3f}",
        "new_available": f"{_qty(inv_item.available_qty()):.3f}",
    }
