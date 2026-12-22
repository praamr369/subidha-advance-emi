import { apiFetch, toArray } from "@/lib/api";
import { downloadAuthenticatedFile } from "@/lib/export/auth-download";

export type HrSummary = {
  as_of: string;
  total_active_staff: number;
  total_all_active_staff?: number;
  non_monthly_staff_count?: number;
  today_present: number;
  today_half_day?: number;
  today_absent: number;
  today_on_leave?: number;
  today_not_marked?: number;
  attendance_rate?: number;
  pending_leave_requests: number;
  half_day_leaves_pending?: number;
  approved_leaves_today?: number;
  half_day_leaves_today?: number;
  pending_expense_claims: number;
  payroll_pending: number;
  salary_payment_pending: number;
  payslips_due_count?: number;
  payslips_overdue_count?: number;
  next_payslip_generate_date?: string | null;
  branch_assignment_summary: Array<{ branch_id: number | null; count: number }>;
  counter_assignment_summary: Array<{ branch_id: number | null; assigned_count: number }>;
};

export type HrOption = { value: string; label: string };

export type HrStaffAdvanceRecovery = {
  id: number;
  recovery_date: string;
  amount: string;
  recovery_source: "CASH" | "SALARY_DEDUCTION";
  finance_account: number | null;
  finance_account_name?: string | null;
  salary_sheet: number | null;
  salary_sheet_period?: string | null;
  reference_no: string;
  journal_entry_no?: string | null;
};

export type HrStaffAdvance = {
  id: number; employee: number; employee_name: string; employee_code: string;
  request_date: string; amount: string; recovered_amount: string; outstanding_amount: string;
  reason: string; status: string; finance_account: number | null; finance_account_name?: string | null;
  reference_no: string; journal_entry_no?: string | null;
  recoveries?: HrStaffAdvanceRecovery[];
};

export async function listHrStaffAdvances() {
  return apiFetch<{ count: number; results: HrStaffAdvance[] }>("/admin/hr/staff-advances/");
}

export async function createHrStaffAdvance(payload: {
  employee: number;
  request_date: string;
  amount: string;
  reason: string;
  notes?: string;
  maintenance_order?: number | null;
  production_job?: number | null;
}) {
  return apiFetch<HrStaffAdvance>("/admin/hr/staff-advances/", { method: "POST", body: payload });
}

export async function approveHrStaffAdvance(id: number) {
  return apiFetch<HrStaffAdvance>(`/admin/hr/staff-advances/${id}/approve/`, { method: "POST", body: {} });
}

export async function disburseHrStaffAdvance(id: number, payload: { finance_account: number; disbursement_date: string; reference_no?: string }) {
  return apiFetch<HrStaffAdvance>(`/admin/hr/staff-advances/${id}/disburse/`, { method: "POST", body: payload });
}

export async function recoverHrStaffAdvance(id: number, payload: { finance_account: number; recovery_date: string; amount: string; reference_no?: string }) {
  return apiFetch<HrStaffAdvance>(`/admin/hr/staff-advances/${id}/recover/`, { method: "POST", body: payload });
}

export type HrStaffOptions = {
  employment_statuses: HrOption[];
  employment_types: HrOption[];
  payment_modes: HrOption[];
  user_roles: HrOption[];
  departments: HrOption[];
  roles_titles: HrOption[];
  attendance_policies: HrOption[];
  shifts: HrOption[];
  weekly_offs: HrOption[];
  cost_centers: HrOption[];
  kyc_statuses: HrOption[];
  kyc_types: HrOption[];
  emergency_relations: HrOption[];
  payroll_accounting: { enabled: boolean; message: string };
  unsupported_profile_fields?: Array<{ field: string; reason: string }>;
};

export type HrStaff = {
  id: number;
  employee_code: string;
  name: string;
  phone: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  allowed_branches?: number[];
  allowed_branch_details?: Array<{ id: number; code: string; name: string }>;
  designation?: string;
  department?: string;
  employment_status?: string;
  employment_type?: string;
  weekly_off?: string;
  reporting_manager?: string;
  work_location?: string;
  probation_end_date?: string | null;
  attendance_policy?: string;
  shift_name?: string;
  salary_effective_from?: string | null;
  salary_pay_day?: number | null;
  temporary_contract_end_date?: string | null;
  daily_wage_rate?: string | null;
  hourly_wage_rate?: string | null;
  piece_rate_amount?: string | null;
  piece_rate_unit_label?: string;
  payroll_eligible?: boolean;
  payment_mode?: string;
  bank_account_name?: string;
  bank_account_number?: string;
  bank_ifsc?: string;
  upi_id?: string;
  kyc_id_type?: string;
  kyc_id_number?: string;
  kyc_verified?: boolean;
  address?: string;
  emergency_contact_name?: string;
  emergency_contact_relation?: string;
  emergency_contact_phone?: string;
  cost_center_code?: string;
  payroll_expense_account?: number | null;
  deactivation_reason?: string;
  deactivated_at?: string | null;
  deactivated_by?: number | null;
  profile_ready?: boolean;
  employment_ready?: boolean;
  payroll_ready?: boolean;
  attendance_ready?: boolean;
  documents_ready?: boolean;
  access_ready?: boolean;
  login_created?: boolean;
  readiness_warnings?: string[];
  pay_basis?: string;
  salary_type?: string;
  notes?: string;
  profile_photo_url?: string | null;
  signature_url?: string | null;
  signature_updated_at?: string | null;
  joining_date: string;
  base_salary?: string | null;
  standard_daily_hours?: string | null;
  overtime_rate_per_hour?: string | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
};

export type HrStaffDocument = {
  id: number;
  employee: number;
  employee_name: string;
  employee_code: string;
  document_type: string;
  title: string;
  document_no: string;
  file_url?: string | null;
  status: string;
  notes: string;
  uploaded_by_username?: string | null;
  created_at: string;
  updated_at?: string;
};

export type HrAttendance = {
  id: number;
  employee: number;
  employee_name: string;
  employee_code?: string;
  employee_department?: string;
  employee_employment_type?: string;
  attendance_date: string;
  status: string;
  worked_hours: string;
  overtime_hours: string;
  leave_request?: number | null;
  leave_request_no?: string | null;
  leave_request_status?: string | null;
  leave_type_name?: string | null;
  leave_is_paid?: boolean | null;
  leave_day_count?: string | null;
  is_half_day_leave?: boolean;
  notes: string;
};

export type HrLeaveRequest = {
  id: number;
  request_no: string;
  employee: number;
  employee_name: string;
  employee_code?: string;
  employee_employment_type?: string;
  attendance_tracked?: boolean;
  branch_name?: string | null;
  leave_type: number;
  leave_type_name: string;
  leave_type_code?: string;
  leave_type_is_paid?: boolean;
  start_date: string;
  end_date: string;
  day_count: string;
  is_half_day?: boolean;
  status: string;
  reason: string;
  notes?: string;
  rejection_reason?: string;
  created_at?: string;
};

export type HrExpenseClaim = {
  id: number;
  claim_no: string;
  employee: number;
  employee_name: string;
  claim_date: string;
  amount: string;
  status: string;
  purpose: string;
  notes: string;
};

export type HrSalarySheetLine = {
  id: number;
  component_name: string;
  component_type: "EARNING" | "DEDUCTION";
  source_type: string;
  source_reference: string;
  quantity: string;
  rate: string;
  amount: string;
  notes: string;
  sort_order: number;
};

export type HrPayrollSheet = {
  id: number;
  employee: number;
  employee_name: string;
  employee_code: string;
  employee_phone?: string;
  employee_designation?: string;
  employee_department?: string;
  payroll_period?: number;
  payroll_period_code?: string;
  payroll_period_status?: string;
  year: number;
  month: number;
  gross_amount: string;
  deductions_amount: string;
  net_amount: string;
  status: string;
  payment_total?: string;
  outstanding_amount?: string;
  manual_override_summary?: {
    confirmed_at: string;
    manual_override_applied: boolean;
    override_reason: string;
    confirmation_note: string;
    override_changes: Array<Record<string, string>>;
    attendance_from?: string | null;
    attendance_to?: string | null;
  } | null;
  lines?: HrSalarySheetLine[];
  created_at?: string;
  updated_at?: string;
};

export type HrSalaryPayment = {
  id: number;
  salary_sheet: number;
  salary_sheet_employee_id?: number;
  salary_sheet_employee_name?: string;
  salary_sheet_employee_code?: string;
  salary_sheet_employee_phone?: string;
  salary_sheet_year?: number;
  salary_sheet_month?: number;
  payment_date: string;
  amount: string;
  branch_name?: string | null;
  finance_account_name?: string | null;
  reference_no?: string;
  posted_journal_entry_no?: string | null;
  created_at?: string;
};

export type AdminAuditEntry = {
  id: number;
  action_type: string;
  model_name: string;
  object_id: string;
  performed_by?: number | null;
  performed_by_username?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
};

export async function getHrSummary(branchId?: string | number) {
  return apiFetch<HrSummary>(`/admin/hr/summary/${queryString({ branch: branchId })}`);
}

export async function getAdminAuditTimeline(modelName: string, objectId: number | string) {
  const payload = await apiFetch<AdminAuditEntry[] | { results?: AdminAuditEntry[] }>(`/admin/audit-logs/timeline/${encodeURIComponent(modelName)}/${encodeURIComponent(String(objectId))}/`);
  return toArray<AdminAuditEntry>(payload).map((entry) => ({
    ...entry,
    metadata: entry.metadata ?? {},
  }));
}

export async function getHrStaffOptions() {
  return apiFetch<HrStaffOptions>("/admin/hr/staff/options/");
}

type StaffListParams = {
  q?: string;
  is_active?: string;
  status?: string;
  employment_status?: string;
  department?: string;
  employment_type?: string;
  branch?: string | number;
  payroll_ready?: string;
  payroll_eligible?: string;
  kyc_verified?: string;
};

function queryString(params: Record<string, string | number | undefined | null> = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : "";
}

export async function listHrStaff(params: StaffListParams = {}) {
  return apiFetch<{ count: number; results: HrStaff[] }>(`/admin/hr/staff/${queryString(params)}`);
}

export async function getHrStaff(staffId: number | string) {
  return apiFetch<HrStaff>(`/admin/hr/staff/${staffId}/`);
}

export type HrStaffCreatePayload = {
  full_name?: string;
  name: string;
  phone: string;
  email?: string;
  user_role?: "STAFF";
  username?: string;
  temporary_password?: string;
  branch?: number | null;
  allowed_branches?: number[];
  cash_counter?: number | null;
  joining_date?: string | null;
  is_active?: boolean;
  employment_status?: "DRAFT" | "ONBOARDING" | "ACTIVE" | "INACTIVE";
  base_salary?: string | null;
  designation?: string;
  title?: string;
  department?: string;
  employment_type?:
    | "PERMANENT_MONTHLY"
    | "TEMPORARY"
    | "DAILY_WAGE"
    | "HOURLY"
    | "PIECE_RATE"
    | "MANUFACTURING"
    | "SERVICE";
  staff_type?: string;
  reporting_manager?: string;
  work_location?: string;
  probation_end_date?: string | null;
  attendance_policy?: string;
  shift_name?: string;
  shift?: string;
  weekly_off?: string;
  salary_effective_from?: string | null;
  salary_effective_date?: string | null;
  temporary_contract_end_date?: string | null;
  daily_wage_rate?: string | null;
  hourly_wage_rate?: string | null;
  piece_rate_amount?: string | null;
  piece_rate_unit_label?: string;
  payroll_eligible?: boolean;
  salary_type?: string;
  payment_mode?: "CASH" | "BANK" | "UPI";
  bank_account_name?: string;
  bank_account_number?: string;
  bank_ifsc?: string;
  upi_id?: string;
  kyc_status?: "PENDING" | "VERIFIED" | "REJECTED";
  kyc_type?: string;
  kyc_reference?: string;
  kyc_id_type?: string;
  kyc_id_number?: string;
  kyc_verified?: boolean;
  address?: string;
  emergency_contact_name?: string;
  emergency_contact_relation?: string;
  emergency_contact_phone?: string;
  emergency_phone?: string;
  cost_center?: string;
  cost_center_code?: string;
  payroll_expense_account?: number | null;
  create_login_account?: boolean;
  notes?: string;
};

export async function createHrStaff(payload: HrStaffCreatePayload) {
  return apiFetch<{ employee: HrStaff; workflow_status?: string; user_id?: number | null; staff_identity_id?: number | null; temporary_password?: string | null }>("/admin/hr/staff/", { method: "POST", body: payload });
}

export async function patchHrStaff(staffId: number, payload: Record<string, unknown>) {
  return apiFetch(`/admin/hr/staff/${staffId}/`, { method: "PATCH", body: payload });
}

export async function listHrAttendance(params = "") {
  return apiFetch<{ count: number; results: HrAttendance[] }>(`/admin/hr/attendance/${params ? `?${params}` : ""}`);
}

export async function markHrAttendance(payload: { employee: number; attendance_date?: string; status: string; notes?: string; worked_hours?: string | null; overtime_hours?: string | null }) {
  return apiFetch("/admin/hr/attendance/", { method: "POST", body: payload });
}

export async function listHrLeaveRequests(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<{ count: number; results: HrLeaveRequest[] }>(`/admin/hr/leave-requests/${queryString(params)}`);
}

export async function patchHrLeaveRequest(leaveRequestId: number, payload: { action: "APPROVE" | "REJECT"; reason?: string }) {
  return apiFetch(`/admin/hr/leave-requests/${leaveRequestId}/`, { method: "PATCH", body: payload });
}

export async function createHrLeaveRequest(payload: {
  employee: number;
  leave_type: number;
  start_date: string;
  end_date?: string;
  day_count?: string;
  is_half_day?: boolean;
  reason?: string;
  notes?: string;
}) {
  return apiFetch<HrLeaveRequest>("/admin/hr/leave-requests/", { method: "POST", body: payload });
}

export type HrPayslipCycleDueEntry = {
  year: number;
  month: number;
  cycle_start: string;
  cycle_end: string;
  generate_date: string;
  days_overdue: number;
};

export type HrPayslipCycleInfo = {
  salary_pay_day: number;
  last_payslip_generate_date: string | null;
  last_sheet_period: string | null;
  cycle_start_date: string;
  cycle_end_date: string;
  next_payslip_generate_date: string;
  due_payslip_generate_date: string | null;
  target_year: number;
  target_month: number;
  due_status: "GENERATED" | "UPCOMING" | "DUE_TODAY" | "OVERDUE" | string;
  days_until_next_payslip: number;
  days_overdue: number;
  pending_due_count: number;
  due_cycles: HrPayslipCycleDueEntry[];
};

export type HrAttendanceDayRow = {
  date: string;
  weekday: string;
  is_weekly_off: boolean;
  is_future: boolean;
  attendance_id: number | null;
  status: string | null;
  worked_hours: string;
  overtime_hours: string;
  notes: string;
  leave_request_id: number | null;
  leave_request_no: string | null;
  leave_request_status: string | null;
  leave_type_name: string | null;
  leave_is_paid: boolean | null;
  leave_day_count: string | null;
  is_half_day_leave: boolean;
};

export type HrEmployeeAttendanceLeaveSummary = {
  start_date: string;
  end_date: string;
  period_days: number;
  attendance_tracked: boolean;
  present_days: number;
  half_day_count: number;
  half_day_with_paid_leave: number;
  half_day_with_unpaid_leave: number;
  half_day_without_leave: number;
  absent_days: number;
  absent_uncovered_days: number;
  leave_days: number;
  weekly_off_days: number;
  unmarked_working_days: number;
  manual_leave_without_request_days: number;
  paid_leave_days_approved: string;
  unpaid_leave_days_approved: string;
  pending_leave_count: number;
  pending_leave_days: string;
  half_day_leaves_applied_count: number;
  half_day_leaves_approved_count: number;
  half_day_leaves_total_count: number;
  effective_present_days: string;
  deductible_absence_days: string;
  worked_hours_total: string;
  overtime_hours_total: string;
  leave_requests?: Array<{
    id: number;
    request_no: string;
    leave_type_id: number;
    leave_type_name: string;
    leave_type_code: string;
    is_paid: boolean;
    start_date: string;
    end_date: string;
    day_count: string;
    effective_days_in_cycle: string;
    is_half_day: boolean;
    status: string;
    reason: string;
  }>;
  daily_rows?: HrAttendanceDayRow[];
};

export type HrEmployeeCycleSheetDetail = {
  employee: {
    id: number;
    employee_code: string;
    name: string;
    phone: string;
    department: string;
    designation: string;
    employment_type: string;
    branch_id: number | null;
    branch_name: string | null;
    salary_pay_day: number;
    weekly_off: string;
    base_salary: string;
    standard_daily_hours: string;
    overtime_rate_per_hour: string | null;
  };
  cycle: HrPayslipCycleInfo;
  period: {
    year: number;
    month: number;
    code: string;
    date_from: string;
    date_to: string;
    period_days: number;
  };
  attendance_summary: HrEmployeeAttendanceLeaveSummary;
  leave_balance: HrLeaveBalanceRow[];
  calculation: {
    period_days: number;
    daily_rate: string;
    overtime_rate: string;
    outstanding_advance: string;
    gross_amount: string;
    deductions_amount: string;
    net_amount: string;
    has_negative_net: boolean;
    calculated_values: {
      base_salary: string;
      overtime_hours: string;
      unpaid_leave_days: string;
      absence_days: string;
      advance_recovery: string;
    };
    applied_values: {
      base_salary: string;
      overtime_hours: string;
      unpaid_leave_days: string;
      absence_days: string;
      advance_recovery: string;
      bonus_amount: string;
      extra_deduction_amount: string;
    };
  };
  lines: Array<{
    component_name: string;
    component_type: "EARNING" | "DEDUCTION";
    source_type: string;
    source_reference: string;
    quantity: string;
    rate: string;
    amount: string;
    sort_order: number;
    notes: string;
  }>;
  manual_override_applied: boolean;
  override_changes: Array<Record<string, string>>;
  existing_salary_sheet: {
    id: number;
    year: number;
    month: number;
    status: string;
    gross_amount: string;
    deductions_amount: string;
    net_amount: string;
    updated_at: string;
    confirmation_audit?: {
      confirmed_at: string;
      confirmed_by: string | null;
      metadata: Record<string, unknown>;
    } | null;
  } | null;
};

export type HrAttendanceWorkspacePayload = {
  as_of: string;
  target_date: string;
  counts: {
    monthly_staff_count: number;
    non_monthly_staff_count: number;
    total_all_active_staff: number;
    present_today: number;
    half_day_today: number;
    absent_today: number;
    on_leave_today: number;
    not_marked_today: number;
    attendance_rate_today: number;
    pending_leave_count: number;
    pending_half_day_leave_count: number;
    approved_leave_today_count: number;
    approved_half_day_leave_today_count: number;
    payslips_due_count: number;
    payslips_overdue_count: number;
    next_payslip_generate_date: string | null;
  };
  daily_monthly_roster: Array<{
    employee_id: number;
    employee_code: string;
    name: string;
    phone: string;
    department: string;
    designation: string;
    branch_id: number | null;
    branch_name: string | null;
    employment_type: string;
    salary_pay_day: number;
    weekly_off: string;
    is_weekly_off_today: boolean;
    cycle: HrPayslipCycleInfo;
    attendance: {
      id: number;
      status: string;
      worked_hours: string;
      overtime_hours: string;
      notes: string;
      leave_request_id: number | null;
    } | null;
    active_leave: {
      id: number;
      request_no: string;
      status: string;
      leave_type_id: number;
      leave_type_name: string;
      is_paid: boolean;
      day_count: string;
      is_half_day: boolean;
      start_date: string;
      end_date: string;
      reason: string;
    } | null;
  }>;
  non_monthly_staff: Array<{
    id: number;
    employee_code: string;
    name: string;
    phone: string;
    department: string;
    designation: string;
    employment_type: string;
    branch_name: string | null;
    reason: string;
  }>;
  staff_sheets: Array<{
    employee_id: number;
    employee_code: string;
    name: string;
    department: string;
    designation: string;
    branch_name: string | null;
    base_salary: string;
    period: {
      year: number;
      month: number;
      date_from: string;
      date_to: string;
      period_days: number;
    };
    cycle: HrPayslipCycleInfo;
    attendance_summary: Omit<HrEmployeeAttendanceLeaveSummary, "daily_rows">;
    calculation: {
      gross_amount: string;
      deductions_amount: string;
      net_amount: string;
      outstanding_advance: string;
    };
    existing_salary_sheet: {
      id: number;
      status: string;
      gross_amount: string;
      deductions_amount: string;
      net_amount: string;
      updated_at: string;
    } | null;
  }>;
  selected_employee_detail: HrEmployeeCycleSheetDetail | null;
  applied_leaves: HrLeaveRequest[];
};

export type HrManualOverrideInput = {
  override_enabled?: boolean;
  waive_absence_deduction?: boolean;
  override_base_salary?: string | null;
  override_overtime_hours?: string | null;
  override_unpaid_leave_days?: string | null;
  override_absent_days?: string | null;
  override_advance_recovery?: string | null;
  bonus_amount?: string | null;
  bonus_label?: string;
  extra_deduction_amount?: string | null;
  extra_deduction_label?: string;
  override_reason?: string;
};

export async function getHrAttendanceWorkspace(
  params: Record<string, string | number | undefined | null> = {}
) {
  const qs = queryString(params);
  return apiFetch<HrAttendanceWorkspacePayload>(`/admin/hr/attendance/workspace/${qs}`);
}

export async function bulkMarkHrAttendance(payload: {
  entries?: Array<{
    employee: number;
    attendance_date?: string;
    status: string;
    notes?: string;
    worked_hours?: string | null;
    overtime_hours?: string | null;
  }>;
  employees?: number[];
  attendance_date?: string;
  status?: string;
  notes?: string;
  worked_hours?: string | null;
  overtime_hours?: string | null;
}) {
  return apiFetch<{ updated_count: number; results: HrAttendance[] }>("/admin/hr/attendance/bulk/", {
    method: "POST",
    body: payload,
  });
}

export async function confirmHrPayslip(payload: {
  employee: number;
  year?: number | null;
  month?: number | null;
  attendance_from?: string | null;
  attendance_to?: string | null;
  confirm?: boolean;
  preview_only?: boolean;
  confirmation_note?: string;
  manual_override?: HrManualOverrideInput;
}) {
  return apiFetch<{
    salary_sheet?: HrPayrollSheet;
    detail?: HrEmployeeCycleSheetDetail;
    preview?: HrEmployeeCycleSheetDetail;
  }>("/admin/hr/attendance/confirm-payslip/", {
    method: "POST",
    body: payload,
  });
}

export type HrLeaveType = { id: number; code: string; name: string; is_paid: boolean; annual_allowance_days: string | null; is_active: boolean };

export type HrLeaveBalanceRow = {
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

export async function getHrStaffLeaveBalance(staffId: number) {
  return apiFetch<{ year: number; employee_id: number; results: HrLeaveBalanceRow[] }>(`/admin/hr/staff/${staffId}/leave-balance/`);
}

export async function listHrLeaveTypes(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<{ count: number; results: HrLeaveType[] }>(`/admin/hr/leave-types/${queryString(params)}`);
}

export async function listHrExpenseClaims(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<{ count: number; results: HrExpenseClaim[] }>(`/admin/hr/expense-claims/${queryString(params)}`);
}

export async function patchHrExpenseClaim(expenseClaimId: number, payload: { action: "APPROVE" | "REJECT"; reason?: string }) {
  return apiFetch(`/admin/hr/expense-claims/${expenseClaimId}/`, { method: "PATCH", body: payload });
}

export async function getHrPayroll(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<{
    current_period: { id: number; code: string; status: string } | null;
    salary_sheets: HrPayrollSheet[];
    payslips_due?: Array<{
      employee_id: number;
      employee_code: string;
      name: string;
      department: string;
    } & HrPayslipCycleInfo>;
  }>(`/admin/hr/payroll/${queryString(params)}`);
}

export async function createSalarySheet(payload: {
  employee: number;
  year: number;
  month: number;
  auto_generate?: boolean;
  gross_amount?: string;
  deductions_amount?: string;
}) {
  return apiFetch<HrPayrollSheet>("/admin/hr/payroll/", { method: "POST", body: { auto_generate: true, ...payload } });
}

export async function listHrSalaryPayments(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<{ count: number; results: HrSalaryPayment[] }>(`/admin/hr/salary-payments/${queryString(params)}`);
}

export async function approveSalarySheet(salarySheetId: number) {
  return apiFetch<{ updated: boolean; salary_sheet: HrPayrollSheet }>(`/admin/hr/payroll/${salarySheetId}/approve/`, { method: "POST", body: {} });
}

export async function postSalarySheet(salarySheetId: number) {
  return apiFetch<{ updated: boolean; salary_sheet: HrPayrollSheet }>(`/admin/hr/payroll/${salarySheetId}/post/`, { method: "POST", body: {} });
}

export async function recordSalaryPayment(payload: { salary_sheet: number; payment_date: string; amount: string; finance_account: number; reference_no?: string }) {
  return apiFetch<HrSalaryPayment>("/admin/hr/salary-payments/", { method: "POST", body: payload });
}

export async function setHrStaffStatus(staffId: number, action: "DEACTIVATE" | "REACTIVATE", reason?: string) {
  return apiFetch<HrStaff>(`/admin/hr/staff/${staffId}/status/`, { method: "POST", body: { action, reason } });
}

export async function listHrStaffDocuments(params: number | Record<string, string | number | undefined | null> = {}) {
  const query = typeof params === "number" ? queryString({ employee: params }) : queryString(params);
  return apiFetch<{ count: number; results: HrStaffDocument[] }>(`/admin/hr/staff-documents/${query}`);
}

export async function createHrStaffDocument(payload: FormData) {
  return apiFetch<HrStaffDocument>("/admin/hr/staff-documents/", { method: "POST", body: payload });
}

export async function patchHrStaffDocument(documentId: number, payload: Record<string, unknown>) {
  return apiFetch<HrStaffDocument>(`/admin/hr/staff-documents/${documentId}/`, { method: "PATCH", body: payload });
}

export async function reviewHrStaffDocument(
  documentId: number,
  action: "verify" | "reject",
  notes?: string,
) {
  return apiFetch<HrStaffDocument>(`/admin/hr/staff-documents/${documentId}/review/`, {
    method: "POST",
    body: { action, notes: notes ?? "" },
  });
}

export function downloadHrStaffProfilePdf(staffId: number, fallbackFilename = "staff-profile.pdf") {
  return downloadAuthenticatedFile(`/admin/hr/staff/${staffId}/profile-pdf/`, fallbackFilename);
}

export function downloadHrSalaryAgreementPdf(staffId: number, fallbackFilename = "salary-agreement.pdf") {
  return downloadAuthenticatedFile(`/admin/hr/staff/${staffId}/salary-agreement-pdf/`, fallbackFilename);
}

export function downloadHrSalarySheetPayslipPdf(sheetId: number, fallbackFilename = "salary-slip.pdf") {
  return downloadAuthenticatedFile(`/admin/hr/payroll/${sheetId}/payslip-pdf/`, fallbackFilename);
}

export function downloadHrSalaryPaymentReceiptPdf(paymentId: number, fallbackFilename = "salary-receipt.pdf") {
  return downloadAuthenticatedFile(`/admin/hr/salary-payments/${paymentId}/receipt-pdf/`, fallbackFilename);
}

// ============================================================================
// BACKWARD COMPATIBILITY EXPORTS
// ============================================================================
// Session 4 Consolidation (2026-06-24): These functions were moved from
// /accounting/* endpoints to /admin/hr/* endpoints. Export them here for
// backward compatibility with code that imports from accounting.ts

/**
 * @deprecated Use listHrStaff instead
 * Backward compatibility: calls /admin/hr/staff/
 */
export const listEmployees = listHrStaff;

/**
 * @deprecated Use createHrStaff instead
 * Backward compatibility: calls /admin/hr/staff/
 */
export const createEmployeeProfile = createHrStaff;

/**
 * @deprecated Use patchHrStaff instead
 * Backward compatibility: calls /admin/hr/staff/<id>/
 */
export const updateEmployeeProfile = patchHrStaff;

/**
 * @deprecated Use listHrAttendance instead
 * Backward compatibility: calls /admin/hr/attendance/
 */
export const listEmployeeAttendance = listHrAttendance;

/**
 * @deprecated Use markHrAttendance instead
 * Backward compatibility: calls /admin/hr/attendance/
 */
export const recordEmployeeAttendance = markHrAttendance;

/**
 * @deprecated Endpoint no longer available at /accounting/reports/attendance-calendar/
 * Use listHrAttendance instead
 */
export async function getAttendanceCalendar(_params: {
  employee: number;
  year: number;
  month: number;
}) {
  // This endpoint is moved to HR module - return empty for now
  console.warn("getAttendanceCalendar moved to admin-hr module - update your imports");
  return { dates: {}, summary: {} };
}

/**
 * @deprecated Endpoint moved to /admin/hr/payroll-periods/
 * Use listHrPayroll or listPayrollPeriods instead
 */
export async function listPayrollPeriods(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<{ count: number; results: unknown[] }>(`/admin/hr/payroll-periods/${queryString(params)}`);
}

/**
 * @deprecated Use listHrLeaveRequests instead
 * Backward compatibility: calls /admin/hr/leave-types/
 */
export const listLeaveTypes = async (params: Record<string, string | number | undefined | null> = {}) => {
  return apiFetch<{ count: number; results: unknown[] }>(`/admin/hr/leave-types/${queryString(params)}`);
};

/**
 * @deprecated Endpoint moved to /admin/hr/leave-types/
 */
export async function createLeaveType(payload: Record<string, unknown>) {
  return apiFetch("/admin/hr/leave-types/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * @deprecated Use listHrLeaveRequests instead
 * Backward compatibility: calls /admin/hr/leave-requests/
 */
export const listLeaveRequests = listHrLeaveRequests;

/**
 * @deprecated Use patchHrLeaveRequest instead
 * Backward compatibility: calls /admin/hr/leave-requests/
 */
export async function createLeaveRequest(payload: Record<string, unknown>) {
  return apiFetch("/admin/hr/leave-requests/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * @deprecated Use patchHrLeaveRequest with action="APPROVE" instead
 */
export async function approveLeaveRequest(id: number) {
  return patchHrLeaveRequest(id, { action: "APPROVE" });
}

/**
 * @deprecated Use patchHrLeaveRequest with action="REJECT" instead
 */
export async function rejectLeaveRequest(id: number, reason: string) {
  return patchHrLeaveRequest(id, { action: "REJECT", reason });
}

/**
 * @deprecated Endpoint no longer at /accounting/leave-requests/<id>/cancel/
 */
export async function cancelLeaveRequest(_id: number, _reason: string) {
  console.warn("cancelLeaveRequest endpoint moved - contact admin");
  return null;
}

/**
 * @deprecated Use getHrPayroll or listHrSalaryPayments instead
 */
export async function listSalarySheets(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<{ count: number; results: unknown[] }>(`/admin/hr/payroll/${queryString(params)}`);
}

/**
 * @deprecated Use patchHrExpenseClaim instead
 */
export const listExpenseClaims = listHrExpenseClaims;

/**
 * @deprecated Use patchHrExpenseClaim instead
 */
export async function createExpenseClaim(payload: Record<string, unknown>) {
  return apiFetch("/admin/hr/expense-claims/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * @deprecated Use patchHrExpenseClaim with action="APPROVE" instead
 */
export async function approveExpenseClaim(id: number) {
  return patchHrExpenseClaim(id, { action: "APPROVE" });
}

/**
 * @deprecated Use patchHrExpenseClaim with action="REJECT" instead
 */
export async function rejectExpenseClaim(id: number, reason: string) {
  return patchHrExpenseClaim(id, { action: "REJECT", reason });
}

// queryString helper already defined at line 223, no need to redefine

export type StaffWorkSheetJobRow = {
  kind: "MAINTENANCE" | "PRODUCTION";
  line_id: number;
  job_id: number;
  job_no: string;
  product_name: string;
  stage: string;
  stage_label: string;
  work_part: string;
  activity_name: string;
  wage_type: string;
  piece_count: string;
  rate_per_unit: string;
  wage_amount: string;
  work_started_date: string | null;
  work_completed_date: string | null;
  days_taken: number | null;
  is_paid: boolean;
  payment_date: string | null;
  payment_mode: string;
  finance_account_name: string | null;
  reference_no: string;
  advance_adjusted_amount: string;
  net_paid_amount: string;
  salary_sheet_id: number | null;
  created_at: string | null;
};

export type StaffWorkSheetPayload = {
  employee: {
    id: number;
    employee_code: string;
    name: string;
    designation: string;
    department: string;
    employment_type: string;
    base_salary: string;
    piece_rate_amount: string;
    piece_rate_unit_label: string;
  };
  summary: {
    total_job_count: number;
    total_earned: string;
    total_paid_direct: string;
    total_advance_adjusted: string;
    total_unpaid_jobs: string;
    total_advances_given: string;
    total_advances_outstanding: string;
    total_salary_paid: string;
    avg_completion_days: number | null;
  };
  jobs: StaffWorkSheetJobRow[];
  advances: Array<{
    id: number;
    request_date: string | null;
    amount: string;
    recovered_amount: string;
    outstanding_amount: string;
    status: string;
    reason: string;
    reference_no: string;
    finance_account_name: string | null;
    maintenance_order_id: number | null;
    maintenance_order_no: string | null;
    production_job_id: number | null;
    production_job_no: string | null;
  }>;
  salary_payments: Array<{
    id: number;
    payment_date: string | null;
    amount: string;
    finance_account_name: string | null;
    finance_account_kind: string | null;
    reference_no: string;
    period: string;
  }>;
};

export function getHrStaffWorkSheet(employeeId: number | string) {
  return apiFetch<StaffWorkSheetPayload>(`/admin/hr/staff/${employeeId}/work-sheet/`);
}
