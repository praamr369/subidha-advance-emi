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

import calendar
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from django.db import transaction
from django.db.models import Max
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
    CollectionIntervalUnit,
    DirectSale,
    DirectSaleCollectionInstallment,
    DirectSaleInstallmentStatus,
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
_INACTIVE_DIRECT_SALE_STATUSES = {
    DirectSaleStatus.CANCELLED,
    DirectSaleStatus.CANCELLED_PRE_INVOICE,
    DirectSaleStatus.CANCELLED_AFTER_DELIVERY,
    DirectSaleStatus.REVERSED_POST_INVOICE,
    DirectSaleStatus.RETURNED,
    DirectSaleStatus.EXCHANGED_CLOSED,
    DirectSaleStatus.ARCHIVED,
}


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


def _add_calendar_months(base_date: date, months: int) -> date:
    total_months = (base_date.month - 1) + months
    year = base_date.year + (total_months // 12)
    month = (total_months % 12) + 1
    max_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(base_date.day, max_day))


def _add_interval_step(
    base_date: date,
    *,
    steps: int,
    interval_value: int,
    interval_unit: str,
) -> date:
    if steps <= 0:
        return base_date
    unit = (interval_unit or CollectionIntervalUnit.DAYS).strip().upper()
    if unit == CollectionIntervalUnit.MONTHS:
        return _add_calendar_months(base_date, steps * interval_value)
    return base_date + timedelta(days=steps * interval_value)


def _split_amount_equally(total: Decimal, count: int) -> list[Decimal]:
    total_dec = _money(total)
    if count <= 1:
        return [total_dec]
    per_part = (total_dec / Decimal(str(count))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    parts = [per_part for _ in range(count - 1)]
    remainder = q2(total_dec - sum(parts, MONEY_ZERO))
    if remainder <= MONEY_ZERO:
        per_part = (total_dec // Decimal(str(count))) if total_dec >= Decimal(str(count)) else Decimal("0.01")
        per_part = q2(per_part)
        parts = [per_part for _ in range(count - 1)]
        remainder = q2(total_dec - sum(parts, MONEY_ZERO))
    parts.append(remainder)
    return parts


def _serialize_installments_for_sale(sale: DirectSale) -> dict[str, Any]:
    rows = list(
        DirectSaleCollectionInstallment.objects.filter(direct_sale_id=sale.id, is_active=True)
        .order_by("installment_no", "id")
    )
    paid_count = sum(1 for r in rows if r.status == DirectSaleInstallmentStatus.PAID)
    pending_rows = [r for r in rows if r.status != DirectSaleInstallmentStatus.PAID]
    next_row = pending_rows[0] if pending_rows else None
    remaining_scheduled_total = sum((_money(r.balance_remaining) for r in pending_rows), MONEY_ZERO)
    current_balance = _money(sale.balance_total)
    schedule_variance = q2(current_balance - remaining_scheduled_total) if rows else MONEY_ZERO
    return {
        "installments_count": int(getattr(sale, "collection_installments_count", 1) or 1),
        "interval_value": int(getattr(sale, "collection_interval_value", 30) or 30),
        "interval_unit": getattr(sale, "collection_interval_unit", CollectionIntervalUnit.DAYS),
        "total_installments": len(rows),
        "paid_installments_count": paid_count,
        "pending_installments_count": len(pending_rows),
        "next_installment_no": next_row.installment_no if next_row else None,
        "next_due_date": next_row.due_date.isoformat() if next_row else None,
        "next_due_amount": f"{_money(next_row.balance_remaining):.2f}" if next_row else None,
        "remaining_scheduled_total": f"{remaining_scheduled_total:.2f}",
        "schedule_variance": f"{schedule_variance:.2f}",
        "installments": [
            {
                "id": r.id,
                "installment_no": r.installment_no,
                "due_date": r.due_date.isoformat(),
                "amount": f"{_money(r.amount):.2f}",
                "paid_amount": f"{_money(r.paid_amount):.2f}",
                "balance_remaining": f"{_money(r.balance_remaining):.2f}",
                "status": r.status,
                "paid_at": r.paid_at.isoformat() if r.paid_at else None,
                "notes": r.notes,
            }
            for r in rows
        ],
    }


@transaction.atomic
def configure_direct_sale_collection_schedule(
    *,
    direct_sale_id: int,
    performed_by=None,
    installments_count: int | None = None,
    interval_value: int | None = None,
    interval_unit: str | None = None,
    first_due_date: date | None = None,
    custom_installments: list[dict[str, Any]] | None = None,
    sale: DirectSale | None = None,
) -> dict[str, Any]:
    """
    Create or replace (append-only via schedule_version) a Direct Sale installment schedule:
    splits current unpaid balance `y` into `z` installments spaced by `interval_value` DAYS/MONTHS
    (defaults to 30 days / 1 month).
    """
    if sale is None:
        sale = DirectSale.objects.select_for_update(of=("self",)).get(pk=direct_sale_id)

    count = int(installments_count if installments_count is not None else (sale.collection_installments_count or 1))
    if count < 1 or count > 60:
        raise ValueError("collection_installments_count must be between 1 and 60.")

    unit = (
        (interval_unit or sale.collection_interval_unit or CollectionIntervalUnit.DAYS)
        .strip()
        .upper()
    )
    if unit not in CollectionIntervalUnit.values:
        raise ValueError(f"Invalid collection_interval_unit '{unit}'.")

    default_val = 1 if unit == CollectionIntervalUnit.MONTHS else 30
    interval_val = int(
        interval_value
        if interval_value is not None
        else (sale.collection_interval_value or default_val)
    )
    if interval_val < 1 or interval_val > 365:
        raise ValueError("collection_interval_value must be between 1 and 365.")

    balance = _money(sale.balance_total)
    max_version = (
        DirectSaleCollectionInstallment.objects.filter(direct_sale_id=sale.id).aggregate(
            m=Max("schedule_version")
        )["m"]
        or 0
    )
    next_version = int(max_version) + 1

    # Retire prior active installment rows cleanly without DELETE
    DirectSaleCollectionInstallment.objects.filter(
        direct_sale_id=sale.id,
        is_active=True,
    ).update(
        is_active=False,
        status=DirectSaleInstallmentStatus.SUPERSEDED,
        updated_at=timezone.now(),
    )

    if balance <= MONEY_ZERO:
        sale.collection_installments_count = count
        sale.collection_interval_value = interval_val
        sale.collection_interval_unit = unit
        sale.save(
            update_fields=[
                "collection_installments_count",
                "collection_interval_value",
                "collection_interval_unit",
                "updated_at",
            ]
        )
        sync_collection_memos_for_source(
            source_type=OutstandingPenaltySource.DIRECT_SALE,
            source_id=sale.id,
            performed_by=performed_by,
            target=sale,
        )
        return _serialize_installments_for_sale(sale)

    planned_rows: list[tuple[date, Decimal, str]] = []
    if custom_installments:
        if len(custom_installments) > 60:
            raise ValueError("Maximum 60 installments allowed per direct sale.")
        running = MONEY_ZERO
        for idx, item in enumerate(custom_installments, start=1):
            raw_date = item.get("due_date")
            if isinstance(raw_date, date):
                due_dt = raw_date
            else:
                try:
                    due_dt = date.fromisoformat(str(raw_date))
                except (TypeError, ValueError) as exc:
                    raise ValueError(f"Installment #{idx}: invalid due_date.") from exc
            amt = _money(item.get("amount"))
            if amt <= MONEY_ZERO:
                raise ValueError(f"Installment #{idx}: amount must be greater than zero.")
            running = q2(running + amt)
            planned_rows.append((due_dt, amt, (item.get("notes") or "").strip()))
        if running != balance:
            raise ValueError(
                f"Custom installments total (₹{running:.2f}) must equal remaining balance (₹{balance:.2f})."
            )
        count = len(planned_rows)
    else:
        resolved_first_due = (
            first_due_date
            or sale.outstanding_due_date
            or _add_interval_step(
                sale.sale_date,
                steps=1,
                interval_value=interval_val,
                interval_unit=unit,
            )
        )
        amounts = _split_amount_equally(balance, count)
        for idx, amt in enumerate(amounts):
            due_dt = _add_interval_step(
                resolved_first_due,
                steps=idx,
                interval_value=interval_val,
                interval_unit=unit,
            )
            planned_rows.append((due_dt, amt, ""))

    for idx, (due_dt, amt, note_txt) in enumerate(planned_rows, start=1):
        DirectSaleCollectionInstallment.objects.create(
            direct_sale=sale,
            schedule_version=next_version,
            is_active=True,
            installment_no=idx,
            due_date=due_dt,
            amount=amt,
            paid_amount=MONEY_ZERO,
            status=DirectSaleInstallmentStatus.PENDING,
            notes=note_txt,
        )

    sale.outstanding_due_date = planned_rows[0][0]
    sale.collection_installments_count = count
    sale.collection_interval_value = interval_val
    sale.collection_interval_unit = unit
    sale.save(
        update_fields=[
            "outstanding_due_date",
            "collection_installments_count",
            "collection_interval_value",
            "collection_interval_unit",
            "updated_at",
        ]
    )

    from reminders.models import PaymentReminder, ReminderStatus

    PaymentReminder.objects.filter(
        target_direct_sale_id=sale.id,
        status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING],
    ).update(
        status=ReminderStatus.CANCELLED,
        notes=f"Superseded by installment collection schedule v{next_version}.",
    )

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=sale,
        performed_by=performed_by,
        metadata={
            "event": "DIRECT_SALE_COLLECTION_SCHEDULE_CONFIGURED",
            "direct_sale_id": sale.id,
            "schedule_version": next_version,
            "installments_count": count,
            "interval_value": interval_val,
            "interval_unit": unit,
            "first_due_date": planned_rows[0][0].isoformat(),
            "balance_scheduled": str(balance),
        },
    )
    sync_collection_memos_for_source(
        source_type=OutstandingPenaltySource.DIRECT_SALE,
        source_id=sale.id,
        performed_by=performed_by,
        target=sale,
    )
    return _serialize_installments_for_sale(sale)


@transaction.atomic
def reconcile_direct_sale_installments_from_settlement(sale: DirectSale) -> None:
    """
    Keep active DirectSaleCollectionInstallment rows FIFO-reconciled with current `sale.balance_total`
    (works seamlessly for forward partial/full collections AND receipt void reversals).
    """
    active = list(
        DirectSaleCollectionInstallment.objects.select_for_update(of=("self",))
        .filter(direct_sale_id=sale.id, is_active=True)
        .order_by("installment_no", "id")
    )
    if not active:
        return

    plan_total = sum((_money(i.amount) for i in active), MONEY_ZERO)
    current_balance = _money(sale.balance_total)
    collected_toward_plan = q2(max(plan_total - current_balance, MONEY_ZERO))

    now = timezone.now()
    next_unpaid_due: date | None = None
    remaining_credit = collected_toward_plan

    for inst in active:
        inst_amount = _money(inst.amount)
        applied = min(remaining_credit, inst_amount)
        remaining_credit = q2(max(remaining_credit - applied, MONEY_ZERO))
        if applied >= inst_amount:
            next_status = DirectSaleInstallmentStatus.PAID
            next_paid_at = inst.paid_at or now
        elif applied > MONEY_ZERO:
            next_status = DirectSaleInstallmentStatus.PARTIAL
            next_paid_at = None
            if next_unpaid_due is None:
                next_unpaid_due = inst.due_date
        else:
            next_status = DirectSaleInstallmentStatus.PENDING
            next_paid_at = None
            if next_unpaid_due is None:
                next_unpaid_due = inst.due_date

        if (
            _money(inst.paid_amount) != applied
            or inst.status != next_status
            or inst.paid_at != next_paid_at
        ):
            inst.paid_amount = applied
            inst.status = next_status
            inst.paid_at = next_paid_at
            inst.save(update_fields=["paid_amount", "status", "paid_at", "updated_at"])

    target_due_date = next_unpaid_due or active[-1].due_date
    if sale.outstanding_due_date != target_due_date:
        sale.outstanding_due_date = target_due_date
        sale.save(update_fields=["outstanding_due_date", "updated_at"])
    sync_collection_memos_for_source(
        source_type=OutstandingPenaltySource.DIRECT_SALE,
        source_id=sale.id,
        target=sale,
    )


def _resolve_memo_owner_user(performed_by=None):
    if performed_by is not None and getattr(performed_by, "id", None) and getattr(performed_by, "is_authenticated", True):
        return performed_by
    from django.contrib.auth import get_user_model

    UserModel = get_user_model()
    return (
        UserModel.objects.filter(is_active=True, is_staff=True).order_by("-is_superuser", "id").first()
    )


def sync_collection_memos_for_source(
    *,
    source_type: str,
    source_id: int,
    performed_by=None,
    target=None,
) -> None:
    """
    Create or update DashboardMemo rows on the scheduled collection date(s) for
    Direct Sales and Legacy Opening Outstandings (append-only; never uses DELETE).
    """
    from system_jobs.models import DashboardMemo

    norm_type = (source_type or "").strip().upper()
    if norm_type == "LEGACY":
        norm_type = OutstandingPenaltySource.LEGACY_RECEIVABLE
    if target is None:
        norm_type, target = _resolve_target_record(source_type=norm_type, source_id=source_id, lock=False)

    existing_memos = list(
        DashboardMemo.objects.filter(source_type=norm_type, source_id=target.id).order_by("installment_no", "id")
    )
    owner = _resolve_memo_owner_user(performed_by)
    if owner is None and not existing_memos:
        return
    if owner is None and existing_memos:
        owner = existing_memos[0].user

    today = timezone.localdate()
    desired_specs: list[tuple[int | None, date, str, str, str, bool]] = []

    penalty_filter = (
        {"direct_sale_id": target.id}
        if norm_type == OutstandingPenaltySource.DIRECT_SALE
        else {"opening_outstanding_id": target.id}
    )
    unpaid_penalty_total = sum(
        (
            _money(p.balance_remaining)
            for p in OutstandingPenalty.objects.filter(**penalty_filter).exclude(
                status__in=[OutstandingPenaltyStatus.PAID, OutstandingPenaltyStatus.WAIVED]
            )
        ),
        MONEY_ZERO,
    )
    penalty_title_suffix = f" · +Penalty ₹{unpaid_penalty_total:,.2f}" if unpaid_penalty_total > MONEY_ZERO else ""
    penalty_desc_suffix = f" | Unpaid Penalty ₹{unpaid_penalty_total:,.2f}" if unpaid_penalty_total > MONEY_ZERO else ""

    if norm_type == OutstandingPenaltySource.DIRECT_SALE:
        sale = target
        if sale.status in _INACTIVE_DIRECT_SALE_STATUSES:
            for existing in existing_memos:
                if not existing.title.startswith("[Cancelled/Closed] ") and not existing.title.startswith("[Superseded] "):
                    existing.title = f"[Cancelled/Closed] {existing.title}"[:255]
                existing.is_completed = True
                existing.color_code = "slate"
                existing.save(update_fields=["title", "is_completed", "color_code", "updated_at"])
            return

        cust_name = (
            getattr(sale.customer, "name", None) or sale.customer_name_snapshot or "Customer"
        )
        phone = (
            getattr(sale.customer, "phone", None) or sale.customer_phone_snapshot or "No phone"
        )
        ref = sale.sale_no or f"DS-{sale.id}"
        active_insts = list(
            DirectSaleCollectionInstallment.objects.filter(
                direct_sale_id=sale.id,
                is_active=True,
            ).order_by("installment_no", "id")
        )
        if active_insts:
            total_parts = len(active_insts)
            for inst in active_insts:
                is_done = inst.status == DirectSaleInstallmentStatus.PAID
                is_overdue = (not is_done) and inst.due_date < today
                amt_val = _money(inst.amount if is_done else inst.balance_remaining)
                part_label = f"Part {inst.installment_no}/{total_parts} · " if total_parts > 1 else ""
                status_label = "Settled" if is_done else f"Due ₹{amt_val:,.2f}"
                pen_t = "" if is_done else penalty_title_suffix
                pen_d = "" if is_done else penalty_desc_suffix
                title = f"Direct Sale Collection · {part_label}{ref} · ₹{amt_val:,.2f}{pen_t}"
                desc = (
                    f"Customer: {cust_name} ({phone}) | {status_label} | "
                    f"Date: {inst.due_date.isoformat()}{pen_d}"
                )
                if sale.collection_schedule_notes:
                    desc += f" | Note: {sale.collection_schedule_notes}"
                color = "emerald" if is_done else ("red" if is_overdue else "orange")
                desired_specs.append((inst.installment_no, inst.due_date, title[:255], desc, color, is_done))
        elif sale.outstanding_due_date:
            bal = _money(sale.balance_total)
            is_done = bal <= MONEY_ZERO
            is_overdue = (not is_done) and sale.outstanding_due_date < today
            amt_val = _money(sale.grand_total if is_done else bal)
            pen_t = "" if is_done else penalty_title_suffix
            pen_d = "" if is_done else penalty_desc_suffix
            title = f"Direct Sale Collection · {ref} · ₹{amt_val:,.2f}{pen_t}"
            desc = (
                f"Customer: {cust_name} ({phone}) | "
                f"{'Settled' if is_done else f'Due ₹{amt_val:,.2f}'} | "
                f"Date: {sale.outstanding_due_date.isoformat()}{pen_d}"
            )
            if sale.collection_schedule_notes:
                desc += f" | Note: {sale.collection_schedule_notes}"
            color = "emerald" if is_done else ("red" if is_overdue else "orange")
            desired_specs.append((1, sale.outstanding_due_date, title[:255], desc, color, is_done))
    elif norm_type == OutstandingPenaltySource.LEGACY_RECEIVABLE:
        out = target
        if out.outstanding_due_date:
            rem = _money(out.balance_remaining)
            is_done = bool(out.is_settled) or rem <= MONEY_ZERO
            is_overdue = (not is_done) and out.outstanding_due_date < today
            amt_val = _money(out.outstanding_amount if is_done else rem)
            cust_name = (getattr(out.customer, "name", None) or out.customer_name or "Customer")
            phone = (out.phone or getattr(out.customer, "phone", None) or "No phone")
            pen_t = "" if is_done else penalty_title_suffix
            pen_d = "" if is_done else penalty_desc_suffix
            title = f"Legacy Collection · #OB-{out.id} · ₹{amt_val:,.2f}{pen_t}"
            desc = (
                f"Customer: {cust_name} ({phone}) | "
                f"{'Settled' if is_done else f'Remaining ₹{amt_val:,.2f}'} | "
                f"Date: {out.outstanding_due_date.isoformat()}{pen_d}"
            )
            note_part = out.collection_schedule_notes or out.notes
            if note_part:
                desc += f" | Note: {note_part}"
            color = "emerald" if is_done else ("red" if is_overdue else "orange")
            desired_specs.append((1, out.outstanding_due_date, title[:255], desc, color, is_done))

    by_inst_no = {m.installment_no: m for m in existing_memos if m.installment_no is not None}
    used_ids: set[int] = set()

    for inst_no, due_dt, title, desc, color, is_done in desired_specs:
        memo = by_inst_no.get(inst_no)
        if memo is None:
            memo = next((m for m in existing_memos if m.id not in used_ids), None)
        if memo is not None:
            used_ids.add(memo.id)
            memo.date = due_dt
            memo.title = title
            memo.description = desc
            memo.color_code = color
            memo.is_completed = is_done
            memo.installment_no = inst_no
            memo.save(
                update_fields=[
                    "date",
                    "title",
                    "description",
                    "color_code",
                    "is_completed",
                    "installment_no",
                    "updated_at",
                ]
            )
        else:
            created = DashboardMemo.objects.create(
                user=owner,
                date=due_dt,
                title=title,
                description=desc,
                color_code=color,
                is_completed=is_done,
                source_type=norm_type,
                source_id=target.id,
                installment_no=inst_no,
            )
            used_ids.add(created.id)

    for leftover in existing_memos:
        if leftover.id in used_ids:
            continue
        if not leftover.title.startswith("[Superseded] ") and not leftover.title.startswith("[Cancelled/Closed] "):
            leftover.title = f"[Superseded] {leftover.title}"[:255]
        leftover.is_completed = True
        leftover.color_code = "slate"
        leftover.save(update_fields=["title", "is_completed", "color_code", "updated_at"])


def cancel_direct_sale_collection_schedule(
    *,
    sale: DirectSale,
    performed_by=None,
    reason: str = "",
) -> None:
    """
    Append-only cleanup when a Direct Sale is cancelled/returned/reversed:
    supersedes active installments, cancels open reminders, and closes calendar memos.
    """
    from reminders.models import PaymentReminder, ReminderStatus

    active_rows = DirectSaleCollectionInstallment.objects.filter(
        direct_sale_id=sale.id,
        is_active=True,
    )
    active_rows.exclude(status=DirectSaleInstallmentStatus.PAID).update(
        status=DirectSaleInstallmentStatus.SUPERSEDED,
        is_active=False,
        updated_at=timezone.now(),
    )
    active_rows.filter(status=DirectSaleInstallmentStatus.PAID).update(
        is_active=False,
        updated_at=timezone.now(),
    )

    PaymentReminder.objects.filter(
        status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING],
        target_direct_sale_id=sale.id,
    ).update(
        status=ReminderStatus.CANCELLED,
        notes=f"Cancelled: direct sale cancelled ({reason})".strip()[:255],
    )

    sync_collection_memos_for_source(
        source_type=OutstandingPenaltySource.DIRECT_SALE,
        source_id=sale.id,
        performed_by=performed_by,
        target=sale,
    )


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

    payload = {
        "source_type": source_type,
        "source_id": target.id,
        "outstanding_due_date": target.outstanding_due_date.isoformat() if target.outstanding_due_date else None,
        "effective_due_date": due_date.isoformat() if due_date else None,
        "collection_schedule_notes": target.collection_schedule_notes or "",
        "principal_balance": f"{principal_balance:.2f}",
        "collection_plan": (
            _serialize_installments_for_sale(target)
            if source_type == OutstandingPenaltySource.DIRECT_SALE
            else None
        ),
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
    return payload


@transaction.atomic
def update_outstanding_schedule_and_penalty_config(
    *,
    source_type: str,
    source_id: int,
    performed_by=None,
    outstanding_due_date=_UNSET,
    collection_schedule_notes=_UNSET,
    collection_installments_count=_UNSET,
    collection_interval_value=_UNSET,
    collection_interval_unit=_UNSET,
    custom_installments=_UNSET,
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

    has_installment_plan_update = normalized_type == OutstandingPenaltySource.DIRECT_SALE and (
        collection_installments_count is not _UNSET
        or collection_interval_value is not _UNSET
        or collection_interval_unit is not _UNSET
        or custom_installments is not _UNSET
        or (
            outstanding_due_date is not _UNSET
            and outstanding_due_date is not None
            and (
                DirectSaleCollectionInstallment.objects.filter(
                    direct_sale_id=target.id,
                    is_active=True,
                ).exists()
                or (target.collection_installments_count or 1) >= 1
            )
        )
    )
    if has_installment_plan_update and _principal_balance_for_target(source_type=normalized_type, target=target) > MONEY_ZERO:
        configure_direct_sale_collection_schedule(
            direct_sale_id=target.id,
            performed_by=performed_by,
            installments_count=(
                collection_installments_count
                if collection_installments_count is not _UNSET
                else None
            ),
            interval_value=(
                collection_interval_value if collection_interval_value is not _UNSET else None
            ),
            interval_unit=(
                collection_interval_unit if collection_interval_unit is not _UNSET else None
            ),
            first_due_date=(
                outstanding_due_date if outstanding_due_date is not _UNSET else target.outstanding_due_date
            ),
            custom_installments=(
                custom_installments if custom_installments is not _UNSET else None
            ),
            sale=target,
        )
    elif update_fields and outstanding_due_date is not _UNSET:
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

    if update_fields:
        sync_collection_memos_for_source(
            source_type=normalized_type,
            source_id=target.id,
            performed_by=performed_by,
            target=target,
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

    sync_collection_memos_for_source(
        source_type=normalized_type,
        source_id=target.id,
        performed_by=performed_by,
        target=target,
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

    sync_collection_memos_for_source(
        source_type=penalty.source_type,
        source_id=penalty.direct_sale_id or penalty.opening_outstanding_id,
        performed_by=performed_by,
        target=penalty.direct_sale or penalty.opening_outstanding,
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

    sync_collection_memos_for_source(
        source_type=penalty.source_type,
        source_id=penalty.direct_sale_id or penalty.opening_outstanding_id,
        performed_by=performed_by,
        target=penalty.direct_sale or penalty.opening_outstanding,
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
