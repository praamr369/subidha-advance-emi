"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Banknote,
  CalendarCheck,
  CalendarX,
  FileText,
  Receipt,
  UserCheck,
  WalletCards,
} from "lucide-react";
import type { ComponentType } from "react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import StatCard from "@/components/ui/StatCard";
import { WorkflowCard } from "@/components/ui/operations";
import { ROUTES } from "@/lib/routes";
import { getHrSummary, type HrSummary } from "@/services/admin-hr";

export default function AdminHrWorkspacePage() {
  const [payload, setPayload] = useState<HrSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loading = !payload && !error;

  async function refresh() {
    try {
      const data = await getHrSummary();
      setPayload(data);
      setError(null);
    } catch (err: unknown) {
      setPayload(null);
      setError(err instanceof Error ? err.message : "Unable to load HR summary.");
    }
  }

  useEffect(() => {
    let active = true;
    void getHrSummary()
      .then((data) => {
        if (!active) return;
        setPayload(data);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setPayload(null);
        setError(err instanceof Error ? err.message : "Unable to load HR summary.");
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <ERPPageShell
      eyebrow="Staff HR — Staff profile source"
      title="HR & Staff Workspace"
      subtitle="Staff HR command center: staff profile source, onboarding workflow, attendance source workflow, payroll setup, and salary payment source. No payroll accounting posting from this page."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "HR" },
      ]}
      actions={[
        { href: ROUTES.admin.hrStaff, label: "Staff Register", variant: "primary" },
        { href: ROUTES.admin.hrAttendance, label: "Attendance", variant: "secondary" },
        { href: ROUTES.admin.hrLeave, label: "Leave Requests", variant: "secondary" },
        { href: ROUTES.admin.hrExpenses, label: "Expense Claims", variant: "secondary" },
        { href: ROUTES.admin.hrStaffDocuments, label: "Staff Documents", variant: "secondary" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" }}
      stats={[
        { label: "Monthly staff", value: payload ? payload.total_active_staff : "—", tone: payload ? "info" : "default" },
        { label: "Present today", value: payload ? payload.today_present : "—", tone: payload ? "success" : "default" },
        { label: "Leave pending", value: payload ? `${payload.pending_leave_requests}${payload.half_day_leaves_pending ? ` (${payload.half_day_leaves_pending} HD)` : ""}` : "—", tone: payload && payload.pending_leave_requests > 0 ? "warning" : "success" },
        { label: "Payslips due", value: payload ? (payload.payslips_due_count ?? 0) : "—", tone: payload && (payload.payslips_overdue_count ?? 0) > 0 ? "danger" : payload && (payload.payslips_due_count ?? 0) > 0 ? "warning" : "success" },
      ]}
    >
      {loading ? <ERPLoadingState label="Loading HR workspace..." /> : null}
      {!loading && error ? (
        <ERPErrorState title="HR workspace unavailable" description={error} onRetry={() => void refresh()} />
      ) : null}
      {!loading && !error && !payload ? (
        <ERPEmptyState title="HR summary unavailable" description="Try refreshing the page. If the issue persists, verify HR summary service availability." />
      ) : null}

      {payload ? (
        <>
          <WorkflowCard
            title="HR & Staff — separation rules"
            description="Staff profile source, onboarding workflow, attendance source workflow, payroll setup, and salary payment source live here. Payroll accounting bridge status and reconciliation evidence are in Accounting & Reconciliation. No payroll journal, money movement, receipt, accounting bridge posting, or reconciliation item is created from any page in this group."
          />
          <ERPSectionShell title="Work queue" description="Snapshot summary from existing HR registers and payroll-safe models (monthly staff attendance & payslip cycles).">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <StatCard label="Non-monthly exempt" value={payload.non_monthly_staff_count ?? 0} tone="default" />
              <StatCard label="Payslips overdue" value={payload.payslips_overdue_count ?? 0} tone={(payload.payslips_overdue_count ?? 0) > 0 ? "danger" : "success"} />
              <StatCard label="Next payslip date" value={payload.next_payslip_generate_date ?? "All clear"} tone="info" />
              <StatCard label="Expense claims pending" value={payload.pending_expense_claims} tone={payload.pending_expense_claims > 0 ? "warning" : "success"} />
              <StatCard label="Payroll pending" value={payload.payroll_pending} tone={payload.payroll_pending > 0 ? "info" : "success"} />
              <StatCard label="Salary payments count" value={payload.salary_payment_pending} tone="default" />
              <StatCard label="Approved leaves today" value={payload.approved_leaves_today ?? 0} tone="info" />
              <StatCard label="As of" value={new Date(payload.as_of).toLocaleString("en-IN")} tone="default" />
            </div>
          </ERPSectionShell>

          <ERPSectionShell title="Quick routes" description="Open HR source workflow workspaces. Staff creation, attendance, payroll setup, and salary payments do not create journals, accounting bridge postings, or reconciliation records.">
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {(
                [
                  { label: "Staff Register", href: ROUTES.admin.hrStaff, Icon: UserCheck },
                  { label: "Attendance", href: ROUTES.admin.hrAttendance, Icon: CalendarCheck },
                  { label: "Payroll", href: ROUTES.admin.hrPayroll, Icon: WalletCards },
                  { label: "Salary Payments", href: ROUTES.admin.hrSalaryPayments, Icon: Banknote },
                  { label: "Leave Requests", href: ROUTES.admin.hrLeave, Icon: CalendarX },
                  { label: "Expense Claims", href: ROUTES.admin.hrExpenses, Icon: Receipt },
                  { label: "Staff Documents", href: ROUTES.admin.hrStaffDocuments, Icon: FileText },
                ] as { label: string; href: string; Icon: ComponentType<{ className?: string }> }[]
              ).map(({ label, href, Icon }) => (
                <Link
                  key={label}
                  href={href}
                  className="flex items-center gap-2.5 rounded-xl border border-border bg-background px-4 py-3 text-sm font-semibold text-foreground transition hover:bg-muted hover:border-border"
                >
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  {label}
                </Link>
              ))}
            </div>
          </ERPSectionShell>
        </>
      ) : null}
    </ERPPageShell>
  );
}
