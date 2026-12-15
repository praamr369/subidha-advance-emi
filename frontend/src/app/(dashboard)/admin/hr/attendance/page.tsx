"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  FileDown,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Users,
} from "lucide-react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { ROUTES } from "@/lib/routes";
import {
  bulkMarkHrAttendance,
  confirmHrPayslip,
  createHrLeaveRequest,
  downloadHrSalarySheetPayslipPdf,
  getHrAttendanceWorkspace,
  listHrLeaveTypes,
  markHrAttendance,
  patchHrLeaveRequest,
  type HrAttendanceWorkspacePayload,
  type HrEmployeeCycleSheetDetail,
  type HrLeaveType,
  type HrManualOverrideInput,
} from "@/services/admin-hr";

type WorkspaceTab = "daily" | "leaves" | "payslip" | "non_monthly";
type LeaveFilter = "ALL" | "DRAFT" | "HALF_DAY" | "APPROVED" | "REJECTED";

const VALID_ATTENDANCE_STATUSES = ["PRESENT", "HALF_DAY", "ABSENT", "LEAVE"] as const;

function fmtMoney(v?: string | number | null) {
  if (v == null || v === "") return "₹0.00";
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (Number.isNaN(n)) return String(v);
  return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function dueBadgeClass(dueStatus: string) {
  switch (dueStatus) {
    case "OVERDUE":
      return "border-red-300 bg-red-100 text-red-800";
    case "DUE_TODAY":
      return "border-amber-300 bg-amber-100 text-amber-900";
    case "GENERATED":
      return "border-emerald-300 bg-emerald-100 text-emerald-800";
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

function dueLabel(dueStatus: string, daysOverdue: number, daysUntil: number) {
  if (dueStatus === "OVERDUE") return `Overdue ${daysOverdue}d`;
  if (dueStatus === "DUE_TODAY") return "Due today";
  if (dueStatus === "GENERATED") return "Generated";
  return `In ${daysUntil}d`;
}

function statusPillClass(status?: string | null) {
  switch ((status || "").toUpperCase()) {
    case "PRESENT":
      return "bg-emerald-100 text-emerald-800 border-emerald-200";
    case "HALF_DAY":
      return "bg-amber-100 text-amber-800 border-amber-200";
    case "ABSENT":
      return "bg-red-100 text-red-800 border-red-200";
    case "LEAVE":
      return "bg-sky-100 text-sky-800 border-sky-200";
    default:
      return "bg-muted text-muted-foreground border-border";
  }
}

type RosterEditState = {
  status: string;
  worked_hours: string;
  overtime_hours: string;
  notes: string;
};

type OverrideFormState = {
  override_enabled: boolean;
  waive_absence_deduction: boolean;
  override_base_salary: string;
  override_overtime_hours: string;
  override_unpaid_leave_days: string;
  override_absent_days: string;
  override_advance_recovery: string;
  bonus_label: string;
  bonus_amount: string;
  extra_deduction_label: string;
  extra_deduction_amount: string;
  override_reason: string;
};

const EMPTY_OVERRIDE: OverrideFormState = {
  override_enabled: false,
  waive_absence_deduction: false,
  override_base_salary: "",
  override_overtime_hours: "",
  override_unpaid_leave_days: "",
  override_absent_days: "",
  override_advance_recovery: "",
  bonus_label: "",
  bonus_amount: "",
  extra_deduction_label: "",
  extra_deduction_amount: "",
  override_reason: "",
};

function buildOverridePayload(form: OverrideFormState): HrManualOverrideInput | undefined {
  if (
    !form.override_enabled &&
    !form.waive_absence_deduction &&
    !form.override_base_salary.trim() &&
    !form.override_overtime_hours.trim() &&
    !form.override_unpaid_leave_days.trim() &&
    !form.override_absent_days.trim() &&
    !form.override_advance_recovery.trim() &&
    !form.bonus_amount.trim() &&
    !form.extra_deduction_amount.trim()
  ) {
    return undefined;
  }
  return {
    override_enabled: form.override_enabled,
    waive_absence_deduction: form.waive_absence_deduction,
    override_base_salary: form.override_base_salary.trim() || null,
    override_overtime_hours: form.override_overtime_hours.trim() || null,
    override_unpaid_leave_days: form.override_unpaid_leave_days.trim() || null,
    override_absent_days: form.override_absent_days.trim() || null,
    override_advance_recovery: form.override_advance_recovery.trim() || null,
    bonus_label: form.bonus_label.trim() || undefined,
    bonus_amount: form.bonus_amount.trim() || null,
    extra_deduction_label: form.extra_deduction_label.trim() || undefined,
    extra_deduction_amount: form.extra_deduction_amount.trim() || null,
    override_reason: form.override_reason.trim() || undefined,
  };
}

function AdminHrAttendanceWorkspaceInner() {
  const searchParams = useSearchParams();
  const initialTab = (searchParams.get("tab") as WorkspaceTab | null) || "daily";
  const initialEmployee = searchParams.get("employee") ? Number(searchParams.get("employee")) : null;
  const initialDate = searchParams.get("date") || new Date().toISOString().slice(0, 10);
  const initialYear = searchParams.get("year") ? Number(searchParams.get("year")) : null;
  const initialMonth = searchParams.get("month") ? Number(searchParams.get("month")) : null;

  const [tab, setTab] = useState<WorkspaceTab>(
    ["daily", "leaves", "payslip", "non_monthly"].includes(initialTab) ? initialTab : "daily"
  );
  const [targetDate, setTargetDate] = useState<string>(initialDate);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<number | null>(initialEmployee);
  const [customYear, setCustomYear] = useState<number | null>(initialYear);
  const [customMonth, setCustomMonth] = useState<number | null>(initialMonth);
  const [customFrom, setCustomFrom] = useState<string>("");
  const [customTo, setCustomTo] = useState<string>("");

  const [workspace, setWorkspace] = useState<HrAttendanceWorkspacePayload | null>(null);
  const [livePreviewDetail, setLivePreviewDetail] = useState<HrEmployeeCycleSheetDetail | null>(null);
  const [leaveTypes, setLeaveTypes] = useState<HrLeaveType[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Daily roster controls
  const [rosterSearch, setRosterSearch] = useState("");
  const [rosterEdits, setRosterEdits] = useState<Record<number, RosterEditState>>({});
  const [selectedRosterIds, setSelectedRosterIds] = useState<number[]>([]);
  const [bulkStatus, setBulkStatus] = useState<string>("PRESENT");

  // Applied & half-day leave controls
  const [leaveFilter, setLeaveFilter] = useState<LeaveFilter>("ALL");
  const [leaveFormOpen, setLeaveFormOpen] = useState(false);
  const [leaveForm, setLeaveForm] = useState({
    employee: "",
    leave_type: "",
    start_date: initialDate,
    end_date: initialDate,
    is_half_day: false,
    reason: "",
  });

  // Monthly cycle sheet + manual override + confirmation controls
  const [sheetFilter, setSheetFilter] = useState<"ALL" | "DUE">("ALL");
  const [sheetSearch, setSheetSearch] = useState("");
  const [overrideForm, setOverrideForm] = useState<OverrideFormState>(EMPTY_OVERRIDE);
  const [confirmationNote, setConfirmationNote] = useState("");
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [showDayGrid, setShowDayGrid] = useState(true);

  useEffect(() => {
    const qTab = searchParams.get("tab") as WorkspaceTab | null;
    if (qTab && ["daily", "leaves", "payslip", "non_monthly"].includes(qTab)) {
      setTab(qTab);
    }
    const qEmp = searchParams.get("employee");
    if (qEmp && !Number.isNaN(Number(qEmp))) {
      setSelectedEmployeeId(Number(qEmp));
    }
    const qDate = searchParams.get("date");
    if (qDate) {
      setTargetDate(qDate);
    }
    const qYear = searchParams.get("year");
    const qMonth = searchParams.get("month");
    if (qYear && qMonth) {
      setCustomYear(Number(qYear));
      setCustomMonth(Number(qMonth));
    }
  }, [searchParams]);

  const loadWorkspace = useCallback(
    async (opts?: {
      isInitial?: boolean;
      empId?: number | null;
      dateStr?: string;
      yr?: number | null;
      mo?: number | null;
      fromStr?: string;
      toStr?: string;
    }) => {
      const isInitial = Boolean(opts?.isInitial);
      const effEmp = opts && "empId" in opts ? opts.empId : selectedEmployeeId;
      const effDate = opts?.dateStr ?? targetDate;
      const effYear = opts && "yr" in opts ? opts.yr : customYear;
      const effMonth = opts && "mo" in opts ? opts.mo : customMonth;
      const effFrom = opts && "fromStr" in opts ? opts.fromStr : customFrom;
      const effTo = opts && "toStr" in opts ? opts.toStr : customTo;

      try {
        if (isInitial) setLoading(true);
        else setRefreshing(true);

        const [wsPayload, ltPayload] = await Promise.all([
          getHrAttendanceWorkspace({
            date: effDate || undefined,
            employee: effEmp || undefined,
            year: effYear || undefined,
            month: effMonth || undefined,
            from: effFrom || undefined,
            to: effTo || undefined,
          }),
          listHrLeaveTypes({ is_active: 1 }).catch(() => ({ count: 0, results: [] as HrLeaveType[] })),
        ]);
        setWorkspace(wsPayload);
        setLivePreviewDetail(wsPayload.selected_employee_detail);
        setLeaveTypes(ltPayload.results ?? []);

        const detail = wsPayload.selected_employee_detail;
        if (detail) {
          setSelectedEmployeeId(detail.employee.id);
          setCustomFrom(detail.period.date_from);
          setCustomTo(detail.period.date_to);
        }

        // Seed per-row editable state cleanly for roster rows
        const seeded: Record<number, RosterEditState> = {};
        for (const item of wsPayload.daily_monthly_roster) {
          const defaultStatus =
            item.attendance?.status ??
            (item.active_leave?.status === "APPROVED"
              ? item.active_leave.is_half_day
                ? "HALF_DAY"
                : "LEAVE"
              : "PRESENT");
          seeded[item.employee_id] = {
            status: defaultStatus,
            worked_hours: item.attendance?.worked_hours ?? "0.00",
            overtime_hours: item.attendance?.overtime_hours ?? "0.00",
            notes: item.attendance?.notes ?? "",
          };
        }
        setRosterEdits(seeded);
        setSelectedRosterIds([]);
        setConfirmChecked(false);
        setError(null);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Unable to load attendance workspace.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedEmployeeId, targetDate, customYear, customMonth, customFrom, customTo]
  );

  useEffect(() => {
    void loadWorkspace({ isInitial: true });
    // Intentionally load on mount + explicit actions so typing filters never reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeDetail = livePreviewDetail ?? workspace?.selected_employee_detail ?? null;

  async function saveSingleAttendance(employeeId: number, attDate: string, draft?: RosterEditState) {
    const edit = draft ?? rosterEdits[employeeId];
    if (!edit) return;
    setBusyKey(`att-${employeeId}-${attDate}`);
    setError(null);
    setNotice(null);
    try {
      await markHrAttendance({
        employee: employeeId,
        attendance_date: attDate,
        status: edit.status,
        worked_hours: edit.worked_hours || "0.00",
        overtime_hours: edit.overtime_hours || "0.00",
        notes: edit.notes || "",
      });
      setNotice(`Saved ${edit.status.replace(/_/g, " ")} on ${attDate}.`);
      await loadWorkspace();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to mark attendance.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleBulkMarkSelected() {
    if (selectedRosterIds.length === 0) return;
    setBusyKey("bulk-selected");
    setError(null);
    setNotice(null);
    try {
      const res = await bulkMarkHrAttendance({
        employees: selectedRosterIds,
        attendance_date: targetDate,
        status: bulkStatus,
      });
      setNotice(`Marked ${res.updated_count} monthly staff as ${bulkStatus.replace(/_/g, " ")} on ${targetDate}.`);
      await loadWorkspace();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Bulk attendance failed.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMarkUnmarkedPresent() {
    if (!workspace) return;
    const unmarkedIds = workspace.daily_monthly_roster
      .filter(
        (r) =>
          !r.attendance &&
          !r.is_weekly_off_today &&
          !(r.active_leave?.status === "APPROVED" && !r.active_leave.is_half_day)
      )
      .map((r) => r.employee_id);
    if (unmarkedIds.length === 0) {
      setNotice("All eligible unmarked monthly staff already have attendance or approved full-day leave.");
      return;
    }
    setBusyKey("mark-remaining");
    setError(null);
    setNotice(null);
    try {
      const res = await bulkMarkHrAttendance({
        employees: unmarkedIds,
        attendance_date: targetDate,
        status: "PRESENT",
      });
      setNotice(`Marked ${res.updated_count} remaining monthly staff PRESENT on ${targetDate}.`);
      await loadWorkspace();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to mark remaining present.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleLeaveDecision(leaveId: number, action: "APPROVE" | "REJECT") {
    setBusyKey(`leave-${leaveId}`);
    setError(null);
    setNotice(null);
    try {
      await patchHrLeaveRequest(leaveId, {
        action,
        reason: action === "REJECT" ? "Rejected by admin from attendance workspace" : undefined,
      });
      setNotice(action === "APPROVE" ? "Leave approved and attendance synced." : "Leave rejected.");
      await loadWorkspace();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Leave action failed.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateLeave() {
    if (!leaveForm.employee || !leaveForm.leave_type || !leaveForm.start_date) {
      setError("Select staff, leave type, and start date.");
      return;
    }
    setBusyKey("create-leave");
    setError(null);
    setNotice(null);
    try {
      await createHrLeaveRequest({
        employee: Number(leaveForm.employee),
        leave_type: Number(leaveForm.leave_type),
        start_date: leaveForm.start_date,
        end_date: leaveForm.is_half_day ? leaveForm.start_date : leaveForm.end_date || leaveForm.start_date,
        is_half_day: leaveForm.is_half_day,
        day_count: leaveForm.is_half_day ? "0.5" : undefined,
        reason: leaveForm.reason || undefined,
      });
      setNotice("Leave request submitted (awaiting approval).");
      setLeaveForm({
        employee: "",
        leave_type: "",
        start_date: targetDate,
        end_date: targetDate,
        is_half_day: false,
        reason: "",
      });
      setLeaveFormOpen(false);
      await loadWorkspace();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to create leave request.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRecalculatePreview() {
    if (!activeDetail) return;
    setBusyKey("preview");
    setError(null);
    try {
      const res = await confirmHrPayslip({
        employee: activeDetail.employee.id,
        year: customYear ?? activeDetail.period.year,
        month: customMonth ?? activeDetail.period.month,
        attendance_from: customFrom || activeDetail.period.date_from,
        attendance_to: customTo || activeDetail.period.date_to,
        preview_only: true,
        manual_override: buildOverridePayload(overrideForm),
      });
      if (res.preview) {
        setLivePreviewDetail(res.preview);
        setNotice("Recalculated live payslip breakdown for selected range & overrides (not yet saved).");
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to recalculate payslip preview.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmAndGenerate() {
    if (!activeDetail) return;
    if (!confirmChecked) {
      setError("Please tick the confirmation checkbox before generating the salary sheet draft.");
      return;
    }
    const overridePayload = buildOverridePayload(overrideForm);
    if (
      (activeDetail.manual_override_applied || overridePayload) &&
      !overrideForm.override_reason.trim() &&
      !confirmationNote.trim()
    ) {
      setError("Override reason is required when manually overriding calculated payslip values.");
      return;
    }
    setBusyKey("confirm-payslip");
    setError(null);
    setNotice(null);
    try {
      const res = await confirmHrPayslip({
        employee: activeDetail.employee.id,
        year: customYear ?? activeDetail.period.year,
        month: customMonth ?? activeDetail.period.month,
        attendance_from: customFrom || activeDetail.period.date_from,
        attendance_to: customTo || activeDetail.period.date_to,
        confirm: true,
        confirmation_note: confirmationNote.trim(),
        manual_override: overridePayload,
      });
      setNotice(
        `Confirmed & generated DRAFT Salary Sheet (${activeDetail.period.code}) for ${activeDetail.employee.name} · Net Pay ${fmtMoney(res.salary_sheet?.net_amount ?? activeDetail.calculation.net_amount)}.`
      );
      setConfirmChecked(false);
      await loadWorkspace({
        empId: activeDetail.employee.id,
        yr: activeDetail.period.year,
        mo: activeDetail.period.month,
        fromStr: customFrom || activeDetail.period.date_from,
        toStr: customTo || activeDetail.period.date_to,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to confirm & generate payslip.");
    } finally {
      setBusyKey(null);
    }
  }

  async function selectEmployeeForCycle(empId: number, year?: number, month?: number) {
    setSelectedEmployeeId(empId);
    setCustomYear(year ?? null);
    setCustomMonth(month ?? null);
    setCustomFrom("");
    setCustomTo("");
    setOverrideForm(EMPTY_OVERRIDE);
    setConfirmationNote("");
    setConfirmChecked(false);
    setTab("payslip");
    await loadWorkspace({
      empId,
      yr: year ?? null,
      mo: month ?? null,
      fromStr: "",
      toStr: "",
    });
  }

  const filteredRoster = useMemo(() => {
    if (!workspace) return [];
    const q = rosterSearch.trim().toLowerCase();
    if (!q) return workspace.daily_monthly_roster;
    return workspace.daily_monthly_roster.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.employee_code.toLowerCase().includes(q) ||
        r.department.toLowerCase().includes(q)
    );
  }, [workspace, rosterSearch]);

  const filteredLeaves = useMemo(() => {
    if (!workspace) return [];
    return workspace.applied_leaves.filter((lr) => {
      const isHalf = Boolean(lr.is_half_day) || Number(lr.day_count) === 0.5;
      if (leaveFilter === "DRAFT") return lr.status === "DRAFT";
      if (leaveFilter === "HALF_DAY") return isHalf;
      if (leaveFilter === "APPROVED") return lr.status === "APPROVED";
      if (leaveFilter === "REJECTED") return lr.status === "REJECTED";
      return true;
    });
  }, [workspace, leaveFilter]);

  const filteredSheets = useMemo(() => {
    if (!workspace) return [];
    const q = sheetSearch.trim().toLowerCase();
    return workspace.staff_sheets.filter((s) => {
      if (sheetFilter === "DUE" && !["OVERDUE", "DUE_TODAY"].includes(s.cycle.due_status)) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.employee_code.toLowerCase().includes(q) ||
        s.department.toLowerCase().includes(q)
      );
    });
  }, [workspace, sheetFilter, sheetSearch]);

  const counts = workspace?.counts;

  return (
    <ERPPageShell
      eyebrow="Staff HR — Monthly Attendance, Leaves & Payslip Cycle"
      title="Staff Attendance & Cycle Workbench"
      subtitle="Tracks Permanent Monthly staff attendance, applied & half-day leaves, payslip generate cycle sheets (last generate date to next generate date), and audited manual override confirmation before drafting payslips."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "HR", href: ROUTES.admin.hr },
        { label: "Attendance" },
      ]}
      actions={[
        { href: ROUTES.admin.hrLeave, label: "Leave Portal", variant: "secondary" },
        { href: ROUTES.admin.hrPayroll, label: "Payroll Workbench", variant: "secondary" },
        { href: ROUTES.admin.hrStaff, label: "Staff Register", variant: "secondary" },
      ]}
      statusBadge={{ label: "Monthly Staff Only", tone: "info" }}
      stats={[
        {
          label: "Monthly Staff Present",
          value: loading || !counts ? "—" : `${counts.present_today}/${counts.monthly_staff_count}`,
          tone: "success",
        },
        {
          label: "Non-Monthly Exempt",
          value: loading || !counts ? "—" : counts.non_monthly_staff_count,
          tone: "default",
        },
        {
          label: "Applied Leaves (Half-Day)",
          value:
            loading || !counts
              ? "—"
              : `${counts.pending_leave_count} pending (${counts.pending_half_day_leave_count} HD)`,
          tone: counts && counts.pending_leave_count > 0 ? "warning" : "success",
        },
        {
          label: "Payslips Due / Overdue",
          value:
            loading || !counts
              ? "—"
              : `${counts.payslips_due_count} (${counts.payslips_overdue_count} overdue)`,
          tone: counts && counts.payslips_due_count > 0 ? "warning" : "success",
        },
      ]}
    >
      {/* Top workspace control bar & tab switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              {
                id: "daily",
                label: `Daily Attendance (${counts?.monthly_staff_count ?? 0})`,
              },
              {
                id: "leaves",
                label: `Applied & Half-Day Leaves (${counts?.pending_leave_count ?? 0} pending)`,
              },
              {
                id: "payslip",
                label: `Monthly Sheet & Payslip Confirm (${counts?.payslips_due_count ?? 0} due)`,
              },
              {
                id: "non_monthly",
                label: `Non-Monthly Exempt (${counts?.non_monthly_staff_count ?? 0})`,
              },
            ] as Array<{ id: WorkspaceTab; label: string }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition border ${
                tab === item.id
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-muted/50 text-muted-foreground border-border hover:text-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <Calendar className="h-3.5 w-3.5" />
            Date
            <input
              type="date"
              value={targetDate}
              onChange={(e) => {
                const nextDate = e.target.value;
                setTargetDate(nextDate);
                void loadWorkspace({ dateStr: nextDate });
              }}
              className="h-8 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground"
            />
          </label>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            disabled={loading || refreshing}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}
      {!loading && error && (
        <ERPErrorState title="Attendance workspace alert" description={error} onRetry={() => void loadWorkspace()} />
      )}
      {loading ? <ERPLoadingState label="Loading monthly staff attendance, leaves, and payslip cycle..." /> : null}

      {/* ═══════════════════════ TAB 1: DAILY ATTENDANCE (MONTHLY STAFF ONLY) */}
      {!loading && workspace && tab === "daily" && (
        <ERPSectionShell
          title={`Daily Roster for ${workspace.target_date} (Permanent Monthly Staff Only)`}
          description={`Attendance rate: ${counts?.attendance_rate_today ?? 0}% · Marked: ${(counts?.present_today ?? 0) + (counts?.half_day_today ?? 0) + (counts?.absent_today ?? 0) + (counts?.on_leave_today ?? 0)} · Unmarked: ${counts?.not_marked_today ?? 0} · Next payslip generate date: ${counts?.next_payslip_generate_date ?? "—"}`}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
                placeholder="Search monthly staff, code, dept..."
                className="h-9 w-60 rounded-lg border border-input bg-background px-3 text-xs outline-none focus:border-primary"
              />
              {selectedRosterIds.length > 0 && (
                <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1">
                  <span className="text-xs font-semibold">{selectedRosterIds.length} selected</span>
                  <select
                    value={bulkStatus}
                    onChange={(e) => setBulkStatus(e.target.value)}
                    className="h-7 rounded border border-input bg-background px-2 text-xs"
                  >
                    {VALID_ATTENDANCE_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s.replace(/_/g, " ")}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busyKey === "bulk-selected"}
                    onClick={() => void handleBulkMarkSelected()}
                    className="h-7 rounded bg-primary px-2.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                  >
                    Apply Bulk
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={busyKey === "mark-remaining"}
              onClick={() => void handleMarkUnmarkedPresent()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Mark Remaining Unmarked Present
            </button>
          </div>

          {filteredRoster.length === 0 ? (
            <ERPEmptyState
              title="No Permanent Monthly staff found"
              description="Only Permanent Monthly staff require daily attendance tracking. Non-monthly / non-permanent staff are shown in the Exempt tab."
            />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        aria-label="Select all roster"
                        checked={
                          filteredRoster.length > 0 &&
                          filteredRoster.every((r) => selectedRosterIds.includes(r.employee_id))
                        }
                        onChange={(e) =>
                          setSelectedRosterIds(
                            e.target.checked ? filteredRoster.map((r) => r.employee_id) : []
                          )
                        }
                      />
                    </th>
                    <th className="px-3 py-2.5">Monthly Staff</th>
                    <th className="px-3 py-2.5">Cycle / Payslip Due</th>
                    <th className="px-3 py-2.5">Applied / Half-Day Leave</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Hrs / OT</th>
                    <th className="px-3 py-2.5">Notes</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {filteredRoster.map((row) => {
                    const edit = rosterEdits[row.employee_id] ?? {
                      status: row.attendance?.status ?? "PRESENT",
                      worked_hours: row.attendance?.worked_hours ?? "0.00",
                      overtime_hours: row.attendance?.overtime_hours ?? "0.00",
                      notes: row.attendance?.notes ?? "",
                    };
                    const isChecked = selectedRosterIds.includes(row.employee_id);
                    const rowBusy = busyKey === `att-${row.employee_id}-${workspace.target_date}`;
                    return (
                      <tr key={row.employee_id} className="hover:bg-muted/20">
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) =>
                              setSelectedRosterIds((prev) =>
                                e.target.checked
                                  ? [...prev, row.employee_id]
                                  : prev.filter((id) => id !== row.employee_id)
                              )
                            }
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <Link
                            href={`${ROUTES.admin.hrStaff}/${row.employee_id}`}
                            className="font-semibold text-primary hover:underline"
                          >
                            {row.name}
                          </Link>
                          <div className="text-[11px] text-muted-foreground">
                            {row.employee_code} · {row.department || "General"}
                            {row.is_weekly_off_today ? (
                              <span className="ml-1.5 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                Weekly Off
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-col gap-1">
                            <span
                              className={`inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] font-bold ${dueBadgeClass(
                                row.cycle.due_status
                              )}`}
                            >
                              {dueLabel(
                                row.cycle.due_status,
                                row.cycle.days_overdue,
                                row.cycle.days_until_next_payslip
                              )}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              {row.cycle.cycle_start_date} → {row.cycle.cycle_end_date} (Pay Day {row.salary_pay_day})
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          {row.active_leave ? (
                            <div className="space-y-1">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  row.active_leave.status === "DRAFT"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-teal-100 text-teal-800"
                                }`}
                              >
                                {row.active_leave.status === "DRAFT" ? "Applied" : "Approved"} ·{" "}
                                {row.active_leave.is_half_day ? "0.5d Half-Day" : `${row.active_leave.day_count}d`}{" "}
                                {row.active_leave.leave_type_name}
                              </span>
                              {row.active_leave.status === "DRAFT" && (
                                <div className="flex gap-1">
                                  <button
                                    type="button"
                                    disabled={busyKey === `leave-${row.active_leave.id}`}
                                    onClick={() => void handleLeaveDecision(row.active_leave!.id, "APPROVE")}
                                    className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyKey === `leave-${row.active_leave.id}`}
                                    onClick={() => void handleLeaveDecision(row.active_leave!.id, "REJECT")}
                                    className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700"
                                  >
                                    Reject
                                  </button>
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-col gap-1">
                            <select
                              value={edit.status}
                              onChange={(e) =>
                                setRosterEdits((prev) => ({
                                  ...prev,
                                  [row.employee_id]: { ...edit, status: e.target.value },
                                }))
                              }
                              className="h-8 rounded border border-input bg-background px-2 text-xs font-semibold"
                            >
                              {VALID_ATTENDANCE_STATUSES.map((s) => (
                                <option key={s} value={s}>
                                  {s.replace(/_/g, " ")}
                                </option>
                              ))}
                            </select>
                            <span className="text-[10px] text-muted-foreground">
                              {row.attendance ? `Saved: ${row.attendance.status}` : "Not marked yet"}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex gap-1">
                            <input
                              type="number"
                              step="0.5"
                              value={edit.worked_hours}
                              title="Worked hours"
                              onChange={(e) =>
                                setRosterEdits((prev) => ({
                                  ...prev,
                                  [row.employee_id]: { ...edit, worked_hours: e.target.value },
                                }))
                              }
                              className="h-8 w-16 rounded border border-input bg-background px-1.5 text-xs"
                            />
                            <input
                              type="number"
                              step="0.5"
                              value={edit.overtime_hours}
                              title="Overtime hours"
                              onChange={(e) =>
                                setRosterEdits((prev) => ({
                                  ...prev,
                                  [row.employee_id]: { ...edit, overtime_hours: e.target.value },
                                }))
                              }
                              className="h-8 w-16 rounded border border-input bg-background px-1.5 text-xs"
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <input
                            value={edit.notes}
                            placeholder="Note"
                            onChange={(e) =>
                              setRosterEdits((prev) => ({
                                ...prev,
                                [row.employee_id]: { ...edit, notes: e.target.value },
                              }))
                            }
                            className="h-8 w-36 rounded border border-input bg-background px-2 text-xs"
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={() => void saveSingleAttendance(row.employee_id, workspace.target_date, edit)}
                              className="rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                            >
                              {rowBusy ? "Saving..." : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void selectEmployeeForCycle(
                                  row.employee_id,
                                  row.cycle.target_year,
                                  row.cycle.target_month
                                )
                              }
                              className="rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted"
                            >
                              Cycle Sheet →
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </ERPSectionShell>
      )}

      {/* ═══════════════════════ TAB 2: APPLIED & HALF-DAY LEAVES */}
      {!loading && workspace && tab === "leaves" && (
        <ERPSectionShell
          title="Applied & Half-Day Leaves Linked to Attendance"
          description="Approve or reject pending DRAFT leave requests (including 0.5 day half-day leaves). Approved half-day leaves automatically sync to HALF_DAY attendance and calculate without double deductions."
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "ALL", label: `All (${workspace.applied_leaves.length})` },
                  {
                    id: "DRAFT",
                    label: `Awaiting Approval (${workspace.applied_leaves.filter((l) => l.status === "DRAFT").length})`,
                  },
                  {
                    id: "HALF_DAY",
                    label: `Half-Day 0.5d (${
                      workspace.applied_leaves.filter((l) => Boolean(l.is_half_day) || Number(l.day_count) === 0.5)
                        .length
                    })`,
                  },
                  { id: "APPROVED", label: "Approved" },
                  { id: "REJECTED", label: "Rejected" },
                ] as Array<{ id: LeaveFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setLeaveFilter(f.id)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                    leaveFilter === f.id
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-background text-muted-foreground border-border"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setLeaveFormOpen((v) => !v)}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
            >
              {leaveFormOpen ? "Hide Leave Form" : "+ Apply Full / Half-Day Leave"}
            </button>
          </div>

          {leaveFormOpen && (
            <div className="mb-4 rounded-xl border border-border bg-muted/30 p-4 space-y-3">
              <div className="grid gap-3 md:grid-cols-5">
                <select
                  value={leaveForm.employee}
                  onChange={(e) => setLeaveForm((c) => ({ ...c, employee: e.target.value }))}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-xs"
                >
                  <option value="">Select staff…</option>
                  {workspace.daily_monthly_roster.map((r) => (
                    <option key={r.employee_id} value={r.employee_id}>
                      {r.name} ({r.employee_code}) · Monthly
                    </option>
                  ))}
                </select>
                <select
                  value={leaveForm.leave_type}
                  onChange={(e) => setLeaveForm((c) => ({ ...c, leave_type: e.target.value }))}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-xs"
                >
                  <option value="">Select leave type…</option>
                  {leaveTypes.map((lt) => (
                    <option key={lt.id} value={lt.id}>
                      {lt.name} ({lt.code}) · {lt.is_paid ? "Paid" : "Unpaid"}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={leaveForm.start_date}
                  onChange={(e) =>
                    setLeaveForm((c) => ({
                      ...c,
                      start_date: e.target.value,
                      end_date: c.is_half_day ? e.target.value : c.end_date,
                    }))
                  }
                  className="h-9 rounded-lg border border-input bg-background px-3 text-xs"
                />
                <input
                  type="date"
                  disabled={leaveForm.is_half_day}
                  value={leaveForm.is_half_day ? leaveForm.start_date : leaveForm.end_date}
                  onChange={(e) => setLeaveForm((c) => ({ ...c, end_date: e.target.value }))}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-xs disabled:opacity-50"
                />
                <input
                  placeholder="Reason"
                  value={leaveForm.reason}
                  onChange={(e) => setLeaveForm((c) => ({ ...c, reason: e.target.value }))}
                  className="h-9 rounded-lg border border-input bg-background px-3 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={leaveForm.is_half_day}
                    onChange={(e) =>
                      setLeaveForm((c) => ({
                        ...c,
                        is_half_day: e.target.checked,
                        end_date: e.target.checked ? c.start_date : c.end_date,
                      }))
                    }
                  />
                  Half-day leave (0.5 day)
                </label>
                <button
                  type="button"
                  disabled={busyKey === "create-leave"}
                  onClick={() => void handleCreateLeave()}
                  className="rounded-lg bg-emerald-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {busyKey === "create-leave" ? "Submitting..." : "Submit Leave Draft"}
                </button>
              </div>
            </div>
          )}

          {filteredLeaves.length === 0 ? (
            <ERPEmptyState title="No leaves in this filter" description="No matching leave requests found." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">Request</th>
                    <th className="px-3 py-2.5">Staff</th>
                    <th className="px-3 py-2.5">Leave Type</th>
                    <th className="px-3 py-2.5">Dates</th>
                    <th className="px-3 py-2.5">Duration</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {filteredLeaves.map((lr) => {
                    const isHalf = Boolean(lr.is_half_day) || Number(lr.day_count) === 0.5;
                    return (
                      <tr key={lr.id} className="hover:bg-muted/20">
                        <td className="px-3 py-2.5 font-mono">{lr.request_no}</td>
                        <td className="px-3 py-2.5">
                          <Link
                            href={`${ROUTES.admin.hrStaff}/${lr.employee}`}
                            className="font-semibold text-primary hover:underline"
                          >
                            {lr.employee_name}
                          </Link>
                          <div className="text-[11px] text-muted-foreground">
                            {(lr.employee_employment_type || "").replace(/_/g, " ")}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-medium">{lr.leave_type_name}</span>
                          <span className="ml-1.5 rounded-full bg-muted px-2 py-0.5 text-[10px]">
                            {lr.leave_type_is_paid ? "Paid" : "Unpaid"}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          {lr.start_date} → {lr.end_date}
                          {lr.reason ? <div className="text-[11px] text-muted-foreground">{lr.reason}</div> : null}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-bold">{lr.day_count}d</span>
                          {isHalf && (
                            <span className="ml-1.5 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-800">
                              Half Day
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              lr.status === "APPROVED"
                                ? "bg-emerald-100 text-emerald-800"
                                : lr.status === "REJECTED"
                                ? "bg-red-100 text-red-700"
                                : lr.status === "DRAFT"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {lr.status === "DRAFT" ? "Awaiting Decision" : lr.status}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex gap-1.5">
                            {lr.status === "DRAFT" && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyKey === `leave-${lr.id}`}
                                  onClick={() => void handleLeaveDecision(lr.id, "APPROVE")}
                                  className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={busyKey === `leave-${lr.id}`}
                                  onClick={() => void handleLeaveDecision(lr.id, "REJECT")}
                                  className="rounded border border-red-300 bg-red-50 px-2 py-1 text-xs font-semibold text-red-700"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {lr.attendance_tracked && (
                              <button
                                type="button"
                                onClick={() => void selectEmployeeForCycle(lr.employee)}
                                className="rounded border border-border px-2 py-1 text-xs font-semibold hover:bg-muted"
                              >
                                Cycle Sheet →
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </ERPSectionShell>
      )}

      {/* ═══════════════════════ TAB 3: MONTHLY CYCLE SHEET & MANUAL OVERRIDE CONFIRMATION */}
      {!loading && workspace && tab === "payslip" && (
        <div className="grid gap-4 xl:grid-cols-[340px_minmax(0,1fr)]">
          {/* Left selector queue */}
          <div className="rounded-xl border border-border bg-card p-3 space-y-3 h-fit">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                Monthly Staff Cycles ({workspace.staff_sheets.length})
              </h3>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setSheetFilter("ALL")}
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold border ${
                    sheetFilter === "ALL" ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground"
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setSheetFilter("DUE")}
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold border ${
                    sheetFilter === "DUE" ? "bg-amber-600 text-white border-amber-600" : "border-border text-muted-foreground"
                  }`}
                >
                  Due ({counts?.payslips_due_count ?? 0})
                </button>
              </div>
            </div>
            <input
              value={sheetSearch}
              onChange={(e) => setSheetSearch(e.target.value)}
              placeholder="Filter staff name or code..."
              className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs"
            />
            <div className="space-y-1.5 max-h-[680px] overflow-y-auto pr-1">
              {filteredSheets.map((item) => {
                const isSelected = activeDetail?.employee.id === item.employee_id;
                return (
                  <button
                    key={item.employee_id}
                    type="button"
                    onClick={() =>
                      void selectEmployeeForCycle(item.employee_id, item.period.year, item.period.month)
                    }
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      isSelected
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "border-border bg-background hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-foreground">{item.name}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {item.employee_code} · Pay Day {item.cycle.salary_pay_day}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${dueBadgeClass(
                          item.cycle.due_status
                        )}`}
                      >
                        {dueLabel(
                          item.cycle.due_status,
                          item.cycle.days_overdue,
                          item.cycle.days_until_next_payslip
                        )}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                      <span className="text-muted-foreground">
                        {item.period.date_from} → {item.period.date_to}
                      </span>
                      <span className="font-bold text-foreground">{fmtMoney(item.calculation.net_amount)}</span>
                    </div>
                    <div className="mt-1 text-[10px] text-muted-foreground">
                      P:{item.attendance_summary.present_days} · HD:{item.attendance_summary.half_day_count} · A:
                      {item.attendance_summary.absent_days} · UnpaidL:{item.attendance_summary.unpaid_leave_days_approved}d
                      {item.attendance_summary.pending_leave_count > 0 ? (
                        <span className="ml-1 font-semibold text-amber-700">
                          · {item.attendance_summary.pending_leave_count} pending leave
                        </span>
                      ) : null}
                      {item.existing_salary_sheet ? (
                        <span className="ml-1 font-semibold text-emerald-700">
                          · Sheet: {item.existing_salary_sheet.status}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Inspector: Monthly Sheet Detail + Override + Confirmation */}
          <div className="space-y-4">
            {!activeDetail ? (
              <ERPEmptyState
                title="Select a monthly staff member"
                description="Choose a Permanent Monthly staff member on the left to inspect their attendance cycle, applied & half-day leaves, calculation breakdown, and confirm payslip generation."
              />
            ) : (
              <>
                {/* Header + Cycle Date Range Controls */}
                <ERPSectionShell
                  title={`${activeDetail.employee.name} (${activeDetail.employee.employee_code}) — Cycle ${activeDetail.period.code}`}
                  description={`Last payslip date: ${activeDetail.cycle.last_payslip_generate_date ?? "None yet"} · Active cycle: ${activeDetail.period.date_from} to ${activeDetail.period.date_to} (${activeDetail.period.period_days} days) · Next payslip generate date: ${activeDetail.cycle.next_payslip_generate_date}`}
                >
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="grid gap-1 text-[11px] font-semibold text-muted-foreground">
                        Year
                        <input
                          type="number"
                          value={customYear ?? activeDetail.period.year}
                          onChange={(e) => setCustomYear(Number(e.target.value))}
                          className="h-8 w-20 rounded border border-input bg-background px-2 text-xs"
                        />
                      </label>
                      <label className="grid gap-1 text-[11px] font-semibold text-muted-foreground">
                        Month
                        <input
                          type="number"
                          value={customMonth ?? activeDetail.period.month}
                          onChange={(e) => setCustomMonth(Number(e.target.value))}
                          className="h-8 w-16 rounded border border-input bg-background px-2 text-xs"
                        />
                      </label>
                      <label className="grid gap-1 text-[11px] font-semibold text-muted-foreground">
                        Attendance From
                        <input
                          type="date"
                          value={customFrom || activeDetail.period.date_from}
                          onChange={(e) => setCustomFrom(e.target.value)}
                          className="h-8 rounded border border-input bg-background px-2 text-xs"
                        />
                      </label>
                      <label className="grid gap-1 text-[11px] font-semibold text-muted-foreground">
                        Attendance To
                        <input
                          type="date"
                          value={customTo || activeDetail.period.date_to}
                          onChange={(e) => setCustomTo(e.target.value)}
                          className="h-8 rounded border border-input bg-background px-2 text-xs"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busyKey === "preview"}
                        onClick={() => void handleRecalculatePreview()}
                        className="h-8 rounded-lg border border-primary bg-primary/10 px-3 text-xs font-semibold text-primary hover:bg-primary/20 disabled:opacity-50"
                      >
                        {busyKey === "preview" ? "Calculating..." : "Apply Date Range & Recalculate"}
                      </button>
                    </div>

                    {activeDetail.existing_salary_sheet && (
                      <div className="flex items-center gap-2">
                        <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-800">
                          Sheet #{activeDetail.existing_salary_sheet.id} · {activeDetail.existing_salary_sheet.status}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadHrSalarySheetPayslipPdf(
                              activeDetail.existing_salary_sheet!.id,
                              `payslip-${activeDetail.employee.employee_code}-${activeDetail.period.code}.pdf`
                            )
                          }
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs font-semibold hover:bg-muted"
                        >
                          <FileDown className="h-3.5 w-3.5" />
                          Payslip PDF
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Warnings */}
                  {(activeDetail.attendance_summary.pending_leave_count > 0 ||
                    activeDetail.attendance_summary.unmarked_working_days > 0 ||
                    activeDetail.attendance_summary.manual_leave_without_request_days > 0) && (
                    <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <div>
                        <strong>Review before confirming payslip:</strong>{" "}
                        {activeDetail.attendance_summary.pending_leave_count > 0
                          ? `${activeDetail.attendance_summary.pending_leave_count} pending leave request(s) (${activeDetail.attendance_summary.pending_leave_days}d) awaiting approval. `
                          : ""}
                        {activeDetail.attendance_summary.unmarked_working_days > 0
                          ? `${activeDetail.attendance_summary.unmarked_working_days} elapsed working day(s) are unmarked. `
                          : ""}
                        {activeDetail.attendance_summary.manual_leave_without_request_days > 0
                          ? `${activeDetail.attendance_summary.manual_leave_without_request_days} manual LEAVE attendance day(s) have no linked LeaveRequest (verify paid/unpaid treatment or adjust via Manual Override).`
                          : ""}
                      </div>
                    </div>
                  )}

                  {/* Attendance & Leave Summary Strip */}
                  <div className="mt-4 grid gap-2 grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 text-center text-xs">
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
                      <div className="text-lg font-bold text-emerald-800">{activeDetail.attendance_summary.present_days}</div>
                      <div className="text-[10px] font-semibold uppercase text-emerald-700">Present Days</div>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
                      <div className="text-lg font-bold text-amber-800">{activeDetail.attendance_summary.half_day_count}</div>
                      <div className="text-[10px] font-semibold uppercase text-amber-700">
                        Half-Day ({activeDetail.attendance_summary.half_day_without_leave} uncov)
                      </div>
                    </div>
                    <div className="rounded-lg border border-red-200 bg-red-50/70 p-2.5">
                      <div className="text-lg font-bold text-red-800">{activeDetail.attendance_summary.absent_days}</div>
                      <div className="text-[10px] font-semibold uppercase text-red-700">Absent Days</div>
                    </div>
                    <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
                      <div className="text-lg font-bold text-sky-800">
                        {activeDetail.attendance_summary.paid_leave_days_approved}d /{" "}
                        {activeDetail.attendance_summary.unpaid_leave_days_approved}d
                      </div>
                      <div className="text-[10px] font-semibold uppercase text-sky-700">Paid / Unpaid Leave</div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/40 p-2.5">
                      <div className="text-lg font-bold text-foreground">
                        {activeDetail.attendance_summary.unmarked_working_days}
                      </div>
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">Unmarked Days</div>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/40 p-2.5">
                      <div className="text-lg font-bold text-foreground">
                        {activeDetail.attendance_summary.overtime_hours_total}h
                      </div>
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">Overtime Hours</div>
                    </div>
                  </div>
                </ERPSectionShell>

                {/* Applied & Approved Leaves overlapping this cycle */}
                {(activeDetail.attendance_summary.leave_requests?.length ?? 0) > 0 && (
                  <ERPSectionShell
                    title="Cycle Leaves (Full-Day & Half-Day)"
                    description="Leaves overlapping this payslip cycle. Approve/reject pending leaves directly here so calculations update accurately."
                  >
                    <div className="space-y-2">
                      {activeDetail.attendance_summary.leave_requests!.map((lr) => (
                        <div
                          key={lr.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
                        >
                          <div>
                            <span className="font-mono font-semibold">{lr.request_no}</span> ·{" "}
                            <span className="font-semibold">{lr.leave_type_name}</span> ({lr.is_paid ? "Paid" : "Unpaid"}) ·{" "}
                            {lr.start_date} → {lr.end_date} ·{" "}
                            <strong>{lr.is_half_day ? "0.5d Half-Day" : `${lr.day_count}d`}</strong>
                            {lr.reason ? <span className="text-muted-foreground"> — {lr.reason}</span> : null}
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                lr.status === "APPROVED"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : "bg-amber-100 text-amber-800"
                              }`}
                            >
                              {lr.status === "DRAFT" ? "Awaiting Approval" : lr.status}
                            </span>
                            {lr.status === "DRAFT" && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyKey === `leave-${lr.id}`}
                                  onClick={() => void handleLeaveDecision(lr.id, "APPROVE")}
                                  className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={busyKey === `leave-${lr.id}`}
                                  onClick={() => void handleLeaveDecision(lr.id, "REJECT")}
                                  className="rounded border border-red-300 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </ERPSectionShell>
                )}

                {/* Day-by-Day Attendance Grid */}
                <ERPSectionShell
                  title="Day-by-Day Attendance Register"
                  description="Shows each day of the active cycle with weekly off and half-day leave links."
                >
                  <div className="mb-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => setShowDayGrid((v) => !v)}
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      {showDayGrid ? "Collapse day-by-day grid" : "Show day-by-day grid"}
                    </button>
                  </div>
                  {showDayGrid && (
                    <div className="max-h-72 overflow-auto rounded-xl border border-border">
                      <table className="min-w-full divide-y divide-border text-xs">
                        <thead className="sticky top-0 bg-muted text-left uppercase text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2">Date</th>
                            <th className="px-3 py-2">Day</th>
                            <th className="px-3 py-2">Status</th>
                            <th className="px-3 py-2">Leave Link</th>
                            <th className="px-3 py-2">Worked / OT</th>
                            <th className="px-3 py-2 text-right">Quick Mark</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border bg-card">
                          {(activeDetail.attendance_summary.daily_rows ?? []).map((dr) => (
                            <tr key={dr.date} className={dr.is_weekly_off ? "bg-muted/20" : ""}>
                              <td className="px-3 py-1.5 font-mono">{dr.date}</td>
                              <td className="px-3 py-1.5">
                                {dr.weekday.slice(0, 3)}
                                {dr.is_weekly_off ? " (Off)" : ""}
                              </td>
                              <td className="px-3 py-1.5">
                                <span
                                  className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusPillClass(
                                    dr.status
                                  )}`}
                                >
                                  {dr.status ?? (dr.is_weekly_off ? "WEEKLY OFF" : dr.is_future ? "UPCOMING" : "UNMARKED")}
                                </span>
                              </td>
                              <td className="px-3 py-1.5">
                                {dr.leave_request_no ? (
                                  <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800">
                                    {dr.leave_request_no} · {dr.is_half_day_leave ? "0.5d" : `${dr.leave_day_count}d`}{" "}
                                    {dr.leave_type_name} ({dr.leave_is_paid ? "Paid" : "Unpaid"}) [{dr.leave_request_status}]
                                  </span>
                                ) : (
                                  "—"
                                )}
                              </td>
                              <td className="px-3 py-1.5">
                                {dr.worked_hours}h / {dr.overtime_hours}h
                              </td>
                              <td className="px-3 py-1.5 text-right whitespace-nowrap">
                                <div className="inline-flex gap-1">
                                  {VALID_ATTENDANCE_STATUSES.map((st) => (
                                    <button
                                      key={st}
                                      type="button"
                                      disabled={busyKey === `att-${activeDetail.employee.id}-${dr.date}`}
                                      onClick={() =>
                                        void saveSingleAttendance(activeDetail.employee.id, dr.date, {
                                          status: st,
                                          worked_hours: dr.worked_hours,
                                          overtime_hours: dr.overtime_hours,
                                          notes: dr.notes,
                                        })
                                      }
                                      className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                                        dr.status === st
                                          ? "border-primary bg-primary text-primary-foreground"
                                          : "border-border hover:bg-muted"
                                      }`}
                                    >
                                      {st === "HALF_DAY" ? "HD" : st[0]}
                                    </button>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </ERPSectionShell>

                {/* Payroll Calculation Breakdown */}
                <ERPSectionShell
                  title="Calculated Payslip Breakdown"
                  description={`Daily rate ${fmtMoney(activeDetail.calculation.daily_rate)} · OT rate ${fmtMoney(activeDetail.calculation.overtime_rate)}/hr · Outstanding staff advance ${fmtMoney(activeDetail.calculation.outstanding_advance)}`}
                >
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="min-w-full divide-y divide-border text-xs">
                      <thead className="bg-muted/40 text-left uppercase text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Component</th>
                          <th className="px-3 py-2">Type</th>
                          <th className="px-3 py-2">Source</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Rate</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-card">
                        {activeDetail.lines.map((line, idx) => (
                          <tr key={`${line.component_name}-${idx}`}>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-foreground">{line.component_name}</div>
                              {line.notes ? <div className="text-[11px] text-muted-foreground">{line.notes}</div> : null}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  line.component_type === "EARNING"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-red-100 text-red-700"
                                }`}
                              >
                                {line.component_type}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">{line.source_type}</td>
                            <td className="px-3 py-2 text-right">{line.quantity}</td>
                            <td className="px-3 py-2 text-right">{fmtMoney(line.rate)}</td>
                            <td className="px-3 py-2 text-right font-bold">{fmtMoney(line.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="mt-3 grid gap-3 sm:grid-cols-3 text-xs">
                    <div className="rounded-xl border border-border bg-muted/30 p-3">
                      <div className="text-muted-foreground uppercase font-semibold">Gross Earnings</div>
                      <div className="mt-1 text-lg font-bold text-foreground">
                        {fmtMoney(activeDetail.calculation.gross_amount)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/30 p-3">
                      <div className="text-muted-foreground uppercase font-semibold">Total Deductions</div>
                      <div className="mt-1 text-lg font-bold text-red-700">
                        -{fmtMoney(activeDetail.calculation.deductions_amount)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-3">
                      <div className="text-emerald-800 uppercase font-semibold">Net Payable</div>
                      <div className="mt-1 text-lg font-bold text-emerald-900">
                        {fmtMoney(activeDetail.calculation.net_amount)}
                      </div>
                    </div>
                  </div>
                </ERPSectionShell>

                {/* Manual Override & Mandatory Confirmation */}
                <ERPSectionShell
                  title="Manual Override & Explicit Payslip Confirmation"
                  description="Leave overrides blank to accept auto-calculated figures. Any override requires a documented audit reason before saving the DRAFT salary sheet."
                >
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 text-xs font-bold text-foreground">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-primary" />
                        <input
                          type="checkbox"
                          checked={overrideForm.override_enabled}
                          onChange={(e) =>
                            setOverrideForm((c) => ({ ...c, override_enabled: e.target.checked }))
                          }
                        />
                        Enable Manual Override Adjustments
                      </label>
                      <button
                        type="button"
                        disabled={busyKey === "preview"}
                        onClick={() => void handleRecalculatePreview()}
                        className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted disabled:opacity-50"
                      >
                        {busyKey === "preview" ? "Calculating..." : "Recalculate Preview"}
                      </button>
                    </div>

                    {overrideForm.override_enabled && (
                      <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">
                              Base Salary (Auto: {fmtMoney(activeDetail.calculation.calculated_values.base_salary)})
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              placeholder="Keep auto"
                              value={overrideForm.override_base_salary}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, override_base_salary: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">
                              Overtime Hours (Auto: {activeDetail.calculation.calculated_values.overtime_hours}h)
                            </span>
                            <input
                              type="number"
                              step="0.5"
                              placeholder="Keep auto"
                              value={overrideForm.override_overtime_hours}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, override_overtime_hours: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">
                              Unpaid Leave Days (Auto: {activeDetail.calculation.calculated_values.unpaid_leave_days}d)
                            </span>
                            <input
                              type="number"
                              step="0.5"
                              placeholder="Keep auto (0.5 allowed)"
                              value={overrideForm.override_unpaid_leave_days}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, override_unpaid_leave_days: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">
                              Absent / Uncov HD Days (Auto: {activeDetail.calculation.calculated_values.absence_days}d)
                            </span>
                            <input
                              type="number"
                              step="0.5"
                              disabled={overrideForm.waive_absence_deduction}
                              placeholder="Keep auto"
                              value={overrideForm.override_absent_days}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, override_absent_days: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2 disabled:opacity-50"
                            />
                          </label>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">
                              Advance Recovery (Auto: {fmtMoney(activeDetail.calculation.calculated_values.advance_recovery)})
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              placeholder="Keep auto"
                              value={overrideForm.override_advance_recovery}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, override_advance_recovery: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <div className="flex items-end pb-1">
                            <label className="inline-flex items-center gap-2 font-semibold text-foreground">
                              <input
                                type="checkbox"
                                checked={overrideForm.waive_absence_deduction}
                                onChange={(e) =>
                                  setOverrideForm((c) => ({ ...c, waive_absence_deduction: e.target.checked }))
                                }
                              />
                              Waive Absence Deduction (0.0d)
                            </label>
                          </div>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">Bonus / Addition Label</span>
                            <input
                              placeholder="Manual Addition / Bonus"
                              value={overrideForm.bonus_label}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, bonus_label: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">Bonus / Addition Amount</span>
                            <input
                              type="number"
                              step="0.01"
                              placeholder="0.00"
                              value={overrideForm.bonus_amount}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, bonus_amount: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">Extra Deduction Label</span>
                            <input
                              placeholder="Manual Deduction"
                              value={overrideForm.extra_deduction_label}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, extra_deduction_label: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <label className="grid gap-1">
                            <span className="font-semibold text-muted-foreground">Extra Deduction Amount</span>
                            <input
                              type="number"
                              step="0.01"
                              placeholder="0.00"
                              value={overrideForm.extra_deduction_amount}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, extra_deduction_amount: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                          <label className="grid gap-1 sm:col-span-2">
                            <span className="font-semibold text-muted-foreground">
                              Manual Override Reason (required if values modified)
                            </span>
                            <input
                              placeholder="Explain why manual override is applied for audit trail..."
                              value={overrideForm.override_reason}
                              onChange={(e) =>
                                setOverrideForm((c) => ({ ...c, override_reason: e.target.value }))
                              }
                              className="h-8 rounded border border-input bg-background px-2"
                            />
                          </label>
                        </div>
                      </div>
                    )}

                    {activeDetail.manual_override_applied && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <strong>Override Changes Pending Confirmation:</strong>{" "}
                        {activeDetail.override_changes
                          .map((c) => `${c.field}: ${c.calculated} → ${c.applied}`)
                          .join(" | ")}
                      </div>
                    )}

                    <div className="grid gap-3 md:grid-cols-2 text-xs">
                      <label className="grid gap-1">
                        <span className="font-semibold text-muted-foreground">Confirmation / Audit Note</span>
                        <input
                          placeholder="Optional confirmation note logged in audit trail"
                          value={confirmationNote}
                          onChange={(e) => setConfirmationNote(e.target.value)}
                          className="h-9 rounded-lg border border-input bg-background px-3 text-xs"
                        />
                      </label>
                      <div className="flex items-end">
                        <label className="inline-flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs font-medium text-foreground">
                          <input
                            type="checkbox"
                            checked={confirmChecked}
                            onChange={(e) => setConfirmChecked(e.target.checked)}
                            className="mt-0.5"
                          />
                          <span>
                            I confirm all attendance, applied &amp; half-day leaves, cycle dates, and net payable (
                            <strong>{fmtMoney(activeDetail.calculation.net_amount)}</strong>) for this draft payslip.
                          </span>
                        </label>
                      </div>
                    </div>

                    {activeDetail.existing_salary_sheet?.confirmation_audit && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
                        <strong>Last Confirmed:</strong>{" "}
                        {new Date(activeDetail.existing_salary_sheet.confirmation_audit.confirmed_at).toLocaleString("en-IN")}
                        {activeDetail.existing_salary_sheet.confirmation_audit.confirmed_by
                          ? ` by ${activeDetail.existing_salary_sheet.confirmation_audit.confirmed_by}`
                          : ""}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <button
                        type="button"
                        disabled={
                          busyKey === "confirm-payslip" ||
                          !confirmChecked ||
                          Boolean(
                            activeDetail.existing_salary_sheet &&
                              activeDetail.existing_salary_sheet.status !== "DRAFT"
                          )
                        }
                        onClick={() => void handleConfirmAndGenerate()}
                        className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                      >
                        <ShieldCheck className="h-4 w-4" />
                        {busyKey === "confirm-payslip"
                          ? "Confirming & Generating..."
                          : activeDetail.existing_salary_sheet?.status === "DRAFT"
                          ? "Confirm & Update Draft Salary Sheet"
                          : activeDetail.existing_salary_sheet
                          ? `Sheet Already ${activeDetail.existing_salary_sheet.status}`
                          : "Confirm & Generate Draft Salary Sheet"}
                      </button>

                      <Link
                        href={ROUTES.admin.hrPayroll}
                        className="text-xs font-semibold text-primary hover:underline"
                      >
                        Proceed to Payroll Workbench (Approve / Post / Pay) →
                      </Link>
                    </div>
                  </div>
                </ERPSectionShell>
              </>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════ TAB 4: NON-MONTHLY / NON-PERMANENT EXEMPT STAFF */}
      {!loading && workspace && tab === "non_monthly" && (
        <ERPSectionShell
          title="Non-Monthly / Non-Permanent Staff (Attendance Exempt)"
          description="Daily attendance sheets are intentionally skipped for Temporary, Daily Wage, Hourly, Piece-Rate, Manufacturing, and Service staff so attendance counts remain strictly accurate for Permanent Monthly staff."
        >
          {workspace.non_monthly_staff.length === 0 ? (
            <ERPEmptyState
              title="No non-monthly active staff"
              description="All active staff are currently configured as Permanent Monthly."
            />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">Code</th>
                    <th className="px-3 py-2.5">Staff Name</th>
                    <th className="px-3 py-2.5">Employment Type</th>
                    <th className="px-3 py-2.5">Department</th>
                    <th className="px-3 py-2.5">Attendance Rule</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {workspace.non_monthly_staff.map((emp) => (
                    <tr key={emp.id} className="hover:bg-muted/20">
                      <td className="px-3 py-2.5 font-mono">{emp.employee_code}</td>
                      <td className="px-3 py-2.5 font-semibold">
                        <Link href={`${ROUTES.admin.hrStaff}/${emp.id}`} className="text-primary hover:underline">
                          {emp.name}
                        </Link>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold">
                          <Users className="h-3 w-3" />
                          {emp.employment_type.replace(/_/g, " ")}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">{emp.department || "—"}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{emp.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ERPSectionShell>
      )}
    </ERPPageShell>
  );
}

export default function AdminHrAttendancePage() {
  return (
    <Suspense fallback={<ERPLoadingState label="Loading Staff Attendance Workbench..." />}>
      <AdminHrAttendanceWorkspaceInner />
    </Suspense>
  );
}
