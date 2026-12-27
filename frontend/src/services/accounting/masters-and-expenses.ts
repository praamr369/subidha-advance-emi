import { apiFetch } from "@/lib/api";
import { buildQuery } from "./shared";
import type { AccountingPaginatedResponse, ChartOfAccount, FinanceAccount, ChartOfAccountDetail, FinanceAccountDetail, AccountingEditabilityEnvelope, JournalEntryLine, JournalEntry, Vendor, VendorOperationalSummary, RecurringExpenseSetup, ExpenseVoucher, AccountingActionResponse, AccountingSetupHealthResponse, AccountingSetupDefaultsPreviewResponse, AccountingSetupDefaultsApplyResponse } from "./types";

export function getAccountingSetupHealth(opts?: { signal?: AbortSignal }) {
  return apiFetch<AccountingSetupHealthResponse>("/admin/accounting/setup-health/", { signal: opts?.signal });
}

export function previewAccountingSetupDefaults() {
  return apiFetch<AccountingSetupDefaultsPreviewResponse>("/admin/accounting/setup-defaults/preview/", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function applyAccountingSetupDefaults(payload: { confirm: true }) {
  return apiFetch<AccountingSetupDefaultsApplyResponse>("/admin/accounting/setup-defaults/apply/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}


export function listChartOfAccounts(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<ChartOfAccount>>(
    `/accounting/chart-of-accounts/${buildQuery(params)}`
  );
}

export function createChartOfAccount(payload: Partial<ChartOfAccount>) {
  return apiFetch<ChartOfAccount>("/accounting/chart-of-accounts/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getChartOfAccount(id: number) {
  return apiFetch<ChartOfAccountDetail>(`/accounting/chart-of-accounts/${id}/`);
}

export function updateChartOfAccount(id: number, payload: Partial<ChartOfAccount>) {
  return apiFetch<ChartOfAccountDetail>(`/accounting/chart-of-accounts/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function getChartOfAccountEditability(id: number) {
  return apiFetch<AccountingEditabilityEnvelope<ChartOfAccountDetail>>(
    `/accounting/chart-of-accounts/${id}/editability/`
  );
}

export function listFinanceAccounts(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<FinanceAccount>>(
    `/accounting/finance-accounts/${buildQuery(params)}`
  );
}

export function createFinanceAccount(payload: Partial<FinanceAccount>) {
  return apiFetch<FinanceAccount>("/accounting/finance-accounts/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getFinanceAccount(id: number) {
  return apiFetch<FinanceAccountDetail>(`/accounting/finance-accounts/${id}/`);
}

export function updateFinanceAccount(id: number, payload: Partial<FinanceAccount>) {
  return apiFetch<FinanceAccountDetail>(`/accounting/finance-accounts/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function getFinanceAccountEditability(id: number) {
  return apiFetch<AccountingEditabilityEnvelope<FinanceAccountDetail>>(
    `/accounting/finance-accounts/${id}/editability/`
  );
}

export function listJournalEntries(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<JournalEntry>>(
    `/accounting/journal-entries/${buildQuery(params)}`
  );
}

export function createManualJournalEntry(payload: {
  entry_date: string;
  entry_type: "MANUAL";
  memo?: string;
  lines: JournalEntryLine[];
}) {
  return apiFetch<JournalEntry>("/accounting/journal-entries/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function postJournalEntry(id: number) {
  return apiFetch<AccountingActionResponse<{ journal_entry: JournalEntry }>>(
    `/accounting/journal-entries/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function voidJournalEntry(id: number, reason: string) {
  return apiFetch<AccountingActionResponse<{ journal_entry: JournalEntry }>>(
    `/accounting/journal-entries/${id}/void/`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  );
}

export function listVendors(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<Vendor>>(
    `/accounting/vendors/${buildQuery(params)}`
  );
}

export function createVendor(payload: Partial<Vendor>) {
  return apiFetch<Vendor>("/accounting/vendors/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateVendor(id: number, payload: Partial<Vendor>) {
  return apiFetch<Vendor>(`/accounting/vendors/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function getVendorOperationalSummary(id: number) {
  return apiFetch<VendorOperationalSummary>(
    `/accounting/vendors/${id}/operational-summary/`
  );
}

export function listExpenses(params: Record<string, string | number | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<ExpenseVoucher>>(
    `/accounting/expenses/${buildQuery(params)}`
  );
}

export function createExpenseVoucher(payload: Partial<ExpenseVoucher>) {
  return apiFetch<ExpenseVoucher>("/accounting/expenses/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function approveExpenseVoucher(id: number) {
  return apiFetch<AccountingActionResponse<{ expense: ExpenseVoucher }>>(
    `/accounting/expenses/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postExpenseVoucher(id: number) {
  return apiFetch<AccountingActionResponse<{ expense: ExpenseVoucher }>>(
    `/accounting/expenses/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function listRecurringExpenses(params: Record<string, string | number | boolean | undefined | null> = {}) {
  return apiFetch<AccountingPaginatedResponse<RecurringExpenseSetup>>(
    `/accounting/recurring-expenses/${buildQuery(params)}`
  );
}

export function createRecurringExpense(payload: Partial<RecurringExpenseSetup>) {
  return apiFetch<RecurringExpenseSetup>("/accounting/recurring-expenses/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateRecurringExpense(id: number, payload: Partial<RecurringExpenseSetup>) {
  return apiFetch<RecurringExpenseSetup>(`/accounting/recurring-expenses/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function toggleRecurringExpenseActive(id: number) {
  return apiFetch<RecurringExpenseSetup>(`/accounting/recurring-expenses/${id}/toggle-active/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function generateRecurringExpenseVoucher(id: number, payload?: { expense_date?: string; bill_no?: string; notes?: string }) {
  return apiFetch<{ created: boolean; voucher: ExpenseVoucher }>(`/accounting/recurring-expenses/${id}/generate-voucher/`, {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

