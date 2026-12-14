import { request } from "@/services/api";
import { toResultsArray } from "@/services/api/list";
import { resolveApiMediaUrl } from "@/lib/media";

export type ProductItemType = "FINISHED_GOOD" | "RAW_MATERIAL" | "ACCESSORY" | "SERVICE" | "ADD_ON";
export type ProductStockType = "STOCK_ITEM" | "MADE_TO_ORDER" | "NON_STOCK";

export const ITEM_TYPE_LABELS: Record<ProductItemType, string> = {
  FINISHED_GOOD: "Finished Good",
  RAW_MATERIAL: "Raw Material",
  ACCESSORY: "Accessory",
  SERVICE: "Service",
  ADD_ON: "Add-on",
};

export const STOCK_TYPE_LABELS: Record<ProductStockType, string> = {
  STOCK_ITEM: "Stock Item",
  MADE_TO_ORDER: "Made to Order",
  NON_STOCK: "Non-Stock",
};

export type ProductRecord = {
  id: number;
  name: string;
  full_name?: string;
  seo_name?: string;
  product_code?: string;
  base_price?: string;
  sku?: string | null;
  unit_of_measure_master?: number | null;
  unit_of_measure_master_name?: string | null;
  unit_of_measure?: string;
  category_master?: number | null;
  category_master_name?: string | null;
  subcategory_master?: number | null;
  subcategory_master_name?: string | null;
  category?: string;
  subcategory?: string;
  catalog_category?: number | null;
  base_specs?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  description?: string;
  hsn_sac_code?: string | null;
  gst_rate?: string | number | null;
  image?: string | null;
  image_url?: string | null;
  thumbnail_url?: string | null;
  video?: string | null;
  is_active?: boolean;
  is_published?: boolean;
  item_type?: ProductItemType | string;
  stock_type?: ProductStockType | string;
  plan_type_default?: "EMI" | "RENT" | "LEASE" | string | null;
  is_emi_enabled?: boolean;
  is_rent_enabled?: boolean;
  is_lease_enabled?: boolean;
  is_direct_sale_enabled?: boolean;
  lifecycle_status?: "ACTIVE" | "UPCOMING" | "DISCONTINUED" | "MAINTENANCE" | string;
  is_rent_ready?: boolean;
  is_lease_ready?: boolean;
  inventory_profile_id?: number | null;
  inventory_ready?: boolean;
  inventory_stock_tracking_enabled?: boolean;
  inventory_delivery_stock_bridge_enabled?: boolean;
  warranty_enabled?: boolean;
  warranty_months_manufacturing?: number;
  warranty_months_structural?: number;
  warranty_months_extended_max?: number;
  extended_warranty_cost_percentage?: string | number;
  readiness_badges?: string[];
  missing_fields?: string[];
  next_actions?: string[];
  created_at?: string;
  updated_at?: string;
};

export type ProductListParams = {
  q?: string;
  category?: string;
  subcategory?: string;
  unit_of_measure?: string;
  is_active?: boolean | string;
  active?: string;
  inventory?: string;
  image_status?: string;
  capability?: string;
  readiness?: string;
  item_type?: string;
  stock_type?: string;
  page?: number;
  page_size?: number;
  /** Default true — excludes products that are PIM variant SKUs (managed via base product) */
  exclude_variant_skus?: boolean | string;
};

export type ProductRegisterSummary = {
  total_products: number;
  inventory_ready: number;
  stock_profile_pending: number;
  subscription_ready: number;
  direct_sale_ready: number;
  rent_lease_ready: number;
  image_missing: number;
  catalog_cleanup_required: number;
  total_base_value: string;
  item_type_counts?: Record<string, number>;
  stock_active?: number;
  stock_prepared_no_stock?: number;
};

export type ProductRegisterPage = {
  count: number;
  total_count: number;
  catalog_total_count: number;
  page: number;
  page_size: number;
  page_size_options: number[];
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
  range_start: number;
  range_end: number;
  summary: ProductRegisterSummary;
  results: ProductRecord[];
};

export type ProductCatalogOptions = {
  categories: { id: number; name: string; product_type?: string; pim_category_id?: number | null; description?: string; is_active?: boolean }[];
  subcategories: { id: number; name: string; category_id: number; category_name: string; product_type?: string; description?: string; is_active?: boolean }[];
  unit_of_measure_masters: { id: number; code: string; name: string }[];
  unit_of_measure_options: string[];
  item_type_choices: { value: string; label: string }[];
  stock_type_choices: { value: string; label: string }[];
};

export type ProductCategoryMasterRecord = {
  id: number;
  name: string;
  description?: string;
  is_active: boolean;
  item_type?: "FINISHED_GOOD" | "ACCESSORY" | "RAW_MATERIAL" | "SERVICE" | ProductItemType | string;
  slug?: string;
};

export type ProductSubcategoryMasterRecord = {
  id: number;
  category: number;
  category_id?: number;
  category_name?: string;
  category_item_type?: "FINISHED_GOOD" | "ACCESSORY" | "RAW_MATERIAL" | "SERVICE" | ProductItemType | string;
  name: string;
  description?: string;
  is_active: boolean;
};

export type ProductUnitOfMeasureMasterRecord = {
  id: number;
  code: string;
  name: string;
  description?: string;
  is_active: boolean;
};

export type ProductStockStatus = {
  product_id: number;
  physical_stock: string;
  reserved_stock: string;
  available_stock: string;
  low_stock_threshold: string;
  total_demand: string;
  shortage: string;
  has_shortage: boolean;
  stock_status: "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK" | "FULLY_RESERVED";
  demand_detail?: Record<string, number>;
};

export type ProductInventoryProfilePreparePayload = {
  default_stock_location?: number | null;
  stock_tracking_enabled?: boolean;
  opening_stock_qty?: string;
  confirm_opening_stock?: boolean;
};

export type ProductInventoryProfilePrepareResponse = {
  created: boolean;
  inventory_profile_id?: number;
  inventory_ready?: boolean;
  readiness_badges?: string[];
  missing_fields?: string[];
  next_actions?: string[];
  stock_ledger_created?: boolean;
  historical_snapshots_preserved?: boolean;
  inventory_profile: {
    id: number;
    product: number;
    product_code?: string;
    product_name?: string;
    sku?: string | null;
    unit_of_measure: string;
    stock_tracking_enabled: boolean;
    delivery_stock_bridge_enabled?: boolean;
    stock_tracking_status?: string;
    default_stock_location?: number | null;
    default_stock_location_code?: string | null;
    default_stock_location_name?: string | null;
    is_active: boolean;
    current_stock_qty?: string;
  };
};

export type CreateOrUpdateProductPayload = Record<string, unknown> | FormData;

function normalizeProductRecord(product: ProductRecord): ProductRecord {
  return {
    ...product,
    image: resolveApiMediaUrl(product.image),
  };
}

function buildQuery(params?: ProductListParams): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      search.set(key, String(value).trim());
    }
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export async function listProductRegister(params?: ProductListParams): Promise<ProductRegisterPage> {
  const payload = await request<ProductRegisterPage>(`/admin/products/register/${buildQuery(params)}`);
  return {
    ...payload,
    count: Number(payload.count || 0),
    total_count: Number(payload.total_count ?? payload.count ?? 0),
    catalog_total_count: Number(payload.catalog_total_count ?? payload.count ?? 0),
    page: Number(payload.page || params?.page || 1),
    page_size: Number(payload.page_size || params?.page_size || 50),
    page_size_options: payload.page_size_options || [20, 50, 100],
    num_pages: Number(payload.num_pages || 0),
    has_next: Boolean(payload.has_next),
    has_previous: Boolean(payload.has_previous),
    range_start: Number(payload.range_start || 0),
    range_end: Number(payload.range_end || 0),
    summary: payload.summary || {
      total_products: Number(payload.count || 0),
      inventory_ready: 0,
      stock_profile_pending: 0,
      subscription_ready: 0,
      direct_sale_ready: 0,
      rent_lease_ready: 0,
      image_missing: 0,
      catalog_cleanup_required: 0,
      total_base_value: "0.00",
    },
    results: (payload.results || []).map((product) => normalizeProductRecord(product)),
  };
}

export async function listProducts(params?: ProductListParams): Promise<ProductRecord[]> {
  const payload = await request(`/admin/products/${buildQuery(params)}`);
  return toResultsArray<ProductRecord>(payload).map((product) => normalizeProductRecord(product));
}

export async function getProductCatalogOptions(): Promise<ProductCatalogOptions> {
  return request<ProductCatalogOptions>("/admin/products/catalog-options/");
}

export async function listProductCategoryMasters(): Promise<ProductCategoryMasterRecord[]> {
  const payload = await request("/admin/product-categories/");
  return toResultsArray<ProductCategoryMasterRecord>(payload);
}

export async function createProductCategoryMaster(
  payload: Pick<ProductCategoryMasterRecord, "name"> &
    Partial<Pick<ProductCategoryMasterRecord, "description" | "is_active" | "item_type">>
): Promise<ProductCategoryMasterRecord> {
  return request<ProductCategoryMasterRecord>("/admin/product-categories/", { method: "POST", body: JSON.stringify(payload), retryCount: 0 });
}

export async function updateProductCategoryMaster(
  id: number | string,
  payload: Partial<Pick<ProductCategoryMasterRecord, "name" | "description" | "is_active" | "item_type">>
): Promise<ProductCategoryMasterRecord> {
  return request<ProductCategoryMasterRecord>(`/admin/product-categories/${id}/`, { method: "PATCH", body: JSON.stringify(payload), retryCount: 0 });
}

export async function deleteProductCategoryMaster(id: number | string): Promise<void> {
  return request<void>(`/admin/product-categories/${id}/`, { method: "DELETE", retryCount: 0 });
}

export async function listProductSubcategoryMasters(params?: { category?: number | string }): Promise<ProductSubcategoryMasterRecord[]> {
  const search = new URLSearchParams();
  if (params?.category) search.set("category", String(params.category));
  const query = search.toString();
  const payload = await request(`/admin/product-subcategories/${query ? `?${query}` : ""}`);
  return toResultsArray<ProductSubcategoryMasterRecord>(payload);
}

export async function createProductSubcategoryMaster(
  payload: Pick<ProductSubcategoryMasterRecord, "category" | "name"> &
    Partial<Pick<ProductSubcategoryMasterRecord, "description" | "is_active">>
): Promise<ProductSubcategoryMasterRecord> {
  return request<ProductSubcategoryMasterRecord>("/admin/product-subcategories/", { method: "POST", body: JSON.stringify(payload), retryCount: 0 });
}

export async function updateProductSubcategoryMaster(
  id: number | string,
  payload: Partial<Pick<ProductSubcategoryMasterRecord, "category" | "name" | "description" | "is_active">>
): Promise<ProductSubcategoryMasterRecord> {
  return request<ProductSubcategoryMasterRecord>(`/admin/product-subcategories/${id}/`, { method: "PATCH", body: JSON.stringify(payload), retryCount: 0 });
}

export async function deleteProductSubcategoryMaster(id: number | string): Promise<void> {
  return request<void>(`/admin/product-subcategories/${id}/`, { method: "DELETE", retryCount: 0 });
}

export async function listProductUnitMasters(): Promise<ProductUnitOfMeasureMasterRecord[]> {
  const payload = await request("/admin/product-units/");
  return toResultsArray<ProductUnitOfMeasureMasterRecord>(payload);
}

export async function createProductUnitMaster(payload: Pick<ProductUnitOfMeasureMasterRecord, "code" | "name"> & Partial<Pick<ProductUnitOfMeasureMasterRecord, "description" | "is_active">>): Promise<ProductUnitOfMeasureMasterRecord> {
  return request<ProductUnitOfMeasureMasterRecord>("/admin/product-units/", { method: "POST", body: JSON.stringify(payload), retryCount: 0 });
}

export async function getProduct(id: number | string): Promise<ProductRecord> {
  const payload = await request<ProductRecord>(`/admin/products/${id}/`);
  return normalizeProductRecord(payload);
}

export async function createProduct(payload: CreateOrUpdateProductPayload): Promise<ProductRecord> {
  const result = await request<ProductRecord>("/admin/products/", { method: "POST", body: payload instanceof FormData ? payload : JSON.stringify(payload), retryCount: 0 });
  return normalizeProductRecord(result);
}

export async function updateProduct(id: number | string, payload: CreateOrUpdateProductPayload): Promise<ProductRecord> {
  const result = await request<ProductRecord>(`/admin/products/${id}/`, { method: "PATCH", body: payload instanceof FormData ? payload : JSON.stringify(payload), retryCount: 0 });
  return normalizeProductRecord(result);
}

export async function prepareProductInventoryProfile(id: number | string, payload: ProductInventoryProfilePreparePayload = {}): Promise<ProductInventoryProfilePrepareResponse> {
  return request<ProductInventoryProfilePrepareResponse>(`/admin/products/${id}/prepare-inventory-profile/`, { method: "POST", body: JSON.stringify(payload), retryCount: 0 });
}

export async function getProductStockStatus(productId: number): Promise<ProductStockStatus> {
  return request<ProductStockStatus>(`/inventory/products/${productId}/stock-status/`);
}

export type ProductRelationshipType = "ACCESSORY" | "RAW_MATERIAL" | "SERVICE" | "ADD_ON";

export const RELATIONSHIP_TYPE_LABELS: Record<ProductRelationshipType, string> = {
  ACCESSORY: "Accessory",
  RAW_MATERIAL: "Raw Material",
  SERVICE: "Service",
  ADD_ON: "Add-on",
};

export type ProductRelationship = {
  id: number;
  product: number;
  parent_variant?: number | null;
  parent_variant_name?: string | null;
  parent_variant_sku?: string | null;
  related_product: number;
  related_variant?: number | null;
  related_variant_name?: string | null;
  related_variant_sku?: string | null;
  related_product_name: string;
  related_product_thumbnail_url?: string | null;
  related_product_attributes?: Record<string, unknown>;
  related_product_code: string;
  related_product_item_type: ProductItemType;
  related_product_category?: string;
  related_product_subcategory?: string;
  related_product_base_price?: string;
  related_product_stock_qty?: string;
  related_product_stock_status?: string;
  related_product_unit_cost?: string;
  related_product_total_cost?: string;
  relationship_type: ProductRelationshipType;
  quantity: string;
  is_price_included_in_parent: boolean;
  charge_mode?: "FREE" | "CHARGEABLE";
  sale_price?: string;
  sourcing_type?: "SUPPLIED_WITH_PARENT" | "OUTSOURCED_SEPARATE" | "INTERNAL_STOCK";
  sourcing_type_display?: string | null;
  sourcing_vendor?: number | null;
  sourcing_vendor_name?: string | null;
  is_supplied_with_parent?: boolean;
  isolation_mode?: "SHARED_POOL" | "DEDICATED_KIT";
  isolation_mode_display?: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
};

export type ProductSearchResult = {
  id: number;
  product_code: string;
  sku?: string | null;
  name: string;
  full_name?: string;
  thumbnail_url?: string | null;
  image_url?: string | null;
  attributes?: Record<string, unknown>;
  category?: string;
  subcategory?: string;
  item_type: ProductItemType;
  stock_type: ProductStockType;
  base_price?: string;
};

export async function getProductRelationships(productId: number | string): Promise<ProductRelationship[]> {
  const result = await request<{ results: ProductRelationship[] }>(`/admin/products/${productId}/related-products/`);
  return result.results || [];
}

export type ProductVariantCompact = {
  id: number;
  sku: string;
  variant_label: string;
};

export async function getProductVariants(productId: number | string): Promise<ProductVariantCompact[]> {
  const result = await request<{ results: ProductVariantCompact[] }>(`/pim/variants/?product=${productId}`);
  return result.results || [];
}

export async function addProductRelationship(
  productId: number | string, 
  relatedProductId: number, 
  relationshipType: ProductRelationshipType, 
  quantity: number = 1, 
  notes: string = "", 
  isPriceIncluded: boolean = true,
  parentVariantSku?: string | null,
  relatedVariantSku?: string | null,
  options?: {
    chargeMode?: "FREE" | "CHARGEABLE";
    salePrice?: string | number;
    sourcingType?: "SUPPLIED_WITH_PARENT" | "OUTSOURCED_SEPARATE" | "INTERNAL_STOCK";
    sourcingVendorId?: number | null;
    isolationMode?: "SHARED_POOL" | "DEDICATED_KIT";
  }
): Promise<ProductRelationship> {
  return request<ProductRelationship>(`/admin/products/${productId}/add-related-product/`, {
    method: "POST",
    body: JSON.stringify({ 
      related_product: relatedProductId, 
      relationship_type: relationshipType, 
      quantity, 
      notes, 
      is_price_included_in_parent: options?.chargeMode ? options.chargeMode === "FREE" : isPriceIncluded,
      charge_mode: options?.chargeMode || (isPriceIncluded ? "FREE" : "CHARGEABLE"),
      sale_price: options?.salePrice || "0.00",
      sourcing_type: options?.sourcingType || "SUPPLIED_WITH_PARENT",
      sourcing_vendor: options?.sourcingVendorId || null,
      isolation_mode: options?.isolationMode || "SHARED_POOL",
      parent_variant_sku: parentVariantSku,
      related_variant_sku: relatedVariantSku
    }),
    retryCount: 0,
  });
}

export async function removeProductRelationship(productId: number | string, relationshipId: number): Promise<void> {
  await request(`/admin/products/${productId}/remove-related-product/${relationshipId}/`, { method: "DELETE", retryCount: 0 });
}

export async function updateProductRelationship(
  productId: number | string,
  relationshipId: number,
  data: {
    quantity?: number;
    notes?: string;
    is_price_included_in_parent?: boolean;
    charge_mode?: "FREE" | "CHARGEABLE";
    sale_price?: string | number;
    sourcing_type?: "SUPPLIED_WITH_PARENT" | "OUTSOURCED_SEPARATE" | "INTERNAL_STOCK";
    sourcing_vendor?: number | null;
    sourcing_vendor_id?: number | null;
    isolation_mode?: "SHARED_POOL" | "DEDICATED_KIT";
  }
): Promise<ProductRelationship> {
  return request<ProductRelationship>(`/admin/products/${productId}/update-related-product/${relationshipId}/`, {
    method: "PATCH",
    body: JSON.stringify(data),
    retryCount: 0,
  });
}

export async function searchProductsForAttachment(q: string = "", excludeId?: number | string): Promise<ProductSearchResult[]> {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (excludeId) params.set("exclude_id", String(excludeId));
  const result = await request<{ results: ProductSearchResult[] }>(`/admin/products/search-for-attachment/?${params}`);
  return result.results || [];
}

export async function cloneProductRelationships(sourceId: number | string, targetIds: number[]): Promise<{ cloned_records_count: number }> {
  return request<{ cloned_records_count: number }>(`/admin/products/${sourceId}/clone-relationships/`, {
    method: "POST",
    body: JSON.stringify({ target_ids: targetIds }),
    retryCount: 0,
  });
}

export type PriceDirection = "UP" | "DOWN" | "FLAT" | "INITIAL" | "NONE";

export type ProductTimelinePosture = {
  product_id: number;
  product_code: string;
  name: string;
  item_type: string;
  stock_type: string;
  sku: string | null;
  brand: string;
  category: string;
  subcategory: string;
  unit_of_measure: string;
  hsn_sac_code: string;
  gst_rate: string;
  is_active: boolean;
  is_published: boolean;
  capabilities: {
    emi: boolean;
    direct_sale: boolean;
    rent: boolean;
    lease: boolean;
  };
  base_price: string;
  pim_id: number | null;
  pim_base_price: string | null;
  pim_cost_price: string | null;
  pim_is_published: boolean;
  inventory_item_id: number | null;
  stock_tracking_status: string;
  valuation_method: string | null;
  current_stock_qty: string;
  reorder_level_qty: string;
  standard_unit_cost: string | null;
  purchase_unit_cost: string | null;
  manufacturing_cost_enabled: boolean;
  manufacturing_raw_material_cost: string;
  manufacturing_labour_cost: string;
  manufacturing_overhead_cost: string;
  manufacturing_output_qty: string;
  manufacturing_unit_cost: string | null;
  service_catalog_code: string | null;
  service_standard_price: string | null;
  effective_selling_price: string;
  configured_unit_cost: string | null;
  configured_cost_source: string;
  rent_monthly_yield_percent: string;
  lease_monthly_yield_percent: string;
  estimated_monthly_rent: string;
  estimated_monthly_lease: string;
  created_at: string | null;
  updated_at: string | null;
};

export type ProductTimelineSummary = {
  distinct_vendors_count: number;
  purchase_count: number;
  total_purchased_qty: string;
  total_purchased_taxable: string;
  total_purchased_cost: string;
  latest_buy_unit_price: string | null;
  previous_buy_unit_price: string | null;
  buy_price_change_amount: string | null;
  buy_price_change_percent: string | null;
  buy_price_trend: PriceDirection;
  avg_buy_unit_price: string | null;
  min_buy_unit_price: string | null;
  max_buy_unit_price: string | null;
  bom_count: number;
  active_bom_no: string | null;
  production_jobs_count: number;
  total_manufactured_qty: string;
  total_manufacturing_cost: string;
  latest_mfg_unit_cost: string | null;
  avg_mfg_unit_cost: string | null;
  min_mfg_unit_cost: string | null;
  max_mfg_unit_cost: string | null;
  used_in_boms_count: number;
  consumed_in_jobs_count: number;
  sales_count: number;
  credit_notes_count: number;
  contracts_count: number;
  total_sold_qty: string;
  gross_sales_revenue: string;
  credit_notes_total: string;
  net_sales_revenue: string;
  net_sales_incl_tax: string;
  total_contract_value: string;
  latest_sell_unit_price: string | null;
  previous_sell_unit_price: string | null;
  sell_price_change_amount: string | null;
  sell_price_change_percent: string | null;
  sell_price_trend: PriceDirection;
  avg_sell_unit_price: string | null;
  min_sell_unit_price: string | null;
  max_sell_unit_price: string | null;
  effective_unit_cost: string | null;
  current_selling_price: string;
  current_unit_spread: string | null;
  current_margin_percent: string | null;
  realized_cogs: string;
  realized_gross_profit: string;
  realized_gross_margin_percent: string | null;
  net_cash_spread: string;
};

export type ProductVendorSummaryRow = {
  vendor_id: number | null;
  vendor_name: string;
  vendor_code: string;
  vendor_sku: string;
  base_quote_price: string | null;
  latest_rfq_price: string | null;
  lead_time_days: number | null;
  min_order_qty: string | null;
  purchase_count: number;
  total_qty_bought: string;
  total_spend: string;
  min_buy_unit_price: string | null;
  max_buy_unit_price: string | null;
  avg_buy_unit_price: string | null;
  latest_buy_date: string | null;
  latest_buy_unit_price: string | null;
  is_catalog_linked: boolean;
};

export type ProductPurchaseEventRow = {
  id: string;
  source_type: string;
  source_model: string;
  source_id: number;
  doc_id: number;
  date: string | null;
  timestamp: string;
  ref_no: string;
  status: string;
  vendor_id: number | null;
  vendor_name: string;
  vendor_code: string;
  branch_name: string;
  quantity: string;
  unit_price: string;
  previous_unit_price?: string | null;
  price_delta?: string | null;
  price_delta_percent?: string | null;
  price_direction?: PriceDirection;
  taxable_value: string;
  tax_amount: string;
  line_total: string;
  notes: string;
};

export type ProductManufacturingData = {
  boms: Array<{
    id: number;
    bom_no: string;
    revision_no: number;
    status: string;
    is_default: boolean;
    effective_from: string | null;
    effective_to: string | null;
    est_material_cost_per_unit: string;
    est_service_cost_per_unit: string;
    est_total_bom_cost_per_unit: string;
    materials: Array<{
      id: number;
      product_id: number;
      product_code: string;
      product_name: string;
      item_type: string;
      unit_of_measure: string;
      quantity_per_unit: string;
      wastage_percent: string;
      est_unit_cost: string;
      est_line_cost: string;
      notes: string;
    }>;
    services: Array<{
      id: number;
      service_code: string;
      service_name: string;
      quantity: string;
      standard_rate: string;
      est_cost: string;
      notes: string;
    }>;
    notes: string;
  }>;
  production_jobs: Array<{
    id: string;
    job_id: number;
    job_no: string;
    date: string | null;
    timestamp: string;
    job_type: string;
    status: string;
    bom_no: string | null;
    planned_output_qty: string;
    completed_output_qty: string;
    total_issued_cost: string;
    total_scrap_cost: string;
    labor_cost: string;
    overhead_cost: string;
    total_production_cost: string;
    unit_cost: string | null;
    previous_unit_price?: string | null;
    price_delta?: string | null;
    price_delta_percent?: string | null;
    price_direction?: PriceDirection;
    materials_used: Array<{
      id: number;
      product_id: number;
      product_code: string;
      product_name: string;
      entry_kind: string;
      quantity: string;
      unit_cost: string | null;
      line_total_cost: string;
      is_posted: boolean;
    }>;
    labor_items: Array<{
      id: number;
      activity_name: string;
      hours_worked: string | null;
      piece_count: number | null;
      wage_amount: string;
    }>;
    notes: string;
  }>;
  used_in_boms: Array<{
    id: string;
    bom_no: string;
    bom_status: string;
    revision_no: number;
    finished_good_product_id: number;
    finished_good_code: string;
    finished_good_name: string;
    quantity_per_unit: string;
    wastage_percent: string;
    notes: string;
  }>;
  consumed_in_jobs: Array<{
    id: string;
    date: string | null;
    timestamp: string;
    job_id: number;
    job_no: string;
    job_status: string;
    entry_kind: string;
    finished_good_product_id: number;
    finished_good_code: string;
    finished_good_name: string;
    quantity: string;
    unit_cost: string | null;
    line_total_cost: string;
    is_posted: boolean;
  }>;
};

export type ProductSaleEventRow = {
  id: string;
  channel: string;
  source_model: string;
  source_id: number;
  doc_id: number;
  date: string | null;
  timestamp: string;
  ref_no: string;
  status: string;
  customer_id: number | null;
  customer_name: string;
  quantity: string;
  list_unit_price: string;
  discount_amount: string;
  unit_price: string;
  previous_unit_price?: string | null;
  price_delta?: string | null;
  price_delta_percent?: string | null;
  price_direction?: PriceDirection;
  taxable_value: string;
  tax_amount: string;
  line_total: string;
  est_unit_cost: string | null;
  est_cogs: string | null;
  est_profit: string | null;
  margin_percent: string | null;
};

export type ProductContractTimelineRow = {
  id: string;
  subscription_id: number;
  subscription_number: string;
  plan_type: string;
  status: string;
  date: string | null;
  timestamp: string;
  tenure_months: number;
  quantity: string;
  customer_id: number | null;
  customer_name: string;
  unit_price: string;
  previous_unit_price?: string | null;
  price_delta?: string | null;
  price_delta_percent?: string | null;
  price_direction?: PriceDirection;
  monthly_amount: string;
  total_amount: string;
  role: string;
};

export type ProductPriceHistoryPoint = {
  id: string;
  date: string | null;
  channel: string;
  kind: "BUY" | "MANUFACTURE" | "SELL" | "CONTRACT";
  ref_no: string;
  party_name: string;
  unit_price: string;
  previous_unit_price?: string | null;
  price_delta?: string | null;
  price_delta_percent?: string | null;
  price_direction: PriceDirection;
};

export type ProductUnifiedTimelineRow = {
  id: string;
  date: string;
  timestamp: string;
  event_type: string;
  category_label: string;
  ref_no: string;
  party_name: string;
  party_type: string;
  status: string;
  quantity: string | null;
  unit_price: string | null;
  unit_cost: string | null;
  tax_amount: string | null;
  total_amount: string | null;
  price_delta: string | null;
  price_delta_percent: string | null;
  price_direction: PriceDirection;
  estimated_profit: string | null;
  notes: string;
  link_href: string | null;
};

export type ProductTimelineSheetData = {
  product: ProductTimelinePosture;
  summary: ProductTimelineSummary;
  vendors: ProductVendorSummaryRow[];
  vendor_quotes: Array<{
    id: string;
    date: string | null;
    timestamp: string;
    request_no: string;
    vendor_id: number;
    vendor_name: string;
    quoted_price: string;
    available_quantity: string;
    delivery_charge: string;
    lead_time_days: number;
    status: string;
  }>;
  purchases: ProductPurchaseEventRow[];
  open_po_and_opening: Array<{
    id: string;
    kind: string;
    date: string | null;
    timestamp: string;
    ref_no: string;
    status: string;
    vendor_id: number | null;
    vendor_name: string;
    quantity: string;
    unit_price: string | null;
    tax_amount: string;
    line_total: string;
    notes: string;
  }>;
  manufacturing: ProductManufacturingData;
  sales: ProductSaleEventRow[];
  credit_notes: Array<{
    id: string;
    date: string | null;
    ref_no: string;
    original_invoice_no: string | null;
    status: string;
    customer_name: string;
    quantity: string;
    taxable_value: string;
    tax_amount: string;
    line_total: string;
    reason: string;
  }>;
  contracts: ProductContractTimelineRow[];
  stock_movements: Array<{
    id: string;
    date: string | null;
    movement_type: string;
    quantity_in: string;
    quantity_out: string;
    location_name: string;
    reference_model: string;
    reference_id: string;
    notes: string;
  }>;
  price_history: ProductPriceHistoryPoint[];
  audit_logs: Array<{
    id: string;
    date: string | null;
    action_type: string;
    model_name: string;
    actor: string;
    metadata: Record<string, unknown>;
  }>;
  timeline_counts: Record<string, number>;
  timeline: ProductUnifiedTimelineRow[];
};

export type ProductTimelineOverviewItem = {
  product_id: number;
  product_code: string;
  name: string;
  item_type: string;
  stock_type: string;
  category: string;
  unit_of_measure: string;
  base_price: string;
  configured_cost: string | null;
  sourcing_mode: "VENDOR" | "MANUFACTURED" | "BOTH" | "UNCONFIGURED";
  vendors: string[];
  purchase_count: number;
  purchased_qty: string;
  purchased_spend: string;
  latest_buy_price: string | null;
  buy_price_direction: PriceDirection;
  buy_price_delta: string | null;
  buy_price_delta_percent: string | null;
  production_jobs_count: number;
  manufactured_qty: string;
  latest_mfg_unit_cost: string | null;
  sales_count: number;
  sold_qty: string;
  sales_revenue: string;
  latest_sell_price: string | null;
  sell_price_direction: PriceDirection;
  sell_price_delta: string | null;
  contracts_count: number;
  contract_value: string;
  est_cogs: string;
  est_gross_profit: string;
  margin_percent: string | null;
};

export type ProductTimelineOverviewResponse = {
  totals: {
    products_count: number;
    total_purchased_spend: string;
    total_manufacturing_cost: string;
    total_sales_revenue: string;
    total_contract_value: string;
    total_est_gross_profit: string;
  };
  item_type_counts: Record<string, number>;
  results: ProductTimelineOverviewItem[];
};

export async function getProductTimelineSheet(
  productId: number | string,
  params?: { event_type?: string; date_from?: string; date_to?: string }
): Promise<ProductTimelineSheetData> {
  const sp = new URLSearchParams();
  if (params?.event_type) sp.set("event_type", params.event_type);
  if (params?.date_from) sp.set("date_from", params.date_from);
  if (params?.date_to) sp.set("date_to", params.date_to);
  const qs = sp.toString();
  return request<ProductTimelineSheetData>(`/admin/products/${productId}/timeline/${qs ? `?${qs}` : ""}`);
}

export async function getProductsTimelineOverview(
  params?: { q?: string; item_type?: string }
): Promise<ProductTimelineOverviewResponse> {
  const sp = new URLSearchParams();
  if (params?.q) sp.set("q", params.q);
  if (params?.item_type) sp.set("item_type", params.item_type);
  const qs = sp.toString();
  return request<ProductTimelineOverviewResponse>(`/admin/products/timeline-overview/${qs ? `?${qs}` : ""}`);
}
