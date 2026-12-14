"""Click-to-send WhatsApp outbox.

Every customer-facing event (receipt, delivery update, draw result, KYC
decision, contract activation, due reminder) queues a pre-filled message here.
Staff open it in their own WhatsApp through a wa.me link and tap Send, then
confirm it was sent. Nothing is sent automatically: wa.me cannot send on its
own, and unofficial automation of WhatsApp breaks its terms and gets business
numbers banned.

Queueing is always best-effort. A missing phone number, a template problem, or
a database hiccup must never break the payment, delivery, or draw that
triggered it, so every public entry point swallows its own errors.
"""
from __future__ import annotations

import logging
from decimal import Decimal
from urllib.parse import quote

from django.db import IntegrityError, transaction
from django.utils import timezone

from reminders.models import WhatsAppEventType, WhatsAppMessage, WhatsAppMessageStatus

logger = logging.getLogger(__name__)

DEFAULT_COMPANY = "Subidha Furniture"

TEMPLATES: dict[str, str] = {
    WhatsAppEventType.PAYMENT_RECEIPT: (
        "Dear {name}, we have received your payment of ₹{amount} on {date} for {ref}. "
        "Receipt: {receipt}. Thank you for paying on time. — {company}"
    ),
    WhatsAppEventType.DUE_REMINDER: (
        "Dear {name}, your {plan_label} instalment of ₹{amount} for {ref} is due on {date}. "
        "Please pay on time to keep your plan in good standing. — {company}"
    ),
    WhatsAppEventType.BILL_INVOICE: (
        "Dear {name},\n"
        "Thank you for your purchase at {company}!\n"
        "Bill / Invoice: {ref}\n"
        "Date: {date}{items_line}\n"
        "Total Amount: ₹{amount}{payment_line}{doc_line}\n\n"
        "Thank you for shopping with us! — {company}"
    ),
    WhatsAppEventType.OUTSTANDING_REMINDER: (
        "Dear {name}, this is a gentle reminder from {company}. "
        "You have an outstanding balance of ₹{amount} on your account {ref}. "
        "Please clear the payment at the earliest. For assistance or UPI payment, reply to this chat. — {company}"
    ),
    WhatsAppEventType.BROCHURE_CATALOG: (
        "Hello {name}, greetings from {company}! "
        "Here is the product brochure & catalog: {doc_url}. "
        "Browse our latest collections with easy EMI and rent/lease plans. Contact us for any inquiries. — {company}"
    ),
    WhatsAppEventType.OFFER_PROMOTION: (
        "Exciting offers at {company}! {offer_text} "
        "Visit our store or check catalog: {doc_url}. Grab the best deals today! — {company}"
    ),
    WhatsAppEventType.CRM_FOLLOW_UP: (
        "Hello {name}, following up regarding your inquiry with {company} for {product}. "
        "We are here to assist you with the best plans and quick delivery. Let us know if you have any questions! — {company}"
    ),
    WhatsAppEventType.DELIVERY_SCHEDULED: (
        "Dear {name}, delivery of your {product} ({ref}) is scheduled for {date}. "
        "Our team will call before arriving. — {company}"
    ),
    WhatsAppEventType.OUT_FOR_DELIVERY: (
        "Dear {name}, your {product} ({ref}) is out for delivery today. "
        "Please keep your phone reachable. — {company}"
    ),
    WhatsAppEventType.DELIVERED: (
        "Dear {name}, your {product} ({ref}) has been delivered. "
        "Thank you for choosing us. For any issue, reply to this chat. — {company}"
    ),
    WhatsAppEventType.HANDOVER_RETURNED: (
        "Dear {name}, we have received back the {product} from your rental {ref}. "
        "Your security deposit settlement will follow after inspection. — {company}"
    ),
    WhatsAppEventType.DRAW_WINNER: (
        "Congratulations {name}! Your SFEMI subscription {ref} has been selected for the monthly promotional benefit for month {month}. "
        "Your remaining future instalments are waived as per SFEMI scheme rules. Our team will contact you. — {company}"
    ),
    WhatsAppEventType.KYC_VERIFIED: (
        "Dear {name}, your KYC documents are verified. Your account is ready. — {company}"
    ),
    WhatsAppEventType.KYC_REJECTED: (
        "Dear {name}, we could not verify your KYC documents ({reason}). "
        "Please share clear copies so we can continue. — {company}"
    ),
    WhatsAppEventType.CUSTOMER_WELCOME: (
        "Welcome to {company}, {name}!\n"
        "Your customer profile is created ({ref}).\n"
        "Login Portal: {portal_url}\n"
        "User ID / Phone: {username}\n"
        "Password / Access: {password_hint}\n\n"
        "You can view contracts, receipts & delivery status anytime. — {company}"
    ),
    WhatsAppEventType.CONTRACT_CREATED: (
        "Dear {name}, your {plan_label} contract {ref} for {product} has been created on {date}.\n"
        "Tenure: {tenure} months | Monthly: ₹{amount}\n"
        "SFEMI ID: {sfemi_id} | Status: {status}\n"
        "📄 View Contract: {doc_url}\n\n"
        "Thank you for choosing {company}!"
    ),
    WhatsAppEventType.CONTRACT_ACTIVATED: (
        "Dear {name}, your {plan_label} contract {ref} for {product} is now active. "
        "Monthly amount: ₹{amount} | SFEMI ID: {sfemi_id}.\n"
        "📄 Contract Document: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.WARRANTY_CLAIM: (
        "Dear {name}, warranty/repair update for {product} (Case #{ref}):\n"
        "Status: {status}\nDetails: {reason}\nCharge/Estimate: ₹{amount}\n"
        "📄 Service Sheet: {doc_url}\n\n"
        "Reply to this chat for support. — {company}"
    ),
    WhatsAppEventType.SERVICE_UPDATE: (
        "Dear {name}, service desk update for #{ref} ({product}):\n"
        "Status: {status} | Payable / Summary: ₹{amount}\n"
        "Notes: {reason}\n📄 Document: {doc_url}\n\n"
        "Thank you for choosing {company}!"
    ),
    # Vendor Templates
    WhatsAppEventType.VENDOR_PO: (
        "Dear {name},\nPlease find Purchase Order #{ref} from {company}.\n"
        "Total Amount: ₹{amount}.\nExpected Delivery: {delivery_date}.\n"
        "📄 View Order: {doc_url}\n\n"
        "Please confirm receipt and dispatch schedule. Thank you! — {company}"
    ),
    WhatsAppEventType.VENDOR_PURCHASE_BILL: (
        "Dear {name},\nPurchase Bill #{ref} dated {date} has been recorded by {company}.\n"
        "Bill Total: ₹{amount} | PO Ref: {po_ref}.\n"
        "📄 View Bill: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.VENDOR_LEDGER: (
        "Dear {name},\nHere is your account ledger & outstanding statement from {company} as of {date}.\n"
        "Outstanding Balance: ₹{amount}.\n"
        "📄 View Statement: {doc_url}\n\n"
        "For reconciliation or queries, reply to this chat. Thank you! — {company}"
    ),
    WhatsAppEventType.VENDOR_PAYMENT: (
        "Dear {name},\nWe have processed payment of ₹{amount} against Voucher #{ref} via {payment_mode} on {date}.\n"
        "Reference / Receipt: {receipt}.\n"
        "📄 View Advice: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    # Partner Templates
    WhatsAppEventType.PARTNER_COMMISSION: (
        "Dear Partner {name},\nYour commission payout statement for {date} from {company} is ready.\n"
        "Net Payable Commission: ₹{amount}.\n"
        "📄 View Statement: {doc_url}\n\n"
        "Thank you for your partnership! — {company}"
    ),
    WhatsAppEventType.PARTNER_LEDGER: (
        "Dear Partner {name},\nHere is your partner ledger statement from {company} as of {date}.\n"
        "Current Balance: ₹{amount}.\n"
        "📄 View Statement: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.PARTNER_REFERRAL: (
        "Dear Partner {name},\nCustomer enrollment update from {company}:\n"
        "Customer: {customer_name}\nPlan: {product}\nContract: #{ref}\nMonthly: ₹{amount}.\n"
        "📄 View Details: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_LIST: (
        "Dear Partner {name},\nYour attached customer list summary with {company} (as of {date}):\n"
        "Total Customers: {customer_count} | Active Contracts: {active_contracts}\n"
        "{customer_summary}\n"
        "📄 Portal Customer List: {doc_url}\n\n"
        "Thank you for growing with {company}!"
    ),
    WhatsAppEventType.PARTNER_CUSTOMER_PAYMENT: (
        "Dear Partner {name},\nLinked customer payment receipt notification from {company}:\n"
        "Customer: {customer_name}\nContract / Invoice: #{ref}\n"
        "Paid Amount: ₹{paid_amount} on {date} (Receipt: {receipt})\n"
        "Your Commission / Note: ₹{amount}\n"
        "📄 View Payments: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    # Staff Templates
    WhatsAppEventType.STAFF_SALARY: (
        "Dear {name},\nYour salary statement for {period} ({date}) from {company} is ready.\n"
        "Net Salary: ₹{amount}.\nOutstanding Balance: ₹{balance}.\n"
        "📄 View Pay Slip: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_SALARY_PAYMENT: (
        "Dear {name},\nYour salary payment of ₹{amount} for {period} has been processed on {date}.\n"
        "Mode: {payment_mode} | Ref / UTR: {receipt}\nBalance Pending: ₹{balance}\n"
        "📄 View Payslip / Receipt: {doc_url}\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_ATTENDANCE: (
        "Dear {name},\nMonthly attendance report for {date} from {company}:\n"
        "Present: {present_days} days | Absent: {absent_days} days | Overtime: {overtime_hours} hrs.\n\n"
        "Please verify with HR for any queries. Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_ADVANCE: (
        "Dear {name},\nStaff advance ledger update from {company}:\n"
        "Sanctioned Advance: ₹{amount}\nRecovered this cycle: ₹{recovered_amount}\nRemaining Balance: ₹{balance}.\n\n"
        "Thank you! — {company}"
    ),
    WhatsAppEventType.STAFF_JOINING_WELCOME: (
        "Welcome to {company}, {name}!\n"
        "Employee Code: {ref}\nLogin ID: {username}\nAccess Note: {password_hint}\n"
        "Agreed Monthly / Base Rate: ₹{amount}\nPortal: {portal_url}\n"
        "📄 Profile & Salary Agreement: {doc_url}\n\n"
        "Glad to have you with us! — {company}"
    ),
    WhatsAppEventType.CUSTOM: "{text}",
}

PLAN_LABELS = {"EMI": "Advance EMI", "RENT": "rent", "LEASE": "lease"}


class _SafeDict(dict):
    """format_map helper: an unknown placeholder renders as a dash, never KeyError."""

    def __missing__(self, key):
        return "—"


def normalize_phone_e164(raw: str | None) -> str:
    """E.164 without '+'. Bare 10-digit numbers are Indian mobiles, so prefix 91."""
    digits = "".join(ch for ch in (raw or "") if ch.isdigit())
    if len(digits) == 10:
        return f"91{digits}"
    if len(digits) == 11 and digits.startswith("0"):
        return f"91{digits[1:]}"
    return digits


def company_name() -> str:
    try:
        from business_setup.models import BusinessProfile

        profile = BusinessProfile.get_current()
    except Exception:  # pragma: no cover - profile table missing in odd setups
        profile = None
    if profile is None:
        return DEFAULT_COMPANY
    for attr in ("display_name", "trade_name", "business_name", "legal_name", "name"):
        value = (getattr(profile, attr, "") or "").strip()
        if value:
            return value
    return DEFAULT_COMPANY


def _money(value) -> str:
    try:
        return f"{Decimal(str(value)):,.2f}"
    except Exception:
        return str(value or "0")


def _contract_ref(subscription) -> str:
    if subscription is None:
        return "your account"
    return (
        getattr(subscription, "subscription_number", "")
        or getattr(subscription, "contract_reference", "")
        or f"#{subscription.pk}"
    )


def render_message(event_type: str, context: dict) -> str:
    template = TEMPLATES.get(event_type) or TEMPLATES[WhatsAppEventType.CUSTOM]
    clean_ctx = dict(context or {})
    doc_url_val = str(clean_ctx.get("doc_url") or "").strip()
    items_val = str(clean_ctx.get("items_summary") or clean_ctx.get("product") or "").strip()
    paid_val = str(clean_ctx.get("paid_amount") or "").strip()
    balance_val = str(clean_ctx.get("balance") or "").strip()
    status_val = str(clean_ctx.get("status") or "").strip()

    clean_ctx["items_line"] = f"\nItems: {items_val}" if items_val else ""
    pay_bits = []
    if paid_val:
        pay_bits.append(f"Paid: ₹{paid_val}")
    if balance_val and balance_val not in {"0", "0.00"}:
        pay_bits.append(f"Balance Due: ₹{balance_val}")
    elif status_val:
        pay_bits.append(f"Status: {status_val}")
    clean_ctx["payment_line"] = f"\n{' | '.join(pay_bits)}" if pay_bits else ""
    clean_ctx["doc_line"] = f"\nView Invoice: {doc_url_val}" if doc_url_val else ""

    values = _SafeDict(clean_ctx)
    values.setdefault("company", company_name())
    values.setdefault("name", "Customer")
    rendered = template.format_map(values).strip()
    if not doc_url_val:
        # Remove empty portal link lines when walk-in / unregistered recipient has no online link
        filtered_lines = [
            ln
            for ln in rendered.splitlines()
            if not (ln.strip().endswith(": —") and ("View " in ln or "Portal" in ln or "Document" in ln or "Order" in ln or "Advice" in ln or "Statement" in ln or "Pay Slip" in ln or "Payslip" in ln))
        ]
        rendered = "\n".join(filtered_lines).strip()
    return rendered


def build_wa_me_link(phone_e164: str, body: str) -> str:
    if phone_e164:
        return f"https://wa.me/{phone_e164}?text={quote(body)}"
    return f"https://wa.me/?text={quote(body)}"


def build_whatsapp_web_link(phone_e164: str, body: str) -> str:
    if phone_e164:
        return f"https://web.whatsapp.com/send?phone={phone_e164}&text={quote(body)}"
    return f"https://web.whatsapp.com/send?text={quote(body)}"


def queue_whatsapp_message(
    *,
    event_type: str,
    customer=None,
    subscription=None,
    context: dict | None = None,
    source_model: str = "",
    source_id: str | int = "",
    dedupe_key: str | None = None,
    phone: str | None = None,
) -> WhatsAppMessage | None:
    """Queue one message. Returns None (never raises) when it cannot be queued."""
    try:
        if customer is None and subscription is not None:
            customer = getattr(subscription, "customer", None)
        raw_phone = phone or getattr(customer, "phone", "") or ""
        phone_e164 = normalize_phone_e164(raw_phone)
        if len(phone_e164) < 11:
            return None

        ctx = dict(context or {})
        ctx.setdefault("name", getattr(customer, "name", "") or "Customer")
        if subscription is not None:
            ctx.setdefault("ref", _contract_ref(subscription))
            ctx.setdefault("plan_label", PLAN_LABELS.get(str(subscription.plan_type), "plan"))
            ctx.setdefault("product", getattr(getattr(subscription, "product", None), "name", "") or "your product")
        body = render_message(event_type, ctx)

        if dedupe_key:
            existing = WhatsAppMessage.objects.filter(dedupe_key=dedupe_key).first()
            if existing:
                return existing
        with transaction.atomic():
            return WhatsAppMessage.objects.create(
                event_type=event_type,
                customer=customer,
                subscription=subscription,
                phone=raw_phone,
                phone_e164=phone_e164,
                body=body,
                opted_in_snapshot=bool(getattr(customer, "whatsapp_opted_in", False)),
                source_model=source_model,
                source_id=str(source_id or ""),
                dedupe_key=dedupe_key,
            )
    except IntegrityError:
        # Lost a dedupe race to a concurrent writer: the message already exists.
        return WhatsAppMessage.objects.filter(dedupe_key=dedupe_key).first() if dedupe_key else None
    except Exception:  # pragma: no cover - outbox must never break its caller
        logger.exception("WhatsApp outbox queue failed for %s", event_type)
        return None


# ── staff actions ───────────────────────────────────────────────────────────


def open_message(*, message: WhatsAppMessage, performed_by=None) -> dict:
    if message.status == WhatsAppMessageStatus.SKIPPED:
        raise ValueError("This message was skipped. Re-queue it before sending.")
    if not message.phone_e164:
        raise ValueError("No WhatsApp number on file for this customer.")
    if message.status == WhatsAppMessageStatus.QUEUED:
        message.status = WhatsAppMessageStatus.OPENED
        message.opened_at = timezone.now()
        message.opened_by = performed_by
        message.save(update_fields=["status", "opened_at", "opened_by", "updated_at"])
    return {
        "id": message.pk,
        "link": build_wa_me_link(message.phone_e164, message.body),
        "web_link": build_whatsapp_web_link(message.phone_e164, message.body),
        "phone_e164": message.phone_e164,
        "body": message.body,
        "status": message.status,
    }


def mark_sent(*, message: WhatsAppMessage, performed_by=None) -> WhatsAppMessage:
    if message.status == WhatsAppMessageStatus.SENT:
        return message
    if message.status == WhatsAppMessageStatus.SKIPPED:
        raise ValueError("A skipped message cannot be marked as sent.")
    message.status = WhatsAppMessageStatus.SENT
    message.sent_at = timezone.now()
    message.sent_by = performed_by
    message.save(update_fields=["status", "sent_at", "sent_by", "updated_at"])
    return message


def skip_message(*, message: WhatsAppMessage, performed_by=None, reason: str = "") -> WhatsAppMessage:
    if message.status == WhatsAppMessageStatus.SENT:
        raise ValueError("This message was already sent and cannot be skipped.")
    message.status = WhatsAppMessageStatus.SKIPPED
    message.skip_reason = (reason or "Skipped by staff").strip()[:240]
    message.save(update_fields=["status", "skip_reason", "updated_at"])
    return message


# ── event helpers (each one best-effort) ────────────────────────────────────


def queue_payment_receipt(payment) -> WhatsAppMessage | None:
    try:
        subscription = getattr(payment, "subscription", None)
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.PAYMENT_RECEIPT,
            customer=getattr(payment, "customer", None),
            subscription=subscription,
            context={
                "amount": _money(payment.amount),
                "date": payment.payment_date.strftime("%d %b %Y") if payment.payment_date else "today",
                "receipt": (payment.reference_no or f"PAY-{payment.pk}"),
            },
            source_model="Payment",
            source_id=payment.pk,
            dedupe_key=f"payment-receipt:{payment.pk}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp receipt queue failed")
        return None


_DELIVERY_EVENT_BY_STATUS = {
    "SCHEDULED": WhatsAppEventType.DELIVERY_SCHEDULED,
    "OUT_FOR_DELIVERY": WhatsAppEventType.OUT_FOR_DELIVERY,
    "DELIVERED": WhatsAppEventType.DELIVERED,
    "RETURNED": WhatsAppEventType.HANDOVER_RETURNED,
}


def queue_delivery_update(delivery) -> WhatsAppMessage | None:
    try:
        event_type = _DELIVERY_EVENT_BY_STATUS.get(str(getattr(delivery, "status", "")))
        if event_type is None:
            return None
        scheduled = getattr(delivery, "scheduled_date", None)
        return queue_whatsapp_message(
            event_type=event_type,
            subscription=delivery.subscription,
            context={"date": scheduled.strftime("%d %b %Y") if scheduled else "the agreed date"},
            source_model="SubscriptionDelivery",
            source_id=delivery.pk,
            dedupe_key=f"delivery:{delivery.pk}:{delivery.status}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp delivery queue failed")
        return None


def queue_draw_winner(*, subscription, draw_month) -> WhatsAppMessage | None:
    try:
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.DRAW_WINNER,
            subscription=subscription,
            context={"month": draw_month},
            source_model="Subscription",
            source_id=subscription.pk,
            dedupe_key=f"draw-winner:{subscription.pk}:{draw_month}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp winner queue failed")
        return None


def queue_kyc_decision(*, customer, verified: bool, reason: str = "") -> WhatsAppMessage | None:
    try:
        event_type = WhatsAppEventType.KYC_VERIFIED if verified else WhatsAppEventType.KYC_REJECTED
        stamp = timezone.now().strftime("%Y%m%d%H%M")
        return queue_whatsapp_message(
            event_type=event_type,
            customer=customer,
            context={"reason": (reason or "documents unclear").strip()},
            source_model="Customer",
            source_id=customer.pk,
            dedupe_key=f"kyc:{customer.pk}:{event_type}:{stamp}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp KYC queue failed")
        return None


def queue_contract_activated(subscription) -> WhatsAppMessage | None:
    try:
        return queue_whatsapp_message(
            event_type=WhatsAppEventType.CONTRACT_ACTIVATED,
            subscription=subscription,
            context={"amount": _money(getattr(subscription, "monthly_amount", 0))},
            source_model="Subscription",
            source_id=subscription.pk,
            dedupe_key=f"contract-activated:{subscription.pk}",
        )
    except Exception:  # pragma: no cover
        logger.exception("WhatsApp contract queue failed")
        return None


def queue_upcoming_emi_reminders(*, days_ahead: int = 2, on_date: timezone.datetime.date | None = None) -> dict:
    """Queue click-to-send WhatsApp due reminders for EMIs coming due in `days_ahead` days.

    Staff open these from the WhatsApp Outbox workbench to send with 1-click on wa.me / WhatsApp Web.
    Idempotent via dedupe_key=f"emi_due_{emi.id}_{emi.due_date}".
    """
    from datetime import timedelta
    from subscriptions.models import Emi, EmiStatus, SubscriptionStatus

    target_date = on_date if on_date is not None else (timezone.localdate() + timedelta(days=days_ahead))
    excluded_statuses = [
        SubscriptionStatus.CANCELLED,
        SubscriptionStatus.CLOSED,
        SubscriptionStatus.WON,
        SubscriptionStatus.COMPLETED,
    ]

    emis = (
        Emi.objects.select_related("subscription", "subscription__customer", "subscription__product")
        .filter(
            status=EmiStatus.PENDING,
            due_date=target_date,
        )
        .exclude(subscription__status__in=excluded_statuses)
    )

    queued = 0
    skipped = 0
    for emi in emis:
        try:
            sub = emi.subscription
            cust = getattr(sub, "customer", None) if sub else None
            phone = getattr(cust, "phone", "") or ""
            if not phone:
                skipped += 1
                continue

            msg = queue_whatsapp_message(
                event_type=WhatsAppEventType.DUE_REMINDER,
                customer=cust,
                subscription=sub,
                context={
                    "amount": _money(emi.amount),
                    "date": emi.due_date.strftime("%d %b %Y"),
                    "product": getattr(getattr(sub, "product", None), "name", "") or "Lucky Plan",
                },
                source_model="Emi",
                source_id=emi.pk,
                dedupe_key=f"emi_due_{emi.id}_{emi.due_date}",
            )
            if msg:
                queued += 1
            else:
                skipped += 1
        except Exception:
            logger.exception("Failed queueing upcoming EMI reminder for EMI %s", emi.id)
            skipped += 1

    return {
        "target_date": target_date.isoformat(),
        "queued_count": queued,
        "skipped_count": skipped,
        "total_checked": len(emis),
    }

