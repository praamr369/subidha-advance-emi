"""
Scheduled collection dates, strict reminder orchestration, and manual penalty
assessment/collection/waiver for Direct Sale Outstandings and Legacy Opening Outstandings.

Design invariants:
- Penalties are NEVER automatically charged in the background; admins configure
  optional suggestion rules and explicitly assess, collect, or waive each penalty.
- OutstandingPenalty records are strictly append-only (waivers adjust status/waived_amount;
  rows are never deleted).
- Assessing/collecting/waiving penalties posts balanced double-entry JournalEntry records
  when the accounting chart accounts are configured.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from django.db import transaction
from django.utils import timezone

from accounting.models import (
    ChartOfAccount,
    ChartOfAccountType,
    CustomerOpeningOutstanding,
    FinanceAccount,
    FinanceAccountCoaMapping,
    FinanceAccountMappingPurpose,
    JournalEntryType,
)
from accounting.services.finance_account_collection_guard import (
    assert_finance_account_allowed_for_payment_collection,
)
from accounting.services.journal_posting_service import create_journal_entry, post_journal_entry
from audit.models import AuditLog
from billing.models import (
    DirectSale,
    DirectSaleStatus,
    OutstandingPenalty,
    OutstandingPenaltyMode,
    OutstandingPenaltySource,
    OutstandingPenaltyStatus,
)
from subscriptions.models import q2
from subscriptions.services.audit_service import log_audit

MONEY_ZERO = Decimal("0.00")
_UNSET = object()


def _money(value: Any) -> Decimal:
    return q2(Decimal(str(value if value is not None else MONEY_ZERO)))


def _resolve_target_record(*, source_type: str, source_id: int, lock: bool = False):
    normalized = (source_type or "").strip().upper()
    if normalized == OutstandingPenaltySource.DIRECT_SALE:
        qs = DirectSale.objects.select_related("customer", "branch")
        if lock:
            qs = qs.select_for_update(of=("self",))
        target = qs.filter(pk=source_id).first()
        if target is None:
            raise ValueError("Direct sale record not found.")
        return normalized, target
    if normalized in {OutstandingPenaltySource.LEGACY_RECEIVABLE, "LEGACY"}:
        qs = CustomerOpeningOutstanding.objects.select_related("customer", "migration_row__batch")
        if lock:
            qs = qs.select_for_update(of=("self",))
        target = qs.filter(pk=source_id).first()
        if target is None:
            raise ValueError("Legacy customer opening outstanding record not found.")
        return OutstandingPenaltySource.LEGACY_RECEIVABLE, target
    raise ValueError("source_type must be DIRECT_SALE or LEGACY_RECEIVABLE.")


def _effective_due_date_for_target(*, source_type: str, target) -> date:
    if source_type == OutstandingPenaltySource.DIRECT_SALE:
        return target.outstanding_due_date or target.sale_date
    return target.outstanding_due_date or target.entry_date


def _principal_balance_for_target(*, source_type: str, target) -> Decimal:
    if source_type == OutstandingPenaltySource.DIRECT_SALE:
        return _money(target.balance_total)
    return _money(target.balance_remaining)


def resolve_penalty_suggestion(
    *,
    principal_balance: Decimal,
    due_date: date | None,
    penalty_enabled: bool,
    penalty_mode: str,
    penalty_rate_or_amount: Decimal,
    penalty_grace_days: int = 0,
    as_of_date: date | None = None,
) -> dict[str, Any]:
    """Compute a transparent manual-penalty suggestion from rule config (never auto-posted)."""
    today = as_of_date or timezone.localdate()
    balance = _money(principal_balance)
    rate = _money(penalty_rate_or_amount)
    grace_days = max(int(penalty_grace_days or 0), 0)

    if not due_date:
        return {
            "overdue_days": 0,
            "chargeable_days": 0,
            "grace_end_date": None,
            "is_past_grace": False,
            "suggested_amount": "0.00",
        }

    grace_end = due_date + timedelta(days=grace_days)
    overdue_days = max((today - due_date).days, 0)
    chargeable_days = max((today - grace_end).days, 0)
    is_past_grace = chargeable_days > 0 and balance > MONEY_ZERO

    suggested = MONEY_ZERO
    if penalty_enabled and is_past_grace and rate > MONEY_ZERO:
        mode = (penalty_mode or OutstandingPenaltyMode.MANUAL_ONLY).upper()
        if mode == OutstandingPenaltyMode.FIXED:
            suggested = rate
        elif mode == OutstandingPenaltyMode.PERCENT:
            suggested = q2((balance * rate) / Decimal("100.00"))
        elif mode == OutstandingPenaltyMode.DAILY_FIXED:
            suggested = q2(rate * Decimal(str(chargeable_days)))

    return {
        "overdue_days": overdue_days,
        "chargeable_days": chargeable_days,
        "grace_end_date": grace_end.isoformat(),
        "is_past_grace": is_past_grace,
        "suggested_amount": f"{suggested:.2f}",
    }


def build_penalty_summary_for_target(*, source_type: str, source_id: int, target=None, as_of_date: date | None = None) -> dict[str, Any]:
    if target is None:
        source_type, target = _resolve_target_record(source_type=source_type, source_id=source_id, lock=False)
    due_date = _effective_due_date_for_target(source_type=source_type, target=target)
    principal_balance = _principal_balance_for_target(source_type=source_type, target=target)

    filter_kwargs = (
        {"direct_sale_id": target.id}
        if source_type == OutstandingPenaltySource.DIRECT_SALE
        else {"opening_outstanding_id": target.id}
    )
    penalties = list(
        OutstandingPenalty.objects.select_related("assessed_by", "waived_by", "finance_account")
        .filter(**filter_kwargs)
        .order_by("-assessed_date", "-id")
    )
    assessed_total = sum((_money(p.amount) for p in penalties), MONEY_ZERO)
    paid_total = sum((_money(p.paid_amount) for p in penalties), MONEY_ZERO)
    waived_total = sum((_money(p.waived_amount) for p in penalties), MONEY_ZERO)
    outstanding_total = sum((_money(p.balance_remaining) for p in penalties), MONEY_ZERO)

    suggestion = resolve_penalty_suggestion(
        principal_balance=principal_balance,
        due_date=due_date,
        penalty_enabled=bool(getattr(target, "penalty_enabled", False)),
        penalty_mode=getattr(target, "penalty_mode", OutstandingPenaltyMode.MANUAL_ONLY),
        penalty_rate_or_amount=_money(getattr(target, "penalty_rate_or_amount", MONEY_ZERO)),
        penalty_grace_days=int(getattr(target, "penalty_grace_days", 0) or 0),
        as_of_date=as_of_date,
    )

    return {
        "source_type": source_type,
        "source_id": target.id,
        "outstanding_due_date": target.outstanding_due_date.isoformat() if target.outstanding_due_date else None,
        "effective_due_date": due_date.isoformat() if due_date else None,
        "collection_schedule_notes": target.collection_schedule_notes or "",
        "principal_balance": f"{principal_balance:.2f}",
        "penalty_config": {
            "penalty_enabled": bool(target.penalty_enabled),
            "penalty_mode": target.penalty_mode,
            "penalty_rate_or_amount": f"{_money(target.penalty_rate_or_amount):.2f}",
            "penalty_grace_days": int(target.penalty_grace_days or 0),
            "penalty_notes": target.penalty_notes or "",
        },
        "suggestion": suggestion,
        "penalty_totals": {
            "assessed_total": f"{assessed_total:.2f}",
            "paid_total": f"{paid_total:.2f}",
            "waived_total": f"{waived_total:.2f}",
            "outstanding_total": f"{outstanding_total:.2f}",
        },
        "penalties": [
            {
                "id": p.id,
                "assessed_date": p.assessed_date.isoformat() if p.assessed_date else None,
                "due_date_snapshot": p.due_date_snapshot.isoformat() if p.due_date_snapshot else None,
                "amount": f"{_money(p.amount):.2f}",
                "paid_amount": f"{_money(p.paid_amount):.2f}",
                "waived_amount": f"{_money(p.waived_amount):.2f}",
                "balance_remaining": f"{_money(p.balance_remaining):.2f}",
                "status": p.status,
                "reason": p.reason,
                "notes": p.notes,
                "waiver_reason": p.waiver_reason,
                "assessed_by_username": getattr(p.assessed_by, "username", None),
                "waived_by_username": getattr(p.waived_by, "username", None),
                "finance_account_name": getattr(p.finance_account, "name", None),
                "paid_at": p.paid_at.isoformat() if p.paid_at else None,
            }
            for p in penalties
        ],
    }


@transaction.atomic
def update_outstanding_schedule_and_penalty_config(
    *,
    source_type: str,
    source_id: int,
    performed_by=None,
    outstanding_due_date=_UNSET,
    collection_schedule_notes=_UNSET,
    penalty_enabled=_UNSET,
    penalty_mode=_UNSET,
    penalty_rate_or_amount=_UNSET,
    penalty_grace_days=_UNSET,
    penalty_notes=_UNSET,
) -> dict[str, Any]:
    """Manually set/update collection due date and manual penalty configuration."""
    normalized_type, target = _resolve_target_record(
        source_type=source_type,
        source_id=source_id,
        lock=True,
    )

    update_fields: list[str] = []
    if outstanding_due_date is not _UNSET:
        target.outstanding_due_date = outstanding_due_date
        update_fields.append("outstanding_due_date")
    if collection_schedule_notes is not _UNSET:
        target.collection_schedule_notes = (collection_schedule_notes or "").strip()
        update_fields.append("collection_schedule_notes")
    if penalty_enabled is not _UNSET:
        target.penalty_enabled = bool(penalty_enabled)
        update_fields.append("penalty_enabled")
    if penalty_mode is not _UNSET:
        mode = (penalty_mode or OutstandingPenaltyMode.MANUAL_ONLY).strip().upper()
        if mode not in OutstandingPenaltyMode.values:
            raise ValueError(f"Invalid penalty_mode '{penalty_mode}'.")
        target.penalty_mode = mode
        update_fields.append("penalty_mode")
    if penalty_rate_or_amount is not _UNSET:
        rate = _money(penalty_rate_or_amount)
        if rate < MONEY_ZERO:
            raise ValueError("penalty_rate_or_amount cannot be negative.")
        target.penalty_rate_or_amount = rate
        update_fields.append("penalty_rate_or_amount")

    effective_mode = getattr(target, "penalty_mode", OutstandingPenaltyMode.MANUAL_ONLY)
    effective_rate = _money(getattr(target, "penalty_rate_or_amount", MONEY_ZERO))
    if effective_mode == OutstandingPenaltyMode.PERCENT and effective_rate > Decimal("100.00"):
        raise ValueError("Percentage penalty rate cannot exceed 100.00%.")
    if penalty_grace_days is not _UNSET:
        grace = int(penalty_grace_days or 0)
        if grace < 0:
            raise ValueError("penalty_grace_days cannot be negative.")
        target.penalty_grace_days = grace
        update_fields.append("penalty_grace_days")
    if penalty_notes is not _UNSET:
        target.penalty_notes = (penalty_notes or "").strip()
        update_fields.append("penalty_notes")

    if update_fields:
        update_fields.append("updated_at")
        target.save(update_fields=update_fields)
        if outstanding_due_date is not _UNSET:
            from reminders.models import PaymentReminder, ReminderStatus

            new_due = target.outstanding_due_date or (
                target.sale_date
                if normalized_type == OutstandingPenaltySource.DIRECT_SALE
                else target.entry_date
            )
            stale_filter = (
                {"target_direct_sale_id": target.id}
                if normalized_type == OutstandingPenaltySource.DIRECT_SALE
                else {"target_opening_outstanding_id": target.id}
            )
            PaymentReminder.objects.filter(
                status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING],
                **stale_filter,
            ).exclude(due_date=new_due).update(
                status=ReminderStatus.CANCELLED,
                notes="Superseded: collection schedule date updated.",
            )
        log_audit(
            action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
            instance=target,
            performed_by=performed_by,
            metadata={
                "event": "OUTSTANDING_SCHEDULE_PENALTY_CONFIG_UPDATED",
                "source_type": normalized_type,
                "source_id": target.id,
                "outstanding_due_date": (
                    target.outstanding_due_date.isoformat() if target.outstanding_due_date else None
                ),
                "penalty_enabled": target.penalty_enabled,
                "penalty_mode": target.penalty_mode,
                "penalty_rate_or_amount": str(target.penalty_rate_or_amount),
                "penalty_grace_days": target.penalty_grace_days,
            },
        )

    return build_penalty_summary_for_target(
        source_type=normalized_type,
        source_id=target.id,
        target=target,
    )


def _resolve_receivable_coa() -> ChartOfAccount | None:
    return ChartOfAccount.objects.filter(
        system_code="CUSTOMER_RECEIVABLE",
        is_active=True,
    ).first()


def _resolve_or_create_penalty_income_coa() -> ChartOfAccount | None:
    existing = (
        ChartOfAccount.objects.filter(
            system_code__in=["PENALTY_INCOME", "LATE_FEE_INCOME", "DAMAGE_RECOVERY"],
            is_active=True,
        )
        .order_by("id")
        .first()
    )
    if existing is not None:
        return existing
    if not ChartOfAccount.objects.exists():
        return None
    coa, _ = ChartOfAccount.objects.get_or_create(
        system_code="PENALTY_INCOME",
        defaults={
            "code": "PEN-4000",
            "name": "Penalty & Late Fee Income",
            "account_type": ChartOfAccountType.INCOME,
            "is_active": True,
        },
    )
    return coa


def _resolve_finance_account_collection_coa(finance_account: FinanceAccount) -> ChartOfAccount:
    preferred_purposes = [
        FinanceAccountMappingPurpose.CASH_COLLECTION,
        FinanceAccountMappingPurpose.UPI_COLLECTION,
        FinanceAccountMappingPurpose.BANK_COLLECTION,
        FinanceAccountMappingPurpose.PAYMENT_GATEWAY_COLLECTION,
    ]
    mapping = (
        FinanceAccountCoaMapping.objects.select_related("chart_account")
        .filter(
            finance_account_id=finance_account.id,
            is_active=True,
            purpose__in=preferred_purposes,
            chart_account__is_active=True,
        )
        .order_by("-is_default", "id")
        .first()
    )
    if mapping and mapping.chart_account_id:
        return mapping.chart_account
    if finance_account.chart_account_id:
        return finance_account.chart_account
    raise ValueError("Selected finance account has no active chart-of-account collection mapping.")


@transaction.atomic
def assess_manual_outstanding_penalty(
    *,
    source_type: str,
    source_id: int,
    amount,
    performed_by=None,
    assessed_date: date | None = None,
    reason: str = "",
    notes: str = "",
    post_to_ledger: bool = True,
) -> OutstandingPenalty:
    """Manually assess an overdue/default penalty against a Direct Sale or Legacy Outstanding."""
    normalized_type, target = _resolve_target_record(
        source_type=source_type,
        source_id=source_id,
        lock=True,
    )
    penalty_amount = _money(amount)
    if penalty_amount <= MONEY_ZERO:
        raise ValueError("Penalty amount must be greater than zero.")

    principal_balance = _principal_balance_for_target(source_type=normalized_type, target=target)
    if principal_balance <= MONEY_ZERO:
        raise ValueError("Cannot assess a late-payment penalty on a fully settled balance.")

    if normalized_type == OutstandingPenaltySource.DIRECT_SALE:
        if target.status not in {DirectSaleStatus.INVOICED, DirectSaleStatus.DELIVERED, DirectSaleStatus.CONFIRMED}:
            raise ValueError(f"Cannot assess penalty for direct sale in status '{target.status}'.")

    effective_due_date = _effective_due_date_for_target(source_type=normalized_type, target=target)
    effective_assessed_date = assessed_date or timezone.localdate()

    assessed_journal = None
    if post_to_ledger:
        ar_coa = _resolve_receivable_coa()
        penalty_coa = _resolve_or_create_penalty_income_coa()
        if ar_coa is not None and penalty_coa is not None:
            ref_label = (
                target.sale_no or f"DS-{target.id}"
                if normalized_type == OutstandingPenaltySource.DIRECT_SALE
                else f"LEGACY-{target.id}"
            )
            memo = f"Manual overdue penalty assessed on {ref_label}: ₹{penalty_amount:.2f}"
            assessed_journal = create_journal_entry(
                entry_date=effective_assessed_date,
                entry_type=JournalEntryType.SYSTEM_BRIDGE,
                memo=memo,
                source_model="OutstandingPenalty",
                source_id=f"{normalized_type}:{target.id}:{timezone.now().timestamp()}",
                voucher_type="OUTSTANDING_PENALTY_ACCRUAL",
                source_type="OUTSTANDING_PENALTY_ACCRUAL",
                source_reference=f"PENALTY:ASSESS:{normalized_type}:{target.id}:{timezone.now().isoformat()}",
                lines=[
                    {
                        "chart_account": ar_coa,
                        "debit_amount": penalty_amount,
                        "credit_amount": MONEY_ZERO,
                        "description": memo,
                    },
                    {
                        "chart_account": penalty_coa,
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": penalty_amount,
                        "description": memo,
                    },
                ],
            )
            assessed_journal, _ = post_journal_entry(journal_entry_id=assessed_journal.id, posted_by=performed_by)

    penalty = OutstandingPenalty.objects.create(
        source_type=normalized_type,
        direct_sale=target if normalized_type == OutstandingPenaltySource.DIRECT_SALE else None,
        opening_outstanding=target if normalized_type == OutstandingPenaltySource.LEGACY_RECEIVABLE else None,
        customer=target.customer,
        branch=getattr(target, "branch", None),
        assessed_date=effective_assessed_date,
        due_date_snapshot=effective_due_date,
        amount=penalty_amount,
        status=OutstandingPenaltyStatus.ASSESSED,
        reason=(reason or "Manual overdue collection penalty").strip(),
        notes=(notes or "").strip(),
        assessed_by=performed_by,
        assessed_journal_entry=assessed_journal,
    )

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=penalty,
        performed_by=performed_by,
        metadata={
            "event": "OUTSTANDING_PENALTY_ASSESSED",
            "penalty_id": penalty.id,
            "source_type": normalized_type,
            "source_id": target.id,
            "amount": str(penalty_amount),
            "due_date_snapshot": effective_due_date.isoformat() if effective_due_date else None,
        },
    )
    return penalty


@transaction.atomic
def collect_outstanding_penalty(
    *,
    penalty_id: int,
    amount,
    finance_account_id: int,
    performed_by=None,
    receipt_date: date | None = None,
    payment_method: str = "",
    reference_no: str = "",
    notes: str = "",
) -> OutstandingPenalty:
    """Collect cash/UPI/bank payment toward an assessed manual OutstandingPenalty."""
    penalty = (
        OutstandingPenalty.objects.select_for_update(of=("self",))
        .select_related("direct_sale", "opening_outstanding", "customer")
        .filter(pk=penalty_id)
        .first()
    )
    if penalty is None:
        raise ValueError("Penalty record not found.")
    if penalty.status in {OutstandingPenaltyStatus.PAID, OutstandingPenaltyStatus.WAIVED}:
        raise ValueError(f"Penalty is already {penalty.status}.")

    collect_amount = _money(amount)
    if collect_amount <= MONEY_ZERO:
        raise ValueError("Collection amount must be greater than zero.")
    remaining = _money(penalty.balance_remaining)
    if collect_amount > remaining:
        raise ValueError(f"Collection amount ₹{collect_amount:.2f} exceeds remaining penalty balance ₹{remaining:.2f}.")

    account = FinanceAccount.objects.select_for_update(of=("self",)).filter(pk=finance_account_id).first()
    if account is None:
        raise ValueError("Finance account not found.")
    assert_finance_account_allowed_for_payment_collection(account)
    debit_coa = _resolve_finance_account_collection_coa(account)

    credit_coa = None
    if penalty.assessed_journal_entry_id:
        credit_coa = _resolve_receivable_coa()
    if credit_coa is None:
        credit_coa = _resolve_or_create_penalty_income_coa()

    effective_date = receipt_date or timezone.localdate()
    settlement_journal = None
    if credit_coa is not None:
        memo = f"Penalty collection #{penalty.id} ({penalty.source_type}) via {account.name}: ₹{collect_amount:.2f}"
        settlement_journal = create_journal_entry(
            entry_date=effective_date,
            entry_type=JournalEntryType.SYSTEM_BRIDGE,
            memo=memo,
            source_model="OutstandingPenalty",
            source_id=str(penalty.id),
            voucher_type="OUTSTANDING_PENALTY_COLLECTION",
            source_type="OUTSTANDING_PENALTY_COLLECTION",
            source_reference=f"PENALTY:COLLECT:{penalty.id}:{timezone.now().isoformat()}",
            lines=[
                {
                    "chart_account": debit_coa,
                    "debit_amount": collect_amount,
                    "credit_amount": MONEY_ZERO,
                    "description": memo,
                },
                {
                    "chart_account": credit_coa,
                    "debit_amount": MONEY_ZERO,
                    "credit_amount": collect_amount,
                    "description": memo,
                },
            ],
        )
        settlement_journal, _ = post_journal_entry(journal_entry_id=settlement_journal.id, posted_by=performed_by)

    penalty.paid_amount = q2(_money(penalty.paid_amount) + collect_amount)
    penalty.finance_account = account
    penalty.payment_method = (payment_method or account.kind or "CASH").strip().upper()
    if reference_no:
        penalty.reference_no = reference_no.strip()
    if notes:
        penalty.notes = f"{(penalty.notes or '').strip()}\n{notes.strip()}".strip()
    penalty.paid_at = timezone.now()
    if settlement_journal is not None:
        penalty.settlement_journal_entry = settlement_journal
    penalty.status = (
        OutstandingPenaltyStatus.PAID
        if penalty.balance_remaining <= MONEY_ZERO
        else OutstandingPenaltyStatus.PARTIALLY_PAID
    )
    penalty.save()

    if penalty.balance_remaining <= MONEY_ZERO:
        from reminders.services.reminder_generation_service import auto_cancel_settled_outstanding_reminders

        auto_cancel_settled_outstanding_reminders(
            direct_sale_id=penalty.direct_sale_id,
            opening_outstanding_id=penalty.opening_outstanding_id,
        )

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=penalty,
        performed_by=performed_by,
        metadata={
            "event": "OUTSTANDING_PENALTY_COLLECTED",
            "penalty_id": penalty.id,
            "collected_amount": str(collect_amount),
            "remaining": str(penalty.balance_remaining),
            "finance_account_id": account.id,
        },
    )
    return penalty


@transaction.atomic
def waive_outstanding_penalty(
    *,
    penalty_id: int,
    amount=None,
    waiver_reason: str = "",
    performed_by=None,
) -> OutstandingPenalty:
    """Manually waive all or remaining unpaid balance of an OutstandingPenalty (append-only audit)."""
    penalty = OutstandingPenalty.objects.select_for_update(of=("self",)).filter(pk=penalty_id).first()
    if penalty is None:
        raise ValueError("Penalty record not found.")
    remaining = _money(penalty.balance_remaining)
    if remaining <= MONEY_ZERO:
        raise ValueError("Penalty has no remaining unpaid balance to waive.")

    waive_amount = remaining if amount is None else _money(amount)
    if waive_amount <= MONEY_ZERO:
        raise ValueError("Waiver amount must be greater than zero.")
    if waive_amount > remaining:
        raise ValueError(f"Waiver amount ₹{waive_amount:.2f} exceeds remaining penalty balance ₹{remaining:.2f}.")

    if penalty.assessed_journal_entry_id:
        ar_coa = _resolve_receivable_coa()
        penalty_coa = _resolve_or_create_penalty_income_coa()
        if ar_coa is not None and penalty_coa is not None:
            memo = f"Manual penalty waiver #{penalty.id}: ₹{waive_amount:.2f}"
            reversal_journal = create_journal_entry(
                entry_date=timezone.localdate(),
                entry_type=JournalEntryType.SYSTEM_BRIDGE,
                memo=memo,
                source_model="OutstandingPenalty",
                source_id=str(penalty.id),
                voucher_type="OUTSTANDING_PENALTY_WAIVER",
                source_type="OUTSTANDING_PENALTY_WAIVER",
                source_reference=f"PENALTY:WAIVE:{penalty.id}:{timezone.now().isoformat()}",
                lines=[
                    {
                        "chart_account": penalty_coa,
                        "debit_amount": waive_amount,
                        "credit_amount": MONEY_ZERO,
                        "description": memo,
                    },
                    {
                        "chart_account": ar_coa,
                        "debit_amount": MONEY_ZERO,
                        "credit_amount": waive_amount,
                        "description": memo,
                    },
                ],
            )
            post_journal_entry(journal_entry_id=reversal_journal.id, posted_by=performed_by)

    penalty.waived_amount = q2(_money(penalty.waived_amount) + waive_amount)
    penalty.waived_by = performed_by
    penalty.waived_at = timezone.now()
    penalty.waiver_reason = (waiver_reason or "Manual admin waiver").strip()
    if penalty.balance_remaining <= MONEY_ZERO:
        penalty.status = (
            OutstandingPenaltyStatus.PAID
            if _money(penalty.paid_amount) > MONEY_ZERO
            else OutstandingPenaltyStatus.WAIVED
        )
    else:
        penalty.status = OutstandingPenaltyStatus.PARTIALLY_PAID
    penalty.save()

    if penalty.balance_remaining <= MONEY_ZERO:
        from reminders.services.reminder_generation_service import auto_cancel_settled_outstanding_reminders

        auto_cancel_settled_outstanding_reminders(
            direct_sale_id=penalty.direct_sale_id,
            opening_outstanding_id=penalty.opening_outstanding_id,
        )

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=penalty,
        performed_by=performed_by,
        metadata={
            "event": "OUTSTANDING_PENALTY_WAIVED",
            "penalty_id": penalty.id,
            "waived_amount": str(waive_amount),
            "waiver_reason": penalty.waiver_reason,
        },
    )
    return penalty
