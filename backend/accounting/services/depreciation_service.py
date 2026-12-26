from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP

from django.db import transaction
from django.utils import timezone

from accounting.models import (
    MONEY_ZERO,
    Asset,
    AssetDepreciationMethod,
    AssetStatus,
    DepreciationLine,
    DepreciationRun,
    DepreciationRunStatus,
)
from accounting.services.bridge_posting_service import post_bridge_entry
from accounting.services.journal_posting_service import _log_accounting_event
from accounting.services.operational_accounts_service import ensure_phase3_system_accounts


def _money(value) -> Decimal:
    return Decimal(str(value or MONEY_ZERO)).quantize(Decimal("0.01"))


def _annual_rate_for(asset: Asset) -> Decimal:
    category = asset.category
    if category.rate_annual not in {None, ""}:
        return _money(category.rate_annual)
    useful_life_months = max(category.useful_life_months or 1, 1)
    useful_life_years = Decimal(useful_life_months) / Decimal("12")
    if useful_life_years <= 0:
        return Decimal("0.00")
    return (Decimal("100.00") / useful_life_years).quantize(Decimal("0.01"))


def _carrying_value(asset: Asset) -> Decimal:
    return _money(asset.cost_amount) - _money(asset.accumulated_depreciation)


def calculate_asset_depreciation(asset: Asset) -> Decimal:
    depreciable_base = _money(asset.cost_amount) - _money(asset.salvage_value)
    if depreciable_base <= MONEY_ZERO:
        return MONEY_ZERO

    carrying_value = _carrying_value(asset)
    remaining_value = carrying_value - _money(asset.salvage_value)
    if remaining_value <= MONEY_ZERO:
        return MONEY_ZERO

    if asset.category.method == AssetDepreciationMethod.WDM:
        annual_rate = _annual_rate_for(asset)
        depreciation_amount = (
            carrying_value * annual_rate / Decimal("100.00") / Decimal("12.00")
        )
    else:
        useful_life_months = max(asset.category.useful_life_months or 1, 1)
        depreciation_amount = depreciable_base / Decimal(useful_life_months)

    depreciation_amount = depreciation_amount.quantize(
        Decimal("0.01"),
        rounding=ROUND_HALF_UP,
    )
    return min(max(depreciation_amount, MONEY_ZERO), remaining_value)


@transaction.atomic
def run_depreciation(*, run_id: int, performed_by):
    # created_by is nullable, so select_related() on it produces a LEFT OUTER
    # JOIN; Postgres rejects SELECT ... FOR UPDATE on the nullable side of an
    # outer join. select_for_update(of=("self",)) limits the row lock to the
    # DepreciationRun table itself, which is all that's needed here.
    depreciation_run = (
        DepreciationRun.objects.select_for_update(of=("self",))
        .select_related("created_by")
        .prefetch_related("lines")
        .get(pk=run_id)
    )
    if depreciation_run.status == DepreciationRunStatus.POSTED:
        raise ValueError("Posted depreciation runs cannot be recalculated.")
    if depreciation_run.status == DepreciationRunStatus.CANCELLED:
        raise ValueError("Cancelled depreciation runs cannot be recalculated.")

    assets = list(
        Asset.objects.select_related("category")
        .filter(
            status=AssetStatus.ACTIVE,
            in_service_date__lte=depreciation_run.period_end,
        )
        .order_by("asset_code", "id")
    )
    created_count = 0
    existing_count = 0
    for asset in assets:
        amount = calculate_asset_depreciation(asset)
        if amount <= MONEY_ZERO:
            continue
        _, created = DepreciationLine.objects.update_or_create(
            run=depreciation_run,
            asset=asset,
            defaults={"depreciation_amount": amount},
        )
        created_count += 1 if created else 0
        existing_count += 0 if created else 1

    depreciation_run.status = DepreciationRunStatus.RUNNING
    depreciation_run.executed_at = timezone.now()
    depreciation_run.save(update_fields=["status", "executed_at", "updated_at"])
    _log_accounting_event(
        event="ACCOUNTING_DEPRECIATION_RUN_EXECUTED",
        instance=depreciation_run,
        performed_by=performed_by,
        metadata={
            "run_id": depreciation_run.id,
            "run_code": depreciation_run.run_code,
            "created_count": created_count,
            "existing_count": existing_count,
        },
    )
    return depreciation_run, True


@transaction.atomic
def post_depreciation_run(*, run_id: int, posted_by):
    depreciation_run = (
        DepreciationRun.objects.select_for_update()
        .prefetch_related("lines", "lines__asset", "lines__asset__category")
        .get(pk=run_id)
    )
    if depreciation_run.status == DepreciationRunStatus.POSTED:
        return depreciation_run, False
    if depreciation_run.status not in {DepreciationRunStatus.RUNNING, DepreciationRunStatus.DRAFT}:
        raise ValueError("Only draft or running depreciation runs can be posted.")

    accounts = ensure_phase3_system_accounts()
    posted_count = 0
    for line in depreciation_run.lines.select_related("asset").all():
        if line.journal_entry_id:
            continue
        posted_journal, _ = post_bridge_entry(
            source_instance=line,
            purpose="ASSET_DEPRECIATION",
            entry_date=depreciation_run.period_end,
            memo=f"Depreciation {depreciation_run.run_code} {line.asset.asset_code}",
            lines=[
                {
                    "chart_account": accounts["DEPRECIATION_EXPENSE"],
                    "description": line.asset.asset_code,
                    "debit_amount": line.depreciation_amount,
                    "credit_amount": Decimal("0.00"),
                },
                {
                    "chart_account": accounts["ACCUMULATED_DEPRECIATION"],
                    "description": line.asset.asset_code,
                    "debit_amount": Decimal("0.00"),
                    "credit_amount": line.depreciation_amount,
                },
            ],
            posted_by=posted_by,
        )
        line.journal_entry = posted_journal
        line.save(update_fields=["journal_entry", "updated_at"])
        asset = line.asset
        asset.accumulated_depreciation = _money(asset.accumulated_depreciation) + _money(
            line.depreciation_amount
        )
        asset.save(update_fields=["accumulated_depreciation", "updated_at"])
        posted_count += 1

    depreciation_run.status = DepreciationRunStatus.POSTED
    depreciation_run.posted_at = timezone.now()
    depreciation_run.save(update_fields=["status", "posted_at", "updated_at"])
    _log_accounting_event(
        event="ACCOUNTING_DEPRECIATION_RUN_POSTED",
        instance=depreciation_run,
        performed_by=posted_by,
        metadata={
            "run_id": depreciation_run.id,
            "run_code": depreciation_run.run_code,
            "posted_count": posted_count,
        },
    )
    return depreciation_run, True


@transaction.atomic
def cancel_depreciation_run(*, run_id: int, performed_by, reason: str = ""):
    depreciation_run = DepreciationRun.objects.select_for_update().get(pk=run_id)
    if depreciation_run.status == DepreciationRunStatus.CANCELLED:
        return depreciation_run, False
    if depreciation_run.status == DepreciationRunStatus.POSTED:
        raise ValueError("Posted depreciation runs cannot be cancelled.")

    depreciation_run.status = DepreciationRunStatus.CANCELLED
    depreciation_run.save(update_fields=["status", "updated_at"])
    _log_accounting_event(
        event="ACCOUNTING_DEPRECIATION_RUN_CANCELLED",
        instance=depreciation_run,
        performed_by=performed_by,
        metadata={
            "run_id": depreciation_run.id,
            "run_code": depreciation_run.run_code,
            "reason": (reason or "").strip(),
        },
    )
    return depreciation_run, True


# ---------------------------------------------------------------------------
# Phase 3.1: Lease, Fixed Asset Depreciation & Deferred Tax Service Layer
# (Extracted verbatim from api/v1/views/admin_finance_complete.py — no math changed)
# ---------------------------------------------------------------------------

def _round_money(value) -> Decimal:
    return Decimal(str(value or "0")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


@transaction.atomic
def create_lease_contract(*, data: dict):
    """Create an IFRS-16 LeaseContract with present-value ROU & liability calculation."""
    from datetime import date
    from accounting.models import LeaseContract

    monthly_payment = Decimal(str(data["monthly_lease_payment"]))
    discount_rate = Decimal(str(data["discount_rate"]))
    start_date = date.fromisoformat(data["lease_start_date"])
    end_date = date.fromisoformat(data["lease_end_date"])
    lease_term_months = (end_date.year - start_date.year) * 12 + (end_date.month - start_date.month)

    r = discount_rate / Decimal("12") / Decimal("100")
    if r == 0:
        pv = monthly_payment * Decimal(lease_term_months)
    else:
        pv_factor = (Decimal("1") - (Decimal("1") + r) ** (-lease_term_months)) / r
        pv = monthly_payment * pv_factor
    pv = _round_money(pv)

    lease = LeaseContract.objects.create(
        subscription_id=data["subscription_id"],
        asset_description=data["asset_description"],
        lease_type=data["lease_type"],
        lease_start_date=start_date,
        lease_end_date=end_date,
        lease_term_months=lease_term_months,
        monthly_lease_payment=monthly_payment,
        discount_rate=discount_rate,
        rou_asset_amount=pv,
        initial_lease_liability=pv,
        rou_asset_account_id=data.get("rou_asset_account_id") or None,
        lease_liability_account_id=data.get("lease_liability_account_id") or None,
        lease_expense_account_id=data.get("lease_expense_account_id") or None,
        lease_payment_account_id=data.get("lease_payment_account_id") or None,
    )
    return lease


@transaction.atomic
def generate_lease_schedule(*, lease):
    """Generate monthly IFRS-16 LeaseSchedule rows for a LeaseContract."""
    from dateutil.relativedelta import relativedelta
    from accounting.models import LeaseSchedule

    monthly_payment = lease.monthly_lease_payment
    discount_rate_monthly = Decimal(lease.discount_rate) / Decimal("12") / Decimal("100")
    initial_liability = lease.initial_lease_liability
    rou_depreciation_monthly = _round_money(lease.rou_asset_amount / Decimal(lease.lease_term_months))

    opening_liability = initial_liability
    for month in range(1, lease.lease_term_months + 1):
        interest_expense = _round_money(opening_liability * discount_rate_monthly)
        principal_payment = _round_money(monthly_payment - interest_expense)
        closing_liability = _round_money(opening_liability - principal_payment)
        if month == lease.lease_term_months:
            principal_payment = opening_liability
            closing_liability = Decimal("0.00")

        payment_date = lease.lease_start_date + relativedelta(months=month)

        LeaseSchedule.objects.update_or_create(
            lease=lease,
            month_number=month,
            defaults={
                "payment_date": payment_date,
                "opening_liability": opening_liability,
                "interest_expense": interest_expense,
                "payment_amount": monthly_payment,
                "closing_liability": max(Decimal("0"), closing_liability),
                "rou_depreciation": rou_depreciation_monthly,
            },
        )
        opening_liability = closing_liability

    return lease.lease_term_months


@transaction.atomic
def post_lease_schedules_to_gl(*, lease, performed_by) -> int:
    """Post all unposted LeaseSchedule rows for a LeaseContract to the GL."""
    from accounting.models import JournalEntry, JournalEntryLine, JournalEntryType, LeaseSchedule
    from accounting.services.period_service import assert_accounting_period_open

    unposted_schedules = LeaseSchedule.objects.filter(lease=lease, gl_posted=False).order_by("month_number")
    if not unposted_schedules.exists():
        return 0

    posted_count = 0
    now = timezone.now()
    for schedule in unposted_schedules:
        principal = _round_money(schedule.opening_liability - schedule.closing_liability)
        if principal <= Decimal("0") and schedule.interest_expense <= Decimal("0"):
            continue

        assert_accounting_period_open(
            reference_date=schedule.payment_date,
            performed_by=performed_by,
            instance=lease,
            event="ACCOUNTING_LEASE_POST_BLOCKED",
        )

        je = JournalEntry.objects.create(
            entry_date=schedule.payment_date,
            entry_type=JournalEntryType.MANUAL,
            memo=f"IFRS-16 Lease — Month {schedule.month_number}",
            status="POSTED",
            posted_by=performed_by,
            posted_at=now,
        )

        expense_amount = _round_money(schedule.interest_expense + schedule.rou_depreciation)
        if expense_amount > Decimal("0.00"):
            JournalEntryLine.objects.create(
                journal_entry=je,
                chart_account=lease.lease_expense_account,
                debit_amount=expense_amount,
                credit_amount=Decimal("0"),
                description="Lease interest and ROU depreciation expense",
            )

        if principal > Decimal("0.00"):
            JournalEntryLine.objects.create(
                journal_entry=je,
                chart_account=lease.lease_liability_account,
                debit_amount=principal,
                credit_amount=Decimal("0"),
                description="Lease liability principal reduction",
            )

        if schedule.payment_amount > Decimal("0.00"):
            JournalEntryLine.objects.create(
                journal_entry=je,
                chart_account=lease.lease_payment_account,
                debit_amount=Decimal("0"),
                credit_amount=schedule.payment_amount,
                description="Lease payment cash/bank clearing",
            )

        if schedule.rou_depreciation > Decimal("0.00"):
            JournalEntryLine.objects.create(
                journal_entry=je,
                chart_account=lease.rou_asset_account,
                debit_amount=Decimal("0"),
                credit_amount=schedule.rou_depreciation,
                description="ROU asset depreciation",
            )

        schedule.gl_posted = True
        schedule.gl_entry = je
        schedule.save()
        posted_count += 1

    return posted_count


@transaction.atomic
def register_fixed_asset(*, data: dict):
    """Register a new FixedAssetDepreciation record."""
    from datetime import date
    from accounting.models import FixedAssetDepreciation

    cost = Decimal(str(data["acquisition_cost"]))
    salvage = Decimal(str(data.get("salvage_value", "0")))
    return FixedAssetDepreciation.objects.create(
        asset_code=data["asset_code"],
        asset_name=data["asset_name"],
        asset_type=data["asset_type"],
        acquisition_date=date.fromisoformat(data["acquisition_date"]),
        acquisition_cost=cost,
        useful_life_years=int(data["useful_life_years"]),
        depreciation_rate=Decimal(str(data.get("depreciation_rate", "0"))),
        depreciation_method=data.get("depreciation_method", "STRAIGHT_LINE"),
        salvage_value=salvage,
        net_book_value=cost - salvage,
        asset_account_id=data["asset_account_id"],
        accumulated_depreciation_account_id=data["accumulated_depreciation_account_id"],
        depreciation_expense_account_id=data["depreciation_expense_account_id"],
    )


@transaction.atomic
def generate_fixed_asset_depreciation_schedule(*, asset, start_date, end_date):
    """Generate monthly DepreciationSchedule rows for a FixedAssetDepreciation."""
    from datetime import timedelta
    from dateutil.relativedelta import relativedelta
    from accounting.models import DepreciationSchedule

    depreciation_annual = (asset.acquisition_cost - asset.salvage_value) / Decimal(asset.useful_life_years)
    depreciation_monthly = depreciation_annual / Decimal("12")

    current_date = start_date
    opening_nbv = asset.net_book_value or asset.acquisition_cost

    while current_date <= end_date:
        period_end = min(current_date + relativedelta(months=1) - timedelta(days=1), end_date)
        closing_nbv = max(Decimal("0"), opening_nbv - depreciation_monthly)

        DepreciationSchedule.objects.update_or_create(
            asset=asset,
            period_start=current_date,
            period_end=period_end,
            defaults={
                "opening_net_book_value": opening_nbv,
                "depreciation_expense": depreciation_monthly,
                "closing_net_book_value": closing_nbv,
            },
        )
        opening_nbv = closing_nbv
        current_date = period_end + timedelta(days=1)


@transaction.atomic
def create_deferred_tax_record(*, data: dict):
    """Create a DeferredTax record with temporary difference and DTA/DTL amounts."""
    from datetime import date
    from accounting.models import DeferredTax

    dt = DeferredTax.objects.create(
        code=data["code"],
        description=data.get("description", ""),
        tax_type=data.get("tax_type", "ASSET"),
        originating_date=date.fromisoformat(data["originating_date"]),
        book_amount=Decimal(data.get("book_amount", "0")),
        tax_amount=Decimal(data.get("tax_amount", "0")),
        tax_rate=Decimal(data.get("tax_rate", "30")),
    )
    dt.temporary_difference = dt.book_amount - dt.tax_amount
    dt.dta_dtl_amount = dt.temporary_difference * (dt.tax_rate / Decimal("100"))
    dt.save()
    return dt
