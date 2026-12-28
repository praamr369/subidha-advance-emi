"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarCheck2, CheckSquare, Phone, Square, Truck, Wallet } from "lucide-react";

import { apiFetch } from "@/lib/api";
import {
  getStaffLeaveBalance,
  staffCheckIn,
  type StaffLeaveBalanceRow,
} from "@/services/staff";

type ChecklistState = {
  checklist_date: string;
  cash_tallied: boolean;
  pod_uploaded: boolean;
  free_accessories_checked: boolean;
  follow_ups_done: boolean;
  shutter_locked: boolean;
  completed_count: number;
  total_items: number;
  notes: string;
};

type DeliveryTrip = {
  id: number;
  customer_name: string;
  customer_phone: string;
  product_name: string;
  delivery_zone: string;
  delivery_address: string;
  van_fare: string | null;
  status: string;
  scheduled_date: string | null;
};

type StaffExtrasPayload = {
  salary_preview: {
    base_salary: string;
    advance_outstanding: string;
    estimated_net_in_hand: string;
  };
  checklist: ChecklistState;
  delivery_trips: DeliveryTrip[];
};

const CHECKLIST_ITEMS: Array<{ key: keyof Pick<ChecklistState, "cash_tallied" | "pod_uploaded" | "free_accessories_checked" | "follow_ups_done" | "shutter_locked">; label: string }> = [
  { key: "cash_tallied", label: "Cash / UPI counter tallied" },
  { key: "pod_uploaded", label: "Today's delivery POD photos uploaded" },
  { key: "free_accessories_checked", label: "Free accessories checked on incoming goods" },
  { key: "follow_ups_done", label: "Customer / pending WhatsApp calls done" },
  { key: "shutter_locked", label: "Showroom / workshop closing check done" },
];

export default function StaffDashboardExtras({
  alreadyMarkedToday,
}: {
  alreadyMarkedToday?: boolean;
}) {
  const [extras, setExtras] = useState<StaffExtrasPayload | null>(null);
  const [leaves, setLeaves] = useState<StaffLeaveBalanceRow[]>([]);
  const [checkingIn, setCheckingIn] = useState(false);
  const [checkedInMsg, setCheckedInMsg] = useState<string | null>(null);
  const [savingChk, setSavingChk] = useState(false);

  const load = useCallback(async () => {
    const [extRes, leaveRes] = await Promise.allSettled([
      apiFetch<StaffExtrasPayload>("/staff/dashboard-extras/"),
      getStaffLeaveBalance(),
    ]);
    if (extRes.status === "fulfilled") setExtras(extRes.value);
    if (leaveRes.status === "fulfilled") setLeaves(leaveRes.value.results ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCheckIn = async () => {
    setCheckingIn(true);
    try {
      const res = await staffCheckIn("Checked in via Staff Dashboard");
      setCheckedInMsg(`Marked: ${res.status} (${res.attendance_date})`);
    } catch (err) {
      setCheckedInMsg(err instanceof Error ? err.message : "Already marked or unavailable.");
    } finally {
      setCheckingIn(false);
    }
  };

  const toggleCheck = async (
    key: "cash_tallied" | "pod_uploaded" | "free_accessories_checked" | "follow_ups_done" | "shutter_locked"
  ) => {
    if (!extras) return;
    const nextVal = !extras.checklist[key];
    setSavingChk(true);
    try {
      const updated = await apiFetch<ChecklistState>("/staff/daily-checklist/", {
        method: "POST",
        body: JSON.stringify({ [key]: nextVal }),
      });
      setExtras((prev) => (prev ? { ...prev, checklist: updated } : prev));
    } finally {
      setSavingChk(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1-Tap Check-In + Leave Balance Strip */}
      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <CalendarCheck2 className="h-4 w-4 text-emerald-600" />
            1-Tap Attendance &amp; Leave Balance
          </div>
          {leaves.length > 0 ? (
            <div className="flex flex-wrap gap-2 text-xs">
              {leaves.slice(0, 4).map((lb) => (
                <span
                  key={lb.leave_type_id}
                  className="rounded-full border border-border bg-muted/40 px-2.5 py-0.5 font-medium"
                >
                  {lb.leave_type_name}: <strong>{lb.available_now ?? lb.remaining_this_year ?? "—"}</strong> left
                </span>
              ))}
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">Tap below to mark today&apos;s check-in.</div>
          )}
          {checkedInMsg ? (
            <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{checkedInMsg}</div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => void handleCheckIn()}
          disabled={checkingIn || alreadyMarkedToday}
          className="inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-bold text-white shadow-xs transition hover:bg-emerald-700 active:scale-95 disabled:opacity-60"
        >
          <CalendarCheck2 className="h-4 w-4" />
          {alreadyMarkedToday ? "Marked Today" : checkingIn ? "Marking..." : "Check In Now"}
        </button>
      </section>

      {extras ? (
        <>
          {/* Advance & Next Salary Estimate Preview */}
          <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Wallet className="h-4 w-4 text-violet-600" />
              Advance &amp; Estimated In-Hand Salary Preview
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl bg-muted/50 p-2.5">
                <div className="text-[11px] text-muted-foreground">Base Salary</div>
                <div className="text-sm font-bold">₹{Number(extras.salary_preview.base_salary || 0).toLocaleString("en-IN")}</div>
              </div>
              <div className="rounded-xl bg-rose-500/10 p-2.5">
                <div className="text-[11px] text-rose-700 dark:text-rose-300">Advance Due</div>
                <div className="text-sm font-bold text-rose-700 dark:text-rose-300">
                  − ₹{Number(extras.salary_preview.advance_outstanding || 0).toLocaleString("en-IN")}
                </div>
              </div>
              <div className="rounded-xl bg-emerald-500/10 p-2.5">
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Est. In-Hand</div>
                <div className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
                  ₹{Number(extras.salary_preview.estimated_net_in_hand || 0).toLocaleString("en-IN")}
                </div>
              </div>
            </div>
          </section>

          {/* Daily Shop Opening / Closing Checklist */}
          <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Daily Shop Opening / Closing Checklist
              </div>
              <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-bold text-primary">
                {extras.checklist.completed_count} / {extras.checklist.total_items} Done
              </span>
            </div>
            <div className="space-y-2">
              {CHECKLIST_ITEMS.map((item) => {
                const checked = extras.checklist[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    disabled={savingChk}
                    onClick={() => void toggleCheck(item.key)}
                    className={`flex min-h-[46px] w-full items-center gap-3 rounded-xl border px-3.5 py-2 text-left text-sm transition active:scale-[0.99] ${
                      checked
                        ? "border-emerald-500/40 bg-emerald-500/10 font-semibold text-emerald-800 dark:text-emerald-200"
                        : "border-border bg-background text-foreground hover:bg-muted/40"
                    }`}
                  >
                    {checked ? (
                      <CheckSquare className="h-5 w-5 shrink-0 text-emerald-600" />
                    ) : (
                      <Square className="h-5 w-5 shrink-0 text-muted-foreground" />
                    )}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Delivery Boy / Van Trip View */}
          {extras.delivery_trips.length > 0 ? (
            <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
              <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Truck className="h-4 w-4 text-sky-600" />
                My Assigned Van Trips ({extras.delivery_trips.length})
              </div>
              <div className="space-y-2">
                {extras.delivery_trips.map((trip) => (
                  <div
                    key={trip.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background p-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-foreground">
                        {trip.customer_name} · {trip.product_name}
                      </div>
                      <div className="text-muted-foreground">
                        {trip.delivery_zone || "Zone unset"} · {trip.delivery_address || "See details"}
                        {trip.van_fare ? ` · Fare ₹${Number(trip.van_fare).toLocaleString("en-IN")}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold uppercase">
                        {trip.status}
                      </span>
                      {trip.customer_phone ? (
                        <a
                          href={`tel:${trip.customer_phone}`}
                          className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-primary px-3 text-xs font-bold text-primary-foreground"
                        >
                          <Phone className="h-3.5 w-3.5" />
                          Call
                        </a>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
