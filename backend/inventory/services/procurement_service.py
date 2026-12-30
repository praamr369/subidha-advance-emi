from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from accounting.services.bridge_posting_service import post_bridge_entry
from accounting.services.operational_accounts_service import ensure_phase3_system_accounts
from accounting.models import VendorLedgerEntry
from inventory.models import (
    GoodsReceipt,
    GoodsReceiptStatus,
    StockMovementType,
    VendorBill,
    VendorBillLine,
    VendorBillStatus,
    VendorPayment,
    VendorPaymentStatus,
    PurchaseOrder,
    PurchaseOrderLine,
    PurchaseOrderStatus,
    PurchaseRequest,
    PurchaseRequestLine,
    PurchaseRequestStatus,
    GoodsReceiptLine,
)
from inventory.services.audit_service import log_inventory_event
from inventory.services.purchase_need_reconciliation_service import (
    reconcile_direct_sale_needs_after_inventory_in,
)
from inventory.services.stock_service import create_stock_ledger_entry
from subscriptions.models import AuditLog


def _money(value) -> Decimal:
    return Decimal(str(value or "0.00")).quantize(Decimal("0.01"))


def _vendor_ledger_balance(vendor_id: int) -> Decimal:
    row = VendorLedgerEntry.objects.filter(vendor_id=vendor_id).order_by("-posted_at", "-id").first()
    return _money(row.balance_after if row else Decimal("0.00"))


def _create_vendor_ledger_entry(*, vendor_id: int, entry_type: str, source_type: str, source_id: int, source_reference: str, debit: Decimal = Decimal("0.00"), credit: Decimal = Decimal("0.00"), posted_by=None, notes: str = ""):
    previous = _vendor_ledger_balance(vendor_id)
    debit_m = _money(debit)
    credit_m = _money(credit)
    balance_after = _money(previous + debit_m - credit_m)
    VendorLedgerEntry.objects.create(
        vendor_id=vendor_id,
        entry_type=entry_type,
        source_type=source_type,
        source_id=source_id,
        source_reference=source_reference,
        debit=debit_m,
        credit=credit_m,
        balance_after=balance_after,
        created_by=posted_by,
        notes=(notes or "").strip(),
    )


@transaction.atomic
def approve_purchase_request(*, purchase_request_id: int, performed_by=None):
    """Approve a DRAFT purchase request. Idempotent if already APPROVED."""
    pr = PurchaseRequest.objects.select_for_update(of=("self",)).get(pk=purchase_request_id)
    if pr.status == PurchaseRequestStatus.APPROVED:
        return pr, False
    if pr.status != PurchaseRequestStatus.DRAFT:
        raise ValueError(f"Only DRAFT purchase requests can be approved (current status: {pr.status}).")
    pr.status = PurchaseRequestStatus.APPROVED
    pr.save(update_fields=["status", "updated_at"])
    log_inventory_event(
        action_type=AuditLog.ActionType.PURCHASE_ORDER_CANCELLED,  # reuse closest available action type
        instance=pr,
        performed_by=performed_by,
        event="PURCHASE_REQUEST_APPROVED",
        metadata={"purchase_request_id": pr.id, "request_no": pr.request_no},
    )
    return pr, True


@transaction.atomic
def convert_purchase_request_to_po(*, purchase_request_id: int, performed_by=None, po_date=None, expected_date=None):
    """Convert an APPROVED (or DRAFT) purchase request into a Purchase Order.

    Copies lines from the request to the PO, sets status to PARTIALLY_ORDERED,
    and marks the request as ORDERED.
    """
    from django.utils import timezone as _tz

    pr = (
        PurchaseRequest.objects.select_for_update(of=("self",))
        .select_related("vendor", "stock_location", "branch")
        .prefetch_related("lines", "lines__inventory_item")
        .get(pk=purchase_request_id)
    )
    if pr.status == PurchaseRequestStatus.ORDERED:
        raise ValueError("Purchase request has already been converted to a purchase order.")
    if pr.status == PurchaseRequestStatus.CANCELLED:
        raise ValueError("Cancelled purchase requests cannot be converted.")
    if pr.vendor_id is None:
        raise ValueError("A vendor must be assigned to the purchase request before converting to a PO.")
    if not pr.lines.exists():
        raise ValueError("Purchase request has no lines to convert.")

    today = (_tz.now().date() if po_date is None else po_date)

    po = PurchaseOrder.objects.create(
        po_date=today,
        vendor=pr.vendor,
        status=PurchaseOrderStatus.DRAFT,
        expected_date=expected_date,
        branch=pr.branch,
        stock_location=pr.stock_location,
        notes=f"Converted from purchase request {pr.request_no}.",
    )

    for line in pr.lines.all():
        PurchaseOrderLine.objects.create(
            purchase_order=po,
            inventory_item=line.inventory_item,
            description=line.notes or "",
            quantity=line.quantity_requested,
            unit_cost=line.inventory_item.standard_unit_cost or Decimal("0.00"),
            tax_amount=Decimal("0.00"),
        )

    pr.status = PurchaseRequestStatus.ORDERED
    pr.save(update_fields=["status", "updated_at"])

    po_product_ids = {
        line.inventory_item.product_id
        for line in pr.lines.all()
        if line.inventory_item_id and line.inventory_item.product_id
    }
    if po.vendor_id and po_product_ids:
        from accounting.services.vendor_catalog_intelligence_service import (
            sync_vendor_catalog_from_purchases,
        )

        sync_vendor_catalog_from_purchases(
            vendor_id=po.vendor_id,
            product_ids=po_product_ids,
        )

    log_inventory_event(
        action_type=AuditLog.ActionType.PURCHASE_ORDER_CANCELLED,  # reuse closest available action type
        instance=pr,
        performed_by=performed_by,
        event="PURCHASE_REQUEST_CONVERTED_TO_PO",
        metadata={
            "purchase_request_id": pr.id,
            "request_no": pr.request_no,
            "purchase_order_id": po.id,
            "po_no": po.po_no,
        },
    )
    return po, pr


@transaction.atomic
def cancel_purchase_order(*, purchase_order_id: int, performed_by=None):
    purchase_order = PurchaseOrder.objects.select_for_update(of=("self",)).get(pk=purchase_order_id)
    if purchase_order.status == PurchaseOrderStatus.CANCELLED:
        return purchase_order, False
    if purchase_order.status != PurchaseOrderStatus.DRAFT:
        raise ValueError("Only draft purchase orders can be cancelled.")
    purchase_order.status = PurchaseOrderStatus.CANCELLED
    purchase_order.save(update_fields=["status", "updated_at"])
    cancelled_product_ids = {
        line.inventory_item.product_id
        for line in purchase_order.lines.select_related("inventory_item").all()
        if line.inventory_item_id and line.inventory_item.product_id
    }
    if purchase_order.vendor_id and cancelled_product_ids:
        from accounting.services.vendor_catalog_intelligence_service import (
            sync_vendor_catalog_from_purchases,
        )

        sync_vendor_catalog_from_purchases(
            vendor_id=purchase_order.vendor_id,
            product_ids=cancelled_product_ids,
        )
    log_inventory_event(
        action_type=AuditLog.ActionType.PURCHASE_ORDER_CANCELLED,
        instance=purchase_order,
        performed_by=performed_by,
        event="PURCHASE_ORDER_CANCELLED",
        metadata={"purchase_order_id": purchase_order.id, "po_no": purchase_order.po_no},
    )
    return purchase_order, True


@transaction.atomic
def post_goods_receipt(*, goods_receipt_id: int, posted_by=None):
    receipt = (
        GoodsReceipt.objects.select_for_update(of=("self",))
        .select_related("purchase_order", "purchase_order__vendor", "stock_location")
        .prefetch_related("lines", "lines__inventory_item")
        .get(pk=goods_receipt_id)
    )
    if receipt.status == GoodsReceiptStatus.RECEIVED:
        return receipt, False
    if receipt.status != GoodsReceiptStatus.DRAFT:
        raise ValueError("Only draft goods receipts can be posted.")

    created_count = 0
    existing_count = 0
    po_line_qty = {line.id: Decimal(str(line.quantity or "0.000")) for line in receipt.purchase_order.lines.all()}
    posted_receipts = receipt.purchase_order.receipts.exclude(status=GoodsReceiptStatus.CANCELLED)
    prior_received_by_line: dict[int, Decimal] = {}
    for row in posted_receipts.exclude(pk=receipt.pk).values("lines__purchase_order_line_id").annotate(total=Sum("lines__quantity_received")):
        line_id = row.get("lines__purchase_order_line_id")
        if line_id:
            prior_received_by_line[int(line_id)] = Decimal(str(row.get("total") or "0.000"))
    for line in receipt.lines.all():
        if line.purchase_order_line_id and line.purchase_order_line_id in po_line_qty:
            already = prior_received_by_line.get(line.purchase_order_line_id, Decimal("0.000"))
            ordered = po_line_qty[line.purchase_order_line_id]
            after = already + Decimal(str(line.quantity_received or "0.000"))
            if after > ordered and not receipt.allow_over_receive:
                raise ValueError(
                    f"Over-receive blocked for PO line {line.purchase_order_line_id}. Ordered {ordered}, received would become {after}."
                )
        from inventory.models import InventoryLotSourceType
        from inventory.services.stock_service import (
            create_inventory_lot_for_inbound,
            sync_inventory_item_cost_on_receipt,
        )
        line_cost = line.unit_cost
        if (line_cost is None or Decimal(str(line_cost)) <= Decimal("0.00")) and line.purchase_order_line_id:
            line_cost = line.purchase_order_line.unit_cost
        resolved_loc = receipt.stock_location or line.inventory_item.default_stock_location
        lot, _ = create_inventory_lot_for_inbound(
            inventory_item=line.inventory_item,
            stock_location=resolved_loc,
            quantity_in=line.quantity_received,
            unit_cost=line_cost or Decimal("0.00"),
            received_date=receipt.receipt_date,
            source_type=InventoryLotSourceType.VENDOR_PURCHASE,
            vendor=receipt.purchase_order.vendor if receipt.purchase_order_id else None,
            source_model="GoodsReceiptLine",
            source_id=f"{receipt.id}:{line.id}",
            document_no=receipt.receipt_no,
            lot_code=getattr(line, "lot_code", ""),
            line_id=line.id,
            notes=f"GRN {receipt.receipt_no}",
            created_by=posted_by,
        )
        _, created = create_stock_ledger_entry(
            inventory_item=line.inventory_item,
            movement_type=StockMovementType.PURCHASE_IN,
            movement_date=receipt.receipt_date,
            stock_location=resolved_loc,
            inventory_lot=lot,
            quantity_in=line.quantity_received,
            reference_model="GoodsReceiptLine",
            reference_id=f"{receipt.id}:{line.id}",
            notes=receipt.receipt_no,
            posted_by=posted_by,
        )
        created_count += 1 if created else 0
        existing_count += 0 if created else 1
        sync_inventory_item_cost_on_receipt(line.inventory_item, line_cost)

    total_ordered = sum((line.quantity for line in receipt.purchase_order.lines.all()), Decimal("0.000"))
    total_received = sum(
        (
            qty
            for qty in receipt.purchase_order.receipts.exclude(status=GoodsReceiptStatus.CANCELLED).values_list(
                "lines__quantity_received", flat=True
            )
            if qty is not None
        ),
        Decimal("0.000"),
    )
    receipt.purchase_order.status = (
        PurchaseOrderStatus.RECEIVED if total_received >= total_ordered else PurchaseOrderStatus.PARTIALLY_RECEIVED
    )
    receipt.purchase_order.save(update_fields=["status", "updated_at"])

    receipt.status = GoodsReceiptStatus.RECEIVED
    receipt.posted_at = timezone.now()
    receipt.posted_by = posted_by
    receipt.save(update_fields=["status", "posted_at", "posted_by", "updated_at"])
    log_inventory_event(
        action_type=AuditLog.ActionType.GOODS_RECEIPT_POSTED,
        instance=receipt,
        performed_by=posted_by,
        event="GOODS_RECEIPT_POSTED",
        metadata={
            "goods_receipt_id": receipt.id,
            "receipt_no": receipt.receipt_no,
            "purchase_order_id": receipt.purchase_order_id,
            "created_stock_entries": created_count,
            "existing_stock_entries": existing_count,
        },
    )
    gr_product_ids = {
        line.inventory_item.product_id
        for line in receipt.lines.all()
        if line.inventory_item_id and line.inventory_item.product_id
    }
    reconcile_direct_sale_needs_after_inventory_in(
        product_ids=gr_product_ids,
        actor=posted_by,
    )
    if receipt.purchase_order_id and receipt.purchase_order.vendor_id and gr_product_ids:
        from accounting.services.vendor_catalog_intelligence_service import (
            sync_vendor_catalog_from_purchases,
        )

        sync_vendor_catalog_from_purchases(
            vendor_id=receipt.purchase_order.vendor_id,
            product_ids=gr_product_ids,
        )

    try:
        from subscriptions.services.operational_notification_service import (
            schedule_goods_receipt_notification,
        )

        schedule_goods_receipt_notification(
            receipt_id=receipt.id,
            receipt_no=receipt.receipt_no,
            vendor_name=receipt.purchase_order.vendor.name if receipt.purchase_order and receipt.purchase_order.vendor else "Vendor",
            po_no=receipt.purchase_order.po_no if receipt.purchase_order else None,
            items_count=receipt.lines.count(),
        )
    except Exception:
        pass

    return receipt, True


@transaction.atomic
def post_vendor_bill(*, vendor_bill_id: int, posted_by=None):
    bill = (
        VendorBill.objects.select_for_update(of=("self",))
        .select_related("vendor", "finance_account", "finance_account__chart_account")
        .prefetch_related("lines", "lines__inventory_item")
        .get(pk=vendor_bill_id)
    )
    if bill.status == VendorBillStatus.POSTED and bill.posted_journal_entry_id:
        return bill, False
    if bill.status != VendorBillStatus.DRAFT:
        raise ValueError("Only draft vendor bills can be posted.")

    accounts = ensure_phase3_system_accounts()
    inventory_total = Decimal("0.00")
    expense_total = Decimal("0.00")
    tax_total = Decimal("0.00")
    for line in bill.lines.all():
        taxable_value = _money(line.taxable_value)
        if line.inventory_item_id and line.inventory_item.stock_tracking_enabled:
            inventory_total += taxable_value
        else:
            expense_total += taxable_value
        tax_total += _money(line.tax_amount)

    payable_account = accounts["ACCOUNTS_PAYABLE"]
    journal_lines = []
    if inventory_total > 0:
        journal_lines.append(
            {
                "chart_account": accounts["INVENTORY_ASSET"],
                "description": bill.bill_no,
                "debit_amount": inventory_total,
                "credit_amount": Decimal("0.00"),
            }
        )
    if expense_total > 0:
        journal_lines.append(
            {
                "chart_account": accounts["PURCHASE_EXPENSE"],
                "description": bill.bill_no,
                "debit_amount": expense_total,
                "credit_amount": Decimal("0.00"),
            }
        )
    if tax_total > 0:
        journal_lines.append(
            {
                "chart_account": accounts["INPUT_GST"],
                "description": f"Input GST {bill.bill_no}",
                "debit_amount": tax_total,
                "credit_amount": Decimal("0.00"),
            }
        )
    journal_lines.append(
        {
            "chart_account": payable_account,
            "description": bill.bill_no,
            "debit_amount": Decimal("0.00"),
            "credit_amount": _money(bill.grand_total),
        }
    )

    journal_entry, _ = post_bridge_entry(
        source_instance=bill,
        purpose="VENDOR_BILL",
        entry_date=bill.bill_date,
        memo=f"Vendor bill {bill.bill_no}",
        lines=journal_lines,
        voucher_type="VENDOR_BILL",
        source_type="VENDOR_BILL",
        source_reference=bill.bill_no,
        posted_by=posted_by,
    )
    bill.posted_journal_entry = journal_entry
    bill.status = VendorBillStatus.POSTED
    bill.save(update_fields=["posted_journal_entry", "status", "updated_at"])

    # Feature: Auto-generate PO and GR for legacy Vendor Bills (for goods lines only)
    goods_lines = [line for line in bill.lines.all() if line.inventory_item_id]
    if not bill.purchase_order_id and not bill.goods_receipt_id and goods_lines:
        # 1. Create Purchase Order
        po = PurchaseOrder.objects.create(
            po_no=f"PO-AUTO-{bill.bill_no}",
            po_date=bill.bill_date,
            vendor=bill.vendor,
            status=PurchaseOrderStatus.BILLED,
            expected_date=bill.bill_date,
            notes=f"Auto-generated from standalone vendor bill {bill.bill_no}"
        )
        for line in goods_lines:
            PurchaseOrderLine.objects.create(
                purchase_order=po,
                inventory_item=line.inventory_item,
                description=line.description,
                quantity=line.quantity,
                unit_cost=line.unit_cost,
                tax_amount=line.tax_amount
            )
        # 2. Create Goods Receipt
        gr = GoodsReceipt.objects.create(
            receipt_no=f"GR-AUTO-{bill.bill_no}",
            receipt_date=bill.bill_date,
            purchase_order=po,
            status=GoodsReceiptStatus.RECEIVED,
            notes=f"Auto-generated from standalone vendor bill {bill.bill_no}",
            posted_at=timezone.now(),
            posted_by=posted_by,
            allow_over_receive=True,
            stock_location=bill.stock_location
        )
        for line in po.lines.all():
            GoodsReceiptLine.objects.create(
                goods_receipt=gr,
                purchase_order_line=line,
                inventory_item=line.inventory_item,
                quantity_received=line.quantity,
                unit_cost=line.unit_cost
            )
        # 3. Post Goods Receipt to correctly record physical stock and reconcile
        # We manually call post_goods_receipt but first set GR status to DRAFT so it runs, then we set it to RECEIVED
        gr.status = GoodsReceiptStatus.DRAFT
        gr.save(update_fields=["status"])
        post_goods_receipt(goods_receipt_id=gr.id, posted_by=posted_by)
        
        # 4. Link PO and GR to the Vendor Bill
        bill.purchase_order = po
        bill.goods_receipt = gr
        bill.save(update_fields=["purchase_order", "goods_receipt"])

    if bill.purchase_order_id:
        bill.purchase_order.status = PurchaseOrderStatus.BILLED
        bill.purchase_order.save(update_fields=["status", "updated_at"])
    from inventory.services.stock_service import sync_inventory_item_cost_on_receipt
    for line in bill.lines.all():
        if line.inventory_item_id:
            sync_inventory_item_cost_on_receipt(line.inventory_item, line.unit_cost)
    log_inventory_event(
        action_type=AuditLog.ActionType.VENDOR_BILL_POSTED,
        instance=bill,
        performed_by=posted_by,
        event="VENDOR_BILL_POSTED",
        metadata={"vendor_bill_id": bill.id, "bill_no": bill.bill_no, "journal_entry_id": journal_entry.id},
    )
    _create_vendor_ledger_entry(
        vendor_id=bill.vendor_id,
        entry_type="PURCHASE_BILL",
        source_type="VENDOR_BILL",
        source_id=bill.id,
        source_reference=bill.bill_no,
        debit=_money(bill.grand_total),
        posted_by=posted_by,
        notes=f"Vendor bill posted via journal {journal_entry.entry_no}.",
    )
    vb_product_ids = {
        line.inventory_item.product_id
        for line in bill.lines.all()
        if line.inventory_item_id and line.inventory_item.product_id
    }
    if bill.vendor_id and vb_product_ids:
        from accounting.services.vendor_catalog_intelligence_service import (
            sync_vendor_catalog_from_purchases,
        )

        sync_vendor_catalog_from_purchases(
            vendor_id=bill.vendor_id,
            product_ids=vb_product_ids,
        )
    try:
        from subscriptions.services.operational_notification_service import (
            schedule_vendor_bill_notification,
        )

        schedule_vendor_bill_notification(
            bill_id=bill.id,
            vendor_name=bill.vendor.name if bill.vendor else "Vendor",
            amount=str(bill.grand_total),
        )
    except Exception:
        pass
    return bill, True


@transaction.atomic
def post_vendor_payment(*, vendor_payment_id: int, posted_by=None):
    payment = VendorPayment.objects.select_for_update(of=("self",)).select_related(
        "finance_account", "finance_account__chart_account", "vendor", "vendor_bill"
    ).get(pk=vendor_payment_id)
    if payment.status == VendorPaymentStatus.POSTED and payment.posted_journal_entry_id:
        return payment, False
    if payment.status != VendorPaymentStatus.DRAFT:
        raise ValueError("Only draft vendor payments can be posted.")
    if not payment.finance_account.is_active:
        raise ValueError("Inactive finance accounts cannot be used for vendor payments.")
    if not payment.finance_account.is_real_settlement_account:
        raise ValueError("Vendor payments require a real cash, bank, UPI, or gateway finance account.")
    if payment.vendor_bill_id:
        if payment.vendor_bill.vendor_id != payment.vendor_id:
            raise ValueError("Selected vendor bill does not belong to the payment vendor.")
        if payment.vendor_bill.status != VendorBillStatus.POSTED:
            raise ValueError("Only posted vendor bills can be paid.")
        prior_paid = VendorPayment.objects.filter(
            vendor_bill_id=payment.vendor_bill_id,
            status=VendorPaymentStatus.POSTED,
        ).aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
        bill_total = _money(payment.vendor_bill.grand_total)
        if _money(prior_paid) + _money(payment.amount) > bill_total:
            raise ValueError("Vendor payment exceeds linked vendor bill outstanding amount.")

    accounts = ensure_phase3_system_accounts()
    journal_entry, _ = post_bridge_entry(
        source_instance=payment,
        purpose="VENDOR_PAYMENT",
        entry_date=payment.payment_date,
        memo=f"Vendor payment {payment.payment_no}",
        lines=[
            {
                "chart_account": accounts["ACCOUNTS_PAYABLE"],
                "description": payment.vendor.name,
                "debit_amount": payment.amount,
                "credit_amount": Decimal("0.00"),
            },
            {
                "chart_account": payment.finance_account.chart_account,
                "description": payment.payment_no,
                "debit_amount": Decimal("0.00"),
                "credit_amount": payment.amount,
            },
        ],
        voucher_type="VENDOR_PAYMENT",
        source_type="VENDOR_PAYMENT",
        source_reference=payment.payment_no,
        posted_by=posted_by,
    )
    payment.posted_journal_entry = journal_entry
    payment.status = VendorPaymentStatus.POSTED
    payment.save(update_fields=["posted_journal_entry", "status", "updated_at"])
    log_inventory_event(
        action_type=AuditLog.ActionType.VENDOR_PAYMENT_POSTED,
        instance=payment,
        performed_by=posted_by,
        event="VENDOR_PAYMENT_POSTED",
        metadata={"vendor_payment_id": payment.id, "payment_no": payment.payment_no},
    )
    _create_vendor_ledger_entry(
        vendor_id=payment.vendor_id,
        entry_type="PAYMENT_TO_VENDOR",
        source_type="VENDOR_PAYMENT",
        source_id=payment.id,
        source_reference=payment.payment_no,
        credit=_money(payment.amount),
        posted_by=posted_by,
        notes=f"Vendor payment posted via journal {journal_entry.entry_no}.",
    )
    try:
        from subscriptions.services.operational_notification_service import (
            schedule_vendor_payment_notification,
        )

        schedule_vendor_payment_notification(
            payment_id=payment.id,
            payment_no=payment.payment_no,
            vendor_name=payment.vendor.name if payment.vendor else "Vendor",
            amount_str=str(payment.amount),
            bill_no=payment.vendor_bill.bill_no if payment.vendor_bill else None,
        )
    except Exception:
        pass
    return payment, True


def build_purchase_pipeline_summary(*, branch_id: int | None = None) -> dict:
    """Live procure-to-pay pipeline rollup for the Purchases command center.

    Every stage of the chain (request → order → receipt → bill → payment) is
    aggregated with both counts and the operationally meaningful bottleneck
    metrics: purchase orders still awaiting goods, goods receipts not yet
    billed, and posted bills not fully paid (outstanding vendor payable).
    """
    from django.db.models import Count, F, Q

    def _scope(qs):
        if branch_id:
            return qs.filter(branch_id=branch_id)
        return qs

    ZERO = Decimal("0.00")

    # --- Purchase requests -------------------------------------------------
    pr_qs = _scope(PurchaseRequest.objects.all())
    pr_open = pr_qs.filter(
        status__in=[
            PurchaseRequestStatus.DRAFT,
            PurchaseRequestStatus.APPROVED,
            PurchaseRequestStatus.PARTIALLY_ORDERED,
        ]
    ).count()

    # --- Purchase orders ---------------------------------------------------
    po_qs = _scope(PurchaseOrder.objects.all())
    po_status_counts = {
        row["status"]: row["c"]
        for row in po_qs.values("status").annotate(c=Count("id"))
    }
    awaiting_statuses = [
        PurchaseOrderStatus.SENT,
        PurchaseOrderStatus.PARTIALLY_RECEIVED,
    ]
    po_awaiting_receipt = sum(po_status_counts.get(s, 0) for s in awaiting_statuses)
    # Committed value of not-yet-closed POs (open = anything not received/billed/cancelled).
    open_po_value = (
        PurchaseOrderLine.objects.filter(
            purchase_order__in=po_qs.filter(
                status__in=[
                    PurchaseOrderStatus.DRAFT,
                    PurchaseOrderStatus.SENT,
                    PurchaseOrderStatus.PARTIALLY_RECEIVED,
                ]
            )
        )
        .aggregate(total=Sum(F("quantity") * F("unit_cost") + F("tax_amount")))["total"]
        or ZERO
    )

    # --- Goods receipts ----------------------------------------------------
    gr_qs = _scope(GoodsReceipt.objects.all())
    gr_received = gr_qs.filter(status=GoodsReceiptStatus.RECEIVED).count()
    # Received but not yet billed — the GRN→Bill bottleneck.
    unbilled_receipts_qs = gr_qs.filter(
        status=GoodsReceiptStatus.RECEIVED, vendor_bills__isnull=True
    )
    unbilled_receipts = unbilled_receipts_qs.count()

    # --- Vendor bills ------------------------------------------------------
    vb_qs = VendorBill.objects.all()
    from inventory.models import PurchaseBill
    from accounting.models import VendorSettlement
    
    pb_qs = PurchaseBill.objects.all()

    if branch_id:
        vb_qs = vb_qs.filter(
            Q(purchase_order__branch_id=branch_id) | Q(goods_receipt__branch_id=branch_id)
        )
        pb_qs = pb_qs.filter(branch_id=branch_id)
        
    bills_draft = vb_qs.filter(status=VendorBillStatus.DRAFT).count() + pb_qs.filter(status="DRAFT").count()
    
    posted_vbs = vb_qs.filter(status=VendorBillStatus.POSTED)
    posted_pbs = pb_qs.filter(status="POSTED")
    
    bills_posted_count = posted_vbs.count() + posted_pbs.count()
    
    vb_val = posted_vbs.aggregate(total=Sum("grand_total"))["total"] or ZERO
    pb_val = posted_pbs.aggregate(total=Sum("grand_total"))["total"] or ZERO
    bills_posted_value = vb_val + pb_val

    # --- Vendor payments (outstanding payable) -----------------------------
    vp_val = (
        VendorPayment.objects.filter(
            status=VendorPaymentStatus.POSTED,
            vendor_bill__in=posted_vbs,
        ).aggregate(total=Sum("amount"))["total"]
        or ZERO
    )
    
    vs_qs = VendorSettlement.objects.filter(status="POSTED")
    if branch_id:
        vs_qs = vs_qs.filter(branch_id=branch_id)
    vs_val = vs_qs.aggregate(total=Sum("amount"))["total"] or ZERO
    
    payments_posted_value = vp_val + vs_val
    
    outstanding_payable = bills_posted_value - payments_posted_value
    if outstanding_payable < ZERO:
        outstanding_payable = ZERO

    return {
        "purchase_requests": {"open": pr_open, "total": pr_qs.count()},
        "purchase_orders": {
            "total": po_qs.count(),
            "draft": po_status_counts.get(PurchaseOrderStatus.DRAFT, 0),
            "sent": po_status_counts.get(PurchaseOrderStatus.SENT, 0),
            "partially_received": po_status_counts.get(
                PurchaseOrderStatus.PARTIALLY_RECEIVED, 0
            ),
            "received": po_status_counts.get(PurchaseOrderStatus.RECEIVED, 0),
            "billed": po_status_counts.get(PurchaseOrderStatus.BILLED, 0),
            "awaiting_receipt": po_awaiting_receipt,
            "open_value": str(_money(open_po_value)),
        },
        "goods_receipts": {
            "received": gr_received,
            "unbilled": unbilled_receipts,
        },
        "vendor_bills": {
            "draft": bills_draft,
            "posted": bills_posted_count,
            "posted_value": str(_money(bills_posted_value)),
        },
        "vendor_payments": {
            "paid_value": str(_money(payments_posted_value)),
            "outstanding_payable": str(_money(outstanding_payable)),
        },
    }
