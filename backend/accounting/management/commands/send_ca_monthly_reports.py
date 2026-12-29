from __future__ import annotations

from django.core.management.base import BaseCommand
from django.utils import timezone

from accounting.services.ca_report_sharing_service import (
    get_or_create_ca_sharing_settings,
    previous_month_period,
    send_ca_report_pack,
)
from business_setup.models.ca_sharing import CAReportShareLog


class Command(BaseCommand):
    help = "Send the monthly CA report pack if sharing is enabled and today matches send_day_of_month."

    def add_arguments(self, parser):
        parser.add_argument("--force", action="store_true", help="Send even if today is not send_day_of_month or already sent.")
        parser.add_argument("--year", type=int, default=0, help="Override report year.")
        parser.add_argument("--month", type=int, default=0, help="Override report month (1-12).")

    def handle(self, *args, **options):
        cfg = get_or_create_ca_sharing_settings()
        if not cfg.is_enabled and not options["force"]:
            self.stdout.write("CA report sharing is disabled; skipping.")
            return

        today = timezone.localdate()
        if not options["force"] and today.day != int(cfg.send_day_of_month or 1):
            self.stdout.write(f"Today ({today.day}) != configured send_day_of_month ({cfg.send_day_of_month}); skipping.")
            return

        year = int(options["year"] or 0)
        month = int(options["month"] or 0)
        if not year or not month:
            year, month = previous_month_period(today)

        if not options["force"] and CAReportShareLog.objects.filter(
            period_year=year,
            period_month=month,
            status=CAReportShareLog.Status.SENT,
        ).exists():
            self.stdout.write(f"CA pack for {year}-{month:02d} already sent; skipping (idempotent).")
            return

        log_row = send_ca_report_pack(
            year=year,
            month=month,
            settings_obj=cfg,
            trigger_mode=CAReportShareLog.TriggerMode.SCHEDULED,
        )
        self.stdout.write(f"CA report pack {year}-{month:02d} -> {log_row.recipient_email}: {log_row.status}")
