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
