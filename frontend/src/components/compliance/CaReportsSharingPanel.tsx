"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import {
  buildCaPackDownloadUrl,
  getCaSharingSettings,
  saveCaSharingSettings,
  sendCaReportPackNow,
  type CaShareLog,
  type CaSharingGstStatus,
  type CaSharingSettings,
} from "@/services/compliance";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

function formatDateLong(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function emptySettings(): CaSharingSettings {
  return {
    is_enabled: false,
    ca_name: "",
    ca_firm_name: "",
    ca_email: "",
    cc_emails: "",
    ca_phone: "",
    ca_membership_no: "",
    send_day_of_month: 1,
    share_gstr1_sales: true,
    share_gstr2_purchases: true,
    share_cash_bank_book: true,
    share_trial_balance: true,
    include_non_gst_registers: true,
    notes: "",
  };
}

export default function CaReportsSharingPanel() {
  const [settings, setSettings] = useState<CaSharingSettings>(emptySettings());
  const [gstStatus, setGstStatus] = useState<CaSharingGstStatus | null>(null);
  const [nextScheduledDate, setNextScheduledDate] = useState<string>("");
  const [logs, setLogs] = useState<CaShareLog[]>([]);
  const [sendYear, setSendYear] = useState<number>(() => new Date().getFullYear());
  const [sendMonth, setSendMonth] = useState<number>(() => {
    const m = new Date().getMonth();
    return m === 0 ? 12 : m;
  });
  const [recipientOverride, setRecipientOverride] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getCaSharingSettings();
      setSettings({ ...emptySettings(), ...data.settings });
      setGstStatus(data.gst_status);
      setNextScheduledDate(data.next_scheduled_date);
      setLogs(data.logs ?? []);
      if (data.default_period) {
        setSendYear(data.default_period.year);
        setSendMonth(data.default_period.month);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load CA sharing settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function updateField<K extends keyof CaSharingSettings>(key: K, value: CaSharingSettings[K]) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const data = await saveCaSharingSettings({
        is_enabled: settings.is_enabled,
        ca_name: settings.ca_name,
        ca_firm_name: settings.ca_firm_name,
        ca_email: settings.ca_email,
        cc_emails: settings.cc_emails,
        ca_phone: settings.ca_phone,
        ca_membership_no: settings.ca_membership_no,
        send_day_of_month: Number(settings.send_day_of_month) || 1,
        share_gstr1_sales: settings.share_gstr1_sales,
        share_gstr2_purchases: settings.share_gstr2_purchases,
        share_cash_bank_book: settings.share_cash_bank_book,
        share_trial_balance: settings.share_trial_balance,
        include_non_gst_registers: settings.include_non_gst_registers,
        notes: settings.notes,
      });
      setSettings({ ...emptySettings(), ...data.settings });
      setGstStatus(data.gst_status);
      setNextScheduledDate(data.next_scheduled_date);
      setLogs(data.logs ?? []);
      setNotice("CA report sharing settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save CA sharing settings.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSendNow() {
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const log = await sendCaReportPackNow({
        year: sendYear,
        month: sendMonth,
        recipient_email: recipientOverride.trim() || undefined,
      });
      setNotice(`Report pack for ${log.period_year}-${String(log.period_month).padStart(2, "0")} sent to ${log.recipient_email}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send CA report pack.");
    } finally {
      setSending(false);
    }
  }

  if (loading) return <ERPLoadingState label="Loading CA Reports Sharing settings..." />;

  const pct = Math.min(100, Math.max(0, Number(gstStatus?.threshold_percent ?? 0)));

  return (
    <div className="space-y-6">
      {error ? (
        <ERPErrorState title="Action failed" description={error} onRetry={() => void load()} />
      ) : null}
      {notice ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
          {notice}
        </div>
      ) : null}

      {/* GST Threshold Readiness Banner */}
      {gstStatus ? (
        <section
          className={`rounded-xl border p-4 ${
            gstStatus.is_gst_registered
              ? "border-emerald-200 bg-emerald-50/50"
              : gstStatus.threshold_triggered
                ? "border-amber-300 bg-amber-50/70"
                : "border-border bg-card"
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-foreground">GST Threshold Status</h3>
                <ERPStatusBadge status={gstStatus.is_gst_registered ? "ACTIVE" : "PENDING"} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {gstStatus.is_gst_registered
                  ? `GST Registered (${gstStatus.gstin || "Active"}). Full GSTR-1, GSTR-2 & accounting packs are ready for monthly CA sharing.`
                  : "Currently operating in Non-GST mode (below GST registration threshold). You can pre-configure your CA details now and share Cash/Bank Book & Trial Balance anytime; GSTR-1/2 activates automatically once you register for GST."}
              </p>
            </div>
            <Link
              href={ROUTES.admin.complianceTaxReadiness ?? "/admin/compliance/tax-readiness"}
              className="shrink-0 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
            >
              Open Tax Readiness →
            </Link>
          </div>
          <div className="mt-3 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">
                FY Aggregate Turnover: <strong className="text-foreground">{formatRupee(gstStatus.aggregate_turnover)}</strong>
              </span>
              <span className="text-muted-foreground">
                Threshold: <strong className="text-foreground">{formatRupee(gstStatus.threshold_amount)}</strong> ({pct.toFixed(1)}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={`h-full rounded-full transition-all ${
                  gstStatus.is_gst_registered
                    ? "bg-emerald-600"
                    : pct >= 80
                      ? "bg-amber-500"
                      : "bg-primary"
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </section>
      ) : null}

      <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
        {/* Enable Sharing + Report Selection (MyBillBook-style card) */}
        <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
          <div className="grid gap-5 md:grid-cols-[1fr_1.3fr] md:items-center">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-foreground">Enable Sharing</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Automatically email monthly business reports to your CA via Gmail SMTP.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.is_enabled}
                onClick={() => updateField("is_enabled", !settings.is_enabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition ${
                  settings.is_enabled ? "bg-primary" : "bg-muted-foreground/30"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                    settings.is_enabled ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            <div>
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-foreground">
                Select reports to share
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {([
                  ["share_gstr1_sales", "GSTR-1 (Sales)"],
                  ["share_gstr2_purchases", "GSTR-2 (Purchase)"],
                  ["share_cash_bank_book", "Cash & Bank Book"],
                  ["share_trial_balance", "Trial Balance"],
                ] as Array<[keyof CaSharingSettings, string]>).map(([key, label]) => (
                  <label
                    key={String(key)}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground hover:bg-muted/40"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(settings[key])}
                      onChange={(e) => updateField(key, e.target.checked)}
                      className="h-4 w-4 accent-primary"
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Schedule Notice Banner */}
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {settings.is_enabled && nextScheduledDate
            ? `Automatic report sending is scheduled for the ${ordinal(settings.send_day_of_month || 1)} of every month starting from ${formatDateLong(nextScheduledDate)}.`
            : `Sharing is currently paused. When enabled, automatic report sending will be scheduled for the ${ordinal(settings.send_day_of_month || 1)} of every month${nextScheduledDate ? ` starting from ${formatDateLong(nextScheduledDate)}` : ""}.`}
        </div>

        {/* CA Details Form */}
        <section className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4">
          <div>
            <h3 className="text-base font-bold text-foreground">Chartered Accountant (CA) Details</h3>
            <p className="text-xs text-muted-foreground">Store your CA contact details for automated emails and quick monthly sharing.</p>
          </div>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs text-muted-foreground">
              CA Name
              <input
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.ca_name}
                onChange={(e) => updateField("ca_name", e.target.value)}
                placeholder="e.g. CA Sourav Mukherjee"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              Firm Name
              <input
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.ca_firm_name}
                onChange={(e) => updateField("ca_firm_name", e.target.value)}
                placeholder="e.g. Mukherjee & Associates"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              CA Email Address {settings.is_enabled ? <span className="text-red-500">*</span> : null}
              <input
                type="email"
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.ca_email}
                onChange={(e) => updateField("ca_email", e.target.value)}
                placeholder="ca@firm.in"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              CC Emails (comma-separated)
              <input
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.cc_emails}
                onChange={(e) => updateField("cc_emails", e.target.value)}
                placeholder="owner@subidha.in"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              CA Phone / WhatsApp
              <input
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.ca_phone}
                onChange={(e) => updateField("ca_phone", e.target.value)}
                placeholder="98320 XXXXX"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              ICAI Membership No.
              <input
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.ca_membership_no}
                onChange={(e) => updateField("ca_membership_no", e.target.value)}
                placeholder="6-digit number"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              Auto-Send Day of Month (1–28)
              <input
                type="number"
                min={1}
                max={28}
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.send_day_of_month}
                onChange={(e) => updateField("send_day_of_month", Math.max(1, Math.min(28, Number(e.target.value) || 1)))}
              />
            </label>
            <label className="text-xs text-muted-foreground md:col-span-2">
              Email Notes / Instructions for CA
              <input
                className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={settings.notes}
                onChange={(e) => updateField("notes", e.target.value)}
                placeholder="Optional note included in monthly emails..."
              />
            </label>
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-xl border border-border bg-background px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground shadow-sm hover:opacity-95 disabled:opacity-60"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </section>
      </form>

      {/* Manual Send & Download ZIP Pack */}
      <section className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-3">
        <div>
          <h3 className="text-base font-bold text-foreground">Send or Download Monthly Pack Now</h3>
          <p className="text-xs text-muted-foreground">
            Generates a ZIP with your selected CSV reports using posted backend records and emails it via your configured Gmail SMTP.
          </p>
        </div>
        <div className="grid gap-3 md:grid-cols-4 md:items-end">
          <label className="text-xs text-muted-foreground">
            Month
            <select
              className="mt-1 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground"
              value={sendMonth}
              onChange={(e) => setSendMonth(Number(e.target.value))}
            >
              {MONTH_NAMES.map((name, idx) => (
                <option key={name} value={idx + 1}>{name}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">
            Year
            <input
              type="number"
              min={2020}
              max={2100}
              className="mt-1 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground"
              value={sendYear}
              onChange={(e) => setSendYear(Number(e.target.value))}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Override Email (for test send)
            <input
              type="email"
              className="mt-1 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground"
              value={recipientOverride}
              onChange={(e) => setRecipientOverride(e.target.value)}
              placeholder={settings.ca_email || "Leave blank to use CA email"}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <a
              href={buildCaPackDownloadUrl({ year: sendYear, month: sendMonth })}
              className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-3.5 text-xs font-semibold text-foreground hover:bg-muted"
            >
              Download ZIP
            </a>
            <button
              type="button"
              disabled={sending || (!recipientOverride.trim() && !settings.ca_email.trim())}
              onClick={() => void handleSendNow()}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-95 disabled:opacity-50"
            >
              {sending ? "Sending..." : "Send to CA Now"}
            </button>
          </div>
        </div>
      </section>

      {/* Audit Log History */}
      <section className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-foreground">Sharing Audit History</h3>
            <p className="text-xs text-muted-foreground">Every manual and scheduled CA report dispatch is logged append-only.</p>
          </div>
          {settings.last_sent_period ? (
            <span className="text-xs text-muted-foreground">
              Last sent: <strong className="text-foreground">{settings.last_sent_period}</strong> ({settings.last_sent_status})
            </span>
          ) : null}
        </div>
        {logs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-muted/30 px-4 py-6 text-center text-xs text-muted-foreground">
            No CA report packs have been emailed yet.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-xs">
              <thead className="bg-muted/50 text-left text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Period</th>
                  <th className="px-3 py-2">Recipient</th>
                  <th className="px-3 py-2">Reports</th>
                  <th className="px-3 py-2">Mode</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {logs.map((row) => (
                  <tr key={row.id} className="hover:bg-muted/20">
                    <td className="px-3 py-2 font-semibold">{row.period_year}-{String(row.period_month).padStart(2, "0")}</td>
                    <td className="px-3 py-2">
                      <div>{row.recipient_email}</div>
                      {row.cc_emails ? <div className="text-[10px] text-muted-foreground">CC: {row.cc_emails}</div> : null}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{(row.reports_included ?? []).join(", ") || "—"}</td>
                    <td className="px-3 py-2">{row.trigger_mode}</td>
                    <td className="px-3 py-2">
                      <ERPStatusBadge status={row.status} />
                      {row.error_message ? <div className="mt-1 text-[10px] text-red-700">{row.error_message}</div> : null}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{formatDateLong(row.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
