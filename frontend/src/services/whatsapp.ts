import { apiFetch } from "@/lib/api";

async function apiGet<T>(path: string, options?: { params?: Record<string, string | number | boolean | null | undefined> }): Promise<T> {
  const sp = new URLSearchParams();
  if (options?.params) {
    for (const [k, v] of Object.entries(options.params)) {
      if (v !== undefined && v !== null && String(v) !== "") {
        sp.set(k, String(v));
      }
    }
  }
  const qs = sp.toString();
  return apiFetch<T>(qs ? `${path}?${qs}` : path);
}

async function apiPost<T>(path: string, body?: object): Promise<T> {
  return apiFetch<T>(path, { method: "POST", body: (body ?? {}) as Record<string, unknown> });
}

export type WhatsAppMessageStatus = "QUEUED" | "OPENED" | "SENT" | "SKIPPED";

export type WhatsAppOutboxMessage = {
  id: number;
  event_type: string;
  event_label: string;
  status: WhatsAppMessageStatus;
  status_label: string;
  customer: number | null;
  customer_name: string;
  subscription: number | null;
  subscription_number: string;
  phone: string;
  phone_e164: string;
  body: string;
  wa_link: string;
  web_link: string;
  opted_in_snapshot: boolean;
  source_model: string;
  source_id: string;
  opened_at: string | null;
  sent_at: string | null;
  sent_by_username: string;
  skip_reason: string;
  created_at: string;
};

export interface WhatsAppOutboxSummary {
  queued: number;
  opened: number;
  sent: number;
  skipped: number;
  pending: number;
  event_types: { value: string; label: string }[];
}

export type DirectWhatsAppComposePayload = {
  customer?: number | null;
  subscription?: number | null;
  phone?: string;
  name?: string;
  event_type: string;
  text?: string;
  amount?: string;
  ref?: string;
  receipt?: string;
  date?: string;
  due_date?: string;
  batch_code?: string;
  billing_day?: string;
  language?: "en" | "hi" | "bn";
  penalty_amount?: string;
  deduction_amount?: string;
  net_amount?: string;
  gps_link?: string;
  driver_info?: string;
  material_summary?: string;
  piece_count?: string;
  rate_per_unit?: string;
  partner_code?: string;
  commission_rate?: string;
  product?: string;
  doc_url?: string;
  offer_text?: string;
  delivery_date?: string;
  payment_mode?: string;
  balance?: string;
  recovered_amount?: string;
  present_days?: string;
  absent_days?: string;
  overtime_hours?: string;
  customer_name?: string;
  period?: string;
  username?: string;
  password_hint?: string;
  portal_url?: string;
  tenure?: string;
  sfemi_id?: string;
  status?: string;
  reason?: string;
  po_ref?: string;
  customer_count?: string;
  active_contracts?: string;
  customer_summary?: string;
  paid_amount?: string;
  month?: string;
  plan_label?: string;
  items_summary?: string;
  source_model?: string;
  source_id?: string;
  send_push?: boolean;
};

export interface WhatsAppPartySearchItem {
  id: number | null;
  customer_id?: number | null;
  direct_sale_id?: number | null;
  opening_outstanding_id?: number | null;
  party_role: "CUSTOMER" | "VENDOR" | "PARTNER" | "STAFF";
  is_registered?: boolean;
  source_kind: string;
  source_label: string;
  name: string;
  phone: string;
  email?: string;
  username?: string;
  code: string;
  customer_count?: number;
  subtitle: string;
}

export interface WhatsAppPartyDocumentsResponse {
  role: "CUSTOMER" | "VENDOR" | "PARTNER" | "STAFF";
  is_registered?: boolean;
  email?: string;
  credentials?: {
    username?: string;
    code?: string;
    base_rate?: string;
    portal_url?: string;
    doc_url?: string;
  } | null;
  bills_invoices?: Array<{
    id: number;
    direct_sale_id?: number | null;
    document_no: string;
    date: string;
    amount: string;
    paid_amount?: string;
    balance: string;
    status: string;
    items_summary?: string;
    is_registered?: boolean;
    doc_url: string;
    pdf_api_path?: string;
    pdf_filename?: string;
  }>;
  receipts?: Array<{
    id: number;
    receipt_no: string;
    date: string;
    amount: string;
    payment_mode: string;
    ref: string;
    is_registered?: boolean;
    doc_url: string;
    pdf_api_path?: string;
    pdf_filename?: string;
  }>;
  contracts?: Array<{
    id: number;
    ref: string;
    plan_type: string;
    product: string;
    monthly_amount: string;
    total_amount: string;
    tenure: string;
    status: string;
    sfemi_id: string;
    batch_code?: string;
    billing_day?: string;
    next_due_date?: string;
    start_date: string;
    is_registered?: boolean;
    doc_url: string;
    pdf_api_path?: string;
    pdf_filename?: string;
  }>;
  emis_due?: Array<{
    id: number;
    ref: string;
    month_no: number;
    due_date: string;
    amount: string;
    status: string;
    is_registered?: boolean;
    doc_url: string;
  }>;
  deliveries?: Array<{
    id: number;
    delivery_reference: string;
    status: string;
    product: string;
    scheduled_date: string;
    is_registered?: boolean;
    doc_url: string;
    pdf_api_path?: string;
    pdf_filename?: string;
  }>;
  service_warranty?: Array<{
    id: number;
    request_no: string;
    status: string;
    service_mode: string;
    product: string;
    issue_title: string;
    total_charge: string;
    is_registered?: boolean;
    doc_url: string;
  }>;
  outstandings?: Array<{
    id: number;
    ref: string;
    customer_name: string;
    balance: string;
    due_date: string;
    is_registered?: boolean;
    doc_url: string;
    pdf_api_path?: string;
    pdf_filename?: string;
  }>;
  vendor_pos?: Array<{
    id: number;
    po_no: string;
    date: string;
    expected_date: string;
    amount: string;
    status: string;
    doc_url: string;
  }>;
  vendor_bills?: Array<{
    id: number;
    bill_no: string;
    date: string;
    amount: string;
    status: string;
    po_ref: string;
    doc_url: string;
  }>;
  vendor_payments?: Array<{
    id: number;
    payment_no: string;
    date: string;
    amount: string;
    payment_mode: string;
    receipt: string;
    status: string;
    doc_url: string;
  }>;
  outstanding?: string;
  ledger_url?: string;
  customers_url?: string;
  partner_customers?: Array<{
    id: number;
    name: string;
    phone: string;
    kyc_status: string;
    active_contracts: number;
  }>;
  customer_count?: number;
  active_contracts?: number;
  customer_summary?: string;
  partner_customer_payments?: Array<{
    id: number;
    customer_name: string;
    ref: string;
    date: string;
    paid_amount: string;
    commission_amount: string;
    receipt: string;
    doc_url: string;
  }>;
  partner_commissions?: Array<{
    id: number;
    amount: string;
    status: string;
    date: string;
    customer_name: string;
    ref: string;
    doc_url: string;
  }>;
  pending_commission?: string;
  staff_payslips?: Array<{
    id: number;
    period: string;
    net_amount: string;
    paid_amount: string;
    balance: string;
    status: string;
    doc_url: string;
    pdf_api_path?: string;
    pdf_filename?: string;
  }>;
  staff_salary_payments?: Array<{
    id: number;
    sheet_id: number;
    period: string;
    date: string;
    amount: string;
    balance: string;
    payment_mode: string;
    receipt: string;
    doc_url: string;
    pdf_api_path?: string;
    pdf_filename?: string;
  }>;
  staff_advances?: Array<{
    id: number;
    date: string;
    amount: string;
    recovered_amount: string;
    balance: string;
    status: string;
  }>;
  attendance_summary?: {
    period: string;
    present_days: string;
    absent_days: string;
    overtime_hours: string;
  } | null;
}

export function listWhatsAppMessages(params: {
  status?: string;
  event_type?: string;
  search?: string;
  page?: number;
  page_size?: number;
}) {
  return apiGet<{ count?: number; results: WhatsAppOutboxMessage[] }>(
    "/reminders/whatsapp/",
    { params },
  );
}

export function getWhatsAppSummary() {
  return apiGet<WhatsAppOutboxSummary>("/reminders/whatsapp/summary/");
}

export function openWhatsAppMessage(id: number) {
  return apiPost<{
    id: number;
    status: WhatsAppMessageStatus;
    link: string;
    web_link: string;
    phone_e164: string;
    body: string;
  }>(`/reminders/whatsapp/${id}/open/`, {});
}

export function markWhatsAppMessageSent(id: number) {
  return apiPost<WhatsAppOutboxMessage>(`/reminders/whatsapp/${id}/mark-sent/`, {});
}

export function skipWhatsAppMessage(id: number, reason = "") {
  return apiPost<WhatsAppOutboxMessage>(`/reminders/whatsapp/${id}/skip/`, { reason });
}

export function composeWhatsAppDirect(payload: DirectWhatsAppComposePayload) {
  return apiPost<
    WhatsAppOutboxMessage & {
      link: string;
      web_link: string;
    }
  >("/reminders/whatsapp/compose/", payload);
}

export interface HybridEmailStatus {
  enabled: boolean;
  configured: boolean;
  source?: "DB" | "ENV" | "NONE";
  smtp_host: string;
  from_email: string;
  from_name: string;
  settings_path: string;
  reason: string;
}

export interface SendHybridEmailPayload {
  email: string;
  subject?: string;
  text: string;
  event_type?: string;
  name?: string;
  phone?: string;
  customer?: number | null;
  subscription?: number | null;
  source_model?: string;
  source_id?: string;
  ref?: string;
  plan_label?: string;
  product?: string;
  pdf_api_path?: string;
  pdf_filename?: string;
  attach_pdf?: boolean;
  include_schedule?: boolean;
  also_queue_whatsapp?: boolean;
  send_push?: boolean;
  language?: "en" | "hi" | "bn";
}

export interface EmailWebhookEventResult {
  configured: boolean;
  delivered: boolean;
  status_code: number | null;
  error: string;
}

export interface SendHybridEmailResponse {
  email_sent: boolean;
  delivery_id?: string;
  message_id?: string;
  smtp_accepted?: boolean;
  smtp_count?: number;
  duration_ms?: number;
  smtp_source?: "DB" | "ENV" | "NONE";
  recipient_email: string;
  subject: string;
  from_email: string;
  attached_files: string[];
  schedule_included: boolean;
  schedule_rows: number;
  webhook_events?: {
    sending?: EmailWebhookEventResult;
    sent?: EmailWebhookEventResult;
    failed?: EmailWebhookEventResult;
  };
  whatsapp_message: (WhatsAppOutboxMessage & { link: string; web_link: string }) | null;
}

export interface EmailDeliveryLogEntry {
  id: number;
  event: string;
  status: "SENDING" | "SENT" | "FAILED" | string;
  delivery_id: string;
  message_id: string;
  recipient_email: string;
  from_email: string;
  subject: string;
  ref: string;
  smtp_source: string;
  smtp_accepted: boolean;
  duration_ms: number | null;
  attached_files: string[];
  schedule_rows: number;
  error: string;
  webhook_events?: {
    sending?: EmailWebhookEventResult;
    sent?: EmailWebhookEventResult;
    failed?: EmailWebhookEventResult;
  };
  created_at: string;
}

export function getHybridEmailStatus() {
  return apiGet<HybridEmailStatus>("/reminders/whatsapp/email-status/");
}

export function getHybridEmailLogs(params?: { email?: string; ref?: string }) {
  return apiGet<{ count: number; results: EmailDeliveryLogEntry[] }>(
    "/reminders/whatsapp/email-logs/",
    params ? { params } : undefined
  );
}

export function sendHybridEmail(payload: SendHybridEmailPayload | FormData) {
  if (typeof FormData !== "undefined" && payload instanceof FormData) {
    return apiFetch<SendHybridEmailResponse>("/reminders/whatsapp/send-email/", {
      method: "POST",
      body: payload,
    });
  }
  return apiPost<SendHybridEmailResponse>("/reminders/whatsapp/send-email/", payload);
}

export function searchWhatsAppParties(params: {
  role?: "CUSTOMER" | "VENDOR" | "PARTNER" | "STAFF" | "ALL";
  q?: string;
}) {
  return apiGet<{
    role: string;
    count: number;
    results: WhatsAppPartySearchItem[];
  }>("/reminders/whatsapp/party-search/", { params });
}

export function listWhatsAppPartyDocuments(params: {
  role: "CUSTOMER" | "VENDOR" | "PARTNER" | "STAFF";
  party_id?: number | null;
  phone?: string;
  name?: string;
  origin?: string;
}) {
  return apiGet<WhatsAppPartyDocumentsResponse>("/reminders/whatsapp/party-documents/", {
    params,
  });
}

export type WhatsAppMessage = WhatsAppOutboxMessage;

export function getWhatsAppOutboxSummary() {
  return getWhatsAppSummary();
}

export function composeWhatsAppMessage(customerId: number, text: string) {
  return composeWhatsAppDirect({
    customer: customerId,
    event_type: "CUSTOM",
    text,
  });
}

export function normalizePhone(raw: string): string {
  const digits = (raw || "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  return digits;
}

export function buildClientDirectWhatsAppUrl({
  phone,
  text,
  target = "web",
}: {
  phone?: string | null;
  text: string;
  target?: "web" | "app";
}): string {
  const norm = normalizePhone(phone || "");
  const params = new URLSearchParams();
  if (norm) params.set("phone", norm);
  params.set("text", text || "");
  if (target === "web") {
    return `https://web.whatsapp.com/send?${params.toString()}`;
  }
  const encoded = encodeURIComponent(text || "");
  if (norm) {
    return `https://wa.me/${norm}?text=${encoded}`;
  }
  return `https://wa.me/?text=${encoded}`;
}

export function openWhatsAppUrl(url: string): boolean {
  if (typeof window === "undefined" || !url) return false;
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  return true;
}
