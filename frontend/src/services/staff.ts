import { apiFetch } from "@/lib/api";
import { downloadAuthenticatedFile } from "@/lib/export/auth-download";
import { request } from "@/services/api";

export type StaffUser = {
  id: number;
  username: string;
  role: string;
  phone?: string;
  email?: string;
  display_name?: string;
  staff_profile_id?: number;
  login_enabled?: boolean;
  profile_photo_url?: string | null;
  signature_url?: string | null;
  signature_updated_at?: string | null;
};

export type StaffProfile = {
  id: number;
  employee_code: string;
  name: string;
  phone?: string;
  designation?: string;
  department?: string;
  joining_date?: string;
  base_salary?: string | null;
  employment_type?: string;
  branch_name?: string;
  is_active?: boolean;
  profile_photo_url?: string | null;
  signature_url?: string | null;
  signature_updated_at?: string | null;
};

export type StaffProfilePayload = {
  user: StaffUser;
  profile: StaffProfile;
  crm_party?: { party_id: number; party_no: string; display_name: string } | null;
};

export type StaffAttendanceRow = {
  id: number;
  attendance_date: string;
  status: string;
  worked_hours?: string;
  overtime_hours?: string;
  notes?: string;
};

export type StaffAttendancePayload = {
  attendance_required?: boolean;
  employment_type?: string;
  today: StaffAttendanceRow | null;
  counts: Record<string, number>;
  results: StaffAttendanceRow[];
};

export type StaffPayslip = {
  id: number;
  year: number;
  month: number;
  gross_amount: string;
  deductions_amount: string;
  net_amount: string;
  status: string;
  payment_total?: string;
  outstanding_amount?: string;
  payroll_period_code?: string;
  lines?: Array<{ id: number; component_name: string; component_type: string; amount: string }>;
};

export type StaffSalarySummary = {
  base_salary: string;
  employment_type: string;
  salary_effective_from?: string | null;
  latest_payslip: StaffPayslip | null;
  recent_payslips: StaffPayslip[];
  salary_payment_count: number;
};

export type StaffDashboardPayload = {
  profile: StaffProfilePayload;
  today_attendance: StaffAttendanceRow | null;
  salary_summary: StaffSalarySummary;
  reports: Record<string, number>;
  latest_payslip_id?: number | null;
};

export type StaffReportsPayload = {
  employee_id: number;
  attendance_count: number;
  payslip_count: number;
  salary_payment_count: number;
  salary_paid_amount: string;
  read_only: boolean;
};

export type StaffTask = {
  id: number;
  assigned_to: number;
  assigned_to_name: string;
  title: string;
  description: string;
  priority: "LOW" | "MEDIUM" | "HIGH";
  status: "OPEN" | "IN_PROGRESS" | "DONE" | "CANCELLED";
  due_date: string | null;
  completion_note: string;
  completed_at: string | null;
  created_at: string;
};

export type StaffTaskPayload = {
  count: number;
  results: StaffTask[];
};

export type AdminStaffIdentity = {
  id: number;
  user_id: number;
  username: string;
  employee: number;
  employee_name: string;
  employee_code: string;
  login_enabled: boolean;
  temporary_password_last_set_at?: string | null;
  temporary_password?: string | null;
};

export type AdminStaffCreateInput = {
  employee?: number;
  name: string;
  phone: string;
  email?: string;
  username: string;
  temporary_password?: string;
  designation?: string;
  department?: string;
  branch?: number | null;
  joining_date: string;
  base_salary?: string | null;
  login_enabled?: boolean;
};

export function getStaffDashboard() {
  return request<StaffDashboardPayload>("/staff/dashboard/");
}

export function getStaffWorkSheet() {
  return apiFetch<import("@/services/admin-hr").StaffWorkSheetPayload>("/staff/work-sheet/");
}

export function getStaffProfile() {
  return request<StaffProfilePayload>("/staff/profile/");
}

export function updateStaffProfile(payload: { name?: string; phone?: string; email?: string }) {
  return apiFetch<StaffProfilePayload>("/staff/profile/", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function getStaffAttendance(params?: { year?: number; month?: number }) {
  const search = new URLSearchParams();
  if (params?.year) search.set("year", String(params.year));
  if (params?.month) search.set("month", String(params.month));
  const qs = search.toString();
  return request<StaffAttendancePayload>(`/staff/attendance/${qs ? `?${qs}` : ""}`);
}

export function getStaffPayslips() {
  return request<{ results: StaffPayslip[] }>("/staff/payslips/");
}

export function getStaffPayslip(id: number) {
  return request<StaffPayslip>(`/staff/payslips/${id}/`);
}

export function getStaffSalarySummary() {
  return request<StaffSalarySummary>("/staff/salary-summary/");
}

export function getStaffReports() {
  return request<StaffReportsPayload>("/staff/reports/");
}

export function getStaffTasks(status?: string) {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  return request<StaffTaskPayload>(`/staff/tasks/${query}`);
}

export function completeStaffTask(
  taskId: number,
  payload: { status?: "IN_PROGRESS" | "DONE"; note?: string } = {}
) {
  return request<StaffTask>(`/staff/tasks/${taskId}/complete/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function staffCheckIn(note?: string) {
  return request<{ detail: string; attendance_date: string; status: string }>(
    "/staff/attendance/",
    {
      method: "POST",
      body: JSON.stringify({ note: note ?? "" }),
    }
  );
}

export function listAdminStaffIdentities() {
  return request<{ results: AdminStaffIdentity[] }>("/admin/staff-identities/");
}

export function createAdminStaffIdentity(input: AdminStaffCreateInput) {
  return request<AdminStaffIdentity>("/admin/staff-identities/", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateAdminStaffLogin(id: number, login_enabled: boolean) {
  return request<AdminStaffIdentity>(`/admin/staff-identities/${id}/`, {
    method: "PATCH",
    body: JSON.stringify({ login_enabled }),
  });
}

export function resetAdminStaffLoginPassword(id: number, temporary_password?: string) {
  return request<AdminStaffIdentity>(`/admin/staff-identities/${id}/reset-password/`, {
    method: "POST",
    body: JSON.stringify(temporary_password ? { temporary_password } : {}),
  });
}

export type StaffLeaveType = {
  id: number;
  code: string;
  name: string;
  is_paid: boolean;
  annual_allowance_days: string | null;
  is_active: boolean;
};

export type StaffLeaveRequest = {
  id: number;
  request_no: string;
  employee?: number;
  employee_name?: string;
  leave_type: number;
  leave_type_name?: string;
  leave_type_code?: string;
  leave_type_is_paid?: boolean;
  start_date: string;
  end_date: string;
  day_count: string;
  is_half_day?: boolean;
  status: string;
  reason: string;
  cancel_reason?: string;
};

export type StaffLeaveBalanceRow = {
  leave_type_id: number;
  leave_type_code: string;
  leave_type_name: string;
  is_paid: boolean;
  annual_allowance_days: string | null;
  earned_to_date: string | null;
  taken_this_year: string;
  pending_approval: string;
  available_now: string | null;
  remaining_this_year: string | null;
};

export function getStaffLeaveTypes() {
  return request<{ results: StaffLeaveType[] }>("/staff/leave-types/");
}

export function getStaffLeaveRequests() {
  return request<{ results: StaffLeaveRequest[] }>("/staff/leave-requests/");
}

export function createStaffLeaveRequest(payload: {
  leave_type: number;
  start_date: string;
  end_date?: string;
  day_count?: string;
  is_half_day?: boolean;
  reason?: string;
}) {
  return request<StaffLeaveRequest>("/staff/leave-requests/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function cancelStaffLeaveRequest(id: number, reason?: string) {
  return request<StaffLeaveRequest>(`/staff/leave-requests/${id}/cancel/`, {
    method: "POST",
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

export function getStaffLeaveBalance() {
  return request<{ year: number; results: StaffLeaveBalanceRow[] }>("/staff/leave-balance/");
}

export function downloadStaffPayslipPdf(payslipId: number, fallbackFilename = "payslip.pdf") {
  return downloadAuthenticatedFile(`/staff/payslips/${payslipId}/pdf/`, fallbackFilename);
}
