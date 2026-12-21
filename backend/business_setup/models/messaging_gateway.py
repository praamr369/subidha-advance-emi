from __future__ import annotations

from django.core.exceptions import ValidationError
from django.db import models

from business_setup.models.core import BusinessSetupTimeStampedModel
from subscriptions.services.secret_crypto import decrypt_secret, encrypt_secret


class OtpDeliveryMode(models.TextChoices):
    AUTO = "auto", "Auto (SMS then Email fallback)"
    SMS = "sms", "SMS Only"
    EMAIL = "email", "Email Only"
    SMS_EMAIL = "sms_email", "Both SMS and Email"
    CONSOLE = "console", "Console Log (Local Dev Only)"


class MessagingGatewayProvider(models.TextChoices):
    DISABLED = "disabled", "Disabled"
    CONSOLE = "console", "Console Log (Local Dev Only)"
    HTTP_JSON = "http_json", "HTTP JSON Webhook / Provider API"


class MessagingGatewaySettings(BusinessSetupTimeStampedModel):
    """
    Admin-configurable SMS, WhatsApp API, and OTP delivery settings.

    Replaces .env-only gateway configuration with DB-backed encrypted secrets
    (following the exact PaymentGatewaySettings / EmailSMTPSettings pattern).
    API tokens are Fernet-encrypted at rest and never echoed back in responses.
    """

    otp_delivery_backend = models.CharField(
        max_length=20,
        choices=OtpDeliveryMode.choices,
        default=OtpDeliveryMode.AUTO,
    )
    otp_allow_email_fallback = models.BooleanField(default=True)

    sms_gateway_provider = models.CharField(
        max_length=20,
        choices=MessagingGatewayProvider.choices,
        default=MessagingGatewayProvider.DISABLED,
    )
    sms_gateway_url = models.CharField(max_length=255, blank=True, default="")
    sms_gateway_token_encrypted = models.TextField(blank=True, default="")
    sms_sender_id = models.CharField(max_length=20, blank=True, default="")

    whatsapp_gateway_url = models.CharField(max_length=255, blank=True, default="")
    whatsapp_gateway_token_encrypted = models.TextField(blank=True, default="")

    timeout_seconds = models.PositiveSmallIntegerField(default=10)
    is_enabled = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True, db_index=True)

    last_test_at = models.DateTimeField(null=True, blank=True)
    last_test_success = models.BooleanField(null=True, blank=True)
    last_test_message = models.CharField(max_length=500, blank=True, default="")

    class Meta:
        db_table = "messaging_gateway_settings"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["is_active"], name="msg_gw_is_active_idx"),
        ]

    @property
    def has_sms_token(self) -> bool:
        return bool(self.sms_gateway_token_encrypted)

    @property
    def has_whatsapp_token(self) -> bool:
        return bool(self.whatsapp_gateway_token_encrypted)

    def set_sms_token(self, plain: str) -> None:
        trimmed = (plain or "").strip()
        self.sms_gateway_token_encrypted = encrypt_secret(trimmed) if trimmed else ""

    def get_sms_token(self) -> str:
        if not self.sms_gateway_token_encrypted:
            return ""
        try:
            return decrypt_secret(self.sms_gateway_token_encrypted)
        except Exception:
            return ""

    def set_whatsapp_token(self, plain: str) -> None:
        trimmed = (plain or "").strip()
        self.whatsapp_gateway_token_encrypted = encrypt_secret(trimmed) if trimmed else ""

    def get_whatsapp_token(self) -> str:
        if not self.whatsapp_gateway_token_encrypted:
            return ""
        try:
            return decrypt_secret(self.whatsapp_gateway_token_encrypted)
        except Exception:
            return ""

    def clean(self):
        errors = {}
        if self.is_active and MessagingGatewaySettings.objects.filter(is_active=True).exclude(pk=self.pk).exists():
            errors["is_active"] = "Only one active messaging gateway settings record is allowed."
        if self.timeout_seconds is None or not (1 <= int(self.timeout_seconds) <= 60):
            errors["timeout_seconds"] = "Timeout must be between 1 and 60 seconds."
        if self.sms_gateway_url and not (
            self.sms_gateway_url.startswith("https://") or self.sms_gateway_url.startswith("http://")
        ):
            errors["sms_gateway_url"] = "SMS gateway URL must start with https:// or http://."
        if self.whatsapp_gateway_url and not (
            self.whatsapp_gateway_url.startswith("https://") or self.whatsapp_gateway_url.startswith("http://")
        ):
            errors["whatsapp_gateway_url"] = "WhatsApp gateway URL must start with https:// or http://."
        if self.is_enabled and self.sms_gateway_provider == MessagingGatewayProvider.HTTP_JSON and not self.sms_gateway_url:
            errors["sms_gateway_url"] = "SMS gateway URL is required when HTTP JSON provider is enabled."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        for field in (
            "sms_gateway_url",
            "sms_sender_id",
            "whatsapp_gateway_url",
            "last_test_message",
        ):
            setattr(self, field, (getattr(self, field, "") or "").strip())
        self.full_clean()
        super().save(*args, **kwargs)
