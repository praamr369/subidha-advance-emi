import { ApiError, apiFetch } from "@/lib/api";

export type PdfThemePalette = {
  ink: string;
  muted: string;
  brown: string;
  header_bg: string;
  gold: string;
  border: string;
  border_soft: string;
  ivory: string;
  cream: string;
  table_head: string;
  watermark: string;
};

export type PdfThemeCatalogItem = {
  key: string;
  name: string;
  category: string;
  badge?: string;
  description: string;
  palette: PdfThemePalette;
};

export type DocumentPrintSettings = {
  id?: number;
  business_profile?: number | null;
  business_logo?: string | null;
  business_logo_url?: string;
  authorized_signature?: string | null;
  authorized_signature_url?: string;
  clear_signature?: boolean;
  business_name?: string;
  business_tagline?: string;
  print_address?: string;
  print_phone?: string;
  print_email?: string;
  print_website?: string;
  tax_label?: string;
  invoice_terms?: string;
  receipt_terms?: string;
  delivery_challan_terms?: string;
  subscription_contract_terms?: string;
  rent_lease_contract_terms?: string;
  purchase_bill_terms?: string;
  vendor_voucher_terms?: string;
  account_statement_terms?: string;
  report_footer_note?: string;
  authorized_signatory_label?: string;
  customer_signature_label?: string;
  document_layout_density?: "COMFORTABLE" | "COMPACT" | string;
  theme_key?: string;
  custom_theme_colors?: Partial<PdfThemePalette>;
  resolved_theme_palette?: PdfThemePalette;
  theme_catalog?: PdfThemeCatalogItem[];
  paper_size?: "A4" | "A5" | "THERMAL_80" | "THERMAL_58" | string;
  header_style?: "STANDARD" | "CENTERED" | "MINIMAL_LINE" | "SPLIT_BANNER" | string;
  page_margin?: "NORMAL" | "NARROW" | "WIDE" | string;
  font_scale?: "SMALL" | "NORMAL" | "LARGE" | string;
  copy_label?: string;
  show_bank_details?: boolean;
  show_receiver_signature?: boolean;
  show_tax_column?: boolean;
  show_discount_column?: boolean;
  show_amount_in_words?: boolean;
  show_watermark?: boolean;
  show_logo?: boolean;
  show_upi_qr?: boolean;
  upi_id?: string;
  is_active?: boolean;
  clear_logo?: boolean;
  legal_name?: string;
  legal_meta?: string;
  all_phones?: string;
  all_emails?: string;
  statutory_summary?: string;
  gstin?: string;
  pan_number?: string;
  udyam_number?: string;
  enterprise_type?: string;
  enterprise_name?: string;
  nic_code?: string;
  cin_number?: string;
  tan_number?: string;
  trade_license_number?: string;
  shop_act_number?: string;
  support_phone?: string;
  whatsapp_phone?: string;
  alternate_phone?: string;
  support_email?: string;
  business_hours?: string;
  social_summary?: string;
};

export type BusinessProfile = {
  id?: number;
  is_legacy_migration?: boolean;
  legal_name: string;
  trade_name?: string;
  business_code?: string;
  business_type?: string;
  year_of_establishment?: number | null;
  primary_email?: string;
  primary_phone?: string;
  alternate_phone?: string;
  website_url?: string;
  address_line_1?: string;
  address_line_2?: string;
  landmark?: string;
  city?: string;
  district?: string;
  state?: string;
  postal_code?: string;
  country?: string;
  gstin?: string;
  pan_number?: string;
  is_gst_registered?: boolean;
  default_tax_mode?: "NON_GST" | "GST" | string;
  gst_state_code?: string;
  gst_composition_scheme?: boolean;
  financial_year_start_month?: number;
  latitude?: string | number | null;
  longitude?: string | number | null;
  serviceable_radius_km?: number | null;
  sync_tax_profile?: boolean;
  accounting_tax_status?: {
    accounting_mode: string;
    accounting_gstin: string;
    desired_mode: string;
    in_sync: boolean;
    synced: boolean;
  };
  identity_sync_status?: IdentitySyncStatus;
  cin_number?: string;
  tan_number?: string;
  udyam_number?: string;
  enterprise_type?: "MICRO" | "SMALL" | "MEDIUM" | "" | null;
  enterprise_name?: string;
  nic_code?: string;
  trade_license_number?: string;
  shop_act_number?: string;
  authorized_signatory_name?: string;
  authorized_signatory_designation?: string;
  bank_name?: string;
  bank_account_number?: string;
  bank_ifsc_code?: string;
  bank_branch?: string;
  upi_id?: string;
  invoice_prefix?: string;
  receipt_prefix?: string;
  default_currency_code?: string;
  timezone_name?: string;
  logo_url?: string;
  is_active?: boolean;
  document_print_settings?: DocumentPrintSettings;
};

export type EmailSMTPSettings = {
  id?: number;
  smtp_host?: string;
  smtp_port?: number;
  use_tls?: boolean;
  use_ssl?: boolean;
  smtp_username?: string;
  app_password?: string;
  has_app_password?: boolean;
  from_email?: string;
  from_name?: string;
  is_enabled?: boolean;
  google_client_id?: string;
  last_test_at?: string | null;
  last_test_success?: boolean | null;
  last_test_message?: string;
  env_fallback_active?: boolean;
  env_smtp_host?: string;
  env_smtp_port?: number | null;
  env_from_email?: string;
  env_from_name?: string;
  created_at?: string;
  updated_at?: string;
};

export type SetupChecklistItem = { key: string; label: string; level?: "required" | "recommended" | "optional" | string; status: string; detail: string; route?: string };
export type SetupChecklist = { is_ready_for_go_live: boolean; percent_complete: number; items: SetupChecklistItem[]; counts?: Record<string, unknown>; control_room_summary?: { ready: boolean; completion_percentage: number; required_total: number; required_completed: number; all_total: number; all_completed: number; status_label: string } };
export type SetupReadinessStatus = "READY" | "REQUIRED_PENDING" | "BLOCKED" | "WARNING" | "INFO" | "APPROVAL_GATED" | "FUTURE_UNSUPPORTED" | "NEEDS_SETUP" | "OPTIONAL" | "FUTURE" | string;
export type SetupReadinessCategory = "CORE_REQUIRED" | "FINANCE_ACCOUNTING_REQUIRED" | "RENT_LEASE_REQUIRED" | "DIRECT_SALE_REQUIRED" | "SUBSCRIPTION_EMI_REQUIRED" | "INVENTORY_REQUIRED" | "STAFF_HR_PAYROLL_REQUIRED" | "CRM_REQUIRED" | "RESET_DRY_RUN_REQUIRED" | "OPTIONAL_OR_FUTURE" | "REQUIRED_FOR_COLLECTION" | "REQUIRED_FOR_ACCOUNTING_POSTING" | "REQUIRED_FOR_DOCUMENTS" | "REQUIRED_FOR_OPERATIONS" | "RECOMMENDED_FOR_GO_LIVE" | string;
export type SetupReadinessSection = { key: string; title: string; status: SetupReadinessStatus; blockers: string[]; warnings: string[]; recommended_action: string; target_route: string; why_this_matters: string; category?: SetupReadinessCategory; category_label?: string; repairable?: boolean; optional_for_initial_start?: boolean; last_checked?: string | null; metadata?: Record<string, unknown> };
export type SetupReadinessFinanceAccount = { id: number; name: string; kind: string; branch?: string | null; mapped_chart_account?: { id: number; code: string; name: string; account_type: string; allow_manual_posting?: boolean; is_active?: boolean } | null; posting_ready: boolean; collection_ready: boolean; blocker_reason?: string | null; recommended_action?: string | null };
export type SetupLaunchChecklistItem = { key: string; label: string; ready: boolean; source_section: string; category?: SetupReadinessCategory };
export type SetupReadinessCategorySummary = { key: SetupReadinessCategory; label: string; total: number; ready: number; blocked: number; info: number };
export type SetupReadinessPayload = { allow_business_reset?: boolean; summary: { overall_status: SetupReadinessStatus; ready_count: number; warning_count: number; blocker_count: number; next_recommended_action?: string; next_target_route?: string; core_operational_ready?: boolean; category_summary?: Record<string, { total: number; ready: number; blocked: number; info: number }> }; sections: SetupReadinessSection[]; finance_accounts: SetupReadinessFinanceAccount[]; launch_checklist: SetupLaunchChecklistItem[]; categories?: SetupReadinessCategorySummary[]; operational_posture?: Record<string, unknown>; read_only?: boolean; mutation_policy?: string };

export type DocumentNumberingSequence = { key: string; name: string; series_code: string; document_type?: string; financial_year: string; active_financial_year_code?: string; financial_year_ref?: number | null; financial_year_name?: string; financial_year_date_range?: { start_date?: string; end_date?: string }; workflow_group?: string; doc_kind?: "invoice" | string; description?: string; required_for_go_live?: boolean; configured: boolean; prefix: string; pattern?: string; suffix?: string; reset_policy?: "NEVER" | "YEARLY" | "MONTHLY" | string; next_number: number; padding: number; preview_number?: string | null; next_number_preview: string | null; last_issued_number: string | null; issued_count?: number; max_issued_number?: number; min_safe_next_number?: number; duplicate_count?: number; inactive_duplicate_count?: number; setup_blockers?: string[]; status: "ready" | "needs_setup" | "duplicate_risk" | "blocked" | string; warnings?: string[]; blockers?: string[]; can_edit_prefix?: boolean; can_edit_next_number?: boolean; can_seed_default?: boolean; default_prefix?: string; default_pattern?: string; default_padding?: number };
export type DocumentNumberingState = { financial_year: string; active_financial_year?: { id?: number; code?: string; name?: string; start_date?: string; end_date?: string } | null; active_financial_year_code?: string; active_financial_year_date_range?: { start_date?: string; end_date?: string }; current_period?: { id?: number; code?: string; name?: string; start_date?: string; end_date?: string; status?: string; is_locked?: boolean } | null; sequences: DocumentNumberingSequence[]; missing_required_profiles?: string[]; inactive_duplicate_profiles?: Record<string, number>; duplicate_issued_number_warnings?: Record<string, number>; setup_blockers?: string[]; checks: Record<string, boolean>; summary?: Record<string, number>; duplicate_issues: Record<string, number>; operator_rules?: string[] };
export type FreshStartDocumentNumberingResult = { financial_year?: string; created_count?: number; skipped_count?: number; created?: Array<{ key?: string; series_code?: string; id?: number }>; skipped?: Array<{ key?: string; series_code?: string; reason?: string }>; sequences?: DocumentNumberingSequence[] };
export type EnsureFreshStartSetupResult = { mode: "dry_run" | "executed" | "read_only_preview" | string; created_financial_records?: number; journal_entries_created?: number; document_numbers_allocated?: number; stock_ledger_created?: number; reconciliation_items_created?: number; business_profile?: Record<string, unknown>; branch?: Record<string, unknown>; cash_counter?: Record<string, unknown>; starter_catalog?: Record<string, unknown>; compliance_rows?: Record<string, unknown>; policy_governance?: Record<string, unknown>; safety_contract?: string; before?: SetupReadinessPayload; after?: SetupReadinessPayload; readiness?: SetupReadinessPayload; accounting_defaults?: Record<string, unknown>; accounting_defaults_preview?: Record<string, unknown>; document_numbering?: FreshStartDocumentNumberingResult; document_numbering_preview?: DocumentNumberingState; allowed_creations?: string[]; forbidden_creations?: string[] };
export type DocumentNumberingUpdatePayload = { key: string; prefix?: string; pattern?: string; suffix?: string; reset_policy?: string; next_number?: number; padding?: number };
export type BusinessResetExecuteRequest = { confirm: boolean; preserve_username: string; delete_non_preserved_users?: boolean; clear_auth_artifacts?: boolean; dry_run?: boolean };
export type ResetScope = { code: string; label: string; danger_level: string; requires_backup: boolean; model_labels: string[] };

export async function getBusinessProfile(): Promise<BusinessProfile | null> { try { return await apiFetch<BusinessProfile>("/admin/business-profile/"); } catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; } }
export async function saveBusinessProfile(payload: Partial<BusinessProfile>): Promise<BusinessProfile> { return apiFetch<BusinessProfile>("/admin/business-profile/", { method: "PATCH", body: payload }); }
export async function getDocumentPrintSettings(): Promise<DocumentPrintSettings> { return apiFetch<DocumentPrintSettings>("/admin/business-profile/?section=document-print-settings"); }
export async function saveDocumentPrintSettings(payload: Partial<DocumentPrintSettings> | FormData): Promise<DocumentPrintSettings> { return apiFetch<DocumentPrintSettings>("/admin/business-profile/?section=document-print-settings", { method: "PATCH", body: payload }); }
export async function getEmailSmtpSettings(): Promise<EmailSMTPSettings> { return apiFetch<EmailSMTPSettings>("/admin/settings/email-smtp/"); }
export async function saveEmailSmtpSettings(payload: Partial<EmailSMTPSettings>): Promise<EmailSMTPSettings> { return apiFetch<EmailSMTPSettings>("/admin/settings/email-smtp/", { method: "PATCH", body: payload }); }
export async function sendEmailSmtpTest(recipient: string): Promise<EmailSMTPSettings> { return apiFetch<EmailSMTPSettings>("/admin/settings/email-smtp/test/", { method: "POST", body: { recipient } }); }
export async function getSetupChecklist(): Promise<SetupChecklist> { return apiFetch<SetupChecklist>("/admin/business-setup/checklist/"); }
export async function getSetupReadiness(): Promise<SetupReadinessPayload> { return apiFetch<SetupReadinessPayload>("/admin/setup/readiness/"); }
export async function previewFreshStartSetup(): Promise<EnsureFreshStartSetupResult> { return apiFetch<EnsureFreshStartSetupResult>("/admin/setup/ensure-fresh-start/"); }
export async function ensureFreshStartSetup(input: { dry_run?: boolean; confirm?: boolean } = {}): Promise<EnsureFreshStartSetupResult> { return apiFetch<EnsureFreshStartSetupResult>("/admin/setup/ensure-fresh-start/", { method: "POST", body: { dry_run: Boolean(input.dry_run), confirm: Boolean(input.confirm) } }); }
export async function getDocumentNumberingState(): Promise<DocumentNumberingState> { return apiFetch<DocumentNumberingState>("/admin/business-setup/document-numbering/"); }
export async function updateDocumentNumbering(payload: DocumentNumberingUpdatePayload): Promise<DocumentNumberingState> { return apiFetch<DocumentNumberingState>("/admin/business-setup/document-numbering/", { method: "PATCH", body: payload }); }
export async function getResetPreview(preserveUsername?: string): Promise<Record<string, unknown>> { const query = preserveUsername ? `?preserve_username=${encodeURIComponent(preserveUsername)}` : ""; return apiFetch<Record<string, unknown>>(`/admin/business-setup/reset-preview/${query}`); }
export async function executeBusinessReset(payload: BusinessResetExecuteRequest): Promise<Record<string, unknown>> { return apiFetch<Record<string, unknown>>("/admin/business-setup/reset/", { method: "POST", body: payload }); }
export async function getResetScopes(): Promise<{ scopes: ResetScope[] }> { return apiFetch<{ scopes: ResetScope[] }>("/admin/business-setup/reset-scopes/"); }
export async function getModularResetPreview(payload: { scopes: string[]; preserve_username: string; preserve_user_ids?: number[] }): Promise<Record<string, unknown>> { return apiFetch<Record<string, unknown>>("/admin/business-setup/reset-preview-v2/", { method: "POST", body: payload }); }
export async function executeModularReset(payload: { scopes: string[]; preserve_username: string; confirmation_phrase: string; backup_job_id?: number }): Promise<Record<string, unknown>> { return apiFetch<Record<string, unknown>>("/admin/business-setup/reset-v2/", { method: "POST", body: payload }); }
export async function createBackupJob(payload: { job_type: "FULL_DATABASE_LOGICAL" | "SELECTED_SCOPES_EXPORT"; scopes: string[] }): Promise<{ id: number; status: string; checksum: string }> { return apiFetch<{ id: number; status: string; checksum: string }>("/admin/business-setup/backups/", { method: "POST", body: payload }); }
export async function listBackupJobs(): Promise<{ jobs: Array<Record<string, unknown>> }> { return apiFetch<{ jobs: Array<Record<string, unknown>> }>("/admin/business-setup/backups/"); }
export async function getRestorePreview(payload: { restore_type?: "FULL_BACKUP_RESTORE_PREVIEW" | "SELECTED_SCOPE_RESTORE_PREVIEW" | "SETUP_SNAPSHOT_RESTORE_PREVIEW" | "LOCAL_SANDBOX_RESTORE_PREVIEW"; backup_job_id?: number; scopes?: string[]; snapshot_payload?: Record<string, unknown>; preserve_admin_username?: string }): Promise<Record<string, unknown>> { return apiFetch<Record<string, unknown>>("/admin/business-setup/restore/preview/", { method: "POST", body: payload }); }
export async function executeRestore(payload: { restore_job_id: number; confirmation_phrase: string }): Promise<Record<string, unknown>> { return apiFetch<Record<string, unknown>>("/admin/business-setup/restore/", { method: "POST", body: payload }); }
export async function listRestoreJobs(): Promise<{ jobs: Array<Record<string, unknown>> }> { return apiFetch<{ jobs: Array<Record<string, unknown>> }>("/admin/business-setup/restore-jobs/"); }

export async function getServerDate(): Promise<{ server_date: string; server_datetime: string }> { return apiFetch<{ server_date: string; server_datetime: string }>("/admin/server-date/"); }

export type PaymentGatewaySettings = {
  id?: number;
  merchant_id: string;
  has_salt_key: boolean;
  salt_index: number;
  environment: "UAT" | "PROD";
  is_enabled: boolean;
  autopay_enabled: boolean;
  is_active: boolean;
  last_test_at?: string | null;
  last_test_success?: boolean | null;
  last_test_message?: string;
  updated_at?: string;
};

export type PaymentGatewayUpdatePayload = {
  merchant_id?: string;
  salt_key?: string;
  salt_index?: number;
  environment?: "UAT" | "PROD";
  is_enabled?: boolean;
  autopay_enabled?: boolean;
};

export async function getPaymentGatewaySettings(): Promise<PaymentGatewaySettings> {
  const res = await apiFetch<{ settings: PaymentGatewaySettings }>("/admin/business-setup/payment-gateway/");
  return res.settings;
}

export async function savePaymentGatewaySettings(payload: PaymentGatewayUpdatePayload): Promise<PaymentGatewaySettings> {
  const res = await apiFetch<{ settings: PaymentGatewaySettings; message: string }>("/admin/business-setup/payment-gateway/", {
    method: "POST",
    body: payload,
  });
  return res.settings;
}

export async function testPaymentGatewayConnection(): Promise<{ success: boolean; message: string }> {
  return apiFetch<{ success: boolean; message: string }>("/admin/business-setup/payment-gateway/test/", {
    method: "POST",
  });
}

export type IdentitySyncMismatch = {
  target: "public" | "print" | string;
  field: string;
  label: string;
  source_value: string;
  current_value: string;
  is_missing: boolean;
};

export type IdentitySyncStatus = {
  in_sync: boolean;
  mismatch_count: number;
  mismatches: IdentitySyncMismatch[];
};

export type IdentitySyncResult = {
  updated_public: string[];
  updated_print: string[];
  identity_sync_status: IdentitySyncStatus;
  message: string;
};

export async function syncBusinessIdentity(payload: {
  target?: "public" | "print" | "all";
  overwrite?: boolean;
} = {}): Promise<IdentitySyncResult> {
  return apiFetch<IdentitySyncResult>("/admin/business-profile/sync-identity/", {
    method: "POST",
    body: {
      target: payload.target ?? "all",
      overwrite: Boolean(payload.overwrite),
    },
  });
}

export type MessagingGatewaySettings = {
  id?: number;
  otp_delivery_backend: "auto" | "sms" | "email" | "sms_email" | "console";
  otp_allow_email_fallback: boolean;
  sms_gateway_provider: "disabled" | "console" | "http_json";
  sms_gateway_url: string;
  has_sms_token: boolean;
  sms_sender_id: string;
  whatsapp_gateway_url: string;
  has_whatsapp_token: boolean;
  timeout_seconds: number;
  is_enabled: boolean;
  is_active: boolean;
  last_test_at?: string | null;
  last_test_success?: boolean | null;
  last_test_message?: string;
  updated_at?: string;
};

export type MessagingGatewayUpdatePayload = Partial<{
  otp_delivery_backend: MessagingGatewaySettings["otp_delivery_backend"];
  otp_allow_email_fallback: boolean;
  sms_gateway_provider: MessagingGatewaySettings["sms_gateway_provider"];
  sms_gateway_url: string;
  sms_gateway_token: string;
  clear_sms_token: boolean;
  sms_sender_id: string;
  whatsapp_gateway_url: string;
  whatsapp_gateway_token: string;
  clear_whatsapp_token: boolean;
  timeout_seconds: number;
  is_enabled: boolean;
}>;

export async function getMessagingGatewaySettings(): Promise<MessagingGatewaySettings> {
  const res = await apiFetch<{ settings: MessagingGatewaySettings }>("/admin/business-setup/messaging-gateway/");
  return res.settings;
}

export async function saveMessagingGatewaySettings(
  payload: MessagingGatewayUpdatePayload
): Promise<MessagingGatewaySettings> {
  const res = await apiFetch<{ settings: MessagingGatewaySettings; message: string }>(
    "/admin/business-setup/messaging-gateway/",
    { method: "POST", body: payload }
  );
  return res.settings;
}

export async function testMessagingGatewaySettings(): Promise<{
  success: boolean;
  message: string;
  settings: MessagingGatewaySettings;
}> {
  return apiFetch("/admin/business-setup/messaging-gateway/test/", { method: "POST" });
}

export type PolicyGovernanceSeedResult = { status: string; seed_result?: Record<string, unknown>; public_published?: number; internal_accepted?: number; skipped?: number; errors?: string[]; safety_contract?: string };
export async function previewSeedPolicyGovernance(): Promise<Record<string, unknown>> { return apiFetch<Record<string, unknown>>("/admin/setup/seed-policy-governance/"); }
export async function seedAndPublishPolicyGovernance(): Promise<PolicyGovernanceSeedResult> { return apiFetch<PolicyGovernanceSeedResult>("/admin/setup/seed-policy-governance/", { method: "POST" }); }
