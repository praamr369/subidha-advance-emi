// Shared Accounting TypeScript definitions

export type AccountingPaginatedResponse<T> = {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
};

export type ChartOfAccount = {
  id: number;
  code: string;
  name: string;
  account_type: "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";
  parent?: number | null;
  parent_code?: string | null;
  is_active: boolean;
  allow_manual_posting: boolean;
  system_code?: string | null;
  is_legacy?: boolean;
  legacy_reason?: string;
  superseded_by?: number | null;
  superseded_by_code?: string | null;
  superseded_by_name?: string | null;
  notes?: string;
  created_at?: string;
  updated_at?: string;
};

export type FinanceAccount = {
  id: number;
  name: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  kind: "CASH" | "BANK" | "UPI";
  chart_account: number;
  chart_account_code?: string;
  chart_account_name?: string;
  mapped_chart_account_id?: number | null;
  mapped_chart_account_code?: string | null;
  mapped_chart_account_name?: string | null;
  mapped_chart_account_type?: string | null;
  mapped_chart_account_is_posting?: boolean | null;
  collection_ready?: boolean;
  collection_blocker_reason?: string | null;
  recommended_action?: string | null;
  opening_balance: string;
  opening_balance_locked?: boolean;
  opening_balance_set_at?: string | null;
  is_active: boolean;
  is_real_settlement_account?: boolean;
  bank_last4?: string;
  upi_handle?: string;
  notes?: string;
  collection_scope?: "COUNTER_CASH" | "UNIFIED_DIGITAL" | string;
  counter_id?: number | null;
  counter_code?: string | null;
  counter_name?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type AccountingMasterEditability = {
  can_edit: boolean;
  editable_fields: string[];
  locked_fields: Record<string, string>;
  can_deactivate: boolean;
  deactivate_reason?: string | null;
  can_change_parent?: boolean | null;
  parent_change_reason?: string | null;
  can_change_chart_account?: boolean | null;
  chart_account_change_reason?: string | null;
  usage_summary?: Record<string, boolean | string | number | null>;
};

export type ChartOfAccountDetail = ChartOfAccount & {
  parent_name?: string | null;
  child_count?: number;
  finance_account_count?: number;
  editability: AccountingMasterEditability;
};

export type FinanceAccountDetail = FinanceAccount & {
  editability: AccountingMasterEditability;
};

export type AccountingEditabilityEnvelope<T> = {
  success: boolean;
  data: T;
  editability: AccountingMasterEditability;
};

export type JournalEntryLine = {
  id?: number;
  chart_account: number;
  chart_account_code?: string;
  chart_account_name?: string;
  description?: string;
  debit_amount: string;
  credit_amount: string;
};

export type JournalEntry = {
  id: number;
  entry_no: string;
  entry_date: string;
  entry_type: "MANUAL" | "EXPENSE" | "SALARY" | "MONEY_MOVEMENT" | "SYSTEM_BRIDGE";
  status: "DRAFT" | "POSTED" | "VOID";
  memo?: string;
  voucher_type?: string | null;
  source_type?: string | null;
  source_reference?: string | null;
  source_model?: string | null;
  source_id?: string | null;
  financial_year?: number | null;
  financial_year_code?: string | null;
  financial_year_name?: string | null;
  accounting_period?: number | null;
  accounting_period_code?: string | null;
  accounting_period_name?: string | null;
  accounting_period_status?: "OPEN" | "LOCKED" | "CLOSED" | string | null;
  approved_by?: number | null;
  approved_by_username?: string | null;
  approved_at?: string | null;
  posted_by?: number | null;
  posted_by_username?: string | null;
  posted_at?: string | null;
  void_reason?: string;
  lines: JournalEntryLine[];
  created_at?: string;
  updated_at?: string;
};

export type Vendor = {
  id: number;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  gstin?: string | null;
  state_code?: string | null;
  state_name?: string | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
};

export type VendorOperationalPurchaseBill = {
  id: number;
  bill_no: string;
  bill_date: string;
  status: string;
  branch_id?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  finance_account_id?: number | null;
  finance_account_name?: string | null;
  grand_total: string;
  settled_amount: string;
  outstanding_amount: string;
};

export type VendorOperationalSettlement = {
  id: number;
  settlement_no: string;
  settlement_date: string;
  status: string;
  amount: string;
  reference_no?: string | null;
  branch_id?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  finance_account_id?: number | null;
  finance_account_name?: string | null;
  purchase_bill_id?: number | null;
  purchase_bill_no?: string | null;
};

export type VendorOperationalTimelineRow = {
  kind: "PURCHASE_BILL" | "SETTLEMENT";
  date: string;
  reference_no: string;
  status: string;
  amount: string;
  outstanding_amount?: string | null;
  linked_purchase_bill_id?: number | null;
};

export type VendorOperationalSummary = {
  vendor: {
    id: number;
    name: string;
    phone?: string | null;
    email?: string | null;
    is_active: boolean;
    gstin?: string | null;
  };
  summary: {
    purchase_bill_count: number;
    posted_purchase_bill_count: number;
    settlement_count: number;
    posted_settlement_count: number;
    posted_purchase_total: string;
    posted_settlement_total: string;
    outstanding_payable_total: string;
  };
  purchase_bills: {
    summary: {
      total_count: number;
      draft_count: number;
      approved_count: number;
      posted_count: number;
      cancelled_count: number;
      gross_total: string;
      posted_total: string;
    };
    rows: VendorOperationalPurchaseBill[];
  };
  settlements: {
    summary: {
      total_count: number;
      draft_count: number;
      posted_count: number;
      cancelled_count: number;
      gross_total: string;
      posted_total: string;
    };
    rows: VendorOperationalSettlement[];
  };
  timeline: VendorOperationalTimelineRow[];
};

export type RecurringExpenseSetup = {
  id: number;
  title: string;
  frequency: "MONTHLY" | "QUARTERLY" | "ANNUAL";
  expense_account: number;
  expense_account_code?: string;
  expense_account_name?: string;
  vendor?: number | null;
  vendor_name?: string | null;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  payment_mode: "CASH" | "UPI" | "BANK";
  finance_account?: number | null;
  finance_account_name?: string | null;
  gross_amount: string;
  tax_amount?: string | null;
  net_amount: string;
  recurring_day: number;
  is_active: boolean;
  notes?: string;
  last_voucher_date?: string | null;
  vouchers_count?: number;
  created_at?: string;
  updated_at?: string;
};

export type ExpenseVoucher = {
  id: number;
  voucher_no: string;
  expense_type?: "ONE_TIME" | "MONTHLY_RECURRING";
  recurring_setup?: number | null;
  recurring_setup_title?: string | null;
  expense_date: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  vendor?: number | null;
  vendor_name?: string | null;
  expense_account: number;
  expense_account_code?: string;
  expense_account_name?: string;
  gross_amount: string;
  tax_amount?: string | null;
  net_amount: string;
  payment_mode: "CASH" | "UPI" | "BANK";
  finance_account?: number | null;
  finance_account_name?: string | null;
  status: "DRAFT" | "APPROVED" | "POSTED" | "CANCELLED";
  bill_no?: string;
  bill_date?: string | null;
  notes?: string;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type EmployeeProfile = {
  id: number;
  employee_code: string;
  name: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  phone?: string;
  designation?: string;
  department?: string;
  joining_date: string;
  base_salary?: string | null;
  standard_daily_hours?: string;
  overtime_rate_per_hour?: string | null;
  is_active: boolean;
  notes?: string;
  compensation_components?: EmployeeCompensationComponent[];
  created_at?: string;
  updated_at?: string;
};

export type EmployeeCompensationComponent = {
  id?: number;
  component_name: string;
  component_type: "EARNING" | "DEDUCTION";
  amount: string;
  sort_order?: number;
  is_active?: boolean;
  notes?: string;
};

export type EmployeeAttendanceStatus =
  | "PRESENT"
  | "HALF_DAY"
  | "ABSENT"
  | "LEAVE";

export type EmployeeAttendance = {
  id: number;
  employee: number;
  employee_name?: string;
  employee_code?: string;
  employee_department?: string;
  attendance_date: string;
  status: EmployeeAttendanceStatus;
  worked_hours?: string;
  overtime_hours?: string;
  leave_request?: number | null;
  leave_request_no?: string | null;
  notes?: string;
  recorded_by?: number | null;
  recorded_by_username?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type PayrollPeriod = {
  id: number;
  code: string;
  year: number;
  month: number;
  start_date: string;
  end_date: string;
  status: "OPEN" | "CLOSED";
  closed_at?: string | null;
  closed_by?: number | null;
  closed_by_username?: string | null;
  close_reason?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
};

export type LeaveType = {
  id: number;
  code: string;
  name: string;
  is_paid: boolean;
  annual_allowance_days?: string | null;
  is_active: boolean;
  notes?: string;
  created_at?: string;
  updated_at?: string;
};

export type LeaveRequest = {
  id: number;
  request_no: string;
  employee: number;
  employee_name?: string;
  employee_code?: string;
  leave_type: number;
  leave_type_name?: string;
  start_date: string;
  end_date: string;
  day_count: string;
  status: "DRAFT" | "APPROVED" | "REJECTED" | "CANCELLED";
  reason?: string;
  notes?: string;
  approved_by?: number | null;
  approved_by_username?: string | null;
  approved_at?: string | null;
  rejected_by?: number | null;
  rejected_by_username?: string | null;
  rejected_at?: string | null;
  rejection_reason?: string;
  cancelled_by?: number | null;
  cancelled_by_username?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string;
  created_at?: string;
  updated_at?: string;
};

export type SalarySheetLine = {
  id: number;
  component_name: string;
  component_type: "EARNING" | "DEDUCTION";
  source_type: "BASE_SALARY" | "COMPONENT" | "OVERTIME" | "LEAVE_DEDUCTION" | "MANUAL";
  source_reference?: string;
  quantity?: string | null;
  rate?: string | null;
  amount: string;
  sort_order?: number;
  notes?: string;
};

export type SalarySheet = {
  id: number;
  employee: number;
  employee_name?: string;
  employee_code?: string;
  employee_phone?: string;
  employee_designation?: string;
  employee_department?: string;
  payroll_period?: number | null;
  payroll_period_code?: string | null;
  payroll_period_status?: "OPEN" | "CLOSED" | null;
  year: number;
  month: number;
  gross_amount: string;
  deductions_amount: string;
  net_amount: string;
  status: "DRAFT" | "APPROVED" | "POSTED" | "PAID_PARTIAL" | "PAID";
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  payment_total?: string;
  outstanding_amount?: string;
  lines?: SalarySheetLine[];
  auto_generate?: boolean;
  created_at?: string;
  updated_at?: string;
};

export type SalaryPayment = {
  id: number;
  salary_sheet: number;
  salary_sheet_employee_name?: string;
  salary_sheet_employee_code?: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  payment_date: string;
  amount: string;
  finance_account: number;
  finance_account_name?: string;
  reference_no?: string | null;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type EmployeeExpenseClaim = {
  id: number;
  claim_no: string;
  employee: number;
  employee_name?: string;
  employee_code?: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  claim_date: string;
  expense_date: string;
  category?: string;
  expense_account: number;
  expense_account_code?: string;
  expense_account_name?: string;
  claimed_amount: string;
  approved_amount: string;
  status: "DRAFT" | "APPROVED" | "POSTED" | "PAID_PARTIAL" | "PAID" | "REJECTED" | "CANCELLED";
  bill_no?: string;
  notes?: string;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  payment_total?: string;
  outstanding_amount?: string;
  payments?: EmployeeExpenseClaimPayment[];
  created_at?: string;
  updated_at?: string;
};

export type EmployeeExpenseClaimPayment = {
  id: number;
  expense_claim: number;
  expense_claim_no?: string;
  employee_name?: string;
  employee_code?: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  payment_date: string;
  amount: string;
  finance_account: number;
  finance_account_name?: string;
  reference_no?: string | null;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type AttendanceCalendarReport = {
  employee: {
    id: number;
    employee_code: string;
    name: string;
    department?: string;
  };
  year: number;
  month: number;
  days: Array<{
    date: string;
    status?: EmployeeAttendanceStatus | null;
    worked_hours: string;
    overtime_hours: string;
    notes?: string;
    leave_request_id?: number | null;
  }>;
  summary: {
    present_count: number;
    half_day_count: number;
    absent_count: number;
    leave_count: number;
    worked_hours: string;
    overtime_hours: string;
  };
};

export type StaffLedgerRow = {
  employee_id: number;
  employee_code: string;
  employee_name: string;
  entry_date: string;
  entry_kind: "SALARY_ACCRUAL" | "SALARY_PAYMENT" | "REIMBURSEMENT_ACCRUAL" | "REIMBURSEMENT_PAYMENT";
  source_type: string;
  source_reference: string;
  document_no?: string | null;
  debit_amount: string;
  credit_amount: string;
  notes?: string;
  running_balance: string;
  balance_side: "PAYABLE" | "RECEIVABLE";
};

export type StaffLedgerEmployeeSummary = {
  employee_id: number;
  employee_code: string;
  employee_name: string;
  closing_balance: string;
  balance_side: "PAYABLE" | "RECEIVABLE";
};

export type StaffLedgerReport = {
  employee_id?: number | null;
  rows: StaffLedgerRow[];
  employees: StaffLedgerEmployeeSummary[];
};

export type MoneyMovement = {
  id: number;
  movement_no: string;
  movement_date: string;
  from_finance_account: number;
  from_finance_account_name?: string;
  to_finance_account: number;
  to_finance_account_name?: string;
  amount: string;
  reference_no?: string | null;
  notes?: string;
  status: "DRAFT" | "POSTED" | "CANCELLED";
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type AccountingActionResponse<T> = {
  updated: boolean;
} & T;

export type TrialBalanceRow = {
  account_id: number;
  account_code: string;
  account_name: string;
  account_type: "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";
  debit_total: string;
  credit_total: string;
  balance: string;
  balance_side: "DR" | "CR";
};

export type TrialBalanceReport = {
  start_date: string | null;
  end_date: string | null;
  rows: TrialBalanceRow[];
  total_debits: string;
  total_credits: string;
  balanced: boolean;
};

export type ProfitLossRow = {
  account_id: number;
  account_code: string;
  account_name: string;
  amount: string;
};

export type ProfitLossReport = {
  start_date: string | null;
  end_date: string | null;
  income: ProfitLossRow[];
  expenses: ProfitLossRow[];
  income_total: string;
  expense_total: string;
  net_profit: string;
};

export type BalanceSheetRow = {
  account_id: number | null;
  account_code: string;
  account_name: string;
  balance: string;
};

export type BalanceSheetReport = {
  as_of: string;
  assets: BalanceSheetRow[];
  liabilities: BalanceSheetRow[];
  equity: BalanceSheetRow[];
  total_assets: string;
  total_liabilities: string;
  total_equity: string;
  balanced: boolean;
};

export type GeneralLedgerRow = {
  journal_entry_id: number;
  entry_no: string;
  entry_date: string;
  entry_type: string;
  voucher_type?: string | null;
  source_type?: string | null;
  source_reference?: string | null;
  memo?: string | null;
  source_model?: string | null;
  source_id?: string | null;
  description?: string | null;
  debit_amount: string;
  credit_amount: string;
  running_balance: string;
};

export type GeneralLedgerReport = {
  account: {
    id: number;
    code: string;
    name: string;
    account_type: string;
  };
  start_date: string | null;
  end_date: string | null;
  rows: GeneralLedgerRow[];
  closing_balance: string;
};

export type CashbookReport = {
  finance_account: {
    id: number;
    name: string;
    kind: string;
    chart_account_id: number;
    chart_account_code: string;
  };
} & GeneralLedgerReport;

export type TaxInvoiceLine = {
  id?: number;
  description: string;
  hsn_sac?: string;
  quantity?: string | null;
  taxable_value: string;
  gst_rate?: string;
  cgst_amount: string;
  sgst_amount: string;
  igst_amount: string;
  line_total: string;
};

export type TaxInvoice = {
  id: number;
  invoice_no?: string | null;
  invoice_date: string;
  doc_series?: number | null;
  doc_series_code?: string | null;
  doc_series_financial_year?: string | null;
  supplier_name: string;
  supplier_gstin?: string;
  supplier_address?: string;
  supplier_state_code?: string;
  recipient_name: string;
  recipient_address?: string;
  recipient_gstin?: string;
  place_of_supply_state_code?: string;
  supply_kind: "INTRA" | "INTER";
  subtotal_taxable: string;
  cgst_amount: string;
  sgst_amount: string;
  igst_amount: string;
  total_amount: string;
  status: "DRAFT" | "APPROVED" | "POSTED" | "CANCELLED";
  notes?: string;
  approved_by?: number | null;
  approved_by_username?: string | null;
  approved_at?: string | null;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  lines: TaxInvoiceLine[];
  created_at?: string;
  updated_at?: string;
};

export type GstNote = {
  id: number;
  note_no?: string | null;
  note_date: string;
  doc_series?: number | null;
  doc_series_code?: string | null;
  doc_series_financial_year?: string | null;
  original_invoice: number;
  original_invoice_no?: string | null;
  reason?: string;
  taxable_adjustment: string;
  tax_adjustment: string;
  total_adjustment: string;
  status: "DRAFT" | "APPROVED" | "POSTED" | "CANCELLED";
  approved_by?: number | null;
  approved_by_username?: string | null;
  approved_at?: string | null;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type ExportPackJob = {
  id: number;
  pack_type: "ITR_HANDOFF" | "GST_HANDOFF";
  financial_year: string;
  start_date?: string | null;
  end_date?: string | null;
  status: "QUEUED" | "RUNNING" | "DONE" | "FAILED";
  file_path?: string;
  created_by?: number | null;
  created_by_username?: string | null;
  error_message?: string;
  created_at?: string;
  updated_at?: string;
};

export type AccountingPeriodStatus = "OPEN" | "LOCKED" | "CLOSED";

export type FinancialYear = {
  id: number;
  code: string;
  name: string;
  start_date: string;
  end_date: string;
  is_active: boolean;
  activated_at?: string | null;
  activated_by?: number | null;
  activated_by_username?: string | null;
  notes?: string;
  created_at?: string;
  updated_at?: string;
};

export type AccountingPeriod = {
  id: number;
  code: string;
  label: string;
  name?: string;
  start_date: string;
  end_date: string;
  financial_year?: number | null;
  financial_year_code?: string | null;
  financial_year_name?: string | null;
  status?: AccountingPeriodStatus;
  is_locked: boolean;
  locked_at?: string | null;
  locked_by?: number | null;
  locked_by_username?: string | null;
  lock_reason?: string;
  created_at?: string;
  updated_at?: string;
};

export type PostingLock = {
  id: number;
  lock_date: string;
  reason?: string;
  locked_by?: number | null;
  locked_by_username?: string | null;
  locked_at?: string | null;
};

export type AccountingPeriodReadiness = {
  reference_date: string;
  active_financial_year: FinancialYear | null;
  current_period: AccountingPeriod | null;
  posting_lock: PostingLock | null;
  is_ready: boolean;
  errors: string[];
  warnings: string[];
};

export type AssetCategory = {
  id: number;
  code: string;
  name: string;
  method: "SLM" | "WDM";
  useful_life_months: number;
  rate_annual?: string | null;
  default_salvage: string;
  is_active: boolean;
};

export type Asset = {
  id: number;
  asset_code: string;
  category: number;
  category_code?: string;
  category_name?: string;
  description: string;
  acquisition_date: string;
  in_service_date: string;
  cost_amount: string;
  salvage_value: string;
  accumulated_depreciation: string;
  status: "ACTIVE" | "DISPOSED";
  vendor?: number | null;
  vendor_name?: string | null;
  purchase_bill?: number | null;
  purchase_bill_no?: string | null;
};

export type DepreciationLine = {
  id: number;
  asset: number;
  asset_code?: string;
  asset_description?: string;
  depreciation_amount: string;
  journal_entry?: number | null;
  journal_entry_no?: string | null;
};

export type DepreciationRun = {
  id: number;
  run_code: string;
  period_start: string;
  period_end: string;
  status: "DRAFT" | "RUNNING" | "POSTED" | "CANCELLED";
  created_by?: number | null;
  created_by_username?: string | null;
  executed_at?: string | null;
  posted_at?: string | null;
  lines: DepreciationLine[];
};

export type AccountingPurchaseBill = {
  id: number;
  bill_no: string;
  bill_date: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  vendor: number;
  vendor_name?: string;
  tax_mode: string;
  status: "DRAFT" | "APPROVED" | "POSTED" | "CANCELLED";
  subtotal: string;
  tax_total: string;
  grand_total: string;
  goods_subtotal?: string;
  service_subtotal?: string;
  posted_settled_amount?: string;
  outstanding_amount?: string;
  stock_location?: number | null;
  stock_location_code?: string | null;
  stock_location_name?: string | null;
  finance_account?: number | null;
  finance_account_name?: string | null;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  notes?: string;
  lines?: AccountingPurchaseBillLine[];
};

export type AccountingPurchaseBillLine = {
  id?: number;
  line_type?: "GOODS" | "SERVICE";
  inventory_item: number | null;
  inventory_item_sku?: string | null;
  inventory_item_product_name?: string | null;
  inventory_item_stock_item_type?: string | null;
  inventory_item_unit_of_measure?: string | null;
  description?: string;
  quantity: string;
  unit_cost: string;
  taxable_value?: string;
  tax_amount?: string;
  line_total?: string;
};

export type VendorSettlement = {
  id: number;
  settlement_no: string;
  vendor: number;
  vendor_name?: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  settlement_date: string;
  amount: string;
  finance_account: number;
  finance_account_name?: string;
  reference_no?: string | null;
  purchase_bill?: number | null;
  purchase_bill_no?: string | null;
  status: "DRAFT" | "POSTED" | "CANCELLED";
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  journal_entry_no?: string | null;
  notes?: string;
};

export type AccountingBridgePosting = {
  id: number;
  source_model: string;
  source_id: string;
  purpose: string;
  voucher_type?: string | null;
  source_type?: string | null;
  source_reference?: string | null;
  source_document_no?: string | null;
  source_event_date?: string | null;
  trace_metadata?: Record<string, unknown>;
  journal_entry: number;
  journal_entry_no?: string | null;
  journal_entry_status?: string | null;
  journal_entry_date?: string | null;
  journal_entry_memo?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type FinanceBookRow = {
  finance_account_id: number;
  finance_account_name: string;
  kind: string;
  journal_entry_id: number;
  entry_no: string;
  entry_date: string;
  voucher_type?: string | null;
  source_type?: string | null;
  source_reference?: string | null;
  memo?: string | null;
  source_model?: string | null;
  source_id?: string | null;
  description?: string | null;
  debit_amount: string;
  credit_amount: string;
};

export type FinanceBookAccountBalance = {
  finance_account_id: number;
  finance_account_name: string;
  kind: string;
  total_debit: string;
  total_credit: string;
  net_balance: string;
};

export type FinanceBookReport = {
  start_date: string | null;
  end_date: string | null;
  finance_account_kinds: string[];
  rows: FinanceBookRow[];
  summary?: {
    total_debit: string;
    total_credit: string;
    net_balance: string;
    row_count: number;
  } | null;
  accounts?: FinanceBookAccountBalance[];
};

export type SalesBookRow = {
  invoice_id: number;
  document_no?: string | null;
  invoice_date: string;
  customer_name?: string | null;
  billing_channel: string;
  tax_mode: string;
  grand_total: string;
  tax_total: string;
  journal_entry_id: number;
  journal_entry_no: string;
};

export type PurchaseBookRow = {
  purchase_bill_id: number;
  bill_no: string;
  bill_date: string;
  vendor_name: string;
  tax_mode: string;
  grand_total: string;
  tax_total: string;
  journal_entry_id: number;
  journal_entry_no: string;
};

export type SimpleBookReport<T> = {
  start_date: string | null;
  end_date: string | null;
  rows: T[];
};

export type BridgeRunResponse = {
  start_date: string;
  end_date: string;
  purposes: string[];
  dry_run: boolean;
  results: Array<{
    purpose: string;
    candidates: number;
    created_count: number;
    existing_count: number;
    skipped_count?: number;
    skipped?: Array<Record<string, unknown>>;
    dry_run: boolean;
  }>;
};

export type AccountingSetupHealthIssue = {
  level?: "INFO" | "WARNING" | "ERROR" | string;
  code?: string;
  message?: string;
  affected_ids?: number[];
  repairable?: boolean;
  operator_action?: string;
};

export type AccountingSetupHealthResponse = {
  status: "OK" | "WARNING" | "BLOCKED";
  blockers: Array<string | AccountingSetupHealthIssue>;
  warnings: Array<string | AccountingSetupHealthIssue>;
  infos?: AccountingSetupHealthIssue[];
  issues?: Array<string | AccountingSetupHealthIssue>;
  generated_at?: string;
  finance_accounts: Record<
    "CASH" | "BANK" | "UPI",
    {
      active_count: number;
      active: Array<{
        id: number;
        name: string;
        chart_account_id: number;
        chart_account_code?: string | null;
        chart_account_name?: string | null;
        chart_account_is_active?: boolean | null;
      }>;
      linked_to_inactive_coa_ids: number[];
    }
  >;
  canonical_accounts: {
    missing: Array<{ key: string; code: string; name: string; account_type: string }>;
    present: Array<{ key: string; id: number; code: string; name: string; is_active: boolean; is_legacy?: boolean }>;
    claimable: Array<{ key: string; id: number; code: string; name: string }>;
    conflicts: Array<Record<string, unknown>>;
  };
  posting_profiles: {
    missing: string[];
    mapped: Array<{
      id: number;
      key: string;
      label: string;
      chart_account_id: number;
      chart_account_code?: string | null;
      chart_account_name?: string | null;
      chart_account_is_legacy?: boolean;
    }>;
    legacy_mapped: Array<{
      id: number;
      key: string;
      label: string;
      chart_account_id: number;
      chart_account_code?: string | null;
      chart_account_name?: string | null;
      chart_account_is_legacy?: boolean;
    }>;
  };
  coa: {
    total: number;
    legacy_count: number;
    duplicate_names: string[];
    system_code_conflicts: Array<Record<string, unknown>>;
  };
  journals: {
    posted_unbalanced_count: number;
    posted_zero_line_count: number;
    lines_to_inactive_accounts: number;
  };
  bridges: {
    missing_journal_count: number;
    legacy_brg_collection_count: number;
  };
};

export type AccountingSetupDefaultsPreviewResponse = {
  generated_at: string;
  canonical_accounts: {
    create: Array<{ key: string; code: string; name: string; account_type: string }>;
    claim: Array<{ key: string; id: number; code: string; name: string; account_type: string }>;
    present: Array<Record<string, unknown>>;
    conflicts: Array<Record<string, unknown>>;
    inactive: Array<Record<string, unknown>>;
  };
  finance_accounts: {
    to_create: Array<Record<string, unknown>>;
    duplicates: Record<string, unknown>;
  };
  posting_profiles: {
    to_create: Array<Record<string, unknown>>;
    to_update: Array<Record<string, unknown>>;
  };
  legacy_candidates: {
    coa_duplicates_to_mark_legacy: Array<Record<string, unknown>>;
  };
  manual_review: string[];
};
export type AccountingSetupDefaultsApplyResponse = Record<string, unknown>;


export type Phase3BridgeRunResponse = {
  start_date: string;
  end_date: string;
  dry_run: boolean;
  purpose: string;
  candidates?: number;
  created_count?: number;
  existing_count?: number;
  purchase_candidates?: number;
  purchase_created?: number;
  purchase_existing?: number;
  adjustment_candidates?: number;
  adjustment_created?: number;
  adjustment_existing?: number;
  settlement_created_count?: number;
  settlement_existing_count?: number;
  skipped?: Array<Record<string, unknown>>;
};

