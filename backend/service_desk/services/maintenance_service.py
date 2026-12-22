"""Business logic for Finished Goods, Rental Asset, and Sold Goods Maintenance.

Handles:
- MaintenanceOrder creation from Finished Goods stock, RentalAsset units, or Sold Goods
- Dispatching Finished Goods into Own Maintenance Warehouse or Vendor Warehouse via paired TRANSFER_OUT/TRANSFER_IN
- Tracking stock & assets currently held inside Vendor Maintenance Warehouses vs Own Workshop
- Updating RentalAsset status cleanly (UNDER_REPAIR -> AVAILABLE / RETIRED) without double-counting stock
- Outbound + return transport costs, workshop labour, vendor repair bills, raw materials, & customer van fare
- Initial cost estimates + post-maintenance over-estimate/under-estimate variance
- Balanced double-entry accounting ledger posting & settlement
- Vendor Warehouse Stock + Maintenance Cost Report
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from django.db import transaction
from django.db.models import F, Q, Sum
from django.utils import timezone

from accounting.models import (
    AccountingPostingProfile,
    ChartOfAccount,
    ChartOfAccountType,
    EmployeeProfile,
    FinanceAccount,
    FinanceAccountCoaMapping,
    JournalEntryType,
    Vendor,
)
from accounting.services.journal_posting_service import (
    create_journal_entry,
    post_journal_entry,
)
from billing.models import BillingInvoice, DirectSale
from contracts.models import Subscription
from customers.models import Customer
from deliveries.services.rental_asset_lifecycle_service import (
    mark_asset_available,
    mark_asset_under_repair,
    retire_asset,
)
from deliveries.services.return_inspection_service import release_returned_asset
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    SOFT_HOLD_MOVEMENT_TYPES,
    ServiceCatalogItem,
    StockLedger,
    StockLocation,
    StockLocationType,
    StockMovementType,
)
from inventory.services.stock_movement_service import post_movement
from products_core.models import Product, RentalAsset
from service_desk.models import (
    MONEY_ZERO,
    MaintenanceLocationMode,
    MaintenanceMaterialEntryKind,
    MaintenanceOrder,
    MaintenanceOrderEvent,
    MaintenanceOrderLaborLine,
    MaintenanceOrderMaterial,
    MaintenanceOrderStatus,
    MaintenanceSourceType,
    MaintenanceWageType,
    MaintenanceWorkStage,
    ServiceTechnician,
    ServiceWarrantyRequest,
)
from subscriptions.enums import RentalAssetStatus


def _money(val: Any) -> Decimal:
    return Decimal(str(val if val not in (None, "") else MONEY_ZERO)).quantize(Decimal("0.01"))


def _qty(val: Any) -> Decimal:
    return Decimal(str(val if val not in (None, "") else "1.000")).quantize(Decimal("0.001"))


def _record_event(
    *,
    order: MaintenanceOrder,
    event_type: str,
    actor=None,
    note: str = "",
    payload: dict[str, Any] | None = None,
) -> MaintenanceOrderEvent:
    return MaintenanceOrderEvent.objects.create(
        maintenance_order=order,
        event_type=event_type,
        actor=actor,
        note=(note or "").strip(),
        payload=payload or {},
    )


def ensure_maintenance_location(
    *,
    location_mode: str,
    vendor: Vendor | None = None,
    location_id: int | None = None,
) -> StockLocation:
    """Resolve or provision Own Maintenance Warehouse or Vendor Maintenance Warehouse StockLocation."""
    if location_id:
        loc = StockLocation.objects.select_related("vendor").get(pk=location_id)
        if location_mode == MaintenanceLocationMode.VENDOR_WAREHOUSE and vendor and loc.vendor_id is None:
            loc.vendor = vendor
            if loc.location_type != StockLocationType.VENDOR_WAREHOUSE:
                loc.location_type = StockLocationType.VENDOR_WAREHOUSE
            loc.save(update_fields=["vendor", "location_type", "updated_at"])
        return loc

    if location_mode == MaintenanceLocationMode.VENDOR_WAREHOUSE:
        if vendor is None:
            raise ValueError("Vendor selection is required when sending items to a Vendor Warehouse.")
        existing = (
            StockLocation.objects.filter(
                vendor=vendor,
                location_type=StockLocationType.VENDOR_WAREHOUSE,
                is_active=True,
            )
            .order_by("id")
            .first()
        )
        if existing is not None:
            return existing
        code = f"VND-MAINT-{vendor.id}"[:30]
        base_name = f"Vendor Maintenance - {vendor.name}"[:110]
        name = base_name
        suffix = 1
        while StockLocation.objects.filter(name=name).exists():
            suffix += 1
            name = f"{base_name[:102]} ({suffix})"
        loc, created = StockLocation.objects.get_or_create(
            code=code,
            defaults={
                "name": name,
                "location_type": StockLocationType.VENDOR_WAREHOUSE,
                "vendor": vendor,
                "phone": (vendor.phone or vendor.whatsapp or "")[:20],
                "address": vendor.address or "",
                "is_active": True,
                "notes": f"Auto-created Vendor Maintenance Warehouse for {vendor.name}.",
            },
        )
        if not created and (loc.vendor_id != vendor.id or not loc.is_active):
            loc.vendor = vendor
            loc.location_type = StockLocationType.VENDOR_WAREHOUSE
            loc.is_active = True
            loc.save(update_fields=["vendor", "location_type", "is_active", "updated_at"])
        return loc

    own_loc = (
        StockLocation.objects.filter(
            location_type=StockLocationType.WORKSHOP_MAINTENANCE,
            is_active=True,
        )
        .order_by("id")
        .first()
    )
    if own_loc is not None:
        return own_loc
    own_loc, created = StockLocation.objects.get_or_create(
        code="OWN-MAINT-WS",
        defaults={
            "name": "Own Maintenance Workshop",
            "location_type": StockLocationType.WORKSHOP_MAINTENANCE,
            "is_active": True,
            "notes": "Default internal maintenance & repair workshop warehouse.",
        },
    )
    if not created and not own_loc.is_active:
        own_loc.is_active = True
        own_loc.save(update_fields=["is_active", "updated_at"])
    return own_loc


def get_location_physical_qty(inventory_item: InventoryItem, stock_location: StockLocation) -> Decimal:
    """Physical balance of inventory_item at a specific StockLocation."""
    agg = (
        StockLedger.objects.filter(inventory_item=inventory_item, stock_location=stock_location)
        .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
        .aggregate(t_in=Sum("quantity_in"), t_out=Sum("quantity_out"))
    )
    loc_ledger_net = Decimal(str(agg["t_in"] or 0)) - Decimal(str(agg["t_out"] or 0))
    # Include opening_stock_qty if item uses this location as its default location and has opening stock
    opening = Decimal("0.000")
    if (
        inventory_item.opening_stock_qty
        and inventory_item.opening_stock_qty > Decimal("0")
        and (
            inventory_item.default_stock_location_id == stock_location.id
            or inventory_item.preferred_stock_location_id == stock_location.id
        )
    ):
        opening = Decimal(str(inventory_item.opening_stock_qty))
    return (loc_ledger_net + opening).quantize(Decimal("0.001"))


def _sync_material_lines(*, order: MaintenanceOrder, lines: list[dict[str, Any]]) -> None:
    if order.ledger_posted:
        raise ValueError("Cannot change maintenance materials after accounting ledger posting.")
    keep_ids: list[int] = []
    for raw in lines:
        line_id = raw.get("id")
        inv_id = raw.get("inventory_item_id") or raw.get("inventory_item")
        loc_id = raw.get("stock_location_id")
        inv_item = InventoryItem.objects.select_related("product", "default_stock_location").get(pk=inv_id) if inv_id else None
        loc = StockLocation.objects.get(pk=loc_id) if loc_id else (inv_item.default_stock_location if inv_item else None)
        mat_name = (
            raw.get("material_name")
            or (inv_item.product.name if inv_item and inv_item.product_id else (inv_item.sku if inv_item else ""))
            or ""
        ).strip()
        if not mat_name:
            raise ValueError("Each raw material line requires material_name or an inventory item.")
        qty = _qty(raw.get("quantity") or "1.000")
        if qty <= Decimal("0.000"):
            raise ValueError("Material quantity must be greater than zero.")
        default_cost = (
            Decimal(str(inv_item.standard_unit_cost or inv_item.purchase_unit_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
            if inv_item
            else MONEY_ZERO
        )
        u_cost = _money(raw.get("unit_cost") if raw.get("unit_cost") not in (None, "") else default_cost)
        is_billable = bool(raw.get("is_billable_to_customer", False)) and order.is_customer_billable
        c_charge = _money(raw.get("customer_charge_amount") or "0.00") if is_billable else MONEY_ZERO
        uom = (raw.get("unit_of_measure") or (inv_item.unit_of_measure if inv_item else "PCS")).strip()
        entry_kind = str(raw.get("entry_kind") or MaintenanceMaterialEntryKind.ISSUE).strip().upper()
        if entry_kind not in MaintenanceMaterialEntryKind.values:
            raise ValueError(f"Invalid material entry_kind '{entry_kind}'. Use ISSUE or RETURN.")
        stage = str(raw.get("stage") or MaintenanceWorkStage.OTHER).strip().upper()
        if stage not in MaintenanceWorkStage.values:
            stage = MaintenanceWorkStage.OTHER
        issued_emp_id = raw.get("issued_to_employee_id") or raw.get("issued_to_employee")
        issued_emp = EmployeeProfile.objects.get(pk=issued_emp_id) if issued_emp_id not in (None, "", 0) else None

        if line_id:
            line = MaintenanceOrderMaterial.objects.get(pk=line_id, maintenance_order=order)
            if line.stock_deducted:
                # Deducted/returned lines keep stock link & qty immutable; allow customer charge update if not ledger-posted
                line.is_billable_to_customer = is_billable
                line.customer_charge_amount = c_charge
                line.notes = (raw.get("notes") or "").strip()
                line.save()
                keep_ids.append(line.id)
                continue
        else:
            line = MaintenanceOrderMaterial(maintenance_order=order)

        line.entry_kind = entry_kind
        line.stage = stage
        line.issued_to_employee = issued_emp
        line.inventory_item = inv_item
        line.material_name = mat_name
        line.unit_of_measure = uom
        line.quantity = qty
        line.unit_cost = max(MONEY_ZERO, u_cost)
        line.is_billable_to_customer = is_billable
        line.customer_charge_amount = max(MONEY_ZERO, c_charge)
        line.stock_location = loc
        line.notes = (raw.get("notes") or "").strip()
        line.save()
        keep_ids.append(line.id)

    for existing in order.material_lines.exclude(id__in=keep_ids):
        if existing.stock_deducted:
            raise ValueError(f"Cannot remove material '{existing.material_name}' because stock was already deducted.")
        existing.delete()


def _sync_labor_lines(*, order: MaintenanceOrder, lines: list[dict[str, Any]]) -> None:
    if order.ledger_posted:
        raise ValueError("Cannot change labor lines after accounting ledger posting.")
    keep_ids: list[int] = []
    for raw in lines:
        line_id = raw.get("id")
        activity = (raw.get("activity_name") or "").strip()
        if not activity:
            raise ValueError("Each labor line requires activity_name (e.g. Teak Bed Polish / Box Bed Fitting).")
        stage = str(raw.get("stage") or MaintenanceWorkStage.POLISH).strip().upper()
        if stage not in MaintenanceWorkStage.values:
            stage = MaintenanceWorkStage.OTHER
        wage_type = str(raw.get("wage_type") or MaintenanceWageType.PIECE_RATE).strip().upper()
        if wage_type not in MaintenanceWageType.values:
            wage_type = MaintenanceWageType.PIECE_RATE
        pieces = Decimal(str(raw.get("piece_count") if raw.get("piece_count") not in (None, "") else "1.00")).quantize(Decimal("0.01"))
        if pieces <= Decimal("0.00"):
            raise ValueError("piece_count must be greater than zero.")
        rate = _money(raw.get("rate_per_unit") if raw.get("rate_per_unit") not in (None, "") else "0.00")
        if rate < MONEY_ZERO:
            raise ValueError("rate_per_unit cannot be negative.")
        wage_amount = _money(raw.get("wage_amount") if raw.get("wage_amount") not in (None, "") else "0.00")
        if wage_type in {MaintenanceWageType.PIECE_RATE, MaintenanceWageType.HOURLY} and rate > MONEY_ZERO:
            wage_amount = (pieces * rate).quantize(Decimal("0.01"))
        emp_id = raw.get("employee_id") or raw.get("employee")
        tech_id = raw.get("technician_id") or raw.get("technician")
        svc_id = raw.get("service_id") or raw.get("service")
        emp = EmployeeProfile.objects.get(pk=emp_id) if emp_id not in (None, "", 0) else None
        tech = ServiceTechnician.objects.get(pk=tech_id) if tech_id not in (None, "", 0) else None
        if emp is None and tech is not None and tech.employee_id:
            emp = tech.employee
        svc = ServiceCatalogItem.objects.get(pk=svc_id) if svc_id not in (None, "", 0) else None

        if line_id:
            line = MaintenanceOrderLaborLine.objects.get(pk=line_id, maintenance_order=order)
            if line.is_paid:
                keep_ids.append(line.id)
                continue
        else:
            line = MaintenanceOrderLaborLine(maintenance_order=order)

        line.stage = stage
        line.employee = emp
        line.technician = tech
        line.service = svc
        line.work_part = (raw.get("work_part") or "").strip()
        line.activity_name = activity
        line.wage_type = wage_type
        line.piece_count = pieces
        line.rate_per_unit = rate
        line.wage_amount = wage_amount
        ws_raw = raw.get("work_started_date")
        wc_raw = raw.get("work_completed_date")
        line.work_started_date = date.fromisoformat(str(ws_raw)[:10]) if ws_raw else None
        line.work_completed_date = date.fromisoformat(str(wc_raw)[:10]) if wc_raw else None
        line.notes = (raw.get("notes") or "").strip()
        line.save()
        keep_ids.append(line.id)

    for existing in order.labor_lines.exclude(id__in=keep_ids):
        if existing.is_paid:
            raise ValueError(f"Cannot remove paid labor line '{existing.activity_name}'.")
        existing.delete()


def build_maintenance_material_summary(order: MaintenanceOrder) -> list[dict[str, Any]]:
    """Aggregate Issued vs Returned vs Net Used vs Live Remaining Godown Stock per material."""
    buckets: dict[str, dict[str, Any]] = {}
    for line in order.material_lines.select_related("inventory_item", "stock_location").all():
        key = f"inv-{line.inventory_item_id}" if line.inventory_item_id else f"manual-{line.material_name.lower()}-{line.unit_of_measure.lower()}"
        row = buckets.get(key)
        if row is None:
            live_stock = (
                str(line.inventory_item.current_stock_quantity())
                if line.inventory_item_id and line.inventory_item
                else None
            )
            row = {
                "key": key,
                "inventory_item_id": line.inventory_item_id,
                "material_name": line.material_name,
                "unit_of_measure": line.unit_of_measure,
                "stage": line.stage,
                "stage_label": line.get_stage_display(),
                "issued_qty": Decimal("0.000"),
                "returned_qty": Decimal("0.000"),
                "issued_cost": MONEY_ZERO,
                "returned_cost": MONEY_ZERO,
                "live_stock_remaining": live_stock,
            }
            buckets[key] = row
        qty = Decimal(str(line.quantity or "0.000"))
        cost = Decimal(str(line.total_cost or MONEY_ZERO))
        if line.entry_kind == MaintenanceMaterialEntryKind.RETURN:
            row["returned_qty"] += qty
            row["returned_cost"] += cost
        else:
            row["issued_qty"] += qty
            row["issued_cost"] += cost

    result: list[dict[str, Any]] = []
    for row in buckets.values():
        net_qty = (row["issued_qty"] - row["returned_qty"]).quantize(Decimal("0.001"))
        net_cost = max(MONEY_ZERO, (row["issued_cost"] - row["returned_cost"]).quantize(Decimal("0.01")))
        result.append(
            {
                "key": row["key"],
                "inventory_item_id": row["inventory_item_id"],
                "material_name": row["material_name"],
                "unit_of_measure": row["unit_of_measure"],
                "stage": row["stage"],
                "stage_label": row["stage_label"],
                "issued_qty": str(row["issued_qty"].quantize(Decimal("0.001"))),
                "returned_qty": str(row["returned_qty"].quantize(Decimal("0.001"))),
                "net_used_qty": str(net_qty),
                "net_cost": str(net_cost),
                "live_stock_remaining": row["live_stock_remaining"],
            }
        )
    return result


def build_maintenance_labor_summary(order: MaintenanceOrder) -> dict[str, Any]:
    """Aggregate per-worker and per-stage piece-rate labour payables with open advance visibility."""
    from accounting.models import StaffAdvance, StaffAdvanceStatus

    by_worker: dict[str, dict[str, Any]] = {}
    by_stage: dict[str, Decimal] = {}
    total = MONEY_ZERO
    paid_total = MONEY_ZERO
    advance_adjusted_total = MONEY_ZERO
    employee_ids: set[int] = set()
    for lr in order.labor_lines.select_related("employee", "technician").all():
        amt = Decimal(str(lr.wage_amount or MONEY_ZERO)).quantize(Decimal("0.01"))
        total += amt
        if lr.employee_id:
            employee_ids.add(lr.employee_id)
        worker_name = (
            lr.employee.name if lr.employee_id else (lr.technician.name if lr.technician_id else "Unassigned")
        )
        wkey = f"emp-{lr.employee_id}" if lr.employee_id else (f"tech-{lr.technician_id}" if lr.technician_id else "unassigned")
        bucket = by_worker.get(wkey)
        if bucket is None:
            bucket = {
                "key": wkey,
                "name": worker_name,
                "employee_id": lr.employee_id,
                "technician_id": lr.technician_id,
                "total_pieces": Decimal("0.00"),
                "total_wage": MONEY_ZERO,
                "paid_wage": MONEY_ZERO,
                "advance_adjusted": MONEY_ZERO,
            }
            by_worker[wkey] = bucket
        bucket["total_pieces"] += Decimal(str(lr.piece_count or "0.00"))
        bucket["total_wage"] += amt
        if lr.is_paid:
            bucket["paid_wage"] += amt
            paid_total += amt
        adv_adj = Decimal(str(lr.advance_adjusted_amount or MONEY_ZERO)).quantize(Decimal("0.01"))
        bucket["advance_adjusted"] += adv_adj
        advance_adjusted_total += adv_adj
        by_stage[lr.stage] = (by_stage.get(lr.stage, MONEY_ZERO) + amt).quantize(Decimal("0.01"))

    advance_map: dict[int, Decimal] = {}
    if employee_ids:
        for adv in StaffAdvance.objects.filter(
            employee_id__in=employee_ids,
            status__in=[StaffAdvanceStatus.DISBURSED, StaffAdvanceStatus.PARTIALLY_RECOVERED],
        ):
            advance_map[adv.employee_id] = (
                advance_map.get(adv.employee_id, MONEY_ZERO) + adv.outstanding_amount
            ).quantize(Decimal("0.01"))

    return {
        "total_labor_cost": str(total.quantize(Decimal("0.01"))),
        "paid_total": str(paid_total.quantize(Decimal("0.01"))),
        "unpaid_total": str(max(MONEY_ZERO, total - paid_total).quantize(Decimal("0.01"))),
        "advance_adjusted_total": str(advance_adjusted_total.quantize(Decimal("0.01"))),
        "by_worker": [
            {
                "key": b["key"],
                "name": b["name"],
                "employee_id": b["employee_id"],
                "technician_id": b["technician_id"],
                "total_pieces": str(b["total_pieces"].quantize(Decimal("0.01"))),
                "total_wage": str(b["total_wage"].quantize(Decimal("0.01"))),
                "paid_wage": str(b["paid_wage"].quantize(Decimal("0.01"))),
                "unpaid_wage": str(max(MONEY_ZERO, b["total_wage"] - b["paid_wage"]).quantize(Decimal("0.01"))),
                "advance_adjusted": str(b["advance_adjusted"].quantize(Decimal("0.01"))),
                "advance_outstanding": str(advance_map.get(b["employee_id"], MONEY_ZERO)) if b["employee_id"] else "0.00",
            }
            for b in by_worker.values()
        ],
        "by_stage": {k: str(v) for k, v in by_stage.items()},
    }


@transaction.atomic
def pay_maintenance_labor_line(
    *,
    order_id: int,
    labor_line_id: int,
    finance_account_id: int | None = None,
    payment_mode: str = "",
    payment_date: date | None = None,
    reference_no: str = "",
    advance_adjust_amount: Decimal | str | None = None,
    work_completed_date: date | None = None,
    actor=None,
) -> MaintenanceOrderLaborLine:
    """Option C hybrid direct per-job payout (Cash / UPI / Bank) with optional StaffAdvance recovery."""
    from accounting.models import (
        FinanceAccount,
        StaffAdvance,
        StaffAdvanceRecovery,
        StaffAdvanceRecoverySource,
        StaffAdvanceStatus,
    )

    order = MaintenanceOrder.objects.select_for_update().get(pk=order_id)
    line = (
        MaintenanceOrderLaborLine.objects.select_for_update()
        .select_related("employee", "technician")
        .get(pk=labor_line_id, maintenance_order=order)
    )
    if line.is_paid:
        raise ValueError("This labour line is already marked paid.")
    wage = _money(line.wage_amount)
    if wage <= MONEY_ZERO:
        raise ValueError("Cannot pay a zero-amount labour line.")

    adv_req = _money(advance_adjust_amount) if advance_adjust_amount not in (None, "") else MONEY_ZERO
    if adv_req < MONEY_ZERO:
        raise ValueError("Advance adjustment cannot be negative.")
    if adv_req > wage:
        raise ValueError("Advance adjustment cannot exceed the labour wage amount.")

    net_to_pay = (wage - adv_req).quantize(Decimal("0.01"))
    fa = None
    if finance_account_id:
        fa = FinanceAccount.objects.get(pk=finance_account_id)
        if not fa.is_active:
            raise ValueError("Selected finance account is inactive.")
    elif net_to_pay > MONEY_ZERO:
        raise ValueError("Select a Cash/UPI/Bank finance account for the net payout.")

    mode = (payment_mode or "").strip().upper()
    if not mode and fa is not None:
        kind = str(getattr(fa, "kind", "") or "").upper()
        if "UPI" in kind:
            mode = "UPI"
        elif "CASH" in kind:
            mode = "CASH"
        else:
            mode = "BANK"
    if not mode:
        mode = "CASH" if net_to_pay == MONEY_ZERO else "BANK"

    pay_dt = payment_date or timezone.localdate()
    remaining_adv = adv_req
    adjusted_total = MONEY_ZERO
    if remaining_adv > MONEY_ZERO:
        if not line.employee_id:
            raise ValueError("Link an HR employee profile to this labour line before adjusting staff advance.")
        open_advances = list(
            StaffAdvance.objects.select_for_update()
            .filter(
                employee_id=line.employee_id,
                status__in=[StaffAdvanceStatus.DISBURSED, StaffAdvanceStatus.PARTIALLY_RECOVERED],
            )
            .order_by("request_date", "id")
        )
        available_adv = sum((a.outstanding_amount for a in open_advances), MONEY_ZERO)
        if remaining_adv > available_adv:
            raise ValueError(
                f"Requested advance adjustment (₹{remaining_adv:.2f}) exceeds open staff advance balance (₹{available_adv:.2f})."
            )
        for adv in open_advances:
            if remaining_adv <= MONEY_ZERO:
                break
            take = min(remaining_adv, adv.outstanding_amount).quantize(Decimal("0.01"))
            if take <= MONEY_ZERO:
                continue
            StaffAdvanceRecovery.objects.create(
                staff_advance=adv,
                recovery_date=pay_dt,
                amount=take,
                recovery_source=StaffAdvanceRecoverySource.JOB_PAYOUT,
                maintenance_labor_line=line,
                reference_no=(reference_no or f"{order.order_no}-L{line.id}")[:100],
                recorded_by=actor,
            )
            adv.recovered_amount = (adv.recovered_amount + take).quantize(Decimal("0.01"))
            adv.status = (
                StaffAdvanceStatus.RECOVERED
                if adv.recovered_amount >= adv.amount
                else StaffAdvanceStatus.PARTIALLY_RECOVERED
            )
            adv.save(update_fields=["recovered_amount", "status", "updated_at"])
            remaining_adv -= take
            adjusted_total += take

    line.is_paid = True
    line.payment_date = pay_dt
    line.payment_mode = mode
    line.finance_account = fa
    line.reference_no = (reference_no or "").strip()[:100]
    line.advance_adjusted_amount = adjusted_total
    line.net_paid_amount = (wage - adjusted_total).quantize(Decimal("0.01"))
    line.paid_at = timezone.now()
    line.paid_by = actor
    if work_completed_date:
        line.work_completed_date = work_completed_date
    elif not line.work_completed_date:
        line.work_completed_date = pay_dt
    if not line.work_started_date:
        start_dt = order.dispatched_at or order.created_at
        if start_dt:
            line.work_started_date = start_dt.date()
    line.save()

    worker_name = line.employee.name if line.employee_id else (line.technician.name if line.technician_id else "Worker")
    _record_event(
        order=order,
        event_type="WORKER_PAID",
        actor=actor,
        note=(
            f"Paid {worker_name} for '{line.activity_name}': Wage ₹{wage:.2f}, "
            f"Advance Adjusted ₹{adjusted_total:.2f}, Net Paid ₹{line.net_paid_amount:.2f} via {mode}"
            + (f" ({fa.name})" if fa else "")
            + "."
        ),
        payload={
            "labor_line_id": line.id,
            "employee_id": line.employee_id,
            "wage_amount": str(wage),
            "advance_adjusted_amount": str(adjusted_total),
            "net_paid_amount": str(line.net_paid_amount),
            "payment_mode": mode,
            "finance_account_id": fa.id if fa else None,
            "reference_no": line.reference_no,
        },
    )
    return line


def build_employee_work_sheet(*, employee_id: int) -> dict[str, Any]:
    """Unified Staff Work Sheet: Case B Maintenance + Case A Production + Advances + Salary/Cash/UPI Payouts."""
    from accounting.models import SalaryPayment, SalarySheet, StaffAdvance, StaffAdvanceStatus
    from manufacturing.models import ProductionLaborLine

    emp = EmployeeProfile.objects.get(pk=employee_id)

    maint_lines = list(
        MaintenanceOrderLaborLine.objects.filter(employee_id=emp.id)
        .select_related("maintenance_order", "finance_account", "salary_sheet")
        .order_by("-created_at", "-id")[:200]
    )
    prod_lines = list(
        ProductionLaborLine.objects.filter(employee_id=emp.id)
        .select_related("production_job", "production_job__finished_good_inventory_item__product")
        .order_by("-created_at", "-id")[:200]
    )
    advances = list(
        StaffAdvance.objects.filter(employee_id=emp.id)
        .select_related("finance_account", "maintenance_order", "production_job")
        .order_by("-request_date", "-id")[:100]
    )
    salary_payments = list(
        SalaryPayment.objects.filter(salary_sheet__employee_id=emp.id)
        .select_related("salary_sheet", "finance_account")
        .order_by("-payment_date", "-id")[:100]
    )

    jobs: list[dict[str, Any]] = []
    total_earned = MONEY_ZERO
    total_paid_direct = MONEY_ZERO
    total_advance_adjusted = MONEY_ZERO
    total_unpaid = MONEY_ZERO
    completion_days_samples: list[int] = []

    for ml in maint_lines:
        order = ml.maintenance_order
        wage = Decimal(str(ml.wage_amount or MONEY_ZERO)).quantize(Decimal("0.01"))
        total_earned += wage
        days = ml.days_taken if ml.days_taken is not None else order.completion_days
        if days is not None:
            completion_days_samples.append(days)
        if ml.is_paid:
            total_paid_direct += Decimal(str(ml.net_paid_amount or MONEY_ZERO))
            total_advance_adjusted += Decimal(str(ml.advance_adjusted_amount or MONEY_ZERO))
        else:
            total_unpaid += wage
        jobs.append(
            {
                "kind": "MAINTENANCE",
                "line_id": ml.id,
                "job_id": order.id,
                "job_no": order.order_no,
                "product_name": order.product_name_snapshot,
                "stage": ml.stage,
                "stage_label": ml.get_stage_display(),
                "work_part": ml.work_part,
                "activity_name": ml.activity_name,
                "wage_type": ml.wage_type,
                "piece_count": str(ml.piece_count),
                "rate_per_unit": str(ml.rate_per_unit),
                "wage_amount": str(wage),
                "work_started_date": ml.work_started_date.isoformat() if ml.work_started_date else (order.dispatched_at.date().isoformat() if order.dispatched_at else None),
                "work_completed_date": ml.work_completed_date.isoformat() if ml.work_completed_date else (order.completed_at.date().isoformat() if order.completed_at else None),
                "days_taken": days,
                "is_paid": ml.is_paid,
                "payment_date": ml.payment_date.isoformat() if ml.payment_date else None,
                "payment_mode": ml.payment_mode,
                "finance_account_name": ml.finance_account.name if ml.finance_account_id else None,
                "reference_no": ml.reference_no,
                "advance_adjusted_amount": str(ml.advance_adjusted_amount),
                "net_paid_amount": str(ml.net_paid_amount),
                "salary_sheet_id": ml.salary_sheet_id,
                "created_at": ml.created_at.isoformat() if ml.created_at else None,
            }
        )

    for pl in prod_lines:
        pj = pl.production_job
        wage = Decimal(str(pl.wage_amount or MONEY_ZERO)).quantize(Decimal("0.01"))
        total_earned += wage
        days = pl.days_taken if pl.days_taken is not None else pj.completion_days
        if days is not None:
            completion_days_samples.append(days)
        if pl.is_paid:
            total_paid_direct += Decimal(str(pl.net_paid_amount or MONEY_ZERO))
            total_advance_adjusted += Decimal(str(pl.advance_adjusted_amount or MONEY_ZERO))
        elif not pl.is_posted:
            total_unpaid += wage
        prod_name = (
            pj.finished_good_inventory_item.product.name
            if pj.finished_good_inventory_item_id and pj.finished_good_inventory_item.product_id
            else ""
        )
        jobs.append(
            {
                "kind": "PRODUCTION",
                "line_id": pl.id,
                "job_id": pj.id,
                "job_no": pj.job_no,
                "product_name": prod_name,
                "stage": pj.job_type,
                "stage_label": pj.get_job_type_display(),
                "work_part": getattr(pl, "work_part", "") or "",
                "activity_name": pl.activity_name,
                "wage_type": getattr(pl, "wage_type", "PIECE_RATE" if pl.piece_count else "FIXED"),
                "piece_count": str(pl.piece_count or 1),
                "rate_per_unit": str(
                    pl.rate_per_unit
                    if getattr(pl, "rate_per_unit", MONEY_ZERO) and pl.rate_per_unit > MONEY_ZERO
                    else (
                        (wage / Decimal(str(pl.piece_count))).quantize(Decimal("0.01"))
                        if pl.piece_count and pl.piece_count > 0
                        else wage
                    )
                ),
                "wage_amount": str(wage),
                "work_started_date": pl.work_started_date.isoformat() if pl.work_started_date else (pj.started_at.date().isoformat() if pj.started_at else None),
                "work_completed_date": pl.work_completed_date.isoformat() if pl.work_completed_date else (pj.completed_at.date().isoformat() if pj.completed_at else None),
                "days_taken": days,
                "is_paid": bool(pl.is_paid),
                "payment_date": pl.payment_date.isoformat() if pl.payment_date else (pl.posted_at.date().isoformat() if pl.posted_at else None),
                "payment_mode": pl.payment_mode or ("SALARY_SHEET" if pl.is_posted else ""),
                "finance_account_name": pl.finance_account.name if getattr(pl, "finance_account_id", None) else None,
                "reference_no": getattr(pl, "reference_no", "") or "",
                "advance_adjusted_amount": str(getattr(pl, "advance_adjusted_amount", MONEY_ZERO)),
                "net_paid_amount": str(getattr(pl, "net_paid_amount", MONEY_ZERO)),
                "salary_sheet_id": getattr(pl, "salary_sheet_id", None),
                "created_at": pl.created_at.isoformat() if pl.created_at else None,
            }
        )

    adv_total = MONEY_ZERO
    adv_outstanding = MONEY_ZERO
    adv_rows: list[dict[str, Any]] = []
    for adv in advances:
        if adv.status != StaffAdvanceStatus.CANCELLED:
            adv_total += Decimal(str(adv.amount or MONEY_ZERO))
        if adv.status in {StaffAdvanceStatus.DISBURSED, StaffAdvanceStatus.PARTIALLY_RECOVERED}:
            adv_outstanding += adv.outstanding_amount
        adv_rows.append(
            {
                "id": adv.id,
                "request_date": adv.request_date.isoformat() if adv.request_date else None,
                "amount": str(adv.amount),
                "recovered_amount": str(adv.recovered_amount),
                "outstanding_amount": str(adv.outstanding_amount),
                "status": adv.status,
                "reason": adv.reason,
                "reference_no": adv.reference_no,
                "finance_account_name": adv.finance_account.name if adv.finance_account_id else None,
                "maintenance_order_id": adv.maintenance_order_id,
                "maintenance_order_no": adv.maintenance_order.order_no if adv.maintenance_order_id else None,
                "production_job_id": adv.production_job_id,
                "production_job_no": adv.production_job.job_no if adv.production_job_id else None,
            }
        )

    salary_paid_total = sum((Decimal(str(sp.amount or MONEY_ZERO)) for sp in salary_payments), MONEY_ZERO)
    avg_days = (
        round(sum(completion_days_samples) / len(completion_days_samples), 1)
        if completion_days_samples
        else None
    )

    return {
        "employee": {
            "id": emp.id,
            "employee_code": emp.employee_code,
            "name": emp.name,
            "designation": emp.designation,
            "department": emp.department,
            "employment_type": emp.employment_type,
            "base_salary": str(emp.base_salary or MONEY_ZERO),
            "piece_rate_amount": str(emp.piece_rate_amount or MONEY_ZERO),
            "piece_rate_unit_label": emp.piece_rate_unit_label or "",
        },
        "summary": {
            "total_job_count": len(jobs),
            "total_earned": str(total_earned.quantize(Decimal("0.01"))),
            "total_paid_direct": str(total_paid_direct.quantize(Decimal("0.01"))),
            "total_advance_adjusted": str(total_advance_adjusted.quantize(Decimal("0.01"))),
            "total_unpaid_jobs": str(total_unpaid.quantize(Decimal("0.01"))),
            "total_advances_given": str(adv_total.quantize(Decimal("0.01"))),
            "total_advances_outstanding": str(adv_outstanding.quantize(Decimal("0.01"))),
            "total_salary_paid": str(salary_paid_total.quantize(Decimal("0.01"))),
            "avg_completion_days": avg_days,
        },
        "jobs": sorted(jobs, key=lambda r: r.get("created_at") or "", reverse=True),
        "advances": adv_rows,
        "salary_payments": [
            {
                "id": sp.id,
                "payment_date": sp.payment_date.isoformat() if sp.payment_date else None,
                "amount": str(sp.amount),
                "finance_account_name": sp.finance_account.name if sp.finance_account_id else None,
                "finance_account_kind": sp.finance_account.kind if sp.finance_account_id else None,
                "reference_no": sp.reference_no or "",
                "period": f"{sp.salary_sheet.year}-{sp.salary_sheet.month:02d}" if sp.salary_sheet_id else "",
            }
            for sp in salary_payments
        ],
    }


@transaction.atomic
def create_maintenance_order(
    *,
    source_type: str,
    location_mode: str = MaintenanceLocationMode.OWN_WAREHOUSE,
    issue_title: str,
    issue_details: str = "",
    inventory_item_id: int | None = None,
    product_id: int | None = None,
    quantity: Decimal | str = Decimal("1.000"),
    rental_asset_id: int | None = None,
    customer_id: int | None = None,
    customer_name: str = "",
    customer_phone: str = "",
    customer_address: str = "",
    subscription_id: int | None = None,
    direct_sale_id: int | None = None,
    billing_invoice_id: int | None = None,
    service_request_id: int | None = None,
    service_catalog_item_id: int | None = None,
    source_location_id: int | None = None,
    maintenance_location_id: int | None = None,
    return_location_id: int | None = None,
    vendor_id: int | None = None,
    vendor_name: str = "",
    vendor_phone: str = "",
    assigned_technician_id: int | None = None,
    assigned_employee_id: int | None = None,
    transport_vehicle_details: str = "",
    expected_return_date: date | None = None,
    estimated_repair_cost: Decimal | str | None = None,
    estimated_material_cost: Decimal | str | None = None,
    estimated_transport_cost: Decimal | str | None = None,
    estimated_van_fare_charge: Decimal | str | None = None,
    estimated_customer_charge: Decimal | str | None = None,
    outbound_transport_cost: Decimal | str | None = None,
    return_transport_cost: Decimal | str | None = None,
    workshop_labour_cost: Decimal | str | None = None,
    vendor_repair_charge: Decimal | str | None = None,
    other_expense_cost: Decimal | str | None = None,
    is_customer_billable: bool | None = None,
    customer_repair_charge: Decimal | str | None = None,
    customer_van_fare: Decimal | str | None = None,
    customer_tax_rate_percent: Decimal | str | None = None,
    material_lines: list[dict[str, Any]] | None = None,
    labor_lines: list[dict[str, Any]] | None = None,
    deduct_material_stock: bool = False,
    branch_id: int | None = None,
    dispatch_immediately: bool = False,
    created_by=None,
) -> MaintenanceOrder:
    src = (source_type or MaintenanceSourceType.FINISHED_GOOD).strip().upper()
    if src not in MaintenanceSourceType.values:
        raise ValueError(f"Invalid source_type '{source_type}'.")

    loc_mode = (location_mode or MaintenanceLocationMode.OWN_WAREHOUSE).strip().upper()
    if loc_mode not in MaintenanceLocationMode.values:
        raise ValueError(f"Invalid location_mode '{location_mode}'.")

    title = (issue_title or "").strip()
    if not title:
        raise ValueError("issue_title is required.")

    qty = _qty(quantity)
    if qty <= Decimal("0.000"):
        raise ValueError("Quantity must be greater than zero.")

    inv_item = None
    product = None
    rental_asset = None
    customer = Customer.objects.get(pk=customer_id) if customer_id else None
    subscription = Subscription.objects.get(pk=subscription_id) if subscription_id else None
    direct_sale = DirectSale.objects.select_related("customer").get(pk=direct_sale_id) if direct_sale_id else None
    billing_invoice = BillingInvoice.objects.select_related("customer").get(pk=billing_invoice_id) if billing_invoice_id else None
    service_req = ServiceWarrantyRequest.objects.get(pk=service_request_id) if service_request_id else None
    catalog_item = ServiceCatalogItem.objects.prefetch_related("default_materials__inventory_item").get(pk=service_catalog_item_id) if service_catalog_item_id else None

    if src == MaintenanceSourceType.FINISHED_GOOD:
        if not inventory_item_id:
            raise ValueError("inventory_item_id is required when source_type is FINISHED_GOOD.")
        inv_item = InventoryItem.objects.select_related("product", "default_stock_location", "preferred_stock_location").get(pk=inventory_item_id)
        product = inv_item.product
    elif src == MaintenanceSourceType.RENTAL_ASSET:
        if not rental_asset_id:
            raise ValueError("rental_asset_id is required when source_type is RENTAL_ASSET.")
        rental_asset = RentalAsset.objects.select_related("product", "inventory_item", "current_location").get(pk=rental_asset_id)
        if qty != Decimal("1.000"):
            raise ValueError("Rental Asset maintenance orders track 1 physical serialized unit at a time (quantity=1).")
        if rental_asset.status in {RentalAssetStatus.HANDED_OVER, RentalAssetStatus.RESERVED, RentalAssetStatus.RETIRED}:
            raise ValueError(
                f"Rental asset '{rental_asset.asset_code}' is currently {rental_asset.status} and cannot enter maintenance."
            )
        active_existing = MaintenanceOrder.objects.filter(
            rental_asset=rental_asset,
            status__in=[
                MaintenanceOrderStatus.DRAFT,
                MaintenanceOrderStatus.DISPATCHED,
                MaintenanceOrderStatus.IN_MAINTENANCE,
            ],
        ).first()
        if active_existing is not None:
            raise ValueError(
                f"Rental asset '{rental_asset.asset_code}' already has active maintenance order {active_existing.order_no}."
            )
        product = rental_asset.product
        inv_item = rental_asset.inventory_item
    else:  # SOLD_GOOD
        if billing_invoice and customer is None:
            customer = billing_invoice.customer
        if direct_sale and customer is None:
            customer = direct_sale.customer
        if subscription and customer is None:
            customer = subscription.customer
        if service_req and customer is None and service_req.customer_id:
            customer = service_req.customer
        if product_id:
            product = Product.objects.get(pk=product_id)
        elif inventory_item_id:
            inv_item = InventoryItem.objects.select_related("product").get(pk=inventory_item_id)
            product = inv_item.product

    resolved_cust_name = (
        (customer_name or "").strip()
        or (customer.name if customer else "")
        or (service_req.customer_name if service_req else "")
    )
    resolved_cust_phone = (
        (customer_phone or "").strip()
        or (customer.phone if customer else "")
        or (service_req.customer_phone if service_req else "")
    )
    resolved_cust_addr = (
        (customer_address or "").strip()
        or (service_req.customer_address if service_req else "")
    )
    if src == MaintenanceSourceType.SOLD_GOOD and (not resolved_cust_name or not resolved_cust_phone):
        raise ValueError("Sold goods maintenance requires customer name and phone number (or customer/invoice link).")

    vendor = Vendor.objects.get(pk=vendor_id) if vendor_id else None
    if loc_mode == MaintenanceLocationMode.VENDOR_WAREHOUSE and vendor is None and not (vendor_name or "").strip():
        raise ValueError("Vendor selection is required when maintenance location is Vendor Warehouse.")
    if src == MaintenanceSourceType.FINISHED_GOOD and loc_mode == MaintenanceLocationMode.VENDOR_WAREHOUSE and vendor is None and maintenance_location_id is None:
        raise ValueError("Vendor selection or Vendor Warehouse location is required to track finished goods stock at a vendor warehouse.")

    resolved_v_name = (vendor_name or (vendor.name if vendor else "")).strip()
    resolved_v_phone = (vendor_phone or (vendor.phone or vendor.whatsapp if vendor else "")).strip()

    tech = ServiceTechnician.objects.select_related("employee").get(pk=assigned_technician_id) if assigned_technician_id else None
    emp = EmployeeProfile.objects.get(pk=assigned_employee_id) if assigned_employee_id else (tech.employee if tech else None)

    src_loc = None
    if src == MaintenanceSourceType.FINISHED_GOOD:
        if source_location_id:
            src_loc = StockLocation.objects.get(pk=source_location_id)
        else:
            src_loc = (
                inv_item.preferred_stock_location
                or inv_item.default_stock_location
                or StockLocation.objects.filter(
                    location_type__in=[StockLocationType.SHOWROOM, StockLocationType.WAREHOUSE, StockLocationType.STORE],
                    is_active=True,
                ).order_by("id").first()
            )
        if src_loc is None:
            raise ValueError("Source stock location is required to move finished goods into maintenance.")
        if src_loc.location_type in {StockLocationType.WORKSHOP_MAINTENANCE, StockLocationType.VENDOR_WAREHOUSE}:
            raise ValueError("Source location must be a sellable store/warehouse/showroom, not a maintenance location.")
    elif src == MaintenanceSourceType.RENTAL_ASSET:
        if source_location_id:
            src_loc = StockLocation.objects.get(pk=source_location_id)
        elif rental_asset and rental_asset.current_location_id:
            src_loc = rental_asset.current_location

    maint_loc = None
    if loc_mode == MaintenanceLocationMode.OWN_WAREHOUSE or vendor is not None or maintenance_location_id is not None:
        maint_loc = ensure_maintenance_location(
            location_mode=loc_mode,
            vendor=vendor,
            location_id=maintenance_location_id,
        )
        if src_loc and maint_loc.id == src_loc.id:
            raise ValueError("Destination maintenance location cannot be identical to source warehouse.")

    ret_loc = StockLocation.objects.get(pk=return_location_id) if return_location_id else src_loc

    from branch_control.models import Branch
    from branch_control.services.branch_service import get_primary_branch

    resolved_branch = (
        Branch.objects.filter(pk=branch_id).first() if branch_id else None
    ) or (
        (src_loc.branch if src_loc and src_loc.branch_id else None)
        or (maint_loc.branch if maint_loc and maint_loc.branch_id else None)
        or (ret_loc.branch if ret_loc and ret_loc.branch_id else None)
        or (subscription.branch if subscription and subscription.branch_id else None)
        or (direct_sale.branch if direct_sale and direct_sale.branch_id else None)
        or (billing_invoice.branch if billing_invoice and billing_invoice.branch_id else None)
        or (service_req.branch if service_req and service_req.branch_id else None)
        or (emp.branch if emp and emp.branch_id else None)
        or get_primary_branch()
    )

    billable = bool(is_customer_billable) if is_customer_billable is not None else (src == MaintenanceSourceType.SOLD_GOOD)
    if src != MaintenanceSourceType.SOLD_GOOD and is_customer_billable is None:
        billable = False

    # Optional catalog defaults
    est_rep = _money(estimated_repair_cost if estimated_repair_cost not in (None, "") else (catalog_item.estimated_labour_cost if catalog_item else 0))
    est_mat = _money(estimated_material_cost if estimated_material_cost not in (None, "") else (catalog_item.estimated_material_cost if catalog_item else 0))
    est_tr = _money(estimated_transport_cost if estimated_transport_cost not in (None, "") else 0)
    est_van = _money(estimated_van_fare_charge if estimated_van_fare_charge not in (None, "") else 0)
    cust_rep = _money(customer_repair_charge if customer_repair_charge not in (None, "") else (catalog_item.standard_price if catalog_item and billable else 0))
    cust_van = _money(customer_van_fare if customer_van_fare not in (None, "") else est_van)
    cust_tax = _money(customer_tax_rate_percent if customer_tax_rate_percent not in (None, "") else (catalog_item.tax_rate_percent if catalog_item and billable else 0))
    est_cust = _money(estimated_customer_charge if estimated_customer_charge not in (None, "") else ((cust_rep + cust_van) if billable else 0))

    order = MaintenanceOrder.objects.create(
        source_type=src,
        location_mode=loc_mode,
        status=MaintenanceOrderStatus.DRAFT,
        branch=resolved_branch,
        inventory_item=inv_item,
        product=product,
        product_name_snapshot=(product.name if product else (inv_item.sku if inv_item else (rental_asset.asset_code if rental_asset else title)))[:200],
        sku_snapshot=(inv_item.sku if inv_item and inv_item.sku else (rental_asset.asset_code if rental_asset else (product.product_code if product else "")))[:80],
        quantity=qty,
        rental_asset=rental_asset,
        subscription=subscription,
        direct_sale=direct_sale,
        billing_invoice=billing_invoice,
        customer=customer,
        customer_name=resolved_cust_name,
        customer_phone=resolved_cust_phone,
        customer_address=resolved_cust_addr,
        service_request=service_req,
        service_catalog_item=catalog_item,
        source_location=src_loc,
        maintenance_location=maint_loc,
        return_location=ret_loc,
        vendor=vendor,
        vendor_name=resolved_v_name,
        vendor_phone=resolved_v_phone,
        assigned_technician=tech,
        assigned_employee=emp,
        issue_title=title,
        issue_details=(issue_details or "").strip(),
        transport_vehicle_details=(transport_vehicle_details or "").strip(),
        expected_return_date=expected_return_date,
        estimated_repair_cost=est_rep,
        estimated_material_cost=est_mat,
        estimated_transport_cost=est_tr,
        estimated_van_fare_charge=est_van,
        estimated_customer_charge=est_cust,
        outbound_transport_cost=_money(outbound_transport_cost),
        return_transport_cost=_money(return_transport_cost),
        workshop_labour_cost=_money(workshop_labour_cost),
        vendor_repair_charge=_money(vendor_repair_charge),
        other_expense_cost=_money(other_expense_cost),
        is_customer_billable=billable,
        customer_repair_charge=cust_rep if billable else MONEY_ZERO,
        customer_van_fare=cust_van if billable else MONEY_ZERO,
        customer_tax_rate_percent=cust_tax if billable else MONEY_ZERO,
        created_by=created_by,
    )

    if material_lines is not None:
        _sync_material_lines(order=order, lines=material_lines)
    elif catalog_item is not None and catalog_item.default_materials.exists():
        cat_mats = []
        for cm in catalog_item.default_materials.all():
            cat_mats.append(
                {
                    "inventory_item_id": cm.inventory_item_id,
                    "material_name": cm.material_name,
                    "unit_of_measure": cm.unit_of_measure,
                    "quantity": str(cm.default_quantity),
                    "unit_cost": str(cm.estimated_unit_cost),
                    "is_billable_to_customer": bool(cm.is_billable_to_customer and billable),
                    "customer_charge_amount": str(cm.customer_charge_amount),
                }
            )
        _sync_material_lines(order=order, lines=cat_mats)

    if labor_lines is not None:
        _sync_labor_lines(order=order, lines=labor_lines)

    order.recalculate_financials(save=True)
    if deduct_material_stock:
        deduct_material_stock_for_maintenance_order(order_id=order.id, actor=created_by)
        order.refresh_from_db()
    _record_event(
        order=order,
        event_type="CREATED",
        actor=created_by,
        note=f"Created maintenance order ({order.get_source_type_display()} -> {order.get_location_mode_display()}).",
        payload={
            "source_type": order.source_type,
            "location_mode": order.location_mode,
            "quantity": str(order.quantity),
        },
    )

    if dispatch_immediately:
        return dispatch_maintenance_order(
            order_id=order.id,
            actor=created_by,
            expected_return_date=expected_return_date,
            transport_vehicle_details=transport_vehicle_details,
        )
    return order


@transaction.atomic
def dispatch_maintenance_order(
    *,
    order_id: int,
    actor=None,
    expected_return_date: date | None = None,
    transport_vehicle_details: str | None = None,
    outbound_transport_cost: Decimal | str | None = None,
    source_location_id: int | None = None,
    maintenance_location_id: int | None = None,
) -> MaintenanceOrder:
    """Dispatch item/asset to Own Maintenance Warehouse or Vendor Warehouse."""
    order = (
        MaintenanceOrder.objects.select_for_update()
        .select_related(
            "inventory_item",
            "rental_asset",
            "source_location",
            "maintenance_location",
            "vendor",
        )
        .get(pk=order_id)
    )
    if order.status != MaintenanceOrderStatus.DRAFT:
        raise ValueError(f"Only DRAFT maintenance orders can be dispatched (current status: {order.status}).")

    if source_location_id:
        order.source_location = StockLocation.objects.get(pk=source_location_id)
    if maintenance_location_id or order.maintenance_location_id is None:
        if order.location_mode == MaintenanceLocationMode.OWN_WAREHOUSE or order.vendor_id is not None or maintenance_location_id:
            order.maintenance_location = ensure_maintenance_location(
                location_mode=order.location_mode,
                vendor=order.vendor,
                location_id=maintenance_location_id,
            )

    if order.source_type == MaintenanceSourceType.FINISHED_GOOD:
        if order.inventory_item is None or order.source_location is None or order.maintenance_location is None:
            raise ValueError("Finished good dispatch requires inventory_item, source_location, and maintenance_location.")
        if order.source_location_id == order.maintenance_location_id:
            raise ValueError("Source warehouse and destination maintenance location must be different.")
        if order.stock_dispatched:
            raise ValueError("Stock was already dispatched for this maintenance order.")

        # Lock inventory item and verify stock at source_location AND overall available_qty
        inv = InventoryItem.objects.select_for_update().get(pk=order.inventory_item_id)
        avail_global = inv.available_qty()
        if avail_global < order.quantity:
            raise ValueError(
                f"Insufficient available stock for '{order.product_name_snapshot}': "
                f"available {avail_global:.3f}, requested {order.quantity:.3f}."
            )
        loc_phys = get_location_physical_qty(inv, order.source_location)
        if loc_phys < order.quantity:
            raise ValueError(
                f"Insufficient stock at '{order.source_location.name}': "
                f"on hand {loc_phys:.3f}, requested {order.quantity:.3f}."
            )

        ledger_out = post_movement(
            inventory_item=inv,
            movement_type=StockMovementType.TRANSFER_OUT,
            quantity=order.quantity,
            stock_location=order.source_location,
            reference_model="MaintenanceOrderDispatch",
            reference_id=order.id,
            posted_by=actor,
            notes=f"{order.order_no}: Dispatched to {order.maintenance_location.name}",
        )
        ledger_in = post_movement(
            inventory_item=inv,
            movement_type=StockMovementType.TRANSFER_IN,
            quantity=order.quantity,
            stock_location=order.maintenance_location,
            reference_model="MaintenanceOrderDispatch",
            reference_id=order.id,
            posted_by=actor,
            notes=f"{order.order_no}: Received in maintenance location from {order.source_location.name}",
        )
        order.stock_dispatched = True
        order.dispatch_ledger_out = ledger_out
        order.dispatch_ledger_in = ledger_in

    elif order.source_type == MaintenanceSourceType.RENTAL_ASSET:
        asset = RentalAsset.objects.select_for_update().get(pk=order.rental_asset_id)
        if asset.status in {RentalAssetStatus.AVAILABLE, RentalAssetStatus.RETURNED}:
            mark_asset_under_repair(
                asset,
                performed_by=actor,
                reason=f"{order.order_no}: {order.issue_title}",
            )
        elif asset.status != RentalAssetStatus.UNDER_REPAIR:
            raise ValueError(f"Rental asset '{asset.asset_code}' cannot enter maintenance from status {asset.status}.")
        if order.maintenance_location_id:
            asset.current_location = order.maintenance_location
            asset.save(update_fields=["current_location"])

    if expected_return_date is not None:
        order.expected_return_date = expected_return_date
    if transport_vehicle_details is not None:
        order.transport_vehicle_details = transport_vehicle_details.strip()
    if outbound_transport_cost not in (None, ""):
        cost = _money(outbound_transport_cost)
        if cost < MONEY_ZERO:
            raise ValueError("outbound_transport_cost cannot be negative.")
        order.outbound_transport_cost = cost

    order.status = MaintenanceOrderStatus.DISPATCHED
    order.dispatched_at = timezone.now()
    order.save()
    order.recalculate_financials(save=True)

    _record_event(
        order=order,
        event_type="DISPATCHED_TO_MAINTENANCE",
        actor=actor,
        note=(
            f"Dispatched {order.quantity} × {order.product_name_snapshot} to "
            f"{order.maintenance_location.name if order.maintenance_location else order.vendor_name or 'Maintenance'}."
        ),
        payload={
            "source_location_id": order.source_location_id,
            "maintenance_location_id": order.maintenance_location_id,
            "stock_dispatched": order.stock_dispatched,
            "outbound_transport_cost": str(order.outbound_transport_cost),
        },
    )
    return order


@transaction.atomic
def mark_in_maintenance(*, order_id: int, actor=None, work_notes: str = "") -> MaintenanceOrder:
    order = MaintenanceOrder.objects.select_for_update().get(pk=order_id)
    if order.status not in {MaintenanceOrderStatus.DISPATCHED, MaintenanceOrderStatus.IN_MAINTENANCE}:
        raise ValueError(f"Order {order.order_no} must be DISPATCHED before starting maintenance.")
    order.status = MaintenanceOrderStatus.IN_MAINTENANCE
    if work_notes:
        order.work_notes = work_notes.strip()
    order.save(update_fields=["status", "work_notes", "updated_at"])
    _record_event(
        order=order,
        event_type="IN_MAINTENANCE",
        actor=actor,
        note=work_notes or "Marked actively under maintenance / repair.",
    )
    return order


@transaction.atomic
def update_maintenance_costs_and_materials(
    *,
    order_id: int,
    actor=None,
    vendor_id: int | None = None,
    vendor_name: str | None = None,
    vendor_phone: str | None = None,
    assigned_technician_id: int | None = None,
    assigned_employee_id: int | None = None,
    transport_vehicle_details: str | None = None,
    expected_return_date: date | None = None,
    work_notes: str | None = None,
    estimated_repair_cost: Decimal | str | None = None,
    estimated_material_cost: Decimal | str | None = None,
    estimated_transport_cost: Decimal | str | None = None,
    estimated_van_fare_charge: Decimal | str | None = None,
    estimated_customer_charge: Decimal | str | None = None,
    estimate_locked: bool | None = None,
    estimate_variance_reason: str | None = None,
    outbound_transport_cost: Decimal | str | None = None,
    return_transport_cost: Decimal | str | None = None,
    workshop_labour_cost: Decimal | str | None = None,
    vendor_repair_charge: Decimal | str | None = None,
    other_expense_cost: Decimal | str | None = None,
    is_customer_billable: bool | None = None,
    customer_repair_charge: Decimal | str | None = None,
    customer_van_fare: Decimal | str | None = None,
    customer_tax_rate_percent: Decimal | str | None = None,
    material_lines: list[dict[str, Any]] | None = None,
    labor_lines: list[dict[str, Any]] | None = None,
    deduct_material_stock: bool = False,
) -> MaintenanceOrder:
    order = MaintenanceOrder.objects.select_for_update().get(pk=order_id)
    if order.status in {MaintenanceOrderStatus.SCRAPPED, MaintenanceOrderStatus.CANCELLED}:
        raise ValueError(f"Cannot modify costs on a {order.status} maintenance order.")
    if order.ledger_posted:
        raise ValueError("Cannot alter costs or materials after this maintenance order is posted to accounting ledger.")

    if vendor_id is not None:
        v = Vendor.objects.get(pk=vendor_id) if vendor_id else None
        order.vendor = v
        if v:
            order.vendor_name = vendor_name if vendor_name is not None else v.name
            order.vendor_phone = vendor_phone if vendor_phone is not None else (v.phone or v.whatsapp or "")
            if order.location_mode == MaintenanceLocationMode.VENDOR_WAREHOUSE and not order.stock_dispatched:
                order.maintenance_location = ensure_maintenance_location(
                    location_mode=order.location_mode,
                    vendor=v,
                )
    elif vendor_name is not None:
        order.vendor_name = vendor_name.strip()
    if vendor_phone is not None:
        order.vendor_phone = vendor_phone.strip()

    if assigned_technician_id is not None:
        tech = ServiceTechnician.objects.select_related("employee").get(pk=assigned_technician_id) if assigned_technician_id else None
        order.assigned_technician = tech
        if tech and assigned_employee_id is None:
            order.assigned_employee = tech.employee
    if assigned_employee_id is not None:
        order.assigned_employee = EmployeeProfile.objects.get(pk=assigned_employee_id) if assigned_employee_id else None

    if transport_vehicle_details is not None:
        order.transport_vehicle_details = transport_vehicle_details.strip()
    if expected_return_date is not None:
        order.expected_return_date = expected_return_date
    if work_notes is not None:
        order.work_notes = work_notes.strip()

    money_fields = {
        "estimated_repair_cost": estimated_repair_cost,
        "estimated_material_cost": estimated_material_cost,
        "estimated_transport_cost": estimated_transport_cost,
        "estimated_van_fare_charge": estimated_van_fare_charge,
        "estimated_customer_charge": estimated_customer_charge,
        "outbound_transport_cost": outbound_transport_cost,
        "return_transport_cost": return_transport_cost,
        "workshop_labour_cost": workshop_labour_cost,
        "vendor_repair_charge": vendor_repair_charge,
        "other_expense_cost": other_expense_cost,
        "customer_repair_charge": customer_repair_charge,
        "customer_van_fare": customer_van_fare,
        "customer_tax_rate_percent": customer_tax_rate_percent,
    }
    for fname, raw_val in money_fields.items():
        if raw_val not in (None, ""):
            val = _money(raw_val)
            if val < MONEY_ZERO:
                raise ValueError(f"{fname} cannot be negative.")
            setattr(order, fname, val)

    if is_customer_billable is not None:
        order.is_customer_billable = bool(is_customer_billable)
    if estimate_locked is not None:
        order.estimate_locked = bool(estimate_locked)
    if estimate_variance_reason is not None:
        order.estimate_variance_reason = estimate_variance_reason.strip()

    order.save()

    if material_lines is not None:
        _sync_material_lines(order=order, lines=material_lines)

    if labor_lines is not None:
        _sync_labor_lines(order=order, lines=labor_lines)

    order.recalculate_financials(save=True)

    if deduct_material_stock:
        deduct_material_stock_for_maintenance_order(order_id=order.id, actor=actor)
        order.refresh_from_db()

    _record_event(
        order=order,
        event_type="COSTS_UPDATED",
        actor=actor,
        note=(
            f"Updated costs: Transport ₹{order.total_transport_cost}, Repair/Vendor ₹{(order.workshop_labour_cost + order.vendor_repair_charge):.2f}, "
            f"Materials ₹{order.raw_material_cost}, Total Cost ₹{order.total_maintenance_cost}, Customer Bill ₹{order.total_customer_charge}."
        ),
        payload={
            "total_transport_cost": str(order.total_transport_cost),
            "total_maintenance_cost": str(order.total_maintenance_cost),
            "total_customer_charge": str(order.total_customer_charge),
            "estimate_variance_status": order.estimate_variance_status,
        },
    )
    return order


@transaction.atomic
def deduct_material_stock_for_maintenance_order(*, order_id: int, actor=None) -> list[int]:
    order = MaintenanceOrder.objects.select_for_update().get(pk=order_id)
    if order.status in {MaintenanceOrderStatus.SCRAPPED, MaintenanceOrderStatus.CANCELLED}:
        raise ValueError("Cannot deduct material stock for scrapped or cancelled orders.")

    ledger_ids: list[int] = []
    issued_count = 0
    returned_count = 0
    for line in order.material_lines.select_for_update().select_related("inventory_item", "stock_location").all():
        if line.stock_deducted or not line.inventory_item_id:
            continue
        inv = InventoryItem.objects.select_for_update().get(pk=line.inventory_item_id)
        loc = line.stock_location or inv.default_stock_location or order.source_location
        if line.entry_kind == MaintenanceMaterialEntryKind.RETURN:
            entry = post_movement(
                inventory_item=inv,
                movement_type=StockMovementType.PRODUCTION_RETURN_IN,
                quantity=line.quantity,
                stock_location=loc,
                reference_model="MaintenanceOrderMaterial",
                reference_id=line.id,
                posted_by=actor,
                notes=f"{order.order_no}: Leftover material returned from workshop",
            )
            returned_count += 1
        else:
            avail = inv.available_qty()
            if avail < line.quantity:
                raise ValueError(
                    f"Insufficient available stock for material '{line.material_name}': available {avail:.3f}, needed {line.quantity:.3f}."
                )
            entry = post_movement(
                inventory_item=inv,
                movement_type=StockMovementType.ADJUSTMENT_OUT,
                quantity=line.quantity,
                stock_location=loc,
                reference_model="MaintenanceOrderMaterial",
                reference_id=line.id,
                posted_by=actor,
                notes=f"{order.order_no}: Raw material issued/consumed for maintenance",
            )
            issued_count += 1
        line.stock_location = loc
        line.stock_deducted = True
        line.stock_ledger_id = entry.id
        line.save(update_fields=["stock_location", "stock_deducted", "stock_ledger_id", "updated_at"])
        ledger_ids.append(entry.id)

    if ledger_ids:
        _record_event(
            order=order,
            event_type="MATERIAL_STOCK_DEDUCTED",
            actor=actor,
            note=f"Posted material stock: {issued_count} issued, {returned_count} returned to godown.",
            payload={"stock_ledger_ids": ledger_ids, "issued_count": issued_count, "returned_count": returned_count},
        )
    return ledger_ids


@transaction.atomic
def complete_maintenance_order(
    *,
    order_id: int,
    actor=None,
    outcome: str = "RETURNED",
    return_location_id: int | None = None,
    return_transport_cost: Decimal | str | None = None,
    work_notes: str = "",
    deduct_material_stock: bool = False,
) -> MaintenanceOrder:
    """Complete maintenance: either return good stock/asset to sellable pool OR scrap/write off."""
    order = (
        MaintenanceOrder.objects.select_for_update()
        .select_related(
            "inventory_item",
            "rental_asset",
            "source_location",
            "maintenance_location",
            "return_location",
        )
        .get(pk=order_id)
    )
    if order.status in {
        MaintenanceOrderStatus.COMPLETED_RETURNED,
        MaintenanceOrderStatus.SCRAPPED,
        MaintenanceOrderStatus.CANCELLED,
    }:
        raise ValueError(f"Maintenance order {order.order_no} is already closed ({order.status}).")

    norm_outcome = (outcome or "RETURNED").strip().upper()
    if norm_outcome not in {"RETURNED", "SCRAPPED"}:
        raise ValueError("outcome must be RETURNED or SCRAPPED.")

    if return_transport_cost not in (None, ""):
        rt_cost = _money(return_transport_cost)
        if rt_cost < MONEY_ZERO:
            raise ValueError("return_transport_cost cannot be negative.")
        if order.ledger_posted and rt_cost != order.return_transport_cost:
            raise ValueError("Cannot alter return_transport_cost after ledger posting.")
        order.return_transport_cost = rt_cost

    if work_notes:
        order.work_notes = work_notes.strip()

    ret_loc = StockLocation.objects.get(pk=return_location_id) if return_location_id else (order.return_location or order.source_location)
    order.return_location = ret_loc

    if deduct_material_stock and not order.ledger_posted:
        deduct_material_stock_for_maintenance_order(order_id=order.id, actor=actor)

    if norm_outcome == "RETURNED":
        if order.source_type == MaintenanceSourceType.FINISHED_GOOD and order.stock_dispatched and not order.stock_returned:
            if ret_loc is None:
                raise ValueError("return_location is required to return repaired finished goods back into sellable stock.")
            if ret_loc.id == order.maintenance_location_id:
                raise ValueError("return_location cannot be the maintenance location itself.")
            inv = InventoryItem.objects.select_for_update().get(pk=order.inventory_item_id)
            maint_phys = get_location_physical_qty(inv, order.maintenance_location)
            if maint_phys < order.quantity:
                raise ValueError(
                    f"Only {maint_phys:.3f} unit(s) available in {order.maintenance_location.name} to return."
                )
            ret_out = post_movement(
                inventory_item=inv,
                movement_type=StockMovementType.TRANSFER_OUT,
                quantity=order.quantity,
                stock_location=order.maintenance_location,
                reference_model="MaintenanceOrderReturn",
                reference_id=order.id,
                posted_by=actor,
                notes=f"{order.order_no}: Maintenance completed, returning to {ret_loc.name}",
            )
            ret_in = post_movement(
                inventory_item=inv,
                movement_type=StockMovementType.TRANSFER_IN,
                quantity=order.quantity,
                stock_location=ret_loc,
                reference_model="MaintenanceOrderReturn",
                reference_id=order.id,
                posted_by=actor,
                notes=f"{order.order_no}: Repaired stock returned from {order.maintenance_location.name}",
            )
            order.stock_returned = True
            order.return_ledger_out = ret_out
            order.return_ledger_in = ret_in

        elif order.source_type == MaintenanceSourceType.RENTAL_ASSET and order.rental_asset_id:
            asset = RentalAsset.objects.select_for_update().get(pk=order.rental_asset_id)
            if asset.status == RentalAssetStatus.UNDER_REPAIR:
                asset = release_returned_asset(asset, performed_by=actor)
            elif asset.status == RentalAssetStatus.RETURNED:
                asset = mark_asset_available(asset, performed_by=actor)
            if ret_loc is not None:
                asset.current_location = ret_loc
            meta = dict(asset.metadata or {})
            meta["last_maintenance"] = {
                "order_no": order.order_no,
                "completed_at": timezone.now().isoformat(),
                "total_cost": str(order.total_maintenance_cost),
            }
            asset.metadata = meta
            asset.save(update_fields=["current_location", "metadata"])

        order.status = MaintenanceOrderStatus.COMPLETED_RETURNED
        ev_type = "COMPLETED_RETURNED"
        ev_note = f"Maintenance completed and returned to {ret_loc.name if ret_loc else 'customer / stock'}."

    else:  # SCRAPPED
        if order.source_type == MaintenanceSourceType.FINISHED_GOOD and order.stock_dispatched and not order.stock_returned:
            inv = InventoryItem.objects.select_for_update().get(pk=order.inventory_item_id)
            maint_phys = get_location_physical_qty(inv, order.maintenance_location)
            if maint_phys < order.quantity:
                raise ValueError(
                    f"Only {maint_phys:.3f} unit(s) held in {order.maintenance_location.name} to scrap."
                )
            scrap_out = post_movement(
                inventory_item=inv,
                movement_type=StockMovementType.DAMAGE,
                quantity=order.quantity,
                stock_location=order.maintenance_location,
                reference_model="MaintenanceOrderScrap",
                reference_id=order.id,
                posted_by=actor,
                notes=f"{order.order_no}: Written off / scrapped after maintenance inspection",
            )
            order.stock_returned = True
            order.return_ledger_out = scrap_out
        elif order.source_type == MaintenanceSourceType.RENTAL_ASSET and order.rental_asset_id:
            asset = RentalAsset.objects.select_for_update().get(pk=order.rental_asset_id)
            if asset.status != RentalAssetStatus.RETIRED:
                retire_asset(asset, performed_by=actor, reason=f"{order.order_no} Scrapped: {work_notes}")

        order.status = MaintenanceOrderStatus.SCRAPPED
        ev_type = "SCRAPPED"
        ev_note = f"Written off / scrapped during maintenance. {work_notes}".strip()

    order.completed_at = timezone.now()
    order.save()
    order.recalculate_financials(save=True)
    _record_event(
        order=order,
        event_type=ev_type,
        actor=actor,
        note=ev_note,
        payload={
            "return_location_id": order.return_location_id,
            "stock_returned": order.stock_returned,
            "total_maintenance_cost": str(order.total_maintenance_cost),
        },
    )
    return order


@transaction.atomic
def cancel_maintenance_order(*, order_id: int, actor=None, reason: str = "") -> MaintenanceOrder:
    order = MaintenanceOrder.objects.select_for_update().get(pk=order_id)
    if order.status != MaintenanceOrderStatus.DRAFT or order.stock_dispatched:
        raise ValueError(
            "Only un-dispatched DRAFT orders can be cancelled. For dispatched stock/assets, complete & return them back to warehouse instead."
        )
    if order.ledger_posted:
        raise ValueError("Cannot cancel a maintenance order already posted to the accounting ledger.")
    order.status = MaintenanceOrderStatus.CANCELLED
    if reason:
        order.work_notes = f"Cancelled: {reason.strip()}"
    order.save(update_fields=["status", "work_notes", "updated_at"])
    _record_event(order=order, event_type="CANCELLED", actor=actor, note=reason or "Cancelled by admin.")
    return order


def _get_or_create_chart_account(*, profile_key: str | None, code: str, name: str, account_type: str) -> ChartOfAccount:
    if profile_key:
        profile = (
            AccountingPostingProfile.objects.select_related("chart_account")
            .filter(key=profile_key, is_active=True, chart_account__is_active=True)
            .first()
        )
        if profile is not None:
            return profile.chart_account
    existing = ChartOfAccount.objects.filter(code__iexact=code).first()
    if existing is not None:
        return existing
    return ChartOfAccount.objects.create(
        code=code,
        name=name,
        account_type=account_type,
        is_active=True,
    )


def _resolve_fa_chart(finance_account: FinanceAccount) -> ChartOfAccount:
    chart = getattr(finance_account, "chart_account", None)
    if chart is not None and chart.is_active:
        return chart
    mapping = (
        FinanceAccountCoaMapping.objects.select_related("chart_account")
        .filter(finance_account=finance_account, is_active=True, chart_account__is_active=True)
        .order_by("id")
        .first()
    )
    if mapping and mapping.chart_account:
        return mapping.chart_account
    return _get_or_create_chart_account(
        profile_key=None,
        code="1010",
        name="Cash & Bank Clearing Account",
        account_type=ChartOfAccountType.ASSET,
    )


@transaction.atomic
def settle_and_post_maintenance_ledger(
    *,
    order_id: int,
    actor=None,
    customer_paid_now: Decimal | str = MONEY_ZERO,
    customer_finance_account_id: int | None = None,
    customer_payment_method: str = "",
    vendor_paid_now: Decimal | str = MONEY_ZERO,
    cost_finance_account_id: int | None = None,
    post_to_ledger: bool = True,
    deduct_material_stock: bool = False,
    entry_date: date | None = None,
) -> MaintenanceOrder:
    order = MaintenanceOrder.objects.select_for_update().get(pk=order_id)
    if order.status in {MaintenanceOrderStatus.DRAFT, MaintenanceOrderStatus.CANCELLED}:
        raise ValueError("Dispatch or complete the maintenance order before posting to accounting ledger.")

    cust_now = _money(customer_paid_now)
    cost_now = _money(vendor_paid_now)
    if cust_now < MONEY_ZERO or cost_now < MONEY_ZERO:
        raise ValueError("Payment amounts cannot be negative.")

    if deduct_material_stock and not order.ledger_posted:
        deduct_material_stock_for_maintenance_order(order_id=order.id, actor=actor)

    order.recalculate_financials(save=True)

    cust_fa = FinanceAccount.objects.get(pk=customer_finance_account_id) if customer_finance_account_id else order.customer_finance_account
    cost_fa = FinanceAccount.objects.get(pk=cost_finance_account_id) if cost_finance_account_id else order.cost_finance_account

    if cust_now > MONEY_ZERO:
        if not order.is_customer_billable or order.total_customer_charge <= MONEY_ZERO:
            raise ValueError("No customer balance is billable on this maintenance order.")
        if cust_fa is None:
            raise ValueError("customer_finance_account_id is required when recording customer collection.")
        if order.customer_paid_amount + cust_now > order.total_customer_charge:
            raise ValueError("Customer payment exceeds total billable customer charge.")
        order.customer_paid_amount = (order.customer_paid_amount + cust_now).quantize(Decimal("0.01"))
        order.customer_finance_account = cust_fa
        if customer_payment_method:
            order.customer_payment_method = customer_payment_method.strip().upper()

    if cost_now > MONEY_ZERO:
        if cost_fa is None:
            raise ValueError("cost_finance_account_id is required when paying maintenance/transport costs.")
        if order.vendor_paid_amount + cost_now > order.total_maintenance_cost:
            raise ValueError("Payout exceeds total maintenance & transport cost.")
        order.vendor_paid_amount = (order.vendor_paid_amount + cost_now).quantize(Decimal("0.01"))
        order.cost_finance_account = cost_fa

    order.recalculate_financials(save=True)

    post_date = entry_date or timezone.localdate()
    ar_acct = _get_or_create_chart_account(
        profile_key="receivable_account",
        code="1200",
        name="Accounts Receivable",
        account_type=ChartOfAccountType.ASSET,
    )
    maint_rev_acct = _get_or_create_chart_account(
        profile_key="service_revenue_account",
        code="4105",
        name="Maintenance & Repair Income",
        account_type=ChartOfAccountType.INCOME,
    )
    van_rev_acct = _get_or_create_chart_account(
        profile_key=None,
        code="4106",
        name="Customer Van Fare & Logistics Recovery",
        account_type=ChartOfAccountType.INCOME,
    )
    gst_acct = _get_or_create_chart_account(
        profile_key="output_gst_account",
        code="2200",
        name="Output GST Payable",
        account_type=ChartOfAccountType.LIABILITY,
    )
    maint_exp_acct = _get_or_create_chart_account(
        profile_key="expense_account",
        code="5210",
        name="Product Maintenance, Repair & Transport Expense",
        account_type=ChartOfAccountType.EXPENSE,
    )
    inv_acct = _get_or_create_chart_account(
        profile_key="inventory_asset_account",
        code="1400",
        name="Inventory / Raw Materials Stock",
        account_type=ChartOfAccountType.ASSET,
    )
    payable_acct = _get_or_create_chart_account(
        profile_key="vendor_payable_account",
        code="2125",
        name="Maintenance Vendor & Transport Payable",
        account_type=ChartOfAccountType.LIABILITY,
    )

    if post_to_ledger and not order.ledger_posted:
        lines: list[dict[str, Any]] = []
        if order.is_customer_billable and order.total_customer_charge > MONEY_ZERO:
            lines.append(
                {
                    "chart_account": ar_acct,
                    "description": f"{order.order_no} customer maintenance & van fare receivable ({order.customer_name})",
                    "debit_amount": order.total_customer_charge,
                    "credit_amount": MONEY_ZERO,
                }
            )
            repair_and_parts = (order.customer_repair_charge + order.customer_material_charge).quantize(Decimal("0.01"))
            if repair_and_parts > MONEY_ZERO:
                lines.append(
                    {
                        "chart_account": maint_rev_acct,
                        "description": f"{order.order_no} customer repair & parts charge",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": repair_and_parts,
                    }
                )
            if order.customer_van_fare > MONEY_ZERO:
                lines.append(
                    {
                        "chart_account": van_rev_acct,
                        "description": f"{order.order_no} customer van fare charge",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": order.customer_van_fare,
                    }
                )
            if order.customer_tax_amount > MONEY_ZERO:
                lines.append(
                    {
                        "chart_account": gst_acct,
                        "description": f"{order.order_no} GST on maintenance invoice",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": order.customer_tax_amount,
                    }
                )

        if order.total_maintenance_cost > MONEY_ZERO:
            lines.append(
                {
                    "chart_account": maint_exp_acct,
                    "description": f"{order.order_no} maintenance, transport & repair cost",
                    "debit_amount": order.total_maintenance_cost,
                    "credit_amount": MONEY_ZERO,
                }
            )
            if order.raw_material_cost > MONEY_ZERO:
                lines.append(
                    {
                        "chart_account": inv_acct,
                        "description": f"{order.order_no} spare/raw materials consumed",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": order.raw_material_cost,
                    }
                )
            cash_or_vendor_portion = (order.total_maintenance_cost - order.raw_material_cost).quantize(Decimal("0.01"))
            if cash_or_vendor_portion > MONEY_ZERO:
                lines.append(
                    {
                        "chart_account": payable_acct,
                        "description": f"{order.order_no} vendor/workshop/transport payable",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": cash_or_vendor_portion,
                    }
                )

        if lines:
            je = create_journal_entry(
                entry_date=post_date,
                entry_type=JournalEntryType.SYSTEM_BRIDGE,
                memo=f"Maintenance Order {order.order_no} ({order.get_source_type_display()})",
                source_model="MaintenanceOrder",
                source_id=str(order.id),
                voucher_type="MAINTENANCE_ACCRUAL",
                source_type="MAINTENANCE_ORDER",
                source_reference=order.order_no,
                lines=lines,
            )
            posted_je, _ = post_journal_entry(journal_entry_id=je.id, posted_by=actor)
            order.journal_entry = posted_je
        order.ledger_posted = True

    if cust_now > MONEY_ZERO or cost_now > MONEY_ZERO:
        settle_lines: list[dict[str, Any]] = []
        if cust_now > MONEY_ZERO and cust_fa is not None:
            settle_lines.extend(
                [
                    {
                        "chart_account": _resolve_fa_chart(cust_fa),
                        "description": f"{order.order_no} customer receipt ({cust_fa.name})",
                        "debit_amount": cust_now,
                        "credit_amount": MONEY_ZERO,
                    },
                    {
                        "chart_account": ar_acct,
                        "description": f"{order.order_no} settle customer receivable",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": cust_now,
                    },
                ]
            )
        if cost_now > MONEY_ZERO and cost_fa is not None:
            settle_lines.extend(
                [
                    {
                        "chart_account": payable_acct,
                        "description": f"{order.order_no} settle vendor/transport payable",
                        "debit_amount": cost_now,
                        "credit_amount": MONEY_ZERO,
                    },
                    {
                        "chart_account": _resolve_fa_chart(cost_fa),
                        "description": f"{order.order_no} maintenance cost payout ({cost_fa.name})",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": cost_now,
                    },
                ]
            )
        if settle_lines:
            je2 = create_journal_entry(
                entry_date=post_date,
                entry_type=JournalEntryType.SYSTEM_BRIDGE,
                memo=f"Maintenance Settlement {order.order_no}",
                source_model="MaintenanceOrderSettlement",
                source_id=str(order.id),
                voucher_type="MAINTENANCE_SETTLEMENT",
                source_type="MAINTENANCE_SETTLEMENT",
                source_reference=order.order_no,
                lines=settle_lines,
            )
            posted_je2, _ = post_journal_entry(journal_entry_id=je2.id, posted_by=actor)
            order.settlement_journal_entry = posted_je2

    order.save()
    _record_event(
        order=order,
        event_type="LEDGER_POSTED" if post_to_ledger else "PAYMENT_RECORDED",
        actor=actor,
        note=f"Maintenance financials updated: Cost ₹{order.total_maintenance_cost}, Customer ₹{order.total_customer_charge}, Paid ₹{order.customer_paid_amount}.",
    )
    return order


def build_vendor_and_maintenance_stock_report(
    *,
    vendor_id: int | None = None,
    location_id: int | None = None,
    branch_id: int | None = None,
) -> dict[str, Any]:
    """Build real-time stock + rental asset + maintenance cost posture across Own Workshop and Vendor Warehouses."""
    loc_qs = StockLocation.objects.select_related("vendor", "branch").filter(
        location_type__in=[StockLocationType.WORKSHOP_MAINTENANCE, StockLocationType.VENDOR_WAREHOUSE],
        is_active=True,
    )
    if vendor_id:
        loc_qs = loc_qs.filter(vendor_id=vendor_id)
    if location_id:
        loc_qs = loc_qs.filter(pk=location_id)
    if branch_id:
        loc_qs = loc_qs.filter(branch_id=branch_id)
    locations = list(loc_qs.order_by("location_type", "name", "id"))
    loc_ids = [loc.id for loc in locations]

    # 1. Physical stock balances currently held at those maintenance locations
    stock_rows: list[dict[str, Any]] = []
    stock_by_loc_id: dict[int, dict[str, Any]] = {}
    if loc_ids:
        agg_rows = (
            StockLedger.objects.filter(stock_location_id__in=loc_ids)
            .exclude(movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES))
            .values(
                "stock_location_id",
                "inventory_item_id",
                "inventory_item__sku",
                "inventory_item__product_id",
                "inventory_item__product__name",
                "inventory_item__standard_unit_cost",
                "inventory_item__purchase_unit_cost",
                "inventory_item__unit_of_measure",
            )
            .annotate(q_in=Sum("quantity_in"), q_out=Sum("quantity_out"))
        )
        loc_lookup = {l.id: l for l in locations}
        for row in agg_rows:
            qty = (Decimal(str(row["q_in"] or 0)) - Decimal(str(row["q_out"] or 0))).quantize(Decimal("0.001"))
            if qty <= Decimal("0.000"):
                continue
            loc = loc_lookup[row["stock_location_id"]]
            unit_cost = _money(row["inventory_item__standard_unit_cost"] or row["inventory_item__purchase_unit_cost"] or 0)
            stock_val = (qty * unit_cost).quantize(Decimal("0.01"))
            entry = {
                "location_id": loc.id,
                "location_code": loc.code,
                "location_name": loc.name,
                "location_type": loc.location_type,
                "vendor_id": loc.vendor_id,
                "vendor_name": loc.vendor.name if loc.vendor_id else None,
                "inventory_item_id": row["inventory_item_id"],
                "sku": row["inventory_item__sku"] or "",
                "product_name": row["inventory_item__product__name"] or row["inventory_item__sku"] or "",
                "unit_of_measure": row["inventory_item__unit_of_measure"] or "PCS",
                "qty_held": str(qty),
                "unit_cost": str(unit_cost),
                "stock_value": str(stock_val),
            }
            stock_rows.append(entry)
            bucket = stock_by_loc_id.setdefault(loc.id, {"qty": Decimal("0.000"), "value": MONEY_ZERO, "items": []})
            bucket["qty"] += qty
            bucket["value"] += stock_val
            bucket["items"].append(entry)

    # 2. Active Rental Assets currently under repair
    rental_qs = RentalAsset.objects.select_related("product", "current_location").filter(
        status=RentalAssetStatus.UNDER_REPAIR
    )
    if loc_ids:
        rental_qs = rental_qs.filter(Q(current_location_id__in=loc_ids) | Q(current_location__isnull=True))
    active_rental_assets = [
        {
            "id": a.id,
            "asset_code": a.asset_code,
            "product_name": a.product.name if a.product_id else "",
            "serial_no": a.serial_no,
            "location_id": a.current_location_id,
            "location_name": a.current_location.name if a.current_location_id else "Unassigned",
            "purchase_cost": str(a.purchase_cost),
        }
        for a in rental_qs[:200]
    ]

    # 3. Aggregate MaintenanceOrder cost & transport totals
    order_qs = MaintenanceOrder.objects.select_related("vendor", "maintenance_location", "branch").all()
    if vendor_id:
        order_qs = order_qs.filter(vendor_id=vendor_id)
    if location_id:
        order_qs = order_qs.filter(maintenance_location_id=location_id)
    if branch_id:
        order_qs = order_qs.filter(
            Q(branch_id=branch_id)
            | Q(maintenance_location__branch_id=branch_id)
            | Q(source_location__branch_id=branch_id)
        ).distinct()

    agg_orders = order_qs.aggregate(
        total_transport=Sum("total_transport_cost"),
        total_vendor_repair=Sum("vendor_repair_charge"),
        total_workshop_labour=Sum("workshop_labour_cost"),
        total_materials=Sum("raw_material_cost"),
        total_maintenance_cost=Sum("total_maintenance_cost"),
        total_customer_van_fare=Sum("customer_van_fare"),
        total_customer_charge=Sum("total_customer_charge"),
    )

    by_location_summary = []
    for loc in locations:
        loc_orders = order_qs.filter(maintenance_location_id=loc.id)
        active_cnt = loc_orders.filter(status__in=[MaintenanceOrderStatus.DISPATCHED, MaintenanceOrderStatus.IN_MAINTENANCE]).count()
        completed_cnt = loc_orders.filter(status=MaintenanceOrderStatus.COMPLETED_RETURNED).count()
        scrapped_cnt = loc_orders.filter(status=MaintenanceOrderStatus.SCRAPPED).count()
        loc_costs = loc_orders.aggregate(
            transport=Sum("total_transport_cost"),
            maintenance=Sum("total_maintenance_cost"),
        )
        sb = stock_by_loc_id.get(loc.id, {"qty": Decimal("0.000"), "value": MONEY_ZERO, "items": []})
        by_location_summary.append(
            {
                "location_id": loc.id,
                "location_code": loc.code,
                "location_name": loc.name,
                "location_type": loc.location_type,
                "vendor_id": loc.vendor_id,
                "vendor_name": loc.vendor.name if loc.vendor_id else None,
                "stock_qty_held": str(sb["qty"]),
                "stock_value_held": str(sb["value"]),
                "active_orders_count": active_cnt,
                "completed_orders_count": completed_cnt,
                "scrapped_orders_count": scrapped_cnt,
                "total_transport_cost": str(_money(loc_costs["transport"])),
                "total_maintenance_cost": str(_money(loc_costs["maintenance"])),
            }
        )

    return {
        "kpis": {
            "maintenance_locations_count": len(locations),
            "total_finished_goods_held_qty": str(sum((Decimal(r["qty_held"]) for r in stock_rows), Decimal("0.000"))),
            "total_finished_goods_held_value": str(sum((_money(r["stock_value"]) for r in stock_rows), MONEY_ZERO)),
            "active_rental_assets_in_repair": len(active_rental_assets),
            "active_maintenance_orders": order_qs.filter(
                status__in=[MaintenanceOrderStatus.DISPATCHED, MaintenanceOrderStatus.IN_MAINTENANCE]
            ).count(),
            "completed_orders": order_qs.filter(status=MaintenanceOrderStatus.COMPLETED_RETURNED).count(),
            "scrapped_orders": order_qs.filter(status=MaintenanceOrderStatus.SCRAPPED).count(),
            "total_transport_cost": str(_money(agg_orders["total_transport"])),
            "total_vendor_repair_charge": str(_money(agg_orders["total_vendor_repair"])),
            "total_workshop_labour_cost": str(_money(agg_orders["total_workshop_labour"])),
            "total_raw_material_cost": str(_money(agg_orders["total_materials"])),
            "total_maintenance_cost": str(_money(agg_orders["total_maintenance_cost"])),
            "total_customer_van_fare": str(_money(agg_orders["total_customer_van_fare"])),
            "total_customer_charge": str(_money(agg_orders["total_customer_charge"])),
        },
        "location_summary": by_location_summary,
        "vendor_stock_items": stock_rows,
        "rental_assets_in_repair": active_rental_assets,
    }
