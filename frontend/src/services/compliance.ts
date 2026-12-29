import { apiFetch } from "@/lib/api";
import type {
  BusinessTaxProfile,
  BusinessRulePolicyPayload,
  BusinessRulePolicyReadiness,
  ComplianceAlert,
  ComplianceTaxProfilePayload,
  ComplianceTaxReadiness,
  PartyTaxProfile,
  ProductTaxProfile,
  TaxProfileSnapshot,
  TurnoverSummary,
} from "@/types/compliance";

export async function getBusinessRulePolicy() {
  return apiFetch<BusinessRulePolicyReadiness>("/admin/settings/legal-controls/");
}

export async function updateBusinessRulePolicy(payload: BusinessRulePolicyPayload) {
  return apiFetch<BusinessRulePolicyReadiness>("/admin/settings/legal-controls/", {
    method: "PATCH",
    body: payload,
  });
}

export async function getComplianceTaxProfile() {
  return apiFetch<{
    active: BusinessTaxProfile;
    snapshot: TaxProfileSnapshot;
    history: BusinessTaxProfile[];
  }>("/admin/compliance/tax-profile/");
}

export async function activateComplianceTaxProfile(payload: ComplianceTaxProfilePayload) {
  return apiFetch<{ activated: boolean; tax_profile: BusinessTaxProfile }>(
    "/admin/compliance/tax-profile/activate/",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function getComplianceTaxReadiness() {
  return apiFetch<ComplianceTaxReadiness>("/admin/compliance/tax-readiness/");
}

export async function getComplianceTurnoverSummary(params?: {
  start_date?: string;
  end_date?: string;
}) {
  const query = new URLSearchParams();
  if (params?.start_date) query.set("start_date", params.start_date);
  if (params?.end_date) query.set("end_date", params.end_date);
  return apiFetch<{
    summary: TurnoverSummary;
    alerts: ComplianceAlert[];
  }>(`/admin/compliance/turnover-summary/${query.toString() ? `?${query.toString()}` : ""}`);
}

export async function listProductTaxProfiles() {
  return apiFetch<{ count: number; results: ProductTaxProfile[] }>("/admin/compliance/product-tax-profiles/");
}

export async function createProductTaxProfile(payload: Omit<ProductTaxProfile, "id">) {
  return apiFetch<ProductTaxProfile>("/admin/compliance/product-tax-profiles/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function listPartyTaxProfiles() {
  return apiFetch<{ count: number; results: PartyTaxProfile[] }>("/admin/compliance/party-tax-profiles/");
}

export async function createPartyTaxProfile(payload: Omit<PartyTaxProfile, "id">) {
  return apiFetch<PartyTaxProfile>("/admin/compliance/party-tax-profiles/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ── CA Reports Sharing ──────────────────────────────────────────────────────

export type CaSharingSettings = {
  id?: number;
  is_enabled: boolean;
  ca_name: string;
  ca_firm_name: string;
  ca_email: string;
  cc_emails: string;
  ca_phone: string;
  ca_membership_no: string;
  send_day_of_month: number;
  share_gstr1_sales: boolean;
  share_gstr2_purchases: boolean;
  share_cash_bank_book: boolean;
  share_trial_balance: boolean;
  include_non_gst_registers: boolean;
  notes: string;
  last_sent_at?: string | null;
  last_sent_period?: string;
  last_sent_status?: string;
  selected_report_keys?: string[];
  updated_at?: string;
};

export type CaShareLog = {
  id: number;
  period_year: number;
  period_month: number;
  recipient_email: string;
  cc_emails: string;
  reports_included: string[];
  attachment_filename: string;
  trigger_mode: "MANUAL" | "SCHEDULED" | string;
  status: "SENT" | "FAILED" | string;
  error_message: string;
  sent_by_username?: string | null;
  created_at: string;
};

export type CaSharingGstStatus = {
  mode: string;
  is_gst_registered: boolean;
  gstin: string;
  aggregate_turnover: string;
  threshold_amount: string;
  threshold_percent: number;
  threshold_triggered: boolean;
};

export type CaSharingPayload = {
  settings: CaSharingSettings;
  next_scheduled_date: string;
  default_period: { year: number; month: number };
  gst_status: CaSharingGstStatus;
  logs: CaShareLog[];
};

export async function getCaSharingSettings(): Promise<CaSharingPayload> {
  return apiFetch<CaSharingPayload>("/admin/compliance/ca-sharing/");
}

export async function saveCaSharingSettings(
  payload: Partial<CaSharingSettings>,
): Promise<CaSharingPayload> {
  return apiFetch<CaSharingPayload>("/admin/compliance/ca-sharing/", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function sendCaReportPackNow(payload: {
  year: number;
  month: number;
  recipient_email?: string;
}): Promise<CaShareLog> {
  return apiFetch<CaShareLog>("/admin/compliance/ca-sharing/send/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function buildCaPackDownloadUrl(params: { year: number; month: number }): string {
  const q = new URLSearchParams({ year: String(params.year), month: String(params.month) });
  return `/api/v1/admin/compliance/ca-sharing/download/?${q.toString()}`;
}
