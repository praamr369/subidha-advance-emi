import { getAccessToken } from "@/lib/auth/tokens";
import { getStoredSession } from "@/lib/auth/session";
import { apiFetch } from "@/lib/api";

// ============================================================================
// Types for Lot Tracking
// ============================================================================

export type LotTrackingKPIS = {
  total_lots: number;
  active_lots: number;
  depleted_lots: number;
  quarantined_lots: number;
  expired_lots: number;
  total_quantity: string;
  critical_shortage_count: number;
};

export type LotTrackingResult = {
  id: number;
  lot_code: string;
  product_id: number | null;
  product_name: string;
  product_code: string;
  sku: string;
  barcode: string;
  quantity_on_hand: string;
  status: string;
  source_model: string;
  source_id: string;
  location_name: string;
  location_code: string;
  received_date: string | null;
  expiry_date: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type LotTrackingListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
  range_start: number;
  range_end: number;
  summary: LotTrackingKPIS;
  results: LotTrackingResult[];
};

// ============================================================================
// Lot Tracking API Functions
// ============================================================================

export interface ListLotsParams {
  search?: string;
  status?: string;
  source_model?: string;
  page?: number;
  page_size?: number;
}

/**
 * List lots with pagination, search, and filters
 * GET /api/v1/admin/inventory/lots/
 */
export function listLots(params: ListLotsParams = {}): Promise<LotTrackingListResponse> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.status) queryParams.append("status", params.status);
  if (params.source_model) queryParams.append("source_model", params.source_model);
  if (params.page) queryParams.append("page", String(params.page));
  if (params.page_size) queryParams.append("page_size", String(params.page_size));

  const queryString = queryParams.toString();
  const url = queryString ? `/admin/inventory/lots/?${queryString}` : "/admin/inventory/lots/";

  return apiFetch<LotTrackingListResponse>(url, { method: "GET" });
}

/**
 * Export lots to CSV
 * GET /api/v1/admin/inventory/lots/?format=csv
 */
export function exportLotsCSV(params: ListLotsParams = {}): Promise<Blob> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.status) queryParams.append("status", params.status);
  if (params.source_model) queryParams.append("source_model", params.source_model);
  queryParams.append("format", "csv");

  return fetch(`/admin/inventory/lots/?${queryParams.toString()}`, { method: "GET" })
    .then((res) => {
      if (!res.ok) throw new Error(`CSV export failed: ${res.statusText}`);
      return res.blob();
    });
}

/**
 * Download CSV file
 * Utility function to trigger browser download
 */
export function downloadCSV(blob: Blob, filename: string = "lots.csv"): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ============================================================================
// Lot Code Generation
// ============================================================================

/**
 * Generate lot code: LOT-PRODUCTCODE-XXXX
 */
export function generateLotCode(productCode: string, sequence: number = 1): string {
  const code = productCode.toUpperCase().trim();
  const seq = String(sequence).padStart(4, "0");
  return `LOT-${code}-${seq}`;
}

// ============================================================================
// Types for Stock on Hand
// ============================================================================

export type StockOnHandKPIS = {
  total_physical_qty: string;
  total_reserved_qty: string;
  total_available_qty: string;
  critical_shortage_count: number;
  total_value: string;
};

export type StockLocationBreakdown = {
  location_id: number | null;
  location_code: string;
  location_name: string;
  location_type: string;
  on_hand_qty: string;
};

export type CriticalShortage = {
  inventory_item_id?: number;
  product_id: number;
  pim_product_id?: number | null;
  pim_variant_id?: number | null;
  product_code: string;
  product_name: string;
  thumbnail_url?: string | null;
  image_url?: string | null;
  brand?: string;
  sku: string;
  barcode?: string;
  qr_code?: string;
  item_type?: string;
  item_type_display?: string;
  category?: string;
  subcategory?: string;
  unit_of_measure?: string;
  attributes?: Array<{ name: string; value: string }>;
  attributes_map?: Record<string, string>;
  physical_qty: string;
  reserved_qty: string;
  available_qty?: string;
  reorder_point: string;
  shortage_qty: string;
  standard_cost?: string;
  selling_price?: string;
  margin_percent?: string | null;
  valuation_total?: string;
  valuation_method?: string;
  stock_status?: "HEALTHY" | "LOW_STOCK" | "OUT_OF_STOCK" | string;
  stock_tracking_enabled?: boolean;
  stock_tracking_status?: string;
  lot_tracking_enabled?: boolean;
  default_location_name?: string | null;
  location_breakdown?: StockLocationBreakdown[];
  variant_group_name?: string | null;
  variant_label?: string;
  accessory_count?: number;
  service_count?: number;
  bom_count?: number;
  bom_usage_count?: number;
  linked_fg_count?: number;
  is_active?: boolean;
};

export type StockOnHandItem = CriticalShortage;

export type StockFacetSubcategoryNode = {
  name: string;
  sku_count: number;
  in_stock_count: number;
  low_stock_count: number;
  out_of_stock_count: number;
  physical_qty: string;
  reserved_qty: string;
  available_qty: string;
  valuation_total: string;
};

export type StockFacetCategoryNode = StockFacetSubcategoryNode & {
  subcategories: StockFacetSubcategoryNode[];
};

export type StockAttributeFacet = {
  name: string;
  values: Array<{
    value: string;
    sku_count: number;
    physical_qty: string;
    available_qty: string;
  }>;
};

export type StockOnHandFacets = {
  item_types: Array<{
    code: string;
    label: string;
    count: number;
    physical_qty?: string;
    available_qty?: string;
    valuation_total?: string;
  }>;
  categories: Array<{ name: string; count: number }>;
  subcategories: string[];
  category_tree?: StockFacetCategoryNode[];
  attributes: Record<string, string[]>;
  attribute_facets?: StockAttributeFacet[];
  locations?: Array<{
    id: number;
    code: string;
    name: string;
    location_type: string;
  }>;
};

export type StockOnHandCalculationDetail = {
  inventory_item_id: number;
  product_id?: number;
  pim_product_id?: number | null;
  pim_variant_id?: number | null;
  sku: string;
  product_name: string;
  product_code: string;
  brand?: string;
  barcode?: string;
  qr_code?: string;
  item_type?: string;
  item_type_display?: string;
  category: string;
  subcategory?: string;
  unit_of_measure: string;
  valuation_method?: string;
  standard_cost: string;
  selling_price: string;
  valuation_total: string;
  default_location_name?: string | null;
  location_breakdown?: StockLocationBreakdown[];
  linked_accessories_count?: number;
  linked_services_count?: number;
  bom_count?: number;
  bom_usage_count?: number;
  linked_fg_count?: number;
  attributes: Record<string, string>;
  calculation: {
    opening_stock_qty: string;
    total_inflows: string;
    total_outflows: string;
    physical_qty: string;
    reserved_qty: string;
    available_qty: string;
    reorder_level_qty: string;
    inflows_breakdown: {
      purchases: string;
      production: string;
      returns: string;
      adjustments_in: string;
    };
    outflows_breakdown: {
      direct_sales: string;
      deliveries: string;
      production_consumption: string;
      adjustments_out: string;
    };
  };
  recent_movements: Array<{
    id: number;
    created_at: string;
    movement_type: string;
    movement_type_display: string;
    quantity_in: string;
    quantity_out: string;
    running_balance: string;
    location_name?: string;
    reference_model?: string;
    reference_id?: string;
    notes?: string;
  }>;
};

export type StockOnHandFilterParams = {
  page?: number;
  pageSize?: number;
  search?: string;
  item_type?: string;
  category?: string;
  subcategory?: string;
  attribute_key?: string;
  attribute_value?: string;
  attribute_filters?: Record<string, string>;
  stock_status?: string;
  location_id?: number | null;
  sort_by?: string;
};

export type StockOnHandFilteredSummary = {
  total_skus: number;
  in_stock_count: number;
  low_stock_count: number;
  out_of_stock_count: number;
  total_physical_qty: string;
  total_reserved_qty: string;
  total_available_qty: string;
  total_value: string;
};

export type StockOnHandSummaryResponse = {
  summary: StockOnHandKPIS;
  critical_shortages: CriticalShortage[];
};

export type CriticalShortagesListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  filtered_summary?: StockOnHandFilteredSummary;
  results: CriticalShortage[];
};

// ============================================================================
// Stock on Hand API Functions
// ============================================================================

/**
 * Get stock on hand summary with KPI aggregation
 * GET /api/v1/admin/inventory/stock-on-hand/
 */
export function getStockOnHandSummary(): Promise<StockOnHandSummaryResponse> {
  return apiFetch<StockOnHandSummaryResponse>("/admin/inventory/stock-on-hand/", {
    method: "GET",
  });
}

/**
 * Get critical shortages with pagination
 * GET /api/v1/admin/inventory/stock-on-hand/?filter=critical&page=1&page_size=50
 */
export function getCriticalShortages(
  page: number = 1,
  pageSize: number = 50
): Promise<CriticalShortagesListResponse> {
  const queryParams = new URLSearchParams();
  queryParams.append("filter", "critical");
  queryParams.append("page", String(page));
  queryParams.append("page_size", String(pageSize));

  const url = `/admin/inventory/stock-on-hand/?${queryParams.toString()}`;

  return apiFetch<CriticalShortagesListResponse>(url, {
    method: "GET",
  });
}

function buildStockOnHandQueryParams(p: StockOnHandFilterParams): URLSearchParams {
  const query = new URLSearchParams({ filter: "all" });
  if (p.page) query.set("page", String(p.page));
  if (p.pageSize) query.set("page_size", String(p.pageSize));
  if (p.search) query.set("search", p.search);
  if (p.item_type && p.item_type !== "ALL") query.set("item_type", p.item_type);
  if (p.category && p.category !== "ALL") query.set("category", p.category);
  if (p.subcategory && p.subcategory !== "ALL") query.set("subcategory", p.subcategory);
  if (p.attribute_key) query.set("attribute_key", p.attribute_key);
  if (p.attribute_value) query.set("attribute_value", p.attribute_value);
  if (p.attribute_filters && Object.keys(p.attribute_filters).length > 0) {
    query.set("attribute_filters", JSON.stringify(p.attribute_filters));
  }
  if (p.stock_status && p.stock_status !== "all") query.set("stock_status", p.stock_status);
  if (p.location_id) query.set("location_id", String(p.location_id));
  if (p.sort_by && p.sort_by !== "code") query.set("sort_by", p.sort_by);
  return query;
}

export function getStockOnHandItems(
  pageOrParams: number | StockOnHandFilterParams = 1,
  pageSize = 50,
  search = ""
): Promise<CriticalShortagesListResponse> {
  let query: URLSearchParams;

  if (typeof pageOrParams === "object") {
    query = buildStockOnHandQueryParams(pageOrParams);
  } else {
    query = new URLSearchParams({ filter: "all" });
    query.set("page", String(pageOrParams));
    query.set("page_size", String(pageSize));
    if (search) query.set("search", search);
  }

  return apiFetch<CriticalShortagesListResponse>(`/admin/inventory/stock-on-hand/?${query.toString()}`);
}

export function getStockOnHandExportPath(params: StockOnHandFilterParams = {}): string {
  const query = buildStockOnHandQueryParams(params);
  query.set("export", "csv");
  return `/admin/inventory/stock-on-hand/?${query.toString()}`;
}

export function getStockOnHandFacets(params?: {
  item_type?: string;
  category?: string;
  subcategory?: string;
  location_id?: number | null;
}): Promise<StockOnHandFacets> {
  const query = new URLSearchParams();
  if (params?.item_type && params.item_type !== "ALL") query.set("item_type", params.item_type);
  if (params?.category && params.category !== "ALL") query.set("category", params.category);
  if (params?.subcategory && params.subcategory !== "ALL") query.set("subcategory", params.subcategory);
  if (params?.location_id) query.set("location_id", String(params.location_id));
  const qs = query.toString();
  return apiFetch<StockOnHandFacets>(`/admin/inventory/stock-on-hand/facets/${qs ? `?${qs}` : ""}`);
}

export function getStockOnHandCalculation(itemId: number | string): Promise<StockOnHandCalculationDetail> {
  return apiFetch<StockOnHandCalculationDetail>(`/admin/inventory/stock-on-hand/${itemId}/calculation/`);
}

// ============================================================================
// Types for Stock Ledger
// ============================================================================

export type StockLedgerKPIS = {
  total_inbound: string;
  total_outbound: string;
  net_change: string;
  period: string;
  page_total_cost?: string;
  page_total_selling?: string;
  page_net_profit?: string;
  page_margin_percent?: string;
};

export type StockLedgerResult = {
  id: number;
  product_id: number | null;
  product_name: string;
  product_code: string;
  sku: string;
  barcode: string;
  movement_type: string;
  quantity_in: string;
  quantity_out: string;
  movement_date: string | null;
  stock_location: string;
  reference_model: string;
  reference_id: number | string | null;
  source_type?: string | null;
  source_label?: string | null;
  source_href?: string | null;
  secondary_label?: string | null;
  secondary_href?: string | null;
  notes: string;
  created_at: string | null;
  product_cost?: string;
  accessories_cost?: string;
  all_accessories_cost?: string;
  total_cost?: string;
  selling_price?: string;
  net_profit?: string;
  profit_margin_percent?: string;
  accessories_count?: number;
  movement_total_cost?: string;
  movement_selling_value?: string;
  movement_net_profit?: string;
};

export type StockLedgerListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
  range_start: number;
  range_end: number;
  summary: StockLedgerKPIS;
  results: StockLedgerResult[];
};

// ============================================================================
// Stock Ledger API Functions
// ============================================================================

export interface ListLedgerParams {
  search?: string;
  movement_type?: string;
  reference_model?: string;
  start_date?: string;
  end_date?: string;
  inventory_item_id?: number | string;
  page?: number;
  page_size?: number;
}

/**
 * List stock ledger with pagination, search, and filters
 * GET /api/v1/admin/inventory/ledger/
 */
export function listStockLedger(params: ListLedgerParams = {}): Promise<StockLedgerListResponse> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.movement_type) queryParams.append("movement_type", params.movement_type);
  if (params.reference_model) queryParams.append("reference_model", params.reference_model);
  if (params.start_date) queryParams.append("start_date", params.start_date);
  if (params.end_date) queryParams.append("end_date", params.end_date);
  if (params.inventory_item_id) queryParams.append("inventory_item_id", String(params.inventory_item_id));
  if (params.page) queryParams.append("page", String(params.page));
  if (params.page_size) queryParams.append("page_size", String(params.page_size));

  const queryString = queryParams.toString();
  const url = queryString ? `/admin/inventory/ledger/?${queryString}` : "/admin/inventory/ledger/";

  return apiFetch<StockLedgerListResponse>(url, { method: "GET" });
}

/**
 * Export stock ledger to CSV
 * GET /api/v1/admin/inventory/ledger/?format=csv
 */
export function exportStockLedgerCSV(params: ListLedgerParams = {}): Promise<Blob> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.movement_type) queryParams.append("movement_type", params.movement_type);
  if (params.reference_model) queryParams.append("reference_model", params.reference_model);
  if (params.start_date) queryParams.append("start_date", params.start_date);
  if (params.end_date) queryParams.append("end_date", params.end_date);
  if (params.inventory_item_id) queryParams.append("inventory_item_id", String(params.inventory_item_id));
  queryParams.append("format", "csv");

  return fetch(`/admin/inventory/ledger/?${queryParams.toString()}`, { method: "GET" })
    .then((response) => {
      if (!response.ok) throw new Error(`CSV export failed: ${response.statusText}`);
      return response.blob();
    });
}

// ============================================================================
// Inventory Movements (StockLedgerViewSet at /inventory/movements/)
// ============================================================================

export type StockLedgerRow = {
  id: number;
  product_id: number | null;
  product_code: string;
  product_name: string;
  sku: string;
  barcode: string;
  movement_type: string;
  quantity_in: string;
  quantity_out: string;
  movement_date: string | null;
  stock_location: string;
  reference_model: string;
  reference_id: number | string | null;
  source_type?: string | null;
  source_label?: string | null;
  source_href?: string | null;
  secondary_label?: string | null;
  secondary_href?: string | null;
  notes: string;
  created_at: string | null;
};

export type StockLedgerSummary = {
  total_inbound: string;
  total_outbound: string;
  net_change: string;
  period: string;
};

export type MovementsListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
  range_start: number;
  range_end: number;
  summary: StockLedgerSummary;
  results: StockLedgerRow[];
};

export type StockLedgerMovementsResponse = MovementsListResponse;

export async function listInventoryMovements(params?: {
  movement_type?: string;
  reference_model?: string;
  reference_search?: string;
  item_id?: number;
  location_id?: number;
  branch?: number | string;
  start_date?: string;
  end_date?: string;
  search?: string;
  page?: number;
  page_size?: number;
}): Promise<MovementsListResponse> {
  const query = new URLSearchParams();
  if (params?.movement_type) query.append("movement_type", params.movement_type);
  if (params?.reference_model) query.append("reference_model", params.reference_model);
  if (params?.reference_search) query.append("reference_search", params.reference_search);
  if (params?.item_id) query.append("item_id", String(params.item_id));
  if (params?.location_id) query.append("location_id", String(params.location_id));
  if (params?.branch) query.append("branch", String(params.branch));
  if (params?.start_date) query.append("start_date", params.start_date);
  if (params?.end_date) query.append("end_date", params.end_date);
  if (params?.search) query.append("search", params.search);
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  const qs = query.toString();
  return apiFetch<MovementsListResponse>(`/admin/inventory/ledger/${qs ? `?${qs}` : ""}`);
}

// ============================================================================
// Inventory Dashboard
// ============================================================================

export type InventoryDashboardShortage = {
  product_code: string;
  product_name: string;
  required_for_orders: number;
};

export type InventoryDashboardMovement = {
  product_code: string;
  product_name?: string;
  quantity_out_30d?: number;
  on_hand_qty?: number;
};

type InventoryDashboardKPICategory = {
  count: number;
  in_stock: number;
  low_stock: number;
  out_of_stock: number;
  value: string | number;
};

export type InventoryDashboardResponse = {
  kpis: {
    total_value: number;
    status_summary: {
      total_skus: number;
      low_stock: number;
      out_of_stock: number;
    };
    by_category: {
      finished_goods: InventoryDashboardKPICategory;
      raw_materials: InventoryDashboardKPICategory;
      accessories: InventoryDashboardKPICategory;
    };
  };
  critical_shortages: InventoryDashboardShortage[];
  movement_velocity: {
    fast_movers: InventoryDashboardMovement[];
    dead_stock: InventoryDashboardMovement[];
  };
};

export async function getInventoryDashboard(params?: {
  location_id?: number;
}): Promise<InventoryDashboardResponse> {
  const query = new URLSearchParams();
  if (params?.location_id) query.append("location_id", String(params.location_id));
  const qs = query.toString();
  return apiFetch<InventoryDashboardResponse>(`/inventory/dashboard/${qs ? `?${qs}` : ""}`);
}

// ============================================================================
// Types for Quick Create
// ============================================================================

export type QuickCreateResult = {
  id: number;
  product_code: string;
  name: string;
  base_price: string;
  status: string;
};

export interface QuickCreatePayload {
  product_code: string;
  name: string;
  base_price: string;
  unit_of_measure?: string;
  category?: string;
  subcategory?: string;
  description?: string;
  sku?: string;
  standard_unit_cost?: string;
  reorder_level_qty?: string;
  variant_group?: number | null;
  variant_label?: string;
}

// ============================================================================
// Dashboard Stock Summary
// ============================================================================

export type StockSummaryRow = {
  [key: string]: any;
  item_id: number;
  product_code: string;
  product_name: string;
  sku?: string;
  current_qty: number;
  reorder_point: number;
  status: string;
};

export type StockSummaryResponse = {
  results: StockSummaryRow[];
  summary?: {
    total_on_hand_qty: string;
    total_reserved_qty: string;
    total_available_qty: string;
    total_valuation_amount: string;
    in_stock_count: number;
    low_stock_count: number;
    out_of_stock_count: number;
    total_fg_in_qty?: string;
    total_fg_out_qty?: string;
  };
  count: number;
};

export interface StockSummaryParams {
  branch?: number | string;
}

/**
 * Get stock summary for dashboard (low stock items)
 * GET /api/v1/inventory/stock-summary/
 */
export function getStockSummary(
  params?: StockSummaryParams
): Promise<StockSummaryResponse> {
  const queryParams = new URLSearchParams();
  if (params?.branch) queryParams.append("branch", String(params.branch));

  const url = queryParams.toString()
    ? `/inventory/stock-summary/?${queryParams}`
    : "/inventory/stock-summary/";

  return apiFetch<StockSummaryResponse>(url, { method: "GET" });
}

// ============================================================================
// Quick Create API Functions
// ============================================================================

/**
 * Quick create an accessory
 * POST /api/v1/admin/products/
 */
export function quickCreateAccessory(payload: QuickCreatePayload): Promise<QuickCreateResult> {
  return apiFetch<QuickCreateResult>("/admin/inventory/quick-create/accessory/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * Quick create a raw material
 * POST /api/v1/admin/inventory/quick-create/raw-material/
 */
export function quickCreateRawMaterial(payload: QuickCreatePayload): Promise<QuickCreateResult> {
  return apiFetch<QuickCreateResult>("/admin/inventory/quick-create/raw-material/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function quickCreateService(payload: QuickCreatePayload): Promise<QuickCreateResult> {
  return apiFetch<QuickCreateResult>("/admin/inventory/quick-create/service/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// Generic Inventory Types & Functions
// ============================================================================

export type InventoryItem = {
  [key: string]: any;
  id: number;
  product?: number;
  product_code: string;
  name?: string;
  product_name?: string;
  product_base_price?: string;
  sku?: string;
  barcode?: string;
  category?: string;
  subcategory?: string;
  base_price?: string;
  standard_unit_cost?: string | null;
  purchase_unit_cost?: string | null;
  manufacturing_cost_enabled?: boolean;
  manufacturing_raw_material_cost?: string | null;
  manufacturing_labour_cost?: string | null;
  manufacturing_overhead_cost?: string | null;
  manufacturing_finished_goods_output_qty?: string | null;
  total_manufacturing_cost?: string | null;
  current_stock_qty?: string | null;
  stock_status?: "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK" | string;
  reorder_level_qty: string;
  accessories_count?: number;
  free_accessories_count?: number;
  chargeable_accessories_count?: number;
  stock_tracking_status?: string | null;
  stock_tracking_enabled: boolean;
  delivery_stock_bridge_enabled: boolean;
  unit_of_measure?: string;
  stock_item_type?: "FINISHED_GOOD" | "RAW_MATERIAL" | "ACCESSORY" | string;
  thumbnail_url?: string | null;
  image_url?: string | null;
  attributes?: Record<string, unknown>;
  is_active: boolean;
};

export type PaginatedResponse<T> = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  results: T[];
  [key: string]: unknown;
};

export type StockLocation = {
  id: number;
  code: string;
  name: string;
  address?: string;
  phone?: string;
  location_type?: string;
  is_active?: boolean;
  notes?: string;
  branch?: number | null;
  branch_name?: string | null;
  branch_code?: string | null;
  is_default_receiving_location?: boolean;
  created_at?: string | null;
  updated_at?: string | null;
};

export type StockLocationsRow = {
  id: number;
  code: string;
  name: string;
  location_type: string;
  is_active: boolean;
  notes: string;
  address: string;
  phone: string;
  is_default_receiving_location: boolean;
  branch_id: number | null;
  branch_name: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type StockLocationsPayload = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  active_count: number;
  warehouse_count: number;
  showroom_count: number;
  store_count: number;
  results: StockLocationsRow[];
};

export type StockAdjustmentLine = {
  id?: number;
  inventory_item_id?: number;
  inventory_item_sku?: string | null;
  product_code?: string | null;
  product_name?: string | null;
  quantity_delta: string;
  unit_cost_snapshot?: string | null;
  valuation_amount_snapshot?: string | null;
  line_valuation?: string | null;
  requires_unit_cost?: boolean;
  notes?: string | null;
};

export type StockAdjustment = {
  id: number;
  adjustment_no?: string;
  adjustment_date: string;
  status: string;
  stock_location_id?: number | null;
  stock_location_name?: string | null;
  reason?: string;
  lines: StockAdjustmentLine[];
  requires_unit_cost?: boolean;
  can_post?: boolean;
  posting_blockers?: string[];
  created_by_username?: string | null;
  approved_by_username?: string | null;
  posted_by_username?: string | null;
  created_at?: string;
};

export type StockAdjustmentsListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  draft_count: number;
  approved_count: number;
  posted_count: number;
  results: StockAdjustment[];
};

export interface StockAdjustmentsPayload {
  adjustment_no?: string;
  adjustment_date: string;
  reason: string;
  stock_location?: number | null;
  lines: Array<{
    inventory_item: number;
    quantity_delta: string;
    unit_cost_snapshot?: string;
    notes?: string;
  }>;
}

export type AccessoryLinkedFG = {
  id: number;
  finished_good_id: number;
  product_name: string;
  product_code: string;
  sku: string;
  charge_mode: "FREE" | "CHARGEABLE";
  sale_price: string;
  quantity: string;
  is_default_included: boolean;
  notes?: string;
};

export type AccessoryRow = {
  id: number;
  product_id?: number;
  pim_product_id?: number | null;
  product_code: string;
  name?: string;
  product_name?: string;
  thumbnail_url?: string | null;
  image_url?: string | null;
  brand?: string;
  variant_label?: string;
  variant_group?: number | null;
  variant_group_name?: string | null;
  variant_group_code?: string | null;
  base_price?: string;
  sku?: string;
  unit_of_measure?: string;
  standard_unit_cost?: string;
  linked_fg_count?: number;
  stock_tracking_status?: string;
  physical_qty?: string;
  reserved_qty?: string;
  available_qty?: string;
  valuation_total?: string;
  reorder_level_qty?: string;
  category?: string;
  subcategory?: string;
  attributes?: Array<{ name: string; value: string }>;
  attributes_map?: Record<string, string>;
  default_location_name?: string | null;
  location_breakdown?: StockLocationBreakdown[];
  barcode?: string;
  is_active?: boolean;
  linked_finished_goods?: AccessoryLinkedFG[];
};

export type AccessoryVariantGroup = {
  id: number;
  code: string;
  name: string;
  category: string;
  subcategory: string;
  description: string;
  is_required: boolean;
  is_active: boolean;
  sort_order: number;
  variant_count: number;
  accessories?: AccessoryRow[];
  variants?: Array<{
    id: number;
    product_id: number;
    product_name: string;
    product_code: string;
    variant_label: string;
    sku: string;
    unit_of_measure: string;
    standard_unit_cost: string;
    base_price: string;
    stock_tracking_status: string;
  }>;
  linked_finished_goods?: AccessoryLinkedFG[];
};

export type DemandPlanningRow = {
  product_id: number;
  product_code: string;
  name?: string;
  product_name?: string;
  sku?: string;
  demand_qty?: number;
  on_hand: string;
  total_required: string;
  safety_stock?: number;
  active_subscriptions?: string | number;
  locked_batch_demand?: string | number;
  winners_pending_delivery?: string | number;
  direct_sale_orders?: string | number;
  rent_lease_commitments?: string | number;
};

export type DemandPlanningPayload = PaginatedResponse<DemandPlanningRow>;

export type FGProfile = {
  id: number;
  product_id: number;
  product_name: string;
  product_code: string;
  sku: string;
  unit_of_measure: string;
  valuation_method: string;
  standard_unit_cost: string;
  base_price: string;
  reorder_level_qty: string;
  stock_tracking_status: string;
  stock_item_type: string;
  category: string;
  subcategory: string;
  barcode: string;
  is_active: boolean;
  physical_qty: string;
};

export type FGBomLine = {
  id: number;
  product_name: string;
  product_code: string;
  item_type: string;
  quantity_per_unit: string;
  wastage_percent: string;
  unit_of_measure: string;
  notes: string;
};

export type FGBom = {
  id: number;
  bom_no: string;
  revision_no: number;
  status: string;
  is_default: boolean;
  lines: FGBomLine[];
};

export type FGProfileDetail = {
  profile: FGProfile;
  accessories: FGAccessoryLink[];
  services: FGServiceLink[];
  bom_count: number;
  active_bom: FGBom | null;
};

export type FGAccessoryLink = {
  id: number;
  accessory: number | null;
  accessory_name: string | null;
  accessory_code: string | null;
  accessory_sku: string | null;
  accessory_stock_qty?: string;
  accessory_reorder_level?: string;
  accessory_purchase_cost?: string;
  accessory_base_price?: string;
  is_low_stock?: boolean;
  is_out_of_stock?: boolean;
  variant_group: number | null;
  variant_group_name: string | null;
  charge_mode: "FREE" | "CHARGEABLE" | string;
  sale_price: string;
  is_default_included: boolean;
  quantity?: string;
  sort_order: number;
  notes: string;
};

export type InventoryItemsMetrics = {
  total_items: number;
  in_stock_count: number;
  low_stock_count: number;
  out_of_stock_count: number;
  total_in_hand_qty: string;
  total_valuation: string;
  finished_goods_count: number;
  raw_materials_count: number;
  accessories_count: number;
  free_accessory_links_count: number;
  chargeable_accessory_links_count: number;
};

export async function getInventoryItemsMetrics(): Promise<InventoryItemsMetrics> {
  return apiFetch<InventoryItemsMetrics>("/inventory/items/metrics/");
}

export type FGServiceLink = {
  id: number;
  service: number;
  service_name: string;
  service_code: string;
  service_type: ServiceType;
  service_category: string;
  service_standard_price: string;
  service_tax_rate_percent: string;
  service_hsn_sac_code: string;
  charge_mode: string;
  sale_price: string;
  is_default_included: boolean;
  sort_order: number;
  notes: string;
};

export type ServiceFulfillmentMode = "IN_HOUSE_STAFF" | "THIRD_PARTY";

export type ServiceCatalogMaterialLine = {
  id?: number;
  inventory_item_id?: number | null;
  inventory_sku?: string | null;
  material_name: string;
  unit_of_measure: string;
  default_quantity: string;
  estimated_unit_cost: string;
  estimated_total_cost?: string;
  is_billable_to_customer?: boolean;
  customer_charge_amount?: string;
  sort_order?: number;
  notes?: string;
};

export type ServiceCatalogStaffLine = {
  id?: number;
  employee_id?: number | null;
  employee_code?: string | null;
  technician_id?: number | null;
  staff_name: string;
  staff_phone: string;
  role_label: string;
  labour_charge: string;
  is_primary?: boolean;
  sort_order?: number;
  notes?: string;
};

export type ServiceCatalogItem = {
  id: number;
  product_id?: number;
  pim_product_id?: number | null;
  source_product_id?: number | null;
  service_name?: string;
  service_type?: string;
  price?: string;
  code?: string;
  name?: string;
  description?: string;
  category?: string;
  service_type_label?: string;
  standard_price?: string;
  tax_rate_percent?: string;
  status?: string;
  hsn_sac_code?: string;
  notes?: string;
  fulfillment_mode?: ServiceFulfillmentMode;
  fulfillment_mode_label?: string;
  third_party_vendor_id?: number | null;
  third_party_vendor_name?: string | null;
  third_party_provider_name?: string;
  third_party_provider_phone?: string;
  third_party_provider_details?: string;
  estimated_labour_cost?: string;
  estimated_material_cost?: string;
  estimated_other_cost?: string;
  total_estimated_cost?: string;
  estimated_margin?: string;
  estimated_duration_hours?: string | null;
  default_materials?: ServiceCatalogMaterialLine[];
  staff_assignments?: ServiceCatalogStaffLine[];
  created_at?: string | null;
  updated_at?: string | null;
};

export type ServiceCatalogOptions = {
  raw_materials: Array<{
    id: number;
    sku: string | null;
    name: string;
    stock_item_type: string;
    unit_of_measure: string;
    unit_cost: string;
    current_stock: string;
  }>;
  employees: Array<{
    id: number;
    employee_code: string;
    name: string;
    phone: string;
    designation: string;
    department: string;
    employment_type?: string;
    employment_type_label?: string;
    has_staff_login?: boolean;
    staff_username?: string | null;
    base_salary?: string;
    daily_wage_rate: string;
    hourly_wage_rate: string;
    piece_rate_amount: string;
  }>;
  technicians: Array<{
    id: number;
    name: string;
    phone: string;
    role: string;
    role_label: string;
    engagement_type: string;
    engagement_type_label?: string;
    employee_id?: number | null;
    staff_username?: string | null;
    default_labour_rate: string;
  }>;
  vendors: Array<{
    id: number;
    vendor_code: string;
    name: string;
    phone: string;
    contact_person: string;
    address: string;
  }>;
  roles: Array<{ value: string; label: string }>;
  service_types: Array<{ value: string; label: string }>;
  fulfillment_modes: Array<{ value: string; label: string }>;
};

export type ServiceCatalogSummary = {
  total_services: number;
  active_count: number;
  inactive_count: number;
  in_house_count?: number;
  third_party_count?: number;
  categories: string[];
  service_types: Array<{ value: string; label: string }>;
  fulfillment_modes?: Array<{ value: string; label: string }>;
};

export type ServiceType = "INSTALLATION" | "DELIVERY" | "WARRANTY" | "MAINTENANCE" | "POLISH" | "REPAIR" | "ADDON" | "OTHER";

export const SERVICE_TYPE_LABELS: Record<ServiceType, string> = {
  INSTALLATION: "Installation",
  DELIVERY: "Delivery",
  WARRANTY: "Warranty",
  MAINTENANCE: "Maintenance",
  POLISH: "Polish",
  REPAIR: "Repair",
  ADDON: "Add-on",
  OTHER: "Other",
};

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

export async function listInventoryProfiles(params?: {
  page?: number;
  page_size?: number;
  search?: string;
  stock_tracking_enabled?: boolean;
}): Promise<{ count: number; page: number; page_size: number; num_pages: number; summary: Record<string, unknown>; results: InventoryProfileListRow[] }> {
  const query = new URLSearchParams();
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  if (params?.search) query.append("search", params.search);
  if (params?.stock_tracking_enabled !== undefined) query.append("stock_tracking_enabled", String(params.stock_tracking_enabled));
  const qs = query.toString();
  return apiFetch(`/admin/inventory/profiles/${qs ? `?${qs}` : ""}`);
}

export async function getInventoryProfile(id: number): Promise<InventoryProfileDetail> {
  return apiFetch<InventoryProfileDetail>(`/admin/inventory/profiles/${id}/`);
}

export async function getInventoryProfileStockByLocation(id: number): Promise<InventoryProfileStockByLocation> {
  return apiFetch<InventoryProfileStockByLocation>(`/admin/inventory/profiles/${id}/stock-by-location/`);
}

export async function getInventoryProfileManufacturingCost(id: number): Promise<InventoryProfileManufacturingCost> {
  return apiFetch<InventoryProfileManufacturingCost>(`/admin/inventory/profiles/${id}/manufacturing-cost/`);
}

export async function bulkPrepareProfiles(payload: {
  item_ids: number[];
  default_location_id?: number | null;
  reorder_level_qty?: string;
  stock_item_type?: string;
}): Promise<{ success: boolean; updated_count: number; results: Array<{ id: number; success: boolean; error: string | null }> }> {
  return apiFetch("/admin/inventory/profiles/bulk-prepare/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function exportInventoryProfilesToCSV(params?: {
  search?: string;
  stock_tracking_enabled?: boolean;
}): Promise<Blob> {
  const data = await listInventoryProfiles({ ...params, page_size: 500 });
  const headers = ["ID", "Product Code", "Product Name", "SKU", "Type", "Tracking Enabled", "Unit of Measure", "Default Location", "Reorder Level", "Valuation Method", "Active"];
  const rows = data.results.map((r) => [
    r.id, r.product_code, r.product_name, r.sku, r.stock_item_type,
    r.stock_tracking_enabled ? "Yes" : "No", r.unit_of_measure,
    r.default_location_name ?? "", r.reorder_level_qty, r.valuation_method,
    r.is_active ? "Yes" : "No",
  ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
  const csv = [headers.join(","), ...rows].join("\n");
  return new Blob([csv], { type: "text/csv;charset=utf-8;" });
}

// ============================================================================
// VENDOR TYPES
// ============================================================================
export interface VendorLite {
  id: number;
  name: string;
  phone: string;
  email: string;
  gstin: string | null;
  state_code: string | null;
  state_name: string | null;
  is_active: boolean;
}

// ============================================================================
// PURCHASE ORDER TYPES
// ============================================================================
export type PurchaseOrderStatus =
  | "DRAFT"
  | "SENT"
  | "PARTIALLY_RECEIVED"
  | "RECEIVED"
  | "BILLED"
  | "CANCELLED";

export interface PurchaseOrderLine {
  id?: number;
  inventory_item: number;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  description?: string;
  quantity: string;
  unit_cost: string;
  tax_amount?: string;
  created_at?: string;
  updated_at?: string;
}

export interface PurchaseOrder {
  id: number;
  po_no: string;
  po_date: string;
  vendor: number;
  vendor_name?: string;
  status: PurchaseOrderStatus;
  expected_date?: string | null;
  branch?: number | null;
  stock_location?: number | null;
  stock_location_name?: string | null;
  notes?: string;
  lines: PurchaseOrderLine[];
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderPayload {
  vendor: number;
  po_date: string;
  expected_date?: string | null;
  notes?: string;
  stock_location?: number | null;
  lines: {
    inventory_item: number;
    description?: string;
    quantity: string;
    unit_cost: string;
    tax_amount?: string;
  }[];
}

// ============================================================================
// PURCHASE REQUEST TYPES
// ============================================================================
export type PurchaseRequestStatus =
  | "DRAFT"
  | "APPROVED"
  | "PARTIALLY_ORDERED"
  | "ORDERED"
  | "CANCELLED";

export interface PurchaseRequestLine {
  id?: number;
  inventory_item: number;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  quantity_requested: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface PurchaseRequest {
  id: number;
  request_no: string;
  request_date: string;
  requested_by?: number | null;
  requested_by_username?: string | null;
  status: PurchaseRequestStatus;
  branch?: number | null;
  stock_location?: number | null;
  stock_location_name?: string | null;
  vendor?: number | null;
  vendor_name?: string | null;
  source_purchase_need?: number | null;
  notes?: string;
  lines: PurchaseRequestLine[];
  created_at: string;
  updated_at: string;
}

// ============================================================================
// GOODS RECEIPT TYPES
// ============================================================================
export type GoodsReceiptStatus = "DRAFT" | "RECEIVED" | "CANCELLED";

export interface GoodsReceiptLine {
  id?: number;
  purchase_order_line?: number | null;
  inventory_item: number;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  quantity_received: string;
  unit_cost?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface GoodsReceipt {
  id: number;
  receipt_no: string;
  receipt_date: string;
  purchase_order: number;
  purchase_order_no?: string | null;
  vendor_name?: string | null;
  status: GoodsReceiptStatus;
  branch?: number | null;
  stock_location?: number | null;
  stock_location_name?: string | null;
  notes?: string;
  allow_over_receive?: boolean;
  over_receive_reason?: string;
  posted_at?: string | null;
  posted_by?: number | null;
  posted_by_username?: string | null;
  lines: GoodsReceiptLine[];
  created_at: string;
  updated_at: string;
}

// ============================================================================
// VENDOR BILL TYPES
// ============================================================================
export type VendorBillStatus = "DRAFT" | "POSTED" | "CANCELLED";

export interface VendorBillLine {
  id?: number;
  line_type?: "GOODS" | "SERVICE";
  inventory_item?: number | null;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  description?: string;
  quantity: string;
  unit_cost: string;
  taxable_value?: string;
  tax_amount?: string;
  line_total?: string;
  created_at?: string;
  updated_at?: string;
}

export interface VendorBill {
  id: number;
  bill_no: string;
  bill_date: string;
  vendor?: number | null;
  vendor_name?: string | null;
  purchase_order?: number | null;
  purchase_order_no?: string | null;
  goods_receipt?: number | null;
  goods_receipt_no?: string | null;
  finance_account?: number | null;
  finance_account_name?: string | null;
  status: VendorBillStatus;
  subtotal?: string;
  tax_total?: string;
  grand_total?: string;
  posted_paid_amount?: string;
  outstanding_amount?: string;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  notes?: string;
  lines: VendorBillLine[];
  created_at: string;
  updated_at: string;
}

// ============================================================================
// PURCHASE PIPELINE SUMMARY
// ============================================================================
export interface PurchasePipelineSummary {
  purchase_requests: {
    total: number;
    open: number;
  };
  purchase_orders: {
    total: number;
    draft: number;
    sent: number;
    partially_received: number;
    received: number;
    billed: number;
    awaiting_receipt: number;
    open_value: string;
  };
  goods_receipts: {
    received: number;
    unbilled: number;
  };
  vendor_bills: {
    draft: number;
    posted: number;
    posted_value: string;
  };
  vendor_payments: {
    paid_value: string;
    outstanding_payable: string;
  };
}

// ============================================================================
// VENDOR AGREEMENT TYPES
// ============================================================================
export type VendorAgreementStatus = "DRAFT" | "ACTIVE" | "EXPIRED" | "TERMINATED";

export interface VendorAgreement {
  id: number;
  agreement_no: string;
  vendor: number;
  vendor_name?: string;
  effective_from: string;
  effective_to?: string | null;
  status: VendorAgreementStatus;
  payment_terms?: string;
  credit_period_days?: number;
  notes?: string;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// OPENING STOCK TYPES (stubs — used by opening-stock pages)
// ============================================================================
export interface OpeningStockEntryRow {
  id: number;
  inventory_item: number;
  stock_location: number;
  quantity: string;
  effective_date: string;
  unit_cost_snapshot?: string | null;
  status: string;
}

export interface OpeningStockEntriesRow {
  id: number;
  inventory_item_id?: number;
  inventory_item_sku?: string;
  product_name?: string;
  product_code?: string;
  stock_location_id: number;
  stock_location_name?: string;
  opening_qty: string;
  unit_cost_snapshot?: string | null;
  effective_date?: string;
  status: string;
}

export interface OpeningStockEntriesPayload {
  results: OpeningStockEntriesRow[];
  count: number;
  num_pages: number;
  draft_count: number;
  posted_count: number;
}

export interface OpeningStockBulkPreviewRow {
  row: number;
  sku?: string;
  product_code?: string;
  quantity?: string;
  unit_cost?: string;
  update_mode?: string;
  action: string;
  message?: string;
}

export interface OpeningStockBulkPreview {
  ready_rows: number;
  error_rows: number;
  warning_rows: number;
  total_quantity_preview: string | number;
  total_valuation_preview: string | number;
  batch_key: string;
  rows?: OpeningStockBulkPreviewRow[];
}

export interface OpeningStockPreview {
  ready_rows: number;
  error_rows: number;
}

export interface OpeningStockBatch {
  batch_key: string;
  original_filename?: string;
  created_at: string;
  created_by_username?: string;
}

export interface OpeningStockBatchListResponse {
  results: OpeningStockBatch[];
}

export interface OpeningStockBulkApplyResult {
  batch_key: string;
  created: number;
  updated: number;
  posted: number;
  corrections_created: number;
  skipped: number;
  failed: number;
  dry_run: boolean;
}

export interface OpeningStockEntryPayload {
  inventory_item: number;
  stock_location: number;
  quantity: string;
  effective_date: string;
  note?: string;
  unit_cost_snapshot?: string | null;
}

// ============================================================================
// BILLING OPTION TYPES (stubs — used by billing pages)
// ============================================================================
export type BillingAccessoryVariant = {
  id: number;
  product_id: number;
  product_name: string;
  product_code: string;
  variant_label: string;
  sku: string;
  unit_of_measure: string;
  base_price: string;
  standard_unit_cost: string;
  purchase_unit_cost?: string;
  available_stock?: string;
  physical_stock?: string;
};

export type ParentVariantOption = {
  inventory_item_id: number;
  product_id: number;
  product_code: string;
  name: string;
  variant_label: string;
  sku: string;
  base_price: string;
  standard_unit_cost: string;
  purchase_unit_cost: string;
  available_stock: string;
  attributes?: Record<string, string>;
  is_current?: boolean;
  is_emi_enabled?: boolean;
  is_rent_enabled?: boolean;
  is_lease_enabled?: boolean;
  is_direct_sale_enabled?: boolean;
};

export type BillingAccessoryOption = {
  link_id: number;
  link_type: "group" | "single";
  group_id: number | null;
  group_name: string | null;
  group_code: string | null;
  group_category: string;
  group_subcategory: string;
  is_required: boolean;
  charge_mode: "FREE" | "CHARGEABLE";
  sale_price: string;
  is_default_included: boolean;
  quantity?: string;
  sourcing_type?: "SUPPLIED_WITH_PARENT" | "OUTSOURCED_SEPARATE" | "INTERNAL_STOCK";
  sourcing_type_display?: string;
  sourcing_vendor_id?: number | null;
  sourcing_vendor_name?: string;
  is_supplied_with_parent?: boolean;
  isolation_mode?: "SHARED_POOL" | "DEDICATED_KIT";
  isolation_mode_display?: string;
  low_stock_warning?: boolean;
  stock_alert_message?: string;
  available_stock?: string;
  accessory_inventory_item_id?: number;
  accessory_product_id?: number;
  accessory_name?: string;
  accessory_code?: string;
  accessory_sku?: string;
  notes: string;
  sort_order: number;
  variants: BillingAccessoryVariant[];
  selected_variant_id: number | null;
};

export type BillingServiceOption = {
  link_id: number;
  service_id: number;
  service_product_id?: number | null;
  service_code: string;
  service_name: string;
  service_category: string;
  charge_mode: "FREE" | "CHARGEABLE";
  sale_price: string;
  standard_price: string;
  tax_rate_percent: string;
  hsn_sac_code: string;
  is_default_included: boolean;
  notes: string;
  sort_order: number;
};

export type BillingAccessoryOptionsResponse = {
  product_id?: number;
  inventory_item_id?: number;
  product_name?: string;
  parent_variants?: ParentVariantOption[];
  accessory_options: BillingAccessoryOption[];
  service_options: BillingServiceOption[];
  has_options: boolean;
};

// ============================================================================
// VENDOR FUNCTIONS
// ============================================================================
export async function listVendorsLite(params?: {
  page_size?: number;
  is_active?: boolean;
}): Promise<PaginatedResponse<VendorLite>> {
  const q = new URLSearchParams();
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.is_active !== undefined) q.set("is_active", String(params.is_active));
  const url = q.toString() ? `/inventory/vendors/?${q}` : "/inventory/vendors/";
  return apiFetch<PaginatedResponse<VendorLite>>(url);
}

// ============================================================================
// PURCHASE ORDER FUNCTIONS
// ============================================================================
export async function listPurchaseOrders(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<PurchaseOrder>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/purchase-orders/?${q}` : "/inventory/purchase-orders/";
  return apiFetch<PaginatedResponse<PurchaseOrder>>(url);
}

export async function createPurchaseOrder(payload: PurchaseOrderPayload): Promise<PurchaseOrder> {
  return apiFetch<PurchaseOrder>("/inventory/purchase-orders/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function cancelPurchaseOrder(id: number): Promise<{ updated: boolean; purchase_order: PurchaseOrder }> {
  return apiFetch<{ updated: boolean; purchase_order: PurchaseOrder }>(
    `/inventory/purchase-orders/${id}/cancel/`,
    { method: "POST" }
  );
}

// ============================================================================
// PURCHASE REQUEST FUNCTIONS
// ============================================================================
export async function listPurchaseRequests(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<PurchaseRequest>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/purchase-requests/?${q}` : "/inventory/purchase-requests/";
  return apiFetch<PaginatedResponse<PurchaseRequest>>(url);
}

export interface PurchaseRequestCreatePayload {
  request_date: string;
  vendor?: number | null;
  notes?: string;
  lines: {
    inventory_item: number;
    quantity_requested: string;
    notes?: string;
  }[];
}

export async function createPurchaseRequest(payload: PurchaseRequestCreatePayload): Promise<PurchaseRequest> {
  return apiFetch<PurchaseRequest>("/inventory/purchase-requests/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function approvePurchaseRequest(id: number): Promise<{ updated: boolean; purchase_request: PurchaseRequest }> {
  return apiFetch<{ updated: boolean; purchase_request: PurchaseRequest }>(
    `/inventory/purchase-requests/${id}/approve/`,
    { method: "POST" }
  );
}

export async function convertPurchaseRequestToPO(
  id: number,
  payload?: { po_date?: string; expected_date?: string }
): Promise<{ purchase_order: PurchaseOrder; purchase_request: PurchaseRequest }> {
  return apiFetch<{ purchase_order: PurchaseOrder; purchase_request: PurchaseRequest }>(
    `/inventory/purchase-requests/${id}/convert-to-po/`,
    { method: "POST", body: (payload ?? {}) as Record<string, unknown> }
  );
}

// ============================================================================
// GOODS RECEIPT FUNCTIONS
// ============================================================================
export async function listGoodsReceipts(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<GoodsReceipt>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/goods-receipts/?${q}` : "/inventory/goods-receipts/";
  return apiFetch<PaginatedResponse<GoodsReceipt>>(url);
}

export interface GoodsReceiptCreatePayload {
  purchase_order: number;
  receipt_date: string;
  notes?: string;
  lines: {
    purchase_order_line?: number;
    inventory_item: number;
    quantity_received: string;
    unit_cost?: string;
    notes?: string;
  }[];
}

export async function createGoodsReceipt(payload: GoodsReceiptCreatePayload): Promise<GoodsReceipt> {
  return apiFetch<GoodsReceipt>("/inventory/goods-receipts/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function postGoodsReceipt(id: number): Promise<{ updated: boolean; goods_receipt: GoodsReceipt }> {
  return apiFetch<{ updated: boolean; goods_receipt: GoodsReceipt }>(
    `/inventory/goods-receipts/${id}/post/`,
    { method: "POST" }
  );
}

// ============================================================================
// VENDOR BILL FUNCTIONS
// ============================================================================
export async function listVendorBills(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
  vendor?: number;
}): Promise<PaginatedResponse<VendorBill>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  if (params?.vendor) q.set("vendor", String(params.vendor));
  const url = q.toString() ? `/inventory/vendor-bills/?${q}` : "/inventory/vendor-bills/";
  return apiFetch<PaginatedResponse<VendorBill>>(url);
}

export interface VendorBillCreatePayload {
  bill_no?: string;
  bill_date: string;
  vendor: number;
  stock_location?: number | null;
  goods_receipt?: number | null;
  notes?: string;
  lines: {
    line_type?: "GOODS" | "SERVICE";
    inventory_item?: number | null;
    description?: string;
    quantity: string;
    unit_cost: string;
    tax_amount?: string;
  }[];
}

export async function createVendorBill(payload: VendorBillCreatePayload): Promise<VendorBill> {
  return apiFetch<VendorBill>("/inventory/vendor-bills/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function postVendorBill(id: number): Promise<{ updated: boolean; vendor_bill: VendorBill }> {
  return apiFetch<{ updated: boolean; vendor_bill: VendorBill }>(
    `/inventory/vendor-bills/${id}/post/`,
    { method: "POST" }
  );
}

// ============================================================================
// PURCHASE PIPELINE SUMMARY
// ============================================================================
export async function getPurchasePipelineSummary(): Promise<PurchasePipelineSummary> {
  return apiFetch<PurchasePipelineSummary>("/inventory/purchase-pipeline-summary/");
}

// ============================================================================
// VENDOR AGREEMENT FUNCTIONS
// ============================================================================
export async function listVendorAgreements(params?: {
  vendor?: number;
  page?: number;
}): Promise<PaginatedResponse<VendorAgreement>> {
  const q = new URLSearchParams();
  if (params?.vendor) q.set("vendor", String(params.vendor));
  if (params?.page) q.set("page", String(params.page));
  const url = q.toString() ? `/inventory/vendor-agreements/?${q}` : "/inventory/vendor-agreements/";
  return apiFetch<PaginatedResponse<VendorAgreement>>(url);
}

export interface VendorAgreementPayload {
  vendor: number;
  effective_from: string;
  effective_to?: string | null;
  status?: VendorAgreementStatus;
  payment_terms?: string;
  credit_period_days?: number;
  notes?: string;
}

export async function createVendorAgreement(payload: VendorAgreementPayload): Promise<VendorAgreement> {
  return apiFetch<VendorAgreement>("/inventory/vendor-agreements/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateVendorAgreement(id: number, payload: VendorAgreementPayload): Promise<VendorAgreement> {
  return apiFetch<VendorAgreement>(`/inventory/vendor-agreements/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// ============================================================================
// VENDOR PAYMENT TYPES + FUNCTIONS
// ============================================================================
export type VendorPaymentStatus = "DRAFT" | "POSTED" | "CANCELLED";

export interface VendorPayment {
  id: number;
  payment_no: string;
  payment_date: string;
  vendor: number;
  vendor_name?: string;
  vendor_bill?: number | null;
  vendor_bill_no?: string | null;
  amount: string;
  finance_account: number;
  finance_account_name?: string;
  status: VendorPaymentStatus;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  reference_no?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface VendorPaymentPayload {
  vendor: number;
  payment_date: string;
  vendor_bill?: number | null;
  amount: string;
  finance_account: number;
  reference_no?: string;
  notes?: string;
}

export async function listVendorPayments(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<VendorPayment>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/vendor-payments/?${q}` : "/inventory/vendor-payments/";
  return apiFetch<PaginatedResponse<VendorPayment>>(url);
}

export async function createVendorPayment(payload: VendorPaymentPayload): Promise<VendorPayment> {
  return apiFetch<VendorPayment>("/inventory/vendor-payments/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function postVendorPayment(id: number): Promise<{ updated: boolean; vendor_payment: VendorPayment }> {
  return apiFetch<{ updated: boolean; vendor_payment: VendorPayment }>(
    `/inventory/vendor-payments/${id}/post/`,
    { method: "POST" }
  );
}

// OPENING STOCK
// ============================================================================
export async function listAdminOpeningStockEntries(params: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<OpeningStockEntriesPayload> {
  const query = new URLSearchParams();
  if (params.page) query.append("page", String(params.page));
  if (params.page_size) query.append("page_size", String(params.page_size));
  if (params.status) query.append("status", params.status);
  if (params.search) query.append("search", params.search);
  const qs = query.toString();
  return apiFetch<OpeningStockEntriesPayload>(
    qs ? `/admin/inventory/opening-stock/?${qs}` : "/admin/inventory/opening-stock/",
    { method: "GET" }
  );
}

export async function createAdminOpeningStockEntry(
  payload: OpeningStockEntryPayload
): Promise<OpeningStockEntriesRow> {
  return apiFetch<OpeningStockEntriesRow>("/admin/inventory/opening-stock/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function patchAdminOpeningStockEntry(
  id: number,
  payload: Partial<OpeningStockEntryPayload>
): Promise<OpeningStockEntriesRow> {
  return apiFetch<OpeningStockEntriesRow>(`/admin/inventory/opening-stock/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function postAdminOpeningStockEntry(id: number): Promise<OpeningStockEntriesRow> {
  return apiFetch<OpeningStockEntriesRow>(`/admin/inventory/opening-stock/${id}/post/`, {
    method: "POST",
  });
}

export async function correctionAdminOpeningStockEntry(
  id: number,
  payload: { reason: string; quantity_delta: string }
): Promise<void> {
  await apiFetch(`/admin/inventory/opening-stock/${id}/correction/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function listAdminOpeningStockBatches(): Promise<OpeningStockBatchListResponse> {
  return apiFetch<OpeningStockBatchListResponse>("/admin/inventory/opening-stock/batches/", {
    method: "GET",
  });
}

export async function fetchOpeningStockCsvTemplateText(): Promise<string> {
  return apiFetch<string>("/admin/inventory/opening-stock/template/", { method: "GET" });
}

export async function previewAdminOpeningStockBulkCsv(
  file: File,
  defaultDate: string
): Promise<OpeningStockBulkPreview> {
  const form = new FormData();
  form.append("file", file);
  if (defaultDate) form.append("default_effective_date", defaultDate);
  return apiFetch<OpeningStockBulkPreview>("/admin/inventory/opening-stock/import/preview/", {
    method: "POST",
    body: form,
  });
}

export async function applyAdminOpeningStockBulkCsv(
  file: File,
  opts: { dry_run: boolean; auto_post: boolean; default_effective_date: string }
): Promise<OpeningStockBulkApplyResult> {
  const form = new FormData();
  form.append("file", file);
  form.append("dry_run", String(Boolean(opts.dry_run)));
  form.append("auto_post", String(Boolean(opts.auto_post)));
  if (opts.default_effective_date) {
    form.append("default_effective_date", opts.default_effective_date);
  }
  return apiFetch<OpeningStockBulkApplyResult>("/admin/inventory/opening-stock/import/apply/", {
    method: "POST",
    body: form,
  });
}

export async function previewOpeningStockImport(file: File): Promise<OpeningStockPreview> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch<OpeningStockPreview>("/inventory/opening-stock/preview/", {
    method: "POST",
    body: form,
  });
}

export async function postOpeningStockImport(file: File, date: string): Promise<void> {
  const form = new FormData();
  form.append("file", file);
  if (date) form.append("as_of_date", date);
  await apiFetch("/inventory/opening-stock/post/", { method: "POST", body: form });
}

// ============================================================================
export async function fetchBillingAccessoryOptions(productId: number, options?: { itemId?: number }): Promise<BillingAccessoryOptionsResponse> {
  const query = options?.itemId ? `?item_id=${options.itemId}` : "";
  return apiFetch<BillingAccessoryOptionsResponse>(`/admin/inventory/finished-goods/${productId || 0}/billing-accessories/${query}`, { method: "GET" });
}

export type ReturnableStockRow = {
  key: string;
  subscription_id: number;
  contract_no: string;
  plan_type: string;
  status: string;
  customer_id: number | null;
  customer_name: string;
  customer_phone: string;
  product_id: number;
  product_name: string;
  product_code: string;
  is_accessory: boolean;
  item_type_label: "FINISHED_GOOD" | "ACCESSORY";
  quantity: number;
  start_date: string | null;
  tenure_months: number;
  expected_return_date: string | null;
  days_until_return: number | null;
  return_bucket: "OVERDUE" | "DUE_30" | "DUE_90" | "LATER";
};

export type ReturnableForecastRow = {
  product_id: number;
  product_name: string;
  product_code: string;
  item_type_label: "FINISHED_GOOD" | "ACCESSORY";
  on_hand_now: string;
  out_on_rent_lease: number;
  overdue_qty: number;
  returning_30d: number;
  returning_90d: number;
  returning_later: number;
  projected_stock_30d: string;
  projected_stock_90d: string;
  projected_total_stock: string;
};

export type ReturnableStockPayload = {
  as_of: string;
  summary: {
    active_contracts_count: number;
    total_out_qty: number;
    finished_goods_out_qty: number;
    accessories_out_qty: number;
    overdue_return_qty: number;
    due_30_days_qty: number;
    due_90_days_qty: number;
    due_later_qty: number;
    rental_assets: {
      available: number;
      handed_over: number;
      under_repair: number;
      reserved: number;
    };
  };
  product_forecast: ReturnableForecastRow[];
  rows: ReturnableStockRow[];
};

export async function getStockReturnables(): Promise<ReturnableStockPayload> {
  return apiFetch<ReturnableStockPayload>("/admin/inventory/stock-on-hand/returnables/");
}
