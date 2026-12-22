from __future__ import annotations

from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q
from django.utils import timezone

from accounting.models import JournalEntry
from inventory.models import InventoryItem, InventoryItemType, StockLocation

MONEY_ZERO = Decimal("0.00")
QUANTITY_ZERO = Decimal("0.000")


def generate_bom_no() -> str:
    return f"BOM-{timezone.now().strftime('%Y%m%d%H%M%S%f')}"


def generate_production_job_no() -> str:
    return f"JOB-{timezone.now().strftime('%Y%m%d%H%M%S%f')}"


def _status_locked(previous_status: str | None, next_status: str | None, *, allowed: set[tuple[str, str]]) -> bool:
    if previous_status is None:
        return False
    if previous_status == next_status:
        return False
    return (previous_status, next_status) not in allowed


def _guard_final_status(instance, *, immutable_statuses: set[str], allowed: set[tuple[str, str]] | None = None):
    if not instance.pk:
        return
    existing = instance.__class__.objects.filter(pk=instance.pk).only("status").first()
    if existing is None or existing.status not in immutable_statuses:
        return
    if _status_locked(existing.status, getattr(instance, "status", None), allowed=allowed or set()):
        raise ValidationError({"status": f"{instance.__class__.__name__} is immutable once it reaches {existing.status}."})


def _guard_posted_line(instance, *, flag_field: str = "is_posted"):
    if not instance.pk:
        return
    existing = instance.__class__.objects.filter(pk=instance.pk).only(flag_field).first()
    if existing is None or not getattr(existing, flag_field, False):
        return
    raise ValidationError({flag_field: f"{instance.__class__.__name__} is immutable once posted."})


class ManufacturingTimeStampedModel(models.Model):
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class ManufacturingBomStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    ACTIVE = "ACTIVE", "Active"
    INACTIVE = "INACTIVE", "Inactive"


class ProductionJobStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    RELEASED = "RELEASED", "Released"
    IN_PROGRESS = "IN_PROGRESS", "In Progress"
    COMPLETED = "COMPLETED", "Completed"
    CANCELLED = "CANCELLED", "Cancelled"


class ManufacturingCostingStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    READY = "READY", "Ready"
    DEFERRED = "DEFERRED", "Deferred"


class ManufacturingAccountingStatus(models.TextChoices):
    NOT_REQUIRED = "NOT_REQUIRED", "Not Required"
    PENDING = "PENDING", "Pending"
    POSTED = "POSTED", "Posted"
    DEFERRED = "DEFERRED", "Deferred"


class ProductionJobType(models.TextChoices):
    MANUFACTURING = "MANUFACTURING", "Manufacturing"
    FINISHING = "FINISHING", "Finishing / Post-Production Work"


class FinishingCategory(models.TextChoices):
    POLISH = "POLISH", "Polish / Lacquer"
    INSTALLATION = "INSTALLATION", "Installation"
    WOODWORK = "WOODWORK", "Wood Work / Improvement"
    UPHOLSTERY = "UPHOLSTERY", "Upholstery / Fabric"
    PAINTING = "PAINTING", "Painting / Coating"
    OTHER = "OTHER", "Other Finishing"


class ProductionMaterialEntryKind(models.TextChoices):
    ISSUE = "ISSUE", "Issue"
    RETURN = "RETURN", "Return"


class ProductionExecutionMode(models.TextChoices):
    IN_HOUSE = "IN_HOUSE", "In-House Manufacturing"
    VENDOR_OUTSOURCE = "VENDOR_OUTSOURCE", "Vendor Outsource"


class ProductionWageType(models.TextChoices):
    PIECE_RATE = "PIECE_RATE", "Per Piece"
    HOURLY = "HOURLY", "Per Hour"
    FIXED = "FIXED", "Fixed Amount"


class ManufacturingBom(ManufacturingTimeStampedModel):
    bom_no = models.CharField(max_length=40, unique=True, default=generate_bom_no, db_index=True)
    finished_good_inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="manufacturing_boms",
    )
    revision_no = models.PositiveIntegerField(default=1)
    status = models.CharField(
        max_length=12,
        choices=ManufacturingBomStatus.choices,
        default=ManufacturingBomStatus.DRAFT,
        db_index=True,
    )
    is_default = models.BooleanField(default=False, db_index=True)
    effective_from = models.DateField(null=True, blank=True, db_index=True)
    effective_to = models.DateField(null=True, blank=True, db_index=True)
    notes = models.TextField(blank=True, default="")
    activated_at = models.DateTimeField(null=True, blank=True, db_index=True)
    activated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="activated_manufacturing_boms",
    )

    class Meta:
        db_table = "manufacturing_boms"
        ordering = ["finished_good_inventory_item__product__name", "-revision_no", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["finished_good_inventory_item", "revision_no"],
                name="manufacturing_bom_unique_revision_per_fg",
            ),
            models.UniqueConstraint(
                fields=["finished_good_inventory_item"],
                condition=Q(is_default=True, status=ManufacturingBomStatus.ACTIVE),
                name="manufacturing_bom_single_active_default_per_fg",
            ),
        ]
        indexes = [
            models.Index(fields=["finished_good_inventory_item", "status", "revision_no"]),
        ]

    def clean(self):
        errors = {}
        if self.finished_good_inventory_item_id:
            fg_item = self.finished_good_inventory_item
            if not fg_item.stock_tracking_enabled:
                errors["finished_good_inventory_item"] = "Finished good BOM items must be stock-tracked."
            if fg_item.stock_item_type == InventoryItemType.RAW_MATERIAL:
                errors["finished_good_inventory_item"] = "Finished good BOM items cannot be raw-material profiles."
        if self.effective_from and self.effective_to and self.effective_to < self.effective_from:
            errors["effective_to"] = "Effective-to date cannot be earlier than effective-from date."
        if self.pk and self.status == ManufacturingBomStatus.ACTIVE and not self.lines.exists():
            errors["status"] = "BOM must contain at least one line before activation."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _guard_final_status(
            self,
            immutable_statuses={ManufacturingBomStatus.ACTIVE},
            allowed={(ManufacturingBomStatus.ACTIVE, ManufacturingBomStatus.INACTIVE)},
        )
        self.bom_no = (self.bom_no or generate_bom_no()).strip().upper()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.bom_no


class ManufacturingBomLine(ManufacturingTimeStampedModel):
    bom = models.ForeignKey(
        ManufacturingBom,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="manufacturing_bom_lines",
    )
    quantity_per_unit = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    wastage_percent = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal("0.00"),
        validators=[MinValueValidator(Decimal("0.00")), MaxValueValidator(Decimal("100.00"))],
    )
    sort_order = models.PositiveSmallIntegerField(default=1)
    notes = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "manufacturing_bom_lines"
        ordering = ["sort_order", "id"]

    def clean(self):
        errors = {}
        if self.inventory_item_id:
            item = self.inventory_item
            if not item.stock_tracking_enabled:
                errors["inventory_item"] = "BOM lines require stock-tracked inventory items."
            if item.stock_item_type not in {InventoryItemType.RAW_MATERIAL, InventoryItemType.ACCESSORY}:
                errors["inventory_item"] = "BOM lines must use raw-material or accessory inventory profiles."
            if self.bom_id and self.bom.finished_good_inventory_item_id == self.inventory_item_id:
                errors["inventory_item"] = "BOM line item cannot match the finished-good inventory item."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ManufacturingBomServiceLine(ManufacturingTimeStampedModel):
    bom = models.ForeignKey(
        ManufacturingBom,
        on_delete=models.CASCADE,
        related_name="service_lines",
    )
    service = models.ForeignKey(
        "inventory.ServiceCatalogItem",
        on_delete=models.PROTECT,
        related_name="manufacturing_bom_service_lines",
    )
    default_employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="default_bom_service_lines",
        help_text="Optional default staff member for this service.",
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
        help_text="Standard hours or units for this service."
    )
    sort_order = models.PositiveSmallIntegerField(default=1)
    notes = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "manufacturing_bom_service_lines"
        ordering = ["sort_order", "id"]

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

class ProductionJob(ManufacturingTimeStampedModel):
    job_no = models.CharField(max_length=40, unique=True, default=generate_production_job_no, db_index=True)
    job_date = models.DateField(default=timezone.localdate, db_index=True)
    status = models.CharField(
        max_length=16,
        choices=ProductionJobStatus.choices,
        default=ProductionJobStatus.DRAFT,
        db_index=True,
    )
    bom = models.ForeignKey(
        ManufacturingBom,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_jobs",
    )
    finished_good_inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="production_jobs",
    )
    stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_jobs",
    )
    planned_output_qty = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    completed_output_qty = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    total_issued_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    total_received_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    total_scrap_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    wip_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    # Phase 2: additional cost components for full production cost tracking
    labor_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
        help_text="Direct labor cost for this production job.",
    )
    overhead_cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
        help_text="Overhead (factory/admin) cost allocated to this job.",
    )
    job_type = models.CharField(
        max_length=16,
        choices=ProductionJobType.choices,
        default=ProductionJobType.MANUFACTURING,
        db_index=True,
        help_text="MANUFACTURING = normal production; FINISHING = post-production finishing work (polish, install, woodwork, etc.)",
    )
    execution_mode = models.CharField(
        max_length=24,
        choices=ProductionExecutionMode.choices,
        default=ProductionExecutionMode.IN_HOUSE,
        db_index=True,
        help_text="IN_HOUSE = own workshop/staff; VENDOR_OUTSOURCE = outsourced to external vendor.",
    )
    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="outsourced_production_jobs",
    )
    vendor_challan_no = models.CharField(max_length=80, blank=True, default="")
    vendor_bill_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
        help_text="Direct outsource manufacturing charge billed by vendor.",
    )
    vendor_transport_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
        help_text="Transport cost for sending/receiving outsourced finished goods.",
    )
    vendor_purchase_bill = models.ForeignKey(
        "inventory.PurchaseBill",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="outsourced_production_jobs",
        help_text="Optional linked Purchase Bill in Vendor Ledger (hybrid outsource costing).",
    )
    finishing_category = models.CharField(
        max_length=16,
        choices=FinishingCategory.choices,
        null=True,
        blank=True,
        db_index=True,
        help_text="Only used when job_type=FINISHING.",
    )
    costing_status = models.CharField(
        max_length=12,
        choices=ManufacturingCostingStatus.choices,
        default=ManufacturingCostingStatus.PENDING,
        db_index=True,
    )
    accounting_status = models.CharField(
        max_length=16,
        choices=ManufacturingAccountingStatus.choices,
        default=ManufacturingAccountingStatus.NOT_REQUIRED,
        db_index=True,
    )
    notes = models.TextField(blank=True, default="")
    posting_notes = models.TextField(blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_production_jobs",
    )
    released_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="released_production_jobs",
    )
    released_at = models.DateTimeField(null=True, blank=True, db_index=True)
    started_at = models.DateTimeField(null=True, blank=True, db_index=True)
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="completed_production_jobs",
    )
    completed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cancelled_production_jobs",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    cancel_reason = models.TextField(blank=True, default="")

    @property
    def raw_material_cost_total(self) -> Decimal:
        """Total material cost from issued materials (Phase 2 alias for total_issued_cost)."""
        return self.total_issued_cost or MONEY_ZERO

    @property
    def total_production_cost(self) -> Decimal:
        """Sum of material, labor, overhead, and optional vendor outsource costs for this job."""
        return (
            (self.total_issued_cost or MONEY_ZERO)
            + (self.labor_cost or MONEY_ZERO)
            + (self.overhead_cost or MONEY_ZERO)
            + (self.vendor_bill_amount or MONEY_ZERO)
            + (self.vendor_transport_cost or MONEY_ZERO)
        )

    @property
    def completion_days(self) -> int | None:
        if not self.completed_at:
            return None
        start_dt = self.started_at or self.released_at or self.created_at
        if not start_dt:
            return None
        return max(0, (self.completed_at.date() - start_dt.date()).days)

    @property
    def finished_goods_unit_cost(self) -> Decimal:
        """Per-unit cost for completed output. Returns zero if no output recorded."""
        output_qty = self.completed_output_qty or QUANTITY_ZERO
        if output_qty <= QUANTITY_ZERO:
            return MONEY_ZERO
        return (self.total_production_cost / Decimal(str(output_qty))).quantize(Decimal("0.01"))

    class Meta:
        db_table = "manufacturing_production_jobs"
        ordering = ["-job_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "job_date"]),
            models.Index(fields=["finished_good_inventory_item", "status"]),
            models.Index(fields=["bom", "job_date"]),
        ]

    def clean(self):
        errors = {}
        if self.finished_good_inventory_item_id:
            fg_item = self.finished_good_inventory_item
            if not fg_item.stock_tracking_enabled:
                errors["finished_good_inventory_item"] = "Production jobs require stock-tracked finished goods."
            if fg_item.stock_item_type == InventoryItemType.RAW_MATERIAL:
                errors["finished_good_inventory_item"] = "Production jobs cannot target raw-material inventory profiles."
        if self.bom_id and self.bom.finished_good_inventory_item_id != self.finished_good_inventory_item_id:
            errors["bom"] = "Selected BOM must belong to the same finished-good inventory item."
        if self.job_type == ProductionJobType.FINISHING and not self.finishing_category:
            errors["finishing_category"] = "Finishing category is required for finishing work jobs."
        if self.job_type == ProductionJobType.MANUFACTURING and self.finishing_category:
            self.finishing_category = None
        if self.completed_output_qty > self.planned_output_qty:
            errors["completed_output_qty"] = "Completed output cannot exceed planned output quantity."
        if self.status == ProductionJobStatus.COMPLETED:
            if self.completed_output_qty <= QUANTITY_ZERO:
                errors["completed_output_qty"] = "Completed jobs must have finished-goods output."
            if self.wip_cost != MONEY_ZERO:
                errors["wip_cost"] = "Completed jobs must not leave residual WIP cost."
        if self.status == ProductionJobStatus.CANCELLED and not (self.cancel_reason or "").strip():
            errors["cancel_reason"] = "Cancelled jobs must store a cancellation reason."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _guard_final_status(
            self,
            immutable_statuses={ProductionJobStatus.COMPLETED, ProductionJobStatus.CANCELLED},
        )
        self.job_no = (self.job_no or generate_production_job_no()).strip().upper()
        self.notes = (self.notes or "").strip()
        self.posting_notes = (self.posting_notes or "").strip()
        self.cancel_reason = (self.cancel_reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def update_labor_cost(self):
        from django.db.models import Sum
        total_labor = self.labor_lines.aggregate(total=Sum("wage_amount"))["total"] or MONEY_ZERO
        if self.labor_cost != total_labor:
            self.labor_cost = total_labor
            self.save(update_fields=["labor_cost"])

    def __str__(self):
        return self.job_no


class ProductionMaterialIssueLine(ManufacturingTimeStampedModel):
    production_job = models.ForeignKey(
        ProductionJob,
        on_delete=models.CASCADE,
        related_name="material_issue_lines",
    )
    bom_line = models.ForeignKey(
        ManufacturingBomLine,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_issue_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="production_material_issue_lines",
    )
    issued_to_employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="production_material_lines",
    )
    unit_of_measure = models.CharField(max_length=30, blank=True, default="")
    work_part = models.CharField(
        max_length=120,
        blank=True,
        default="",
        help_text="Optional part/scope e.g. Headboard, Footboard, Side Patti, Dasa, Lakri, Polish.",
    )
    entry_kind = models.CharField(
        max_length=10,
        choices=ProductionMaterialEntryKind.choices,
        default=ProductionMaterialEntryKind.ISSUE,
        db_index=True,
    )
    description = models.CharField(max_length=255)
    planned_quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_cost_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=4,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    line_total_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    notes = models.TextField(blank=True, default="")
    is_posted = models.BooleanField(default=False, db_index=True)
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_production_material_issue_lines",
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_material_issue_line",
    )

    class Meta:
        db_table = "manufacturing_production_material_issue_lines"
        ordering = ["id"]
        indexes = [
            models.Index(fields=["production_job", "is_posted", "entry_kind"]),
        ]

    def clean(self):
        errors = {}
        if self.inventory_item_id:
            item = self.inventory_item
            if not item.stock_tracking_enabled:
                errors["inventory_item"] = "Material issue lines require stock-tracked inventory items."
            if item.stock_item_type not in {InventoryItemType.RAW_MATERIAL, InventoryItemType.ACCESSORY}:
                errors["inventory_item"] = "Material issue lines must use raw-material or accessory items."
            if self.production_job_id and self.production_job.finished_good_inventory_item_id == self.inventory_item_id:
                errors["inventory_item"] = "Material issue lines cannot target the finished-good inventory item."
        if self.bom_line_id and self.production_job_id and self.production_job.bom_id:
            if self.bom_line.bom_id != self.production_job.bom_id:
                errors["bom_line"] = "BOM line must belong to the production job BOM."
        if self.unit_cost_snapshot is not None:
            expected_total = (Decimal(str(self.quantity or QUANTITY_ZERO)) * Decimal(str(self.unit_cost_snapshot))).quantize(Decimal("0.01"))
            if abs(Decimal(str(self.line_total_cost or MONEY_ZERO)) - expected_total) > Decimal("0.01"):
                errors["line_total_cost"] = "Line total cost must equal quantity multiplied by unit cost snapshot."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _guard_posted_line(self)
        self.description = (self.description or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ProductionReceiptLine(ManufacturingTimeStampedModel):
    production_job = models.ForeignKey(
        ProductionJob,
        on_delete=models.CASCADE,
        related_name="receipt_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="production_receipt_lines",
    )
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_cost_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=4,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    line_total_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    notes = models.TextField(blank=True, default="")
    is_posted = models.BooleanField(default=False, db_index=True)
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_production_receipt_lines",
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_receipt_line",
    )

    class Meta:
        db_table = "manufacturing_production_receipt_lines"
        ordering = ["id"]
        indexes = [
            models.Index(fields=["production_job", "is_posted"]),
        ]

    def clean(self):
        errors = {}
        if self.production_job_id and self.inventory_item_id:
            if self.production_job.finished_good_inventory_item_id != self.inventory_item_id:
                errors["inventory_item"] = "Receipt lines must target the production job finished-good inventory item."
        if self.unit_cost_snapshot is not None:
            expected_total = (Decimal(str(self.quantity or QUANTITY_ZERO)) * Decimal(str(self.unit_cost_snapshot))).quantize(Decimal("0.01"))
            if abs(Decimal(str(self.line_total_cost or MONEY_ZERO)) - expected_total) > Decimal("0.01"):
                errors["line_total_cost"] = "Line total cost must equal quantity multiplied by unit cost snapshot."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _guard_posted_line(self)
        self.description = (self.description or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ProductionScrapLine(ManufacturingTimeStampedModel):
    production_job = models.ForeignKey(
        ProductionJob,
        on_delete=models.CASCADE,
        related_name="scrap_lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_scrap_lines",
    )
    description = models.CharField(max_length=255)
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_cost_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=4,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    line_total_cost = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    reason = models.CharField(max_length=120)
    notes = models.TextField(blank=True, default="")
    is_posted = models.BooleanField(default=False, db_index=True)
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_production_scrap_lines",
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_scrap_line",
    )

    class Meta:
        db_table = "manufacturing_production_scrap_lines"
        ordering = ["id"]
        indexes = [
            models.Index(fields=["production_job", "is_posted"]),
        ]

    def clean(self):
        errors = {}
        if self.unit_cost_snapshot is not None:
            expected_total = (Decimal(str(self.quantity or QUANTITY_ZERO)) * Decimal(str(self.unit_cost_snapshot))).quantize(Decimal("0.01"))
            if abs(Decimal(str(self.line_total_cost or MONEY_ZERO)) - expected_total) > Decimal("0.01"):
                errors["line_total_cost"] = "Line total cost must equal quantity multiplied by unit cost snapshot."
        if not (self.reason or "").strip():
            errors["reason"] = "Scrap reason is required."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _guard_posted_line(self)
        self.description = (self.description or "").strip()
        self.reason = (self.reason or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ProductionLaborLine(ManufacturingTimeStampedModel):
    production_job = models.ForeignKey(
        ProductionJob,
        on_delete=models.CASCADE,
        related_name="labor_lines",
    )
    employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_labor_lines",
    )
    service = models.ForeignKey(
        "inventory.ServiceCatalogItem",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="production_labor_lines",
        help_text="Optional link to the service catalog item.",
    )
    activity_name = models.CharField(max_length=120)
    work_part = models.CharField(
        max_length=120,
        blank=True,
        default="",
        help_text="Optional part/scope e.g. Headboard, Footboard, Side Patti, Full Bed, Lakri Cutting.",
    )
    wage_type = models.CharField(
        max_length=16,
        choices=ProductionWageType.choices,
        default=ProductionWageType.PIECE_RATE,
        db_index=True,
    )
    rate_per_unit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    hours_worked = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(Decimal("0.00"))],
    )
    piece_count = models.PositiveIntegerField(null=True, blank=True)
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
    payment_mode = models.CharField(max_length=20, blank=True, default="")
    finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_labor_payments",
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
        related_name="production_labor_lines",
    )
    paid_at = models.DateTimeField(null=True, blank=True)
    paid_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="paid_production_labor_lines",
    )
    is_posted = models.BooleanField(default=False, db_index=True)
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_production_labor_lines",
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="production_labor_line",
    )

    class Meta:
        db_table = "manufacturing_production_labor_lines"
        ordering = ["id"]
        indexes = [
            models.Index(fields=["production_job", "is_posted"]),
        ]

    def clean(self):
        errors = {}
        if (self.wage_amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["wage_amount"] = "Wage amount must be greater than zero."
        if not (self.activity_name or "").strip():
            errors["activity_name"] = "Activity name is required."
        if errors:
            raise ValidationError(errors)

    PAYOUT_TRACKING_FIELDS = frozenset(
        {
            "is_paid",
            "payment_date",
            "payment_mode",
            "finance_account",
            "reference_no",
            "advance_adjusted_amount",
            "net_paid_amount",
            "salary_sheet",
            "paid_at",
            "paid_by",
            "work_started_date",
            "work_completed_date",
            "days_taken",
            "updated_at",
        }
    )

    def save(self, *args, **kwargs):
        update_fields = kwargs.get("update_fields")
        is_payout_update = bool(update_fields) and set(update_fields) <= self.PAYOUT_TRACKING_FIELDS
        if not is_payout_update:
            _guard_posted_line(self)
        self.activity_name = (self.activity_name or "").strip()
        self.work_part = (self.work_part or "").strip()
        self.payment_mode = (self.payment_mode or "").strip().upper()
        self.reference_no = (self.reference_no or "").strip()
        if not is_payout_update:
            rate = Decimal(str(self.rate_per_unit or MONEY_ZERO))
            if self.wage_type == ProductionWageType.PIECE_RATE and rate > MONEY_ZERO and self.piece_count:
                self.wage_amount = (Decimal(str(self.piece_count)) * rate).quantize(Decimal("0.01"))
            elif self.wage_type == ProductionWageType.HOURLY and rate > MONEY_ZERO and self.hours_worked:
                self.wage_amount = (Decimal(str(self.hours_worked)) * rate).quantize(Decimal("0.01"))
        if self.work_started_date and self.work_completed_date:
            self.days_taken = max(0, (self.work_completed_date - self.work_started_date).days)
        self.full_clean()
        super().save(*args, **kwargs)
        if not is_payout_update and getattr(self.production_job, "update_labor_cost", None):
            self.production_job.update_labor_cost()


