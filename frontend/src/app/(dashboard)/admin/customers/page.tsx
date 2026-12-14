"use client";
import { useQuery } from "@tanstack/react-query";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { Download, MessageCircle, QrCode, RefreshCw, Search, ShieldCheck, UserPlus, Users } from "lucide-react";

import { openDynamicUpiQrModal, type UpiQrPreset } from "@/components/payments/DynamicUpiQrModal";

import { ControlLaneGrid } from "@/components/admin/control-center/ControlLanes";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { RegistryPageShell } from "@/components/layout/page-shells";
import DataTable, { type Column } from "@/components/ui/DataTable";
import { DataTableShell, DetailPanel } from "@/components/ui/operations";
import StatusBadge from "@/components/ui/status-badge";
import { CustomerIntelligenceTrigger } from "@/components/customer-intelligence/CustomerIntelligenceTrigger";
import TableToolbar from "@/components/ui/TableToolbar";
import ActionButton from "@/components/ui/ActionButton";
import { useWorkflowLauncher } from "@/components/workflows/WorkflowProvider";
import {
  importCustomers,
  previewCustomerImport,
  type CustomerImportCommitResponse,
  type CustomerImportPreviewResponse,
} from "@/domains/customers/api";
import OtpDeliveryReadinessCard from "@/domains/customers/components/OtpDeliveryReadinessCard";
import { buildForgotPasswordHref } from "@/lib/auth/password-reset";
import { apiFetch } from "@/lib/api";
import { toPaginated } from "@/services/api/list";
import PaginationControls from "@/components/ui/PaginationControls";
import { downloadCsv } from "@/lib/export/csv";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import { openWhatsAppDirectModal } from "@/components/whatsapp/WhatsAppDirectSenderModal";

type CustomerStatus = "ACTIVE" | "INACTIVE" | "UNKNOWN";
type KycStatus =
  | "NOT_PROVIDED"
  | "PENDING"
  | "SUBMITTED"
  | "APPROVED"
  | "VERIFIED"
  | "REJECTED"
  | "EXCEPTION_APPROVED"
  | "UNKNOWN";

type CustomerRow = {
  id: number;
  name: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  kyc_status: KycStatus;
  status: CustomerStatus;
  user_id?: number | null;
  created_at?: string | null;
  active_subscription_count?: number;
  historical_subscription_count?: number;
  cancelled_subscription_count?: number;
  total_subscription_value?: string;
  historical_contract_value?: string;
  active_contract_value?: string;
  active_subscription_due?: string;
  active_direct_sale_outstanding?: string;
  active_invoice_outstanding?: string;
  active_emi_count?: number;
  active_rent_count?: number;
  active_lease_count?: number;
  active_direct_sale_count?: number;
  rent_lease_due?: string;
  rent_lease_overdue?: string;
  emi_overdue?: string;
  deposit_held?: string;
  last_emi_payment_date?: string | null;
  last_rent_lease_collection_date?: string | null;
  emi_value?: string;
  emi_paid?: string;
  next_emi_due_date?: string | null;
  rent_lease_value?: string;
  rent_lease_received?: string;
  next_rent_lease_due_date?: string | null;
  direct_sale_value?: string;
  direct_sale_received?: string;
  last_direct_sale_date?: string | null;
  last_direct_sale_receipt_date?: string | null;
};

type CustomerOperationalSummary = {
  total_customers: number;
  active_users: number;
  kyc: {
    approved_count: number;
    not_approved_count: number;
    pending_count: number;
    rejected_count: number;
  };
  contracts: {
    total_active: number;
    emi: number;
    rent: number;
    lease: number;
  };
  outstandings: {
    total_due: string;
    emi_due: string;
    direct_sales_due: string;
    invoices_due: string;
  };
  operations: {
    open_tickets: number;
    active_deliveries: number;
  };
};


function toMoneyString(value: unknown): string {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed.toFixed(2) : "0.00";
}

function toNumber(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function toNullableNumber(value: unknown): number | null | undefined {
  if (typeof value === "number") return value;
  if (value === null) return null;
  return undefined;
}

function toStringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function toNullableString(value: unknown): string | null | undefined {
  if (typeof value === "string") return value;
  if (value === null) return null;
  return undefined;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleString();
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Failed to load customer register.";
}

function toActionMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;

  const raw = error.message.trim();
  if (!raw) return fallback;

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    if (typeof parsed.detail === "string" && parsed.detail.trim()) {
      return parsed.detail;
    }

    for (const [field, value] of Object.entries(parsed)) {
      if (Array.isArray(value) && value.length > 0) {
        return `${field}: ${String(value[0])}`;
      }

      if (typeof value === "string" && value.trim()) {
        return `${field}: ${value}`;
      }
    }

    return raw;
  } catch {
    return raw;
  }
}

function normalizeCustomerStatus(raw: Record<string, unknown>): CustomerStatus {
  const status = String(raw.status ?? raw.customer_status ?? "").toUpperCase();
  if (status === "ACTIVE") return "ACTIVE";
  if (status === "INACTIVE") return "INACTIVE";
  return "UNKNOWN";
}

function normalizeKycStatus(raw: Record<string, unknown>): KycStatus {
  const status = String(raw.kyc_status ?? raw.kyc ?? "").toUpperCase();
  if (status === "NOT_PROVIDED") return "NOT_PROVIDED";
  if (status === "PENDING") return "PENDING";
  if (status === "APPROVED") return "APPROVED";
  if (status === "VERIFIED") return "VERIFIED";
  if (status === "REJECTED") return "REJECTED";
  return "UNKNOWN";
}

function normalizeCustomerRow(raw: Record<string, unknown>): CustomerRow {
  return {
    id: toNumber(raw.id),
    name: toStringValue(raw.name) || "Unnamed customer",
    phone: toStringValue(raw.phone) || "—",
    email: toNullableString(raw.email),
    address: toNullableString(raw.address),
    city: toNullableString(raw.city),
    kyc_status: normalizeKycStatus(raw),
    status: normalizeCustomerStatus(raw),
    user_id: toNullableNumber(raw.user_id) ?? toNullableNumber(raw.user),
    created_at: toNullableString(raw.created_at),
    active_subscription_count:
      toOptionalNumber(raw.active_subscription_count) ??
      toOptionalNumber(raw.subscription_count) ??
      0,
    historical_subscription_count: toOptionalNumber(raw.historical_subscription_count) ?? 0,
    cancelled_subscription_count: toOptionalNumber(raw.cancelled_subscription_count) ?? 0,
    total_subscription_value: toMoneyString(
      raw.total_subscription_value ?? raw.total_contract_value
    ),
    historical_contract_value: toMoneyString(
      raw.historical_contract_value ?? raw.total_subscription_value ?? raw.total_contract_value
    ),
    active_contract_value: toMoneyString(raw.active_contract_value),
    active_subscription_due: toMoneyString(raw.active_subscription_due),
    active_direct_sale_outstanding: toMoneyString(raw.active_direct_sale_outstanding),
    active_invoice_outstanding: toMoneyString(raw.active_invoice_outstanding),
    active_emi_count: toOptionalNumber(raw.active_emi_count) ?? 0,
    active_rent_count: toOptionalNumber(raw.active_rent_count) ?? 0,
    active_lease_count: toOptionalNumber(raw.active_lease_count) ?? 0,
    active_direct_sale_count: toOptionalNumber(raw.active_direct_sale_count) ?? 0,
    rent_lease_due: toMoneyString(raw.rent_lease_due),
    rent_lease_overdue: toMoneyString(raw.rent_lease_overdue),
    emi_overdue: toMoneyString(raw.emi_overdue),
    deposit_held: toMoneyString(raw.deposit_held),
    last_emi_payment_date: typeof raw.last_emi_payment_date === "string" ? raw.last_emi_payment_date : null,
    last_rent_lease_collection_date:
      typeof raw.last_rent_lease_collection_date === "string" ? raw.last_rent_lease_collection_date : null,
    emi_value: toMoneyString(raw.emi_value),
    emi_paid: toMoneyString(raw.emi_paid),
    next_emi_due_date: typeof raw.next_emi_due_date === "string" ? raw.next_emi_due_date : null,
    rent_lease_value: toMoneyString(raw.rent_lease_value),
    rent_lease_received: toMoneyString(raw.rent_lease_received),
    next_rent_lease_due_date:
      typeof raw.next_rent_lease_due_date === "string" ? raw.next_rent_lease_due_date : null,
    direct_sale_value: toMoneyString(raw.direct_sale_value),
    direct_sale_received: toMoneyString(raw.direct_sale_received),
    last_direct_sale_date: typeof raw.last_direct_sale_date === "string" ? raw.last_direct_sale_date : null,
    last_direct_sale_receipt_date:
      typeof raw.last_direct_sale_receipt_date === "string" ? raw.last_direct_sale_receipt_date : null,
  };
}

function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

const CUSTOMERS_PAGE_SIZE = 25;

export default function AdminCustomersPage() {
  const { openWorkflow } = useWorkflowLauncher();
  const customerImportFileRef = useRef<HTMLInputElement | null>(null);
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamKey = searchParams.toString();

  const initialQuery = (searchParams.get("q") || "").trim();
  const initialKyc = ((searchParams.get("kyc_status") || "").trim().toUpperCase() ||
    "") as "" | KycStatus;
  const initialStatus = ((searchParams.get("status") || "").trim().toUpperCase() ||
    "") as "" | CustomerStatus;

  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<CustomerOperationalSummary | null>(null);

  const [queryInput, setQueryInput] = useState(initialQuery);
  const [kycInput, setKycInput] = useState<"" | KycStatus>(initialKyc);
  const [statusInput, setStatusInput] = useState<"" | CustomerStatus>(initialStatus);

  const [query, setQuery] = useState(initialQuery);
  const [kycFilter, setKycFilter] = useState<"" | KycStatus>(initialKyc);
  const [statusFilter, setStatusFilter] = useState<"" | CustomerStatus>(initialStatus);

  const [customerImportFile, setCustomerImportFile] = useState<File | null>(null);
  const [customerImportPreviewState, setCustomerImportPreviewState] =
    useState<CustomerImportPreviewResponse | null>(null);
  const [customerImportCommitState, setCustomerImportCommitState] =
    useState<CustomerImportCommitResponse | null>(null);
  const [customerImportPreviewing, setCustomerImportPreviewing] = useState(false);
  const [customerImportSubmitting, setCustomerImportSubmitting] = useState(false);
  const [customerImportMessage, setCustomerImportMessage] = useState<string | null>(
    null
  );
  const [customerImportError, setCustomerImportError] = useState<string | null>(
    null
  );

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (kycFilter) params.set("kyc_status", kycFilter);
    if (statusFilter) params.set("status", statusFilter);
    params.set("page", String(page));
    params.set("page_size", String(CUSTOMERS_PAGE_SIZE));
    return params.toString();
  }, [kycFilter, page, query, statusFilter]);

  const { data: queryData, isLoading: loading, isRefetching: refreshing, error: queryError, refetch } = useQuery({
    queryKey: ["admin_customers", queryString],
    queryFn: async () => {
      const [payloadResult, summaryResult] = await Promise.allSettled([
        apiFetch<unknown>(`/admin/customers/?${queryString}`),
        apiFetch<CustomerOperationalSummary>("/admin/customers/operational-summary/"),
      ]);
      if (payloadResult.status === "rejected") {
        throw payloadResult.reason;
      }
      return {
        payload: toPaginated<Record<string, unknown>>(payloadResult.value),
        summary: summaryResult.status === "fulfilled" ? summaryResult.value : null,
      };
    },
  });

  const loadPage = useCallback(async () => {
    await refetch();
  }, [refetch]);

  useEffect(() => {
    if (queryData) {
      setRows((queryData.payload.results ?? []).map(normalizeCustomerRow));
      setCount(queryData.payload.count ?? 0);
      if (queryData.summary) {
        setSummary(queryData.summary);
      }
      setError(null);
    }
  }, [queryData]);

  useEffect(() => {
    if (queryError) {
      setError(toErrorMessage(queryError));
      setRows([]);
      setCount(0);
    }
  }, [queryError]);

  useEffect(() => {
    const params = new URLSearchParams(searchParamKey);
    const nextQuery = (params.get("q") || "").trim();
    const nextKyc = ((params.get("kyc_status") || "").trim().toUpperCase() ||
      "") as "" | KycStatus;
    const nextStatus = ((params.get("status") || "").trim().toUpperCase() ||
      "") as "" | CustomerStatus;

    setQueryInput(nextQuery);
    setKycInput(nextKyc);
    setStatusInput(nextStatus);
    setQuery(nextQuery);
    setKycFilter(nextKyc);
    setStatusFilter(nextStatus);
    setPage(1);
  }, [searchParamKey]);

  function replaceFilters(params: URLSearchParams) {
    const queryString = params.toString();
    router.replace(queryString ? `${pathname}?${queryString}` : pathname);
  }

  function handleApplyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    const nextQuery = queryInput.trim();
    if (nextQuery) params.set("q", nextQuery);
    if (kycInput) params.set("kyc_status", kycInput);
    if (statusInput) params.set("status", statusInput);
    replaceFilters(params);
  }

  function handleResetFilters() {
    setQueryInput("");
    setKycInput("");
    setStatusInput("");
    replaceFilters(new URLSearchParams());
  }

  function resetCustomerImportState() {
    setCustomerImportPreviewState(null);
    setCustomerImportCommitState(null);
    setCustomerImportMessage(null);
    setCustomerImportError(null);
  }

  function clearCustomerImportSelection() {
    setCustomerImportFile(null);
    resetCustomerImportState();
    if (customerImportFileRef.current) {
      customerImportFileRef.current.value = "";
    }
  }

  function handleCustomerImportFileChange(
    event: ChangeEvent<HTMLInputElement>
  ) {
    const nextFile = event.target.files?.[0] ?? null;
    setCustomerImportFile(nextFile);
    resetCustomerImportState();
  }

  async function handleCustomerImportPreview() {
    if (!customerImportFile) {
      setCustomerImportError("Select a customer CSV file first.");
      setCustomerImportMessage(null);
      return;
    }

    setCustomerImportPreviewing(true);
    setCustomerImportMessage(null);
    setCustomerImportError(null);
    setCustomerImportCommitState(null);

    try {
      const preview = await previewCustomerImport(customerImportFile);
      setCustomerImportPreviewState(preview);
      if (preview.invalid_count > 0) {
        setCustomerImportMessage(
          "Preview completed. Fix invalid rows before confirm import is enabled."
        );
      } else {
        setCustomerImportMessage(
          `Preview ready. ${preview.valid_count} row${preview.valid_count === 1 ? "" : "s"} can be imported safely.`
        );
      }
    } catch (err) {
      setCustomerImportPreviewState(null);
      setCustomerImportError(
        toActionMessage(err, "Unable to preview customer CSV.")
      );
    } finally {
      setCustomerImportPreviewing(false);
    }
  }

  async function handleCustomerImportConfirm() {
    if (!customerImportFile) {
      setCustomerImportError("Select a customer CSV file first.");
      return;
    }

    if (!customerImportPreviewState) {
      setCustomerImportError(
        "Run preview first so the current file is validated before import."
      );
      return;
    }

    if (customerImportPreviewState.invalid_count > 0) {
      setCustomerImportError(
        "Fix invalid rows in preview before confirming customer import."
      );
      return;
    }

    setCustomerImportSubmitting(true);
    setCustomerImportMessage(null);
    setCustomerImportError(null);

    try {
      const result = await importCustomers(customerImportFile);
      setCustomerImportCommitState(result);
      setCustomerImportPreviewState(null);
      setCustomerImportMessage(
        `Customer import completed. Created ${result.created} row${
          result.created === 1 ? "" : "s"
        } and skipped ${result.skipped}.`
      );
      setCustomerImportFile(null);
      if (customerImportFileRef.current) {
        customerImportFileRef.current.value = "";
      }
      await loadPage();
    } catch (err) {
      setCustomerImportError(
        toActionMessage(err, "Unable to confirm customer import.")
      );
    } finally {
      setCustomerImportSubmitting(false);
    }
  }

  const customerImportCanConfirm = useMemo(
    () =>
      Boolean(
        customerImportFile &&
          customerImportPreviewState &&
          customerImportPreviewState.valid_count > 0 &&
          customerImportPreviewState.invalid_count === 0
      ),
    [customerImportFile, customerImportPreviewState]
  );

  const activeCustomers = useMemo(
    () => rows.filter((row) => row.status === "ACTIVE").length,
    [rows]
  );

  const pendingKyc = useMemo(
    () => rows.filter((row) => row.kyc_status === "PENDING").length,
    [rows]
  );

  const activeSubscriptions = useMemo(
    () => rows.reduce((sum, row) => sum + Number(row.active_subscription_count || 0), 0),
    [rows]
  );

  const exportRows = useMemo(
    () =>
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        phone: row.phone,
        email: row.email ?? "",
        city: row.city ?? "",
        address: row.address ?? "",
        kyc_status: row.kyc_status,
        status: row.status,
        active_subscription_count: row.active_subscription_count ?? 0,
        active_contract_value: row.active_contract_value ?? "0.00",
        active_subscription_due: row.active_subscription_due ?? "0.00",
        active_direct_sale_outstanding: row.active_direct_sale_outstanding ?? "0.00",
        active_invoice_outstanding: row.active_invoice_outstanding ?? "0.00",
        active_emi_count: row.active_emi_count ?? 0,
        active_rent_count: row.active_rent_count ?? 0,
        active_lease_count: row.active_lease_count ?? 0,
        active_direct_sale_count: row.active_direct_sale_count ?? 0,
        rent_lease_due: row.rent_lease_due ?? "0.00",
        rent_lease_overdue: row.rent_lease_overdue ?? "0.00",
        emi_overdue: row.emi_overdue ?? "0.00",
        deposit_held: row.deposit_held ?? "0.00",
        last_emi_payment_date: row.last_emi_payment_date ?? "",
        last_rent_lease_collection_date: row.last_rent_lease_collection_date ?? "",
        emi_value: row.emi_value ?? "0.00",
        emi_paid: row.emi_paid ?? "0.00",
        next_emi_due_date: row.next_emi_due_date ?? "",
        rent_lease_value: row.rent_lease_value ?? "0.00",
        rent_lease_received: row.rent_lease_received ?? "0.00",
        next_rent_lease_due_date: row.next_rent_lease_due_date ?? "",
        direct_sale_value: row.direct_sale_value ?? "0.00",
        direct_sale_received: row.direct_sale_received ?? "0.00",
        last_direct_sale_date: row.last_direct_sale_date ?? "",
        last_direct_sale_receipt_date: row.last_direct_sale_receipt_date ?? "",
        historical_subscription_count: row.historical_subscription_count ?? 0,
        cancelled_subscription_count: row.cancelled_subscription_count ?? 0,
        total_subscription_value: row.total_subscription_value ?? "0.00",
        created_at: row.created_at ?? "",
      })),
    [rows]
  );

  const columns = useMemo<Column<CustomerRow>[]>(
    () => [
      {
        key: "name",
        title: "Customer",
        sortable: true,
        render: (row) => (
          <div className="space-y-1">
            <div className="font-medium text-foreground">
              <CustomerIntelligenceTrigger
                customerId={row.id}
                customerName={row.name}
                scope="admin"
              />
            </div>
            <div className="text-xs text-muted-foreground">Customer #{row.id}</div>
          </div>
        ),
      },
      {
        key: "phone",
        title: "Contact",
        render: (row) => (
          <div className="space-y-1">
            <div className="text-sm text-foreground">{row.phone || "—"}</div>
            <div className="text-xs text-muted-foreground">{row.email || "No email"}</div>
            <div className="text-xs text-muted-foreground">
              {row.city || row.address || "No location"}
            </div>
          </div>
        ),
      },
      {
        key: "kyc_status",
        title: "Compliance",
        sortable: true,
        render: (row) => {
          const isKycApproved = row.kyc_status === "VERIFIED" || row.kyc_status === "APPROVED" || row.kyc_status === "EXCEPTION_APPROVED";
          return (
            <div className="space-y-1.5">
              <div className="flex flex-wrap gap-1.5 items-center">
                <StatusBadge status={row.kyc_status} />
                <StatusBadge status={row.status} />
              </div>
              {!isKycApproved ? (
                <div>
                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 border border-amber-500/30">
                    ⚠️ KYC Not Approved
                  </span>
                </div>
              ) : (
                <div>
                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-500/20">
                    ✅ KYC Verified
                  </span>
                </div>
              )}
            </div>
          );
        },
      },
      {
        key: "active_subscription_count",
        title: "Contract & Money Posture",
        align: "right",
        sortable: true,
        render: (row) => {
          const subDue = Number(row.active_subscription_due || 0);
          const rentLeaseDue = Number(row.rent_lease_due || 0);
          const directDue = Number(row.active_direct_sale_outstanding || 0);
          const invDue = Number(row.active_invoice_outstanding || 0);
          const directInvoiceDue = directDue + invDue;
          const totalDue = subDue + rentLeaseDue + directInvoiceDue;
          const overdue = Number(row.emi_overdue || 0) + Number(row.rent_lease_overdue || 0);
          const depositHeld = Number(row.deposit_held || 0);
          const directValue = Number(row.direct_sale_value || 0);
          const directReceived = Number(row.direct_sale_received || 0);
          const directCount = row.active_direct_sale_count ?? 0;
          const rentLeaseCount = (row.active_rent_count ?? 0) + (row.active_lease_count ?? 0);
          const totalValue = Number(row.active_contract_value || 0) + directValue;
          const lastCollection = [
            row.last_emi_payment_date,
            row.last_rent_lease_collection_date,
            row.last_direct_sale_receipt_date,
          ]
            .filter((value): value is string => Boolean(value))
            .sort()
            .pop();
          const planChips = [
            { label: "EMI", count: row.active_emi_count ?? 0 },
            { label: "Rent", count: row.active_rent_count ?? 0 },
            { label: "Lease", count: row.active_lease_count ?? 0 },
            { label: "Direct", count: row.active_direct_sale_count ?? 0 },
          ].filter((chip) => chip.count > 0);
          return (
            <div className="space-y-1.5 text-right">
              <div className="flex items-center justify-end gap-1.5 flex-wrap">
                <span className="inline-flex items-center rounded-md bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary border border-primary/25">
                  📄 {row.active_subscription_count ?? 0} Active Contract(s)
                </span>
                {totalDue > 0 ? (
                  <span className="inline-flex items-center rounded-md bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-700 border border-amber-500/30">
                    🔴 Due: {formatRupee(totalDue)}
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 border border-emerald-500/20">
                    🟢 Clear Due
                  </span>
                )}
              </div>
              <div className="text-xs font-medium text-foreground">
                Total Value: <span className="text-primary">{formatRupee(totalValue)}</span>
              </div>
              {(row.active_emi_count ?? 0) > 0 ? (
                <div className="text-[11px] text-muted-foreground">
                  💳 Advance EMI {formatRupee(row.emi_value)} · Paid {formatRupee(row.emi_paid)}
                  {row.next_emi_due_date ? ` · Next due ${formatShortDate(row.next_emi_due_date)}` : ""}
                </div>
              ) : null}
              {rentLeaseCount > 0 ? (
                <div className="text-[11px] text-muted-foreground">
                  🏠 Rent/Lease {formatRupee(row.rent_lease_value)} · Received {formatRupee(row.rent_lease_received)}
                  {row.next_rent_lease_due_date ? ` · Next due ${formatShortDate(row.next_rent_lease_due_date)}` : ""}
                </div>
              ) : null}
              {directCount > 0 || directValue > 0 ? (
                <div className="text-[11px] text-muted-foreground">
                  🛒 Direct sales {formatRupee(directValue)} · Received {formatRupee(directReceived)}
                  {row.last_direct_sale_date ? ` · Last sale ${formatShortDate(row.last_direct_sale_date)}` : ""}
                </div>
              ) : null}
              {planChips.length > 0 ? (
                <div className="flex items-center justify-end gap-1 flex-wrap">
                  {planChips.map((chip) => (
                    <span
                      key={chip.label}
                      className="inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-semibold text-foreground"
                    >
                      {chip.label} × {chip.count}
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="text-[11px] text-muted-foreground bg-muted/60 rounded px-2 py-1 inline-block border border-border/60">
                <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-0.5 text-left">
                  <span>EMI: <strong className="text-foreground">{formatRupee(subDue)}</strong></span>
                  <span>Rent/Lease: <strong className="text-foreground">{formatRupee(rentLeaseDue)}</strong></span>
                  <span>Direct / Invoice: <strong className="text-foreground">{formatRupee(directInvoiceDue)}</strong></span>
                </div>
              </div>
              {overdue > 0 ? (
                <div className="text-[11px] font-semibold text-rose-600">
                  ⏰ Overdue: {formatRupee(overdue)}
                </div>
              ) : null}
              <div className="text-[11px] text-muted-foreground">
                {depositHeld > 0 ? <>Deposit held {formatRupee(depositHeld)} · </> : null}
                Last collection {formatShortDate(lastCollection)}
              </div>
              {(row.cancelled_subscription_count || 0) > 0 ? (
                <div className="text-[11px] text-rose-600 font-semibold">
                  ⚠️ {row.cancelled_subscription_count} cancelled contract(s) in history
                </div>
              ) : null}
              {(row.historical_subscription_count || 0) > 0 && (row.cancelled_subscription_count || 0) === 0 ? (
                <div className="text-[11px] text-muted-foreground">
                  📜 {row.historical_subscription_count} completed/historical contract(s)
                </div>
              ) : null}
            </div>
          );
        },
      },
      {
        key: "created_at",
        title: "Created",
        sortable: true,
        sortAccessor: (row) => Date.parse(row.created_at || "") || 0,
        render: (row) => formatDateTime(row.created_at),
      },
      {
        key: "actions",
        title: "Actions",
        render: (row) => {
          const subDue = Number(row.active_subscription_due || 0);
          const rentLeaseDue = Number(row.rent_lease_due || 0);
          const directInvoiceDue =
            Number(row.active_direct_sale_outstanding || 0) +
            Number(row.active_invoice_outstanding || 0);
          const totalDue = subDue + rentLeaseDue + directInvoiceDue;
          const customerQrPresets: UpiQrPreset[] = [];
          if (subDue > 0) {
            customerQrPresets.push({
              label: "Advance EMI Due",
              amount: subDue,
              defaultNote: `SFEMI Due for ${row.name}`,
            });
          }
          if (rentLeaseDue > 0) {
            customerQrPresets.push({
              label: "Rent / Lease Due",
              amount: rentLeaseDue,
              defaultNote: `Rent/Lease Due for ${row.name}`,
            });
          }
          if (directInvoiceDue > 0) {
            customerQrPresets.push({
              label: "Direct / Invoice Due",
              amount: directInvoiceDue,
              defaultNote: `Invoice/Sale Due for ${row.name}`,
            });
          }
          if (totalDue > 0 && customerQrPresets.length > 1) {
            customerQrPresets.push({
              label: "Total All Dues",
              amount: totalDue,
              defaultNote: `Total Outstanding Clearance for ${row.name}`,
            });
          }

          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                href={`/admin/customers/${row.id}`}
                className="inline-flex items-center rounded-lg border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted transition"
              >
                Profile
              </Link>
              <button
                type="button"
                onClick={() =>
                  openDynamicUpiQrModal({
                    title: totalDue > 0 ? "Customer Outstanding QR" : "Customer Payment QR",
                    subtitle: `${row.name}${row.phone ? ` · ${row.phone}` : ""}`,
                    referenceNo: `CUST-${row.id}`,
                    customerName: row.name,
                    customerPhone: row.phone,
                    customerId: row.id,
                    defaultAmount: totalDue > 0 ? totalDue : undefined,
                    presets: customerQrPresets,
                    sourceType: "OUTSTANDING",
                    sourceId: row.id,
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 px-2 py-1 text-xs font-semibold text-indigo-800 dark:text-indigo-300 transition cursor-pointer"
                title="Generate and send UPI Payment QR for customer dues"
              >
                <QrCode className="size-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Payment QR</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  openWhatsAppDirectModal({
                    customerId: row.id,
                    name: row.name,
                    phone: row.phone,
                    eventType: totalDue > 0 ? "OUTSTANDING_REMINDER" : "CRM_FOLLOW_UP",
                    amount: totalDue > 0 ? totalDue : undefined,
                    sourceModel: "Customer",
                    sourceId: String(row.id),
                  });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-[#25D366]/40 bg-[#25D366]/10 hover:bg-[#25D366]/20 px-2 py-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300 transition cursor-pointer"
                title="Send WhatsApp message directly without saving contact"
              >
                <MessageCircle className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>WhatsApp</span>
              </button>
            </div>
          );
        },
      },
    ],
    []
  );

  return (
    <ERPPageShell
      eyebrow="Profiles & Parties"
      title="Customer Register"
      subtitle="Customer profile source — identity, KYC, and linked contract context. Money posture, collections, and accounting bridge each belong to their respective modules."
      helperNote="This is the customer identity source. Linked contracts and subscriptions are in Sales & Contracts. Money posture (outstanding amounts) belongs to Finance Operations. Cash collection and receipts belong to Collections & Cashier. Accounting bridge posting and reconciliation belong to Accounting & Reconciliation."
      helperTone="info"
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Customers" },
      ]}
      actions={[
        {
          label: "WhatsApp Direct Message",
          onClick: () => openWhatsAppDirectModal(),
          variant: "primary",
        },
        { href: "/admin/customers/create", label: "Create Customer", variant: "secondary" },
        { href: "/admin/subscriptions", label: "View Subscriptions", variant: "secondary" },
        { href: ROUTES.admin.outstandings, label: "Outstandings (Finance)", variant: "secondary" },
        { href: ROUTES.admin.financeCollect, label: "Collection Workspace", variant: "secondary" },
        { href: ROUTES.admin.billingDirectSales, label: "Direct Sales", variant: "secondary" },
      ]}
      statusBadge={{ label: "Customer Profile Source", tone: "info" }}
      stats={[
        {
          label: "Total Customers",
          value: loading ? "—" : (summary?.total_customers ?? count),
          tone: "info",
          hint: summary && summary.active_users !== undefined ? `${summary.active_users} active user account(s)` : undefined,
        },
        {
          label: "KYC Action Required",
          value: loading ? "—" : (summary?.kyc ? summary.kyc.not_approved_count : pendingKyc),
          tone: !loading && (summary?.kyc ? summary.kyc.not_approved_count > 0 : pendingKyc > 0) ? "warning" : "success",
          hint: summary?.kyc ? `${summary.kyc.pending_count ?? 0} pending · ${summary.kyc.rejected_count ?? 0} rejected` : "Not verified/approved",
        },
        {
          label: "Active Contracts",
          value: loading ? "—" : (summary?.contracts ? summary.contracts.total_active : activeSubscriptions),
          tone: "default",
          hint: summary?.contracts ? `EMI: ${summary.contracts.emi ?? 0} · Rent: ${summary.contracts.rent ?? 0} · Lease: ${summary.contracts.lease ?? 0}` : undefined,
        },
        {
          label: "Outstandings (All Modules)",
          value: loading ? "—" : (summary?.outstandings ? formatRupee(summary.outstandings.total_due) : "—"),
          tone: !loading && summary?.outstandings && Number(summary.outstandings.total_due) > 0 ? "warning" : "success",
          hint: summary?.outstandings ? `EMI: ${formatRupee(summary.outstandings.emi_due)} · Direct: ${formatRupee(summary.outstandings.direct_sales_due)}` : undefined,
        },
      ]}
    >
      <RegistryPageShell
        summary={
          !loading && !error ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground sm:text-sm flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-foreground">Register View</span>
                  {": "}
                  {count} matching customer(s) · page {page} of {Math.max(Math.ceil(count / CUSTOMERS_PAGE_SIZE), 1)} · {rows.length} row(s) on this page
                </div>
                {summary && summary.total_customers !== undefined && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                    <span className="inline-flex items-center gap-1 rounded bg-info/10 px-2 py-0.5 text-info border border-info/20">
                      👥 {summary.total_customers} Global Customers
                    </span>
                    {(summary.kyc?.not_approved_count ?? 0) > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setKycFilter("PENDING");
                          setKycInput("PENDING");
                          setPage(1);
                        }}
                        className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-amber-700 hover:bg-amber-500/25 border border-amber-500/30 transition-colors cursor-pointer font-semibold"
                      >
                        ⚠️ {summary.kyc?.not_approved_count ?? 0} KYC Unapproved (Click to filter)
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 text-emerald-700 border border-emerald-500/20">
                        ✅ All Customers KYC Verified
                      </span>
                    )}
                  </div>
                )}
              </div>
              {summary && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  <Link
                    href="/admin/subscriptions"
                    className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-card hover:bg-muted/50 transition-colors group"
                  >
                    <div>
                      <div className="font-semibold text-foreground group-hover:text-primary transition-colors">
                        📦 Active Contracts ({summary.contracts.total_active})
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        EMI: {summary.contracts.emi} · Rent: {summary.contracts.rent} · Lease: {summary.contracts.lease}
                      </div>
                    </div>
                    <span className="text-muted-foreground group-hover:translate-x-0.5 transition-transform">→</span>
                  </Link>
                  <Link
                    href={ROUTES.admin.outstandings}
                    className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-card hover:bg-muted/50 transition-colors group"
                  >
                    <div>
                      <div className="font-semibold text-foreground group-hover:text-primary transition-colors">
                        💰 Money Posture Due ({formatRupee(summary.outstandings.total_due)})
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        EMI: {formatRupee(summary.outstandings.emi_due)} · Direct Sales: {formatRupee(summary.outstandings.direct_sales_due)}
                      </div>
                    </div>
                    <span className="text-muted-foreground group-hover:translate-x-0.5 transition-transform">→</span>
                  </Link>
                  <Link
                    href="/admin/requests/support"
                    className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-card hover:bg-muted/50 transition-colors group"
                  >
                    <div>
                      <div className="font-semibold text-foreground group-hover:text-primary transition-colors">
                        🎧 Operational Queue & Deliveries
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {summary.operations.open_tickets} open ticket(s) · {summary.operations.active_deliveries} active dispatch(es)
                      </div>
                    </div>
                    <span className="text-muted-foreground group-hover:translate-x-0.5 transition-transform">→</span>
                  </Link>
                </div>
              )}
            </div>
          ) : null
        }
        filters={
          <DetailPanel
          title="Customer profile source workflow"
          description="Use server-backed search and KYC/status filters to reduce noise. Navigate into customer detail for identity and KYC management. Route to Subscriptions (Sales & Contracts), Outstandings (Finance Operations), or Collection Workspace (Collections & Cashier) as needed — those concerns belong to their own modules."
        >
          <div className="mb-4 flex flex-wrap gap-2">
            <ActionButton
              variant="outline"
              onClick={() => void loadPage()}
              disabled={refreshing || loading}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              {refreshing ? "Refreshing..." : "Refresh"}
            </ActionButton>
            <ActionButton
              variant="secondary"
              onClick={() => openWorkflow("admin.createCustomer")}
              leftIcon={<UserPlus className="h-4 w-4" />}
            >
              Quick Create Customer
            </ActionButton>
            <ActionButton
              variant="primary"
              disabled={exportRows.length === 0 || loading}
              onClick={() =>
                downloadCsv(
                  "customer-register-current-view.csv",
                  [
                    { key: "id", header: "id" },
                    { key: "name", header: "name" },
                    { key: "phone", header: "phone" },
                    { key: "email", header: "email" },
                    { key: "city", header: "city" },
                    { key: "address", header: "address" },
                    { key: "kyc_status", header: "kyc_status" },
                    { key: "status", header: "status" },
                    { key: "active_subscription_count", header: "active_subscription_count" },
                    { key: "active_contract_value", header: "active_contract_value" },
                    { key: "active_subscription_due", header: "active_subscription_due" },
                    { key: "active_direct_sale_outstanding", header: "active_direct_sale_outstanding" },
                    { key: "active_invoice_outstanding", header: "active_invoice_outstanding" },
                    { key: "historical_subscription_count", header: "historical_subscription_count" },
                    { key: "cancelled_subscription_count", header: "cancelled_subscription_count" },
                    { key: "total_subscription_value", header: "total_subscription_value" },
                    { key: "created_at", header: "created_at" },
                  ],
                  exportRows
                )
              }
              leftIcon={<Download className="h-4 w-4" />}
            >
              Export Current View
            </ActionButton>
          </div>
          <TableToolbar
            title="Search and filter"
            description="Use query, KYC, and account-state filters to narrow high-volume customer rows for collection and onboarding operations."
            footer={
              query || kycFilter || statusFilter ? (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-semibold uppercase tracking-[0.14em]">Active filters</span>
                  {query ? <StatusBadge status="OPEN" label={`Search: ${query}`} hideIcon /> : null}
                  {kycFilter ? <StatusBadge status={kycFilter} hideIcon /> : null}
                  {statusFilter ? <StatusBadge status={statusFilter} hideIcon /> : null}
                </div>
              ) : (
                <div className="text-sm text-muted-foreground">
                  Search-first workflow: name, phone, username, KYC state, and account state stay aligned with the backend filter set.
                </div>
              )
            }
          >
            <form
              onSubmit={handleApplyFilters}
              className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_180px_180px_auto]"
            >
              <label htmlFor="customer-search" className="relative block">
                <span className="sr-only">Search by name, phone, username</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  id="customer-search"
                  type="text"
                  value={queryInput}
                  onChange={(event) => setQueryInput(event.target.value)}
                  placeholder="Search by name, phone, username"
                  className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-4 text-sm outline-none transition focus:border-ring"
                />
              </label>

              <label htmlFor="customer-kyc-filter" className="sr-only">KYC status filter</label>
              <select
                id="customer-kyc-filter"
                value={kycInput}
                onChange={(event) => setKycInput(event.target.value as "" | KycStatus)}
                className="h-10 rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
              >
                <option value="">All KYC</option>
                <option value="NOT_PROVIDED">Not Provided</option>
                <option value="PENDING">Pending</option>
                <option value="VERIFIED">Verified</option>
                <option value="APPROVED">Approved</option>
                <option value="REJECTED">Rejected</option>
              </select>

              <label htmlFor="customer-status-filter" className="sr-only">Account status filter</label>
              <select
                id="customer-status-filter"
                value={statusInput}
                onChange={(event) =>
                  setStatusInput(event.target.value as "" | CustomerStatus)
                }
                className="h-10 rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
              >
                <option value="">All states</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>

              <div className="flex flex-wrap gap-2">
                <ActionButton
                  type="submit"
                  variant="primary"
                >
                  Apply
                </ActionButton>
                <ActionButton
                  type="button"
                  onClick={handleResetFilters}
                  variant="outline"
                >
                  Reset
                </ActionButton>
              </div>
            </form>
          </TableToolbar>
        </DetailPanel>
        }
        register={
          <>
        <div aria-live="polite">
        {loading ? <ERPLoadingState label="Loading customer register..." /> : null}

        {!loading && error ? (
          <ERPErrorState
            title="Unable to load customer register"
            description={error}
            onRetry={() => void loadPage()}
          />
        ) : null}
        </div>

        {!loading && !error ? (
          <>
          <DetailPanel
            title="Customer rows"
            description="Open the customer detail page for KYC decisions, subscription context, and recent payment visibility."
          >
            {rows.length === 0 ? (
              <ERPEmptyState
                title="No customers found"
                description="No customer records matched the current search and filter set."
                action={
                  <Link
                    href="/admin/customers/create"
                    className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-95"
                  >
                    <UserPlus className="mr-2 h-4 w-4" />
                    Create Customer
                  </Link>
                }
              />
            ) : (
              <DataTableShell>
                <DataTable<CustomerRow>
                  rows={rows}
                  columns={columns}
                  pageSize={CUSTOMERS_PAGE_SIZE}
                  rowActions={(row) => (
                    <div className="flex flex-col items-end gap-2">
                      <Link
                        href={`/admin/customers/${row.id}`}
                        className="inline-flex items-center rounded-md border border-foreground bg-foreground px-3 py-1.5 text-sm font-medium text-background shadow-sm transition hover:opacity-90"
                      >
                        Open Customer
                      </Link>
                      <Link
                        href={`/admin/customers/${row.id}/edit`}
                        className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                      >
                        Edit
                      </Link>
                      <Link
                        href={`/admin/subscriptions?customer=${row.id}`}
                        className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                      >
                        Subscriptions
                      </Link>
                      <Link
                        href={`/admin/payments?customer=${row.id}`}
                        className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                      >
                        Payment History
                      </Link>
                    </div>
                  )}
                />
              </DataTableShell>
            )}
            {count > 0 ? (
              <PaginationControls
                count={count}
                page={page}
                pageSize={CUSTOMERS_PAGE_SIZE}
                numPages={Math.max(Math.ceil(count / CUSTOMERS_PAGE_SIZE), 1)}
                hasNext={page < Math.ceil(count / CUSTOMERS_PAGE_SIZE)}
                hasPrevious={page > 1}
                disabled={loading || refreshing}
                onPrevious={() => setPage((value) => Math.max(1, value - 1))}
                onNext={() => setPage((value) => value + 1)}
              />
            ) : null}
          </DetailPanel>


        <ControlLaneGrid
          title="Module navigation — follow the chain of truth"
          description="Customer identity lives here. Each downstream concern belongs to its own module. Navigate; do not duplicate module logic from the profile page."
          lanes={[
            {
              title: "Create customer",
              description: "Start a new customer identity record. KYC and contact details only — no payment or accounting records are created here.",
              href: `${ROUTES.admin.customers}/create`,
              icon: <UserPlus className="h-4 w-4" />,
              badge: "Profiles & Parties",
            },
            {
              title: "Subscriptions & contracts",
              description: "Sales & Contracts module — EMI, rent, and lease contracts. Subscriptions are created and managed there, not from the customer profile.",
              href: "/admin/subscriptions",
              icon: <RefreshCw className="h-4 w-4" />,
              badge: "Sales & Contracts",
            },
            {
              title: "Outstandings",
              description: "Finance Operations module — view money due, overdue amounts, and outstanding posture for this customer.",
              href: ROUTES.admin.outstandings,
              icon: <RefreshCw className="h-4 w-4" />,
              badge: "Finance Operations",
            },
            {
              title: "Collection workspace",
              description: "Collections & Cashier module — post cash, UPI, or bank collections. Receipts and cashier close are managed there.",
              href: ROUTES.admin.financeCollect,
              icon: <Users className="h-4 w-4" />,
              badge: "Collections & Cashier",
            },
            {
              title: "Direct sales",
              description: "Sales & Contracts — direct retail sale and billing. Separate from EMI subscription workflows.",
              href: ROUTES.admin.billingDirectSales,
              icon: <Users className="h-4 w-4" />,
              badge: "Sales & Contracts",
            },
            {
              title: "Support queue",
              description: "CRM & Requests — customer disputes and service issues tracked separately from profile and financial data.",
              href: ROUTES.admin.supportRequests,
              icon: <ShieldCheck className="h-4 w-4" />,
              badge: "CRM & Requests",
            },
          ]}
        />
        <DetailPanel
          title="Customer CSV onboarding"
          description="Preview and confirm the existing backend customer import flow from the admin workspace. Confirm import is intentionally gated behind a clean preview."
        >
          <div className="grid gap-6 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            <div className="space-y-4 rounded-xl border border-border bg-card p-5">
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-foreground">
                  Import controls
                </h3>
                <p className="text-sm text-muted-foreground">
                  Use this only for profile preload. Generated passwords are not
                  returned by the backend, so portal credential handoff still
                  needs a separate OTP reset or controlled first-password step.
                </p>
              </div>

              <OtpDeliveryReadinessCard operatorContext="import" />

              <div className="space-y-2">
                <label
                  htmlFor="customer-import-file"
                  className="block text-sm font-medium text-foreground"
                >
                  Customer CSV file
                </label>
                <input
                  id="customer-import-file"
                  ref={customerImportFileRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCustomerImportFileChange}
                  disabled={customerImportPreviewing || customerImportSubmitting}
                  className="block w-full rounded-xl border border-border bg-background px-4 py-3 text-sm text-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-muted file:px-3 file:py-2 file:text-sm file:font-medium"
                />
                <div className="text-xs text-muted-foreground">
                  Required backend headers: <code>name</code>, <code>phone</code>
                </div>
                {customerImportFile ? (
                  <div className="text-xs text-muted-foreground">
                    Selected file: {customerImportFile.name}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap gap-2">
                <ActionButton
                  type="button"
                  variant="primary"
                  onClick={() => void handleCustomerImportPreview()}
                  disabled={
                    !customerImportFile ||
                    customerImportPreviewing ||
                    customerImportSubmitting
                  }
                >
                  {customerImportPreviewing ? "Previewing..." : "Preview CSV"}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="outline"
                  onClick={() => void handleCustomerImportConfirm()}
                  disabled={
                    !customerImportCanConfirm ||
                    customerImportPreviewing ||
                    customerImportSubmitting
                  }
                >
                  {customerImportSubmitting ? "Importing..." : "Confirm Import"}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  onClick={clearCustomerImportSelection}
                  disabled={customerImportPreviewing || customerImportSubmitting}
                >
                  Clear
                </ActionButton>
              </div>

              {customerImportMessage ? (
                <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
                  {customerImportMessage}
                </div>
              ) : null}

              {customerImportError ? (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                  {customerImportError}
                </div>
              ) : null}
            </div>

            <div className="space-y-4 rounded-xl border border-border bg-card p-5">
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-foreground">
                  Preview and result
                </h3>
                <p className="text-sm text-muted-foreground">
                  Preview must be clean before confirm import is enabled. This
                  keeps the admin UI aligned with the safest current backend flow.
                </p>
              </div>

              {customerImportPreviewState ? (
                <div className="space-y-4">
                  <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border border-border bg-muted/30 px-3 py-2">
                      <dt className="text-xs font-medium text-muted-foreground">Columns</dt>
                      <dd className="text-sm font-semibold text-foreground">
                        {customerImportPreviewState.columns.length}
                      </dd>
                      <dd className="text-xs text-muted-foreground">From CSV header</dd>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/30 px-3 py-2">
                      <dt className="text-xs font-medium text-muted-foreground">Valid rows</dt>
                      <dd className="text-sm font-semibold text-foreground">
                        {customerImportPreviewState.valid_count}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/30 px-3 py-2">
                      <dt className="text-xs font-medium text-muted-foreground">Invalid rows</dt>
                      <dd className="text-sm font-semibold text-foreground">
                        {customerImportPreviewState.invalid_count}
                      </dd>
                      <dd className="text-xs text-muted-foreground">
                        {customerImportPreviewState.invalid_count > 0
                          ? "Fix before confirm import"
                          : "None"}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/30 px-3 py-2">
                      <dt className="text-xs font-medium text-muted-foreground">Confirm ready</dt>
                      <dd className="text-sm font-semibold text-foreground">
                        {customerImportPreviewState.invalid_count === 0 &&
                        customerImportPreviewState.valid_count > 0
                          ? "Yes"
                          : "No"}
                      </dd>
                    </div>
                  </dl>

                  <div className="text-xs text-muted-foreground">
                    Detected columns:{" "}
                    {customerImportPreviewState.columns.join(", ") || "—"}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="min-w-full border-separate border-spacing-0">
                      <thead>
                        <tr className="text-left">
                          <th className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Row
                          </th>
                          <th className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Name
                          </th>
                          <th className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Phone
                          </th>
                          <th className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Valid
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {customerImportPreviewState.preview_rows.map((row) => (
                          <tr key={row.row_number}>
                            <td className="border-b border-border px-3 py-2 text-sm text-foreground">
                              {row.row_number}
                            </td>
                            <td className="border-b border-border px-3 py-2 text-sm text-foreground">
                              {row.name || "—"}
                            </td>
                            <td className="border-b border-border px-3 py-2 text-sm text-foreground">
                              {row.phone || "—"}
                            </td>
                            <td className="border-b border-border px-3 py-2 text-sm text-foreground">
                              {row.valid ? "Yes" : "No"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {customerImportPreviewState.errors.length > 0 ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                      <div className="font-medium">Invalid row details</div>
                      <ul className="mt-2 list-disc space-y-1 pl-5">
                        {customerImportPreviewState.errors.map((item, index) => (
                          <li key={`${item.row_number ?? "header"}-${index}`}>
                            Row {item.row_number ?? "header"}
                            {item.phone ? ` (${item.phone})` : ""}:{" "}
                            {item.errors.join(", ")}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {customerImportCommitState ? (
                <div className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-4 text-sm text-emerald-900">
                  <div className="font-medium">Import result</div>
                  <div>
                    Created {customerImportCommitState.created} row
                    {customerImportCommitState.created === 1 ? "" : "s"} and
                    skipped {customerImportCommitState.skipped}.
                  </div>

                  {customerImportCommitState.rows.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="min-w-full border-separate border-spacing-0">
                        <thead>
                          <tr className="text-left">
                            <th className="border-b border-emerald-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald-900/80">
                              Row
                            </th>
                            <th className="border-b border-emerald-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald-900/80">
                              Name
                            </th>
                            <th className="border-b border-emerald-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald-900/80">
                              Phone
                            </th>
                            <th className="border-b border-emerald-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald-900/80">
                              Username
                            </th>
                            <th className="border-b border-emerald-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald-900/80">
                              Customer ID
                            </th>
                            <th className="border-b border-emerald-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-emerald-900/80">
                              Access Handoff
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {customerImportCommitState.rows
                            .filter((row) => row.created_customer_id)
                            .slice(0, 10)
                            .map((row) => (
                              <tr key={row.row_number}>
                                <td className="border-b border-emerald-200 px-3 py-2 text-sm">
                                  {row.row_number}
                                </td>
                                <td className="border-b border-emerald-200 px-3 py-2 text-sm">
                                  {row.name || "—"}
                                </td>
                                <td className="border-b border-emerald-200 px-3 py-2 text-sm">
                                  {row.phone || "—"}
                                </td>
                                <td className="border-b border-emerald-200 px-3 py-2 text-sm">
                                  {row.generated_username || "—"}
                                </td>
                                <td className="border-b border-emerald-200 px-3 py-2 text-sm">
                                  {row.created_customer_id ?? "—"}
                                </td>
                                <td className="border-b border-emerald-200 px-3 py-2 text-sm">
                                  {row.email ? (
                                    <Link
                                      href={buildForgotPasswordHref(row.email)}
                                      className="inline-flex items-center rounded-md border border-emerald-300 bg-card px-3 py-1.5 text-xs font-medium text-emerald-900 transition hover:bg-emerald-100"
                                    >
                                      Start OTP Reset
                                    </Link>
                                  ) : (
                                    "Add email before reset"
                                  )}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}

                  <div className="text-xs text-emerald-900/80">
                    Generated passwords are not returned by the backend. Use a
                    separate credential handoff or the OTP reset workflow for
                    customers who need portal access.
                  </div>
                </div>
              ) : null}

              {!customerImportPreviewState && !customerImportCommitState ? (
                <div className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
                  Select a CSV file and run preview to inspect the current backend
                  import result before confirm import is enabled.
                </div>
              ) : null}
            </div>
          </div>
        </DetailPanel>

          </>
        ) : null}
          </>
        }
      />
    </ERPPageShell>
  );
}
