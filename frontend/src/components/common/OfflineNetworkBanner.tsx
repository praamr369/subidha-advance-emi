"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { WifiOff, Wifi, RefreshCw } from "lucide-react";

import {
  getNetworkStatus,
  initNetworkMonitor,
  probeServerHealth,
  setManualOfflineMode,
  subscribeNetworkStatus,
  type NetworkStatusSnapshot,
} from "@/lib/offline/network-status";

const SSR_INITIAL_SNAPSHOT: NetworkStatusSnapshot = {
  isBrowserOnline: true,
  isServerReachable: true,
  manualOfflineMode: false,
  effectiveOnline: true,
  status: "checking",
  latencyMs: null,
  lastCheckedAt: null,
  lastReachableAt: null,
};

export function OfflineNetworkBanner() {
  const pathname = usePathname() || "";
  const [net, setNet] = useState<NetworkStatusSnapshot>(SSR_INITIAL_SNAPSHOT);
  const [showReconnected, setShowReconnected] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const wasOfflineRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Register Service Worker with updateViaCache: "none" so offline fixes take effect immediately
    if ("serviceWorker" in navigator) {
      const registerSW = () => {
        navigator.serviceWorker
          .register("/sw.js", { updateViaCache: "none" })
          .then((reg) => {
            reg.update().catch(() => {});
          })
          .catch(() => {});
      };
      if (document.readyState === "complete") {
        registerSW();
      } else {
        window.addEventListener("load", registerSW, { once: true });
      }
    }

    const stopMonitor = initNetworkMonitor();
    let reconnectedTimer: ReturnType<typeof setTimeout> | null = null;
    let syncNoticeTimer: ReturnType<typeof setTimeout> | null = null;

    const applySnapshot = (snap: NetworkStatusSnapshot) => {
      setNet(snap);
      if (!snap.effectiveOnline) {
        wasOfflineRef.current = true;
        setShowReconnected(false);
      } else if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        setShowReconnected(true);
        if (reconnectedTimer) clearTimeout(reconnectedTimer);
        reconnectedTimer = setTimeout(() => setShowReconnected(false), 5000);
      }
    };

    const unsub = subscribeNetworkStatus(applySnapshot);

    const handleNetworkEvent = (event: Event) => {
      const detail = (event as CustomEvent<NetworkStatusSnapshot>).detail;
      if (detail && typeof detail.effectiveOnline === "boolean") {
        applySnapshot(detail);
      } else {
        applySnapshot(getNetworkStatus());
      }
    };

    const handleSyncComplete = (event: Event) => {
      const customEvent = event as CustomEvent<{ synced: number; failed: number }>;
      const { synced, failed } = customEvent.detail || { synced: 0, failed: 0 };
      if (synced > 0 || failed > 0) {
        setSyncNotice(
          `Reconnected: Synced ${synced} offline transaction(s)${failed > 0 ? ` (${failed} require review)` : ""}.`
        );
        if (syncNoticeTimer) clearTimeout(syncNoticeTimer);
        syncNoticeTimer = setTimeout(() => setSyncNotice(null), 6000);
      }
    };

    window.addEventListener("subidha-network-status-changed", handleNetworkEvent);
    window.addEventListener("subidha-sync-complete", handleSyncComplete);

    return () => {
      stopMonitor();
      unsub();
      if (reconnectedTimer) clearTimeout(reconnectedTimer);
      if (syncNoticeTimer) clearTimeout(syncNoticeTimer);
      window.removeEventListener("subidha-network-status-changed", handleNetworkEvent);
      window.removeEventListener("subidha-sync-complete", handleSyncComplete);
    };
  }, []);

  if (!net.effectiveOnline) {
    const isCounterAdmin =
      pathname.startsWith("/admin") || pathname.startsWith("/cashier");

    const label = net.manualOfflineMode
      ? "Manual Offline Mode Active — All work is saved locally and will sync when you go back online."
      : !net.isBrowserOnline
      ? isCounterAdmin
        ? "Wi-Fi Disconnected (Offline Mode) — Sales, purchases, stock, staff & finance work are saving locally."
        : "Offline Mode — You are currently offline. Cached views remain accessible."
      : isCounterAdmin
      ? "Server Unreachable (Power/Internet Cut) — Working from local cache; all bills & entries auto-sync when power/Wi-Fi returns."
      : "Server Unreachable — Working in offline mode with cached data.";

    return (
      <div
        role="alert"
        aria-live="assertive"
        className="fixed bottom-4 left-1/2 z-[9999] flex max-w-[95vw] -translate-x-1/2 items-center gap-2.5 rounded-2xl border border-amber-300 bg-amber-600/95 px-4 py-2.5 text-xs font-semibold text-white shadow-2xl backdrop-blur transition-all dark:border-amber-600 dark:bg-amber-600/95"
      >
        <WifiOff className="h-4 w-4 shrink-0 animate-pulse text-amber-100" />
        <span className="leading-snug">{label}</span>
        {net.manualOfflineMode ? (
          <button
            type="button"
            onClick={() => setManualOfflineMode(false)}
            className="ml-1 shrink-0 rounded-lg bg-white/20 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/30 cursor-pointer"
          >
            Go Online
          </button>
        ) : (
          <button
            type="button"
            disabled={retrying}
            onClick={async () => {
              setRetrying(true);
              await probeServerHealth(3500, { force: true });
              setRetrying(false);
            }}
            className="ml-1 shrink-0 rounded-lg bg-white/20 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-white/30 disabled:opacity-60 cursor-pointer"
          >
            {retrying ? "Checking..." : "Retry"}
          </button>
        )}
      </div>
    );
  }

  if (syncNotice) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-4 left-1/2 z-[9999] flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-600/95 px-4 py-2.5 text-xs font-semibold text-white shadow-2xl backdrop-blur transition-all"
      >
        <RefreshCw className="h-4 w-4 shrink-0 text-emerald-100 animate-spin" />
        <span>{syncNotice}</span>
      </div>
    );
  }

  if (showReconnected) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-4 left-1/2 z-[9999] flex -translate-x-1/2 items-center gap-2 rounded-2xl border border-emerald-300 bg-emerald-600/95 px-4 py-2.5 text-xs font-semibold text-white shadow-2xl backdrop-blur transition-all"
      >
        <Wifi className="h-4 w-4 shrink-0 text-emerald-100" />
        <span>Back Online — Connected to SUBIDHA CORE database.</span>
      </div>
    );
  }

  return null;
}
