"""
Stock Ledger Enterprise Service

StockLedger model fields (after restructure):
  movement_type      (not transaction_type)
  quantity_in        (inbound qty)
  quantity_out       (outbound qty)
  movement_date      (date of movement)
  inventory_item     FK → InventoryItem → product (Product)
  stock_location     FK → StockLocation
  reference_model    (not reference_type)
  reference_id
  warehouse_name     (denormalised string)
"""

from decimal import Decimal

from django.db.models import DecimalField, Q, Sum
from django.db.models.functions import Coalesce

from inventory.models import StockLedger
from inventory.services.valuation_service import compute_product_costing_summary

# Movement types that count as inbound / outbound for KPI summary
_INBOUND_TYPES = {
    "OPENING_BALANCE_IN", "PURCHASE_IN", "PURCHASE_RECEIVE",
    "EMI_RETURN_IN", "CUSTOMER_RETURN", "SALE_RETURN_IN",
    "RENT_RETURN_IN", "LEASE_RETURN_IN",
    "PRODUCTION_RETURN_IN", "PRODUCTION_RECEIPT_IN", "PRODUCTION_OUTPUT",
    "ADJUSTMENT_IN", "TRANSFER_IN", "MAINTENANCE_RELEASE",
    "QUALITY_RELEASE",
}
_OUTBOUND_TYPES = {
    "SALE_OUT", "EMI_DELIVERY_OUT", "DELIVERY_OUT",
    "RENT_HANDOVER_OUT", "LEASE_HANDOVER_OUT",
    "PRODUCTION_ISSUE_OUT", "PRODUCTION_CONSUME",
    "PURCHASE_RETURN_OUT", "VENDOR_RETURN", "ADJUSTMENT_OUT",
    "TRANSFER_OUT", "DAMAGE", "MAINTENANCE_HOLD", "QUALITY_HOLD",
}


def _base_qs():
    return StockLedger.objects.select_related(
        "inventory_item",
        "inventory_item__product",
        "stock_location",
    ).prefetch_related(
        "inventory_item__product__pim_variant__attribute_values__attribute"
    )


def _parse_leading_int(ref_id: str | None) -> int | None:
    """Extract the leading integer ID from reference_id formats like '5:12', '5-269', '22', '3:9:bundled:14'."""
    if not ref_id:
        return None
    raw = str(ref_id).strip()
    token = ""
    for ch in raw:
        if ch.isdigit():
            token += ch
        else:
            break
    if not token:
        return None
    try:
        return int(token)
    except (ValueError, TypeError):
        return None


def resolve_stock_ledger_references(rows) -> dict[int, dict[str, str | None]]:
    """Bulk-resolve clickable admin links and human document labels for StockLedger rows.

    Covers every source module: Direct Sale / Billing Invoices, B2B Wholesale Sales,
    Purchase Bills / Returns / Goods Receipts, RENT / LEASE / SFEMI Contracts & Deliveries,
    Return Inspections, Opening Stock, Stock Adjustments, Transfers, Production Jobs,
    Vendor Repair / Maintenance Orders, Credit / Debit Notes, and Repossessions.
    """
    row_list = list(rows)
    if not row_list:
        return {}

    invoice_ids: set[int] = set()
    direct_sale_ids: set[int] = set()
    direct_sale_return_ids: set[int] = set()
    b2b_sale_ids: set[int] = set()
    purchase_bill_ids: set[int] = set()
    purchase_return_ids: set[int] = set()
    goods_receipt_ids: set[int] = set()
    delivery_ids: set[int] = set()
    subscription_ids: set[int] = set()
    inspection_ids: set[int] = set()
    adjustment_ids: set[int] = set()
    transfer_ids: set[int] = set()
    issue_line_ids: set[int] = set()
    receipt_line_ids: set[int] = set()
    maint_order_ids: set[int] = set()
    maint_mat_ids: set[int] = set()
    credit_note_ids: set[int] = set()
    debit_note_ids: set[int] = set()
    repo_ids: set[int] = set()

    for row in row_list:
        rm = (row.reference_model or "").strip()
        rid = _parse_leading_int(row.reference_id)
        if rid is None:
            continue
        if rm in ("BillingInvoiceLine", "BillingInvoice"):
            invoice_ids.add(rid)
        elif rm in ("DirectSale", "DirectSaleLine"):
            direct_sale_ids.add(rid)
        elif rm in ("DirectSaleReturnLine", "DirectSaleExchangeReplacement"):
            direct_sale_return_ids.add(rid)
        elif rm in ("B2BVendorSaleLine", "B2BVendorSaleLineCancel", "B2BVendorSale"):
            b2b_sale_ids.add(rid)
        elif rm in ("PurchaseBillLine", "PurchaseBill"):
            purchase_bill_ids.add(rid)
        elif rm in ("PurchaseReturnLine", "PurchaseReturn"):
            purchase_return_ids.add(rid)
        elif rm in ("GoodsReceiptLine", "GoodsReceipt"):
            goods_receipt_ids.add(rid)
        elif rm == "SubscriptionDelivery":
            delivery_ids.add(rid)
        elif rm == "Subscription":
            subscription_ids.add(rid)
        elif rm == "RentLeaseReturnInspection":
            inspection_ids.add(rid)
        elif rm in ("StockAdjustmentLine", "StockAdjustment"):
            adjustment_ids.add(rid)
        elif rm == "StockTransfer":
            transfer_ids.add(rid)
        elif rm == "ProductionMaterialIssueLine":
            issue_line_ids.add(rid)
        elif rm == "ProductionReceiptLine":
            receipt_line_ids.add(rid)
        elif rm in ("MaintenanceOrderDispatch", "MaintenanceOrderReturn", "MaintenanceOrderScrap"):
            maint_order_ids.add(rid)
        elif rm == "MaintenanceOrderMaterial":
            maint_mat_ids.add(rid)
        elif rm == "BillingCreditNoteLine":
            credit_note_ids.add(rid)
        elif rm == "BillingDebitNoteLine":
            debit_note_ids.add(rid)
        elif rm == "Repossession":
            repo_ids.add(rid)

    # Bulk lookups (gracefully isolated so one optional app never breaks ledger loading)
    invoices: dict[int, tuple] = {}
    if invoice_ids:
        try:
            from billing.models import BillingInvoice
            for obj in BillingInvoice.objects.filter(id__in=invoice_ids).select_related("direct_sale"):
                invoices[obj.id] = (
                    obj.document_no or f"INV #{obj.id}",
                    obj.direct_sale_id,
                    obj.direct_sale.sale_no if obj.direct_sale_id and obj.direct_sale else None,
                )
        except Exception:
            pass

    direct_sales: dict[int, str] = {}
    if direct_sale_ids:
        try:
            from billing.models import DirectSale
            for sid, sno in DirectSale.objects.filter(id__in=direct_sale_ids).values_list("id", "sale_no"):
                direct_sales[sid] = sno or f"SALE #{sid}"
        except Exception:
            pass

    ds_returns: dict[int, tuple] = {}
    if direct_sale_return_ids:
        try:
            from billing.models import DirectSaleReturn
            for rid, rno, ds_id in DirectSaleReturn.objects.filter(id__in=direct_sale_return_ids).values_list(
                "id", "return_no", "direct_sale_id"
            ):
                ds_returns[rid] = (rno or f"RET #{rid}", ds_id)
        except Exception:
            pass

    b2b_sales: dict[int, str] = {}
    if b2b_sale_ids:
        try:
            from billing.models import B2BVendorSale
            for sid, bno in B2BVendorSale.objects.filter(id__in=b2b_sale_ids).values_list("id", "bill_no"):
                b2b_sales[sid] = bno or f"B2B #{sid}"
        except Exception:
            pass

    purchase_bills: dict[int, str] = {}
    if purchase_bill_ids:
        try:
            from inventory.models import PurchaseBill
            for pid, bno in PurchaseBill.objects.filter(id__in=purchase_bill_ids).values_list("id", "bill_no"):
                purchase_bills[pid] = bno or f"PB #{pid}"
        except Exception:
            pass

    purchase_returns: dict[int, str] = {}
    if purchase_return_ids:
        try:
            from billing.models import PurchaseReturn
            for pid, rno in PurchaseReturn.objects.filter(id__in=purchase_return_ids).values_list("id", "return_no"):
                purchase_returns[pid] = rno or f"PR #{pid}"
        except Exception:
            pass

    goods_receipts: dict[int, str] = {}
    if goods_receipt_ids:
        try:
            from inventory.models import GoodsReceipt
            for gid, rno in GoodsReceipt.objects.filter(id__in=goods_receipt_ids).values_list("id", "receipt_no"):
                goods_receipts[gid] = rno or f"GRN #{gid}"
        except Exception:
            pass

    deliveries: dict[int, tuple] = {}
    if delivery_ids:
        try:
            from deliveries.models import SubscriptionDelivery
            for d in SubscriptionDelivery.objects.filter(id__in=delivery_ids).select_related("subscription"):
                sub = d.subscription
                deliveries[d.id] = (
                    d.delivery_reference or f"DLV #{d.id}",
                    sub.id if sub else None,
                    (sub.subscription_number or f"SUB #{sub.id}") if sub else None,
                    (sub.plan_type or "") if sub else "",
                )
        except Exception:
            pass

    subscriptions: dict[int, tuple] = {}
    if subscription_ids:
        try:
            from subscriptions.models import Subscription
            for sid, snum, ptype in Subscription.objects.filter(id__in=subscription_ids).values_list(
                "id", "subscription_number", "plan_type"
            ):
                subscriptions[sid] = (snum or f"SUB #{sid}", ptype or "")
        except Exception:
            pass

    inspections: dict[int, tuple] = {}
    if inspection_ids:
        try:
            from subscriptions.models import RentLeaseReturnInspection
            for ins in RentLeaseReturnInspection.objects.filter(id__in=inspection_ids).select_related("subscription"):
                sub = ins.subscription
                inspections[ins.id] = (
                    sub.id if sub else None,
                    (sub.subscription_number or f"SUB #{sub.id}") if sub else None,
                )
        except Exception:
            pass

    adjustments: dict[int, str] = {}
    if adjustment_ids:
        try:
            from inventory.models import StockAdjustment
            for aid, ano in StockAdjustment.objects.filter(id__in=adjustment_ids).values_list("id", "adjustment_no"):
                adjustments[aid] = ano or f"ADJ #{aid}"
        except Exception:
            pass

    transfers: dict[int, str] = {}
    if transfer_ids:
        try:
            from inventory.models import StockTransfer
            for tid, tno in StockTransfer.objects.filter(id__in=transfer_ids).values_list("id", "transfer_no"):
                transfers[tid] = tno or f"TRF #{tid}"
        except Exception:
            pass

    issue_jobs: dict[int, tuple] = {}
    if issue_line_ids:
        try:
            from manufacturing.models import ProductionMaterialIssueLine
            for ln in ProductionMaterialIssueLine.objects.filter(id__in=issue_line_ids).select_related("production_job"):
                if ln.production_job_id:
                    issue_jobs[ln.id] = (ln.production_job_id, ln.production_job.job_no)
        except Exception:
            pass

    receipt_jobs: dict[int, tuple] = {}
    if receipt_line_ids:
        try:
            from manufacturing.models import ProductionReceiptLine
            for ln in ProductionReceiptLine.objects.filter(id__in=receipt_line_ids).select_related("production_job"):
                if ln.production_job_id:
                    receipt_jobs[ln.id] = (ln.production_job_id, ln.production_job.job_no)
        except Exception:
            pass

    maint_orders: dict[int, str] = {}
    if maint_order_ids:
        try:
            from service_desk.models import MaintenanceOrder
            for mid, ono in MaintenanceOrder.objects.filter(id__in=maint_order_ids).values_list("id", "order_no"):
                maint_orders[mid] = ono or f"MNT #{mid}"
        except Exception:
            pass

    maint_mat_orders: dict[int, tuple] = {}
    if maint_mat_ids:
        try:
            from service_desk.models import MaintenanceOrderMaterial
            for ln in MaintenanceOrderMaterial.objects.filter(id__in=maint_mat_ids).select_related("maintenance_order"):
                if ln.maintenance_order_id:
                    maint_mat_orders[ln.id] = (ln.maintenance_order_id, ln.maintenance_order.order_no)
        except Exception:
            pass

    credit_notes: dict[int, str] = {}
    if credit_note_ids:
        try:
            from billing.models import BillingCreditNote
            for cid, cno in BillingCreditNote.objects.filter(id__in=credit_note_ids).values_list("id", "document_no"):
                credit_notes[cid] = cno or f"CN #{cid}"
        except Exception:
            pass

    debit_notes: dict[int, str] = {}
    if debit_note_ids:
        try:
            from billing.models import BillingDebitNote
            for did, dno in BillingDebitNote.objects.filter(id__in=debit_note_ids).values_list("id", "document_no"):
                debit_notes[did] = dno or f"DN #{did}"
        except Exception:
            pass

    repossessions: dict[int, int] = {}
    if repo_ids:
        try:
            from deliveries.models import Repossession
            for rid, sid in Repossession.objects.filter(id__in=repo_ids).values_list("id", "subscription_id"):
                if sid:
                    repossessions[rid] = sid
        except Exception:
            pass

    resolved: dict[int, dict[str, str | None]] = {}
    for row in row_list:
        rm = (row.reference_model or "").strip()
        rid = _parse_leading_int(row.reference_id)
        info: dict[str, str | None] = {
            "source_type": rm or None,
            "source_label": f"{rm} {row.reference_id}".strip() if (rm or row.reference_id) else "—",
            "source_href": None,
            "secondary_label": None,
            "secondary_href": None,
        }

        if rm in ("BillingInvoiceLine", "BillingInvoice") and rid is not None:
            inv_meta = invoices.get(rid)
            info["source_type"] = "DIRECT_SALE"
            info["source_label"] = inv_meta[0] if inv_meta else f"Invoice #{rid}"
            info["source_href"] = f"/admin/billing/documents/{rid}"
            if inv_meta and inv_meta[1]:
                info["secondary_label"] = inv_meta[2] or f"Sale #{inv_meta[1]}"
                info["secondary_href"] = f"/admin/billing/direct-sale/{inv_meta[1]}"
        elif rm in ("DirectSale", "DirectSaleLine") and rid is not None:
            info["source_type"] = "DIRECT_SALE"
            info["source_label"] = direct_sales.get(rid) or f"Sale #{rid}"
            info["source_href"] = f"/admin/billing/direct-sale/{rid}"
        elif rm in ("DirectSaleReturnLine", "DirectSaleExchangeReplacement") and rid is not None:
            ret_meta = ds_returns.get(rid)
            info["source_type"] = "DIRECT_SALE_RETURN"
            info["source_label"] = ret_meta[0] if ret_meta else f"Return #{rid}"
            info["source_href"] = (
                f"/admin/billing/direct-sale/{ret_meta[1]}"
                if ret_meta and ret_meta[1]
                else "/admin/billing/reversals"
            )
        elif rm in ("B2BVendorSaleLine", "B2BVendorSaleLineCancel", "B2BVendorSale") and rid is not None:
            info["source_type"] = "B2B_SALE"
            info["source_label"] = b2b_sales.get(rid) or f"B2B #{rid}"
            info["source_href"] = f"/admin/billing/b2b-sales/{rid}"
        elif rm in ("PurchaseBillLine", "PurchaseBill") and rid is not None:
            bill_no = purchase_bills.get(rid) or (row.notes or "").strip() or f"PB #{rid}"
            from urllib.parse import quote
            info["source_type"] = "PURCHASE_BILL"
            info["source_label"] = bill_no
            info["source_href"] = f"/admin/purchases/bills?search={quote(bill_no)}"
        elif rm in ("PurchaseReturnLine", "PurchaseReturn") and rid is not None:
            info["source_type"] = "PURCHASE_RETURN"
            info["source_label"] = purchase_returns.get(rid) or f"PR #{rid}"
            info["source_href"] = "/admin/purchases/vendor-returns"
        elif rm in ("GoodsReceiptLine", "GoodsReceipt") and rid is not None:
            info["source_type"] = "GOODS_RECEIPT"
            info["source_label"] = goods_receipts.get(rid) or f"GRN #{rid}"
            info["source_href"] = "/admin/purchases/receipts"
        elif rm == "SubscriptionDelivery" and rid is not None:
            del_meta = deliveries.get(rid)
            if del_meta:
                d_ref, sub_id, sub_num, plan_type = del_meta
                info["source_type"] = f"{plan_type}_CONTRACT" if plan_type else "CONTRACT"
                info["source_label"] = d_ref
                info["source_href"] = f"/admin/deliveries/{rid}"
                if sub_id:
                    info["secondary_label"] = sub_num or f"Contract #{sub_id}"
                    info["secondary_href"] = f"/admin/subscriptions/{sub_id}"
            else:
                info["source_type"] = "CONTRACT"
                info["source_label"] = f"Delivery #{rid}"
                info["source_href"] = f"/admin/deliveries/{rid}"
        elif rm == "Subscription" and rid is not None:
            sub_meta = subscriptions.get(rid)
            info["source_type"] = f"{sub_meta[1]}_CONTRACT" if (sub_meta and sub_meta[1]) else "CONTRACT"
            info["source_label"] = sub_meta[0] if sub_meta else f"Contract #{rid}"
            info["source_href"] = f"/admin/subscriptions/{rid}"
        elif rm == "RentLeaseReturnInspection" and rid is not None:
            ins_meta = inspections.get(rid)
            info["source_type"] = "RETURN_INSPECTION"
            info["source_label"] = f"Inspection #{rid}"
            if ins_meta and ins_meta[0]:
                info["source_href"] = f"/admin/subscriptions/{ins_meta[0]}/lifecycle"
                info["secondary_label"] = ins_meta[1]
                info["secondary_href"] = f"/admin/subscriptions/{ins_meta[0]}"
            else:
                info["source_href"] = "/admin/subscriptions"
        elif rm == "OpeningStockEntry" and rid is not None:
            info["source_type"] = "OPENING_STOCK"
            info["source_label"] = f"Opening #{rid}"
            info["source_href"] = "/admin/inventory/opening-stock"
        elif rm == "OpeningStockImport":
            info["source_type"] = "OPENING_STOCK"
            info["source_label"] = f"Opening Import"
            info["source_href"] = "/admin/inventory/opening-stock"
        elif rm in ("StockAdjustmentLine", "StockAdjustment") and rid is not None:
            info["source_type"] = "STOCK_ADJUSTMENT"
            info["source_label"] = adjustments.get(rid) or f"Adjustment #{rid}"
            info["source_href"] = "/admin/inventory/adjustments"
        elif rm == "StockTransfer" and rid is not None:
            info["source_type"] = "STOCK_TRANSFER"
            info["source_label"] = transfers.get(rid) or f"Transfer #{rid}"
            info["source_href"] = "/admin/inventory/movements"
        elif rm == "ProductionMaterialIssueLine" and rid is not None:
            job_meta = issue_jobs.get(rid)
            info["source_type"] = "PRODUCTION"
            info["source_label"] = job_meta[1] if job_meta else f"Issue #{rid}"
            info["source_href"] = (
                f"/admin/manufacturing/jobs/{job_meta[0]}" if job_meta else "/admin/manufacturing/jobs"
            )
        elif rm == "ProductionReceiptLine" and rid is not None:
            job_meta = receipt_jobs.get(rid)
            info["source_type"] = "PRODUCTION"
            info["source_label"] = job_meta[1] if job_meta else f"Receipt #{rid}"
            info["source_href"] = (
                f"/admin/manufacturing/jobs/{job_meta[0]}" if job_meta else "/admin/manufacturing/jobs"
            )
        elif rm in ("MaintenanceOrderDispatch", "MaintenanceOrderReturn", "MaintenanceOrderScrap") and rid is not None:
            info["source_type"] = "VENDOR_REPAIR"
            info["source_label"] = maint_orders.get(rid) or f"Maintenance #{rid}"
            info["source_href"] = "/admin/maintenance"
        elif rm == "MaintenanceOrderMaterial" and rid is not None:
            mm_meta = maint_mat_orders.get(rid)
            info["source_type"] = "VENDOR_REPAIR"
            info["source_label"] = mm_meta[1] if mm_meta else f"Maint Material #{rid}"
            info["source_href"] = "/admin/maintenance"
        elif rm == "BillingCreditNoteLine" and rid is not None:
            info["source_type"] = "CREDIT_NOTE"
            info["source_label"] = credit_notes.get(rid) or f"CN #{rid}"
            info["source_href"] = "/admin/billing/credit-notes"
        elif rm == "BillingDebitNoteLine" and rid is not None:
            info["source_type"] = "DEBIT_NOTE"
            info["source_label"] = debit_notes.get(rid) or f"DN #{rid}"
            info["source_href"] = "/admin/billing/debit-notes"
        elif rm == "Repossession" and rid is not None:
            sub_id = repossessions.get(rid)
            info["source_type"] = "REPOSSESSION"
            info["source_label"] = f"Repo #{rid}"
            info["source_href"] = (
                f"/admin/subscriptions/{sub_id}/lifecycle" if sub_id else "/admin/subscriptions"
            )

        resolved[row.id] = info

    return resolved


def build_stock_ledger_list(
    search_query: str = "",
    movement_type_filter: str = "",
    reference_model_filter: str = "",
    reference_search: str = "",
    date_from: str = "",
    date_to: str = "",
    inventory_item_id: str = "",
    location_id: str = "",
    branch_id: int | None = None,
    page: int = 1,
    page_size: int = 50,
):
    qs = _base_qs()

    if branch_id:
        qs = qs.filter(
            Q(stock_location__branch_id=branch_id) | Q(stock_location__isnull=True)
        )

    if inventory_item_id:
        qs = qs.filter(inventory_item_id=inventory_item_id)

    if location_id:
        qs = qs.filter(stock_location_id=location_id)

    if search_query:
        qs = qs.filter(
            Q(inventory_item__product__name__icontains=search_query)
            | Q(inventory_item__product__product_code__icontains=search_query)
            | Q(inventory_item__sku__icontains=search_query)
            | Q(inventory_item__barcode__icontains=search_query)
            | Q(inventory_item__product__pim_variant__sku__icontains=search_query)
            | Q(warehouse_name__icontains=search_query)
            | Q(reference_model__icontains=search_query)
            | Q(reference_id__icontains=search_query)
            | Q(notes__icontains=search_query)
        )

    if reference_search:
        qs = qs.filter(
            Q(reference_model__icontains=reference_search)
            | Q(reference_id__icontains=reference_search)
            | Q(notes__icontains=reference_search)
        )

    if movement_type_filter:
        types = [t.strip().upper() for t in str(movement_type_filter).split(",") if t.strip()]
        if len(types) == 1:
            qs = qs.filter(movement_type=types[0])
        elif types:
            qs = qs.filter(movement_type__in=types)

    if reference_model_filter:
        qs = qs.filter(reference_model__iexact=reference_model_filter)

    if date_from:
        qs = qs.filter(movement_date__gte=date_from)

    if date_to:
        qs = qs.filter(movement_date__lte=date_to)

    # KPI aggregation (before pagination)
    total_inbound = qs.filter(movement_type__in=_INBOUND_TYPES).aggregate(
        t=Coalesce(Sum("quantity_in"), Decimal("0"), output_field=DecimalField())
    )["t"]
    total_outbound = qs.filter(movement_type__in=_OUTBOUND_TYPES).aggregate(
        t=Coalesce(Sum("quantity_out"), Decimal("0"), output_field=DecimalField())
    )["t"]
    net_change = total_inbound - total_outbound

    # Pagination
    total_count = qs.count()
    num_pages = max(1, (total_count + page_size - 1) // page_size) if total_count else 0
    page = max(1, min(page, num_pages)) if num_pages else 1
    start = (page - 1) * page_size
    page_rows = list(qs.order_by("-movement_date", "-id")[start : start + page_size])
    ref_map = resolve_stock_ledger_references(page_rows)

    results = []
    costing_cache = {}
    for row in page_rows:
        item = row.inventory_item
        product = item.product if item else None
        ref_meta = ref_map.get(row.id) or {}

        if item and item.id not in costing_cache:
            costing_cache[item.id] = compute_product_costing_summary(inventory_item=item)
        elif not item and None not in costing_cache:
            costing_cache[None] = compute_product_costing_summary()
        costing = costing_cache.get(item.id if item else None) or {}
        
        product_name = ""
        if product:
            product_name = product.name
            if hasattr(product, "pim_variant") and product.pim_variant:
                attrs = []
                for attr_val in product.pim_variant.attribute_values.all():
                    if attr_val.attribute.data_type == "BOOLEAN":
                        val = "Yes" if attr_val.value_boolean else "No"
                    elif attr_val.attribute.data_type in ("NUMBER", "DECIMAL"):
                        val = float(attr_val.value_number) if attr_val.value_number is not None else None
                    else:
                        val = attr_val.value_text
                    if val:
                        attrs.append(str(val))
                if attrs:
                    product_name = f"{product.name} ({', '.join(attrs)})"
        elif item:
            product_name = item.inventory_code

        sku = (item.sku if item and item.sku else "")
        if not sku and product:
            if hasattr(product, "pim_variant") and product.pim_variant and product.pim_variant.sku:
                sku = product.pim_variant.sku
            elif product.product_code:
                sku = product.product_code

        q_in = Decimal(str(row.quantity_in or "0"))
        q_out = Decimal(str(row.quantity_out or "0"))
        mv_qty = q_in if q_in > Decimal("0") else q_out
        unit_prod_cost = Decimal(str(costing.get("product_cost") or "0.00"))
        unit_acc_cost = Decimal(str(costing.get("accessories_cost") or "0.00"))
        unit_all_acc_cost = Decimal(str(costing.get("all_accessories_cost") or "0.00"))
        unit_total_cost = Decimal(str(costing.get("total_cost") or "0.00"))
        unit_selling = Decimal(str(costing.get("selling_price") or "0.00"))
        unit_net = Decimal(str(costing.get("net_profit") or "0.00"))

        results.append(
            {
                "id": row.id,
                "product_id": product.id if product else None,
                "product_name": product_name,
                "product_code": product.product_code if product else "",
                "sku": sku,
                "barcode": item.barcode if item else "",
                "movement_type": row.movement_type,
                "quantity_in": str(row.quantity_in or Decimal("0")),
                "quantity_out": str(row.quantity_out or Decimal("0")),
                "movement_date": row.movement_date.isoformat() if row.movement_date else None,
                "stock_location": row.stock_location.name if row.stock_location else row.warehouse_name or "",
                "reference_model": row.reference_model or "",
                "reference_id": row.reference_id,
                "source_type": ref_meta.get("source_type"),
                "source_label": ref_meta.get("source_label"),
                "source_href": ref_meta.get("source_href"),
                "secondary_label": ref_meta.get("secondary_label"),
                "secondary_href": ref_meta.get("secondary_href"),
                "notes": row.notes or "",
                "created_at": row.created_at.isoformat() if row.created_at else None,
                "product_cost": f"{unit_prod_cost:.2f}",
                "accessories_cost": f"{unit_acc_cost:.2f}",
                "all_accessories_cost": f"{unit_all_acc_cost:.2f}",
                "total_cost": f"{unit_total_cost:.2f}",
                "selling_price": f"{unit_selling:.2f}",
                "net_profit": f"{unit_net:.2f}",
                "profit_margin_percent": costing.get("profit_margin_percent", "0.00"),
                "accessories_count": costing.get("accessories_count", 0),
                "movement_total_cost": f"{(unit_total_cost * mv_qty).quantize(Decimal('0.01')):.2f}",
                "movement_selling_value": f"{(unit_selling * mv_qty).quantize(Decimal('0.01')):.2f}",
                "movement_net_profit": f"{(unit_net * mv_qty).quantize(Decimal('0.01')):.2f}",
            }
        )

    period = (
        f"{date_from or 'start'} to {date_to or 'today'}"
        if (date_from or date_to)
        else "all time"
    )

    page_cost_total = sum((Decimal(r["movement_total_cost"]) for r in results), Decimal("0.00"))
    page_selling_total = sum((Decimal(r["movement_selling_value"]) for r in results), Decimal("0.00"))
    page_net_total = (page_selling_total - page_cost_total).quantize(Decimal("0.01"))
    page_margin_pct = (
        ((page_net_total / page_selling_total) * Decimal("100")).quantize(Decimal("0.01"))
        if page_selling_total > Decimal("0.00")
        else Decimal("0.00")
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
        "summary": {
            "total_inbound": str(total_inbound),
            "total_outbound": str(total_outbound),
            "net_change": str(net_change),
            "period": period,
            "page_total_cost": f"{page_cost_total:.2f}",
            "page_total_selling": f"{page_selling_total:.2f}",
            "page_net_profit": f"{page_net_total:.2f}",
            "page_margin_percent": f"{page_margin_pct:.2f}",
        },
        "results": results,
    }


def export_ledger_csv(
    search_query: str = "",
    movement_type_filter: str = "",
    reference_model_filter: str = "",
    reference_search: str = "",
    date_from: str = "",
    date_to: str = "",
    inventory_item_id: str = "",
    location_id: str = "",
    branch_id: int | None = None,
):
    qs = _base_qs()

    if branch_id:
        qs = qs.filter(
            Q(stock_location__branch_id=branch_id) | Q(stock_location__isnull=True)
        )

    if inventory_item_id:
        qs = qs.filter(inventory_item_id=inventory_item_id)

    if location_id:
        qs = qs.filter(stock_location_id=location_id)

    if search_query:
        qs = qs.filter(
            Q(inventory_item__product__name__icontains=search_query)
            | Q(inventory_item__sku__icontains=search_query)
            | Q(warehouse_name__icontains=search_query)
            | Q(reference_model__icontains=search_query)
            | Q(reference_id__icontains=search_query)
            | Q(notes__icontains=search_query)
        )
    if reference_search:
        qs = qs.filter(
            Q(reference_model__icontains=reference_search)
            | Q(reference_id__icontains=reference_search)
            | Q(notes__icontains=reference_search)
        )
    if movement_type_filter:
        types = [t.strip().upper() for t in str(movement_type_filter).split(",") if t.strip()]
        if len(types) == 1:
            qs = qs.filter(movement_type=types[0])
        elif types:
            qs = qs.filter(movement_type__in=types)
    if reference_model_filter:
        qs = qs.filter(reference_model__iexact=reference_model_filter)
    if date_from:
        qs = qs.filter(movement_date__gte=date_from)
    if date_to:
        qs = qs.filter(movement_date__lte=date_to)

    row_list = list(qs.order_by("-movement_date", "-id"))
    ref_map = resolve_stock_ledger_references(row_list)
    rows = []
    costing_cache = {}
    for row in row_list:
        item = row.inventory_item
        product = item.product if item else None
        ref_meta = ref_map.get(row.id) or {}

        if item and item.id not in costing_cache:
            costing_cache[item.id] = compute_product_costing_summary(inventory_item=item)
        elif not item and None not in costing_cache:
            costing_cache[None] = compute_product_costing_summary()
        costing = costing_cache.get(item.id if item else None) or {}
        
        product_name = ""
        if product:
            product_name = product.name
            if hasattr(product, "pim_variant") and product.pim_variant:
                attrs = []
                for attr_val in product.pim_variant.attribute_values.all():
                    if attr_val.attribute.data_type == "BOOLEAN":
                        val = "Yes" if attr_val.value_boolean else "No"
                    elif attr_val.attribute.data_type in ("NUMBER", "DECIMAL"):
                        val = float(attr_val.value_number) if attr_val.value_number is not None else None
                    else:
                        val = attr_val.value_text
                    if val:
                        attrs.append(str(val))
                if attrs:
                    product_name = f"{product.name} ({', '.join(attrs)})"
        elif item:
            product_name = item.inventory_code

        rows.append(
            {
                "Date": row.movement_date.isoformat() if row.movement_date else "",
                "Product Code": product.product_code if product else "",
                "Product Name": product_name,
                "SKU": item.sku if item else "",
                "Movement Type": row.movement_type,
                "Qty In": str(row.quantity_in or ""),
                "Qty Out": str(row.quantity_out or ""),
                "Product Cost": costing.get("product_cost", "0.00"),
                "Accessories Cost": costing.get("accessories_cost", "0.00"),
                "Total Cost": costing.get("total_cost", "0.00"),
                "Selling Price": costing.get("selling_price", "0.00"),
                "Net Profit": costing.get("net_profit", "0.00"),
                "Profit %": costing.get("profit_margin_percent", "0.00"),
                "Location": row.stock_location.name if row.stock_location else row.warehouse_name or "",
                "Reference": row.reference_model or "",
                "Reference ID": str(row.reference_id) if row.reference_id else "",
                "Source Document": ref_meta.get("source_label") or "",
                "Linked Contract / Sale": ref_meta.get("secondary_label") or "",
                "Notes": row.notes or "",
            }
        )
    return rows
