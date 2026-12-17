import { API_BASE_URL, API_TIMEOUT_MS } from "@/lib/constants";
import { getActiveBranchId } from "@/lib/branch-store";
import { clearSession, getStoredSession } from "@/lib/auth/session";
import {
  getAccessToken,
  getRefreshToken,
  setAccessToken,
  setRefreshToken,
} from "@/lib/auth/tokens";
import { refreshTokenRequest } from "@/services/auth.service";
import {
  adjustLocalStockCache,
  enqueueOutboxItem,
  getCachedData,
  mergeDeltaCache,
  setCachedData,
} from "@/lib/offline/offline-db";
import {
  isEffectiveOffline,
  markServerReachable,
  markServerUnreachable,
  probeServerHealth,
} from "@/lib/offline/network-status";

export class ApiError extends Error {
  status: number;
  body: unknown;
  readableMessage: string;
  fieldErrors: Record<string, string[]>;
  rawBodyPreview: string;

  constructor(
    message: string,
    status: number,
    body: unknown = null,
    fieldErrors: Record<string, string[]> = {},
    rawBodyPreview = ""
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.readableMessage = message;
    this.fieldErrors = fieldErrors;
    this.rawBodyPreview = rawBodyPreview;
  }
}

export type ApiFetchBody =
  | BodyInit
  | Record<string, unknown>
  | unknown[]
  | null
  | undefined;

export type ApiFetchOptions = Omit<RequestInit, "body" | "headers"> & {
  headers?: HeadersInit;
  body?: ApiFetchBody;
  /**
   * GET-only request deadline. Use `null` or `0` for a deliberately unbounded
   * download/stream. Mutation requests are never timed out by this shared
   * client because aborting a financial write does not prove it was not posted.
   */
  timeoutMs?: number | null;
};

const inFlightGetRequests = new Map<string, Promise<unknown>>();
let refreshAccessTokenPromise: Promise<string | null> | null = null;

type ManagedRequestSignal = {
  signal: AbortSignal | null | undefined;
  cleanup: () => void;
};

function getRequestTimeoutMs(
  method: string,
  configuredTimeoutMs: number | null | undefined
): number | null {
  if (method !== "GET") return null;
  if (configuredTimeoutMs === null || configuredTimeoutMs === 0) return null;

  const timeoutMs = configuredTimeoutMs ?? API_TIMEOUT_MS;
  return Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : API_TIMEOUT_MS;
}

function createManagedRequestSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number | null
): ManagedRequestSignal {
  if (timeoutMs === null) {
    return { signal: callerSignal, cleanup: () => undefined };
  }

  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const abortFromCaller = (): void => {
    controller.abort(callerSignal?.reason);
  };

  const cleanup = (): void => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    callerSignal?.removeEventListener("abort", abortFromCaller);
  };

  if (callerSignal?.aborted) {
    abortFromCaller();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
    timeoutId = setTimeout(() => {
      controller.abort(
        new DOMException(
          `GET request timed out after ${timeoutMs}ms`,
          "TimeoutError"
        )
      );
    }, timeoutMs);
  }

  return { signal: controller.signal, cleanup };
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  if (!headers) return {};

  if (headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }

  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }

  return headers as Record<string, string>;
}

function hasHeader(headers: Record<string, string>, key: string): boolean {
  const lower = key.toLowerCase();
  return Object.keys(headers).some((headerKey) => headerKey.toLowerCase() === lower);
}

function deleteHeader(headers: Record<string, string>, key: string): void {
  const lower = key.toLowerCase();

  for (const headerKey of Object.keys(headers)) {
    if (headerKey.toLowerCase() === lower) {
      delete headers[headerKey];
    }
  }
}

function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const base = API_BASE_URL.replace(/\/+$/, "");
  // `API_BASE_URL` is normalized to end with `/api/v1` (see `lib/env.ts`). Many
  // call sites still pass absolute API paths like `/api/v1/...`; concatenating
  // blindly would produce `/api/v1/api/v1/...` and break requests at runtime.
  if (base.endsWith("/api/v1") && normalizedPath.startsWith("/api/v1")) {
    return `${base}${normalizedPath.slice("/api/v1".length) || ""}`;
  }
  return `${base}${normalizedPath}`;
}

function buildPaymentCollectionIdempotencyKey(): string {
  const randomUUID = globalThis.crypto?.randomUUID?.();
  if (randomUUID) return `client-payment:${randomUUID}`;
  return `client-payment:${Date.now()}:${Math.random().toString(36).slice(2)}`;
}

function isPaymentCollectionMutation(path: string, method: string | undefined): boolean {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const normalizedMethod = (method || "GET").toUpperCase();
  if (normalizedMethod !== "POST") return false;
  return (
    normalizedPath.endsWith("/admin/payments/collect/") ||
    normalizedPath.endsWith("/cashier/collect-payment/")
  );
}

function withPaymentCollectionIdempotency(
  path: string,
  method: string | undefined,
  body: ApiFetchBody
): ApiFetchBody {
  if (!isPaymentCollectionMutation(path, method)) return body;
  if (body == null) return body;

  if (typeof body === "string" && looksLikeJsonString(body)) {
    try {
      const parsed = JSON.parse(body) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.idempotency_key === "string" && record.idempotency_key.trim()) {
          return body;
        }
        return JSON.stringify({
          ...record,
          idempotency_key: buildPaymentCollectionIdempotencyKey(),
        });
      }
    } catch {
      return body;
    }
  }

  if (typeof body === "object" && body !== null && !isBodyInitLike(body) && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if (typeof record.idempotency_key === "string" && record.idempotency_key.trim()) {
      return body;
    }
    return {
      ...record,
      idempotency_key: buildPaymentCollectionIdempotencyKey(),
    };
  }

  return body;
}

type ParsedResponseBody = {
  body: unknown;
  rawText: string;
};

function trimBodyPreview(value: string): string {
  return value.slice(0, 500);
}

function appendFieldError(
  target: Record<string, string[]>,
  key: string,
  message: string
): void {
  const normalizedKey = key.trim() || "non_field_errors";
  const normalizedMessage = message.trim();
  if (!normalizedMessage) return;
  if (!target[normalizedKey]) target[normalizedKey] = [];
  if (!target[normalizedKey].includes(normalizedMessage)) {
    target[normalizedKey].push(normalizedMessage);
  }
}

function collectFieldErrors(
  value: unknown,
  target: Record<string, string[]>,
  prefix = ""
): void {
  if (typeof value === "string") {
    appendFieldError(target, prefix || "non_field_errors", value);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((entry) => collectFieldErrors(entry, target, prefix));
    return;
  }

  if (!value || typeof value !== "object") return;

  const record = value as Record<string, unknown>;
  Object.entries(record).forEach(([key, entry]) => {
    if (key === "status") return;
    const nextPrefix = key === "non_field_errors" ? (prefix || key) : prefix ? `${prefix}.${key}` : key;
    collectFieldErrors(entry, target, nextPrefix);
  });
}

function flattenFieldErrors(body: unknown): Record<string, string[]> {
  const fieldErrors: Record<string, string[]> = {};
  collectFieldErrors(body, fieldErrors);
  return fieldErrors;
}

function firstFieldError(fieldErrors: Record<string, string[]>): string | null {
  for (const [field, values] of Object.entries(fieldErrors)) {
    const first = values.find((value) => value.trim().length > 0);
    if (!first) continue;
    if (field === "non_field_errors") return first;
    return `${field}: ${first}`;
  }
  return null;
}

async function parseResponseBody(response: Response): Promise<ParsedResponseBody> {
  const rawText = await response.text().catch(() => "");
  if (!rawText.trim()) return { body: null, rawText: "" };

  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json") || looksLikeJsonString(rawText)) {
    try {
      return { body: JSON.parse(rawText), rawText };
    } catch {
      return { body: rawText, rawText };
    }
  }

  return { body: rawText, rawText };
}

function resolveErrorMessage(body: unknown, status: number): string {
  if (typeof body === "string" && body.trim()) {
    const trimmed = body.trim();
    if (
      trimmed.startsWith("<!doctype") ||
      trimmed.startsWith("<!DOCTYPE") ||
      trimmed.startsWith("<html") ||
      trimmed.startsWith("<HTML") ||
      /<[a-z][\s\S]*>/i.test(trimmed)
    ) {
      if (status >= 500) {
        return "The server encountered an error while processing your request. Please try again or contact support.";
      }
      return `Request failed with status ${status}. Please try again.`;
    }
    return trimmed;
  }

  if (body && typeof body === "object") {
    const candidate = body as Record<string, unknown>;

    if (typeof candidate.detail === "string" && candidate.detail.trim()) {
      return candidate.detail;
    }

    if (typeof candidate.message === "string" && candidate.message.trim()) {
      return candidate.message;
    }

    if (typeof candidate.error === "string" && candidate.error.trim()) {
      return candidate.error;
    }

    if (
      Array.isArray(candidate.non_field_errors) &&
      candidate.non_field_errors.length > 0 &&
      typeof candidate.non_field_errors[0] === "string"
    ) {
      return candidate.non_field_errors[0];
    }

    for (const [field, value] of Object.entries(candidate)) {
      if (Array.isArray(value) && value.length > 0) {
        return `${field}: ${String(value[0])}`;
      }

      if (typeof value === "string" && value.trim()) {
        return `${field}: ${value}`;
      }
    }

    try {
      return JSON.stringify(candidate);
    } catch {
      return `Request failed (${status})`;
    }
  }

  return `Request failed (${status})`;
}

function shouldAttemptRefresh(
  path: string,
  responseStatus: number,
  alreadyRetried: boolean
): boolean {
  if (alreadyRetried) return false;
  if (responseStatus !== 401) return false;

  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const lower = normalizedPath.toLowerCase();

  if (lower.includes("/auth/login")) return false;
  if (lower.includes("/auth/refresh")) return false;
  if (lower.includes("/auth/logout")) return false;

  return true;
}

function isFormDataBody(value: unknown): value is FormData {
  return typeof FormData !== "undefined" && value instanceof FormData;
}

function isUrlSearchParamsBody(value: unknown): value is URLSearchParams {
  return typeof URLSearchParams !== "undefined" && value instanceof URLSearchParams;
}

function isBlobBody(value: unknown): value is Blob {
  return typeof Blob !== "undefined" && value instanceof Blob;
}

function isArrayBufferBody(value: unknown): value is ArrayBuffer {
  return typeof ArrayBuffer !== "undefined" && value instanceof ArrayBuffer;
}

function isReadableStreamBody(value: unknown): value is ReadableStream {
  return typeof ReadableStream !== "undefined" && value instanceof ReadableStream;
}

function isBodyInitLike(value: unknown): value is BodyInit {
  if (typeof value === "string") return true;
  if (isFormDataBody(value)) return true;
  if (isUrlSearchParamsBody(value)) return true;
  if (isBlobBody(value)) return true;
  if (isArrayBufferBody(value)) return true;
  if (isReadableStreamBody(value)) return true;

  if (
    typeof value === "object" &&
    value !== null &&
    typeof Uint8Array !== "undefined" &&
    value instanceof Uint8Array
  ) {
    return true;
  }

  if (
    typeof value === "object" &&
    value !== null &&
    typeof DataView !== "undefined" &&
    value instanceof DataView
  ) {
    return true;
  }

  return false;
}

function shouldJsonEncodeBody(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === "object" && value !== null && !isBodyInitLike(value);
}

function looksLikeJsonString(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;

  return (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  );
}

async function performAccessTokenRefresh(): Promise<string | null> {
  const refreshToken =
    getRefreshToken() ?? getStoredSession()?.refreshToken ?? null;

  if (!refreshToken) {
    clearSession();
    return null;
  }

  try {
    const body = await refreshTokenRequest(refreshToken);

    const nextAccessToken =
      typeof body.access === "string" && body.access.trim()
        ? body.access
        : null;

    if (!nextAccessToken) {
      clearSession();
      return null;
    }

    setAccessToken(nextAccessToken);

    if (typeof body.refresh === "string" && body.refresh.trim()) {
      setRefreshToken(body.refresh);
    }

    return nextAccessToken;
  } catch (err: unknown) {
    // CRITICAL OFFLINE GUARD: If offline, network connection is down,
    // or server returned 5xx / gateway / network error,
    // NEVER clear the user's session! Retain the existing token so admin offline work continues uninterrupted.
    if (typeof window !== "undefined") {
      if (!navigator.onLine || isEffectiveOffline()) {
        return getAccessToken();
      }
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (
        msg.includes("fetch") ||
        msg.includes("network") ||
        msg.includes("offline") ||
        msg.includes("timeout") ||
        msg.includes("abort") ||
        msg.includes("503") ||
        msg.includes("502") ||
        msg.includes("504")
      ) {
        return getAccessToken();
      }
    }
    clearSession();
    return null;
  }
}

async function refreshAccessToken(): Promise<string | null> {
  if (refreshAccessTokenPromise) {
    return refreshAccessTokenPromise;
  }

  refreshAccessTokenPromise = performAccessTokenRefresh();

  try {
    return await refreshAccessTokenPromise;
  } finally {
    refreshAccessTokenPromise = null;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: ApiFetchOptions = {},
  token?: string | null
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const canDedupe =
    typeof window !== "undefined" &&
    method === "GET" &&
    options.body == null &&
    options.signal == null;

  if (!canDedupe) {
    return apiFetchInternal<T>(path, options, token, false);
  }

  const accessToken =
    token ?? getAccessToken() ?? getStoredSession()?.accessToken ?? null;
  const activeBranchId = getActiveBranchId();
  const headers = Object.entries(normalizeHeaders(options.headers))
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([left], [right]) => left.localeCompare(right));
  const requestKey = JSON.stringify([
    path,
    accessToken,
    activeBranchId,
    options.credentials ?? null,
    options.cache ?? null,
    options.timeoutMs === undefined ? API_TIMEOUT_MS : options.timeoutMs,
    headers,
  ]);
  const existingRequest = inFlightGetRequests.get(requestKey);

  if (existingRequest) {
    return existingRequest as Promise<T>;
  }

  const request = apiFetchInternal<T>(path, options, accessToken, false).finally(
    () => {
      inFlightGetRequests.delete(requestKey);
    }
  );
  inFlightGetRequests.set(requestKey, request);
  return request;
}

function extractOfflineIdempotencyKey(
  headers: Record<string, string>,
  prefix: string
): string {
  const existing =
    headers["Idempotency-Key"] ||
    headers["idempotency-key"] ||
    headers["X-Idempotency-Key"] ||
    headers["x-idempotency-key"];
  if (existing && existing.trim()) return existing.trim();
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `${prefix}_${uuid}`;
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseMutationPayload(body: unknown): any {
  try {
    return typeof body === "string" ? JSON.parse(body) : (body as any) || {};
  } catch {
    return (body as any) || {};
  }
}

function isNonOfflineBypassAuthPath(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.includes("/auth/login") ||
    lower.includes("/auth/refresh") ||
    lower.includes("/auth/logout") ||
    lower.includes("/auth/google") ||
    lower.includes("/auth/register") ||
    lower.includes("/auth/forgot-password") ||
    lower.includes("/auth/reset-password")
  );
}

async function handleOfflineMutation<T>(
  path: string,
  method: string,
  body: unknown,
  headers: Record<string, string>
): Promise<T | null> {
  const normPath = path.toLowerCase();

  // Ephemeral realtime ticket — never queue in outbox
  if (normPath.includes("/realtime/ticket")) {
    return {
      ticket: "",
      expires_in: 0,
      stream_path: "",
      stream_lifetime_seconds: 0,
    } as unknown as T;
  }

  // Never queue auth credentials, read-only previews, calculations, or analytics
  if (
    isNonOfflineBypassAuthPath(normPath) ||
    normPath.includes("/analytics/") ||
    normPath.includes("/preview") ||
    normPath.includes("/calculate") ||
    normPath.includes("/health")
  ) {
    return null;
  }

  // 1. Direct Sale / POS Checkout
  if (normPath.includes("direct-sale") && (method === "POST" || method === "PATCH")) {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-POS-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_sale");

    // Optimistic local stock reduction for each sold product
    if (Array.isArray(parsedPayload?.lines)) {
      for (const line of parsedPayload.lines) {
        const prodId = Number(line?.product || line?.product_id);
        const qty = Number(line?.quantity || 1);
        if (prodId && qty > 0) {
          adjustLocalStockCache(prodId, -qty).catch(() => {});
        }
      }
    }

    const totalAmt =
      parsedPayload?.grand_total ||
      parsedPayload?.total_amount ||
      parsedPayload?.gross_amount ||
      parsedPayload?.taxable_total ||
      parsedPayload?.taxable_amount ||
      "0";

    await enqueueOutboxItem({
      kind: "DIRECT_SALE",
      path,
      method: method as "POST" | "PATCH",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      summary: `Offline Direct Sale (${memoNo}) - ₹${totalAmt}`,
      total_amount: totalAmt,
    });

    return {
      sale: {
        id: -1,
        sale_no: memoNo,
        billing_invoice_no: `PROVISIONAL (${memoNo})`,
        customer_name: parsedPayload?.customer_name_snapshot || parsedPayload?.customer_name || "Direct Customer",
        total_amount: String(totalAmt),
        requirement_count: 0,
        is_offline_provisional: true,
        delivery_display: "Counter Handover (Offline Saved)",
      },
      id: -1,
      sale_no: memoNo,
      billing_invoice_no: `PROVISIONAL (${memoNo})`,
      is_offline_provisional: true,
      stock_status: "OFFLINE_RECORDED",
      delivery_request: null,
      stock_need: null,
      warnings: [
        "Offline Sale Recorded. Official GST Tax Invoice will be finalized automatically when network reconnects.",
      ],
    } as unknown as T;
  }

  // 2. Stock Adjustment / Transfer / Count
  if (
    (normPath.includes("stock-adjustment") ||
      normPath.includes("/inventory/adjustments") ||
      normPath.includes("/inventory/stock-transfers")) &&
    (method === "POST" || method === "PATCH")
  ) {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-STK-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_stk");

    await enqueueOutboxItem({
      kind: "STOCK_ADJUSTMENT",
      path,
      method: method as "POST" | "PATCH",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      summary: `Offline Stock Operation (${memoNo})`,
    });

    return {
      id: -1,
      adjustment_number: memoNo,
      transfer_number: memoNo,
      status: "OFFLINE_RECORDED",
      is_offline_provisional: true,
      notes: "Saved offline. Sync pending.",
    } as unknown as T;
  }

  // 3. Purchase Entry / Request / Order / GRN / Vendor Bill
  if (
    (normPath.includes("purchase") ||
      normPath.includes("goods-receipt") ||
      normPath.includes("vendor-bill")) &&
    (method === "POST" || method === "PATCH")
  ) {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-PUR-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_pur");
    const provisionalId = -Date.now();
    const totalAmt = parsedPayload?.total_amount || parsedPayload?.grand_total || 0;

    await enqueueOutboxItem({
      kind: "PURCHASE_ENTRY",
      path,
      method: method as "POST" | "PATCH",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      provisional_id: provisionalId,
      summary: `Offline Purchase Entry (${memoNo})`,
      total_amount: totalAmt,
    });

    const provisionalRecord = {
      id: provisionalId,
      po_number: memoNo,
      request_number: memoNo,
      receipt_number: memoNo,
      bill_number: memoNo,
      status: "OFFLINE_RECORDED",
      is_offline_provisional: true,
      notes: "Saved offline. Sync pending.",
      ...parsedPayload,
    };

    return {
      ...provisionalRecord,
      updated: true,
      purchase_order: provisionalRecord,
      purchase_request: provisionalRecord,
      goods_receipt: provisionalRecord,
      vendor_bill: provisionalRecord,
    } as unknown as T;
  }

  // 4. Payment Collection & Cashier Receipts
  if (
    (normPath.includes("collection") ||
      normPath.includes("/payments") ||
      normPath.includes("/collect")) &&
    method === "POST"
  ) {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-PAY-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_pay");

    await enqueueOutboxItem({
      kind: "PAYMENT_COLLECTION",
      path,
      method: "POST",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      summary: `Offline Payment Collection (${memoNo}) - ₹${parsedPayload?.amount || "0"}`,
      total_amount: parsedPayload?.amount || 0,
    });

    return {
      id: -1,
      receipt_no: memoNo,
      status: "OFFLINE_RECORDED",
      is_offline_provisional: true,
    } as unknown as T;
  }

  // 5. Finance Transfers & Advances
  if (
    (normPath.includes("/finance/transfers") ||
      normPath.includes("/customer-advances") ||
      normPath.includes("/owner-funds")) &&
    (method === "POST" || method === "PATCH")
  ) {
    const parsedPayload = parseMutationPayload(body);
    const memoNo = `OFF-FIN-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_fin");
    const provisionalId = -Date.now();

    await enqueueOutboxItem({
      kind: "FINANCE_TRANSFER",
      path,
      method: method as "POST" | "PATCH",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      provisional_id: provisionalId,
      summary: `Offline Finance Entry (${memoNo}) - ₹${parsedPayload?.amount || "0"}`,
      total_amount: parsedPayload?.amount || 0,
    });

    return {
      id: provisionalId,
      transfer_id: provisionalId,
      movement_no: memoNo,
      status: "OFFLINE_RECORDED",
      created: true,
      is_offline_provisional: true,
    } as unknown as T;
  }

  // 6. Accounting Entries (Expenses, Journals, Vendor Settlements)
  if (normPath.includes("/accounting/") && (method === "POST" || method === "PATCH")) {
    const parsedPayload = parseMutationPayload(body);
    const memoNo = `OFF-ACC-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_acc");
    const provisionalId = -Date.now();

    await enqueueOutboxItem({
      kind: "ACCOUNTING_ENTRY",
      path,
      method: method as "POST" | "PATCH",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      provisional_id: provisionalId,
      summary: `Offline Accounting Entry (${memoNo})`,
      total_amount: parsedPayload?.amount || parsedPayload?.total_amount || 0,
    });

    return {
      id: provisionalId,
      entry_number: memoNo,
      voucher_no: memoNo,
      status: "OFFLINE_RECORDED",
      updated: true,
      is_offline_provisional: true,
    } as unknown as T;
  }

  // 7. Staff & HR Operations (Attendance, Leave, Expense Claims, Staff Create)
  if (normPath.includes("/admin/hr/") && (method === "POST" || method === "PATCH")) {
    const parsedPayload = parseMutationPayload(body);
    const memoNo = `OFF-HR-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_hr");
    const provisionalId = -Date.now();

    await enqueueOutboxItem({
      kind: "HR_ACTION",
      path,
      method: method as "POST" | "PATCH",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      provisional_id: provisionalId,
      summary: `Offline Staff/HR Action (${memoNo})`,
    });

    return {
      id: provisionalId,
      employee: { id: provisionalId, ...parsedPayload },
      status: "OFFLINE_RECORDED",
      updated_count: Array.isArray(parsedPayload?.records) ? parsedPayload.records.length : 1,
      results: [],
      is_offline_provisional: true,
      message: "Saved offline. Will sync with HR records when connected.",
    } as unknown as T;
  }

  // 8. Customer / Party Creation
  if ((normPath.includes("customer") || normPath.includes("parties")) && method === "POST") {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-CUST-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_cust");
    const provisionalId = -Date.now();

    const provisionalCustomer = {
      id: provisionalId,
      name: parsedPayload?.name || "Direct Customer",
      phone: parsedPayload?.phone || "",
      email: parsedPayload?.email || "",
      city: parsedPayload?.city || "",
      is_offline_provisional: true,
      status: "OFFLINE_RECORDED",
    };

    await enqueueOutboxItem({
      kind: "CUSTOMER_CREATION",
      path,
      method: "POST",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      provisional_id: provisionalId,
      summary: `Offline Customer Created: ${provisionalCustomer.name} (${provisionalCustomer.phone})`,
    });

    // Make newly created offline customer immediately searchable offline
    mergeDeltaCache("/admin/customers/?page_size=150", { results: [provisionalCustomer] }).catch(() => {});
    mergeDeltaCache("/customers/?page_size=150", { results: [provisionalCustomer] }).catch(() => {});

    return {
      ...provisionalCustomer,
      created: true,
      detail: "Customer saved locally (offline). Will sync automatically.",
      customer: provisionalCustomer,
    } as unknown as T;
  }

  // 9. Delivery Updates & Dispatch
  if (normPath.includes("deliver") && (method === "POST" || method === "PATCH")) {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-DELIV-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_deliv");

    await enqueueOutboxItem({
      kind: "DELIVERY_UPDATE",
      path,
      method: method as "POST" | "PATCH",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      summary: `Offline Delivery Update (${memoNo})`,
    });

    return {
      id: -1,
      status: "OFFLINE_RECORDED",
      is_offline_provisional: true,
    } as unknown as T;
  }

  // 10. Manufacturing & Production Jobs
  if (
    (normPath.includes("manufacturing") || normPath.includes("production")) &&
    (method === "POST" || method === "PATCH" || method === "PUT")
  ) {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-JOB-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_mfg");
    const provisionalId = -Date.now();

    await enqueueOutboxItem({
      kind: "PRODUCTION_ACTION",
      path,
      method: method as "POST" | "PATCH" | "PUT",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      provisional_id: provisionalId,
      summary: `Offline Production Action (${memoNo}) - ${path}`,
    });

    return {
      id: provisionalId,
      job_no: memoNo,
      status: "DRAFT",
      is_offline_provisional: true,
      updated: true,
      job: {
        id: provisionalId,
        job_no: memoNo,
        status: "DRAFT",
        is_offline_provisional: true,
        ...parsedPayload,
      },
      message: "Production job recorded locally. Will sync upon reconnection.",
    } as unknown as T;
  }

  // 11. Generic Safe Admin Mutation
  if (method === "POST" || method === "PATCH" || method === "PUT") {
    const parsedPayload = parseMutationPayload(body);

    const memoNo = `OFF-MUT-${Date.now().toString(36).toUpperCase()}`;
    const idempotencyKey = extractOfflineIdempotencyKey(headers, "offline_mut");

    await enqueueOutboxItem({
      kind: "GENERIC_MUTATION",
      path,
      method: method as "POST" | "PATCH" | "PUT",
      payload: parsedPayload,
      headers,
      idempotency_key: idempotencyKey,
      client_memo_no: memoNo,
      summary: `Offline Transaction [${method} ${path}] (${memoNo})`,
    });

    return {
      id: -1,
      status: "OFFLINE_RECORDED",
      is_offline_provisional: true,
      message: "Queued offline. Will sync with SUBIDHA CORE upon reconnection.",
    } as unknown as T;
  }

  return null;
}

function getGracefulOfflineFallback<T>(path: string): T {
  const normPath = path.toLowerCase();

  // 1. Auth current user / profile
  if (normPath.includes("/auth/me")) {
    const session = getStoredSession();
    if (session) {
      return {
        id: session.id,
        name: session.name,
        username: session.name,
        role: session.role,
        is_active: true,
        offline: true,
      } as unknown as T;
    }
  }

  // 2. Realtime stream SSE ticket
  if (normPath.includes("/realtime/ticket")) {
    return {
      ticket: "",
      expires_in: 0,
      stream_path: "",
      stream_lifetime_seconds: 0,
    } as unknown as T;
  }

  // 3. Stock on hand
  if (normPath.includes("stock-on-hand")) {
    return {
      total_items: 0,
      items: [],
      low_stock: [],
      critical: [],
      results: [],
      count: 0,
      offline_uncached: true,
    } as unknown as T;
  }

  // 4. Manufacturing overview
  if (normPath.includes("manufacturing/overview")) {
    return {
      active_jobs_count: 0,
      completed_today_count: 0,
      total_boms_count: 0,
      recent_jobs: [],
      offline_uncached: true,
    } as unknown as T;
  }

  // 5. Purchase pipeline summary
  if (normPath.includes("purchase-pipeline-summary")) {
    return {
      purchase_requests: { total: 0, open: 0 },
      purchase_orders: { open_value: "0.00", awaiting_receipt: 0 },
      goods_receipts: { received: 0, unbilled: 0 },
      vendor_bills: { posted_value: "0.00", draft: 0 },
      vendor_payments: { paid_value: "0.00", outstanding_payable: "0.00" },
      offline_uncached: true,
    } as unknown as T;
  }

  // 6. HR summary & attendance workspace
  if (normPath.includes("/admin/hr/summary")) {
    return {
      total_active_staff: 0,
      today_present: 0,
      pending_leave_requests: 0,
      half_day_leaves_pending: 0,
      payslips_due_count: 0,
      payslips_overdue_count: 0,
      non_monthly_staff_count: 0,
      next_payslip_generate_date: null,
      pending_expense_claims: 0,
      payroll_pending: 0,
      salary_payment_pending: 0,
      approved_leaves_today: 0,
      as_of: new Date().toISOString(),
      offline_uncached: true,
    } as unknown as T;
  }

  if (normPath.includes("/admin/hr/attendance/workspace")) {
    return {
      date: new Date().toISOString().slice(0, 10),
      employees: [],
      results: [],
      leaves: [],
      non_monthly_employees: [],
      summary: {},
      offline_uncached: true,
    } as unknown as T;
  }

  // 7. Finance dashboard, money in hand & reconciliation overview
  if (normPath.includes("/admin/finance/dashboard")) {
    return {
      filters_applied: {},
      cards: {
        today_total_collection: "0.00",
        today_cash_collection: "0.00",
        today_upi_collection: "0.00",
        today_bank_collection: "0.00",
        pending_dues: "0.00",
        overdue_payments: "0.00",
        advance_emi_collection: "0.00",
        rent_lease_monthly_collection: "0.00",
        waiver_loss_exposure: "0.00",
        direct_sale_revenue: "0.00",
        direct_sale_outstanding: "0.00",
        unreconciled_transactions: 0,
        receipts_generated_today: 0,
        invoices_pending: 0,
      },
      payment_method_split_today: [],
      payment_method_split_range: [],
      overdue_aging: [],
      offline_uncached: true,
    } as unknown as T;
  }

  if (normPath.includes("/admin/finance/money-in-hand")) {
    return {
      accounts: [],
      total_balance: "0.00",
      sources: [],
      recent_receipts: [],
      offline_uncached: true,
    } as unknown as T;
  }

  if (normPath.includes("/admin/reconciliation/overview")) {
    return {
      pending_finance_accounts: 0,
      pending_settlement_amount: "0.00",
      unapplied_advance_total: "0.00",
      flagged_reconciliation_count: 0,
      pending_accounts: [],
      offline_uncached: true,
    } as unknown as T;
  }

  // 8. Accounting ledger health & inventory dashboard
  if (normPath.includes("/admin/accounting/ledger-health")) {
    return {
      status: "OK",
      is_balanced: true,
      total_debit: "0.00",
      total_credit: "0.00",
      difference: "0.00",
      checks: [],
      offline_uncached: true,
    } as unknown as T;
  }

  if (normPath.includes("/inventory/dashboard")) {
    return {
      summary: { total_skus: 0, total_stock_value: "0.00", low_stock_count: 0, out_of_stock_count: 0 },
      categories: {},
      shortages: [],
      recent_movements: [],
      offline_uncached: true,
    } as unknown as T;
  }

  // 9. Paginated list & search endpoints across all modules
  if (
    normPath.includes("page_size") ||
    normPath.includes("page=") ||
    normPath.includes("/search") ||
    normPath.includes("/jobs") ||
    normPath.includes("/boms") ||
    normPath.includes("/direct-sales") ||
    normPath.includes("/invoices") ||
    normPath.includes("/receipts") ||
    normPath.includes("/customers") ||
    normPath.includes("/subscriptions") ||
    normPath.includes("/payments") ||
    normPath.includes("/purchase-requests") ||
    normPath.includes("/purchase-orders") ||
    normPath.includes("/goods-receipts") ||
    normPath.includes("/vendor-bills") ||
    normPath.includes("/vendors") ||
    normPath.includes("/staff") ||
    normPath.includes("/attendance") ||
    normPath.includes("/leave-requests") ||
    normPath.includes("/expense-claims") ||
    normPath.includes("/payroll") ||
    normPath.includes("/salary-payments") ||
    normPath.includes("/items") ||
    normPath.includes("/adjustments") ||
    normPath.includes("/ledger") ||
    normPath.includes("/finished-goods") ||
    normPath.includes("/raw-materials") ||
    normPath.includes("/accessories") ||
    normPath.includes("/chart-of-accounts") ||
    normPath.includes("/finance-accounts") ||
    normPath.includes("/journal-entries") ||
    normPath.includes("/expenses") ||
    normPath.includes("/transfers")
  ) {
    return {
      count: 0,
      next: null,
      previous: null,
      results: [],
      offline_uncached: true,
    } as unknown as T;
  }

  // 10. Generic list fallback
  if (normPath.endsWith("s/") || normPath.endsWith("s")) {
    return [] as unknown as T;
  }

  // 11. Generic empty object fallback
  return {} as unknown as T;
}

async function apiFetchInternal<T>(
  path: string,
  options: ApiFetchOptions,
  token: string | null | undefined,
  alreadyRetried: boolean
): Promise<T> {
  const originalBody = withPaymentCollectionIdempotency(
    path,
    options.method,
    options.body
  );

  const headers: Record<string, string> = {
    ...normalizeHeaders(options.headers),
  };

  if (!hasHeader(headers, "Accept")) {
    headers.Accept = "application/json";
  }

  let requestBody: BodyInit | null | undefined = undefined;

  if (originalBody == null) {
    requestBody = undefined;
  } else if (isFormDataBody(originalBody)) {
    deleteHeader(headers, "Content-Type");
    requestBody = originalBody;
  } else if (shouldJsonEncodeBody(originalBody)) {
    if (!hasHeader(headers, "Content-Type")) {
      headers["Content-Type"] = "application/json";
    }
    requestBody = JSON.stringify(originalBody);
  } else if (typeof originalBody === "string") {
    if (!hasHeader(headers, "Content-Type") && looksLikeJsonString(originalBody)) {
      headers["Content-Type"] = "application/json";
    }
    requestBody = originalBody;
  } else {
    requestBody = originalBody as BodyInit;
  }

  const accessToken =
    token ?? getAccessToken() ?? getStoredSession()?.accessToken ?? null;

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const activeBranchId = getActiveBranchId();
  const normBranchPath = path.toLowerCase();
  const shouldAttachBranchHeader =
    Boolean(activeBranchId) &&
    !hasHeader(headers, "X-Branch-Id") &&
    !normBranchPath.startsWith("/auth/") &&
    !normBranchPath.startsWith("/api/v1/auth/") &&
    !normBranchPath.startsWith("/public/") &&
    !normBranchPath.startsWith("/api/v1/public/") &&
    !normBranchPath.startsWith("/customer/") &&
    !normBranchPath.startsWith("/api/v1/customer/");
  if (shouldAttachBranchHeader) {
    headers["X-Branch-Id"] = activeBranchId;
  }
  const cacheKey = activeBranchId && shouldAttachBranchHeader ? `branch:${activeBranchId}:${path}` : path;

  const method = (options.method || "GET").toUpperCase();
  const {
    timeoutMs: configuredTimeoutMs,
    signal: callerSignal,
    ...requestOptions
  } = options;
  const managedSignal = createManagedRequestSignal(
    callerSignal,
    getRequestTimeoutMs(method, configuredTimeoutMs)
  );

  // Fast offline bypass when browser is offline, server is unreachable, or manual offline mode is active
  if (typeof window !== "undefined" && isEffectiveOffline() && !isNonOfflineBypassAuthPath(path)) {
    if (method === "GET") {
      const cached = await getCachedData<T>(cacheKey);
      if (cached !== null && cached !== undefined) {
        return cached;
      }
      return getGracefulOfflineFallback<T>(path);
    } else {
      const offlineResult = await handleOfflineMutation<T>(path, method, originalBody, headers);
      if (offlineResult !== null) {
        return offlineResult;
      }
    }
  }

  let response: Response;
  let parsed: ParsedResponseBody;
  const reqStart = typeof performance !== "undefined" ? performance.now() : 0;
  try {
    response = await fetch(buildApiUrl(path), {
      cache: "no-store",
      ...requestOptions,
      body: requestBody,
      headers,
      signal: managedSignal.signal,
    });
    parsed = await parseResponseBody(response);
  } catch (networkErr: unknown) {
    // If the caller explicitly cancelled/unmounted this request, rethrow without treating as offline
    if (callerSignal?.aborted) {
      throw networkErr;
    }

    if (typeof window !== "undefined") {
      if (!navigator.onLine) {
        markServerUnreachable();
      } else {
        // Wi-Fi may be connected to a router with dead ISP/server — probe health fast so other requests bypass immediately
        void probeServerHealth(2500);
      }

      if (method === "GET") {
        const cached = await getCachedData<T>(cacheKey);
        if (cached !== null && cached !== undefined) {
          return cached;
        }
        return getGracefulOfflineFallback<T>(path);
      } else {
        const offlineResult = await handleOfflineMutation<T>(path, method, originalBody, headers);
        if (offlineResult !== null) {
          return offlineResult;
        }
      }
    }
    throw networkErr;
  } finally {
    managedSignal.cleanup();
  }

  const body = parsed.body;

  if (response.status < 500 && typeof window !== "undefined") {
    markServerReachable(reqStart ? Math.round(performance.now() - reqStart) : undefined);
  }

  if (response.ok && method === "GET" && typeof window !== "undefined") {
    // Cache successful GET API response asynchronously in IndexedDB
    setCachedData(cacheKey, body).catch(() => {});
  }

  if (!response.ok) {
    if (shouldAttemptRefresh(path, response.status, alreadyRetried)) {
      const refreshedAccessToken = await refreshAccessToken();

      if (refreshedAccessToken) {
        return apiFetchInternal<T>(
          path,
          {
            ...options,
            body: originalBody,
            headers: normalizeHeaders(options.headers),
          },
          refreshedAccessToken,
          true
        );
      }
    }

    const fieldErrors = flattenFieldErrors(body);
    const readableMessage =
      resolveErrorMessage(body, response.status) ||
      firstFieldError(fieldErrors) ||
      `Request failed (${response.status})`;

    throw new ApiError(
      readableMessage,
      response.status,
      body,
      fieldErrors,
      trimBodyPreview(parsed.rawText)
    );
  }

  return body as T;
}

export function toArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) {
    return value as T[];
  }

  if (
    value &&
    typeof value === "object" &&
    "results" in value &&
    Array.isArray((value as { results?: unknown }).results)
  ) {
    return (value as { results: T[] }).results;
  }

  return [];
}
