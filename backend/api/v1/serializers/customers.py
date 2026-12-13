"""
Serializers for Phase 1 Customer Creation, KYC, Referral endpoints.

These are separate from admin_resources.CustomerAdminSerializer to allow
email-optional quick-create without breaking existing admin create flow.
"""

from __future__ import annotations

from django.contrib.auth import get_user_model
from rest_framework import serializers

from core.upload_security import IMAGE_PDF_KINDS, UploadValidationError, validate_upload
from subscriptions.models import (
    Customer,
    CustomerKycDocument,
    CustomerKycDocumentStatus,
    CustomerKycDocumentType,
    CustomerReferral,
    CustomerSource,
    KycDocumentCategory,
    KycStatus,
)

User = get_user_model()


# ---------------------------------------------------------------------------
# Shared mini-serializer for customer search / selector results
# ---------------------------------------------------------------------------

class CustomerSearchSerializer(serializers.ModelSerializer):
    email = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    customer_source = serializers.CharField(read_only=True)
    customer_code = serializers.CharField(read_only=True)
    gstin = serializers.SerializerMethodField()
    profile_photo_url = serializers.SerializerMethodField()
    signature_url = serializers.SerializerMethodField()
    kyc_photo_verified = serializers.BooleanField(read_only=True)
    kyc_signature_verified = serializers.BooleanField(read_only=True)
    kyc_documents_verified = serializers.BooleanField(read_only=True)
    is_kyc_approved_profile = serializers.BooleanField(read_only=True)

    class Meta:
        model = Customer
        fields = (
            "id",
            "name",
            "phone",
            "email",
            "address",
            "city",
            "district",
            "state",
            "pincode",
            "kyc_status",
            "status",
            "customer_source",
            "customer_code",
            "gstin",
            "profile_photo_url",
            "signature_url",
            "kyc_photo_verified",
            "kyc_signature_verified",
            "kyc_documents_verified",
            "is_kyc_approved_profile",
            "created_at",
        )
        read_only_fields = fields

    def get_email(self, obj):
        return (getattr(obj.user, "email", "") or "").strip()

    def get_status(self, obj):
        return "ACTIVE" if getattr(obj.user, "is_active", False) else "INACTIVE"

    def get_profile_photo_url(self, obj):
        from crm.services.party_service import build_media_url
        return build_media_url(getattr(obj, "profile_photo", None), self.context.get("request"))

    def get_signature_url(self, obj):
        from crm.services.party_service import build_media_url
        return build_media_url(getattr(obj, "signature", None), self.context.get("request"))

    def get_gstin(self, obj):
        latest_direct_sale_gstin = (
            obj.direct_sales.exclude(customer_gstin__isnull=True)
            .exclude(customer_gstin__exact="")
            .order_by("-id")
            .values_list("customer_gstin", flat=True)
            .first()
        )
        if latest_direct_sale_gstin:
            return latest_direct_sale_gstin
        latest_invoice_gstin = (
            obj.billing_invoices.exclude(customer_gstin__isnull=True)
            .exclude(customer_gstin__exact="")
            .order_by("-id")
            .values_list("customer_gstin", flat=True)
            .first()
        )
        return latest_invoice_gstin or ""


# ---------------------------------------------------------------------------
# Quick-Create  (email optional – shop direct-sale flow)
# ---------------------------------------------------------------------------

class CustomerQuickCreateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=100)
    phone = serializers.CharField(max_length=15)
    email = serializers.EmailField(required=False, allow_blank=True, default="")
    address = serializers.CharField(required=False, allow_blank=True, default="")
    city = serializers.CharField(max_length=100, required=False, allow_blank=True, default="")
    district = serializers.CharField(max_length=100, required=False, allow_blank=True, default="")
    state = serializers.CharField(max_length=100, required=False, allow_blank=True, default="")
    pincode = serializers.CharField(max_length=10, required=False, allow_blank=True, default="")
    whatsapp_opted_in = serializers.BooleanField(required=False, default=False)
    preferred_reminder_channel = serializers.CharField(max_length=16, required=False, allow_blank=True, default="")
    customer_code = serializers.CharField(max_length=40, required=False, allow_blank=True, default="")
    kyc_status = serializers.CharField(max_length=20, required=False, allow_blank=True, default="PENDING")
    source = serializers.ChoiceField(
        choices=CustomerSource.choices,
        default=CustomerSource.ADMIN,
        required=False,
    )

    def validate_phone(self, value):
        from customers.services.customer_service import normalize_phone
        try:
            return normalize_phone(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def validate_name(self, value):
        v = (value or "").strip()
        if not v:
            raise serializers.ValidationError("Customer name is required.")
        return v


# ---------------------------------------------------------------------------
# KYC Document Upload (customer self-service)
# ---------------------------------------------------------------------------

class CustomerKycDocumentUploadSerializer(serializers.Serializer):
    document_type = serializers.ChoiceField(choices=CustomerKycDocumentType.choices)
    category = serializers.ChoiceField(
        choices=KycDocumentCategory.choices,
        required=False,
        allow_blank=True,
        default=KycDocumentCategory.UNSPECIFIED,
    )
    file = serializers.FileField()
    notes = serializers.CharField(required=False, allow_blank=True, default="")

    def validate_file(self, value):
        # Validate by real magic-byte signature, not the client Content-Type,
        # and rewrite the stored name to a safe extension. See
        # core.upload_security for why this blocks upload -> stored-XSS.
        try:
            validate_upload(
                value,
                allowed_kinds=IMAGE_PDF_KINDS,
                max_bytes=5 * 1024 * 1024,
                label="document",
            )
        except UploadValidationError as exc:
            raise serializers.ValidationError(str(exc))
        return value


class CustomerKycDocumentReadSerializer(serializers.ModelSerializer):
    reviewed_by_username = serializers.SerializerMethodField()
    uploaded_by_username = serializers.SerializerMethodField()
    original_filename = serializers.CharField(read_only=True)
    file_size = serializers.IntegerField(read_only=True)
    download_url = serializers.SerializerMethodField()
    is_image = serializers.SerializerMethodField()

    class Meta:
        model = CustomerKycDocument
        fields = (
            "id",
            "document_type",
            "category",
            "status",
            "original_filename",
            "content_type",
            "file_size",
            "notes",
            "expiry_date",
            "upload_source",
            "uploaded_by_username",
            "reviewed_by_username",
            "reviewed_at",
            "rejection_reason",
            "download_url",
            "is_image",
            "created_at",
        )
        read_only_fields = fields

    def get_reviewed_by_username(self, obj):
        return getattr(obj.reviewed_by, "username", None) if obj.reviewed_by_id else None

    def get_uploaded_by_username(self, obj):
        return getattr(obj.uploaded_by, "username", None) if obj.uploaded_by_id else None

    def get_download_url(self, obj):
        if not getattr(obj, "file", None):
            return None
        return f"/api/v1/admin/customers/{obj.customer_id}/kyc-documents/{obj.id}/download/?inline=1"

    def get_is_image(self, obj):
        ct = (getattr(obj, "content_type", "") or "").lower()
        name = (getattr(obj, "original_filename", "") or getattr(getattr(obj, "file", None), "name", "") or "").lower()
        return ct.startswith("image/") or name.endswith((".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"))


# ---------------------------------------------------------------------------
# Referral
# ---------------------------------------------------------------------------

class CustomerReferralReadSerializer(serializers.ModelSerializer):
    referred_name = serializers.SerializerMethodField()
    referred_phone = serializers.SerializerMethodField()
    referrer_name = serializers.SerializerMethodField()

    class Meta:
        model = CustomerReferral
        fields = (
            "id",
            "referrer",
            "referrer_name",
            "referred",
            "referred_name",
            "referred_phone",
            "notes",
            "commission_enabled",
            "commission_amount",
            "commission_approved",
            "commission_approved_at",
            "created_at",
        )
        read_only_fields = fields

    def get_referred_name(self, obj):
        return getattr(obj.referred, "name", "") if obj.referred_id else ""

    def get_referred_phone(self, obj):
        return getattr(obj.referred, "phone", "") if obj.referred_id else ""

    def get_referrer_name(self, obj):
        return getattr(obj.referrer, "name", "") if obj.referrer_id else ""


class CustomerReferralCreateSerializer(serializers.Serializer):
    referred_customer_id = serializers.IntegerField()
    notes = serializers.CharField(required=False, allow_blank=True, default="")

    def validate_referred_customer_id(self, value):
        if not Customer.objects.filter(pk=value).exists():
            raise serializers.ValidationError("Referred customer not found.")
        return value


# ---------------------------------------------------------------------------
# Admin KYC Decision (extended to support APPROVED + backward-compat VERIFIED)
# ---------------------------------------------------------------------------

ADMIN_KYC_DECISION_CHOICES = [
    (KycStatus.APPROVED, "Approved"),
    (KycStatus.VERIFIED, "Verified (legacy alias)"),
    (KycStatus.REJECTED, "Rejected"),
    (KycStatus.PENDING, "Reset to Pending"),
    (KycStatus.SUBMITTED, "Mark as Submitted"),
]


class CustomerKycDecisionV2Serializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=ADMIN_KYC_DECISION_CHOICES)
    reason = serializers.CharField(required=False, allow_blank=True, default="")
    document_id = serializers.IntegerField(required=False, allow_null=True)

    def validate(self, attrs):
        if attrs["status"] == KycStatus.REJECTED and not (attrs.get("reason") or "").strip():
            raise serializers.ValidationError({"reason": "Rejection reason is required when rejecting KYC."})
        return attrs
