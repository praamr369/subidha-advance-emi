from __future__ import annotations

from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import transaction
from django.db.models import Sum
from django.http import HttpResponse
from django.utils import timezone
from django.utils.crypto import get_random_string
from rest_framework import permissions, serializers, status
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from crm.services.party_service import save_party_media_from_request, sync_party_for_employee

from accounts.models import StaffIdentity
from accounting.models import EmployeeAttendance, EmploymentType, LeaveRequest, LeaveRequestStatus, LeaveType, SalaryPayment, SalarySheet
from accounting.services.workforce_service import (
    cancel_leave_request,
    is_attendance_tracked_employee,
    upsert_employee_attendance,
    upsert_leave_request_draft,
)
from api.v1.permissions import IsAdmin, IsStaff
from api.v1.serializers.accounting import LeaveRequestSerializer, LeaveTypeSerializer, SalarySheetSerializer
from api.v1.serializers.staff_portal import (
    AdminStaffCreateSerializer,
    AdminStaffLoginToggleSerializer,
    AdminStaffPasswordResetSerializer,
    StaffIdentitySerializer,
    attendance_payload,
    salary_summary_payload,
    staff_profile_payload,
)
from subscriptions.models import AuditLog


def staff_identity_for_user(user) -> StaffIdentity:
    identity = StaffIdentity.objects.select_related("user", "employee", "employee__branch").filter(user=user).first()
    if identity is None or not identity.login_enabled or not identity.user.is_active:
        raise PermissionDenied("Staff login is not enabled.")
    return identity


class AdminStaffIdentityListCreateView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get(self, request):
        identities = StaffIdentity.objects.select_related("user", "employee").order_by("employee__name", "id")
        return Response({"results": StaffIdentitySerializer(identities, many=True).data}, status=status.HTTP_200_OK)

    def post(self, request):
        serializer = AdminStaffCreateSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        identity = serializer.save()
        return Response(serializer.to_representation(identity), status=status.HTTP_201_CREATED)


class AdminStaffIdentityDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def get_object(self, pk):
        identity = StaffIdentity.objects.select_related("user", "employee").filter(pk=pk).first()
        if identity is None:
            raise NotFound("Staff identity not found.")
        return identity

    def get(self, request, pk: int):
        return Response(StaffIdentitySerializer(self.get_object(pk)).data, status=status.HTTP_200_OK)

    def patch(self, request, pk: int):
        identity = self.get_object(pk)
        serializer = AdminStaffLoginToggleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        login_enabled = serializer.validated_data["login_enabled"]
        identity.login_enabled = login_enabled
        identity.user.is_active = login_enabled
        identity.user.save(update_fields=["is_active"])
        identity.save(update_fields=["login_enabled", "updated_at"])
        return Response(StaffIdentitySerializer(identity).data, status=status.HTTP_200_OK)


class AdminStaffIdentityResetPasswordView(APIView):
    """
    Resets the password for an existing staff portal login. The new password
    is returned once in the response and is never stored or retrievable
    afterward -- the admin must relay it to the staff member out-of-band.
    """

    permission_classes = [permissions.IsAuthenticated, IsAdmin]

    def post(self, request, pk: int):
        identity = StaffIdentity.objects.select_related("user", "employee").filter(pk=pk).first()
        if identity is None:
            raise NotFound("Staff identity not found.")

        serializer = AdminStaffPasswordResetSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        new_password = (serializer.validated_data.get("temporary_password") or "").strip() or get_random_string(length=12)

        identity.user.set_password(new_password)
        identity.user.save(update_fields=["password"])
        identity.temporary_password_last_set_at = timezone.now()
        identity.save(update_fields=["temporary_password_last_set_at", "updated_at"])

        AuditLog.objects.create(
            action_type=AuditLog.ActionType.USER_PASSWORD_RESET,
            model_name="StaffIdentity",
            object_id=identity.id,
            performed_by=request.user,
            metadata={"employee_id": identity.employee_id, "user_id": identity.user_id},
        )

        payload = StaffIdentitySerializer(identity).data
        payload["temporary_password"] = new_password
        return Response(payload, status=status.HTTP_200_OK)


class StaffProfileView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        return Response(
            staff_profile_payload(staff_identity_for_user(request.user), request=request),
            status=status.HTTP_200_OK,
        )

    def patch(self, request):
        identity = staff_identity_for_user(request.user)
        employee = identity.employee
        user = identity.user

        User = get_user_model()
        name = request.data.get("name")
        phone = request.data.get("phone")
        email = request.data.get("email")
        address = request.data.get("address")

        errors = {}
        if name is not None and not str(name).strip():
            errors["name"] = "Name is required."
        if phone is not None:
            cleaned_phone = str(phone).strip()
            if not cleaned_phone:
                errors["phone"] = "Phone is required."
            elif User.objects.filter(phone=cleaned_phone).exclude(pk=user.pk).exists():
                errors["phone"] = "Phone already exists."
        if email is not None:
            cleaned_email = str(email).strip().lower()
            if cleaned_email and User.objects.filter(email__iexact=cleaned_email).exclude(pk=user.pk).exists():
                errors["email"] = "Email already exists."
        if errors:
            return Response(errors, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            emp_updates: list[str] = []
            user_updates: list[str] = []
            if name is not None:
                employee.name = str(name).strip()
                emp_updates.append("name")
                user.first_name = employee.name
                user_updates.append("first_name")
            if phone is not None:
                cleaned_phone = str(phone).strip()
                employee.phone = cleaned_phone
                emp_updates.append("phone")
                user.phone = cleaned_phone
                user_updates.append("phone")
            if email is not None:
                user.email = str(email).strip().lower()
                user_updates.append("email")
            if address is not None and hasattr(employee, "address"):
                employee.address = str(address).strip()
                emp_updates.append("address")
            if emp_updates:
                employee.save(update_fields=[*emp_updates, "updated_at"])
            if user_updates:
                user.save(update_fields=user_updates)
            sync_party_for_employee(employee, performed_by=request.user)
            AuditLog.objects.create(
                action_type=AuditLog.ActionType.USER_UPDATED,
                model_name="EmployeeProfile",
                object_id=employee.pk,
                performed_by=request.user,
                metadata={"origin": "STAFF_SELF_SERVICE", "employee_id": employee.pk},
            )

        return Response(staff_profile_payload(identity, request=request), status=status.HTTP_200_OK)


class StaffSelfPhotoUploadView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        identity = staff_identity_for_user(request.user)
        try:
            payload = save_party_media_from_request(
                request,
                identity.employee,
                require_photo=True,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"detail": "Staff profile photo updated.", **payload})


class StaffSelfSignatureUploadView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request):
        identity = staff_identity_for_user(request.user)
        try:
            payload = save_party_media_from_request(
                request,
                identity.employee,
                require_signature=True,
                performed_by=request.user,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, "messages", None) else str(exc)
            return Response({"detail": msg}, status=status.HTTP_400_BAD_REQUEST)
        return Response({"detail": "Staff signature saved to party profile.", **payload})


class StaffDashboardView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        employee = identity.employee
        today = timezone.localdate()
        latest_sheet = employee.salary_sheets.order_by("-year", "-month", "-id").first()
        return Response(
            {
                "profile": staff_profile_payload(identity, request=request),
                "today_attendance": attendance_payload(employee, year=today.year, month=today.month)["today"],
                "salary_summary": salary_summary_payload(employee),
                "reports": {
                    "attendance_rows": EmployeeAttendance.objects.filter(employee=employee).count(),
                    "payslip_count": SalarySheet.objects.filter(employee=employee).count(),
                    "salary_payment_count": SalaryPayment.objects.filter(salary_sheet__employee=employee).count(),
                },
                "latest_payslip_id": latest_sheet.id if latest_sheet else None,
            },
            status=status.HTTP_200_OK,
        )


class StaffAttendanceView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        year = request.query_params.get("year")
        month = request.query_params.get("month")
        return Response(
            attendance_payload(identity.employee, year=int(year) if year else None, month=int(month) if month else None),
            status=status.HTTP_200_OK,
        )

    def post(self, request):
        """Self check-in: marks the staff member present for today (monthly permanent staff only)."""
        from accounting.models import AttendanceStatus

        identity = staff_identity_for_user(request.user)
        if not is_attendance_tracked_employee(identity.employee):
            return Response(
                {
                    "detail": (
                        "Self check-in / daily attendance sheet is only required for permanent monthly staff. "
                        "Non-monthly / non-permanent staff do not use daily attendance."
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        today = timezone.localdate()
        existing = EmployeeAttendance.objects.filter(
            employee=identity.employee, attendance_date=today
        ).first()
        if existing is not None:
            return Response(
                {"detail": "Attendance already recorded for today.", "attendance_date": str(today)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            entry, _ = upsert_employee_attendance(
                employee=identity.employee,
                attendance_date=today,
                status=AttendanceStatus.PRESENT,
                recorded_by=request.user,
                notes=(request.data.get("note") or "").strip(),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            {
                "detail": "Checked in successfully.",
                "attendance_date": str(entry.attendance_date),
                "status": entry.status,
            },
            status=status.HTTP_201_CREATED,
        )


class StaffPayslipListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        sheets = identity.employee.salary_sheets.order_by("-year", "-month", "-id")[:36]
        return Response({"results": SalarySheetSerializer(sheets, many=True).data}, status=status.HTTP_200_OK)


class StaffPayslipDetailView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request, pk: int):
        identity = staff_identity_for_user(request.user)
        sheet = identity.employee.salary_sheets.filter(pk=pk).first()
        if sheet is None:
            raise NotFound("Payslip not found.")
        return Response(SalarySheetSerializer(sheet).data, status=status.HTTP_200_OK)


class StaffPayslipPdfView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request, pk: int):
        from accounting.services.staff_pdf_service import render_salary_sheet_payslip_pdf

        identity = staff_identity_for_user(request.user)
        sheet = (
            identity.employee.salary_sheets.select_related(
                "employee",
                "employee__branch",
                "payroll_period",
                "posted_journal_entry",
            )
            .prefetch_related("lines", "salary_payments")
            .filter(pk=pk)
            .first()
        )
        if sheet is None:
            raise NotFound("Payslip not found.")
        pdf_bytes = render_salary_sheet_payslip_pdf(salary_sheet=sheet)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        code = sheet.employee.employee_code or sheet.employee_id
        response["Content-Disposition"] = (
            f'attachment; filename="payslip-{code}-{sheet.year}-{int(sheet.month):02d}.pdf"'
        )
        return response


class StaffSalarySummaryView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        return Response(salary_summary_payload(identity.employee), status=status.HTTP_200_OK)


class StaffReportsView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        employee = identity.employee
        paid_amount = SalaryPayment.objects.filter(salary_sheet__employee=employee).aggregate(total=Sum("amount"))["total"] or 0
        return Response(
            {
                "employee_id": employee.id,
                "attendance_count": EmployeeAttendance.objects.filter(employee=employee).count(),
                "payslip_count": SalarySheet.objects.filter(employee=employee).count(),
                "salary_payment_count": SalaryPayment.objects.filter(salary_sheet__employee=employee).count(),
                "salary_paid_amount": str(paid_amount),
                "read_only": True,
            },
            status=status.HTTP_200_OK,
        )


class StaffTasksView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        staff_identity_for_user(request.user)
        return Response({"results": [], "detail": "No staff-assigned CRM task source model is exposed yet.", "read_only": True}, status=status.HTTP_200_OK)


class StaffLeaveTypeListView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        staff_identity_for_user(request.user)
        leave_types = LeaveType.objects.filter(is_active=True).order_by("code")
        return Response({"results": LeaveTypeSerializer(leave_types, many=True).data}, status=status.HTTP_200_OK)


class StaffLeaveRequestCreateSerializer(serializers.Serializer):
    leave_type = serializers.IntegerField()
    start_date = serializers.DateField()
    end_date = serializers.DateField(required=False)
    day_count = serializers.DecimalField(max_digits=5, decimal_places=1, required=False, allow_null=True)
    is_half_day = serializers.BooleanField(required=False, default=False)
    reason = serializers.CharField(required=False, allow_blank=True)


class StaffLeaveRequestsView(APIView):
    """
    Self-service leave for staff: list own leave requests (any status) and
    submit a new one. New requests land as DRAFT -- the same status an admin
    reviews and approves/rejects via the existing admin Leave Requests
    workflow. There is no separate "submitted/pending" state in this system;
    DRAFT already means "awaiting admin decision" once created here.
    """

    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        requests_qs = LeaveRequest.objects.select_related("leave_type", "approved_by", "rejected_by").filter(
            employee=identity.employee
        ).order_by("-start_date", "-created_at", "-id")[:100]
        return Response({"results": LeaveRequestSerializer(requests_qs, many=True).data}, status=status.HTTP_200_OK)

    def post(self, request):
        identity = staff_identity_for_user(request.user)
        serializer = StaffLeaveRequestCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vd = serializer.validated_data

        leave_type = LeaveType.objects.filter(pk=vd["leave_type"], is_active=True).first()
        if leave_type is None:
            return Response({"leave_type": "Leave type not found or inactive."}, status=status.HTTP_400_BAD_REQUEST)

        start_date = vd["start_date"]
        end_date = vd.get("end_date") or start_date
        is_half_day = bool(vd.get("is_half_day")) or (vd.get("day_count") == Decimal("0.5"))
        if is_half_day and end_date != start_date:
            return Response(
                {"end_date": "Half-day leave must be on a single date (start_date and end_date must match)."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        payload = {
            "employee": identity.employee,
            "leave_type": leave_type,
            "start_date": start_date,
            "end_date": end_date,
            "reason": vd.get("reason", ""),
        }
        if is_half_day:
            payload["day_count"] = Decimal("0.5")
        elif vd.get("day_count") is not None:
            payload["day_count"] = vd["day_count"]

        try:
            leave_request = upsert_leave_request_draft(
                payload=payload,
                performed_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(LeaveRequestSerializer(leave_request).data, status=status.HTTP_201_CREATED)


class StaffLeaveRequestCancelView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def post(self, request, pk: int):
        identity = staff_identity_for_user(request.user)
        leave_request = LeaveRequest.objects.filter(pk=pk, employee=identity.employee).first()
        if leave_request is None:
            raise NotFound("Leave request not found.")
        reason = (request.data.get("reason") or "Cancelled by staff member.").strip()
        try:
            leave_request, _updated = cancel_leave_request(
                leave_request_id=leave_request.id,
                cancel_reason=reason,
                cancelled_by=request.user,
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(LeaveRequestSerializer(leave_request).data, status=status.HTTP_200_OK)


class StaffLeaveBalanceView(APIView):
    """
    Year-to-date leave balance for the logged-in staff member only, including
    monthly accrual (earned so far this year) alongside taken/remaining.
    Access requires an active, login-enabled staff identity -- enforced by
    staff_identity_for_user, so a disabled login can never read leave details.
    """

    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        from accounting.services.workforce_service import leave_balance_rows

        year = timezone.localdate().year
        rows = leave_balance_rows(employee=identity.employee, year=year)
        return Response({"year": year, "results": rows}, status=status.HTTP_200_OK)


class StaffWorkSheetView(APIView):
    """Self-service read-only work sheet: Case B maintenance + Case A production + advances + payouts."""

    permission_classes = [permissions.IsAuthenticated, IsStaff]

    def get(self, request):
        identity = staff_identity_for_user(request.user)
        from service_desk.services.maintenance_service import build_employee_work_sheet

        return Response(build_employee_work_sheet(employee_id=identity.employee_id), status=status.HTTP_200_OK)
