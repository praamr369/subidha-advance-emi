"""API views for Global Service & Warranty Management (Customer + Admin)."""
from __future__ import annotations

import json
import mimetypes
import os
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from django.db.models import Q, Sum
from django.http import FileResponse, HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.exceptions import NotFound
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from accounting.models import EmployeeProfile, FinanceAccount, Vendor
from accounts.models import StaffIdentity
from api.v1.permissions import IsAdmin, IsStaff
from billing.models import BillingInvoice, DirectSale
from branch_control.services.branch_service import resolve_request_branch_id
from contracts.models import Subscription
from core.upload_security import UploadValidationError
from customers.models import Customer
from inventory.models import (
    InventoryItem,
    ServiceCatalogItem,
    ServiceCatalogItemStatus,
    ServiceFulfillmentMode,
    StockLocation,
)
from inventory.services.service_catalog_list_service import serialize_service_catalog_item
from products_core.models import Product
from service_desk.models import (
    EstimateVarianceStatus,
    MONEY_ZERO,
    ServiceRequestFulfillmentMode,
    ServiceTechnician,
    ServiceTechnicianEngagementType,
    ServiceTechnicianRole,
    ServiceWarrantyCategory,
    ServiceWarrantyMode,
    ServiceWarrantyRequest,
    ServiceWarrantyRequestStatus,
    WarrantyBillVerificationStatus,
)
from service_desk.services.service_document_pdf_service import render_service_document_pdf
from service_desk.services.service_warranty_service import (
    WORKER_UNSET,
    apply_catalog_service_defaults,
    assign_technician_to_request,
    create_or_update_service_worker,
    create_service_warranty_request,
    filter_worker_employees,
    settle_and_post_service_ledger,
    sync_worker_employees_to_service_workers,
    transition_service_warranty_status,
    update_service_estimate_and_variance,
    update_services_and_materials,
    upload_warranty_bill_to_request,
    verify_warranty_bill,
)


def _parse_json_field(value: Any, default: Any):
    if value is None or value == "":
        return default
    if isinstance(value, (list, dict)):
        return value
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid JSON payload: {exc}") from exc
    return default


def _parse_optional_date(raw: Any) -> date | None:
    if raw in (None, ""):
        return None
    if isinstance(raw, date):
        return raw
    try:
        return date.fromisoformat(str(raw).strip())
    except ValueError as exc:
        raise ValueError(f"Invalid date '{raw}'. Expected YYYY-MM-DD.") from exc


def _money_str(value: Any) -> str:
    return f"{Decimal(str(value if value not in (None, '') else MONEY_ZERO)).quantize(Decimal('0.01'))}"


def _parse_bool(raw: Any, default: bool = False) -> bool:
    if isinstance(raw, bool):
        return raw
    if raw in (None, ""):
        return default
    return str(raw).strip().lower() in {"1", "true", "yes", "on"}


def _serialize_technician(tech: ServiceTechnician) -> dict[str, Any]:
    emp = tech.employee if tech.employee_id else None
    identity = getattr(emp, "staff_identity", None) if emp is not None else None
    staff_user = tech.staff_user if tech.staff_user_id else (identity.user if identity and identity.user_id else None)
    return {
        "id": tech.id,
        "name": tech.name,
        "phone": tech.phone,
        "alternate_phone": tech.alternate_phone,
        "role": tech.role,
        "role_label": tech.get_role_display(),
        "engagement_type": tech.engagement_type,
        "engagement_type_label": tech.get_engagement_type_display(),
        "employee_id": tech.employee_id,
        "employee_code": emp.employee_code if emp else None,
        "employment_type": emp.employment_type if emp else None,
        "employment_type_label": emp.get_employment_type_display() if emp else None,
        "staff_user_id": staff_user.id if staff_user else None,
        "staff_username": staff_user.username if staff_user else None,
        "has_staff_login": bool(staff_user is not None and (identity.login_enabled if identity else staff_user.is_active)),
        "vendor_id": tech.vendor_id,
        "vendor_name": tech.vendor.name if tech.vendor_id else None,
        "employment_status": emp.employment_status if emp else None,
        "default_labour_rate": str(tech.default_labour_rate),
        "hourly_rate": str(tech.hourly_rate),
        "daily_rate": str(tech.daily_rate),
        "monthly_salary": str(tech.monthly_salary),
        "project_rate": str(tech.project_rate),
        "is_worker_staff": tech.is_worker_staff,
        "address": tech.address,
        "notes": tech.notes,
        "is_active": tech.is_active,
        "created_at": tech.created_at.isoformat() if tech.created_at else None,
    }


def _serialize_customer_request(req: ServiceWarrantyRequest, *, include_lines: bool = False) -> dict[str, Any]:
    """Customer-safe projection (no internal cost or profit margin fields)."""
    payload: dict[str, Any] = {
        "id": req.id,
        "request_no": req.request_no,
        "branch_id": req.branch_id,
        "branch_code": req.branch.code if req.branch_id else None,
        "branch_name": req.branch.name if req.branch_id else None,
        "service_mode": req.service_mode,
        "service_mode_label": req.get_service_mode_display(),
        "status": req.status,
        "status_label": req.get_status_display(),
        "service_category": req.service_category,
        "service_category_label": req.get_service_category_display(),
        "product_id": req.product_id,
        "product_name": req.product_name_snapshot or (req.product.name if req.product_id else ""),
        "subscription_id": req.subscription_id,
        "subscription_number": req.subscription.subscription_number if req.subscription_id else None,
        "direct_sale_id": req.direct_sale_id,
        "direct_sale_no": req.direct_sale.sale_no if req.direct_sale_id else None,
        "billing_invoice_id": req.billing_invoice_id,
        "billing_invoice_no": req.billing_invoice.document_no if req.billing_invoice_id else None,
        "serial_number": req.serial_number,
        "invoice_number_input": req.invoice_number_input,
        "purchase_date": req.purchase_date.isoformat() if req.purchase_date else None,
        "issue_title": req.issue_title,
        "issue_description": req.issue_description,
        "preferred_date": req.preferred_date.isoformat() if req.preferred_date else None,
        "scheduled_date": req.scheduled_date.isoformat() if req.scheduled_date else None,
        "completed_at": req.completed_at.isoformat() if req.completed_at else None,
        "resolution_notes": req.resolution_notes,
        "has_warranty_bill": bool(req.warranty_bill_file),
        "warranty_bill_name": req.warranty_bill_original_name,
        "warranty_bill_uploaded_at": req.warranty_bill_uploaded_at.isoformat() if req.warranty_bill_uploaded_at else None,
        "warranty_verification_status": req.warranty_verification_status,
        "warranty_verification_status_label": req.get_warranty_verification_status_display(),
        "warranty_verification_notes": req.warranty_verification_notes,
        "is_free_warranty_service": req.is_free_warranty_service,
        "fulfillment_mode": req.fulfillment_mode,
        "assigned_person_name": req.assigned_person_name,
        "assigned_person_phone": req.assigned_person_phone,
        "assigned_person_role": req.assigned_person_role,
        "tax_total": str(req.tax_total),
        "total_service_charge": str(req.total_service_charge),
        "proforma_no": req.proforma_no,
        "service_invoice_no": req.service_invoice_no,
        "customer_payment_status": req.customer_payment_status,
        "customer_paid_amount": str(req.customer_paid_amount),
        "created_at": req.created_at.isoformat() if req.created_at else None,
        "updated_at": req.updated_at.isoformat() if req.updated_at else None,
    }
    if include_lines:
        payload["service_lines"] = [
            {
                "id": line.id,
                "service_name": line.service_name,
                "service_type": line.service_type,
                "quantity": str(line.quantity),
                "unit_charge": str(line.unit_charge),
                "line_total_charge": str(line.line_total_charge),
                "tax_rate_percent": str(line.tax_rate_percent),
                "tax_amount": str(line.tax_amount),
            }
            for line in req.service_lines.all()
        ]
        payload["events"] = [
            {
                "id": ev.id,
                "event_type": ev.event_type,
                "note": ev.note,
                "created_at": ev.created_at.isoformat() if ev.created_at else None,
            }
            for ev in req.events.all()
        ]
    return payload


def _serialize_admin_request(req: ServiceWarrantyRequest, *, include_details: bool = False) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "id": req.id,
        "request_no": req.request_no,
        "branch_id": req.branch_id,
        "branch_code": req.branch.code if req.branch_id else None,
        "branch_name": req.branch.name if req.branch_id else None,
        "service_mode": req.service_mode,
        "service_mode_label": req.get_service_mode_display(),
        "status": req.status,
        "status_label": req.get_status_display(),
        "service_category": req.service_category,
        "service_category_label": req.get_service_category_display(),
        "customer_id": req.customer_id,
        "is_registered_customer": req.is_registered_customer,
        "customer_name": req.customer_name,
        "customer_phone": req.customer_phone,
        "customer_address": req.customer_address,
        "created_by_role": req.created_by_role,
        "product_id": req.product_id,
        "product_name": req.product_name_snapshot or (req.product.name if req.product_id else ""),
        "subscription_id": req.subscription_id,
        "subscription_number": req.subscription.subscription_number if req.subscription_id else None,
        "direct_sale_id": req.direct_sale_id,
        "direct_sale_no": req.direct_sale.sale_no if req.direct_sale_id else None,
        "billing_invoice_id": req.billing_invoice_id,
        "billing_invoice_no": req.billing_invoice.document_no if req.billing_invoice_id else None,
        "serial_number": req.serial_number,
        "invoice_number_input": req.invoice_number_input,
        "purchase_date": req.purchase_date.isoformat() if req.purchase_date else None,
        "issue_title": req.issue_title,
        "issue_description": req.issue_description,
        "preferred_date": req.preferred_date.isoformat() if req.preferred_date else None,
        "scheduled_date": req.scheduled_date.isoformat() if req.scheduled_date else None,
        "completed_at": req.completed_at.isoformat() if req.completed_at else None,
        "resolution_notes": req.resolution_notes,
        "has_warranty_bill": bool(req.warranty_bill_file),
        "warranty_bill_name": req.warranty_bill_original_name,
        "warranty_bill_uploaded_at": req.warranty_bill_uploaded_at.isoformat() if req.warranty_bill_uploaded_at else None,
        "warranty_verification_status": req.warranty_verification_status,
        "warranty_verification_status_label": req.get_warranty_verification_status_display(),
        "warranty_verified_at": req.warranty_verified_at.isoformat() if req.warranty_verified_at else None,
        "warranty_verification_notes": req.warranty_verification_notes,
        "fulfillment_mode": req.fulfillment_mode,
        "assigned_employee_id": req.assigned_employee_id,
        "assigned_employee_name": req.assigned_employee.name if req.assigned_employee_id else None,
        "third_party_vendor_id": req.third_party_vendor_id,
        "third_party_vendor_name": req.third_party_vendor.name if req.third_party_vendor_id else None,
        "third_party_provider_name": req.third_party_provider_name,
        "third_party_provider_phone": req.third_party_provider_phone,
        "third_party_provider_details": req.third_party_provider_details,
        "technician_id": req.technician_id,
        "assigned_person_name": req.assigned_person_name,
        "assigned_person_phone": req.assigned_person_phone,
        "assigned_person_role": req.assigned_person_role,
        "assigned_person_labour_details": req.assigned_person_labour_details,
        "assigned_at": req.assigned_at.isoformat() if req.assigned_at else None,
        "is_free_warranty_service": req.is_free_warranty_service,
        "tax_total": str(req.tax_total),
        "total_service_charge": str(req.total_service_charge),
        "technician_labour_cost": str(req.technician_labour_cost),
        "raw_material_cost": str(req.raw_material_cost),
        "other_expense_cost": str(req.other_expense_cost),
        "net_service_profit": str(req.net_service_profit),
        "estimated_customer_charge": str(req.estimated_customer_charge),
        "estimated_labour_cost": str(req.estimated_labour_cost),
        "estimated_material_cost": str(req.estimated_material_cost),
        "estimated_other_cost": str(req.estimated_other_cost),
        "estimated_total_cost": str(req.estimated_total_cost),
        "estimate_locked": req.estimate_locked,
        "estimate_variance_status": req.estimate_variance_status,
        "estimate_variance_status_label": req.get_estimate_variance_status_display(),
        "estimate_variance_amount": str(req.estimate_variance_amount),
        "estimate_variance_reason": req.estimate_variance_reason,
        "estimate_reviewed_at": req.estimate_reviewed_at.isoformat() if req.estimate_reviewed_at else None,
        "proforma_no": req.proforma_no,
        "proforma_generated_at": req.proforma_generated_at.isoformat() if req.proforma_generated_at else None,
        "service_invoice_no": req.service_invoice_no,
        "service_invoice_generated_at": req.service_invoice_generated_at.isoformat() if req.service_invoice_generated_at else None,
        "customer_payment_status": req.customer_payment_status,
        "customer_paid_amount": str(req.customer_paid_amount),
        "customer_payment_method": req.customer_payment_method,
        "customer_finance_account_id": req.customer_finance_account_id,
        "customer_finance_account_name": req.customer_finance_account.name if req.customer_finance_account_id else None,
        "labour_payout_status": req.labour_payout_status,
        "labour_paid_amount": str(req.labour_paid_amount),
        "labour_finance_account_id": req.labour_finance_account_id,
        "labour_finance_account_name": req.labour_finance_account.name if req.labour_finance_account_id else None,
        "ledger_posted": req.ledger_posted,
        "ledger_posted_at": req.ledger_posted_at.isoformat() if req.ledger_posted_at else None,
        "journal_entry_id": req.journal_entry_id,
        "journal_entry_no": req.journal_entry.entry_no if req.journal_entry_id else None,
        "labour_payout_journal_entry_id": req.labour_payout_journal_entry_id,
        "service_case_id": req.service_case_id,
        "service_case_no": req.service_case.case_no if req.service_case_id else None,
        "created_at": req.created_at.isoformat() if req.created_at else None,
        "updated_at": req.updated_at.isoformat() if req.updated_at else None,
    }
    if include_details:
        payload["service_lines"] = [
            {
                "id": line.id,
                "service_catalog_item_id": line.service_catalog_item_id,
                "service_name": line.service_name,
                "service_type": line.service_type,
                "quantity": str(line.quantity),
                "unit_charge": str(line.unit_charge),
                "line_total_charge": str(line.line_total_charge),
                "tax_rate_percent": str(line.tax_rate_percent),
                "tax_amount": str(line.tax_amount),
                "technician_share": str(line.technician_share),
                "notes": line.notes,
            }
            for line in req.service_lines.all()
        ]
        payload["material_lines"] = [
            {
                "id": line.id,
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
                "notes": line.notes,
            }
            for line in req.material_lines.all()
        ]
        payload["events"] = [
            {
                "id": ev.id,
                "event_type": ev.event_type,
                "note": ev.note,
                "actor_name": ev.actor.get_full_name() or ev.actor.username if ev.actor_id else None,
                "payload": ev.payload,
                "created_at": ev.created_at.isoformat() if ev.created_at else None,
            }
            for ev in req.events.all()
        ]
    return payload


def _admin_request_queryset():
    return ServiceWarrantyRequest.objects.select_related(
        "customer",
        "product",
        "subscription",
        "direct_sale",
        "billing_invoice",
        "assigned_employee",
        "third_party_vendor",
        "technician",
        "customer_finance_account",
        "labour_finance_account",
        "journal_entry",
        "labour_payout_journal_entry",
        "service_case",
    ).prefetch_related("service_lines__service_catalog_item", "material_lines", "events", "events__actor")


# ─────────────────────────────────────────────────────────────────────────────
# CUSTOMER PORTAL ENDPOINTS
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def customer_service_catalog_view(request):
    """Active services (Polish, Carpenter, Repair, Installation, Add-ons) for customers."""
    items = ServiceCatalogItem.objects.filter(status=ServiceCatalogItemStatus.ACTIVE).order_by("service_type", "name")
    return Response(
        {
            "count": items.count(),
            "results": [
                {
                    "id": item.id,
                    "code": item.code,
                    "name": item.name,
                    "description": item.description,
                    "category": item.category,
                    "service_type": item.service_type,
                    "standard_price": str(item.standard_price),
                    "tax_rate_percent": str(item.tax_rate_percent),
                }
                for item in items
            ],
        }
    )


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def customer_service_requests_view(request):
    """List or create Service & Warranty requests for the authenticated customer."""
    customer = getattr(request.user, "customer_profile", None)
    if customer is None:
        raise NotFound("No customer profile is associated with this account.")

    if request.method == "GET":
        qs = (
            ServiceWarrantyRequest.objects.filter(customer=customer)
            .select_related("product", "subscription", "direct_sale", "billing_invoice")
            .prefetch_related("service_lines", "events")
            .order_by("-created_at", "-id")
        )
        return Response(
            {
                "count": qs.count(),
                "results": [_serialize_customer_request(r, include_lines=True) for r in qs[:100]],
            }
        )

    data = request.data
    service_mode = (data.get("service_mode") or ServiceWarrantyMode.ADDON_AFTER_WARRANTY).strip().upper()
    service_category = (data.get("service_category") or ServiceWarrantyCategory.REPAIR).strip().upper()
    issue_title = (data.get("issue_title") or "").strip()
    issue_description = (data.get("issue_description") or "").strip()

    if not issue_title:
        return Response({"detail": "issue_title is required."}, status=status.HTTP_400_BAD_REQUEST)

    subscription = None
    sub_id = data.get("subscription_id")
    if sub_id not in (None, ""):
        subscription = get_object_or_404(Subscription, pk=sub_id, customer=customer)

    direct_sale = None
    sale_id = data.get("direct_sale_id")
    if sale_id not in (None, ""):
        direct_sale = get_object_or_404(DirectSale, pk=sale_id, customer=customer)

    product = None
    prod_id = data.get("product_id")
    if prod_id not in (None, ""):
        try:
            pid = int(prod_id)
        except (TypeError, ValueError):
            return Response({"detail": "Invalid product_id."}, status=status.HTTP_400_BAD_REQUEST)
        if subscription is not None:
            valid_sub_product = (
                subscription.product_id == pid
                or subscription.contract_items.exclude(status="CLOSED").filter(product_id=pid).exists()
            )
            if not valid_sub_product:
                return Response(
                    {"detail": "Selected product does not belong to this contract/subscription."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        elif direct_sale is not None:
            if not direct_sale.lines.filter(product_id=pid).exists():
                return Response(
                    {"detail": "Selected product does not belong to this direct sale."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        product = Product.objects.filter(pk=pid).first()
    elif subscription is not None and subscription.product_id:
        product = subscription.product

    bill_file = request.FILES.get("warranty_bill_file")

    service_lines = []
    catalog_id = data.get("service_catalog_item_id")
    if catalog_id not in (None, ""):
        service_lines.append({"service_catalog_item_id": int(catalog_id), "quantity": "1.000"})

    resolved_invoice = (data.get("invoice_number_input") or "").strip()
    if not resolved_invoice and direct_sale is not None:
        resolved_invoice = direct_sale.sale_no or ""

    try:
        preferred_date = _parse_optional_date(data.get("preferred_date"))
        purchase_date = _parse_optional_date(data.get("purchase_date"))
        if purchase_date is None and direct_sale is not None and direct_sale.sale_date:
            purchase_date = direct_sale.sale_date
        req = create_service_warranty_request(
            service_mode=service_mode,
            issue_title=issue_title,
            issue_description=issue_description,
            service_category=service_category,
            customer=customer,
            customer_address=(data.get("customer_address") or getattr(customer, "address", "") or ""),
            created_by_role="CUSTOMER",
            created_by=request.user,
            product=product,
            product_name_snapshot=(
                data.get("product_name")
                or data.get("product_name_snapshot")
                or (product.name if product is not None else "")
            ),
            subscription=subscription,
            direct_sale=direct_sale,
            serial_number=(data.get("serial_number") or ""),
            invoice_number_input=resolved_invoice,
            purchase_date=purchase_date,
            preferred_date=preferred_date,
            warranty_bill_file=bill_file,
            service_lines=service_lines or None,
        )
    except (ValueError, UploadValidationError) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    return Response(_serialize_customer_request(req, include_lines=True), status=status.HTTP_201_CREATED)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def customer_service_request_detail_view(request, request_id: int):
    customer = getattr(request.user, "customer_profile", None)
    if customer is None:
        raise NotFound("No customer profile is associated with this account.")
    req = get_object_or_404(
        ServiceWarrantyRequest.objects.select_related("product", "subscription", "direct_sale", "billing_invoice").prefetch_related("service_lines", "events"),
        pk=request_id,
        customer=customer,
    )
    return Response(_serialize_customer_request(req, include_lines=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@parser_classes([MultiPartParser, FormParser])
def customer_service_request_upload_bill_view(request, request_id: int):
    customer = getattr(request.user, "customer_profile", None)
    if customer is None:
        raise NotFound("No customer profile is associated with this account.")
    req = get_object_or_404(ServiceWarrantyRequest, pk=request_id, customer=customer)
    bill_file = request.FILES.get("warranty_bill_file")
    try:
        updated = upload_warranty_bill_to_request(
            request_id=req.id,
            warranty_bill_file=bill_file,
            actor=request.user,
        )
    except (ValueError, UploadValidationError) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_customer_request(updated, include_lines=True))


def _bill_file_response(req: ServiceWarrantyRequest):
    if not req.warranty_bill_file:
        return Response({"detail": "No warranty bill attached."}, status=status.HTTP_404_NOT_FOUND)
    try:
        fh = req.warranty_bill_file.open("rb")
    except (FileNotFoundError, OSError):
        return Response({"detail": "Warranty bill file is missing on storage."}, status=status.HTTP_404_NOT_FOUND)
    filename = req.warranty_bill_original_name or os.path.basename(req.warranty_bill_file.name or "warranty-bill")
    content_type, _ = mimetypes.guess_type(req.warranty_bill_file.name or filename)
    resp = FileResponse(fh, as_attachment=False, filename=filename)
    if content_type:
        resp["Content-Type"] = content_type
    return resp


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def customer_service_request_bill_download_view(request, request_id: int):
    customer = getattr(request.user, "customer_profile", None)
    if customer is None:
        raise NotFound("No customer profile is associated with this account.")
    req = get_object_or_404(ServiceWarrantyRequest, pk=request_id, customer=customer)
    return _bill_file_response(req)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def customer_service_request_document_pdf_view(request, request_id: int):
    customer = getattr(request.user, "customer_profile", None)
    if customer is None:
        raise NotFound("No customer profile is associated with this account.")
    req = get_object_or_404(
        ServiceWarrantyRequest.objects.select_related("product", "third_party_vendor").prefetch_related(
            "service_lines__service_catalog_item", "material_lines"
        ),
        pk=request_id,
        customer=customer,
    )
    doc_type = (request.query_params.get("doc_type") or "PROFORMA").strip().upper()
    if doc_type not in {"PROFORMA", "INVOICE"}:
        return Response({"detail": "Customers can only download PROFORMA or INVOICE documents."}, status=status.HTTP_400_BAD_REQUEST)
    pdf_bytes, doc_no = render_service_document_pdf(req, doc_type=doc_type)
    resp = HttpResponse(pdf_bytes, content_type="application/pdf")
    resp["Content-Disposition"] = f'inline; filename="{doc_no}.pdf"'
    return resp


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_technicians_view(request):
    """List or create service workers, technicians, carpenters, polishers, freelance labour, and 3rd-party providers."""
    if request.method == "GET":
        qs = ServiceTechnician.objects.select_related(
            "employee__staff_identity__user",
            "staff_user",
            "vendor",
        ).all()
        role = (request.query_params.get("role") or "").strip().upper()
        engagement_type = (request.query_params.get("engagement_type") or "").strip().upper()
        active = request.query_params.get("active_only")
        worker_only = request.query_params.get("worker_only")
        has_staff_login = request.query_params.get("has_staff_login")
        q = (request.query_params.get("q") or "").strip()
        if role:
            qs = qs.filter(role=role)
        if engagement_type:
            qs = qs.filter(engagement_type=engagement_type)
        if active is not None and active.lower() in {"true", "false"}:
            qs = qs.filter(is_active=(active.lower() == "true"))
        if worker_only is not None and worker_only.lower() in {"true", "false"}:
            qs = qs.filter(is_worker_staff=(worker_only.lower() == "true"))
        if has_staff_login is not None and has_staff_login.lower() in {"true", "false"}:
            if has_staff_login.lower() == "true":
                qs = qs.filter(Q(staff_user__isnull=False) | Q(employee__staff_identity__isnull=False))
            else:
                qs = qs.filter(staff_user__isnull=True, employee__staff_identity__isnull=True)
        if q:
            qs = qs.filter(
                Q(name__icontains=q)
                | Q(phone__icontains=q)
                | Q(notes__icontains=q)
                | Q(employee__employee_code__icontains=q)
                | Q(staff_user__username__icontains=q)
            )
        return Response(
            {
                "count": qs.count(),
                "results": [_serialize_technician(t) for t in qs[:200]],
            }
        )

    data = request.data
    emp_arg = (
        int(data["employee_id"])
        if data.get("employee_id")
        else (None if "employee_id" in data else WORKER_UNSET)
    )
    vend_arg = (
        int(data["vendor_id"])
        if data.get("vendor_id")
        else (None if "vendor_id" in data else WORKER_UNSET)
    )
    try:
        tech, temp_password = create_or_update_service_worker(
            name=(data.get("name") or "").strip(),
            phone=(data.get("phone") or "").strip(),
            alternate_phone=(data.get("alternate_phone") or "").strip(),
            role=(data.get("role") or ServiceTechnicianRole.TECHNICIAN).strip().upper(),
            engagement_type=(data.get("engagement_type") or ServiceTechnicianEngagementType.MONTHLY_LABOUR).strip().upper(),
            employee_id=emp_arg,
            vendor_id=vend_arg,
            default_labour_rate=data.get("default_labour_rate"),
            hourly_rate=data.get("hourly_rate"),
            daily_rate=data.get("daily_rate"),
            monthly_salary=data.get("monthly_salary"),
            project_rate=data.get("project_rate"),
            is_worker_staff=_parse_bool(data.get("is_worker_staff"), True),
            address=(data.get("address") or "").strip(),
            notes=(data.get("notes") or "").strip(),
            is_active=_parse_bool(data.get("is_active"), True),
            create_employee_profile=_parse_bool(data.get("create_employee_profile"), False),
            create_staff_login=_parse_bool(data.get("create_staff_login"), False),
            username=(data.get("username") or "").strip(),
            temporary_password=(data.get("temporary_password") or "").strip(),
            actor=request.user,
        )
    except (ValueError, TypeError, InvalidOperation, EmployeeProfile.DoesNotExist, Vendor.DoesNotExist) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    payload = _serialize_technician(
        ServiceTechnician.objects.select_related("employee__staff_identity__user", "staff_user", "vendor").get(pk=tech.id)
    )
    if temp_password:
        payload["temporary_password"] = temp_password
    return Response(payload, status=status.HTTP_201_CREATED)


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_technician_detail_view(request, tech_id: int):
    tech = get_object_or_404(
        ServiceTechnician.objects.select_related("employee__staff_identity__user", "staff_user", "vendor"),
        pk=tech_id,
    )
    if request.method == "GET":
        return Response(_serialize_technician(tech))

    data = request.data
    emp_arg = (int(data["employee_id"]) if data.get("employee_id") else None) if "employee_id" in data else WORKER_UNSET
    vend_arg = (int(data["vendor_id"]) if data.get("vendor_id") else None) if "vendor_id" in data else WORKER_UNSET
    try:
        updated, temp_password = create_or_update_service_worker(
            technician_id=tech.id,
            name=(data.get("name") if "name" in data else tech.name),
            phone=(data.get("phone") if "phone" in data else tech.phone),
            alternate_phone=(data.get("alternate_phone") if "alternate_phone" in data else None),
            role=(data.get("role") if "role" in data else tech.role),
            engagement_type=(data.get("engagement_type") if "engagement_type" in data else tech.engagement_type),
            employee_id=emp_arg,
            vendor_id=vend_arg,
            default_labour_rate=data.get("default_labour_rate") if "default_labour_rate" in data else tech.default_labour_rate,
            hourly_rate=data.get("hourly_rate") if "hourly_rate" in data else tech.hourly_rate,
            daily_rate=data.get("daily_rate") if "daily_rate" in data else tech.daily_rate,
            monthly_salary=data.get("monthly_salary") if "monthly_salary" in data else tech.monthly_salary,
            project_rate=data.get("project_rate") if "project_rate" in data else tech.project_rate,
            is_worker_staff=_parse_bool(data.get("is_worker_staff"), tech.is_worker_staff) if "is_worker_staff" in data else tech.is_worker_staff,
            address=(data.get("address") if "address" in data else tech.address),
            notes=(data.get("notes") if "notes" in data else tech.notes),
            is_active=_parse_bool(data.get("is_active"), tech.is_active) if "is_active" in data else tech.is_active,
            create_employee_profile=_parse_bool(data.get("create_employee_profile"), False),
            create_staff_login=_parse_bool(data.get("create_staff_login"), False),
            username=(data.get("username") or "").strip(),
            temporary_password=(data.get("temporary_password") or "").strip(),
            actor=request.user,
        )
    except (ValueError, TypeError, InvalidOperation, EmployeeProfile.DoesNotExist, Vendor.DoesNotExist) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    payload = _serialize_technician(
        ServiceTechnician.objects.select_related("employee__staff_identity__user", "staff_user", "vendor").get(pk=updated.id)
    )
    if temp_password:
        payload["temporary_password"] = temp_password
    return Response(payload)


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_technicians_sync_workers_view(request):
    """Sync active worker EmployeeProfiles and their StaffIdentity login accounts into ServiceTechnician."""
    summary = sync_worker_employees_to_service_workers()
    qs = ServiceTechnician.objects.select_related("employee__staff_identity__user", "staff_user", "vendor").filter(is_active=True)
    return Response(
        {
            **summary,
            "count": qs.count(),
            "results": [_serialize_technician(t) for t in qs[:200]],
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_options_view(request):
    """Dropdown & selector options for the Admin Service & Warranty Workbench."""
    catalog = (
        ServiceCatalogItem.objects.select_related("third_party_vendor")
        .prefetch_related(
            "default_materials__inventory_item__product",
            "staff_assignments__employee",
            "staff_assignments__technician",
        )
        .filter(status=ServiceCatalogItemStatus.ACTIVE)
        .order_by("service_type", "name")
    )
    inventory_items = (
        InventoryItem.objects.select_related("product", "default_stock_location")
        .filter(is_active=True)
        .order_by("stock_item_type", "product__name", "id")[:400]
    )
    locations = StockLocation.objects.filter(is_active=True).order_by("name")
    finance_accounts = FinanceAccount.objects.filter(is_active=True).order_by("name")
    technicians = (
        ServiceTechnician.objects.select_related("employee__staff_identity__user", "staff_user", "vendor")
        .filter(is_active=True)
        .order_by("role", "name")
    )
    employees = filter_worker_employees(
        EmployeeProfile.objects.select_related("staff_identity__user")
        .filter(is_active=True)
        .order_by("name", "id")[:300]
    )
    vendors = Vendor.objects.filter(is_active=True).order_by("name", "id")[:300]
    products = Product.objects.filter(is_active=True).order_by("name")[:300]

    def _serialize_worker_employee(e: EmployeeProfile) -> dict[str, Any]:
        identity = getattr(e, "staff_identity", None)
        staff_user = identity.user if identity and identity.user_id else None
        return {
            "id": e.id,
            "employee_code": e.employee_code,
            "name": e.name,
            "phone": e.phone,
            "designation": e.designation,
            "department": e.department,
            "employment_type": e.employment_type,
            "employment_type_label": e.get_employment_type_display(),
            "has_staff_login": bool(staff_user is not None and identity.login_enabled),
            "staff_username": staff_user.username if staff_user else None,
            "base_salary": str(e.base_salary or MONEY_ZERO),
            "daily_wage_rate": str(e.daily_wage_rate or MONEY_ZERO),
            "hourly_wage_rate": str(e.hourly_wage_rate or MONEY_ZERO),
            "piece_rate_amount": str(e.piece_rate_amount or MONEY_ZERO),
        }

    return Response(
        {
            "service_catalog": [
                serialize_service_catalog_item(s, pim_id_by_code={}, product_id_by_code={})
                for s in catalog
            ],
            "raw_materials": [
                {
                    "id": item.id,
                    "sku": item.sku,
                    "name": item.product.name if item.product_id else (item.sku or f"Item #{item.id}"),
                    "stock_item_type": item.stock_item_type,
                    "unit_of_measure": item.unit_of_measure,
                    "unit_cost": str(item.standard_unit_cost or item.purchase_unit_cost or MONEY_ZERO),
                    "current_stock": str(item.current_stock_quantity()),
                    "default_stock_location_id": item.default_stock_location_id,
                }
                for item in inventory_items
            ],
            "stock_locations": [{"id": l.id, "code": l.code, "name": l.name} for l in locations],
            "finance_accounts": [
                {"id": fa.id, "name": fa.name, "kind": fa.kind}
                for fa in finance_accounts
            ],
            "technicians": [_serialize_technician(t) for t in technicians],
            "employees": [_serialize_worker_employee(e) for e in employees],
            "vendors": [
                {
                    "id": v.id,
                    "vendor_code": v.vendor_code,
                    "name": v.name,
                    "phone": v.phone or v.whatsapp or "",
                    "contact_person": v.contact_person,
                    "address": v.address,
                }
                for v in vendors
            ],
            "products": [{"id": p.id, "name": p.name, "product_code": p.product_code} for p in products],
            "roles": [{"value": k, "label": v} for k, v in ServiceTechnicianRole.choices],
            "engagement_types": [{"value": k, "label": v} for k, v in ServiceTechnicianEngagementType.choices],
            "categories": [{"value": k, "label": v} for k, v in ServiceWarrantyCategory.choices],
            "modes": [{"value": k, "label": v} for k, v in ServiceWarrantyMode.choices],
            "fulfillment_modes": [{"value": k, "label": v} for k, v in ServiceRequestFulfillmentMode.choices],
            "variance_statuses": [{"value": k, "label": v} for k, v in EstimateVarianceStatus.choices],
        }
    )


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated, IsAdmin])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def admin_service_warranty_requests_view(request):
    """Global list (with profit KPIs) or admin registration (registered or unregistered customer)."""
    if request.method == "GET":
        qs = _admin_request_queryset()
        q = (request.query_params.get("q") or "").strip()
        status_filter = (request.query_params.get("status") or "").strip().upper()
        mode_filter = (request.query_params.get("service_mode") or "").strip().upper()
        verification_filter = (request.query_params.get("warranty_verification_status") or "").strip().upper()
        ledger_filter = request.query_params.get("ledger_posted")
        branch_id = resolve_request_branch_id(request)

        if status_filter and status_filter != "ALL":
            statuses = [s.strip() for s in status_filter.split(",") if s.strip()]
            qs = qs.filter(status__in=statuses)
        if mode_filter and mode_filter != "ALL":
            qs = qs.filter(service_mode=mode_filter)
        if verification_filter and verification_filter != "ALL":
            qs = qs.filter(warranty_verification_status=verification_filter)
        if ledger_filter is not None and ledger_filter.lower() in {"true", "false"}:
            qs = qs.filter(ledger_posted=(ledger_filter.lower() == "true"))
        if branch_id:
            qs = qs.filter(
                Q(branch_id=branch_id)
                | Q(subscription__branch_id=branch_id)
                | Q(direct_sale__branch_id=branch_id)
                | Q(billing_invoice__branch_id=branch_id)
            ).distinct()
        if q:
            qs = qs.filter(
                Q(request_no__icontains=q)
                | Q(customer_name__icontains=q)
                | Q(customer_phone__icontains=q)
                | Q(product_name_snapshot__icontains=q)
                | Q(issue_title__icontains=q)
                | Q(assigned_person_name__icontains=q)
                | Q(assigned_person_phone__icontains=q)
                | Q(invoice_number_input__icontains=q)
            )

        agg = qs.aggregate(
            total_charge=Sum("total_service_charge"),
            total_labour=Sum("technician_labour_cost"),
            total_material=Sum("raw_material_cost"),
            total_profit=Sum("net_service_profit"),
        )
        rows = [_serialize_admin_request(r, include_details=True) for r in qs[:200]]
        return Response(
            {
                "count": qs.count(),
                "summary": {
                    "total_requests": qs.count(),
                    "pending_verification": qs.filter(
                        warranty_verification_status=WarrantyBillVerificationStatus.PENDING
                    ).count(),
                    "active_jobs": qs.exclude(
                        status__in=[
                            ServiceWarrantyRequestStatus.SETTLED_ON_LEDGER,
                            ServiceWarrantyRequestStatus.CANCELLED,
                            ServiceWarrantyRequestStatus.WARRANTY_REJECTED,
                        ]
                    ).count(),
                    "total_service_charge": _money_str(agg["total_charge"]),
                    "total_labour_cost": _money_str(agg["total_labour"]),
                    "total_material_cost": _money_str(agg["total_material"]),
                    "total_net_profit": _money_str(agg["total_profit"]),
                },
                "results": rows,
            }
        )

    # POST: Admin creates request (for registered OR unregistered walk-in customer)
    data = request.data
    service_mode = (data.get("service_mode") or ServiceWarrantyMode.ADDON_AFTER_WARRANTY).strip().upper()
    service_category = (data.get("service_category") or ServiceWarrantyCategory.REPAIR).strip().upper()
    issue_title = (data.get("issue_title") or "").strip()
    if not issue_title:
        return Response({"detail": "issue_title is required."}, status=status.HTTP_400_BAD_REQUEST)

    customer = None
    cust_id = data.get("customer_id")
    if cust_id not in (None, ""):
        customer = get_object_or_404(Customer, pk=cust_id)

    product = None
    if data.get("product_id") not in (None, ""):
        product = get_object_or_404(Product, pk=data.get("product_id"))

    subscription = None
    if data.get("subscription_id") not in (None, ""):
        subscription = get_object_or_404(Subscription, pk=data.get("subscription_id"))

    direct_sale = None
    if data.get("direct_sale_id") not in (None, ""):
        direct_sale = get_object_or_404(DirectSale, pk=data.get("direct_sale_id"))

    billing_invoice = None
    if data.get("billing_invoice_id") not in (None, ""):
        billing_invoice = get_object_or_404(BillingInvoice, pk=data.get("billing_invoice_id"))

    bill_file = request.FILES.get("warranty_bill_file")

    try:
        service_lines = _parse_json_field(data.get("service_lines"), [])
        material_lines = _parse_json_field(data.get("material_lines"), [])
        preferred_date = _parse_optional_date(data.get("preferred_date"))
        purchase_date = _parse_optional_date(data.get("purchase_date"))
        req = create_service_warranty_request(
            service_mode=service_mode,
            issue_title=issue_title,
            issue_description=(data.get("issue_description") or ""),
            service_category=service_category,
            customer=customer,
            customer_name=(data.get("customer_name") or ""),
            customer_phone=(data.get("customer_phone") or ""),
            customer_address=(data.get("customer_address") or ""),
            created_by_role="ADMIN",
            created_by=request.user,
            product=product,
            product_name_snapshot=(data.get("product_name") or data.get("product_name_snapshot") or ""),
            subscription=subscription,
            direct_sale=direct_sale,
            billing_invoice=billing_invoice,
            serial_number=(data.get("serial_number") or ""),
            invoice_number_input=(data.get("invoice_number_input") or ""),
            purchase_date=purchase_date,
            preferred_date=preferred_date,
            warranty_bill_file=bill_file,
            auto_approve_warranty=_parse_bool(data.get("auto_approve_warranty"), False),
            service_lines=service_lines or None,
            material_lines=material_lines or None,
            technician_labour_cost=data.get("technician_labour_cost"),
            other_expense_cost=data.get("other_expense_cost"),
            branch_id=int(data["branch_id"]) if data.get("branch_id") else resolve_request_branch_id(request),
        )
    except (ValueError, UploadValidationError) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    return Response(_serialize_admin_request(req, include_details=True), status=status.HTTP_201_CREATED)


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_request_detail_view(request, request_id: int):
    req = get_object_or_404(_admin_request_queryset(), pk=request_id)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_bill_download_view(request, request_id: int):
    req = get_object_or_404(ServiceWarrantyRequest, pk=request_id)
    return _bill_file_response(req)


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
@parser_classes([MultiPartParser, FormParser])
def admin_service_warranty_upload_bill_view(request, request_id: int):
    bill_file = request.FILES.get("warranty_bill_file")
    try:
        req = upload_warranty_bill_to_request(
            request_id=request_id,
            warranty_bill_file=bill_file,
            actor=request.user,
        )
    except ServiceWarrantyRequest.DoesNotExist:
        return Response({"detail": "Service request not found."}, status=status.HTTP_404_NOT_FOUND)
    except (ValueError, UploadValidationError) as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_verify_view(request, request_id: int):
    try:
        req = verify_warranty_bill(
            request_id=request_id,
            decision=request.data.get("decision") or "",
            notes=request.data.get("notes") or "",
            verified_by=request.user,
        )
    except ServiceWarrantyRequest.DoesNotExist:
        return Response({"detail": "Service request not found."}, status=status.HTTP_404_NOT_FOUND)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_assign_technician_view(request, request_id: int):
    data = request.data
    try:
        scheduled_date = _parse_optional_date(data.get("scheduled_date"))
        tech_id = int(data["technician_id"]) if data.get("technician_id") not in (None, "") else None
        emp_id = int(data["employee_id"]) if data.get("employee_id") not in (None, "") else None
        vendor_id = int(data["third_party_vendor_id"]) if data.get("third_party_vendor_id") not in (None, "") else None
        req = assign_technician_to_request(
            request_id=request_id,
            assigned_by=request.user,
            fulfillment_mode=data.get("fulfillment_mode") or ServiceRequestFulfillmentMode.IN_HOUSE_STAFF,
            employee_id=emp_id,
            technician_id=tech_id,
            third_party_vendor_id=vendor_id,
            third_party_provider_name=data.get("third_party_provider_name") or "",
            third_party_provider_phone=data.get("third_party_provider_phone") or "",
            third_party_provider_details=data.get("third_party_provider_details") or "",
            person_name=data.get("assigned_person_name") or data.get("person_name") or "",
            person_phone=data.get("assigned_person_phone") or data.get("person_phone") or "",
            person_role=data.get("assigned_person_role") or data.get("person_role") or ServiceTechnicianRole.TECHNICIAN,
            engagement_type=data.get("engagement_type") or ServiceTechnicianEngagementType.CONTRACTOR,
            labour_details=data.get("assigned_person_labour_details") or data.get("labour_details") or "",
            technician_labour_cost=data.get("technician_labour_cost"),
            scheduled_date=scheduled_date,
            save_to_directory=_parse_bool(data.get("save_to_directory"), False),
        )
    except ServiceWarrantyRequest.DoesNotExist:
        return Response({"detail": "Service request not found."}, status=status.HTTP_404_NOT_FOUND)
    except (ServiceTechnician.DoesNotExist, EmployeeProfile.DoesNotExist, Vendor.DoesNotExist):
        return Response({"detail": "Selected staff, technician, or vendor not found."}, status=status.HTTP_404_NOT_FOUND)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_apply_catalog_view(request, request_id: int):
    data = request.data
    catalog_id = data.get("service_catalog_item_id")
    if not catalog_id:
        return Response({"detail": "service_catalog_item_id is required."}, status=status.HTTP_400_BAD_REQUEST)
    try:
        req = apply_catalog_service_defaults(
            request_id=request_id,
            service_catalog_item_id=int(catalog_id),
            actor=request.user,
            replace_existing=_parse_bool(data.get("replace_existing"), False),
        )
    except (ServiceWarrantyRequest.DoesNotExist, ServiceCatalogItem.DoesNotExist):
        return Response({"detail": "Service request or catalog service not found."}, status=status.HTTP_404_NOT_FOUND)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_estimate_variance_view(request, request_id: int):
    data = request.data
    try:
        req = update_service_estimate_and_variance(
            request_id=request_id,
            actor=request.user,
            estimated_customer_charge=data.get("estimated_customer_charge"),
            estimated_labour_cost=data.get("estimated_labour_cost"),
            estimated_material_cost=data.get("estimated_material_cost"),
            estimated_other_cost=data.get("estimated_other_cost"),
            estimate_locked=data.get("estimate_locked") if "estimate_locked" in data else None,
            estimate_variance_reason=data.get("estimate_variance_reason") if "estimate_variance_reason" in data else None,
            actual_labour_cost=data.get("actual_labour_cost"),
            actual_other_cost=data.get("actual_other_cost"),
        )
    except ServiceWarrantyRequest.DoesNotExist:
        return Response({"detail": "Service request not found."}, status=status.HTTP_404_NOT_FOUND)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_document_pdf_view(request, request_id: int):
    req = get_object_or_404(_admin_request_queryset(), pk=request_id)
    doc_type = (request.query_params.get("doc_type") or "PROFORMA").strip().upper()
    try:
        pdf_bytes, doc_no = render_service_document_pdf(req, doc_type=doc_type)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    resp = HttpResponse(pdf_bytes, content_type="application/pdf")
    resp["Content-Disposition"] = f'inline; filename="{doc_no}.pdf"'
    return resp


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_services_materials_view(request, request_id: int):
    data = request.data
    try:
        service_lines = data.get("service_lines")
        material_lines = data.get("material_lines")
        req = update_services_and_materials(
            request_id=request_id,
            actor=request.user,
            service_lines=service_lines if isinstance(service_lines, list) else None,
            material_lines=material_lines if isinstance(material_lines, list) else None,
            technician_labour_cost=data.get("technician_labour_cost"),
            other_expense_cost=data.get("other_expense_cost"),
            deduct_material_stock=_parse_bool(data.get("deduct_material_stock"), False),
        )
    except ServiceWarrantyRequest.DoesNotExist:
        return Response({"detail": "Service request not found."}, status=status.HTTP_404_NOT_FOUND)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_settle_ledger_view(request, request_id: int):
    data = request.data
    try:
        entry_date = _parse_optional_date(data.get("entry_date"))
        cust_fa = int(data["customer_finance_account_id"]) if data.get("customer_finance_account_id") not in (None, "") else None
        lab_fa = int(data["labour_finance_account_id"]) if data.get("labour_finance_account_id") not in (None, "") else None
        req = settle_and_post_service_ledger(
            request_id=request_id,
            actor=request.user,
            customer_paid_now=data.get("customer_paid_now"),
            customer_finance_account_id=cust_fa,
            customer_payment_method=data.get("customer_payment_method") or "",
            labour_paid_now=data.get("labour_paid_now"),
            labour_finance_account_id=lab_fa,
            deduct_material_stock=_parse_bool(data.get("deduct_material_stock"), True),
            post_to_ledger=_parse_bool(data.get("post_to_ledger"), True),
            entry_date=entry_date,
        )
    except ServiceWarrantyRequest.DoesNotExist:
        return Response({"detail": "Service request not found."}, status=status.HTTP_404_NOT_FOUND)
    except FinanceAccount.DoesNotExist:
        return Response({"detail": "Selected finance account not found."}, status=status.HTTP_404_NOT_FOUND)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_status_view(request, request_id: int):
    try:
        req = transition_service_warranty_status(
            request_id=request_id,
            next_status=(request.data.get("status") or "").strip().upper(),
            actor=request.user,
            resolution_notes=request.data.get("resolution_notes") or "",
        )
    except ServiceWarrantyRequest.DoesNotExist:
        return Response({"detail": "Service request not found."}, status=status.HTTP_404_NOT_FOUND)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_admin_request(req, include_details=True))


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsAdmin])
def admin_service_warranty_ledger_view(request):
    """Service & Warranty financial ledger showing revenue, labour, materials, and net profit."""
    qs = _admin_request_queryset().order_by("-created_at", "-id")
    mode = (request.query_params.get("service_mode") or "").strip().upper()
    posted_only = request.query_params.get("posted_only")
    if mode and mode != "ALL":
        qs = qs.filter(service_mode=mode)
    if posted_only is not None and posted_only.lower() in {"true", "false"}:
        qs = qs.filter(ledger_posted=(posted_only.lower() == "true"))

    agg = qs.aggregate(
        total_revenue=Sum("total_service_charge"),
        total_collected=Sum("customer_paid_amount"),
        total_labour=Sum("technician_labour_cost"),
        total_labour_paid=Sum("labour_paid_amount"),
        total_materials=Sum("raw_material_cost"),
        total_other=Sum("other_expense_cost"),
        total_profit=Sum("net_service_profit"),
    )
    rows = [
        {
            "id": r.id,
            "request_no": r.request_no,
            "created_at": r.created_at.isoformat() if r.created_at else None,
            "customer_name": r.customer_name,
            "customer_phone": r.customer_phone,
            "is_registered_customer": r.is_registered_customer,
            "service_mode": r.service_mode,
            "is_free_warranty_service": r.is_free_warranty_service,
            "status": r.status,
            "assigned_person_name": r.assigned_person_name,
            "assigned_person_role": r.assigned_person_role,
            "assigned_person_phone": r.assigned_person_phone,
            "total_service_charge": str(r.total_service_charge),
            "customer_paid_amount": str(r.customer_paid_amount),
            "customer_payment_status": r.customer_payment_status,
            "technician_labour_cost": str(r.technician_labour_cost),
            "labour_paid_amount": str(r.labour_paid_amount),
            "labour_payout_status": r.labour_payout_status,
            "raw_material_cost": str(r.raw_material_cost),
            "other_expense_cost": str(r.other_expense_cost),
            "net_service_profit": str(r.net_service_profit),
            "ledger_posted": r.ledger_posted,
            "journal_entry_id": r.journal_entry_id,
            "journal_entry_no": r.journal_entry.entry_no if r.journal_entry_id else None,
        }
        for r in qs[:300]
    ]
    return Response(
        {
            "count": qs.count(),
            "totals": {
                "total_revenue": _money_str(agg["total_revenue"]),
                "total_collected": _money_str(agg["total_collected"]),
                "total_labour": _money_str(agg["total_labour"]),
                "total_labour_paid": _money_str(agg["total_labour_paid"]),
                "total_materials": _money_str(agg["total_materials"]),
                "total_other": _money_str(agg["total_other"]),
                "total_profit": _money_str(agg["total_profit"]),
            },
            "results": rows,
        }
    )


def _staff_assigned_requests_queryset(user):
    identity = StaffIdentity.objects.select_related("employee").filter(user=user).first()
    emp = identity.employee if identity and identity.employee_id else None
    filters = Q(technician__staff_user=user)
    if emp is not None:
        filters = filters | Q(assigned_employee=emp) | Q(technician__employee=emp)
    return (
        ServiceWarrantyRequest.objects.select_related("assigned_employee", "technician", "product")
        .prefetch_related("service_lines", "material_lines__inventory_item__product")
        .filter(filters)
        .distinct()
        .order_by("-scheduled_date", "-created_at", "-id")
    )


def _serialize_staff_job(req: ServiceWarrantyRequest) -> dict[str, Any]:
    """Worker-safe service job projection (omits internal profit/company margin)."""
    return {
        "id": req.id,
        "request_no": req.request_no,
        "branch_id": req.branch_id,
        "branch_code": req.branch.code if req.branch_id else None,
        "branch_name": req.branch.name if req.branch_id else None,
        "service_mode": req.service_mode,
        "service_mode_label": req.get_service_mode_display(),
        "category": req.service_category,
        "category_label": req.get_service_category_display(),
        "status": req.status,
        "status_label": req.get_status_display(),
        "customer_name": req.customer_name,
        "customer_phone": req.customer_phone,
        "customer_address": req.customer_address,
        "product_name": req.product_name_snapshot or (req.product.name if req.product_id else ""),
        "issue_title": req.issue_title,
        "issue_details": req.issue_description,
        "scheduled_date": req.scheduled_date.isoformat() if req.scheduled_date else None,
        "assigned_person_labour_details": req.assigned_person_labour_details,
        "technician_labour_cost": str(req.technician_labour_cost),
        "labour_paid_amount": str(req.labour_paid_amount),
        "labour_payout_status": req.labour_payout_status,
        "labour_payout_status_label": req.get_labour_payout_status_display(),
        "services": [
            {
                "id": line.id,
                "service_name": line.service_name,
                "quantity": str(line.quantity),
                "is_free_under_warranty": req.is_free_warranty_service,
            }
            for line in req.service_lines.all()
        ],
        "materials": [
            {
                "id": line.id,
                "material_name": line.material_name,
                "quantity": str(line.quantity),
                "unit_of_measure": line.unit_of_measure,
            }
            for line in req.material_lines.all()
        ],
        "created_at": req.created_at.isoformat() if req.created_at else None,
    }


@api_view(["GET"])
@permission_classes([IsAuthenticated, IsStaff])
def staff_assigned_service_jobs_view(request):
    """GET /api/v1/staff/service-jobs/ — worker staff portal view of assigned service jobs."""
    identity = StaffIdentity.objects.filter(user=request.user).first()
    if identity is not None and not identity.login_enabled:
        return Response(
            {"detail": "Staff login access is disabled."},
            status=status.HTTP_403_FORBIDDEN,
        )
    qs = _staff_assigned_requests_queryset(request.user)
    status_filter = (request.query_params.get("status") or "").strip().upper()
    if status_filter and status_filter != "ALL":
        qs = qs.filter(status=status_filter)
    jobs = list(qs[:150])
    return Response(
        {
            "count": len(jobs),
            "results": [_serialize_staff_job(r) for r in jobs],
        }
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated, IsStaff])
def staff_service_job_status_view(request, request_id: int):
    """POST /api/v1/staff/service-jobs/<id>/status/ — worker marks own job IN_PROGRESS or COMPLETED."""
    identity = StaffIdentity.objects.filter(user=request.user).first()
    if identity is not None and not identity.login_enabled:
        return Response(
            {"detail": "Staff login access is disabled."},
            status=status.HTTP_403_FORBIDDEN,
        )
    target_status = (request.data.get("status") or "").strip().upper()
    if target_status not in {
        ServiceWarrantyRequestStatus.IN_PROGRESS,
        ServiceWarrantyRequestStatus.COMPLETED,
    }:
        return Response(
            {"detail": "Workers can only mark jobs IN_PROGRESS or COMPLETED."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    req = _staff_assigned_requests_queryset(request.user).filter(pk=request_id).first()
    if req is None:
        return Response({"detail": "Service job not found for this worker."}, status=status.HTTP_404_NOT_FOUND)
    try:
        updated = transition_service_warranty_status(
            request_id=req.id,
            next_status=target_status,
            actor=request.user,
            resolution_notes=(request.data.get("note") or "").strip() or f"Updated by worker {request.user.username}",
        )
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(_serialize_staff_job(updated))
