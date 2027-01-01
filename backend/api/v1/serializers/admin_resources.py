import re
from decimal import Decimal, ROUND_HALF_UP

from dateutil.relativedelta import relativedelta
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework import serializers

from accounts.models import User, UserRole
from accounting.models import FinanceAccount
from api.v1.serializers.delivery import AdminSubscriptionDeliveryReadSerializer
from api.v1.serializers.media import serialize_media_url
from contracts.services.contract_pdf_service import resolve_contract_identity_attachments
from crm.models import PartyLink, PartyLinkRole
from crm.services.party_service import (
    build_media_url,
    ensure_partner_profile,
    save_party_media,
    serialize_party_media,
    sync_party_for_customer,
    sync_party_for_partner,
)
from inventory.models import StockLocation
from products_core.models import ProductVariant
from products_pim.serializers import (
    resolve_operational_product_attributes,
    resolve_operational_product_display_name,
    resolve_operational_product_image_url,
)
from subscriptions.models import (
    AuditLog,
    Batch,
    Commission,
    CommissionStatus,
    ContractRefundStatus,
    ContractReturnConditionStatus,
    Customer,
    DocumentVerificationStatus,
    DrawEligibilitySnapshot,
    Emi,
    EmiStatus,
    LeaseSubscriptionProfile,
    LuckyDraw,
    LuckyId,
    LuckyIdStatus,
    MONEY_ZERO,
    Payment,
    PaymentMethod,
    PlanType,
    Product,
    ProductCategoryMaster,
    ProductRelationship,
    ProductRelationshipType,
    ProductSubcategoryMaster,
    ProductUnitOfMeasureMaster,
    RentSubscriptionProfile,
    Subscription,
    SubscriptionDocument,
    SubscriptionDocumentType,
    SubscriptionStatus,
    PRE_ACTIVATION_SUBSCRIPTION_STATUSES,
    KycStatus,
)
from customers.services.customer_account_service import sync_customer_login_identity
from deliveries.services.delivery_service import (
    build_subscription_delivery_history,
    build_subscription_delivery_summary,
    get_current_subscription_delivery,
)
from contracts.services.contract_number_service import (
    get_or_assign_subscription_number,
)
from subscriptions.services.subscription_financial_service import (
    build_subscription_financial_snapshot,
)
from lucky_plan.services.lucky_id_release_service import PRE_LOCK_BATCH_STATUSES
from core.services.operational_visibility import ACTIVE_BATCH_SUBSCRIPTION_STATUSES


def q2(value: Decimal) -> Decimal:
    return (value or MONEY_ZERO).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def build_emi_amounts(total_amount: Decimal, tenure_months: int) -> list[Decimal]:
    """
    Split total_amount into tenure_months installments.
    First n-1 installments use standard rounded amount.
    Last installment absorbs remainder so total matches exactly.
    """
    total_amount = q2(total_amount)

    if tenure_months <= 0:
        raise serializers.ValidationError(
            {"tenure_months": "Tenure must be greater than zero."}
        )

    standard_amount = q2(total_amount / Decimal(tenure_months))
    amounts: list[Decimal] = []

    running_total = MONEY_ZERO
    for month_no in range(1, tenure_months + 1):
        if month_no < tenure_months:
            amount = standard_amount
        else:
            amount = q2(total_amount - running_total)

        amounts.append(amount)
        running_total = q2(running_total + amount)

    return amounts


class BatchAdminSerializer(serializers.ModelSerializer):
    available_slots = serializers.SerializerMethodField()
    subscription_count = serializers.IntegerField(read_only=True)
    lucky_id_count = serializers.IntegerField(read_only=True)
    winner_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Batch
        fields = "__all__"
        read_only_fields = [
            "id",
            "created_at",
            "updated_at",
            "available_slots",
            "subscription_count",
            "lucky_id_count",
            "winner_count",
        ]

    def get_available_slots(self, obj):
        cached = getattr(obj, "_available_slots", None)
        return cached if cached is not None else obj.lucky_ids.filter(status=LuckyIdStatus.AVAILABLE).count()

    def validate(self, attrs):
        instance = getattr(self, "instance", None)

        if instance:
            data = {}
            for field in [
                "batch_code",
                "total_slots",
                "duration_months",
                "draw_day",
                "start_date",
                "status",
            ]:
                data[field] = attrs.get(field, getattr(instance, field))
        else:
            data = attrs.copy()

        candidate = Batch(**data)

        if instance:
            candidate.pk = instance.pk
            candidate.id = instance.id
            candidate._state.adding = False
            candidate._state.db = instance._state.db

        try:
            candidate.full_clean()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(
                exc.message_dict or {"detail": exc.messages}
            )

        return attrs


# backend/api/v1/serializers/admin_resources.py

# ... imports remain unchanged ...


def _log_customer_account_audit(*, action_type: str, customer: Customer, performed_by=None, metadata=None):
    AuditLog.objects.create(
        action_type=action_type,
        model_name="Customer",
        object_id=customer.id,
        performed_by=performed_by,
        metadata=metadata or {},
    )

class CustomerAdminSerializer(serializers.ModelSerializer):
    username = serializers.CharField(write_only=True, required=False)
    password = serializers.CharField(write_only=True, required=False, min_length=8)
    email = serializers.EmailField(required=False, allow_blank=True)

    user_username = serializers.CharField(source="user.username", read_only=True)
    kyc_reviewed_by_username = serializers.CharField(
        source="kyc_reviewed_by.username",
        read_only=True,
    )
    kyc_reviewed_at = serializers.DateTimeField(read_only=True)
    kyc_rejection_reason = serializers.CharField(read_only=True)
    kyc_photo_verified = serializers.BooleanField(read_only=True)
    kyc_signature_verified = serializers.BooleanField(read_only=True)
    kyc_documents_verified = serializers.BooleanField(read_only=True)
    kyc_verification_notes = serializers.CharField(read_only=True)
    is_kyc_approved_profile = serializers.BooleanField(read_only=True)

    # Status computed from user.is_active
    status = serializers.SerializerMethodField()

    # Subscription aggregates (from annotations)
    active_subscription_count = serializers.IntegerField(read_only=True)
    total_subscription_value = serializers.DecimalField(
        max_digits=12, decimal_places=2, read_only=True
    )
    historical_subscription_count = serializers.IntegerField(read_only=True)
    cancelled_subscription_count = serializers.IntegerField(read_only=True)
    active_contract_value = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    historical_contract_value = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    active_subscription_due = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    active_direct_sale_outstanding = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    active_invoice_outstanding = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    active_emi_count = serializers.IntegerField(read_only=True)
    active_rent_count = serializers.IntegerField(read_only=True)
    active_lease_count = serializers.IntegerField(read_only=True)
    active_direct_sale_count = serializers.IntegerField(read_only=True)
    rent_lease_due = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    rent_lease_overdue = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    emi_overdue = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    deposit_held = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    last_emi_payment_date = serializers.DateField(read_only=True)
    last_rent_lease_collection_date = serializers.DateField(read_only=True)
    emi_value = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    emi_paid = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    next_emi_due_date = serializers.DateField(read_only=True)
    rent_lease_value = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    rent_lease_received = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    next_rent_lease_due_date = serializers.DateField(read_only=True)
    direct_sale_value = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    direct_sale_received = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    last_direct_sale_date = serializers.DateField(read_only=True)
    last_direct_sale_receipt_date = serializers.DateField(read_only=True)
    active_delivery_count = serializers.IntegerField(read_only=True)
    open_service_ticket_count = serializers.IntegerField(read_only=True)
    address = serializers.CharField(required=False, allow_blank=True)
    city = serializers.CharField(required=False, allow_blank=True)
    district = serializers.CharField(required=False, allow_blank=True)
    state = serializers.CharField(required=False, allow_blank=True)
    pincode = serializers.CharField(required=False, allow_blank=True)
    user_is_active = serializers.BooleanField(source="user.is_active", read_only=True)

    # Phase 1 – additive read-only fields
    customer_source = serializers.CharField(read_only=True)
    customer_code = serializers.CharField(read_only=True)
    profile_photo = serializers.FileField(write_only=True, required=False, allow_null=True)
    signature = serializers.FileField(write_only=True, required=False, allow_null=True)
    signature_data = serializers.CharField(write_only=True, required=False, allow_blank=True)
    profile_photo_url = serializers.SerializerMethodField()
    signature_url = serializers.SerializerMethodField()
    signature_updated_at = serializers.DateTimeField(read_only=True)
    party_id = serializers.SerializerMethodField()
    party_no = serializers.SerializerMethodField()
    gstin = serializers.SerializerMethodField()

    class Meta:
        model = Customer
        fields = (
            "id",
            "user",
            "user_username",
            "user_is_active",
            "name",
            "phone",
            "address",
            "city",
            "district",
            "state",
            "pincode",
            "kyc_status",
            "kyc_reviewed_by_username",
            "kyc_reviewed_at",
            "kyc_rejection_reason",
            "kyc_photo_verified",
            "kyc_signature_verified",
            "kyc_documents_verified",
            "kyc_verification_notes",
            "is_kyc_approved_profile",
            "created_at",
            "username",
            "password",
            "email",
            "status",
            "profile_photo",
            "signature",
            "signature_data",
            "active_subscription_count",
            "historical_subscription_count",
            "cancelled_subscription_count",
            "total_subscription_value",
            "active_contract_value",
            "historical_contract_value",
            "active_subscription_due",
            "active_direct_sale_outstanding",
            "active_invoice_outstanding",
            "active_emi_count",
            "active_rent_count",
            "active_lease_count",
            "active_direct_sale_count",
            "rent_lease_due",
            "rent_lease_overdue",
            "emi_overdue",
            "deposit_held",
            "last_emi_payment_date",
            "last_rent_lease_collection_date",
            "emi_value",
            "emi_paid",
            "next_emi_due_date",
            "rent_lease_value",
            "rent_lease_received",
            "next_rent_lease_due_date",
            "direct_sale_value",
            "direct_sale_received",
            "last_direct_sale_date",
            "last_direct_sale_receipt_date",
            "active_delivery_count",
            "open_service_ticket_count",
            "customer_source",
            "customer_code",
            "profile_photo_url",
            "signature_url",
            "signature_updated_at",
            "party_id",
            "party_no",
            "gstin",
        )
        read_only_fields = (
            "id",
            "user_is_active",
            "created_at",
            "kyc_reviewed_by_username",
            "kyc_reviewed_at",
            "kyc_rejection_reason",
            "kyc_photo_verified",
            "kyc_signature_verified",
            "kyc_documents_verified",
            "kyc_verification_notes",
            "is_kyc_approved_profile",
            "active_subscription_count",
            "historical_subscription_count",
            "cancelled_subscription_count",
            "total_subscription_value",
            "active_contract_value",
            "historical_contract_value",
            "active_subscription_due",
            "active_direct_sale_outstanding",
            "active_invoice_outstanding",
            "customer_source",
            "customer_code",
            "profile_photo_url",
            "signature_url",
            "signature_updated_at",
            "party_id",
            "party_no",
            "gstin",
        )
        extra_kwargs = {"user": {"required": False}}

    def get_profile_photo_url(self, obj):
        url = build_media_url(getattr(obj, "profile_photo", None), self.context.get("request"))
        if url:
            return url
        party = self._get_party(obj)
        if party is not None:
            return serialize_party_media(party, self.context.get("request")).get("profile_photo_url")
        return None

    def get_signature_url(self, obj):
        url = build_media_url(getattr(obj, "signature", None), self.context.get("request"))
        if url:
            return url
        party = self._get_party(obj)
        if party is not None:
            return serialize_party_media(party, self.context.get("request")).get("signature_url")
        return None

    def _get_party(self, obj):
        cached = getattr(obj, "_cached_crm_party", None)
        if cached is not None:
            return cached
        link = (
            PartyLink.objects.select_related("party")
            .filter(
                role_type=PartyLinkRole.CUSTOMER,
                source_app_label=Customer._meta.app_label,
                source_model="Customer",
                source_pk=obj.id,
            )
            .first()
        )
        party = getattr(link, "party", None)
        setattr(obj, "_cached_crm_party", party)
        return party

    def get_party_id(self, obj):
        return getattr(self._get_party(obj), "id", None)

    def get_party_no(self, obj):
        return getattr(self._get_party(obj), "party_no", None)

    def get_status(self, obj):
        return "ACTIVE" if obj.user.is_active else "INACTIVE"

    def get_gstin(self, obj):
        # Prefer list-view annotations (gstin_from_sales / gstin_from_invoices)
        # to avoid querying direct_sales and billing_invoices per row. Falls back
        # to live queries when annotations are absent (e.g. detail retrieve).
        if hasattr(obj, "gstin_from_sales") or hasattr(obj, "gstin_from_invoices"):
            return (
                getattr(obj, "gstin_from_sales", None)
                or getattr(obj, "gstin_from_invoices", None)
                or ""
            )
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

    def to_representation(self, instance):
        payload = super().to_representation(instance)
        payload["email"] = (getattr(instance.user, "email", "") or "").strip()
        return payload

    def validate(self, attrs):
        username = attrs.pop("username", None)
        password = attrs.pop("password", None)
        email = attrs.pop("email", None) if "email" in attrs else None

        attrs["_new_username"] = username
        attrs["_new_password"] = password
        attrs["_new_email"] = email
        
        if self.instance and password:
            raise serializers.ValidationError({"password": "Security Upgrade: Cannot change password for non-staff users. Please use the reset password flow."})

        user = attrs.get("user") or getattr(self.instance, "user", None)
        final_email = (
            (email or "").strip()
            if email is not None
            else (getattr(user, "email", "") or "").strip()
        )

        if self.instance is None and user is None and (not username or not password):
            raise serializers.ValidationError(
                "Provide an existing user id, or provide username + password to create a new customer login."
            )

        if username:
            duplicate_user = User.objects.filter(username=username)
            if self.instance and self.instance.user_id:
                duplicate_user = duplicate_user.exclude(pk=self.instance.user_id)
            if duplicate_user.exists():
                raise serializers.ValidationError({"username": "Username already exists."})

        if user and user.role != UserRole.CUSTOMER:
            raise serializers.ValidationError(
                {"user": "Selected user must have CUSTOMER role."}
            )

        if user and hasattr(user, "customer_profile"):
            if not self.instance or user.customer_profile.pk != self.instance.pk:
                raise serializers.ValidationError(
                    {"user": "Selected user already has customer profile."}
                )

        if not final_email:
            raise serializers.ValidationError(
                {
                    "email": (
                        "Email is required for customer access and password reset. "
                        "Add a valid email before saving this account."
                    )
                }
            )

        duplicate_email = User.objects.filter(email__iexact=final_email)
        if user is not None:
            duplicate_email = duplicate_email.exclude(pk=user.pk)
        if duplicate_email.exists():
            raise serializers.ValidationError({"email": "Email already exists."})

        phone = attrs.get("phone")
        if phone:
            duplicate = Customer.objects.filter(phone=phone)
            if self.instance:
                duplicate = duplicate.exclude(pk=self.instance.pk)
            if duplicate.exists():
                raise serializers.ValidationError(
                    {"phone": "Customer with this phone already exists."}
                )

            duplicate_user_phone = User.objects.filter(phone=phone)
            if user is not None:
                duplicate_user_phone = duplicate_user_phone.exclude(pk=user.pk)
            if duplicate_user_phone.exists():
                raise serializers.ValidationError({"phone": "Phone already exists."})

        return attrs

    @transaction.atomic
    def create(self, validated_data):
        username = validated_data.pop("_new_username", None)
        password = validated_data.pop("_new_password", None)
        email = (validated_data.pop("_new_email", None) or "").strip()
        photo_file = validated_data.pop("profile_photo", None)
        sig_file = validated_data.pop("signature", None)
        sig_data = validated_data.pop("signature_data", None)
        request = self.context.get("request")

        user = validated_data.get("user")
        if user is None:
            user = User.objects.create_user(
                username=username,
                password=password,
                email=email,
                role=UserRole.CUSTOMER,
                phone=validated_data.get("phone", ""),
                first_name=validated_data.get("name", ""),
            )
            validated_data["user"] = user
        else:
            user.email = email
            user.phone = validated_data.get("phone", "")
            user.first_name = validated_data.get("name", "")
            if username:
                user.username = username
            if password:
                user.set_password(password)
            user.save()

        customer = Customer.objects.create(**validated_data)
        sync_customer_login_identity(
            customer,
            name=customer.name,
            phone=customer.phone,
            email=email,
            address=customer.address,
            city=customer.city,
        )
        _log_customer_account_audit(
            action_type=AuditLog.ActionType.USER_CREATED,
            customer=customer,
            performed_by=getattr(request, "user", None),
            metadata={
                "origin": "ADMIN_CUSTOMER_WORKFLOW",
                "user_id": customer.user_id,
            },
        )
        if photo_file is not None or sig_file is not None or (sig_data and str(sig_data).strip()):
            try:
                save_party_media(
                    customer,
                    photo_file=photo_file,
                    signature_file=sig_file,
                    signature_data=sig_data,
                    performed_by=getattr(request, "user", None),
                )
            except DjangoValidationError as exc:
                raise serializers.ValidationError(exc.messages[0] if getattr(exc, "messages", None) else str(exc)) from exc
        else:
            sync_party_for_customer(
                customer,
                performed_by=getattr(request, "user", None),
            )
        return customer

    @transaction.atomic
    def update(self, instance, validated_data):
        username = validated_data.pop("_new_username", None)
        password = validated_data.pop("_new_password", None)
        email = validated_data.pop("_new_email", None)
        photo_file = validated_data.pop("profile_photo", None)
        sig_file = validated_data.pop("signature", None)
        sig_data = validated_data.pop("signature_data", None)
        request = self.context.get("request")

        user = validated_data.get("user") or instance.user
        final_email = (
            (email or "").strip()
            if email is not None
            else (getattr(user, "email", "") or "").strip()
        )

        for attr, value in validated_data.items():
            setattr(instance, attr, value)

        if username:
            user.username = username
        if password:
            user.set_password(password)

        sync_customer_login_identity(
            instance,
            name=instance.name,
            phone=instance.phone,
            email=final_email,
            address=instance.address,
            city=instance.city,
        )
        if username or password:
            user.save()

        _log_customer_account_audit(
            action_type=AuditLog.ActionType.USER_UPDATED,
            customer=instance,
            performed_by=getattr(request, "user", None),
            metadata={
                "origin": "ADMIN_CUSTOMER_WORKFLOW",
                "user_id": instance.user_id,
            },
        )
        if photo_file is not None or sig_file is not None or (sig_data and str(sig_data).strip()):
            try:
                save_party_media(
                    instance,
                    photo_file=photo_file,
                    signature_file=sig_file,
                    signature_data=sig_data,
                    performed_by=getattr(request, "user", None),
                )
            except DjangoValidationError as exc:
                raise serializers.ValidationError(exc.messages[0] if getattr(exc, "messages", None) else str(exc)) from exc
        else:
            sync_party_for_customer(
                instance,
                performed_by=getattr(request, "user", None),
            )

        return instance


class CustomerKycDecisionSerializer(serializers.Serializer):
    """
    Backward-compatible KYC decision serializer.
    Accepts VERIFIED (legacy), APPROVED (Phase 1 alias), REJECTED, PENDING, SUBMITTED.
    """

    status = serializers.ChoiceField(
        choices=[
            KycStatus.VERIFIED,
            KycStatus.APPROVED,
            KycStatus.REJECTED,
            KycStatus.PENDING,
            KycStatus.SUBMITTED,
        ]
    )
    reason = serializers.CharField(
        required=False,
        allow_blank=True,
        trim_whitespace=True,
    )

    def validate(self, attrs):
        status_value = attrs["status"]
        reason = (attrs.get("reason") or "").strip()

        if status_value == KycStatus.REJECTED and not reason:
            raise serializers.ValidationError(
                {"reason": "Reason is required when rejecting KYC."}
            )

        attrs["reason"] = reason
        return attrs


class EmiAdminSerializer(serializers.ModelSerializer):
    customer = serializers.IntegerField(source="subscription.customer_id", read_only=True)
    customer_name = serializers.CharField(
        source="subscription.customer.name",
        read_only=True,
    )
    customer_phone = serializers.CharField(
        source="subscription.customer.phone",
        read_only=True,
    )
    subscription_status = serializers.CharField(
        source="subscription.status",
        read_only=True,
    )
    batch = serializers.IntegerField(source="subscription.batch_id", read_only=True)
    batch_code = serializers.CharField(
        source="subscription.batch.batch_code",
        read_only=True,
    )
    lucky_id = serializers.IntegerField(
        source="subscription.lucky_id_id",
        read_only=True,
    )
    lucky_number = serializers.IntegerField(
        source="subscription.lucky_id.lucky_number",
        read_only=True,
    )
    total_paid = serializers.SerializerMethodField()
    balance_amount = serializers.SerializerMethodField()
    is_overdue = serializers.SerializerMethodField()
    overdue_days = serializers.SerializerMethodField()
    # Additive, read-only operator labelling. ``installment_no`` is the
    # subscription-local sequence (month_no), never the global db id.
    installment_no = serializers.IntegerField(source="month_no", read_only=True)
    total_installments = serializers.SerializerMethodField()
    installment_label = serializers.SerializerMethodField()
    display_label = serializers.SerializerMethodField()
    paid_amount = serializers.SerializerMethodField()
    waived_amount = serializers.SerializerMethodField()
    outstanding_amount = serializers.SerializerMethodField()

    class Meta:
        model = Emi
        fields = (
            "id",
            "subscription",
            "customer",
            "customer_name",
            "customer_phone",
            "subscription_status",
            "batch",
            "batch_code",
            "lucky_id",
            "lucky_number",
            "month_no",
            "installment_no",
            "total_installments",
            "installment_label",
            "display_label",
            "due_date",
            "amount",
            "status",
            "total_paid",
            "paid_amount",
            "waived_amount",
            "outstanding_amount",
            "balance_amount",
            "is_overdue",
            "overdue_days",
        )

    def _net_paid(self, obj):
        """Net paid for this EMI, preferring queryset annotations to avoid N+1.

        Mirrors Emi.net_paid_amount(); falls back to the model method when the
        list-view annotations (paid_ledger_total / reversal_ledger_total) are
        absent (e.g. detail retrieve, or other callers).
        """
        cached = getattr(obj, "_net_paid_cache", None)
        if cached is not None:
            return cached
        paid = getattr(obj, "paid_ledger_total", None)
        reversal = getattr(obj, "reversal_ledger_total", None)
        if paid is not None and reversal is not None:
            net = q2(max(q2(paid) - q2(reversal), MONEY_ZERO))
        else:
            net = obj.net_paid_amount()
        obj._net_paid_cache = net
        return net

    def get_total_installments(self, obj):
        return getattr(obj.subscription, "tenure_months", None)

    def get_installment_label(self, obj):
        from payments.services.emi_label_service import installment_label

        return installment_label(
            obj.month_no, getattr(obj.subscription, "tenure_months", None)
        )

    def get_display_label(self, obj):
        return self.get_installment_label(obj)

    def get_paid_amount(self, obj):
        if obj.status == EmiStatus.WAIVED:
            return "0.00"
        return str(self._net_paid(obj))

    def get_waived_amount(self, obj):
        return str(obj.amount if obj.status == EmiStatus.WAIVED else Decimal("0.00"))

    def get_outstanding_amount(self, obj):
        if obj.status == EmiStatus.WAIVED:
            return "0.00"
        outstanding = q2(obj.amount) - self._net_paid(obj)
        return str(max(outstanding, Decimal("0.00")))

    def get_total_paid(self, obj):
        return str(self._net_paid(obj))

    def get_balance_amount(self, obj):
        return str(max(q2(obj.amount) - self._net_paid(obj), MONEY_ZERO))

    def get_is_overdue(self, obj):
        return bool(obj.is_overdue())

    def get_overdue_days(self, obj):
        if not obj.is_overdue():
            return 0
        return max((timezone.localdate() - obj.due_date).days, 0)

    def validate(self, attrs):
        data = {}
        if self.instance:
            for field in ["subscription", "month_no", "due_date", "amount", "status"]:
                data[field] = attrs.get(field, getattr(self.instance, field))
        else:
            data = attrs.copy()

        candidate = Emi(**data)
        if self.instance:
            candidate.pk = self.instance.pk

        try:
            candidate.full_clean()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(
                exc.message_dict or {"detail": exc.messages}
            )

        return attrs


class LuckyDrawAdminSerializer(serializers.ModelSerializer):
    batch_code = serializers.CharField(source="batch.batch_code", read_only=True)
    draw_commit_id = serializers.IntegerField(source="draw_commit.id", read_only=True)

    winner_lucky_number = serializers.IntegerField(
        source="winner_lucky_id.lucky_number",
        read_only=True,
    )

    winner_subscription_id = serializers.IntegerField(
        source="winner_subscription.id",
        read_only=True,
    )

    winner_subscription_number = serializers.SerializerMethodField()
    winner_customer_name = serializers.SerializerMethodField()
    public_commit_hash = serializers.SerializerMethodField()
    commitment_published_at = serializers.SerializerMethodField()
    eligible_snapshot_count = serializers.SerializerMethodField()
    verification_status = serializers.SerializerMethodField()
    public_verification_status = serializers.SerializerMethodField()
    public_winner_name_masked = serializers.SerializerMethodField()
    public_explanation = serializers.SerializerMethodField()
    paid_emi_count = serializers.SerializerMethodField()
    delivery_status = serializers.SerializerMethodField()

    class Meta:
        model = LuckyDraw
        fields = (
            "id",
            "batch",
            "batch_code",
            "draw_commit_id",
            "committed_hash",
            "revealed_seed",
            "public_commit_hash",
            "commitment_published_at",
            "eligible_snapshot_count",
            "winner_lucky_id",
            "winner_lucky_number",
            "winner_subscription",
            "winner_subscription_id",
            "winner_subscription_number",
            "winner_customer_name",
            "public_winner_name_masked",
            "draw_date",
            "draw_month",
            "is_revealed",
            "revealed_at",
            "verification_status",
            "public_verification_status",
            "public_explanation",
            "waived_emi_count",
            "waived_amount",
            "waiver_scope",
            "paid_emi_count",
            "delivery_status",
            "created_at",
        )
        read_only_fields = (
            "id",
            "batch_code",
            "draw_commit_id",
            "winner_lucky_number",
            "winner_subscription_id",
            "winner_subscription_number",
            "winner_customer_name",
            "public_commit_hash",
            "commitment_published_at",
            "eligible_snapshot_count",
            "public_winner_name_masked",
            "revealed_at",
            "verification_status",
            "public_verification_status",
            "public_explanation",
            "waived_emi_count",
            "waived_amount",
            "waiver_scope",
            "paid_emi_count",
            "delivery_status",
            "created_at",
        )

    def get_winner_subscription_number(self, obj):
        subscription = getattr(obj, "winner_subscription", None)
        if not subscription:
            return None
        return (
            getattr(subscription, "subscription_number", None)
            or getattr(subscription, "contract_reference", None)
            or f"SUB-{subscription.id}"
        )

    def get_winner_customer_name(self, obj):
        subscription = getattr(obj, "winner_subscription", None)
        if not subscription or not getattr(subscription, "customer_id", None):
            return None
        return getattr(subscription.customer, "name", None)

    def get_public_commit_hash(self, obj):
        draw_commit = getattr(obj, "draw_commit", None)
        if draw_commit and getattr(draw_commit, "public_commit_hash", None):
            return draw_commit.public_commit_hash
        return obj.committed_hash

    def get_commitment_published_at(self, obj):
        draw_commit = getattr(obj, "draw_commit", None)
        if draw_commit and getattr(draw_commit, "committed_at", None):
            return draw_commit.committed_at
        return getattr(obj, "created_at", None) or obj.draw_date

    def get_eligible_snapshot_count(self, obj):
        draw_commit = getattr(obj, "draw_commit", None)
        if not draw_commit:
            return 0
        return DrawEligibilitySnapshot.objects.filter(
            batch=obj.batch,
            snapshot_version=draw_commit.snapshot_version,
        ).count()

    def get_verification_status(self, obj):
        return "coordinated" if getattr(obj, "draw_commit_id", None) else "legacy"

    def get_public_verification_status(self, obj):
        if getattr(obj, "draw_commit_id", None):
            return "revealed_verified" if obj.is_revealed else "committed_unrevealed"
        return "legacy_revealed" if obj.is_revealed else "legacy_committed"

    def get_public_winner_name_masked(self, obj):
        subscription = getattr(obj, "winner_subscription", None)
        if not subscription or not getattr(subscription, "customer_id", None):
            return None
        raw = getattr(subscription.customer, "name", None)
        if not raw:
            return None
        normalized = " ".join(part for part in str(raw).strip().split(" ") if part)
        if not normalized:
            return None
        parts = normalized.split(" ")
        if len(parts) == 1:
            token = parts[0]
            if len(token) <= 2:
                return f"{token[0]}*" if token else None
            return f"{token[:2]}***"
        first = parts[0]
        last_initial = parts[-1][:1].upper()
        first_masked = f"{first[:2]}***" if len(first) > 2 else f"{first[:1]}*"
        return f"{first_masked} {last_initial}."

    def get_public_explanation(self, obj):
        return (
            "The commitment hash is like a sealed envelope: it is published first, "
            "then the seed is revealed later so the draw can be verified against the original commitment."
        )

    def get_paid_emi_count(self, obj):
        sub = getattr(obj, "winner_subscription", None)
        if not sub:
            return 0
        prefetched_emis = getattr(sub, "_prefetched_objects_cache", {}).get("emis")
        if prefetched_emis is not None:
            return sum(1 for emi in prefetched_emis if emi.status in {"PAID", "WAIVED"})
        return sub.emis.filter(status__in=["PAID", "WAIVED"]).count()

    def get_delivery_status(self, obj):
        sub = getattr(obj, "winner_subscription", None)
        if not sub:
            return None
        prefetched_deliveries = getattr(sub, "_prefetched_objects_cache", {}).get("deliveries")
        if prefetched_deliveries is not None:
            return prefetched_deliveries[0].status if prefetched_deliveries else "NOT_SCHEDULED"
        delivery = sub.deliveries.order_by("-id").first() if hasattr(sub, "deliveries") else None
        if not delivery:
            return "NOT_SCHEDULED"
        return delivery.status

    def validate(self, attrs):
        data = {}
        if self.instance:
            for field in [
                "batch",
                "committed_hash",
                "revealed_seed",
                "winner_lucky_id",
                "winner_subscription",
                "draw_date",
                "draw_month",
                "is_revealed",
                "revealed_at",
                "waived_emi_count",
                "waived_amount",
                "waiver_scope",
            ]:
                data[field] = attrs.get(field, getattr(self.instance, field))
        else:
            data = attrs.copy()

        candidate = LuckyDraw(**data)
        if self.instance:
            candidate.pk = self.instance.pk
            candidate.id = self.instance.id
            candidate._state.adding = False
            candidate._state.db = self.instance._state.db

        try:
            candidate.full_clean()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(
                exc.message_dict or {"detail": exc.messages}
            )

        return attrs


class LuckyIdAdminSerializer(serializers.ModelSerializer):
    batch_code = serializers.CharField(source="batch.batch_code", read_only=True)
    customer_name = serializers.SerializerMethodField()
    subscription_id = serializers.SerializerMethodField()
    subscription_number = serializers.SerializerMethodField()
    current_customer_name = serializers.SerializerMethodField()
    current_subscription_id = serializers.SerializerMethodField()
    current_subscription_code = serializers.SerializerMethodField()
    current_assignment_status = serializers.SerializerMethodField()
    is_currently_assigned = serializers.SerializerMethodField()
    is_available = serializers.SerializerMethodField()
    has_historical_assignment = serializers.SerializerMethodField()
    historical_subscription_status = serializers.SerializerMethodField()
    historical_subscription_code = serializers.SerializerMethodField()
    history_label = serializers.SerializerMethodField()
    assignable = serializers.SerializerMethodField()
    assignment_state = serializers.SerializerMethodField()
    assignment_note = serializers.SerializerMethodField()

    class Meta:
        model = LuckyId
        fields = [
            "id",
            "batch",
            "batch_code",
            "lucky_number",
            "status",
            "customer_name",
            "subscription_id",
            "subscription_number",
            "current_customer_name",
            "current_subscription_id",
            "current_subscription_code",
            "current_assignment_status",
            "is_currently_assigned",
            "is_available",
            "has_historical_assignment",
            "historical_subscription_status",
            "historical_subscription_code",
            "history_label",
            "assignable",
            "assignment_state",
            "assignment_note",
            "created_at",
        ]
        read_only_fields = [
            "id",
            "batch_code",
            "customer_name",
            "subscription_id",
            "subscription_number",
            "current_customer_name",
            "current_subscription_id",
            "current_subscription_code",
            "current_assignment_status",
            "is_currently_assigned",
            "is_available",
            "has_historical_assignment",
            "historical_subscription_status",
            "historical_subscription_code",
            "history_label",
            "assignable",
            "assignment_state",
            "assignment_note",
            "created_at",
        ]

    def _linked_subscriptions(self, obj):
        """Linked subscriptions for this lucky id, newest first.

        Uses the prefetched ``subscriptions`` (ordered -created_at, -id with
        customer select_related) to keep list serialization at O(1) queries.
        Falls back to a single query when not prefetched.
        """
        prefetched = getattr(obj, "_prefetched_objects_cache", {}) or {}
        if "subscriptions" in prefetched:
            return list(prefetched["subscriptions"])
        return list(
            Subscription.objects.select_related("customer")
            .filter(lucky_id=obj)
            .order_by("-created_at", "-id")
        )

    def _active_linked_subscription(self, obj):
        cache = getattr(self, "_active_linked_subscription_cache", None)
        if cache is None:
            cache = {}
            self._active_linked_subscription_cache = cache

        if obj.pk not in cache:
            cache[obj.pk] = next(
                (
                    sub
                    for sub in self._linked_subscriptions(obj)
                    if sub.status in ACTIVE_BATCH_SUBSCRIPTION_STATUSES
                ),
                None,
            )

        return cache[obj.pk]

    def _latest_linked_subscription(self, obj):
        cache = getattr(self, "_latest_linked_subscription_cache", None)
        if cache is None:
            cache = {}
            self._latest_linked_subscription_cache = cache

        if obj.pk not in cache:
            subs = self._linked_subscriptions(obj)
            cache[obj.pk] = subs[0] if subs else None

        return cache[obj.pk]

    def get_customer_name(self, obj):
        subscription = self._active_linked_subscription(obj)
        if subscription and getattr(subscription, "customer_id", None):
            return getattr(subscription.customer, "name", None)
        return None

    def get_subscription_id(self, obj):
        subscription = self._active_linked_subscription(obj)
        return subscription.id if subscription else None

    def get_subscription_number(self, obj):
        subscription = self._active_linked_subscription(obj)
        if not subscription:
            return None

        return (
            getattr(subscription, "subscription_number", None)
            or getattr(subscription, "subscription_code", None)
            or f"SUB-{subscription.id}"
        )

    def get_current_customer_name(self, obj):
        return self.get_customer_name(obj)

    def get_current_subscription_id(self, obj):
        return self.get_subscription_id(obj)

    def get_current_subscription_code(self, obj):
        return self.get_subscription_number(obj)

    def get_current_assignment_status(self, obj):
        if self.get_is_currently_assigned(obj):
            return "ASSIGNED"
        if obj.status == LuckyIdStatus.WON:
            return "WON"
        return "AVAILABLE"

    def get_is_currently_assigned(self, obj):
        return self._active_linked_subscription(obj) is not None

    def get_is_available(self, obj):
        return obj.status == LuckyIdStatus.AVAILABLE and not self.get_is_currently_assigned(obj)

    def get_has_historical_assignment(self, obj):
        latest = self._latest_linked_subscription(obj)
        current = self._active_linked_subscription(obj)
        if latest is not None and (current is None or latest.id != current.id):
            return True
        return self._latest_release_audit(obj) is not None

    def get_historical_subscription_status(self, obj):
        if not self.get_has_historical_assignment(obj):
            return None
        latest = self._latest_linked_subscription(obj)
        if latest:
            return getattr(latest, "status", None)
        if self._latest_release_audit(obj):
            return SubscriptionStatus.CANCELLED
        return None

    def get_historical_subscription_code(self, obj):
        if not self.get_has_historical_assignment(obj):
            return None
        latest = self._latest_linked_subscription(obj)
        if not latest:
            audit = self._latest_release_audit(obj)
            old_subscription_id = None
            audit_metadata = (audit or {}).get("metadata") or {}
            if isinstance(audit_metadata, dict):
                old_subscription_id = audit_metadata.get("old_subscription_id")
            return f"SUB-{old_subscription_id}" if old_subscription_id else None
        return (
            getattr(latest, "subscription_number", None)
            or getattr(latest, "subscription_code", None)
            or f"SUB-{latest.id}"
        )

    def get_history_label(self, obj):
        if not self.get_has_historical_assignment(obj):
            return ""
        code = self.get_historical_subscription_code(obj) or "contract"
        status_value = (self.get_historical_subscription_status(obj) or "historical").upper()
        return f"Previously linked to {code} ({status_value})"

    def _has_release_audit(self, obj) -> bool:
        cache = getattr(self, "_release_audit_cache", None)
        if cache is None:
            cache = {}
            self._release_audit_cache = cache
        if obj.pk not in cache:
            cache[obj.pk] = AuditLog.objects.filter(
                model_name="Subscription",
                metadata__event="LUCKY_ID_RELEASED_FROM_CANCELLED_SUBSCRIPTION",
                metadata__lucky_id=obj.pk,
            ).exists()
        return cache[obj.pk]

    def _release_audit_map(self):
        """One-shot map {lucky_id_pk: audit_id} of lucky-id release events.

        Built once per serializer instance (reused across all rows in a
        ``many=True`` render) so the lucky-id list avoids a per-row AuditLog
        query. The release event is a narrow, low-volume audit type.
        """
        cache = getattr(self, "_release_audit_map_cache", None)
        if cache is not None:
            return cache
        mapping: dict[int, dict] = {}
        rows = (
            AuditLog.objects.filter(
                model_name="Subscription",
                metadata__event="LUCKY_ID_RELEASED_FROM_CANCELLED_SUBSCRIPTION",
            )
            .order_by("-created_at", "-id")
            .values("id", "metadata")
        )
        for row in rows:
            lucky_pk = (row.get("metadata") or {}).get("lucky_id")
            if lucky_pk is not None and lucky_pk not in mapping:
                mapping[lucky_pk] = row  # first seen = latest (ordered)
        self._release_audit_map_cache = mapping
        return mapping

    def _latest_release_audit(self, obj):
        # Returns the audit row dict (with "id" and "metadata"), or None.
        return self._release_audit_map().get(obj.pk)

    def get_assignable(self, obj):
        return (
            obj.status == LuckyIdStatus.AVAILABLE
            and getattr(obj.batch, "status", None) in PRE_LOCK_BATCH_STATUSES
        )

    def get_assignment_state(self, obj):
        if obj.status == LuckyIdStatus.WON:
            return "WON"
        if self.get_assignable(obj):
            if self._has_release_audit(obj):
                return "RELEASED"
            return "AVAILABLE"
        linked = self._active_linked_subscription(obj)
        latest_linked = self._latest_linked_subscription(obj)
        if (
            obj.status == LuckyIdStatus.ASSIGNED
            and latest_linked is not None
            and latest_linked.status == SubscriptionStatus.CANCELLED
            and linked is None
        ):
            return "FROZEN_CANCELLED_HOLDER"
        if not linked and self.get_has_historical_assignment(obj) and obj.status == LuckyIdStatus.AVAILABLE:
            return "RELEASED"
        if obj.status == LuckyIdStatus.ASSIGNED:
            return "ASSIGNED"
        return "FROZEN"

    def get_assignment_note(self, obj):
        state = self.get_assignment_state(obj)
        if state == "RELEASED":
            return "Released from cancelled contract — available for reassignment"
        if state in {"FROZEN_CANCELLED_HOLDER", "FROZEN"}:
            return "Frozen after lock — not assignable"
        return ""

    def validate(self, attrs):
        instance = self.instance
        if instance and instance.batch_id and "status" in attrs:
            if attrs["status"] != instance.status:
                from lucky_plan.services.batch_draw_coordination_service import (
                    assert_subscription_eligibility_mutations_allowed,
                )

                assert_subscription_eligibility_mutations_allowed(instance.batch)
        return attrs


class PaymentAdminSerializer(serializers.ModelSerializer):
    customer_id = serializers.IntegerField(source="customer.id", read_only=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    customer_phone = serializers.CharField(source="customer.phone", read_only=True)
    branch_id = serializers.IntegerField(source="branch.id", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    cash_counter_id = serializers.IntegerField(source="cash_counter.id", read_only=True)
    cash_counter_code = serializers.CharField(source="cash_counter.code", read_only=True)
    cash_counter_name = serializers.CharField(source="cash_counter.name", read_only=True)
    finance_account_id = serializers.IntegerField(source="finance_account.id", read_only=True)
    finance_account_name = serializers.CharField(source="finance_account.name", read_only=True)

    subscription_id = serializers.IntegerField(source="subscription.id", read_only=True)
    subscription_number = serializers.SerializerMethodField()
    subscription_status = serializers.CharField(
        source="subscription.status",
        read_only=True,
    )
    subscription_plan_type = serializers.CharField(
        source="subscription.plan_type",
        read_only=True,
    )

    product_id = serializers.SerializerMethodField()
    product_name = serializers.SerializerMethodField()
    product_code = serializers.SerializerMethodField()

    batch_id = serializers.SerializerMethodField()
    batch_code = serializers.SerializerMethodField()

    partner_id = serializers.SerializerMethodField()
    partner_username = serializers.SerializerMethodField()

    lucky_id = serializers.SerializerMethodField()
    lucky_number = serializers.SerializerMethodField()

    emi_id = serializers.IntegerField(source="emi.id", read_only=True)
    emi_month_no = serializers.IntegerField(source="emi.month_no", read_only=True)
    emi_due_date = serializers.SerializerMethodField()
    emi_amount = serializers.SerializerMethodField()
    emi_status = serializers.SerializerMethodField()

    collected_by_id = serializers.SerializerMethodField()
    collected_by_username = serializers.SerializerMethodField()

    verified_by_id = serializers.SerializerMethodField()
    verified_by_username = serializers.SerializerMethodField()

    plan_type_hint = serializers.CharField(read_only=True)
    is_reversed = serializers.SerializerMethodField()
    reversal_metadata = serializers.SerializerMethodField()
    receipt_id = serializers.SerializerMethodField()
    receipt_pdf_url = serializers.SerializerMethodField()

    class Meta:
        model = Payment
        fields = (
            "id",
            "customer",
            "customer_id",
            "customer_name",
            "customer_phone",
            "branch_id",
            "branch_code",
            "branch_name",
            "cash_counter_id",
            "cash_counter_code",
            "cash_counter_name",
            "finance_account_id",
            "finance_account_name",
            "subscription",
            "subscription_id",
            "subscription_number",
            "subscription_status",
            "subscription_plan_type",
            "product_id",
            "product_name",
            "product_code",
            "batch_id",
            "batch_code",
            "partner_id",
            "partner_username",
            "lucky_id",
            "lucky_number",
            "emi",
            "emi_id",
            "emi_month_no",
            "emi_due_date",
            "emi_amount",
            "emi_status",
            "amount",
            "method",
            "reference_no",
            "payment_date",
            "plan_type_hint",
            "allocation_metadata",
            "is_reversed",
            "reversal_metadata",
            "receipt_id",
            "receipt_pdf_url",
            "collected_by",
            "collected_by_id",
            "collected_by_username",
            "verified_by",
            "verified_by_id",
            "verified_by_username",
            "created_at",
        )
        read_only_fields = fields

    def get_subscription_number(self, obj):
        subscription = getattr(obj, "subscription", None)
        if not subscription:
            return None

        return (
            getattr(subscription, "subscription_number", None)
            or getattr(subscription, "subscription_code", None)
            or getattr(subscription, "contract_reference", None)
            or f"SUB-{subscription.id}"
        )

    def get_product_id(self, obj):
        subscription = getattr(obj, "subscription", None)
        product = getattr(subscription, "product", None) if subscription else None
        return getattr(product, "id", None)

    def get_product_name(self, obj):
        subscription = getattr(obj, "subscription", None)
        product = getattr(subscription, "product", None) if subscription else None
        return getattr(product, "name", None)

    def get_product_code(self, obj):
        subscription = getattr(obj, "subscription", None)
        product = getattr(subscription, "product", None) if subscription else None
        return getattr(product, "product_code", None)

    def get_batch_id(self, obj):
        subscription = getattr(obj, "subscription", None)
        batch = getattr(subscription, "batch", None) if subscription else None
        return getattr(batch, "id", None)

    def get_batch_code(self, obj):
        subscription = getattr(obj, "subscription", None)
        batch = getattr(subscription, "batch", None) if subscription else None
        return getattr(batch, "batch_code", None)

    def get_partner_id(self, obj):
        subscription = getattr(obj, "subscription", None)
        partner = getattr(subscription, "partner", None) if subscription else None
        return getattr(partner, "id", None)

    def get_partner_username(self, obj):
        subscription = getattr(obj, "subscription", None)
        partner = getattr(subscription, "partner", None) if subscription else None
        return getattr(partner, "username", None) if partner else None

    def get_lucky_id(self, obj):
        subscription = getattr(obj, "subscription", None)
        lucky_id = getattr(subscription, "lucky_id", None) if subscription else None
        return getattr(lucky_id, "id", None)

    def get_lucky_number(self, obj):
        subscription = getattr(obj, "subscription", None)
        lucky_id = getattr(subscription, "lucky_id", None) if subscription else None
        return getattr(lucky_id, "lucky_number", None)

    def get_emi_due_date(self, obj):
        emi = getattr(obj, "emi", None)
        return getattr(emi, "due_date", None)

    def get_emi_amount(self, obj):
        emi = getattr(obj, "emi", None)
        amount = getattr(emi, "amount", None)
        return str(amount) if amount is not None else None

    def get_emi_status(self, obj):
        emi = getattr(obj, "emi", None)
        return getattr(emi, "status", None)

    def get_collected_by_id(self, obj):
        user = getattr(obj, "collected_by", None)
        return getattr(user, "id", None)

    def get_collected_by_username(self, obj):
        user = getattr(obj, "collected_by", None)
        return getattr(user, "username", None)

    def get_verified_by_id(self, obj):
        user = getattr(obj, "verified_by", None)
        return getattr(user, "id", None)

    def get_verified_by_username(self, obj):
        user = getattr(obj, "verified_by", None)
        return getattr(user, "username", None)

    def get_is_reversed(self, obj):
        metadata = getattr(obj, "allocation_metadata", None) or {}
        reversal = metadata.get("reversal") or {}
        return bool(reversal.get("is_reversed"))

    def get_reversal_metadata(self, obj):
        metadata = getattr(obj, "allocation_metadata", None) or {}
        reversal = metadata.get("reversal") or {}
        return reversal

    def get_receipt_id(self, obj):
        receipt = getattr(obj, "receipt_document", None)
        return getattr(receipt, "id", None)

    def get_receipt_pdf_url(self, obj):
        receipt_id = self.get_receipt_id(obj)
        return f"/api/v1/admin/receipts/{receipt_id}/pdf/" if receipt_id else None


class AdminPaymentCollectSerializer(serializers.Serializer):
    emi = serializers.PrimaryKeyRelatedField(queryset=Emi.objects.none())
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    payment_method = serializers.ChoiceField(choices=PaymentMethod.choices)
    payment_date = serializers.DateField()
    finance_account_id = serializers.PrimaryKeyRelatedField(
        source="finance_account",
        queryset=FinanceAccount.objects.select_related("chart_account").all()
    )
    branch_id = serializers.IntegerField(required=False, min_value=1)
    cash_counter_id = serializers.IntegerField(required=False, min_value=1)
    reference_no = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        max_length=100,
    )
    notes = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)

        self.fields["emi"].queryset = Emi.objects.select_related(
            "subscription",
            "subscription__customer",
            "subscription__product",
            "subscription__partner",
            "subscription__batch",
            "subscription__lucky_id",
        ).all()

    def validate_amount(self, value):
        if Decimal(value) <= MONEY_ZERO:
            raise serializers.ValidationError(
                "Payment amount must be greater than zero."
            )
        return value

    def validate_reference_no(self, value):
        if value is None:
            return None
        value = value.strip()
        return value or None

    def validate_notes(self, value):
        if value is None:
            return None
        value = value.strip()
        return value or None

    def validate(self, attrs):
        emi = attrs["emi"]
        subscription = emi.subscription

        if subscription.customer_id != subscription.customer.id:
            raise serializers.ValidationError(
                {"emi": "Invalid subscription/customer relationship."}
            )

        if subscription.status in {
            SubscriptionStatus.COMPLETED,
            SubscriptionStatus.DEFAULTED,
        }:
            raise serializers.ValidationError(
                {"emi": "Cannot collect payment for a closed subscription."}
            )

        if emi.status == EmiStatus.WAIVED:
            raise serializers.ValidationError(
                {"emi": "Cannot collect payment for a waived EMI."}
            )

        from accounting.services.payment_reference_guard import require_online_utr_reference

        try:
            attrs["reference_no"] = (
                require_online_utr_reference(
                    method=attrs.get("payment_method"),
                    finance_account=attrs.get("finance_account"),
                    reference_no=attrs.get("reference_no"),
                )
                or None
            )
        except ValueError as exc:
            raise serializers.ValidationError({"reference_no": str(exc)}) from exc

        return attrs


class AdminPaymentCollectResponseSerializer(serializers.Serializer):
    payment = PaymentAdminSerializer()
    emi = serializers.DictField()
    subscription = serializers.DictField()


class AdminPaymentReverseSerializer(serializers.Serializer):
    reason = serializers.CharField(
        required=True,
        allow_blank=False,
        trim_whitespace=True,
        max_length=500,
    )

    def validate_reason(self, value):
        reason = (value or "").strip()
        if not reason:
            raise serializers.ValidationError("Reversal reason is required.")
        return reason


class ProductAdminSerializer(serializers.ModelSerializer):
    product_code = serializers.CharField(max_length=50, required=False, allow_null=True, allow_blank=True)
    image = serializers.ImageField(required=False, allow_null=True)
    clear_image = serializers.BooleanField(required=False, write_only=True, default=False)
    video = serializers.FileField(required=False, allow_null=True)
    clear_video = serializers.BooleanField(required=False, write_only=True, default=False)
    category_master_name = serializers.CharField(source="category_master.name", read_only=True)
    subcategory_master_name = serializers.CharField(source="subcategory_master.name", read_only=True)
    unit_of_measure_master_name = serializers.CharField(source="unit_of_measure_master.name", read_only=True)
    inventory_profile_id = serializers.SerializerMethodField()
    inventory_ready = serializers.SerializerMethodField()
    inventory_stock_tracking_enabled = serializers.SerializerMethodField()
    inventory_delivery_stock_bridge_enabled = serializers.SerializerMethodField()
    full_name = serializers.SerializerMethodField()
    seo_name = serializers.SerializerMethodField()
    thumbnail_url = serializers.SerializerMethodField()
    image_url = serializers.SerializerMethodField()
    attributes = serializers.SerializerMethodField()
    is_published = serializers.SerializerMethodField()

    class Meta:
        model = Product
        fields = [
            "id",
            "product_code",
            "name",
            "full_name",
            "seo_name",
            "thumbnail_url",
            "image_url",
            "attributes",
            "base_price",
            "wholesale_price",
            "category_master",
            "category_master_name",
            "subcategory_master",
            "subcategory_master_name",
            "category",
            "subcategory",
            "base_specs",
            "sku",
            "unit_of_measure_master",
            "unit_of_measure_master_name",
            "unit_of_measure",
            "description",
            "hsn_sac_code",
            "gst_rate",
            "image",
            "clear_image",
            "video",
            "clear_video",
            "is_active",
            "is_published",
            "plan_type_default",
            "is_emi_enabled",
            "is_rent_enabled",
            "is_lease_enabled",
            "is_rent_ready",
            "is_lease_ready",
            # Phase 2 additive fields
            "is_direct_sale_enabled",
            "lifecycle_status",
            "item_type",
            "stock_type",
            "inventory_profile_id",
            "inventory_ready",
            "inventory_stock_tracking_enabled",
            "inventory_delivery_stock_bridge_enabled",
            # Warranty coverage
            "warranty_enabled",
            "warranty_months_manufacturing",
            "warranty_months_structural",
            "warranty_months_extended_max",
            "extended_warranty_cost_percentage",
            "created_at",
        ]
        read_only_fields = [
            "id",
            "created_at",
            "is_rent_ready",
            "is_lease_ready",
            "inventory_profile_id",
            "inventory_ready",
            "inventory_stock_tracking_enabled",
            "inventory_delivery_stock_bridge_enabled",
        ]

    def validate(self, data):
        instance = getattr(self, "instance", None)

        product_code = data.get(
            "product_code",
            instance.product_code if instance else None,
        )
        if not product_code:
            import uuid
            item_type = data.get("item_type", getattr(instance, "item_type", "FINISHED_GOOD") if instance else "FINISHED_GOOD")
            prefix = "PRD"
            if item_type == "ACCESSORY": prefix = "ACC"
            elif item_type == "RAW_MATERIAL": prefix = "RAW"
            elif item_type == "SERVICE": prefix = "SRV"
            elif item_type == "ADD_ON": prefix = "ADD"
            product_code = f"{prefix}-{uuid.uuid4().hex[:6].upper()}"
            data["product_code"] = product_code

        name = data.get(
            "name",
            instance.name if instance else None,
        )
        base_price = data.get(
            "base_price",
            instance.base_price if instance else None,
        )
        category = data.get(
            "category",
            instance.category if instance else "",
        )
        subcategory = data.get(
            "subcategory",
            instance.subcategory if instance else "",
        )
        sku = data.get(
            "sku",
            instance.sku if instance else None,
        )
        unit_of_measure = data.get(
            "unit_of_measure",
            instance.unit_of_measure if instance else "PCS",
        )
        unit_of_measure_master = data.get(
            "unit_of_measure_master",
            instance.unit_of_measure_master if instance else None,
        )
        category_master = data.get(
            "category_master",
            instance.category_master if instance else None,
        )
        subcategory_master = data.get(
            "subcategory_master",
            instance.subcategory_master if instance else None,
        )
        base_specs = data.get(
            "base_specs",
            instance.base_specs if instance else {},
        )
        description = data.get(
            "description",
            instance.description if instance else "",
        )

        clear_image = data.get("clear_image", False)
        if clear_image:
            image = None
        else:
            image = data.get(
                "image",
                instance.image if instance else None,
            )

        clear_video = data.get("clear_video", False)
        if clear_video:
            video = None
        else:
            video = data.get(
                "video",
                instance.video if instance else None,
            )

        is_active = data.get(
            "is_active",
            instance.is_active if instance else True,
        )
        is_emi_enabled = data.get(
            "is_emi_enabled",
            instance.is_emi_enabled if instance else True,
        )
        is_rent_enabled = data.get(
            "is_rent_enabled",
            instance.is_rent_enabled if instance else False,
        )
        is_lease_enabled = data.get(
            "is_lease_enabled",
            instance.is_lease_enabled if instance else False,
        )
        is_direct_sale_enabled = data.get(
            "is_direct_sale_enabled",
            instance.is_direct_sale_enabled if instance else True,
        )
        plan_type_default = data.get(
            "plan_type_default",
            instance.plan_type_default if instance else PlanType.EMI,
        )

        candidate = Product(
            product_code=product_code,
            name=name,
            base_price=base_price,
            category_master=category_master,
            subcategory_master=subcategory_master,
            category=category,
            subcategory=subcategory,
            base_specs=base_specs,
            sku=sku,
            unit_of_measure_master=unit_of_measure_master,
            unit_of_measure=unit_of_measure,
            description=description,
            image=image,
            video=video,
            is_active=is_active,
            plan_type_default=plan_type_default,
            is_emi_enabled=is_emi_enabled,
            is_rent_enabled=is_rent_enabled,
            is_lease_enabled=is_lease_enabled,
            is_direct_sale_enabled=is_direct_sale_enabled,
        )

        if instance:
            candidate.pk = instance.pk
            candidate.id = instance.id
            candidate._state.adding = False
            candidate._state.db = instance._state.db

        try:
            candidate.full_clean()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.message_dict)

        return data

    def get_inventory_profile_id(self, obj):
        try:
            return obj.inventory_profile.id
        except Exception:
            return None

    def get_inventory_ready(self, obj):
        return self.get_inventory_profile_id(obj) is not None

    def get_inventory_stock_tracking_enabled(self, obj):
        profile = getattr(obj, "inventory_profile", None)
        return bool(getattr(profile, "stock_tracking_enabled", False)) if profile is not None else False

    def get_inventory_delivery_stock_bridge_enabled(self, obj):
        profile = getattr(obj, "inventory_profile", None)
        return bool(getattr(profile, "delivery_stock_bridge_enabled", False)) if profile is not None else False

    def get_is_published(self, obj):
        pim = getattr(obj, "pim", None)
        if hasattr(pim, "all"):
            pim = pim.first()
        return pim.is_published if pim else False

    def get_full_name(self, obj):
        return resolve_operational_product_display_name(obj) or getattr(obj, "name", "")

    def get_seo_name(self, obj):
        return self.get_full_name(obj)

    def get_thumbnail_url(self, obj):
        return resolve_operational_product_image_url(obj, request=self.context.get("request"))

    def get_image_url(self, obj):
        return self.get_thumbnail_url(obj)

    def get_attributes(self, obj):
        return resolve_operational_product_attributes(obj)


    def create(self, validated_data):
        validated_data.pop("clear_image", None)
        validated_data.pop("clear_video", None)
        return super().create(validated_data)

    def update(self, instance, validated_data):
        clear_image = bool(validated_data.pop("clear_image", False))
        if clear_image:
            validated_data["image"] = None
        clear_video = bool(validated_data.pop("clear_video", False))
        if clear_video:
            validated_data["video"] = None
        return super().update(instance, validated_data)


class ProductCategoryMasterSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProductCategoryMaster
        fields = [
            "id",
            "name",
            "item_type",
            "description",
            "is_active",
            # Additive public SEO fields (SEO-3) — all optional for admin editing.
            "slug",
            "is_public",
            "public_title",
            "seo_title",
            "seo_description",
            "public_image",
            "sort_order",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]
        extra_kwargs = {
            "item_type": {"required": False},
            "slug": {"required": False, "allow_blank": True},
            "public_title": {"required": False, "allow_blank": True},
            "seo_title": {"required": False, "allow_blank": True},
            "seo_description": {"required": False, "allow_blank": True},
            "public_image": {"required": False, "allow_null": True},
        }


class ProductSubcategoryMasterSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True)
    category_item_type = serializers.CharField(source="category.item_type", read_only=True)

    class Meta:
        model = ProductSubcategoryMaster
        fields = [
            "id",
            "category",
            "category_name",
            "category_item_type",
            "name",
            "description",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at", "category_name", "category_item_type"]


class ProductUnitOfMeasureMasterSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProductUnitOfMeasureMaster
        fields = [
            "id",
            "code",
            "name",
            "description",
            "is_active",
            "created_at",
        ]
        read_only_fields = ["id", "created_at"]


class ProductInventoryProfilePrepareSerializer(serializers.Serializer):
    default_stock_location = serializers.PrimaryKeyRelatedField(
        queryset=StockLocation.objects.filter(is_active=True).order_by("name", "id"),
        required=False,
        allow_null=True,
    )
    stock_tracking_enabled = serializers.BooleanField(required=False, default=True)

    def update(self, instance, validated_data):
        clear_image = validated_data.pop("clear_image", False)

        if clear_image and instance.image:
            instance.image.delete(save=False)
            validated_data["image"] = None

        return super().update(instance, validated_data)

    def create(self, validated_data):
        clear_image = validated_data.pop("clear_image", False)
        if clear_image:
            validated_data["image"] = None
        return super().create(validated_data)

    def to_representation(self, instance):
        payload = super().to_representation(instance)
        payload["image"] = serialize_media_url(
            self.context.get("request"),
            getattr(instance, "image", None),
        )
        return payload


class SubscriptionAdminSerializer(serializers.ModelSerializer):
    branch_id = serializers.IntegerField(source="branch.id", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    customer_phone = serializers.CharField(source="customer.phone", read_only=True)

    product_name = serializers.CharField(source="product.name", read_only=True)
    product_code = serializers.CharField(source="product.product_code", read_only=True)

    batch_code = serializers.CharField(source="batch.batch_code", read_only=True)
    batch_status = serializers.CharField(source="batch.status", read_only=True)

    lucky_number = serializers.IntegerField(source="lucky_id.lucky_number", read_only=True)
    fulfillment_status = serializers.CharField(read_only=True)
    delivery_status = serializers.SerializerMethodField()

    partner_name = serializers.CharField(source="partner.username", read_only=True)
    partner_phone = serializers.CharField(source="partner.phone", read_only=True)

    emi_count = serializers.SerializerMethodField()
    paid_emi_count = serializers.SerializerMethodField()
    pending_emi_count = serializers.SerializerMethodField()
    waived_emi_count = serializers.SerializerMethodField()
    overdue_emi_count = serializers.SerializerMethodField()
    total_paid_amount = serializers.SerializerMethodField()
    outstanding_amount = serializers.SerializerMethodField()
    security_deposit_amount = serializers.SerializerMethodField()
    security_deposit_percent = serializers.SerializerMethodField()
    deposit_status = serializers.SerializerMethodField()
    next_payment_date = serializers.SerializerMethodField()
    next_payment_amount = serializers.SerializerMethodField()
    next_payment_is_overdue = serializers.SerializerMethodField()
    product_attributes = serializers.SerializerMethodField()
    contract_items = serializers.SerializerMethodField()
    selected_accessories = serializers.SerializerMethodField()
    selected_services = serializers.SerializerMethodField()
    is_bundle = serializers.SerializerMethodField()
    bundle_items_count = serializers.SerializerMethodField()
    accessories = serializers.ListField(
        child=serializers.DictField(),
        required=False,
        write_only=True,
    )
    services = serializers.ListField(
        child=serializers.DictField(),
        required=False,
        write_only=True,
    )
    accessories_configured = serializers.BooleanField(
        required=False,
        write_only=True,
        default=False,
    )
    subscription_number = serializers.SerializerMethodField()
    contract_reference = serializers.SerializerMethodField()

    customer = serializers.PrimaryKeyRelatedField(
        queryset=Customer.objects.select_related("user").all()
    )
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.filter(is_active=True)
    )
    partner = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.filter(role=UserRole.PARTNER),
        required=False,
        allow_null=True,
    )
    batch = serializers.PrimaryKeyRelatedField(
        queryset=Batch.objects.all(),
        required=False,
        allow_null=True,
    )
    lucky_id = serializers.PrimaryKeyRelatedField(
        queryset=LuckyId.objects.select_related("batch").all(),
        required=False,
        allow_null=True,
    )
    branch_id = serializers.IntegerField(source="branch.id", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    plan_type = serializers.ChoiceField(choices=PlanType.choices)
    tenure_months = serializers.IntegerField(min_value=1)
    start_date = serializers.DateField()
    total_amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        read_only=True,
    )
    monthly_amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        read_only=True,
    )
    waived_amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        read_only=True,
    )
    winner_month = serializers.IntegerField(read_only=True)

    class Meta:
        model = Subscription
        fields = (
            "id",
            "subscription_number",
            "contract_reference",
            "branch_id",
            "branch_code",
            "branch_name",
            "customer",
            "customer_name",
            "customer_phone",
            "product",
            "product_name",
            "product_code",
            "partner",
            "partner_name",
            "partner_phone",
            "batch",
            "batch_code",
            "batch_status",
            "lucky_id",
            "lucky_number",
            "plan_type",
            "tenure_months",
            "start_date",
            "total_amount",
            "monthly_amount",
            "status",
            "terms_locked_at",
            "winner_month",
            "waived_amount",
            "delivery_status",
            "fulfillment_status",
            "van_number",
            "transport_boy_name",
            "transport_boy_phone",
            "van_fare",
            "transport_notes",
            "created_at",
            "emi_count",
            "paid_emi_count",
            "pending_emi_count",
            "waived_emi_count",
            "overdue_emi_count",
            "total_paid_amount",
            "outstanding_amount",
            "security_deposit_amount",
            "security_deposit_percent",
            "deposit_status",
            "next_payment_date",
            "next_payment_amount",
            "next_payment_is_overdue",
            "product_attributes",
            "contract_items",
            "selected_accessories",
            "selected_services",
            "is_bundle",
            "bundle_items_count",
            "accessories",
            "services",
            "accessories_configured",
        )
        read_only_fields = (
            "id",
            "subscription_number",
            "contract_reference",
            "branch_id",
            "branch_code",
            "branch_name",
            "total_amount",
            "monthly_amount",
            "waived_amount",
            "security_deposit_amount",
            "security_deposit_percent",
            "deposit_status",
            "next_payment_date",
            "next_payment_amount",
            "next_payment_is_overdue",
            "product_attributes",
            "contract_items",
            "selected_accessories",
            "selected_services",
            "is_bundle",
            "bundle_items_count",
            "status",
            "terms_locked_at",
            "created_at",
            "delivery_status",
            "fulfillment_status",
            "customer_name",
            "customer_phone",
            "product_name",
            "product_code",
            "batch_code",
            "batch_status",
            "lucky_number",
            "partner_name",
            "partner_phone",
            "emi_count",
            "paid_emi_count",
            "pending_emi_count",
            "waived_emi_count",
        )

    def get_subscription_number(self, obj):
        return get_or_assign_subscription_number(obj) or f"SUB-{obj.id}"

    def get_contract_reference(self, obj):
        return getattr(obj, "contract_reference", None) or get_or_assign_subscription_number(obj) or f"SUB-{obj.id}"

    def get_emi_count(self, obj):
        # Use the prefetched emis (prefetch_related("emis")) instead of .count()
        # so list serialization stays O(1) queries instead of N+1. Falls back to
        # a single query when emis isn't prefetched.
        return len(obj.emis.all())

    def get_delivery_status(self, obj):
        current_delivery = get_current_subscription_delivery(obj)
        return getattr(current_delivery, "status", None)

    def get_paid_emi_count(self, obj):
        return sum(1 for emi in obj.emis.all() if emi.status == EmiStatus.PAID)

    def get_pending_emi_count(self, obj):
        if getattr(obj, "status", None) in PRE_ACTIVATION_SUBSCRIPTION_STATUSES:
            return 0
        return sum(1 for emi in obj.emis.all() if emi.status == EmiStatus.PENDING)

    def get_waived_emi_count(self, obj):
        return sum(1 for emi in obj.emis.all() if emi.status == EmiStatus.WAIVED)

    def get_overdue_emi_count(self, obj):
        if getattr(obj, "status", None) in PRE_ACTIVATION_SUBSCRIPTION_STATUSES:
            return 0
        return sum(1 for emi in obj.emis.all() if emi.status == EmiStatus.PENDING and emi.is_overdue())

    def _get_financial_snapshot(self, obj):
        if not hasattr(obj, "_cached_financial_snapshot"):
            obj._cached_financial_snapshot = build_subscription_financial_snapshot(obj)
        return obj._cached_financial_snapshot

    def get_total_paid_amount(self, obj):
        return str(self._get_financial_snapshot(obj)["paid_amount"])

    def get_outstanding_amount(self, obj):
        if getattr(obj, "status", None) in PRE_ACTIVATION_SUBSCRIPTION_STATUSES:
            return "0.00"
        return str(self._get_financial_snapshot(obj)["remaining_amount"])

    def get_security_deposit_amount(self, obj):
        if obj.plan_type == PlanType.RENT:
            profile = getattr(obj, "rent_profile", None)
            if profile and profile.security_deposit_amount:
                return str(profile.security_deposit_amount)
        elif obj.plan_type == PlanType.LEASE:
            profile = getattr(obj, "lease_profile", None)
            if profile and profile.security_deposit_amount:
                return str(profile.security_deposit_amount)

        pricing = getattr(obj, "pricing_snapshot", None)
        if isinstance(pricing, dict) and pricing.get("security_deposit_amount"):
            return str(pricing.get("security_deposit_amount"))
        return "0.00"

    def get_security_deposit_percent(self, obj):
        if obj.plan_type == PlanType.RENT:
            profile = getattr(obj, "rent_profile", None)
            if profile and profile.security_deposit_percent:
                return str(profile.security_deposit_percent)
        elif obj.plan_type == PlanType.LEASE:
            profile = getattr(obj, "lease_profile", None)
            if profile and profile.security_deposit_percent:
                return str(profile.security_deposit_percent)
        return "0.00"

    def get_deposit_status(self, obj):
        if obj.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return "NOT_REQUIRED"

        deposit_amt = Decimal(self.get_security_deposit_amount(obj))
        if deposit_amt <= MONEY_ZERO:
            return "NOT_REQUIRED"

        demands = getattr(obj, "_prefetched_objects_cache", {}).get("rent_lease_demands")
        if demands is None:
            demands = obj.rent_lease_demands.all()

        deposit_demands = [d for d in demands if d.demand_type == "SECURITY_DEPOSIT"]
        if deposit_demands:
            dep_demand = deposit_demands[0]
            if dep_demand.status == "PAID" or dep_demand.collected_amount >= dep_demand.amount:
                return "PAID"
            elif dep_demand.collected_amount > MONEY_ZERO:
                return "PARTIAL"
            return "PENDING"

        return "PENDING"

    def _resolve_next_payment_context(self, obj):
        if hasattr(obj, "_cached_next_payment"):
            return obj._cached_next_payment

        today = timezone.localdate()
        next_date = None
        next_amount = None
        is_overdue = False

        if obj.plan_type in (PlanType.RENT, PlanType.LEASE):
            demands = getattr(obj, "_prefetched_objects_cache", {}).get("rent_lease_demands")
            if demands is None:
                demands = obj.rent_lease_demands.all()

            unpaid_demands = [
                d for d in demands
                if d.demand_type != "SECURITY_DEPOSIT" and d.status not in ("PAID", "WAIVED", "CANCELLED")
            ]
            if unpaid_demands:
                unpaid_demands.sort(key=lambda d: (d.due_date, d.id))
                first_due = unpaid_demands[0]
                next_date = first_due.due_date.isoformat()
                next_amount = str(max(first_due.amount - first_due.collected_amount, MONEY_ZERO))
                is_overdue = first_due.due_date < today
            else:
                if obj.start_date:
                    next_date = obj.start_date.isoformat()
                    next_amount = str(obj.monthly_amount)
                    is_overdue = False
        else:
            emis = getattr(obj, "_prefetched_objects_cache", {}).get("emis")
            if emis is None:
                emis = obj.emis.all()

            pending_emis = [e for e in emis if e.status == EmiStatus.PENDING]
            if pending_emis:
                pending_emis.sort(key=lambda e: (e.due_date, e.month_no))
                first_due = pending_emis[0]
                next_date = first_due.due_date.isoformat()
                next_amount = str(first_due.balance_amount())
                is_overdue = bool(first_due.is_overdue())
            elif obj.start_date and obj.status in PRE_ACTIVATION_SUBSCRIPTION_STATUSES:
                next_date = obj.start_date.isoformat()
                next_amount = str(obj.monthly_amount)
                is_overdue = False

        context = {
            "next_payment_date": next_date,
            "next_payment_amount": next_amount,
            "next_payment_is_overdue": is_overdue,
        }
        obj._cached_next_payment = context
        return context

    def get_next_payment_date(self, obj):
        return self._resolve_next_payment_context(obj)["next_payment_date"]

    def get_next_payment_amount(self, obj):
        return self._resolve_next_payment_context(obj)["next_payment_amount"]

    def get_next_payment_is_overdue(self, obj):
        return self._resolve_next_payment_context(obj)["next_payment_is_overdue"]

    def get_product_attributes(self, obj):
        product = getattr(obj, "product", None)
        if not product:
            return {}

        attributes = {}
        if isinstance(product.base_specs, dict):
            for k, v in product.base_specs.items():
                if v is not None and v != "":
                    display_v = "Yes" if v is True else ("No" if v is False else str(v))
                    attributes[str(k).strip()] = display_v

        if hasattr(product, "pim_variant") and product.pim_variant:
            slug_to_key = {k.lower().replace("-", " ").replace("_", " "): k for k in attributes}
            for attr_val in product.pim_variant.attribute_values.select_related("attribute").all():
                if attr_val.attribute.data_type == "BOOLEAN":
                    val = "Yes" if attr_val.value_boolean else "No"
                elif attr_val.attribute.data_type in ("NUMBER", "DECIMAL"):
                    val = float(attr_val.value_number) if attr_val.value_number is not None else None
                else:
                    val = attr_val.value_text

                if val is not None and val != "":
                    canonical_name = attr_val.attribute.name.strip()
                    slug = canonical_name.lower().replace("-", " ").replace("_", " ")
                    if slug in slug_to_key:
                        attributes.pop(slug_to_key[slug], None)
                    attributes[canonical_name] = str(val)
                    slug_to_key[slug] = canonical_name

        if not attributes and product.name and "(" in product.name and ")" in product.name:
            match = re.search(r"\((.*?)\)", product.name)
            if match:
                parts = match.group(1).split(",")
                for part in parts:
                    if ":" in part:
                        pk, pv = part.split(":", 1)
                        attributes[pk.strip()] = pv.strip()

        return attributes

    def get_contract_items(self, obj):
        if obj.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return []
        items = obj.contract_items.exclude(status="CLOSED").select_related("product").all()
        return [
            {
                "id": it.id,
                "product": it.product_id,
                "product_id": it.product_id,
                "product_name": it.product.name,
                "product_code": it.product.product_code,
                "sku": getattr(it.product, "sku", ""),
                "category": getattr(it.product, "category", ""),
                "quantity": it.quantity,
                "unit_base_price": str(it.unit_base_price),
                "total_base_price": str(it.total_base_price),
                "monthly_yield_percent": str(it.monthly_yield_percent),
                "monthly_amount": str(it.monthly_amount),
                "overstay_daily_yield_percent": str(it.overstay_daily_yield_percent)
                if getattr(it, "overstay_daily_yield_percent", None) is not None
                else None,
                "security_deposit_percent": str(getattr(it, "security_deposit_percent", "20.00")),
                "security_deposit_amount": str(it.security_deposit_amount),
                "is_accessory": bool(getattr(it, "is_accessory", False)),
                "parent_item": getattr(it, "parent_item_id", None),
                "charge_mode": getattr(it, "charge_mode", "") or "",
                "status": getattr(it, "status", "ACTIVE"),
            }
            for it in items
        ]

    def get_selected_accessories(self, obj):
        from contracts.services.subscription_service import (
            get_subscription_selected_accessories,
        )
        return get_subscription_selected_accessories(obj)

    def get_selected_services(self, obj):
        from contracts.services.subscription_service import (
            get_subscription_selected_services,
        )
        return get_subscription_selected_services(obj)

    def get_is_bundle(self, obj) -> bool:
        if obj.plan_type in (PlanType.RENT, PlanType.LEASE):
            return len(self.get_contract_items(obj)) > 1 or len(self.get_selected_services(obj)) > 0
        return len(self.get_selected_accessories(obj)) > 0 or len(self.get_selected_services(obj)) > 0

    def get_bundle_items_count(self, obj) -> int:
        if obj.plan_type in (PlanType.RENT, PlanType.LEASE):
            return len(self.get_contract_items(obj)) + len(self.get_selected_services(obj))
        accs = self.get_selected_accessories(obj)
        svcs = self.get_selected_services(obj)
        return (1 + len(accs) + len(svcs)) if (accs or svcs) else 1

    def validate(self, attrs):
        instance = self.instance

        plan_type = attrs.get("plan_type", getattr(instance, "plan_type", None))
        batch = attrs.get("batch", getattr(instance, "batch", None))
        lucky_id = attrs.get("lucky_id", getattr(instance, "lucky_id", None))
        tenure_months = attrs.get(
            "tenure_months",
            getattr(instance, "tenure_months", None),
        )
        product = attrs.get("product", getattr(instance, "product", None))
        status_value = attrs.get("status", getattr(instance, "status", None))

        if not product:
            raise serializers.ValidationError({"product": "Product is required."})

        from contracts.services.subscription_service import assert_standalone_contract_product_allowed
        try:
            assert_standalone_contract_product_allowed(product)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.message_dict or {"product": exc.messages})

        # Phase 2: lifecycle status and plan-type eligibility guards (run before other checks)
        lifecycle = getattr(product, "lifecycle_status", "ACTIVE") or "ACTIVE"
        if lifecycle == "DISCONTINUED":
            raise serializers.ValidationError(
                {"product": f"Product '{product.name}' is discontinued and cannot be used for new contracts."}
            )
        if plan_type == "EMI" and not product.is_emi_enabled:
            raise serializers.ValidationError(
                {"product": f"Product '{product.name}' is not eligible for Advance EMI subscriptions."}
            )
        if plan_type == "RENT" and not product.is_rent_enabled:
            raise serializers.ValidationError(
                {"product": f"Product '{product.name}' is not eligible for Rent contracts."}
            )
        if plan_type == "LEASE" and not product.is_lease_enabled:
            raise serializers.ValidationError(
                {"product": f"Product '{product.name}' is not eligible for Lease contracts."}
            )

        if not tenure_months or tenure_months <= 0:
            raise serializers.ValidationError(
                {"tenure_months": "Tenure must be greater than zero."}
            )

        financial_structure_changed = any(
            field in attrs
            for field in ["product", "tenure_months", "batch", "lucky_id", "plan_type"]
        )

        if (
            instance
            and instance.batch_id
            and instance.plan_type == PlanType.EMI
        ):
            from lucky_plan.services.batch_draw_coordination_service import (
                assert_subscription_eligibility_mutations_allowed,
            )

            new_customer = attrs.get("customer", instance.customer)
            if new_customer.pk != instance.customer_id:
                assert_subscription_eligibility_mutations_allowed(instance.batch)

            if "batch" in attrs:
                nb = attrs.get("batch")
                nb_id = nb.pk if nb else None
                if nb_id != instance.batch_id:
                    assert_subscription_eligibility_mutations_allowed(instance.batch)

            if "lucky_id" in attrs:
                nl = attrs["lucky_id"]
                nl_id = nl.pk if nl else None
                if nl_id != instance.lucky_id_id:
                    assert_subscription_eligibility_mutations_allowed(instance.batch)

        if instance and financial_structure_changed:
            has_payments = instance.payments.exists()
            has_paid_emi = instance.emis.filter(status=EmiStatus.PAID).exists()
            has_waived_emi = instance.emis.filter(status=EmiStatus.WAIVED).exists()
            is_finalized = instance.status in {
                SubscriptionStatus.WON,
                SubscriptionStatus.COMPLETED,
                SubscriptionStatus.DEFAULTED,
            }

            if has_payments or has_paid_emi or has_waived_emi or is_finalized:
                raise serializers.ValidationError(
                    "Cannot change product, tenure, batch, lucky ID, or plan type after payment or EMI activity has started."
                )

        if plan_type == PlanType.EMI:
            if not batch:
                raise serializers.ValidationError(
                    {"batch": "Batch is required for EMI subscription."}
                )

            if tenure_months != batch.duration_months:
                raise serializers.ValidationError(
                    {
                        "tenure_months": (
                            f"Tenure must match batch duration "
                            f"({batch.duration_months} months)."
                        )
                    }
                )

            if not lucky_id:
                next_lucky = (
                    LuckyId.objects
                    .filter(batch=batch, status=LuckyIdStatus.AVAILABLE)
                    .order_by("lucky_number", "id")
                    .first()
                )
                if not next_lucky:
                    raise serializers.ValidationError(
                        {"lucky_id": "No available Lucky ID in selected batch."}
                    )
                attrs["lucky_id"] = next_lucky
                lucky_id = next_lucky

            if lucky_id.batch_id != batch.id:
                raise serializers.ValidationError(
                    {"lucky_id": "Lucky ID must belong to selected batch."}
                )

            lucky_id_changed = instance is None or (
                instance and instance.lucky_id_id != lucky_id.id
            )

            if lucky_id_changed and lucky_id.status != LuckyIdStatus.AVAILABLE:
                raise serializers.ValidationError(
                    {"lucky_id": "Selected Lucky ID is already assigned."}
                )
            if lucky_id_changed and batch.status not in PRE_LOCK_BATCH_STATUSES:
                raise serializers.ValidationError(
                    {"lucky_id": "Selected Lucky ID is frozen for assignment in this batch status."}
                )

        if plan_type in {PlanType.RENT, PlanType.LEASE}:
            if batch is not None or lucky_id is not None:
                raise serializers.ValidationError(
                    "Batch and Lucky ID are only allowed for EMI subscriptions."
                )

        if (
            instance
            and status_value == SubscriptionStatus.WON
            and instance.status != SubscriptionStatus.WON
        ):
            raise serializers.ValidationError(
                {"status": "Winning state must be assigned only through lucky draw reveal flow."}
            )

        if (
            instance
            and "status" in attrs
            and instance.status == SubscriptionStatus.WON
            and status_value != SubscriptionStatus.WON
        ):
            raise serializers.ValidationError(
                {
                    "status": (
                        "Winner state cannot be downgraded through generic subscription edit flow."
                    )
                }
            )

        return attrs

    @transaction.atomic
    def create(self, validated_data):
        batch = validated_data.get("batch")
        plan_type = validated_data.get("plan_type")
        selected_lucky = validated_data.get("lucky_id")
        product = validated_data.get("product")
        tenure = validated_data.get("tenure_months") or 0

        if not product:
            raise serializers.ValidationError({"product": "Product is required."})
        if not plan_type:
            raise serializers.ValidationError({"plan_type": "Plan type is required."})
        if not tenure:
            raise serializers.ValidationError({"tenure_months": "Tenure is required."})
        if not validated_data.get("start_date"):
            raise serializers.ValidationError({"start_date": "Start date is required."})
        if not validated_data.get("customer"):
            raise serializers.ValidationError({"customer": "Customer is required."})

        if selected_lucky:
            locked_lucky = LuckyId.objects.select_for_update().get(pk=selected_lucky.pk)
            if locked_lucky.status != LuckyIdStatus.AVAILABLE:
                raise serializers.ValidationError(
                    {"lucky_id": "Selected Lucky ID is no longer available."}
                )
            if batch and batch.status not in PRE_LOCK_BATCH_STATUSES:
                raise serializers.ValidationError(
                    {"lucky_id": "Selected Lucky ID is no longer assignable for this batch status."}
                )
            validated_data["lucky_id"] = locked_lucky

        if plan_type == PlanType.EMI and batch and not validated_data.get("lucky_id"):
            next_lucky = (
                LuckyId.objects.select_for_update()
                .filter(batch=batch, status=LuckyIdStatus.AVAILABLE)
                .order_by("lucky_number", "id")
                .first()
            )
            if not next_lucky:
                raise serializers.ValidationError(
                    {"lucky_id": "No available Lucky ID in selected batch."}
                )
            validated_data["lucky_id"] = next_lucky

        raw_accessories = validated_data.pop("accessories", None)
        raw_services = validated_data.pop("services", None)
        has_accessories_flag = validated_data.pop("accessories_configured", False)
        accessories_configured = bool(has_accessories_flag or (raw_accessories is not None) or (raw_services is not None))

        normalized_accessories = []
        accessories_total = MONEY_ZERO
        normalized_services = []
        services_total = MONEY_ZERO
        if plan_type == PlanType.EMI and (raw_accessories is not None or raw_services is not None or accessories_configured):
            from contracts.services.subscription_service import (
                build_emi_bundle_snapshots,
                normalize_emi_selected_accessories,
                normalize_emi_selected_services,
            )
            try:
                normalized_accessories, accessories_total = normalize_emi_selected_accessories(
                    product,
                    raw_accessories or [],
                )
                normalized_services, services_total = normalize_emi_selected_services(
                    product,
                    raw_services or [],
                )
            except DjangoValidationError as exc:
                raise serializers.ValidationError(
                    exc.message_dict or {"accessories": exc.messages}
                )

        total_amount = q2(Decimal(product.base_price) + accessories_total + services_total)
        monthly_amount = q2(total_amount / Decimal(tenure))

        validated_data["total_amount"] = total_amount
        validated_data["monthly_amount"] = monthly_amount
        validated_data["waived_amount"] = MONEY_ZERO
        validated_data.setdefault("status", SubscriptionStatus.ACTIVE)

        if plan_type == PlanType.EMI:
            from contracts.services.subscription_service import build_emi_bundle_snapshots
            product_snapshot, pricing_snapshot = build_emi_bundle_snapshots(
                product=product,
                tenure_months=tenure,
                total_amount=total_amount,
                monthly_amount=monthly_amount,
                selected_accessories=normalized_accessories,
                selected_services=normalized_services,
                accessories_configured=accessories_configured,
            )
            validated_data["product_snapshot"] = product_snapshot
            validated_data["pricing_snapshot"] = pricing_snapshot

        try:
            subscription = Subscription(**validated_data)
            subscription.full_clean()
            subscription.save()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(
                exc.message_dict or {"detail": exc.messages}
            )

        from deliveries.services.transport_finance_service import (
            subscription_transport_source_type,
            sync_transport_fare_for_source,
        )

        request = self.context.get("request")
        req_user = request.user if request and hasattr(request, "user") else None
        sync_transport_fare_for_source(
            source_type=subscription_transport_source_type(subscription.plan_type),
            source_instance=subscription,
            performed_by=req_user,
        )

        if subscription.plan_type == PlanType.EMI:
            emi_amounts = build_emi_amounts(
                total_amount=subscription.total_amount,
                tenure_months=subscription.tenure_months,
            )

            emis_to_create = []
            for month_no, emi_amount in enumerate(emi_amounts, start=1):
                due_date = subscription.start_date + relativedelta(months=month_no - 1)
                emis_to_create.append(
                    Emi(
                        subscription=subscription,
                        month_no=month_no,
                        due_date=due_date,
                        amount=emi_amount,
                        status=EmiStatus.PENDING,
                    )
                )
            Emi.objects.bulk_create(emis_to_create)

        try:
            from inventory.services.purchase_need_service import upsert_subscription_demand_purchase_need
            request = self.context.get("request")
            user = request.user if request and hasattr(request, "user") else None
            
            # Finished Good
            upsert_subscription_demand_purchase_need(
                subscription_id=subscription.id,
                product_id=subscription.product_id,
                required_quantity=Decimal("1.000"),
                customer_id=subscription.customer_id,
                created_by=user,
                plan_type=subscription.plan_type,
                subscription_number=subscription.subscription_number or "",
                branch_id=subscription.branch_id,
            )
            
            # Accessories: when operator explicitly configured bundle accessories, demand ONLY those;
            # otherwise fall back to legacy ProductRelationship defaults.
            if accessories_configured:
                for acc in normalized_accessories:
                    upsert_subscription_demand_purchase_need(
                        subscription_id=subscription.id,
                        product_id=acc["product_id"],
                        required_quantity=Decimal(str(acc["quantity"])),
                        customer_id=subscription.customer_id,
                        created_by=user,
                        plan_type=subscription.plan_type,
                        subscription_number=subscription.subscription_number or "",
                        branch_id=subscription.branch_id,
                        is_accessory=True,
                    )
            else:
                for acc_link in subscription.product.accessory_links.all():
                    if acc_link.is_default_included:
                        upsert_subscription_demand_purchase_need(
                            subscription_id=subscription.id,
                            product_id=acc_link.accessory_product_id,
                            required_quantity=Decimal(str(acc_link.quantity)),
                            customer_id=subscription.customer_id,
                            created_by=user,
                            plan_type=subscription.plan_type,
                            subscription_number=subscription.subscription_number or "",
                            branch_id=subscription.branch_id,
                            is_accessory=True,
                        )
        except Exception:
            pass

        return subscription

    @transaction.atomic
    def update(self, instance, validated_data):
        raw_accessories = validated_data.pop("accessories", None)
        raw_services = validated_data.pop("services", None)
        has_acc_flag = "accessories_configured" in validated_data
        acc_flag = validated_data.pop("accessories_configured", False)
        accessories_changed = (raw_accessories is not None) or (raw_services is not None) or has_acc_flag
        product_changed = "product" in validated_data
        tenure_changed = "tenure_months" in validated_data

        existing_paid = instance.emis.filter(status=EmiStatus.PAID).exists()
        existing_waived = instance.emis.filter(status=EmiStatus.WAIVED).exists()
        existing_payments = instance.payments.exists()

        if (product_changed or tenure_changed or accessories_changed) and (
            existing_paid or existing_waived or existing_payments
        ):
            raise serializers.ValidationError(
                "Cannot rebuild EMI schedule after payment or EMI activity has started."
            )

        for attr, value in validated_data.items():
            setattr(instance, attr, value)

        if instance.plan_type == PlanType.EMI and (
            product_changed or tenure_changed or accessories_changed
        ):
            from contracts.services.subscription_service import (
                build_emi_bundle_snapshots,
                get_subscription_selected_accessories,
                get_subscription_selected_services,
                normalize_emi_selected_accessories,
                normalize_emi_selected_services,
            )
            if accessories_changed:
                effective_raw_acc = raw_accessories if raw_accessories is not None else get_subscription_selected_accessories(instance)
                effective_raw_svc = raw_services if raw_services is not None else get_subscription_selected_services(instance)
                acc_configured = bool(acc_flag or (raw_accessories is not None) or (raw_services is not None))
            else:
                effective_raw_acc = get_subscription_selected_accessories(instance)
                effective_raw_svc = get_subscription_selected_services(instance)
                acc_configured = bool(
                    (getattr(instance, "product_snapshot", None) or {}).get("accessories_configured")
                    or effective_raw_acc
                    or effective_raw_svc
                )
            try:
                normalized_accessories, accessories_total = normalize_emi_selected_accessories(
                    instance.product,
                    effective_raw_acc,
                )
                normalized_services, services_total = normalize_emi_selected_services(
                    instance.product,
                    effective_raw_svc,
                )
            except DjangoValidationError as exc:
                raise serializers.ValidationError(
                    exc.message_dict or {"accessories": exc.messages}
                )
            instance.total_amount = q2(Decimal(instance.product.base_price) + accessories_total + services_total)
            instance.monthly_amount = q2(
                instance.total_amount / Decimal(instance.tenure_months)
            )
            product_snapshot, pricing_snapshot = build_emi_bundle_snapshots(
                product=instance.product,
                tenure_months=instance.tenure_months,
                total_amount=instance.total_amount,
                monthly_amount=instance.monthly_amount,
                selected_accessories=normalized_accessories,
                selected_services=normalized_services,
                accessories_configured=acc_configured,
            )
            instance.product_snapshot = product_snapshot
            instance.pricing_snapshot = pricing_snapshot
        elif product_changed or tenure_changed:
            instance.total_amount = q2(Decimal(instance.product.base_price))
            instance.monthly_amount = q2(
                instance.total_amount / Decimal(instance.tenure_months)
            )

        try:
            instance.full_clean()
            instance.save()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(
                exc.message_dict or {"detail": exc.messages}
            )

        from deliveries.services.transport_finance_service import (
            subscription_transport_source_type,
            sync_transport_fare_for_source,
        )

        request = self.context.get("request")
        req_user = request.user if request and hasattr(request, "user") else None
        sync_transport_fare_for_source(
            source_type=subscription_transport_source_type(instance.plan_type),
            source_instance=instance,
            performed_by=req_user,
        )

        if instance.plan_type == PlanType.EMI and (
            product_changed or tenure_changed or accessories_changed
        ):
            instance.emis.all().delete()

            emi_amounts = build_emi_amounts(
                total_amount=instance.total_amount,
                tenure_months=instance.tenure_months,
            )

            emis_to_create = []
            for month_no, emi_amount in enumerate(emi_amounts, start=1):
                due_date = instance.start_date + relativedelta(months=month_no - 1)
                emis_to_create.append(
                    Emi(
                        subscription=instance,
                        month_no=month_no,
                        due_date=due_date,
                        amount=emi_amount,
                        status=EmiStatus.PENDING,
                    )
                )
            Emi.objects.bulk_create(emis_to_create)

        return instance


class SubscriptionAdminDetailSerializer(SubscriptionAdminSerializer):
    contract_items = serializers.SerializerMethodField()
    rent_profile = serializers.SerializerMethodField()
    lease_profile = serializers.SerializerMethodField()
    documents = serializers.SerializerMethodField()
    financial_summary = serializers.SerializerMethodField()
    reconciliation_flags = serializers.SerializerMethodField()
    winner_status = serializers.SerializerMethodField()
    winner_summary = serializers.SerializerMethodField()
    delivery_summary = serializers.SerializerMethodField()
    deliveries = serializers.SerializerMethodField()
    emis = serializers.SerializerMethodField()
    rent_lease_demands = serializers.SerializerMethodField()
    rent_lease_collections = serializers.SerializerMethodField()
    activation_readiness = serializers.SerializerMethodField()
    rent_lease_kpis = serializers.SerializerMethodField()
    contract_dates = serializers.SerializerMethodField()
    contract_terms_bundle = serializers.SerializerMethodField()
    customer_kyc_status = serializers.CharField(source="customer.kyc_status", read_only=True)
    customer_profile_photo_url = serializers.SerializerMethodField()
    customer_signature_url = serializers.SerializerMethodField()
    customer_signature_signed_at = serializers.SerializerMethodField()
    has_customer_signature = serializers.SerializerMethodField()
    customer_photo_id_proof = serializers.SerializerMethodField()

    class Meta(SubscriptionAdminSerializer.Meta):
        fields = SubscriptionAdminSerializer.Meta.fields + (
            "contract_items",
            "rent_profile",
            "lease_profile",
            "documents",
            "winner_status",
            "winner_summary",
            "financial_summary",
            "reconciliation_flags",
            "delivery_summary",
            "deliveries",
            "emis",
            "rent_lease_demands",
            "rent_lease_collections",
            "activation_readiness",
            "rent_lease_kpis",
            "contract_dates",
            "contract_terms_bundle",
            "customer_kyc_status",
            "customer_profile_photo_url",
            "customer_signature_url",
            "customer_signature_signed_at",
            "has_customer_signature",
            "customer_photo_id_proof",
        )
        read_only_fields = fields

    def _get_attachments(self, obj):
        cached = getattr(obj, "_resolved_identity_attachments", None)
        if cached is None:
            cached = resolve_contract_identity_attachments(obj)
            setattr(obj, "_resolved_identity_attachments", cached)
        return cached

    def get_customer_profile_photo_url(self, obj):
        return build_media_url(self._get_attachments(obj).get("photo_field"), self.context.get("request"))

    def get_customer_signature_url(self, obj):
        return build_media_url(self._get_attachments(obj).get("sig_field"), self.context.get("request"))

    def get_customer_signature_signed_at(self, obj):
        ts = self._get_attachments(obj).get("sig_timestamp")
        return ts.isoformat() if ts else None

    def get_has_customer_signature(self, obj) -> bool:
        return bool(self._get_attachments(obj).get("sig_field"))

    def get_customer_photo_id_proof(self, obj):
        attachments = self._get_attachments(obj)
        doc = attachments.get("id_proof_doc")
        if doc is None:
            return None
        source = attachments.get("id_proof_source")
        request = self.context.get("request")
        filename = (
            getattr(doc, "original_filename", None)
            or (doc.file.name.split("/")[-1] if getattr(doc, "file", None) else "")
        )
        download_url = (
            f"/api/v1/admin/customers/{obj.customer_id}/kyc-documents/{doc.id}/download/?inline=1"
            if source == "CUSTOMER_KYC" and obj.customer_id
            else build_media_url(getattr(doc, "file", None), request)
        )
        if source == "CUSTOMER_KYC" and request is not None:
            try:
                download_url = request.build_absolute_uri(download_url)
            except Exception:
                pass
        return {
            "id": doc.id,
            "source": source,
            "document_type": getattr(doc, "document_type", ""),
            "document_type_label": (
                doc.get_document_type_display()
                if hasattr(doc, "get_document_type_display")
                else str(getattr(doc, "document_type", ""))
            ),
            "category": getattr(doc, "category", "ID_PROOF"),
            "status": getattr(doc, "status", getattr(doc, "verification_status", "")),
            "original_filename": filename,
            "download_url": download_url,
        }

    def get_contract_items(self, obj):
        if obj.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return []
        items = obj.contract_items.exclude(status="CLOSED").select_related("product").all()
        return [
            {
                "id": it.id,
                "product": it.product_id,
                "product_id": it.product_id,
                "product_name": it.product.name,
                "product_code": it.product.product_code,
                "sku": getattr(it.product, "sku", ""),
                "category": getattr(it.product, "category", ""),
                "quantity": it.quantity,
                "unit_base_price": str(it.unit_base_price),
                "total_base_price": str(it.total_base_price),
                "monthly_yield_percent": str(it.monthly_yield_percent),
                "monthly_amount": str(it.monthly_amount),
                "overstay_daily_yield_percent": str(it.overstay_daily_yield_percent)
                if getattr(it, "overstay_daily_yield_percent", None) is not None
                else None,
                "security_deposit_percent": str(getattr(it, "security_deposit_percent", "20.00")),
                "security_deposit_amount": str(it.security_deposit_amount),
                "is_accessory": bool(getattr(it, "is_accessory", False)),
                "parent_item": getattr(it, "parent_item_id", None),
                "charge_mode": getattr(it, "charge_mode", "") or "",
                "status": getattr(it, "status", "ACTIVE"),
                "product_snapshot": it.product_snapshot,
            }
            for it in items
        ]

    def _snapshot(self, obj):
        cache_attr = "_subscription_financial_snapshot"
        snapshot = getattr(obj, cache_attr, None)
        if snapshot is None:
            snapshot = build_subscription_financial_snapshot(obj)
            setattr(obj, cache_attr, snapshot)
        return snapshot

    def get_emi_count(self, obj):
        return self._snapshot(obj)["emi_count_total"]

    def get_paid_emi_count(self, obj):
        return self._snapshot(obj)["emi_count_paid"]

    def get_pending_emi_count(self, obj):
        return self._snapshot(obj)["emi_count_pending"]

    def get_waived_emi_count(self, obj):
        return self._snapshot(obj)["emi_count_waived"]

    def get_winner_status(self, obj):
        return self._snapshot(obj)["winner_status"]

    def get_winner_summary(self, obj):
        return self._snapshot(obj)["winner_summary"]

    def get_financial_summary(self, obj):
        snapshot = self._snapshot(obj)
        return {
            "subscription_id": snapshot["subscription_id"],
            "total_amount": snapshot["total_amount"],
            "total_emi_amount": snapshot["total_emi_amount"],
            "emi_total": snapshot["emi_total"],
            "paid_amount": snapshot["paid_amount"],
            "waived_amount": snapshot["waived_amount"],
            "stored_waived_amount": snapshot["stored_waived_amount"],
            "waiver_ledger_amount": snapshot["waiver_ledger_amount"],
            "reversed_amount": snapshot["reversed_amount"],
            "pending_amount": snapshot["pending_amount"],
            "remaining_amount": snapshot["remaining_amount"],
            "outstanding_amount": snapshot["outstanding_amount"],
            "emi_count_total": snapshot["emi_count_total"],
            "emi_count_paid": snapshot["emi_count_paid"],
            "emi_count_waived": snapshot["emi_count_waived"],
            "emi_count_pending": snapshot["emi_count_pending"],
            "winner_status": snapshot["winner_status"],
            "winner_month": snapshot["winner_month"],
            "lucky_id": snapshot["lucky_id"],
            "lucky_number": snapshot["lucky_number"],
            "batch": snapshot["batch"],
            "partner": snapshot["partner"],
        }

    def _deposit_settlement(self, obj):
        from contracts.services.rent_lease_billing_service import build_deposit_settlement

        return build_deposit_settlement(obj)

    def get_contract_dates(self, obj):
        if obj.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return None
        from contracts.services.rent_lease_billing_service import get_contract_dates_snapshot

        return get_contract_dates_snapshot(obj)

    def get_contract_terms_bundle(self, obj):
        if obj.plan_type not in (PlanType.RENT, PlanType.LEASE):
            return None
        from contracts.services.rent_lease_contract_service import (
            build_rent_lease_contract_terms_bundle,
        )

        return build_rent_lease_contract_terms_bundle(obj)

    def get_rent_profile(self, obj):
        profile = getattr(obj, "rent_profile", None)
        if not profile:
            return None

        return {
            "security_deposit_percent": str(profile.security_deposit_percent),
            "monthly_yield_percent": str(profile.monthly_yield_percent),
            "collection_start_date": profile.collection_start_date.isoformat() if profile.collection_start_date else None,
            "security_deposit_date": profile.security_deposit_date.isoformat() if profile.security_deposit_date else None,
            "overstay_days_basis": int(profile.overstay_days_basis or 30),
            "security_deposit_amount": str(profile.security_deposit_amount),
            "refundable_security_deposit": str(profile.refundable_security_deposit),
            "return_condition_status": profile.return_condition_status,
            "deduction_amount": str(profile.deduction_amount),
            "refund_amount": str(profile.refund_amount),
            "refund_status": profile.refund_status,
            "return_inspection_notes": profile.return_inspection_notes,
            "handover_notes": profile.handover_notes,
            "contract_terms_snapshot": profile.contract_terms_snapshot,
            "deposit_settlement": self._deposit_settlement(obj),
            "created_at": profile.created_at,
            "updated_at": profile.updated_at,
        }

    def get_lease_profile(self, obj):
        profile = getattr(obj, "lease_profile", None)
        if not profile:
            return None

        return {
            "security_deposit_percent": str(profile.security_deposit_percent),
            "monthly_yield_percent": str(profile.monthly_yield_percent),
            "collection_start_date": profile.collection_start_date.isoformat() if profile.collection_start_date else None,
            "security_deposit_date": profile.security_deposit_date.isoformat() if profile.security_deposit_date else None,
            "overstay_days_basis": int(profile.overstay_days_basis or 30),
            "security_deposit_amount": str(profile.security_deposit_amount),
            "refundable_security_deposit": str(profile.refundable_security_deposit),
            "buyout_amount": str(profile.buyout_amount) if profile.buyout_amount is not None else None,
            "ownership_transfer_allowed": bool(profile.ownership_transfer_allowed),
            "return_condition_status": profile.return_condition_status,
            "deduction_amount": str(profile.deduction_amount),
            "refund_amount": str(profile.refund_amount),
            "refund_status": profile.refund_status,
            "return_inspection_notes": profile.return_inspection_notes,
            "handover_notes": profile.handover_notes,
            "contract_terms_snapshot": profile.contract_terms_snapshot,
            "deposit_settlement": self._deposit_settlement(obj),
            "created_at": profile.created_at,
            "updated_at": profile.updated_at,
        }

    def get_documents(self, obj):
        request = self.context.get("request")
        queryset = getattr(obj, "documents", None)
        if queryset is None:
            docs = (
                SubscriptionDocument.objects.filter(subscription=obj)
                .select_related("uploaded_by")
                .order_by("-created_at", "-id")
            )
        else:
            docs = list(queryset.all().select_related("uploaded_by").order_by("-created_at", "-id"))

        def file_url(doc: SubscriptionDocument) -> str | None:
            try:
                return serialize_media_url(request, doc.file)
            except Exception:
                return None

        return [
            {
                "id": doc.id,
                "document_type": doc.document_type,
                "verification_status": doc.verification_status,
                "notes": doc.notes,
                "file_url": file_url(doc),
                "uploaded_by_username": getattr(getattr(doc, "uploaded_by", None), "username", None),
                "created_at": doc.created_at,
                "updated_at": doc.updated_at,
            }
            for doc in docs
        ]

    def get_reconciliation_flags(self, obj):
        snapshot = self._snapshot(obj)
        return {
            "is_financially_consistent": snapshot["is_financially_consistent"],
            "pending_matches_remaining": snapshot["pending_matches_remaining"],
            "has_reversal_history": snapshot["has_reversal_history"],
            "has_waiver_history": snapshot["has_waiver_history"],
            "warnings": snapshot["warnings"],
        }

    def get_emis(self, obj):
        return self._snapshot(obj)["emis"]

    def get_rent_lease_demands(self, obj):
        if obj.plan_type not in ("RENT", "LEASE"):
            return []
        from subscriptions.models import RentLeaseBillingDemand, RentLeaseDemandType
        from django.db.models import Case, When, Value, IntegerField
        demands = RentLeaseBillingDemand.objects.filter(subscription=obj).annotate(
            type_order=Case(
                When(demand_type=RentLeaseDemandType.SECURITY_DEPOSIT, then=Value(0)),
                default=Value(1),
                output_field=IntegerField(),
            )
        ).order_by("due_date", "type_order", "id")
        return [
            {
                "id": demand.id,
                "demand_type": demand.demand_type,
                "due_date": demand.due_date.isoformat() if demand.due_date else None,
                "amount": str(demand.amount),
                "status": demand.status,
                "paid_amount": str(demand.collected_amount),
            }
            for demand in demands
        ]

    def get_rent_lease_kpis(self, obj):
        if obj.plan_type not in ("RENT", "LEASE"):
            return None
        from decimal import Decimal
        from subscriptions.models import RentLeaseBillingDemand, RentLeaseDemandType
        from contracts.services.contract_activation_readiness_service import get_subscription_deposit_summary

        demands = list(RentLeaseBillingDemand.objects.filter(subscription=obj))
        deposit_rows = [row for row in demands if row.demand_type == RentLeaseDemandType.SECURITY_DEPOSIT]
        monthly_rows = [row for row in demands if row.demand_type != RentLeaseDemandType.SECURITY_DEPOSIT]
        amount = lambda rows, field: sum((getattr(row, field, Decimal("0.00")) or Decimal("0.00") for row in rows), Decimal("0.00"))
        deposit_summary = get_subscription_deposit_summary(obj)
        deposit_due = Decimal(str(deposit_summary.get("security_deposit_amount", "0.00")))
        deposit_paid = Decimal(str(deposit_summary.get("security_deposit_paid", "0.00")))
        rent_due = amount(monthly_rows, "amount")
        rent_paid = amount(monthly_rows, "collected_amount")
        if rent_due <= Decimal("0.00"):
            items = obj.contract_items.exclude(status="CLOSED")
            rent_due = sum((getattr(item, "monthly_amount", Decimal("0.00")) or Decimal("0.00") for item in items), Decimal("0.00")) * max(int(obj.tenure_months or 0), 1)
        return {
            "deposit_due": str(deposit_due),
            "deposit_paid": str(deposit_paid),
            "deposit_pending": str(max(deposit_due - deposit_paid, Decimal("0.00"))),
            "deposit_held": str(amount(deposit_rows, "held_amount") or deposit_paid),
            "deposit_deducted": str(amount(deposit_rows, "deducted_amount")),
            "deposit_refundable": str(deposit_summary.get("refundable_security_deposit", "0.00")),
            "rent_due": str(rent_due),
            "rent_paid": str(rent_paid),
            "rent_outstanding": str(max(rent_due - rent_paid, Decimal("0.00"))),
            "demand_count": len(monthly_rows),
            "paid_demand_count": sum(1 for row in monthly_rows if row.status == "PAID"),
            "pending_demand_count": sum(1 for row in monthly_rows if row.status not in {"PAID", "CANCELLED"}),
            "deposit_status": deposit_summary.get("deposit_status", "PENDING"),
        }

    def get_rent_lease_collections(self, obj):
        """Rent/lease money received: monthly collections + deposit receipts/refunds.

        Rent/lease never creates Payment rows (those are Advance EMI only), so the
        detail page's payment panel needs these source rows to show anything.
        """
        if obj.plan_type not in ("RENT", "LEASE"):
            return []
        # Shared with the admin receipt register so both show identical rows.
        from contracts.services.rent_lease_receipt_register_service import build_rent_lease_receipt_rows

        return build_rent_lease_receipt_rows(subscription_ids=[obj.id])

    def get_delivery_summary(self, obj):
        return build_subscription_delivery_summary(obj)

    def get_deliveries(self, obj):
        deliveries = getattr(obj, "_prefetched_objects_cache", {}).get("deliveries")
        if deliveries is not None:
            return AdminSubscriptionDeliveryReadSerializer(deliveries, many=True).data
        return build_subscription_delivery_history(obj)

    def get_activation_readiness(self, obj):
        """P9D — Read-only activation/handover readiness surfacing.

        Calls evaluate_contract_activation_readiness() which only reads state;
        it never creates Payment, ReceiptDocument, JournalEntry, MoneyMovement,
        StockLedger, ReconciliationItem, Commission, or Payout records.
        Accounting bridge status is always labelled advisory here.
        """
        _SEVERITY = {
            "KYC_NOT_VERIFIED": "HIGH",
            "ID_PROOF_MISSING": "HIGH",
            "ADDRESS_PROOF_MISSING": "HIGH",
            "SIGNED_CONTRACT_MISSING": "HIGH",
            "DEPOSIT_RECEIPT_MISSING": "HIGH",
            "CONDITION_PROOF_MISSING": "MEDIUM",
            "SIGNED_CONTRACT_REJECTED": "HIGH",
            "SIGNED_CONTRACT_EXPIRED": "MEDIUM",
            "DEPOSIT_RECEIPT_REJECTED": "HIGH",
            "DEPOSIT_RECEIPT_EXPIRED": "MEDIUM",
            "CONDITION_PROOF_REJECTED": "MEDIUM",
            "CONTRACT_DATA_INCOMPLETE": "HIGH",
            "EMI_SCHEDULE_NOT_READY": "HIGH",
            "DEPOSIT_NOT_FULLY_COLLECTED": "HIGH",
            "CONTRACT_STATUS_NOT_DELIVERABLE": "MEDIUM",
            "STOCK_UNAVAILABLE": "MEDIUM",
        }
        _CATEGORIES = {
            "KYC_NOT_VERIFIED": "KYC_PROFILE",
            "ID_PROOF_MISSING": "KYC_PROFILE",
            "ADDRESS_PROOF_MISSING": "KYC_PROFILE",
            "SIGNED_CONTRACT_MISSING": "CONTRACT_DATA",
            "SIGNED_CONTRACT_REJECTED": "CONTRACT_DATA",
            "SIGNED_CONTRACT_EXPIRED": "CONTRACT_DATA",
            "DEPOSIT_RECEIPT_MISSING": "PAYMENT_DEPOSIT",
            "DEPOSIT_RECEIPT_REJECTED": "PAYMENT_DEPOSIT",
            "DEPOSIT_RECEIPT_EXPIRED": "PAYMENT_DEPOSIT",
            "CONDITION_PROOF_MISSING": "DELIVERY",
            "CONDITION_PROOF_REJECTED": "DELIVERY",
            "CONTRACT_DATA_INCOMPLETE": "CONTRACT_DATA",
            "EMI_SCHEDULE_NOT_READY": "EMI_SCHEDULE",
            "DEPOSIT_NOT_FULLY_COLLECTED": "PAYMENT_DEPOSIT",
            "CONTRACT_STATUS_NOT_DELIVERABLE": "DELIVERY",
            "STOCK_UNAVAILABLE": "INVENTORY_STOCK",
        }
        _MESSAGES = {
            "KYC_NOT_VERIFIED": "Customer KYC must be verified before asset handover.",
            "ID_PROOF_MISSING": "Customer identity proof document is required.",
            "ADDRESS_PROOF_MISSING": "Customer address proof document is required.",
            "SIGNED_CONTRACT_MISSING": "Signed contract or scheme consent document is required.",
            "SIGNED_CONTRACT_REJECTED": "Signed contract document has been rejected — re-upload required.",
            "SIGNED_CONTRACT_EXPIRED": "Signed contract document is expired — re-upload required.",
            "DEPOSIT_RECEIPT_MISSING": "Security deposit receipt (collected) is required.",
            "DEPOSIT_RECEIPT_REJECTED": "Security deposit receipt has been rejected — re-upload required.",
            "DEPOSIT_RECEIPT_EXPIRED": "Security deposit receipt is expired — re-upload required.",
            "CONDITION_PROOF_MISSING": "Asset condition proof at handover is required for lease contracts.",
            "CONDITION_PROOF_REJECTED": "Asset condition proof document has been rejected.",
            "CONTRACT_DATA_INCOMPLETE": "Contract data is incomplete — customer, product, tenure, or amounts are missing.",
            "EMI_SCHEDULE_NOT_READY": "EMI schedule is not ready — row count or total does not match contract.",
            "DEPOSIT_NOT_FULLY_COLLECTED": "Security deposit is not fully collected. Deposit readiness is separate from monthly demand readiness.",
            "CONTRACT_STATUS_NOT_DELIVERABLE": "Contract status does not allow delivery.",
            "STOCK_UNAVAILABLE": "Insufficient stock available for delivery.",
        }

        def _blocker_row(code: str) -> dict:
            return {
                "code": code,
                "category": _CATEGORIES.get(code, "GENERAL"),
                "severity": _SEVERITY.get(code, "MEDIUM"),
                "message": _MESSAGES.get(code, f"{code.replace('_', ' ').title()}."),
            }

        try:
            from contracts.services.contract_activation_readiness_service import (
                evaluate_contract_activation_readiness,
            )
            data = evaluate_contract_activation_readiness(obj)
        except Exception:
            return None

        categories_raw = data.get("readiness_categories", {})
        categories_out = {}
        for key, cat in categories_raw.items():
            categories_out[key] = {
                "required": cat["required"],
                "ready": cat["ready"],
                "advisory": key == "accounting_bridge",
                "blocker_codes": cat["blocker_codes"],
                "details": cat.get("details", {}),
            }

        advisory_warnings = []
        acc = categories_raw.get("accounting_bridge", {})
        if acc.get("applicable", True) and (acc.get("blocker_codes") or acc.get("status") == "DEFERRED_TO_ACCOUNTING_SETUP"):
            advisory_warnings.append(
                "Accounting bridge status is advisory here — Accounting & Reconciliation owns posting evidence."
            )

        plan_type = data.get("plan_type", "")
        plan_notes = []
        if plan_type in {"RENT", "LEASE"}:
            plan_notes.append("Rent/Lease has no Lucky ID requirement.")
            plan_notes.append("Deposit readiness is separate from monthly demand readiness.")
        if plan_type == "EMI":
            plan_notes.append("Winner waiver means future EMI waiver only.")

        return {
            "readiness_status": "READY" if data["can_activate"] else "BLOCKED",
            "can_activate": data["can_activate"],
            "can_deliver": data["can_handover"],
            "activation_blockers": [_blocker_row(c) for c in data.get("activation_blocker_codes", [])],
            "handover_blockers": [_blocker_row(c) for c in data.get("handover_blocker_codes", [])],
            "readiness_categories": categories_out,
            "advisory_warnings": advisory_warnings,
            "plan_notes": plan_notes,
            "is_direct_sale": data.get("is_direct_sale", False),
            "plan_type": plan_type,
            "kyc_verified": data.get("kyc_verified"),
            "kyc_gating_enabled": data.get("kyc_gating_enabled"),
            "read_only_notice": (
                "Read-only readiness evaluation. "
                "No payment, receipt, journal, stock movement, or reconciliation record "
                "is created from this panel."
            ),
        }


class PartnerAdminSerializer(serializers.ModelSerializer):
    referred_customers = serializers.SerializerMethodField()
    active_subscriptions = serializers.SerializerMethodField()
    total_commission = serializers.SerializerMethodField()
    name = serializers.SerializerMethodField()
    address = serializers.SerializerMethodField()
    gstin = serializers.SerializerMethodField()
    pan = serializers.SerializerMethodField()
    profile_photo_url = serializers.SerializerMethodField()
    signature_url = serializers.SerializerMethodField()
    signature_updated_at = serializers.SerializerMethodField()
    party_id = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = (
            "id",
            "username",
            "name",
            "email",
            "phone",
            "address",
            "gstin",
            "pan",
            "is_active",
            "profile_photo_url",
            "signature_url",
            "signature_updated_at",
            "party_id",
            "referred_customers",
            "active_subscriptions",
            "total_commission",
        )

    def _partner_profile(self, obj):
        return ensure_partner_profile(obj)

    def get_name(self, obj):
        profile = self._partner_profile(obj)
        return (getattr(profile, "name", "") or "").strip() or (obj.get_full_name() or "").strip() or obj.username

    def get_address(self, obj):
        profile = self._partner_profile(obj)
        return getattr(profile, "address", "") or ""

    def get_gstin(self, obj):
        profile = self._partner_profile(obj)
        return getattr(profile, "gstin", "") or ""

    def get_pan(self, obj):
        profile = self._partner_profile(obj)
        return getattr(profile, "pan", "") or ""

    def get_profile_photo_url(self, obj):
        profile = self._partner_profile(obj)
        return build_media_url(getattr(profile, "profile_photo", None), self.context.get("request"))

    def get_signature_url(self, obj):
        profile = self._partner_profile(obj)
        return build_media_url(getattr(profile, "signature", None), self.context.get("request"))

    def get_signature_updated_at(self, obj):
        profile = self._partner_profile(obj)
        ts = getattr(profile, "signature_updated_at", None)
        return ts.isoformat() if ts else None

    def get_party_id(self, obj):
        party = sync_party_for_partner(obj)
        return getattr(party, "id", None)

    def get_referred_customers(self, obj):
        return (
            Subscription.objects.filter(partner=obj)
            .values("customer")
            .distinct()
            .count()
        )

    def get_active_subscriptions(self, obj):
        return Subscription.objects.filter(
            partner=obj,
            status=SubscriptionStatus.ACTIVE,
        ).count()

    def get_total_commission(self, obj):
        return (
            Commission.objects.filter(partner=obj)
            .exclude(status=CommissionStatus.REVERSED)
            .aggregate(
                total=Sum("commission_amount")
            )["total"]
            or MONEY_ZERO
        )

    def validate(self, attrs):
        if self.instance and self.instance.role != UserRole.PARTNER:
            raise serializers.ValidationError(
                "Only partner users can be represented here."
            )
            
        if self.instance and attrs.get("is_active") is False and self.instance.is_active:
            from subscriptions.models import AuditLog
            has_logs = AuditLog.objects.filter(
                models.Q(performed_by=self.instance) | 
                models.Q(object_id=str(self.instance.id), model_name='User')
            ).exists()
            if has_logs:
                raise serializers.ValidationError(
                    {"is_active": "Cannot deactivate account with existing audit logs."}
                )
        return attrs


class ProductRelationshipSerializer(serializers.ModelSerializer):
    related_product_name = serializers.SerializerMethodField()
    related_product_thumbnail_url = serializers.SerializerMethodField()
    related_product_attributes = serializers.SerializerMethodField()
    related_product_code = serializers.CharField(source="related_product.product_code", read_only=True)
    related_product_item_type = serializers.CharField(source="related_product.item_type", read_only=True)
    related_product_category = serializers.CharField(source="related_product.category", read_only=True)
    related_product_subcategory = serializers.CharField(source="related_product.subcategory", read_only=True)
    related_product_base_price = serializers.CharField(source="related_product.base_price", read_only=True)
    related_product_unit_cost = serializers.SerializerMethodField()
    related_product_total_cost = serializers.SerializerMethodField()
    related_product_stock_qty = serializers.SerializerMethodField()
    related_product_stock_status = serializers.SerializerMethodField()

    parent_variant = serializers.PrimaryKeyRelatedField(
        queryset=ProductVariant.objects.all(),
        required=False,
        allow_null=True,
        default=None
    )
    parent_variant_name = serializers.CharField(source="parent_variant.variant_name", read_only=True)
    
    related_variant = serializers.PrimaryKeyRelatedField(
        queryset=ProductVariant.objects.all(),
        required=False,
        allow_null=True,
        default=None
    )
    related_variant_name = serializers.CharField(source="related_variant.variant_name", read_only=True)
    sourcing_vendor_name = serializers.CharField(source="sourcing_vendor.name", read_only=True)
    sourcing_type_display = serializers.CharField(source="get_sourcing_type_display", read_only=True)
    isolation_mode_display = serializers.CharField(source="get_isolation_mode_display", read_only=True)
    is_supplied_with_parent = serializers.SerializerMethodField()
    
    parent_variant_sku = serializers.CharField(required=False, allow_null=True)
    related_variant_sku = serializers.CharField(required=False, allow_null=True)

    class Meta:
        model = ProductRelationship
        fields = [
            "id",
            "product",
            "parent_variant",
            "parent_variant_sku",
            "parent_variant_name",
            "related_product",
            "related_variant",
            "related_variant_sku",
            "related_variant_name",
            "related_product_name",
            "related_product_thumbnail_url",
            "related_product_attributes",
            "related_product_code",
            "related_product_item_type",
            "related_product_category",
            "related_product_subcategory",
            "related_product_base_price",
            "related_product_unit_cost",
            "related_product_total_cost",
            "related_product_stock_qty",
            "related_product_stock_status",
            "relationship_type",
            "quantity",
            "is_price_included_in_parent",
            "charge_mode",
            "sale_price",
            "sourcing_type",
            "sourcing_type_display",
            "sourcing_vendor",
            "sourcing_vendor_name",
            "is_supplied_with_parent",
            "isolation_mode",
            "isolation_mode_display",
            "notes",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "related_product_base_price",
            "related_product_unit_cost",
            "related_product_total_cost",
            "related_product_stock_qty",
            "related_product_stock_status",
            "sourcing_vendor_name",
            "sourcing_type_display",
            "is_supplied_with_parent",
            "created_at",
            "updated_at",
        ]

    def get_related_product_name(self, obj):
        rel = getattr(obj, "related_product", None)
        return resolve_operational_product_display_name(rel) if rel else ""

    def get_related_product_thumbnail_url(self, obj):
        rel = getattr(obj, "related_product", None)
        return resolve_operational_product_image_url(rel, request=self.context.get("request")) if rel else None

    def get_related_product_attributes(self, obj):
        rel = getattr(obj, "related_product", None)
        return resolve_operational_product_attributes(rel) if rel else {}

    def get_is_supplied_with_parent(self, obj):
        return (getattr(obj, "sourcing_type", "") or "SUPPLIED_WITH_PARENT") == "SUPPLIED_WITH_PARENT"

    def get_related_product_unit_cost(self, obj):
        try:
            inv = getattr(obj.related_product, "inventory_profile", None)
            if inv:
                from decimal import Decimal
                cost = inv.purchase_unit_cost or inv.standard_unit_cost or Decimal("0.00")
                return f"{cost:.2f}"
        except Exception:
            pass
        return "0.00"

    def get_related_product_total_cost(self, obj):
        try:
            inv = getattr(obj.related_product, "inventory_profile", None)
            if inv:
                from decimal import Decimal
                cost = inv.purchase_unit_cost or inv.standard_unit_cost or Decimal("0.00")
                qty = obj.quantity or Decimal("1.00")
                return f"{(cost * qty):.2f}"
        except Exception:
            pass
        return "0.00"

    def get_related_product_stock_qty(self, obj):
        try:
            inv = getattr(obj.related_product, "inventory_profile", None)
            if inv:
                return f"{inv.current_stock_quantity():.3f}"
        except Exception:
            pass
        return "0.000"

    def get_related_product_stock_status(self, obj):
        try:
            inv = getattr(obj.related_product, "inventory_profile", None)
            if inv:
                from decimal import Decimal
                qty = inv.current_stock_quantity()
                threshold = inv.reorder_level_qty or Decimal("0.000")
                if qty <= Decimal("0.000"):
                    return "OUT_OF_STOCK"
                if threshold > Decimal("0.000") and qty <= threshold:
                    return "LOW_STOCK"
                return "IN_STOCK"
        except Exception:
            pass
        return "UNKNOWN"

    def validate(self, data):
        product = data.get("product") or (self.instance.product if self.instance else None)
        related_product = data.get("related_product")

        if not product or not related_product:
            raise serializers.ValidationError("Product and related product are required.")

        if product.id == related_product.id:
            raise serializers.ValidationError("A product cannot be related to itself.")

        parent_variant = data.get("parent_variant")
        if parent_variant and parent_variant.product_id != product.id:
            raise serializers.ValidationError("The selected parent variant does not belong to the base product.")

        related_variant = data.get("related_variant")
        if related_variant and related_variant.product_id != related_product.id:
            raise serializers.ValidationError("The selected related variant does not belong to the related product.")

        return data


class ProductSearchSerializer(serializers.ModelSerializer):
    name = serializers.SerializerMethodField()
    full_name = serializers.SerializerMethodField()
    thumbnail_url = serializers.SerializerMethodField()
    image_url = serializers.SerializerMethodField()
    attributes = serializers.SerializerMethodField()

    class Meta:
        model = Product
        fields = [
            "id",
            "product_code",
            "sku",
            "name",
            "full_name",
            "thumbnail_url",
            "image_url",
            "attributes",
            "category",
            "subcategory",
            "item_type",
            "stock_type",
            "base_price",
        ]

    def get_name(self, obj):
        return resolve_operational_product_display_name(obj) or getattr(obj, "name", "")

    def get_full_name(self, obj):
        return self.get_name(obj)

    def get_thumbnail_url(self, obj):
        return resolve_operational_product_image_url(obj, request=self.context.get("request"))

    def get_image_url(self, obj):
        return self.get_thumbnail_url(obj)

    def get_attributes(self, obj):
        return resolve_operational_product_attributes(obj)
