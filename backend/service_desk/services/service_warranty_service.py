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

from django.db import transaction
from django.utils import timezone

from accounting.models import (
    AccountingPostingProfile,
    ChartOfAccount,
    ChartOfAccountType,
    FinanceAccount,
    FinanceAccountCoaMapping,
    JournalEntryType,
)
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
    LabourPayoutStatus,
    MONEY_ZERO,
    ServiceDeskCaseStatus,
    ServiceDeskCaseType,
    ServiceDeskWarrantyStatus,
    ServicePaymentStatus,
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
        else:
            raw_charge = row.get("unit_charge")
            if raw_charge in (None, "") and catalog_item is not None:
                unit_charge = _money(catalog_item.standard_price)
            else:
                unit_charge = _money(raw_charge)
            if unit_charge < MONEY_ZERO:
                raise ValueError("Service unit charge cannot be negative.")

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

    req = ServiceWarrantyRequest(
        service_mode=service_mode,
        status=req_status,
        service_category=service_category,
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
    technician_id: int | None = None,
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
        raise ValueError("Cannot assign a technician to a cancelled service request.")
    technician = None
    if technician_id:
        technician = ServiceTechnician.objects.get(pk=technician_id)
        person_name = (person_name or technician.name).strip()
        person_phone = (person_phone or technician.phone).strip()
        person_role = person_role or technician.role
        if technician_labour_cost in (None, ""):
            technician_labour_cost = technician.default_labour_rate
    else:
        person_name = (person_name or "").strip()
        person_phone = (person_phone or "").strip()

    if not person_name or not person_phone:
        raise ValueError("Technician/provider name and phone number are required.")

    if person_role not in ServiceTechnicianRole.values:
        person_role = ServiceTechnicianRole.OTHER
    if engagement_type not in ServiceTechnicianEngagementType.values:
        engagement_type = ServiceTechnicianEngagementType.CONTRACTOR

    if technician is None and save_to_directory:
        technician = ServiceTechnician.objects.create(
            name=person_name,
            phone=person_phone,
            role=person_role,
            engagement_type=engagement_type,
            default_labour_rate=_money(technician_labour_cost),
            notes=labour_details,
        )

    req.technician = technician
    req.assigned_person_name = person_name
    req.assigned_person_phone = person_phone
    req.assigned_person_role = person_role
    req.assigned_person_labour_details = (labour_details or "").strip()
    if scheduled_date is not None:
        req.scheduled_date = scheduled_date
    if technician_labour_cost not in (None, ""):
        cost = _money(technician_labour_cost)
        if cost < MONEY_ZERO:
            raise ValueError("Technician labour cost cannot be negative.")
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
        note=f"Assigned {person_name} ({person_role}) · {person_phone}. Labour fee ₹{req.technician_labour_cost}.",
        payload={
            "technician_id": technician.id if technician else None,
            "assigned_person_name": req.assigned_person_name,
            "assigned_person_phone": req.assigned_person_phone,
            "assigned_person_role": req.assigned_person_role,
            "technician_labour_cost": str(req.technician_labour_cost),
            "scheduled_date": req.scheduled_date.isoformat() if req.scheduled_date else None,
        },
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
