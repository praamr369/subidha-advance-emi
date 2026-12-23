"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getStaffTasks,
  completeStaffTask,
  type StaffTask,
} from "@/services/staff";
import {
  listStaffServiceJobs,
  updateStaffServiceJobStatus,
  type StaffServiceJob,
} from "@/services/service-warranty";

function formatDate(value: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

const PRIORITY_STYLE: Record<string, string> = {
  HIGH: "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300",
  MEDIUM: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  LOW: "bg-muted text-muted-foreground",
};

const STATUS_STYLE: Record<string, string> = {
  OPEN: "bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300",
  IN_PROGRESS: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  DONE: "bg-green-100 text-green-800 dark:bg-green-950/50 dark:text-green-300",
  CANCELLED: "bg-muted text-muted-foreground",
};

export default function StaffTasksPage() {
  const [tasks, setTasks] = useState<StaffTask[]>([]);
  const [serviceJobs, setServiceJobs] = useState<StaffServiceJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [busyJobId, setBusyJobId] = useState<number | null>(null);
  const [filter, setFilter] = useState<string>("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [payload, jobsRes] = await Promise.all([
        getStaffTasks(),
        listStaffServiceJobs().catch(() => ({ count: 0, results: [] })),
      ]);
      setTasks(payload.results ?? []);
      setServiceJobs(jobsRes.results ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tasks.");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleJobAction = useCallback(
    async (jobId: number, status: "IN_PROGRESS" | "COMPLETED") => {
      setBusyJobId(jobId);
      try {
        await updateStaffServiceJobStatus(jobId, { status });
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to update service job.");
      } finally {
        setBusyJobId(null);
      }
    },
    [load]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const handleAction = useCallback(
    async (taskId: number, status: "IN_PROGRESS" | "DONE") => {
      setBusyId(taskId);
      try {
        await completeStaffTask(taskId, { status });
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to update task.");
      } finally {
        setBusyId(null);
      }
    },
    [load]
  );

  const filtered = useMemo(() => {
    if (filter === "all") return tasks;
    if (filter === "open")
      return tasks.filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS");
    return tasks.filter((t) => t.status === filter.toUpperCase());
  }, [tasks, filter]);

  const counts = useMemo(
    () => ({
      total: tasks.length,
      open: tasks.filter((t) => t.status === "OPEN").length,
      inProgress: tasks.filter((t) => t.status === "IN_PROGRESS").length,
      done: tasks.filter((t) => t.status === "DONE").length,
    }),
    [tasks]
  );

  return (
    <div className="space-y-6 p-1">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold text-foreground">My Tasks</h1>
        <p className="text-sm text-muted-foreground">
          Tasks assigned to you. Mark progress or completion as you go.
        </p>
      </header>

      <section className="grid gap-3 sm:grid-cols-4">
        {[
          { label: "Total", value: counts.total },
          { label: "Open", value: counts.open },
          { label: "In progress", value: counts.inProgress },
          { label: "Done", value: counts.done },
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-2xl border border-border bg-card p-4 shadow-sm"
          >
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {card.label}
            </div>
            <div className="mt-2 text-2xl font-semibold text-foreground">
              {card.value}
            </div>
          </div>
        ))}
      </section>

      <div className="flex flex-wrap gap-2">
        {["all", "open", "done", "cancelled"].map((key) => (
          <button
            key={key}
            onClick={() => setFilter(key)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium capitalize transition min-h-[38px] touch-manipulation ${
              filter === key
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:bg-muted/70"
            }`}
          >
            {key}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading tasks…</p>
      ) : filtered.length === 0 ? (
        <p className="rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          No tasks for this filter.
        </p>
      ) : (
        <section className="space-y-3">
          {filtered.map((task) => {
            const closed =
              task.status === "DONE" || task.status === "CANCELLED";
            return (
              <article
                key={task.id}
                className="rounded-2xl border border-border bg-card p-4 shadow-sm"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold text-foreground">
                        {task.title}
                      </h3>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          PRIORITY_STYLE[task.priority] ?? ""
                        }`}
                      >
                        {task.priority}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          STATUS_STYLE[task.status] ?? ""
                        }`}
                      >
                        {task.status.replace("_", " ")}
                      </span>
                    </div>
                    {task.description && (
                      <p className="text-sm text-muted-foreground">
                        {task.description}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      Due: {formatDate(task.due_date)}
                    </p>
                  </div>

                  {!closed && (
                    <div className="flex shrink-0 gap-2">
                      {task.status === "OPEN" && (
                        <button
                          onClick={() => handleAction(task.id, "IN_PROGRESS")}
                          disabled={busyId === task.id}
                          className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
                        >
                          Start
                        </button>
                      )}
                      <button
                        onClick={() => handleAction(task.id, "DONE")}
                        disabled={busyId === task.id}
                        className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
                      >
                        {busyId === task.id ? "Saving…" : "Mark done"}
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}

      <section className="space-y-3 pt-4 border-t border-border">
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            Assigned Service &amp; Repair Jobs ({serviceJobs.length})
          </h2>
          <p className="text-xs text-muted-foreground">
            Customer service, carpentry, polishing, installation &amp; warranty jobs assigned to your worker account.
          </p>
        </div>

        {serviceJobs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
            No service jobs assigned to you right now.
          </div>
        ) : (
          <div className="space-y-3">
            {serviceJobs.map((job) => {
              const isClosed = job.status === "COMPLETED" || job.status === "SETTLED_ON_LEDGER" || job.status === "CANCELLED";
              return (
                <article
                  key={job.id}
                  className="rounded-2xl border border-border bg-card p-4 shadow-sm space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-primary">{job.request_no}</span>
                        <h3 className="font-semibold text-foreground">{job.issue_title}</h3>
                        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                          {job.status_label}
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Customer: <span className="font-medium text-foreground">{job.customer_name}</span> ({job.customer_phone})
                        {job.customer_address ? ` · ${job.customer_address}` : ""}
                      </p>
                      {job.product_name ? (
                        <p className="text-xs text-muted-foreground">Product: {job.product_name}</p>
                      ) : null}
                      {job.issue_details ? (
                        <p className="text-xs text-foreground whitespace-pre-wrap rounded bg-muted/40 p-2">
                          {job.issue_details}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span>Visit Date: {formatDate(job.scheduled_date)}</span>
                        <span>Labour Fee: ₹{job.technician_labour_cost} ({job.labour_payout_status_label})</span>
                      </div>
                      {job.services.length > 0 ? (
                        <p className="text-xs text-muted-foreground">
                          Services: {job.services.map((s) => `${s.service_name} × ${s.quantity}`).join(", ")}
                        </p>
                      ) : null}
                      {job.materials.length > 0 ? (
                        <p className="text-xs text-muted-foreground">
                          Materials: {job.materials.map((m) => `${m.material_name} (${m.quantity} ${m.unit_of_measure})`).join(", ")}
                        </p>
                      ) : null}
                    </div>

                    {!isClosed ? (
                      <div className="flex shrink-0 gap-2">
                        {job.status !== "IN_PROGRESS" ? (
                          <button
                            onClick={() => void handleJobAction(job.id, "IN_PROGRESS")}
                            disabled={busyJobId === job.id}
                            className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
                          >
                            Start Job
                          </button>
                        ) : null}
                        <button
                          onClick={() => void handleJobAction(job.id, "COMPLETED")}
                          disabled={busyJobId === job.id}
                          className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
                        >
                          {busyJobId === job.id ? "Saving…" : "Mark Completed"}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
