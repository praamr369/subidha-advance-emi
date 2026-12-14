from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from django.db import transaction
from django.db.models import Q

from accounting.models import (
    Vendor,
    VendorProduct,
    VendorProductSourceOrigin,
)
from products_pim.serializers import (
    operational_product_prefetch_paths,
    resolve_operational_product_attributes,
    resolve_operational_product_display_name,
    resolve_operational_product_image_url,
)
from inventory.models import (
    GoodsReceiptLine,
    GoodsReceiptStatus,
    InventoryItem,
    PurchaseBillLine,
    PurchaseBillLineType,
    PurchaseBillStatus,
    PurchaseOrderLine,
    PurchaseOrderStatus,
    VendorBillLine,
    VendorBillStatus,
)
from products_core.models import Product

MONEY_ZERO = Decimal("0.00")
QTY_ZERO = Decimal("0.000")

ITEM_TYPE_CATEGORY_FALLBACK: dict[str, str] = {
    "FINISHED_GOOD": "Finished Goods",
    "RAW_MATERIAL": "Raw Materials",
    "ACCESSORY": "Accessories",
    "SERVICE": "Services",
}


def _money(value: Any) -> Decimal:
    return Decimal(str(value if value not in (None, "") else "0.00")).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )


def _qty(value: Any) -> Decimal:
    return Decimal(str(value if value not in (None, "") else "0.000")).quantize(
        Decimal("0.001"), rounding=ROUND_HALF_UP
    )


def _resolve_product_taxonomy(product: Product) -> dict[str, str]:
    """Extract normalized Category, Subcategory, Item Type, Material, and Size from Product + PIM links."""
    category = ""
    subcategory = ""
    if getattr(product, "category_master_id", None) and product.category_master:
        category = (product.category_master.name or "").strip()
    if getattr(product, "subcategory_master_id", None) and product.subcategory_master:
        subcategory = (product.subcategory_master.name or "").strip()

    pim_product = None
    try:
        pim_variant = getattr(product, "pim_variant", None)
        if pim_variant is not None:
            pim_product = getattr(pim_variant, "product", None)
    except Exception:
        pim_product = None

    if pim_product is None:
        try:
            pim_rel = getattr(product, "pim", None)
            if pim_rel is not None:
                pim_product = pim_rel.first() if hasattr(pim_rel, "first") else pim_rel
        except Exception:
            pim_product = None

    if pim_product is not None:
        if not category and getattr(pim_product, "category_id", None) and pim_product.category:
            category = (pim_product.category.name or "").strip()
        if not subcategory and getattr(pim_product, "subcategory_id", None) and pim_product.subcategory:
            subcategory = (pim_product.subcategory.name or "").strip()

    if not category and getattr(product, "catalog_category_id", None) and product.catalog_category:
        category = (product.catalog_category.name or "").strip()
    if not category:
        category = (getattr(product, "category", "") or "").strip()
    if not subcategory:
        subcategory = (getattr(product, "subcategory", "") or "").strip()

    item_type = (getattr(product, "item_type", "") or "").strip().upper()
    if not category:
        category = ITEM_TYPE_CATEGORY_FALLBACK.get(item_type, "General")

    specs = getattr(product, "base_specs", None)
    material = ""
    size_desc = ""
    if isinstance(specs, dict):
        material = str(specs.get("material") or specs.get("Material") or "").strip()
        size_desc = str(
            specs.get("size")
            or specs.get("Size")
            or specs.get("dimensions")
            or specs.get("Dimensions")
            or ""
        ).strip()

    return {
        "category": category[:120],
        "subcategory": subcategory[:120],
        "item_type": item_type[:20],
        "material": material[:120],
        "size_description": size_desc[:160],
    }


def _collect_purchase_events(
    *,
    vendor_id: int | None = None,
    product_ids: set[int] | None = None,
) -> dict[tuple[int, int], dict[tuple[str, int], dict[str, Any]]]:
    """
    Collect deduplicated purchase events keyed by (vendor_id, product_id) -> {event_key: event_stats}.

    A PO -> Goods Receipt -> Vendor Bill chain shares the same event key ``('PO', po_id)``
    with priority Bill (3) > Goods Receipt (2) > PO (1) so a single physical purchase
    never double-counts as a repeat purchase, while distinct bills/orders accumulate cleanly.
    """
    events: dict[tuple[int, int], dict[tuple[str, int], dict[str, Any]]] = defaultdict(dict)

    def add_line(
        *,
        v_id: int,
        p_id: int,
        event_key: tuple[str, int],
        priority: int,
        doc_date: date | None,
        ref: str,
        qty: Decimal,
        unit_cost: Decimal,
        line_amount: Decimal,
    ) -> None:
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

    # 1. PurchaseBillLine (APPROVED / POSTED, authoritative bill) — Priority 3
    pb_qs = PurchaseBillLine.objects.select_related(
        "purchase_bill",
        "inventory_item",
    ).filter(
        purchase_bill__status__in=[PurchaseBillStatus.APPROVED, PurchaseBillStatus.POSTED],
        purchase_bill__vendor_id__isnull=False,
        line_type=PurchaseBillLineType.GOODS,
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    )
    if vendor_id is not None:
        pb_qs = pb_qs.filter(purchase_bill__vendor_id=vendor_id)
    if product_ids:
        pb_qs = pb_qs.filter(inventory_item__product_id__in=product_ids)

    for ln in pb_qs:
        bill = ln.purchase_bill
        qty = _qty(ln.quantity)
        unit_cost = _money(ln.unit_cost)
        taxable = _money(ln.taxable_value)
        amount = taxable if taxable > MONEY_ZERO else _money(qty * unit_cost)
        add_line(
            v_id=bill.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=("PB", bill.id),
            priority=3,
            doc_date=bill.bill_date,
            ref=bill.bill_no,
            qty=qty,
            unit_cost=unit_cost,
            line_amount=amount,
        )

    # 2. Legacy VendorBillLine (POSTED) — Priority 3 (linked to PO when available)
    vb_qs = VendorBillLine.objects.select_related(
        "vendor_bill",
        "inventory_item",
    ).filter(
        vendor_bill__status=VendorBillStatus.POSTED,
        vendor_bill__vendor_id__isnull=False,
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    )
    if vendor_id is not None:
        vb_qs = vb_qs.filter(vendor_bill__vendor_id=vendor_id)
    if product_ids:
        vb_qs = vb_qs.filter(inventory_item__product_id__in=product_ids)

    for ln in vb_qs:
        bill = ln.vendor_bill
        qty = _qty(ln.quantity)
        unit_cost = _money(ln.unit_cost)
        taxable = _money(ln.taxable_value)
        amount = taxable if taxable > MONEY_ZERO else _money(qty * unit_cost)
        key = ("PO", bill.purchase_order_id) if bill.purchase_order_id else ("VB", bill.id)
        add_line(
            v_id=bill.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=key,
            priority=3,
            doc_date=bill.bill_date,
            ref=bill.bill_no,
            qty=qty,
            unit_cost=unit_cost,
            line_amount=amount,
        )

    # 3. GoodsReceiptLine (RECEIVED) — Priority 2
    gr_qs = GoodsReceiptLine.objects.select_related(
        "goods_receipt",
        "goods_receipt__purchase_order",
        "purchase_order_line",
        "inventory_item",
    ).filter(
        goods_receipt__status=GoodsReceiptStatus.RECEIVED,
        goods_receipt__purchase_order__vendor_id__isnull=False,
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    )
    if vendor_id is not None:
        gr_qs = gr_qs.filter(goods_receipt__purchase_order__vendor_id=vendor_id)
    if product_ids:
        gr_qs = gr_qs.filter(inventory_item__product_id__in=product_ids)

    for ln in gr_qs:
        gr = ln.goods_receipt
        po = gr.purchase_order
        qty = _qty(ln.quantity_received)
        unit_cost = _money(ln.unit_cost)
        if unit_cost <= MONEY_ZERO and ln.purchase_order_line_id:
            unit_cost = _money(ln.purchase_order_line.unit_cost)
        amount = _money(qty * unit_cost)
        key = ("PO", gr.purchase_order_id) if gr.purchase_order_id else ("GR", gr.id)
        add_line(
            v_id=po.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=key,
            priority=2,
            doc_date=gr.receipt_date,
            ref=gr.receipt_no,
            qty=qty,
            unit_cost=unit_cost,
            line_amount=amount,
        )

    # 4. PurchaseOrderLine (non-cancelled) — Priority 1
    po_qs = PurchaseOrderLine.objects.select_related(
        "purchase_order",
        "inventory_item",
    ).filter(
        ~Q(purchase_order__status=PurchaseOrderStatus.CANCELLED),
        purchase_order__vendor_id__isnull=False,
        inventory_item__isnull=False,
        inventory_item__product_id__isnull=False,
    )
    if vendor_id is not None:
        po_qs = po_qs.filter(purchase_order__vendor_id=vendor_id)
    if product_ids:
        po_qs = po_qs.filter(inventory_item__product_id__in=product_ids)

    for ln in po_qs:
        po = ln.purchase_order
        qty = _qty(ln.quantity)
        unit_cost = _money(ln.unit_cost)
        amount = _money(qty * unit_cost)
        add_line(
            v_id=po.vendor_id,
            p_id=ln.inventory_item.product_id,
            event_key=("PO", po.id),
            priority=1,
            doc_date=po.po_date,
            ref=po.po_no,
            qty=qty,
            unit_cost=unit_cost,
            line_amount=amount,
        )

    return events


@transaction.atomic
def sync_vendor_catalog_from_purchases(
    *,
    vendor_id: int | None = None,
    product_ids: set[int] | None = None,
) -> dict[str, int]:
    """
    Synchronize VendorProduct catalog entries and repeat-purchase intelligence
    from actual Purchase Bills, Purchase Orders, Goods Receipts, and Vendor Bills.
    """
    normalized_product_ids = {int(pid) for pid in product_ids if pid} if product_ids else None
    event_map = _collect_purchase_events(vendor_id=vendor_id, product_ids=normalized_product_ids)

    all_p_ids = {p_id for (_, p_id) in event_map.keys()}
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

    created_count = 0
    updated_count = 0
    vendors_seen: set[int] = set()
    synced_pairs: set[tuple[int, int]] = set()

    for (v_id, p_id), per_doc in event_map.items():
        product = products_by_id.get(p_id)
        if product is None or not per_doc:
            continue
        vendors_seen.add(v_id)
        synced_pairs.add((v_id, p_id))

        ordered_events = sorted(
            per_doc.items(),
            key=lambda item: (
                item[1]["date"] or date.min,
                item[0][1],
            ),
        )

        purchase_count = len(ordered_events)
        total_qty = QTY_ZERO
        total_amount = MONEY_ZERO
        unit_cost_samples: list[Decimal] = []
        first_date: date | None = None
        last_date: date | None = None
        last_ref = ""
        last_cost = MONEY_ZERO

        for _, ev in ordered_events:
            ev_qty = _qty(ev["qty"])
            ev_amt = _money(ev["amount"])
            total_qty += ev_qty
            total_amount += ev_amt
            ev_costs = [Decimal(c) for c in ev["unit_costs"] if Decimal(c) > MONEY_ZERO]
            if ev_costs:
                unit_cost_samples.extend(ev_costs)
                ev_unit_cost = (ev_amt / ev_qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if ev_qty > QTY_ZERO and ev_amt > MONEY_ZERO else ev_costs[-1]
            else:
                ev_unit_cost = MONEY_ZERO
            ev_date = ev["date"]
            if ev_date is not None:
                if first_date is None or ev_date < first_date:
                    first_date = ev_date
                if last_date is None or ev_date >= last_date:
                    last_date = ev_date
                    last_ref = ev["ref"]
                    if ev_unit_cost > MONEY_ZERO:
                        last_cost = ev_unit_cost
            elif ev["ref"]:
                last_ref = ev["ref"]
                if ev_unit_cost > MONEY_ZERO:
                    last_cost = ev_unit_cost

        avg_cost = (
            (total_amount / total_qty).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if total_qty > QTY_ZERO and total_amount > MONEY_ZERO
            else (last_cost if last_cost > MONEY_ZERO else None)
        )
        min_cost = min(unit_cost_samples) if unit_cost_samples else (last_cost if last_cost > MONEY_ZERO else None)
        max_cost = max(unit_cost_samples) if unit_cost_samples else (last_cost if last_cost > MONEY_ZERO else None)

        taxonomy = _resolve_product_taxonomy(product)
        inv_profile = getattr(product, "inventory_profile", None)
        default_sku = (getattr(inv_profile, "sku", None) or product.sku or product.product_code or "")[:80]

        existing = VendorProduct.objects.filter(vendor_id=v_id, internal_product_id=p_id).order_by("id").first()
        if existing is None and default_sku:
            existing = VendorProduct.objects.filter(
                vendor_id=v_id,
                internal_product__isnull=True,
                vendor_sku__iexact=default_sku,
            ).order_by("id").first()
        if existing is None and product.name:
            existing = VendorProduct.objects.filter(
                vendor_id=v_id,
                internal_product__isnull=True,
                product_name__iexact=product.name.strip()[:180],
            ).order_by("id").first()

        if existing is None:
            VendorProduct.objects.create(
                vendor_id=v_id,
                internal_product=product,
                vendor_sku=default_sku,
                product_name=product.name[:180],
                category_text=taxonomy["category"],
                subcategory_text=taxonomy["subcategory"],
                item_type_snapshot=taxonomy["item_type"],
                material=taxonomy["material"],
                size_description=taxonomy["size_description"],
                base_quote_price=last_cost if last_cost > MONEY_ZERO else _money(getattr(inv_profile, "purchase_unit_cost", None) or getattr(inv_profile, "standard_unit_cost", None)),
                active=True,
                source_origin=VendorProductSourceOrigin.AUTO_PURCHASE,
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
            created_count += 1
        else:
            changed = False
            if existing.internal_product_id is None:
                existing.internal_product = product
                changed = True
            if not (existing.vendor_sku or "").strip() and default_sku:
                existing.vendor_sku = default_sku
                changed = True
            if existing.source_origin == VendorProductSourceOrigin.AUTO_PURCHASE or not (existing.category_text or "").strip():
                if existing.category_text != taxonomy["category"]:
                    existing.category_text = taxonomy["category"]
                    changed = True
            if existing.source_origin == VendorProductSourceOrigin.AUTO_PURCHASE or not (existing.subcategory_text or "").strip():
                if existing.subcategory_text != taxonomy["subcategory"]:
                    existing.subcategory_text = taxonomy["subcategory"]
                    changed = True
            if existing.item_type_snapshot != taxonomy["item_type"]:
                existing.item_type_snapshot = taxonomy["item_type"]
                changed = True
            if not (existing.material or "").strip() and taxonomy["material"]:
                existing.material = taxonomy["material"]
                changed = True
            if not (existing.size_description or "").strip() and taxonomy["size_description"]:
                existing.size_description = taxonomy["size_description"]
                changed = True

            next_quote = existing.base_quote_price
            if (existing.source_origin == VendorProductSourceOrigin.AUTO_PURCHASE or _money(existing.base_quote_price) <= MONEY_ZERO) and last_cost > MONEY_ZERO:
                next_quote = last_cost

            next_fields = {
                "base_quote_price": next_quote,
                "purchase_count": purchase_count,
                "total_purchased_qty": total_qty,
                "total_purchased_amount": total_amount,
                "last_unit_cost": last_cost if last_cost > MONEY_ZERO else existing.last_unit_cost,
                "avg_unit_cost": avg_cost,
                "min_unit_cost": min_cost,
                "max_unit_cost": max_cost,
                "first_purchased_at": first_date,
                "last_purchased_at": last_date,
                "last_purchase_reference": last_ref,
                "is_repeat_purchase": purchase_count >= 2,
            }
            for field_name, val in next_fields.items():
                if getattr(existing, field_name) != val:
                    setattr(existing, field_name, val)
                    changed = True

            if changed:
                existing.save()
                updated_count += 1

    # Zero out stale stats if a draft PO was cancelled inside the scoped slice.
    stale_qs = VendorProduct.objects.filter(purchase_count__gt=0, internal_product_id__isnull=False)
    if vendor_id is not None:
        stale_qs = stale_qs.filter(vendor_id=vendor_id)
    if normalized_product_ids is not None:
        stale_qs = stale_qs.filter(internal_product_id__in=normalized_product_ids)
    for row in stale_qs:
        if (row.vendor_id, row.internal_product_id) not in synced_pairs:
            row.purchase_count = 0
            row.total_purchased_qty = QTY_ZERO
            row.total_purchased_amount = MONEY_ZERO
            row.last_unit_cost = None
            row.avg_unit_cost = None
            row.min_unit_cost = None
            row.max_unit_cost = None
            row.first_purchased_at = None
            row.last_purchased_at = None
            row.last_purchase_reference = ""
            row.is_repeat_purchase = False
            row.save()
            updated_count += 1

    total_qs = VendorProduct.objects.all()
    if vendor_id is not None:
        total_qs = total_qs.filter(vendor_id=vendor_id)

    return {
        "vendors_processed": len(vendors_seen) or (1 if vendor_id else Vendor.objects.count()),
        "products_processed": len(synced_pairs),
        "created_count": created_count,
        "updated_count": updated_count,
        "total_catalog_rows": total_qs.count(),
    }


def enrich_manual_vendor_product(instance: VendorProduct) -> VendorProduct:
    """Resolve taxonomy + historical purchase stats on manually added catalog rows."""
    if not instance.internal_product_id:
        return instance
    product = (
        Product.objects.select_related(
            "category_master",
            "subcategory_master",
            "catalog_category",
            "inventory_profile",
            "pim_variant__product__category",
            "pim_variant__product__subcategory",
        )
        .prefetch_related("pim__category", "pim__subcategory")
        .filter(pk=instance.internal_product_id)
        .first()
    )
    if product is not None:
        taxonomy = _resolve_product_taxonomy(product)
        inv = getattr(product, "inventory_profile", None)
        changed = False
        if not (instance.category_text or "").strip():
            instance.category_text = taxonomy["category"]
            changed = True
        if not (instance.subcategory_text or "").strip() and taxonomy["subcategory"]:
            instance.subcategory_text = taxonomy["subcategory"]
            changed = True
        if not (instance.item_type_snapshot or "").strip():
            instance.item_type_snapshot = taxonomy["item_type"]
            changed = True
        if not (instance.vendor_sku or "").strip():
            instance.vendor_sku = (getattr(inv, "sku", None) or product.sku or product.product_code or "")[:80]
            changed = True
        if not (instance.material or "").strip() and taxonomy["material"]:
            instance.material = taxonomy["material"]
            changed = True
        if not (instance.size_description or "").strip() and taxonomy["size_description"]:
            instance.size_description = taxonomy["size_description"]
            changed = True
        if changed:
            instance.save()
    sync_vendor_catalog_from_purchases(
        vendor_id=instance.vendor_id,
        product_ids={instance.internal_product_id},
    )
    instance.refresh_from_db()
    return instance


def build_vendor_catalog_hub_payload(
    *,
    vendor_id: int | None = None,
    category: str = "",
    subcategory: str = "",
    item_type: str = "",
    repeat_only: bool | None = None,
    source_origin: str = "",
    active_only: bool | None = True,
    query: str = "",
    sort: str = "repeat_desc",
) -> dict[str, Any]:
    """Build full category/subcategory breakdown, repeat-purchase highlights, and cross-vendor comparison."""
    qs = VendorProduct.objects.select_related(
        "vendor",
        "internal_product",
        "internal_product__inventory_profile",
        "internal_product__category_master",
        "internal_product__subcategory_master",
        "internal_product__pim_variant",
        "internal_product__pim_variant__product",
    ).prefetch_related(
        *operational_product_prefetch_paths("internal_product")
    ).all()

    if vendor_id is not None:
        qs = qs.filter(vendor_id=vendor_id)
    if active_only is True:
        qs = qs.filter(active=True)
    elif active_only is False:
        qs = qs.filter(active=False)

    all_rows_for_scope = list(qs)

    # Cross-vendor best rate map per internal_product_id across ALL active vendors
    best_by_product: dict[int, tuple[Decimal, int, str]] = {}
    all_product_ids = {r.internal_product_id for r in all_rows_for_scope if r.internal_product_id}
    if all_product_ids:
        peer_rows = (
            VendorProduct.objects.select_related("vendor")
            .filter(active=True, internal_product_id__in=all_product_ids)
        )
        for peer in peer_rows:
            eff_cost = _money(peer.last_unit_cost) if peer.last_unit_cost and peer.last_unit_cost > MONEY_ZERO else _money(peer.base_quote_price)
            if eff_cost <= MONEY_ZERO:
                continue
            curr = best_by_product.get(peer.internal_product_id)
            v_name = (peer.vendor.display_name or peer.vendor.name or "") if peer.vendor_id else ""
            if curr is None or eff_cost < curr[0]:
                best_by_product[peer.internal_product_id] = (eff_cost, peer.vendor_id, v_name)

    def _effective_taxonomy(row: VendorProduct) -> tuple[str, str, str]:
        cat = (row.category_text or "").strip()
        subcat = (row.subcategory_text or "").strip()
        itype = (row.item_type_snapshot or "").strip().upper()
        if row.internal_product_id and (not cat or not subcat or not itype):
            resolved = _resolve_product_taxonomy(row.internal_product)
            cat = cat or resolved["category"]
            subcat = subcat or resolved["subcategory"]
            itype = itype or resolved["item_type"]
        return cat or "Uncategorized", subcat, itype

    # Build Category -> Subcategory tree over vendor-scoped dataset (before cat/subcat/q table filter)
    cat_tree: dict[str, dict[str, Any]] = {}
    summary_vendor_ids: set[int] = set()
    summary_repeat_count = 0
    summary_auto_count = 0
    summary_qty = QTY_ZERO
    summary_spend = MONEY_ZERO
    subcat_pairs: set[tuple[str, str]] = set()

    for r in all_rows_for_scope:
        cat, subcat, _ = _effective_taxonomy(r)
        summary_vendor_ids.add(r.vendor_id)
        if r.is_repeat_purchase or (r.purchase_count or 0) >= 2:
            summary_repeat_count += 1
        if r.source_origin == VendorProductSourceOrigin.AUTO_PURCHASE or (r.purchase_count or 0) > 0:
            summary_auto_count += 1
        summary_qty += _qty(r.total_purchased_qty)
        summary_spend += _money(r.total_purchased_amount)
        if subcat:
            subcat_pairs.add((cat, subcat))

        c_entry = cat_tree.setdefault(
            cat,
            {
                "category": cat,
                "sku_count": 0,
                "repeat_count": 0,
                "total_qty": QTY_ZERO,
                "total_spend": MONEY_ZERO,
                "last_purchased_at": None,
                "vendor_ids": set(),
                "subcategories": {},
            },
        )
        c_entry["sku_count"] += 1
        if r.is_repeat_purchase or (r.purchase_count or 0) >= 2:
            c_entry["repeat_count"] += 1
        c_entry["total_qty"] += _qty(r.total_purchased_qty)
        c_entry["total_spend"] += _money(r.total_purchased_amount)
        c_entry["vendor_ids"].add(r.vendor_id)
        if r.last_purchased_at and (c_entry["last_purchased_at"] is None or r.last_purchased_at > c_entry["last_purchased_at"]):
            c_entry["last_purchased_at"] = r.last_purchased_at

        if subcat:
            sc_map = c_entry["subcategories"]
            sc_entry = sc_map.setdefault(
                subcat,
                {
                    "subcategory": subcat,
                    "sku_count": 0,
                    "repeat_count": 0,
                    "total_qty": QTY_ZERO,
                    "total_spend": MONEY_ZERO,
                    "last_purchased_at": None,
                },
            )
            sc_entry["sku_count"] += 1
            if r.is_repeat_purchase or (r.purchase_count or 0) >= 2:
                sc_entry["repeat_count"] += 1
            sc_entry["total_qty"] += _qty(r.total_purchased_qty)
            sc_entry["total_spend"] += _money(r.total_purchased_amount)
            if r.last_purchased_at and (sc_entry["last_purchased_at"] is None or r.last_purchased_at > sc_entry["last_purchased_at"]):
                sc_entry["last_purchased_at"] = r.last_purchased_at

    categories_payload = []
    for c_entry in sorted(cat_tree.values(), key=lambda x: (-x["repeat_count"], -float(x["total_spend"]), x["category"])):
        subcats_list = [
            {
                "subcategory": sc["subcategory"],
                "sku_count": sc["sku_count"],
                "repeat_count": sc["repeat_count"],
                "total_qty": f"{sc['total_qty']:.3f}",
                "total_spend": f"{sc['total_spend']:.2f}",
                "last_purchased_at": sc["last_purchased_at"].isoformat() if sc["last_purchased_at"] else None,
            }
            for sc in sorted(
                c_entry["subcategories"].values(),
                key=lambda x: (-x["repeat_count"], -float(x["total_spend"]), x["subcategory"]),
            )
        ]
        categories_payload.append(
            {
                "category": c_entry["category"],
                "sku_count": c_entry["sku_count"],
                "repeat_count": c_entry["repeat_count"],
                "vendors_count": len(c_entry["vendor_ids"]),
                "total_qty": f"{c_entry['total_qty']:.3f}",
                "total_spend": f"{c_entry['total_spend']:.2f}",
                "last_purchased_at": c_entry["last_purchased_at"].isoformat() if c_entry["last_purchased_at"] else None,
                "subcategories": subcats_list,
            }
        )

    # Filter table rows
    cat_filter = (category or "").strip().lower()
    subcat_filter = (subcategory or "").strip().lower()
    type_filter = (item_type or "").strip().upper()
    origin_filter = (source_origin or "").strip().upper()
    q_filter = (query or "").strip().lower()

    filtered: list[tuple[VendorProduct, str, str, str]] = []
    for r in all_rows_for_scope:
        cat, subcat, itype = _effective_taxonomy(r)
        if cat_filter and cat.lower() != cat_filter:
            continue
        if subcat_filter and subcat.lower() != subcat_filter:
            continue
        if type_filter and itype != type_filter:
            continue
        if repeat_only is True and not (r.is_repeat_purchase or (r.purchase_count or 0) >= 2):
            continue
        if repeat_only is False and (r.is_repeat_purchase or (r.purchase_count or 0) >= 2):
            continue
        if origin_filter and (r.source_origin or "").upper() != origin_filter:
            continue
        if q_filter:
            hay = " ".join(
                filter(
                    None,
                    [
                        r.product_name,
                        r.vendor_sku,
                        cat,
                        subcat,
                        r.material,
                        r.vendor.display_name if r.vendor_id else "",
                        r.vendor.name if r.vendor_id else "",
                        getattr(r.internal_product, "product_code", "") if r.internal_product_id else "",
                    ],
                )
            ).lower()
            if q_filter not in hay:
                continue
        filtered.append((r, cat, subcat, itype))

    sort_key = (sort or "repeat_desc").strip().lower()
    if sort_key == "spend_desc":
        filtered.sort(key=lambda item: (-float(_money(item[0].total_purchased_amount)), -(item[0].purchase_count or 0), item[0].product_name.lower()))
    elif sort_key == "recent_desc":
        filtered.sort(key=lambda item: (item[0].last_purchased_at or date.min, item[0].purchase_count or 0), reverse=True)
    elif sort_key == "cost_asc":
        filtered.sort(key=lambda item: (float(item[0].last_unit_cost or item[0].base_quote_price or Decimal("999999999")), item[0].product_name.lower()))
    elif sort_key == "name_asc":
        filtered.sort(key=lambda item: (item[0].product_name.lower(), item[0].id))
    else:
        filtered.sort(
            key=lambda item: (
                -(item[0].purchase_count or 0),
                -float(_money(item[0].total_purchased_amount)),
                item[0].product_name.lower(),
            )
        )

    def serialize_row(r: VendorProduct, cat: str, subcat: str, itype: str) -> dict[str, Any]:
        inv = getattr(r.internal_product, "inventory_profile", None) if r.internal_product_id else None
        best = best_by_product.get(r.internal_product_id) if r.internal_product_id else None
        prod = r.internal_product if r.internal_product_id else None
        resolved_internal_name = resolve_operational_product_display_name(prod) if prod else None
        resolved_thumb = resolve_operational_product_image_url(prod) if prod else None
        resolved_attrs = resolve_operational_product_attributes(prod) if prod else {}
        return {
            "id": r.id,
            "vendor": r.vendor_id,
            "vendor_name": (r.vendor.display_name or r.vendor.name or "") if r.vendor_id else "",
            "vendor_code": getattr(r.vendor, "vendor_code", "") if r.vendor_id else "",
            "internal_product": r.internal_product_id,
            "internal_product_code": getattr(r.internal_product, "product_code", None) if r.internal_product_id else None,
            "internal_product_name": resolved_internal_name or (getattr(r.internal_product, "name", None) if r.internal_product_id else None),
            "internal_product_thumbnail_url": resolved_thumb,
            "internal_product_attributes": resolved_attrs,
            "inventory_item_id": getattr(inv, "id", None) if inv else None,
            "product_name": r.product_name,
            "vendor_sku": r.vendor_sku or "",
            "category_text": cat,
            "subcategory_text": subcat,
            "item_type_snapshot": itype,
            "material": r.material or "",
            "size_description": r.size_description or "",
            "warranty_months": r.warranty_months,
            "base_quote_price": f"{_money(r.base_quote_price):.2f}",
            "min_order_qty": f"{_qty(r.min_order_qty):.3f}",
            "lead_time_days": r.lead_time_days,
            "active": r.active,
            "notes": r.notes or "",
            "source_origin": r.source_origin,
            "purchase_count": r.purchase_count,
            "total_purchased_qty": f"{_qty(r.total_purchased_qty):.3f}",
            "total_purchased_amount": f"{_money(r.total_purchased_amount):.2f}",
            "last_unit_cost": f"{_money(r.last_unit_cost):.2f}" if r.last_unit_cost is not None else None,
            "avg_unit_cost": f"{_money(r.avg_unit_cost):.2f}" if r.avg_unit_cost is not None else None,
            "min_unit_cost": f"{_money(r.min_unit_cost):.2f}" if r.min_unit_cost is not None else None,
            "max_unit_cost": f"{_money(r.max_unit_cost):.2f}" if r.max_unit_cost is not None else None,
            "first_purchased_at": r.first_purchased_at.isoformat() if r.first_purchased_at else None,
            "last_purchased_at": r.last_purchased_at.isoformat() if r.last_purchased_at else None,
            "last_purchase_reference": r.last_purchase_reference or "",
            "is_repeat_purchase": bool(r.is_repeat_purchase or (r.purchase_count or 0) >= 2),
            "best_market_unit_cost": f"{best[0]:.2f}" if best else None,
            "best_market_vendor_id": best[1] if best else None,
            "best_market_vendor_name": best[2] if best else None,
        }

    serialized_rows = [serialize_row(r, cat, subcat, itype) for (r, cat, subcat, itype) in filtered]
    repeat_highlights = [row for row in serialized_rows if row["is_repeat_purchase"]][:12]

    return {
        "scope_vendor_id": vendor_id,
        "summary": {
            "total_skus": len(all_rows_for_scope),
            "active_skus": sum(1 for r in all_rows_for_scope if r.active),
            "auto_captured_count": summary_auto_count,
            "repeat_skus_count": summary_repeat_count,
            "total_vendors_count": len(summary_vendor_ids),
            "categories_count": len(cat_tree),
            "subcategories_count": len(subcat_pairs),
            "total_purchased_qty": f"{summary_qty:.3f}",
            "total_purchased_spend": f"{summary_spend:.2f}",
        },
        "categories": categories_payload,
        "repeat_highlights": repeat_highlights,
        "count": len(serialized_rows),
        "results": serialized_rows,
    }
