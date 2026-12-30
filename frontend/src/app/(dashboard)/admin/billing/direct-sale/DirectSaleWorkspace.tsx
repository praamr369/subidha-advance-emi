"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { AlertCircle, Barcode, Calculator, CheckCircle2, PackagePlus, Plus, QrCode, ReceiptText, Search, ShieldAlert, ShieldCheck, Smartphone, Trash2, Zap } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { EnterpriseColumnDef } from "@/components/enterprise/columns";
import AccountingBridgeReadinessIndicator from "@/components/admin/accounting/AccountingBridgeReadinessIndicator";
import EnterpriseDataTable from "@/components/enterprise/EnterpriseDataTable";
import { DashboardGridSkeleton } from "@/components/feedback/Skeleton";
import { CustomerIntelligenceTrigger } from "@/components/customer-intelligence/CustomerIntelligenceTrigger";
import { BILLING_CONTROL_DIRECTORY_GROUPS } from "@/components/admin/control-center/businessControlDirectories";
import { WorkspaceDirectory } from "@/components/admin/control-center/WorkspaceDirectory";
import { accountingDate, accountingErrorMessage, accountingMoney } from "@/components/accounting/shared";
import ERPPageShell from "@/components/erp/ERPPageShell";
import AdminCancellationDialog from "@/components/ui/AdminCancellationDialog";
import { WorkspaceSection } from "@/components/ui/workspace";
import OperationalNextStepsPanel from "@/components/workflows/OperationalNextStepsPanel";
import { useWorkflowLauncher } from "@/components/workflows/WorkflowProvider";
import DirectSaleCollectDrawer from "@/features/direct-sale/components/DirectSaleCollectDrawer";
import AddPostDeliveryItemModal from "@/features/direct-sale/components/AddPostDeliveryItemModal";
import {
  PAYMENT_METHOD_OPTIONS,
  isOnlinePaymentMethod,
  referenceFieldLabel,
  referenceFieldPlaceholder,
} from "@/lib/payment-methods";
import ProductPostureCard, { normalizeProductPosture } from "@/components/customers/ProductPostureCard";
import QuickOpeningStockDrawer, { type QuickOpeningStockProduct, type StockPostedResult } from "@/components/inventory/QuickOpeningStockDrawer";
import ProductAttributeBadges, { ProductThumbnail } from "@/components/ui/ProductAttributeBadges";
import { apiFetch } from "@/lib/api";
import { listFinanceAccounts } from "@/services/accounting";
import { createAdminDirectSaleOrchestrated } from "@/services/admin-sales";
import {
  cancelDirectSale,
  adminFinalizeDirectSaleInvoice,
  createDirectSale,
  listDirectSales,
  type DirectSale,
  type DirectSaleLine,
} from "@/services/billing";
import { getComplianceTaxProfile } from "@/services/compliance";
import { listCrmParties, type PartyListRow } from "@/services/crm";
import { searchCustomers, type CustomerRecord } from "@/services/customers";
import {
  listAdminInventoryRequirements,
  resyncDirectSaleStock,
  searchBillingProducts,
  type BillingProductSearchRow,
} from "@/services/direct-sale-workspace";
import { recheckStockNeed, requestSelectionStockRefill } from "@/services/inventory-ops";
import AccessorySelectionPanel, { type AccessorySelectionResult } from "@/components/inventory/AccessorySelectionPanel";
import { listAvailableLotsForItem, type AvailableLotOption, type ParentVariantOption } from "@/services/inventory";
const DirectSaleSignatureModal = dynamic(() => import("@/components/billing/DirectSaleSignatureModal"), { ssr: false });
const DynamicUpiQrModal = dynamic(() => import("@/components/payments/DynamicUpiQrModal"), { ssr: false });
import SearchCombobox, { SearchComboboxRow, CodeBadge } from "@/components/ui/SearchCombobox";
const MobileHandoverModal = dynamic(() => import("@/components/handover/MobileHandoverModal"), { ssr: false });
import { extractCustomerQuery } from "@/services/mobile-handover";
import { getAdminDirectSaleReturnEligibility, type DirectSaleReturnEligibility } from "@/services/reversals";
import {
  buildAdminBillingDocumentRoute,
  buildAdminBillingInvoicesRoute,
  buildAdminDirectSalePrintRoute,
} from "@/lib/route-builders";
import { ROUTES } from "@/lib/routes";
import { ApiError } from "@/lib/api";
import {
  invalidateAfterDirectSaleCreate,
} from "@/lib/operational-query-invalidation";
import { usePincodeAutofill } from "@/hooks/usePincodeAutofill";
import {
  directSalesKeys,
  financeAccountKeys,
  inventoryKeys,
} from "@/lib/query-keys";

const FIELD_CLASS =
  "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none transition focus:border-ring disabled:cursor-not-allowed disabled:opacity-60";

type DraftLine = {
  id: string;
  product_id: string;
  inventory_item_id: string;
  inventory_lot_id?: string;
  description: string;
  quantity: string;
  unit_price: string;
  discount_amount: string;
  gst_rate: string;
  product_search: string;
  product_results: BillingProductSearchRow[];
  product_loading: boolean;
  product_error: string | null;
  selected_product: BillingProductSearchRow | null;
  create_requirement: boolean;
  requirement_quantity: string;
  requirement_note: string;
  is_accessory?: boolean;
  parent_line_id?: string | null;
  serial_number?: string;
  warranty_months?: number;
  warranty_card_number?: string;
  accessories_configured?: boolean;
  is_service?: boolean;
  hsn_sac_code?: string;
};

type FormState = {
  sale_date: string;
  customer_mode: "EXISTING" | "NEW" | "WALK_IN";
  walkin_create_customer_profile: boolean;
  customer_id: string;
  customer_name_snapshot: string;
  customer_phone_snapshot: string;
  customer_snapshot_email: string;
  customer_snapshot_billing_address_line1: string;
  customer_snapshot_billing_address_line2: string;
  customer_snapshot_city: string;
  customer_snapshot_district: string;
  customer_snapshot_state: string;
  customer_snapshot_pincode: string;
  customer_gstin: string;
  customer_gst_type: "UNREGISTERED_CONSUMER" | "REGISTERED_BUSINESS";
  customer_snapshot_place_of_supply: string;
  tax_mode: "GST" | "NON_GST";
  tax_calculation_mode: "NON_GST" | "GST_INCLUSIVE" | "GST_EXCLUSIVE";
  finance_account: string;
  payment_method: string;
  payment_reference: string;
  delivery_required: boolean;
  delivery_snapshot_address_line1: string;
  delivery_snapshot_address_line2: string;
  delivery_snapshot_city: string;
  delivery_snapshot_district: string;
  delivery_snapshot_state: string;
  delivery_snapshot_pincode: string;
  received_total: string;
  van_number: string;
  transport_boy_name: string;
  transport_boy_phone: string;
  van_fare: string;
  transport_notes: string;
  outstanding_due_date: string;
  penalty_enabled: boolean;
  penalty_mode: "MANUAL_ONLY" | "FIXED" | "PERCENT" | "DAILY_FIXED";
  penalty_rate_or_amount: string;
  penalty_grace_days: string;
  notes: string;
  terms: string;
  new_customer_name: string;
  new_customer_phone: string;
  new_customer_email: string;
};

type LineTotals = {
  gross: number;
  discount: number;
  taxable: number;
  tax: number;
  lineTotal: number;
};

function makeLine(): DraftLine {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return {
    id,
    product_id: "",
    inventory_item_id: "",
    inventory_lot_id: "",
    description: "",
    quantity: "1.000",
    unit_price: "0.00",
    discount_amount: "0.00",
    gst_rate: "0.00",
    product_search: "",
    product_results: [],
    product_loading: false,
    product_error: null,
    selected_product: null,
    create_requirement: false,
    requirement_quantity: "1.000",
    requirement_note: "",
    is_accessory: false,
    parent_line_id: null,
    serial_number: "",
    warranty_months: 0,
    warranty_card_number: "",
    accessories_configured: false,
    is_service: false,
    hsn_sac_code: "",
  };
}

function toNumber(value: string | number | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toDecimal(value: number): string {
  return value.toFixed(2);
}

function quantity(value: number): string {
  return value.toFixed(3);
}

function normalizePhone(value: string): string {
  return value.replace(/\D/g, "").slice(0, 10);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function prefillFromSearchQuery(raw: string): { name: string; phone: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { name: "", phone: "" };
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const numericTokens = tokens.filter((token) => /\d/.test(token));
  const textTokens = tokens.filter((token) => !/\d/.test(token));
  const phone = normalizePhone(numericTokens.join(" "));
  const name = textTokens.join(" ").trim() || trimmed.replace(/\d+/g, " ").replace(/\s+/g, " ").trim();
  return { name, phone };
}

function flattenApiErrors(value: unknown, prefix = ""): string[] {
  if (typeof value === "string") {
    const cleaned = value.trim();
    return cleaned ? [prefix ? `${prefix}: ${cleaned}` : cleaned] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => flattenApiErrors(entry, prefix));
  }
  if (!value || typeof value !== "object") return [];

  const record = value as Record<string, unknown>;
  return Object.entries(record).flatMap(([key, entry]) => {
    if (key === "status") return [];
    const nextPrefix = key === "non_field_errors" ? prefix : key;
    return flattenApiErrors(entry, nextPrefix);
  });
}

function calculateLine(line: DraftLine, taxMode: "GST" | "NON_GST"): LineTotals {
  const qty = Math.max(toNumber(line.quantity), 0);
  const price = Math.max(toNumber(line.unit_price), 0);
  const gross = qty * price;
  const discount = Math.max(toNumber(line.discount_amount), 0);
  const taxable = Math.max(gross - discount, 0);
  const gstRate = taxMode === "GST" ? Math.max(toNumber(line.gst_rate), 0) : 0;
  const tax = taxable * (gstRate / 100);
  return {
    gross,
    discount,
    taxable,
    tax,
    lineTotal: taxable + tax,
  };
}

function buildLinePayload(line: DraftLine, taxMode: "GST" | "NON_GST", allLines?: DraftLine[]): DirectSaleLine {
  const totals = calculateLine(line, taxMode);
  const gstRate = taxMode === "GST" ? Math.max(toNumber(line.gst_rate), 0) : 0;
  const cgst = taxMode === "GST" ? totals.tax / 2 : 0;
  const sgst = taxMode === "GST" ? totals.tax / 2 : 0;
  const parentLineIndex =
    (line.is_accessory || line.is_service) && line.parent_line_id && allLines
      ? allLines.findIndex((candidate) => candidate.id === line.parent_line_id)
      : -1;
  return {
    product: Number(line.product_id),
    inventory_item: line.inventory_item_id ? Number(line.inventory_item_id) : null,
    inventory_lot: line.inventory_lot_id ? Number(line.inventory_lot_id) : null,
    description: line.description.trim(),
    quantity: quantity(Math.max(toNumber(line.quantity), 0)),
    unit_price: toDecimal(Math.max(toNumber(line.unit_price), 0)),
    discount_amount: toDecimal(Math.max(toNumber(line.discount_amount), 0)),
    taxable_value: toDecimal(totals.taxable),
    gst_rate: taxMode === "GST" ? toDecimal(gstRate) : null,
    cgst_amount: toDecimal(cgst),
    sgst_amount: toDecimal(sgst),
    igst_amount: "0.00",
    line_total: toDecimal(totals.lineTotal),
    hsn_sac_code: line.hsn_sac_code || "",
    serial_number: line.serial_number || "",
    warranty_months: line.warranty_months || 0,
    warranty_card_number: line.warranty_card_number || "",
    is_accessory: Boolean(line.is_accessory),
    parent_line_index: parentLineIndex >= 0 ? parentLineIndex : null,
    create_purchase_requirement: line.create_requirement,
    requirement_quantity: line.create_requirement
      ? quantity(Math.max(toNumber(line.requirement_quantity), 0))
      : null,
    requirement_note: line.requirement_note.trim(),
  };
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `direct-sale-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

type DirectSaleWorkspaceProps = {
  /** POST /admin/sales/direct-sales/ and surface stock/delivery/stock-need envelope (additive UX path). */
  orchestrationCreate?: boolean;
};

export default function DirectSaleWorkspace({ orchestrationCreate = false }: DirectSaleWorkspaceProps) {
  const { openWorkflow } = useWorkflowLauncher();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const createMode =
    orchestrationCreate ||
    (searchParams.get("mode") || "").trim().toLowerCase() === "create";
  const customerFilter = (searchParams.get("customer") || "").trim();
  const workspaceQueriesEnabled = !createMode;
  const queryClient = useQueryClient();

  const financeAccountsQuery = useQuery({
    queryKey: financeAccountKeys.collectionList(),
    queryFn: async () => {
      const payload = await listFinanceAccounts({
        is_active: "true",
        for_payment_collection: "true",
      });
      return payload.results;
    },
  });
  const complianceTaxProfileQuery = useQuery({
    queryKey: ["admin", "compliance", "tax-profile"],
    queryFn: getComplianceTaxProfile,
  });
  const activeTaxMode = complianceTaxProfileQuery.data?.snapshot?.mode || "GST_UNREGISTERED";
  const isNonGstBusiness = activeTaxMode === "GST_UNREGISTERED";

  const salesQuery = useQuery({
    queryKey: [...directSalesKeys.adminRegister(), { customer: customerFilter || null }],
    queryFn: async () => {
      const payload = await listDirectSales(customerFilter ? { customer: customerFilter } : {});
      return payload.results;
    },
    enabled: workspaceQueriesEnabled,
  });

  const requirementsQuery = useQuery({
    queryKey: inventoryKeys.requirements({ status: "OPEN", source_module: "DIRECT_SALE" }),
    queryFn: async () => {
      const payload = await listAdminInventoryRequirements({
        status: "OPEN",
        source_module: "DIRECT_SALE",
      });
      return payload.results;
    },
    enabled: workspaceQueriesEnabled,
  });

  const rows = useMemo(() => salesQuery.data ?? [], [salesQuery.data]);
  const requirements = useMemo(() => requirementsQuery.data ?? [], [requirementsQuery.data]);
  const guidanceSale = useMemo(() => {
    if (!rows.length) return null;
    const draft = rows.find((r) => r.status === "DRAFT");
    if (draft) return draft;
    const withBlockers = rows.find((r) => (r.blocking_reasons || []).length > 0);
    if (withBlockers) return withBlockers;
    return rows[0];
  }, [rows]);
  const financeAccounts = useMemo(
    () => financeAccountsQuery.data ?? [],
    [financeAccountsQuery.data],
  );

  const salesLoading = workspaceQueriesEnabled && salesQuery.isPending;
  const requirementsLoading = workspaceQueriesEnabled && requirementsQuery.isPending;

  const salesError = salesQuery.error
    ? accountingErrorMessage(salesQuery.error, "Failed to load direct-sale register list.")
    : null;
  const requirementsError = requirementsQuery.error
    ? accountingErrorMessage(requirementsQuery.error, "Failed to load inventory requirements.")
    : null;
  const financeAccountsError = financeAccountsQuery.error
    ? accountingErrorMessage(
        financeAccountsQuery.error,
        "Failed to load finance accounts for payment receipts.",
      )
    : null;

  const [submitting, setSubmitting] = useState(false);
  const [createFormError, setCreateFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [collectSaleId, setCollectSaleId] = useState<number | null>(null);
  const [postDeliverySaleTarget, setPostDeliverySaleTarget] = useState<DirectSale | null>(null);
  const [signatureModalSaleId, setSignatureModalSaleId] = useState<number | null>(null);
  const [upiQrDirectSale, setUpiQrDirectSale] = useState<DirectSale | null>(null);
  const [cancelSaleTarget, setCancelSaleTarget] = useState<DirectSale | null>(null);
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  const [eligibilityLoadingSaleId, setEligibilityLoadingSaleId] = useState<number | null>(null);
  const [returnEligibility, setReturnEligibility] = useState<DirectSaleReturnEligibility | null>(null);
  const [recheckingRequirementId, setRecheckingRequirementId] = useState<number | null>(null);
  const [customerModeError, setCustomerModeError] = useState<string | null>(null);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<CustomerRecord[]>([]);
  const [customerPartyResults, setCustomerPartyResults] = useState<PartyListRow[]>([]);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [customerSearchError, setCustomerSearchError] = useState<string | null>(null);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord | null>(null);
  // The picked customer's position across Advance EMI, rent/lease and direct
  // sales — the same breakdown as the customer pages — so the biller sees
  // what they already owe before raising another sale.
  const selectedCustomerPostureQuery = useQuery({
    queryKey: ["admin", "customer", selectedCustomer?.id, "product-posture"],
    queryFn: () =>
      apiFetch<unknown>(`/admin/customers/${selectedCustomer?.id}/product-posture/`, {
        cache: "no-store",
      }),
    enabled: Boolean(selectedCustomer?.id),
    staleTime: 30_000,
  });
  const selectedCustomerPosture = useMemo(
    () => normalizeProductPosture(selectedCustomerPostureQuery.data),
    [selectedCustomerPostureQuery.data]
  );
  const [form, setForm] = useState<FormState>({
    sale_date: todayIso(),
    customer_mode: "EXISTING",
    walkin_create_customer_profile: false,
    customer_id: "",
    customer_name_snapshot: "",
    customer_phone_snapshot: "",
    customer_snapshot_email: "",
    customer_snapshot_billing_address_line1: "",
    customer_snapshot_billing_address_line2: "",
    customer_snapshot_city: "",
    customer_snapshot_district: "",
    customer_snapshot_state: "",
    customer_snapshot_pincode: "",
    customer_gstin: "",
    customer_gst_type: "UNREGISTERED_CONSUMER",
    customer_snapshot_place_of_supply: "",
    tax_mode: "NON_GST",
    tax_calculation_mode: "NON_GST",
    finance_account: "",
    payment_method: "CASH",
    payment_reference: "",
    delivery_required: true,
    delivery_snapshot_address_line1: "",
    delivery_snapshot_address_line2: "",
    delivery_snapshot_city: "",
    delivery_snapshot_district: "",
    delivery_snapshot_state: "",
    delivery_snapshot_pincode: "",
    received_total: "0.00",
    van_number: "",
    transport_boy_name: "",
    transport_boy_phone: "",
    van_fare: "",
    transport_notes: "",
    outstanding_due_date: "",
    penalty_enabled: false,
    penalty_mode: "MANUAL_ONLY",
    penalty_rate_or_amount: "0.00",
    penalty_grace_days: "0",
    notes: "",
    terms: "",
    new_customer_name: "",
    new_customer_phone: "",
    new_customer_email: "",
  });
  const [lines, setLines] = useState<DraftLine[]>([makeLine()]);
  const [stockDrawer, setStockDrawer] = useState<{
    open: boolean;
    targetLineId: string | null;
    product: QuickOpeningStockProduct | null;
  }>({ open: false, targetLineId: null, product: null });
  const lastActiveLineRef = useRef<string | null>(null);
  const [accessoryPanel, setAccessoryPanel] = useState<{
    productId: number;
    itemId?: number;
    lineId: string;
    parentQuantity?: number;
    defaultOpenSetup?: boolean;
  } | null>(null);
  const lineSearchTimers = useRef<Record<string, number>>({});
  const customerSearchTimer = useRef<number | null>(null);
  const createAttemptKey = useRef<string | null>(null);

  usePincodeAutofill(form.customer_snapshot_pincode, (option) => {
    setForm((current) => ({
      ...current,
      customer_snapshot_city: option.city || current.customer_snapshot_city,
      customer_snapshot_district: option.district || current.customer_snapshot_district,
      customer_snapshot_state: option.state || current.customer_snapshot_state,
    }));
  });

  // Quick Barcode / QR Code Billing Scanner State
  const [quickScanCode, setQuickScanCode] = useState("");
  const [quickScanLoading, setQuickScanLoading] = useState(false);
  const [quickScanStatus, setQuickScanStatus] = useState<{
    tone: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const quickScanInputRef = useRef<HTMLInputElement>(null);
  const [customerMobileHandoverOpen, setCustomerMobileHandoverOpen] = useState(false);
  const [syncingSaleId, setSyncingSaleId] = useState<number | null>(null);
  const [stockSyncNotice, setStockSyncNotice] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);

  async function handleResyncDirectSaleStock(saleId: number) {
    setSyncingSaleId(saleId);
    setStockSyncNotice(null);
    try {
      const res = await resyncDirectSaleStock(saleId);
      setStockSyncNotice({
        tone: "success",
        message: res.message || "Stock synchronized successfully.",
      });
      void queryClient.invalidateQueries({ queryKey: directSalesKeys.all });
      void queryClient.invalidateQueries({ queryKey: inventoryKeys.all });
    } catch (err: unknown) {
      setStockSyncNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "Failed to sync stock.",
      });
    } finally {
      setSyncingSaleId(null);
    }
  }

  useEffect(() => {
    if (!createMode) return;
    resetCreateForm();
  }, [createMode]);

  useEffect(() => {
    if (!isNonGstBusiness) return;
    setForm((current) => ({
      ...current,
      tax_mode: "NON_GST",
      tax_calculation_mode: "NON_GST",
    }));
    setLines((current) =>
      current.map((line) => ({
        ...line,
        gst_rate: "0.00",
      }))
    );
  }, [isNonGstBusiness]);

  useEffect(() => {
    if (!createMode) return;
    const raw = (searchParams.get("delivery_required") || "").trim().toLowerCase();
    if (raw === "true" || raw === "1" || raw === "yes") {
      setForm((current) => ({ ...current, delivery_required: true }));
    }
  }, [createMode, searchParams]);

  useEffect(() => {
    if (createMode) return;
    const raw = searchParams.get("focus_sale");
    const saleId = raw && /^\d+$/.test(raw) ? Number(raw) : null;
    if (!saleId) return;
    const sale = rows.find((row) => row.id === saleId);
    if (!sale) return;
    const isCollectible =
      (sale.status === "INVOICED" || sale.status === "DELIVERED") &&
      String(sale.billing_invoice_status || "").toUpperCase() === "POSTED" &&
      toNumber(sale.balance_total) > 0;
    if (isCollectible) setCollectSaleId(sale.id);
  }, [createMode, rows, searchParams]);

  const stats = useMemo(() => {
    const today = todayIso();
    const draftSales = rows.filter((row) => row.status === "DRAFT").length;
    const todaySales = rows.filter((row) => row.sale_date === today).length;
    const deliveryHold = rows.filter((row) => row.delivery_required && !row.delivered_at).length;
    const pendingRequirements = requirements.filter(
      (row) => row.status === "OPEN" && toNumber(row.shortage_quantity) > 0,
    ).length;
    return { draftSales, todaySales, deliveryHold, pendingRequirements };
  }, [requirements, rows]);

  const computedLines = useMemo(
    () =>
      lines.map((line) => ({
        line,
        totals: calculateLine(line, form.tax_mode),
      })),
    [form.tax_mode, lines]
  );

  const totals = useMemo(() => {
    const rollup = computedLines.reduce(
      (acc, entry) => {
        acc.subtotal += entry.totals.gross;
        acc.discount += entry.totals.discount;
        acc.taxable += entry.totals.taxable;
        acc.tax += entry.totals.tax;
        acc.grand += entry.totals.lineTotal;
        return acc;
      },
      { subtotal: 0, discount: 0, taxable: 0, tax: 0, grand: 0 }
    );
    const received = Math.max(toNumber(form.received_total), 0);
    return {
      ...rollup,
      received,
      balance: rollup.grand - received,
    };
  }, [computedLines, form.received_total]);

  // Showroom Installment & Credit Risk Plan State (defaults to 30 days / 1 installment)
  const [tenureMonths, setTenureMonths] = useState<number>(1);
  // Multi-vendor / batch / manufacturing lot cache keyed by inventory_item_id
  const [availableLotsByItem, setAvailableLotsByItem] = useState<Record<number, AvailableLotOption[]>>({});
  const requestedLotsRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const itemIds = Array.from(
      new Set(
        lines
          .map((l) => Number(l.inventory_item_id))
          .filter((id) => Number.isFinite(id) && id > 0 && !requestedLotsRef.current.has(id)),
      ),
    );
    if (!itemIds.length) return;
    itemIds.forEach((id) => requestedLotsRef.current.add(id));
    itemIds.forEach((id) => {
      listAvailableLotsForItem(id)
        .then((lots) => {
          setAvailableLotsByItem((prev) => ({ ...prev, [id]: lots }));
        })
        .catch(() => {
          requestedLotsRef.current.delete(id);
        });
    });
  }, [lines]);
  const [collectionIntervalValue, setCollectionIntervalValue] = useState<number>(30);
  const [collectionIntervalUnit, setCollectionIntervalUnit] = useState<"DAYS" | "MONTHS">("DAYS");
  const [guarantorName, setGuarantorName] = useState("");
  const [guarantorPhone, setGuarantorPhone] = useState("");
  const [collateralType, setCollateralType] = useState<
    "AADHAAR_ELECTRICITY" | "PDC_CHEQUE" | "UPI_AUTOPAY" | "NONE"
  >("AADHAAR_ELECTRICITY");
  const [collateralReference, setCollateralReference] = useState("");
  const [installmentTermsApplied, setInstallmentTermsApplied] = useState(false);

  const downPaymentPercent = totals.grand > 0 ? (totals.received / totals.grand) * 100 : 0;
  const isCreditSale = totals.balance > 0;
  const recommendedCogsDownPayment = Math.ceil(totals.grand * 0.6); // 60% wholesale threshold
  const safeHandoverDownPayment = Math.ceil(totals.grand * 0.7);    // 70% safe handover threshold
  const safeCount = Math.max(1, Math.min(60, Number(tenureMonths || 1)));
  const monthlyEmi = isCreditSale && safeCount > 0 ? Math.round(totals.balance / safeCount) : 0;

  function addWorkspaceIntervalDate(baseIso: string, steps: number, val: number, unit: "DAYS" | "MONTHS"): string {
    const fallback = todayIso();
    const src = baseIso && /^\d{4}-\d{2}-\d{2}$/.test(baseIso) ? baseIso : fallback;
    const [y, m, d] = src.split("-").map(Number);
    if (steps <= 0) return src;
    if (unit === "MONTHS") {
      const totalMonths = (m - 1) + steps * val;
      const ty = y + Math.floor(totalMonths / 12);
      const tm = (totalMonths % 12) + 1;
      const maxD = new Date(ty, tm, 0).getDate();
      return `${ty}-${String(tm).padStart(2, "0")}-${String(Math.min(d, maxD)).padStart(2, "0")}`;
    }
    const dt = new Date(Date.UTC(y, m - 1, d + steps * val));
    return dt.toISOString().slice(0, 10);
  }

  const effectiveFirstDueDate = form.outstanding_due_date.trim()
    ? form.outstanding_due_date.trim()
    : addWorkspaceIntervalDate(form.sale_date, 1, collectionIntervalValue, collectionIntervalUnit);

  const previewSchedule = useMemo(() => {
    if (!isCreditSale) return [];
    const bal = Math.max(totals.balance, 0);
    const perPart = Math.floor((bal * 100) / safeCount) / 100;
    const out: Array<{ part: number; due_date: string; amount: number }> = [];
    let allocated = 0;
    for (let idx = 0; idx < safeCount; idx++) {
      const amt = idx === safeCount - 1 ? Number((bal - allocated).toFixed(2)) : perPart;
      allocated += amt;
      out.push({
        part: idx + 1,
        due_date: addWorkspaceIntervalDate(
          effectiveFirstDueDate,
          idx,
          Math.max(1, collectionIntervalValue),
          collectionIntervalUnit
        ),
        amount: amt,
      });
    }
    return out;
  }, [isCreditSale, totals.balance, safeCount, effectiveFirstDueDate, collectionIntervalValue, collectionIntervalUnit]);

  const generateInstallmentAgreement = () => {
    if (!isCreditSale) return "";
    const scheduleLines = previewSchedule.map((item) => {
      const dateStr = new Date(`${item.due_date}T00:00:00`).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
      return `• Part ${item.part}/${safeCount}: ₹${item.amount.toLocaleString("en-IN")} (Due: ${dateStr})`;
    });
    const intervalDesc =
      collectionIntervalUnit === "MONTHS"
        ? `every ${collectionIntervalValue} month(s)`
        : `every ${collectionIntervalValue} day(s)`;

    const refSuffix = collateralReference.trim() ? ` [Ref: ${collateralReference.trim()}]` : "";
    const collateralLabel =
      (collateralType === "AADHAAR_ELECTRICITY"
        ? "Aadhaar Card + Residence Electricity Bill (Home Verified)"
        : collateralType === "PDC_CHEQUE"
        ? "Post-Dated Cheques (PDC) Deposited"
        : collateralType === "UPI_AUTOPAY"
        ? "UPI Auto-pay / e-Mandate Configured"
        : "Unsecured / Trust Walk-in") + refSuffix;

    const guarantorStr = guarantorName.trim()
      ? `Guarantor: ${guarantorName.trim()}${guarantorPhone.trim() ? ` (${guarantorPhone.trim()})` : ""}`
      : "Guarantor: On file";

    return [
      `[SHOWROOM INSTALLMENT / CREDIT SALE AGREEMENT]`,
      `Total Invoice Amount: ₹${totals.grand.toLocaleString("en-IN")}`,
      `Upfront Down Payment Received: ₹${totals.received.toLocaleString("en-IN")} (${downPaymentPercent.toFixed(0)}%)`,
      `Outstanding Balance: ₹${totals.balance.toLocaleString("en-IN")} payable in ${safeCount} installment(s) (${intervalDesc}):`,
      ...scheduleLines,
      guarantorStr,
      `Security/KYC: ${collateralLabel}`,
      `LEGAL TITLE RETENTION: Ownership of the goods remains with Subidha Furniture until full payment is settled. In case of default past scheduled due date, store reserves right to assess late-payment penalty and repossession.`,
    ].join("\n");
  };

  const applyInstallmentTerms = () => {
    const agreement = generateInstallmentAgreement();
    if (!agreement) return;
    setForm((current) => ({
      ...current,
      terms: agreement,
      notes: current.notes ? `${current.notes.trim()}\n\n${agreement}` : agreement,
    }));
    setInstallmentTermsApplied(true);
  };
  const selectedFinanceAccount = useMemo(
    () => financeAccounts.find((account) => String(account.id) === form.finance_account) ?? null,
    [financeAccounts, form.finance_account],
  );
  const isOnlineSelected = isOnlinePaymentMethod(form.payment_method, selectedFinanceAccount?.kind);
  const submitBlockedByFinance = totals.received > 0 && !form.finance_account;
  const submitBlockedByExistingCustomer =
    form.customer_mode === "EXISTING" && (!form.customer_id || Number(form.customer_id) <= 0 || !selectedCustomer?.id);
  const submitBlocked = submitBlockedByFinance || submitBlockedByExistingCustomer;

  const columns: EnterpriseColumnDef<DirectSale>[] = [
    {
      key: "sale_no",
      header: "Sale",
      render: (row) => row.sale_no || `Draft ${row.id}`,
    },
    {
      key: "sale_date",
      header: "Date",
      render: (row) => accountingDate(row.sale_date),
    },
    {
      key: "customer_name_snapshot",
      header: "Customer",
      render: (row) => (
        <CustomerIntelligenceTrigger
          customerId={row.customer ?? null}
          customerName={row.customer_name_snapshot || row.customer_name || "Walk-in"}
          scope="admin"
        />
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => row.status,
    },
    {
      key: "grand_total",
      header: "Amount",
      render: (row) => accountingMoney(row.grand_total),
    },
    {
      key: "outstanding_due_date",
      header: "Schedule Due / Penalty",
      render: (row) => {
        const balance = Number(row.balance_total || 0);
        const penDue = Number(row.penalty_summary?.penalty_totals?.outstanding_total || 0);
        const plan = row.penalty_summary?.collection_plan;
        if (balance <= 0 && penDue <= 0) return <span className="text-xs text-muted-foreground">Settled</span>;
        return (
          <div className="space-y-0.5 text-xs">
            <div className="font-medium text-foreground">
              {row.outstanding_due_date ? accountingDate(row.outstanding_due_date) : "Unset"}
            </div>
            {plan && (plan.total_installments || 0) > 1 ? (
              <div className="text-[11px] font-semibold text-indigo-700">
                Part {plan.next_installment_no || plan.paid_installments_count}/
                {plan.total_installments} · {plan.interval_value}{" "}
                {plan.interval_unit === "MONTHS" ? "Mo" : "d"}
              </div>
            ) : null}
            {penDue > 0 ? (
              <div className="font-semibold text-red-700">+Penalty {accountingMoney(String(penDue))}</div>
            ) : null}
          </div>
        );
      },
    },
    {
      key: "delivery_required",
      header: "Delivery",
      render: (row) =>
        row.delivery_display ||
        (row.delivery_required
          ? row.delivered_at
            ? "Delivered"
            : "Hold"
          : "Counter sale"),
    },
    {
      key: "billing_invoice_no",
      header: "Invoice",
      render: (row) =>
        row.billing_invoice_id ? (
          <div className="flex flex-col gap-1">
            <Link
              href={buildAdminBillingDocumentRoute(row.billing_invoice_id)}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              {row.billing_invoice_no || `Invoice ${row.billing_invoice_id}`}
            </Link>
            <div className="flex items-center gap-2">
              <Link
                href={buildAdminDirectSalePrintRoute(row.id)}
                className="text-xs font-semibold text-muted-foreground underline-offset-4 hover:text-primary hover:underline"
              >
                Invoice PDF
              </Link>
              <button
                type="button"
                onClick={() => setSignatureModalSaleId(row.id)}
                className={`text-[11px] underline-offset-4 hover:underline ${
                  row.authorized_signature || row.customer_signature
                    ? "text-emerald-700 font-bold"
                    : "text-amber-700 font-medium"
                }`}
                title={
                  row.authorized_signature || row.customer_signature
                    ? "Digitally signed — click to view or re-sign"
                    : "Unsigned — click to sign via phone QR or counter"
                }
              >
                {row.authorized_signature || row.customer_signature ? "✓ Signed" : "✍️ Sign"}
              </button>
            </div>
          </div>
        ) : (
          "Draft"
        ),
    },
    {
      key: "received_total",
      header: "Received",
      render: (row) => (
        <div>
          <div>{accountingMoney(row.received_total)}</div>
          {row.payment_reference_display ? (
            <div className="font-mono text-[11px] text-muted-foreground">
              {row.payment_method_display ? `${row.payment_method_display} · ` : ""}
              {row.payment_reference_display}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: "balance_total",
      header: "Balance",
      render: (row) => {
        const bal = toNumber(row.balance_total);
        if (bal > 0) {
          return (
            <button
              type="button"
              onClick={() => setUpiQrDirectSale(row)}
              className="group flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-300 hover:underline cursor-pointer"
              title="Click to send balance payment QR to customer"
            >
              <span>{accountingMoney(row.balance_total)}</span>
              <QrCode className="h-3.5 w-3.5 text-amber-700 opacity-60 group-hover:opacity-100" />
            </button>
          );
        }
        return accountingMoney(row.balance_total);
      },
    },
    {
      key: "receipt_status",
      header: "Receipt Status",
      render: (row) => row.receipt_status || "NONE",
    },
    {
      key: "id",
      header: "Action",
      render: (row) => {
        const rowFlags = row as DirectSale & { is_archived?: boolean; is_history_only?: boolean };
        const nextActions = row.next_actions || [];
        const isFinalize = nextActions.includes("FINALIZE_INVOICE") || nextActions.includes("POST_INVOICE");
        const isCollect = nextActions.includes("COLLECT_DIRECT_SALE_BALANCE");
        const isStockBlocked = nextActions.includes("RESOLVE_STOCK_REQUIREMENT") || nextActions.includes("OPEN_PURCHASE_NEED");
        const isSchedule = nextActions.includes("SCHEDULE_DELIVERY");
        const balance = toNumber(row.balance_total);
        const isDraft = row.status === "DRAFT" || !row.billing_invoice_id;
        const invoiceStatus = String(row.billing_invoice_status || "").toUpperCase();
        const isCollectible =
          (row.status === "INVOICED" || row.status === "DELIVERED") &&
          invoiceStatus === "POSTED" &&
          balance > 0;
        const isDelivered =
          Boolean(row.delivered_at) ||
          row.status === "DELIVERED" ||
          row.operational_state === "DELIVERED_COMPLETE" ||
          row.delivery_status === "DELIVERED" ||
          row.delivery_status === "COUNTER_SALE_COMPLETE";
        const isReturnedOrCancelled =
          Boolean(rowFlags.is_archived) ||
          Boolean(rowFlags.is_history_only) ||
          ["CANCELLED", "CANCELLED_PRE_INVOICE", "CANCELLED_AFTER_DELIVERY", "REVERSED_POST_INVOICE", "RETURNED", "ARCHIVED", "EXCHANGED_CLOSED"].includes(
            String(row.status || "").toUpperCase()
          );
        const eligibilityButton = (
          <button
            type="button"
            disabled={eligibilityLoadingSaleId === row.id}
            onClick={async () => {
              setEligibilityLoadingSaleId(row.id);
              try {
                const payload = await getAdminDirectSaleReturnEligibility(row.id);
                setReturnEligibility(payload);
                setNotice(
                  `Return eligibility for ${row.sale_no || `#${row.id}`}: ${payload.allowed_actions.join(", ") || "view only"}. Receipt ${payload.active_receipt_total} active / ${payload.void_receipt_total} void. Outstanding ${payload.outstanding_balance}.`
                );
              } catch (err) {
                setCreateFormError(accountingErrorMessage(err, "Return eligibility failed to load."));
              } finally {
                setEligibilityLoadingSaleId(null);
              }
            }}
            className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
          >
            View Return Eligibility
          </button>
        );
        const postDeliveryAddonButton = row.can_add_post_delivery_item ? (
          <button
            type="button"
            onClick={() => setPostDeliverySaleTarget(row)}
            title="Add forgotten item / Commercial ply after finalization or delivery"
            className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-amber-500/40 bg-amber-50 px-3 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 dark:bg-amber-950/30 dark:text-amber-300"
          >
            <PackagePlus className="h-3.5 w-3.5" />
            <span>Add Item / Ply</span>
          </button>
        ) : null;
        if (isReturnedOrCancelled) {
          return (
            <div className="flex flex-wrap gap-2">
              {eligibilityButton}
              {row.billing_invoice_id ? (
                <Link
                  href={buildAdminBillingDocumentRoute(row.billing_invoice_id)}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition hover:bg-muted"
                >
                  View Documents
                </Link>
              ) : null}
              <Link
                href={`/admin/billing/reversals?direct_sale=${row.id}`}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition hover:bg-muted"
              >
                View Reversal Case
              </Link>
            </div>
          );
        }
        if (isDelivered) {
          return (
            <div className="flex flex-wrap gap-2">
              {postDeliveryAddonButton}
              {isCollectible ? (
                <Link
                  href={`${ROUTES.admin.financeCollect}?workflow=direct-sale&sale_id=${row.id}`}
                  className="inline-flex h-9 items-center justify-center rounded-lg bg-amber-800 px-3 text-xs font-semibold text-white transition hover:bg-amber-900"
                >
                  Collect Balance
                </Link>
              ) : null}
              <Link
                href={`${ROUTES.admin.billingReversals}?direct_sale=${row.id}`}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition hover:bg-muted"
              >
                Return Product
              </Link>
              <Link
                href={`${ROUTES.admin.billingReversals}?exchange_sale=${row.id}`}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition hover:bg-muted"
              >
                Exchange Product
              </Link>
              {eligibilityButton}
              <button
                type="button"
                onClick={() => handleResyncDirectSaleStock(row.id)}
                disabled={syncingSaleId === row.id}
                title="Sync/deduct variant-mapped bundled accessories (e.g. Commercial Plyboard) into stock ledger"
                className="inline-flex h-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-50 px-3 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:bg-emerald-950/30 dark:text-emerald-300"
              >
                {syncingSaleId === row.id ? "Syncing…" : "Sync Stock"}
              </button>
            </div>
          );
        }
        if (isCollect || isCollectible) {
          return (
            <div className="flex flex-wrap gap-2">
              {postDeliveryAddonButton}
              <Link
                href={`${ROUTES.admin.financeCollect}?workflow=direct-sale&sale_id=${row.id}`}
                className="inline-flex h-9 items-center justify-center rounded-lg bg-amber-800 px-3 text-xs font-semibold text-white transition hover:bg-amber-900"
              >
                Collect Direct-Sale Balance
              </Link>
              <button
                type="button"
                onClick={() => setUpiQrDirectSale(row)}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-50 px-3 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 transition dark:bg-indigo-950/30 dark:text-indigo-300 cursor-pointer"
                title="Send dynamic UPI payment QR with pre-filled balance to customer"
              >
                <QrCode className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>QR Pay</span>
              </button>
              <button
                type="button"
                onClick={() => setCancelSaleTarget(row)}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-destructive bg-background px-3 text-xs font-semibold text-destructive transition hover:bg-destructive/10"
              >
                Post-Invoice Cancel/Reversal
              </button>
              {eligibilityButton}
            </div>
          );
        }
        if (isFinalize || isDraft) {
          return (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const finalized = await adminFinalizeDirectSaleInvoice(row.id);
                    setNotice(`Direct sale ${row.sale_no || `#${row.id}`} finalized and posted.`);
                    await Promise.all([
                      salesQuery.refetch(),
                      requirementsQuery.refetch(),
                      queryClient.invalidateQueries({ queryKey: ["inventory", "stock-summary"], exact: false }),
                      queryClient.invalidateQueries({ queryKey: ["deliveries"], exact: false }),
                    ]);
                    if (
                      finalized?.direct_sale?.status === "INVOICED" &&
                      String(finalized?.direct_sale?.billing_invoice_status || "").toUpperCase() === "POSTED" &&
                      toNumber(finalized?.direct_sale?.balance_total) > 0
                    ) {
                      setCollectSaleId(finalized.direct_sale.id);
                    }
                  } catch (err) {
                    if (err instanceof ApiError) {
                      const body = (err.body || {}) as Record<string, unknown>;
                      const detail =
                        typeof body.detail === "string" ? body.detail.trim() : "";
                      const reasons = Array.isArray(body.blocking_reasons)
                        ? (body.blocking_reasons as unknown[]).filter((r) => typeof r === "string")
                        : [];
                      const actions = Array.isArray(body.next_actions)
                        ? (body.next_actions as unknown[]).filter((r) => typeof r === "string")
                        : [];
                      const parts = [
                        detail || "Direct-sale invoice finalization failed.",
                        reasons.length ? `Blocking: ${reasons.join(" | ")}` : null,
                        actions.length ? `Next actions: ${actions.join(", ")}` : null,
                      ].filter(Boolean);
                      setCreateFormError(parts.join("\n"));
                      return;
                    }
                    setCreateFormError(
                      accountingErrorMessage(err, "Direct-sale invoice finalization failed.")
                    );
                  }
                }}
                className="inline-flex h-9 items-center justify-center rounded-lg bg-orange-700 px-3 text-xs font-semibold text-white transition hover:bg-orange-800"
              >
                Finalize/Post invoice
              </button>
              <button
                type="button"
                onClick={() => setCancelSaleTarget(row)}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-destructive bg-background px-3 text-xs font-semibold text-destructive transition hover:bg-destructive/10"
              >
                Cancel Sale
              </button>
            </div>
          );
        }
        if (isStockBlocked) {
          return (
            <Link
              href={ROUTES.admin.inventoryStockNeeds}
              className="inline-flex h-9 items-center justify-center rounded-lg bg-amber-700 px-3 text-xs font-semibold text-white transition hover:bg-amber-800"
            >
              Resolve stock requirement
            </Link>
          );
        }
        if (isSchedule) {
          const deliveryCaseId = row.delivery_request_id ?? null;
          const isManageState =
            row.operational_state === "PAID_READY_FOR_DELIVERY" ||
            row.delivery_status === "READY_FOR_DELIVERY";
          const label = row.delivered_at
            ? "View Delivery"
            : isManageState
              ? "Manage Delivery"
              : "Schedule Delivery";
          const href = deliveryCaseId
            ? `/admin/deliveries/direct-sale-cases/${deliveryCaseId}`
            : `${ROUTES.admin.deliveries}?source_type=DIRECT_SALE&focus_sale=${row.id}`;
          return (
            <div className="flex flex-wrap gap-2">
              {postDeliveryAddonButton}
              <Link
                href={href}
                className="inline-flex h-9 items-center justify-center rounded-lg bg-emerald-700 px-3 text-xs font-semibold text-white transition hover:bg-emerald-800"
              >
                {label}
              </Link>
            </div>
          );
        }
        return (
          <div className="flex flex-wrap gap-2">
            {postDeliveryAddonButton}
            <Link
              href={`${ROUTES.admin.billingReceipts}?direct_sale=${row.id}`}
              className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground transition hover:bg-muted"
            >
              View receipts
            </Link>
          </div>
        );
      },
    },
  ];

  function resetCreateForm() {
    setSelectedCustomer(null);
    setCustomerQuery("");
    setCustomerResults([]);
    setCustomerPartyResults([]);
    setForm({
      sale_date: todayIso(),
      customer_mode: "EXISTING",
      walkin_create_customer_profile: false,
      customer_id: "",
      customer_name_snapshot: "",
      customer_phone_snapshot: "",
      customer_snapshot_email: "",
      customer_snapshot_billing_address_line1: "",
      customer_snapshot_billing_address_line2: "",
      customer_snapshot_city: "",
      customer_snapshot_district: "",
      customer_snapshot_state: "",
      customer_snapshot_pincode: "",
      customer_gstin: "",
      customer_gst_type: "UNREGISTERED_CONSUMER",
      customer_snapshot_place_of_supply: "",
      tax_mode: "NON_GST",
      tax_calculation_mode: "NON_GST",
      finance_account: "",
      payment_method: "CASH",
      payment_reference: "",
      delivery_required: true,
      delivery_snapshot_address_line1: "",
      delivery_snapshot_address_line2: "",
      delivery_snapshot_city: "",
      delivery_snapshot_district: "",
      delivery_snapshot_state: "",
      delivery_snapshot_pincode: "",
      received_total: "0.00",
      van_number: "",
      transport_boy_name: "",
      transport_boy_phone: "",
      van_fare: "",
      transport_notes: "",
      outstanding_due_date: "",
      penalty_enabled: false,
      penalty_mode: "MANUAL_ONLY",
      penalty_rate_or_amount: "0.00",
      penalty_grace_days: "0",
      notes: "",
      terms: "",
      new_customer_name: "",
      new_customer_phone: "",
      new_customer_email: "",
    });
    setTenureMonths(1);
    setCollectionIntervalValue(30);
    setCollectionIntervalUnit("DAYS");
    setLines([makeLine()]);
    setValidationErrors([]);
    setCustomerModeError(null);
    setCustomerSearchError(null);
    createAttemptKey.current = null;
  }

  const updateLine = useCallback((lineId: string, patch: Partial<DraftLine>) => {
    setLines((current) =>
      current.map((line) => (line.id === lineId ? { ...line, ...patch } : line))
    );
    setNotice(null);
  }, []);

  function handleCustomerSearch(value: string) {
    const parsed = extractCustomerQuery(value);
    const cleanSearch = parsed.phone || parsed.customer_code || parsed.text;
    setCustomerQuery(cleanSearch);
    setCustomerSearchError(null);
    setValidationErrors([]);
    setCustomerModeError(null);
    setCustomerPartyResults([]);
    if (selectedCustomer) {
      setSelectedCustomer(null);
      setForm((current) => ({ ...current, customer_id: "" }));
    }
    if (customerSearchTimer.current) {
      window.clearTimeout(customerSearchTimer.current);
    }
    const trimmed = cleanSearch.trim();
    if (trimmed.length < 2) {
      setCustomerResults([]);
      setCustomerPartyResults([]);
      setCustomerLoading(false);
      return;
    }
    setCustomerLoading(true);
    customerSearchTimer.current = window.setTimeout(async () => {
      try {
        const customerMatches = await searchCustomers(trimmed);
        setCustomerResults(customerMatches);
        if (!customerMatches.length) {
          const partyPayload = await listCrmParties({ q: trimmed });
          setCustomerPartyResults(partyPayload.results || []);
        } else {
          setCustomerPartyResults([]);
        }
      } catch (err) {
        setCustomerResults([]);
        setCustomerPartyResults([]);
        setCustomerSearchError(accountingErrorMessage(err, "Customer search failed."));
      } finally {
        setCustomerLoading(false);
      }
    }, 250);
  }

  function applySearchPrefill(targetMode: FormState["customer_mode"]) {
    const snapshot = prefillFromSearchQuery(customerQuery);
    setForm((current) => ({
      ...current,
      customer_mode: targetMode,
      customer_id: "",
      walkin_create_customer_profile:
        targetMode === "WALK_IN" ? current.walkin_create_customer_profile : false,
      customer_name_snapshot: current.customer_name_snapshot || snapshot.name,
      customer_phone_snapshot: current.customer_phone_snapshot || snapshot.phone,
      new_customer_name:
        targetMode === "NEW" ? current.new_customer_name || snapshot.name : current.new_customer_name,
      new_customer_phone:
        targetMode === "NEW" ? current.new_customer_phone || snapshot.phone : current.new_customer_phone,
    }));
    setSelectedCustomer(null);
    setCustomerResults([]);
    setCustomerPartyResults([]);
    setCustomerModeError(null);
    setValidationErrors([]);
  }

  function selectCustomer(customer: CustomerRecord) {
    setSelectedCustomer(customer);
    setCustomerQuery(`${customer.name} ${customer.phone}`.trim());
    setCustomerResults([]);
    setCustomerPartyResults([]);
    setCustomerModeError(null);
    setForm((current) => ({
      ...current,
      customer_mode: "EXISTING",
      customer_id: String(customer.id),
      customer_name_snapshot: customer.name || current.customer_name_snapshot,
      customer_phone_snapshot: customer.phone || current.customer_phone_snapshot,
      customer_snapshot_email: customer.email || current.customer_snapshot_email,
      customer_snapshot_billing_address_line1: customer.address || current.customer_snapshot_billing_address_line1,
      customer_snapshot_city: customer.city || current.customer_snapshot_city,
      customer_gstin: customer.gstin || current.customer_gstin,
      customer_snapshot_place_of_supply: current.customer_snapshot_place_of_supply,
    }));
  }

  function extractProductCodeOrSku(raw: string): string {
    const trimmed = (raw || "").trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("/products/")) {
      try {
        const dummyBase = "https://subidhafurnitureasansol.com";
        const url = new URL(trimmed.startsWith("http") ? trimmed : `${dummyBase}${trimmed}`);
        const skuParam = url.searchParams.get("sku");
        if (skuParam && skuParam.trim()) {
          return decodeURIComponent(skuParam.trim());
        }
        const match = url.pathname.match(/\/products\/([^/?#]+)/);
        if (match && match[1]) {
          return decodeURIComponent(match[1].trim());
        }
      } catch {
        const skuMatch = trimmed.match(/[?&]sku=([^&#]+)/);
        if (skuMatch && skuMatch[1]) return decodeURIComponent(skuMatch[1].trim());
        const pathMatch = trimmed.match(/\/products\/([^/?#]+)/);
        if (pathMatch && pathMatch[1]) return decodeURIComponent(pathMatch[1].trim());
      }
    }
    return trimmed;
  }

  function playScanBeep(success = true) {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = "sine";
      if (success) {
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.12);
        osc.start();
        osc.stop(ctx.currentTime + 0.12);
      } else {
        osc.frequency.setValueAtTime(220, ctx.currentTime);
        gain.gain.setValueAtTime(0.18, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.25);
        osc.start();
        osc.stop(ctx.currentTime + 0.25);
      }
    } catch {
      // Audio autoplay may be blocked
    }
  }

  function handleProductSearch(lineId: string, value: string) {
    const cleanSearch = extractProductCodeOrSku(value);
    updateLine(lineId, {
      product_search: value,
      product_error: null,
      product_loading: cleanSearch.length >= 2,
    });
    if (lineSearchTimers.current[lineId]) {
      window.clearTimeout(lineSearchTimers.current[lineId]);
    }
    if (cleanSearch.length < 2) {
      updateLine(lineId, { product_results: [], product_loading: false });
      return;
    }
    lineSearchTimers.current[lineId] = window.setTimeout(async () => {
      try {
        const payload = await searchBillingProducts({
          q: cleanSearch,
          page: 1,
          page_size: 20,
          include_inventory: true,
          direct_sale_enabled: true,
        });
        updateLine(lineId, {
          product_results: (payload.results ?? []).filter(
            (r) => (r.stock_item_type ?? "FINISHED_GOOD") !== "RAW_MATERIAL"
          ),
          product_loading: false,
          product_error: null,
        });
      } catch (err) {
        updateLine(lineId, {
          product_results: [],
          product_loading: false,
          product_error: accountingErrorMessage(err, "Product search failed."),
        });
      }
    }, 250);
  }

  const [refillBusyLineId, setRefillBusyLineId] = useState<string | null>(null);
  const [refillMsgByLine, setRefillMsgByLine] = useState<Record<string, string>>({});

  async function handleRequestLineRefill(line: DraftLine) {
    const prod = line.selected_product;
    if (!prod) return;
    setRefillBusyLineId(line.id);
    try {
      const reqQty = Math.max(
        1,
        Number(line.requirement_quantity || prod.inventory_status?.recommended_refill_qty || line.quantity || 1)
      );
      const res = await requestSelectionStockRefill({
        product_id: prod.id,
        channel: "DIRECT_SALE",
        requested_quantity: reqQty.toFixed(3),
        customer_id: selectedCustomer?.id ?? null,
        note: `Direct Sale inline refill request for ${prod.name}.`,
      });
      setRefillMsgByLine((prev) => ({
        ...prev,
        [line.id]: res.message || "Refill request sent to Admin.",
      }));
    } catch (err) {
      setRefillMsgByLine((prev) => ({
        ...prev,
        [line.id]: err instanceof Error ? err.message : "Failed to send refill request.",
      }));
    } finally {
      setRefillBusyLineId(null);
    }
  }

  const linesRef = useRef(lines);
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);

  const selectProduct = useCallback((lineId: string, product: BillingProductSearchRow) => {
    const basePrice = product.base_price || product.sale_price || "0.00";
    // Auto-calculate stock requirement: if out-of-stock or insufficient, flag it immediately
    const available = Number(product.inventory_status?.available ?? product.current_stock_qty ?? 0);
    const needsRequirement = available <= 0 || product.inventory_status?.requires_purchase;
    const shortage = needsRequirement ? "1.000" : "0.000";
    updateLine(lineId, {
      product_id: String(product.id),
      inventory_item_id: product.inventory_item_id ? String(product.inventory_item_id) : "",
      description: product.name,
      unit_price: Number(basePrice || 0).toFixed(2),
      product_search: `${product.product_code || product.sku || product.id} - ${product.name}`,
      product_results: [],
      product_loading: false,
      selected_product: product,
      create_requirement: Boolean(needsRequirement),
      requirement_quantity: needsRequirement ? shortage : "1.000",
      requirement_note: needsRequirement ? "Auto-flagged: stock insufficient at time of sale" : "",
    });
    const currentLine = linesRef.current.find((l) => l.id === lineId);
    const parentQty = Math.max(1, Number(currentLine?.quantity || 1));
    // Open accessory panel whenever this product has related accessories/services or is a finished good
    if ((product.accessories && product.accessories.length > 0) || product.stock_item_type === "FINISHED_GOOD") {
      setAccessoryPanel({
        productId: product.id,
        itemId: product.inventory_item_id || undefined,
        lineId,
        parentQuantity: parentQty,
      });
    }
  }, [updateLine]);

  const handleStockPosted = useCallback(async (result: StockPostedResult) => {
    // 1. Update matching lines in memory immediately so UI reflects in real-time
    setLines((prevLines) =>
      prevLines.map((l) => {
        const matchesProduct = l.selected_product?.id === result.productId;
        if (!matchesProduct) return l;

        const updatedQty = Number(result.newAvailableQty);
        const lineQty = toNumber(l.quantity);
        const fulfilled = updatedQty >= lineQty;
        return {
          ...l,
          inventory_item_id: String(result.inventoryItemId),
          create_requirement: !fulfilled,
          requirement_quantity: !fulfilled ? quantity(lineQty - updatedQty) : "0.000",
          selected_product: {
            ...l.selected_product!,
            current_stock_qty: String(result.newAvailableQty),
            inventory_status: {
              ...l.selected_product!.inventory_status,
              on_hand: String(result.newAvailableQty),
              available: String(result.newAvailableQty),
              is_in_stock: result.newAvailableQty > 0,
              requires_purchase: !fulfilled,
            },
          },
        };
      })
    );

    // 2. Fetch fresh billing product details from server to ensure complete sync
    try {
      const searchRes = await searchBillingProducts({
        q: String(result.productId),
        include_inventory: true,
        direct_sale_enabled: true,
      });
      const freshProd = searchRes.results.find((p) => p.id === result.productId);
      if (freshProd) {
        setLines((prevLines) =>
          prevLines.map((l) => {
            if (l.selected_product?.id === result.productId) {
              const lineQty = toNumber(l.quantity);
              const avail = Number(freshProd.inventory_status?.available ?? freshProd.current_stock_qty ?? 0);
              const fulfilled = avail >= lineQty;
              return {
                ...l,
                inventory_item_id: freshProd.inventory_item_id ? String(freshProd.inventory_item_id) : l.inventory_item_id,
                create_requirement: !fulfilled,
                requirement_quantity: !fulfilled ? quantity(lineQty - avail) : "0.000",
                selected_product: freshProd,
              };
            }
            if (stockDrawer.targetLineId === l.id && !l.selected_product) {
              selectProduct(l.id, freshProd);
            }
            return l;
          })
        );
      }
    } catch {
      // In-memory update is already applied
    }
  }, [selectProduct, stockDrawer.targetLineId]);

  useEffect(() => {
    async function handlePimProductSaved(event: Event) {
      const customEvent = event as CustomEvent;
      const saved = customEvent.detail;
      if (!saved || !saved.id) return;

      try {
        const searchRes = await searchBillingProducts({
          q: saved.product_code || String(saved.id),
          include_inventory: true,
          direct_sale_enabled: true,
        });
        const match = searchRes.results.find((p) => p.id === saved.id) || searchRes.results[0];
        if (match) {
          const targetLineId = lastActiveLineRef.current || linesRef.current[0]?.id;
          if (targetLineId) {
            selectProduct(targetLineId, match);
          }
        }
      } catch {
        // Ignored
      }
    }

    window.addEventListener("pim-product-saved", handlePimProductSaved);
    return () => window.removeEventListener("pim-product-saved", handlePimProductSaved);
  }, [selectProduct]);

  useEffect(() => {
    function handleGlobalStockPosted(event: Event) {
      const customEvent = event as CustomEvent;
      const detail = customEvent.detail as StockPostedResult;
      if (detail && detail.productId) {
        void handleStockPosted(detail);
      }
    }

    window.addEventListener("opening-stock-posted", handleGlobalStockPosted);
    return () => window.removeEventListener("opening-stock-posted", handleGlobalStockPosted);
  }, [handleStockPosted]);

  async function handleQuickScanSubmit(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const raw = quickScanCode.trim();
    if (!raw) return;

    const cleanCode = extractProductCodeOrSku(raw);
    if (!cleanCode) return;

    setQuickScanLoading(true);
    setQuickScanStatus(null);

    try {
      const payload = await searchBillingProducts({
        q: cleanCode,
        page: 1,
        page_size: 10,
        include_inventory: true,
        direct_sale_enabled: true,
      });

      if (!payload.results || payload.results.length === 0) {
        playScanBeep(false);
        setQuickScanStatus({
          tone: "error",
          message: `No product found matching "${cleanCode}". Please verify the code or barcode.`,
        });
        setQuickScanLoading(false);
        return;
      }

      // Pick exact match or first result
      const matched =
        payload.results.find(
          (p) =>
            p.product_code?.toLowerCase() === cleanCode.toLowerCase() ||
            p.sku?.toLowerCase() === cleanCode.toLowerCase()
        ) || payload.results[0];

      // Check if product is already in bill lines
      const existingLineIndex = lines.findIndex(
        (l) => l.product_id === String(matched.id) || l.selected_product?.id === matched.id
      );

      if (existingLineIndex >= 0) {
        const targetLine = lines[existingLineIndex];
        const currentQty = Number(targetLine.quantity || "1");
        const nextQty = (currentQty + 1).toFixed(0);
        updateLine(targetLine.id, { quantity: nextQty });
        playScanBeep(true);
        setQuickScanStatus({
          tone: "success",
          message: `✓ Updated quantity: ${matched.name} (${matched.product_code || matched.sku || ""}) → ${nextQty} PCS`,
        });
      } else {
        const firstLineEmpty = lines.length === 1 && !lines[0].selected_product && !lines[0].description;
        let lineIdToPopulate: string;

        if (firstLineEmpty) {
          lineIdToPopulate = lines[0].id;
        } else {
          const newLine = makeLine();
          setLines((prev) => [...prev, newLine]);
          lineIdToPopulate = newLine.id;
        }

        selectProduct(lineIdToPopulate, matched);
        playScanBeep(true);
        setQuickScanStatus({
          tone: "success",
          message: `✓ Added to bill: ${matched.name} (${matched.product_code || matched.sku || ""}) — ₹${matched.base_price || matched.sale_price}`,
        });
      }

      setQuickScanCode("");
      if (quickScanInputRef.current) {
        quickScanInputRef.current.focus();
      }
    } catch (err) {
      playScanBeep(false);
      setQuickScanStatus({
        tone: "error",
        message: accountingErrorMessage(err, "Quick scan search failed."),
      });
    } finally {
      setQuickScanLoading(false);
    }
  }

  function handleAccessoryConfirm(result: AccessorySelectionResult) {
    if (!accessoryPanel) return;
    const parentLineId = accessoryPanel.lineId;
    setAccessoryPanel(null);

    const newAccLines: DraftLine[] = result.accessories.map((acc) => ({
      ...makeLine(),
      product_id: String(acc.productId),
      inventory_item_id: String(acc.inventoryItemId || ""),
      description: acc.variantLabel && acc.variantLabel !== acc.productName
        ? `${acc.productName} (${acc.variantLabel})`
        : acc.productName,
      quantity: quantity(Math.max(0.001, Number(acc.quantity || 1))),
      unit_price: acc.chargeMode === "CHARGEABLE" ? Number(acc.salePrice || 0).toFixed(2) : "0.00",
      product_search: `${acc.sku || acc.productCode} - ${acc.productName}`,
      product_loading: false,
      product_results: [],
      product_error: null,
      selected_product: {
        id: acc.productId,
        name: acc.productName,
        product_code: acc.productCode,
        sku: acc.sku,
        base_price: acc.salePrice || "0.00",
        sale_price: acc.salePrice || "0.00",
        is_active: true,
        stock_item_type: "ACCESSORY",
        unit_of_measure: acc.unitOfMeasure || "PCS",
        inventory_item_id: acc.inventoryItemId,
        inventory_ready: true,
        inventory_status: {
          is_in_stock: true,
          available: "10.000",
          on_hand: "10.000",
          reserved: "0.000",
          incoming: "0.000",
          requires_purchase: false,
        },
      },
      is_accessory: true,
      parent_line_id: parentLineId,
      serial_number: acc.serialNumber || "",
      warranty_months: acc.warrantyMonths || 0,
      warranty_card_number: acc.warrantyCardNumber || "",
      create_requirement: false,
      requirement_quantity: "1.000",
      requirement_note: "",
    }));

    const newSvcLines: DraftLine[] = result.services
      .filter((svc) => Boolean(svc.serviceProductId))
      .map((svc) => ({
        ...makeLine(),
        product_id: String(svc.serviceProductId),
        description: svc.serviceName,
        unit_price: svc.chargeMode === "CHARGEABLE" ? Number(svc.salePrice || 0).toFixed(2) : "0.00",
        gst_rate: form.tax_mode === "GST" ? (svc.taxRatePercent || "0.00") : "0.00",
        hsn_sac_code: svc.hsnSacCode || "",
        product_search: `${svc.serviceCode} - ${svc.serviceName}`,
        product_loading: false,
        product_results: [],
        product_error: null,
        selected_product: null,
        is_accessory: false,
        is_service: true,
        parent_line_id: parentLineId,
        create_requirement: false,
        requirement_quantity: "1.000",
      }));

    if (result.services.some((svc) => !svc.serviceProductId)) {
      setCreateFormError("One or more selected services could not resolve a billing service product. Re-open Variants & Accessories and retry.");
    }

    setLines((prev) => {
      const cleaned = prev
        .filter((l) => l.parent_line_id !== parentLineId)
        .map((l) => (l.id === parentLineId ? { ...l, accessories_configured: true } : l));
      const parentIdx = cleaned.findIndex((l) => l.id === parentLineId);
      const insertAt = parentIdx >= 0 ? parentIdx + 1 : cleaned.length;
      return [
        ...cleaned.slice(0, insertAt),
        ...newAccLines,
        ...newSvcLines,
        ...cleaned.slice(insertAt),
      ];
    });
  }

  function validateForm(): { errors: string[]; customerMode: string | null } {
    const next: string[] = [];
    let nextCustomerModeError: string | null = null;
    if (form.customer_mode === "EXISTING") {
      if (!form.customer_id || Number(form.customer_id) <= 0 || !selectedCustomer?.id) {
        nextCustomerModeError = "Select a registered customer from search results.";
        next.push("Existing customer mode requires selecting a registered customer.");
      }
    }
    if (form.customer_mode === "NEW") {
      if (!form.new_customer_name.trim()) next.push("New customer full name is required.");
      if (!normalizePhone(form.new_customer_phone)) next.push("New customer phone is required.");
      if (!form.customer_snapshot_billing_address_line1.trim()) {
        next.push("New customer billing address line 1 is required.");
      }
      if (!form.customer_snapshot_city.trim()) next.push("New customer city is required.");
      if (!form.customer_snapshot_state.trim()) next.push("New customer state is required.");
      if (!form.customer_snapshot_pincode.trim()) next.push("New customer pincode is required.");
    }
    if (form.customer_mode === "WALK_IN") {
      if (!form.customer_name_snapshot.trim()) next.push("Walk-in snapshot name is required.");
      if (!normalizePhone(form.customer_phone_snapshot)) next.push("Walk-in snapshot phone is required.");
      if (!form.customer_snapshot_billing_address_line1.trim()) {
        next.push("Walk-in billing address line 1 is required.");
      }
    }
    if (form.tax_mode === "GST" && !form.customer_snapshot_place_of_supply.trim()) {
      next.push("Place of supply is required for GST invoices.");
    }
    if (
      form.tax_mode === "GST" &&
      form.customer_gst_type === "REGISTERED_BUSINESS" &&
      !form.customer_gstin.trim()
    ) {
      next.push("GSTIN is required for registered business GST invoices.");
    }
    if (totals.received > totals.grand) {
      next.push("Received total cannot exceed grand total.");
    }
    if (totals.received > 0 && !form.finance_account) {
      next.push("Finance account is required when received total is greater than zero.");
    }
    if (totals.received > 0 && isOnlineSelected && !form.payment_reference.trim()) {
      next.push("UTR / Transaction Reference No. is required for online (UPI / Bank / Transfer / Card) direct-sale payments.");
    }
    if (!lines.length) {
      next.push("At least one product line is required.");
    }
    lines.forEach((line, index) => {
      const lineNo = index + 1;
      const calculated = calculateLine(line, form.tax_mode);
      if (!line.product_id) next.push(`Line ${lineNo}: product is required.`);
      if (toNumber(line.quantity) <= 0) next.push(`Line ${lineNo}: quantity must be greater than zero.`);
      if (toNumber(line.unit_price) < 0) next.push(`Line ${lineNo}: unit price cannot be negative.`);
      if (toNumber(line.discount_amount) < 0) next.push(`Line ${lineNo}: discount cannot be negative.`);
      if (toNumber(line.discount_amount) > calculated.gross) {
        next.push(`Line ${lineNo}: discount cannot exceed line gross amount.`);
      }
      if (line.create_requirement && toNumber(line.requirement_quantity) <= 0) {
        next.push(`Line ${lineNo}: requirement quantity must be greater than zero.`);
      }
    });
    return { errors: next, customerMode: nextCustomerModeError };
  }

  function buildSubmitPayload() {
    const mode = form.customer_mode;
    let finalTerms = form.terms.trim();
    let finalNotes = form.notes.trim();
    if (isCreditSale && !finalTerms.includes("[SHOWROOM INSTALLMENT")) {
      const autoAgreement = generateInstallmentAgreement();
      if (autoAgreement) {
        finalTerms = autoAgreement;
        finalNotes = finalNotes ? `${finalNotes}\n\n${autoAgreement}` : autoAgreement;
      }
    }

    const commonPayload = {
      sale_date: form.sale_date,
      customer_mode: mode,
      tax_mode: form.tax_mode,
      tax_calculation_mode: form.tax_calculation_mode,
      customer_gst_type: form.customer_gst_type,
      finance_account: form.finance_account ? Number(form.finance_account) : null,
      delivery_required: form.delivery_required,
      customer_name_snapshot: form.customer_name_snapshot.trim(),
      customer_phone_snapshot: normalizePhone(form.customer_phone_snapshot),
      customer_snapshot_email: form.customer_snapshot_email.trim(),
      customer_snapshot_billing_address_line1: form.customer_snapshot_billing_address_line1.trim(),
      customer_snapshot_billing_address_line2: form.customer_snapshot_billing_address_line2.trim(),
      customer_snapshot_city: form.customer_snapshot_city.trim(),
      customer_snapshot_district: form.customer_snapshot_district.trim(),
      customer_snapshot_state: form.customer_snapshot_state.trim(),
      customer_snapshot_pincode: form.customer_snapshot_pincode.trim(),
      customer_gstin: form.customer_gstin.trim() || null,
      customer_snapshot_place_of_supply: form.customer_snapshot_place_of_supply.trim(),
      delivery_snapshot_address_line1: form.delivery_snapshot_address_line1.trim(),
      delivery_snapshot_address_line2: form.delivery_snapshot_address_line2.trim(),
      delivery_snapshot_city: form.delivery_snapshot_city.trim(),
      delivery_snapshot_district: form.delivery_snapshot_district.trim(),
      delivery_snapshot_state: form.delivery_snapshot_state.trim(),
      delivery_snapshot_pincode: form.delivery_snapshot_pincode.trim(),
      subtotal: toDecimal(totals.subtotal),
      discount_total: toDecimal(totals.discount),
      taxable_total: toDecimal(totals.taxable),
      tax_total: toDecimal(totals.tax),
      grand_total: toDecimal(totals.grand),
      received_total: toDecimal(totals.received),
      balance_total: toDecimal(totals.balance),
      payment_method: totals.received > 0 ? form.payment_method : undefined,
      payment_reference: form.payment_reference.trim() || undefined,
      van_number: form.van_number.trim(),
      transport_boy_name: form.transport_boy_name.trim(),
      transport_boy_phone: form.transport_boy_phone.trim(),
      van_fare: form.van_fare.trim() ? Number(form.van_fare).toFixed(2) : "0.00",
      transport_notes: form.transport_notes.trim(),
      outstanding_due_date: isCreditSale
        ? effectiveFirstDueDate
        : form.outstanding_due_date.trim() || null,
      collection_installments_count: isCreditSale ? safeCount : 1,
      collection_interval_value: isCreditSale ? Math.max(1, collectionIntervalValue) : 30,
      collection_interval_unit: isCreditSale ? collectionIntervalUnit : "DAYS",
      penalty_enabled: form.penalty_enabled,
      penalty_mode: form.penalty_mode,
      penalty_rate_or_amount: form.penalty_rate_or_amount.trim()
        ? Number(form.penalty_rate_or_amount).toFixed(2)
        : "0.00",
      penalty_grace_days: form.penalty_grace_days ? Number(form.penalty_grace_days) : 0,
      notes: finalNotes,
      terms: finalTerms,
      accessories_configured: lines.some((l) => Boolean(l.accessories_configured || l.is_accessory)),
      lines: lines.map((line) => buildLinePayload(line, form.tax_mode, lines)),
    };

    if (mode === "EXISTING") {
      return {
        ...commonPayload,
        customer: Number(form.customer_id),
      };
    }

    if (mode === "NEW") {
      return {
        ...commonPayload,
        customer: null,
        walkin_create_customer_profile: false,
        new_customer_name: form.new_customer_name.trim(),
        new_customer_phone: normalizePhone(form.new_customer_phone),
        new_customer_email: form.new_customer_email.trim(),
        new_customer_billing_address_line1: form.customer_snapshot_billing_address_line1.trim(),
        new_customer_billing_address_line2: form.customer_snapshot_billing_address_line2.trim(),
        new_customer_city: form.customer_snapshot_city.trim(),
        new_customer_district: form.customer_snapshot_district.trim(),
        new_customer_state: form.customer_snapshot_state.trim(),
        new_customer_pincode: form.customer_snapshot_pincode.trim(),
        new_customer_gstin: form.customer_gstin.trim(),
        new_customer_type: form.customer_gst_type,
      };
    }

    return {
      ...commonPayload,
      customer: null,
      walkin_create_customer_profile: form.walkin_create_customer_profile,
      ...(form.walkin_create_customer_profile
        ? {
            new_customer_name: form.customer_name_snapshot.trim(),
            new_customer_phone: normalizePhone(form.customer_phone_snapshot),
            new_customer_email: form.customer_snapshot_email.trim(),
            new_customer_billing_address_line1: form.customer_snapshot_billing_address_line1.trim(),
            new_customer_billing_address_line2: form.customer_snapshot_billing_address_line2.trim(),
            new_customer_city: form.customer_snapshot_city.trim(),
            new_customer_district: form.customer_snapshot_district.trim(),
            new_customer_state: form.customer_snapshot_state.trim(),
            new_customer_pincode: form.customer_snapshot_pincode.trim(),
            new_customer_gstin: form.customer_gstin.trim(),
            new_customer_type: form.customer_gst_type,
          }
        : {}),
    };
  }

  async function submitCreate() {
    if (submitting) return;
    const { errors: nextErrors, customerMode } = validateForm();
    setValidationErrors(nextErrors);
    setCustomerModeError(customerMode);
    setCreateFormError(null);
    setNotice(null);
    if (nextErrors.length > 0) return;

    setSubmitting(true);
    createAttemptKey.current = createAttemptKey.current || makeIdempotencyKey();
    try {
      const payload = buildSubmitPayload();
      let createdSaleId: number | null = null;
      let isOfflineProvisional = false;
      if (orchestrationCreate) {
        const envelope = await createAdminDirectSaleOrchestrated(payload, {
          idempotencyKey: createAttemptKey.current,
        });
        const created = envelope.sale as typeof envelope.sale & { is_offline_provisional?: boolean };
        isOfflineProvisional = Boolean(created?.is_offline_provisional) || (created?.id ?? 0) < 0;
        createdSaleId = isOfflineProvisional ? null : (created.id ?? null);
        const invNo = created.billing_invoice_no?.trim();
        const reqCount = typeof created.requirement_count === "number" ? created.requirement_count : null;
        const deliveryLabel = created.delivery_display?.trim();
        const desk = envelope.delivery_request;
        const need = envelope.stock_need;
        const parts = [
          `Direct sale ${created.sale_no || `#${created.id}`} created`,
          `Stock status ${envelope.stock_status}`,
          invNo ? `invoice ${invNo}` : null,
          reqCount !== null ? `${reqCount} pending requirement(s)` : null,
          deliveryLabel || null,
          desk ? `Delivery desk case #${String(desk.id)} (${String(desk.status)})` : "No delivery desk case",
          need ? `Stock need ${String(need.need_no)} (${String(need.status)})` : "No open stock need",
          ...(envelope.warnings || []),
        ].filter(Boolean);
        setNotice(parts.join(". ") + ".");
      } else {
        const created = await createDirectSale(payload, {
          idempotencyKey: createAttemptKey.current,
        });
        const offlineFlag = Boolean((created as unknown as { is_offline_provisional?: boolean })?.is_offline_provisional);
        isOfflineProvisional = offlineFlag || (created.id ?? 0) < 0;
        createdSaleId = isOfflineProvisional ? null : created.id;
        const invNo = created.billing_invoice_no?.trim();
        const reqCount = typeof created.requirement_count === "number" ? created.requirement_count : null;
        const deliveryLabel = created.delivery_display?.trim();
        const parts = [
          `Direct sale ${created.sale_no || `#${created.id}`} created`,
          invNo ? `invoice ${invNo}` : null,
          reqCount !== null ? `${reqCount} pending requirement(s)` : null,
          deliveryLabel || null,
        ].filter(Boolean);
        setNotice(parts.join(". ") + ".");
      }
      await invalidateAfterDirectSaleCreate(queryClient);
      resetCreateForm();
      if (createdSaleId) {
        setSignatureModalSaleId(createdSaleId);
        if (createMode) {
          router.push(`${pathname}?focus_sale=${createdSaleId}`);
        }
      } else if (!isOfflineProvisional) {
        router.push(pathname);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const parsedFromFields = Object.entries(err.fieldErrors || {}).flatMap(([field, values]) =>
          (values || []).map((value) => (field === "non_field_errors" ? value : `${field}: ${value}`))
        );
        const parsed = parsedFromFields.length ? parsedFromFields : flattenApiErrors(err.body);
        if (parsed.length) {
          setValidationErrors(parsed);
          const customerError = parsed.find((entry) =>
            /(customer|new_customer|customer_name_snapshot|customer_phone_snapshot)/i.test(entry)
          );
          if (customerError) setCustomerModeError(customerError);
        }
        if (process.env.NODE_ENV !== "production") {
          console.error("[DirectSale:create] request failed", {
            endpoint: orchestrationCreate ? "/api/v1/admin/sales/direct-sales/" : "/api/v1/billing/direct-sales/",
            status: err.status,
            responsePreview: err.rawBodyPreview || "",
            fieldErrors: err.fieldErrors || {},
          });
        }
        if (err.status === 400) {
          const numberingIssue = parsed.find((entry) => /numbering|document numbering|DIRECT_SALE_INVOICE/i.test(entry));
          if (numberingIssue) {
            setCreateFormError(
              "Direct sale invoice numbering is not configured. Complete Admin Settings -> Document Numbering."
            );
            return;
          }
          setCreateFormError("Direct sale could not be created. Please fix the highlighted fields.");
          return;
        }
        if (err.status === 401 || err.status === 403) {
          setCreateFormError("Your session or role does not allow this action.");
          return;
        }
        if (err.status === 404) {
          setCreateFormError("Direct sale API endpoint was not found. Check frontend API path.");
          return;
        }
        if (err.status >= 500) {
          setCreateFormError("Server error while creating direct sale. Check backend logs.");
          return;
        }
      }
      if (err instanceof Error && /failed to fetch|network|timeout|abort/i.test(err.message)) {
        setCreateFormError("Network request failed. Backend server or connection is unavailable.");
      } else {
        setCreateFormError(accountingErrorMessage(err, "Failed to create direct sale."));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const sharedModals = (
    <>
      {/* Accessory / Variant / Service selection & inline setup modal */}
      {accessoryPanel && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:p-4">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setAccessoryPanel(null)} />
          <div className="relative z-10 w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-2xl border border-border bg-background shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-5 sm:py-4">
              <h2 className="text-base font-semibold text-foreground">Direct Sale Variants, Accessories &amp; Services</h2>
              <button
                type="button"
                onClick={() => setAccessoryPanel(null)}
                className="rounded p-1.5 text-muted-foreground hover:bg-muted"
              >
                <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4">
                  <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22z" />
                </svg>
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
              <AccessorySelectionPanel
                key={`acc-${accessoryPanel.productId}-${accessoryPanel.lineId}-${accessoryPanel.defaultOpenSetup ? "setup" : "select"}`}
                productId={accessoryPanel.productId}
                itemId={accessoryPanel.itemId}
                mode="sale"
                parentQuantity={accessoryPanel.parentQuantity ?? 1}
                defaultOpenSetup={accessoryPanel.defaultOpenSetup}
                onOptionsChanged={() => {
                  const targetLine = lines.find((l) => l.id === accessoryPanel.lineId);
                  const searchKey = targetLine?.selected_product?.product_code || targetLine?.selected_product?.name;
                  if (!searchKey || !targetLine?.selected_product) return;
                  void searchBillingProducts({
                    q: searchKey,
                    page: 1,
                    page_size: 10,
                    include_inventory: true,
                  }).then((res) => {
                    const refreshed = (res.results ?? []).find((r) => r.id === targetLine.selected_product?.id);
                    if (refreshed) {
                      updateLine(accessoryPanel.lineId, { selected_product: refreshed });
                    }
                  }).catch(() => {});
                }}
                onSwitchParentVariant={(pv: ParentVariantOption) => {
                  const currentLine = lines.find((l) => l.id === accessoryPanel.lineId);
                  updateLine(accessoryPanel.lineId, {
                    product_id: String(pv.product_id),
                    inventory_item_id: String(pv.inventory_item_id),
                    description: pv.name,
                    unit_price: Number(pv.base_price || 0).toFixed(2),
                    product_search: `${pv.sku || pv.product_code} - ${pv.name}`,
                    selected_product: {
                      ...(currentLine?.selected_product ?? {
                        id: pv.product_id,
                        name: pv.name,
                        product_code: pv.product_code,
                        sku: pv.sku,
                        base_price: pv.base_price || "0.00",
                        sale_price: pv.base_price || "0.00",
                        is_active: true,
                        stock_item_type: "FINISHED_GOOD",
                        unit_of_measure: "PCS",
                      }),
                      id: pv.product_id,
                      name: pv.name,
                      product_code: pv.product_code,
                      sku: pv.sku,
                      base_price: pv.base_price || "0.00",
                      sale_price: pv.base_price || "0.00",
                      inventory_item_id: pv.inventory_item_id,
                      current_stock_qty: String(pv.available_stock || "0"),
                      inventory_status: {
                        is_in_stock: Number(pv.available_stock || 0) > 0,
                        available: String(pv.available_stock || "0.000"),
                        on_hand: String(pv.available_stock || "0.000"),
                        reserved: "0.000",
                        incoming: "0.000",
                        requires_purchase: Number(pv.available_stock || 0) <= 0,
                      },
                    },
                  });
                  setAccessoryPanel((prev) =>
                    prev
                      ? {
                          ...prev,
                          productId: pv.product_id,
                          itemId: pv.inventory_item_id,
                        }
                      : null
                  );
                }}
                onConfirm={handleAccessoryConfirm}
                onCancel={() => setAccessoryPanel(null)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Mobile Customer ID Handover Modal */}
      {customerMobileHandoverOpen && (
        <MobileHandoverModal
          isOpen={customerMobileHandoverOpen}
          onClose={() => setCustomerMobileHandoverOpen(false)}
          sessionType="CUSTOMER_ID"
          title="Scan or Fetch Customer ID from Mobile"
          onCustomerCaptured={async (data) => {
            const term = data.phone || data.customer_code || data.name || "";
            if (term) {
              handleCustomerSearch(term);
            }
          }}
        />
      )}

      {/* Direct Sale Digital Signature Modal */}
      {signatureModalSaleId && (
        <DirectSaleSignatureModal
          saleId={signatureModalSaleId}
          isOpen={Boolean(signatureModalSaleId)}
          onClose={() => setSignatureModalSaleId(null)}
          onSignatureSaved={async () => {
            await salesQuery.refetch();
          }}
        />
      )}

      {/* Quick Opening Stock Drawer */}
      <QuickOpeningStockDrawer
        open={stockDrawer.open}
        onClose={() => setStockDrawer({ open: false, targetLineId: null, product: null })}
        initialProduct={stockDrawer.product}
        onStockPosted={handleStockPosted}
      />

      <AddPostDeliveryItemModal
        open={postDeliverySaleTarget !== null}
        onClose={() => setPostDeliverySaleTarget(null)}
        directSaleId={postDeliverySaleTarget?.id}
        documentLabel={
          postDeliverySaleTarget?.billing_invoice_no ||
          postDeliverySaleTarget?.sale_no ||
          `Sale #${postDeliverySaleTarget?.id || ""}`
        }
        existingLines={postDeliverySaleTarget?.lines}
        onAdded={async () => {
          await Promise.all([salesQuery.refetch(), requirementsQuery.refetch()]);
          setNotice(
            `Added post-delivery item to ${
              postDeliverySaleTarget?.billing_invoice_no ||
              postDeliverySaleTarget?.sale_no ||
              `Sale #${postDeliverySaleTarget?.id || ""}`
            }.`
          );
        }}
      />

      {/* Dynamic UPI Payment QR Modal */}
      {upiQrDirectSale && (() => {
        const bal = Number(upiQrDirectSale.balance_total || 0);
        const grand = Number(upiQrDirectSale.grand_total || 0);
        const ref = upiQrDirectSale.billing_invoice_no || upiQrDirectSale.sale_no || `Sale #${upiQrDirectSale.id}`;
        return (
          <DynamicUpiQrModal
            isOpen={Boolean(upiQrDirectSale)}
            onClose={() => setUpiQrDirectSale(null)}
            title="Direct Sale Invoice Payment QR"
            subtitle={`Sale ${ref} · ${upiQrDirectSale.customer_name_snapshot || upiQrDirectSale.customer_name || "Customer"}`}
            referenceNo={ref}
            customerName={upiQrDirectSale.customer_name_snapshot || upiQrDirectSale.customer_name || ""}
            customerPhone={upiQrDirectSale.customer_phone_snapshot || ""}
            customerId={upiQrDirectSale.customer || null}
            defaultAmount={bal > 0 ? bal : grand}
            sourceType="DIRECT_SALE"
            sourceId={upiQrDirectSale.id}
            presets={[
              ...(bal > 0
                ? [{
                    label: "Remaining Outstanding Balance",
                    amount: bal,
                    description: "Unpaid invoice balance",
                    defaultNote: `Outstanding Balance for Invoice ${ref}`,
                  }]
                : []),
              {
                label: "Total Invoice Amount",
                amount: grand,
                description: "Full invoice grand total",
                defaultNote: `Full Payment for Invoice ${ref}`,
              },
            ]}
          />
        );
      })()}
    </>
  );

  if (createMode) {
    return (
      <ERPPageShell
        eyebrow="Admin Billing"
        title="Create Direct Sale Invoice"
        subtitle="Full-page direct-sale invoice workspace with customer snapshot controls, GST/non-GST handling, product search, requirement flags, and safe payment summary."
        helperNote="Customer snapshot is saved on the invoice so future profile edits do not rewrite old billing documents."
        helperTone="info"
        breadcrumbs={[
          { label: "Admin", href: ROUTES.admin.dashboard },
          { label: "Billing", href: ROUTES.admin.billing },
          { label: "Direct Sale", href: pathname },
          { label: "Create Invoice" },
        ]}
        actions={[
          { label: "Back to Direct Sale Workspace", href: pathname, variant: "secondary" },
          { label: "Retail Invoices", href: buildAdminBillingInvoicesRoute({ source_type: "DIRECT_SALE" }), variant: "secondary" },
        ]}
        statusBadge={{ label: "Retail Billing", tone: "info" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href={pathname}
            className="inline-flex h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted"
          >
            Back to Direct Sale Workspace
          </Link>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => void submitCreate()}
              disabled={submitting || submitBlocked}
              className="motion-safe:transition-colors inline-flex h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground duration-150 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? "Saving..." : "Save Draft"}
            </button>
            <button
              type="button"
              onClick={() => void submitCreate()}
              disabled={submitting || submitBlocked}
              className="motion-safe:transition-opacity inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground duration-150 hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? "Creating..." : "Create Direct Sale"}
            </button>
          </div>
        </div>

        <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
          <div className="space-y-5">
                  <section className="rounded-lg border border-border bg-card p-4">
                    <h3 className="text-sm font-semibold text-foreground">Customer</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Registered customer links this bill to profile history. Walk-in customer stores only bill snapshot.
                    </p>
                    <div className="mt-3 inline-flex rounded-lg border border-border bg-background p-1">
                      {[
                        ["EXISTING", "Existing Customer"],
                        ["NEW", "New Customer"],
                        ["WALK_IN", "Walk-in Snapshot"],
                      ].map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => applySearchPrefill(value as FormState["customer_mode"])}
                          className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                            form.customer_mode === value
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:bg-muted"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {customerModeError ? (
                      <p className="mt-2 text-xs font-medium text-destructive">{customerModeError}</p>
                    ) : null}
                    <div className="mt-4 grid gap-4 lg:grid-cols-2">
                      {form.customer_mode === "EXISTING" ? (
                      <div className="relative lg:col-span-2">
                        <div className="mb-2 flex items-center justify-between">
                          <label className="block text-sm font-medium text-foreground" htmlFor="direct-sale-customer-search">
                            Search Existing Customer
                          </label>
                          <button
                            type="button"
                            onClick={() => setCustomerMobileHandoverOpen(true)}
                            title="Scan QR with customer or staff phone to fetch customer ID directly to laptop"
                            className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-semibold text-foreground shadow-sm hover:bg-muted transition"
                          >
                            <Smartphone className="h-3.5 w-3.5 text-primary" />
                            <span>📱 Mobile Scan</span>
                          </button>
                        </div>
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                          <input
                            id="direct-sale-customer-search"
                            value={customerQuery}
                            onChange={(event) => handleCustomerSearch(event.target.value)}
                            disabled={submitting}
                            className={`${FIELD_CLASS} pl-9`}
                            placeholder="Name, phone, customer code, or scan barcode/QR"
                          />
                        </div>
                        <SearchCombobox<CustomerRecord | PartyListRow>
                          show={customerQuery.trim().length >= 2 && !selectedCustomer}
                          loading={customerLoading}
                          results={customerResults.length > 0 ? (customerResults as (CustomerRecord | PartyListRow)[]) : (customerPartyResults as (CustomerRecord | PartyListRow)[])}
                          zIndex="z-[85]"
                          emptyMessage="No registered customer found."
                          footer={
                            <div className="flex flex-wrap gap-2">
                              <button type="button" onClick={() => applySearchPrefill("NEW")}
                                className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
                                + Create New Customer
                              </button>
                              <button type="button" onClick={() => applySearchPrefill("WALK_IN")}
                                className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
                                Walk-in Snapshot
                              </button>
                            </div>
                          }
                          renderItem={(item) => {
                            if ("customer_code" in item) {
                              const c = item as CustomerRecord;
                              return (
                                <SearchComboboxRow onClick={() => selectCustomer(c)}>
                                  <div className="flex items-center gap-2 mb-0.5">
                                    <CodeBadge>{c.customer_code || `#${c.id}`}</CodeBadge>
                                    <span className="flex-1 text-[13px] font-bold text-slate-900 dark:text-slate-100">{c.name}</span>
                                  </div>
                                  <div className="flex gap-3 text-[12px] text-slate-500 dark:text-slate-400">
                                    <span>{c.phone}</span>
                                    {c.email && <span>{c.email}</span>}
                                  </div>
                                </SearchComboboxRow>
                              );
                            }
                            const p = item as PartyListRow;
                            return (
                              <div className="px-4 py-2.5">
                                <div className="flex items-center gap-2 mb-0.5">
                                  <CodeBadge>{p.party_no}</CodeBadge>
                                  <span className="flex-1 text-[13px] font-bold text-slate-900 dark:text-slate-100">{p.display_name}</span>
                                  <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-900/50 border border-amber-300 dark:border-amber-700 rounded px-1.5 py-0.5">CRM Party</span>
                                </div>
                                <div className="text-[12px] text-slate-500 dark:text-slate-400">{p.primary_phone || "No phone"}</div>
                              </div>
                            );
                          }}
                        />
                        {customerSearchError ? (
                          <p className="mt-2 text-xs text-destructive">{customerSearchError}</p>
                        ) : null}
                      </div>
                      ) : null}
                      <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">
                        {form.customer_mode === "NEW" ? (
                          <>
                            <label className="grid gap-2 text-sm">
                              <span className="font-medium text-foreground">New Customer Full Name</span>
                              <input
                                value={form.new_customer_name}
                                onChange={(event) =>
                                  setForm((current) => ({ ...current, new_customer_name: event.target.value }))
                                }
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                            <label className="grid gap-2 text-sm">
                              <span className="font-medium text-foreground">New Customer Phone</span>
                              <input
                                value={form.new_customer_phone}
                                onChange={(event) =>
                                  setForm((current) => ({
                                    ...current,
                                    new_customer_phone: normalizePhone(event.target.value),
                                  }))
                                }
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                          </>
                        ) : null}
                        <label className="grid gap-2 text-sm">
                          <span className="font-medium text-foreground">Snapshot Name</span>
                          <input
                            value={form.customer_name_snapshot}
                            onChange={(event) =>
                              setForm((current) => ({ ...current, customer_name_snapshot: event.target.value }))
                            }
                            disabled={submitting}
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-2 text-sm">
                          <span className="font-medium text-foreground">Phone</span>
                          <input
                            value={form.customer_phone_snapshot}
                            onChange={(event) =>
                              setForm((current) => ({
                                ...current,
                                customer_phone_snapshot: normalizePhone(event.target.value),
                              }))
                            }
                            disabled={submitting}
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-2 text-sm sm:col-span-2">
                          <span className="font-medium text-foreground">Email</span>
                          <input
                            value={form.customer_snapshot_email}
                            onChange={(event) =>
                              setForm((current) => ({ ...current, customer_snapshot_email: event.target.value }))
                            }
                            disabled={submitting}
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-2 text-sm sm:col-span-2">
                          <span className="font-medium text-foreground">Billing Address Line 1</span>
                          <input
                            value={form.customer_snapshot_billing_address_line1}
                            onChange={(event) =>
                              setForm((current) => ({ ...current, customer_snapshot_billing_address_line1: event.target.value }))
                            }
                            disabled={submitting}
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-2 text-sm sm:col-span-2">
                          <span className="font-medium text-foreground">Billing Address Line 2</span>
                          <input
                            value={form.customer_snapshot_billing_address_line2}
                            onChange={(event) =>
                              setForm((current) => ({ ...current, customer_snapshot_billing_address_line2: event.target.value }))
                            }
                            disabled={submitting}
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-2 text-sm">
                          <span className="font-medium text-foreground">Pincode (Auto-fills location)</span>
                          <input
                            value={form.customer_snapshot_pincode}
                            onChange={(event) => setForm((current) => ({ ...current, customer_snapshot_pincode: event.target.value }))}
                            placeholder="e.g. 713301"
                            maxLength={6}
                            disabled={submitting}
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-2 text-sm">
                          <span className="font-medium text-foreground">City</span>
                          <input value={form.customer_snapshot_city} onChange={(event) => setForm((current) => ({ ...current, customer_snapshot_city: event.target.value }))} disabled={submitting} className={FIELD_CLASS} />
                        </label>
                        <label className="grid gap-2 text-sm">
                          <span className="font-medium text-foreground">District</span>
                          <input value={form.customer_snapshot_district} onChange={(event) => setForm((current) => ({ ...current, customer_snapshot_district: event.target.value }))} disabled={submitting} className={FIELD_CLASS} />
                        </label>
                        <label className="grid gap-2 text-sm">
                          <span className="font-medium text-foreground">State</span>
                          <input value={form.customer_snapshot_state} onChange={(event) => setForm((current) => ({ ...current, customer_snapshot_state: event.target.value }))} disabled={submitting} className={FIELD_CLASS} />
                        </label>
                        {form.customer_mode === "WALK_IN" ? (
                          <label className="sm:col-span-2 flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 text-sm">
                            <input
                              type="checkbox"
                              checked={form.walkin_create_customer_profile}
                              onChange={(event) =>
                                setForm((current) => ({
                                  ...current,
                                  walkin_create_customer_profile: event.target.checked,
                                }))
                              }
                            />
                            Create customer profile from walk-in snapshot
                          </label>
                        ) : null}
                      </div>
                    </div>
                    {selectedCustomer ? (
                      <div className="mt-3 rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
                        <p className="font-semibold text-foreground">{selectedCustomer.name}</p>
                        <p>Customer ID: #{selectedCustomer.id}</p>
                        <p>Phone: {selectedCustomer.phone || "—"}</p>
                        <p>Customer Code: {selectedCustomer.customer_code || "—"}</p>
                        <p>
                          Address:{" "}
                          {selectedCustomer.address || selectedCustomer.city
                            ? `${selectedCustomer.address || ""}${selectedCustomer.city ? `, ${selectedCustomer.city}` : ""}`
                            : "No address on customer profile."}
                        </p>
                        <p>GSTIN: {selectedCustomer.gstin || form.customer_gstin || "—"}</p>
                        <div className="mt-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCustomer(null);
                              setForm((current) => ({ ...current, customer_id: "" }));
                              setCustomerQuery("");
                              setCustomerResults([]);
                              setCustomerPartyResults([]);
                            }}
                            className="rounded-md border border-border bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
                          >
                            Change customer
                          </button>
                        </div>
                        <div className="mt-3 border-t border-border pt-3">
                          {selectedCustomerPostureQuery.isLoading ? (
                            <p>Loading customer position…</p>
                          ) : selectedCustomerPostureQuery.isError ? (
                            <p>Customer position is unavailable right now.</p>
                          ) : selectedCustomerPosture ? (
                            <ProductPostureCard
                              posture={selectedCustomerPosture}
                              title="Customer position by product"
                            />
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </section>

                  <section className="rounded-lg border border-border bg-card p-4">
                    <h3 className="text-sm font-semibold text-foreground">Bill Details</h3>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Current tax mode: {activeTaxMode === "GST_UNREGISTERED" ? "GST Unregistered (Commercial Invoice / Non-GST)" : activeTaxMode}
                    </p>
                    <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Sale Date</span>
                        <input
                          type="date"
                          value={form.sale_date}
                          onChange={(event) => setForm((current) => ({ ...current, sale_date: event.target.value }))}
                          disabled={submitting}
                          className={FIELD_CLASS}
                        />
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Scheduled Outstanding Due Date</span>
                        <input
                          type="date"
                          value={form.outstanding_due_date}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, outstanding_due_date: event.target.value }))
                          }
                          disabled={submitting}
                          className={FIELD_CLASS}
                        />
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Tax Mode</span>
                        <select
                          value={form.tax_mode}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, tax_mode: event.target.value as "GST" | "NON_GST" }))
                          }
                          disabled={submitting || isNonGstBusiness}
                          className={FIELD_CLASS}
                        >
                          <option value="NON_GST">Non-GST</option>
                          {!isNonGstBusiness ? <option value="GST">GST</option> : null}
                        </select>
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Tax Calculation</span>
                        <select
                          value={form.tax_calculation_mode}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              tax_calculation_mode: event.target.value as FormState["tax_calculation_mode"],
                            }))
                          }
                          disabled={submitting || isNonGstBusiness}
                          className={FIELD_CLASS}
                        >
                          <option value="NON_GST">Non-GST</option>
                          {!isNonGstBusiness ? <option value="GST_INCLUSIVE">GST Inclusive</option> : null}
                          {!isNonGstBusiness ? <option value="GST_EXCLUSIVE">GST Exclusive</option> : null}
                        </select>
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Customer GST Type</span>
                        <select
                          value={form.customer_gst_type}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              customer_gst_type: event.target.value as FormState["customer_gst_type"],
                            }))
                          }
                          disabled={submitting}
                          className={FIELD_CLASS}
                        >
                          <option value="UNREGISTERED_CONSUMER">Unregistered Consumer</option>
                          <option value="REGISTERED_BUSINESS">Registered Business</option>
                        </select>
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Finance Account</span>
                        <select
                          value={form.finance_account}
                          onChange={(event) => {
                            const nextId = event.target.value;
                            const chosen = financeAccounts.find((account) => String(account.id) === nextId);
                            setForm((current) => ({
                              ...current,
                              finance_account: nextId,
                              payment_method:
                                chosen?.kind === "UPI"
                                  ? "UPI"
                                  : chosen?.kind === "BANK"
                                    ? "TRANSFER"
                                    : chosen?.kind === "CASH"
                                      ? "CASH"
                                      : current.payment_method,
                            }));
                          }}
                          disabled={submitting || financeAccountsQuery.isPending}
                          className={FIELD_CLASS}
                          aria-busy={financeAccountsQuery.isPending}
                        >
                          <option value="">No immediate receipt</option>
                          {financeAccounts.map((account) => (
                            <option key={account.id} value={account.id}>
                              {account.name} ({account.kind})
                            </option>
                          ))}
                        </select>
                        {financeAccountsError ? (
                          <div className="flex items-center gap-2 text-xs text-destructive">
                            <span>{financeAccountsError}</span>
                            <button
                              type="button"
                              onClick={() => void financeAccountsQuery.refetch()}
                              className="rounded border border-border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-muted"
                            >
                              Retry
                            </button>
                          </div>
                        ) : null}
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Payment Method</span>
                        <select
                          value={form.payment_method}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, payment_method: event.target.value }))
                          }
                          disabled={submitting}
                          className={FIELD_CLASS}
                        >
                          {PAYMENT_METHOD_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">
                          {totals.received > 0
                            ? referenceFieldLabel(form.payment_method, selectedFinanceAccount?.kind)
                            : "UTR / Transaction Reference No."}
                        </span>
                        <input
                          type="text"
                          value={form.payment_reference}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, payment_reference: event.target.value }))
                          }
                          disabled={submitting}
                          placeholder={referenceFieldPlaceholder(
                            form.payment_method,
                            selectedFinanceAccount?.kind,
                          )}
                          className={FIELD_CLASS}
                        />
                      </label>
                      <label className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 text-sm">
                        <input
                          type="checkbox"
                          checked={form.delivery_required}
                          onChange={(event) => setForm((current) => ({ ...current, delivery_required: event.target.checked }))}
                          disabled={submitting}
                        />
                        Delivery required
                      </label>
                    </div>
                    {totals.balance > 0 ? (
                      <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 text-xs font-semibold text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              checked={form.penalty_enabled}
                              onChange={(event) =>
                                setForm((current) => ({ ...current, penalty_enabled: event.target.checked }))
                              }
                              disabled={submitting}
                            />
                            Configure Manual Penalty Rule on Unpaid Balance Failure
                          </label>
                          <span className="text-[11px] text-muted-foreground">
                            Applied manually if customer misses scheduled due date
                          </span>
                        </div>
                        {form.penalty_enabled ? (
                          <div className="grid gap-3 md:grid-cols-3">
                            <label className="grid gap-1 text-xs">
                              <span className="font-medium text-foreground">Penalty Mode</span>
                              <select
                                value={form.penalty_mode}
                                onChange={(event) =>
                                  setForm((current) => ({
                                    ...current,
                                    penalty_mode: event.target.value as FormState["penalty_mode"],
                                  }))
                                }
                                disabled={submitting}
                                className={FIELD_CLASS}
                              >
                                <option value="MANUAL_ONLY">Manual Entry Only</option>
                                <option value="FIXED">Fixed Flat Amount (₹)</option>
                                <option value="PERCENT">Percentage of Balance (%)</option>
                                <option value="DAILY_FIXED">Daily Fixed Rate (₹/day)</option>
                              </select>
                            </label>
                            <label className="grid gap-1 text-xs">
                              <span className="font-medium text-foreground">Rate / Amount</span>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={form.penalty_rate_or_amount}
                                onChange={(event) =>
                                  setForm((current) => ({ ...current, penalty_rate_or_amount: event.target.value }))
                                }
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                            <label className="grid gap-1 text-xs">
                              <span className="font-medium text-foreground">Grace Days</span>
                              <input
                                type="number"
                                min="0"
                                value={form.penalty_grace_days}
                                onChange={(event) =>
                                  setForm((current) => ({ ...current, penalty_grace_days: event.target.value }))
                                }
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">GSTIN</span>
                        <input
                          value={form.customer_gstin}
                          onChange={(event) => setForm((current) => ({ ...current, customer_gstin: event.target.value.toUpperCase() }))}
                          disabled={submitting || form.tax_mode !== "GST" || isNonGstBusiness}
                          className={FIELD_CLASS}
                        />
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Place of Supply / State</span>
                        <input
                          value={form.customer_snapshot_place_of_supply}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, customer_snapshot_place_of_supply: event.target.value }))
                          }
                          disabled={submitting || form.tax_mode !== "GST" || isNonGstBusiness}
                          className={FIELD_CLASS}
                        />
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span className="font-medium text-foreground">Terms & Conditions</span>
                        <input
                          value={form.terms}
                          onChange={(event) => setForm((current) => ({ ...current, terms: event.target.value }))}
                          disabled={submitting}
                          className={FIELD_CLASS}
                        />
                      </label>
                    </div>
                    <div className="mt-4 rounded-xl border border-amber-300/60 bg-amber-50/40 p-4 dark:bg-amber-950/15">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-foreground">
                            Transport &amp; Van Fare (Transport-Only Finance)
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Recorded for transport tracking only — nothing is posted to company ledger or added to the customer&apos;s invoice.
                          </p>
                        </div>
                      </div>
                      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                        <label className="grid gap-1.5 text-sm">
                          <span className="font-medium text-foreground">Van / Vehicle Number</span>
                          <input
                            value={form.van_number}
                            onChange={(event) => setForm((current) => ({ ...current, van_number: event.target.value.toUpperCase() }))}
                            disabled={submitting}
                            placeholder="e.g. WB-02-AB-1234"
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-1.5 text-sm">
                          <span className="font-medium text-foreground">Transport Boy Name</span>
                          <input
                            value={form.transport_boy_name}
                            onChange={(event) => setForm((current) => ({ ...current, transport_boy_name: event.target.value }))}
                            disabled={submitting}
                            placeholder="Driver / helper name"
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-1.5 text-sm">
                          <span className="font-medium text-foreground">Transport Boy Phone</span>
                          <input
                            value={form.transport_boy_phone}
                            onChange={(event) => setForm((current) => ({ ...current, transport_boy_phone: event.target.value }))}
                            disabled={submitting}
                            placeholder="10-digit mobile number"
                            className={FIELD_CLASS}
                          />
                        </label>
                        <label className="grid gap-1.5 text-sm">
                          <span className="font-medium text-foreground">Van Fare Charge (Off-Ledger ₹)</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={form.van_fare}
                            onChange={(event) => setForm((current) => ({ ...current, van_fare: event.target.value }))}
                            disabled={submitting}
                            placeholder="0.00"
                            className={FIELD_CLASS}
                          />
                        </label>
                      </div>
                      <label className="mt-3 grid gap-1.5 text-sm">
                        <span className="font-medium text-foreground">Transport Notes</span>
                        <input
                          value={form.transport_notes}
                          onChange={(event) => setForm((current) => ({ ...current, transport_notes: event.target.value }))}
                          disabled={submitting}
                          placeholder="Optional route, trip, or settlement note for transport only"
                          className={FIELD_CLASS}
                        />
                      </label>
                    </div>
                    <label className="mt-4 grid gap-2 text-sm">
                      <span className="font-medium text-foreground">Notes</span>
                      <textarea
                        rows={3}
                        value={form.notes}
                        onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
                        disabled={submitting}
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none transition focus:border-ring disabled:cursor-not-allowed disabled:opacity-60"
                      />
                    </label>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Discount applies per bill line only. Product base price remains canonical in product master.
                    </p>
                    {form.tax_calculation_mode !== "NON_GST" ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        GST inclusive/exclusive display is enabled; backend currently preserves existing GST amount fields and validations.
                      </p>
                    ) : null}
                  </section>

                  <section className="rounded-lg border border-border bg-card p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-foreground">Product Lines</h3>
                        <p className="text-xs text-muted-foreground">Add products manually or use the quick scanner below.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLines((current) => [...current, makeLine()])}
                        disabled={submitting}
                        className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        Add Line
                      </button>
                    </div>

                    {/* Quick Barcode & QR Code Billing Scanner */}
                    <div className="mt-3 rounded-xl border-2 border-primary/20 bg-primary/[0.03] p-3.5 transition-all focus-within:border-primary/50 focus-within:bg-primary/[0.05]">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm">
                            <Zap className="h-3.5 w-3.5" />
                          </span>
                          <span className="text-xs font-bold text-foreground uppercase tracking-wider">
                            Quick Billing Scanner
                          </span>
                          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                            POS Ready · Hardware Scanner &amp; QR
                          </span>
                        </div>
                        <span className="text-[11px] text-muted-foreground hidden sm:inline">
                          Scan showroom QR label, barcode, or enter SKU
                        </span>
                      </div>

                      <form onSubmit={handleQuickScanSubmit} className="flex gap-2">
                        <div className="relative flex-1">
                          <Barcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                          <input
                            ref={quickScanInputRef}
                            type="text"
                            value={quickScanCode}
                            onChange={(e) => setQuickScanCode(e.target.value)}
                            disabled={submitting || quickScanLoading}
                            placeholder="Scan QR code / barcode or enter SKU (e.g. BAHU-BED-MET-K(FX7F)..."
                            className={`${FIELD_CLASS} pl-9 font-mono text-xs sm:text-sm`}
                            autoComplete="off"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={submitting || quickScanLoading || !quickScanCode.trim()}
                          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-primary px-4 text-xs sm:text-sm font-semibold text-primary-foreground hover:bg-primary/90 transition-colors shadow-sm disabled:opacity-50"
                        >
                          {quickScanLoading ? (
                            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />
                          ) : (
                            <QrCode className="h-4 w-4" />
                          )}
                          <span>Add to Bill</span>
                          <kbd className="hidden md:inline-block rounded bg-primary-foreground/20 px-1.5 py-0.5 text-[10px] font-mono">↵</kbd>
                        </button>
                      </form>

                      {quickScanStatus && (
                        <div className={`mt-2.5 flex items-center gap-2 rounded-lg p-2 text-xs font-medium ${
                          quickScanStatus.tone === "success"
                            ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 border border-emerald-500/20"
                            : quickScanStatus.tone === "error"
                            ? "bg-rose-500/10 text-rose-800 dark:text-rose-200 border border-rose-500/20"
                            : "bg-muted text-foreground"
                        }`}>
                          {quickScanStatus.tone === "success" ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                          ) : (
                            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                          )}
                          <span>{quickScanStatus.message}</span>
                        </div>
                      )}
                    </div>

                    <div className="mt-4 space-y-4">
                      {computedLines.map(({ line, totals: lineTotals }, index) => (
                        <div
                          key={line.id}
                          className={`rounded-lg border p-4 transition-all ${
                            line.is_accessory
                              ? "border-purple-300 dark:border-purple-800 bg-purple-50/30 dark:bg-purple-950/20 ml-3 md:ml-6"
                              : "border-border bg-background"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-semibold text-foreground">Line {index + 1}</span>
                              {line.is_accessory && (
                                <span className="rounded-full bg-purple-100 dark:bg-purple-900/60 border border-purple-300 dark:border-purple-700 px-2 py-0.5 text-[10px] font-bold text-purple-700 dark:text-purple-300">
                                  Accessory / Add-on
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setLines((current) =>
                                  current.length === 1 ? current : current.filter((entry) => entry.id !== line.id)
                                )
                              }
                              disabled={submitting || lines.length === 1}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                              aria-label={`Remove line ${index + 1}`}
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>

                          <div className="mt-3 grid gap-4 xl:grid-cols-[1.4fr_1fr]">
                            <div className="relative">
                              <div className="mb-2 flex items-center justify-between">
                                <label className="text-sm font-medium text-foreground" htmlFor={`product-search-${line.id}`}>
                                  Search Product
                                </label>
                                <div className="flex items-center gap-3">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      lastActiveLineRef.current = line.id;
                                      openWorkflow("admin.createProduct");
                                    }}
                                    className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                                    title="Create a new PIM product without leaving direct sale"
                                  >
                                    <Plus className="h-3 w-3" />
                                    Add Product (Drawer)
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      lastActiveLineRef.current = line.id;
                                      setStockDrawer({
                                        open: true,
                                        targetLineId: line.id,
                                        product: line.selected_product
                                          ? {
                                              id: line.selected_product.id,
                                              name: line.selected_product.name,
                                              product_code: line.selected_product.product_code || undefined,
                                              sku: line.selected_product.sku || undefined,
                                              unit_of_measure: line.selected_product.unit_of_measure || "PCS",
                                              current_stock_qty: line.selected_product.current_stock_qty ?? line.selected_product.inventory_status?.available ?? 0,
                                              base_price: line.selected_product.base_price,
                                            }
                                          : null,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                                    title="Add opening stock or stock intake without leaving direct sale"
                                  >
                                    <PackagePlus className="h-3 w-3" />
                                    Opening Stock (Drawer)
                                  </button>
                                </div>
                              </div>
                              <div className="relative">
                                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                                <input
                                  id={`product-search-${line.id}`}
                                  value={line.product_search}
                                  onChange={(event) => handleProductSearch(line.id, event.target.value)}
                                  disabled={submitting}
                                  className={`${FIELD_CLASS} pl-9`}
                                  placeholder="Name, code, SKU, category"
                                />
                              </div>
                              {line.product_search.trim().length >= 2 && !line.selected_product ? (
                                <div
                                  className="absolute z-[85] mt-1 w-full overflow-y-auto rounded-xl border-2 border-slate-300 dark:border-slate-600 shadow-[0_8px_32px_rgba(0,0,0,0.22)]"
                                  style={{ maxHeight: "22rem", background: "var(--color-white, #fff)", ["--tw-bg-opacity" as string]: "1" }}
                                >
                                  <style>{`.ds-drop{background:#fff;}.dark .ds-drop{background:#1e293b;}`}</style>
                                  <div className="ds-drop rounded-xl overflow-hidden">
                                  {line.product_loading ? (
                                    <div className="flex items-center gap-2.5 px-4 py-4 text-sm font-medium text-slate-500 dark:text-slate-400">
                                      <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-400 border-t-transparent" />
                                      Searching products…
                                    </div>
                                  ) : line.product_error ? (
                                    <div className="px-4 py-3 text-sm font-medium text-red-600 dark:text-red-400">{line.product_error}</div>
                                  ) : line.product_results.length ? (
                                    <ul className="divide-y-2 divide-slate-200 dark:divide-slate-700">
                                      {line.product_results.map((product) => {
                                        const code = product.product_code || product.sku || `P-${product.id}`;
                                        const displayName = product.full_name || product.name;
                                        const thumbSrc = product.thumbnail_url || product.image_url || product.image;
                                        const inStock = Boolean(product.inventory_status?.is_in_stock);
                                        const isLowStock = Boolean(product.inventory_status?.is_low_stock);
                                        const reorderLvl = Number(product.inventory_status?.reorder_level_qty ?? 0);
                                        const stockQty = product.current_stock_qty ?? product.inventory_status?.available ?? 0;
                                        const attrObj = product.attributes && Object.keys(product.attributes).length > 0 ? product.attributes : product.base_specs;
                                        const accs = product.accessories ?? [];
                                        const typeLabel =
                                          product.stock_item_type === "ACCESSORY" ? "Accessory"
                                          : product.stock_item_type === "RAW_MATERIAL" ? "Raw Material"
                                          : "Finished Good";
                                        const typeColor =
                                          product.stock_item_type === "ACCESSORY" ? "border-purple-300 bg-purple-50 text-purple-700 dark:border-purple-700 dark:bg-purple-900/40 dark:text-purple-300"
                                          : product.stock_item_type === "RAW_MATERIAL" ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
                                          : "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-700 dark:bg-sky-900/40 dark:text-sky-300";
                                        return (
                                          <li key={product.id}>
                                            <button
                                              type="button"
                                              onClick={() => selectProduct(line.id, product)}
                                              className="w-full px-4 py-3 text-left transition-colors hover:bg-blue-50 dark:hover:bg-blue-950/40 focus:bg-blue-50 dark:focus:bg-blue-950/40 focus:outline-none"
                                            >
                                              <div className="flex items-start gap-3">
                                                <ProductThumbnail src={thumbSrc} alt={displayName} size="md" className="mt-0.5" />
                                                <div className="min-w-0 flex-1">
                                                  {/* Row 1: type badge + code + full PIM name + stock pill */}
                                                  <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                                                    <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold ${typeColor}`}>
                                                      {typeLabel}
                                                    </span>
                                                    <span className="shrink-0 rounded border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200">
                                                      {code}
                                                    </span>
                                                    <span className="flex-1 text-[13px] font-bold text-slate-900 dark:text-slate-100 leading-snug min-w-0 whitespace-normal break-words">{displayName}</span>
                                                    <span
                                                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                                        !inStock
                                                          ? "border-red-400 bg-red-100 text-red-800 dark:border-red-600 dark:bg-red-900 dark:text-red-200"
                                                          : isLowStock
                                                            ? "border-amber-400 bg-amber-100 text-amber-800 dark:border-amber-600 dark:bg-amber-900 dark:text-amber-200"
                                                            : "border-green-400 bg-green-100 text-green-800 dark:border-green-600 dark:bg-green-900 dark:text-green-200"
                                                      }`}
                                                    >
                                                      {!inStock ? "✗ Out of Stock" : isLowStock ? `⚠ Low Stock (Min ${reorderLvl})` : "✓ In Stock"}
                                                    </span>
                                                  </div>

                                                  {/* Row 2: price · stock qty · brand · HSN */}
                                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[12px]">
                                                    <span className="font-bold text-slate-900 dark:text-white">{accountingMoney(product.base_price)}</span>
                                                    <span className="text-slate-500 dark:text-slate-400">
                                                      Stock: <strong className="text-slate-800 dark:text-slate-200">{stockQty}</strong> {product.unit_of_measure || "PCS"}
                                                    </span>
                                                    {product.brand && <span className="text-slate-500 dark:text-slate-400">{product.brand}</span>}
                                                    {product.hsn_sac_code && (
                                                      <span className="font-mono text-slate-500 dark:text-slate-400">HSN {product.hsn_sac_code}</span>
                                                    )}
                                                  </div>

                                                  {/* Row 3: full attribute badges */}
                                                  <div className="mt-1.5">
                                                    <ProductAttributeBadges
                                                      attributes={attrObj}
                                                      nameFallback={displayName}
                                                      size="xs"
                                                    />
                                                  </div>
                                                </div>
                                              </div>

                                              {/* Row 4: accessories — full detail table */}
                                              {accs.length > 0 && (
                                                <div className="mt-2 rounded-lg border border-blue-200 dark:border-blue-700 bg-blue-50 dark:bg-blue-950/60 overflow-hidden">
                                                  <div className="px-2.5 py-1 bg-blue-100 dark:bg-blue-900 border-b border-blue-200 dark:border-blue-700 flex items-center gap-1.5">
                                                    <span className="text-[10px] font-bold text-blue-800 dark:text-blue-200 uppercase tracking-wide">
                                                      📦 {accs.length} Related Accessor{accs.length === 1 ? "y" : "ies"}
                                                    </span>
                                                  </div>
                                                  <div className="divide-y divide-blue-100 dark:divide-blue-800">
                                                    {accs.map((a) => (
                                                      <div key={a.id} className="flex items-center gap-2 px-2.5 py-1.5">
                                                        <span className="font-mono text-[10px] font-bold text-blue-600 dark:text-blue-400 shrink-0">
                                                          {a.product_code || a.sku || `#${a.id}`}
                                                        </span>
                                                        <span className="flex-1 text-[12px] font-semibold text-slate-800 dark:text-slate-200">{a.name}</span>
                                                        <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                                                          Qty: <strong className="text-slate-700 dark:text-slate-300">{a.quantity}</strong>
                                                        </span>
                                                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${a.included_in_price ? "bg-green-100 text-green-700 dark:bg-green-900/60 dark:text-green-300" : "bg-amber-100 text-amber-700 dark:bg-amber-900/60 dark:text-amber-300"}`}>
                                                          {a.included_in_price ? "Included" : "Add-on cost"}
                                                        </span>
                                                      </div>
                                                    ))}
                                                  </div>
                                                </div>
                                              )}
                                            </button>
                                          </li>
                                        );
                                      })}
                                    </ul>
                                  ) : (
                                    <div className="px-4 py-4 text-sm text-slate-500 dark:text-slate-400">
                                      No products found — try a product name, code, or SKU.
                                    </div>
                                  )}
                                  </div>
                                </div>
                              ) : null}
                              {line.selected_product ? (
                                <div className="mt-2 rounded-lg border-2 border-green-400 dark:border-green-600 bg-green-50 dark:bg-green-900 overflow-hidden">
                                  {/* Selected product header */}
                                  <div className="px-3 py-2.5">
                                    <div className="flex flex-wrap items-start gap-2.5">
                                      <ProductThumbnail
                                        src={line.selected_product.thumbnail_url || line.selected_product.image_url || line.selected_product.image}
                                        alt={line.selected_product.full_name || line.selected_product.name}
                                        size="sm"
                                      />
                                      <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2">
                                        <span className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 font-mono px-1.5 py-0.5 text-[11px] font-bold text-slate-700 dark:text-slate-200">
                                          {line.selected_product.product_code || line.selected_product.sku || `P-${line.selected_product.id}`}
                                        </span>
                                        <span className="text-[12px] font-bold text-slate-900 dark:text-white whitespace-normal break-words">{line.selected_product.full_name || line.selected_product.name}</span>
                                        <span
                                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                            !line.selected_product.inventory_status.is_in_stock
                                              ? "border-red-400 bg-red-100 text-red-800 dark:border-red-600 dark:bg-red-800 dark:text-red-100"
                                              : line.selected_product.inventory_status.is_low_stock
                                                ? "border-amber-400 bg-amber-100 text-amber-800 dark:border-amber-600 dark:bg-amber-900 dark:text-amber-100"
                                                : "border-green-400 bg-green-100 text-green-800 dark:border-green-600 dark:bg-green-800 dark:text-green-100"
                                          }`}
                                        >
                                          {!line.selected_product.inventory_status.is_in_stock
                                            ? "✗ Out of Stock"
                                            : line.selected_product.inventory_status.is_low_stock
                                              ? `⚠ Low Stock (${line.selected_product.inventory_status.available})`
                                              : "✓ In Stock"}
                                        </span>
                                      </div>
                                      <div className="ml-auto flex flex-wrap items-center gap-2">
                                        {(!line.selected_product.inventory_status.is_in_stock ||
                                          line.selected_product.inventory_status.is_low_stock ||
                                          Number(line.selected_product.inventory_status.available || 0) < Number(line.quantity || 0)) && (
                                          <button
                                            type="button"
                                            disabled={refillBusyLineId === line.id}
                                            onClick={() => void handleRequestLineRefill(line)}
                                            className="inline-flex items-center gap-1 rounded border border-amber-400 bg-amber-100 dark:border-amber-700 dark:bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-200 disabled:opacity-50"
                                            title="Send low/no-stock refill request immediately to Admin Dashboard"
                                          >
                                            {refillBusyLineId === line.id ? "Sending…" : "Request Refill to Admin"}
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            lastActiveLineRef.current = line.id;
                                            setStockDrawer({
                                              open: true,
                                              targetLineId: line.id,
                                              product: {
                                                id: line.selected_product!.id,
                                                name: line.selected_product!.full_name || line.selected_product!.name,
                                                product_code: line.selected_product!.product_code || undefined,
                                                sku: line.selected_product!.sku || undefined,
                                                thumbnail_url: line.selected_product!.thumbnail_url || line.selected_product!.image_url || line.selected_product!.image || null,
                                                attributes: line.selected_product!.attributes ?? line.selected_product!.base_specs,
                                                unit_of_measure: line.selected_product!.unit_of_measure || "PCS",
                                                current_stock_qty: line.selected_product!.current_stock_qty ?? line.selected_product!.inventory_status?.available ?? 0,
                                                base_price: line.selected_product!.base_price,
                                              },
                                            });
                                          }}
                                          className="inline-flex items-center gap-1 rounded border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-emerald-950/60 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-200 hover:bg-emerald-50 dark:hover:bg-emerald-900/40"
                                          title="Post stock intake or opening stock for this product"
                                        >
                                          <PackagePlus className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                          + Add / Adjust Stock
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            lastActiveLineRef.current = line.id;
                                            openWorkflow("admin.createProduct", { query: { id: line.selected_product?.id } });
                                          }}
                                          className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10"
                                          title="Edit this product in PIM drawer overlay"
                                        >
                                          Edit PIM
                                        </button>
                                        {(line.selected_product.stock_item_type === "FINISHED_GOOD" || !line.selected_product.stock_item_type) && (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setAccessoryPanel({
                                                  productId: line.selected_product!.id,
                                                  itemId: line.inventory_item_id ? Number(line.inventory_item_id) : undefined,
                                                  lineId: line.id,
                                                  parentQuantity: Math.max(1, Number(line.quantity || 1)),
                                                  defaultOpenSetup: false,
                                                })
                                              }
                                              className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/20"
                                              title="Choose product variant, accessory variants, services, and add-on pricing"
                                            >
                                              Variants &amp; Accessories
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setAccessoryPanel({
                                                  productId: line.selected_product!.id,
                                                  itemId: line.inventory_item_id ? Number(line.inventory_item_id) : undefined,
                                                  lineId: line.id,
                                                  parentQuantity: Math.max(1, Number(line.quantity || 1)),
                                                  defaultOpenSetup: true,
                                                })
                                              }
                                              className="inline-flex items-center gap-1 rounded border border-blue-400/60 bg-white dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                                              title="Link or create accessories and services for this finished good"
                                            >
                                              + Setup Accessories
                                            </button>
                                          </>
                                        )}
                                      </div>
                                    </div>
                                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-slate-600 dark:text-slate-300">
                                      <span className="font-semibold text-slate-800 dark:text-slate-100">{accountingMoney(line.selected_product.base_price)}</span>
                                      <span>Stock: <strong>{line.selected_product.current_stock_qty ?? line.selected_product.inventory_status.available}</strong> {line.selected_product.unit_of_measure || "PCS"}</span>
                                      <span>Inv: {line.selected_product.inventory_ready ? "Ready" : "Not ready"}</span>
                                      {line.selected_product.brand && <span>{line.selected_product.brand}</span>}
                                      {line.selected_product.hsn_sac_code && <span>HSN {line.selected_product.hsn_sac_code}</span>}
                                    </div>
                                    <div className="mt-1.5">
                                      <ProductAttributeBadges
                                        attributes={line.selected_product.attributes ?? line.selected_product.base_specs}
                                        nameFallback={line.selected_product.full_name || line.selected_product.name}
                                        size="xs"
                                      />
                                    </div>
                                  </div>
                                  {/* Attached accessories section */}
                                  {(() => {
                                    const linkedAccLines = lines.filter((l) => l.parent_line_id === line.id);
                                    const defaultAccs = line.selected_product.accessories ?? [];
                                    if (linkedAccLines.length === 0 && defaultAccs.length === 0) return null;

                                    if (linkedAccLines.length > 0) {
                                      return (
                                        <div className="border-t-2 border-emerald-400 dark:border-emerald-600 overflow-hidden">
                                          <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-100 dark:bg-emerald-950/70 px-3 py-2 border-b border-emerald-200 dark:border-emerald-800">
                                            <div className="flex items-center gap-1.5">
                                              <span className="text-[11px] font-bold text-emerald-900 dark:text-emerald-200 uppercase tracking-wide flex items-center gap-1">
                                                <span className="text-emerald-600 font-extrabold text-sm">✓</span> {linkedAccLines.length} Accessory / Service Item{linkedAccLines.length > 1 ? "s" : ""} Added to Sale
                                              </span>
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setAccessoryPanel({
                                                    productId: line.selected_product!.id,
                                                    itemId: line.inventory_item_id ? Number(line.inventory_item_id) : (line.selected_product!.inventory_item_id ?? undefined),
                                                    lineId: line.id,
                                                    parentQuantity: Math.max(1, Number(line.quantity || 1)),
                                                    defaultOpenSetup: true,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1 rounded border border-blue-400/70 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                                              >
                                                + Setup
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setAccessoryPanel({
                                                    productId: line.selected_product!.id,
                                                    itemId: line.inventory_item_id ? Number(line.inventory_item_id) : (line.selected_product!.inventory_item_id ?? undefined),
                                                    lineId: line.id,
                                                    parentQuantity: Math.max(1, Number(line.quantity || 1)),
                                                    defaultOpenSetup: false,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white px-2.5 py-1 text-[11px] font-semibold transition-colors shadow-sm"
                                              >
                                                Change / Swap Variants
                                              </button>
                                            </div>
                                          </div>
                                          <div className="divide-y divide-emerald-100 dark:divide-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/30">
                                            {linkedAccLines.map((accLine) => (
                                              <div key={accLine.id} className="flex items-center gap-2 px-3 py-1.5 text-[12px]">
                                                <span className="font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-400 shrink-0 w-28 truncate">
                                                  {accLine.is_service ? "SERVICE" : (accLine.selected_product?.sku || accLine.selected_product?.product_code || accLine.product_search)}
                                                </span>
                                                <span className="flex-1 font-semibold text-slate-800 dark:text-slate-200 truncate">
                                                  {accLine.description}
                                                </span>
                                                <span className="shrink-0 text-slate-500 dark:text-slate-400">
                                                  Qty: <strong className="text-slate-700 dark:text-slate-200">{accLine.quantity}</strong>
                                                </span>
                                                <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold ${Number(accLine.unit_price) === 0 ? "bg-green-200 text-green-800 dark:bg-green-800 dark:text-green-100" : "bg-amber-200 text-amber-800 dark:bg-amber-800 dark:text-amber-100"}`}>
                                                  {Number(accLine.unit_price) === 0 ? "Free / Included" : `+₹${Number(accLine.unit_price).toFixed(2)}`}
                                                </span>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setLines((current) =>
                                                      current.length === 1
                                                        ? current
                                                        : current.filter((entry) => entry.id !== accLine.id)
                                                    )
                                                  }
                                                  className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/30"
                                                  title="Remove attached item from bill"
                                                >
                                                  ✕
                                                </button>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      );
                                    }

                                    return (
                                      <div className="border-t-2 border-blue-300 dark:border-blue-700 overflow-hidden">
                                        <div className="flex items-center justify-between gap-2 bg-blue-100 dark:bg-blue-950/70 px-3 py-2 border-b border-blue-200 dark:border-blue-800">
                                          <span className="text-[11px] font-bold text-blue-900 dark:text-blue-200 uppercase tracking-wide">
                                            📦 Attached Accessories ({defaultAccs.length})
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setAccessoryPanel({
                                                productId: line.selected_product!.id,
                                                itemId: line.selected_product!.inventory_item_id ?? undefined,
                                                lineId: line.id,
                                                parentQuantity: Math.max(1, Number(line.quantity || 1)),
                                              })
                                            }
                                            className="inline-flex items-center gap-1 rounded bg-blue-700 hover:bg-blue-800 text-white px-2.5 py-1 text-[11px] font-semibold transition-colors shadow-sm"
                                          >
                                            + Select & Add Variants to Bill
                                          </button>
                                        </div>
                                        <div className="divide-y divide-blue-100 dark:divide-blue-900 bg-blue-50/40 dark:bg-blue-950/30">
                                          {defaultAccs.map((a) => (
                                            <div key={a.id} className="flex items-center gap-2 px-3 py-1.5 text-[12px]">
                                              <span className="font-mono text-[10px] font-bold text-blue-600 dark:text-blue-400 shrink-0 w-24 truncate">
                                                {a.product_code || a.sku || `#${a.id}`}
                                              </span>
                                              <span className="flex-1 font-semibold text-slate-800 dark:text-slate-200 truncate">{a.name}</span>
                                              <span className="shrink-0 text-slate-500 dark:text-slate-400">
                                                Qty: <strong className="text-slate-700 dark:text-slate-200">{a.quantity}</strong>
                                              </span>
                                              <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold ${a.included_in_price ? "bg-green-200 text-green-800 dark:bg-green-800 dark:text-green-100" : "bg-amber-200 text-amber-800 dark:bg-amber-800 dark:text-amber-100"}`}>
                                                {a.included_in_price ? "Included in price" : "Separate charge"}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    );
                                  })()}
                                </div>
                              ) : null}
                            </div>

                            <label className="grid gap-2 text-sm">
                              <span className="font-medium text-foreground">Description</span>
                              <input
                                value={line.description}
                                onChange={(event) => updateLine(line.id, { description: event.target.value })}
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                          </div>

                          {(() => {
                            const invId = Number(line.inventory_item_id);
                            const lots = Number.isFinite(invId) && invId > 0 ? (availableLotsByItem[invId] ?? []) : [];
                            if (!lots.length) return null;
                            const chosenLot = lots.find((l) => String(l.id) === String(line.inventory_lot_id || ""));
                            return (
                              <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50/70 p-3 dark:border-sky-800/60 dark:bg-sky-950/30">
                                <label className="grid gap-1.5 text-sm">
                                  <span className="flex items-center justify-between gap-2 font-medium text-foreground">
                                    <span>Source Batch / Lot (Vendor / Manufactured)</span>
                                    <span className="text-[11px] font-normal text-muted-foreground">
                                      {lots.length} active lot{lots.length === 1 ? "" : "s"} under this SKU
                                    </span>
                                  </span>
                                  <select
                                    value={line.inventory_lot_id || ""}
                                    onChange={(event) => updateLine(line.id, { inventory_lot_id: event.target.value })}
                                    disabled={submitting}
                                    className={FIELD_CLASS}
                                  >
                                    <option value="">Auto / No specific lot selected</option>
                                    {lots.map((lot) => {
                                      const srcLabel = lot.vendor_name || lot.source_type_display || lot.source_type || "Stock";
                                      const qtyLeft = parseFloat(lot.quantity_on_hand || "0").toFixed(0);
                                      const costNum = parseFloat(lot.unit_cost || "0");
                                      const costLabel = costNum > 0 ? ` @ ₹${costNum.toFixed(0)}` : "";
                                      return (
                                        <option key={lot.id} value={String(lot.id)}>
                                          {`${lot.lot_code} — ${srcLabel} (${qtyLeft} left${costLabel})`}
                                        </option>
                                      );
                                    })}
                                  </select>
                                </label>
                                {chosenLot && (
                                  <div className="mt-1.5 text-xs text-sky-900 dark:text-sky-200">
                                    Selling from <strong>{chosenLot.lot_code}</strong> ({chosenLot.vendor_name || chosenLot.source_type_display || "Stock"}) — <strong>{parseFloat(chosenLot.quantity_on_hand || "0").toFixed(0)}</strong> unit(s) remaining
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          <div className={`mt-4 grid gap-4 md:grid-cols-2 ${isNonGstBusiness ? "xl:grid-cols-4" : "xl:grid-cols-5"}`}>
                            <label className="grid gap-2 text-sm">
                              <span className="font-medium text-foreground">Quantity</span>
                              <input
                                type="number"
                                min="0.001"
                                step="0.001"
                                value={line.quantity}
                                onChange={(event) => {
                                  const newQty = Number(event.target.value) || 0;
                                  const available = Number(
                                    line.selected_product?.inventory_status?.available ??
                                    line.selected_product?.current_stock_qty ?? 0
                                  );
                                  const shortage = Math.max(0, newQty - available);
                                  const needsReq = shortage > 0;
                                  updateLine(line.id, {
                                    quantity: event.target.value,
                                    create_requirement: needsReq,
                                    ...(needsReq ? { requirement_quantity: shortage.toFixed(3) } : {}),
                                  });
                                }}
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                            <label className="grid gap-2 text-sm">
                              <span className="font-medium text-foreground">Unit Price</span>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={line.unit_price}
                                onChange={(event) => updateLine(line.id, { unit_price: event.target.value })}
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                            <label className="grid gap-2 text-sm">
                              <span className="font-medium text-foreground">Line Discount</span>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={line.discount_amount}
                                onChange={(event) => updateLine(line.id, { discount_amount: event.target.value })}
                                disabled={submitting}
                                className={FIELD_CLASS}
                              />
                            </label>
                            {!isNonGstBusiness ? (
                              <label className="grid gap-2 text-sm">
                                <span className="font-medium text-foreground">GST Rate</span>
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={line.gst_rate}
                                  onChange={(event) => updateLine(line.id, { gst_rate: event.target.value })}
                                  disabled={submitting || form.tax_mode !== "GST"}
                                  className={FIELD_CLASS}
                                />
                              </label>
                            ) : null}
                            <div className="grid gap-1 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                              <span>Gross {accountingMoney(lineTotals.gross)}</span>
                              <span>Taxable {accountingMoney(lineTotals.taxable)}</span>
                              <span>Tax {accountingMoney(lineTotals.tax)}</span>
                              <span className="font-semibold text-foreground">Total {accountingMoney(lineTotals.lineTotal)}</span>
                            </div>
                          </div>

                          <div className={`mt-4 rounded-lg border p-3 ${line.create_requirement && line.selected_product && !line.selected_product.inventory_status.is_in_stock ? "border-red-300 bg-red-50 dark:border-red-700 dark:bg-red-950/40" : "border-dashed border-border bg-muted/30"}`}>
                            {/* Auto stock-shortage / low-stock alert */}
                            {refillMsgByLine[line.id] && (
                              <div className="mb-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200">
                                ✓ {refillMsgByLine[line.id]}
                              </div>
                            )}
                            {line.create_requirement && line.selected_product && (
                              <div className="mb-3 flex items-start gap-2 rounded-lg border border-red-300 bg-red-100 dark:border-red-700 dark:bg-red-900/60 px-3 py-2">
                                <span className="mt-0.5 shrink-0 text-red-600 dark:text-red-300 font-bold text-sm">⚠</span>
                                <div className="text-[12px] text-red-800 dark:text-red-200">
                                  <span className="font-bold">Stock insufficient</span>
                                  {" — "}Available: <strong>{line.selected_product.inventory_status.available} {line.selected_product.unit_of_measure || "PCS"}</strong>,
                                  {" "}Ordered: <strong>{line.quantity} {line.selected_product.unit_of_measure || "PCS"}</strong>.
                                  {" "}A purchase/stock requirement will be raised for <strong>{line.requirement_quantity} {line.selected_product.unit_of_measure || "PCS"}</strong> — Admin &amp; purchasing team will be notified.
                                </div>
                              </div>
                            )}
                            {!line.create_requirement &&
                              line.selected_product &&
                              (line.selected_product.inventory_status.is_low_stock ||
                                (Number(line.selected_product.inventory_status.reorder_level_qty ?? 0) > 0 &&
                                  Number(line.selected_product.inventory_status.available ?? 0) - Number(line.quantity || 0) <=
                                    Number(line.selected_product.inventory_status.reorder_level_qty ?? 0))) && (
                              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/40 px-3 py-2">
                                <div className="text-[12px] text-amber-900 dark:text-amber-200">
                                  <span className="font-bold">⚠ Low stock threshold reached</span>
                                  {" — "}Remaining stock after sale will be at/below reorder level ({line.selected_product.inventory_status.reorder_level_qty}). A refill alert is auto-sent to Admin on save.
                                </div>
                                <button
                                  type="button"
                                  disabled={refillBusyLineId === line.id}
                                  onClick={() => void handleRequestLineRefill(line)}
                                  className="shrink-0 rounded border border-amber-400 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 dark:bg-slate-900 dark:text-amber-200"
                                >
                                  {refillBusyLineId === line.id ? "Sending…" : "Request Refill Now"}
                                </button>
                              </div>
                            )}
                            <label className="flex items-center gap-3 text-sm text-foreground font-medium">
                              <input
                                type="checkbox"
                                checked={line.create_requirement}
                                onChange={(event) => {
                                  const checked = event.target.checked;
                                  updateLine(line.id, {
                                    create_requirement: checked,
                                    ...(checked &&
                                    (!line.requirement_quantity.trim() ||
                                      toNumber(line.requirement_quantity) <= 0)
                                      ? { requirement_quantity: line.quantity }
                                      : {}),
                                  });
                                }}
                                disabled={submitting}
                              />
                              Raise purchase / stock requirement
                            </label>
                            {line.create_requirement ? (
                              <div className="mt-3 grid gap-3 md:grid-cols-[180px_1fr]">
                                <label className="grid gap-2 text-sm">
                                  <span className="font-medium text-foreground">Required Qty</span>
                                  <input
                                    type="number"
                                    min="0.001"
                                    step="0.001"
                                    value={line.requirement_quantity}
                                    onChange={(event) => updateLine(line.id, { requirement_quantity: event.target.value })}
                                    disabled={submitting}
                                    className={FIELD_CLASS}
                                  />
                                </label>
                                <label className="grid gap-2 text-sm">
                                  <span className="font-medium text-foreground">Requirement Note</span>
                                  <input
                                    value={line.requirement_note}
                                    onChange={(event) => updateLine(line.id, { requirement_note: event.target.value })}
                                    disabled={submitting}
                                    className={FIELD_CLASS}
                                  />
                                </label>
                              </div>
                            ) : null}
                            <p className="mt-2 text-xs text-muted-foreground">
                              Requirement does not create stock movement. It only alerts purchasing/inventory.
                            </p>
                            {line.selected_product && line.selected_product.stock_tracking_enabled === false ? (
                              <p className="mt-2 text-xs text-amber-800">
                                Stock tracking is off for this SKU. Enable tracking on the inventory item or check
                                &quot;Create purchase/stock requirement&quot; above to flag purchasing manually.
                              </p>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
          </div>

          <aside className="space-y-4">
            <section className="sticky top-4 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center gap-2">
                <ReceiptText className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-foreground">Totals / Payment</h3>
              </div>
              <div className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between"><span>Subtotal</span><strong>{accountingMoney(totals.subtotal)}</strong></div>
                <div className="flex justify-between"><span>Discount</span><strong>{accountingMoney(totals.discount)}</strong></div>
                <div className="flex justify-between"><span>Taxable</span><strong>{accountingMoney(totals.taxable)}</strong></div>
                <div className="flex justify-between"><span>Tax</span><strong>{accountingMoney(totals.tax)}</strong></div>
                <div className="flex justify-between border-t border-border pt-2 text-base"><span>Grand Total</span><strong>{accountingMoney(totals.grand)}</strong></div>
              </div>
              {/* Quick Settlement / Policy Thresholds */}
              <div className="space-y-1.5 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Payment Mode & Settle</span>
                  {totals.balance === 0 && totals.grand > 0 && (
                    <span className="text-[10px] font-semibold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded">
                      Zero Risk
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-3">
                  <button
                    type="button"
                    onClick={() => {
                      setForm((current) => ({ ...current, received_total: toDecimal(totals.grand) }));
                      setInstallmentTermsApplied(false);
                    }}
                    disabled={submitting || totals.grand <= 0}
                    className={`rounded-lg border px-2 py-1.5 text-center transition ${
                      totals.balance === 0 && totals.grand > 0
                        ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 font-semibold"
                        : "border-border bg-background hover:bg-muted font-medium text-foreground"
                    }`}
                  >
                    100% Cash
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForm((current) => ({ ...current, received_total: toDecimal(recommendedCogsDownPayment) }));
                      setInstallmentTermsApplied(false);
                    }}
                    disabled={submitting || totals.grand <= 0}
                    className={`rounded-lg border px-2 py-1.5 text-center transition ${
                      totals.received === recommendedCogsDownPayment
                        ? "border-primary bg-primary/10 text-primary font-semibold"
                        : "border-border bg-background hover:bg-muted font-medium text-foreground"
                    }`}
                    title="60% down payment covers wholesale purchase cost (COGS) to secure your capital"
                  >
                    60% COGS
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForm((current) => ({ ...current, received_total: toDecimal(safeHandoverDownPayment) }));
                      setInstallmentTermsApplied(false);
                    }}
                    disabled={submitting || totals.grand <= 0}
                    className={`rounded-lg border px-2 py-1.5 text-center transition ${
                      totals.received === safeHandoverDownPayment
                        ? "border-primary bg-primary/10 text-primary font-semibold"
                        : "border-border bg-background hover:bg-muted font-medium text-foreground"
                    }`}
                    title="70% down payment authorizes same-day physical handover"
                  >
                    70% Safe
                  </button>
                </div>
              </div>

              <label className="mt-2 grid gap-1.5 text-sm">
                <span className="font-medium text-foreground">Received Total (Down Payment / Cash)</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.received_total}
                  onChange={(event) => {
                    setForm((current) => ({ ...current, received_total: event.target.value }));
                    setInstallmentTermsApplied(false);
                  }}
                  disabled={submitting}
                  className={FIELD_CLASS}
                />
              </label>

              {totals.received > 0 ? (
                <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5">
                  <label className="grid gap-1 text-xs">
                    <span className="font-medium text-foreground">Payment Channel</span>
                    <select
                      value={form.payment_method}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, payment_method: event.target.value }))
                      }
                      disabled={submitting}
                      className={FIELD_CLASS}
                    >
                      {PAYMENT_METHOD_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs">
                    <span className="font-medium text-foreground">
                      {referenceFieldLabel(form.payment_method, selectedFinanceAccount?.kind)}
                    </span>
                    <input
                      type="text"
                      value={form.payment_reference}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, payment_reference: event.target.value }))
                      }
                      disabled={submitting}
                      placeholder={referenceFieldPlaceholder(
                        form.payment_method,
                        selectedFinanceAccount?.kind,
                      )}
                      required={isOnlineSelected}
                      className={FIELD_CLASS}
                    />
                  </label>
                </div>
              ) : null}

              <div className="flex justify-between rounded-lg bg-muted px-3 py-2 text-sm">
                <span>Outstanding Balance</span>
                <strong className={totals.balance > 0 ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"}>
                  {accountingMoney(totals.balance)}
                </strong>
              </div>

              {/* Credit Risk & COGS Posture Gauge */}
              {totals.grand > 0 && (
                <div className="space-y-2">
                  {totals.balance === 0 ? (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span>100% Upfront Settled</span>
                      </div>
                      <p className="mt-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                        Zero credit default risk. Spot cash clearance pricing (e.g. ₹11K) fully authorized. Immediate possession safe.
                      </p>
                    </div>
                  ) : (
                    <div className={`rounded-lg border p-2.5 text-xs ${
                      downPaymentPercent >= 60
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300"
                        : downPaymentPercent > 0
                        ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
                        : "border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300"
                    }`}>
                      <div className="flex items-center justify-between font-semibold">
                        <span className="flex items-center gap-1.5">
                          {downPaymentPercent >= 60 ? (
                            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                          ) : (
                            <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
                          )}
                          {downPaymentPercent >= 60
                            ? `Safe Handover (${downPaymentPercent.toFixed(0)}% Down)`
                            : downPaymentPercent > 0
                            ? `Credit Risk Warning (${downPaymentPercent.toFixed(0)}% Down)`
                            : `High Default Risk (0% Down)`}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed">
                        {downPaymentPercent >= 60
                          ? `Down payment (₹${totals.received.toLocaleString("en-IN")}) covers wholesale purchase cost (COGS). Store capital is secured before delivery.`
                          : downPaymentPercent > 0
                          ? `Down payment is below the 60% wholesale threshold (₹${recommendedCogsDownPayment.toLocaleString("en-IN")}). Same-day physical delivery carries default risk without a guarantor or PDCs.`
                          : `Zero payment received today. Delivering furniture with 100% balance outstanding is prohibited by credit policy.`}
                      </p>
                    </div>
                  )}

                  {/* Cash Discount vs Installment Policy Warning */}
                  {totals.discount > 0 && totals.balance > 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-300">
                      <strong>⚠️ Price Policy Warning:</strong> A discount of {accountingMoney(totals.discount)} was given. If customer converted to installments, policy advises charging the standard SFEMI catalog rate (e.g. ₹13K) or enforcing at least 60% down payment ({accountingMoney(recommendedCogsDownPayment)}).
                    </div>
                  )}
                </div>
              )}

              {/* Installment Plan Calculator & Safeguards (When Balance > 0) */}
              {isCreditSale && (
                <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <Calculator className="h-3.5 w-3.5 text-primary" />
                      Collection Schedule ({safeCount}× · {collectionIntervalValue}{" "}
                      {collectionIntervalUnit === "MONTHS" ? "Mo" : "Days"})
                    </span>
                    <span className="text-xs font-mono font-semibold text-primary">
                      ~₹{monthlyEmi.toLocaleString("en-IN")}/part
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
                    {[
                      { label: "1 Mo", count: 1 },
                      { label: "3 Mo", count: 3 },
                      { label: "6 Mo", count: 6 },
                      { label: "12 Mo", count: 12 },
                    ].map((preset) => (
                      <button
                        key={preset.count}
                        type="button"
                        onClick={() => {
                          setTenureMonths(preset.count);
                          setInstallmentTermsApplied(false);
                        }}
                        className={`rounded-md border py-1 text-center text-xs transition ${
                          tenureMonths === preset.count
                            ? "border-primary bg-primary text-primary-foreground font-semibold"
                            : "border-border bg-background hover:bg-muted text-muted-foreground"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-3">
                    <label className="grid gap-0.5">
                      <span className="text-[10px] font-medium text-muted-foreground">Times (z)</span>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        value={tenureMonths}
                        onChange={(e) => {
                          setTenureMonths(Math.max(1, Math.min(60, Number(e.target.value || 1))));
                          setInstallmentTermsApplied(false);
                        }}
                        className="h-9 rounded border border-border bg-background px-2 text-xs sm:h-7"
                      />
                    </label>
                    <label className="grid gap-0.5">
                      <span className="text-[10px] font-medium text-muted-foreground">Every</span>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        value={collectionIntervalValue}
                        onChange={(e) => {
                          setCollectionIntervalValue(Math.max(1, Number(e.target.value || 30)));
                          setInstallmentTermsApplied(false);
                        }}
                        className="h-9 rounded border border-border bg-background px-2 text-xs sm:h-7"
                      />
                    </label>
                    <label className="grid gap-0.5">
                      <span className="text-[10px] font-medium text-muted-foreground">Unit</span>
                      <select
                        value={collectionIntervalUnit}
                        onChange={(e) => {
                          const unit = e.target.value as "DAYS" | "MONTHS";
                          setCollectionIntervalUnit(unit);
                          if (unit === "MONTHS" && collectionIntervalValue === 30) {
                            setCollectionIntervalValue(1);
                          } else if (unit === "DAYS" && collectionIntervalValue === 1) {
                            setCollectionIntervalValue(30);
                          }
                          setInstallmentTermsApplied(false);
                        }}
                        className="h-9 rounded border border-border bg-background px-1.5 text-xs sm:h-7"
                      >
                        <option value="DAYS">Days (30d)</option>
                        <option value="MONTHS">Months</option>
                      </select>
                    </label>
                  </div>

                  <div className="space-y-1 text-xs">
                    <div className="flex justify-between text-muted-foreground">
                      <span>Paid / Remaining:</span>
                      <strong className="text-foreground">
                        ₹{totals.received.toLocaleString("en-IN")} paid · ₹
                        {totals.balance.toLocaleString("en-IN")} ({safeCount}×)
                      </strong>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>First Due Date:</span>
                      <strong className="text-foreground">
                        {new Date(`${effectiveFirstDueDate}T00:00:00`).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                        })}
                      </strong>
                    </div>
                    {previewSchedule.length > 0 ? (
                      <div className="mt-1 max-h-24 overflow-y-auto rounded border border-border bg-background px-2 py-1 text-[11px] divide-y divide-border">
                        {previewSchedule.map((item) => (
                          <div key={item.part} className="flex justify-between py-0.5">
                            <span>
                              #{item.part} · {item.due_date}
                            </span>
                            <span className="font-semibold">₹{item.amount.toFixed(2)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  {/* Guarantor & Security Controls */}
                  <div className="space-y-2 border-t border-border pt-2 text-xs">
                    <div>
                      <span className="font-medium text-foreground">Guarantor Name & Phone</span>
                      <div className="grid grid-cols-2 gap-1.5 mt-1">
                        <input
                          type="text"
                          placeholder="Guarantor name"
                          value={guarantorName}
                          onChange={(e) => {
                            setGuarantorName(e.target.value);
                            setInstallmentTermsApplied(false);
                          }}
                          className="h-7 w-full rounded border border-border bg-background px-2 text-xs"
                        />
                        <input
                          type="text"
                          placeholder="Phone (10 digits)"
                          value={guarantorPhone}
                          onChange={(e) => {
                            setGuarantorPhone(e.target.value);
                            setInstallmentTermsApplied(false);
                          }}
                          className="h-7 w-full rounded border border-border bg-background px-2 text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <span className="font-medium text-foreground">Security Instrument</span>
                      <select
                        value={collateralType}
                        onChange={(e) => {
                          setCollateralType(
                            e.target.value as "AADHAAR_ELECTRICITY" | "PDC_CHEQUE" | "UPI_AUTOPAY" | "NONE",
                          );
                          setInstallmentTermsApplied(false);
                        }}
                        className="mt-1 h-7 w-full rounded border border-border bg-background px-2 text-xs"
                      >
                        <option value="AADHAAR_ELECTRICITY">Aadhaar + Electricity Bill (Home Verified)</option>
                        <option value="PDC_CHEQUE">Post-Dated Cheques (PDC)</option>
                        <option value="UPI_AUTOPAY">UPI Auto-pay / e-Mandate</option>
                        <option value="NONE">Unsecured / Trust Walk-in</option>
                      </select>
                    </div>

                    {collateralType !== "NONE" && (
                      <div>
                        <span className="font-medium text-foreground">
                          {collateralType === "UPI_AUTOPAY"
                            ? "Mandate Reference / UMN"
                            : collateralType === "PDC_CHEQUE"
                            ? "Cheque Numbers & Bank"
                            : "KYC Reference (Aadhaar / Meter ID)"}
                        </span>
                        <input
                          type="text"
                          value={collateralReference}
                          onChange={(e) => {
                            setCollateralReference(e.target.value);
                            setInstallmentTermsApplied(false);
                          }}
                          placeholder={
                            collateralType === "UPI_AUTOPAY"
                              ? "e.g. UMN: 12345678 / Razorpay sub_xxx"
                              : collateralType === "PDC_CHEQUE"
                              ? "e.g. Chq 000101 to 000106 - SBI"
                              : "e.g. Aadhaar last 4 / Meter Cons ID"
                          }
                          className="mt-1 h-7 w-full rounded border border-border bg-background px-2 text-xs font-mono"
                        />
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={applyInstallmentTerms}
                      className={`mt-1.5 w-full rounded-md border py-1.5 text-center text-xs transition ${
                        installmentTermsApplied
                          ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 font-semibold"
                          : "border-primary/40 bg-primary/10 text-primary font-medium hover:bg-primary/20"
                      }`}
                    >
                      {installmentTermsApplied ? "✓ Agreement & Terms Embedded" : "Embed Installment Agreement in Terms"}
                    </button>

                    {selectedCustomer?.id ? (
                      <a
                        href={`/admin/customers/${selectedCustomer.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1 flex items-center justify-center gap-1 rounded border border-border bg-muted/40 py-1 text-center text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground transition"
                      >
                        <span>📁 Upload Customer KYC & Collateral</span>
                        <span className="text-[10px]">↗</span>
                      </a>
                    ) : (
                      <p className="mt-1 text-[10px] text-muted-foreground text-center">
                        KYC/PDC documents can be uploaded to customer profile after creation.
                      </p>
                    )}
                  </div>
                </div>
              )}
              {validationErrors.length ? (
                <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  {validationErrors.map((entry) => (
                    <p key={entry}>{entry}</p>
                  ))}
                </div>
              ) : null}
              {createFormError ? (
                <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  {createFormError}
                </div>
              ) : null}
              <div className="mt-4 grid gap-2">
                <button
                  type="button"
                  onClick={() => void submitCreate()}
                disabled={submitting || submitBlocked}
                  className="motion-safe:transition-colors inline-flex h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground duration-150 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting ? "Saving..." : "Save Draft"}
                </button>
                <button
                  type="button"
                  onClick={() => void submitCreate()}
                disabled={submitting || submitBlocked}
                  className="motion-safe:transition-opacity inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground duration-150 hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting ? "Creating..." : "Create Direct Sale"}
                </button>
              </div>
            </section>
          </aside>
        </div>
        {sharedModals}
    </ERPPageShell>
    );
  }

  return (
    <ERPPageShell
      eyebrow="Admin Billing"
      title="Direct Sale Workspace"
      subtitle="Create retail bills from the full product catalog while keeping product base price, EMI contracts, billing discounts, and inventory requirements separate."
      helperNote="Product base price stays unchanged. Discount applies only to this direct-sale bill."
      helperTone="info"
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Billing", href: ROUTES.admin.billing },
        { label: "Direct Sale" },
      ]}
      actions={[
        {
          label: "Retail Invoices",
          href: buildAdminBillingInvoicesRoute({ source_type: "DIRECT_SALE" }),
          variant: "secondary",
        },
        {
          label: "Document Register",
          href: ROUTES.admin.billingRegister,
          variant: "secondary",
        },
        {
          label: "Reversal Center",
          href: ROUTES.admin.billingReversals,
          variant: "secondary",
        },
      ]}
      stats={
        salesLoading
          ? []
          : [
              { label: "Draft Sales", value: stats.draftSales, tone: "info" },
              { label: "Today Sales", value: stats.todaySales, tone: "success" },
              {
                label: "Delivery Hold",
                value: stats.deliveryHold,
                tone: stats.deliveryHold ? "warning" : "default",
              },
              {
                label: "Pending Stock Requirements",
                value: stats.pendingRequirements,
                tone: stats.pendingRequirements ? "warning" : "success",
              },
            ]
      }
      statusBadge={{ label: "Retail Billing", tone: "info" }}
    >
      <WorkspaceDirectory
        title="Billing route map"
        description="Move between retail sales, invoices, receipts, documents, and billing books without mixing direct-sale and EMI collection workflows."
        groups={BILLING_CONTROL_DIRECTORY_GROUPS}
      />

      <AccountingBridgeReadinessIndicator
        title="Direct sale invoice, receipt, return, and outstanding bridge mappings"
        eventKeys={["direct_sale_invoice", "direct_sale_receipt", "direct_sale_return", "direct_sale_outstanding"]}
      />

      <OperationalNextStepsPanel
        title="Direct Sale Workflow Guidance"
        context="Draft sale -> finalize/post invoice -> collect receivable -> resolve stock -> release delivery."
        state={guidanceSale?.operational_state || "NO_DIRECT_SALE"}
        blockers={guidanceSale?.blocking_reasons || []}
        nextActions={guidanceSale?.next_actions || []}
        relatedLinks={[
          {
            label: "Collections",
            href: guidanceSale?.id
              ? `${ROUTES.admin.financeCollect}?workflow=direct-sale&sale_id=${guidanceSale.id}`
              : `${ROUTES.admin.financeCollect}?workflow=direct-sale`,
          },
          { label: "Stock needs", href: ROUTES.admin.inventoryStockNeeds },
          { label: "Deliveries", href: ROUTES.admin.deliveries },
        ]}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Direct Sale Billing Desk</h2>
          <p className="text-sm text-muted-foreground">
            Build cash/upfront bills with line discounts and purchase requirements from real backend endpoints.
          </p>
        </div>
        <Link
          href={ROUTES.admin.billingDirectSaleCreate}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-95"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Create Direct Sale Invoice
        </Link>
      </div>

      {notice ? (
        <div
          role="status"
          aria-live="polite"
          className="motion-safe:transition-opacity rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 duration-150"
        >
          {notice}
        </div>
      ) : null}

      {returnEligibility ? (
        <WorkspaceSection
          title="View Return Eligibility"
          description="Settlement, delivery state, and returnable quantities from the backend return-eligibility endpoint."
        >
          <div className="grid gap-3 text-sm md:grid-cols-4">
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Sale</p>
              <p className="font-semibold">{returnEligibility.sale_no || `#${returnEligibility.direct_sale_id}`}</p>
              <p>{returnEligibility.sale_status}</p>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Invoice</p>
              <p className="font-semibold">{returnEligibility.invoice_no || "N/A"}</p>
              <p>{returnEligibility.invoice_status || "N/A"}</p>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Receipts</p>
              <p>Active {accountingMoney(returnEligibility.active_receipt_total)}</p>
              <p>Void {accountingMoney(returnEligibility.void_receipt_total)}</p>
            </div>
            <div className="rounded-lg border border-border p-3">
              <p className="text-xs text-muted-foreground">Allowed actions</p>
              <p className="font-semibold">{returnEligibility.allowed_actions.join(", ") || "View only"}</p>
              <p>Default stock {returnEligibility.default_stock_destination || "INSPECTION"}</p>
            </div>
          </div>
          <div className="ops-table-scroll mt-3 max-w-full overflow-x-auto rounded-lg border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/40 text-left">
                <tr>
                  <th className="px-3 py-2">Line</th>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Sold</th>
                  <th className="px-3 py-2">Returned</th>
                  <th className="px-3 py-2">Returnable</th>
                  <th className="px-3 py-2">Stock</th>
                </tr>
              </thead>
              <tbody>
                {returnEligibility.sold_lines.map((line) => (
                  <tr key={line.direct_sale_line_id} className="border-t">
                    <td className="px-3 py-2">{line.direct_sale_line_id}</td>
                    <td className="px-3 py-2">{line.description}</td>
                    <td className="px-3 py-2">{line.sold_quantity}</td>
                    <td className="px-3 py-2">{line.already_returned_quantity}</td>
                    <td className="px-3 py-2">{line.returnable_quantity || line.max_returnable_quantity}</td>
                    <td className="px-3 py-2">{line.original_sale_out_posted ? "SALE_OUT posted" : "SALE_OUT missing"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </WorkspaceSection>
      ) : null}

      {salesLoading ? (
        <DashboardGridSkeleton cards={4} className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200" />
      ) : null}

      {stockSyncNotice && (
        <div
          className={`flex items-center justify-between rounded-xl border p-4 text-sm font-medium ${
            stockSyncNotice.tone === "success"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
              : "border-destructive/30 bg-destructive/10 text-destructive"
          }`}
        >
          <div className="flex items-center gap-2">
            {stockSyncNotice.tone === "success" ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="h-5 w-5 text-destructive shrink-0" />
            )}
            <span>{stockSyncNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setStockSyncNotice(null)}
            className="text-xs opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      <WorkspaceSection
        title="Recent Direct Sales"
        description="Recent direct-sale bills, linked billing invoices, delivery hold state, customer snapshot, and amount."
      >
        <EnterpriseDataTable
          data={rows}
          columns={columns}
          loading={salesLoading}
          error={salesError}
          onRetry={() => void salesQuery.refetch()}
          emptyTitle="No direct-sale bills found"
          emptyDescription="Create a bill to start the retail direct-sale register."
        />
      </WorkspaceSection>

      <WorkspaceSection
        title="Pending Stock Requirements"
        description="Open direct-sale inventory requirement alerts created from out-of-stock bill lines."
      >
        <EnterpriseDataTable
          data={requirements}
          columns={[
            { key: "product_name", header: "Product" },
            { key: "required_quantity", header: "Required" },
            { key: "available_quantity", header: "Available" },
            { key: "shortage_quantity", header: "Shortage" },
            { key: "priority", header: "Priority" },
            { key: "status", header: "Status" },
            {
              key: "id",
              header: "Recheck",
              render: (row) => (
                <button
                  type="button"
                  disabled={recheckingRequirementId === row.id}
                  onClick={async () => {
                    setRecheckingRequirementId(row.id);
                    setCreateFormError(null);
                    try {
                      const payload = (await recheckStockNeed(row.id)) as {
                        recheck?: { outcome?: string; message?: string };
                        message?: string;
                      };
                      const msg = (payload?.message ?? payload?.recheck?.message ?? "").trim();
                      const oc = payload?.recheck?.outcome ?? "";
                      setNotice(
                        msg ||
                          (oc ? `Stock need recheck: ${oc}` : "Stock availability rechecked."),
                      );
                      await Promise.all([
                        requirementsQuery.refetch(),
                        salesQuery.refetch(),
                        queryClient.invalidateQueries({ queryKey: ["inventory", "stock-summary"], exact: false }),
                        queryClient.invalidateQueries({ queryKey: ["deliveries"], exact: false }),
                      ]);
                    } catch (err) {
                      setCreateFormError(
                        accountingErrorMessage(err, "Stock need recheck failed."),
                      );
                    } finally {
                      setRecheckingRequirementId(null);
                    }
                  }}
                  className="inline-flex h-8 items-center rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {recheckingRequirementId === row.id ? "…" : "Recheck stock"}
                </button>
              ),
            },
            { key: "created_at", header: "Created", render: (row) => accountingDate(row.created_at) },
          ]}
          loading={requirementsLoading}
          error={requirementsError}
          onRetry={() => void requirementsQuery.refetch()}
          emptyTitle="No pending inventory requirements"
          emptyDescription="Out-of-stock direct-sale lines will create requirement alerts here."
        />
      </WorkspaceSection>

      <DirectSaleCollectDrawer
        open={collectSaleId !== null}
        saleId={collectSaleId}
        onClose={() => setCollectSaleId(null)}
        onCollected={async () => {
          await salesQuery.refetch();
        }}
      />

      <AdminCancellationDialog
        open={cancelSaleTarget !== null}
        sourceType="DIRECT_SALE"
        sourceReference={cancelSaleTarget?.sale_no || `SALE-${cancelSaleTarget?.id || ""}`}
        currentStatus={cancelSaleTarget?.status || ""}
        affected={{
          invoices: true,
          receipts: Number(cancelSaleTarget?.active_receipt_total || 0) > 0,
          delivery: Boolean(cancelSaleTarget?.delivery_required),
          stock_requirements: true,
        }}
        financialImpactSummary={`Grand total ${accountingMoney(cancelSaleTarget?.grand_total || 0)} · Received ${accountingMoney(cancelSaleTarget?.received_total || 0)} · Balance ${accountingMoney(cancelSaleTarget?.balance_total || 0)}`}
        blockedReason={
          cancelSaleTarget?.status === "DELIVERED"
            ? "Delivered direct sales require return/reversal workflow before cancellation."
            : null
        }
        requiresReceiptReversal={Number(cancelSaleTarget?.active_receipt_total || 0) > 0}
        onClose={() => {
          if (!cancelSubmitting) setCancelSaleTarget(null);
        }}
        submitting={cancelSubmitting}
        confirmLabel="Confirm sale cancellation"
        onConfirm={async (payload) => {
          if (!cancelSaleTarget) return;
          setCancelSubmitting(true);
          try {
            await cancelDirectSale(cancelSaleTarget.id, {
              ...payload,
              reversal_policy: "REVERSE_RECEIPTS",
            });
            setNotice(`Direct sale ${cancelSaleTarget.sale_no || `#${cancelSaleTarget.id}`} cancelled with audit trail.`);
            setCancelSaleTarget(null);
            await salesQuery.refetch();
            await requirementsQuery.refetch();
          } catch (err) {
            throw new Error(accountingErrorMessage(err, "Direct sale cancellation failed."));
          } finally {
            setCancelSubmitting(false);
          }
        }}
      />

      {sharedModals}
    </ERPPageShell>
  );
}
