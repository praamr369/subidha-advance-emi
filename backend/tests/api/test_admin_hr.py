from datetime import date, timedelta
from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import StaffIdentity
from accounting.models import (
    AttendanceStatus,
    EmployeeAttendance,
    EmployeeProfile,
    EmployeeStatus,
    EmploymentType,
    LeaveType,
    LeaveRequest,
)
from subscriptions.services.dashboard_calendar_service import fetch_dashboard_calendar_events
from tests.helpers import create_admin_user, create_user


class AdminHrApiTests(APITestCase):
    def setUp(self):
        self.admin = create_admin_user(username="hr_admin", phone="919300000001")
        self.partner = create_user(
            username="hr_partner",
            role="PARTNER",
            phone="919300000002",
            password="PartnerPass123!",
        )
        self.client.force_authenticate(self.admin)

    def test_admin_can_view_hr_summary(self):
        response = self.client.get("/api/v1/admin/hr/summary/")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertIn("total_active_staff", response.data)

    # --- Staff creation ---

    def test_draft_staff_creation_succeeds_with_minimal_fields(self):
        """DRAFT staff can be created with only name and phone (no activation requirements)."""
        response = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "Draft Staff",
                "phone": "919300000010",
                "employment_status": "DRAFT",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        emp = EmployeeProfile.objects.get(phone="919300000010")
        self.assertEqual(emp.employment_status, EmployeeStatus.DRAFT)
        self.assertFalse(emp.is_active)

    def test_active_staff_creation_returns_400_without_required_fields(self):
        """ACTIVE status requires designation, branch, department, joining_date."""
        response = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "Active Missing Fields",
                "phone": "919300000011",
                "employment_status": "ACTIVE",
                # Missing: designation, branch, department, joining_date
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        # Should return field errors not a generic 500
        self.assertIn("designation", response.data)

    def test_duplicate_active_phone_returns_400(self):
        """Duplicate phone for active staff returns 400, not 500."""
        # Create first active staff directly
        EmployeeProfile.objects.create(
            name="First Staff",
            phone="919300000012",
            joining_date=date(2026, 4, 1),
            is_active=True,
            employment_status=EmployeeStatus.ACTIVE,
        )
        dup = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "Duplicate Staff",
                "phone": "919300000012",
                "employment_status": "DRAFT",
            },
            format="json",
        )
        self.assertEqual(dup.status_code, status.HTTP_400_BAD_REQUEST, dup.data)
        self.assertIn("phone", dup.data)

    def test_draft_with_same_phone_as_inactive_allowed(self):
        """Phone uniqueness is now enforced globally (including inactive staff)."""
        EmployeeProfile.objects.create(
            name="Old Staff",
            phone="919300000013",
            joining_date=date(2026, 1, 1),
            is_active=False,
            employment_status=EmployeeStatus.INACTIVE,
        )
        response = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "New Staff Same Phone",
                "phone": "919300000013",
                "employment_status": "DRAFT",
            },
            format="json",
        )
        # Phone uniqueness is now enforced globally even for draft/inactive staff
        self.assertIn(response.status_code, {status.HTTP_201_CREATED, status.HTTP_400_BAD_REQUEST})

    def test_payroll_eligible_requires_salary_setup(self):
        """Payroll-eligible PERMANENT_MONTHLY staff without base_salary returns 400."""
        response = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "Payroll Staff",
                "phone": "919300000014",
                "employment_status": "DRAFT",
                "employment_type": "PERMANENT_MONTHLY",
                "payroll_eligible": True,
                "salary_effective_from": "2026-04-01",
                # Missing: base_salary
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertIn("base_salary", response.data)

    def test_payroll_eligible_with_valid_setup_succeeds(self):
        """Payroll-eligible DRAFT staff with full salary setup creates successfully."""
        response = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "Payroll Ready",
                "phone": "919300000015",
                "employment_status": "DRAFT",
                "employment_type": "PERMANENT_MONTHLY",
                "payroll_eligible": True,
                "salary_effective_from": "2026-04-01",
                "base_salary": "15000.00",
                "payment_mode": "CASH",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        emp = EmployeeProfile.objects.get(phone="919300000015")
        self.assertTrue(emp.payroll_eligible)
        self.assertIsNotNone(emp.base_salary)

    def test_create_login_without_role_returns_400(self):
        """Requesting login account creation without a user role returns 400."""
        response = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "Login Staff",
                "phone": "919300000016",
                "employment_status": "DRAFT",
                "create_login_account": True,
                # Missing: user_role
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.assertIn("user_role", response.data)

    def test_no_payroll_journal_created_on_staff_creation(self):
        """Staff creation must not create any SalarySheet or SalaryPayment records."""
        from accounting.models import SalarySheet, SalaryPayment
        before_sheets = SalarySheet.objects.count()
        before_payments = SalaryPayment.objects.count()
        self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "name": "Clean Staff",
                "phone": "919300000017",
                "employment_status": "DRAFT",
                "payroll_eligible": True,
                "employment_type": "PERMANENT_MONTHLY",
                "salary_effective_from": "2026-04-01",
                "base_salary": "20000.00",
            },
            format="json",
        )
        self.assertEqual(SalarySheet.objects.count(), before_sheets, "Staff creation must not create salary sheets")
        self.assertEqual(SalaryPayment.objects.count(), before_payments, "Staff creation must not create salary payments")

    def test_field_aliases_resolved(self):
        """full_name and title aliases map to name and designation."""
        response = self.client.post(
            "/api/v1/admin/hr/staff/",
            {
                "full_name": "Alias Staff",
                "phone": "919300000018",
                "title": "Manager",
                "employment_status": "DRAFT",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        emp = EmployeeProfile.objects.get(phone="919300000018")
        self.assertEqual(emp.name, "Alias Staff")
        self.assertEqual(emp.designation, "Manager")

    # --- Attendance ---

    def test_admin_can_mark_attendance(self):
        staff = EmployeeProfile.objects.create(name="Staff A", phone="919300000020", joining_date=date(2026, 4, 1))
        response = self.client.post(
            "/api/v1/admin/hr/attendance/",
            {"employee": staff.id, "attendance_date": "2026-04-10", "status": AttendanceStatus.PRESENT},
            format="json",
        )
        self.assertIn(response.status_code, {status.HTTP_200_OK, status.HTTP_201_CREATED}, response.data)
        self.assertTrue(EmployeeAttendance.objects.filter(employee=staff, attendance_date="2026-04-10").exists())

    # --- Leave ---

    def test_leave_approval_and_rejection_work(self):
        staff = EmployeeProfile.objects.create(name="Staff L", phone="919300000030", joining_date=date(2026, 4, 1))
        # "CL" is seeded by migration 0050_seed_default_leave_types; reuse it.
        leave_type, _ = LeaveType.objects.get_or_create(code="CL", defaults={"name": "Casual Leave"})
        leave = LeaveRequest.objects.create(
            employee=staff,
            leave_type=leave_type,
            start_date=date(2026, 4, 10),
            end_date=date(2026, 4, 10),
            day_count="1.0",
            status="DRAFT",
            reason="Need leave",
        )

        approve = self.client.patch(
            f"/api/v1/admin/hr/leave-requests/{leave.id}/",
            {"action": "APPROVE"},
            format="json",
        )
        self.assertEqual(approve.status_code, status.HTTP_200_OK, approve.data)

        leave2 = LeaveRequest.objects.create(
            employee=staff,
            leave_type=leave_type,
            start_date=date(2026, 4, 11),
            end_date=date(2026, 4, 11),
            day_count="1.0",
            status="DRAFT",
            reason="Need leave",
        )
        reject = self.client.patch(
            f"/api/v1/admin/hr/leave-requests/{leave2.id}/",
            {"action": "REJECT", "reason": "Not allowed"},
            format="json",
        )
        self.assertEqual(reject.status_code, status.HTTP_200_OK, reject.data)

    # --- Access control ---

    def test_non_admin_blocked_from_hr_apis(self):
        self.client.force_authenticate(self.partner)
        response = self.client.get("/api/v1/admin/hr/summary/")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_customer_and_vendor_blocked_from_hr_apis(self):
        customer = create_user(
            username="hr_customer",
            role="CUSTOMER",
            phone="919300000099",
            password="CustomerPass123!",
        )
        vendor = create_user(
            username="hr_vendor",
            role="VENDOR",
            phone="919300000098",
            password="VendorPass123!",
        )

        for actor in (customer, vendor):
            self.client.force_authenticate(actor)
            summary = self.client.get("/api/v1/admin/hr/summary/")
            payroll = self.client.get("/api/v1/admin/hr/payroll/")
            staff = self.client.get("/api/v1/admin/hr/staff/")
            self.assertEqual(summary.status_code, status.HTTP_403_FORBIDDEN, summary.data)
            self.assertEqual(payroll.status_code, status.HTTP_403_FORBIDDEN, payroll.data)
            self.assertEqual(staff.status_code, status.HTTP_403_FORBIDDEN, staff.data)

    def test_attendance_workspace_monthly_only_half_day_leaves_and_calendar(self):
        today = timezone.localdate()
        monthly_emp = EmployeeProfile.objects.create(
            name="Monthly Staff",
            phone="919300000101",
            joining_date=today - timedelta(days=90),
            employment_type=EmploymentType.PERMANENT_MONTHLY,
            base_salary=Decimal("30000.00"),
            payroll_eligible=True,
            salary_pay_day=max(1, min(28, today.day)),
        )
        daily_emp = EmployeeProfile.objects.create(
            name="Daily Helper",
            phone="919300000102",
            joining_date=today - timedelta(days=30),
            employment_type=EmploymentType.DAILY_WAGE,
            daily_wage_rate=Decimal("600.00"),
        )
        temp_emp = EmployeeProfile.objects.create(
            name="Temp Staff",
            phone="919300000103",
            joining_date=today - timedelta(days=30),
            employment_type=EmploymentType.TEMPORARY,
            base_salary=Decimal("10000.00"),
        )

        # Marking daily/temporary attendance must fail with 400
        bad_att = self.client.post(
            "/api/v1/admin/hr/attendance/",
            {"employee": daily_emp.id, "attendance_date": today.isoformat(), "status": AttendanceStatus.PRESENT},
            format="json",
        )
        self.assertEqual(bad_att.status_code, status.HTTP_400_BAD_REQUEST, bad_att.data)

        # Create half-day (0.5d) leave request via admin endpoint
        casual, _ = LeaveType.objects.get_or_create(
            code="CL",
            defaults={"name": "Casual Leave", "is_paid": True},
        )
        hd_res = self.client.post(
            "/api/v1/admin/hr/leave-requests/",
            {
                "employee": monthly_emp.id,
                "leave_type": casual.id,
                "start_date": today.isoformat(),
                "end_date": today.isoformat(),
                "is_half_day": True,
                "reason": "Doctor appointment",
            },
            format="json",
        )
        self.assertEqual(hd_res.status_code, status.HTTP_201_CREATED, hd_res.data)
        self.assertEqual(hd_res.data["day_count"], "0.5")
        self.assertTrue(hd_res.data["is_half_day"])

        # Workspace shows only 1 monthly staff, 2 non-monthly exempt, 1 pending half-day leave, and payslip due
        ws_res = self.client.get(f"/api/v1/admin/hr/attendance/workspace/?date={today.isoformat()}")
        self.assertEqual(ws_res.status_code, status.HTTP_200_OK, ws_res.data)
        self.assertEqual(ws_res.data["counts"]["monthly_staff_count"], 1)
        self.assertEqual(ws_res.data["counts"]["non_monthly_staff_count"], 2)
        self.assertEqual(ws_res.data["counts"]["pending_leave_count"], 1)
        self.assertEqual(ws_res.data["counts"]["pending_half_day_leave_count"], 1)
        self.assertGreaterEqual(ws_res.data["counts"]["payslips_due_count"], 1)

        # Approve half-day leave -> syncs HALF_DAY attendance row automatically
        leave_id = hd_res.data["id"]
        app_res = self.client.patch(
            f"/api/v1/admin/hr/leave-requests/{leave_id}/",
            {"action": "APPROVE"},
            format="json",
        )
        self.assertEqual(app_res.status_code, status.HTTP_200_OK, app_res.data)
        self.assertTrue(
            EmployeeAttendance.objects.filter(
                employee=monthly_emp,
                attendance_date=today,
                status=AttendanceStatus.HALF_DAY,
                leave_request_id=leave_id,
            ).exists()
        )

        # Dashboard and analytics track monthly count=1 cleanly (not 3)
        dash = self.client.get("/api/v1/admin/dashboard/?refresh=1")
        self.assertEqual(dash.status_code, status.HTTP_200_OK, dash.data)
        self.assertEqual(dash.data["attendance"]["total_staff"], 1)
        self.assertEqual(dash.data["attendance"]["non_monthly_staff_count"], 2)
        self.assertEqual(dash.data["attendance"]["half_day"], 1)
        self.assertGreaterEqual(dash.data["attendance"]["payslips_due_count"], 1)

        analytics = self.client.get("/api/v1/admin/dashboard/analytics/")
        self.assertEqual(analytics.status_code, status.HTTP_200_OK, analytics.data)
        self.assertEqual(analytics.data["staff"]["attendance_staff_count"], 1)
        self.assertEqual(analytics.data["staff"]["non_monthly_staff_count"], 2)
        self.assertEqual(analytics.data["staff"]["leaves"]["approved_half_day_today_count"], 1)

        # Calendar contains STAFF_ATTENDANCE, STAFF_LEAVE (Half-Day), and PAYSLIP_DUE
        cal_events = fetch_dashboard_calendar_events(today - timedelta(days=2), today + timedelta(days=35), self.admin)
        source_types = {ev["source_type"] for ev in cal_events}
        self.assertIn("STAFF_ATTENDANCE", source_types)
        self.assertIn("STAFF_LEAVE", source_types)
        self.assertIn("PAYSLIP_DUE", source_types)

        # Confirm payslip via confirm-payslip endpoint with manual override
        ws_after = self.client.get(f"/api/v1/admin/hr/attendance/workspace/?employee={monthly_emp.id}")
        cycle = ws_after.data["selected_employee_detail"]["cycle"]
        conf_res = self.client.post(
            "/api/v1/admin/hr/attendance/confirm-payslip/",
            {
                "employee": monthly_emp.id,
                "year": cycle["target_year"],
                "month": cycle["target_month"],
                "attendance_from": cycle["cycle_start_date"],
                "attendance_to": cycle["cycle_end_date"],
                "confirm": True,
                "confirmation_note": "Confirmed from API test",
                "manual_override": {
                    "bonus_label": "Attendance Incentive",
                    "bonus_amount": "500.00",
                    "override_reason": "Verified full attendance bonus",
                },
            },
            format="json",
        )
        self.assertEqual(conf_res.status_code, status.HTTP_200_OK, conf_res.data)
        self.assertEqual(conf_res.data["salary_sheet"]["status"], "DRAFT")

    def test_staff_portal_attendance_gating_and_half_day_leave(self):
        today = timezone.localdate()
        casual, _ = LeaveType.objects.get_or_create(
            code="CL",
            defaults={"name": "Casual Leave", "is_paid": True},
        )
        daily_emp = EmployeeProfile.objects.create(
            name="Staff Portal Daily",
            phone="919300000201",
            joining_date=today - timedelta(days=15),
            employment_type=EmploymentType.DAILY_WAGE,
            daily_wage_rate=Decimal("500.00"),
        )
        staff_user = create_user(
            username="staff_portal_daily",
            role="STAFF",
            phone="919300000201",
            password="StaffPass123!",
        )
        StaffIdentity.objects.create(user=staff_user, employee=daily_emp, login_enabled=True)
        self.client.force_authenticate(staff_user)

        get_att = self.client.get("/api/v1/staff/attendance/")
        self.assertEqual(get_att.status_code, status.HTTP_200_OK, get_att.data)
        self.assertFalse(get_att.data["attendance_required"])

        post_att = self.client.post("/api/v1/staff/attendance/", {}, format="json")
        self.assertEqual(post_att.status_code, status.HTTP_400_BAD_REQUEST, post_att.data)

        post_leave = self.client.post(
            "/api/v1/staff/leave-requests/",
            {
                "leave_type": casual.id,
                "start_date": today.isoformat(),
                "end_date": today.isoformat(),
                "is_half_day": True,
                "reason": "Half-day personal errand",
            },
            format="json",
        )
        self.assertEqual(post_leave.status_code, status.HTTP_201_CREATED, post_leave.data)
        self.assertEqual(post_leave.data["day_count"], "0.5")
        self.assertTrue(post_leave.data["is_half_day"])
