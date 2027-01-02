"""
Unified collection routing (Phase 9B).

All financial writes delegate to existing posting services.
"""
from __future__ import annotations

from decimal import Decimal
import re
from typing import Any

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from billing.services.direct_sale_collection_service import collect_direct_sale_payment
from billing.services.billing_service import generate_emi_payment_receipt
from subscriptions.models import ContractReferenceType, PlanType, RentLeaseDemandType, Subscription
from payments.services.payment_service import record_emi_payment
from contracts.services import contract_reference_service as crs
from contracts.services.rent_lease_collection_workflow_service import (
    collect_rent_lease_monthly_demand,
    collect_security_deposit_with_metadata,
    rent_lease_receivable_position,
)
from accounting.services.legacy_receivable_service import settle_legacy_receivable


def _safe_receipt_filename_part(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", str(value or "").strip()).strip("._-")
    return (cleaned or "receipt")[:64]


def _customer_contact_payload(
    *,
    customer=None,
    fallback_name: str = "",
    fallback_phone: str = "",
    fallback_email: str = "",
) -> dict[str, Any]:
    cust_user = getattr(customer, "user", None) if customer is not None else None
    email = (
        getattr(cust_user, "email", "") or fallback_email or ""
    ).strip()
    phone = (
        getattr(customer, "phone", "") or fallback_phone or ""
    ).strip()
    name = (
        getattr(customer, "name", "") or fallback_name or "Customer"
    ).strip()
    return {
        "customer_id": getattr(customer, "id", None),
        "customer_name": name,
        "customer_phone": phone,
        "customer_email": email,
    }


def _fmt_collection_amount(amount) -> str:
    try:
        return f"{Decimal(str(amount)):.2f}"
    except Exception:
        return str(amount or "0.00")


def _fmt_collection_date(payment_date) -> str:
    if payment_date:
        return str(payment_date)
    return str(timezone.localdate())


def _payment_collection_idempotency_key(value: str | None) -> str | None:
    value = (value or "").strip()
    if not value:
        return None
    return f"PAYMENT:{value}"


def _fallback_collection_idempotency_key(
    *,
    source_type: str,
    source_id: int,
    amount,
    payment_method: str,
    finance_account_id: int,
    reference_no: str | None,
    payment_date,
) -> str:
    return "ROUTED-COLLECTION:" + "|".join(
        [
            (source_type or "").strip().upper(),
            str(source_id),
            str(amount),
            (payment_method or "").strip().upper(),
            str(finance_account_id),
            (reference_no or "").strip(),
            str(payment_date or ""),
        ]
    )


@transaction.atomic
def route_collection(
    *,
    source_type: str,
    source_id: int,
    collected_by,
    amount,
    payment_method: str,
    finance_account_id: int,
    reference_no: str | None = None,
    payment_date=None,
    branch_id: int | None = None,
    cash_counter_id: int | None = None,
    note: str | None = None,
    contract_reference_id: int | None = None,
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    """Dispatch unified collection to the correct posting service."""
    source_type = (source_type or "").strip().upper()
    payment_method = (payment_method or "CASH").strip().upper()

    from subscriptions.models import settlement_channel_for_method
    from payments.services.payment_service import _fallback_finance_account_for_method
    from accounting.models import FinanceAccount, FinanceAccountKind

    channel = settlement_channel_for_method(payment_method)
    if finance_account_id:
        fa = FinanceAccount.objects.filter(pk=finance_account_id).first()
        if fa:
            if channel == "BANK" and fa.kind == FinanceAccountKind.CASH:
                fallback_fa = _fallback_finance_account_for_method(payment_method)
                if fallback_fa:
                    finance_account_id = fallback_fa.id
            elif channel == "CASH" and fa.kind in {FinanceAccountKind.BANK, FinanceAccountKind.UPI}:
                fallback_fa = _fallback_finance_account_for_method(payment_method)
                if fallback_fa:
                    finance_account_id = fallback_fa.id
    elif not finance_account_id:
        fallback_fa = _fallback_finance_account_for_method(payment_method)
        if fallback_fa:
            finance_account_id = fallback_fa.id

    audit_kwargs = {}
    if contract_reference_id is not None:
        audit_kwargs["contract_reference_id"] = contract_reference_id
        audit_kwargs["unified_collection_source_type"] = source_type
        audit_kwargs["unified_collection_source_id"] = source_id

    if source_type == ContractReferenceType.ADVANCE_EMI:
        subscription = (
            Subscription.objects.select_related("customer", "branch")
            .filter(pk=source_id, plan_type=PlanType.EMI)
            .first()
        )
        if not subscription:
            raise ValidationError({"source_id": "Advance EMI subscription was not found."})
        position = crs._advance_emi_position(subscription)
        emi_id = position.get("emi_id")
        if not emi_id:
            raise ValidationError("No collectible EMI is currently pending.")
        payment_idempotency_key = _payment_collection_idempotency_key(
            idempotency_key
        ) or _fallback_collection_idempotency_key(
            source_type=source_type,
            source_id=source_id,
            amount=amount,
            payment_method=payment_method,
            finance_account_id=finance_account_id,
            reference_no=reference_no,
            payment_date=payment_date,
        )
        result = record_emi_payment(
            emi_id=emi_id,
            amount=amount,
            collected_by=collected_by,
            method=payment_method,
            reference_no=reference_no,
            note=note,
            payment_date=payment_date,
            branch_id=branch_id,
            cash_counter_id=cash_counter_id,
            finance_account_id=finance_account_id,
            idempotency_key=payment_idempotency_key,
            **audit_kwargs,
        )
        receipt, receipt_created = generate_emi_payment_receipt(
            payment_id=result["payment"].id,
            finance_account_id=finance_account_id,
            performed_by=collected_by,
        )
        sub = result["subscription"]
        contract_ref = sub.subscription_number or f"SUB-{sub.id}"
        receipt_no = receipt.receipt_no or f"RCT-{receipt.id}"
        return {
            "source_type": source_type,
            "created": result.get("created", True),
            "payment_id": result["payment"].id,
            "emi_id": result["emi"].id,
            "subscription_id": sub.id,
            "receipt_id": receipt.id,
            "receipt_no": receipt_no,
            "receipt_number": receipt_no,
            "receipt_pdf_path": f"/admin/receipts/{receipt.id}/pdf/",
            "receipt_pdf_filename": f"receipt-{_safe_receipt_filename_part(receipt_no)}.pdf",
            "receipt_created": receipt_created,
            "amount_collected": _fmt_collection_amount(amount),
            "payment_method": payment_method,
            "payment_date": _fmt_collection_date(payment_date),
            "reference_no": (reference_no or "").strip(),
            "contract_reference": contract_ref,
            **_customer_contact_payload(customer=sub.customer),
            "message": "Advance EMI payment and receipt posted successfully.",
        }

    if source_type == ContractReferenceType.DIRECT_SALE:
        result = collect_direct_sale_payment(
            direct_sale_id=source_id,
            amount=amount,
            collected_by=collected_by,
            receipt_date=payment_date,
            payment_method=payment_method,
            finance_account_id=finance_account_id,
            branch_id=branch_id,
            cash_counter_id=cash_counter_id,
            reference_no=reference_no,
            notes=note,
            **audit_kwargs,
        )
        receipt = result["receipt"]
        ds = result["direct_sale"]
        inv = result["invoice"]
        receipt_no = receipt.receipt_no or f"RCT-{receipt.id}"
        ds_ref = ds.sale_no or getattr(inv, "invoice_number", None) or f"DS-{ds.id}"
        return {
            "source_type": source_type,
            "created": result.get("created", True),
            "receipt_id": receipt.id,
            "receipt_no": receipt_no,
            "receipt_number": receipt_no,
            "receipt_pdf_path": f"/admin/receipts/{receipt.id}/pdf/",
            "receipt_pdf_filename": f"receipt-{_safe_receipt_filename_part(receipt_no)}.pdf",
            "direct_sale_id": ds.id,
            "invoice_id": inv.id,
            "amount_collected": _fmt_collection_amount(amount),
            "payment_method": payment_method,
            "payment_date": _fmt_collection_date(payment_date),
            "reference_no": (reference_no or "").strip(),
            "contract_reference": ds_ref,
            **_customer_contact_payload(
                customer=ds.customer,
                fallback_name=getattr(ds, "customer_name_snapshot", "") or "",
                fallback_phone=getattr(ds, "customer_phone_snapshot", "") or "",
                fallback_email=getattr(ds, "customer_snapshot_email", "") or "",
            ),
            "message": "Direct-sale collection posted through the existing retail receipt service.",
        }

    if source_type in {ContractReferenceType.RENT, ContractReferenceType.LEASE, "SECURITY_DEPOSIT"}:
        if source_type == "SECURITY_DEPOSIT":
            subscription = Subscription.objects.filter(pk=source_id, plan_type__in=[PlanType.RENT, PlanType.LEASE]).first()
            if not subscription:
                from subscriptions.models import RentLeaseBillingDemand
                demand_obj = RentLeaseBillingDemand.objects.filter(pk=source_id).select_related("subscription").first()
                if demand_obj:
                    subscription = demand_obj.subscription
            if not subscription:
                raise ValidationError({"source_id": "Rent/lease contract for security deposit collection was not found."})
            demand_type = RentLeaseDemandType.SECURITY_DEPOSIT
        else:
            plan_type = PlanType.RENT if source_type == ContractReferenceType.RENT else PlanType.LEASE
            subscription = Subscription.objects.filter(pk=source_id, plan_type=plan_type).first()
            if not subscription:
                raise ValidationError({"source_id": "Rent/lease subscription was not found."})
            position = rent_lease_receivable_position(subscription)
            demand_id = position.get("demand_id")
            demand_type = position.get("demand_type")
            if not position.get("is_collectible") or not demand_id:
                raise ValidationError(position.get("disabled_reason") or "No collectible rent/lease demand is currently pending.")
        common_kwargs = {
            "subscription": subscription,
            "amount": amount,
            "performed_by": collected_by,
            "reference_no": reference_no or "",
            "finance_account_id": finance_account_id,
            "payment_method": payment_method,
            "payment_date": payment_date,
            "branch_id": branch_id,
            "cash_counter_id": cash_counter_id,
            "note": note or "",
        }
        if demand_type == RentLeaseDemandType.SECURITY_DEPOSIT:
            demand = collect_security_deposit_with_metadata(
                idempotency_key=idempotency_key or "",
                **common_kwargs,
            )
            deposit_source = getattr(demand, "_deposit_source_transaction", None)
            contract_ref = subscription.subscription_number or f"SUB-{subscription.id}"
            payload = {
                "source_type": source_type,
                "created": bool(getattr(demand, "_deposit_source_transaction_created", True)),
                "subscription_id": subscription.id,
                "demand_id": demand.id,
                "demand_type": demand.demand_type,
                "deposit_source_model": "payments.RentLeaseDepositTransaction",
                "amount_collected": _fmt_collection_amount(amount),
                "payment_method": payment_method,
                "payment_date": _fmt_collection_date(payment_date),
                "reference_no": (reference_no or "").strip(),
                "contract_reference": contract_ref,
                **_customer_contact_payload(customer=getattr(subscription, "customer", None)),
                "message": "Security deposit collection recorded against the separate deposit source workflow.",
            }
            if deposit_source is not None:
                dep_ref = deposit_source.transaction_number or f"DEP-{deposit_source.id}"
                payload.update(
                    {
                        "deposit_source_transaction_id": deposit_source.id,
                        "deposit_source_reference": dep_ref,
                        "deposit_source_type": deposit_source.transaction_type,
                        "deposit_source_status": deposit_source.status,
                        "receipt_number": dep_ref,
                        "receipt_pdf_path": f"/admin/rent-lease-receipts/deposit-{deposit_source.id}/pdf/",
                        "receipt_pdf_filename": f"receipt-{_safe_receipt_filename_part(dep_ref)}.pdf",
                        "payment_method": deposit_source.payment_method,
                        "finance_account_id": deposit_source.finance_account_id,
                    }
                )
            return payload
        demand = collect_rent_lease_monthly_demand(
            demand_id=demand_id,
            idempotency_key=idempotency_key or "",
            **common_kwargs,
        )
        collection = getattr(demand, "_rent_lease_collection", None)
        created = bool(getattr(demand, "_rent_lease_collection_created", True))
        contract_ref = subscription.subscription_number or f"SUB-{subscription.id}"
        payload = {
            "source_type": source_type,
            "created": created,
            "subscription_id": subscription.id,
            "demand_id": demand.id,
            "demand_type": demand.demand_type,
            "collection_source_model": "payments.RentLeaseCollection",
            "amount_collected": _fmt_collection_amount(amount),
            "payment_method": payment_method,
            "payment_date": _fmt_collection_date(payment_date),
            "reference_no": (reference_no or "").strip(),
            "contract_reference": contract_ref,
            **_customer_contact_payload(customer=getattr(subscription, "customer", None)),
            "message": "Rent/lease monthly collection evidence recorded. Accounting posting remains deferred.",
        }
        if collection is not None:
            col_no = collection.collection_number or f"RLC-{collection.id}"
            payload.update(
                {
                    "rent_lease_collection_id": collection.id,
                    "rent_lease_collection_number": col_no,
                    "collection_reference": col_no,
                    "collection_status": collection.status,
                    "receipt_number": col_no,
                    "receipt_pdf_path": f"/admin/rent-lease-receipts/collection-{collection.id}/pdf/",
                    "receipt_pdf_filename": f"receipt-{_safe_receipt_filename_part(col_no)}.pdf",
                    "payment_method": collection.payment_method,
                    "finance_account_id": collection.finance_account_id,
                }
            )
        return payload

    if source_type == "LEGACY_RECEIVABLE":
        result = settle_legacy_receivable(
            receivable_id=source_id,
            amount=amount,
            payment_method=payment_method,
            finance_account_id=finance_account_id,
            performed_by=collected_by,
            reference_no=reference_no,
            notes=note,
            receipt_date=payment_date,
            branch_id=branch_id,
            cash_counter_id=cash_counter_id,
            idempotency_key=idempotency_key,
        )
        receivable = result.get("legacy_receivable")
        settlement_id = result.get("legacy_settlement_id")
        col_no = result.get("collection_no") or (f"LEG-RCT-{settlement_id}" if settlement_id else f"LEG-{source_id}")
        return {
            "source_type": source_type,
            "created": result.get("created", True),
            "receipt_id": result.get("receipt_id"),
            "legacy_settlement_id": settlement_id,
            "collection_no": col_no,
            "receipt_number": col_no,
            "receipt_pdf_path": (
                f"/admin/rent-lease-receipts/legacy-{settlement_id}/pdf/"
                if settlement_id
                else ""
            ),
            "receipt_pdf_filename": f"receipt-{_safe_receipt_filename_part(col_no)}.pdf",
            "amount_collected": _fmt_collection_amount(result.get("amount") or amount),
            "payment_method": payment_method,
            "payment_date": _fmt_collection_date(payment_date),
            "reference_no": (reference_no or "").strip(),
            "contract_reference": f"LEG-{receivable.id}" if receivable is not None else f"LEG-{source_id}",
            **_customer_contact_payload(
                customer=getattr(receivable, "customer", None) if receivable is not None else None,
                fallback_name=getattr(receivable, "customer_name", "") if receivable is not None else "",
                fallback_phone=getattr(receivable, "phone", "") if receivable is not None else "",
            ),
            "message": "Legacy balance collection posted successfully.",
        }

    raise ValidationError({"source_type": f"Unsupported source type: {source_type}."})
