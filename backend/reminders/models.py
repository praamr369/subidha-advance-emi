from __future__ import annotations

from decimal import Decimal

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db import models
from django.utils import timezone

from billing.models import BillingInvoice, DirectSale
from accounting.models import CustomerOpeningOutstanding
from subscriptions.models import Customer, Payment, Subscription

MONEY_ZERO = Decimal("0.00")


def generate_reminder_no() -> str:
    return f"REM-{timezone.now().strftime('%Y%m%d%H%M%S%f')}"


class ReminderTimeStampedModel(models.Model):
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class ReminderChannel(models.TextChoices):
    SMS = "SMS", "SMS"
    WHATSAPP = "WHATSAPP", "WhatsApp"
    EMAIL = "EMAIL", "Email"
    CALL = "CALL", "Call"
    INTERNAL = "INTERNAL", "Internal"


class ReminderType(models.TextChoices):
    RETAIL_DUE = "RETAIL_DUE", "Retail Due"
    EMI_DUE = "EMI_DUE", "EMI Due"
    EMI_OVERDUE = "EMI_OVERDUE", "EMI Overdue"
    RENT_DUE = "RENT_DUE", "Rent / Lease Due"
    DIRECT_SALE_DUE = "DIRECT_SALE_DUE", "Direct Sale Due"
    DIRECT_SALE_OVERDUE = "DIRECT_SALE_OVERDUE", "Direct Sale Overdue (Strict)"
    LEGACY_DUE = "LEGACY_DUE", "Legacy Outstanding Due"
    LEGACY_OVERDUE = "LEGACY_OVERDUE", "Legacy Outstanding Overdue"
    FOLLOWUP = "FOLLOWUP", "Follow Up"


class ReminderStatus(models.TextChoices):
    DRAFT = "DRAFT", "Draft"
    PENDING = "PENDING", "Pending"
    SCHEDULED = "SCHEDULED", "Scheduled"
    SENT = "SENT", "Sent"
    FAILED = "FAILED", "Failed"
    ACKNOWLEDGED = "ACKNOWLEDGED", "Acknowledged"
    CANCELLED = "CANCELLED", "Cancelled"


class PaymentReminder(ReminderTimeStampedModel):
    reminder_no = models.CharField(
        max_length=40,
        db_index=True,
        default=generate_reminder_no,
    )
    channel = models.CharField(max_length=20, choices=ReminderChannel.choices, db_index=True)
    reminder_type = models.CharField(max_length=20, choices=ReminderType.choices, db_index=True)
    target_customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="payment_reminders",
    )
    target_subscription = models.ForeignKey(
        Subscription,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="payment_reminders",
    )
    target_invoice = models.ForeignKey(
        BillingInvoice,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="payment_reminders",
    )
    target_payment = models.ForeignKey(
        Payment,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="payment_reminders",
    )
    target_direct_sale = models.ForeignKey(
        DirectSale,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="payment_reminders",
    )
    target_opening_outstanding = models.ForeignKey(
        CustomerOpeningOutstanding,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="payment_reminders",
    )
    is_strict = models.BooleanField(default=False, db_index=True)
    due_date = models.DateField(db_index=True)
    amount_due = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(MONEY_ZERO)])
    status = models.CharField(
        max_length=20,
        choices=ReminderStatus.choices,
        default=ReminderStatus.DRAFT,
        db_index=True,
    )
    scheduled_for = models.DateTimeField(null=True, blank=True, db_index=True)
    sent_at = models.DateTimeField(null=True, blank=True, db_index=True)
    sent_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="sent_payment_reminders",
    )
    notes = models.TextField(blank=True, default="")
    template_key = models.CharField(max_length=80, blank=True, default="")
    customer_contact = models.CharField(max_length=120, blank=True, default="")
    attempts = models.PositiveIntegerField(default=0)
    last_error = models.TextField(blank=True, default="")

    class Meta:
        db_table = "payment_reminders"
        ordering = ["-id"]
        indexes = [
            models.Index(fields=["status", "scheduled_for", "due_date"]),
            models.Index(fields=["target_customer", "due_date"]),
            models.Index(fields=["target_subscription", "due_date"]),
            models.Index(fields=["target_invoice", "due_date"]),
        ]

    def __str__(self):
        return f"Rem#{self.reminder_no} [{self.channel}] due:{self.due_date}"

    def clean(self):
        errors = {}
        if self.target_subscription_id and self.target_customer_id:
            if self.target_subscription.customer_id != self.target_customer_id:
                errors["target_customer"] = "Reminder customer must match the linked subscription."
        if self.target_invoice_id and self.target_customer_id:
            if self.target_invoice.customer_id and self.target_invoice.customer_id != self.target_customer_id:
                errors["target_customer"] = "Reminder customer must match the linked invoice."
        if self.target_payment_id and self.target_customer_id:
            if self.target_payment.customer_id != self.target_customer_id:
                errors["target_customer"] = "Reminder customer must match the linked payment."
        if self.status == ReminderStatus.SCHEDULED and self.scheduled_for is None:
            errors["scheduled_for"] = "Scheduled reminders must include a schedule time."
        if self.status == ReminderStatus.SENT and self.sent_at is None:
            errors["sent_at"] = "Sent reminders must include sent_at."
        if errors:
            raise ValidationError(errors)

    def save(self, *args, **kwargs):
        self.reminder_no = (self.reminder_no or generate_reminder_no()).strip().upper()
        self.notes = (self.notes or "").strip()
        self.template_key = (self.template_key or "").strip().upper()
        self.customer_contact = (self.customer_contact or "").strip()
        self.last_error = (self.last_error or "").strip()
        self.full_clean()
        super().save(*args, **kwargs)


class NotificationTemplate(ReminderTimeStampedModel):
    """Editable message templates used for email/WhatsApp/SMS reminders.

    Placeholders: {name}, {amount}, {due_date}, {ref}, {company}.
    """
    key = models.CharField(max_length=80, unique=True, db_index=True)
    name = models.CharField(max_length=120)
    channel = models.CharField(max_length=20, choices=ReminderChannel.choices)
    subject = models.CharField(max_length=200, blank=True, default="")
    body = models.TextField()
    is_active = models.BooleanField(default=True)
    description = models.TextField(blank=True, default="")

    class Meta:
        db_table = "reminders_notification_templates"
        ordering = ["channel", "key"]

    def __str__(self):
        return f"{self.key} ({self.channel})"

    def save(self, *args, **kwargs):
        self.key = (self.key or "").strip().upper().replace(" ", "_")
        self.name = (self.name or "").strip()
        self.subject = (self.subject or "").strip()
        self.body = (self.body or "").strip()
        super().save(*args, **kwargs)

    def render_preview(self, **context) -> dict:
        """Return rendered subject+body with sample data for preview."""
        sample = {
            "name": context.get("name", "Rahul Kumar"),
            "amount": context.get("amount", "5,000.00"),
            "due_date": context.get("due_date", "15 Jul 2026"),
            "ref": context.get("ref", "SUB-2026-0001"),
            "company": context.get("company", "SUBIDHA"),
        }
        try:
            rendered_subject = self.subject.format(**sample) if self.subject else ""
        except (KeyError, IndexError):
            rendered_subject = self.subject
        try:
            rendered_body = self.body.format(**sample)
        except (KeyError, IndexError):
            rendered_body = self.body
        return {
            "subject": rendered_subject,
            "body": rendered_body,
            "placeholders_used": sample,
        }


class WhatsAppMessageStatus(models.TextChoices):
    QUEUED = "QUEUED", "Queued"
    OPENED = "OPENED", "Opened in WhatsApp"
    SENT = "SENT", "Sent"
    SKIPPED = "SKIPPED", "Skipped"


class WhatsAppEventType(models.TextChoices):
    PAYMENT_RECEIPT = "PAYMENT_RECEIPT", "Payment receipt"
    DUE_REMINDER = "DUE_REMINDER", "EMI / rent due reminder"
    RENT_RECURRING_REMINDER = "RENT_RECURRING_REMINDER", "Rent monthly recurring reminder"
    BILL_INVOICE = "BILL_INVOICE", "Bill / Tax invoice"
    OUTSTANDING_REMINDER = "OUTSTANDING_REMINDER", "Outstanding dues reminder"
    BROCHURE_CATALOG = "BROCHURE_CATALOG", "Brochure & product catalog"
    OFFER_PROMOTION = "OFFER_PROMOTION", "Special offer / advertisement"
    CRM_FOLLOW_UP = "CRM_FOLLOW_UP", "CRM lead follow-up"
    DELIVERY_SCHEDULED = "DELIVERY_SCHEDULED", "Delivery scheduled"
    OUT_FOR_DELIVERY = "OUT_FOR_DELIVERY", "Out for delivery"
    DELIVERED = "DELIVERED", "Delivered / handed over"
    HANDOVER_RETURNED = "HANDOVER_RETURNED", "Rental returned"
    DRAW_WINNER = "DRAW_WINNER", "SFEMI monthly promotional benefit"
    SFEMI_BATCH_ENTRY = "SFEMI_BATCH_ENTRY", "SFEMI batch entry confirmation"
    SFEMI_GROUP_PROMOTION = "SFEMI_GROUP_PROMOTION", "SFEMI group benefit announcement"
    SFEMI_GROUP_DUE = "SFEMI_GROUP_DUE", "SFEMI group due date reminder"
    OVERDUE_NOTICE = "OVERDUE_NOTICE", "Overdue / strict final notice"
    CONTRACT_SIGN_LINK = "CONTRACT_SIGN_LINK", "Contract e-sign link"
    DEPOSIT_SETTLEMENT = "DEPOSIT_SETTLEMENT", "Security deposit refund / settlement"
    QUOTATION_SHARE = "QUOTATION_SHARE", "Quotation / brochure estimate"
    LEASE_RENEWAL_REMINDER = "LEASE_RENEWAL_REMINDER", "Lease renewal / tenure ending"
    CONTRACT_AMENDMENT = "CONTRACT_AMENDMENT", "Contract amendment / swap notice"
    REFUND_CREDIT_NOTE = "REFUND_CREDIT_NOTE", "Credit note / refund"
    SUPPORT_TICKET_UPDATE = "SUPPORT_TICKET_UPDATE", "Support ticket / dispute update"
    SFEMI_BATCH_COMPLETED = "SFEMI_BATCH_COMPLETED", "SFEMI batch completion / NOC"
    PICKUP_SCHEDULED = "PICKUP_SCHEDULED", "Scheduled return pickup reminder"
    KYC_VERIFIED = "KYC_VERIFIED", "KYC verified"
    KYC_REJECTED = "KYC_REJECTED", "KYC needs attention"
    CUSTOMER_WELCOME = "CUSTOMER_WELCOME", "Customer account & login credentials"
    CONTRACT_CREATED = "CONTRACT_CREATED", "Contract created"
    CONTRACT_ACTIVATED = "CONTRACT_ACTIVATED", "Contract activated"
    WARRANTY_CLAIM = "WARRANTY_CLAIM", "Warranty / repair update"
    SERVICE_UPDATE = "SERVICE_UPDATE", "Service desk job update"
    CUSTOM = "CUSTOM", "Custom message"

    # Vendor events
    VENDOR_PO = "VENDOR_PO", "Vendor purchase order"
    VENDOR_PURCHASE_BILL = "VENDOR_PURCHASE_BILL", "Vendor purchase bill"
    VENDOR_LEDGER = "VENDOR_LEDGER", "Vendor ledger & outstanding"
    VENDOR_PAYMENT = "VENDOR_PAYMENT", "Vendor payment advice"

    # Partner events
    PARTNER_COMMISSION = "PARTNER_COMMISSION", "Partner commission payout"
    PARTNER_COMMISSION_PAID = "PARTNER_COMMISSION_PAID", "Partner commission paid (UTR)"
    PARTNER_CUSTOMER_OVERDUE = "PARTNER_CUSTOMER_OVERDUE", "Partner customer overdue alert"
    PARTNER_MONTHLY_SUMMARY = "PARTNER_MONTHLY_SUMMARY", "Partner monthly performance summary"
    PARTNER_BENEFIT_ALERT = "PARTNER_BENEFIT_ALERT", "Partner SFEMI benefit update"
    PARTNER_WELCOME = "PARTNER_WELCOME", "Partner welcome & referral code"
    PARTNER_LEDGER = "PARTNER_LEDGER", "Partner ledger & balance"
    PARTNER_REFERRAL = "PARTNER_REFERRAL", "Partner customer enrollment"
    PARTNER_CUSTOMER_LIST = "PARTNER_CUSTOMER_LIST", "Partner attached customers summary"
    PARTNER_CUSTOMER_PAYMENT = "PARTNER_CUSTOMER_PAYMENT", "Partner linked customer payment receipt"

    # Staff events
    STAFF_SALARY = "STAFF_SALARY", "Staff salary slip"
    STAFF_SALARY_PAYMENT = "STAFF_SALARY_PAYMENT", "Staff salary payment receipt"
    STAFF_ATTENDANCE = "STAFF_ATTENDANCE", "Staff attendance record"
    STAFF_ADVANCE = "STAFF_ADVANCE", "Staff advance balance"
    STAFF_ADVANCE_GIVEN = "STAFF_ADVANCE_GIVEN", "Staff advance disbursed"
    STAFF_JOB_ASSIGNED = "STAFF_JOB_ASSIGNED", "Workshop / maintenance job assigned"
    STAFF_WORKSHEET_PAYOUT = "STAFF_WORKSHEET_PAYOUT", "Per-piece work sheet payout"
    STAFF_DELIVERY_TASK = "STAFF_DELIVERY_TASK", "Delivery / pickup duty slip"
    STAFF_LEAVE_DECISION = "STAFF_LEAVE_DECISION", "Staff leave approved / rejected"
    STAFF_EXPENSE_UPDATE = "STAFF_EXPENSE_UPDATE", "Staff expense claim update"
    STAFF_MATERIAL_SLIP = "STAFF_MATERIAL_SLIP", "Raw material issue / return slip"
    STAFF_JOINING_WELCOME = "STAFF_JOINING_WELCOME", "Staff onboarding & salary agreement"


class WhatsAppMessage(ReminderTimeStampedModel):
    """A customer message waiting to be sent from the business WhatsApp.

    Delivery is click-to-send through wa.me: staff open the pre-filled message
    in their own WhatsApp (phone app or WhatsApp Web) and tap Send. The row is
    the audit trail of what was prepared, who opened it, and who confirmed it
    was sent. ``provider`` exists so an automated Cloud API channel can be
    switched on per event later without changing callers.
    """

    event_type = models.CharField(max_length=32, choices=WhatsAppEventType.choices, db_index=True)
    customer = models.ForeignKey(
        Customer,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="whatsapp_messages",
    )
    subscription = models.ForeignKey(
        Subscription,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="whatsapp_messages",
    )
    phone = models.CharField(max_length=32, blank=True, default="")
    phone_e164 = models.CharField(max_length=20, blank=True, default="", db_index=True)
    body = models.TextField()
    status = models.CharField(
        max_length=16,
        choices=WhatsAppMessageStatus.choices,
        default=WhatsAppMessageStatus.QUEUED,
        db_index=True,
    )
    provider = models.CharField(max_length=16, default="WA_ME")
    opted_in_snapshot = models.BooleanField(
        default=False,
        help_text="Customer's WhatsApp opt-in at the moment the message was queued.",
    )
    source_model = models.CharField(max_length=60, blank=True, default="")
    source_id = models.CharField(max_length=40, blank=True, default="")
    dedupe_key = models.CharField(max_length=160, null=True, blank=True, unique=True)
    opened_at = models.DateTimeField(null=True, blank=True)
    opened_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="opened_whatsapp_messages",
    )
    sent_at = models.DateTimeField(null=True, blank=True, db_index=True)
    sent_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="sent_whatsapp_messages",
    )
    skip_reason = models.CharField(max_length=240, blank=True, default="")

    class Meta:
        db_table = "whatsapp_messages"
        ordering = ["-id"]
        indexes = [
            models.Index(fields=["status", "created_at"]),
            models.Index(fields=["event_type", "status"]),
        ]

    def __str__(self):
        return f"WA#{self.pk} [{self.event_type}] {self.status}"


class PushSubscription(ReminderTimeStampedModel):
    """Browser/PWA Web Push (VAPID) subscription for free lock-screen alerts.

    Works on Android Chrome, desktop Chrome/Edge/Firefox, and iOS 16.4+ Safari
    when installed to the Home Screen. Zero paid notification API required.
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="push_subscriptions",
    )
    role = models.CharField(max_length=32, blank=True, default="", db_index=True)
    endpoint = models.TextField(unique=True)
    p256dh = models.CharField(max_length=255)
    auth = models.CharField(max_length=255)
    user_agent = models.CharField(max_length=255, blank=True, default="")
    language = models.CharField(max_length=8, blank=True, default="en")
    is_active = models.BooleanField(default=True, db_index=True)
    last_sent_at = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "reminders_push_subscriptions"
        ordering = ["-updated_at", "-id"]
        indexes = [
            models.Index(fields=["user", "is_active"]),
            models.Index(fields=["role", "is_active"]),
        ]

    def __str__(self):
        return f"Push#{self.pk} user={self.user_id} active={self.is_active}"
