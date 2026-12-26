import { apiFetch } from "@/lib/api";

export type DeliveryStatus =
  | "PENDING"
  | "SCHEDULED"
  // Phase 2: blocked when stock is unavailable at time of scheduling
  | "BLOCKED_STOCK_UNAVAILABLE"
  | "DISPATCHED"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "FAILED"
  | "CANCELLED"
  | "RETURN_REQUESTED"
  | "RETURNED";

export type DeliveryBucket = "" | "PENDING" | "DELIVERED" | "READY_DISPATCH";

export type DeliveryBatchItem = {
  id?: number;
  product_id: number;
  product_name?: string;
  product_code?: string;
  quantity: number;
  delivered_quantity?: number;
  in_transit_quantity?: number;
  available_quantity?: number;
  readiness?: "READY_TO_DISPATCH" | "IN_TRANSIT" | "DELIVERED" | "NOT_DELIVERED";
  contract_item_id?: number | null;
  notes?: string;
};

export type DeliveryKittingItem = {
  item_key: string;
  is_parent: boolean;
  product_id: number;
  product_name: string;
  product_code?: string;
  quantity: number;
  sourcing_type?: string;
  sourcing_type_display?: string;
  sourcing_vendor_name?: string;
  charge_mode?: string;
  charge_mode_display?: string;
  sale_price?: string;
  isolation_mode?: string;
  isolation_mode_display?: string;
  serial_number?: string;
  warranty_months?: number;
  warranty_card_number?: string;
  verified?: boolean;
  kitting_status?: string;
  delivery_item_id?: number;
  line_id?: number;
};

export type DeliveryItemProgress = {
  contract_item_id: number | null;
  product_id: number;
  product_name: string;
  product_code: string;
  ordered_quantity: number;
  delivered_quantity: number;
  in_transit_quantity: number;
  remaining_quantity: number;
  available_quantity: number;
  stock_status: string;
};

export type SubscriptionDeliveryProgress = {
  items: DeliveryItemProgress[];
  total_ordered: number;
  total_delivered: number;
  total_in_transit: number;
  total_remaining: number;
  fulfillment_status: string;
  next_batch_number: number;
  is_multi_item: boolean;
  has_remaining: boolean;
  batches_count: number;
};

export type DeliveryRecord = {
  id: number;
  batch_number?: number;
  delivery_items?: DeliveryBatchItem[];
  delivery_progress?: SubscriptionDeliveryProgress | null;
  record_kind?: "SUBSCRIPTION_DELIVERY" | "DIRECT_SALE_CASE" | "DIRECT_SALE_DELIVERY";
  source_type?: "SUBSCRIPTION" | "DIRECT_SALE";
  source_label?: string | null;
  subscription?: number | null;
  subscription_id?: number | null;
  subscription_number?: string | null;
  plan_type?: "EMI" | "RENT" | "LEASE" | null;
  customer_id?: number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  product_id?: number | null;
  product_name?: string | null;
  product_code?: string | null;
  batch_id?: number | null;
  batch_code?: string | null;
  partner_id?: number | null;
  partner_username?: string | null;
  lucky_id?: number | null;
  lucky_number?: number | null;
  status: DeliveryStatus;
  delivery_reference: string;
  scheduled_date?: string | null;
  dispatched_at?: string | null;
  out_for_delivery_at?: string | null;
  delivered_at?: string | null;
  failed_at?: string | null;
  cancelled_at?: string | null;
  return_requested_at?: string | null;
  returned_at?: string | null;
  receiver_name?: string | null;
  receiver_phone?: string | null;
  delivery_address_snapshot?: string | null;
  notes?: string | null;
  van_number?: string | null;
  transport_boy_name?: string | null;
  transport_boy_phone?: string | null;
  van_fare?: string | null;
  transport_notes?: string | null;
  failure_reason?: string | null;
  // Phase 2: reason populated when status = BLOCKED_STOCK_UNAVAILABLE
  stock_blocked_reason?: string | null;
  admin_override?: boolean;
  admin_override_reason?: string | null;
  admin_override_by_username?: string | null;
  admin_override_at?: string | null;
  created_by_id?: number | null;
  created_by_username?: string | null;
  updated_by_id?: number | null;
  updated_by_username?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  fulfillment_status?: string | null;
  is_terminal?: boolean;
  is_active_delivery?: boolean;
  normal_delivery_pending?: boolean;
  normal_delivery_completed?: boolean;
  return_pickup_required?: boolean;
  return_pickup_completed?: boolean;
  history_only?: boolean;
  source_status?: string | null;
  source_reversed?: boolean;
  source_archived?: boolean;
  is_actionable?: boolean;
  history_count?: number;
  inventory_stock_status?: "available" | "not available" | "reserved" | "purchase needed" | string;
  inventory_available_qty?: string | null;
  kitting_checklist_verified?: boolean;
  kitting_verified_at?: string | null;
  kitting_verified_by_username?: string | null;
  kitting_notes?: string | null;
  kitting_checklist?: DeliveryKittingItem[];
  direct_sale_id?: number | null;
  sale_no?: string | null;
  invoice_document_no?: string | null;
  billing_invoice_id?: number | null;
  service_case_id?: number | null;
  case_no?: string | null;
  service_desk_status?: string | null;
  delivery_phase_label?: string | null;
  delivery_phase_code?: string | null;
  delivery_display?: string | null;
  delivery_status?: string | null;
  invoice_state?: string | null;
  payment_state?: string | null;
  stock_state?: string | null;
  stock_return_status?: string | null;
  delivery_state?: string | null;
  status_label?: string | null;
  case_id?: number | null;
  next_actions?: string[];
  blocking_reasons?: string[];
  action_endpoints?: {
    save_metadata?: string | null;
    schedule?: string | null;
    dispatch?: string | null;
    mark_delivered?: string | null;
    cancel?: string | null;
    note?: string | null;
    approve_payment_exception?: string | null;
  } | null;
  blocked_by_stock?: boolean;
  blocked_by_payment?: boolean;
  payment_exception_approved_at?: string | null;
  payment_exception_approved_by_username?: string | null;
  payment_exception_reason?: string | null;
  payment_exception_acknowledged?: boolean;
  payment_exception_outstanding_amount_snapshot?: string | null;
  links?: {
    open_invoice?: string | null;
    open_direct_sale?: string | null;
    open_customer?: string | null;
    open_service_case?: string | null;
  } | null;
  detail_hint?: string | null;
  grand_total?: string | null;
  balance_total?: string | null;
  received_total?: string | null;
  sale_number?: string | null;
  invoice_id?: number | null;
  invoice_number?: string | null;
  operational_notes?: string | null;
  failure_or_cancellation_reason?: string | null;
};

export type DeliveryReportSummary = {
  total: number;
  pending: number;
  scheduled: number;
  in_transit: number;
  dispatched: number;
  out_for_delivery: number;
  delivered: number;
  failed: number;
  cancelled: number;
  return_requested: number;
  returned: number;
  direct_sale_delivery_cases?: number;
};

export type DeliveryListResponse = {
  count: number;
  subscription_delivery_count?: number;
  direct_sale_delivery_count?: number;
  summary: DeliveryReportSummary;
  results: DeliveryRecord[];
};

export type SubscriptionPlanType = "EMI" | "RENT" | "LEASE";

export type DeliverySourceSubscription = {
  id: number;
  subscription_number?: string | null;
  plan_type: SubscriptionPlanType;
  contract_reference?: string | null;
  fulfillment_status?: string | null;
  customer_id?: number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  product_id?: number | null;
  product_name?: string | null;
  product_code?: string | null;
  batch_id?: number | null;
  batch_code?: string | null;
  lucky_id?: number | null;
  lucky_number?: number | null;
  delivery_summary?: (DeliveryRecord & { delivery_status?: DeliveryStatus; history_count?: number }) | null;
  created_at?: string | null;
};

export type DeliverySourceSubscriptionsResponse = {
  count: number;
  results: DeliverySourceSubscription[];
};

export type DeliverySourceSubscriptionPrefill = {
  source: DeliverySourceSubscription;
  progress?: SubscriptionDeliveryProgress;
  defaults: {
    receiver_name?: string;
    receiver_phone?: string;
    delivery_address_snapshot?: string;
    notes?: string;
    batch_number?: number;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  };
};

export type AdminDeliveryQuery = {
  q?: string;
  status?: DeliveryStatus | "";
  customer?: number | string;
  subscription?: number | string;
  batch?: number | string;
  bucket?: DeliveryBucket;
  date_from?: string;
  date_to?: string;
  include_direct_sale_cases?: boolean;
  source_type?: "ALL" | "SUBSCRIPTION" | "DIRECT_SALE";
  sale?: string;
  invoice?: string;
};

export type DeliverySourceDirectSale = {
  id: number;
  sale_no?: string | null;
  status?: string | null;
  delivery_required?: boolean;
  customer_id?: number | null;
  customer_name_snapshot?: string | null;
  customer_phone_snapshot?: string | null;
  grand_total?: string | null;
  received_total?: string | null;
  balance_total?: string | null;
  delivered_at?: string | null;
  billing_invoice_id?: number | null;
  invoice_document_no?: string | null;
  invoice_status?: string | null;
  delivery_preview?: {
    phase_code?: string | null;
    phase_label?: string | null;
    payment_state?: string | null;
    invoice_state?: string | null;
    stock_blocked?: boolean;
  };
  created_at?: string | null;
};

export type DeliverySourceDirectSalesResponse = {
  count: number;
  results: DeliverySourceDirectSale[];
};

export type DeliverySourceDirectSalePrefill = {
  source: DeliverySourceDirectSale;
  defaults: {
    receiver_name?: string;
    receiver_phone?: string;
    delivery_address_snapshot?: string;
    notes?: string;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  };
};

function toNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toStringOrNull(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  return null;
}

function toBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  return undefined;
}

function normalizeStatus(value: unknown): DeliveryStatus {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (
    normalized === "PENDING" ||
    normalized === "SCHEDULED" ||
    normalized === "BLOCKED_STOCK_UNAVAILABLE" ||
    normalized === "DISPATCHED" ||
    normalized === "OUT_FOR_DELIVERY" ||
    normalized === "DELIVERED" ||
    normalized === "FAILED" ||
    normalized === "CANCELLED" ||
    normalized === "RETURN_REQUESTED" ||
    normalized === "RETURNED"
  ) {
    return normalized;
  }
  return "PENDING";
}

export function normalizeDeliveryRecord(payload: unknown): DeliveryRecord {
  const row = (payload ?? {}) as Record<string, unknown>;

  return {
    id: toNumber(row.id),
    record_kind:
      row.record_kind === "DIRECT_SALE_CASE" || row.record_kind === "DIRECT_SALE_DELIVERY" || row.record_kind === "SUBSCRIPTION_DELIVERY"
        ? row.record_kind
        : undefined,
    source_type:
      row.source_type === "SUBSCRIPTION" || row.source_type === "DIRECT_SALE" ? row.source_type : undefined,
    source_label: toStringOrNull(row.source_label),
    subscription: toNullableNumber(row.subscription),
    subscription_id:
      toNullableNumber(row.subscription_id) ?? toNullableNumber(row.subscription),
    subscription_number: toStringOrNull(row.subscription_number),
    plan_type:
      row.plan_type === "EMI" || row.plan_type === "RENT" || row.plan_type === "LEASE"
        ? row.plan_type
        : null,
    customer_id: toNullableNumber(row.customer_id),
    customer_name: toStringOrNull(row.customer_name),
    customer_phone: toStringOrNull(row.customer_phone),
    product_id: toNullableNumber(row.product_id),
    product_name: toStringOrNull(row.product_name),
    product_code: toStringOrNull(row.product_code),
    batch_id: toNullableNumber(row.batch_id),
    batch_code: toStringOrNull(row.batch_code),
    partner_id: toNullableNumber(row.partner_id),
    partner_username: toStringOrNull(row.partner_username),
    lucky_id: toNullableNumber(row.lucky_id),
    lucky_number: toNullableNumber(row.lucky_number),
    status: normalizeStatus(row.status),
    delivery_reference: String(row.delivery_reference ?? ""),
    scheduled_date: toStringOrNull(row.scheduled_date),
    dispatched_at: toStringOrNull(row.dispatched_at),
    out_for_delivery_at: toStringOrNull(row.out_for_delivery_at),
    delivered_at: toStringOrNull(row.delivered_at),
    failed_at: toStringOrNull(row.failed_at),
    cancelled_at: toStringOrNull(row.cancelled_at),
    return_requested_at: toStringOrNull(row.return_requested_at),
    returned_at: toStringOrNull(row.returned_at),
    receiver_name: toStringOrNull(row.receiver_name),
    receiver_phone: toStringOrNull(row.receiver_phone),
    delivery_address_snapshot: toStringOrNull(row.delivery_address_snapshot),
    notes: toStringOrNull(row.notes),
    failure_reason: toStringOrNull(row.failure_reason),
    created_by_id: toNullableNumber(row.created_by_id),
    created_by_username: toStringOrNull(row.created_by_username),
    updated_by_id: toNullableNumber(row.updated_by_id),
    updated_by_username: toStringOrNull(row.updated_by_username),
    created_at: toStringOrNull(row.created_at),
    updated_at: toStringOrNull(row.updated_at),
    fulfillment_status: toStringOrNull(row.fulfillment_status),
    is_terminal: toBoolean(row.is_terminal),
    is_active_delivery: toBoolean(row.is_active_delivery),
    normal_delivery_pending: toBoolean(row.normal_delivery_pending),
    normal_delivery_completed: toBoolean(row.normal_delivery_completed),
    return_pickup_required: toBoolean(row.return_pickup_required),
    return_pickup_completed: toBoolean(row.return_pickup_completed),
    history_only: toBoolean(row.history_only),
    source_status: toStringOrNull(row.source_status),
    source_reversed: toBoolean(row.source_reversed),
    source_archived: toBoolean(row.source_archived),
    is_actionable: toBoolean(row.is_actionable),
    history_count: toNumber(row.history_count, 0) || undefined,
    inventory_stock_status: toStringOrNull(row.inventory_stock_status) || undefined,
    inventory_available_qty: toStringOrNull(row.inventory_available_qty),
    stock_blocked_reason: toStringOrNull(row.stock_blocked_reason),
    direct_sale_id: toNullableNumber(row.direct_sale_id),
    sale_no: toStringOrNull(row.sale_no),
    sale_number: toStringOrNull(row.sale_number) ?? toStringOrNull(row.sale_no),
    invoice_id: toNullableNumber(row.invoice_id) ?? toNullableNumber(row.billing_invoice_id),
    invoice_number: toStringOrNull(row.invoice_number) ?? toStringOrNull(row.invoice_document_no),
    invoice_document_no: toStringOrNull(row.invoice_document_no) ?? toStringOrNull(row.invoice_number),
    billing_invoice_id: toNullableNumber(row.billing_invoice_id) ?? toNullableNumber(row.invoice_id),
    service_case_id: toNullableNumber(row.service_case_id),
    case_no: toStringOrNull(row.case_no),
    service_desk_status: toStringOrNull(row.service_desk_status),
    delivery_phase_label: toStringOrNull(row.delivery_phase_label),
    delivery_phase_code: toStringOrNull(row.delivery_phase_code),
    delivery_display:
      toStringOrNull(row.delivery_display) ??
      toStringOrNull(row.delivery_phase_label),
    delivery_status: toStringOrNull(row.delivery_status) ?? toStringOrNull(row.delivery_phase_code),
    invoice_state: toStringOrNull(row.invoice_state),
    payment_state: toStringOrNull(row.payment_state),
    stock_state: toStringOrNull(row.stock_state),
    stock_return_status: toStringOrNull(row.stock_return_status),
    delivery_state: toStringOrNull(row.delivery_state),
    status_label: toStringOrNull(row.status_label),
    case_id: toNullableNumber(row.case_id),
    next_actions: Array.isArray(row.next_actions)
      ? (row.next_actions.filter((entry) => typeof entry === "string") as string[])
      : [],
    blocking_reasons: Array.isArray(row.blocking_reasons)
      ? (row.blocking_reasons.filter((entry) => typeof entry === "string") as string[])
      : [],
    action_endpoints:
      row.action_endpoints && typeof row.action_endpoints === "object"
        ? ({
            save_metadata: toStringOrNull((row.action_endpoints as Record<string, unknown>).save_metadata),
            schedule: toStringOrNull((row.action_endpoints as Record<string, unknown>).schedule),
            dispatch: toStringOrNull((row.action_endpoints as Record<string, unknown>).dispatch),
            mark_delivered: toStringOrNull((row.action_endpoints as Record<string, unknown>).mark_delivered),
            cancel: toStringOrNull((row.action_endpoints as Record<string, unknown>).cancel),
            note: toStringOrNull((row.action_endpoints as Record<string, unknown>).note),
            approve_payment_exception: toStringOrNull(
              (row.action_endpoints as Record<string, unknown>).approve_payment_exception
            ),
          } as DeliveryRecord["action_endpoints"])
        : null,
    links:
      row.links && typeof row.links === "object"
        ? ({
            open_invoice: toStringOrNull((row.links as Record<string, unknown>).open_invoice),
            open_direct_sale: toStringOrNull((row.links as Record<string, unknown>).open_direct_sale),
            open_customer: toStringOrNull((row.links as Record<string, unknown>).open_customer),
            open_service_case: toStringOrNull((row.links as Record<string, unknown>).open_service_case),
          } as DeliveryRecord["links"])
        : null,
    detail_hint: toStringOrNull(row.detail_hint),
    van_number: toStringOrNull(row.van_number),
    transport_boy_name: toStringOrNull(row.transport_boy_name),
    transport_boy_phone: toStringOrNull(row.transport_boy_phone),
    van_fare: toStringOrNull(row.van_fare),
    transport_notes: toStringOrNull(row.transport_notes),
    grand_total: toStringOrNull(row.grand_total),
    balance_total: toStringOrNull(row.balance_total),
    received_total: toStringOrNull(row.received_total),
    operational_notes: toStringOrNull(row.operational_notes) ?? toStringOrNull(row.notes),
    failure_or_cancellation_reason:
      toStringOrNull(row.failure_or_cancellation_reason) ?? toStringOrNull(row.failure_reason),
    blocked_by_stock: row.blocked_by_stock === true,
    blocked_by_payment: row.blocked_by_payment === true,
    payment_exception_approved_at: toStringOrNull(row.payment_exception_approved_at),
    payment_exception_approved_by_username: toStringOrNull(row.payment_exception_approved_by_username),
    payment_exception_reason: toStringOrNull(row.payment_exception_reason),
    payment_exception_acknowledged: row.payment_exception_acknowledged === true,
    payment_exception_outstanding_amount_snapshot: toStringOrNull(row.payment_exception_outstanding_amount_snapshot),
    batch_number: typeof row.batch_number === "number" ? row.batch_number : 1,
    delivery_items: Array.isArray(row.delivery_items) ? (row.delivery_items as DeliveryBatchItem[]) : [],
    delivery_progress: (row.delivery_progress as SubscriptionDeliveryProgress) || null,
  };
}

export function normalizeDeliverySummary(payload: unknown): DeliveryReportSummary {
  const row = (payload ?? {}) as Record<string, unknown>;
  return {
    total: toNumber(row.total, 0),
    pending: toNumber(row.pending, 0),
    scheduled: toNumber(row.scheduled, 0),
    in_transit: toNumber(row.in_transit, 0),
    dispatched: toNumber(row.dispatched, 0),
    out_for_delivery: toNumber(row.out_for_delivery, 0),
    delivered: toNumber(row.delivered, 0),
    failed: toNumber(row.failed, 0),
    cancelled: toNumber(row.cancelled, 0),
    return_requested: toNumber(row.return_requested, 0),
    returned: toNumber(row.returned, 0),
    direct_sale_delivery_cases: toNumber(row.direct_sale_delivery_cases, 0) || undefined,
  };
}

export function normalizeDeliveryListResponse(payload: unknown): DeliveryListResponse {
  const root = (payload ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results) ? root.results : [];

  return {
    count: toNumber(root.count, 0),
    subscription_delivery_count: toNumber(root.subscription_delivery_count, 0) || undefined,
    direct_sale_delivery_count: toNumber(root.direct_sale_delivery_count, 0) || undefined,
    summary: normalizeDeliverySummary(root.summary),
    results: results.map(normalizeDeliveryRecord),
  };
}

function normalizePlanType(value: unknown): SubscriptionPlanType {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (normalized === "EMI" || normalized === "RENT" || normalized === "LEASE") return normalized;
  return "EMI";
}

export function normalizeDeliverySourceSubscription(payload: unknown): DeliverySourceSubscription {
  const row = (payload ?? {}) as Record<string, unknown>;
  const deliverySummaryRaw = row.delivery_summary ?? null;
  const deliverySummary =
    deliverySummaryRaw && typeof deliverySummaryRaw === "object"
      ? ({
          ...normalizeDeliveryRecord(deliverySummaryRaw),
          delivery_status: normalizeStatus((deliverySummaryRaw as Record<string, unknown>).delivery_status),
          history_count: toNumber((deliverySummaryRaw as Record<string, unknown>).history_count, 0) || undefined,
        } as DeliverySourceSubscription["delivery_summary"])
      : null;

  return {
    id: toNumber(row.id),
    subscription_number: toStringOrNull(row.subscription_number),
    plan_type: normalizePlanType(row.plan_type),
    contract_reference: toStringOrNull(row.contract_reference),
    fulfillment_status: toStringOrNull(row.fulfillment_status),
    customer_id: toNullableNumber(row.customer_id),
    customer_name: toStringOrNull(row.customer_name),
    customer_phone: toStringOrNull(row.customer_phone),
    product_id: toNullableNumber(row.product_id),
    product_name: toStringOrNull(row.product_name),
    product_code: toStringOrNull(row.product_code),
    batch_id: toNullableNumber(row.batch_id),
    batch_code: toStringOrNull(row.batch_code),
    lucky_id: toNullableNumber(row.lucky_id),
    lucky_number: toNullableNumber(row.lucky_number),
    delivery_summary: deliverySummary,
    created_at: toStringOrNull(row.created_at),
  };
}

export function normalizeDeliverySourceSubscriptionsResponse(payload: unknown): DeliverySourceSubscriptionsResponse {
  const root = (payload ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results) ? root.results : [];
  return {
    count: toNumber(root.count, 0),
    results: results.map(normalizeDeliverySourceSubscription),
  };
}

export function normalizeDeliverySourceSubscriptionPrefill(payload: unknown): DeliverySourceSubscriptionPrefill {
  const root = (payload ?? {}) as Record<string, unknown>;
  const defaults = (root.defaults ?? {}) as Record<string, unknown>;
  return {
    source: normalizeDeliverySourceSubscription(root.source),
    defaults: {
      receiver_name: toStringOrNull(defaults.receiver_name) ?? "",
      receiver_phone: toStringOrNull(defaults.receiver_phone) ?? "",
      delivery_address_snapshot: toStringOrNull(defaults.delivery_address_snapshot) ?? "",
      notes: toStringOrNull(defaults.notes) ?? "",
    },
  };
}

export function normalizeDeliverySourceDirectSale(payload: unknown): DeliverySourceDirectSale {
  const row = (payload ?? {}) as Record<string, unknown>;
  const previewRaw = row.delivery_preview;
  const preview =
    previewRaw && typeof previewRaw === "object"
      ? {
          phase_code: toStringOrNull((previewRaw as Record<string, unknown>).phase_code),
          phase_label: toStringOrNull((previewRaw as Record<string, unknown>).phase_label),
          payment_state: toStringOrNull((previewRaw as Record<string, unknown>).payment_state),
          invoice_state: toStringOrNull((previewRaw as Record<string, unknown>).invoice_state),
          stock_blocked:
            typeof (previewRaw as Record<string, unknown>).stock_blocked === "boolean"
              ? Boolean((previewRaw as Record<string, unknown>).stock_blocked)
              : undefined,
        }
      : undefined;

  return {
    id: toNumber(row.id),
    sale_no: toStringOrNull(row.sale_no),
    status: toStringOrNull(row.status),
    delivery_required: typeof row.delivery_required === "boolean" ? row.delivery_required : undefined,
    customer_id: toNullableNumber(row.customer_id),
    customer_name_snapshot: toStringOrNull(row.customer_name_snapshot),
    customer_phone_snapshot: toStringOrNull(row.customer_phone_snapshot),
    grand_total: toStringOrNull(row.grand_total),
    received_total: toStringOrNull(row.received_total),
    balance_total: toStringOrNull(row.balance_total),
    delivered_at: toStringOrNull(row.delivered_at),
    billing_invoice_id: toNullableNumber(row.billing_invoice_id),
    invoice_document_no: toStringOrNull(row.invoice_document_no),
    invoice_status: toStringOrNull(row.invoice_status),
    delivery_preview: preview,
    created_at: toStringOrNull(row.created_at),
  };
}

export function normalizeDeliverySourceDirectSalePrefill(payload: unknown): DeliverySourceDirectSalePrefill {
  const root = (payload ?? {}) as Record<string, unknown>;
  const defaults = (root.defaults ?? {}) as Record<string, unknown>;
  return {
    source: normalizeDeliverySourceDirectSale(root.source),
    defaults: {
      receiver_name: toStringOrNull(defaults.receiver_name) ?? "",
      receiver_phone: toStringOrNull(defaults.receiver_phone) ?? "",
      delivery_address_snapshot: toStringOrNull(defaults.delivery_address_snapshot) ?? "",
      notes: toStringOrNull(defaults.notes) ?? "",
    },
  };
}

function buildQuery(params: AdminDeliveryQuery = {}): string {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.status) search.set("status", params.status);
  if (params.customer !== undefined && params.customer !== "") search.set("customer", String(params.customer));
  if (params.subscription !== undefined && params.subscription !== "") search.set("subscription", String(params.subscription));
  if (params.batch !== undefined && params.batch !== "") search.set("batch", String(params.batch));
  if (params.bucket) search.set("bucket", params.bucket);
  if (params.date_from) search.set("date_from", params.date_from);
  if (params.date_to) search.set("date_to", params.date_to);
  if (params.include_direct_sale_cases === false) {
    search.set("include_direct_sale_cases", "false");
  }
  if (params.source_type && params.source_type !== "ALL") {
    search.set("source_type", params.source_type);
  }
  if (params.sale?.trim()) {
    search.set("sale", params.sale.trim());
  }
  if (params.invoice?.trim()) {
    search.set("invoice", params.invoice.trim());
  }

  const query = search.toString();
  return query ? `?${query}` : "";
}

export async function listAdminDeliveries(params: AdminDeliveryQuery = {}): Promise<DeliveryListResponse> {
  const payload = await apiFetch<unknown>(`/admin/deliveries/${buildQuery(params)}`);
  return normalizeDeliveryListResponse(payload);
}

export async function getAdminDeliverySummary(params: AdminDeliveryQuery = {}): Promise<DeliveryReportSummary> {
  const payload = await apiFetch<unknown>(`/admin/deliveries/summary/${buildQuery(params)}`);
  return normalizeDeliverySummary(payload);
}

export async function getAdminDelivery(id: number | string): Promise<DeliveryRecord> {
  const payload = await apiFetch<unknown>(`/admin/deliveries/${id}/`);
  return normalizeDeliveryRecord(payload);
}

export async function getAdminDirectSaleDeliveryCase(caseId: number | string): Promise<DeliveryRecord> {
  const payload = await apiFetch<unknown>(`/admin/deliveries/direct-sale-cases/${caseId}/`);
  return normalizeDeliveryRecord(payload);
}

export type DeliveryEligibility = {
  eligible: boolean;
  reason: string;
  paid_emi_count: number;
  total_emi_count: number;
  paid_ratio: string;
  is_winner: boolean;
  is_completed: boolean;
  subscription_id: number;
  customer_name: string;
  product_name: string;
};

export async function checkDeliveryEligibility(subscriptionId: number): Promise<DeliveryEligibility> {
  return apiFetch<DeliveryEligibility>(`/admin/deliveries/eligibility/${subscriptionId}/`);
}

export async function createAdminDelivery(
  payload:
    | {
        subscription: number;
        status?: "PENDING" | "SCHEDULED";
        delivery_reference?: string;
        scheduled_date?: string | null;
        receiver_name?: string;
        receiver_phone?: string;
        delivery_address_snapshot?: string;
        notes?: string;
        van_number?: string;
        transport_boy_name?: string;
        transport_boy_phone?: string;
        van_fare?: string;
        transport_notes?: string;
        admin_override?: boolean;
        admin_override_reason?: string;
        batch_number?: number;
        items?: {
          product_id: number;
          quantity: number;
          contract_item_id?: number | null;
          notes?: string;
        }[];
      }
    | { direct_sale: number }
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>("/admin/deliveries/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

export async function listAdminDeliverySourceDirectSales(params: {
  q?: string;
  limit?: number;
}): Promise<DeliverySourceDirectSalesResponse> {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (typeof params.limit === "number") search.set("limit", String(params.limit));
  const query = search.toString();
  const payload = await apiFetch<unknown>(`/admin/deliveries/sources/direct-sales/${query ? `?${query}` : ""}`);
  const root = (payload ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results) ? root.results : [];
  return {
    count: toNumber(root.count, 0),
    results: results.map(normalizeDeliverySourceDirectSale),
  };
}

export async function getAdminDeliverySourceDirectSalePrefill(
  directSaleId: number | string
): Promise<DeliverySourceDirectSalePrefill> {
  const payload = await apiFetch<unknown>(`/admin/deliveries/sources/direct-sales/${directSaleId}/prefill/`);
  return normalizeDeliverySourceDirectSalePrefill(payload);
}

export async function listAdminDeliverySourceSubscriptions(params: {
  q?: string;
  plan_type?: SubscriptionPlanType;
  limit?: number;
}): Promise<DeliverySourceSubscriptionsResponse> {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.plan_type) search.set("plan_type", params.plan_type);
  if (typeof params.limit === "number") search.set("limit", String(params.limit));
  const query = search.toString();
  const payload = await apiFetch<unknown>(`/admin/deliveries/sources/subscriptions/${query ? `?${query}` : ""}`);
  return normalizeDeliverySourceSubscriptionsResponse(payload);
}

export async function getAdminDeliverySourceSubscriptionPrefill(
  subscriptionId: number | string
): Promise<DeliverySourceSubscriptionPrefill> {
  const payload = await apiFetch<unknown>(
    `/admin/deliveries/sources/subscriptions/${subscriptionId}/prefill/`
  );
  return normalizeDeliverySourceSubscriptionPrefill(payload);
}

export async function updateAdminDelivery(
  id: number | string,
  payload: {
    scheduled_date?: string | null;
    receiver_name?: string;
    receiver_phone?: string;
    delivery_address_snapshot?: string;
    notes?: string;
    failure_reason?: string;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  }
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>(`/admin/deliveries/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

export async function transitionAdminDelivery(
  id: number | string,
  payload: {
    status: DeliveryStatus;
    scheduled_date?: string | null;
    receiver_name?: string;
    receiver_phone?: string;
    notes?: string;
    failure_reason?: string;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  }
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>(`/admin/deliveries/${id}/transition/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

export async function splitAdminDelivery(
  id: number | string,
  deliveredItems: Array<{ delivery_item_id: number; quantity: number }>,
  remainingScheduledDate?: string,
  notes?: string,
): Promise<void> {
  await apiFetch(`/admin/deliveries/${id}/split/`, {
    method: "POST",
    body: JSON.stringify({ delivered_items: deliveredItems, remaining_scheduled_date: remainingScheduledDate || null, notes: notes || "" }),
  });
}

export async function markAdminDeliveryDelivered(
  id: number | string,
  payload: {
    receiver_name?: string;
    receiver_phone?: string;
    notes?: string;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  }
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>(`/admin/deliveries/${id}/mark-delivered/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

export async function markAdminDeliveryFailed(
  id: number | string,
  payload: {
    reason: string;
    notes?: string;
  }
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>(`/admin/deliveries/${id}/mark-failed/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

export async function cancelAdminDelivery(
  id: number | string,
  payload: {
    reason: string;
    notes?: string;
  }
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>(`/admin/deliveries/${id}/cancel/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

export async function requestAdminDeliveryReturn(
  id: number | string,
  payload: { notes?: string } = {}
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>(`/admin/deliveries/${id}/request-return/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

export async function markAdminDeliveryReturned(
  id: number | string,
  payload: { notes?: string } = {}
): Promise<DeliveryRecord> {
  const response = await apiFetch<unknown>(`/admin/deliveries/${id}/mark-returned/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response);
}

async function postDirectSaleCaseAction(path: string, payload: Record<string, unknown>): Promise<DeliveryRecord> {
  const response = await apiFetch<{ delivery?: unknown }>(path, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDeliveryRecord(response?.delivery ?? {});
}

export async function scheduleDirectSaleDeliveryCase(
  caseId: number | string,
  payload: {
    scheduled_date?: string | null;
    receiver_name?: string;
    receiver_phone?: string;
    delivery_address_snapshot?: string;
    notes?: string;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  }
): Promise<DeliveryRecord> {
  return postDirectSaleCaseAction(`/admin/deliveries/direct-sale-cases/${caseId}/schedule/`, payload);
}

export async function dispatchDirectSaleDeliveryCase(
  caseId: number | string,
  payload: {
    notes?: string;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  } = {}
): Promise<DeliveryRecord> {
  return postDirectSaleCaseAction(`/admin/deliveries/direct-sale-cases/${caseId}/dispatch/`, payload);
}

export async function markDirectSaleDeliveryCaseDelivered(
  caseId: number | string,
  payload: {
    receiver_name?: string;
    receiver_phone?: string;
    delivery_note?: string;
    delivered_at?: string | null;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  }
): Promise<DeliveryRecord> {
  return postDirectSaleCaseAction(`/admin/deliveries/direct-sale-cases/${caseId}/mark-delivered/`, payload);
}

export async function cancelDirectSaleDeliveryCase(
  caseId: number | string,
  payload: { reason: string; notes?: string }
): Promise<DeliveryRecord> {
  return postDirectSaleCaseAction(`/admin/deliveries/direct-sale-cases/${caseId}/cancel/`, payload);
}

export async function updateDirectSaleDeliveryCaseMetadata(
  caseId: number | string,
  payload: {
    scheduled_date?: string | null;
    receiver_name?: string;
    receiver_phone?: string;
    delivery_address_snapshot?: string;
    failure_or_cancellation_reason?: string;
    operational_notes?: string;
    van_number?: string;
    transport_boy_name?: string;
    transport_boy_phone?: string;
    van_fare?: string;
    transport_notes?: string;
  }
): Promise<DeliveryRecord> {
  const response = await apiFetch<{ delivery?: unknown }>(
    `/admin/deliveries/direct-sale-cases/${caseId}/metadata/`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    }
  );
  return normalizeDeliveryRecord(response?.delivery ?? {});
}

export async function addDirectSaleDeliveryCaseNote(
  caseId: number | string,
  payload: { note: string }
): Promise<DeliveryRecord> {
  return postDirectSaleCaseAction(`/admin/deliveries/direct-sale-cases/${caseId}/note/`, payload);
}

export async function approveDirectSaleDeliveryPaymentException(
  caseId: number | string,
  payload: { reason: string; acknowledgement: boolean }
): Promise<DeliveryRecord> {
  return postDirectSaleCaseAction(`/admin/deliveries/direct-sale-cases/${caseId}/approve-payment-exception/`, payload);
}

export async function verifyDeliveryKitting(
  id: number | string,
  payload: { items?: any[]; notes?: string } = {},
  isDirectSale = false
): Promise<DeliveryRecord> {
  const url = isDirectSale
    ? `/admin/deliveries/direct-sale-cases/${id}/verify-kitting/`
    : `/admin/deliveries/${id}/verify-kitting/`;
  const response = await apiFetch<unknown>(url, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const data = (response && typeof response === "object" && "delivery" in response)
    ? (response as { delivery: unknown }).delivery
    : response;
  return normalizeDeliveryRecord(data);
}

export async function listCustomerDeliveries(params: {
  status?: DeliveryStatus | "";
  subscription?: number | string;
} = {}): Promise<DeliveryListResponse> {
  const search = new URLSearchParams();
  if (params.status) search.set("status", params.status);
  if (params.subscription !== undefined && params.subscription !== "") {
    search.set("subscription", String(params.subscription));
  }
  const query = search.toString();
  const payload = await apiFetch<unknown>(`/customer/deliveries/${query ? `?${query}` : ""}`);
  return normalizeDeliveryListResponse(payload);
}

export async function getCustomerDelivery(id: number | string): Promise<DeliveryRecord> {
  const payload = await apiFetch<unknown>(`/customer/deliveries/${id}/`);
  return normalizeDeliveryRecord(payload);
}

export type PhasedReleasePaymentPosture = "CLEAN_ON_TIME" | "MINOR_DELAY" | "ARREARS_HOLD";

export type PhasedReleaseLane =
  | "SFEMI_BENEFICIARY"
  | "TENURE_COMPLETED"
  | "PHASED_RELEASE_WINDOW"
  | "ARREARS_HOLD"
  | "TOO_EARLY"
  | "ALREADY_RELEASED";

export type PhasedReleaseRow = {
  subscription_id: number;
  subscription_number?: string | null;
  contract_reference?: string | null;
  status: string;
  batch_id?: number | null;
  batch_code?: string | null;
  sfemi_id_number?: string | null;
  customer_id?: number | null;
  customer_name: string;
  customer_phone: string;
  kyc_verified: boolean;
  product_id?: number | null;
  product_name: string;
  tenure_months: number;
  total_emi_count: number;
  paid_emi_count: number;
  waived_emi_count: number;
  overdue_emi_count: number;
  pending_future_count: number;
  paid_ratio_pct: number;
  payment_posture: PhasedReleasePaymentPosture;
  release_lane: PhasedReleaseLane;
  has_delivered: boolean;
  has_open_delivery: boolean;
  latest_delivery_id?: number | null;
  latest_delivery_status?: string | null;
};

export type PhasedReleaseQueueResponse = {
  filters: {
    batch_id: number | null;
    min_paid_months: number;
    max_paid_months: number | null;
    zero_arrears_only: boolean;
    include_released: boolean;
    q: string;
    limit: number;
  };
  summary: {
    total_active_sfemi: number;
    beneficiary_ready_count: number;
    completed_ready_count: number;
    phased_candidate_count: number;
    arrears_held_count: number;
    already_delivered_count: number;
  };
  batches: Array<{
    id: number;
    batch_code: string;
    duration_months: number;
    status: string;
  }>;
  total_matched: number;
  results: PhasedReleaseRow[];
  safety_contract?: string;
};

export async function getPhasedReleaseQueue(params: {
  batch_id?: number | string | null;
  min_paid_months?: number;
  max_paid_months?: number | "all" | null;
  zero_arrears_only?: boolean;
  include_released?: boolean;
  q?: string;
  limit?: number;
} = {}): Promise<PhasedReleaseQueueResponse> {
  const search = new URLSearchParams();
  if (params.batch_id !== undefined && params.batch_id !== null && String(params.batch_id).trim() !== "") {
    search.set("batch_id", String(params.batch_id));
  }
  if (params.min_paid_months !== undefined) {
    search.set("min_paid_months", String(params.min_paid_months));
  }
  if (params.max_paid_months !== undefined && params.max_paid_months !== null) {
    search.set("max_paid_months", String(params.max_paid_months));
  }
  if (params.zero_arrears_only !== undefined) {
    search.set("zero_arrears_only", params.zero_arrears_only ? "true" : "false");
  }
  if (params.include_released !== undefined) {
    search.set("include_released", params.include_released ? "true" : "false");
  }
  if (params.q && params.q.trim()) {
    search.set("q", params.q.trim());
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  const query = search.toString();
  return apiFetch<PhasedReleaseQueueResponse>(
    `/admin/deliveries/phased-release-queue/${query ? `?${query}` : ""}`
  );
}
