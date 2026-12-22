from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.crypto import get_random_string
from rest_framework import permissions, serializers, status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import StaffIdentity, UserRole
from branch_control.services.branch_service import resolve_request_branch_id
from accounting.models import (
    AttendanceStatus,
    EmployeeStatus,
    EmployeeAttendance,
    EmployeeDocument,
    EmployeeExpenseClaim,
    EmployeeProfile,
    EmploymentType,
    LeaveRequest,
    LeaveType,
    PayrollPeriod,
    SalaryPayment,
    SalarySheet,
)
from accounting.services.hr_workspace_service import (
    approve_expense_claim_action,
    approve_leave_request_action,
    create_staff_profile,
    get_hr_summary,
    get_monthly_attendance_sheet_workspace,
    mark_attendance,
    record_salary_payment,
    reject_expense_claim_action,
    reject_leave_request_action,
    _write_audit,
)
from accounting.services.workforce_service import (
    assert_attendance_tracked_employee,
    build_monthly_attendance_sheet_detail,
    confirm_and_generate_salary_sheet,
    leave_balance_rows,
    resolve_employee_payslip_cycle,
    upsert_employee_expense_claim_draft,
    upsert_leave_request_draft,
)
from api.v1.permissions import IsAdmin
from api.v1.serializers.accounting import (
    EmployeeAttendanceSerializer,
    EmployeeExpenseClaimSerializer,
    EmployeeProfileSerializer,
    EmployeeDocumentSerializer,
    LeaveRequestSerializer,
    SalaryPaymentSerializer,
    SalarySheetSerializer,
)
from accounting.services.staff_pdf_service import (
    render_salary_agreement_pdf,
    render_salary_payment_receipt_pdf,
    render_salary_sheet_payslip_pdf,
    render_staff_profile_pdf,
)

User = get_user_model()

ONBOARDING_STATUS = "ONBOARDING"
STAFF_LOGIN_ROLE_CHOICES = ((UserRole.STAFF, "Staff"),)
KYC_STATUS_CHOICES = (("PENDING", "Pending"), ("VERIFIED", "Verified"), ("REJECTED", "Rejected"))
DEFAULT_DEPARTMENTS = ["SALES", "COLLECTION", "DELIVERY", "INVENTORY", "ACCOUNTING", "HR", "SERVICE", "MANUFACTURING"]
DEFAULT_TITLES = [
    "Sales Executive",
    "Cashier",
    "Delivery Staff",
    "Inventory Staff",
    "Accountant",
    "HR Executive",
    "Service Staff",
    "Wood Mistri / Carpenter",
    "Bed Fitting Staff",
    "Polish Master",
    "Polisher",
    "Upholstery Staff",
    "Finishing Helper",
    "Manufacturing Helper",
    "Production Supervisor",
    "Helper",
    "Manager",
]
DEFAULT_ATTENDANCE_POLICIES = ["DAY_SHIFT", "SHOP_STANDARD", "FIELD_STAFF", "FLEXIBLE"]
DEFAULT_SHIFTS = ["DAY", "EVENING", "FULL_DAY", "FIELD"]
DEFAULT_WEEKLY_OFF = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "ROTATIONAL"]
DEFAULT_COST_CENTERS = ["SALES", "COLLECTION", "DELIVERY", "INVENTORY", "ACCOUNTING", "HR", "SERVICE", "MANUFACTURING"]
DEFAULT_KYC_TYPES = ["AADHAAR", "PAN", "VOTER_ID", "DRIVING_LICENSE", "PASSPORT", "OTHER"]
DEFAULT_EMERGENCY_RELATIONS = ["FATHER", "MOTHER", "SPOUSE", "BROTHER", "SISTER", "FRIEND", "OTHER"]


def _choices_payload(choices):
    return [{"value": value, "label": label} for value, label in choices]


def _unique_values(existing_values, defaults):
    values = []
    seen = set()
    for raw in [*defaults, *existing_values]:
        value = (raw or "").strip()
        if not value:
            continue
        key = value.upper()
        if key in seen:
            continue
        seen.add(key)
        values.append({"value": key, "label": value.replace("_", " ").title()})
    return values


class _AdminBase(APIView):
    permission_classes = [permissions.IsAuthenticated, IsAdmin]


class AdminHrSummaryView(_AdminBase):
    def get(self, request):
        branch_id = resolve_request_branch_id(request)
        return Response(get_hr_summary(branch_id=branch_id))


class AdminHrStaffOptionsView(_AdminBase):
    def get(self, request):
        existing = EmployeeProfile.objects.all()
        return Response(
            {
                "employment_statuses": [
                    {"value": EmployeeStatus.DRAFT, "label": "Draft"},
                    {"value": ONBOARDING_STATUS, "label": "Onboarding"},
                    {"value": EmployeeStatus.ACTIVE, "label": "Active"},
                    {"value": EmployeeStatus.INACTIVE, "label": "Inactive"},
                ],
                "employment_types": _choices_payload(EmploymentType.choices),
                "payment_modes": [{"value": "CASH", "label": "Cash"}, {"value": "BANK", "label": "Bank"}, {"value": "UPI", "label": "UPI"}],
                "user_roles": _choices_payload(STAFF_LOGIN_ROLE_CHOICES),
                "departments": _unique_values(existing.values_list("department", flat=True), DEFAULT_DEPARTMENTS),
                "roles_titles": _unique_values(existing.values_list("designation", flat=True), DEFAULT_TITLES),
                "attendance_policies": _unique_values(existing.values_list("attendance_policy", flat=True), DEFAULT_ATTENDANCE_POLICIES),
                "shifts": _unique_values(existing.values_list("shift_name", flat=True), DEFAULT_SHIFTS),
                "weekly_offs": _unique_values([], DEFAULT_WEEKLY_OFF),
                "cost_centers": _unique_values(existing.values_list("cost_center_code", flat=True), DEFAULT_COST_CENTERS),
                "kyc_statuses": _choices_payload(KYC_STATUS_CHOICES),
                "kyc_types": _unique_values(existing.values_list("kyc_id_type", flat=True), DEFAULT_KYC_TYPES),
                "emergency_relations": _unique_values([], DEFAULT_EMERGENCY_RELATIONS),
                "payroll_accounting": {
                    "enabled": False,
                    "message": "Payroll accounting bridge is not enabled here. Staff creation stores HR/payroll setup only; salary sheets, salary payments, journals, money movements, receipts, and reconciliation remain separate controlled workflows.",
                },
                "unsupported_profile_fields": [],
            }
        )


class HrStaffCreateSerializer(serializers.Serializer):
    name = serializers.CharField(required=False, allow_blank=True)
    full_name = serializers.CharField(required=False, allow_blank=True)
    phone = serializers.CharField()
    email = serializers.EmailField(required=False, allow_blank=True)
    create_login_account = serializers.BooleanField(required=False, default=False)
    user_role = serializers.ChoiceField(choices=STAFF_LOGIN_ROLE_CHOICES, required=False, allow_null=True)
    role = serializers.ChoiceField(choices=[(UserRole.STAFF, UserRole.STAFF), (UserRole.ADMIN, UserRole.ADMIN), (UserRole.CASHIER, UserRole.CASHIER)], required=False, allow_null=True)
    username = serializers.CharField(required=False, allow_blank=True, max_length=150)
    temporary_password = serializers.CharField(required=False, allow_blank=True, min_length=8, write_only=True)
    branch = serializers.IntegerField(required=False, allow_null=True)
    allowed_branches = serializers.ListField(
        child=serializers.IntegerField(min_value=1),
        required=False,
        default=list,
    )
    cash_counter = serializers.IntegerField(required=False, allow_null=True)
    joining_date = serializers.DateField(required=False, allow_null=True)
    is_active = serializers.BooleanField(required=False, default=False)
    employment_status = serializers.ChoiceField(
        choices=[(EmployeeStatus.DRAFT, EmployeeStatus.DRAFT), (ONBOARDING_STATUS, ONBOARDING_STATUS), (EmployeeStatus.ACTIVE, EmployeeStatus.ACTIVE), (EmployeeStatus.INACTIVE, EmployeeStatus.INACTIVE)],
        required=False,
        default=EmployeeStatus.DRAFT,
    )
    base_salary = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True)
    designation = serializers.CharField(required=False, allow_blank=True)
    title = serializers.CharField(required=False, allow_blank=True)
    department = serializers.CharField(required=False, allow_blank=True)
    employment_type = serializers.ChoiceField(choices=EmploymentType.choices, required=False)
    staff_type = serializers.CharField(required=False, allow_blank=True)
    reporting_manager = serializers.CharField(required=False, allow_blank=True)
    work_location = serializers.CharField(required=False, allow_blank=True)
    probation_end_date = serializers.DateField(required=False, allow_null=True)
    attendance_policy = serializers.CharField(required=False, allow_blank=True)
    shift_name = serializers.CharField(required=False, allow_blank=True)
    shift = serializers.CharField(required=False, allow_blank=True)
    weekly_off = serializers.CharField(required=False, allow_blank=True)
    salary_effective_from = serializers.DateField(required=False, allow_null=True)
    salary_effective_date = serializers.DateField(required=False, allow_null=True)
    temporary_contract_end_date = serializers.DateField(required=False, allow_null=True)
    daily_wage_rate = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    hourly_wage_rate = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    piece_rate_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    piece_rate_unit_label = serializers.CharField(required=False, allow_blank=True)
    payroll_eligible = serializers.BooleanField(required=False, default=False)
    salary_type = serializers.CharField(required=False, allow_blank=True)
    payment_mode = serializers.ChoiceField(choices=[("CASH", "CASH"), ("BANK", "BANK"), ("UPI", "UPI")], required=False)
    bank_account_name = serializers.CharField(required=False, allow_blank=True)
    bank_account_number = serializers.CharField(required=False, allow_blank=True)
    bank_ifsc = serializers.CharField(required=False, allow_blank=True)
    upi_id = serializers.CharField(required=False, allow_blank=True)
    kyc_status = serializers.ChoiceField(choices=KYC_STATUS_CHOICES, required=False, default="PENDING")
    kyc_type = serializers.CharField(required=False, allow_blank=True)
    kyc_reference = serializers.CharField(required=False, allow_blank=True)
    kyc_id_type = serializers.CharField(required=False, allow_blank=True)
    kyc_id_number = serializers.CharField(required=False, allow_blank=True)
    kyc_verified = serializers.BooleanField(required=False, default=False)
    address = serializers.CharField(required=False, allow_blank=True)
    emergency_contact_name = serializers.CharField(required=False, allow_blank=True)
    emergency_contact_relation = serializers.CharField(required=False, allow_blank=True)
    emergency_contact_phone = serializers.CharField(required=False, allow_blank=True)
    emergency_phone = serializers.CharField(required=False, allow_blank=True)
    cost_center = serializers.CharField(required=False, allow_blank=True)
    cost_center_code = serializers.CharField(required=False, allow_blank=True)
    payroll_expense_account = serializers.IntegerField(required=False, allow_null=True)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if not attrs.get("name") and attrs.get("full_name"):
            attrs["name"] = attrs["full_name"]
        if not attrs.get("designation") and attrs.get("title"):
            attrs["designation"] = attrs["title"]
        if not attrs.get("employment_type") and attrs.get("staff_type"):
            staff_type = attrs["staff_type"].strip().upper()
            valid_types = {value for value, _label in EmploymentType.choices}
            if staff_type in valid_types:
                attrs["employment_type"] = staff_type
        if not attrs.get("employment_type") and attrs.get("salary_type"):
            salary_type = attrs["salary_type"].strip().upper()
            valid_types = {value for value, _label in EmploymentType.choices}
            if salary_type in valid_types:
                attrs["employment_type"] = salary_type
        if not attrs.get("emergency_contact_phone") and attrs.get("emergency_phone"):
            attrs["emergency_contact_phone"] = attrs["emergency_phone"]
        if not attrs.get("cost_center_code") and attrs.get("cost_center"):
            attrs["cost_center_code"] = attrs["cost_center"]
        if not attrs.get("salary_effective_from") and attrs.get("salary_effective_date"):
            attrs["salary_effective_from"] = attrs["salary_effective_date"]
        if not attrs.get("kyc_id_type") and attrs.get("kyc_type"):
            attrs["kyc_id_type"] = attrs["kyc_type"]
        if not attrs.get("kyc_id_number") and attrs.get("kyc_reference"):
            attrs["kyc_id_number"] = attrs["kyc_reference"]
        if not attrs.get("shift_name") and attrs.get("shift"):
            attrs["shift_name"] = attrs["shift"]

        employment_status = attrs.get("employment_status") or EmployeeStatus.DRAFT
        errors = {}
        name = (attrs.get("name") or "").strip()
        phone = (attrs.get("phone") or "").strip()
        employment_type = attrs.get("employment_type") or EmploymentType.PERMANENT_MONTHLY

        if not name:
            errors["name"] = "Staff full name is required."
        if not phone:
            errors["phone"] = "Phone is required."

        if employment_status in {ONBOARDING_STATUS, EmployeeStatus.ACTIVE}:
            if not (attrs.get("designation") or "").strip():
                errors["designation"] = "Role/title is required for onboarding or activation."
            if not attrs.get("branch"):
                errors["branch"] = "Branch is required for onboarding or activation."
            if not attrs.get("joining_date"):
                errors["joining_date"] = "Joining date is required for onboarding or activation."
            if not (attrs.get("department") or "").strip():
                errors["department"] = "Department is required for onboarding or activation."
            if not employment_type:
                errors["employment_type"] = "Staff type is required for onboarding or activation."

        if employment_status == EmployeeStatus.ACTIVE:
            if not ((attrs.get("attendance_policy") or "").strip() or (attrs.get("shift_name") or "").strip()):
                errors["attendance_policy"] = "Attendance policy or shift is required before activation."
            kyc_status = attrs.get("kyc_status") or ("VERIFIED" if attrs.get("kyc_verified") else "PENDING")
            if kyc_status != "VERIFIED" or not attrs.get("kyc_id_type") or not attrs.get("kyc_id_number"):
                errors["kyc_status"] = "Verified KYC type and reference are required before activation."

        if attrs.get("payroll_eligible"):
            if employment_type in {EmploymentType.PERMANENT_MONTHLY, EmploymentType.TEMPORARY, EmploymentType.MANUFACTURING, EmploymentType.SERVICE} and attrs.get("base_salary") is None:
                errors["base_salary"] = "Base salary is required when payroll eligible."
            if employment_type == EmploymentType.DAILY_WAGE and attrs.get("daily_wage_rate") is None:
                errors["daily_wage_rate"] = "Daily wage is required when payroll eligible."
            if employment_type == EmploymentType.HOURLY and attrs.get("hourly_wage_rate") is None:
                errors["hourly_wage_rate"] = "Hourly wage is required when payroll eligible."
            if employment_type == EmploymentType.PIECE_RATE:
                if attrs.get("piece_rate_amount") is None:
                    errors["piece_rate_amount"] = "Piece rate is required when payroll eligible."
                if not (attrs.get("piece_rate_unit_label") or "").strip():
                    errors["piece_rate_unit_label"] = "Piece-rate unit is required when payroll eligible."
            if attrs.get("salary_effective_from") is None:
                errors["salary_effective_from"] = "Salary effective date is required when payroll eligible."
            if attrs.get("payment_mode") == "BANK" and not (attrs.get("bank_account_number") or "").strip():
                errors["bank_account_number"] = "Bank account number is required for bank payment mode."
            if attrs.get("payment_mode") == "UPI" and not (attrs.get("upi_id") or "").strip():
                errors["upi_id"] = "UPI ID is required for UPI payment mode."

        if attrs.get("create_login_account"):
            effective_role = attrs.get("user_role") or attrs.get("role")
            if effective_role != UserRole.STAFF:
                errors["user_role"] = "Staff login creation supports STAFF role only. Create ADMIN/CASHIER users from internal-user settings."
            if not (attrs.get("username") or "").strip():
                errors["username"] = "Username is required to create a staff login account."

        if errors:
            raise serializers.ValidationError(errors)
        return attrs


class AdminHrStaffListCreateView(_AdminBase):
    def get(self, request):
        qs = EmployeeProfile.objects.select_related("branch", "staff_identity").prefetch_related("allowed_branches").all().order_by("name", "id")
        is_active = request.query_params.get("is_active")
        status_value = (request.query_params.get("status") or request.query_params.get("employment_status") or "").strip().upper()
        branch_id = resolve_request_branch_id(request)
        department = (request.query_params.get("department") or "").strip()
        employment_type = (request.query_params.get("employment_type") or "").strip().upper()
        payroll_ready = request.query_params.get("payroll_ready")
        payroll_eligible = request.query_params.get("payroll_eligible")
        kyc_verified = request.query_params.get("kyc_verified")
        q = (request.query_params.get("q") or "").strip()
        if is_active in {"true", "false"}:
            qs = qs.filter(is_active=is_active == "true")
        if status_value and status_value != ONBOARDING_STATUS:
            qs = qs.filter(employment_status=status_value)
        if status_value == ONBOARDING_STATUS:
            qs = qs.filter(employment_status=EmployeeStatus.DRAFT).exclude(designation="").exclude(branch_id__isnull=True).exclude(department="")
        if branch_id:
            qs = qs.filter(Q(branch_id=branch_id) | Q(allowed_branches__id=branch_id)).distinct()
        if department:
            qs = qs.filter(department__iexact=department)
        if employment_type:
            qs = qs.filter(employment_type=employment_type)
        if payroll_eligible in {"true", "false"}:
            qs = qs.filter(payroll_eligible=payroll_eligible == "true")
        if kyc_verified in {"true", "false"}:
            qs = qs.filter(kyc_verified=kyc_verified == "true")
        if q:
            qs = qs.filter(
                Q(name__icontains=q)
                | Q(phone__icontains=q)
                | Q(employee_code__icontains=q)
                | Q(department__icontains=q)
                | Q(designation__icontains=q)
            )
        if payroll_ready in {"true", "false"}:
            serializer_for_filter = EmployeeProfileSerializer(context={"request": request})
            wanted = payroll_ready == "true"
            qs = [employee for employee in qs[:200] if serializer_for_filter.get_payroll_ready(employee) is wanted]
            return Response({"count": len(qs), "results": EmployeeProfileSerializer(qs, many=True, context={"request": request}).data})
        qs = qs[:200]
        return Response({"count": qs.count(), "results": EmployeeProfileSerializer(qs, many=True, context={"request": request}).data})

    def post(self, request):
        serializer = HrStaffCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vd = serializer.validated_data

        requested_status = vd.get("employment_status") or EmployeeStatus.DRAFT
        stored_status = EmployeeStatus.DRAFT if requested_status == ONBOARDING_STATUS else requested_status
        is_active = stored_status == EmployeeStatus.ACTIVE
        cleaned_phone = (vd.get("phone") or "").strip()
        cleaned_name = (vd.get("name") or "").strip()
        cleaned_email = (vd.get("email") or "").strip().lower()
        username = (vd.get("username") or "").strip()
        login_user = None
        temporary_password = None
        identity = None

        if EmployeeProfile.objects.filter(phone=cleaned_phone).exists():
            raise serializers.ValidationError({"phone": "A staff profile already exists with this phone number."})
        if vd.get("create_login_account"):
            if User.objects.filter(phone=cleaned_phone).exists():
                raise serializers.ValidationError({"phone": "A login user already exists with this phone number."})
            if cleaned_email and User.objects.filter(email__iexact=cleaned_email).exists():
                raise serializers.ValidationError({"email": "A login user already exists with this email."})
            if User.objects.filter(username__iexact=username).exists():
                raise serializers.ValidationError({"username": "Username already exists."})

        try:
            with transaction.atomic():
                note_parts = []
                if vd.get("notes"):
                    note_parts.append(vd.get("notes") or "")
                if requested_status == ONBOARDING_STATUS:
                    note_parts.append("Workflow: ONBOARDING saved without activating payroll or accounting.")
                profile_data = {
                    "name": cleaned_name,
                    "phone": cleaned_phone,
                    "branch": vd.get("branch"),
                    "allowed_branches": [int(b) for b in (vd.get("allowed_branches") or []) if b],
                    "joining_date": vd.get("joining_date") or timezone.localdate().isoformat(),
                    "is_active": is_active,
                    "employment_status": stored_status,
                    "employment_type": vd.get("employment_type") or EmploymentType.PERMANENT_MONTHLY,
                    "designation": vd.get("designation") or "",
                    "department": vd.get("department") or "",
                    "reporting_manager": vd.get("reporting_manager") or "",
                    "work_location": vd.get("work_location") or "",
                    "probation_end_date": vd.get("probation_end_date"),
                    "attendance_policy": vd.get("attendance_policy") or "",
                    "shift_name": vd.get("shift_name") or "",
                    "weekly_off": vd.get("weekly_off") or "",
                    "salary_effective_from": vd.get("salary_effective_from"),
                    "temporary_contract_end_date": vd.get("temporary_contract_end_date"),
                    "base_salary": vd.get("base_salary"),
                    "daily_wage_rate": vd.get("daily_wage_rate"),
                    "hourly_wage_rate": vd.get("hourly_wage_rate"),
                    "piece_rate_amount": vd.get("piece_rate_amount"),
                    "piece_rate_unit_label": vd.get("piece_rate_unit_label") or "",
                    "payroll_eligible": vd.get("payroll_eligible", False),
                    "payment_mode": vd.get("payment_mode") or "CASH",
                    "bank_account_name": vd.get("bank_account_name") or "",
                    "bank_account_number": vd.get("bank_account_number") or "",
                    "bank_ifsc": vd.get("bank_ifsc") or "",
                    "upi_id": vd.get("upi_id") or "",
                    "kyc_id_type": vd.get("kyc_id_type") or "",
                    "kyc_id_number": vd.get("kyc_id_number") or "",
                    "kyc_verified": vd.get("kyc_status") == "VERIFIED" or vd.get("kyc_verified", False),
                    "address": vd.get("address") or "",
                    "emergency_contact_name": vd.get("emergency_contact_name") or "",
                    "emergency_contact_relation": vd.get("emergency_contact_relation") or "",
                    "emergency_contact_phone": vd.get("emergency_contact_phone") or "",
                    "cost_center_code": vd.get("cost_center_code") or "",
                    "payroll_expense_account": vd.get("payroll_expense_account"),
                    "notes": "\n".join(part.strip() for part in note_parts if part and part.strip()),
                }
                profile_serializer = EmployeeProfileSerializer(data=profile_data, context={"request": request})
                profile_serializer.is_valid(raise_exception=True)
                employee = profile_serializer.save()

                if vd.get("create_login_account"):
                    temporary_password = (vd.get("temporary_password") or "").strip() or get_random_string(length=12)
                    login_user = User.objects.create_user(
                        username=username,
                        password=temporary_password,
                        phone=cleaned_phone,
                        email=cleaned_email,
                        first_name=cleaned_name,
                        role=UserRole.STAFF,
                        is_active=True,
                        is_staff=False,
                        is_superuser=False,
                    )
                    identity = StaffIdentity.objects.create(
                        user=login_user,
                        employee=employee,
                        login_enabled=True,
                        temporary_password_last_set_at=timezone.now(),
                        created_by=request.user,
                    )
                    _write_audit(actor=request.user, action_type="HR_STAFF_LOGIN_CREATED", model_name="StaffIdentity", object_id=identity.id, metadata={"employee_id": employee.id, "user_id": login_user.id})

                _write_audit(
                    actor=request.user,
                    action_type="HR_STAFF_PROFILE_CREATED",
                    model_name="EmployeeProfile",
                    object_id=employee.id,
                    metadata={
                        "employee_code": employee.employee_code,
                        "phone": cleaned_phone,
                        "employment_status": requested_status,
                        "stored_status": stored_status,
                        "user_id": getattr(login_user, "id", None),
                        "weekly_off": employee.weekly_off,
                        "emergency_contact_relation": employee.emergency_contact_relation,
                    },
                )
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.message_dict) from exc
        except IntegrityError as exc:
            raise serializers.ValidationError({"detail": "A staff, login, or staff identity record with these identifiers already exists."}) from exc
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response({"employee": EmployeeProfileSerializer(employee, context={"request": request}).data, "workflow_status": requested_status, "user_id": getattr(login_user, "id", None), "staff_identity_id": getattr(identity, "id", None), "temporary_password": temporary_password}, status=status.HTTP_201_CREATED)


class AdminHrStaffPatchView(_AdminBase):
    def get(self, request, staff_id: int):
        employee = get_object_or_404(EmployeeProfile, pk=staff_id)
        return Response(EmployeeProfileSerializer(employee, context={"request": request}).data)

    def patch(self, request, staff_id: int):
        employee = get_object_or_404(EmployeeProfile, pk=staff_id)
        next_phone = (request.data.get("phone") or "").strip()
        if next_phone and EmployeeProfile.objects.filter(phone=next_phone).exclude(pk=employee.id).exists():
            raise serializers.ValidationError({"phone": "A staff profile already exists with this phone number."})
        serializer = EmployeeProfileSerializer(employee, data=request.data, partial=True, context={"request": request})
        serializer.is_valid(raise_exception=True)
        try:
            updated = serializer.save()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.message_dict) from exc
        _write_audit(
            actor=request.user,
            action_type="HR_STAFF_PROFILE_UPDATED",
            model_name="EmployeeProfile",
            object_id=updated.id,
            metadata={
                "employee_code": updated.employee_code,
                "employment_status": updated.employment_status,
                "employment_type": updated.employment_type,
                "branch_id": updated.branch_id,
            },
        )
        return Response(EmployeeProfileSerializer(updated, context={"request": request}).data)


class AdminHrStaffLeaveBalanceView(_AdminBase):
    """
    Admin view of one staff member's leave balance: earned to date (monthly
    accrual), taken, pending approval, and remaining -- same numbers the staff
    member sees on their own portal.
    """

    def get(self, request, staff_id: int):
        employee = get_object_or_404(EmployeeProfile, pk=staff_id)
        year = timezone.localdate().year
        rows = leave_balance_rows(employee=employee, year=year)
        return Response({"year": year, "employee_id": employee.id, "results": rows}, status=status.HTTP_200_OK)


class HrStaffStatusSerializer(serializers.Serializer):
    action = serializers.ChoiceField(choices=[("DEACTIVATE", "DEACTIVATE"), ("REACTIVATE", "REACTIVATE")])
    reason = serializers.CharField(required=False, allow_blank=True)


class AdminHrStaffStatusView(_AdminBase):
    def post(self, request, staff_id: int):
        employee = get_object_or_404(EmployeeProfile, pk=staff_id)
        serializer = HrStaffStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        action = serializer.validated_data["action"]
        employee.is_active = action == "REACTIVATE"
        if action == "DEACTIVATE":
            employee.employment_status = EmployeeStatus.INACTIVE
            employee.deactivation_reason = serializer.validated_data.get("reason") or ""
            employee.deactivated_at = timezone.now()
            employee.deactivated_by = request.user
            employee.save(update_fields=["is_active", "employment_status", "deactivation_reason", "deactivated_at", "deactivated_by", "updated_at"])
            _write_audit(
                actor=request.user,
                action_type="HR_STAFF_DEACTIVATED",
                model_name="EmployeeProfile",
                object_id=employee.id,
                metadata={"reason": serializer.validated_data.get("reason") or ""},
            )
        else:
            validation = EmployeeProfileSerializer(employee, data={"is_active": True, "employment_status": EmployeeStatus.ACTIVE}, partial=True, context={"request": request})
            validation.is_valid(raise_exception=True)
            employee.employment_status = EmployeeStatus.ACTIVE
            employee.save(update_fields=["is_active", "employment_status", "updated_at"])
            _write_audit(
                actor=request.user,
                action_type="HR_STAFF_REACTIVATED",
                model_name="EmployeeProfile",
                object_id=employee.id,
            )
        return Response(EmployeeProfileSerializer(employee, context={"request": request}).data)


class AdminHrStaffProfilePdfView(_AdminBase):
    def get(self, request, staff_id: int):
        employee = get_object_or_404(EmployeeProfile, pk=staff_id)
        pdf_bytes = render_staff_profile_pdf(employee=employee)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="staff-profile-{employee.employee_code or employee.id}.pdf"'
        return response


class AdminHrSalaryAgreementPdfView(_AdminBase):
    def get(self, request, staff_id: int):
        employee = get_object_or_404(EmployeeProfile, pk=staff_id)
        pdf_bytes = render_salary_agreement_pdf(employee=employee)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="salary-agreement-{employee.employee_code or employee.id}.pdf"'
        return response


class AdminHrSalarySheetPayslipPdfView(_AdminBase):
    def get(self, request, sheet_id: int):
        sheet = get_object_or_404(
            SalarySheet.objects.select_related(
                "employee",
                "employee__branch",
                "payroll_period",
                "posted_journal_entry",
            ).prefetch_related("lines", "salary_payments"),
            pk=sheet_id,
        )
        pdf_bytes = render_salary_sheet_payslip_pdf(salary_sheet=sheet)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        code = sheet.employee.employee_code or sheet.employee_id
        response["Content-Disposition"] = (
            f'attachment; filename="salary-slip-{code}-{sheet.year}-{int(sheet.month):02d}.pdf"'
        )
        return response


class AdminHrSalaryPaymentReceiptPdfView(_AdminBase):
    def get(self, request, payment_id: int):
        payment = get_object_or_404(
            SalaryPayment.objects.select_related(
                "salary_sheet",
                "salary_sheet__employee",
                "branch",
                "finance_account",
                "posted_journal_entry",
            ).prefetch_related("salary_sheet__salary_payments"),
            pk=payment_id,
        )
        pdf_bytes = render_salary_payment_receipt_pdf(salary_payment=payment)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="salary-receipt-{payment.id}.pdf"'
        return response


class AdminHrStaffDocumentsListCreateView(_AdminBase):
    def get(self, request):
        qs = EmployeeDocument.objects.select_related("employee", "uploaded_by").order_by("-created_at", "-id")
        staff_id = request.query_params.get("staff") or request.query_params.get("employee")
        document_type = (request.query_params.get("document_type") or "").strip().upper()
        status_value = (request.query_params.get("status") or "").strip().upper()
        if staff_id:
            qs = qs.filter(employee_id=staff_id)
        if document_type:
            qs = qs.filter(document_type=document_type)
        if status_value:
            qs = qs.filter(status=status_value)
        results = list(qs[:200])
        return Response({"count": qs.count(), "results": EmployeeDocumentSerializer(results, many=True, context={"request": request}).data})

    def post(self, request):
        serializer = EmployeeDocumentSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        document = serializer.save(uploaded_by=request.user)
        _write_audit(
            actor=request.user,
            action_type="HR_STAFF_DOCUMENT_CREATED",
            model_name="EmployeeDocument",
            object_id=document.employee_id,
            metadata={
                "document_id": document.id,
                "document_type": document.document_type,
                "title": document.title,
                "status": document.status,
            },
        )
        return Response(EmployeeDocumentSerializer(document, context={"request": request}).data, status=status.HTTP_201_CREATED)


class AdminHrStaffDocumentPatchView(_AdminBase):
    def patch(self, request, document_id: int):
        document = get_object_or_404(EmployeeDocument, pk=document_id)
        serializer = EmployeeDocumentSerializer(document, data=request.data, partial=True, context={"request": request})
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        _write_audit(
            actor=request.user,
            action_type="HR_STAFF_DOCUMENT_UPDATED",
            model_name="EmployeeDocument",
            object_id=updated.employee_id,
            metadata={
                "document_id": updated.id,
                "document_type": updated.document_type,
                "title": updated.title,
                "status": updated.status,
            },
        )
        return Response(EmployeeDocumentSerializer(updated, context={"request": request}).data)


class AdminHrStaffDocumentReviewView(_AdminBase):
    """POST /admin/hr/staff-documents/<document_id>/review/
    action='verify' sets status ACTIVE; action='reject' sets status INACTIVE.
    Notes are appended to the document notes field for audit trail."""

    def post(self, request, document_id: int):
        document = get_object_or_404(EmployeeDocument, pk=document_id)
        action = (request.data.get("action") or "").strip().lower()
        notes = (request.data.get("notes") or "").strip()

        if action not in ("verify", "reject"):
            return Response(
                {"detail": "action must be 'verify' or 'reject'."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from django.utils import timezone
        actor = request.user.get_username() if request.user else "admin"
        timestamp = timezone.now().strftime("%Y-%m-%d %H:%M")

        new_status = "ACTIVE" if action == "verify" else "INACTIVE"
        audit_note = f"[{timestamp}] {actor} marked {action}."
        if notes:
            audit_note += f" Notes: {notes}"

        document.status = new_status
        if document.notes:
            document.notes = f"{document.notes}\n{audit_note}"
        else:
            document.notes = audit_note
        document.save(update_fields=["status", "notes"])
        _write_audit(
            actor=request.user,
            action_type="HR_STAFF_DOCUMENT_VERIFIED" if action == "verify" else "HR_STAFF_DOCUMENT_REJECTED",
            model_name="EmployeeDocument",
            object_id=document.employee_id,
            metadata={
                "document_id": document.id,
                "document_type": document.document_type,
                "title": document.title,
                "status": new_status,
                "notes": notes,
            },
        )

        return Response(EmployeeDocumentSerializer(document, context={"request": request}).data)


class HrAttendanceCreateSerializer(serializers.Serializer):
    employee = serializers.IntegerField()
    attendance_date = serializers.DateField(required=False)
    status = serializers.ChoiceField(choices=AttendanceStatus.choices)
    notes = serializers.CharField(required=False, allow_blank=True)
    worked_hours = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)
    overtime_hours = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)


class AdminHrAttendanceListCreateView(_AdminBase):
    def get(self, request):
        qs = EmployeeAttendance.objects.select_related("employee").filter(
            employee__employment_type=EmploymentType.PERMANENT_MONTHLY
        ).order_by("-attendance_date", "-id")
        from_date = request.query_params.get("from")
        to_date = request.query_params.get("to")
        employee_id = request.query_params.get("employee")
        status_value = request.query_params.get("status")
        if from_date:
            qs = qs.filter(attendance_date__gte=from_date)
        if to_date:
            qs = qs.filter(attendance_date__lte=to_date)
        if employee_id:
            qs = qs.filter(employee_id=employee_id)
        if status_value:
            qs = qs.filter(status=status_value.strip().upper())
        results = list(qs[:200])
        return Response({"count": qs.count(), "results": EmployeeAttendanceSerializer(results, many=True, context={"request": request}).data})

    def post(self, request):
        serializer = HrAttendanceCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        employee = get_object_or_404(EmployeeProfile, pk=serializer.validated_data["employee"])
        attendance_date = serializer.validated_data.get("attendance_date") or timezone.localdate()
        try:
            attendance = mark_attendance(
                performed_by=request.user,
                employee=employee,
                attendance_date=attendance_date,
                status=serializer.validated_data["status"],
                notes=serializer.validated_data.get("notes") or "",
                worked_hours=serializer.validated_data.get("worked_hours"),
                overtime_hours=serializer.validated_data.get("overtime_hours"),
            )
        except (ValueError, DjangoValidationError) as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response(EmployeeAttendanceSerializer(attendance, context={"request": request}).data, status=status.HTTP_201_CREATED)


class AdminHrAttendanceWorkspaceView(_AdminBase):
    def get(self, request):
        raw_branch = request.query_params.get("branch")
        branch_id = int(raw_branch) if raw_branch else resolve_request_branch_id(request)
        employee_id = request.query_params.get("employee")
        year = request.query_params.get("year")
        month = request.query_params.get("month")
        raw_date = request.query_params.get("date")
        raw_from = request.query_params.get("from")
        raw_to = request.query_params.get("to")
        try:
            payload = get_monthly_attendance_sheet_workspace(
                branch_id=branch_id,
                employee_id=int(employee_id) if employee_id else None,
                target_date=date.fromisoformat(raw_date) if raw_date else None,
                date_from=date.fromisoformat(raw_from) if raw_from else None,
                date_to=date.fromisoformat(raw_to) if raw_to else None,
                year=int(year) if year else None,
                month=int(month) if month else None,
            )
        except ValueError as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc
        return Response(payload, status=status.HTTP_200_OK)


class HrAttendanceBulkEntrySerializer(serializers.Serializer):
    employee = serializers.IntegerField()
    attendance_date = serializers.DateField(required=False)
    status = serializers.ChoiceField(choices=AttendanceStatus.choices)
    notes = serializers.CharField(required=False, allow_blank=True)
    worked_hours = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)
    overtime_hours = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)


class HrAttendanceBulkMarkSerializer(serializers.Serializer):
    entries = HrAttendanceBulkEntrySerializer(many=True, required=False)
    employees = serializers.ListField(child=serializers.IntegerField(), required=False)
    attendance_date = serializers.DateField(required=False)
    status = serializers.ChoiceField(choices=AttendanceStatus.choices, required=False)
    notes = serializers.CharField(required=False, allow_blank=True)
    worked_hours = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)
    overtime_hours = serializers.DecimalField(max_digits=5, decimal_places=2, required=False, allow_null=True)

    def validate(self, attrs):
        entries = attrs.get("entries")
        employees = attrs.get("employees")
        if not entries and not employees:
            raise serializers.ValidationError({"detail": "Provide entries or employees for bulk attendance."})
        if not entries and not attrs.get("status"):
            raise serializers.ValidationError({"status": "Status is required when marking by employee IDs."})
        return attrs


class AdminHrAttendanceBulkMarkView(_AdminBase):
    def post(self, request):
        serializer = HrAttendanceBulkMarkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vd = serializer.validated_data
        entries = vd.get("entries")
        if not entries:
            shared_date = vd.get("attendance_date") or timezone.localdate()
            entries = [
                {
                    "employee": emp_id,
                    "attendance_date": shared_date,
                    "status": vd["status"],
                    "notes": vd.get("notes") or "",
                    "worked_hours": vd.get("worked_hours"),
                    "overtime_hours": vd.get("overtime_hours"),
                }
                for emp_id in vd.get("employees", [])
            ]

        updated_rows = []
        try:
            with transaction.atomic():
                for entry in entries:
                    employee = get_object_or_404(EmployeeProfile, pk=entry["employee"])
                    att_date = entry.get("attendance_date") or timezone.localdate()
                    row = mark_attendance(
                        performed_by=request.user,
                        employee=employee,
                        attendance_date=att_date,
                        status=entry["status"],
                        notes=entry.get("notes") or "",
                        worked_hours=entry.get("worked_hours"),
                        overtime_hours=entry.get("overtime_hours"),
                    )
                    updated_rows.append(row)
        except (ValueError, DjangoValidationError) as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(
            {
                "updated_count": len(updated_rows),
                "results": EmployeeAttendanceSerializer(updated_rows, many=True, context={"request": request}).data,
            },
            status=status.HTTP_200_OK,
        )


class HrPayslipManualOverrideSerializer(serializers.Serializer):
    override_enabled = serializers.BooleanField(required=False, default=False)
    waive_absence_deduction = serializers.BooleanField(required=False, default=False)
    override_base_salary = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    override_overtime_hours = serializers.DecimalField(max_digits=6, decimal_places=2, required=False, allow_null=True)
    override_unpaid_leave_days = serializers.DecimalField(max_digits=5, decimal_places=1, required=False, allow_null=True)
    override_absent_days = serializers.DecimalField(max_digits=5, decimal_places=1, required=False, allow_null=True)
    override_advance_recovery = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    bonus_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    bonus_label = serializers.CharField(required=False, allow_blank=True, max_length=120)
    extra_deduction_amount = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    extra_deduction_label = serializers.CharField(required=False, allow_blank=True, max_length=120)
    override_reason = serializers.CharField(required=False, allow_blank=True, max_length=500)


class HrConfirmPayslipSerializer(serializers.Serializer):
    employee = serializers.IntegerField()
    year = serializers.IntegerField(required=False, allow_null=True)
    month = serializers.IntegerField(required=False, allow_null=True)
    attendance_from = serializers.DateField(required=False, allow_null=True)
    attendance_to = serializers.DateField(required=False, allow_null=True)
    confirm = serializers.BooleanField(required=False, default=False)
    preview_only = serializers.BooleanField(required=False, default=False)
    confirmation_note = serializers.CharField(required=False, allow_blank=True, max_length=500)
    manual_override = HrPayslipManualOverrideSerializer(required=False)


class AdminHrConfirmPayslipView(_AdminBase):
    def post(self, request):
        serializer = HrConfirmPayslipSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vd = serializer.validated_data
        employee = get_object_or_404(EmployeeProfile, pk=vd["employee"])

        if vd.get("preview_only"):
            try:
                assert_attendance_tracked_employee(employee)
                detail = build_monthly_attendance_sheet_detail(
                    employee=employee,
                    year=vd.get("year"),
                    month=vd.get("month"),
                    date_from=vd.get("attendance_from"),
                    date_to=vd.get("attendance_to"),
                    manual_override=vd.get("manual_override"),
                )
            except (ValueError, DjangoValidationError) as exc:
                raise serializers.ValidationError({"detail": str(exc)}) from exc
            return Response({"preview": detail}, status=status.HTTP_200_OK)

        try:
            sheet, detail = confirm_and_generate_salary_sheet(
                employee=employee,
                year=vd.get("year"),
                month=vd.get("month"),
                attendance_from=vd.get("attendance_from"),
                attendance_to=vd.get("attendance_to"),
                confirm=bool(vd.get("confirm")),
                manual_override=vd.get("manual_override"),
                confirmation_note=vd.get("confirmation_note") or "",
                require_attendance_tracked=True,
                performed_by=request.user,
            )
        except (ValueError, DjangoValidationError) as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        return Response(
            {
                "salary_sheet": SalarySheetSerializer(sheet, context={"request": request}).data,
                "detail": detail,
            },
            status=status.HTTP_200_OK,
        )


class HrLeavePatchSerializer(serializers.Serializer):
    action = serializers.ChoiceField(choices=[("APPROVE", "APPROVE"), ("REJECT", "REJECT")])
    reason = serializers.CharField(required=False, allow_blank=True)


class AdminHrLeaveRequestCreateSerializer(serializers.Serializer):
    employee = serializers.IntegerField()
    leave_type = serializers.IntegerField()
    start_date = serializers.DateField()
    end_date = serializers.DateField(required=False, allow_null=True)
    day_count = serializers.DecimalField(max_digits=5, decimal_places=1, required=False, allow_null=True)
    is_half_day = serializers.BooleanField(required=False, default=False)
    reason = serializers.CharField(required=False, allow_blank=True)
    notes = serializers.CharField(required=False, allow_blank=True)


class AdminHrLeaveRequestsListCreateView(_AdminBase):
    def get(self, request):
        qs = LeaveRequest.objects.select_related("employee", "leave_type").all().order_by("-created_at", "-id")
        status_value = request.query_params.get("status")
        employee_id = request.query_params.get("employee")
        is_half_day = request.query_params.get("is_half_day")
        if status_value:
            qs = qs.filter(status=status_value.strip().upper())
        if employee_id:
            qs = qs.filter(employee_id=employee_id)
        if is_half_day in {"1", "true", "TRUE", "yes", "YES"}:
            qs = qs.filter(day_count=Decimal("0.5"))
        results = list(qs[:200])
        return Response({"count": qs.count(), "results": LeaveRequestSerializer(results, many=True, context={"request": request}).data})

    def post(self, request):
        serializer = AdminHrLeaveRequestCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        vd = serializer.validated_data
        start_date = vd["start_date"]
        end_date = vd.get("end_date") or start_date
        is_half_day = bool(vd.get("is_half_day")) or (vd.get("day_count") == Decimal("0.5"))
        if is_half_day and end_date != start_date:
            raise serializers.ValidationError(
                {"end_date": "Half-day leave must be on a single date (start_date and end_date must match)."}
            )

        employee = get_object_or_404(EmployeeProfile, pk=vd["employee"])
        leave_type = get_object_or_404(LeaveType, pk=vd["leave_type"], is_active=True)

        payload = {
            "employee": employee,
            "leave_type": leave_type,
            "start_date": start_date,
            "end_date": end_date,
            "reason": vd.get("reason", ""),
            "notes": vd.get("notes", ""),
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
        except (ValueError, DjangoValidationError) as exc:
            raise serializers.ValidationError({"detail": str(exc)}) from exc

        _write_audit(
            actor=request.user,
            action_type="HR_LEAVE_REQUEST_CREATED_BY_ADMIN",
            model_name="LeaveRequest",
            object_id=leave_request.id,
            metadata={
                "employee_id": employee.id,
                "leave_type_id": leave_type.id,
                "start_date": str(start_date),
                "end_date": str(end_date),
                "day_count": str(leave_request.day_count),
                "is_half_day": is_half_day,
            },
        )
        return Response(LeaveRequestSerializer(leave_request, context={"request": request}).data, status=status.HTTP_201_CREATED)


class AdminHrLeaveRequestPatchView(_AdminBase):
    def patch(self, request, leave_request_id: int):
        serializer = HrLeavePatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        action = serializer.validated_data["action"]
        if action == "APPROVE":
            updated = approve_leave_request_action(performed_by=request.user, leave_request_id=leave_request_id)
        else:
            updated = reject_leave_request_action(performed_by=request.user, leave_request_id=leave_request_id, reason=serializer.validated_data.get("reason") or "")
        return Response(LeaveRequestSerializer(updated, context={"request": request}).data)


class HrExpensePatchSerializer(serializers.Serializer):
    action = serializers.ChoiceField(choices=[("APPROVE", "APPROVE"), ("REJECT", "REJECT")])
    reason = serializers.CharField(required=False, allow_blank=True)


class AdminHrExpenseClaimsListCreateView(_AdminBase):
    def get(self, request):
        qs = EmployeeExpenseClaim.objects.select_related("employee").all().order_by("-created_at", "-id")
        status_value = request.query_params.get("status")
        employee_id = request.query_params.get("employee")
        if status_value:
            qs = qs.filter(status=status_value.strip().upper())
        if employee_id:
            qs = qs.filter(employee_id=employee_id)
        results = list(qs[:200])
        return Response({"count": qs.count(), "results": EmployeeExpenseClaimSerializer(results, many=True, context={"request": request}).data})

    def post(self, request):
        serializer = EmployeeExpenseClaimSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        claim = serializer.save()
        return Response(EmployeeExpenseClaimSerializer(claim, context={"request": request}).data, status=status.HTTP_201_CREATED)


class AdminHrExpenseClaimPatchView(_AdminBase):
    def patch(self, request, expense_claim_id: int):
        serializer = HrExpensePatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        action = serializer.validated_data["action"]
        if action == "APPROVE":
            updated = approve_expense_claim_action(performed_by=request.user, expense_claim_id=expense_claim_id)
        else:
            updated = reject_expense_claim_action(performed_by=request.user, expense_claim_id=expense_claim_id, reason=serializer.validated_data.get("reason") or "")
        return Response(EmployeeExpenseClaimSerializer(updated, context={"request": request}).data)


class AdminHrPayrollView(_AdminBase):
    def get(self, request):
        from subscriptions.models import AuditLog

        period = PayrollPeriod.objects.order_by("-year", "-month", "-id").first()
        sheets_qs = (
            SalarySheet.objects
            .select_related("employee", "payroll_period", "posted_journal_entry")
            .prefetch_related("salary_payments", "lines")
            .order_by("-year", "-month", "-created_at", "-id")
        )
        employee_id = request.query_params.get("employee")
        year = request.query_params.get("year")
        month = request.query_params.get("month")
        if employee_id:
            sheets_qs = sheets_qs.filter(employee_id=employee_id)
        if year:
            sheets_qs = sheets_qs.filter(year=int(year))
        if month:
            sheets_qs = sheets_qs.filter(month=int(month))
        sheets = list(sheets_qs[:100])
        sheet_ids = [s.id for s in sheets]
        confirmation_audits: dict = {}
        if sheet_ids:
            for audit_row in (
                AuditLog.objects.filter(
                    model_name="SalarySheet",
                    object_id__in=sheet_ids,
                    metadata__event="ACCOUNTING_SALARY_SHEET_CONFIRMED",
                ).order_by("created_at", "id")
            ):
                confirmation_audits[audit_row.object_id] = audit_row

        today = timezone.localdate()
        payslips_due = []
        for emp in (
            EmployeeProfile.objects.filter(
                is_active=True,
                employment_type=EmploymentType.PERMANENT_MONTHLY,
            )
            .prefetch_related("salary_sheets")
            .order_by("name", "id")
        ):
            if not (emp.payroll_eligible or (emp.base_salary or Decimal("0.00")) > Decimal("0.00")):
                continue
            cycle = resolve_employee_payslip_cycle(emp, as_of=today)
            if cycle["due_status"] in {"DUE_TODAY", "OVERDUE"}:
                payslips_due.append(
                    {
                        "employee_id": emp.id,
                        "employee_code": emp.employee_code,
                        "name": emp.name,
                        "department": emp.department,
                        **cycle,
                    }
                )

        return Response(
            {
                "current_period": None if period is None else {"id": period.id, "code": period.code, "status": period.status},
                "salary_sheets": SalarySheetSerializer(
                    sheets,
                    many=True,
                    context={"request": request, "confirmation_audits": confirmation_audits},
                ).data,
                "payslips_due": payslips_due,
            }
        )

    def post(self, request):
        serializer = SalarySheetSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        sheet = serializer.save()
        return Response(SalarySheetSerializer(sheet, context={"request": request}).data, status=status.HTTP_201_CREATED)


class AdminHrSalaryPaymentsListCreateView(_AdminBase):
    def get(self, request):
        qs = SalaryPayment.objects.select_related(
            "salary_sheet", "salary_sheet__employee", "branch", "finance_account", "posted_journal_entry"
        ).order_by("-payment_date", "-id")
        employee_id = request.query_params.get("employee")
        year = request.query_params.get("year")
        month = request.query_params.get("month")
        if employee_id:
            qs = qs.filter(salary_sheet__employee_id=employee_id)
        if year:
            qs = qs.filter(salary_sheet__year=int(year))
        if month:
            qs = qs.filter(salary_sheet__month=int(month))
        results = list(qs[:200])
        return Response({"count": len(results), "results": SalaryPaymentSerializer(results, many=True, context={"request": request}).data})

    def post(self, request):
        serializer = SalaryPaymentSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        payment = serializer.save()
        record_salary_payment(performed_by=request.user, salary_payment=payment)
        return Response(SalaryPaymentSerializer(payment, context={"request": request}).data)


class AdminHrStaffWorkSheetView(_AdminBase):
    """Unified Staff Work Sheet for Admin Staff Profile (Case B + Case A + Advances + Cash/UPI + Salary)."""

    def get(self, request, employee_id: int):
        from service_desk.services.maintenance_service import build_employee_work_sheet

        try:
            payload = build_employee_work_sheet(employee_id=employee_id)
        except EmployeeProfile.DoesNotExist:
            return Response({"detail": "Staff member not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response(payload)
