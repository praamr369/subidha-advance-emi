"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import DataTable, { type Column } from "@/components/ui/DataTable";
import { DataTableShell, DetailPanel } from "@/components/ui/operations";
import StatusBadge from "@/components/ui/status-badge";
import OutstandingSchedulePenaltyDrawer from "@/components/outstandings/OutstandingSchedulePenaltyDrawer";
import { openDynamicUpiQrModal, type DynamicUpiQrSourceType, type UpiQrPreset } from "@/components/payments/dynamic-upi-qr-events";
import { openWhatsAppDirectModal } from "@/components/whatsapp/whatsapp-direct-events";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import {
  listOutstandings,
  outstandingsExportUrl,
  type OutstandingFilters,
  type OutstandingListResponse,
  type OutstandingOperation,
  type OutstandingRow,
  type OutstandingState,
} from "@/services/outstandings";


function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleDateString("en-IN");
}

function toMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "Failed to load outstandings.";
}

export default function AdminOutstandingsPage() {
  const [payload, setPayload] = useState<OutstandingListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState("");
  const [operation, setOperation] = useState<"all" | OutstandingOperation>("all");
  const [state, setState] = useState<OutstandingState>("all");
  const [ageBucket, setAgeBucket] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [minAmount, setMinAmount] = useState("");
  const [maxAmount, setMaxAmount] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [drawerTarget, setDrawerTarget] = useState<{
    sourceType: "DIRECT_SALE" | "LEGACY_RECEIVABLE";
    sourceId: number;
    titleLabel: string;
    customerLabel: string;
    customerName?: string;
    customerPhone?: string;
    customerId?: number | null;
  } | null>(null);

  const filters = useMemo<OutstandingFilters>(
    () => ({
      q,
      operation,
      state,
      age_bucket: ageBucket as OutstandingFilters["age_bucket"],
      from_date: fromDate || undefined,
      to_date: toDate || undefined,
      min_amount: minAmount || undefined,
      max_amount: maxAmount || undefined,
      page_size: 100,
    }),
    [q, operation, state, ageBucket, fromDate, toDate, minAmount, maxAmount]
  );

  useEffect(() => {
    let active = true;
    // Avoid sync state updates in effect body (eslint react-hooks/set-state-in-effect).
    Promise.resolve().then(() => {
      if (active) setLoading(true);
    });
    void listOutstandings(filters)
      .then((data) => {
        if (!active) return;
        setPayload(data);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(toMessage(err));
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filters, refreshTick]);

  const rows = payload?.results ?? [];
  const summary = payload?.summary;

  const columns = useMemo<Column<OutstandingRow>[]>(
    () => [
      {
        key: "customer",
        title: "Customer",
        render: (row) => (
          <div className="space-y-1">
            <div className="font-medium">{row.customer_name || "—"}</div>
            <div className="text-xs text-muted-foreground">{row.customer_phone || "—"}</div>
          </div>
        ),
      },
      {
        key: "operation_type",
        title: "Operation",
        render: (row) => {
          const operationConfig: Record<string, { label: string; badgeClass: string }> = {
            direct_sale: {
              label: "Direct Sale",
              badgeClass: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-800",
            },
            advance_emi: {
              label: "SFEMI (EMI)",
              badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800",
            },
            rent: {
              label: "Rent",
              badgeClass: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800",
            },
            lease: {
              label: "Lease",
              badgeClass: "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950 dark:text-purple-300 dark:border-purple-800",
            },
            billing_invoice: {
              label: "Standalone Invoice",
              badgeClass: "bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-800",
            },
            legacy_receivable: {
              label: "Legacy Receivable",
              badgeClass: "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950 dark:text-orange-300 dark:border-orange-800",
            },
          };
          const cfg = operationConfig[row.operation_type] || {
            label: row.operation_type || "—",
            badgeClass: "bg-muted text-muted-foreground border-border",
          };
          return (
            <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${cfg.badgeClass}`}>
              {cfg.label}
            </span>
          );
        },
      },
      {
        key: "reference",
        title: "Reference",
        render: (row) => row.contract_reference || row.document_no || "Reference unavailable",
      },
      { key: "product_summary", title: "Product" },
      {
        key: "due_date",
        title: "Due / Schedule Date",
        render: (row) => (
          <div className="space-y-1">
            <div className="font-medium text-foreground">{formatDate(row.due_date)}</div>
            {row.collection_plan && (row.collection_plan.installments_count || 1) > 1 ? (
              <div className="text-[10px] font-semibold text-indigo-700">
                Part {row.collection_plan.next_installment_no || row.collection_plan.paid_installments_count}/
                {row.collection_plan.installments_count} · Every {row.collection_plan.interval_value}{" "}
                {row.collection_plan.interval_unit === "MONTHS" ? "Mo" : "Days"}
                {row.collection_plan.next_due_amount
                  ? ` (${formatRupee(row.collection_plan.next_due_amount)})`
                  : ""}
              </div>
            ) : null}
            {row.operation_type === "direct_sale" || row.operation_type === "legacy_receivable" ? (
              <div className="text-[10px]">
                {row.is_due_date_scheduled ? (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-700">
                    Scheduled
                  </span>
                ) : (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
                    Default (Unset)
                  </span>
                )}
              </div>
            ) : null}
          </div>
        ),
      },
      {
        key: "outstanding_amount",
        title: "Amount Due",
        render: (row) => (
          <div className="space-y-1 text-right">
            <div className="font-semibold">{formatRupee(row.outstanding_amount)}</div>
            <div className="text-xs text-muted-foreground">Paid: {formatRupee(row.paid_amount)}</div>
            {Number(row.penalty_outstanding || 0) > 0 ? (
              <div className="text-[11px] font-semibold text-red-700">
                +Penalty: {formatRupee(row.penalty_outstanding)}
              </div>
            ) : null}
          </div>
        ),
      },
      {
        key: "age",
        title: "Overdue Age",
        render: (row) => (
          <span className={row.overdue_days > 30 ? "font-semibold text-red-700" : "text-foreground"}>
            {row.overdue_days}d
          </span>
        ),
      },
      {
        key: "status",
        title: "Due Status",
        render: (row) => (
          <div className="space-y-1">
            <StatusBadge status={row.status} hideIcon />
            {row.risk_flags?.includes("STRICT_DIRECT_SALE_OVERDUE") ? (
              <div className="text-[10px] font-bold uppercase text-red-700">Strict Direct Sale</div>
            ) : null}
            {row.risk_flags?.includes("PAST_GRACE") ? (
              <div className="text-[10px] font-semibold text-amber-700">Past grace</div>
            ) : null}
          </div>
        ),
      },
      {
        key: "actions",
        title: "Collection Action",
        render: (row) => {
          const detailUrl = row.detail_url
            ? row.detail_url.replace("/admin/billing/direct-sales/", "/admin/billing/direct-sale/")
            : "";
          const detailLabel =
            row.operation_type === "direct_sale"
              ? "View Direct Sale"
              : row.operation_type === "billing_invoice"
              ? "View Invoice"
              : row.operation_type === "legacy_receivable"
              ? "View Legacy Balance"
              : row.operation_type === "rent"
              ? "View Rent Contract"
              : row.operation_type === "lease"
              ? "View Lease Contract"
              : "View Contract";
          const supportsSchedulePenalty =
            row.operation_type === "direct_sale" || row.operation_type === "legacy_receivable";
          const principalAmt = Number(row.outstanding_amount || 0);
          const penaltyAmt = Number(row.penalty_outstanding || 0);
          const totalWithPenalty = Number(row.total_with_penalty || principalAmt + penaltyAmt);
          const nextPlanAmt = Number(row.collection_plan?.next_due_amount || 0);

          const qrSourceMap: Record<OutstandingOperation, DynamicUpiQrSourceType> = {
            advance_emi: "EMI",
            rent: "RENT",
            lease: "LEASE",
            direct_sale: "DIRECT_SALE",
            billing_invoice: "BILLING_INVOICE",
            legacy_receivable: "LEGACY_RECEIVABLE",
          };
          const qrTitleMap: Record<OutstandingOperation, string> = {
            advance_emi: "SFEMI Payment QR",
            rent: "Rent Due Payment QR",
            lease: "Lease Due Payment QR",
            direct_sale: "Direct Sale Payment QR",
            billing_invoice: "Invoice Payment QR",
            legacy_receivable: "Legacy Receivable Payment QR",
          };
          const refLabel = row.contract_reference || row.document_no || `OUT-${row.source_id}`;
          const qrPresets: UpiQrPreset[] = [];
          if (nextPlanAmt > 0 && nextPlanAmt < principalAmt) {
            qrPresets.push({
              label: `Part Installment`,
              amount: nextPlanAmt,
              defaultNote: `Part Payment ${refLabel}`,
              description: `Scheduled installment part ${row.collection_plan?.next_installment_no || ""}`.trim(),
            });
          }
          if (principalAmt > 0) {
            qrPresets.push({
              label: `Principal Due`,
              amount: principalAmt,
              defaultNote: `${refLabel} Due`,
              description: row.product_summary || "Outstanding balance",
            });
          }
          if (penaltyAmt > 0 && totalWithPenalty > principalAmt) {
            qrPresets.push({
              label: `Total with Penalty`,
              amount: totalWithPenalty,
              defaultNote: `${refLabel} Due + Penalty`,
              description: `Principal (${formatRupee(principalAmt)}) + Penalty (${formatRupee(penaltyAmt)})`,
            });
          }

          return (
            <div className="flex flex-col gap-1.5">
              {totalWithPenalty > 0 ? (
                <button
                  type="button"
                  onClick={() =>
                    openDynamicUpiQrModal({
                      title: qrTitleMap[row.operation_type] || "Outstanding Payment QR",
                      subtitle: `${refLabel} · ${row.customer_name || "Customer"}`,
                      referenceNo: refLabel,
                      customerName: row.customer_name || "",
                      customerPhone: row.customer_phone || "",
                      customerId: row.customer_id ?? null,
                      defaultAmount: totalWithPenalty,
                      presets: qrPresets,
                      sourceType: qrSourceMap[row.operation_type] || "OUTSTANDING",
                      sourceId: row.source_id,
                    })
                  }
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-500/20 dark:text-indigo-300 cursor-pointer"
                >
                  📲 Payment QR
                </button>
              ) : null}
              {row.collection_allowed && row.payment_url ? (
                <Link
                  className="inline-flex items-center rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition hover:opacity-90"
                  href={row.payment_url.replace("direct_sale_id=", "sale_id=")}
                >
                  Open Collection Workspace
                </Link>
              ) : null}
              {supportsSchedulePenalty ? (
                <button
                  type="button"
                  onClick={() =>
                    setDrawerTarget({
                      sourceType: row.operation_type === "direct_sale" ? "DIRECT_SALE" : "LEGACY_RECEIVABLE",
                      sourceId: row.source_id,
                      titleLabel: `${row.contract_reference || row.document_no || row.id}`,
                      customerLabel: `${row.customer_name}${row.customer_phone ? ` · ${row.customer_phone}` : ""}`,
                      customerName: row.customer_name || "",
                      customerPhone: row.customer_phone || "",
                      customerId: row.customer_id ?? null,
                    })
                  }
                  className="inline-flex items-center justify-center rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-800 transition hover:bg-amber-500/20 dark:text-amber-300"
                >
                  Schedule / Penalty / Remind
                </button>
              ) : null}
              <button
                type="button"
                onClick={() =>
                  openWhatsAppDirectModal({
                    partyType: row.customer_id ? "CUSTOMER" : "DIRECT",
                    customerId: row.customer_id || null,
                    phone: row.customer_phone || "",
                    name: row.customer_name || "Customer",
                    amount: row.outstanding_amount || "0",
                    ref: row.contract_reference || row.document_no || `OUT-${row.source_id}`,
                    date: row.due_date || undefined,
                    docUrl: row.detail_url || undefined,
                    eventType: "OUTSTANDING_REMINDER",
                  })
                }
                className="inline-flex items-center justify-center rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-500/20 dark:text-emerald-300"
              >
                💬 WhatsApp Reminder
              </button>
              {row.customer_url ? (
                <Link className="text-xs text-muted-foreground hover:underline" href={row.customer_url}>
                  View Customer Profile
                </Link>
              ) : null}
              {detailUrl ? (
                <Link className="text-xs text-muted-foreground hover:underline" href={detailUrl}>
                  {detailLabel}
                </Link>
              ) : null}
            </div>
          );
        },
      },
    ],
    []
  );

  return (
    <ERPPageShell
      eyebrow="Finance Operations"
      title="Outstandings Register"
      subtitle="Finance source workflow — Outstandings. Amount due posture across Advance EMI, Rent, Lease, Direct Sale, and invoice obligations."
      helperNote="This page shows amount due and overdue posture only. Collection action (cash/UPI/bank posting and receipt) belongs to Collections & Cashier. Receipt status and accounting bridge posting belong to Accounting & Reconciliation. No collection or posting happens from this page — the Collection Workspace link navigates there."
      helperTone="info"
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.root },
        { label: "Finance", href: ROUTES.admin.finance },
        { label: "Outstandings" },
      ]}
      actions={[
        { href: ROUTES.admin.financeCollect, label: "Collection Workspace", variant: "primary" },
        { href: outstandingsExportUrl(filters), label: "Export CSV", variant: "secondary" },
        { href: ROUTES.admin.financeOutstandings, label: "Finance alias", variant: "secondary" },
        { href: ROUTES.admin.reconciliation, label: "Reconciliation (Accounting)", variant: "secondary" },
      ]}
      statusBadge={{ label: "Finance Operations Source", tone: "info" }}
      stats={[
        { label: "Total Outstanding", value: formatRupee(summary?.total_outstanding_amount), tone: "info" },
        { label: "Overdue", value: formatRupee(summary?.overdue_amount), tone: "warning" },
        { label: "Due Today", value: formatRupee(summary?.due_today_amount) },
        { label: "30+ Day Risk", value: String(summary?.serious_30_plus_count || 0), tone: (summary?.serious_30_plus_count ?? 0) > 0 ? "danger" : "default" },
      ]}
    >
      <div className="space-y-6">
        <ERPSectionShell
          title="Amount due — by operation type"
          description="Amount due is derived from the contract source record. Collection, receipt, and accounting bridge status each belong to their respective modules."
        >
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 space-y-1">
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Advance EMI due</div>
              <div className="text-lg font-semibold text-foreground">{formatRupee(summary?.advance_emi_outstanding)}</div>
              <div className="text-xs text-muted-foreground">SFEMI Advance EMI outstanding</div>
            </div>
            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 space-y-1">
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Rent due</div>
              <div className="text-lg font-semibold text-foreground">{formatRupee(summary?.rent_outstanding)}</div>
              <div className="text-xs text-muted-foreground">Rent contract monthly demand</div>
            </div>
            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 space-y-1">
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Lease due</div>
              <div className="text-lg font-semibold text-foreground">{formatRupee(summary?.lease_outstanding)}</div>
              <div className="text-xs text-muted-foreground">Lease contract monthly demand</div>
            </div>
            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 space-y-1">
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Direct Sale due</div>
              <div className="text-lg font-semibold text-foreground">{formatRupee(summary?.direct_sale_outstanding)}</div>
              <div className="text-xs text-muted-foreground">Direct sale invoice balance</div>
            </div>
            <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 space-y-1">
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Legacy Receivable</div>
              <div className="text-lg font-semibold text-foreground">{formatRupee(summary?.legacy_receivable_outstanding)}</div>
              <div className="text-xs text-muted-foreground">Migrated opening balances</div>
            </div>
            <div className="rounded-xl border border-border bg-amber-50 border-amber-200 px-4 py-3 space-y-1">
              <div className="text-xs font-medium text-amber-700 uppercase tracking-wide">Overdue</div>
              <div className="text-lg font-semibold text-amber-900">{formatRupee(summary?.overdue_amount)}</div>
              <div className="text-xs text-amber-700">Past due date — action required</div>
            </div>
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 space-y-1">
              <div className="text-xs font-medium text-red-700 uppercase tracking-wide">30+ Day risk &amp; Penalty Due</div>
              <div className="text-lg font-semibold text-red-900">
                {summary?.serious_30_plus_count ?? 0} rows · {formatRupee(summary?.total_penalty_outstanding || "0.00")}
              </div>
              <div className="text-xs text-red-700">
                Strict DS Overdue: {summary?.direct_sale_overdue_count ?? 0} · Legacy Overdue: {summary?.legacy_overdue_count ?? 0}
              </div>
            </div>
          </div>
        </ERPSectionShell>

        <DetailPanel
          title="Module boundary — what this page does and does not do"
          description="Outstandings is a Finance Operations source page. Each downstream action belongs to the correct module."
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
            <div className="rounded-xl border border-border bg-card p-3 space-y-1">
              <div className="font-semibold text-foreground">Amount due</div>
              <div className="text-xs text-muted-foreground">Shown here — Finance Operations source record</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 space-y-1">
              <div className="font-semibold text-foreground">Collection action</div>
              <div className="text-xs text-muted-foreground">
                <Link href={ROUTES.admin.financeCollect} className="text-primary hover:underline">Collection Workspace</Link>
                {" "}— Collections & Cashier
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 space-y-1">
              <div className="font-semibold text-foreground">Receipt status</div>
              <div className="text-xs text-muted-foreground">
                Tracked in Collections & Cashier — not shown on this page
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 space-y-1">
              <div className="font-semibold text-foreground">Accounting bridge & reconciliation</div>
              <div className="text-xs text-muted-foreground">
                <Link href={ROUTES.admin.reconciliation} className="text-primary hover:underline">Accounting & Reconciliation</Link>
                {" "}— separate module
              </div>
            </div>
          </div>
        </DetailPanel>

        <DetailPanel
          title="Filters"
          description="Filter the outstanding register by customer, operation type, due state, age bucket, and amount range."
        >
          <div className="grid gap-3 md:grid-cols-4">
            <input
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              placeholder="Search customer / reference / product"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <select
              title="Operation type filter"
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              value={operation}
              onChange={(e) => setOperation(e.target.value as "all" | OutstandingOperation)}
            >
              <option value="all">All operations</option>
              <option value="advance_emi">Advance EMI</option>
              <option value="rent">Rent</option>
              <option value="lease">Lease</option>
              <option value="direct_sale">Direct Sale</option>
              <option value="billing_invoice">Billing Invoice</option>
              <option value="legacy_receivable">Legacy Receivable</option>
            </select>
            <select
              title="Due state filter"
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              value={state}
              onChange={(e) => setState(e.target.value as OutstandingState)}
            >
              <option value="all">All states</option>
              <option value="overdue">Overdue</option>
              <option value="due_today">Due today</option>
              <option value="upcoming">Upcoming</option>
              <option value="not_due">Not due</option>
            </select>
            <select
              title="Age bucket filter"
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              value={ageBucket}
              onChange={(e) => setAgeBucket(e.target.value)}
            >
              <option value="all">All age buckets</option>
              <option value="current">Current</option>
              <option value="1_7">1–7 days</option>
              <option value="8_15">8–15 days</option>
              <option value="16_30">16–30 days</option>
              <option value="31_60">31–60 days</option>
              <option value="60_plus">60+ days</option>
            </select>
            <input
              title="From date"
              placeholder="From date"
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <input
              title="To date"
              placeholder="To date"
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
            <input
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              type="number"
              placeholder="Min amount"
              value={minAmount}
              onChange={(e) => setMinAmount(e.target.value)}
            />
            <input
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
              type="number"
              placeholder="Max amount"
              value={maxAmount}
              onChange={(e) => setMaxAmount(e.target.value)}
            />
          </div>
        </DetailPanel>

        {loading ? <ERPLoadingState label="Loading outstanding ledger..." /> : null}
        {!loading && error ? <ERPErrorState title="Unable to load outstanding ledger" description={error} /> : null}
        {!loading && !error && rows.length === 0 ? (
          <ERPEmptyState
            title={q || operation !== "all" || state !== "all" ? "No matching rows" : "No outstanding rows"}
            description="No outstanding records matched the current filter set. Outstanding rows appear here when contract demands become due."
          />
        ) : null}
        {!loading && !error && rows.length > 0 ? (
          <ERPSectionShell
            title="Outstanding rows"
            description="Each row shows amount due. Use the Collection Workspace link to post a collection through Collections & Cashier."
          >
            <DataTableShell>
              <DataTable rows={rows} columns={columns} emptyText="No outstanding rows." />
            </DataTableShell>
          </ERPSectionShell>
        ) : null}
      </div>
      <OutstandingSchedulePenaltyDrawer
        open={Boolean(drawerTarget)}
        sourceType={drawerTarget?.sourceType ?? "DIRECT_SALE"}
        sourceId={drawerTarget?.sourceId ?? null}
        titleLabel={drawerTarget?.titleLabel}
        customerLabel={drawerTarget?.customerLabel}
        customerName={drawerTarget?.customerName}
        customerPhone={drawerTarget?.customerPhone}
        customerId={drawerTarget?.customerId}
        onClose={() => setDrawerTarget(null)}
        onUpdated={() => setRefreshTick((n) => n + 1)}
      />
    </ERPPageShell>
  );
}
