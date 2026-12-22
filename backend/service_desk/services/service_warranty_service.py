"""Global Service & Warranty business logic.

Handles:
- Registered customer & admin walk-in (unregistered) service/warranty requests
- Warranty bill upload (validated via core.upload_security) & admin free-service approval
- Technician / Engineer / Carpenter / Polish Man assignment with phone & labour cost
- Service catalog / custom service charges & raw material inventory consumption
- Real-time profit calculation (Charge - Labour - Raw Materials - Other = Profit)
- Double-entry accounting ledger posting via accounting.services.journal_posting_service
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.crypto import get_random_string

from accounting.models import (
    AccountingPostingProfile,
    ChartOfAccount,
    ChartOfAccountType,
    EmployeeProfile,
    EmployeeStatus,
    EmploymentType,
    FinanceAccount,
    FinanceAccountCoaMapping,
    JournalEntryType,
    Vendor,
)
from accounts.models import StaffIdentity, UserRole
from accounting.services.journal_posting_service import (
    create_journal_entry,
    post_journal_entry,
)
from billing.models import BillingInvoice, DirectSale
from contracts.models import Subscription
from core.upload_security import IMAGE_PDF_KINDS, validate_upload
from customers.models import Customer
from inventory.models import (
    InventoryItem,
    ServiceCatalogItem,
    StockLocation,
    StockMovementType,
)
from inventory.services.stock_movement_service import post_movement
from products_core.models import Product
from service_desk.models import (
    EstimateVarianceStatus,
    LabourPayoutStatus,
    MONEY_ZERO,
    ServiceDeskCaseStatus,
    ServiceDeskCaseType,
    ServiceDeskWarrantyStatus,
    ServicePaymentStatus,
    ServiceRequestFulfillmentMode,
    ServiceTechnician,
    ServiceTechnicianEngagementType,
    ServiceTechnicianRole,
    ServiceWarrantyCategory,
    ServiceWarrantyMaterialLine,
    ServiceWarrantyMode,
    ServiceWarrantyRequest,
    ServiceWarrantyRequestStatus,
    ServiceWarrantyServiceLine,
    ServiceWarrantyStatusEvent,
    WarrantyBillVerificationStatus,
)
from service_desk.services.case_service import create_service_desk_case, transition_service_desk_case_status
from subscriptions.models import AuditLog


def _money(value: Any) -> Decimal:
    return Decimal(str(value if value not in (None, "") else MONEY_ZERO)).quantize(Decimal("0.01"))


def _qty(value: Any) -> Decimal:
    return Decimal(str(value if value not in (None, "") else "1.000")).quantize(Decimal("0.001"))


_AUDIT_ACTION_BY_EVENT = {
    "TECHNICIAN_ASSIGNED": AuditLog.ActionType.WARRANTY_SERVICE_SCHEDULED,
    "STATUS_COMPLETED": AuditLog.ActionType.WARRANTY_SERVICE_COMPLETED,
    "LEDGER_SETTLED": AuditLog.ActionType.WARRANTY_SERVICE_COMPLETED,
}


def _record_event(
    *,
    service_request: ServiceWarrantyRequest,
    event_type: str,
    actor=None,
    note: str = "",
    payload: dict[str, Any] | None = None,
    audit_action: str | None = None,
):
    ServiceWarrantyStatusEvent.objects.create(
        service_request=service_request,
        event_type=event_type,
        actor=actor,
        note=(note or "").strip(),
        payload=payload or {},
    )
    resolved_action = audit_action or _AUDIT_ACTION_BY_EVENT.get(
        event_type, AuditLog.ActionType.PAYMENT_FLAGGED
    )
    AuditLog.objects.create(
        action_type=resolved_action,
        performed_by=actor,
        model_name="ServiceWarrantyRequest",
        object_id=service_request.pk,
        metadata={
            "request_no": service_request.request_no,
            "event_type": event_type,
            **(payload or {}),
        },
    )


def _resolve_finance_account_chart(finance_account: FinanceAccount) -> ChartOfAccount:
    chart = getattr(finance_account, "chart_account", None)
    if chart is not None and chart.is_active:
        return chart
    mapping = (
        FinanceAccountCoaMapping.objects.select_related("chart_account")
        .filter(finance_account=finance_account, is_active=True, chart_account__is_active=True)
        .order_by("id")
        .first()
    )
    if mapping is not None and mapping.chart_account is not None:
        return mapping.chart_account
    raise ValueError(f"Finance account '{finance_account.name}' has no active linked Chart of Account.")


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
        if not existing.is_active:
            existing.is_active = True
            existing.save(update_fields=["is_active", "updated_at"])
        return existing

    return ChartOfAccount.objects.create(
        code=code,
        name=name,
        account_type=account_type,
        allow_manual_posting=True,
        is_active=True,
    )


def _resolve_service_chart_accounts() -> dict[str, ChartOfAccount]:
    return {
        "service_income": _get_or_create_chart_account(
            profile_key="SERVICE_INCOME",
            code="SVC-4000",
            name="Service & Repair Revenue",
            account_type=ChartOfAccountType.INCOME,
        ),
        "labour_expense": _get_or_create_chart_account(
            profile_key="SERVICE_LABOUR_EXPENSE",
            code="SVC-5100",
            name="Service Technician & Labour Expense",
            account_type=ChartOfAccountType.EXPENSE,
        ),
        "material_expense": _get_or_create_chart_account(
            profile_key="SERVICE_MATERIAL_EXPENSE",
            code="SVC-5200",
            name="Service Raw Material & Warranty Expense",
            account_type=ChartOfAccountType.EXPENSE,
        ),
        "labour_payable": _get_or_create_chart_account(
            profile_key="SERVICE_LABOUR_PAYABLE",
            code="SVC-2100",
            name="Service Technician / Labour Payable",
            account_type=ChartOfAccountType.LIABILITY,
        ),
        "accounts_receivable": _get_or_create_chart_account(
            profile_key="CUSTOMER_RECEIVABLE",
            code="AR-1000",
            name="Accounts Receivable",
            account_type=ChartOfAccountType.ASSET,
        ),
        "inventory_asset": _get_or_create_chart_account(
            profile_key="INVENTORY_ASSET",
            code="INV-1200",
            name="Inventory Asset",
            account_type=ChartOfAccountType.ASSET,
        ),
    }


def _sync_service_lines(
    *,
    service_request: ServiceWarrantyRequest,
    lines: list[dict[str, Any]],
):
    service_request.service_lines.all().delete()
    for row in lines:
        catalog_item = None
        catalog_id = row.get("service_catalog_item_id") or row.get("service_catalog_item")
        if catalog_id:
            catalog_item = ServiceCatalogItem.objects.filter(pk=catalog_id).first()

        name = (row.get("service_name") or (catalog_item.name if catalog_item else "") or "").strip()
        if not name:
            raise ValueError("Each service line requires a service name.")

        service_type = (
            row.get("service_type")
            or (catalog_item.service_type if catalog_item else "")
            or "REPAIR"
        ).strip()
        qty = _qty(row.get("quantity", "1.000"))
        if qty <= Decimal("0.000"):
            raise ValueError("Service line quantity must be greater than zero.")

        if service_request.is_free_warranty_service:
            unit_charge = MONEY_ZERO
            tax_rate = MONEY_ZERO
        else:
            raw_charge = row.get("unit_charge")
            if raw_charge in (None, "") and catalog_item is not None:
                unit_charge = _money(catalog_item.standard_price)
            else:
                unit_charge = _money(raw_charge)
            if unit_charge < MONEY_ZERO:
                raise ValueError("Service unit charge cannot be negative.")
            raw_tax = row.get("tax_rate_percent")
            if raw_tax in (None, ""):
                tax_rate = MONEY_ZERO
            else:
                tax_rate = _money(raw_tax)
            if tax_rate < MONEY_ZERO:
                raise ValueError("Service tax rate cannot be negative.")

        tech_share = _money(row.get("technician_share"))
        if tech_share < MONEY_ZERO:
            raise ValueError("Technician share cannot be negative.")

        ServiceWarrantyServiceLine.objects.create(
            service_request=service_request,
            service_catalog_item=catalog_item,
            service_name=name,
            service_type=service_type,
            quantity=qty,
            unit_charge=unit_charge,
            tax_rate_percent=tax_rate,
            technician_share=tech_share,
            notes=(row.get("notes") or "").strip(),
        )


def _inventory_item_default_cost(item: InventoryItem) -> Decimal:
    for field in ("standard_unit_cost", "purchase_unit_cost"):
        val = getattr(item, field, None)
        if val is not None and Decimal(str(val)) > MONEY_ZERO:
            return _money(val)
    return MONEY_ZERO


def _sync_material_lines(
    *,
    service_request: ServiceWarrantyRequest,
    lines: list[dict[str, Any]],
):
    # Preserve lines already deducted from physical StockLedger so inventory audit
    # history can never be silently dropped.
    existing_deducted = list(service_request.material_lines.filter(stock_deducted=True))
    kept_ids = {int(r["id"]) for r in lines if r.get("id") and any(e.id == int(r["id"]) for e in existing_deducted)}
    for existing in existing_deducted:
        if existing.id not in kept_ids:
            # Keep already-deducted material lines intact.
            continue

    service_request.material_lines.filter(stock_deducted=False).delete()

    for row in lines:
        row_id = row.get("id")
        if row_id and any(e.id == int(row_id) for e in existing_deducted):
            continue

        inv_item = None
        inv_id = row.get("inventory_item_id") or row.get("inventory_item")
        if inv_id:
            inv_item = InventoryItem.objects.select_related("product", "default_stock_location").filter(pk=inv_id).first()

        name = (
            row.get("material_name")
            or (inv_item.product.name if inv_item and inv_item.product_id else (inv_item.sku if inv_item else ""))
            or ""
        ).strip()
        if not name:
            raise ValueError("Each raw material line requires a material name.")

        uom = (row.get("unit_of_measure") or (inv_item.unit_of_measure if inv_item else "PCS") or "PCS").strip()
        qty = _qty(row.get("quantity", "1.000"))
        if qty <= Decimal("0.000"):
            raise ValueError("Material quantity must be greater than zero.")

        raw_unit_cost = row.get("unit_cost")
        if raw_unit_cost in (None, "") and inv_item is not None:
            unit_cost = _inventory_item_default_cost(inv_item)
        else:
            unit_cost = _money(raw_unit_cost)
        if unit_cost < MONEY_ZERO:
            raise ValueError("Material unit cost cannot be negative.")

        is_billable = bool(row.get("is_billable_to_customer", False)) and not service_request.is_free_warranty_service
        cust_charge = _money(row.get("customer_charge_amount")) if is_billable else MONEY_ZERO

        loc = None
        loc_id = row.get("stock_location_id") or row.get("stock_location")
        if loc_id:
            loc = StockLocation.objects.filter(pk=loc_id).first()
        elif inv_item is not None:
            loc = inv_item.default_stock_location

        ServiceWarrantyMaterialLine.objects.create(
            service_request=service_request,
            inventory_item=inv_item,
            material_name=name,
            unit_of_measure=uom,
            quantity=qty,
            unit_cost=unit_cost,
            is_billable_to_customer=is_billable,
            customer_charge_amount=cust_charge,
            stock_location=loc,
            notes=(row.get("notes") or "").strip(),
        )


@transaction.atomic
def create_service_warranty_request(
    *,
    service_mode: str,
    issue_title: str,
    issue_description: str = "",
    service_category: str = ServiceWarrantyCategory.REPAIR,
    customer: Customer | None = None,
    customer_name: str = "",
    customer_phone: str = "",
    customer_address: str = "",
    created_by_role: str = "CUSTOMER",
    created_by=None,
    product: Product | None = None,
    product_name_snapshot: str = "",
    subscription: Subscription | None = None,
    direct_sale: DirectSale | None = None,
    billing_invoice: BillingInvoice | None = None,
    serial_number: str = "",
    invoice_number_input: str = "",
    purchase_date: date | None = None,
    preferred_date: date | None = None,
    warranty_bill_file=None,
    auto_approve_warranty: bool = False,
    service_lines: list[dict[str, Any]] | None = None,
    material_lines: list[dict[str, Any]] | None = None,
    technician_labour_cost: Decimal | str | None = None,
    other_expense_cost: Decimal | str | None = None,
    branch_id: int | None = None,
) -> ServiceWarrantyRequest:
    if service_mode not in ServiceWarrantyMode.values:
        raise ValueError(f"Unsupported service_mode '{service_mode}'.")
    if service_category not in ServiceWarrantyCategory.values:
        service_category = ServiceWarrantyCategory.OTHER

    if subscription is not None:
        if customer is not None and subscription.customer_id != customer.id:
            raise ValueError("Selected subscription does not belong to the selected customer.")
        if customer is None and subscription.customer_id:
            customer = subscription.customer
    if direct_sale is not None:
        if customer is not None and direct_sale.customer_id and direct_sale.customer_id != customer.id:
            raise ValueError("Selected direct sale does not belong to the selected customer.")
        if customer is None and direct_sale.customer_id:
            customer = direct_sale.customer
    if billing_invoice is not None:
        if customer is not None and billing_invoice.customer_id and billing_invoice.customer_id != customer.id:
            raise ValueError("Selected invoice does not belong to the selected customer.")
        if customer is None and billing_invoice.customer_id:
            customer = billing_invoice.customer

    if customer is not None:
        customer_name = (customer_name or customer.name or "").strip()
        customer_phone = (customer_phone or customer.phone or "").strip()
        customer_address = (customer_address or getattr(customer, "address", "") or "").strip()
        is_registered = True
    else:
        customer_name = (customer_name or "").strip()
        customer_phone = (customer_phone or "").strip()
        customer_address = (customer_address or "").strip()
        is_registered = False

    if not customer_name or not customer_phone:
        raise ValueError("Customer name and phone number are required.")

    if subscription is not None and product is None:
        product = subscription.product
    if product is not None and not product_name_snapshot:
        product_name_snapshot = product.name

    original_bill_name = ""
    if warranty_bill_file is not None:
        original_bill_name = getattr(warranty_bill_file, "name", "") or "warranty_bill"
        validate_upload(
            warranty_bill_file,
            allowed_kinds=IMAGE_PDF_KINDS,
            label="warranty bill",
        )

    is_warranty = service_mode == ServiceWarrantyMode.WARRANTY_FREE
    if is_warranty and created_by_role == "CUSTOMER" and warranty_bill_file is None:
        raise ValueError("Please upload a valid warranty bill or invoice for in-warranty free service.")

    if is_warranty:
        if auto_approve_warranty and created_by_role == "ADMIN":
            bill_status = WarrantyBillVerificationStatus.APPROVED_FREE
            req_status = ServiceWarrantyRequestStatus.WARRANTY_APPROVED_FREE
            is_free = True
        else:
            bill_status = WarrantyBillVerificationStatus.PENDING
            req_status = ServiceWarrantyRequestStatus.BILL_VERIFICATION_PENDING
            is_free = True
    else:
        bill_status = WarrantyBillVerificationStatus.NOT_REQUIRED
        req_status = ServiceWarrantyRequestStatus.SUBMITTED
        is_free = False

    from branch_control.models import Branch
    from branch_control.services.branch_service import get_primary_branch

    resolved_branch = (
        Branch.objects.filter(pk=branch_id).first() if branch_id else None
    ) or (
        (subscription.branch if subscription and subscription.branch_id else None)
        or (direct_sale.branch if direct_sale and direct_sale.branch_id else None)
        or (billing_invoice.branch if billing_invoice and billing_invoice.branch_id else None)
        or get_primary_branch()
    )

    req = ServiceWarrantyRequest(
        service_mode=service_mode,
        status=req_status,
        service_category=service_category,
        branch=resolved_branch,
        customer=customer,
        is_registered_customer=is_registered,
        customer_name=customer_name,
        customer_phone=customer_phone,
        customer_address=customer_address,
        created_by_role=created_by_role,
        created_by=created_by,
        product=product,
        product_name_snapshot=product_name_snapshot,
        subscription=subscription,
        direct_sale=direct_sale,
        billing_invoice=billing_invoice,
        serial_number=serial_number,
        invoice_number_input=invoice_number_input,
        purchase_date=purchase_date,
        issue_title=issue_title,
        issue_description=issue_description,
        preferred_date=preferred_date,
        warranty_bill_original_name=original_bill_name,
        warranty_bill_uploaded_at=timezone.now() if warranty_bill_file is not None else None,
        warranty_verification_status=bill_status,
        warranty_verified_by=created_by if bill_status == WarrantyBillVerificationStatus.APPROVED_FREE else None,
        warranty_verified_at=timezone.now() if bill_status == WarrantyBillVerificationStatus.APPROVED_FREE else None,
        is_free_warranty_service=is_free,
        technician_labour_cost=_money(technician_labour_cost),
        other_expense_cost=_money(other_expense_cost),
    )
    if warranty_bill_file is not None:
        req.warranty_bill_file = warranty_bill_file
    req.save()

    # Link a canonical ServiceDeskCase so the global Service Control Center tracks it
    case = create_service_desk_case(
        payload={
            "case_type": ServiceDeskCaseType.SERVICE,
            "branch": resolved_branch,
            "subscription": subscription,
            "direct_sale": direct_sale,
            "billing_invoice": billing_invoice,
            "product": product,
            "warranty_status": (
                ServiceDeskWarrantyStatus.IN_WARRANTY
                if is_warranty
                else ServiceDeskWarrantyStatus.OUT_OF_WARRANTY
            ),
            "issue_summary": f"[{req.request_no}] {req.issue_title}"[:200],
            "issue_details": req.issue_description,
            "reporter_name_snapshot": req.customer_name,
            "reporter_phone_snapshot": req.customer_phone,
        },
        created_by=created_by,
    )
    req.service_case = case
    req.save(update_fields=["service_case", "updated_at"])

    if service_lines:
        _sync_service_lines(service_request=req, lines=service_lines)
    if material_lines:
        _sync_material_lines(service_request=req, lines=material_lines)

    req.recalculate_financials(save=True)

    _record_event(
        service_request=req,
        event_type="CREATED",
        actor=created_by,
        note=f"Request raised via {created_by_role} ({req.get_service_mode_display()}).",
        payload={
            "service_mode": req.service_mode,
            "status": req.status,
            "has_bill_upload": bool(req.warranty_bill_file),
            "is_registered_customer": req.is_registered_customer,
        },
    )
    return req


@transaction.atomic
def upload_warranty_bill_to_request(
    *,
    request_id: int,
    warranty_bill_file,
    actor=None,
) -> ServiceWarrantyRequest:
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if warranty_bill_file is None:
        raise ValueError("No warranty bill file provided.")
    original_name = getattr(warranty_bill_file, "name", "") or "warranty_bill"
    validate_upload(warranty_bill_file, allowed_kinds=IMAGE_PDF_KINDS, label="warranty bill")
    req.warranty_bill_file = warranty_bill_file
    req.warranty_bill_original_name = original_name
    req.warranty_bill_uploaded_at = timezone.now()
    if req.service_mode == ServiceWarrantyMode.WARRANTY_FREE:
        req.warranty_verification_status = WarrantyBillVerificationStatus.PENDING
        if req.status == ServiceWarrantyRequestStatus.SUBMITTED:
            req.status = ServiceWarrantyRequestStatus.BILL_VERIFICATION_PENDING
    req.save()
    _record_event(
        service_request=req,
        event_type="WARRANTY_BILL_UPLOADED",
        actor=actor,
        note=f"Warranty bill uploaded: {original_name}",
        payload={"file_name": original_name},
    )
    return req


@transaction.atomic
def verify_warranty_bill(
    *,
    request_id: int,
    decision: str,
    notes: str = "",
    verified_by,
) -> ServiceWarrantyRequest:
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if req.ledger_posted:
        raise ValueError("Cannot change warranty verification after the request is posted to the accounting ledger.")
    if req.status == ServiceWarrantyRequestStatus.CANCELLED:
        raise ValueError("Cannot verify warranty on a cancelled service request.")
    decision_norm = (decision or "").strip().upper()
    if decision_norm not in {"APPROVE_FREE", "REJECT_CONVERT_PAID", "REJECT_CLOSE"}:
        raise ValueError("decision must be APPROVE_FREE, REJECT_CONVERT_PAID, or REJECT_CLOSE.")

    if decision_norm == "APPROVE_FREE":
        if not req.warranty_bill_file and not req.billing_invoice_id and not req.subscription_id:
            raise ValueError("Cannot approve free warranty service without an uploaded warranty bill or linked invoice/subscription.")
        req.warranty_verification_status = WarrantyBillVerificationStatus.APPROVED_FREE
        req.is_free_warranty_service = True
        req.warranty_verified_by = verified_by
        req.warranty_verified_at = timezone.now()
        req.warranty_verification_notes = (notes or "").strip()
        if req.status in {
            ServiceWarrantyRequestStatus.SUBMITTED,
            ServiceWarrantyRequestStatus.BILL_VERIFICATION_PENDING,
            ServiceWarrantyRequestStatus.WARRANTY_REJECTED,
        }:
            req.status = ServiceWarrantyRequestStatus.WARRANTY_APPROVED_FREE
        req.service_lines.update(unit_charge=MONEY_ZERO, line_total_charge=MONEY_ZERO)
        req.material_lines.update(is_billable_to_customer=False, customer_charge_amount=MONEY_ZERO)
        req.save()
        if req.service_case_id:
            req.service_case.warranty_status = ServiceDeskWarrantyStatus.IN_WARRANTY
            req.service_case.save(update_fields=["warranty_status", "updated_at"])
        req.recalculate_financials(save=True)
        _record_event(
            service_request=req,
            event_type="WARRANTY_APPROVED_FREE",
            actor=verified_by,
            note=notes or "Warranty bill verified and approved for free service.",
            payload={"decision": decision_norm},
        )
        return req

    if decision_norm == "REJECT_CONVERT_PAID":
        req.warranty_verification_status = WarrantyBillVerificationStatus.CONVERTED_PAID
        req.is_free_warranty_service = False
        req.service_mode = ServiceWarrantyMode.OUT_OF_WARRANTY_PAID
        req.warranty_verified_by = verified_by
        req.warranty_verified_at = timezone.now()
        req.warranty_verification_notes = (notes or "").strip()
        if req.status in {
            ServiceWarrantyRequestStatus.SUBMITTED,
            ServiceWarrantyRequestStatus.BILL_VERIFICATION_PENDING,
            ServiceWarrantyRequestStatus.WARRANTY_APPROVED_FREE,
        }:
            req.status = ServiceWarrantyRequestStatus.ESTIMATED if req.service_lines.exists() else ServiceWarrantyRequestStatus.SUBMITTED
        req.save()
        if req.service_case_id:
            req.service_case.warranty_status = ServiceDeskWarrantyStatus.OUT_OF_WARRANTY
            req.service_case.save(update_fields=["warranty_status", "updated_at"])
        req.recalculate_financials(save=True)
        _record_event(
            service_request=req,
            event_type="WARRANTY_CONVERTED_PAID",
            actor=verified_by,
            note=notes or "Warranty not eligible; converted to chargeable service.",
            payload={"decision": decision_norm},
        )
        return req

    # REJECT_CLOSE
    req.warranty_verification_status = WarrantyBillVerificationStatus.REJECTED
    req.warranty_verified_by = verified_by
    req.warranty_verified_at = timezone.now()
    req.warranty_verification_notes = (notes or "").strip()
    req.status = ServiceWarrantyRequestStatus.WARRANTY_REJECTED
    req.save()
    _record_event(
        service_request=req,
        event_type="WARRANTY_REJECTED",
        actor=verified_by,
        note=notes or "Warranty claim rejected.",
        payload={"decision": decision_norm},
    )
    return req


@transaction.atomic
def assign_technician_to_request(
    *,
    request_id: int,
    assigned_by,
    fulfillment_mode: str = ServiceRequestFulfillmentMode.IN_HOUSE_STAFF,
    employee_id: int | None = None,
    technician_id: int | None = None,
    third_party_vendor_id: int | None = None,
    third_party_provider_name: str = "",
    third_party_provider_phone: str = "",
    third_party_provider_details: str = "",
    person_name: str = "",
    person_phone: str = "",
    person_role: str = ServiceTechnicianRole.TECHNICIAN,
    engagement_type: str = ServiceTechnicianEngagementType.CONTRACTOR,
    labour_details: str = "",
    technician_labour_cost: Decimal | str | None = None,
    scheduled_date: date | None = None,
    save_to_directory: bool = False,
) -> ServiceWarrantyRequest:
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if req.status == ServiceWarrantyRequestStatus.CANCELLED:
        raise ValueError("Cannot assign a technician or provider to a cancelled service request.")

    mode_norm = (fulfillment_mode or ServiceRequestFulfillmentMode.IN_HOUSE_STAFF).strip().upper()
    if mode_norm not in ServiceRequestFulfillmentMode.values:
        mode_norm = ServiceRequestFulfillmentMode.IN_HOUSE_STAFF

    technician = None
    employee = None
    vendor = None

    if mode_norm == ServiceRequestFulfillmentMode.THIRD_PARTY:
        if third_party_vendor_id:
            vendor = Vendor.objects.get(pk=third_party_vendor_id)
        p_name = (third_party_provider_name or person_name or (vendor.name if vendor else "")).strip()
        p_phone = (third_party_provider_phone or person_phone or (vendor.phone or vendor.whatsapp if vendor else "")).strip()
        p_details = (third_party_provider_details or labour_details or (vendor.address if vendor else "")).strip()
        if not p_name or not p_phone:
            raise ValueError("3rd-party service provider name and phone number are required.")

        req.fulfillment_mode = ServiceRequestFulfillmentMode.THIRD_PARTY
        req.assigned_employee = None
        req.technician = None
        req.third_party_vendor = vendor
        req.third_party_provider_name = p_name
        req.third_party_provider_phone = p_phone
        req.third_party_provider_details = p_details
        req.assigned_person_name = p_name
        req.assigned_person_phone = p_phone
        req.assigned_person_role = "THIRD_PARTY"
        req.assigned_person_labour_details = p_details
    else:
        if employee_id:
            employee = EmployeeProfile.objects.select_related("staff_identity__user").get(pk=employee_id)
            person_name = (person_name or employee.name).strip()
            person_phone = (person_phone or employee.phone).strip()
            if not person_role or person_role == ServiceTechnicianRole.TECHNICIAN:
                person_role = employee.designation or ServiceTechnicianRole.TECHNICIAN
            engagement_type = map_employment_type_to_engagement(employee.employment_type)
            technician = ServiceTechnician.objects.filter(employee=employee).first()
            if technician_labour_cost in (None, ""):
                technician_labour_cost = (
                    (technician.default_labour_rate if technician else MONEY_ZERO)
                    or employee.piece_rate_amount
                    or employee.daily_wage_rate
                    or employee.hourly_wage_rate
                    or MONEY_ZERO
                )
        elif technician_id:
            technician = ServiceTechnician.objects.select_related("employee__staff_identity__user", "staff_user").get(pk=technician_id)
            employee = technician.employee
            person_name = (person_name or technician.name).strip()
            person_phone = (person_phone or technician.phone).strip()
            person_role = person_role or technician.role
            engagement_type = technician.engagement_type
            if technician_labour_cost in (None, ""):
                technician_labour_cost = (
                    technician.default_labour_rate
                    or technician.project_rate
                    or technician.daily_rate
                    or technician.hourly_rate
                    or MONEY_ZERO
                )
        else:
            person_name = (person_name or "").strip()
            person_phone = (person_phone or "").strip()

        if not person_name or not person_phone:
            raise ValueError("Staff / technician name and phone number are required.")

        if person_role not in ServiceTechnicianRole.values and not employee_id:
            person_role = ServiceTechnicianRole.OTHER
        if engagement_type not in ServiceTechnicianEngagementType.values:
            engagement_type = ServiceTechnicianEngagementType.CONTRACTOR

        if technician is None and employee is None and save_to_directory:
            tech_role = person_role if person_role in ServiceTechnicianRole.values else ServiceTechnicianRole.OTHER
            technician = ServiceTechnician.objects.create(
                name=person_name,
                phone=person_phone,
                role=tech_role,
                engagement_type=engagement_type,
                default_labour_rate=_money(technician_labour_cost),
                notes=labour_details,
            )

        req.fulfillment_mode = ServiceRequestFulfillmentMode.IN_HOUSE_STAFF
        req.assigned_employee = employee
        req.technician = technician
        req.third_party_vendor = None
        req.third_party_provider_name = ""
        req.third_party_provider_phone = ""
        req.third_party_provider_details = ""
        req.assigned_person_name = person_name
        req.assigned_person_phone = person_phone
        req.assigned_person_role = person_role
        req.assigned_person_labour_details = (labour_details or "").strip()

    if scheduled_date is not None:
        req.scheduled_date = scheduled_date
    if technician_labour_cost not in (None, ""):
        cost = _money(technician_labour_cost)
        if cost < MONEY_ZERO:
            raise ValueError("Technician / provider labour cost cannot be negative.")
        if req.ledger_posted and cost != req.technician_labour_cost:
            raise ValueError("Cannot change technician labour cost after the request has been posted to the accounting ledger.")
        req.technician_labour_cost = cost
    req.assigned_by = assigned_by
    req.assigned_at = timezone.now()

    if req.status in {
        ServiceWarrantyRequestStatus.SUBMITTED,
        ServiceWarrantyRequestStatus.BILL_VERIFICATION_PENDING,
        ServiceWarrantyRequestStatus.WARRANTY_APPROVED_FREE,
        ServiceWarrantyRequestStatus.ESTIMATED,
    }:
        req.status = ServiceWarrantyRequestStatus.TECHNICIAN_ASSIGNED

    req.save()
    req.recalculate_financials(save=True)

    _record_event(
        service_request=req,
        event_type="TECHNICIAN_ASSIGNED",
        actor=assigned_by,
        note=(
            f"Assigned 3rd-party provider {req.assigned_person_name} · {req.assigned_person_phone}. Charge ₹{req.technician_labour_cost}."
            if req.fulfillment_mode == ServiceRequestFulfillmentMode.THIRD_PARTY
            else f"Assigned {req.assigned_person_name} ({req.assigned_person_role}) · {req.assigned_person_phone}. Labour fee ₹{req.technician_labour_cost}."
        ),
        payload={
            "fulfillment_mode": req.fulfillment_mode,
            "employee_id": employee.id if employee else None,
            "technician_id": technician.id if technician else None,
            "third_party_vendor_id": vendor.id if vendor else None,
            "assigned_person_name": req.assigned_person_name,
            "assigned_person_phone": req.assigned_person_phone,
            "assigned_person_role": req.assigned_person_role,
            "technician_labour_cost": str(req.technician_labour_cost),
            "scheduled_date": req.scheduled_date.isoformat() if req.scheduled_date else None,
        },
    )
    return req


@transaction.atomic
def update_service_estimate_and_variance(
    *,
    request_id: int,
    actor,
    estimated_customer_charge: Decimal | str | None = None,
    estimated_labour_cost: Decimal | str | None = None,
    estimated_material_cost: Decimal | str | None = None,
    estimated_other_cost: Decimal | str | None = None,
    estimate_locked: bool | None = None,
    estimate_variance_reason: str | None = None,
    actual_labour_cost: Decimal | str | None = None,
    actual_other_cost: Decimal | str | None = None,
) -> ServiceWarrantyRequest:
    """Manage initial estimated cost setup and post-service over/under-estimate variance."""
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if req.status == ServiceWarrantyRequestStatus.CANCELLED:
        raise ValueError("Cannot update estimate or variance on a cancelled service request.")

    if estimated_customer_charge not in (None, ""):
        val = _money(estimated_customer_charge)
        if val < MONEY_ZERO:
            raise ValueError("Estimated customer charge cannot be negative.")
        req.estimated_customer_charge = val
    if estimated_labour_cost not in (None, ""):
        val = _money(estimated_labour_cost)
        if val < MONEY_ZERO:
            raise ValueError("Estimated labour cost cannot be negative.")
        req.estimated_labour_cost = val
    if estimated_material_cost not in (None, ""):
        val = _money(estimated_material_cost)
        if val < MONEY_ZERO:
            raise ValueError("Estimated material cost cannot be negative.")
        req.estimated_material_cost = val
    if estimated_other_cost not in (None, ""):
        val = _money(estimated_other_cost)
        if val < MONEY_ZERO:
            raise ValueError("Estimated other cost cannot be negative.")
        req.estimated_other_cost = val

    if actual_labour_cost not in (None, ""):
        val = _money(actual_labour_cost)
        if val < MONEY_ZERO:
            raise ValueError("Actual labour cost cannot be negative.")
        if req.ledger_posted and val != req.technician_labour_cost:
            raise ValueError("Cannot change actual labour cost after the request is posted to the accounting ledger.")
        req.technician_labour_cost = val

    if actual_other_cost not in (None, ""):
        val = _money(actual_other_cost)
        if val < MONEY_ZERO:
            raise ValueError("Actual other cost cannot be negative.")
        if req.ledger_posted and val != req.other_expense_cost:
            raise ValueError("Cannot change actual other cost after the request is posted to the accounting ledger.")
        req.other_expense_cost = val

    if estimate_locked is not None:
        req.estimate_locked = bool(estimate_locked)
    if estimate_variance_reason is not None:
        req.estimate_variance_reason = estimate_variance_reason.strip()
    req.estimate_reviewed_by = actor
    req.estimate_reviewed_at = timezone.now()
    req.save()
    req.recalculate_financials(save=True)

    _record_event(
        service_request=req,
        event_type="ESTIMATE_VARIANCE_UPDATED",
        actor=actor,
        note=(
            f"Estimate ₹{req.estimated_total_cost} vs Actual Cost ₹{(req.technician_labour_cost + req.raw_material_cost + req.other_expense_cost):.2f} "
            f"({req.get_estimate_variance_status_display()}, Variance ₹{req.estimate_variance_amount})."
        ),
        payload={
            "estimated_customer_charge": str(req.estimated_customer_charge),
            "estimated_total_cost": str(req.estimated_total_cost),
            "estimate_variance_status": req.estimate_variance_status,
            "estimate_variance_amount": str(req.estimate_variance_amount),
            "estimate_variance_reason": req.estimate_variance_reason,
        },
    )
    return req


@transaction.atomic
def apply_catalog_service_defaults(
    *,
    request_id: int,
    service_catalog_item_id: int,
    actor,
    replace_existing: bool = False,
) -> ServiceWarrantyRequest:
    """Attach a ServiceCatalogItem's default service line, raw materials, workforce/3rd-party, and estimate."""
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if req.ledger_posted:
        raise ValueError("Cannot apply catalog defaults after ledger posting.")
    catalog = (
        ServiceCatalogItem.objects.select_related("third_party_vendor")
        .prefetch_related(
            "default_materials__inventory_item__default_stock_location",
            "staff_assignments__employee",
            "staff_assignments__technician",
        )
        .get(pk=service_catalog_item_id)
    )

    if replace_existing:
        req.service_lines.all().delete()
        req.material_lines.filter(stock_deducted=False).delete()
        if not req.estimate_locked:
            req.estimated_customer_charge = MONEY_ZERO
            req.estimated_labour_cost = MONEY_ZERO
            req.estimated_material_cost = MONEY_ZERO
            req.estimated_other_cost = MONEY_ZERO
        req.other_expense_cost = MONEY_ZERO

    ServiceWarrantyServiceLine.objects.create(
        service_request=req,
        service_catalog_item=catalog,
        service_name=catalog.name,
        service_type=catalog.service_type,
        quantity=Decimal("1.000"),
        unit_charge=MONEY_ZERO if req.is_free_warranty_service else _money(catalog.standard_price),
        tax_rate_percent=MONEY_ZERO if req.is_free_warranty_service else _money(catalog.tax_rate_percent),
    )

    for mat in catalog.default_materials.all():
        inv = mat.inventory_item
        loc = inv.default_stock_location if inv else StockLocation.objects.filter(is_active=True).order_by("id").first()
        is_billable = bool(mat.is_billable_to_customer) and not req.is_free_warranty_service
        ServiceWarrantyMaterialLine.objects.create(
            service_request=req,
            inventory_item=inv,
            material_name=mat.material_name,
            unit_of_measure=mat.unit_of_measure,
            quantity=mat.default_quantity,
            unit_cost=mat.estimated_unit_cost,
            is_billable_to_customer=is_billable,
            customer_charge_amount=mat.customer_charge_amount if is_billable else MONEY_ZERO,
            stock_location=loc,
            notes=mat.notes,
        )

    # Apply staff / 3rd-party fulfillment defaults if request is not yet assigned (or replacing)
    if replace_existing or not req.assigned_person_name:
        if catalog.fulfillment_mode == ServiceRequestFulfillmentMode.THIRD_PARTY:
            if catalog.third_party_provider_name and catalog.third_party_provider_phone:
                req.fulfillment_mode = ServiceRequestFulfillmentMode.THIRD_PARTY
                req.assigned_employee = None
                req.technician = None
                req.third_party_vendor = catalog.third_party_vendor
                req.third_party_provider_name = catalog.third_party_provider_name
                req.third_party_provider_phone = catalog.third_party_provider_phone
                req.third_party_provider_details = catalog.third_party_provider_details
                req.assigned_person_name = catalog.third_party_provider_name
                req.assigned_person_phone = catalog.third_party_provider_phone
                req.assigned_person_role = "THIRD_PARTY"
                req.assigned_person_labour_details = catalog.third_party_provider_details
                req.technician_labour_cost = _money(catalog.estimated_labour_cost)
        else:
            primary_staff = catalog.staff_assignments.order_by("-is_primary", "sort_order", "id").first()
            if primary_staff is not None:
                linked_tech = primary_staff.technician
                linked_emp = primary_staff.employee or (linked_tech.employee if linked_tech else None)
                if linked_emp is not None and linked_tech is None:
                    linked_tech = ServiceTechnician.objects.filter(employee=linked_emp).first()
                req.fulfillment_mode = ServiceRequestFulfillmentMode.IN_HOUSE_STAFF
                req.third_party_vendor = None
                req.third_party_provider_name = ""
                req.third_party_provider_phone = ""
                req.third_party_provider_details = ""
                req.assigned_employee = linked_emp
                req.technician = linked_tech
                req.assigned_person_name = primary_staff.staff_name
                req.assigned_person_phone = primary_staff.staff_phone
                req.assigned_person_role = primary_staff.role_label
                req.technician_labour_cost = _money(catalog.estimated_labour_cost or primary_staff.labour_charge)

    if replace_existing or _money(catalog.estimated_other_cost) > MONEY_ZERO:
        req.other_expense_cost = (
            Decimal(str(req.other_expense_cost or 0)) + _money(catalog.estimated_other_cost)
        ).quantize(Decimal("0.01"))

    if not req.estimate_locked:
        req.estimated_customer_charge = (
            MONEY_ZERO
            if req.is_free_warranty_service
            else (Decimal(str(req.estimated_customer_charge or 0)) + _money(catalog.standard_price)).quantize(Decimal("0.01"))
        )
        req.estimated_labour_cost = (
            Decimal(str(req.estimated_labour_cost or 0)) + _money(catalog.estimated_labour_cost)
        ).quantize(Decimal("0.01"))
        req.estimated_material_cost = (
            Decimal(str(req.estimated_material_cost or 0)) + _money(catalog.estimated_material_cost)
        ).quantize(Decimal("0.01"))
        req.estimated_other_cost = (
            Decimal(str(req.estimated_other_cost or 0)) + _money(catalog.estimated_other_cost)
        ).quantize(Decimal("0.01"))

    if not req.is_free_warranty_service and req.status == ServiceWarrantyRequestStatus.SUBMITTED:
        req.status = ServiceWarrantyRequestStatus.ESTIMATED
    req.save()
    req.recalculate_financials(save=True)

    _record_event(
        service_request=req,
        event_type="CATALOG_DEFAULTS_APPLIED",
        actor=actor,
        note=f"Applied catalog service '{catalog.name}' ({catalog.code}) with materials, workforce & estimate defaults.",
        payload={"service_catalog_item_id": catalog.id, "code": catalog.code},
    )
    return req


@transaction.atomic
def update_services_and_materials(
    *,
    request_id: int,
    actor,
    service_lines: list[dict[str, Any]] | None = None,
    material_lines: list[dict[str, Any]] | None = None,
    technician_labour_cost: Decimal | str | None = None,
    other_expense_cost: Decimal | str | None = None,
    deduct_material_stock: bool = False,
) -> ServiceWarrantyRequest:
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if req.status == ServiceWarrantyRequestStatus.CANCELLED:
        raise ValueError("Cannot alter services or materials on a cancelled request.")
    if req.ledger_posted:
        raise ValueError("Cannot alter services or costs after this request is posted to the accounting ledger.")

    if service_lines is not None:
        _sync_service_lines(service_request=req, lines=service_lines)
    if material_lines is not None:
        _sync_material_lines(service_request=req, lines=material_lines)

    if technician_labour_cost not in (None, ""):
        cost = _money(technician_labour_cost)
        if cost < MONEY_ZERO:
            raise ValueError("Technician labour cost cannot be negative.")
        if req.ledger_posted and cost != req.technician_labour_cost:
            raise ValueError("Cannot change technician labour cost after the request has been posted to the accounting ledger.")
        req.technician_labour_cost = cost

    if other_expense_cost not in (None, ""):
        other = _money(other_expense_cost)
        if other < MONEY_ZERO:
            raise ValueError("Other expense cost cannot be negative.")
        req.other_expense_cost = other

    if not req.is_free_warranty_service and req.status == ServiceWarrantyRequestStatus.SUBMITTED and req.service_lines.exists():
        req.status = ServiceWarrantyRequestStatus.ESTIMATED

    req.save()
    req.recalculate_financials(save=True)

    if deduct_material_stock:
        deduct_material_stock_for_request(request_id=req.id, actor=actor)
        req.refresh_from_db()

    _record_event(
        service_request=req,
        event_type="SERVICES_MATERIALS_UPDATED",
        actor=actor,
        note=(
            f"Updated services/materials: Charge ₹{req.total_service_charge}, "
            f"Labour ₹{req.technician_labour_cost}, Materials ₹{req.raw_material_cost}, "
            f"Profit ₹{req.net_service_profit}."
        ),
        payload={
            "total_service_charge": str(req.total_service_charge),
            "technician_labour_cost": str(req.technician_labour_cost),
            "raw_material_cost": str(req.raw_material_cost),
            "net_service_profit": str(req.net_service_profit),
        },
    )
    return req


@transaction.atomic
def deduct_material_stock_for_request(*, request_id: int, actor) -> list[int]:
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    pending_lines = list(
        req.material_lines.select_related("inventory_item", "inventory_item__default_stock_location", "stock_location")
        .filter(stock_deducted=False, inventory_item__isnull=False)
    )
    ledger_ids: list[int] = []
    for line in pending_lines:
        item = line.inventory_item
        loc = line.stock_location or item.default_stock_location or StockLocation.objects.filter(is_active=True).order_by("id").first()
        if loc is None:
            raise ValueError(f"Stock location is required to deduct stock for '{line.material_name}'.")
        if item.stock_tracking_enabled:
            available = item.current_stock_quantity()
            if available < line.quantity:
                raise ValueError(
                    f"Insufficient stock for '{line.material_name}' at '{loc.name}': available {available}, needed {line.quantity}."
                )
        entry = post_movement(
            inventory_item=item,
            movement_type=StockMovementType.ADJUSTMENT_OUT,
            quantity=line.quantity,
            stock_location=loc,
            reference_model="ServiceWarrantyRequest",
            reference_id=req.id,
            posted_by=actor,
            notes=f"Service & Warranty raw material consumption for {req.request_no}: {line.material_name}",
        )
        line.stock_location = loc
        line.stock_deducted = True
        line.stock_ledger_id = entry.id
        line.save(update_fields=["stock_location", "stock_deducted", "stock_ledger_id", "updated_at"])
        ledger_ids.append(entry.id)

    if ledger_ids:
        _record_event(
            service_request=req,
            event_type="MATERIAL_STOCK_DEDUCTED",
            actor=actor,
            note=f"Deducted {len(ledger_ids)} raw material line(s) from inventory stock.",
            payload={"stock_ledger_ids": ledger_ids},
        )
    return ledger_ids


@transaction.atomic
def transition_service_warranty_status(
    *,
    request_id: int,
    next_status: str,
    actor,
    resolution_notes: str = "",
) -> ServiceWarrantyRequest:
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if next_status not in ServiceWarrantyRequestStatus.values:
        raise ValueError(f"Invalid status '{next_status}'.")
    if req.status == ServiceWarrantyRequestStatus.CANCELLED and next_status != ServiceWarrantyRequestStatus.CANCELLED:
        raise ValueError("Cancelled service requests cannot be reopened.")
    if req.status == ServiceWarrantyRequestStatus.SETTLED_ON_LEDGER and next_status != ServiceWarrantyRequestStatus.SETTLED_ON_LEDGER:
        raise ValueError("Requests already settled on the accounting ledger cannot transition backward.")
    if next_status == ServiceWarrantyRequestStatus.CANCELLED:
        if req.ledger_posted or req.customer_paid_amount > MONEY_ZERO or req.labour_paid_amount > MONEY_ZERO:
            raise ValueError("Cannot cancel a service request that has payments, payouts, or posted ledger entries.")
        if req.material_lines.filter(stock_deducted=True).exists():
            raise ValueError("Cannot cancel a service request after raw material stock has been deducted.")

    req.status = next_status
    if resolution_notes:
        req.resolution_notes = resolution_notes.strip()
    if next_status == ServiceWarrantyRequestStatus.COMPLETED and req.completed_at is None:
        req.completed_at = timezone.now()
    req.save()

    if req.service_case_id:
        try:
            if next_status == ServiceWarrantyRequestStatus.IN_PROGRESS and req.service_case.status in {
                ServiceDeskCaseStatus.OPEN,
                ServiceDeskCaseStatus.AUTHORIZED,
                ServiceDeskCaseStatus.UNDER_REVIEW,
            }:
                if req.service_case.status == ServiceDeskCaseStatus.OPEN:
                    transition_service_desk_case_status(
                        case_id=req.service_case_id,
                        next_status=ServiceDeskCaseStatus.AUTHORIZED,
                        performed_by=actor,
                    )
                transition_service_desk_case_status(
                    case_id=req.service_case_id,
                    next_status=ServiceDeskCaseStatus.IN_SERVICE,
                    performed_by=actor,
                )
            elif next_status in {
                ServiceWarrantyRequestStatus.COMPLETED,
                ServiceWarrantyRequestStatus.SETTLED_ON_LEDGER,
            } and req.service_case.status not in {
                ServiceDeskCaseStatus.RESOLVED,
                ServiceDeskCaseStatus.CLOSED,
                ServiceDeskCaseStatus.CANCELLED,
            }:
                if req.service_case.status == ServiceDeskCaseStatus.OPEN:
                    transition_service_desk_case_status(
                        case_id=req.service_case_id,
                        next_status=ServiceDeskCaseStatus.AUTHORIZED,
                        performed_by=actor,
                    )
                transition_service_desk_case_status(
                    case_id=req.service_case_id,
                    next_status=ServiceDeskCaseStatus.RESOLVED,
                    resolution_summary=req.resolution_notes or f"Service {req.request_no} completed.",
                    performed_by=actor,
                )
        except Exception:
            # Keep primary service request flow resilient even if linked case already moved.
            pass

    _record_event(
        service_request=req,
        event_type=f"STATUS_{next_status}",
        actor=actor,
        note=resolution_notes or f"Status updated to {next_status}.",
        payload={"status": next_status},
    )
    return req


@transaction.atomic
def settle_and_post_service_ledger(
    *,
    request_id: int,
    actor,
    customer_paid_now: Decimal | str | None = None,
    customer_finance_account_id: int | None = None,
    customer_payment_method: str = "",
    labour_paid_now: Decimal | str | None = None,
    labour_finance_account_id: int | None = None,
    deduct_material_stock: bool = True,
    post_to_ledger: bool = True,
    entry_date: date | None = None,
) -> ServiceWarrantyRequest:
    req = ServiceWarrantyRequest.objects.select_for_update().get(pk=request_id)
    if req.status == ServiceWarrantyRequestStatus.CANCELLED:
        raise ValueError("Cannot settle or post a cancelled service request.")
    req.recalculate_financials(save=True)

    if deduct_material_stock:
        deduct_material_stock_for_request(request_id=req.id, actor=actor)

    post_date = entry_date or timezone.localdate()
    cust_now = _money(customer_paid_now)
    lab_now = _money(labour_paid_now)

    if cust_now < MONEY_ZERO or lab_now < MONEY_ZERO:
        raise ValueError("Payment amounts cannot be negative.")
    if req.ledger_posted and post_to_ledger and cust_now == MONEY_ZERO and lab_now == MONEY_ZERO:
        raise ValueError("Ledger is already posted. Enter a customer collection or labour payout amount to record an additional settlement.")

    cust_account = None
    if customer_finance_account_id:
        cust_account = FinanceAccount.objects.select_related("chart_account").get(pk=customer_finance_account_id)
    elif req.customer_finance_account_id:
        cust_account = req.customer_finance_account

    lab_account = None
    if labour_finance_account_id:
        lab_account = FinanceAccount.objects.select_related("chart_account").get(pk=labour_finance_account_id)
    elif req.labour_finance_account_id:
        lab_account = req.labour_finance_account

    if cust_now > MONEY_ZERO:
        if req.is_free_warranty_service:
            raise ValueError("Cannot collect customer payment on a free in-warranty service.")
        if cust_account is None:
            raise ValueError("Customer finance account is required to record customer payment.")
        if (
            not req.ledger_posted
            and req.customer_paid_amount > MONEY_ZERO
            and req.customer_finance_account_id
            and req.customer_finance_account_id != cust_account.id
        ):
            raise ValueError("Post existing unposted collection to the ledger before collecting into a different finance account.")
        if req.customer_paid_amount + cust_now > req.total_service_charge:
            raise ValueError("Customer paid amount cannot exceed total service charge.")
        req.customer_paid_amount = (req.customer_paid_amount + cust_now).quantize(Decimal("0.01"))
        req.customer_finance_account = cust_account
        if customer_payment_method:
            req.customer_payment_method = customer_payment_method.strip().upper()
        elif cust_account.kind:
            req.customer_payment_method = cust_account.kind

    if lab_now > MONEY_ZERO:
        if lab_account is None:
            raise ValueError("Finance account is required to record technician/labour payout.")
        if (
            not req.ledger_posted
            and req.labour_paid_amount > MONEY_ZERO
            and req.labour_finance_account_id
            and req.labour_finance_account_id != lab_account.id
        ):
            raise ValueError("Post existing unposted labour payout to the ledger before paying from a different finance account.")
        if req.labour_paid_amount + lab_now > req.technician_labour_cost:
            raise ValueError("Labour paid amount cannot exceed technician labour cost.")
        req.labour_paid_amount = (req.labour_paid_amount + lab_now).quantize(Decimal("0.01"))
        req.labour_finance_account = lab_account

    req.recalculate_financials(save=False)

    if post_to_ledger:
        accounts = _resolve_service_chart_accounts()

        if not req.ledger_posted:
            # First-time recognition + initial cash/payable/receivable journal entry
            lines: list[dict[str, Any]] = []

            if req.total_service_charge > MONEY_ZERO:
                if req.customer_paid_amount > MONEY_ZERO:
                    if req.customer_finance_account is None:
                        raise ValueError("Customer finance account is required for collected service revenue.")
                    lines.append(
                        {
                            "chart_account": _resolve_finance_account_chart(req.customer_finance_account),
                            "description": f"{req.request_no} customer collection",
                            "debit_amount": req.customer_paid_amount,
                            "credit_amount": MONEY_ZERO,
                        }
                    )
                receivable_amt = (req.total_service_charge - req.customer_paid_amount).quantize(Decimal("0.01"))
                if receivable_amt > MONEY_ZERO:
                    lines.append(
                        {
                            "chart_account": accounts["accounts_receivable"],
                            "description": f"{req.request_no} customer service receivable",
                            "debit_amount": receivable_amt,
                            "credit_amount": MONEY_ZERO,
                        }
                    )
                lines.append(
                    {
                        "chart_account": accounts["service_income"],
                        "description": f"{req.request_no} service revenue ({req.customer_name})",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": req.total_service_charge,
                    }
                )

            if req.technician_labour_cost > MONEY_ZERO:
                lines.append(
                    {
                        "chart_account": accounts["labour_expense"],
                        "description": f"{req.request_no} labour ({req.assigned_person_name or 'Technician'})",
                        "debit_amount": req.technician_labour_cost,
                        "credit_amount": MONEY_ZERO,
                    }
                )
                if req.labour_paid_amount > MONEY_ZERO:
                    if req.labour_finance_account is None:
                        raise ValueError("Labour finance account is required for paid technician fee.")
                    lines.append(
                        {
                            "chart_account": _resolve_finance_account_chart(req.labour_finance_account),
                            "description": f"{req.request_no} labour paid ({req.assigned_person_name or 'Technician'})",
                            "debit_amount": MONEY_ZERO,
                            "credit_amount": req.labour_paid_amount,
                        }
                    )
                payable_amt = (req.technician_labour_cost - req.labour_paid_amount).quantize(Decimal("0.01"))
                if payable_amt > MONEY_ZERO:
                    lines.append(
                        {
                            "chart_account": accounts["labour_payable"],
                            "description": f"{req.request_no} labour payable ({req.assigned_person_name or 'Technician'})",
                            "debit_amount": MONEY_ZERO,
                            "credit_amount": payable_amt,
                        }
                    )

            if req.raw_material_cost > MONEY_ZERO:
                lines.append(
                    {
                        "chart_account": accounts["material_expense"],
                        "description": f"{req.request_no} raw materials consumed",
                        "debit_amount": req.raw_material_cost,
                        "credit_amount": MONEY_ZERO,
                    }
                )
                lines.append(
                    {
                        "chart_account": accounts["inventory_asset"],
                        "description": f"{req.request_no} inventory materials issued",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": req.raw_material_cost,
                    }
                )

            if req.other_expense_cost > MONEY_ZERO:
                other_credit_chart = (
                    _resolve_finance_account_chart(req.labour_finance_account)
                    if req.labour_finance_account is not None
                    else accounts["labour_payable"]
                )
                lines.append(
                    {
                        "chart_account": accounts["material_expense"],
                        "description": f"{req.request_no} other service expense",
                        "debit_amount": req.other_expense_cost,
                        "credit_amount": MONEY_ZERO,
                    }
                )
                lines.append(
                    {
                        "chart_account": other_credit_chart,
                        "description": f"{req.request_no} other service expense settlement",
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": req.other_expense_cost,
                    }
                )

            if lines:
                je = create_journal_entry(
                    entry_date=post_date,
                    entry_type=JournalEntryType.SYSTEM_BRIDGE,
                    memo=(
                        f"Service & Warranty {req.request_no} | Charge ₹{req.total_service_charge} | "
                        f"Labour ₹{req.technician_labour_cost} | Materials ₹{req.raw_material_cost} | "
                        f"Net Profit ₹{req.net_service_profit}"
                    ),
                    source_model="ServiceWarrantyRequest",
                    source_id=str(req.id),
                    voucher_type="SERVICE_WARRANTY",
                    source_type="SERVICE_WARRANTY",
                    source_reference=req.request_no,
                    lines=lines,
                )
                posted_je, _ = post_journal_entry(journal_entry_id=je.id, posted_by=actor)
                req.journal_entry = posted_je

            req.ledger_posted = True
            req.ledger_posted_at = timezone.now()
            req.status = ServiceWarrantyRequestStatus.SETTLED_ON_LEDGER
            if req.completed_at is None:
                req.completed_at = timezone.now()

        else:
            # Subsequent settlement after initial recognition: post only incremental cash movements
            settlement_lines: list[dict[str, Any]] = []
            if cust_now > MONEY_ZERO and cust_account is not None:
                settlement_lines.extend(
                    [
                        {
                            "chart_account": _resolve_finance_account_chart(cust_account),
                            "description": f"{req.request_no} receivable collection",
                            "debit_amount": cust_now,
                            "credit_amount": MONEY_ZERO,
                        },
                        {
                            "chart_account": accounts["accounts_receivable"],
                            "description": f"{req.request_no} clear service receivable",
                            "debit_amount": MONEY_ZERO,
                            "credit_amount": cust_now,
                        },
                    ]
                )
            if lab_now > MONEY_ZERO and lab_account is not None:
                settlement_lines.extend(
                    [
                        {
                            "chart_account": accounts["labour_payable"],
                            "description": f"{req.request_no} settle labour payable",
                            "debit_amount": lab_now,
                            "credit_amount": MONEY_ZERO,
                        },
                        {
                            "chart_account": _resolve_finance_account_chart(lab_account),
                            "description": f"{req.request_no} labour payout ({req.assigned_person_name or 'Technician'})",
                            "debit_amount": MONEY_ZERO,
                            "credit_amount": lab_now,
                        },
                    ]
                )
            if settlement_lines:
                je2 = create_journal_entry(
                    entry_date=post_date,
                    entry_type=JournalEntryType.SYSTEM_BRIDGE,
                    memo=f"Service & Warranty settlement {req.request_no}",
                    source_model="ServiceWarrantyRequestSettlement",
                    source_id=str(req.id),
                    voucher_type="SERVICE_WARRANTY_SETTLEMENT",
                    source_type="SERVICE_WARRANTY_SETTLEMENT",
                    source_reference=req.request_no,
                    lines=settlement_lines,
                )
                posted_je2, _ = post_journal_entry(journal_entry_id=je2.id, posted_by=actor)
                if lab_now > MONEY_ZERO:
                    req.labour_payout_journal_entry = posted_je2

    req.save()

    _record_event(
        service_request=req,
        event_type="LEDGER_SETTLED" if post_to_ledger else "PAYMENT_UPDATED",
        actor=actor,
        note=(
            f"Ledger settled: Charge ₹{req.total_service_charge}, Paid ₹{req.customer_paid_amount}, "
            f"Labour ₹{req.technician_labour_cost} (Paid ₹{req.labour_paid_amount}), "
            f"Materials ₹{req.raw_material_cost}, Profit ₹{req.net_service_profit}."
        ),
        payload={
            "total_service_charge": str(req.total_service_charge),
            "customer_paid_amount": str(req.customer_paid_amount),
            "technician_labour_cost": str(req.technician_labour_cost),
            "labour_paid_amount": str(req.labour_paid_amount),
            "raw_material_cost": str(req.raw_material_cost),
            "net_service_profit": str(req.net_service_profit),
            "journal_entry_id": req.journal_entry_id,
        },
    )
    return req


# ---------------------------------------------------------------------------
# Worker / Labour Staff Mapping, Filtering & Staff Portal Account Linking
# ---------------------------------------------------------------------------

WORKER_EXPLICIT_EMPLOYMENT_TYPES = {
    EmploymentType.DAILY_WAGE,
    EmploymentType.HOURLY,
    EmploymentType.PIECE_RATE,
    EmploymentType.MANUFACTURING,
    EmploymentType.SERVICE,
}

NON_WORKER_DESIGNATION_KEYWORDS = (
    "HR ",
    "HUMAN RESOURCE",
    "ACCOUNTANT",
    "CASHIER",
    "RECEPTION",
    "CLERK",
    "OFFICE ADMIN",
    "TELECALLER",
)

WORKER_DESIGNATION_KEYWORDS = (
    "TECHNICIAN",
    "ENGINEER",
    "CARPENTER",
    "POLISH",
    "UPHOLSTER",
    "FITTER",
    "WELDER",
    "HELPER",
    "LABOUR",
    "LABOR",
    "WORKER",
    "ARTISAN",
    "PAINTER",
    "DRIVER",
    "INSTALLER",
    "SERVICE",
    "MECHANIC",
)


def map_employment_type_to_engagement(employment_type: str) -> str:
    value = (employment_type or "").strip().upper()
    if value == EmploymentType.HOURLY:
        return ServiceTechnicianEngagementType.HOURLY_WAGE
    if value == EmploymentType.DAILY_WAGE:
        return ServiceTechnicianEngagementType.DAILY_WAGE
    if value == EmploymentType.PIECE_RATE:
        return ServiceTechnicianEngagementType.PROJECT_WORK
    if value == EmploymentType.PERMANENT_MONTHLY:
        return ServiceTechnicianEngagementType.MONTHLY_LABOUR
    if value in {EmploymentType.SERVICE, EmploymentType.MANUFACTURING}:
        return ServiceTechnicianEngagementType.MONTHLY_LABOUR
    if value == EmploymentType.TEMPORARY:
        return ServiceTechnicianEngagementType.FREELANCE
    return ServiceTechnicianEngagementType.CONTRACTOR


def map_engagement_to_employment_type(engagement_type: str) -> str:
    value = (engagement_type or "").strip().upper()
    if value in {ServiceTechnicianEngagementType.MONTHLY_LABOUR, ServiceTechnicianEngagementType.IN_HOUSE}:
        return EmploymentType.PERMANENT_MONTHLY
    if value == ServiceTechnicianEngagementType.HOURLY_WAGE:
        return EmploymentType.HOURLY
    if value == ServiceTechnicianEngagementType.DAILY_WAGE:
        return EmploymentType.DAILY_WAGE
    if value == ServiceTechnicianEngagementType.PROJECT_WORK:
        return EmploymentType.PIECE_RATE
    if value in {ServiceTechnicianEngagementType.FREELANCE, ServiceTechnicianEngagementType.CONTRACTOR}:
        return EmploymentType.SERVICE
    return EmploymentType.SERVICE


def _infer_role_from_designation(designation: str) -> str:
    d = (designation or "").strip().upper()
    if "CARPENTER" in d:
        return ServiceTechnicianRole.CARPENTER
    if "POLISH" in d:
        return ServiceTechnicianRole.POLISH_MAN
    if "UPHOLSTER" in d or "CUSHION" in d:
        return ServiceTechnicianRole.UPHOLSTERER
    if "ENGINEER" in d:
        return ServiceTechnicianRole.ENGINEER
    if "DELIVERY" in d or "INSTALL" in d or "ASSEMBL" in d:
        return ServiceTechnicianRole.INSTALLER
    if "ELECTRIC" in d:
        return ServiceTechnicianRole.ELECTRICIAN
    if "TECHNICIAN" in d or "FITTER" in d or "REPAIR" in d:
        return ServiceTechnicianRole.TECHNICIAN
    return ServiceTechnicianRole.OTHER


STRICT_OFFICE_DEPARTMENTS = {
    "HR",
    "HUMAN RESOURCES",
    "ADMIN",
    "ADMINISTRATION",
    "ACCOUNTING",
    "ACCOUNTS",
    "FINANCE",
    "MANAGEMENT",
}

GENERAL_OFFICE_DEPARTMENTS = {
    "OFFICE",
    "SALES",
    "MARKETING",
}

UNAVAILABLE_EMPLOYMENT_STATUSES = {
    EmployeeStatus.DRAFT,
    EmployeeStatus.INACTIVE,
}


def is_worker_employee(employee: EmployeeProfile, *, include_draft: bool = False) -> bool:
    """Return True only for worker/labour staff (excludes HR/office/accounting roles).

    By default only active employees qualify. Pass include_draft=True for workshop
    dropdowns so ONBOARDING/DRAFT staff awaiting KYC verification can be assigned.
    """
    emp_type = (employee.employment_type or "").strip().upper()
    dept = (employee.department or "").strip().upper()
    desig = (employee.designation or "").strip().upper()
    emp_status = (employee.employment_status or "").strip().upper()

    if emp_status == EmployeeStatus.INACTIVE:
        return False
    if employee.service_technician_profiles.filter(is_active=True).exists():
        return True
    if include_draft:
        if emp_status != EmployeeStatus.DRAFT and not employee.is_active:
            return False
    elif not employee.is_active or emp_status in UNAVAILABLE_EMPLOYMENT_STATUSES:
        return False
    if emp_type in WORKER_EXPLICIT_EMPLOYMENT_TYPES:
        return True
    if dept in STRICT_OFFICE_DEPARTMENTS:
        return False
    if any(kw in desig for kw in NON_WORKER_DESIGNATION_KEYWORDS):
        return False
    if any(kw in desig for kw in WORKER_DESIGNATION_KEYWORDS):
        return True
    if dept in GENERAL_OFFICE_DEPARTMENTS:
        return False
    # Regular or temporary employees outside HR/office departments qualify as workers.
    return emp_type in {EmploymentType.PERMANENT_MONTHLY, EmploymentType.TEMPORARY}


def filter_worker_employees(qs, *, include_draft: bool = False):
    """Return list of worker EmployeeProfile objects excluding HR/office staff."""
    items = list(qs.prefetch_related("service_technician_profiles"))
    return [emp for emp in items if is_worker_employee(emp, include_draft=include_draft)]


WORKER_UNSET = object()


def _next_unique_worker_username(name: str, phone: str) -> str:
    User = get_user_model()
    digits = "".join(ch for ch in (phone or "") if ch.isdigit())[-6:]
    slug = "".join(ch.lower() for ch in (name or "worker") if ch.isalnum())[:12] or "worker"
    base = f"{slug}{digits}" if digits else slug
    candidate = base
    idx = 1
    while User.objects.filter(username__iexact=candidate).exists():
        idx += 1
        candidate = f"{base}{idx}"
    return candidate


@transaction.atomic
def create_or_update_service_worker(
    *,
    technician_id: int | None = None,
    name: str = "",
    phone: str = "",
    alternate_phone: str | None = None,
    role: str = ServiceTechnicianRole.TECHNICIAN,
    engagement_type: str = ServiceTechnicianEngagementType.MONTHLY_LABOUR,
    employee_id: int | None | object = WORKER_UNSET,
    vendor_id: int | None | object = WORKER_UNSET,
    default_labour_rate: Decimal | str | None = None,
    hourly_rate: Decimal | str | None = None,
    daily_rate: Decimal | str | None = None,
    monthly_salary: Decimal | str | None = None,
    project_rate: Decimal | str | None = None,
    is_worker_staff: bool = True,
    address: str | None = None,
    notes: str | None = None,
    is_active: bool = True,
    create_employee_profile: bool = False,
    create_staff_login: bool = False,
    username: str = "",
    temporary_password: str = "",
    actor=None,
) -> tuple[ServiceTechnician, str | None]:
    """Create or update a ServiceTechnician worker and optionally link/create EmployeeProfile + StaffIdentity."""
    User = get_user_model()
    generated_password: str | None = None

    tech = None
    if technician_id is not None:
        tech = ServiceTechnician.objects.select_for_update().select_related(
            "employee__staff_identity__user",
            "staff_user",
            "vendor",
        ).get(pk=technician_id)

    employee = None
    employee_explicitly_cleared = False
    if employee_id is WORKER_UNSET:
        if tech is not None and tech.employee_id is not None:
            employee = tech.employee
    elif employee_id in (None, ""):
        employee_explicitly_cleared = True
    else:
        employee = EmployeeProfile.objects.select_related("staff_identity__user").get(pk=int(employee_id))

    vendor = None
    if vendor_id is WORKER_UNSET:
        if tech is not None and tech.vendor_id is not None and engagement_type == ServiceTechnicianEngagementType.VENDOR_PARTNER:
            vendor = tech.vendor
    elif vendor_id not in (None, ""):
        vendor = Vendor.objects.get(pk=int(vendor_id))

    resolved_name = (name or (employee.name if employee else "") or (vendor.name if vendor else "") or (tech.name if tech else "")).strip()
    resolved_phone = (phone or (employee.phone if employee else "") or (vendor.phone or vendor.whatsapp if vendor else "") or (tech.phone if tech else "")).strip()
    if not resolved_name or not resolved_phone:
        raise ValueError("Worker name and phone number are required.")

    eng_norm = (engagement_type or (tech.engagement_type if tech else ServiceTechnicianEngagementType.MONTHLY_LABOUR)).strip().upper()
    if eng_norm not in ServiceTechnicianEngagementType.values:
        eng_norm = ServiceTechnicianEngagementType.CONTRACTOR

    if eng_norm == ServiceTechnicianEngagementType.VENDOR_PARTNER and create_staff_login:
        raise ValueError("3rd-party vendors do not use internal worker Staff Portal logins.")

    # Prevent duplicate ServiceTechnician rows when creating against an existing employee or phone
    if tech is None:
        existing_tech = None
        if employee is not None:
            existing_tech = ServiceTechnician.objects.select_for_update().select_related(
                "employee__staff_identity__user",
                "staff_user",
            ).filter(employee=employee).first()
        if existing_tech is None:
            existing_tech = ServiceTechnician.objects.select_for_update().select_related(
                "employee__staff_identity__user",
                "staff_user",
            ).filter(phone=resolved_phone).first()
        if existing_tech is not None:
            tech = existing_tech
            if employee is None and not employee_explicitly_cleared and existing_tech.employee_id is not None:
                employee = existing_tech.employee

    role_norm = (role or (tech.role if tech else ServiceTechnicianRole.TECHNICIAN)).strip().upper()
    if role_norm not in ServiceTechnicianRole.values:
        role_norm = ServiceTechnicianRole.OTHER

    h_rate = _money(hourly_rate if hourly_rate not in (None, "") else (tech.hourly_rate if tech else (employee.hourly_wage_rate if employee else 0)))
    d_rate = _money(daily_rate if daily_rate not in (None, "") else (tech.daily_rate if tech else (employee.daily_wage_rate if employee else 0)))
    m_sal = _money(monthly_salary if monthly_salary not in (None, "") else (tech.monthly_salary if tech else (employee.base_salary if employee else 0)))
    p_rate = _money(project_rate if project_rate not in (None, "") else (tech.project_rate if tech else (employee.piece_rate_amount if employee else 0)))
    def_rate = _money(
        default_labour_rate
        if default_labour_rate not in (None, "")
        else (
            (tech.default_labour_rate if tech else MONEY_ZERO)
            or p_rate
            or d_rate
            or h_rate
        )
    )
    for r_label, r_val in (
        ("default_labour_rate", def_rate),
        ("hourly_rate", h_rate),
        ("daily_rate", d_rate),
        ("monthly_salary", m_sal),
        ("project_rate", p_rate),
    ):
        if r_val < MONEY_ZERO:
            raise ValueError(f"{r_label} cannot be negative.")

    if (create_employee_profile or create_staff_login) and employee is None and eng_norm != ServiceTechnicianEngagementType.VENDOR_PARTNER:
        existing_by_phone = EmployeeProfile.objects.select_related("staff_identity__user").filter(phone=resolved_phone).first()
        if existing_by_phone is not None:
            employee = existing_by_phone
        else:
            employee = EmployeeProfile.objects.create(
                name=resolved_name,
                phone=resolved_phone,
                designation=ServiceTechnicianRole(role_norm).label,
                department="WORKSHOP",
                joining_date=timezone.localdate(),
                employment_status=EmployeeStatus.ACTIVE if is_active else EmployeeStatus.INACTIVE,
                employment_type=map_engagement_to_employment_type(eng_norm),
                is_active=is_active,
                base_salary=m_sal if m_sal > MONEY_ZERO else None,
                daily_wage_rate=d_rate if d_rate > MONEY_ZERO else None,
                hourly_wage_rate=h_rate if h_rate > MONEY_ZERO else None,
                piece_rate_amount=p_rate if p_rate > MONEY_ZERO else None,
                piece_rate_unit_label="Per Service Job" if p_rate > MONEY_ZERO else "",
                payroll_eligible=eng_norm in {
                    ServiceTechnicianEngagementType.MONTHLY_LABOUR,
                    ServiceTechnicianEngagementType.IN_HOUSE,
                    ServiceTechnicianEngagementType.HOURLY_WAGE,
                    ServiceTechnicianEngagementType.DAILY_WAGE,
                    ServiceTechnicianEngagementType.PROJECT_WORK,
                },
                address=(address or "").strip(),
                notes=(notes or "").strip(),
            )

    staff_user = None
    identity = None
    if employee is not None:
        identity = getattr(employee, "staff_identity", None)
        if identity is not None and identity.user_id:
            staff_user = identity.user
        # Sync updated profile metadata & pay rates back to linked worker profile
        emp_updates = []
        if tech is not None and resolved_name and employee.name != resolved_name:
            employee.name = resolved_name
            emp_updates.append("name")
        if tech is not None and resolved_phone and employee.phone != resolved_phone:
            if not EmployeeProfile.objects.exclude(pk=employee.id).filter(phone=resolved_phone).exists():
                employee.phone = resolved_phone
                emp_updates.append("phone")
        if eng_norm != ServiceTechnicianEngagementType.VENDOR_PARTNER:
            mapped_emp_type = map_engagement_to_employment_type(eng_norm)
            if tech is not None and employee.employment_type != mapped_emp_type:
                employee.employment_type = mapped_emp_type
                emp_updates.append("employment_type")
        if tech is not None and employee.is_active != is_active:
            employee.is_active = is_active
            employee.employment_status = EmployeeStatus.ACTIVE if is_active else EmployeeStatus.INACTIVE
            emp_updates.extend(["is_active", "employment_status"])
        if hourly_rate not in (None, "") and h_rate > MONEY_ZERO and employee.hourly_wage_rate != h_rate:
            employee.hourly_wage_rate = h_rate
            emp_updates.append("hourly_wage_rate")
        if daily_rate not in (None, "") and d_rate > MONEY_ZERO and employee.daily_wage_rate != d_rate:
            employee.daily_wage_rate = d_rate
            emp_updates.append("daily_wage_rate")
        if monthly_salary not in (None, "") and m_sal > MONEY_ZERO and employee.base_salary != m_sal:
            employee.base_salary = m_sal
            emp_updates.append("base_salary")
        if project_rate not in (None, "") and p_rate > MONEY_ZERO and employee.piece_rate_amount != p_rate:
            employee.piece_rate_amount = p_rate
            emp_updates.append("piece_rate_amount")
        if emp_updates:
            employee.save(update_fields=[*dict.fromkeys(emp_updates), "updated_at"])

    if create_staff_login and employee is not None:
        if staff_user is not None:
            if identity is not None and not identity.login_enabled:
                identity.login_enabled = True
                identity.save(update_fields=["login_enabled", "updated_at"])
            user_updates = []
            if not staff_user.is_active and is_active:
                staff_user.is_active = True
                user_updates.append("is_active")
            if (temporary_password or "").strip():
                generated_password = temporary_password.strip()
                staff_user.set_password(generated_password)
                user_updates.append("password")
                if identity is not None:
                    identity.temporary_password_last_set_at = timezone.now()
                    identity.save(update_fields=["temporary_password_last_set_at", "updated_at"])
            if user_updates:
                staff_user.save(update_fields=[*user_updates, "updated_at"])
        else:
            existing_user = User.objects.filter(phone=resolved_phone).first()
            if existing_user is not None:
                if existing_user.role != UserRole.STAFF:
                    raise ValueError(
                        f"Phone {resolved_phone} already belongs to a non-staff user ({existing_user.role})."
                    )
                staff_user = existing_user
                if (temporary_password or "").strip():
                    generated_password = temporary_password.strip()
                    staff_user.set_password(generated_password)
                    staff_user.save(update_fields=["password", "updated_at"])
            else:
                resolved_username = (username or "").strip() or _next_unique_worker_username(resolved_name, resolved_phone)
                if User.objects.filter(username__iexact=resolved_username).exists():
                    raise ValueError(f"Username '{resolved_username}' already exists.")
                generated_password = (temporary_password or "").strip() or get_random_string(length=10)
                staff_user = User.objects.create_user(
                    username=resolved_username,
                    password=generated_password,
                    phone=resolved_phone,
                    first_name=resolved_name[:150],
                    role=UserRole.STAFF,
                    is_active=is_active,
                    is_staff=False,
                    is_superuser=False,
                )
            if not hasattr(staff_user, "staff_identity") and not StaffIdentity.objects.filter(employee=employee).exists():
                StaffIdentity.objects.create(
                    user=staff_user,
                    employee=employee,
                    login_enabled=True,
                    temporary_password_last_set_at=timezone.now() if generated_password else None,
                    created_by=actor,
                )

    worker_flag = is_worker_staff if eng_norm != ServiceTechnicianEngagementType.VENDOR_PARTNER else False

    if tech is None:
        tech = ServiceTechnician.objects.create(
            name=resolved_name,
            phone=resolved_phone,
            alternate_phone=(alternate_phone or "").strip(),
            role=role_norm,
            engagement_type=eng_norm,
            employee=employee,
            staff_user=staff_user,
            vendor=vendor,
            default_labour_rate=def_rate,
            hourly_rate=h_rate,
            daily_rate=d_rate,
            monthly_salary=m_sal,
            project_rate=p_rate,
            is_worker_staff=worker_flag,
            address=(address or "").strip(),
            notes=(notes or "").strip(),
            is_active=is_active,
        )
    else:
        tech.name = resolved_name
        tech.phone = resolved_phone
        if alternate_phone is not None:
            tech.alternate_phone = (alternate_phone or "").strip()
        tech.role = role_norm
        tech.engagement_type = eng_norm
        tech.employee = None if employee_explicitly_cleared else employee
        tech.staff_user = None if employee_explicitly_cleared else (staff_user or tech.staff_user)
        tech.vendor = vendor
        tech.default_labour_rate = def_rate
        tech.hourly_rate = h_rate
        tech.daily_rate = d_rate
        tech.monthly_salary = m_sal
        tech.project_rate = p_rate
        tech.is_worker_staff = worker_flag
        if address is not None:
            tech.address = (address or "").strip()
        if notes is not None:
            tech.notes = (notes or "").strip()
        tech.is_active = is_active
        tech.save()

    return tech, generated_password


@transaction.atomic
def sync_worker_employees_to_service_workers() -> dict[str, int]:
    """Idempotently sync active worker EmployeeProfiles and their StaffIdentity accounts into ServiceTechnician."""
    workers = filter_worker_employees(
        EmployeeProfile.objects.select_related("staff_identity__user")
        .filter(is_active=True)
        .order_by("name", "id")
    )
    created_count = 0
    updated_count = 0
    for emp in workers:
        if not (emp.phone or "").strip():
            continue
        identity = getattr(emp, "staff_identity", None)
        staff_user = identity.user if identity and identity.user_id else None
        eng_type = map_employment_type_to_engagement(emp.employment_type)
        role_guess = _infer_role_from_designation(emp.designation)
        h_rate = _money(emp.hourly_wage_rate)
        d_rate = _money(emp.daily_wage_rate)
        m_sal = _money(emp.base_salary)
        p_rate = _money(emp.piece_rate_amount)
        def_rate = p_rate or d_rate or h_rate or MONEY_ZERO

        tech = ServiceTechnician.objects.filter(employee=emp).first()
        if tech is None:
            tech = ServiceTechnician.objects.filter(phone=emp.phone.strip(), employee__isnull=True).first()
        if tech is None:
            ServiceTechnician.objects.create(
                name=emp.name.strip(),
                phone=emp.phone.strip(),
                role=role_guess,
                engagement_type=eng_type,
                employee=emp,
                staff_user=staff_user,
                default_labour_rate=def_rate,
                hourly_rate=h_rate,
                daily_rate=d_rate,
                monthly_salary=m_sal,
                project_rate=p_rate,
                is_worker_staff=True,
                address=emp.address or "",
                notes=f"Synced from Worker Profile {emp.employee_code}".strip(),
                is_active=emp.is_active,
            )
            created_count += 1
        else:
            changed = False
            if tech.employee_id != emp.id:
                tech.employee = emp
                changed = True
            if staff_user and tech.staff_user_id != staff_user.id:
                tech.staff_user = staff_user
                changed = True
            if tech.engagement_type == ServiceTechnicianEngagementType.IN_HOUSE and eng_type != tech.engagement_type:
                tech.engagement_type = eng_type
                changed = True
            if tech.hourly_rate == MONEY_ZERO and h_rate > MONEY_ZERO:
                tech.hourly_rate = h_rate
                changed = True
            if tech.daily_rate == MONEY_ZERO and d_rate > MONEY_ZERO:
                tech.daily_rate = d_rate
                changed = True
            if tech.monthly_salary == MONEY_ZERO and m_sal > MONEY_ZERO:
                tech.monthly_salary = m_sal
                changed = True
            if tech.project_rate == MONEY_ZERO and p_rate > MONEY_ZERO:
                tech.project_rate = p_rate
                changed = True
            if tech.default_labour_rate == MONEY_ZERO and def_rate > MONEY_ZERO:
                tech.default_labour_rate = def_rate
                changed = True
            if changed:
                tech.save()
                updated_count += 1

    return {
        "created": created_count,
        "updated": updated_count,
        "total_workers": len(workers),
    }
