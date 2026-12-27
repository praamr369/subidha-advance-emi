// frontend/src/app/(dashboard)/admin/collections/page.tsx
"use client";
import { useQuery } from "@tanstack/react-query";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Download,
  QrCode,
  Search,
  TrendingUp,
  TrendingDown,
  X,
  RefreshCw,
} from "lucide-react";

import { openDynamicUpiQrModal } from "@/components/payments/dynamic-upi-qr-events";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { CustomerIntelligenceTrigger } from "@/components/customer-intelligence/CustomerIntelligenceTrigger";
import { WorkbenchFilterChips } from "@/components/workbench/WorkbenchFilterChips";
import {
  DataTableShell,
  DetailPanel,
  KpiCard,
  QuickActionGrid,
  WorkflowCard,
} from "@/components/ui/operations";
import { apiFetch, toArray } from "@/lib/api";
import { downloadCsv } from "@/lib/export/csv";
import { buildAdminReconciliationRoute } from "@/lib/route-builders";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import {
  getAdminPaymentRegister,
  type PaymentRegisterRow,
  type PaymentRegisterSummary,
} from "@/services/payments";
import { listDirectSales, type DirectSale } from "@/services/billing";
import UnifiedReceivableSearchPanel from "@/features/receivables/UnifiedReceivableSearchPanel";
import { normalizeApiError } from "@/services/api/errors";
import {
  searchAdminReceivables,
  type UnifiedReceivableResult,
} from "@/services/receivables";

// =====================================================
// TYPES
// =====================================================
type EmiRow = {
  id: number;
  subscription: number;
  customer_id?: number | null;
  customer_name?: string;
  customer_phone?: string;
  month_no: number;
  due_date?: string;
  amount: string;
  total_paid?: string;
  balance_amount?: string;
  outstanding_amount?: string;
  status: string;
  batch_code?: string | null;
  lucky_number?: number | null;
};

// =====================================================
// HELPER FUNCTIONS
// =====================================================

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleDateString();
}

function overdueDays(dueDate: string | null | undefined): number {
  if (!dueDate) return 0;
  const parsed = Date.parse(dueDate);
  if (Number.isNaN(parsed)) return 0;
  const diffMs = Date.now() - parsed;
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  return diffDays > 0 ? diffDays : 0;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Failed to load collections workspace.";
}

function localDateISO(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parsePositiveInteger(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;

  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function buildVisiblePaymentSummary(rows: PaymentRegisterRow[]): PaymentRegisterSummary {
  const grossAmount = rows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const activeRows = rows.filter((row) => !row.is_reversed);
  const reversedRows = rows.filter((row) => row.is_reversed);
  const activeAmount = activeRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const reversedAmount = reversedRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);

  return {
    visible_payments: rows.length,
    gross_amount: grossAmount.toFixed(2),
    active_payments: activeRows.length,
    active_amount: activeAmount.toFixed(2),
    reversed_payments: reversedRows.length,
    reversed_amount: reversedAmount.toFixed(2),
    net_collected_amount: activeAmount.toFixed(2),
  };
}

function normalizeEmi(row: Record<string, unknown>): EmiRow {
  return {
    id: Number(row.id ?? 0),
    subscription: Number(row.subscription ?? 0),
    customer_id:
      typeof row.customer_id === "number"
        ? row.customer_id
        : typeof row.customer === "number"
          ? row.customer
          : null,
    customer_name:
      typeof row.customer_name === "string" ? row.customer_name : undefined,
    customer_phone:
      typeof row.customer_phone === "string" ? row.customer_phone : undefined,
    month_no: Number(row.month_no ?? 0),
    due_date: typeof row.due_date === "string" ? row.due_date : undefined,
    amount: String(row.amount ?? "0.00"),
    total_paid:
      typeof row.total_paid === "string" ? row.total_paid : undefined,
    balance_amount:
      typeof row.balance_amount === "string" ? row.balance_amount : undefined,
    outstanding_amount:
      typeof row.outstanding_amount === "string"
        ? row.outstanding_amount
        : undefined,
    status: typeof row.status === "string" ? row.status : "PENDING",
    batch_code:
      typeof row.batch_code === "string" || row.batch_code === null
        ? (row.batch_code as string | null)
        : undefined,
    lucky_number:
      typeof row.lucky_number === "number" ? row.lucky_number : undefined,
  };
}

// Enhanced Due Today Table (unchanged)
function DueTodayTable({ rows }: { rows: EmiRow[] }) {
  const [searchTerm, setSearchTerm] = useState("");
  const [sortField, setSortField] = useState<keyof EmiRow>("customer_name");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");

  const filteredRows = useMemo(() => {
    if (!searchTerm) return rows;
    const term = searchTerm.toLowerCase();
    return rows.filter(
      (row) =>
        (row.customer_name?.toLowerCase() || "").includes(term) ||
        (row.customer_phone || "").includes(term) ||
        row.subscription.toString().includes(term) ||
        (row.batch_code?.toLowerCase() || "").includes(term)
    );
  }, [rows, searchTerm]);

  const sortedRows = useMemo(() => {
    return [...filteredRows].sort((a, b) => {
      let aVal = a[sortField];
      let bVal = b[sortField];

      if (aVal == null) aVal = "";
      if (bVal == null) bVal = "";

      if (typeof aVal === "string") aVal = aVal.toLowerCase();
      if (typeof bVal === "string") bVal = bVal.toLowerCase();

      if (aVal === bVal) return 0;
      const direction = sortDirection === "asc" ? 1 : -1;
      return (aVal < bVal ? -1 : 1) * direction;
    });
  }, [filteredRows, sortField, sortDirection]);

  const handleSort = (field: keyof EmiRow) => {
    if (field === sortField) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const getSortIcon = (field: keyof EmiRow) => {
    if (field !== sortField) return null;
    return sortDirection === "asc" ? "↑" : "↓";
  };

  if (rows.length === 0) {
    return (
      <ERPEmptyState
        title="No due-today EMI rows"
        description="No pending EMI rows are due today."
      />
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search by customer, phone, subscription..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-4 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
        {searchTerm && (
          <button
            onClick={() => setSearchTerm("")}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
            Clear
          </button>
        )}
      </div>

      <DataTableShell className="p-3">
      <div className="overflow-x-auto">
        <table className="min-w-full border-separate border-spacing-0">
          <thead>
            <tr className="text-left">
              <th
                onClick={() => handleSort("customer_name")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Customer {getSortIcon("customer_name")}
              </th>
              <th
                onClick={() => handleSort("subscription")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Contract {getSortIcon("subscription")}
              </th>
              <th
                onClick={() => handleSort("due_date")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Due {getSortIcon("due_date")}
              </th>
              <th
                onClick={() => handleSort("amount")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground text-right hover:text-foreground"
              >
                Amounts {getSortIcon("amount")}
              </th>
              <th className="border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Actions
              </th>
             </tr>
          </thead>

          <tbody>
            {sortedRows.map((row) => {
              const balance =
                row.balance_amount ?? row.outstanding_amount ?? row.amount;

              return (
                <tr key={row.id} className="align-top hover:bg-muted/30 transition">
                  <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                    <div className="font-medium">
                      <CustomerIntelligenceTrigger
                        customerId={row.customer_id}
                        customerName={row.customer_name || "Unknown customer"}
                        scope="admin"
                      />
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {row.customer_phone || "No phone"}
                    </div>
                  </td>

                  <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                    <div className="font-medium">SUB-{row.subscription}</div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      Advance EMI Month {row.month_no}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      Batch {row.batch_code || "—"}
                      {typeof row.lucky_number === "number"
                        ? ` · Lucky #${row.lucky_number}`
                        : ""}
                    </div>
                  </td>

                  <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                    <div className="font-medium">{formatDate(row.due_date)}</div>
                    <div className="mt-1 text-xs text-blue-700">Due today</div>
                  </td>

                  <td className="border-b border-border px-4 py-3 text-right text-sm text-foreground">
                    <div className="font-medium">{formatRupee(row.amount)}</div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      Paid {formatRupee(row.total_paid)}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      Balance {formatRupee(balance)}
                    </div>
                  </td>

                  <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                    <div className="flex flex-col items-start gap-2">
                      {Number(balance || 0) > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            openDynamicUpiQrModal({
                              title: "EMI Payment QR",
                              subtitle: `SUB-${row.subscription} · Month ${row.month_no} · ${row.customer_name || "Customer"}`,
                              referenceNo: `SUB-${row.subscription}-M${row.month_no}`,
                              customerName: row.customer_name || "",
                              customerPhone: row.customer_phone || "",
                              customerId: row.customer_id ?? null,
                              defaultAmount: Number(balance || 0),
                              presets: [
                                {
                                  label: `Month ${row.month_no} Balance`,
                                  amount: Number(balance || 0),
                                  defaultNote: `EMI SUB-${row.subscription} M${row.month_no}`,
                                },
                              ],
                              sourceType: "EMI",
                              sourceId: row.subscription,
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-sm font-semibold text-indigo-800 shadow-sm transition hover:bg-indigo-500/20 dark:text-indigo-300 cursor-pointer"
                        >
                          <QrCode className="h-3.5 w-3.5" />
                          <span>Send Payment QR</span>
                        </button>
                      ) : null}
                      <Link
                        href={`/admin/subscriptions/${row.subscription}`}
                        className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                      >
                        Subscription
                      </Link>

                      <Link
                        href={`/admin/finance/collect?subscription=${row.subscription}&emi=${row.id}`}
                        className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                      >
                        Collect
                      </Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      </DataTableShell>
    </div>
  );
}

// Enhanced Recent Payments Table (unchanged)
function RecentPaymentsTable({ rows }: { rows: PaymentRegisterRow[] }) {
  const [searchTerm, setSearchTerm] = useState("");
  const [sortField, setSortField] = useState<keyof PaymentRegisterRow>("payment_date");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");

  const filteredRows = useMemo(() => {
    if (!searchTerm) return rows;
    const term = searchTerm.toLowerCase();
    return rows.filter(
      (row) =>
        (row.customer_name?.toLowerCase() || "").includes(term) ||
        (row.customer_phone || "").includes(term) ||
        (row.subscription_number || "").toLowerCase().includes(term) ||
        (row.reference_no || "").toLowerCase().includes(term)
    );
  }, [rows, searchTerm]);

  const sortedRows = useMemo(() => {
    return [...filteredRows].sort((a, b) => {
      let aVal = a[sortField];
      let bVal = b[sortField];

      if (aVal == null) aVal = "";
      if (bVal == null) bVal = "";

      if (typeof aVal === "string") aVal = aVal.toLowerCase();
      if (typeof bVal === "string") bVal = bVal.toLowerCase();

      if (aVal === bVal) return 0;
      const direction = sortDirection === "asc" ? 1 : -1;
      return (aVal < bVal ? -1 : 1) * direction;
    });
  }, [filteredRows, sortField, sortDirection]);

  const handleSort = (field: keyof PaymentRegisterRow) => {
    if (field === sortField) {
      setSortDirection(sortDirection === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortDirection("asc");
    }
  };

  const getSortIcon = (field: keyof PaymentRegisterRow) => {
    if (field !== sortField) return null;
    return sortDirection === "asc" ? "↑" : "↓";
  };

  if (rows.length === 0) {
    return (
      <ERPEmptyState
        title="No collections posted today"
        description="No posted payments were returned for today. After a cashier or admin collection is recorded, refresh this page."
      />
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search by customer, subscription..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-4 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
        {searchTerm && (
          <button
            onClick={() => setSearchTerm("")}
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
            Clear
          </button>
        )}
      </div>

      <DataTableShell className="p-3">
      <div className="overflow-x-auto">
        <table className="min-w-full border-separate border-spacing-0">
          <thead>
            <tr className="text-left">
              <th
                onClick={() => handleSort("id")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Payment {getSortIcon("id")}
              </th>
              <th
                onClick={() => handleSort("customer_name")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Customer {getSortIcon("customer_name")}
              </th>
              <th
                onClick={() => handleSort("subscription_number")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Contract {getSortIcon("subscription_number")}
              </th>
              <th
                onClick={() => handleSort("method")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Method {getSortIcon("method")}
              </th>
              <th
                onClick={() => handleSort("amount")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground text-right hover:text-foreground"
              >
                Amount {getSortIcon("amount")}
              </th>
              <th
                onClick={() => handleSort("is_reversed")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                State {getSortIcon("is_reversed")}
              </th>
              <th
                onClick={() => handleSort("payment_date")}
                className="cursor-pointer border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
              >
                Posted {getSortIcon("payment_date")}
              </th>
            </tr>
          </thead>

          <tbody>
            {sortedRows.map((row) => (
              <tr key={row.id} className="align-top hover:bg-muted/30 transition">
                <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                  <div className="font-medium">#{row.id}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {row.reference_no || "No reference"}
                  </div>
                </td>

                <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                  <div className="font-medium">
                    {row.customer_name || "Unknown customer"}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {row.customer_phone || "No phone"}
                  </div>
                </td>

                <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                  <div className="font-medium">
                    {row.subscription_number ||
                      (row.subscription ? `SUB-${row.subscription}` : "—")}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {row.batch_code || "No batch"}
                    {typeof row.lucky_number === "number"
                      ? ` · Lucky #${row.lucky_number}`
                      : ""}
                  </div>
                </td>

                <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                  <span className="inline-flex rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium text-foreground">
                    {row.method || "—"}
                  </span>
                </td>

                <td className="border-b border-border px-4 py-3 text-right text-sm font-semibold text-foreground">
                  {formatRupee(row.amount)}
                </td>

                <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                  <span
                    className={[
                      "inline-flex rounded-full border px-2.5 py-1 text-xs font-medium",
                      row.is_reversed
                        ? "border-amber-200 bg-amber-50 text-amber-700"
                        : "border-emerald-200 bg-emerald-50 text-emerald-700",
                    ].join(" ")}
                  >
                    {row.is_reversed ? "Reversed" : "Active"}
                  </span>
                </td>

                <td className="border-b border-border px-4 py-3 text-sm text-foreground">
                  {formatDate(row.payment_date)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </DataTableShell>
    </div>
  );
}

// Enhanced Overdue Preview (unchanged)
function OverduePreview({ rows }: { rows: EmiRow[] }) {
  if (rows.length === 0) {
    return (
      <ERPEmptyState
        title="No overdue preview rows"
        description="No overdue pending EMI rows are currently available."
      />
    );
  }

  return (
    <div className="space-y-3">
      {rows.map((row) => {
        const balance = row.balance_amount ?? row.outstanding_amount ?? row.amount;
        const daysOverdue = overdueDays(row.due_date);
        const priority = daysOverdue > 30 ? "danger" : daysOverdue > 15 ? "warning" : "info";

        const priorityClasses = {
          danger: "border-red-200 bg-red-50",
          warning: "border-amber-200 bg-amber-50",
          info: "border-border bg-muted/40",
        };

        return (
          <div
            key={row.id}
            className={`rounded-xl border p-4 transition hover:shadow-sm ${priorityClasses[priority]}`}
          >
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <div className="font-medium text-foreground">
                    <CustomerIntelligenceTrigger
                      customerId={row.customer_id}
                      customerName={row.customer_name || "Unknown customer"}
                      scope="admin"
                    />{" "}
                    · SUB-{row.subscription}
                  </div>
                  {daysOverdue > 30 && (
                    <span className="inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
                      Critical
                    </span>
                  )}
                </div>
                <div className="text-sm text-muted-foreground">
                  Advance EMI Month {row.month_no} · Due {formatDate(row.due_date)} ·{" "}
                  {daysOverdue} days overdue
                </div>
                <div className="text-xs text-muted-foreground">
                  {row.customer_phone || "No phone"} · Batch {row.batch_code || "—"}
                  {typeof row.lucky_number === "number"
                    ? ` · Lucky #${row.lucky_number}`
                    : ""}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="text-right">
                  <div className="text-sm font-semibold text-foreground">
                    {formatRupee(balance)}
                  </div>
                  <div className="text-xs text-muted-foreground">Balance</div>
                </div>

                {Number(balance || 0) > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      openDynamicUpiQrModal({
                        title: "Overdue EMI Payment QR",
                        subtitle: `SUB-${row.subscription} · Month ${row.month_no} · ${row.customer_name || "Customer"}`,
                        referenceNo: `SUB-${row.subscription}-M${row.month_no}`,
                        customerName: row.customer_name || "",
                        customerPhone: row.customer_phone || "",
                        customerId: row.customer_id ?? null,
                        defaultAmount: Number(balance || 0),
                        sourceType: "EMI",
                        sourceId: row.subscription,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-sm font-semibold text-indigo-800 shadow-sm transition hover:bg-indigo-500/20 dark:text-indigo-300 cursor-pointer"
                  >
                    <QrCode className="h-3.5 w-3.5" />
                    <span>Payment QR</span>
                  </button>
                ) : null}

                <Link
                  href={`/admin/subscriptions/${row.subscription}`}
                  className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                >
                  Subscription
                </Link>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// =====================================================
// MAIN COMPONENT
// =====================================================
export default function AdminCollectionsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [dueTodayRows, setDueTodayRows] = useState<EmiRow[]>([]);
  const [overdueRows, setOverdueRows] = useState<EmiRow[]>([]);
  const [recentPayments, setRecentPayments] = useState<PaymentRegisterRow[]>([]);
  const [directSaleRows, setDirectSaleRows] = useState<DirectSale[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [unifiedSearchQuery, setUnifiedSearchQuery] = useState("");
  const [unifiedSearchResults, setUnifiedSearchResults] = useState<
    UnifiedReceivableResult[]
  >([]);
  const [unifiedSearchLoading, setUnifiedSearchLoading] = useState(false);
  const [unifiedSearchError, setUnifiedSearchError] = useState<string | null>(null);
  const [unifiedSearchSubmitted, setUnifiedSearchSubmitted] = useState(false);

  const {
    data: payload,
    isLoading: loading,
    isFetching,
    error: queryError,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["collectionsWorkspace"],
    queryFn: async () => {
      const today = localDateISO();
      const [
        dueTodayPayload,
        overduePayload,
        recentPaymentsPayload,
        directSalesPayload,
      ] = await Promise.all([
        apiFetch<unknown>(
          `/admin/emis/?status=PENDING&date_from=${today}&date_to=${today}`
        ),
        apiFetch<unknown>("/admin/emis/?overdue_only=true"),
        getAdminPaymentRegister({
          dateFrom: today,
          dateTo: today,
        }),
        listDirectSales({
          outstanding_only: "true",
        }),
      ]);

      return {
        dueTodayPayload,
        overduePayload,
        recentPaymentsPayload,
        directSalesPayload,
      };
    },
  });

  const refreshing = isFetching && !loading;

  const loadPage = useCallback(async () => {
    await refetch();
  }, [refetch]);

  useEffect(() => {
    if (payload) {
      setDueTodayRows(
        toArray<Record<string, unknown>>(payload.dueTodayPayload).map(normalizeEmi)
      );
      setOverdueRows(
        toArray<Record<string, unknown>>(payload.overduePayload).map(normalizeEmi)
      );
      setRecentPayments(payload.recentPaymentsPayload.results);
      setDirectSaleRows(payload.directSalesPayload.results);
      setError(null);
    }
  }, [payload]);

  useEffect(() => {
    if (isError) {
      setError(toErrorMessage(queryError));
      setDueTodayRows([]);
      setOverdueRows([]);
      setRecentPayments([]);
      setDirectSaleRows([]);
    }
  }, [isError, queryError]);

  async function handleUnifiedReceivableSearch(query: string) {
    const trimmed = query.trim();
    setUnifiedSearchSubmitted(true);
    setUnifiedSearchError(null);

    if (!trimmed) {
      setUnifiedSearchResults([]);
      setUnifiedSearchError(
        "Enter a phone, contract reference, SFEMI ID, batch, KYC, customer, or sale reference."
      );
      return;
    }

    setUnifiedSearchLoading(true);
    try {
      const payload = await searchAdminReceivables(trimmed);
      setUnifiedSearchResults(payload.results);
    } catch (err) {
      setUnifiedSearchResults([]);
      setUnifiedSearchError(
        normalizeApiError(err).message || "Unable to search receivables."
      );
    } finally {
      setUnifiedSearchLoading(false);
    }
  }

  function handleUnifiedAdvanceEmiSelect(row: UnifiedReceivableResult) {
    if (!row.source_id) {
      setUnifiedSearchError("This receivable does not include a subscription id.");
      return;
    }
    router.push(`${ROUTES.admin.financeCollect}?subscription=${row.source_id}`);
  }

  const rawSubscriptionFilter = searchParams.get("subscription");
  const subscriptionFilter = parsePositiveInteger(rawSubscriptionFilter);
  const subscriptionFilterMessage =
    rawSubscriptionFilter && !subscriptionFilter
      ? `Subscription filter "${rawSubscriptionFilter}" was ignored because it is not a valid subscription id.`
      : null;

  const visibleDueTodayRows = useMemo(
    () =>
      subscriptionFilter
        ? dueTodayRows.filter((row) => row.subscription === subscriptionFilter)
        : dueTodayRows,
    [dueTodayRows, subscriptionFilter]
  );

  const visibleOverdueRows = useMemo(
    () =>
      subscriptionFilter
        ? overdueRows.filter((row) => row.subscription === subscriptionFilter)
        : overdueRows,
    [overdueRows, subscriptionFilter]
  );

  const visibleRecentPayments = useMemo(
    () =>
      subscriptionFilter
        ? recentPayments.filter((row) => row.subscription === subscriptionFilter)
        : recentPayments,
    [recentPayments, subscriptionFilter]
  );

  const visibleRecentPaymentsSummary = useMemo(
    () => buildVisiblePaymentSummary(visibleRecentPayments),
    [visibleRecentPayments]
  );

  const todayCollectedAmount = useMemo(
    () => Number(visibleRecentPaymentsSummary.net_collected_amount || 0),
    [visibleRecentPaymentsSummary.net_collected_amount]
  );

  const todayGrossCollectedAmount = useMemo(
    () => Number(visibleRecentPaymentsSummary.gross_amount || 0),
    [visibleRecentPaymentsSummary.gross_amount]
  );

  const overduePreview = useMemo(() => visibleOverdueRows.slice(0, 6), [visibleOverdueRows]);
  const directSalePreview = useMemo(() => directSaleRows.slice(0, 6), [directSaleRows]);
  const directSaleOutstandingTotal = useMemo(
    () =>
      directSaleRows.reduce(
        (sum, row) => sum + Number(row.balance_total || 0),
        0
      ),
    [directSaleRows]
  );

  const exportRows = useMemo(
    () =>
      visibleDueTodayRows.map((row) => ({
        id: row.id,
        customer_name: row.customer_name ?? "",
        customer_phone: row.customer_phone ?? "",
        subscription: row.subscription,
        month_no: row.month_no,
        due_date: row.due_date ?? "",
        amount: row.amount,
        balance_amount:
          row.balance_amount ?? row.outstanding_amount ?? row.amount,
        status: row.status,
      })),
    [visibleDueTodayRows]
  );

  const collectionRate = todayGrossCollectedAmount > 0
    ? ((todayCollectedAmount / todayGrossCollectedAmount) * 100).toFixed(1)
    : "0";

  // Segment filter: focus the workspace on a single receivable queue.
  const [segment, setSegment] = useState<"all" | "due" | "overdue" | "payments" | "direct">("all");
  const segmentChips = useMemo(
    () => [
      { key: "all", label: "All" },
      { key: "due", label: "Due Today", count: visibleDueTodayRows.length },
      { key: "overdue", label: "Overdue", count: visibleOverdueRows.length },
      { key: "payments", label: "Payments Today", count: visibleRecentPaymentsSummary.active_payments },
      { key: "direct", label: "Direct Sales", count: directSaleRows.length },
    ],
    [visibleDueTodayRows.length, visibleOverdueRows.length, visibleRecentPaymentsSummary.active_payments, directSaleRows.length]
  );
  const showSegment = (key: typeof segment) => segment === "all" || segment === key;

  return (
    <ERPPageShell
      eyebrow="Collections Control"
      title="Collections Workspace"
      subtitle="Operational collections control center for subscription EMI follow-up, direct-sale receivables, and posted payment verification."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Collections & EMI", href: ROUTES.admin.collections },
        { label: "Collections" },
      ]}
      actions={[
        {
          href: subscriptionFilter
            ? `${ROUTES.admin.payments}?subscription=${subscriptionFilter}`
            : ROUTES.admin.payments,
          label: "Open Payments",
          variant: "primary",
        },
        {
          href: `${ROUTES.admin.financeCollect}?workflow=direct-sale`,
          label: "Direct-Sale Collection",
          variant: "secondary",
        },
        {
          href: ROUTES.admin.emisOverdue,
          label: "Open Overdue EMI",
          variant: "secondary",
        },
        {
          href: buildAdminReconciliationRoute({ flagged: true }),
          label: "Flagged Reconciliation",
          variant: "ghost",
        },
      ]}
      stats={[
        { label: "Due Today", value: loading ? "—" : dueTodayRows.length, tone: !loading && dueTodayRows.length > 0 ? "warning" : "success" },
        { label: "Overdue EMIs", value: loading ? "—" : overdueRows.length, tone: !loading && overdueRows.length > 0 ? "warning" : "success" },
        { label: "Payments Today", value: loading ? "—" : recentPayments.filter((r) => !r.is_reversed).length, tone: !loading && recentPayments.filter((r) => !r.is_reversed).length > 0 ? "success" : "default" },
        { label: "Outstanding Direct Sales", value: loading ? "—" : directSaleRows.length, tone: "default" },
      ]}
      statusBadge={{
        label: "Daily Operations",
        tone: "info",
      }}
    >
      <div className="space-y-6">
        <UnifiedReceivableSearchPanel
          title="Universal contract search"
          description="Search ContractReference index across Advance EMI, rent, lease, and direct sale. Collect actions open the finance collection desk and reuse existing posting flows."
          query={unifiedSearchQuery}
          results={unifiedSearchResults}
          loading={unifiedSearchLoading}
          error={unifiedSearchError}
          searched={unifiedSearchSubmitted}
          onQueryChange={setUnifiedSearchQuery}
          onSearch={handleUnifiedReceivableSearch}
          onCollectSelect={handleUnifiedAdvanceEmiSelect}
        />

        <ERPSectionShell
          title="Daily operations controls"
          description="Refresh, export, and handoff actions for same-day collections."
        >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void loadPage()}
              disabled={refreshing || loading}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>

            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  "collections-due-today-current-view.csv",
                  [
                    { key: "id", header: "id" },
                    { key: "customer_name", header: "customer_name" },
                    { key: "customer_phone", header: "customer_phone" },
                    { key: "subscription", header: "subscription" },
                    { key: "month_no", header: "month_no" },
                    { key: "due_date", header: "due_date" },
                    { key: "amount", header: "amount" },
                    { key: "balance_amount", header: "balance_amount" },
                    { key: "status", header: "status" },
                  ],
                  exportRows
                )
              }
              disabled={exportRows.length === 0 || loading}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-border bg-foreground px-4 text-sm font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Download className="h-4 w-4" />
              Export Due Today
            </button>
          </div>

          {/* Quick stats */}
          <div className="flex gap-4 text-sm">
            <div className="rounded-lg border border-border px-3 py-2">
              <span className="text-muted-foreground">Collection Rate</span>
              <span className="ml-2 font-semibold text-foreground">
                {collectionRate}%
              </span>
              {Number(collectionRate) > 70 ? (
                <TrendingUp className="ml-1 inline h-3 w-3 text-emerald-600" />
              ) : (
                <TrendingDown className="ml-1 inline h-3 w-3 text-red-600" />
              )}
            </div>
            <div className="rounded-lg border border-border px-3 py-2">
              <span className="text-muted-foreground">Net Collection</span>
              <span className="ml-2 font-semibold text-foreground">
                {formatRupee(todayCollectedAmount)}
              </span>
            </div>
          </div>
        </div>
        </ERPSectionShell>

        {loading ? <ERPLoadingState label="Loading collections workspace..." /> : null}

        {!loading && error ? (
          <ERPErrorState
            title="Unable to load collections workspace"
            description={error}
            onRetry={() => void loadPage()}
          />
        ) : null}

        {!loading && !error && (
          <>
            <QuickActionGrid className="xl:grid-cols-5">
              <KpiCard
                label="Due Today"
                value={String(visibleDueTodayRows.length)}
                helper="Pending installments due today"
              />
              <KpiCard
                label="Net Collected Today"
                value={formatRupee(todayCollectedAmount)}
                helper={`Collection rate ${collectionRate}%`}
              />
              <KpiCard
                label="Active Collections Today"
                value={String(visibleRecentPaymentsSummary.active_payments)}
                helper="Posted and not reversed"
              />
              <KpiCard
                label="Overdue Preview"
                value={String(visibleOverdueRows.length)}
                helper="Follow-up queue size"
              />
              <KpiCard
                label="Direct-Sale Outstanding"
                value={formatRupee(directSaleOutstandingTotal)}
                helper="Uncollected direct-sale balance"
              />
            </QuickActionGrid>

            <WorkflowCard
              title="Collections workflow"
              description="Search receivable -> verify contract/EMI -> collect in admin/cashier flow -> verify in payments/reconciliation."
              action={
                <div className="flex flex-wrap gap-2">
                  <Link href={ROUTES.admin.financeCollect} className="text-xs font-semibold text-primary hover:underline">
                    Collect Advance EMI
                  </Link>
                  <Link href={ROUTES.admin.payments} className="text-xs font-semibold text-primary hover:underline">
                    Open Payments
                  </Link>
                </div>
              }
            />

            <DetailPanel
              title="Workspace note"
              description="This page is for today’s collection operations. Use the full overdue page only when you need recovery-focused backlog review."
            >
              {subscriptionFilter ? (
                <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
                  <span className="font-medium">Filtered to subscription #{subscriptionFilter}</span>
                  <Link
                    href="/admin/collections"
                    className="inline-flex items-center rounded-md border border-blue-200 bg-card px-3 py-1.5 text-xs font-medium text-blue-900 transition hover:bg-blue-100"
                  >
                    Clear Filter
                  </Link>
                </div>
              ) : null}

              {subscriptionFilterMessage ? (
                <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  {subscriptionFilterMessage}
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Link
                  href="/cashier/collect"
                  className="inline-flex items-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                >
                  Open Cashier Collect
                </Link>

                <Link
                  href={
                    subscriptionFilter
                      ? `/admin/finance/collect?subscription=${subscriptionFilter}`
                      : "/admin/finance/collect"
                  }
                  className="inline-flex items-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                >
                  Collect Advance EMI
                </Link>

                <Link
                  href="/admin/finance/collect?workflow=direct-sale"
                  className="inline-flex items-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                >
                  Collect Direct Sale
                </Link>
              </div>
            </DetailPanel>

            <WorkbenchFilterChips
              chips={segmentChips}
              active={segment}
              onSelect={(key) => setSegment(key as typeof segment)}
            />

            {showSegment("direct") ? (
            <DetailPanel
              title="Direct-sale receivables"
              description="Outstanding invoiced direct sales stay separate from the EMI queue but remain collectible from the same operational control layer."
            >
              {directSalePreview.length === 0 ? (
                <ERPEmptyState
                  title="No outstanding direct sales"
                  description="No invoiced direct-sale receivables are currently awaiting collection."
                />
              ) : (
                <div className="space-y-3">
                  {directSalePreview.map((sale) => (
                    <div
                      key={sale.id}
                      className="rounded-xl border border-border bg-background p-4 shadow-sm"
                    >
                      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                        <div>
                          <div className="text-sm font-semibold text-foreground">
                            {sale.sale_no || `SALE-${sale.id}`} ·{" "}
                            <CustomerIntelligenceTrigger
                              customerId={sale.customer ?? null}
                              customerName={sale.customer_name || sale.customer_name_snapshot || "Walk-in customer"}
                              scope="admin"
                            />
                          </div>
                          <div className="mt-1 text-sm text-muted-foreground">
                            Invoice {sale.billing_invoice_no || "—"} · {sale.branch_name || sale.branch_code || "Primary branch"}
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            Sale date {formatDate(sale.sale_date)} · Collected {formatRupee(sale.received_total)}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">
                            Outstanding {formatRupee(sale.balance_total)}
                          </div>
                          {Number(sale.balance_total || 0) > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                openDynamicUpiQrModal({
                                  title: "Direct Sale Payment QR",
                                  subtitle: `${sale.billing_invoice_no || sale.sale_no || `SALE-${sale.id}`} · ${sale.customer_name || sale.customer_name_snapshot || "Customer"}`,
                                  referenceNo: sale.billing_invoice_no || sale.sale_no || `SALE-${sale.id}`,
                                  customerName: sale.customer_name || sale.customer_name_snapshot || "",
                                  customerPhone: sale.customer_phone_snapshot || "",
                                  customerId: sale.customer ?? null,
                                  defaultAmount: Number(sale.balance_total || 0),
                                  sourceType: "DIRECT_SALE",
                                  sourceId: sale.id,
                                })
                              }
                              className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-sm font-semibold text-indigo-800 shadow-sm transition hover:bg-indigo-500/20 dark:text-indigo-300 cursor-pointer"
                            >
                              <QrCode className="h-3.5 w-3.5" />
                              <span>Payment QR</span>
                            </button>
                          ) : null}
                          <Link
                            href={`/admin/finance/collect?workflow=direct-sale&sale_id=${sale.id}`}
                            className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                          >
                            Collect Direct Sale
                          </Link>
                          <Link
                            href={`/admin/billing/direct-sales?focus_sale=${sale.id}`}
                            className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                          >
                            Open Sale
                          </Link>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </DetailPanel>
            ) : null}

            {showSegment("due") ? (
            <DetailPanel
              title="Due Today Queue"
              description="Pending EMI rows due today for same-day follow-up and collection."
            >
              <DueTodayTable rows={visibleDueTodayRows} />
            </DetailPanel>
            ) : null}

            {showSegment("payments") ? (
            <DetailPanel
              title="Recent Collections"
              description="Payments posted today for operational verification and quick review. Net collection excludes reversed payments."
            >
              <div className="mb-4 grid gap-4 md:grid-cols-3">
                <div className="rounded-xl border border-border bg-background px-4 py-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Gross Amount
                  </div>
                  <div className="mt-1 text-lg font-semibold text-foreground">
                    {formatRupee(visibleRecentPaymentsSummary.gross_amount)}
                  </div>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-amber-700">
                    Reversed Amount
                  </div>
                  <div className="mt-1 text-lg font-semibold text-amber-800">
                    {formatRupee(visibleRecentPaymentsSummary.reversed_amount)}
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                  <div className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
                    Net Collected
                  </div>
                  <div className="mt-1 text-lg font-semibold text-emerald-800">
                    {formatRupee(visibleRecentPaymentsSummary.net_collected_amount)}
                  </div>
                </div>
              </div>

              <RecentPaymentsTable rows={visibleRecentPayments} />
            </DetailPanel>
            ) : null}

            {showSegment("overdue") ? (
            <DetailPanel
              title="Overdue Preview"
              description="Preview of overdue pending EMI rows. Open the full overdue page for the full recovery workspace."
            >
              <OverduePreview rows={overduePreview} />
            </DetailPanel>
            ) : null}
          </>
        )}
      </div>
    </ERPPageShell>
  );
}
