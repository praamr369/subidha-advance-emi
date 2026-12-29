from __future__ import annotations

import io
import zipfile
from datetime import date

from django.conf import settings as django_settings
from django.core.exceptions import ValidationError
from django.core.mail import EmailMessage
from django.utils import timezone

from accounting.services.export_pack_service import generate_ca_month_end_pack
from business_setup.models.ca_sharing import CAReportShareLog, CAReportSharingSettings


def get_or_create_ca_sharing_settings() -> CAReportSharingSettings:
    obj = CAReportSharingSettings.objects.filter(is_active=True).order_by("-id").first()
    if obj:
        return obj
    return CAReportSharingSettings.objects.create(is_active=True)


def previous_month_period(today: date | None = None) -> tuple[int, int]:
    ref = today or timezone.localdate()
    if ref.month == 1:
        return ref.year - 1, 12
    return ref.year, ref.month - 1


def compute_next_scheduled_send_date(
    settings_obj: CAReportSharingSettings,
    *,
    today: date | None = None,
) -> date:
    ref = today or timezone.localdate()
    day = max(1, min(28, int(settings_obj.send_day_of_month or 1)))
    if ref.day < day:
        return date(ref.year, ref.month, day)
    if ref.month == 12:
        return date(ref.year + 1, 1, day)
    return date(ref.year, ref.month + 1, day)


def build_gst_threshold_status() -> dict:
    """Read-only GST mode and FY turnover threshold posture for CA sharing UI."""
    result = {
        "mode": "GST_UNREGISTERED",
        "is_gst_registered": False,
        "gstin": "",
        "aggregate_turnover": "0.00",
        "threshold_amount": "4000000.00",
        "threshold_percent": 0.0,
        "threshold_triggered": False,
        "alerts": [],
    }
    try:
        from accounting.services.compliance_alert_service import (
            build_threshold_alerts,
            build_turnover_summary,
            ensure_default_compliance_thresholds,
        )
        from accounting.services.tax_profile_service import build_tax_profile_snapshot

        snapshot = build_tax_profile_snapshot() or {}
        mode = str(snapshot.get("mode") or "GST_UNREGISTERED")
        result["mode"] = mode
        result["is_gst_registered"] = mode == "GST_REGISTERED" or bool(snapshot.get("is_gst_registered"))
        result["gstin"] = str(snapshot.get("gstin") or "")

        ensure_default_compliance_thresholds()
        summary = build_turnover_summary() or {}
        agg = float(summary.get("aggregate_turnover") or 0)
        result["aggregate_turnover"] = f"{agg:.2f}"
        alerts = build_threshold_alerts(summary=summary) or []
        result["alerts"] = alerts
        if alerts:
            first = alerts[0]
            thr = float(first.get("threshold_amount") or 4000000)
            result["threshold_amount"] = f"{thr:.2f}"
            result["threshold_percent"] = round((agg / thr) * 100.0, 2) if thr > 0 else 0.0
            result["threshold_triggered"] = any(bool(a.get("triggered")) for a in alerts)
    except Exception:
        pass
    return result


def _parse_cc_emails(raw: str) -> list[str]:
    return [part.strip() for part in (raw or "").split(",") if part.strip() and "@" in part]


def build_filtered_ca_pack(
    *,
    year: int,
    month: int,
    settings_obj: CAReportSharingSettings,
    performed_by=None,
) -> tuple[str, bytes, list[str]]:
    """Reuse generate_ca_month_end_pack and include only the reports enabled in CA settings."""
    filename, raw_zip = generate_ca_month_end_pack(year=year, month=month, created_by=performed_by)
    tag = f"{year}_{month:02d}"
    include_map = {
        f"GSTR1_Sales_{tag}.csv": ("GSTR1_SALES", bool(settings_obj.share_gstr1_sales)),
        f"GSTR2_Purchases_{tag}.csv": ("GSTR2_PURCHASES", bool(settings_obj.share_gstr2_purchases)),
        f"Cash_Bank_Book_{tag}.csv": ("CASH_BANK_BOOK", bool(settings_obj.share_cash_bank_book)),
        f"Trial_Balance_{tag}.csv": ("TRIAL_BALANCE", bool(settings_obj.share_trial_balance)),
    }
    included_keys: list[str] = []
    out_buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as src, zipfile.ZipFile(
        out_buf, "w", compression=zipfile.ZIP_DEFLATED
    ) as dst:
        for member in src.namelist():
            if member in include_map:
                key, enabled = include_map[member]
                if not enabled:
                    continue
                included_keys.append(key)
            dst.writestr(member, src.read(member))
    return filename, out_buf.getvalue(), included_keys


def send_ca_report_pack(
    *,
    year: int,
    month: int,
    settings_obj: CAReportSharingSettings | None = None,
    trigger_mode: str = CAReportShareLog.TriggerMode.MANUAL,
    performed_by=None,
    recipient_override: str | None = None,
) -> CAReportShareLog:
    cfg = settings_obj or get_or_create_ca_sharing_settings()
    recipient = (recipient_override or cfg.ca_email or "").strip()
    if not recipient or "@" not in recipient:
        raise ValidationError("A valid CA recipient email address is required before sending.")
    if not cfg.selected_report_keys():
        raise ValidationError("Select at least one report to include in the CA pack.")

    cc_list = _parse_cc_emails(cfg.cc_emails)
    filename, zip_bytes, included_keys = build_filtered_ca_pack(
        year=year,
        month=month,
        settings_obj=cfg,
        performed_by=performed_by,
    )
    period_label = f"{year}-{month:02d}"
    gst_status = build_gst_threshold_status()

    subject = f"Subidha Furniture — Monthly CA Report Pack ({period_label})"
    body_lines = [
        f"Dear {cfg.ca_name or 'Chartered Accountant'},",
        "",
        f"Please find attached the monthly accounting report pack for period {period_label}.",
        f"Tax Mode: {gst_status['mode']}",
        f"Included Reports: {', '.join(included_keys)}",
        f"Attachment: {filename}",
    ]
    if cfg.notes:
        body_lines.extend(["", f"Notes: {cfg.notes}"])
    body_lines.extend(
        [
            "",
            "This report pack is generated from SUBIDHA CORE posted business records.",
            "Regards,",
            "Subidha Furniture",
        ]
    )

    from_email = getattr(django_settings, "DEFAULT_FROM_EMAIL", None) or None
    msg = EmailMessage(
        subject=subject,
        body="\n".join(body_lines),
        from_email=from_email,
        to=[recipient],
        cc=cc_list,
    )
    msg.attach(filename, zip_bytes, "application/zip")

    status_val = CAReportShareLog.Status.SENT
    err_msg = ""
    try:
        sent_count = msg.send(fail_silently=False)
        if not sent_count:
            status_val = CAReportShareLog.Status.FAILED
            err_msg = "Email backend returned 0 messages sent."
    except Exception as exc:
        status_val = CAReportShareLog.Status.FAILED
        err_msg = str(exc)[:1000]

    log_row = CAReportShareLog.objects.create(
        settings_ref=cfg,
        period_year=year,
        period_month=month,
        recipient_email=recipient,
        cc_emails=", ".join(cc_list),
        reports_included=included_keys,
        attachment_filename=filename,
        trigger_mode=trigger_mode,
        status=status_val,
        error_message=err_msg,
        sent_by=performed_by,
    )

    cfg.last_sent_at = timezone.now()
    cfg.last_sent_period = period_label
    cfg.last_sent_status = status_val
    cfg.save(update_fields=["last_sent_at", "last_sent_period", "last_sent_status", "updated_at"])
    return log_row
