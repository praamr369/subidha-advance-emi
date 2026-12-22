from __future__ import annotations

import uuid
from decimal import Decimal

from django.conf import settings
from django.core.exceptions import FieldDoesNotExist, ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q
from django.utils import timezone

from subscriptions.base_models import (
    partner_photo_upload_to,
    partner_signature_upload_to,
    staff_photo_upload_to,
    staff_signature_upload_to,
    vendor_photo_upload_to,
    vendor_signature_upload_to,
)
from subscriptions.enums import PaymentMethod

MONEY_ZERO = Decimal("0.00")
SYSTEM_LEDGER_POSTING_PROFILE_NAME = "ledger posting profiles (system)"
DEFAULT_CASH_IN_HAND_SYSTEM_CODE = "DEFAULT_ASSET_CASH_IN_HAND"
DEFAULT_BANK_ACCOUNT_SYSTEM_CODE = "DEFAULT_ASSET_BANK_ACCOUNT"
DEFAULT_UPI_GATEWAY_SYSTEM_CODE = "DEFAULT_ASSET_UPI_GATEWAY"
CANONICAL_CASH_IN_HAND_SYSTEM_CODE = "CASH_COLLECTION"
CANONICAL_BANK_ACCOUNT_SYSTEM_CODE = "BANK_COLLECTION"
CANONICAL_UPI_GATEWAY_SYSTEM_CODE = "UPI_COLLECTION"


def _default_branch():
    try:
        from branch_control.services.branch_service import default_branch_for_model

        return default_branch_for_model()
    except Exception:
        return None


def _generate_reference(prefix: str) -> str:
    timestamp = timezone.now().strftime("%Y%m%d%H%M%S")
    suffix = uuid.uuid4().hex[:6].upper()
    return f"{prefix}-{timestamp}-{suffix}"


def generate_chart_code() -> str:
    return _generate_reference("COA")


def generate_entry_no() -> str:
    return _generate_reference("JE")


def generate_journal_group_id() -> str:
    return _generate_reference("JG")


def generate_voucher_no() -> str:
    return _generate_reference("EXP")


def generate_movement_no() -> str:
    return _generate_reference("MOV")


def generate_employee_code() -> str:
    return _generate_reference("EMP")


def generate_asset_code() -> str:
    return _generate_reference("AST")


def generate_depreciation_run_code() -> str:
    return _generate_reference("DEPR")


def generate_vendor_settlement_no() -> str:
    return _generate_reference("VSET")


def generate_legacy_receivable_collection_no() -> str:
    return _generate_reference("LRC")


def generate_leave_request_no() -> str:
    return _generate_reference("LREQ")


def generate_expense_claim_no() -> str:
    return _generate_reference("ECL")


def _transition_allowed(previous_status: str | None, next_status: str | None, allowed: set[tuple[str, str]]) -> bool:
    return (previous_status or "", next_status or "") in allowed


def _document_type_for_series_code(series_code: str) -> str:
    cleaned = (series_code or "").strip().upper()
    return {
        "DIRSALE": "DIRECT_SALE",
        "DIRECT_SALE": "DIRECT_SALE",
        "BILL_INV": "TAX_INVOICE",
        "DIRECT_SALE_INVOICE": "TAX_INVOICE",
        "BILL_RCT": "DIRECT_SALE_RECEIPT",
        "EMI_RECEIPT": "EMI_RECEIPT",
        "BILL_CN": "CREDIT_NOTE",
        "GST_CN": "CREDIT_NOTE",
        "BILL_DN": "DEBIT_NOTE",
        "GST_DN": "DEBIT_NOTE",
        "JOURNAL": "JOURNAL_ENTRY",
    }.get(cleaned, cleaned[:40])


def _is_cash_in_hand_chart(chart: "ChartOfAccount" | None) -> bool:
    if chart is None:
        return False
    if (chart.system_code or "").strip().upper() in {
        DEFAULT_CASH_IN_HAND_SYSTEM_CODE,
        CANONICAL_CASH_IN_HAND_SYSTEM_CODE,
    }:
        return True
    return (chart.name or "").strip().lower() == "cash in hand"


def _chart_by_system_codes(*, system_codes: tuple[str, ...]) -> "ChartOfAccount | None":
    normalized = [code.strip().upper() for code in system_codes if (code or "").strip()]
    if not normalized:
        return None
    return ChartOfAccount.objects.filter(system_code__in=normalized, is_active=True).order_by("id").first()


def _immutable_status_guard(
    instance,
    *,
    immutable_statuses: set[str],
    allowed_transitions: set[tuple[str, str]] | None = None,
    status_field: str = "status",
    label: str = "record",
):
    if not instance.pk:
        return

    existing = instance.__class__.objects.filter(pk=instance.pk).only(status_field).first()
    if existing is None:
        return

    previous_status = getattr(existing, status_field, None)
    next_status = getattr(instance, status_field, None)
    if previous_status not in immutable_statuses:
        return

    allowed = allowed_transitions or set()
    if _transition_allowed(previous_status, next_status, allowed):
        return

    raise ValidationError(
        {status_field: f"{label.capitalize()} is immutable once it reaches {previous_status}."}
    )


def _posted_reference_guard(instance, *, label: str):
    if not instance.pk:
        return

    journal_field = None
    for candidate in ("posted_journal_entry_id", "journal_entry_id"):
        try:
            instance._meta.get_field(candidate.removesuffix("_id"))
            journal_field = candidate
            break
        except FieldDoesNotExist:
            continue
    if journal_field is None:
        return

    existing = instance.__class__.objects.filter(pk=instance.pk).only(journal_field).first()
    if existing is None or not getattr(existing, journal_field, None):
        return

    raise ValidationError({journal_field.removesuffix("_id"): f"{label.capitalize()} is immutable once posted."})


class AccountingTimeStampedModel(models.Model):
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class ChartOfAccountType(models.TextChoices):
    ASSET = "ASSET", "Asset"
    LIABILITY = "LIABILITY", "Liability"
    EQUITY = "EQUITY", "Equity"
    INCOME = "INCOME", "Income"
    EXPENSE = "EXPENSE", "Expense"


class FinanceAccountKind(models.TextChoices):
    CASH = "CASH", "Cash"
    BANK = "BANK", "Bank"
    UPI = "UPI", "UPI"


class FinanceAccountMappingPurpose(models.TextChoices):
    CASH_COLLECTION = "CASH_COLLECTION", "Cash Collection"
    UPI_COLLECTION = "UPI_COLLECTION", "UPI Collection"
    BANK_COLLECTION = "BANK_COLLECTION", "Bank Collection"
    PAYMENT_GATEWAY_COLLECTION = "PAYMENT_GATEWAY_COLLECTION", "Payment Gateway Settlement Collection"
    CUSTOMER_RECEIVABLE = "CUSTOMER_RECEIVABLE", "Customer Receivable"
    SECURITY_DEPOSIT_LIABILITY = "SECURITY_DEPOSIT_LIABILITY", "Security Deposit Liability"
    CUSTOMER_ADVANCE_UNEARNED_REVENUE = "CUSTOMER_ADVANCE_UNEARNED_REVENUE", "Customer Advance / Unearned Revenue"
    EMI_INCOME = "EMI_INCOME", "Advance EMI Income"
    RENT_INCOME = "RENT_INCOME", "Rent Income"
    LEASE_INCOME = "LEASE_INCOME", "Lease Income"
    DIRECT_SALE_INCOME = "DIRECT_SALE_INCOME", "Direct Sale Income"
    WHOLESALE_INCOME = "WHOLESALE_INCOME", "Wholesale / B2B Sales Income"
    DELIVERY_CHARGES_INCOME = "DELIVERY_CHARGES_INCOME", "Delivery Charges Income"
    WAIVER_LOSS = "WAIVER_LOSS", "Waiver/Loss"
    COMMISSION_PAYABLE = "COMMISSION_PAYABLE", "Commission Payable"
    COMMISSION_EXPENSE = "COMMISSION_EXPENSE", "Commission Expense"
    DAMAGE_RECOVERY = "DAMAGE_RECOVERY", "Damage Recovery"
    DELIVERY_EXPENSE = "DELIVERY_EXPENSE", "Delivery Expense"
    SALARY_EXPENSE = "SALARY_EXPENSE", "Salary Expense"
    INVENTORY_ASSET = "INVENTORY_ASSET", "Inventory Asset"
    # Goods physically out on rent/lease. Still the company's asset — only
    # reclassified out of inventory while on hire, never expensed as COGS.
    RENTAL_ASSET_IN_SERVICE = "RENTAL_ASSET_IN_SERVICE", "Rental Assets In Service (On Hire)"
    ADVANCE_FORFEITURE_INCOME = "ADVANCE_FORFEITURE_INCOME", "Advance Forfeiture Income"
    BAD_DEBT_EXPENSE = "BAD_DEBT_EXPENSE", "Bad Debt Written Off"


class JournalEntryType(models.TextChoices):
    MANUAL = "MANUAL", "Manual"
    EXPENSE = "EXPENSE", "Expense"
    SALARY = "SALARY", "Salary"
    MONEY_MOVEMENT = "MONEY_MOVEMENT", "Money Movement"
    SYSTEM_BRIDGE = "SYSTEM_BRIDGE", "System Bridge"


class JournalEntryStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"
    VOID = "VOID", "Void"


class ExpenseVoucherStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class ExpenseType(models.TextChoices):
    ONE_TIME = "ONE_TIME", "One-Time / Ad-hoc"
    MONTHLY_RECURRING = "MONTHLY_RECURRING", "Monthly Recurring"


class RecurringExpenseFrequency(models.TextChoices):
    MONTHLY = "MONTHLY", "Monthly"
    QUARTERLY = "QUARTERLY", "Quarterly"
    ANNUAL = "ANNUAL", "Annual"


class SalarySheetStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    PAID_PARTIAL = "PAID_PARTIAL", "Paid Partial"
    PAID = "PAID", "Paid"


class PayrollPeriodStatus(models.TextChoices):
    OPEN = "OPEN", "Open"
    CLOSED = "CLOSED", "Closed"


class AccountingPeriodStatus(models.TextChoices):
    OPEN = "OPEN", "Open"
    LOCKED = "LOCKED", "Locked"
    CLOSED = "CLOSED", "Closed"


class DocumentSequenceResetPolicy(models.TextChoices):
    NEVER = "NEVER", "Never"
    YEARLY = "YEARLY", "Yearly"
    MONTHLY = "MONTHLY", "Monthly"


class AttendanceStatus(models.TextChoices):
    PRESENT = "PRESENT", "Present"
    HALF_DAY = "HALF_DAY", "Half Day"
    ABSENT = "ABSENT", "Absent"
    LEAVE = "LEAVE", "Leave"


class EmploymentType(models.TextChoices):
    PERMANENT_MONTHLY = "PERMANENT_MONTHLY", "Permanent Monthly Staff"
    TEMPORARY = "TEMPORARY", "Temporary Staff"
    DAILY_WAGE = "DAILY_WAGE", "Daily Wage Worker"
    HOURLY = "HOURLY", "Hourly Worker"
    PIECE_RATE = "PIECE_RATE", "Piece-rate Worker"
    MANUFACTURING = "MANUFACTURING", "Manufacturing Worker"
    SERVICE = "SERVICE", "Service Worker"


class EmployeeStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    ACTIVE = "ACTIVE", "Active"
    INACTIVE = "INACTIVE", "Inactive"


class StaffPaymentMode(models.TextChoices):
    CASH = "CASH", "Cash"
    BANK = "BANK", "Bank"
    UPI = "UPI", "UPI"


class EmployeeDocumentType(models.TextChoices):
    ID_PROOF = "ID_PROOF", "ID Proof"
    ADDRESS_PROOF = "ADDRESS_PROOF", "Address Proof"
    SALARY_AGREEMENT = "SALARY_AGREEMENT", "Salary Agreement"
    APPOINTMENT_LETTER = "APPOINTMENT_LETTER", "Appointment Letter"
    OTHER = "OTHER", "Other"


class EmployeeDocumentStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    INACTIVE = "INACTIVE", "Inactive"


class CompensationComponentType(models.TextChoices):
    EARNING = "EARNING", "Earning"
    DEDUCTION = "DEDUCTION", "Deduction"


class LeaveRequestStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    REJECTED = "REJECTED", "Rejected"
    CANCELLED = "CANCELLED", "Cancelled"


class ExpenseClaimStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    PAID_PARTIAL = "PAID_PARTIAL", "Paid Partial"
    PAID = "PAID", "Paid"
    REJECTED = "REJECTED", "Rejected"
    CANCELLED = "CANCELLED", "Cancelled"


class SalaryLineSourceType(models.TextChoices):
    BASE_SALARY = "BASE_SALARY", "Base Salary"
    COMPONENT = "COMPONENT", "Component"
    OVERTIME = "OVERTIME", "Overtime"
    LEAVE_DEDUCTION = "LEAVE_DEDUCTION", "Leave Deduction"
    STAFF_ADVANCE_DEDUCTION = "STAFF_ADVANCE_DEDUCTION", "Staff Advance Deduction"
    PRODUCTION_WAGE = "PRODUCTION_WAGE", "Production Wage"
    MAINTENANCE_WAGE = "MAINTENANCE_WAGE", "Maintenance / Workshop Wage"
    MANUAL = "MANUAL", "Manual"


class MoneyMovementStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class AssetDepreciationMethod(models.TextChoices):
    SLM = "SLM", "Straight Line"
    WDM = "WDM", "Written Down"


class AssetStatus(models.TextChoices):
    ACTIVE = "ACTIVE", "Active"
    DISPOSED = "DISPOSED", "Disposed"


class DepreciationRunStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    RUNNING = "RUNNING", "Running"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class VendorSettlementStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class TaxDocumentStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    POSTED = "POSTED", "Posted"
    CANCELLED = "CANCELLED", "Cancelled"


class SupplyKind(models.TextChoices):
    INTRA = "INTRA", "Intra State"
    INTER = "INTER", "Inter State"


class ExportPackType(models.TextChoices):
    ITR_HANDOFF = "ITR_HANDOFF", "ITR Handoff"
    GST_HANDOFF = "GST_HANDOFF", "GST Handoff"


class ExportPackStatus(models.TextChoices):
    QUEUED = "QUEUED", "Queued"
    RUNNING = "RUNNING", "Running"
    DONE = "DONE", "Done"
    FAILED = "FAILED", "Failed"


class BusinessTaxRegistrationMode(models.TextChoices):
    GST_UNREGISTERED = "GST_UNREGISTERED", "GST Unregistered"
    GST_REGULAR = "GST_REGULAR", "GST Regular"
    GST_COMPOSITION = "GST_COMPOSITION", "GST Composition"


class TaxReadinessCategory(models.TextChoices):
    GOODS = "GOODS", "Goods"
    SERVICE = "SERVICE", "Service"
    MIXED = "MIXED", "Mixed"


class TaxPartyType(models.TextChoices):
    CUSTOMER = "CUSTOMER", "Customer"
    SUPPLIER = "SUPPLIER", "Supplier"
    PARTNER = "PARTNER", "Partner"
    VENDOR = "VENDOR", "Vendor"


class PartyTaxType(models.TextChoices):
    UNREGISTERED = "UNREGISTERED", "Unregistered"
    REGISTERED = "REGISTERED", "Registered"
    COMPOSITION = "COMPOSITION", "Composition"


class BusinessTaxProfile(AccountingTimeStampedModel):
    mode = models.CharField(
        max_length=32,
        choices=BusinessTaxRegistrationMode.choices,
        default=BusinessTaxRegistrationMode.GST_UNREGISTERED,
        db_index=True,
    )
    legal_name = models.CharField(max_length=180, blank=True, default="")
    gstin = models.CharField(max_length=20, blank=True, default="", db_index=True)
    pan = models.CharField(max_length=20, blank=True, default="")
    state_code = models.CharField(max_length=5, blank=True, default="")
    state_name = models.CharField(max_length=120, blank=True, default="")
    effective_from = models.DateField(default=timezone.localdate, db_index=True)
    effective_to = models.DateField(null=True, blank=True, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_business_tax_profiles"
        ordering = ["-effective_from", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["is_active"],
                condition=Q(is_active=True),
                name="uq_single_active_business_tax_profile",
            ),
        ]
        indexes = [
            models.Index(fields=["mode", "is_active"]),
            models.Index(fields=["effective_from", "effective_to"]),
        ]

    def clean(self):
        errors = {}
        mode = (self.mode or "").strip().upper()
        gstin = (self.gstin or "").strip().upper()
        if mode in {
            BusinessTaxRegistrationMode.GST_REGULAR,
            BusinessTaxRegistrationMode.GST_COMPOSITION,
        } and not gstin:
            errors["gstin"] = "GSTIN is required for GST registered modes."
        if self.effective_to and self.effective_from and self.effective_to < self.effective_from:
            errors["effective_to"] = "effective_to cannot be before effective_from."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.mode = (self.mode or BusinessTaxRegistrationMode.GST_UNREGISTERED).strip().upper()
        self.legal_name = (self.legal_name or "").strip()
        self.gstin = (self.gstin or "").strip().upper()
        self.pan = (self.pan or "").strip().upper()
        self.state_code = (self.state_code or "").strip().upper()
        self.state_name = (self.state_name or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ProductTaxProfile(AccountingTimeStampedModel):
    product = models.ForeignKey(
        "products_core.Product",
        on_delete=models.PROTECT,
        related_name="tax_profiles",
    )
    hsn_code = models.CharField(max_length=40, blank=True, default="")
    tax_category = models.CharField(
        max_length=20,
        choices=TaxReadinessCategory.choices,
        default=TaxReadinessCategory.GOODS,
        db_index=True,
    )
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=MONEY_ZERO)
    effective_from = models.DateField(default=timezone.localdate, db_index=True)
    effective_to = models.DateField(null=True, blank=True, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_product_tax_profiles"
        ordering = ["product_id", "-effective_from", "-id"]
        indexes = [
            models.Index(fields=["product", "is_active"]),
            models.Index(fields=["effective_from", "effective_to"]),
        ]

    def clean(self):
        errors = {}
        if self.effective_to and self.effective_from and self.effective_to < self.effective_from:
            errors["effective_to"] = "effective_to cannot be before effective_from."
        if self.gst_rate is not None and self.gst_rate < MONEY_ZERO:
            errors["gst_rate"] = "gst_rate cannot be negative."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.hsn_code = (self.hsn_code or "").strip().upper()
        self.tax_category = (self.tax_category or TaxReadinessCategory.GOODS).strip().upper()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class PartyTaxProfile(AccountingTimeStampedModel):
    party_type = models.CharField(
        max_length=20,
        choices=TaxPartyType.choices,
        db_index=True,
    )
    party_id = models.PositiveIntegerField(db_index=True)
    tax_type = models.CharField(
        max_length=20,
        choices=PartyTaxType.choices,
        default=PartyTaxType.UNREGISTERED,
        db_index=True,
    )
    legal_name = models.CharField(max_length=180, blank=True, default="")
    gstin = models.CharField(max_length=20, blank=True, default="", db_index=True)
    pan = models.CharField(max_length=20, blank=True, default="")
    state_code = models.CharField(max_length=5, blank=True, default="")
    state_name = models.CharField(max_length=120, blank=True, default="")
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_party_tax_profiles"
        ordering = ["party_type", "party_id", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["party_type", "party_id"],
                condition=Q(is_active=True),
                name="uq_active_party_tax_profile",
            ),
        ]
        indexes = [
            models.Index(fields=["party_type", "party_id", "is_active"]),
            models.Index(fields=["tax_type", "is_active"]),
        ]

    def clean(self):
        errors = {}
        if self.party_id <= 0:
            errors["party_id"] = "party_id must be a positive integer."
        if self.tax_type in {PartyTaxType.REGISTERED, PartyTaxType.COMPOSITION} and not (self.gstin or "").strip():
            errors["gstin"] = "GSTIN is required for registered/composition parties."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.party_type = (self.party_type or "").strip().upper()
        self.tax_type = (self.tax_type or PartyTaxType.UNREGISTERED).strip().upper()
        self.legal_name = (self.legal_name or "").strip()
        self.gstin = (self.gstin or "").strip().upper()
        self.pan = (self.pan or "").strip().upper()
        self.state_code = (self.state_code or "").strip().upper()
        self.state_name = (self.state_name or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ComplianceAlertThreshold(AccountingTimeStampedModel):
    key = models.CharField(max_length=60, unique=True, db_index=True)
    label = models.CharField(max_length=120)
    threshold_amount = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_compliance_alert_thresholds"
        ordering = ["key", "id"]
        indexes = [
            models.Index(fields=["is_active", "key"]),
        ]

    def save(self, *args, **kwargs):
        self.key = (self.key or "").strip().upper()
        self.label = (self.label or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class FinancialYear(AccountingTimeStampedModel):
    code = models.CharField(max_length=20, unique=True, db_index=True)
    name = models.CharField(max_length=120)
    start_date = models.DateField()
    end_date = models.DateField()
    is_active = models.BooleanField(default=False, db_index=True)
    activated_at = models.DateTimeField(null=True, blank=True, db_index=True)
    activated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="activated_financial_years",
    )
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_financial_years"
        ordering = ["-start_date", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["is_active"],
                condition=Q(is_active=True),
                name="accounting_financial_year_single_active",
            ),
            models.CheckConstraint(
                condition=Q(end_date__gte=models.F("start_date")),
                name="accounting_financial_year_end_after_start",
            ),
        ]

    def clean(self):
        errors = {}
        if not (self.code or "").strip():
            errors["code"] = "Financial year code is required."
        if not (self.name or "").strip():
            errors["name"] = "Financial year name is required."
        if self.start_date and self.end_date and self.end_date < self.start_date:
            errors["end_date"] = "End date cannot be earlier than start date."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)
        from accounting.services.period_service import invalidate_period_memo
        invalidate_period_memo()

    def __str__(self):
        return f"{self.code} ({self.start_date} - {self.end_date})"


class AccountingPeriod(AccountingTimeStampedModel):
    code = models.CharField(max_length=30, unique=True, db_index=True)
    label = models.CharField(max_length=80)
    start_date = models.DateField(db_index=True)
    end_date = models.DateField(db_index=True)
    financial_year = models.ForeignKey(
        FinancialYear,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="periods",
    )
    name = models.CharField(max_length=80, blank=True, default="")
    status = models.CharField(
        max_length=20,
        choices=AccountingPeriodStatus.choices,
        default=AccountingPeriodStatus.OPEN,
        db_index=True,
    )
    is_locked = models.BooleanField(default=False, db_index=True)
    locked_at = models.DateTimeField(null=True, blank=True, db_index=True)
    locked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="locked_accounting_periods",
    )
    lock_reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_periods"
        ordering = ["start_date", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["start_date", "end_date"],
                name="accounting_period_unique_date_range",
            ),
            models.CheckConstraint(
                condition=Q(end_date__gte=models.F("start_date")),
                name="accounting_period_end_after_start",
            ),
        ]
        indexes = [
            models.Index(fields=["is_locked", "start_date", "end_date"]),
        ]

    def clean(self):
        errors = {}
        if not (self.code or "").strip():
            errors["code"] = "Accounting period code is required."
        if not ((self.name or "").strip() or (self.label or "").strip()):
            errors["name"] = "Accounting period name or label is required."
        if self.start_date and self.end_date and self.end_date < self.start_date:
            errors["end_date"] = "End date cannot be earlier than start date."
        if self.financial_year_id and self.start_date and self.end_date:
            if self.start_date < self.financial_year.start_date or self.end_date > self.financial_year.end_date:
                errors["financial_year"] = "Accounting period dates must be inside the linked financial year."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.label = (self.label or "").strip()
        if not self.name:
            self.name = self.label or self.code
        if not self.label:
            self.label = self.name or self.code
        self.status = (self.status or AccountingPeriodStatus.OPEN).strip().upper()
        if self.is_locked and self.status == AccountingPeriodStatus.OPEN:
            self.status = AccountingPeriodStatus.LOCKED
        if self.status in {AccountingPeriodStatus.LOCKED, AccountingPeriodStatus.CLOSED}:
            self.is_locked = True
        self.lock_reason = (self.lock_reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)
        from accounting.services.period_service import invalidate_period_memo
        invalidate_period_memo()

    def __str__(self):
        return f"{self.code} ({self.start_date} - {self.end_date})"


class PostingLock(AccountingTimeStampedModel):
    lock_date = models.DateField(unique=True, db_index=True)
    reason = models.TextField(blank=True, default="")
    locked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="accounting_posting_locks",
    )
    locked_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        db_table = "accounting_posting_locks"
        ordering = ["-lock_date", "-id"]

    def save(self, *args, **kwargs):
        self.reason = (self.reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"Posting lock {self.lock_date}"


class DocumentSequence(AccountingTimeStampedModel):
    series_code = models.CharField(max_length=30, db_index=True)
    document_type = models.CharField(max_length=40, blank=True, default="", db_index=True)
    financial_year = models.CharField(max_length=9, db_index=True)
    financial_year_ref = models.ForeignKey(
        FinancialYear,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="document_sequences",
    )
    prefix = models.CharField(max_length=20, blank=True, default="")
    suffix = models.CharField(max_length=40, blank=True, default="")
    pattern = models.CharField(max_length=120, blank=True, default="")
    reset_policy = models.CharField(
        max_length=20,
        choices=DocumentSequenceResetPolicy.choices,
        default=DocumentSequenceResetPolicy.YEARLY,
        db_index=True,
    )
    next_number = models.PositiveIntegerField(default=1)
    padding = models.PositiveSmallIntegerField(default=5)
    last_issued_at = models.DateTimeField(null=True, blank=True, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)
    is_system_seeded = models.BooleanField(default=False)

    class Meta:
        db_table = "accounting_document_sequences"
        ordering = ["document_type", "series_code", "financial_year", "id"]
        indexes = [
            models.Index(fields=["financial_year", "is_active"]),
            models.Index(fields=["document_type", "financial_year", "is_active"]),
            models.Index(fields=["financial_year_ref", "is_active"]),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["document_type", "financial_year"],
                condition=Q(is_active=True) & ~Q(document_type=""),
                name="accounting_document_sequence_active_type_fy",
            ),
        ]

    def save(self, *args, **kwargs):
        self.series_code = (self.series_code or "").strip().upper()
        self.document_type = (self.document_type or "").strip().upper() or _document_type_for_series_code(self.series_code)
        self.financial_year = (self.financial_year or "").strip()
        self.prefix = (self.prefix or "").strip()
        self.suffix = (self.suffix or "").strip()
        self.pattern = (self.pattern or "").strip()
        self.reset_policy = (self.reset_policy or DocumentSequenceResetPolicy.YEARLY).strip().upper()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.series_code} {self.financial_year}"


class ChartOfAccount(AccountingTimeStampedModel):
    code = models.CharField(
        max_length=30,
        unique=True,
        db_index=True,
        default=generate_chart_code,
    )
    name = models.CharField(max_length=120)
    account_type = models.CharField(
        max_length=20,
        choices=ChartOfAccountType.choices,
        db_index=True,
    )
    parent = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="children",
    )
    is_active = models.BooleanField(default=True, db_index=True)
    allow_manual_posting = models.BooleanField(default=True)
    system_code = models.CharField(
        max_length=50,
        unique=True,
        null=True,
        blank=True,
        db_index=True,
    )
    is_legacy = models.BooleanField(default=False, db_index=True)
    legacy_reason = models.CharField(max_length=255, blank=True, default="")
    superseded_by = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="legacy_accounts",
    )
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_chart_of_accounts"
        ordering = ["code", "id"]
        indexes = [
            models.Index(fields=["account_type", "is_active"]),
            models.Index(fields=["parent"]),
        ]

    def clean(self):
        errors = {}
        if self.parent_id and self.parent_id == self.id:
            errors["parent"] = "Account parent cannot reference itself."
        if self.superseded_by_id and self.superseded_by_id == self.id:
            errors["superseded_by"] = "An account cannot supersede itself."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.system_code = (
            (self.system_code or "").strip().upper() or None
        )
        self.legacy_reason = (self.legacy_reason or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} - {self.name}"


class FinanceAccount(AccountingTimeStampedModel):
    name = models.CharField(max_length=120)
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="finance_accounts",
    )
    kind = models.CharField(
        max_length=10,
        choices=FinanceAccountKind.choices,
        db_index=True,
    )
    chart_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="finance_accounts",
    )
    opening_balance = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    # Locked after the first opening balance journal is posted — prevents duplicate journal injection.
    opening_balance_locked = models.BooleanField(default=False, db_index=True)
    opening_balance_set_at = models.DateTimeField(null=True, blank=True)
    # Settlement desks (cash/bank/UPI/gateway) use True; ledger-profile anchor rows use False.
    is_real_settlement_account = models.BooleanField(default=True, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)
    bank_last4 = models.CharField(max_length=4, blank=True, default="")
    upi_handle = models.CharField(max_length=255, blank=True, default="")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_finance_accounts"
        ordering = ["name", "id"]
        indexes = [
            models.Index(fields=["kind", "is_active"]),
            models.Index(fields=["branch", "kind", "is_active"]),
        ]

    def clean(self):
        errors = {}
        if self.chart_account_id and self.chart_account.account_type != ChartOfAccountType.ASSET:
            errors["chart_account"] = "Finance accounts must map to ASSET chart accounts."
        if self.chart_account_id:
            kind = (self.kind or "").strip().upper()
            bank_chart = _chart_by_system_codes(
                system_codes=(DEFAULT_BANK_ACCOUNT_SYSTEM_CODE, CANONICAL_BANK_ACCOUNT_SYSTEM_CODE)
            )
            upi_chart = _chart_by_system_codes(
                system_codes=(DEFAULT_UPI_GATEWAY_SYSTEM_CODE, CANONICAL_UPI_GATEWAY_SYSTEM_CODE)
            )
            if kind == FinanceAccountKind.BANK and _is_cash_in_hand_chart(self.chart_account):
                if bank_chart and self.chart_account_id != bank_chart.pk:
                    errors["chart_account"] = (
                        "Bank finance accounts cannot use Cash in Hand as primary chart account "
                        "when a Bank Account chart exists."
                    )
            if kind == FinanceAccountKind.UPI and _is_cash_in_hand_chart(self.chart_account):
                if upi_chart and self.chart_account_id != upi_chart.pk:
                    errors["chart_account"] = (
                        "UPI finance accounts cannot use Cash in Hand as primary chart account "
                        "when a UPI/Payment Gateway chart exists."
                    )
        if self.bank_last4 and len(self.bank_last4) != 4:
            errors["bank_last4"] = "bank_last4 must contain exactly 4 characters."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.name = (self.name or "").strip()
        self.bank_last4 = (self.bank_last4 or "").strip()
        self.upi_handle = (self.upi_handle or "").strip()
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.name


class FinanceAccountCoaMapping(AccountingTimeStampedModel):
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        related_name="coa_mappings",
    )
    chart_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="finance_account_mappings",
    )
    purpose = models.CharField(
        max_length=50,
        choices=FinanceAccountMappingPurpose.choices,
        db_index=True,
    )
    is_default = models.BooleanField(default=False, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_finance_coa_mappings",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="updated_finance_coa_mappings",
    )
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_finance_account_coa_mappings"
        ordering = ["purpose", "-is_default", "-is_active", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["finance_account", "purpose"],
                condition=Q(is_active=True),
                name="uq_active_finance_account_purpose_mapping",
            ),
            models.UniqueConstraint(
                fields=["purpose"],
                condition=Q(is_default=True, is_active=True),
                name="uq_default_mapping_per_purpose",
            ),
        ]
        indexes = [
            models.Index(fields=["purpose", "is_active"]),
            models.Index(fields=["is_default", "is_active"]),
        ]

    def clean(self):
        errors = {}
        account_type = self.chart_account.account_type if self.chart_account_id else None
        if self.purpose in {
            FinanceAccountMappingPurpose.CASH_COLLECTION,
            FinanceAccountMappingPurpose.UPI_COLLECTION,
            FinanceAccountMappingPurpose.BANK_COLLECTION,
            FinanceAccountMappingPurpose.PAYMENT_GATEWAY_COLLECTION,
            FinanceAccountMappingPurpose.CUSTOMER_RECEIVABLE,
            FinanceAccountMappingPurpose.INVENTORY_ASSET,
            FinanceAccountMappingPurpose.RENTAL_ASSET_IN_SERVICE,
        } and account_type != ChartOfAccountType.ASSET:
            errors["chart_account"] = "This purpose must map to an ASSET chart account."
        if self.purpose in {
            FinanceAccountMappingPurpose.SECURITY_DEPOSIT_LIABILITY,
            FinanceAccountMappingPurpose.COMMISSION_PAYABLE,
            FinanceAccountMappingPurpose.CUSTOMER_ADVANCE_UNEARNED_REVENUE,
        } and account_type != ChartOfAccountType.LIABILITY:
            errors["chart_account"] = "This purpose must map to a LIABILITY chart account."
        if self.purpose in {
            FinanceAccountMappingPurpose.EMI_INCOME,
            FinanceAccountMappingPurpose.RENT_INCOME,
            FinanceAccountMappingPurpose.LEASE_INCOME,
            FinanceAccountMappingPurpose.DIRECT_SALE_INCOME,
            FinanceAccountMappingPurpose.WHOLESALE_INCOME,
            FinanceAccountMappingPurpose.DAMAGE_RECOVERY,
            FinanceAccountMappingPurpose.DELIVERY_CHARGES_INCOME,
        } and account_type != ChartOfAccountType.INCOME:
            errors["chart_account"] = "This purpose must map to an INCOME chart account."
        if self.purpose in {
            FinanceAccountMappingPurpose.COMMISSION_EXPENSE,
            FinanceAccountMappingPurpose.DELIVERY_EXPENSE,
            FinanceAccountMappingPurpose.SALARY_EXPENSE,
        } and account_type != ChartOfAccountType.EXPENSE:
            errors["chart_account"] = "This purpose must map to an EXPENSE chart account."
        if self.purpose == FinanceAccountMappingPurpose.WAIVER_LOSS and account_type != ChartOfAccountType.EXPENSE:
            errors["chart_account"] = "Waiver/Loss must map to an EXPENSE chart account."
        if self.finance_account_id and self.chart_account_id:
            finance_kind = (self.finance_account.kind or "").strip().upper()
            if finance_kind == FinanceAccountKind.CASH and self.chart_account.account_type in {
                ChartOfAccountType.INCOME,
                ChartOfAccountType.LIABILITY,
                ChartOfAccountType.EXPENSE,
            }:
                errors["chart_account"] = (
                    "CASH finance accounts cannot map to INCOME/LIABILITY/EXPENSE chart accounts."
                )
            bank_chart = _chart_by_system_codes(
                system_codes=(DEFAULT_BANK_ACCOUNT_SYSTEM_CODE, CANONICAL_BANK_ACCOUNT_SYSTEM_CODE)
            )
            upi_chart = _chart_by_system_codes(
                system_codes=(DEFAULT_UPI_GATEWAY_SYSTEM_CODE, CANONICAL_UPI_GATEWAY_SYSTEM_CODE)
            )
            if (
                self.purpose == FinanceAccountMappingPurpose.BANK_COLLECTION
                and _is_cash_in_hand_chart(self.chart_account)
                and bank_chart
                and self.chart_account_id != bank_chart.pk
            ):
                errors["chart_account"] = "BANK_COLLECTION must map to Bank Account when Bank Account chart exists."
            if (
                self.purpose == FinanceAccountMappingPurpose.UPI_COLLECTION
                and _is_cash_in_hand_chart(self.chart_account)
                and upi_chart
                and self.chart_account_id != upi_chart.pk
            ):
                errors["chart_account"] = "UPI_COLLECTION must map to UPI/Payment Gateway when that chart exists."
            if self.purpose in {
                FinanceAccountMappingPurpose.CASH_COLLECTION,
                FinanceAccountMappingPurpose.BANK_COLLECTION,
                FinanceAccountMappingPurpose.UPI_COLLECTION,
            }:
                is_system_only = not bool(self.finance_account.is_real_settlement_account)
                if is_system_only or (self.finance_account.name or "").strip().lower() == SYSTEM_LEDGER_POSTING_PROFILE_NAME:
                    errors["finance_account"] = (
                        "System-only finance accounts cannot be used for manual collection mappings."
                    )
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class AccountingPostingProfile(AccountingTimeStampedModel):
    """
    System-only posting profiles (non-settlement) mapped to canonical chart accounts.

    This is intentionally separate from FinanceAccount:
    - FinanceAccount represents real settlement instruments (cash/bank/UPI desks).
    - Posting profiles represent system accounting roles like CUSTOMER_RECEIVABLE, EMI_INCOME, etc.
    """

    key = models.CharField(max_length=80, unique=True, db_index=True)
    label = models.CharField(max_length=160)
    chart_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="posting_profiles",
    )
    is_system_only = models.BooleanField(default=True)
    is_active = models.BooleanField(default=True, db_index=True)
    description = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_posting_profiles"
        ordering = ["key", "id"]
        indexes = [
            models.Index(fields=["is_active", "is_system_only"]),
        ]

    def save(self, *args, **kwargs):
        self.key = (self.key or "").strip().upper()
        self.label = (self.label or "").strip()
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class RentLeaseAccountingAccountMapping(AccountingTimeStampedModel):
    """Configurable account map for live rent/lease finance sync events."""

    monthly_income_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="rent_lease_monthly_income_mappings",
    )
    deposit_liability_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="rent_lease_deposit_liability_mappings",
    )
    deposit_refund_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="rent_lease_deposit_refund_mappings",
    )
    damage_recovery_income_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="rent_lease_damage_recovery_mappings",
    )
    settlement_finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        related_name="rent_lease_account_mappings",
        null=True,
        blank=True,
    )
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_rent_lease_account_mappings"
        ordering = ["-is_active", "-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["is_active"],
                condition=Q(is_active=True),
                name="uq_single_active_rent_lease_account_mapping",
            ),
        ]

    def clean(self):
        errors = {}
        if self.monthly_income_account_id and self.monthly_income_account.account_type != ChartOfAccountType.INCOME:
            errors["monthly_income_account"] = "Monthly income account must be an INCOME chart account."
        if self.deposit_liability_account_id and self.deposit_liability_account.account_type != ChartOfAccountType.LIABILITY:
            errors["deposit_liability_account"] = "Deposit liability account must be a LIABILITY chart account."
        if self.deposit_refund_account_id and self.deposit_refund_account.account_type != ChartOfAccountType.ASSET:
            errors["deposit_refund_account"] = "Deposit refund account must be an ASSET chart account."
        if (
            self.damage_recovery_income_account_id
            and self.damage_recovery_income_account.account_type != ChartOfAccountType.INCOME
        ):
            errors["damage_recovery_income_account"] = "Damage recovery account must be an INCOME chart account."
        if self.settlement_finance_account_id:
            if not self.settlement_finance_account.is_active:
                errors["settlement_finance_account"] = "Settlement finance account must be active."
            elif (
                not self.settlement_finance_account.chart_account_id
                or not self.settlement_finance_account.chart_account.is_active
                or self.settlement_finance_account.chart_account.account_type != ChartOfAccountType.ASSET
            ):
                errors["settlement_finance_account"] = "Settlement finance account must map to an active ASSET chart account."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class RentLeasePostingBridgeConfig(AccountingTimeStampedModel):
    """Singleton approval switch for explicit rent/lease accounting bridge posting."""

    is_enabled = models.BooleanField(default=False, db_index=True)
    enabled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    enabled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="enabled_rent_lease_posting_bridge_configs",
    )
    disabled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    disabled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="disabled_rent_lease_posting_bridge_configs",
    )
    reason = models.TextField(blank=True, default="")
    last_readiness_snapshot = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "accounting_rent_lease_posting_bridge_config"
        ordering = ["id"]
        constraints = [
            models.CheckConstraint(
                condition=Q(id=1),
                name="ck_singleton_rent_lease_posting_bridge_config",
            ),
        ]

    def save(self, *args, **kwargs):
        self.pk = 1
        self.reason = (self.reason or "").strip()
        super().save(*args, **kwargs)


class JournalEntry(AccountingTimeStampedModel):
    entry_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_entry_no,
    )
    entry_date = models.DateField(db_index=True)
    entry_type = models.CharField(
        max_length=20,
        choices=JournalEntryType.choices,
        db_index=True,
    )
    status = models.CharField(
        max_length=10,
        choices=JournalEntryStatus.choices,
        default=JournalEntryStatus.DRAFT,
        db_index=True,
    )
    memo = models.TextField(blank=True, default="")
    source_model = models.CharField(max_length=100, null=True, blank=True, db_index=True)
    source_id = models.CharField(max_length=100, null=True, blank=True, db_index=True)
    voucher_type = models.CharField(max_length=50, null=True, blank=True, db_index=True)
    source_type = models.CharField(max_length=50, null=True, blank=True, db_index=True)
    source_reference = models.CharField(max_length=120, null=True, blank=True, db_index=True)
    financial_year = models.ForeignKey(
        FinancialYear,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="journal_entries",
    )
    accounting_period = models.ForeignKey(
        AccountingPeriod,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="journal_entries",
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_accounting_journals",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_accounting_journals",
    )
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    void_reason = models.TextField(blank=True, default="")
    journal_group = models.ForeignKey(
        "JournalEntryGroup",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="journal_entries",
        db_index=True,
    )

    class Meta:
        db_table = "accounting_journal_entries"
        ordering = ["-entry_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["entry_type", "status"]),
            models.Index(fields=["source_model", "source_id"]),
            models.Index(fields=["voucher_type", "source_type"]),
            models.Index(fields=["status", "entry_date"]),
            models.Index(fields=["financial_year", "status"]),
            models.Index(fields=["accounting_period", "status"]),
        ]

    def clean(self):
        errors = {}
        if self.status == JournalEntryStatus.POSTED and not self.posted_at:
            errors["posted_at"] = "Posted journal entries must include posted_at."
        if self.status == JournalEntryStatus.VOID and not self.void_reason.strip():
            errors["void_reason"] = "Void reason is required when voiding a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={JournalEntryStatus.POSTED, JournalEntryStatus.VOID},
            allowed_transitions={(JournalEntryStatus.POSTED, JournalEntryStatus.VOID)},
            label="journal entry",
        )
        self.entry_no = (self.entry_no or generate_entry_no()).strip().upper()
        self.memo = (self.memo or "").strip()
        self.source_model = (self.source_model or "").strip() or None
        self.source_id = (self.source_id or "").strip() or None
        self.voucher_type = (self.voucher_type or "").strip().upper() or None
        self.source_type = (self.source_type or "").strip().upper() or None
        self.source_reference = (self.source_reference or "").strip() or None
        self.void_reason = (self.void_reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.entry_no


class JournalEntryLine(AccountingTimeStampedModel):
    journal_entry = models.ForeignKey(
        JournalEntry,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    chart_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="journal_entry_lines",
    )
    description = models.CharField(max_length=255, blank=True, default="")
    debit_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    credit_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )

    class Meta:
        db_table = "accounting_journal_entry_lines"
        ordering = ["id"]
        indexes = [
            models.Index(fields=["chart_account", "id"]),
        ]
        constraints = [
            models.CheckConstraint(
                condition=Q(debit_amount__gte=MONEY_ZERO),
                name="accounting_line_debit_non_negative",
            ),
            models.CheckConstraint(
                condition=Q(credit_amount__gte=MONEY_ZERO),
                name="accounting_line_credit_non_negative",
            ),
            models.CheckConstraint(
                condition=(
                    (Q(debit_amount__gt=MONEY_ZERO) & Q(credit_amount=MONEY_ZERO))
                    | (Q(credit_amount__gt=MONEY_ZERO) & Q(debit_amount=MONEY_ZERO))
                ),
                name="accounting_line_exactly_one_side_positive",
            ),
        ]

    def clean(self):
        errors = {}
        debit_positive = (self.debit_amount or MONEY_ZERO) > MONEY_ZERO
        credit_positive = (self.credit_amount or MONEY_ZERO) > MONEY_ZERO

        if debit_positive == credit_positive:
            errors["debit_amount"] = "Exactly one of debit_amount or credit_amount must be greater than zero."
            errors["credit_amount"] = "Exactly one of debit_amount or credit_amount must be greater than zero."

        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        # Lines of a POSTED or VOID journal entry are immutable — all amendments
        # must go through a reversal journal issued via the service layer.
        if self.pk and self.journal_entry_id:
            parent_status = (
                JournalEntry.objects.filter(pk=self.journal_entry_id)
                .values_list("status", flat=True)
                .first()
            )
            if parent_status in {JournalEntryStatus.POSTED, JournalEntryStatus.VOID}:
                raise ValidationError(
                    "Journal entry lines are immutable once the parent entry is posted or void."
                )
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.journal_entry.entry_no} - {self.chart_account.code}"


class JournalEntryGroup(AccountingTimeStampedModel):
    journal_group_id = models.CharField(
        max_length=48,
        unique=True,
        db_index=True,
        default=generate_journal_group_id,
    )
    source_module = models.CharField(max_length=160, db_index=True)
    source_object_id = models.CharField(max_length=120, db_index=True)
    transaction_date = models.DateField(db_index=True)
    narration = models.TextField(blank=True, default="")
    total_debit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    total_credit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_balanced = models.BooleanField(default=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_journal_groups",
    )
    reversed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="reversed_journal_groups",
    )
    reversal_of = models.ForeignKey(
        "self",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="reversal_groups",
    )

    class Meta:
        db_table = "accounting_journal_entry_groups"
        ordering = ["-transaction_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["source_module", "source_object_id"]),
            models.Index(fields=["transaction_date", "is_balanced"]),
        ]

    def clean(self):
        errors = {}
        if not (self.source_module or "").strip():
            errors["source_module"] = "source_module is required."
        if not (self.source_object_id or "").strip():
            errors["source_object_id"] = "source_object_id is required."
        if self.total_debit != self.total_credit and self.is_balanced:
            errors["is_balanced"] = "is_balanced cannot be true when totals differ."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.journal_group_id = (self.journal_group_id or generate_journal_group_id()).strip().upper()
        self.source_module = (self.source_module or "").strip()
        self.source_object_id = (self.source_object_id or "").strip()
        self.narration = (self.narration or "").strip()
        self.is_balanced = self.total_debit == self.total_credit
        self.full_clean()
        super().save(*args, **kwargs)


class Vendor(AccountingTimeStampedModel):
    name = models.CharField(max_length=120)
    vendor_code = models.CharField(max_length=40, blank=True, default="", db_index=True)
    display_name = models.CharField(max_length=160, blank=True, default="")
    legal_name = models.CharField(max_length=180, blank=True, default="")
    phone = models.CharField(max_length=20, blank=True, default="")
    whatsapp = models.CharField(max_length=20, blank=True, default="")
    email = models.EmailField(blank=True, default="")
    address = models.TextField(blank=True, default="")
    gstin = models.CharField(max_length=20, null=True, blank=True, db_index=True)
    pan = models.CharField(max_length=20, blank=True, default="")
    state_code = models.CharField(max_length=5, null=True, blank=True)
    state_name = models.CharField(max_length=100, null=True, blank=True)
    contact_person = models.CharField(max_length=120, blank=True, default="")
    payment_terms = models.CharField(max_length=120, blank=True, default="")
    credit_period_days = models.PositiveIntegerField(default=0)
    quality_score = models.DecimalField(max_digits=5, decimal_places=2, default=MONEY_ZERO)
    delivery_score = models.DecimalField(max_digits=5, decimal_places=2, default=MONEY_ZERO)
    warranty_score = models.DecimalField(max_digits=5, decimal_places=2, default=MONEY_ZERO)
    price_score = models.DecimalField(max_digits=5, decimal_places=2, default=MONEY_ZERO)
    rating = models.DecimalField(max_digits=5, decimal_places=2, default=MONEY_ZERO)
    notes = models.TextField(blank=True, default="")
    profile_photo = models.ImageField(
        upload_to=vendor_photo_upload_to,
        null=True,
        blank=True,
    )
    signature = models.ImageField(
        upload_to=vendor_signature_upload_to,
        null=True,
        blank=True,
    )
    signature_updated_at = models.DateTimeField(null=True, blank=True)
    linked_user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="linked_vendors",
    )
    status = models.CharField(
        max_length=20,
        choices=[
            ("ACTIVE", "Active"),
            ("ON_HOLD", "On Hold"),
            ("BLOCKED", "Blocked"),
            ("ARCHIVED", "Archived"),
        ],
        default="ACTIVE",
        db_index=True,
    )
    is_active = models.BooleanField(default=True, db_index=True)
    categories = models.ManyToManyField("accounting.VendorCategory", blank=True, related_name="vendors")

    class Meta:
        db_table = "accounting_vendors"
        ordering = ["name", "id"]

    def save(self, *args, **kwargs):
        is_new = self.pk is None
        self.name = (self.name or "").strip()
        self.vendor_code = (self.vendor_code or "").strip().upper()
        self.display_name = (self.display_name or "").strip()
        self.legal_name = (self.legal_name or "").strip()
        self.phone = (self.phone or "").strip()
        self.whatsapp = (self.whatsapp or "").strip()
        self.address = (self.address or "").strip()
        self.gstin = (self.gstin or "").strip().upper() or None
        self.pan = (self.pan or "").strip().upper()
        self.state_code = (self.state_code or "").strip().upper() or None
        self.state_name = (self.state_name or "").strip() or None
        self.contact_person = (self.contact_person or "").strip()
        self.payment_terms = (self.payment_terms or "").strip()
        self.notes = (self.notes or "").strip()
        if not self.display_name:
            self.display_name = self.name
        if not self.vendor_code and not is_new:
            self.vendor_code = f"VND-{timezone.now().strftime('%Y%m%d')}-{self.pk:06d}"
            update_fields = kwargs.get("update_fields")
            if update_fields is not None:
                kwargs["update_fields"] = set(update_fields) | {"vendor_code"}
        self.is_active = self.status in {"ACTIVE", "ON_HOLD"} and bool(self.is_active)
        self.full_clean()
        super().save(*args, **kwargs)
        if not self.vendor_code:
            self.vendor_code = f"VND-{timezone.now().strftime('%Y%m%d')}-{self.pk:06d}"
            type(self).objects.filter(pk=self.pk).update(vendor_code=self.vendor_code)

    def __str__(self):
        return self.name


class VendorCategory(AccountingTimeStampedModel):
    name = models.CharField(max_length=120, unique=True, db_index=True)
    code = models.CharField(max_length=40, unique=True, db_index=True)
    description = models.TextField(blank=True, default="")
    parent = models.ForeignKey("self", on_delete=models.PROTECT, null=True, blank=True, related_name="children")
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "accounting_vendor_categories"
        ordering = ["name", "id"]

    def save(self, *args, **kwargs):
        self.name = (self.name or "").strip()
        self.code = (self.code or "").strip().upper()
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class VendorAddress(AccountingTimeStampedModel):
    vendor = models.ForeignKey(Vendor, on_delete=models.CASCADE, related_name="addresses")
    address_type = models.CharField(
        max_length=30,
        choices=[
            ("OFFICE", "Office"),
            ("MANUFACTURING_UNIT", "Manufacturing Unit"),
            ("WAREHOUSE", "Warehouse"),
            ("SERVICE_CENTER", "Service Center"),
        ],
        default="OFFICE",
        db_index=True,
    )
    address_line1 = models.CharField(max_length=255)
    address_line2 = models.CharField(max_length=255, blank=True, default="")
    city = models.CharField(max_length=100, blank=True, default="")
    district = models.CharField(max_length=100, blank=True, default="")
    state = models.CharField(max_length=100, blank=True, default="")
    pincode = models.CharField(max_length=20, blank=True, default="", db_index=True)
    latitude = models.DecimalField(max_digits=10, decimal_places=6, null=True, blank=True)
    longitude = models.DecimalField(max_digits=10, decimal_places=6, null=True, blank=True)
    is_primary = models.BooleanField(default=False, db_index=True)

    class Meta:
        db_table = "accounting_vendor_addresses"
        ordering = ["vendor_id", "-is_primary", "id"]


class VendorServiceArea(AccountingTimeStampedModel):
    vendor = models.ForeignKey(Vendor, on_delete=models.CASCADE, related_name="service_areas")
    state = models.CharField(max_length=100, blank=True, default="", db_index=True)
    district = models.CharField(max_length=100, blank=True, default="", db_index=True)
    city = models.CharField(max_length=100, blank=True, default="", db_index=True)
    pincode = models.CharField(max_length=20, blank=True, default="", db_index=True)
    radius_km = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "accounting_vendor_service_areas"
        ordering = ["vendor_id", "state", "district", "city", "id"]


class VendorProductSourceOrigin(models.TextChoices):
    MANUAL = "MANUAL", "Manual"
    AUTO_PURCHASE = "AUTO_PURCHASE", "Auto from Purchases"
    RFQ_QUOTE = "RFQ_QUOTE", "RFQ / Quote"


class VendorProduct(AccountingTimeStampedModel):
    vendor = models.ForeignKey(Vendor, on_delete=models.CASCADE, related_name="products")
    internal_product = models.ForeignKey("products_core.Product", on_delete=models.SET_NULL, null=True, blank=True, related_name="vendor_products")
    vendor_sku = models.CharField(max_length=80, blank=True, default="", db_index=True)
    product_name = models.CharField(max_length=180)
    category_text = models.CharField(max_length=120, blank=True, default="", db_index=True)
    subcategory_text = models.CharField(max_length=120, blank=True, default="", db_index=True)
    item_type_snapshot = models.CharField(max_length=20, blank=True, default="", db_index=True)
    material = models.CharField(max_length=120, blank=True, default="")
    size_description = models.CharField(max_length=160, blank=True, default="")
    warranty_months = models.PositiveIntegerField(default=0)
    base_quote_price = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    min_order_qty = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal("1.000"))
    lead_time_days = models.PositiveIntegerField(default=0)
    active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")
    source_origin = models.CharField(
        max_length=24,
        choices=VendorProductSourceOrigin.choices,
        default=VendorProductSourceOrigin.MANUAL,
        db_index=True,
    )
    purchase_count = models.PositiveIntegerField(default=0, db_index=True)
    total_purchased_qty = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0.000"))
    total_purchased_amount = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    last_unit_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    avg_unit_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    min_unit_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    max_unit_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    first_purchased_at = models.DateField(null=True, blank=True)
    last_purchased_at = models.DateField(null=True, blank=True, db_index=True)
    last_purchase_reference = models.CharField(max_length=80, blank=True, default="")
    is_repeat_purchase = models.BooleanField(default=False, db_index=True)

    class Meta:
        db_table = "accounting_vendor_products"
        ordering = ["vendor_id", "product_name", "id"]
        indexes = [
            models.Index(fields=["vendor", "is_repeat_purchase", "purchase_count"]),
            models.Index(fields=["vendor", "category_text", "subcategory_text"]),
            models.Index(fields=["internal_product", "last_unit_cost"]),
        ]

    def save(self, *args, **kwargs):
        self.vendor_sku = (self.vendor_sku or "").strip()[:80]
        self.product_name = (self.product_name or "").strip()[:180]
        self.category_text = (self.category_text or "").strip()[:120]
        self.subcategory_text = (self.subcategory_text or "").strip()[:120]
        self.item_type_snapshot = (self.item_type_snapshot or "").strip().upper()[:20]
        self.last_purchase_reference = (self.last_purchase_reference or "").strip()[:80]
        self.is_repeat_purchase = int(self.purchase_count or 0) >= 2
        update_fields = kwargs.get("update_fields")
        if update_fields is not None:
            kwargs["update_fields"] = set(update_fields) | {"is_repeat_purchase"}
        super().save(*args, **kwargs)


class VendorLedgerEntry(AccountingTimeStampedModel):
    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, related_name="ledger_entries")
    entry_type = models.CharField(
        max_length=30,
        choices=[
            ("OPENING_BALANCE", "Opening Balance"),
            ("PURCHASE_BILL", "Purchase Bill"),
            ("PAYMENT_TO_VENDOR", "Payment To Vendor"),
            ("PURCHASE_RETURN", "Purchase Return"),
            ("DEBIT_NOTE", "Debit Note"),
            ("CREDIT_ADJUSTMENT", "Credit Adjustment"),
            ("MANUAL_ADJUSTMENT", "Manual Adjustment"),
            ("B2B_SALE", "B2B Sale / Transfer Bill"),
            ("B2B_SALE_RECEIPT", "B2B Payment Received"),
            ("B2B_SALE_REVERSAL", "B2B Sale Reversal"),
            ("B2B_PAYABLE_OFFSET", "B2B Offset Against Payable"),
        ],
        db_index=True,
    )
    source_type = models.CharField(max_length=60, blank=True, default="", db_index=True)
    source_id = models.PositiveBigIntegerField(null=True, blank=True, db_index=True)
    source_reference = models.CharField(max_length=120, blank=True, default="", db_index=True)
    debit = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    credit = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    balance_after = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    posted_at = models.DateTimeField(default=timezone.now, db_index=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="created_vendor_ledger_entries")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_vendor_ledger_entries"
        ordering = ["vendor_id", "-posted_at", "-id"]


class VendorQuoteRequest(AccountingTimeStampedModel):
    request_no = models.CharField(max_length=60, unique=True, db_index=True)
    source_type = models.CharField(
        max_length=30,
        choices=[
            ("CUSTOMER_ENQUIRY", "Customer Enquiry"),
            ("DIRECT_SALE_ORDER", "Direct Sale Order"),
            ("ONLINE_ORDER", "Online Order"),
            ("MANUAL", "Manual"),
        ],
        default="MANUAL",
        db_index=True,
    )
    source_id = models.PositiveBigIntegerField(null=True, blank=True, db_index=True)
    customer = models.ForeignKey("customers.Customer", on_delete=models.SET_NULL, null=True, blank=True, related_name="vendor_quote_requests")
    customer_pincode = models.CharField(max_length=20, blank=True, default="", db_index=True)
    customer_city = models.CharField(max_length=100, blank=True, default="", db_index=True)
    customer_district = models.CharField(max_length=100, blank=True, default="", db_index=True)
    customer_state = models.CharField(max_length=100, blank=True, default="", db_index=True)
    product = models.ForeignKey("products_core.Product", on_delete=models.SET_NULL, null=True, blank=True, related_name="vendor_quote_requests")
    product_name = models.CharField(max_length=180, blank=True, default="")
    category_text = models.CharField(max_length=120, blank=True, default="")
    quantity = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal("1.000"))
    required_by = models.DateField(null=True, blank=True)
    budget_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    status = models.CharField(
        max_length=24,
        choices=[
            ("DRAFT", "Draft"),
            ("SENT", "Sent"),
            ("QUOTING", "Quoting"),
            ("PARTIALLY_QUOTED", "Partially Quoted"),
            ("CLOSED", "Closed"),
            ("CANCELLED", "Cancelled"),
        ],
        default="DRAFT",
        db_index=True,
    )
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="created_vendor_quote_requests")

    class Meta:
        db_table = "accounting_vendor_quote_requests"
        ordering = ["-created_at", "-id"]


class VendorQuote(AccountingTimeStampedModel):
    quote_request = models.ForeignKey(VendorQuoteRequest, on_delete=models.CASCADE, related_name="quotes")
    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, related_name="quotes")
    quoted_price = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    available_quantity = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal("0.000"))
    lead_time_days = models.PositiveIntegerField(default=0)
    warranty_months = models.PositiveIntegerField(default=0)
    delivery_available = models.BooleanField(default=False)
    delivery_charge = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO)
    quality_note = models.TextField(blank=True, default="")
    valid_until = models.DateField(null=True, blank=True)
    status = models.CharField(
        max_length=20,
        choices=[
            ("REQUESTED", "Requested"),
            ("QUOTED", "Quoted"),
            ("ACCEPTED", "Accepted"),
            ("REJECTED", "Rejected"),
            ("EXPIRED", "Expired"),
        ],
        default="REQUESTED",
        db_index=True,
    )
    submitted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="submitted_vendor_quotes")
    submitted_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        db_table = "accounting_vendor_quotes"
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["quote_request", "vendor"], name="vendor_quote_unique_request_vendor"),
        ]


class CustomerPurchaseEnquiryStatus(models.TextChoices):
    NEW = "NEW", "New"
    SOURCING = "SOURCING", "Sourcing"
    QUOTE_REQUESTED = "QUOTE_REQUESTED", "Quote requested"
    VENDOR_SELECTED = "VENDOR_SELECTED", "Vendor selected"
    CONVERTED = "CONVERTED", "Converted"
    CANCELLED = "CANCELLED", "Cancelled"


class CustomerPurchaseEnquiry(AccountingTimeStampedModel):
    """
    Online / walk-in purchase intent for sourcing via Phase 4 vendor ranking + Phase 3 RFQs.
    Does not trigger EMI, payments, stock, purchase bills, or automatic PO placement.
    """

    enquiry_no = models.CharField(max_length=60, unique=True, db_index=True)
    customer = models.ForeignKey(
        "customers.Customer",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="customer_purchase_enquiries",
    )
    customer_name = models.CharField(max_length=160)
    phone = models.CharField(max_length=20, db_index=True)
    email = models.EmailField(blank=True, default="")
    product = models.ForeignKey(
        "products_core.Product",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="customer_purchase_enquiries",
    )
    product_name = models.CharField(max_length=255, blank=True, default="")
    category_text = models.CharField(max_length=120, blank=True, default="", db_index=True)
    material = models.CharField(max_length=120, blank=True, default="")
    quantity = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal("1.000"))
    budget_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    delivery_address = models.TextField(blank=True, default="")
    city = models.CharField(max_length=100, blank=True, default="", db_index=True)
    district = models.CharField(max_length=100, blank=True, default="", db_index=True)
    state = models.CharField(max_length=100, blank=True, default="", db_index=True)
    pincode = models.CharField(max_length=20, blank=True, default="", db_index=True)
    status = models.CharField(
        max_length=24,
        choices=CustomerPurchaseEnquiryStatus.choices,
        default=CustomerPurchaseEnquiryStatus.NEW,
        db_index=True,
    )
    public_lead = models.ForeignKey(
        "crm.PublicLead",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="customer_purchase_enquiries",
    )
    selected_vendor_quote = models.ForeignKey(
        VendorQuote,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="selected_for_customer_enquiries",
    )
    draft_purchase_order = models.ForeignKey(
        "inventory.PurchaseOrder",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="customer_purchase_enquiry_sources",
    )

    class Meta:
        db_table = "accounting_customer_purchase_enquiries"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "created_at"], name="acct_cpe_stat_crt_idx"),
            models.Index(fields=["pincode", "status"], name="acct_cpe_pc_stat_idx"),
        ]

    def save(self, *args, **kwargs):
        from accounting.services.customer_purchase_enquiry_numbering import allocate_customer_purchase_enquiry_number

        self.customer_name = (self.customer_name or "").strip()
        self.phone = (self.phone or "").strip()
        self.email = (self.email or "").strip().lower()
        self.product_name = (self.product_name or "").strip()
        self.category_text = (self.category_text or "").strip()
        self.material = (self.material or "").strip()
        self.delivery_address = (self.delivery_address or "").strip()
        self.city = (self.city or "").strip()
        self.district = (self.district or "").strip()
        self.state = (self.state or "").strip()
        self.pincode = (self.pincode or "").strip()
        if not (self.enquiry_no or "").strip():
            self.enquiry_no = allocate_customer_purchase_enquiry_number()
        super().save(*args, **kwargs)


class AssetCategory(AccountingTimeStampedModel):
    code = models.CharField(max_length=30, unique=True, db_index=True)
    name = models.CharField(max_length=120)
    method = models.CharField(
        max_length=10,
        choices=AssetDepreciationMethod.choices,
        default=AssetDepreciationMethod.SLM,
        db_index=True,
    )
    useful_life_months = models.PositiveIntegerField(default=12)
    rate_annual = models.DecimalField(
        max_digits=8,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    default_salvage = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "accounting_asset_categories"
        ordering = ["code", "id"]

    def clean(self):
        errors = {}
        if self.useful_life_months <= 0:
            errors["useful_life_months"] = "Useful life must be greater than zero."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} - {self.name}"


class Asset(AccountingTimeStampedModel):
    asset_code = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_asset_code,
    )
    category = models.ForeignKey(
        AssetCategory,
        on_delete=models.PROTECT,
        related_name="assets",
    )
    description = models.CharField(max_length=255)
    acquisition_date = models.DateField(db_index=True)
    in_service_date = models.DateField(db_index=True)
    cost_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    salvage_value = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    accumulated_depreciation = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=12,
        choices=AssetStatus.choices,
        default=AssetStatus.ACTIVE,
        db_index=True,
    )
    vendor = models.ForeignKey(
        Vendor,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="assets",
    )
    purchase_bill = models.ForeignKey(
        "inventory.PurchaseBill",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="assets",
    )

    class Meta:
        db_table = "accounting_assets"
        ordering = ["asset_code", "id"]
        indexes = [
            models.Index(fields=["status", "in_service_date"]),
        ]

    def clean(self):
        errors = {}
        if self.in_service_date and self.acquisition_date and self.in_service_date < self.acquisition_date:
            errors["in_service_date"] = "In-service date cannot be earlier than acquisition date."
        if (self.salvage_value or MONEY_ZERO) > (self.cost_amount or MONEY_ZERO):
            errors["salvage_value"] = "Salvage value cannot exceed cost amount."
        if (self.accumulated_depreciation or MONEY_ZERO) > (self.cost_amount or MONEY_ZERO):
            errors["accumulated_depreciation"] = "Accumulated depreciation cannot exceed cost amount."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.asset_code = (self.asset_code or generate_asset_code()).strip().upper()
        self.description = (self.description or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.asset_code


class DepreciationRun(AccountingTimeStampedModel):
    run_code = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_depreciation_run_code,
    )
    period_start = models.DateField(db_index=True)
    period_end = models.DateField(db_index=True)
    status = models.CharField(
        max_length=12,
        choices=DepreciationRunStatus.choices,
        default=DepreciationRunStatus.DRAFT,
        db_index=True,
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_depreciation_runs",
    )
    executed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        db_table = "accounting_depreciation_runs"
        ordering = ["-period_end", "-created_at", "-id"]
        constraints = [
            models.CheckConstraint(
                condition=Q(period_end__gte=models.F("period_start")),
                name="accounting_depr_run_end_after_start",
            ),
        ]

    def clean(self):
        errors = {}
        if self.period_end and self.period_start and self.period_end < self.period_start:
            errors["period_end"] = "Period end cannot be earlier than period start."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={DepreciationRunStatus.POSTED, DepreciationRunStatus.CANCELLED},
            label="depreciation run",
        )
        self.run_code = (self.run_code or generate_depreciation_run_code()).strip().upper()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.run_code


class DepreciationLine(AccountingTimeStampedModel):
    run = models.ForeignKey(
        DepreciationRun,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    asset = models.ForeignKey(
        Asset,
        on_delete=models.PROTECT,
        related_name="depreciation_lines",
    )
    depreciation_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="depreciation_line",
    )

    class Meta:
        db_table = "accounting_depreciation_lines"
        ordering = ["id"]
        constraints = [
            models.UniqueConstraint(
                fields=["run", "asset"],
                name="accounting_depreciation_line_unique_run_asset",
            ),
        ]

    def clean(self):
        if (self.depreciation_amount or MONEY_ZERO) <= MONEY_ZERO:
            raise ValidationError({"depreciation_amount": "Depreciation amount must be greater than zero."})

    def save(self, *args, **kwargs):
        _posted_reference_guard(self, label="depreciation line")
        self.full_clean()
        super().save(*args, **kwargs)


class RecurringExpenseSetup(AccountingTimeStampedModel):
    title = models.CharField(
        max_length=200,
        help_text="e.g. Showroom Rent, Delivery Van EMI, Internet Broadband",
    )
    frequency = models.CharField(
        max_length=20,
        choices=RecurringExpenseFrequency.choices,
        default=RecurringExpenseFrequency.MONTHLY,
        db_index=True,
    )
    expense_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="recurring_expense_setups",
    )
    vendor = models.ForeignKey(
        Vendor,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="recurring_expense_setups",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="recurring_expense_setups",
    )
    payment_mode = models.CharField(
        max_length=10,
        choices=PaymentMethod.choices,
        default=PaymentMethod.BANK,
        db_index=True,
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="recurring_expense_setups",
    )
    gross_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    tax_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        default=Decimal("0.00"),
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    net_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    recurring_day = models.PositiveSmallIntegerField(
        default=1,
        help_text="Day of month when this expense is due (1-31)",
    )
    is_active = models.BooleanField(
        default=True,
        db_index=True,
        help_text="Toggle active or inactive for this recurring expense setup",
    )
    notes = models.TextField(blank=True, default="")
    last_voucher_date = models.DateField(null=True, blank=True)

    class Meta:
        db_table = "accounting_recurring_expense_setups"
        ordering = ["-is_active", "recurring_day", "title"]

    def clean(self):
        errors = {}
        if self.expense_account_id and self.expense_account.account_type != ChartOfAccountType.EXPENSE:
            errors["expense_account"] = "Recurring expense setups must use an EXPENSE chart account."
        if self.finance_account_id and not self.finance_account.is_active:
            errors["finance_account"] = "Finance account must be active."
        if self.recurring_day < 1 or self.recurring_day > 31:
            errors["recurring_day"] = "Recurring day must be between 1 and 31."

        tax = self.tax_amount or MONEY_ZERO
        if (self.gross_amount or MONEY_ZERO) <= MONEY_ZERO and (self.net_amount or MONEY_ZERO) > MONEY_ZERO:
            self.gross_amount = (self.net_amount - tax) if (self.net_amount > tax and (self.net_amount - tax) > MONEY_ZERO) else self.net_amount
        elif (self.net_amount or MONEY_ZERO) <= MONEY_ZERO and (self.gross_amount or MONEY_ZERO) > MONEY_ZERO:
            self.net_amount = self.gross_amount + tax

        if (self.gross_amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["gross_amount"] = "Gross amount must be greater than zero."
        if (self.net_amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["net_amount"] = "Net amount must be greater than zero."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)


class ExpenseVoucher(AccountingTimeStampedModel):
    voucher_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_voucher_no,
    )
    expense_type = models.CharField(
        max_length=20,
        choices=ExpenseType.choices,
        default=ExpenseType.ONE_TIME,
        db_index=True,
    )
    recurring_setup = models.ForeignKey(
        "accounting.RecurringExpenseSetup",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="vouchers",
    )
    expense_date = models.DateField(db_index=True)
    vendor = models.ForeignKey(
        Vendor,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="expense_vouchers",
    )
    expense_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="expense_vouchers",
    )
    gross_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    tax_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    net_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="expense_vouchers",
    )
    payment_mode = models.CharField(
        max_length=10,
        choices=PaymentMethod.choices,
        db_index=True,
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="expense_vouchers",
    )
    status = models.CharField(
        max_length=10,
        choices=ExpenseVoucherStatus.choices,
        default=ExpenseVoucherStatus.DRAFT,
        db_index=True,
    )
    bill_no = models.CharField(max_length=100, blank=True, default="", db_index=True)
    bill_date = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_expense_voucher",
    )

    class Meta:
        db_table = "accounting_expense_vouchers"
        ordering = ["-expense_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "expense_date"]),
            models.Index(fields=["branch", "expense_date"]),
        ]

    def clean(self):
        errors = {}
        if self.expense_account_id and self.expense_account.account_type != ChartOfAccountType.EXPENSE:
            errors["expense_account"] = "Expense vouchers must use an EXPENSE chart account."
        if self.finance_account_id and not self.finance_account.is_active:
            errors["finance_account"] = "Finance account must be active."

        tax = self.tax_amount or MONEY_ZERO
        if (self.gross_amount or MONEY_ZERO) <= MONEY_ZERO and (self.net_amount or MONEY_ZERO) > MONEY_ZERO:
            self.gross_amount = (self.net_amount - tax) if (self.net_amount > tax and (self.net_amount - tax) > MONEY_ZERO) else self.net_amount
        elif (self.net_amount or MONEY_ZERO) <= MONEY_ZERO and (self.gross_amount or MONEY_ZERO) > MONEY_ZERO:
            self.net_amount = self.gross_amount + tax

        if (self.gross_amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["gross_amount"] = "Gross amount must be greater than zero."
        if (self.net_amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["net_amount"] = "Net amount must be greater than zero."
        if self.status == ExpenseVoucherStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted expense vouchers must reference a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={ExpenseVoucherStatus.APPROVED, ExpenseVoucherStatus.POSTED, ExpenseVoucherStatus.CANCELLED},
            allowed_transitions={
                (ExpenseVoucherStatus.APPROVED, ExpenseVoucherStatus.POSTED),
                (ExpenseVoucherStatus.APPROVED, ExpenseVoucherStatus.CANCELLED),
            },
            label="expense voucher",
        )
        self.voucher_no = (self.voucher_no or generate_voucher_no()).strip().upper()
        self.bill_no = (self.bill_no or "").strip()
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = getattr(self.finance_account, "branch", None) or _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.voucher_no


class EmployeeProfile(AccountingTimeStampedModel):
    employee_code = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_employee_code,
    )
    name = models.CharField(max_length=120)
    phone = models.CharField(max_length=20, blank=True, default="")
    designation = models.CharField(max_length=80, blank=True, default="")
    department = models.CharField(max_length=80, blank=True, default="")
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="employee_profiles",
    )
    allowed_branches = models.ManyToManyField(
        "branch_control.Branch",
        blank=True,
        related_name="assigned_employees",
        help_text="Additional branches this staff member can operate across besides their primary branch.",
    )
    joining_date = models.DateField(db_index=True)
    base_salary = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    standard_daily_hours = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal("8.00"),
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    overtime_rate_per_hour = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_active = models.BooleanField(default=True, db_index=True)
    employment_status = models.CharField(
        max_length=20,
        choices=EmployeeStatus.choices,
        default=EmployeeStatus.ACTIVE,
        db_index=True,
    )
    employment_type = models.CharField(
        max_length=30,
        choices=EmploymentType.choices,
        default=EmploymentType.PERMANENT_MONTHLY,
        db_index=True,
    )
    reporting_manager = models.CharField(max_length=120, blank=True, default="")
    work_location = models.CharField(max_length=120, blank=True, default="")
    profile_photo = models.ImageField(
        upload_to=staff_photo_upload_to,
        null=True,
        blank=True,
    )
    signature = models.ImageField(
        upload_to=staff_signature_upload_to,
        null=True,
        blank=True,
    )
    signature_updated_at = models.DateTimeField(null=True, blank=True)
    probation_end_date = models.DateField(null=True, blank=True)
    attendance_policy = models.CharField(max_length=120, blank=True, default="")
    shift_name = models.CharField(max_length=120, blank=True, default="")
    salary_effective_from = models.DateField(null=True, blank=True)
    salary_pay_day = models.PositiveSmallIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(28)],
        help_text="Day of month salary is paid (1-28).",
    )
    temporary_contract_end_date = models.DateField(null=True, blank=True)
    daily_wage_rate = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    hourly_wage_rate = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    piece_rate_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    piece_rate_unit_label = models.CharField(max_length=60, blank=True, default="")
    payroll_eligible = models.BooleanField(default=False, db_index=True)
    payment_mode = models.CharField(
        max_length=20,
        choices=StaffPaymentMode.choices,
        default=StaffPaymentMode.CASH,
        db_index=True,
    )
    bank_account_name = models.CharField(max_length=120, blank=True, default="")
    bank_account_number = models.CharField(max_length=80, blank=True, default="")
    bank_ifsc = models.CharField(max_length=40, blank=True, default="")
    upi_id = models.CharField(max_length=80, blank=True, default="")
    kyc_id_type = models.CharField(max_length=40, blank=True, default="")
    kyc_id_number = models.CharField(max_length=80, blank=True, default="")
    kyc_verified = models.BooleanField(default=False, db_index=True)
    address = models.TextField(blank=True, default="")
    emergency_contact_name = models.CharField(max_length=120, blank=True, default="")
    emergency_contact_relation = models.CharField(max_length=40, blank=True, default="")
    emergency_contact_phone = models.CharField(max_length=20, blank=True, default="")
    weekly_off = models.CharField(max_length=20, blank=True, default="")
    cost_center_code = models.CharField(max_length=60, blank=True, default="")
    payroll_expense_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="employee_profiles_payroll_expense",
    )
    deactivation_reason = models.TextField(blank=True, default="")
    deactivated_at = models.DateTimeField(null=True, blank=True, db_index=True)
    deactivated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="deactivated_employee_profiles",
    )
    notes = models.TextField(blank=True, default="")

    # ── Statutory deduction fields ──────────────────────────────────────────
    pf_number = models.CharField(max_length=40, blank=True, default="", verbose_name="PF Account Number")
    esi_number = models.CharField(max_length=40, blank=True, default="", verbose_name="ESI IP Number")
    pt_registration_no = models.CharField(max_length=40, blank=True, default="", verbose_name="Professional Tax Reg No")
    pf_eligible = models.BooleanField(default=False, verbose_name="PF Eligible")
    esi_eligible = models.BooleanField(default=False, verbose_name="ESI Eligible")
    pt_eligible = models.BooleanField(default=False, verbose_name="Professional Tax Eligible")
    pt_monthly_amount = models.DecimalField(
        max_digits=8, decimal_places=2, null=True, blank=True,
        verbose_name="Professional Tax (₹/month)",
    )

    class Meta:
        db_table = "accounting_employee_profiles"
        ordering = ["name", "id"]
        indexes = [
            models.Index(fields=["is_active", "department"]),
            models.Index(fields=["branch", "is_active"]),
        ]

    def save(self, *args, **kwargs):
        self.employee_code = (
            self.employee_code or generate_employee_code()
        ).strip().upper()
        self.name = (self.name or "").strip()
        self.phone = (self.phone or "").strip()
        self.designation = (self.designation or "").strip()
        self.department = (self.department or "").strip()
        self.reporting_manager = (self.reporting_manager or "").strip()
        self.work_location = (self.work_location or "").strip()
        self.attendance_policy = (self.attendance_policy or "").strip()
        self.shift_name = (self.shift_name or "").strip()
        self.piece_rate_unit_label = (self.piece_rate_unit_label or "").strip()
        self.bank_account_name = (self.bank_account_name or "").strip()
        self.bank_account_number = (self.bank_account_number or "").strip()
        self.bank_ifsc = (self.bank_ifsc or "").strip().upper()
        self.upi_id = (self.upi_id or "").strip()
        self.kyc_id_type = (self.kyc_id_type or "").strip().upper()
        self.kyc_id_number = (self.kyc_id_number or "").strip()
        self.address = (self.address or "").strip()
        self.emergency_contact_name = (self.emergency_contact_name or "").strip()
        self.emergency_contact_relation = (self.emergency_contact_relation or "").strip().upper()
        self.emergency_contact_phone = (self.emergency_contact_phone or "").strip()
        self.weekly_off = (self.weekly_off or "").strip().upper()
        self.cost_center_code = (self.cost_center_code or "").strip().upper()
        self.deactivation_reason = (self.deactivation_reason or "").strip()
        self.notes = (self.notes or "").strip()
        if self.employment_status == EmployeeStatus.INACTIVE:
            self.is_active = False
        elif self.is_active:
            self.employment_status = EmployeeStatus.ACTIVE
        if self.branch_id is None:
            self.branch = _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.employee_code} - {self.name}"


def employee_document_upload_to(instance: "EmployeeDocument", filename: str) -> str:
    ext = (filename or "").split(".")[-1].lower() if "." in (filename or "") else "bin"
    return f"employee-documents/emp-{instance.employee_id}/{timezone.now().strftime('%Y%m%d%H%M%S%f')}.{ext}"


class EmployeeDocument(AccountingTimeStampedModel):
    employee = models.ForeignKey(
        EmployeeProfile,
        on_delete=models.PROTECT,
        related_name="documents",
    )
    document_type = models.CharField(
        max_length=30,
        choices=EmployeeDocumentType.choices,
        default=EmployeeDocumentType.OTHER,
        db_index=True,
    )
    title = models.CharField(max_length=160)
    document_no = models.CharField(max_length=80, blank=True, default="")
    file = models.FileField(upload_to=employee_document_upload_to)
    status = models.CharField(
        max_length=12,
        choices=EmployeeDocumentStatus.choices,
        default=EmployeeDocumentStatus.ACTIVE,
        db_index=True,
    )
    notes = models.TextField(blank=True, default="")
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="uploaded_employee_documents",
    )

    class Meta:
        db_table = "accounting_employee_documents"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["employee", "status", "document_type"]),
        ]

    def save(self, *args, **kwargs):
        self.title = (self.title or "").strip()
        self.document_no = (self.document_no or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.employee.employee_code} - {self.title}"


class PayrollPeriod(AccountingTimeStampedModel):
    code = models.CharField(max_length=20, unique=True, db_index=True)
    year = models.PositiveIntegerField(
        validators=[MinValueValidator(2000), MaxValueValidator(9999)],
        db_index=True,
    )
    month = models.PositiveSmallIntegerField(
        validators=[MinValueValidator(1), MaxValueValidator(12)],
        db_index=True,
    )
    start_date = models.DateField(db_index=True)
    end_date = models.DateField(db_index=True)
    status = models.CharField(
        max_length=10,
        choices=PayrollPeriodStatus.choices,
        default=PayrollPeriodStatus.OPEN,
        db_index=True,
    )
    closed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="closed_payroll_periods",
    )
    close_reason = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_payroll_periods"
        ordering = ["-year", "-month", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["year", "month"],
                name="accounting_payroll_period_unique_year_month",
            ),
            models.CheckConstraint(
                condition=Q(end_date__gte=models.F("start_date")),
                name="accounting_payroll_period_end_after_start",
            ),
        ]
        indexes = [
            models.Index(fields=["status", "start_date", "end_date"]),
        ]

    def clean(self):
        errors = {}
        if self.end_date and self.start_date and self.end_date < self.start_date:
            errors["end_date"] = "End date cannot be earlier than start date."
        if self.start_date and self.start_date.year != self.year:
            errors["start_date"] = "Payroll period start date must fall inside the configured year."
        if self.start_date and self.start_date.month != self.month:
            errors["start_date"] = "Payroll period start date must fall inside the configured month."
        if self.end_date and self.end_date.year != self.year:
            errors["end_date"] = "Payroll period end date must fall inside the configured year."
        if self.end_date and self.end_date.month != self.month:
            errors["end_date"] = "Payroll period end date must fall inside the configured month."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={PayrollPeriodStatus.CLOSED},
            label="payroll period",
        )
        self.code = (self.code or f"PAY-{self.year}-{self.month:02d}").strip().upper()
        self.close_reason = (self.close_reason or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.code


class EmployeeCompensationComponent(AccountingTimeStampedModel):
    employee = models.ForeignKey(
        EmployeeProfile,
        on_delete=models.PROTECT,
        related_name="compensation_components",
    )
    component_name = models.CharField(max_length=120)
    component_type = models.CharField(
        max_length=12,
        choices=CompensationComponentType.choices,
        db_index=True,
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    sort_order = models.PositiveIntegerField(default=1)
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_employee_compensation_components"
        ordering = ["employee_id", "sort_order", "id"]
        indexes = [
            models.Index(fields=["employee", "is_active", "component_type"]),
        ]

    def clean(self):
        if (self.amount or MONEY_ZERO) < MONEY_ZERO:
            raise ValidationError({"amount": "Component amount cannot be negative."})

    def save(self, *args, **kwargs):
        self.component_name = (self.component_name or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.employee.employee_code} - {self.component_name}"


class LeaveType(AccountingTimeStampedModel):
    code = models.CharField(max_length=20, unique=True, db_index=True)
    name = models.CharField(max_length=80)
    is_paid = models.BooleanField(default=True, db_index=True)
    annual_allowance_days = models.DecimalField(
        max_digits=6,
        decimal_places=1,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    is_active = models.BooleanField(default=True, db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_leave_types"
        ordering = ["code", "id"]
        indexes = [
            models.Index(fields=["is_active", "is_paid"]),
        ]

    def save(self, *args, **kwargs):
        self.code = (self.code or "").strip().upper()
        self.name = (self.name or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.code


class LeaveRequest(AccountingTimeStampedModel):
    request_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_leave_request_no,
    )
    employee = models.ForeignKey(
        EmployeeProfile,
        on_delete=models.PROTECT,
        related_name="leave_requests",
    )
    leave_type = models.ForeignKey(
        LeaveType,
        on_delete=models.PROTECT,
        related_name="leave_requests",
    )
    start_date = models.DateField(db_index=True)
    end_date = models.DateField(db_index=True)
    day_count = models.DecimalField(
        max_digits=6,
        decimal_places=1,
        validators=[MinValueValidator(Decimal("0.5"))],
    )
    status = models.CharField(
        max_length=12,
        choices=LeaveRequestStatus.choices,
        default=LeaveRequestStatus.DRAFT,
        db_index=True,
    )
    reason = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_leave_requests",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    rejected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="rejected_leave_requests",
    )
    rejected_at = models.DateTimeField(null=True, blank=True, db_index=True)
    rejection_reason = models.TextField(blank=True, default="")
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cancelled_leave_requests",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    cancel_reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_leave_requests"
        ordering = ["-start_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["employee", "status", "start_date", "end_date"]),
            models.Index(fields=["leave_type", "status"]),
        ]

    def clean(self):
        errors = {}
        if self.end_date and self.start_date and self.end_date < self.start_date:
            errors["end_date"] = "Leave end date cannot be earlier than start date."
        span_days = None
        if self.start_date and self.end_date:
            span_days = Decimal((self.end_date - self.start_date).days + 1)
        if self.day_count and self.day_count <= MONEY_ZERO:
            errors["day_count"] = "Leave days must be greater than zero."
        if span_days is not None and self.day_count and self.day_count > span_days:
            errors["day_count"] = "Leave days cannot exceed the inclusive date span."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                LeaveRequestStatus.APPROVED,
                LeaveRequestStatus.REJECTED,
                LeaveRequestStatus.CANCELLED,
            },
            label="leave request",
        )
        self.request_no = (self.request_no or generate_leave_request_no()).strip().upper()
        self.reason = (self.reason or "").strip()
        self.notes = (self.notes or "").strip()
        self.rejection_reason = (self.rejection_reason or "").strip()
        self.cancel_reason = (self.cancel_reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.request_no


class EmployeeAttendance(AccountingTimeStampedModel):
    employee = models.ForeignKey(
        EmployeeProfile,
        on_delete=models.PROTECT,
        related_name="attendance_entries",
    )
    attendance_date = models.DateField(db_index=True)
    status = models.CharField(
        max_length=12,
        choices=AttendanceStatus.choices,
        default=AttendanceStatus.PRESENT,
        db_index=True,
    )
    worked_hours = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    overtime_hours = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    leave_request = models.ForeignKey(
        LeaveRequest,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="attendance_entries",
    )
    notes = models.TextField(blank=True, default="")
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="recorded_employee_attendance",
    )

    class Meta:
        db_table = "accounting_employee_attendance"
        ordering = ["-attendance_date", "-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["employee", "attendance_date"],
                name="accounting_employee_attendance_unique_employee_date",
            ),
        ]
        indexes = [
            models.Index(fields=["attendance_date", "status"]),
        ]

    def clean(self):
        errors = {}
        if self.status in {AttendanceStatus.ABSENT, AttendanceStatus.LEAVE}:
            if (self.worked_hours or MONEY_ZERO) > MONEY_ZERO:
                errors["worked_hours"] = "Absent or leave attendance cannot carry worked hours."
            if (self.overtime_hours or MONEY_ZERO) > MONEY_ZERO:
                errors["overtime_hours"] = "Absent or leave attendance cannot carry overtime hours."
        if (self.overtime_hours or MONEY_ZERO) > MONEY_ZERO and self.status in {
            AttendanceStatus.ABSENT,
            AttendanceStatus.LEAVE,
        }:
            errors["overtime_hours"] = "Overtime is not allowed for absent or leave attendance."
        if self.leave_request_id:
            is_half_day_leave = (
                self.status == AttendanceStatus.HALF_DAY
                and getattr(self.leave_request, "day_count", None) == Decimal("0.5")
            )
            if self.status != AttendanceStatus.LEAVE and not is_half_day_leave:
                errors["leave_request"] = (
                    "Leave-linked attendance rows must use LEAVE status (or HALF_DAY for 0.5-day leaves)."
                )
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.employee.employee_code} {self.attendance_date}"


class StaffTask(AccountingTimeStampedModel):
    """A task assigned to a field/office staff member."""

    class Priority(models.TextChoices):
        LOW = "LOW", "Low"
        MEDIUM = "MEDIUM", "Medium"
        HIGH = "HIGH", "High"

    class Status(models.TextChoices):
        OPEN = "OPEN", "Open"
        IN_PROGRESS = "IN_PROGRESS", "In Progress"
        DONE = "DONE", "Done"
        CANCELLED = "CANCELLED", "Cancelled"

    assigned_to = models.ForeignKey(
        EmployeeProfile,
        on_delete=models.CASCADE,
        related_name="tasks",
    )
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True, default="")
    priority = models.CharField(
        max_length=10,
        choices=Priority.choices,
        default=Priority.MEDIUM,
        db_index=True,
    )
    status = models.CharField(
        max_length=12,
        choices=Status.choices,
        default=Status.OPEN,
        db_index=True,
    )
    due_date = models.DateField(null=True, blank=True, db_index=True)
    completion_note = models.TextField(blank=True, default="")
    completed_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_staff_tasks",
    )

    class Meta:
        db_table = "accounting_staff_task"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["assigned_to", "status"]),
            models.Index(fields=["due_date", "status"]),
        ]

    def __str__(self):
        return f"{self.title} → {self.assigned_to_id}"


class SalarySheet(AccountingTimeStampedModel):
    employee = models.ForeignKey(
        EmployeeProfile,
        on_delete=models.PROTECT,
        related_name="salary_sheets",
    )
    payroll_period = models.ForeignKey(
        PayrollPeriod,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="salary_sheets",
    )
    year = models.PositiveIntegerField(
        validators=[MinValueValidator(2000), MaxValueValidator(9999)],
        db_index=True,
    )
    month = models.PositiveSmallIntegerField(
        validators=[MinValueValidator(1), MaxValueValidator(12)],
        db_index=True,
    )
    gross_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    deductions_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    net_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=15,
        choices=SalarySheetStatus.choices,
        default=SalarySheetStatus.DRAFT,
        db_index=True,
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_salary_sheet",
    )

    class Meta:
        db_table = "accounting_salary_sheets"
        ordering = ["-year", "-month", "-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["employee", "year", "month"],
                name="accounting_salary_sheet_unique_employee_period",
            ),
        ]
        indexes = [
            models.Index(fields=["payroll_period", "status"]),
        ]

    def clean(self):
        errors = {}
        expected_net = (self.gross_amount or MONEY_ZERO) - (
            self.deductions_amount or MONEY_ZERO
        )
        if expected_net < MONEY_ZERO:
            errors["deductions_amount"] = "Deductions cannot exceed gross amount."
        elif self.net_amount != expected_net:
            errors["net_amount"] = "Net amount must equal gross amount minus deductions."
        if self.status in {SalarySheetStatus.POSTED, SalarySheetStatus.PAID, SalarySheetStatus.PAID_PARTIAL} and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted salary sheets must reference a journal entry."
        if self.payroll_period_id:
            if self.payroll_period.year != self.year or self.payroll_period.month != self.month:
                errors["payroll_period"] = "Payroll period year and month must match the salary sheet period."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                SalarySheetStatus.APPROVED,
                SalarySheetStatus.POSTED,
                SalarySheetStatus.PAID_PARTIAL,
                SalarySheetStatus.PAID,
            },
            allowed_transitions={
                (SalarySheetStatus.APPROVED, SalarySheetStatus.POSTED),
                (SalarySheetStatus.POSTED, SalarySheetStatus.PAID_PARTIAL),
                (SalarySheetStatus.POSTED, SalarySheetStatus.PAID),
                (SalarySheetStatus.PAID_PARTIAL, SalarySheetStatus.PAID),
            },
            label="salary sheet",
        )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.employee.employee_code} - {self.year}-{self.month:02d}"


class SalarySheetLine(AccountingTimeStampedModel):
    salary_sheet = models.ForeignKey(
        SalarySheet,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    component_name = models.CharField(max_length=120)
    component_type = models.CharField(
        max_length=12,
        choices=CompensationComponentType.choices,
        db_index=True,
    )
    source_type = models.CharField(
        max_length=30,
        choices=SalaryLineSourceType.choices,
        default=SalaryLineSourceType.MANUAL,
        db_index=True,
    )
    source_reference = models.CharField(max_length=120, blank=True, default="")
    quantity = models.DecimalField(
        max_digits=8,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    rate = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    sort_order = models.PositiveIntegerField(default=1)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_salary_sheet_lines"
        ordering = ["sort_order", "id"]
        indexes = [
            models.Index(fields=["salary_sheet", "component_type", "source_type"]),
        ]

    def clean(self):
        if (self.amount or MONEY_ZERO) <= MONEY_ZERO:
            raise ValidationError({"amount": "Salary line amount must be greater than zero."})

    def save(self, *args, **kwargs):
        self.component_name = (self.component_name or "").strip()
        self.source_reference = (self.source_reference or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.salary_sheet_id} - {self.component_name}"


class SalaryPayment(AccountingTimeStampedModel):
    salary_sheet = models.ForeignKey(
        SalarySheet,
        on_delete=models.PROTECT,
        related_name="salary_payments",
    )
    payment_date = models.DateField(db_index=True)
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="salary_payments",
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        related_name="salary_payments",
    )
    reference_no = models.CharField(max_length=100, null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_salary_payment",
    )

    class Meta:
        db_table = "accounting_salary_payments"
        ordering = ["-payment_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["branch", "payment_date"]),
        ]

    def clean(self):
        errors = {}
        if (self.amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["amount"] = "Salary payment amount must be greater than zero."
        if self.finance_account_id and not self.finance_account.is_active:
            errors["finance_account"] = "Finance account must be active."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _posted_reference_guard(self, label="salary payment")
        self.reference_no = (self.reference_no or "").strip() or None
        if self.branch_id is None:
            self.branch = (
                getattr(self.finance_account, "branch", None)
                or getattr(self.salary_sheet.employee, "branch", None)
                or _default_branch()
            )
        self.full_clean()
        super().save(*args, **kwargs)


class StaffAdvanceStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    APPROVED = "APPROVED", "Approved"
    DISBURSED = "DISBURSED", "Disbursed"
    PARTIALLY_RECOVERED = "PARTIALLY_RECOVERED", "Partially Recovered"
    RECOVERED = "RECOVERED", "Recovered"
    CANCELLED = "CANCELLED", "Cancelled"


class StaffAdvance(AccountingTimeStampedModel):
    employee = models.ForeignKey(EmployeeProfile, on_delete=models.PROTECT, related_name="staff_advances")
    request_date = models.DateField(db_index=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    recovered_amount = models.DecimalField(max_digits=12, decimal_places=2, default=MONEY_ZERO, validators=[MinValueValidator(MONEY_ZERO)])
    reason = models.TextField()
    status = models.CharField(max_length=24, choices=StaffAdvanceStatus.choices, default=StaffAdvanceStatus.DRAFT, db_index=True)
    finance_account = models.ForeignKey(FinanceAccount, on_delete=models.PROTECT, null=True, blank=True, related_name="staff_advances")
    maintenance_order = models.ForeignKey(
        "service_desk.MaintenanceOrder",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="staff_advances",
    )
    production_job = models.ForeignKey(
        "manufacturing.ProductionJob",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="staff_advances",
    )
    reference_no = models.CharField(max_length=100, blank=True, default="", db_index=True)
    approved_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="approved_staff_advances")
    approved_at = models.DateTimeField(null=True, blank=True)
    disbursed_at = models.DateTimeField(null=True, blank=True)
    posted_journal_entry = models.OneToOneField(JournalEntry, on_delete=models.PROTECT, null=True, blank=True, related_name="posted_staff_advance")
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_staff_advances"
        ordering = ["-request_date", "-id"]

    @property
    def outstanding_amount(self):
        return max((self.amount or MONEY_ZERO) - (self.recovered_amount or MONEY_ZERO), MONEY_ZERO)

    def clean(self):
        errors = {}
        if self.recovered_amount > self.amount:
            errors["recovered_amount"] = "Recovered amount cannot exceed the advance amount."
        if self.finance_account_id and not self.finance_account.is_active:
            errors["finance_account"] = "Finance account must be active."
        if errors:
            raise ValidationError(errors)

    # Fields the recovery workflow is expected to keep updating after
    # disbursement (recording each recovery reduces the outstanding balance
    # and advances the status). The immutability guard below protects the
    # disbursement itself (amount, employee, posted_journal_entry, ...) --
    # not these lifecycle-tracking fields.
    RECOVERY_TRACKING_FIELDS = frozenset({"recovered_amount", "status", "updated_at"})

    def save(self, *args, **kwargs):
        update_fields = kwargs.get("update_fields")
        is_recovery_tracking_update = bool(update_fields) and set(update_fields) <= self.RECOVERY_TRACKING_FIELDS
        if not is_recovery_tracking_update:
            _posted_reference_guard(self, label="staff advance")
        self.reason = (self.reason or "").strip()
        self.reference_no = (self.reference_no or "").strip()
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class StaffAdvanceRecoverySource(models.TextChoices):
    CASH = "CASH", "Cash / Bank Recovery"
    SALARY_DEDUCTION = "SALARY_DEDUCTION", "Salary Deduction"
    JOB_PAYOUT = "JOB_PAYOUT", "Per-Job Payout Deduction"


class StaffAdvanceRecovery(AccountingTimeStampedModel):
    staff_advance = models.ForeignKey(StaffAdvance, on_delete=models.PROTECT, related_name="recoveries")
    recovery_date = models.DateField(db_index=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    recovery_source = models.CharField(
        max_length=20,
        choices=StaffAdvanceRecoverySource.choices,
        default=StaffAdvanceRecoverySource.CASH,
        db_index=True,
    )
    finance_account = models.ForeignKey(
        FinanceAccount, on_delete=models.PROTECT, null=True, blank=True, related_name="staff_advance_recoveries"
    )
    salary_sheet = models.ForeignKey(
        "accounting.SalarySheet", on_delete=models.PROTECT, null=True, blank=True, related_name="staff_advance_recoveries"
    )
    maintenance_labor_line = models.ForeignKey(
        "service_desk.MaintenanceOrderLaborLine",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="staff_advance_recoveries",
    )
    production_labor_line = models.ForeignKey(
        "manufacturing.ProductionLaborLine",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="staff_advance_recoveries",
    )
    reference_no = models.CharField(max_length=100, blank=True, default="", db_index=True)
    posted_journal_entry = models.OneToOneField(JournalEntry, on_delete=models.PROTECT, null=True, blank=True, related_name="posted_staff_advance_recovery")
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="recorded_staff_advance_recoveries")

    class Meta:
        db_table = "accounting_staff_advance_recoveries"
        ordering = ["-recovery_date", "-id"]

    def clean(self):
        errors = {}
        if self.recovery_source == StaffAdvanceRecoverySource.CASH and not self.finance_account_id:
            errors["finance_account"] = "Finance account is required for a cash/bank recovery."
        if self.recovery_source == StaffAdvanceRecoverySource.SALARY_DEDUCTION and not self.salary_sheet_id:
            errors["salary_sheet"] = "Salary sheet is required for a salary-deduction recovery."
        if (
            self.recovery_source == StaffAdvanceRecoverySource.JOB_PAYOUT
            and not self.maintenance_labor_line_id
            and not self.production_labor_line_id
        ):
            errors["maintenance_labor_line"] = "A maintenance or production labor line is required for a per-job payout recovery."
        if self.finance_account_id and self.salary_sheet_id:
            errors["__all__"] = "A recovery is either a cash/bank recovery or a salary deduction, not both."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.reference_no = (self.reference_no or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"Staff Advance Recovery {self.id or 'new'}"


class EmployeeExpenseClaim(AccountingTimeStampedModel):
    claim_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_expense_claim_no,
    )
    employee = models.ForeignKey(
        EmployeeProfile,
        on_delete=models.PROTECT,
        related_name="expense_claims",
    )
    claim_date = models.DateField(db_index=True)
    expense_date = models.DateField(db_index=True)
    category = models.CharField(max_length=80, blank=True, default="")
    expense_account = models.ForeignKey(
        ChartOfAccount,
        on_delete=models.PROTECT,
        related_name="employee_expense_claims",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="employee_expense_claims",
    )
    claimed_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    approved_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=15,
        choices=ExpenseClaimStatus.choices,
        default=ExpenseClaimStatus.DRAFT,
        db_index=True,
    )
    bill_no = models.CharField(max_length=100, blank=True, default="", db_index=True)
    notes = models.TextField(blank=True, default="")
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_employee_expense_claims",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    rejected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="rejected_employee_expense_claims",
    )
    rejected_at = models.DateTimeField(null=True, blank=True, db_index=True)
    rejection_reason = models.TextField(blank=True, default="")
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_employee_expense_claim",
    )

    class Meta:
        db_table = "accounting_employee_expense_claims"
        ordering = ["-expense_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["employee", "status", "expense_date"]),
            models.Index(fields=["claim_date", "status"]),
            models.Index(fields=["branch", "expense_date"]),
        ]

    def clean(self):
        errors = {}
        if self.expense_account_id and self.expense_account.account_type != ChartOfAccountType.EXPENSE:
            errors["expense_account"] = "Employee expense claims must use an EXPENSE chart account."
        if (self.claimed_amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["claimed_amount"] = "Claimed amount must be greater than zero."
        if (self.approved_amount or MONEY_ZERO) < MONEY_ZERO:
            errors["approved_amount"] = "Approved amount cannot be negative."
        if (self.approved_amount or MONEY_ZERO) > (self.claimed_amount or MONEY_ZERO):
            errors["approved_amount"] = "Approved amount cannot exceed claimed amount."
        if self.status in {
            ExpenseClaimStatus.POSTED,
            ExpenseClaimStatus.PAID_PARTIAL,
            ExpenseClaimStatus.PAID,
        } and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted claims must reference a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={
                ExpenseClaimStatus.APPROVED,
                ExpenseClaimStatus.POSTED,
                ExpenseClaimStatus.PAID_PARTIAL,
                ExpenseClaimStatus.PAID,
                ExpenseClaimStatus.REJECTED,
                ExpenseClaimStatus.CANCELLED,
            },
            allowed_transitions={
                (ExpenseClaimStatus.APPROVED, ExpenseClaimStatus.POSTED),
                (ExpenseClaimStatus.POSTED, ExpenseClaimStatus.PAID_PARTIAL),
                (ExpenseClaimStatus.POSTED, ExpenseClaimStatus.PAID),
                (ExpenseClaimStatus.PAID_PARTIAL, ExpenseClaimStatus.PAID),
            },
            label="employee expense claim",
        )
        self.claim_no = (self.claim_no or generate_expense_claim_no()).strip().upper()
        self.category = (self.category or "").strip()
        self.bill_no = (self.bill_no or "").strip()
        self.notes = (self.notes or "").strip()
        self.rejection_reason = (self.rejection_reason or "").strip()
        if self.branch_id is None:
            self.branch = getattr(self.employee, "branch", None) or _default_branch()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.claim_no


class EmployeeExpenseClaimPayment(AccountingTimeStampedModel):
    expense_claim = models.ForeignKey(
        EmployeeExpenseClaim,
        on_delete=models.PROTECT,
        related_name="payments",
    )
    payment_date = models.DateField(db_index=True)
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="employee_expense_claim_payments",
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        related_name="employee_expense_claim_payments",
    )
    reference_no = models.CharField(max_length=100, null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_employee_expense_claim_payment",
    )

    class Meta:
        db_table = "accounting_employee_expense_claim_payments"
        ordering = ["-payment_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["expense_claim", "payment_date"]),
            models.Index(fields=["branch", "payment_date"]),
        ]

    def clean(self):
        errors = {}
        if (self.amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["amount"] = "Claim payment amount must be greater than zero."
        if self.finance_account_id and not self.finance_account.is_active:
            errors["finance_account"] = "Finance account must be active."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _posted_reference_guard(self, label="employee expense claim payment")
        self.reference_no = (self.reference_no or "").strip() or None
        if self.branch_id is None:
            self.branch = (
                getattr(self.finance_account, "branch", None)
                or getattr(self.expense_claim, "branch", None)
                or _default_branch()
            )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"Claim Payment {self.id or 'new'}"


class MoneyMovement(AccountingTimeStampedModel):
    movement_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_movement_no,
    )
    movement_date = models.DateField(db_index=True)
    from_finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        related_name="outgoing_money_movements",
    )
    to_finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        related_name="incoming_money_movements",
    )
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    reference_no = models.CharField(max_length=100, null=True, blank=True, db_index=True)
    notes = models.TextField(blank=True, default="")
    status = models.CharField(
        max_length=10,
        choices=MoneyMovementStatus.choices,
        default=MoneyMovementStatus.DRAFT,
        db_index=True,
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_money_movement",
    )

    class Meta:
        db_table = "accounting_money_movements"
        ordering = ["-movement_date", "-created_at", "-id"]

    def clean(self):
        errors = {}
        if self.from_finance_account_id and self.to_finance_account_id:
            if self.from_finance_account_id == self.to_finance_account_id:
                errors["to_finance_account"] = "Source and destination finance accounts must be different."
        if (self.amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["amount"] = "Movement amount must be greater than zero."
        if self.status == MoneyMovementStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted money movements must reference a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={MoneyMovementStatus.POSTED, MoneyMovementStatus.CANCELLED},
            label="money movement",
        )
        self.movement_no = (
            self.movement_no or generate_movement_no()
        ).strip().upper()
        self.reference_no = (self.reference_no or "").strip() or None
        self.notes = (self.notes or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.movement_no


class VendorAdvanceAllocation(AccountingTimeStampedModel):
    """Part of a vendor advance used against a posted purchase bill.

    The advance already debited Accounts Payable when it was paid, so applying
    it moves no money and posts no journal — it only marks which bill the
    advance was used for, reducing that bill's outstanding.
    """

    vendor = models.ForeignKey(Vendor, on_delete=models.PROTECT, related_name="advance_allocations")
    advance = models.ForeignKey(
        "accounting.VendorSettlement",
        on_delete=models.PROTECT,
        related_name="advance_allocations",
    )
    purchase_bill = models.ForeignKey(
        "inventory.PurchaseBill",
        on_delete=models.PROTECT,
        related_name="vendor_advance_allocations",
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(MONEY_ZERO)])
    allocation_date = models.DateField(db_index=True)
    notes = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_vendor_advance_allocations"
        ordering = ["-allocation_date", "-id"]
        indexes = [models.Index(fields=["vendor", "allocation_date"])]


class VendorSettlement(AccountingTimeStampedModel):
    settlement_no = models.CharField(
        max_length=40,
        unique=True,
        db_index=True,
        default=generate_vendor_settlement_no,
    )
    vendor = models.ForeignKey(
        Vendor,
        on_delete=models.PROTECT,
        related_name="vendor_settlements",
    )
    settlement_date = models.DateField(db_index=True)
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="vendor_settlements",
    )
    finance_account = models.ForeignKey(
        FinanceAccount,
        on_delete=models.PROTECT,
        related_name="vendor_settlements",
    )
    reference_no = models.CharField(max_length=100, null=True, blank=True, db_index=True)
    notes = models.TextField(blank=True, default="")
    purchase_bill = models.ForeignKey(
        "inventory.PurchaseBill",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="vendor_settlements",
    )
    # Paid ahead of any bill (future purchases). Not capped by outstanding;
    # leaves the vendor with a debit (advance) balance until applied to bills.
    is_advance = models.BooleanField(default=False, db_index=True)
    status = models.CharField(
        max_length=12,
        choices=VendorSettlementStatus.choices,
        default=VendorSettlementStatus.DRAFT,
        db_index=True,
    )
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="vendor_settlement",
    )

    class Meta:
        db_table = "accounting_vendor_settlements"
        ordering = ["-settlement_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["vendor", "settlement_date"]),
            models.Index(fields=["status", "settlement_date"]),
            models.Index(fields=["branch", "settlement_date"]),
        ]

    def clean(self):
        errors = {}
        if (self.amount or MONEY_ZERO) <= MONEY_ZERO:
            errors["amount"] = "Settlement amount must be greater than zero."
        if self.status == VendorSettlementStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted vendor settlements must reference a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={VendorSettlementStatus.POSTED, VendorSettlementStatus.CANCELLED},
            label="vendor settlement",
        )
        self.settlement_no = (
            self.settlement_no or generate_vendor_settlement_no()
        ).strip().upper()
        self.reference_no = (self.reference_no or "").strip() or None
        self.notes = (self.notes or "").strip()
        if self.branch_id is None:
            self.branch = (
                getattr(self.finance_account, "branch", None)
                or getattr(self.purchase_bill, "branch", None)
                or _default_branch()
            )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.settlement_no


class AccountingBridgePosting(AccountingTimeStampedModel):
    source_model = models.CharField(max_length=100, db_index=True)
    source_id = models.CharField(max_length=100, db_index=True)
    purpose = models.CharField(max_length=100, db_index=True)
    voucher_type = models.CharField(max_length=50, null=True, blank=True, db_index=True)
    source_type = models.CharField(max_length=50, null=True, blank=True, db_index=True)
    source_reference = models.CharField(max_length=120, blank=True, default="", db_index=True)
    source_document_no = models.CharField(max_length=80, blank=True, default="")
    source_event_date = models.DateField(null=True, blank=True, db_index=True)
    trace_metadata = models.JSONField(default=dict, blank=True)
    journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        related_name="bridge_posting",
    )

    class Meta:
        db_table = "accounting_bridge_postings"
        ordering = ["-created_at", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["source_model", "source_id", "purpose"],
                name="accounting_bridge_unique_source_purpose",
            ),
        ]
        indexes = [
            models.Index(fields=["purpose", "source_type", "source_event_date"]),
            models.Index(fields=["voucher_type", "source_event_date"]),
        ]

    def save(self, *args, **kwargs):
        self.source_model = (self.source_model or "").strip()
        self.source_id = (self.source_id or "").strip()
        self.purpose = (self.purpose or "").strip().upper()
        self.voucher_type = (self.voucher_type or "").strip().upper() or None
        self.source_type = (self.source_type or "").strip().upper() or None
        self.source_reference = (self.source_reference or "").strip()
        self.source_document_no = (self.source_document_no or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.source_model}#{self.source_id}::{self.purpose}"


class TaxInvoice(AccountingTimeStampedModel):
    invoice_no = models.CharField(
        max_length=40,
        unique=True,
        null=True,
        blank=True,
        db_index=True,
    )
    invoice_date = models.DateField(db_index=True)
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="tax_invoices",
    )
    supplier_name = models.CharField(max_length=160)
    supplier_gstin = models.CharField(max_length=20, blank=True, default="")
    supplier_address = models.TextField(blank=True, default="")
    supplier_state_code = models.CharField(max_length=5, blank=True, default="")
    recipient_name = models.CharField(max_length=160)
    recipient_address = models.TextField(blank=True, default="")
    recipient_gstin = models.CharField(max_length=20, blank=True, default="")
    place_of_supply_state_code = models.CharField(max_length=5, blank=True, default="")
    supply_kind = models.CharField(
        max_length=10,
        choices=SupplyKind.choices,
        default=SupplyKind.INTRA,
        db_index=True,
    )
    subtotal_taxable = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    cgst_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    sgst_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    igst_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    total_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=10,
        choices=TaxDocumentStatus.choices,
        default=TaxDocumentStatus.DRAFT,
        db_index=True,
    )
    notes = models.TextField(blank=True, default="")
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cancelled_tax_invoices",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    cancel_reason = models.TextField(blank=True, default="")
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_tax_invoices",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_tax_invoice",
    )
    reversal_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="reversed_tax_invoice",
    )
    # INV-4 — IRN (Invoice Reference Number) issued by the GST e-invoice portal.
    # Once set, the invoice is e-invoice-locked and all financial fields become immutable.
    irn = models.CharField(
        max_length=64,
        blank=True,
        default="",
        unique=False,
        db_index=True,
        help_text="GST e-invoice IRN. Once set, invoice fields are immutable (INV-4).",
    )
    irn_generated_at = models.DateTimeField(
        null=True, blank=True,
        help_text="Timestamp when IRN was generated by the e-invoice portal.",
    )

    class Meta:
        db_table = "accounting_tax_invoices"
        ordering = ["-invoice_date", "-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "invoice_date"]),
            models.Index(fields=["supply_kind", "invoice_date"]),
        ]

    def clean(self):
        errors = {}
        tax_total = (self.cgst_amount or MONEY_ZERO) + (self.sgst_amount or MONEY_ZERO) + (
            self.igst_amount or MONEY_ZERO
        )
        expected_total = (self.subtotal_taxable or MONEY_ZERO) + tax_total
        if self.total_amount != expected_total:
            errors["total_amount"] = "Total amount must equal taxable subtotal plus GST."
        if self.status == TaxDocumentStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted tax invoices must reference a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={TaxDocumentStatus.APPROVED, TaxDocumentStatus.POSTED, TaxDocumentStatus.CANCELLED},
            allowed_transitions={
                (TaxDocumentStatus.APPROVED, TaxDocumentStatus.POSTED),
                (TaxDocumentStatus.APPROVED, TaxDocumentStatus.CANCELLED),
                (TaxDocumentStatus.POSTED, TaxDocumentStatus.CANCELLED),
            },
            label="tax invoice",
        )
        # INV-3 — once a TaxInvoice leaves DRAFT status all financial and identity
        # fields are write-protected (append-only amendment model).
        if self.pk:
            existing = TaxInvoice.objects.filter(pk=self.pk).values(
                "status", "subtotal_taxable", "cgst_amount", "sgst_amount",
                "igst_amount", "total_amount", "invoice_date", "supply_kind",
                "supplier_name", "supplier_gstin", "recipient_name", "recipient_gstin",
                "doc_series_id",
            ).first()
            if existing and existing["status"] != TaxDocumentStatus.DRAFT:
                locked = {
                    "subtotal_taxable", "cgst_amount", "sgst_amount", "igst_amount",
                    "total_amount", "invoice_date", "supply_kind",
                    "supplier_name", "supplier_gstin", "recipient_name", "recipient_gstin",
                    "doc_series_id",
                }
                for field in locked:
                    if getattr(self, field) != existing[field]:
                        from django.core.exceptions import ValidationError as _VE
                        raise _VE(
                            {field: f"TaxInvoice.{field} is immutable once the invoice leaves DRAFT status (INV-3)."}
                        )
        # INV-4 — once an IRN is assigned, all financial fields on this invoice are immutable.
        if self.pk and self.irn:
            existing = TaxInvoice.objects.filter(pk=self.pk).values(
                "irn", "subtotal_taxable", "cgst_amount", "sgst_amount",
                "igst_amount", "total_amount",
            ).first()
            if existing and existing["irn"] and existing["irn"] == self.irn:
                locked_fields = {
                    "subtotal_taxable", "cgst_amount", "sgst_amount",
                    "igst_amount", "total_amount",
                }
                for field in locked_fields:
                    if getattr(self, field) != existing[field]:
                        from django.core.exceptions import ValidationError
                        raise ValidationError(
                            {field: f"TaxInvoice.{field} is immutable once IRN is assigned (INV-4)."}
                        )
        self.invoice_no = (self.invoice_no or "").strip().upper() or None
        self.supplier_name = (self.supplier_name or "").strip()
        self.supplier_gstin = (self.supplier_gstin or "").strip().upper()
        self.supplier_address = (self.supplier_address or "").strip()
        self.supplier_state_code = (self.supplier_state_code or "").strip().upper()
        self.recipient_name = (self.recipient_name or "").strip()
        self.recipient_address = (self.recipient_address or "").strip()
        self.recipient_gstin = (self.recipient_gstin or "").strip().upper()
        self.place_of_supply_state_code = (
            (self.place_of_supply_state_code or "").strip().upper()
        )
        self.notes = (self.notes or "").strip()
        self.cancel_reason = (self.cancel_reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.invoice_no or f"Tax Invoice {self.id}"


class TaxInvoiceLine(AccountingTimeStampedModel):
    tax_invoice = models.ForeignKey(
        TaxInvoice,
        on_delete=models.CASCADE,
        related_name="lines",
    )
    description = models.CharField(max_length=255)
    hsn_sac = models.CharField(max_length=20, blank=True, default="")
    quantity = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    taxable_value = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    gst_rate = models.DecimalField(
        max_digits=6,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    cgst_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    sgst_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    igst_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    line_total = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )

    class Meta:
        db_table = "accounting_tax_invoice_lines"
        ordering = ["id"]

    def clean(self):
        errors = {}
        expected_total = (
            (self.taxable_value or MONEY_ZERO)
            + (self.cgst_amount or MONEY_ZERO)
            + (self.sgst_amount or MONEY_ZERO)
            + (self.igst_amount or MONEY_ZERO)
        )
        if self.line_total != expected_total:
            errors["line_total"] = "Line total must equal taxable value plus GST."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.description = (self.description or "").strip()
        self.hsn_sac = (self.hsn_sac or "").strip().upper()
        self.full_clean()
        super().save(*args, **kwargs)


class CreditNote(AccountingTimeStampedModel):
    note_no = models.CharField(
        max_length=40,
        unique=True,
        null=True,
        blank=True,
        db_index=True,
    )
    note_date = models.DateField(db_index=True)
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="credit_notes",
    )
    original_invoice = models.ForeignKey(
        TaxInvoice,
        on_delete=models.PROTECT,
        related_name="credit_notes",
    )
    reason = models.TextField(blank=True, default="")
    taxable_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    tax_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    total_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=10,
        choices=TaxDocumentStatus.choices,
        default=TaxDocumentStatus.DRAFT,
        db_index=True,
    )
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cancelled_credit_notes",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    cancel_reason = models.TextField(blank=True, default="")
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_credit_notes",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_credit_note",
    )
    reversal_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="reversed_credit_note",
    )

    class Meta:
        db_table = "accounting_credit_notes"
        ordering = ["-note_date", "-created_at", "-id"]

    def clean(self):
        errors = {}
        expected_total = (self.taxable_adjustment or MONEY_ZERO) + (
            self.tax_adjustment or MONEY_ZERO
        )
        if self.total_adjustment != expected_total:
            errors["total_adjustment"] = "Total adjustment must equal taxable and tax adjustments."
        if self.status == TaxDocumentStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted credit notes must reference a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={TaxDocumentStatus.APPROVED, TaxDocumentStatus.POSTED, TaxDocumentStatus.CANCELLED},
            allowed_transitions={
                (TaxDocumentStatus.APPROVED, TaxDocumentStatus.POSTED),
                (TaxDocumentStatus.APPROVED, TaxDocumentStatus.CANCELLED),
                (TaxDocumentStatus.POSTED, TaxDocumentStatus.CANCELLED),
            },
            label="credit note",
        )
        self.note_no = (self.note_no or "").strip().upper() or None
        self.reason = (self.reason or "").strip()
        self.cancel_reason = (self.cancel_reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class DebitNote(AccountingTimeStampedModel):
    note_no = models.CharField(
        max_length=40,
        unique=True,
        null=True,
        blank=True,
        db_index=True,
    )
    note_date = models.DateField(db_index=True)
    doc_series = models.ForeignKey(
        DocumentSequence,
        on_delete=models.PROTECT,
        related_name="debit_notes",
    )
    original_invoice = models.ForeignKey(
        TaxInvoice,
        on_delete=models.PROTECT,
        related_name="debit_notes",
    )
    reason = models.TextField(blank=True, default="")
    taxable_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    tax_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=MONEY_ZERO,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    total_adjustment = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(MONEY_ZERO)],
    )
    status = models.CharField(
        max_length=10,
        choices=TaxDocumentStatus.choices,
        default=TaxDocumentStatus.DRAFT,
        db_index=True,
    )
    cancelled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cancelled_debit_notes",
    )
    cancelled_at = models.DateTimeField(null=True, blank=True, db_index=True)
    cancel_reason = models.TextField(blank=True, default="")
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="approved_debit_notes",
    )
    approved_at = models.DateTimeField(null=True, blank=True, db_index=True)
    posted_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="posted_debit_note",
    )
    reversal_journal_entry = models.OneToOneField(
        JournalEntry,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="reversed_debit_note",
    )

    class Meta:
        db_table = "accounting_debit_notes"
        ordering = ["-note_date", "-created_at", "-id"]

    def clean(self):
        errors = {}
        expected_total = (self.taxable_adjustment or MONEY_ZERO) + (
            self.tax_adjustment or MONEY_ZERO
        )
        if self.total_adjustment != expected_total:
            errors["total_adjustment"] = "Total adjustment must equal taxable and tax adjustments."
        if self.status == TaxDocumentStatus.POSTED and not self.posted_journal_entry_id:
            errors["posted_journal_entry"] = "Posted debit notes must reference a journal entry."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        _immutable_status_guard(
            self,
            immutable_statuses={TaxDocumentStatus.APPROVED, TaxDocumentStatus.POSTED, TaxDocumentStatus.CANCELLED},
            allowed_transitions={
                (TaxDocumentStatus.APPROVED, TaxDocumentStatus.POSTED),
                (TaxDocumentStatus.APPROVED, TaxDocumentStatus.CANCELLED),
                (TaxDocumentStatus.POSTED, TaxDocumentStatus.CANCELLED),
            },
            label="debit note",
        )
        self.note_no = (self.note_no or "").strip().upper() or None
        self.reason = (self.reason or "").strip()
        self.cancel_reason = (self.cancel_reason or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class ExportPackJob(AccountingTimeStampedModel):
    pack_type = models.CharField(
        max_length=30,
        choices=ExportPackType.choices,
        default=ExportPackType.ITR_HANDOFF,
        db_index=True,
    )
    financial_year = models.CharField(max_length=9, blank=True, default="")
    start_date = models.DateField(null=True, blank=True)
    end_date = models.DateField(null=True, blank=True)
    status = models.CharField(
        max_length=10,
        choices=ExportPackStatus.choices,
        default=ExportPackStatus.QUEUED,
        db_index=True,
    )
    file_path = models.CharField(max_length=500, blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="created_export_pack_jobs",
    )
    error_message = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_export_pack_jobs"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["pack_type", "status"]),
            models.Index(fields=["financial_year", "status"]),
        ]

    def save(self, *args, **kwargs):
        self.financial_year = (self.financial_year or "").strip()
        self.file_path = (self.file_path or "").strip()
        self.error_message = (self.error_message or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


# =============================================================================
# KYC Document storage for Vendor and Staff (additive, non-breaking)
# =============================================================================

class KycDocumentGenericStatus(models.TextChoices):
    SUBMITTED = "SUBMITTED", "Submitted"
    PENDING = "PENDING", "Pending Review"
    APPROVED = "APPROVED", "Approved"
    REJECTED = "REJECTED", "Rejected"
    RESUBMISSION_REQUIRED = "RESUBMISSION_REQUIRED", "Resubmission Required"


class VendorKycDocumentType(models.TextChoices):
    AADHAAR = "AADHAAR", "Aadhaar Card"
    PAN = "PAN", "PAN Card"
    PASSPORT = "PASSPORT", "Passport"
    DRIVING_LICENSE = "DRIVING_LICENSE", "Driving License"
    VOTER_ID = "VOTER_ID", "Voter ID"
    GST_CERTIFICATE = "GST_CERTIFICATE", "GST Certificate"
    BANK_PROOF = "BANK_PROOF", "Bank Proof"
    INCORPORATION_CERTIFICATE = "INCORPORATION_CERTIFICATE", "Incorporation Certificate"
    OTHER = "OTHER", "Other"


def _vendor_kyc_upload_to(instance, filename: str) -> str:
    from pathlib import Path
    from uuid import uuid4
    ext = Path(filename or "").suffix.lower() or ".bin"
    vendor_id = getattr(instance, "vendor_id", None)
    doc_type = (getattr(instance, "document_type", "") or "kyc").strip().lower()
    token = uuid4().hex[:12]
    identity = f"vendor-{vendor_id}" if vendor_id else "vendor"
    return f"vendors/kyc/{identity}/{doc_type}-{token}{ext}"


class VendorKycDocument(AccountingTimeStampedModel):
    """KYC document uploaded for a Vendor."""

    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.CASCADE,
        related_name="kyc_documents",
    )
    document_type = models.CharField(
        max_length=30,
        choices=VendorKycDocumentType.choices,
        default=VendorKycDocumentType.OTHER,
        db_index=True,
    )
    category = models.CharField(max_length=30, blank=True, default="", db_index=True)
    document_reference = models.CharField(max_length=80, blank=True, default="")
    file = models.FileField(upload_to=_vendor_kyc_upload_to)
    original_filename = models.CharField(max_length=255, blank=True, default="")
    content_type = models.CharField(max_length=100, blank=True, default="")
    file_size = models.PositiveBigIntegerField(default=0)
    notes = models.TextField(blank=True, default="")
    status = models.CharField(
        max_length=30,
        choices=KycDocumentGenericStatus.choices,
        default=KycDocumentGenericStatus.SUBMITTED,
        db_index=True,
    )
    upload_source = models.CharField(max_length=30, blank=True, default="", db_index=True)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="uploaded_vendor_kyc_documents",
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_vendor_kyc_documents",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    expiry_date = models.DateField(null=True, blank=True, db_index=True)
    rejection_reason = models.TextField(blank=True, default="")
    resubmission_of = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="resubmissions",
    )

    class Meta:
        db_table = "accounting_vendor_kyc_documents"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["vendor", "status"]),
            models.Index(fields=["vendor", "document_type"]),
        ]

    def clean(self):
        errors = {}
        if not self.vendor_id:
            errors["vendor"] = "Vendor is required."
        if not self.file:
            errors["file"] = "Document file is required."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        from pathlib import Path
        if self.file:
            self.original_filename = (
                self.original_filename or Path(getattr(self.file, "name", "")).name
            )[:255]
            self.file_size = int(getattr(self.file, "size", None) or self.file_size or 0)
            ct = getattr(self.file, "content_type", "") or ""
            if ct:
                self.content_type = ct[:100]
        self.notes = (self.notes or "").strip()
        self.rejection_reason = (self.rejection_reason or "").strip()
        self.document_reference = (self.document_reference or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"VendorKYC {self.document_type} for vendor {self.vendor_id} [{self.status}]"


class StaffKycDocumentType(models.TextChoices):
    AADHAAR = "AADHAAR", "Aadhaar Card"
    PAN = "PAN", "PAN Card"
    PASSPORT = "PASSPORT", "Passport"
    DRIVING_LICENSE = "DRIVING_LICENSE", "Driving License"
    VOTER_ID = "VOTER_ID", "Voter ID"
    BANK_PROOF = "BANK_PROOF", "Bank Proof"
    OTHER = "OTHER", "Other"


def _staff_kyc_upload_to(instance, filename: str) -> str:
    from pathlib import Path
    from uuid import uuid4
    ext = Path(filename or "").suffix.lower() or ".bin"
    employee_id = getattr(instance, "employee_id", None)
    doc_type = (getattr(instance, "document_type", "") or "kyc").strip().lower()
    token = uuid4().hex[:12]
    identity = f"staff-{employee_id}" if employee_id else "staff"
    return f"staff/kyc/{identity}/{doc_type}-{token}{ext}"


class StaffKycDocument(AccountingTimeStampedModel):
    """KYC document uploaded for a staff member (EmployeeProfile)."""

    employee = models.ForeignKey(
        "accounting.EmployeeProfile",
        on_delete=models.CASCADE,
        related_name="kyc_documents",
    )
    document_type = models.CharField(
        max_length=30,
        choices=StaffKycDocumentType.choices,
        default=StaffKycDocumentType.OTHER,
        db_index=True,
    )
    category = models.CharField(max_length=30, blank=True, default="", db_index=True)
    document_reference = models.CharField(max_length=80, blank=True, default="")
    file = models.FileField(upload_to=_staff_kyc_upload_to)
    original_filename = models.CharField(max_length=255, blank=True, default="")
    content_type = models.CharField(max_length=100, blank=True, default="")
    file_size = models.PositiveBigIntegerField(default=0)
    notes = models.TextField(blank=True, default="")
    status = models.CharField(
        max_length=30,
        choices=KycDocumentGenericStatus.choices,
        default=KycDocumentGenericStatus.SUBMITTED,
        db_index=True,
    )
    upload_source = models.CharField(max_length=30, blank=True, default="", db_index=True)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="uploaded_staff_kyc_documents",
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_staff_kyc_documents",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    expiry_date = models.DateField(null=True, blank=True, db_index=True)
    rejection_reason = models.TextField(blank=True, default="")
    resubmission_of = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="resubmissions",
    )

    class Meta:
        db_table = "accounting_staff_kyc_documents"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["employee", "status"]),
            models.Index(fields=["employee", "document_type"]),
        ]

    def clean(self):
        errors = {}
        if not self.employee_id:
            errors["employee"] = "Employee is required."
        if not self.file:
            errors["file"] = "Document file is required."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        from pathlib import Path
        if self.file:
            self.original_filename = (
                self.original_filename or Path(getattr(self.file, "name", "")).name
            )[:255]
            self.file_size = int(getattr(self.file, "size", None) or self.file_size or 0)
            ct = getattr(self.file, "content_type", "") or ""
            if ct:
                self.content_type = ct[:100]
        self.notes = (self.notes or "").strip()
        self.rejection_reason = (self.rejection_reason or "").strip()
        self.document_reference = (self.document_reference or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"StaffKYC {self.document_type} for employee {self.employee_id} [{self.status}]"


# ─────────────────────────────────────────────────────────────────────────────
# TDS / TCS Compliance models
# ─────────────────────────────────────────────────────────────────────────────

class TDSSection(models.TextChoices):
    SEC_194C = "194C", "194C – Contractor/Sub-contractor"
    SEC_194I = "194I", "194I – Rent"
    SEC_194J = "194J", "194J – Professional/Technical Services"
    SEC_194H = "194H", "194H – Commission/Brokerage"
    SEC_194A = "194A", "194A – Interest (non-bank)"
    SEC_194Q = "194Q", "194Q – Purchase of Goods"
    OTHER = "OTHER", "Other"


class TDSDeductionStatus(models.TextChoices):
    PENDING = "PENDING", "Pending Deposit"
    DEPOSITED = "DEPOSITED", "Deposited to Govt"
    FILED = "FILED", "Filed in Return"


class TDSDeduction(AccountingTimeStampedModel):
    """Records TDS deducted on vendor payments per Section."""

    vendor = models.ForeignKey(
        "accounting.Vendor",
        on_delete=models.PROTECT,
        related_name="tds_deductions",
    )
    section = models.CharField(max_length=20, choices=TDSSection.choices, default=TDSSection.OTHER, db_index=True)
    transaction_date = models.DateField(db_index=True)
    gross_amount = models.DecimalField(max_digits=14, decimal_places=2)
    tds_rate = models.DecimalField(max_digits=5, decimal_places=2, help_text="Rate %")
    tds_amount = models.DecimalField(max_digits=14, decimal_places=2)
    net_amount = models.DecimalField(max_digits=14, decimal_places=2)
    reference_no = models.CharField(max_length=80, blank=True, default="")
    challan_no = models.CharField(max_length=80, blank=True, default="")
    deposit_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=TDSDeductionStatus.choices, default=TDSDeductionStatus.PENDING, db_index=True)
    financial_year = models.CharField(max_length=10, blank=True, default="", db_index=True)
    quarter = models.CharField(max_length=4, blank=True, default="", db_index=True)
    notes = models.TextField(blank=True, default="")
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="recorded_tds_deductions",
    )

    class Meta:
        db_table = "accounting_tds_deductions"
        ordering = ["-transaction_date", "-id"]

    def __str__(self):
        return f"TDS {self.section} ₹{self.tds_amount} on {self.transaction_date}"


class TCSSection(models.TextChoices):
    SEC_206C1H = "206C(1H)", "206C(1H) – Sale of Goods (>₹50L)"
    SEC_206C1 = "206C(1)", "206C(1) – Timber/Forest/Scrap"
    SEC_206CCA = "206CCA", "206CCA – Non-filer higher rate"
    OTHER = "OTHER", "Other"


class TCSCollectionStatus(models.TextChoices):
    PENDING = "PENDING", "Pending Deposit"
    DEPOSITED = "DEPOSITED", "Deposited to Govt"
    FILED = "FILED", "Filed in Return"


class TCSCollection(AccountingTimeStampedModel):
    """Records TCS collected from customers on high-value contracts."""

    customer_name = models.CharField(max_length=200, db_index=True)
    customer_pan = models.CharField(max_length=20, blank=True, default="")
    section = models.CharField(max_length=20, choices=TCSSection.choices, default=TCSSection.OTHER, db_index=True)
    transaction_date = models.DateField(db_index=True)
    sale_amount = models.DecimalField(max_digits=14, decimal_places=2)
    tcs_rate = models.DecimalField(max_digits=5, decimal_places=2, help_text="Rate %")
    tcs_amount = models.DecimalField(max_digits=14, decimal_places=2)
    reference_no = models.CharField(max_length=80, blank=True, default="")
    challan_no = models.CharField(max_length=80, blank=True, default="")
    deposit_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=TCSCollectionStatus.choices, default=TCSCollectionStatus.PENDING, db_index=True)
    financial_year = models.CharField(max_length=10, blank=True, default="", db_index=True)
    quarter = models.CharField(max_length=4, blank=True, default="", db_index=True)
    notes = models.TextField(blank=True, default="")
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="recorded_tcs_collections",
    )

    class Meta:
        db_table = "accounting_tcs_collections"
        ordering = ["-transaction_date", "-id"]

    def __str__(self):
        return f"TCS {self.section} ₹{self.tcs_amount} from {self.customer_name} on {self.transaction_date}"


# ─────────────────────────────────────────────────────────────────────────────
# Core Finance Gaps: IFRS-16 Lease, Cost Centre, Depreciation, Deferred Tax
# ─────────────────────────────────────────────────────────────────────────────

class CostCentre(models.Model):
    """Cost centre for P&L allocation by branch/team/department."""
    code = models.CharField(max_length=20, unique=True, db_index=True)
    name = models.CharField(max_length=100)
    centre_type = models.CharField(
        max_length=20,
        choices=[("BRANCH", "Branch"), ("TEAM", "Team"), ("DEPT", "Department")],
        db_index=True,
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="cost_centres",
    )
    manager = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="managed_cost_centres",
    )
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "accounting_cost_centres"
        ordering = ["code"]

    def __str__(self):
        return f"{self.code} — {self.name}"


class LeaseContractType(models.TextChoices):
    OPERATING = "OPERATING", "Operating Lease"
    FINANCE = "FINANCE", "Finance Lease"
    EQUIPMENT = "EQUIPMENT", "Equipment Lease"


class LeaseContract(models.Model):
    """IFRS-16 lease contracts with ROU asset & lease liability."""
    subscription = models.OneToOneField(
        "contracts.Subscription",
        on_delete=models.CASCADE,
        related_name="lease_contract",
    )
    lease_type = models.CharField(
        max_length=20,
        choices=LeaseContractType.choices,
        default=LeaseContractType.FINANCE,
        db_index=True,
    )
    asset_description = models.CharField(max_length=200)
    lease_start_date = models.DateField(db_index=True)
    lease_end_date = models.DateField(db_index=True)
    lease_term_months = models.PositiveIntegerField()
    monthly_lease_payment = models.DecimalField(max_digits=14, decimal_places=2)
    discount_rate = models.DecimalField(max_digits=5, decimal_places=2, help_text="Interest rate %")

    # IFRS-16 computed fields
    rou_asset_amount = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    initial_lease_liability = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)

    # GL Accounts
    rou_asset_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="rou_asset_leases",
        limit_choices_to={"account_type": "ASSET"},
    )
    lease_liability_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="lease_liability_records",
        limit_choices_to={"account_type": "LIABILITY"},
    )
    lease_expense_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="lease_expense_records",
        limit_choices_to={"account_type": "EXPENSE"},
    )
    lease_payment_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="lease_payment_records",
        limit_choices_to={"account_type": "ASSET"},
        help_text="Cash/bank/payment clearing account credited when lease payments are posted.",
    )

    status = models.CharField(
        max_length=20,
        choices=[("ACTIVE", "Active"), ("COMPLETED", "Completed"), ("TERMINATED", "Terminated")],
        default="ACTIVE",
        db_index=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "accounting_lease_contracts"
        ordering = ["-lease_start_date"]

    def __str__(self):
        return f"Lease: {self.asset_description} ({self.lease_start_date} - {self.lease_end_date})"


class LeaseSchedule(models.Model):
    """Monthly lease payment schedule with liability & interest breakdown."""
    lease = models.ForeignKey(LeaseContract, on_delete=models.CASCADE, related_name="payment_schedule")
    month_number = models.PositiveIntegerField()  # 1-based
    payment_date = models.DateField(db_index=True)
    opening_liability = models.DecimalField(max_digits=14, decimal_places=2)
    interest_expense = models.DecimalField(max_digits=14, decimal_places=2)
    payment_amount = models.DecimalField(max_digits=14, decimal_places=2)
    closing_liability = models.DecimalField(max_digits=14, decimal_places=2)
    rou_depreciation = models.DecimalField(max_digits=14, decimal_places=2)  # Straight-line over term
    gl_posted = models.BooleanField(default=False, db_index=True)
    gl_entry = models.ForeignKey(
        "JournalEntry",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="lease_schedules",
    )

    class Meta:
        db_table = "accounting_lease_schedules"
        unique_together = ("lease", "month_number")
        ordering = ["lease", "month_number"]

    def __str__(self):
        return f"Lease {self.lease.id} Month {self.month_number}: {self.payment_date}"


class FixedAssetType(models.TextChoices):
    PLANT_MACHINERY = "PLANT_MACHINERY", "Plant & Machinery"
    BUILDING = "BUILDING", "Building"
    FURNITURE_FIXTURES = "FURNITURE_FIXTURES", "Furniture & Fixtures"
    VEHICLES = "VEHICLES", "Vehicles"
    COMPUTERS = "COMPUTERS", "Computers & IT Equipment"
    OTHER = "OTHER", "Other"


class FixedAssetDepreciation(models.Model):
    """Fixed asset depreciation schedule."""
    asset_code = models.CharField(max_length=20, unique=True, db_index=True)
    asset_name = models.CharField(max_length=100)
    asset_type = models.CharField(max_length=30, choices=FixedAssetType.choices, db_index=True)
    acquisition_date = models.DateField(db_index=True)
    acquisition_cost = models.DecimalField(max_digits=14, decimal_places=2)
    useful_life_years = models.PositiveIntegerField()
    depreciation_rate = models.DecimalField(max_digits=5, decimal_places=2, help_text="Annual %")
    depreciation_method = models.CharField(
        max_length=20,
        choices=[("STRAIGHT_LINE", "Straight-line"), ("DECLINING_BALANCE", "Declining Balance")],
        default="STRAIGHT_LINE",
    )
    salvage_value = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    accumulated_depreciation = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    net_book_value = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)

    # GL Accounts
    asset_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        related_name="fixed_assets",
        limit_choices_to={"account_type": "ASSET"},
    )
    accumulated_depreciation_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        related_name="accumulated_depreciation",
        limit_choices_to={"account_type": "ASSET"},
    )
    depreciation_expense_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        related_name="depreciation_expenses",
        limit_choices_to={"account_type": "EXPENSE"},
    )

    status = models.CharField(
        max_length=20,
        choices=[("ACTIVE", "Active"), ("FULLY_DEPRECIATED", "Fully Depreciated"), ("DISPOSED", "Disposed")],
        default="ACTIVE",
        db_index=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "accounting_fixed_assets"
        ordering = ["-acquisition_date"]

    def __str__(self):
        return f"{self.asset_code} — {self.asset_name}"


class DepreciationSchedule(models.Model):
    """Monthly/annual depreciation entry for an asset."""
    asset = models.ForeignKey(FixedAssetDepreciation, on_delete=models.CASCADE, related_name="depreciation_schedule")
    period_start = models.DateField(db_index=True)
    period_end = models.DateField()
    opening_net_book_value = models.DecimalField(max_digits=14, decimal_places=2)
    depreciation_expense = models.DecimalField(max_digits=14, decimal_places=2)
    closing_net_book_value = models.DecimalField(max_digits=14, decimal_places=2)
    gl_posted = models.BooleanField(default=False, db_index=True)
    gl_entry = models.ForeignKey(
        "JournalEntry",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="depreciation_schedules",
    )

    class Meta:
        db_table = "accounting_depreciation_schedules"
        unique_together = ("asset", "period_start", "period_end")
        ordering = ["asset", "-period_start"]

    def __str__(self):
        return f"{self.asset.asset_code} Depreciation {self.period_start} - {self.period_end}"


class DeferredTaxType(models.TextChoices):
    ASSET = "ASSET", "Deferred Tax Asset"
    LIABILITY = "LIABILITY", "Deferred Tax Liability"


class DeferredTax(models.Model):
    """Track temporary differences causing deferred tax."""
    code = models.CharField(max_length=20, unique=True, db_index=True)
    description = models.CharField(max_length=200)
    tax_type = models.CharField(max_length=20, choices=DeferredTaxType.choices, db_index=True)
    originating_date = models.DateField(db_index=True)
    book_amount = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    tax_amount = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    temporary_difference = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    tax_rate = models.DecimalField(max_digits=5, decimal_places=2)  # Tax rate %
    dta_dtl_amount = models.DecimalField(max_digits=14, decimal_places=2, default=MONEY_ZERO)
    expected_reversal_year = models.PositiveIntegerField(null=True, blank=True)
    status = models.CharField(
        max_length=20,
        choices=[("ACTIVE", "Active"), ("REVERSED", "Reversed")],
        default="ACTIVE",
        db_index=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "accounting_deferred_tax"
        ordering = ["-originating_date"]

    def __str__(self):
        return f"{self.code} — {self.description}"


class CostAllocationRule(models.Model):
    """Rule to allocate expenses to cost centres."""
    code = models.CharField(max_length=20, unique=True, db_index=True)
    name = models.CharField(max_length=100)
    source_account = models.ForeignKey(
        "ChartOfAccount",
        on_delete=models.PROTECT,
        related_name="cost_allocation_rules",
        limit_choices_to={"account_type": "EXPENSE"},
    )
    allocation_method = models.CharField(
        max_length=20,
        choices=[
            ("EQUAL", "Equal split"),
            ("PERCENTAGE", "Percentage split"),
            ("DRIVER", "Cost driver (headcount, revenue, etc)"),
        ],
        default="EQUAL",
    )
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "accounting_cost_allocation_rules"
        ordering = ["code"]

    def __str__(self):
        return f"{self.code} — {self.name}"


class CostAllocationDetail(models.Model):
    """Percentage/amount split for each cost centre."""
    rule = models.ForeignKey(CostAllocationRule, on_delete=models.CASCADE, related_name="detail_lines")
    cost_centre = models.ForeignKey(CostCentre, on_delete=models.PROTECT, related_name="cost_allocations")
    allocation_percentage = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0.00"))
    allocation_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)

    class Meta:
        db_table = "accounting_cost_allocation_details"
        unique_together = ("rule", "cost_centre")
        ordering = ["rule", "cost_centre"]

    def __str__(self):
        return f"{self.rule.code} → {self.cost_centre.code} ({self.allocation_percentage}%)"


class BridgePostingApproval(AccountingTimeStampedModel):
    """Admin approval gate for bridge posting workflows that require explicit sign-off."""

    event_key = models.CharField(max_length=100, unique=True)
    is_approved = models.BooleanField(default=False)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="bridge_posting_approvals",
    )
    approved_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="bridge_posting_revocations",
    )
    revoked_at = models.DateTimeField(null=True, blank=True)
    reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "accounting_bridge_posting_approvals"
        ordering = ["event_key"]

    def __str__(self):
        state = "approved" if self.is_approved else "not approved"
        return f"{self.event_key} ({state})"


class CustomerOpeningOutstanding(AccountingTimeStampedModel):
    """Opening receivable balance migrated from a previous system (e.g. BillBook)."""

    customer = models.ForeignKey(
        "customers.Customer",
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="opening_outstandings",
    )
    customer_name = models.CharField(max_length=150, db_index=True)
    phone = models.CharField(max_length=20, blank=True, default="")
    outstanding_amount = models.DecimalField(
        max_digits=12, decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    collected_amount = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0.00"),
        help_text="Sum of real collections posted against this opening receivable.",
    )
    entry_date = models.DateField(db_index=True)
    outstanding_due_date = models.DateField(null=True, blank=True, db_index=True)
    collection_schedule_notes = models.TextField(blank=True, default="")
    penalty_enabled = models.BooleanField(default=False)
    penalty_mode = models.CharField(
        max_length=24,
        choices=[
            ("MANUAL_ONLY", "Manual Only"),
            ("FIXED", "Fixed Amount"),
            ("PERCENT", "Percentage of Balance"),
            ("DAILY_FIXED", "Daily Fixed Rate"),
        ],
        default="MANUAL_ONLY",
    )
    penalty_rate_or_amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0.00"),
        validators=[MinValueValidator(Decimal("0.00"))],
    )
    penalty_grace_days = models.PositiveIntegerField(default=0)
    penalty_notes = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")
    is_settled = models.BooleanField(default=False, db_index=True)
    settled_at = models.DateTimeField(null=True, blank=True)
    admin_verified = models.BooleanField(default=False, db_index=True)
    admin_verified_at = models.DateTimeField(null=True, blank=True)
    admin_verified_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="verified_opening_outstandings",
    )
    admin_verification_notes = models.TextField(blank=True, default="")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="customer_opening_outstandings",
    )
    migration_row = models.ForeignKey(
        "migration_center.MigrationStagingRow",
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="customer_opening_outstandings",
    )

    class Meta:
        db_table = "accounting_customer_opening_outstandings"
        ordering = ["-entry_date", "customer_name"]

    def __str__(self):
        return f"{self.customer_name} - {self.outstanding_amount}"

    @property
    def balance_remaining(self) -> Decimal:
        """Amount still to be collected (original minus collections)."""
        remaining = (self.outstanding_amount or Decimal("0.00")) - (self.collected_amount or Decimal("0.00"))
        return remaining if remaining > Decimal("0.00") else Decimal("0.00")


class LegacyReceivableCollection(AccountingTimeStampedModel):
    """One real money-in payment posted against a legacy opening receivable.

    Each row carries the accounting journal that debits the chosen cash/bank/UPI
    finance account and credits Accounts Receivable, giving old-customer
    collections the same ledger footprint as new-customer collections and a
    full-proof settlement history.
    """

    collection_no = models.CharField(
        max_length=40, unique=True, default=generate_legacy_receivable_collection_no,
    )
    receivable = models.ForeignKey(
        "accounting.CustomerOpeningOutstanding",
        on_delete=models.PROTECT,
        related_name="collections",
    )
    amount = models.DecimalField(
        max_digits=12, decimal_places=2,
        validators=[MinValueValidator(Decimal("0.01"))],
    )
    payment_method = models.CharField(max_length=20, default="CASH")
    finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        null=True, blank=True,
        on_delete=models.PROTECT,
        related_name="legacy_receivable_collections",
    )
    posted_journal_entry = models.ForeignKey(
        "accounting.JournalEntry",
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="legacy_receivable_collections",
    )
    branch = models.ForeignKey(
        "branch_control.Branch",
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="legacy_receivable_collections",
    )
    cash_counter = models.ForeignKey(
        "branch_control.CashCounter",
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="legacy_receivable_collections",
    )
    receipt_date = models.DateField(null=True, blank=True)
    reference_no = models.CharField(max_length=100, blank=True, default="")
    notes = models.TextField(blank=True, default="")
    collected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True, blank=True,
        on_delete=models.SET_NULL,
        related_name="legacy_receivable_collections",
    )

    class Meta:
        db_table = "accounting_legacy_receivable_collections"
        ordering = ["-created_at", "-id"]

    def __str__(self):
        return f"{self.collection_no} - {self.amount}"


class UnifiedPayableIdempotencyStatus(models.TextChoices):
    PENDING = "PENDING", "Pending"
    COMPLETED = "COMPLETED", "Completed"

class UnifiedPayableIdempotency(AccountingTimeStampedModel):
    """
    Binds an optional client idempotency key to at most one successful unified payable
    response per user.
    """
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="unified_payable_idempotency_keys",
    )
    key = models.CharField(max_length=160)
    fingerprint = models.CharField(max_length=64)
    status = models.CharField(
        max_length=16,
        choices=UnifiedPayableIdempotencyStatus.choices,
        default=UnifiedPayableIdempotencyStatus.PENDING,
        db_index=True,
    )
    response_body = models.JSONField(default=dict, blank=True)
    response_status = models.PositiveSmallIntegerField(default=200)

    class Meta:
        db_table = "unified_payable_idempotency"
        unique_together = (("user", "key"),)


# ── Owner Fund Injection ─────────────────────────────────────────────────────

OWNER_CAPITAL_SYSTEM_CODE = "OWNER_CAPITAL_EQUITY"
OWNER_LOAN_SYSTEM_CODE = "OWNER_LOAN_LIABILITY"


class OwnerFundInjectionType(models.TextChoices):
    CAPITAL = "CAPITAL", "Capital Injection (non-repayable)"
    LOAN = "LOAN", "Owner Loan (repayable)"


class OwnerFundInjectionStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    POSTED = "POSTED", "Posted"


class OwnerLoanInterestType(models.TextChoices):
    FLAT = "FLAT", "Flat Rate"
    REDUCING = "REDUCING", "Reducing Balance"
    NONE = "NONE", "Interest-Free"


class OwnerLoanRepaymentFrequency(models.TextChoices):
    MONTHLY = "MONTHLY", "Monthly"
    QUARTERLY = "QUARTERLY", "Quarterly"
    LUMP_SUM = "LUMP_SUM", "Lump Sum at End"


class OwnerFundInjection(AccountingTimeStampedModel):
    """Owner injects personal funds into the business — as equity or a loan."""

    injection_type = models.CharField(
        max_length=20, choices=OwnerFundInjectionType.choices
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    date = models.DateField()
    finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.PROTECT,
        related_name="owner_fund_injections",
    )
    description = models.TextField(blank=True)
    reference = models.CharField(max_length=120, blank=True)
    status = models.CharField(
        max_length=20,
        choices=OwnerFundInjectionStatus.choices,
        default=OwnerFundInjectionStatus.DRAFT,
        db_index=True,
    )
    posted_journal_entry = models.ForeignKey(
        "accounting.JournalEntry",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="owner_fund_injections",
    )
    loan_outstanding = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0.00")
    )
    # Loan-specific fields (null for CAPITAL injections)
    tenure_months = models.PositiveIntegerField(null=True, blank=True)
    interest_rate = models.DecimalField(
        max_digits=6, decimal_places=2, null=True, blank=True,
        help_text="Annual interest rate in %"
    )
    interest_type = models.CharField(
        max_length=10,
        choices=OwnerLoanInterestType.choices,
        default=OwnerLoanInterestType.NONE,
        blank=True,
    )
    repayment_frequency = models.CharField(
        max_length=20,
        choices=OwnerLoanRepaymentFrequency.choices,
        default=OwnerLoanRepaymentFrequency.MONTHLY,
        blank=True,
    )
    repayment_start_date = models.DateField(null=True, blank=True)
    total_interest = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0.00")
    )
    performed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )

    class Meta:
        db_table = "owner_fund_injection"
        ordering = ["-date", "-id"]

    def __str__(self):
        return f"{self.get_injection_type_display()} ₹{self.amount} on {self.date}"


class OwnerLoanRepayment(AccountingTimeStampedModel):
    """Records a repayment against an owner loan injection."""

    injection = models.ForeignKey(
        OwnerFundInjection,
        on_delete=models.CASCADE,
        related_name="repayments",
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    date = models.DateField()
    finance_account = models.ForeignKey(
        "accounting.FinanceAccount",
        on_delete=models.PROTECT,
        related_name="owner_loan_repayments",
    )
    notes = models.CharField(max_length=255, blank=True)
    posted_journal_entry = models.ForeignKey(
        "accounting.JournalEntry",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="owner_loan_repayments",
    )
    performed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )

    class Meta:
        db_table = "owner_loan_repayment"
        ordering = ["-date", "-id"]

    def __str__(self):
        return f"Repayment ₹{self.amount} for Injection #{self.injection_id}"

class PartnerProfile(AccountingTimeStampedModel):
    name = models.CharField(max_length=120)
    partner_code = models.CharField(max_length=40, blank=True, default="", db_index=True)
    phone = models.CharField(max_length=20, blank=True, default="")
    email = models.EmailField(blank=True, default="")
    address = models.TextField(blank=True, default="")
    gstin = models.CharField(max_length=20, null=True, blank=True, db_index=True)
    pan = models.CharField(max_length=20, blank=True, default="")
    is_active = models.BooleanField(default=True)
    notes = models.TextField(blank=True, default="")
    profile_photo = models.ImageField(
        upload_to=partner_photo_upload_to,
        null=True,
        blank=True,
    )
    signature = models.ImageField(
        upload_to=partner_signature_upload_to,
        null=True,
        blank=True,
    )
    signature_updated_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "accounting_partner_profiles"
        ordering = ["name"]

    def __str__(self):
        return f"{self.name} ({self.partner_code})"
