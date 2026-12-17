/**
 * SUBIDHA CORE — Unified Network & Server Reachability Monitor
 *
 * Solves the "shop Wi-Fi router on UPS / dead internet" problem:
 * `navigator.onLine` stays `true` whenever Wi-Fi is associated to a router
 * even if electricity cut knocked out the ISP fiber/ONT or server.
 *
 * Tracks both browser interface status (`navigator.onLine`) and real backend
 * server reachability (`/health/`), plus an optional manual offline override.
 */

import { API_BASE_URL } from "@/lib/env";

export type HealthIndicatorStatus =
  | "optimal"
  | "normal"
  | "slow"
  | "offline"
  | "checking";

export interface NetworkStatusSnapshot {
  isBrowserOnline: boolean;
  isServerReachable: boolean;
  manualOfflineMode: boolean;
  effectiveOnline: boolean;
  status: HealthIndicatorStatus;
  latencyMs: number | null;
  lastCheckedAt: number | null;
  lastReachableAt: number | null;
}

const MANUAL_OFFLINE_KEY = "subidha:manual-offline-mode";

let isBrowserOnline =
  typeof navigator !== "undefined" ? navigator.onLine : true;
let isServerReachable =
  typeof navigator !== "undefined" ? navigator.onLine : true;
let manualOfflineMode = false;
let status: HealthIndicatorStatus = isBrowserOnline ? "checking" : "offline";
let latencyMs: number | null = null;
let lastCheckedAt: number | null = null;
let lastReachableAt: number | null = isBrowserOnline ? Date.now() : null;

let inFlightProbe: Promise<boolean> | null = null;
let monitorInitialized = false;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let monitorRefCount = 0;

type NetworkListener = (snapshot: NetworkStatusSnapshot) => void;
const listeners = new Set<NetworkListener>();

function readManualOfflinePreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(MANUAL_OFFLINE_KEY) === "1";
  } catch {
    return false;
  }
}

if (typeof window !== "undefined") {
  manualOfflineMode = readManualOfflinePreference();
  if (manualOfflineMode || !isBrowserOnline) {
    status = "offline";
  }
}

export function getNetworkStatus(): NetworkStatusSnapshot {
  const effectiveOnline =
    isBrowserOnline && isServerReachable && !manualOfflineMode;
  return {
    isBrowserOnline,
    isServerReachable,
    manualOfflineMode,
    effectiveOnline,
    status: effectiveOnline ? status : "offline",
    latencyMs: effectiveOnline ? latencyMs : null,
    lastCheckedAt,
    lastReachableAt,
  };
}

export function isEffectiveOnline(): boolean {
  if (typeof window === "undefined") return true;
  if (!navigator.onLine) return false;
  if (manualOfflineMode) return false;
  return isServerReachable;
}

export function isEffectiveOffline(): boolean {
  return !isEffectiveOnline();
}

function emit(): void {
  const snap = getNetworkStatus();
  listeners.forEach((listener) => {
    try {
      listener(snap);
    } catch {
      // Ignore subscriber errors
    }
  });
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("subidha-network-status-changed", { detail: snap })
    );
  }
}

export function subscribeNetworkStatus(listener: NetworkListener): () => void {
  listeners.add(listener);
  listener(getNetworkStatus());
  return () => {
    listeners.delete(listener);
  };
}

export function markServerReachable(measuredLatencyMs?: number): void {
  const wasEffectiveOnline = isEffectiveOnline();
  isBrowserOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
  isServerReachable = true;
  lastReachableAt = Date.now();
  lastCheckedAt = Date.now();

  if (typeof measuredLatencyMs === "number" && Number.isFinite(measuredLatencyMs)) {
    latencyMs = Math.max(0, Math.round(measuredLatencyMs));
    if (latencyMs > 600) {
      status = "slow";
    } else if (latencyMs > 250) {
      status = "normal";
    } else {
      status = "optimal";
    }
  } else if (status === "offline" || status === "checking") {
    status = "optimal";
  }

  emit();

  if (!wasEffectiveOnline && isEffectiveOnline() && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("subidha-server-reconnected"));
  }
}

export function markServerUnreachable(): void {
  const wasReachable = isServerReachable;
  isServerReachable = false;
  latencyMs = null;
  lastCheckedAt = Date.now();
  status = "offline";
  if (wasReachable) {
    emit();
  }
}

export function setManualOfflineMode(enabled: boolean): void {
  const wasOnline = isEffectiveOnline();
  manualOfflineMode = enabled;
  if (typeof window !== "undefined") {
    try {
      if (enabled) {
        window.localStorage.setItem(MANUAL_OFFLINE_KEY, "1");
      } else {
        window.localStorage.removeItem(MANUAL_OFFLINE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  emit();

  if (!enabled && !wasOnline) {
    void probeServerHealth(3500);
  }
}

/**
 * Performs a fast, bounded health probe against `/health/`.
 * Deduplicated in-flight so simultaneous failures don't storm the network.
 */
export async function probeServerHealth(timeoutMs = 3500): Promise<boolean> {
  if (typeof window === "undefined") return true;

  isBrowserOnline = navigator.onLine;
  if (!isBrowserOnline) {
    markServerUnreachable();
    return false;
  }

  if (inFlightProbe) {
    return inFlightProbe;
  }

  inFlightProbe = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = performance.now();

    try {
      const url = `${API_BASE_URL.replace(/\/+$/, "")}/health/`;
      const res = await fetch(url, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      const elapsed = Math.round(performance.now() - start);
      clearTimeout(timer);

      if (res.status < 500) {
        markServerReachable(elapsed);
        return true;
      }

      markServerUnreachable();
      return false;
    } catch {
      clearTimeout(timer);
      markServerUnreachable();
      return false;
    } finally {
      inFlightProbe = null;
    }
  })();

  return inFlightProbe;
}

/**
 * Starts global browser + server health monitoring (ref-counted).
 */
export function initNetworkMonitor(): () => void {
  if (typeof window === "undefined") return () => {};

  monitorRefCount++;
  if (monitorInitialized) {
    return () => {
      monitorRefCount = Math.max(0, monitorRefCount - 1);
      if (monitorRefCount === 0 && heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
        monitorInitialized = false;
      }
    };
  }

  monitorInitialized = true;
  isBrowserOnline = navigator.onLine;

  const handleBrowserOnline = () => {
    isBrowserOnline = true;
    emit();
    void probeServerHealth(3500);
  };

  const handleBrowserOffline = () => {
    isBrowserOnline = false;
    markServerUnreachable();
  };

  const handleVisibilityOrFocus = () => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (navigator.onLine) {
      const stale = !lastCheckedAt || Date.now() - lastCheckedAt > 8000;
      if (stale || !isServerReachable) {
        void probeServerHealth(3500);
      }
    }
  };

  window.addEventListener("online", handleBrowserOnline);
  window.addEventListener("offline", handleBrowserOffline);
  window.addEventListener("focus", handleVisibilityOrFocus);
  document.addEventListener("visibilitychange", handleVisibilityOrFocus);

  // Initial probe
  void probeServerHealth(3500);

  // Adaptive heartbeat: faster (8s) when server was unreachable so reconnection is snappy,
  // steady (15s) when online to catch UPS-router / dead-fiber electric cuts early.
  heartbeatTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (!navigator.onLine) {
      if (isServerReachable || isBrowserOnline) {
        isBrowserOnline = false;
        markServerUnreachable();
      }
      return;
    }

    const now = Date.now();
    const intervalNeeded = isServerReachable ? 15000 : 8000;
    if (!lastCheckedAt || now - lastCheckedAt >= intervalNeeded) {
      void probeServerHealth(3500);
    }
  }, 5000);

  return () => {
    monitorRefCount = Math.max(0, monitorRefCount - 1);
    if (monitorRefCount === 0) {
      window.removeEventListener("online", handleBrowserOnline);
      window.removeEventListener("offline", handleBrowserOffline);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      monitorInitialized = false;
    }
  };
}
