import { apiFetch } from "@/lib/api";
import { downloadAuthenticatedFile } from "@/lib/export/auth-download";
import { buildQuery } from "./shared";
import type { AccountingPaginatedResponse, MoneyMovement, AccountingActionResponse, TrialBalanceReport, ProfitLossReport, BalanceSheetReport, GeneralLedgerReport, CashbookReport, TaxInvoice, GstNote, ExportPackJob, AccountingPeriodStatus, FinancialYear, AccountingPeriod, PostingLock, AccountingPeriodReadiness, AssetCategory, Asset, DepreciationRun, AccountingPurchaseBill, VendorSettlement, AccountingBridgePosting, FinanceBookReport, SalesBookRow, PurchaseBookRow, SimpleBookReport, BridgeRunResponse, Phase3BridgeRunResponse } from "./types";

export function listMoneyMovements(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<MoneyMovement>>(
    `/accounting/money-movements/${buildQuery(params)}`
  );
}

export function createMoneyMovement(payload: Partial<MoneyMovement>) {
  return apiFetch<MoneyMovement>("/accounting/money-movements/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function postMoneyMovement(id: number) {
  return apiFetch<AccountingActionResponse<{ money_movement: MoneyMovement }>>(
    `/accounting/money-movements/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function getTrialBalance(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<TrialBalanceReport>(
    `/accounting/reports/trial-balance/${buildQuery(params)}`
  );
}

export function getProfitLoss(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<ProfitLossReport>(
    `/accounting/reports/profit-loss/${buildQuery(params)}`
  );
}

export function getBalanceSheet(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<BalanceSheetReport>(
    `/accounting/reports/balance-sheet/${buildQuery(params)}`
  );
}

export function getGeneralLedger(params: Record<string, string | number | undefined | null>) {
  return apiFetch<GeneralLedgerReport>(
    `/accounting/reports/general-ledger/${buildQuery(params)}`
  );
}

export function getCashbook(params: Record<string, string | number | undefined | null>) {
  return apiFetch<CashbookReport>(
    `/accounting/reports/cashbook/${buildQuery(params)}`
  );
}

export function listTaxInvoices(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<TaxInvoice>>(
    `/accounting/tax-invoices/${buildQuery(params)}`
  );
}

export function createTaxInvoice(payload: Partial<TaxInvoice>) {
  return apiFetch<TaxInvoice>("/accounting/tax-invoices/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function approveTaxInvoice(id: number) {
  return apiFetch<AccountingActionResponse<{ tax_invoice: TaxInvoice }>>(
    `/accounting/tax-invoices/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postTaxInvoice(id: number) {
  return apiFetch<AccountingActionResponse<{ tax_invoice: TaxInvoice }>>(
    `/accounting/tax-invoices/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function cancelTaxInvoice(id: number, reason: string) {
  return apiFetch<AccountingActionResponse<{ tax_invoice: TaxInvoice }>>(
    `/accounting/tax-invoices/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function listCreditNotes(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<GstNote>>(
    `/accounting/credit-notes/${buildQuery(params)}`
  );
}

export function createCreditNote(payload: Partial<GstNote>) {
  return apiFetch<GstNote>("/accounting/credit-notes/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function approveCreditNote(id: number) {
  return apiFetch<AccountingActionResponse<{ credit_note: GstNote }>>(
    `/accounting/credit-notes/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postCreditNote(id: number) {
  return apiFetch<AccountingActionResponse<{ credit_note: GstNote }>>(
    `/accounting/credit-notes/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function cancelCreditNote(id: number, reason: string) {
  return apiFetch<AccountingActionResponse<{ credit_note: GstNote }>>(
    `/accounting/credit-notes/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function listDebitNotes(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<GstNote>>(
    `/accounting/debit-notes/${buildQuery(params)}`
  );
}

export function createDebitNote(payload: Partial<GstNote>) {
  return apiFetch<GstNote>("/accounting/debit-notes/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function approveDebitNote(id: number) {
  return apiFetch<AccountingActionResponse<{ debit_note: GstNote }>>(
    `/accounting/debit-notes/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postDebitNote(id: number) {
  return apiFetch<AccountingActionResponse<{ debit_note: GstNote }>>(
    `/accounting/debit-notes/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function cancelDebitNote(id: number, reason: string) {
  return apiFetch<AccountingActionResponse<{ debit_note: GstNote }>>(
    `/accounting/debit-notes/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function listItrExportPacks() {
  return apiFetch<ExportPackJob[]>("/accounting/exports/itr-pack/");
}

export function listGstExportPacks() {
  return apiFetch<ExportPackJob[]>("/accounting/exports/gst-pack/");
}

export function createItrExportPack(payload: {
  financial_year?: string;
  start_date?: string;
  end_date?: string;
}) {
  return apiFetch<ExportPackJob>("/accounting/exports/itr-pack/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function createGstExportPack(payload: {
  financial_year?: string;
  start_date?: string;
  end_date?: string;
}) {
  return apiFetch<ExportPackJob>("/accounting/exports/gst-pack/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getItrExportPack(id: number) {
  return apiFetch<ExportPackJob>(`/accounting/exports/itr-pack/${id}/`);
}

export async function downloadItrExportPack(id: number): Promise<void> {
  return downloadAuthenticatedFile(
    `/accounting/exports/itr-pack/${id}/download/`,
    `itr-pack-${id}.zip`
  );
}

export function runAccountingBridge(payload: {
  start_date: string;
  end_date: string;
  purposes?: string[];
  dry_run?: boolean;
}) {
  return apiFetch<BridgeRunResponse>("/accounting/bridges/run/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listFinancialYears(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<FinancialYear>>(
    `/accounting/financial-years/${buildQuery(params)}`
  );
}

export function createFinancialYear(payload: {
  code: string;
  name: string;
  start_date: string;
  end_date: string;
  notes?: string;
}) {
  return apiFetch<FinancialYear>("/accounting/financial-years/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function activateFinancialYear(id: number) {
  return apiFetch<AccountingActionResponse<{ financial_year: FinancialYear }>>(
    `/accounting/financial-years/${id}/activate/`,
    { method: "POST" }
  );
}

export function generateAccountingPeriods(financialYearId: number) {
  return apiFetch<
    AccountingActionResponse<{
      financial_year: FinancialYear;
      periods: AccountingPeriod[];
      created_count: number;
    }>
  >(`/accounting/financial-years/${financialYearId}/generate-periods/`, {
    method: "POST",
  });
}

export function listAccountingPeriods(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<AccountingPeriod>>(
    `/accounting/periods/${buildQuery(params)}`
  );
}

export function createAccountingPeriod(payload: Partial<AccountingPeriod>) {
  return apiFetch<AccountingPeriod>("/accounting/periods/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function lockAccountingPeriod(id: number, reason = "") {
  return apiFetch<AccountingActionResponse<{ period: AccountingPeriod }>>(
    `/accounting/periods/${id}/lock/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function updateAccountingPeriodStatus(id: number, status: AccountingPeriodStatus, reason = "") {
  return apiFetch<AccountingActionResponse<{ period: AccountingPeriod }>>(
    `/accounting/periods/${id}/status/`,
    {
      method: "POST",
      body: JSON.stringify({ status, reason }),
    }
  );
}

export function unlockAccountingPeriod(id: number, reason = "") {
  return apiFetch<AccountingActionResponse<{ period: AccountingPeriod }>>(
    `/accounting/periods/${id}/unlock/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function closeAccountingPeriod(id: number, reason = "") {
  return updateAccountingPeriodStatus(id, "CLOSED", reason);
}

export function reopenAccountingPeriod(id: number, reason = "") {
  return apiFetch<AccountingActionResponse<{ period: AccountingPeriod }>>(
    `/accounting/periods/${id}/reopen/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export type BulkLockOpenResult = { locked_count: number; error_count: number; locked: { id: number; code: string; updated: boolean }[]; errors: { id: number; code: string; error: string }[] };
export function bulkLockOpenPeriods(financialYearId?: number, reason = "Bulk lock from admin accounting cockpit.", excludeCurrentPeriod = true) {
  return apiFetch<BulkLockOpenResult>("/accounting/periods/bulk-lock-open/", {
    method: "POST",
    body: JSON.stringify({ reason, exclude_current_period: excludeCurrentPeriod, ...(financialYearId ? { financial_year_id: financialYearId } : {}) }),
  });
}

export type CurrentPeriodStatusResult = { current_period: AccountingPeriod | null; posting_open: boolean; message: string };
export function getCurrentPeriodStatus() {
  return apiFetch<CurrentPeriodStatusResult>("/accounting/periods/current-period-status/");
}
export function reopenCurrentPeriod(reason = "Reopen current period to restore posting readiness.") {
  return apiFetch<{ detail: string; reopened: boolean; period?: AccountingPeriod }>("/accounting/periods/reopen-current/", {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export function getAccountingPeriodsReadiness() {
  return apiFetch<AccountingPeriodReadiness>("/accounting/periods/readiness/");
}

export function listPostingLocks(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<PostingLock>>(
    `/accounting/locks/${buildQuery(params)}`
  );
}

export function listAccountingBridgePostings(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<AccountingBridgePosting>>(
    `/accounting/bridge-postings/${buildQuery(params)}`
  );
}

export function createPostingLock(payload: { lock_date: string; reason?: string }) {
  return apiFetch<PostingLock>("/accounting/locks/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function removePostingLock(id: number) {
  return apiFetch<PostingLock>(`/accounting/locks/${id}/`, {
    method: "DELETE",
  });
}

export function listAssetCategories(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<AssetCategory>>(
    `/accounting/assets/categories/${buildQuery(params)}`
  );
}

export function createAssetCategory(payload: Partial<AssetCategory>) {
  return apiFetch<AssetCategory>("/accounting/assets/categories/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listAssets(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<Asset>>(
    `/accounting/assets/${buildQuery(params)}`
  );
}

export function createAsset(payload: Partial<Asset>) {
  return apiFetch<Asset>("/accounting/assets/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function listDepreciationRuns(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<DepreciationRun>>(
    `/accounting/depreciation/runs/${buildQuery(params)}`
  );
}

export function createDepreciationRun(payload: Partial<DepreciationRun>) {
  return apiFetch<DepreciationRun>("/accounting/depreciation/runs/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runDepreciation(id: number) {
  return apiFetch<AccountingActionResponse<{ depreciation_run: DepreciationRun }>>(
    `/accounting/depreciation/runs/${id}/run/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postDepreciation(id: number) {
  return apiFetch<AccountingActionResponse<{ depreciation_run: DepreciationRun }>>(
    `/accounting/depreciation/runs/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function cancelDepreciation(id: number, reason = "") {
  return apiFetch<AccountingActionResponse<{ depreciation_run: DepreciationRun }>>(
    `/accounting/depreciation/runs/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function listPurchaseBills(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<AccountingPurchaseBill>>(
    `/accounting/purchase-bills/${buildQuery(params)}`
  );
}

export function createPurchaseBill(payload: Partial<AccountingPurchaseBill>) {
  return apiFetch<AccountingPurchaseBill>("/accounting/purchase-bills/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updatePurchaseBill(id: number, payload: Partial<AccountingPurchaseBill>) {
  return apiFetch<AccountingPurchaseBill>(`/accounting/purchase-bills/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function approvePurchaseBill(id: number) {
  return apiFetch<AccountingActionResponse<{ purchase_bill: AccountingPurchaseBill }>>(
    `/accounting/purchase-bills/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postPurchaseBill(id: number) {
  return apiFetch<AccountingActionResponse<{ purchase_bill: AccountingPurchaseBill }>>(
    `/accounting/purchase-bills/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function cancelPurchaseBill(id: number, reason = "") {
  return apiFetch<AccountingActionResponse<{ purchase_bill: AccountingPurchaseBill }>>(
    `/accounting/purchase-bills/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function listVendorSettlements(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<VendorSettlement>>(
    `/accounting/vendor-settlements/${buildQuery(params)}`
  );
}

export function createVendorSettlement(payload: Partial<VendorSettlement>) {
  return apiFetch<VendorSettlement>("/accounting/vendor-settlements/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function postVendorSettlement(id: number) {
  return apiFetch<AccountingActionResponse<{ vendor_settlement: VendorSettlement }>>(
    `/accounting/vendor-settlements/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function cancelVendorSettlement(id: number, reason = "") {
  return apiFetch<AccountingActionResponse<{ vendor_settlement: VendorSettlement }>>(
    `/accounting/vendor-settlements/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function getCashBook(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<FinanceBookReport>(`/accounting/books/cash/${buildQuery(params)}`);
}

export function getBankBook(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<FinanceBookReport>(`/accounting/books/bank/${buildQuery(params)}`);
}

export function getUpiBook(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<FinanceBookReport>(`/accounting/books/upi/${buildQuery(params)}`);
}

export function getSalesBook(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<SimpleBookReport<SalesBookRow>>(`/accounting/books/sales/${buildQuery(params)}`);
}

export function getPurchaseBook(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<SimpleBookReport<PurchaseBookRow>>(`/accounting/books/purchase/${buildQuery(params)}`);
}

export function runRetailSaleBridge(payload: {
  start_date: string;
  end_date: string;
  dry_run?: boolean;
}) {
  return apiFetch<Phase3BridgeRunResponse>("/accounting/bridges/run-retail-sale/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runInventoryPostingBridge(payload: {
  start_date: string;
  end_date: string;
  dry_run?: boolean;
}) {
  return apiFetch<Phase3BridgeRunResponse>("/accounting/bridges/run-inventory-posting/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runEmiSubscriptionBridge(payload: {
  start_date: string;
  end_date: string;
  dry_run?: boolean;
}) {
  return apiFetch<Phase3BridgeRunResponse>("/accounting/bridges/run-emi-subscription/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runEmiPaymentBridge(payload: {
  start_date: string;
  end_date: string;
  dry_run?: boolean;
}) {
  return apiFetch<Phase3BridgeRunResponse>("/accounting/bridges/run-emi-payment/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runEmiWaiverBridge(payload: {
  start_date: string;
  end_date: string;
  dry_run?: boolean;
}) {
  return apiFetch<Phase3BridgeRunResponse>("/accounting/bridges/run-emi-waiver/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function runCommissionSettlementBridge(payload: {
  start_date: string;
  end_date: string;
  dry_run?: boolean;
}) {
  return apiFetch<Phase3BridgeRunResponse>("/accounting/bridges/run-commission-settlement/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// P4D Close Cockpit
// ─────────────────────────────────────────────────────────────────────────────

export type CloseCockpitSection = {
  status: string;
  deferred?: boolean;
  message?: string;
  [key: string]: unknown;
};

export type CloseCockpitBlocker = {
  key: string;
  severity: "CRITICAL" | "WARNING" | "INFO";
  title: string;
  description: string;
  action_url?: string;
  source_area: string;
};

export type CloseCockpitActionItem = {
  key: string;
  severity: "CRITICAL" | "WARNING" | "INFO";
  title: string;
  description: string;
  source_area: string;
  count: number;
  deferred: boolean;
  action_url?: string;
};

export type CloseCockpitPeriodState = {
  year: number;
  month: number;
  period_start: string;
  period_end: string;
  period_code: string | null;
  period_id: number | null;
  status: string | null;
  is_locked: boolean;
  is_closed: boolean;
};

export type CloseCockpitPeriodLock = {
  period_exists: boolean;
  period_id: number | null;
  period_code: string | null;
  status: string | null;
  is_locked: boolean;
  is_closed: boolean;
  lock_allowed: boolean;
  lock_blockers: string[];
  manual_lock_required: boolean;
  existing_lock_endpoint: string;
};

export type CloseCockpitPayload = {
  period: { year: number; month: number };
  as_of: string;
  overall_status: "OK" | "INFO" | "WARNING" | "CRITICAL";
  can_close: boolean;
  can_lock: boolean;
  period_state: CloseCockpitPeriodState;
  sections: {
    month_end: CloseCockpitSection;
    financial_intelligence: CloseCockpitSection;
    trial_balance: CloseCockpitSection;
    liability_reconciliation: CloseCockpitSection;
    period_lock: CloseCockpitPeriodLock;
  };
  blockers: CloseCockpitBlocker[];
  warnings: CloseCockpitBlocker[];
  action_items: CloseCockpitActionItem[];
  metadata: { generated_at: string; read_only: boolean; note: string };
};

export function getAccountingCloseCockpit(
  params: { year?: number; month?: number; as_of?: string } = {}
) {
  const qs = new URLSearchParams();
  if (params.year != null) qs.set("year", String(params.year));
  if (params.month != null) qs.set("month", String(params.month));
  if (params.as_of) qs.set("as_of", params.as_of);
  const query = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<CloseCockpitPayload>(`/admin/accounting/close-cockpit/${query}`);
}

export function runPayoutBatchBridge(payload: {
  start_date: string;
  end_date: string;
  dry_run?: boolean;
}) {
  return apiFetch<Phase3BridgeRunResponse>("/accounting/bridges/run-payout-batch/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ─── P4E Export-Ready Accounting Reports ─────────────────────────────────────

export type AccountingExportRow = Record<string, string | number | boolean>;

export type AccountingExportPayload = {
  report_key: string;
  period: { year: number; month: number };
  as_of: string;
  columns: string[];
  rows: AccountingExportRow[];
  totals: Record<string, string | number | boolean>;
  warnings: string[];
  metadata: Record<string, unknown>;
};

export type AccountingExportReportMeta = {
  key: string;
  title: string;
  description: string;
  endpoint: string;
  formats: string[];
};

export type AccountingExportIndex = {
  report_key: string;
  period: { year: number; month: number };
  as_of: string;
  period_start: string;
  period_end: string;
  reports: AccountingExportReportMeta[];
  metadata: Record<string, unknown>;
};

function _exportQuery(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
  format?: string;
  include_draft?: boolean;
  limit?: number | null;
}): string {
  const qs = new URLSearchParams();
  if (params.year != null) qs.set("year", String(params.year));
  if (params.month != null) qs.set("month", String(params.month));
  if (params.as_of) qs.set("as_of", params.as_of);
  if (params.format) qs.set("export_format", params.format);
  if (params.include_draft) qs.set("include_draft", "true");
  if (params.limit != null) qs.set("limit", String(params.limit));
  const s = qs.toString();
  return s ? `?${s}` : "";
}

export function fetchAccountingExportIndex(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
} = {}) {
  return apiFetch<AccountingExportIndex>(
    `/admin/accounting/exports/${_exportQuery(params)}`
  );
}

export function fetchTrialBalanceExport(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
} = {}) {
  return apiFetch<AccountingExportPayload>(
    `/admin/accounting/exports/trial-balance/${_exportQuery(params)}`
  );
}

export function fetchJournalExport(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
  include_draft?: boolean;
  limit?: number | null;
} = {}) {
  return apiFetch<AccountingExportPayload>(
    `/admin/accounting/exports/journals/${_exportQuery(params)}`
  );
}

export function fetchLedgerExport(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
} = {}) {
  return apiFetch<AccountingExportPayload>(
    `/admin/accounting/exports/ledgers/${_exportQuery(params)}`
  );
}

export function fetchReceivablesExport(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
} = {}) {
  return apiFetch<AccountingExportPayload>(
    `/admin/accounting/exports/receivables/${_exportQuery(params)}`
  );
}

export function fetchLiabilityExport(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
} = {}) {
  return apiFetch<AccountingExportPayload>(
    `/admin/accounting/exports/liabilities/${_exportQuery(params)}`
  );
}

export function fetchBridgeAuditExport(params: {
  year?: number | null;
  month?: number | null;
  as_of?: string | null;
  limit?: number | null;
} = {}) {
  return apiFetch<AccountingExportPayload>(
    `/admin/accounting/exports/bridge-audit/${_exportQuery(params)}`
  );
}

export async function downloadAccountingExportCsv(
  reportKey: "trial-balance" | "journals" | "ledgers" | "receivables" | "liabilities" | "bridge-audit",
  params: {
    year?: number | null;
    month?: number | null;
    as_of?: string | null;
    include_draft?: boolean;
  } = {}
): Promise<void> {
  const query = _exportQuery({ ...params, format: "csv" });
  const period = params.year && params.month
    ? `${params.year}-${String(params.month).padStart(2, "0")}`
    : "export";
  return downloadAuthenticatedFile(
    `/admin/accounting/exports/${reportKey}/${query}`,
    `${reportKey}-${period}.csv`
  );
}

export async function downloadCaMonthEndPack(year: number, month: number): Promise<void> {
  const period = `${year}_${String(month).padStart(2, "0")}`;
  return downloadAuthenticatedFile(
    `/admin/accounting/exports/ca-monthly-pack/?year=${year}&month=${month}`,
    `Subidha_CA_Pack_${period}.zip`
  );
}


// ── Fixed assets ──────────────────────────────────────────────────────────────

export type FixedAsset = {
  id: number
  name: string
  asset_code?: string | null
  asset_class?: string | null
  purchase_date?: string | null
  purchase_cost?: string | number | null
  accumulated_depreciation?: string | number | null
  book_value?: string | number | null
  status?: string | null
  notes?: string | null
}

export async function listFixedAssets(params?: {
  page?: number
  page_size?: number
  search?: string
}): Promise<AccountingPaginatedResponse<FixedAsset>> {
  const qs = new URLSearchParams()
  if (params?.page) qs.set('page', String(params.page))
  if (params?.page_size) qs.set('page_size', String(params.page_size))
  if (params?.search) qs.set('search', params.search)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return apiFetch<AccountingPaginatedResponse<FixedAsset>>(`/admin/accounting/assets/${suffix}`)
}

export async function createFixedAsset(payload: Partial<FixedAsset>): Promise<FixedAsset> {
  return apiFetch<FixedAsset>('/admin/accounting/assets/', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

// Solopreneur Endpoints
export type LedgerHealthCheck = {
  key: string;
  label?: string;
  status?: "OK" | "INFO" | "WARNING" | "CRITICAL";
  passed?: boolean;
  count?: number;
  message?: string;
  metadata?: Record<string, unknown>;
};

export type LedgerHealthResponse = {
  status: "OK" | "WARNING";
  is_balanced: boolean;
  total_debit: string;
  total_credit: string;
  difference: string;
  checks: LedgerHealthCheck[];
};

export async function fetchSolopreneurLedgerHealth(refresh: boolean = false): Promise<LedgerHealthResponse> {
  const endpoint = refresh ? "/admin/accounting/ledger-health/?refresh=1" : "/admin/accounting/ledger-health/";
  return apiFetch<LedgerHealthResponse>(endpoint);
}

export type SolopreneurCloseResponse = {
  status: "SUCCESS" | "PARTIAL_SUCCESS";
  processed: number;
  errors: number;
  details: unknown;
};

export async function postSolopreneurDailyClose(as_of?: string): Promise<SolopreneurCloseResponse> {
  return apiFetch<SolopreneurCloseResponse>("/admin/accounting/solopreneur-close/", {
    method: "POST",
    body: JSON.stringify({ as_of }),
  });
}
