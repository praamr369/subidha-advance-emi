import { apiFetch } from "@/lib/api";
import { buildQuery } from "./shared";
import type { AccountingPaginatedResponse, EmployeeProfile, EmployeeAttendance, PayrollPeriod, LeaveType, LeaveRequest, SalarySheet, SalaryPayment, EmployeeExpenseClaim, EmployeeExpenseClaimPayment, AttendanceCalendarReport, StaffLedgerReport, AccountingActionResponse } from "./types";

export function listEmployees(params: Record<string, string | number | undefined | null> = {}) {
  // /accounting/employees/ was removed by the HR consolidation; the migrated
  // twin below is the live path.
  return listEmployeesSafe(params);
}

/** Employees moved to /admin/hr/staff/ — use this for the module-level salary/staff-ledger pages. */
export function listEmployeesSafe(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<EmployeeProfile>>(
    `/admin/hr/staff/${buildQuery(params)}`
  );
}

export function createEmployeeProfile(payload: Partial<EmployeeProfile>) {
  return apiFetch<EmployeeProfile>("/admin/hr/staff/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateEmployeeProfile(id: number, payload: Partial<EmployeeProfile>) {
  return apiFetch<EmployeeProfile>(`/admin/hr/staff/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function listEmployeeAttendance(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<EmployeeAttendance>>(
    `/accounting/attendance/${buildQuery(params)}`
  );
}

export function recordEmployeeAttendance(payload: Partial<EmployeeAttendance>) {
  return apiFetch<EmployeeAttendance>("/accounting/attendance/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getAttendanceCalendar(params: {
  employee: number;
  year: number;
  month: number;
}) {
  return apiFetch<AttendanceCalendarReport>(
    `/accounting/reports/attendance-calendar/${buildQuery(params)}`
  );
}

export function listPayrollPeriods(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<PayrollPeriod>>(
    `/accounting/payroll-periods/${buildQuery(params)}`
  );
}

/** Payroll periods moved to /admin/hr/payroll-periods/ — use this for module pages. */
export function listPayrollPeriodsSafe(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<PayrollPeriod>>(
    `/admin/hr/payroll-periods/${buildQuery(params)}`
  );
}

export function closePayrollPeriod(id: number, close_reason = "") {
  return apiFetch<AccountingActionResponse<{ payroll_period: PayrollPeriod }>>(
    `/accounting/payroll-periods/${id}/close/`,
    {
      method: "POST",
      body: JSON.stringify({ close_reason }),
    }
  );
}

/** Payroll periods moved to /admin/hr/payroll-periods/ — use this for module pages. */
export function closePayrollPeriodSafe(id: number, close_reason = "") {
  return apiFetch<AccountingActionResponse<{ payroll_period: PayrollPeriod }>>(
    `/admin/hr/payroll-periods/${id}/close/`,
    {
      method: "POST",
      body: JSON.stringify({ close_reason }),
    }
  );
}

export function listLeaveTypes(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<LeaveType>>(
    `/accounting/leave-types/${buildQuery(params)}`
  );
}

export function createLeaveType(payload: Partial<LeaveType>) {
  return apiFetch<LeaveType>("/accounting/leave-types/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listLeaveRequests(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<LeaveRequest>>(
    `/accounting/leave-requests/${buildQuery(params)}`
  );
}

export function createLeaveRequest(payload: Partial<LeaveRequest>) {
  return apiFetch<LeaveRequest>("/accounting/leave-requests/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function approveLeaveRequest(id: number) {
  return apiFetch<AccountingActionResponse<{ leave_request: LeaveRequest }>>(
    `/accounting/leave-requests/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function rejectLeaveRequest(id: number, reason: string) {
  return apiFetch<AccountingActionResponse<{ leave_request: LeaveRequest }>>(
    `/accounting/leave-requests/${id}/reject/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function cancelLeaveRequest(id: number, reason: string) {
  return apiFetch<AccountingActionResponse<{ leave_request: LeaveRequest }>>(
    `/accounting/leave-requests/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export async function listSalarySheets(
  params: Record<string, string | number | undefined | null> = {}
): Promise<AccountingPaginatedResponse<SalarySheet>> {
  // /admin/hr/payroll/ returns { current_period, salary_sheets: [...] } with no
  // pagination, so the paginated shape callers expect is assembled here. This
  // is the same adaptation listSalarySheetsSafe was doing; that function now
  // delegates here so there is one adapter rather than two.
  const { status, ...rest } = params;
  const res = await apiFetch<{ salary_sheets?: SalarySheet[] }>(
    `/admin/hr/payroll/${buildQuery(rest)}`
  );
  let sheets = Array.isArray(res?.salary_sheets) ? res.salary_sheets : [];
  if (status) {
    // The endpoint does not filter by status server-side, unlike expense
    // claims, so it is applied here rather than silently ignored.
    const wanted = String(status).toUpperCase();
    sheets = sheets.filter(
      (sheet) => String((sheet as { status?: string }).status ?? "").toUpperCase() === wanted
    );
  }
  return { count: sheets.length, next: null, previous: null, results: sheets };
}

/**
 * Dashboard-safe salary sheet summary.
 *
 * Identical to listSalarySheets except that it never throws, so one failing
 * widget cannot take down a dashboard built from many.
 *
 * That swallowing is why the old /accounting/salary-sheets/ breakage went
 * unnoticed for so long: the endpoint had moved to /admin/hr/payroll/, every
 * call 404'd, and this returned an empty list, so the dashboard showed "no
 * salary sheets" rather than an error. Use this ONLY where an empty result is
 * genuinely indistinguishable from a failure to the reader. Anywhere the
 * number is acted on, call listSalarySheets and let it throw.
 */
export async function listSalarySheetsSafe(
  params: Record<string, string | number | undefined | null> = {}
): Promise<AccountingPaginatedResponse<SalarySheet>> {
  try {
    return await listSalarySheets(params);
  } catch {
    return { count: 0, next: null, previous: null, results: [] };
  }
}

// The four functions below kept calling /accounting/salary-sheets/ after the
// HR consolidation moved that surface to /admin/hr/payroll/. Every call 404'd.
// Their "Safe" twins are the migrated versions with identical signatures — for
// these four "Safe" only ever meant "moved", not "swallows errors" — so the
// old names now delegate rather than duplicating a second, dead path.
export function createSalarySheet(payload: Partial<SalarySheet>) {
  return createSalarySheetSafe(payload);
}

/** Salary sheets moved to /admin/hr/payroll/ — use this for the module-level salary page. */
export function createSalarySheetSafe(payload: Partial<SalarySheet>) {
  return apiFetch<SalarySheet>("/admin/hr/payroll/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getSalarySheet(id: number) {
  return getSalarySheetSafe(id);
}

/** Salary sheets moved to /admin/hr/payroll/ — use this for the module-level salary page. */
export function getSalarySheetSafe(id: number) {
  return apiFetch<SalarySheet>(`/admin/hr/payroll/${id}/`);
}

export function approveSalarySheet(id: number) {
  return approveSalarySheetSafe(id);
}

/** Salary sheets moved to /admin/hr/payroll/ — use this for the module-level salary page. */
export function approveSalarySheetSafe(id: number) {
  return apiFetch<AccountingActionResponse<{ salary_sheet: SalarySheet }>>(
    `/admin/hr/payroll/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postSalarySheet(id: number) {
  return postSalarySheetSafe(id);
}

/** Salary sheets moved to /admin/hr/payroll/ — use this for the module-level salary page. */
export function postSalarySheetSafe(id: number) {
  return apiFetch<AccountingActionResponse<{ salary_sheet: SalarySheet }>>(
    `/admin/hr/payroll/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function listSalaryPayments(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<SalaryPayment>>(
    `/accounting/salary-payments/${buildQuery(params)}`
  );
}

export function createSalaryPayment(payload: Partial<SalaryPayment>) {
  return apiFetch<SalaryPayment>("/accounting/salary-payments/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listExpenseClaims(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<EmployeeExpenseClaim>>(
    `/admin/hr/expense-claims/${buildQuery(params)}`
  );
}

/**
 * Dashboard-safe expense claim summary.
 * Expense claims moved from /accounting/expense-claims/ to
 * /admin/hr/expense-claims/ (HR consolidation). That endpoint already returns
 * { count, results } and filters by status server-side. Never throws, so a
 * single widget can't break the dashboard.
 */
export async function listExpenseClaimsSafe(
  params: Record<string, string | number | undefined | null> = {}
): Promise<AccountingPaginatedResponse<EmployeeExpenseClaim>> {
  const empty: AccountingPaginatedResponse<EmployeeExpenseClaim> = {
    count: 0,
    next: null,
    previous: null,
    results: [],
  };
  try {
    const res = await apiFetch<Partial<AccountingPaginatedResponse<EmployeeExpenseClaim>>>(
      `/admin/hr/expense-claims/${buildQuery(params)}`
    );
    return {
      ...empty,
      count: Number(res?.count ?? (res?.results?.length ?? 0)),
      results: Array.isArray(res?.results) ? res.results : [],
    };
  } catch {
    return empty;
  }
}

export function createExpenseClaim(payload: Partial<EmployeeExpenseClaim>) {
  return apiFetch<EmployeeExpenseClaim>("/admin/hr/expense-claims/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateExpenseClaim(id: number, payload: Partial<EmployeeExpenseClaim>) {
  return apiFetch<EmployeeExpenseClaim>(`/admin/hr/expense-claims/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function approveExpenseClaim(id: number, approved_amount?: string) {
  return apiFetch<AccountingActionResponse<{ expense_claim: EmployeeExpenseClaim }>>(
    `/admin/hr/expense-claims/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify(approved_amount ? { approved_amount } : {}),
    }
  );
}

export function rejectExpenseClaim(id: number, reason: string) {
  return apiFetch<AccountingActionResponse<{ expense_claim: EmployeeExpenseClaim }>>(
    `/admin/hr/expense-claims/${id}/reject/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function postExpenseClaim(id: number) {
  return apiFetch<AccountingActionResponse<{ expense_claim: EmployeeExpenseClaim }>>(
    `/admin/hr/expense-claims/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function listExpenseClaimPayments(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<EmployeeExpenseClaimPayment>>(
    `/accounting/expense-claim-payments/${buildQuery(params)}`
  );
}

export function createExpenseClaimPayment(payload: Partial<EmployeeExpenseClaimPayment>) {
  return apiFetch<EmployeeExpenseClaimPayment>("/accounting/expense-claim-payments/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getStaffLedger(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<StaffLedgerReport>(`/accounting/reports/staff-ledger/${buildQuery(params)}`);
}

