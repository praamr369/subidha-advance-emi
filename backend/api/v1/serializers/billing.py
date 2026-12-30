from __future__ import annotations

from decimal import Decimal

from django.db.models import Q, Sum
from rest_framework import serializers

from accounting.models import DocumentSequence, FinanceAccount
from accounting.services.payment_reference_guard import (
    extract_collection_method_from_notes,
    extract_collection_reference_from_notes,
    is_online_payment_channel,
    normalize_payment_method,
    require_online_utr_reference,
)
from accounting.services.non_gst_document_service import build_non_gst_snapshot
from accounting.services.tax_guard_service import (
    TaxComplianceError,
    assert_gst_invoice_allowed,
    current_tax_mode,
)
from accounting.services.tax_profile_service import build_product_tax_snapshot, build_tax_profile_snapshot
from billing.models import (
    B2BBuyerType,
    B2BTransactionKind,
    B2BVendorSale,
    B2BVendorSaleLine,
    B2BVendorSalePayment,
    B2BVendorSalePaymentKind,
    B2BVendorSaleStatus,
    BillingCreditNote,
    BillingCreditNoteLine,
    BillingDebitNote,
    BillingDebitNoteLine,
    BillingDocumentStatus,
    BillingInvoice,
    BillingInvoiceLine,
    BillingInstallmentMirror,
    BillingProfile,
    BillingSyncEvent,
    DirectSale,
    DirectSaleLine,
    ReceiptDocument,
)
from billing.services.billing_sync_service import sync_subscription_billing_profile
from billing.services.direct_sale_delivery_bridge_service import (
    direct_sale_delivery_phase,
    get_direct_sale_delivery_case,
)
from billing.services.direct_sale_operational_state import get_direct_sale_operational_state
from billing.services.invoice_delivery_service import get_invoice_delivery_readiness
from core.services.operational_visibility import is_direct_sale_customer_active
from products_pim.serializers import (
    resolve_operational_product_attributes,
    resolve_operational_product_display_name,
    resolve_operational_product_image_url,
)
from billing.services.billing_service import (
    _ensure_credit_sequence,
    _ensure_debit_sequence,
    _ensure_invoice_sequence,
    create_manual_receipt,
    create_direct_sale,
    update_direct_sale,
)
from inventory.models import PurchaseNeed, PurchaseNeedStatus
from accounts.services.password_reset_service import (
    PasswordResetServiceError,
    create_password_reset_request,
)
from customers.services.customer_service import find_or_create_customer


def _money(value) -> Decimal:
    return Decimal(str(value or "0.00")).quantize(Decimal("0.01"))


def _receipt_totals(queryset) -> tuple[Decimal, Decimal]:
    active_total = _money(queryset.filter(status=BillingDocumentStatus.POSTED).aggregate(total=Sum("amount"))["total"])
    void_total = _money(queryset.filter(status=BillingDocumentStatus.VOID).aggregate(total=Sum("amount"))["total"])
    return active_total, void_total


def _receipt_status_label(*, active_total: Decimal, void_total: Decimal) -> str:
    states: list[str] = []
    if active_total > Decimal("0.00"):
        states.append("POSTED")
    if void_total > Decimal("0.00"):
        states.append("VOID")
    return " / ".join(states) or "NONE"


def _resolve_document_payment_info(obj, *, is_invoice: bool) -> tuple[str, str]:
    receipts = list(
        obj.receipts.filter(status=BillingDocumentStatus.POSTED)
        .select_related("finance_account")
        .order_by("id")
    )
    if receipts:
        refs: list[str] = []
        methods: list[str] = []
        for receipt in receipts:
            ref = extract_collection_reference_from_notes(receipt.notes)
            method = extract_collection_method_from_notes(receipt.notes) or (
                getattr(receipt.finance_account, "kind", "") or ""
            ).upper()
            if ref and ref not in refs:
                refs.append(ref)
            if method and method not in methods:
                methods.append(method)
        if refs or methods:
            return (" + ".join(methods), ", ".join(refs))
    snap = None
    if is_invoice and getattr(obj, "direct_sale_id", None):
        ds_snap = getattr(obj.direct_sale, "tax_profile_snapshot", None)
        if isinstance(ds_snap, dict):
            snap = ds_snap
    if not snap and isinstance(getattr(obj, "tax_profile_snapshot", None), dict):
        snap = obj.tax_profile_snapshot
    snap = snap or {}
    fallback_kind = getattr(obj.finance_account, "kind", "") if getattr(obj, "finance_account", None) else ""
    return (
        (snap.get("initial_payment_method") or fallback_kind or "").upper(),
        (snap.get("initial_payment_reference") or "").strip(),
    )


class EmptyBillingActionSerializer(serializers.Serializer):
    pass


class BillingProfileSyncSerializer(serializers.Serializer):
    pass


class ReceiptVoidSerializer(serializers.Serializer):
    reason = serializers.CharField(required=True, allow_blank=False)


class DirectSaleConfirmSerializer(serializers.Serializer):
    pass


class DirectSaleDeliveredSerializer(serializers.Serializer):
    delivery_reference = serializers.CharField(required=False, allow_blank=True)


class CustomInstallmentInputSerializer(serializers.Serializer):
    due_date = serializers.DateField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0.01"))
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class OutstandingSchedulePenaltySerializer(serializers.Serializer):
    outstanding_due_date = serializers.DateField(required=False, allow_null=True)
    collection_schedule_notes = serializers.CharField(required=False, allow_blank=True)
    collection_installments_count = serializers.IntegerField(min_value=1, max_value=60, required=False)
    collection_interval_value = serializers.IntegerField(min_value=1, max_value=365, required=False)
    collection_interval_unit = serializers.ChoiceField(
        choices=["DAYS", "MONTHS"],
        required=False,
    )
    custom_installments = CustomInstallmentInputSerializer(many=True, required=False)
    penalty_enabled = serializers.BooleanField(required=False)
    penalty_mode = serializers.ChoiceField(
        choices=["MANUAL_ONLY", "FIXED", "PERCENT", "DAILY_FIXED"],
        required=False,
    )
    penalty_rate_or_amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        min_value=Decimal("0.00"),
        required=False,
    )
    penalty_grace_days = serializers.IntegerField(min_value=0, required=False)
    penalty_notes = serializers.CharField(required=False, allow_blank=True)


class AssessOutstandingPenaltySerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0.01"))
    assessed_date = serializers.DateField(required=False)
    reason = serializers.CharField(required=False, allow_blank=True, default="")
    notes = serializers.CharField(required=False, allow_blank=True, default="")
    post_to_ledger = serializers.BooleanField(required=False, default=True)


class CollectOutstandingPenaltySerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0.01"))
    finance_account_id = serializers.IntegerField(min_value=1)
    receipt_date = serializers.DateField(required=False)
    payment_method = serializers.CharField(required=False, allow_blank=True, max_length=24, default="")
    reference_no = serializers.CharField(required=False, allow_blank=True, max_length=80, default="")
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class WaiveOutstandingPenaltySerializer(serializers.Serializer):
    amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        min_value=Decimal("0.01"),
        required=False,
        allow_null=True,
    )
    waiver_reason = serializers.CharField(required=False, allow_blank=True, default="")


class TriggerOutstandingReminderSerializer(serializers.Serializer):
    channel = serializers.ChoiceField(
        choices=["INTERNAL", "EMAIL", "SMS", "WHATSAPP"],
        required=False,
        default="INTERNAL",
    )
    scheduled_for = serializers.DateTimeField(required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class DirectSaleCollectionSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    receipt_date = serializers.DateField(required=False)
    payment_method = serializers.CharField(required=False, allow_blank=True, max_length=24)
    finance_account_id = serializers.IntegerField(required=False, min_value=1)
    branch_id = serializers.IntegerField(required=False, min_value=1)
    cash_counter_id = serializers.IntegerField(required=False, min_value=1)
    reference_no = serializers.CharField(required=False, allow_blank=True, max_length=100)
    notes = serializers.CharField(required=False, allow_blank=True)

    def validate_amount(self, value):
        if _money(value) <= Decimal("0.00"):
            raise serializers.ValidationError("Collection amount must be greater than zero.")
        return _money(value)

    def validate_payment_method(self, value):
        return normalize_payment_method(value)

    def validate_reference_no(self, value):
        return (value or "").strip()

    def validate_notes(self, value):
        return (value or "").strip()

    def validate(self, attrs):
        attrs = super().validate(attrs)
        fa = None
        fa_id = attrs.get("finance_account_id")
        if fa_id:
            fa = FinanceAccount.objects.filter(pk=fa_id).first()
        try:
            attrs["reference_no"] = require_online_utr_reference(
                method=attrs.get("payment_method"),
                finance_account=fa,
                reference_no=attrs.get("reference_no"),
            )
        except ValueError as exc:
            raise serializers.ValidationError({"reference_no": str(exc)}) from exc
        return attrs


class PostDeliveryItemAddSerializer(serializers.Serializer):
    product_id = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, default=Decimal("1.000"))
    unit_price = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )
    discount_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, default=Decimal("0.00")
    )
    description = serializers.CharField(required=False, allow_blank=True, max_length=255)
    is_accessory = serializers.BooleanField(required=False, allow_null=True, default=None)
    parent_line_id = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    deduct_stock = serializers.BooleanField(required=False, default=True)
    reason = serializers.CharField(required=False, allow_blank=True, max_length=500)
    add_date = serializers.DateField(required=False, allow_null=True)
    idempotency_key = serializers.CharField(required=False, allow_blank=True, max_length=120)

    def validate_quantity(self, value):
        if Decimal(str(value or "0")) <= Decimal("0.000"):
            raise serializers.ValidationError("Quantity must be greater than zero.")
        return value

    def validate_unit_price(self, value):
        if value is not None and _money(value) < Decimal("0.00"):
            raise serializers.ValidationError("Unit price cannot be negative.")
        return _money(value) if value is not None else None

    def validate_discount_amount(self, value):
        if _money(value) < Decimal("0.00"):
            raise serializers.ValidationError("Discount cannot be negative.")
        return _money(value)


def _resolve_line_bundled_items(obj):
    items = []
    product = getattr(obj, "product", None)
    inv_item = getattr(obj, "inventory_item", None)
    if not product and inv_item:
        product = getattr(inv_item, "product", None)
    variant_sku = (
        getattr(obj, "sku_snapshot", None)
        or (getattr(inv_item, "sku", None) if inv_item else None)
        or (getattr(product, "sku", None) if product else None)
    )

    from products_core.models import ProductRelationship
    from django.db.models import Q as _Q

    rel_filter = _Q()
    if product:
        rel_filter |= _Q(product=product)
        try:
            from products_pim.models import ProductVariant
            pv = ProductVariant.objects.filter(operational_product_id=product.id).select_related("product").first()
            if pv and pv.product and pv.product.source_product_id:
                rel_filter |= _Q(product_id=pv.product.source_product_id)
        except Exception:
            pass

    if variant_sku:
        rel_filter |= _Q(parent_variant_sku=variant_sku)

    if not rel_filter:
        return items

    candidate_rels = list(
        ProductRelationship.objects.filter(rel_filter)
        .select_related("related_product", "related_product__inventory_profile")
        .distinct()
    )

    for rel in candidate_rels:
        if rel.parent_variant_sku and variant_sku and rel.parent_variant_sku != variant_sku:
            continue
        if rel.parent_variant_sku and not variant_sku:
            continue
        inv = None
        if rel.related_variant_sku:
            from inventory.models import InventoryItem
            inv = InventoryItem.objects.filter(sku=rel.related_variant_sku).first()
        if not inv and rel.related_product:
            inv = getattr(rel.related_product, "inventory_profile", None)
        if not inv and rel.related_product_id:
            from inventory.models import InventoryItem
            inv = InventoryItem.objects.filter(product_id=rel.related_product_id).first()

        stock_qty = f"{inv.current_stock_quantity():.2f}" if inv else "0.00"
        items.append({
            "id": rel.id,
            "name": rel.related_product.name if rel.related_product else "Accessory",
            "code": rel.related_product.product_code if rel.related_product else "",
            "type": rel.relationship_type,
            "quantity": str(rel.quantity or Decimal("1.00")),
            "is_price_included_in_parent": rel.is_price_included_in_parent,
            "current_stock_qty": stock_qty,
        })
    return items


class DirectSaleLineSerializer(serializers.ModelSerializer):
    product_code = serializers.CharField(source="product.product_code", read_only=True)
    product_name = serializers.SerializerMethodField()
    thumbnail_url = serializers.SerializerMethodField()
    attributes = serializers.SerializerMethodField()
    inventory_item_sku = serializers.CharField(source="inventory_item.sku", read_only=True)
    inventory_lot_code = serializers.CharField(source="inventory_lot.lot_code", read_only=True)
    inventory_lot_vendor_name = serializers.SerializerMethodField()
    bundled_items = serializers.SerializerMethodField()
    create_purchase_requirement = serializers.BooleanField(write_only=True, required=False, default=False)
    requirement_quantity = serializers.DecimalField(
        max_digits=12,
        decimal_places=3,
        write_only=True,
        required=False,
        allow_null=True,
    )
    requirement_note = serializers.CharField(write_only=True, required=False, allow_blank=True)
    parent_line_index = serializers.IntegerField(write_only=True, required=False, allow_null=True, min_value=0)

    class Meta:
        model = DirectSaleLine
        fields = [
            "id",
            "product",
            "product_code",
            "product_name",
            "thumbnail_url",
            "attributes",
            "inventory_item",
            "inventory_item_sku",
            "inventory_lot",
            "inventory_lot_code",
            "inventory_lot_vendor_name",
            "lot_code_snapshot",
            "lot_source_vendor_name",
            "description",
            "quantity",
            "unit_price",
            "discount_amount",
            "taxable_value",
            "gst_rate",
            "cgst_amount",
            "sgst_amount",
            "igst_amount",
            "line_total",
            "product_code_snapshot",
            "sku_snapshot",
            "unit_of_measure_snapshot",
            "hsn_sac_code",
            "serial_number",
            "warranty_months",
            "warranty_card_number",
            "is_accessory",
            "parent_line",
            "parent_line_index",
            "bundled_items",
            "create_purchase_requirement",
            "requirement_quantity",
            "requirement_note",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "parent_line",
            "product_code_snapshot",
            "sku_snapshot",
            "unit_of_measure_snapshot",
            "lot_code_snapshot",
            "lot_source_vendor_name",
            "created_at",
            "updated_at",
        ]
        extra_kwargs = {
            "unit_price": {"required": False},
            "discount_amount": {"required": False},
            "taxable_value": {"required": False},
            "cgst_amount": {"required": False},
            "sgst_amount": {"required": False},
            "igst_amount": {"required": False},
            "line_total": {"required": False},
        }

    def get_product_name(self, obj):
        prod = getattr(obj, "product", None)
        return resolve_operational_product_display_name(prod) if prod else (getattr(obj, "description", "") or "")

    def get_thumbnail_url(self, obj):
        prod = getattr(obj, "product", None)
        return resolve_operational_product_image_url(prod, request=self.context.get("request")) if prod else None

    def get_attributes(self, obj):
        prod = getattr(obj, "product", None)
        return resolve_operational_product_attributes(prod) if prod else {}

    def validate(self, attrs):
        attrs = super().validate(attrs)
        product = attrs.get("product") or getattr(getattr(self, "instance", None), "product", None)
        if product is None:
            raise serializers.ValidationError({"product": "Product is required."})

        quantity = Decimal(str(attrs.get("quantity") or "0"))
        if quantity <= Decimal("0.000"):
            raise serializers.ValidationError({"quantity": "Quantity must be greater than zero."})

        unit_price = _money(attrs.get("unit_price") if attrs.get("unit_price") is not None else product.base_price)
        discount_amount = _money(attrs.get("discount_amount"))
        if discount_amount < Decimal("0.00"):
            raise serializers.ValidationError({"discount_amount": "Discount amount cannot be negative."})

        gross = (quantity * unit_price).quantize(Decimal("0.01"))
        if discount_amount > gross:
            raise serializers.ValidationError({"discount_amount": "Discount amount cannot exceed line gross amount."})

        taxable_value = (gross - discount_amount).quantize(Decimal("0.01"))
        gst_rate = Decimal(str(attrs.get("gst_rate") or "0.00"))
        tax_amount = (taxable_value * gst_rate / Decimal("100")).quantize(Decimal("0.01"))
        cgst_amount = _money(attrs.get("cgst_amount")) if "cgst_amount" in attrs else (tax_amount / Decimal("2")).quantize(Decimal("0.01"))
        sgst_amount = _money(attrs.get("sgst_amount")) if "sgst_amount" in attrs else (tax_amount - cgst_amount).quantize(Decimal("0.01"))
        igst_amount = _money(attrs.get("igst_amount")) if "igst_amount" in attrs else Decimal("0.00")
        line_total = (taxable_value + cgst_amount + sgst_amount + igst_amount).quantize(Decimal("0.01"))

        attrs["unit_price"] = unit_price
        attrs["discount_amount"] = discount_amount
        attrs["taxable_value"] = taxable_value
        attrs["cgst_amount"] = cgst_amount
        attrs["sgst_amount"] = sgst_amount
        attrs["igst_amount"] = igst_amount
        attrs["line_total"] = line_total

        requirement_quantity = attrs.get("requirement_quantity")
        if requirement_quantity is not None and Decimal(str(requirement_quantity)) <= Decimal("0.000"):
            raise serializers.ValidationError({"requirement_quantity": "Requirement quantity must be greater than zero."})
        attrs["requirement_note"] = (attrs.get("requirement_note") or "").strip()
        return attrs

    def get_bundled_items(self, obj):
        return _resolve_line_bundled_items(obj)

    def get_inventory_lot_vendor_name(self, obj):
        lot = getattr(obj, "inventory_lot", None)
        if lot is None:
            return getattr(obj, "lot_source_vendor_name", "") or ""
        if getattr(lot, "vendor_id", None):
            return getattr(lot.vendor, "name", "") or ""
        return str(lot.get_source_type_display())


class BillingInvoiceLineSerializer(serializers.ModelSerializer):
    product_code = serializers.CharField(source="product.product_code", read_only=True)
    inventory_item_sku = serializers.CharField(source="inventory_item.sku", read_only=True)
    inventory_lot_code = serializers.CharField(source="inventory_lot.lot_code", read_only=True)
    display_sku = serializers.SerializerMethodField()
    stock_tracking_label = serializers.SerializerMethodField()
    bundled_items = serializers.SerializerMethodField()

    class Meta:
        model = BillingInvoiceLine
        fields = [
            "id",
            "product",
            "product_code",
            "inventory_item",
            "inventory_item_sku",
            "inventory_lot",
            "inventory_lot_code",
            "lot_code_snapshot",
            "lot_source_vendor_name",
            "display_sku",
            "stock_tracking_label",
            "description",
            "quantity",
            "unit_price",
            "discount_amount",
            "taxable_value",
            "gst_rate",
            "cgst_amount",
            "sgst_amount",
            "igst_amount",
            "line_total",
            "hsn_sac_code",
            "tax_profile_snapshot",
            "bundled_items",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def get_bundled_items(self, obj):
        return _resolve_line_bundled_items(obj)

    def get_display_sku(self, obj):
        item = getattr(obj, "inventory_item", None)
        if item is not None and (item.sku or "").strip():
            return (item.sku or "").strip()
        product = getattr(obj, "product", None)
        if product is not None and (getattr(product, "product_code", None) or "").strip():
            return (product.product_code or "").strip()
        return ""

    def get_stock_tracking_label(self, obj):
        item = getattr(obj, "inventory_item", None)
        if item is None:
            return "Not linked"
        return "Tracked" if item.stock_tracking_enabled else "Untracked"


def _replace_invoice_lines(invoice: BillingInvoice, lines: list[dict]):
    invoice.lines.all().delete()
    BillingInvoiceLine.objects.bulk_create(
        [BillingInvoiceLine(invoice=invoice, **line) for line in lines]
    )


def _validate_invoice_lines(lines: list[dict], attrs: dict):
    if not lines:
        return
    subtotal = Decimal("0.00")
    taxable_total = Decimal("0.00")
    tax_total = Decimal("0.00")
    grand_total = Decimal("0.00")
    for line in lines:
        subtotal += _money(line.get("unit_price")) * Decimal(str(line.get("quantity") or "0"))
        taxable_total += _money(line.get("taxable_value"))
        tax_total += _money(line.get("cgst_amount")) + _money(line.get("sgst_amount")) + _money(line.get("igst_amount"))
        grand_total += _money(line.get("line_total"))
    expected = {
        "subtotal": subtotal.quantize(Decimal("0.01")),
        "taxable_total": taxable_total,
        "tax_total": tax_total,
        "grand_total": grand_total,
    }
    for key, value in expected.items():
        if key in attrs and _money(attrs[key]) != value:
            raise serializers.ValidationError({key: f"{key} must match the invoice line totals."})


class DirectSaleSerializer(serializers.ModelSerializer):
    lines = DirectSaleLineSerializer(many=True)
    doc_series_code = serializers.CharField(source="doc_series.series_code", read_only=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    cash_counter_code = serializers.CharField(source="cash_counter.code", read_only=True)
    cash_counter_name = serializers.CharField(source="cash_counter.name", read_only=True)
    finance_account_name = serializers.CharField(source="finance_account.name", read_only=True)
    confirmed_by_username = serializers.CharField(source="confirmed_by.username", read_only=True)
    billing_invoice_id = serializers.SerializerMethodField()
    billing_invoice_no = serializers.SerializerMethodField()
    billing_invoice_status = serializers.SerializerMethodField()
    delivery_status = serializers.SerializerMethodField()
    delivery_display = serializers.SerializerMethodField()
    delivery_request_id = serializers.SerializerMethodField()
    requirement_count = serializers.SerializerMethodField()
    operational_state = serializers.SerializerMethodField()
    next_actions = serializers.SerializerMethodField()
    blocking_reasons = serializers.SerializerMethodField()
    payment_state = serializers.SerializerMethodField()
    inventory_state = serializers.SerializerMethodField()
    collection_state = serializers.SerializerMethodField()
    active_receipt_total = serializers.SerializerMethodField()
    void_receipt_total = serializers.SerializerMethodField()
    receipt_status = serializers.SerializerMethodField()
    is_operationally_active = serializers.SerializerMethodField()
    is_collectible = serializers.SerializerMethodField()
    is_outstanding_visible = serializers.SerializerMethodField()
    is_dashboard_visible = serializers.SerializerMethodField()
    is_archived = serializers.SerializerMethodField()
    active_outstanding_amount = serializers.SerializerMethodField()
    historical_amount = serializers.SerializerMethodField()
    is_actionable = serializers.SerializerMethodField()
    is_history_only = serializers.SerializerMethodField()
    blocking_reason = serializers.SerializerMethodField()
    action_label = serializers.SerializerMethodField()
    customer_mode = serializers.ChoiceField(
        choices=[("EXISTING", "Existing Customer"), ("NEW", "New Customer"), ("WALK_IN", "Walk-in Snapshot")],
        required=False,
        write_only=True,
        default="EXISTING",
    )
    walkin_create_customer_profile = serializers.BooleanField(required=False, write_only=True, default=False)
    new_customer_name = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_phone = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_email = serializers.EmailField(required=False, allow_blank=True, write_only=True)
    new_customer_billing_address_line1 = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_billing_address_line2 = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_city = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_district = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_state = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_pincode = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_gstin = serializers.CharField(required=False, allow_blank=True, write_only=True)
    new_customer_type = serializers.ChoiceField(
        choices=[("UNREGISTERED_CONSUMER", "Unregistered Consumer"), ("REGISTERED_BUSINESS", "Registered Business")],
        required=False,
        write_only=True,
    )
    terms = serializers.CharField(required=False, allow_blank=True)
    accessories_configured = serializers.BooleanField(required=False, write_only=True, default=False)
    payment_method = serializers.CharField(required=False, allow_blank=True, write_only=True, max_length=24)
    payment_reference = serializers.CharField(required=False, allow_blank=True, write_only=True, max_length=100)
    payment_method_display = serializers.SerializerMethodField()
    payment_reference_display = serializers.SerializerMethodField()
    can_add_post_delivery_item = serializers.SerializerMethodField()
    effective_due_date = serializers.SerializerMethodField()
    penalty_summary = serializers.SerializerMethodField()
    custom_installments = CustomInstallmentInputSerializer(many=True, required=False, write_only=True)

    class Meta:
        model = DirectSale
        fields = [
            "id",
            "sale_no",
            "sale_date",
            "financial_year",
            "doc_series",
            "doc_series_code",
            "customer",
            "customer_name",
            "branch",
            "branch_code",
            "branch_name",
            "cash_counter",
            "cash_counter_code",
            "cash_counter_name",
            "status",
            "tax_mode",
            "tax_calculation_mode",
            "customer_gst_type",
            "finance_account",
            "finance_account_name",
            "delivery_required",
            "delivery_reference",
            "delivered_at",
            "confirmed_by",
            "confirmed_by_username",
            "confirmed_at",
            "invoiced_at",
            "subtotal",
            "discount_total",
            "taxable_total",
            "tax_total",
            "grand_total",
            "received_total",
            "balance_total",
            "customer_name_snapshot",
            "customer_phone_snapshot",
            "customer_snapshot_email",
            "customer_snapshot_billing_address_line1",
            "customer_snapshot_billing_address_line2",
            "customer_snapshot_city",
            "customer_snapshot_district",
            "customer_snapshot_state",
            "customer_snapshot_pincode",
            "customer_gstin",
            "customer_snapshot_place_of_supply",
            "delivery_snapshot_address_line1",
            "delivery_snapshot_address_line2",
            "delivery_snapshot_city",
            "delivery_snapshot_district",
            "delivery_snapshot_state",
            "delivery_snapshot_pincode",
            "tax_profile_snapshot",
            "van_number",
            "transport_boy_name",
            "transport_boy_phone",
            "van_fare",
            "transport_notes",
            "outstanding_due_date",
            "effective_due_date",
            "collection_installments_count",
            "collection_interval_value",
            "collection_interval_unit",
            "custom_installments",
            "collection_schedule_notes",
            "penalty_enabled",
            "penalty_mode",
            "penalty_rate_or_amount",
            "penalty_grace_days",
            "penalty_notes",
            "penalty_summary",
            "notes",
            "billing_invoice_id",
            "billing_invoice_no",
            "billing_invoice_status",
            "delivery_status",
            "delivery_display",
            "delivery_request_id",
            "requirement_count",
            "operational_state",
            "next_actions",
            "blocking_reasons",
            "payment_state",
            "inventory_state",
            "collection_state",
            "active_receipt_total",
            "void_receipt_total",
            "receipt_status",
            "is_operationally_active",
            "is_collectible",
            "is_outstanding_visible",
            "is_dashboard_visible",
            "is_archived",
            "active_outstanding_amount",
            "historical_amount",
            "is_actionable",
            "is_history_only",
            "blocking_reason",
            "action_label",
            "customer_mode",
            "walkin_create_customer_profile",
            "new_customer_name",
            "new_customer_phone",
            "new_customer_email",
            "new_customer_billing_address_line1",
            "new_customer_billing_address_line2",
            "new_customer_city",
            "new_customer_district",
            "new_customer_state",
            "new_customer_pincode",
            "new_customer_gstin",
            "new_customer_type",
            "terms",
            "accessories_configured",
            "payment_method",
            "payment_reference",
            "payment_method_display",
            "payment_reference_display",
            "can_add_post_delivery_item",
            "authorized_signature",
            "authorized_signed_at",
            "customer_signature",
            "customer_signed_at",
            "signature_metadata",
            "lines",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "sale_no",
            "financial_year",
            "doc_series",
            "doc_series_code",
            "status",
            "delivered_at",
            "confirmed_by",
            "confirmed_by_username",
            "confirmed_at",
            "invoiced_at",
            "billing_invoice_id",
            "billing_invoice_no",
            "billing_invoice_status",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = getattr(self, "instance", None)
        if instance and instance.status not in {"DRAFT", "CONFIRMED", "DELIVERED"}:
            raise serializers.ValidationError(
                "Only draft, confirmed, or delivered direct sales can be edited."
            )
        lines = attrs.get("lines")
        if instance is None and not lines:
            raise serializers.ValidationError({"lines": "At least one product line is required."})
        _validate_invoice_lines(lines or [], attrs)
        tax_mode = attrs.get("tax_mode") or getattr(instance, "tax_mode", "NON_GST")
        if current_tax_mode() == "GST_UNREGISTERED" and str(tax_mode).upper() == "GST":
            raise serializers.ValidationError({"tax_mode": "GST invoices are blocked while business tax mode is GST_UNREGISTERED."})
        customer_gst_type = attrs.get("customer_gst_type") or getattr(
            instance, "customer_gst_type", "UNREGISTERED_CONSUMER"
        )
        gstin = (attrs.get("customer_gstin") or "").strip()
        place_of_supply = (attrs.get("customer_snapshot_place_of_supply") or "").strip()
        if tax_mode == "GST" and customer_gst_type == "REGISTERED_BUSINESS" and not gstin:
            raise serializers.ValidationError(
                {"customer_gstin": "GSTIN is required for registered business GST invoices."}
            )
        if tax_mode == "GST" and not place_of_supply:
            raise serializers.ValidationError(
                {"customer_snapshot_place_of_supply": "Place of supply is required for GST invoices."}
            )
        received_amt = _money(attrs.get("received_total", getattr(instance, "received_total", Decimal("0.00"))))
        if received_amt > Decimal("0.00"):
            fa = attrs.get("finance_account", getattr(instance, "finance_account", None))
            pay_method = attrs.get("payment_method", "")
            pay_ref = attrs.get("payment_reference", "")
            try:
                attrs["payment_reference"] = require_online_utr_reference(
                    method=pay_method,
                    finance_account=fa,
                    reference_no=pay_ref,
                )
            except ValueError as exc:
                raise serializers.ValidationError({"payment_reference": str(exc)}) from exc
        return attrs

    def create(self, validated_data):
        self._resolve_customer_mode(validated_data)
        return create_direct_sale(
            payload=validated_data,
            created_by=self.context["request"].user,
        )

    def update(self, instance, validated_data):
        self._resolve_customer_mode(validated_data)
        return update_direct_sale(
            direct_sale_id=instance.id,
            payload=validated_data,
            updated_by=self.context["request"].user,
        )

    def _resolve_customer_mode(self, validated_data: dict) -> None:
        request = self.context["request"]
        customer_mode = validated_data.pop("customer_mode", "EXISTING")
        walkin_create_customer_profile = bool(validated_data.pop("walkin_create_customer_profile", False))
        new_customer_name = (validated_data.pop("new_customer_name", "") or "").strip()
        new_customer_phone = (validated_data.pop("new_customer_phone", "") or "").strip()
        new_customer_email = (validated_data.pop("new_customer_email", "") or "").strip()
        new_customer_address1 = (validated_data.pop("new_customer_billing_address_line1", "") or "").strip()
        validated_data.pop("new_customer_billing_address_line2", "")
        new_customer_city = (validated_data.pop("new_customer_city", "") or "").strip()
        validated_data.pop("new_customer_district", "")
        validated_data.pop("new_customer_state", "")
        validated_data.pop("new_customer_pincode", "")
        new_customer_gstin = (validated_data.pop("new_customer_gstin", "") or "").strip()
        terms_text = (validated_data.pop("terms", "") or "").strip()
        if terms_text:
            existing_notes = (validated_data.get("notes") or "").strip()
            if terms_text not in existing_notes:
                validated_data["notes"] = f"{existing_notes}\n\n{terms_text}".strip() if existing_notes else terms_text
        new_customer_type = (
            validated_data.pop("new_customer_type", "")
            or validated_data.get("customer_gst_type")
            or "UNREGISTERED_CONSUMER"
        )
        if new_customer_type:
            validated_data["customer_gst_type"] = new_customer_type

        if customer_mode == "EXISTING":
            if not validated_data.get("customer"):
                raise serializers.ValidationError(
                    {"customer": "Existing customer mode requires selecting a registered customer."}
                )
            return

        if customer_mode == "NEW" or (customer_mode == "WALK_IN" and walkin_create_customer_profile):
            if customer_mode == "WALK_IN" and not new_customer_name:
                new_customer_name = (validated_data.get("customer_name_snapshot") or "").strip()
            if customer_mode == "WALK_IN" and not new_customer_phone:
                new_customer_phone = (validated_data.get("customer_phone_snapshot") or "").strip()
            field_errors = {}
            if not new_customer_name:
                field_errors["new_customer_name"] = "New customer full name is required."
            if not new_customer_phone:
                field_errors["new_customer_phone"] = "New customer phone is required."
            if field_errors:
                raise serializers.ValidationError(field_errors)
            customer, created = find_or_create_customer(
                name=new_customer_name,
                phone=new_customer_phone,
                email=new_customer_email,
                address=new_customer_address1,
                city=new_customer_city,
                created_by=request.user,
            )
            validated_data["customer"] = customer
            validated_data["customer_name_snapshot"] = customer.name
            validated_data["customer_phone_snapshot"] = customer.phone
            validated_data["customer_snapshot_email"] = new_customer_email or (customer.user.email or "")
            validated_data["customer_snapshot_billing_address_line1"] = new_customer_address1 or customer.address
            validated_data["customer_snapshot_city"] = new_customer_city or customer.city
            if new_customer_gstin:
                validated_data["customer_gstin"] = new_customer_gstin.upper()

            if created:
                customer.user.set_unusable_password()
                customer.user.save(update_fields=["password"])
                identifier = (customer.user.email or customer.phone or customer.user.username or "").strip()
                if identifier:
                    try:
                        create_password_reset_request(identifier=identifier)
                    except (PasswordResetServiceError, ValueError):
                        pass
        elif customer_mode == "WALK_IN":
            validated_data["customer"] = None
            field_errors = {}
            if not (validated_data.get("customer_name_snapshot") or "").strip():
                field_errors["customer_name_snapshot"] = "Walk-in snapshot name is required."
            if not (validated_data.get("customer_phone_snapshot") or "").strip():
                field_errors["customer_phone_snapshot"] = "Walk-in snapshot phone is required."
            if field_errors:
                raise serializers.ValidationError(field_errors)

    def _latest_invoice(self, obj):
        if hasattr(obj, "_latest_invoice_cache"):
            return obj._latest_invoice_cache
        latest = obj.billing_invoices.order_by("-id").first()
        obj._latest_invoice_cache = latest
        return latest

    def get_billing_invoice_id(self, obj):
        latest = self._latest_invoice(obj)
        return getattr(latest, "id", None)

    def get_billing_invoice_no(self, obj):
        latest = self._latest_invoice(obj)
        return getattr(latest, "document_no", None)

    def get_billing_invoice_status(self, obj):
        latest = self._latest_invoice(obj)
        return getattr(latest, "status", None)

    def get_delivery_status(self, obj):
        code, _label = direct_sale_delivery_phase(sale=obj)
        return code

    def get_delivery_display(self, obj):
        _code, label = direct_sale_delivery_phase(sale=obj)
        return label

    def get_delivery_request_id(self, obj):
        case = get_direct_sale_delivery_case(sale=obj)
        return case.id if case else None

    def get_requirement_count(self, obj):
        if obj.pk is None:
            return 0
        legacy = Q(source_object_id=str(obj.pk))
        keyed = Q(source_object_id__startswith=f"ds:{obj.pk}:p:")
        return PurchaseNeed.objects.filter(
            source_module=PurchaseNeed.SourceModule.DIRECT_SALE,
            status=PurchaseNeedStatus.OPEN,
        ).filter(legacy | keyed).filter(Q(shortage_quantity__gt=Decimal("0.000"))).count()

    def _operational_state(self, obj):
        if hasattr(obj, "_operational_state_cache"):
            return obj._operational_state_cache
        payload = get_direct_sale_operational_state(obj)
        obj._operational_state_cache = payload
        return payload

    def _resolved_invoice_payment_info(self, obj) -> tuple[str, str]:
        return _resolve_document_payment_info(obj, is_invoice=False)

    def get_payment_method_display(self, obj) -> str:
        return self._resolved_invoice_payment_info(obj)[0]

    def get_payment_reference_display(self, obj) -> str:
        return self._resolved_invoice_payment_info(obj)[1]

    def get_can_add_post_delivery_item(self, obj) -> bool:
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if not user or not self.get_is_operationally_active(obj):
            return False
        from accounts.capabilities import user_has_capability

        if not user_has_capability(user, "billing.post_delivery_addon"):
            return False
        inv_status = self._latest_invoice_status(obj)
        return (obj.status or "").upper() in {"INVOICED", "DELIVERED"} or inv_status in {"POSTED", "APPROVED"}

    def get_effective_due_date(self, obj):
        due = obj.outstanding_due_date or obj.sale_date
        return due.isoformat() if due else None

    def get_penalty_summary(self, obj):
        from billing.services.outstanding_schedule_penalty_service import build_penalty_summary_for_target

        return build_penalty_summary_for_target(
            source_type="DIRECT_SALE",
            source_id=obj.id,
            target=obj,
        )

    def get_operational_state(self, obj):
        return self._operational_state(obj)["operational_state"]

    def get_next_actions(self, obj):
        return self._operational_state(obj)["next_actions"]

    def get_blocking_reasons(self, obj):
        return self._operational_state(obj)["blocking_reasons"]

    def get_payment_state(self, obj):
        return self._operational_state(obj)["payment_state"]

    def get_inventory_state(self, obj):
        return self._operational_state(obj)["inventory_state"]

    def get_collection_state(self, obj):
        return self._operational_state(obj)["collection_state"]

    def get_active_receipt_total(self, obj):
        active_total, _void_total = _receipt_totals(obj.receipts.all())
        return str(active_total)

    def get_void_receipt_total(self, obj):
        _active_total, void_total = _receipt_totals(obj.receipts.all())
        return str(void_total)

    def get_receipt_status(self, obj):
        active_total, void_total = _receipt_totals(obj.receipts.all())
        return _receipt_status_label(active_total=active_total, void_total=void_total)

    def _latest_invoice_status(self, obj) -> str:
        inv = self._latest_invoice(obj)
        return (getattr(inv, "status", "") or "").strip().upper()

    def get_is_operationally_active(self, obj) -> bool:
        return obj.status not in {
            "CANCELLED",
            "CANCELLED_PRE_INVOICE",
            "CANCELLED_AFTER_DELIVERY",
            "REVERSED_POST_INVOICE",
            "RETURNED",
            "ARCHIVED",
            "EXCHANGED_CLOSED",
        }

    def get_is_archived(self, obj) -> bool:
        return not self.get_is_operationally_active(obj)

    def get_is_collectible(self, obj) -> bool:
        if not self.get_is_operationally_active(obj):
            return False
        if (obj.status or "").strip().upper() != "INVOICED":
            return False
        return self._latest_invoice_status(obj) == "POSTED"

    def get_active_outstanding_amount(self, obj) -> str:
        if not self.get_is_collectible(obj):
            return "0.00"
        return f"{Decimal(str(obj.balance_total or '0.00')).quantize(Decimal('0.01')):.2f}"

    def get_historical_amount(self, obj) -> str:
        return f"{Decimal(str(obj.grand_total or '0.00')).quantize(Decimal('0.01')):.2f}"

    def get_is_outstanding_visible(self, obj) -> bool:
        if not self.get_is_collectible(obj):
            return False
        try:
            return Decimal(str(obj.balance_total or "0.00")) > Decimal("0.00")
        except Exception:
            return False

    def get_is_dashboard_visible(self, obj) -> bool:
        return self.get_is_outstanding_visible(obj) or self.get_is_collectible(obj)

    def get_is_dashboard_visible(self, obj) -> bool:
        return self.get_is_operationally_active(obj) and self._latest_invoice_status(obj) == "POSTED"

    def get_is_actionable(self, obj) -> bool:
        return self.get_is_collectible(obj) and self.get_is_outstanding_visible(obj)

    def get_is_history_only(self, obj) -> bool:
        return not self.get_is_operationally_active(obj)

    def get_blocking_reason(self, obj) -> str | None:
        if self.get_is_collectible(obj):
            return None
        if not self.get_is_operationally_active(obj):
            return "This direct sale has been reversed/returned and archived from active collection."
        if self._latest_invoice_status(obj) != "POSTED":
            return "Direct-sale collection is available only after the retail invoice is posted."
        return "This direct sale is not collectible."

    def get_action_label(self, obj) -> str:
        if self.get_is_actionable(obj):
            return "Collect Direct-Sale Balance"
        if not self.get_is_operationally_active(obj):
            return "View Documents"
        return "Open Details"

    def _resolved_payment_info(self, obj) -> tuple[str, str]:
        receipt = (
            obj.receipts.filter(status=BillingDocumentStatus.POSTED)
            .order_by("-id")
            .first()
        )
        if receipt is not None:
            ref = extract_collection_reference_from_notes(receipt.notes)
            m = extract_collection_method_from_notes(receipt.notes) or (
                getattr(receipt.finance_account, "kind", "") or ""
            ).upper()
            if ref or m:
                return m, ref
        snap = obj.tax_profile_snapshot if isinstance(obj.tax_profile_snapshot, dict) else {}
        return (
            (snap.get("initial_payment_method") or (getattr(obj.finance_account, "kind", "") if obj.finance_account else "") or "").upper(),
            (snap.get("initial_payment_reference") or "").strip(),
        )

    def get_payment_method_display(self, obj) -> str:
        return self._resolved_payment_info(obj)[0]

    def get_payment_reference_display(self, obj) -> str:
        return self._resolved_payment_info(obj)[1]

    def to_representation(self, instance):
        ret = super().to_representation(instance)
        if not ret.get("terms"):
            latest = self._latest_invoice(instance)
            ret["terms"] = (getattr(latest, "terms", None) or instance.notes or "").strip()
        return ret


class BillingInvoiceSerializer(serializers.ModelSerializer):
    lines = BillingInvoiceLineSerializer(many=True)
    doc_series = serializers.PrimaryKeyRelatedField(
        queryset=DocumentSequence.objects.all(),
        required=False,
        allow_null=True,
    )
    doc_series_code = serializers.CharField(source="doc_series.series_code", read_only=True)
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    direct_sale_no = serializers.CharField(source="direct_sale.sale_no", read_only=True)
    authorized_signature = serializers.CharField(source="direct_sale.authorized_signature", read_only=True, default="")
    authorized_signed_at = serializers.DateTimeField(source="direct_sale.authorized_signed_at", read_only=True, default=None)
    customer_signature = serializers.CharField(source="direct_sale.customer_signature", read_only=True, default="")
    customer_signed_at = serializers.DateTimeField(source="direct_sale.customer_signed_at", read_only=True, default=None)
    posted_journal_entry_no = serializers.CharField(source="posted_journal_entry.entry_no", read_only=True)
    finance_account_name = serializers.CharField(source="finance_account.name", read_only=True)
    operational_state = serializers.SerializerMethodField()
    next_actions = serializers.SerializerMethodField()
    blocking_reasons = serializers.SerializerMethodField()
    active_receipt_total = serializers.SerializerMethodField()
    void_receipt_total = serializers.SerializerMethodField()
    delivery_summary = serializers.SerializerMethodField()
    payment_method_display = serializers.SerializerMethodField()
    payment_reference = serializers.SerializerMethodField()
    can_add_post_delivery_item = serializers.SerializerMethodField()

    class Meta:
        model = BillingInvoice
        fields = [
            "id",
            "document_no",
            "invoice_date",
            "financial_year",
            "document_type",
            "doc_series",
            "doc_series_code",
            "customer",
            "customer_name",
            "branch",
            "branch_code",
            "branch_name",
            "subscription",
            "direct_sale",
            "direct_sale_no",
            "billing_channel",
            "source_type",
            "source_reference",
            "tax_mode",
            "status",
            "finance_account",
            "finance_account_name",
            "subtotal",
            "discount_total",
            "taxable_total",
            "tax_total",
            "grand_total",
            "received_total",
            "balance_total",
            "place_of_supply_state_code",
            "customer_name_snapshot",
            "customer_phone_snapshot",
            "customer_gstin",
            "tax_profile_snapshot",
            "notes",
            "terms",
            "printed_at",
            "printed_count",
            "approved_by",
            "approved_at",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "operational_state",
            "next_actions",
            "blocking_reasons",
            "active_receipt_total",
            "void_receipt_total",
            "delivery_summary",
            "payment_method_display",
            "payment_reference",
            "can_add_post_delivery_item",
            "lines",
            "authorized_signature",
            "authorized_signed_at",
            "customer_signature",
            "customer_signed_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "document_no",
            "direct_sale",
            "direct_sale_no",
            "authorized_signature",
            "authorized_signed_at",
            "customer_signature",
            "customer_signed_at",
            "source_type",
            "source_reference",
            "status",
            "printed_at",
            "printed_count",
            "approved_by",
            "approved_at",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = getattr(self, "instance", None)
        if instance and instance.status != BillingDocumentStatus.DRAFT:
            raise serializers.ValidationError("Only draft invoices can be edited.")
        tax_mode = attrs.get("tax_mode") or getattr(instance, "tax_mode", "NON_GST")
        if str(tax_mode).upper() == "GST":
            try:
                assert_gst_invoice_allowed(operation="GST commercial invoice")
            except TaxComplianceError as exc:
                raise serializers.ValidationError({"tax_mode": str(exc)}) from exc
        _validate_invoice_lines(attrs.get("lines") or [], attrs)
        return attrs

    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        doc_series = validated_data.pop("doc_series", None) or _ensure_invoice_sequence(validated_data["invoice_date"])
        if (validated_data.get("tax_mode") or "NON_GST").upper() == "NON_GST":
            validated_data["tax_profile_snapshot"] = validated_data.get("tax_profile_snapshot") or build_non_gst_snapshot(
                document_type="COMMERCIAL_INVOICE",
                document_date=validated_data.get("invoice_date"),
                party_type="CUSTOMER",
                party_id=getattr(validated_data.get("customer"), "id", None),
            )
        else:
            validated_data["tax_profile_snapshot"] = validated_data.get("tax_profile_snapshot") or build_tax_profile_snapshot(
                on_date=validated_data.get("invoice_date")
            )
        invoice = BillingInvoice.objects.create(doc_series=doc_series, **validated_data)
        _replace_invoice_lines(invoice, lines)
        for line in invoice.lines.select_related("product").all():
            line.tax_profile_snapshot = {
                "profile": build_tax_profile_snapshot(on_date=invoice.invoice_date),
                "product": build_product_tax_snapshot(product_id=line.product_id),
            }
            line.save(update_fields=["tax_profile_snapshot", "updated_at"])
        return invoice

    def update(self, instance, validated_data):
        lines = validated_data.pop("lines", None)
        doc_series = validated_data.pop("doc_series", None)
        if doc_series is not None:
            instance.doc_series = doc_series
        for key, value in validated_data.items():
            setattr(instance, key, value)
        if not instance.tax_profile_snapshot:
            instance.tax_profile_snapshot = (
                build_non_gst_snapshot(
                    document_type="COMMERCIAL_INVOICE",
                    document_date=instance.invoice_date,
                    party_type="CUSTOMER",
                    party_id=instance.customer_id,
                )
                if (instance.tax_mode or "NON_GST").upper() == "NON_GST"
                else build_tax_profile_snapshot(on_date=instance.invoice_date)
            )
        instance.save()
        if lines is not None:
            _replace_invoice_lines(instance, lines)
            for line in instance.lines.select_related("product").all():
                line.tax_profile_snapshot = {
                    "profile": build_tax_profile_snapshot(on_date=instance.invoice_date),
                    "product": build_product_tax_snapshot(product_id=line.product_id),
                }
                line.save(update_fields=["tax_profile_snapshot", "updated_at"])
        return instance

    def _direct_sale_state(self, obj):
        sale = getattr(obj, "direct_sale", None)
        if sale is None:
            return None
        return get_direct_sale_operational_state(sale)

    def _resolved_invoice_payment_info(self, obj) -> tuple[str, str]:
        return _resolve_document_payment_info(obj, is_invoice=True)

    def get_payment_method_display(self, obj) -> str:
        return self._resolved_invoice_payment_info(obj)[0]

    def get_payment_reference(self, obj) -> str:
        return self._resolved_invoice_payment_info(obj)[1]

    def get_can_add_post_delivery_item(self, obj) -> bool:
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if not user or (obj.status or "").upper() in {"VOID", "CANCELLED"}:
            return False
        from accounts.capabilities import user_has_capability

        if not user_has_capability(user, "billing.post_delivery_addon"):
            return False
        return (obj.status or "").upper() in {"POSTED", "APPROVED"}

    def get_operational_state(self, obj):
        state = self._direct_sale_state(obj)
        return state.get("operational_state") if state else None

    def get_next_actions(self, obj):
        state = self._direct_sale_state(obj)
        return state.get("next_actions") if state else []

    def get_blocking_reasons(self, obj):
        state = self._direct_sale_state(obj)
        return state.get("blocking_reasons") if state else []

    def get_active_receipt_total(self, obj):
        active_total, _void_total = _receipt_totals(obj.receipts.all())
        return str(active_total)

    def get_void_receipt_total(self, obj):
        _active_total, void_total = _receipt_totals(obj.receipts.all())
        return str(void_total)

    def get_delivery_summary(self, obj):
        try:
            readiness = get_invoice_delivery_readiness(obj)
        except Exception:  # pragma: no cover - delivery rail must never break billing reads
            return None
        return {
            "delivery_status": readiness.get("delivery_status"),
            "delivery_display": readiness.get("delivery_display"),
            "delivery_required": readiness.get("delivery_required"),
            "delivery_id": readiness.get("delivery_id"),
            "stock_status": readiness.get("stock_status"),
            "blockers": readiness.get("blockers") or [],
            "can_create_delivery": readiness.get("can_create_delivery"),
            "can_confirm_delivery": readiness.get("can_confirm_delivery"),
            "delivery_workflow": readiness.get("delivery_workflow"),
            "source_type": readiness.get("source_type"),
        }


class BillingCreditNoteLineSerializer(serializers.ModelSerializer):
    inventory_item_sku = serializers.CharField(source="inventory_item.sku", read_only=True)

    class Meta:
        model = BillingCreditNoteLine
        fields = [
            "id",
            "inventory_item",
            "inventory_item_sku",
            "description",
            "quantity",
            "taxable_value",
            "tax_amount",
            "line_total",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]


class BillingDebitNoteLineSerializer(serializers.ModelSerializer):
    inventory_item_sku = serializers.CharField(source="inventory_item.sku", read_only=True)

    class Meta:
        model = BillingDebitNoteLine
        fields = [
            "id",
            "inventory_item",
            "inventory_item_sku",
            "description",
            "quantity",
            "taxable_value",
            "tax_amount",
            "line_total",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]


def _replace_credit_lines(note: BillingCreditNote, lines: list[dict]):
    note.lines.all().delete()
    BillingCreditNoteLine.objects.bulk_create(
        [BillingCreditNoteLine(credit_note=note, **line) for line in lines]
    )


def _replace_debit_lines(note: BillingDebitNote, lines: list[dict]):
    note.lines.all().delete()
    BillingDebitNoteLine.objects.bulk_create(
        [BillingDebitNoteLine(debit_note=note, **line) for line in lines]
    )


class BillingCreditNoteSerializer(serializers.ModelSerializer):
    lines = BillingCreditNoteLineSerializer(many=True, required=False)
    doc_series = serializers.PrimaryKeyRelatedField(
        queryset=DocumentSequence.objects.all(),
        required=False,
        allow_null=True,
    )
    original_invoice_no = serializers.CharField(source="original_invoice.document_no", read_only=True)
    posted_journal_entry_no = serializers.CharField(source="posted_journal_entry.entry_no", read_only=True)
    # The note's customer, via its original invoice, so the credit-note register
    # can show that customer's per-product money position.
    customer_id = serializers.SerializerMethodField()

    def get_customer_id(self, obj):
        invoice = getattr(obj, "original_invoice", None)
        return getattr(invoice, "customer_id", None) if invoice is not None else None

    class Meta:
        model = BillingCreditNote
        fields = [
            "id",
            "customer_id",
            "note_no",
            "note_date",
            "doc_series",
            "original_invoice",
            "original_invoice_no",
            "reason",
            "stock_effect",
            "taxable_adjustment",
            "tax_adjustment",
            "total_adjustment",
            "status",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "lines",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "note_no",
            "status",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = getattr(self, "instance", None)
        if instance and instance.status != BillingDocumentStatus.DRAFT:
            raise serializers.ValidationError("Only draft credit notes can be edited.")
        return attrs

    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        doc_series = validated_data.pop("doc_series", None) or _ensure_credit_sequence(validated_data["note_date"])
        note = BillingCreditNote.objects.create(doc_series=doc_series, **validated_data)
        if lines:
            _replace_credit_lines(note, lines)
        return note

    def update(self, instance, validated_data):
        lines = validated_data.pop("lines", None)
        doc_series = validated_data.pop("doc_series", None)
        if doc_series is not None:
            instance.doc_series = doc_series
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            _replace_credit_lines(instance, lines)
        return instance


class BillingDebitNoteSerializer(serializers.ModelSerializer):
    lines = BillingDebitNoteLineSerializer(many=True, required=False)
    doc_series = serializers.PrimaryKeyRelatedField(
        queryset=DocumentSequence.objects.all(),
        required=False,
        allow_null=True,
    )
    original_invoice_no = serializers.CharField(source="original_invoice.document_no", read_only=True)
    posted_journal_entry_no = serializers.CharField(source="posted_journal_entry.entry_no", read_only=True)
    # The note's customer, via its original invoice, so the debit-note register
    # can show that customer's per-product money position.
    customer_id = serializers.SerializerMethodField()

    def get_customer_id(self, obj):
        invoice = getattr(obj, "original_invoice", None)
        return getattr(invoice, "customer_id", None) if invoice is not None else None

    class Meta:
        model = BillingDebitNote
        fields = [
            "id",
            "customer_id",
            "note_no",
            "note_date",
            "doc_series",
            "original_invoice",
            "original_invoice_no",
            "reason",
            "stock_effect",
            "taxable_adjustment",
            "tax_adjustment",
            "total_adjustment",
            "status",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "lines",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "note_no",
            "status",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        instance = getattr(self, "instance", None)
        if instance and instance.status != BillingDocumentStatus.DRAFT:
            raise serializers.ValidationError("Only draft debit notes can be edited.")
        return attrs

    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        doc_series = validated_data.pop("doc_series", None) or _ensure_debit_sequence(validated_data["note_date"])
        note = BillingDebitNote.objects.create(doc_series=doc_series, **validated_data)
        if lines:
            _replace_debit_lines(note, lines)
        return note

    def update(self, instance, validated_data):
        lines = validated_data.pop("lines", None)
        doc_series = validated_data.pop("doc_series", None)
        if doc_series is not None:
            instance.doc_series = doc_series
        for key, value in validated_data.items():
            setattr(instance, key, value)
        instance.save()
        if lines is not None:
            _replace_debit_lines(instance, lines)
        return instance


def resolve_receipt_payment_summary(obj: ReceiptDocument) -> dict:
    """Resolve payment method, collector, balance after payment, status, count, and ledger type."""
    from decimal import Decimal
    from payments.models import Emi, EmiStatus, Payment

    payment = getattr(obj, "payment", None)
    finance_account = getattr(obj, "finance_account", None)
    direct_sale = getattr(obj, "direct_sale", None)
    billing_invoice = getattr(obj, "billing_invoice", None)
    subscription = getattr(obj, "subscription", None)

    payment_method = None
    if payment and getattr(payment, "method", None):
        payment_method = str(payment.method)
    elif finance_account and getattr(finance_account, "kind", None):
        payment_method = str(finance_account.kind)
    elif finance_account and getattr(finance_account, "name", None):
        payment_method = str(finance_account.name)

    payment_reference_no = (
        getattr(payment, "reference_no", None)
        or getattr(obj, "source_reference", None)
        or None
    )

    collected_by_username = None
    if payment and getattr(payment, "collected_by", None):
        collected_by_username = payment.collected_by.username
    elif getattr(obj, "posted_journal_entry", None) and getattr(obj.posted_journal_entry, "posted_by", None):
        collected_by_username = obj.posted_journal_entry.posted_by.username
    elif getattr(obj, "posted_journal_entry", None) and getattr(obj.posted_journal_entry, "approved_by", None):
        collected_by_username = obj.posted_journal_entry.approved_by.username
    elif direct_sale and getattr(direct_sale, "confirmed_by", None):
        collected_by_username = direct_sale.confirmed_by.username
    elif billing_invoice and getattr(billing_invoice, "approved_by", None):
        collected_by_username = billing_invoice.approved_by.username

    balance_after_payment = None
    payment_status = None
    payment_count = 0

    if direct_sale is not None:
        bal = getattr(direct_sale, "balance_total", None)
        if bal is None:
            grand = getattr(direct_sale, "grand_total", Decimal("0.00")) or Decimal("0.00")
            paid = getattr(direct_sale, "received_total", Decimal("0.00")) or Decimal("0.00")
            bal = max(grand - paid, Decimal("0.00"))
        balance_after_payment = f"{Decimal(bal):.2f}"
        payment_status = getattr(direct_sale, "payment_status", None) or (
            "PAID" if Decimal(bal) <= Decimal("0.00") else "PARTIAL"
        )
        payment_count = direct_sale.receipts.filter(status=BillingDocumentStatus.POSTED).count()
    elif billing_invoice is not None:
        bal = getattr(billing_invoice, "balance_total", None)
        if bal is None:
            grand = getattr(billing_invoice, "grand_total", Decimal("0.00")) or Decimal("0.00")
            paid = getattr(billing_invoice, "received_total", Decimal("0.00")) or Decimal("0.00")
            bal = max(grand - paid, Decimal("0.00"))
        balance_after_payment = f"{Decimal(bal):.2f}"
        payment_status = getattr(billing_invoice, "payment_status", None) or (
            "PAID" if Decimal(bal) <= Decimal("0.00") else "PARTIAL"
        )
        payment_count = billing_invoice.receipts.filter(status=BillingDocumentStatus.POSTED).count()
    elif subscription is not None:
        unpaid_emis = Emi.objects.filter(
            subscription=subscription,
            status__in=[EmiStatus.PENDING, EmiStatus.OVERDUE],
        )
        bal = sum((e.amount or Decimal("0.00")) for e in unpaid_emis)
        balance_after_payment = f"{Decimal(bal):.2f}"
        payment_status = "PAID" if Decimal(bal) <= Decimal("0.00") else "PARTIAL"
        payment_count = Payment.objects.filter(subscription=subscription).count()

    ledger_type = getattr(obj, "source_type", None) or "MANUAL"

    return {
        "payment_method": payment_method,
        "payment_reference_no": payment_reference_no,
        "collected_by_username": collected_by_username,
        "balance_after_payment": balance_after_payment,
        "payment_status": payment_status,
        "payment_count": payment_count,
        "ledger_type": ledger_type,
    }


class ReceiptDocumentSerializer(serializers.ModelSerializer):
    posted_journal_entry_no = serializers.CharField(source="posted_journal_entry.entry_no", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    cash_counter_code = serializers.CharField(source="cash_counter.code", read_only=True)
    cash_counter_name = serializers.CharField(source="cash_counter.name", read_only=True)
    finance_account_name = serializers.CharField(source="finance_account.name", read_only=True)
    direct_sale_no = serializers.CharField(source="direct_sale.sale_no", read_only=True)
    billing_invoice_no = serializers.CharField(source="billing_invoice.document_no", read_only=True)
    subscription_number = serializers.CharField(source="subscription.subscription_number", read_only=True)
    payment_method = serializers.SerializerMethodField()
    payment_reference_no = serializers.SerializerMethodField()
    collected_by_username = serializers.SerializerMethodField()
    balance_after_payment = serializers.SerializerMethodField()
    payment_status = serializers.SerializerMethodField()
    payment_count = serializers.SerializerMethodField()
    ledger_type = serializers.SerializerMethodField()

    def _payment_summary(self, obj) -> dict:
        cache_attr = "_cached_payment_summary"
        summary = getattr(obj, cache_attr, None)
        if summary is None:
            summary = resolve_receipt_payment_summary(obj)
            setattr(obj, cache_attr, summary)
        return summary

    def get_payment_method(self, obj):
        return self._payment_summary(obj)["payment_method"]

    def get_payment_reference_no(self, obj):
        return self._payment_summary(obj)["payment_reference_no"]

    def get_collected_by_username(self, obj):
        return self._payment_summary(obj)["collected_by_username"]

    def get_balance_after_payment(self, obj):
        return self._payment_summary(obj)["balance_after_payment"]

    def get_payment_status(self, obj):
        return self._payment_summary(obj)["payment_status"]

    def get_payment_count(self, obj):
        return self._payment_summary(obj)["payment_count"]

    def get_ledger_type(self, obj):
        return self._payment_summary(obj)["ledger_type"]

    class Meta:
        model = ReceiptDocument
        fields = [
            "id",
            "receipt_no",
            "receipt_type",
            "status",
            "receipt_date",
            "branch",
            "branch_code",
            "branch_name",
            "cash_counter",
            "cash_counter_code",
            "cash_counter_name",
            "finance_account",
            "finance_account_name",
            "billing_invoice",
            "billing_invoice_no",
            "direct_sale",
            "direct_sale_no",
            "billing_invoice_no",
            "subscription_number",
            "payment_method",
            "payment_reference_no",
            "collected_by_username",
            "balance_after_payment",
            "payment_status",
            "payment_count",
            "ledger_type",
            "customer",
            "subscription",
            "subscription_number",
            "payment",
            "source_type",
            "source_reference",
            "amount",
            "payment_method",
            "payment_reference_no",
            "collected_by_username",
            "balance_after_payment",
            "payment_status",
            "payment_count",
            "ledger_type",
            "customer_name_snapshot",
            "customer_phone_snapshot",
            "tax_profile_snapshot",
            "notes",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "printed_at",
            "printed_count",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "receipt_no",
            "direct_sale",
            "direct_sale_no",
            "billing_invoice_no",
            "subscription_number",
            "payment_method",
            "payment_reference_no",
            "collected_by_username",
            "balance_after_payment",
            "payment_status",
            "payment_count",
            "ledger_type",
            "source_type",
            "source_reference",
            "status",
            "posted_journal_entry",
            "posted_journal_entry_no",
            "printed_at",
            "printed_count",
            "created_at",
            "updated_at",
        ]

    def create(self, validated_data):
        return create_manual_receipt(
            receipt_date=validated_data["receipt_date"],
            finance_account_id=validated_data["finance_account"].id,
            amount=validated_data["amount"],
            receipt_type=validated_data["receipt_type"],
            billing_invoice_id=getattr(validated_data.get("billing_invoice"), "id", None),
            direct_sale_id=getattr(validated_data.get("direct_sale"), "id", None),
            customer_id=getattr(validated_data.get("customer"), "id", None),
            subscription_id=getattr(validated_data.get("subscription"), "id", None),
            payment_id=getattr(validated_data.get("payment"), "id", None),
            branch_id=getattr(validated_data.get("branch"), "id", None),
            cash_counter_id=getattr(validated_data.get("cash_counter"), "id", None),
            notes=validated_data.get("notes", ""),
            created_by=self.context["request"].user,
        )


class EmiPaymentReceiptGenerateSerializer(serializers.Serializer):
    finance_account_id = serializers.IntegerField(min_value=1)


class BillingInstallmentMirrorSerializer(serializers.ModelSerializer):
    subscription_id = serializers.IntegerField(source="billing_profile.subscription_id", read_only=True)
    customer_id = serializers.IntegerField(source="billing_profile.customer_id", read_only=True)
    product_id = serializers.IntegerField(source="billing_profile.product_id", read_only=True)

    class Meta:
        model = BillingInstallmentMirror
        fields = [
            "id",
            "billing_profile",
            "subscription_id",
            "customer_id",
            "product_id",
            "emi",
            "month_no",
            "due_date",
            "amount",
            "status_snapshot",
            "paid_amount_snapshot",
            "waived_amount_snapshot",
            "outstanding_amount_snapshot",
            "payment_count_snapshot",
            "last_payment_date",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields


class BillingSyncEventSerializer(serializers.ModelSerializer):
    performed_by_username = serializers.CharField(source="performed_by.username", read_only=True)

    class Meta:
        model = BillingSyncEvent
        fields = [
            "id",
            "billing_profile",
            "source_model",
            "source_id",
            "event_type",
            "status",
            "idempotency_key",
            "payload",
            "synced_at",
            "performed_by",
            "performed_by_username",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields


class BillingProfileSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_code = serializers.CharField(source="product.product_code", read_only=True)
    activation_state_label = serializers.CharField(
        source="get_activation_state_display",
        read_only=True,
    )
    installments = BillingInstallmentMirrorSerializer(many=True, read_only=True)
    latest_sync_event = serializers.SerializerMethodField()

    class Meta:
        model = BillingProfile
        fields = [
            "id",
            "subscription",
            "customer",
            "customer_name",
            "product",
            "product_name",
            "product_code",
            "activation_state",
            "activation_state_label",
            "delivery_gate_required",
            "delivery_gate_status",
            "invoice_eligible",
            "contract_reference_snapshot",
            "contract_start_date",
            "tenure_months",
            "contract_total",
            "monthly_amount",
            "paid_amount_snapshot",
            "waived_amount_snapshot",
            "remaining_amount_snapshot",
            "next_due_date",
            "next_due_amount",
            "product_code_snapshot",
            "product_name_snapshot",
            "activated_at",
            "last_synced_at",
            "last_synced_event",
            "latest_sync_event",
            "installments",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def get_latest_sync_event(self, obj):
        latest = obj.sync_events.order_by("-synced_at", "-id").first()
        if latest is None:
            return None
        return BillingSyncEventSerializer(latest, context=self.context).data

    def update(self, instance, validated_data):
        sync_subscription_billing_profile(
            subscription_id=instance.subscription_id,
            source_model="BillingProfile",
            source_id=str(instance.id),
            event_type="PROFILE_REFRESH",
            performed_by=self.context["request"].user,
        )
        instance.refresh_from_db()
        return instance


class CustomerDirectSaleReceiptSerializer(serializers.ModelSerializer):
    invoice_id = serializers.IntegerField(source="billing_invoice_id", read_only=True)
    invoice_number = serializers.CharField(source="billing_invoice.document_no", read_only=True)
    receipt_number = serializers.CharField(source="receipt_no", read_only=True)
    receipt_date = serializers.DateField(read_only=True)
    receipt_type = serializers.CharField(read_only=True)
    amount = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    status = serializers.CharField(read_only=True)
    payment_method = serializers.CharField(source="payment.method", read_only=True)
    reference_no = serializers.CharField(source="source_reference", read_only=True)
    receipt_pdf_url = serializers.SerializerMethodField()

    class Meta:
        model = ReceiptDocument
        fields = [
            "id",
            "invoice_id",
            "invoice_number",
            "receipt_number",
            "receipt_date",
            "receipt_type",
            "amount",
            "status",
            "payment_method",
            "reference_no",
            "receipt_pdf_url",
        ]
        read_only_fields = fields

    def get_receipt_pdf_url(self, obj):
        request = self.context.get("request")
        if request is None:
            return None
        return request.build_absolute_uri(f"/api/v1/customer/receipts/{obj.id}/pdf/")


class CustomerDirectSaleLineSerializer(serializers.ModelSerializer):
    product_id = serializers.IntegerField(source="product.id", read_only=True)
    product_name = serializers.CharField(source="product.name", read_only=True)
    product_image = serializers.SerializerMethodField()

    class Meta:
        model = DirectSaleLine
        fields = [
            "product_id",
            "product_name",
            "product_image",
            "description",
            "quantity",
            "unit_price",
            "discount_amount",
            "taxable_value",
            "gst_rate",
            "cgst_amount",
            "sgst_amount",
            "igst_amount",
            "line_total",
            "unit_of_measure_snapshot",
            "hsn_sac_code",
        ]
        read_only_fields = fields

    def get_product_image(self, obj):
        if not getattr(obj, "product", None) or not getattr(obj.product, "image", None):
            return None
        from api.v1.serializers.media import serialize_media_url
        return serialize_media_url(self.context.get("request"), obj.product.image)


class CustomerDirectSaleListSerializer(serializers.ModelSerializer):
    document_number = serializers.CharField(source="sale_no", read_only=True)
    invoice_number = serializers.SerializerMethodField()
    paid_amount = serializers.DecimalField(source="received_total", max_digits=12, decimal_places=2, read_only=True)
    outstanding_amount = serializers.SerializerMethodField()
    penalty_outstanding = serializers.SerializerMethodField()
    total_due_with_penalty = serializers.SerializerMethodField()
    delivery_status = serializers.SerializerMethodField()
    item_count = serializers.SerializerMethodField()
    item_names = serializers.SerializerMethodField()
    detail_url = serializers.SerializerMethodField()
    invoice_pdf_url = serializers.SerializerMethodField()

    class Meta:
        model = DirectSale
        fields = [
            "id",
            "document_number",
            "invoice_number",
            "sale_date",
            "outstanding_due_date",
            "status",
            "grand_total",
            "paid_amount",
            "outstanding_amount",
            "penalty_outstanding",
            "total_due_with_penalty",
            "delivery_required",
            "delivery_status",
            "item_count",
            "item_names",
            "detail_url",
            "invoice_pdf_url",
        ]
        read_only_fields = fields

    def _open_penalty_decimal(self, obj) -> Decimal:
        from billing.models import OutstandingPenalty, OutstandingPenaltyStatus

        pens = OutstandingPenalty.objects.filter(
            direct_sale_id=obj.id,
            status__in=[OutstandingPenaltyStatus.ASSESSED, OutstandingPenaltyStatus.PARTIALLY_PAID],
        )
        return sum((Decimal(str(p.balance_remaining)) for p in pens), Decimal("0.00")).quantize(Decimal("0.01"))

    def get_penalty_outstanding(self, obj):
        return self._open_penalty_decimal(obj)

    def get_total_due_with_penalty(self, obj):
        return (Decimal(str(self.get_outstanding_amount(obj))) + self._open_penalty_decimal(obj)).quantize(Decimal("0.01"))

    def get_invoice_number(self, obj):
        invoice = getattr(obj, "_customer_invoice", None)
        return getattr(invoice, "document_no", None) if invoice is not None else None

    def get_outstanding_amount(self, obj):
        if not is_direct_sale_customer_active(obj):
            return Decimal("0.00")
        outstanding = Decimal(str(obj.grand_total or "0.00")) - Decimal(str(obj.received_total or "0.00"))
        if outstanding < Decimal("0.00"):
            return Decimal("0.00")
        return outstanding.quantize(Decimal("0.01"))

    def get_delivery_status(self, obj):
        if not obj.delivery_required:
            return "NOT_REQUIRED"
        status_value = (obj.status or "").upper()
        if status_value == "DELIVERED":
            return "DELIVERED"
        return "PENDING"

    def get_item_count(self, obj):
        return len(getattr(obj, "_customer_lines", []))

    def get_item_names(self, obj):
        lines = getattr(obj, "_customer_lines", [])
        names = []
        for line in lines[:3]:
            label = (line.description or "").strip()
            if label:
                names.append(label)
        return names

    def get_detail_url(self, obj):
        request = self.context.get("request")
        if request is None:
            return f"/customer/direct-sales/{obj.id}"
        return request.build_absolute_uri(f"/customer/direct-sales/{obj.id}")

    def get_invoice_pdf_url(self, obj):
        invoice = getattr(obj, "_customer_invoice", None) or obj.billing_invoices.order_by("-id").first()
        if invoice is None:
            return None
        request = self.context.get("request")
        if request is None:
            return f"/api/v1/customer/invoices/{invoice.id}/pdf/"
        return request.build_absolute_uri(f"/api/v1/customer/invoices/{invoice.id}/pdf/")


class CustomerDirectSaleDetailSerializer(serializers.ModelSerializer):
    document_number = serializers.CharField(source="sale_no", read_only=True)
    invoice_number = serializers.SerializerMethodField()
    invoice_date = serializers.SerializerMethodField()
    tax_mode = serializers.CharField(read_only=True)
    paid_amount = serializers.DecimalField(source="received_total", max_digits=12, decimal_places=2, read_only=True)
    outstanding_amount = serializers.SerializerMethodField()
    penalty_outstanding = serializers.SerializerMethodField()
    total_due_with_penalty = serializers.SerializerMethodField()
    status = serializers.CharField(read_only=True)
    delivery_status = serializers.SerializerMethodField()
    customer_snapshot = serializers.SerializerMethodField()
    delivery_snapshot = serializers.SerializerMethodField()
    line_items = serializers.SerializerMethodField()
    receipts = serializers.SerializerMethodField()
    invoice_pdf_url = serializers.SerializerMethodField()

    class Meta:
        model = DirectSale
        fields = [
            "id",
            "document_number",
            "invoice_number",
            "invoice_date",
            "sale_date",
            "outstanding_due_date",
            "status",
            "tax_mode",
            "customer_gstin",
            "customer_snapshot_place_of_supply",
            "customer_snapshot",
            "delivery_required",
            "delivery_status",
            "delivery_snapshot",
            "line_items",
            "subtotal",
            "discount_total",
            "taxable_total",
            "tax_total",
            "grand_total",
            "paid_amount",
            "outstanding_amount",
            "penalty_outstanding",
            "total_due_with_penalty",
            "receipts",
            "invoice_pdf_url",
        ]
        read_only_fields = fields

    def _open_penalty_decimal(self, obj) -> Decimal:
        from billing.models import OutstandingPenalty, OutstandingPenaltyStatus

        pens = OutstandingPenalty.objects.filter(
            direct_sale_id=obj.id,
            status__in=[OutstandingPenaltyStatus.ASSESSED, OutstandingPenaltyStatus.PARTIALLY_PAID],
        )
        return sum((Decimal(str(p.balance_remaining)) for p in pens), Decimal("0.00")).quantize(Decimal("0.01"))

    def get_penalty_outstanding(self, obj):
        return self._open_penalty_decimal(obj)

    def get_total_due_with_penalty(self, obj):
        return (Decimal(str(self.get_outstanding_amount(obj))) + self._open_penalty_decimal(obj)).quantize(Decimal("0.01"))

    def get_invoice_number(self, obj):
        invoice = getattr(obj, "_customer_invoice", None)
        return getattr(invoice, "document_no", None) if invoice is not None else None

    def get_invoice_date(self, obj):
        invoice = getattr(obj, "_customer_invoice", None)
        return getattr(invoice, "invoice_date", None) if invoice is not None else None

    def get_outstanding_amount(self, obj):
        if not is_direct_sale_customer_active(obj):
            return Decimal("0.00")
        outstanding = Decimal(str(obj.grand_total or "0.00")) - Decimal(str(obj.received_total or "0.00"))
        if outstanding < Decimal("0.00"):
            return Decimal("0.00")
        return outstanding.quantize(Decimal("0.01"))

    def get_delivery_status(self, obj):
        if not obj.delivery_required:
            return "NOT_REQUIRED"
        status_value = (obj.status or "").upper()
        if status_value == "DELIVERED":
            return "DELIVERED"
        return "PENDING"

    def get_customer_snapshot(self, obj):
        customer = getattr(obj, "customer", None)
        return {
            "name": (obj.customer_name_snapshot or "").strip() or getattr(customer, "name", ""),
            "phone": (obj.customer_phone_snapshot or "").strip() or getattr(customer, "phone", ""),
            "email": (obj.customer_snapshot_email or "").strip() or getattr(getattr(customer, "user", None), "email", ""),
            "billing_address_line1": (obj.customer_snapshot_billing_address_line1 or "").strip() or getattr(customer, "address", ""),
            "billing_address_line2": (obj.customer_snapshot_billing_address_line2 or "").strip(),
            "city": (obj.customer_snapshot_city or "").strip() or getattr(customer, "city", ""),
            "district": (obj.customer_snapshot_district or "").strip(),
            "state": (obj.customer_snapshot_state or "").strip() or getattr(customer, "state", ""),
            "pincode": (obj.customer_snapshot_pincode or "").strip() or getattr(customer, "pincode", ""),
            "address": (obj.customer_snapshot_billing_address_line1 or "").strip() or getattr(customer, "address", ""),
        }

    def get_delivery_snapshot(self, obj):
        if not obj.delivery_required:
            return None
        customer = getattr(obj, "customer", None)
        addr1 = (
            (obj.delivery_snapshot_address_line1 or "").strip()
            or (obj.customer_snapshot_billing_address_line1 or "").strip()
            or (getattr(customer, "address", "") or "").strip()
        )
        addr2 = (
            (obj.delivery_snapshot_address_line2 or "").strip()
            or (obj.customer_snapshot_billing_address_line2 or "").strip()
        )
        city = (
            (obj.delivery_snapshot_city or "").strip()
            or (obj.customer_snapshot_city or "").strip()
            or (getattr(customer, "city", "") or "").strip()
        )
        district = (
            (obj.delivery_snapshot_district or "").strip()
            or (obj.customer_snapshot_district or "").strip()
        )
        state = (
            (obj.delivery_snapshot_state or "").strip()
            or (obj.customer_snapshot_state or "").strip()
            or (getattr(customer, "state", "") or "").strip()
        )
        pincode = (
            (obj.delivery_snapshot_pincode or "").strip()
            or (obj.customer_snapshot_pincode or "").strip()
            or (getattr(customer, "pincode", "") or "").strip()
        )
        return {
            "address_line1": addr1,
            "address_line2": addr2,
            "city": city,
            "district": district,
            "state": state,
            "pincode": pincode,
            "delivery_reference": (obj.delivery_reference or "").strip(),
        }

    def get_line_items(self, obj):
        lines = getattr(obj, "_customer_lines", [])
        serializer = CustomerDirectSaleLineSerializer(lines, many=True, context=self.context)
        return serializer.data

    def get_receipts(self, obj):
        receipts = getattr(obj, "_customer_receipts", [])
        serializer = CustomerDirectSaleReceiptSerializer(receipts, many=True, context=self.context)
        return serializer.data

    def get_invoice_pdf_url(self, obj):
        invoice = getattr(obj, "_customer_invoice", None) or obj.billing_invoices.order_by("-id").first()
        if invoice is None:
            return None
        request = self.context.get("request")
        if request is None:
            return f"/api/v1/customer/invoices/{invoice.id}/pdf/"
        return request.build_absolute_uri(f"/api/v1/customer/invoices/{invoice.id}/pdf/")


class CustomerDirectSaleSummarySerializer(serializers.Serializer):
    total_direct_sale_invoices = serializers.IntegerField()
    total_outstanding_direct_sale_dues = serializers.DecimalField(max_digits=12, decimal_places=2)
    total_paid_direct_sale_amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    overdue_direct_sale_count = serializers.IntegerField()
    latest_direct_sale_invoice = serializers.DictField(allow_null=True)


class B2BVendorSaleLineSerializer(serializers.ModelSerializer):
    product_id = serializers.IntegerField(write_only=True, required=False)
    product = serializers.PrimaryKeyRelatedField(read_only=True)
    inventory_item = serializers.PrimaryKeyRelatedField(read_only=True)
    product_name = serializers.SerializerMethodField()
    thumbnail_url = serializers.SerializerMethodField()
    attributes = serializers.SerializerMethodField()

    class Meta:
        model = B2BVendorSaleLine
        fields = [
            "id",
            "product",
            "product_id",
            "product_name",
            "thumbnail_url",
            "attributes",
            "inventory_item",
            "item_type_snapshot",
            "product_code_snapshot",
            "sku_snapshot",
            "unit_of_measure_snapshot",
            "hsn_sac_code",
            "description",
            "quantity",
            "retail_price_snapshot",
            "wholesale_price_snapshot",
            "cost_price_snapshot",
            "cost_source",
            "unit_price",
            "discount_amount",
            "taxable_value",
            "gst_rate",
            "cgst_amount",
            "sgst_amount",
            "igst_amount",
            "line_total",
            "cogs_total",
            "gross_profit",
        ]
        read_only_fields = [
            "id",
            "product",
            "product_name",
            "thumbnail_url",
            "attributes",
            "inventory_item",
            "item_type_snapshot",
            "product_code_snapshot",
            "sku_snapshot",
            "unit_of_measure_snapshot",
            "retail_price_snapshot",
            "wholesale_price_snapshot",
            "cost_price_snapshot",
            "cost_source",
            "taxable_value",
            "cgst_amount",
            "sgst_amount",
            "igst_amount",
            "line_total",
            "cogs_total",
            "gross_profit",
        ]
        extra_kwargs = {
            "description": {"required": False, "allow_blank": True},
            "unit_price": {"required": False},
        }

    def get_product_name(self, obj):
        prod = getattr(obj, "product", None)
        return resolve_operational_product_display_name(prod) if prod else (getattr(obj, "description", "") or "")

    def get_thumbnail_url(self, obj):
        prod = getattr(obj, "product", None)
        return resolve_operational_product_image_url(prod, request=self.context.get("request")) if prod else None

    def get_attributes(self, obj):
        prod = getattr(obj, "product", None)
        return resolve_operational_product_attributes(prod) if prod else {}


class B2BVendorSalePaymentSerializer(serializers.ModelSerializer):
    finance_account_name = serializers.CharField(source="finance_account.name", read_only=True, default=None)
    journal_entry_no = serializers.CharField(source="posted_journal_entry.entry_no", read_only=True, default=None)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = B2BVendorSalePayment
        fields = [
            "id",
            "receipt_no",
            "b2b_sale",
            "vendor",
            "payment_date",
            "payment_kind",
            "finance_account",
            "finance_account_name",
            "payment_method",
            "reference_no",
            "amount",
            "status",
            "notes",
            "posted_journal_entry",
            "journal_entry_no",
            "created_by",
            "created_by_name",
            "created_at",
        ]

    def get_created_by_name(self, obj):
        user = getattr(obj, "created_by", None)
        if not user:
            return None
        return getattr(user, "name", None) or getattr(user, "username", None) or getattr(user, "email", None)


class B2BVendorSalePaymentCreateSerializer(serializers.Serializer):
    payment_date = serializers.DateField(required=False, allow_null=True)
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    payment_kind = serializers.ChoiceField(
        choices=B2BVendorSalePaymentKind.choices,
        default=B2BVendorSalePaymentKind.RECEIPT,
    )
    finance_account_id = serializers.IntegerField(required=False, allow_null=True)
    payment_method = serializers.CharField(max_length=30, required=False, default="CASH")
    reference_no = serializers.CharField(max_length=80, required=False, allow_blank=True, default="")
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class B2BVendorSaleCancelSerializer(serializers.Serializer):
    reason = serializers.CharField(required=False, allow_blank=True, default="")


class B2BVendorSaleSerializer(serializers.ModelSerializer):
    lines = B2BVendorSaleLineSerializer(many=True)
    payments = B2BVendorSalePaymentSerializer(many=True, read_only=True)
    vendor_id = serializers.IntegerField(write_only=True, required=False, allow_null=True)
    party_mode = serializers.ChoiceField(
        choices=["EXISTING", "NEW", "WALK_IN"],
        write_only=True,
        required=False,
    )
    walkin_create_vendor_profile = serializers.BooleanField(write_only=True, required=False, default=False)
    buyer_name = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    buyer_phone = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    buyer_gstin = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    buyer_address = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    buyer_state_code = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    new_vendor_name = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    new_vendor_phone = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    new_vendor_email = serializers.EmailField(write_only=True, required=False, allow_blank=True, default="")
    new_vendor_gstin = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    new_vendor_address = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    new_vendor_state_code = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    new_vendor_state_name = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")
    auto_post = serializers.BooleanField(write_only=True, required=False, default=False)
    allow_negative_stock = serializers.BooleanField(write_only=True, required=False, default=False)
    initial_payment = B2BVendorSalePaymentCreateSerializer(write_only=True, required=False, allow_null=True)
    stock_location_name = serializers.CharField(source="stock_location.name", read_only=True, default=None)
    journal_entry_no = serializers.CharField(source="posted_journal_entry.entry_no", read_only=True, default=None)
    cogs_journal_entry_no = serializers.CharField(source="cogs_journal_entry.entry_no", read_only=True, default=None)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)
    revenue_account = serializers.SerializerMethodField()
    stock_movements = serializers.SerializerMethodField()

    class Meta:
        model = B2BVendorSale
        fields = [
            "id",
            "bill_no",
            "sale_date",
            "due_date",
            "financial_year",
            "vendor",
            "vendor_id",
            "buyer_type",
            "branch",
            "branch_name",
            "stock_location",
            "stock_location_name",
            "transaction_kind",
            "status",
            "tax_mode",
            "tax_calculation_mode",
            "subtotal",
            "discount_total",
            "taxable_total",
            "cgst_total",
            "sgst_total",
            "igst_total",
            "tax_total",
            "grand_total",
            "cogs_total",
            "gross_profit",
            "received_total",
            "balance_total",
            "vendor_name_snapshot",
            "vendor_code_snapshot",
            "vendor_phone_snapshot",
            "vendor_gstin_snapshot",
            "vendor_address_snapshot",
            "vendor_state_code_snapshot",
            "place_of_supply_state_code",
            "tax_profile_snapshot",
            "reference_no",
            "notes",
            "terms",
            "posted_journal_entry",
            "journal_entry_no",
            "cogs_journal_entry",
            "cogs_journal_entry_no",
            "revenue_account",
            "stock_movements",
            "posted_at",
            "cancelled_at",
            "cancel_reason",
            "created_at",
            "updated_at",
            "lines",
            "payments",
            "party_mode",
            "walkin_create_vendor_profile",
            "buyer_name",
            "buyer_phone",
            "buyer_gstin",
            "buyer_address",
            "buyer_state_code",
            "new_vendor_name",
            "new_vendor_phone",
            "new_vendor_email",
            "new_vendor_gstin",
            "new_vendor_address",
            "new_vendor_state_code",
            "new_vendor_state_name",
            "auto_post",
            "allow_negative_stock",
            "initial_payment",
        ]
        read_only_fields = [
            "id",
            "bill_no",
            "financial_year",
            "status",
            "subtotal",
            "discount_total",
            "taxable_total",
            "cgst_total",
            "sgst_total",
            "igst_total",
            "tax_total",
            "grand_total",
            "cogs_total",
            "gross_profit",
            "received_total",
            "balance_total",
            "vendor_name_snapshot",
            "vendor_code_snapshot",
            "vendor_phone_snapshot",
            "vendor_gstin_snapshot",
            "vendor_address_snapshot",
            "vendor_state_code_snapshot",
            "tax_profile_snapshot",
            "posted_journal_entry",
            "cogs_journal_entry",
            "posted_at",
            "cancelled_at",
            "cancel_reason",
            "created_at",
            "updated_at",
        ]
        extra_kwargs = {
            "vendor": {"required": False, "allow_null": True},
            "buyer_type": {"required": False},
        }

    def get_revenue_account(self, obj):
        if obj.posted_journal_entry_id:
            for jline in obj.posted_journal_entry.lines.all():
                if (
                    Decimal(str(jline.credit_amount or "0.00")) > Decimal("0.00")
                    and getattr(jline.chart_account, "account_type", "") == "INCOME"
                ):
                    return {
                        "code": jline.chart_account.code,
                        "name": jline.chart_account.name,
                    }
        return {"code": "B2B-4000", "name": "B2B Wholesale Sales Revenue"}

    def get_stock_movements(self, obj):
        view = self.context.get("view")
        if getattr(view, "action", None) != "retrieve":
            return []
        if obj.status not in {B2BVendorSaleStatus.POSTED, B2BVendorSaleStatus.CANCELLED}:
            return []
        from inventory.models import StockLedger

        ref_ids = [f"{obj.id}:{ln.id}" for ln in obj.lines.all()]
        if not ref_ids:
            return []
        rows = (
            StockLedger.objects.filter(
                reference_model__in=["B2BVendorSaleLine", "B2BVendorSaleLineCancel"],
                reference_id__in=ref_ids,
            )
            .select_related("inventory_item", "inventory_item__product", "stock_location")
            .order_by("id")
        )
        return [
            {
                "id": row.id,
                "movement_date": row.movement_date.isoformat(),
                "movement_type": row.movement_type,
                "quantity_in": f"{Decimal(str(row.quantity_in or '0.000')):.3f}",
                "quantity_out": f"{Decimal(str(row.quantity_out or '0.000')):.3f}",
                "sku": getattr(row.inventory_item, "sku", "") or "",
                "product_name": getattr(getattr(row.inventory_item, "product", None), "name", "") or "",
                "stock_location_name": getattr(row.stock_location, "name", "") or row.warehouse_name or "",
                "reference_model": row.reference_model,
                "notes": row.notes or "",
            }
            for row in rows
        ]

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if not self.instance:
            party_mode = str(attrs.get("party_mode") or "").strip().upper()
            buyer_type = attrs.get("buyer_type")
            has_existing_vendor = bool(attrs.get("vendor") or attrs.get("vendor_id"))
            if not party_mode:
                if has_existing_vendor:
                    party_mode = "EXISTING"
                elif buyer_type == B2BBuyerType.WALKIN_UNREGISTERED:
                    party_mode = "WALK_IN"
                elif (attrs.get("new_vendor_name") or "").strip():
                    party_mode = "NEW"
                elif (attrs.get("buyer_name") or "").strip():
                    party_mode = "WALK_IN"
            if party_mode == "EXISTING" and not has_existing_vendor:
                raise serializers.ValidationError({"vendor": "Vendor is required in Existing Vendor mode."})
            elif party_mode == "NEW" and not (attrs.get("new_vendor_name") or attrs.get("buyer_name") or "").strip():
                raise serializers.ValidationError({"new_vendor_name": "Vendor / business name is required."})
            elif party_mode == "WALK_IN" and not (attrs.get("buyer_name") or attrs.get("new_vendor_name") or "").strip():
                raise serializers.ValidationError({"buyer_name": "Buyer / business name is required for walk-in B2B bills."})
            elif not party_mode:
                raise serializers.ValidationError({"vendor": "Select a Vendor, create a New Vendor, or enter a Walk-in B2B buyer name."})
            if not attrs.get("lines"):
                raise serializers.ValidationError({"lines": "At least one product line is required."})
        return attrs

    def create(self, validated_data):
        from billing.services.b2b_vendor_sale_service import create_b2b_vendor_sale

        request = self.context.get("request")
        auto_post = bool(validated_data.pop("auto_post", False))
        return create_b2b_vendor_sale(
            payload=validated_data,
            created_by=getattr(request, "user", None),
            auto_post=auto_post,
        )

    def update(self, instance, validated_data):
        from billing.services.b2b_vendor_sale_service import update_b2b_vendor_sale

        request = self.context.get("request")
        validated_data.pop("auto_post", None)
        validated_data.pop("allow_negative_stock", None)
        validated_data.pop("initial_payment", None)
        return update_b2b_vendor_sale(
            b2b_sale_id=instance.id,
            payload=validated_data,
            updated_by=getattr(request, "user", None),
        )


class B2BQuickStockInSerializer(serializers.Serializer):
    product_id = serializers.IntegerField()
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3)
    unit_cost = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    stock_location_id = serializers.IntegerField(required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True, default="")
