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

type NetworkListener = (snapshot: NetworkStatusSnapshot) => void;

interface NetworkMonitorState {
  isBrowserOnline: boolean;
  isServerReachable: boolean;
  manualOfflineMode: boolean;
  status: HealthIndicatorStatus;
  latencyMs: number | null;
  lastCheckedAt: number | null;
  lastReachableAt: number | null;
  inFlightProbe: Promise<boolean> | null;
  monitorInitialized: boolean;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  monitorRefCount: number;
  listeners: Set<NetworkListener>;
}

const MANUAL_OFFLINE_KEY = "subidha:manual-offline-mode";
const GLOBAL_STATE_KEY = "__SUBIDHA_NETWORK_MONITOR_STATE__";

function readManualOfflinePreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(MANUAL_OFFLINE_KEY) === "1";
  } catch {
    return false;
  }
}

function getState(): NetworkMonitorState {
  const g = globalThis as Record<string, unknown>;
  const existing = g[GLOBAL_STATE_KEY] as NetworkMonitorState | undefined;
  if (existing) {
    return existing;
  }

  const browserOnline =
    typeof navigator !== "undefined" ? navigator.onLine : true;
  const manualOffline =
    typeof window !== "undefined" ? readManualOfflinePreference() : false;

  const initial: NetworkMonitorState = {
    isBrowserOnline: browserOnline,
    isServerReachable: browserOnline,
    manualOfflineMode: manualOffline,
    status: manualOffline || !browserOnline ? "offline" : "checking",
    latencyMs: null,
    lastCheckedAt: null,
    lastReachableAt: browserOnline ? Date.now() : null,
    inFlightProbe: null,
    monitorInitialized: false,
    heartbeatTimer: null,
    monitorRefCount: 0,
    listeners: new Set<NetworkListener>(),
  };

  if (typeof window !== "undefined") {
    g[GLOBAL_STATE_KEY] = initial;
  }

  return initial;
}

export function getNetworkStatus(): NetworkStatusSnapshot {
  if (typeof window === "undefined") {
    return {
      isBrowserOnline: true,
      isServerReachable: true,
      manualOfflineMode: false,
      effectiveOnline: true,
      status: "checking",
      latencyMs: null,
      lastCheckedAt: null,
      lastReachableAt: null,
    };
  }
  const state = getState();
  const effectiveOnline = state.isServerReachable && !state.manualOfflineMode;
  return {
    isBrowserOnline: state.isBrowserOnline,
    isServerReachable: state.isServerReachable,
    manualOfflineMode: state.manualOfflineMode,
    effectiveOnline,
    status: effectiveOnline ? state.status : "offline",
    latencyMs: effectiveOnline ? state.latencyMs : null,
    lastCheckedAt: state.lastCheckedAt,
    lastReachableAt: state.lastReachableAt,
  };
}

export function isEffectiveOnline(): boolean {
  if (typeof window === "undefined") return true;
  const state = getState();
  if (state.manualOfflineMode) return false;
  return state.isServerReachable;
}

export function isEffectiveOffline(): boolean {
  return !isEffectiveOnline();
}

function emit(): void {
  const state = getState();
  const snap = getNetworkStatus();
  state.listeners.forEach((listener) => {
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
  const state = getState();
  state.listeners.add(listener);
  listener(getNetworkStatus());
  return () => {
    state.listeners.delete(listener);
  };
}

export function markServerReachable(measuredLatencyMs?: number): void {
  const state = getState();
  const wasEffectiveOnline = isEffectiveOnline();
  state.isBrowserOnline =
    typeof navigator !== "undefined" ? navigator.onLine : true;
  state.isServerReachable = true;
  state.lastReachableAt = Date.now();
  state.lastCheckedAt = Date.now();

  if (typeof measuredLatencyMs === "number" && Number.isFinite(measuredLatencyMs)) {
    state.latencyMs = Math.max(0, Math.round(measuredLatencyMs));
    if (state.latencyMs > 600) {
      state.status = "slow";
    } else if (state.latencyMs > 250) {
      state.status = "normal";
    } else {
      state.status = "optimal";
    }
  } else if (state.status === "offline" || state.status === "checking") {
    state.status = "optimal";
  }

  emit();

  if (!wasEffectiveOnline && isEffectiveOnline() && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("subidha-server-reconnected"));
  }
}

export function markServerUnreachable(): void {
  const state = getState();
  const wasReachable = state.isServerReachable;
  const prevBrowserOnline = state.isBrowserOnline;
  state.isBrowserOnline =
    typeof navigator !== "undefined" ? navigator.onLine : state.isBrowserOnline;
  state.isServerReachable = false;
  state.latencyMs = null;
  state.lastCheckedAt = Date.now();
  state.status = "offline";
  if (wasReachable || prevBrowserOnline !== state.isBrowserOnline) {
    emit();
  }
}

export function setManualOfflineMode(enabled: boolean): void {
  const state = getState();
  const wasOnline = isEffectiveOnline();
  state.manualOfflineMode = enabled;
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
    void probeServerHealth(3500, { force: true });
  }
}

/**
 * Performs a fast, bounded health probe against `/health/`.
 * Deduplicated in-flight so simultaneous failures don't storm the network.
 * Pass `{ force: true }` on explicit user retry or initial boot so a false
 * `navigator.onLine === false` (seen on some Chromium/Linux PWAs) cannot lock
 * the UI offline when the backend is actually reachable.
 */
export async function probeServerHealth(
  timeoutMs = 3500,
  options?: { force?: boolean }
): Promise<boolean> {
  if (typeof window === "undefined") return true;

  const state = getState();
  state.isBrowserOnline = navigator.onLine;
  if (!options?.force && !state.isBrowserOnline) {
    markServerUnreachable();
    return false;
  }

  if (state.inFlightProbe) {
    return state.inFlightProbe;
  }

  state.inFlightProbe = (async () => {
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
      state.inFlightProbe = null;
    }
  })();

  return state.inFlightProbe;
}

/**
 * Starts global browser + server health monitoring (ref-counted).
 */
export function initNetworkMonitor(): () => void {
  if (typeof window === "undefined") return () => {};

  const state = getState();
  state.monitorRefCount++;
  if (state.monitorInitialized) {
    return () => {
      state.monitorRefCount = Math.max(0, state.monitorRefCount - 1);
      if (state.monitorRefCount === 0 && state.heartbeatTimer) {
        clearInterval(state.heartbeatTimer);
        state.heartbeatTimer = null;
        state.monitorInitialized = false;
      }
    };
  }

  state.monitorInitialized = true;
  state.isBrowserOnline = navigator.onLine;

  const handleBrowserOnline = () => {
    state.isBrowserOnline = true;
    emit();
    void probeServerHealth(3500, { force: true });
  };

  const handleBrowserOffline = () => {
    state.isBrowserOnline = false;
    markServerUnreachable();
  };

  const handleVisibilityOrFocus = () => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (navigator.onLine) {
      const stale = !state.lastCheckedAt || Date.now() - state.lastCheckedAt > 8000;
      if (stale || !state.isServerReachable) {
        void probeServerHealth(3500);
      }
    }
  };

  window.addEventListener("online", handleBrowserOnline);
  window.addEventListener("offline", handleBrowserOffline);
  window.addEventListener("focus", handleVisibilityOrFocus);
  document.addEventListener("visibilitychange", handleVisibilityOrFocus);

  // Initial probe — forced so a false `navigator.onLine === false` on boot
  // cannot keep the app locked in offline mode when the server is reachable.
  void probeServerHealth(3500, { force: true });

  // Adaptive heartbeat: faster (8s) when server was unreachable so reconnection is snappy,
  // steady (15s) when online to catch UPS-router / dead-fiber electric cuts early.
  state.heartbeatTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    const now = Date.now();
    if (!navigator.onLine) {
      // If a real HTTP request/probe proved the server is reachable despite a false
      // `navigator.onLine === false`, verify via a forced probe instead of flipping
      // offline blindly (prevents 5-second flapping).
      if (state.isServerReachable) {
        if (!state.lastCheckedAt || now - state.lastCheckedAt >= 15000) {
          void probeServerHealth(3500, { force: true });
        }
      } else if (state.isBrowserOnline) {
        state.isBrowserOnline = false;
        markServerUnreachable();
      }
      return;
    }

    const intervalNeeded = state.isServerReachable ? 15000 : 8000;
    if (!state.lastCheckedAt || now - state.lastCheckedAt >= intervalNeeded) {
      void probeServerHealth(3500);
    }
  }, 5000);

  return () => {
    state.monitorRefCount = Math.max(0, state.monitorRefCount - 1);
    if (state.monitorRefCount === 0) {
      window.removeEventListener("online", handleBrowserOnline);
      window.removeEventListener("offline", handleBrowserOffline);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      if (state.heartbeatTimer) {
        clearInterval(state.heartbeatTimer);
        state.heartbeatTimer = null;
      }
      state.monitorInitialized = false;
    }
  };
}
