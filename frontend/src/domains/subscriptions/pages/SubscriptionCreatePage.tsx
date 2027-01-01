"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ActionButton from "@/components/ui/ActionButton";
import { apiFetch, toArray } from "@/lib/api";
import { formatPlanTypeLabel } from "@/lib/plan-labels";
import { ROUTES } from "@/lib/routes";
import CustomerSelector from "@/components/admin/customers/CustomerSelector";
import ProductSelector from "@/components/admin/products/ProductSelector";
import PartnerSelector from "@/components/admin/partners/PartnerSelector";
import type { CustomerRecord } from "@/services/customers";
import KycReadinessPanel from "@/domains/subscriptions/components/KycReadinessPanel";
import type { ContractKycReadiness } from "@/services/kyc-readiness";
import SignatureCanvas from "@/components/forms/SignatureCanvas";
const CustomerSignatureLinkModal = dynamic(
  () => import("@/components/contracts/CustomerSignatureLinkModal").then((m) => ({ default: m.CustomerSignatureLinkModal })),
  { ssr: false }
);
import { Barcode, BellRing, CheckCircle2, CreditCard, PackagePlus, ShieldCheck, Smartphone, Zap } from "lucide-react";
const MobileHandoverModal = dynamic(() => import("@/components/handover/MobileHandoverModal"), { ssr: false });
import { dataUrlToFile, type HandoverSessionType } from "@/services/mobile-handover";
import PassportPhotoStudio from "@/components/kyc/PassportPhotoStudio";
import AdminKycPersonalVerificationPanel from "@/components/kyc/AdminKycPersonalVerificationPanel";
import {
  extractProductCodeOrSku,
  playScanBeep,
  searchAdminBillingProducts,
  type BillingProductSearchRow,
} from "@/services/direct-sale-workspace";
import { useWorkflowLauncher } from "@/components/workflows/WorkflowProvider";
import QuickOpeningStockDrawer, {
  type QuickOpeningStockProduct,
  type StockPostedResult,
} from "@/components/inventory/QuickOpeningStockDrawer";
import { requestSelectionStockRefill } from "@/services/inventory-ops";
import AccessorySelectionPanel, { type AccessorySelectionResult } from "@/components/inventory/AccessorySelectionPanel";
import { fetchBillingAccessoryOptions, type ParentVariantOption } from "@/services/inventory";
import { listFinanceAccounts, type FinanceAccount } from "@/services/accounting";

type PlanType = "EMI" | "RENT" | "LEASE";
type SubscriptionCreateVariant = "page" | "drawer";

type CustomerOption = {
  id: number;
  name: string;
  phone: string;
  email?: string;
  kyc_status?: string;
  profile_photo_url?: string | null;
  signature_url?: string | null;
  signature_updated_at?: string | null;
  kyc_photo_verified?: boolean;
  kyc_signature_verified?: boolean;
  kyc_documents_verified?: boolean;
  kyc_reviewed_by_username?: string | null;
  kyc_reviewed_at?: string | null;
  kyc_verification_notes?: string;
};

export function isCustomerKycApproved(status?: string | null): boolean {
  if (!status) return false;
  const s = status.trim().toUpperCase();
  return s === "VERIFIED" || s === "APPROVED" || s === "EXCEPTION_APPROVED";
}

type ProductOption = {
  id: number;
  name: string;
  product_code?: string;
  sku?: string;
  unit_of_measure?: string;
  base_price?: string;
  category?: string;
  subcategory?: string;
  is_emi_enabled?: boolean;
  is_rent_enabled?: boolean;
  is_lease_enabled?: boolean;
  // Phase 2
  is_direct_sale_enabled?: boolean;
  stock_item_type?: string | null;
  lifecycle_status?: string;
  on_hand_qty?: string;
  reserved_qty?: string;
  available_qty?: string;
  reorder_level_qty?: string;
  is_low_stock?: boolean;
  recommended_refill_qty?: string;
  open_stock_needs_count?: number;
  stock_status?: "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK" | "FULLY_RESERVED";
};

export type ContractBasketItem = {
  id: string;
  product: ProductOption;
  quantity: number;
  unit_base_price: string;
  monthly_yield_percent: string;
  overstay_daily_yield_percent?: string;
  security_deposit_percent: string;
  security_deposit_amount?: string;
  is_accessory?: boolean;
  parent_item_id?: string | null;
  charge_mode?: "FREE" | "CHARGEABLE" | "";
};

export type ContractServiceBasketItem = {
  id: string;
  service_id: number;
  service_name: string;
  service_code: string;
  charge_mode: "FREE" | "CHARGEABLE";
  sale_price: string;
  tax_rate_percent?: string;
  hsn_sac_code?: string;
  parent_item_id?: string | null;
};

function billingRowToProductOption(row: BillingProductSearchRow): ProductOption {
  const inv = row.inventory_status;
  return {
    id: row.id,
    name: row.name,
    product_code: row.product_code || row.sku || undefined,
    base_price: row.base_price,
    category: row.category || undefined,
    subcategory: row.subcategory || undefined,
    is_emi_enabled: row.is_emi_enabled,
    is_rent_enabled: row.is_rent_enabled,
    is_lease_enabled: row.is_lease_enabled,
    is_direct_sale_enabled: row.is_direct_sale_enabled,
    stock_item_type: row.stock_item_type ?? null,
    lifecycle_status: row.lifecycle_status || undefined,
    on_hand_qty: inv?.on_hand,
    reserved_qty: inv?.reserved,
    available_qty: inv?.available,
    reorder_level_qty: inv?.reorder_level_qty,
    is_low_stock: inv?.is_low_stock,
    recommended_refill_qty: inv?.recommended_refill_qty,
    open_stock_needs_count: inv?.open_stock_needs_count,
    stock_status: inv
      ? !inv.is_in_stock
        ? "OUT_OF_STOCK"
        : inv.is_low_stock
          ? "LOW_STOCK"
          : "IN_STOCK"
      : undefined,
  };
}

type BatchOption = {
  id: number;
  batch_code?: string;
  status?: string;
  duration_months?: number;
  draw_day?: number;
  start_date?: string;
  available_slots?: number;
};

type LuckyIdOption = {
  id: number;
  lucky_number?: number;
  status?: string;
  batch?: number;
  assignable?: boolean;
  assignment_state?: string;
  assignment_note?: string;
};

type PartnerOption = {
  id: number;
  username?: string;
  phone?: string;
};

type CreatedSubscriptionResponse = {
  id: number;
  customer?: number;
  product?: number;
  partner?: number | null;
  batch?: number | null;
  lucky_id?: number | null;
  plan_type?: string;
  tenure_months?: number;
  start_date?: string;
  total_amount?: string;
  monthly_amount?: string;
  status?: string;
  rent_profile?: Record<string, unknown> | null;
  lease_profile?: Record<string, unknown> | null;
  documents?: Array<Record<string, unknown>>;
};

const LUCKY_PREVIEW_LIMIT = 12;

function money(value: string | number | null | undefined): string {
  return `₹${Number(value || 0).toFixed(2)}`;
}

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

function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Request failed.";
}

function parsePositiveInteger(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;

  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizePlanType(value: string | null): PlanType | null {
  const normalized = (value || "").trim().toUpperCase();
  if (normalized === "EMI") return "EMI";
  if (normalized === "RENT") return "RENT";
  if (normalized === "LEASE") return "LEASE";
  return null;
}

function isValidDateInput(value: string | null): value is string {
  if (!value) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

function normalizeCustomer(raw: Record<string, unknown>): CustomerOption {
  return {
    id: toNumber(raw.id),
    name: String(raw.name ?? ""),
    phone: String(raw.phone ?? ""),
    email: toOptionalString(raw.email),
    kyc_status: toOptionalString(raw.kyc_status),
    profile_photo_url: toOptionalString(raw.profile_photo_url ?? raw.profile_photo),
    signature_url: toOptionalString(raw.signature_url ?? raw.signature),
    signature_updated_at: toOptionalString(raw.signature_updated_at),
    kyc_photo_verified: typeof raw.kyc_photo_verified === "boolean" ? raw.kyc_photo_verified : undefined,
    kyc_signature_verified: typeof raw.kyc_signature_verified === "boolean" ? raw.kyc_signature_verified : undefined,
    kyc_documents_verified: typeof raw.kyc_documents_verified === "boolean" ? raw.kyc_documents_verified : undefined,
    kyc_reviewed_by_username: toOptionalString(raw.kyc_reviewed_by_username),
    kyc_reviewed_at: toOptionalString(raw.kyc_reviewed_at),
    kyc_verification_notes: toOptionalString(raw.kyc_verification_notes),
  };
}

function normalizeProduct(raw: Record<string, unknown>): ProductOption {
  return {
    id: toNumber(raw.id),
    name: String(raw.name ?? ""),
    product_code: toOptionalString(raw.product_code),
    base_price: toMoneyString(raw.base_price),
    category: toOptionalString(raw.category),
    subcategory: toOptionalString(raw.subcategory),
    is_emi_enabled:
      typeof raw.is_emi_enabled === "boolean" ? raw.is_emi_enabled : undefined,
    is_rent_enabled:
      typeof raw.is_rent_enabled === "boolean" ? raw.is_rent_enabled : undefined,
    is_lease_enabled:
      typeof raw.is_lease_enabled === "boolean" ? raw.is_lease_enabled : undefined,
    // Phase 2
    is_direct_sale_enabled:
      typeof raw.is_direct_sale_enabled === "boolean" ? raw.is_direct_sale_enabled : undefined,
    stock_item_type: toOptionalString(raw.stock_item_type ?? raw.item_type) ?? null,
    lifecycle_status: toOptionalString(raw.lifecycle_status),
  };
}

function normalizeBatch(raw: Record<string, unknown>): BatchOption {
  return {
    id: toNumber(raw.id),
    batch_code: toOptionalString(raw.batch_code),
    status: toOptionalString(raw.status),
    duration_months: toOptionalNumber(raw.duration_months),
    draw_day: toOptionalNumber(raw.draw_day),
    start_date: toOptionalString(raw.start_date),
    available_slots: toOptionalNumber(raw.available_slots),
  };
}

function normalizeLuckyId(raw: Record<string, unknown>): LuckyIdOption {
  return {
    id: toNumber(raw.id),
    lucky_number: toOptionalNumber(raw.lucky_number),
    status: toOptionalString(raw.status),
    batch: toOptionalNumber(raw.batch),
    assignable: typeof raw.assignable === "boolean" ? raw.assignable : undefined,
    assignment_state: toOptionalString(raw.assignment_state),
    assignment_note: toOptionalString(raw.assignment_note),
  };
}

function normalizePartner(raw: Record<string, unknown>): PartnerOption {
  return {
    id: toNumber(raw.id),
    username: toOptionalString(raw.username),
    phone: toOptionalString(raw.phone),
  };
}

function formatAvailableSlots(batch: BatchOption | null | undefined): string {
  if (!batch || typeof batch.available_slots !== "number") return "Slots unavailable";
  return `${batch.available_slots} slots open`;
}

function enabledPlanModes(product: ProductOption | null | undefined): string[] {
  if (!product) return [];

  const modes: string[] = [];
  if (product.is_emi_enabled) modes.push("EMI");
  if (product.is_rent_enabled) modes.push("RENT");
  if (product.is_lease_enabled) modes.push("LEASE");
  return modes;
}

function formatLuckyNumber(item: LuckyIdOption | null | undefined): string {
  const value = item?.lucky_number ?? item?.id;
  if (value == null) return "—";
  return `#${String(value).padStart(2, "0")}`;
}

function SectionCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="surface-panel-elevated rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="space-y-1">
        <h2 className="enterprise-section-title text-base">{title}</h2>
        <p className="text-sm leading-6 text-muted-foreground">{description}</p>
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function DetailValue({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 text-sm text-foreground">{value}</div>
    </div>
  );
}

function SearchPanel<T>({
  title,
  description,
  query,
  setQuery,
  onSearch,
  loading,
  selected,
  onClear,
  results,
  renderSelected,
  renderOption,
  onSelect,
  disabled = false,
  placeholder = "Search...",
  emptyTitle = "No results",
  emptyDescription = "No matching records were found.",
}: {
  title: string;
  description: string;
  query: string;
  setQuery: (value: string) => void;
  onSearch: () => void;
  loading: boolean;
  selected: T | null;
  onClear: () => void;
  results: T[];
  renderSelected: (item: T) => ReactNode;
  renderOption: (item: T) => ReactNode;
  onSelect: (item: T) => void;
  disabled?: boolean;
  placeholder?: string;
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-[var(--surface-card-elevated)] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.78)]">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onSearch();
            }
          }}
          placeholder={placeholder}
          disabled={disabled || loading}
          className="h-10 flex-1 rounded-xl border border-border bg-[var(--surface-card-elevated)] px-4 text-sm text-foreground outline-none shadow-[inset_0_1px_0_rgba(255,255,255,0.74)] transition focus:border-[var(--surface-border-strong)] focus:ring-2 focus:ring-[var(--ring)]/35 disabled:cursor-not-allowed disabled:opacity-60"
        />

        <ActionButton
          type="button"
          variant="primary"
          onClick={onSearch}
          disabled={disabled || loading}
        >
          {loading ? "Searching..." : "Search"}
        </ActionButton>
      </div>

      {selected ? (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>{renderSelected(selected)}</div>
            <ActionButton
              type="button"
              variant="outline"
              size="sm"
              onClick={onClear}
            >
              Clear
            </ActionButton>
          </div>
        </div>
      ) : null}

      {!selected && results.length > 0 ? (
        <div className="mt-4 space-y-2">
          {results.map((item, index) => (
            <button
              key={index}
              type="button"
              onClick={() => onSelect(item)}
              className="w-full rounded-xl border border-border bg-[var(--surface-card-elevated)] p-4 text-left transition hover:border-[var(--surface-border-strong)] hover:bg-[var(--surface-muted)]"
            >
              {renderOption(item)}
            </button>
          ))}
        </div>
      ) : null}

      {!selected && !loading && query.trim().length > 0 && results.length === 0 ? (
        <div className="mt-4">
          <ERPEmptyState title={emptyTitle} description={emptyDescription} />
        </div>
      ) : null}
    </div>
  );
}

export default function SubscriptionCreatePage({
  variant = "page",
  queryString,
  onCreated,
  mode = "create",
  subscriptionId,
}: {
  variant?: SubscriptionCreateVariant;
  queryString?: string;
  onCreated?: (subscriptionId: number) => void;
  mode?: "create" | "edit";
  subscriptionId?: number;
} = {}) {
  const router = useRouter();
  const isEditMode = mode === "edit" && Boolean(subscriptionId);
  const [activeBlockedError, setActiveBlockedError] = useState<string | null>(null);
  const [existingContractNumber, setExistingContractNumber] = useState<string | null>(null);
  const [contractLoadLoading, setContractLoadLoading] = useState(false);

  const runtimeSearchParams = useSearchParams();
  const searchParamKey = useMemo(() => {
    const raw = (queryString ?? "").trim();
    if (raw) return raw.replace(/^\?/, "");
    return runtimeSearchParams.toString();
  }, [queryString, runtimeSearchParams]);
  const luckyRequestSequence = useRef(0);
  const [planType, setPlanType] = useState<PlanType | null>(null);

  const [customer, setCustomer] = useState<CustomerOption | null>(null);
  const [product, setProduct] = useState<ProductOption | null>(null);
  const [contractItems, setContractItems] = useState<ContractBasketItem[]>([]);
  const [contractServices, setContractServices] = useState<ContractServiceBasketItem[]>([]);
  const [emiAccessoriesConfigured, setEmiAccessoriesConfigured] = useState(false);
  const [addProductSlot, setAddProductSlot] = useState<"top" | "bottom" | null>(null);
  const [basketRefillMsg, setBasketRefillMsg] = useState<Record<number, string>>({});
  const [basketRefillBusyId, setBasketRefillBusyId] = useState<number | null>(null);

  async function handleRequestBasketRefill(prod: ProductOption, qty: number) {
    setBasketRefillBusyId(prod.id);
    try {
      const res = await requestSelectionStockRefill({
        product_id: prod.id,
        channel: "CONTRACT",
        requested_quantity: Math.max(1, qty).toFixed(3),
        customer_id: customer?.id ?? null,
        note: `Refill requested for contract item ${prod.name}.`,
      });
      setBasketRefillMsg((prev) => ({
        ...prev,
        [prod.id]: res.message || "Refill sent to Admin.",
      }));
    } catch (err) {
      setProductNotice(toErrorMessage(err));
    } finally {
      setBasketRefillBusyId(null);
    }
  }
  const [contractAccPanel, setContractAccPanel] = useState<{
    basketItemId: string;
    productId: number;
    parentQuantity: number;
    defaultOpenSetup?: boolean;
  } | null>(null);
  const [batch, setBatch] = useState<BatchOption | null>(null);
  const [luckyId, setLuckyId] = useState<LuckyIdOption | null>(null);
  const [partner, setPartner] = useState<PartnerOption | null>(null);

  let workflowLauncher: ReturnType<typeof useWorkflowLauncher> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    workflowLauncher = useWorkflowLauncher();
  } catch {
    // Outside WorkflowProvider
  }

  const [stockDrawer, setStockDrawer] = useState<{
    open: boolean;
    product: QuickOpeningStockProduct | null;
  }>({ open: false, product: null });
  const [productNotice, setProductNotice] = useState<string | null>(null);

  const handleStockPosted = (result: StockPostedResult) => {
    // 1. If currently selected product matches, update real-time stock
    setProduct((curr) => {
      if (!curr || curr.id !== result.productId) return curr;
      return {
        ...curr,
        available_qty: String(result.newAvailableQty),
        on_hand_qty: String(result.newAvailableQty),
        stock_status: result.newAvailableQty > 0 ? "IN_STOCK" : "OUT_OF_STOCK",
      };
    });

    // 2. If any basket item matches, update its product stock
    setContractItems((prevItems) =>
      prevItems.map((itm) => {
        if (itm.product.id !== result.productId) return itm;
        return {
          ...itm,
          product: {
            ...itm.product,
            available_qty: String(result.newAvailableQty),
            on_hand_qty: String(result.newAvailableQty),
            stock_status: result.newAvailableQty > 0 ? "IN_STOCK" : "OUT_OF_STOCK",
          },
        };
      })
    );
  };

  useEffect(() => {
    function handleGlobalStockPosted(event: Event) {
      const customEvent = event as CustomEvent;
      const detail = customEvent.detail as StockPostedResult;
      if (detail && detail.productId) {
        handleStockPosted(detail);
      }
    }

    window.addEventListener("opening-stock-posted", handleGlobalStockPosted);
    return () => window.removeEventListener("opening-stock-posted", handleGlobalStockPosted);
  }, []);

  useEffect(() => {
    function handlePimSaved(event: Event) {
      const customEvent = event as CustomEvent;
      const saved = customEvent.detail;
      if (!saved || !saved.id) return;
      const savedType = String(saved.product_type || saved.item_type || saved.stock_item_type || "FINISHED_GOOD").toUpperCase();
      if (savedType === "ACCESSORY" || savedType === "RAW_MATERIAL" || savedType === "SERVICE") {
        setProductNotice(
          `"${saved.name}" was saved as ${savedType}. Attach accessories/services to a Finished Good via Variants & Accessories rather than selecting them standalone.`
        );
        return;
      }
      const newOption: ProductOption = {
        id: saved.id,
        name: saved.name,
        product_code: saved.product_code || saved.sku || undefined,
        base_price: saved.base_price,
        category: saved.category || undefined,
        subcategory: saved.subcategory || undefined,
        is_emi_enabled: true,
        is_rent_enabled: true,
        is_lease_enabled: true,
        is_direct_sale_enabled: true,
        lifecycle_status: "ACTIVE",
        available_qty: "0",
        on_hand_qty: "0",
        stock_status: "OUT_OF_STOCK",
      };
      setProduct(newOption);
      setProductNotice(`Product "${saved.name}" created. You can now add opening stock or select batch.`);
    }

    window.addEventListener("pim-product-saved", handlePimSaved);
    return () => window.removeEventListener("pim-product-saved", handlePimSaved);
  }, []);

  function addProductToBasket(item: ProductOption) {
    const newId = `item-${item.id}-${Date.now()}`;
    let targetBasketId = newId;
    let targetQty = 1;

    setContractItems((prev) => {
      const existingIndex = prev.findIndex((p) => !p.is_accessory && p.product.id === item.id);
      if (existingIndex >= 0) {
        targetBasketId = prev[existingIndex].id;
        targetQty = prev[existingIndex].quantity + 1;
        return prev.map((p, idx) =>
          idx === existingIndex ? { ...p, quantity: targetQty } : p
        );
      }
      const newItem: ContractBasketItem = {
        id: newId,
        product: item,
        quantity: 1,
        unit_base_price: item.base_price || "0.00",
        monthly_yield_percent: yieldRatePercent || "5.00",
        security_deposit_percent: securityDepositPercent || "20.00",
        is_accessory: false,
        parent_item_id: null,
        charge_mode: "",
      };
      return [...prev, newItem];
    });
    if (!product) {
      setProduct(item);
    }
    setAddProductSlot(null);

    void fetchBillingAccessoryOptions(item.id)
      .then((res) => {
        if (res && res.has_options) {
          setContractAccPanel({
            basketItemId: targetBasketId,
            productId: item.id,
            parentQuantity: targetQty,
          });
        }
      })
      .catch(() => {
        // Ignore if no options
      });
  }

  function handleContractAccessoryConfirm(result: AccessorySelectionResult) {
    if (!contractAccPanel) return;
    const parentBasketId = contractAccPanel.basketItemId;
    setContractAccPanel(null);
    if (isEmiPlan) {
      setEmiAccessoriesConfigured(true);
    }

    setContractItems((prev) => {
      const parentItem = prev.find((it) => it.id === parentBasketId);
      const baseYield = parentItem?.monthly_yield_percent || yieldRatePercent || "5.00";
      const baseDeposit = parentItem?.security_deposit_percent || securityDepositPercent || "20.00";

      const accItems: ContractBasketItem[] = result.accessories.map((acc, idx) => ({
        id: `acc-${acc.productId}-${Date.now()}-${idx}`,
        product: {
          id: acc.productId,
          name: acc.variantLabel && acc.variantLabel !== acc.productName
            ? `${acc.productName} (${acc.variantLabel})`
            : acc.productName,
          product_code: acc.sku || acc.productCode,
          sku: acc.sku,
          base_price: acc.salePrice,
          unit_of_measure: acc.unitOfMeasure,
        },
        quantity: Math.max(1, Math.round(Number(acc.quantity || 1))),
        unit_base_price: acc.chargeMode === "FREE" ? "0.00" : Number(acc.salePrice || 0).toFixed(2),
        monthly_yield_percent: baseYield,
        security_deposit_percent: baseDeposit,
        is_accessory: true,
        parent_item_id: parentBasketId,
        charge_mode: acc.chargeMode,
      }));

      const cleaned = prev.filter((it) => it.parent_item_id !== parentBasketId);
      const parentIdx = cleaned.findIndex((it) => it.id === parentBasketId);
      const insertAt = parentIdx >= 0 ? parentIdx + 1 : cleaned.length;
      return [...cleaned.slice(0, insertAt), ...accItems, ...cleaned.slice(insertAt)];
    });

    setContractServices((prev) => {
      const cleaned = prev.filter((svc) => svc.parent_item_id !== parentBasketId);
      const mappedSvcs: ContractServiceBasketItem[] = result.services.map((svc, idx) => ({
        id: `svc-${svc.serviceId}-${Date.now()}-${idx}`,
        service_id: svc.serviceId,
        service_name: svc.serviceName,
        service_code: svc.serviceCode,
        charge_mode: svc.chargeMode,
        sale_price: svc.chargeMode === "FREE" ? "0.00" : Number(svc.salePrice || 0).toFixed(2),
        tax_rate_percent: svc.taxRatePercent,
        hsn_sac_code: svc.hsnSacCode,
        parent_item_id: parentBasketId,
      }));
      return [...cleaned, ...mappedSvcs];
    });
  }

  function removeProductFromBasket(id: string) {
    setContractItems((prev) => {
      const next = prev.filter((it) => it.id !== id && it.parent_item_id !== id);
      if (next.length > 0) {
        setProduct(next[0].product);
      } else {
        setProduct(null);
      }
      return next;
    });
    setContractServices((prev) => prev.filter((svc) => svc.parent_item_id !== id));
  }

  function updateBasketQuantity(id: string, qty: number) {
    const clamped = Math.max(1, qty);
    setContractItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, quantity: clamped } : it))
    );
  }

  function updateBasketUnitPrice(id: string, price: string) {
    setContractItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, unit_base_price: price } : it))
    );
  }

  function updateBasketYield(id: string, yieldPct: string) {
    setContractItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, monthly_yield_percent: yieldPct } : it))
    );
  }

  function updateBasketOverstayDailyYield(id: string, dailyPct: string) {
    setContractItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, overstay_daily_yield_percent: dailyPct } : it))
    );
  }

  function updateBasketDepositPercent(id: string, depositPct: string) {
    setContractItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, security_deposit_percent: depositPct, security_deposit_amount: undefined } : it))
    );
  }

  function updateBasketDepositAmount(id: string, depositAmt: string) {
    setContractItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, security_deposit_amount: depositAmt } : it))
    );
  }

  function applyGlobalYieldToAll(yieldPct: string) {
    setContractItems((prev) =>
      prev.map((it) => ({ ...it, monthly_yield_percent: yieldPct }))
    );
  }

  function applyGlobalDepositToAll(depositPct: string) {
    setContractItems((prev) =>
      prev.map((it) => ({ ...it, security_deposit_percent: depositPct, security_deposit_amount: undefined }))
    );
  }

  const [securityDepositPercent, setSecurityDepositPercent] = useState("20");
  const [leaseBuyoutAmount, setLeaseBuyoutAmount] = useState("");
  const [ownershipTransferAllowed, setOwnershipTransferAllowed] = useState(false);
  const [handoverNotes, setHandoverNotes] = useState("");
  const [vanNumber, setVanNumber] = useState("");
  const [transportBoyName, setTransportBoyName] = useState("");
  const [transportBoyPhone, setTransportBoyPhone] = useState("");
  const [vanFare, setVanFare] = useState("");
  const [transportNotes, setTransportNotes] = useState("");
  const [contractTermsSnapshot, setContractTermsSnapshot] = useState("");
  const [yieldRatePercent, setYieldRatePercent] = useState("5.00");
  const [depositPaymentOption, setDepositPaymentOption] = useState<"FULL" | "PARTIAL">("FULL");
  const [depositBufferDays, setDepositBufferDays] = useState("30");
  const [depositDueDate, setDepositDueDate] = useState(new Date().toISOString().slice(0, 10));
  const [collectionStartDate, setCollectionStartDate] = useState("");
  const [handoverDate, setHandoverDate] = useState("");
  const [expectedReturnDate, setExpectedReturnDate] = useState("");
  const [overstayDaysBasis, setOverstayDaysBasis] = useState("30");
  const [initialDepositPayment, setInitialDepositPayment] = useState("");
  const [depositFinanceAccountId, setDepositFinanceAccountId] = useState<string>("");
  const [depositPaymentMethod, setDepositPaymentMethod] = useState<"CASH" | "UPI" | "BANK_TRANSFER" | "CARD" | "CHEQUE">("CASH");
  const [depositReferenceNo, setDepositReferenceNo] = useState("");
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [loadingFinanceAccounts, setLoadingFinanceAccounts] = useState(false);

  useEffect(() => {
    let isMounted = true;
    setLoadingFinanceAccounts(true);
    listFinanceAccounts({ is_active: 1, page_size: 100, for_payment_collection: "true" })
      .then((res) => {
        if (!isMounted) return;
        const accounts = Array.isArray(res) ? res : res.results || [];
        setFinanceAccounts(accounts);
        if (accounts.length > 0) {
          const defaultAcc = accounts.find((a) => a.kind === "CASH" && a.collection_ready !== false) || accounts[0];
          if (defaultAcc) {
            setDepositFinanceAccountId(String(defaultAcc.id));
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (isMounted) setLoadingFinanceAccounts(false);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [signatureFile, setSignatureFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [signaturePreview, setSignaturePreview] = useState<string | null>(null);
  const [photoInputMode, setPhotoInputMode] = useState<"passport" | "upload">("passport");
  const [signatureInputMode, setSignatureInputMode] = useState<"draw" | "upload">("upload");
  const [idDocType, setIdDocType] = useState<string>("AADHAAR");
  const [idDocFile, setIdDocFile] = useState<File | null>(null);
  const [rentAgreementFile, setRentAgreementFile] = useState<File | null>(null);
  const [rentDocSyncedToProfile, setRentDocSyncedToProfile] = useState(false);
  const [kycReadinessRefreshKey, setKycReadinessRefreshKey] = useState(0);

  const [docUploadBusy, setDocUploadBusy] = useState(false);
  const [docUploadError, setDocUploadError] = useState<string | null>(null);

  const handlePhotoChange = (file: File | null) => {
    setPhotoFile(file);
    setDocUploadError(null);
    if (photoPreview && photoPreview.startsWith("blob:")) {
      URL.revokeObjectURL(photoPreview);
    }
    if (file) {
      setPhotoPreview(URL.createObjectURL(file));
    } else {
      setPhotoPreview(null);
    }
  };

  const handleSignatureFileChange = (file: File | null) => {
    setSignatureFile(file);
    setDocUploadError(null);
    if (signaturePreview && signaturePreview.startsWith("blob:")) {
      URL.revokeObjectURL(signaturePreview);
    }
    if (file) {
      setSignaturePreview(URL.createObjectURL(file));
    } else {
      setSignaturePreview(null);
    }
  };

  const handleSignatureCanvasChange = (file: File | null, dataUrl: string | null) => {
    setSignatureFile(file);
    setDocUploadError(null);
    if (signaturePreview && signaturePreview.startsWith("blob:")) {
      URL.revokeObjectURL(signaturePreview);
    }
    setSignaturePreview(dataUrl);
  };

  const handleClearSignature = () => {
    if (signaturePreview && signaturePreview.startsWith("blob:")) {
      URL.revokeObjectURL(signaturePreview);
    }
    setSignatureFile(null);
    setSignaturePreview(null);
  };

  // customerQuery / customerResults / customerLoading removed – handled by CustomerSelector
  const [productQuery, setProductQuery] = useState("");
  const [batchQuery, setBatchQuery] = useState("");
  const [luckyQuery, setLuckyQuery] = useState("");
  const [partnerQuery, setPartnerQuery] = useState("");

  const [productResults, setProductResults] = useState<ProductOption[]>([]);
  const [batchResults, setBatchResults] = useState<BatchOption[]>([]);
  const [luckyResults, setLuckyResults] = useState<LuckyIdOption[]>([]);
  const [partnerResults, setPartnerResults] = useState<PartnerOption[]>([]);
  const [availableLuckyCount, setAvailableLuckyCount] = useState<number | null>(null);

  const [productLoading, setProductLoading] = useState(false);
  const [batchLoading, setBatchLoading] = useState(false);
  const [luckyLoading, setLuckyLoading] = useState(false);
  const [partnerLoading, setPartnerLoading] = useState(false);

  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [manualTenureMonths, setManualTenureMonths] = useState("12");

  const [kycReadiness, setKycReadiness] = useState<ContractKycReadiness | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [globalLoadingLabel, setGlobalLoadingLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prefillMessages, setPrefillMessages] = useState<string[]>([]);
  const [success, setSuccess] = useState<CreatedSubscriptionResponse | null>(null);
  const [signatureModalOpen, setSignatureModalOpen] = useState(false);
  const [mobileHandoverConfig, setMobileHandoverConfig] = useState<{
    sessionType: HandoverSessionType;
    title: string;
  } | null>(null);
  const [remoteCaptureNotice, setRemoteCaptureNotice] = useState<string | null>(null);

  // Hydrate full customer profile media & KYC verification flags whenever a customer is selected
  useEffect(() => {
    if (!customer?.id) return;
    let cancelled = false;
    apiFetch<Record<string, unknown>>(`/admin/customers/${customer.id}/`)
      .then((payload) => {
        if (cancelled) return;
        const normalized = normalizeCustomer(payload);
        setCustomer((prev) => (prev && prev.id === normalized.id ? { ...prev, ...normalized } : prev));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [customer?.id]);

  // Quick Barcode / QR Code Scanner State
  const [quickScanCode, setQuickScanCode] = useState("");
  const [quickScanLoading, setQuickScanLoading] = useState(false);
  const [quickScanStatus, setQuickScanStatus] = useState<{
    tone: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const quickScanInputRef = useRef<HTMLInputElement>(null);

  const leadContext = useMemo(() => {
    const params = new URLSearchParams(searchParamKey);
    const lead = (params.get("lead") || "").trim();
    const leadName = (params.get("lead_name") || "").trim();
    const leadPhone = (params.get("lead_phone") || "").trim();
    const leadCity = (params.get("lead_city") || "").trim();
    const leadNotes =
      (params.get("lead_notes") || "").trim() || (params.get("notes") || "").trim();
    const leadProduct =
      (params.get("lead_product_name") || "").trim() ||
      (params.get("product_name") || "").trim() ||
      (params.get("interested_product") || "").trim();

    if (!lead && !leadName && !leadPhone && !leadCity && !leadNotes && !leadProduct) {
      return null;
    }

    return {
      lead,
      leadName,
      leadPhone,
      leadCity,
      leadNotes,
      leadProduct,
    };
  }, [searchParamKey]);

  const customerCreateHref = useMemo(() => {
    if (!leadContext) return "/admin/customers/create";

    const params = new URLSearchParams();
    if (leadContext.lead) params.set("lead", leadContext.lead);
    if (leadContext.leadName) params.set("name", leadContext.leadName);
    if (leadContext.leadPhone) params.set("phone", leadContext.leadPhone);
    if (leadContext.leadCity) params.set("city", leadContext.leadCity);
    if (leadContext.leadNotes) params.set("notes", leadContext.leadNotes);
    if (product?.id) params.set("product", String(product.id));
    if (product?.name) params.set("product_name", product.name);
    if (product?.product_code) params.set("product_code", product.product_code);
    if (leadContext.leadProduct && !product?.name) {
      params.set("interested_product", leadContext.leadProduct);
    }

    return `/admin/customers/create?${params.toString()}`;
  }, [leadContext, product?.id, product?.name, product?.product_code]);

  const canonicalSelfHref = useMemo(() => {
    const canonicalPath =
      planType === "RENT"
        ? ROUTES.admin.subscriptionsRentCreate
        : planType === "LEASE"
          ? ROUTES.admin.subscriptionsLeaseCreate
          : ROUTES.admin.subscriptionsAdvanceEmiCreate;
    return searchParamKey ? `${canonicalPath}?${searchParamKey}` : canonicalPath;
  }, [planType, searchParamKey]);

  const returnToLeadHref = useMemo(() => {
    if (!success || !leadContext?.lead) return null;

    const params = new URLSearchParams();
    if (success.customer) params.set("converted_customer", String(success.customer));
    params.set("converted_subscription", String(success.id));
    return `/admin/leads/${leadContext.lead}?${params.toString()}`;
  }, [leadContext?.lead, success]);

  const isEmiPlan = planType === "EMI";
  const isRentPlan = planType === "RENT";
  const isLeasePlan = planType === "LEASE";
  const isDrawer = variant === "drawer";

  const tenureMonths = useMemo(() => {
    if (isEmiPlan) {
      return Number(batch?.duration_months ?? 0);
    }
    return Number(manualTenureMonths || 0);
  }, [isEmiPlan, batch?.duration_months, manualTenureMonths]);

  const contractServicesTotal = useMemo(() => {
    return contractServices.reduce(
      (acc, svc) => acc + (svc.charge_mode === "FREE" ? 0 : Number(svc.sale_price || 0)),
      0
    );
  }, [contractServices]);

  const totalProductBaseValue = useMemo(() => {
    const itemsBase =
      contractItems.length > 0
        ? contractItems.reduce(
            (acc, it) => acc + it.quantity * (Number(it.unit_base_price) || 0),
            0
          )
        : Number(product?.base_price ?? 0);
    if (isEmiPlan) {
      return itemsBase + contractServicesTotal;
    }
    return itemsBase;
  }, [contractItems, product?.base_price, isEmiPlan, contractServicesTotal]);

  const monthlyAmount = useMemo(() => {
    if (!tenureMonths || tenureMonths <= 0) return "0.00";
    if (isRentPlan || isLeasePlan) {
      if (contractItems.length > 0) {
        const totalRent = contractItems.reduce((acc, it) => {
          const yieldPct =
            Number(it.monthly_yield_percent) || Number(yieldRatePercent) || 5.0;
          const lineBase = it.quantity * (Number(it.unit_base_price) || 0);
          return acc + (lineBase * yieldPct) / 100;
        }, 0);
        return totalRent.toFixed(2);
      }
      const yieldRateNumber = Number(yieldRatePercent);
      if (Number.isFinite(yieldRateNumber) && yieldRateNumber > 0) {
        return ((totalProductBaseValue * yieldRateNumber) / 100).toFixed(2);
      }
      return "0.00";
    }
    return (totalProductBaseValue / tenureMonths).toFixed(2);
  }, [
    totalProductBaseValue,
    tenureMonths,
    isRentPlan,
    isLeasePlan,
    yieldRatePercent,
    contractItems,
  ]);

  const totalAmount = useMemo(() => {
    if (isRentPlan || isLeasePlan) {
      return Number(monthlyAmount) * tenureMonths;
    }
    return totalProductBaseValue;
  }, [isRentPlan, isLeasePlan, monthlyAmount, tenureMonths, totalProductBaseValue]);

  const depositPercentNumber = useMemo(() => {
    const parsed = Number(securityDepositPercent);
    return Number.isFinite(parsed) ? parsed : 0;
  }, [securityDepositPercent]);

  const securityDepositAmount = useMemo(() => {
    if (isRentPlan || isLeasePlan) {
      if (contractItems.length > 0) {
        const totalDeposit = contractItems.reduce((acc, it) => {
          const lineBase = it.quantity * (Number(it.unit_base_price) || 0);
          if (it.security_deposit_amount && !isNaN(Number(it.security_deposit_amount))) {
            return acc + Number(it.security_deposit_amount);
          }
          const depPct = Number(it.security_deposit_percent) || Number(securityDepositPercent) || 20.0;
          return acc + (lineBase * depPct) / 100;
        }, 0);
        return totalDeposit.toFixed(2);
      }
    }
    const percent = depositPercentNumber;
    if (!percent || percent <= 0) return "0.00";
    return ((totalProductBaseValue * percent) / 100).toFixed(2);
  }, [
    isRentPlan,
    isLeasePlan,
    contractItems,
    securityDepositPercent,
    depositPercentNumber,
    totalProductBaseValue,
  ]);

  const effectiveDepositPercent = useMemo(() => {
    if (totalProductBaseValue <= 0) return securityDepositPercent;
    const depAmt = Number(securityDepositAmount) || 0;
    return ((depAmt / totalProductBaseValue) * 100).toFixed(1);
  }, [totalProductBaseValue, securityDepositAmount, securityDepositPercent]);

  const productModes = useMemo(() => enabledPlanModes(product), [product]);
  const luckyPreviewLabel = useMemo(() => {
    if (!batch || availableLuckyCount == null) return null;
    if (availableLuckyCount <= 0) {
      return "No available SFEMI IDs remain in this batch.";
    }

    const previewNumbers = luckyResults
      .slice(0, LUCKY_PREVIEW_LIMIT)
      .map((item) =>
        item.lucky_number != null
          ? `#${String(item.lucky_number).padStart(2, "0")}`
          : `#${item.id}`
      );

    if (luckyId) {
      return `${availableLuckyCount} SFEMI IDs are currently available in ${batch.batch_code || `Batch #${batch.id}`}.`;
    }

    if (previewNumbers.length === 0) {
      return `${availableLuckyCount} SFEMI IDs are currently available in ${batch.batch_code || `Batch #${batch.id}`}. Leave SFEMI ID blank to auto-assign the next available row.`;
    }

    return `${availableLuckyCount} SFEMI IDs are currently available in ${batch.batch_code || `Batch #${batch.id}`}. Leave SFEMI ID blank to auto-assign the next available row, or quick-pick from ${previewNumbers.join(", ")}.`;
  }, [availableLuckyCount, batch, luckyId, luckyResults]);

  const canSubmit = useMemo(() => {
    if (!planType) return false;
    if (!customer || !startDate) return false;
    if (!tenureMonths || tenureMonths <= 0) return false;
    if (isEmiPlan) {
      if (!product || !batch) return false;
    } else {
      const hasProducts = contractItems.length > 0 || Boolean(product);
      if (!hasProducts) return false;
      if (contractItems.length > 0) {
        const effDep = Number(effectiveDepositPercent) || 0;
        if (effDep < 0 || effDep > 100) return false;
        const anyDisabled = contractItems.some((it) => {
          if (it.is_accessory || Boolean(it.parent_item_id)) return false;
          return isRentPlan ? !it.product.is_rent_enabled : !it.product.is_lease_enabled;
        });
        if (anyDisabled) return false;
        const anyInvalid = contractItems.some((it) => {
          if (it.is_accessory || Boolean(it.parent_item_id)) {
            if (it.charge_mode === "FREE" || Number(it.unit_base_price || 0) === 0) {
              return false;
            }
          }
          const y = Number(it.monthly_yield_percent);
          const d = Number(it.security_deposit_percent);
          return isNaN(y) || y <= 0 || isNaN(d) || d < 0;
        });
        if (anyInvalid) return false;
      } else {
        if (depositPercentNumber < 0 || depositPercentNumber > 100) return false;
        const yieldRateNumber = Number(yieldRatePercent);
        if (!Number.isFinite(yieldRateNumber) || yieldRateNumber <= 0) return false;
        if (product) {
          if (isRentPlan && !product.is_rent_enabled) return false;
          if (isLeasePlan && !product.is_lease_enabled) return false;
        }
      }
    }
    return true;
  }, [
    planType,
    customer,
    startDate,
    tenureMonths,
    isEmiPlan,
    product,
    batch,
    contractItems,
    effectiveDepositPercent,
    depositPercentNumber,
    yieldRatePercent,
    isRentPlan,
    isLeasePlan,
  ]);

  /**
   * Every structural reason the submit buttons are disabled, in the same order
   * the form asks for them. Without this the buttons just grey out silently and
   * the operator has no way to tell which field is at fault.
   */
  const submitBlockers = useMemo(() => {
    const blockers: string[] = [];
    if (!planType) blockers.push("Choose a plan type.");
    if (!customer) blockers.push("Select a customer.");
    if (isEmiPlan) {
      if (!product) {
        blockers.push("Select a product for EMI.");
      }
      if (!batch) blockers.push("Select an EMI batch.");
    } else {
      if (contractItems.length === 0 && !product) {
        blockers.push(
          `Attach at least one furniture product for this ${isRentPlan ? "RENT" : "LEASE"} contract.`
        );
      } else if (contractItems.length > 0) {
        contractItems.forEach((it) => {
          const isAttachedAccessory = Boolean(it.is_accessory || it.parent_item_id);
          if (!isAttachedAccessory) {
            if (isRentPlan && !it.product.is_rent_enabled) {
              blockers.push(`"${it.product.name}" is not enabled for RENT.`);
            }
            if (isLeasePlan && !it.product.is_lease_enabled) {
              blockers.push(`"${it.product.name}" is not enabled for LEASE.`);
            }
          }
          if (isAttachedAccessory && (it.charge_mode === "FREE" || Number(it.unit_base_price || 0) === 0)) {
            return;
          }
          const y = Number(it.monthly_yield_percent);
          if (isNaN(y) || y <= 0) {
            blockers.push(`"${it.product.name}" has an invalid yield rate (must be > 0%).`);
          }
          const d = Number(it.security_deposit_percent);
          if (isNaN(d) || d < 0) {
            blockers.push(`"${it.product.name}" has an invalid deposit % (cannot be negative).`);
          }
        });
        const effDep = Number(effectiveDepositPercent) || 0;
        if (effDep < 0 || effDep > 100) {
          blockers.push(`Effective security deposit must be between 0% and 100% (currently ${effDep}%).`);
        }
      } else if (product) {
        if (isRentPlan && !product.is_rent_enabled) {
          blockers.push(`"${product.name}" is not enabled for RENT.`);
        }
        if (isLeasePlan && !product.is_lease_enabled) {
          blockers.push(`"${product.name}" is not enabled for LEASE.`);
        }
        if (depositPercentNumber < 0 || depositPercentNumber > 100) {
          blockers.push(
            `Security deposit must be between 0% and 100% (currently ${depositPercentNumber || 0}%).`
          );
        }
        const yieldRateNumber = Number(yieldRatePercent);
        if (!Number.isFinite(yieldRateNumber) || yieldRateNumber <= 0) {
          blockers.push("Yield rate must be greater than zero.");
        }
      }
    }
    if (!startDate) blockers.push("Set a start date.");
    if (!tenureMonths || tenureMonths <= 0) blockers.push("Tenure must be at least 1 month.");
    if (!photoFile && !customer?.profile_photo_url) blockers.push("Customer photo is required.");
    if (!signatureFile && !customer?.signature_url) {
      blockers.push("Customer signature is required (draw on screen, upload, or use stored party signature).");
    }

    if ((isRentPlan || isLeasePlan) && customer) {
      const isApprovedKyc =
        isCustomerKycApproved(customer.kyc_status) ||
        Boolean(kycReadiness?.can_activate) ||
        Boolean(kycReadiness?.kyc_verified) ||
        Boolean(idDocFile);
      if (!isApprovedKyc) {
        blockers.push(
          "Customer KYC must be verified/approved (or an ID document uploaded) before activating a Rent or Lease contract."
        );
      }

      // Supporting residential proof is required for Rent and Lease contracts
      const hasResidentialProof =
        Boolean(rentAgreementFile) ||
        Boolean(kycReadiness?.can_activate) ||
        Boolean(kycReadiness?.present_documents?.includes("ADDRESS_PROOF")) ||
        Boolean(kycReadiness?.required_documents?.some((r) => r.code === "ADDRESS_PROOF" && r.present));
      if (!hasResidentialProof) {
        blockers.push(
          "Supporting residential proof (Rent Agreement or Tenancy document) must be provided for Rent & Lease contract activation."
        );
      }
    }
    return blockers;
  }, [
    planType,
    customer,
    isEmiPlan,
    product,
    batch,
    contractItems,
    effectiveDepositPercent,
    isRentPlan,
    isLeasePlan,
    depositPercentNumber,
    yieldRatePercent,
    startDate,
    tenureMonths,
    photoFile,
    signatureFile,
    idDocFile,
    rentAgreementFile,
    kycReadiness,
  ]);

  // For RENT/LEASE, the activate path is gated on KYC readiness from the backend.
  // If gating is disabled server-side, readiness.can_activate will be true anyway.
  const canActivate = useMemo(() => {
    if (!canSubmit) return false;
    if (isEmiPlan) return canSubmit;
    const isApprovedKyc =
      isCustomerKycApproved(customer?.kyc_status) ||
      Boolean(kycReadiness?.can_activate) ||
      Boolean(kycReadiness?.kyc_verified) ||
      Boolean(idDocFile);
    if (!isApprovedKyc) return false;
    if (kycReadiness && !kycReadiness.can_activate && !idDocFile && !isApprovedKyc) return false;
    return true;
  }, [canSubmit, isEmiPlan, kycReadiness, idDocFile, customer]);

  // Save as Draft is always allowed when the form structure is complete (no KYC gate).
  const canSaveAsDraft = useMemo(() => {
    if (isEmiPlan) return false;
    if (!customer || !startDate) return false;
    if (contractItems.length === 0 && !product) return false;
    if (!tenureMonths || tenureMonths <= 0) return false;
    if (contractItems.length > 0) {
      const anyDisabled = contractItems.some((it) => {
        if (it.is_accessory || Boolean(it.parent_item_id)) return false;
        return isRentPlan ? !it.product.is_rent_enabled : !it.product.is_lease_enabled;
      });
      if (anyDisabled) return false;
      const anyInvalid = contractItems.some((it) => {
        if (it.is_accessory || Boolean(it.parent_item_id)) {
          if (it.charge_mode === "FREE" || Number(it.unit_base_price || 0) === 0) {
            return false;
          }
        }
        const y = Number(it.monthly_yield_percent);
        const d = Number(it.security_deposit_percent);
        return isNaN(y) || y <= 0 || isNaN(d) || d < 0;
      });
      if (anyInvalid) return false;
    } else if (product) {
      if (isRentPlan && !product.is_rent_enabled) return false;
      if (isLeasePlan && !product.is_lease_enabled) return false;
      if (depositPercentNumber < 0 || depositPercentNumber > 100) return false;
    }
    return true;
  }, [
    isEmiPlan,
    customer,
    startDate,
    contractItems,
    product,
    tenureMonths,
    depositPercentNumber,
    isRentPlan,
    isLeasePlan,
  ]);

  function nextLuckyRequestToken(): number {
    luckyRequestSequence.current += 1;
    return luckyRequestSequence.current;
  }

  async function handleQuickScanSubmit(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const raw = quickScanCode.trim();
    if (!raw) return;

    const cleanCode = extractProductCodeOrSku(raw);
    if (!cleanCode) return;

    setQuickScanLoading(true);
    setQuickScanStatus(null);

    try {
      const payload = await searchAdminBillingProducts({
        q: cleanCode,
        include_inventory: true,
        page_size: 10,
      });

      if (!payload.results || payload.results.length === 0) {
        playScanBeep(false);
        setQuickScanStatus({
          tone: "error",
          message: `No product found matching "${cleanCode}". Please verify code, SKU, or barcode.`,
        });
        setQuickScanLoading(false);
        return;
      }

      const matched =
        payload.results.find(
          (p) =>
            p.product_code?.toLowerCase() === cleanCode.toLowerCase() ||
            p.sku?.toLowerCase() === cleanCode.toLowerCase()
        ) || payload.results[0];

      const option = billingRowToProductOption(matched);

      if (isRentPlan || isLeasePlan) {
        addProductToBasket(option);
        playScanBeep(true);
        setQuickScanStatus({
          tone: "success",
          message: `✓ Added to contract: ${matched.name} (${matched.product_code || matched.sku || ""})`,
        });
      } else {
        // SFEMI Advance EMI
        nextLuckyRequestToken();
        setProduct(option);
        setError(null);
        setSuccess(null);
        playScanBeep(true);
        setQuickScanStatus({
          tone: "success",
          message: `✓ Selected product: ${matched.name} (${matched.product_code || matched.sku || ""})`,
        });
      }
      setQuickScanCode("");
      setTimeout(() => quickScanInputRef.current?.focus(), 50);
    } catch (err) {
      playScanBeep(false);
      setQuickScanStatus({
        tone: "error",
        message: err instanceof Error ? err.message : "Scanning failed. Please try again.",
      });
    } finally {
      setQuickScanLoading(false);
    }
  }

  async function runProductSearch() {
    if (!productQuery.trim()) return;
    setProductLoading(true);
    setError(null);
    try {
      const payload = await apiFetch(`/admin/products/search/?q=${encodeURIComponent(productQuery.trim())}`);
      const normalized = toArray<Record<string, unknown>>(payload).map(normalizeProduct);
      const filtered = normalized.filter((item) => {
        // Phase 2: filter out DISCONTINUED products from selector
        if (item.lifecycle_status === "DISCONTINUED") return false;
        if (isEmiPlan) return Boolean(item.is_emi_enabled);
        if (isRentPlan) return Boolean(item.is_rent_enabled);
        if (isLeasePlan) return Boolean(item.is_lease_enabled);
        return true;
      });
      setProductResults(filtered);
    } catch (err) {
      setError(toErrorMessage(err));
      setProductResults([]);
    } finally {
      setProductLoading(false);
    }
  }

  // Phase 2: debounce auto-search on productQuery changes (300ms)
  useEffect(() => {
    if (!productQuery.trim()) return;
    const timer = setTimeout(() => {
      void runProductSearch();
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productQuery]);

  async function runBatchSearch() {
    if (!batchQuery.trim()) return;
    setBatchLoading(true);
    setError(null);
    try {
      const payload = await apiFetch<unknown>(
        `/admin/batches/?q=${encodeURIComponent(batchQuery.trim())}`
      );
      const rows = toArray<Record<string, unknown>>(payload)
        .map(normalizeBatch)
        .filter((item) => (item.status || "").toUpperCase() === "OPEN");
      setBatchResults(rows);
    } catch (err) {
      setError(toErrorMessage(err));
      setBatchResults([]);
    } finally {
      setBatchLoading(false);
    }
  }

  async function loadLuckyAvailability(
    batchId: number,
    query = "",
    options?: { previewOnly?: boolean; requestToken?: number }
  ) {
    const payload = await apiFetch<Record<string, unknown>>(
      `/admin/lucky-ids/available/?batch_id=${encodeURIComponent(String(batchId))}`
    );
    const allRows = toArray<Record<string, unknown>>(payload)
      .map(normalizeLuckyId)
      .filter((item) => item.assignable !== false);
    const trimmedQuery = query.trim();
    const filteredRows = trimmedQuery
      ? allRows.filter((item) =>
          String(item.lucky_number ?? item.id).includes(trimmedQuery)
        )
      : allRows;

    if (
      typeof options?.requestToken === "number" &&
      options.requestToken !== luckyRequestSequence.current
    ) {
      return;
    }

    setAvailableLuckyCount(
      typeof payload.count === "number" ? payload.count : allRows.length
    );
    setLuckyResults(
      options?.previewOnly && !trimmedQuery
        ? filteredRows.slice(0, LUCKY_PREVIEW_LIMIT)
        : filteredRows
    );
  }

  async function runLuckySearch() {
    if (!batch?.id) {
      setError("Select an open batch before searching SFEMI IDs.");
      return;
    }

    setLuckyLoading(true);
    setError(null);
    try {
      await loadLuckyAvailability(batch.id, luckyQuery, {
        requestToken: nextLuckyRequestToken(),
      });
    } catch (err) {
      setError(toErrorMessage(err));
      setAvailableLuckyCount(null);
      setLuckyResults([]);
    } finally {
      setLuckyLoading(false);
    }
  }

  async function runPartnerSearch() {
    if (!partnerQuery.trim()) return;
    setPartnerLoading(true);
    setError(null);
    try {
      const payload = await apiFetch(`/admin/partners/search/?q=${encodeURIComponent(partnerQuery.trim())}`);
      const normalized = toArray<Record<string, unknown>>(payload).map(normalizePartner);
      setPartnerResults(normalized);
    } catch (err) {
      setError(toErrorMessage(err));
      setPartnerResults([]);
    } finally {
      setPartnerLoading(false);
    }
  }

  useEffect(() => {
    if (!isEditMode || !subscriptionId) return;

    let cancelled = false;
    async function loadExistingContract() {
      setContractLoadLoading(true);
      setGlobalLoadingLabel("Loading existing contract data...");
      setError(null);
      try {
        const data = await apiFetch<Record<string, unknown>>(`/admin/subscriptions/${subscriptionId}/`);
        if (cancelled) return;

        const contractStatus = String(data.status || "");
        const termsLocked = Boolean(data.terms_locked_at);
        const preActivationStatuses = ["DRAFT", "REQUESTED", "PENDING_APPROVAL", "APPROVED"];
        const contractNo = String(data.subscription_number || `SUB-${subscriptionId}`);
        setExistingContractNumber(contractNo);

        if (!preActivationStatuses.includes(contractStatus) || termsLocked) {
          setActiveBlockedError(
            `Contract ${contractNo} is already activated (Status: ${contractStatus}). Financial terms are locked and cannot be directly edited. Changes must be processed through Contract Amendments.`
          );
          return;
        }

        const rawPlan = String(data.plan_type || "EMI").toUpperCase();
        const pType: PlanType = rawPlan === "RENT" ? "RENT" : rawPlan === "LEASE" ? "LEASE" : "EMI";
        setPlanType(pType);

        if (data.customer) {
          setCustomer({
            id: Number(data.customer),
            name: String(data.customer_name || `Customer #${data.customer}`),
            phone: String(data.customer_phone || ""),
          });
        }

        if (data.start_date) {
          setStartDate(String(data.start_date));
        }

        if (data.tenure_months) {
          setManualTenureMonths(String(data.tenure_months));
        }

        if (data.partner) {
          setPartner({
            id: Number(data.partner),
            username: String(data.partner_name || `Partner #${data.partner}`),
            phone: String(data.partner_phone || ""),
          });
        }

        if (pType === "EMI") {
          const rawSelAcc = Array.isArray(data.selected_accessories)
            ? (data.selected_accessories as Record<string, unknown>[])
            : [];
          const accTotal = rawSelAcc.reduce(
            (sum, acc) => sum + (Number(acc.total_base_price || 0) || 0),
            0
          );
          const inferredMainBase =
            rawSelAcc.length > 0
              ? Math.max(0, Number(data.total_amount || 0) - accTotal).toFixed(2)
              : String(data.total_amount || "0.00");

          if (data.product) {
            const emiMainProd: ProductOption = {
              id: Number(data.product),
              name: String(data.product_name || `Product #${data.product}`),
              product_code: String(data.product_code || ""),
              base_price: inferredMainBase,
              is_emi_enabled: true,
            };
            setProduct(emiMainProd);
            const mainBasketId = `emi-${emiMainProd.id}`;
            const hydratedAccs: ContractBasketItem[] = rawSelAcc.map((acc, idx) => ({
              id: `acc-${acc.product_id || idx}-${Date.now()}-${idx}`,
              product: {
                id: Number(acc.product_id),
                name: String(acc.product_name || `Accessory #${acc.product_id}`),
                product_code: String(acc.sku || acc.product_code || ""),
                sku: String(acc.sku || ""),
                base_price: String(acc.unit_base_price || "0.00"),
              },
              quantity: Math.max(1, Number(acc.quantity || 1)),
              unit_base_price: String(acc.unit_base_price || "0.00"),
              monthly_yield_percent: yieldRatePercent || "5.00",
              security_deposit_percent: securityDepositPercent || "20.00",
              is_accessory: true,
              parent_item_id: mainBasketId,
              charge_mode:
                String(acc.charge_mode || "").toUpperCase() === "FREE" ||
                String(acc.charge_mode || "").toUpperCase() === "INCLUDED"
                  ? "FREE"
                  : "CHARGEABLE",
            }));
            setContractItems([
              {
                id: mainBasketId,
                product: emiMainProd,
                quantity: 1,
                unit_base_price: inferredMainBase,
                monthly_yield_percent: yieldRatePercent || "5.00",
                security_deposit_percent: securityDepositPercent || "20.00",
                is_accessory: false,
                parent_item_id: null,
                charge_mode: "",
              },
              ...hydratedAccs,
            ]);
            setEmiAccessoriesConfigured(rawSelAcc.length > 0);
          }
          if (data.batch) {
            setBatch({
              id: Number(data.batch),
              batch_code: String(data.batch_code || `Batch #${data.batch}`),
              duration_months: Number(data.tenure_months || 0),
              status: String(data.batch_status || "OPEN"),
            });
          }
          if (data.lucky_id) {
            setLuckyId({
              id: Number(data.lucky_id),
              lucky_number: Number(data.lucky_number ?? 0),
              status: "ASSIGNED",
            });
          }
        } else {
          // RENT or LEASE
          if (Array.isArray(data.contract_items) && data.contract_items.length > 0) {
            const items: ContractBasketItem[] = (data.contract_items as Record<string, unknown>[]).map((it, idx) => ({
              id: it.id ? `item-${it.id}` : `item-${it.product_id || idx}-${Date.now()}`,
              product: {
                id: Number(it.product_id || it.product),
                name: String(it.product_name || `Product #${it.product_id}`),
                product_code: String(it.product_code || ""),
                base_price: String(it.unit_base_price || "0.00"),
                is_rent_enabled: true,
                is_lease_enabled: true,
              },
              quantity: Number(it.quantity || 1),
              unit_base_price: String(it.unit_base_price || "0.00"),
              monthly_yield_percent: String(it.monthly_yield_percent || "5.00"),
              overstay_daily_yield_percent:
                it.overstay_daily_yield_percent != null
                  ? String(it.overstay_daily_yield_percent)
                  : undefined,
              security_deposit_percent: String(it.security_deposit_percent || "20.00"),
              security_deposit_amount: it.security_deposit_amount ? String(it.security_deposit_amount) : undefined,
              is_accessory: Boolean(it.is_accessory),
              parent_item_id: it.parent_item ? `item-${it.parent_item}` : null,
              charge_mode: (it.charge_mode as "FREE" | "CHARGEABLE" | "") || "",
            }));
            setContractItems(items);
            if (items.length > 0) {
              setProduct(items[0].product);
            }
          } else if (data.product) {
            setProduct({
              id: Number(data.product),
              name: String(data.product_name || `Product #${data.product}`),
              product_code: String(data.product_code || ""),
              base_price: String(data.total_amount || "0.00"),
              is_rent_enabled: true,
              is_lease_enabled: true,
            });
          }

          const rawSelectedServices = (
            Array.isArray(data.selected_services)
              ? data.selected_services
              : Array.isArray((data.product_snapshot as Record<string, unknown> | null)?.selected_services)
                ? ((data.product_snapshot as Record<string, unknown>).selected_services as unknown[])
                : []
          ) as Record<string, unknown>[];
          if (rawSelectedServices.length > 0) {
            setContractServices(
              rawSelectedServices.map((svc, idx) => ({
                id: `svc-init-${svc.service_id || idx}-${Date.now()}`,
                service_id: Number(svc.service_id || 0),
                service_name: String(svc.service_name || `Service #${svc.service_id}`),
                service_code: String(svc.service_code || ""),
                charge_mode: String(svc.charge_mode || "FREE").toUpperCase() === "CHARGEABLE" ? "CHARGEABLE" : "FREE",
                sale_price: String(svc.sale_price || "0.00"),
                tax_rate_percent: String(svc.tax_rate_percent || "0.00"),
                hsn_sac_code: String(svc.hsn_sac_code || ""),
                parent_item_id: null,
              }))
            );
          }

          const prof = (pType === "RENT" ? data.rent_profile : data.lease_profile) as Record<string, unknown> | null;
          if (prof) {
            if (prof.security_deposit_percent) setSecurityDepositPercent(String(prof.security_deposit_percent));
            if (prof.monthly_yield_percent) setYieldRatePercent(String(prof.monthly_yield_percent));
            if (prof.collection_start_date) setCollectionStartDate(String(prof.collection_start_date).slice(0, 10));
            if (prof.overstay_days_basis != null) setOverstayDaysBasis(String(prof.overstay_days_basis));
            if (prof.handover_notes) setHandoverNotes(String(prof.handover_notes));
            if (prof.contract_terms_snapshot) setContractTermsSnapshot(String(prof.contract_terms_snapshot));
            if (pType === "LEASE") {
              if (prof.buyout_amount != null) setLeaseBuyoutAmount(String(prof.buyout_amount));
              if (prof.ownership_transfer_allowed != null) setOwnershipTransferAllowed(Boolean(prof.ownership_transfer_allowed));
            }
          }

          const cd = data.contract_dates as Record<string, unknown> | null;
          if (cd) {
            if (cd.collection_start_date) setCollectionStartDate(String(cd.collection_start_date).slice(0, 10));
            if (cd.handover_date) setHandoverDate(String(cd.handover_date).slice(0, 10));
            if (cd.expected_return_date) setExpectedReturnDate(String(cd.expected_return_date).slice(0, 10));
            if (cd.overstay_days_basis != null) setOverstayDaysBasis(String(cd.overstay_days_basis));
          }

          const snap = data.pricing_snapshot as Record<string, unknown> | null;
          if (snap) {
            if (snap.deposit_payment_option) setDepositPaymentOption(snap.deposit_payment_option as "FULL" | "PARTIAL");
            if (snap.deposit_buffer_days) setDepositBufferDays(String(snap.deposit_buffer_days));
            if (snap.deposit_due_date) setDepositDueDate(String(snap.deposit_due_date).slice(0, 10));
            if (snap.collection_start_date) setCollectionStartDate(String(snap.collection_start_date).slice(0, 10));
            if (snap.handover_date) setHandoverDate(String(snap.handover_date).slice(0, 10));
            if (snap.expected_return_date) setExpectedReturnDate(String(snap.expected_return_date).slice(0, 10));
            if (snap.initial_deposit_payment != null) setInitialDepositPayment(String(snap.initial_deposit_payment));
            if (snap.deposit_finance_account_id) setDepositFinanceAccountId(String(snap.deposit_finance_account_id));
            if (snap.deposit_payment_method) setDepositPaymentMethod(snap.deposit_payment_method as any);
            if (snap.deposit_reference_no) setDepositReferenceNo(String(snap.deposit_reference_no));
          }
          if (data.van_number) setVanNumber(String(data.van_number));
          if (data.transport_boy_name) setTransportBoyName(String(data.transport_boy_name));
          if (data.transport_boy_phone) setTransportBoyPhone(String(data.transport_boy_phone));
          if (data.van_fare && Number(data.van_fare) > 0) setVanFare(String(data.van_fare));
          if (data.transport_notes) setTransportNotes(String(data.transport_notes));
        }
      } catch (err) {
        if (!cancelled) {
          setError(toErrorMessage(err));
        }
      } finally {
        if (!cancelled) {
          setContractLoadLoading(false);
          setGlobalLoadingLabel(null);
        }
      }
    }

    void loadExistingContract();

    return () => {
      cancelled = true;
    };
  }, [isEditMode, subscriptionId]);

  useEffect(() => {
    if (isEditMode) return;
    let cancelled = false;
    const params = new URLSearchParams(searchParamKey);

    const customerParam = params.get("customer");
    const productParam = params.get("product");
    const partnerParam = params.get("partner");
    const batchParam = params.get("batch");
    const luckyParam = params.get("lucky_id") || params.get("lucky");
    const planTypeParam = params.get("plan_type") || params.get("plan");
    const startDateParam = params.get("start_date");

    const hasPrefillParams =
      customerParam ||
      productParam ||
      partnerParam ||
      batchParam ||
      luckyParam ||
      planTypeParam ||
      startDateParam;

    if (!hasPrefillParams) {
      setPrefillMessages([]);
      return () => {
        cancelled = true;
      };
    }

    async function applyPrefills() {
      const messages: string[] = [];

      setError(null);
      setSuccess(null);
      setGlobalLoadingLabel("Loading requested prefill context...");

      const resolvedPlanType = normalizePlanType(planTypeParam);
      if (planTypeParam) {
        if (resolvedPlanType) {
          setPlanType(resolvedPlanType);
          if (resolvedPlanType !== "EMI") {
            nextLuckyRequestToken();
            setBatch(null);
            setLuckyId(null);
            setBatchResults([]);
            setLuckyResults([]);
            setLuckyQuery("");
            setAvailableLuckyCount(null);
          }
        } else {
          messages.push(
            `Plan prefill "${planTypeParam}" was ignored because it is not a supported plan type.`
          );
        }
      }

      if (startDateParam) {
        if (isValidDateInput(startDateParam)) {
          setStartDate(startDateParam);
        } else {
          messages.push(
            `Start date prefill "${startDateParam}" was ignored because it is not a valid YYYY-MM-DD date.`
          );
        }
      }

      const customerId = parsePositiveInteger(customerParam);
      if (customerParam) {
        if (!customerId) {
          messages.push(
            `Customer prefill "${customerParam}" was ignored because it is not a valid customer id.`
          );
        } else {
          try {
            const payload = await apiFetch<Record<string, unknown>>(
              `/admin/customers/${customerId}/`
            );
            if (!cancelled) {
              const normalized = normalizeCustomer(payload);
              setCustomer(normalized);
              // CustomerSelector manages its own query/results state
            }
          } catch {
            messages.push(
              `Customer #${customerId} could not be loaded, so the customer prefill was not applied.`
            );
          }
        }
      }

      const productId = parsePositiveInteger(productParam);
      if (productParam) {
        if (!productId) {
          messages.push(
            `Product prefill "${productParam}" was ignored because it is not a valid product id.`
          );
        } else {
          try {
            const payload = await apiFetch<Record<string, unknown>>(
              `/admin/products/${productId}/`
            );
            if (!cancelled) {
              const normalized = normalizeProduct(payload);
              const pStockType = String(normalized.stock_item_type || "FINISHED_GOOD").toUpperCase();
              if (pStockType === "ACCESSORY" || pStockType === "RAW_MATERIAL" || pStockType === "SERVICE") {
                messages.push(
                  `"${normalized.name}" cannot be selected standalone in contracts because it is classified as ${pStockType}.`
                );
              } else {
                // The search picker already filters by plan mode; the prefill path
                // must apply the same rule or the form silently blocks every submit.
                const modeOk = isEmiPlan
                  ? normalized.is_emi_enabled !== false
                  : isRentPlan
                    ? Boolean(normalized.is_rent_enabled)
                    : isLeasePlan
                      ? Boolean(normalized.is_lease_enabled)
                      : true;
                if (!modeOk) {
                  messages.push(
                    `"${normalized.name}" was not applied because it is not enabled for ${planType} contracts. Enable ${planType} on the product, or pick another product.`
                  );
                } else {
                  setProduct(normalized);
                  setProductQuery(
                    normalized.product_code
                      ? `${normalized.name} ${normalized.product_code}`
                      : normalized.name
                  );
                  setProductResults([]);
                }
              }
            }
          } catch {
            messages.push(
              `Product #${productId} could not be loaded, so the product prefill was not applied.`
            );
          }
        }
      }

      const partnerId = parsePositiveInteger(partnerParam);
      if (partnerParam) {
        if (!partnerId) {
          messages.push(
            `Partner prefill "${partnerParam}" was ignored because it is not a valid partner id.`
          );
        } else {
          try {
            const payload = await apiFetch<Record<string, unknown>>(
              `/admin/partners/${partnerId}/`
            );
            if (!cancelled) {
              const normalized = normalizePartner(payload);
              setPartner(normalized);
              setPartnerQuery(
                normalized.phone
                  ? `${normalized.username || `Partner #${normalized.id}`} ${normalized.phone}`
                  : normalized.username || `Partner #${normalized.id}`
              );
              setPartnerResults([]);
            }
          } catch {
            messages.push(
              `Partner #${partnerId} could not be loaded, so the partner prefill was not applied.`
            );
          }
        }
      }

      const effectivePlanType = resolvedPlanType ?? "EMI";
      const batchId = parsePositiveInteger(batchParam);
      if (batchParam) {
        if (effectivePlanType !== "EMI") {
          messages.push(
            "Batch prefill was ignored because batch linkage only applies to EMI subscriptions."
          );
        } else if (!batchId) {
          messages.push(
            `Batch prefill "${batchParam}" was ignored because it is not a valid batch id.`
          );
        } else {
          try {
            const payload = await apiFetch<Record<string, unknown>>(
              `/admin/batches/${batchId}/`
            );
            if (!cancelled) {
              const normalized = normalizeBatch(payload);
              if ((normalized.status || "").toUpperCase() !== "OPEN") {
                messages.push(
                  `Batch #${batchId} was loaded but not applied because only OPEN batches are allowed for EMI contract creation.`
                );
              } else {
                setBatch(normalized);
                setBatchQuery(normalized.batch_code || `Batch #${normalized.id}`);
                setBatchResults([]);
              }
            }
          } catch {
            messages.push(
              `Batch #${batchId} could not be loaded, so the batch prefill was not applied.`
            );
          }
        }
      }

      const luckyIdValue = luckyParam;
      const luckyIdParam = parsePositiveInteger(luckyIdValue);
      if (luckyIdValue) {
        if (effectivePlanType !== "EMI") {
          messages.push(
            "SFEMI ID prefill was ignored because SFEMI ID allocation only applies to EMI subscriptions."
          );
        } else if (!luckyIdParam) {
          messages.push(
            `SFEMI ID prefill "${luckyIdValue}" was ignored because it is not a valid SFEMI ID.`
          );
        } else {
          try {
            const payload = await apiFetch<Record<string, unknown>>(
              `/admin/lucky-ids/${luckyIdParam}/`
            );
            if (!cancelled) {
              const normalized = normalizeLuckyId(payload);
              if (batchId && normalized.batch && normalized.batch !== batchId) {
                messages.push(
                  `Lucky ID #${luckyIdParam} was loaded but not applied because it does not belong to batch #${batchId}.`
                );
              } else {
                setLuckyId(normalized);
                setLuckyQuery(
                  normalized.lucky_number != null
                    ? String(normalized.lucky_number)
                    : String(normalized.id)
                );
                setLuckyResults([]);
              }
            }
          } catch {
            messages.push(
              `Lucky ID #${luckyIdParam} could not be loaded, so the SFEMI ID prefill was not applied.`
            );
          }
        }
      }

      if (!cancelled) {
        setPrefillMessages(messages);
        setGlobalLoadingLabel(null);
      }
    }

    void applyPrefills();

    return () => {
      cancelled = true;
    };
  }, [searchParamKey]);

  useEffect(() => {
    if (!isEmiPlan || !batch?.id) {
      setAvailableLuckyCount(null);
      setLuckyResults([]);
      return;
    }

    const batchId = batch.id;
    let cancelled = false;

    async function warmLuckyPreview() {
      setLuckyLoading(true);
      try {
        await loadLuckyAvailability(batchId, "", {
          previewOnly: true,
          requestToken: nextLuckyRequestToken(),
        });
      } catch (err) {
        if (!cancelled) {
          setError(toErrorMessage(err));
          setAvailableLuckyCount(null);
          setLuckyResults([]);
        }
      } finally {
        if (!cancelled) {
          setLuckyLoading(false);
        }
      }
    }

    void warmLuckyPreview();

    return () => {
      cancelled = true;
    };
  }, [batch?.id, isEmiPlan]);

  function resetForFreshCreate() {
    nextLuckyRequestToken();
    setPlanType(null);
    setCustomer(null);
    setKycReadiness(null);
    setProduct(null);
    setBatch(null);
    setLuckyId(null);
    setPartner(null);

    // customerQuery/customerResults managed by CustomerSelector
    setProductQuery("");
    setBatchQuery("");
    setLuckyQuery("");
    setPartnerQuery("");

    setProductResults([]);
    setBatchResults([]);
    setLuckyResults([]);
    setPartnerResults([]);
    setAvailableLuckyCount(null);

    setStartDate(new Date().toISOString().slice(0, 10));
    setCollectionStartDate("");
    setHandoverDate("");
    setExpectedReturnDate("");
    setOverstayDaysBasis("30");
    setManualTenureMonths("12");

    setPhotoFile(null);
    setSignatureFile(null);
    setPhotoPreview(null);
    setSignaturePreview(null);
    setIdDocFile(null);
    setRentAgreementFile(null);

    setError(null);
    setSuccess(null);
  }

  async function prepareNextWithSameSetup() {
    nextLuckyRequestToken();
    setCustomer(null);
    setLuckyId(null);

    // customerQuery/customerResults managed by CustomerSelector
    setLuckyQuery("");

    setLuckyResults([]);

    setError(null);
    setSuccess(null);

    if (isEmiPlan && batch?.id) {
      setLuckyLoading(true);
      try {
        await loadLuckyAvailability(batch.id, "", {
          previewOnly: true,
          requestToken: nextLuckyRequestToken(),
        });
      } catch (err) {
        setError(toErrorMessage(err));
        setAvailableLuckyCount(null);
        setLuckyResults([]);
      } finally {
        setLuckyLoading(false);
      }
    } else {
      setAvailableLuckyCount(null);
    }
  }

  async function handleSubmit(options?: { saveAsDraft?: boolean }) {
    const asDraft = options?.saveAsDraft ?? false;
    setError(null);
    setSuccess(null);
    setDocUploadError(null);

    if (!customer) {
      setError("Customer is required.");
      return;
    }

    if (isEmiPlan) {
      if (!product) {
        setError("Product is required for EMI subscription.");
        return;
      }
      if (!batch) {
        setError("Batch is required for EMI subscription.");
        return;
      }
    } else {
      if (contractItems.length === 0 && !product) {
        setError(`Please attach at least one furniture product for this ${planType} contract.`);
        return;
      }
    }

    if (!startDate) {
      setError("Start date is required.");
      return;
    }

    if (!tenureMonths || tenureMonths <= 0) {
      setError("Tenure must be greater than zero.");
      return;
    }

    if (!isEmiPlan) {
      const depCheck = contractItems.length > 0 ? Number(effectiveDepositPercent) : depositPercentNumber;
      if (depCheck < 0 || depCheck > 100) {
        setError(`Security deposit percent must be between 0 and 100 (currently ${depCheck}%).`);
        return;
      }
    }

    setSubmitting(true);
    setGlobalLoadingLabel(
      isEditMode
        ? `Updating ${planType} contract...`
        : isEmiPlan
          ? "Creating subscription and applying contract rules..."
          : asDraft
            ? `Saving ${planType} contract as draft...`
            : `Creating ${planType} contract and generating contract PDF...`
    );

    try {
      let created: CreatedSubscriptionResponse;

      const buildContractItemsPayload = () =>
        (isRentPlan || isLeasePlan) && contractItems.length > 0
          ? contractItems.map((it) => {
              const pIdx =
                it.is_accessory && it.parent_item_id
                  ? contractItems.findIndex((cand) => cand.id === it.parent_item_id)
                  : -1;
              return {
                product: it.product.id,
                quantity: Math.max(1, Math.round(Number(it.quantity) || 1)),
                unit_base_price: it.unit_base_price,
                monthly_yield_percent: it.monthly_yield_percent || yieldRatePercent,
                overstay_daily_yield_percent: it.overstay_daily_yield_percent?.trim()
                  ? it.overstay_daily_yield_percent.trim()
                  : undefined,
                security_deposit_percent: it.security_deposit_percent || securityDepositPercent,
                security_deposit_amount: it.security_deposit_amount || undefined,
                is_accessory: Boolean(it.is_accessory || it.parent_item_id),
                parent_item_index: pIdx >= 0 ? pIdx : null,
                charge_mode: it.charge_mode || "",
              };
            })
          : undefined;

      if (isEditMode && subscriptionId) {
        const primaryProd =
          (isRentPlan || isLeasePlan) && contractItems.length > 0
            ? (contractItems.find((it) => !it.is_accessory && !it.parent_item_id)?.product ||
              contractItems[0].product)
            : product!;

        const itemsPayload = buildContractItemsPayload();

          const body: Record<string, unknown> = {
            customer: customer.id,
            product: primaryProd.id,
            plan_type: planType,
            tenure_months: tenureMonths,
            start_date: startDate,
            partner: partner?.id ?? null,
            van_number: vanNumber.trim(),
            transport_boy_name: transportBoyName.trim(),
            transport_boy_phone: transportBoyPhone.trim(),
            van_fare: vanFare.trim() ? Number(vanFare).toFixed(2) : "0.00",
            transport_notes: transportNotes.trim(),
          };

        const contractServicesPayload = contractServices.map((svc) => ({
          service_id: svc.service_id,
          charge_mode: svc.charge_mode,
          sale_price: svc.charge_mode === "FREE" ? "0.00" : svc.sale_price,
        }));

        if (isEmiPlan) {
          const emiAccessoriesPayload = contractItems
            .filter((it) => it.is_accessory)
            .map((it) => ({
              product_id: it.product.id,
              quantity: it.quantity,
              unit_base_price: it.unit_base_price,
              charge_mode: it.charge_mode || "PAID",
            }));
          body.batch = batch?.id ?? null;
          body.lucky_id = luckyId?.id ?? null;
          body.accessories = emiAccessoriesPayload;
          body.services = contractServicesPayload;
          body.accessories_configured =
            emiAccessoriesConfigured || emiAccessoriesPayload.length > 0 || contractServicesPayload.length > 0;
        } else {
          body.items = itemsPayload;
          body.services = contractServicesPayload;
          body.security_deposit_percent = Number(effectiveDepositPercent) || depositPercentNumber;
          body.monthly_yield_percent = Number(yieldRatePercent) || 5.0;
          body.handover_notes = handoverNotes || "";
          body.contract_terms_snapshot = contractTermsSnapshot || "";
          body.deposit_payment_option = depositPaymentOption;
          body.deposit_buffer_days = Number(depositBufferDays) || 30;
          body.deposit_due_date = depositDueDate || null;
          body.collection_start_date = collectionStartDate || null;
          body.handover_date = handoverDate || null;
          body.expected_return_date = expectedReturnDate || null;
          body.overstay_days_basis = Number(overstayDaysBasis) || 30;
          body.initial_deposit_payment = initialDepositPayment.trim()
            ? Number(initialDepositPayment)
            : depositPaymentOption === "FULL"
              ? securityDepositAmount
              : 0;
          body.deposit_finance_account_id = depositFinanceAccountId ? Number(depositFinanceAccountId) : null;
          body.deposit_payment_method = depositPaymentMethod || "CASH";
          body.deposit_reference_no = depositReferenceNo.trim() || undefined;

          if (isLeasePlan) {
            body.buyout_amount = leaseBuyoutAmount.trim() ? leaseBuyoutAmount.trim() : null;
            body.ownership_transfer_allowed = ownershipTransferAllowed;
          }
        }

        created = await apiFetch<CreatedSubscriptionResponse>(`/admin/contracts/${subscriptionId}/modify/`, {
          method: "POST",
          body: JSON.stringify(body),
        });
      } else if (isEmiPlan) {
        const emiAccessoriesPayload = contractItems
          .filter((it) => it.is_accessory)
          .map((it) => ({
            product_id: it.product.id,
            quantity: it.quantity,
            unit_base_price: it.unit_base_price,
            charge_mode: it.charge_mode || "PAID",
          }));
        const emiServicesPayload = contractServices.map((svc) => ({
          service_id: svc.service_id,
          charge_mode: svc.charge_mode,
          sale_price: svc.charge_mode === "FREE" ? "0.00" : svc.sale_price,
        }));
        const body: Record<string, unknown> = {
          customer: customer.id,
          product: product!.id,
          partner: partner?.id ?? null,
          plan_type: planType ?? "EMI",
          tenure_months: tenureMonths,
          start_date: startDate,
          batch: batch?.id ?? null,
          lucky_id: luckyId?.id ?? null,
          accessories: emiAccessoriesPayload,
          services: emiServicesPayload,
          accessories_configured:
            emiAccessoriesConfigured || emiAccessoriesPayload.length > 0 || emiServicesPayload.length > 0,
          van_number: vanNumber.trim(),
          transport_boy_name: transportBoyName.trim(),
          transport_boy_phone: transportBoyPhone.trim(),
          van_fare: vanFare.trim() ? Number(vanFare).toFixed(2) : "0.00",
          transport_notes: transportNotes.trim(),
        };

        created = await apiFetch<CreatedSubscriptionResponse>("/admin/subscriptions/", {
          method: "POST",
          body: JSON.stringify(body),
        });
      } else if (isRentPlan) {
        const primaryProd = contractItems.find((it) => !it.is_accessory && !it.parent_item_id)?.product || (contractItems.length > 0 ? contractItems[0].product : product!);
        const itemsPayload = buildContractItemsPayload();
        const rentServicesPayload = contractServices.map((svc) => ({
          service_id: svc.service_id,
          charge_mode: svc.charge_mode,
          sale_price: svc.charge_mode === "FREE" ? "0.00" : svc.sale_price,
        }));

        const body: Record<string, unknown> = {
          customer: customer.id,
          product: primaryProd.id,
          items: itemsPayload,
          services: rentServicesPayload,
          tenure_months: tenureMonths,
          start_date: startDate,
          collection_start_date: collectionStartDate || null,
          handover_date: handoverDate || null,
          expected_return_date: expectedReturnDate || null,
          overstay_days_basis: Number(overstayDaysBasis) || 30,
          security_deposit_percent: Number(effectiveDepositPercent) || depositPercentNumber,
          monthly_yield_percent: Number(yieldRatePercent) || 5.0,
          handover_notes: handoverNotes || "",
          contract_terms_snapshot: contractTermsSnapshot || "",
          save_as_draft: asDraft,
          deposit_payment_option: depositPaymentOption,
          deposit_buffer_days: Number(depositBufferDays) || 30,
          deposit_due_date: depositDueDate || null,
          initial_deposit_payment: initialDepositPayment.trim()
            ? Number(initialDepositPayment)
            : depositPaymentOption === "FULL"
              ? securityDepositAmount
              : null,
          deposit_finance_account_id: depositFinanceAccountId ? Number(depositFinanceAccountId) : null,
          deposit_payment_method: depositPaymentMethod || "CASH",
          deposit_reference_no: depositReferenceNo.trim() || undefined,
          van_number: vanNumber.trim(),
          transport_boy_name: transportBoyName.trim(),
          transport_boy_phone: transportBoyPhone.trim(),
          van_fare: vanFare.trim() ? Number(vanFare).toFixed(2) : "0.00",
          transport_notes: transportNotes.trim(),
        };

        created = await apiFetch<CreatedSubscriptionResponse>("/admin/contracts/rent/", {
          method: "POST",
          body: JSON.stringify(body),
        });
      } else {
        const primaryProd = contractItems.find((it) => !it.is_accessory && !it.parent_item_id)?.product || (contractItems.length > 0 ? contractItems[0].product : product!);
        const itemsPayload = buildContractItemsPayload();

        const leaseServicesPayload = contractServices.map((svc) => ({
          service_id: svc.service_id,
          charge_mode: svc.charge_mode,
          sale_price: svc.charge_mode === "FREE" ? "0.00" : svc.sale_price,
        }));

        const body: Record<string, unknown> = {
          customer: customer.id,
          product: primaryProd.id,
          items: itemsPayload,
          services: leaseServicesPayload,
          tenure_months: tenureMonths,
          start_date: startDate,
          collection_start_date: collectionStartDate || null,
          handover_date: handoverDate || null,
          expected_return_date: expectedReturnDate || null,
          overstay_days_basis: Number(overstayDaysBasis) || 30,
          security_deposit_percent: Number(effectiveDepositPercent) || depositPercentNumber,
          monthly_yield_percent: Number(yieldRatePercent) || 5.0,
          buyout_amount: leaseBuyoutAmount.trim() ? leaseBuyoutAmount.trim() : null,
          ownership_transfer_allowed: ownershipTransferAllowed,
          handover_notes: handoverNotes || "",
          contract_terms_snapshot: contractTermsSnapshot || "",
          save_as_draft: asDraft,
          deposit_payment_option: depositPaymentOption,
          deposit_buffer_days: Number(depositBufferDays) || 30,
          deposit_due_date: depositDueDate || null,
          initial_deposit_payment: initialDepositPayment.trim()
            ? Number(initialDepositPayment)
            : depositPaymentOption === "FULL"
              ? securityDepositAmount
              : null,
          deposit_finance_account_id: depositFinanceAccountId ? Number(depositFinanceAccountId) : null,
          deposit_payment_method: depositPaymentMethod || "CASH",
          deposit_reference_no: depositReferenceNo.trim() || undefined,
          van_number: vanNumber.trim(),
          transport_boy_name: transportBoyName.trim(),
          transport_boy_phone: transportBoyPhone.trim(),
          van_fare: vanFare.trim() ? Number(vanFare).toFixed(2) : "0.00",
          transport_notes: transportNotes.trim(),
        };

        created = await apiFetch<CreatedSubscriptionResponse>("/admin/contracts/lease/", {
          method: "POST",
          body: JSON.stringify(body),
        });
      }

      let finalSuccess = created;

      // 1. Direct customer KYC ID document upload (supported across EMI / SFEMI, Rent, and Lease):
      if (idDocFile && customer) {
        try {
          setGlobalLoadingLabel("Uploading customer Photo ID document...");
          const kycForm = new FormData();
          kycForm.append("document_type", idDocType);
          kycForm.append("category", "ID_PROOF");
          kycForm.append("file", idDocFile);
          kycForm.append("notes", `Direct walk-in ID upload during ${planType} contract creation`);
          await apiFetch(`/admin/customers/${customer.id}/kyc-documents/upload/`, {
            method: "POST",
            body: kycForm,
          });
        } catch (kycErr) {
          console.warn("KYC upload warning:", kycErr);
          setDocUploadError(`KYC document upload notice: ${toErrorMessage(kycErr)}`);
        }
      }

      // Supporting residential tenancy proof (sync to customer dossier if not already approved onto profile):
      if ((isRentPlan || isLeasePlan) && rentAgreementFile && customer && !rentDocSyncedToProfile) {
        try {
          const rentForm = new FormData();
          rentForm.append("document_type", "OTHER");
          rentForm.append("category", "DELIVERY_ADDRESS_PROOF");
          rentForm.append("file", rentAgreementFile);
          rentForm.append(
            "notes",
            `Supporting Tenancy Proof / Rent Agreement during ${planType} contract creation (#${created.id})`
          );
          await apiFetch(`/admin/customers/${customer.id}/kyc-documents/upload/`, {
            method: "POST",
            body: rentForm,
          });
        } catch (rentErr) {
          console.warn("Rent agreement customer KYC sync notice:", rentErr);
        }
      }

      // 2. Subscription documents (photo, signature, rent agreement):
      if (!!photoFile || signatureFile || rentAgreementFile) {
        try {
          setGlobalLoadingLabel("Uploading contract documents...");
          if (photoFile) {
            await uploadDocument(created.id, "CUSTOMER_PHOTO", photoFile, "Customer Photo");
          }
          if (signatureFile) {
            await uploadDocument(created.id, "CUSTOMER_SIGNATURE", signatureFile, "Customer signature");
          }
          if (rentAgreementFile) {
            await uploadDocument(
              created.id,
              isRentPlan ? "RENT_CONTRACT_PDF" : "LEASE_CONTRACT_PDF",
              rentAgreementFile,
              "Customer Rent Agreement / Premises Proof"
            );
          }
          const refreshed = await apiFetch<CreatedSubscriptionResponse>(`/admin/subscriptions/${created.id}/`, {
            cache: "no-store",
          });
          finalSuccess = refreshed;
          setPhotoFile(null);
          setSignatureFile(null);
          setPhotoPreview(null);
          setSignaturePreview(null);
          setIdDocFile(null);
          setRentAgreementFile(null);
        } catch (docErr) {
          setDocUploadError(toErrorMessage(docErr));
        }
      }

      setSuccess(finalSuccess);
      if (isEditMode) {
        if (onCreated) {
          onCreated(finalSuccess.id);
        } else {
          router.push(`/admin/subscriptions/${finalSuccess.id}`);
        }
        return;
      }
      onCreated?.(finalSuccess.id);
    } catch (err) {
      const message = toErrorMessage(err);
      if (
        message.toLowerCase().includes("lucky id") &&
        (message.toLowerCase().includes("no longer") ||
          message.toLowerCase().includes("assigned") ||
          message.toLowerCase().includes("frozen"))
      ) {
        setError("This SFEMI ID is no longer available. Refresh and choose another.");
      } else {
        setError(message);
      }
    } finally {
      setSubmitting(false);
      setGlobalLoadingLabel(null);
    }
  }

  async function uploadDocument(subscriptionId: number, documentType: string, file: File, notes?: string) {
    const form = new FormData();
    form.append("document_type", documentType);
    form.append("file", file);
    if (notes) form.append("notes", notes);

    return apiFetch<Record<string, unknown>>(`/admin/subscriptions/${subscriptionId}/documents/`, {
      method: "POST",
      body: form,
    });
  }

  async function refreshSuccess(subscriptionId: number) {
    const refreshed = await apiFetch<CreatedSubscriptionResponse>(`/admin/subscriptions/${subscriptionId}/`, {
      cache: "no-store",
    });
    setSuccess(refreshed);
  }

  async function handleUploadSelectedDocuments() {
    if (!success?.id) return;
    setDocUploadError(null);

    if (!photoFile && !signatureFile) {
      setDocUploadError("Select a customer photo or signature file.");
      return;
    }

    setDocUploadBusy(true);
    try {
      if (photoFile) {
        await uploadDocument(success.id, "CUSTOMER_PHOTO", photoFile, "Customer Photo");
      }
      if (signatureFile) {
        await uploadDocument(success.id, "CUSTOMER_SIGNATURE", signatureFile, "Customer signature");
      }
      await refreshSuccess(success.id);
      setPhotoFile(null);
      setSignatureFile(null);
    } catch (err) {
      setDocUploadError(toErrorMessage(err));
    } finally {
      setDocUploadBusy(false);
    }
  }

  if (activeBlockedError) {
    return (
      <ERPPageShell
        title={`Contract #${subscriptionId} Already Activated`}
        subtitle="Financial terms are locked for active contracts."
        breadcrumbs={[
          { label: "Admin", href: "/admin" },
          { label: "Subscriptions", href: "/admin/subscriptions" },
          { label: `#${subscriptionId}`, href: `/admin/subscriptions/${subscriptionId}` },
          { label: "Edit" },
        ]}
      >
        <div className="space-y-4">
          <ERPErrorState
            title="Contract Already Active"
            description={activeBlockedError}
          />
          <div className="flex flex-wrap gap-3">
            <ActionButton
              href={`/admin/contract-amendments/new?subscription=${subscriptionId}`}
              variant="primary"
            >
              Go to Contract Amendment
            </ActionButton>
            <ActionButton
              href={`/admin/subscriptions/${subscriptionId}`}
              variant="outline"
            >
              Back to Subscription Detail
            </ActionButton>
          </div>
        </div>
      </ERPPageShell>
    );
  }

  return (
    <ERPPageShell
      title={
        isEditMode
          ? `Edit Contract ${existingContractNumber || `#${subscriptionId}`}`
          : variant === "drawer"
            ? "Create subscription"
            : "Create Subscription"
      }
      subtitle={
        isEditMode
          ? "Modify contract customer, products, items, batch, SFEMI ID, and financial terms before activation."
          : "Search-first contract creation flow for customer, product, plan, batch, SFEMI ID, and start date."
      }
      helperNote={
        isEditMode
          ? "Pre-activation edits directly update contract terms. Once activated, changes must proceed through Contract Amendments."
          : "This flow preserves existing EMI, payment, waiver, draw, and audit semantics while adding safe contract onboarding controls."
      }
      helperTone="info"
      breadcrumbs={
        variant === "drawer"
          ? []
          : isEditMode
            ? [
                { label: "Admin", href: "/admin" },
                { label: "Subscriptions", href: "/admin/subscriptions" },
                {
                  label: existingContractNumber || `#${subscriptionId}`,
                  href: `/admin/subscriptions/${subscriptionId}`,
                },
                { label: "Edit" },
              ]
            : [
                { label: "Admin", href: "/admin" },
                { label: "Subscriptions", href: "/admin/subscriptions" },
                { label: "Create" },
              ]
      }
      actions={
        variant === "drawer"
          ? [
              { href: canonicalSelfHref, label: "Open full page", variant: "secondary" },
              { href: customerCreateHref, label: "Create Customer", variant: "ghost" },
            ]
          : isEditMode
            ? [
                {
                  href: `/admin/subscriptions/${subscriptionId}`,
                  label: "Back to Subscription",
                  variant: "secondary",
                },
              ]
            : [
                {
                  href: "/admin/subscriptions",
                  label: "Back to Register",
                  variant: "secondary",
                },
                {
                  href: customerCreateHref,
                  label: "Create Customer",
                  variant: "secondary",
                },
              ]
      }
      stats={
        variant === "drawer"
          ? []
          : [
              {
                label: "Plan Type",
                value: formatPlanTypeLabel(planType),
              },
              {
                label: "Tenure",
                value: tenureMonths > 0 ? `${tenureMonths} months` : "—",
              },
              {
                label: "Contract Value",
                value: money(isRentPlan || isLeasePlan ? Number(monthlyAmount) * tenureMonths : totalAmount),
                tone: "success",
              },
              {
                label: isEmiPlan ? "Default Advance EMI" : "Recurring Amount (monthly)",
                value: money(monthlyAmount),
              },
            ]
      }
      statusBadge={{
        label: "Contract Creation",
        tone: "info",
      }}
      presentation={variant === "drawer" ? "popup" : "page"}
      maxWidth={variant === "drawer" ? "100%" : undefined}
    >
      <div className="space-y-6">
        {!isDrawer ? (
          <SectionCard
            title="Creation rules"
            description="Product base price is treated as total contract price. Default Advance EMI is total contract price divided by tenure months."
          >
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <DetailValue label="Contract Value Source" value="Product base price" />
              <DetailValue label="Default Advance EMI Formula" value="base price / tenure months" />
              <DetailValue
                label="EMI Plan Rule"
                value="Batch required, SFEMI ID optional"
              />
              <DetailValue
                label="SFEMI ID Behavior"
                value={
                  isEmiPlan
                    ? luckyId
                      ? `Manual Lucky ${formatLuckyNumber(luckyId)}`
                      : "Auto-assign first available if left empty"
                    : "Not used for rent/lease"
                }
              />
            </div>
          </SectionCard>
        ) : null}

        <SectionCard
          title="Step 1 · Contract parties"
          description="Select the customer, product, and optional partner context for this subscription."
        >
          {/* Quick Barcode / QR Code Product Scanner Bar */}
          <div className="mb-4 rounded-xl border border-border/80 bg-muted/20 p-3 sm:p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <Zap className="h-4 w-4" />
                </div>
                <span className="text-xs sm:text-sm font-bold text-foreground">
                  ⚡ Quick Contract Product Scanner
                </span>
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                  POS Ready · SFEMI, Rent &amp; Lease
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
                  placeholder="Scan product QR label / barcode or enter SKU (e.g. BAHU-BED-MET-K...)"
                  className="h-10 w-full rounded-xl border border-input bg-background pl-9 pr-4 font-mono text-xs sm:text-sm outline-none focus:border-ring disabled:opacity-50"
                />
                {quickScanLoading && (
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                    Searching…
                  </span>
                )}
              </div>
              <button
                type="submit"
                disabled={submitting || quickScanLoading || !quickScanCode.trim()}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 transition disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5" />
                <span>Scan / Add</span>
              </button>
            </form>

            {quickScanStatus && (
              <div
                className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium ${
                  quickScanStatus.tone === "success"
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                    : "bg-destructive/10 text-destructive border border-destructive/20"
                }`}
              >
                {quickScanStatus.tone === "success" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <span className="font-bold">✕</span>
                )}
                <span>{quickScanStatus.message}</span>
              </div>
            )}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-sm font-medium">Customer</div>
              <div className="text-xs text-muted-foreground mb-2">
                Phone-first search with inline quick-create. Duplicate phones return the existing customer.
              </div>
              <CustomerSelector
                selected={
                  customer
                    ? ({ ...customer } as CustomerRecord)
                    : null
                }
                onSelect={(rec: CustomerRecord) => {
                  setCustomer({
                    id: rec.id,
                    name: rec.name,
                    phone: rec.phone,
                    email: rec.email,
                    kyc_status: rec.kyc_status,
                    profile_photo_url: rec.profile_photo_url,
                    signature_url: rec.signature_url,
                    kyc_photo_verified: rec.kyc_photo_verified,
                    kyc_signature_verified: rec.kyc_signature_verified,
                    kyc_documents_verified: rec.kyc_documents_verified,
                    kyc_verification_notes: rec.kyc_verification_notes,
                  });
                  setRentDocSyncedToProfile(false);
                  setRemoteCaptureNotice(null);
                  setError(null);
                  setSuccess(null);
                }}
                onClear={() => {
                  setCustomer(null);
                  setKycReadiness(null);
                }}
                placeholder="Search customer by phone, name, or code…"
              />
            </div>

            <div className="rounded-xl border border-border bg-background p-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">Plan Type <span className="text-destructive">*</span></h3>
                <p className="text-xs text-muted-foreground">
                  Choose the subscription plan. Each type has different payment and contract structure.
                </p>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(["EMI", "RENT", "LEASE"] as const).map((pt) => {
                  const labels: Record<typeof pt, { title: string; desc: string }> = {
                    EMI: { title: "Advance EMI", desc: "Batch + SFEMI ID benefit system" },
                    RENT: { title: "Rent", desc: "Monthly rental contract" },
                    LEASE: { title: "Lease", desc: "Long-term lease agreement" },
                  };
                  const selected = planType === pt;
                  return (
                    <button
                      key={pt}
                      type="button"
                      onClick={() => {
                        setPlanType(pt);
                        if (pt === "EMI") {
                          const primary = contractItems.find((it) => !it.is_accessory) || contractItems[0];
                          if (primary) {
                            const attachedAccs = contractItems.filter(
                              (it) => it.is_accessory && it.parent_item_id === primary.id
                            );
                            setProduct(primary.product);
                            setContractItems([{ ...primary, quantity: 1 }, ...attachedAccs]);
                          }
                        } else {
                          nextLuckyRequestToken();
                          setBatch(null);
                          setLuckyId(null);
                          if (product && contractItems.length === 0) {
                            setContractItems([
                              {
                                id: `item-${product.id}`,
                                product,
                                quantity: 1,
                                unit_base_price: product.base_price || "0.00",
                                monthly_yield_percent: yieldRatePercent || "5.00",
                                security_deposit_percent: securityDepositPercent || "20.00",
                              },
                            ]);
                          }
                        }
                      }}
                      className={[
                        "flex flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                        selected
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background text-foreground hover:border-primary/40 hover:bg-muted/50",
                      ].join(" ")}
                    >
                      <span className="text-sm font-semibold">{labels[pt].title}</span>
                      <span className={["text-[11px]", selected ? "text-primary/80" : "text-muted-foreground"].join(" ")}>{labels[pt].desc}</span>
                    </button>
                  );
                })}
              </div>
              {!planType && (
                <p className="mt-2 text-[11px] text-destructive">Please select a plan type to continue.</p>
              )}
            </div>

            {isRentPlan || isLeasePlan ? (
              <div className="lg:col-span-2 space-y-3 rounded-xl border border-border bg-card/40 p-4">
                {(() => {
                  const renderAddProductPanel = (position: "top" | "bottom") => (
                    <div className="rounded-xl border border-dashed border-primary/40 bg-primary/5 p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs font-medium text-primary">
                        <span>
                          {contractItems.length === 0
                            ? "Select Initial Product for Contract"
                            : "Search & Add Another Product to Contract"}
                        </span>
                        {addProductSlot === position && contractItems.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setAddProductSlot(null)}
                            className="text-xs text-muted-foreground hover:text-foreground"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                      <ProductSelector
                        selected={null}
                        planFilter={planType as "ADVANCE_EMI" | "RENT" | "LEASE"}
                        onOpenCreateProduct={() => {
                          if (workflowLauncher) {
                            workflowLauncher.openWorkflow("admin.createProduct");
                          } else {
                            window.open("/admin/pim/products/create", "_blank");
                          }
                        }}
                        onOpenOpeningStock={() => {
                          setStockDrawer({ open: true, product: null });
                        }}
                        onSelect={(item) => addProductToBasket(item)}
                        onClear={() => {}}
                      />
                    </div>
                  );

                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-foreground">
                            Attached Furniture Items ({contractItems.length})
                          </div>
                          <div className="text-xs text-muted-foreground">
                            Attach single or multiple furniture items under this {isRentPlan ? "Rental" : "Lease"} contract.
                          </div>
                        </div>
                        {addProductSlot !== "top" && contractItems.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setAddProductSlot("top")}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20 transition-colors"
                          >
                            <span>+ Add Another Product</span>
                          </button>
                        )}
                      </div>

                      {addProductSlot === "top" && contractItems.length > 0 ? renderAddProductPanel("top") : null}

                      {contractItems.length > 0 ? (
                        <div className="space-y-3">
                          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
                            <table className="w-full min-w-[860px] text-left text-xs">
                              <thead>
                                <tr className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground whitespace-nowrap">
                                  <th className="px-3 py-2.5 min-w-[250px]">Product</th>
                                  <th className="px-2.5 py-2.5 w-24 text-center">Qty</th>
                                  <th className="px-2.5 py-2.5 w-28 text-right">Unit Base (₹)</th>
                                  <th className="px-2.5 py-2.5 w-28 text-right">Line Base</th>
                                  <th className="px-2.5 py-2.5 w-24 text-right">Yield %</th>
                                  <th className="px-2.5 py-2.5 w-28 text-right">Monthly {isRentPlan ? "Rent" : "Lease"}</th>
                                  <th className="px-2.5 py-2.5 w-24 text-right">Deposit %</th>
                                  <th className="px-2.5 py-2.5 w-28 text-right">Deposit (₹)</th>
                                  <th className="px-2.5 py-2.5 w-14 text-center">Remove</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-border">
                                {contractItems.map((itm) => {
                                  const lineBase = itm.quantity * (Number(itm.unit_base_price) || 0);
                                  const yieldPct =
                                    Number(itm.monthly_yield_percent) || Number(yieldRatePercent) || 5.0;
                                  const lineMonthly = (lineBase * yieldPct) / 100;
                                  const depPct =
                                    Number(itm.security_deposit_percent) || Number(securityDepositPercent) || 20.0;
                                  const lineDeposit = itm.security_deposit_amount
                                    ? Number(itm.security_deposit_amount)
                                    : (lineBase * depPct) / 100;
                                  return (
                                    <tr key={itm.id} className="align-top hover:bg-muted/20 transition-colors">
                                      <td className="px-3 py-2.5">
                                        <div className="font-semibold text-foreground flex items-center gap-2 flex-wrap">
                                          {itm.is_accessory && (
                                            <span className="inline-flex items-center rounded border border-purple-300 bg-purple-50 dark:border-purple-700 dark:bg-purple-950/50 px-1.5 py-0.5 text-[10px] font-bold text-purple-700 dark:text-purple-300">
                                              ↳ Accessory{itm.charge_mode ? ` · ${itm.charge_mode}` : ""}
                                            </span>
                                          )}
                                          <span className="whitespace-normal break-words">{itm.product.name}</span>
                                          {!itm.is_accessory && isRentPlan && !itm.product.is_rent_enabled && (
                                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 dark:bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                                              ⚠ Not Rent Enabled
                                            </span>
                                          )}
                                          {!itm.is_accessory && isLeasePlan && !itm.product.is_lease_enabled && (
                                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 dark:bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                                              ⚠ Not Lease Enabled
                                            </span>
                                          )}
                                        </div>
                                        <div className="mt-1 text-[11px] text-muted-foreground font-mono flex flex-wrap items-center gap-2">
                                          <span>
                                            {itm.product.product_code || "—"}{" "}
                                            {itm.product.category ? `· ${itm.product.category}` : ""}
                                          </span>
                                          {!itm.is_accessory && (
                                            <div className="inline-flex items-center gap-1">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setContractAccPanel({
                                                    basketItemId: itm.id,
                                                    productId: itm.product.id,
                                                    parentQuantity: itm.quantity,
                                                    defaultOpenSetup: false,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1 rounded border border-primary/30 bg-primary/5 px-1.5 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary/15"
                                                title="Select product variant, accessory variants, and services for this contract item"
                                              >
                                                Variants &amp; Accessories
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setContractAccPanel({
                                                    basketItemId: itm.id,
                                                    productId: itm.product.id,
                                                    parentQuantity: itm.quantity,
                                                    defaultOpenSetup: true,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1 rounded border border-blue-400/50 bg-blue-50/70 dark:bg-blue-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40"
                                                title="Link or quick-create accessories & services for this finished good"
                                              >
                                                + Setup Accessories
                                              </button>
                                            </div>
                                          )}
                                          {itm.product.available_qty !== undefined || itm.product.on_hand_qty !== undefined ? (
                                            <span className="text-[10px] text-muted-foreground">
                                              Stock:{" "}
                                              <strong
                                                className={
                                                  Number(itm.product.available_qty ?? itm.product.on_hand_qty ?? 0) <= 0
                                                    ? "text-rose-600"
                                                    : itm.product.is_low_stock
                                                      ? "text-amber-600"
                                                      : "text-emerald-700 dark:text-emerald-400"
                                                }
                                              >
                                                {itm.product.available_qty ?? itm.product.on_hand_qty ?? "0"}
                                              </strong>
                                              {Number(itm.product.available_qty ?? itm.product.on_hand_qty ?? 0) <= 0
                                                ? " (Out of Stock)"
                                                : itm.product.is_low_stock
                                                  ? " (Low Stock)"
                                                  : ""}
                                            </span>
                                          ) : null}
                                          {((itm.product.available_qty !== undefined &&
                                            Number(itm.product.available_qty) < itm.quantity) ||
                                            Boolean(itm.product.is_low_stock) ||
                                            (itm.is_accessory &&
                                              itm.product.available_qty === undefined &&
                                              itm.product.on_hand_qty === undefined)) && (
                                            <button
                                              type="button"
                                              disabled={basketRefillBusyId === itm.product.id}
                                              onClick={() => void handleRequestBasketRefill(itm.product, itm.quantity)}
                                              className="inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                                              title="Send stock refill / purchase request to Admin Dashboard"
                                            >
                                              <BellRing className="h-2.5 w-2.5" />
                                              {basketRefillBusyId === itm.product.id
                                                ? "Sending…"
                                                : basketRefillMsg[itm.product.id]
                                                  ? "Refill Sent"
                                                  : "Request Refill"}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setStockDrawer({
                                                open: true,
                                                product: {
                                                  id: itm.product.id,
                                                  name: itm.product.name,
                                                  product_code: itm.product.product_code,
                                                  sku: itm.product.product_code,
                                                  unit_of_measure: "PCS",
                                                  current_stock_qty: itm.product.available_qty ?? itm.product.on_hand_qty ?? 0,
                                                  base_price: itm.product.base_price,
                                                },
                                              })
                                            }
                                            className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                                            title="Open stock intake for this product"
                                          >
                                            <PackagePlus className="h-3 w-3" />
                                            + Stock
                                          </button>
                                          {!itm.is_accessory && ((isRentPlan && !itm.product.is_rent_enabled) || (isLeasePlan && !itm.product.is_lease_enabled)) && (
                                            <a
                                              href={`/admin/products/${itm.product.id}/edit`}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="text-primary hover:underline text-[10px] font-medium"
                                            >
                                              Enable in Products ↗
                                            </a>
                                          )}
                                        </div>
                                      </td>
                                      <td className="px-2.5 py-2.5">
                                        <div className="flex items-center justify-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => updateBasketQuantity(itm.id, itm.quantity - 1)}
                                            className="h-6 w-6 rounded border border-border bg-background text-center text-xs font-bold hover:bg-muted"
                                          >
                                            -
                                          </button>
                                          <span className="w-7 text-center font-semibold tabular-nums">{itm.quantity}</span>
                                          <button
                                            type="button"
                                            onClick={() => updateBasketQuantity(itm.id, itm.quantity + 1)}
                                            className="h-6 w-6 rounded border border-border bg-background text-center text-xs font-bold hover:bg-muted"
                                          >
                                            +
                                          </button>
                                        </div>
                                      </td>
                                      <td className="px-2.5 py-2.5 text-right">
                                        <input
                                          type="number"
                                          step="0.01"
                                          value={itm.unit_base_price}
                                          onChange={(e) => updateBasketUnitPrice(itm.id, e.target.value)}
                                          className="h-7 w-24 rounded border border-border bg-background px-2 text-right text-xs font-mono tabular-nums"
                                        />
                                      </td>
                                      <td className="px-2.5 py-2.5 text-right font-semibold font-mono tabular-nums whitespace-nowrap text-foreground">
                                        ₹
                                        {lineBase.toLocaleString("en-IN", {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                        })}
                                      </td>
                                      <td className="px-2.5 py-2.5 text-right">
                                        <div className="inline-flex items-center justify-end gap-1">
                                          <input
                                            type="number"
                                            step="0.1"
                                            min="0.01"
                                            value={itm.monthly_yield_percent}
                                            onChange={(e) => updateBasketYield(itm.id, e.target.value)}
                                            className="h-7 w-16 rounded border border-border bg-background px-1.5 text-right text-xs font-mono tabular-nums"
                                            title="Custom yield rate % for this product"
                                          />
                                          <span className="text-[11px] text-muted-foreground">%</span>
                                        </div>
                                        <div className="mt-1 inline-flex items-center justify-end gap-1">
                                          <input
                                            type="number"
                                            step="0.0001"
                                            min="0.0001"
                                            placeholder={(
                                              (Number(itm.monthly_yield_percent) || Number(yieldRatePercent) || 5) /
                                              Math.max(1, Number(overstayDaysBasis) || 30)
                                            ).toFixed(4)}
                                            value={itm.overstay_daily_yield_percent ?? ""}
                                            onChange={(e) => updateBasketOverstayDailyYield(itm.id, e.target.value)}
                                            className="h-6 w-16 rounded border border-dashed border-border bg-background px-1 text-right text-[10px] font-mono tabular-nums"
                                            title="Optional overstay daily yield %/day past end date (blank = monthly yield / days basis)"
                                          />
                                          <span className="text-[10px] text-muted-foreground">%/d</span>
                                        </div>
                                      </td>
                                      <td className="px-2.5 py-2.5 text-right font-semibold font-mono tabular-nums whitespace-nowrap text-primary">
                                        ₹
                                        {lineMonthly.toLocaleString("en-IN", {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                        })}
                                      </td>
                                      <td className="px-2.5 py-2.5 text-right">
                                        <div className="inline-flex items-center justify-end gap-1">
                                          <input
                                            type="number"
                                            step="0.5"
                                            min="0"
                                            max="100"
                                            value={itm.security_deposit_percent}
                                            onChange={(e) => updateBasketDepositPercent(itm.id, e.target.value)}
                                            className="h-7 w-16 rounded border border-border bg-background px-1.5 text-right text-xs font-mono tabular-nums"
                                            title="Custom security deposit % for this product"
                                          />
                                          <span className="text-[11px] text-muted-foreground">%</span>
                                        </div>
                                      </td>
                                      <td className="px-2.5 py-2.5 text-right font-semibold font-mono tabular-nums whitespace-nowrap text-amber-700 dark:text-amber-400">
                                        ₹
                                        {lineDeposit.toLocaleString("en-IN", {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                        })}
                                      </td>
                                      <td className="px-2.5 py-2.5 text-center">
                                        <button
                                          type="button"
                                          onClick={() => removeProductFromBasket(itm.id)}
                                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-transparent text-muted-foreground hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive"
                                          title="Remove product"
                                        >
                                          ✕
                                        </button>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>

                          {contractServices.length > 0 && (
                            <div className="rounded-xl border border-border bg-card/60 p-3 space-y-1.5">
                              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                                Attached Services ({contractServices.length})
                              </div>
                              {contractServices.map((svc) => (
                                <div
                                  key={svc.id}
                                  className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/70 px-2.5 py-1.5 text-xs"
                                >
                                  <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                                    <span className="inline-flex items-center rounded border border-sky-300 bg-sky-50 dark:border-sky-700 dark:bg-sky-950/50 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300">
                                      Service · {svc.charge_mode === "FREE" ? "Included" : "Chargeable"}
                                    </span>
                                    <span className="font-medium text-foreground truncate">{svc.service_name}</span>
                                    {svc.service_code && (
                                      <span className="font-mono text-[10px] text-muted-foreground">({svc.service_code})</span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className="font-mono text-xs font-semibold text-foreground">
                                      {svc.charge_mode === "FREE" ? "Included (₹0.00)" : money(svc.sale_price)}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setContractServices((prev) => prev.filter((s) => s.id !== svc.id))}
                                      className="rounded p-1 text-muted-foreground hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/30"
                                      title="Remove service"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 p-3 text-xs">
                            <div className="flex flex-wrap items-center gap-4">
                              <div>
                                <span className="text-muted-foreground">Total Base:</span>{" "}
                                <span className="font-bold text-foreground font-mono">
                                  ₹
                                  {totalProductBaseValue.toLocaleString("en-IN", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </span>
                              </div>
                              <div>
                                <span className="text-muted-foreground">Monthly Total:</span>{" "}
                                <span className="font-bold text-primary font-mono">
                                  ₹
                                  {Number(monthlyAmount).toLocaleString("en-IN", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </span>
                              </div>
                              <div>
                                <span className="text-muted-foreground">Total Deposit:</span>{" "}
                                <span className="font-bold text-amber-700 dark:text-amber-400 font-mono">
                                  ₹
                                  {Number(securityDepositAmount).toLocaleString("en-IN", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </span>
                                <span className="ml-1 text-[11px] text-muted-foreground">
                                  (effective {effectiveDepositPercent}%)
                                </span>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[11px] text-muted-foreground">Quick set:</span>
                              <button
                                type="button"
                                onClick={() => applyGlobalYieldToAll(yieldRatePercent)}
                                className="rounded border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted"
                                title="Apply default yield % to all products"
                              >
                                Yield {yieldRatePercent}%
                              </button>
                              <button
                                type="button"
                                onClick={() => applyGlobalDepositToAll(securityDepositPercent)}
                                className="rounded border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted"
                                title="Apply default deposit % to all products"
                              >
                                Deposit {securityDepositPercent}%
                              </button>
                              {addProductSlot !== "bottom" && (
                                <button
                                  type="button"
                                  onClick={() => setAddProductSlot("bottom")}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 transition-colors"
                                >
                                  <span>+ Add Another Product</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ) : null}

                      {(contractItems.length === 0 || addProductSlot === "bottom") &&
                        renderAddProductPanel("bottom")}
                    </>
                  );
                })()}
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="text-sm font-medium">Product</div>
                <div className="text-xs text-muted-foreground mb-2">
                  Search by product name, SKU, or scan QR code for SFEMI Advance EMI.
                </div>
                {productNotice && (
                  <div className="mb-2 flex items-center justify-between rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span>{productNotice}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setProductNotice(null)}
                      className="text-xs font-semibold hover:underline"
                    >
                      ✕
                    </button>
                  </div>
                )}
                <ProductSelector
                  selected={product}
                  planFilter={planType as "ADVANCE_EMI" | "RENT" | "LEASE"}
                  onOpenStock={(p) => {
                    setStockDrawer({
                      open: true,
                      product: {
                        id: p.id,
                        name: p.name,
                        product_code: p.product_code,
                        sku: p.sku,
                        unit_of_measure: p.unit_of_measure,
                        current_stock_qty: p.available_qty ?? p.on_hand_qty,
                        base_price: p.base_price,
                      },
                    });
                  }}
                  onOpenCreateProduct={() => {
                    if (workflowLauncher) {
                      workflowLauncher.openWorkflow("admin.createProduct");
                    } else {
                      window.open("/admin/pim/products/create", "_blank");
                    }
                  }}
                  onOpenOpeningStock={() => {
                    setStockDrawer({
                      open: true,
                      product: product
                        ? {
                            id: product.id,
                            name: product.name,
                            product_code: product.product_code,
                            sku: product.sku,
                            unit_of_measure: product.unit_of_measure,
                            current_stock_qty: product.available_qty ?? product.on_hand_qty,
                            base_price: product.base_price,
                          }
                        : null,
                    });
                  }}
                  onSelect={(item) => {
                    nextLuckyRequestToken();
                    setProduct(item);
                    setEmiAccessoriesConfigured(false);
                    const emiBasketId = `emi-${item.id}-${Date.now()}`;
                    setContractItems([
                      {
                        id: emiBasketId,
                        product: item,
                        quantity: 1,
                        unit_base_price: item.base_price || "0.00",
                        monthly_yield_percent: yieldRatePercent || "5.00",
                        security_deposit_percent: securityDepositPercent || "20.00",
                        is_accessory: false,
                        parent_item_id: null,
                        charge_mode: "",
                      },
                    ]);
                    setError(null);
                    setSuccess(null);
                    void fetchBillingAccessoryOptions(item.id)
                      .then((res) => {
                        if (res && res.has_options) {
                          setContractAccPanel({
                            basketItemId: emiBasketId,
                            productId: item.id,
                            parentQuantity: 1,
                          });
                        }
                      })
                      .catch(() => {
                        // Ignore if no variant/accessory options
                      });
                  }}
                  onClear={() => {
                    nextLuckyRequestToken();
                    setProduct(null);
                    setContractItems([]);
                    setContractServices([]);
                    setEmiAccessoriesConfigured(false);
                    setBatch(null);
                    setLuckyId(null);
                    setBatchQuery("");
                    setLuckyQuery("");
                    setBatchResults([]);
                    setLuckyResults([]);
                    setAvailableLuckyCount(null);
                  }}
                />
                {product && (
                  <div className="mt-2 rounded-xl border border-border bg-card/60 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-foreground">
                          SFEMI Variant, Accessory &amp; Service Bundle
                        </div>
                        <div className="text-[11px] text-muted-foreground font-mono">
                          Base Unit: {money(product.base_price)}
                          {(contractItems.some((it) => it.is_accessory) || contractServices.length > 0) && (
                            <> · Bundle Total: <strong className="text-foreground">{money(totalProductBaseValue)}</strong></>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const existingMain = contractItems.find((it) => !it.is_accessory);
                            let mainId = existingMain?.id;
                            if (!existingMain) {
                              mainId = `emi-${product.id}-${Date.now()}`;
                              setContractItems([
                                {
                                  id: mainId,
                                  product,
                                  quantity: 1,
                                  unit_base_price: product.base_price || "0.00",
                                  monthly_yield_percent: yieldRatePercent || "5.00",
                                  security_deposit_percent: securityDepositPercent || "20.00",
                                  is_accessory: false,
                                  parent_item_id: null,
                                  charge_mode: "",
                                },
                              ]);
                            }
                            setContractAccPanel({
                              basketItemId: mainId!,
                              productId: product.id,
                              parentQuantity: 1,
                              defaultOpenSetup: false,
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/20 transition-colors"
                        >
                          Variants &amp; Accessories
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const existingMain = contractItems.find((it) => !it.is_accessory);
                            let mainId = existingMain?.id;
                            if (!existingMain) {
                              mainId = `emi-${product.id}-${Date.now()}`;
                              setContractItems([
                                {
                                  id: mainId,
                                  product,
                                  quantity: 1,
                                  unit_base_price: product.base_price || "0.00",
                                  monthly_yield_percent: yieldRatePercent || "5.00",
                                  security_deposit_percent: securityDepositPercent || "20.00",
                                  is_accessory: false,
                                  parent_item_id: null,
                                  charge_mode: "",
                                },
                              ]);
                            }
                            setContractAccPanel({
                              basketItemId: mainId!,
                              productId: product.id,
                              parentQuantity: 1,
                              defaultOpenSetup: true,
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-blue-400/50 bg-blue-50/70 dark:bg-blue-950/40 px-2.5 py-1 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors"
                        >
                          + Setup Accessories
                        </button>
                      </div>
                    </div>
                    {(contractItems.some((it) => it.is_accessory) || contractServices.length > 0) && (
                      <div className="space-y-1 border-t border-border/60 pt-2">
                        {contractItems
                          .filter((it) => it.is_accessory)
                          .map((acc) => {
                            const lineTotal = acc.quantity * (Number(acc.unit_base_price) || 0);
                            return (
                              <div
                                key={acc.id}
                                className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/70 px-2.5 py-1.5 text-xs"
                              >
                                <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                                  <span className="inline-flex items-center rounded border border-purple-300 bg-purple-50 dark:border-purple-700 dark:bg-purple-950/50 px-1.5 py-0.5 text-[10px] font-bold text-purple-700 dark:text-purple-300">
                                    ↳ {acc.charge_mode === "FREE" ? "Included" : "Chargeable"}
                                  </span>
                                  <span className="font-medium text-foreground truncate">{acc.product.name}</span>
                                  <span className="text-[11px] font-mono text-muted-foreground">
                                    × {acc.quantity}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="font-mono text-xs font-semibold text-foreground">
                                    {acc.charge_mode === "FREE" ? "Included (₹0.00)" : money(lineTotal)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEmiAccessoriesConfigured(true);
                                      setContractItems((prev) => prev.filter((it) => it.id !== acc.id));
                                    }}
                                    className="rounded p-1 text-muted-foreground hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/30"
                                    title="Remove accessory"
                                  >
                                    ✕
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        {contractServices.map((svc) => (
                          <div
                            key={svc.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/70 px-2.5 py-1.5 text-xs"
                          >
                            <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                              <span className="inline-flex items-center rounded border border-sky-300 bg-sky-50 dark:border-sky-700 dark:bg-sky-950/50 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300">
                                Service · {svc.charge_mode === "FREE" ? "Included" : "Chargeable"}
                              </span>
                              <span className="font-medium text-foreground truncate">{svc.service_name}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono text-xs font-semibold text-foreground">
                                {svc.charge_mode === "FREE" ? "Included (₹0.00)" : money(svc.sale_price)}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setEmiAccessoriesConfigured(true);
                                  setContractServices((prev) => prev.filter((s) => s.id !== svc.id));
                                }}
                                className="rounded p-1 text-muted-foreground hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/30"
                                title="Remove service"
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {isEmiPlan ? (
              <div className="space-y-1.5">
                <div className="text-sm font-medium">Partner (optional)</div>
                <div className="text-xs text-muted-foreground mb-2">
                  Attach a partner to the contract when applicable.
                </div>
                <PartnerSelector
                  selected={partner}
                  onSelect={(item) => {
                    setPartner(item);
                    setError(null);
                    setSuccess(null);
                  }}
                  onClear={() => {
                    setPartner(null);
                  }}
                />
              </div>
            ) : null}
          </div>
        </SectionCard>

        <SectionCard
          title="Step 2 · Contract structure"
          description="For EMI plans, choose an open batch and optionally assign an available SFEMI ID."
        >
          <div className="grid gap-4 lg:grid-cols-2">
            {isEmiPlan ? (
              <>
                <div className="space-y-3">
                  <SearchPanel<BatchOption>
                    title="Batch (Open only)"
                    description="EMI subscriptions must be linked to an open batch. Press Enter to search."
                    query={batchQuery}
                    setQuery={setBatchQuery}
                    onSearch={runBatchSearch}
                    loading={batchLoading}
                    selected={batch}
                    onClear={() => {
                      nextLuckyRequestToken();
                      setBatch(null);
                      setLuckyId(null);
                      setBatchQuery("");
                      setLuckyQuery("");
                      setBatchResults([]);
                      setLuckyResults([]);
                      setAvailableLuckyCount(null);
                    }}
                    results={batchResults}
                    renderSelected={(item) => (
                      <div>
                        <div className="font-medium text-foreground">
                          {item.batch_code || `Batch #${item.id}`}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {item.duration_months || 0} months · {item.status || "—"} ·{" "}
                          {formatAvailableSlots(item)}
                        </div>
                      </div>
                    )}
                    renderOption={(item) => (
                      <div>
                        <div className="font-medium text-foreground">
                          {item.batch_code || `Batch #${item.id}`}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {item.duration_months || 0} months · Draw day{" "}
                          {item.draw_day ?? "—"} · Start {item.start_date || "—"}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {formatAvailableSlots(item)}
                        </div>
                      </div>
                    )}
                    onSelect={(item) => {
                      nextLuckyRequestToken();
                      setBatch(item);
                      setLuckyId(null);
                      setLuckyQuery("");
                      setBatchResults([]);
                      setLuckyResults([]);
                      setAvailableLuckyCount(null);
                      setError(null);
                      setSuccess(null);
                    }}
                    placeholder="Search batch by code"
                  />

                  {batch ? (
                    <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
                      <div className="font-medium">
                        {batch.batch_code || `Batch #${batch.id}`} is ready for EMI onboarding.
                      </div>
                      <div className="mt-1 text-xs text-blue-800">
                        Tenure is locked to {batch.duration_months || 0} months.{" "}
                        {formatAvailableSlots(batch)}. SFEMI IDs are limited to this batch only.
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="space-y-3">
                  <SearchPanel<LuckyIdOption>
                    title="SFEMI ID (optional)"
                    description="Press Enter to search a specific SFEMI ID, or leave it blank to use backend auto-assignment."
                    query={luckyQuery}
                    setQuery={setLuckyQuery}
                    onSearch={runLuckySearch}
                    loading={luckyLoading}
                    selected={luckyId}
                    onClear={() => {
                      setLuckyId(null);
                      setLuckyResults([]);
                      setError(null);
                      setSuccess(null);
                      if (batch?.id) {
                        setLuckyLoading(true);
                        void loadLuckyAvailability(batch.id, "", {
                          previewOnly: true,
                          requestToken: nextLuckyRequestToken(),
                        })
                          .catch((err) => {
                            setError(toErrorMessage(err));
                            setAvailableLuckyCount(null);
                            setLuckyResults([]);
                          })
                          .finally(() => {
                            setLuckyLoading(false);
                          });
                      } else {
                        setAvailableLuckyCount(null);
                      }
                    }}
                    results={luckyResults}
                    renderSelected={(item) => (
                      <div>
                        <div className="font-medium text-foreground">
                          Lucky {formatLuckyNumber(item)}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {item.assignment_note || item.assignment_state || item.status || "AVAILABLE"}
                        </div>
                      </div>
                    )}
                    renderOption={(item) => (
                      <div>
                        <div className="font-medium text-foreground">
                          Lucky {formatLuckyNumber(item)}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {item.assignment_note || item.assignment_state || item.status || "AVAILABLE"}
                        </div>
                      </div>
                    )}
                    onSelect={(item) => {
                      setLuckyId(item);
                      setLuckyResults([]);
                      setError(null);
                      setSuccess(null);
                    }}
                    disabled={!batch}
                    placeholder={batch ? "Search SFEMI ID by number" : "Select batch first"}
                    emptyTitle={batch ? "No available SFEMI IDs" : "Batch required"}
                    emptyDescription={
                      batch
                        ? "No matching SFEMI IDs are currently available in this batch."
                        : "Select a batch before searching SFEMI IDs."
                    }
                  />

                  {batch ? (
                    <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
                      <div className="font-medium">
                        {luckyPreviewLabel || "Loading SFEMI ID availability..."}
                      </div>
                      {!luckyQuery.trim() &&
                      availableLuckyCount != null &&
                      availableLuckyCount > luckyResults.length ? (
                        <div className="mt-1 text-xs text-sky-800">
                          Showing the first {LUCKY_PREVIEW_LIMIT} available SFEMI IDs for quick pick. Search a specific number to narrow further.
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="lg:col-span-2 space-y-4">
                <div className="rounded-xl border border-border bg-background p-4">
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-foreground">
                      Security deposit &amp; Yield structure
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {contractItems.length > 1
                        ? `Custom rates are configured per product in Step 1. You can also sync uniform rates across all ${contractItems.length} items below.`
                        : "Configure security deposit and monthly yield rate for this contract."}
                    </p>
                  </div>

                  <div className="mt-4 grid gap-3 md:grid-cols-2">
                    <div>
                      <label className="text-xs font-medium text-muted-foreground">
                        {contractItems.length > 1 ? "Default / Global Deposit %" : "Deposit percent (%)"}
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.5"
                        value={securityDepositPercent}
                        onChange={(event) => {
                          setSecurityDepositPercent(event.target.value);
                          setError(null);
                          setSuccess(null);
                        }}
                        className="mt-2 h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
                      />
                      <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                        <span>Effective rate: {effectiveDepositPercent}%</span>
                        {contractItems.length > 1 && (
                          <button
                            type="button"
                            onClick={() => applyGlobalDepositToAll(securityDepositPercent)}
                            className="font-semibold text-primary hover:underline"
                          >
                            Apply to all {contractItems.length} items
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-border bg-[var(--surface-card-elevated)] px-4 py-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                        Deposit amount
                      </div>
                      <div className="mt-2 text-sm font-semibold text-amber-700 dark:text-amber-400 font-mono">
                        {money(securityDepositAmount)}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {contractItems.length > 1
                          ? `Sum of itemized product deposits (effective ${effectiveDepositPercent}%)`
                          : `Computed from base price ${money(totalProductBaseValue)}`}
                      </div>
                    </div>
                  </div>

                  {/* Security Deposit Payment Terms: Full upfront vs Part payment with buffer */}
                  <div className="mt-4 rounded-xl border border-border bg-[var(--surface-card-elevated)] p-4">
                    <div className="flex items-center justify-between">
                      <div className="text-xs font-semibold text-foreground">
                        Deposit Payment Plan &amp; Buffer
                      </div>
                      <span className="text-[10px] text-muted-foreground font-mono">
                        Total Deposit: {money(securityDepositAmount)}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Customer can pay full security deposit upfront at creation time, or make a part payment with a 20–30 day buffer to complete the full deposit.
                    </p>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setDepositPaymentOption("FULL");
                          setInitialDepositPayment(String(securityDepositAmount));
                        }}
                        className={`rounded-lg border px-3 py-2 text-xs font-semibold transition text-left ${
                          depositPaymentOption === "FULL"
                            ? "border-primary bg-primary/10 text-primary ring-1 ring-primary"
                            : "border-border bg-background text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        <div className="font-bold">Full Payment Upfront</div>
                        <div className="text-[10px] opacity-80 mt-0.5">100% paid at creation ({money(securityDepositAmount)})</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setDepositPaymentOption("PARTIAL");
                          if (!initialDepositPayment) {
                            setInitialDepositPayment(String(Math.round(Number(securityDepositAmount) / 2)));
                          }
                        }}
                        className={`rounded-lg border px-3 py-2 text-xs font-semibold transition text-left ${
                          depositPaymentOption === "PARTIAL"
                            ? "border-primary bg-primary/10 text-primary ring-1 ring-primary"
                            : "border-border bg-background text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        <div className="font-bold">Part Payment + Buffer</div>
                        <div className="text-[10px] opacity-80 mt-0.5">Part now, 20–30 days buffer for full deposit</div>
                      </button>
                    </div>

                    {depositPaymentOption === "PARTIAL" && (
                      <div className="mt-3 grid gap-3 sm:grid-cols-2 border-t border-border/60 pt-3">
                        <div>
                          <label className="text-xs font-medium text-muted-foreground">
                            Upfront Deposit Paid Now (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            max={securityDepositAmount}
                            step="100"
                            value={initialDepositPayment}
                            onChange={(e) => setInitialDepositPayment(e.target.value)}
                            placeholder="e.g. 2000"
                            className="mt-1.5 h-9 w-full rounded-lg border border-border bg-background px-3 text-xs outline-none focus:border-ring"
                          />
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            Remaining Balance: {money(Math.max(Number(securityDepositAmount) - Number(initialDepositPayment || 0), 0))}
                          </div>
                        </div>

                        <div>
                          <label className="text-xs font-medium text-muted-foreground">
                            Buffer Days for Full Deposit
                          </label>
                          <select
                            value={depositBufferDays}
                            onChange={(e) => setDepositBufferDays(e.target.value)}
                            className="mt-1.5 h-9 w-full rounded-lg border border-border bg-background px-3 text-xs outline-none focus:border-ring"
                          >
                            <option value="20">20 Days Buffer</option>
                            <option value="25">25 Days Buffer</option>
                            <option value="30">30 Days Buffer (Standard)</option>
                          </select>
                          <div className="mt-1 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                            Full balance due within {depositBufferDays} days from contract start
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Upfront Security Deposit Payment & Finance Account */}
                    {(depositPaymentOption === "FULL" || Number(initialDepositPayment) > 0) && Number(securityDepositAmount) > 0 && (
                      <div className="mt-3 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/50 dark:bg-sky-950/20 p-3.5">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-900 dark:text-sky-200">
                            <CreditCard className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                            Upfront Deposit Collection &amp; Finance Account
                          </div>
                          <span className="text-[11px] font-semibold text-sky-800 dark:text-sky-300">
                            Collecting: {money(depositPaymentOption === "FULL" ? securityDepositAmount : Number(initialDepositPayment || 0))}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-sky-700/80 dark:text-sky-400">
                          Select the receiving finance account where the customer paid, ensuring accurate double-entry ledger posting.
                        </p>

                        <div className="mt-3 grid gap-3 sm:grid-cols-3">
                          {/* Finance Account */}
                          <div>
                            <label className="text-xs font-medium text-foreground">
                              Receiving Finance Account <span className="text-rose-500">*</span>
                            </label>
                            <select
                              value={depositFinanceAccountId}
                              onChange={(e) => setDepositFinanceAccountId(e.target.value)}
                              className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-3 text-xs outline-none focus:border-ring"
                            >
                              {financeAccounts.length === 0 ? (
                                <option value="">{loadingFinanceAccounts ? "Loading accounts..." : "No accounts found"}</option>
                              ) : (
                                financeAccounts.map((acc) => (
                                  <option key={acc.id} value={acc.id}>
                                    {acc.name} ({acc.kind}{acc.branch_name ? ` · ${acc.branch_name}` : ""})
                                  </option>
                                ))
                              )}
                            </select>
                            <div className="mt-1 text-[10px] text-muted-foreground">
                              Where customer paid deposit
                            </div>
                          </div>

                          {/* Payment Method */}
                          <div>
                            <label className="text-xs font-medium text-foreground">
                              Payment Method <span className="text-rose-500">*</span>
                            </label>
                            <select
                              value={depositPaymentMethod}
                              onChange={(e) => {
                                const newMethod = e.target.value as typeof depositPaymentMethod;
                                setDepositPaymentMethod(newMethod);
                                if (newMethod === "CASH") {
                                  const cashAcc = financeAccounts.find((a) => a.kind === "CASH");
                                  if (cashAcc) setDepositFinanceAccountId(String(cashAcc.id));
                                } else if (newMethod === "UPI") {
                                  const upiOrBank = financeAccounts.find((a) => a.kind === "UPI" || a.kind === "BANK");
                                  if (upiOrBank) setDepositFinanceAccountId(String(upiOrBank.id));
                                } else if (newMethod === "BANK_TRANSFER" || newMethod === "CARD" || newMethod === "CHEQUE") {
                                  const bankAcc = financeAccounts.find((a) => a.kind === "BANK");
                                  if (bankAcc) setDepositFinanceAccountId(String(bankAcc.id));
                                }
                              }}
                              className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-3 text-xs outline-none focus:border-ring"
                            >
                              <option value="CASH">Cash Desk</option>
                              <option value="UPI">UPI / QR Code</option>
                              <option value="BANK_TRANSFER">Bank Transfer (NEFT/RTGS/IMPS)</option>
                              <option value="CARD">Debit / Credit Card</option>
                              <option value="CHEQUE">Cheque</option>
                            </select>
                            <div className="mt-1 text-[10px] text-muted-foreground">
                              Tender used for deposit
                            </div>
                          </div>

                          {/* Transaction / Reference ID */}
                          <div>
                            <label className="text-xs font-medium text-foreground">
                              Reference / UTR / Note (Optional)
                            </label>
                            <input
                              type="text"
                              value={depositReferenceNo}
                              onChange={(e) => setDepositReferenceNo(e.target.value)}
                              placeholder="e.g. UTR12345678, Receipt #"
                              className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-3 text-xs outline-none focus:border-ring"
                            />
                            <div className="mt-1 text-[10px] text-muted-foreground">
                              Transaction reference / UTR
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="mt-3 border-t border-border/60 pt-3">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-medium text-foreground">
                          Security Deposit Due Date
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setDepositDueDate(new Date().toISOString().slice(0, 10))}
                            className="text-[11px] font-medium text-primary hover:underline"
                          >
                            Today (Upfront)
                          </button>
                          {startDate && (
                            <button
                              type="button"
                              onClick={() => setDepositDueDate(startDate)}
                              className="text-[11px] font-medium text-muted-foreground hover:underline"
                            >
                              On Rent Start
                            </button>
                          )}
                        </div>
                      </div>
                      <input
                        type="date"
                        value={depositDueDate}
                        onChange={(e) => setDepositDueDate(e.target.value)}
                        className="mt-1.5 h-9 w-full max-w-xs rounded-lg border border-border bg-background px-3 text-xs outline-none focus:border-ring"
                      />
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Security deposit is collected upfront (due upon activation/delivery, on or before the 1st rent date).
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 md:grid-cols-2">
                    <div>
                      <label className="text-xs font-medium text-muted-foreground">
                        {contractItems.length > 1 ? "Default / Global Yield %" : "Yield rate (%)"}
                      </label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={yieldRatePercent}
                        onChange={(event) => {
                          setYieldRatePercent(event.target.value);
                          setError(null);
                          setSuccess(null);
                        }}
                        className="mt-2 h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
                      />
                      <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                        <span>Monthly yield on base price</span>
                        {contractItems.length > 1 && (
                          <button
                            type="button"
                            onClick={() => applyGlobalYieldToAll(yieldRatePercent)}
                            className="font-semibold text-primary hover:underline"
                          >
                            Apply to all {contractItems.length} items
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-border bg-[var(--surface-card-elevated)] px-4 py-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                        Monthly {isRentPlan ? "Rent" : "Lease"} Amount
                      </div>
                      <div className="mt-2 text-sm font-semibold text-foreground font-mono">
                        {money(monthlyAmount)}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {contractItems.length > 1
                          ? `Sum of monthly dues across ${contractItems.length} products`
                          : `Computed from base price ${money(totalProductBaseValue)}`}
                      </div>
                    </div>
                  </div>

                  {isLeasePlan ? (
                    <div className="mt-4 grid gap-3 md:grid-cols-2">
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">
                          Buyout amount (optional)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={leaseBuyoutAmount}
                          onChange={(event) => {
                            setLeaseBuyoutAmount(event.target.value);
                            setError(null);
                            setSuccess(null);
                          }}
                          className="mt-2 h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
                        />
                        <p className="mt-2 text-xs text-muted-foreground">
                          Leave blank if buyout is not applicable.
                        </p>
                      </div>

                      <div className="flex items-start gap-3 rounded-xl border border-border bg-background px-4 py-3">
                        <input
                          id="ownership-transfer"
                          type="checkbox"
                          checked={ownershipTransferAllowed}
                          onChange={(event) => {
                            setOwnershipTransferAllowed(event.target.checked);
                            setError(null);
                            setSuccess(null);
                          }}
                          className="mt-1 h-4 w-4 rounded border border-border"
                        />
                        <label htmlFor="ownership-transfer" className="text-sm">
                          <div className="font-medium text-foreground">
                            Ownership transfer allowed
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            Enable only if the lease contract allows transfer after fulfillment.
                          </div>
                        </label>
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-border bg-background p-4">
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold text-foreground">Handover notes (optional)</h3>
                      <p className="text-xs text-muted-foreground">
                        Stored on the contract profile for operational handover history.
                      </p>
                    </div>
                    <textarea
                      value={handoverNotes}
                      onChange={(event) => {
                        setHandoverNotes(event.target.value);
                        setError(null);
                        setSuccess(null);
                      }}
                      rows={4}
                      className="mt-4 w-full resize-none rounded-xl border border-border bg-background px-4 py-3 text-sm outline-none transition focus:border-ring"
                      placeholder="Optional notes for condition, delivery, or handover checklist..."
                    />
                  </div>

                  <div className="rounded-xl border border-border bg-background p-4">
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold text-foreground">Contract terms snapshot (optional)</h3>
                      <p className="text-xs text-muted-foreground">
                        Leave empty to use the default system terms snapshot. Stored immutably for audit.
                      </p>
                    </div>
                    <textarea
                      value={contractTermsSnapshot}
                      onChange={(event) => {
                        setContractTermsSnapshot(event.target.value);
                        setError(null);
                        setSuccess(null);
                      }}
                      rows={4}
                      className="mt-4 w-full resize-none rounded-xl border border-border bg-background px-4 py-3 text-sm outline-none transition focus:border-ring"
                      placeholder="Optional custom terms snapshot for lawyer review..."
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-amber-300/60 bg-amber-50/40 p-4 dark:bg-amber-950/15 space-y-3">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">
                  Transport &amp; Van Fare (Transport-Only Finance · Optional)
                </h3>
                <p className="text-xs text-muted-foreground">
                  Add van number, transport boy contact, and van fare for this SFEMI / Rent / Lease contract. Tracked in transport-only finance — nothing is posted to company accounts or customer EMI/rent obligations.
                </p>
              </div>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <input
                  value={vanNumber}
                  onChange={(event) => setVanNumber(event.target.value.toUpperCase())}
                  placeholder="Van / Vehicle Number"
                  className="h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
                />
                <input
                  value={transportBoyName}
                  onChange={(event) => setTransportBoyName(event.target.value)}
                  placeholder="Transport Boy Name"
                  className="h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
                />
                <input
                  value={transportBoyPhone}
                  onChange={(event) => setTransportBoyPhone(event.target.value)}
                  placeholder="Transport Boy Phone"
                  className="h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
                />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={vanFare}
                  onChange={(event) => setVanFare(event.target.value)}
                  placeholder="Van Fare (Off-Ledger ₹)"
                  className="h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
                />
              </div>
              <input
                value={transportNotes}
                onChange={(event) => setTransportNotes(event.target.value)}
                placeholder="Optional transport / route note (not posted to company ledger)"
                className="h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
              />
            </div>

            <div className="rounded-xl border border-border bg-background p-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">
                  {isRentPlan || isLeasePlan ? "Rent Start Date (1st Rent Due Date)" : "Start Date"}
                </h3>
                <p className="text-xs text-muted-foreground">
                  {isRentPlan || isLeasePlan
                    ? "Flexible rent start date. Contract can be activated today, with the first monthly rent demand starting on this date."
                    : "Contract start date used for schedule creation and audit trace."}
                </p>
              </div>

              <input
                type="date"
                value={startDate}
                onChange={(event) => {
                  setStartDate(event.target.value);
                  setError(null);
                  setSuccess(null);
                }}
                className="mt-4 h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring"
              />
            </div>

            <div className="rounded-xl border border-border bg-background p-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">Tenure Months</h3>
                <p className="text-xs text-muted-foreground">
                  EMI tenure is batch-controlled. Rent and lease tenure is manual.
                </p>
              </div>

              <input
                type="number"
                min="1"
                value={isEmiPlan ? String(batch?.duration_months ?? "") : manualTenureMonths}
                onChange={(event) => setManualTenureMonths(event.target.value)}
                disabled={isEmiPlan}
                className="mt-4 h-10 w-full rounded-xl border border-border bg-background px-4 text-sm outline-none transition focus:border-ring disabled:cursor-not-allowed disabled:opacity-60"
              />

              <p className="mt-2 text-xs text-muted-foreground">
                {isEmiPlan
                  ? "Tenure is locked to the selected batch duration."
                  : "Manual tenure is used for rent or lease contracts."}
              </p>
            </div>

            {(isRentPlan || isLeasePlan) && (
              <div className="md:col-span-2 rounded-xl border border-sky-200/80 bg-sky-50/30 p-4 dark:bg-sky-950/15">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">
                    Actual Dates &amp; Overstay Yield Setup
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Optional exact operational dates for collection start, product handover, contract end / return due, and the daily overstay yield basis (defaults to monthly yield ÷ 30 days/month). All dates can also be amended later from Contract Lifecycle with full audit trail.
                  </p>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="text-xs font-medium text-muted-foreground">
                      Collection Start Date
                    </label>
                    <input
                      type="date"
                      value={collectionStartDate}
                      onChange={(e) => setCollectionStartDate(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                    />
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      Defaults to Rent Start Date
                    </p>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground">
                      Product Handover Date
                    </label>
                    <input
                      type="date"
                      value={handoverDate}
                      onChange={(e) => setHandoverDate(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                    />
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      Planned or actual handover date
                    </p>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground">
                      Contract End / Return Due
                    </label>
                    <input
                      type="date"
                      value={expectedReturnDate}
                      onChange={(e) => setExpectedReturnDate(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                    />
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      Blank = Start Date + Tenure
                    </p>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-muted-foreground">
                      Overstay Days Basis (per mo)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="31"
                      value={overstayDaysBasis}
                      onChange={(e) => setOverstayDaysBasis(e.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                    />
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      Daily rate = Monthly yield ÷ {Math.max(1, Number(overstayDaysBasis) || 30)}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </SectionCard>

        <SectionCard
          title="Step 3 · Financial preview"
          description="Review derived contract values before creation."
        >
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <DetailValue
              label="Customer"
              value={customer ? `${customer.name} (${customer.phone})` : "—"}
            />
            <DetailValue
              label={
                contractItems.length > 1
                  ? `Attached Products (${contractItems.length})`
                  : isRentPlan || isLeasePlan
                    ? `Attached Products (${contractItems.length || (product ? 1 : 0)})`
                    : "Product"
              }
              value={
                contractItems.length > 0
                  ? contractItems
                      .map((c) => `${c.quantity}x ${c.product.name}`)
                      .join(", ")
                  : product
                  ? `${product.name}${product.product_code ? ` (${product.product_code})` : ""}`
                  : "—"
              }
            />
            {isRentPlan || isLeasePlan ? (
              <DetailValue
                label="Combined Base Value"
                value={money(totalProductBaseValue)}
              />
            ) : (
              <DetailValue
                label={contractItems.some((it) => it.is_accessory) ? "Bundle Base Total" : "Enabled Modes"}
                value={
                  contractItems.some((it) => it.is_accessory)
                    ? money(totalProductBaseValue)
                    : productModes.length > 0
                      ? productModes.join(" / ")
                      : "—"
                }
              />
            )}
            <DetailValue
              label="Batch"
              value={
                isEmiPlan
                  ? batch
                    ? batch.batch_code || `Batch #${batch.id}`
                    : "—"
                  : "Not applicable"
              }
            />
            <DetailValue
              label="SFEMI ID"
              value={
                isEmiPlan
                  ? luckyId
                    ? `#${luckyId.lucky_number ?? luckyId.id}`
                    : "Auto assign if available"
                  : "Not applicable"
              }
            />
            <DetailValue
              label="Partner"
              value={isEmiPlan ? (partner?.username || "—") : "Not applicable"}
            />
            <DetailValue
              label="Tenure"
              value={tenureMonths > 0 ? `${tenureMonths} months` : "—"}
            />
            <DetailValue
              label="Contract Value"
              value={money(isRentPlan || isLeasePlan ? Number(monthlyAmount) * tenureMonths : totalAmount)}
            />
            <DetailValue
              label={isEmiPlan ? "Default Advance EMI" : "Recurring Amount (monthly)"}
              value={money(monthlyAmount)}
            />
            {!isEmiPlan ? (
              <DetailValue
                label="Security Deposit"
                value={`${depositPercentNumber.toFixed(2)}% · ${money(securityDepositAmount)}`}
              />
            ) : null}
          </div>
        </SectionCard>

        {customer && (isRentPlan || isLeasePlan || isEmiPlan) ? (
          <SectionCard
            title="KYC Readiness"
            description={
              isEmiPlan
                ? "KYC status is shown for reference. The gate is enforced at contract activation, not subscription creation."
                : "Required documents must be present before the contract can be activated. Save as Draft to register now and upload documents later."
            }
          >
            <KycReadinessPanel
              customerId={customer.id}
              planType={planType}
              refreshKey={kycReadinessRefreshKey}
              onReadinessChange={setKycReadiness}
            />
          </SectionCard>
        ) : null}

        {globalLoadingLabel ? <ERPLoadingState label={globalLoadingLabel} /> : null}

        {leadContext ? (
          <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
            <div className="font-medium">Lead context is attached to this subscription flow.</div>
            <div className="mt-1">
              {leadContext.lead ? `Lead #${leadContext.lead}` : "Public lead"} ·{" "}
              {leadContext.leadName || "No lead name"} · {leadContext.leadPhone || "No phone"}
            </div>
            <div className="mt-1 text-xs text-blue-700">
              {leadContext.leadProduct || "No product context provided"} ·{" "}
              {leadContext.leadCity || "No city provided"}
            </div>
            {leadContext.leadNotes ? (
              <div className="mt-2 whitespace-pre-wrap text-xs text-blue-700">
                {leadContext.leadNotes}
              </div>
            ) : null}
            {leadContext.lead ? (
              <div className="mt-3">
                <Link
                  href={`/admin/leads/${leadContext.lead}`}
                  className="inline-flex items-center rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-sm font-medium text-blue-900 transition hover:bg-blue-100"
                >
                  Back to Lead Detail
                </Link>
              </div>
            ) : null}
          </div>
        ) : null}

        {prefillMessages.length > 0 ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <div className="font-medium">Some URL prefills were not applied.</div>
            <ul className="mt-2 list-disc pl-5">
              {prefillMessages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {error ? (
          <ERPErrorState
            title={
              isEditMode
                ? isEmiPlan
                  ? "Unable to update subscription"
                  : "Unable to update contract"
                : isEmiPlan
                  ? "Unable to create subscription"
                  : "Unable to create contract"
            }
            description={error}
            onRetry={isEditMode || canActivate ? () => void handleSubmit() : undefined}
          />
        ) : null}

        {success ? (
          <SectionCard
            title={isEmiPlan ? "Subscription created" : "Contract created"}
            description={
              isEmiPlan
                ? "The contract was created successfully and is ready for downstream workflows."
                : "Contract created successfully. Upload KYC/signature and open the generated contract PDF from the documents list."
            }
          >
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <DetailValue label="Subscription ID" value={`#${success.id}`} />
              <DetailValue label="Plan Type" value={formatPlanTypeLabel(success.plan_type || planType || "EMI")} />
              <DetailValue label="Status" value={success.status || "ACTIVE"} />
              <DetailValue
                label={isEmiPlan ? "Monthly Advance EMI" : "Recurring Amount (monthly)"}
                value={money(success.monthly_amount || monthlyAmount)}
              />
            </div>

            <div className="mt-5 rounded-xl border border-border bg-background p-4">
              {docUploadError ? (
                <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                  <div className="font-medium">Document Upload Failed</div>
                  <div className="mt-1">{docUploadError}</div>
                  <div className="mt-2 text-xs opacity-90">Please retry uploading the documents below, or do it later from the contract detail page.</div>
                </div>
              ) : null}

              {(!!photoFile || signatureFile || docUploadError) && (!Array.isArray(success.documents) || success.documents.length === 0) ? (
                <div className="mb-6 border-b border-border pb-6">
                  <div className="text-sm font-semibold text-foreground mb-4">Retry KYC and Signature Uploads</div>
                  <div className="grid gap-4 md:grid-cols-2">
                    <div>
                      <label htmlFor="retry-photo-file" className="text-xs font-medium text-muted-foreground">Customer photo</label>
                      <input
                        id="retry-photo-file"
                        type="file"
                        accept="image/*"
                        onChange={(event) => {
                          const file = (event.target.files ?? [])[0] ?? null;
                          setPhotoFile(file);
                          setDocUploadError(null);
                        }}
                        className="mt-2 block w-full text-sm"
                      />
                      <div className="mt-2 text-xs text-muted-foreground">
                        {photoFile ? photoFile.name : "No file selected"}
                      </div>
                    </div>

                    <div>
                      <label htmlFor="retry-signature-file" className="text-xs font-medium text-muted-foreground">Customer signature file</label>
                      <input
                        id="retry-signature-file"
                        type="file"
                        onChange={(event) => {
                          const file = (event.target.files ?? [])[0] ?? null;
                          setSignatureFile(file);
                          setDocUploadError(null);
                        }}
                        className="mt-2 block w-full text-sm"
                      />
                      <div className="mt-2 text-xs text-muted-foreground">
                        {signatureFile ? signatureFile.name : "No file selected"}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void handleUploadSelectedDocuments();
                      }}
                      disabled={docUploadBusy}
                      className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {docUploadBusy ? "Uploading..." : "Retry Upload"}
                    </button>
                  </div>
                </div>
              ) : null}

              {Array.isArray(success.documents) && success.documents.length > 0 ? (
                <div className="mt-4 grid gap-2">
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                      Attached documents
                    </div>
                    <div className="grid gap-2 md:grid-cols-2">
                      {success.documents.slice(0, 8).map((doc) => {
                        const id = Number((doc as Record<string, unknown>).id ?? 0);
                        const type = String((doc as Record<string, unknown>).document_type ?? "");
                        const url = (doc as Record<string, unknown>).file_url;
                        const href = typeof url === "string" ? url : null;
                        return (
                          <div
                            key={`${type}-${id}`}
                            className="rounded-xl border border-border bg-[var(--surface-card-elevated)] px-4 py-3"
                          >
                            <div className="text-sm font-medium text-foreground">{type || "Document"}</div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {href ? "Ready" : "No file URL"}
                            </div>
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noreferrer"
                                className="mt-2 inline-flex text-sm font-medium text-sky-700 hover:underline"
                              >
                                Open file
                              </a>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Full document list is available in the subscription detail page.
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
                    No documents attached yet.
                  </div>
                )}
              </div>

            {/* Customer Digital Signature & Mobile Signing Section */}
            {(() => {
              const hasAttachedSignature = Boolean(
                Array.isArray(success.documents) &&
                  success.documents.some(
                    (doc) =>
                      String((doc as Record<string, unknown>).document_type ?? "").toUpperCase() ===
                        "CUSTOMER_SIGNATURE" &&
                      Boolean((doc as Record<string, unknown>).file_url)
                  )
              );

              return (
                <div className="mt-5 rounded-2xl border border-sky-200 bg-sky-50/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">Customer Digital Signature</span>
                        {hasAttachedSignature ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                            ✓ Signed & Attached
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                            ⏳ Signature Required
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 max-w-xl">
                        {hasAttachedSignature
                          ? "The customer's digital signature is attached to this agreement and will automatically appear on printed contracts with its verified timestamp."
                          : "Customer signature is not yet attached. Send a secure signing link to their phone via WhatsApp or SMS, email via Gmail, or scan the on-screen QR code."}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSignatureModalOpen(true)}
                        className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-sky-700"
                      >
                        <span>📲</span>
                        <span>{hasAttachedSignature ? "View Signing Link / QR" : "Send Mobile Signing Link (WhatsApp / Gmail / QR)"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Link
                href={
                  isRentPlan || isLeasePlan
                    ? `/admin/rent-lease/contracts/${success.id}/contract/print`
                    : `/admin/subscriptions/${success.id}/contract/print`
                }
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-[#8a5a22] bg-[#f0dfbd] px-3.5 py-2 text-sm font-semibold text-[#5e3818] shadow-sm transition hover:bg-[#e6d1a8]"
              >
                <span>🖨</span>
                <span>Print Final Contract</span>
              </Link>

              <Link
                href={`/admin/subscriptions/${success.id}`}
                className="inline-flex items-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
              >
                Open Detail
              </Link>

              <Link
                href="/admin/subscriptions"
                className="inline-flex items-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
              >
                Back to Register
              </Link>

              {returnToLeadHref ? (
                <Link
                  href={returnToLeadHref}
                  className="inline-flex items-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
                >
                  Return to Lead
                </Link>
              ) : null}

              <button
                type="button"
                onClick={() => {
                  void prepareNextWithSameSetup();
                }}
                className="inline-flex items-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted"
              >
                Create Another With Same Setup
              </button>
            </div>

            <CustomerSignatureLinkModal
              subscriptionId={success.id}
              isOpen={signatureModalOpen}
              onClose={() => setSignatureModalOpen(false)}
              onSignatureUpdated={() => void refreshSuccess(success.id)}
            />
          </SectionCard>
        ) : null}

        {success ? null : (
          <>
            <SectionCard
              title="Step 3 · Identity & Supporting Documents"
              description="Upload or remotely collect ID proof, passport-type customer photo, signature, and supporting tenancy proof, then personally inspect and approve KYC."
            >
              {/* Customer Photo ID Proof & KYC Workfield (all plan types; Tenancy Proof shown for Rent/Lease) */}
              {customer ? (
                <div className="mb-5 rounded-xl border border-primary/20 bg-primary/5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/10 pb-3">
                    <div>
                      <div className="text-sm font-semibold text-foreground">
                        {isRentPlan || isLeasePlan
                          ? "Rent & Lease KYC & Supporting Documents Workfield"
                          : "Photo ID Proof & KYC Verification (Attached to Contract PDF)"}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {isRentPlan || isLeasePlan
                          ? "Rent and Lease contracts require verified KYC (ID + address proof) and a supporting Rent Agreement where the furniture is placed."
                          : "Attach Aadhaar, Voter ID, PAN, or other official Photo ID proof so it prints directly on the contract PDF/paper."}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setMobileHandoverConfig({
                            sessionType: "KYC_BUNDLE",
                            title: "Remote KYC Link (Photo, Signature & ID)",
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 transition"
                      >
                        <Smartphone className="h-3.5 w-3.5" />
                        <span>Send Remote KYC Link / QR</span>
                      </button>
                      {isCustomerKycApproved(customer.kyc_status) &&
                      customer.kyc_photo_verified &&
                      customer.kyc_signature_verified &&
                      customer.kyc_documents_verified ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 dark:bg-emerald-950/40 px-3 py-1 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>KYC Approved Profile</span>
                        </span>
                      ) : isCustomerKycApproved(customer.kyc_status) || kycReadiness?.can_activate ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 dark:bg-emerald-950/40 px-3 py-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                            ✓ KYC Approved ({customer.kyc_status || "APPROVED"})
                          </span>
                          {(isRentPlan || isLeasePlan) ? (
                            rentAgreementFile ? (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 dark:bg-emerald-950/40 px-3 py-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                                ✓ Tenancy Proof Attached
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-100 dark:bg-blue-950/40 px-3 py-1 text-xs font-medium text-blue-800 dark:text-blue-300">
                                Tenancy Proof Ready to Upload
                              </span>
                            )
                          ) : null}
                        </div>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 dark:bg-amber-950/40 px-3 py-1 text-xs font-medium text-amber-800 dark:text-amber-300">
                          {isRentPlan || isLeasePlan
                            ? "⚠ KYC Action Required for Activation"
                            : "Optional here · Attach Photo ID Proof"}
                        </span>
                      )}
                    </div>
                  </div>

                  {remoteCaptureNotice ? (
                    <div className="mt-3 flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                      <span>{remoteCaptureNotice}</span>
                    </div>
                  ) : null}

                  <div className={`mt-4 grid gap-4 ${isRentPlan || isLeasePlan ? "md:grid-cols-2" : ""}`}>
                    <div>
                      <label htmlFor="id-doc-type" className="text-xs font-medium text-muted-foreground">
                        Customer Photo ID Document Type
                      </label>
                      <select
                        id="id-doc-type"
                        value={idDocType}
                        onChange={(e) => setIdDocType(e.target.value)}
                        className="mt-1 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                      >
                        <option value="AADHAAR">Aadhaar Card (Masked)</option>
                        <option value="PAN">PAN Card</option>
                        <option value="VOTER_ID">Voter ID</option>
                        <option value="DRIVING_LICENSE">Driving License</option>
                        <option value="PASSPORT">Passport</option>
                        <option value="OTHER">Other Official ID</option>
                      </select>

                      <label htmlFor="id-doc-file" className="mt-3 block text-xs font-medium text-muted-foreground">
                        Upload Photo ID Proof (PDF or Image)
                      </label>
                      <input
                        id="id-doc-file"
                        type="file"
                        accept="image/*,application/pdf"
                        onChange={(event) => {
                          const file = (event.target.files ?? [])[0] ?? null;
                          setIdDocFile(file);
                          setDocUploadError(null);
                        }}
                        className="mt-1 block w-full text-sm"
                      />
                      <div className="mt-1 text-xs">
                        {idDocFile ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                            ✓ Selected: {idDocFile.name}
                          </span>
                        ) : isCustomerKycApproved(customer.kyc_status) || kycReadiness?.can_activate ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                            ✓ Existing verified KYC on file ({customer.kyc_status || "APPROVED"})
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Upload to verify customer KYC & attach to contract PDF</span>
                        )}
                      </div>
                    </div>

                    {(isRentPlan || isLeasePlan) ? (
                      <div>
                        <label htmlFor="rent-agreement-file" className="text-xs font-medium text-muted-foreground">
                          Supporting Document: Rent Agreement / Tenancy Proof (Required for Rent/Lease)
                        </label>
                        <input
                          id="rent-agreement-file"
                          type="file"
                          accept="image/*,application/pdf"
                          onChange={(event) => {
                            const file = (event.target.files ?? [])[0] ?? null;
                            setRentAgreementFile(file);
                            setRentDocSyncedToProfile(false);
                            setDocUploadError(null);
                          }}
                          className="mt-1 block w-full text-sm"
                        />
                        <div className="mt-1 text-xs">
                          {rentAgreementFile ? (
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-1">
                              ✓ Attached: {rentAgreementFile.name} ({(rentAgreementFile.size / 1024).toFixed(1)} KB)
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              Required residential proof of physical premises where rented/leased items are deployed.
                            </span>
                          )}
                        </div>
                        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                          Provides legal proof of physical premises where rented/leased items are deployed.
                        </p>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="grid gap-6 md:grid-cols-2">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="photo-file" className="text-xs font-semibold text-muted-foreground">
                      Customer Passport Photo {customer?.profile_photo_url ? "(On Profile)" : ""}
                    </label>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setPhotoInputMode("passport")}
                        className={`rounded px-2 py-0.5 text-xs font-medium transition ${
                          photoInputMode === "passport"
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        ✂ Passport Cropper
                      </button>
                      <button
                        type="button"
                        onClick={() => setPhotoInputMode("upload")}
                        className={`rounded px-2 py-0.5 text-xs font-medium transition ${
                          photoInputMode === "upload"
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        📁 Quick Upload
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMobileHandoverConfig({
                            sessionType: "PASSPORT_PHOTO",
                            title: "Customer Passport Photo Upload",
                          })
                        }
                        className="flex items-center gap-1 rounded px-2.5 py-0.5 text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm transition"
                      >
                        <Smartphone className="h-3 w-3" />
                        <span>📱 Send Link / QR Photo</span>
                      </button>
                    </div>
                  </div>

                  {photoInputMode === "passport" ? (
                    <PassportPhotoStudio
                      compact
                      initialPreviewUrl={photoPreview}
                      onChange={(file, dataUrl) => {
                        if (photoPreview && photoPreview.startsWith("blob:")) {
                          URL.revokeObjectURL(photoPreview);
                        }
                        setPhotoFile(file);
                        setPhotoPreview(dataUrl);
                        setDocUploadError(null);
                      }}
                    />
                  ) : (
                    <div>
                      <input
                        id="photo-file"
                        type="file"
                        accept="image/*"
                        onChange={(event) => {
                          const file = (event.target.files ?? [])[0] ?? null;
                          handlePhotoChange(file);
                        }}
                        className="mt-1 block w-full text-sm"
                      />
                      <div className="mt-1 text-xs text-muted-foreground">
                        Upload JPG, PNG, or WEBP passport-size customer portrait.
                      </div>
                    </div>
                  )}

                  {photoPreview && photoInputMode === "upload" ? (
                    <div className="mt-3 flex items-start gap-3">
                      <div className="relative flex h-28 w-[86px] items-center justify-center overflow-hidden rounded-xl border-2 border-emerald-300 bg-white p-0.5 shadow-sm">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={photoPreview} alt="Customer photo preview" className="h-full w-full rounded-lg object-cover" />
                        <button
                          type="button"
                          onClick={() => handlePhotoChange(null)}
                          className="absolute right-1 top-1 rounded-full bg-slate-900/60 p-1 text-[10px] text-white hover:bg-slate-900"
                          title="Remove photo"
                        >
                          ✕
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPhotoInputMode("passport")}
                        className="rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/10"
                      >
                        Crop as Passport
                      </button>
                    </div>
                  ) : !photoPreview && customer?.profile_photo_url ? (
                    <div className="mt-2 relative flex h-28 w-[86px] items-center justify-center overflow-hidden rounded-xl border border-emerald-200 bg-white p-0.5 shadow-sm">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={customer.profile_photo_url} alt="Customer profile photo" className="h-full w-full rounded-lg object-cover" />
                      <div className="absolute bottom-0 inset-x-0 bg-emerald-900/80 py-0.5 text-center text-[9px] font-medium text-white">
                        ✓ On Profile
                      </div>
                    </div>
                  ) : !photoPreview ? (
                    <div className="text-xs text-muted-foreground">
                      {photoFile ? photoFile.name : "No photo selected"}
                    </div>
                  ) : null}
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-muted-foreground">Customer Signature</label>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setSignatureInputMode("draw")}
                        className={`rounded px-2 py-0.5 text-xs font-medium transition ${
                          signatureInputMode === "draw"
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        ✍ Draw on screen
                      </button>
                      <button
                        type="button"
                        onClick={() => setSignatureInputMode("upload")}
                        className={`rounded px-2 py-0.5 text-xs font-medium transition ${
                          signatureInputMode === "upload"
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        📁 Upload image
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMobileHandoverConfig({
                            sessionType: "SIGNATURE",
                            title: "Customer Digital Signature",
                          })
                        }
                        className="flex items-center gap-1 rounded px-2.5 py-0.5 text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm transition"
                      >
                        <Smartphone className="h-3 w-3" />
                        📱 Send Link / QR Sign
                      </button>
                    </div>
                  </div>

                  <div className="mt-2">
                    {signatureInputMode === "draw" ? (
                      <div className="space-y-2">
                        <SignatureCanvas
                          height={140}
                          label="Customer Signature Pad"
                          onChange={handleSignatureCanvasChange}
                        />
                        <div className="text-[11px] text-muted-foreground">
                          Draw signature with touchscreen, stylus, or mouse.
                        </div>
                      </div>
                    ) : (
                      <div>
                        <input
                          id="signature-file"
                          type="file"
                          accept="image/*"
                          onChange={(event) => {
                            const file = (event.target.files ?? [])[0] ?? null;
                            handleSignatureFileChange(file);
                          }}
                          className="mt-1 block w-full text-sm"
                        />
                        <div className="mt-1 text-xs text-muted-foreground">
                          Upload JPG, PNG, or WEBP customer signature image.
                        </div>
                      </div>
                    )}
                  </div>

                  {signaturePreview ? (
                    <div className="mt-3">
                      <div className="text-[11px] font-medium text-emerald-700">✓ Customer signature captured</div>
                      <div className="relative mt-1 flex h-20 w-56 items-center justify-center rounded-xl border border-emerald-300 bg-white p-2 shadow-sm">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={signaturePreview}
                          alt="Signature preview"
                          className="max-h-16 max-w-full object-contain filter contrast-125"
                        />
                        <button
                          type="button"
                          onClick={handleClearSignature}
                          className="absolute right-1 top-1 rounded-full bg-slate-200 p-1 text-[10px] text-slate-700 hover:bg-slate-300"
                          title="Clear signature"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ) : customer?.signature_url ? (
                    <div className="mt-3">
                      <div className="text-[11px] font-medium text-emerald-700">
                        ✓ Registered party signature on file (will be used on contract unless overridden above)
                      </div>
                      <div className="relative mt-1 flex h-20 w-56 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50/50 p-2 shadow-sm">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={customer.signature_url}
                          alt="Registered party signature"
                          className="max-h-16 max-w-full object-contain"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 text-xs text-muted-foreground">
                      {signatureFile ? signatureFile.name : "No signature captured yet"}
                    </div>
                  )}
                </div>
              </div>

              {customer ? (
                <AdminKycPersonalVerificationPanel
                  customer={customer}
                  subscriptionId={subscriptionId}
                  idDocFile={idDocFile}
                  idDocType={idDocType}
                  supportingDocFile={rentAgreementFile}
                  supportingDocLabel={
                    isRentPlan || isLeasePlan ? "Rent Agreement / Tenancy Proof" : "Supporting Document"
                  }
                  photoFile={photoFile}
                  photoPreview={photoPreview}
                  signatureFile={signatureFile}
                  signaturePreview={signaturePreview}
                  onApproved={(res) => {
                    setCustomer((prev) =>
                      prev && prev.id === res.id
                        ? {
                            ...prev,
                            kyc_status: res.kyc_status,
                            profile_photo_url: res.profile_photo_url ?? prev.profile_photo_url,
                            signature_url: res.signature_url ?? prev.signature_url,
                            signature_updated_at: res.signature_updated_at ?? prev.signature_updated_at,
                            kyc_photo_verified: res.kyc_photo_verified,
                            kyc_signature_verified: res.kyc_signature_verified,
                            kyc_documents_verified: res.kyc_documents_verified,
                            kyc_reviewed_by_username: res.kyc_reviewed_by_username,
                            kyc_reviewed_at: res.kyc_reviewed_at,
                            kyc_verification_notes: res.kyc_verification_notes,
                          }
                        : prev
                    );
                    if (rentAgreementFile) {
                      setRentDocSyncedToProfile(true);
                    }
                    setIdDocFile(null);
                    setPhotoFile(null);
                    setPhotoPreview(null);
                    setSignatureFile(null);
                    setSignaturePreview(null);
                    setKycReadinessRefreshKey((k) => k + 1);
                    setDocUploadError(null);
                    playScanBeep(true);
                  }}
                />
              ) : null}
            </SectionCard>

            <SectionCard
              title="Create contract"
              description="Submit only after verifying customer, product, plan structure, and financial preview."
            >
              {submitBlockers.length > 0 ? (
                <div
                  data-testid="submit-blockers"
                  className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
                >
                  <div className="font-semibold">
                    Complete these before the contract can be activated:
                  </div>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {submitBlockers.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                  {!isEmiPlan && canSaveAsDraft ? (
                    <div className="mt-2.5 text-xs font-normal text-amber-800">
                      💡 <strong>Save as Draft</strong> is available: you can save this contract as a draft now and complete document uploads before delivery.
                    </div>
                  ) : null}
                </div>
              ) : !isEmiPlan && kycReadiness && !kycReadiness.can_activate ? (
                <div className="mb-4 rounded-xl border border-sky-300 bg-sky-50 px-4 py-3 text-sm text-sky-900">
                  Documents are still outstanding, so this contract cannot be activated yet.
                  <strong> Save as Draft</strong> to register it now and upload the documents later.
                </div>
              ) : null}

              <div className={variant === "drawer" ? "popup-action-bar items-center" : "flex flex-wrap gap-3"}>
                <button
                  type="button"
                  onClick={() => { void handleSubmit(); }}
                  disabled={!canActivate || submitting}
                  data-testid="activate-contract-button"
                  className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting
                    ? isEditMode
                      ? "Saving Changes..."
                      : isEmiPlan
                        ? "Creating Subscription..."
                        : "Creating Contract..."
                    : isEditMode
                      ? "Update Contract"
                      : isEmiPlan
                        ? "Create Subscription"
                        : "Activate Contract"}
                </button>

                {!isEmiPlan && !isEditMode ? (
                  <button
                    type="button"
                    onClick={() => { void handleSubmit({ saveAsDraft: true }); }}
                    disabled={!canSaveAsDraft || submitting}
                    data-testid="save-draft-button"
                    className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {submitting ? "Saving..." : "Save as Draft"}
                  </button>
                ) : null}

                {!isEditMode ? (
                  <button
                    type="button"
                    onClick={resetForFreshCreate}
                    disabled={submitting}
                    className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    Reset Form
                  </button>
                ) : null}

                <Link
                  href={isEditMode ? `/admin/subscriptions/${subscriptionId}` : "/admin/subscriptions"}
                  className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted"
                >
                  Cancel
                </Link>
              </div>
            </SectionCard>
          </>
        )}
      </div>

      {/* Mobile Customer Onboarding Handover Modal (Signature / Passport Photo / Complete Remote KYC Bundle) */}
      {mobileHandoverConfig && (
        <MobileHandoverModal
          isOpen={Boolean(mobileHandoverConfig)}
          onClose={() => setMobileHandoverConfig(null)}
          sessionType={mobileHandoverConfig.sessionType}
          title={mobileHandoverConfig.title}
          customerId={customer?.id}
          customerName={customer?.name}
          customerPhone={customer?.phone}
          customerEmail={customer?.email}
          planType={planType || undefined}
          idDocTypeHint={idDocType}
          requireSupportingDoc={isRentPlan || isLeasePlan}
          onSignatureCaptured={(dataUrl) => {
            const file = dataUrlToFile(
              dataUrl,
              `signature_${customer?.name?.replace(/\s+/g, "_") || "customer"}_${Date.now()}.png`
            );
            setSignatureFile(file);
            setSignaturePreview(dataUrl);
            setDocUploadError(null);
            setRemoteCaptureNotice("Customer signature received live — check it against the ID document below.");
            playScanBeep(true);
          }}
          onPhotoCaptured={(dataUrl) => {
            const file = dataUrlToFile(
              dataUrl,
              `passport_photo_${customer?.name?.replace(/\s+/g, "_") || "customer"}_${Date.now()}.jpg`
            );
            setPhotoFile(file);
            setPhotoPreview(dataUrl);
            setDocUploadError(null);
            setRemoteCaptureNotice("Passport-type customer photo received live — check it against the ID document below.");
            playScanBeep(true);
          }}
          onKycBundleCaptured={(bundle) => {
            const receivedParts: string[] = [];
            if (bundle.photo_data) {
              const pFile = dataUrlToFile(
                bundle.photo_data,
                `passport_photo_${customer?.name?.replace(/\s+/g, "_") || "customer"}_${Date.now()}.jpg`
              );
              setPhotoFile(pFile);
              setPhotoPreview(bundle.photo_data);
              receivedParts.push("Passport Photo");
            }
            if (bundle.signature_data) {
              const sFile = dataUrlToFile(
                bundle.signature_data,
                `signature_${customer?.name?.replace(/\s+/g, "_") || "customer"}_${Date.now()}.png`
              );
              setSignatureFile(sFile);
              setSignaturePreview(bundle.signature_data);
              receivedParts.push("Signature");
            }
            if (bundle.id_doc_data) {
              const idFile = dataUrlToFile(
                bundle.id_doc_data,
                bundle.id_doc_name || `id_proof_${Date.now()}.jpg`
              );
              setIdDocFile(idFile);
              if (bundle.id_doc_type) {
                setIdDocType(bundle.id_doc_type);
              }
              receivedParts.push("ID Document");
            }
            if (bundle.supporting_doc_data) {
              const suppFile = dataUrlToFile(
                bundle.supporting_doc_data,
                bundle.supporting_doc_name || `supporting_doc_${Date.now()}.pdf`
              );
              setRentAgreementFile(suppFile);
              setRentDocSyncedToProfile(false);
              receivedParts.push("Supporting Document");
            }
            if (receivedParts.length > 0) {
              setRemoteCaptureNotice(
                `Received via remote KYC link: ${receivedParts.join(", ")}. Personally verify them side-by-side below before approving KYC.`
              );
            }
            setDocUploadError(null);
            playScanBeep(true);
          }}
        />
      )}

      {/* Contract Variant & Accessory Selection Modal (Rent / Lease) */}
      {contractAccPanel && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:p-4">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setContractAccPanel(null)} />
          <div className="relative z-10 w-full max-w-xl max-h-[90dvh] flex flex-col rounded-2xl border border-border bg-background shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3 sm:px-5 sm:py-4">
              <h2 className="text-base font-semibold text-foreground">Contract Variants &amp; Accessories</h2>
              <button
                type="button"
                onClick={() => setContractAccPanel(null)}
                className="rounded p-1.5 text-muted-foreground hover:bg-muted"
              >
                ✕
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
              <AccessorySelectionPanel
                key={`contract-acc-${contractAccPanel.productId}-${contractAccPanel.basketItemId}-${contractAccPanel.defaultOpenSetup ? "setup" : "select"}`}
                productId={contractAccPanel.productId}
                mode="contract"
                parentQuantity={contractAccPanel.parentQuantity}
                defaultOpenSetup={contractAccPanel.defaultOpenSetup}
                onSwitchParentVariant={(pv: ParentVariantOption) => {
                  const targetBasketId = contractAccPanel.basketItemId;
                  setContractItems((prev) =>
                    prev.map((it) =>
                      it.id === targetBasketId
                        ? {
                            ...it,
                            product: {
                              ...it.product,
                              id: pv.product_id,
                              name: pv.name,
                              product_code: pv.product_code,
                              sku: pv.sku,
                              base_price: pv.base_price,
                              available_qty: pv.available_stock,
                              on_hand_qty: pv.available_stock,
                              is_emi_enabled: pv.is_emi_enabled ?? it.product.is_emi_enabled,
                              is_rent_enabled: pv.is_rent_enabled ?? it.product.is_rent_enabled,
                              is_lease_enabled: pv.is_lease_enabled ?? it.product.is_lease_enabled,
                            },
                            unit_base_price: Number(pv.base_price || 0).toFixed(2),
                          }
                        : it
                    )
                  );
                  if (isEmiPlan || contractItems[0]?.id === targetBasketId) {
                    setProduct((curr) =>
                      curr
                        ? {
                            ...curr,
                            id: pv.product_id,
                            name: pv.name,
                            product_code: pv.product_code,
                            sku: pv.sku,
                            base_price: pv.base_price,
                            available_qty: pv.available_stock,
                            on_hand_qty: pv.available_stock,
                            is_emi_enabled: pv.is_emi_enabled ?? curr.is_emi_enabled,
                            is_rent_enabled: pv.is_rent_enabled ?? curr.is_rent_enabled,
                            is_lease_enabled: pv.is_lease_enabled ?? curr.is_lease_enabled,
                          }
                        : curr
                    );
                  }
                  setContractAccPanel((prev) => (prev ? { ...prev, productId: pv.product_id } : null));
                }}
                onConfirm={handleContractAccessoryConfirm}
                onCancel={() => setContractAccPanel(null)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Quick Opening Stock Drawer */}
      <QuickOpeningStockDrawer
        open={stockDrawer.open}
        onClose={() => setStockDrawer({ open: false, product: null })}
        initialProduct={stockDrawer.product}
        onStockPosted={handleStockPosted}
      />
    </ERPPageShell>
  );
}
