"use client";

import { useEffect, useState } from "react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { ROUTES } from "@/lib/routes";
import {
  createHrLeaveRequest,
  listHrLeaveRequests,
  listHrLeaveTypes,
  listHrStaff,
  patchHrLeaveRequest,
  type HrLeaveRequest,
  type HrLeaveType,
  type HrStaff,
} from "@/services/admin-hr";

export default function AdminHrLeaveRequestsPage() {
  const [rows, setRows] = useState<HrLeaveRequest[]>([]);
  const [staff, setStaff] = useState<HrStaff[]>([]);
  const [leaveTypes, setLeaveTypes] = useState<HrLeaveType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    employee: "",
    leave_type: "",
    start_date: "",
    end_date: "",
    is_half_day: false,
    reason: "",
  });

  async function load() {
    try {
      setLoading(true);
      const [payload, staffPayload, leaveTypePayload] = await Promise.all([
        listHrLeaveRequests(),
        listHrStaff(),
        listHrLeaveTypes({ is_active: 1 }),
      ]);
      setRows(payload.results);
      setStaff(staffPayload.results);
      setLeaveTypes(leaveTypePayload.results);
      setError(null);
    } catch (err: unknown) {
      setRows([]);
      setError(err instanceof Error ? err.message : "Unable to load leave requests.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function act(id: number, action: "APPROVE" | "REJECT") {
    try {
      await patchHrLeaveRequest(id, { action, reason: action === "REJECT" ? "Rejected by admin" : undefined });
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Leave action failed.");
    }
  }

  async function createForStaff() {
    if (!form.employee || !form.leave_type || !form.start_date) {
      setError("Select staff, leave type, and a start date.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await createHrLeaveRequest({
        employee: Number(form.employee),
        leave_type: Number(form.leave_type),
        start_date: form.start_date,
        end_date: form.is_half_day ? form.start_date : form.end_date || undefined,
        is_half_day: form.is_half_day,
        day_count: form.is_half_day ? "0.5" : undefined,
        reason: form.reason || undefined,
      });
      setForm({ employee: "", leave_type: "", start_date: "", end_date: "", is_half_day: false, reason: "" });
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to create leave request for staff.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="Staff HR"
      title="Leave Requests"
      subtitle="Approve or reject leave requests (existing leave workflow)."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "HR", href: ROUTES.admin.hr },
        { label: "Leave" },
      ]}
      actions={[
        { href: `${ROUTES.admin.hrAttendance}?tab=leaves`, label: "Attendance & Leaves Workspace", variant: "secondary" },
        { href: ROUTES.admin.hrPayroll, label: "Payroll", variant: "secondary" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" }}
      stats={[
        { label: "Requests", value: loading ? "—" : rows.length, tone: "info" },
        { label: "Awaiting decision", value: loading ? "—" : rows.filter(r => String(r.status).toUpperCase() === "DRAFT").length, tone: !loading && rows.filter(r => String(r.status).toUpperCase() === "DRAFT").length > 0 ? "warning" : "success" },
        { label: "Half-Day (0.5d)", value: loading ? "—" : rows.filter(r => Boolean(r.is_half_day) || Number(r.day_count) === 0.5).length, tone: "info" },
        { label: "Approved", value: loading ? "—" : rows.filter(r => String(r.status).toUpperCase() === "APPROVED").length, tone: "success" },
      ]}
    >
      {loading ? <ERPLoadingState label="Loading leave requests..." /> : null}
      {!loading && error ? <ERPErrorState title="Leave requests unavailable" description={error} onRetry={() => void load()} /> : null}

      {!loading ? (
        <ERPSectionShell title="Apply leave for staff" description="Raise a full-day or half-day (0.5 day) leave request on a staff member's behalf. Approved half-day leaves sync automatically to HALF_DAY attendance and avoid double deduction.">
          <div className="grid gap-3 md:grid-cols-5">
            <select className="rounded-xl border px-3 py-2 text-sm" value={form.employee} onChange={(e) => setForm((c) => ({ ...c, employee: e.target.value }))}>
              <option value="">Select staff</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.employee_code})</option>)}
            </select>
            <select className="rounded-xl border px-3 py-2 text-sm" value={form.leave_type} onChange={(e) => setForm((c) => ({ ...c, leave_type: e.target.value }))}>
              <option value="">Select leave type</option>
              {leaveTypes.map((lt) => <option key={lt.id} value={lt.id}>{lt.name} ({lt.code}) · {lt.is_paid ? "Paid" : "Unpaid"}</option>)}
            </select>
            <input
              type="date"
              className="rounded-xl border px-3 py-2 text-sm"
              value={form.start_date}
              onChange={(e) =>
                setForm((c) => ({
                  ...c,
                  start_date: e.target.value,
                  end_date: c.is_half_day ? e.target.value : c.end_date,
                }))
              }
            />
            <input
              type="date"
              disabled={form.is_half_day}
              className="rounded-xl border px-3 py-2 text-sm disabled:opacity-50"
              placeholder="End date (optional)"
              value={form.is_half_day ? form.start_date : form.end_date}
              onChange={(e) => setForm((c) => ({ ...c, end_date: e.target.value }))}
            />
            <input className="rounded-xl border px-3 py-2 text-sm" placeholder="Reason" value={form.reason} onChange={(e) => setForm((c) => ({ ...c, reason: e.target.value }))} />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
              <input
                type="checkbox"
                checked={form.is_half_day}
                onChange={(e) =>
                  setForm((c) => ({
                    ...c,
                    is_half_day: e.target.checked,
                    end_date: e.target.checked ? c.start_date : c.end_date,
                  }))
                }
              />
              Half-day leave (0.5 day)
            </label>
            <button type="button" disabled={creating} className="rounded-xl border bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50" onClick={() => void createForStaff()}>
              {creating ? "Creating..." : "Apply leave for staff"}
            </button>
          </div>
        </ERPSectionShell>
      ) : null}

      {!loading && !error && rows.length === 0 ? (
        <ERPEmptyState title="No leave requests" description="Leave requests will appear once staff submits them through the leave module." />
      ) : null}

      {!loading && !error && rows.length > 0 ? (
        <ERPSectionShell title="Leave requests" description="Approve/reject actions call the existing leave workflow.">
          <div className="overflow-auto">
            <table className="min-w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4">Request</th>
                  <th className="py-2 pr-4">Employee</th>
                  <th className="py-2 pr-4">Type</th>
                  <th className="py-2 pr-4">Dates</th>
                  <th className="py-2 pr-4">Days</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const isHalf = Boolean(row.is_half_day) || Number(row.day_count) === 0.5;
                  return (
                    <tr key={row.id} className="border-t border-border/60">
                      <td className="py-2 pr-4 font-mono text-xs">{row.request_no}</td>
                      <td className="py-2 pr-4">
                        <div className="font-medium">{row.employee_name}</div>
                        {row.reason ? <div className="text-xs text-muted-foreground">{row.reason}</div> : null}
                      </td>
                      <td className="py-2 pr-4 text-xs">
                        {row.leave_type_name}
                        {typeof row.leave_type_is_paid === "boolean" ? (
                          <span className="ml-1.5 rounded-full bg-muted px-2 py-0.5 text-[10px]">
                            {row.leave_type_is_paid ? "Paid" : "Unpaid"}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 pr-4 text-xs">
                        {row.start_date} → {row.end_date}
                      </td>
                      <td className="py-2 pr-4">
                        <span className="font-semibold">{row.day_count}d</span>
                        {isHalf ? (
                          <span className="ml-1.5 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-800">
                            Half Day
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 pr-4 font-semibold text-xs">{row.status}</td>
                      <td className="py-2 pr-4">
                        {String(row.status).toUpperCase() === "DRAFT" ? (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => void act(row.id, "APPROVE")}
                              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void act(row.id, "REJECT")}
                              className="rounded-lg border border-red-200 bg-red-50 px-3 py-1 text-xs font-semibold text-red-800"
                            >
                              Reject
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </ERPSectionShell>
      ) : null}
    </ERPPageShell>
  );
}
