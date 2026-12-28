from __future__ import annotations

from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models
from django.utils import timezone

from billing.models import BillingCreditNote, BillingDebitNote, BillingInvoice, DirectSale
from crm.models import PartyMaster
from inventory.models import InventoryItem
from customers.models import CustomerSupportRequest
from products_core.models import Product
from contracts.models import Subscription
from deliveries.models import SubscriptionDelivery

MONEY_ZERO = Decimal("0.00")
QUANTITY_ZERO = Decimal("0.000")


def generate_service_case_no() -> str:
    # Include a random suffix: two cases created in the same microsecond would
    # otherwise collide on the unique case_no (wall-clock %f is not unique under
    # rapid creation).
    from django.utils.crypto import get_random_string

    return f"SD-{timezone.now().strftime('%Y%m%d%H%M%S%f')}-{get_random_string(4).upper()}"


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


class ServiceDeskTimeStampedModel(models.Model):
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class ServiceDeskCaseType(models.TextChoices):
    COMPLAINT = "COMPLAINT", "Complaint"
    SALES_RETURN = "SALES_RETURN", "Sales Return"
    DELIVERY_RETURN = "DELIVERY_RETURN", "Delivery Return"
    EXCHANGE = "EXCHANGE", "Exchange"
    SERVICE = "SERVICE", "Service"
    DIRECT_SALE_DELIVERY = "DIRECT_SALE_DELIVERY", "Direct Sale Delivery"


class ServiceDeskCaseStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    OPEN = "OPEN", "Open"
    UNDER_REVIEW = "UNDER_REVIEW", "Under Review"
    AUTHORIZED = "AUTHORIZED", "Authorized"
    IN_SERVICE = "IN_SERVICE", "In Service"
    RESOLVED = "RESOLVED", "Resolved"
    CLOSED = "CLOSED", "Closed"
    REJECTED = "REJECTED", "Rejected"
    CANCELLED = "CANCELLED", "Cancelled"


class ServiceDeskPriority(models.TextChoices):
    LOW = "LOW", "Low"
    NORMAL = "NORMAL", "Normal"
    HIGH = "HIGH", "High"
    URGENT = "URGENT", "Urgent"


class ServiceDeskFinanceStatus(models.TextChoices):
    NOT_REQUIRED = "NOT_REQUIRED", "Not Required"
    PENDING = "PENDING", "Pending"
    POSTED = "POSTED", "Posted"


class ServiceDeskStockStatus(models.TextChoices):
    NOT_REQUIRED = "NOT_REQUIRED", "Not Required"
    PENDING = "PENDING", "Pending"
    SETTLED = "SETTLED", "Settled"


class ServiceDeskWarrantyStatus(models.TextChoices):
    UNKNOWN = "UNKNOWN", "Unknown"
    IN_WARRANTY = "IN_WARRANTY", "In Warranty"
    OUT_OF_WARRANTY = "OUT_OF_WARRANTY", "Out Of Warranty"
    GOODWILL = "GOODWILL", "Goodwill"


class ServiceDeskLineDisposition(models.TextChoices):
    RESTOCK = "RESTOCK", "Restock"
    REPAIR = "REPAIR", "Repair"
    REPLACE = "REPLACE", "Replace"
    INSPECT = "INSPECT", "Inspect"
    SCRAP = "SCRAP", "Scrap"


class ServiceDeskCase(ServiceDeskTimeStampedModel):
    case_no = models.CharField(
        max_length=40,
        unique=True,
        default=generate_service_case_no,
        db_index=True,
    )
    case_type = models.CharField(
        max_length=24,
        choices=ServiceDeskCaseType.choices,
        default=ServiceDeskCaseType.COMPLAINT,
        db_index=True,
    )
    status = models.CharField(
        max_length=24,
        choices=ServiceDeskCaseStatus.choices,
        default=ServiceDeskCaseStatus.DRAFT,
        db_index=True,
    )
    priority = models.CharField(
        max_length=12,
        choices=ServiceDeskPriority.choices,
        default=ServiceDeskPriority.NORMAL,
        db_index=True,
    )
    party = models.ForeignKey(
        PartyMaster,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_cases",
    )
    support_request = models.ForeignKey(
        CustomerSupportRequest,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    subscription = models.ForeignKey(
        Subscription,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    delivery = models.ForeignKey(
        SubscriptionDelivery,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    billing_invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    credit_note = models.ForeignKey(
        BillingCreditNote,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    debit_note = models.ForeignKey(
        BillingDebitNote,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    replacement_direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="replacement_service_desk_cases",
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_cases",
    )
    warranty_status = models.CharField(
        max_length=20,
        choices=ServiceDeskWarrantyStatus.choices,
        default=ServiceDeskWarrantyStatus.UNKNOWN,
        db_index=True,
    )
    finance_status = models.CharField(
        max_length=20,
        choices=ServiceDeskFinanceStatus.choices,
        default=ServiceDeskFinanceStatus.NOT_REQUIRED,
        db_index=True,
    )
    stock_status = models.CharField(
        max_length=20,
        choices=ServiceDeskStockStatus.choices,
        default=ServiceDeskStockStatus.NOT_REQUIRED,
        db_index=True,
    )
    credit_note_required = models.BooleanField(default=False, db_index=True)
    debit_note_required = models.BooleanField(default=False, db_index=True)
    stock_resolution_required = models.BooleanField(default=False, db_index=True)
    issue_summary = models.CharField(max_length=200)
    issue_details = models.TextField(blank=True, default="")
    reporter_name_snapshot = models.CharField(max_length=160, blank=True, default="")
    reporter_phone_snapshot = models.CharField(max_length=20, blank=True, default="")
    taxable_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    total_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    internal_notes = models.TextField(blank=True, default="")
    resolution_summary = models.TextField(blank=True, default="")
    service_due_at = models.DateTimeField(null=True, blank=True, db_index=True)
    authorized_at = models.DateTimeField(null=True, blank=True, db_index=True)
    resolved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    closed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="assigned_service_desk_cases",
    )
    authorized_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="authorized_service_desk_cases",
    )
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="resolved_service_desk_cases",
    )
    payment_exception_approved = models.BooleanField(default=False, db_index=True)
    payment_exception_acknowledged = models.BooleanField(default=False, db_index=True)
    payment_exception_reason = models.TextField(blank=True, default="")
    payment_exception_approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="payment_exception_approved_service_desk_cases",
    )
    payment_exception_approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="closed_service_desk_cases",
    )
    # Off-ledger Transport-Only Fare Memo (never posted to company accounts)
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

    class Meta:
        db_table = "service_desk_cases"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["case_type", "status", "created_at"]),
            models.Index(fields=["party", "created_at"]),
            models.Index(fields=["support_request", "created_at"]),
            models.Index(fields=["direct_sale", "created_at"]),
            models.Index(fields=["subscription", "created_at"]),
            models.Index(fields=["delivery", "created_at"]),
            models.Index(fields=["billing_invoice", "created_at"]),
            models.Index(fields=["assigned_to", "status"]),
            models.Index(fields=["finance_status", "stock_status"]),
        ]

    def clean(self):
        errors = {}
        expected_total = Decimal(str(self.taxable_total or MONEY_ZERO)) + Decimal(
            str(self.tax_total or MONEY_ZERO)
        )
        if self.total_amount != expected_total:
            errors["total_amount"] = "Total amount must equal taxable total plus tax total."
        if not self.issue_summary or not self.issue_summary.strip():
            errors["issue_summary"] = "Issue summary is required."
        if self.delivery_id and self.subscription_id and self.delivery.subscription_id != self.subscription_id:
            errors["delivery"] = "Linked delivery must belong to the selected subscription."
        if self.billing_invoice_id and self.subscription_id:
            invoice_subscription_id = getattr(self.billing_invoice, "subscription_id", None)
            if invoice_subscription_id and invoice_subscription_id != self.subscription_id:
                errors["billing_invoice"] = "Linked invoice must belong to the selected subscription."
        if self.billing_invoice_id and self.direct_sale_id:
            invoice_direct_sale_id = getattr(self.billing_invoice, "direct_sale_id", None)
            if invoice_direct_sale_id and invoice_direct_sale_id != self.direct_sale_id:
                errors["billing_invoice"] = "Linked invoice must belong to the selected direct sale."
        if self.support_request_id and self.subscription_id:
            support_subscription_id = getattr(self.support_request, "subscription_id", None)
            if support_subscription_id and support_subscription_id != self.subscription_id:
                errors["support_request"] = "Support request subscription must match the service case subscription."
        if self.inventory_item_id and self.product_id and self.inventory_item.product_id != self.product_id:
            errors["inventory_item"] = "Inventory item must match the selected product."
        if self.credit_note_id and self.billing_invoice_id and self.credit_note.original_invoice_id != self.billing_invoice_id:
            errors["credit_note"] = "Credit note must belong to the linked billing invoice."
        if self.debit_note_id and self.billing_invoice_id and self.debit_note.original_invoice_id != self.billing_invoice_id:
            errors["debit_note"] = "Debit note must belong to the linked billing invoice."
        if self.replacement_direct_sale_id and self.direct_sale_id and self.replacement_direct_sale_id == self.direct_sale_id:
            errors["replacement_direct_sale"] = "Replacement sale cannot be the same as the original direct sale."
        if self.case_type == ServiceDeskCaseType.DELIVERY_RETURN and not self.delivery_id:
            errors["delivery"] = "Delivery return cases must link a delivery record."
        if self.case_type in {
            ServiceDeskCaseType.SALES_RETURN,
            ServiceDeskCaseType.EXCHANGE,
        } and not (self.billing_invoice_id or self.direct_sale_id):
            errors["billing_invoice"] = "Sales return and exchange cases must link a billing invoice or direct sale."
        if self.status == ServiceDeskCaseStatus.RESOLVED and not (self.resolution_summary or "").strip():
            errors["resolution_summary"] = "Resolved cases must store a resolution summary."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                ServiceDeskCaseStatus.CLOSED,
                ServiceDeskCaseStatus.CANCELLED,
            },
        )
        self.case_no = (self.case_no or generate_service_case_no()).strip().upper()
        self.issue_summary = (self.issue_summary or "").strip()
        self.issue_details = (self.issue_details or "").strip()
        self.reporter_name_snapshot = (self.reporter_name_snapshot or "").strip()
        self.reporter_phone_snapshot = (self.reporter_phone_snapshot or "").strip()
        self.internal_notes = (self.internal_notes or "").strip()
        self.resolution_summary = (self.resolution_summary or "").strip()
        self.payment_exception_reason = (self.payment_exception_reason or "").strip()
        self.van_number = (self.van_number or "").strip().upper()
        self.transport_boy_name = (self.transport_boy_name or "").strip()
        self.transport_boy_phone = (self.transport_boy_phone or "").strip()
        self.transport_notes = (self.transport_notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.case_no


class ServiceDeskCaseLine(ServiceDeskTimeStampedModel):
    service_case = models.ForeignKey(
        ServiceDeskCase,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_case_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_desk_case_lines",
    )
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    disposition = models.CharField(
        max_length=20,
        choices=ServiceDeskLineDisposition.choices,
        default=ServiceDeskLineDisposition.INSPECT,
        db_index=True,
    )
    taxable_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "service_desk_case_lines"
        ordering = ["id"]

    def clean(self):
        errors = {}
        expected_total = Decimal(str(self.taxable_amount or MONEY_ZERO)) + Decimal(
            str(self.tax_amount or MONEY_ZERO)
        )
        if self.line_total != expected_total:
            errors["line_total"] = "Line total must equal taxable amount plus tax amount."
        if self.inventory_item_id and self.product_id and self.inventory_item.product_id != self.product_id:
            errors["inventory_item"] = "Inventory item must match the selected product."
        if not self.description or not self.description.strip():
            errors["description"] = "Line description is required."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.description = (self.description or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


# ─────────────────────────────────────────────────────────────────────────────
# WARRANTY & SERVICE TRACKING (Additive - Warranty & Service Policy v2.0)
# ─────────────────────────────────────────────────────────────────────────────

class WarrantyType(models.TextChoices):
    MANUFACTURING = "MANUFACTURING", "Manufacturing Defect (12-24 months)"
    STRUCTURAL = "STRUCTURAL", "Structural (3 years for furniture)"
    EXTENDED = "EXTENDED", "Extended Warranty (optional)"


class DefectClassification(models.TextChoices):
    MANUFACTURING_DEFECT = "MANUFACTURING_DEFECT", "Manufacturing Defect (COVERED)"
    WEAR_TEAR = "WEAR_TEAR", "Wear & Tear (NOT COVERED)"
    USER_DAMAGE = "USER_DAMAGE", "User Damage (NOT COVERED)"
    ENVIRONMENTAL = "ENVIRONMENTAL", "Environmental Damage (LIMITED)"
    UNVERIFIED = "UNVERIFIED", "Unverified (pending assessment)"


class ServiceRemedy(models.TextChoices):
    FREE_REPAIR = "FREE_REPAIR", "Free Repair (warranty)"
    FREE_REPLACEMENT = "FREE_REPLACEMENT", "Free Replacement (warranty)"
    PAID_REPAIR = "PAID_REPAIR", "Paid Repair (out-of-warranty)"
    PAID_REPLACEMENT = "PAID_REPLACEMENT", "Paid Replacement (out-of-warranty)"
    EXTENDED_WARRANTY = "EXTENDED_WARRANTY", "Extended Warranty Enrollment"
    DECLINED = "DECLINED", "Claim Declined"


class WarrantyClaim(ServiceDeskTimeStampedModel):
    """Warranty claim tracking for manufacturing defects and coverage"""

    # Link to service case
    service_case = models.OneToOneField(
        ServiceDeskCase,
        on_delete=models.PROTECT,
        related_name="warranty_claim",
    )

    # Product & subscription info
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="warranty_claims",
    )
    subscription = models.ForeignKey(
        Subscription,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="warranty_claims",
    )

    # Warranty details
    warranty_type = models.CharField(
        max_length=20,
        choices=WarrantyType.choices,
        default=WarrantyType.MANUFACTURING,
    )
    serial_number = models.CharField(max_length=80, blank=True, default="", db_index=True)
    warranty_card_number = models.CharField(max_length=80, blank=True, default="")
    is_accessory_claim = models.BooleanField(
        default=False,
        db_index=True,
        help_text="True if this claim is for an attached or outsourced accessory rather than the primary product.",
    )
    accessory_product = models.ForeignKey(
        Product,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="accessory_warranty_claims",
        help_text="Specific accessory item covered under claim if is_accessory_claim is True.",
    )
    sourcing_vendor = models.ForeignKey(
        'accounting.Vendor',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="vendor_warranty_claims",
        help_text="Third-party vendor providing warranty if this is an outsourced accessory.",
    )
    warranty_start_date = models.DateField()
    warranty_end_date = models.DateField()
    is_in_warranty = models.BooleanField(default=True, db_index=True)

    # Defect information
    defect_description = models.TextField()
    defect_date_discovered = models.DateField()
    defect_classification = models.CharField(
        max_length=30,
        choices=DefectClassification.choices,
        default=DefectClassification.UNVERIFIED,
        db_index=True,
    )

    # Claim process
    claim_submitted_at = models.DateTimeField(auto_now_add=True, db_index=True)
    claim_status = models.CharField(
        max_length=20,
        choices=[
            ('SUBMITTED', 'Submitted'),
            ('UNDER_ASSESSMENT', 'Under Assessment'),
            ('APPROVED', 'Approved'),
            ('REJECTED', 'Rejected'),
            ('RESOLVED', 'Resolved'),
        ],
        default='SUBMITTED',
        db_index=True,
    )

    # Assessment & verification
    assessment_notes = models.TextField(blank=True, default="")
    verified_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="verified_warranty_claims",
    )
    verified_at = models.DateTimeField(null=True, blank=True)

    # Remedy & resolution
    recommended_remedy = models.CharField(
        max_length=30,
        choices=ServiceRemedy.choices,
        default=ServiceRemedy.FREE_REPAIR,
    )
    remedy_cost_labor = models.DecimalField(
        max_digits=10, decimal_places=2, default=MONEY_ZERO
    )
    remedy_cost_parts = models.DecimalField(
        max_digits=10, decimal_places=2, default=MONEY_ZERO
    )
    remedy_cost_travel = models.DecimalField(
        max_digits=10, decimal_places=2, default=MONEY_ZERO
    )
    total_cost = models.DecimalField(
        max_digits=10, decimal_places=2, default=MONEY_ZERO
    )

    # Service center details
    authorized_service_center = models.CharField(max_length=160, blank=True, default="")
    service_center_contact = models.CharField(max_length=20, blank=True, default="")

    # P1.6 — Vendor Recovery / Credit Note tracking (protects shop owner margin!)
    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="warranty_recovery_claims",
    )
    vendor_recovery_expected = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO
    )
    vendor_recovery_received = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO
    )
    vendor_credit_note_ref = models.CharField(max_length=100, blank=True, default="")
    vendor_recovery_status = models.CharField(
        max_length=20,
        choices=[
            ("NOT_APPLICABLE", "Not Applicable"),
            ("PENDING", "Pending from Vendor"),
            ("PARTIAL", "Partially Recovered"),
            ("RECOVERED", "Recovered / Credit Note Received"),
        ],
        default="NOT_APPLICABLE",
        db_index=True,
    )

    # Service visit scheduling.
    #
    # These live on the claim rather than on WarrantyServiceCall because the
    # visit being scheduled here has not happened yet. WarrantyServiceCall
    # requires a WarrantyServiceRecord and records a visit that took place,
    # with a cost and technician notes; creating one at scheduling time would
    # mean inventing a service record for work nobody has done, and would make
    # "how many service calls have we performed" wrong.
    scheduled_date = models.DateField(null=True, blank=True, db_index=True)
    preferred_date = models.DateField(
        null=True, blank=True, help_text="Date the customer asked for"
    )
    technician_name = models.CharField(max_length=160, blank=True, default="")
    service_completed_at = models.DateTimeField(null=True, blank=True)

    # Timeline
    approved_at = models.DateTimeField(null=True, blank=True)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="approved_warranty_claims",
    )
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "warranty_claims"
        ordering = ["-claim_submitted_at"]
        indexes = [
            models.Index(fields=["product", "is_in_warranty"]),
            models.Index(fields=["claim_status", "claim_submitted_at"]),
            models.Index(fields=["defect_classification"]),
        ]

    def __str__(self):
        return f"WarrantyClaim {self.id} - {self.product.name} ({self.claim_status})"

    @property
    def days_to_report_deadline(self) -> int:
        """Days remaining to report defect (30-day window from discovery)"""
        from datetime import timedelta
        deadline = self.defect_date_discovered + timedelta(days=30)
        remaining = (deadline - timezone.localdate()).days
        return max(0, remaining)

    @property
    def is_claim_eligible(self) -> bool:
        """Check if claim is eligible (within 30-day reporting window)"""
        return self.days_to_report_deadline > 0 and self.is_in_warranty

    def approve_claim(self, approved_by, remedy, cost_labor, cost_parts, cost_travel=0):
        """Approve warranty claim"""
        self.claim_status = 'APPROVED'
        self.recommended_remedy = remedy
        self.remedy_cost_labor = cost_labor
        self.remedy_cost_parts = cost_parts
        self.remedy_cost_travel = cost_travel
        self.total_cost = cost_labor + cost_parts + cost_travel
        self.approved_at = timezone.now()
        self.approved_by = approved_by
        self.save()


class ServicePricing(ServiceDeskTimeStampedModel):
    """Service pricing configuration by product category & service type"""

    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="service_pricing",
    )

    # Labor costs
    warranty_labor_cost = models.DecimalField(
        max_digits=10, decimal_places=2, default=MONEY_ZERO,
        help_text="Free for warranty; applies to extended warranty"
    )
    out_of_warranty_labor_cost = models.DecimalField(
        max_digits=10, decimal_places=2, default=Decimal("1000"),
        help_text="₹500-2,000 range"
    )

    # Service call charges
    home_service_charge = models.DecimalField(
        max_digits=10, decimal_places=2, default=MONEY_ZERO,
        help_text="Free within 5km, ₹500 beyond for warranty"
    )
    travel_charge_beyond_5km = models.DecimalField(
        max_digits=10, decimal_places=2, default=Decimal("500")
    )

    # Service SLA
    home_visit_days = models.PositiveIntegerField(
        default=3,
        help_text="Days for technician home visit (warranty period)"
    )
    service_completion_days = models.PositiveIntegerField(
        default=14,
        help_text="Days to complete repair/replacement"
    )

    class Meta:
        db_table = "service_pricing"
        unique_together = ("product",)

    def __str__(self):
        return f"ServicePricing for {self.product.name}"


class WarrantyExtendedPlan(ServiceDeskTimeStampedModel):
    """Extended warranty plan purchase & enrollment"""

    subscription = models.ForeignKey(
        Subscription,
        on_delete=models.PROTECT,
        related_name="warranty_extended_plans",
    )
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="extended_warranty_plans",
    )

    # Plan details
    plan_duration_months = models.PositiveIntegerField(
        default=12,
        help_text="Additional months (typically 12, renewable)"
    )
    plan_cost = models.DecimalField(
        max_digits=10, decimal_places=2,
        help_text="5-10% of product price"
    )
    plan_cost_percentage = models.DecimalField(
        max_digits=4, decimal_places=2,
        help_text="5.00 to 10.00 percent"
    )

    # Enrollment dates
    enrollment_date = models.DateField()
    coverage_start_date = models.DateField()
    coverage_end_date = models.DateField()

    # Payment & status
    payment_status = models.CharField(
        max_length=20,
        choices=[('PENDING', 'Pending'), ('PAID', 'Paid'), ('CANCELLED', 'Cancelled')],
        default='PENDING',
    )
    paid_at = models.DateTimeField(null=True, blank=True)

    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "warranty_extended_plans"
        ordering = ["-enrollment_date"]

    def __str__(self):
        return f"ExtendedPlan {self.product.name} ({self.coverage_start_date})"


# ─────────────────────────────────────────────────────────────────────────────
# WARRANTY SERVICE RECORDS (Warranty tracking per Invoice/Delivery)
# ─────────────────────────────────────────────────────────────────────────────

class WarrantyServiceRecord(ServiceDeskTimeStampedModel):
    """Track warranty status and service history per invoice/delivery"""

    from billing.models import BillingInvoice
    from subscriptions.models import SubscriptionDelivery

    # Link to sale/invoice
    invoice = models.OneToOneField(
        BillingInvoice,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="warranty_record",
    )
    delivery = models.OneToOneField(
        SubscriptionDelivery,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="warranty_record",
    )

    # Product warranty details
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="warranty_service_records",
    )

    # Warranty period (from delivery date)
    delivery_date = models.DateField(db_index=True)
    warranty_manufacturing_end = models.DateField(db_index=True)
    warranty_structural_end = models.DateField(null=True, blank=True)

    # Warranty status
    is_in_manufacturing_warranty = models.BooleanField(default=True, db_index=True)
    is_in_structural_warranty = models.BooleanField(default=True, db_index=True)
    has_extended_warranty = models.BooleanField(default=False, db_index=True)

    # Service history
    total_service_calls = models.PositiveIntegerField(default=0)
    total_warranty_claims = models.PositiveIntegerField(default=0)
    last_service_date = models.DateField(null=True, blank=True)

    # Notes
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "warranty_service_records"
        ordering = ["-delivery_date"]
        indexes = [
            models.Index(fields=["product", "is_in_manufacturing_warranty"]),
            models.Index(fields=["delivery_date"]),
            models.Index(fields=["warranty_manufacturing_end"]),
        ]

    def __str__(self):
        return f"WarrantyRecord {self.product.name} (Delivery: {self.delivery_date})"

    @property
    def days_until_manufacturing_warranty_expires(self) -> int:
        """Days remaining in manufacturing warranty"""
        remaining = (self.warranty_manufacturing_end - timezone.localdate()).days
        return max(0, remaining)

    @property
    def days_until_structural_warranty_expires(self) -> int:
        """Days remaining in structural warranty"""
        if not self.warranty_structural_end:
            return 0
        remaining = (self.warranty_structural_end - timezone.localdate()).days
        return max(0, remaining)

    @property
    def warranty_status_display(self) -> str:
        """Human-readable warranty status"""
        if self.is_in_manufacturing_warranty:
            return f"Manufacturing: {self.days_until_manufacturing_warranty_expires} days"
        if self.is_in_structural_warranty:
            return f"Structural: {self.days_until_structural_warranty_expires} days"
        if self.has_extended_warranty:
            return "Extended warranty active"
        return "Out of warranty"

    def update_warranty_status(self):
        """Update warranty status based on current date"""
        today = timezone.localdate()
        self.is_in_manufacturing_warranty = today <= self.warranty_manufacturing_end
        if self.warranty_structural_end:
            self.is_in_structural_warranty = today <= self.warranty_structural_end
        self.save()


class WarrantyServiceCall(ServiceDeskTimeStampedModel):
    """Track individual service calls against warranty records"""

    warranty_record = models.ForeignKey(
        WarrantyServiceRecord,
        on_delete=models.PROTECT,
        related_name="service_calls",
    )
    service_case = models.ForeignKey(
        ServiceDeskCase,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="warranty_service_calls",
    )

    # Service details
    service_call_date = models.DateField(db_index=True)
    service_type = models.CharField(
        max_length=30,
        choices=[
            ('REPAIR', 'Repair'),
            ('REPLACEMENT', 'Replacement'),
            ('MAINTENANCE', 'Maintenance'),
            ('INSPECTION', 'Inspection'),
        ],
        default='REPAIR',
    )

    # Warranty coverage
    is_warranty_covered = models.BooleanField(default=True, db_index=True)
    coverage_type = models.CharField(
        max_length=20,
        choices=[
            ('MANUFACTURING', 'Manufacturing Warranty'),
            ('STRUCTURAL', 'Structural Warranty'),
            ('EXTENDED', 'Extended Warranty'),
            ('PAID', 'Paid Service'),
        ],
        blank=True,
        default='',
    )

    # Cost
    service_cost = models.DecimalField(
        max_digits=10, decimal_places=2,
        default=MONEY_ZERO,
        help_text="Total service cost (0 if warranty covered)"
    )

    # Notes
    technician_notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "warranty_service_calls"
        ordering = ["-service_call_date"]
        indexes = [
            models.Index(fields=["warranty_record", "service_call_date"]),
            models.Index(fields=["is_warranty_covered"]),
        ]

    def __str__(self):
        return f"ServiceCall {self.warranty_record.product.name} ({self.service_call_date})"


from service_desk.support_ticket_models import (  # noqa: E402,F401
    SupportTicket,
    SupportTicketAttachment,
    SupportTicketCategory,
    SupportTicketComment,
    SupportTicketEvent,
    SupportTicketEventType,
    SupportTicketLink,
    SupportTicketLinkType,
    SupportTicketPriority,
    SupportTicketSource,
    SupportTicketStatus,
)

class PartnerSupportTicketStatus(models.TextChoices):
    OPEN = "OPEN", "Open"
    IN_PROGRESS = "IN_PROGRESS", "In progress"
    RESOLVED = "RESOLVED", "Resolved"
    CLOSED = "CLOSED", "Closed"


class PartnerSupportTicket(ServiceDeskTimeStampedModel):
    """A support request raised by a partner about their own account.

    Deliberately NOT CustomerSupportRequest with a nullable customer. A partner
    is not a customer: the queue is different, the person answering is
    different, and the questions are about commission and settlement rather
    than a purchase. Making the customer FK nullable to accommodate a second
    actor would mean every query against customer support requests has to
    remember to exclude partner rows, and one that forgets shows a partner's
    commission dispute in a customer queue.

    Also not ServiceDeskCase, which is anchored to a subscription or delivery —
    a partner asking why a settlement is late has neither.
    """

    partner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="support_tickets",
    )
    subject = models.CharField(max_length=200)
    category = models.CharField(max_length=50, blank=True, default="")
    priority = models.CharField(max_length=20, blank=True, default="MEDIUM")
    description = models.TextField()
    status = models.CharField(
        max_length=20,
        choices=PartnerSupportTicketStatus.choices,
        default=PartnerSupportTicketStatus.OPEN,
        db_index=True,
    )
    response = models.TextField(blank=True, default="")
    responded_at = models.DateTimeField(null=True, blank=True)
    responded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="answered_partner_tickets",
    )

    class Meta:
        db_table = "partner_support_tickets"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["partner", "status"]),
        ]

    def __str__(self):
        return f"PartnerTicket #{self.pk} ({self.status})"


# ─────────────────────────────────────────────────────────────────────────────
# GLOBAL SERVICE & WARRANTY MANAGEMENT (In-Warranty + Paid Add-On Services)
# ─────────────────────────────────────────────────────────────────────────────


def generate_service_warranty_request_no() -> str:
    from django.utils.crypto import get_random_string

    return f"SRV-{timezone.now().strftime('%Y%m%d%H%M%S')}-{get_random_string(4).upper()}"


class ServiceTechnicianRole(models.TextChoices):
    ENGINEER = "ENGINEER", "Service Engineer"
    TECHNICIAN = "TECHNICIAN", "Technician"
    CARPENTER = "CARPENTER", "Carpenter"
    POLISH_MAN = "POLISH_MAN", "Polish Man"
    UPHOLSTERER = "UPHOLSTERER", "Upholsterer"
    INSTALLER = "INSTALLER", "Installer / Assembler"
    ELECTRICIAN = "ELECTRICIAN", "Electrician"
    OTHER = "OTHER", "Other Specialist"


class ServiceTechnicianEngagementType(models.TextChoices):
    IN_HOUSE = "IN_HOUSE", "Regular / Monthly Labour Staff"
    MONTHLY_LABOUR = "MONTHLY_LABOUR", "Monthly Labour Staff"
    CONTRACTOR = "CONTRACTOR", "Freelance / External Contractor"
    FREELANCE = "FREELANCE", "Freelance Worker"
    HOURLY_WAGE = "HOURLY_WAGE", "Hourly Wage Worker"
    DAILY_WAGE = "DAILY_WAGE", "Daily Wage Worker"
    PROJECT_WORK = "PROJECT_WORK", "Project / Work-Oriented Staff"
    VENDOR_PARTNER = "VENDOR_PARTNER", "Authorized 3rd-Party Partner / Vendor"


class ServiceTechnician(ServiceDeskTimeStampedModel):
    """Master directory of workshop workers, technicians, carpenters, polishers, freelance labour, and 3rd-party providers."""

    name = models.CharField(max_length=160)
    phone = models.CharField(max_length=30, db_index=True)
    alternate_phone = models.CharField(max_length=30, blank=True, default="")
    role = models.CharField(
        max_length=24,
        choices=ServiceTechnicianRole.choices,
        default=ServiceTechnicianRole.TECHNICIAN,
        db_index=True,
    )
    engagement_type = models.CharField(
        max_length=24,
        choices=ServiceTechnicianEngagementType.choices,
        default=ServiceTechnicianEngagementType.CONTRACTOR,
        db_index=True,
    )
    employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_technician_profiles",
    )
    staff_user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_worker_profiles",
    )
    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_technicians",
    )
    default_labour_rate = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    hourly_rate = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    daily_rate = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    monthly_salary = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    project_rate = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_worker_staff = models.BooleanField(default=True, db_index=True)
    address = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "service_technicians"
        ordering = ["name", "id"]
        indexes = [
            models.Index(fields=["role", "is_active"]),
            models.Index(fields=["phone"]),
        ]

    def clean(self):
        errors = {}
        if not (self.name or "").strip():
            errors["name"] = "Technician/provider name is required."
        if not (self.phone or "").strip():
            errors["phone"] = "Phone number is required."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.name = (self.name or "").strip()
        self.phone = (self.phone or "").strip()
        self.alternate_phone = (self.alternate_phone or "").strip()
        self.address = (self.address or "").strip()
        self.notes = (self.notes or "").strip()
        if self.employee_id and not self.staff_user_id:
            identity = getattr(self.employee, "staff_identity", None)
            if identity is not None and identity.user_id:
                self.staff_user_id = identity.user_id
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.get_role_display()} - {self.phone})"


class ServiceWarrantyMode(models.TextChoices):
    WARRANTY_FREE = "WARRANTY_FREE", "In-Warranty (Free after Bill Verification)"
    ADDON_AFTER_WARRANTY = "ADDON_AFTER_WARRANTY", "Add-On Service (After Warranty)"
    OUT_OF_WARRANTY_PAID = "OUT_OF_WARRANTY_PAID", "Chargeable Service (Without Warranty)"


class ServiceWarrantyRequestStatus(models.TextChoices):
    SUBMITTED = "SUBMITTED", "Submitted"
    BILL_VERIFICATION_PENDING = "BILL_VERIFICATION_PENDING", "Warranty Bill Verification Pending"
    WARRANTY_APPROVED_FREE = "WARRANTY_APPROVED_FREE", "Warranty Verified & Approved (Free)"
    WARRANTY_REJECTED = "WARRANTY_REJECTED", "Warranty Rejected"
    ESTIMATED = "ESTIMATED", "Services & Charges Added"
    TECHNICIAN_ASSIGNED = "TECHNICIAN_ASSIGNED", "Technician / Labour Assigned"
    IN_PROGRESS = "IN_PROGRESS", "Service In Progress"
    COMPLETED = "COMPLETED", "Service Completed"
    SETTLED_ON_LEDGER = "SETTLED_ON_LEDGER", "Settled & Posted on Ledger"
    CANCELLED = "CANCELLED", "Cancelled"


class WarrantyBillVerificationStatus(models.TextChoices):
    NOT_REQUIRED = "NOT_REQUIRED", "Not Required (Chargeable)"
    PENDING = "PENDING", "Pending Admin Verification"
    APPROVED_FREE = "APPROVED_FREE", "Verified & Approved (Free Service)"
    REJECTED = "REJECTED", "Rejected (Invalid / Expired Bill)"
    CONVERTED_PAID = "CONVERTED_PAID", "Converted to Chargeable Service"


class ServiceWarrantyCategory(models.TextChoices):
    WARRANTY_DEFECT = "WARRANTY_DEFECT", "Warranty Defect"
    CARPENTER = "CARPENTER", "Carpenter Work"
    POLISH = "POLISH", "Furniture Polishing & Finishing"
    REPAIR = "REPAIR", "Repair & Refurbishment"
    INSTALLATION = "INSTALLATION", "Assembly & Installation"
    UPHOLSTERY = "UPHOLSTERY", "Upholstery & Cushion"
    HARDWARE = "HARDWARE", "Hardware & Fittings"
    MAINTENANCE = "MAINTENANCE", "Maintenance / AMC"
    OTHER = "OTHER", "Other Service"


class ServicePaymentStatus(models.TextChoices):
    NOT_APPLICABLE = "NOT_APPLICABLE", "Not Applicable (Free)"
    UNPAID = "UNPAID", "Unpaid"
    PARTIAL = "PARTIAL", "Partially Paid"
    PAID = "PAID", "Paid"


class LabourPayoutStatus(models.TextChoices):
    NOT_APPLICABLE = "NOT_APPLICABLE", "Not Applicable"
    UNPAID = "UNPAID", "Payable / Unpaid"
    PAID = "PAID", "Paid"


class ServiceRequestFulfillmentMode(models.TextChoices):
    IN_HOUSE_STAFF = "IN_HOUSE_STAFF", "Worker / Labour Staff"
    THIRD_PARTY = "THIRD_PARTY", "3rd-Party Service Provider"


class EstimateVarianceStatus(models.TextChoices):
    NOT_ESTIMATED = "NOT_ESTIMATED", "Not Estimated"
    ON_ESTIMATE = "ON_ESTIMATE", "On Estimate"
    OVER_ESTIMATED = "OVER_ESTIMATED", "Over-Estimated (Cost Saved)"
    UNDER_ESTIMATED = "UNDER_ESTIMATED", "Under-Estimated (Cost Overrun)"


class ServiceWarrantyRequest(ServiceDeskTimeStampedModel):
    """Unified request for both In-Warranty Free Service and Chargeable Add-on Services."""

    request_no = models.CharField(
        max_length=40,
        unique=True,
        default=generate_service_warranty_request_no,
        db_index=True,
    )
    service_mode = models.CharField(
        max_length=24,
        choices=ServiceWarrantyMode.choices,
        default=ServiceWarrantyMode.ADDON_AFTER_WARRANTY,
        db_index=True,
    )
    status = models.CharField(
        max_length=32,
        choices=ServiceWarrantyRequestStatus.choices,
        default=ServiceWarrantyRequestStatus.SUBMITTED,
        db_index=True,
    )
    service_category = models.CharField(
        max_length=24,
        choices=ServiceWarrantyCategory.choices,
        default=ServiceWarrantyCategory.REPAIR,
        db_index=True,
    )

    # Customer (nullable so admin can register walk-in / unregistered customers)
    customer = models.ForeignKey(
        "customers.Customer",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    is_registered_customer = models.BooleanField(default=False, db_index=True)
    customer_name = models.CharField(max_length=160)
    customer_phone = models.CharField(max_length=30, db_index=True)
    customer_address = models.TextField(blank=True, default="")
    created_by_role = models.CharField(
        max_length=16,
        choices=[("CUSTOMER", "Customer Portal"), ("ADMIN", "Admin Registered")],
        default="CUSTOMER",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_service_warranty_requests",
    )

    # Product & purchase links (all optional for non-catalog / outside purchases)
    product = models.ForeignKey(
        Product,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    product_name_snapshot = models.CharField(max_length=200, blank=True, default="")
    subscription = models.ForeignKey(
        Subscription,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    billing_invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    serial_number = models.CharField(max_length=80, blank=True, default="")
    invoice_number_input = models.CharField(max_length=80, blank=True, default="")
    purchase_date = models.DateField(null=True, blank=True)

    # Issue & Schedule
    issue_title = models.CharField(max_length=200)
    issue_description = models.TextField(blank=True, default="")
    preferred_date = models.DateField(null=True, blank=True)
    scheduled_date = models.DateField(null=True, blank=True, db_index=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    resolution_notes = models.TextField(blank=True, default="")

    # Warranty bill upload & verification
    warranty_bill_file = models.FileField(
        upload_to="service_warranty/bills/%Y/%m/",
        null=True,
        blank=True,
    )
    warranty_bill_original_name = models.CharField(max_length=255, blank=True, default="")
    warranty_bill_uploaded_at = models.DateTimeField(null=True, blank=True)
    warranty_verification_status = models.CharField(
        max_length=24,
        choices=WarrantyBillVerificationStatus.choices,
        default=WarrantyBillVerificationStatus.NOT_REQUIRED,
        db_index=True,
    )
    warranty_verified_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="verified_service_warranty_requests",
    )
    warranty_verified_at = models.DateTimeField(null=True, blank=True)
    warranty_verification_notes = models.TextField(blank=True, default="")

    # Assigned Engineer / Technician / Carpenter / Polish Man OR 3rd-Party Provider
    fulfillment_mode = models.CharField(
        max_length=24,
        choices=ServiceRequestFulfillmentMode.choices,
        default=ServiceRequestFulfillmentMode.IN_HOUSE_STAFF,
        db_index=True,
    )
    assigned_employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_service_warranty_requests",
    )
    third_party_vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="third_party_service_warranty_requests",
    )
    third_party_provider_name = models.CharField(max_length=160, blank=True, default="")
    third_party_provider_phone = models.CharField(max_length=30, blank=True, default="")
    third_party_provider_details = models.TextField(blank=True, default="")
    technician = models.ForeignKey(
        ServiceTechnician,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_requests",
    )
    assigned_person_name = models.CharField(max_length=160, blank=True, default="")
    assigned_person_phone = models.CharField(max_length=30, blank=True, default="")
    assigned_person_role = models.CharField(max_length=40, blank=True, default="")
    assigned_person_labour_details = models.TextField(blank=True, default="")
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_service_warranty_requests",
    )
    assigned_at = models.DateTimeField(null=True, blank=True)

    # Estimate Setup & Post-Service Over/Under-Estimate Variance
    estimated_customer_charge = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    estimated_labour_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    estimated_material_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    estimated_other_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    estimated_total_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    estimate_locked = models.BooleanField(default=False)
    estimate_variance_status = models.CharField(
        max_length=24,
        choices=EstimateVarianceStatus.choices,
        default=EstimateVarianceStatus.NOT_ESTIMATED,
        db_index=True,
    )
    estimate_variance_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
    )
    estimate_variance_reason = models.TextField(blank=True, default="")
    estimate_reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_service_estimates",
    )
    estimate_reviewed_at = models.DateTimeField(null=True, blank=True)

    # Service Proforma & Invoice Document Metadata
    tax_total = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    proforma_no = models.CharField(max_length=40, blank=True, default="", db_index=True)
    proforma_generated_at = models.DateTimeField(null=True, blank=True)
    service_invoice_no = models.CharField(max_length=40, blank=True, default="", db_index=True)
    service_invoice_generated_at = models.DateTimeField(null=True, blank=True)

    # Financial & Profit Truth (backend computed)
    is_free_warranty_service = models.BooleanField(default=False, db_index=True)
    total_service_charge = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    technician_labour_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    raw_material_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    other_expense_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    net_service_profit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
    )

    # Payment & Payout Status
    customer_payment_status = models.CharField(
        max_length=20,
        choices=ServicePaymentStatus.choices,
        default=ServicePaymentStatus.UNPAID,
        db_index=True,
    )
    customer_paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    customer_payment_method = models.CharField(max_length=24, blank=True, default="")
    customer_finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_customer_collections",
    )

    labour_payout_status = models.CharField(
        max_length=20,
        choices=LabourPayoutStatus.choices,
        default=LabourPayoutStatus.NOT_APPLICABLE,
        db_index=True,
    )
    labour_paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    labour_finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_labour_payouts",
    )

    # Accounting Ledger Links
    ledger_posted = models.BooleanField(default=False, db_index=True)
    ledger_posted_at = models.DateTimeField(null=True, blank=True)
    journal_entry = models.ForeignKey(
        "accounting.JournalEntry",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    labour_payout_journal_entry = models.ForeignKey(
        "accounting.JournalEntry",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_labour_payout_requests",
    )

    # Links to existing ServiceDeskCase & WarrantyClaim
    service_case = models.ForeignKey(
        ServiceDeskCase,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )
    warranty_claim = models.ForeignKey(
        WarrantyClaim,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_requests",
    )

    class Meta:
        db_table = "service_warranty_requests"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["service_mode", "status", "created_at"]),
            models.Index(fields=["customer", "created_at"]),
            models.Index(fields=["customer_phone"]),
            models.Index(fields=["warranty_verification_status", "created_at"]),
            models.Index(fields=["ledger_posted", "created_at"]),
        ]

    def clean(self):
        errors = {}
        if not (self.customer_name or "").strip():
            errors["customer_name"] = "Customer name is required."
        if not (self.customer_phone or "").strip():
            errors["customer_phone"] = "Customer phone number is required."
        if not (self.issue_title or "").strip():
            errors["issue_title"] = "Issue / service title is required."
        if errors:
            raise ValidationError(errors)

    def recalculate_financials(self, *, save: bool = False):
        service_lines = list(self.service_lines.all())
        service_lines_total = sum(
            (Decimal(str(line.line_total_charge or MONEY_ZERO)) for line in service_lines),
            MONEY_ZERO,
        )
        service_tax_total = sum(
            (Decimal(str(line.tax_amount or MONEY_ZERO)) for line in service_lines),
            MONEY_ZERO,
        )
        billable_material_total = sum(
            (
                Decimal(str(line.customer_charge_amount or MONEY_ZERO))
                for line in self.material_lines.all()
                if line.is_billable_to_customer
            ),
            MONEY_ZERO,
        )
        material_cost_total = sum(
            (Decimal(str(line.total_cost or MONEY_ZERO)) for line in self.material_lines.all()),
            MONEY_ZERO,
        )
        if self.is_free_warranty_service:
            self.tax_total = MONEY_ZERO
            self.total_service_charge = MONEY_ZERO
            self.customer_payment_status = ServicePaymentStatus.NOT_APPLICABLE
        else:
            self.tax_total = service_tax_total.quantize(Decimal("0.01"))
            self.total_service_charge = (
                service_lines_total + billable_material_total + self.tax_total
            ).quantize(Decimal("0.01"))
            if self.total_service_charge <= MONEY_ZERO:
                self.customer_payment_status = ServicePaymentStatus.NOT_APPLICABLE
            elif self.customer_paid_amount >= self.total_service_charge:
                self.customer_payment_status = ServicePaymentStatus.PAID
            elif self.customer_paid_amount > MONEY_ZERO:
                self.customer_payment_status = ServicePaymentStatus.PARTIAL
            else:
                self.customer_payment_status = ServicePaymentStatus.UNPAID

        self.raw_material_cost = material_cost_total.quantize(Decimal("0.01"))
        labour = Decimal(str(self.technician_labour_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        other = Decimal(str(self.other_expense_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        if labour <= MONEY_ZERO:
            self.labour_payout_status = LabourPayoutStatus.NOT_APPLICABLE
        elif self.labour_paid_amount >= labour:
            self.labour_payout_status = LabourPayoutStatus.PAID
        else:
            self.labour_payout_status = LabourPayoutStatus.UNPAID

        # Estimate & Variance Calculation (Over-Estimate vs Under-Estimate)
        est_labour = Decimal(str(self.estimated_labour_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        est_material = Decimal(str(self.estimated_material_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        est_other = Decimal(str(self.estimated_other_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        est_total = (est_labour + est_material + est_other).quantize(Decimal("0.01"))
        self.estimated_total_cost = est_total
        actual_total_cost = (labour + self.raw_material_cost + other).quantize(Decimal("0.01"))

        if est_total <= MONEY_ZERO and Decimal(str(self.estimated_customer_charge or MONEY_ZERO)) <= MONEY_ZERO:
            self.estimate_variance_status = EstimateVarianceStatus.NOT_ESTIMATED
            self.estimate_variance_amount = MONEY_ZERO
        else:
            variance = (actual_total_cost - est_total).quantize(Decimal("0.01"))
            self.estimate_variance_amount = variance
            if variance > MONEY_ZERO:
                self.estimate_variance_status = EstimateVarianceStatus.UNDER_ESTIMATED
            elif variance < MONEY_ZERO:
                self.estimate_variance_status = EstimateVarianceStatus.OVER_ESTIMATED
            else:
                self.estimate_variance_status = EstimateVarianceStatus.ON_ESTIMATE

        self.net_service_profit = (
            self.total_service_charge - labour - self.raw_material_cost - other
        ).quantize(Decimal("0.01"))

        if save:
            self.save(
                update_fields=[
                    "tax_total",
                    "total_service_charge",
                    "raw_material_cost",
                    "net_service_profit",
                    "customer_payment_status",
                    "labour_payout_status",
                    "estimated_total_cost",
                    "estimate_variance_status",
                    "estimate_variance_amount",
                    "updated_at",
                ]
            )

    def save(self, *args, **kwargs):
        self.request_no = (self.request_no or generate_service_warranty_request_no()).strip().upper()
        self.customer_name = (self.customer_name or "").strip()
        self.customer_phone = (self.customer_phone or "").strip()
        self.customer_address = (self.customer_address or "").strip()
        self.product_name_snapshot = (self.product_name_snapshot or "").strip()
        if not self.product_name_snapshot and self.product_id:
            self.product_name_snapshot = self.product.name
        self.issue_title = (self.issue_title or "").strip()
        self.issue_description = (self.issue_description or "").strip()
        self.serial_number = (self.serial_number or "").strip()
        self.invoice_number_input = (self.invoice_number_input or "").strip()
        self.assigned_person_name = (self.assigned_person_name or "").strip()
        self.assigned_person_phone = (self.assigned_person_phone or "").strip()
        self.assigned_person_role = (self.assigned_person_role or "").strip()
        self.assigned_person_labour_details = (self.assigned_person_labour_details or "").strip()
        self.third_party_provider_name = (self.third_party_provider_name or "").strip()
        self.third_party_provider_phone = (self.third_party_provider_phone or "").strip()
        self.third_party_provider_details = (self.third_party_provider_details or "").strip()
        self.estimate_variance_reason = (self.estimate_variance_reason or "").strip()
        self.warranty_verification_notes = (self.warranty_verification_notes or "").strip()
        self.resolution_notes = (self.resolution_notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.request_no} - {self.customer_name}"


class ServiceWarrantyServiceLine(ServiceDeskTimeStampedModel):
    """Individual service line item on a ServiceWarrantyRequest (e.g. Polish ₹1200, Hinge Fix ₹800)."""

    service_request = models.ForeignKey(
        ServiceWarrantyRequest,
        on_delete=models.CASCADE,
        related_name="service_lines",
    )
    service_catalog_item = models.ForeignKey(
        "inventory.ServiceCatalogItem",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_lines",
    )
    service_name = models.CharField(max_length=200)
    service_type = models.CharField(max_length=30, default="REPAIR")
    quantity = models.DecimalField(
        max_digits=10,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_charge = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    line_total_charge = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    tax_rate_percent = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    tax_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    technician_share = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "service_warranty_service_lines"
        ordering = ["id"]

    def save(self, *args, **kwargs):
        self.service_name = (self.service_name or "").strip()
        self.notes = (self.notes or "").strip()
        qty = Decimal(str(self.quantity or Decimal("1.000")))
        unit = Decimal(str(self.unit_charge or MONEY_ZERO))
        self.line_total_charge = (qty * unit).quantize(Decimal("0.01"))
        rate = Decimal(str(self.tax_rate_percent or MONEY_ZERO))
        self.tax_amount = (
            (self.line_total_charge * rate / Decimal("100.00")).quantize(Decimal("0.01"))
            if rate > MONEY_ZERO and self.line_total_charge > MONEY_ZERO
            else MONEY_ZERO
        )
        self.full_clean()
        super().save(*args, **kwargs)


class ServiceWarrantyMaterialLine(ServiceDeskTimeStampedModel):
    """Raw materials or spare parts required/consumed for a service job."""

    service_request = models.ForeignKey(
        ServiceWarrantyRequest,
        on_delete=models.CASCADE,
        related_name="material_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_material_lines",
    )
    material_name = models.CharField(max_length=200)
    unit_of_measure = models.CharField(max_length=30, default="PCS")
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    total_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_billable_to_customer = models.BooleanField(default=False)
    customer_charge_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    stock_location = models.ForeignKey(
        "inventory.StockLocation",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_material_lines",
    )
    stock_deducted = models.BooleanField(default=False)
    stock_ledger_id = models.PositiveBigIntegerField(null=True, blank=True)
    issued_at = models.DateTimeField(default=timezone.now, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "service_warranty_material_lines"
        ordering = ["id"]

    def save(self, *args, **kwargs):
        self.material_name = (self.material_name or "").strip()
        self.unit_of_measure = (self.unit_of_measure or "PCS").strip()
        self.notes = (self.notes or "").strip()
        qty = Decimal(str(self.quantity or Decimal("1.000")))
        cost = Decimal(str(self.unit_cost or MONEY_ZERO))
        self.total_cost = (qty * cost).quantize(Decimal("0.01"))
        if not self.is_billable_to_customer:
            self.customer_charge_amount = MONEY_ZERO
        self.full_clean()
        super().save(*args, **kwargs)


class ServiceWarrantyStatusEvent(models.Model):
    """Immutable audit timeline for ServiceWarrantyRequest."""

    service_request = models.ForeignKey(
        ServiceWarrantyRequest,
        on_delete=models.CASCADE,
        related_name="events",
    )
    event_type = models.CharField(max_length=48, db_index=True)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_warranty_events",
    )
    note = models.TextField(blank=True, default="")
    payload = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        db_table = "service_warranty_status_events"
        ordering = ["created_at", "id"]
        indexes = [
            models.Index(fields=["service_request", "created_at"]),
        ]


# ---------------------------------------------------------------------------
# Maintenance Management (Finished Goods, Rental Assets, Sold Goods & Vendor Warehouse)
# ---------------------------------------------------------------------------

def generate_maintenance_order_no() -> str:
    from django.utils.crypto import get_random_string

    return f"MNT-{timezone.now().strftime('%Y%m%d%H%M%S')}-{get_random_string(4).upper()}"


class MaintenanceSourceType(models.TextChoices):
    FINISHED_GOOD = "FINISHED_GOOD", "Finished Good Stock"
    RENTAL_ASSET = "RENTAL_ASSET", "Rental / Lease Asset"
    SOLD_GOOD = "SOLD_GOOD", "Sold / Customer Good"


class MaintenanceLocationMode(models.TextChoices):
    OWN_WAREHOUSE = "OWN_WAREHOUSE", "Own Warehouse / Workshop"
    VENDOR_WAREHOUSE = "VENDOR_WAREHOUSE", "Vendor Warehouse / 3rd-Party"


class MaintenanceOrderStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft / Estimate Created"
    DISPATCHED = "DISPATCHED", "Dispatched to Maintenance"
    IN_MAINTENANCE = "IN_MAINTENANCE", "Under Maintenance / Repair"
    COMPLETED_RETURNED = "COMPLETED_RETURNED", "Completed & Returned"
    SCRAPPED = "SCRAPPED", "Scrapped / Written Off"
    CANCELLED = "CANCELLED", "Cancelled"


class MaintenanceOrder(ServiceDeskTimeStampedModel):
    """Unified maintenance tracking for Finished Goods stock, Rental Assets, and Sold Goods.

    Tracks:
    - Stock movements into Own Maintenance Warehouse or Vendor Maintenance Warehouse
    - RentalAsset status transitions (UNDER_REPAIR -> AVAILABLE / RETIRED)
    - Sold goods customer repair estimates, customer van fare, and customer billing
    - Going + return transport cost, workshop labour, vendor repair charge, raw materials, & over/under-estimate variance
    - Balanced double-entry accounting ledger bridge
    """

    order_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_maintenance_order_no,
    )
    source_type = models.CharField(
        max_length=24,
        choices=MaintenanceSourceType.choices,
        default=MaintenanceSourceType.FINISHED_GOOD,
        db_index=True,
    )
    location_mode = models.CharField(
        max_length=24,
        choices=MaintenanceLocationMode.choices,
        default=MaintenanceLocationMode.OWN_WAREHOUSE,
        db_index=True,
    )
    status = models.CharField(
        max_length=24,
        choices=MaintenanceOrderStatus.choices,
        default=MaintenanceOrderStatus.DRAFT,
        db_index=True,
    )

    # Stock / Product / Rental / Sold-Goods Links
    inventory_item = models.ForeignKey(
        "inventory.InventoryItem",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    product = models.ForeignKey(
        "products_core.Product",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    product_name_snapshot = models.CharField(max_length=200, blank=True, default="")
    sku_snapshot = models.CharField(max_length=80, blank=True, default="")
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    rental_asset = models.ForeignKey(
        "products_core.RentalAsset",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    subscription = models.ForeignKey(
        "contracts.Subscription",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    direct_sale = models.ForeignKey(
        "billing.DirectSale",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    billing_invoice = models.ForeignKey(
        "billing.BillingInvoice",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    customer = models.ForeignKey(
        "customers.Customer",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    customer_name = models.CharField(max_length=160, blank=True, default="")
    customer_phone = models.CharField(max_length=30, blank=True, default="", db_index=True)
    customer_address = models.TextField(blank=True, default="")
    service_request = models.ForeignKey(
        ServiceWarrantyRequest,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    service_catalog_item = models.ForeignKey(
        "inventory.ServiceCatalogItem",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )

    # Locations & Fulfillment (Own Warehouse / Vendor Warehouse / Staff)
    source_location = models.ForeignKey(
        "inventory.StockLocation",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders_outgoing",
    )
    maintenance_location = models.ForeignKey(
        "inventory.StockLocation",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders_held",
    )
    return_location = models.ForeignKey(
        "inventory.StockLocation",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders_incoming",
    )
    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    vendor_name = models.CharField(max_length=160, blank=True, default="")
    vendor_phone = models.CharField(max_length=30, blank=True, default="")
    assigned_technician = models.ForeignKey(
        ServiceTechnician,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    assigned_employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )

    # Stock Ledger Movement References (Idempotency)
    stock_dispatched = models.BooleanField(default=False, db_index=True)
    stock_returned = models.BooleanField(default=False, db_index=True)
    dispatch_ledger_out = models.ForeignKey(
        "inventory.StockLedger",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_dispatch_outs",
    )
    dispatch_ledger_in = models.ForeignKey(
        "inventory.StockLedger",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_dispatch_ins",
    )
    return_ledger_out = models.ForeignKey(
        "inventory.StockLedger",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_return_outs",
    )
    return_ledger_in = models.ForeignKey(
        "inventory.StockLedger",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_return_ins",
    )

    # Scope & Timeline
    issue_title = models.CharField(max_length=200)
    issue_details = models.TextField(blank=True, default="")
    work_notes = models.TextField(blank=True, default="")
    transport_vehicle_details = models.CharField(max_length=160, blank=True, default="")
    dispatched_at = models.DateTimeField(null=True, blank=True)
    expected_return_date = models.DateField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    # Cost Estimate & Over/Under Variance
    estimated_repair_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    estimated_material_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    estimated_transport_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    estimated_total_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    estimated_van_fare_charge = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    estimated_customer_charge = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    estimate_locked = models.BooleanField(default=False)
    estimate_variance_status = models.CharField(
        max_length=24,
        choices=EstimateVarianceStatus.choices,
        default=EstimateVarianceStatus.NOT_ESTIMATED,
        db_index=True,
    )
    estimate_variance_amount = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO
    )
    estimate_variance_reason = models.TextField(blank=True, default="")

    # Actual Internal Costs (Business Cost Sheet)
    outbound_transport_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    return_transport_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    total_transport_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    workshop_labour_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    vendor_repair_charge = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    raw_material_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    other_expense_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    total_maintenance_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )

    # Customer Billing & Van Fare (Sold Goods / Chargeable Repairs)
    is_customer_billable = models.BooleanField(default=False, db_index=True)
    customer_repair_charge = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    customer_van_fare = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    customer_material_charge = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    customer_tax_rate_percent = models.DecimalField(
        max_digits=6, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    customer_tax_amount = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    total_customer_charge = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    net_margin_or_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO
    )

    # Settlement & Accounting Ledger
    customer_payment_status = models.CharField(
        max_length=20,
        choices=ServicePaymentStatus.choices,
        default=ServicePaymentStatus.NOT_APPLICABLE,
        db_index=True,
    )
    customer_paid_amount = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    customer_payment_method = models.CharField(max_length=24, blank=True, default="")
    customer_finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_customer_collections",
    )
    vendor_payment_status = models.CharField(
        max_length=20,
        choices=LabourPayoutStatus.choices,
        default=LabourPayoutStatus.NOT_APPLICABLE,
        db_index=True,
    )
    vendor_paid_amount = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)]
    )
    cost_finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_cost_payouts",
    )

    ledger_posted = models.BooleanField(default=False, db_index=True)
    journal_entry = models.ForeignKey(
        "accounting.JournalEntry",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_orders",
    )
    settlement_journal_entry = models.ForeignKey(
        "accounting.JournalEntry",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_settlement_orders",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_maintenance_orders",
    )

    class Meta:
        db_table = "maintenance_orders"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["source_type", "status"]),
            models.Index(fields=["location_mode", "status"]),
            models.Index(fields=["vendor", "status"]),
            models.Index(fields=["maintenance_location", "status"]),
        ]

    def recalculate_financials(self, *, save: bool = True) -> None:
        mat_rows = list(self.material_lines.all())
        mat_cost_total = sum(
            (
                Decimal(str(m.total_cost or MONEY_ZERO))
                if getattr(m, "entry_kind", "ISSUE") != "RETURN"
                else -Decimal(str(m.total_cost or MONEY_ZERO))
                for m in mat_rows
            ),
            MONEY_ZERO,
        ).quantize(Decimal("0.01"))
        if mat_cost_total < MONEY_ZERO:
            mat_cost_total = MONEY_ZERO
        mat_bill_total = sum(
            (
                Decimal(str(m.customer_charge_amount or MONEY_ZERO))
                if getattr(m, "entry_kind", "ISSUE") != "RETURN"
                else -Decimal(str(m.customer_charge_amount or MONEY_ZERO))
                for m in mat_rows
                if m.is_billable_to_customer
            ),
            MONEY_ZERO,
        ).quantize(Decimal("0.01"))
        if mat_bill_total < MONEY_ZERO:
            mat_bill_total = MONEY_ZERO

        out_tr = Decimal(str(self.outbound_transport_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        ret_tr = Decimal(str(self.return_transport_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        self.total_transport_cost = (out_tr + ret_tr).quantize(Decimal("0.01"))

        if self.pk:
            labor_rows = list(self.labor_lines.all())
            if labor_rows:
                self.workshop_labour_cost = sum(
                    (Decimal(str(lr.wage_amount or MONEY_ZERO)) for lr in labor_rows),
                    MONEY_ZERO,
                ).quantize(Decimal("0.01"))

        w_lab = Decimal(str(self.workshop_labour_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        v_rep = Decimal(str(self.vendor_repair_charge or MONEY_ZERO)).quantize(Decimal("0.01"))
        oth = Decimal(str(self.other_expense_cost or MONEY_ZERO)).quantize(Decimal("0.01"))

        self.raw_material_cost = mat_cost_total
        self.total_maintenance_cost = (
            self.total_transport_cost + w_lab + v_rep + self.raw_material_cost + oth
        ).quantize(Decimal("0.01"))

        # Estimates & Variance
        est_rep = Decimal(str(self.estimated_repair_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        est_mat = Decimal(str(self.estimated_material_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        est_tr = Decimal(str(self.estimated_transport_cost or MONEY_ZERO)).quantize(Decimal("0.01"))
        self.estimated_total_cost = (est_rep + est_mat + est_tr).quantize(Decimal("0.01"))

        if (
            self.estimated_total_cost <= MONEY_ZERO
            and Decimal(str(self.estimated_customer_charge or MONEY_ZERO)) <= MONEY_ZERO
        ):
            self.estimate_variance_status = EstimateVarianceStatus.NOT_ESTIMATED
            self.estimate_variance_amount = MONEY_ZERO
        else:
            variance = (self.total_maintenance_cost - self.estimated_total_cost).quantize(Decimal("0.01"))
            self.estimate_variance_amount = variance
            if variance > MONEY_ZERO:
                self.estimate_variance_status = EstimateVarianceStatus.UNDER_ESTIMATED
            elif variance < MONEY_ZERO:
                self.estimate_variance_status = EstimateVarianceStatus.OVER_ESTIMATED
            else:
                self.estimate_variance_status = EstimateVarianceStatus.ON_ESTIMATE

        # Customer Billing & Van Fare
        if self.is_customer_billable:
            self.customer_material_charge = mat_bill_total
            c_rep = Decimal(str(self.customer_repair_charge or MONEY_ZERO)).quantize(Decimal("0.01"))
            c_van = Decimal(str(self.customer_van_fare or MONEY_ZERO)).quantize(Decimal("0.01"))
            taxable = (c_rep + c_van + self.customer_material_charge).quantize(Decimal("0.01"))
            t_rate = Decimal(str(self.customer_tax_rate_percent or MONEY_ZERO)).quantize(Decimal("0.01"))
            self.customer_tax_amount = ((taxable * t_rate) / Decimal("100.00")).quantize(Decimal("0.01"))
            self.total_customer_charge = (taxable + self.customer_tax_amount).quantize(Decimal("0.01"))
            if self.total_customer_charge <= MONEY_ZERO:
                self.customer_payment_status = ServicePaymentStatus.NOT_APPLICABLE
            elif self.customer_paid_amount >= self.total_customer_charge:
                self.customer_payment_status = ServicePaymentStatus.PAID
            elif self.customer_paid_amount > MONEY_ZERO:
                self.customer_payment_status = ServicePaymentStatus.PARTIAL
            else:
                self.customer_payment_status = ServicePaymentStatus.UNPAID
        else:
            self.customer_material_charge = MONEY_ZERO
            self.customer_tax_amount = MONEY_ZERO
            self.total_customer_charge = MONEY_ZERO
            self.customer_payment_status = ServicePaymentStatus.NOT_APPLICABLE

        if self.total_maintenance_cost <= MONEY_ZERO:
            self.vendor_payment_status = LabourPayoutStatus.NOT_APPLICABLE
        elif self.vendor_paid_amount >= self.total_maintenance_cost:
            self.vendor_payment_status = LabourPayoutStatus.PAID
        else:
            self.vendor_payment_status = LabourPayoutStatus.UNPAID

        self.net_margin_or_cost = (self.total_customer_charge - self.total_maintenance_cost).quantize(Decimal("0.01"))

        if save and self.pk:
            self.save(
                update_fields=[
                    "total_transport_cost",
                    "workshop_labour_cost",
                    "raw_material_cost",
                    "total_maintenance_cost",
                    "estimated_total_cost",
                    "estimate_variance_status",
                    "estimate_variance_amount",
                    "customer_material_charge",
                    "customer_tax_amount",
                    "total_customer_charge",
                    "customer_payment_status",
                    "vendor_payment_status",
                    "net_margin_or_cost",
                    "updated_at",
                ]
            )

    def save(self, *args, **kwargs):
        self.order_no = (self.order_no or generate_maintenance_order_no()).strip().upper()
        self.product_name_snapshot = (self.product_name_snapshot or "").strip()
        self.sku_snapshot = (self.sku_snapshot or "").strip()
        self.customer_name = (self.customer_name or "").strip()
        self.customer_phone = (self.customer_phone or "").strip()
        self.vendor_name = (self.vendor_name or "").strip()
        self.vendor_phone = (self.vendor_phone or "").strip()
        self.issue_title = (self.issue_title or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    @property
    def completion_days(self) -> int | None:
        """Number of calendar days taken from dispatch/creation to completion."""
        if not self.completed_at:
            return None
        start_dt = self.dispatched_at or self.created_at
        if not start_dt:
            return None
        return max(0, (self.completed_at.date() - start_dt.date()).days)

    @property
    def days_elapsed(self) -> int | None:
        """Calendar days elapsed while job is still open (or total completion days once closed)."""
        if self.completed_at:
            return self.completion_days
        start_dt = self.dispatched_at or self.created_at
        if not start_dt:
            return None
        return max(0, (timezone.localdate() - start_dt.date()).days)

    def __str__(self):
        return f"{self.order_no} ({self.get_source_type_display()} · {self.get_status_display()})"


class MaintenanceMaterialEntryKind(models.TextChoices):
    ISSUE = "ISSUE", "Issue (Used / Sent)"
    RETURN = "RETURN", "Return (Leftover to Stock)"


class MaintenanceWorkStage(models.TextChoices):
    FITTING_WOODWORK = "FITTING_WOODWORK", "Wood Mistri / Fitting"
    POLISH = "POLISH", "Polish / Finishing"
    UPHOLSTERY = "UPHOLSTERY", "Upholstery / Fabric"
    PACKING = "PACKING", "Packing"
    OTHER = "OTHER", "Other"


class MaintenanceWageType(models.TextChoices):
    PIECE_RATE = "PIECE_RATE", "Per Piece"
    HOURLY = "HOURLY", "Per Hour"
    FIXED = "FIXED", "Fixed Amount"


class MaintenanceOrderMaterial(ServiceDeskTimeStampedModel):
    """Raw materials or accessories issued/returned during a MaintenanceOrder."""

    maintenance_order = models.ForeignKey(
        MaintenanceOrder,
        on_delete=models.CASCADE,
        related_name="material_lines",
    )
    entry_kind = models.CharField(
        max_length=12,
        choices=MaintenanceMaterialEntryKind.choices,
        default=MaintenanceMaterialEntryKind.ISSUE,
        db_index=True,
    )
    stage = models.CharField(
        max_length=24,
        choices=MaintenanceWorkStage.choices,
        default=MaintenanceWorkStage.OTHER,
        db_index=True,
    )
    issued_to_employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_material_lines",
    )
    inventory_item = models.ForeignKey(
        "inventory.InventoryItem",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_material_lines",
    )
    material_name = models.CharField(max_length=200)
    unit_of_measure = models.CharField(max_length=30, default="PCS")
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    total_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_billable_to_customer = models.BooleanField(default=False)
    customer_charge_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    stock_location = models.ForeignKey(
        "inventory.StockLocation",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_material_lines",
    )
    stock_deducted = models.BooleanField(default=False)
    stock_ledger_id = models.PositiveBigIntegerField(null=True, blank=True)
    issued_at = models.DateTimeField(default=timezone.now, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "maintenance_order_materials"
        ordering = ["id"]

    def save(self, *args, **kwargs):
        self.material_name = (self.material_name or "").strip()
        self.unit_of_measure = (self.unit_of_measure or "PCS").strip()
        self.notes = (self.notes or "").strip()
        qty = Decimal(str(self.quantity or Decimal("1.000")))
        cost = Decimal(str(self.unit_cost or MONEY_ZERO))
        self.total_cost = (qty * cost).quantize(Decimal("0.01"))
        if not self.is_billable_to_customer:
            self.customer_charge_amount = MONEY_ZERO
        self.full_clean()
        super().save(*args, **kwargs)


class MaintenanceOrderLaborLine(ServiceDeskTimeStampedModel):
    """Per-piece / hourly / fixed worker labour line for fitting, polishing, and finishing."""

    maintenance_order = models.ForeignKey(
        MaintenanceOrder,
        on_delete=models.CASCADE,
        related_name="labor_lines",
    )
    stage = models.CharField(
        max_length=24,
        choices=MaintenanceWorkStage.choices,
        default=MaintenanceWorkStage.POLISH,
        db_index=True,
    )
    employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_labor_lines",
    )
    technician = models.ForeignKey(
        ServiceTechnician,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_labor_lines",
    )
    service = models.ForeignKey(
        "inventory.ServiceCatalogItem",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_labor_lines",
    )
    work_part = models.CharField(
        max_length=120,
        blank=True,
        default="",
        help_text="Optional part/scope e.g. Full Bed, Headboard, Side Patti, Dasa.",
    )
    activity_name = models.CharField(max_length=160)
    wage_type = models.CharField(
        max_length=16,
        choices=MaintenanceWageType.choices,
        default=MaintenanceWageType.PIECE_RATE,
        db_index=True,
    )
    piece_count = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        default=Decimal("1.00"),
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    rate_per_unit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
        help_text="Custom per-piece (or per-hour) rate set by owner for this bed/item.",
    )
    wage_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    work_started_date = models.DateField(null=True, blank=True)
    work_completed_date = models.DateField(null=True, blank=True)
    days_taken = models.PositiveSmallIntegerField(null=True, blank=True)
    is_paid = models.BooleanField(default=False, db_index=True)
    payment_date = models.DateField(null=True, blank=True, db_index=True)
    payment_mode = models.CharField(
        max_length=20,
        blank=True,
        default="",
        help_text="CASH, UPI, BANK, or SALARY_SHEET.",
    )
    finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_labor_payments",
    )
    reference_no = models.CharField(max_length=100, blank=True, default="")
    advance_adjusted_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    net_paid_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    salary_sheet = models.ForeignKey(
        "accounting.SalarySheet",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_labor_lines",
    )
    paid_at = models.DateTimeField(null=True, blank=True)
    paid_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="paid_maintenance_labor_lines",
    )
    posted_journal_entry = models.OneToOneField(
        "accounting.JournalEntry",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="maintenance_labor_payment",
    )
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "maintenance_order_labor_lines"
        ordering = ["id"]
        indexes = [
            models.Index(fields=["maintenance_order", "stage"]),
            models.Index(fields=["employee", "is_paid"]),
        ]

    def clean(self):
        errors = {}
        if not (self.activity_name or "").strip():
            errors["activity_name"] = "Work description is required."
        if (self.wage_amount or MONEY_ZERO) < MONEY_ZERO:
            errors["wage_amount"] = "Wage amount cannot be negative."
        if self.work_started_date and self.work_completed_date and self.work_completed_date < self.work_started_date:
            errors["work_completed_date"] = "Completion date cannot be earlier than start date."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.activity_name = (self.activity_name or "").strip()
        self.work_part = (self.work_part or "").strip()
        self.payment_mode = (self.payment_mode or "").strip().upper()
        self.reference_no = (self.reference_no or "").strip()
        self.notes = (self.notes or "").strip()
        pieces = Decimal(str(self.piece_count or Decimal("1.00")))
        rate = Decimal(str(self.rate_per_unit or MONEY_ZERO))
        if self.wage_type in {MaintenanceWageType.PIECE_RATE, MaintenanceWageType.HOURLY} and rate > MONEY_ZERO:
            self.wage_amount = (pieces * rate).quantize(Decimal("0.01"))
        else:
            self.wage_amount = Decimal(str(self.wage_amount or MONEY_ZERO)).quantize(Decimal("0.01"))
        if self.work_started_date and self.work_completed_date:
            self.days_taken = max(0, (self.work_completed_date - self.work_started_date).days)
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        who = self.employee.name if self.employee_id else (self.technician.name if self.technician_id else "Unassigned")
        return f"{self.maintenance_order.order_no} · {who} · {self.activity_name} (₹{self.wage_amount})"


class MaintenanceOrderEvent(models.Model):
    """Immutable audit log for MaintenanceOrder transitions, stock movements, and cost postings."""

    maintenance_order = models.ForeignKey(
        MaintenanceOrder,
        on_delete=models.CASCADE,
        related_name="events",
    )
    event_type = models.CharField(max_length=48, db_index=True)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="maintenance_order_events",
    )
    note = models.TextField(blank=True, default="")
    payload = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        db_table = "maintenance_order_events"
        ordering = ["created_at", "id"]
        indexes = [
            models.Index(fields=["maintenance_order", "created_at"]),
        ]

