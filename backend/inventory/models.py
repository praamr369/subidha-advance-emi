from __future__ import annotations

import secrets
from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q, Sum
from django.utils import timezone

from accounting.models import FinanceAccount, JournalEntry, Vendor
from products_core.models import Product

MONEY_ZERO = Decimal("0.00")
QUANTITY_ZERO = Decimal("0.000")


def _generate_inventory_reference(prefix: str) -> str:
    return f"{prefix}-{timezone.now().strftime('%Y%m%d')}-{secrets.token_hex(4).upper()}"


def _default_branch():
    try:
        from branch_control.services.branch_service import default_branch_for_model

        return default_branch_for_model()
    except Exception:
        return None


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


class InventoryTimeStampedModel(models.Model):
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class InventoryValuationMethod(models.TextChoices):
    FIFO = "FIFO", "FIFO"
    AVG = "AVG", "Average"


class InventoryItemType(models.TextChoices):
    FINISHED_GOOD = "FINISHED_GOOD", "Finished Good"
    ACCESSORY = "ACCESSORY", "Accessory"
    RAW_MATERIAL = "RAW_MATERIAL", "Raw Material"


class StockLocationType(models.TextChoices):
    STORE = "STORE", "Store"
    WAREHOUSE = "WAREHOUSE", "Warehouse"
    SHOWROOM = "SHOWROOM", "Showroom"
    QUARANTINE = "QUARANTINE", "Quarantine"
    TRANSIT = "TRANSIT", "Transit"
    WORKSHOP_MAINTENANCE = "WORKSHOP_MAINTENANCE", "Own Maintenance Warehouse / Workshop"
    VENDOR_WAREHOUSE = "VENDOR_WAREHOUSE", "Vendor Maintenance Warehouse"


class StockMovementType(models.TextChoices):
    OPENING_BALANCE_IN = "OPENING_BALANCE_IN", "Opening Balance In"
    PURCHASE_IN = "PURCHASE_IN", "Purchase In"
    # Phase 2 alias kept for API compatibility: PURCHASE_RECEIVE → PURCHASE_IN
    PURCHASE_RECEIVE = "PURCHASE_RECEIVE", "Purchase Receive"
    SALE_OUT = "SALE_OUT", "Sale Out"
    EMI_DELIVERY_OUT = "EMI_DELIVERY_OUT", "EMI Delivery Out"
    # Phase 2 alias: DELIVERY_OUT → EMI_DELIVERY_OUT (physical stock reduction)
    DELIVERY_OUT = "DELIVERY_OUT", "Delivery Out"
    EMI_RETURN_IN = "EMI_RETURN_IN", "EMI Return In"
    # RENT / LEASE handover and return. These are NOT sales: the goods stay the
    # company's asset while they are out on hire, and physically come back at
    # end of term to be re-hired. Keeping them distinct from EMI_DELIVERY_OUT is
    # what lets the accounting bridge reclassify (Inventory -> Rental Asset In
    # Service) instead of expensing them as COGS.
    RENT_HANDOVER_OUT = "RENT_HANDOVER_OUT", "Rent Handover Out"
    RENT_RETURN_IN = "RENT_RETURN_IN", "Rent Return In"
    LEASE_HANDOVER_OUT = "LEASE_HANDOVER_OUT", "Lease Handover Out"
    LEASE_RETURN_IN = "LEASE_RETURN_IN", "Lease Return In"
    # Phase 2: CUSTOMER_RETURN → maps to customer-returned stock
    CUSTOMER_RETURN = "CUSTOMER_RETURN", "Customer Return"
    SALE_RETURN_IN = "SALE_RETURN_IN", "Sale Return In"
    PRODUCTION_ISSUE_OUT = "PRODUCTION_ISSUE_OUT", "Production Issue Out"
    # Phase 2 alias: PRODUCTION_CONSUME → PRODUCTION_ISSUE_OUT
    PRODUCTION_CONSUME = "PRODUCTION_CONSUME", "Production Consume"
    PRODUCTION_RETURN_IN = "PRODUCTION_RETURN_IN", "Production Return In"
    PRODUCTION_RECEIPT_IN = "PRODUCTION_RECEIPT_IN", "Production Receipt In"
    # Phase 2 alias: PRODUCTION_OUTPUT → PRODUCTION_RECEIPT_IN
    PRODUCTION_OUTPUT = "PRODUCTION_OUTPUT", "Production Output"
    PURCHASE_RETURN_OUT = "PURCHASE_RETURN_OUT", "Purchase Return Out"
    # Phase 2 alias: VENDOR_RETURN → PURCHASE_RETURN_OUT
    VENDOR_RETURN = "VENDOR_RETURN", "Vendor Return"
    ADJUSTMENT_IN = "ADJUSTMENT_IN", "Adjustment In"
    ADJUSTMENT_OUT = "ADJUSTMENT_OUT", "Adjustment Out"
    # Phase 2 alias: STOCK_ADJUSTMENT covers both in/out
    STOCK_ADJUSTMENT = "STOCK_ADJUSTMENT", "Stock Adjustment"
    TRANSFER_IN = "TRANSFER_IN", "Transfer In"
    TRANSFER_OUT = "TRANSFER_OUT", "Transfer Out"
    # Phase 2: soft-hold / release for committed orders (does not reduce physical stock)
    SALE_RESERVE = "SALE_RESERVE", "Sale Reserve (Soft Hold)"
    SALE_RELEASE = "SALE_RELEASE", "Sale Release (Reservation Released)"
    # Phase 2: damage, quality, maintenance holds
    DAMAGE = "DAMAGE", "Damage Write-off"
    MAINTENANCE_HOLD = "MAINTENANCE_HOLD", "Maintenance Hold"
    MAINTENANCE_RELEASE = "MAINTENANCE_RELEASE", "Maintenance Release"
    QUALITY_HOLD = "QUALITY_HOLD", "Quality Hold"
    QUALITY_RELEASE = "QUALITY_RELEASE", "Quality Release"


# Plan-aware delivery/return movement types. Advance EMI transfers ownership on
# completion, so its stock-out is a sale-like outflow; RENT and LEASE hand the
# asset out on hire and expect it back. Every consumer that used to hardcode
# EMI_DELIVERY_OUT / EMI_RETURN_IN should resolve through these maps instead.
HANDOVER_OUT_MOVEMENT_TYPE_BY_PLAN: dict[str, str] = {
    "EMI": StockMovementType.EMI_DELIVERY_OUT,
    "RENT": StockMovementType.RENT_HANDOVER_OUT,
    "LEASE": StockMovementType.LEASE_HANDOVER_OUT,
}
RETURN_IN_MOVEMENT_TYPE_BY_PLAN: dict[str, str] = {
    "EMI": StockMovementType.EMI_RETURN_IN,
    "RENT": StockMovementType.RENT_RETURN_IN,
    "LEASE": StockMovementType.LEASE_RETURN_IN,
}

# Rent/lease movements: physical stock moves, but no revenue/COGS event occurs.
RENT_LEASE_HANDOVER_OUT_TYPES: frozenset[str] = frozenset([
    StockMovementType.RENT_HANDOVER_OUT,
    StockMovementType.LEASE_HANDOVER_OUT,
])
RENT_LEASE_RETURN_IN_TYPES: frozenset[str] = frozenset([
    StockMovementType.RENT_RETURN_IN,
    StockMovementType.LEASE_RETURN_IN,
])

# Every movement type that takes stock out of the building for a customer.
ALL_HANDOVER_OUT_TYPES: frozenset[str] = frozenset(
    [StockMovementType.EMI_DELIVERY_OUT, StockMovementType.DELIVERY_OUT]
) | RENT_LEASE_HANDOVER_OUT_TYPES

# Movement types that are soft holds / releases and do NOT affect physical stock.
# Used by StockMovementService and current_stock_quantity() to exclude reservation
# entries from physical-stock calculations.
SOFT_HOLD_MOVEMENT_TYPES: frozenset[str] = frozenset([
    StockMovementType.SALE_RESERVE,
    StockMovementType.SALE_RELEASE,
    StockMovementType.MAINTENANCE_HOLD,
    StockMovementType.MAINTENANCE_RELEASE,
    StockMovementType.QUALITY_HOLD,
    StockMovementType.QUALITY_RELEASE,
])


class StockAdjustmentStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class PurchaseBillStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class PurchaseBillLineType(models.TextChoices):
    GOODS = "GOODS", "Goods / Inventory"
    SERVICE = "SERVICE", "Service / Van Fare"


class FreeItemStatus(models.TextChoices):
    NONE = "NONE", "No Free Item"
    COMPLETE = "COMPLETE", "Received Complete"
    SHORT_PENDING = "SHORT_PENDING", "Short - Vendor Follow-up Pending"
    CLAIM_SETTLED = "CLAIM_SETTLED", "Settled / Received Later"


class PurchaseTaxMode(models.TextChoices):
    GST = "GST", "GST"
    NON_GST = "NON_GST", "Non-GST"


class StockLocation(InventoryTimeStampedModel):
    code = models.CharField(max_length=30, unique=True, db_index=True)
    name = models.CharField(max_length=120, unique=True)
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="stock_locations",
    )
    location_type = models.CharField(
        max_length=32,
        choices=StockLocationType.choices,
        default=StockLocationType.STORE,
        db_index=True,
    )
    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="stock_locations",
        help_text="Linked vendor when this location tracks stock/assets held at a vendor warehouse.",
    )
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")
    address = models.TextField(blank=True, default="", help_text="Physical address for delivery dispatch and warehouse navigation")
    phone = models.CharField(max_length=20, blank=True, default="", help_text="Contact phone number for location staff")
    is_default_receiving_location = models.BooleanField(default=False, help_text="Default receiving dock for supplier deliveries to this branch")

    class Meta:
        db_table = "inventory_stock_locations"
        ordering = ["name", "id"]
        indexes = [
            models.Index(fields=["is_active", "location_type"]),
            models.Index(fields=["branch", "is_active"]),
        ]

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} - {self.name}"


class InventoryItem(InventoryTimeStampedModel):
    class StockTrackingStatus(models.TextChoices):
        NOT_PREPARED = "NOT_PREPARED", "Not Prepared"
        PREPARED_NO_STOCK = "PREPARED_NO_STOCK", "Prepared (No Stock)"
        STOCK_ACTIVE = "STOCK_ACTIVE", "Stock Active"
        INACTIVE = "INACTIVE", "Inactive"
        ARCHIVED = "ARCHIVED", "Archived"

    product = models.OneToOneField(
        Product,
        on_delete=models.PROTECT,
        related_name="inventory_profile",
    )
    inventory_code = models.CharField(max_length=40, unique=True, null=True, blank=True, db_index=True)
    sku = models.CharField(max_length=60, unique=True, null=True, blank=True, db_index=True)
    unit_of_measure = models.CharField(max_length=30, default="PCS")
    default_stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="inventory_items",
        null=True,
        blank=True,
    )
    stock_tracking_enabled = models.BooleanField(default=True, db_index=True)
    stock_item_type = models.CharField(
        max_length=20,
        choices=InventoryItemType.choices,
        default=InventoryItemType.FINISHED_GOOD,
        db_index=True,
    )
    delivery_stock_bridge_enabled = models.BooleanField(default=True, db_index=True)
    opening_stock_qty = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    reorder_level_qty = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    preferred_stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="preferred_inventory_items",
        null=True,
        blank=True,
    )
    stock_tracking_status = models.CharField(
        max_length=24,
        choices=StockTrackingStatus.choices,
        default=StockTrackingStatus.PREPARED_NO_STOCK,
        db_index=True,
    )
    valuation_method = models.CharField(
        max_length=10,
        choices=InventoryValuationMethod.choices,
        default=InventoryValuationMethod.AVG,
        db_index=True,
    )
    costing_method = models.CharField(max_length=20, blank=True, default="")
    standard_unit_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    purchase_unit_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    barcode = models.CharField(max_length=80, unique=True, null=True, blank=True, db_index=True)
    qr_code = models.CharField(max_length=120, unique=True, null=True, blank=True, db_index=True)
    lot_tracking_enabled = models.BooleanField(default=False, db_index=True)
    expiry_tracking_enabled = models.BooleanField(default=False, db_index=True)
    manufacturing_cost_enabled = models.BooleanField(default=False, db_index=True)
    manufacturing_raw_material_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    manufacturing_labour_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    manufacturing_overhead_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    manufacturing_finished_goods_output_qty = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    is_active = models.BooleanField(default=True, db_index=True)
    # Accessory variant grouping — items in the same group are variants of each other
    # (e.g. "Side Rail" group: Teak 6ft, Sal 5ft, Teak 4ft …)
    variant_group = models.ForeignKey(
        "AccessoryVariantGroup",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="variants",
    )
    variant_label = models.CharField(
        max_length=120,
        blank=True,
        default="",
        help_text="Human label for this variant within its group, e.g. 'Teak 6ft'.",
    )

    class Meta:
        db_table = "inventory_items"
        ordering = ["product__name", "id"]
        indexes = [
            models.Index(fields=["stock_tracking_enabled", "is_active"]),
        ]

    def save(self, *args, **kwargs):
        product_sku = ((getattr(self.product, "sku", None) or "")).strip().upper() or None
        product_uom = ((getattr(self.product, "unit_of_measure", None) or "PCS")).strip().upper()
        self.inventory_code = ((self.inventory_code or "").strip().upper()) or None
        self.sku = ((self.sku or product_sku or "").strip().upper()) or None
        self.unit_of_measure = (self.unit_of_measure or product_uom or "PCS").strip().upper()
        self.costing_method = (self.costing_method or "").strip().upper()
        self.barcode = ((self.barcode or "").strip().upper()) or None
        self.qr_code = ((self.qr_code or "").strip()) or None
        self.full_clean()
        super().save(*args, **kwargs)

        product_updates: list[str] = []
        if self.sku and getattr(self.product, "sku", None) != self.sku:
            self.product.sku = self.sku
            product_updates.append("sku")
        if getattr(self.product, "unit_of_measure", None) != self.unit_of_measure:
            self.product.unit_of_measure = self.unit_of_measure
            product_updates.append("unit_of_measure")
        if product_updates:
            Product.objects.filter(pk=self.product_id).update(
                **{field: getattr(self.product, field) for field in product_updates}
            )

    def current_stock_quantity(self) -> Decimal:
        """Physical stock: excludes soft-hold (reservation) entries."""
        cached = getattr(self, "_physical_stock_cache", None)
        if cached is not None:
            return cached
        aggregate = self.stock_ledger.exclude(
            movement_type__in=list(SOFT_HOLD_MOVEMENT_TYPES)
        ).aggregate(
            total_in=Sum("quantity_in"),
            total_out=Sum("quantity_out"),
        )
        total_in = Decimal(str(aggregate["total_in"] or QUANTITY_ZERO))
        total_out = Decimal(str(aggregate["total_out"] or QUANTITY_ZERO))
        return total_in - total_out + Decimal(str(self.opening_stock_qty or QUANTITY_ZERO))

    @classmethod
    def live_stock_tracking_status(cls, stored_status: str, physical_qty) -> str:
        """Stock-derived status. Manual lifecycle states (inactive/archived/not
        prepared) win; only the PREPARED_NO_STOCK <-> STOCK_ACTIVE pair follows
        the physical balance."""
        stock_states = (cls.StockTrackingStatus.PREPARED_NO_STOCK, cls.StockTrackingStatus.STOCK_ACTIVE)
        if stored_status not in stock_states:
            return stored_status
        if Decimal(str(physical_qty or QUANTITY_ZERO)) > QUANTITY_ZERO:
            return cls.StockTrackingStatus.STOCK_ACTIVE
        return cls.StockTrackingStatus.PREPARED_NO_STOCK

    @classmethod
    def sync_stock_tracking_status(cls, item_id) -> None:
        """Re-derive the stored status from the ledger so filters and KPI counts
        that read the column stay in step with actual stock."""
        item = cls.objects.filter(pk=item_id).first()
        if item is None:
            return
        next_status = cls.live_stock_tracking_status(item.stock_tracking_status, item.current_stock_quantity())
        if next_status != item.stock_tracking_status:
            cls.objects.filter(pk=item_id).update(stock_tracking_status=next_status)

    def reserved_qty(self) -> Decimal:
        """
        Quantity currently soft-reserved via SALE_RESERVE minus SALE_RELEASE.
        This represents committed stock not yet physically consumed.
        """
        cached = getattr(self, "_reserved_stock_cache", None)
        if cached is not None:
            return cached
        aggregate = self.stock_ledger.filter(
            movement_type__in=[
                StockMovementType.SALE_RESERVE,
                StockMovementType.SALE_RELEASE,
            ]
        ).aggregate(
            reserved_in=Sum("quantity_in"),
            reserved_out=Sum("quantity_out"),
        )
        reserved_in = Decimal(str(aggregate["reserved_in"] or QUANTITY_ZERO))
        reserved_out = Decimal(str(aggregate["reserved_out"] or QUANTITY_ZERO))
        # SALE_RESERVE uses quantity_in; SALE_RELEASE uses quantity_out
        return max(QUANTITY_ZERO, reserved_in - reserved_out)

    def available_qty(self) -> Decimal:
        """
        Available-to-promise: physical stock minus soft reservations.
        This is the actionable quantity for new commitments.
        """
        return max(QUANTITY_ZERO, self.current_stock_quantity() - self.reserved_qty())

    def available_to_commit_qty(self) -> Decimal:
        """Operational alias used by ERP/workspace summaries (same as available_qty)."""
        return self.available_qty()

    @property
    def low_stock_threshold(self) -> Decimal:
        """Alias for reorder_level_qty — used in Phase 2 purchase suggestion logic."""
        return self.reorder_level_qty

    def __str__(self):
        return self.sku or self.product.product_code


class InventoryLotSourceType(models.TextChoices):
    VENDOR_PURCHASE = "VENDOR_PURCHASE", "Vendor Purchase"
    OUTSOURCED = "OUTSOURCED", "Outsourced"
    MANUFACTURED = "MANUFACTURED", "In-House Manufactured"
    OPENING_STOCK = "OPENING_STOCK", "Opening Stock"
    ADJUSTMENT = "ADJUSTMENT", "Stock Adjustment"
    OTHER = "OTHER", "Other"


class InventoryLotStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    QUARANTINED = "QUARANTINED", "Quarantined"
    EXPIRED = "EXPIRED", "Expired"
    CLOSED = "CLOSED", "Closed"


class InventoryLot(InventoryTimeStampedModel):
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="lots",
    )
    stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="inventory_lots",
        null=True,
        blank=True,
    )
    lot_code = models.CharField(max_length=80, db_index=True)
    barcode = models.CharField(max_length=80, blank=True, default="", db_index=True)
    qr_code = models.CharField(max_length=120, blank=True, default="", db_index=True)
    received_date = models.DateField(null=True, blank=True, db_index=True)
    expiry_date = models.DateField(null=True, blank=True, db_index=True)
    quantity_received = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    quantity_on_hand = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    unit_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    source_type = models.CharField(
        max_length=24,
        choices=InventoryLotSourceType.choices,
        default=InventoryLotSourceType.VENDOR_PURCHASE,
        db_index=True,
    )
    vendor = models.ForeignKey(
        Vendor,
        on_delete=models.PROTECT,
        related_name="inventory_lots",
        null=True,
        blank=True,
    )
    status = models.CharField(
        max_length=20,
        choices=InventoryLotStatus.choices,
        default=InventoryLotStatus.ACTIVE,
        db_index=True,
    )
    source_model = models.CharField(max_length=100, blank=True, default="", db_index=True)
    source_id = models.CharField(max_length=100, blank=True, default="", db_index=True)
    notes = models.TextField(blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_inventory_lots",
    )

    class Meta:
        db_table = "inventory_lots"
        ordering = ["expiry_date", "lot_code", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["inventory_item", "lot_code", "stock_location"],
                name="inventory_lot_unique_item_code_location",
            ),
            models.CheckConstraint(
                condition=Q(quantity_on_hand__gte=QUANTITY_ZERO),
                name="inventory_lot_quantity_non_negative",
            ),
        ]
        indexes = [
            models.Index(fields=["inventory_item", "status", "expiry_date"]),
            models.Index(fields=["stock_location", "status", "expiry_date"]),
            models.Index(fields=["barcode", "qr_code"]),
        ]

    def clean(self):
        errors = {}
        if self.expiry_date and self.received_date and self.expiry_date < self.received_date:
            errors["expiry_date"] = "Expiry date cannot be before received date."
        if self.inventory_item_id and self.expiry_date and not self.inventory_item.expiry_tracking_enabled:
            errors["expiry_date"] = "Enable expiry tracking on the inventory item before assigning expiry dates."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.lot_code = (self.lot_code or "").strip().upper()
        self.barcode = (self.barcode or "").strip().upper()
        self.qr_code = (self.qr_code or "").strip()
        self.source_model = (self.source_model or "").strip()
        self.source_id = (self.source_id or "").strip()
        self.source_type = (self.source_type or InventoryLotSourceType.VENDOR_PURCHASE).strip().upper()
        self.notes = (self.notes or "").strip()
        self.status = (self.status or InventoryLotStatus.ACTIVE).strip().upper()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.inventory_item} lot {self.lot_code}"


class StockLedger(InventoryTimeStampedModel):
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="stock_ledger",
    )
    movement_type = models.CharField(
        max_length=30,
        choices=StockMovementType.choices,
        db_index=True,
    )
    quantity_in = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    quantity_out = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=QUANTITY_ZERO,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    movement_date = models.DateField(db_index=True)
    stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="stock_ledger_entries",
        null=True,
        blank=True,
    )
    inventory_lot = models.ForeignKey(
        InventoryLot,
        on_delete=models.PROTECT,
        related_name="ledger_entries",
        null=True,
        blank=True,
    )
    reference_model = models.CharField(max_length=100, db_index=True)
    reference_id = models.CharField(max_length=100, db_index=True)
    warehouse_name = models.CharField(max_length=120, blank=True, default="")
    notes = models.TextField(blank=True, default="")
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_stock_ledger_entries",
    )
    posted_journal_entry = models.ForeignKey(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="stock_ledger_entries",
    )

    class Meta:
        db_table = "inventory_stock_ledger"
        ordering = ["-movement_date", "-created_at", "-id"]
        constraints = [
            models.CheckConstraint(
                condition=Q(quantity_in__gte=QUANTITY_ZERO),
                name="inventory_stock_quantity_in_non_negative",
            ),
            models.CheckConstraint(
                condition=Q(quantity_out__gte=QUANTITY_ZERO),
                name="inventory_stock_quantity_out_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    (Q(quantity_in__gt=QUANTITY_ZERO) & Q(quantity_out=QUANTITY_ZERO))
                    | (Q(quantity_out__gt=QUANTITY_ZERO) & Q(quantity_in=QUANTITY_ZERO))
                ),
                name="inventory_stock_exactly_one_side_positive",
            ),
            models.UniqueConstraint(
                fields=["inventory_item", "movement_type", "reference_model", "reference_id"],
                name="inventory_stock_unique_reference_movement",
            ),
        ]
        indexes = [
            models.Index(fields=["inventory_item", "movement_date", "movement_type"]),
            models.Index(fields=["stock_location", "movement_date", "movement_type"]),
            models.Index(fields=["reference_model", "reference_id"]),
        ]

    def clean(self):
        errors = {}
        if (self.quantity_in or QUANTITY_ZERO) == QUANTITY_ZERO and (
            self.quantity_out or QUANTITY_ZERO
        ) == QUANTITY_ZERO:
            errors["quantity_in"] = "Either quantity_in or quantity_out must be greater than zero."
            errors["quantity_out"] = "Either quantity_in or quantity_out must be greater than zero."
        if (self.quantity_in or QUANTITY_ZERO) > QUANTITY_ZERO and (
            self.quantity_out or QUANTITY_ZERO
        ) > QUANTITY_ZERO:
            errors["quantity_in"] = "Only one stock side can be positive."
            errors["quantity_out"] = "Only one stock side can be positive."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        # Stock ledger entries are append-only. Once created, the quantity and
        # movement type fields must not change — corrections are done via a new
        # opposing StockLedger entry created through StockAdjustment.
        if self.pk:
            existing = (
                StockLedger.objects.filter(pk=self.pk)
                .values("quantity_in", "quantity_out", "movement_type", "reference_model", "reference_id")
                .first()
            )
            if existing is not None:
                for field in ("quantity_in", "quantity_out", "movement_type", "reference_model", "reference_id"):
                    if str(getattr(self, field, None)) != str(existing[field]):
                        from django.core.exceptions import ValidationError as DjangoValidationError
                        raise DjangoValidationError(
                            f"StockLedger entries are immutable once created. Field '{field}' cannot be changed."
                        )
        self.reference_model = (self.reference_model or "").strip()
        self.reference_id = (self.reference_id or "").strip()
        self.warehouse_name = (self.warehouse_name or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        creating = self.pk is None
        super().save(*args, **kwargs)
        if creating and self.movement_type not in SOFT_HOLD_MOVEMENT_TYPES:
            InventoryItem.sync_stock_tracking_status(self.inventory_item_id)

    def __str__(self):
        return f"{self.inventory_item} {self.movement_type}"


class StockAdjustment(InventoryTimeStampedModel):
    adjustment_no = models.CharField(max_length=40, unique=True, db_index=True)
    adjustment_date = models.DateField(db_index=True)
    status = models.CharField(
        max_length=12,
        choices=StockAdjustmentStatus.choices,
        default=StockAdjustmentStatus.DRAFT,
        db_index=True,
    )
    reason = models.TextField(blank=True, default="")
    stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="stock_adjustments",
        null=True,
        blank=True,
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_stock_adjustments",
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_stock_adjustments",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_stock_adjustments",
    )
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="stock_adjustment",
    )

    class Meta:
        db_table = "inventory_stock_adjustments"
        ordering = ["-adjustment_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "adjustment_date"]),
        ]

    def save(self, *args, **kwargs):
        _guard_final_status(
            self,
            immutable_statuses={
                StockAdjustmentStatus.APPROVED,
                StockAdjustmentStatus.POSTED,
                StockAdjustmentStatus.CANCELLED,
            },
            allowed={
                (StockAdjustmentStatus.APPROVED, StockAdjustmentStatus.POSTED),
                (StockAdjustmentStatus.APPROVED, StockAdjustmentStatus.CANCELLED),
            },
        )
        self.adjustment_no = (self.adjustment_no or "").strip().upper()
        self.reason = (self.reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.adjustment_no


class StockAdjustmentLine(InventoryTimeStampedModel):
    stock_adjustment = models.ForeignKey(
        StockAdjustment,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="adjustment_lines",
    )
    quantity_delta = models.DecimalField(max_digits=12, decimal_places=3)
    notes = models.CharField(max_length=255, blank=True, default="")
    # Frozen unit economic cost used for valuation / bridge posting (not selling price).
    unit_cost_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    # abs(quantity_delta) * unit_cost_snapshot at successful post time (audit trail).
    valuation_amount_snapshot = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )

    class Meta:
        db_table = "inventory_stock_adjustment_lines"
        ordering = ["id"]

    def clean(self):
        if self.quantity_delta in {None, QUANTITY_ZERO}:
            raise ValidationError({"quantity_delta": "Quantity delta must be non-zero."})

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class OpeningStockBatch(InventoryTimeStampedModel):
    """CSV import identity / audit envelope (additive; duplicate-safe imports)."""

    batch_key = models.CharField(max_length=64, unique=True, db_index=True)
    original_filename = models.CharField(max_length=255, blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="opening_stock_batches",
    )
    last_preview_payload = models.JSONField(null=True, blank=True)
    last_apply_summary = models.JSONField(null=True, blank=True)

    class Meta:
        db_table = "inventory_opening_stock_batches"
        ordering = ["-created_at", "-id"]

    def __str__(self):
        return self.batch_key


class OpeningStockEntryStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class OpeningStockEntrySource(models.TextChoices):
    MANUAL = "MANUAL", "Manual"
    CSV_IMPORT = "CSV_IMPORT", "CSV Import"


class OpeningStockEntry(InventoryTimeStampedModel):
    """
    Auditable opening-stock workflow row (draft → posted ledger movement).
    Posted rows are immutable; corrections use StockAdjustment drafts.
    """

    batch = models.ForeignKey(
        OpeningStockBatch,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="entries",
    )
    csv_row_number = models.PositiveIntegerField(null=True, blank=True)
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="opening_stock_entries",
    )
    stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="opening_stock_entries",
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(QUANTITY_ZERO)],
    )
    unit_cost_snapshot = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    valuation_amount_snapshot = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    effective_date = models.DateField(db_index=True)
    note = models.TextField(blank=True, default="")
    status = models.CharField(
        max_length=12,
        choices=OpeningStockEntryStatus.choices,
        default=OpeningStockEntryStatus.DRAFT,
        db_index=True,
    )
    source = models.CharField(
        max_length=16,
        choices=OpeningStockEntrySource.choices,
        default=OpeningStockEntrySource.MANUAL,
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_opening_stock_entries",
    )
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="posted_opening_stock_entries",
    )
    posted_at = models.DateTimeField(null=True, blank=True)
    cancelled_at = models.DateTimeField(null=True, blank=True)
    correction_adjustment = models.ForeignKey(
        StockAdjustment,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="opening_stock_correction_for_entries",
    )

    class Meta:
        db_table = "inventory_opening_stock_entries"
        ordering = ["-effective_date", "-id"]
        indexes = [
            models.Index(fields=["status", "effective_date"]),
            models.Index(fields=["inventory_item", "stock_location", "effective_date"]),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=("batch", "csv_row_number"),
                condition=models.Q(batch__isnull=False) & models.Q(csv_row_number__isnull=False),
                name="opening_stock_entry_batch_csv_row_uniq",
            ),
        ]

    def save(self, *args, **kwargs):
        self.note = (self.note or "").strip()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"OSE-{self.pk}:{self.inventory_item_id}:{self.status}"


class PurchaseBill(InventoryTimeStampedModel):
    bill_no = models.CharField(max_length=60, unique=True, db_index=True)
    bill_date = models.DateField(db_index=True)
    vendor = models.ForeignKey(
        Vendor,
        on_delete=models.PROTECT,
        related_name="purchase_bills",
    )
    tax_mode = models.CharField(
        max_length=10,
        choices=PurchaseTaxMode.choices,
        default=PurchaseTaxMode.GST,
        db_index=True,
    )
    status = models.CharField(
        max_length=12,
        choices=PurchaseBillStatus.choices,
        default=PurchaseBillStatus.DRAFT,
        db_index=True,
    )
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    grand_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="purchase_bills",
    )
    stock_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="purchase_bills",
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="purchase_bills",
    )
    tax_profile_snapshot = models.JSONField(null=True, blank=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="purchase_bill",
    )
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_purchase_bills"
        ordering = ["-bill_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "bill_date"]),
            models.Index(fields=["vendor", "bill_date"]),
            models.Index(fields=["branch", "bill_date"]),
        ]

    def save(self, *args, **kwargs):
        _guard_final_status(
            self,
            immutable_statuses={
                PurchaseBillStatus.APPROVED,
                PurchaseBillStatus.POSTED,
                PurchaseBillStatus.CANCELLED,
            },
            allowed={
                (PurchaseBillStatus.APPROVED, PurchaseBillStatus.POSTED),
                (PurchaseBillStatus.APPROVED, PurchaseBillStatus.CANCELLED),
            },
        )
        self.bill_no = ((self.bill_no or "").strip() or _generate_inventory_reference("PBILL")).upper()
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = (
                getattr(self.stock_location, "branch", None)
                or getattr(self.finance_account, "branch", None)
                or _default_branch()
            )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.bill_no


class PurchaseBillLine(InventoryTimeStampedModel):
    purchase_bill = models.ForeignKey(
        PurchaseBill,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    line_type = models.CharField(
        max_length=16,
        choices=PurchaseBillLineType.choices,
        default=PurchaseBillLineType.GOODS,
        db_index=True,
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="purchase_bill_lines",
        null=True,
        blank=True,
    )
    description = models.CharField(max_length=255, blank=True, default="")
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    unit_cost = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    lot_code = models.CharField(max_length=80, blank=True, default="", db_index=True)
    # Complimentary / bundled free accessories tracking (zero financial/GST impact).
    expected_free_qty = models.DecimalField(max_digits=12, decimal_places=3, default=MONEY_ZERO)
    received_free_qty = models.DecimalField(max_digits=12, decimal_places=3, default=MONEY_ZERO)
    free_item_description = models.CharField(max_length=255, blank=True, default="")
    free_item_status = models.CharField(
        max_length=20,
        choices=FreeItemStatus.choices,
        default=FreeItemStatus.NONE,
        db_index=True,
    )
    free_item_note = models.CharField(max_length=255, blank=True, default="")

    @property
    def short_free_qty(self) -> Decimal:
        exp = self.expected_free_qty or MONEY_ZERO
        rec = self.received_free_qty or MONEY_ZERO
        return max(exp - rec, MONEY_ZERO)

    class Meta:
        db_table = "inventory_purchase_bill_lines"
        ordering = ["id"]

    def clean(self):
        errors = {}
        if self.line_type == PurchaseBillLineType.GOODS and not self.inventory_item_id:
            errors["inventory_item"] = "Goods lines require an inventory item."
        if self.line_type == PurchaseBillLineType.SERVICE and not (self.description or "").strip():
            errors["description"] = "Service / Van Fare lines require a description."
        expected_total = Decimal(str(self.taxable_value or MONEY_ZERO)) + Decimal(
            str(self.tax_amount or MONEY_ZERO)
        )
        if self.line_total != expected_total:
            errors["line_total"] = "Line total must equal taxable value plus tax amount."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class PurchaseOrderStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    SENT = "SENT", "Sent"
    PARTIALLY_RECEIVED = "PARTIALLY_RECEIVED", "Partially Received"
    RECEIVED = "RECEIVED", "Received"
    BILLED = "BILLED", "Billed"
    CANCELLED = "CANCELLED", "Cancelled"


class GoodsReceiptStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    RECEIVED = "RECEIVED", "Received"
    CANCELLED = "CANCELLED", "Cancelled"


class VendorBillStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class VendorPaymentStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class VendorContact(InventoryTimeStampedModel):
    vendor = models.ForeignKey(
        Vendor,
        on_delete=models.CASCADE,
        related_name="inventory_contacts",
    )
    name = models.CharField(max_length=120)
    designation = models.CharField(max_length=80, blank=True, default="")
    phone = models.CharField(max_length=20, blank=True, default="")
    email = models.EmailField(blank=True, default="")
    is_primary = models.BooleanField(default=False, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "inventory_vendor_contacts"
        ordering = ["vendor_id", "-is_primary", "name", "id"]
        indexes = [models.Index(fields=["vendor", "is_primary", "is_active"])]

    def save(self, *args, **kwargs):
        self.name = (self.name or "").strip()
        self.designation = (self.designation or "").strip()
        self.phone = (self.phone or "").strip()
        if self.is_primary:
            self.__class__.objects.filter(vendor=self.vendor, is_primary=True).exclude(pk=self.pk).update(is_primary=False)
        self.full_clean()
        super().save(*args, **kwargs)


class PurchaseOrder(InventoryTimeStampedModel):
    po_no = models.CharField(max_length=60, unique=True, db_index=True)
    po_date = models.DateField(db_index=True)
    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, related_name="purchase_orders")
    status = models.CharField(max_length=20, choices=PurchaseOrderStatus.choices, default=PurchaseOrderStatus.DRAFT, db_index=True)
    expected_date = models.DateField(null=True, blank=True)
    branch = models.ForeignKey("branch_control.Branch", on_delete=models.PROTECT, null=True, blank=True, related_name="purchase_orders")
    stock_location = models.ForeignKey(StockLocation, on_delete=models.PROTECT, null=True, blank=True, related_name="purchase_orders")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_purchase_orders"
        ordering = ["-po_date", "-created_at", "-id"]

    def save(self, *args, **kwargs):
        if self.pk:
            existing = PurchaseOrder.objects.filter(pk=self.pk).only("status").first()
            if existing and existing.status == PurchaseOrderStatus.CANCELLED and self.status != PurchaseOrderStatus.CANCELLED:
                raise ValidationError({"status": "Cancelled purchase orders cannot be changed."})
        self.po_no = ((self.po_no or "").strip() or _generate_inventory_reference("PO")).upper()
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = getattr(self.stock_location, "branch", None) or _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)


class PurchaseOrderLine(InventoryTimeStampedModel):
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.CASCADE, related_name="lines")
    inventory_item = models.ForeignKey(InventoryItem, on_delete=models.PROTECT, related_name="purchase_order_lines")
    description = models.CharField(max_length=255, blank=True, default="")
    quantity = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(MONEY_ZERO)])
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    expected_free_qty = models.DecimalField(max_digits=12, decimal_places=3, default=MONEY_ZERO)
    free_item_description = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "inventory_purchase_order_lines"
        ordering = ["id"]

    def save(self, *args, **kwargs):
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class GoodsReceipt(InventoryTimeStampedModel):
    receipt_no = models.CharField(max_length=60, unique=True, db_index=True)
    receipt_date = models.DateField(db_index=True)
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.PROTECT, related_name="receipts")
    status = models.CharField(max_length=12, choices=GoodsReceiptStatus.choices, default=GoodsReceiptStatus.DRAFT, db_index=True)
    branch = models.ForeignKey("branch_control.Branch", on_delete=models.PROTECT, null=True, blank=True, related_name="goods_receipts")
    stock_location = models.ForeignKey(StockLocation, on_delete=models.PROTECT, null=True, blank=True, related_name="goods_receipts")
    notes = models.TextField(blank=True, default="")
    allow_over_receive = models.BooleanField(default=False, db_index=True)
    over_receive_reason = models.TextField(blank=True, default="")
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="posted_goods_receipts")

    class Meta:
        db_table = "inventory_goods_receipts"
        ordering = ["-receipt_date", "-created_at", "-id"]

    def save(self, *args, **kwargs):
        self.receipt_no = ((self.receipt_no or "").strip() or _generate_inventory_reference("GR")).upper()
        self.notes = (self.notes or "").strip()
        self.over_receive_reason = (self.over_receive_reason or "").strip()
        if self.branch_id is None:
            self.branch = getattr(self.stock_location, "branch", None) or getattr(self.purchase_order, "branch", None) or _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)


class GoodsReceiptLine(InventoryTimeStampedModel):
    goods_receipt = models.ForeignKey(GoodsReceipt, on_delete=models.CASCADE, related_name="lines")
    purchase_order_line = models.ForeignKey(PurchaseOrderLine, on_delete=models.PROTECT, related_name="receipt_lines", null=True, blank=True)
    inventory_item = models.ForeignKey(InventoryItem, on_delete=models.PROTECT, related_name="goods_receipt_lines")
    quantity_received = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(MONEY_ZERO)])
    notes = models.CharField(max_length=255, blank=True, default="")
    # Track forgotten complimentary accessories (e.g. bed pillow/handles/bolt kit).
    expected_free_qty = models.DecimalField(max_digits=12, decimal_places=3, default=MONEY_ZERO)
    received_free_qty = models.DecimalField(max_digits=12, decimal_places=3, default=MONEY_ZERO)
    free_item_description = models.CharField(max_length=255, blank=True, default="")
    free_item_status = models.CharField(
        max_length=20,
        choices=FreeItemStatus.choices,
        default=FreeItemStatus.NONE,
        db_index=True,
    )
    free_item_note = models.CharField(max_length=255, blank=True, default="")
    lot_code = models.CharField(max_length=80, blank=True, default="", db_index=True)

    @property
    def short_free_qty(self) -> Decimal:
        exp = self.expected_free_qty or MONEY_ZERO
        rec = self.received_free_qty or MONEY_ZERO
        return max(exp - rec, MONEY_ZERO)

    class Meta:
        db_table = "inventory_goods_receipt_lines"
        ordering = ["id"]


class VendorBill(InventoryTimeStampedModel):
    bill_no = models.CharField(max_length=60, unique=True, db_index=True)
    bill_date = models.DateField(db_index=True)
    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, related_name="vendor_bills")
    stock_location = models.ForeignKey(StockLocation, on_delete=models.PROTECT, null=True, blank=True, related_name="legacy_vendor_bills")
    purchase_order = models.ForeignKey(PurchaseOrder, on_delete=models.PROTECT, related_name="vendor_bills", null=True, blank=True)
    goods_receipt = models.ForeignKey(GoodsReceipt, on_delete=models.PROTECT, related_name="vendor_bills", null=True, blank=True)
    finance_account = models.ForeignKey(FinanceAccount, on_delete=models.PROTECT, null=True, blank=True, related_name="vendor_bills")
    status = models.CharField(max_length=12, choices=VendorBillStatus.choices, default=VendorBillStatus.DRAFT, db_index=True)
    subtotal = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    grand_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    posted_journal_entry = models.OneToOneField(JournalEntry, on_delete=models.PROTECT, null=True, blank=True, related_name="vendor_bill")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_vendor_bills"
        ordering = ["-bill_date", "-created_at", "-id"]

    def clean(self):
        from django.core.exceptions import ValidationError as DjangoValidationError
        errors = {}
        expected_grand_total = (self.subtotal or MONEY_ZERO) + (self.tax_total or MONEY_ZERO)
        if self.grand_total != expected_grand_total:
            errors["grand_total"] = "Grand total must equal subtotal plus tax total."
        if self.status == VendorBillStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted vendor bills must reference a journal entry."
        if errors:
            raise DjangoValidationError(errors)

    def save(self, *args, **kwargs):
        _guard_final_status(
            self,
            immutable_statuses={VendorBillStatus.POSTED, VendorBillStatus.CANCELLED},
        )
        self.bill_no = ((self.bill_no or "").strip() or _generate_inventory_reference("VBILL")).upper()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class VendorBillLine(InventoryTimeStampedModel):
    vendor_bill = models.ForeignKey(VendorBill, on_delete=models.CASCADE, related_name="lines")
    line_type = models.CharField(
        max_length=16,
        choices=PurchaseBillLineType.choices,
        default=PurchaseBillLineType.GOODS,
        db_index=True,
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="vendor_bill_lines",
        null=True,
        blank=True,
    )
    description = models.CharField(max_length=255, blank=True, default="")
    quantity = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(MONEY_ZERO)])
    taxable_value = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    line_total = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)

    class Meta:
        db_table = "inventory_vendor_bill_lines"
        ordering = ["id"]

    def clean(self):
        errors = {}
        if self.line_type == PurchaseBillLineType.GOODS and not self.inventory_item_id:
            errors["inventory_item"] = "Goods lines require an inventory item."
        if self.line_type == PurchaseBillLineType.SERVICE and not (self.description or "").strip():
            errors["description"] = "Service / Van Fare lines require a description."
        if errors:
            raise ValidationError(errors)


class VendorPayment(InventoryTimeStampedModel):
    payment_no = models.CharField(max_length=60, unique=True, db_index=True)
    payment_date = models.DateField(db_index=True)
    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, related_name="vendor_payments")
    vendor_bill = models.ForeignKey(VendorBill, on_delete=models.PROTECT, related_name="payments", null=True, blank=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    finance_account = models.ForeignKey(FinanceAccount, on_delete=models.PROTECT, related_name="vendor_payments")
    status = models.CharField(max_length=12, choices=VendorPaymentStatus.choices, default=VendorPaymentStatus.DRAFT, db_index=True)
    posted_journal_entry = models.OneToOneField(JournalEntry, on_delete=models.PROTECT, null=True, blank=True, related_name="vendor_payment")
    reference_no = models.CharField(max_length=80, blank=True, default="")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_vendor_payments"
        ordering = ["-payment_date", "-created_at", "-id"]

    def clean(self):
        from django.core.exceptions import ValidationError as DjangoValidationError
        errors = {}
        if (self.amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["amount"] = "Vendor payment amount must be greater than zero."
        if self.status == VendorPaymentStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted vendor payments must reference a journal entry."
        if errors:
            raise DjangoValidationError(errors)

    def save(self, *args, **kwargs):
        _guard_final_status(
            self,
            immutable_statuses={VendorPaymentStatus.POSTED, VendorPaymentStatus.CANCELLED},
        )
        self.payment_no = ((self.payment_no or "").strip() or _generate_inventory_reference("VPAY")).upper()
        self.reference_no = (self.reference_no or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class VendorAgreementStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    ACTIVE = "ACTIVE", "Active"
    EXPIRED = "EXPIRED", "Expired"
    TERMINATED = "TERMINATED", "Terminated"


class PurchaseRequestStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    PARTIALLY_ORDERED = "PARTIALLY_ORDERED", "Partially Ordered"
    ORDERED = "ORDERED", "Ordered"
    CANCELLED = "CANCELLED", "Cancelled"


class VendorAgreement(InventoryTimeStampedModel):
    agreement_no = models.CharField(max_length=60, unique=True, db_index=True)
    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, related_name="vendor_agreements")
    effective_from = models.DateField(db_index=True)
    effective_to = models.DateField(null=True, blank=True, db_index=True)
    status = models.CharField(max_length=16, choices=VendorAgreementStatus.choices, default=VendorAgreementStatus.DRAFT, db_index=True)
    payment_terms = models.CharField(max_length=160, blank=True, default="")
    credit_period_days = models.PositiveIntegerField(default=0)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_vendor_agreements"
        ordering = ["-effective_from", "-created_at", "-id"]

    def save(self, *args, **kwargs):
        self.agreement_no = ((self.agreement_no or "").strip() or _generate_inventory_reference("VAGR")).upper()
        self.payment_terms = (self.payment_terms or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class PurchaseRequest(InventoryTimeStampedModel):
    request_no = models.CharField(max_length=60, unique=True, db_index=True)
    request_date = models.DateField(db_index=True)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="inventory_purchase_requests",
    )
    status = models.CharField(max_length=20, choices=PurchaseRequestStatus.choices, default=PurchaseRequestStatus.DRAFT, db_index=True)
    branch = models.ForeignKey("branch_control.Branch", on_delete=models.PROTECT, null=True, blank=True, related_name="purchase_requests")
    stock_location = models.ForeignKey(StockLocation, on_delete=models.PROTECT, null=True, blank=True, related_name="purchase_requests")
    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, null=True, blank=True, related_name="purchase_requests")
    source_purchase_need = models.ForeignKey("inventory.PurchaseNeed", on_delete=models.SET_NULL, null=True, blank=True, related_name="purchase_requests")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_purchase_requests"
        ordering = ["-request_date", "-created_at", "-id"]

    def save(self, *args, **kwargs):
        self.request_no = ((self.request_no or "").strip() or _generate_inventory_reference("PR")).upper()
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = getattr(self.stock_location, "branch", None) or _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)


class PurchaseRequestLine(InventoryTimeStampedModel):
    purchase_request = models.ForeignKey(PurchaseRequest, on_delete=models.CASCADE, related_name="lines")
    inventory_item = models.ForeignKey(InventoryItem, on_delete=models.PROTECT, related_name="purchase_request_lines")
    quantity_requested = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    notes = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "inventory_purchase_request_lines"
        ordering = ["id"]

class InventoryValuation(InventoryTimeStampedModel):
    as_of_date = models.DateField(db_index=True)
    method = models.CharField(
        max_length=10,
        choices=InventoryValuationMethod.choices,
        default=InventoryValuationMethod.FIFO,
        db_index=True,
    )
    totals_json = models.JSONField(default=dict, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="inventory_valuations",
    )

    class Meta:
        db_table = "inventory_valuations"
        ordering = ["-as_of_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["as_of_date", "method"]),
        ]

    def save(self, *args, **kwargs):
        if self.totals_json is None:
            self.totals_json = {}
        self.full_clean()
        super().save(*args, **kwargs)


class InternalStockMovementType(models.TextChoices):
    IN = "IN", "In"
    OUT = "OUT", "Out"
    RESERVED = "RESERVED", "Reserved"
    RELEASED = "RELEASED", "Released"
    ADJUSTMENT = "ADJUSTMENT", "Adjustment"


class StockReservationStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    RELEASED = "RELEASED", "Released"


class PurchaseNeedStatus(models.TextChoices):
    OPEN = "OPEN", "Open"
    IN_REVIEW = "IN_REVIEW", "In Review"
    ORDERED = "ORDERED", "Ordered"
    PARTIALLY_FULFILLED = "PARTIALLY_FULFILLED", "Partially Fulfilled"
    RECEIVED = "RECEIVED", "Received"
    FULFILLED = "FULFILLED", "Fulfilled"
    CANCELLED = "CANCELLED", "Cancelled"
    CLOSED = "CLOSED", "Closed"


class Warehouse(InventoryTimeStampedModel):
    code = models.CharField(max_length=30, unique=True, db_index=True)
    name = models.CharField(max_length=120)
    stock_location = models.OneToOneField(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="warehouse_profile",
        null=True,
        blank=True,
    )
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_warehouses"
        ordering = ["name", "id"]
        indexes = [models.Index(fields=["is_active", "code"])]

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class StockLedgerEntry(InventoryTimeStampedModel):
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="inventory_stock_ledger_entries",
    )
    warehouse = models.ForeignKey(
        Warehouse,
        on_delete=models.PROTECT,
        related_name="stock_ledger_entries",
    )
    movement_type = models.CharField(
        max_length=20,
        choices=InternalStockMovementType.choices,
        db_index=True,
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    source_module = models.CharField(max_length=160, db_index=True)
    source_object_id = models.CharField(max_length=120, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="inventory_stock_ledger_entries",
    )
    note = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_stock_ledger_entries"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["product", "warehouse", "movement_type"]),
            models.Index(fields=["source_module", "source_object_id"]),
        ]

    def save(self, *args, **kwargs):
        self.source_module = (self.source_module or "").strip()
        self.source_object_id = (self.source_object_id or "").strip()
        self.note = (self.note or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class StockReservation(InventoryTimeStampedModel):
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="stock_reservations",
    )
    warehouse = models.ForeignKey(
        Warehouse,
        on_delete=models.PROTECT,
        related_name="stock_reservations",
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    status = models.CharField(
        max_length=12,
        choices=StockReservationStatus.choices,
        default=StockReservationStatus.ACTIVE,
        db_index=True,
    )
    source_module = models.CharField(max_length=160, db_index=True)
    source_object_id = models.CharField(max_length=120, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_stock_reservations",
    )
    released_at = models.DateTimeField(null=True, blank=True, db_index=True)
    note = models.TextField(blank=True, default="")

    class Meta:
        db_table = "inventory_stock_reservations"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["product", "warehouse", "status"]),
            models.Index(fields=["source_module", "source_object_id"]),
        ]


class ReorderRule(InventoryTimeStampedModel):
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="inventory_reorder_rules",
    )
    warehouse = models.ForeignKey(
        Warehouse,
        on_delete=models.PROTECT,
        related_name="inventory_reorder_rules",
    )
    min_stock_level = models.DecimalField(max_digits=12, decimal_places=3, default=QUANTITY_ZERO)
    reorder_qty = models.DecimalField(max_digits=12, decimal_places=3, default=QUANTITY_ZERO)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "inventory_reorder_rules"
        ordering = ["product_id", "warehouse_id", "id"]
        unique_together = (("product", "warehouse"),)


class PurchaseNeed(InventoryTimeStampedModel):
    class SourceModule(models.TextChoices):
        DIRECT_SALE = "DIRECT_SALE", "Direct Sale"
        B2B_SALE = "B2B_SALE", "B2B Sale"
        WINNER_DELIVERY = "WINNER_DELIVERY", "Winner Delivery"
        SUBSCRIPTION_DEMAND = "SUBSCRIPTION_DEMAND", "Subscription Demand"
        LOW_STOCK = "LOW_STOCK", "Low Stock / Refill"
        GENERAL = "GENERAL", "General"

    class Priority(models.TextChoices):
        LOW = "LOW", "Low"
        MEDIUM = "MEDIUM", "Medium"
        HIGH = "HIGH", "High"
        URGENT = "URGENT", "Urgent"

    need_no = models.CharField(max_length=48, unique=True, editable=False, db_index=True)
    product = models.ForeignKey(
        Product,
        on_delete=models.PROTECT,
        related_name="inventory_purchase_needs",
    )
    product_name_snapshot = models.CharField(max_length=255, blank=True, default="")
    warehouse = models.ForeignKey(
        Warehouse,
        on_delete=models.PROTECT,
        related_name="purchase_needs",
    )
    required_quantity = models.DecimalField(max_digits=12, decimal_places=3, default=QUANTITY_ZERO)
    available_quantity = models.DecimalField(max_digits=12, decimal_places=3, default=QUANTITY_ZERO)
    shortage_quantity = models.DecimalField(max_digits=12, decimal_places=3, default=QUANTITY_ZERO)
    status = models.CharField(
        max_length=30,
        choices=PurchaseNeedStatus.choices,
        default=PurchaseNeedStatus.OPEN,
        db_index=True,
    )
    source_module = models.CharField(
        max_length=32,
        choices=SourceModule.choices,
        default=SourceModule.GENERAL,
        db_index=True,
    )
    source_object_id = models.CharField(max_length=120, blank=True, default="", db_index=True)
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        related_name="inventory_purchase_needs",
        null=True,
        blank=True,
    )
    customer = models.ForeignKey(
        "customers.Customer",
        on_delete=models.PROTECT,
        related_name="inventory_purchase_needs",
        null=True,
        blank=True,
    )
    priority = models.CharField(
        max_length=12,
        choices=Priority.choices,
        default=Priority.MEDIUM,
        db_index=True,
    )
    demand_snapshot = models.JSONField(default=dict, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="inventory_purchase_needs",
    )
    note = models.TextField(blank=True, default="")
    fulfilled_at = models.DateTimeField(null=True, blank=True, db_index=True)

    def save(self, *args, **kwargs):
        if self.product_id and not (self.product_name_snapshot or "").strip():
            name = Product.objects.filter(pk=self.product_id).values_list("name", flat=True).first()
            self.product_name_snapshot = (name or "")[:255]
        if not self.need_no:
            self.need_no = f"SN-{secrets.token_hex(5).upper()}"
        super().save(*args, **kwargs)

    class Meta:
        db_table = "inventory_purchase_needs"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "created_at"]),
            models.Index(fields=["source_module", "status", "priority"]),
        ]


class InventoryAdjustment(InventoryTimeStampedModel):
    stock_adjustment = models.OneToOneField(
        StockAdjustment,
        on_delete=models.PROTECT,
        related_name="inventory_adjustment_audit",
    )
    audit_reason = models.TextField()
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="inventory_adjustment_audits",
    )

    class Meta:
        db_table = "inventory_adjustments"
        ordering = ["-created_at", "-id"]


# ---------------------------------------------------------------------------
# Accessory Variant Groups — group related accessories (e.g. "Side Rail" with
# Teak 6ft, Sal 5ft variants). A finished-good links to the GROUP; at billing
# time the admin picks the specific variant.
# ---------------------------------------------------------------------------

class AccessoryVariantGroup(InventoryTimeStampedModel):
    """Groups multiple accessory inventory items that are variants of each other."""

    code = models.CharField(max_length=40, unique=True, db_index=True)
    name = models.CharField(max_length=160)
    category = models.CharField(max_length=80, blank=True, default="", db_index=True)
    subcategory = models.CharField(max_length=80, blank=True, default="", db_index=True)
    description = models.TextField(blank=True, default="")
    is_required = models.BooleanField(
        default=False,
        help_text="If True, one variant MUST be selected when this group appears on a billing.",
    )
    is_active = models.BooleanField(default=True, db_index=True)
    sort_order = models.PositiveSmallIntegerField(default=1)

    class Meta:
        db_table = "inventory_accessory_variant_groups"
        ordering = ["category", "subcategory", "name", "id"]
        indexes = [
            models.Index(fields=["is_active", "category"]),
        ]

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.category = (self.category or "").strip()
        self.subcategory = (self.subcategory or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} – {self.name}"


# ---------------------------------------------------------------------------
# Service Catalog — standalone services that can be offered with products
# ---------------------------------------------------------------------------

class ServiceCatalogItemStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    INACTIVE = "INACTIVE", "Inactive"


class ServiceType(models.TextChoices):
    WARRANTY = "WARRANTY", "Warranty"
    INSTALLATION = "INSTALLATION", "Installation"
    MAINTENANCE = "MAINTENANCE", "Maintenance / AMC"
    POLISH = "POLISH", "Polish / Finishing"
    DELIVERY = "DELIVERY", "Delivery / Logistics"
    REPAIR = "REPAIR", "Repair"
    ADDON = "ADDON", "Add-on / Upgrade"
    OTHER = "OTHER", "Other"


class ServiceFulfillmentMode(models.TextChoices):
    IN_HOUSE_STAFF = "IN_HOUSE_STAFF", "Worker / Labour Staff"
    THIRD_PARTY = "THIRD_PARTY", "3rd-Party Service Provider"


class ServiceCatalogItem(InventoryTimeStampedModel):
    """Admin-managed catalog of services (installation, warranty, maintenance, etc.)."""

    code = models.CharField(max_length=40, unique=True, db_index=True)
    name = models.CharField(max_length=160)
    description = models.TextField(blank=True, default="")
    category = models.CharField(max_length=80, blank=True, default="", db_index=True)
    service_type = models.CharField(
        max_length=16,
        choices=ServiceType.choices,
        default=ServiceType.OTHER,
        db_index=True,
    )
    standard_price = models.DecimalField(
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
    status = models.CharField(
        max_length=10,
        choices=ServiceCatalogItemStatus.choices,
        default=ServiceCatalogItemStatus.ACTIVE,
        db_index=True,
    )
    hsn_sac_code = models.CharField(max_length=20, blank=True, default="")
    notes = models.TextField(blank=True, default="")

    # Workforce / 3rd-Party Fulfillment & Estimated Cost Setup
    fulfillment_mode = models.CharField(
        max_length=24,
        choices=ServiceFulfillmentMode.choices,
        default=ServiceFulfillmentMode.IN_HOUSE_STAFF,
        db_index=True,
    )
    third_party_vendor = models.ForeignKey(
        Vendor,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="third_party_services",
    )
    third_party_provider_name = models.CharField(max_length=160, blank=True, default="")
    third_party_provider_phone = models.CharField(max_length=30, blank=True, default="")
    third_party_provider_details = models.TextField(blank=True, default="")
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
    estimated_duration_hours = models.DecimalField(
        max_digits=6,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(Decimal("0.00"))],
    )

    class Meta:
        db_table = "inventory_service_catalog_items"
        ordering = ["category", "name", "id"]
        indexes = [
            models.Index(fields=["status", "category"]),
            models.Index(fields=["fulfillment_mode", "status"]),
        ]

    @property
    def total_estimated_cost(self) -> Decimal:
        return (
            Decimal(str(self.estimated_labour_cost or MONEY_ZERO))
            + Decimal(str(self.estimated_material_cost or MONEY_ZERO))
            + Decimal(str(self.estimated_other_cost or MONEY_ZERO))
        ).quantize(Decimal("0.01"))

    @property
    def estimated_margin(self) -> Decimal:
        return (
            Decimal(str(self.standard_price or MONEY_ZERO)) - self.total_estimated_cost
        ).quantize(Decimal("0.01"))

    def recalculate_estimated_costs(self, *, save: bool = False) -> None:
        if self.pk:
            materials = list(self.default_materials.all())
            if materials:
                self.estimated_material_cost = sum(
                    (
                        Decimal(str(m.default_quantity or Decimal("1.000")))
                        * Decimal(str(m.estimated_unit_cost or MONEY_ZERO))
                        for m in materials
                    ),
                    MONEY_ZERO,
                ).quantize(Decimal("0.01"))
            if self.fulfillment_mode == ServiceFulfillmentMode.IN_HOUSE_STAFF:
                staff_rows = list(self.staff_assignments.all())
                if staff_rows:
                    self.estimated_labour_cost = sum(
                        (Decimal(str(s.labour_charge or MONEY_ZERO)) for s in staff_rows),
                        MONEY_ZERO,
                    ).quantize(Decimal("0.01"))
        if save and self.pk:
            self.save(
                update_fields=[
                    "estimated_labour_cost",
                    "estimated_material_cost",
                    "updated_at",
                ]
            )

    def clean(self):
        if self.fulfillment_mode == ServiceFulfillmentMode.THIRD_PARTY and self.third_party_vendor_id:
            if not (self.third_party_provider_name or "").strip():
                self.third_party_provider_name = self.third_party_vendor.name or ""
            if not (self.third_party_provider_phone or "").strip():
                self.third_party_provider_phone = (
                    self.third_party_vendor.phone or self.third_party_vendor.whatsapp or ""
                )

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.category = (self.category or "").strip()
        self.hsn_sac_code = (self.hsn_sac_code or "").strip()
        self.third_party_provider_name = (self.third_party_provider_name or "").strip()
        self.third_party_provider_phone = (self.third_party_provider_phone or "").strip()
        self.third_party_provider_details = (self.third_party_provider_details or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} – {self.name}"


class ServiceCatalogMaterial(InventoryTimeStampedModel):
    """Default raw materials or spare parts required when delivering a catalog service."""

    service = models.ForeignKey(
        ServiceCatalogItem,
        on_delete=models.CASCADE,
        related_name="default_materials",
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_catalog_materials",
    )
    material_name = models.CharField(max_length=200)
    unit_of_measure = models.CharField(max_length=30, default="PCS")
    default_quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    estimated_unit_cost = models.DecimalField(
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
    sort_order = models.PositiveSmallIntegerField(default=1)
    notes = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "inventory_service_catalog_materials"
        ordering = ["sort_order", "id"]

    @property
    def estimated_total_cost(self) -> Decimal:
        return (
            Decimal(str(self.default_quantity or Decimal("1.000")))
            * Decimal(str(self.estimated_unit_cost or MONEY_ZERO))
        ).quantize(Decimal("0.01"))

    def save(self, *args, **kwargs):
        if self.inventory_item_id and not (self.material_name or "").strip():
            prod = getattr(self.inventory_item, "product", None)
            self.material_name = (prod.name if prod else None) or self.inventory_item.sku or f"Item #{self.inventory_item_id}"
        self.material_name = (self.material_name or "").strip()
        self.unit_of_measure = (self.unit_of_measure or "PCS").strip()
        self.notes = (self.notes or "").strip()
        if not self.is_billable_to_customer:
            self.customer_charge_amount = MONEY_ZERO
        self.full_clean()
        super().save(*args, **kwargs)


class ServiceCatalogStaffAssignment(InventoryTimeStampedModel):
    """In-house staff or labour specialists attached to a catalog service."""

    service = models.ForeignKey(
        ServiceCatalogItem,
        on_delete=models.CASCADE,
        related_name="staff_assignments",
    )
    employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_catalog_assignments",
    )
    technician = models.ForeignKey(
        "service_desk.ServiceTechnician",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="catalog_service_assignments",
    )
    staff_name = models.CharField(max_length=160)
    staff_phone = models.CharField(max_length=30, blank=True, default="")
    role_label = models.CharField(max_length=60, blank=True, default="TECHNICIAN")
    labour_charge = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_primary = models.BooleanField(default=False)
    sort_order = models.PositiveSmallIntegerField(default=1)
    notes = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "inventory_service_catalog_staff"
        ordering = ["sort_order", "id"]

    def save(self, *args, **kwargs):
        if self.employee_id:
            if not (self.staff_name or "").strip():
                self.staff_name = self.employee.name or ""
            if not (self.staff_phone or "").strip():
                self.staff_phone = self.employee.phone or ""
            if not (self.role_label or "").strip() and self.employee.designation:
                self.role_label = self.employee.designation
        elif self.technician_id:
            if not (self.staff_name or "").strip():
                self.staff_name = self.technician.name or ""
            if not (self.staff_phone or "").strip():
                self.staff_phone = self.technician.phone or ""
            if not (self.role_label or "").strip():
                self.role_label = self.technician.role or "TECHNICIAN"
        self.staff_name = (self.staff_name or "").strip()
        self.staff_phone = (self.staff_phone or "").strip()
        self.role_label = (self.role_label or "TECHNICIAN").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


# ---------------------------------------------------------------------------
# Finished-Good ↔ Accessory links
# ---------------------------------------------------------------------------

from subscriptions.enums import AccessoryChargeMode, SourcingType, AccessoryStockIsolationMode

FGAccessoryChargeMode = AccessoryChargeMode


class FinishedGoodAccessoryLink(InventoryTimeStampedModel):
    """Links an accessory (single item OR variant group) to a FINISHED_GOOD.

    Exactly one of `accessory` or `variant_group` must be set:
    - `accessory` → specific single item (no variant choice at billing time)
    - `variant_group` → all active variants in that group are offered at billing time
    """

    finished_good = models.ForeignKey(
        InventoryItem,
        on_delete=models.CASCADE,
        related_name="accessory_links",
        limit_choices_to={"stock_item_type": InventoryItemType.FINISHED_GOOD},
    )
    # Specific single accessory (mutually exclusive with variant_group)
    accessory = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="linked_to_finished_goods",
        limit_choices_to={"stock_item_type": InventoryItemType.ACCESSORY},
        null=True,
        blank=True,
    )
    # Variant group (mutually exclusive with accessory)
    variant_group = models.ForeignKey(
        AccessoryVariantGroup,
        on_delete=models.PROTECT,
        related_name="fg_links",
        null=True,
        blank=True,
    )
    charge_mode = models.CharField(
        max_length=12,
        choices=FGAccessoryChargeMode.choices,
        default=FGAccessoryChargeMode.FREE,
        db_index=True,
    )
    sale_price = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
        help_text="Charged price when charge_mode=CHARGEABLE; ignored when FREE.",
    )
    is_default_included = models.BooleanField(
        default=True,
        help_text="Pre-selected when creating a sale/subscription.",
    )
    quantity = models.DecimalField(
        max_digits=8,
        decimal_places=3,
        default=Decimal("1.000"),
        validators=[MinValueValidator(Decimal("0.001"))],
        help_text="Quantity of accessory per finished good unit.",
    )
    sourcing_type = models.CharField(
        max_length=30,
        choices=SourcingType.choices,
        default=SourcingType.SUPPLIED_WITH_PARENT,
        db_index=True,
        help_text="SUPPLIED_WITH_PARENT if supplied with parent; OUTSOURCED_SEPARATE if outsourced from another vendor.",
    )
    sourcing_vendor = models.ForeignKey(
        Vendor,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="sourced_fg_accessory_links",
        help_text="Outsourced vendor supplying this accessory if not supplied by the primary vendor.",
    )
    isolation_mode = models.CharField(
        max_length=30,
        choices=AccessoryStockIsolationMode.choices,
        default=AccessoryStockIsolationMode.SHARED_POOL,
        db_index=True,
        help_text="Hybrid inventory mode: Shared pool with general stock, or dedicated kit reserve earmarked for finished goods.",
    )
    sort_order = models.PositiveSmallIntegerField(default=1)
    notes = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "inventory_fg_accessory_links"
        ordering = ["sort_order", "id"]
        indexes = [
            models.Index(fields=["finished_good", "charge_mode"]),
            models.Index(fields=["finished_good", "sourcing_type"]),
        ]

    def clean(self):
        errors = {}
        has_accessory = bool(self.accessory_id)
        has_group = bool(self.variant_group_id)
        if not has_accessory and not has_group:
            errors["accessory"] = "Either a specific accessory or a variant group must be set."
        if has_accessory and has_group:
            errors["accessory"] = "Set either a specific accessory or a variant group, not both."
        if has_accessory and self.accessory_id:
            if self.finished_good_id and self.finished_good_id == self.accessory_id:
                errors["accessory"] = "Accessory cannot be the same item as the finished good."
            if self.accessory.stock_item_type != InventoryItemType.ACCESSORY:
                errors["accessory"] = "Linked item must be an Accessory."
        if self.finished_good_id and self.finished_good.stock_item_type != InventoryItemType.FINISHED_GOOD:
            errors["finished_good"] = "Linked item must be a Finished Good."
        if self.charge_mode == FGAccessoryChargeMode.FREE and self.sale_price and self.sale_price > MONEY_ZERO:
            errors["sale_price"] = "Sale price must be zero when charge mode is Free."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.finished_good_id} ↔ ACC:{self.accessory_id}"


# ---------------------------------------------------------------------------
# Finished-Good ↔ Service links
# ---------------------------------------------------------------------------

class FGServiceChargeMode(models.TextChoices):
    FREE = "FREE", "Free (Included)"
    CHARGEABLE = "CHARGEABLE", "Chargeable"


class FinishedGoodServiceLink(InventoryTimeStampedModel):
    """Links a ServiceCatalogItem to a FINISHED_GOOD inventory item."""

    finished_good = models.ForeignKey(
        InventoryItem,
        on_delete=models.CASCADE,
        related_name="service_links",
        limit_choices_to={"stock_item_type": InventoryItemType.FINISHED_GOOD},
    )
    service = models.ForeignKey(
        ServiceCatalogItem,
        on_delete=models.PROTECT,
        related_name="finished_good_links",
    )
    charge_mode = models.CharField(
        max_length=12,
        choices=FGServiceChargeMode.choices,
        default=FGServiceChargeMode.FREE,
        db_index=True,
    )
    sale_price = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
        help_text="Override price; 0 means use service standard_price when chargeable.",
    )
    is_default_included = models.BooleanField(
        default=True,
        help_text="Pre-selected when creating a sale/subscription.",
    )
    sort_order = models.PositiveSmallIntegerField(default=1)
    notes = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "inventory_fg_service_links"
        ordering = ["sort_order", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["finished_good", "service"],
                name="uq_fg_service_link",
            ),
        ]
        indexes = [
            models.Index(fields=["finished_good", "charge_mode"]),
        ]

    def clean(self):
        errors = {}
        if self.finished_good_id:
            if self.finished_good.stock_item_type != InventoryItemType.FINISHED_GOOD:
                errors["finished_good"] = "Linked item must be a Finished Good."
        if self.charge_mode == FGServiceChargeMode.FREE and self.sale_price and self.sale_price > MONEY_ZERO:
            errors["sale_price"] = "Sale price must be zero when charge mode is Free."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.finished_good_id} ↔ SVC:{self.service_id}"


class InventoryReadinessDismissal(models.Model):
    """
    Track dismissed/acknowledged warnings from the Inventory Readiness diagnostic.
    Allows operators to ignore intentional legacy data issues.
    """

    # Warning identifier from the diagnostic snapshot
    warning_key = models.CharField(
        max_length=255,
        db_index=True,
        unique=True,
        help_text="Unique key for the warning (e.g., 'PRODUCT_MISSING_SKU_123')"
    )

    # Category of the warning (for filtering)
    category = models.CharField(
        max_length=50,
        choices=[
            ("PRODUCT", "Product Master"),
            ("STOCK", "Stock/Inventory"),
            ("LOCATION", "Location Setup"),
            ("CONFIGURATION", "System Configuration"),
        ],
        db_index=True,
    )

    # User who dismissed the warning
    dismissed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        related_name="inventory_readiness_dismissals",
    )

    # Timestamp
    dismissed_at = models.DateTimeField(auto_now_add=True, db_index=True)

    # Notes on why dismissed
    reason = models.CharField(
        max_length=255,
        blank=True,
        default="",
        help_text="Optional note on why this warning was dismissed",
    )

    class Meta:
        db_table = "inventory_readiness_dismissals"
        ordering = ["-dismissed_at"]
        indexes = [
            models.Index(fields=["warning_key", "dismissed_at"]),
            models.Index(fields=["category", "dismissed_at"]),
        ]

    def __str__(self):
        return f"{self.warning_key} (dismissed by {self.dismissed_by})"


def generate_stock_transfer_no() -> str:
    return _generate_inventory_reference("TRF")


class StockTransfer(InventoryTimeStampedModel):
    """Audited physical stock movement between two StockLocations / Branches."""

    transfer_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_stock_transfer_no,
    )
    inventory_item = models.ForeignKey(
        InventoryItem,
        on_delete=models.PROTECT,
        related_name="stock_transfers",
    )
    from_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="outgoing_stock_transfers",
    )
    to_location = models.ForeignKey(
        StockLocation,
        on_delete=models.PROTECT,
        related_name="incoming_stock_transfers",
    )
    from_branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="outgoing_stock_transfers",
    )
    to_branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="incoming_stock_transfers",
    )
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        validators=[MinValueValidator(Decimal("0.001"))],
    )
    transfer_date = models.DateField(default=timezone.localdate, db_index=True)
    status = models.CharField(
        max_length=20,
        choices=[("POSTED", "Posted")],
        default="POSTED",
        db_index=True,
    )
    notes = models.TextField(blank=True, default="")
    transferred_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="stock_transfers",
    )

    class Meta:
        db_table = "inventory_stock_transfers"
        ordering = ["-transfer_date", "-id"]
        indexes = [
            models.Index(fields=["from_branch", "transfer_date"]),
            models.Index(fields=["to_branch", "transfer_date"]),
            models.Index(fields=["inventory_item", "transfer_date"]),
        ]

    def clean(self):
        if self.from_location_id and self.to_location_id and self.from_location_id == self.to_location_id:
            raise ValidationError({"to_location": "Destination location must differ from source location."})
        if self.quantity is not None and Decimal(self.quantity) <= QUANTITY_ZERO:
            raise ValidationError({"quantity": "Transfer quantity must be positive."})

    def __str__(self):
        return f"{self.transfer_no} ({self.quantity} x {self.inventory_item_id})"
