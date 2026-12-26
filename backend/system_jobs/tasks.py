from __future__ import annotations

import logging

logger = logging.getLogger(__name__)

try:
    from celery import shared_task
except ModuleNotFoundError:  # pragma: no cover - local/test environments without Celery
    class _FallbackTaskRequest:
        id = ""

    class _FallbackTaskSelf:
        request = _FallbackTaskRequest()

    def shared_task(*_args, **_kwargs):
        bind = bool(_kwargs.get("bind"))

        def decorator(func):
            if not bind:
                return func

            def _wrapped(*args, **kwargs):
                if args:
                    return func(*args, **kwargs)
                return func(_FallbackTaskSelf(), **kwargs)

            return _wrapped

        return decorator
from django.utils import timezone

from reminders.services.emi_reminder_jobs import (
    generate_emi_due_reminders_for_date,
    generate_emi_overdue_reminders,
)
from reminders.services.rent_reminder_generation import generate_rent_due_reminders
from system_jobs.models import SystemJobStatus
from system_jobs.services.broadcast import notify_all_active_admins
from system_jobs.services.job_runner import run_idempotent_job
from system_jobs.services.notifications import emit_notification, notify_admins_of_job


@shared_task(name="system_jobs.tasks.daily_emi_due_reminders", bind=True)
def daily_emi_due_reminders(self):
    today = timezone.localdate()
    key = f"emi-due:{today.isoformat()}"

    def body(log):
        summary = generate_emi_due_reminders_for_date(on_date=today, performed_by=None)
        try:
            from reminders.services.whatsapp_outbox_service import queue_upcoming_emi_reminders
            summary["whatsapp_outbox"] = queue_upcoming_emi_reminders(days_ahead=2)
        except Exception:
            pass
        if summary["created_count"] > 0:
            notify_all_active_admins(
                module="billing",
                title="EMI due reminders generated",
                body=f"Created {summary['created_count']} internal EMI due reminders for {today}.",
                dedupe_prefix=f"{key}:notify",
                payload=summary,
                source_job=log,
            )
        return summary

    log, meta = run_idempotent_job(
        idempotency_key=key,
        job_type="daily_emi_due_reminders",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(
            job=log,
            title="EMI due reminder job failed",
            body=log.failure_reason[:2000],
            module="system",
        )
    return meta


@shared_task(name="system_jobs.tasks.daily_emi_overdue_reminders", bind=True)
def daily_emi_overdue_reminders(self):
    today = timezone.localdate()
    key = f"emi-overdue:{today.isoformat()}"

    def body(log):
        summary = generate_emi_overdue_reminders(as_of=today, performed_by=None)
        if summary["created_count"] > 0:
            notify_all_active_admins(
                module="billing",
                title="Overdue EMI reminders generated",
                body=f"Created {summary['created_count']} overdue EMI reminders as of {today}.",
                dedupe_prefix=f"{key}:notify",
                payload=summary,
                source_job=log,
            )
        return summary

    log, meta = run_idempotent_job(
        idempotency_key=key,
        job_type="daily_emi_overdue_reminders",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(
            job=log,
            title="Overdue EMI reminder job failed",
            body=log.failure_reason[:2000],
            module="system",
        )
    return meta


@shared_task(name="system_jobs.tasks.daily_rent_due_reminders", bind=True)
def daily_rent_due_reminders(self):
    today = timezone.localdate()
    key = f"rent-due:{today.isoformat()}"

    def body(log):
        summary = generate_rent_due_reminders(as_of=today, performed_by=None)
        if summary["created_count"] > 0:
            notify_all_active_admins(
                module="rent",
                title="Rent / lease due reminders generated",
                body=f"Created {summary['created_count']} internal rent reminders.",
                dedupe_prefix=f"{key}:notify",
                payload=summary,
                source_job=log,
            )
        return summary

    log, meta = run_idempotent_job(
        idempotency_key=key,
        job_type="daily_rent_due_reminders",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(job=log, title="Rent reminder job failed", body=log.failure_reason[:2000], module="system")
    return meta


@shared_task(name="system_jobs.tasks.daily_accounting_health_check", bind=True)
def daily_accounting_health_check(self):
    today = timezone.localdate()
    key = f"acct-health:{today.isoformat()}"

    def body(log):
        from accounting.services.control_validation_service import validate_financial_period_balance

        payload = validate_financial_period_balance(date_from=today.replace(day=1), date_to=today)
        warn = int(payload.get("unbalanced_group_count") or 0)
        if warn > 0:
            notify_all_active_admins(
                module="accounting",
                title="Accounting health warnings",
                body=f"Unbalanced journal groups detected in period: {warn}.",
                dedupe_prefix=f"{key}:notify",
                payload=payload,
                source_job=log,
            )
        return payload

    log, meta = run_idempotent_job(
        idempotency_key=key,
        job_type="daily_accounting_health_check",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(job=log, title="Accounting health job failed", body=log.failure_reason[:2000], module="system")
    return meta


@shared_task(name="system_jobs.tasks.daily_inventory_reorder_check", bind=True)
def daily_inventory_reorder_check(self):
    today = timezone.localdate()
    key = f"inv-reorder:{today.isoformat()}"

    def body(log):
        from inventory.services.demand_service import get_purchase_suggestions

        suggestions = get_purchase_suggestions(product_ids=None)
        per_source_created = 0
        for item in suggestions[:200]:
            product_id = item.get("product_id")
            if not product_id:
                continue
            dedupe_key = f"{key}:product:{product_id}"
            _notification, created = emit_notification(
                module="inventory",
                title="Stock low alert",
                body=f"{item.get('product_name') or 'Product'} requires review ({item.get('trigger') or 'LOW_STOCK'}).",
                payload={
                    "product_id": product_id,
                    "product_code": item.get("product_code"),
                    "product_name": item.get("product_name"),
                    "trigger": item.get("trigger"),
                    "physical_stock": str(item.get("physical_stock") or ""),
                    "available_stock": str(item.get("available_stock") or ""),
                    "low_stock_threshold": str(item.get("low_stock_threshold") or ""),
                    "suggested_order_quantity": str(item.get("suggested_order_quantity") or ""),
                },
                dedupe_key=dedupe_key,
                source_job=log,
            )
            if created:
                per_source_created += 1
        if suggestions:
            notify_all_active_admins(
                module="inventory",
                title="Inventory reorder suggestions",
                body=f"{len(suggestions)} product(s) need review based on stock and demand.",
                dedupe_prefix=f"{key}:notify",
                payload={"count": len(suggestions), "per_source_alerts_created": per_source_created},
                source_job=log,
            )
        return {"count": len(suggestions), "per_source_alerts_created": per_source_created}

    log, meta = run_idempotent_job(
        idempotency_key=key,
        job_type="daily_inventory_reorder_check",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(job=log, title="Inventory reorder job failed", body=log.failure_reason[:2000], module="system")
    return meta


@shared_task(name="system_jobs.tasks.daily_report_snapshot", bind=True)
def daily_report_snapshot(self):
    today = timezone.localdate()
    key = f"report-snap:{today.isoformat()}"

    def body(log):
        from inventory.services.stock_service import build_stock_summary

        snap = build_stock_summary()
        return {"as_of": today.isoformat(), "inventory_items": snap.get("count", 0)}

    log, meta = run_idempotent_job(
        idempotency_key=key,
        job_type="daily_report_snapshot",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(job=log, title="Report snapshot job failed", body=log.failure_reason[:2000], module="reports")
    return meta


@shared_task(name="system_jobs.tasks.nightly_failed_pdf_regeneration_scan", bind=True)
def nightly_failed_pdf_regeneration_scan(self):
    day = timezone.localdate()
    key = f"pdf-regen:{day.isoformat()}"

    def body(_log):
        # Placeholder: discover failed PDF artifacts when a durable queue exists.
        return {"candidates": 0, "note": "No automated PDF regeneration candidates in this build."}

    log, meta = run_idempotent_job(
        idempotency_key=key,
        job_type="nightly_failed_pdf_regeneration_scan",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(job=log, title="PDF regeneration scan failed", body=log.failure_reason[:2000], module="system")
    return meta


# ---------------------------------------------------------------------------
# Phase 1 P0: Async Email & WebPush Tasks (with safe sync fallback)
# ---------------------------------------------------------------------------

def _should_enqueue_celery() -> bool:
    """Return True when a live Celery broker is configured and eager mode is off."""
    from django.conf import settings

    broker = (getattr(settings, "CELERY_BROKER_URL", "") or "").strip()
    eager = bool(getattr(settings, "CELERY_TASK_ALWAYS_EAGER", False))
    return bool(broker) and not eager


@shared_task(
    name="system_jobs.tasks.send_email_async",
    bind=True,
    max_retries=2,
    default_retry_delay=30,
)
def send_email_async(
    self,
    *,
    subject: str,
    message: str,
    from_email: str | None = None,
    recipient_list: list[str],
    fail_silently: bool = True,
):
    """Send an operational email off the Gunicorn request worker."""
    from django.conf import settings
    from django.core.mail import send_mail

    recipients = [str(r).strip() for r in (recipient_list or []) if str(r).strip()]
    if not recipients:
        return {"sent": 0, "skipped": "no_recipients"}
    sender = from_email or getattr(settings, "DEFAULT_FROM_EMAIL", None)
    try:
        count = send_mail(
            subject=subject,
            message=message,
            from_email=sender,
            recipient_list=recipients,
            fail_silently=False,
        )
        return {"sent": int(count), "recipients": len(recipients)}
    except Exception as exc:
        if self.request.retries < self.max_retries:
            raise self.retry(exc=exc)
        if fail_silently:
            logger.warning("send_email_async failed after retries for %s: %s", recipients, exc)
            return {"sent": 0, "error": str(exc)[:255]}
        raise


def enqueue_email_async(
    *,
    subject: str,
    message: str,
    from_email: str | None = None,
    recipient_list: list[str],
    fail_silently: bool = True,
) -> bool:
    """Queue email on Celery after DB commit, falling back to sync if unavailable."""
    from django.conf import settings
    from django.core.mail import send_mail
    from django.db import transaction

    recipients = [str(r).strip() for r in (recipient_list or []) if str(r).strip()]
    if not recipients:
        return False
    sender = from_email or getattr(settings, "DEFAULT_FROM_EMAIL", None)

    if not _should_enqueue_celery():
        send_mail(
            subject=subject,
            message=message,
            from_email=sender,
            recipient_list=recipients,
            fail_silently=fail_silently,
        )
        return True

    def _publish():
        try:
            if not hasattr(send_email_async, "delay"):
                raise RuntimeError("Celery task delay() unavailable.")
            send_email_async.delay(
                subject=subject,
                message=message,
                from_email=sender,
                recipient_list=recipients,
                fail_silently=fail_silently,
            )
        except Exception as exc:
            logger.warning("Celery enqueue failed for send_email_async; falling back to sync: %s", exc)
            send_mail(
                subject=subject,
                message=message,
                from_email=sender,
                recipient_list=recipients,
                fail_silently=fail_silently,
            )

    transaction.on_commit(_publish)
    return True


@shared_task(
    name="system_jobs.tasks.send_whatsapp_event_push_async",
    bind=True,
    max_retries=1,
    default_retry_delay=15,
)
def send_whatsapp_event_push_async(
    self,
    *,
    event_type: str,
    body: str,
    customer_id: int | None = None,
    subscription_id: int | None = None,
    phone_e164: str = "",
    source_model: str = "",
    source_id: str = "",
    batch_code: str = "",
    language: str = "en",
    tag: str | None = None,
):
    """Send WebPush mirror for a WhatsApp outbox event off the request worker."""
    from contracts.models import Subscription
    from customers.models import Customer
    from reminders.services.web_push_service import send_push_for_whatsapp_event

    customer = Customer.objects.filter(pk=customer_id).first() if customer_id else None
    subscription = Subscription.objects.filter(pk=subscription_id).first() if subscription_id else None
    return send_push_for_whatsapp_event(
        event_type=event_type,
        body=body,
        customer=customer,
        subscription=subscription,
        phone_e164=phone_e164,
        source_model=source_model,
        source_id=source_id,
        batch_code=batch_code,
        language=language,
        tag=tag,
    )


def enqueue_whatsapp_event_push_async(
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
) -> None:
    """Enqueue WhatsApp->Push mirror on Celery (call inside transaction.on_commit)."""
    from reminders.services.web_push_service import send_push_for_whatsapp_event

    if _should_enqueue_celery():
        try:
            if not hasattr(send_whatsapp_event_push_async, "delay"):
                raise RuntimeError("Celery task delay() unavailable.")
            send_whatsapp_event_push_async.delay(
                event_type=event_type,
                body=body,
                customer_id=getattr(customer, "pk", None),
                subscription_id=getattr(subscription, "pk", None),
                phone_e164=phone_e164,
                source_model=source_model,
                source_id=str(source_id or ""),
                batch_code=batch_code,
                language=language,
                tag=tag,
            )
            return
        except Exception as exc:
            logger.warning("Celery enqueue failed for send_whatsapp_event_push_async; falling back to sync: %s", exc)

    send_push_for_whatsapp_event(
        event_type=event_type,
        body=body,
        customer=customer,
        subscription=subscription,
        phone_e164=phone_e164,
        source_model=source_model,
        source_id=source_id,
        batch_code=batch_code,
        language=language,
        tag=tag,
    )


# ---------------------------------------------------------------------------
# Phase 2 P0: Bulk Accounting Bridge Posting Task (durable via SystemJobLog)
# ---------------------------------------------------------------------------

@shared_task(name="system_jobs.tasks.batch_post_bridge_candidates_async", bind=True)
def batch_post_bridge_candidates_async(
    self,
    *,
    job_key: str,
    candidate_ids: list[str],
    idempotency_keys: dict[str, str],
    confirmed: bool,
    posting_note: str = "",
    actor_id: int | None = None,
):
    """Execute bulk accounting bridge posting off the Gunicorn request worker."""
    from django.contrib.auth import get_user_model
    from accounting.services.accounting_bridge_safe_post_service import (
        batch_post_bridge_candidates,
    )

    user_model = get_user_model()
    actor = user_model.objects.filter(pk=actor_id).first() if actor_id else None

    def body(_log):
        return batch_post_bridge_candidates(
            candidate_ids=candidate_ids,
            idempotency_keys=idempotency_keys,
            confirmed=confirmed,
            posting_note=posting_note,
            actor=actor,
        )

    log, meta = run_idempotent_job(
        idempotency_key=job_key,
        job_type="batch_post_bridge_candidates",
        celery_task_id=getattr(self.request, "id", "") or "",
        body=body,
    )
    if meta.get("skipped"):
        return meta
    if log.status == SystemJobStatus.FAILED:
        notify_admins_of_job(
            job=log,
            title="Bulk accounting bridge posting failed",
            body=(log.failure_reason or "")[:2000],
            module="accounting",
        )
    return meta
