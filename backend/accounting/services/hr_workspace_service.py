from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Count, Q, Sum
from django.utils import timezone

from accounting.models import (
    AttendanceStatus,
    EmployeeAttendance,
    EmployeeExpenseClaim,
    EmployeeProfile,
    EmploymentType,
    ExpenseClaimStatus,
    LeaveRequest,
    LeaveRequestStatus,
    PayrollPeriod,
    PayrollPeriodStatus,
    SalaryPayment,
    SalarySheet,
    SalarySheetStatus,
)
from accounting.services.workforce_service import (
    WEEKDAY_NAMES,
    approve_employee_expense_claim,
    approve_leave_request,
    assert_attendance_tracked_employee,
    build_employee_attendance_leave_summary,
    build_monthly_attendance_sheet_detail,
    calculate_payslip_preview_lines,
    cycle_dates_for_period,
    invalidate_admin_dashboard_cache,
    is_attendance_tracked_employee,
    reject_employee_expense_claim,
    reject_leave_request,
    resolve_employee_payslip_cycle,
    upsert_employee_attendance,
)
from branch_control.models import CashCounter
from subscriptions.models import AuditLog

User = get_user_model()


def _money(value) -> Decimal:
    return Decimal(str(value or "0")).quantize(Decimal("0.01"))


def _text(value) -> str:
    return str(value or "").strip()


def _write_audit(*, actor, action_type: str, model_name: str, object_id: int, metadata=None):
    # AuditLog has a strict enum; store HR event as metadata.
    normalized = (action_type or "").strip().upper()
    mapped_action = (
        AuditLog.ActionType.USER_CREATED
        if normalized in {"HR_USER_CREATED"}
        else AuditLog.ActionType.USER_UPDATED
    )
    AuditLog.objects.create(
        action_type=mapped_action,
        performed_by=actor,
        model_name=model_name,
        object_id=object_id,
        metadata={"hr_event": normalized, **(metadata or {})},
    )


def get_hr_summary(*, branch_id: int | None = None) -> dict:
    today = timezone.localdate()
    active_staff = EmployeeProfile.objects.filter(is_active=True)
    if branch_id:
        active_staff = active_staff.filter(Q(branch_id=branch_id) | Q(allowed_branches__id=branch_id)).distinct()
    permanent_staff = active_staff.filter(employment_type=EmploymentType.PERMANENT_MONTHLY).prefetch_related("salary_sheets")
    non_monthly_count = active_staff.exclude(employment_type=EmploymentType.PERMANENT_MONTHLY).count()
    permanent_list = list(permanent_staff)
    permanent_count = len(permanent_list)

    attendance_today = EmployeeAttendance.objects.filter(
        attendance_date=today,
        employee__is_active=True,
        employee__employment_type=EmploymentType.PERMANENT_MONTHLY,
    )
    pending_leave_qs = LeaveRequest.objects.filter(status=LeaveRequestStatus.DRAFT)
    approved_leaves_today_qs = LeaveRequest.objects.filter(
        status=LeaveRequestStatus.APPROVED,
        start_date__lte=today,
        end_date__gte=today,
    )
    pending_expense_qs = EmployeeExpenseClaim.objects.filter(status=ExpenseClaimStatus.DRAFT)
    payroll_pending_qs = SalarySheet.objects.filter(status__in=[SalarySheetStatus.DRAFT, SalarySheetStatus.APPROVED])
    salary_payment_qs = SalaryPayment.objects.all()
    if branch_id:
        staff_filter = Q(employee__branch_id=branch_id) | Q(employee__allowed_branches__id=branch_id)
        attendance_today = attendance_today.filter(staff_filter).distinct()
        pending_leave_qs = pending_leave_qs.filter(staff_filter).distinct()
        approved_leaves_today_qs = approved_leaves_today_qs.filter(staff_filter).distinct()
        pending_expense_qs = pending_expense_qs.filter(staff_filter).distinct()
        payroll_pending_qs = payroll_pending_qs.filter(staff_filter).distinct()
        salary_payment_qs = salary_payment_qs.filter(branch_id=branch_id)

    today_present = attendance_today.filter(status=AttendanceStatus.PRESENT).count()
    today_half_day = attendance_today.filter(status=AttendanceStatus.HALF_DAY).count()
    today_absent = attendance_today.filter(status=AttendanceStatus.ABSENT).count()
    today_on_leave = attendance_today.filter(status=AttendanceStatus.LEAVE).count()
    today_marked = today_present + today_half_day + today_absent + today_on_leave
    today_not_marked = max(0, permanent_count - today_marked)
    attendance_rate = (
        round(((today_present + (today_half_day * 0.5)) / permanent_count) * 100, 1)
        if permanent_count > 0
        else 0.0
    )

    pending_leave = pending_leave_qs.count()
    half_day_leaves_pending = pending_leave_qs.filter(day_count=Decimal("0.5")).count()
    approved_leaves_today = approved_leaves_today_qs.count()
    half_day_leaves_today = approved_leaves_today_qs.filter(day_count=Decimal("0.5")).count()
    pending_expenses = pending_expense_qs.count()

    payroll_pending = payroll_pending_qs.count()
    # SalaryPayment does not expose a separate status field; use count for operational visibility.
    salary_payment_pending = salary_payment_qs.count()

    payslips_due_count = 0
    payslips_overdue_count = 0
    next_gen_candidates: list[str] = []
    for emp in permanent_list:
        if not (emp.payroll_eligible or (emp.base_salary or Decimal("0.00")) > Decimal("0.00")):
            continue
        cycle = resolve_employee_payslip_cycle(emp, as_of=today)
        if cycle["due_status"] == "OVERDUE":
            payslips_overdue_count += 1
            payslips_due_count += 1
        elif cycle["due_status"] == "DUE_TODAY":
            payslips_due_count += 1
        if cycle.get("due_payslip_generate_date"):
            next_gen_candidates.append(cycle["due_payslip_generate_date"])
        elif cycle.get("next_payslip_generate_date"):
            next_gen_candidates.append(cycle["next_payslip_generate_date"])
    next_payslip_generate_date = min(next_gen_candidates) if next_gen_candidates else None

    branch_summary = (
        active_staff.values("branch_id")
        .annotate(count=Count("id"))
        .order_by("-count")
    )
    counter_summary = (
        CashCounter.objects.filter(is_active=True)
        .values("branch_id")
        .annotate(assigned_count=Count("assigned_user_id"))
        .order_by("-assigned_count")
    )

    return {
        "as_of": timezone.now().isoformat(),
        "total_active_staff": permanent_count,
        "total_all_active_staff": permanent_count + non_monthly_count,
        "non_monthly_staff_count": non_monthly_count,
        "today_present": today_present,
        "today_half_day": today_half_day,
        "today_absent": today_absent,
        "today_on_leave": today_on_leave,
        "today_not_marked": today_not_marked,
        "attendance_rate": attendance_rate,
        "pending_leave_requests": pending_leave,
        "half_day_leaves_pending": half_day_leaves_pending,
        "approved_leaves_today": approved_leaves_today,
        "half_day_leaves_today": half_day_leaves_today,
        "pending_expense_claims": pending_expenses,
        "payroll_pending": payroll_pending,
        "salary_payment_pending": salary_payment_pending,
        "payslips_due_count": payslips_due_count,
        "payslips_overdue_count": payslips_overdue_count,
        "next_payslip_generate_date": next_payslip_generate_date,
        "branch_assignment_summary": list(branch_summary[:20]),
        "counter_assignment_summary": list(counter_summary[:20]),
    }


def get_monthly_attendance_sheet_workspace(
    *,
    branch_id: int | None = None,
    employee_id: int | None = None,
    target_date: date | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    year: int | None = None,
    month: int | None = None,
) -> dict:
    """Build unified desktop workspace payload for Monthly Staff Attendance, Applied/Half-Day Leaves, and Payslip Cycle confirmation."""
    today = timezone.localdate()
    roster_date = target_date or today

    active_qs = EmployeeProfile.objects.filter(is_active=True).select_related("branch").order_by("name", "id")
    if branch_id:
        active_qs = active_qs.filter(Q(branch_id=branch_id) | Q(allowed_branches__id=branch_id)).distinct()

    monthly_employees = list(
        active_qs.filter(employment_type=EmploymentType.PERMANENT_MONTHLY)
        .prefetch_related("salary_sheets", "compensation_components")
    )
    non_monthly_employees = list(
        active_qs.exclude(employment_type=EmploymentType.PERMANENT_MONTHLY)
    )
    monthly_ids = [emp.id for emp in monthly_employees]

    roster_attendance_map = {
        row.employee_id: row
        for row in EmployeeAttendance.objects.filter(
            employee_id__in=monthly_ids,
            attendance_date=roster_date,
        ).select_related("leave_request", "leave_request__leave_type")
    }
    roster_leave_map: dict[int, LeaveRequest] = {}
    for lr in (
        LeaveRequest.objects.filter(
            employee_id__in=monthly_ids,
            start_date__lte=roster_date,
            end_date__gte=roster_date,
        )
        .exclude(status__in=[LeaveRequestStatus.CANCELLED, LeaveRequestStatus.REJECTED])
        .select_related("leave_type")
        .order_by("-status", "id")
    ):
        # Prefer APPROVED over DRAFT if multiple exist on the same date
        existing_lr = roster_leave_map.get(lr.employee_id)
        if existing_lr is None or (
            existing_lr.status != LeaveRequestStatus.APPROVED and lr.status == LeaveRequestStatus.APPROVED
        ):
            roster_leave_map[lr.employee_id] = lr

    present_today = 0
    half_day_today = 0
    absent_today = 0
    on_leave_today = 0
    not_marked_today = 0
    payslips_due_count = 0
    payslips_overdue_count = 0
    upcoming_gen_dates: list[str] = []

    daily_monthly_roster: list[dict] = []
    staff_sheets: list[dict] = []

    for emp in monthly_employees:
        cycle = resolve_employee_payslip_cycle(emp, as_of=today)
        eligible_for_due = bool(emp.payroll_eligible or (emp.base_salary or Decimal("0.00")) > Decimal("0.00"))
        if eligible_for_due:
            if cycle["due_status"] == "OVERDUE":
                payslips_overdue_count += 1
                payslips_due_count += 1
            elif cycle["due_status"] == "DUE_TODAY":
                payslips_due_count += 1
            if cycle.get("due_payslip_generate_date"):
                upcoming_gen_dates.append(cycle["due_payslip_generate_date"])
            elif cycle.get("next_payslip_generate_date"):
                upcoming_gen_dates.append(cycle["next_payslip_generate_date"])

        att = roster_attendance_map.get(emp.id)
        active_lr = roster_leave_map.get(emp.id)
        weekly_off_name = _text(emp.weekly_off).upper()
        weekly_off_idx = WEEKDAY_NAMES.index(weekly_off_name) if weekly_off_name in WEEKDAY_NAMES else None
        is_weekly_off_today = weekly_off_idx is not None and roster_date.weekday() == weekly_off_idx

        if att:
            if att.status == AttendanceStatus.PRESENT:
                present_today += 1
            elif att.status == AttendanceStatus.HALF_DAY:
                half_day_today += 1
            elif att.status == AttendanceStatus.ABSENT:
                absent_today += 1
            elif att.status == AttendanceStatus.LEAVE:
                on_leave_today += 1
        else:
            not_marked_today += 1

        att_leave = att.leave_request if (att and att.leave_request_id) else None
        effective_lr = att_leave or active_lr

        daily_monthly_roster.append(
            {
                "employee_id": emp.id,
                "employee_code": emp.employee_code,
                "name": emp.name,
                "phone": emp.phone,
                "department": emp.department,
                "designation": emp.designation,
                "branch_id": emp.branch_id,
                "branch_name": emp.branch.name if emp.branch_id else None,
                "employment_type": emp.employment_type,
                "salary_pay_day": cycle["salary_pay_day"],
                "weekly_off": emp.weekly_off or "",
                "is_weekly_off_today": is_weekly_off_today,
                "cycle": cycle,
                "attendance": (
                    {
                        "id": att.id,
                        "status": att.status,
                        "worked_hours": f"{att.worked_hours:.2f}",
                        "overtime_hours": f"{att.overtime_hours:.2f}",
                        "notes": att.notes,
                        "leave_request_id": att.leave_request_id,
                    }
                    if att
                    else None
                ),
                "active_leave": (
                    {
                        "id": effective_lr.id,
                        "request_no": effective_lr.request_no,
                        "status": effective_lr.status,
                        "leave_type_id": effective_lr.leave_type_id,
                        "leave_type_name": effective_lr.leave_type.name,
                        "is_paid": effective_lr.leave_type.is_paid,
                        "day_count": f"{Decimal(effective_lr.day_count):.1f}",
                        "is_half_day": Decimal(effective_lr.day_count) == Decimal("0.5"),
                        "start_date": effective_lr.start_date.isoformat(),
                        "end_date": effective_lr.end_date.isoformat(),
                        "reason": effective_lr.reason,
                    }
                    if effective_lr
                    else None
                ),
            }
        )

        # Resolve per-employee sheet window for the Monthly Sheets overview
        pay_day = cycle["salary_pay_day"]
        if year is not None and month is not None:
            sheet_year, sheet_month = int(year), int(month)
            cs, ce, _ = cycle_dates_for_period(sheet_year, sheet_month, pay_day)
        else:
            sheet_year = int(cycle["target_year"])
            sheet_month = int(cycle["target_month"])
            cs = date.fromisoformat(cycle["cycle_start_date"])
            ce = date.fromisoformat(cycle["cycle_end_date"])
        eff_from = date_from or cs
        eff_to = date_to or ce

        preview = calculate_payslip_preview_lines(
            employee=emp,
            date_from=eff_from,
            date_to=eff_to,
            source_label=f"PAY-{sheet_year}-{sheet_month:02d}",
            as_of=today,
        )
        existing_sheet = next(
            (s for s in emp.salary_sheets.all() if s.year == sheet_year and s.month == sheet_month),
            None,
        )
        summary_compact = {k: v for k, v in preview["summary"].items() if k != "daily_rows"}
        staff_sheets.append(
            {
                "employee_id": emp.id,
                "employee_code": emp.employee_code,
                "name": emp.name,
                "department": emp.department,
                "designation": emp.designation,
                "branch_name": emp.branch.name if emp.branch_id else None,
                "base_salary": f"{_money(emp.base_salary):.2f}",
                "period": {
                    "year": sheet_year,
                    "month": sheet_month,
                    "date_from": eff_from.isoformat(),
                    "date_to": eff_to.isoformat(),
                    "period_days": preview["calculation"]["period_days"],
                },
                "cycle": cycle,
                "attendance_summary": summary_compact,
                "calculation": {
                    "gross_amount": preview["calculation"]["gross_amount"],
                    "deductions_amount": preview["calculation"]["deductions_amount"],
                    "net_amount": preview["calculation"]["net_amount"],
                    "outstanding_advance": preview["calculation"]["outstanding_advance"],
                },
                "existing_salary_sheet": (
                    {
                        "id": existing_sheet.id,
                        "status": existing_sheet.status,
                        "gross_amount": f"{_money(existing_sheet.gross_amount):.2f}",
                        "deductions_amount": f"{_money(existing_sheet.deductions_amount):.2f}",
                        "net_amount": f"{_money(existing_sheet.net_amount):.2f}",
                        "updated_at": existing_sheet.updated_at.isoformat(),
                    }
                    if existing_sheet is not None
                    else None
                ),
            }
        )

    selected_employee = None
    if employee_id is not None:
        selected_employee = next((emp for emp in monthly_employees if emp.id == employee_id), None)
        if selected_employee is None:
            raw_emp = EmployeeProfile.objects.filter(pk=employee_id).first()
            if raw_emp is not None and not is_attendance_tracked_employee(raw_emp):
                raise ValueError(
                    "Monthly attendance sheet & attendance-linked payslip calculation is only applicable "
                    "for permanent monthly staff."
                )
            raise ValueError("Selected permanent monthly employee was not found.")
    elif monthly_employees:
        # Prefer first employee whose payslip is overdue/due, otherwise first monthly employee
        for sheet_item in staff_sheets:
            if sheet_item["cycle"]["due_status"] in {"OVERDUE", "DUE_TODAY"}:
                selected_employee = next(
                    (emp for emp in monthly_employees if emp.id == sheet_item["employee_id"]),
                    None,
                )
                break
        if selected_employee is None:
            selected_employee = monthly_employees[0]

    selected_employee_detail = (
        build_monthly_attendance_sheet_detail(
            employee=selected_employee,
            year=year,
            month=month,
            date_from=date_from,
            date_to=date_to,
            as_of=today,
        )
        if selected_employee is not None
        else None
    )

    # Applied & active leaves feed for the Attendance & Leave tab
    leave_qs = (
        LeaveRequest.objects.filter(
            Q(status=LeaveRequestStatus.DRAFT)
            | Q(start_date__lte=today + timedelta(days=45), end_date__gte=today - timedelta(days=45))
        )
        .select_related("employee", "leave_type", "employee__branch")
        .order_by("-start_date", "-id")
    )
    if branch_id:
        leave_qs = leave_qs.filter(
            Q(employee__branch_id=branch_id) | Q(employee__allowed_branches__id=branch_id)
        ).distinct()

    applied_leaves = []
    pending_leave_count = 0
    pending_half_day_leave_count = 0
    approved_leave_today_count = 0
    approved_half_day_leave_today_count = 0

    all_leave_rows = list(leave_qs)
    # Put DRAFT awaiting decision at the top
    all_leave_rows.sort(
        key=lambda row: (0 if row.status == LeaveRequestStatus.DRAFT else 1, -row.start_date.toordinal(), -row.id)
    )
    for lr in all_leave_rows:
        is_half = Decimal(lr.day_count) == Decimal("0.5")
        if lr.status == LeaveRequestStatus.DRAFT:
            pending_leave_count += 1
            if is_half:
                pending_half_day_leave_count += 1
        elif lr.status == LeaveRequestStatus.APPROVED and lr.start_date <= today <= lr.end_date:
            approved_leave_today_count += 1
            if is_half:
                approved_half_day_leave_today_count += 1
        applied_leaves.append(
            {
                "id": lr.id,
                "request_no": lr.request_no,
                "employee": lr.employee_id,
                "employee_name": lr.employee.name,
                "employee_code": lr.employee.employee_code,
                "employee_employment_type": lr.employee.employment_type,
                "attendance_tracked": is_attendance_tracked_employee(lr.employee),
                "branch_name": lr.employee.branch.name if lr.employee.branch_id else None,
                "leave_type": lr.leave_type_id,
                "leave_type_name": lr.leave_type.name,
                "leave_type_code": lr.leave_type.code,
                "leave_type_is_paid": lr.leave_type.is_paid,
                "start_date": lr.start_date.isoformat(),
                "end_date": lr.end_date.isoformat(),
                "day_count": f"{Decimal(lr.day_count):.1f}",
                "is_half_day": is_half,
                "status": lr.status,
                "reason": lr.reason,
                "notes": lr.notes,
                "rejection_reason": lr.rejection_reason,
                "created_at": lr.created_at.isoformat(),
            }
        )

    monthly_count = len(monthly_employees)
    non_monthly_count = len(non_monthly_employees)
    attendance_rate_today = (
        round(((present_today + (half_day_today * 0.5)) / monthly_count) * 100, 1)
        if monthly_count > 0
        else 0.0
    )

    return {
        "as_of": today.isoformat(),
        "target_date": roster_date.isoformat(),
        "counts": {
            "monthly_staff_count": monthly_count,
            "non_monthly_staff_count": non_monthly_count,
            "total_all_active_staff": monthly_count + non_monthly_count,
            "present_today": present_today,
            "half_day_today": half_day_today,
            "absent_today": absent_today,
            "on_leave_today": on_leave_today,
            "not_marked_today": not_marked_today,
            "attendance_rate_today": attendance_rate_today,
            "pending_leave_count": pending_leave_count,
            "pending_half_day_leave_count": pending_half_day_leave_count,
            "approved_leave_today_count": approved_leave_today_count,
            "approved_half_day_leave_today_count": approved_half_day_leave_today_count,
            "payslips_due_count": payslips_due_count,
            "payslips_overdue_count": payslips_overdue_count,
            "next_payslip_generate_date": min(upcoming_gen_dates) if upcoming_gen_dates else None,
        },
        "daily_monthly_roster": daily_monthly_roster,
        "non_monthly_staff": [
            {
                "id": emp.id,
                "employee_code": emp.employee_code,
                "name": emp.name,
                "phone": emp.phone,
                "department": emp.department,
                "designation": emp.designation,
                "employment_type": emp.employment_type,
                "branch_name": emp.branch.name if emp.branch_id else None,
                "reason": "Attendance sheet not required for non-monthly / non-permanent staff.",
            }
            for emp in non_monthly_employees
        ],
        "staff_sheets": staff_sheets,
        "selected_employee_detail": selected_employee_detail,
        "applied_leaves": applied_leaves,
    }


@transaction.atomic
def create_staff_profile(
    *,
    performed_by,
    name: str,
    phone: str,
    email: str | None = None,
    role: str | None = None,
    branch_id: int | None = None,
    cash_counter_id: int | None = None,
    joining_date: date | None = None,
    is_active: bool = True,
    base_salary: Decimal | None = None,
    notes: str = "",
) -> dict:
    cleaned_phone = _text(phone)
    cleaned_name = _text(name)
    if not cleaned_name:
        raise ValueError("Staff name is required.")
    if not cleaned_phone:
        raise ValueError("Staff phone is required.")

    if EmployeeProfile.objects.filter(phone=cleaned_phone, is_active=True).exists():
        raise ValueError("An active staff profile already exists with this phone number.")

    user = None
    if role in {"ADMIN", "CASHIER"}:
        existing = User.objects.filter(phone=cleaned_phone).first()
        if existing is not None:
            user = existing
        else:
            username = cleaned_phone
            if User.objects.filter(username=username).exists():
                username = f"{username}-{timezone.now().strftime('%H%M%S')}"
            user = User.objects.create_user(
                username=username,
                password=User.objects.make_random_password(),
                phone=cleaned_phone,
                email=_text(email),
                first_name=cleaned_name,
                role=role,
                is_active=True,
                is_staff=True,
                is_superuser=False,
            )
            _write_audit(
                actor=performed_by,
                action_type="HR_USER_CREATED",
                model_name="User",
                object_id=user.id,
                metadata={"phone": cleaned_phone, "role": role},
            )

    if cash_counter_id and user:
        counter = CashCounter.objects.select_for_update().get(pk=cash_counter_id)
        counter.assigned_user = user
        counter.save(update_fields=["assigned_user", "updated_at"])
        _write_audit(
            actor=performed_by,
            action_type="HR_CASH_COUNTER_ASSIGNED",
            model_name="CashCounter",
            object_id=counter.id,
            metadata={"assigned_user_id": user.id, "branch_id": counter.branch_id},
        )

    employee = EmployeeProfile.objects.create(
        name=cleaned_name,
        phone=cleaned_phone,
        branch_id=branch_id,
        joining_date=joining_date or timezone.localdate(),
        base_salary=base_salary,
        is_active=is_active,
        notes=_text(notes),
    )
    _write_audit(
        actor=performed_by,
        action_type="HR_STAFF_PROFILE_CREATED",
        model_name="EmployeeProfile",
        object_id=employee.id,
        metadata={"employee_code": employee.employee_code, "phone": cleaned_phone, "user_id": getattr(user, "id", None)},
    )

    return {"employee": employee, "user": user}


def mark_attendance(
    *,
    performed_by,
    employee: EmployeeProfile,
    attendance_date: date,
    status: str,
    notes: str = "",
    worked_hours: Decimal | None = None,
    overtime_hours: Decimal | None = None,
):
    if employee.employment_type != EmploymentType.PERMANENT_MONTHLY:
        raise ValueError("Attendance marking is only applicable for permanent staff.")

    attendance, created = upsert_employee_attendance(
        employee=employee,
        attendance_date=attendance_date,
        status=status,
        notes=_text(notes),
        worked_hours=worked_hours,
        overtime_hours=overtime_hours,
        recorded_by=performed_by,
    )
    _write_audit(
        actor=performed_by,
        action_type="HR_ATTENDANCE_MARKED",
        model_name="EmployeeAttendance",
        object_id=attendance.id,
        metadata={"employee_id": employee.id, "date": attendance_date.isoformat(), "status": status, "created": created},
    )
    return attendance


def approve_leave_request_action(*, performed_by, leave_request_id: int) -> LeaveRequest:
    leave_request, updated = approve_leave_request(
        leave_request_id=leave_request_id,
        approved_by=performed_by,
    )
    _write_audit(
        actor=performed_by,
        action_type="HR_LEAVE_APPROVED",
        model_name="LeaveRequest",
        object_id=leave_request.id,
        metadata={"updated": updated, "request_no": leave_request.request_no},
    )
    return leave_request


def reject_leave_request_action(*, performed_by, leave_request_id: int, reason: str) -> LeaveRequest:
    leave_request, updated = reject_leave_request(
        leave_request_id=leave_request_id,
        rejection_reason=_text(reason),
        rejected_by=performed_by,
    )
    _write_audit(
        actor=performed_by,
        action_type="HR_LEAVE_REJECTED",
        model_name="LeaveRequest",
        object_id=leave_request.id,
        metadata={"updated": updated, "request_no": leave_request.request_no},
    )
    return leave_request


def approve_expense_claim_action(*, performed_by, expense_claim_id: int) -> EmployeeExpenseClaim:
    claim, updated = approve_employee_expense_claim(
        expense_claim_id=expense_claim_id,
        approved_by=performed_by,
    )
    _write_audit(
        actor=performed_by,
        action_type="HR_EXPENSE_APPROVED",
        model_name="EmployeeExpenseClaim",
        object_id=claim.id,
        metadata={"updated": updated, "claim_no": claim.claim_no},
    )
    return claim


def reject_expense_claim_action(*, performed_by, expense_claim_id: int, reason: str) -> EmployeeExpenseClaim:
    claim, updated = reject_employee_expense_claim(
        expense_claim_id=expense_claim_id,
        rejection_reason=_text(reason),
        rejected_by=performed_by,
    )
    _write_audit(
        actor=performed_by,
        action_type="HR_EXPENSE_REJECTED",
        model_name="EmployeeExpenseClaim",
        object_id=claim.id,
        metadata={"updated": updated, "claim_no": claim.claim_no},
    )
    return claim


def record_salary_payment(*, performed_by, salary_payment: SalaryPayment) -> SalaryPayment:
    _write_audit(
        actor=performed_by,
        action_type="HR_SALARY_PAYMENT_RECORDED",
        model_name="SalaryPayment",
        object_id=salary_payment.id,
        metadata={"salary_sheet_id": salary_payment.salary_sheet_id, "amount": str(salary_payment.amount)},
    )
    invalidate_admin_dashboard_cache()
    return salary_payment
