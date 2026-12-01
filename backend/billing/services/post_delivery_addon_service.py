"""Permissioned service to add forgotten items (e.g. Commercial Ply) after
invoice finalization and/or physical delivery without corrupting posted ledgers.
"""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from django.db import transaction
from django.utils import timezone

from billing.models import (
    BillingDebitNote,
    BillingDebitNoteLine,
    BillingDocumentStatus,
    BillingInvoice,
    BillingInvoiceLine,
    DirectSale,
    DirectSaleLine,
    DirectSaleStatus,
)
from billing.services.billing_service import (
    _ensure_debit_sequence,
    _resolve_line_inventory_item,
    approve_billing_debit_note,
    post_billing_debit_note,
)
from inventory.models import InventoryItem
from inventory.services.stock_service import post_invoice_stock_movements
from products_core.models import Product, ProductItemType
from subscriptions.models import AuditLog, BusinessEventType
from subscriptions.services.audit_service import log_audit
from subscriptions.services.business_event_service import append_business_event

MONEY_ZERO = Decimal("0.00")
QTY_ZERO = Decimal("0.000")

INACTIVE_SALE_STATUSES = {
    DirectSaleStatus.CANCELLED,
    DirectSaleStatus.CANCELLED_PRE_INVOICE,
    DirectSaleStatus.CANCELLED_AFTER_DELIVERY,
    DirectSaleStatus.REVERSED_POST_INVOICE,
    DirectSaleStatus.RETURNED,
    DirectSaleStatus.EXCHANGED_CLOSED,
    DirectSaleStatus.ARCHIVED,
}

INACTIVE_INVOICE_STATUSES = {
    BillingDocumentStatus.CANCELLED,
    BillingDocumentStatus.VOID,
}


def _money(value: Any) -> Decimal:
    return Decimal(str(value or "0.00")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _qty(value: Any) -> Decimal:
    return Decimal(str(value or "0.000")).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)


def _resolve_sale_and_invoice(
    *,
    direct_sale_id: int | None,
    billing_invoice_id: int | None,
) -> tuple[DirectSale | None, BillingInvoice]:
    sale: DirectSale | None = None
    invoice: BillingInvoice | None = None

    if direct_sale_id is not None:
        DirectSale.objects.select_for_update(of=("self",)).get(pk=direct_sale_id)
        sale = DirectSale.objects.select_related("customer", "branch", "finance_account").get(
            pk=direct_sale_id
        )
        invoice = (
            BillingInvoice.objects.select_for_update(of=("self",))
            .filter(direct_sale_id=sale.id)
            .exclude(status__in=INACTIVE_INVOICE_STATUSES)
            .order_by("-id")
            .first()
        )
        if invoice is None:
            invoice = (
                BillingInvoice.objects.select_for_update(of=("self",))
                .filter(direct_sale_id=sale.id)
                .order_by("-id")
                .first()
            )
    elif billing_invoice_id is not None:
        BillingInvoice.objects.select_for_update(of=("self",)).get(pk=billing_invoice_id)
        invoice = BillingInvoice.objects.select_related(
            "direct_sale", "customer", "branch", "finance_account"
        ).get(pk=billing_invoice_id)
        if invoice.direct_sale_id:
            DirectSale.objects.select_for_update(of=("self",)).get(pk=invoice.direct_sale_id)
            sale = DirectSale.objects.select_related("customer", "branch", "finance_account").get(
                pk=invoice.direct_sale_id
            )
    else:
        raise ValueError("Either direct_sale_id or billing_invoice_id is required.")

    if invoice is None:
        raise ValueError("No billing invoice was found for this direct sale. Finalize the invoice first.")

    if sale is not None and (sale.status or "").strip().upper() in INACTIVE_SALE_STATUSES:
        raise ValueError("Cannot add items to a cancelled, reversed, or returned direct sale.")
    if (invoice.status or "").strip().upper() in INACTIVE_INVOICE_STATUSES:
        raise ValueError("Cannot add items to a cancelled or voided billing invoice.")

    if (invoice.status or "").strip().upper() == BillingDocumentStatus.DRAFT and (
        sale is None or (sale.status or "").strip().upper() == DirectSaleStatus.DRAFT
    ):
        raise ValueError("Draft sales can be edited directly before finalizing the invoice.")

    return sale, invoice


@transaction.atomic
def add_post_delivery_item_to_sale(
    *,
    direct_sale_id: int | None = None,
    billing_invoice_id: int | None = None,
    product_id: int,
    quantity=Decimal("1.000"),
    unit_price=None,
    discount_amount=MONEY_ZERO,
    description: str = "",
    is_accessory: bool | None = None,
    parent_line_id: int | None = None,
    deduct_stock: bool = True,
    reason: str = "",
    add_date=None,
    added_by=None,
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    """Add a forgotten product/accessory (e.g. Commercial Ply) after invoice finalization & delivery.

    - Adds a DirectSaleLine (if linked) and BillingInvoiceLine so documents & print show the item.
    - Deducts stock idempotently via `post_invoice_stock_movements` when `deduct_stock=True`.
    - When `line_total > 0`, posts an incremental `BillingDebitNote` (`stock_effect=False`)
      so Accounts Receivable / Revenue / Output GST stay balanced without mutating the
      original invoice journal entry, and increments `grand_total` + `balance_total` so
      any new balance can be collected cleanly.
    - When `line_total == 0` (included/complimentary forgotten ply/accessory), keeps totals at
      zero delta while deducting stock and recording full audit evidence.
    """
    sale, invoice = _resolve_sale_and_invoice(
        direct_sale_id=direct_sale_id,
        billing_invoice_id=billing_invoice_id,
    )

    cleaned_idem = (idempotency_key or "").strip()
    existing_snap = dict(invoice.tax_profile_snapshot) if isinstance(invoice.tax_profile_snapshot, dict) else {}
    existing_addons = list(existing_snap.get("post_delivery_addons") or [])
    if cleaned_idem:
        prior = next((entry for entry in existing_addons if entry.get("idempotency_key") == cleaned_idem), None)
        if prior is not None:
            prior_inv_line = BillingInvoiceLine.objects.filter(pk=prior.get("invoice_line_id")).first()
            prior_sale_line = DirectSaleLine.objects.filter(pk=prior.get("direct_sale_line_id")).first()
            return {
                "updated": False,
                "already_applied": True,
                "direct_sale": sale,
                "invoice": invoice,
                "direct_sale_line": prior_sale_line,
                "invoice_line": prior_inv_line,
                "debit_note": None,
                "stock_created_count": 0,
            }

    product = Product.objects.select_related("inventory_profile").get(pk=product_id)
    inventory_item = _resolve_line_inventory_item(product=product, inventory_item=None)

    qty = _qty(quantity)
    if qty <= QTY_ZERO:
        raise ValueError("Quantity must be greater than zero.")

    resolved_unit_price = _money(
        unit_price if unit_price is not None else (product.base_price or MONEY_ZERO)
    )
    if resolved_unit_price < MONEY_ZERO:
        raise ValueError("Unit price cannot be negative.")

    disc = _money(discount_amount)
    if disc < MONEY_ZERO:
        raise ValueError("Discount amount cannot be negative.")

    gross = (qty * resolved_unit_price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if disc > gross:
        raise ValueError("Discount cannot exceed line gross amount.")

    taxable = (gross - disc).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if (invoice.tax_mode or "NON_GST").upper() == "GST":
        gst_rate = Decimal(str(product.gst_rate or "0.00"))
        tax_amt = (taxable * gst_rate / Decimal("100")).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
        cgst = (tax_amt / Decimal("2")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        sgst = (tax_amt - cgst).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    else:
        gst_rate = None
        tax_amt = MONEY_ZERO
        cgst = MONEY_ZERO
        sgst = MONEY_ZERO
    igst = MONEY_ZERO
    line_total = (taxable + cgst + sgst + igst).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )

    resolved_desc = (description or "").strip() or product.name
    if is_accessory is None:
        resolved_is_acc = (product.item_type or "").upper() in {
            ProductItemType.ACCESSORY,
            ProductItemType.RAW_MATERIAL,
            ProductItemType.ADD_ON,
        }
    else:
        resolved_is_acc = bool(is_accessory)

    resolved_parent = None
    if parent_line_id and sale is not None:
        resolved_parent = DirectSaleLine.objects.filter(
            pk=parent_line_id, direct_sale=sale
        ).first()

    effective_date = add_date or timezone.localdate()
    cleaned_reason = (reason or "").strip() or f"Post-delivery item added: {resolved_desc}"
    actor_label = (
        getattr(added_by, "name", "")
        or getattr(added_by, "username", "")
        or getattr(added_by, "email", "")
        or "Admin"
    )

    sale_line: DirectSaleLine | None = None
    if sale is not None:
        sale_line = DirectSaleLine.objects.create(
            direct_sale=sale,
            product=product,
            inventory_item=inventory_item,
            description=resolved_desc,
            quantity=qty,
            unit_price=resolved_unit_price,
            discount_amount=disc,
            taxable_value=taxable,
            gst_rate=gst_rate,
            cgst_amount=cgst,
            sgst_amount=sgst,
            igst_amount=igst,
            line_total=line_total,
            hsn_sac_code=(product.hsn_sac_code or "").strip(),
            is_accessory=resolved_is_acc,
            parent_line=resolved_parent,
        )

    invoice_line = BillingInvoiceLine.objects.create(
        invoice=invoice,
        product=product,
        inventory_item=inventory_item,
        description=resolved_desc,
        quantity=qty,
        unit_price=resolved_unit_price,
        discount_amount=disc,
        taxable_value=taxable,
        gst_rate=gst_rate,
        cgst_amount=cgst,
        sgst_amount=sgst,
        igst_amount=igst,
        line_total=line_total,
        hsn_sac_code=(product.hsn_sac_code or "").strip(),
        tax_profile_snapshot={
            "post_delivery_addon": True,
            "reason": cleaned_reason,
            "added_by": actor_label,
            "added_date": effective_date.isoformat(),
        },
    )

    # Mark snapshot so bundled-accessory auto-sync won't accidentally double-deduct old lines
    inv_snap = dict(invoice.tax_profile_snapshot) if isinstance(invoice.tax_profile_snapshot, dict) else {}
    inv_addons = list(inv_snap.get("post_delivery_addons") or [])
    inv_addons.append(
        {
            "idempotency_key": cleaned_idem or None,
            "invoice_line_id": invoice_line.id,
            "direct_sale_line_id": sale_line.id if sale_line else None,
            "product_id": product.id,
            "product_code": product.product_code,
            "description": resolved_desc,
            "quantity": str(qty),
            "unit_price": str(resolved_unit_price),
            "line_total": str(line_total),
            "reason": cleaned_reason,
            "added_by": actor_label,
            "added_date": effective_date.isoformat(),
        }
    )
    inv_snap["post_delivery_addons"] = inv_addons
    inv_snap["accessories_configured"] = True

    if sale is not None:
        sale_snap = dict(sale.tax_profile_snapshot) if isinstance(sale.tax_profile_snapshot, dict) else {}
        sale_snap["accessories_configured"] = True
        sale_snap["post_delivery_addons"] = inv_addons
        sale.subtotal = _money(sale.subtotal) + gross
        sale.discount_total = _money(sale.discount_total) + disc
        sale.taxable_total = _money(sale.taxable_total) + taxable
        sale.tax_total = _money(sale.tax_total) + tax_amt
        sale.grand_total = _money(sale.grand_total) + line_total
        sale.balance_total = max(MONEY_ZERO, sale.grand_total - _money(sale.received_total))
        sale.tax_profile_snapshot = sale_snap
        sale.save(
            update_fields=[
                "subtotal",
                "discount_total",
                "taxable_total",
                "tax_total",
                "grand_total",
                "balance_total",
                "tax_profile_snapshot",
                "updated_at",
            ]
        )

    invoice.subtotal = _money(invoice.subtotal) + gross
    invoice.discount_total = _money(invoice.discount_total) + disc
    invoice.taxable_total = _money(invoice.taxable_total) + taxable
    invoice.tax_total = _money(invoice.tax_total) + tax_amt
    invoice.grand_total = _money(invoice.grand_total) + line_total
    invoice.balance_total = max(MONEY_ZERO, invoice.grand_total - _money(invoice.received_total))
    invoice.tax_profile_snapshot = inv_snap
    invoice.save(
        update_fields=[
            "subtotal",
            "discount_total",
            "taxable_total",
            "tax_total",
            "grand_total",
            "balance_total",
            "tax_profile_snapshot",
            "updated_at",
        ]
    )

    stock_result = {"created_count": 0, "existing_count": 0}
    if deduct_stock and invoice.status in {BillingDocumentStatus.APPROVED, BillingDocumentStatus.POSTED}:
        stock_result = post_invoice_stock_movements(invoice=invoice, posted_by=added_by)

    debit_note = None
    if line_total > MONEY_ZERO and invoice.status == BillingDocumentStatus.POSTED:
        debit_note = BillingDebitNote.objects.create(
            note_date=effective_date,
            doc_series=_ensure_debit_sequence(effective_date),
            original_invoice=invoice,
            reason=cleaned_reason,
            stock_effect=False,
            taxable_adjustment=taxable,
            tax_adjustment=tax_amt,
            total_adjustment=line_total,
        )
        BillingDebitNoteLine.objects.create(
            debit_note=debit_note,
            inventory_item=inventory_item,
            description=resolved_desc,
            quantity=qty,
            taxable_value=taxable,
            tax_amount=tax_amt,
            line_total=line_total,
        )
        debit_note, _ = approve_billing_debit_note(debit_note_id=debit_note.id, approved_by=added_by)
        debit_note, _ = post_billing_debit_note(debit_note_id=debit_note.id, posted_by=added_by)

    if sale is not None:
        from billing.services.direct_sale_delivery_bridge_service import sync_direct_sale_delivery_case

        sync_direct_sale_delivery_case(sale=sale, actor=added_by)

    audit_meta = {
        "event": "DIRECT_SALE_POST_DELIVERY_ITEM_ADDED",
        "direct_sale_id": sale.id if sale else None,
        "sale_no": sale.sale_no if sale else None,
        "billing_invoice_id": invoice.id,
        "document_no": invoice.document_no,
        "product_id": product.id,
        "product_code": product.product_code,
        "description": resolved_desc,
        "quantity": str(qty),
        "unit_price": str(resolved_unit_price),
        "line_total": str(line_total),
        "debit_note_id": debit_note.id if debit_note else None,
        "debit_note_no": debit_note.note_no if debit_note else None,
        "stock_created_count": stock_result.get("created_count", 0),
        "reason": cleaned_reason,
    }
    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=sale or invoice,
        performed_by=added_by,
        metadata=audit_meta,
    )
    append_business_event(
        event_type=BusinessEventType.DIRECT_SALE_CREATED if sale is None else BusinessEventType.DIRECT_SALE_PAYMENT_RECEIVED,
        source_module="billing.services.post_delivery_addon_service.add_post_delivery_item_to_sale",
        actor_user=added_by,
        customer=invoice.customer or (sale.customer if sale else None),
        payload=audit_meta,
        ledger_reference=invoice.document_no or (sale.sale_no if sale else f"INV-{invoice.id}"),
    )

    return {
        "updated": True,
        "direct_sale": sale,
        "invoice": invoice,
        "direct_sale_line": sale_line,
        "invoice_line": invoice_line,
        "debit_note": debit_note,
        "stock_created_count": stock_result.get("created_count", 0),
    }
