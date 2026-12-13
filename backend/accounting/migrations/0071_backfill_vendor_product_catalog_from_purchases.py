from __future__ import annotations

from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP

from django.db import migrations

MONEY_ZERO = Decimal("0.00")
QTY_ZERO = Decimal("0.000")

ITEM_TYPE_CATEGORY_FALLBACK = {
    "FINISHED_GOOD": "Finished Goods",
    "RAW_MATERIAL": "Raw Materials",
    "ACCESSORY": "Accessories",
    "SERVICE": "Services",
}


def _money(val):
    return Decimal(str(val if val not in (None, "") else "0.00")).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )


def _qty(val):
    return Decimal(str(val if val not in (None, "") else "0.000")).quantize(
        Decimal("0.001"), rounding=ROUND_HALF_UP
    )


def _backfill_vendor_catalog(apps, schema_editor):
    VendorProduct = apps.get_model("accounting", "VendorProduct")
    Product = apps.get_model("products_core", "Product")
    PurchaseBillLine = apps.get_model("inventory", "PurchaseBillLine")
    VendorBillLine = apps.get_model("inventory", "VendorBillLine")
    GoodsReceiptLine = apps.get_model("inventory", "GoodsReceiptLine")
    PurchaseOrderLine = apps.get_model("inventory", "PurchaseOrderLine")

    events = defaultdict(dict)

    def add_line(*, v_id, p_id, event_key, priority, doc_date, ref, qty, unit_cost, line_amount):
        if qty <= QTY_ZERO:
            return
        bucket = events[(v_id, p_id)]
        existing = bucket.get(event_key)
        if existing is None or priority > existing["priority"]:
            bucket[event_key] = {
                "priority": priority,
                "date": doc_date,
                "ref": (ref or "").strip()[:80],
                "qty": qty,
                "amount": line_amount,
                "unit_costs": [unit_cost],
            }
        elif priority == existing["priority"]:
            existing["qty"] += qty
            existing["amount"] += line_amount
            existing["unit_costs"].append(unit_cost)
            if doc_date and (existing["date"] is None or doc_date > existing["date"]):
                existing["date"] = doc_date
                if ref:
                    existing["ref"] = (ref or "").strip()[:80]

    for ln in PurchaseBillLine.objects.select_related("purchase_bill", "inventory_item").filter(
        purchase_bill__status__in=["APPROVED", "POSTED"],
        purchase_bill__vendor_id__isnull=False,
        line_type="GOODS",
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    ):
        bill = ln.purchase_bill
        q = _qty(ln.quantity)
        c = _money(ln.unit_cost)
        taxable = _money(ln.taxable_value)
        amt = taxable if taxable > MONEY_ZERO else _money(q * c)
        add_line(
            v_id=bill.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=("PB", bill.id),
            priority=3,
            doc_date=bill.bill_date,
            ref=bill.bill_no,
            qty=q,
            unit_cost=c,
            line_amount=amt,
        )

    for ln in VendorBillLine.objects.select_related("vendor_bill", "inventory_item").filter(
        vendor_bill__status="POSTED",
        vendor_bill__vendor_id__isnull=False,
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    ):
        bill = ln.vendor_bill
        q = _qty(ln.quantity)
        c = _money(ln.unit_cost)
        taxable = _money(ln.taxable_value)
        amt = taxable if taxable > MONEY_ZERO else _money(q * c)
        add_line(
            v_id=bill.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=("PO", bill.purchase_order_id) if bill.purchase_order_id else ("VB", bill.id),
            priority=3,
            doc_date=bill.bill_date,
            ref=bill.bill_no,
            qty=q,
            unit_cost=c,
            line_amount=amt,
        )

    for ln in GoodsReceiptLine.objects.select_related(
        "goods_receipt", "goods_receipt__purchase_order", "purchase_order_line", "inventory_item"
    ).filter(
        goods_receipt__status="RECEIVED",
        goods_receipt__purchase_order__vendor_id__isnull=False,
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    ):
        gr = ln.goods_receipt
        po = gr.purchase_order
        q = _qty(ln.quantity_received)
        c = _money(ln.unit_cost)
        if c <= MONEY_ZERO and ln.purchase_order_line_id:
            c = _money(ln.purchase_order_line.unit_cost)
        add_line(
            v_id=po.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=("PO", gr.purchase_order_id) if gr.purchase_order_id else ("GR", gr.id),
            priority=2,
            doc_date=gr.receipt_date,
            ref=gr.receipt_no,
            qty=q,
            unit_cost=c,
            line_amount=_money(q * c),
        )

    for ln in PurchaseOrderLine.objects.select_related("purchase_order", "inventory_item").filter(
        purchase_order__vendor_id__isnull=False,
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    ).exclude(purchase_order__status="CANCELLED"):
        po = ln.purchase_order
        q = _qty(ln.quantity)
        c = _money(ln.unit_cost)
        add_line(
            v_id=po.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=("PO", po.id),
            priority=1,
            doc_date=po.po_date,
            ref=po.po_no,
            qty=q,
            unit_cost=c,
            line_amount=_money(q * c),
        )

    if not events:
        return

    all_p_ids = {p_id for (_, p_id) in events.keys()}
    products_by_id = {
        p.id: p
        for p in Product.objects.select_related(
            "category_master",
            "subcategory_master",
            "catalog_category",
            "inventory_profile",
            "pim_variant__product__category",
            "pim_variant__product__subcategory",
        )
        .prefetch_related("pim__category", "pim__subcategory")
        .filter(id__in=all_p_ids)
    }

    for (v_id, p_id), per_doc in events.items():
        product = products_by_id.get(p_id)
        if product is None or not per_doc:
            continue

        ordered = sorted(
            per_doc.items(),
            key=lambda item: (item[1]["date"] or getattr(__import__("datetime"), "date").min, item[0][1]),
        )
        purchase_count = len(ordered)
        total_qty = QTY_ZERO
        total_amount = MONEY_ZERO
        cost_samples = []
        first_date = None
        last_date = None
        last_ref = ""
        last_cost = MONEY_ZERO

        for _, ev in ordered:
            ev_qty = _qty(ev["qty"])
            ev_amt = _money(ev["amount"])
            total_qty += ev_qty
            total_amount += ev_amt
            ev_costs = [Decimal(c) for c in ev["unit_costs"] if Decimal(c) > MONEY_ZERO]
            if ev_costs:
                cost_samples.extend(ev_costs)
                ev_cost = (ev_amt / ev_qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if ev_qty > QTY_ZERO and ev_amt > MONEY_ZERO else ev_costs[-1]
            else:
                ev_cost = MONEY_ZERO
            ev_date = ev["date"]
            if ev_date is not None:
                if first_date is None or ev_date < first_date:
                    first_date = ev_date
                if last_date is None or ev_date >= last_date:
                    last_date = ev_date
                    last_ref = ev["ref"]
                    if ev_cost > MONEY_ZERO:
                        last_cost = ev_cost
            elif ev["ref"]:
                last_ref = ev["ref"]
                if ev_cost > MONEY_ZERO:
                    last_cost = ev_cost

        avg_cost = (total_amount / total_qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if total_qty > QTY_ZERO and total_amount > MONEY_ZERO else (last_cost if last_cost > MONEY_ZERO else None)
        min_cost = min(cost_samples) if cost_samples else (last_cost if last_cost > MONEY_ZERO else None)
        max_cost = max(cost_samples) if cost_samples else (last_cost if last_cost > MONEY_ZERO else None)

        cat = ""
        subcat = ""
        if getattr(product, "category_master_id", None) and product.category_master:
            cat = (product.category_master.name or "").strip()
        if getattr(product, "subcategory_master_id", None) and product.subcategory_master:
            subcat = (product.subcategory_master.name or "").strip()
        pim_prod = None
        try:
            pv = getattr(product, "pim_variant", None)
            if pv is not None:
                pim_prod = getattr(pv, "product", None)
        except Exception:
            pim_prod = None
        if pim_prod is None:
            try:
                pim_rel = getattr(product, "pim", None)
                if pim_rel is not None:
                    pim_prod = pim_rel.first() if hasattr(pim_rel, "first") else pim_rel
            except Exception:
                pim_prod = None
        if pim_prod is not None:
            if not cat and getattr(pim_prod, "category_id", None) and pim_prod.category:
                cat = (pim_prod.category.name or "").strip()
            if not subcat and getattr(pim_prod, "subcategory_id", None) and pim_prod.subcategory:
                subcat = (pim_prod.subcategory.name or "").strip()
        if not cat and getattr(product, "catalog_category_id", None) and product.catalog_category:
            cat = (product.catalog_category.name or "").strip()
        if not cat:
            cat = (getattr(product, "category", "") or "").strip()
        if not subcat:
            subcat = (getattr(product, "subcategory", "") or "").strip()
        itype = (getattr(product, "item_type", "") or "").strip().upper()
        if not cat:
            cat = ITEM_TYPE_CATEGORY_FALLBACK.get(itype, "General")

        inv = getattr(product, "inventory_profile", None)
        default_sku = (getattr(inv, "sku", None) or product.sku or product.product_code or "")[:80]
        specs = getattr(product, "base_specs", None)
        material = str(specs.get("material") or specs.get("Material") or "").strip()[:120] if isinstance(specs, dict) else ""
        size_desc = str(specs.get("size") or specs.get("Size") or specs.get("dimensions") or "").strip()[:160] if isinstance(specs, dict) else ""

        existing = VendorProduct.objects.filter(vendor_id=v_id, internal_product_id=p_id).order_by("id").first()
        if existing is None:
            VendorProduct.objects.create(
                vendor_id=v_id,
                internal_product_id=p_id,
                vendor_sku=default_sku,
                product_name=(product.name or "")[:180],
                category_text=cat[:120],
                subcategory_text=subcat[:120],
                item_type_snapshot=itype[:20],
                material=material,
                size_description=size_desc,
                base_quote_price=last_cost if last_cost > MONEY_ZERO else MONEY_ZERO,
                active=True,
                source_origin="AUTO_PURCHASE",
                purchase_count=purchase_count,
                total_purchased_qty=total_qty,
                total_purchased_amount=total_amount,
                last_unit_cost=last_cost if last_cost > MONEY_ZERO else None,
                avg_unit_cost=avg_cost,
                min_unit_cost=min_cost,
                max_unit_cost=max_cost,
                first_purchased_at=first_date,
                last_purchased_at=last_date,
                last_purchase_reference=last_ref,
                is_repeat_purchase=purchase_count >= 2,
            )
        else:
            if not (existing.category_text or "").strip():
                existing.category_text = cat[:120]
            if not (existing.subcategory_text or "").strip() and subcat:
                existing.subcategory_text = subcat[:120]
            if not (existing.item_type_snapshot or "").strip():
                existing.item_type_snapshot = itype[:20]
            existing.purchase_count = purchase_count
            existing.total_purchased_qty = total_qty
            existing.total_purchased_amount = total_amount
            existing.last_unit_cost = last_cost if last_cost > MONEY_ZERO else existing.last_unit_cost
            existing.avg_unit_cost = avg_cost
            existing.min_unit_cost = min_cost
            existing.max_unit_cost = max_cost
            existing.first_purchased_at = first_date
            existing.last_purchased_at = last_date
            existing.last_purchase_reference = last_ref
            existing.is_repeat_purchase = purchase_count >= 2
            existing.save()


class Migration(migrations.Migration):

    dependencies = [
        ("accounting", "0070_vendorproduct_avg_unit_cost_and_more"),
        ("inventory", "0042_stocktransfer"),
        ("products_core", "0011_product_wholesale_price"),
        ("products_pim", "0023_pimproduct_wholesale_price_and_more"),
    ]

    operations = [
        migrations.RunPython(_backfill_vendor_catalog, reverse_code=migrations.RunPython.noop),
    ]
