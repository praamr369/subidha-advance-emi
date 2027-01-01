from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal, ROUND_HALF_UP

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from accounting.services.non_gst_document_service import build_non_gst_snapshot
from subscriptions.models import (
    MONEY_ZERO,
    AuditLog,
    ContractItem,
    ContractRefundStatus,
    ContractReturnConditionStatus,
    LeaseSubscriptionProfile,
    PlanType,
    RentLeaseDemandStatus,
    RentSubscriptionProfile,
    Subscription,
    SubscriptionStatus,
    q2,
)
from subscriptions.services.audit_service import log_audit


@dataclass(frozen=True)
class DepositBreakdown:
    percent: Decimal
    amount: Decimal


def calculate_security_deposit(*, contract_value: Decimal, percent: Decimal) -> DepositBreakdown:
    if percent is None:
        raise ValidationError({"security_deposit_percent": "Security deposit percent is required."})

    normalized = Decimal(str(percent)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if normalized < Decimal("20.00") or normalized > Decimal("30.00"):
        raise ValidationError({"security_deposit_percent": "Security deposit percent must be between 20 and 30."})

    contract_value_q = q2(Decimal(str(contract_value or MONEY_ZERO)))
    amount = q2(contract_value_q * normalized / Decimal("100.00"))
    return DepositBreakdown(percent=normalized, amount=amount)


def get_rent_lease_policy_summary(*, overstay_days_basis: int = 30) -> dict:
    """Return canonical Rent/Lease policy values from BusinessRulePolicy + DAMAGE_DEDUCTION_PERCENT."""
    from subscriptions.enums import DAMAGE_DEDUCTION_PERCENT, DamageGrade

    business_name = "SUBIDHA CORE"
    min_dep = "20.00"
    max_dep = "30.00"
    grace_days = 5
    arrears_days = 45
    notice_days = 30
    refund_min = 7
    refund_max = 15
    subletting_prohibited = True
    kyc_required = True
    damage_matrix_notes = ""

    try:
        from business_setup.models import BusinessProfile, BusinessRulePolicy

        bp = BusinessProfile.get_current()
        if bp:
            business_name = (bp.trade_name or bp.legal_name or business_name).strip()
        policy = BusinessRulePolicy.get_current()
        if policy:
            min_dep = f"{Decimal(str(policy.rent_min_security_deposit_percent or Decimal('20.00'))):.2f}"
            max_dep = f"{Decimal(str(policy.rent_max_security_deposit_percent or Decimal('30.00'))):.2f}"
            grace_days = int(policy.rent_lease_grace_period_days or 5)
            arrears_days = int(policy.rent_lease_arrears_cutoff_days or 45)
            notice_days = int(policy.rent_lease_closure_notice_days or 30)
            refund_min = int(policy.deposit_refund_min_working_days or 7)
            refund_max = int(policy.deposit_refund_max_working_days or 15)
            subletting_prohibited = bool(policy.rent_lease_subletting_prohibited)
            kyc_required = bool(policy.rent_lease_kyc_and_premises_required)
            damage_matrix_notes = (policy.damage_deduction_matrix_notes or "").strip()
    except Exception:
        pass

    basis = max(1, min(31, int(overstay_days_basis or 30)))
    damage_grades = [
        {
            "grade": grade.value,
            "label": grade.label,
            "deduction_percent": str(DAMAGE_DEDUCTION_PERCENT.get(grade, Decimal("0"))),
        }
        for grade in DamageGrade
    ]
    return {
        "business_name": business_name,
        "security_deposit_min_percent": min_dep,
        "security_deposit_max_percent": max_dep,
        "security_deposit_range_label": f"{min_dep}%–{max_dep}%",
        "grace_period_days": grace_days,
        "arrears_cutoff_days": arrears_days,
        "closure_notice_days": notice_days,
        "refund_min_working_days": refund_min,
        "refund_max_working_days": refund_max,
        "refund_window_label": f"{refund_min}–{refund_max} working days",
        "overstay_days_basis": basis,
        "minimum_rental_policy": "Minimum 1-month rental charge applies once furniture is handed over, including short-term returns (1 day, 2 days, or 1 week).",
        "subletting_prohibited": subletting_prohibited,
        "kyc_and_premises_required": kyc_required,
        "damage_grades": damage_grades,
        "damage_deduction_matrix_notes": damage_matrix_notes,
    }


def _build_contract_policy_clauses(
    *,
    plan_type: str,
    policy: dict,
    dates: dict | None = None,
    items: list[dict] | None = None,
) -> list[dict[str, str]]:
    plan_label = "Lease" if str(plan_type).upper() == "LEASE" else "Rent"
    basis = int(policy.get("overstay_days_basis") or 30)
    dates = dates or {}

    def _d(key: str) -> str:
        val = dates.get(key)
        return str(val) if val else "To be recorded"

    grades_summary = ", ".join(
        f"{g['grade']}: {g['deduction_percent']}%"
        for g in (policy.get("damage_grades") or [])
    ) or "GOOD: 0%, MINOR: 10%, MAJOR: 25%, SEVERE: 50%"

    clauses = [
        {
            "title": "1. Contract Dates & Billing Schedule",
            "text": (
                f"Rent/Lease Start Date: {_d('rent_start_date')}; "
                f"Collection Start Date (1st monthly due): {_d('collection_start_date')}; "
                f"Security Deposit Date: {_d('security_deposit_date')}; "
                f"Product Handover Date: {_d('handover_date')}; "
                f"Contract End / Return Due Date: {_d('expected_return_date')}; "
                f"Actual Return Date: {_d('actual_return_date')}. "
                f"Monthly {plan_label.lower()} grace period: {policy['grace_period_days']} day(s)."
            ),
        },
        {
            "title": "2. Minimum 1-Month Rental Policy",
            "text": (
                "Minimum 1-month rental applies immediately once goods leave the showroom / are handed over. "
                "Even if furniture is returned after 1 day, 2 days, or 1 week, full Month 1 rent remains payable."
            ),
        },
        {
            "title": "3. Security Deposit Policy",
            "text": (
                f"A refundable security deposit ({policy['security_deposit_range_label']} of asset value) is held strictly "
                "as a refundable customer liability (not business income). It may be adjusted only for unpaid rent/lease dues, "
                "overstay daily yield charges, approved return-inspection damage deductions, or recovery/transport costs."
            ),
        },
        {
            "title": "4. Overstay / Holdover Daily Yield Policy",
            "text": (
                f"If any furniture item is retained past the Contract End / Return Due Date ({_d('expected_return_date')}), "
                f"daily overstay charges accrue per unreturned item at the item's daily yield rate "
                f"(monthly yield % divided by {basis} days/month, or the item-specific daily yield % override if set in the schedule). "
                "Charges are deducted directly from the held security deposit as append-only OVERSTAY_CHARGE records; "
                "any balance exceeding the security deposit remains payable by the customer as a shortfall."
            ),
        },
        {
            "title": "5. Return Inspection & Damage Deduction Grades",
            "text": (
                f"All returned items undergo condition inspection (grades: {grades_summary}). "
                "Unpaid rent offsets, overstay charges, damage deductions, and pickup/transport recoveries are recorded separately "
                "with full audit trail."
                + (
                    f" Matrix notes: {policy['damage_deduction_matrix_notes']}"
                    if policy.get("damage_deduction_matrix_notes")
                    else ""
                )
            ),
        },
        {
            "title": "6. Deposit Refund Timeline",
            "text": (
                f"Net refundable security deposit (collected deposit minus recorded deductions, rent offsets, and overstay charges) "
                f"is refunded within {policy['refund_window_label']} after return inspection approval and clearance of dues."
            ),
        },
        {
            "title": "7. Arrears Cutoff & Closure Notice",
            "text": (
                f"Written closure notice of {policy['closure_notice_days']} days applies unless agreed otherwise at approval. "
                f"Arrears exceeding {policy['arrears_cutoff_days']} days trigger return pickup / repossession notice to protect held security deposit."
            ),
        },
        {
            "title": "8. Ownership, Relocation & Subletting",
            "text": (
                "Legal ownership of all furniture assets remains with the business throughout the agreement "
                "(unless an approved lease buyout transfer is executed). "
                + (
                    "Relocation, transfer, or sub-leasing without prior written consent is strictly prohibited."
                    if policy.get("subletting_prohibited", True)
                    else "Any relocation requires prior written notice to the business."
                )
            ),
        },
        {
            "title": "9. Date Amendment Policy",
            "text": (
                "Contract dates (rent start, collection start, security deposit, handover, expected return, and actual return) "
                "and per-item daily yield rates may be amended only by authorized admin with a mandatory recorded reason in the audit trail. "
                "Collected rent/deposit receipts are never overwritten; moving rent start is blocked once rent is collected, and "
                "actual return date is locked after return inspection approval."
            ),
        },
    ]
    return clauses


def build_rent_lease_contract_terms_bundle(subscription: Subscription) -> dict | None:
    """Single canonical backend payload of all dates, policies, item daily yield rates, clauses, overstay history, and date amendments."""
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        return None

    from contracts.services.rent_lease_billing_service import (
        build_deposit_settlement,
        calculate_rent_lease_overstay_preview,
        get_contract_dates_snapshot,
    )

    dates = get_contract_dates_snapshot(subscription) or {}
    overstay_days_basis = int(dates.get("overstay_days_basis") or 30)
    policy = get_rent_lease_policy_summary(overstay_days_basis=overstay_days_basis)
    items = list(dates.get("items") or [])
    clauses = _build_contract_policy_clauses(
        plan_type=subscription.plan_type,
        policy=policy,
        dates=dates,
        items=items,
    )
    overstay_preview = calculate_rent_lease_overstay_preview(subscription=subscription)
    profile = (
        getattr(subscription, "rent_profile", None)
        if subscription.plan_type == PlanType.RENT
        else getattr(subscription, "lease_profile", None)
    )
    custom_snapshot = (getattr(profile, "contract_terms_snapshot", "") or "").strip()

    return {
        "plan_type": subscription.plan_type,
        "dates": {
            "rent_start_date": dates.get("rent_start_date"),
            "collection_start_date": dates.get("collection_start_date"),
            "security_deposit_date": dates.get("security_deposit_date"),
            "security_deposit_due_date": dates.get("security_deposit_due_date"),
            "security_deposit_paid_date": dates.get("security_deposit_paid_date"),
            "handover_date": dates.get("handover_date"),
            "expected_return_date": dates.get("expected_return_date"),
            "contract_end_date": dates.get("contract_end_date"),
            "actual_return_date": dates.get("actual_return_date"),
            "overstay_days_basis": overstay_days_basis,
            "overstay_days": dates.get("overstay_days", 0),
            "is_overstay": bool(dates.get("is_overstay")),
        },
        "policy": policy,
        "items": items,
        "clauses": clauses,
        "custom_terms_snapshot": custom_snapshot,
        "recorded_overstay_deductions": overstay_preview.get("already_charged_transactions") or [],
        "deposit_settlement": build_deposit_settlement(subscription),
        "overstay_summary": {
            "overstay_days": overstay_preview.get("overstay_days", 0),
            "gross_overstay_amount": overstay_preview.get("gross_overstay_amount", "0.00"),
            "already_charged_amount": overstay_preview.get("already_charged_amount", "0.00"),
            "net_chargeable_amount": overstay_preview.get("net_chargeable_amount", "0.00"),
            "deposit_refundable_remaining": overstay_preview.get("deposit_refundable_remaining", "0.00"),
            "customer_shortfall": overstay_preview.get("customer_shortfall", "0.00"),
        },
        "date_amendment_history": dates.get("date_amendment_history") or [],
    }


def _default_terms_snapshot(
    *,
    plan_type: str,
    start_date=None,
    collection_start_date=None,
    deposit_due_date=None,
    handover_date=None,
    expected_return_date=None,
    overstay_days_basis: int = 30,
) -> str:
    today = timezone.localdate().strftime("%d %b %Y")
    policy = get_rent_lease_policy_summary(overstay_days_basis=overstay_days_basis)
    dates_dict = {
        "rent_start_date": start_date.isoformat() if hasattr(start_date, "isoformat") else (str(start_date) if start_date else None),
        "collection_start_date": collection_start_date.isoformat() if hasattr(collection_start_date, "isoformat") else (str(collection_start_date) if collection_start_date else None),
        "security_deposit_date": deposit_due_date.isoformat() if hasattr(deposit_due_date, "isoformat") else (str(deposit_due_date) if deposit_due_date else None),
        "handover_date": handover_date.isoformat() if hasattr(handover_date, "isoformat") else (str(handover_date) if handover_date else None),
        "expected_return_date": expected_return_date.isoformat() if hasattr(expected_return_date, "isoformat") else (str(expected_return_date) if expected_return_date else None),
        "actual_return_date": None,
    }
    clauses = _build_contract_policy_clauses(
        plan_type=plan_type,
        policy=policy,
        dates=dates_dict,
    )
    lines = [
        f"{policy['business_name']}",
        f"Operational {plan_type} contract agreement (generated {today}).",
        "",
        "Key terms, dates & security deposit policies:",
    ]
    for clause in clauses:
        lines.append(f"- {clause['title']}: {clause['text']}")
    lines.append("- This document is governed by backend contract, billing, possession, deposit, and audit records.")
    return "\n".join(lines) + "\n"


def _normalize_contract_items(
    *,
    plan_type: str,
    product=None,
    items: list[dict] | None = None,
    default_monthly_yield_percent: Decimal = Decimal("5.00"),
    default_security_deposit_percent: Decimal = Decimal("20.00"),
) -> list[dict]:
    from products_core.models import Product

    raw_items = list(items or [])
    if not raw_items:
        if not product:
            raise ValidationError({"product": "A product or items list is required."})
        raw_items = [
            {
                "product": product,
                "quantity": 1,
                "unit_base_price": getattr(product, "base_price", None),
                "monthly_yield_percent": default_monthly_yield_percent,
                "security_deposit_percent": default_security_deposit_percent,
            }
        ]

    normalized = []
    for idx, it in enumerate(raw_items, start=1):
        prod = it.get("product")
        if isinstance(prod, (int, str)):
            try:
                prod = Product.objects.get(pk=int(prod))
            except (Product.DoesNotExist, ValueError):
                raise ValidationError({"items": f"Item {idx}: Product not found."})
        elif not prod:
            raise ValidationError({"items": f"Item {idx}: Product is required."})

        is_accessory = bool(it.get("is_accessory", False))
        parent_item_index = it.get("parent_item_index")
        charge_mode = str(it.get("charge_mode") or "").strip().upper()

        if not is_accessory:
            from contracts.services.subscription_service import assert_standalone_contract_product_allowed
            assert_standalone_contract_product_allowed(prod)
            if plan_type == PlanType.RENT and not getattr(prod, "is_rent_enabled", False):
                raise ValidationError(
                    {"items": f"Product '{getattr(prod, 'name', prod)}' is not enabled for RENT contracts."}
                )
            elif plan_type == PlanType.LEASE and not getattr(prod, "is_lease_enabled", False):
                raise ValidationError(
                    {"items": f"Product '{getattr(prod, 'name', prod)}' is not enabled for LEASE contracts."}
                )

        qty = int(it.get("quantity") or 1)
        if qty <= 0:
            raise ValidationError({"items": f"Item {idx}: Quantity must be greater than zero."})

        unit_price = it.get("unit_base_price")
        if is_accessory and charge_mode in {"FREE", "INCLUDED"}:
            unit_price_d = MONEY_ZERO
        else:
            if unit_price is None or str(unit_price).strip() == "":
                unit_price = getattr(prod, "base_price", MONEY_ZERO)
            unit_price_d = Decimal(str(unit_price)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if unit_price_d < Decimal("0.00"):
            raise ValidationError({"items": f"Item {idx}: Unit base price cannot be negative."})

        yield_pct = it.get("monthly_yield_percent")
        if yield_pct is None or str(yield_pct).strip() == "":
            yield_pct = default_monthly_yield_percent
        yield_pct_d = Decimal(str(yield_pct)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if yield_pct_d <= Decimal("0.00"):
            raise ValidationError({"items": f"Item {idx}: Yield rate must be greater than zero."})

        total_base = (unit_price_d * Decimal(qty)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        monthly_amt = (total_base * yield_pct_d / Decimal("100.00")).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )

        deposit_pct = it.get("security_deposit_percent")
        if deposit_pct is None or str(deposit_pct).strip() == "":
            deposit_pct = default_security_deposit_percent
        deposit_pct_d = Decimal(str(deposit_pct)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if deposit_pct_d < Decimal("0.00"):
            raise ValidationError({"items": f"Item {idx}: Security deposit percent cannot be negative."})

        deposit_amt = it.get("security_deposit_amount")
        if deposit_amt is not None and str(deposit_amt).strip() != "":
            deposit_amt_d = Decimal(str(deposit_amt)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if deposit_amt_d < Decimal("0.00"):
                raise ValidationError({"items": f"Item {idx}: Security deposit amount cannot be negative."})
        else:
            deposit_amt_d = (total_base * deposit_pct_d / Decimal("100.00")).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )

        overstay_daily_pct = it.get("overstay_daily_yield_percent")
        overstay_daily_pct_d = None
        if overstay_daily_pct is not None and str(overstay_daily_pct).strip() != "":
            overstay_daily_pct_d = Decimal(str(overstay_daily_pct)).quantize(
                Decimal("0.0001"), rounding=ROUND_HALF_UP
            )
            if overstay_daily_pct_d <= Decimal("0.0000"):
                raise ValidationError(
                    {"items": f"Item {idx}: Overstay daily yield rate must be greater than zero."}
                )

        normalized.append(
            {
                "product": prod,
                "quantity": qty,
                "unit_base_price": unit_price_d,
                "total_base_price": total_base,
                "monthly_yield_percent": yield_pct_d,
                "monthly_amount": monthly_amt,
                "overstay_daily_yield_percent": overstay_daily_pct_d,
                "security_deposit_percent": deposit_pct_d,
                "security_deposit_amount": deposit_amt_d,
                "is_accessory": is_accessory,
                "parent_item_index": parent_item_index,
                "charge_mode": charge_mode,
            }
        )

    return normalized


def _validate_contract_dates_and_basis(
    *,
    handover_date=None,
    expected_return_date=None,
    overstay_days_basis: int = 30,
) -> int:
    basis = int(overstay_days_basis if overstay_days_basis not in (None, "") else 30)
    if basis < 1 or basis > 31:
        raise ValidationError(
            {"overstay_days_basis": "Overstay days basis must be between 1 and 31 days per month."}
        )
    if handover_date and expected_return_date and expected_return_date < handover_date:
        raise ValidationError(
            {"expected_return_date": "Expected return / contract end date cannot be earlier than handover date."}
        )
    return basis


@transaction.atomic
def create_rent_contract(
    *,
    customer,
    product=None,
    items: list[dict] | None = None,
    services: list[dict] | None = None,
    tenure_months: int,
    start_date=None,
    collection_start_date=None,
    handover_date=None,
    expected_return_date=None,
    overstay_days_basis: int = 30,
    security_deposit_percent: Decimal,
    monthly_yield_percent: Decimal = Decimal("5.00"),
    performed_by=None,
    branch=None,
    handover_notes: str = "",
    contract_terms_snapshot: str = "",
    save_as_draft: bool = False,
    deposit_payment_option: str = "FULL",
    deposit_buffer_days: int = 30,
    deposit_due_date: date | None = None,
    initial_deposit_payment: Decimal | None = None,
    deposit_finance_account_id: int | None = None,
    deposit_payment_method: str = "CASH",
    deposit_reference_no: str = "",
    van_number: str = "",
    transport_boy_name: str = "",
    transport_boy_phone: str = "",
    van_fare: Decimal = Decimal("0.00"),
    transport_notes: str = "",
) -> Subscription:
    if start_date is None:
        start_date = timezone.now().date()
    effective_collection_start = collection_start_date or start_date
    overstay_days_basis = _validate_contract_dates_and_basis(
        handover_date=handover_date,
        expected_return_date=expected_return_date,
        overstay_days_basis=overstay_days_basis,
    )

    if tenure_months <= 0:
        raise ValidationError({"tenure_months": "Tenure must be greater than zero."})

    monthly_yield_percent = Decimal(str(monthly_yield_percent)).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )
    if monthly_yield_percent <= Decimal("0.00"):
        raise ValidationError({"monthly_yield_percent": "Yield rate must be greater than zero."})

    normalized_items = _normalize_contract_items(
        plan_type=PlanType.RENT,
        product=product,
        items=items,
        default_monthly_yield_percent=monthly_yield_percent,
        default_security_deposit_percent=security_deposit_percent,
    )

    primary_product = normalized_items[0]["product"]
    from contracts.services.subscription_service import normalize_emi_selected_services
    normalized_services, services_total = normalize_emi_selected_services(primary_product, services or [])
    product_value = sum((it["total_base_price"] for it in normalized_items), MONEY_ZERO)
    monthly_amount = sum((it["monthly_amount"] for it in normalized_items), MONEY_ZERO)
    total_amount = (monthly_amount * Decimal(tenure_months)).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )
    deposit_amount = sum((it["security_deposit_amount"] for it in normalized_items), MONEY_ZERO)
    effective_deposit_percent = (
        (deposit_amount * Decimal("100.00") / product_value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if product_value > MONEY_ZERO
        else Decimal(str(security_deposit_percent or "20.00")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    )

    today = timezone.localdate()
    deposit_buffer_days = int(deposit_buffer_days or 30)
    if deposit_buffer_days < 0 or deposit_buffer_days > 90:
        deposit_buffer_days = 30
    if deposit_due_date is not None:
        deposit_due_date = deposit_due_date
    elif deposit_payment_option == "PARTIAL":
        deposit_due_date = (start_date or today) + timedelta(days=deposit_buffer_days)
    else:
        # Full upfront deposit: due at contract activation/creation (today) or on start_date if earlier
        deposit_due_date = min(today, start_date)

    # Drafts are always allowed. Activating (the default) goes through the
    # additive KYC/document gate (no-op unless KYC gating is enabled).
    contract_status = SubscriptionStatus.DRAFT if save_as_draft else SubscriptionStatus.ACTIVE
    if not save_as_draft:
        from customers.services.kyc_readiness_service import enforce_contract_kyc_gate

        enforce_contract_kyc_gate(
            customer=customer, plan_type=PlanType.RENT, stage="activate"
        )

    from contracts.services.rent_lease_billing_service import _add_months

    derived_expected_return = expected_return_date or (
        _add_months(start_date, tenure_months) if start_date and tenure_months > 0 else None
    )
    terms_snapshot = (contract_terms_snapshot or "").strip() or _default_terms_snapshot(
        plan_type="RENT",
        start_date=start_date,
        collection_start_date=effective_collection_start,
        deposit_due_date=deposit_due_date,
        handover_date=handover_date,
        expected_return_date=derived_expected_return,
        overstay_days_basis=overstay_days_basis,
    )

    items_snapshot = [
        {
            "product_id": it["product"].id,
            "product_name": it["product"].name,
            "product_code": getattr(it["product"], "product_code", ""),
            "quantity": it["quantity"],
            "unit_base_price": str(it["unit_base_price"]),
            "total_base_price": str(it["total_base_price"]),
            "monthly_yield_percent": str(it["monthly_yield_percent"]),
            "monthly_amount": str(it["monthly_amount"]),
            "security_deposit_percent": str(it["security_deposit_percent"]),
            "security_deposit_amount": str(it["security_deposit_amount"]),
            "is_accessory": bool(it.get("is_accessory", False)),
            "parent_item_index": it.get("parent_item_index"),
            "charge_mode": it.get("charge_mode", ""),
        }
        for it in normalized_items
    ]

    subscription = Subscription.objects.create(
        customer=customer,
        product=primary_product,
        branch=branch,
        plan_type=PlanType.RENT,
        tenure_months=tenure_months,
        start_date=start_date,
        total_amount=total_amount,
        monthly_amount=monthly_amount,
        status=contract_status,
        van_number=(van_number or "").strip(),
        transport_boy_name=(transport_boy_name or "").strip(),
        transport_boy_phone=(transport_boy_phone or "").strip(),
        van_fare=q2(Decimal(str(van_fare or MONEY_ZERO))),
        transport_notes=(transport_notes or "").strip(),
        product_snapshot={
            "product_id": primary_product.id,
            "product_code": getattr(primary_product, "product_code", ""),
            "name": getattr(primary_product, "name", ""),
            "base_price": str(getattr(primary_product, "base_price", MONEY_ZERO)),
            "items_count": len(normalized_items),
            "items": items_snapshot,
            "selected_services": normalized_services,
        },
        pricing_snapshot={
            "plan_type": PlanType.RENT,
            "tenure_months": tenure_months,
            "monthly_amount": str(monthly_amount),
            "total_amount": str(total_amount),
            "total_product_value": str(product_value),
            "services_total": str(services_total),
            "items_count": len(normalized_items),
            "security_deposit_percent": str(effective_deposit_percent),
            "security_deposit_amount": str(deposit_amount),
            "deposit_payment_option": deposit_payment_option,
            "deposit_buffer_days": deposit_buffer_days,
            "initial_deposit_payment": str(initial_deposit_payment or MONEY_ZERO),
            "deposit_due_date": deposit_due_date.isoformat() if deposit_due_date else None,
            "collection_start_date": effective_collection_start.isoformat() if effective_collection_start else None,
            "handover_date": handover_date.isoformat() if handover_date else None,
            "expected_return_date": expected_return_date.isoformat() if expected_return_date else None,
            "overstay_days_basis": overstay_days_basis,
        },
        tax_profile_snapshot=build_non_gst_snapshot(
            document_type="RENT_CONTRACT",
            document_date=start_date,
            party_type="CUSTOMER",
            party_id=getattr(customer, "id", None),
            product_id=getattr(primary_product, "id", None),
        ),
    )

    RentSubscriptionProfile.objects.create(
        subscription=subscription,
        security_deposit_percent=effective_deposit_percent,
        monthly_yield_percent=monthly_yield_percent,
        collection_start_date=effective_collection_start,
        security_deposit_date=deposit_due_date,
        overstay_days_basis=overstay_days_basis,
        security_deposit_amount=deposit_amount,
        refundable_security_deposit=deposit_amount,
        return_condition_status=ContractReturnConditionStatus.NOT_ASSESSED,
        deduction_amount=MONEY_ZERO,
        refund_amount=deposit_amount,
        refund_status=ContractRefundStatus.PENDING,
        handover_notes=handover_notes or "",
        contract_terms_snapshot=terms_snapshot,
    )

    # Persist contract items
    created_rent_items = []
    for it in normalized_items:
        p_idx = it.get("parent_item_index")
        parent_obj = (
            created_rent_items[p_idx]
            if isinstance(p_idx, int) and 0 <= p_idx < len(created_rent_items)
            else None
        )
        c_item = ContractItem.objects.create(
            subscription=subscription,
            product=it["product"],
            quantity=it["quantity"],
            unit_base_price=it["unit_base_price"],
            total_base_price=it["total_base_price"],
            monthly_yield_percent=it["monthly_yield_percent"],
            monthly_amount=it["monthly_amount"],
            overstay_daily_yield_percent=it.get("overstay_daily_yield_percent"),
            security_deposit_percent=it["security_deposit_percent"],
            security_deposit_amount=it["security_deposit_amount"],
            is_accessory=bool(it.get("is_accessory", False)),
            parent_item=parent_obj,
            charge_mode=it.get("charge_mode", ""),
        )
        created_rent_items.append(c_item)

    # Assign immutable contract number
    from contracts.services.contract_number_service import assign_subscription_number
    assign_subscription_number(subscription)
    from contracts.services.contract_reference_service import (
        ensure_contract_reference_for_subscription,
    )
    ensure_contract_reference_for_subscription(subscription)

    # Create possession record
    from deliveries.services.product_possession_service import create_possession_record
    create_possession_record(
        subscription=subscription,
        handover_date=handover_date,
        expected_return_date=expected_return_date,
        performed_by=performed_by,
    )

    # Initialize security deposit demand
    from contracts.services.rent_lease_billing_service import ensure_security_deposit_demand
    deposit_demand = ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    if deposit_demand and deposit_due_date and deposit_demand.due_date != deposit_due_date and deposit_demand.collected_amount <= MONEY_ZERO:
        deposit_demand.due_date = deposit_due_date
        deposit_demand.save(update_fields=["due_date", "updated_at"])

    # If upfront deposit collection was provided
    if initial_deposit_payment is not None and Decimal(str(initial_deposit_payment)) > MONEY_ZERO:
        init_amount = q2(Decimal(str(initial_deposit_payment)))
        from contracts.services.rent_lease_collection_workflow_service import collect_security_deposit_with_metadata
        try:
            collect_security_deposit_with_metadata(
                subscription=subscription,
                amount=init_amount,
                performed_by=performed_by,
                finance_account_id=deposit_finance_account_id,
                payment_method=deposit_payment_method or "CASH",
                payment_date=start_date,
                reference_no=deposit_reference_no or "",
                note=f"Security deposit collected at contract creation ({deposit_payment_option})",
            )
        except Exception as exc:
            import logging
            logging.getLogger(__name__).warning(
                "Upfront deposit collection bridge skipped or fallback applied: %s",
                str(exc),
            )
            deposit_demand.refresh_from_db()
            deposit_demand.collected_amount = min(init_amount, deposit_demand.amount)
            deposit_demand.held_amount = deposit_demand.collected_amount
            deposit_demand.refundable_amount = deposit_demand.collected_amount
            deposit_demand.status = (
                RentLeaseDemandStatus.PAID
                if deposit_demand.collected_amount >= deposit_demand.amount
                else RentLeaseDemandStatus.PARTIAL
            )
            deposit_demand.save(update_fields=["collected_amount", "held_amount", "refundable_amount", "status", "updated_at"])
            from subscriptions.models import RentLeaseDepositTransaction, RentLeaseDepositTransactionType, RentLeaseDepositTransactionStatus
            if not RentLeaseDepositTransaction.objects.filter(
                subscription=subscription,
                demand=deposit_demand,
                transaction_type__in=[
                    RentLeaseDepositTransactionType.DEPOSIT_RECEIPT,
                    RentLeaseDepositTransactionType.COLLECTED,
                ],
                status=RentLeaseDepositTransactionStatus.ACTIVE,
            ).exists():
                RentLeaseDepositTransaction.objects.create(
                    subscription=subscription,
                    demand=deposit_demand,
                    customer=subscription.customer,
                    plan_type=subscription.plan_type,
                    transaction_type=RentLeaseDepositTransactionType.DEPOSIT_RECEIPT,
                    amount=init_amount,
                    transaction_date=start_date or timezone.localdate(),
                    payment_method=deposit_payment_method or "CASH",
                    finance_account_id=deposit_finance_account_id,
                    external_reference_no=deposit_reference_no or "",
                    performed_by=performed_by,
                    created_by=performed_by,
                    reason=f"Security deposit collected at contract creation ({deposit_payment_option}) - Ref: {deposit_reference_no}".strip(),
                    metadata={"reference_key": deposit_demand.reference_key, "deposit_payment_option": deposit_payment_option},
                )

    log_audit(
        action_type=AuditLog.ActionType.SUB_CREATED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "RENT_CONTRACT_CREATED",
            "subscription_id": subscription.id,
            "customer_id": getattr(customer, "id", None),
            "product_id": getattr(primary_product, "id", None),
            "items_count": len(normalized_items),
            "product_ids": [it["product"].id for it in normalized_items],
            "total_product_value": str(product_value),
            "total_amount": str(total_amount),
            "monthly_amount": str(monthly_amount),
            "tenure_months": tenure_months,
            "security_deposit_percent": str(effective_deposit_percent),
            "security_deposit_amount": str(deposit_amount),
            "deposit_payment_option": deposit_payment_option,
            "deposit_buffer_days": deposit_buffer_days,
            "initial_deposit_payment": str(initial_deposit_payment or MONEY_ZERO),
            "deposit_due_date": deposit_due_date.isoformat() if deposit_due_date else None,
        },
    )

    if subscription.status == SubscriptionStatus.ACTIVE:
        from contracts.services.rent_lease_billing_service import generate_monthly_demands_for_subscription
        generate_monthly_demands_for_subscription(subscription=subscription, performed_by=performed_by)

    from deliveries.models import TransportFareSourceType
    from deliveries.services.transport_finance_service import sync_transport_fare_for_source

    sync_transport_fare_for_source(
        source_type=TransportFareSourceType.RENT_CONTRACT,
        source_instance=subscription,
        performed_by=performed_by,
    )

    _sync_contract_purchase_needs(
        subscription=subscription,
        normalized_items=normalized_items,
        performed_by=performed_by,
    )

    return subscription


@transaction.atomic
def create_lease_contract(
    *,
    customer,
    product=None,
    items: list[dict] | None = None,
    services: list[dict] | None = None,
    tenure_months: int,
    start_date=None,
    collection_start_date=None,
    handover_date=None,
    expected_return_date=None,
    overstay_days_basis: int = 30,
    security_deposit_percent: Decimal,
    monthly_yield_percent: Decimal = Decimal("5.00"),
    buyout_amount: Decimal | None = None,
    ownership_transfer_allowed: bool = False,
    performed_by=None,
    branch=None,
    handover_notes: str = "",
    contract_terms_snapshot: str = "",
    save_as_draft: bool = False,
    deposit_payment_option: str = "FULL",
    deposit_buffer_days: int = 30,
    deposit_due_date: date | None = None,
    initial_deposit_payment: Decimal | None = None,
    deposit_finance_account_id: int | None = None,
    deposit_payment_method: str = "CASH",
    deposit_reference_no: str = "",
    van_number: str = "",
    transport_boy_name: str = "",
    transport_boy_phone: str = "",
    van_fare: Decimal = Decimal("0.00"),
    transport_notes: str = "",
) -> Subscription:
    if start_date is None:
        start_date = timezone.now().date()
    effective_collection_start = collection_start_date or start_date
    overstay_days_basis = _validate_contract_dates_and_basis(
        handover_date=handover_date,
        expected_return_date=expected_return_date,
        overstay_days_basis=overstay_days_basis,
    )

    if tenure_months <= 0:
        raise ValidationError({"tenure_months": "Tenure must be greater than zero."})

    monthly_yield_percent = Decimal(str(monthly_yield_percent)).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )
    if monthly_yield_percent <= Decimal("0.00"):
        raise ValidationError({"monthly_yield_percent": "Yield rate must be greater than zero."})

    normalized_items = _normalize_contract_items(
        plan_type=PlanType.LEASE,
        product=product,
        items=items,
        default_monthly_yield_percent=monthly_yield_percent,
        default_security_deposit_percent=security_deposit_percent,
    )

    primary_product = normalized_items[0]["product"]
    from contracts.services.subscription_service import normalize_emi_selected_services
    normalized_services, services_total = normalize_emi_selected_services(primary_product, services or [])
    product_value = sum((it["total_base_price"] for it in normalized_items), MONEY_ZERO)
    monthly_amount = sum((it["monthly_amount"] for it in normalized_items), MONEY_ZERO)
    total_amount = (monthly_amount * Decimal(tenure_months)).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )
    deposit_amount = sum((it["security_deposit_amount"] for it in normalized_items), MONEY_ZERO)
    effective_deposit_percent = (
        (deposit_amount * Decimal("100.00") / product_value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if product_value > MONEY_ZERO
        else Decimal(str(security_deposit_percent or "20.00")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    )

    today = timezone.localdate()
    deposit_buffer_days = int(deposit_buffer_days or 30)
    if deposit_buffer_days < 0 or deposit_buffer_days > 90:
        deposit_buffer_days = 30
    if deposit_due_date is not None:
        deposit_due_date = deposit_due_date
    elif deposit_payment_option == "PARTIAL":
        deposit_due_date = (start_date or today) + timedelta(days=deposit_buffer_days)
    else:
        # Full upfront deposit: due at contract activation/creation (today) or on start_date if earlier
        deposit_due_date = min(today, start_date)

    # Drafts are always allowed. Activating (the default) goes through the
    # additive KYC/document gate (no-op unless KYC gating is enabled).
    contract_status = SubscriptionStatus.DRAFT if save_as_draft else SubscriptionStatus.ACTIVE
    if not save_as_draft:
        from customers.services.kyc_readiness_service import enforce_contract_kyc_gate

        enforce_contract_kyc_gate(
            customer=customer, plan_type=PlanType.LEASE, stage="activate"
        )

    from contracts.services.rent_lease_billing_service import _add_months

    derived_expected_return = expected_return_date or (
        _add_months(start_date, tenure_months) if start_date and tenure_months > 0 else None
    )
    terms_snapshot = (contract_terms_snapshot or "").strip() or _default_terms_snapshot(
        plan_type="LEASE",
        start_date=start_date,
        collection_start_date=effective_collection_start,
        deposit_due_date=deposit_due_date,
        handover_date=handover_date,
        expected_return_date=derived_expected_return,
        overstay_days_basis=overstay_days_basis,
    )

    normalized_buyout = None
    if buyout_amount is not None and str(buyout_amount).strip() != "":
        normalized_buyout = q2(Decimal(str(buyout_amount)))
        if normalized_buyout < MONEY_ZERO:
            raise ValidationError({"buyout_amount": "Buyout amount cannot be negative."})

    items_snapshot = [
        {
            "product_id": it["product"].id,
            "product_name": it["product"].name,
            "product_code": getattr(it["product"], "product_code", ""),
            "quantity": it["quantity"],
            "unit_base_price": str(it["unit_base_price"]),
            "total_base_price": str(it["total_base_price"]),
            "monthly_yield_percent": str(it["monthly_yield_percent"]),
            "monthly_amount": str(it["monthly_amount"]),
            "security_deposit_percent": str(it["security_deposit_percent"]),
            "security_deposit_amount": str(it["security_deposit_amount"]),
            "is_accessory": bool(it.get("is_accessory", False)),
            "parent_item_index": it.get("parent_item_index"),
            "charge_mode": it.get("charge_mode", ""),
        }
        for it in normalized_items
    ]

    subscription = Subscription.objects.create(
        customer=customer,
        product=primary_product,
        branch=branch,
        plan_type=PlanType.LEASE,
        tenure_months=tenure_months,
        start_date=start_date,
        total_amount=total_amount,
        monthly_amount=monthly_amount,
        status=contract_status,
        van_number=(van_number or "").strip(),
        transport_boy_name=(transport_boy_name or "").strip(),
        transport_boy_phone=(transport_boy_phone or "").strip(),
        van_fare=q2(Decimal(str(van_fare or MONEY_ZERO))),
        transport_notes=(transport_notes or "").strip(),
        product_snapshot={
            "product_id": primary_product.id,
            "product_code": getattr(primary_product, "product_code", ""),
            "name": getattr(primary_product, "name", ""),
            "base_price": str(getattr(primary_product, "base_price", MONEY_ZERO)),
            "items_count": len(normalized_items),
            "items": items_snapshot,
            "selected_services": normalized_services,
        },
        pricing_snapshot={
            "plan_type": PlanType.LEASE,
            "tenure_months": tenure_months,
            "monthly_amount": str(monthly_amount),
            "total_amount": str(total_amount),
            "total_product_value": str(product_value),
            "services_total": str(services_total),
            "items_count": len(normalized_items),
            "security_deposit_percent": str(effective_deposit_percent),
            "security_deposit_amount": str(deposit_amount),
            "deposit_payment_option": deposit_payment_option,
            "deposit_buffer_days": deposit_buffer_days,
            "initial_deposit_payment": str(initial_deposit_payment or MONEY_ZERO),
            "deposit_due_date": deposit_due_date.isoformat() if deposit_due_date else None,
            "collection_start_date": effective_collection_start.isoformat() if effective_collection_start else None,
            "handover_date": handover_date.isoformat() if handover_date else None,
            "expected_return_date": expected_return_date.isoformat() if expected_return_date else None,
            "overstay_days_basis": overstay_days_basis,
        },
        tax_profile_snapshot=build_non_gst_snapshot(
            document_type="LEASE_CONTRACT",
            document_date=start_date,
            party_type="CUSTOMER",
            party_id=getattr(customer, "id", None),
            product_id=getattr(primary_product, "id", None),
        ),
    )

    LeaseSubscriptionProfile.objects.create(
        subscription=subscription,
        security_deposit_percent=effective_deposit_percent,
        monthly_yield_percent=monthly_yield_percent,
        collection_start_date=effective_collection_start,
        security_deposit_date=deposit_due_date,
        overstay_days_basis=overstay_days_basis,
        security_deposit_amount=deposit_amount,
        refundable_security_deposit=deposit_amount,
        buyout_amount=normalized_buyout,
        ownership_transfer_allowed=bool(ownership_transfer_allowed),
        return_condition_status=ContractReturnConditionStatus.NOT_ASSESSED,
        deduction_amount=MONEY_ZERO,
        refund_amount=deposit_amount,
        refund_status=ContractRefundStatus.PENDING,
        handover_notes=handover_notes or "",
        contract_terms_snapshot=terms_snapshot,
    )

    # Persist contract items
    created_rent_items = []
    for it in normalized_items:
        p_idx = it.get("parent_item_index")
        parent_obj = (
            created_rent_items[p_idx]
            if isinstance(p_idx, int) and 0 <= p_idx < len(created_rent_items)
            else None
        )
        c_item = ContractItem.objects.create(
            subscription=subscription,
            product=it["product"],
            quantity=it["quantity"],
            unit_base_price=it["unit_base_price"],
            total_base_price=it["total_base_price"],
            monthly_yield_percent=it["monthly_yield_percent"],
            monthly_amount=it["monthly_amount"],
            overstay_daily_yield_percent=it.get("overstay_daily_yield_percent"),
            security_deposit_percent=it["security_deposit_percent"],
            security_deposit_amount=it["security_deposit_amount"],
            is_accessory=bool(it.get("is_accessory", False)),
            parent_item=parent_obj,
            charge_mode=it.get("charge_mode", ""),
        )
        created_rent_items.append(c_item)

    # Assign immutable contract number
    from contracts.services.contract_number_service import assign_subscription_number
    assign_subscription_number(subscription)
    from contracts.services.contract_reference_service import (
        ensure_contract_reference_for_subscription,
    )
    ensure_contract_reference_for_subscription(subscription)

    # Create possession record
    from deliveries.services.product_possession_service import create_possession_record
    create_possession_record(
        subscription=subscription,
        handover_date=handover_date,
        expected_return_date=expected_return_date,
        performed_by=performed_by,
    )

    # Initialize security deposit demand
    from contracts.services.rent_lease_billing_service import ensure_security_deposit_demand
    deposit_demand = ensure_security_deposit_demand(subscription=subscription, performed_by=performed_by)
    if deposit_demand and deposit_due_date and deposit_demand.due_date != deposit_due_date and deposit_demand.collected_amount <= MONEY_ZERO:
        deposit_demand.due_date = deposit_due_date
        deposit_demand.save(update_fields=["due_date", "updated_at"])

    # If upfront deposit collection was provided
    if initial_deposit_payment is not None and Decimal(str(initial_deposit_payment)) > MONEY_ZERO:
        init_amount = q2(Decimal(str(initial_deposit_payment)))
        from contracts.services.rent_lease_collection_workflow_service import collect_security_deposit_with_metadata
        try:
            collect_security_deposit_with_metadata(
                subscription=subscription,
                amount=init_amount,
                performed_by=performed_by,
                finance_account_id=deposit_finance_account_id,
                payment_method=deposit_payment_method or "CASH",
                payment_date=start_date,
                reference_no=deposit_reference_no or "",
                note=f"Security deposit collected at contract creation ({deposit_payment_option})",
            )
        except Exception as exc:
            import logging
            logging.getLogger(__name__).warning(
                "Upfront deposit collection bridge skipped or fallback applied: %s",
                str(exc),
            )
            deposit_demand.refresh_from_db()
            deposit_demand.collected_amount = min(init_amount, deposit_demand.amount)
            deposit_demand.held_amount = deposit_demand.collected_amount
            deposit_demand.refundable_amount = deposit_demand.collected_amount
            deposit_demand.status = (
                RentLeaseDemandStatus.PAID
                if deposit_demand.collected_amount >= deposit_demand.amount
                else RentLeaseDemandStatus.PARTIAL
            )
            deposit_demand.save(update_fields=["collected_amount", "held_amount", "refundable_amount", "status", "updated_at"])
            from subscriptions.models import RentLeaseDepositTransaction, RentLeaseDepositTransactionType, RentLeaseDepositTransactionStatus
            if not RentLeaseDepositTransaction.objects.filter(
                subscription=subscription,
                demand=deposit_demand,
                transaction_type__in=[
                    RentLeaseDepositTransactionType.DEPOSIT_RECEIPT,
                    RentLeaseDepositTransactionType.COLLECTED,
                ],
                status=RentLeaseDepositTransactionStatus.ACTIVE,
            ).exists():
                RentLeaseDepositTransaction.objects.create(
                    subscription=subscription,
                    demand=deposit_demand,
                    customer=subscription.customer,
                    plan_type=subscription.plan_type,
                    transaction_type=RentLeaseDepositTransactionType.DEPOSIT_RECEIPT,
                    amount=init_amount,
                    transaction_date=start_date or timezone.localdate(),
                    payment_method=deposit_payment_method or "CASH",
                    finance_account_id=deposit_finance_account_id,
                    external_reference_no=deposit_reference_no or "",
                    performed_by=performed_by,
                    created_by=performed_by,
                    reason=f"Security deposit collected at contract creation ({deposit_payment_option}) - Ref: {deposit_reference_no}".strip(),
                    metadata={"reference_key": deposit_demand.reference_key, "deposit_payment_option": deposit_payment_option},
                )

    log_audit(
        action_type=AuditLog.ActionType.SUB_CREATED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "LEASE_CONTRACT_CREATED",
            "subscription_id": subscription.id,
            "customer_id": getattr(customer, "id", None),
            "product_id": getattr(primary_product, "id", None),
            "items_count": len(normalized_items),
            "product_ids": [it["product"].id for it in normalized_items],
            "total_product_value": str(product_value),
            "total_amount": str(total_amount),
            "monthly_amount": str(monthly_amount),
            "tenure_months": tenure_months,
            "security_deposit_percent": str(effective_deposit_percent),
            "security_deposit_amount": str(deposit_amount),
            "deposit_payment_option": deposit_payment_option,
            "deposit_buffer_days": deposit_buffer_days,
            "initial_deposit_payment": str(initial_deposit_payment or MONEY_ZERO),
            "deposit_due_date": deposit_due_date.isoformat() if deposit_due_date else None,
            "buyout_amount": str(normalized_buyout) if normalized_buyout is not None else None,
            "ownership_transfer_allowed": bool(ownership_transfer_allowed),
        },
    )

    if subscription.status == SubscriptionStatus.ACTIVE:
        from contracts.services.rent_lease_billing_service import generate_monthly_demands_for_subscription
        generate_monthly_demands_for_subscription(subscription=subscription, performed_by=performed_by)

    from deliveries.models import TransportFareSourceType
    from deliveries.services.transport_finance_service import sync_transport_fare_for_source

    sync_transport_fare_for_source(
        source_type=TransportFareSourceType.LEASE_CONTRACT,
        source_instance=subscription,
        performed_by=performed_by,
    )

    _sync_contract_purchase_needs(
        subscription=subscription,
        normalized_items=normalized_items,
        performed_by=performed_by,
    )

    return subscription


def _sync_contract_purchase_needs(
    *,
    subscription: Subscription,
    normalized_items: list[dict],
    performed_by=None,
) -> None:
    """Flag low-stock or out-of-stock contract items (primary products and accessories) to Admin Inventory."""
    try:
        from inventory.services.purchase_need_service import upsert_subscription_demand_purchase_need

        qty_by_product: dict[int, tuple[Decimal, bool]] = {}
        for it in normalized_items:
            prod = it.get("product")
            pid = getattr(prod, "id", None)
            if not pid:
                continue
            q = Decimal(str(it.get("quantity") or 1))
            is_acc = bool(it.get("is_accessory", False))
            prev_q, prev_acc = qty_by_product.get(pid, (Decimal("0.000"), is_acc))
            qty_by_product[pid] = (prev_q + q, prev_acc and is_acc)

        for pid, (req_q, is_acc) in qty_by_product.items():
            upsert_subscription_demand_purchase_need(
                subscription_id=subscription.id,
                product_id=pid,
                required_quantity=req_q,
                customer_id=subscription.customer_id,
                created_by=performed_by,
                plan_type=subscription.plan_type,
                subscription_number=subscription.subscription_number or "",
                branch_id=subscription.branch_id,
                is_accessory=is_acc,
            )
    except Exception:
        pass


@transaction.atomic
def assess_return_and_calculate_refund(
    *,
    subscription: Subscription,
    return_condition_status: str,
    deduction_amount: Decimal,
    notes: str = "",
    performed_by=None,
) -> dict:
    if subscription.plan_type == PlanType.RENT:
        profile = subscription.rent_profile
    elif subscription.plan_type == PlanType.LEASE:
        profile = subscription.lease_profile
    else:
        raise ValidationError({"subscription": "Return assessment is supported only for RENT/LEASE contracts."})

    normalized_deduction = q2(Decimal(str(deduction_amount or MONEY_ZERO)))
    if normalized_deduction < MONEY_ZERO:
        raise ValidationError({"deduction_amount": "Deduction amount cannot be negative."})

    base_refundable = q2(Decimal(str(profile.security_deposit_amount or MONEY_ZERO)))
    refund_amount = q2(max(base_refundable - normalized_deduction, MONEY_ZERO))

    profile.return_condition_status = return_condition_status
    profile.deduction_amount = normalized_deduction
    profile.refund_amount = refund_amount
    profile.refund_status = ContractRefundStatus.PARTIAL if normalized_deduction > MONEY_ZERO else ContractRefundStatus.REFUNDED
    profile.return_inspection_notes = (notes or "").strip()
    profile.refundable_security_deposit = base_refundable
    profile.save()

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "CONTRACT_RETURN_ASSESSED",
            "subscription_id": subscription.id,
            "plan_type": subscription.plan_type,
            "return_condition_status": return_condition_status,
            "security_deposit_amount": str(base_refundable),
            "deduction_amount": str(normalized_deduction),
            "refund_amount": str(refund_amount),
        },
    )

    return {
        "subscription_id": subscription.id,
        "plan_type": subscription.plan_type,
        "security_deposit_amount": str(base_refundable),
        "deduction_amount": str(normalized_deduction),
        "refund_amount": str(refund_amount),
        "refund_status": profile.refund_status,
    }
