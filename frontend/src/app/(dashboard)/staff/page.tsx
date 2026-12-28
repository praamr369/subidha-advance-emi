"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Bell,
  CalendarCheck2,
  CalendarOff,
  CheckSquare,
  FileText,
  UserCircle2,
  Wallet,
} from "lucide-react";

import StaffDataPage from "@/components/staff/StaffDataPage";
import StaffDashboardExtras from "@/components/staff/StaffDashboardExtras";
import { ROUTES } from "@/lib/routes";
import type { StaffWorkSheetPayload } from "@/services/admin-hr";
import {
  getStaffDashboard,
  getStaffTasks,
  getStaffWorkSheet,
  type StaffDashboardPayload,
  type StaffTask,
} from "@/services/staff";

function Money({ value }: { value?: string | null }) {
  return <span>₹{Number(value ?? 0).toLocaleString("en-IN")}</span>;
}

function StaffWorkSheetCard() {
  const [sheet, setSheet] = useState<StaffWorkSheetPayload | null>(null);
  useEffect(() => {
    getStaffWorkSheet().then(setSheet).catch(() => setSheet(null));
  }, []);
  if (!sheet || (sheet.jobs.length === 0 && sheet.advances.length === 0)) return null;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">My Work &amp; Payouts</div>
          <div className="mt-1 text-base font-bold text-foreground">Jobs Completed: {sheet.summary.total_job_count}</div>
        </div>
        {sheet.summary.avg_completion_days != null && (
          <span className="rounded-full bg-indigo-100 px-2.5 py-1 text-xs font-bold text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200">
            Avg {sheet.summary.avg_completion_days}d / job
          </span>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl bg-muted/50 p-2.5">
          <div className="text-xs font-semibold uppercase text-muted-foreground">Earned</div>
          <div className="text-sm font-bold"><Money value={sheet.summary.total_earned} /></div>
        </div>
        <div className="rounded-xl bg-emerald-50/80 p-2.5 dark:bg-emerald-950/30">
          <div className="text-xs font-semibold uppercase text-emerald-700 dark:text-emerald-300">Paid Direct</div>
          <div className="text-sm font-bold text-emerald-800 dark:text-emerald-200"><Money value={sheet.summary.total_paid_direct} /></div>
        </div>
        <div className="rounded-xl bg-amber-50/80 p-2.5 dark:bg-amber-950/30">
          <div className="text-xs font-semibold uppercase text-amber-700 dark:text-amber-300">Pending</div>
          <div className="text-sm font-bold text-amber-800 dark:text-amber-200"><Money value={sheet.summary.total_unpaid_jobs} /></div>
        </div>
        <div className="rounded-xl bg-rose-50/80 p-2.5 dark:bg-rose-950/30">
          <div className="text-xs font-semibold uppercase text-rose-700 dark:text-rose-300">Advance Due</div>
          <div className="text-sm font-bold text-rose-800 dark:text-rose-200"><Money value={sheet.summary.total_advances_outstanding} /></div>
        </div>
      </div>
      <div className="mt-3 space-y-2">
        {sheet.jobs.slice(0, 6).map((j) => (
          <div key={`${j.kind}-${j.line_id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-background px-3 py-2 text-xs">
            <div className="min-w-0">
              <div className="font-semibold text-foreground">{j.activity_name} {j.product_name ? `· ${j.product_name}` : ""}</div>
              <div className="text-xs text-muted-foreground">{j.job_no} · {j.piece_count} pc × ₹{Number(j.rate_per_unit).toLocaleString("en-IN")}{j.days_taken != null ? ` · ${j.days_taken}d` : ""}</div>
            </div>
            <div className="text-right">
              <div className="font-bold"><Money value={j.wage_amount} /></div>
              <div className={`text-xs font-bold ${j.is_paid ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>
                {j.is_paid ? `Paid${j.payment_mode ? ` (${j.payment_mode})` : ""}` : "Pending"}
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function StaffOpenTasksCard() {
  const [tasks, setTasks] = useState<StaffTask[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    getStaffTasks()
      .then((res) => setTasks((res.results ?? []).filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS")))
      .catch(() => setTasks([]))
      .finally(() => setLoaded(true));
  }, []);
  if (!loaded) return null;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Today&apos;s Tasks</div>
          <div className="mt-1 text-base font-bold text-foreground">
            {tasks.length === 0 ? "All caught up!" : `${tasks.length} open task(s)`}
          </div>
        </div>
        <Link
          href={ROUTES.staff.tasks}
          className="inline-flex min-h-[40px] items-center rounded-xl border border-border bg-background px-3 text-xs font-bold text-primary hover:bg-muted"
        >
          Open Tasks
        </Link>
      </div>
      {tasks.length > 0 ? (
        <div className="mt-3 space-y-2">
          {tasks.slice(0, 4).map((t) => (
            <Link
              key={t.id}
              href={ROUTES.staff.tasks}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-background px-3 py-2.5 text-xs transition hover:bg-muted/40"
            >
              <div className="min-w-0">
                <div className="truncate font-semibold text-foreground">{t.title}</div>
                {t.due_date ? (
                  <div className="text-[11px] text-muted-foreground">Due {t.due_date}</div>
                ) : null}
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                  t.priority === "HIGH"
                    ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                    : t.priority === "MEDIUM"
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                      : "bg-muted text-muted-foreground"
                }`}
              >
                {t.priority}
              </span>
            </Link>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export default function StaffDashboardPage() {
  return (
    <StaffDataPage<StaffDashboardPayload>
      title="Staff Dashboard"
      description="Your own staff profile, attendance, open tasks, leave requests, and read-only payroll posture."
      load={getStaffDashboard}
      render={(data) => (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Profile</div>
              <div className="mt-2 text-xl font-semibold text-foreground">{data.profile.profile.name}</div>
              <div className="mt-1 text-sm text-muted-foreground">{data.profile.profile.employee_code}</div>
              <div className="mt-4 text-sm text-muted-foreground">{data.profile.profile.designation || "Designation not set"}</div>
              <Link className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border bg-background px-4 py-2 text-sm font-bold text-foreground hover:bg-muted active:scale-95 touch-manipulation" href={ROUTES.staff.profile}>View profile</Link>
            </section>

            <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Today attendance</div>
              <div className="mt-2 text-xl font-semibold text-foreground">{data.today_attendance?.status || "Not marked"}</div>
              <div className="mt-1 text-sm text-muted-foreground">Worked hours: {data.today_attendance?.worked_hours || "0.00"}</div>
              <Link className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border bg-background px-4 py-2 text-sm font-bold text-foreground hover:bg-muted active:scale-95 touch-manipulation" href={ROUTES.staff.attendance}>Attendance</Link>
            </section>

            <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Latest salary</div>
              <div className="mt-2 text-xl font-semibold text-foreground"><Money value={data.salary_summary.latest_payslip?.net_amount ?? data.salary_summary.base_salary} /></div>
              <div className="mt-1 text-sm text-muted-foreground">Payslips: {data.reports.payslip_count || 0}</div>
              <Link className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border bg-background px-4 py-2 text-sm font-bold text-foreground hover:bg-muted active:scale-95 touch-manipulation" href={ROUTES.staff.payslips}>Payslips</Link>
            </section>
          </div>

          {/* Mobile-First Quick Actions */}
          <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Quick Actions</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
              {[
                { href: ROUTES.staff.attendance, label: "Attendance", icon: <CalendarCheck2 className="h-4 w-4 text-emerald-600" /> },
                { href: ROUTES.staff.tasks, label: "My Tasks", icon: <CheckSquare className="h-4 w-4 text-sky-600" /> },
                { href: ROUTES.staff.leave, label: "Leave", icon: <CalendarOff className="h-4 w-4 text-amber-600" /> },
                { href: ROUTES.staff.salary, label: "Salary", icon: <Wallet className="h-4 w-4 text-violet-600" /> },
                { href: ROUTES.staff.payslips, label: "Payslips", icon: <FileText className="h-4 w-4 text-indigo-600" /> },
                { href: ROUTES.staff.notifications, label: "Alerts", icon: <Bell className="h-4 w-4 text-rose-600" /> },
                { href: ROUTES.staff.profile, label: "Profile", icon: <UserCircle2 className="h-4 w-4 text-muted-foreground" /> },
              ].map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="flex min-h-[52px] flex-col items-center justify-center gap-1 rounded-xl border border-border bg-background p-2.5 text-center text-xs font-semibold text-foreground transition hover:bg-muted active:scale-95 touch-manipulation"
                >
                  {item.icon}
                  <span>{item.label}</span>
                </Link>
              ))}
            </div>
          </section>

          <StaffDashboardExtras alreadyMarkedToday={Boolean(data.today_attendance?.status)} />
          <StaffOpenTasksCard />
          <StaffWorkSheetCard />
        </div>
      )}
    />
  );
}
