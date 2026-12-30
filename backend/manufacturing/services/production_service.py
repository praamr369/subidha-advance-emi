from __future__ import annotations

from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from accounting.services.bridge_posting_service import post_bridge_entry
from accounting.services.operational_accounts_service import ensure_phase3_system_accounts
from inventory.models import InventoryItem, InventoryItemType, StockMovementType
from inventory.services.stock_service import create_stock_ledger_entry
from manufacturing.models import (
    MONEY_ZERO,
    QUANTITY_ZERO,
    ManufacturingAccountingStatus,
    ManufacturingBom,
    ManufacturingBomLine,
    ManufacturingBomStatus,
    ManufacturingCostingStatus,
    ProductionJob,
    ProductionJobStatus,
    ProductionMaterialEntryKind,
    ProductionMaterialIssueLine,
    ProductionReceiptLine,
    ProductionScrapLine,
)
from manufacturing.services.audit_service import log_manufacturing_event
from subscriptions.models import AuditLog


def _quantity(value) -> Decimal:
    return Decimal(str(value or QUANTITY_ZERO)).quantize(Decimal("0.001"))


def _money(value) -> Decimal:
    return Decimal(str(value or MONEY_ZERO)).quantize(Decimal("0.01"))


def _unit_cost(value) -> Decimal | None:
    if value in {None, ""}:
        return None
    return Decimal(str(value)).quantize(Decimal("0.0001"))


def _string(value) -> str:
    return str(value or "").strip()


def _default_material_cost(item: InventoryItem, explicit_unit_cost) -> Decimal | None:
    if explicit_unit_cost not in {None, ""}:
        return _unit_cost(explicit_unit_cost)
    if item.standard_unit_cost is None:
        return None
    return _unit_cost(item.standard_unit_cost)


def _line_total_from_snapshot(quantity: Decimal, unit_cost_snapshot: Decimal | None, explicit_total=None) -> Decimal:
    explicit = _money(explicit_total)
    if explicit > MONEY_ZERO:
        return explicit
    if unit_cost_snapshot is None:
        return MONEY_ZERO
    return (quantity * unit_cost_snapshot).quantize(Decimal("0.01"))


def _draft_bom_lines_from_payload(*, lines: list[dict]) -> list[dict]:
    if not lines:
        raise ValueError("At least one BOM line is required.")

    normalized: list[dict] = []
    for index, line in enumerate(lines, start=1):
        inventory_item = line.get("inventory_item")
        if not isinstance(inventory_item, InventoryItem):
            raise ValueError("Each BOM line must reference an inventory item.")
        if inventory_item.stock_item_type not in {
            InventoryItemType.RAW_MATERIAL,
            InventoryItemType.ACCESSORY,
        }:
            raise ValueError("BOM lines require raw-material or accessory inventory items.")
        quantity_per_unit = _quantity(line.get("quantity_per_unit"))
        if quantity_per_unit <= QUANTITY_ZERO:
            raise ValueError("BOM quantity per unit must be greater than zero.")
        wastage_percent = Decimal(str(line.get("wastage_percent") or "0.00")).quantize(Decimal("0.01"))
        if wastage_percent < Decimal("0.00") or wastage_percent > Decimal("100.00"):
            raise ValueError("BOM wastage percent must be between 0 and 100.")
        normalized.append(
            {
                "inventory_item": inventory_item,
                "quantity_per_unit": quantity_per_unit,
                "wastage_percent": wastage_percent,
                "sort_order": int(line.get("sort_order") or index),
                "notes": _string(line.get("notes")),
            }
        )
    return normalized


def _replace_bom_lines(*, bom: ManufacturingBom, lines: list[dict]):
    bom.lines.all().delete()
    ManufacturingBomLine.objects.bulk_create(
        [ManufacturingBomLine(bom=bom, **line) for line in lines]
    )


def _draft_bom_service_lines_from_payload(*, service_lines: list[dict]) -> list[dict]:
    if not isinstance(service_lines, list):
        raise ValueError("BOM service_lines must be a list.")
    
    from inventory.models import ServiceCatalogItem
    from manufacturing.models import ManufacturingBomServiceLine

    normalized = []
    for index, line in enumerate(service_lines, start=1):
        if not isinstance(line, dict):
            raise ValueError("Each BOM service line must be an object.")
        service_id = line.get("service")
        if not service_id:
            raise ValueError("Service ID is required for each service line.")
        service = ServiceCatalogItem.objects.filter(pk=service_id).first()
        if not service:
            raise ValueError(f"Service '{service_id}' does not exist.")
        
        quantity = _quantity(line.get("quantity"))
        if quantity <= QUANTITY_ZERO:
            raise ValueError("BOM service quantity must be greater than zero.")
        
        normalized.append(
            {
                "service": service,
                "quantity": quantity,
                "sort_order": int(line.get("sort_order") or index),
                "notes": _string(line.get("notes")),
            }
        )
    return normalized


def _replace_bom_service_lines(*, bom: ManufacturingBom, service_lines: list[dict]):
    from manufacturing.models import ManufacturingBomServiceLine
    bom.service_lines.all().delete()
    ManufacturingBomServiceLine.objects.bulk_create(
        [ManufacturingBomServiceLine(bom=bom, **line) for line in service_lines]
    )


def _resolve_default_bom(*, finished_good_inventory_item: InventoryItem) -> ManufacturingBom | None:
    return (
        ManufacturingBom.objects.filter(
            finished_good_inventory_item=finished_good_inventory_item,
            status=ManufacturingBomStatus.ACTIVE,
        )
        .order_by("-is_default", "-revision_no", "-id")
        .first()
    )


def _seed_material_lines_from_bom(job: ProductionJob) -> list[ProductionMaterialIssueLine]:
    if job.bom_id is None:
        return []
    if job.material_issue_lines.exists():
        return list(job.material_issue_lines.all())

    created_lines: list[ProductionMaterialIssueLine] = []
    for bom_line in job.bom.lines.select_related("inventory_item", "inventory_item__product").all():
        planned_quantity = (
            bom_line.quantity_per_unit
            * job.planned_output_qty
            * (Decimal("1.00") + (bom_line.wastage_percent / Decimal("100.00")))
        ).quantize(Decimal("0.001"))
        unit_cost_snapshot = _default_material_cost(bom_line.inventory_item, None)
        created_lines.append(
            ProductionMaterialIssueLine.objects.create(
                production_job=job,
                bom_line=bom_line,
                inventory_item=bom_line.inventory_item,
                entry_kind=ProductionMaterialEntryKind.ISSUE,
                description=bom_line.inventory_item.product.name,
                planned_quantity=planned_quantity,
                quantity=planned_quantity,
                unit_cost_snapshot=unit_cost_snapshot,
                line_total_cost=_line_total_from_snapshot(planned_quantity, unit_cost_snapshot),
                notes=bom_line.notes,
            )
        )
    return created_lines


def _seed_labor_lines_from_bom(job: ProductionJob) -> list["ProductionLaborLine"]:
    from manufacturing.models import ProductionLaborLine
    if job.bom_id is None:
        return []
    if job.labor_lines.exists():
        return list(job.labor_lines.all())

    created_lines: list[ProductionLaborLine] = []
    for bom_service in job.bom.service_lines.select_related("service", "default_employee").all():
        svc_rate = getattr(bom_service.service, "standard_rate", None) or getattr(bom_service.service, "default_rate", None) or MONEY_ZERO
        qty = Decimal(str(bom_service.quantity or "1"))
        planned_units = Decimal(str(job.planned_output_qty or "1"))
        computed_wage = _money(Decimal(str(svc_rate)) * qty * planned_units)
        created_lines.append(
            ProductionLaborLine(
                production_job=job,
                employee=bom_service.default_employee,
                service=bom_service.service,
                activity_name=bom_service.service.name if bom_service.service else "General Labor",
                hours_worked=qty.quantize(Decimal("0.01")),
                piece_count=max(1, int(planned_units)),
                wage_amount=computed_wage,
            )
        )
    if created_lines:
        ProductionLaborLine.objects.bulk_create(created_lines)
    return created_lines


def _refresh_job_rollups(job: ProductionJob) -> ProductionJob:
    material_lines = list(ProductionMaterialIssueLine.objects.filter(production_job=job))
    receipt_lines = list(ProductionReceiptLine.objects.filter(production_job=job))
    scrap_lines = list(ProductionScrapLine.objects.filter(production_job=job))

    issued_cost = sum(
        (
            _money(line.line_total_cost)
            if line.entry_kind == ProductionMaterialEntryKind.ISSUE
            else -_money(line.line_total_cost)
        )
        for line in material_lines
        if line.is_posted
    )
    received_cost = sum((_money(line.line_total_cost) for line in receipt_lines if line.is_posted), MONEY_ZERO)
    scrap_cost = sum((_money(line.line_total_cost) for line in scrap_lines if line.is_posted), MONEY_ZERO)
    completed_output_qty = sum((_quantity(line.quantity) for line in receipt_lines if line.is_posted), QUANTITY_ZERO)
    
    # Refresh labor_cost if method exists (from earlier update)
    if hasattr(job, "update_labor_cost"):
        job.update_labor_cost()
        
    wip_cost = _money(issued_cost + _money(job.labor_cost) - received_cost - scrap_cost)

    posted_material = [line for line in material_lines if line.is_posted]
    posted_receipts = [line for line in receipt_lines if line.is_posted]
    posted_scrap = [line for line in scrap_lines if line.is_posted]
    posted_any = bool(posted_material or posted_receipts or posted_scrap)
    deferred_lines = [
        line
        for line in [*posted_material, *posted_receipts, *posted_scrap]
        if _money(getattr(line, "line_total_cost", MONEY_ZERO)) == MONEY_ZERO
        and getattr(line, "posted_journal_entry_id", None) is None
    ]
    remaining_drafts = (
        any(not line.is_posted for line in material_lines)
        or any(not line.is_posted for line in receipt_lines)
        or any(not line.is_posted for line in scrap_lines)
    )

    if not posted_any:
        costing_status = ManufacturingCostingStatus.PENDING
        accounting_status = ManufacturingAccountingStatus.NOT_REQUIRED
        posting_notes = ""
    elif deferred_lines:
        costing_status = ManufacturingCostingStatus.DEFERRED
        accounting_status = ManufacturingAccountingStatus.DEFERRED
        posting_notes = "One or more manufacturing lines posted without costing support; accounting bridge remained deferred."
    else:
        costing_status = ManufacturingCostingStatus.READY
        accounting_status = (
            ManufacturingAccountingStatus.POSTED
            if not remaining_drafts and job.status == ProductionJobStatus.COMPLETED and wip_cost == MONEY_ZERO
            else ManufacturingAccountingStatus.PENDING
        )
        posting_notes = ""

    ProductionJob.objects.filter(pk=job.pk).update(
        completed_output_qty=completed_output_qty,
        total_issued_cost=_money(issued_cost),
        total_received_cost=received_cost,
        total_scrap_cost=scrap_cost,
        wip_cost=wip_cost,
        costing_status=costing_status,
        accounting_status=accounting_status,
        posting_notes=posting_notes,
    )
    job.refresh_from_db()
    return job




def _normalize_material_batch_lines(*, lines: list[dict], job: ProductionJob) -> list[dict]:
    if not lines:
        raise ValueError("At least one material movement line is required.")

    normalized: list[dict] = []
    for line in lines:
        inventory_item = line.get("inventory_item")
        if not isinstance(inventory_item, InventoryItem):
            raise ValueError("Each material movement line must reference an inventory item.")
        if inventory_item.stock_item_type not in {InventoryItemType.RAW_MATERIAL, InventoryItemType.ACCESSORY}:
            raise ValueError("Material movement lines must use raw-material or accessory inventory items.")
        if inventory_item.id == job.finished_good_inventory_item_id:
            raise ValueError("Material movement lines cannot target the finished-good inventory item.")
        entry_kind = (line.get("entry_kind") or ProductionMaterialEntryKind.ISSUE).strip().upper()
        if entry_kind not in ProductionMaterialEntryKind.values:
            raise ValueError("Unsupported production material movement kind.")
        quantity = _quantity(line.get("quantity"))
        if quantity <= QUANTITY_ZERO:
            raise ValueError("Material movement quantity must be greater than zero.")
        unit_cost_snapshot = _default_material_cost(inventory_item, line.get("unit_cost_snapshot"))
        normalized.append(
            {
                "bom_line": line.get("bom_line"),
                "inventory_item": inventory_item,
                "issued_to_employee": line.get("issued_to_employee"),
                "unit_of_measure": _string(line.get("unit_of_measure")) or (inventory_item.unit_of_measure or "PCS"),
                "work_part": _string(line.get("work_part"))[:120],
                "entry_kind": entry_kind,
                "description": _string(line.get("description")) or inventory_item.product.name,
                "planned_quantity": _quantity(line.get("planned_quantity")),
                "quantity": quantity,
                "unit_cost_snapshot": unit_cost_snapshot,
                "line_total_cost": _line_total_from_snapshot(quantity, unit_cost_snapshot, line.get("line_total_cost")),
                "notes": _string(line.get("notes")),
            }
        )
    return normalized


def _prepare_scrap_batch_lines(*, lines: list[dict], job: ProductionJob) -> list[dict]:
    normalized: list[dict] = []
    for line in lines:
        inventory_item = line.get("inventory_item")
        if inventory_item is not None and not isinstance(inventory_item, InventoryItem):
            raise ValueError("Scrap lines must reference a valid inventory item when one is provided.")
        quantity = _quantity(line.get("quantity"))
        if quantity <= QUANTITY_ZERO:
            raise ValueError("Scrap quantity must be greater than zero.")
        unit_cost_snapshot = None
        if inventory_item is not None:
            unit_cost_snapshot = _default_material_cost(inventory_item, line.get("unit_cost_snapshot"))
        elif line.get("unit_cost_snapshot") not in {None, ""}:
            unit_cost_snapshot = _unit_cost(line.get("unit_cost_snapshot"))
        normalized.append(
            {
                "inventory_item": inventory_item,
                "description": _string(line.get("description")) or "Production scrap",
                "quantity": quantity,
                "unit_cost_snapshot": unit_cost_snapshot,
                "line_total_cost": _line_total_from_snapshot(quantity, unit_cost_snapshot, line.get("line_total_cost")),
                "reason": _string(line.get("reason")) or "Production wastage",
                "notes": _string(line.get("notes")),
            }
        )
    return normalized


def _prepare_receipt_batch_lines(*, lines: list[dict], job: ProductionJob, current_wip_pool: Decimal, scrap_cost_total: Decimal) -> list[dict]:
    if not lines:
        return []

    prepared: list[dict] = []
    for line in lines:
        inventory_item = line.get("inventory_item") or job.finished_good_inventory_item
        if not isinstance(inventory_item, InventoryItem):
            raise ValueError("Receipt lines must reference a valid inventory item.")
        if inventory_item.id != job.finished_good_inventory_item_id:
            raise ValueError("Receipt lines must target the production job finished-good inventory item.")
        quantity = _quantity(line.get("quantity"))
        if quantity <= QUANTITY_ZERO:
            raise ValueError("Receipt quantity must be greater than zero.")
        explicit_unit_cost = _unit_cost(line.get("unit_cost_snapshot"))
        explicit_total = _money(line.get("line_total_cost"))
        derived_total = _line_total_from_snapshot(quantity, explicit_unit_cost, explicit_total)
        prepared.append(
            {
                "inventory_item": inventory_item,
                "description": _string(line.get("description")) or inventory_item.product.name,
                "quantity": quantity,
                "unit_cost_snapshot": explicit_unit_cost,
                "line_total_cost": derived_total,
                "notes": _string(line.get("notes")),
                "_explicit_cost": derived_total > MONEY_ZERO,
            }
        )

    total_new_qty = sum((_quantity(line["quantity"]) for line in prepared), QUANTITY_ZERO)
    remaining_expected_qty = max(job.planned_output_qty - job.completed_output_qty, total_new_qty)
    if remaining_expected_qty <= QUANTITY_ZERO:
        remaining_expected_qty = total_new_qty

    if scrap_cost_total > current_wip_pool:
        raise ValueError("Scrap cost cannot exceed the current WIP pool.")

    pool_after_scrap = _money(current_wip_pool - scrap_cost_total)
    target_batch_cost = (
        pool_after_scrap
        if remaining_expected_qty == total_new_qty
        else _money(pool_after_scrap * (total_new_qty / remaining_expected_qty))
    )

    explicit_total = sum((_money(line["line_total_cost"]) for line in prepared if line["_explicit_cost"]), MONEY_ZERO)
    if explicit_total > target_batch_cost + Decimal("0.01"):
        raise ValueError("Receipt cost allocation exceeds the safe WIP cost available for this output batch.")

    auto_lines = [line for line in prepared if not line["_explicit_cost"]]
    auto_total = _money(target_batch_cost - explicit_total)
    auto_qty_total = sum((_quantity(line["quantity"]) for line in auto_lines), QUANTITY_ZERO)
    allocated_running = MONEY_ZERO
    auto_index = 0

    for line in prepared:
        if line["_explicit_cost"]:
            continue
        auto_index += 1
        if auto_total <= MONEY_ZERO or auto_qty_total <= QUANTITY_ZERO:
            allocated = MONEY_ZERO
        elif auto_index == len(auto_lines):
            allocated = _money(auto_total - allocated_running)
        else:
            allocated = _money(auto_total * (_quantity(line["quantity"]) / auto_qty_total))
            allocated_running += allocated
        line["line_total_cost"] = allocated
        line["unit_cost_snapshot"] = (
            (allocated / _quantity(line["quantity"])).quantize(Decimal("0.0001"))
            if allocated > MONEY_ZERO and _quantity(line["quantity"]) > QUANTITY_ZERO
            else None
        )

    return prepared


def _build_bridge_lines_for_material(line: ProductionMaterialIssueLine) -> list[dict] | None:
    amount = _money(line.line_total_cost)
    if amount <= MONEY_ZERO:
        return None
    accounts = ensure_phase3_system_accounts()
    if line.entry_kind == ProductionMaterialEntryKind.ISSUE:
        return [
            {
                "chart_account": accounts["WIP_INVENTORY"],
                "description": line.production_job.job_no,
                "debit_amount": amount,
                "credit_amount": MONEY_ZERO,
            },
            {
                "chart_account": accounts["INVENTORY_ASSET"],
                "description": line.inventory_item.sku or line.inventory_item.product.name,
                "debit_amount": MONEY_ZERO,
                "credit_amount": amount,
            },
        ]
    return [
        {
            "chart_account": accounts["INVENTORY_ASSET"],
            "description": line.production_job.job_no,
            "debit_amount": amount,
            "credit_amount": MONEY_ZERO,
        },
        {
            "chart_account": accounts["WIP_INVENTORY"],
            "description": line.inventory_item.sku or line.inventory_item.product.name,
            "debit_amount": MONEY_ZERO,
            "credit_amount": amount,
        },
    ]


def _build_bridge_lines_for_receipt(line: ProductionReceiptLine) -> list[dict] | None:
    amount = _money(line.line_total_cost)
    if amount <= MONEY_ZERO:
        return None
    accounts = ensure_phase3_system_accounts()
    return [
        {
            "chart_account": accounts["INVENTORY_ASSET"],
            "description": line.production_job.job_no,
            "debit_amount": amount,
            "credit_amount": MONEY_ZERO,
        },
        {
            "chart_account": accounts["WIP_INVENTORY"],
            "description": line.inventory_item.sku or line.inventory_item.product.name,
            "debit_amount": MONEY_ZERO,
            "credit_amount": amount,
        },
    ]


def _build_bridge_lines_for_scrap(line: ProductionScrapLine) -> list[dict] | None:
    amount = _money(line.line_total_cost)
    if amount <= MONEY_ZERO:
        return None
    accounts = ensure_phase3_system_accounts()
    return [
        {
            "chart_account": accounts["MANUFACTURING_SCRAP_EXPENSE"],
            "description": line.reason,
            "debit_amount": amount,
            "credit_amount": MONEY_ZERO,
        },
        {
            "chart_account": accounts["WIP_INVENTORY"],
            "description": line.production_job.job_no,
            "debit_amount": MONEY_ZERO,
            "credit_amount": amount,
        },
    ]


@transaction.atomic
def upsert_manufacturing_bom_draft(*, payload: dict, bom_id: int | None = None, performed_by=None) -> ManufacturingBom:
    payload = dict(payload)
    lines = payload.pop("lines", None)
    service_lines = payload.pop("service_lines", None)
    if bom_id is None and not lines:
        raise ValueError("At least one BOM line is required.")

    if bom_id is None:
        bom = ManufacturingBom.objects.create(**payload)
        if lines:
            _replace_bom_lines(bom=bom, lines=_draft_bom_lines_from_payload(lines=lines))
        if service_lines:
            _replace_bom_service_lines(bom=bom, service_lines=_draft_bom_service_lines_from_payload(service_lines=service_lines))
        log_manufacturing_event(
            action_type=AuditLog.ActionType.MANUFACTURING_BOM_CREATED,
            instance=bom,
            performed_by=performed_by,
            event="MANUFACTURING_BOM_CREATED",
            metadata={
                "bom_id": bom.id,
                "bom_no": bom.bom_no,
                "finished_good_inventory_item_id": bom.finished_good_inventory_item_id,
                "revision_no": bom.revision_no,
                "line_count": bom.lines.count(),
                "service_line_count": bom.service_lines.count(),
            },
        )
        return bom

    bom = ManufacturingBom.objects.select_for_update(of=("self",)).get(pk=bom_id)
    if bom.status == ManufacturingBomStatus.ACTIVE:
        raise ValueError("Active BOMs cannot be edited. Deactivate or create a new revision instead.")
    for field_name, value in payload.items():
        setattr(bom, field_name, value)
    bom.save()
    if lines is not None:
        _replace_bom_lines(bom=bom, lines=_draft_bom_lines_from_payload(lines=lines))
    if service_lines is not None:
        _replace_bom_service_lines(bom=bom, service_lines=_draft_bom_service_lines_from_payload(service_lines=service_lines))
    log_manufacturing_event(
        action_type=AuditLog.ActionType.MANUFACTURING_BOM_UPDATED,
        instance=bom,
        performed_by=performed_by,
        event="MANUFACTURING_BOM_UPDATED",
        metadata={
            "bom_id": bom.id,
            "bom_no": bom.bom_no,
            "line_count": bom.lines.count(),
            "service_line_count": bom.service_lines.count(),
        },
    )
    return bom


@transaction.atomic
def activate_manufacturing_bom(*, bom_id: int, performed_by=None):
    bom = ManufacturingBom.objects.select_for_update(of=("self",)).prefetch_related("lines").get(pk=bom_id)
    if bom.status == ManufacturingBomStatus.ACTIVE:
        return bom, False
    if not bom.lines.exists():
        raise ValueError("BOM must contain at least one line before activation.")

    if bom.is_default:
        ManufacturingBom.objects.filter(
            finished_good_inventory_item_id=bom.finished_good_inventory_item_id,
            status=ManufacturingBomStatus.ACTIVE,
            is_default=True,
        ).exclude(pk=bom.pk).update(is_default=False)
    bom.status = ManufacturingBomStatus.ACTIVE
    bom.activated_at = timezone.now()
    bom.activated_by = performed_by
    bom.save(update_fields=["status", "activated_at", "activated_by", "updated_at"])
    log_manufacturing_event(
        action_type=AuditLog.ActionType.MANUFACTURING_BOM_STATUS_UPDATED,
        instance=bom,
        performed_by=performed_by,
        event="MANUFACTURING_BOM_ACTIVATED",
        metadata={"bom_id": bom.id, "bom_no": bom.bom_no},
    )
    return bom, True


@transaction.atomic
def deactivate_manufacturing_bom(*, bom_id: int, performed_by=None):
    bom = ManufacturingBom.objects.select_for_update(of=("self",)).get(pk=bom_id)
    if bom.status == ManufacturingBomStatus.INACTIVE:
        return bom, False
    bom.status = ManufacturingBomStatus.INACTIVE
    bom.save(update_fields=["status", "updated_at"])
    log_manufacturing_event(
        action_type=AuditLog.ActionType.MANUFACTURING_BOM_STATUS_UPDATED,
        instance=bom,
        performed_by=performed_by,
        event="MANUFACTURING_BOM_DEACTIVATED",
        metadata={"bom_id": bom.id, "bom_no": bom.bom_no},
    )
    return bom, True


@transaction.atomic
def upsert_production_job_draft(*, payload: dict, job_id: int | None = None, performed_by=None) -> ProductionJob:
    payload = dict(payload)
    material_issue_lines = payload.pop("material_issue_lines", None)
    labor_lines_payload = payload.pop("labor_lines", None)
    finished_good_inventory_item = payload.get("finished_good_inventory_item")
    bom = payload.get("bom")
    if finished_good_inventory_item is None and job_id is None:
        raise ValueError("Finished-good inventory item is required for a production job.")
    if job_id is None and bom is None and finished_good_inventory_item is not None:
        payload["bom"] = _resolve_default_bom(finished_good_inventory_item=finished_good_inventory_item)

    if payload.get("stock_location") is None:
        fg_item = payload.get("finished_good_inventory_item")
        payload["stock_location"] = getattr(fg_item, "default_stock_location", None)

    if job_id is None:
        job = ProductionJob.objects.create(created_by=performed_by, **payload)
        if material_issue_lines is not None:
            normalized_lines = _normalize_material_batch_lines(lines=material_issue_lines, job=job)
            ProductionMaterialIssueLine.objects.bulk_create(
                [ProductionMaterialIssueLine(production_job=job, **line) for line in normalized_lines]
            )
        elif job.bom_id:
            _seed_material_lines_from_bom(job)
            
        if labor_lines_payload is not None:
            from manufacturing.models import ProductionLaborLine
            ProductionLaborLine.objects.bulk_create(
                [ProductionLaborLine(production_job=job, **line) for line in labor_lines_payload]
            )
        elif job.bom_id:
            _seed_labor_lines_from_bom(job)
            
        job = _refresh_job_rollups(job)
        log_manufacturing_event(
            action_type=AuditLog.ActionType.PRODUCTION_JOB_CREATED,
            instance=job,
            performed_by=performed_by,
            event="PRODUCTION_JOB_CREATED",
            metadata={
                "production_job_id": job.id,
                "job_no": job.job_no,
                "bom_id": job.bom_id,
                "finished_good_inventory_item_id": job.finished_good_inventory_item_id,
                "planned_output_qty": f"{job.planned_output_qty:.3f}",
            },
        )
        return job



    job = (
        ProductionJob.objects.select_for_update(of=("self",))
        .select_related("bom", "finished_good_inventory_item", "stock_location")
        .prefetch_related("material_issue_lines", "receipt_lines", "scrap_lines", "labor_lines")
        .get(pk=job_id)
    )
    if job.status not in {ProductionJobStatus.DRAFT, ProductionJobStatus.RELEASED}:
        raise ValueError("Only draft or released production jobs can be edited.")
    if any(line.is_posted for line in [*job.material_issue_lines.all(), *job.receipt_lines.all(), *job.scrap_lines.all(), *job.labor_lines.all()]):
        raise ValueError("Production jobs cannot be edited after material, labor, or output posting has started.")

    for field_name, value in payload.items():
        setattr(job, field_name, value)
    if job.stock_location_id is None:
        job.stock_location = job.finished_good_inventory_item.default_stock_location
    job.save()
    if material_issue_lines is not None:
        job.material_issue_lines.all().delete()
        normalized_lines = _normalize_material_batch_lines(lines=material_issue_lines, job=job)
        ProductionMaterialIssueLine.objects.bulk_create(
            [ProductionMaterialIssueLine(production_job=job, **line) for line in normalized_lines]
        )
    elif job.bom_id and not job.material_issue_lines.exists():
        _seed_material_lines_from_bom(job)
        
    if labor_lines_payload is not None:
        job.labor_lines.all().delete()
        from manufacturing.models import ProductionLaborLine
        ProductionLaborLine.objects.bulk_create(
            [ProductionLaborLine(production_job=job, **line) for line in labor_lines_payload]
        )
        
    job = _refresh_job_rollups(job)
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_JOB_UPDATED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_JOB_UPDATED",
        metadata={
            "production_job_id": job.id,
            "job_no": job.job_no,
            "material_line_count": job.material_issue_lines.count(),
        },
    )
    return job




@transaction.atomic
def release_production_job(*, job_id: int, performed_by=None):
    job = (
        ProductionJob.objects.select_for_update(of=("self",))
        .select_related("bom", "finished_good_inventory_item")
        .prefetch_related("material_issue_lines", "bom__lines", "bom__lines__inventory_item", "bom__lines__inventory_item__product")
        .get(pk=job_id)
    )
    if job.status == ProductionJobStatus.RELEASED:
        return job, False
    if job.status != ProductionJobStatus.DRAFT:
        raise ValueError("Only draft production jobs can be released.")
    if job.bom_id and job.bom.status != ManufacturingBomStatus.ACTIVE:
        raise ValueError("Production jobs can only release against an active BOM revision.")
    if not job.material_issue_lines.exists():
        _seed_material_lines_from_bom(job)
    if not job.material_issue_lines.exists():
        raise ValueError("Production job requires material issue lines before release.")

    job.status = ProductionJobStatus.RELEASED
    job.released_at = timezone.now()
    job.released_by = performed_by
    job.save(update_fields=["status", "released_at", "released_by", "updated_at"])
    job = _refresh_job_rollups(job)
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_JOB_STATUS_UPDATED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_JOB_RELEASED",
        metadata={"production_job_id": job.id, "job_no": job.job_no},
    )
    return job, True


@transaction.atomic
def post_production_materials(*, job_id: int, movement_date=None, lines: list[dict] | None = None, performed_by=None):
    job = (
        ProductionJob.objects.select_for_update(of=("self",))
        .select_related("bom", "finished_good_inventory_item", "stock_location")
        .prefetch_related("material_issue_lines", "material_issue_lines__inventory_item", "material_issue_lines__inventory_item__product")
        .get(pk=job_id)
    )
    if job.status not in {ProductionJobStatus.RELEASED, ProductionJobStatus.IN_PROGRESS}:
        raise ValueError("Only released or in-progress production jobs can post material movement.")
    posting_date = movement_date or timezone.localdate()

    pending_lines: list[ProductionMaterialIssueLine]
    if lines:
        normalized_lines = _normalize_material_batch_lines(lines=lines, job=job)
        pending_lines = [
            ProductionMaterialIssueLine.objects.create(production_job=job, **line)
            for line in normalized_lines
        ]
    else:
        pending_lines = list(
            job.material_issue_lines.filter(is_posted=False).select_related("inventory_item", "inventory_item__product")
        )
        if not pending_lines and job.bom_id:
            pending_lines = _seed_material_lines_from_bom(job)

    if not pending_lines:
        raise ValueError("No pending production material lines are available to post.")

    posted_count = 0
    issue_count = 0
    return_count = 0
    deferred_count = 0

    for line in pending_lines:
        bridge_lines = _build_bridge_lines_for_material(line)
        journal_entry = None
        purpose = (
            "PRODUCTION_MATERIAL_ISSUE"
            if line.entry_kind == ProductionMaterialEntryKind.ISSUE
            else "PRODUCTION_MATERIAL_RETURN"
        )
        voucher_type = (
            "PRODUCTION_ISSUE"
            if line.entry_kind == ProductionMaterialEntryKind.ISSUE
            else "PRODUCTION_RETURN"
        )
        if bridge_lines is not None:
            journal_entry, _ = post_bridge_entry(
                source_instance=line,
                purpose=purpose,
                entry_date=posting_date,
                memo=f"Production material {line.entry_kind.lower()} {job.job_no}",
                lines=bridge_lines,
                voucher_type=voucher_type,
                source_type="PRODUCTION_JOB",
                source_reference=job.job_no,
                source_document_no=job.job_no,
                source_event_date=posting_date,
                trace_metadata={
                    "production_job_id": job.id,
                    "job_no": job.job_no,
                    "material_line_id": line.id,
                    "entry_kind": line.entry_kind,
                    "inventory_item_id": line.inventory_item_id,
                },
                posted_by=performed_by,
            )
        else:
            deferred_count += 1

        movement_type = (
            StockMovementType.PRODUCTION_ISSUE_OUT
            if line.entry_kind == ProductionMaterialEntryKind.ISSUE
            else StockMovementType.PRODUCTION_RETURN_IN
        )
        quantity_kwargs = (
            {"quantity_out": line.quantity, "quantity_in": QUANTITY_ZERO}
            if line.entry_kind == ProductionMaterialEntryKind.ISSUE
            else {"quantity_in": line.quantity, "quantity_out": QUANTITY_ZERO}
        )
        create_stock_ledger_entry(
            inventory_item=line.inventory_item,
            movement_type=movement_type,
            movement_date=posting_date,
            stock_location=job.stock_location or line.inventory_item.default_stock_location,
            reference_model="ProductionMaterialIssueLine",
            reference_id=str(line.id),
            notes=job.job_no,
            posted_by=performed_by,
            posted_journal_entry=journal_entry,
            **quantity_kwargs,
        )
        line.is_posted = True
        line.posted_at = timezone.now()
        line.posted_by = performed_by
        line.posted_journal_entry = journal_entry
        line.save(update_fields=["is_posted", "posted_at", "posted_by", "posted_journal_entry", "updated_at"])
        posted_count += 1
        if line.entry_kind == ProductionMaterialEntryKind.ISSUE:
            issue_count += 1
        else:
            return_count += 1

    if job.status == ProductionJobStatus.RELEASED:
        job.status = ProductionJobStatus.IN_PROGRESS
        job.started_at = job.started_at or timezone.now()
        job.save(update_fields=["status", "started_at", "updated_at"])

    job = _refresh_job_rollups(job)
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_MATERIAL_MOVEMENT_POSTED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_MATERIAL_MOVEMENT_POSTED",
        metadata={
            "production_job_id": job.id,
            "job_no": job.job_no,
            "posted_count": posted_count,
            "issue_count": issue_count,
            "return_count": return_count,
            "deferred_accounting_count": deferred_count,
            "movement_date": posting_date.isoformat(),
        },
    )
    return job, True


@transaction.atomic
def post_production_output(*, job_id: int, output_date=None, receipt_lines: list[dict] | None = None, scrap_lines: list[dict] | None = None, performed_by=None):
    job = (
        ProductionJob.objects.select_for_update(of=("self",))
        .select_related("finished_good_inventory_item", "stock_location")
        .prefetch_related("material_issue_lines", "receipt_lines", "scrap_lines")
        .get(pk=job_id)
    )
    if job.status not in {ProductionJobStatus.RELEASED, ProductionJobStatus.IN_PROGRESS}:
        raise ValueError("Only released or in-progress production jobs can post output.")
    if not job.material_issue_lines.filter(is_posted=True).exists():
        raise ValueError("Material issue must be posted before finished-goods output can be recorded.")

    posting_date = output_date or timezone.localdate()
    current_wip_pool = _money(job.total_issued_cost + _money(job.labor_cost) - job.total_received_cost - job.total_scrap_cost)

    normalized_scrap = _prepare_scrap_batch_lines(lines=scrap_lines or [], job=job)
    scrap_cost_total = sum((_money(line["line_total_cost"]) for line in normalized_scrap), MONEY_ZERO)
    normalized_receipts = _prepare_receipt_batch_lines(
        lines=receipt_lines or [],
        job=job,
        current_wip_pool=current_wip_pool,
        scrap_cost_total=scrap_cost_total,
    )
    if not normalized_scrap and not normalized_receipts:
        raise ValueError("At least one receipt line or scrap line is required to post production output.")

    receipt_total = sum((_money(line["line_total_cost"]) for line in normalized_receipts), MONEY_ZERO)
    if receipt_total + scrap_cost_total > current_wip_pool + Decimal("0.01"):
        raise ValueError("Output posting exceeds the available WIP pool for the production job.")

    deferred_count = 0
    receipt_count = 0
    scrap_count = 0

    for payload in normalized_scrap:
        line = ProductionScrapLine.objects.create(production_job=job, **payload)
        bridge_lines = _build_bridge_lines_for_scrap(line)
        journal_entry = None
        if bridge_lines is not None:
            journal_entry, _ = post_bridge_entry(
                source_instance=line,
                purpose="PRODUCTION_SCRAP",
                entry_date=posting_date,
                memo=f"Production scrap {job.job_no}",
                lines=bridge_lines,
                voucher_type="PRODUCTION_SCRAP",
                source_type="PRODUCTION_JOB",
                source_reference=job.job_no,
                source_document_no=job.job_no,
                source_event_date=posting_date,
                trace_metadata={
                    "production_job_id": job.id,
                    "job_no": job.job_no,
                    "scrap_line_id": line.id,
                    "inventory_item_id": line.inventory_item_id,
                },
                posted_by=performed_by,
            )
        else:
            deferred_count += 1
        line.is_posted = True
        line.posted_at = timezone.now()
        line.posted_by = performed_by
        line.posted_journal_entry = journal_entry
        line.save(update_fields=["is_posted", "posted_at", "posted_by", "posted_journal_entry", "updated_at"])
        scrap_count += 1

    for payload in normalized_receipts:
        line = ProductionReceiptLine.objects.create(
            production_job=job,
            **{key: value for key, value in payload.items() if not key.startswith("_")},
        )
        bridge_lines = _build_bridge_lines_for_receipt(line)
        journal_entry = None
        if bridge_lines is not None:
            journal_entry, _ = post_bridge_entry(
                source_instance=line,
                purpose="PRODUCTION_RECEIPT",
                entry_date=posting_date,
                memo=f"Production receipt {job.job_no}",
                lines=bridge_lines,
                voucher_type="PRODUCTION_RECEIPT",
                source_type="PRODUCTION_JOB",
                source_reference=job.job_no,
                source_document_no=job.job_no,
                source_event_date=posting_date,
                trace_metadata={
                    "production_job_id": job.id,
                    "job_no": job.job_no,
                    "receipt_line_id": line.id,
                    "finished_good_inventory_item_id": line.inventory_item_id,
                },
                posted_by=performed_by,
            )
        else:
            deferred_count += 1

        from manufacturing.models import ProductionJobType

        is_stock_neutral_finishing = job.job_type == ProductionJobType.FINISHING
        if not is_stock_neutral_finishing:
            from inventory.models import InventoryLotSourceType
            from inventory.services.stock_service import create_inventory_lot_for_inbound

            resolved_loc = job.stock_location or line.inventory_item.default_stock_location
            mfg_lot, _ = create_inventory_lot_for_inbound(
                inventory_item=line.inventory_item,
                stock_location=resolved_loc,
                quantity_in=line.quantity,
                unit_cost=getattr(line, "unit_cost", Decimal("0.00")) or Decimal("0.00"),
                received_date=posting_date,
                source_type=InventoryLotSourceType.MANUFACTURED,
                vendor=None,
                source_model="ProductionReceiptLine",
                source_id=str(line.id),
                document_no=job.job_no,
                line_id=line.id,
                notes=f"Production Job {job.job_no}",
                created_by=performed_by,
            )
            create_stock_ledger_entry(
                inventory_item=line.inventory_item,
                movement_type=StockMovementType.PRODUCTION_RECEIPT_IN,
                movement_date=posting_date,
                stock_location=resolved_loc,
                inventory_lot=mfg_lot,
                quantity_in=line.quantity,
                quantity_out=QUANTITY_ZERO,
                reference_model="ProductionReceiptLine",
                reference_id=str(line.id),
                notes=job.job_no,
                posted_by=performed_by,
                posted_journal_entry=journal_entry,
            )
        line.is_posted = True
        line.posted_at = timezone.now()
        line.posted_by = performed_by
        line.posted_journal_entry = journal_entry
        line.save(update_fields=["is_posted", "posted_at", "posted_by", "posted_journal_entry", "updated_at"])
        receipt_count += 1

    if job.status == ProductionJobStatus.RELEASED:
        job.status = ProductionJobStatus.IN_PROGRESS
        job.started_at = job.started_at or timezone.now()
        job.save(update_fields=["status", "started_at", "updated_at"])

    job = _refresh_job_rollups(job)
    if receipt_count > 0:
        try:
            from inventory.services.purchase_need_reconciliation_service import (
                reconcile_open_needs_after_inventory_in,
            )

            produced_product_ids = {
                payload["inventory_item"].product_id
                for payload in normalized_receipts
                if payload.get("inventory_item") and getattr(payload["inventory_item"], "product_id", None)
            }
            if produced_product_ids:
                reconcile_open_needs_after_inventory_in(
                    product_ids=produced_product_ids,
                    actor=performed_by,
                )
        except Exception:
            pass
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_OUTPUT_POSTED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_OUTPUT_POSTED",
        metadata={
            "production_job_id": job.id,
            "job_no": job.job_no,
            "receipt_count": receipt_count,
            "scrap_count": scrap_count,
            "deferred_accounting_count": deferred_count,
            "output_date": posting_date.isoformat(),
        },
    )
    return job, True


@transaction.atomic
def complete_production_job(*, job_id: int, performed_by=None):
    job = (
        ProductionJob.objects.select_for_update(of=("self",))
        .prefetch_related("material_issue_lines", "receipt_lines", "scrap_lines", "labor_lines")
        .get(pk=job_id)
    )
    if job.status == ProductionJobStatus.COMPLETED:
        return job, False
    if job.status not in {ProductionJobStatus.RELEASED, ProductionJobStatus.IN_PROGRESS}:
        raise ValueError("Only released or in-progress production jobs can be completed.")
    if any(not line.is_posted for line in [*job.material_issue_lines.all(), *job.receipt_lines.all(), *job.scrap_lines.all(), *job.labor_lines.all()]):
        raise ValueError("All draft manufacturing lines must be posted before the job can be completed.")

    job = _refresh_job_rollups(job)
    if job.completed_output_qty <= QUANTITY_ZERO:
        raise ValueError("Finished-goods receipt is required before completing a production job.")
    if _money(job.wip_cost) != MONEY_ZERO:
        raise ValueError("Production job still carries WIP cost. Post remaining output or scrap before completion.")

    job.status = ProductionJobStatus.COMPLETED
    job.completed_at = timezone.now()
    job.completed_by = performed_by
    job.save(update_fields=["status", "completed_at", "completed_by", "updated_at"])
    job = _refresh_job_rollups(job)
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_JOB_STATUS_UPDATED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_JOB_COMPLETED",
        metadata={"production_job_id": job.id, "job_no": job.job_no},
    )
    try:
        from subscriptions.services.operational_notification_service import (
            schedule_production_job_completed_notification,
        )

        prod_name = (
            job.finished_good_inventory_item.product.name
            if job.finished_good_inventory_item and job.finished_good_inventory_item.product
            else "Product"
        )
        schedule_production_job_completed_notification(
            job_id=job.id,
            job_no=job.job_no,
            product_name=prod_name,
            completed_qty_str=str(job.completed_output_qty),
        )
    except Exception:
        pass
    return job, True


@transaction.atomic
def cancel_production_job(*, job_id: int, performed_by=None, reason: str):
    job = (
        ProductionJob.objects.select_for_update(of=("self",))
        .prefetch_related("material_issue_lines", "receipt_lines", "scrap_lines")
        .get(pk=job_id)
    )
    if job.status == ProductionJobStatus.CANCELLED:
        return job, False
    if job.status not in {ProductionJobStatus.DRAFT, ProductionJobStatus.RELEASED}:
        raise ValueError("Only draft or released production jobs can be cancelled.")
    if any(line.is_posted for line in [*job.material_issue_lines.all(), *job.receipt_lines.all(), *job.scrap_lines.all()]):
        raise ValueError("Posted production jobs cannot be cancelled without a separate reversal policy.")

    job.status = ProductionJobStatus.CANCELLED
    job.cancelled_at = timezone.now()
    job.cancelled_by = performed_by
    job.cancel_reason = _string(reason)
    job.save(update_fields=["status", "cancelled_at", "cancelled_by", "cancel_reason", "updated_at"])
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_JOB_STATUS_UPDATED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_JOB_CANCELLED",
        metadata={
            "production_job_id": job.id,
            "job_no": job.job_no,
            "reason": job.cancel_reason,
        },
    )
    return job, True


def build_manufacturing_overview():
    jobs = ProductionJob.objects.all()
    boms = ManufacturingBom.objects.all()
    recent_jobs = (
        ProductionJob.objects.select_related("finished_good_inventory_item", "finished_good_inventory_item__product", "bom")
        .order_by("-job_date", "-created_at", "-id")[:8]
    )
    recent_boms = (
        ManufacturingBom.objects.select_related("finished_good_inventory_item", "finished_good_inventory_item__product")
        .order_by("-updated_at", "-id")[:8]
    )
    return {
        "summary": {
            "bom_count": boms.count(),
            "active_bom_count": boms.filter(status=ManufacturingBomStatus.ACTIVE).count(),
            "job_count": jobs.count(),
            "released_count": jobs.filter(status=ProductionJobStatus.RELEASED).count(),
            "in_progress_count": jobs.filter(status=ProductionJobStatus.IN_PROGRESS).count(),
            "completed_count": jobs.filter(status=ProductionJobStatus.COMPLETED).count(),
            "deferred_count": jobs.filter(accounting_status=ManufacturingAccountingStatus.DEFERRED).count(),
        },
        "recent_jobs": [
            {
                "id": job.id,
                "job_no": job.job_no,
                "status": job.status,
                "finished_good_inventory_item_id": job.finished_good_inventory_item_id,
                "finished_good_sku": job.finished_good_inventory_item.sku,
                "finished_good_product_name": job.finished_good_inventory_item.product.name,
                "planned_output_qty": f"{job.planned_output_qty:.3f}",
                "completed_output_qty": f"{job.completed_output_qty:.3f}",
                "wip_cost": f"{job.wip_cost:.2f}",
                "accounting_status": job.accounting_status,
                "costing_status": job.costing_status,
            }
            for job in recent_jobs
        ],
        "recent_boms": [
            {
                "id": bom.id,
                "bom_no": bom.bom_no,
                "status": bom.status,
                "revision_no": bom.revision_no,
                "is_default": bom.is_default,
                "finished_good_inventory_item_id": bom.finished_good_inventory_item_id,
                "finished_good_sku": bom.finished_good_inventory_item.sku,
                "finished_good_product_name": bom.finished_good_inventory_item.product.name,
                "line_count": bom.lines.count(),
            }
            for bom in recent_boms
        ],
    }


def _build_bridge_lines_for_labor(line) -> list[dict] | None:
    """Build balanced labor accrual bridge lines (Dr WIP_INVENTORY / Cr SALARY_PAYABLE).

    Returns None (deferring accounting gracefully) if wage is zero or SALARY_PAYABLE is unconfigured.
    """
    from accounting.models import ChartOfAccount

    amount = _money(line.wage_amount)
    if amount <= MONEY_ZERO:
        return None
    try:
        wip_account = ensure_phase3_system_accounts().get("WIP_INVENTORY")
    except Exception:
        return None
    salary_payable = (
        ChartOfAccount.objects.filter(system_code="SALARY_PAYABLE", is_active=True)
        .order_by("id")
        .first()
    )
    if wip_account is None or salary_payable is None:
        return None

    worker_label = line.employee.name if line.employee_id else "Workshop Staff"
    return [
        {
            "chart_account": wip_account,
            "description": f"Labor accrual: {line.activity_name}",
            "debit_amount": amount,
            "credit_amount": MONEY_ZERO,
        },
        {
            "chart_account": salary_payable,
            "description": f"Salary payable: {worker_label}",
            "debit_amount": MONEY_ZERO,
            "credit_amount": amount,
        },
    ]

@transaction.atomic
def post_production_labor(*, job_id: int, labor_lines: list[dict] | None = None, performed_by=None):
    job = (
        ProductionJob.objects.select_for_update(of=("self",))
        .prefetch_related("labor_lines")
        .get(pk=job_id)
    )
    if job.status not in {ProductionJobStatus.RELEASED, ProductionJobStatus.IN_PROGRESS}:
        raise ValueError("Only released or in-progress production jobs can post labor.")
        
    posting_date = timezone.localdate()
    posted_count = 0
    deferred_count = 0
    
    if labor_lines is not None:
        from datetime import date as _date
        from manufacturing.models import ProductionLaborLine
        for line in labor_lines:
            line_id = line.get("id")
            ws_raw = line.get("work_started_date")
            wc_raw = line.get("work_completed_date")
            ws_date = _date.fromisoformat(str(ws_raw)[:10]) if ws_raw else None
            wc_date = _date.fromisoformat(str(wc_raw)[:10]) if wc_raw else None
            if line_id:
                existing = job.labor_lines.filter(pk=line_id, is_posted=False).first()
                if existing:
                    if "employee" in line:
                        existing.employee_id = line["employee"] or None
                    if "service" in line:
                        existing.service_id = line["service"] or None
                    if "activity_name" in line:
                        existing.activity_name = line["activity_name"]
                    if "work_part" in line:
                        existing.work_part = _string(line.get("work_part"))[:120]
                    if "wage_type" in line:
                        existing.wage_type = _string(line.get("wage_type")).upper() or "PIECE_RATE"
                    if "rate_per_unit" in line:
                        existing.rate_per_unit = _money(line.get("rate_per_unit"))
                    if "hours_worked" in line:
                        existing.hours_worked = Decimal(str(line["hours_worked"])) if line.get("hours_worked") not in (None, "") else None
                    if "piece_count" in line:
                        existing.piece_count = int(float(line["piece_count"])) if line.get("piece_count") not in (None, "") else None
                    if "wage_amount" in line:
                        existing.wage_amount = _money(line["wage_amount"])
                    if "work_started_date" in line:
                        existing.work_started_date = ws_date
                    if "work_completed_date" in line:
                        existing.work_completed_date = wc_date
                    existing.save()
            else:
                emp_val = line.get("employee_id") or line.get("employee")
                svc_val = line.get("service_id") or line.get("service")
                ProductionLaborLine.objects.create(
                    production_job=job,
                    employee_id=int(emp_val) if emp_val not in (None, "") else None,
                    service_id=int(svc_val) if svc_val not in (None, "") else None,
                    activity_name=_string(line.get("activity_name")) or "General Labor",
                    work_part=_string(line.get("work_part"))[:120],
                    wage_type=_string(line.get("wage_type")).upper() or "PIECE_RATE",
                    rate_per_unit=_money(line.get("rate_per_unit")),
                    hours_worked=Decimal(str(line["hours_worked"])) if line.get("hours_worked") not in (None, "") else None,
                    piece_count=int(float(line["piece_count"])) if line.get("piece_count") not in (None, "") else None,
                    wage_amount=_money(line.get("wage_amount")),
                    work_started_date=ws_date,
                    work_completed_date=wc_date,
                )
    
    for line in job.labor_lines.filter(is_posted=False):
        bridge_lines = _build_bridge_lines_for_labor(line)
        journal_entry = None
        if bridge_lines is not None:
            journal_entry, _ = post_bridge_entry(
                source_instance=line,
                purpose="PRODUCTION_LABOR",
                entry_date=posting_date,
                memo=f"Production labor {job.job_no}",
                lines=bridge_lines,
                voucher_type="PRODUCTION_LABOR",
                source_type="PRODUCTION_JOB",
                source_reference=job.job_no,
                source_document_no=job.job_no,
                source_event_date=posting_date,
                trace_metadata={
                    "production_job_id": job.id,
                    "job_no": job.job_no,
                    "labor_line_id": line.id,
                    "employee_id": line.employee_id,
                },
                posted_by=performed_by,
            )
        else:
            deferred_count += 1
            
        line.is_posted = True
        line.posted_at = timezone.now()
        line.posted_by = performed_by
        line.posted_journal_entry = journal_entry
        line.save(update_fields=["is_posted", "posted_at", "posted_by", "posted_journal_entry", "updated_at"])
        posted_count += 1

    job = _refresh_job_rollups(job)
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_MATERIAL_MOVEMENT_POSTED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_LABOR_POSTED",
        metadata={
            "production_job_id": job.id,
            "job_no": job.job_no,
            "posted_count": posted_count,
            "deferred_accounting_count": deferred_count,
            "movement_date": posting_date.isoformat(),
        },
    )
    return job, True


def build_production_job_cost_sheet(job: ProductionJob) -> dict:
    """Planned BOM vs Actual raw materials, shortage/excess variance, labor, overhead & vendor outsource cost sheet."""
    output_basis = (
        Decimal(str(job.completed_output_qty))
        if (job.completed_output_qty or QUANTITY_ZERO) > QUANTITY_ZERO
        else Decimal(str(job.planned_output_qty or Decimal("1.000")))
    )
    material_buckets: dict[int, dict] = {}

    if job.bom_id:
        for bl in job.bom.lines.select_related("inventory_item", "inventory_item__product").all():
            planned_total = (
                Decimal(str(bl.quantity_per_unit))
                * (Decimal("1.00") + (Decimal(str(bl.wastage_percent or "0")) / Decimal("100.00")))
                * output_basis
            ).quantize(Decimal("0.001"))
            material_buckets[bl.inventory_item_id] = {
                "inventory_item_id": bl.inventory_item_id,
                "sku": bl.inventory_item.sku,
                "name": bl.inventory_item.product.name if bl.inventory_item.product_id else bl.inventory_item.sku,
                "unit_of_measure": bl.inventory_item.unit_of_measure,
                "planned_qty": planned_total,
                "issued_qty": QUANTITY_ZERO,
                "returned_qty": QUANTITY_ZERO,
                "actual_cost": MONEY_ZERO,
            }

    for ml in job.material_issue_lines.select_related("inventory_item", "inventory_item__product").all():
        b = material_buckets.get(ml.inventory_item_id)
        if b is None:
            b = {
                "inventory_item_id": ml.inventory_item_id,
                "sku": ml.inventory_item.sku,
                "name": ml.inventory_item.product.name if ml.inventory_item.product_id else ml.inventory_item.sku,
                "unit_of_measure": ml.inventory_item.unit_of_measure,
                "planned_qty": QUANTITY_ZERO,
                "issued_qty": QUANTITY_ZERO,
                "returned_qty": QUANTITY_ZERO,
                "actual_cost": MONEY_ZERO,
            }
            material_buckets[ml.inventory_item_id] = b
        qty = Decimal(str(ml.quantity or QUANTITY_ZERO))
        cost = Decimal(str(ml.line_total_cost or MONEY_ZERO))
        if ml.entry_kind == ProductionMaterialEntryKind.RETURN:
            b["returned_qty"] += qty
            b["actual_cost"] -= cost
        else:
            b["issued_qty"] += qty
            b["actual_cost"] += cost

    materials: list[dict] = []
    for b in material_buckets.values():
        net_used = (b["issued_qty"] - b["returned_qty"]).quantize(Decimal("0.001"))
        variance = (net_used - b["planned_qty"]).quantize(Decimal("0.001"))
        live_stock = None
        try:
            inv_obj = InventoryItem.objects.filter(pk=b["inventory_item_id"]).first()
            if inv_obj is not None:
                live_stock = f"{inv_obj.current_stock_quantity():.3f}"
        except Exception:
            live_stock = None
        materials.append(
            {
                "inventory_item_id": b["inventory_item_id"],
                "sku": b["sku"],
                "name": b["name"],
                "unit_of_measure": b["unit_of_measure"],
                "planned_qty": f"{b['planned_qty']:.3f}",
                "issued_qty": f"{b['issued_qty']:.3f}",
                "returned_qty": f"{b['returned_qty']:.3f}",
                "net_used_qty": f"{net_used:.3f}",
                "variance_qty": f"{variance:.3f}",
                "status": "EXCESS" if variance > QUANTITY_ZERO else ("SAVED" if variance < QUANTITY_ZERO else "EXACT"),
                "actual_cost": f"{max(MONEY_ZERO, b['actual_cost']):.2f}",
                "actual_per_unit": f"{(max(QUANTITY_ZERO, net_used) / output_basis).quantize(Decimal('0.001')):.3f}" if output_basis > QUANTITY_ZERO else "0.000",
                "live_stock_remaining": live_stock,
            }
        )

    from accounting.models import StaffAdvance, StaffAdvanceStatus
    from manufacturing.models import ProductionJobType

    labor_rows = list(job.labor_lines.select_related("employee").all())
    by_worker: dict[str, dict] = {}
    emp_ids: set[int] = set()
    paid_total = MONEY_ZERO
    adv_adj_total = MONEY_ZERO
    for lr in labor_rows:
        amt = _money(lr.wage_amount)
        if lr.employee_id:
            emp_ids.add(lr.employee_id)
        wkey = f"emp-{lr.employee_id}" if lr.employee_id else "unassigned"
        wname = lr.employee.name if lr.employee_id else "Unassigned"
        wb = by_worker.get(wkey)
        if wb is None:
            wb = {"key": wkey, "name": wname, "employee_id": lr.employee_id, "total_wage": MONEY_ZERO, "paid_wage": MONEY_ZERO, "advance_adjusted": MONEY_ZERO}
            by_worker[wkey] = wb
        wb["total_wage"] += amt
        if lr.is_paid:
            wb["paid_wage"] += amt
            paid_total += amt
        adj = _money(lr.advance_adjusted_amount)
        wb["advance_adjusted"] += adj
        adv_adj_total += adj
    adv_map: dict[int, Decimal] = {}
    if emp_ids:
        for adv in StaffAdvance.objects.filter(
            employee_id__in=emp_ids,
            status__in=[StaffAdvanceStatus.DISBURSED, StaffAdvanceStatus.PARTIALLY_RECOVERED],
        ):
            adv_map[adv.employee_id] = (adv_map.get(adv.employee_id, MONEY_ZERO) + adv.outstanding_amount).quantize(Decimal("0.01"))

    raw_cost = _money(job.total_issued_cost)
    labor_cost = _money(job.labor_cost)
    overhead_cost = _money(job.overhead_cost)
    vendor_bill = _money(job.vendor_bill_amount)
    vendor_transport = _money(job.vendor_transport_cost)
    total_cost = (raw_cost + labor_cost + overhead_cost + vendor_bill + vendor_transport).quantize(Decimal("0.01"))
    unit_cost = (total_cost / output_basis).quantize(Decimal("0.01")) if output_basis > QUANTITY_ZERO else MONEY_ZERO

    return {
        "job_id": job.id,
        "job_no": job.job_no,
        "execution_mode": job.execution_mode,
        "stock_neutral_finishing": job.job_type == ProductionJobType.FINISHING,
        "vendor_name": job.vendor.name if job.vendor_id else None,
        "vendor_challan_no": job.vendor_challan_no,
        "vendor_purchase_bill_no": getattr(job.vendor_purchase_bill, "bill_no", None) if job.vendor_purchase_bill_id else None,
        "output_basis_qty": f"{output_basis:.3f}",
        "completion_days": job.completion_days,
        "totals": {
            "raw_material_cost": f"{raw_cost:.2f}",
            "labor_cost": f"{labor_cost:.2f}",
            "overhead_cost": f"{overhead_cost:.2f}",
            "vendor_bill_amount": f"{vendor_bill:.2f}",
            "vendor_transport_cost": f"{vendor_transport:.2f}",
            "total_production_cost": f"{total_cost:.2f}",
            "cost_per_finished_unit": f"{unit_cost:.2f}",
        },
        "labor_summary": {
            "total_labor_cost": f"{labor_cost:.2f}",
            "paid_total": f"{paid_total:.2f}",
            "unpaid_total": f"{max(MONEY_ZERO, labor_cost - paid_total):.2f}",
            "advance_adjusted_total": f"{adv_adj_total:.2f}",
            "by_worker": [
                {
                    "key": b["key"],
                    "name": b["name"],
                    "employee_id": b["employee_id"],
                    "total_wage": f"{b['total_wage']:.2f}",
                    "paid_wage": f"{b['paid_wage']:.2f}",
                    "unpaid_wage": f"{max(MONEY_ZERO, b['total_wage'] - b['paid_wage']):.2f}",
                    "advance_adjusted": f"{b['advance_adjusted']:.2f}",
                    "advance_outstanding": f"{adv_map.get(b['employee_id'], MONEY_ZERO):.2f}" if b["employee_id"] else "0.00",
                }
                for b in by_worker.values()
            ],
        },
        "materials": materials,
    }


@transaction.atomic
def create_bom_revision_from_job(
    *,
    job_id: int,
    performed_by=None,
    activate: bool = False,
    set_default: bool = True,
    notes: str = "",
) -> ManufacturingBom:
    """Create a NEW BOM revision (max_rev + 1) from a job's actual net material usage.

    Never mutates an existing Active BOM so historical jobs and audits stay 100% intact.
    """
    job = (
        ProductionJob.objects.select_related("bom", "finished_good_inventory_item")
        .prefetch_related("material_issue_lines", "material_issue_lines__inventory_item")
        .get(pk=job_id)
    )
    sheet = build_production_job_cost_sheet(job)
    fg = job.finished_good_inventory_item
    max_rev = (
        ManufacturingBom.objects.filter(finished_good_inventory_item=fg)
        .order_by("-revision_no")
        .values_list("revision_no", flat=True)
        .first()
        or 0
    )
    lines_payload = []
    idx = 1
    for mat in sheet["materials"]:
        per_unit = _quantity(mat["actual_per_unit"])
        if per_unit <= QUANTITY_ZERO:
            continue
        lines_payload.append(
            {
                "inventory_item": InventoryItem.objects.get(pk=mat["inventory_item_id"]),
                "quantity_per_unit": per_unit,
                "wastage_percent": Decimal("0.00"),
                "sort_order": idx,
                "notes": f"Derived from {job.job_no} actual usage",
            }
        )
        idx += 1
    if not lines_payload:
        raise ValueError("Cannot create BOM revision: job has no net positive material usage.")

    new_bom = ManufacturingBom.objects.create(
        finished_good_inventory_item=fg,
        revision_no=max_rev + 1,
        status=ManufacturingBomStatus.DRAFT,
        is_default=False,
        notes=_string(notes) or f"Revision created from actuals of {job.job_no}",
    )
    _replace_bom_lines(bom=new_bom, lines=lines_payload)
    if activate:
        new_bom, _ = activate_manufacturing_bom(bom_id=new_bom.id, performed_by=performed_by)
        if set_default:
            ManufacturingBom.objects.filter(
                finished_good_inventory_item=fg,
                is_default=True,
                status=ManufacturingBomStatus.ACTIVE,
            ).exclude(pk=new_bom.id).update(is_default=False)
            new_bom.is_default = True
            new_bom.save(update_fields=["is_default", "updated_at"])
    return new_bom


@transaction.atomic
def update_production_job_costing(
    *,
    job_id: int,
    performed_by=None,
    execution_mode: str | None = None,
    vendor_id: int | None = None,
    vendor_challan_no: str | None = None,
    vendor_bill_amount: Decimal | str | None = None,
    vendor_transport_cost: Decimal | str | None = None,
    vendor_purchase_bill_id: int | None = None,
    overhead_cost: Decimal | str | None = None,
    notes: str | None = None,
) -> ProductionJob:
    """Update vendor outsource & overhead costing on a draft, released, or in-progress ProductionJob."""
    from accounting.models import Vendor
    from inventory.models import PurchaseBill
    from manufacturing.models import ProductionExecutionMode

    job = ProductionJob.objects.select_for_update(of=("self",)).get(pk=job_id)
    if job.status in {ProductionJobStatus.COMPLETED, ProductionJobStatus.CANCELLED}:
        raise ValueError(f"Cannot update costing on a {job.status} production job.")

    if execution_mode is not None:
        mode = str(execution_mode).strip().upper()
        if mode not in ProductionExecutionMode.values:
            raise ValueError(f"Invalid execution_mode '{mode}'. Use IN_HOUSE or VENDOR_OUTSOURCE.")
        job.execution_mode = mode
    if vendor_id is not None:
        job.vendor = Vendor.objects.get(pk=vendor_id) if vendor_id else None
    if vendor_challan_no is not None:
        job.vendor_challan_no = _string(vendor_challan_no)[:80]
    if vendor_bill_amount not in (None, ""):
        val = _money(vendor_bill_amount)
        if val < MONEY_ZERO:
            raise ValueError("vendor_bill_amount cannot be negative.")
        job.vendor_bill_amount = val
    if vendor_transport_cost not in (None, ""):
        val = _money(vendor_transport_cost)
        if val < MONEY_ZERO:
            raise ValueError("vendor_transport_cost cannot be negative.")
        job.vendor_transport_cost = val
    if vendor_purchase_bill_id is not None:
        job.vendor_purchase_bill = (
            PurchaseBill.objects.get(pk=vendor_purchase_bill_id) if vendor_purchase_bill_id else None
        )
    if overhead_cost not in (None, ""):
        val = _money(overhead_cost)
        if val < MONEY_ZERO:
            raise ValueError("overhead_cost cannot be negative.")
        job.overhead_cost = val
    if notes is not None:
        job.notes = _string(notes)

    job.save()
    job = _refresh_job_rollups(job)
    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_JOB_UPDATED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_JOB_COSTING_UPDATED",
        metadata={
            "production_job_id": job.id,
            "job_no": job.job_no,
            "execution_mode": job.execution_mode,
            "vendor_id": job.vendor_id,
            "vendor_bill_amount": f"{job.vendor_bill_amount:.2f}",
            "vendor_transport_cost": f"{job.vendor_transport_cost:.2f}",
            "overhead_cost": f"{job.overhead_cost:.2f}",
        },
    )
    return job


@transaction.atomic
def pay_production_labor_line(
    *,
    job_id: int,
    labor_line_id: int,
    finance_account_id: int | None = None,
    payment_mode: str = "",
    payment_date=None,
    reference_no: str = "",
    advance_adjust_amount: Decimal | str | None = None,
    work_completed_date=None,
    performed_by=None,
):
    """Option C hybrid direct per-job Cash/UPI/Bank payout + optional StaffAdvance adjustment on ProductionJob."""
    from accounting.models import (
        FinanceAccount,
        StaffAdvance,
        StaffAdvanceRecovery,
        StaffAdvanceRecoverySource,
        StaffAdvanceStatus,
    )
    from manufacturing.models import ProductionLaborLine

    job = ProductionJob.objects.select_for_update(of=("self",)).get(pk=job_id)
    line = (
        ProductionLaborLine.objects.select_for_update()
        .select_related("employee")
        .get(pk=labor_line_id, production_job=job)
    )
    if line.is_paid:
        raise ValueError("This production labor line is already marked paid.")
    wage = _money(line.wage_amount)
    if wage <= MONEY_ZERO:
        raise ValueError("Cannot pay a zero-amount labor line.")

    adv_req = _money(advance_adjust_amount) if advance_adjust_amount not in (None, "") else MONEY_ZERO
    if adv_req < MONEY_ZERO:
        raise ValueError("Advance adjustment cannot be negative.")
    if adv_req > wage:
        raise ValueError("Advance adjustment cannot exceed wage amount.")

    net_to_pay = (wage - adv_req).quantize(Decimal("0.01"))
    fa = None
    if finance_account_id:
        fa = FinanceAccount.objects.get(pk=finance_account_id)
        if not fa.is_active:
            raise ValueError("Selected finance account is inactive.")
    elif net_to_pay > MONEY_ZERO:
        raise ValueError("Select a Cash/UPI/Bank finance account for net payout.")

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
            raise ValueError("Link an HR employee profile to this labor line before adjusting staff advance.")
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
                f"Requested advance adjustment (₹{remaining_adv:.2f}) exceeds open advance balance (₹{available_adv:.2f})."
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
                production_labor_line=line,
                reference_no=(reference_no or f"{job.job_no}-L{line.id}")[:100],
                recorded_by=performed_by,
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
    line.paid_by = performed_by
    if work_completed_date:
        line.work_completed_date = work_completed_date
    elif not line.work_completed_date:
        line.work_completed_date = pay_dt
    if not line.work_started_date:
        start_dt = job.started_at or job.released_at or job.created_at
        if start_dt:
            line.work_started_date = start_dt.date()
    line.save(update_fields=list(line.PAYOUT_TRACKING_FIELDS))

    log_manufacturing_event(
        action_type=AuditLog.ActionType.PRODUCTION_JOB_UPDATED,
        instance=job,
        performed_by=performed_by,
        event="PRODUCTION_WORKER_PAID",
        metadata={
            "production_job_id": job.id,
            "job_no": job.job_no,
            "labor_line_id": line.id,
            "employee_id": line.employee_id,
            "wage_amount": f"{wage:.2f}",
            "advance_adjusted_amount": f"{adjusted_total:.2f}",
            "net_paid_amount": f"{line.net_paid_amount:.2f}",
            "payment_mode": mode,
            "reference_no": line.reference_no,
        },
    )
    return job, line
