"""Admin API views for Product, Rental Asset & Sold Goods Maintenance Control."""
from __future__ import annotations

from datetime import date
from decimal import InvalidOperation
from typing import Any

from django.db.models import Q, Sum
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from accounting.models import FinanceAccount, Vendor
from api.v1.permissions import IsAdmin
from billing.models import BillingInvoice, DirectSale
from branch_control.services.branch_service import resolve_request_branch_id
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    ServiceCatalogItem,
    ServiceCatalogItemStatus,
    StockLocation,
    StockLocationType,
)
from products_core.models import Product, RentalAsset
from service_desk.models import (
    MONEY_ZERO,
    EstimateVarianceStatus,
    MaintenanceLocationMode,
    MaintenanceOrder,
    MaintenanceOrderStatus,
    MaintenanceSourceType,
    ServiceTechnician,
)
from service_desk.services.maintenance_pdf_service import render_maintenance_document_pdf
from service_desk.services.maintenance_service import (
    build_maintenance_labor_summary,
    build_maintenance_material_summary,
    build_vendor_and_maintenance_stock_report,
    cancel_maintenance_order,
    complete_maintenance_order,
    create_maintenance_order,
    dispatch_maintenance_order,
    get_location_physical_qty,
    mark_in_maintenance,
    pay_maintenance_labor_line,
    settle_and_post_maintenance_ledger,
    update_maintenance_costs_and_materials,
)
from service_desk.services.service_warranty_service import filter_worker_employees
from subscriptions.enums import RentalAssetStatus


def _parse_date(raw: Any) -> date | None:
    if not raw:
        return None
    if isinstance(raw, date):
        return raw
    return date.fromisoformat(str(raw).strip()[:10])


def _parse_bool(raw: Any, default: bool = False) -> bool:
    if raw is None:
        return default
    if isinstance(raw, bool):
        return raw
    return str(raw).strip().lower() in {"1", "true", "yes", "on"}


def _serialize_maintenance_order(order: MaintenanceOrder, *, include_details: bool = False) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "id": order.id,
        "order_no": order.order_no,
        "branch_id": order.branch_id,
        "branch_code": order.branch.code if order.branch_id else None,
        "branch_name": order.branch.name if order.branch_id else None,
        "source_type": order.source_type,
        "source_type_label": order.get_source_type_display(),
        "location_mode": order.location_mode,
        "location_mode_label": order.get_location_mode_display(),
        "status": order.status,
        "status_label": order.get_status_display(),
        "inventory_item_id": order.inventory_item_id,
        "product_id": order.product_id,
        "product_name": order.product_name_snapshot,
        "sku": order.sku_snapshot,
        "quantity": str(order.quantity),
        "rental_asset_id": order.rental_asset_id,
        "rental_asset_code": order.rental_asset.asset_code if order.rental_asset_id else None,
        "subscription_id": order.subscription_id,
        "direct_sale_id": order.direct_sale_id,
        "billing_invoice_id": order.billing_invoice_id,
        "customer_id": order.customer_id,
        "customer_name": order.customer_name,
        "customer_phone": order.customer_phone,
        "customer_address": order.customer_address,
        "service_request_id": order.service_request_id,
        "service_catalog_item_id": order.service_catalog_item_id,
        "source_location_id": order.source_location_id,
        "source_location_name": order.source_location.name if order.source_location_id else None,
        "maintenance_location_id": order.maintenance_location_id,
        "maintenance_location_name": order.maintenance_location.name if order.maintenance_location_id else None,
        "return_location_id": order.return_location_id,
        "return_location_name": order.return_location.name if order.return_location_id else None,
        "vendor_id": order.vendor_id,
        "vendor_name": order.vendor_name,
        "vendor_phone": order.vendor_phone,
        "assigned_technician_id": order.assigned_technician_id,
        "assigned_technician_name": order.assigned_technician.name if order.assigned_technician_id else None,
        "assigned_employee_id": order.assigned_employee_id,
        "assigned_employee_name": order.assigned_employee.name if order.assigned_employee_id else None,
        "stock_dispatched": order.stock_dispatched,
        "stock_returned": order.stock_returned,
        "issue_title": order.issue_title,
        "issue_details": order.issue_details,
        "work_notes": order.work_notes,
        "transport_vehicle_details": order.transport_vehicle_details,
        "dispatched_at": order.dispatched_at.isoformat() if order.dispatched_at else None,
        "expected_return_date": order.expected_return_date.isoformat() if order.expected_return_date else None,
        "completed_at": order.completed_at.isoformat() if order.completed_at else None,
        "completion_days": order.completion_days,
        "days_elapsed": order.days_elapsed,
        # Estimates & variance
        "estimated_repair_cost": str(order.estimated_repair_cost),
        "estimated_material_cost": str(order.estimated_material_cost),
        "estimated_transport_cost": str(order.estimated_transport_cost),
        "estimated_total_cost": str(order.estimated_total_cost),
        "estimated_van_fare_charge": str(order.estimated_van_fare_charge),
        "estimated_customer_charge": str(order.estimated_customer_charge),
        "estimate_locked": order.estimate_locked,
        "estimate_variance_status": order.estimate_variance_status,
        "estimate_variance_status_label": order.get_estimate_variance_status_display(),
        "estimate_variance_amount": str(order.estimate_variance_amount),
        "estimate_variance_reason": order.estimate_variance_reason,
        # Actual Costs
        "outbound_transport_cost": str(order.outbound_transport_cost),
        "return_transport_cost": str(order.return_transport_cost),
        "total_transport_cost": str(order.total_transport_cost),
        "workshop_labour_cost": str(order.workshop_labour_cost),
        "vendor_repair_charge": str(order.vendor_repair_charge),
        "raw_material_cost": str(order.raw_material_cost),
        "other_expense_cost": str(order.other_expense_cost),
        "total_maintenance_cost": str(order.total_maintenance_cost),
        # Customer Billing & Van Fare
        "is_customer_billable": order.is_customer_billable,
        "customer_repair_charge": str(order.customer_repair_charge),
        "customer_van_fare": str(order.customer_van_fare),
        "customer_material_charge": str(order.customer_material_charge),
        "customer_tax_rate_percent": str(order.customer_tax_rate_percent),
        "customer_tax_amount": str(order.customer_tax_amount),
        "total_customer_charge": str(order.total_customer_charge),
        "net_margin_or_cost": str(order.net_margin_or_cost),
        "customer_payment_status": order.customer_payment_status,
        "customer_paid_amount": str(order.customer_paid_amount),
        "customer_payment_method": order.customer_payment_method,
        "customer_finance_account_id": order.customer_finance_account_id,
        "vendor_payment_status": order.vendor_payment_status,
        "vendor_paid_amount": str(order.vendor_paid_amount),
        "cost_finance_account_id": order.cost_finance_account_id,
        "ledger_posted": order.ledger_posted,
        "journal_entry_id": order.journal_entry_id,
        "journal_entry_no": order.journal_entry.entry_no if order.journal_entry_id else None,
        "created_at": order.created_at.isoformat() if order.created_at else None,
        "updated_at": order.updated_at.isoformat() if order.updated_at else None,
    }
    if include_details:
        payload["material_lines"] = [
            {
                "id": line.id,
                "entry_kind": line.entry_kind,
                "entry_kind_label": line.get_entry_kind_display(),
                "stage": line.stage,
                "stage_label": line.get_stage_display(),
                "issued_to_employee_id": line.issued_to_employee_id,
                "issued_to_employee_name": line.issued_to_employee.name if line.issued_to_employee_id else None,
                "inventory_item_id": line.inventory_item_id,
                "inventory_sku": line.inventory_item.sku if line.inventory_item_id else None,
                "material_name": line.material_name,
                "unit_of_measure": line.unit_of_measure,
                "quantity": str(line.quantity),
                "unit_cost": str(line.unit_cost),
                "total_cost": str(line.total_cost),
                "is_billable_to_customer": line.is_billable_to_customer,
                "customer_charge_amount": str(line.customer_charge_amount),
                "stock_location_id": line.stock_location_id,
                "stock_location_name": line.stock_location.name if line.stock_location_id else None,
                "stock_deducted": line.stock_deducted,
                "stock_ledger_id": line.stock_ledger_id,
                "issued_at": line.issued_at.isoformat() if line.issued_at else None,
                "notes": line.notes,
            }
            for line in order.material_lines.select_related("inventory_item", "stock_location", "issued_to_employee").all()
        ]
        payload["material_summary"] = build_maintenance_material_summary(order)
        payload["labor_lines"] = [
            {
                "id": lr.id,
                "stage": lr.stage,
                "stage_label": lr.get_stage_display(),
                "employee_id": lr.employee_id,
                "employee_name": lr.employee.name if lr.employee_id else None,
                "technician_id": lr.technician_id,
                "technician_name": lr.technician.name if lr.technician_id else None,
                "service_id": lr.service_id,
                "service_name": lr.service.name if lr.service_id else None,
                "work_part": lr.work_part,
                "activity_name": lr.activity_name,
                "wage_type": lr.wage_type,
                "wage_type_label": lr.get_wage_type_display(),
                "piece_count": str(lr.piece_count),
                "rate_per_unit": str(lr.rate_per_unit),
                "wage_amount": str(lr.wage_amount),
                "work_started_date": lr.work_started_date.isoformat() if lr.work_started_date else None,
                "work_completed_date": lr.work_completed_date.isoformat() if lr.work_completed_date else None,
                "days_taken": lr.days_taken,
                "is_paid": lr.is_paid,
                "payment_date": lr.payment_date.isoformat() if lr.payment_date else None,
                "payment_mode": lr.payment_mode,
                "finance_account_id": lr.finance_account_id,
                "finance_account_name": lr.finance_account.name if lr.finance_account_id else None,
                "reference_no": lr.reference_no,
                "advance_adjusted_amount": str(lr.advance_adjusted_amount),
                "net_paid_amount": str(lr.net_paid_amount),
                "salary_sheet_id": lr.salary_sheet_id,
                "paid_at": lr.paid_at.isoformat() if lr.paid_at else None,
                "notes": lr.notes,
            }
            for lr in order.labor_lines.select_related("employee", "technician", "service", "finance_account").all()
        ]
        payload["labor_summary"] = build_maintenance_labor_summary(order)
        payload["events"] = [
            {
                "id": ev.id,
                "event_type": ev.event_type,
                "note": ev.note,
                "actor_name": ev.actor.get_full_name() or ev.actor.username if ev.actor_id else None,
                "payload": ev.payload,
                "created_at": ev.created_at.isoformat() if ev.created_at else None,
            }
            for ev in order.events.select_related("actor").all()
        ]
    return payload


def _base_order_queryset():
    return MaintenanceOrder.objects.select_related(
        "branch",
        "inventory_item",
        "product",
        "rental_asset",
        "customer",
        "vendor",
        "assigned_technician",
        "assigned_employee",
        "source_location",
        "maintenance_location",
        "return_location",
        "journal_entry",
    ).prefetch_related(
        "material_lines__inventory_item",
        "material_lines__stock_location",
        "material_lines__issued_to_employee",
        "labor_lines__employee",
        "labor_lines__technician",
        "labor_lines__service",
        "events__actor",
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_options_view(request):
    """Lookup options for Maintenance Workbench: Finished Goods, Rental Assets, Materials, Locations, Vendors & Workers."""
    from accounting.models import EmployeeProfile, EmployeeStatus

    fg_items = (
        InventoryItem.objects.select_related("product", "default_stock_location", "preferred_stock_location")
        .filter(
            is_active=True,
            stock_item_type__in=[InventoryItemType.FINISHED_GOOD, InventoryItemType.ACCESSORY],
        )
        .order_by("stock_item_type", "product__name", "id")[:500]
    )
    raw_materials = (
        InventoryItem.objects.select_related("product", "default_stock_location")
        .filter(is_active=True)
        .order_by("stock_item_type", "product__name", "id")[:400]
    )
    rental_assets = (
        RentalAsset.objects.select_related("product", "current_location")
        .exclude(status=RentalAssetStatus.RETIRED)
        .order_by("asset_code", "id")[:400]
    )
    locations = StockLocation.objects.select_related("vendor", "branch").filter(is_active=True).order_by("location_type", "name")
    vendors = Vendor.objects.filter(is_active=True).order_by("name")[:300]
    technicians = ServiceTechnician.objects.filter(is_active=True).order_by("name")[:300]
    employees = filter_worker_employees(
        EmployeeProfile.objects.select_related("branch")
        .exclude(employment_status=EmployeeStatus.INACTIVE)
        .order_by("name", "id")[:300],
        include_draft=True,
    )
    finance_accounts = FinanceAccount.objects.filter(is_active=True).order_by("name")
    service_catalog = ServiceCatalogItem.objects.filter(status=ServiceCatalogItemStatus.ACTIVE).order_by("name")[:200]
    products = Product.objects.filter(is_active=True).order_by("name")[:400]

    operational_locations = [l for l in locations if l.location_type not in {StockLocationType.WORKSHOP_MAINTENANCE, StockLocationType.VENDOR_WAREHOUSE}]

    fg_payload = []
    for item in fg_items:
        loc_balances = []
        for oloc in operational_locations:
            q_loc = get_location_physical_qty(item, oloc)
            if q_loc > 0:
                loc_balances.append({"location_id": oloc.id, "location_name": oloc.name, "qty": str(q_loc)})
        fg_payload.append(
            {
                "id": item.id,
                "product_id": item.product_id,
                "sku": item.sku,
                "stock_item_type": item.stock_item_type,
                "unit_of_measure": item.unit_of_measure,
                "name": item.product.name if item.product_id else (item.sku or f"Item #{item.id}"),
                "physical_qty": str(item.current_stock_quantity()),
                "available_qty": str(item.available_qty()),
                "unit_cost": str(item.standard_unit_cost or item.purchase_unit_cost or MONEY_ZERO),
                "default_stock_location_id": item.preferred_stock_location_id or item.default_stock_location_id,
                "location_balances": loc_balances,
            }
        )

    return Response(
        {
            "finished_goods": fg_payload,
            "products": [{"id": p.id, "name": p.name, "product_code": p.product_code} for p in products],
            "rental_assets": [
                {
                    "id": a.id,
                    "asset_code": a.asset_code,
                    "serial_no": a.serial_no,
                    "product_id": a.product_id,
                    "product_name": a.product.name if a.product_id else "",
                    "status": a.status,
                    "current_location_id": a.current_location_id,
                    "current_location_name": a.current_location.name if a.current_location_id else None,
                    "purchase_cost": str(a.purchase_cost),
                }
                for a in rental_assets
            ],
            "raw_materials": [
                {
                    "id": m.id,
                    "sku": m.sku,
                    "name": m.product.name if m.product_id else (m.sku or f"Item #{m.id}"),
                    "stock_item_type": m.stock_item_type,
                    "unit_of_measure": m.unit_of_measure,
                    "unit_cost": str(m.standard_unit_cost or m.purchase_unit_cost or MONEY_ZERO),
                    "current_stock": str(m.current_stock_quantity()),
                    "default_stock_location_id": m.default_stock_location_id,
                }
                for m in raw_materials
            ],
            "stock_locations": [
                {
                    "id": l.id,
                    "code": l.code,
                    "name": l.name,
                    "location_type": l.location_type,
                    "branch_id": l.branch_id,
                    "branch_name": l.branch.name if l.branch_id else None,
                    "vendor_id": l.vendor_id,
                    "vendor_name": l.vendor.name if l.vendor_id else None,
                }
                for l in locations
            ],
            "vendors": [
                {
                    "id": v.id,
                    "vendor_code": v.vendor_code,
                    "name": v.name,
                    "phone": v.phone or v.whatsapp or "",
                    "address": v.address,
                }
                for v in vendors
            ],
            "technicians": [
                {
                    "id": t.id,
                    "name": t.name,
                    "phone": t.phone,
                    "role_label": t.get_role_display(),
                    "default_labour_rate": str(t.default_labour_rate),
                }
                for t in technicians
            ],
            "employees": [
                {
                    "id": e.id,
                    "employee_code": e.employee_code,
                    "name": e.name,
                    "phone": e.phone,
                    "designation": e.designation,
                    "department": e.department,
                    "employment_status": e.employment_status,
                    "is_active": e.is_active,
                }
                for e in employees
            ],
            "finance_accounts": [{"id": fa.id, "name": fa.name, "kind": fa.kind} for fa in finance_accounts],
            "service_catalog": [
                {
                    "id": s.id,
                    "code": s.code,
                    "name": s.name,
                    "standard_price": str(s.standard_price),
                    "estimated_labour_cost": str(s.estimated_labour_cost),
                    "estimated_material_cost": str(s.estimated_material_cost),
                    "tax_rate_percent": str(s.tax_rate_percent),
                }
                for s in service_catalog
            ],
            "source_types": [{"value": k, "label": v} for k, v in MaintenanceSourceType.choices],
            "location_modes": [{"value": k, "label": v} for k, v in MaintenanceLocationMode.choices],
            "statuses": [{"value": k, "label": v} for k, v in MaintenanceOrderStatus.choices],
            "variance_statuses": [{"value": k, "label": v} for k, v in EstimateVarianceStatus.choices],
        }
    )


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_orders_view(request):
    if request.method == "GET":
        qs = _base_order_queryset().order_by("-created_at", "-id")
        src = (request.query_params.get("source_type") or "").strip().upper()
        loc_mode = (request.query_params.get("location_mode") or "").strip().upper()
        status_filter = (request.query_params.get("status") or "").strip().upper()
        vendor_id = request.query_params.get("vendor_id")
        branch_id = resolve_request_branch_id(request)
        q = (request.query_params.get("q") or "").strip()

        if src and src != "ALL":
            qs = qs.filter(source_type=src)
        if loc_mode and loc_mode != "ALL":
            qs = qs.filter(location_mode=loc_mode)
        if status_filter and status_filter != "ALL":
            qs = qs.filter(status=status_filter)
        if vendor_id:
            qs = qs.filter(vendor_id=vendor_id)
        if branch_id:
            qs = qs.filter(
                Q(branch_id=branch_id)
                | Q(source_location__branch_id=branch_id)
                | Q(maintenance_location__branch_id=branch_id)
                | Q(return_location__branch_id=branch_id)
                | Q(subscription__branch_id=branch_id)
                | Q(direct_sale__branch_id=branch_id)
            ).distinct()
        if q:
            qs = qs.filter(
                Q(order_no__icontains=q)
                | Q(product_name_snapshot__icontains=q)
                | Q(sku_snapshot__icontains=q)
                | Q(customer_name__icontains=q)
                | Q(customer_phone__icontains=q)
                | Q(vendor_name__icontains=q)
                | Q(issue_title__icontains=q)
            )

        agg = qs.aggregate(
            total_maintenance_cost=Sum("total_maintenance_cost"),
            total_transport_cost=Sum("total_transport_cost"),
            total_customer_charge=Sum("total_customer_charge"),
            total_van_fare=Sum("customer_van_fare"),
        )
        rows = list(qs[:200])
        return Response(
            {
                "count": qs.count(),
                "summary": {
                    "total_orders": qs.count(),
                    "active_in_maintenance": qs.filter(
                        status__in=[MaintenanceOrderStatus.DISPATCHED, MaintenanceOrderStatus.IN_MAINTENANCE]
                    ).count(),
                    "completed_returned": qs.filter(status=MaintenanceOrderStatus.COMPLETED_RETURNED).count(),
                    "scrapped": qs.filter(status=MaintenanceOrderStatus.SCRAPPED).count(),
                    "total_transport_cost": str(agg["total_transport_cost"] or MONEY_ZERO),
                    "total_maintenance_cost": str(agg["total_maintenance_cost"] or MONEY_ZERO),
                    "total_customer_charge": str(agg["total_customer_charge"] or MONEY_ZERO),
                    "total_van_fare": str(agg["total_van_fare"] or MONEY_ZERO),
                },
                "results": [_serialize_maintenance_order(o, include_details=True) for o in rows],
            }
        )

    data = request.data
    try:
        order = create_maintenance_order(
            source_type=data.get("source_type") or MaintenanceSourceType.FINISHED_GOOD,
            location_mode=data.get("location_mode") or MaintenanceLocationMode.OWN_WAREHOUSE,
            issue_title=data.get("issue_title") or "",
            issue_details=data.get("issue_details") or "",
            inventory_item_id=int(data["inventory_item_id"]) if data.get("inventory_item_id") else None,
            product_id=int(data["product_id"]) if data.get("product_id") else None,
            quantity=data.get("quantity") or "1.000",
            rental_asset_id=int(data["rental_asset_id"]) if data.get("rental_asset_id") else None,
            customer_id=int(data["customer_id"]) if data.get("customer_id") else None,
            customer_name=data.get("customer_name") or "",
            customer_phone=data.get("customer_phone") or "",
            customer_address=data.get("customer_address") or "",
            subscription_id=int(data["subscription_id"]) if data.get("subscription_id") else None,
            direct_sale_id=int(data["direct_sale_id"]) if data.get("direct_sale_id") else None,
            billing_invoice_id=int(data["billing_invoice_id"]) if data.get("billing_invoice_id") else None,
            service_request_id=int(data["service_request_id"]) if data.get("service_request_id") else None,
            service_catalog_item_id=int(data["service_catalog_item_id"]) if data.get("service_catalog_item_id") else None,
            source_location_id=int(data["source_location_id"]) if data.get("source_location_id") else None,
            maintenance_location_id=int(data["maintenance_location_id"]) if data.get("maintenance_location_id") else None,
            return_location_id=int(data["return_location_id"]) if data.get("return_location_id") else None,
            vendor_id=int(data["vendor_id"]) if data.get("vendor_id") else None,
            vendor_name=data.get("vendor_name") or "",
            vendor_phone=data.get("vendor_phone") or "",
            assigned_technician_id=int(data["assigned_technician_id"]) if data.get("assigned_technician_id") else None,
            assigned_employee_id=int(data["assigned_employee_id"]) if data.get("assigned_employee_id") else None,
            transport_vehicle_details=data.get("transport_vehicle_details") or "",
            expected_return_date=_parse_date(data.get("expected_return_date")),
            estimated_repair_cost=data.get("estimated_repair_cost"),
            estimated_material_cost=data.get("estimated_material_cost"),
            estimated_transport_cost=data.get("estimated_transport_cost"),
            estimated_van_fare_charge=data.get("estimated_van_fare_charge"),
            estimated_customer_charge=data.get("estimated_customer_charge"),
            outbound_transport_cost=data.get("outbound_transport_cost"),
            return_transport_cost=data.get("return_transport_cost"),
            workshop_labour_cost=data.get("workshop_labour_cost"),
            vendor_repair_charge=data.get("vendor_repair_charge"),
            other_expense_cost=data.get("other_expense_cost"),
            is_customer_billable=data.get("is_customer_billable"),
            customer_repair_charge=data.get("customer_repair_charge"),
            customer_van_fare=data.get("customer_van_fare"),
            customer_tax_rate_percent=data.get("customer_tax_rate_percent"),
            material_lines=data.get("material_lines") if isinstance(data.get("material_lines"), list) else None,
            labor_lines=data.get("labor_lines") if isinstance(data.get("labor_lines"), list) else None,
            deduct_material_stock=_parse_bool(data.get("deduct_material_stock"), False),
            branch_id=int(data["branch_id"]) if data.get("branch_id") else resolve_request_branch_id(request),
            dispatch_immediately=_parse_bool(data.get("dispatch_immediately"), False),
            created_by=request.user,
        )
    except (ValueError, TypeError, InvalidOperation, Exception) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    return Response(
        _serialize_maintenance_order(_base_order_queryset().get(pk=order.id), include_details=True),
        status=status.HTTP_201_CREATED,
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_detail_view(request, order_id: int):
    order = get_object_or_404(_base_order_queryset(), pk=order_id)
    return Response(_serialize_maintenance_order(order, include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_dispatch_view(request, order_id: int):
    data = request.data
    try:
        order = dispatch_maintenance_order(
            order_id=order_id,
            actor=request.user,
            expected_return_date=_parse_date(data.get("expected_return_date")),
            transport_vehicle_details=data.get("transport_vehicle_details"),
            outbound_transport_cost=data.get("outbound_transport_cost"),
            source_location_id=int(data["source_location_id"]) if data.get("source_location_id") else None,
            maintenance_location_id=int(data["maintenance_location_id"]) if data.get("maintenance_location_id") else None,
        )
    except (ValueError, TypeError, InvalidOperation, Exception) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_maintenance_order(_base_order_queryset().get(pk=order.id), include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_start_view(request, order_id: int):
    try:
        order = mark_in_maintenance(
            order_id=order_id,
            actor=request.user,
            work_notes=request.data.get("work_notes") or "",
        )
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_maintenance_order(_base_order_queryset().get(pk=order.id), include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_costs_view(request, order_id: int):
    data = request.data
    try:
        order = update_maintenance_costs_and_materials(
            order_id=order_id,
            actor=request.user,
            vendor_id=(int(data["vendor_id"]) if data.get("vendor_id") else (0 if "vendor_id" in data and not data.get("vendor_id") else None)),
            vendor_name=data.get("vendor_name"),
            vendor_phone=data.get("vendor_phone"),
            assigned_technician_id=(int(data["assigned_technician_id"]) if data.get("assigned_technician_id") else (0 if "assigned_technician_id" in data and not data.get("assigned_technician_id") else None)),
            assigned_employee_id=(int(data["assigned_employee_id"]) if data.get("assigned_employee_id") else (0 if "assigned_employee_id" in data and not data.get("assigned_employee_id") else None)),
            transport_vehicle_details=data.get("transport_vehicle_details"),
            expected_return_date=_parse_date(data.get("expected_return_date")) if "expected_return_date" in data else None,
            work_notes=data.get("work_notes"),
            estimated_repair_cost=data.get("estimated_repair_cost"),
            estimated_material_cost=data.get("estimated_material_cost"),
            estimated_transport_cost=data.get("estimated_transport_cost"),
            estimated_van_fare_charge=data.get("estimated_van_fare_charge"),
            estimated_customer_charge=data.get("estimated_customer_charge"),
            estimate_locked=_parse_bool(data.get("estimate_locked")) if "estimate_locked" in data else None,
            estimate_variance_reason=data.get("estimate_variance_reason"),
            outbound_transport_cost=data.get("outbound_transport_cost"),
            return_transport_cost=data.get("return_transport_cost"),
            workshop_labour_cost=data.get("workshop_labour_cost"),
            vendor_repair_charge=data.get("vendor_repair_charge"),
            other_expense_cost=data.get("other_expense_cost"),
            is_customer_billable=_parse_bool(data.get("is_customer_billable")) if "is_customer_billable" in data else None,
            customer_repair_charge=data.get("customer_repair_charge"),
            customer_van_fare=data.get("customer_van_fare"),
            customer_tax_rate_percent=data.get("customer_tax_rate_percent"),
            material_lines=data.get("material_lines") if isinstance(data.get("material_lines"), list) else None,
            labor_lines=data.get("labor_lines") if isinstance(data.get("labor_lines"), list) else None,
            deduct_material_stock=_parse_bool(data.get("deduct_material_stock"), False),
        )
    except (ValueError, TypeError, InvalidOperation, Exception) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_maintenance_order(_base_order_queryset().get(pk=order.id), include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_pay_labor_line_view(request, order_id: int, labor_line_id: int):
    """Option C direct per-job payout (Cash / UPI / Bank) with optional StaffAdvance recovery."""
    data = request.data
    try:
        pay_maintenance_labor_line(
            order_id=order_id,
            labor_line_id=labor_line_id,
            finance_account_id=int(data["finance_account_id"]) if data.get("finance_account_id") else None,
            payment_mode=data.get("payment_mode") or "",
            payment_date=_parse_date(data.get("payment_date")),
            reference_no=data.get("reference_no") or "",
            advance_adjust_amount=data.get("advance_adjust_amount"),
            work_completed_date=_parse_date(data.get("work_completed_date")),
            actor=request.user,
        )
    except (ValueError, TypeError, InvalidOperation, Exception) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_maintenance_order(_base_order_queryset().get(pk=order_id), include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_complete_view(request, order_id: int):
    data = request.data
    try:
        order = complete_maintenance_order(
            order_id=order_id,
            actor=request.user,
            outcome=data.get("outcome") or "RETURNED",
            return_location_id=int(data["return_location_id"]) if data.get("return_location_id") else None,
            return_transport_cost=data.get("return_transport_cost"),
            work_notes=data.get("work_notes") or "",
            deduct_material_stock=_parse_bool(data.get("deduct_material_stock"), False),
        )
    except (ValueError, TypeError, InvalidOperation, Exception) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_maintenance_order(_base_order_queryset().get(pk=order.id), include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_cancel_view(request, order_id: int):
    try:
        order = cancel_maintenance_order(
            order_id=order_id,
            actor=request.user,
            reason=request.data.get("reason") or "",
        )
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_maintenance_order(_base_order_queryset().get(pk=order.id), include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_settle_ledger_view(request, order_id: int):
    data = request.data
    try:
        order = settle_and_post_maintenance_ledger(
            order_id=order_id,
            actor=request.user,
            customer_paid_now=data.get("customer_paid_now") or MONEY_ZERO,
            customer_finance_account_id=int(data["customer_finance_account_id"]) if data.get("customer_finance_account_id") else None,
            customer_payment_method=data.get("customer_payment_method") or "",
            vendor_paid_now=data.get("vendor_paid_now") or MONEY_ZERO,
            cost_finance_account_id=int(data["cost_finance_account_id"]) if data.get("cost_finance_account_id") else None,
            post_to_ledger=_parse_bool(data.get("post_to_ledger"), True),
            deduct_material_stock=_parse_bool(data.get("deduct_material_stock"), False),
            entry_date=_parse_date(data.get("entry_date")),
        )
    except (ValueError, TypeError, InvalidOperation, Exception) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_maintenance_order(_base_order_queryset().get(pk=order.id), include_details=True))


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_order_document_pdf_view(request, order_id: int):
    order = get_object_or_404(_base_order_queryset(), pk=order_id)
    doc_type = (request.query_params.get("doc_type") or "CHALLAN").strip().upper()
    try:
        pdf_bytes, doc_no = render_maintenance_document_pdf(order, doc_type=doc_type)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    response = HttpResponse(pdf_bytes, content_type="application/pdf")
    response["Content-Disposition"] = f'inline; filename="{doc_type.lower()}-{doc_no}.pdf"'
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_maintenance_vendor_stock_report_view(request):
    """Real-time Stock + Rental Assets + Transport/Maintenance Cost report across Own Workshop & Vendor Warehouses."""
    vendor_id = int(request.query_params["vendor_id"]) if request.query_params.get("vendor_id") else None
    location_id = int(request.query_params["location_id"]) if request.query_params.get("location_id") else None
    branch_id = resolve_request_branch_id(request)
    report = build_vendor_and_maintenance_stock_report(
        vendor_id=vendor_id,
        location_id=location_id,
        branch_id=branch_id,
    )
    return Response(report)
