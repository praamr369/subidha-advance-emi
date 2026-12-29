from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers

from subscriptions.models_business_setup import BusinessProfile
from subscriptions.models_document_print_settings import (
    DOCUMENT_PRINT_LOGO_EXTENSIONS,
    DOCUMENT_PRINT_LOGO_MAX_BYTES,
    DocumentPrintSettings,
)
from subscriptions.models_email_smtp_settings import EmailSMTPSettings


class BusinessSetupModelSerializer(serializers.ModelSerializer):
    def _raise_drf_validation_error(self, error: DjangoValidationError):
        if hasattr(error, "message_dict"):
            raise serializers.ValidationError(error.message_dict)
        if hasattr(error, "messages"):
            raise serializers.ValidationError({"non_field_errors": error.messages})
        raise serializers.ValidationError({"non_field_errors": [str(error)]})

    def _validate_instance(self, instance):
        try:
            instance.full_clean()
        except DjangoValidationError as error:
            self._raise_drf_validation_error(error)

    def create(self, validated_data):
        instance = self.Meta.model(**validated_data)
        self._validate_instance(instance)
        instance.save()
        return instance

    def update(self, instance, validated_data):
        for attribute, value in validated_data.items():
            setattr(instance, attribute, value)
        self._validate_instance(instance)
        instance.save()
        return instance


class BusinessProfileSerializer(BusinessSetupModelSerializer):
    sync_tax_profile = serializers.BooleanField(write_only=True, required=False, default=False)

    class Meta:
        model = BusinessProfile
        fields = "__all__"
        read_only_fields = ("id", "created_at", "updated_at", "legacy_migration_started_at", "legacy_migration_completed_at", "legacy_migration_completed_by")

    def to_internal_value(self, data):
        mutable = data.copy() if hasattr(data, "copy") else dict(data)
        errors = {}
        for field_name, min_val, max_val, label in (
            ("latitude", -90.0, 90.0, "Latitude"),
            ("longitude", -180.0, 180.0, "Longitude"),
        ):
            if field_name not in mutable:
                continue
            raw_val = mutable.get(field_name)
            if raw_val is None or (isinstance(raw_val, str) and raw_val.strip() == ""):
                mutable[field_name] = None
                continue
            if isinstance(raw_val, bool):
                errors[field_name] = [f"{label} must be a valid number."]
                continue
            try:
                dec = Decimal(str(raw_val).strip())
            except (InvalidOperation, ValueError, TypeError):
                errors[field_name] = [f"{label} must be a valid number."]
                continue
            if not dec.is_finite() or dec < Decimal(str(min_val)) or dec > Decimal(str(max_val)):
                errors[field_name] = [f"{label} must be between {min_val} and {max_val}."]
                continue
            mutable[field_name] = str(dec.quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP))
        if "serviceable_radius_km" in mutable and isinstance(mutable.get("serviceable_radius_km"), str) and mutable["serviceable_radius_km"].strip() == "":
            mutable["serviceable_radius_km"] = None
        if errors:
            raise serializers.ValidationError(errors)
        return super().to_internal_value(mutable)

    def validate(self, attrs):
        has_lat = "latitude" in attrs
        has_lon = "longitude" in attrs
        lat = attrs["latitude"] if has_lat else (self.instance.latitude if self.instance else None)
        lon = attrs["longitude"] if has_lon else (self.instance.longitude if self.instance else None)
        errors = {}
        if (lat is None) ^ (lon is None):
            errors["latitude"] = ["Both showroom latitude and longitude must be provided together."]
        if "gst_state_code" in attrs:
            sc = (attrs.get("gst_state_code") or "").strip()
            if sc and (len(sc) != 2 or not sc.isdigit()):
                errors["gst_state_code"] = ["GST state code must be exactly 2 digits (e.g. 19)."]
        if "financial_year_start_month" in attrs:
            fm = attrs.get("financial_year_start_month")
            if fm is not None and not (1 <= int(fm) <= 12):
                errors["financial_year_start_month"] = ["Financial year start month must be between 1 and 12."]
        is_gst = attrs["is_gst_registered"] if "is_gst_registered" in attrs else (self.instance.is_gst_registered if self.instance else False)
        is_comp = attrs["gst_composition_scheme"] if "gst_composition_scheme" in attrs else (self.instance.gst_composition_scheme if self.instance else False)
        if is_comp and not is_gst:
            errors["gst_composition_scheme"] = ["Enable GST Registered before turning on Composition Scheme."]
        if errors:
            raise serializers.ValidationError(errors)
        return attrs


class DocumentPrintSettingsSerializer(BusinessSetupModelSerializer):
    business_logo_url = serializers.SerializerMethodField()
    authorized_signature_url = serializers.SerializerMethodField()
    upi_id = serializers.SerializerMethodField()
    clear_logo = serializers.BooleanField(write_only=True, required=False, default=False)
    clear_signature = serializers.BooleanField(write_only=True, required=False, default=False)

    class Meta:
        model = DocumentPrintSettings
        fields = "__all__"
        read_only_fields = ("id", "created_at", "updated_at", "business_logo_url", "authorized_signature_url", "upi_id")
        extra_kwargs = {
            "business_logo": {"required": False, "allow_null": True},
            "authorized_signature": {"required": False, "allow_null": True},
        }

    def _image_url(self, field_value):
        if not field_value:
            return ""
        try:
            url = field_value.url
        except ValueError:
            return ""
        request = self.context.get("request")
        return request.build_absolute_uri(url) if request else url

    def get_business_logo_url(self, instance):
        url = self._image_url(getattr(instance, "business_logo", None))
        if not url:
            from subscriptions.services.business_setup_service import get_active_business_profile

            profile = instance.business_profile or get_active_business_profile()
            if profile and profile.logo_url:
                return profile.logo_url
        return url

    def get_authorized_signature_url(self, instance):
        return self._image_url(getattr(instance, "authorized_signature", None))

    def get_upi_id(self, instance):
        from subscriptions.services.business_setup_service import get_active_business_profile

        profile = instance.business_profile or get_active_business_profile()
        if profile and profile.upi_id:
            return profile.upi_id
        return ""

    def to_representation(self, instance):
        data = super().to_representation(instance)
        from contracts.services.document_print_settings_service import resolve_document_print_identity
        from subscriptions.services.pdf_branding_service import (
            list_pdf_theme_catalog,
            resolve_pdf_theme_palette,
        )

        data.update(resolve_document_print_identity(instance))
        theme_key = str(getattr(instance, "theme_key", "HERITAGE_IVORY") or "HERITAGE_IVORY").upper()
        custom_colors = getattr(instance, "custom_theme_colors", None) or {}
        data["resolved_theme_palette"] = resolve_pdf_theme_palette(theme_key, custom_colors)
        data["theme_catalog"] = list_pdf_theme_catalog()
        return data

    def validate_custom_theme_colors(self, value):
        import json

        if isinstance(value, str):
            raw = value.strip()
            if not raw:
                return {}
            try:
                value = json.loads(raw)
            except Exception as exc:
                raise serializers.ValidationError("custom_theme_colors must be valid JSON object.") from exc
        if value is None:
            return {}
        if not isinstance(value, dict):
            raise serializers.ValidationError("custom_theme_colors must be a JSON object.")
        return value

    def _validate_image(self, value, max_bytes, label):
        if not value:
            return value
        extension = Path(getattr(value, "name", "") or "").suffix.lower()
        if extension not in DOCUMENT_PRINT_LOGO_EXTENSIONS:
            raise serializers.ValidationError(f"{label} must be JPG, JPEG, PNG, WEBP, or GIF.")
        content_type = (getattr(value, "content_type", "") or "").lower()
        if content_type and not content_type.startswith("image/"):
            raise serializers.ValidationError(f"{label} upload must be an image file.")
        size = getattr(value, "size", 0) or 0
        if size > max_bytes:
            raise serializers.ValidationError(f"{label} must be {max_bytes // (1024*1024)} MB or smaller.")
        return value

    def validate_business_logo(self, value):
        return self._validate_image(value, DOCUMENT_PRINT_LOGO_MAX_BYTES, "Logo")

    def validate_authorized_signature(self, value):
        from subscriptions.models_document_print_settings import DOCUMENT_PRINT_SIGNATURE_MAX_BYTES
        return self._validate_image(value, DOCUMENT_PRINT_SIGNATURE_MAX_BYTES, "Signature")

    def update(self, instance, validated_data):
        clear_logo = bool(validated_data.pop("clear_logo", False))
        clear_signature = bool(validated_data.pop("clear_signature", False))
        if clear_logo and instance.business_logo:
            instance.business_logo.delete(save=False)
            instance.business_logo = None
        if clear_signature and instance.authorized_signature:
            instance.authorized_signature.delete(save=False)
            instance.authorized_signature = None
        return super().update(instance, validated_data)


class SetupChecklistSerializer(serializers.Serializer):
    is_ready_for_go_live = serializers.BooleanField()
    percent_complete = serializers.IntegerField()
    items = serializers.ListField(child=serializers.DictField())
    counts = serializers.DictField(required=False)


class DocumentNumberingSequenceSerializer(serializers.Serializer):
    key = serializers.CharField()
    name = serializers.CharField()
    series_code = serializers.CharField()
    document_type = serializers.CharField(required=False, allow_blank=True)
    financial_year = serializers.CharField()
    active_financial_year_code = serializers.CharField(required=False, allow_blank=True)
    financial_year_ref = serializers.IntegerField(required=False, allow_null=True)
    financial_year_name = serializers.CharField(required=False, allow_blank=True)
    financial_year_date_range = serializers.DictField(required=False)
    workflow_group = serializers.CharField(required=False)
    doc_kind = serializers.CharField(required=False)
    description = serializers.CharField(required=False, allow_blank=True)
    required_for_go_live = serializers.BooleanField(required=False)
    configured = serializers.BooleanField()
    prefix = serializers.CharField()
    pattern = serializers.CharField(required=False, allow_blank=True)
    suffix = serializers.CharField(required=False, allow_blank=True)
    reset_policy = serializers.CharField(required=False, allow_blank=True)
    next_number = serializers.IntegerField()
    padding = serializers.IntegerField()
    preview_number = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    next_number_preview = serializers.CharField(allow_null=True)
    last_issued_number = serializers.CharField(allow_null=True)
    issued_count = serializers.IntegerField(required=False)
    max_issued_number = serializers.IntegerField(required=False)
    min_safe_next_number = serializers.IntegerField(required=False)
    duplicate_count = serializers.IntegerField(required=False)
    inactive_duplicate_count = serializers.IntegerField(required=False)
    setup_blockers = serializers.ListField(child=serializers.CharField(), required=False)
    status = serializers.CharField()
    warnings = serializers.ListField(child=serializers.CharField(), required=False)
    blockers = serializers.ListField(child=serializers.CharField(), required=False)
    can_edit_prefix = serializers.BooleanField(required=False)
    can_edit_next_number = serializers.BooleanField(required=False)
    can_seed_default = serializers.BooleanField(required=False)
    default_prefix = serializers.CharField(required=False, allow_blank=True)
    default_pattern = serializers.CharField(required=False, allow_blank=True)
    default_padding = serializers.IntegerField(required=False)


class DocumentNumberingStateSerializer(serializers.Serializer):
    financial_year = serializers.CharField()
    active_financial_year = serializers.DictField(required=False, allow_null=True)
    active_financial_year_code = serializers.CharField(required=False, allow_blank=True)
    active_financial_year_date_range = serializers.DictField(required=False)
    current_period = serializers.DictField(required=False, allow_null=True)
    sequences = DocumentNumberingSequenceSerializer(many=True)
    missing_required_profiles = serializers.ListField(child=serializers.CharField(), required=False)
    inactive_duplicate_profiles = serializers.DictField(required=False)
    duplicate_issued_number_warnings = serializers.DictField(required=False)
    setup_blockers = serializers.ListField(child=serializers.CharField(), required=False)
    checks = serializers.DictField()
    summary = serializers.DictField(required=False)
    duplicate_issues = serializers.DictField()
    operator_rules = serializers.ListField(child=serializers.CharField(), required=False)


class DocumentNumberingUpdateSerializer(serializers.Serializer):
    key = serializers.CharField()
    prefix = serializers.CharField(required=False, allow_blank=True)
    pattern = serializers.CharField(required=False, allow_blank=True, max_length=120)
    suffix = serializers.CharField(required=False, allow_blank=True, max_length=40)
    reset_policy = serializers.ChoiceField(required=False, choices=("NEVER", "YEARLY", "MONTHLY"))
    next_number = serializers.IntegerField(required=False, min_value=1)
    padding = serializers.IntegerField(required=False, min_value=1, max_value=12)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if not any(field in attrs for field in ("prefix", "pattern", "suffix", "reset_policy", "next_number", "padding")):
            raise serializers.ValidationError({"detail": "At least one field must be provided."})
        return attrs


class BusinessResetRequestSerializer(serializers.Serializer):
    confirm = serializers.BooleanField()
    preserve_username = serializers.CharField()
    delete_non_preserved_users = serializers.BooleanField(default=True)
    clear_auth_artifacts = serializers.BooleanField(default=True)
    dry_run = serializers.BooleanField(default=False)

    def validate_preserve_username(self, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            raise serializers.ValidationError("Preserve username is required.")
        return cleaned

    def validate(self, attrs):
        attrs = super().validate(attrs)
        raw_confirm = getattr(self, "initial_data", {}).get("confirm", serializers.empty)
        if not isinstance(raw_confirm, bool):
            raise serializers.ValidationError({"confirm": "confirm must be a JSON boolean true."})
        if not attrs.get("confirm", False):
            raise serializers.ValidationError({"confirm": "confirm must be true to execute business reset."})
        return attrs


class BusinessResetResponseSerializer(serializers.Serializer):
    mode = serializers.CharField()
    confirmation_required = serializers.CharField()
    options = serializers.DictField()
    preserved_users = serializers.ListField(child=serializers.DictField())
    deletable_user_count = serializers.IntegerField()
    targets = serializers.DictField()
    auth_artifacts = serializers.DictField()
    deleted_counts = serializers.DictField(required=False)
    post_reset_checklist = serializers.DictField(required=False)
    next_setup_steps = serializers.ListField(child=serializers.CharField(), required=False)


class ResetScopePreviewRequestSerializer(serializers.Serializer):
    scopes = serializers.ListField(child=serializers.CharField(max_length=80), min_length=1)
    preserve_username = serializers.CharField()
    preserve_user_ids = serializers.ListField(child=serializers.IntegerField(min_value=1), required=False, default=list)


class ModularResetExecuteRequestSerializer(serializers.Serializer):
    scopes = serializers.ListField(child=serializers.CharField(max_length=80), min_length=1)
    preserve_username = serializers.CharField()
    confirmation_phrase = serializers.CharField()
    backup_job_id = serializers.IntegerField(required=False)


class BackupJobCreateSerializer(serializers.Serializer):
    job_type = serializers.ChoiceField(choices=["FULL_DATABASE_LOGICAL", "SELECTED_SCOPES_EXPORT"])
    scopes = serializers.ListField(child=serializers.CharField(max_length=80), min_length=1)


class RestorePreviewRequestSerializer(serializers.Serializer):
    restore_type = serializers.ChoiceField(
        choices=["FULL_BACKUP_RESTORE_PREVIEW", "SELECTED_SCOPE_RESTORE_PREVIEW", "SETUP_SNAPSHOT_RESTORE_PREVIEW", "LOCAL_SANDBOX_RESTORE_PREVIEW"],
        required=False,
        default="FULL_BACKUP_RESTORE_PREVIEW",
    )
    backup_job_id = serializers.IntegerField(min_value=1, required=False)
    scopes = serializers.ListField(child=serializers.CharField(max_length=80), required=False, default=list)
    snapshot_payload = serializers.JSONField(required=False)
    preserve_admin_username = serializers.CharField(required=False, allow_blank=True)


class RestoreExecuteRequestSerializer(serializers.Serializer):
    restore_job_id = serializers.IntegerField(min_value=1)
    confirmation_phrase = serializers.CharField()


class SetupSnapshotImportSerializer(serializers.Serializer):
    payload = serializers.JSONField()
    dry_run = serializers.BooleanField(default=True)
    confirm = serializers.BooleanField(default=False)


class LocalSandboxSeedSerializer(serializers.Serializer):
    confirm = serializers.BooleanField(default=False)


class LocalSandboxResetSerializer(serializers.Serializer):
    scopes = serializers.ListField(child=serializers.CharField(max_length=64), min_length=1)
    preserve_admin_username = serializers.CharField()
    preserve_setup = serializers.BooleanField(default=True)
    confirm_phrase = serializers.CharField()
    dry_run = serializers.BooleanField(default=True)
    sandbox_only = serializers.BooleanField(default=True)


class EmailSMTPSettingsSerializer(BusinessSetupModelSerializer):
    has_app_password = serializers.SerializerMethodField()
    app_password = serializers.CharField(write_only=True, required=False, allow_blank=True)

    class Meta:
        model = EmailSMTPSettings
        fields = [
            "id",
            "smtp_host",
            "smtp_port",
            "use_tls",
            "use_ssl",
            "smtp_username",
            "app_password",
            "has_app_password",
            "from_email",
            "from_name",
            "is_enabled",
            "google_client_id",
            "last_test_at",
            "last_test_success",
            "last_test_message",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ("id", "last_test_at", "last_test_success", "last_test_message", "created_at", "updated_at")

    def get_has_app_password(self, instance):
        return instance.has_app_password

    def update(self, instance, validated_data):
        app_password = validated_data.pop("app_password", None)
        for attribute, value in validated_data.items():
            setattr(instance, attribute, value)
        if app_password:
            instance.set_app_password(app_password)
        self._validate_instance(instance)
        instance.save()
        return instance

    def create(self, validated_data):
        app_password = validated_data.pop("app_password", None)
        instance = self.Meta.model(**validated_data)
        if app_password:
            instance.set_app_password(app_password)
        self._validate_instance(instance)
        instance.save()
        return instance


class EmailSMTPTestRequestSerializer(serializers.Serializer):
    recipient = serializers.EmailField()


class FreeCloudStorageSettingsSerializer(BusinessSetupModelSerializer):
    has_secret_access_key = serializers.SerializerMethodField()
    secret_access_key = serializers.CharField(write_only=True, required=False, allow_blank=True)

    class Meta:
        from business_setup.models.cloud_storage import FreeCloudStorageSettings

        model = FreeCloudStorageSettings
        fields = [
            "id",
            "provider",
            "endpoint_url",
            "bucket_name",
            "access_key_id",
            "secret_access_key",
            "has_secret_access_key",
            "rclone_remote_name",
            "is_enabled",
            "auto_sync_nightly",
            "last_test_at",
            "last_test_success",
            "last_test_message",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ("id", "last_test_at", "last_test_success", "last_test_message", "created_at", "updated_at")

    def get_has_secret_access_key(self, instance):
        return instance.has_secret_access_key

    def update(self, instance, validated_data):
        secret_access_key = validated_data.pop("secret_access_key", None)
        for attribute, value in validated_data.items():
            setattr(instance, attribute, value)
        if secret_access_key:
            instance.set_secret_access_key(secret_access_key)
        self._validate_instance(instance)
        instance.save()
        return instance

    def create(self, validated_data):
        secret_access_key = validated_data.pop("secret_access_key", None)
        instance = self.Meta.model(**validated_data)
        if secret_access_key:
            instance.set_secret_access_key(secret_access_key)
        self._validate_instance(instance)
        instance.save()
        return instance

