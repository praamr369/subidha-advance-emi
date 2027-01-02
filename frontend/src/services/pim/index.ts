import { request } from "@/services/api";

export interface PimCategory {
  id: number;
  name: string;
  slug: string;
  icon: string;
  product_type?: "FINISHED_GOOD" | "ACCESSORY" | "RAW_MATERIAL" | "SERVICE" | "ALL";
  display_order: number;
  subcategories: PimSubcategory[];
  attributes: PimCategoryAttribute[];
}

export interface PimSubcategory {
  id: number;
  name: string;
  slug: string;
  display_order: number;
  attributes: PimCategoryAttribute[];
}

export interface PimCategoryAttribute {
  id: number;
  category?: number;
  subcategory?: number | null;
  name: string;
  slug: string;
  data_type: "TEXT" | "NUMBER" | "DECIMAL" | "CHOICE" | "MULTI_CHOICE" | "BOOLEAN" | "DATE";
  is_required: boolean;
  is_variant_defining: boolean;
  is_active?: boolean;
  min_value: string | null;
  max_value: string | null;
  regex_validation?: string;
  display_order: number;
  options: PimAttributeOption[];
}

export interface PimAttributeOption {
  id: number;
  value: string;
  display_name: string;
  display_order: number;
  /** Extra cost in INR added when this option is selected (0 for standard options). */
  extra_cost: string | number;
}

export interface PimProductAttribute {
  id?: number;
  attribute: number;
  attribute_name: string;
  attribute_slug: string;
  data_type: string;
  is_required?: boolean;
  is_variant_defining?: boolean;
  is_active?: boolean;
  options?: PimAttributeOption[];
  value_text: string;
  value_number: string | null;
  value_boolean: boolean | null;
  value_date: string | null;
  display_value: string;
}

export interface PimVariantAttributeValue {
  id?: number;
  attribute: number;
  attribute_name: string;
  attribute_slug: string;
  data_type?: string;
  is_variant_defining?: boolean;
  is_active?: boolean;
  value_text: string;
  value_number: string | null;
  value_boolean: boolean | null;
}

export interface PimCostingAccessoryLine {
  id: number;
  name: string;
  code: string;
  relationship_type: string;
  qty: string;
  unit_cost: string;
  total_cost: string;
  charge_mode: "FREE" | "CHARGEABLE";
  sale_price: string;
  sourcing_type: string;
}

export interface PimCostingSummary {
  product_cost: string;
  accessories_cost: string;
  addons_cost: string;
  addons_selling_price: string;
  all_accessories_cost: string;
  total_cost: string;
  selling_price: string;
  net_profit: string;
  profit_margin_percent: string;
  with_addons_total_cost: string;
  with_addons_selling_price: string;
  with_addons_net_profit: string;
  with_addons_margin_percent: string;
  accessories_count: number;
  accessories_breakdown: PimCostingAccessoryLine[];
}

export interface PimVariant {
  id: number;
  sku: string;
  barcode: string | null;
  price: string;
  cost_price: string | null;
  wholesale_price?: string | null;
  quantity_on_hand: number;
  reorder_level: number;
  is_active: boolean;
  is_published: boolean;
  child_pim_id: number | null;
  operational_product_id: number | null;
  attribute_values: PimVariantAttributeValue[];
  is_low_stock: boolean;
  variant_label: string;
  variant_name?: string | null;
  product_name?: string;
  image?: string | null;
  video?: string | null;
  brand?: string;
  description?: string;
  warranty_enabled?: boolean | null;
  warranty_months_manufacturing?: number | null;
  warranty_months_structural?: number | null;
  warranty_months_extended_max?: number | null;
  extended_warranty_cost_percentage?: string | number | null;
  effective_brand?: string;
  effective_warranty_enabled?: boolean;
  effective_warranty_months_manufacturing?: number;
  effective_warranty_months_structural?: number;
  effective_warranty_months_extended_max?: number;
  effective_extended_warranty_cost_percentage?: string | number;
  costing_summary?: PimCostingSummary;
}

export interface PimProduct {
  id: number;
  code: string;
  brand?: string;
  name: string;
  full_name?: string;
  description: string;
  category: number;
  category_name: string;
  category_product_type?: string | null;
  subcategory: number | null;
  costing_summary?: PimCostingSummary;
  subcategory_name: string | null;
  image?: string | null;
  image_url?: string | null;
  variant_id?: number | null;
  media_items?: PimProductListMediaItem[];
  base_price: string;
  cost_price: string | null;
  wholesale_price?: string | null;
  rent_monthly_yield_percent?: string | null;
  lease_monthly_yield_percent?: string | null;
  is_active: boolean;
  is_published: boolean;
  product_type?: "FINISHED_GOOD" | "RAW_MATERIAL" | "ACCESSORY" | "SERVICE";
  locked_attributes?: number[];
  /** "View in your room" AR size in cm; height null = footprint only. Variants inherit the base's. */
  ar_width_cm?: string | null;
  ar_depth_cm?: string | null;
  ar_height_cm?: string | null;
  variant_count?: number;
  /** Set when this PIM product is a variant SKU under a base product */
  parent_id?: number | null;
  parent_code?: string | null;
  parent_name?: string | null;
  parent_is_published?: boolean | null;
  /** Number of child variant-SKU PIM products under this base product */
  child_count?: number;
  /** Live physical stock quantity */
  current_stock_qty?: number;
  service_catalog_summary?: {
    id: number;
    code: string;
    service_type: string;
    fulfillment_mode: "IN_HOUSE_STAFF" | "THIRD_PARTY";
    third_party_provider_name?: string;
    third_party_provider_phone?: string;
    estimated_labour_cost: string;
    estimated_material_cost: string;
    estimated_other_cost: string;
    total_estimated_cost: string;
    materials_count: number;
    staff_count: number;
    staff_names?: string[];
  } | null;
  attributes?: PimProductAttribute[];
  variants?: PimVariant[];
  /** Base product's ProductAttribute values (only set when this is a variant PimProduct) */
  inherited_attribute_values?: PimProductAttribute[];
  /** VariantAttributeValues from ProductVariant matching this PimProduct's SKU code */
  variant_attribute_values?: PimVariantAttributeValue[];
  created_at?: string;
  updated_at?: string;
  warranty_enabled?: boolean;
  warranty_months_manufacturing?: number;
  warranty_months_structural?: number;
  warranty_months_extended_max?: number;
  extended_warranty_cost_percentage?: string | number;
}

export interface PimProductCreatePayload {
  code: string;
  name: string;
  description?: string;
  category: number;
  subcategory?: number | null;
  parent?: number | null;
  image?: string | null;
  base_price: string;
  cost_price?: string;
  wholesale_price?: string | null;
  rent_monthly_yield_percent?: string | null;
  lease_monthly_yield_percent?: string | null;
  is_active?: boolean;
  is_published?: boolean;
  product_type?: "FINISHED_GOOD" | "RAW_MATERIAL" | "ACCESSORY" | "SERVICE";
  locked_attributes?: number[];
  remove_attributes?: number[];
  ar_width_cm?: string | null;
  ar_depth_cm?: string | null;
  ar_height_cm?: string | null;
  brand?: string;
  warranty_enabled?: boolean;
  warranty_months_manufacturing?: number;
  warranty_months_structural?: number;
  warranty_months_extended_max?: number;
  extended_warranty_cost_percentage?: string | number;
  attributes?: {
    attribute: number;
    value_text?: string;
    value_number?: number | null;
    value_boolean?: boolean | null;
    value_date?: string | null;
  }[];
}

export interface PimListResponse<T> {
  results?: T[];
  count?: number;
}

export interface RegisterStatusItem {
  id: number;
  product_code: string;
  name: string;
  category: string;
  subcategory: string;
  base_price: string;
  is_active: boolean;
  item_type: string;
  stock_type: string;
  pim_product_id: number | null;
  pim_synced: boolean;
}

export interface RegisterStatusResponse {
  total_register: number;
  total_pim: number;
  synced_count: number;
  not_synced_count: number;
  count: number;
  results: RegisterStatusItem[];
}

export interface SyncResult {
  created: number;
  updated: number;
  skipped: number;
  errors: { code: string; error: string }[];
  total_processed: number;
}

export interface VariantAuditEntry {
  id: number;
  action_type: string;
  model_name: string;
  object_id: string | number | null;
  performed_by: number | null;
  performed_by_username: string | null;
  metadata: {
    event?: string;
    sku?: string;
    variant_id?: number;
    product_id?: number;
    product_code?: string;
    changes?: Record<string, { old: unknown; new: unknown }>;
    snapshot?: Record<string, unknown>;
    [key: string]: unknown;
  } | null;
  created_at: string;
}

export interface PriceListQuoteRequest {
  product_ids: number[];
  include_variants?: boolean;
  schemes?: string[];
  rent_tenures?: number[];
  lease_tenures?: number[];
  sfemi_tenures?: number[];
  deposit_percent?: number | null;
  customer_name?: string;
  customer_phone?: string;
  public_origin?: string;
  category_id?: number | null;
  exclude_unpriced?: boolean;
  in_stock_only?: boolean;
}

export interface PriceListQuoteRentTenure {
  tenure_months: number;
  monthly_amount: string;
  deposit_percent: string;
  deposit_amount: string;
  upfront_amount: string;
  total_rent: string;
}

export interface PriceListQuoteLeaseTenure {
  tenure_months: number;
  monthly_amount: string;
  deposit_percent: string;
  deposit_amount: string;
  upfront_amount: string;
  total_lease: string;
}

export interface PriceListQuoteSfemiTenure {
  tenure_months: number;
  monthly_amount: string;
  total_contract_amount: string;
  is_special_promotion: boolean;
  plan_label: string;
  promotional_benefit: string;
}

export interface PriceListQuoteItem {
  id: number;
  is_child: boolean;
  parent_id: number | null;
  parent_code: string | null;
  parent_name: string | null;
  code: string;
  sku: string;
  name: string;
  full_name: string;
  category: string;
  category_id?: number | null;
  category_name?: string;
  subcategory_id?: number | null;
  subcategory_name?: string;
  brand: string;
  base_price: string;
  has_price?: boolean;
  current_stock_qty: number;
  specs: string[];
  public_url: string;
  image_url?: string | null;
  quotes: {
    direct_sale: {
      available: boolean;
      price: string;
      label: string;
      description: string;
    };
    rent: {
      available: boolean;
      annual_yield_percent: string;
      deposit_percent: string;
      deposit_amount: string;
      tenures: Record<string, PriceListQuoteRentTenure>;
    };
    lease: {
      available: boolean;
      annual_yield_percent: string;
      deposit_percent: string;
      deposit_amount: string;
      tenures: Record<string, PriceListQuoteLeaseTenure>;
    };
    sfemi: {
      available: boolean;
      tenures: Record<string, PriceListQuoteSfemiTenure>;
      promotional_terms: string;
    };
  };
}

export interface PriceListQuoteResponse {
  customer_name: string;
  customer_phone: string;
  business_name?: string;
  business_phone?: string;
  business_address?: string;
  business_email?: string;
  business_logo_url?: string;
  requested_schemes: string[];
  rent_tenures: number[];
  lease_tenures: number[];
  sfemi_tenures: number[];
  item_count: number;
  base_count: number;
  variant_count: number;
  items: PriceListQuoteItem[];
  whatsapp_message: string;
  whatsapp_summary_message?: string;
}


const BASE = "/api/v1/pim";

// DRF global pagination wraps lists in {count, results}. Unwrap safely.
export interface PimProductListMediaItem {
  id: number | null;
  kind: "IMAGE" | "VIDEO";
  scope: "ALL_VARIANTS" | "VARIANT";
  file_url: string;
  title: string;
  is_hero: boolean;
  display_order: number;
  variant: number | null;
  variant_sku: string | null;
  source: "media_item" | "product_image" | "variant_image" | "variant_video" | "product_asset";
  is_own: boolean;
  inherited: boolean;
}

export interface PimMediaItem {
  id: number;
  product: number;
  variant: number | null;
  variant_sku: string | null;
  kind: "IMAGE" | "VIDEO" | "MODEL_3D";
  scope: "ALL_VARIANTS" | "VARIANT";
  file: string;
  file_url: string | null;
  /** MODEL_3D only: optional hand-made .usdz for iPhone Quick Look. */
  ios_file: string | null;
  ios_file_url: string | null;
  title: string;
  is_hero: boolean;
  display_order: number;
  created_at: string;
}

export interface PimTreeSummary {
  blueprints: number;
  variant_skus: number;
  published: number;
  draft: number;
}

export interface PimArSizeSuggestion {
  width_cm: number;
  depth_cm: number;
  height_cm: number | null;
  /** The attribute values the size was read from, e.g. "Size: King (6x7)". */
  source: string;
}

export interface PimArCoverage {
  total: number;
  with_model: number;
  size_preview_only: number;
  not_ready: number;
  missing: { id: number; code: string; name: string; is_published: boolean }[];
}

type PaginatedOrArray<T> ={ results?: T[]; count?: number } | T[];
function unwrap<T>(raw: PaginatedOrArray<T>): T[] {
  if (Array.isArray(raw)) return raw;
  return raw.results ?? [];
}

export const pimService = {
  // Categories
  getCategories: (params?: { product_type?: string; strict?: boolean }): Promise<PimCategory[]> => {
    const sp = new URLSearchParams({ page_size: "200" });
    if (params?.product_type) sp.set("product_type", params.product_type);
    if (params?.strict) sp.set("strict", "1");
    return request<PaginatedOrArray<PimCategory>>(`${BASE}/categories/?${sp.toString()}`).then(unwrap);
  },

  getCategoryWithAttributes: (id: number): Promise<PimCategory> =>
    request<PimCategory>(`${BASE}/categories/${id}/with_attributes/`),

  // Subcategories
  getSubcategories: (
    categoryId?: number,
    params?: { product_type?: string; strict?: boolean }
  ): Promise<PimSubcategory[]> => {
    const sp = new URLSearchParams({ page_size: "200" });
    if (categoryId) sp.set("category", String(categoryId));
    if (params?.product_type) sp.set("product_type", params.product_type);
    if (params?.strict) sp.set("strict", "1");
    return request<PaginatedOrArray<PimSubcategory>>(`${BASE}/subcategories/?${sp.toString()}`).then(unwrap);
  },

  // Attributes
  getAttributes: (categoryId?: number, subcategoryId?: number): Promise<PimCategoryAttribute[]> => {
    const params = new URLSearchParams();
    params.set("page_size", "500");
    if (categoryId) params.set("category", String(categoryId));
    if (subcategoryId) {
      params.set("subcategory", String(subcategoryId));
    } else if (categoryId) {
      params.set("subcategory", "none");
    }
    return request<PaginatedOrArray<PimCategoryAttribute>>(`${BASE}/attributes/?${params}`).then(unwrap);
  },

  getAllAttributes: (): Promise<PimCategoryAttribute[]> => {
    return request<PaginatedOrArray<PimCategoryAttribute>>(`${BASE}/attributes/?page_size=1000`).then(unwrap);
  },

  patchAttribute: (attributeId: number, data: Partial<PimCategoryAttribute>): Promise<PimCategoryAttribute> =>
    request<PimCategoryAttribute>(`${BASE}/attributes/${attributeId}/`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  createAttribute: (data: {
    category: number;
    subcategory?: number | null;
    name: string;
    data_type: PimCategoryAttribute["data_type"];
    is_required?: boolean;
    is_variant_defining?: boolean;
    display_order?: number;
  }): Promise<PimCategoryAttribute> =>
    request<PimCategoryAttribute>(`${BASE}/attributes/`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  createAttributeOption: (attributeId: number, data: { value: string; display_name?: string; extra_cost?: number; display_order?: number }): Promise<PimAttributeOption> =>
    request<PimAttributeOption>(`${BASE}/attribute-options/`, {
      method: "POST",
      body: JSON.stringify({ attribute: attributeId, ...data }),
    }),

  // Products
  getProducts: (filters?: {
    category?: string | number;
    subcategory?: number;
    search?: string;
    is_published?: boolean;
    in_stock?: boolean;
    product_type?: string;
    page?: number;
    page_size?: number;
    /** Blueprints only (no variant SKUs); search then also matches their SKUs. */
    roots_only?: boolean;
    /** Only the variant SKUs of these blueprints. */
    parent?: number[];
  }): Promise<{ results: PimProduct[]; count: number }> => {
    const params = new URLSearchParams();
    params.set("page_size", filters?.page_size ? String(filters.page_size) : "50");
    if (filters?.page) params.set("page", String(filters.page));
    if (filters?.category) params.set("category", String(filters.category));
    if (filters?.subcategory) params.set("subcategory", String(filters.subcategory));
    if (filters?.search) params.set("search", filters.search);
    if (filters?.is_published !== undefined) params.set("is_published", String(filters.is_published));
    if (filters?.in_stock !== undefined) params.set("in_stock", String(filters.in_stock));
    if (filters?.product_type) params.set("type", filters.product_type);
    if (filters?.roots_only) params.set("roots_only", "true");
    if (filters?.parent?.length) params.set("parent", filters.parent.join(","));
    return request<PaginatedOrArray<PimProduct>>(`${BASE}/products/?${params}`).then((raw) => {
      if (Array.isArray(raw)) return { results: raw, count: raw.length };
      return { results: raw.results ?? [], count: raw.count ?? (raw.results?.length ?? 0) };
    });
  },

  /** Blueprint / variant-SKU counts for the PIM tree view under the same filters. */
  getTreeSummary: (filters?: { category?: string | number; search?: string; in_stock?: boolean; product_type?: string }): Promise<PimTreeSummary> => {
    const params = new URLSearchParams();
    if (filters?.category) params.set("category", String(filters.category));
    if (filters?.search) params.set("search", filters.search);
    if (filters?.in_stock !== undefined) params.set("in_stock", String(filters.in_stock));
    if (filters?.product_type) params.set("type", filters.product_type);
    return request<PimTreeSummary>(`${BASE}/products/tree_summary/?${params}`);
  },

  getProduct: (id: number): Promise<PimProduct> =>
    request<PimProduct>(`${BASE}/products/${id}/`),

  getProductWithAttributes: (id: number): Promise<PimProduct> =>
    request<PimProduct>(`${BASE}/products/${id}/with_attributes/`),

  createProduct: (data: PimProductCreatePayload): Promise<PimProduct> =>
    request<PimProduct>(`${BASE}/products/`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  updateProduct: (id: number, data: Partial<PimProductCreatePayload>): Promise<PimProduct> =>
    request<PimProduct>(`${BASE}/products/${id}/`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  deleteProduct: (id: number): Promise<void> =>
    request<void>(`${BASE}/products/${id}/`, { method: "DELETE" }),

  getProductVariants: (id: number): Promise<PimVariant[]> =>
    request<PaginatedOrArray<PimVariant>>(`${BASE}/products/${id}/variants/`).then(unwrap),

  createVariant: (
    productId: number,
    data: {
      sku: string;
      barcode?: string;
      price: string;
      cost_price?: string;
      wholesale_price?: string | null;
      brand?: string;
      quantity_on_hand?: number;
      reorder_level?: number;
      attribute_values?: {
        attribute: number;
        value_text?: string;
        value_number?: number | null;
        value_boolean?: boolean | null;
      }[];
    }
  ): Promise<PimVariant> =>
    request<PimVariant>(`${BASE}/products/${productId}/create_variant/`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // Variants
  updateStock: (variantId: number, qty: number, reorderLevel?: number): Promise<PimVariant> =>
    request<PimVariant>(`${BASE}/variants/${variantId}/update_stock/`, {
      method: "PATCH",
      body: JSON.stringify({
        quantity_on_hand: qty,
        ...(reorderLevel !== undefined ? { reorder_level: reorderLevel } : {}),
      }),
    }),

  updateVariantPricing: (variantId: number, price: string, costPrice?: string, wholesalePrice?: string | null): Promise<PimVariant> =>
    request<PimVariant>(`${BASE}/variants/${variantId}/update_pricing/`, {
      method: "PATCH",
      body: JSON.stringify({
        price,
        ...(costPrice ? { cost_price: costPrice } : {}),
        ...(wholesalePrice !== undefined ? { wholesale_price: wholesalePrice || null } : {}),
      }),
    }),

  updateVariantImage: (variantId: number, imageFile: File): Promise<PimVariant> => {
    const formData = new FormData();
    formData.append("image", imageFile);
    return request<PimVariant>(`${BASE}/variants/${variantId}/`, {
      method: "PATCH",
      body: formData,
    });
  },

  patchVariant: (
    variantId: number,
    data: Partial<Pick<PimVariant, "is_active" | "barcode" | "image" | "video">> & { image?: string | null; video?: string | null }
  ): Promise<PimVariant> =>
    request<PimVariant>(`${BASE}/variants/${variantId}/`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  updateVariantAttributes: (
    variantId: number,
    data: {
      attribute_values?: { attribute: number; value_text?: string; value_number?: number | null; value_boolean?: boolean | null }[];
      remove_attributes?: number[];
      variant_name?: string;
      sku?: string;
      price?: string;
      cost_price?: string;
      wholesale_price?: string | null;
      barcode?: string;
      reorder_level?: number;
      brand?: string;
      description?: string;
      warranty_enabled?: boolean | null;
      warranty_months_manufacturing?: number | null;
      warranty_months_structural?: number | null;
      warranty_months_extended_max?: number | null;
      extended_warranty_cost_percentage?: string | number | null;
    }
  ): Promise<PimVariant> =>
    request<PimVariant>(`${BASE}/variants/${variantId}/update_attributes/`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  deleteVariant: (variantId: number): Promise<void> =>
    request<void>(`${BASE}/variants/${variantId}/`, { method: "DELETE" }),

  copyVariantData: (
    targetVariantId: number,
    data: {
      source_variant_id?: number;
      source_sku?: string;
      copy_attributes?: boolean;
      copy_relations?: boolean;
      copy_pricing?: boolean;
      copy_brand?: boolean;
      copy_warranty?: boolean;
      overwrite_attributes?: boolean;
    }
  ): Promise<{
    message: string;
    copied_attributes_count: number;
    copied_relations_count: number;
    variant: PimVariant;
  }> =>
    request(`${BASE}/variants/${targetVariantId}/copy-from/`, {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // Workbench (variant generation / bulk ops — uses product CODE as lookup)
  getWorkbenchAttributes: (code: string): Promise<{
    category: string;
    subcategory: string | null;
    attributes: {
      id: number;
      name: string;
      slug: string;
      data_type: string;
      is_variant_defining: boolean;
      is_selected_for_variants?: boolean;
      option_count: number;
      options: { id: number; value: string; display_name: string; extra_cost?: string | number }[];
    }[];
  }> => request(`${BASE}/workbench/${encodeURIComponent(code)}/attributes/`),

  previewVariants: (
    code: string,
    pricingRules: Record<string, number>,
    attributeIds?: number[]
  ): Promise<{
    total_combinations: number;
    price_range: { min: number; max: number };
    sample_skus: { sku: string; price: number; attributes: Record<string, string> }[];
    total_samples: number;
  }> =>
    request(`${BASE}/workbench/${encodeURIComponent(code)}/preview_variants/`, {
      method: "POST",
      body: JSON.stringify({ pricing_rules: pricingRules, attribute_ids: attributeIds }),
    }),

  generateVariants: (
    code: string,
    pricingRules: Record<string, number>,
    clearExisting: boolean,
    attributeIds?: number[]
  ): Promise<{ created: number; skipped: number; total: number; errors: string[] }> =>
    request(`${BASE}/workbench/${encodeURIComponent(code)}/generate_variants/`, {
      method: "POST",
      body: JSON.stringify({ pricing_rules: pricingRules, clear_existing: clearExisting, attribute_ids: attributeIds }),
    }),

  getVariantSummary: (code: string): Promise<{
    total_variants: number;
    active_variants: number;
    price_range: { min: number; max: number };
    total_inventory: number;
    low_stock_count: number;
  }> => request(`${BASE}/workbench/${encodeURIComponent(code)}/variant_summary/`),

  bulkUpdateVariants: (
    code: string,
    updates: Record<string, Record<string, unknown>>
  ): Promise<{ updated: number; skipped: number; errors: string[] }> =>
    request(`${BASE}/workbench/${encodeURIComponent(code)}/bulk_update_variants/`, {
      method: "POST",
      body: JSON.stringify({ updates }),
    }),

  clearVariants: (code: string): Promise<{ deleted: number; message: string }> =>
    request(`${BASE}/workbench/${encodeURIComponent(code)}/clear_variants/`, {
      method: "DELETE",
    }),

  relinkParents: (): Promise<{ linked: number; message: string }> =>
    request(`${BASE}/products/relink_parents/`, { method: "POST" }),

  repairVariantCategories: (): Promise<{ repaired: string[]; count: number; message: string }> =>
    request(`${BASE}/products/repair_variant_categories/`, { method: "POST" }),

  adoptOrphanVariants: (productId: number): Promise<{ adopted: string[]; skipped: string[]; errors: {code: string; error: string}[]; message: string }> =>
    request(`${BASE}/products/${productId}/adopt_orphan_variants/`, { method: "POST" }),

  cleanStaleLocks: (productId: number): Promise<{ before: number[]; after: number[]; removed: number[]; message: string }> =>
    request(`${BASE}/products/${productId}/clean_stale_locks/`, { method: "POST" }),

  pushToVariants: (
    productId: number,
    options: {
      push_description?: boolean;
      push_name?: boolean;
      push_brand?: boolean;
      push_warranty?: boolean;
    }
  ): Promise<{ updated: number; total_variants: number }> =>
    request(`${BASE}/products/${productId}/push_to_variants/`, {
      method: "POST",
      body: JSON.stringify(options),
    }),

  autoBom: (productId: number): Promise<{
    created: boolean;
    bom_no: string;
    bom_id: number;
    lines: number;
    warnings: string[];
    variant_attrs: Record<string, string>;
  }> =>
    request(`${BASE}/products/${productId}/auto_bom/`, { method: "POST" }),

  getBomStatus: (productId: number): Promise<{
    product_code: string;
    inventory_item_id: number;
    boms: {
      id: number;
      bom_no: string;
      status: string;
      revision_no: number;
      is_default: boolean;
      lines: { product_code: string; name: string; qty: string; unit: string; wastage_pct: string; notes: string }[];
    }[];
    services: {
      service_code: string;
      service_name: string;
      service_type: string;
      charge_mode: string;
      price: string;
      is_default: boolean;
    }[];
    warning?: string;
  }> =>
    request(`${BASE}/products/${productId}/bom_status/`),

  publishBlueprint: (productId: number): Promise<{
    published: boolean;
    child_pim_published: number;
    variants_activated: number;
    total_variants: number;
  }> =>
    request(`${BASE}/products/${productId}/publish/`, { method: "POST" }),

  unpublishBlueprint: (productId: number): Promise<{
    published: boolean;
    child_pim_unpublished: number;
  }> =>
    request(`${BASE}/products/${productId}/unpublish/`, { method: "POST" }),

  bulkPublish: (payload: { product_ids: number[]; published: boolean }): Promise<{
    published: boolean;
    requested: number;
    matched: number;
    missing_ids: number[];
    affected_products: number;
    variants_activated: number;
  }> =>
    request(`${BASE}/products/bulk-publish/`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Cross-module sync
  getRegisterStatus: (params?: {
    search?: string;
    category?: string | number;
    synced?: "true" | "false";
    page?: number;
    page_size?: number;
  }): Promise<RegisterStatusResponse> => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.category) qs.set("category", String(params.category));
    if (params?.synced) qs.set("synced", params.synced);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.page_size) qs.set("page_size", String(params.page_size));
    return request<RegisterStatusResponse>(`${BASE}/products/register_status/?${qs}`);
  },

  syncFromRegister: (payload: { product_ids?: number[]; all?: boolean }): Promise<SyncResult> =>
    request<SyncResult>(`${BASE}/products/sync_from_register/`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Media gallery
  listMedia: (params: { product?: number; variant?: number; kind?: string }): Promise<PimMediaItem[]> => {
    const qs = new URLSearchParams();
    if (params.product) qs.set("product", String(params.product));
    if (params.variant) qs.set("variant", String(params.variant));
    if (params.kind) qs.set("kind", params.kind);
    return request<{ results: PimMediaItem[] } | PimMediaItem[]>(`${BASE}/media/?${qs}`).then((r) =>
      Array.isArray(r) ? r : (r as { results: PimMediaItem[] }).results ?? []
    );
  },

  uploadMedia: (formData: FormData): Promise<PimMediaItem> =>
    request<PimMediaItem>(`${BASE}/media/`, {
      method: "POST",
      body: formData,
    }),

  getArSizeSuggestion: (productId: number): Promise<{ suggestion: PimArSizeSuggestion | null }> =>
    request(`${BASE}/products/${productId}/ar_size_suggestion/`),

  fillArSizes: (): Promise<{ filled: number; products: (PimArSizeSuggestion & { id: number; code: string; name: string })[] }> =>
    request(`${BASE}/products/fill_ar_sizes/`, { method: "POST" }),

  getArCoverage: (): Promise<PimArCoverage> => request(`${BASE}/products/ar_coverage/`),

  attachIosModel: (id: number, usdz: File): Promise<PimMediaItem> => {
    const formData = new FormData();
    formData.append("ios_file", usdz);
    return request<PimMediaItem>(`${BASE}/media/${id}/`, { method: "PATCH", body: formData });
  },

  updateMedia: (id: number, data: Partial<Pick<PimMediaItem, "title" | "display_order" | "is_hero">>): Promise<PimMediaItem> =>
    request<PimMediaItem>(`${BASE}/media/${id}/`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  deleteMedia: (id: number): Promise<void> =>
    request<void>(`${BASE}/media/${id}/`, { method: "DELETE" }),

  setHeroMedia: (itemId: number): Promise<PimMediaItem> =>
    request<PimMediaItem>(`${BASE}/media/${itemId}/set_hero/`, { method: "POST" }),

  // --- Accessories Native to PIM ---
  async listAccessories(productId: number): Promise<any[]> {
    return request<any>(`${BASE}/products/${productId}/accessories/`);
  },

  async addAccessory(productId: number, relatedPimId: number): Promise<any> {
    return request<any>(`${BASE}/products/${productId}/accessories/`, {
      method: "POST",
      body: JSON.stringify({ related_pim_id: relatedPimId }),
    });
  },

  async removeAccessory(productId: number, accessoryId: number): Promise<void> {
    return request<any>(`${BASE}/products/${productId}/accessories/${accessoryId}/`, {
      method: "DELETE",
    });
  },

  // --- Variant Audit & Edit History ---
  getVariantTimeline: (variantIdOrSku: string | number): Promise<VariantAuditEntry[]> =>
    request<VariantAuditEntry[]>(`/api/v1/admin/audit-logs/timeline/ProductVariant/${encodeURIComponent(variantIdOrSku)}/`),

  // --- Product (Base & Child) Audit & Edit History ---
  getProductTimeline: (productIdOrCode: string | number, includeVariants = false): Promise<VariantAuditEntry[]> =>
    request<VariantAuditEntry[]>(
      `/api/v1/admin/audit-logs/timeline/PimProduct/${encodeURIComponent(productIdOrCode)}/${includeVariants ? "?include_variants=true" : ""}`
    ),

  // --- Price List Quote Engine (Direct Sale, Multi-Tenure Rent/Lease, SFEMI 15m Promotion) ---
  getPriceListQuote: (payload: PriceListQuoteRequest): Promise<PriceListQuoteResponse> =>
    request<PriceListQuoteResponse>(`${BASE}/products/price-list-quote/`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};
