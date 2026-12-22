from __future__ import annotations

import calendar
from datetime import date, timedelta
from decimal import Decimal

from django.core.cache import cache
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from accounting.models import (
    MONEY_ZERO,
    AttendanceStatus,
    ChartOfAccount,
    ChartOfAccountType,
    CompensationComponentType,
    EmployeeAttendance,
    EmployeeCompensationComponent,
    EmployeeExpenseClaim,
    EmployeeExpenseClaimPayment,
    EmployeeProfile,
    EmploymentType,
    ExpenseClaimStatus,
    FinanceAccount,
    LeaveRequest,
    LeaveRequestStatus,
    LeaveType,
    PayrollPeriod,
    PayrollPeriodStatus,
    SalaryPayment,
    SalaryLineSourceType,
    SalarySheet,
    SalarySheetLine,
    SalarySheetStatus,
)
from accounting.services.bridge_posting_service import post_bridge_entry
from accounting.services.journal_posting_service import _log_accounting_event
from accounting.services.operational_accounts_service import ensure_phase3_system_accounts


def _money(value) -> Decimal:
    return Decimal(str(value or MONEY_ZERO)).quantize(Decimal("0.01"))


def _hours(value) -> Decimal:
    return Decimal(str(value or MONEY_ZERO)).quantize(Decimal("0.01"))


def _days(value) -> Decimal:
    return Decimal(str(value or MONEY_ZERO)).quantize(Decimal("0.1"))


def _text(value) -> str:
    return str(value or "").strip()


WEEKDAY_NAMES = ("MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY")
DEFAULT_SALARY_PAY_DAY = 5


def invalidate_admin_dashboard_cache() -> None:
    cache.delete("admin_dashboard_v1")
    cache.delete("admin_dashboard_v1:all")


def is_attendance_tracked_employee(employee: EmployeeProfile | None) -> bool:
    return bool(employee and employee.employment_type == EmploymentType.PERMANENT_MONTHLY)


def assert_attendance_tracked_employee(employee: EmployeeProfile | None) -> None:
    if not is_attendance_tracked_employee(employee):
        raise ValueError(
            "Daily attendance sheet is only required for permanent monthly staff. "
            "Non-monthly / non-permanent staff do not use daily attendance."
        )


def _add_months(year: int, month: int, delta: int) -> tuple[int, int]:
    total = (year * 12 + (month - 1)) + delta
    return total // 12, (total % 12) + 1


def _clamped_pay_day(employee: EmployeeProfile) -> int:
    raw = getattr(employee, "salary_pay_day", None) or DEFAULT_SALARY_PAY_DAY
    return max(1, min(28, int(raw)))


def cycle_dates_for_generate_date(gen_date: date, pay_day: int) -> tuple[int, int, date, date, date]:
    prev_y, prev_m = _add_months(gen_date.year, gen_date.month, -1)
    cycle_start = date(prev_y, prev_m, pay_day)
    cycle_end = gen_date - timedelta(days=1)
    if pay_day <= 15:
        period_year, period_month = prev_y, prev_m
    else:
        period_year, period_month = gen_date.year, gen_date.month
    return period_year, period_month, cycle_start, cycle_end, gen_date


def cycle_dates_for_period(year: int, month: int, pay_day: int) -> tuple[date, date, date]:
    if pay_day <= 15:
        gen_y, gen_m = _add_months(year, month, 1)
        gen_date = date(gen_y, gen_m, pay_day)
        cycle_start = date(year, month, pay_day)
    else:
        prev_y, prev_m = _add_months(year, month, -1)
        gen_date = date(year, month, pay_day)
        cycle_start = date(prev_y, prev_m, pay_day)
    cycle_end = gen_date - timedelta(days=1)
    return cycle_start, cycle_end, gen_date


def resolve_employee_payslip_cycle(employee: EmployeeProfile, *, as_of: date | None = None) -> dict:
    today = as_of or timezone.localdate()
    pay_day = _clamped_pay_day(employee)
    effective_start = employee.salary_effective_from or employee.joining_date

    existing_sheets = list(employee.salary_sheets.order_by("-year", "-month", "-id"))
    existing_periods = {(s.year, s.month): s for s in existing_sheets}
    latest_sheet = existing_sheets[0] if existing_sheets else None

    last_payslip_generate_date: date | None = None
    last_sheet_period_label: str | None = None
    if latest_sheet is not None:
        _, _, last_payslip_generate_date = cycle_dates_for_period(
            latest_sheet.year, latest_sheet.month, pay_day
        )
        last_sheet_period_label = f"{latest_sheet.year}-{latest_sheet.month:02d}"

    # Determine ungenerated cycles whose scheduled generate_date <= today.
    due_cycles: list[dict] = []
    if latest_sheet is not None:
        cursor_y, cursor_m = _add_months(latest_sheet.year, latest_sheet.month, 1)
        for _ in range(12):
            cs, ce, gen_dt = cycle_dates_for_period(cursor_y, cursor_m, pay_day)
            if gen_dt > today:
                break
            if (cursor_y, cursor_m) not in existing_periods and effective_start <= ce:
                due_cycles.append(
                    {
                        "year": cursor_y,
                        "month": cursor_m,
                        "cycle_start": cs,
                        "cycle_end": ce,
                        "generate_date": gen_dt,
                        "days_overdue": max(0, (today - gen_dt).days),
                    }
                )
            cursor_y, cursor_m = _add_months(cursor_y, cursor_m, 1)
    else:
        # Without prior sheets, check up to the last 2 scheduled pay days <= today
        # where the employee was already active during that cycle.
        this_gen = date(today.year, today.month, pay_day)
        prev_y, prev_m = _add_months(today.year, today.month, -1)
        prev_gen = date(prev_y, prev_m, pay_day)
        for cand_gen in (prev_gen, this_gen):
            if cand_gen > today:
                continue
            py, pm, cs, ce, gen_dt = cycle_dates_for_generate_date(cand_gen, pay_day)
            if effective_start <= ce and (py, pm) not in existing_periods:
                due_cycles.append(
                    {
                        "year": py,
                        "month": pm,
                        "cycle_start": max(cs, effective_start),
                        "cycle_end": ce,
                        "generate_date": gen_dt,
                        "days_overdue": max(0, (today - gen_dt).days),
                    }
                )

    this_month_gen = date(today.year, today.month, pay_day)
    if today < this_month_gen:
        upcoming_gen = this_month_gen
    else:
        next_y, next_m = _add_months(today.year, today.month, 1)
        upcoming_gen = date(next_y, next_m, pay_day)

    if due_cycles:
        active = due_cycles[0]
        due_status = "DUE_TODAY" if active["days_overdue"] == 0 else "OVERDUE"
        cycle_start_date = active["cycle_start"]
        cycle_end_date = active["cycle_end"]
        target_year = active["year"]
        target_month = active["month"]
        due_generate_date = active["generate_date"]
        days_overdue = active["days_overdue"]
        next_payslip_generate_date = upcoming_gen
        days_until_next_payslip = max(0, (upcoming_gen - today).days)
    else:
        py, pm, cs, ce, gen_dt = cycle_dates_for_generate_date(upcoming_gen, pay_day)
        # If today IS this_month_gen and that period's sheet was already generated,
        # upcoming_gen is next month's generate date and we track the new cycle.
        cycle_start_date = max(cs, effective_start) if effective_start > cs and effective_start <= ce else cs
        cycle_end_date = ce
        target_year = py
        target_month = pm
        due_generate_date = None
        days_overdue = 0
        next_payslip_generate_date = gen_dt
        days_until_next_payslip = max(0, (gen_dt - today).days)
        if (py, pm) in existing_periods:
            due_status = "GENERATED"
        elif days_until_next_payslip == 0:
            due_status = "DUE_TODAY"
            due_generate_date = gen_dt
        else:
            due_status = "UPCOMING"

    return {
        "salary_pay_day": pay_day,
        "last_payslip_generate_date": last_payslip_generate_date.isoformat() if last_payslip_generate_date else None,
        "last_sheet_period": last_sheet_period_label,
        "cycle_start_date": cycle_start_date.isoformat(),
        "cycle_end_date": cycle_end_date.isoformat(),
        "next_payslip_generate_date": next_payslip_generate_date.isoformat(),
        "due_payslip_generate_date": due_generate_date.isoformat() if due_generate_date else None,
        "target_year": target_year,
        "target_month": target_month,
        "due_status": due_status,
        "days_until_next_payslip": days_until_next_payslip,
        "days_overdue": days_overdue,
        "pending_due_count": len(due_cycles),
        "due_cycles": [
            {
                "year": dc["year"],
                "month": dc["month"],
                "cycle_start": dc["cycle_start"].isoformat(),
                "cycle_end": dc["cycle_end"].isoformat(),
                "generate_date": dc["generate_date"].isoformat(),
                "days_overdue": dc["days_overdue"],
            }
            for dc in due_cycles
        ],
    }


def _expense_claim_payment_total(*, expense_claim_id: int) -> Decimal:
    return sum(
        (
            _money(payment.amount)
            for payment in EmployeeExpenseClaimPayment.objects.filter(
                expense_claim_id=expense_claim_id
            )
        ),
        MONEY_ZERO,
    )


def _month_bounds(year: int, month: int) -> tuple[date, date]:
    month_last_day = calendar.monthrange(year, month)[1]
    return date(year, month, 1), date(year, month, month_last_day)


def _period_code(year: int, month: int) -> str:
    return f"PAY-{year}-{month:02d}"


def _overlapping_closed_period_exists(start_date: date, end_date: date) -> bool:
    return PayrollPeriod.objects.filter(
        status=PayrollPeriodStatus.CLOSED,
        start_date__lte=end_date,
        end_date__gte=start_date,
    ).exists()


def assert_payroll_period_open_for_date(*, reference_date: date):
    if PayrollPeriod.objects.filter(
        status=PayrollPeriodStatus.CLOSED,
        start_date__lte=reference_date,
        end_date__gte=reference_date,
    ).exists():
        raise ValueError("Payroll period is closed for the selected date.")


def assert_payroll_period_open_for_range(*, start_date: date, end_date: date):
    if _overlapping_closed_period_exists(start_date, end_date):
        raise ValueError("Payroll period is closed for one or more dates in the selected range.")


@transaction.atomic
def get_or_create_payroll_period(*, year: int, month: int) -> PayrollPeriod:
    period = PayrollPeriod.objects.select_for_update().filter(year=year, month=month).first()
    if period is not None:
        return period

    start_date, end_date = _month_bounds(year, month)
    return PayrollPeriod.objects.create(
        code=_period_code(year, month),
        year=year,
        month=month,
        start_date=start_date,
        end_date=end_date,
    )


def replace_employee_compensation_components(
    *,
    employee: EmployeeProfile,
    components: list[dict],
):
    EmployeeCompensationComponent.objects.filter(employee=employee).delete()
    EmployeeCompensationComponent.objects.bulk_create(
        [
            EmployeeCompensationComponent(
                employee=employee,
                component_name=_text(component.get("component_name")),
                component_type=(component.get("component_type") or CompensationComponentType.EARNING).strip().upper(),
                amount=_money(component.get("amount")),
                sort_order=int(component.get("sort_order") or index),
                is_active=bool(component.get("is_active", True)),
                notes=_text(component.get("notes")),
            )
            for index, component in enumerate(components, start=1)
            if _text(component.get("component_name"))
        ]
    )


@transaction.atomic
def upsert_employee_attendance(
    *,
    employee,
    attendance_date,
    status: str,
    notes: str = "",
    worked_hours=None,
    overtime_hours=None,
    leave_request=None,
    recorded_by=None,
):
    assert_attendance_tracked_employee(employee)
    assert_payroll_period_open_for_date(reference_date=attendance_date)

    resolved_leave_request = leave_request
    if resolved_leave_request is None:
        if status == AttendanceStatus.HALF_DAY:
            resolved_leave_request = (
                LeaveRequest.objects.filter(
                    employee=employee,
                    status=LeaveRequestStatus.APPROVED,
                    start_date__lte=attendance_date,
                    end_date__gte=attendance_date,
                    day_count=Decimal("0.5"),
                )
                .order_by("-id")
                .first()
            )
        elif status == AttendanceStatus.LEAVE:
            resolved_leave_request = (
                LeaveRequest.objects.filter(
                    employee=employee,
                    status=LeaveRequestStatus.APPROVED,
                    start_date__lte=attendance_date,
                    end_date__gte=attendance_date,
                )
                .order_by("-id")
                .first()
            )

    attendance, created = EmployeeAttendance.objects.select_for_update().get_or_create(
        employee=employee,
        attendance_date=attendance_date,
        defaults={
            "status": status,
            "worked_hours": _hours(worked_hours),
            "overtime_hours": _hours(overtime_hours),
            "leave_request": resolved_leave_request,
            "notes": notes,
            "recorded_by": recorded_by,
        },
    )
    if not created:
        attendance.status = status
        attendance.worked_hours = _hours(worked_hours)
        attendance.overtime_hours = _hours(overtime_hours)
        attendance.leave_request = resolved_leave_request
        attendance.notes = notes
        attendance.recorded_by = recorded_by
        attendance.save(
            update_fields=[
                "status",
                "worked_hours",
                "overtime_hours",
                "leave_request",
                "notes",
                "recorded_by",
                "updated_at",
            ]
        )

    _log_accounting_event(
        event="ACCOUNTING_EMPLOYEE_ATTENDANCE_RECORDED",
        instance=attendance,
        performed_by=recorded_by,
        metadata={
            "employee_attendance_id": attendance.id,
            "employee_id": attendance.employee_id,
            "employee_code": attendance.employee.employee_code,
            "attendance_date": attendance.attendance_date.isoformat(),
            "status": attendance.status,
            "worked_hours": f"{attendance.worked_hours:.2f}",
            "overtime_hours": f"{attendance.overtime_hours:.2f}",
            "leave_request_id": attendance.leave_request_id,
            "created": created,
        },
    )
    invalidate_admin_dashboard_cache()
    return attendance, created


def _normalize_leave_day_count(*, start_date: date, end_date: date, explicit_day_count=None) -> Decimal:
    span_days = Decimal((end_date - start_date).days + 1)
    if explicit_day_count in {None, ""}:
        return span_days.quantize(Decimal("0.1"))
    day_count = _days(explicit_day_count)
    if day_count <= MONEY_ZERO:
        raise ValueError("Leave days must be greater than zero.")
    if day_count > span_days:
        raise ValueError("Leave days cannot exceed the inclusive date span.")
    if day_count % Decimal("1.0") != Decimal("0.0") and span_days > Decimal("1.0"):
        raise ValueError("Fractional leave days are only supported for single-date leave requests.")
    return day_count


@transaction.atomic
def upsert_leave_request_draft(*, payload: dict, leave_request_id: int | None = None, performed_by=None) -> LeaveRequest:
    payload = dict(payload)
    if leave_request_id is None:
        start_date = payload.get("start_date")
        end_date = payload.get("end_date") or start_date
        if start_date is None or end_date is None:
            raise ValueError("Leave start and end dates are required.")
        assert_payroll_period_open_for_range(start_date=start_date, end_date=end_date)
        payload["day_count"] = _normalize_leave_day_count(
            start_date=start_date,
            end_date=end_date,
            explicit_day_count=payload.get("day_count"),
        )
        leave_request = LeaveRequest.objects.create(**payload)
        _log_accounting_event(
            event="ACCOUNTING_LEAVE_REQUEST_CREATED",
            instance=leave_request,
            performed_by=performed_by,
            metadata={
                "leave_request_id": leave_request.id,
                "request_no": leave_request.request_no,
                "employee_id": leave_request.employee_id,
                "day_count": str(leave_request.day_count),
            },
        )
        invalidate_admin_dashboard_cache()
        return leave_request

    leave_request = LeaveRequest.objects.select_for_update().get(pk=leave_request_id)
    if leave_request.status != LeaveRequestStatus.DRAFT:
        raise ValueError("Only draft leave requests can be edited.")
    start_date = payload.get("start_date") or leave_request.start_date
    end_date = payload.get("end_date") or leave_request.end_date
    assert_payroll_period_open_for_range(start_date=start_date, end_date=end_date)
    payload["day_count"] = _normalize_leave_day_count(
        start_date=start_date,
        end_date=end_date,
        explicit_day_count=payload.get("day_count", leave_request.day_count),
    )
    for field_name, value in payload.items():
        setattr(leave_request, field_name, value)
    leave_request.save()
    _log_accounting_event(
        event="ACCOUNTING_LEAVE_REQUEST_UPDATED",
        instance=leave_request,
        performed_by=performed_by,
        metadata={
            "leave_request_id": leave_request.id,
            "request_no": leave_request.request_no,
        },
    )
    return leave_request


def _iter_leave_dates(leave_request: LeaveRequest):
    cursor = leave_request.start_date
    while cursor <= leave_request.end_date:
        yield cursor
        cursor += timedelta(days=1)


def _sync_leave_request_attendance(*, leave_request: LeaveRequest, recorded_by=None):
    # Non-monthly / non-permanent staff do not keep daily attendance sheets;
    # leave approvals remain tracked on LeaveRequest without attendance rows.
    if not is_attendance_tracked_employee(leave_request.employee):
        return

    is_half_day = (
        leave_request.day_count == Decimal("0.5")
        and leave_request.start_date == leave_request.end_date
    )

    existing_rows = {
        row.attendance_date: row
        for row in EmployeeAttendance.objects.select_for_update().filter(
            employee=leave_request.employee,
            attendance_date__range=(leave_request.start_date, leave_request.end_date),
        )
    }
    allowed_existing_statuses = (
        {AttendanceStatus.HALF_DAY, AttendanceStatus.LEAVE}
        if is_half_day
        else {AttendanceStatus.LEAVE}
    )
    for attendance_date in _iter_leave_dates(leave_request):
        existing = existing_rows.get(attendance_date)
        if existing and existing.leave_request_id not in {None, leave_request.id}:
            raise ValueError("One or more leave dates are already linked to another leave request.")
        if existing and existing.status not in allowed_existing_statuses:
            raise ValueError("One or more leave dates already have attendance recorded.")

    leave_note = leave_request.reason or leave_request.leave_type.name
    if leave_request.day_count % Decimal("1.0") != Decimal("0.0"):
        leave_note = f"{leave_note} (Half Day {leave_request.day_count}d)"

    target_status = AttendanceStatus.HALF_DAY if is_half_day else AttendanceStatus.LEAVE
    for attendance_date in _iter_leave_dates(leave_request):
        existing = existing_rows.get(attendance_date)
        worked_hours = (
            existing.worked_hours
            if (is_half_day and existing and existing.status == AttendanceStatus.HALF_DAY)
            else Decimal("0.00")
        )
        overtime_hours = (
            existing.overtime_hours
            if (is_half_day and existing and existing.status == AttendanceStatus.HALF_DAY)
            else Decimal("0.00")
        )
        upsert_employee_attendance(
            employee=leave_request.employee,
            attendance_date=attendance_date,
            status=target_status,
            worked_hours=worked_hours,
            overtime_hours=overtime_hours,
            leave_request=leave_request,
            notes=leave_note,
            recorded_by=recorded_by,
        )


@transaction.atomic
def approve_leave_request(*, leave_request_id: int, approved_by):
    leave_request = LeaveRequest.objects.select_for_update(of=("self",)).select_related("employee", "leave_type").get(pk=leave_request_id)
    if leave_request.status == LeaveRequestStatus.APPROVED:
        return leave_request, False
    if leave_request.status != LeaveRequestStatus.DRAFT:
        raise ValueError("Only draft leave requests can be approved.")

    assert_payroll_period_open_for_range(start_date=leave_request.start_date, end_date=leave_request.end_date)
    _sync_leave_request_attendance(leave_request=leave_request, recorded_by=approved_by)
    leave_request.status = LeaveRequestStatus.APPROVED
    leave_request.approved_by = approved_by
    leave_request.approved_at = timezone.now()
    leave_request.save(update_fields=["status", "approved_by", "approved_at", "updated_at"])

    _log_accounting_event(
        event="ACCOUNTING_LEAVE_REQUEST_APPROVED",
        instance=leave_request,
        performed_by=approved_by,
        metadata={
            "leave_request_id": leave_request.id,
            "request_no": leave_request.request_no,
        },
    )
    invalidate_admin_dashboard_cache()
    return leave_request, True


def leave_balance_rows(*, employee: EmployeeProfile, year: int | None = None) -> list[dict]:
    """
    Year-to-date leave balance per active leave type, including monthly
    accrual: `earned_to_date` is the annual allowance prorated over the months
    elapsed so far this year (allowance/12 x current month, capped at the
    annual figure), so an 18-day EL allowance earns 1.5 days per month.
    `available_now` = earned so far minus APPROVED days taken this year;
    `remaining_this_year` = full annual allowance minus taken.
    """
    from django.db.models import Sum

    today = timezone.localdate()
    if year is None:
        year = today.year
    months_elapsed = today.month if year == today.year else (12 if year < today.year else 0)

    rows: list[dict] = []
    for leave_type in LeaveType.objects.filter(is_active=True).order_by("code"):
        taken = (
            LeaveRequest.objects.filter(
                employee=employee,
                leave_type=leave_type,
                status=LeaveRequestStatus.APPROVED,
                start_date__year=year,
            ).aggregate(total=Sum("day_count"))["total"]
            or Decimal("0.0")
        )
        pending = (
            LeaveRequest.objects.filter(
                employee=employee,
                leave_type=leave_type,
                status=LeaveRequestStatus.DRAFT,
                start_date__year=year,
            ).aggregate(total=Sum("day_count"))["total"]
            or Decimal("0.0")
        )
        allowance = leave_type.annual_allowance_days
        earned = None
        available = None
        remaining = None
        if allowance is not None:
            allowance = Decimal(str(allowance))
            earned = min(
                (allowance / Decimal("12") * Decimal(months_elapsed)).quantize(Decimal("0.1")),
                allowance,
            )
            available = earned - Decimal(str(taken))
            remaining = allowance - Decimal(str(taken))
        rows.append(
            {
                "leave_type_id": leave_type.id,
                "leave_type_code": leave_type.code,
                "leave_type_name": leave_type.name,
                "is_paid": leave_type.is_paid,
                "annual_allowance_days": str(allowance) if allowance is not None else None,
                "earned_to_date": str(earned) if earned is not None else None,
                "taken_this_year": str(taken),
                "pending_approval": str(pending),
                "available_now": str(available) if available is not None else None,
                "remaining_this_year": str(remaining) if remaining is not None else None,
            }
        )
    return rows


@transaction.atomic
def reject_leave_request(*, leave_request_id: int, rejection_reason: str, rejected_by):
    leave_request = LeaveRequest.objects.select_for_update().get(pk=leave_request_id)
    if leave_request.status == LeaveRequestStatus.REJECTED:
        return leave_request, False
    if leave_request.status != LeaveRequestStatus.DRAFT:
        raise ValueError("Only draft leave requests can be rejected.")
    rejection_reason = _text(rejection_reason)
    if not rejection_reason:
        raise ValueError("Rejection reason is required.")

    leave_request.status = LeaveRequestStatus.REJECTED
    leave_request.rejected_by = rejected_by
    leave_request.rejected_at = timezone.now()
    leave_request.rejection_reason = rejection_reason
    leave_request.save(
        update_fields=["status", "rejected_by", "rejected_at", "rejection_reason", "updated_at"]
    )
    _log_accounting_event(
        event="ACCOUNTING_LEAVE_REQUEST_REJECTED",
        instance=leave_request,
        performed_by=rejected_by,
        metadata={
            "leave_request_id": leave_request.id,
            "request_no": leave_request.request_no,
            "reason": rejection_reason,
        },
    )
    invalidate_admin_dashboard_cache()
    return leave_request, True


@transaction.atomic
def cancel_leave_request(*, leave_request_id: int, cancel_reason: str, cancelled_by):
    leave_request = LeaveRequest.objects.select_for_update(of=("self",)).get(pk=leave_request_id)
    if leave_request.status == LeaveRequestStatus.CANCELLED:
        return leave_request, False
    if leave_request.status != LeaveRequestStatus.DRAFT:
        raise ValueError("Only draft leave requests can be cancelled.")
    cancel_reason = _text(cancel_reason)
    if not cancel_reason:
        raise ValueError("Cancellation reason is required.")
    leave_request.status = LeaveRequestStatus.CANCELLED
    leave_request.cancelled_by = cancelled_by
    leave_request.cancelled_at = timezone.now()
    leave_request.cancel_reason = cancel_reason
    leave_request.save(
        update_fields=["status", "cancelled_by", "cancelled_at", "cancel_reason", "updated_at"]
    )
    _log_accounting_event(
        event="ACCOUNTING_LEAVE_REQUEST_CANCELLED",
        instance=leave_request,
        performed_by=cancelled_by,
        metadata={
            "leave_request_id": leave_request.id,
            "request_no": leave_request.request_no,
            "reason": cancel_reason,
        },
    )
    invalidate_admin_dashboard_cache()
    return leave_request, True


def _normalized_salary_line_payloads(*, lines: list[dict]) -> list[dict]:
    normalized: list[dict] = []
    for index, line in enumerate(lines, start=1):
        component_name = _text(line.get("component_name"))
        if not component_name:
            continue
        component_type = (line.get("component_type") or CompensationComponentType.EARNING).strip().upper()
        if component_type not in CompensationComponentType.values:
            raise ValueError("Unsupported salary component type.")
        amount = _money(line.get("amount"))
        if amount <= MONEY_ZERO:
            raise ValueError("Salary line amount must be greater than zero.")
        normalized.append(
            {
                "component_name": component_name,
                "component_type": component_type,
                "source_type": (line.get("source_type") or SalaryLineSourceType.MANUAL).strip().upper(),
                "source_reference": _text(line.get("source_reference")),
                "quantity": _hours(line.get("quantity")) if line.get("quantity") not in {None, ""} else None,
                "rate": _money(line.get("rate")) if line.get("rate") not in {None, ""} else None,
                "amount": amount,
                "sort_order": int(line.get("sort_order") or index),
                "notes": _text(line.get("notes")),
            }
        )
    return normalized


def _build_generated_salary_lines(*, employee: EmployeeProfile, payroll_period: PayrollPeriod) -> list[dict]:
    preview = calculate_payslip_preview_lines(
        employee=employee,
        date_from=payroll_period.start_date,
        date_to=payroll_period.end_date,
        source_label=payroll_period.code,
    )
    return preview["lines"]


def _build_legacy_salary_lines(*, gross_amount, deductions_amount) -> list[dict]:
    lines: list[dict] = []
    gross_amount = _money(gross_amount)
    deductions_amount = _money(deductions_amount)
    if gross_amount > MONEY_ZERO:
        lines.append(
            {
                "component_name": "Payroll Gross",
                "component_type": CompensationComponentType.EARNING,
                "source_type": SalaryLineSourceType.MANUAL,
                "source_reference": "LEGACY",
                "quantity": Decimal("1.00"),
                "rate": gross_amount,
                "amount": gross_amount,
                "sort_order": 1,
                "notes": "",
            }
        )
    if deductions_amount > MONEY_ZERO:
        lines.append(
            {
                "component_name": "Payroll Deductions",
                "component_type": CompensationComponentType.DEDUCTION,
                "source_type": SalaryLineSourceType.MANUAL,
                "source_reference": "LEGACY",
                "quantity": Decimal("1.00"),
                "rate": deductions_amount,
                "amount": deductions_amount,
                "sort_order": 2,
                "notes": "",
            }
        )
    return lines


def _replace_salary_sheet_lines(*, salary_sheet: SalarySheet, lines: list[dict]):
    salary_sheet.lines.all().delete()
    SalarySheetLine.objects.bulk_create(
        [SalarySheetLine(salary_sheet=salary_sheet, **line) for line in lines]
    )


@transaction.atomic
def upsert_salary_sheet_draft(*, payload: dict, salary_sheet_id: int | None = None, performed_by=None) -> SalarySheet:
    payload = dict(payload)
    line_payloads = payload.pop("lines", None)
    auto_generate = bool(payload.pop("auto_generate", False))
    if salary_sheet_id is None:
        payroll_period = payload.get("payroll_period")
        employee = payload.get("employee")
        if employee is None or payload.get("year") is None or payload.get("month") is None:
            raise ValueError("Employee, year, and month are required for salary sheets.")
        year = payload.get("year") or getattr(payroll_period, "year", None)
        month = payload.get("month") or getattr(payroll_period, "month", None)
        if payroll_period is None:
            payroll_period = get_or_create_payroll_period(year=year, month=month)
            payload["payroll_period"] = payroll_period
        if payroll_period.status == PayrollPeriodStatus.CLOSED:
            raise ValueError("Payroll period is closed.")
        # gross/deductions/net are non-nullable with no default, so the initial
        # insert needs placeholder values even though the block below always
        # recomputes and re-saves them from the actual line items right after.
        payload.setdefault("gross_amount", Decimal("0.00"))
        payload.setdefault("deductions_amount", Decimal("0.00"))
        payload.setdefault("net_amount", Decimal("0.00"))
        salary_sheet = SalarySheet.objects.create(**payload)
    else:
        salary_sheet = SalarySheet.objects.select_for_update(of=("self",)).select_related("payroll_period").get(pk=salary_sheet_id)
        if salary_sheet.status != SalarySheetStatus.DRAFT:
            raise ValueError("Only draft salary sheets can be edited.")
        payroll_period = payload.get("payroll_period") or salary_sheet.payroll_period
        year = payload.get("year") or salary_sheet.year
        month = payload.get("month") or salary_sheet.month
        if payroll_period is None:
            payroll_period = get_or_create_payroll_period(year=year, month=month)
            payload["payroll_period"] = payroll_period
        if payroll_period.status == PayrollPeriodStatus.CLOSED:
            raise ValueError("Payroll period is closed.")
        for field_name, value in payload.items():
            setattr(salary_sheet, field_name, value)
        salary_sheet.save()

    if line_payloads is not None:
        normalized_lines = _normalized_salary_line_payloads(lines=line_payloads)
    elif auto_generate:
        normalized_lines = _build_generated_salary_lines(
            employee=salary_sheet.employee,
            payroll_period=salary_sheet.payroll_period,
        )
    else:
        normalized_lines = _build_legacy_salary_lines(
            gross_amount=payload.get("gross_amount", salary_sheet.gross_amount),
            deductions_amount=payload.get("deductions_amount", salary_sheet.deductions_amount),
        )
        if not normalized_lines:
            normalized_lines = _build_generated_salary_lines(
                employee=salary_sheet.employee,
                payroll_period=salary_sheet.payroll_period,
            )

    if not normalized_lines:
        raise ValueError("Salary sheet requires at least one earning or deduction line.")

    gross_amount = sum(
        (_money(line["amount"]) for line in normalized_lines if line["component_type"] == CompensationComponentType.EARNING),
        MONEY_ZERO,
    )
    deductions_amount = sum(
        (_money(line["amount"]) for line in normalized_lines if line["component_type"] == CompensationComponentType.DEDUCTION),
        MONEY_ZERO,
    )
    net_amount = _money(gross_amount - deductions_amount)
    if net_amount < MONEY_ZERO:
        raise ValueError("Salary deductions cannot exceed total earnings.")

    salary_sheet.gross_amount = gross_amount
    salary_sheet.deductions_amount = deductions_amount
    salary_sheet.net_amount = net_amount
    salary_sheet.save(
        update_fields=[
            "employee",
            "payroll_period",
            "year",
            "month",
            "gross_amount",
            "deductions_amount",
            "net_amount",
            "updated_at",
        ]
    )
    _replace_salary_sheet_lines(salary_sheet=salary_sheet, lines=normalized_lines)

    _log_accounting_event(
        event="ACCOUNTING_SALARY_SHEET_DRAFT_SAVED",
        instance=salary_sheet,
        performed_by=performed_by,
        metadata={
            "salary_sheet_id": salary_sheet.id,
            "employee_id": salary_sheet.employee_id,
            "year": salary_sheet.year,
            "month": salary_sheet.month,
            "line_count": salary_sheet.lines.count(),
        },
    )
    invalidate_admin_dashboard_cache()
    return salary_sheet


@transaction.atomic
def close_payroll_period(*, payroll_period_id: int, close_reason: str = "", closed_by=None):
    payroll_period = PayrollPeriod.objects.select_for_update(of=("self",)).prefetch_related("salary_sheets").get(pk=payroll_period_id)
    if payroll_period.status == PayrollPeriodStatus.CLOSED:
        return payroll_period, False
    blocking_statuses = {
        SalarySheetStatus.DRAFT,
        SalarySheetStatus.APPROVED,
    }
    if payroll_period.salary_sheets.filter(status__in=blocking_statuses).exists():
        raise ValueError("Payroll period cannot be closed while draft or approved salary sheets still exist.")

    payroll_period.status = PayrollPeriodStatus.CLOSED
    payroll_period.closed_at = timezone.now()
    payroll_period.closed_by = closed_by
    payroll_period.close_reason = _text(close_reason)
    payroll_period.save(update_fields=["status", "closed_at", "closed_by", "close_reason", "updated_at"])
    _log_accounting_event(
        event="ACCOUNTING_PAYROLL_PERIOD_CLOSED",
        instance=payroll_period,
        performed_by=closed_by,
        metadata={
            "payroll_period_id": payroll_period.id,
            "code": payroll_period.code,
        },
    )
    return payroll_period, True


@transaction.atomic
def upsert_employee_expense_claim_draft(*, payload: dict, expense_claim_id: int | None = None, performed_by=None):
    payload = dict(payload)
    if expense_claim_id is None:
        expense_date = payload.get("expense_date") or payload.get("claim_date")
        if expense_date is None:
            raise ValueError("Expense date is required.")
        assert_payroll_period_open_for_date(reference_date=expense_date)
        claim = EmployeeExpenseClaim.objects.create(**payload)
        _log_accounting_event(
            event="ACCOUNTING_EMPLOYEE_EXPENSE_CLAIM_CREATED",
            instance=claim,
            performed_by=performed_by,
            metadata={"expense_claim_id": claim.id, "claim_no": claim.claim_no},
        )
        return claim

    claim = EmployeeExpenseClaim.objects.select_for_update(of=("self",)).get(pk=expense_claim_id)
    if claim.status != ExpenseClaimStatus.DRAFT:
        raise ValueError("Only draft expense claims can be edited.")
    expense_date = payload.get("expense_date") or payload.get("claim_date") or claim.expense_date
    assert_payroll_period_open_for_date(reference_date=expense_date)
    for field_name, value in payload.items():
        setattr(claim, field_name, value)
    claim.save()
    _log_accounting_event(
        event="ACCOUNTING_EMPLOYEE_EXPENSE_CLAIM_UPDATED",
        instance=claim,
        performed_by=performed_by,
        metadata={"expense_claim_id": claim.id, "claim_no": claim.claim_no},
    )
    return claim


@transaction.atomic
def approve_employee_expense_claim(*, expense_claim_id: int, approved_amount=None, approved_by=None):
    claim = EmployeeExpenseClaim.objects.select_for_update(of=("self",)).get(pk=expense_claim_id)
    if claim.status == ExpenseClaimStatus.APPROVED:
        return claim, False
    if claim.status != ExpenseClaimStatus.DRAFT:
        raise ValueError("Only draft expense claims can be approved.")
    resolved_approved_amount = _money(approved_amount if approved_amount not in {None, ""} else claim.claimed_amount)
    if resolved_approved_amount <= MONEY_ZERO:
        raise ValueError("Approved amount must be greater than zero.")
    if resolved_approved_amount > claim.claimed_amount:
        raise ValueError("Approved amount cannot exceed claimed amount.")
    claim.approved_amount = resolved_approved_amount
    claim.status = ExpenseClaimStatus.APPROVED
    claim.approved_by = approved_by
    claim.approved_at = timezone.now()
    claim.save(update_fields=["approved_amount", "status", "approved_by", "approved_at", "updated_at"])
    _log_accounting_event(
        event="ACCOUNTING_EMPLOYEE_EXPENSE_CLAIM_APPROVED",
        instance=claim,
        performed_by=approved_by,
        metadata={"expense_claim_id": claim.id, "claim_no": claim.claim_no},
    )
    return claim, True


@transaction.atomic
def reject_employee_expense_claim(*, expense_claim_id: int, rejection_reason: str, rejected_by=None):
    claim = EmployeeExpenseClaim.objects.select_for_update(of=("self",)).get(pk=expense_claim_id)
    if claim.status == ExpenseClaimStatus.REJECTED:
        return claim, False
    if claim.status != ExpenseClaimStatus.DRAFT:
        raise ValueError("Only draft expense claims can be rejected.")
    rejection_reason = _text(rejection_reason)
    if not rejection_reason:
        raise ValueError("Rejection reason is required.")
    claim.status = ExpenseClaimStatus.REJECTED
    claim.rejected_by = rejected_by
    claim.rejected_at = timezone.now()
    claim.rejection_reason = rejection_reason
    claim.save(update_fields=["status", "rejected_by", "rejected_at", "rejection_reason", "updated_at"])
    _log_accounting_event(
        event="ACCOUNTING_EMPLOYEE_EXPENSE_CLAIM_REJECTED",
        instance=claim,
        performed_by=rejected_by,
        metadata={"expense_claim_id": claim.id, "claim_no": claim.claim_no, "reason": rejection_reason},
    )
    return claim, True


@transaction.atomic
def post_employee_expense_claim(*, expense_claim_id: int, posted_by=None):
    claim = EmployeeExpenseClaim.objects.select_for_update(of=("self",)).select_related("employee", "expense_account").get(pk=expense_claim_id)
    if claim.status in {ExpenseClaimStatus.POSTED, ExpenseClaimStatus.PAID_PARTIAL, ExpenseClaimStatus.PAID} and claim.posted_journal_entry_id:
        return claim, False
    if claim.status != ExpenseClaimStatus.APPROVED:
        raise ValueError("Expense claim must be approved before posting.")
    if claim.approved_amount <= MONEY_ZERO:
        raise ValueError("Expense claim approved amount must be greater than zero.")

    accounts = ensure_phase3_system_accounts()
    posted_journal, _ = post_bridge_entry(
        source_instance=claim,
        purpose="EMPLOYEE_REIMBURSEMENT_ACCRUAL",
        entry_date=claim.claim_date,
        memo=f"Employee reimbursement claim {claim.claim_no}",
        voucher_type="EMPLOYEE_REIMBURSEMENT_ACCRUAL",
        source_type="EMPLOYEE_EXPENSE_CLAIM",
        source_reference=claim.claim_no,
        trace_metadata={
            "employee_id": claim.employee_id,
            "employee_code": claim.employee.employee_code,
            "approved_amount": f"{claim.approved_amount:.2f}",
        },
        lines=[
            {
                "chart_account": claim.expense_account,
                "description": claim.employee.name,
                "debit_amount": claim.approved_amount,
                "credit_amount": MONEY_ZERO,
            },
            {
                "chart_account": accounts["EMPLOYEE_REIMBURSEMENT_PAYABLE"],
                "description": claim.claim_no,
                "debit_amount": MONEY_ZERO,
                "credit_amount": claim.approved_amount,
            },
        ],
        posted_by=posted_by,
    )
    claim.posted_journal_entry = posted_journal
    claim.status = ExpenseClaimStatus.POSTED
    claim.save(update_fields=["posted_journal_entry", "status", "updated_at"])
    _log_accounting_event(
        event="ACCOUNTING_EMPLOYEE_EXPENSE_CLAIM_POSTED",
        instance=claim,
        performed_by=posted_by,
        metadata={"expense_claim_id": claim.id, "claim_no": claim.claim_no, "journal_entry_id": posted_journal.id},
    )
    return claim, True


@transaction.atomic
def post_employee_expense_claim_payment(
    *,
    expense_claim_id: int,
    payment_date,
    amount,
    finance_account_id: int,
    reference_no: str = "",
    posted_by=None,
):
    claim = EmployeeExpenseClaim.objects.select_for_update(of=("self",)).select_related("employee").prefetch_related("payments").get(pk=expense_claim_id)
    if claim.posted_journal_entry_id is None or claim.status not in {
        ExpenseClaimStatus.POSTED,
        ExpenseClaimStatus.PAID_PARTIAL,
        ExpenseClaimStatus.PAID,
    }:
        raise ValueError("Expense claim must be posted before reimbursement payment.")
    finance_account = FinanceAccount.objects.select_for_update(of=("self",)).select_related("chart_account").get(pk=finance_account_id)
    payment_amount = _money(amount)
    if payment_amount <= MONEY_ZERO:
        raise ValueError("Claim payment amount must be greater than zero.")

    paid_total = _expense_claim_payment_total(expense_claim_id=claim.id)
    outstanding = _money(claim.approved_amount - paid_total)
    if outstanding <= MONEY_ZERO:
        raise ValueError("Expense claim is already fully reimbursed.")
    if payment_amount > outstanding:
        raise ValueError("Claim payment amount cannot exceed the outstanding reimbursement balance.")

    claim_payment = EmployeeExpenseClaimPayment.objects.create(
        expense_claim=claim,
        payment_date=payment_date,
        amount=payment_amount,
        finance_account=finance_account,
        reference_no=_text(reference_no) or None,
    )

    accounts = ensure_phase3_system_accounts()
    posted_journal, _ = post_bridge_entry(
        source_instance=claim_payment,
        purpose="EMPLOYEE_REIMBURSEMENT_PAYMENT",
        entry_date=payment_date,
        memo=f"Employee reimbursement payment {claim.claim_no}",
        voucher_type="EMPLOYEE_REIMBURSEMENT_PAYMENT",
        source_type="EMPLOYEE_EXPENSE_CLAIM_PAYMENT",
        source_reference=claim_payment.reference_no or claim.claim_no,
        trace_metadata={
            "expense_claim_id": claim.id,
            "employee_id": claim.employee_id,
            "employee_code": claim.employee.employee_code,
            "amount": f"{payment_amount:.2f}",
        },
        lines=[
            {
                "chart_account": accounts["EMPLOYEE_REIMBURSEMENT_PAYABLE"],
                "description": claim.employee.name,
                "debit_amount": payment_amount,
                "credit_amount": MONEY_ZERO,
            },
            {
                "chart_account": finance_account.chart_account,
                "description": claim_payment.reference_no or claim.claim_no,
                "debit_amount": MONEY_ZERO,
                "credit_amount": payment_amount,
            },
        ],
        posted_by=posted_by,
    )
    claim_payment.posted_journal_entry = posted_journal
    claim_payment.save(update_fields=["posted_journal_entry", "updated_at"])

    paid_total = _expense_claim_payment_total(expense_claim_id=claim.id)
    claim.status = (
        ExpenseClaimStatus.PAID
        if paid_total >= claim.approved_amount
        else ExpenseClaimStatus.PAID_PARTIAL
    )
    claim.save(update_fields=["status", "updated_at"])

    _log_accounting_event(
        event="ACCOUNTING_EMPLOYEE_EXPENSE_CLAIM_PAYMENT_POSTED",
        instance=claim_payment,
        performed_by=posted_by,
        metadata={
            "expense_claim_payment_id": claim_payment.id,
            "expense_claim_id": claim.id,
            "journal_entry_id": posted_journal.id,
        },
    )
    return claim_payment


def build_attendance_calendar(*, employee_id: int, year: int, month: int) -> dict:
    start_date, end_date = _month_bounds(year, month)
    employee = EmployeeProfile.objects.get(pk=employee_id)
    rows = {
        row.attendance_date: row
        for row in EmployeeAttendance.objects.filter(
            employee_id=employee_id,
            attendance_date__range=(start_date, end_date),
        ).select_related("leave_request")
    }

    days = []
    totals = {
        "present_count": 0,
        "half_day_count": 0,
        "absent_count": 0,
        "leave_count": 0,
        "worked_hours": Decimal("0.00"),
        "overtime_hours": Decimal("0.00"),
    }
    cursor = start_date
    while cursor <= end_date:
        row = rows.get(cursor)
        status_value = row.status if row else None
        if status_value == AttendanceStatus.PRESENT:
            totals["present_count"] += 1
        elif status_value == AttendanceStatus.HALF_DAY:
            totals["half_day_count"] += 1
        elif status_value == AttendanceStatus.ABSENT:
            totals["absent_count"] += 1
        elif status_value == AttendanceStatus.LEAVE:
            totals["leave_count"] += 1
        if row:
            totals["worked_hours"] += _hours(row.worked_hours)
            totals["overtime_hours"] += _hours(row.overtime_hours)

        days.append(
            {
                "date": cursor.isoformat(),
                "status": status_value,
                "worked_hours": f"{_hours(getattr(row, 'worked_hours', MONEY_ZERO)):.2f}",
                "overtime_hours": f"{_hours(getattr(row, 'overtime_hours', MONEY_ZERO)):.2f}",
                "notes": getattr(row, "notes", ""),
                "leave_request_id": getattr(row, "leave_request_id", None),
            }
        )
        cursor += timedelta(days=1)

    return {
        "employee": {
            "id": employee.id,
            "employee_code": employee.employee_code,
            "name": employee.name,
            "department": employee.department,
        },
        "year": year,
        "month": month,
        "days": days,
        "summary": {
            "present_count": totals["present_count"],
            "half_day_count": totals["half_day_count"],
            "absent_count": totals["absent_count"],
            "leave_count": totals["leave_count"],
            "worked_hours": f"{totals['worked_hours']:.2f}",
            "overtime_hours": f"{totals['overtime_hours']:.2f}",
        },
    }


def build_staff_ledger(*, employee_id: int | None = None, branch_id: int | None = None) -> dict:
    employee_filter = Q()
    if employee_id is not None:
        employee_filter = Q(employee_id=employee_id)
    if branch_id is not None:
        employee_filter &= Q(employee__branch_id=branch_id)

    rows = []
    for salary_sheet in (
        SalarySheet.objects.filter(employee_filter, status__in=[
            SalarySheetStatus.POSTED,
            SalarySheetStatus.PAID_PARTIAL,
            SalarySheetStatus.PAID,
        ])
        .select_related("employee", "posted_journal_entry", "payroll_period")
        .order_by("year", "month", "created_at", "id")
    ):
        rows.append(
            {
                "employee_id": salary_sheet.employee_id,
                "employee_code": salary_sheet.employee.employee_code,
                "employee_name": salary_sheet.employee.name,
                "entry_date": date(salary_sheet.year, salary_sheet.month, 1).isoformat(),
                "entry_kind": "SALARY_ACCRUAL",
                "source_type": "SALARY_SHEET",
                "source_reference": f"{salary_sheet.employee.employee_code}-{salary_sheet.year}-{salary_sheet.month:02d}",
                "document_no": salary_sheet.posted_journal_entry.entry_no if salary_sheet.posted_journal_entry_id else None,
                "debit_amount": "0.00",
                "credit_amount": f"{salary_sheet.net_amount:.2f}",
                "notes": salary_sheet.payroll_period.code if salary_sheet.payroll_period_id else "",
                "_sort_key": (date(salary_sheet.year, salary_sheet.month, 1), salary_sheet.created_at, f"SAL-{salary_sheet.id}"),
            }
        )
    salary_payment_queryset = (
        SalaryPayment.objects.filter(salary_sheet__employee_id=employee_id) if employee_id is not None else SalaryPayment.objects.all()
    )
    if branch_id is not None:
        salary_payment_queryset = salary_payment_queryset.filter(branch_id=branch_id)
    for salary_payment in salary_payment_queryset.select_related("salary_sheet", "salary_sheet__employee", "posted_journal_entry").order_by("payment_date", "created_at", "id"):
        rows.append(
            {
                "employee_id": salary_payment.salary_sheet.employee_id,
                "employee_code": salary_payment.salary_sheet.employee.employee_code,
                "employee_name": salary_payment.salary_sheet.employee.name,
                "entry_date": salary_payment.payment_date.isoformat(),
                "entry_kind": "SALARY_PAYMENT",
                "source_type": "SALARY_PAYMENT",
                "source_reference": salary_payment.reference_no or f"SALPAY-{salary_payment.id}",
                "document_no": salary_payment.posted_journal_entry.entry_no if salary_payment.posted_journal_entry_id else None,
                "debit_amount": f"{salary_payment.amount:.2f}",
                "credit_amount": "0.00",
                "notes": "",
                "_sort_key": (salary_payment.payment_date, salary_payment.created_at, f"SALPAY-{salary_payment.id}"),
            }
        )

    for claim in (
        EmployeeExpenseClaim.objects.filter(employee_filter, status__in=[
            ExpenseClaimStatus.POSTED,
            ExpenseClaimStatus.PAID_PARTIAL,
            ExpenseClaimStatus.PAID,
        ])
        .select_related("employee", "posted_journal_entry", "expense_account")
        .order_by("expense_date", "created_at", "id")
    ):
        rows.append(
            {
                "employee_id": claim.employee_id,
                "employee_code": claim.employee.employee_code,
                "employee_name": claim.employee.name,
                "entry_date": claim.claim_date.isoformat(),
                "entry_kind": "REIMBURSEMENT_ACCRUAL",
                "source_type": "EMPLOYEE_EXPENSE_CLAIM",
                "source_reference": claim.claim_no,
                "document_no": claim.posted_journal_entry.entry_no if claim.posted_journal_entry_id else None,
                "debit_amount": "0.00",
                "credit_amount": f"{claim.approved_amount:.2f}",
                "notes": claim.category or claim.expense_account.name,
                "_sort_key": (claim.claim_date, claim.created_at, f"CLAIM-{claim.id}"),
            }
        )

    claim_payment_queryset = (
        EmployeeExpenseClaimPayment.objects.filter(expense_claim__employee_id=employee_id)
        if employee_id is not None
        else EmployeeExpenseClaimPayment.objects.all()
    )
    if branch_id is not None:
        claim_payment_queryset = claim_payment_queryset.filter(branch_id=branch_id)
    for claim_payment in claim_payment_queryset.select_related(
        "expense_claim",
        "expense_claim__employee",
        "posted_journal_entry",
    ).order_by("payment_date", "created_at", "id"):
        rows.append(
            {
                "employee_id": claim_payment.expense_claim.employee_id,
                "employee_code": claim_payment.expense_claim.employee.employee_code,
                "employee_name": claim_payment.expense_claim.employee.name,
                "entry_date": claim_payment.payment_date.isoformat(),
                "entry_kind": "REIMBURSEMENT_PAYMENT",
                "source_type": "EMPLOYEE_EXPENSE_CLAIM_PAYMENT",
                "source_reference": claim_payment.reference_no or claim_payment.expense_claim.claim_no,
                "document_no": claim_payment.posted_journal_entry.entry_no if claim_payment.posted_journal_entry_id else None,
                "debit_amount": f"{claim_payment.amount:.2f}",
                "credit_amount": "0.00",
                "notes": "",
                "_sort_key": (claim_payment.payment_date, claim_payment.created_at, f"CLPAY-{claim_payment.id}"),
            }
        )

    rows.sort(key=lambda row: row["_sort_key"])

    balance_by_employee: dict[int, Decimal] = {}
    normalized_rows = []
    for row in rows:
        employee_balance = balance_by_employee.setdefault(row["employee_id"], MONEY_ZERO)
        employee_balance = _money(employee_balance + _money(row["credit_amount"]) - _money(row["debit_amount"]))
        balance_by_employee[row["employee_id"]] = employee_balance
        normalized_rows.append(
            {
                key: value
                for key, value in row.items()
                if key != "_sort_key"
            }
            | {
                "running_balance": f"{employee_balance:.2f}",
                "balance_side": "PAYABLE" if employee_balance >= MONEY_ZERO else "RECEIVABLE",
            }
        )

    employee_summaries = []
    employee_map = EmployeeProfile.objects.in_bulk(balance_by_employee.keys())
    for employee_pk, balance in sorted(balance_by_employee.items()):
        employee = employee_map.get(employee_pk)
        if employee is None:
            continue
        employee_summaries.append(
            {
                "employee_id": employee.id,
                "employee_code": employee.employee_code,
                "employee_name": employee.name,
                "closing_balance": f"{balance:.2f}",
                "balance_side": "PAYABLE" if balance >= MONEY_ZERO else "RECEIVABLE",
            }
        )

    return {
        "employee_id": employee_id,
        "rows": normalized_rows,
        "employees": employee_summaries,
    }


def _optional_decimal(raw_value, *, quantizer: Decimal, field_label: str) -> Decimal | None:
    if raw_value in (None, ""):
        return None
    try:
        parsed = Decimal(str(raw_value)).quantize(quantizer)
    except Exception as exc:
        raise ValueError(f"Invalid numeric value for {field_label}.") from exc
    if parsed < Decimal("0"):
        raise ValueError(f"{field_label} cannot be negative.")
    return parsed


def build_employee_attendance_leave_summary(
    *,
    employee: EmployeeProfile,
    start_date: date,
    end_date: date,
    as_of: date | None = None,
) -> dict:
    """Summarize attendance, weekly offs, applied/approved/half-day leaves over a date range."""
    if end_date < start_date:
        raise ValueError("end_date must be on or after start_date.")

    today = as_of or timezone.localdate()
    effective_start = max(start_date, employee.salary_effective_from or employee.joining_date)
    weekly_off_name = _text(employee.weekly_off).upper()
    weekly_off_idx = WEEKDAY_NAMES.index(weekly_off_name) if weekly_off_name in WEEKDAY_NAMES else None

    attendance_rows = list(
        EmployeeAttendance.objects.filter(
            employee=employee,
            attendance_date__range=(start_date, end_date),
        )
        .select_related("leave_request", "leave_request__leave_type")
        .order_by("attendance_date", "id")
    )
    attendance_by_date = {row.attendance_date: row for row in attendance_rows}

    leave_requests = list(
        LeaveRequest.objects.filter(
            employee=employee,
            start_date__lte=end_date,
            end_date__gte=start_date,
        )
        .exclude(status__in=[LeaveRequestStatus.CANCELLED, LeaveRequestStatus.REJECTED])
        .select_related("leave_type")
        .order_by("start_date", "id")
    )

    approved_leave_by_date: dict[date, LeaveRequest] = {}
    pending_leave_by_date: dict[date, LeaveRequest] = {}
    paid_leave_days_approved = Decimal("0.0")
    unpaid_leave_days_approved = Decimal("0.0")
    pending_leave_count = 0
    pending_leave_days = Decimal("0.0")
    half_day_leaves_applied_count = 0
    half_day_leaves_approved_count = 0
    half_day_leaves_total_count = 0

    serialized_leaves: list[dict] = []
    for lr in leave_requests:
        overlap_start = max(lr.start_date, start_date)
        overlap_end = min(lr.end_date, end_date)
        overlap_span = Decimal((overlap_end - overlap_start).days + 1)
        full_span = Decimal((lr.end_date - lr.start_date).days + 1)
        ratio = overlap_span / full_span if full_span > Decimal("0.0") else Decimal("0.0")
        effective_leave_days = _days(Decimal(lr.day_count) * ratio)
        is_half_day = Decimal(lr.day_count) == Decimal("0.5")

        cur = overlap_start
        while cur <= overlap_end:
            if lr.status == LeaveRequestStatus.APPROVED:
                approved_leave_by_date[cur] = lr
            elif lr.status == LeaveRequestStatus.DRAFT:
                pending_leave_by_date[cur] = lr
            cur += timedelta(days=1)

        if lr.status == LeaveRequestStatus.APPROVED:
            if lr.leave_type.is_paid:
                paid_leave_days_approved += effective_leave_days
            else:
                unpaid_leave_days_approved += effective_leave_days
            if is_half_day:
                half_day_leaves_approved_count += 1
        elif lr.status == LeaveRequestStatus.DRAFT:
            pending_leave_count += 1
            pending_leave_days += effective_leave_days
            if is_half_day:
                half_day_leaves_applied_count += 1
        if is_half_day:
            half_day_leaves_total_count += 1

        serialized_leaves.append(
            {
                "id": lr.id,
                "request_no": lr.request_no,
                "leave_type_id": lr.leave_type_id,
                "leave_type_name": lr.leave_type.name,
                "leave_type_code": lr.leave_type.code,
                "is_paid": lr.leave_type.is_paid,
                "start_date": lr.start_date.isoformat(),
                "end_date": lr.end_date.isoformat(),
                "day_count": f"{_days(lr.day_count):.1f}",
                "effective_days_in_cycle": f"{effective_leave_days:.1f}",
                "is_half_day": is_half_day,
                "status": lr.status,
                "reason": lr.reason,
            }
        )

    present_days = 0
    half_day_count = 0
    half_day_with_paid_leave = 0
    half_day_with_unpaid_leave = 0
    half_day_without_leave = 0
    absent_days = 0
    absent_uncovered_days = 0
    leave_days = 0
    weekly_off_days = 0
    unmarked_working_days = 0
    manual_leave_without_request_days = 0
    worked_hours_total = Decimal("0.00")
    overtime_hours_total = Decimal("0.00")
    daily_rows: list[dict] = []

    cursor = start_date
    while cursor <= end_date:
        row = attendance_by_date.get(cursor)
        approved_lr = (
            row.leave_request
            if (row and row.leave_request_id and row.leave_request.status == LeaveRequestStatus.APPROVED)
            else None
        ) or approved_leave_by_date.get(cursor)
        pending_lr = pending_leave_by_date.get(cursor)
        is_weekly_off = weekly_off_idx is not None and cursor.weekday() == weekly_off_idx
        within_elapsed = effective_start <= cursor <= min(end_date, today)

        if row is not None:
            worked_hours_total += _hours(row.worked_hours)
            overtime_hours_total += _hours(row.overtime_hours)
            if row.status == AttendanceStatus.PRESENT:
                present_days += 1
            elif row.status == AttendanceStatus.HALF_DAY:
                half_day_count += 1
                if approved_lr is not None:
                    if approved_lr.leave_type.is_paid:
                        half_day_with_paid_leave += 1
                    else:
                        half_day_with_unpaid_leave += 1
                else:
                    half_day_without_leave += 1
            elif row.status == AttendanceStatus.ABSENT:
                absent_days += 1
                if approved_lr is None:
                    absent_uncovered_days += 1
            elif row.status == AttendanceStatus.LEAVE:
                leave_days += 1
                if approved_lr is None:
                    manual_leave_without_request_days += 1
        else:
            if is_weekly_off and cursor >= effective_start:
                weekly_off_days += 1
            elif within_elapsed and approved_lr is None:
                unmarked_working_days += 1

        leave_info = approved_lr or pending_lr
        daily_rows.append(
            {
                "date": cursor.isoformat(),
                "weekday": WEEKDAY_NAMES[cursor.weekday()],
                "is_weekly_off": is_weekly_off,
                "is_future": cursor > today,
                "attendance_id": row.id if row else None,
                "status": row.status if row else None,
                "worked_hours": f"{_hours(row.worked_hours):.2f}" if row else "0.00",
                "overtime_hours": f"{_hours(row.overtime_hours):.2f}" if row else "0.00",
                "notes": row.notes if row else "",
                "leave_request_id": leave_info.id if leave_info else None,
                "leave_request_no": leave_info.request_no if leave_info else None,
                "leave_request_status": leave_info.status if leave_info else None,
                "leave_type_name": leave_info.leave_type.name if leave_info else None,
                "leave_is_paid": leave_info.leave_type.is_paid if leave_info else None,
                "leave_day_count": f"{_days(leave_info.day_count):.1f}" if leave_info else None,
                "is_half_day_leave": bool(leave_info and Decimal(leave_info.day_count) == Decimal("0.5")),
            }
        )
        cursor += timedelta(days=1)

    deductible_unpaid_leave_days = _days(unpaid_leave_days_approved)
    deductible_absence_days = _days(Decimal(absent_uncovered_days) + Decimal("0.5") * Decimal(half_day_without_leave))
    effective_present_days = _days(Decimal(present_days) + Decimal("0.5") * Decimal(half_day_count))

    return {
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "period_days": (end_date - start_date).days + 1,
        "attendance_tracked": is_attendance_tracked_employee(employee),
        "present_days": present_days,
        "half_day_count": half_day_count,
        "half_day_with_paid_leave": half_day_with_paid_leave,
        "half_day_with_unpaid_leave": half_day_with_unpaid_leave,
        "half_day_without_leave": half_day_without_leave,
        "absent_days": absent_days,
        "absent_uncovered_days": absent_uncovered_days,
        "leave_days": leave_days,
        "weekly_off_days": weekly_off_days,
        "unmarked_working_days": unmarked_working_days,
        "manual_leave_without_request_days": manual_leave_without_request_days,
        "paid_leave_days_approved": f"{_days(paid_leave_days_approved):.1f}",
        "unpaid_leave_days_approved": f"{deductible_unpaid_leave_days:.1f}",
        "pending_leave_count": pending_leave_count,
        "pending_leave_days": f"{_days(pending_leave_days):.1f}",
        "half_day_leaves_applied_count": half_day_leaves_applied_count,
        "half_day_leaves_approved_count": half_day_leaves_approved_count,
        "half_day_leaves_total_count": half_day_leaves_total_count,
        "effective_present_days": f"{effective_present_days:.1f}",
        "deductible_absence_days": f"{deductible_absence_days:.1f}",
        "worked_hours_total": f"{_hours(worked_hours_total):.2f}",
        "overtime_hours_total": f"{_hours(overtime_hours_total):.2f}",
        "leave_requests": serialized_leaves,
        "daily_rows": daily_rows,
    }


def calculate_payslip_preview_lines(
    *,
    employee: EmployeeProfile,
    date_from: date,
    date_to: date,
    source_label: str = "",
    manual_override: dict | None = None,
    as_of: date | None = None,
) -> dict:
    """Calculate payroll earning/deduction lines for an employee and cycle window."""
    if date_to < date_from:
        raise ValueError("date_to must be on or after date_from.")

    override = manual_override or {}
    period_days = Decimal((date_to - date_from).days + 1)
    ref_label = source_label or f"{date_from.isoformat()}..{date_to.isoformat()}"
    att_summary = build_employee_attendance_leave_summary(
        employee=employee,
        start_date=date_from,
        end_date=date_to,
        as_of=as_of,
    )

    calc_base_salary = _money(employee.base_salary)
    override_base = _optional_decimal(
        override.get("override_base_salary"),
        quantizer=Decimal("0.01"),
        field_label="Base salary override",
    )
    used_base_salary = override_base if override_base is not None else calc_base_salary

    lines: list[dict] = []
    override_changes: list[dict] = []
    if override_base is not None and override_base != calc_base_salary:
        override_changes.append(
            {"field": "base_salary", "calculated": f"{calc_base_salary:.2f}", "applied": f"{used_base_salary:.2f}"}
        )

    if used_base_salary > MONEY_ZERO:
        lines.append(
            {
                "component_name": "Base Salary",
                "component_type": CompensationComponentType.EARNING,
                "source_type": SalaryLineSourceType.BASE_SALARY,
                "source_reference": employee.employee_code,
                "quantity": Decimal("1.00"),
                "rate": used_base_salary,
                "amount": used_base_salary,
                "sort_order": 1,
                "notes": f"Manual base override for {ref_label}." if override_base is not None and override_base != calc_base_salary else "",
            }
        )

    for index, component in enumerate(
        employee.compensation_components.filter(is_active=True).order_by("sort_order", "id"),
        start=2,
    ):
        lines.append(
            {
                "component_name": component.component_name,
                "component_type": component.component_type,
                "source_type": SalaryLineSourceType.COMPONENT,
                "source_reference": str(component.id),
                "quantity": Decimal("1.00"),
                "rate": _money(component.amount),
                "amount": _money(component.amount),
                "sort_order": index,
                "notes": component.notes,
            }
        )

    calc_overtime_hours = _hours(att_summary["overtime_hours_total"])
    override_ot = _optional_decimal(
        override.get("override_overtime_hours"),
        quantizer=Decimal("0.01"),
        field_label="Overtime hours override",
    )
    used_overtime_hours = override_ot if override_ot is not None else calc_overtime_hours
    if override_ot is not None and override_ot != calc_overtime_hours:
        override_changes.append(
            {"field": "overtime_hours", "calculated": f"{calc_overtime_hours:.2f}", "applied": f"{used_overtime_hours:.2f}"}
        )

    default_ot_rate = MONEY_ZERO
    if used_base_salary > MONEY_ZERO and (employee.standard_daily_hours or MONEY_ZERO) > MONEY_ZERO:
        default_ot_rate = _money(used_base_salary / period_days / Decimal(employee.standard_daily_hours))
    overtime_rate = _money(employee.overtime_rate_per_hour or default_ot_rate)
    overtime_amount = _money(used_overtime_hours * overtime_rate)
    if overtime_amount > MONEY_ZERO:
        lines.append(
            {
                "component_name": "Overtime",
                "component_type": CompensationComponentType.EARNING,
                "source_type": SalaryLineSourceType.OVERTIME,
                "source_reference": ref_label,
                "quantity": used_overtime_hours,
                "rate": overtime_rate,
                "amount": overtime_amount,
                "sort_order": len(lines) + 1,
                "notes": f"Approved overtime through attendance in {ref_label}",
            }
        )

    daily_rate = _money(used_base_salary / period_days) if used_base_salary > MONEY_ZERO else MONEY_ZERO

    calc_unpaid_days = _days(att_summary["unpaid_leave_days_approved"])
    override_unpaid = _optional_decimal(
        override.get("override_unpaid_leave_days"),
        quantizer=Decimal("0.1"),
        field_label="Unpaid leave days override",
    )
    used_unpaid_days = override_unpaid if override_unpaid is not None else calc_unpaid_days
    if override_unpaid is not None and override_unpaid != calc_unpaid_days:
        override_changes.append(
            {"field": "unpaid_leave_days", "calculated": f"{calc_unpaid_days:.1f}", "applied": f"{used_unpaid_days:.1f}"}
        )
    if used_unpaid_days > Decimal("0.0") and daily_rate > MONEY_ZERO:
        unpaid_deduction_amount = _money(used_unpaid_days * daily_rate)
        if unpaid_deduction_amount > MONEY_ZERO:
            lines.append(
                {
                    "component_name": "Unpaid Leave Deduction",
                    "component_type": CompensationComponentType.DEDUCTION,
                    "source_type": SalaryLineSourceType.LEAVE_DEDUCTION,
                    "source_reference": ref_label,
                    "quantity": used_unpaid_days,
                    "rate": daily_rate,
                    "amount": unpaid_deduction_amount,
                    "sort_order": len(lines) + 1,
                    "notes": "Derived from approved unpaid leave requests (including half-day) in the payroll period.",
                }
            )

    calc_absence_days = (
        _days(att_summary["deductible_absence_days"])
        if is_attendance_tracked_employee(employee)
        else Decimal("0.0")
    )
    waive_absence = bool(override.get("waive_absence_deduction"))
    override_absent = _optional_decimal(
        override.get("override_absent_days"),
        quantizer=Decimal("0.1"),
        field_label="Absence days override",
    )
    if waive_absence:
        used_absence_days = Decimal("0.0")
    elif override_absent is not None:
        used_absence_days = override_absent
    else:
        used_absence_days = calc_absence_days
    if used_absence_days != calc_absence_days:
        override_changes.append(
            {"field": "absence_days", "calculated": f"{calc_absence_days:.1f}", "applied": f"{used_absence_days:.1f}"}
        )
    if used_absence_days > Decimal("0.0") and daily_rate > MONEY_ZERO:
        absence_deduction_amount = _money(used_absence_days * daily_rate)
        if absence_deduction_amount > MONEY_ZERO:
            lines.append(
                {
                    "component_name": "Absence / Uncovered Half-Day Deduction",
                    "component_type": CompensationComponentType.DEDUCTION,
                    "source_type": SalaryLineSourceType.LEAVE_DEDUCTION,
                    "source_reference": ref_label,
                    "quantity": used_absence_days,
                    "rate": daily_rate,
                    "amount": absence_deduction_amount,
                    "sort_order": len(lines) + 1,
                    "notes": (
                        f"Uncovered ABSENT ({att_summary['absent_uncovered_days']}d) and uncovered HALF_DAY "
                        f"({att_summary['half_day_without_leave']}x0.5d) in {ref_label}."
                    ),
                }
            )

    try:
        from manufacturing.models import ProductionLaborLine

        labor_lines = ProductionLaborLine.objects.filter(
            employee=employee,
            is_posted=True,
            is_paid=False,
            salary_sheet__isnull=True,
            posted_at__date__range=(date_from, date_to),
        )
        labor_amount = sum((_money(line.wage_amount) for line in labor_lines), Decimal("0.00"))
        if labor_amount > MONEY_ZERO:
            lines.append(
                {
                    "component_name": "Production Wages",
                    "component_type": CompensationComponentType.EARNING,
                    "source_type": SalaryLineSourceType.PRODUCTION_WAGE,
                    "source_reference": ref_label,
                    "quantity": Decimal("1.00"),
                    "rate": labor_amount,
                    "amount": labor_amount,
                    "sort_order": len(lines) + 1,
                    "notes": f"Derived from {labor_lines.count()} posted manufacturing labor records in {ref_label}",
                }
            )
    except LookupError:
        pass

    # Option C hybrid payout: pull UNPAID maintenance/workshop per-piece labour lines
    # that were NOT already paid directly via Cash/UPI on the job.
    try:
        from service_desk.models import MaintenanceOrderLaborLine

        maint_labor_qs = MaintenanceOrderLaborLine.objects.filter(
            employee=employee,
            is_paid=False,
            salary_sheet__isnull=True,
        ).filter(
            Q(work_completed_date__range=(date_from, date_to))
            | Q(work_completed_date__isnull=True, created_at__date__range=(date_from, date_to))
        )
        maint_labor_lines = list(maint_labor_qs)
        maint_labor_amount = sum((_money(ml.wage_amount) for ml in maint_labor_lines), Decimal("0.00"))
        if maint_labor_amount > MONEY_ZERO:
            lines.append(
                {
                    "component_name": "Workshop / Fitting & Polish Wages",
                    "component_type": CompensationComponentType.EARNING,
                    "source_type": SalaryLineSourceType.MAINTENANCE_WAGE,
                    "source_reference": ref_label,
                    "quantity": Decimal("1.00"),
                    "rate": maint_labor_amount,
                    "amount": maint_labor_amount,
                    "sort_order": len(lines) + 1,
                    "notes": f"Derived from {len(maint_labor_lines)} unpaid workshop/maintenance job lines in {ref_label}",
                }
            )
    except (LookupError, ImportError):
        pass

    bonus_amount = _optional_decimal(
        override.get("bonus_amount"),
        quantizer=Decimal("0.01"),
        field_label="Manual addition amount",
    ) or MONEY_ZERO
    if bonus_amount > MONEY_ZERO:
        bonus_label = _text(override.get("bonus_label")) or "Manual Addition / Bonus"
        override_changes.append(
            {"field": "manual_addition", "calculated": "0.00", "applied": f"{bonus_amount:.2f}", "label": bonus_label}
        )
        lines.append(
            {
                "component_name": bonus_label,
                "component_type": CompensationComponentType.EARNING,
                "source_type": SalaryLineSourceType.MANUAL,
                "source_reference": ref_label,
                "quantity": Decimal("1.00"),
                "rate": bonus_amount,
                "amount": bonus_amount,
                "sort_order": len(lines) + 1,
                "notes": _text(override.get("override_reason")) or "Manual payroll adjustment",
            }
        )

    extra_deduction_amount = _optional_decimal(
        override.get("extra_deduction_amount"),
        quantizer=Decimal("0.01"),
        field_label="Manual deduction amount",
    ) or MONEY_ZERO
    if extra_deduction_amount > MONEY_ZERO:
        extra_deduction_label = _text(override.get("extra_deduction_label")) or "Manual Deduction / Adjustment"
        override_changes.append(
            {
                "field": "manual_deduction",
                "calculated": "0.00",
                "applied": f"{extra_deduction_amount:.2f}",
                "label": extra_deduction_label,
            }
        )
        lines.append(
            {
                "component_name": extra_deduction_label,
                "component_type": CompensationComponentType.DEDUCTION,
                "source_type": SalaryLineSourceType.MANUAL,
                "source_reference": ref_label,
                "quantity": Decimal("1.00"),
                "rate": extra_deduction_amount,
                "amount": extra_deduction_amount,
                "sort_order": len(lines) + 1,
                "notes": _text(override.get("override_reason")) or "Manual payroll adjustment",
            }
        )

    from accounting.services.staff_advance_service import total_outstanding_staff_advance

    outstanding_advance = total_outstanding_staff_advance(employee_id=employee.id)
    calc_advance_deduction = MONEY_ZERO
    used_advance_deduction = MONEY_ZERO
    override_adv = _optional_decimal(
        override.get("override_advance_recovery"),
        quantizer=Decimal("0.01"),
        field_label="Advance recovery override",
    )
    if outstanding_advance > MONEY_ZERO or (override_adv is not None and override_adv > MONEY_ZERO):
        earnings_so_far = sum(
            (_money(line["amount"]) for line in lines if line["component_type"] == CompensationComponentType.EARNING),
            MONEY_ZERO,
        )
        deductions_so_far = sum(
            (_money(line["amount"]) for line in lines if line["component_type"] == CompensationComponentType.DEDUCTION),
            MONEY_ZERO,
        )
        available_for_recovery = max(MONEY_ZERO, _money(earnings_so_far - deductions_so_far))
        calc_advance_deduction = min(outstanding_advance, available_for_recovery) if available_for_recovery > MONEY_ZERO else MONEY_ZERO
        if override_adv is not None:
            if override_adv > outstanding_advance:
                raise ValueError(
                    f"Advance recovery override ({override_adv:.2f}) exceeds outstanding advance ({outstanding_advance:.2f})."
                )
            if override_adv > available_for_recovery:
                raise ValueError(
                    f"Advance recovery override ({override_adv:.2f}) exceeds available net pay ({available_for_recovery:.2f})."
                )
            used_advance_deduction = override_adv
        else:
            used_advance_deduction = calc_advance_deduction

        if override_adv is not None and override_adv != calc_advance_deduction:
            override_changes.append(
                {
                    "field": "advance_recovery",
                    "calculated": f"{calc_advance_deduction:.2f}",
                    "applied": f"{used_advance_deduction:.2f}",
                }
            )
        if used_advance_deduction > MONEY_ZERO:
            lines.append(
                {
                    "component_name": "Staff Advance Recovery",
                    "component_type": CompensationComponentType.DEDUCTION,
                    "source_type": SalaryLineSourceType.STAFF_ADVANCE_DEDUCTION,
                    "source_reference": ref_label,
                    "quantity": Decimal("1.00"),
                    "rate": used_advance_deduction,
                    "amount": used_advance_deduction,
                    "sort_order": len(lines) + 1,
                    "notes": (
                        f"Outstanding advance {outstanding_advance:.2f}; recovering "
                        f"{used_advance_deduction:.2f} this period, capped to available net pay."
                    ),
                }
            )

    gross_amount = sum(
        (_money(line["amount"]) for line in lines if line["component_type"] == CompensationComponentType.EARNING),
        MONEY_ZERO,
    )
    deductions_amount = sum(
        (_money(line["amount"]) for line in lines if line["component_type"] == CompensationComponentType.DEDUCTION),
        MONEY_ZERO,
    )
    net_amount = _money(gross_amount - deductions_amount)

    serialized_lines = [
        {
            "component_name": line["component_name"],
            "component_type": line["component_type"],
            "source_type": line["source_type"],
            "source_reference": line["source_reference"],
            "quantity": str(line["quantity"]),
            "rate": f"{_money(line['rate']):.2f}",
            "amount": f"{_money(line['amount']):.2f}",
            "sort_order": line["sort_order"],
            "notes": line["notes"],
        }
        for line in lines
    ]

    return {
        "lines": lines,
        "serialized_lines": serialized_lines,
        "summary": att_summary,
        "manual_override_applied": bool(override_changes),
        "override_changes": override_changes,
        "calculation": {
            "period_days": int(period_days),
            "daily_rate": f"{daily_rate:.2f}",
            "overtime_rate": f"{overtime_rate:.2f}",
            "outstanding_advance": f"{outstanding_advance:.2f}",
            "gross_amount": f"{gross_amount:.2f}",
            "deductions_amount": f"{deductions_amount:.2f}",
            "net_amount": f"{net_amount:.2f}",
            "has_negative_net": net_amount < MONEY_ZERO,
            "calculated_values": {
                "base_salary": f"{calc_base_salary:.2f}",
                "overtime_hours": f"{calc_overtime_hours:.2f}",
                "unpaid_leave_days": f"{calc_unpaid_days:.1f}",
                "absence_days": f"{calc_absence_days:.1f}",
                "advance_recovery": f"{calc_advance_deduction:.2f}",
            },
            "applied_values": {
                "base_salary": f"{used_base_salary:.2f}",
                "overtime_hours": f"{used_overtime_hours:.2f}",
                "unpaid_leave_days": f"{used_unpaid_days:.1f}",
                "absence_days": f"{used_absence_days:.1f}",
                "advance_recovery": f"{used_advance_deduction:.2f}",
                "bonus_amount": f"{bonus_amount:.2f}",
                "extra_deduction_amount": f"{extra_deduction_amount:.2f}",
            },
        },
    }


def _resolve_cycle_window(
    *,
    employee: EmployeeProfile,
    year: int | None = None,
    month: int | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    as_of: date | None = None,
) -> tuple[dict, int, int, date, date]:
    cycle = resolve_employee_payslip_cycle(employee, as_of=as_of)
    pay_day = _clamped_pay_day(employee)
    if year is not None and month is not None:
        cs, ce, _ = cycle_dates_for_period(year, month, pay_day)
        eff_year, eff_month = int(year), int(month)
    else:
        eff_year = int(cycle["target_year"])
        eff_month = int(cycle["target_month"])
        cs = date.fromisoformat(cycle["cycle_start_date"])
        ce = date.fromisoformat(cycle["cycle_end_date"])
    eff_from = date_from or cs
    eff_to = date_to or ce
    return cycle, eff_year, eff_month, eff_from, eff_to


def build_monthly_attendance_sheet_detail(
    *,
    employee: EmployeeProfile,
    year: int | None = None,
    month: int | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    manual_override: dict | None = None,
    as_of: date | None = None,
) -> dict:
    from subscriptions.models import AuditLog

    cycle, eff_year, eff_month, eff_from, eff_to = _resolve_cycle_window(
        employee=employee,
        year=year,
        month=month,
        date_from=date_from,
        date_to=date_to,
        as_of=as_of,
    )
    preview = calculate_payslip_preview_lines(
        employee=employee,
        date_from=eff_from,
        date_to=eff_to,
        source_label=_period_code(eff_year, eff_month),
        manual_override=manual_override,
        as_of=as_of,
    )
    existing_sheet = (
        SalarySheet.objects.filter(employee=employee, year=eff_year, month=eff_month)
        .select_related("payroll_period")
        .first()
    )
    confirmation_audit = None
    if existing_sheet is not None:
        audit_row = (
            AuditLog.objects.filter(
                model_name="SalarySheet",
                object_id=existing_sheet.id,
                metadata__event="ACCOUNTING_SALARY_SHEET_CONFIRMED",
            )
            .select_related("performed_by")
            .order_by("-created_at", "-id")
            .first()
        )
        if audit_row is not None:
            confirmation_audit = {
                "confirmed_at": audit_row.created_at.isoformat(),
                "confirmed_by": (
                    getattr(audit_row.performed_by, "username", None)
                    or getattr(audit_row.performed_by, "phone", None)
                    or None
                ),
                "metadata": audit_row.metadata,
            }

    return {
        "employee": {
            "id": employee.id,
            "employee_code": employee.employee_code,
            "name": employee.name,
            "phone": employee.phone,
            "department": employee.department,
            "designation": employee.designation,
            "employment_type": employee.employment_type,
            "branch_id": employee.branch_id,
            "branch_name": employee.branch.name if employee.branch_id else None,
            "salary_pay_day": _clamped_pay_day(employee),
            "weekly_off": employee.weekly_off or "",
            "base_salary": f"{_money(employee.base_salary):.2f}",
            "standard_daily_hours": f"{_hours(employee.standard_daily_hours):.2f}",
            "overtime_rate_per_hour": f"{_money(employee.overtime_rate_per_hour):.2f}" if employee.overtime_rate_per_hour is not None else None,
        },
        "cycle": cycle,
        "period": {
            "year": eff_year,
            "month": eff_month,
            "code": _period_code(eff_year, eff_month),
            "date_from": eff_from.isoformat(),
            "date_to": eff_to.isoformat(),
            "period_days": preview["calculation"]["period_days"],
        },
        "attendance_summary": preview["summary"],
        "leave_balance": leave_balance_rows(employee=employee, year=eff_year),
        "calculation": preview["calculation"],
        "lines": preview["serialized_lines"],
        "manual_override_applied": preview["manual_override_applied"],
        "override_changes": preview["override_changes"],
        "existing_salary_sheet": (
            {
                "id": existing_sheet.id,
                "year": existing_sheet.year,
                "month": existing_sheet.month,
                "status": existing_sheet.status,
                "gross_amount": f"{_money(existing_sheet.gross_amount):.2f}",
                "deductions_amount": f"{_money(existing_sheet.deductions_amount):.2f}",
                "net_amount": f"{_money(existing_sheet.net_amount):.2f}",
                "updated_at": existing_sheet.updated_at.isoformat(),
                "confirmation_audit": confirmation_audit,
            }
            if existing_sheet is not None
            else None
        ),
    }


@transaction.atomic
def confirm_and_generate_salary_sheet(
    *,
    employee: EmployeeProfile,
    year: int | None = None,
    month: int | None = None,
    attendance_from: date | None = None,
    attendance_to: date | None = None,
    confirm: bool = False,
    manual_override: dict | None = None,
    confirmation_note: str = "",
    require_attendance_tracked: bool = True,
    performed_by=None,
) -> tuple[SalarySheet, dict]:
    """Verify, apply optional audited manual overrides, and confirm a DRAFT SalarySheet."""
    if not confirm:
        raise ValueError("Explicit confirmation (confirm=True) is required before generating the salary sheet.")
    if require_attendance_tracked:
        assert_attendance_tracked_employee(employee)

    cycle, eff_year, eff_month, eff_from, eff_to = _resolve_cycle_window(
        employee=employee,
        year=year,
        month=month,
        date_from=attendance_from,
        date_to=attendance_to,
    )
    existing_sheet = (
        SalarySheet.objects.select_for_update(of=("self",))
        .filter(employee=employee, year=eff_year, month=eff_month)
        .first()
    )
    if existing_sheet is not None and existing_sheet.status != SalarySheetStatus.DRAFT:
        raise ValueError(
            f"Salary sheet for {eff_year}-{eff_month:02d} is already {existing_sheet.status} and cannot be overwritten."
        )

    preview = calculate_payslip_preview_lines(
        employee=employee,
        date_from=eff_from,
        date_to=eff_to,
        source_label=_period_code(eff_year, eff_month),
        manual_override=manual_override,
    )
    if preview["calculation"]["has_negative_net"]:
        raise ValueError("Salary deductions cannot exceed total earnings.")

    override_reason = _text((manual_override or {}).get("override_reason")) or _text(confirmation_note)
    if preview["manual_override_applied"] and not override_reason:
        raise ValueError("An override reason is required when manually overriding calculated payslip values.")

    payroll_period = get_or_create_payroll_period(year=eff_year, month=eff_month)
    salary_sheet = upsert_salary_sheet_draft(
        salary_sheet_id=existing_sheet.id if existing_sheet else None,
        payload={
            "employee": employee,
            "payroll_period": payroll_period,
            "year": eff_year,
            "month": eff_month,
            "lines": preview["lines"],
        },
        performed_by=performed_by,
    )

    _log_accounting_event(
        event="ACCOUNTING_SALARY_SHEET_CONFIRMED",
        instance=salary_sheet,
        performed_by=performed_by,
        metadata={
            "salary_sheet_id": salary_sheet.id,
            "employee_id": employee.id,
            "employee_code": employee.employee_code,
            "year": eff_year,
            "month": eff_month,
            "attendance_from": eff_from.isoformat(),
            "attendance_to": eff_to.isoformat(),
            "cycle": cycle,
            "manual_override_applied": preview["manual_override_applied"],
            "override_changes": preview["override_changes"],
            "override_reason": override_reason,
            "confirmation_note": _text(confirmation_note),
            "attendance_summary": {
                "present_days": preview["summary"]["present_days"],
                "half_day_count": preview["summary"]["half_day_count"],
                "absent_days": preview["summary"]["absent_days"],
                "leave_days": preview["summary"]["leave_days"],
                "unmarked_working_days": preview["summary"]["unmarked_working_days"],
                "unpaid_leave_days_approved": preview["summary"]["unpaid_leave_days_approved"],
                "deductible_absence_days": preview["summary"]["deductible_absence_days"],
                "overtime_hours_total": preview["summary"]["overtime_hours_total"],
            },
            "gross_amount": preview["calculation"]["gross_amount"],
            "deductions_amount": preview["calculation"]["deductions_amount"],
            "net_amount": preview["calculation"]["net_amount"],
        },
    )
    invalidate_admin_dashboard_cache()

    detail = build_monthly_attendance_sheet_detail(
        employee=employee,
        year=eff_year,
        month=eff_month,
        date_from=eff_from,
        date_to=eff_to,
    )
    return salary_sheet, detail
