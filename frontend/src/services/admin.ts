import { apiFetch } from "@/lib/api";
import type {
  CanonicalDashboardSummary,
  DashboardDueSubscription,
  DashboardReconciliationSurface,
  DashboardWinnerSurface,
} from "@/services/dashboard-types";

import type {
  SellToDeliveredPipelineStageCounts,
  StockNeedRow,
  StockPostureByTypeRow,
  StockPostureSummary,
} from "@/services/inventory-ops";

export type StockRefillDashboardSummary = {
  generated_at: string;
  stock_posture: StockPostureSummary;
  stock_by_item_type: StockPostureByTypeRow[];
  open_requests_total: number;
  open_requests_by_channel: {
    CONTRACT: number;
    DIRECT_SALE: number;
    B2B_SALE: number;
    LOW_STOCK: number;
    OTHER: number;
  };
  open_requests_by_item_type: {
    FINISHED_GOOD: number;
    ACCESSORY: number;
    RAW_MATERIAL: number;
  };
  pipeline_stage_counts: SellToDeliveredPipelineStageCounts;
  urgent_requests: Array<
    StockNeedRow & {
      product_id?: number;
      product_name?: string;
      channel?: string;
    }
  >;
};

export type AdminDashboardResponse = {
  summary: CanonicalDashboardSummary;
  winner_surface?: DashboardWinnerSurface;
  reconciliation?: DashboardReconciliationSurface;
  due_subscriptions?: DashboardDueSubscription[];
  subscription_kpis?: {
    total_customers: number;
    total_subscriptions: number;
    defaulted_subscriptions: number;
    total_contract_value: string;
    total_monthly_value: string;
    total_waived_value: string;
  };
  commission_summary?: {
    total_commission: string;
    pending_commission: string;
    settled_commission: string;
    reversed_commission: string;
    total_count: number;
    pending_count: number;
    settled_count: number;
    reversed_count: number;
  };
  financial: {
    total_revenue: number | string;
    today_collection: number | string;
    total_outstanding: number | string;
  };
  collections?: {
    today_transaction_count: number;
    today_active_transaction_count?: number;
    today_reversed_transaction_count?: number;
    today_active_payments: number;
    today_reversed_payments: number;
    today_gross_amount: string;
    today_reversed_amount: string;
    today_net_amount: string;
  };
  emi: {
    pending: number;
    overdue: number;
  };
  subscriptions: {
    active: number;
    completed: number;
    won: number;
  };
  portfolio_mix?: {
    emi: number;
    rent: number;
    lease: number;
  };
  crm?: {
    lead_pipeline: {
      new: number;
      in_progress: number;
      contacted: number;
      converted: number;
      closed: number;
    };
    open_leads: number;
  };
  batches: {
    total_batches: number;
    total_draws: number;
    live_batches?: number;
    open_batches?: number;
    next_draw_batch?: {
      id: number;
      batch_code: string;
      status?: string | null;
      draw_day?: number | null;
      draw_date?: string | null;
      days_until_draw?: number | null;
      subscription_count?: number | null;
      total_slots?: number | null;
      available_slots?: number | null;
    } | null;
  };
  operations?: {
    due_today_emis: number;
    overdue_emis: number;
    open_batches: number;
    next_draw_batch?: AdminDashboardResponse["batches"]["next_draw_batch"];
  };
  risk: {
    healthy: number;
    at_risk: number;
    high_risk: number;
    defaulted: number;
    default_rate: number;
  };
  financial_health: Record<string, unknown>;
  recent_activity?: Array<{
    kind?: string;
    payment_id?: number;
    amount?: string;
    payment_date?: string | null;
    created_at?: string | null;
    method?: string | null;
    reference_no?: string | null;
    customer_name?: string | null;
    customer_phone?: string | null;
    subscription_id?: number | null;
    subscription_number?: string | null;
    batch_code?: string | null;
    lucky_number?: number | null;
    is_reversed?: boolean;
  }>;
  modules?: AdminDashboardModules;
  attendance?: {
    total_staff: number;
    total_all_active_staff: number;
    non_monthly_staff_count: number;
    present: number;
    half_day: number;
    absent: number;
    on_leave: number;
    not_marked: number;
    attendance_rate: number;
    pending_leaves: number;
    pending_half_day_leaves: number;
    approved_leaves_today: number;
    approved_half_day_leaves_today: number;
    payslips_due_count: number;
    payslips_overdue_count: number;
    next_payslip_generate_date: string | null;
  };
  action_required?: {
    hr?: {
      pending_leaves: number;
      pending_half_day_leaves: number;
      payslips_due: number;
      payslips_overdue: number;
      next_payslip_generate_date: string | null;
    };
    [key: string]: unknown;
  };
  analytics?: DashboardBusinessAnalytics;
  stock_refill_summary?: StockRefillDashboardSummary;
};

export type DashboardSalesStream = {
  label: string;
  amount: string;
  count: number;
  pct: number;
};

export type DashboardDailyTrendPoint = {
  date: string;
  label: string;
  sfemi: number;
  direct_sales: number;
  rent_lease: number;
  total_net: number;
};

export type DashboardMonthlyTrendPoint = {
  month: string;
  sfemi: number;
  direct_sales: number;
  rent_lease: number;
  gross: number;
  reversals: number;
  net: number;
};

export type DashboardSalesAnalytics = {
  current_month_net: string;
  prev_month_net: string;
  growth_rate_pct: number;
  growth_direction: "up" | "down" | "flat";
  today_net: string;
  month_due_amount: string;
  month_collected_amount: string;
  collection_efficiency_pct: number;
  aov: string;
  total_transactions_month: number;
  streams_breakdown: {
    sfemi: DashboardSalesStream;
    direct_sales: DashboardSalesStream;
    rent: DashboardSalesStream;
    lease: DashboardSalesStream;
  };
  daily_trends: DashboardDailyTrendPoint[];
  monthly_trends: DashboardMonthlyTrendPoint[];
  direct_sales_summary: {
    month_invoiced: string;
    month_collected: string;
    month_outstanding: string;
    recovery_rate_pct: number;
    sale_count: number;
  };
};

export type DashboardFastMovingItem = {
  product_code: string;
  product_name: string;
  quantity_out_30d: number;
  current_stock: number;
};

export type DashboardStockAtRiskItem = {
  item_id: number;
  product_code: string;
  product_name: string;
  on_hand: number;
  reorder_level: number;
  status: "LOW_STOCK" | "OUT_OF_STOCK";
};

export type DashboardInventoryAnalytics = {
  total_valuation: string;
  total_skus: number;
  total_units_on_hand: number;
  stock_health: {
    healthy_count: number;
    healthy_pct: number;
    low_stock_count: number;
    low_stock_pct: number;
    out_of_stock_count: number;
    out_of_stock_pct: number;
  };
  purchasing: {
    month_po_count: number;
    open_pos_count: number;
    pending_grn_count: number;
    draft_bills_count: number;
    unpaid_bills_count: number;
    unpaid_bills_amount: string;
    inward_qty_30d: number;
    outward_qty_30d: number;
  };
  fast_moving_items: DashboardFastMovingItem[];
  stock_at_risk: DashboardStockAtRiskItem[];
};

export type DashboardDepartmentPayroll = {
  department: string;
  staff_count: number;
  total_salary: string;
  pct_of_payroll: number;
};

export type DashboardStaffAnalytics = {
  active_staff_count: number;
  attendance_staff_count?: number;
  non_monthly_staff_count?: number;
  attendance: {
    present: number;
    half_day: number;
    absent: number;
    on_leave: number;
    not_marked: number;
    attendance_rate_pct: number;
  };
  leaves?: {
    pending_count: number;
    pending_half_day_count: number;
    approved_today_count: number;
    approved_half_day_today_count: number;
  };
  payroll: {
    monthly_payroll_cost: string;
    unpaid_salary_sheets_count: number;
    avg_salary_per_staff: string;
    labor_to_revenue_ratio_pct: number;
    payslips_due_count?: number;
    payslips_overdue_count?: number;
    next_payslip_generate_date?: string | null;
  };
  departments: DashboardDepartmentPayroll[];
  manufacturing: {
    unposted_labor_lines_count: number;
    unposted_labor_accrual_amount: string;
    posted_labor_amount_month: string;
    active_production_jobs_count: number;
    total_labor_hours_month: number;
  };
  advances: {
    outstanding_count: number;
    outstanding_amount: string;
  };
};

export type DashboardBusinessAnalytics = {
  as_of: string;
  sales: DashboardSalesAnalytics;
  inventory: DashboardInventoryAnalytics;
  staff: DashboardStaffAnalytics;
};

export type AdminDashboardModules = {
  treasury: { cash_in_hand: string; bank_balance: string };
  sales: {
    today_count: number;
    today_amount: string;
    month_count: number;
    month_amount: string;
    outstanding_count: number;
    outstanding_amount: string;
  };
  rent_lease: {
    active_rent: number;
    active_lease: number;
    deposits_held: string;
    open_demand_count: number;
    open_demand_amount: string;
    total_demand_count?: number;
    paid_demand_count?: number;
  };
  purchasing: {
    open_purchase_orders: number;
    draft_goods_receipts: number;
    draft_vendor_bills: number;
    open_stock_needs?: number;
  };
  hr: {
    active_staff: number;
    monthly_attendance_staff?: number;
    non_monthly_staff_count?: number;
    pending_leave_requests: number;
    pending_half_day_leaves?: number;
    approved_leaves_today?: number;
    approved_half_day_leaves_today?: number;
    payslips_due_count?: number;
    payslips_overdue_count?: number;
    next_payslip_generate_date?: string | null;
    open_expense_claims: number;
    unpaid_salary_sheets: number;
    outstanding_staff_advances: number;
  };
  crm_modules: {
    open_leads: number;
    open_opportunities: number;
    follow_ups_due: number;
  };
  support: {
    open_tickets: number;
    open_delivery_cases: number;
    resolved_tickets?: number;
  };
};

type AdminDashboardPayload = {
  summary?: Record<string, unknown>;
  winner_surface?: Record<string, unknown>;
  reconciliation?: Record<string, unknown>;
  due_subscriptions?: unknown[];
  subscription_kpis?: Record<string, unknown>;
  commission_summary?: Record<string, unknown>;
  financial?: {
    total_revenue?: number | string;
    today_collection?: number | string;
    total_outstanding?: number | string;
  };
  collections?: {
    today_transaction_count?: number;
    today_active_transaction_count?: number;
    today_reversed_transaction_count?: number;
    today_active_payments?: number;
    today_reversed_payments?: number;
    today_gross_amount?: string | number;
    today_reversed_amount?: string | number;
    today_net_amount?: string | number;
  };
  emi?: {
    pending?: number;
    overdue?: number;
  };
  subscriptions?: {
    active?: number;
    completed?: number;
    won?: number;
  };
  portfolio_mix?: {
    emi?: number;
    rent?: number;
    lease?: number;
  };
  crm?: {
    lead_pipeline?: Record<string, unknown>;
    open_leads?: number;
  };
  batches?: {
    total_batches?: number;
    total_draws?: number;
    live_batches?: number;
    open_batches?: number;
    next_draw_batch?: Record<string, unknown> | null;
  };
  operations?: {
    due_today_emis?: number;
    overdue_emis?: number;
    open_batches?: number;
    next_draw_batch?: Record<string, unknown> | null;
  };
  risk?: {
    healthy?: number;
    at_risk?: number;
    high_risk?: number;
    defaulted?: number;
    default_rate?: number;
  };
  financial_health?: Record<string, unknown>;
  recent_activity?: unknown[];
  modules?: {
    treasury?: Record<string, unknown>;
    sales?: Record<string, unknown>;
    rent_lease?: Record<string, unknown>;
    purchasing?: Record<string, unknown>;
    hr?: Record<string, unknown>;
    crm?: Record<string, unknown>;
    support?: Record<string, unknown>;
  };
  attendance?: Record<string, unknown>;
  action_required?: Record<string, Record<string, unknown>>;
  analytics?: DashboardBusinessAnalytics;
  stock_refill_summary?: StockRefillDashboardSummary;
};

function toNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toMoneyString(value: unknown): string {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed.toFixed(2) : "0.00";
}

function toBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function normalizeSummary(
  payload: Record<string, unknown> | undefined
): CanonicalDashboardSummary {
  const row = payload ?? {};
  return {
    subscription_count: toNumber(row.subscription_count, 0),
    active_subscriptions: toNumber(row.active_subscriptions, 0),
    completed_subscriptions: toNumber(row.completed_subscriptions, 0),
    winner_subscriptions: toNumber(row.winner_subscriptions, 0),
    pending_emis: toNumber(row.pending_emis, 0),
    upcoming_emis: toNumber(row.upcoming_emis, 0),
    overdue_emis: toNumber(row.overdue_emis, 0),
    paid_emis: toNumber(row.paid_emis, 0),
    waived_emis: toNumber(row.waived_emis, 0),
    total_paid_amount: toMoneyString(row.total_paid_amount),
    total_pending_amount: toMoneyString(row.total_pending_amount),
    total_waived_amount: toMoneyString(row.total_waived_amount),
    remaining_amount: toMoneyString(row.remaining_amount),
    outstanding_amount: toMoneyString(row.outstanding_amount),
    overdue_amount: toMoneyString(row.overdue_amount),
    upcoming_amount: toMoneyString(row.upcoming_amount),
    next_due_amount:
      row.next_due_amount === null || row.next_due_amount === undefined
        ? null
        : toMoneyString(row.next_due_amount),
    next_due_date: toStringOrNull(row.next_due_date),
    next_due_is_overdue: toBoolean(row.next_due_is_overdue, false),
    next_due_subscription_id:
      row.next_due_subscription_id === null ||
      row.next_due_subscription_id === undefined
        ? null
        : toNumber(row.next_due_subscription_id),
    next_due_subscription_number: toStringOrNull(row.next_due_subscription_number),
    next_due_product_name: toStringOrNull(row.next_due_product_name),
    next_due_lucky_number:
      row.next_due_lucky_number === null ||
      row.next_due_lucky_number === undefined
        ? null
        : toNumber(row.next_due_lucky_number),
    has_payment_adjustments: toBoolean(row.has_payment_adjustments, false),
  };
}

function normalizeWinnerSurface(
  payload: Record<string, unknown> | undefined
): DashboardWinnerSurface | undefined {
  if (!payload) return undefined;
  return {
    winner_subscriptions: toNumber(payload.winner_subscriptions, 0),
    waived_emis: toNumber(payload.waived_emis, 0),
    total_waived_amount: toMoneyString(payload.total_waived_amount),
    note: typeof payload.note === "string" ? payload.note : "",
  };
}

function normalizeReconciliation(
  payload: Record<string, unknown> | undefined
): DashboardReconciliationSurface | undefined {
  if (!payload) return undefined;
  const rawResults = Array.isArray(payload.results) ? payload.results : [];
  return {
    checked_count: toNumber(payload.checked_count, 0),
    flagged_count: toNumber(payload.flagged_count, 0),
    results: rawResults.map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      return {
        subscription_id: toNumber(row.subscription_id, 0),
        subscription_number:
          typeof row.subscription_number === "string"
            ? row.subscription_number
            : "",
        customer_name:
          typeof row.customer_name === "string" ? row.customer_name : undefined,
        total_amount: toMoneyString(row.total_amount),
        paid_amount: toMoneyString(row.paid_amount),
        waived_amount: toMoneyString(row.waived_amount),
        pending_outstanding: toMoneyString(row.pending_outstanding),
        computed_outstanding: toMoneyString(row.computed_outstanding),
        delta: toMoneyString(row.delta),
      };
    }),
    note: typeof payload.note === "string" ? payload.note : undefined,
  };
}

function normalizeDueSubscriptions(
  payload: unknown[] | undefined
): DashboardDueSubscription[] {
  if (!Array.isArray(payload)) return [];
  return payload.map((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    return {
      id: row.id !== undefined && row.id !== null ? String(row.id) : "",
      subscription_id:
        row.subscription_id !== undefined && row.subscription_id !== null
          ? String(row.subscription_id)
          : undefined,
      subscription_number:
        typeof row.subscription_number === "string"
          ? row.subscription_number
          : undefined,
      customer_id:
        row.customer_id !== undefined && row.customer_id !== null
          ? String(row.customer_id)
          : undefined,
      customer_name:
        typeof row.customer_name === "string" ? row.customer_name : undefined,
      customer_phone:
        typeof row.customer_phone === "string" ? row.customer_phone : undefined,
      product_name:
        typeof row.product_name === "string" ? row.product_name : undefined,
      batch_code:
        typeof row.batch_code === "string" || row.batch_code === null
          ? (row.batch_code as string | null)
          : undefined,
      lucky_number:
        typeof row.lucky_number === "number"
          ? row.lucky_number
          : typeof row.lucky_number === "string"
          ? row.lucky_number
          : undefined,
      due_date: toStringOrNull(row.due_date),
      monthly_amount:
        row.monthly_amount === null || row.monthly_amount === undefined
          ? undefined
          : toMoneyString(row.monthly_amount),
      pending_amount:
        row.pending_amount === null || row.pending_amount === undefined
          ? undefined
          : toMoneyString(row.pending_amount),
      overdue_days: toNumber(row.overdue_days, 0),
      is_overdue: toBoolean(row.is_overdue, false),
      emi_id:
        row.emi_id === null || row.emi_id === undefined
          ? null
          : toNumber(row.emi_id),
      month_no:
        row.month_no === null || row.month_no === undefined
          ? null
          : toNumber(row.month_no),
    };
  });
}

function normalizeModules(
  payload: AdminDashboardPayload["modules"]
): AdminDashboardModules | undefined {
  if (!payload) return undefined;
  const treasury = payload.treasury ?? {};
  const sales = payload.sales ?? {};
  const rentLease = payload.rent_lease ?? {};
  const purchasing = payload.purchasing ?? {};
  const hr = payload.hr ?? {};
  const crm = payload.crm ?? {};
  const support = payload.support ?? {};
  return {
    treasury: {
      cash_in_hand: toMoneyString(treasury.cash_in_hand),
      bank_balance: toMoneyString(treasury.bank_balance),
    },
    sales: {
      today_count: toNumber(sales.today_count),
      today_amount: toMoneyString(sales.today_amount),
      month_count: toNumber(sales.month_count),
      month_amount: toMoneyString(sales.month_amount),
      outstanding_count: toNumber(sales.outstanding_count),
      outstanding_amount: toMoneyString(sales.outstanding_amount),
    },
    rent_lease: {
      active_rent: toNumber(rentLease.active_rent),
      active_lease: toNumber(rentLease.active_lease),
      deposits_held: toMoneyString(rentLease.deposits_held),
      open_demand_count: toNumber(rentLease.open_demand_count),
      open_demand_amount: toMoneyString(rentLease.open_demand_amount),
      total_demand_count: toNumber(rentLease.total_demand_count),
      paid_demand_count: toNumber(rentLease.paid_demand_count),
    },
    purchasing: {
      open_purchase_orders: toNumber(purchasing.open_purchase_orders),
      draft_goods_receipts: toNumber(purchasing.draft_goods_receipts),
      draft_vendor_bills: toNumber(purchasing.draft_vendor_bills),
      open_stock_needs: toNumber(purchasing.open_stock_needs),
    },
    hr: {
      active_staff: toNumber(hr.active_staff),
      monthly_attendance_staff: toNumber(hr.monthly_attendance_staff, toNumber(hr.active_staff)),
      non_monthly_staff_count: toNumber(hr.non_monthly_staff_count),
      pending_leave_requests: toNumber(hr.pending_leave_requests),
      pending_half_day_leaves: toNumber(hr.pending_half_day_leaves),
      approved_leaves_today: toNumber(hr.approved_leaves_today),
      approved_half_day_leaves_today: toNumber(hr.approved_half_day_leaves_today),
      payslips_due_count: toNumber(hr.payslips_due_count),
      payslips_overdue_count: toNumber(hr.payslips_overdue_count),
      next_payslip_generate_date: toStringOrNull(hr.next_payslip_generate_date),
      open_expense_claims: toNumber(hr.open_expense_claims),
      unpaid_salary_sheets: toNumber(hr.unpaid_salary_sheets),
      outstanding_staff_advances: toNumber(hr.outstanding_staff_advances),
    },
    crm_modules: {
      open_leads: toNumber(crm.open_leads),
      open_opportunities: toNumber(crm.open_opportunities),
      follow_ups_due: toNumber(crm.follow_ups_due),
    },
    support: {
      open_tickets: toNumber(support.open_tickets),
      open_delivery_cases: toNumber(support.open_delivery_cases),
      resolved_tickets: toNumber(support.resolved_tickets),
    },
  };
}

export async function getAdminDashboard(): Promise<AdminDashboardResponse> {
  const dashboard = await apiFetch<AdminDashboardPayload>("/admin/dashboard/");

  return {
    modules: normalizeModules(dashboard.modules),
    summary: normalizeSummary(dashboard.summary),
    winner_surface: normalizeWinnerSurface(dashboard.winner_surface),
    reconciliation: normalizeReconciliation(dashboard.reconciliation),
    due_subscriptions: normalizeDueSubscriptions(dashboard.due_subscriptions),
    subscription_kpis: dashboard.subscription_kpis
      ? {
          total_customers: toNumber(dashboard.subscription_kpis.total_customers),
          total_subscriptions: toNumber(
            dashboard.subscription_kpis.total_subscriptions
          ),
          defaulted_subscriptions: toNumber(
            dashboard.subscription_kpis.defaulted_subscriptions
          ),
          total_contract_value: toMoneyString(
            dashboard.subscription_kpis.total_contract_value
          ),
          total_monthly_value: toMoneyString(
            dashboard.subscription_kpis.total_monthly_value
          ),
          total_waived_value: toMoneyString(
            dashboard.subscription_kpis.total_waived_value
          ),
        }
      : undefined,
    commission_summary: dashboard.commission_summary
      ? {
          total_commission: toMoneyString(
            dashboard.commission_summary.total_commission
          ),
          pending_commission: toMoneyString(
            dashboard.commission_summary.pending_commission
          ),
          settled_commission: toMoneyString(
            dashboard.commission_summary.settled_commission
          ),
          reversed_commission: toMoneyString(
            dashboard.commission_summary.reversed_commission
          ),
          total_count: toNumber(dashboard.commission_summary.total_count),
          pending_count: toNumber(dashboard.commission_summary.pending_count),
          settled_count: toNumber(dashboard.commission_summary.settled_count),
          reversed_count: toNumber(dashboard.commission_summary.reversed_count),
        }
      : undefined,
    financial: {
      total_revenue: toNumber(dashboard.financial?.total_revenue),
      today_collection: toNumber(dashboard.financial?.today_collection),
      total_outstanding: toNumber(dashboard.financial?.total_outstanding),
    },
    collections: {
      today_transaction_count: toNumber(
        dashboard.collections?.today_transaction_count
      ),
      today_active_transaction_count:
        dashboard.collections?.today_active_transaction_count === null ||
        dashboard.collections?.today_active_transaction_count === undefined
          ? undefined
          : toNumber(dashboard.collections.today_active_transaction_count),
      today_reversed_transaction_count:
        dashboard.collections?.today_reversed_transaction_count === null ||
        dashboard.collections?.today_reversed_transaction_count === undefined
          ? undefined
          : toNumber(dashboard.collections.today_reversed_transaction_count),
      today_active_payments: toNumber(
        dashboard.collections?.today_active_payments
      ),
      today_reversed_payments: toNumber(
        dashboard.collections?.today_reversed_payments
      ),
      today_gross_amount: toMoneyString(dashboard.collections?.today_gross_amount),
      today_reversed_amount: toMoneyString(
        dashboard.collections?.today_reversed_amount
      ),
      today_net_amount: toMoneyString(dashboard.collections?.today_net_amount),
    },
    emi: {
      pending: toNumber(dashboard.emi?.pending),
      overdue: toNumber(dashboard.emi?.overdue),
    },
    subscriptions: {
      active: toNumber(dashboard.subscriptions?.active),
      completed: toNumber(dashboard.subscriptions?.completed),
      won: toNumber(dashboard.subscriptions?.won),
    },
    portfolio_mix: dashboard.portfolio_mix
      ? {
          emi: toNumber(dashboard.portfolio_mix.emi),
          rent: toNumber(dashboard.portfolio_mix.rent),
          lease: toNumber(dashboard.portfolio_mix.lease),
        }
      : undefined,
    crm: dashboard.crm
      ? {
          lead_pipeline: {
            new: toNumber(dashboard.crm.lead_pipeline?.new),
            in_progress: toNumber(dashboard.crm.lead_pipeline?.in_progress),
            contacted: toNumber(dashboard.crm.lead_pipeline?.contacted),
            converted: toNumber(dashboard.crm.lead_pipeline?.converted),
            closed: toNumber(dashboard.crm.lead_pipeline?.closed),
          },
          open_leads: toNumber(dashboard.crm.open_leads),
        }
      : undefined,
    batches: {
      total_batches: toNumber(dashboard.batches?.total_batches),
      total_draws: toNumber(dashboard.batches?.total_draws),
      live_batches: toNumber(dashboard.batches?.live_batches),
      open_batches: toNumber(dashboard.batches?.open_batches),
      next_draw_batch: dashboard.batches?.next_draw_batch
        ? {
            id: toNumber(dashboard.batches.next_draw_batch.id),
            batch_code:
              typeof dashboard.batches.next_draw_batch.batch_code === "string"
                ? dashboard.batches.next_draw_batch.batch_code
                : "",
            status: toStringOrNull(dashboard.batches.next_draw_batch.status),
            draw_day:
              dashboard.batches.next_draw_batch.draw_day === null ||
              dashboard.batches.next_draw_batch.draw_day === undefined
                ? null
                : toNumber(dashboard.batches.next_draw_batch.draw_day),
            draw_date: toStringOrNull(
              dashboard.batches.next_draw_batch.draw_date
            ),
            days_until_draw:
              dashboard.batches.next_draw_batch.days_until_draw === null ||
              dashboard.batches.next_draw_batch.days_until_draw === undefined
                ? null
                : toNumber(dashboard.batches.next_draw_batch.days_until_draw),
            subscription_count:
              dashboard.batches.next_draw_batch.subscription_count === null ||
              dashboard.batches.next_draw_batch.subscription_count === undefined
                ? null
                : toNumber(dashboard.batches.next_draw_batch.subscription_count),
            total_slots:
              dashboard.batches.next_draw_batch.total_slots === null ||
              dashboard.batches.next_draw_batch.total_slots === undefined
                ? null
                : toNumber(dashboard.batches.next_draw_batch.total_slots),
            available_slots:
              dashboard.batches.next_draw_batch.available_slots === null ||
              dashboard.batches.next_draw_batch.available_slots === undefined
                ? null
                : toNumber(dashboard.batches.next_draw_batch.available_slots),
          }
        : null,
    },
    operations: {
      due_today_emis: toNumber(dashboard.operations?.due_today_emis),
      overdue_emis: toNumber(dashboard.operations?.overdue_emis),
      open_batches: toNumber(dashboard.operations?.open_batches),
      next_draw_batch: dashboard.operations?.next_draw_batch
        ? {
            id: toNumber(dashboard.operations.next_draw_batch.id),
            batch_code:
              typeof dashboard.operations.next_draw_batch.batch_code === "string"
                ? dashboard.operations.next_draw_batch.batch_code
                : "",
            status: toStringOrNull(dashboard.operations.next_draw_batch.status),
            draw_day:
              dashboard.operations.next_draw_batch.draw_day === null ||
              dashboard.operations.next_draw_batch.draw_day === undefined
                ? null
                : toNumber(dashboard.operations.next_draw_batch.draw_day),
            draw_date: toStringOrNull(
              dashboard.operations.next_draw_batch.draw_date
            ),
            days_until_draw:
              dashboard.operations.next_draw_batch.days_until_draw === null ||
              dashboard.operations.next_draw_batch.days_until_draw === undefined
                ? null
                : toNumber(dashboard.operations.next_draw_batch.days_until_draw),
            subscription_count:
              dashboard.operations.next_draw_batch.subscription_count === null ||
              dashboard.operations.next_draw_batch.subscription_count === undefined
                ? null
                : toNumber(
                    dashboard.operations.next_draw_batch.subscription_count
                  ),
            total_slots:
              dashboard.operations.next_draw_batch.total_slots === null ||
              dashboard.operations.next_draw_batch.total_slots === undefined
                ? null
                : toNumber(dashboard.operations.next_draw_batch.total_slots),
            available_slots:
              dashboard.operations.next_draw_batch.available_slots === null ||
              dashboard.operations.next_draw_batch.available_slots === undefined
                ? null
                : toNumber(
                    dashboard.operations.next_draw_batch.available_slots
                  ),
          }
        : null,
    },
    risk: {
      healthy: toNumber(dashboard.risk?.healthy),
      at_risk: toNumber(dashboard.risk?.at_risk),
      high_risk: toNumber(dashboard.risk?.high_risk),
      defaulted: toNumber(dashboard.risk?.defaulted),
      default_rate: toNumber(dashboard.risk?.default_rate),
    },
    financial_health: {
      ...(dashboard.financial_health ?? {}),
    },
    recent_activity: Array.isArray(dashboard.recent_activity)
      ? dashboard.recent_activity.map((item) => {
          const row = (item ?? {}) as Record<string, unknown>;
          return {
            kind: typeof row.kind === "string" ? row.kind : undefined,
            payment_id:
              row.payment_id === null || row.payment_id === undefined
                ? undefined
                : toNumber(row.payment_id),
            amount: toMoneyString(row.amount),
            payment_date: toStringOrNull(row.payment_date),
            created_at: toStringOrNull(row.created_at),
            method: toStringOrNull(row.method),
            reference_no: toStringOrNull(row.reference_no),
            customer_name: toStringOrNull(row.customer_name),
            customer_phone: toStringOrNull(row.customer_phone),
            subscription_id:
              row.subscription_id === null || row.subscription_id === undefined
                ? null
                : toNumber(row.subscription_id),
            subscription_number: toStringOrNull(row.subscription_number),
            batch_code: toStringOrNull(row.batch_code),
            lucky_number:
              row.lucky_number === null || row.lucky_number === undefined
                ? null
                : toNumber(row.lucky_number),
            is_reversed: toBoolean(row.is_reversed, false),
          };
        })
      : [],
    analytics: dashboard.analytics,
    attendance: dashboard.attendance
      ? {
          total_staff: toNumber(dashboard.attendance.total_staff),
          total_all_active_staff: toNumber(
            dashboard.attendance.total_all_active_staff,
            toNumber(dashboard.attendance.total_staff)
          ),
          non_monthly_staff_count: toNumber(dashboard.attendance.non_monthly_staff_count),
          present: toNumber(dashboard.attendance.present),
          half_day: toNumber(dashboard.attendance.half_day),
          absent: toNumber(dashboard.attendance.absent),
          on_leave: toNumber(dashboard.attendance.on_leave),
          not_marked: toNumber(dashboard.attendance.not_marked),
          attendance_rate: toNumber(dashboard.attendance.attendance_rate),
          pending_leaves: toNumber(dashboard.attendance.pending_leaves),
          pending_half_day_leaves: toNumber(dashboard.attendance.pending_half_day_leaves),
          approved_leaves_today: toNumber(dashboard.attendance.approved_leaves_today),
          approved_half_day_leaves_today: toNumber(dashboard.attendance.approved_half_day_leaves_today),
          payslips_due_count: toNumber(dashboard.attendance.payslips_due_count),
          payslips_overdue_count: toNumber(dashboard.attendance.payslips_overdue_count),
          next_payslip_generate_date: toStringOrNull(dashboard.attendance.next_payslip_generate_date),
        }
      : undefined,
    action_required: dashboard.action_required
      ? {
          ...dashboard.action_required,
          hr: dashboard.action_required.hr
            ? {
                pending_leaves: toNumber(dashboard.action_required.hr.pending_leaves),
                pending_half_day_leaves: toNumber(dashboard.action_required.hr.pending_half_day_leaves),
                payslips_due: toNumber(dashboard.action_required.hr.payslips_due),
                payslips_overdue: toNumber(dashboard.action_required.hr.payslips_overdue),
                next_payslip_generate_date: toStringOrNull(dashboard.action_required.hr.next_payslip_generate_date),
              }
            : undefined,
        }
      : undefined,
    stock_refill_summary: dashboard.stock_refill_summary,
  };
}

export async function getAdminDashboardAnalytics(): Promise<DashboardBusinessAnalytics> {
  return await apiFetch<DashboardBusinessAnalytics>("/admin/dashboard/analytics/");
}

/**
 * Generic resource helpers used by EnterpriseCreatePage / EnterpriseDetailPage.
 * Use these only for non-financial resources such as:
 * - batches
 * - customers
 * - products
 * - subscriptions
 * - lucky-ids
 * - lucky-draws
 * - emis
 *
 * Do NOT use generic create/update/delete helpers for payments.
 */
function assertNonFinancialResource(resource: string) {
  const normalized = resource.replace(/^\/+|\/+$/g, "").toLowerCase();

  if (normalized === "payments" || normalized === "admin/payments") {
    throw new Error(
      "Direct payment mutation is disabled. Use the dedicated payment collect service."
    );
  }
}

export async function createResource<TResponse = unknown>(
  resource: string,
  payload: Record<string, unknown> | FormData
) {
  assertNonFinancialResource(resource);

  return apiFetch<TResponse>(`/admin/${resource}/`, {
    method: "POST",
    body: payload instanceof FormData ? payload : JSON.stringify(payload),
  });
}

export async function getResource<TResponse = unknown>(
  resource: string,
  id: string | number
) {
  return apiFetch<TResponse>(`/admin/${resource}/${id}/`);
}

export async function listResource<TResponse = unknown>(resource: string) {
  return apiFetch<TResponse>(`/admin/${resource}/`);
}

export async function updateResource<TResponse = unknown>(
  resource: string,
  id: string | number,
  payload: Record<string, unknown> | FormData
) {
  assertNonFinancialResource(resource);

  return apiFetch<TResponse>(`/admin/${resource}/${id}/`, {
    method: "PATCH",
    body: payload instanceof FormData ? payload : JSON.stringify(payload),
  });
}

export async function deleteResource(
  resource: string,
  id: string | number
) {
  assertNonFinancialResource(resource);

  return apiFetch(`/admin/${resource}/${id}/`, {
    method: "DELETE",
  });
}
