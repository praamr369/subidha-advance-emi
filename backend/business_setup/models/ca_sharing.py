from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

from business_setup.models.core import BusinessSetupTimeStampedModel


class CAReportSharingSettings(BusinessSetupTimeStampedModel):
    """
    Singleton configuration for monthly CA report sharing (GST & Non-GST packs).

    This model controls outbound reporting preferences only. It never alters
    invoices, payments, ledgers, tax postings, or audit records.
    """

    is_enabled = models.BooleanField(default=False)
    ca_name = models.CharField(max_length=120, blank=True, default="")
    ca_firm_name = models.CharField(max_length=160, blank=True, default="")
    ca_email = models.EmailField(blank=True, default="")
    cc_emails = models.CharField(
        max_length=500,
        blank=True,
        default="",
        help_text="Optional comma-separated CC email addresses (e.g. owner email).",
    )
    ca_phone = models.CharField(max_length=25, blank=True, default="")
    ca_membership_no = models.CharField(max_length=40, blank=True, default="")
    send_day_of_month = models.PositiveSmallIntegerField(
        default=1,
        validators=[MinValueValidator(1), MaxValueValidator(28)],
        help_text="Day of each month (1–28) to send the previous month's report pack.",
    )
    share_gstr1_sales = models.BooleanField(default=True)
    share_gstr2_purchases = models.BooleanField(default=True)
    share_cash_bank_book = models.BooleanField(default=True)
    share_trial_balance = models.BooleanField(default=True)
    include_non_gst_registers = models.BooleanField(default=True)
    notes = models.TextField(blank=True, default="")
    is_active = models.BooleanField(default=True, db_index=True)

    last_sent_at = models.DateTimeField(null=True, blank=True)
    last_sent_period = models.CharField(max_length=7, blank=True, default="")
    last_sent_status = models.CharField(max_length=20, blank=True, default="")

    class Meta:
        db_table = "ca_report_sharing_settings"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["is_active"], name="ca_sharing_is_active_idx")]

    def clean(self):
        errors = {}
        if self.is_active and CAReportSharingSettings.objects.filter(is_active=True).exclude(pk=self.pk).exists():
            errors["is_active"] = "Only one active CA report sharing settings record is allowed."
        if self.send_day_of_month is None or self.send_day_of_month < 1 or self.send_day_of_month > 28:
            errors["send_day_of_month"] = "Send day must be between 1 and 28."
        if self.is_enabled:
            if not (self.ca_email or "").strip():
                errors["ca_email"] = "CA email address is required when sharing is enabled."
            if not any(
                [
                    self.share_gstr1_sales,
                    self.share_gstr2_purchases,
                    self.share_cash_bank_book,
                    self.share_trial_balance,
                ]
            ):
                errors["share_gstr1_sales"] = "Select at least one report to share with your CA."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        for field in (
            "ca_name",
            "ca_firm_name",
            "ca_email",
            "cc_emails",
            "ca_phone",
            "ca_membership_no",
            "notes",
            "last_sent_period",
            "last_sent_status",
        ):
            setattr(self, field, (getattr(self, field, "") or "").strip())
        self.full_clean()
        super().save(*args, **kwargs)

    def selected_report_keys(self) -> list[str]:
        keys: list[str] = []
        if self.share_gstr1_sales:
            keys.append("GSTR1_SALES")
        if self.share_gstr2_purchases:
            keys.append("GSTR2_PURCHASES")
        if self.share_cash_bank_book:
            keys.append("CASH_BANK_BOOK")
        if self.share_trial_balance:
            keys.append("TRIAL_BALANCE")
        return keys

    def __str__(self):
        return self.ca_email or self.ca_name or "CA Report Sharing Settings"


class CAReportShareLog(BusinessSetupTimeStampedModel):
    """Append-only audit log of every manual or scheduled CA report dispatch."""

    class TriggerMode(models.TextChoices):
        MANUAL = "MANUAL", "Manual Send"
        SCHEDULED = "SCHEDULED", "Scheduled Monthly"

    class Status(models.TextChoices):
        SENT = "SENT", "Sent"
        FAILED = "FAILED", "Failed"

    settings_ref = models.ForeignKey(
        CAReportSharingSettings,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="share_logs",
    )
    period_year = models.PositiveIntegerField()
    period_month = models.PositiveSmallIntegerField(validators=[MinValueValidator(1), MaxValueValidator(12)])
    recipient_email = models.EmailField()
    cc_emails = models.CharField(max_length=500, blank=True, default="")
    reports_included = models.JSONField(default=list, blank=True)
    attachment_filename = models.CharField(max_length=160, blank=True, default="")
    trigger_mode = models.CharField(max_length=20, choices=TriggerMode.choices, default=TriggerMode.MANUAL)
    status = models.CharField(max_length=20, choices=Status.choices, db_index=True)
    error_message = models.TextField(blank=True, default="")
    sent_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ca_report_share_logs",
    )

    class Meta:
        db_table = "ca_report_share_logs"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["period_year", "period_month", "status"], name="ca_share_log_period_idx"),
        ]

    def __str__(self):
        return f"CA Share {self.period_year}-{self.period_month:02d} -> {self.recipient_email} [{self.status}]"
