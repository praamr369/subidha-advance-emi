from __future__ import annotations

from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from django.db import transaction
from django.utils import timezone

from accounting.models import FinanceAccount, JournalEntryType, Vendor
from accounting.services.bridge_posting_service import post_bridge_entry
from accounting.services.document_sequence_service import DocumentType, allocate_document_number, legacy_financial_year_code
from accounting.services.finance_account_collection_guard import assert_finance_account_allowed_for_payment_collection
from accounting.services.gst_document_posting_service import ensure_document_sequence
from accounting.services.journal_posting_service import _log_accounting_event, create_journal_entry, post_journal_entry
from accounting.services.operational_accounts_service import ensure_phase3_system_accounts
from accounting.services.tax_guard_service import current_tax_mode, is_gst_registered_mode
from accounting.services.tax_profile_service import build_tax_profile_snapshot, get_active_business_tax_profile
from accounting.services.vendor_ledger_service import append_vendor_ledger_entry, get_vendor_outstanding
from billing.models import (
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
from inventory.models import InventoryItem, StockLocation, StockMovementType
from inventory.services.stock_service import create_stock_ledger_entry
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


def _ensure_b2b_sale_sequence(reference_date: date):
    return ensure_document_sequence(
        series_code="B2B_SALE",
        financial_year=legacy_financial_year_code(reference_date),
        prefix="B2B",
        padding=5,
    )


def _ensure_b2b_receipt_sequence(reference_date: date):
    return ensure_document_sequence(
        series_code="B2B_RCT",
        financial_year=legacy_financial_year_code(reference_date),
        prefix="B2BR",
        padding=5,
    )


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


def _compute_b2b_line_payloads(
    *,
    lines: list[dict],
    tax_mode: str,
    tax_calculation_mode: str,
    seller_state_code: str,
    buyer_state_code: str,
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
            product = Product.objects.select_related("inventory_profile").get(pk=int(product_id))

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
                "unit_price": unit_price,
                "discount_amount": discount_amount,
                "taxable_value": taxable_value,
                "gst_rate": gst_rate,
                "cgst_amount": cgst,
                "sgst_amount": sgst,
                "igst_amount": igst,
                "line_total": line_total,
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
    for p in line_payloads:
        subtotal += (p["quantity"] * p["unit_price"]).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        discount_total += p["discount_amount"]
        taxable_total += p["taxable_value"]
        cgst_total += p["cgst_amount"]
        sgst_total += p["sgst_amount"]
        igst_total += p["igst_amount"]
        grand_total += p["line_total"]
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
    }


def _replace_b2b_lines(*, sale: B2BVendorSale, line_payloads: list[dict]) -> None:
    sale.lines.all().delete()
    for p in line_payloads:
        B2BVendorSaleLine.objects.create(b2b_sale=sale, **p)


@transaction.atomic
def create_b2b_vendor_sale(*, payload: dict, created_by, auto_post: bool = False) -> B2BVendorSale:
    vendor = payload.get("vendor")
    if not isinstance(vendor, Vendor):
        vendor_id = payload.get("vendor_id")
        if not vendor_id:
            raise ValueError("Vendor is required for a B2B sale/transfer.")
        vendor = Vendor.objects.get(pk=int(vendor_id))

    sale_date = payload.get("sale_date") or timezone.localdate()
    due_date = payload.get("due_date")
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
    buyer_state_code = _resolve_vendor_state_code(vendor, payload.get("place_of_supply_state_code") or "")

    line_payloads = _compute_b2b_line_payloads(
        lines=payload.get("lines") or [],
        tax_mode=tax_mode,
        tax_calculation_mode=tax_calculation_mode,
        seller_state_code=seller_state_code,
        buyer_state_code=buyer_state_code,
    )
    totals = _rollup_b2b_totals(line_payloads)

    doc_series = _ensure_b2b_sale_sequence(sale_date)
    bill_no = allocate_document_number(DocumentType.B2B_VENDOR_SALE, sale_date)
    branch = payload.get("branch") or default_branch_for_model()
    stock_location = payload.get("stock_location")
    if stock_location is not None and not isinstance(stock_location, StockLocation):
        stock_location = StockLocation.objects.filter(pk=int(stock_location)).first()

    tax_snapshot = build_tax_profile_snapshot(on_date=sale_date)
    tax_snapshot["buyer_gstin"] = (vendor.gstin or "").strip().upper()
    tax_snapshot["buyer_state_code"] = buyer_state_code
    tax_snapshot["is_inter_state"] = bool(
        seller_state_code and buyer_state_code and seller_state_code != buyer_state_code
    )

    sale = B2BVendorSale.objects.create(
        bill_no=bill_no,
        sale_date=sale_date,
        due_date=due_date,
        financial_year=legacy_financial_year_code(sale_date),
        doc_series=doc_series,
        vendor=vendor,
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
        vendor_name_snapshot=(vendor.display_name or vendor.name or "")[:160],
        vendor_code_snapshot=(vendor.vendor_code or "")[:40],
        vendor_phone_snapshot=(vendor.phone or "")[:20],
        vendor_gstin_snapshot=(vendor.gstin or "")[:20],
        vendor_address_snapshot=_resolve_vendor_address_snapshot(vendor),
        vendor_state_code_snapshot=(vendor.state_code or buyer_state_code or "")[:5],
        place_of_supply_state_code=buyer_state_code[:5],
        tax_profile_snapshot=tax_snapshot,
        reference_no=(payload.get("reference_no") or "").strip()[:80],
        notes=(payload.get("notes") or "").strip(),
        terms=(payload.get("terms") or "").strip(),
        created_by=created_by if getattr(created_by, "is_authenticated", False) else None,
    )
    _replace_b2b_lines(sale=sale, line_payloads=line_payloads)

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=sale,
        performed_by=created_by,
        metadata={
            "event": "B2B_VENDOR_SALE_CREATED",
            "b2b_sale_id": sale.id,
            "bill_no": sale.bill_no,
            "vendor_id": vendor.id,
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
            record_b2b_vendor_payment(
                b2b_sale_id=sale.id,
                payment_date=initial_payment.get("payment_date") or sale_date,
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

    vendor = payload.get("vendor") or sale.vendor
    if not isinstance(vendor, Vendor):
        vendor = Vendor.objects.get(pk=int(vendor))

    sale_date = payload.get("sale_date") or sale.sale_date
    tax_mode = (payload.get("tax_mode") or sale.tax_mode).strip().upper()
    tax_calculation_mode = (payload.get("tax_calculation_mode") or sale.tax_calculation_mode).strip().upper()

    seller_profile = get_active_business_tax_profile(on_date=sale_date)
    seller_state_code = (seller_profile.state_code or "").strip().upper()
    buyer_state_code = _resolve_vendor_state_code(
        vendor,
        payload.get("place_of_supply_state_code") or sale.place_of_supply_state_code or "",
    )

    lines_input = payload.get("lines")
    if lines_input is not None:
        line_payloads = _compute_b2b_line_payloads(
            lines=lines_input,
            tax_mode=tax_mode,
            tax_calculation_mode=tax_calculation_mode,
            seller_state_code=seller_state_code,
            buyer_state_code=buyer_state_code,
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
        )

    totals = _rollup_b2b_totals(line_payloads)
    sale.vendor = vendor
    sale.sale_date = sale_date
    if "due_date" in payload:
        sale.due_date = payload.get("due_date")
    if "transaction_kind" in payload and payload.get("transaction_kind"):
        sale.transaction_kind = str(payload["transaction_kind"]).strip().upper()
    if "stock_location" in payload:
        sl = payload.get("stock_location")
        sale.stock_location = sl if isinstance(sl, StockLocation) else (StockLocation.objects.filter(pk=int(sl)).first() if sl else None)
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
    sale.vendor_name_snapshot = (vendor.display_name or vendor.name or "")[:160]
    sale.vendor_code_snapshot = (vendor.vendor_code or "")[:40]
    sale.vendor_phone_snapshot = (vendor.phone or "")[:20]
    sale.vendor_gstin_snapshot = (vendor.gstin or "")[:20]
    sale.vendor_address_snapshot = _resolve_vendor_address_snapshot(vendor)
    sale.vendor_state_code_snapshot = (vendor.state_code or buyer_state_code or "")[:5]
    sale.place_of_supply_state_code = buyer_state_code[:5]
    sale.save()

    _replace_b2b_lines(sale=sale, line_payloads=line_payloads)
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

    if current_tax_mode() == "GST_UNREGISTERED" and (
        (sale.tax_mode or "").upper() == BillingTaxMode.GST or _money(sale.tax_total) > MONEY_ZERO
    ):
        raise ValueError("GST B2B invoice posting is blocked while business tax mode is GST_UNREGISTERED.")

    # 1. Verify and deduct inventory stock for tracked items
    for line in sale.lines.all():
        inv_item = line.inventory_item
        if inv_item is None and line.product_id:
            inv_item = getattr(line.product, "inventory_profile", None)
        if inv_item is None or not inv_item.stock_tracking_enabled:
            continue
        if not allow_negative_stock:
            available = _qty(inv_item.current_stock_quantity())
            if available < line.quantity:
                raise ValueError(
                    f"Insufficient physical stock for '{line.description}' ({line.product_code_snapshot}): "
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

    # 2. Accounting Journal Entry (Dr AR, Cr Sales Revenue, Cr Output GST)
    accounts = ensure_phase3_system_accounts()
    tax_total = _money(sale.tax_total)
    journal_lines = [
        {
            "chart_account": accounts["ACCOUNTS_RECEIVABLE"],
            "description": f"{sale.bill_no} ({sale.vendor_name_snapshot})",
            "debit_amount": sale.grand_total,
            "credit_amount": MONEY_ZERO,
        },
        {
            "chart_account": accounts["SALES_REVENUE"],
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
            "transaction_kind": sale.transaction_kind,
            "tax_mode": sale.tax_mode,
        },
        posted_by=posted_by,
    )

    sale.posted_journal_entry = posted_journal
    sale.status = B2BVendorSaleStatus.POSTED
    sale.posted_by = posted_by if getattr(posted_by, "is_authenticated", False) else None
    sale.posted_at = timezone.now()
    sale.save(update_fields=["posted_journal_entry", "status", "posted_by", "posted_at", "updated_at"])

    # 3. Vendor Ledger Entry (credit reduces net payable / increases B2B receivable from vendor)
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
            "journal_entry_id": posted_journal.id,
            "grand_total": str(sale.grand_total),
        },
    )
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

    eff_date = payment_date or timezone.localdate()
    kind = (payment_kind or B2BVendorSalePaymentKind.RECEIPT).strip().upper()
    if kind not in {B2BVendorSalePaymentKind.RECEIPT, B2BVendorSalePaymentKind.PAYABLE_OFFSET}:
        raise ValueError("Unsupported B2B payment_kind.")

    accounts = ensure_phase3_system_accounts()
    finance_account = None
    if kind == B2BVendorSalePaymentKind.RECEIPT:
        if not finance_account_id:
            raise ValueError("Finance account is required for receiving payment.")
        finance_account = FinanceAccount.objects.select_related("chart_account").get(pk=int(finance_account_id))
        assert_finance_account_allowed_for_payment_collection(finance_account)
        debit_account = finance_account.chart_account
        resolved_method = (payment_method or finance_account.kind or "CASH").strip().upper()
    else:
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
        .select_related("vendor", "stock_location", "posted_journal_entry")
        .prefetch_related("lines", "lines__inventory_item", "lines__product", "posted_journal_entry__lines")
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

        # 2. Reverse accounting journal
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

        # 3. Vendor ledger reversal entry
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
    return sale, True
