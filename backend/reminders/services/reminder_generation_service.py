from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from accounting.models import CustomerOpeningOutstanding
from billing.models import (
    BillingDocumentStatus,
    BillingInvoice,
    DirectSale,
    DirectSaleCollectionInstallment,
    DirectSaleInstallmentStatus,
    DirectSaleStatus,
    OutstandingPenalty,
    OutstandingPenaltyStatus,
)
from reminders.models import PaymentReminder, ReminderChannel, ReminderStatus, ReminderType
from reminders.services.reminder_service import create_payment_reminder
from subscriptions.models import Emi, EmiStatus


def _money(value) -> Decimal:
    return Decimal(str(value or "0.00")).quantize(Decimal("0.01"))


def _existing_invoice_reminder(invoice: BillingInvoice, reminder_type: str) -> bool:
    return invoice.payment_reminders.filter(reminder_type=reminder_type).exists()


def _existing_direct_sale_reminder(sale: DirectSale, reminder_type: str, due_date: date) -> bool:
    return sale.payment_reminders.filter(
        reminder_type=reminder_type,
        due_date=due_date,
    ).exclude(status=ReminderStatus.CANCELLED).exists()


def _existing_legacy_reminder(out: CustomerOpeningOutstanding, reminder_type: str, due_date: date) -> bool:
    return out.payment_reminders.filter(
        reminder_type=reminder_type,
        due_date=due_date,
    ).exclude(status=ReminderStatus.CANCELLED).exists()


def _existing_emi_reminder(emi: Emi, reminder_type: str) -> bool:
    return emi.subscription.payment_reminders.filter(
        target_payment__isnull=True,
        reminder_type=reminder_type,
        due_date=emi.due_date,
        amount_due=emi.amount,
    ).exists()


def _open_penalty_total(*, direct_sale_id: int | None = None, opening_outstanding_id: int | None = None) -> Decimal:
    qs = OutstandingPenalty.objects.filter(
        status__in=[OutstandingPenaltyStatus.ASSESSED, OutstandingPenaltyStatus.PARTIALLY_PAID],
    )
    if direct_sale_id is not None:
        qs = qs.filter(direct_sale_id=direct_sale_id)
    elif opening_outstanding_id is not None:
        qs = qs.filter(opening_outstanding_id=opening_outstanding_id)
    else:
        return Decimal("0.00")
    return sum((_money(p.balance_remaining) for p in qs), Decimal("0.00"))


@transaction.atomic
def generate_payment_reminders(*, due_date_on_or_before: date | None = None, performed_by=None):
    today = timezone.localdate()
    effective_due_date = due_date_on_or_before or today
    created_count = 0
    skipped_count = 0

    # 1. Strict Direct Sale outstanding reminders (honoring installment schedule parts when present)
    direct_sales = (
        DirectSale.objects.select_related("customer")
        .prefetch_related("billing_invoices", "collection_installments")
        .filter(
            status=DirectSaleStatus.INVOICED,
            billing_invoices__status=BillingDocumentStatus.POSTED,
        )
        .filter(
            Q(balance_total__gt=Decimal("0.00"))
            | Q(
                outstanding_penalties__status__in=[
                    OutstandingPenaltyStatus.ASSESSED,
                    OutstandingPenaltyStatus.PARTIALLY_PAID,
                ]
            )
        )
        .distinct()
    )
    for sale in direct_sales:
        penalty_due = _open_penalty_total(direct_sale_id=sale.id)
        latest_invoice = sale.billing_invoices.filter(status=BillingDocumentStatus.POSTED).order_by("-id").first()
        contact = (
            (sale.customer.phone or sale.customer.email)
            if sale.customer
            else (sale.customer_phone_snapshot or sale.customer_snapshot_email or "")
        )
        active_insts = sorted(
            [i for i in sale.collection_installments.all() if i.is_active],
            key=lambda x: x.installment_no,
        )
        unpaid_due_insts = [
            i
            for i in active_insts
            if i.status in {DirectSaleInstallmentStatus.PENDING, DirectSaleInstallmentStatus.PARTIAL}
            and i.due_date <= effective_due_date
        ]
        if active_insts:
            if not unpaid_due_insts:
                continue
            total_parts = len(active_insts)
            for idx, inst in enumerate(unpaid_due_insts):
                ds_due_date = inst.due_date
                is_overdue = ds_due_date < today
                reminder_type = ReminderType.DIRECT_SALE_OVERDUE if is_overdue else ReminderType.DIRECT_SALE_DUE
                if _existing_direct_sale_reminder(sale, reminder_type, ds_due_date):
                    skipped_count += 1
                    continue
                if is_overdue:
                    PaymentReminder.objects.filter(
                        target_direct_sale=sale,
                        due_date=ds_due_date,
                        reminder_type__in=[ReminderType.DIRECT_SALE_DUE, ReminderType.RETAIL_DUE],
                        status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING],
                    ).update(
                        status=ReminderStatus.CANCELLED,
                        notes="Superseded by strict Direct Sale overdue reminder.",
                    )
                inst_penalty = penalty_due if idx == 0 else Decimal("0.00")
                amount_due = _money(inst.balance_remaining) + inst_penalty
                overdue_days = max((today - ds_due_date).days, 0)
                part_tag = f"Part {inst.installment_no}/{total_parts}"
                strict_note = (
                    f"STRICT DIRECT SALE OVERDUE {part_tag} ({overdue_days}d past {ds_due_date.isoformat()})"
                    if is_overdue
                    else f"Strict Direct Sale scheduled collection {part_tag} on {ds_due_date.isoformat()}"
                )
                if inst_penalty > Decimal("0.00"):
                    strict_note += f" | Includes assessed unpaid penalty ₹{inst_penalty:.2f}"
                create_payment_reminder(
                    performed_by=performed_by,
                    channel=ReminderChannel.INTERNAL,
                    reminder_type=reminder_type,
                    target_customer=sale.customer,
                    target_direct_sale=sale,
                    target_invoice=latest_invoice,
                    is_strict=True,
                    due_date=ds_due_date,
                    amount_due=amount_due,
                    status=ReminderStatus.PENDING,
                    customer_contact=contact,
                    notes=f"{strict_note} — {sale.sale_no or f'DS-{sale.id}'}",
                    template_key=reminder_type,
                )
                created_count += 1
            continue

        ds_due_date = sale.outstanding_due_date or sale.sale_date
        if ds_due_date > effective_due_date:
            continue
        total_due = _money(sale.balance_total) + penalty_due
        if total_due <= Decimal("0.00"):
            continue
        is_overdue = ds_due_date < today
        reminder_type = ReminderType.DIRECT_SALE_OVERDUE if is_overdue else ReminderType.DIRECT_SALE_DUE
        if _existing_direct_sale_reminder(sale, reminder_type, ds_due_date):
            skipped_count += 1
            continue
        if is_overdue:
            PaymentReminder.objects.filter(
                target_direct_sale=sale,
                reminder_type__in=[ReminderType.DIRECT_SALE_DUE, ReminderType.RETAIL_DUE],
                status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING],
            ).update(
                status=ReminderStatus.CANCELLED,
                notes="Superseded by strict Direct Sale overdue reminder.",
            )
        overdue_days = max((today - ds_due_date).days, 0)
        strict_note = (
            f"STRICT DIRECT SALE OVERDUE ({overdue_days}d past {ds_due_date.isoformat()})"
            if is_overdue
            else f"Strict Direct Sale scheduled collection on {ds_due_date.isoformat()}"
        )
        if penalty_due > Decimal("0.00"):
            strict_note += f" | Includes assessed unpaid penalty ₹{penalty_due:.2f}"
        create_payment_reminder(
            performed_by=performed_by,
            channel=ReminderChannel.INTERNAL,
            reminder_type=reminder_type,
            target_customer=sale.customer,
            target_direct_sale=sale,
            target_invoice=latest_invoice,
            is_strict=True,
            due_date=ds_due_date,
            amount_due=total_due,
            status=ReminderStatus.PENDING,
            customer_contact=contact,
            notes=f"{strict_note} — {sale.sale_no or f'DS-{sale.id}'}",
            template_key=reminder_type,
        )
        created_count += 1

    # 2. Standalone retail billing invoices (not linked to a DirectSale)
    invoice_queryset = BillingInvoice.objects.select_related("customer").filter(
        status=BillingDocumentStatus.POSTED,
        balance_total__gt=Decimal("0.00"),
        direct_sale__isnull=True,
        invoice_date__lte=effective_due_date,
    )
    for invoice in invoice_queryset:
        if _existing_invoice_reminder(invoice, ReminderType.RETAIL_DUE):
            skipped_count += 1
            continue
        create_payment_reminder(
            performed_by=performed_by,
            channel=ReminderChannel.INTERNAL,
            reminder_type=ReminderType.RETAIL_DUE,
            target_customer=invoice.customer,
            target_invoice=invoice,
            due_date=invoice.invoice_date,
            amount_due=_money(invoice.balance_total),
            status=ReminderStatus.PENDING,
            notes=f"Generated from billing invoice {invoice.document_no or invoice.id}",
            template_key="RETAIL_DUE",
        )
        created_count += 1

    # 3. Legacy Opening Outstanding reminders
    legacy_queryset = (
        CustomerOpeningOutstanding.objects.select_related("customer")
        .filter(
            Q(is_settled=False)
            | Q(
                outstanding_penalties__status__in=[
                    OutstandingPenaltyStatus.ASSESSED,
                    OutstandingPenaltyStatus.PARTIALLY_PAID,
                ]
            )
        )
        .filter(
            Q(outstanding_due_date__lte=effective_due_date)
            | Q(outstanding_due_date__isnull=True, entry_date__lte=effective_due_date)
        )
        .distinct()
    )
    for out in legacy_queryset:
        rem = _money(out.balance_remaining)
        penalty_due = _open_penalty_total(opening_outstanding_id=out.id)
        total_due = rem + penalty_due
        if total_due <= Decimal("0.00"):
            continue
        leg_due_date = out.outstanding_due_date or out.entry_date
        is_overdue = leg_due_date < today
        reminder_type = ReminderType.LEGACY_OVERDUE if is_overdue else ReminderType.LEGACY_DUE
        if _existing_legacy_reminder(out, reminder_type, leg_due_date):
            skipped_count += 1
            continue
        if is_overdue:
            PaymentReminder.objects.filter(
                target_opening_outstanding=out,
                reminder_type=ReminderType.LEGACY_DUE,
                status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING],
            ).update(
                status=ReminderStatus.CANCELLED,
                notes="Superseded by Legacy overdue reminder.",
            )
        contact = out.phone or (getattr(out.customer, "phone", "") if out.customer else "")
        note_text = f"Legacy opening balance #{out.id} ({out.customer_name}) due {leg_due_date.isoformat()}"
        if penalty_due > Decimal("0.00"):
            note_text += f" | Unpaid penalty ₹{penalty_due:.2f}"
        create_payment_reminder(
            performed_by=performed_by,
            channel=ReminderChannel.INTERNAL,
            reminder_type=reminder_type,
            target_customer=out.customer,
            target_opening_outstanding=out,
            is_strict=is_overdue,
            due_date=leg_due_date,
            amount_due=total_due,
            status=ReminderStatus.PENDING,
            customer_contact=contact,
            notes=note_text,
            template_key=reminder_type,
        )
        created_count += 1

    # 4. EMI reminders
    emi_queryset = Emi.objects.select_related("subscription", "subscription__customer").filter(
        status=EmiStatus.PENDING,
        due_date__lte=effective_due_date,
    )
    for emi in emi_queryset:
        reminder_type = ReminderType.EMI_OVERDUE if emi.is_overdue() else ReminderType.EMI_DUE
        if _existing_emi_reminder(emi, reminder_type):
            skipped_count += 1
            continue
        create_payment_reminder(
            performed_by=performed_by,
            channel=ReminderChannel.INTERNAL,
            reminder_type=reminder_type,
            target_customer=emi.subscription.customer,
            target_subscription=emi.subscription,
            due_date=emi.due_date,
            amount_due=_money(emi.amount),
            status=ReminderStatus.PENDING,
            notes=f"Generated from EMI {emi.id}",
            template_key=reminder_type,
        )
        created_count += 1

    return {
        "due_date_on_or_before": effective_due_date.isoformat(),
        "created_count": created_count,
        "skipped_count": skipped_count,
    }


@transaction.atomic
def create_strict_outstanding_reminder(
    *,
    source_type: str,
    source_id: int,
    channel: str = ReminderChannel.INTERNAL,
    scheduled_for=None,
    notes: str = "",
    performed_by=None,
):
    """Create (or return active pending) reminder for a Direct Sale or Legacy Outstanding."""
    today = timezone.localdate()
    norm_type = (source_type or "").strip().upper()
    if norm_type == "DIRECT_SALE":
        sale = (
            DirectSale.objects.select_related("customer")
            .prefetch_related("billing_invoices")
            .filter(pk=source_id)
            .first()
        )
        if sale is None:
            raise ValueError("Direct sale not found.")
        penalty_due = _open_penalty_total(direct_sale_id=sale.id)
        amount_due = _money(sale.balance_total) + penalty_due
        if amount_due <= Decimal("0.00"):
            raise ValueError("Direct sale has no unpaid principal or penalty balance.")
        due_date = sale.outstanding_due_date or sale.sale_date
        is_overdue = due_date < today
        r_type = ReminderType.DIRECT_SALE_OVERDUE if is_overdue else ReminderType.DIRECT_SALE_DUE
        latest_invoice = sale.billing_invoices.filter(status=BillingDocumentStatus.POSTED).order_by("-id").first()
        contact = (
            (sale.customer.phone or sale.customer.email)
            if sale.customer
            else (sale.customer_phone_snapshot or sale.customer_snapshot_email or "")
        )
        note_text = notes.strip() or (
            f"Strict Direct Sale reminder — {sale.sale_no or f'DS-{sale.id}'} "
            f"(Due {due_date.isoformat()}, Unpaid Penalty ₹{penalty_due:.2f})"
        )
        reminder = create_payment_reminder(
            performed_by=performed_by,
            channel=channel,
            reminder_type=r_type,
            target_customer=sale.customer,
            target_direct_sale=sale,
            target_invoice=latest_invoice,
            is_strict=True,
            due_date=due_date,
            amount_due=amount_due,
            status=ReminderStatus.SCHEDULED if scheduled_for else ReminderStatus.PENDING,
            scheduled_for=scheduled_for,
            customer_contact=contact,
            notes=note_text,
            template_key=r_type,
        )
        return reminder

    if norm_type in {"LEGACY_RECEIVABLE", "LEGACY"}:
        out = CustomerOpeningOutstanding.objects.select_related("customer").filter(pk=source_id).first()
        if out is None:
            raise ValueError("Legacy opening outstanding not found.")
        rem = _money(out.balance_remaining)
        penalty_due = _open_penalty_total(opening_outstanding_id=out.id)
        amount_due = rem + penalty_due
        if amount_due <= Decimal("0.00"):
            raise ValueError("Legacy opening outstanding is already settled with no unpaid penalty.")
        due_date = out.outstanding_due_date or out.entry_date
        is_overdue = due_date < today
        r_type = ReminderType.LEGACY_OVERDUE if is_overdue else ReminderType.LEGACY_DUE
        contact = out.phone or (getattr(out.customer, "phone", "") if out.customer else "")
        note_text = notes.strip() or (
            f"Legacy receivable reminder — OB-{out.id} ({out.customer_name}) "
            f"(Due {due_date.isoformat()}, Unpaid Penalty ₹{penalty_due:.2f})"
        )
        reminder = create_payment_reminder(
            performed_by=performed_by,
            channel=channel,
            reminder_type=r_type,
            target_customer=out.customer,
            target_opening_outstanding=out,
            is_strict=is_overdue,
            due_date=due_date,
            amount_due=amount_due,
            status=ReminderStatus.SCHEDULED if scheduled_for else ReminderStatus.PENDING,
            scheduled_for=scheduled_for,
            customer_contact=contact,
            notes=note_text,
            template_key=r_type,
        )
        return reminder

    raise ValueError("source_type must be DIRECT_SALE or LEGACY_RECEIVABLE.")


@transaction.atomic
def auto_cancel_settled_outstanding_reminders(
    *,
    direct_sale_id: int | None = None,
    opening_outstanding_id: int | None = None,
) -> int:
    """Cancel open due/overdue reminders once both principal and unpaid penalties hit 0."""
    cancelled = 0
    if direct_sale_id is not None:
        sale = DirectSale.objects.filter(pk=direct_sale_id).only("id", "balance_total").first()
        if sale and _money(sale.balance_total) <= Decimal("0.00"):
            if _open_penalty_total(direct_sale_id=sale.id) <= Decimal("0.00"):
                cancelled += PaymentReminder.objects.filter(
                    target_direct_sale_id=sale.id,
                    status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING, ReminderStatus.SCHEDULED],
                ).update(
                    status=ReminderStatus.CANCELLED,
                    notes="Auto-cancelled: direct sale principal & penalties settled.",
                )
    if opening_outstanding_id is not None:
        out = CustomerOpeningOutstanding.objects.filter(pk=opening_outstanding_id).first()
        if out and _money(out.balance_remaining) <= Decimal("0.00"):
            if _open_penalty_total(opening_outstanding_id=out.id) <= Decimal("0.00"):
                cancelled += PaymentReminder.objects.filter(
                    target_opening_outstanding_id=out.id,
                    status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING, ReminderStatus.SCHEDULED],
                ).update(
                    status=ReminderStatus.CANCELLED,
                    notes="Auto-cancelled: legacy receivable & penalties settled.",
                )
    return cancelled
