from pathlib import Path
from uuid import uuid4

from django.core.exceptions import ValidationError
from django.db import models

from business_setup.models.core import BusinessProfile, BusinessSetupTimeStampedModel


DOCUMENT_PRINT_LOGO_MAX_BYTES = 2 * 1024 * 1024
DOCUMENT_PRINT_LOGO_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
DOCUMENT_PRINT_SIGNATURE_MAX_BYTES = 1 * 1024 * 1024


def document_print_logo_upload_to(instance, filename: str) -> str:
    extension = Path(filename or "").suffix.lower()
    if extension not in DOCUMENT_PRINT_LOGO_EXTENSIONS:
        extension = ".img"
    token = uuid4().hex[:12]
    return f"business/print-branding/logo-{token}{extension}"


def document_print_signature_upload_to(instance, filename: str) -> str:
    extension = Path(filename or "").suffix.lower()
    if extension not in DOCUMENT_PRINT_LOGO_EXTENSIONS:
        extension = ".img"
    token = uuid4().hex[:12]
    return f"business/print-branding/signature-{token}{extension}"


class DocumentPrintLayoutDensity(models.TextChoices):
    COMFORTABLE = "COMFORTABLE", "Comfortable"
    COMPACT = "COMPACT", "Compact"


class DocumentPrintThemeKey(models.TextChoices):
    HERITAGE_IVORY = "HERITAGE_IVORY", "Subidha Heritage"
    MODERN_MINIMAL = "MODERN_MINIMAL", "Modern Clean"
    LUXURY_GOLD = "LUXURY_GOLD", "Luxury Boutique"
    STYLISH_EMERALD = "STYLISH_EMERALD", "Stylish Showroom"
    ADVANCED_GST_TALLY = "ADVANCED_GST_TALLY", "Advanced GST (Tally)"
    ROYAL_BLUE = "ROYAL_BLUE", "Corporate Blue"
    FESTIVE_CRIMSON = "FESTIVE_CRIMSON", "Festive Special"
    SIMPLE_MONO = "SIMPLE_MONO", "Simple Ink-Saver"
    CUSTOM = "CUSTOM", "Custom Theme"


class DocumentPrintPaperSize(models.TextChoices):
    A4 = "A4", "A4 (210 × 297 mm)"
    A5 = "A5", "A5 (148 × 210 mm)"
    THERMAL_80 = "THERMAL_80", "Thermal 80mm Roll"
    THERMAL_58 = "THERMAL_58", "Thermal 58mm Roll"


class DocumentPrintHeaderStyle(models.TextChoices):
    STANDARD = "STANDARD", "Standard Card"
    CENTERED = "CENTERED", "Centered Classic"
    MINIMAL_LINE = "MINIMAL_LINE", "Minimal Clean"
    SPLIT_BANNER = "SPLIT_BANNER", "Split Accent Banner"


class DocumentPrintPageMargin(models.TextChoices):
    NORMAL = "NORMAL", "Normal"
    NARROW = "NARROW", "Narrow"
    WIDE = "WIDE", "Wide"


class DocumentPrintFontScale(models.TextChoices):
    SMALL = "SMALL", "Small"
    NORMAL = "NORMAL", "Normal"
    LARGE = "LARGE", "Large"


class DocumentPrintSettings(BusinessSetupTimeStampedModel):
    """
    Presentation-only settings for branded print/PDF documents.

    This model intentionally has no relationship to payment posting, invoice
    balance, EMI, waiver, reconciliation, stock, journal posting, settlement,
    commission, payout, or audit truth. It controls only display identity,
    wording, logo, terms, and print layout preferences.
    """

    business_profile = models.OneToOneField(
        BusinessProfile,
        on_delete=models.PROTECT,
        related_name="document_print_settings",
        null=True,
        blank=True,
    )
    business_logo = models.ImageField(upload_to=document_print_logo_upload_to, null=True, blank=True)
    authorized_signature = models.ImageField(upload_to=document_print_signature_upload_to, null=True, blank=True)
    business_name = models.CharField(max_length=255, blank=True, default="")
    business_tagline = models.CharField(max_length=255, blank=True, default="")
    print_address = models.TextField(blank=True, default="")
    print_phone = models.CharField(max_length=40, blank=True, default="")
    print_email = models.EmailField(blank=True, default="")
    print_website = models.CharField(max_length=255, blank=True, default="")
    tax_label = models.CharField(max_length=120, blank=True, default="")

    invoice_terms = models.TextField(blank=True, default="")
    receipt_terms = models.TextField(blank=True, default="")
    delivery_challan_terms = models.TextField(blank=True, default="")
    subscription_contract_terms = models.TextField(blank=True, default="")
    rent_lease_contract_terms = models.TextField(blank=True, default="")
    purchase_bill_terms = models.TextField(blank=True, default="")
    vendor_voucher_terms = models.TextField(blank=True, default="")
    account_statement_terms = models.TextField(blank=True, default="")
    report_footer_note = models.TextField(blank=True, default="")

    authorized_signatory_label = models.CharField(max_length=120, blank=True, default="")
    customer_signature_label = models.CharField(max_length=120, blank=True, default="")
    document_layout_density = models.CharField(
        max_length=16,
        choices=DocumentPrintLayoutDensity.choices,
        default=DocumentPrintLayoutDensity.COMFORTABLE,
    )
    theme_key = models.CharField(
        max_length=40,
        choices=DocumentPrintThemeKey.choices,
        default=DocumentPrintThemeKey.HERITAGE_IVORY,
    )
    custom_theme_colors = models.JSONField(default=dict, blank=True)
    paper_size = models.CharField(
        max_length=20,
        choices=DocumentPrintPaperSize.choices,
        default=DocumentPrintPaperSize.A4,
    )
    header_style = models.CharField(
        max_length=20,
        choices=DocumentPrintHeaderStyle.choices,
        default=DocumentPrintHeaderStyle.STANDARD,
    )
    page_margin = models.CharField(
        max_length=16,
        choices=DocumentPrintPageMargin.choices,
        default=DocumentPrintPageMargin.NORMAL,
    )
    font_scale = models.CharField(
        max_length=16,
        choices=DocumentPrintFontScale.choices,
        default=DocumentPrintFontScale.NORMAL,
    )
    copy_label = models.CharField(max_length=40, blank=True, default="ORIGINAL FOR RECIPIENT")
    show_bank_details = models.BooleanField(default=True)
    show_receiver_signature = models.BooleanField(default=True)
    show_tax_column = models.BooleanField(default=True)
    show_discount_column = models.BooleanField(default=True)
    show_amount_in_words = models.BooleanField(default=True)
    show_watermark = models.BooleanField(default=True)
    show_logo = models.BooleanField(default=True)
    show_upi_qr = models.BooleanField(default=True)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        db_table = "document_print_settings"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["is_active"], name="document_pr_is_acti_3cb883_idx")]

    def clean(self):
        errors = {}
        if self.is_active and DocumentPrintSettings.objects.filter(is_active=True).exclude(pk=self.pk).exists():
            errors["is_active"] = "Only one active document print settings record is allowed."

        if self.business_logo:
            name = getattr(self.business_logo, "name", "") or ""
            extension = Path(name).suffix.lower()
            if extension and extension not in DOCUMENT_PRINT_LOGO_EXTENSIONS:
                errors["business_logo"] = "Logo must be JPG, JPEG, PNG, WEBP, or GIF."
            size = getattr(self.business_logo, "size", 0) or 0
            if size > DOCUMENT_PRINT_LOGO_MAX_BYTES:
                errors["business_logo"] = "Logo must be 2 MB or smaller."

        if self.authorized_signature:
            name = getattr(self.authorized_signature, "name", "") or ""
            extension = Path(name).suffix.lower()
            if extension and extension not in DOCUMENT_PRINT_LOGO_EXTENSIONS:
                errors["authorized_signature"] = "Signature image must be JPG, JPEG, PNG, WEBP, or GIF."
            size = getattr(self.authorized_signature, "size", 0) or 0
            if size > DOCUMENT_PRINT_SIGNATURE_MAX_BYTES:
                errors["authorized_signature"] = "Signature image must be 1 MB or smaller."

        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        for field in (
            "business_name",
            "business_tagline",
            "print_address",
            "print_phone",
            "print_email",
            "print_website",
            "tax_label",
            "invoice_terms",
            "receipt_terms",
            "delivery_challan_terms",
            "subscription_contract_terms",
            "rent_lease_contract_terms",
            "purchase_bill_terms",
            "vendor_voucher_terms",
            "account_statement_terms",
            "report_footer_note",
            "authorized_signatory_label",
            "customer_signature_label",
            "copy_label",
        ):
            setattr(self, field, (getattr(self, field, "") or "").strip())
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.business_name or "Document Print Settings"
