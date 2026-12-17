/**
 * SUBIDHA CORE — Offline Synchronization Engine
 *
 * Handles automated background outbox replay, cross-tab mutual exclusion,
 * priority-ordered FIFO sync, JWT refresh on reconnect, and multi-module
 * master data pre-caching across Sell, Purchase, Staff, Inventory, Accounting, and Finance.
 */

import {
  cleanupPollutedOutboxItems,
  getPendingOutboxItems,
  mergeDeltaCache,
  recordSyncJournalEntry,
  resetStaleSyncingItems,
  setCachedData,
  updateOutboxItemStatus,
  type OutboxItem,
  type OutboxTransactionKind,
} from "./offline-db";
import {
  initNetworkMonitor,
  isEffectiveOnline,
  markServerReachable,
  markServerUnreachable,
  probeServerHealth,
} from "./network-status";
import { API_BASE_URL } from "@/lib/constants";
import { getActiveBranchId } from "@/lib/branch-store";
import { getStoredSession } from "@/lib/auth/session";
import {
  getAccessToken,
  getRefreshToken,
  setAccessToken,
  setRefreshToken,
} from "@/lib/auth/tokens";
import { refreshTokenRequest } from "@/services/auth.service";

const PAGES_CACHE_NAME = "subidha-core-pages-v6";
const RSC_CACHE_NAME = "subidha-core-rsc-v6";
const STATIC_CACHE_NAME = "subidha-core-static-v6";

let isLocalSyncing = false;
let pingIntervalId: ReturnType<typeof setInterval> | null = null;
let lastPreCacheAt = 0;

export interface SyncProgressState {
  isSyncing: boolean;
  totalPending: number;
  syncedCount: number;
  failedCount: number;
  lastSyncTime: string | null;
  lastError: string | null;
}

let syncState: SyncProgressState = {
  isSyncing: false,
  totalPending: 0,
  syncedCount: 0,
  failedCount: 0,
  lastSyncTime: null,
  lastError: null,
};

type SyncStateListener = (state: SyncProgressState) => void;
const stateListeners = new Set<SyncStateListener>();

export function subscribeSyncState(listener: SyncStateListener): () => void {
  stateListeners.add(listener);
  listener(syncState);
  return () => {
    stateListeners.delete(listener);
  };
}

function updateSyncState(patch: Partial<SyncProgressState>): void {
  syncState = { ...syncState, ...patch };
  stateListeners.forEach((listener) => {
    try {
      listener(syncState);
    } catch {
      // Ignore listener error
    }
  });
}

/**
 * Perform a real network check against SUBIDHA CORE `/health/` endpoint.
 */
export async function checkServerReachability(): Promise<boolean> {
  return probeServerHealth(4000);
}

/**
 * Logical priority ordering for FIFO synchronization:
 * 1. Customer / Party Creation (downstream sales/payments can reference real ID)
 * 2. Purchases / Inbound Stock (so inventory has stock before outward sales)
 * 3. Stock Adjustments & Transfers
 * 4. Production / Manufacturing
 * 5. Direct Sales / POS
 * 6. Payment Collections & Finance Transfers
 * 7. Accounting Entries & Expenses
 * 8. HR / Staff Operations & Deliveries
 * 9. Generic Mutations
 */
function getKindPriority(kind: OutboxTransactionKind): number {
  switch (kind) {
    case "CUSTOMER_CREATION":
      return 1;
    case "PURCHASE_ENTRY":
      return 2;
    case "STOCK_ADJUSTMENT":
      return 3;
    case "PRODUCTION_ACTION":
      return 4;
    case "DIRECT_SALE":
      return 5;
    case "PAYMENT_COLLECTION":
    case "FINANCE_TRANSFER":
      return 6;
    case "ACCOUNTING_ENTRY":
      return 7;
    case "DELIVERY_UPDATE":
    case "HR_ACTION":
      return 8;
    default:
      return 9;
  }
}

function shouldAttachBranchHeaderForPath(path: string): boolean {
  const norm = path.toLowerCase();
  return (
    !norm.startsWith("/auth/") &&
    !norm.startsWith("/api/v1/auth/") &&
    !norm.startsWith("/public/") &&
    !norm.startsWith("/api/v1/public/") &&
    !norm.startsWith("/customer/") &&
    !norm.startsWith("/api/v1/customer/")
  );
}

function buildBranchScopedCacheKey(path: string, branchId: string): string {
  if (branchId && shouldAttachBranchHeaderForPath(path)) {
    return `branch:${branchId}:${path}`;
  }
  return path;
}

async function tryRefreshJwtForSync(): Promise<string | null> {
  const refresh = getRefreshToken() ?? getStoredSession()?.refreshToken ?? null;
  if (!refresh) return null;
  try {
    const res = await refreshTokenRequest(refresh);
    if (typeof res.access === "string" && res.access.trim()) {
      setAccessToken(res.access);
      if (typeof res.refresh === "string" && res.refresh.trim()) {
        setRefreshToken(res.refresh);
      }
      return res.access;
    }
  } catch {
    // Do not wipe session here; caller handles error
  }
  return null;
}

/**
 * Execute outbox synchronization with cross-tab safety (Web Locks API).
 */
export async function syncOfflineOutbox(options: { includeFailed?: boolean } = {}): Promise<{
  success: boolean;
  synced: number;
  failed: number;
}> {
  if (isLocalSyncing) {
    return { success: false, synced: 0, failed: 0 };
  }

  if (typeof navigator !== "undefined" && "locks" in navigator) {
    return await navigator.locks.request(
      "subidha_offline_outbox_lock",
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          return { success: true, synced: 0, failed: 0 };
        }
        return await executeSyncCycle(Boolean(options.includeFailed));
      }
    );
  }

  return await executeSyncCycle(Boolean(options.includeFailed));
}

async function executeSyncCycle(includeFailed: boolean): Promise<{
  success: boolean;
  synced: number;
  failed: number;
}> {
  const isReachable = await checkServerReachability();
  if (!isReachable) {
    updateSyncState({
      isSyncing: false,
      lastError: "Server unreachable. Retrying automatically when connection returns.",
    });
    return { success: false, synced: 0, failed: 0 };
  }

  isLocalSyncing = true;
  updateSyncState({ isSyncing: true, lastError: null });

  let synced = 0;
  let failed = 0;

  try {
    await cleanupPollutedOutboxItems();
    await resetStaleSyncingItems();

    const pendingItems = await getPendingOutboxItems(includeFailed);
    if (!pendingItems.length) {
      updateSyncState({ isSyncing: false, totalPending: 0, syncedCount: 0, failedCount: 0 });
      return { success: true, synced: 0, failed: 0 };
    }

    pendingItems.sort((a, b) => {
      const priorityDiff = getKindPriority(a.kind) - getKindPriority(b.kind);
      if (priorityDiff !== 0) return priorityDiff;
      return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    });

    updateSyncState({ totalPending: pendingItems.length, syncedCount: 0, failedCount: 0 });

    const idRemap = new Map<string | number, string | number>();

    for (const item of pendingItems) {
      await updateOutboxItemStatus(item.id, "SYNCING");

      if (idRemap.size > 0 && typeof item.payload === "object" && item.payload !== null) {
        const payload = item.payload as Record<string, unknown>;
        for (const key of ["customer", "customer_id", "party", "party_id", "vendor", "vendor_id"]) {
          const val = payload[key];
          if ((typeof val === "number" || typeof val === "string") && idRemap.has(val)) {
            payload[key] = idRemap.get(val);
          }
        }
        item.payload = payload;
      }

      try {
        const result = await replayOutboxItem(item);
        if (result.success) {
          synced++;
          await updateOutboxItemStatus(item.id, "SYNCED", {
            server_response: result.response,
            last_error: null,
            permanent_error: false,
          });

          const provId = item.provisional_id ?? (item.payload as Record<string, unknown> | null)?.id;
          if (item.kind === "CUSTOMER_CREATION" && result.serverId && provId !== undefined) {
            idRemap.set(provId as string | number, result.serverId);
            idRemap.set(String(provId), result.serverId);
          }

          const resp = result.response as Record<string, any> | null;
          const hasDeficit =
            resp?.stock_status === "DEFICIT" ||
            (resp?.stock_need !== null && resp?.stock_need !== undefined) ||
            (typeof resp?.sale?.requirement_count === "number" && resp.sale.requirement_count > 0) ||
            (Array.isArray(resp?.warnings) &&
              resp.warnings.some(
                (w: string) =>
                  typeof w === "string" &&
                  (w.toLowerCase().includes("stock") ||
                    w.toLowerCase().includes("need") ||
                    w.toLowerCase().includes("backorder"))
              ));

          const stockNeedNo =
            resp?.stock_need?.need_no ||
            (resp?.sale?.requirement_count
              ? `${resp.sale.requirement_count} item(s) on backorder`
              : "Auto-Created");

          const entryStatus = hasDeficit ? "RESOLVED_WITH_WARNING" : "SUCCESS";
          const entryDetails = hasDeficit
            ? `Synced ${item.kind} [Memo: ${item.client_memo_no}]. STOCK DEFICIT: Auto-StockNeed (${stockNeedNo}) queued for procurement.`
            : `Synced ${item.kind} [Memo: ${item.client_memo_no}]. Server ID: ${result.serverId ?? "N/A"}.`;

          await recordSyncJournalEntry({
            outbox_id: item.id,
            kind: item.kind,
            path: item.path,
            client_memo_no: item.client_memo_no,
            server_id: result.serverId,
            status: entryStatus,
            details: entryDetails,
          });
        } else {
          failed++;
          await updateOutboxItemStatus(item.id, "FAILED", {
            last_error: result.error || "Unknown synchronization error",
            incrementRetry: true,
            permanent_error: Boolean(result.permanent),
          });

          await recordSyncJournalEntry({
            outbox_id: item.id,
            kind: item.kind,
            path: item.path,
            client_memo_no: item.client_memo_no,
            status: "FAILED",
            details: `Failed sync for ${item.kind} [Memo: ${item.client_memo_no}]: ${result.error}`,
          });
        }
      } catch (err: unknown) {
        failed++;
        markServerUnreachable();
        const errorMessage = err instanceof Error ? err.message : String(err);
        await updateOutboxItemStatus(item.id, "FAILED", {
          last_error: errorMessage,
          incrementRetry: true,
          permanent_error: false,
        });
      }

      updateSyncState({
        syncedCount: synced,
        failedCount: failed,
      });
    }

    await refreshCoreMasterData();

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("subidha-sync-complete", {
          detail: { synced, failed, timestamp: new Date().toISOString() },
        })
      );
    }

    updateSyncState({
      isSyncing: false,
      lastSyncTime: new Date().toISOString(),
      lastError: failed > 0 ? `${failed} transaction(s) require review` : null,
    });

    return { success: true, synced, failed };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    updateSyncState({ isSyncing: false, lastError: errorMsg });
    return { success: false, synced, failed };
  } finally {
    isLocalSyncing = false;
  }
}

async function replayOutboxItem(
  item: OutboxItem,
  retriedAuth = false
): Promise<{
  success: boolean;
  response?: any;
  serverId?: string | number;
  error?: string;
  permanent?: boolean;
}> {
  const token = getAccessToken() ?? getStoredSession()?.accessToken ?? null;
  const normalizedPath = item.path.startsWith("/") ? item.path : `/${item.path}`;
  const base = API_BASE_URL.replace(/\/+$/, "");
  const fullUrl =
    base.endsWith("/api/v1") && normalizedPath.startsWith("/api/v1")
      ? `${base}${normalizedPath.slice("/api/v1".length) || ""}`
      : `${base}${normalizedPath}`;

  const headers: Record<string, string> = {
    ...(item.headers || {}),
    "Content-Type": "application/json",
    Accept: "application/json",
    "Idempotency-Key": item.idempotency_key,
    "X-Idempotency-Key": item.idempotency_key,
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(fullUrl, {
    method: item.method,
    headers,
    body: typeof item.payload === "string" ? item.payload : JSON.stringify(item.payload),
    cache: "no-store",
  });

  if (response.status === 401 && !retriedAuth) {
    const refreshed = await tryRefreshJwtForSync();
    if (refreshed) {
      return replayOutboxItem(item, true);
    }
  }

  const text = await response.text();
  let parsedBody: any = null;
  try {
    parsedBody = text ? JSON.parse(text) : null;
  } catch {
    parsedBody = text;
  }

  if (response.ok) {
    markServerReachable();
    const serverId =
      parsedBody?.sale?.id ??
      parsedBody?.customer?.id ??
      parsedBody?.id ??
      parsedBody?.sale_no ??
      parsedBody?.invoice_no ??
      parsedBody?.order_no;

    return { success: true, response: parsedBody, serverId };
  }

  // Idempotent recovery check: HTTP 409 conflict returns already-created entity
  if (response.status === 409 && parsedBody?.id) {
    return { success: true, response: parsedBody, serverId: parsedBody.id };
  }

  const detail =
    parsedBody?.detail ||
    parsedBody?.message ||
    parsedBody?.error ||
    `Server returned status ${response.status}`;

  const isPermanentClientError =
    response.status >= 400 &&
    response.status < 500 &&
    response.status !== 401 &&
    response.status !== 408 &&
    response.status !== 429;

  return {
    success: false,
    error: detail,
    response: parsedBody,
    permanent: isPermanentClientError,
  };
}

/**
 * Delta refresh of core master data after sync
 */
async function refreshCoreMasterData(): Promise<void> {
  const token = getAccessToken() ?? getStoredSession()?.accessToken ?? null;
  if (!token) return;
  const activeBranchId = getActiveBranchId();

  const endpointsToRefresh = [
    "/admin/inventory/stock-on-hand/",
    "/admin/sales/direct-sales/?page_size=20",
    "/billing/invoices/?page_size=20",
    "/admin/customers/?page_size=50",
    "/customers/?page_size=50",
    "/admin/billing/products/search/?include_inventory=true&page_size=200",
    "/admin/hr/attendance/workspace/",
    "/accounting/journal-entries/?page_size=20",
    "/admin/finance/money-in-hand/",
  ];

  for (const path of endpointsToRefresh) {
    try {
      const url = `${API_BASE_URL.replace(/\/+$/, "")}${path}`;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      };
      if (activeBranchId && shouldAttachBranchHeaderForPath(path)) {
        headers["X-Branch-Id"] = activeBranchId;
      }
      const res = await fetch(url, { headers, cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        await mergeDeltaCache(buildBranchScopedCacheKey(path, activeBranchId), data);
      }
    } catch {
      // Ignore background refresh errors
    }
  }
}

export const CORE_OFFLINE_ROUTES = [
  "/admin",
  "/admin/today",
  "/admin/erp",
  "/admin/offline",
  // Sell, Billing, Customers, Subscriptions
  "/admin/billing",
  "/admin/billing/direct-sale",
  "/admin/billing/invoices",
  "/admin/billing/receipts",
  "/admin/customers",
  "/admin/subscriptions",
  "/admin/emis",
  // Purchases & Vendors
  "/admin/purchases",
  "/admin/purchases/requests",
  "/admin/purchases/orders",
  "/admin/purchases/receipts",
  "/admin/purchases/bills",
  "/admin/vendors",
  // Staff & HR
  "/admin/hr",
  "/admin/hr/staff",
  "/admin/hr/attendance",
  "/admin/hr/leave",
  "/admin/hr/expenses",
  "/admin/hr/payroll",
  "/admin/hr/salary-payments",
  // Inventory & Products
  "/admin/inventory",
  "/admin/inventory/stock-on-hand",
  "/admin/inventory/items",
  "/admin/inventory/adjustments",
  "/admin/inventory/ledger",
  "/admin/inventory/movements",
  "/admin/inventory/locations",
  "/admin/products",
  // Accounting
  "/admin/accounting",
  "/admin/accounting/chart-of-accounts",
  "/admin/accounting/finance-accounts",
  "/admin/accounting/journals",
  "/admin/accounting/expenses",
  "/admin/accounting/books",
  "/admin/accounting/books/cash",
  "/admin/accounting/books/bank",
  "/admin/accounting/trial-balance",
  "/admin/accounting/profit-loss",
  "/admin/accounting/balance-sheet",
  // Finance & Collections
  "/admin/finance",
  "/admin/finance-control",
  "/admin/finance/collect",
  "/admin/finance/daily-close",
  "/admin/finance/outstandings",
  "/admin/finance/transfers",
  "/admin/payments",
  "/admin/collections",
  "/admin/settlements",
  // Manufacturing & Deliveries
  "/admin/manufacturing",
  "/admin/manufacturing/jobs",
  "/admin/manufacturing/boms",
  "/admin/deliveries",
];

function extractStaticUrls(text: string): string[] {
  const urls = new Set<string>();
  const matches = text.matchAll(/(\/_next\/static\/[^"'\s\\<>`)]+)/g);
  for (const m of matches) {
    const candidate = m[1];
    if (
      candidate.endsWith(".js") ||
      candidate.endsWith(".css") ||
      candidate.endsWith(".woff2") ||
      candidate.endsWith(".woff")
    ) {
      urls.add(candidate);
    }
  }
  return Array.from(urls);
}

async function preCacheRouteShellsDirectly(): Promise<void> {
  if (typeof window === "undefined" || !("caches" in window)) return;

  // Ask active service worker to pre-cache routes in the background too
  if (navigator.serviceWorker?.controller) {
    navigator.serviceWorker.controller.postMessage({
      type: "PRE_CACHE_ROUTES",
      routes: CORE_OFFLINE_ROUTES,
    });
  }

  try {
    const [pagesCache, rscCache, staticCache] = await Promise.all([
      caches.open(PAGES_CACHE_NAME),
      caches.open(RSC_CACHE_NAME),
      caches.open(STATIC_CACHE_NAME),
    ]);

    const concurrency = 4;
    const queue = [...CORE_OFFLINE_ROUTES];

    const worker = async () => {
      while (queue.length > 0) {
        if (!isEffectiveOnline()) return;
        const route = queue.shift();
        if (!route) return;
        try {
          const res = await fetch(route, { credentials: "same-origin" });
          if (res.ok) {
            const ct = (res.headers.get("content-type") || "").toLowerCase();
            if (ct.includes("text/html")) {
              await pagesCache.put(route, res.clone());
            }
            const text = await res.text();
            for (const assetUrl of extractStaticUrls(text)) {
              try {
                const already = await staticCache.match(assetUrl);
                if (!already) {
                  const sRes = await fetch(assetUrl);
                  if (sRes.ok) await staticCache.put(assetUrl, sRes);
                }
              } catch {
                // ignore
              }
            }
          }

          try {
            const rscRes = await fetch(route, {
              headers: { RSC: "1" },
              credentials: "same-origin",
            });
            if (rscRes.ok) {
              const rscCt = (rscRes.headers.get("content-type") || "").toLowerCase();
              // NEVER overwrite HTML in PAGES_CACHE_NAME with an RSC response
              if (!rscCt.includes("text/html")) {
                await rscCache.put(route, rscRes.clone());
                const rscText = await rscRes.text();
                for (const assetUrl of extractStaticUrls(rscText)) {
                  try {
                    const already = await staticCache.match(assetUrl);
                    if (!already) {
                      const sRes = await fetch(assetUrl);
                      if (sRes.ok) await staticCache.put(assetUrl, sRes);
                    }
                  } catch {
                    // ignore
                  }
                }
              }
            }
          } catch {
            // ignore
          }
        } catch {
          // ignore individual route failure
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  } catch {
    // ignore
  }
}

/**
 * Pre-cache all essential store data across Sell, Purchase, Staff, Inventory,
 * Accounting, Finance, and Operations + Next.js page shells into IndexedDB & CacheStorage.
 */
export async function preCacheStoreMasterData(): Promise<{
  success: boolean;
  cachedCount: number;
  error?: string;
}> {
  const token = getAccessToken() ?? getStoredSession()?.accessToken ?? null;
  if (!token) {
    return { success: false, cachedCount: 0, error: "Must be signed in to pre-cache store data." };
  }

  const reachable = await probeServerHealth(3500);
  if (!reachable) {
    return {
      success: false,
      cachedCount: 0,
      error: "Server is currently unreachable. Will pre-cache automatically when connected.",
    };
  }

  lastPreCacheAt = Date.now();
  const activeBranchId = getActiveBranchId();

  // Run route shell & static asset caching concurrently with API master data caching
  const routeCachePromise = preCacheRouteShellsDirectly();

  const allModuleEndpoints = [
    // 1. Command Center & Operations
    "/admin/solopreneur-dashboard/",
    "/admin/operations/today-work/",
    "/admin/operations/summary/",
    "/admin/branches/",

    // 2. CRM & Customers
    "/admin/customers/?page_size=150",
    "/admin/customers/",
    "/customers/?page_size=150",
    "/crm/parties/?page_size=150",

    // 3. Sell, Direct Sale, Billing & Subscriptions
    "/admin/billing/products/search/?include_inventory=true&page_size=200",
    "/admin/billing/products/search/?direct_sale_enabled=true&include_inventory=true&page_size=200",
    "/billing/products/?page_size=200",
    "/catalog/products/?page_size=200",
    "/admin/sales/direct-sales/?page_size=50",
    "/billing/direct-sales/?page_size=50",
    "/billing/invoices/?page_size=50",
    "/billing/receipts/?page_size=50",
    "/subscriptions/?page_size=50",
    "/subscriptions/plans/",

    // 4. Purchases & Vendors
    "/inventory/purchase-pipeline-summary/",
    "/inventory/purchase-requests/?page_size=50",
    "/inventory/purchase-orders/?page_size=50",
    "/inventory/goods-receipts/?page_size=50",
    "/inventory/vendor-bills/?page_size=50",
    "/accounting/vendors/?page_size=100",
    "/admin/vendors/?page_size=100",

    // 5. Staff & HR
    "/admin/hr/summary/",
    "/admin/hr/staff/?page_size=100",
    "/admin/hr/staff/options/",
    "/admin/hr/attendance/workspace/",
    "/admin/hr/attendance/?page_size=100",
    "/admin/hr/leave-requests/?page_size=50",
    "/admin/hr/leave-types/",
    "/admin/hr/expense-claims/?page_size=50",
    "/admin/hr/payroll/?page_size=50",
    "/admin/hr/salary-payments/?page_size=50",

    // 6. Inventory & Stock
    "/admin/inventory/stock-on-hand/",
    "/inventory/dashboard/",
    "/admin/inventory/items/?page_size=250",
    "/inventory/items/?page_size=250",
    "/admin/inventory/locations/",
    "/admin/inventory/categories/",
    "/admin/inventory/adjustments/?page_size=50",
    "/admin/inventory/ledger/?page_size=50",
    "/admin/inventory/finished-goods/?page_size=100",
    "/admin/inventory/raw-materials/?page_size=100",
    "/admin/inventory/accessories/?page_size=100",

    // 7. Accounting
    "/admin/accounting/setup-health/",
    "/admin/accounting/ledger-health/",
    "/accounting/chart-of-accounts/?page_size=200",
    "/accounting/finance-accounts/?page_size=100",
    "/accounting/journal-entries/?page_size=50",
    "/accounting/expenses/?page_size=50",
    "/accounting/purchase-bills/?page_size=50",
    "/accounting/vendor-settlements/?page_size=50",

    // 8. Finance & Collections
    "/admin/finance/dashboard/",
    "/admin/finance/money-in-hand/",
    "/admin/finance-accounts/operational-summary/",
    "/admin/reconciliation/overview/",
    "/admin/payments/?page_size=50",
    "/admin/collections/due-today/",
    "/admin/collections/overdue/",
    "/admin/collections/recent/",
    "/admin/finance/transfers/?page_size=50",

    // 9. Manufacturing & Logistics
    "/manufacturing/overview/",
    "/manufacturing/boms/?page_size=50",
    "/manufacturing/jobs/?page_size=50",
    "/deliveries/?page_size=50",

    // 10. Governance & Tax
    "/core/document-numbering/",
    "/compliance/tax-profiles/",
  ];

  let count = 0;
  const endpointQueue = [...allModuleEndpoints];
  const apiConcurrency = 5;

  const apiWorker = async () => {
    while (endpointQueue.length > 0) {
      if (!isEffectiveOnline()) return;
      const endpoint = endpointQueue.shift();
      if (!endpoint) return;
      try {
        const url = `${API_BASE_URL.replace(/\/+$/, "")}${endpoint}`;
        const headers: Record<string, string> = {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        };
        if (activeBranchId && shouldAttachBranchHeaderForPath(endpoint)) {
          headers["X-Branch-Id"] = activeBranchId;
        }
        const res = await fetch(url, { headers, cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          const cacheKey = buildBranchScopedCacheKey(endpoint, activeBranchId);
          await setCachedData(cacheKey, data, 24 * 60 * 60 * 1000);
          if (cacheKey !== endpoint) {
            await setCachedData(endpoint, data, 24 * 60 * 60 * 1000);
          }
          count++;
        }
      } catch {
        // Continue next endpoint
      }
    }
  };

  await Promise.all([
    routeCachePromise,
    ...Array.from({ length: apiConcurrency }, () => apiWorker()),
  ]);

  return { success: count > 0, cachedCount: count };
}

/**
 * Initialize offline sync listeners and background health check with flap debouncing.
 */
export function initOfflineSyncEngine(): () => void {
  if (typeof window === "undefined") return () => {};

  const stopMonitor = initNetworkMonitor();
  let flapDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  const triggerSyncAndWarmup = () => {
    if (flapDebounceTimer) {
      clearTimeout(flapDebounceTimer);
    }
    flapDebounceTimer = setTimeout(async () => {
      await syncOfflineOutbox();
      // Refresh stale cache if last pre-cache was > 30 mins ago
      if (isEffectiveOnline() && Date.now() - lastPreCacheAt > 30 * 60 * 1000) {
        preCacheStoreMasterData().catch(() => {});
      }
    }, 2000);
  };

  window.addEventListener("online", triggerSyncAndWarmup);
  window.addEventListener("subidha-server-reconnected", triggerSyncAndWarmup);

  // Clean up any legacy polluted outbox entries and stuck SYNCING items on boot
  void cleanupPollutedOutboxItems();
  void resetStaleSyncingItems();

  if (pingIntervalId) {
    clearInterval(pingIntervalId);
  }
  pingIntervalId = setInterval(async () => {
    if (isEffectiveOnline() && !isLocalSyncing) {
      const pending = await getPendingOutboxItems(false);
      if (pending.length > 0) {
        void syncOfflineOutbox();
      }
    }
  }, 30000);

  // Automatic background warmup when online (runs after 2.5s to not compete with initial render)
  const warmupTimer = setTimeout(() => {
    if (isEffectiveOnline() && (getAccessToken() ?? getStoredSession()?.accessToken)) {
      preCacheStoreMasterData().catch(() => {});
    }
  }, 2500);

  return () => {
    stopMonitor();
    clearTimeout(warmupTimer);
    if (flapDebounceTimer) {
      clearTimeout(flapDebounceTimer);
    }
    window.removeEventListener("online", triggerSyncAndWarmup);
    window.removeEventListener("subidha-server-reconnected", triggerSyncAndWarmup);
    if (pingIntervalId) {
      clearInterval(pingIntervalId);
      pingIntervalId = null;
    }
  };
}
