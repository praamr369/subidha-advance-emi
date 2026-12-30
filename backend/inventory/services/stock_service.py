from __future__ import annotations

from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import IntegrityError, models, transaction
from django.db.models import Q, Sum
from django.utils import timezone
from django.utils.crypto import get_random_string

from accounting.services.bridge_posting_service import post_bridge_entry
from accounting.services.journal_posting_service import _log_accounting_event
from accounting.services.operational_accounts_service import ensure_phase3_system_accounts
from accounting.services.purchase_tax_service import (
    build_purchase_tax_snapshot,
    should_post_input_gst,
)
from inventory.models import (
    InventoryItem,
    InventoryLot,
    InventoryLotSourceType,
    InventoryLotStatus,
    PurchaseBill,
    PurchaseBillLine,
    PurchaseBillLineType,
    PurchaseBillStatus,
    SOFT_HOLD_MOVEMENT_TYPES,
    StockLocation,
    StockAdjustment,
    StockAdjustmentStatus,
    StockLedger,
    StockMovementType,
)
from inventory.services.audit_service import log_inventory_event
from inventory.services.purchase_need_reconciliation_service import (
    reconcile_direct_sale_needs_after_inventory_in,
)
from subscriptions.models import AuditLog


def _quantity(value) -> Decimal:
    return Decimal(str(value or "0")).quantize(Decimal("0.001"))


def attach_bulk_stock_quantities(items) -> list[InventoryItem]:
    """
    Precompute physical and reserved stock for many InventoryItems in two
    grouped queries and attach them as per-instance caches, so subsequent
    calls to current_stock_quantity()/reserved_qty()/available_qty() are free.

    Dashboards and readiness reports that loop over every item were issuing
    two SUM queries per item (500+ queries for ~250 items); this collapses
    that to two queries total while reusing the exact same aggregation
    semantics as the model methods.
    """
    rows = list(items)
    if not rows:
        return rows
    item_ids = [item.id for item in rows]

    zero = Decimal("0")
    physical_map: dict[int, tuple[Decimal, Decimal]] = {}
    for agg in (
        StockLedger.objects.filter(inventory_item_id__in=item_ids)
        .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
        .values("inventory_item_id")
        .annotate(total_in=Sum("quantity_in"), total_out=Sum("quantity_out"))
    ):
        physical_map[agg["inventory_item_id"]] = (
            Decimal(str(agg["total_in"] or zero)),
            Decimal(str(agg["total_out"] or zero)),
        )

    reserved_map: dict[int, tuple[Decimal, Decimal]] = {}
    for agg in (
        StockLedger.objects.filter(
            inventory_item_id__in=item_ids,
            movement_type__in=[StockMovementType.SALE_RESERVE, StockMovementType.SALE_RELEASE],
        )
        .values("inventory_item_id")
        .annotate(reserved_in=Sum("quantity_in"), reserved_out=Sum("quantity_out"))
    ):
        reserved_map[agg["inventory_item_id"]] = (
            Decimal(str(agg["reserved_in"] or zero)),
            Decimal(str(agg["reserved_out"] or zero)),
        )

    for item in rows:
        total_in, total_out = physical_map.get(item.id, (zero, zero))
        item._physical_stock_cache = (
            total_in - total_out + Decimal(str(item.opening_stock_qty or zero))
        )
        reserved_in, reserved_out = reserved_map.get(item.id, (zero, zero))
        item._reserved_stock_cache = max(zero, reserved_in - reserved_out)
    return rows


def _money(value) -> Decimal:
    return Decimal(str(value or "0.00")).quantize(Decimal("0.01"))


def generate_stock_adjustment_number(*, adjustment_date=None) -> str:
    effective_date = adjustment_date or timezone.localdate()
    date_part = effective_date.strftime("%Y%m%d")
    while True:
        candidate = f"ADJ-{date_part}-{get_random_string(4).upper()}"
        if not StockAdjustment.objects.filter(adjustment_no=candidate).exists():
            return candidate


def _normalize_purchase_bill_lines(*, lines: list[dict], tax_mode: str) -> list[dict]:
    normalized_lines: list[dict] = []
    if not lines:
        raise ValueError("At least one purchase bill line is required.")

    for line in lines:
        inventory_item = line.get("inventory_item")
        raw_line_type = str(
            line.get("line_type")
            or (PurchaseBillLineType.GOODS if inventory_item is not None else PurchaseBillLineType.SERVICE)
        ).strip().upper()
        if raw_line_type not in {PurchaseBillLineType.GOODS, PurchaseBillLineType.SERVICE}:
            raise ValueError("Purchase bill line_type must be GOODS or SERVICE.")

        description = str(line.get("description") or "").strip()
        if raw_line_type == PurchaseBillLineType.GOODS:
            if not isinstance(inventory_item, InventoryItem):
                raise ValueError("Each goods purchase bill line must reference an inventory item.")
            if not inventory_item.stock_tracking_enabled:
                raise ValueError("Purchase bill goods lines require stock-tracked inventory items.")
            if not description:
                description = (
                    str(getattr(inventory_item.product, "name", "") or inventory_item.sku or "")
                ).strip()
        else:
            inventory_item = None
            if not description:
                description = "Van Fare / Service"

        quantity = _quantity(line.get("quantity") if line.get("quantity") not in (None, "") else "1.000")
        if quantity <= Decimal("0.000"):
            raise ValueError("Purchase bill quantity must be greater than zero.")

        unit_cost = _money(line.get("unit_cost"))
        taxable_value = _money(line.get("taxable_value"))
        if taxable_value <= Decimal("0.00"):
            taxable_value = _money(quantity * unit_cost)

        tax_amount = Decimal("0.00") if tax_mode == "NON_GST" else _money(line.get("tax_amount"))
        line_total = _money(line.get("line_total"))
        computed_total = _money(taxable_value + tax_amount)
        if line_total <= Decimal("0.00"):
            line_total = computed_total
        elif line_total != computed_total:
            raise ValueError("Purchase bill line total must equal taxable value plus tax amount.")

        normalized_lines.append(
            {
                "line_type": raw_line_type,
                "inventory_item": inventory_item,
                "description": description,
                "quantity": quantity,
                "unit_cost": unit_cost,
                "taxable_value": taxable_value,
                "tax_amount": tax_amount,
                "line_total": line_total,
            }
        )

    return normalized_lines


def _replace_purchase_bill_lines(*, purchase_bill: PurchaseBill, lines: list[dict]):
    purchase_bill.lines.all().delete()
    PurchaseBillLine.objects.bulk_create(
        [
            PurchaseBillLine(
                purchase_bill=purchase_bill,
                line_type=line.get("line_type", PurchaseBillLineType.GOODS),
                inventory_item=line["inventory_item"],
                description=line.get("description", ""),
                quantity=line["quantity"],
                unit_cost=line["unit_cost"],
                taxable_value=line["taxable_value"],
                tax_amount=line["tax_amount"],
                line_total=line["line_total"],
            )
            for line in lines
        ]
    )


@transaction.atomic
def upsert_purchase_bill_draft(
    *,
    bill_no: str,
    bill_date,
    vendor,
    tax_mode: str,
    branch=None,
    stock_location=None,
    finance_account=None,
    notes: str = "",
    lines: list[dict],
    purchase_bill_id: int | None = None,
    performed_by=None,
):
    normalized_lines = _normalize_purchase_bill_lines(lines=lines, tax_mode=str(tax_mode).strip().upper())
    subtotal = sum((_money(line["taxable_value"]) for line in normalized_lines), Decimal("0.00"))
    tax_total = sum((_money(line["tax_amount"]) for line in normalized_lines), Decimal("0.00"))
    grand_total = sum((_money(line["line_total"]) for line in normalized_lines), Decimal("0.00"))

    if purchase_bill_id is None:
        purchase_bill = PurchaseBill(
            bill_no=bill_no,
            bill_date=bill_date,
            vendor=vendor,
            tax_mode=tax_mode,
            branch=branch,
            stock_location=stock_location,
            finance_account=finance_account,
            notes=notes,
            subtotal=subtotal,
            tax_total=tax_total,
            grand_total=grand_total,
            tax_profile_snapshot={},
        )
        purchase_bill.tax_profile_snapshot = build_purchase_tax_snapshot(purchase_bill=purchase_bill)
        purchase_bill.save()
        _replace_purchase_bill_lines(purchase_bill=purchase_bill, lines=normalized_lines)
        _log_accounting_event(
            event="INVENTORY_PURCHASE_BILL_CREATED",
            instance=purchase_bill,
            performed_by=performed_by,
            metadata={
                "purchase_bill_id": purchase_bill.id,
                "bill_no": purchase_bill.bill_no,
                "vendor_id": purchase_bill.vendor_id,
                "branch_id": purchase_bill.branch_id,
                "stock_location_id": purchase_bill.stock_location_id,
                "line_count": len(normalized_lines),
                "grand_total": f"{grand_total:.2f}",
            },
        )
        return purchase_bill

    purchase_bill = PurchaseBill.objects.select_for_update(of=("self",)).get(pk=purchase_bill_id)
    if purchase_bill.status != PurchaseBillStatus.DRAFT:
        raise ValueError("Only draft purchase bills can be edited.")

    purchase_bill.bill_no = bill_no
    purchase_bill.bill_date = bill_date
    purchase_bill.vendor = vendor
    purchase_bill.tax_mode = tax_mode
    purchase_bill.branch = branch
    purchase_bill.stock_location = stock_location
    purchase_bill.finance_account = finance_account
    purchase_bill.notes = notes
    purchase_bill.subtotal = subtotal
    purchase_bill.tax_total = tax_total
    purchase_bill.grand_total = grand_total
    purchase_bill.tax_profile_snapshot = build_purchase_tax_snapshot(purchase_bill=purchase_bill)
    purchase_bill.save()
    _replace_purchase_bill_lines(purchase_bill=purchase_bill, lines=normalized_lines)
    _log_accounting_event(
        event="INVENTORY_PURCHASE_BILL_UPDATED",
        instance=purchase_bill,
        performed_by=performed_by,
        metadata={
            "purchase_bill_id": purchase_bill.id,
            "bill_no": purchase_bill.bill_no,
            "vendor_id": purchase_bill.vendor_id,
            "branch_id": purchase_bill.branch_id,
            "stock_location_id": purchase_bill.stock_location_id,
            "line_count": len(normalized_lines),
            "grand_total": f"{grand_total:.2f}",
        },
    )
    return purchase_bill


def resolve_default_stock_location(
    inventory_item,
    stock_location: StockLocation | None = None,
) -> StockLocation | None:
    """Resolve the stock location for a StockLedger entry so movements are never orphaned with NULL location.

    Priority:
    1. Explicit ``stock_location`` passed by caller.
    2. ``inventory_item.default_stock_location``
    3. ``inventory_item.preferred_stock_location``
    4. Primary active branch's active SHOWROOM (or first active location).
    5. The sole active StockLocation if the database has only one.
    """
    if stock_location is not None:
        return stock_location
    if inventory_item is not None:
        if getattr(inventory_item, "default_stock_location_id", None):
            return inventory_item.default_stock_location
        if getattr(inventory_item, "preferred_stock_location_id", None):
            return inventory_item.preferred_stock_location
    primary_showroom = (
        StockLocation.objects.filter(
            is_active=True,
            branch__is_primary=True,
            location_type="SHOWROOM",
        )
        .order_by("id")
        .first()
    )
    if primary_showroom is not None:
        return primary_showroom
    primary_any = (
        StockLocation.objects.filter(is_active=True, branch__is_primary=True)
        .order_by("id")
        .first()
    )
    if primary_any is not None:
        return primary_any
    active_locs = list(StockLocation.objects.filter(is_active=True).order_by("id")[:2])
    if len(active_locs) == 1:
        return active_locs[0]
    return None


def _build_auto_lot_code(
    *,
    inventory_item: InventoryItem,
    source_type: str,
    vendor=None,
    document_no: str = "",
    line_id=None,
) -> str:
    sku_part = "".join(ch for ch in (inventory_item.sku or getattr(inventory_item.product, "product_code", "") or "ITEM").upper() if ch.isalnum())[:12] or "ITEM"
    doc_part = "".join(ch for ch in (document_no or "").upper() if ch.isalnum() or ch == "-")[:20]
    if source_type == InventoryLotSourceType.MANUFACTURED:
        prefix = "MFG"
    elif source_type == InventoryLotSourceType.OUTSOURCED:
        prefix = f"OUT-V{vendor.id}" if vendor is not None else "OUT"
    elif vendor is not None:
        prefix = f"V{vendor.id}"
    else:
        prefix = source_type[:6]
    base = f"LOT-{prefix}-{doc_part or sku_part}-{sku_part}"
    if line_id is not None:
        base = f"{base}-{line_id}"
    return base[:80]


def create_inventory_lot_for_inbound(
    *,
    inventory_item: InventoryItem,
    stock_location: StockLocation | None,
    quantity_in: Decimal,
    unit_cost: Decimal = Decimal("0.00"),
    received_date=None,
    source_type: str = InventoryLotSourceType.VENDOR_PURCHASE,
    vendor=None,
    source_model: str,
    source_id: str,
    document_no: str = "",
    lot_code: str = "",
    line_id=None,
    notes: str = "",
    created_by=None,
) -> tuple[InventoryLot | None, bool]:
    """Create (idempotently) an InventoryLot for inbound stock to trace vendor/outsource/manufacturing origin."""
    qty = _quantity(quantity_in)
    if qty <= Decimal("0.000"):
        return None, False

    explicit_code = (lot_code or "").strip().upper()
    if not inventory_item.lot_tracking_enabled and not explicit_code:
        return None, False

    existing = InventoryLot.objects.filter(source_model=source_model, source_id=str(source_id)).first()
    if existing is not None:
        return existing, False

    resolved_location = resolve_default_stock_location(inventory_item, stock_location)
    candidate_code = explicit_code or _build_auto_lot_code(
        inventory_item=inventory_item,
        source_type=source_type,
        vendor=vendor,
        document_no=document_no,
        line_id=line_id,
    )
    # Ensure uniqueness on (inventory_item, lot_code, stock_location)
    if InventoryLot.objects.filter(
        inventory_item=inventory_item,
        lot_code=candidate_code,
        stock_location=resolved_location,
    ).exists():
        suffix = get_random_string(4).upper()
        candidate_code = f"{candidate_code[:75]}-{suffix}"

    cost = Decimal(str(unit_cost or "0.00")).quantize(Decimal("0.01"))
    lot_qr = f"SUBIDHA-LOT:{candidate_code}"[:120]
    lot = InventoryLot.objects.create(
        inventory_item=inventory_item,
        stock_location=resolved_location,
        lot_code=candidate_code,
        barcode=candidate_code[:80],
        qr_code=lot_qr,
        received_date=received_date or timezone.localdate(),
        quantity_received=qty,
        quantity_on_hand=qty,
        unit_cost=cost,
        source_type=source_type,
        vendor=vendor,
        status=InventoryLotStatus.ACTIVE,
        source_model=source_model,
        source_id=str(source_id),
        notes=notes,
        created_by=created_by,
    )
    return lot, True


def deduct_inventory_lot_for_outbound(
    *,
    inventory_lot_id: int,
    inventory_item: InventoryItem,
    quantity_out: Decimal,
) -> InventoryLot:
    """Lock and deduct outbound quantity from a specific vendor/source lot."""
    qty = _quantity(quantity_out)
    if qty <= Decimal("0.000"):
        raise ValueError("Outbound lot quantity must be greater than zero.")

    lot = InventoryLot.objects.select_for_update().get(pk=inventory_lot_id)
    if lot.inventory_item_id != inventory_item.id:
        raise ValueError(
            f"Lot {lot.lot_code} belongs to a different inventory item / SKU."
        )
    if lot.status != InventoryLotStatus.ACTIVE:
        raise ValueError(
            f"Lot {lot.lot_code} is {lot.status} and cannot be sold."
        )
    available = _quantity(lot.quantity_on_hand)
    if available < qty:
        vendor_label = f" ({lot.vendor.name})" if lot.vendor_id else ""
        raise ValueError(
            f"Insufficient stock in lot {lot.lot_code}{vendor_label}. "
            f"Available: {available:.3f}, requested: {qty:.3f}."
        )
    new_qty = available - qty
    lot.quantity_on_hand = new_qty
    if new_qty == Decimal("0.000"):
        lot.status = InventoryLotStatus.CLOSED
    lot.save(update_fields=["quantity_on_hand", "status", "updated_at"])
    return lot


def create_stock_ledger_entry(
    *,
    inventory_item,
    movement_type: str,
    movement_date,
    quantity_in: Decimal = Decimal("0.000"),
    quantity_out: Decimal = Decimal("0.000"),
    stock_location: StockLocation | None = None,
    inventory_lot: InventoryLot | None = None,
    reference_model: str,
    reference_id: str,
    notes: str = "",
    posted_by=None,
    posted_journal_entry=None,
) -> tuple[StockLedger, bool]:
    explicit_location = stock_location is not None or bool(
        getattr(inventory_item, "default_stock_location_id", None)
    )
    stock_location = resolve_default_stock_location(inventory_item, stock_location)

    lookup = {
        "inventory_item": inventory_item,
        "movement_type": movement_type,
        "reference_model": reference_model,
        "reference_id": str(reference_id),
    }
    existing = StockLedger.objects.filter(**lookup).first()
    if existing is not None:
        return existing, False

    # Rent/lease handovers take real stock out of the building, so they are
    # guarded against overselling exactly like an EMI delivery.
    outbound_guard_types = {
        StockMovementType.EMI_DELIVERY_OUT,
        StockMovementType.DELIVERY_OUT,
        StockMovementType.RENT_HANDOVER_OUT,
        StockMovementType.LEASE_HANDOVER_OUT,
    }
    qty_out = _quantity(quantity_out)
    if movement_type in outbound_guard_types and qty_out > Decimal("0.000"):
        if stock_location is None or not explicit_location:
            location_available = _quantity(inventory_item.current_stock_quantity())
        else:
            aggregate = (
                inventory_item.stock_ledger.exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
                .filter(stock_location=stock_location)
                .aggregate(total_in=Sum("quantity_in"), total_out=Sum("quantity_out"))
            )
            location_total_in = _quantity(aggregate.get("total_in"))
            location_total_out = _quantity(aggregate.get("total_out"))
            opening_at_location = Decimal("0.000")
            if inventory_item.default_stock_location_id == stock_location.id:
                opening_at_location = _quantity(inventory_item.opening_stock_qty)
            location_available = opening_at_location + location_total_in - location_total_out
        if location_available < qty_out:
            raise ValueError(
                "Insufficient stock for outbound movement. "
                f"Available at location: {location_available:.3f}, requested: {qty_out:.3f}."
            )

    try:
        entry = StockLedger.objects.create(
            inventory_item=inventory_item,
            movement_type=movement_type,
            movement_date=movement_date,
            stock_location=stock_location,
            inventory_lot=inventory_lot,
            quantity_in=_quantity(quantity_in),
            quantity_out=qty_out,
            reference_model=reference_model,
            reference_id=str(reference_id),
            warehouse_name=getattr(stock_location, "name", ""),
            notes=notes,
            posted_by=posted_by,
            posted_journal_entry=posted_journal_entry,
        )
        # Sync stock tracking status after any ledger movement
        from inventory.models import InventoryItem
        InventoryItem.sync_stock_tracking_status(inventory_item.id)
        
        return entry, True
    except (IntegrityError, ValidationError):
        existing = StockLedger.objects.filter(**lookup).first()
        if existing is None:
            raise
        return existing, False


def post_invoice_stock_movements(*, invoice, posted_by=None) -> dict:
    created_count = 0
    existing_count = 0
    invoice_lines = list(invoice.lines.select_related("inventory_item", "inventory_item__product").all())
    explicit_line_inv_ids = {ln.inventory_item_id for ln in invoice_lines if ln.inventory_item_id}
    direct_sale = getattr(invoice, "direct_sale", None)
    has_explicit_accessory_selection = False
    if direct_sale is not None:
        snap = getattr(direct_sale, "tax_profile_snapshot", None) or {}
        if snap.get("accessories_configured") or direct_sale.lines.filter(is_accessory=True).exists():
            has_explicit_accessory_selection = True

    for line in invoice_lines:
        if not line.inventory_item_id or not line.inventory_item.stock_tracking_enabled:
            continue
        ref_id = f"{invoice.id}:{line.id}"
        existing_entry = StockLedger.objects.filter(
            inventory_item=line.inventory_item,
            movement_type=StockMovementType.SALE_OUT,
            reference_model="BillingInvoiceLine",
            reference_id=ref_id,
        ).first()
        selected_lot = None
        if existing_entry is None and line.inventory_lot_id:
            selected_lot = deduct_inventory_lot_for_outbound(
                inventory_lot_id=line.inventory_lot_id,
                inventory_item=line.inventory_item,
                quantity_out=line.quantity,
            )
        elif existing_entry is not None:
            selected_lot = existing_entry.inventory_lot
        _, created = create_stock_ledger_entry(
            inventory_item=line.inventory_item,
            movement_type=StockMovementType.SALE_OUT,
            movement_date=invoice.invoice_date,
            stock_location=(selected_lot.stock_location if selected_lot and selected_lot.stock_location_id else line.inventory_item.default_stock_location),
            inventory_lot=selected_lot,
            quantity_out=line.quantity,
            reference_model="BillingInvoiceLine",
            reference_id=ref_id,
            notes=invoice.document_no or "",
            posted_by=posted_by,
            posted_journal_entry=invoice.posted_journal_entry,
        )
        created_count += 1 if created else 0
        existing_count += 0 if created else 1

        if has_explicit_accessory_selection:
            continue

        # Also maintain bundled / attached accessories & raw materials (e.g. Commercial Plyboard for a Bed)
        processed_acc_ids = set(explicit_line_inv_ids)

        # 1. ProductRelationship (PIM catalog)
        product = line.inventory_item.product if line.inventory_item else line.product
        variant_sku = (
            getattr(line, "sku_snapshot", None)
            or getattr(line.inventory_item, "sku", None)
            or getattr(product, "sku", None)
        )

        from products_core.models import ProductRelationship
        from django.db.models import Q as _Q

        rel_filter = _Q()
        if product:
            rel_filter |= _Q(product=product)
            try:
                from products_pim.models import ProductVariant
                pv = ProductVariant.objects.filter(operational_product_id=product.id).select_related("product").first()
                if pv and pv.product and pv.product.source_product_id:
                    rel_filter |= _Q(product_id=pv.product.source_product_id)
            except Exception:
                pass

        if variant_sku:
            rel_filter |= _Q(parent_variant_sku=variant_sku)

        candidate_rels = []
        if rel_filter:
            candidate_rels = list(
                ProductRelationship.objects.filter(rel_filter)
                .select_related("related_product", "related_product__inventory_profile")
                .distinct()
            )

        for rel in candidate_rels:
            if rel.parent_variant_sku and variant_sku and rel.parent_variant_sku != variant_sku:
                continue
            if rel.parent_variant_sku and not variant_sku:
                continue

            rel_inv = None
            if rel.related_variant_sku:
                rel_inv = InventoryItem.objects.filter(sku=rel.related_variant_sku).first()
            if not rel_inv and rel.related_product:
                rel_inv = getattr(rel.related_product, "inventory_profile", None)
            if not rel_inv and rel.related_product_id:
                rel_inv = InventoryItem.objects.filter(product_id=rel.related_product_id).first()

            if not rel_inv or not rel_inv.stock_tracking_enabled or rel_inv.id in processed_acc_ids:
                continue
            processed_acc_ids.add(rel_inv.id)
            bundled_qty = line.quantity * Decimal(str(rel.quantity or 1))
            loc = rel_inv.default_stock_location or (line.inventory_item.default_stock_location if line.inventory_item else None)
            rel_type = (getattr(rel, "relationship_type", None) or "accessory").title()
            rel_prod_name = (
                getattr(rel.related_product, "name", None)
                if getattr(rel, "related_product", None)
                else getattr(rel_inv, "name", "")
            ) or "Accessory"
            _, rel_created = create_stock_ledger_entry(
                inventory_item=rel_inv,
                movement_type=StockMovementType.SALE_OUT,
                movement_date=invoice.invoice_date,
                stock_location=loc,
                quantity_out=bundled_qty,
                reference_model="BillingInvoiceLine",
                reference_id=f"{invoice.id}:{line.id}:bundled:{rel.id}",
                notes=f"{invoice.document_no or ''} (Bundled {rel_type}: {rel_prod_name})",
                posted_by=posted_by,
                posted_journal_entry=invoice.posted_journal_entry,
            )
            created_count += 1 if rel_created else 0
            existing_count += 0 if rel_created else 1

        # 2. FinishedGoodAccessoryLink (Inventory FG profile)
        if line.inventory_item and hasattr(line.inventory_item, "accessory_links"):
            for link in line.inventory_item.accessory_links.filter(
                is_default_included=True
            ).select_related("accessory", "accessory__product", "accessory__default_stock_location").all():
                acc_inv = link.accessory
                if not acc_inv or not acc_inv.stock_tracking_enabled or acc_inv.id in processed_acc_ids:
                    continue
                processed_acc_ids.add(acc_inv.id)
                pim_rel = None
                if acc_inv.product_id:
                    from products_core.models import ProductRelationship
                    if variant_sku:
                        pim_rel = ProductRelationship.objects.filter(
                            related_product_id=acc_inv.product_id,
                            parent_variant_sku=variant_sku,
                        ).first()
                    if not pim_rel and line.inventory_item and line.inventory_item.product and hasattr(line.inventory_item.product, "related_products"):
                        pim_rel = line.inventory_item.product.related_products.filter(
                            related_product=acc_inv.product
                        ).first()
                acc_ratio = Decimal(str(pim_rel.quantity)) if pim_rel and pim_rel.quantity else Decimal(str(getattr(link, "quantity", None) or 1))
                bundled_qty = line.quantity * acc_ratio
                acc_name = acc_inv.product.name if acc_inv.product else (acc_inv.sku or "Accessory")
                _, rel_created = create_stock_ledger_entry(
                    inventory_item=acc_inv,
                    movement_type=StockMovementType.SALE_OUT,
                    movement_date=invoice.invoice_date,
                    stock_location=acc_inv.default_stock_location or line.inventory_item.default_stock_location,
                    quantity_out=bundled_qty,
                    reference_model="BillingInvoiceLine",
                    reference_id=f"{invoice.id}:{line.id}:fg_acc:{link.id}",
                    notes=f"{invoice.document_no or ''} (Linked Accessory: {acc_name})",
                    posted_by=posted_by,
                    posted_journal_entry=invoice.posted_journal_entry,
                )
                created_count += 1 if rel_created else 0
                existing_count += 0 if rel_created else 1
    return {"created_count": created_count, "existing_count": existing_count}


def post_credit_note_stock_movements(*, note, posted_by=None) -> dict:
    created_count = 0
    existing_count = 0
    note_lines = list(note.lines.select_related("inventory_item", "inventory_item__product").all())
    explicit_note_inv_ids = {ln.inventory_item_id for ln in note_lines if ln.inventory_item_id}
    orig_invoice = getattr(note, "original_invoice", None)
    orig_sale = getattr(orig_invoice, "direct_sale", None) if orig_invoice else None
    has_explicit_accessory_selection = False
    if orig_sale is not None:
        snap = getattr(orig_sale, "tax_profile_snapshot", None) or {}
        if snap.get("accessories_configured") or orig_sale.lines.filter(is_accessory=True).exists():
            has_explicit_accessory_selection = True

    for line in note_lines:
        if not line.inventory_item_id or not line.inventory_item.stock_tracking_enabled:
            continue
        _, created = create_stock_ledger_entry(
            inventory_item=line.inventory_item,
            movement_type=StockMovementType.SALE_RETURN_IN,
            movement_date=note.note_date,
            stock_location=line.inventory_item.default_stock_location,
            quantity_in=line.quantity,
            reference_model="BillingCreditNoteLine",
            reference_id=f"{note.id}:{line.id}",
            notes=note.note_no or "",
            posted_by=posted_by,
            posted_journal_entry=note.posted_journal_entry,
        )
        created_count += 1 if created else 0
        existing_count += 0 if created else 1

        if has_explicit_accessory_selection:
            continue

        # Also return bundled / attached accessories & raw materials into stock
        processed_acc_ids = set(explicit_note_inv_ids)

        # 1. ProductRelationship (PIM catalog)
        product = line.inventory_item.product if line.inventory_item else line.product
        variant_sku = (
            getattr(line, "sku_snapshot", None)
            or getattr(line.inventory_item, "sku", None)
            or getattr(product, "sku", None)
        )

        from products_core.models import ProductRelationship
        from django.db.models import Q as _Q

        rel_filter = _Q()
        if product:
            rel_filter |= _Q(product=product)
            try:
                from products_pim.models import ProductVariant
                pv = ProductVariant.objects.filter(operational_product_id=product.id).select_related("product").first()
                if pv and pv.product and pv.product.source_product_id:
                    rel_filter |= _Q(product_id=pv.product.source_product_id)
            except Exception:
                pass

        if variant_sku:
            rel_filter |= _Q(parent_variant_sku=variant_sku)

        candidate_rels = []
        if rel_filter:
            candidate_rels = list(
                ProductRelationship.objects.filter(rel_filter)
                .select_related("related_product", "related_product__inventory_profile")
                .distinct()
            )

        for rel in candidate_rels:
            if rel.parent_variant_sku and variant_sku and rel.parent_variant_sku != variant_sku:
                continue
            if rel.parent_variant_sku and not variant_sku:
                continue

            rel_inv = None
            if rel.related_variant_sku:
                rel_inv = InventoryItem.objects.filter(sku=rel.related_variant_sku).first()
            if not rel_inv and rel.related_product:
                rel_inv = getattr(rel.related_product, "inventory_profile", None)
            if not rel_inv and rel.related_product_id:
                rel_inv = InventoryItem.objects.filter(product_id=rel.related_product_id).first()

            if not rel_inv or not rel_inv.stock_tracking_enabled or rel_inv.id in processed_acc_ids:
                continue
            processed_acc_ids.add(rel_inv.id)
            bundled_qty = line.quantity * Decimal(str(rel.quantity or 1))
            loc = rel_inv.default_stock_location or (line.inventory_item.default_stock_location if line.inventory_item else None)
            rel_type = (getattr(rel, "relationship_type", None) or "accessory").title()
            rel_prod_name = (
                getattr(rel.related_product, "name", None)
                if getattr(rel, "related_product", None)
                else getattr(rel_inv, "name", "")
            ) or "Accessory"
            _, rel_created = create_stock_ledger_entry(
                inventory_item=rel_inv,
                movement_type=StockMovementType.SALE_RETURN_IN,
                movement_date=note.note_date,
                stock_location=loc,
                quantity_in=bundled_qty,
                reference_model="BillingCreditNoteLine",
                reference_id=f"{note.id}:{line.id}:bundled:{rel.id}",
                notes=f"{note.note_no or ''} (Bundled Return {rel_type}: {rel_prod_name})",
                posted_by=posted_by,
                posted_journal_entry=note.posted_journal_entry,
            )
            created_count += 1 if rel_created else 0
            existing_count += 0 if rel_created else 1

        # 2. FinishedGoodAccessoryLink (Inventory FG profile)
        if line.inventory_item and hasattr(line.inventory_item, "accessory_links"):
            for link in line.inventory_item.accessory_links.filter(
                is_default_included=True
            ).select_related("accessory", "accessory__product", "accessory__default_stock_location").all():
                acc_inv = link.accessory
                if not acc_inv or not acc_inv.stock_tracking_enabled or acc_inv.id in processed_acc_ids:
                    continue
                processed_acc_ids.add(acc_inv.id)
                pim_rel = None
                if acc_inv.product_id:
                    from products_core.models import ProductRelationship
                    if variant_sku:
                        pim_rel = ProductRelationship.objects.filter(
                            related_product_id=acc_inv.product_id,
                            parent_variant_sku=variant_sku,
                        ).first()
                    if not pim_rel and line.inventory_item and line.inventory_item.product and hasattr(line.inventory_item.product, "related_products"):
                        pim_rel = line.inventory_item.product.related_products.filter(
                            related_product=acc_inv.product
                        ).first()
                acc_ratio = Decimal(str(pim_rel.quantity)) if pim_rel and pim_rel.quantity else Decimal(str(getattr(link, "quantity", None) or 1))
                bundled_qty = line.quantity * acc_ratio
                acc_name = acc_inv.product.name if acc_inv.product else (acc_inv.sku or "Accessory")
                _, rel_created = create_stock_ledger_entry(
                    inventory_item=acc_inv,
                    movement_type=StockMovementType.SALE_RETURN_IN,
                    movement_date=note.note_date,
                    stock_location=acc_inv.default_stock_location or line.inventory_item.default_stock_location,
                    quantity_in=bundled_qty,
                    reference_model="BillingCreditNoteLine",
                    reference_id=f"{note.id}:{line.id}:fg_acc:{link.id}",
                    notes=f"{note.note_no or ''} (Linked Return Accessory: {acc_name})",
                    posted_by=posted_by,
                    posted_journal_entry=note.posted_journal_entry,
                )
                created_count += 1 if rel_created else 0
                existing_count += 0 if rel_created else 1
    return {"created_count": created_count, "existing_count": existing_count}


def post_debit_note_stock_movements(*, note, posted_by=None) -> dict:
    created_count = 0
    existing_count = 0
    for line in note.lines.select_related("inventory_item", "inventory_item__product").all():
        if not line.inventory_item_id or not line.inventory_item.stock_tracking_enabled:
            continue
        _, created = create_stock_ledger_entry(
            inventory_item=line.inventory_item,
            movement_type=StockMovementType.ADJUSTMENT_OUT,
            movement_date=note.note_date,
            stock_location=line.inventory_item.default_stock_location,
            quantity_out=line.quantity,
            reference_model="BillingDebitNoteLine",
            reference_id=f"{note.id}:{line.id}",
            notes=note.note_no or "",
            posted_by=posted_by,
            posted_journal_entry=note.posted_journal_entry,
        )
        created_count += 1 if created else 0
        existing_count += 0 if created else 1
    return {"created_count": created_count, "existing_count": existing_count}


@transaction.atomic
def approve_stock_adjustment(*, stock_adjustment_id: int, approved_by):
    adjustment = StockAdjustment.objects.select_for_update(of=("self",)).get(pk=stock_adjustment_id)
    if adjustment.status == StockAdjustmentStatus.APPROVED:
        return adjustment, False
    if adjustment.status in {StockAdjustmentStatus.POSTED, StockAdjustmentStatus.CANCELLED}:
        raise ValueError("Only draft stock adjustments can be approved.")
    if not (adjustment.reason or "").strip():
        raise ValueError("Reason is required before approving a stock adjustment.")

    adjustment.status = StockAdjustmentStatus.APPROVED
    adjustment.approved_by = approved_by
    adjustment.approved_at = timezone.now()
    adjustment.save(update_fields=["status", "approved_by", "approved_at", "updated_at"])
    log_inventory_event(
        action_type=AuditLog.ActionType.STOCK_ADJUSTMENT_APPROVED,
        instance=adjustment,
        performed_by=approved_by,
        event="STOCK_ADJUSTMENT_APPROVED",
        metadata={
            "adjustment_id": adjustment.id,
            "adjustment_no": adjustment.adjustment_no,
            "reason": adjustment.reason,
        },
    )
    return adjustment, True


UNIT_COST_REQUIRED_BEFORE_POSTING_MSG = (
    "Unit cost is required before posting this stock adjustment."
)
UNIT_COST_REQUIRED_CODE = "UNIT_COST_REQUIRED"

# Adjustment line valuation readiness states (display/contract only — these
# never change posting math, journal rules, or ledger immutability).
VALUATION_STATUS_READY = "READY"
VALUATION_STATUS_MISSING_UNIT_COST = "MISSING_UNIT_COST"
VALUATION_STATUS_NOT_APPLICABLE = "NOT_APPLICABLE"

# Statuses where line unit cost may still be set safely before any ledger /
# journal mutation has happened. Posting/cancellation are excluded.
_EDITABLE_PRE_POSTING_STATUSES = {
    StockAdjustmentStatus.DRAFT,
    StockAdjustmentStatus.APPROVED,
}


def resolve_effective_unit_cost(line) -> Decimal | None:
    """Resolve the effective unit cost used for valuation/posting.

    Preference order mirrors :func:`post_stock_adjustment` exactly so readiness
    previews never diverge from real posting behaviour:
      1. explicit line ``unit_cost_snapshot`` (frozen override)
      2. item ``standard_unit_cost`` fallback
      3. ``None`` when neither exists — never silently 0.
    """
    if line.unit_cost_snapshot is not None:
        return _money(line.unit_cost_snapshot)
    std = getattr(line.inventory_item, "standard_unit_cost", None)
    if std is not None:
        return _money(std)
    return None


def compute_adjustment_line_readiness(line) -> dict:
    """Return display-only valuation readiness for a single adjustment line.

    Missing cost is reported as ``None`` (unknown), never coerced to 0.
    """
    effective = resolve_effective_unit_cost(line)
    qty_abs = abs(_quantity(line.quantity_delta))
    has_standard_cost = getattr(line.inventory_item, "standard_unit_cost", None) is not None
    if effective is None:
        return {
            "effective_unit_cost": None,
            "line_valuation": None,
            "valuation_status": VALUATION_STATUS_MISSING_UNIT_COST,
            "has_standard_cost": has_standard_cost,
            "requires_unit_cost": True,
            "line_blocker": UNIT_COST_REQUIRED_BEFORE_POSTING_MSG,
        }
    line_valuation = _money(qty_abs * effective)
    return {
        "effective_unit_cost": effective,
        "line_valuation": line_valuation,
        "valuation_status": VALUATION_STATUS_READY,
        "has_standard_cost": has_standard_cost,
        "requires_unit_cost": False,
        "line_blocker": None,
    }


def compute_adjustment_posting_readiness(adjustment) -> dict:
    """Return whether an adjustment can be posted plus human-readable blockers.

    This is a read-only inspection used by the API list/detail payload and by
    the controlled posting error response. It does not mutate anything and does
    not relax the posting guard in :func:`post_stock_adjustment`.
    """
    blockers: list[str] = []
    line_errors: list[dict] = []
    lines = list(adjustment.lines.select_related("inventory_item").order_by("id"))

    if adjustment.status != StockAdjustmentStatus.APPROVED:
        blockers.append("Only approved stock adjustments can be posted.")
    if not (adjustment.reason or "").strip():
        blockers.append("Reason is required before posting a stock adjustment.")
    if not lines:
        blockers.append("Stock adjustment lines are required before posting.")

    missing_cost = False
    for line in lines:
        readiness = compute_adjustment_line_readiness(line)
        if readiness["requires_unit_cost"]:
            missing_cost = True
            line_errors.append(
                {
                    "line_id": line.id,
                    "inventory_item": line.inventory_item_id,
                    "code": UNIT_COST_REQUIRED_CODE,
                    "detail": UNIT_COST_REQUIRED_BEFORE_POSTING_MSG,
                }
            )
    if missing_cost:
        blockers.append(UNIT_COST_REQUIRED_BEFORE_POSTING_MSG)

    return {
        "can_post": not blockers,
        "posting_blockers": blockers,
        "line_errors": line_errors,
        "requires_unit_cost": missing_cost,
        "valuation_status": (
            VALUATION_STATUS_NOT_APPLICABLE
            if not lines
            else VALUATION_STATUS_MISSING_UNIT_COST
            if missing_cost
            else VALUATION_STATUS_READY
        ),
    }


@transaction.atomic
def set_stock_adjustment_line_unit_costs(*, stock_adjustment_id: int, unit_costs: dict, performed_by=None):
    """Set line ``unit_cost_snapshot`` values before posting (DRAFT/APPROVED).

    ``unit_costs`` maps line id -> unit cost (Decimal/str/number, or None to
    clear). Only the unit cost is touched — quantities, reasons, and ledger rows
    are never altered here. Refuses POSTED/CANCELLED so posted ledger valuation
    can never be retro-edited.
    """
    adjustment = (
        StockAdjustment.objects.select_for_update(of=("self",))
        .prefetch_related("lines")
        .get(pk=stock_adjustment_id)
    )
    if adjustment.status not in _EDITABLE_PRE_POSTING_STATUSES:
        raise ValueError(
            "Unit cost can only be edited while the adjustment is draft or approved (pre-posting)."
        )

    lines_by_id = {line.id: line for line in adjustment.lines.all()}
    updated = 0
    for raw_line_id, raw_cost in (unit_costs or {}).items():
        try:
            line_id = int(raw_line_id)
        except (TypeError, ValueError):
            raise ValueError(f"Invalid line id: {raw_line_id!r}.")
        line = lines_by_id.get(line_id)
        if line is None:
            raise ValueError(f"Line {line_id} does not belong to this adjustment.")
        if raw_cost in (None, ""):
            new_cost = None
        else:
            new_cost = _money(raw_cost)
            if new_cost < Decimal("0.00"):
                raise ValueError("Unit cost cannot be negative.")
        if line.unit_cost_snapshot != new_cost:
            line.unit_cost_snapshot = new_cost
            line.save(update_fields=["unit_cost_snapshot", "updated_at"])
            updated += 1

    log_inventory_event(
        action_type=AuditLog.ActionType.STOCK_ADJUSTMENT_UPDATED,
        instance=adjustment,
        performed_by=performed_by,
        event="STOCK_ADJUSTMENT_LINE_UNIT_COST_SET",
        metadata={
            "adjustment_id": adjustment.id,
            "adjustment_no": adjustment.adjustment_no,
            "updated_line_count": updated,
        },
    )
    return adjustment, updated


@transaction.atomic
def post_stock_adjustment(*, stock_adjustment_id: int, posted_by):
    adjustment = (
        StockAdjustment.objects.select_for_update(of=("self",))
        .prefetch_related("lines", "lines__inventory_item")
        .get(pk=stock_adjustment_id)
    )
    if adjustment.status == StockAdjustmentStatus.POSTED:
        return adjustment, False
    if adjustment.status != StockAdjustmentStatus.APPROVED:
        raise ValueError("Only approved stock adjustments can be posted.")
    if not (adjustment.reason or "").strip():
        raise ValueError("Reason is required before posting a stock adjustment.")

    lines_list = list(
        adjustment.lines.select_related("inventory_item").order_by("id")
    )
    if not lines_list:
        raise ValueError("Stock adjustment lines are required before posting.")

    adjustment_amount = Decimal("0.00")
    for line in lines_list:
        if line.unit_cost_snapshot is not None:
            resolved_unit_cost = _money(line.unit_cost_snapshot)
        else:
            std = line.inventory_item.standard_unit_cost
            if std is None:
                raise ValueError(UNIT_COST_REQUIRED_BEFORE_POSTING_MSG)
            resolved_unit_cost = _money(std)

        qty_abs = abs(_quantity(line.quantity_delta))
        line_valuation = _money(qty_abs * resolved_unit_cost)
        adjustment_amount += line_valuation

        save_fields = ["valuation_amount_snapshot", "updated_at"]
        line.valuation_amount_snapshot = line_valuation
        if line.unit_cost_snapshot is None:
            line.unit_cost_snapshot = resolved_unit_cost
            save_fields.insert(0, "unit_cost_snapshot")
        line.save(update_fields=save_fields)

    created_count = 0
    existing_count = 0
    for line in lines_list:
        movement_type = (
            StockMovementType.ADJUSTMENT_IN
            if line.quantity_delta > 0
            else StockMovementType.ADJUSTMENT_OUT
        )
        kwargs = {
            "quantity_in": line.quantity_delta if line.quantity_delta > 0 else Decimal("0.000"),
            "quantity_out": abs(line.quantity_delta) if line.quantity_delta < 0 else Decimal("0.000"),
        }
        _, created = create_stock_ledger_entry(
            inventory_item=line.inventory_item,
            movement_type=movement_type,
            movement_date=adjustment.adjustment_date,
            reference_model="StockAdjustmentLine",
            reference_id=f"{adjustment.id}:{line.id}",
            stock_location=adjustment.stock_location or line.inventory_item.default_stock_location,
            notes=adjustment.adjustment_no,
            posted_by=posted_by,
            **kwargs,
        )
        created_count += 1 if created else 0
        existing_count += 0 if created else 1

        # Sync linked ProductVariant quantity if present
        core_prod = line.inventory_item.product
        if core_prod:
            try:
                from products_pim.models import ProductVariant
                line.inventory_item._physical_stock_cache = None
                new_qty = int(line.inventory_item.current_stock_quantity())
                ProductVariant.objects.filter(operational_product=core_prod).update(quantity_on_hand=new_qty)
            except Exception:
                pass

    adjustment.status = StockAdjustmentStatus.POSTED
    adjustment.posted_by = posted_by
    adjustment.posted_at = timezone.now()
    adjustment_journal = None
    if adjustment_amount > Decimal("0.00"):
        accounts = ensure_phase3_system_accounts()
        movement_side = next(
            (line.quantity_delta for line in lines_list if line.quantity_delta != 0),
            Decimal("0.000"),
        )
        journal_lines = (
            [
                {
                    "chart_account": accounts["INVENTORY_ASSET"],
                    "description": adjustment.adjustment_no,
                    "debit_amount": adjustment_amount,
                    "credit_amount": Decimal("0.00"),
                },
                {
                    "chart_account": accounts["INVENTORY_ADJUSTMENT"],
                    "description": adjustment.reason,
                    "debit_amount": Decimal("0.00"),
                    "credit_amount": adjustment_amount,
                },
            ]
            if movement_side > 0
            else [
                {
                    "chart_account": accounts["INVENTORY_ADJUSTMENT"],
                    "description": adjustment.reason,
                    "debit_amount": adjustment_amount,
                    "credit_amount": Decimal("0.00"),
                },
                {
                    "chart_account": accounts["INVENTORY_ASSET"],
                    "description": adjustment.adjustment_no,
                    "debit_amount": Decimal("0.00"),
                    "credit_amount": adjustment_amount,
                },
            ]
        )
        adjustment_journal, _ = post_bridge_entry(
            source_instance=adjustment,
            purpose="STOCK_ADJUSTMENT",
            entry_date=adjustment.adjustment_date,
            memo=f"Stock adjustment {adjustment.adjustment_no}",
            lines=journal_lines,
            voucher_type="STOCK_ADJUSTMENT",
            source_type="STOCK_ADJUSTMENT",
            source_reference=adjustment.adjustment_no,
            trace_metadata={
                "stock_adjustment_id": adjustment.id,
                "stock_location_id": adjustment.stock_location_id,
                "reason": adjustment.reason,
                "line_count": adjustment.lines.count(),
            },
            posted_by=posted_by,
        )
    adjustment.posted_journal_entry = adjustment_journal
    adjustment.save(
        update_fields=[
            "status",
            "posted_by",
            "posted_at",
            "posted_journal_entry",
            "updated_at",
        ]
    )
    log_inventory_event(
        action_type=AuditLog.ActionType.STOCK_ADJUSTMENT_POSTED,
        instance=adjustment,
        performed_by=posted_by,
        event="STOCK_ADJUSTMENT_POSTED",
        metadata={
            "adjustment_id": adjustment.id,
            "adjustment_no": adjustment.adjustment_no,
            "reason": adjustment.reason,
            "created_count": created_count,
            "existing_count": existing_count,
        },
    )
    reconcile_direct_sale_needs_after_inventory_in(
        product_ids={line.inventory_item.product_id for line in lines_list},
        actor=posted_by,
    )
    return adjustment, True


def sync_inventory_item_cost_on_receipt(item: InventoryItem | None, unit_cost) -> None:
    """Update last purchase unit cost (preserving positive existing cost on free ₹0 lines)
    and transition stock tracking status to STOCK_ACTIVE."""
    if item is None:
        return
    update_fields = []
    if unit_cost is not None and (Decimal(str(unit_cost)) > Decimal("0.00") or item.purchase_unit_cost is None):
        item.purchase_unit_cost = Decimal(str(unit_cost))
        update_fields.append("purchase_unit_cost")
    if item.stock_tracking_status != InventoryItem.StockTrackingStatus.STOCK_ACTIVE:
        item.stock_tracking_status = InventoryItem.StockTrackingStatus.STOCK_ACTIVE
        update_fields.append("stock_tracking_status")
    if update_fields:
        update_fields.append("updated_at")
        item.save(update_fields=update_fields)


@transaction.atomic
def post_purchase_bill(*, purchase_bill_id: int, posted_by):
    purchase_bill = (
        PurchaseBill.objects.select_for_update(of=("self",))
        .select_related("vendor", "finance_account", "finance_account__chart_account")
        .prefetch_related("lines", "lines__inventory_item")
        .get(pk=purchase_bill_id)
    )
    if purchase_bill.status == PurchaseBillStatus.POSTED and purchase_bill.posted_journal_entry_id:
        return purchase_bill, False
    if purchase_bill.status not in {PurchaseBillStatus.APPROVED, PurchaseBillStatus.POSTED}:
        raise ValueError("Only approved purchase bills can be posted.")

    accounts = ensure_phase3_system_accounts()
    inventory_total = Decimal("0.00")
    inventory_tax = Decimal("0.00")
    service_total = Decimal("0.00")
    service_tax = Decimal("0.00")
    tax_total = Decimal("0.00")
    created_count = 0
    existing_count = 0

    for line in purchase_bill.lines.all():
        line_taxable = Decimal(str(line.taxable_value or "0.00"))
        line_tax = Decimal(str(line.tax_amount or "0.00"))
        tax_total += line_tax
        if line.line_type == PurchaseBillLineType.SERVICE or not line.inventory_item_id:
            service_total += line_taxable
            service_tax += line_tax
            continue

        inventory_total += line_taxable
        inventory_tax += line_tax
        resolved_loc = purchase_bill.stock_location or line.inventory_item.default_stock_location
        lot, _ = create_inventory_lot_for_inbound(
            inventory_item=line.inventory_item,
            stock_location=resolved_loc,
            quantity_in=line.quantity,
            unit_cost=line.unit_cost,
            received_date=purchase_bill.bill_date,
            source_type=InventoryLotSourceType.VENDOR_PURCHASE,
            vendor=purchase_bill.vendor,
            source_model="PurchaseBillLine",
            source_id=f"{purchase_bill.id}:{line.id}",
            document_no=purchase_bill.bill_no,
            lot_code=getattr(line, "lot_code", ""),
            line_id=line.id,
            notes=f"Purchase Bill {purchase_bill.bill_no}",
            created_by=posted_by,
        )
        _, created = create_stock_ledger_entry(
            inventory_item=line.inventory_item,
            movement_type=StockMovementType.PURCHASE_IN,
            movement_date=purchase_bill.bill_date,
            stock_location=resolved_loc,
            inventory_lot=lot,
            quantity_in=line.quantity,
            reference_model="PurchaseBillLine",
            reference_id=f"{purchase_bill.id}:{line.id}",
            notes=purchase_bill.bill_no,
            posted_by=posted_by,
        )
        created_count += 1 if created else 0
        existing_count += 0 if created else 1
        sync_inventory_item_cost_on_receipt(line.inventory_item, line.unit_cost)

    credit_account = (
        purchase_bill.finance_account.chart_account
        if purchase_bill.finance_account_id
        else accounts["ACCOUNTS_PAYABLE"]
    )
    post_input_gst = should_post_input_gst()
    inventory_debit_amount = inventory_total if post_input_gst else inventory_total + inventory_tax
    service_debit_amount = service_total if post_input_gst else service_total + service_tax
    service_expense_account = accounts.get("DELIVERY_EXPENSE") or accounts["PURCHASE_EXPENSE"]
    lines = []
    if inventory_debit_amount > 0:
        lines.append(
            {
                "chart_account": accounts["INVENTORY_ASSET"],
                "description": purchase_bill.bill_no,
                "debit_amount": inventory_debit_amount,
                "credit_amount": Decimal("0.00"),
            }
        )
    if service_debit_amount > 0:
        lines.append(
            {
                "chart_account": service_expense_account,
                "description": f"Service / Van Fare {purchase_bill.bill_no}",
                "debit_amount": service_debit_amount,
                "credit_amount": Decimal("0.00"),
            }
        )
    if tax_total > 0 and post_input_gst:
        lines.append(
            {
                "chart_account": accounts["INPUT_GST"],
                "description": f"Input GST {purchase_bill.bill_no}",
                "debit_amount": tax_total,
                "credit_amount": Decimal("0.00"),
            }
        )
    lines.append(
        {
            "chart_account": credit_account,
            "description": purchase_bill.bill_no,
            "debit_amount": Decimal("0.00"),
            "credit_amount": purchase_bill.grand_total,
        }
    )

    journal_entry, _ = post_bridge_entry(
        source_instance=purchase_bill,
        purpose="PURCHASE_BILL",
        entry_date=purchase_bill.bill_date,
        memo=f"Purchase bill {purchase_bill.bill_no}",
        lines=lines,
        voucher_type="PURCHASE_BILL",
        source_type="PURCHASE_BILL",
        source_reference=purchase_bill.bill_no,
        source_document_no=purchase_bill.bill_no,
        source_event_date=purchase_bill.bill_date,
        trace_metadata={
            "purchase_bill_id": purchase_bill.id,
            "vendor_id": purchase_bill.vendor_id,
            "finance_account_id": purchase_bill.finance_account_id,
            "stock_location_id": purchase_bill.stock_location_id,
            "itc_claimable": post_input_gst,
            "supplier_gst_as_cost": bool(tax_total > 0 and not post_input_gst),
        },
        posted_by=posted_by,
    )
    purchase_bill.posted_journal_entry = journal_entry
    purchase_bill.status = PurchaseBillStatus.POSTED
    purchase_bill.tax_profile_snapshot = build_purchase_tax_snapshot(purchase_bill=purchase_bill)
    purchase_bill.save(update_fields=["posted_journal_entry", "status", "tax_profile_snapshot", "updated_at"])

    from accounting.services.vendor_ledger_service import append_vendor_ledger_entry
    append_vendor_ledger_entry(
        vendor_id=purchase_bill.vendor_id,
        entry_type="PURCHASE_BILL",
        source_type="ACCOUNTING_PURCHASE_BILL",
        source_id=purchase_bill.id,
        source_reference=purchase_bill.bill_no,
        debit=purchase_bill.grand_total,
        credit=Decimal("0.00"),
        created_by=posted_by,
        notes=f"Purchase bill {purchase_bill.bill_no}",
    )

    _log_accounting_event(
        event="INVENTORY_PURCHASE_BILL_POSTED",
        instance=purchase_bill,
        performed_by=posted_by,
        metadata={
            "purchase_bill_id": purchase_bill.id,
            "created_count": created_count,
            "existing_count": existing_count,
            "journal_entry_id": journal_entry.id,
        },
    )
    purchased_product_ids = {
        line.inventory_item.product_id
        for line in purchase_bill.lines.all()
        if line.inventory_item_id and line.inventory_item.product_id
    }
    reconcile_direct_sale_needs_after_inventory_in(
        product_ids=purchased_product_ids,
        actor=posted_by,
    )
    if purchase_bill.vendor_id and purchased_product_ids:
        from accounting.services.vendor_catalog_intelligence_service import (
            sync_vendor_catalog_from_purchases,
        )

        sync_vendor_catalog_from_purchases(
            vendor_id=purchase_bill.vendor_id,
            product_ids=purchased_product_ids,
        )
    return purchase_bill, True


def build_stock_summary(
    *,
    item_id: int | None = None,
    stock_item_type: str | None = None,
    branch_id: int | None = None,
):
    from inventory.models import SOFT_HOLD_MOVEMENT_TYPES, StockMovementType
    from inventory.services.demand_planning_service import calculate_product_demand_bulk

    queryset = InventoryItem.objects.select_related("product", "default_stock_location").all()
    if item_id:
        queryset = queryset.filter(pk=item_id)
    if stock_item_type:
        queryset = queryset.filter(stock_item_type=stock_item_type)
    if branch_id:
        queryset = queryset.filter(
            models.Q(default_stock_location__branch_id=branch_id)
            | models.Q(stock_ledger__stock_location__branch_id=branch_id)
        ).distinct()

    items = list(queryset)
    if not items:
        return {"count": 0, "results": []}

    item_ids = [i.id for i in items]
    product_ids = [i.product_id for i in items]

    # Bulk physical stock: SUM(in) - SUM(out) excluding soft-hold movements, per item
    phys_qs = (
        StockLedger.objects.filter(inventory_item_id__in=item_ids)
        .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
        .values("inventory_item_id")
        .annotate(total_in=models.Sum("quantity_in"), total_out=models.Sum("quantity_out"))
    )
    phys_map = {row["inventory_item_id"]: row for row in phys_qs}

    # Bulk reserved qty: SALE_RESERVE (in) minus SALE_RELEASE (out), per item
    reserve_qs = (
        StockLedger.objects.filter(
            inventory_item_id__in=item_ids,
            movement_type__in=[StockMovementType.SALE_RESERVE, StockMovementType.SALE_RELEASE],
        )
        .values("inventory_item_id")
        .annotate(reserved_in=models.Sum("quantity_in"), reserved_out=models.Sum("quantity_out"))
    )
    reserve_map = {row["inventory_item_id"]: row for row in reserve_qs}

    # Bulk demand — 5 queries total regardless of item count
    demand_map = calculate_product_demand_bulk(product_ids)

    ZERO = Decimal("0.000")

    rows = []
    for item in items:
        opening = Decimal(str(item.opening_stock_qty or ZERO))
        phys = phys_map.get(item.id, {})
        on_hand = (
            Decimal(str(phys.get("total_in") or ZERO))
            - Decimal(str(phys.get("total_out") or ZERO))
            + opening
        )
        res = reserve_map.get(item.id, {})
        reserved = max(
            ZERO,
            Decimal(str(res.get("reserved_in") or ZERO)) - Decimal(str(res.get("reserved_out") or ZERO)),
        )
        available = max(ZERO, on_hand - reserved)

        demand = demand_map.get(item.product_id, {
            "winners_pending_delivery": 0, "direct_sale_orders": 0, "rent_lease_commitments": 0,
        })
        rows.append(
            {
                "item_id": item.id,
                "product_id": item.product_id,
                "product_code": item.product.product_code,
                "product_name": item.product.name,
                "sku": item.sku,
                "unit_of_measure": item.unit_of_measure,
                "stock_tracking_enabled": item.stock_tracking_enabled,
                "stock_item_type": item.stock_item_type,
                "delivery_stock_bridge_enabled": item.delivery_stock_bridge_enabled,
                "opening_stock_qty": f"{opening:.3f}",
                "reorder_level_qty": f"{item.reorder_level_qty:.3f}",
                "on_hand_qty": f"{on_hand:.3f}",
                "reserved_qty": f"{reserved:.3f}",
                "available_qty": f"{available:.3f}",
                "incoming_qty": "0.000",
                "required_for_winners": str(demand["winners_pending_delivery"]),
                "required_for_confirmed_orders": str(
                    int(demand["direct_sale_orders"]) + int(demand["rent_lease_commitments"])
                ),
                "is_below_reorder": on_hand <= item.reorder_level_qty,
                "default_stock_location_id": item.default_stock_location_id,
                "default_stock_location_code": getattr(item.default_stock_location, "code", None),
                "default_stock_location_name": getattr(item.default_stock_location, "name", None),
                "branch_id": getattr(item.default_stock_location, "branch_id", None),
                "category": getattr(item.product, "category", "") or "",
                "subcategory": getattr(item.product, "subcategory", "") or "",
                "hsn_sac_code": getattr(item.product, "hsn_sac_code", "") or "",
                "gst_rate": str(getattr(item.product, "gst_rate", "0.00") or "0.00"),
                "base_price": str(getattr(item.product, "base_price", "0.00") or "0.00"),
                "standard_unit_cost": str(item.standard_unit_cost or "0.00"),
                "valuation_amount": str((on_hand * Decimal(str(item.standard_unit_cost or "0.00"))).quantize(Decimal("0.01"))),
                "stock_tracking_status": getattr(item, "stock_tracking_status", "PREPARED_NO_STOCK") or "PREPARED_NO_STOCK",
                "lifecycle_status": getattr(item.product, "lifecycle_status", "ACTIVE") or "ACTIVE",
            }
        )

    total_on_hand = sum(Decimal(r["on_hand_qty"]) for r in rows)
    total_reserved = sum(Decimal(r["reserved_qty"]) for r in rows)
    total_available = sum(Decimal(r["available_qty"]) for r in rows)
    total_valuation = sum(Decimal(r["valuation_amount"]) for r in rows)
    in_stock_count = sum(1 for r in rows if Decimal(r["on_hand_qty"]) > 0 and not r["is_below_reorder"])
    low_stock_count = sum(1 for r in rows if Decimal(r["on_hand_qty"]) > 0 and r["is_below_reorder"])
    out_of_stock_count = sum(1 for r in rows if Decimal(r["on_hand_qty"]) <= 0)

    total_fg_in = sum(
        (Decimal(str(phys_map.get(item.id, {}).get("total_in") or ZERO)) + Decimal(str(item.opening_stock_qty or ZERO)))
        for item in items if item.stock_item_type == "FINISHED_GOOD"
    )
    total_fg_out = sum(
        Decimal(str(phys_map.get(item.id, {}).get("total_out") or ZERO))
        for item in items if item.stock_item_type == "FINISHED_GOOD"
    )

    return {
        "count": len(rows),
        "summary": {
            "total_on_hand_qty": f"{total_on_hand:.3f}",
            "total_reserved_qty": f"{total_reserved:.3f}",
            "total_available_qty": f"{total_available:.3f}",
            "total_valuation_amount": f"{total_valuation:.2f}",
            "in_stock_count": in_stock_count,
            "low_stock_count": low_stock_count,
            "out_of_stock_count": out_of_stock_count,
            "total_fg_in_qty": f"{total_fg_in:.3f}",
            "total_fg_out_qty": f"{total_fg_out:.3f}",
        },
        "results": rows,
    }


def build_stock_ledger(
    *,
    item_id: int | None = None,
    location_id: int | None = None,
    start_date=None,
    end_date=None,
    movement_type: str | None = None,
    reference_model: str | None = None,
    branch_id: int | None = None,
    direct_sale_id: int | None = None,
    direct_sale_return_id: int | None = None,
    exchange_return_id: int | None = None,
    purchase_return_id: int | None = None,
    credit_note_id: int | None = None,
    search: str | None = None,
    reference_search: str | None = None,
    page: int = 1,
    page_size: int = 50,
):
    queryset = StockLedger.objects.select_related(
        "inventory_item",
        "inventory_item__product",
        "posted_by",
        "stock_location",
    ).all()
    if item_id:
        queryset = queryset.filter(inventory_item_id=item_id)
    if start_date:
        queryset = queryset.filter(movement_date__gte=start_date)
    if end_date:
        queryset = queryset.filter(movement_date__lte=end_date)
    if location_id:
        queryset = queryset.filter(stock_location_id=location_id)
    if branch_id:
        queryset = queryset.filter(
            Q(stock_location__branch_id=branch_id) | Q(stock_location__isnull=True)
        )
    if movement_type:
        movement_types = [value.strip().upper() for value in str(movement_type).split(",") if value.strip()]
        if movement_types:
            queryset = queryset.filter(movement_type__in=movement_types)
    if reference_model:
        queryset = queryset.filter(reference_model__iexact=str(reference_model).strip())
    if direct_sale_id:
        from billing.models import BillingInvoice

        invoice_ids = list(BillingInvoice.objects.filter(direct_sale_id=direct_sale_id).values_list("id", flat=True))
        sale_q = Q()
        for invoice_id in invoice_ids:
            sale_q |= Q(reference_model="BillingInvoiceLine", reference_id__startswith=f"{invoice_id}:")
        queryset = queryset.filter(sale_q) if sale_q else queryset.none()
    if direct_sale_return_id:
        queryset = queryset.filter(reference_model="DirectSaleReturnLine", reference_id__startswith=f"{direct_sale_return_id}:")
    if exchange_return_id:
        queryset = queryset.filter(
            Q(reference_model="DirectSaleReturnLine", reference_id__startswith=f"{exchange_return_id}:")
            | Q(reference_model="DirectSaleExchangeReplacement", reference_id__startswith=f"{exchange_return_id}:")
        )
    if purchase_return_id:
        queryset = queryset.filter(reference_model="PurchaseReturnLine", reference_id__startswith=f"{purchase_return_id}:")
    if credit_note_id:
        queryset = queryset.filter(reference_model="BillingCreditNoteLine", reference_id__startswith=f"{credit_note_id}:")

    # Deep search: product name, SKU, product code, notes, or reference ID
    if search:
        queryset = queryset.filter(
            Q(inventory_item__product__name__icontains=search)
            | Q(inventory_item__sku__icontains=search)
            | Q(inventory_item__product__product_code__icontains=search)
            | Q(reference_id__icontains=search)
            | Q(notes__icontains=search)
        )

    # Reference traceability: search by invoice ID or delivery ID
    if reference_search:
        queryset = queryset.filter(reference_id__icontains=reference_search)

    queryset = queryset.order_by("-movement_date", "-created_at", "-id")

    # Calculate totals across entire filtered dataset BEFORE pagination
    total_count = queryset.count()
    from django.db.models import Sum, DecimalField
    totals = queryset.aggregate(
        total_in=Sum('quantity_in', output_field=DecimalField()),
        total_out=Sum('quantity_out', output_field=DecimalField())
    )
    total_in = totals['total_in'] or Decimal('0.000')
    total_out = totals['total_out'] or Decimal('0.000')

    # Apply pagination
    page = max(1, page)
    page_size = min(page_size, 500)  # Cap at 500
    start_idx = (page - 1) * page_size
    end_idx = start_idx + page_size
    paginated_queryset = queryset[start_idx:end_idx]

    num_pages = (total_count + page_size - 1) // page_size

    from inventory.services.stock_ledger_service import resolve_stock_ledger_references
    from inventory.services.valuation_service import compute_product_costing_summary

    page_rows = list(paginated_queryset)
    ref_map = resolve_stock_ledger_references(page_rows)
    costing_cache = {}
    results = []
    for row in page_rows:
        inv_id = row.inventory_item_id
        if inv_id not in costing_cache:
            costing_cache[inv_id] = compute_product_costing_summary(inventory_item=row.inventory_item)
        c = costing_cache[inv_id]
        ref_meta = ref_map.get(row.id) or {}
        results.append(
            {
                "id": row.id,
                "inventory_item_id": row.inventory_item_id,
                "product_code": row.inventory_item.product.product_code,
                "product_name": row.inventory_item.product.name,
                "stock_item_type": row.inventory_item.stock_item_type,
                "movement_type": row.movement_type,
                "quantity_in": f"{row.quantity_in:.3f}",
                "quantity_out": f"{row.quantity_out:.3f}",
                "movement_date": row.movement_date.isoformat(),
                "stock_location_id": row.stock_location_id,
                "stock_location_code": getattr(row.stock_location, "code", None),
                "stock_location_name": getattr(row.stock_location, "name", None),
                "branch_id": getattr(row.stock_location, "branch_id", None),
                "reference_model": row.reference_model,
                "reference_id": row.reference_id,
                "source_type": ref_meta.get("source_type"),
                "source_label": ref_meta.get("source_label"),
                "source_href": ref_meta.get("source_href"),
                "secondary_label": ref_meta.get("secondary_label"),
                "secondary_href": ref_meta.get("secondary_href"),
                "notes": row.notes,
                "posted_by_username": getattr(row.posted_by, "username", None),
                "posted_journal_entry_id": row.posted_journal_entry_id,
                "product_cost": c["product_cost"],
                "accessories_cost": c["accessories_cost"],
                "all_accessories_cost": c["all_accessories_cost"],
                "total_cost": c["total_cost"],
                "selling_price": c["selling_price"],
                "net_profit": c["net_profit"],
                "profit_margin_percent": c["profit_margin_percent"],
            }
        )

    return {
        "count": total_count,
        "page": page,
        "page_size": page_size,
        "num_pages": num_pages,
        "total_in": f"{total_in:.3f}",
        "total_out": f"{total_out:.3f}",
        "results": results,
    }


def build_stock_adjustments(
    *,
    status: str | None = None,
    search: str | None = None,
    page: int = 1,
    page_size: int = 50,
):
    """Build paginated stock adjustments with KPI counts at database level."""
    queryset = StockAdjustment.objects.select_related(
        "stock_location", "created_by", "approved_by", "posted_by"
    ).prefetch_related("lines", "lines__inventory_item", "lines__inventory_item__product").all()

    # Filter by status if provided
    if status:
        status = status.strip().upper()
        queryset = queryset.filter(status=status)

    # Search by adjustment number or reason
    if search:
        search = search.strip()
        queryset = queryset.filter(
            Q(adjustment_no__icontains=search) | Q(reason__icontains=search)
        )

    # Order by date and creation time
    queryset = queryset.order_by("-adjustment_date", "-created_at", "-id")

    # Calculate KPI counts for each status at database level (entire filtered dataset)
    all_adjustments = StockAdjustment.objects.all()
    kpi_counts = all_adjustments.values("status").annotate(count=models.Count("id"))
    kpi_map = {item["status"]: item["count"] for item in kpi_counts}

    # Get total count for pagination
    total_count = queryset.count()

    # Apply pagination
    page = max(1, page)
    page_size = min(page_size, 500)  # Cap at 500
    start_idx = (page - 1) * page_size
    end_idx = start_idx + page_size
    paginated_queryset = queryset[start_idx:end_idx]

    num_pages = (total_count + page_size - 1) // page_size

    results = []
    for row in paginated_queryset:
        posting_readiness = compute_adjustment_posting_readiness(row)
        lines_out = []
        for adj_line in row.lines.all():
            readiness = compute_adjustment_line_readiness(adj_line)
            eff = readiness["effective_unit_cost"]
            lv = readiness["line_valuation"]
            item = adj_line.inventory_item
            product = getattr(item, "product", None)
            lines_out.append({
                "id": adj_line.id,
                "inventory_item_id": adj_line.inventory_item_id,
                "inventory_item_sku": getattr(item, "sku", None),
                "product_code": getattr(product, "product_code", None),
                "product_name": getattr(product, "name", None),
                "quantity_delta": f"{adj_line.quantity_delta:.3f}",
                "unit_cost_snapshot": f"{adj_line.unit_cost_snapshot:.2f}" if adj_line.unit_cost_snapshot else None,
                "valuation_amount_snapshot": f"{adj_line.valuation_amount_snapshot:.2f}" if adj_line.valuation_amount_snapshot else None,
                "effective_unit_cost": f"{eff:.2f}" if eff is not None else None,
                "line_valuation": f"{lv:.2f}" if lv is not None else None,
                "requires_unit_cost": readiness["requires_unit_cost"],
                "valuation_status": readiness["valuation_status"],
                "notes": adj_line.notes,
            })
        result = {
            "id": row.id,
            "adjustment_no": row.adjustment_no,
            "adjustment_date": row.adjustment_date.isoformat(),
            "status": row.status,
            "stock_location_id": row.stock_location_id,
            "stock_location_name": getattr(row.stock_location, "name", None),
            "reason": row.reason,
            "lines": lines_out,
            "requires_unit_cost": posting_readiness["requires_unit_cost"],
            "can_post": posting_readiness["can_post"],
            "posting_blockers": posting_readiness["posting_blockers"],
            "valuation_status": posting_readiness["valuation_status"],
            "created_by_username": getattr(row.created_by, "username", None),
            "approved_by_username": getattr(row.approved_by, "username", None),
            "posted_by_username": getattr(row.posted_by, "username", None),
            "created_at": row.created_at.isoformat(),
        }
        results.append(result)

    return {
        "count": total_count,
        "page": page,
        "page_size": page_size,
        "num_pages": num_pages,
        "draft_count": kpi_map.get("DRAFT", 0),
        "approved_count": kpi_map.get("APPROVED", 0),
        "posted_count": kpi_map.get("POSTED", 0),
        "results": results,
    }
