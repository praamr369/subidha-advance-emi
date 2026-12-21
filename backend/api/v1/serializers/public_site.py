from urllib.parse import urlparse

from rest_framework import serializers

from api.v1.serializers.business_setup import BusinessSetupModelSerializer
from subscriptions.models_business_setup import PublicBusinessProfile, PublicAnnouncementBanner


def _validate_https_url(value: str, field_name: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        return ""

    parsed = urlparse(cleaned)
    if parsed.scheme not in {"https"}:
        raise serializers.ValidationError("URL must start with https://")
    if not parsed.netloc:
        raise serializers.ValidationError("Invalid URL.")
    return cleaned


class PublicBusinessProfileSerializer(BusinessSetupModelSerializer):
    """Admin-only serializer for public-facing site copy (no internal business-setup secrets)."""

    class Meta:
        model = PublicBusinessProfile
        fields = (
            "id",
            "display_name",
            "tagline",
            "hero_title",
            "hero_subtitle",
            "support_phone",
            "support_email",
            "whatsapp_phone",
            "whatsapp_link",
            "facebook_url",
            "instagram_url",
            "youtube_url",
            "address_text",
            "map_url",
            "business_hours",
            "showroom_open_time",
            "showroom_close_time",
            "weekly_off_days",
            "delivery_slots",
            "public_logo_url",
            "google_analytics_id",
            "meta_pixel_id",
            "google_search_console_id",
            "seo_local_area",
            "meta_title",
            "meta_description",
            "meta_keywords",
            "is_active",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("id", "created_at", "updated_at")

    def validate_support_phone(self, value: str) -> str:
        return (value or "").strip()

    def validate_support_email(self, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            return ""
        return cleaned

    def validate_whatsapp_phone(self, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            return ""

        digits = "".join(ch for ch in cleaned if ch.isdigit())
        # For Indian operations we expect a 10-digit number; allow +91 prefix but normalize to digits.
        if len(digits) == 12 and digits.startswith("91"):
            digits = digits[2:]
        if len(digits) != 10:
            raise serializers.ValidationError("WhatsApp phone must be a 10-digit number.")
        return digits

    def validate_whatsapp_link(self, value: str) -> str:
        return _validate_https_url(value, "whatsapp_link")

    def validate_facebook_url(self, value: str) -> str:
        return _validate_https_url(value, "facebook_url")

    def validate_instagram_url(self, value: str) -> str:
        return _validate_https_url(value, "instagram_url")

    def validate_youtube_url(self, value: str) -> str:
        return _validate_https_url(value, "youtube_url")

    def validate_map_url(self, value: str) -> str:
        return _validate_https_url(value, "map_url")

    def validate_public_logo_url(self, value: str) -> str:
        return _validate_https_url(value, "public_logo_url")

    def validate_weekly_off_days(self, value):
        allowed = {"MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"}
        if value is None:
            return []
        if not isinstance(value, list):
            raise serializers.ValidationError("weekly_off_days must be a list of weekday names.")
        cleaned = []
        for item in value:
            day = str(item or "").strip().upper()
            if day and day not in allowed:
                raise serializers.ValidationError(f"Invalid weekday: {item}")
            if day and day not in cleaned:
                cleaned.append(day)
        return cleaned

    def validate_delivery_slots(self, value):
        if value is None:
            return []
        if not isinstance(value, list):
            raise serializers.ValidationError("delivery_slots must be a list of slot labels.")
        return [str(item).strip()[:80] for item in value if str(item or "").strip()][:12]


class PublicBusinessProfilePublicSerializer(serializers.ModelSerializer):
    primary_phone = serializers.SerializerMethodField()
    alternate_phone = serializers.SerializerMethodField()
    contact_phones = serializers.SerializerMethodField()
    upi_id = serializers.SerializerMethodField()
    merchant_name = serializers.SerializerMethodField()
    is_gateway_enabled = serializers.SerializerMethodField()
    is_autopay_enabled = serializers.SerializerMethodField()

    class Meta:
        model = PublicBusinessProfile
        fields = [
            "display_name",
            "tagline",
            "hero_title",
            "hero_subtitle",
            "support_phone",
            "primary_phone",
            "alternate_phone",
            "contact_phones",
            "support_email",
            "whatsapp_phone",
            "whatsapp_link",
            "facebook_url",
            "instagram_url",
            "youtube_url",
            "address_text",
            "map_url",
            "business_hours",
            "showroom_open_time",
            "showroom_close_time",
            "weekly_off_days",
            "delivery_slots",
            "public_logo_url",
            "google_analytics_id",
            "meta_pixel_id",
            "google_search_console_id",
            "seo_local_area",
            "meta_title",
            "meta_description",
            "meta_keywords",
            "updated_at",
            "upi_id",
            "merchant_name",
            "is_gateway_enabled",
            "is_autopay_enabled",
        ]
        read_only_fields = fields

    @staticmethod
    def _phone_dedupe_key(raw: str) -> str:
        digits = "".join(ch for ch in (raw or "") if ch.isdigit())
        if len(digits) > 10 and digits.startswith("91"):
            digits = digits[2:]
        return digits.lstrip("0") or digits or (raw or "").strip().lower()

    def get_primary_phone(self, instance):
        from business_setup.models.core import BusinessProfile
        bp = BusinessProfile.get_current()
        return ((bp.primary_phone if bp else "") or instance.support_phone or "").strip()

    def get_alternate_phone(self, instance):
        from business_setup.models.core import BusinessProfile
        bp = BusinessProfile.get_current()
        return ((bp.alternate_phone if bp else "") or "").strip()

    def get_contact_phones(self, instance):
        from business_setup.models.core import BusinessProfile
        bp = BusinessProfile.get_current()
        candidates = [
            (bp.primary_phone if bp else "") or "",
            instance.support_phone or "",
            (bp.alternate_phone if bp else "") or "",
        ]
        wa_raw = (instance.whatsapp_phone or "").strip()
        if wa_raw:
            wa_digits = "".join(ch for ch in wa_raw if ch.isdigit())
            candidates.append(f"+91{wa_digits}" if len(wa_digits) == 10 else wa_raw)
        result = []
        seen = set()
        for raw in candidates:
            cleaned = raw.strip()
            if not cleaned:
                continue
            key = self._phone_dedupe_key(cleaned)
            if key in seen:
                continue
            seen.add(key)
            result.append(cleaned)
        return result

    def get_upi_id(self, instance):
        from business_setup.models.core import BusinessProfile
        bp = BusinessProfile.get_current()
        return (bp.upi_id if bp and bp.upi_id else "") or "subidha@upi"

    def get_merchant_name(self, instance):
        from business_setup.models.core import BusinessProfile
        bp = BusinessProfile.get_current()
        return (bp.trade_name or bp.legal_name) if bp else (instance.display_name or "Subidha Core")

    def get_is_gateway_enabled(self, instance):
        from business_setup.models.payment_gateway import PaymentGatewaySettings
        pg = PaymentGatewaySettings.objects.filter(is_active=True).first()
        return bool(pg and pg.is_enabled)

    def get_is_autopay_enabled(self, instance):
        from business_setup.models.payment_gateway import PaymentGatewaySettings
        pg = PaymentGatewaySettings.objects.filter(is_active=True).first()
        return bool(pg and pg.is_enabled and pg.autopay_enabled)


class PublicAnnouncementBannerSerializer(serializers.ModelSerializer):
    """Admin-only serializer for managing announcement banners, offers, and news."""

    class Meta:
        model = PublicAnnouncementBanner
        fields = [
            "id",
            "title",
            "message",
            "banner_type",
            "badge_text",
            "action_label",
            "action_url",
            "priority",
            "is_active",
            "image_url",
            "image_aspect_ratio",
            "display_placement",
            "start_date",
            "end_date",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ("id", "created_at", "updated_at")

    def validate_title(self, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise serializers.ValidationError("Title cannot be blank.")
        return cleaned

    def validate(self, attrs):
        start = attrs.get("start_date") or (self.instance.start_date if self.instance else None)
        end = attrs.get("end_date") or (self.instance.end_date if self.instance else None)
        if start and end and start > end:
            raise serializers.ValidationError({"end_date": "End date cannot be earlier than start date."})
        return attrs


class PublicAnnouncementBannerPublicSerializer(serializers.ModelSerializer):
    """Safe, read-only serializer for public visitors on the home page."""

    class Meta:
        model = PublicAnnouncementBanner
        fields = [
            "id",
            "title",
            "message",
            "banner_type",
            "badge_text",
            "action_label",
            "action_url",
            "priority",
            "image_url",
            "image_aspect_ratio",
            "display_placement",
            "start_date",
            "end_date",
        ]
        read_only_fields = fields
