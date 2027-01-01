"""Admin/cashier API for the click-to-send WhatsApp & Gmail SMTP hybrid Party Hub."""
from __future__ import annotations

import re
import time
import uuid
from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.mail import EmailMultiAlternatives, make_msgid
from django.core.validators import validate_email
from django.db.models import Count, Q, Sum
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.html import escape
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from api.v1.permissions import IsCashierOrAdmin
from core.upload_security import UploadValidationError, validate_upload
from customers.models import Customer
from reminders.models import WhatsAppEventType, WhatsAppMessage, WhatsAppMessageStatus
from reminders.services.whatsapp_outbox_service import (
    build_wa_me_link,
    build_whatsapp_web_link,
    mark_sent,
    normalize_phone_e164,
    open_message,
    queue_whatsapp_message,
    skip_message,
)
from subscriptions.models import AuditLog
from subscriptions.models_email_smtp_settings import EmailSMTPSettings
from subscriptions.services.audit_service import log_audit
from subscriptions.services.email_smtp_settings_service import (
    emit_hybrid_email_webhook,
    get_effective_email_smtp_status,
)


_MAX_EMAIL_ATTACHMENT_BYTES = 10 * 1024 * 1024
_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
_ALLOWED_UPLOAD_KINDS = frozenset({"pdf", "jpeg", "png", "webp"})
_KIND_MIME_MAP = {
    "pdf": "application/pdf",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
}

# Strict internal allowlist for server-side PDF rendering (zero HTTP calls / zero SSRF).
_INTERNAL_PDF_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("invoice", re.compile(r"^/admin/invoices/(\d+)/pdf/?$")),
    ("direct_sale", re.compile(r"^/billing/direct-sales/(\d+)/pdf/?$")),
    ("receipt", re.compile(r"^/admin/receipts/(\d+)/pdf/?$")),
    ("rent_contract", re.compile(r"^/admin/rent-contracts/(\d+)/pdf/?$")),
    ("lease_contract", re.compile(r"^/admin/lease-contracts/(\d+)/pdf/?$")),
    ("subscription_contract", re.compile(r"^/admin/subscriptions/(\d+)/contract-pdf/?$")),
    ("delivery", re.compile(r"^/admin/deliveries/(\d+)/pdf/?$")),
    ("return_inspection", re.compile(r"^/admin/returns/(\d+)/inspection-pdf/?$")),
    ("rent_lease_receipt", re.compile(r"^/admin/rent-lease-receipts/([A-Za-z0-9_-]+)/pdf/?$")),
    ("salary_payslip", re.compile(r"^/admin/hr/payroll/(\d+)/payslip-pdf/?$")),
    ("salary_receipt", re.compile(r"^/admin/hr/salary-payments/(\d+)/receipt-pdf/?$")),
)


def _parse_bool_flag(val, *, default: bool = False) -> bool:
    if val is None or val == "":
        return default
    if isinstance(val, bool):
        return val
    return str(val).strip().lower() not in {"false", "0", "no", "off"}


def _sanitize_pdf_filename(raw_name: str | None, fallback: str) -> str:
    candidate = (raw_name or "").strip().replace("/", "-").replace("\\", "-")
    if not candidate:
        candidate = fallback
    if candidate.lower().endswith(".pdf"):
        stem = candidate[:-4]
    else:
        stem = candidate
    safe_stem = _SAFE_FILENAME_RE.sub("-", stem).strip("._-")[:80] or "document"
    return f"{safe_stem}.pdf"


def _auto_contract_pdf_path(subscription) -> str:
    plan_up = str(getattr(subscription, "plan_type", "") or "").upper()
    if plan_up == "RENT":
        return f"/admin/rent-contracts/{subscription.id}/pdf/"
    if plan_up == "LEASE":
        return f"/admin/lease-contracts/{subscription.id}/pdf/"
    return f"/admin/subscriptions/{subscription.id}/contract-pdf/"


def _resolve_internal_pdf_attachment(
    pdf_api_path: str,
    pdf_filename: str = "",
) -> tuple[str | None, bytes | None, int | None]:
    """Resolve an allowlisted internal PDF path directly via Python renderers.

    Raises ``ValueError`` if ``pdf_api_path`` is non-empty and does not match the
    strict allowlist (blocking external URLs, path traversal, and query tricks).
    """
    raw_path = (pdf_api_path or "").strip()
    if not raw_path:
        return None, None, None
    if "://" in raw_path or ".." in raw_path or "?" in raw_path or "#" in raw_path or not raw_path.startswith("/"):
        raise ValueError("Unsupported or unsafe PDF attachment path.")

    matched_kind = None
    matched_id = None
    for kind, pattern in _INTERNAL_PDF_PATTERNS:
        m = pattern.match(raw_path)
        if m:
            matched_kind = kind
            matched_id = m.group(1)
            break

    if matched_kind is None or matched_id is None:
        raise ValueError("PDF attachment path is not in the supported internal document list.")

    from accounting.models import SalaryPayment, SalarySheet
    from accounting.services.staff_pdf_service import (
        render_salary_payment_receipt_pdf,
        render_salary_sheet_payslip_pdf,
    )
    from api.v1.views.phase4_finance import _rent_lease_receipt_source
    from billing.models import BillingInvoice, DirectSale, ReceiptDocument
    from contracts.models import Subscription
    from contracts.services.contract_pdf_service import render_advance_emi_contract_pdf
    from contracts.services.document_pdf_service import (
        render_delivery_handover_pdf,
        render_direct_sale_invoice_pdf,
        render_invoice_pdf,
        render_lease_contract_pdf,
        render_receipt_pdf,
        render_rent_contract_pdf,
        render_rent_lease_receipt_pdf,
        render_return_inspection_pdf,
    )
    from deliveries.models import SubscriptionDelivery
    from subscriptions.models import RentLeaseReturnInspection

    if matched_kind == "invoice":
        inv = BillingInvoice.objects.filter(pk=int(matched_id)).first()
        if inv is None:
            return None, None, None
        doc_no = inv.document_no or f"INV-{inv.id}"
        return (
            _sanitize_pdf_filename(pdf_filename, f"invoice-{doc_no}.pdf"),
            render_invoice_pdf(invoice=inv),
            inv.subscription_id,
        )

    if matched_kind == "direct_sale":
        sale = DirectSale.objects.filter(pk=int(matched_id)).first()
        if sale is None:
            return None, None, None
        sale_no = sale.sale_no or f"DS-{sale.id}"
        return (
            _sanitize_pdf_filename(pdf_filename, f"invoice-{sale_no}.pdf"),
            render_direct_sale_invoice_pdf(direct_sale=sale),
            None,
        )

    if matched_kind == "receipt":
        receipt = ReceiptDocument.objects.filter(pk=int(matched_id)).first()
        if receipt is None:
            return None, None, None
        rcpt_no = receipt.receipt_no or f"RCT-{receipt.id}"
        return (
            _sanitize_pdf_filename(pdf_filename, f"receipt-{rcpt_no}.pdf"),
            render_receipt_pdf(receipt=receipt),
            getattr(receipt, "subscription_id", None),
        )

    if matched_kind == "rent_contract":
        sub = Subscription.objects.select_related("rent_profile").filter(pk=int(matched_id)).first()
        if sub is None or getattr(sub, "rent_profile", None) is None:
            return None, None, sub.id if sub else None
        ref = sub.subscription_number or f"SUB-{sub.id}"
        return (
            _sanitize_pdf_filename(pdf_filename, f"contract-{ref}.pdf"),
            render_rent_contract_pdf(contract=sub.rent_profile),
            sub.id,
        )

    if matched_kind == "lease_contract":
        sub = Subscription.objects.select_related("lease_profile").filter(pk=int(matched_id)).first()
        if sub is None or getattr(sub, "lease_profile", None) is None:
            return None, None, sub.id if sub else None
        ref = sub.subscription_number or f"SUB-{sub.id}"
        return (
            _sanitize_pdf_filename(pdf_filename, f"contract-{ref}.pdf"),
            render_lease_contract_pdf(contract=sub.lease_profile),
            sub.id,
        )

    if matched_kind == "subscription_contract":
        sub = Subscription.objects.select_related("rent_profile", "lease_profile").filter(pk=int(matched_id)).first()
        if sub is None:
            return None, None, None
        ref = sub.subscription_number or f"SUB-{sub.id}"
        plan_up = str(sub.plan_type).upper()
        if plan_up == "RENT" and getattr(sub, "rent_profile", None) is not None:
            pdf_bytes = render_rent_contract_pdf(contract=sub.rent_profile)
        elif plan_up == "LEASE" and getattr(sub, "lease_profile", None) is not None:
            pdf_bytes = render_lease_contract_pdf(contract=sub.lease_profile)
        else:
            pdf_bytes = render_advance_emi_contract_pdf(subscription=sub)
        return _sanitize_pdf_filename(pdf_filename, f"contract-{ref}.pdf"), pdf_bytes, sub.id

    if matched_kind == "delivery":
        delivery = SubscriptionDelivery.objects.select_related("subscription").filter(pk=int(matched_id)).first()
        if delivery is None:
            return None, None, None
        ref = delivery.delivery_reference or f"DLV-{delivery.id}"
        return (
            _sanitize_pdf_filename(pdf_filename, f"delivery-{ref}.pdf"),
            render_delivery_handover_pdf(delivery=delivery),
            delivery.subscription_id,
        )

    if matched_kind == "return_inspection":
        insp = RentLeaseReturnInspection.objects.select_related("subscription").filter(pk=int(matched_id)).first()
        if insp is None:
            return None, None, None
        return (
            _sanitize_pdf_filename(pdf_filename, f"return-inspection-{insp.id}.pdf"),
            render_return_inspection_pdf(return_or_inspection_record=insp),
            insp.subscription_id,
        )

    if matched_kind == "rent_lease_receipt":
        tx, kind = _rent_lease_receipt_source(matched_id)
        if tx is None:
            return None, None, None
        return (
            _sanitize_pdf_filename(pdf_filename, f"receipt-{matched_id}.pdf"),
            render_rent_lease_receipt_pdf(transaction=tx, kind=kind),
            getattr(tx, "subscription_id", None),
        )

    if matched_kind == "salary_payslip":
        sheet = (
            SalarySheet.objects.select_related(
                "employee", "employee__branch", "payroll_period", "posted_journal_entry"
            )
            .prefetch_related("lines", "salary_payments")
            .filter(pk=int(matched_id))
            .first()
        )
        if sheet is None:
            return None, None, None
        return (
            _sanitize_pdf_filename(pdf_filename, f"salary-slip-{sheet.year}-{int(sheet.month):02d}.pdf"),
            render_salary_sheet_payslip_pdf(salary_sheet=sheet),
            None,
        )

    if matched_kind == "salary_receipt":
        payment = (
            SalaryPayment.objects.select_related(
                "salary_sheet", "salary_sheet__employee", "branch", "finance_account", "posted_journal_entry"
            )
            .prefetch_related("salary_sheet__salary_payments")
            .filter(pk=int(matched_id))
            .first()
        )
        if payment is None:
            return None, None, None
        return (
            _sanitize_pdf_filename(pdf_filename, f"salary-receipt-{payment.id}.pdf"),
            render_salary_payment_receipt_pdf(salary_payment=payment),
            None,
        )

    return None, None, None


def _build_subscription_schedule_sections(subscription) -> tuple[str, str, int]:
    """Build plain-text and HTML-escaped payment/EMI schedule tables for a subscription."""
    if subscription is None:
        return "", "", 0

    from contracts.services.rent_lease_billing_service import get_contract_dates_snapshot
    from payments.models import Emi, RentLeaseBillingDemand

    plan_up = str(getattr(subscription, "plan_type", "") or "").upper()
    ref = getattr(subscription, "subscription_number", None) or f"SUB-{subscription.id}"

    if plan_up in {"RENT", "LEASE"}:
        dates = get_contract_dates_snapshot(subscription) or {}
        demands = list(
            RentLeaseBillingDemand.objects.filter(subscription=subscription).order_by("due_date", "id")[:60]
        )
        date_items = [
            ("Rent / Lease Start", dates.get("rent_start_date")),
            ("Collection Start", dates.get("collection_start_date")),
            ("Security Deposit Date", dates.get("security_deposit_date")),
            ("Handover Date", dates.get("handover_date")),
            ("Contract End / Expected Return", dates.get("expected_return_date")),
            ("Actual Return", dates.get("actual_return_date")),
            ("Overstay Days Basis", f"{dates['overstay_days_basis']} days/month" if dates.get("overstay_days_basis") else None),
        ]
        date_items = [(label, str(val)) for label, val in date_items if val]

        plain_lines = [f"--- {plan_up} CONTRACT DATES & SCHEDULE ({ref}) ---"]
        for label, val in date_items:
            plain_lines.append(f"{label}: {val}")
        if demands:
            plain_lines.append("Type | Due Date | Amount (INR) | Collected | Balance | Status")
            for dm in demands:
                bal = max(Decimal("0.00"), (dm.amount or Decimal("0.00")) - (dm.collected_amount or Decimal("0.00")))
                plain_lines.append(
                    f"{dm.demand_type} | {dm.due_date} | {_fmt_amt(dm.amount)} | "
                    f"{_fmt_amt(dm.collected_amount)} | {_fmt_amt(bal)} | {dm.status}"
                )

        dates_html = ""
        if date_items:
            rows = "".join(
                f"<tr><td style=\"padding:6px 10px;border:1px solid #e2e8f0;color:#475569;font-size:12px;\">{escape(label)}</td>"
                f"<td style=\"padding:6px 10px;border:1px solid #e2e8f0;font-weight:600;color:#0f172a;font-size:12px;\">{escape(val)}</td></tr>"
                for label, val in date_items
            )
            dates_html = (
                "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" "
                "style=\"width:100%;border-collapse:collapse;margin:8px 0 12px 0;\">"
                f"{rows}</table>"
            )

        sched_html = ""
        if demands:
            d_rows = []
            for dm in demands:
                bal = max(Decimal("0.00"), (dm.amount or Decimal("0.00")) - (dm.collected_amount or Decimal("0.00")))
                d_rows.append(
                    "<tr>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(dm.demand_type))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(dm.due_date))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;text-align:right;\">{escape(_fmt_amt(dm.amount))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;text-align:right;\">{escape(_fmt_amt(dm.collected_amount))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;text-align:right;\">{escape(_fmt_amt(bal))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(dm.status))}</td>"
                    "</tr>"
                )
            sched_html = (
                "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" "
                "style=\"width:100%;border-collapse:collapse;margin-top:8px;\">"
                "<thead><tr style=\"background:#f1f5f9;color:#0f172a;font-size:12px;\">"
                "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Type</th>"
                "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Due Date</th>"
                "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:right;\">Amount (INR)</th>"
                "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:right;\">Collected</th>"
                "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:right;\">Balance</th>"
                "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Status</th>"
                f"</tr></thead><tbody>{''.join(d_rows)}</tbody></table>"
            )

        if not date_items and not demands:
            return "", "", 0

        from contracts.services.rent_lease_billing_service import build_deposit_settlement

        deposit_stmt = build_deposit_settlement(subscription) or {}
        deductions_list = list(deposit_stmt.get("deductions") or [])
        deposit_plain = ""
        deposit_html = ""
        if deposit_stmt:
            dep_lines = [
                f"--- SECURITY DEPOSIT SETTLEMENT & DEDUCTIONS ({ref}) ---",
                f"Deposit Received: INR {deposit_stmt.get('received', '0.00')} | "
                f"Total Deducted: INR {deposit_stmt.get('deducted', '0.00')} | "
                f"Refund Due: INR {deposit_stmt.get('refund_due', '0.00')} | "
                f"Refund Paid: INR {deposit_stmt.get('refund_paid', '0.00')} | "
                f"Remaining Refund Balance: INR {deposit_stmt.get('refund_balance', '0.00')} ({deposit_stmt.get('status', '')})",
            ]
            for d in deductions_list:
                dep_lines.append(
                    f"  - {d.get('transaction_number') or '—'} | {d.get('date') or '—'} | "
                    f"{d.get('type') or 'DEDUCTION'} | INR {d.get('amount') or '0.00'} | Reason: {d.get('reason') or '—'}"
                )
            deposit_plain = "\n" + "\n".join(dep_lines)

            ded_rows_html = ""
            if deductions_list:
                trs = "".join(
                    "<tr>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(d.get('transaction_number') or '—'))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(d.get('date') or '—'))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(d.get('type') or 'DEDUCTION'))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;text-align:right;\">{escape(str(d.get('amount') or '0.00'))}</td>"
                    f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(d.get('reason') or '—'))}</td>"
                    "</tr>"
                    for d in deductions_list
                )
                ded_rows_html = (
                    "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" "
                    "style=\"width:100%;border-collapse:collapse;margin-top:8px;\">"
                    "<thead><tr style=\"background:#fef3c7;color:#0f172a;font-size:12px;\">"
                    "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Voucher</th>"
                    "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Date</th>"
                    "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Type</th>"
                    "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:right;\">Deducted (INR)</th>"
                    "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Reason</th>"
                    f"</tr></thead><tbody>{trs}</tbody></table>"
                )
            deposit_html = (
                "<div style=\"margin-top:16px;\">"
                f"<h3 style=\"margin:0 0 6px 0;font-size:14px;color:#0f172a;\">Security Deposit Settlement &amp; Deductions ({escape(ref)})</h3>"
                "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" "
                "style=\"width:100%;border-collapse:collapse;margin:6px 0;\">"
                "<tr>"
                f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">Received: <strong>INR {escape(str(deposit_stmt.get('received', '0.00')))}</strong></td>"
                f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">Deducted: <strong>INR {escape(str(deposit_stmt.get('deducted', '0.00')))}</strong></td>"
                f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">Refund Due: <strong>INR {escape(str(deposit_stmt.get('refund_due', '0.00')))}</strong></td>"
                f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">Paid: <strong>INR {escape(str(deposit_stmt.get('refund_paid', '0.00')))}</strong></td>"
                f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">Balance: <strong>INR {escape(str(deposit_stmt.get('refund_balance', '0.00')))}</strong> ({escape(str(deposit_stmt.get('status', '')))})</td>"
                "</tr></table>"
                f"{ded_rows_html}</div>"
            )

        html_block = (
            "<div style=\"margin-top:16px;\">"
            f"<h3 style=\"margin:0 0 6px 0;font-size:14px;color:#0f172a;\">{escape(plan_up)} Contract Dates &amp; Payment Schedule ({escape(ref)})</h3>"
            f"{dates_html}{sched_html}</div>{deposit_html}"
        )
        return "\n".join(plain_lines) + deposit_plain, html_block, len(demands)

    # Default: SFEMI Advance EMI schedule
    emis = list(Emi.objects.filter(subscription=subscription).order_by("month_no")[:60])
    if not emis:
        return "", "", 0

    plain_lines = [f"--- SFEMI PAYMENT SCHEDULE ({ref}) ---", "Month | Due Date | Amount (INR) | Status"]
    html_rows = []
    for emi in emis:
        plain_lines.append(f"Month {emi.month_no} | {emi.due_date} | {_fmt_amt(emi.amount)} | {emi.status}")
        html_rows.append(
            "<tr>"
            f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">Month {escape(str(emi.month_no))}</td>"
            f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(emi.due_date))}</td>"
            f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;text-align:right;\">{escape(_fmt_amt(emi.amount))}</td>"
            f"<td style=\"padding:6px 8px;border:1px solid #e2e8f0;font-size:12px;\">{escape(str(emi.status))}</td>"
            "</tr>"
        )

    html_block = (
        "<div style=\"margin-top:16px;\">"
        f"<h3 style=\"margin:0 0 6px 0;font-size:14px;color:#0f172a;\">SFEMI Payment Schedule ({escape(ref)})</h3>"
        "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" "
        "style=\"width:100%;border-collapse:collapse;margin-top:8px;\">"
        "<thead><tr style=\"background:#f1f5f9;color:#0f172a;font-size:12px;\">"
        "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Month</th>"
        "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Due Date</th>"
        "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:right;\">Amount (INR)</th>"
        "<th style=\"padding:6px 8px;border:1px solid #e2e8f0;text-align:left;\">Status</th>"
        f"</tr></thead><tbody>{''.join(html_rows)}</tbody></table></div>"
    )
    return "\n".join(plain_lines), html_block, len(emis)


def _format_plan_subject_label(plan_label: str) -> str:
    raw = (plan_label or "").strip()
    if not raw:
        return "SFEMI"
    low = raw.lower()
    if low == "rent":
        return "Rent"
    if low == "lease":
        return "Lease"
    if low in {"emi", "sfemi", "advance emi"}:
        return "SFEMI"
    return raw[:1].upper() + raw[1:]


def _default_email_subject(*, event_type: str, ref: str, plan_label: str, product: str) -> str:
    ev = (event_type or "").strip().upper()
    ref_part = f" — {ref.strip()}" if (ref or "").strip() else ""
    pretty_plan = _format_plan_subject_label(plan_label)
    label_map = {
        "BILL_INVOICE": "Tax Invoice / Bill",
        "PAYMENT_RECEIPT": "Payment Receipt",
        "CONTRACT_CREATED": f"{pretty_plan} Contract",
        "CONTRACT_ACTIVATED": f"{pretty_plan} Contract & Schedule",
        "DEPOSIT_SETTLEMENT": f"{pretty_plan} Contract Closing & Security Deposit Settlement",
        "DUE_REMINDER": "Payment Due Reminder",
        "OUTSTANDING_REMINDER": "Outstanding Balance Reminder",
        "RENT_RECURRING_REMINDER": "Monthly Rent Reminder",
        "SFEMI_BATCH_ENTRY": "SFEMI Batch Enrollment Confirmation",
        "SFEMI_GROUP_PROMOTION": "SFEMI Monthly Promotional Benefit Update",
        "SFEMI_GROUP_DUE": "SFEMI Monthly Due Reminder",
        "DELIVERY_SCHEDULED": "Delivery Scheduled",
        "DELIVERED": "Product Handover Confirmation",
        "STAFF_SALARY_PAYMENT": "Salary Payment Receipt",
        "STAFF_PAYSLIP": "Monthly Salary Slip",
        "VENDOR_PO": "Purchase Order",
        "VENDOR_PURCHASE_BILL": "Purchase Bill Update",
    }
    base = label_map.get(ev, (product or "Message from Subidha Furniture").strip())
    return f"Subidha Furniture: {base}{ref_part}"[:180]


def _build_email_html(
    *,
    subject: str,
    text: str,
    from_name: str,
    schedule_html: str,
    attached_files: list[str],
    ref: str,
) -> str:
    brand = escape(from_name or "Subidha Furniture")
    safe_body = escape(text).replace("\n", "<br>")
    ref_badge = (
        f"<div style=\"font-size:12px;color:#e2e8f0;margin-top:4px;\">Reference: {escape(ref)}</div>"
        if (ref or "").strip()
        else ""
    )
    attach_html = ""
    if attached_files:
        items = "".join(
            f"<li style=\"margin:2px 0;font-size:12px;color:#334155;\">{escape(fn)}</li>"
            for fn in attached_files
        )
        attach_html = (
            "<div style=\"margin-top:16px;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;\">"
            "<div style=\"font-size:12px;font-weight:600;color:#0f172a;margin-bottom:4px;\">Attached Documents</div>"
            f"<ul style=\"margin:0;padding-left:18px;\">{items}</ul></div>"
        )

    return (
        "<!doctype html><html><body style=\"margin:0;padding:16px;background:#f1f5f9;"
        "font-family:Arial,Helvetica,sans-serif;color:#0f172a;\">"
        "<div style=\"max-width:680px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;"
        "border-radius:12px;overflow:hidden;\">"
        "<div style=\"background:#543310;color:#ffffff;padding:16px 20px;\">"
        f"<div style=\"font-size:18px;font-weight:700;letter-spacing:0.2px;\">{brand}</div>"
        f"{ref_badge}</div>"
        "<div style=\"padding:20px;\">"
        f"<div style=\"font-size:14px;line-height:1.6;color:#1e293b;\">{safe_body}</div>"
        f"{schedule_html}"
        f"{attach_html}"
        "<div style=\"margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;"
        f"font-size:11px;color:#64748b;\">Sent via {brand} official Gmail SMTP system. "
        "Please reply directly to this email if you need assistance.</div>"
        "</div></div></body></html>"
    )

User = get_user_model()


def _abs_or_rel_url(origin: str, path: str) -> str:
    clean_origin = (origin or "").strip().rstrip("/")
    if clean_origin and clean_origin.startswith(("http://", "https://")):
        return f"{clean_origin}{path}"
    return path


def _fmt_amt(val) -> str:
    try:
        return f"{Decimal(str(val or 0)):.2f}"
    except Exception:
        return "0.00"


def _phone_search_variants(raw_phone: str) -> list[str]:
    digits = "".join(ch for ch in (raw_phone or "") if ch.isdigit())
    variants = []
    if raw_phone:
        variants.append(raw_phone.strip())
    if len(digits) >= 10:
        last10 = digits[-10:]
        variants.extend([last10, f"91{last10}", f"+91{last10}", f"0{last10}"])
    elif digits:
        variants.append(digits)
    return list(dict.fromkeys(v for v in variants if v))


def _search_customers_and_snapshots(q: str, limit: int = 18) -> list[dict]:
    from accounting.models import CustomerOpeningOutstanding
    from billing.models import DirectSale

    results: list[dict] = []
    seen_keys: set[tuple[str, str]] = set()

    # 1. Registered DB Customers
    cust_qs = Customer.objects.select_related("user").order_by("-id")
    if q:
        cust_qs = cust_qs.filter(
            Q(name__icontains=q)
            | Q(phone__icontains=q)
            | Q(user__username__icontains=q)
            | Q(city__icontains=q)
        )
    for c in cust_qs[:limit]:
        phone_norm = normalize_phone_e164(c.phone)
        seen_keys.add((phone_norm, (c.name or "").strip().lower()))
        has_active_login = bool(getattr(c, "user_id", None) and getattr(getattr(c, "user", None), "is_active", False))
        username = getattr(getattr(c, "user", None), "username", "") or c.phone
        cust_email = (getattr(getattr(c, "user", None), "email", "") or "").strip() if getattr(c, "user_id", None) else ""
        results.append(
            {
                "id": c.id,
                "customer_id": c.id,
                "party_role": "CUSTOMER",
                "is_registered": has_active_login,
                "source_kind": "REGISTERED_CUSTOMER" if has_active_login else "OFFLINE_CUSTOMER",
                "source_label": "Registered Customer" if has_active_login else "Offline / Unregistered Customer",
                "name": c.name,
                "phone": c.phone,
                "email": cust_email,
                "username": username if has_active_login else "",
                "code": getattr(c, "customer_code", None) or f"CUST-{c.id}",
                "subtitle": f"{c.phone or 'No phone'} · {c.city or 'On file'} · {'Portal Active' if has_active_login else 'Message Only'}",
            }
        )

    # 2. Walk-in / Snapshot Customers from DirectSale
    ds_qs = DirectSale.objects.select_related("customer", "customer__user").filter(
        ~Q(customer_name_snapshot="") | ~Q(customer_phone_snapshot="")
    ).order_by("-sale_date", "-id")
    if q:
        ds_qs = ds_qs.filter(
            Q(customer_name_snapshot__icontains=q)
            | Q(customer_phone_snapshot__icontains=q)
            | Q(sale_no__icontains=q)
        )
    for ds in ds_qs[:25]:
        snap_name = (ds.customer_name_snapshot or getattr(ds.customer, "name", "") or "").strip()
        snap_phone = (ds.customer_phone_snapshot or getattr(ds.customer, "phone", "") or "").strip()
        if not snap_name and not snap_phone:
            continue
        key = (normalize_phone_e164(snap_phone), snap_name.lower())
        if key in seen_keys:
            continue
        seen_keys.add(key)
        ds_registered = bool(
            ds.customer_id
            and getattr(ds.customer, "user_id", None)
            and getattr(ds.customer.user, "is_active", False)
        )
        ds_email = (
            (getattr(getattr(ds.customer, "user", None), "email", "") or "").strip()
            if (ds.customer_id and getattr(ds.customer, "user_id", None))
            else ""
        )
        results.append(
            {
                "id": None,
                "customer_id": ds.customer_id,
                "direct_sale_id": ds.id,
                "party_role": "CUSTOMER",
                "is_registered": ds_registered,
                "source_kind": "SNAPSHOT_CUSTOMER",
                "source_label": "Walk-in / Direct Sale Customer",
                "name": snap_name or "Walk-in Customer",
                "phone": snap_phone,
                "email": ds_email,
                "username": "",
                "code": ds.sale_no or f"DS-{ds.id}",
                "subtitle": f"{snap_phone or 'No phone'} · Bill {ds.sale_no or ds.id} · Due ₹{_fmt_amt(ds.balance_total)}",
            }
        )
        if len(results) >= limit + 10:
            break

    # 3. Legacy / Migrated Opening Outstanding Customers
    leg_qs = CustomerOpeningOutstanding.objects.select_related("customer", "customer__user").filter(customer__isnull=True).order_by("-entry_date", "-id")
    if q:
        leg_qs = CustomerOpeningOutstanding.objects.select_related("customer", "customer__user").filter(
            Q(customer_name__icontains=q) | Q(phone__icontains=q)
        ).order_by("is_settled", "-entry_date", "-id")
    for op in leg_qs[:20]:
        key = (normalize_phone_e164(op.phone), (op.customer_name or "").strip().lower())
        if key in seen_keys:
            continue
        seen_keys.add(key)
        bal = max(Decimal("0.00"), (op.outstanding_amount or Decimal("0.00")) - (op.collected_amount or Decimal("0.00")))
        leg_registered = bool(
            op.customer_id
            and getattr(op.customer, "user_id", None)
            and getattr(op.customer.user, "is_active", False)
        )
        leg_email = (
            (getattr(getattr(op.customer, "user", None), "email", "") or "").strip()
            if (op.customer_id and getattr(op.customer, "user_id", None))
            else ""
        )
        results.append(
            {
                "id": op.customer_id,
                "customer_id": op.customer_id,
                "opening_outstanding_id": op.id,
                "party_role": "CUSTOMER",
                "is_registered": leg_registered,
                "source_kind": "LEGACY_CUSTOMER",
                "source_label": "Legacy / Migrated Customer",
                "name": op.customer_name,
                "phone": op.phone,
                "email": leg_email,
                "username": "",
                "code": f"LEG-{op.id}",
                "subtitle": f"{op.phone or 'No phone'} · Legacy Bal ₹{_fmt_amt(bal)}",
            }
        )
        if len(results) >= limit + 16:
            break

    return results[:limit + 16]


def _search_vendors(q: str, limit: int = 20) -> list[dict]:
    from accounting.models import Vendor

    qs = Vendor.objects.filter(is_active=True).order_by("name", "id")
    if q:
        qs = qs.filter(
            Q(name__icontains=q)
            | Q(display_name__icontains=q)
            | Q(vendor_code__icontains=q)
            | Q(phone__icontains=q)
            | Q(whatsapp__icontains=q)
            | Q(contact_person__icontains=q)
        )
    out = []
    for v in qs[:limit]:
        phone = (v.whatsapp or v.phone or "").strip()
        out.append(
            {
                "id": v.id,
                "party_role": "VENDOR",
                "source_kind": "VENDOR",
                "source_label": "Vendor / Supplier",
                "name": v.display_name or v.name,
                "phone": phone,
                "email": (getattr(v, "email", "") or "").strip(),
                "code": v.vendor_code or f"VND-{v.id}",
                "subtitle": f"{phone or 'No phone'} · {v.vendor_code or f'VND-{v.id}'}",
            }
        )
    return out


def _search_partners(q: str, limit: int = 20) -> list[dict]:
    from accounts.models import UserRole

    qs = User.objects.filter(role=UserRole.PARTNER).order_by("-is_active", "first_name", "username", "id")
    if q:
        qs = qs.filter(
            Q(username__icontains=q)
            | Q(first_name__icontains=q)
            | Q(last_name__icontains=q)
            | Q(phone__icontains=q)
            | Q(email__icontains=q)
        )
    out = []
    for u in qs[:limit]:
        full = f"{u.first_name or ''} {u.last_name or ''}".strip() or u.username
        cust_count = Customer.objects.filter(
            Q(created_by_partner_user=u) | Q(subscriptions__partner=u)
        ).distinct().count()
        out.append(
            {
                "id": u.id,
                "party_role": "PARTNER",
                "source_kind": "PARTNER",
                "source_label": "Partner / Agent",
                "name": full,
                "phone": getattr(u, "phone", "") or "",
                "email": (getattr(u, "email", "") or "").strip(),
                "username": u.username,
                "code": f"PRT-{u.id}",
                "customer_count": cust_count,
                "subtitle": f"{getattr(u, 'phone', '') or u.username} · {cust_count} customer(s)",
            }
        )
    return out


def _search_staff(q: str, limit: int = 20) -> list[dict]:
    from accounting.models import EmployeeProfile

    qs = EmployeeProfile.objects.filter(is_active=True).select_related("branch").order_by("name", "id")
    if q:
        qs = qs.filter(
            Q(name__icontains=q)
            | Q(employee_code__icontains=q)
            | Q(phone__icontains=q)
            | Q(designation__icontains=q)
            | Q(department__icontains=q)
        )
    out = []
    for emp in qs[:limit]:
        identity = getattr(emp, "staff_identity", None)
        identity_user = getattr(identity, "user", None) if identity else None
        username = getattr(identity_user, "username", "") if identity_user else ""
        staff_email = (getattr(identity_user, "email", "") or "").strip() if identity_user else ""
        out.append(
            {
                "id": emp.id,
                "party_role": "STAFF",
                "source_kind": "STAFF",
                "source_label": "Staff / Employee",
                "name": emp.name,
                "phone": emp.phone or "",
                "email": staff_email,
                "username": username,
                "code": emp.employee_code,
                "subtitle": f"{emp.employee_code} · {emp.designation or 'Staff'} · {emp.phone or 'No phone'}",
            }
        )
    return out


def _summarize_sale_lines(lines) -> str:
    bits = []
    for ln in lines[:5]:
        label = (
            getattr(ln, "item_name_snapshot", None)
            or getattr(ln, "description", None)
            or getattr(getattr(ln, "product", None), "name", None)
            or ""
        ).strip()
        if not label:
            continue
        qty = getattr(ln, "quantity", None)
        qty_txt = f" x{int(qty)}" if qty is not None and qty == int(qty) else (f" x{qty}" if qty is not None else "")
        bits.append(f"{label}{qty_txt}")
    return ", ".join(bits)[:160]


def _customer_documents_payload(*, party_id: int | None, phone: str, name: str, origin: str) -> dict:
    from accounting.models import CustomerOpeningOutstanding
    from billing.models import BillingInvoice, DirectSale, ReceiptDocument
    from contracts.models import Subscription
    from deliveries.models import SubscriptionDelivery
    from payments.models import Emi, Payment
    from service_desk.models import ServiceWarrantyRequest

    customer = Customer.objects.select_related("user").filter(pk=party_id).first() if party_id else None
    phone_variants = _phone_search_variants(phone or (customer.phone if customer else ""))
    is_registered_portal = bool(
        customer is not None
        and getattr(customer, "user_id", None)
        and getattr(getattr(customer, "user", None), "is_active", False)
    )

    bills: list[dict] = []
    inv_qs = (
        BillingInvoice.objects.select_related("direct_sale", "subscription")
        .prefetch_related("lines")
        .order_by("-invoice_date", "-id")
    )
    ds_qs = DirectSale.objects.prefetch_related("lines").order_by("-sale_date", "-id")
    if customer is not None:
        inv_filter = Q(customer=customer) | Q(direct_sale__customer=customer) | Q(subscription__customer=customer)
        ds_filter = Q(customer=customer)
        if phone_variants:
            inv_filter |= Q(direct_sale__customer_phone_snapshot__in=phone_variants)
            ds_filter |= Q(customer_phone_snapshot__in=phone_variants)
        inv_qs = inv_qs.filter(inv_filter)
        ds_qs = ds_qs.filter(ds_filter)
    elif phone_variants or name:
        inv_filter = Q()
        ds_filter = Q()
        if phone_variants:
            inv_filter |= Q(direct_sale__customer_phone_snapshot__in=phone_variants)
            ds_filter |= Q(customer_phone_snapshot__in=phone_variants)
        if name:
            inv_filter |= Q(direct_sale__customer_name_snapshot__iexact=name.strip())
            ds_filter |= Q(customer_name_snapshot__iexact=name.strip())
        inv_qs = inv_qs.filter(inv_filter)
        ds_qs = ds_qs.filter(ds_filter)
    else:
        inv_qs = inv_qs.none()
        ds_qs = ds_qs.none()

    seen_sale_ids: set[int] = set()
    for inv in inv_qs[:20]:
        if inv.direct_sale_id:
            seen_sale_ids.add(inv.direct_sale_id)
        record_registered = bool(
            is_registered_portal
            and (
                inv.customer_id == customer.id
                or (inv.direct_sale_id and inv.direct_sale.customer_id == customer.id)
                or (inv.subscription_id and inv.subscription.customer_id == customer.id)
            )
        )
        doc_path = (
            f"/customer/direct-sales/{inv.direct_sale_id}"
            if (record_registered and inv.direct_sale_id)
            else "/customer/invoices" if record_registered
            else ""
        )
        doc_no = inv.document_no or f"INV-{inv.id}"
        bills.append(
            {
                "id": inv.id,
                "direct_sale_id": inv.direct_sale_id,
                "document_no": doc_no,
                "date": str(inv.invoice_date),
                "amount": _fmt_amt(inv.grand_total),
                "paid_amount": _fmt_amt(inv.received_total),
                "balance": _fmt_amt(inv.balance_total),
                "status": inv.status,
                "items_summary": _summarize_sale_lines(inv.lines.all()),
                "is_registered": record_registered,
                "doc_url": _abs_or_rel_url(origin, doc_path) if doc_path else "",
                "pdf_api_path": f"/admin/invoices/{inv.id}/pdf/",
                "pdf_filename": f"invoice-{doc_no.replace('/', '-')}.pdf",
            }
        )
    for ds in ds_qs[:20]:
        if ds.id in seen_sale_ids:
            continue
        record_registered = bool(is_registered_portal and ds.customer_id == customer.id)
        doc_path = f"/customer/direct-sales/{ds.id}" if record_registered else ""
        doc_no = ds.sale_no or f"DS-{ds.id}"
        bills.append(
            {
                "id": ds.id,
                "direct_sale_id": ds.id,
                "document_no": doc_no,
                "date": str(ds.sale_date),
                "amount": _fmt_amt(ds.grand_total),
                "paid_amount": _fmt_amt(ds.received_total),
                "balance": _fmt_amt(ds.balance_total),
                "status": ds.status,
                "items_summary": _summarize_sale_lines(ds.lines.all()),
                "is_registered": record_registered,
                "doc_url": _abs_or_rel_url(origin, doc_path) if doc_path else "",
                "pdf_api_path": f"/billing/direct-sales/{ds.id}/pdf/",
                "pdf_filename": f"invoice-{doc_no.replace('/', '-')}.pdf",
            }
        )

    receipts: list[dict] = []
    rct_qs = ReceiptDocument.objects.order_by("-receipt_date", "-id")
    if customer is not None:
        rct_q = Q(customer=customer)
        if phone_variants:
            rct_q |= Q(customer_phone_snapshot__in=phone_variants)
        rct_qs = rct_qs.filter(rct_q)
    elif phone_variants or name:
        rct_q = Q()
        if phone_variants:
            rct_q |= Q(customer_phone_snapshot__in=phone_variants)
        if name:
            rct_q |= Q(customer_name_snapshot__iexact=name.strip())
        rct_qs = rct_qs.filter(rct_q)
    else:
        rct_qs = rct_qs.none()

    for r in rct_qs[:20]:
        record_registered = bool(is_registered_portal and r.customer_id == customer.id)
        doc_path = (
            f"/customer/payments/{r.payment_id}"
            if (record_registered and r.payment_id)
            else "/customer/receipts" if record_registered
            else ""
        )
        rcpt_no = r.receipt_no or f"RCT-{r.id}"
        receipts.append(
            {
                "id": r.id,
                "receipt_no": rcpt_no,
                "date": str(r.receipt_date),
                "amount": _fmt_amt(r.amount),
                "payment_mode": str(r.receipt_type or "Payment"),
                "ref": r.source_reference or rcpt_no,
                "is_registered": record_registered,
                "doc_url": _abs_or_rel_url(origin, doc_path) if doc_path else "",
                "pdf_api_path": f"/admin/receipts/{r.id}/pdf/",
                "pdf_filename": f"receipt-{rcpt_no.replace('/', '-')}.pdf",
            }
        )
    if is_registered_portal and not receipts:
        for p in Payment.objects.filter(customer=customer).select_related("subscription").order_by("-payment_date", "-id")[:15]:
            receipts.append(
                {
                    "id": p.id,
                    "receipt_no": getattr(p, "reference_no", "") or f"PAY-{p.id}",
                    "date": str(p.payment_date),
                    "amount": _fmt_amt(p.amount),
                    "payment_mode": str(p.method or "CASH"),
                    "ref": getattr(p.subscription, "subscription_number", "") or f"PAY-{p.id}",
                    "is_registered": True,
                    "doc_url": _abs_or_rel_url(origin, f"/customer/payments/{p.id}"),
                    "pdf_api_path": "",
                    "pdf_filename": "",
                }
            )

    contracts: list[dict] = []
    emis_due: list[dict] = []
    deliveries: list[dict] = []
    if customer is not None:
        sub_qs = (
            Subscription.objects.filter(customer=customer)
            .select_related("product", "lucky_id", "batch")
            .order_by("-id")
        )
        next_due_by_sub: dict[int, str] = {}
        for em in (
            Emi.objects.filter(subscription__customer=customer, status__in=["PENDING", "OVERDUE"])
            .order_by("due_date", "month_no")
            .values("subscription_id", "due_date")
        ):
            sid = em["subscription_id"]
            if sid not in next_due_by_sub and em["due_date"]:
                next_due_by_sub[sid] = str(em["due_date"])
        for s in sub_qs[:20]:
            ref = getattr(s, "subscription_number", None) or getattr(s, "contract_reference", None) or f"SUB-{s.id}"
            plan_up = str(s.plan_type).upper()
            if plan_up == "RENT":
                pdf_api = f"/admin/rent-contracts/{s.id}/pdf/"
            elif plan_up == "LEASE":
                pdf_api = f"/admin/lease-contracts/{s.id}/pdf/"
            else:
                pdf_api = f"/admin/subscriptions/{s.id}/contract-pdf/"
            batch_obj = getattr(s, "batch", None)
            billing_day = (
                str(getattr(batch_obj, "draw_day", "") or "")
                if batch_obj is not None
                else (str(s.start_date.day) if getattr(s, "start_date", None) else "")
            )
            contracts.append(
                {
                    "id": s.id,
                    "ref": ref,
                    "plan_type": str(s.plan_type),
                    "product": getattr(s.product, "name", "") or "Furniture Plan",
                    "monthly_amount": _fmt_amt(s.monthly_amount),
                    "total_amount": _fmt_amt(s.total_amount),
                    "tenure": str(s.tenure_months),
                    "status": str(s.status),
                    "sfemi_id": str(getattr(getattr(s, "lucky_id", None), "lucky_number", "") or ""),
                    "batch_code": str(getattr(batch_obj, "batch_code", "") or ""),
                    "billing_day": billing_day,
                    "next_due_date": next_due_by_sub.get(s.id, ""),
                    "start_date": str(s.start_date),
                    "is_registered": is_registered_portal,
                    "doc_url": _abs_or_rel_url(origin, "/customer/contracts") if is_registered_portal else "",
                    "pdf_api_path": pdf_api,
                    "pdf_filename": f"contract-{ref.replace('/', '-')}.pdf",
                }
            )
        for e in (
            Emi.objects.filter(subscription__customer=customer, status__in=["PENDING", "OVERDUE"])
            .select_related("subscription")
            .order_by("due_date", "month_no")[:15]
        ):
            ref = getattr(e.subscription, "subscription_number", None) or f"SUB-{e.subscription_id}"
            emis_due.append(
                {
                    "id": e.id,
                    "ref": ref,
                    "month_no": e.month_no,
                    "due_date": str(e.due_date),
                    "amount": _fmt_amt(e.amount),
                    "status": str(e.status),
                    "is_registered": is_registered_portal,
                    "doc_url": _abs_or_rel_url(origin, "/customer/emis") if is_registered_portal else "",
                }
            )
        for d in (
            SubscriptionDelivery.objects.filter(subscription__customer=customer)
            .select_related("subscription", "subscription__product")
            .order_by("-id")[:15]
        ):
            deliveries.append(
                {
                    "id": d.id,
                    "delivery_reference": d.delivery_reference,
                    "status": str(d.status),
                    "product": getattr(getattr(d.subscription, "product", None), "name", "") or "Product",
                    "scheduled_date": str(d.scheduled_date or ""),
                    "is_registered": is_registered_portal,
                    "doc_url": _abs_or_rel_url(origin, f"/customer/deliveries/{d.id}") if is_registered_portal else "",
                    "pdf_api_path": f"/admin/deliveries/{d.id}/pdf/",
                    "pdf_filename": f"delivery-{(d.delivery_reference or f'DLV-{d.id}').replace('/', '-')}.pdf",
                }
            )

    service_cases: list[dict] = []
    srv_q = Q()
    if customer is not None:
        srv_q |= Q(customer=customer)
    if phone_variants:
        srv_q |= Q(customer_phone__in=phone_variants)
    if srv_q:
        for sr in ServiceWarrantyRequest.objects.filter(srv_q).order_by("-id")[:15]:
            sr_registered = bool(is_registered_portal and sr.customer_id == customer.id)
            service_cases.append(
                {
                    "id": sr.id,
                    "request_no": sr.request_no,
                    "status": str(sr.status),
                    "service_mode": str(sr.service_mode),
                    "product": sr.product_name_snapshot or getattr(getattr(sr, "product", None), "name", "") or "Product",
                    "issue_title": getattr(sr, "issue_title", "") or str(sr.service_category),
                    "total_charge": _fmt_amt(getattr(sr, "total_service_charge", 0)),
                    "is_registered": sr_registered,
                    "doc_url": _abs_or_rel_url(origin, "/customer/warranty/service-history") if sr_registered else "",
                }
            )

    outstandings: list[dict] = []
    op_q = Q()
    if customer is not None:
        op_q |= Q(customer=customer)
    if phone_variants:
        op_q |= Q(phone__in=phone_variants)
    if not customer and name:
        op_q |= Q(customer_name__iexact=name.strip())
    if op_q:
        for op in CustomerOpeningOutstanding.objects.filter(op_q, is_settled=False).order_by("-entry_date")[:10]:
            bal = max(Decimal("0.00"), (op.outstanding_amount or Decimal("0.00")) - (op.collected_amount or Decimal("0.00")))
            op_registered = bool(is_registered_portal and op.customer_id == customer.id)
            outstandings.append(
                {
                    "id": op.id,
                    "ref": f"LEG-{op.id}",
                    "customer_name": op.customer_name,
                    "balance": _fmt_amt(bal),
                    "due_date": str(op.outstanding_due_date or op.entry_date),
                    "is_registered": op_registered,
                    "doc_url": _abs_or_rel_url(origin, "/customer/account-statement") if op_registered else "",
                }
            )
    for b in bills:
        if Decimal(b["balance"]) > Decimal("0.00"):
            outstandings.append(
                {
                    "id": b["id"],
                    "ref": b["document_no"],
                    "customer_name": name or (customer.name if customer else "Customer"),
                    "balance": b["balance"],
                    "due_date": b["date"],
                    "is_registered": b.get("is_registered", False),
                    "doc_url": b["doc_url"],
                    "pdf_api_path": b.get("pdf_api_path", ""),
                    "pdf_filename": b.get("pdf_filename", ""),
                }
            )

    credentials = None
    if is_registered_portal:
        credentials = {
            "username": customer.user.username,
            "code": getattr(customer, "customer_code", None) or f"CUST-{customer.id}",
            "portal_url": _abs_or_rel_url(origin, "/login"),
        }

    return {
        "role": "CUSTOMER",
        "is_registered": is_registered_portal,
        "email": (getattr(getattr(customer, "user", None), "email", "") or "").strip()
        if (customer is not None and getattr(customer, "user_id", None))
        else "",
        "credentials": credentials,
        "bills_invoices": bills,
        "receipts": receipts,
        "contracts": contracts,
        "emis_due": emis_due,
        "deliveries": deliveries,
        "service_warranty": service_cases,
        "outstandings": outstandings,
    }


def _vendor_documents_payload(*, party_id: int | None, origin: str) -> dict:
    from accounting.models import Vendor
    from inventory.models import PurchaseBill, PurchaseOrder, VendorBill, VendorPayment

    vendor = Vendor.objects.filter(pk=party_id).first() if party_id else None
    if vendor is None:
        return {"role": "VENDOR", "vendor_pos": [], "vendor_bills": [], "vendor_payments": [], "outstanding": "0.00"}

    pos = []
    for po in PurchaseOrder.objects.filter(vendor=vendor).prefetch_related("lines").order_by("-po_date", "-id")[:20]:
        total = sum(
            ((ln.quantity or 0) * (ln.unit_cost or 0) + (ln.tax_amount or 0))
            for ln in po.lines.all()
        )
        pos.append(
            {
                "id": po.id,
                "po_no": po.po_no,
                "date": str(po.po_date),
                "expected_date": str(po.expected_date or po.po_date),
                "amount": _fmt_amt(total),
                "status": str(po.status),
                "doc_url": _abs_or_rel_url(origin, "/vendor/orders"),
            }
        )

    bills = []
    for b in PurchaseBill.objects.filter(vendor=vendor).order_by("-bill_date", "-id")[:20]:
        bills.append(
            {
                "id": b.id,
                "bill_no": b.bill_no,
                "date": str(b.bill_date),
                "amount": _fmt_amt(b.grand_total),
                "status": str(b.status),
                "po_ref": "",
                "doc_url": _abs_or_rel_url(origin, "/vendor/documents"),
            }
        )
    for vb in VendorBill.objects.filter(vendor=vendor).select_related("purchase_order").order_by("-bill_date", "-id")[:10]:
        bills.append(
            {
                "id": vb.id,
                "bill_no": vb.bill_no,
                "date": str(vb.bill_date),
                "amount": _fmt_amt(vb.grand_total),
                "status": str(vb.status),
                "po_ref": getattr(vb.purchase_order, "po_no", "") if vb.purchase_order_id else "",
                "doc_url": _abs_or_rel_url(origin, "/vendor/documents"),
            }
        )

    payments = []
    for vp in VendorPayment.objects.filter(vendor=vendor).select_related("finance_account").order_by("-payment_date", "-id")[:20]:
        payments.append(
            {
                "id": vp.id,
                "payment_no": vp.payment_no,
                "date": str(vp.payment_date),
                "amount": _fmt_amt(vp.amount),
                "payment_mode": getattr(vp.finance_account, "name", "Bank / Cash"),
                "receipt": vp.reference_no or vp.payment_no,
                "status": str(vp.status),
                "doc_url": _abs_or_rel_url(origin, "/vendor/outstanding"),
            }
        )

    billed_total = (
        PurchaseBill.objects.filter(vendor=vendor).exclude(status="CANCELLED").aggregate(s=Sum("grand_total"))["s"]
        or Decimal("0.00")
    ) + (
        VendorBill.objects.filter(vendor=vendor).exclude(status="CANCELLED").aggregate(s=Sum("grand_total"))["s"]
        or Decimal("0.00")
    )
    paid_total = VendorPayment.objects.filter(vendor=vendor).exclude(status="CANCELLED").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
    outstanding = max(Decimal("0.00"), billed_total - paid_total)

    return {
        "role": "VENDOR",
        "email": (getattr(vendor, "email", "") or "").strip(),
        "vendor_pos": pos,
        "vendor_bills": bills,
        "vendor_payments": payments,
        "outstanding": _fmt_amt(outstanding),
        "ledger_url": _abs_or_rel_url(origin, "/vendor/ledger"),
    }


def _partner_documents_payload(*, party_id: int | None, origin: str) -> dict:
    from accounts.models import UserRole
    from commissions.models import Commission
    from contracts.models import Subscription
    from payments.models import Payment

    partner = User.objects.filter(pk=party_id, role=UserRole.PARTNER).first() if party_id else None
    if partner is None:
        return {
            "role": "PARTNER",
            "partner_customers": [],
            "partner_customer_payments": [],
            "partner_commissions": [],
            "customer_summary": "",
        }

    cust_qs = (
        Customer.objects.filter(Q(created_by_partner_user=partner) | Q(subscriptions__partner=partner))
        .distinct()
        .order_by("name")
    )
    customers_list = []
    for c in cust_qs[:30]:
        active_subs = Subscription.objects.filter(customer=c, status__in=["ACTIVE", "PENDING_APPROVAL"]).count()
        customers_list.append(
            {
                "id": c.id,
                "name": c.name,
                "phone": c.phone,
                "kyc_status": str(c.kyc_status),
                "active_contracts": active_subs,
            }
        )

    active_contracts_total = Subscription.objects.filter(partner=partner, status="ACTIVE").count()
    summary_lines = [f"• {c['name']} ({c['phone']}) - KYC {c['kyc_status']}" for c in customers_list[:6]]
    if len(customers_list) > 6:
        summary_lines.append(f"...and {len(customers_list) - 6} more customer(s).")

    customer_payments = []
    pay_qs = (
        Payment.objects.filter(Q(subscription__partner=partner) | Q(customer__created_by_partner_user=partner))
        .select_related("customer", "subscription")
        .order_by("-payment_date", "-id")[:20]
    )
    for p in pay_qs:
        sub_ref = getattr(p.subscription, "subscription_number", None) or (f"SUB-{p.subscription_id}" if p.subscription_id else "—")
        comm_obj = getattr(p, "commission", None)
        customer_payments.append(
            {
                "id": p.id,
                "customer_name": getattr(p.customer, "name", "Customer"),
                "ref": sub_ref,
                "date": str(p.payment_date),
                "paid_amount": _fmt_amt(p.amount),
                "commission_amount": _fmt_amt(getattr(comm_obj, "commission_amount", 0)),
                "receipt": p.reference_no or f"PAY-{p.id}",
                "doc_url": _abs_or_rel_url(origin, "/partner/payments"),
            }
        )

    commissions = []
    for cm in (
        Commission.objects.filter(partner=partner)
        .select_related("subscription", "subscription__customer")
        .order_by("-created_at")[:20]
    ):
        commissions.append(
            {
                "id": cm.id,
                "amount": _fmt_amt(cm.commission_amount),
                "status": str(cm.status),
                "date": cm.created_at.strftime("%Y-%m-%d") if cm.created_at else str(timezone.localdate()),
                "customer_name": getattr(getattr(cm.subscription, "customer", None), "name", "") if cm.subscription_id else "",
                "ref": getattr(cm.subscription, "subscription_number", "") if cm.subscription_id else f"COM-{cm.id}",
                "doc_url": _abs_or_rel_url(origin, "/partner/commissions"),
            }
        )

    pending_comm = Commission.objects.filter(partner=partner, status="PENDING").aggregate(s=Sum("commission_amount"))["s"] or Decimal("0.00")

    return {
        "role": "PARTNER",
        "email": (getattr(partner, "email", "") or "").strip(),
        "partner_customers": customers_list,
        "customer_count": len(customers_list),
        "active_contracts": active_contracts_total,
        "customer_summary": "\n".join(summary_lines) or "No attached customers yet.",
        "partner_customer_payments": customer_payments,
        "partner_commissions": commissions,
        "pending_commission": _fmt_amt(pending_comm),
        "customers_url": _abs_or_rel_url(origin, "/partner/customers"),
        "ledger_url": _abs_or_rel_url(origin, "/partner/finance"),
    }


def _staff_documents_payload(*, party_id: int | None, origin: str) -> dict:
    from accounting.models import EmployeeAttendance, EmployeeProfile, SalaryPayment, SalarySheet, StaffAdvance

    emp = EmployeeProfile.objects.filter(pk=party_id).first() if party_id else None
    if emp is None:
        return {
            "role": "STAFF",
            "staff_payslips": [],
            "staff_salary_payments": [],
            "staff_advances": [],
            "attendance_summary": None,
            "credentials": None,
        }

    payslips = []
    for sh in SalarySheet.objects.filter(employee=emp).order_by("-year", "-month", "-id")[:20]:
        paid = sum((p.amount or Decimal("0.00")) for p in sh.salary_payments.all())
        bal = max(Decimal("0.00"), (sh.net_amount or Decimal("0.00")) - paid)
        payslips.append(
            {
                "id": sh.id,
                "period": f"{sh.year}-{int(sh.month):02d}",
                "net_amount": _fmt_amt(sh.net_amount),
                "paid_amount": _fmt_amt(paid),
                "balance": _fmt_amt(bal),
                "status": str(sh.status),
                "doc_url": _abs_or_rel_url(origin, f"/staff/payslips/{sh.id}"),
                "pdf_api_path": f"/admin/hr/payroll/{sh.id}/payslip-pdf/",
                "pdf_filename": f"salary-slip-{sh.year}-{int(sh.month):02d}.pdf",
            }
        )

    salary_payments = []
    for sp in SalaryPayment.objects.filter(salary_sheet__employee=emp).select_related("salary_sheet", "finance_account").order_by("-payment_date", "-id")[:20]:
        sh = sp.salary_sheet
        paid_tot = sum((p.amount or Decimal("0.00")) for p in sh.salary_payments.all())
        bal = max(Decimal("0.00"), (sh.net_amount or Decimal("0.00")) - paid_tot)
        salary_payments.append(
            {
                "id": sp.id,
                "sheet_id": sh.id,
                "period": f"{sh.year}-{int(sh.month):02d}",
                "date": str(sp.payment_date),
                "amount": _fmt_amt(sp.amount),
                "balance": _fmt_amt(bal),
                "payment_mode": getattr(sp.finance_account, "name", "Cash / Bank"),
                "receipt": sp.reference_no or f"SPR-{sp.id}",
                "doc_url": _abs_or_rel_url(origin, f"/staff/payslips/{sh.id}"),
                "pdf_api_path": f"/admin/hr/salary-payments/{sp.id}/receipt-pdf/",
                "pdf_filename": f"salary-receipt-{sp.id}.pdf",
            }
        )

    today = timezone.localdate()
    att_qs = EmployeeAttendance.objects.filter(employee=emp, attendance_date__year=today.year, attendance_date__month=today.month)
    present_days = att_qs.filter(status__in=["PRESENT", "HALF_DAY", "LATE"]).count()
    absent_days = att_qs.filter(status="ABSENT").count()
    overtime_hrs = att_qs.aggregate(s=Sum("overtime_hours"))["s"] or Decimal("0.00")

    advances = []
    for adv in StaffAdvance.objects.filter(employee=emp).order_by("-request_date", "-id")[:10]:
        advances.append(
            {
                "id": adv.id,
                "date": str(adv.request_date),
                "amount": _fmt_amt(adv.amount),
                "recovered_amount": _fmt_amt(adv.recovered_amount),
                "balance": _fmt_amt(adv.outstanding_amount),
                "status": str(adv.status),
            }
        )

    identity = getattr(emp, "staff_identity", None)
    identity_user = getattr(identity, "user", None) if identity else None
    username = getattr(identity_user, "username", "") if identity_user else ""
    staff_email = (getattr(identity_user, "email", "") or "").strip() if identity_user else ""
    return {
        "role": "STAFF",
        "email": staff_email,
        "staff_payslips": payslips,
        "staff_salary_payments": salary_payments,
        "staff_advances": advances,
        "attendance_summary": {
            "period": today.strftime("%b %Y"),
            "present_days": str(present_days),
            "absent_days": str(absent_days),
            "overtime_hours": _fmt_amt(overtime_hrs),
        },
        "credentials": {
            "username": username or emp.phone or emp.employee_code,
            "code": emp.employee_code,
            "base_rate": _fmt_amt(emp.base_salary or emp.daily_wage_rate or emp.hourly_wage_rate or 0),
            "portal_url": _abs_or_rel_url(origin, "/login"),
            "doc_url": _abs_or_rel_url(origin, "/staff/profile"),
        },
    }


class WhatsAppMessageSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True, default="")
    event_label = serializers.CharField(source="get_event_type_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    subscription_number = serializers.CharField(
        source="subscription.subscription_number", read_only=True, default=""
    )
    sent_by_username = serializers.CharField(source="sent_by.username", read_only=True, default="")
    wa_link = serializers.SerializerMethodField()
    web_link = serializers.SerializerMethodField()

    def get_wa_link(self, obj):
        return build_wa_me_link(obj.phone_e164, obj.body)

    def get_web_link(self, obj):
        return build_whatsapp_web_link(obj.phone_e164, obj.body)

    class Meta:
        model = WhatsAppMessage
        fields = [
            "id",
            "event_type",
            "event_label",
            "status",
            "status_label",
            "customer",
            "customer_name",
            "subscription",
            "subscription_number",
            "phone",
            "phone_e164",
            "body",
            "wa_link",
            "web_link",
            "opted_in_snapshot",
            "source_model",
            "source_id",
            "opened_at",
            "sent_at",
            "sent_by_username",
            "skip_reason",
            "created_at",
        ]
        read_only_fields = fields


class WhatsAppMessageViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsCashierOrAdmin]
    serializer_class = WhatsAppMessageSerializer

    def get_queryset(self):
        qs = WhatsAppMessage.objects.select_related("customer", "subscription", "sent_by")
        params = self.request.query_params
        status_filter = (params.get("status") or "").strip().upper()
        if status_filter == "PENDING":
            qs = qs.filter(status__in=[WhatsAppMessageStatus.QUEUED, WhatsAppMessageStatus.OPENED])
        elif status_filter:
            qs = qs.filter(status=status_filter)
        event_type = (params.get("event_type") or "").strip().upper()
        if event_type:
            qs = qs.filter(event_type=event_type)
        search = (params.get("search") or "").strip()
        if search:
            qs = qs.filter(
                Q(customer__name__icontains=search)
                | Q(phone_e164__icontains=search)
                | Q(body__icontains=search)
                | Q(subscription__subscription_number__icontains=search)
            )
        return qs.order_by("-id")

    @action(detail=False, methods=["get"], url_path="summary")
    def summary(self, request):
        counts = WhatsAppMessage.objects.aggregate(
            queued=Count("id", filter=Q(status=WhatsAppMessageStatus.QUEUED)),
            opened=Count("id", filter=Q(status=WhatsAppMessageStatus.OPENED)),
            sent=Count("id", filter=Q(status=WhatsAppMessageStatus.SENT)),
            skipped=Count("id", filter=Q(status=WhatsAppMessageStatus.SKIPPED)),
        )
        counts["pending"] = counts["queued"] + counts["opened"]
        counts["event_types"] = [
            {"value": value, "label": label} for value, label in WhatsAppEventType.choices
        ]
        return Response(counts)

    @action(detail=False, methods=["get"], url_path="party-search")
    def party_search(self, request):
        """Search recipients across Customers (DB + Walk-in Snapshots + Legacy), Vendors, Partners & Staff."""
        role = (request.query_params.get("role") or "CUSTOMER").strip().upper()
        q = (request.query_params.get("q") or "").strip()

        if role == "VENDOR":
            rows = _search_vendors(q)
        elif role == "PARTNER":
            rows = _search_partners(q)
        elif role == "STAFF":
            rows = _search_staff(q)
        elif role == "ALL":
            rows = (
                _search_customers_and_snapshots(q, limit=8)
                + _search_vendors(q, limit=6)
                + _search_partners(q, limit=6)
                + _search_staff(q, limit=6)
            )
        else:
            rows = _search_customers_and_snapshots(q)

        return Response({"role": role, "count": len(rows), "results": rows})

    @action(detail=False, methods=["get"], url_path="party-documents")
    def party_documents(self, request):
        """Return prefill documents, links, and financial context for any Customer/Vendor/Partner/Staff."""
        role = (request.query_params.get("role") or "CUSTOMER").strip().upper()
        party_id_raw = request.query_params.get("party_id")
        party_id = int(party_id_raw) if (party_id_raw and str(party_id_raw).isdigit()) else None
        phone = (request.query_params.get("phone") or "").strip()
        name = (request.query_params.get("name") or "").strip()
        origin = (request.query_params.get("origin") or "").strip()

        if role == "VENDOR":
            payload = _vendor_documents_payload(party_id=party_id, origin=origin)
        elif role == "PARTNER":
            payload = _partner_documents_payload(party_id=party_id, origin=origin)
        elif role == "STAFF":
            payload = _staff_documents_payload(party_id=party_id, origin=origin)
        else:
            payload = _customer_documents_payload(party_id=party_id, phone=phone, name=name, origin=origin)
        return Response(payload)

    @action(detail=True, methods=["post"], url_path="open")
    def open(self, request, pk=None):
        message = get_object_or_404(WhatsAppMessage, pk=pk)
        try:
            return Response(open_message(message=message, performed_by=request.user))
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=["post"], url_path="mark-sent")
    def mark_sent(self, request, pk=None):
        message = get_object_or_404(WhatsAppMessage, pk=pk)
        try:
            message = mark_sent(message=message, performed_by=request.user)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(message).data)

    @action(detail=True, methods=["post"], url_path="skip")
    def skip(self, request, pk=None):
        message = get_object_or_404(WhatsAppMessage, pk=pk)
        try:
            message = skip_message(
                message=message,
                performed_by=request.user,
                reason=str(request.data.get("reason") or ""),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(message).data)

    @action(detail=False, methods=["post"], url_path="compose")
    def compose(self, request):
        """Queue a direct message to a customer or any party / direct phone number."""
        from contracts.models import Subscription

        text = str(request.data.get("text") or "").strip()
        customer_id = request.data.get("customer")
        subscription_id = request.data.get("subscription")
        phone = str(request.data.get("phone") or "").strip()
        recipient_name = str(request.data.get("name") or request.data.get("recipient_name") or "").strip()
        event_type = str(request.data.get("event_type") or WhatsAppEventType.CUSTOM).strip()

        customer = Customer.objects.filter(pk=customer_id).first() if customer_id else None
        subscription = Subscription.objects.filter(pk=subscription_id).first() if subscription_id else None

        if not customer and not phone:
            return Response(
                {"detail": "Either an existing customer or a mobile phone number is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        target_phone = phone or (customer.phone if customer else "")
        if not target_phone:
            return Response(
                {"detail": "A valid phone number is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        context_data = dict(request.data.get("context") or {})
        if text:
            context_data["text"] = text
        if recipient_name:
            context_data["name"] = recipient_name
        elif customer:
            context_data.setdefault("name", customer.name)

        for field in (
            "amount",
            "ref",
            "receipt",
            "date",
            "due_date",
            "batch_code",
            "billing_day",
            "language",
            "penalty_amount",
            "deduction_amount",
            "net_amount",
            "gps_link",
            "driver_info",
            "material_summary",
            "piece_count",
            "rate_per_unit",
            "partner_code",
            "commission_rate",
            "product",
            "doc_url",
            "offer_text",
            "delivery_date",
            "payment_mode",
            "balance",
            "recovered_amount",
            "present_days",
            "absent_days",
            "overtime_hours",
            "customer_name",
            "period",
            "username",
            "password_hint",
            "portal_url",
            "tenure",
            "sfemi_id",
            "status",
            "reason",
            "po_ref",
            "customer_count",
            "active_contracts",
            "customer_summary",
            "paid_amount",
            "month",
            "plan_label",
            "items_summary",
        ):
            if field in request.data and request.data[field] is not None:
                context_data[field] = str(request.data[field])

        language = str(request.data.get("language") or context_data.get("language") or "en").strip().lower()
        raw_send_push = request.data.get("send_push", True)
        if isinstance(raw_send_push, bool):
            send_push = raw_send_push
        else:
            send_push = str(raw_send_push).strip().lower() not in {"false", "0", "no", "off"}
        message = queue_whatsapp_message(
            event_type=event_type,
            customer=customer,
            subscription=subscription,
            phone=target_phone,
            context=context_data,
            source_model=str(request.data.get("source_model") or "WhatsAppDirect"),
            source_id=str(request.data.get("source_id") or ""),
            language=language,
            send_push=send_push,
        )

        if message is None:
            return Response(
                {"detail": "Could not queue WhatsApp message. Check phone number format."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = self.get_serializer(message).data
        data["link"] = build_wa_me_link(message.phone_e164, message.body)
        data["web_link"] = build_whatsapp_web_link(message.phone_e164, message.body)
        return Response(data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="email-status")
    def email_status(self, request):
        """Read-only Gmail SMTP readiness indicator (DB settings first, then backend/.env)."""
        effective = get_effective_email_smtp_status()
        return Response(
            {
                "enabled": effective["enabled"],
                "configured": effective["configured"],
                "source": effective["source"],
                "smtp_host": effective["smtp_host"],
                "from_email": effective["from_email"],
                "from_name": effective["from_name"],
                "settings_path": "/admin/settings/business-setup/email-smtp",
                "reason": effective["reason"],
            }
        )

    @action(detail=False, methods=["post"], url_path="send-email")
    def send_email(self, request):
        """Send an invoice, contract, EMI/rent schedule, or message via configured Gmail SMTP."""
        from contracts.models import Subscription

        effective = get_effective_email_smtp_status()
        settings_obj = effective["settings_obj"]
        if not effective["enabled"]:
            return Response(
                {
                    "detail": (
                        "Gmail SMTP is not enabled or configured yet. "
                        "Configure it in backend/.env or Settings → Business Setup → Email SMTP."
                    ),
                    "code": "SMTP_NOT_ENABLED",
                    "settings_path": "/admin/settings/business-setup/email-smtp",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        recipient_email = str(request.data.get("email") or "").strip()
        try:
            validate_email(recipient_email)
        except DjangoValidationError:
            return Response(
                {"detail": "Please enter a valid Gmail / email address."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        text = str(request.data.get("text") or "").strip()
        if not text:
            return Response(
                {"detail": "Message body cannot be empty."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        event_type = str(request.data.get("event_type") or WhatsAppEventType.CUSTOM).strip()
        recipient_name = str(request.data.get("name") or request.data.get("recipient_name") or "").strip()
        phone = str(request.data.get("phone") or "").strip()
        ref = str(request.data.get("ref") or "").strip()
        plan_label = str(request.data.get("plan_label") or "").strip()
        product = str(request.data.get("product") or "").strip()
        source_model = str(request.data.get("source_model") or "HybridCommunicator").strip()
        source_id = str(request.data.get("source_id") or "").strip()
        attach_pdf = _parse_bool_flag(request.data.get("attach_pdf"), default=True)
        include_schedule = _parse_bool_flag(request.data.get("include_schedule"), default=True)
        also_queue_whatsapp = _parse_bool_flag(request.data.get("also_queue_whatsapp"), default=False)
        send_push = _parse_bool_flag(request.data.get("send_push"), default=True)
        language = str(request.data.get("language") or "en").strip().lower()

        customer_id = request.data.get("customer")
        customer = (
            Customer.objects.filter(pk=int(customer_id)).first()
            if (customer_id and str(customer_id).isdigit())
            else None
        )

        subscription_id = request.data.get("subscription")
        subscription = None
        if subscription_id and str(subscription_id).isdigit():
            subscription = Subscription.objects.filter(pk=int(subscription_id)).first()
        elif source_model.lower() == "subscription" and source_id.isdigit():
            subscription = Subscription.objects.filter(pk=int(source_id)).first()

        pdf_api_path = str(request.data.get("pdf_api_path") or "").strip()
        pdf_filename = str(request.data.get("pdf_filename") or "").strip()
        if not pdf_api_path and subscription is not None and attach_pdf:
            pdf_api_path = _auto_contract_pdf_path(subscription)

        attachments: list[tuple[str, bytes, str]] = []
        attached_files: list[str] = []
        linked_sub_id: int | None = None

        if attach_pdf and pdf_api_path:
            try:
                safe_name, pdf_bytes, linked_sub_id = _resolve_internal_pdf_attachment(
                    pdf_api_path, pdf_filename
                )
            except ValueError as exc:
                return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            if safe_name and pdf_bytes:
                attachments.append((safe_name, pdf_bytes, "application/pdf"))
                attached_files.append(safe_name)

        if subscription is None and linked_sub_id is not None:
            subscription = Subscription.objects.filter(pk=linked_sub_id).first()

        uploaded_file = request.FILES.get("attachment")
        if uploaded_file is not None:
            try:
                detected_kind = validate_upload(
                    uploaded_file,
                    allowed_kinds=_ALLOWED_UPLOAD_KINDS,
                    max_bytes=_MAX_EMAIL_ATTACHMENT_BYTES,
                    label="email attachment",
                )
            except UploadValidationError as exc:
                return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            file_bytes = uploaded_file.read()
            mime = _KIND_MIME_MAP.get(detected_kind, "application/octet-stream")
            attachments.append((uploaded_file.name, file_bytes, mime))
            attached_files.append(uploaded_file.name)

        schedule_plain = ""
        schedule_html = ""
        schedule_rows = 0
        if include_schedule and subscription is not None:
            schedule_plain, schedule_html, schedule_rows = _build_subscription_schedule_sections(subscription)

        subject = str(request.data.get("subject") or "").strip() or _default_email_subject(
            event_type=event_type,
            ref=ref or (getattr(subscription, "subscription_number", "") if subscription else ""),
            plan_label=plan_label or (getattr(subscription, "plan_type", "") if subscription else ""),
            product=product,
        )

        from_name = effective["from_name"]
        from_email = (
            f"{from_name} <{effective['from_email']}>"
            if from_name and effective["from_email"]
            else effective["from_email"]
        )

        plain_body = f"{text}\n\n{schedule_plain}" if schedule_plain else text
        html_body = _build_email_html(
            subject=subject,
            text=text,
            from_name=from_name,
            schedule_html=schedule_html,
            attached_files=attached_files,
            ref=ref or (getattr(subscription, "subscription_number", "") if subscription else ""),
        )

        delivery_id = f"mail-{uuid.uuid4().hex[:12]}"
        message_id = make_msgid(domain="subidhafurniture.local")
        started_at = timezone.now().isoformat()

        email_msg = EmailMultiAlternatives(
            subject=subject,
            body=plain_body,
            from_email=from_email,
            to=[recipient_email],
            headers={"Message-ID": message_id},
        )
        email_msg.attach_alternative(html_body, "text/html")
        for fname, content, mime in attachments:
            email_msg.attach(fname, content, mime)

        base_meta = {
            "delivery_id": delivery_id,
            "message_id": message_id,
            "smtp_source": effective["source"],
            "recipient_email": recipient_email,
            "from_email": effective["from_email"],
            "subject": subject,
            "event_type": event_type,
            "ref": ref or (getattr(subscription, "subscription_number", "") if subscription else ""),
            "attached_files": attached_files,
            "schedule_included": bool(schedule_plain),
            "schedule_rows": schedule_rows,
            "subscription_id": subscription.id if subscription else None,
            "source_model": source_model,
            "source_id": source_id,
        }

        # Stage 1 confirmation: SENDING audit entry + optional webhook
        log_audit(
            action_type=AuditLog.ActionType.EMAIL_SMTP_TEST_SENT,
            instance=settings_obj,
            performed_by=request.user,
            metadata={
                **base_meta,
                "event": "HYBRID_COMMUNICATION_EMAIL_SENDING",
                "status": "SENDING",
                "smtp_accepted": False,
                "started_at": started_at,
            },
        )
        sending_webhook = emit_hybrid_email_webhook(
            "email.sending",
            {**base_meta, "status": "SENDING", "timestamp": started_at},
        )

        t0 = time.monotonic()
        try:
            sent_count = email_msg.send(fail_silently=False)
            duration_ms = int((time.monotonic() - t0) * 1000)
            if not sent_count or int(sent_count) <= 0:
                raise RuntimeError("SMTP server returned 0 accepted recipients.")
        except Exception as exc:
            duration_ms = int((time.monotonic() - t0) * 1000)
            failed_at = timezone.now().isoformat()
            err_msg = str(exc)[:300]
            failed_webhook = emit_hybrid_email_webhook(
                "email.failed",
                {
                    **base_meta,
                    "status": "FAILED",
                    "smtp_accepted": False,
                    "duration_ms": duration_ms,
                    "error": err_msg,
                    "timestamp": failed_at,
                },
            )
            log_audit(
                action_type=AuditLog.ActionType.EMAIL_SMTP_TEST_SENT,
                instance=settings_obj,
                performed_by=request.user,
                metadata={
                    **base_meta,
                    "event": "HYBRID_COMMUNICATION_EMAIL_FAILED",
                    "status": "FAILED",
                    "smtp_accepted": False,
                    "duration_ms": duration_ms,
                    "error": err_msg,
                    "completed_at": failed_at,
                    "webhook_events": {"sending": sending_webhook, "failed": failed_webhook},
                },
            )
            return Response(
                {
                    "detail": f"Failed to send email via Gmail SMTP: {err_msg}",
                    "delivery_id": delivery_id,
                    "message_id": message_id,
                    "smtp_accepted": False,
                    "duration_ms": duration_ms,
                    "webhook_events": {"sending": sending_webhook, "failed": failed_webhook},
                },
                status=status.HTTP_502_BAD_GATEWAY,
            )

        wa_payload = None
        if also_queue_whatsapp:
            target_phone = phone or (customer.phone if customer else "")
            if target_phone:
                wa_msg = queue_whatsapp_message(
                    event_type=event_type,
                    customer=customer,
                    subscription=subscription,
                    phone=target_phone,
                    context={"text": text, "name": recipient_name or (customer.name if customer else "")},
                    source_model=source_model,
                    source_id=source_id,
                    language=language,
                    send_push=send_push,
                )
                if wa_msg is not None:
                    wa_payload = self.get_serializer(wa_msg).data
                    wa_payload["link"] = build_wa_me_link(wa_msg.phone_e164, wa_msg.body)
                    wa_payload["web_link"] = build_whatsapp_web_link(wa_msg.phone_e164, wa_msg.body)

        completed_at = timezone.now().isoformat()
        sent_webhook = emit_hybrid_email_webhook(
            "email.sent",
            {
                **base_meta,
                "status": "SENT",
                "smtp_accepted": True,
                "smtp_count": int(sent_count),
                "duration_ms": duration_ms,
                "also_queued_whatsapp": bool(wa_payload),
                "timestamp": completed_at,
            },
        )
        log_audit(
            action_type=AuditLog.ActionType.EMAIL_SMTP_TEST_SENT,
            instance=settings_obj,
            performed_by=request.user,
            metadata={
                **base_meta,
                "event": "HYBRID_COMMUNICATION_EMAIL_SENT",
                "status": "SENT",
                "smtp_accepted": True,
                "smtp_count": int(sent_count),
                "duration_ms": duration_ms,
                "completed_at": completed_at,
                "also_queued_whatsapp": bool(wa_payload),
                "webhook_events": {"sending": sending_webhook, "sent": sent_webhook},
            },
        )

        return Response(
            {
                "email_sent": True,
                "delivery_id": delivery_id,
                "message_id": message_id,
                "smtp_accepted": True,
                "smtp_count": int(sent_count),
                "duration_ms": duration_ms,
                "smtp_source": effective["source"],
                "recipient_email": recipient_email,
                "subject": subject,
                "from_email": effective["from_email"],
                "attached_files": attached_files,
                "schedule_included": bool(schedule_plain),
                "schedule_rows": schedule_rows,
                "webhook_events": {"sending": sending_webhook, "sent": sent_webhook},
                "whatsapp_message": wa_payload,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=["get"], url_path="email-logs")
    def email_logs(self, request):
        """Return recent SENDING / SENT / FAILED Gmail SMTP confirmation records."""
        email_filter = (request.query_params.get("email") or "").strip().lower()
        ref_filter = (request.query_params.get("ref") or "").strip().lower()
        qs = AuditLog.objects.filter(
            metadata__event__in=[
                "HYBRID_COMMUNICATION_EMAIL_SENDING",
                "HYBRID_COMMUNICATION_EMAIL_SENT",
                "HYBRID_COMMUNICATION_EMAIL_FAILED",
            ]
        ).order_by("-id")
        rows = []
        for entry in qs[:100]:
            meta = entry.metadata if isinstance(entry.metadata, dict) else {}
            recip = str(meta.get("recipient_email") or "")
            ref_val = str(meta.get("ref") or "")
            if email_filter and email_filter not in recip.lower():
                continue
            if ref_filter and ref_filter not in ref_val.lower():
                continue
            rows.append(
                {
                    "id": entry.id,
                    "event": meta.get("event") or "",
                    "status": meta.get("status")
                    or (
                        "SENT"
                        if meta.get("event") == "HYBRID_COMMUNICATION_EMAIL_SENT"
                        else "FAILED"
                        if meta.get("event") == "HYBRID_COMMUNICATION_EMAIL_FAILED"
                        else "SENDING"
                    ),
                    "delivery_id": meta.get("delivery_id") or "",
                    "message_id": meta.get("message_id") or "",
                    "recipient_email": recip,
                    "from_email": meta.get("from_email") or "",
                    "subject": meta.get("subject") or "",
                    "ref": ref_val,
                    "smtp_source": meta.get("smtp_source") or "",
                    "smtp_accepted": bool(meta.get("smtp_accepted", False)),
                    "duration_ms": meta.get("duration_ms"),
                    "attached_files": list(meta.get("attached_files") or []),
                    "schedule_rows": int(meta.get("schedule_rows") or 0),
                    "error": meta.get("error") or "",
                    "webhook_events": meta.get("webhook_events") or {},
                    "created_at": entry.created_at.isoformat() if getattr(entry, "created_at", None) else "",
                }
            )
            if len(rows) >= 20:
                break
        return Response({"count": len(rows), "results": rows})
