import { apiFetch } from "@/lib/api";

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

export type PartyRoleType = "LEAD" | "CUSTOMER" | "PARTNER" | "VENDOR" | "STAFF";
export type PartyFollowUpState = "NONE" | "DUE" | "SCHEDULED";

export type CrmLeadSnapshot = {
  id: number;
  name: string;
  phone: string;
  city?: string;
  status: string;
  product_name?: string | null;
  converted_customer_id?: number | null;
  converted_subscription_id?: number | null;
  converted_direct_sale_id?: number | null;
  created_at?: string | null;
};

export type PartyListRow = {
  id: number;
  party_no: string;
  display_name: string;
  party_kind: string;
  primary_phone?: string;
  primary_email?: string;
  city?: string;
  is_active: boolean;
  notes_summary?: string;
  profile_photo_url?: string | null;
  signature_url?: string | null;
  signature_updated_at?: string | null;
  role_types: PartyRoleType[];
  next_follow_up_at?: string | null;
  follow_up_state: PartyFollowUpState;
  open_follow_up_count: number;
  created_at?: string | null;
  updated_at?: string | null;
};

export type PartyInteraction = {
  id: number;
  party: number;
  interaction_type: string;
  status: "OPEN" | "DONE" | "CANCELLED";
  subject?: string;
  note: string;
  happened_at?: string | null;
  next_follow_up_at?: string | null;
  completed_at?: string | null;
  created_by?: number | null;
  created_by_username?: string | null;
  reminder?: number | null;
  reminder_no?: string | null;
  related_source_model?: string;
  related_source_pk?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type PartyDirectoryListResponse = {
  count: number;
  results: PartyListRow[];
};

export type PartyDetailResponse = {
  party: PartyListRow & {
    role_types: PartyRoleType[];
  };
  links: Array<{
    id: number;
    role_type: PartyRoleType;
    source_model: string;
    source_pk: number;
    source_reference?: string;
    metadata?: Record<string, unknown>;
  }>;
  summary: {
    lead_count: number;
    open_lead_count?: number;
    customer_count: number;
    partner_count: number;
    vendor_count: number;
    staff_count: number;
    subscription_count: number;
    direct_sale_count: number;
    invoice_count: number;
    receipt_count: number;
    delivery_count: number;
    support_count: number;
    service_case_count: number;
    return_case_count: number;
    service_ticket_count: number;
    complaint_case_count: number;
    reminder_count: number;
    interaction_count: number;
    open_follow_up_count: number;
    pending_delivery_count?: number;
    urgent_delivery_count?: number;
    open_service_case_count?: number;
    open_support_count?: number;
    due_reminder_count?: number;
    pending_kyc_count?: number;
    legacy_outstanding_count?: number;
    unsettled_legacy_count?: number;
  };
  // Per-product posture (EMI / rent-lease / direct sale) over the party's
  // contracts — a customer's own, or the ones a partner referred. Normalized
  // by normalizeProductPosture (components/customers/ProductPostureCard).
  product_posture?: unknown;
  vendor_payables?: {
    vendor_count: number;
    billed: string;
    paid: string;
    payable: string;
    advance: string;
    last_bill_date: string | null;
    last_payment_date: string | null;
  } | null;
  // Staff counterpart: collections handled per product line + payroll position.
  staff_posture?: {
    staff_count: number;
    has_login: boolean;
    collections: Record<
      "advance_emi" | "rent_lease" | "deposit",
      { count: number; amount: string; last_date: string | null }
    > & { total: string };
    direct_sales_confirmed: { count: number; amount: string; last_date: string | null };
    payroll: {
      base_salary: string;
      salary_paid: string;
      salary_pending: string;
      last_paid_period: string | null;
      advance_outstanding: string;
      expense_claims_pending: string;
    };
  } | null;
  financials?: {
    total_invoiced: string;
    total_received: string;
    outstanding: string;
    total_direct_sales: string;
    legacy_outstanding?: string;
  };
  alerts?: Array<{
    level: "high" | "medium" | "info";
    module: string;
    label: string;
    detail: string;
    count: number | null;
    amount: string | null;
  }>;
  related: {
    leads: CrmLeadSnapshot[];
    customers: Array<Record<string, unknown>>;
    partners: Array<Record<string, unknown>>;
    vendors: Array<Record<string, unknown>>;
    staff: Array<Record<string, unknown>>;
    subscriptions: Array<Record<string, unknown>>;
    direct_sales: Array<Record<string, unknown>>;
    invoices: Array<Record<string, unknown>>;
    receipts: Array<Record<string, unknown>>;
    deliveries: Array<Record<string, unknown>>;
    support_requests: Array<Record<string, unknown>>;
    service_cases: Array<Record<string, unknown>>;
    return_cases: Array<Record<string, unknown>>;
    service_tickets: Array<Record<string, unknown>>;
    complaint_cases: Array<Record<string, unknown>>;
    reminders: Array<Record<string, unknown>>;
    interactions: PartyInteraction[];
    legacy_outstandings?: Array<Record<string, unknown>>;
  };
  timeline: Array<{
    event_at: string;
    event_type: string;
    label: string;
    status?: string;
    reference?: string;
    detail?: string;
    branch_id?: number | null;
    branch_code?: string | null;
    branch_name?: string | null;
    link?: Record<string, number | string>;
  }>;
};

export type CrmOverviewResponse = {
  summary: {
    party_count: number;
    lead_count: number;
    customer_count: number;
    partner_count: number;
    vendor_count: number;
    staff_count: number;
    due_follow_up_count: number;
    scheduled_follow_up_count: number;
    open_interaction_count: number;
  };
  lead_pipeline: {
    new: number;
    in_progress: number;
    contacted: number;
    converted: number;
    closed: number;
  };
  recent_parties: PartyListRow[];
  recent_leads: CrmLeadSnapshot[];
  follow_up_queue: Array<{
    id: number;
    party_id: number;
    party_no: string;
    party_display_name: string;
    interaction_type: string;
    status: string;
    subject?: string;
    next_follow_up_at?: string | null;
    happened_at?: string | null;
    created_by_username?: string | null;
  }>;
};

export function getCrmOverview() {
  return apiFetch<CrmOverviewResponse>("/crm/overview/");
}

export function listCrmParties(params: Record<string, QueryValue> = {}) {
  return apiFetch<PartyDirectoryListResponse>(`/crm/parties/${buildQuery(params)}`);
}

export function getCrmParty(id: number | string) {
  return apiFetch<PartyDetailResponse>(`/crm/parties/${id}/`);
}

export function getCrmPartyArchiveUrl(id: number | string) {
  return `/api/v1/crm/parties/${id}/archive/`;
}

export function uploadCrmPartyMedia(
  id: number | string,
  payload: { photoFile?: File | null; signatureFile?: File | null; signatureData?: string | null }
) {
  const form = new FormData();
  if (payload.photoFile) form.append("photo", payload.photoFile);
  if (payload.signatureFile) form.append("signature", payload.signatureFile);
  if (payload.signatureData && !payload.signatureFile) form.append("signature_data", payload.signatureData);
  return apiFetch<{
    profile_photo_url?: string | null;
    signature_url?: string | null;
    signature_updated_at?: string | null;
    party_id?: number | null;
  }>(`/crm/parties/${id}/media/`, {
    method: "POST",
    body: form,
  });
}

export function updateCrmParty(
  id: number | string,
  payload: {
    display_name?: string;
    party_kind?: string;
    primary_phone?: string;
    primary_email?: string;
    city?: string;
    notes_summary?: string;
    is_active?: boolean;
  }
) {
  return apiFetch<PartyDetailResponse>(`/crm/parties/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function createPartyInteraction(
  partyId: number | string,
  payload: {
    interaction_type?: string;
    status?: string;
    subject?: string;
    note: string;
    happened_at?: string | null;
    next_follow_up_at?: string | null;
    related_source_model?: string;
    related_source_pk?: number | null;
    create_follow_up_reminder?: boolean;
    reminder_channel?: string;
  }
) {
  return apiFetch<{ interaction: PartyInteraction; party: PartyDetailResponse["party"] }>(
    `/crm/parties/${partyId}/interactions/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function updatePartyInteractionStatus(
  interactionId: number | string,
  status: "OPEN" | "DONE" | "CANCELLED"
) {
  return apiFetch<{ interaction: PartyInteraction; party: PartyDetailResponse["party"] }>(
    `/crm/interactions/${interactionId}/status/`,
    {
      method: "POST",
      body: JSON.stringify({ status }),
    }
  );
}

export type LeadCustomerSubscriptionsResponse = {
  status: string;
  data: {
    customer: {
      id: number;
      name: string;
      phone: string;
      email: string;
      kyc_status: string;
    };
    leads: Array<{
      id: number;
      status: string;
      source: string;
      created_at: string;
    }>;
    subscriptions: {
      emi: Array<{
        id: number;
        subscription_number?: string;
        amount: string;
        status: string;
        created_at: string;
        plan_type: string;
      }>;
      rent: Array<{
        id: number;
        subscription_number?: string;
        amount: string;
        status: string;
        created_at: string;
        plan_type: string;
      }>;
      lease: Array<{
        id: number;
        subscription_number?: string;
        amount: string;
        status: string;
        created_at: string;
        plan_type: string;
      }>;
    };
    direct_sales: Array<{
      id: number;
      amount: string;
      status: string;
      created_at: string;
    }>;
    summary: {
      total_emi_active: number;
      total_rent_active: number;
      total_lease_active: number;
      total_direct_sales: number;
      total_revenue: string;
    };
  };
};

export function getLeadCustomerSubscriptions(customerId: number | string) {
  return apiFetch<LeadCustomerSubscriptionsResponse>(
    `/admin/lead-tracker/customer/${customerId}/subscriptions/`
  );
}

export type LeadConversionJourney = {
  id: number;
  name: string;
  phone: string;
  email: string;
  status: string;
  stage: string;
  source: string;
  city?: string;
  interested_product?: string;
  notes?: string;
  created_at?: string;
  assigned_to?: string | null;
  customer?: {
    id: number;
    name: string;
    phone: string;
    email: string;
    kyc_status: string;
    city?: string;
    created_at?: string;
  } | null;
  online_request?: {
    id: number;
    request_number: string;
    status: string;
  };
  product_request?: {
    id: number;
    type: string;
    status: string;
  };
  subscription?: {
    id: number;
    plan_type: string;
    status: string;
  };
  direct_sale?: {
    id: number;
    amount: string;
    status: string;
  };
  journey?: {
    online_request: boolean;
    product_request: boolean;
    subscription: boolean;
    direct_sale: boolean;
  };
};

export function getLeadConversionJourney(phone: string) {
  return apiFetch<{ status: string; data: LeadConversionJourney | null }>(
    `/admin/lead-workflow/journey/${buildQuery({ phone })}`
  );
}

export function processLeadOnlineEnquiry(payload: {
  phone: string;
  name: string;
  email: string;
  product_name: string;
  amount: string;
  request_number: string;
}) {
  return apiFetch<{ status: string; [key: string]: unknown }>(
    `/admin/lead-workflow/online-enquiry/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function processLeadDirectSale(payload: {
  phone: string;
  name: string;
  email: string;
  product_name: string;
  amount: string;
}) {
  return apiFetch<{ status: string; [key: string]: unknown }>(
    `/admin/lead-workflow/direct-sale/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export type CrmDashboardMetrics = {
  leads: { stage: string; count: number };
  onlineRequests: { stage: string; count: number };
  productRequests: { stage: string; count: number };
  subscriptionRequests: { stage: string; count: number };
  subscriptions: { stage: string; count: number; revenue: number };
  directSales: { stage: string; count: number; revenue: number };
  roi: {
    totalLeads: number;
    totalConversions: number;
    conversionRate: number;
    totalRevenue: number;
    avgRevenuePerLead: number;
  };
};

export function getCrmAnalyticsDashboard() {
  return apiFetch<CrmDashboardMetrics>(`/admin/crm/analytics/dashboard/`);
}

export function listCrmPipelineLeads() {
  return apiFetch<unknown>(`/crm-pipeline/pipeline/`);
}

export function updateCrmPipelineStage(leadId: number | string, stage: string) {
  return apiFetch<unknown>(`/crm-pipeline/pipeline/${leadId}/stage/`, {
    method: "PATCH",
    body: JSON.stringify({ stage }),
  });
}
