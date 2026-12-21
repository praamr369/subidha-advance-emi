from __future__ import annotations

from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from api.v1.permissions import IsAdmin
from business_setup.models.payment_gateway import (
    PaymentGatewayEnvironment,
    PaymentGatewaySettings,
)
from payments.services.phonepe_gateway_service import (
    PhonePeGatewayService,
    get_active_payment_gateway_settings,
)


def _serialize_settings(pg: PaymentGatewaySettings) -> dict:
    return {
        "id": pg.id,
        "merchant_id": pg.merchant_id,
        "has_salt_key": pg.has_salt_key,
        "salt_index": pg.salt_index,
        "environment": pg.environment,
        "is_enabled": pg.is_enabled,
        "autopay_enabled": pg.autopay_enabled,
        "is_active": pg.is_active,
        "last_test_at": pg.last_test_at,
        "last_test_success": pg.last_test_success,
        "last_test_message": pg.last_test_message,
        "updated_at": pg.updated_at,
    }


class AdminPaymentGatewaySettingsView(APIView):
    """
    GET /api/v1/admin/business-setup/payment-gateway/
    POST /api/v1/admin/business-setup/payment-gateway/
    Admin endpoint to view and update PhonePe Payment Gateway & UPI Autopay configuration.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        pg = get_active_payment_gateway_settings()
        return Response({"settings": _serialize_settings(pg)})

    def post(self, request):
        data = request.data or {}
        pg = PaymentGatewaySettings.objects.filter(is_active=True).first()
        if not pg:
            pg = PaymentGatewaySettings(is_active=True)

        if "merchant_id" in data:
            pg.merchant_id = str(data.get("merchant_id") or "").strip()
        if "salt_index" in data:
            try:
                pg.salt_index = int(data.get("salt_index") or 1)
            except (ValueError, TypeError):
                pg.salt_index = 1
        if "environment" in data:
            env = str(data.get("environment") or "").upper()
            if env in PaymentGatewayEnvironment.values:
                pg.environment = env
        if "is_enabled" in data:
            pg.is_enabled = bool(data.get("is_enabled"))
        if "autopay_enabled" in data:
            pg.autopay_enabled = bool(data.get("autopay_enabled"))

        # Only update salt key if explicitly supplied (never wiped on empty)
        raw_key = data.get("salt_key")
        if raw_key and isinstance(raw_key, str) and raw_key.strip():
            pg.set_salt_key(raw_key.strip())

        pg.save()
        return Response({"settings": _serialize_settings(pg), "message": "Payment gateway settings saved successfully."})


class AdminPaymentGatewayTestView(APIView):
    """
    POST /api/v1/admin/business-setup/payment-gateway/test/
    Admin endpoint to test connection with PhonePe servers.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        pg = get_active_payment_gateway_settings()
        result = PhonePeGatewayService.test_connection(pg)
        return Response(result, status=status.HTTP_200_OK if result.get("success") else status.HTTP_400_BAD_REQUEST)


# ---------------------------------------------------------------------------
# SMS / WhatsApp / OTP Messaging Gateway Settings (Encrypted at Rest)
# ---------------------------------------------------------------------------


def _serialize_messaging_settings(mg) -> dict:
    return {
        "id": mg.id,
        "otp_delivery_backend": mg.otp_delivery_backend,
        "otp_allow_email_fallback": mg.otp_allow_email_fallback,
        "sms_gateway_provider": mg.sms_gateway_provider,
        "sms_gateway_url": mg.sms_gateway_url,
        "has_sms_token": mg.has_sms_token,
        "sms_sender_id": mg.sms_sender_id,
        "whatsapp_gateway_url": mg.whatsapp_gateway_url,
        "has_whatsapp_token": mg.has_whatsapp_token,
        "timeout_seconds": mg.timeout_seconds,
        "is_enabled": mg.is_enabled,
        "is_active": mg.is_active,
        "last_test_at": mg.last_test_at,
        "last_test_success": mg.last_test_success,
        "last_test_message": mg.last_test_message,
        "updated_at": mg.updated_at,
    }


def _get_or_init_messaging_settings():
    from business_setup.models.messaging_gateway import MessagingGatewaySettings

    mg = MessagingGatewaySettings.objects.filter(is_active=True).first()
    if mg is None:
        mg = MessagingGatewaySettings.objects.create(is_active=True)
    return mg


class AdminMessagingGatewaySettingsView(APIView):
    """GET/POST /api/v1/admin/business-setup/messaging-gateway/"""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        mg = _get_or_init_messaging_settings()
        return Response({"settings": _serialize_messaging_settings(mg)})

    def post(self, request):
        from django.core.exceptions import ValidationError as DjangoValidationError
        from business_setup.models.messaging_gateway import (
            MessagingGatewayProvider,
            OtpDeliveryMode,
        )

        data = request.data or {}
        mg = _get_or_init_messaging_settings()

        if "otp_delivery_backend" in data:
            mode = str(data.get("otp_delivery_backend") or "").strip().lower()
            if mode not in OtpDeliveryMode.values:
                return Response(
                    {"otp_delivery_backend": [f"Invalid mode '{mode}'."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            mg.otp_delivery_backend = mode
        if "otp_allow_email_fallback" in data:
            mg.otp_allow_email_fallback = bool(data.get("otp_allow_email_fallback"))
        if "sms_gateway_provider" in data:
            prov = str(data.get("sms_gateway_provider") or "").strip().lower()
            if prov not in MessagingGatewayProvider.values:
                return Response(
                    {"sms_gateway_provider": [f"Invalid provider '{prov}'."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            mg.sms_gateway_provider = prov
        if "sms_gateway_url" in data:
            mg.sms_gateway_url = str(data.get("sms_gateway_url") or "").strip()
        if "sms_sender_id" in data:
            mg.sms_sender_id = str(data.get("sms_sender_id") or "").strip()[:20]
        if "whatsapp_gateway_url" in data:
            mg.whatsapp_gateway_url = str(data.get("whatsapp_gateway_url") or "").strip()
        if "timeout_seconds" in data:
            try:
                mg.timeout_seconds = int(data.get("timeout_seconds") or 10)
            except (TypeError, ValueError):
                return Response(
                    {"timeout_seconds": ["Timeout must be a valid integer between 1 and 60."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        if "is_enabled" in data:
            mg.is_enabled = bool(data.get("is_enabled"))

        # Write-only encrypted secrets: update only when non-empty string supplied
        raw_sms_tok = data.get("sms_gateway_token")
        if raw_sms_tok and isinstance(raw_sms_tok, str) and raw_sms_tok.strip():
            mg.set_sms_token(raw_sms_tok.strip())
        elif data.get("clear_sms_token") is True:
            mg.sms_gateway_token_encrypted = ""

        raw_wa_tok = data.get("whatsapp_gateway_token")
        if raw_wa_tok and isinstance(raw_wa_tok, str) and raw_wa_tok.strip():
            mg.set_whatsapp_token(raw_wa_tok.strip())
        elif data.get("clear_whatsapp_token") is True:
            mg.whatsapp_gateway_token_encrypted = ""

        try:
            mg.save()
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"non_field_errors": exc.messages}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)

        return Response(
            {
                "settings": _serialize_messaging_settings(mg),
                "message": "Messaging & OTP gateway settings saved successfully.",
            }
        )


class AdminMessagingGatewayTestView(APIView):
    """POST /api/v1/admin/business-setup/messaging-gateway/test/ (safe config check, no spam)."""

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request):
        from django.utils import timezone
        from business_setup.models.messaging_gateway import MessagingGatewayProvider

        mg = _get_or_init_messaging_settings()
        issues = []
        if mg.sms_gateway_provider == MessagingGatewayProvider.HTTP_JSON:
            if not mg.sms_gateway_url.startswith("https://"):
                issues.append("SMS Gateway URL should use HTTPS.")
            if not mg.has_sms_token:
                issues.append("SMS Gateway API token is missing.")
        if mg.whatsapp_gateway_url and not mg.whatsapp_gateway_url.startswith("https://"):
            issues.append("WhatsApp Gateway URL should use HTTPS.")
        if mg.whatsapp_gateway_url and not mg.has_whatsapp_token:
            issues.append("WhatsApp Gateway API token is missing.")

        ok = len(issues) == 0
        message = (
            "Messaging gateway configuration looks ready (no test SMS sent)."
            if ok
            else " ".join(issues)
        )
        mg.last_test_at = timezone.now()
        mg.last_test_success = ok
        mg.last_test_message = message[:500]
        mg.save(update_fields=["last_test_at", "last_test_success", "last_test_message", "updated_at"])

        return Response(
            {"success": ok, "message": message, "settings": _serialize_messaging_settings(mg)},
            status=status.HTTP_200_OK if ok else status.HTTP_400_BAD_REQUEST,
        )
