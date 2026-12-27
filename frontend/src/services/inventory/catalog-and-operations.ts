import { getAccessToken } from "@/lib/auth/tokens";
import { getStoredSession } from "@/lib/auth/session";
import { apiFetch } from "@/lib/api";
import type { StockLocationBreakdown, StockOnHandFilteredSummary } from "./stock-monitoring";
import type { InventoryItem, PaginatedResponse, StockLocationsRow, StockLocationsPayload, StockAdjustment, StockAdjustmentsListResponse, StockAdjustmentsPayload, AccessoryRow, AccessoryVariantGroup, DemandPlanningPayload, FGProfileDetail, FGAccessoryLink, FGServiceLink, ServiceCatalogItem, ServiceCatalogOptions, ServiceCatalogSummary } from "./types";

// List functions - with pagination support
export async function listInventoryItems(params?: {
  page?: number;
  page_size?: number;
  is_active?: number | boolean;
  stock_tracking_enabled?: number | boolean;
  stock_item_type?: string;
  category?: string;
  search?: string;
  q?: string;
  manufacturing_cost_enabled?: number | boolean;
  ordering?: string;
}): Promise<PaginatedResponse<InventoryItem>> {
  const query = new URLSearchParams();
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  if (params?.is_active !== undefined) query.append("is_active", String(params.is_active));
  if (params?.stock_tracking_enabled !== undefined) query.append("stock_tracking_enabled", String(params.stock_tracking_enabled));
  if (params?.stock_item_type) query.append("stock_item_type", params.stock_item_type);
  if (params?.category) query.append("category", params.category);
  if (params?.search || params?.q) query.append("search", params.search || params.q || "");
  if (params?.manufacturing_cost_enabled !== undefined) query.append("manufacturing_cost_enabled", String(params.manufacturing_cost_enabled));
  if (params?.ordering) query.append("ordering", params.ordering);
  const url = query.toString() ? `/admin/inventory/items/?${query}` : "/admin/inventory/items/";
  return apiFetch<PaginatedResponse<InventoryItem>>(url, { method: "GET" });
}

export async function updateInventoryItem(id: number, payload: Partial<{
  default_stock_location: number | null;
  stock_item_type: string;
  stock_tracking_enabled: boolean;
  delivery_stock_bridge_enabled: boolean;
  sku: string;
  unit_of_measure: string;
  reorder_level_qty: string;
  standard_unit_cost: string | null;
  purchase_unit_cost: string | null;
  manufacturing_cost_enabled: boolean;
  manufacturing_raw_material_cost: string | null;
  manufacturing_labour_cost: string | null;
  manufacturing_overhead_cost: string | null;
  valuation_method: string;
  barcode: string | null;
  qr_code: string | null;
  lot_tracking_enabled: boolean;
  expiry_tracking_enabled: boolean;
  is_active: boolean;
}>): Promise<InventoryItem> {
  return apiFetch<InventoryItem>(`/admin/inventory/items/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function getInventoryItem(id: number): Promise<InventoryItem> {
  return apiFetch<InventoryItem>(`/admin/inventory/items/${id}/`, { method: "GET" });
}

export async function listStockLocations(params?: {
  page?: number;
  page_size?: number;
  location_type?: string;
  branch?: number | string;
  all_branches?: boolean;
  is_active?: boolean | number | 1;
  search?: string;
}): Promise<StockLocationsPayload> {
  const query = new URLSearchParams();
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  if (params?.location_type) query.append("location_type", params.location_type);
  if (params?.branch) query.append("branch", String(params.branch));
  if (params?.is_active !== undefined) query.append("is_active", String(params.is_active));
  if (params?.search) query.append("search", params.search);
  const qs = query.toString();
  const url = qs ? `/admin/inventory/locations/?${qs}` : "/admin/inventory/locations/";
  return apiFetch<StockLocationsPayload>(url, {
    method: "GET",
    headers: params?.all_branches ? { "X-Branch-Id": "ALL" } : undefined,
  });
}

export type StockTransferRow = {
  id: number;
  transfer_no: string;
  inventory_item_id: number;
  sku: string;
  product_code: string;
  product_name: string;
  from_location_id: number;
  from_location_name: string;
  from_branch_id: number | null;
  from_branch_name: string;
  to_location_id: number;
  to_location_name: string;
  to_branch_id: number | null;
  to_branch_name: string;
  quantity: string;
  transfer_date: string | null;
  status: string;
  notes: string;
  transferred_by_id: number | null;
  transferred_by_username: string | null;
  created_at: string | null;
};

export async function listStockTransfers(params?: {
  branch?: number | string;
  inventory_item_id?: number;
  search?: string;
}): Promise<{ count: number; results: StockTransferRow[] }> {
  const query = new URLSearchParams();
  if (params?.branch) query.append("branch", String(params.branch));
  if (params?.inventory_item_id) query.append("inventory_item_id", String(params.inventory_item_id));
  if (params?.search) query.append("q", params.search);
  const qs = query.toString();
  return apiFetch<{ count: number; results: StockTransferRow[] }>(
    `/admin/inventory/stock-transfers/${qs ? `?${qs}` : ""}`,
    { method: "GET" }
  );
}

export async function createStockTransfer(payload: {
  inventory_item_id: number;
  from_location_id: number;
  to_location_id: number;
  quantity: string | number;
  transfer_date?: string;
  notes?: string;
}): Promise<StockTransferRow> {
  return apiFetch<StockTransferRow>("/admin/inventory/stock-transfers/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createStockLocation(payload: {
  code: string;
  name: string;
  branch?: number | null;
  location_type?: string;
  is_active?: boolean;
  notes?: string;
  address?: string;
  phone?: string;
  is_default_receiving_location?: boolean;
}): Promise<StockLocationsRow> {
  return apiFetch<StockLocationsRow>("/admin/inventory/locations/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateStockLocation(
  id: number,
  payload: Partial<{
    code: string;
    name: string;
    branch: number | null;
    location_type: string;
    is_active: boolean;
    notes: string;
    address: string;
    phone: string;
    is_default_receiving_location: boolean;
  }>
): Promise<StockLocationsRow> {
  return apiFetch<StockLocationsRow>(`/admin/inventory/locations/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export type CatalogFilterOpts = {
  q?: string;
  page?: number;
  page_size?: number;
  tracking_status?: string;
  category?: string;
  subcategory?: string;
  stock_status?: string;
  attribute_filters?: Record<string, string>;
  location_id?: number | null;
  sort_by?: string;
};

function appendCatalogFilterParams(params: URLSearchParams, opts?: CatalogFilterOpts) {
  if (!opts) return;
  if (opts.q) params.append("q", opts.q);
  if (opts.page) params.append("page", String(opts.page));
  if (opts.page_size) params.append("page_size", String(opts.page_size));
  if (opts.tracking_status) params.append("tracking_status", opts.tracking_status);
  if (opts.category && opts.category !== "ALL") params.append("category", opts.category);
  if (opts.subcategory && opts.subcategory !== "ALL") params.append("subcategory", opts.subcategory);
  if (opts.stock_status && opts.stock_status !== "all") params.append("stock_status", opts.stock_status);
  if (opts.attribute_filters && Object.keys(opts.attribute_filters).length > 0) {
    params.append("attribute_filters", JSON.stringify(opts.attribute_filters));
  }
  if (opts.location_id) params.append("location_id", String(opts.location_id));
  if (opts.sort_by) params.append("sort_by", opts.sort_by);
}

export async function listAccessories(
  opts: CatalogFilterOpts = {}
): Promise<PaginatedResponse<AccessoryRow> & { summary?: StockOnHandFilteredSummary }> {
  const params = new URLSearchParams();
  appendCatalogFilterParams(params, opts);
  const url = params.toString() ? `/admin/inventory/accessories/?${params}` : "/admin/inventory/accessories/";
  return apiFetch<PaginatedResponse<AccessoryRow> & { summary?: StockOnHandFilteredSummary }>(url, { method: "GET" });
}

export async function listAccessoryVariantGroups(
  opts: { q?: string; page?: number; page_size?: number } = {}
): Promise<PaginatedResponse<AccessoryVariantGroup>> {
  const params = new URLSearchParams();
  if (opts.q) params.append("q", opts.q);
  if (opts.page) params.append("page", String(opts.page));
  if (opts.page_size) params.append("page_size", String(opts.page_size));
  const url = params.toString()
    ? `/admin/inventory/accessory-variant-groups/?${params}`
    : "/admin/inventory/accessory-variant-groups/";
  return apiFetch<PaginatedResponse<AccessoryVariantGroup>>(url, { method: "GET" });
}

export async function listServiceCatalog(params?: {
  page?: number;
  page_size?: number;
  q?: string;
  status?: string;
  category?: string;
  service_type?: string;
  fulfillment_mode?: string;
}): Promise<{ count: number; page: number; page_size: number; num_pages: number; summary: ServiceCatalogSummary; results: ServiceCatalogItem[] }> {
  const query = new URLSearchParams();
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  if (params?.q) query.append("q", params.q);
  if (params?.status) query.append("status", params.status);
  if (params?.category) query.append("category", params.category);
  if (params?.service_type) query.append("service_type", params.service_type);
  if (params?.fulfillment_mode) query.append("fulfillment_mode", params.fulfillment_mode);
  const qs = query.toString();
  const url = qs ? `/admin/inventory/service-catalog/?${qs}` : "/admin/inventory/service-catalog/";
  return apiFetch(url, { method: "GET" });
}

export async function getServiceCatalogOptions(): Promise<ServiceCatalogOptions> {
  return apiFetch<ServiceCatalogOptions>("/admin/inventory/service-catalog/options/", { method: "GET" });
}

export async function syncServiceCatalogWithPim(): Promise<{
  status: string;
  synced_from_pim: number;
  synced_from_products: number;
  synced_to_pim: number;
}> {
  return apiFetch("/admin/inventory/service-catalog/sync-pim/", { method: "POST" });
}

export async function exportServiceCatalogToCSV(params?: {
  q?: string;
  status?: string;
  category?: string;
  service_type?: string;
}): Promise<void> {
  const query = new URLSearchParams();
  if (params?.q) query.append("q", params.q);
  if (params?.status) query.append("status", params.status);
  if (params?.category) query.append("category", params.category);
  if (params?.service_type) query.append("service_type", params.service_type);
  query.append("format", "csv");
  const url = `/admin/inventory/service-catalog/?${query}`;
  const accessToken = getAccessToken() ?? getStoredSession()?.accessToken ?? null;
  const response = await fetch(`/api/v1${url}`, {
    credentials: "include",
    // Raw fetch is intentional: this returns a CSV blob, not JSON, so
    // apiFetch cannot be used. The bearer token still has to be sent —
    // the backend authenticates with JWT and ignores cookies.
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  });
  if (!response.ok) throw new Error("Export failed");
  const blob = await response.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `service-catalog-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function getBulkDemandPlanning(params?: {
  page?: number;
  page_size?: number;
  search?: string;
  critical_shortage?: string;
  demand_sources?: string;
}): Promise<DemandPlanningPayload> {
  const qs = params ? new URLSearchParams(
    Object.fromEntries(
      Object.entries(params)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, String(v)])
    )
  ).toString() : "";
  return apiFetch<DemandPlanningPayload>(`/admin/inventory/demand-planning/${qs ? `?${qs}` : ""}`);
}

// Stock adjustments
export async function listStockAdjustments(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<StockAdjustmentsListResponse> {
  const q = new URLSearchParams();
  if (params?.page) q.append("page", String(params.page));
  if (params?.page_size) q.append("page_size", String(params.page_size));
  if (params?.status) q.append("status", params.status);
  if (params?.search) q.append("search", params.search);
  const url = q.toString() ? `/admin/inventory/adjustments/?${q}` : "/admin/inventory/adjustments/";
  return apiFetch<StockAdjustmentsListResponse>(url, { method: "GET" });
}

export async function createStockAdjustment(payload: StockAdjustmentsPayload): Promise<StockAdjustment> {
  return apiFetch<StockAdjustment>("/admin/inventory/adjustments/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function approveStockAdjustment(id: number): Promise<StockAdjustment> {
  return apiFetch<StockAdjustment>(`/admin/inventory/adjustments/${id}/approve/`, {
    method: "POST",
  });
}

export async function postStockAdjustment(id: number): Promise<StockAdjustment> {
  return apiFetch<StockAdjustment>(`/admin/inventory/adjustments/${id}/post/`, {
    method: "POST",
  });
}

export async function setStockAdjustmentLineCosts(
  id: number,
  unitCosts: Record<string, string | null>
): Promise<void> {
  return apiFetch<void>(`/admin/inventory/adjustments/${id}/set-line-costs/`, {
    method: "POST",
    body: { unit_costs: unitCosts },
  });
}

// Search
export async function searchInventoryItems(
  q: string,
  params?: {
    page?: number;
    page_size?: number;
    is_active?: number | boolean;
    stock_item_type?: string;
  }
): Promise<PaginatedResponse<InventoryItem>> {
  const query = new URLSearchParams();
  if (q) query.append("search", q);
  query.append("page_size", String(params?.page_size || 50));
  if (params?.page) query.append("page", String(params.page));
  if (params?.is_active !== undefined) query.append("is_active", String(params.is_active));
  if (params?.stock_item_type) query.append("stock_item_type", params.stock_item_type);

  return apiFetch<PaginatedResponse<InventoryItem>>(
    `/admin/inventory/items/?${query.toString()}`,
    { method: "GET" }
  );
}

export type AdminInventoryItemSearchRow = {
  id: number;
  inventory_item_id: number;
  product_id: number;
  product_name: string;
  product_code: string;
  sku: string;
  category: string;
  subcategory: string;
  stock_item_type: string;
  unit_of_measure: string;
  standard_unit_cost: string | null;
  barcode: string;
  default_stock_location_id: number | null;
  default_stock_location_code: string | null;
  thumbnail_url?: string | null;
  image_url?: string | null;
  attributes?: Record<string, string | number | boolean>;
  accessories?: Array<{ name: string; qty: number; type: string }>;
  is_published?: boolean;
  is_active?: boolean;
  available_by_location?: Array<{
    stock_location_id: number;
    stock_location_name: string;
    stock_location_code: string;
    available_quantity: string;
  }>;
};

export type InventoryCategoriesResponse = {
  categories: string[];
  subcategories: Array<{ category: string; subcategory: string }>;
  stock_item_types: Array<{ value: string; label: string }>;
};

export async function searchAdminInventoryItems(params: {
  q?: string;
  category?: string;
  subcategory?: string;
  stock_item_type?: string;
  include_locations?: boolean;
  include_draft?: boolean;
}): Promise<{ count: number; results: AdminInventoryItemSearchRow[] }> {
  const query = new URLSearchParams();
  if (params.q) query.append("q", params.q);
  if (params.category) query.append("category", params.category);
  if (params.subcategory) query.append("subcategory", params.subcategory);
  if (params.stock_item_type) query.append("stock_item_type", params.stock_item_type);
  if (params.include_locations) query.append("include_locations", "1");
  if (params.include_draft) query.append("include_draft", "1");
  const qs = query.toString();
  return apiFetch(`/admin/inventory/items/search/${qs ? `?${qs}` : ""}`);
}

export async function listInventoryCategories(): Promise<InventoryCategoriesResponse> {
  return apiFetch<InventoryCategoriesResponse>("/admin/inventory/categories/");
}

// Finished goods
export async function fetchFGProfile(id: number): Promise<FGProfileDetail> {
  return apiFetch<FGProfileDetail>(`/admin/inventory/finished-goods/${id}/`, {
    method: "GET",
  });
}

export async function addFGAccessoryLink(
  fgId: number,
  payload: { accessory: number; charge_mode?: string; sale_price?: string; is_default_included?: boolean; quantity?: string; sort_order?: number; notes?: string }
): Promise<FGAccessoryLink> {
  return apiFetch<FGAccessoryLink>(`/admin/inventory/finished-goods/${fgId}/accessories/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateFGAccessoryLink(
  fgId: number,
  linkId: number,
  data: unknown
): Promise<FGAccessoryLink> {
  return apiFetch<FGAccessoryLink>(
    `/admin/inventory/finished-goods/${fgId}/accessories/${linkId}/`,
    {
      method: "PATCH",
      body: JSON.stringify(data),
    }
  );
}

export async function deleteFGAccessoryLink(fgId: number, linkId: number): Promise<void> {
  return apiFetch<void>(`/admin/inventory/finished-goods/${fgId}/accessories/${linkId}/`, {
    method: "DELETE",
  });
}

export async function addFGAccessoryGroupLink(
  fgId: number,
  payload: { variant_group: number; charge_mode?: string; sale_price?: string; is_default_included?: boolean; quantity?: string; sort_order?: number; notes?: string }
): Promise<FGAccessoryLink> {
  return apiFetch<FGAccessoryLink>(
    `/admin/inventory/finished-goods/${fgId}/accessory-groups/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function addFGServiceLink(
  fgId: number,
  payload: { service: number; charge_mode?: string; sale_price?: string; is_default_included?: boolean; sort_order?: number; notes?: string }
): Promise<FGServiceLink> {
  return apiFetch<FGServiceLink>(`/admin/inventory/finished-goods/${fgId}/services/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateFGServiceLink(
  fgId: number,
  linkId: number,
  data: unknown
): Promise<FGServiceLink> {
  return apiFetch<FGServiceLink>(
    `/admin/inventory/finished-goods/${fgId}/services/${linkId}/`,
    {
      method: "PATCH",
      body: JSON.stringify(data),
    }
  );
}

export async function deleteFGServiceLink(fgId: number, linkId: number): Promise<void> {
  return apiFetch<void>(`/admin/inventory/finished-goods/${fgId}/services/${linkId}/`, {
    method: "DELETE",
  });
}

// FG barcode
export async function patchFGBarcode(fgId: number, barcode?: string): Promise<{ barcode: string }> {
  return apiFetch<{ barcode: string }>(`/admin/inventory/finished-goods/${fgId}/barcode/`, {
    method: "PATCH",
    body: JSON.stringify({ barcode: barcode ?? "" }),
  });
}

// Quick-create accessory + link in one call
export type QuickCreateAccessoryPayload = {
  name: string;
  product_code: string;
  base_price?: string;
  unit_of_measure?: string;
  charge_mode?: string;
  sale_price?: string;
  is_default_included?: boolean;
  sort_order?: number;
  notes?: string;
};
export type QuickCreateAccessoryResult = {
  accessory_item_id: number;
  product_code: string;
  name: string;
  link: FGAccessoryLink;
};
export async function quickCreateAndLinkAccessory(
  fgId: number,
  payload: QuickCreateAccessoryPayload
): Promise<QuickCreateAccessoryResult> {
  return apiFetch<QuickCreateAccessoryResult>(
    `/admin/inventory/finished-goods/${fgId}/quick-create-accessory/`,
    { method: "POST", body: JSON.stringify(payload) }
  );
}

// Service catalog
export async function createServiceCatalogItem(payload: unknown): Promise<ServiceCatalogItem> {
  return apiFetch<ServiceCatalogItem>("/admin/inventory/service-catalog/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// Accessory variant groups
export async function createAccessoryVariantGroup(
  payload: unknown
): Promise<AccessoryVariantGroup> {
  return apiFetch<AccessoryVariantGroup>("/admin/inventory/accessory-variant-groups/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAccessoryVariantGroup(
  id: number,
  payload: unknown
): Promise<AccessoryVariantGroup> {
  return apiFetch<AccessoryVariantGroup>(
    `/admin/inventory/accessory-variant-groups/${id}/`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteAccessoryVariantGroup(id: number): Promise<void> {
  return apiFetch<void>(`/admin/inventory/accessory-variant-groups/${id}/`, {
    method: "DELETE",
  });
}

export async function getAccessoryDetail(id: number): Promise<AccessoryRow> {
  return apiFetch<AccessoryRow>(`/admin/inventory/accessories/${id}/`);
}

export async function assignAccessoryVariantGroup(
  id: number,
  payload: { variant_group: number | null; variant_label?: string }
): Promise<{ id: number; variant_group: number | null; variant_group_name: string | null; variant_label: string }> {
  return apiFetch(`/admin/inventory/accessories/${id}/assign-variant-group/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// Inventory Item Summary base type (shared by FG and Raw Material rows)
// ============================================================================

type InventoryItemSummaryBase = {
  id: number;
  product_id: number;
  pim_product_id?: number | null;
  product_code: string;
  product_name: string;
  thumbnail_url?: string | null;
  image_url?: string | null;
  brand?: string;
  sku: string;
  stock_item_type: string;
  unit_of_measure: string;
  stock_tracking_enabled: boolean;
  stock_tracking_status: string;
  standard_unit_cost: string;
  reorder_level_qty: string;
  valuation_method: string;
  barcode: string;
  is_active: boolean;
  category: string;
  subcategory: string;
  base_price: string;
  reserved_qty?: string;
  available_qty?: string;
  valuation_total?: string;
  attributes?: Array<{ name: string; value: string }>;
  attributes_map?: Record<string, string>;
  default_location_name?: string | null;
  location_breakdown?: StockLocationBreakdown[];
};

// ============================================================================
// Finished Goods
// ============================================================================

export type FinishedGoodRow = InventoryItemSummaryBase & {
  accessory_count: number;
  service_count: number;
  has_bom: boolean;
  physical_qty: string;
};

export async function listFinishedGoods(
  params?: CatalogFilterOpts
): Promise<{
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  summary?: StockOnHandFilteredSummary;
  results: FinishedGoodRow[];
}> {
  const query = new URLSearchParams();
  appendCatalogFilterParams(query, params);
  const qs = query.toString();
  return apiFetch(`/admin/inventory/finished-goods/${qs ? `?${qs}` : ""}`);
}

// ============================================================================
// Raw Materials
// ============================================================================

export type RawMaterialRow = InventoryItemSummaryBase & {
  bom_usage_count: number;
  physical_qty: string;
};

export async function listRawMaterials(
  params?: CatalogFilterOpts
): Promise<{
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  summary?: StockOnHandFilteredSummary;
  results: RawMaterialRow[];
}> {
  const query = new URLSearchParams();
  appendCatalogFilterParams(query, params);
  const qs = query.toString();
  return apiFetch(`/admin/inventory/raw-materials/${qs ? `?${qs}` : ""}`);
}

// ============================================================================
// Stock Reservations
// ============================================================================

export type StockReservationRow = {
  id: number;
  product_id: number;
  product_code: string;
  product_name: string;
  warehouse_id: number;
  warehouse_code: string;
  warehouse_name: string;
  quantity: string;
  status: string;
  source_module: string;
  source_object_id: string;
  created_by_username: string;
  released_at: string | null;
  note: string;
  created_at: string | null;
  updated_at: string | null;
};

export type StockReservationSummary = {
  total_reservations: number;
  total_reserved_qty: string;
  active_count: number;
  released_count: number;
  source_modules: string[];
};

export async function listStockReservations(params?: {
  page?: number;
  page_size?: number;
  q?: string;
  status?: string;
  source_module?: string;
}): Promise<{ count: number; page: number; page_size: number; num_pages: number; summary: StockReservationSummary; results: StockReservationRow[] }> {
  const query = new URLSearchParams();
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  if (params?.q) query.append("q", params.q);
  if (params?.status) query.append("status", params.status);
  if (params?.source_module) query.append("source_module", params.source_module);
  const qs = query.toString();
  return apiFetch(`/admin/inventory/reservations/${qs ? `?${qs}` : ""}`);
}

export async function exportStockReservationsToCSV(params?: {
  q?: string;
  status?: string;
  source_module?: string;
}): Promise<void> {
  const query = new URLSearchParams();
  if (params?.q) query.append("q", params.q);
  if (params?.status) query.append("status", params.status);
  if (params?.source_module) query.append("source_module", params.source_module);
  query.append("format", "csv");
  const accessToken = getAccessToken() ?? getStoredSession()?.accessToken ?? null;
  const response = await fetch(`/api/v1/admin/inventory/reservations/?${query}`, {
    credentials: "include",
    // Raw fetch is intentional: this returns a CSV blob, not JSON, so
    // apiFetch cannot be used. The bearer token still has to be sent —
    // the backend authenticates with JWT and ignores cookies.
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  });
  if (!response.ok) throw new Error("Export failed");
  const blob = await response.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `stock-reservations-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ============================================================================
// Inventory Valuation
// ============================================================================

export type InventoryValuationRow = {
  inventory_item_id: number;
  product_code: string;
  product_name: string;
  sku: string;
  valuation_method: string;
  as_of_date: string;
  on_hand_qty: string;
  unit_cost: string;
  stock_value: string;
};

export type InventoryValuationReport = {
  as_of_date: string;
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  total_value: string;
  rows: InventoryValuationRow[];
};

export async function getInventoryValuation(params?: {
  as_of_date?: string;
  search?: string;
  q?: string;
  category?: string;
  exclude_zero?: boolean;
  stock_location_id?: number;
  page?: number;
  page_size?: number;
}): Promise<InventoryValuationReport> {
  const query = new URLSearchParams();
  if (params?.as_of_date) query.append("as_of_date", params.as_of_date);
  if (params?.search) query.append("search", params.search);
  if (params?.q) query.append("q", params.q);
  if (params?.category) query.append("category", params.category);
  if (params?.exclude_zero) query.append("exclude_zero", "true");
  if (params?.stock_location_id) query.append("stock_location_id", String(params.stock_location_id));
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  const qs = query.toString();
  return apiFetch<InventoryValuationReport>(`/admin/inventory/valuation/${qs ? `?${qs}` : ""}`);
}

// ============================================================================
// Inventory Profiles
// ============================================================================

export type InventoryProfileListRow = {
  id: number;
  product_id: number;
  product_name: string;
  product_code: string;
  sku: string;
  stock_tracking_enabled: boolean;
  stock_item_type: string;
  unit_of_measure: string;
  default_location_name: string | null;
  reorder_level_qty: string;
  valuation_method: string;
  is_active: boolean;
};

export type InventoryProfileDetail = {
  id: number;
  inventory_code: string;
  product: number;
  product_name: string;
  product_code: string;
  product_base_price: string;
  sku: string;
  unit_of_measure: string;
  stock_tracking_enabled: boolean;
  stock_tracking_status: string;
  is_active: boolean;
  reorder_level_qty: string;
  default_stock_location: number | null;
  preferred_stock_location: number | null;
  valuation_method: string;
  costing_method: string;
  standard_unit_cost: string;
  purchase_unit_cost: string;
  manufacturing_cost_enabled: boolean;
  manufacturing_raw_material_cost: string;
  manufacturing_labour_cost: string;
  manufacturing_overhead_cost: string;
  manufacturing_finished_goods_output_qty: string;
  margin_preview: string | null;
  included_accessories_cost: string | null;
  total_cost: string | null;
  created_at: string;
  updated_at: string;
};

export type InventoryProfileStockByLocation = {
  warehouse_qty: string;
  showroom_qty: string;
  total_on_hand_qty: string;
  reserved_qty: string;
  available_qty: string;
  last_movement_date: string | null;
  locations: Array<{
    stock_location_id: number;
    stock_location_code: string;
    stock_location_name: string;
    stock_location_type: string;
    on_hand_qty: string;
  }>;
};

export type InventoryProfileManufacturingCost = {
  supported: boolean;
  manufacturing_cost_enabled: boolean;
  raw_material_cost: string;
  labour_cost: string;
  overhead_cost: string;
  total_estimated_manufacturing_cost: string;
  finished_goods_output_qty: string;
  bom_id: number | null;
  bom_no: string | null;
  bom_lines: Array<{
    bom_line_id: number;
    inventory_item_id: number;
    inventory_item_sku: string;
    inventory_item_name: string;
    required_quantity: string;
    material_unit_cost: string;
    line_estimated_cost: string;
  }>;
};

