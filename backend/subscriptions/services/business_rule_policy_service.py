from __future__ import annotations
from django.utils import timezone

from typing import Any

from django.core.exceptions import ValidationError
from django.db import transaction

from accounting.models import BusinessTaxRegistrationMode
from accounting.services.tax_profile_service import build_tax_profile_snapshot, get_active_business_tax_profile
from subscriptions.models_business_setup import (
    BenefitFundingSource,
    BusinessRulePolicy,
    LegalRiskStatus,
)


def get_or_create_active_business_rule_policy() -> BusinessRulePolicy:
    active = BusinessRulePolicy.get_current()
    if active is not None:
        return active
    return BusinessRulePolicy.objects.create(
        name="Default legal controls",
        is_active=True,
        notes="Seeded default controls: public waiver launch blocked until advocate/CA approval.",
    )


def _invoice_mode_for_tax_mode(tax_mode: str) -> str:
    if tax_mode in {BusinessTaxRegistrationMode.GST_REGULAR, BusinessTaxRegistrationMode.GST_COMPOSITION}:
        return "GST_TAX_INVOICE"
    return "NON_GST_BILL"


def business_rule_policy_payload(policy: BusinessRulePolicy | None = None) -> dict[str, Any]:
    policy = policy or get_or_create_active_business_rule_policy()
    tax_profile = get_active_business_tax_profile()
    tax_snapshot = build_tax_profile_snapshot()
    gst_status = (tax_profile.mode or BusinessTaxRegistrationMode.GST_UNREGISTERED).strip().upper()
    invoice_mode = _invoice_mode_for_tax_mode(gst_status)
    waiver_public_launch_blocked = policy.risk_status != LegalRiskStatus.APPROVED_FOR_PUBLIC_LAUNCH
    gst_registered = gst_status in {
        BusinessTaxRegistrationMode.GST_REGULAR,
        BusinessTaxRegistrationMode.GST_COMPOSITION,
    }

    blockers: list[str] = []
    warnings: list[str] = []

    if policy.funding_source == BenefitFundingSource.CUSTOMER_POOL_BLOCKED:
        blockers.append("Customer-pool funding is blocked for SFEMI classification.")
    if waiver_public_launch_blocked:
        blockers.append("SFEMI monthly promotional benefit public launch is blocked until advocate/CA approval is recorded.")
    if not policy.partner_receipt_admin_approval_required:
        blockers.append("Partner receipt finalization must require admin approval.")
    if not policy.kyc_masking_required:
        blockers.append("KYC masking must remain enabled for customer, partner, vendor, and staff document APIs.")
    if not policy.deposit_refund_requires_inspection:
        blockers.append("Deposit refund closure must require approved return inspection.")
    if (policy.rent_enabled or policy.lease_enabled) and not policy.rent_lease_kyc_and_premises_required:
        blockers.append("Rent/Lease activation must require verified KYC and premises proof.")
    if policy.late_payment_charge_enabled and not policy.late_payment_charge_configured:
        blockers.append("Late payment charge cannot be enabled until the charge policy is configured.")

    if not gst_registered:
        warnings.append("GST unregistered: GST tax invoices, credit notes, debit notes, and ITC wording are disabled. Non-GST bills are in use.")
        warnings.append("HSN/SAC can be maintained as internal readiness data only; do not show tax charged.")
    if policy.risk_status in {LegalRiskStatus.DRAFT, LegalRiskStatus.CA_REVIEW_REQUIRED, LegalRiskStatus.ADVOCATE_REVIEW_REQUIRED}:
        warnings.append("Legal/CA review is still required before public launch wording is used.")
    if not policy.late_payment_charge_enabled:
        warnings.append("Late payment charges are disabled until an approved policy is configured.")

    active_business_lines = [
        line
        for line, enabled in (
            ("SFEMI_ADVANCE_EMI", policy.sfemi_enabled),
            ("DIRECT_SALE", policy.direct_sale_enabled),
            ("RENT", policy.rent_enabled),
            ("LEASE", policy.lease_enabled),
        )
        if enabled
    ]

    return {
        "policy": {
            "id": policy.id,
            "name": policy.name,
            "is_active": policy.is_active,
            "plan_type": policy.plan_type,
            "benefit_type": policy.benefit_type,
            "selection_method": policy.selection_method,
            "funding_source": policy.funding_source,
            "risk_status": policy.risk_status,
            "refund_sla_working_days": policy.refund_sla_working_days,
            "late_payment_charge_enabled": policy.late_payment_charge_enabled,
            "late_payment_charge_configured": policy.late_payment_charge_configured,
            "late_payment_charge_label": policy.late_payment_charge_label,
            "partner_receipt_admin_approval_required": policy.partner_receipt_admin_approval_required,
            "kyc_masking_required": policy.kyc_masking_required,
            "deposit_refund_requires_inspection": policy.deposit_refund_requires_inspection,
            "gst_documents_require_hsn_sac": policy.gst_documents_require_hsn_sac,
            "non_gst_document_labels": policy.non_gst_document_labels,
            "sfemi_enabled": policy.sfemi_enabled,
            "direct_sale_enabled": policy.direct_sale_enabled,
            "rent_enabled": policy.rent_enabled,
            "lease_enabled": policy.lease_enabled,
            "rent_min_security_deposit_percent": str(policy.rent_min_security_deposit_percent),
            "rent_max_security_deposit_percent": str(policy.rent_max_security_deposit_percent),
            "rent_default_security_deposit_percent": str(policy.rent_default_security_deposit_percent),
            "rent_default_monthly_yield_percent": str(policy.rent_default_monthly_yield_percent),
            "rent_min_tenure_months": policy.rent_min_tenure_months,
            "lease_min_tenure_months": policy.lease_min_tenure_months,
            "lease_max_tenure_months": policy.lease_max_tenure_months,
            "rent_lease_grace_period_days": policy.rent_lease_grace_period_days,
            "rent_lease_arrears_cutoff_days": policy.rent_lease_arrears_cutoff_days,
            "rent_lease_closure_notice_days": policy.rent_lease_closure_notice_days,
            "deposit_refund_min_working_days": policy.deposit_refund_min_working_days,
            "deposit_refund_max_working_days": policy.deposit_refund_max_working_days,
            "lease_buyout_allowed": policy.lease_buyout_allowed,
            "rent_lease_subletting_prohibited": policy.rent_lease_subletting_prohibited,
            "rent_lease_kyc_and_premises_required": policy.rent_lease_kyc_and_premises_required,
            "direct_sale_quotation_validity_days": policy.direct_sale_quotation_validity_days,
            "direct_sale_return_window_days": policy.direct_sale_return_window_days,
            "sfemi_advance_delivery_min_percent": str(policy.sfemi_advance_delivery_min_percent),
            "sfemi_advance_delivery_max_percent": str(policy.sfemi_advance_delivery_max_percent),
            "sfemi_default_repossession_days": policy.sfemi_default_repossession_days,
            "grace_days": policy.grace_days,
            "late_fee_type": policy.late_fee_type,
            "late_fee_value": str(policy.late_fee_value),
            "max_penalty_cap": str(policy.max_penalty_cap) if policy.max_penalty_cap is not None else None,
            "einvoice_enabled": policy.einvoice_enabled,
            "eway_bill_enabled": policy.eway_bill_enabled,
            "eway_bill_threshold_amount": str(policy.eway_bill_threshold_amount),
            "gsp_provider_name": policy.gsp_provider_name,
            "auto_delivery_charge_enabled": policy.auto_delivery_charge_enabled,
            "free_delivery_radius_km": policy.free_delivery_radius_km,
            "delivery_fee_per_km": str(policy.delivery_fee_per_km),
            "damage_deduction_matrix_notes": policy.damage_deduction_matrix_notes,
            "gst_bank_account_label": policy.gst_bank_account_label,
            "non_gst_bank_account_label": policy.non_gst_bank_account_label,
            "show_secondary_bank_on_pdf": policy.show_secondary_bank_on_pdf,
            "holiday_calendar": policy.holiday_calendar or [],
            "shift_reminders_on_holidays": policy.shift_reminders_on_holidays,
            "effective_from": policy.effective_from,
            "updated_by_username": policy.updated_by.username if policy.updated_by_id else "",
            "notes": policy.notes,
            "created_at": policy.created_at,
            "updated_at": policy.updated_at,
        },
        "policy_history": [
            {
                "id": h.id,
                "risk_status": h.risk_status,
                "effective_from": h.effective_from,
                "effective_to": h.effective_to,
                "is_active": h.is_active,
                "updated_by_username": h.updated_by.username if h.updated_by_id else "",
                "notes": (h.notes or "")[:200],
            }
            for h in BusinessRulePolicy.objects.select_related("updated_by").order_by("-effective_from", "-id")[:10]
        ],
        "tax_profile": tax_snapshot,
        "derived": {
            "gst_status": gst_status,
            "invoice_mode": invoice_mode,
            "tax_invoice_enabled": gst_registered,
            "gst_credit_note_enabled": gst_registered,
            "gst_debit_note_enabled": gst_registered,
            "gst_collection_enabled": gst_registered,
            "receipt_voucher_enabled": gst_registered,
            "refund_voucher_enabled": gst_registered,
            "waiver_public_launch_blocked": waiver_public_launch_blocked,
            "partner_final_receipt_blocked_until_admin_approval": policy.partner_receipt_admin_approval_required,
            "deposit_refund_blocked_until_inspection": policy.deposit_refund_requires_inspection,
            "late_payment_charge_application_enabled": policy.late_payment_charge_enabled and policy.late_payment_charge_configured,
            "active_business_lines": active_business_lines,
            "rent_lease_rules": {
                "rent_enabled": policy.rent_enabled,
                "lease_enabled": policy.lease_enabled,
                "security_deposit_percent_range": f"{policy.rent_min_security_deposit_percent}%–{policy.rent_max_security_deposit_percent}%",
                "default_security_deposit_percent": str(policy.rent_default_security_deposit_percent),
                "default_monthly_yield_percent": str(policy.rent_default_monthly_yield_percent),
                "rent_min_tenure_months": policy.rent_min_tenure_months,
                "lease_tenure_months_range": f"{policy.lease_min_tenure_months}–{policy.lease_max_tenure_months}",
                "grace_period_days": policy.rent_lease_grace_period_days,
                "arrears_cutoff_days": policy.rent_lease_arrears_cutoff_days,
                "closure_notice_days": policy.rent_lease_closure_notice_days,
                "deposit_refund_timeline_days": f"{policy.deposit_refund_min_working_days}–{policy.deposit_refund_max_working_days} working days",
                "return_inspection_required": policy.deposit_refund_requires_inspection,
                "buyout_allowed": policy.lease_buyout_allowed,
                "subletting_prohibited": policy.rent_lease_subletting_prohibited,
                "kyc_and_premises_required": policy.rent_lease_kyc_and_premises_required,
            },
            "document_labels": policy.non_gst_document_labels if not gst_registered else [
                "Tax Invoice",
                "Receipt Voucher",
                "Refund Voucher",
                "GST Credit Note",
                "GST Debit Note",
                "Bill of Supply",
            ],
        },
        "status": "BLOCKED" if blockers else ("NEEDS_REVIEW" if warnings else "READY"),
        "blockers": blockers,
        "warnings": warnings,
    }


def is_waiver_launch_permitted() -> bool:
    """Return True only when the active policy has advocate/CA approval for public draw."""
    policy = BusinessRulePolicy.get_current()
    if policy is None:
        return False
    return policy.risk_status == LegalRiskStatus.APPROVED_FOR_PUBLIC_LAUNCH


def assert_waiver_launch_permitted() -> None:
    """Raise ValidationError if waiver public launch is not yet approved."""
    if not is_waiver_launch_permitted():
        policy = BusinessRulePolicy.get_current()
        status = policy.risk_status if policy else "NONE"
        raise ValidationError(
            f"SFEMI monthly promotional benefit public launch is blocked (current status: {status}). "
            "An advocate or CA must approve the scheme classification before benefit events can be executed. "
            "Go to Admin → Settings → Legal & GST Controls and set Waiver launch status to "
            "'Approved for Public Launch'."
        )


def is_late_payment_charge_active() -> bool:
    """Return True when both configured and enabled flags are set on the active policy."""
    policy = BusinessRulePolicy.get_current()
    if policy is None:
        return False
    return bool(policy.late_payment_charge_configured and policy.late_payment_charge_enabled)


def get_late_payment_charge_label() -> str:
    """Return the approved charge label from the active policy (default: 'Late Payment Charge')."""
    policy = BusinessRulePolicy.get_current()
    if policy is None:
        return "Late Payment Charge"
    return (policy.late_payment_charge_label or "Late Payment Charge").strip()


@transaction.atomic
def update_active_business_rule_policy(*, payload: dict[str, Any], performed_by=None) -> BusinessRulePolicy:
    now = timezone.now()
    old_policy = BusinessRulePolicy.objects.select_for_update(of=("self",)).filter(is_active=True).order_by("-effective_from", "-id").first()
    
    if old_policy:
        old_policy.is_active = False
        old_policy.effective_to = now
        old_policy.save()

    new_policy = BusinessRulePolicy(name="Default legal controls", is_active=True, effective_from=now)
    if old_policy:
        # copy fields
        for field in [f.name for f in BusinessRulePolicy._meta.get_fields() if f.concrete and not f.auto_created and f.name not in ["id", "is_active", "effective_from", "effective_to", "created_at", "updated_at", "created_by", "updated_by"]]:
            setattr(new_policy, field, getattr(old_policy, field))

    editable_fields = {
        "name",
        "plan_type",
        "benefit_type",
        "selection_method",
        "funding_source",
        "risk_status",
        "refund_sla_working_days",
        "late_payment_charge_enabled",
        "late_payment_charge_configured",
        "late_payment_charge_label",
        "partner_receipt_admin_approval_required",
        "kyc_masking_required",
        "deposit_refund_requires_inspection",
        "gst_documents_require_hsn_sac",
        "non_gst_document_labels",
        "sfemi_enabled",
        "direct_sale_enabled",
        "rent_enabled",
        "lease_enabled",
        "rent_min_security_deposit_percent",
        "rent_max_security_deposit_percent",
        "rent_default_security_deposit_percent",
        "rent_default_monthly_yield_percent",
        "rent_min_tenure_months",
        "lease_min_tenure_months",
        "lease_max_tenure_months",
        "rent_lease_grace_period_days",
        "rent_lease_arrears_cutoff_days",
        "rent_lease_closure_notice_days",
        "deposit_refund_min_working_days",
        "deposit_refund_max_working_days",
        "lease_buyout_allowed",
        "rent_lease_subletting_prohibited",
        "rent_lease_kyc_and_premises_required",
        "direct_sale_quotation_validity_days",
        "direct_sale_return_window_days",
        "sfemi_advance_delivery_min_percent",
        "sfemi_advance_delivery_max_percent",
        "sfemi_default_repossession_days",
        "grace_days",
        "late_fee_type",
        "late_fee_value",
        "max_penalty_cap",
        "einvoice_enabled",
        "eway_bill_enabled",
        "eway_bill_threshold_amount",
        "gsp_provider_name",
        "auto_delivery_charge_enabled",
        "free_delivery_radius_km",
        "delivery_fee_per_km",
        "damage_deduction_matrix_notes",
        "gst_bank_account_label",
        "non_gst_bank_account_label",
        "show_secondary_bank_on_pdf",
        "holiday_calendar",
        "shift_reminders_on_holidays",
        "notes",
    }
    for field in editable_fields:
        if field in payload:
            setattr(new_policy, field, payload[field])
            
    new_policy.updated_by = performed_by
    new_policy.created_by = performed_by
    new_policy.save()
    return new_policy
