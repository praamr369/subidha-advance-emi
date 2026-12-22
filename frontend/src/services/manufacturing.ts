import { apiFetch } from "@/lib/api";
import { openAuthenticatedBillFile } from "@/services/service-warranty";

type PaginatedResponse<T> = {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
};

type QueryValue = string | number | undefined | null;

function buildQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export type ManufacturingBomLine = {
  id?: number;
  inventory_item: number;
  inventory_item_sku?: string | null;
  inventory_item_product_name?: string | null;
  quantity_per_unit: string;
  wastage_percent?: string;
  sort_order?: number;
  notes?: string;
};

export type ManufacturingBomServiceLine = {
  id?: number;
  service: number;
  service_code?: string | null;
  service_name?: string | null;
  default_employee?: number | null;
  default_employee_name?: string | null;
  default_employee_code?: string | null;
  quantity: string;
  sort_order?: number;
  notes?: string;
};

export type ManufacturingBom = {
  id: number;
  bom_no: string;
  finished_good_inventory_item: number;
  finished_good_sku?: string | null;
  finished_good_product_name?: string | null;
  revision_no: number;
  status: "DRAFT" | "ACTIVE" | "INACTIVE";
  is_default: boolean;
  effective_from?: string | null;
  effective_to?: string | null;
  notes?: string;
  activated_at?: string | null;
  activated_by_username?: string | null;
  lines: ManufacturingBomLine[];
  service_lines?: ManufacturingBomServiceLine[];
};

export type ProductionMaterialIssueLine = {
  id: number;
  bom_line?: number | null;
  inventory_item: number;
  inventory_item_sku?: string | null;
  inventory_item_product_name?: string | null;
  issued_to_employee?: number | null;
  issued_to_employee_name?: string | null;
  unit_of_measure?: string;
  work_part?: string;
  entry_kind: "ISSUE" | "RETURN";
  description: string;
  planned_quantity: string;
  quantity: string;
  unit_cost_snapshot?: string | null;
  line_total_cost: string;
  notes?: string;
  is_posted: boolean;
  posted_at?: string | null;
  posted_by_username?: string | null;
  posted_journal_entry?: number | null;
};

export type ProductionReceiptLine = {
  id: number;
  inventory_item: number;
  inventory_item_sku?: string | null;
  inventory_item_product_name?: string | null;
  description: string;
  quantity: string;
  unit_cost_snapshot?: string | null;
  line_total_cost: string;
  notes?: string;
  is_posted: boolean;
  posted_at?: string | null;
  posted_by_username?: string | null;
  posted_journal_entry?: number | null;
};

export type ProductionScrapLine = {
  id: number;
  inventory_item?: number | null;
  inventory_item_sku?: string | null;
  inventory_item_product_name?: string | null;
  description: string;
  quantity: string;
  unit_cost_snapshot?: string | null;
  line_total_cost: string;
  reason: string;
  notes?: string;
  is_posted: boolean;
  posted_at?: string | null;
  posted_by_username?: string | null;
  posted_journal_entry?: number | null;
};

export type ProductionLaborLine = {
  id: number;
  employee?: number | null;
  employee_name?: string | null;
  employee_code?: string | null;
  service?: number | null;
  service_name?: string | null;
  service_code?: string | null;
  activity_name: string;
  work_part?: string;
  wage_type?: "PIECE_RATE" | "HOURLY" | "FIXED";
  rate_per_unit?: string;
  hours_worked: string;
  piece_count: string;
  wage_amount: string;
  work_started_date?: string | null;
  work_completed_date?: string | null;
  days_taken?: number | null;
  is_paid?: boolean;
  payment_date?: string | null;
  payment_mode?: string;
  finance_account?: number | null;
  finance_account_name?: string | null;
  reference_no?: string;
  advance_adjusted_amount?: string;
  net_paid_amount?: string;
  salary_sheet?: number | null;
  paid_at?: string | null;
  is_posted: boolean;
  posted_at?: string | null;
  posted_by_username?: string | null;
};

export type ProductionJob = {
  id: number;
  job_no: string;
  job_date: string;
  status: "DRAFT" | "RELEASED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
  job_type: "MANUFACTURING" | "FINISHING";
  job_type_display?: string;
  finishing_category?: "POLISH" | "INSTALLATION" | "WOODWORK" | "UPHOLSTERY" | "PAINTING" | "OTHER" | null;
  finishing_category_display?: string | null;
  bom?: number | null;
  bom_no?: string | null;
  finished_good_inventory_item: number;
  finished_good_sku?: string | null;
  finished_good_product_name?: string | null;
  stock_location?: number | null;
  stock_location_code?: string | null;
  stock_location_name?: string | null;
  planned_output_qty: string;
  completed_output_qty: string;
  execution_mode?: "IN_HOUSE" | "VENDOR_OUTSOURCE";
  execution_mode_display?: string;
  vendor?: number | null;
  vendor_name?: string | null;
  vendor_challan_no?: string;
  vendor_bill_amount?: string;
  vendor_transport_cost?: string;
  vendor_purchase_bill?: number | null;
  vendor_purchase_bill_no?: string | null;
  total_issued_cost: string;
  total_received_cost: string;
  total_scrap_cost: string;
  labor_cost?: string;
  overhead_cost?: string;
  total_production_cost?: string;
  finished_goods_unit_cost?: string;
  completion_days?: number | null;
  wip_cost: string;
  costing_status: "PENDING" | "READY" | "DEFERRED";
  accounting_status: "NOT_REQUIRED" | "PENDING" | "POSTED" | "DEFERRED";
  notes?: string;
  posting_notes?: string;
  created_by_username?: string | null;
  released_by_username?: string | null;
  released_at?: string | null;
  started_at?: string | null;
  completed_by_username?: string | null;
  completed_at?: string | null;
  cancelled_by_username?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string;
  material_issue_lines: ProductionMaterialIssueLine[];
  receipt_lines: ProductionReceiptLine[];
  scrap_lines: ProductionScrapLine[];
  labor_lines: ProductionLaborLine[];
};

export type ManufacturingOverview = {
  summary: {
    bom_count: number;
    active_bom_count: number;
    job_count: number;
    released_count: number;
    in_progress_count: number;
    completed_count: number;
    deferred_count: number;
  };
  recent_jobs: Array<{
    id: number;
    job_no: string;
    status: string;
    finished_good_inventory_item_id: number;
    finished_good_sku?: string | null;
    finished_good_product_name?: string | null;
    planned_output_qty: string;
    completed_output_qty: string;
    wip_cost: string;
    accounting_status: string;
    costing_status: string;
  }>;
  recent_boms: Array<{
    id: number;
    bom_no: string;
    status: string;
    revision_no: number;
    is_default: boolean;
    finished_good_inventory_item_id: number;
    finished_good_sku?: string | null;
    finished_good_product_name?: string | null;
    line_count: number;
  }>;
};

export type ManufacturingBomPayload = {
  finished_good_inventory_item: number;
  revision_no: number;
  is_default?: boolean;
  effective_from?: string | null;
  effective_to?: string | null;
  notes?: string;
  lines: Array<{
    inventory_item: number;
    quantity_per_unit: string;
    wastage_percent?: string;
    sort_order?: number;
    notes?: string;
  }>;
  service_lines?: Array<{
    service: number;
    quantity: string;
    sort_order?: number;
    notes?: string;
  }>;
};

export type ProductionJobPayload = {
  job_date?: string;
  job_type?: "MANUFACTURING" | "FINISHING";
  execution_mode?: "IN_HOUSE" | "VENDOR_OUTSOURCE";
  vendor?: number | null;
  vendor_challan_no?: string;
  vendor_bill_amount?: string;
  vendor_transport_cost?: string;
  vendor_purchase_bill?: number | null;
  overhead_cost?: string;
  finishing_category?: string | null;
  bom?: number | null;
  finished_good_inventory_item: number;
  stock_location?: number | null;
  planned_output_qty: string;
  notes?: string;
  material_issue_lines?: Array<{
    bom_line?: number | null;
    inventory_item: number;
    entry_kind?: "ISSUE" | "RETURN";
    description?: string;
    planned_quantity?: string;
    quantity: string;
    unit_cost_snapshot?: string;
    line_total_cost?: string;
    notes?: string;
  }>;
  labor_lines?: Array<{
    employee?: number | null;
    service?: number | null;
    activity_name: string;
    hours_worked?: string | null;
    piece_count?: number | null;
    wage_amount: string;
    work_started_date?: string | null;
    work_completed_date?: string | null;
  }>;
};

export function getManufacturingOverview() {
  return apiFetch<ManufacturingOverview>("/manufacturing/overview/");
}

export function listManufacturingBoms(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<ManufacturingBom>>(`/manufacturing/boms/${buildQuery(params)}`);
}

export function createManufacturingBom(payload: ManufacturingBomPayload) {
  return apiFetch<ManufacturingBom>("/manufacturing/boms/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateManufacturingBom(id: number | string, payload: Partial<ManufacturingBomPayload>) {
  return apiFetch<ManufacturingBom>(`/manufacturing/boms/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function activateManufacturingBom(id: number | string) {
  return apiFetch<{ updated: boolean; bom: ManufacturingBom }>(`/manufacturing/boms/${id}/activate/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function deactivateManufacturingBom(id: number | string) {
  return apiFetch<{ updated: boolean; bom: ManufacturingBom }>(`/manufacturing/boms/${id}/deactivate/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function deleteManufacturingBom(id: number | string) {
  return apiFetch<void>(`/manufacturing/boms/${id}/`, { method: "DELETE" });
}

export function listProductionJobs(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<ProductionJob>>(`/manufacturing/jobs/${buildQuery(params)}`);
}

export function getProductionJob(id: number | string) {
  return apiFetch<ProductionJob>(`/manufacturing/jobs/${id}/`);
}

export function createProductionJob(payload: ProductionJobPayload) {
  return apiFetch<ProductionJob>("/manufacturing/jobs/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateProductionJob(id: number | string, payload: Partial<ProductionJobPayload>) {
  return apiFetch<ProductionJob>(`/manufacturing/jobs/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function releaseProductionJob(id: number | string) {
  return apiFetch<{ updated: boolean; job: ProductionJob }>(`/manufacturing/jobs/${id}/release/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function postProductionMaterials(
  id: number | string,
  payload: {
    movement_date?: string;
    lines?: Array<{
      bom_line?: number | null;
      inventory_item: number;
      entry_kind?: "ISSUE" | "RETURN";
      description?: string;
      planned_quantity?: string;
      quantity: string;
      unit_cost_snapshot?: string;
      line_total_cost?: string;
      unit_of_measure?: string;
      work_part?: string;
      issued_to_employee?: number | null;
      notes?: string;
    }>;
  }
) {
  return apiFetch<{ updated: boolean; job: ProductionJob }>(`/manufacturing/jobs/${id}/post-materials/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function postProductionOutput(
  id: number | string,
  payload: {
    output_date?: string;
    receipt_lines?: Array<{
      inventory_item?: number | null;
      description?: string;
      quantity: string;
      unit_cost_snapshot?: string;
      line_total_cost?: string;
      unit_of_measure?: string;
      work_part?: string;
      issued_to_employee?: number | null;
      notes?: string;
    }>;
    scrap_lines?: Array<{
      inventory_item?: number | null;
      description?: string;
      quantity: string;
      unit_cost_snapshot?: string;
      line_total_cost?: string;
      reason?: string;
      notes?: string;
    }>;
  }
) {
  return apiFetch<{ updated: boolean; job: ProductionJob }>(`/manufacturing/jobs/${id}/post-output/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function completeProductionJob(id: number | string) {
  return apiFetch<{ updated: boolean; job: ProductionJob }>(`/manufacturing/jobs/${id}/complete/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function cancelProductionJob(id: number | string, reason: string) {
  return apiFetch<{ updated: boolean; job: ProductionJob }>(`/manufacturing/jobs/${id}/cancel/`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export function postProductionLabor(
  id: number | string,
  payload: {
    labor_lines?: Array<{
      id?: number;
      employee: number;
      activity_name: string;
      hours_worked: string | null;
      piece_count: string | null;
      wage_amount: string;
      work_started_date?: string | null;
      work_completed_date?: string | null;
    }>;
  } = {}
) {
  return apiFetch<{ updated: boolean; job: ProductionJob }>(`/manufacturing/jobs/${id}/post-labor/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateProductionJobCosting(
  id: number | string,
  payload: {
    execution_mode?: "IN_HOUSE" | "VENDOR_OUTSOURCE";
    vendor?: number | null;
    vendor_challan_no?: string;
    vendor_bill_amount?: string;
    vendor_transport_cost?: string;
    vendor_purchase_bill?: number | null;
    overhead_cost?: string;
    notes?: string;
  }
) {
  return apiFetch<{ updated: boolean; job: ProductionJob }>(
    `/manufacturing/jobs/${id}/update-costing/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export type ProductionJobCostSheet = {
  job_id: number;
  job_no: string;
  execution_mode: "IN_HOUSE" | "VENDOR_OUTSOURCE";
  stock_neutral_finishing?: boolean;
  vendor_name: string | null;
  vendor_challan_no: string;
  vendor_purchase_bill_no: string | null;
  output_basis_qty: string;
  completion_days: number | null;
  totals: {
    raw_material_cost: string;
    labor_cost: string;
    overhead_cost: string;
    vendor_bill_amount: string;
    vendor_transport_cost: string;
    total_production_cost: string;
    cost_per_finished_unit: string;
  };
  labor_summary?: {
    total_labor_cost: string;
    paid_total: string;
    unpaid_total: string;
    advance_adjusted_total: string;
    by_worker: Array<{
      key: string;
      name: string;
      employee_id: number | null;
      total_wage: string;
      paid_wage: string;
      unpaid_wage: string;
      advance_adjusted: string;
      advance_outstanding: string;
    }>;
  };
  materials: Array<{
    inventory_item_id: number;
    sku: string;
    name: string;
    unit_of_measure: string;
    planned_qty: string;
    issued_qty: string;
    returned_qty: string;
    net_used_qty: string;
    variance_qty: string;
    status: "EXCESS" | "SAVED" | "EXACT";
    actual_cost: string;
    actual_per_unit: string;
    live_stock_remaining?: string | null;
  }>;
};

export function payProductionLaborLine(
  jobId: number | string,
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
  return apiFetch<{ updated: boolean; job: ProductionJob }>(
    `/manufacturing/jobs/${jobId}/labor/${laborLineId}/pay/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function openProductionDocumentPdf(
  jobId: number | string,
  docType: "CHALLAN" | "COST_SHEET"
) {
  return openAuthenticatedBillFile(
    `/manufacturing/jobs/${jobId}/document/?doc_type=${docType}`,
    `${docType.toLowerCase()}-job-${jobId}.pdf`
  );
}

export function getProductionJobCostSheet(id: number | string) {
  return apiFetch<ProductionJobCostSheet>(`/manufacturing/jobs/${id}/cost-sheet/`);
}

export function createBomRevisionFromJob(
  id: number | string,
  payload: { activate?: boolean; set_default?: boolean; notes?: string } = {}
) {
  return apiFetch<{ created: boolean; bom: ManufacturingBom }>(
    `/manufacturing/jobs/${id}/create-bom-revision/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}
