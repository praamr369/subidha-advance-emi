import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import { getAccessToken } from "@/lib/auth/tokens";
import { API_BASE_URL } from "@/lib/constants";

export type ServiceWarrantyMode =
  | "WARRANTY_FREE"
  | "ADDON_AFTER_WARRANTY"
  | "OUT_OF_WARRANTY_PAID";

export type ServiceWarrantyCategory =
  | "WARRANTY_DEFECT"
  | "CARPENTER"
  | "POLISH"
  | "REPAIR"
  | "INSTALLATION"
  | "UPHOLSTERY"
  | "HARDWARE"
  | "MAINTENANCE"
  | "OTHER";

export type ServiceTechnicianRole =
  | "ENGINEER"
  | "TECHNICIAN"
  | "CARPENTER"
  | "POLISH_MAN"
  | "UPHOLSTERER"
  | "INSTALLER"
  | "ELECTRICIAN"
  | "OTHER";

export type ServiceTechnician = {
  id: number;
  name: string;
  phone: string;
  alternate_phone: string;
  role: ServiceTechnicianRole;
  role_label: string;
  engagement_type: "IN_HOUSE" | "CONTRACTOR" | "VENDOR_PARTNER";
  engagement_type_label: string;
  default_labour_rate: string;
  address: string;
  notes: string;
  is_active: boolean;
  created_at?: string | null;
};

export type ServiceWarrantyServiceLine = {
  id?: number;
  service_catalog_item_id?: number | null;
  service_name: string;
  service_type: string;
  quantity: string;
  unit_charge: string;
  line_total_charge?: string;
  technician_share?: string;
  notes?: string;
};

export type ServiceWarrantyMaterialLine = {
  id?: number;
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
  notes?: string;
};

export type ServiceWarrantyEvent = {
  id: number;
  event_type: string;
  note: string;
  actor_name?: string | null;
  created_at?: string | null;
};

export type ServiceWarrantyRequest = {
  id: number;
  request_no: string;
  service_mode: ServiceWarrantyMode;
  service_mode_label: string;
  status: string;
  status_label: string;
  service_category: ServiceWarrantyCategory;
  service_category_label: string;
  customer_id?: number | null;
  is_registered_customer?: boolean;
  customer_name?: string;
  customer_phone?: string;
  customer_address?: string;
  created_by_role?: string;
  product_id?: number | null;
  product_name: string;
  subscription_id?: number | null;
  subscription_number?: string | null;
  direct_sale_id?: number | null;
  direct_sale_no?: string | null;
  billing_invoice_id?: number | null;
  billing_invoice_no?: string | null;
  serial_number?: string;
  invoice_number_input?: string;
  purchase_date?: string | null;
  issue_title: string;
  issue_description: string;
  preferred_date?: string | null;
  scheduled_date?: string | null;
  completed_at?: string | null;
  resolution_notes?: string;
  has_warranty_bill: boolean;
  warranty_bill_name?: string;
  warranty_bill_uploaded_at?: string | null;
  warranty_verification_status: string;
  warranty_verification_status_label?: string;
  warranty_verified_at?: string | null;
  warranty_verification_notes?: string;
  technician_id?: number | null;
  assigned_person_name: string;
  assigned_person_phone: string;
  assigned_person_role: string;
  assigned_person_labour_details?: string;
  assigned_at?: string | null;
  is_free_warranty_service: boolean;
  total_service_charge: string;
  technician_labour_cost?: string;
  raw_material_cost?: string;
  other_expense_cost?: string;
  net_service_profit?: string;
  customer_payment_status: string;
  customer_paid_amount: string;
  customer_payment_method?: string;
  customer_finance_account_id?: number | null;
  customer_finance_account_name?: string | null;
  labour_payout_status?: string;
  labour_paid_amount?: string;
  labour_finance_account_id?: number | null;
  labour_finance_account_name?: string | null;
  ledger_posted?: boolean;
  ledger_posted_at?: string | null;
  journal_entry_id?: number | null;
  journal_entry_no?: string | null;
  service_case_id?: number | null;
  service_case_no?: string | null;
  service_lines?: ServiceWarrantyServiceLine[];
  material_lines?: ServiceWarrantyMaterialLine[];
  events?: ServiceWarrantyEvent[];
  created_at?: string | null;
  updated_at?: string | null;
};

export type ServiceCatalogEntry = {
  id: number;
  code: string;
  name: string;
  description?: string;
  category?: string;
  service_type: string;
  standard_price: string;
  tax_rate_percent: string;
};

export type ServiceWarrantyOptions = {
  service_catalog: ServiceCatalogEntry[];
  raw_materials: {
    id: number;
    sku: string | null;
    name: string;
    stock_item_type: string;
    unit_of_measure: string;
    unit_cost: string;
    current_stock: string;
    default_stock_location_id: number | null;
  }[];
  stock_locations: { id: number; code: string; name: string }[];
  finance_accounts: { id: number; name: string; kind: string }[];
  technicians: ServiceTechnician[];
  products: { id: number; name: string; product_code: string }[];
  roles: { value: string; label: string }[];
  categories: { value: string; label: string }[];
  modes: { value: string; label: string }[];
};

export type ServiceWarrantyListResponse = {
  count: number;
  summary: {
    total_requests: number;
    pending_verification: number;
    active_jobs: number;
    total_service_charge: string;
    total_labour_cost: string;
    total_material_cost: string;
    total_net_profit: string;
  };
  results: ServiceWarrantyRequest[];
};

export type ServiceWarrantyLedgerResponse = {
  count: number;
  totals: {
    total_revenue: string;
    total_collected: string;
    total_labour: string;
    total_labour_paid: string;
    total_materials: string;
    total_other: string;
    total_profit: string;
  };
  results: {
    id: number;
    request_no: string;
    created_at: string | null;
    customer_name: string;
    customer_phone: string;
    is_registered_customer: boolean;
    service_mode: string;
    is_free_warranty_service: boolean;
    status: string;
    assigned_person_name: string;
    assigned_person_role: string;
    assigned_person_phone: string;
    total_service_charge: string;
    customer_paid_amount: string;
    customer_payment_status: string;
    technician_labour_cost: string;
    labour_paid_amount: string;
    labour_payout_status: string;
    raw_material_cost: string;
    other_expense_cost: string;
    net_service_profit: string;
    ledger_posted: boolean;
    journal_entry_id: number | null;
    journal_entry_no: string | null;
  }[];
};

// ── Customer Service & Warranty APIs ─────────────────────────────────────────

export function listCustomerServiceCatalog() {
  return apiFetch<{ count: number; results: ServiceCatalogEntry[] }>(
    apiPaths.warranty.serviceCatalog
  );
}

export function listCustomerServiceRequests() {
  return apiFetch<{ count: number; results: ServiceWarrantyRequest[] }>(
    apiPaths.warranty.serviceRequests
  );
}

export function getCustomerServiceRequest(id: number | string) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.serviceRequestDetail(id));
}

export function createCustomerServiceRequest(formData: FormData) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.serviceRequests, {
    method: "POST",
    body: formData,
  });
}

export function uploadCustomerWarrantyBill(id: number | string, file: File) {
  const fd = new FormData();
  fd.append("warranty_bill_file", file);
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.serviceRequestUploadBill(id), {
    method: "POST",
    body: fd,
  });
}

export async function openAuthenticatedBillFile(path: string, filename = "warranty-bill") {
  const token = getAccessToken();
  const base = API_BASE_URL.replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const fullUrl =
    base.endsWith("/api/v1") && normalizedPath.startsWith("/api/v1")
      ? `${base}${normalizedPath.slice("/api/v1".length) || ""}`
      : `${base}${normalizedPath}`;
  const res = await fetch(fullUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: "no-store",
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => "");
    throw new Error(msg || "Could not download warranty bill.");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank", "noopener,noreferrer");
  if (!win) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ── Admin Service & Warranty APIs ────────────────────────────────────────────

export function getServiceWarrantyOptions() {
  return apiFetch<ServiceWarrantyOptions>(apiPaths.warranty.adminServiceWarrantyOptions);
}

export function listAdminServiceTechnicians(params?: { role?: string; active_only?: boolean; q?: string }) {
  const sp = new URLSearchParams();
  if (params?.role) sp.set("role", params.role);
  if (params?.active_only !== undefined) sp.set("active_only", String(params.active_only));
  if (params?.q) sp.set("q", params.q);
  const qs = sp.toString();
  return apiFetch<{ count: number; results: ServiceTechnician[] }>(
    `${apiPaths.warranty.adminTechnicians}${qs ? `?${qs}` : ""}`
  );
}

export function createAdminServiceTechnician(payload: {
  name: string;
  phone: string;
  alternate_phone?: string;
  role: string;
  engagement_type: string;
  default_labour_rate: string;
  address?: string;
  notes?: string;
}) {
  return apiFetch<ServiceTechnician>(apiPaths.warranty.adminTechnicians, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateAdminServiceTechnician(
  id: number,
  payload: Partial<{
    name: string;
    phone: string;
    alternate_phone: string;
    role: string;
    engagement_type: string;
    default_labour_rate: string;
    address: string;
    notes: string;
    is_active: boolean;
  }>
) {
  return apiFetch<ServiceTechnician>(apiPaths.warranty.adminTechnicianDetail(id), {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function listAdminServiceWarrantyRequests(params?: {
  q?: string;
  status?: string;
  service_mode?: string;
  warranty_verification_status?: string;
}) {
  const sp = new URLSearchParams();
  if (params?.q) sp.set("q", params.q);
  if (params?.status && params.status !== "ALL") sp.set("status", params.status);
  if (params?.service_mode && params.service_mode !== "ALL") sp.set("service_mode", params.service_mode);
  if (params?.warranty_verification_status && params.warranty_verification_status !== "ALL") {
    sp.set("warranty_verification_status", params.warranty_verification_status);
  }
  const qs = sp.toString();
  return apiFetch<ServiceWarrantyListResponse>(
    `${apiPaths.warranty.adminServiceWarrantyRequests}${qs ? `?${qs}` : ""}`
  );
}

export function createAdminServiceWarrantyRequest(payload: FormData) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.adminServiceWarrantyRequests, {
    method: "POST",
    body: payload,
  });
}

export function getAdminServiceWarrantyRequest(id: number | string) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.adminServiceWarrantyRequestDetail(id));
}

export function uploadAdminWarrantyBill(id: number | string, file: File) {
  const fd = new FormData();
  fd.append("warranty_bill_file", file);
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.adminServiceWarrantyUploadBill(id), {
    method: "POST",
    body: fd,
  });
}

export function verifyAdminWarrantyBill(
  id: number | string,
  payload: { decision: "APPROVE_FREE" | "REJECT_CONVERT_PAID" | "REJECT_CLOSE"; notes?: string }
) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.adminServiceWarrantyVerify(id), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function assignAdminServiceTechnician(
  id: number | string,
  payload: {
    technician_id?: number | null;
    assigned_person_name?: string;
    assigned_person_phone?: string;
    assigned_person_role?: string;
    engagement_type?: string;
    assigned_person_labour_details?: string;
    technician_labour_cost?: string;
    scheduled_date?: string | null;
    save_to_directory?: boolean;
  }
) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.adminServiceWarrantyAssign(id), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateAdminServicesAndMaterials(
  id: number | string,
  payload: {
    service_lines?: ServiceWarrantyServiceLine[];
    material_lines?: ServiceWarrantyMaterialLine[];
    technician_labour_cost?: string;
    other_expense_cost?: string;
    deduct_material_stock?: boolean;
  }
) {
  return apiFetch<ServiceWarrantyRequest>(
    apiPaths.warranty.adminServiceWarrantyServicesMaterials(id),
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function settleAdminServiceLedger(
  id: number | string,
  payload: {
    customer_paid_now?: string;
    customer_finance_account_id?: number | null;
    customer_payment_method?: string;
    labour_paid_now?: string;
    labour_finance_account_id?: number | null;
    deduct_material_stock?: boolean;
    post_to_ledger?: boolean;
    entry_date?: string;
  }
) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.adminServiceWarrantySettleLedger(id), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateAdminServiceRequestStatus(
  id: number | string,
  payload: { status: string; resolution_notes?: string }
) {
  return apiFetch<ServiceWarrantyRequest>(apiPaths.warranty.adminServiceWarrantyStatus(id), {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getAdminServiceWarrantyLedger(params?: { service_mode?: string; posted_only?: string }) {
  const sp = new URLSearchParams();
  if (params?.service_mode && params.service_mode !== "ALL") sp.set("service_mode", params.service_mode);
  if (params?.posted_only && params.posted_only !== "ALL") sp.set("posted_only", params.posted_only);
  const qs = sp.toString();
  return apiFetch<ServiceWarrantyLedgerResponse>(
    `${apiPaths.warranty.adminServiceWarrantyLedger}${qs ? `?${qs}` : ""}`
  );
}
