from __future__ import annotations

from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q
from django.utils import timezone

from accounting.models import DocumentSequence, FinanceAccount, JournalEntry
from inventory.models import InventoryItem
from customers.models import Customer
from payments.models import Emi, Payment
from subscriptions.enums import FulfillmentStatus
from products_core.models import Product
from contracts.models import Subscription

MONEY_ZERO = Decimal("0.00")
QUANTITY_ZERO = Decimal("0.000")


def _default_branch():
    try:
        from branch_control.services.branch_service import default_branch_for_model

        return default_branch_for_model()
    except Exception:
        return None


def _status_transition_blocked(previous_status: str | None, next_status: str | None, *, allowed: set[tuple[str, str]]) -> bool:
    if previous_status is None:
        return False
    if previous_status == next_status:
        return False
    return (previous_status, next_status) not in allowed


def _immutable_status_guard(instance, *, immutable_statuses: set[str], allowed: set[tuple[str, str]] | None = None):
    if not instance.pk:
        return
    existing = instance.__class__.objects.filter(pk=instance.pk).only("status").first()
    if existing is None or existing.status not in immutable_statuses:
        return
    if _status_transition_blocked(existing.status, getattr(instance, "status", None), allowed=allowed or set()):
        raise ValidationError({"status": f"{instance.__class__.__name__} is immutable once it reaches {existing.status}."})


class BillingTimeStampedModel(models.Model):
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class BillingChannel(models.TextChoices):
    RETAIL = "RETAIL", "Retail"
    EMI = "EMI", "EMI"
    ADJUSTMENT = "ADJUSTMENT", "Adjustment"
    OTHER = "OTHER", "Other"


class BillingTaxMode(models.TextChoices):
    GST = "GST", "GST"
    NON_GST = "NON_GST", "Non-GST"


class BillingDocumentStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"
    VOID = "VOID", "Void"


class BillingInvoiceType(models.TextChoices):
    INVOICE = "INVOICE", "Invoice"
    PROFORMA = "PROFORMA", "Proforma"
    DEMAND_NOTE = "DEMAND_NOTE", "Demand Note"


class ReceiptType(models.TextChoices):
    RETAIL_RECEIPT = "RETAIL_RECEIPT", "Retail Receipt"
    EMI_PAYMENT_RECEIPT = "EMI_PAYMENT_RECEIPT", "EMI Payment Receipt"


class BillingActivationState(models.TextChoices):
    PENDING_DELIVERY = "PENDING_DELIVERY", "Pending Delivery"
    READY = "READY", "Ready"
    ACTIVE = "ACTIVE", "Active"
    RETURN_HOLD = "RETURN_HOLD", "Return Hold"
    COMPLETED = "COMPLETED", "Completed"
    CANCELLED = "CANCELLED", "Cancelled"


class BillingSyncEventStatus(models.TextChoices):
    SYNCED = "SYNCED", "Synced"
    SKIPPED = "SKIPPED", "Skipped"
    FAILED = "FAILED", "Failed"


class BillingSourceType(models.TextChoices):
    MANUAL = "MANUAL", "Manual"
    DIRECT_SALE = "DIRECT_SALE", "Direct Sale"
    SUBSCRIPTION = "SUBSCRIPTION", "Subscription"
    DELIVERY = "DELIVERY", "Delivery"
    PAYMENT = "PAYMENT", "Payment"
    NOTE_ADJUSTMENT = "NOTE_ADJUSTMENT", "Note Adjustment"


class OutstandingPenaltyMode(models.TextChoices):
    MANUAL_ONLY = "MANUAL_ONLY", "Manual Only"
    FIXED = "FIXED", "Fixed Amount"
    PERCENT = "PERCENT", "Percentage of Balance"
    DAILY_FIXED = "DAILY_FIXED", "Daily Fixed Rate"


class OutstandingPenaltyStatus(models.TextChoices):
    ASSESSED = "ASSESSED", "Assessed"
    PARTIALLY_PAID = "PARTIALLY_PAID", "Partially Paid"
    PAID = "PAID", "Paid"
    WAIVED = "WAIVED", "Waived"


class CollectionIntervalUnit(models.TextChoices):
    DAYS = "DAYS", "Days (e.g. Every 30 Days)"
    MONTHS = "MONTHS", "Calendar Months"


class DirectSaleInstallmentStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    PARTIAL = "PARTIAL", "Partially Paid"
    PAID = "PAID", "Paid"
    SUPERSEDED = "SUPERSEDED", "Superseded"


class DirectSaleStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    CONFIRMED = "CONFIRMED", "Confirmed"
    DELIVERED = "DELIVERED", "Delivered"
    INVOICED = "INVOICED", "Invoiced"
    CANCELLED = "CANCELLED", "Cancelled"
    # Additive lifecycle states for post-invoice reversal/archive workflows.
    CANCELLED_PRE_INVOICE = "CANCELLED_PRE_INVOICE", "Cancelled (Pre-invoice)"
    CANCELLED_AFTER_DELIVERY = "CANCELLED_AFTER_DELIVERY", "Cancelled (After delivery)"
    REVERSED_POST_INVOICE = "REVERSED_POST_INVOICE", "Reversed (Post-invoice)"
    RETURNED = "RETURNED", "Returned"
    EXCHANGED_CLOSED = "EXCHANGED_CLOSED", "Exchange closed"
    ARCHIVED = "ARCHIVED", "Archived"


class DirectSale(BillingTimeStampedModel):
    class CustomerGstType(models.TextChoices):
        UNREGISTERED_CONSUMER = "UNREGISTERED_CONSUMER", "Unregistered Consumer"
        REGISTERED_BUSINESS = "REGISTERED_BUSINESS", "Registered Business"

    class TaxCalculationMode(models.TextChoices):
        NON_GST = "NON_GST", "Non-GST"
        GST_INCLUSIVE = "GST_INCLUSIVE", "GST Inclusive"
        GST_EXCLUSIVE = "GST_EXCLUSIVE", "GST Exclusive"

    sale_no = models.CharField(max_length=40, unique=True, null=True, blank=True, db_index=True)
    sale_date = models.DateField(db_index=True)
    financial_year = models.CharField(max_length=9, db_index=True)
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="direct_sales",
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sales",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sales",
    )
    cash_counter = models.ForeignKey(
        "branch_control.CashCounter",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sales",
    )
    status = models.CharField(
        max_length=32,
        choices=DirectSaleStatus.choices,
        default=DirectSaleStatus.DRAFT,
        db_index=True,
    )
    tax_mode = models.CharField(
        max_length=10,
        choices=BillingTaxMode.choices,
        default=BillingTaxMode.NON_GST,
        db_index=True,
    )
    tax_calculation_mode = models.CharField(
        max_length=20,
        choices=TaxCalculationMode.choices,
        default=TaxCalculationMode.NON_GST,
        db_index=True,
    )
    customer_gst_type = models.CharField(
        max_length=32,
        choices=CustomerGstType.choices,
        default=CustomerGstType.UNREGISTERED_CONSUMER,
        db_index=True,
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sales",
    )
    delivery_required = models.BooleanField(default=False, db_index=True)
    delivery_reference = models.CharField(max_length=64, blank=True, default="")
    delivered_at = models.DateTimeField(null=True, blank=True, db_index=True)
    confirmed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="confirmed_direct_sales",
    )
    confirmed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    invoiced_at = models.DateTimeField(null=True, blank=True, db_index=True)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    discount_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    taxable_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    grand_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    received_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    balance_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    customer_name_snapshot = models.CharField(max_length=160, blank=True, default="")
    customer_phone_snapshot = models.CharField(max_length=20, blank=True, default="")
    customer_snapshot_email = models.EmailField(blank=True, default="")
    customer_snapshot_billing_address_line1 = models.CharField(max_length=255, blank=True, default="")
    customer_snapshot_billing_address_line2 = models.CharField(max_length=255, blank=True, default="")
    customer_snapshot_city = models.CharField(max_length=120, blank=True, default="")
    customer_snapshot_district = models.CharField(max_length=120, blank=True, default="")
    customer_snapshot_state = models.CharField(max_length=120, blank=True, default="")
    customer_snapshot_pincode = models.CharField(max_length=20, blank=True, default="")
    customer_gstin = models.CharField(max_length=20, null=True, blank=True, db_index=True)
    customer_snapshot_place_of_supply = models.CharField(max_length=120, blank=True, default="")
    delivery_snapshot_address_line1 = models.CharField(max_length=255, blank=True, default="")
    delivery_snapshot_address_line2 = models.CharField(max_length=255, blank=True, default="")
    delivery_snapshot_city = models.CharField(max_length=120, blank=True, default="")
    delivery_snapshot_district = models.CharField(max_length=120, blank=True, default="")
    delivery_snapshot_state = models.CharField(max_length=120, blank=True, default="")
    delivery_snapshot_pincode = models.CharField(max_length=20, blank=True, default="")
    kitting_checklist_verified = models.BooleanField(
        default=False,
        db_index=True,
        help_text="True when warehouse kitting checklist is verified prior to dispatch.",
    )
    kitting_verified_at = models.DateTimeField(null=True, blank=True)
    kitting_verified_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="kitting_verified_direct_sales",
    )
    kitting_notes = models.TextField(blank=True, default="")
    idempotency_key = models.CharField(max_length=255, unique=True, null=True, blank=True, db_index=True)
    idempotency_payload_hash = models.CharField(max_length=64, blank=True, default="")
    tax_profile_snapshot = models.JSONField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    authorized_signature = models.TextField(blank=True, default="")
    authorized_signed_at = models.DateTimeField(null=True, blank=True)
    customer_signature = models.TextField(blank=True, default="")
    customer_signed_at = models.DateTimeField(null=True, blank=True)
    signature_metadata = models.JSONField(default=dict, blank=True)
    # Off-ledger Transport-Only Fare Memo (never posted to company accounts/invoice)
    van_number = models.CharField(max_length=60, blank=True, default="")
    transport_boy_name = models.CharField(max_length=120, blank=True, default="")
    transport_boy_phone = models.CharField(max_length=30, blank=True, default="")
    van_fare = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    transport_notes = models.TextField(blank=True, default="")
    # Scheduled collection date & manual overdue penalty setup for direct-sale credit/outstanding
    outstanding_due_date = models.DateField(null=True, blank=True, db_index=True)
    collection_installments_count = models.PositiveIntegerField(default=1)
    collection_interval_value = models.PositiveIntegerField(default=30)
    collection_interval_unit = models.CharField(
        max_length=12,
        choices=CollectionIntervalUnit.choices,
        default=CollectionIntervalUnit.DAYS,
    )
    collection_schedule_notes = models.TextField(blank=True, default="")
    penalty_enabled = models.BooleanField(default=False)
    penalty_mode = models.CharField(
        max_length=24,
        choices=OutstandingPenaltyMode.choices,
        default=OutstandingPenaltyMode.MANUAL_ONLY,
    )
    penalty_rate_or_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    penalty_grace_days = models.PositiveIntegerField(default=0)
    penalty_notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "billing_direct_sales"
        ordering = ["-sale_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["sale_date", "status", "customer"]),
            models.Index(fields=["delivery_required", "status"]),
            models.Index(fields=["branch", "sale_date", "status"]),
            models.Index(fields=["outstanding_due_date", "status"]),
        ]

    def clean(self):
        errors = {}
        computed_balance = Decimal(str(self.grand_total or MONEY_ZERO)) - Decimal(
            str(self.received_total or MONEY_ZERO)
        )
        if computed_balance < MONEY_ZERO:
            errors["received_total"] = "Received total cannot exceed grand total."
        elif self.balance_total != computed_balance:
            errors["balance_total"] = "Balance total must equal grand total minus received total."
        if not self.customer_id and not (self.customer_name_snapshot or "").strip():
            errors["customer_name_snapshot"] = "Walk-in or customer name is required."
        if self.cash_counter_id:
            counter_branch_id = getattr(self.cash_counter, "branch_id", None)
            if self.branch_id and counter_branch_id and self.branch_id != counter_branch_id:
                errors["cash_counter"] = "Selected cash counter must belong to the same branch."
        if self.finance_account_id:
            finance_kind = (getattr(self.finance_account, "kind", "") or "").upper()
            finance_branch_id = getattr(self.finance_account, "branch_id", None)
            if (
                finance_kind == "CASH"
                and self.branch_id
                and finance_branch_id
                and self.branch_id != finance_branch_id
            ):
                errors["finance_account"] = "Selected finance account must belong to the sale branch."
        if self.delivery_required and self.status == DirectSaleStatus.DELIVERED and not self.delivered_at:
            errors["delivered_at"] = "Delivered sales must store the delivery timestamp."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                DirectSaleStatus.INVOICED,
                DirectSaleStatus.CANCELLED,
                DirectSaleStatus.CANCELLED_PRE_INVOICE,
                DirectSaleStatus.CANCELLED_AFTER_DELIVERY,
                DirectSaleStatus.REVERSED_POST_INVOICE,
                DirectSaleStatus.RETURNED,
                DirectSaleStatus.EXCHANGED_CLOSED,
                DirectSaleStatus.ARCHIVED,
            },
            allowed={
                (DirectSaleStatus.INVOICED, DirectSaleStatus.REVERSED_POST_INVOICE),
                (DirectSaleStatus.INVOICED, DirectSaleStatus.RETURNED),
                (DirectSaleStatus.INVOICED, DirectSaleStatus.CANCELLED_AFTER_DELIVERY),
                (DirectSaleStatus.INVOICED, DirectSaleStatus.ARCHIVED),
                (DirectSaleStatus.INVOICED, DirectSaleStatus.EXCHANGED_CLOSED),
                (DirectSaleStatus.DELIVERED, DirectSaleStatus.RETURNED),
                (DirectSaleStatus.DELIVERED, DirectSaleStatus.CANCELLED_AFTER_DELIVERY),
                (DirectSaleStatus.DELIVERED, DirectSaleStatus.ARCHIVED),
            },
        )
        self.sale_no = (self.sale_no or "").strip().upper() or None
        self.delivery_reference = (self.delivery_reference or "").strip().upper()
        self.customer_name_snapshot = (self.customer_name_snapshot or "").strip()
        self.customer_phone_snapshot = (self.customer_phone_snapshot or "").strip()
        self.customer_snapshot_email = (self.customer_snapshot_email or "").strip()
        self.customer_snapshot_billing_address_line1 = (self.customer_snapshot_billing_address_line1 or "").strip()
        self.customer_snapshot_billing_address_line2 = (self.customer_snapshot_billing_address_line2 or "").strip()
        self.customer_snapshot_city = (self.customer_snapshot_city or "").strip()
        self.customer_snapshot_district = (self.customer_snapshot_district or "").strip()
        self.customer_snapshot_state = (self.customer_snapshot_state or "").strip()
        self.customer_snapshot_pincode = (self.customer_snapshot_pincode or "").strip()
        self.customer_gstin = (self.customer_gstin or "").strip().upper() or None
        self.customer_snapshot_place_of_supply = (self.customer_snapshot_place_of_supply or "").strip()
        self.delivery_snapshot_address_line1 = (self.delivery_snapshot_address_line1 or "").strip()
        self.delivery_snapshot_address_line2 = (self.delivery_snapshot_address_line2 or "").strip()
        self.delivery_snapshot_city = (self.delivery_snapshot_city or "").strip()
        self.delivery_snapshot_district = (self.delivery_snapshot_district or "").strip()
        self.delivery_snapshot_state = (self.delivery_snapshot_state or "").strip()
        self.delivery_snapshot_pincode = (self.delivery_snapshot_pincode or "").strip()
        self.idempotency_key = (self.idempotency_key or "").strip() or None
        self.idempotency_payload_hash = (self.idempotency_payload_hash or "").strip()
        self.notes = (self.notes or "").strip()
        self.van_number = (self.van_number or "").strip().upper()
        self.transport_boy_name = (self.transport_boy_name or "").strip()
        self.transport_boy_phone = (self.transport_boy_phone or "").strip()
        self.transport_notes = (self.transport_notes or "").strip()
        if self.branch_id is None:
            self.branch = (
                getattr(self.cash_counter, "branch", None)
                or getattr(self.finance_account, "branch", None)
                or _default_branch()
            )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.sale_no or f"SALE-{self.pk}"


class DirectSaleLine(BillingTimeStampedModel):
    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="direct_sale_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sale_lines",
    )
    inventory_lot = models.ForeignKey(
        "inventory.InventoryLot",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sale_lines",
    )
    lot_code_snapshot = models.CharField(max_length=80, blank=True, default="", db_index=True)
    lot_source_vendor_name = models.CharField(max_length=160, blank=True, default="")
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    cgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    sgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    igst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    product_code_snapshot = models.CharField(max_length=64, blank=True, default="", db_index=True)
    sku_snapshot = models.CharField(max_length=60, blank=True, default="")
    unit_of_measure_snapshot = models.CharField(max_length=30, blank=True, default="")
    hsn_sac_code = models.CharField(max_length=40, blank=True, default="")
    serial_number = models.CharField(max_length=80, blank=True, default="", db_index=True)
    warranty_months = models.PositiveIntegerField(default=0, help_text="Warranty duration in months")
    warranty_card_number = models.CharField(max_length=80, blank=True, default="")
    is_accessory = models.BooleanField(default=False, db_index=True)
    parent_line = models.ForeignKey(
        'self',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="accessory_lines",
    )

    class Meta:
        db_table = "billing_direct_sale_lines"
        ordering = ["id"]

    def clean(self):
        errors = {}
        expected_line_total = Decimal(str(self.taxable_value or MONEY_ZERO)) + Decimal(
            str(self.cgst_amount or MONEY_ZERO)
        ) + Decimal(str(self.sgst_amount or MONEY_ZERO)) + Decimal(str(self.igst_amount or MONEY_ZERO))
        if self.line_total != expected_line_total:
            errors["line_total"] = "Line total must equal taxable value plus GST components."
        if self.inventory_item_id and self.inventory_item.product_id != self.product_id:
            errors["inventory_item"] = "Inventory item must match the selected product."
        if self.inventory_lot_id:
            lot = self.inventory_lot
            if self.inventory_item_id and lot.inventory_item_id != self.inventory_item_id:
                errors["inventory_lot"] = "Selected lot does not belong to this inventory item / SKU."
            elif lot.inventory_item and lot.inventory_item.product_id != self.product_id:
                errors["inventory_lot"] = "Selected lot does not belong to the selected product."
        if not self.description or not self.description.strip():
            errors["description"] = "Direct sale line description is required."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        product_code = (getattr(self.product, "product_code", None) or "").strip().upper()
        inventory_sku = (getattr(self.inventory_item, "sku", None) or "").strip().upper()
        product_uom = (getattr(self.product, "unit_of_measure", None) or "PCS").strip().upper()
        inventory_uom = (
            getattr(self.inventory_item, "unit_of_measure", None) or product_uom
        ).strip().upper()
        self.description = (self.description or "").strip()
        self.product_code_snapshot = product_code
        self.sku_snapshot = inventory_sku
        self.unit_of_measure_snapshot = inventory_uom
        self.hsn_sac_code = (self.hsn_sac_code or "").strip().upper()
        if self.inventory_lot_id:
            lot = self.inventory_lot
            self.lot_code_snapshot = (lot.lot_code or "").strip().upper()
            if lot.vendor_id:
                self.lot_source_vendor_name = (getattr(lot.vendor, "name", "") or "").strip()[:160]
            elif lot.source_type:
                self.lot_source_vendor_name = str(lot.get_source_type_display())[:160]
        self.full_clean()
        super().save(*args, **kwargs)


class BillingInvoice(BillingTimeStampedModel):
    document_no = models.CharField(max_length=40, unique=True, null=True, blank=True, db_index=True)
    invoice_date = models.DateField(db_index=True)
    financial_year = models.CharField(max_length=9, db_index=True)
    document_type = models.CharField(
        max_length=20,
        choices=BillingInvoiceType.choices,
        default=BillingInvoiceType.INVOICE,
        db_index=True,
    )
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="billing_invoices",
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoices",
    )
    subscription = models.ForeignKey(
        Subscription,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoices",
    )
    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoices",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoices",
    )
    billing_channel = models.CharField(
        max_length=20,
        choices=BillingChannel.choices,
        default=BillingChannel.RETAIL,
        db_index=True,
    )
    source_type = models.CharField(
        max_length=24,
        choices=BillingSourceType.choices,
        default=BillingSourceType.MANUAL,
        db_index=True,
    )
    source_reference = models.CharField(max_length=80, blank=True, default="", db_index=True)
    tax_mode = models.CharField(
        max_length=10,
        choices=BillingTaxMode.choices,
        default=BillingTaxMode.NON_GST,
        db_index=True,
    )
    status = models.CharField(
        max_length=12,
        choices=BillingDocumentStatus.choices,
        default=BillingDocumentStatus.DRAFT,
        db_index=True,
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoices",
    )
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    discount_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    taxable_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    grand_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    received_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    balance_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    place_of_supply_state_code = models.CharField(max_length=5, blank=True, default="")
    customer_name_snapshot = models.CharField(max_length=160, blank=True, default="")
    customer_phone_snapshot = models.CharField(max_length=20, blank=True, default="")
    customer_gstin = models.CharField(max_length=20, null=True, blank=True, db_index=True)
    tax_profile_snapshot = models.JSONField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    terms = models.TextField(blank=True, default="")
    printed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    printed_count = models.PositiveIntegerField(default=0)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_billing_invoices",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoice",
    )

    class Meta:
        db_table = "billing_invoices"
        ordering = ["-invoice_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["invoice_date", "status", "customer"]),
            models.Index(fields=["billing_channel", "status"]),
            models.Index(fields=["source_type", "invoice_date"]),
            models.Index(fields=["direct_sale", "status"]),
            models.Index(fields=["branch", "invoice_date", "status"]),
        ]

    def clean(self):
        errors = {}
        computed_balance = Decimal(str(self.grand_total or MONEY_ZERO)) - Decimal(
            str(self.received_total or MONEY_ZERO)
        )
        if computed_balance < MONEY_ZERO:
            errors["received_total"] = "Received total cannot exceed grand total."
        elif self.balance_total != computed_balance:
            errors["balance_total"] = "Balance total must equal grand total minus received total."
        if self.subscription_id and self.customer_id and self.subscription.customer_id != self.customer_id:
            errors["customer"] = "Selected customer must match the linked subscription."
        if self.direct_sale_id and self.subscription_id:
            errors["subscription"] = "Direct-sale billing documents cannot also link to EMI subscriptions."
        if self.direct_sale_id and self.billing_channel != BillingChannel.RETAIL:
            errors["billing_channel"] = "Direct-sale billing documents must use the retail billing channel."
        if self.direct_sale_id and self.branch_id and self.direct_sale.branch_id and self.branch_id != self.direct_sale.branch_id:
            errors["branch"] = "Invoice branch must match the linked direct sale branch."
        if (
            self.direct_sale_id
            and self.customer_id
            and self.direct_sale.customer_id
            and self.direct_sale.customer_id != self.customer_id
        ):
            errors["customer"] = "Selected customer must match the linked direct sale."
        if self.status in {BillingDocumentStatus.POSTED, BillingDocumentStatus.VOID} and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted invoices must store the accounting journal."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                BillingDocumentStatus.APPROVED,
                BillingDocumentStatus.POSTED,
                BillingDocumentStatus.CANCELLED,
                BillingDocumentStatus.VOID,
            },
            allowed={
                (BillingDocumentStatus.APPROVED, BillingDocumentStatus.POSTED),
                (BillingDocumentStatus.APPROVED, BillingDocumentStatus.CANCELLED),
                (BillingDocumentStatus.POSTED, BillingDocumentStatus.VOID),
            },
        )
        self.document_no = (self.document_no or "").strip().upper() or None
        self.document_type = (self.document_type or BillingInvoiceType.INVOICE).strip().upper()
        self.source_reference = (self.source_reference or "").strip()
        self.customer_name_snapshot = (self.customer_name_snapshot or "").strip()
        self.customer_phone_snapshot = (self.customer_phone_snapshot or "").strip()
        self.customer_gstin = (self.customer_gstin or "").strip().upper() or None
        self.place_of_supply_state_code = (self.place_of_supply_state_code or "").strip().upper()
        self.notes = (self.notes or "").strip()
        self.terms = (self.terms or "").strip()
        if self.branch_id is None:
            self.branch = (
                getattr(self.direct_sale, "branch", None)
                or getattr(self.finance_account, "branch", None)
                or getattr(self.subscription, "branch", None)
                or _default_branch()
            )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.document_no or f"INV-{self.pk}"


class BillingProfile(BillingTimeStampedModel):
    subscription = models.OneToOneField(
        Subscription,
        on_delete=models.PROTECT,
        related_name="billing_profile",
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        related_name="billing_profiles",
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="billing_profiles",
    )
    activation_state = models.CharField(
        max_length=24,
        choices=BillingActivationState.choices,
        default=BillingActivationState.PENDING_DELIVERY,
        db_index=True,
    )
    delivery_gate_required = models.BooleanField(default=True, db_index=True)
    delivery_gate_status = models.CharField(max_length=30, blank=True, default="", db_index=True)
    invoice_eligible = models.BooleanField(default=False, db_index=True)
    contract_reference_snapshot = models.CharField(max_length=64, blank=True, default="", db_index=True)
    contract_start_date = models.DateField(db_index=True)
    tenure_months = models.PositiveIntegerField(default=0)
    contract_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    monthly_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    paid_amount_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    waived_amount_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    remaining_amount_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    next_due_date = models.DateField(null=True, blank=True, db_index=True)
    next_due_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    product_code_snapshot = models.CharField(max_length=64, blank=True, default="", db_index=True)
    product_name_snapshot = models.CharField(max_length=160, blank=True, default="")
    activated_at = models.DateTimeField(null=True, blank=True, db_index=True)
    last_synced_at = models.DateTimeField(default=timezone.now, db_index=True)
    last_synced_event = models.CharField(max_length=60, blank=True, default="", db_index=True)

    class Meta:
        db_table = "billing_profiles"
        ordering = ["-contract_start_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["customer", "activation_state"]),
            models.Index(fields=["product", "invoice_eligible"]),
            models.Index(fields=["delivery_gate_status", "invoice_eligible"]),
        ]

    def save(self, *args, **kwargs):
        self.delivery_gate_status = (self.delivery_gate_status or "").strip().upper()
        self.contract_reference_snapshot = (self.contract_reference_snapshot or "").strip().upper()
        self.product_code_snapshot = (self.product_code_snapshot or "").strip().upper()
        self.product_name_snapshot = (self.product_name_snapshot or "").strip()
        self.last_synced_event = (self.last_synced_event or "").strip().upper()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"BillingProfile#{self.subscription_id}"


class BillingInstallmentMirror(BillingTimeStampedModel):
    billing_profile = models.ForeignKey(
        BillingProfile,
        on_delete=models.CASCADE,
        related_name="installments",
    )
    emi = models.OneToOneField(
        Emi,
        on_delete=models.PROTECT,
        related_name="billing_mirror",
    )
    month_no = models.PositiveIntegerField(db_index=True)
    due_date = models.DateField(db_index=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    status_snapshot = models.CharField(max_length=20, db_index=True)
    paid_amount_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    waived_amount_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    outstanding_amount_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    payment_count_snapshot = models.PositiveIntegerField(default=0)
    last_payment_date = models.DateField(null=True, blank=True, db_index=True)

    class Meta:
        db_table = "billing_installment_mirrors"
        ordering = ["month_no", "id"]
        indexes = [
            models.Index(fields=["billing_profile", "month_no"]),
            models.Index(fields=["status_snapshot", "due_date"]),
        ]

    def save(self, *args, **kwargs):
        self.status_snapshot = (self.status_snapshot or "").strip().upper()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"BillingInstallmentMirror#{self.emi_id}"


class BillingSyncEvent(BillingTimeStampedModel):
    billing_profile = models.ForeignKey(
        BillingProfile,
        on_delete=models.CASCADE,
        related_name="sync_events",
    )
    source_model = models.CharField(max_length=100, db_index=True)
    source_id = models.CharField(max_length=100, db_index=True)
    event_type = models.CharField(max_length=60, db_index=True)
    status = models.CharField(
        max_length=12,
        choices=BillingSyncEventStatus.choices,
        default=BillingSyncEventStatus.SYNCED,
        db_index=True,
    )
    idempotency_key = models.CharField(max_length=255, unique=True, null=True, blank=True, db_index=True)
    payload = models.JSONField(default=dict, blank=True)
    synced_at = models.DateTimeField(default=timezone.now, db_index=True)
    performed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_sync_events",
    )

    class Meta:
        db_table = "billing_sync_events"
        ordering = ["-synced_at", "-id"]
        indexes = [
            models.Index(fields=["source_model", "source_id", "event_type"]),
            models.Index(fields=["status", "synced_at"]),
        ]

    def save(self, *args, **kwargs):
        self.source_model = (self.source_model or "").strip()
        self.source_id = (self.source_id or "").strip()
        self.event_type = (self.event_type or "").strip().upper()
        self.idempotency_key = (self.idempotency_key or "").strip() or None
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.source_model}#{self.source_id}::{self.event_type}"


class BillingInvoiceLine(BillingTimeStampedModel):
    invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoice_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoice_lines",
    )
    inventory_lot = models.ForeignKey(
        "inventory.InventoryLot",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_invoice_lines",
    )
    lot_code_snapshot = models.CharField(max_length=80, blank=True, default="", db_index=True)
    lot_source_vendor_name = models.CharField(max_length=160, blank=True, default="")
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    cgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    sgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    igst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    hsn_sac_code = models.CharField(max_length=40, blank=True, default="")
    tax_profile_snapshot = models.JSONField(null=True, blank=True)

    class Meta:
        db_table = "billing_invoice_lines"
        ordering = ["id"]

    def clean(self):
        errors = {}
        expected_line_total = Decimal(str(self.taxable_value or MONEY_ZERO)) + Decimal(
            str(self.cgst_amount or MONEY_ZERO)
        ) + Decimal(str(self.sgst_amount or MONEY_ZERO)) + Decimal(str(self.igst_amount or MONEY_ZERO))
        if self.line_total != expected_line_total:
            errors["line_total"] = "Line total must equal taxable value plus GST components."
        if not self.description or not self.description.strip():
            errors["description"] = "Invoice line description is required."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.description = (self.description or "").strip()
        self.hsn_sac_code = (self.hsn_sac_code or "").strip().upper()
        if self.inventory_lot_id:
            lot = self.inventory_lot
            self.lot_code_snapshot = (lot.lot_code or "").strip().upper()
            if lot.vendor_id:
                self.lot_source_vendor_name = (getattr(lot.vendor, "name", "") or "").strip()[:160]
            elif lot.source_type:
                self.lot_source_vendor_name = str(lot.get_source_type_display())[:160]
        self.full_clean()
        super().save(*args, **kwargs)


class BillingCreditNote(BillingTimeStampedModel):
    note_no = models.CharField(max_length=40, unique=True, null=True, blank=True, db_index=True)
    note_date = models.DateField(db_index=True)
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="billing_credit_notes",
    )
    original_invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.PROTECT,
        related_name="credit_notes",
    )
    reason = models.TextField(blank=True, default="")
    stock_effect = models.BooleanField(default=False, db_index=True)
    taxable_adjustment = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_adjustment = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    total_adjustment = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    status = models.CharField(
        max_length=12,
        choices=BillingDocumentStatus.choices,
        default=BillingDocumentStatus.DRAFT,
        db_index=True,
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_credit_note",
    )

    class Meta:
        db_table = "billing_credit_notes"
        ordering = ["-note_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "note_date"]),
        ]

    def clean(self):
        expected_total = Decimal(str(self.taxable_adjustment or MONEY_ZERO)) + Decimal(
            str(self.tax_adjustment or MONEY_ZERO)
        )
        if self.total_adjustment != expected_total:
            raise ValidationError({"total_adjustment": "Total adjustment must equal taxable plus tax adjustment."})

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                BillingDocumentStatus.APPROVED,
                BillingDocumentStatus.POSTED,
                BillingDocumentStatus.CANCELLED,
                BillingDocumentStatus.VOID,
            },
            allowed={
                (BillingDocumentStatus.APPROVED, BillingDocumentStatus.POSTED),
                (BillingDocumentStatus.APPROVED, BillingDocumentStatus.CANCELLED),
                (BillingDocumentStatus.POSTED, BillingDocumentStatus.VOID),
            },
        )
        self.note_no = (self.note_no or "").strip().upper() or None
        self.reason = (self.reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class BillingCreditNoteLine(BillingTimeStampedModel):
    credit_note = models.ForeignKey(
        BillingCreditNote,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="credit_note_lines",
    )
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=12, decimal_places=3, default=QUANTITY_ZERO)
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)

    class Meta:
        db_table = "billing_credit_note_lines"
        ordering = ["id"]

    def clean(self):
        if self.line_total != Decimal(str(self.taxable_value or MONEY_ZERO)) + Decimal(
            str(self.tax_amount or MONEY_ZERO)
        ):
            raise ValidationError({"line_total": "Line total must equal taxable value plus tax amount."})

    def save(self, *args, **kwargs):
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class BillingDebitNote(BillingTimeStampedModel):
    note_no = models.CharField(max_length=40, unique=True, null=True, blank=True, db_index=True)
    note_date = models.DateField(db_index=True)
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="billing_debit_notes",
    )
    original_invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.PROTECT,
        related_name="debit_notes",
    )
    reason = models.TextField(blank=True, default="")
    stock_effect = models.BooleanField(default=False, db_index=True)
    taxable_adjustment = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_adjustment = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    total_adjustment = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    status = models.CharField(
        max_length=12,
        choices=BillingDocumentStatus.choices,
        default=BillingDocumentStatus.DRAFT,
        db_index=True,
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="billing_debit_note",
    )

    class Meta:
        db_table = "billing_debit_notes"
        ordering = ["-note_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "note_date"]),
        ]

    def clean(self):
        expected_total = Decimal(str(self.taxable_adjustment or MONEY_ZERO)) + Decimal(
            str(self.tax_adjustment or MONEY_ZERO)
        )
        if self.total_adjustment != expected_total:
            raise ValidationError({"total_adjustment": "Total adjustment must equal taxable plus tax adjustment."})

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                BillingDocumentStatus.APPROVED,
                BillingDocumentStatus.POSTED,
                BillingDocumentStatus.CANCELLED,
                BillingDocumentStatus.VOID,
            },
            allowed={
                (BillingDocumentStatus.APPROVED, BillingDocumentStatus.POSTED),
                (BillingDocumentStatus.APPROVED, BillingDocumentStatus.CANCELLED),
                (BillingDocumentStatus.POSTED, BillingDocumentStatus.VOID),
            },
        )
        self.note_no = (self.note_no or "").strip().upper() or None
        self.reason = (self.reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class BillingDebitNoteLine(BillingTimeStampedModel):
    debit_note = models.ForeignKey(
        BillingDebitNote,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="debit_note_lines",
    )
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=12, decimal_places=3, default=QUANTITY_ZERO)
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)

    class Meta:
        db_table = "billing_debit_note_lines"
        ordering = ["id"]

    def clean(self):
        if self.line_total != Decimal(str(self.taxable_value or MONEY_ZERO)) + Decimal(
            str(self.tax_amount or MONEY_ZERO)
        ):
            raise ValidationError({"line_total": "Line total must equal taxable value plus tax amount."})

    def save(self, *args, **kwargs):
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ReceiptDocument(BillingTimeStampedModel):
    receipt_no = models.CharField(max_length=40, unique=True, null=True, blank=True, db_index=True)
    receipt_type = models.CharField(
        max_length=30,
        choices=ReceiptType.choices,
        db_index=True,
    )
    status = models.CharField(
        max_length=12,
        choices=BillingDocumentStatus.choices,
        default=BillingDocumentStatus.DRAFT,
        db_index=True,
    )
    receipt_date = models.DateField(db_index=True)
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipt_documents",
    )
    cash_counter = models.ForeignKey(
        "branch_control.CashCounter",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipt_documents",
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipt_documents",
    )
    billing_invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipts",
    )
    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipts",
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipt_documents",
    )
    subscription = models.ForeignKey(
        Subscription,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipt_documents",
    )
    payment = models.OneToOneField(
        Payment,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipt_document",
    )
    source_type = models.CharField(
        max_length=24,
        choices=BillingSourceType.choices,
        default=BillingSourceType.MANUAL,
        db_index=True,
    )
    source_reference = models.CharField(max_length=80, blank=True, default="", db_index=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(MONEY_ZERO)])
    customer_name_snapshot = models.CharField(max_length=160, blank=True, default="")
    customer_phone_snapshot = models.CharField(max_length=20, blank=True, default="")
    tax_profile_snapshot = models.JSONField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="receipt_document",
    )
    printed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    printed_count = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "billing_receipt_documents"
        ordering = ["-receipt_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["receipt_type", "receipt_date"]),
            models.Index(fields=["status", "receipt_date"]),
            models.Index(fields=["source_type", "receipt_date"]),
            models.Index(fields=["direct_sale", "receipt_date"]),
            models.Index(fields=["branch", "receipt_date", "status"]),
        ]

    def clean(self):
        errors = {}
        if self.amount is None or self.amount <= MONEY_ZERO:
            errors["amount"] = "Receipt amount must be greater than zero."
        if self.payment_id and self.receipt_type != ReceiptType.EMI_PAYMENT_RECEIPT:
            errors["receipt_type"] = "Payment-linked receipts must use EMI payment receipt type."
        if (
            self.billing_invoice_id
            and self.direct_sale_id
            and self.billing_invoice.direct_sale_id
            and self.billing_invoice.direct_sale_id != self.direct_sale_id
        ):
            errors["direct_sale"] = "Receipt direct sale must match the linked invoice source."
        if self.cash_counter_id:
            counter_branch_id = getattr(self.cash_counter, "branch_id", None)
            if self.branch_id and counter_branch_id and self.branch_id != counter_branch_id:
                errors["cash_counter"] = "Selected cash counter must belong to the receipt branch."
        if self.status in {BillingDocumentStatus.POSTED, BillingDocumentStatus.VOID} and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted receipts must store a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={BillingDocumentStatus.POSTED, BillingDocumentStatus.VOID},
            allowed={(BillingDocumentStatus.POSTED, BillingDocumentStatus.VOID)},
        )
        self.receipt_no = (self.receipt_no or "").strip().upper() or None
        self.source_reference = (self.source_reference or "").strip()
        self.customer_name_snapshot = (self.customer_name_snapshot or "").strip()
        self.customer_phone_snapshot = (self.customer_phone_snapshot or "").strip()
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = (
                getattr(self.cash_counter, "branch", None)
                or getattr(self.finance_account, "branch", None)
                or getattr(self.payment, "branch", None)
                or getattr(self.direct_sale, "branch", None)
                or getattr(self.billing_invoice, "branch", None)
                or getattr(self.subscription, "branch", None)
                or _default_branch()
            )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.receipt_no or f"RCT-{self.pk}"


class DirectSaleReturnStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class DirectSaleReturnKind(models.TextChoices):
    POST_INVOICE_CANCEL = "POST_INVOICE_CANCEL", "Post-Invoice Cancel"
    DELIVERED_RETURN = "DELIVERED_RETURN", "Delivered Return"
    DELIVERED_EXCHANGE = "DELIVERED_EXCHANGE", "Delivered Exchange"
    DAMAGED_RETURN = "DAMAGED_RETURN", "Damaged Return"
    PARTIAL_RETURN = "PARTIAL_RETURN", "Partial Return"


class ReturnStockDestination(models.TextChoices):
    SELLABLE = "SELLABLE", "Sellable"
    INSPECTION = "INSPECTION", "Inspection"
    DAMAGED = "DAMAGED", "Damaged"
    SERVICE = "SERVICE", "Service"


class RefundMethod(models.TextChoices):
    CASH_REFUND = "CASH_REFUND", "Cash Refund"
    UPI_REFUND = "UPI_REFUND", "UPI Refund"
    BANK_REFUND = "BANK_REFUND", "Bank Refund"


class CustomerRefundStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    PAID = "PAID", "Paid"
    CANCELLED = "CANCELLED", "Cancelled"


class PurchaseReturnStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class DirectSaleReturn(BillingTimeStampedModel):
    return_no = models.CharField(max_length=48, unique=True, db_index=True)
    direct_sale = models.ForeignKey(DirectSale, on_delete=models.PROTECT, related_name="sale_returns")
    original_invoice = models.ForeignKey(BillingInvoice, on_delete=models.PROTECT, related_name="sale_returns")
    credit_note = models.OneToOneField(
        BillingCreditNote,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sale_return",
    )
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="direct_sale_returns")
    status = models.CharField(max_length=16, choices=DirectSaleReturnStatus.choices, default=DirectSaleReturnStatus.DRAFT, db_index=True)
    return_kind = models.CharField(
        max_length=24,
        choices=DirectSaleReturnKind.choices,
        default=DirectSaleReturnKind.DELIVERED_RETURN,
        db_index=True,
    )
    stock_destination = models.CharField(
        max_length=16,
        choices=ReturnStockDestination.choices,
        default=ReturnStockDestination.SELLABLE,
        db_index=True,
    )
    stock_location = models.ForeignKey(
        "inventory.StockLocation",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="direct_sale_returns",
    )
    reason = models.TextField()
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    grand_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    exchange_amount_due = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    exchange_customer_credit = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    stock_effect = models.BooleanField(default=True, db_index=True)
    metadata = models.JSONField(default=dict, blank=True)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="approved_direct_sale_returns"
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="posted_direct_sale_returns"
    )
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        db_table = "billing_direct_sale_returns"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["status", "created_at"]), models.Index(fields=["customer", "created_at"])]


class DirectSaleReturnLine(BillingTimeStampedModel):
    direct_sale_return = models.ForeignKey(DirectSaleReturn, on_delete=models.CASCADE, related_name="lines")
    direct_sale_line = models.ForeignKey(DirectSaleLine, on_delete=models.PROTECT, related_name="return_lines")
    inventory_item = models.ForeignKey(InventoryItem, on_delete=models.PROTECT, null=True, blank=True, related_name="direct_sale_return_lines")
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_price = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)

    class Meta:
        db_table = "billing_direct_sale_return_lines"
        ordering = ["id"]


class CustomerCreditLedger(BillingTimeStampedModel):
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="credit_ledger_entries")
    direct_sale_return = models.ForeignKey(
        DirectSaleReturn, on_delete=models.PROTECT, null=True, blank=True, related_name="credit_ledger_entries"
    )
    credit_note = models.ForeignKey(BillingCreditNote, on_delete=models.PROTECT, null=True, blank=True, related_name="credit_ledger_entries")
    refund = models.ForeignKey("CustomerRefund", on_delete=models.PROTECT, null=True, blank=True, related_name="credit_ledger_entries")
    entry_date = models.DateField(default=timezone.localdate, db_index=True)
    reference_no = models.CharField(max_length=80, blank=True, default="", db_index=True)
    credit_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    debit_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    notes = models.TextField(blank=True, default="")
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="posted_customer_credit_entries")

    class Meta:
        db_table = "billing_customer_credit_ledger"
        ordering = ["entry_date", "id"]
        indexes = [models.Index(fields=["customer", "entry_date", "id"])]


class CustomerRefund(BillingTimeStampedModel):
    refund_no = models.CharField(max_length=48, unique=True, db_index=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="customer_refunds")
    direct_sale_return = models.ForeignKey(DirectSaleReturn, on_delete=models.PROTECT, null=True, blank=True, related_name="customer_refunds")
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    method = models.CharField(max_length=16, choices=RefundMethod.choices)
    finance_account = models.ForeignKey(FinanceAccount, on_delete=models.PROTECT, related_name="customer_refunds")
    status = models.CharField(max_length=16, choices=CustomerRefundStatus.choices, default=CustomerRefundStatus.DRAFT, db_index=True)
    reason = models.TextField()
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="approved_customer_refunds")
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    paid_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="paid_customer_refunds")
    paid_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(JournalEntry, on_delete=models.PROTECT, null=True, blank=True, related_name="customer_refund")

    class Meta:
        db_table = "billing_customer_refunds"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["status", "created_at"]), models.Index(fields=["customer", "created_at"])]


class PurchaseReturn(BillingTimeStampedModel):
    return_no = models.CharField(max_length=48, unique=True, db_index=True)
    purchase_bill = models.ForeignKey("inventory.PurchaseBill", on_delete=models.PROTECT, related_name="purchase_returns", null=True, blank=True)
    vendor_bill = models.ForeignKey("inventory.VendorBill", on_delete=models.PROTECT, related_name="purchase_returns", null=True, blank=True)
    vendor = models.ForeignKey("accounting.Vendor", on_delete=models.PROTECT, related_name="purchase_returns")
    status = models.CharField(max_length=16, choices=PurchaseReturnStatus.choices, default=PurchaseReturnStatus.DRAFT, db_index=True)
    return_date = models.DateField(default=timezone.localdate, db_index=True)
    reason = models.TextField()
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    grand_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    metadata = models.JSONField(default=dict, blank=True)
    posted_journal_entry = models.OneToOneField(JournalEntry, on_delete=models.PROTECT, null=True, blank=True, related_name="purchase_return")
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="posted_purchase_returns")
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        db_table = "billing_purchase_returns"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["status", "return_date"]), models.Index(fields=["vendor", "return_date"])]


class PurchaseReturnLine(BillingTimeStampedModel):
    purchase_return = models.ForeignKey(PurchaseReturn, on_delete=models.CASCADE, related_name="lines")
    purchase_bill_line = models.ForeignKey("inventory.PurchaseBillLine", on_delete=models.PROTECT, related_name="purchase_return_lines", null=True, blank=True)
    vendor_bill_line = models.ForeignKey("inventory.VendorBillLine", on_delete=models.PROTECT, related_name="purchase_return_lines", null=True, blank=True)
    inventory_item = models.ForeignKey(InventoryItem, on_delete=models.PROTECT, related_name="purchase_return_lines")
    description = models.CharField(max_length=255, blank=True, default="")
    quantity = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)

    class Meta:
        db_table = "billing_purchase_return_lines"
        ordering = ["id"]


class SmartCollectionRun(BillingTimeStampedModel):
    idempotency_key = models.UUIDField(unique=True, editable=False)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="smart_collections")
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    status = models.CharField(max_length=50)
    result_json = models.JSONField(default=dict)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True)

    class Meta:
        db_table = "billing_smart_collection_run"


class CreditNoteApplication(BillingTimeStampedModel):
    credit_note = models.ForeignKey(
        BillingCreditNote,
        on_delete=models.PROTECT,
        related_name="applications",
    )
    invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.PROTECT,
        related_name="credit_note_applications",
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    applied_date = models.DateField(default=timezone.localdate, db_index=True)
    applied_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="applied_credit_notes",
    )
    notes = models.TextField(blank=True, default="")
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="credit_note_application",
    )

    class Meta:
        db_table = "billing_credit_note_application"
        ordering = ["-applied_date", "-id"]
        indexes = [
            models.Index(fields=["credit_note", "invoice"]),
        ]

    def __str__(self):
        return f"CN {self.credit_note_id} → INV {self.invoice_id}: {self.amount}"


class OutstandingPenaltySource(models.TextChoices):
    DIRECT_SALE = "DIRECT_SALE", "Direct Sale"
    LEGACY_RECEIVABLE = "LEGACY_RECEIVABLE", "Legacy Opening Outstanding"


class OutstandingPenalty(BillingTimeStampedModel):
    """Append-only manual overdue penalty record for Direct Sales and Legacy Outstandings."""

    source_type = models.CharField(
        max_length=24,
        choices=OutstandingPenaltySource.choices,
        db_index=True,
    )
    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="outstanding_penalties",
    )
    opening_outstanding = models.ForeignKey(
        "accounting.CustomerOpeningOutstanding",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="outstanding_penalties",
    )
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="outstanding_penalties",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="outstanding_penalties",
    )
    assessed_date = models.DateField(default=timezone.localdate, db_index=True)
    due_date_snapshot = models.DateField(null=True, blank=True)
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    waived_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=20,
        choices=OutstandingPenaltyStatus.choices,
        default=OutstandingPenaltyStatus.ASSESSED,
        db_index=True,
    )
    reason = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")
    assessed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="assessed_outstanding_penalties",
    )
    waived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="waived_outstanding_penalties",
    )
    waived_at = models.DateTimeField(null=True, blank=True)
    waiver_reason = models.TextField(blank=True, default="")
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="settled_outstanding_penalties",
    )
    payment_method = models.CharField(max_length=24, blank=True, default="")
    reference_no = models.CharField(max_length=80, blank=True, default="")
    paid_at = models.DateTimeField(null=True, blank=True)
    assessed_journal_entry = models.ForeignKey(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="assessed_outstanding_penalties",
    )
    settlement_journal_entry = models.ForeignKey(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="settled_outstanding_penalties",
    )

    class Meta:
        db_table = "billing_outstanding_penalties"
        ordering = ["-assessed_date", "-id"]
        indexes = [
            models.Index(fields=["source_type", "status", "assessed_date"]),
            models.Index(fields=["direct_sale", "status"]),
            models.Index(fields=["opening_outstanding", "status"]),
            models.Index(fields=["customer", "status"]),
        ]

    @property
    def balance_remaining(self) -> Decimal:
        remaining = (
            Decimal(str(self.amount or MONEY_ZERO))
            - Decimal(str(self.paid_amount or MONEY_ZERO))
            - Decimal(str(self.waived_amount or MONEY_ZERO))
        )
        return remaining if remaining > MONEY_ZERO else MONEY_ZERO

    def clean(self):
        errors = {}
        if self.source_type == OutstandingPenaltySource.DIRECT_SALE and not self.direct_sale_id:
            errors["direct_sale"] = "Direct sale is required for a direct-sale penalty."
        if self.source_type == OutstandingPenaltySource.LEGACY_RECEIVABLE and not self.opening_outstanding_id:
            errors["opening_outstanding"] = "Legacy opening outstanding is required for a legacy penalty."
        if self.direct_sale_id and self.opening_outstanding_id:
            errors["opening_outstanding"] = "Penalty cannot target both direct sale and legacy outstanding."
        if Decimal(str(self.paid_amount or MONEY_ZERO)) + Decimal(str(self.waived_amount or MONEY_ZERO)) > Decimal(str(self.amount or MONEY_ZERO)):
            errors["amount"] = "Paid plus waived amount cannot exceed penalty amount."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        if self.branch_id is None:
            if self.direct_sale_id:
                self.branch = self.direct_sale.branch
            else:
                self.branch = _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        target = self.direct_sale.sale_no if self.direct_sale_id else f"LEGACY-{self.opening_outstanding_id}"
        return f"Penalty #{self.pk or 'new'} ({target}): {self.amount}"


class DirectSaleCollectionInstallment(BillingTimeStampedModel):
    """Scheduled outstanding collection split (y balance over z intervals of e.g. 30 days / 1 month)."""

    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.CASCADE,
        related_name="collection_installments",
    )
    schedule_version = models.PositiveIntegerField(default=1)
    is_active = models.BooleanField(default=True, db_index=True)
    installment_no = models.PositiveIntegerField()
    due_date = models.DateField(db_index=True)
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=16,
        choices=DirectSaleInstallmentStatus.choices,
        default=DirectSaleInstallmentStatus.PENDING,
        db_index=True,
    )
    paid_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "billing_direct_sale_collection_installments"
        ordering = ["installment_no", "id"]
        unique_together = [("direct_sale", "schedule_version", "installment_no")]
        indexes = [
            models.Index(fields=["direct_sale", "is_active", "status", "due_date"]),
            models.Index(fields=["is_active", "status", "due_date"]),
        ]

    @property
    def balance_remaining(self) -> Decimal:
        remaining = Decimal(str(self.amount or MONEY_ZERO)) - Decimal(str(self.paid_amount or MONEY_ZERO))
        return remaining if remaining > MONEY_ZERO else MONEY_ZERO

    def clean(self):
        errors = {}
        if self.installment_no is None or self.installment_no < 1:
            errors["installment_no"] = "Installment number must be at least 1."
        if Decimal(str(self.paid_amount or MONEY_ZERO)) > Decimal(str(self.amount or MONEY_ZERO)):
            errors["paid_amount"] = "Paid amount cannot exceed installment amount."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"DS #{self.direct_sale_id} Part {self.installment_no} due {self.due_date}: {self.amount}"


class B2BVendorSaleStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    CONFIRMED = "CONFIRMED", "Confirmed"
    POSTED = "POSTED", "Posted / Billed"
    CANCELLED = "CANCELLED", "Cancelled"


class B2BTransactionKind(models.TextChoices):
    WHOLESALE_SALE = "WHOLESALE_SALE", "B2B Wholesale Sale"
    VENDOR_TRANSFER = "VENDOR_TRANSFER", "Vendor Stock Transfer / Issue"


class B2BBuyerType(models.TextChoices):
    REGISTERED_VENDOR = "REGISTERED_VENDOR", "Registered Vendor / Trade Partner"
    WALKIN_UNREGISTERED = "WALKIN_UNREGISTERED", "Walk-in / Unregistered B2B Buyer"


class B2BVendorSalePaymentKind(models.TextChoices):
    RECEIPT = "RECEIPT", "Payment Received"
    PAYABLE_OFFSET = "PAYABLE_OFFSET", "Offset Against Vendor Payable"


class B2BVendorSalePaymentStatus(models.TextChoices):
    POSTED = "POSTED", "Posted"
    VOID = "VOID", "Void"


class B2BVendorSale(BillingTimeStampedModel):
    """B2B wholesale sale or stock transfer bill issued to a Supplier / Vendor.

    Completely separate from retail DirectSale and Contract/SFEMI Subscriptions.
    Supports GST and Non-GST billing, wholesale pricing from PIM, stock out,
    accounting journal posting, vendor ledger integration, and collections/offsets.
    """

    bill_no = models.CharField(max_length=40, unique=True, null=True, blank=True, db_index=True)
    sale_date = models.DateField(db_index=True)
    due_date = models.DateField(null=True, blank=True, db_index=True)
    financial_year = models.CharField(max_length=9, db_index=True)
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="b2b_vendor_sales",
    )
    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_sales",
    )
    buyer_type = models.CharField(
        max_length=24,
        choices=B2BBuyerType.choices,
        default=B2BBuyerType.REGISTERED_VENDOR,
        db_index=True,
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_vendor_sales",
    )
    stock_location = models.ForeignKey(
        "inventory.StockLocation",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_vendor_sales",
    )
    transaction_kind = models.CharField(
        max_length=24,
        choices=B2BTransactionKind.choices,
        default=B2BTransactionKind.WHOLESALE_SALE,
        db_index=True,
    )
    status = models.CharField(
        max_length=20,
        choices=B2BVendorSaleStatus.choices,
        default=B2BVendorSaleStatus.DRAFT,
        db_index=True,
    )
    tax_mode = models.CharField(
        max_length=10,
        choices=BillingTaxMode.choices,
        default=BillingTaxMode.NON_GST,
        db_index=True,
    )
    tax_calculation_mode = models.CharField(
        max_length=20,
        choices=DirectSale.TaxCalculationMode.choices,
        default=DirectSale.TaxCalculationMode.NON_GST,
        db_index=True,
    )
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    discount_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    taxable_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    cgst_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    sgst_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    igst_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    grand_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    cogs_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    gross_profit = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    received_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    balance_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)

    vendor_name_snapshot = models.CharField(max_length=160, blank=True, default="")
    vendor_code_snapshot = models.CharField(max_length=40, blank=True, default="")
    vendor_phone_snapshot = models.CharField(max_length=20, blank=True, default="")
    vendor_gstin_snapshot = models.CharField(max_length=20, blank=True, default="")
    vendor_address_snapshot = models.TextField(blank=True, default="")
    vendor_state_code_snapshot = models.CharField(max_length=5, blank=True, default="")
    place_of_supply_state_code = models.CharField(max_length=5, blank=True, default="")
    tax_profile_snapshot = models.JSONField(null=True, blank=True)

    reference_no = models.CharField(max_length=80, blank=True, default="")
    notes = models.TextField(blank=True, default="")
    terms = models.TextField(blank=True, default="")
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_vendor_sale",
    )
    cogs_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_vendor_sale_cogs",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_b2b_vendor_sales",
    )
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_b2b_vendor_sales",
    )
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cancelled_b2b_vendor_sales",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "billing_b2b_vendor_sales"
        ordering = ["-sale_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["vendor", "status", "sale_date"]),
            models.Index(fields=["buyer_type", "status", "sale_date"]),
            models.Index(fields=["transaction_kind", "status"]),
            models.Index(fields=["tax_mode", "sale_date"]),
            models.Index(fields=["branch", "sale_date"]),
        ]

    def clean(self):
        errors = {}
        if self.buyer_type == B2BBuyerType.REGISTERED_VENDOR and not self.vendor_id:
            errors["vendor"] = "Registered vendor bills require a selected Vendor profile."
        if not self.vendor_id and not (self.vendor_name_snapshot or "").strip():
            errors["vendor_name_snapshot"] = "Buyer or business name is required for unregistered B2B sales."
        if self.tax_mode == BillingTaxMode.NON_GST and Decimal(str(self.tax_total or MONEY_ZERO)) != MONEY_ZERO:
            errors["tax_total"] = "Non-GST B2B bills cannot carry tax."
        expected_balance = max(
            Decimal(str(self.grand_total or MONEY_ZERO)) - Decimal(str(self.received_total or MONEY_ZERO)),
            MONEY_ZERO,
        ).quantize(Decimal("0.01"))
        if Decimal(str(self.balance_total or MONEY_ZERO)).quantize(Decimal("0.01")) != expected_balance:
            errors["balance_total"] = "Balance total must equal grand total minus received total."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={B2BVendorSaleStatus.POSTED, B2BVendorSaleStatus.CANCELLED},
            allowed={(B2BVendorSaleStatus.POSTED, B2BVendorSaleStatus.CANCELLED)},
        )
        self.balance_total = max(
            Decimal(str(self.grand_total or MONEY_ZERO)) - Decimal(str(self.received_total or MONEY_ZERO)),
            MONEY_ZERO,
        ).quantize(Decimal("0.01"))
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.bill_no or f'B2B-{self.pk}'} ({self.vendor_name_snapshot or self.vendor_id or 'Walk-in B2B'})"


class B2BVendorSaleLine(BillingTimeStampedModel):
    b2b_sale = models.ForeignKey(
        B2BVendorSale,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="b2b_sale_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_sale_lines",
    )
    item_type_snapshot = models.CharField(max_length=20, blank=True, default="")
    product_code_snapshot = models.CharField(max_length=50, blank=True, default="")
    sku_snapshot = models.CharField(max_length=60, blank=True, default="")
    unit_of_measure_snapshot = models.CharField(max_length=30, blank=True, default="PCS")
    hsn_sac_code = models.CharField(max_length=20, blank=True, default="")
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    retail_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    wholesale_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    cost_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    cost_source = models.CharField(max_length=40, blank=True, default="")
    unit_price = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    discount_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    cgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    sgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    igst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    cogs_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    gross_profit = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)

    class Meta:
        db_table = "billing_b2b_vendor_sale_lines"
        ordering = ["id"]

    def __str__(self):
        return f"{self.b2b_sale_id}: {self.description} ({self.quantity})"


class B2BVendorSalePayment(BillingTimeStampedModel):
    receipt_no = models.CharField(max_length=40, unique=True, db_index=True)
    b2b_sale = models.ForeignKey(
        B2BVendorSale,
        on_delete=models.PROTECT,
        related_name="payments",
    )
    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_sale_payments",
    )
    payment_date = models.DateField(db_index=True)
    payment_kind = models.CharField(
        max_length=20,
        choices=B2BVendorSalePaymentKind.choices,
        default=B2BVendorSalePaymentKind.RECEIPT,
        db_index=True,
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_sale_payments",
    )
    payment_method = models.CharField(max_length=30, blank=True, default="CASH")
    reference_no = models.CharField(max_length=80, blank=True, default="")
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    status = models.CharField(
        max_length=12,
        choices=B2BVendorSalePaymentStatus.choices,
        default=B2BVendorSalePaymentStatus.POSTED,
        db_index=True,
    )
    notes = models.TextField(blank=True, default="")
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="b2b_vendor_sale_payment",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_b2b_vendor_sale_payments",
    )

    class Meta:
        db_table = "billing_b2b_vendor_sale_payments"
        ordering = ["-payment_date", "-id"]
        indexes = [
            models.Index(fields=["b2b_sale", "status"]),
            models.Index(fields=["vendor", "status", "payment_date"]),
        ]

    def clean(self):
        errors = {}
        if self.payment_kind == B2BVendorSalePaymentKind.RECEIPT and not self.finance_account_id:
            errors["finance_account"] = "Finance account is required for B2B payment receipts."
        if self.payment_kind == B2BVendorSalePaymentKind.PAYABLE_OFFSET and not self.vendor_id:
            errors["payment_kind"] = "Payable offset requires a registered vendor profile."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.receipt_no} ({self.amount})"


class ExchangeBuybackStatus(models.TextChoices):
    RECEIVED = "RECEIVED", "Received"
    UNDER_REPAIR = "UNDER_REPAIR", "Under Repair / Refurbish"
    SOLD = "SOLD", "Resold"
    SCRAPPED = "SCRAPPED", "Scrapped"


class ExchangeBuyback(BillingTimeStampedModel):
    """
    P1.5 — Old furniture / appliance exchange & buyback tracker.
    Keeps exchange valuation, refurbish cost, and resale P&L cleanly auditable
    without altering posted Direct Sale / GST ledgers.
    """

    exchange_no = models.CharField(max_length=40, unique=True, db_index=True)
    customer_name = models.CharField(max_length=160)
    customer_phone = models.CharField(max_length=40, blank=True, default="", db_index=True)
    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="exchange_buybacks",
    )
    item_description = models.CharField(max_length=255)
    category = models.CharField(max_length=80, blank=True, default="")
    agreed_exchange_value = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    refurbish_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    resale_value = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=20,
        choices=ExchangeBuybackStatus.choices,
        default=ExchangeBuybackStatus.RECEIVED,
        db_index=True,
    )
    received_date = models.DateField(null=True, blank=True, db_index=True)
    sold_date = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_exchange_buybacks",
    )

    class Meta:
        db_table = "billing_exchange_buybacks"
        ordering = ["-created_at", "-id"]

    @property
    def net_profit_or_loss(self) -> Decimal:
        return (self.resale_value or MONEY_ZERO) - (self.agreed_exchange_value or MONEY_ZERO) - (self.refurbish_cost or MONEY_ZERO)

    def __str__(self):
        return f"{self.exchange_no} - {self.item_description} ({self.status})"
