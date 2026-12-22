import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import { openAuthenticatedBillFile } from "@/services/service-warranty";

export type MaintenanceSourceType = "FINISHED_GOOD" | "RENTAL_ASSET" | "SOLD_GOOD";
export type MaintenanceLocationMode = "OWN_WAREHOUSE" | "VENDOR_WAREHOUSE";
export type MaintenanceOrderStatus =
  | "DRAFT"
  | "DISPATCHED"
  | "IN_MAINTENANCE"
  | "COMPLETED_RETURNED"
  | "SCRAPPED"
  | "CANCELLED";

export type MaintenanceMaterialEntryKind = "ISSUE" | "RETURN";
export type MaintenanceWorkStage =
  | "FITTING_WOODWORK"
  | "POLISH"
  | "UPHOLSTERY"
  | "PACKING"
  | "OTHER";
export type MaintenanceWageType = "PIECE_RATE" | "HOURLY" | "FIXED";

export type MaintenanceMaterialLine = {
  id?: number;
  entry_kind?: MaintenanceMaterialEntryKind;
  entry_kind_label?: string;
  stage?: MaintenanceWorkStage;
  stage_label?: string;
  issued_to_employee_id?: number | null;
  issued_to_employee_name?: string | null;
  inventory_item_id?: number | null;
  inventory_sku?: string | null;
  material_name: string;
  unit_of_measure: string;
  quantity: string;
  unit_cost: string;
  total_cost?: string;
  is_billable_to_customer?: boolean;
  customer_charge_amount?: string;
  stock_location_id?: number | null;
  stock_location_name?: string | null;
  stock_deducted?: boolean;
  stock_ledger_id?: number | null;
  issued_at?: string | null;
  notes?: string;
};

export type MaintenanceMaterialSummaryRow = {
  key: string;
  inventory_item_id: number | null;
  material_name: string;
  unit_of_measure: string;
  stage: MaintenanceWorkStage;
  stage_label: string;
  issued_qty: string;
  returned_qty: string;
  net_used_qty: string;
  net_cost: string;
  live_stock_remaining: string | null;
};

export type MaintenanceLaborLine = {
  id?: number;
  stage: MaintenanceWorkStage;
  stage_label?: string;
  employee_id?: number | null;
  employee_name?: string | null;
  technician_id?: number | null;
  technician_name?: string | null;
  service_id?: number | null;
  service_name?: string | null;
  work_part?: string;
  activity_name: string;
  wage_type: MaintenanceWageType;
  wage_type_label?: string;
  piece_count: string;
  rate_per_unit: string;
  wage_amount: string;
  work_started_date?: string | null;
  work_completed_date?: string | null;
  days_taken?: number | null;
  is_paid?: boolean;
  payment_date?: string | null;
  payment_mode?: string;
  finance_account_id?: number | null;
  finance_account_name?: string | null;
  reference_no?: string;
  advance_adjusted_amount?: string;
  net_paid_amount?: string;
  salary_sheet_id?: number | null;
  paid_at?: string | null;
  notes?: string;
};

export type MaintenanceLaborSummary = {
  total_labor_cost: string;
  paid_total?: string;
  unpaid_total?: string;
  advance_adjusted_total?: string;
  by_worker: Array<{
    key: string;
    name: string;
    employee_id: number | null;
    technician_id: number | null;
    total_pieces: string;
    total_wage: string;
    paid_wage?: string;
    unpaid_wage: string;
    advance_adjusted?: string;
    advance_outstanding?: string;
  }>;
  by_stage: Record<string, string>;
};

export type MaintenanceOrderEvent = {
  id: number;
  event_type: string;
  note: string;
  actor_name?: string | null;
  created_at?: string | null;
};

export type MaintenanceOrder = {
  id: number;
  order_no: string;
  branch_id?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  source_type: MaintenanceSourceType;
  source_type_label: string;
  location_mode: MaintenanceLocationMode;
  location_mode_label: string;
  status: MaintenanceOrderStatus;
  status_label: string;
  inventory_item_id: number | null;
  product_id: number | null;
  product_name: string;
  sku: string;
  quantity: string;
  rental_asset_id: number | null;
  rental_asset_code: string | null;
  subscription_id: number | null;
  direct_sale_id: number | null;
  billing_invoice_id: number | null;
  customer_id: number | null;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  service_request_id: number | null;
  service_catalog_item_id: number | null;
  source_location_id: number | null;
  source_location_name: string | null;
  maintenance_location_id: number | null;
  maintenance_location_name: string | null;
  return_location_id: number | null;
  return_location_name: string | null;
  vendor_id: number | null;
  vendor_name: string;
  vendor_phone: string;
  assigned_technician_id: number | null;
  assigned_technician_name: string | null;
  assigned_employee_id: number | null;
  assigned_employee_name: string | null;
  stock_dispatched: boolean;
  stock_returned: boolean;
  issue_title: string;
  issue_details: string;
  work_notes: string;
  transport_vehicle_details: string;
  dispatched_at: string | null;
  expected_return_date: string | null;
  completed_at: string | null;
  completion_days?: number | null;
  days_elapsed?: number | null;
  estimated_repair_cost: string;
  estimated_material_cost: string;
  estimated_transport_cost: string;
  estimated_total_cost: string;
  estimated_van_fare_charge: string;
  estimated_customer_charge: string;
  estimate_locked: boolean;
  estimate_variance_status: string;
  estimate_variance_status_label: string;
  estimate_variance_amount: string;
  estimate_variance_reason: string;
  outbound_transport_cost: string;
  return_transport_cost: string;
  total_transport_cost: string;
  workshop_labour_cost: string;
  vendor_repair_charge: string;
  raw_material_cost: string;
  other_expense_cost: string;
  total_maintenance_cost: string;
  is_customer_billable: boolean;
  customer_repair_charge: string;
  customer_van_fare: string;
  customer_material_charge: string;
  customer_tax_rate_percent: string;
  customer_tax_amount: string;
  total_customer_charge: string;
  net_margin_or_cost: string;
  customer_payment_status: string;
  customer_paid_amount: string;
  customer_payment_method: string;
  customer_finance_account_id: number | null;
  vendor_payment_status: string;
  vendor_paid_amount: string;
  cost_finance_account_id: number | null;
  ledger_posted: boolean;
  journal_entry_id: number | null;
  journal_entry_no: string | null;
  created_at: string | null;
  updated_at: string | null;
  material_lines?: MaintenanceMaterialLine[];
  material_summary?: MaintenanceMaterialSummaryRow[];
  labor_lines?: MaintenanceLaborLine[];
  labor_summary?: MaintenanceLaborSummary;
  events?: MaintenanceOrderEvent[];
};

export type MaintenanceOptions = {
  finished_goods: Array<{
    id: number;
    product_id: number;
    sku: string | null;
    stock_item_type?: string;
    unit_of_measure?: string;
    name: string;
    physical_qty: string;
    available_qty: string;
    unit_cost: string;
    default_stock_location_id: number | null;
    location_balances: Array<{ location_id: number; location_name: string; qty: string }>;
  }>;
  products: Array<{ id: number; name: string; product_code: string }>;
  rental_assets: Array<{
    id: number;
    asset_code: string;
    serial_no: string;
    product_id: number;
    product_name: string;
    status: string;
    current_location_id: number | null;
    current_location_name: string | null;
    purchase_cost: string;
  }>;
  raw_materials: Array<{
    id: number;
    sku: string | null;
    name: string;
    stock_item_type: string;
    unit_of_measure: string;
    unit_cost: string;
    current_stock: string;
    default_stock_location_id: number | null;
  }>;
  stock_locations: Array<{
    id: number;
    code: string;
    name: string;
    location_type: string;
    vendor_id: number | null;
    vendor_name: string | null;
  }>;
  vendors: Array<{
    id: number;
    vendor_code: string;
    name: string;
    phone: string;
    address: string;
  }>;
  technicians: Array<{
    id: number;
    name: string;
    phone: string;
    role_label: string;
    default_labour_rate: string;
  }>;
  employees: Array<{
    id: number;
    employee_code: string;
    name: string;
    phone: string;
    designation: string;
    department?: string;
    employment_status?: string;
    is_active?: boolean;
  }>;
  finance_accounts: Array<{ id: number; name: string; kind: string }>;
  service_catalog: Array<{
    id: number;
    code: string;
    name: string;
    standard_price: string;
    estimated_labour_cost: string;
    estimated_material_cost: string;
    tax_rate_percent: string;
  }>;
};

export type VendorStockReport = {
  kpis: {
    maintenance_locations_count: number;
    total_finished_goods_held_qty: string;
    total_finished_goods_held_value: string;
    active_rental_assets_in_repair: number;
    active_maintenance_orders: number;
    completed_orders: number;
    scrapped_orders: number;
    total_transport_cost: string;
    total_vendor_repair_charge: string;
    total_workshop_labour_cost: string;
    total_raw_material_cost: string;
    total_maintenance_cost: string;
    total_customer_van_fare: string;
    total_customer_charge: string;
  };
  location_summary: Array<{
    location_id: number;
    location_code: string;
    location_name: string;
    location_type: string;
    vendor_id: number | null;
    vendor_name: string | null;
    stock_qty_held: string;
    stock_value_held: string;
    active_orders_count: number;
    completed_orders_count: number;
    scrapped_orders_count: number;
    total_transport_cost: string;
    total_maintenance_cost: string;
  }>;
  vendor_stock_items: Array<{
    location_id: number;
    location_code: string;
    location_name: string;
    location_type: string;
    vendor_id: number | null;
    vendor_name: string | null;
    inventory_item_id: number;
    sku: string;
    product_name: string;
    unit_of_measure: string;
    qty_held: string;
    unit_cost: string;
    stock_value: string;
  }>;
  rental_assets_in_repair: Array<{
    id: number;
    asset_code: string;
    product_name: string;
    serial_no: string;
    location_id: number | null;
    location_name: string;
    purchase_cost: string;
  }>;
};

export function getMaintenanceOptions() {
  return apiFetch<MaintenanceOptions>(apiPaths.maintenance.options);
}

export function listMaintenanceOrders(params?: {
  source_type?: string;
  location_mode?: string;
  status?: string;
  q?: string;
}) {
  const sp = new URLSearchParams();
  if (params?.source_type && params.source_type !== "ALL") sp.set("source_type", params.source_type);
  if (params?.location_mode && params.location_mode !== "ALL") sp.set("location_mode", params.location_mode);
  if (params?.status && params.status !== "ALL") sp.set("status", params.status);
  if (params?.q) sp.set("q", params.q);
  const qs = sp.toString();
  return apiFetch<{
    count: number;
    summary: {
      total_orders: number;
      active_in_maintenance: number;
      completed_returned: number;
      scrapped: number;
      total_transport_cost: string;
      total_maintenance_cost: string;
      total_customer_charge: string;
      total_van_fare: string;
    };
    results: MaintenanceOrder[];
  }>(`${apiPaths.maintenance.orders}${qs ? `?${qs}` : ""}`);
}

export function createMaintenanceOrder(payload: Record<string, unknown>) {
  return apiFetch<MaintenanceOrder>(apiPaths.maintenance.orders, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function dispatchMaintenanceOrder(
  id: number | string,
  payload?: {
    expected_return_date?: string | null;
    transport_vehicle_details?: string;
    outbound_transport_cost?: string;
    source_location_id?: number | null;
    maintenance_location_id?: number | null;
  }
) {
  return apiFetch<MaintenanceOrder>(apiPaths.maintenance.dispatch(id), {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export function startInMaintenanceOrder(id: number | string, work_notes = "") {
  return apiFetch<MaintenanceOrder>(apiPaths.maintenance.start(id), {
    method: "POST",
    body: JSON.stringify({ work_notes }),
  });
}

export function updateMaintenanceCostsAndMaterials(
  id: number | string,
  payload: Record<string, unknown>
) {
  return apiFetch<MaintenanceOrder>(apiPaths.maintenance.costs(id), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function completeMaintenanceOrder(
  id: number | string,
  payload: {
    outcome: "RETURNED" | "SCRAPPED";
    return_location_id?: number | null;
    return_transport_cost?: string;
    work_notes?: string;
    deduct_material_stock?: boolean;
  }
) {
  return apiFetch<MaintenanceOrder>(apiPaths.maintenance.complete(id), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function cancelMaintenanceOrder(id: number | string, reason = "") {
  return apiFetch<MaintenanceOrder>(apiPaths.maintenance.cancel(id), {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export function settleMaintenanceOrderLedger(
  id: number | string,
  payload: {
    customer_paid_now?: string;
    customer_finance_account_id?: number | null;
    customer_payment_method?: string;
    vendor_paid_now?: string;
    cost_finance_account_id?: number | null;
    post_to_ledger?: boolean;
    deduct_material_stock?: boolean;
  }
) {
  return apiFetch<MaintenanceOrder>(apiPaths.maintenance.settleLedger(id), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getVendorMaintenanceStockReport(params?: {
  vendor_id?: number | string;
  location_id?: number | string;
}) {
  const sp = new URLSearchParams();
  if (params?.vendor_id) sp.set("vendor_id", String(params.vendor_id));
  if (params?.location_id) sp.set("location_id", String(params.location_id));
  const qs = sp.toString();
  return apiFetch<VendorStockReport>(
    `${apiPaths.maintenance.vendorStockReport}${qs ? `?${qs}` : ""}`
  );
}

export function openMaintenanceDocumentPdf(
  id: number | string,
  docType: "CHALLAN" | "ESTIMATE" | "INVOICE" | "COST_SHEET"
) {
  return openAuthenticatedBillFile(
    apiPaths.maintenance.document(id, docType),
    `${docType.toLowerCase()}-mnt-${id}.pdf`
  );
}

export function payMaintenanceLaborLine(
  orderId: number | string,
  laborLineId: number | string,
  payload: {
    finance_account_id?: number | null;
    payment_mode?: string;
    payment_date?: string;
    reference_no?: string;
    advance_adjust_amount?: string;
    work_completed_date?: string;
  }
) {
  return apiFetch<MaintenanceOrder>(
    `/admin/maintenance/orders/${orderId}/labor/${laborLineId}/pay/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}
