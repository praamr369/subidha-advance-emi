"""Free Web Push (VAPID) notification service for PWA lock-screen alerts.

Zero paid API cost: uses standard Web Push protocol via `pywebpush` when
installed and `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` are configured in env.
If either `pywebpush` or VAPID keys are missing (e.g. offline test/dev envs),
all calls fail softly and return structured status dicts without raising.
"""
from __future__ import annotations

import json
import logging
from typing import Iterable

from django.conf import settings
from django.utils import timezone

from reminders.models import PushSubscription

logger = logging.getLogger(__name__)

try:
    from pywebpush import WebPushException, webpush  # type: ignore[import-untyped]

    _HAS_PYWEBPUSH = True
except ImportError:
    WebPushException = Exception  # type: ignore[assignment,misc]
    webpush = None  # type: ignore[assignment]
    _HAS_PYWEBPUSH = False

_EXPIRED_STATUS_CODES = {404, 410}
_ALLOWED_LANGUAGES = {"en", "hi", "bn"}


def _normalize_claims_email(raw: str) -> str:
    value = (raw or "").strip() or "mailto:subidhafurnitureofficial@gmail.com"
    if not value.startswith("mailto:") and not value.startswith("https://"):
        value = f"mailto:{value}"
    return value


def get_vapid_status() -> dict:
    """Return runtime readiness of Web Push without leaking private key."""
    public_key = (getattr(settings, "VAPID_PUBLIC_KEY", "") or "").strip()
    private_key = (getattr(settings, "VAPID_PRIVATE_KEY", "") or "").strip()
    has_keys = bool(public_key and private_key)
    return {
        "configured": bool(has_keys and _HAS_PYWEBPUSH),
        "has_keys": has_keys,
        "has_pywebpush": bool(_HAS_PYWEBPUSH),
        "public_key": public_key if has_keys else "",
    }


def _infer_user_role(user) -> str:
    role = getattr(user, "role", None)
    if role:
        return str(role).upper()[:32]
    if getattr(user, "is_superuser", False):
        return "ADMIN"
    if getattr(user, "is_staff", False):
        return "STAFF"
    return "CUSTOMER"


def save_push_subscription(
    *,
    user,
    endpoint: str,
    p256dh: str,
    auth: str,
    user_agent: str = "",
    language: str = "en",
) -> tuple[PushSubscription, bool]:
    """Create or re-bind a browser push endpoint to the authenticated user."""
    clean_endpoint = (endpoint or "").strip()
    clean_p256dh = (p256dh or "").strip()
    clean_auth = (auth or "").strip()
    clean_ua = (user_agent or "").strip()[:255]
    clean_lang = (language or "en").strip().lower()
    if clean_lang not in _ALLOWED_LANGUAGES:
        clean_lang = "en"

    if not clean_endpoint or not clean_p256dh or not clean_auth:
        raise ValueError("endpoint, p256dh, and auth are required.")
    if not (clean_endpoint.startswith("https://") or clean_endpoint.startswith("http://")):
        raise ValueError("Push endpoint must be a valid HTTP(S) URL.")

    role = _infer_user_role(user)
    sub, created = PushSubscription.objects.update_or_create(
        endpoint=clean_endpoint,
        defaults={
            "user": user,
            "role": role,
            "p256dh": clean_p256dh[:255],
            "auth": clean_auth[:255],
            "user_agent": clean_ua,
            "language": clean_lang,
            "is_active": True,
            "last_error": "",
        },
    )
    return sub, created


def deactivate_push_subscription(*, user, endpoint: str) -> bool:
    """Deactivate a push endpoint only if it belongs to the requesting user."""
    clean_endpoint = (endpoint or "").strip()
    if not clean_endpoint:
        return False
    updated = PushSubscription.objects.filter(
        user=user,
        endpoint=clean_endpoint,
        is_active=True,
    ).update(is_active=False, updated_at=timezone.now())
    return updated > 0


def _build_payload(
    *,
    title: str,
    body: str,
    url: str = "/",
    icon: str = "/brand/icon-192.png",
    badge: str = "/brand/icon-192.png",
    tag: str | None = None,
) -> str:
    data: dict[str, object] = {
        "title": (title or "Subidha Furniture").strip(),
        "body": (body or "").strip(),
        "url": (url or "/").strip() or "/",
        "icon": icon or "/brand/icon-192.png",
        "badge": badge or "/brand/icon-192.png",
    }
    if tag:
        data["tag"] = str(tag).strip()[:80]
    return json.dumps(data)


def _send_single(sub: PushSubscription, payload: str) -> tuple[bool, str]:
    status_info = get_vapid_status()
    if not status_info["has_keys"]:
        return False, "VAPID keys are not configured on the server."
    if not status_info["has_pywebpush"] or webpush is None:
        return False, "pywebpush package is not installed on the server."

    private_key = (getattr(settings, "VAPID_PRIVATE_KEY", "") or "").strip()
    if (private_key.startswith('"') and private_key.endswith('"')) or (
        private_key.startswith("'") and private_key.endswith("'")
    ):
        private_key = private_key[1:-1].strip()
    if "\\n" in private_key:
        private_key = private_key.replace("\\n", "\n")
    claims_sub = _normalize_claims_email(getattr(settings, "VAPID_CLAIMS_EMAIL", ""))

    subscription_info = {
        "endpoint": sub.endpoint,
        "keys": {
            "p256dh": sub.p256dh,
            "auth": sub.auth,
        },
    }
    try:
        webpush(
            subscription_info=subscription_info,
            data=payload,
            vapid_private_key=private_key,
            vapid_claims={"sub": claims_sub},
            ttl=86400,
            timeout=10,
        )
        PushSubscription.objects.filter(pk=sub.pk).update(
            last_sent_at=timezone.now(),
            last_error="",
            updated_at=timezone.now(),
        )
        return True, ""
    except WebPushException as exc:
        resp = getattr(exc, "response", None)
        status_code = getattr(resp, "status_code", None)
        err_msg = str(exc)[:255]
        update_fields: dict[str, object] = {
            "last_error": err_msg,
            "updated_at": timezone.now(),
        }
        if status_code in _EXPIRED_STATUS_CODES:
            update_fields["is_active"] = False
            logger.info("Deactivated expired push subscription id=%s status=%s", sub.pk, status_code)
        else:
            logger.warning("WebPush delivery failed id=%s status=%s: %s", sub.pk, status_code, err_msg)
        PushSubscription.objects.filter(pk=sub.pk).update(**update_fields)
        return False, err_msg
    except Exception as exc:  # pragma: no cover - defensive guard
        err_msg = str(exc)[:255]
        logger.warning("Unexpected WebPush error id=%s: %s", sub.pk, err_msg)
        PushSubscription.objects.filter(pk=sub.pk).update(
            last_error=err_msg,
            updated_at=timezone.now(),
        )
        return False, err_msg


def send_push_to_user(
    *,
    user,
    title: str,
    body: str,
    url: str = "/",
    icon: str = "/brand/icon-192.png",
    tag: str | None = None,
) -> dict:
    """Send a best-effort lock-screen notification to all active devices of a user."""
    if not user or not getattr(user, "pk", None):
        return {"configured": get_vapid_status()["configured"], "sent": 0, "failed": 0, "total": 0}

    status_info = get_vapid_status()
    subs = list(PushSubscription.objects.filter(user_id=user.pk, is_active=True))
    if not subs:
        return {
            "configured": status_info["configured"],
            "has_pywebpush": status_info["has_pywebpush"],
            "sent": 0,
            "failed": 0,
            "total": 0,
            "reason": "No active push subscriptions for user.",
        }
    if not status_info["configured"]:
        return {
            "configured": False,
            "has_pywebpush": status_info["has_pywebpush"],
            "sent": 0,
            "failed": len(subs),
            "total": len(subs),
            "reason": (
                "VAPID keys are not configured on the server."
                if not status_info["has_keys"]
                else "pywebpush package is not installed on the server."
            ),
        }

    payload = _build_payload(title=title, body=body, url=url, icon=icon, tag=tag)
    sent = 0
    failed = 0
    last_error = ""
    for sub in subs:
        ok, err = _send_single(sub, payload)
        if ok:
            sent += 1
        else:
            failed += 1
            last_error = err

    result: dict[str, object] = {
        "configured": True,
        "has_pywebpush": True,
        "sent": sent,
        "failed": failed,
        "total": len(subs),
    }
    if last_error and sent == 0:
        result["reason"] = last_error
    return result


def send_push_to_users(
    *,
    users: Iterable,
    title: str,
    body: str,
    url: str = "/",
    icon: str = "/brand/icon-192.png",
    tag: str | None = None,
) -> dict:
    """Broadcast a best-effort lock-screen notification across multiple users."""
    seen: set[int] = set()
    sent = 0
    failed = 0
    total = 0
    configured = get_vapid_status()["configured"]
    for user in users:
        uid = getattr(user, "pk", None)
        if not uid or uid in seen:
            continue
        seen.add(uid)
        res = send_push_to_user(
            user=user,
            title=title,
            body=body,
            url=url,
            icon=icon,
            tag=tag,
        )
        sent += int(res.get("sent", 0))
        failed += int(res.get("failed", 0))
        total += int(res.get("total", 0))
    return {"configured": configured, "users": len(seen), "sent": sent, "failed": failed, "total": total}


# ---------------------------------------------------------------------------
# All 60 WhatsApp Template Events -> Lock-Screen Push Title & Deep-Link Route
# ---------------------------------------------------------------------------
# Format: event_type -> (en_title, hi_title, bn_title, target_url)
WHATSAPP_EVENT_PUSH_META: dict[str, tuple[str, str, str, str]] = {
    # Customer Billing, Payments & Dues
    "PAYMENT_RECEIPT": (
        "Payment Received",
        "भुगतान प्राप्त हुआ",
        "পেমেন্ট পাওয়া গেছে",
        "/customer/receipts",
    ),
    "DUE_REMINDER": (
        "Instalment Due Reminder",
        "किस्त भुगतान रिमाइंडर",
        "কিস্তি পরিশোধের রিমাইন্ডার",
        "/customer/emis",
    ),
    "RENT_RECURRING_REMINDER": (
        "Monthly Rent Reminder",
        "मासिक किराया रिमाइंडर",
        "মাসিক ভাড়ার রিমাইন্ডার",
        "/customer/emis",
    ),
    "BILL_INVOICE": (
        "Bill / Invoice Ready",
        "बिल / इनवॉइस तैयार है",
        "বিল / ইনভয়েস প্রস্তুত",
        "/customer/invoices",
    ),
    "OUTSTANDING_REMINDER": (
        "Outstanding Balance Reminder",
        "बकाया राशि रिमाइंडर",
        "বকেয়া টাকার রিমাইন্ডার",
        "/customer/payments",
    ),
    "OVERDUE_NOTICE": (
        "Urgent Overdue Notice",
        "तत्काल बकाया सूचना",
        "জরুরি বকেয়া নোটিশ",
        "/customer/emis",
    ),
    "DEPOSIT_SETTLEMENT": (
        "Security Deposit Settlement",
        "सिक्योरिटी डिपॉजिट सेटलमेंट",
        "সিকিউরিটি ডিপোজিট সেটেলমেন্ট",
        "/customer/refunds/history",
    ),
    "REFUND_CREDIT_NOTE": (
        "Refund / Credit Note Issued",
        "रिफंड / क्रेडिट नोट जारी",
        "রিফান্ড / ক্রেডিট নোট ইস্যু",
        "/customer/refunds/history",
    ),
    # Customer Storefront, Offers & Quotations
    "BROCHURE_CATALOG": (
        "New Furniture Catalog",
        "नया फर्नीचर कैटलॉग",
        "নতুন ফার্নিচার ক্যাটালগ",
        "/products",
    ),
    "OFFER_PROMOTION": (
        "Special Offer at Subidha",
        "सुविधा में खास ऑफर",
        "সুবিধায় বিশেষ অফার",
        "/products",
    ),
    "CRM_FOLLOW_UP": (
        "Update on Your Inquiry",
        "आपकी पूछताछ का अपडेट",
        "আপনার অনুসন্ধানের আপডেট",
        "/customer",
    ),
    "QUOTATION_SHARE": (
        "Your Quotation Is Ready",
        "आपका कोटेशन तैयार है",
        "আপনার কোটেশন প্রস্তুত",
        "/customer/product-requests",
    ),
    # Deliveries, Returns & Pickups
    "DELIVERY_SCHEDULED": (
        "Delivery Scheduled",
        "डिलीवरी तय हो गई है",
        "ডেলিভারি নির্ধারিত হয়েছে",
        "/customer/deliveries",
    ),
    "OUT_FOR_DELIVERY": (
        "Out for Delivery Today",
        "आज डिलीवरी के लिए निकला",
        "আজ ডেলিভারির জন্য বেরিয়েছে",
        "/customer/deliveries",
    ),
    "DELIVERED": (
        "Order Delivered",
        "ऑर्डर डिलीवर हो गया",
        "অর্ডার ডেলিভার হয়েছে",
        "/customer/deliveries",
    ),
    "HANDOVER_RETURNED": (
        "Rental Item Returned",
        "किराए का सामान वापस मिला",
        "ভাড়ার সামগ্রী ফেরত পাওয়া গেছে",
        "/customer/returns",
    ),
    "PICKUP_SCHEDULED": (
        "Return Pickup Scheduled",
        "रिटर्न पिकअप तय हो गया",
        "রিটার্ন পিকআপ নির্ধারিত",
        "/customer/returns",
    ),
    # SFEMI Program & Group Alerts
    "DRAW_WINNER": (
        "SFEMI Monthly Benefit Selected",
        "SFEMI मासिक लाभ चयनित",
        "SFEMI মাসিক সুবিধা নির্বাচিত",
        "/customer/lucky-draws",
    ),
    "SFEMI_BATCH_ENTRY": (
        "SFEMI Batch Entry Confirmed",
        "SFEMI बैच एंट्री कन्फर्म",
        "SFEMI ব্যাচ এন্ট্রি কনফার্ম",
        "/customer/lucky-plan/lucky-id",
    ),
    "SFEMI_GROUP_PROMOTION": (
        "SFEMI Group Benefit Update",
        "SFEMI ग्रुप लाभ अपडेट",
        "SFEMI গ্রুপ সুবিধা আপডেট",
        "/customer/lucky-draws",
    ),
    "SFEMI_GROUP_DUE": (
        "SFEMI Group Due Reminder",
        "SFEMI ग्रुप किस्त रिमाइंडर",
        "SFEMI গ্রুপ কিস্তি রিমাইন্ডার",
        "/customer/emis",
    ),
    "SFEMI_BATCH_COMPLETED": (
        "SFEMI Plan Completed",
        "SFEMI प्लान पूरा हुआ",
        "SFEMI প্ল্যান সম্পন্ন",
        "/customer/lucky-plan/history",
    ),
    # Customer Contracts, KYC, Warranty & Support
    "CONTRACT_SIGN_LINK": (
        "Contract Ready to Sign",
        "कॉन्ट्रैक्ट साइन के लिए तैयार",
        "চুক্তি স্বাক্ষরের জন্য প্রস্তুত",
        "/customer/contracts",
    ),
    "LEASE_RENEWAL_REMINDER": (
        "Lease Renewal Reminder",
        "लीज रिन्यूअल रिमाइंडर",
        "লিজ নবায়নের রিমাইন্ডার",
        "/customer/contracts",
    ),
    "CONTRACT_AMENDMENT": (
        "Contract Updated",
        "कॉन्ट्रैक्ट अपडेट हुआ",
        "চুক্তি আপডেট হয়েছে",
        "/customer/contract-amendments",
    ),
    "CONTRACT_CREATED": (
        "New Contract Created",
        "नया कॉन्ट्रैक्ट बना",
        "নতুন চুক্তি তৈরি হয়েছে",
        "/customer/contracts",
    ),
    "CONTRACT_ACTIVATED": (
        "Contract Activated",
        "कॉन्ट्रैक्ट सक्रिय हो गया",
        "চুক্তি সক্রিয় হয়েছে",
        "/customer/contracts",
    ),
    "KYC_VERIFIED": (
        "KYC Verified",
        "KYC सत्यापन पूरा",
        "KYC যাচাই সম্পন্ন",
        "/customer/kyc",
    ),
    "KYC_REJECTED": (
        "KYC Needs Attention",
        "KYC दोबारा जांचें",
        "KYC পুনরায় দেখুন",
        "/customer/kyc",
    ),
    "CUSTOMER_WELCOME": (
        "Welcome to Subidha Furniture",
        "सुविधा फर्नीचर में स्वागत है",
        "সুবিধা ফার্নিচারে স্বাগতম",
        "/customer",
    ),
    "WARRANTY_CLAIM": (
        "Warranty / Repair Update",
        "वारंटी / रिपेयर अपडेट",
        "ওয়ারেন্টি / রিপেয়ার আপডেট",
        "/customer/warranty/service-history",
    ),
    "SERVICE_UPDATE": (
        "Service Desk Update",
        "सर्विस डेस्क अपडेट",
        "সার্ভিস ডেস্ক আপডেট",
        "/customer/warranty/service-history",
    ),
    "SUPPORT_TICKET_UPDATE": (
        "Support Ticket Update",
        "सपोर्ट टिकट अपडेट",
        "সাপোর্ট টিকেট আপডেট",
        "/customer/support",
    ),
    "CUSTOM": (
        "Message from Subidha Furniture",
        "सुविधा फर्नीचर का संदेश",
        "সুবিধা ফার্নিচারের বার্তা",
        "/customer/notifications",
    ),
    # Vendor Portal Events
    "VENDOR_PO": (
        "New Purchase Order",
        "नया परचेज ऑर्डर",
        "নতুন পারচেজ অর্ডার",
        "/vendor",
    ),
    "VENDOR_PURCHASE_BILL": (
        "Purchase Bill Recorded",
        "परचेज बिल दर्ज हुआ",
        "পারচেজ বিল নথিভুক্ত",
        "/vendor",
    ),
    "VENDOR_LEDGER": (
        "Vendor Ledger Statement",
        "वेंडर लेजर स्टेटमेंट",
        "ভেন্ডর লেজার স্টেটমেন্ট",
        "/vendor",
    ),
    "VENDOR_PAYMENT": (
        "Vendor Payment Processed",
        "वेंडर भुगतान पूरा हुआ",
        "ভেন্ডর পেমেন্ট সম্পন্ন",
        "/vendor",
    ),
    # Partner Portal Events
    "PARTNER_COMMISSION": (
        "Commission Statement Ready",
        "कमीशन स्टेटमेंट तैयार",
        "কমিশন স্টেটমেন্ট প্রস্তুত",
        "/partner/payouts",
    ),
    "PARTNER_COMMISSION_PAID": (
        "Commission Paid",
        "कमीशन भुगतान हो गया",
        "কমিশন পেমেন্ট সম্পন্ন",
        "/partner/payouts",
    ),
    "PARTNER_CUSTOMER_OVERDUE": (
        "Customer Overdue Follow-Up",
        "ग्राहक बकाया फॉलो-अप",
        "গ্রাহক বকেয়া ফলো-আপ",
        "/partner/notifications",
    ),
    "PARTNER_MONTHLY_SUMMARY": (
        "Monthly Partner Summary",
        "मासिक पार्टनर रिपोर्ट",
        "মাসিক পার্টনার রিপোর্ট",
        "/partner/reports",
    ),
    "PARTNER_BENEFIT_ALERT": (
        "SFEMI Customer Benefit Update",
        "SFEMI ग्राहक लाभ अपडेट",
        "SFEMI গ্রাহক সুবিধা আপডেট",
        "/partner/notifications",
    ),
    "PARTNER_WELCOME": (
        "Welcome Partner",
        "पार्टनर स्वागत है",
        "পার্টনার স্বাগতম",
        "/partner",
    ),
    "PARTNER_LEDGER": (
        "Partner Ledger Statement",
        "पार्टनर लेजर स्टेटमेंट",
        "পার্টনার লেজার স্টেটমেন্ট",
        "/partner/payouts",
    ),
    "PARTNER_REFERRAL": (
        "Customer Enrollment Update",
        "ग्राहक एनरोलमेंट अपडेट",
        "গ্রাহক এনরোলমেন্ট আপডেট",
        "/partner/notifications",
    ),
    "PARTNER_CUSTOMER_LIST": (
        "Attached Customers Summary",
        "जुड़े ग्राहकों की सूची",
        "সংযুক্ত গ্রাহকদের তালিকা",
        "/partner/reports",
    ),
    "PARTNER_CUSTOMER_PAYMENT": (
        "Customer Payment Alert",
        "ग्राहक भुगतान अलर्ट",
        "গ্রাহক পেমেন্ট অ্যালার্ট",
        "/partner/payments",
    ),
    # Staff & Workshop Portal Events
    "STAFF_SALARY": (
        "Salary Slip Ready",
        "सैलरी स्लिप तैयार",
        "বেতন স্লিপ প্রস্তুত",
        "/staff/payslips",
    ),
    "STAFF_SALARY_PAYMENT": (
        "Salary Payment Received",
        "सैलरी भुगतान हो गया",
        "বেতন পরিশোধ সম্পন্ন",
        "/staff/payslips",
    ),
    "STAFF_ATTENDANCE": (
        "Attendance Summary",
        "हाजिरी रिपोर्ट",
        "উপস্থিতির রিপোর্ট",
        "/staff/attendance",
    ),
    "STAFF_ADVANCE": (
        "Staff Advance Update",
        "स्टाफ एडवांस अपडेट",
        "স্টাফ অ্যাডভান্স আপডেট",
        "/staff/notifications",
    ),
    "STAFF_ADVANCE_GIVEN": (
        "Staff Advance Disbursed",
        "स्टाफ एडवांस दिया गया",
        "স্টাফ অ্যাডভান্স প্রদান করা হয়েছে",
        "/staff/notifications",
    ),
    "STAFF_JOB_ASSIGNED": (
        "New Workshop Job Assigned",
        "नया वर्कशॉप काम मिला",
        "নতুন ওয়ার্কশপ কাজ দেওয়া হয়েছে",
        "/staff/tasks",
    ),
    "STAFF_WORKSHEET_PAYOUT": (
        "Work Sheet Payout Receipt",
        "वर्कशीट भुगतान रसीद",
        "ওয়ার্কশিট পেমেন্ট রসিদ",
        "/staff/notifications",
    ),
    "STAFF_DELIVERY_TASK": (
        "Delivery / Pickup Duty Slip",
        "डिलीवरी / पिकअप ड्यूटी",
        "ডেলিভারি / পিকআপ ডিউটি",
        "/staff/tasks",
    ),
    "STAFF_LEAVE_DECISION": (
        "Leave Request Decision",
        "छुट्टी आवेदन अपडेट",
        "ছুটির আবেদনের সিদ্ধান্ত",
        "/staff/leave",
    ),
    "STAFF_EXPENSE_UPDATE": (
        "Expense Claim Update",
        "खर्च क्लेम अपडेट",
        "খরচের ক্লেম আপডেট",
        "/staff/notifications",
    ),
    "STAFF_MATERIAL_SLIP": (
        "Material Issue / Return Slip",
        "मटेरियल स्लिप अपडेट",
        "ম্যাটেরিয়াল স্লিপ আপডেট",
        "/staff/notifications",
    ),
    "STAFF_JOINING_WELCOME": (
        "Welcome to Subidha Team",
        "सुविधा टीम में स्वागत है",
        "সুবিধা টিমে স্বাগতম",
        "/staff",
    ),
}

_GROUP_BATCH_EVENTS = {"SFEMI_GROUP_PROMOTION", "SFEMI_GROUP_DUE"}


def get_push_meta_for_whatsapp_event(event_type: str, language: str = "en") -> tuple[str, str]:
    """Return (localized_title, target_url) for any WhatsAppEventType."""
    key = str(event_type or "CUSTOM").strip().upper()
    en_title, hi_title, bn_title, url = WHATSAPP_EVENT_PUSH_META.get(
        key,
        WHATSAPP_EVENT_PUSH_META["CUSTOM"],
    )
    lang = (language or "en").strip().lower()
    if lang == "hi":
        return hi_title, url
    if lang == "bn":
        return bn_title, url
    return en_title, url


def _truncate_push_body(body: str, limit: int = 220) -> str:
    clean = " ".join((body or "").split())
    if len(clean) <= limit:
        return clean
    return clean[: limit - 1].rstrip() + "…"


def _resolve_whatsapp_push_recipients(
    *,
    event_type: str,
    customer=None,
    subscription=None,
    phone_e164: str = "",
    source_model: str = "",
    source_id: str | int = "",
    batch_code: str = "",
) -> list:
    """Resolve all active Django users who should receive push for a WhatsApp event."""
    from django.contrib.auth import get_user_model

    User = get_user_model()
    recipients_by_id: dict[int, object] = {}

    def _add_user(u):
        if u is not None and getattr(u, "pk", None) and getattr(u, "is_active", True):
            recipients_by_id[u.pk] = u

    # 1. Explicit Customer / Subscription owner
    if customer is not None:
        _add_user(getattr(customer, "user", None))
    if subscription is not None:
        sub_customer = getattr(subscription, "customer", None)
        if sub_customer is not None:
            _add_user(getattr(sub_customer, "user", None))

    # 2. Group SFEMI batch events broadcast to all active batch members
    key = str(event_type or "").strip().upper()
    if key in _GROUP_BATCH_EVENTS:
        resolved_batch_code = (batch_code or "").strip()
        batch_obj = getattr(subscription, "batch", None) if subscription is not None else None
        if not resolved_batch_code and batch_obj is not None:
            resolved_batch_code = str(getattr(batch_obj, "batch_code", "") or "").strip()
        if resolved_batch_code:
            try:
                from subscriptions.models import Subscription, SubscriptionStatus

                batch_subs = (
                    Subscription.objects.select_related("customer__user")
                    .filter(batch__batch_code__iexact=resolved_batch_code)
                    .exclude(status__in=[SubscriptionStatus.CANCELLED, SubscriptionStatus.CLOSED])
                )
                for sub in batch_subs:
                    _add_user(getattr(getattr(sub, "customer", None), "user", None))
            except Exception:  # pragma: no cover - defensive guard
                logger.warning("Could not expand SFEMI batch recipients for %s", resolved_batch_code)

    # 3. Party-specific source links (Staff / Vendor / Partner)
    src_model = str(source_model or "").strip().lower()
    src_id_str = str(source_id or "").strip()
    if src_id_str.isdigit():
        src_pk = int(src_id_str)
        if src_model == "employeeprofile":
            try:
                from accounting.models import EmployeeProfile

                emp = EmployeeProfile.objects.filter(pk=src_pk).first()
                identity = getattr(emp, "staff_identity", None) if emp else None
                _add_user(getattr(identity, "user", None) if identity else None)
            except Exception:  # pragma: no cover
                logger.warning("Could not resolve EmployeeProfile push user id=%s", src_pk)
        elif src_model == "vendor":
            try:
                from accounting.models import Vendor

                vendor = Vendor.objects.select_related("linked_user").filter(pk=src_pk).first()
                _add_user(getattr(vendor, "linked_user", None) if vendor else None)
            except Exception:  # pragma: no cover
                logger.warning("Could not resolve Vendor push user id=%s", src_pk)
        elif src_model in {"user", "partner"}:
            _add_user(User.objects.filter(pk=src_pk, is_active=True).first())

    # 4. Universal phone-number fallback (catches Partner, Vendor, Staff, Customer direct sends)
    if not recipients_by_id and phone_e164:
        digits = "".join(ch for ch in str(phone_e164) if ch.isdigit())
        if len(digits) >= 10:
            last10 = digits[-10:]
            for matched_user in User.objects.filter(is_active=True, phone__endswith=last10):
                _add_user(matched_user)

    return list(recipients_by_id.values())


def send_push_for_whatsapp_event(
    *,
    event_type: str,
    body: str,
    customer=None,
    subscription=None,
    phone_e164: str = "",
    source_model: str = "",
    source_id: str | int = "",
    batch_code: str = "",
    language: str = "en",
    tag: str | None = None,
) -> dict:
    """Best-effort Web Push mirror for ANY of the 60 WhatsApp template events."""
    try:
        users = _resolve_whatsapp_push_recipients(
            event_type=event_type,
            customer=customer,
            subscription=subscription,
            phone_e164=phone_e164,
            source_model=source_model,
            source_id=source_id,
            batch_code=batch_code,
        )
        if not users:
            return {
                "configured": get_vapid_status()["configured"],
                "users": 0,
                "sent": 0,
                "failed": 0,
                "total": 0,
            }
        title, target_url = get_push_meta_for_whatsapp_event(event_type, language=language)
        push_body = _truncate_push_body(body)
        event_tag = tag or f"wa-{str(event_type).lower()}"
        return send_push_to_users(
            users=users,
            title=title,
            body=push_body,
            url=target_url,
            tag=event_tag,
        )
    except Exception as exc:  # pragma: no cover - push must never break WhatsApp/business flows
        logger.warning("WhatsApp->Push mirror failed for %s: %s", event_type, exc)
        return {"configured": False, "users": 0, "sent": 0, "failed": 0, "total": 0, "reason": str(exc)}
