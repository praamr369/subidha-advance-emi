import { apiFetch } from "@/lib/api";

export type BillingProductSearchRow = {
  id: number;
  name: string;
  full_name?: string;
  product_code?: string | null;
  sku?: string | null;
  category?: string | null;
  subcategory?: string | null;
  base_price: string;
  sale_price: string;
  wholesale_price?: string | null;
  cost_price?: string | null;
  cost_source?: string | null;
  location_available_qty?: string | null;
  gst_rate?: string | null;
  image?: string | null;
  image_url?: string | null;
  thumbnail_url?: string | null;
  attributes?: Record<string, unknown>;
  is_active: boolean;
  is_emi_enabled?: boolean;
  is_rent_enabled?: boolean;
  is_lease_enabled?: boolean;
  is_direct_sale_enabled?: boolean;
  lifecycle_status?: string | null;
  inventory_item_id?: number | null;
  current_stock_qty?: string | null;
  stock_tracking_enabled?: boolean;
  delivery_stock_bridge_enabled?: boolean;
  inventory_ready?: boolean;
  inventory_status: {
    on_hand: string;
    branch_on_hand?: string | null;
    location_available_qty?: string | null;
    reserved: string;
    available: string;
    incoming: string;
    reorder_level_qty?: string;
    is_in_stock: boolean;
    is_low_stock?: boolean;
    requires_purchase: boolean;
    needs_refill?: boolean;
    stock_health?: "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK" | "NOT_TRACKED";
    recommended_refill_qty?: string;
    open_stock_needs_count?: number;
  };
  last_sale_price?: string | null;
  stock_item_type?: "FINISHED_GOOD" | "ACCESSORY" | "RAW_MATERIAL" | null;
  brand?: string;
  hsn_sac_code?: string;
  unit_of_measure?: string;
  base_specs?: Record<string, string>;
  description?: string;
  accessories?: Array<{
    id: number;
    name: string;
    product_code?: string | null;
    sku?: string | null;
    quantity: string;
    included_in_price: boolean;
  }>;
};

export type BillingProductSearchResponse = {
  count: number;
  page?: number;
  page_size?: number;
  results: BillingProductSearchRow[];
};

export type DirectSalePreviewPayload = {
  lines: Array<{
    product_id: number;
    quantity: number;
    unit_price: number;
    discount_amount?: number;
    tax_rate?: number;
  }>;
  paid_amount?: number;
};

export type DirectSalePreviewResponse = {
  line_totals: Array<{
    product_id: number;
    product_name: string;
    sku?: string | null;
    quantity: string;
    unit_price: string;
    discount_amount: string;
    tax_rate: string;
    line_total: string;
    requires_purchase: boolean;
  }>;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  grand_total: string;
  stock_warnings: Array<{
    product_id: number;
    product_name: string;
    requested_quantity: string;
    available_quantity: string;
    shortage_quantity: string;
    message: string;
  }>;
  inventory_requirements_preview: Array<Record<string, unknown>>;
  payment_balance_preview: {
    paid_amount: string;
    balance_due: string;
  };
};

export type InventoryRequirementRow = {
  id: number;
  product_id: number;
  product_name: string;
  required_quantity: string;
  available_quantity: string;
  shortage_quantity: string;
  source_module: string;
  source_object_id?: string | null;
  customer_id?: number | null;
  customer_name?: string | null;
  status: string;
  priority: string;
  note?: string | null;
  created_at: string;
};

export async function searchAdminBillingProducts(params: {
  q?: string;
  stock?: "all" | "in_stock" | "low_stock" | "out_of_stock";
  include_inactive?: boolean;
  include_inventory?: boolean;
  direct_sale_enabled?: boolean;
  stock_location_id?: number | null;
  page?: number;
  page_size?: number;
}): Promise<BillingProductSearchResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.stock) qs.set("stock", params.stock);
  if (params.include_inactive) qs.set("include_inactive", "1");
  if (params.include_inventory) qs.set("include_inventory", "true");
  if (params.direct_sale_enabled) qs.set("direct_sale_enabled", "true");
  if (params.stock_location_id) qs.set("stock_location_id", String(params.stock_location_id));
  if (params.page) qs.set("page", String(params.page));
  if (params.page_size) qs.set("page_size", String(params.page_size));
  return apiFetch<BillingProductSearchResponse>(
    `/admin/billing/products/search/${qs.toString() ? `?${qs}` : ""}`
  );
}

export const searchBillingProducts = searchAdminBillingProducts;

export async function searchCashierBillingProducts(params: {
  q?: string;
  stock?: "all" | "in_stock" | "low_stock" | "out_of_stock";
}): Promise<BillingProductSearchResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.stock) qs.set("stock", params.stock);
  return apiFetch<BillingProductSearchResponse>(
    `/cashier/billing/products/search/${qs.toString() ? `?${qs}` : ""}`
  );
}

export async function previewAdminDirectSaleBilling(
  payload: DirectSalePreviewPayload
): Promise<DirectSalePreviewResponse> {
  return apiFetch<DirectSalePreviewResponse>("/admin/direct-sales/preview/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function previewCashierDirectSaleBilling(
  payload: DirectSalePreviewPayload
): Promise<DirectSalePreviewResponse> {
  return apiFetch<DirectSalePreviewResponse>("/cashier/direct-sales/preview/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function listAdminInventoryRequirements(params: {
  status?: string;
  source_module?: string;
}): Promise<{ count: number; results: InventoryRequirementRow[] }> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.source_module) qs.set("source_module", params.source_module);
  return apiFetch<{ count: number; results: InventoryRequirementRow[] }>(
    `/admin/inventory/requirements/${qs.toString() ? `?${qs}` : ""}`
  );
}

// Enterprise Purchase Needs Workbench Types
export type PurchaseNeedsRow = {
  id: number;
  need_no: string;
  product_id: number;
  product_name: string;
  product_code: string;
  source_module: string;
  required_quantity: string;
  available_quantity: string;
  shortage_quantity: string;
  unit_cost?: string | null;
  estimated_cost?: string | null;
  customer_name?: string | null;
  priority: string;
  status: string;
  created_at: string;
};

export type PurchaseNeedsGroupedRow = {
  product_id: number | null;
  product_code: string;
  product_name: string;
  request_count: number;
  total_required_qty: string;
  total_shortage_qty: string;
  available_quantity: string;
  highest_priority: string;
  unit_cost?: string | null;
  estimated_cost?: string | null;
  customers: string[];
  need_ids: number[];
  sources: string[];
};

export type PurchaseNeedsPayload = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  summary: {
    total_open: number;
    total_all: number;
    total_open_shortage_qty?: string;
    total_open_estimated_cost?: string;
    missing_cost_count?: number;
    grouped_product_count?: number;
    by_source: Record<string, number>;
  };
  grouped_by_product?: PurchaseNeedsGroupedRow[];
  results: PurchaseNeedsRow[];
};

export async function getBulkPurchaseNeeds(params: {
  page?: number;
  page_size?: number;
  status?: string;
  source_module?: string;
  search?: string;
}): Promise<PurchaseNeedsPayload> {
  const qs = new URLSearchParams();
  if (params.page) qs.set("page", String(params.page));
  if (params.page_size) qs.set("page_size", String(params.page_size));
  if (params.status) qs.set("status", params.status);
  if (params.source_module) qs.set("source_module", params.source_module);
  if (params.search) qs.set("search", params.search);
  return apiFetch<PurchaseNeedsPayload>(
    `/admin/inventory/requirements/${qs.toString() ? `?${qs}` : ""}`
  );
}

export async function updatePurchaseNeedStatus(
  needId: number,
  status: string
): Promise<{ updated: boolean; purchase_need: Record<string, unknown> }> {
  return apiFetch<{ updated: boolean; purchase_need: Record<string, unknown> }>(
    `/admin/inventory/requirements/${needId}/status/`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }
  );
}

export async function resyncDirectSaleStock(saleId: number | string): Promise<{
  updated: boolean;
  direct_sale_id: number;
  sale_no: string;
  document_no: string;
  created_count: number;
  existing_count: number;
  message: string;
}> {
  return apiFetch(`/billing/direct-sales/${saleId}/resync-stock/`, {
    method: "POST",
  });
}

export async function resyncAllInvoicesStock(): Promise<{
  updated: boolean;
  invoices_processed: number;
  total_created: number;
  total_existing: number;
  message: string;
}> {
  return apiFetch(`/billing/invoices/resync-all-stock/`, {
    method: "POST",
  });
}

export function extractProductCodeOrSku(raw: string): string {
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

export function playScanBeep(success = true): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
