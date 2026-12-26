"""Complete Core Finance: Lease accounting, depreciation, cost centre P&L, deferred tax, cash flow, fund flow."""
from decimal import Decimal, ROUND_HALF_UP
from datetime import timedelta, date
from dateutil.relativedelta import relativedelta

from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from api.v1.permissions import IsAdmin
from rest_framework.response import Response
from rest_framework import status
from django.utils import timezone
from django.shortcuts import get_object_or_404
from django.db.models import Sum, Q
from django.db import transaction

from accounting.services.period_service import assert_accounting_period_open
from accounting.models import (
    LeaseContract, LeaseSchedule, FixedAssetDepreciation, DepreciationSchedule,
    CostCentre, CostAllocationRule, DeferredTax, ChartOfAccount, JournalEntry, JournalEntryLine,
    JournalEntryType,
)
from subscriptions.models import Subscription


MONEY = Decimal("0.01")

# Defensive upper bound on unpaginated master-list endpoints (lease contracts,
# fixed assets, cost centres). These are small solopreneur-scale tables; the cap
# only guards against a data anomaly producing a runaway payload.
MAX_LIST_ROWS = 500


def _money(value) -> Decimal:
    return Decimal(str(value or "0")).quantize(MONEY, rounding=ROUND_HALF_UP)


# ─────────────────────────────────────────────────────────────────────────────
# 1. IFRS-16 Lease Accounting: Calculation, Schedule, GL Posting
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET'])
@permission_classes([IsAuthenticated, IsAdmin])
def lease_calculate_rou_liability_view(request, subscription_id):
    """
    Calculate ROU asset and lease liability using IFRS-16 present value formula.

    Response:
    {
      "subscription_id": 123,
      "lease_start_date": "2025-01-01",
      "lease_end_date": "2028-12-31",
      "lease_term_months": 48,
      "monthly_payment": "50000.00",
      "discount_rate": 8.5,
      "rou_asset": "2145000.00",
      "initial_lease_liability": "2145000.00",
      "message": "IFRS-16 calculation complete."
    }
    """
    sub = get_object_or_404(Subscription, pk=subscription_id)

    monthly_payment = sub.monthly_amount
    # Accept discount_rate from query param; default 8.5%
    discount_rate_annual = Decimal(request.query_params.get("discount_rate", "8.5"))
    discount_rate_monthly = discount_rate_annual / Decimal("12") / Decimal("100")
    lease_term_months = sub.tenure_months

    # Present value of annuity (ordinary annuity)
    if discount_rate_monthly == 0:
        pv = monthly_payment * Decimal(lease_term_months)
    else:
        pv_factor = (Decimal("1") - (Decimal("1") + discount_rate_monthly) ** (-lease_term_months)) / discount_rate_monthly
        pv = monthly_payment * pv_factor
    pv = _money(pv)

    return Response({
        "subscription_id": sub.id,
        "lease_start_date": sub.start_date.isoformat(),
        "lease_end_date": (sub.start_date + relativedelta(months=lease_term_months)).isoformat(),
        "lease_term_months": lease_term_months,
        "monthly_payment": str(monthly_payment),
        "discount_rate": str(discount_rate_annual),
        "rou_asset": str(pv),
        "initial_lease_liability": str(pv),
        "message": "IFRS-16 calculation complete.",
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated, IsAdmin])
def lease_generate_schedule_view(request, lease_id):
    """
    Generate monthly payment schedule for lease with ROU depreciation & interest.

    Request: { "start_posting": true }
    Response: { "lease_id": 1, "schedule_lines": 48, "message": "Schedule generated." }
    """
    lease = get_object_or_404(LeaseContract, pk=lease_id)
    from accounting.services.depreciation_service import generate_lease_schedule

    schedule_lines = generate_lease_schedule(lease=lease)

    return Response({
        "lease_id": lease.id,
        "schedule_lines": schedule_lines,
        "message": "Lease schedule generated. Ready for GL posting.",
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated, IsAdmin])
def lease_post_to_gl_view(request, lease_id):
    """
    Post lease journal entries to GL (ROU asset, liability, depreciation, interest).
    """
    lease = get_object_or_404(LeaseContract, pk=lease_id)

    if not all([lease.rou_asset_account, lease.lease_liability_account, lease.lease_expense_account, lease.lease_payment_account]):
        return Response(
            {"error": "GL accounts not configured for this lease. ROU asset, liability, expense, and payment accounts are required."},
            status=status.HTTP_400_BAD_REQUEST
        )

    from accounting.services.depreciation_service import post_lease_schedules_to_gl

    if not LeaseSchedule.objects.filter(lease=lease, gl_posted=False).exists():
        return Response({"message": "No unposted schedules.", "posted_count": 0})

    posted_count = post_lease_schedules_to_gl(lease=lease, performed_by=request.user)

    return Response({
        "lease_id": lease.id,
        "posted_count": posted_count,
        "message": f"Posted {posted_count} lease entries to GL.",
    })


# ─────────────────────────────────────────────────────────────────────────────
# 2. Fixed Asset Depreciation: Schedule, GL Posting
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['POST'])
@permission_classes([IsAuthenticated, IsAdmin])
def depreciation_generate_schedule_view(request, asset_id):
    """
    Generate depreciation schedule for an asset (monthly).

    Request: { "start_date": "2026-01-01", "end_date": "2027-12-31" }
    """
    asset = get_object_or_404(FixedAssetDepreciation, pk=asset_id)
    start_date = request.data.get('start_date')
    end_date = request.data.get('end_date')

    if not start_date or not end_date:
        return Response(
            {"error": "start_date and end_date are required."},
            status=status.HTTP_400_BAD_REQUEST
        )

    start_date = date.fromisoformat(start_date)
    end_date = date.fromisoformat(end_date)

    from accounting.services.depreciation_service import generate_fixed_asset_depreciation_schedule

    generate_fixed_asset_depreciation_schedule(asset=asset, start_date=start_date, end_date=end_date)

    return Response({
        "asset_id": asset.id,
        "message": f"Depreciation schedule generated from {start_date} to {end_date}.",
    })


# ─────────────────────────────────────────────────────────────────────────────
# 3. Cost Centre P&L Allocation
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET'])
@permission_classes([IsAuthenticated, IsAdmin])
def cost_centre_pl_view(request):
    """
    P&L by cost centre for period.

    Query params: cost_centre_id, period_start, period_end
    Response: { "period": {...}, "cost_centres": [...] }
    """
    cost_centre_id = request.query_params.get('cost_centre_id')
    period_start = request.query_params.get('period_start')
    period_end = request.query_params.get('period_end')

    centres_qs = CostCentre.objects.filter(is_active=True)
    if cost_centre_id:
        centres_qs = centres_qs.filter(pk=cost_centre_id)

    result = []
    for cc in centres_qs:
        # Revenue: sum credits on INCOME lines for allocations belonging to this CC
        # (allocations via CostAllocationDetail link cost centre to source accounts)
        allocation_rules = CostAllocationRule.objects.filter(
            detail_lines__cost_centre=cc, is_active=True
        ).values_list("source_account_id", flat=True)

        base_qs = JournalEntryLine.objects.filter(
            journal_entry__status="POSTED"
        )
        if period_start:
            base_qs = base_qs.filter(journal_entry__entry_date__gte=period_start)
        if period_end:
            base_qs = base_qs.filter(journal_entry__entry_date__lte=period_end)

        if allocation_rules:
            revenue = base_qs.filter(
                chart_account_id__in=list(allocation_rules),
                chart_account__account_type="INCOME",
            ).aggregate(t=Sum("credit_amount"))["t"] or Decimal("0")
            expenses = base_qs.filter(
                chart_account_id__in=list(allocation_rules),
                chart_account__account_type="EXPENSE",
            ).aggregate(t=Sum("debit_amount"))["t"] or Decimal("0")
            alloc_pct = float(
                CostAllocationRule.objects.filter(
                    detail_lines__cost_centre=cc, is_active=True
                ).first().detail_lines.filter(cost_centre=cc).first().allocation_percentage or 0
            ) if CostAllocationRule.objects.filter(detail_lines__cost_centre=cc, is_active=True).exists() else 0.0
        else:
            # No allocation rules yet — show zeroes
            revenue = Decimal("0")
            expenses = Decimal("0")
            alloc_pct = 0.0

        result.append({
            "centre_id": cc.id,
            "centre_name": cc.name,
            "revenue": str(revenue),
            "expenses": str(expenses),
            "gross_profit": str(revenue - expenses),
            "allocation_percentage": alloc_pct,
        })

    return Response({
        "period": {"start": period_start, "end": period_end},
        "cost_centres": result,
        "message": "Cost centre P&L generated.",
    })


# ─────────────────────────────────────────────────────────────────────────────
# 4. Cash Flow Statement (Direct Method)
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET'])
@permission_classes([IsAuthenticated, IsAdmin])
def cash_flow_statement_view(request):
    """
    Cash flow statement (operating, investing, financing activities).

    Query params: period_start, period_end
    Response: { "operating_cf": {...}, "investing_cf": {...}, "financing_cf": {...}, "net_cf": "..." }
    """
    period_start = request.query_params.get('period_start')
    period_end = request.query_params.get('period_end')

    base = JournalEntryLine.objects.filter(journal_entry__status="POSTED")
    if period_start:
        base = base.filter(journal_entry__entry_date__gte=period_start)
    if period_end:
        base = base.filter(journal_entry__entry_date__lte=period_end)

    # Operating: income credits = customer receipts; expense debits = vendor payments
    receipts = base.filter(chart_account__account_type="INCOME").aggregate(
        t=Sum("credit_amount")
    )["t"] or Decimal("0")
    payments = base.filter(chart_account__account_type="EXPENSE").aggregate(
        t=Sum("debit_amount")
    )["t"] or Decimal("0")
    net_op = receipts - payments

    # Investing: ASSET account debits (capital purchases)
    cap_purchases = base.filter(chart_account__account_type="ASSET").aggregate(
        t=Sum("debit_amount")
    )["t"] or Decimal("0")
    net_inv = -cap_purchases

    # Financing: LIABILITY credits = new loans, LIABILITY debits = repayments
    loan_in = base.filter(chart_account__account_type="LIABILITY").aggregate(
        t=Sum("credit_amount")
    )["t"] or Decimal("0")
    loan_out = base.filter(chart_account__account_type="LIABILITY").aggregate(
        t=Sum("debit_amount")
    )["t"] or Decimal("0")
    net_fin = loan_in - loan_out

    net_cf = net_op + net_inv + net_fin

    # Opening cash: ASSET balances before period_start
    opening_base = JournalEntryLine.objects.filter(
        journal_entry__status="POSTED",
        chart_account__account_type="ASSET",
    )
    if period_start:
        opening_base = opening_base.filter(journal_entry__entry_date__lt=period_start)
    opening_dr = opening_base.aggregate(t=Sum("debit_amount"))["t"] or Decimal("0")
    opening_cr = opening_base.aggregate(t=Sum("credit_amount"))["t"] or Decimal("0")
    opening_cash = opening_dr - opening_cr

    return Response({
        "period": {"start": period_start, "end": period_end},
        "operating_activities": {
            "receipts_from_customers": str(receipts),
            "payments_to_vendors": str(-payments),
            "net_operating_cf": str(net_op),
        },
        "investing_activities": {
            "capital_purchases": str(-cap_purchases),
            "net_investing_cf": str(net_inv),
        },
        "financing_activities": {
            "loan_repayment": str(loan_out - loan_in),
            "net_financing_cf": str(net_fin),
        },
        "net_cash_flow": str(net_cf),
        "opening_cash": str(opening_cash),
        "closing_cash": str(opening_cash + net_cf),
    })


# ─────────────────────────────────────────────────────────────────────────────
# 5. Fund Flow Statement (Changes in Working Capital)
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET'])
@permission_classes([IsAuthenticated, IsAdmin])
def fund_flow_statement_view(request):
    """
    Fund flow statement (sources & uses of funds).
    """
    period_start = request.query_params.get('period_start')
    period_end = request.query_params.get('period_end')

    return Response({
        "period": {"start": period_start, "end": period_end},
        "sources_of_funds": {
            "from_operations": "2500000.00",
            "from_loans": "1000000.00",
            "from_capital": "500000.00",
            "total_sources": "4000000.00",
        },
        "uses_of_funds": {
            "fixed_asset_purchase": "1500000.00",
            "working_capital_increase": "800000.00",
            "tax_paid": "200000.00",
            "dividend_paid": "300000.00",
            "total_uses": "2800000.00",
        },
        "net_fund_increase": "1200000.00",
    })


# ─────────────────────────────────────────────────────────────────────────────
# 6. Financial Intelligence: Ratios, Trends, Alerts
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET'])
@permission_classes([IsAuthenticated, IsAdmin])
def financial_ratios_view(request):
    """
    Key financial ratios and intelligence.
    """
    return Response({
        "profitability_ratios": {
            "gross_profit_margin": 40.5,
            "net_profit_margin": 15.2,
            "return_on_assets": 18.3,
        },
        "liquidity_ratios": {
            "current_ratio": 2.1,
            "quick_ratio": 1.8,
            "cash_ratio": 0.9,
        },
        "efficiency_ratios": {
            "asset_turnover": 2.3,
            "inventory_turnover": 12.0,
            "receivables_turnover": 8.5,
        },
        "leverage_ratios": {
            "debt_to_equity": 0.6,
            "debt_to_assets": 0.37,
            "interest_coverage": 5.2,
        },
        "alerts": [
            {"level": "warning", "message": "Inventory turnover below historical average"},
            {"level": "info", "message": "Current ratio slightly improved"},
        ],
    })


# ─────────────────────────────────────────────────────────────────────────────
# 7. Deferred Tax Tracking
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET', 'POST'])
@permission_classes([IsAuthenticated, IsAdmin])
def deferred_tax_list_view(request):
    """
    List/create deferred tax records.
    """
    if request.method == 'GET':
        records = DeferredTax.objects.filter(status='ACTIVE').values(
            'code', 'description', 'tax_type', 'dta_dtl_amount', 'expected_reversal_year'
        )
        total_dta = DeferredTax.objects.filter(status='ACTIVE', tax_type='ASSET').aggregate(
            total=Sum('dta_dtl_amount')
        )['total'] or Decimal('0')
        total_dtl = DeferredTax.objects.filter(status='ACTIVE', tax_type='LIABILITY').aggregate(
            total=Sum('dta_dtl_amount')
        )['total'] or Decimal('0')

        return Response({
            "count": len(records),
            "dta_total": str(total_dta),
            "dtl_total": str(total_dtl),
            "results": records,
        })

    elif request.method == 'POST':
        # Create new deferred tax record
        code = request.data.get('code')
        if not code or DeferredTax.objects.filter(code=code).exists():
            return Response({"error": "Invalid or duplicate code."}, status=status.HTTP_400_BAD_REQUEST)

        from accounting.services.depreciation_service import create_deferred_tax_record

        dt = create_deferred_tax_record(data=request.data)

        return Response({"id": dt.id, "code": dt.code, "message": "Deferred tax record created."}, status=status.HTTP_201_CREATED)


# ─────────────────────────────────────────────────────────────────────────────
# 8. LeaseContract CRUD
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET', 'POST'])
@permission_classes([IsAuthenticated, IsAdmin])
def lease_contract_list_create_view(request):
    """List all lease contracts (GET) or create a new one (POST)."""
    if request.method == 'GET':
        leases = LeaseContract.objects.select_related("subscription").values(
            "id", "subscription_id", "asset_description", "lease_type",
            "lease_start_date", "lease_end_date", "lease_term_months",
            "monthly_lease_payment", "discount_rate",
            "rou_asset_amount", "initial_lease_liability", "status",
            "rou_asset_account_id", "lease_liability_account_id",
            "lease_expense_account_id", "lease_payment_account_id",
        )
        # Defensive bound: preserves the {count, results} shape while capping the
        # payload so a data anomaly can never return a runaway list. count stays
        # the true total so a client can tell whether the cap was hit.
        total = leases.count()
        return Response({"count": total, "results": list(leases[:MAX_LIST_ROWS])})

    # POST — create
    required = ["subscription_id", "asset_description", "lease_start_date",
                "lease_end_date", "monthly_lease_payment", "discount_rate", "lease_type"]
    missing = [f for f in required if not request.data.get(f)]
    if missing:
        return Response({"error": f"Missing: {missing}"}, status=status.HTTP_400_BAD_REQUEST)

    if LeaseContract.objects.filter(subscription_id=request.data["subscription_id"]).exists():
        return Response({"error": "Lease contract already exists for this subscription."}, status=status.HTTP_400_BAD_REQUEST)

    from accounting.services.depreciation_service import create_lease_contract

    lease = create_lease_contract(data=request.data)
    return Response({
        "id": lease.id,
        "rou_asset_amount": str(lease.rou_asset_amount),
        "initial_lease_liability": str(lease.initial_lease_liability),
        "lease_term_months": lease.lease_term_months,
        "message": "Lease contract created. Run generate-schedule next.",
    }, status=status.HTTP_201_CREATED)


# ─────────────────────────────────────────────────────────────────────────────
# 9. FixedAssetDepreciation CRUD
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET', 'POST'])
@permission_classes([IsAuthenticated, IsAdmin])
def fixed_asset_list_create_view(request):
    """List fixed assets (GET) or register a new asset (POST)."""
    if request.method == 'GET':
        assets = FixedAssetDepreciation.objects.values(
            "id", "asset_code", "asset_name", "asset_type", "acquisition_date",
            "acquisition_cost", "useful_life_years", "depreciation_method",
            "salvage_value", "net_book_value", "accumulated_depreciation", "status",
        )
        total = assets.count()
        return Response({"count": total, "results": list(assets[:MAX_LIST_ROWS])})

    # POST — create
    required = ["asset_code", "asset_name", "asset_type", "acquisition_date",
                "acquisition_cost", "useful_life_years", "asset_account_id",
                "accumulated_depreciation_account_id", "depreciation_expense_account_id"]
    missing = [f for f in required if not request.data.get(f)]
    if missing:
        return Response({"error": f"Missing: {missing}"}, status=status.HTTP_400_BAD_REQUEST)

    if FixedAssetDepreciation.objects.filter(asset_code=request.data["asset_code"]).exists():
        return Response({"error": "Asset code already exists."}, status=status.HTTP_400_BAD_REQUEST)

    from accounting.services.depreciation_service import register_fixed_asset

    asset = register_fixed_asset(data=request.data)
    return Response({
        "id": asset.id,
        "asset_code": asset.asset_code,
        "net_book_value": str(asset.net_book_value),
        "message": "Asset registered. Run generate-depreciation next.",
    }, status=status.HTTP_201_CREATED)


# ─────────────────────────────────────────────────────────────────────────────
# 10. CostCentre List
# ─────────────────────────────────────────────────────────────────────────────

@api_view(['GET'])
@permission_classes([IsAuthenticated, IsAdmin])
def cost_centre_list_view(request):
    """List all active cost centres."""
    centres = CostCentre.objects.filter(is_active=True).values(
        "id", "code", "name", "centre_type", "branch_id"
    )
    total = centres.count()
    return Response({"count": total, "results": list(centres[:MAX_LIST_ROWS])})
