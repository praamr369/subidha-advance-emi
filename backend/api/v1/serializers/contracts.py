from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from accounts.models import User
from subscriptions.models import (
    ContractReturnConditionStatus,
    Customer,
    DocumentVerificationStatus,
    MONEY_ZERO,
    Product,
    Subscription,
    SubscriptionDocumentType,
)


class ContractItemInputSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.filter(is_active=True).exclude(
            inventory_profile__stock_item_type="RAW_MATERIAL"
        )
    )
    quantity = serializers.IntegerField(min_value=1, default=1)
    unit_base_price = serializers.DecimalField(max_digits=12, decimal_places=2, required=False)
    monthly_yield_percent = serializers.DecimalField(max_digits=5, decimal_places=2, required=False)
    overstay_daily_yield_percent = serializers.DecimalField(
        max_digits=6, decimal_places=4, required=False, allow_null=True
    )
    security_deposit_percent = serializers.DecimalField(max_digits=5, decimal_places=2, required=False)
    security_deposit_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False)
    is_accessory = serializers.BooleanField(required=False, default=False)
    parent_item_index = serializers.IntegerField(required=False, allow_null=True, min_value=0)
    charge_mode = serializers.ChoiceField(
        choices=["FREE", "CHARGEABLE", ""],
        required=False,
        default="",
        allow_blank=True,
    )

    def validate(self, attrs):
        attrs = super().validate(attrs)
        prod = attrs.get("product")
        is_acc = bool(attrs.get("is_accessory"))
        inv = getattr(prod, "inventory_profile", None) if prod else None
        stock_type = (getattr(inv, "stock_item_type", None) or getattr(prod, "item_type", None) or "").strip().upper()
        item_type = (getattr(prod, "item_type", None) or "").strip().upper()
        if not is_acc and (stock_type in ("RAW_MATERIAL", "ACCESSORY", "SERVICE") or item_type in ("RAW_MATERIAL", "ACCESSORY", "SERVICE")):
            raise serializers.ValidationError(
                {"product": f"'{getattr(prod, 'name', prod)}' is an accessory/raw material and must be attached as an accessory of a main product."}
            )
        return attrs


class AdminRentContractCreateSerializer(serializers.Serializer):
    customer = serializers.PrimaryKeyRelatedField(queryset=Customer.objects.all())
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.filter(is_active=True)
        .exclude(inventory_profile__stock_item_type__in=["RAW_MATERIAL", "ACCESSORY", "SERVICE"])
        .exclude(item_type__in=["RAW_MATERIAL", "ACCESSORY", "SERVICE"]),
        required=False,
        allow_null=True,
    )
    items = ContractItemInputSerializer(many=True, required=False)
    services = serializers.ListField(child=serializers.DictField(), required=False)
    tenure_months = serializers.IntegerField(min_value=1)
    start_date = serializers.DateField(required=False)
    collection_start_date = serializers.DateField(required=False, allow_null=True)
    handover_date = serializers.DateField(required=False, allow_null=True)
    expected_return_date = serializers.DateField(required=False, allow_null=True)
    overstay_days_basis = serializers.IntegerField(min_value=1, max_value=31, required=False, default=30)
    security_deposit_percent = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, default="20.00")
    monthly_yield_percent = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, default="5.00")
    handover_notes = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    contract_terms_snapshot = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    # Additive: when true the contract is created as DRAFT (KYC gate not applied).
    save_as_draft = serializers.BooleanField(required=False, default=False)
    # Additive: deposit payment terms (full upfront or part payment with 20-30 day buffer)
    deposit_payment_option = serializers.ChoiceField(
        choices=["FULL", "PARTIAL"],
        default="FULL",
        required=False,
    )
    deposit_buffer_days = serializers.IntegerField(
        min_value=0,
        max_value=90,
        default=30,
        required=False,
    )
    deposit_due_date = serializers.DateField(
        required=False,
        allow_null=True,
    )
    initial_deposit_payment = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        allow_null=True,
    )
    deposit_finance_account_id = serializers.IntegerField(
        required=False,
        allow_null=True,
    )
    deposit_payment_method = serializers.CharField(
        required=False,
        default="CASH",
    )
    deposit_reference_no = serializers.CharField(
        required=False,
        allow_blank=True,
        default="",
    )
    van_number = serializers.CharField(required=False, allow_blank=True, default="", max_length=64)
    transport_boy_name = serializers.CharField(required=False, allow_blank=True, default="", max_length=120)
    transport_boy_phone = serializers.CharField(required=False, allow_blank=True, default="", max_length=30)
    van_fare = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, default=Decimal("0.00"))
    transport_notes = serializers.CharField(required=False, allow_blank=True, default="")

    def validate_start_date(self, value):
        return value or timezone.localdate()

    def validate_security_deposit_percent(self, value):
        if value < Decimal("0.00") or value > Decimal("100.00"):
            raise serializers.ValidationError("Security deposit percent must be between 0 and 100.")
        return value

    def validate(self, attrs):
        if not attrs.get("items") and not attrs.get("product"):
            raise serializers.ValidationError({"product": "Either product or items list must be provided."})
        handover = attrs.get("handover_date")
        expected = attrs.get("expected_return_date")
        if handover and expected and expected < handover:
            raise serializers.ValidationError(
                {"expected_return_date": "Expected return / contract end date cannot be earlier than handover date."}
            )
        return attrs


class AdminLeaseContractCreateSerializer(serializers.Serializer):
    customer = serializers.PrimaryKeyRelatedField(queryset=Customer.objects.all())
    product = serializers.PrimaryKeyRelatedField(
        queryset=Product.objects.filter(is_active=True)
        .exclude(inventory_profile__stock_item_type__in=["RAW_MATERIAL", "ACCESSORY", "SERVICE"])
        .exclude(item_type__in=["RAW_MATERIAL", "ACCESSORY", "SERVICE"]),
        required=False,
        allow_null=True,
    )
    items = ContractItemInputSerializer(many=True, required=False)
    services = serializers.ListField(child=serializers.DictField(), required=False)
    tenure_months = serializers.IntegerField(min_value=1)
    start_date = serializers.DateField(required=False)
    collection_start_date = serializers.DateField(required=False, allow_null=True)
    handover_date = serializers.DateField(required=False, allow_null=True)
    expected_return_date = serializers.DateField(required=False, allow_null=True)
    overstay_days_basis = serializers.IntegerField(min_value=1, max_value=31, required=False, default=30)
    security_deposit_percent = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, default="20.00")
    monthly_yield_percent = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, default="5.00")
    buyout_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    ownership_transfer_allowed = serializers.BooleanField(required=False, default=False)
    handover_notes = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    contract_terms_snapshot = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    # Additive: when true the contract is created as DRAFT (KYC gate not applied).
    save_as_draft = serializers.BooleanField(required=False, default=False)
    # Additive: deposit payment terms (full upfront or part payment with 20-30 day buffer)
    deposit_payment_option = serializers.ChoiceField(
        choices=["FULL", "PARTIAL"],
        default="FULL",
        required=False,
    )
    deposit_buffer_days = serializers.IntegerField(
        min_value=0,
        max_value=90,
        default=30,
        required=False,
    )
    deposit_due_date = serializers.DateField(
        required=False,
        allow_null=True,
    )
    initial_deposit_payment = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        allow_null=True,
    )
    deposit_finance_account_id = serializers.IntegerField(
        required=False,
        allow_null=True,
    )
    deposit_payment_method = serializers.CharField(
        required=False,
        default="CASH",
    )
    deposit_reference_no = serializers.CharField(
        required=False,
        allow_blank=True,
        default="",
    )
    van_number = serializers.CharField(required=False, allow_blank=True, default="", max_length=64)
    transport_boy_name = serializers.CharField(required=False, allow_blank=True, default="", max_length=120)
    transport_boy_phone = serializers.CharField(required=False, allow_blank=True, default="", max_length=30)
    van_fare = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, default=Decimal("0.00"))
    transport_notes = serializers.CharField(required=False, allow_blank=True, default="")

    def validate_start_date(self, value):
        return value or timezone.localdate()

    def validate_security_deposit_percent(self, value):
        if value < Decimal("0.00") or value > Decimal("100.00"):
            raise serializers.ValidationError("Security deposit percent must be between 0 and 100.")
        return value

    def validate_buyout_amount(self, value):
        if value is None:
            return None
        if value < MONEY_ZERO:
            raise serializers.ValidationError("Buyout amount cannot be negative.")
        return value

    def validate(self, attrs):
        if not attrs.get("items") and not attrs.get("product"):
            raise serializers.ValidationError({"product": "Either product or items list must be provided."})
        handover = attrs.get("handover_date")
        expected = attrs.get("expected_return_date")
        if handover and expected and expected < handover:
            raise serializers.ValidationError(
                {"expected_return_date": "Expected return / contract end date cannot be earlier than handover date."}
            )
        return attrs


class SubscriptionDocumentUploadSerializer(serializers.Serializer):
    document_type = serializers.ChoiceField(choices=SubscriptionDocumentType.choices)
    file = serializers.FileField()
    notes = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    verification_status = serializers.ChoiceField(
        choices=DocumentVerificationStatus.choices,
        required=False,
        default=DocumentVerificationStatus.PENDING,
    )

    def validate(self, attrs):
        subscription: Subscription = self.context["subscription"]
        document_type = attrs["document_type"]

        if subscription.plan_type not in ("EMI", "RENT", "LEASE"):
            raise serializers.ValidationError(
                {"subscription": "Document uploads are supported only for EMI, RENT, or LEASE contracts."}
            )

        if subscription.plan_type != "RENT" and document_type == "RENT_CONTRACT_PDF":
            raise serializers.ValidationError({"document_type": "RENT contract PDF not valid for this plan type."})

        if subscription.plan_type != "LEASE" and document_type == "LEASE_CONTRACT_PDF":
            raise serializers.ValidationError({"document_type": "LEASE contract PDF not valid for this plan type."})

        return attrs


class ContractReturnAssessmentSerializer(serializers.Serializer):
    return_condition_status = serializers.ChoiceField(choices=ContractReturnConditionStatus.choices)
    deduction_amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    notes = serializers.CharField(required=False, allow_blank=True, allow_null=True)

    def validate_deduction_amount(self, value):
        if value < MONEY_ZERO:
            raise serializers.ValidationError("Deduction amount cannot be negative.")
        return value

