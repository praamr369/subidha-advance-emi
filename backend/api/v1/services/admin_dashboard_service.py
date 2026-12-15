from datetime import date
from decimal import Decimal

from django.db.models import Count, Sum
from django.core.cache import cache
from django.utils import timezone

from core.services.operational_visibility import subscription_dashboard_visible_q
from subscriptions.models import (
    BatchStatus,
    Commission,
    CommissionStatus,
    Emi,
    Payment,
    Subscription,
    EmiStatus,
    SubscriptionStatus,
    Batch,
    LuckyDraw,
    PlanType,
    PublicLead,
    PublicLeadStatus,
)
from subscriptions.services.dashboard_canonical_financial_summary_service import (
    DashboardWindowParams,
    get_dashboard_summary,
)
from subscriptions.services.dashboard_scopes import AdminScope

from customers.services.risk_service import evaluate_all_active_subscriptions
from subscriptions.services.financial_health_service import system_financial_health
from lucky_plan.services.winner_state_service import winner_history_q
from api.v1.services.admin_dashboard_analytics_service import build_dashboard_business_analytics


CACHE_KEY = "admin_dashboard_v1"
CACHE_TIMEOUT = 60  # seconds


def _open_stock_needs_count() -> int:
    from inventory.models import PurchaseNeed, PurchaseNeedStatus

    return PurchaseNeed.objects.filter(
        status__in=[
            PurchaseNeedStatus.OPEN,
            PurchaseNeedStatus.IN_REVIEW,
            PurchaseNeedStatus.ORDERED,
            PurchaseNeedStatus.PARTIALLY_FULFILLED,
        ]
    ).count()


def _safe_stock_refill_summary() -> dict:
    from inventory.services.sell_to_delivered_report_service import get_dashboard_stock_refill_summary

    return get_dashboard_stock_refill_summary()


def _money(value) -> str:
    return f"{Decimal(str(value or 0)).quantize(Decimal('0.01')):.2f}"


def _next_draw_date_for_batch(today: date, draw_day: int) -> date:
    if today.day <= draw_day:
        return today.replace(day=draw_day)

    if today.month == 12:
        return date(today.year + 1, 1, draw_day)

    return date(today.year, today.month + 1, draw_day)


def _chart_balance(*system_codes: str) -> str:
    from django.db.models import Sum
    from accounting.models import JournalEntryLine, JournalEntryStatus

    row = JournalEntryLine.objects.filter(
        chart_account__system_code__in=system_codes,
        journal_entry__status=JournalEntryStatus.POSTED,
    ).aggregate(debit=Sum("debit_amount"), credit=Sum("credit_amount"))
    return _money((row["debit"] or 0) - (row["credit"] or 0))


def _build_module_kpis(today: date) -> dict:
    """
    One cheap KPI block per business module so the admin dashboard can show
    the whole business from a single API call (cached with the dashboard).
    Every number here is a COUNT or SUM the database can answer directly.
    """
    from django.db.models import Q as _Q, Sum
    from accounting.models import (
        EmployeeExpenseClaim,
        EmployeeProfile,
        ExpenseClaimStatus,
        LeaveRequest,
        LeaveRequestStatus,
        SalarySheet,
        SalarySheetStatus,
        StaffAdvance,
        StaffAdvanceStatus,
    )
    from billing.models import DirectSale
    from crm.models import FollowUpTask, FollowUpTaskStatus, Lead, LeadStage, Opportunity, OpportunityStage
    from inventory.models import (
        GoodsReceipt,
        GoodsReceiptStatus,
        PurchaseOrder,
        PurchaseOrderStatus,
        VendorBill,
        VendorBillStatus,
    )
    from service_desk.models import ServiceDeskCase
    from service_desk.support_ticket_models import SupportTicket, SupportTicketStatus
    from subscriptions.models import (
        RentLeaseBillingDemand,
        RentLeaseDemandStatus,
        RentLeaseDemandType,
        SubscriptionStatus,
    )
    from subscriptions.models import PlanType as _PlanType
    from subscriptions.models import Subscription as _Subscription

    month_start = today.replace(day=1)
    cancelled_sale_statuses = [
        "CANCELLED",
        "CANCELLED_PRE_INVOICE",
        "CANCELLED_AFTER_DELIVERY",
        "REVERSED_POST_INVOICE",
        "RETURNED",
        "ARCHIVED",
        "EXCHANGED_CLOSED",
    ]
    live_sales = DirectSale.objects.exclude(status__in=cancelled_sale_statuses)
    today_sales = live_sales.filter(sale_date=today).aggregate(total=Sum("grand_total"), n=Count("id"))
    month_sales = live_sales.filter(sale_date__gte=month_start, sale_date__lte=today).aggregate(
        total=Sum("grand_total"), n=Count("id")
    )
    sales_outstanding = live_sales.filter(balance_total__gt=0).aggregate(
        total=Sum("balance_total"), n=Count("id")
    )

    rent_lease_active = (
        _Subscription.objects.filter(
            plan_type__in=[_PlanType.RENT, _PlanType.LEASE],
            status=SubscriptionStatus.ACTIVE,
        )
        .values("plan_type")
        .annotate(n=Count("id"))
    )
    rent_lease_counts = {row["plan_type"]: row["n"] for row in rent_lease_active}
    deposits_held = RentLeaseBillingDemand.objects.filter(
        demand_type=RentLeaseDemandType.SECURITY_DEPOSIT
    ).aggregate(total=Sum("held_amount"))["total"]
    rent_monthly_demands = RentLeaseBillingDemand.objects.filter(
        demand_type__in=[RentLeaseDemandType.RENT_MONTHLY, RentLeaseDemandType.LEASE_MONTHLY],
    )
    demands_total_count = rent_monthly_demands.count()
    demands_paid_count = rent_monthly_demands.filter(status=RentLeaseDemandStatus.PAID).count()
    demands_open = rent_monthly_demands.filter(
        status__in=[RentLeaseDemandStatus.PENDING, RentLeaseDemandStatus.PARTIAL, RentLeaseDemandStatus.OVERDUE],
    ).aggregate(total=Sum("amount"), n=Count("id"))

    from accounting.models import FinanceAccountCoaMapping
    cash_coas = list(FinanceAccountCoaMapping.objects.filter(
        finance_account__kind='CASH', 
        purpose='CASH_COLLECTION'
    ).values_list('chart_account__system_code', flat=True)) or ["CASH_COLLECTION"]
    
    bank_coas = list(FinanceAccountCoaMapping.objects.filter(
        finance_account__kind='BANK', 
        purpose__in=['BANK_COLLECTION', 'UPI_COLLECTION', 'PAYMENT_GATEWAY_COLLECTION']
    ).values_list('chart_account__system_code', flat=True)) or ["BANK_COLLECTION", "UPI_COLLECTION"]

    return {
        "treasury": {
            "cash_in_hand": _chart_balance(*cash_coas),
            "bank_balance": _chart_balance(*bank_coas),
        },
        "sales": {
            "today_count": int(today_sales["n"] or 0),
            "today_amount": _money(today_sales["total"]),
            "month_count": int(month_sales["n"] or 0),
            "month_amount": _money(month_sales["total"]),
            "outstanding_count": int(sales_outstanding["n"] or 0),
            "outstanding_amount": _money(sales_outstanding["total"]),
        },
        "rent_lease": {
            "active_rent": int(rent_lease_counts.get(_PlanType.RENT, 0)),
            "active_lease": int(rent_lease_counts.get(_PlanType.LEASE, 0)),
            "deposits_held": _money(deposits_held),
            "open_demand_count": int(demands_open["n"] or 0),
            "open_demand_amount": _money(demands_open["total"]),
            "total_demand_count": demands_total_count,
            "paid_demand_count": demands_paid_count,
        },
        "purchasing": {
            "open_purchase_orders": PurchaseOrder.objects.filter(
                status__in=[PurchaseOrderStatus.DRAFT, PurchaseOrderStatus.SENT, PurchaseOrderStatus.PARTIALLY_RECEIVED]
            ).count(),
            "draft_goods_receipts": GoodsReceipt.objects.filter(status=GoodsReceiptStatus.DRAFT).count(),
            "draft_vendor_bills": VendorBill.objects.filter(status=VendorBillStatus.DRAFT).count(),
            "open_stock_needs": _open_stock_needs_count(),
        },
        "hr": {
            "active_staff": EmployeeProfile.objects.filter(is_active=True).count(),
            **_build_hr_posture(today),
            "open_expense_claims": EmployeeExpenseClaim.objects.exclude(
                status__in=[ExpenseClaimStatus.PAID, ExpenseClaimStatus.REJECTED]
            ).count(),
            "unpaid_salary_sheets": SalarySheet.objects.filter(
                status__in=[SalarySheetStatus.DRAFT, SalarySheetStatus.APPROVED, SalarySheetStatus.POSTED, SalarySheetStatus.PAID_PARTIAL]
            ).count(),
            "outstanding_staff_advances": StaffAdvance.objects.filter(
                status__in=[StaffAdvanceStatus.DISBURSED, StaffAdvanceStatus.PARTIALLY_RECOVERED]
            ).count(),
        },
        "crm": {
            "open_leads": Lead.objects.exclude(stage__in=[LeadStage.CONVERTED, LeadStage.LOST]).count(),
            "open_opportunities": Opportunity.objects.filter(stage=OpportunityStage.OPEN).count(),
            "follow_ups_due": FollowUpTask.objects.filter(
                status=FollowUpTaskStatus.OPEN, due_at__lte=timezone.now()
            ).count(),
        },
        "support": {
            "open_tickets": SupportTicket.objects.exclude(
                status__in=[SupportTicketStatus.RESOLVED, SupportTicketStatus.CLOSED, SupportTicketStatus.REJECTED]
            ).count(),
            "resolved_tickets": SupportTicket.objects.filter(status=SupportTicketStatus.RESOLVED).count(),
            "open_delivery_cases": ServiceDeskCase.objects.filter(
                status__in=["OPEN", "UNDER_REVIEW", "AUTHORIZED", "IN_SERVICE"]
            ).count(),
        },
    }


def _build_action_required_counts(today: date) -> dict:
    from django.db.models import Q as _Q, Sum, Count
    from accounting.models import CustomerOpeningOutstanding
    from crm.models import FollowUpTask, FollowUpTaskStatus, Lead, LeadStage
    from inventory.models import (
        GoodsReceipt,
        GoodsReceiptStatus,
        PurchaseOrder,
        PurchaseOrderStatus,
        VendorBill,
        VendorBillStatus,
    )
    from service_desk.models import ServiceDeskCase
    from subscriptions.models import (
        Delivery,
        DeliveryStatus,
        OnlineRequest,
        ProductRequest,
        ProductRequestStatus,
        SubscriptionRequest,
        SubscriptionRequestStatus,
    )

    pending_deliveries = Delivery.objects.filter(
        status__in=[DeliveryStatus.PENDING, DeliveryStatus.SCHEDULED, DeliveryStatus.DISPATCHED, DeliveryStatus.OUT_FOR_DELIVERY]
    ).count()
    failed_deliveries = Delivery.objects.filter(status=DeliveryStatus.FAILED).count()
    return_requested = Delivery.objects.filter(status=DeliveryStatus.RETURN_REQUESTED).count()

    sub_requests = SubscriptionRequest.objects.filter(status=SubscriptionRequestStatus.SUBMITTED).count()
    product_requests = ProductRequest.objects.filter(status=ProductRequestStatus.SUBMITTED).count()
    online_requests = OnlineRequest.objects.filter(status__in=["DRAFT", "QUOTE_SENT", "QUOTE_ACCEPTED"]).count()

    new_leads = Lead.objects.filter(stage=LeadStage.NEW).count()
    follow_ups_overdue = FollowUpTask.objects.filter(
        status=FollowUpTaskStatus.OPEN, due_at__lte=timezone.now()
    ).count()

    vendor_bills_unpaid = VendorBill.objects.filter(
        status__in=[VendorBillStatus.DRAFT, VendorBillStatus.POSTED]
    ).aggregate(count=Count("id"), total=Sum("grand_total"))
    purchase_orders_open = PurchaseOrder.objects.filter(
        status__in=[PurchaseOrderStatus.DRAFT, PurchaseOrderStatus.SENT, PurchaseOrderStatus.PARTIALLY_RECEIVED]
    ).count()
    goods_receipts_pending = GoodsReceipt.objects.filter(status=GoodsReceiptStatus.DRAFT).count()
    open_stock_needs = _open_stock_needs_count()

    legacy_outstanding = CustomerOpeningOutstanding.objects.filter(
        outstanding_amount__gt=0
    ).aggregate(count=Count("id"), total=Sum("outstanding_amount"))

    open_service_cases = ServiceDeskCase.objects.filter(
        status__in=["OPEN", "UNDER_REVIEW", "AUTHORIZED", "IN_SERVICE"]
    ).count()

    payment_overdue = Emi.objects.filter(
        status=EmiStatus.OVERDUE
    ).count()

    return {
        "leads": {
            "new_leads": new_leads,
            "follow_ups_overdue": follow_ups_overdue,
        },
        "requests": {
            "subscription_requests": sub_requests,
            "product_requests": product_requests,
            "online_requests": online_requests,
            "total": sub_requests + product_requests + online_requests,
        },
        "payments": {
            "overdue_emis": payment_overdue,
        },
        "delivery": {
            "pending": pending_deliveries,
            "failed": failed_deliveries,
            "return_requested": return_requested,
        },
        "inventory": {
            "purchase_orders_open": purchase_orders_open,
            "goods_receipts_pending": goods_receipts_pending,
            "open_stock_needs": open_stock_needs,
        },
        "vendor": {
            "unpaid_bills_count": vendor_bills_unpaid["count"] or 0,
            "unpaid_bills_amount": _money(vendor_bills_unpaid["total"]),
        },
        "outstanding": {
            "legacy_count": legacy_outstanding["count"] or 0,
            "legacy_amount": _money(legacy_outstanding["total"]),
        },
        "service_desk": {
            "open_cases": open_service_cases,
        },
        "hr": _build_hr_action_counts(today),
    }


def _build_hr_posture(today: date) -> dict:
    from decimal import Decimal
    from accounting.models import EmployeeProfile, EmploymentType, LeaveRequest, LeaveRequestStatus
    from accounting.services.workforce_service import resolve_employee_payslip_cycle

    monthly_staff = list(
        EmployeeProfile.objects.filter(
            is_active=True,
            employment_type=EmploymentType.PERMANENT_MONTHLY,
        ).prefetch_related("salary_sheets")
    )
    non_monthly_staff_count = (
        EmployeeProfile.objects.filter(is_active=True)
        .exclude(employment_type=EmploymentType.PERMANENT_MONTHLY)
        .count()
    )
    pending_leave_qs = LeaveRequest.objects.filter(status=LeaveRequestStatus.DRAFT)
    approved_today_qs = LeaveRequest.objects.filter(
        status=LeaveRequestStatus.APPROVED,
        start_date__lte=today,
        end_date__gte=today,
    )

    payslips_due_count = 0
    payslips_overdue_count = 0
    gen_dates: list[str] = []
    for emp in monthly_staff:
        if not (emp.payroll_eligible or (emp.base_salary or Decimal("0.00")) > Decimal("0.00")):
            continue
        cycle = resolve_employee_payslip_cycle(emp, as_of=today)
        if cycle["due_status"] == "OVERDUE":
            payslips_overdue_count += 1
            payslips_due_count += 1
        elif cycle["due_status"] == "DUE_TODAY":
            payslips_due_count += 1
        if cycle.get("due_payslip_generate_date"):
            gen_dates.append(cycle["due_payslip_generate_date"])
        elif cycle.get("next_payslip_generate_date"):
            gen_dates.append(cycle["next_payslip_generate_date"])

    return {
        "monthly_attendance_staff": len(monthly_staff),
        "non_monthly_staff_count": non_monthly_staff_count,
        "pending_leave_requests": pending_leave_qs.count(),
        "pending_half_day_leaves": pending_leave_qs.filter(day_count=Decimal("0.5")).count(),
        "approved_leaves_today": approved_today_qs.count(),
        "approved_half_day_leaves_today": approved_today_qs.filter(day_count=Decimal("0.5")).count(),
        "payslips_due_count": payslips_due_count,
        "payslips_overdue_count": payslips_overdue_count,
        "next_payslip_generate_date": min(gen_dates) if gen_dates else None,
    }


def _build_hr_action_counts(today: date) -> dict:
    posture = _build_hr_posture(today)
    return {
        "pending_leaves": posture["pending_leave_requests"],
        "pending_half_day_leaves": posture["pending_half_day_leaves"],
        "payslips_due": posture["payslips_due_count"],
        "payslips_overdue": posture["payslips_overdue_count"],
        "next_payslip_generate_date": posture["next_payslip_generate_date"],
    }


def _build_attendance_snapshot(today: date) -> dict:
    from accounting.models import AttendanceStatus, EmployeeAttendance, EmployeeProfile, EmploymentType
    monthly_staff = EmployeeProfile.objects.filter(
        is_active=True,
        employment_type=EmploymentType.PERMANENT_MONTHLY,
    ).count()
    non_monthly_staff = (
        EmployeeProfile.objects.filter(is_active=True)
        .exclude(employment_type=EmploymentType.PERMANENT_MONTHLY)
        .count()
    )
    today_records = EmployeeAttendance.objects.filter(
        attendance_date=today,
        employee__is_active=True,
        employee__employment_type=EmploymentType.PERMANENT_MONTHLY,
    )
    present = today_records.filter(status=AttendanceStatus.PRESENT).count()
    half_day = today_records.filter(status=AttendanceStatus.HALF_DAY).count()
    absent = today_records.filter(status=AttendanceStatus.ABSENT).count()
    on_leave = today_records.filter(status=AttendanceStatus.LEAVE).count()
    marked = present + half_day + absent + on_leave
    not_marked = max(0, monthly_staff - marked)
    posture = _build_hr_posture(today)
    return {
        "total_staff": monthly_staff,
        "total_all_active_staff": monthly_staff + non_monthly_staff,
        "non_monthly_staff_count": non_monthly_staff,
        "present": present,
        "half_day": half_day,
        "absent": absent,
        "on_leave": on_leave,
        "not_marked": not_marked,
        "attendance_rate": round(((present + half_day * 0.5) / monthly_staff) * 100, 1) if monthly_staff > 0 else 0,
        "pending_leaves": posture["pending_leave_requests"],
        "pending_half_day_leaves": posture["pending_half_day_leaves"],
        "approved_leaves_today": posture["approved_leaves_today"],
        "approved_half_day_leaves_today": posture["approved_half_day_leaves_today"],
        "payslips_due_count": posture["payslips_due_count"],
        "payslips_overdue_count": posture["payslips_overdue_count"],
        "next_payslip_generate_date": posture["next_payslip_generate_date"],
    }


def build_admin_dashboard(*, actor_user=None, branch_id: int | None = None):

    # ------------------------------
    # 1️⃣ Try cache first
    # ------------------------------
    cache_key = f"{CACHE_KEY}:{branch_id or 'all'}"
    cached = cache.get(cache_key)
    if cached:
        return cached

    today = timezone.localdate()
    canonical_dashboard = get_dashboard_summary(
        AdminScope(),
        actor_user,
        window_params=DashboardWindowParams(branch_id=branch_id) if branch_id else None,
    )
    canonical_summary = canonical_dashboard.summary
    canonical_metrics = canonical_dashboard.metrics

    # ------------------------------
    # 2️⃣ Risk Engine
    # ------------------------------
    risk_stats = evaluate_all_active_subscriptions()

    total_active = Subscription.objects.filter(subscription_dashboard_visible_q()).filter(
        status=SubscriptionStatus.ACTIVE
    ).count()

    default_rate = (
        risk_stats["defaulted"] / total_active
        if total_active > 0 else 0
    )

    # ------------------------------
    # 3️⃣ Financial Metrics
    # ------------------------------
    total_revenue = canonical_summary["total_paid_amount"]
    today_collections = canonical_metrics["collections"]

    today_payment_queryset = Payment.objects.select_related(
        "customer",
        "subscription",
        "subscription__batch",
        "subscription__lucky_id",
    ).filter(payment_date=today)

    total_outstanding = canonical_summary["outstanding_amount"]

    # ------------------------------
    # 4️⃣ EMI Stats
    # ------------------------------
    pending_emis = canonical_summary["pending_emis"]
    overdue_emis = canonical_summary["overdue_emis"]

    # ------------------------------
    # 5️⃣ Subscription Stats
    # ------------------------------
    active_subscriptions = canonical_summary["active_subscriptions"]
    completed_subscriptions = canonical_summary["completed_subscriptions"]
    won_subscriptions = canonical_summary["winner_subscriptions"]

    # ------------------------------
    # 6️⃣ Batch & Draw Stats
    # ------------------------------
    total_batches = Batch.objects.count()

    total_draws = LuckyDraw.objects.count()

    live_batches = list(
        Batch.objects.filter(
            status__in=[
                BatchStatus.OPEN,
                BatchStatus.FULL,
                BatchStatus.DRAW_IN_PROGRESS,
            ]
        )
        .annotate(subscription_count=Count("subscriptions", distinct=True))
        .order_by("draw_day", "id")
    )
    live_batch_count = len(live_batches)
    open_batch_count = sum(
        1 for batch in live_batches if batch.status == BatchStatus.OPEN
    )

    next_draw_batch = None
    next_draw_row = None
    next_draw_date = None

    for row in live_batches:
        candidate_date = _next_draw_date_for_batch(today, row.draw_day)
        if next_draw_date is None or candidate_date < next_draw_date:
            next_draw_date = candidate_date
            next_draw_row = row

    if next_draw_row is not None and next_draw_date is not None:
        next_draw_batch = {
            "id": next_draw_row.id,
            "batch_code": next_draw_row.batch_code,
            "status": next_draw_row.status,
            "draw_day": next_draw_row.draw_day,
            "draw_date": next_draw_date.isoformat(),
            "days_until_draw": max((next_draw_date - today).days, 0),
            "subscription_count": next_draw_row.subscription_count,
            "total_slots": next_draw_row.total_slots,
            "available_slots": max(
                next_draw_row.total_slots - next_draw_row.subscription_count,
                0,
            ),
        }

    recent_payment_rows = list(
        today_payment_queryset.order_by("-created_at", "-id")[:5]
    )
    recent_activity = [
        {
            "kind": "PAYMENT",
            "payment_id": payment.id,
            "amount": str(payment.amount),
            "payment_date": payment.payment_date.isoformat()
            if payment.payment_date
            else None,
            "created_at": payment.created_at.isoformat()
            if payment.created_at
            else None,
            "method": payment.method,
            "reference_no": payment.reference_no,
            "customer_name": payment.customer.name if payment.customer_id else None,
            "customer_phone": payment.customer.phone if payment.customer_id else None,
            "subscription_id": payment.subscription_id,
            "subscription_number": f"SUB-{payment.subscription_id}"
            if payment.subscription_id
            else None,
            "batch_code": (
                payment.subscription.batch.batch_code
                if payment.subscription_id and payment.subscription.batch_id
                else None
            ),
            "lucky_number": (
                payment.subscription.lucky_id.lucky_number
                if payment.subscription_id and payment.subscription.lucky_id_id
                else None
            ),
            "is_reversed": bool(
                (payment.allocation_metadata or {})
                .get("reversal", {})
                .get("is_reversed")
            ),
        }
        for payment in recent_payment_rows
    ]

    # ------------------------------
    # 7️⃣ Financial Health Engine
    # ------------------------------
    financial_health = system_financial_health()

    # ------------------------------
    # 8️⃣ Assemble Final Response
    # ------------------------------
    portfolio_mix_rows = (
        Subscription.objects.filter(subscription_dashboard_visible_q()).values("plan_type")
        .annotate(count=Count("id"))
        .order_by("plan_type")
    )
    portfolio_mix = {row["plan_type"] or "EMI": row["count"] for row in portfolio_mix_rows}
    for plan_type in PlanType.values:
        portfolio_mix.setdefault(plan_type, 0)

    lead_pipeline = {
        "new": PublicLead.objects.filter(status=PublicLeadStatus.NEW).count(),
        "in_progress": PublicLead.objects.filter(status=PublicLeadStatus.IN_PROGRESS).count(),
        "contacted": PublicLead.objects.filter(status=PublicLeadStatus.CONTACTED).count(),
        "converted": PublicLead.objects.filter(status=PublicLeadStatus.CONVERTED).count(),
        "closed": PublicLead.objects.filter(status=PublicLeadStatus.CLOSED).count(),
    }

    dashboard_data = {

        # 💰 Financial Layer
        "financial": {
            "total_revenue": total_revenue,
            "today_collection": today_collections["today_net_amount"],
            "total_outstanding": total_outstanding,
        },
        "summary": canonical_summary,
        "winner_surface": canonical_dashboard.winner_surface,
        "reconciliation": canonical_dashboard.reconciliation,
        "due_subscriptions": canonical_dashboard.due_subscriptions[:10],
        "subscription_kpis": {
            "total_customers": canonical_metrics["total_customers"],
            "total_subscriptions": canonical_summary["subscription_count"],
            "defaulted_subscriptions": canonical_metrics["defaulted_subscriptions"],
            "total_contract_value": canonical_metrics["total_contract_value"],
            "total_monthly_value": canonical_metrics["total_monthly_value"],
            "total_waived_value": canonical_metrics["total_waived_value"],
        },
        "commission_summary": {
            "total_commission": _money(
                Commission.objects.exclude(status=CommissionStatus.REVERSED).aggregate(
                    total=Sum("commission_amount")
                )["total"]
            ),
            "pending_commission": _money(
                Commission.objects.filter(status=CommissionStatus.PENDING).aggregate(
                    total=Sum("commission_amount")
                )["total"]
            ),
            "settled_commission": _money(
                Commission.objects.filter(status=CommissionStatus.SETTLED).aggregate(
                    total=Sum("commission_amount")
                )["total"]
            ),
            "reversed_commission": _money(
                Commission.objects.filter(status=CommissionStatus.REVERSED).aggregate(
                    total=Sum("commission_amount")
                )["total"]
            ),
            "total_count": Commission.objects.count(),
            "pending_count": Commission.objects.filter(
                status=CommissionStatus.PENDING
            ).count(),
            "settled_count": Commission.objects.filter(
                status=CommissionStatus.SETTLED
            ).count(),
            "reversed_count": Commission.objects.filter(
                status=CommissionStatus.REVERSED
            ).count(),
        },

        # 📊 EMI Layer
        "emi": {
            "pending": pending_emis,
            "overdue": overdue_emis,
        },

        # 📦 Subscription Layer
        "subscriptions": {
            "active": active_subscriptions,
            "completed": completed_subscriptions,
            "won": won_subscriptions,
        },
        "portfolio_mix": {
            "emi": portfolio_mix.get(PlanType.EMI, 0),
            "rent": portfolio_mix.get(PlanType.RENT, 0),
            "lease": portfolio_mix.get(PlanType.LEASE, 0),
        },
        "crm": {
            "lead_pipeline": lead_pipeline,
            "open_leads": lead_pipeline["new"] + lead_pipeline["in_progress"] + lead_pipeline["contacted"],
        },

        # 🎲 Batch Layer
        "batches": {
            "total_batches": total_batches,
            "total_draws": total_draws,
            "live_batches": live_batch_count,
            "open_batches": open_batch_count,
            "next_draw_batch": next_draw_batch,
        },

        # ⚙️ Daily ops layer
        "collections": {
            "today_transaction_count": today_collections["today_transaction_count"],
            "today_active_transaction_count": today_collections["today_active_transaction_count"],
            "today_reversed_transaction_count": today_collections["today_reversed_transaction_count"],
            "today_active_payments": today_collections["today_active_payments"],
            "today_reversed_payments": today_collections["today_reversed_payments"],
            "today_gross_amount": today_collections["today_gross_amount"],
            "today_reversed_amount": today_collections["today_reversed_amount"],
            "today_net_amount": today_collections["today_net_amount"],
        },

        "recent_activity": recent_activity,

        "operations": {
            **canonical_metrics["operations"],
        },

        # 🧠 Risk Layer
        "risk": {
            "healthy": risk_stats["healthy"],
            "at_risk": risk_stats["at_risk"],
            "high_risk": risk_stats["high_risk"],
            "defaulted": risk_stats["defaulted"],
            "default_rate": default_rate,
        },

        # 🏦 System Health
        "financial_health": financial_health,

        # 🧩 All-module KPI block (treasury, sales, rent/lease, purchasing,
        # HR, CRM, support) so the dashboard covers every module from this
        # single cached payload.
        "modules": _build_module_kpis(today),

        # 🔔 Action-required counts per notification category
        "action_required": _build_action_required_counts(today),

        # 📋 Today's attendance snapshot
        "attendance": _build_attendance_snapshot(today),

        # 📈 Enterprise Business Analytics & Mathematical Metrics
        # (Sales, Inventory & Purchasing, Staff & Manufacturing)
        "analytics": build_dashboard_business_analytics(today),

        # 📦 Live Stock Posture, Refill Requests & Sell-to-Delivered Procedure Funnel
        "stock_refill_summary": _safe_stock_refill_summary(),
    }

    # ------------------------------
    # 9️⃣ Cache Result
    # ------------------------------
    cache.set(cache_key, dashboard_data, CACHE_TIMEOUT)

    return dashboard_data
