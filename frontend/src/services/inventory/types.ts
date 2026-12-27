// Shared Inventory TypeScript definitions

import { apiFetch } from "@/lib/api";
import type { StockLocationBreakdown } from "./stock-monitoring";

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

