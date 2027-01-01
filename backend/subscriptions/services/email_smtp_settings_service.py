import json
import logging
import urllib.request
from email.utils import parseaddr

from django.conf import settings as django_settings
from django.core.mail import EmailMessage, get_connection
from django.utils import timezone

from subscriptions.models_email_smtp_settings import EmailSMTPSettings

logger = logging.getLogger(__name__)


def emit_hybrid_email_webhook(event_name: str, payload: dict) -> dict:
    """Emit an optional server-configured webhook for email.sending / email.sent / email.failed.

    Uses only ``settings.HYBRID_EMAIL_WEBHOOK_URL`` (never user input) and never
    raises so a webhook outage cannot block or fail outbound email delivery.
    """
    webhook_url = str(getattr(django_settings, "HYBRID_EMAIL_WEBHOOK_URL", "") or "").strip()
    if not webhook_url or not webhook_url.startswith(("https://", "http://")):
        return {"configured": False, "delivered": False, "status_code": None, "error": ""}

    body = json.dumps({"event": event_name, **payload}, default=str).encode("utf-8")
    req = urllib.request.Request(
        webhook_url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Subidha-Event": event_name,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            status_code = getattr(resp, "status", None)
            delivered = status_code is not None and 200 <= int(status_code) < 300
            return {
                "configured": True,
                "delivered": delivered,
                "status_code": int(status_code) if status_code is not None else None,
                "error": "" if delivered else f"HTTP {status_code}",
            }
    except Exception as exc:
        logger.warning("Hybrid email webhook %s failed: %s", event_name, exc)
        return {"configured": True, "delivered": False, "status_code": None, "error": str(exc)[:200]}


def get_or_create_email_smtp_settings() -> EmailSMTPSettings:
    settings_obj = EmailSMTPSettings.objects.filter(is_active=True).first()
    if settings_obj:
        return settings_obj
    return EmailSMTPSettings.objects.create()


def get_active_email_smtp_settings() -> EmailSMTPSettings | None:
    """
    Used by the dynamic SMTP email backend. Must never raise -- callers fall
    back to the static/env-configured backend if this returns None.
    """
    try:
        return EmailSMTPSettings.objects.filter(is_active=True, is_enabled=True).first()
    except Exception:
        return None


def get_env_email_smtp_status() -> dict:
    """Inspect static Django/backend/.env EMAIL_* settings without exposing secrets."""
    backend = str(getattr(django_settings, "EMAIL_BACKEND_FALLBACK", "") or "").strip()
    host = str(getattr(django_settings, "EMAIL_HOST", "") or "").strip()
    port = int(getattr(django_settings, "EMAIL_PORT", 25) or 25)
    username = str(getattr(django_settings, "EMAIL_HOST_USER", "") or "").strip()
    password = str(getattr(django_settings, "EMAIL_HOST_PASSWORD", "") or "")
    use_tls = bool(getattr(django_settings, "EMAIL_USE_TLS", False))
    use_ssl = bool(getattr(django_settings, "EMAIL_USE_SSL", False))
    default_from = str(getattr(django_settings, "DEFAULT_FROM_EMAIL", "") or "").strip()

    is_smtp_backend = backend == "django.core.mail.backends.smtp.EmailBackend"
    is_non_local_host = bool(host and host.lower() not in {"localhost", "127.0.0.1"})
    configured = bool(is_smtp_backend and is_non_local_host and username and password)
    from_name, parsed_email = parseaddr(default_from)
    from_email = parsed_email or username
    return {
        "enabled": configured,
        "configured": configured,
        "source": "ENV" if configured else "NONE",
        "smtp_host": host or "smtp.gmail.com",
        "smtp_port": port,
        "use_tls": use_tls,
        "use_ssl": use_ssl,
        "from_email": from_email if configured else "",
        "from_name": (from_name or "Subidha Furniture").strip(),
    }


def get_effective_email_smtp_status() -> dict:
    """Resolve active outbound email status: enabled DB settings first, then backend/.env SMTP."""
    settings_obj = EmailSMTPSettings.objects.filter(is_active=True).first()
    db_configured = bool(
        settings_obj and settings_obj.smtp_username and settings_obj.has_app_password
    )
    if settings_obj and settings_obj.is_enabled and db_configured:
        return {
            "enabled": True,
            "configured": True,
            "source": "DB",
            "settings_obj": settings_obj,
            "smtp_host": settings_obj.smtp_host,
            "from_email": settings_obj.effective_from_email,
            "from_name": (settings_obj.from_name or "Subidha Furniture").strip(),
            "reason": "",
        }

    env_status = get_env_email_smtp_status()
    if env_status["enabled"]:
        return {
            "enabled": True,
            "configured": True,
            "source": "ENV",
            "settings_obj": settings_obj,
            "smtp_host": env_status["smtp_host"],
            "from_email": env_status["from_email"],
            "from_name": env_status["from_name"],
            "reason": "",
        }

    if settings_obj and not db_configured:
        reason = "Configure Gmail SMTP in Settings or backend/.env (EMAIL_HOST, EMAIL_HOST_USER, EMAIL_HOST_PASSWORD)."
    elif settings_obj and not settings_obj.is_enabled:
        reason = "Gmail SMTP in Settings is saved but disabled, and backend/.env SMTP is not configured."
    else:
        reason = "Gmail SMTP is not configured in Settings or backend/.env yet."

    return {
        "enabled": False,
        "configured": db_configured,
        "source": "NONE",
        "settings_obj": settings_obj,
        "smtp_host": settings_obj.smtp_host if settings_obj else (env_status["smtp_host"] or "smtp.gmail.com"),
        "from_email": "",
        "from_name": (settings_obj.from_name if settings_obj else env_status["from_name"]) or "Subidha Furniture",
        "reason": reason,
    }


def send_env_test_email(*, recipient: str) -> None:
    """Send a test email using static backend/.env EMAIL_* SMTP settings."""
    env_status = get_env_email_smtp_status()
    connection = get_connection(
        backend="django.core.mail.backends.smtp.EmailBackend",
        host=django_settings.EMAIL_HOST,
        port=django_settings.EMAIL_PORT,
        username=django_settings.EMAIL_HOST_USER,
        password=django_settings.EMAIL_HOST_PASSWORD,
        use_tls=django_settings.EMAIL_USE_TLS,
        use_ssl=django_settings.EMAIL_USE_SSL,
        timeout=int(getattr(django_settings, "EMAIL_TIMEOUT", 25) or 25),
        fail_silently=False,
    )
    from_email = (
        f"{env_status['from_name']} <{env_status['from_email']}>"
        if env_status["from_name"]
        else env_status["from_email"]
    )
    message = EmailMessage(
        subject="Subidha Furniture -- SMTP test email (.env)",
        body=(
            "This is a test email from your Subidha Furniture admin panel.\n\n"
            "If you received this, your backend/.env SMTP settings are working correctly "
            "and can be used for invoices, contracts, EMI/rent schedules, and OTP delivery."
        ),
        from_email=from_email,
        to=[recipient],
        connection=connection,
    )
    message.send()


def send_test_email(*, settings_obj: EmailSMTPSettings, recipient: str) -> None:
    """
    Sends a real test email using the settings currently on the instance
    (which may not yet be saved as enabled), so an admin can verify
    credentials before flipping is_enabled on.
    """
    connection = get_connection(
        backend="django.core.mail.backends.smtp.EmailBackend",
        host=settings_obj.smtp_host,
        port=settings_obj.smtp_port,
        username=settings_obj.smtp_username,
        password=settings_obj.get_app_password(),
        use_tls=settings_obj.use_tls,
        use_ssl=settings_obj.use_ssl,
        timeout=int(getattr(django_settings, "EMAIL_TIMEOUT", 25) or 25),
        fail_silently=False,
    )
    message = EmailMessage(
        subject="Subidha Furniture -- SMTP test email",
        body=(
            "This is a test email from your Subidha Furniture admin panel.\n\n"
            "If you received this, your SMTP settings are working correctly and "
            "can be used for customer/user OTP delivery."
        ),
        from_email=settings_obj.effective_from_email,
        to=[recipient],
        connection=connection,
    )
    message.send()


def record_test_result(*, settings_obj: EmailSMTPSettings, success: bool, message: str) -> None:
    settings_obj.last_test_at = timezone.now()
    settings_obj.last_test_success = success
    settings_obj.last_test_message = message[:500]
    settings_obj.save(update_fields=["last_test_at", "last_test_success", "last_test_message", "updated_at"])
