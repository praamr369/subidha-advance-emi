"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { Activity, AlertTriangle, ShieldCheck, WifiOff } from "lucide-react";
import { API_BASE_URL } from "@/lib/env";

type HealthState = {
  status: "optimal" | "normal" | "slow" | "offline" | "checking";
  latencyMs: number | null;
  label: string;
  isHttps: boolean;
};

export default function SidebarLiveStatusWidget({
  isMobile = false,
  collapsed = false,
}: {
  isMobile?: boolean;
  collapsed?: boolean;
}) {
  const [pulse, setPulse] = useState(false);
  const [health, setHealth] = useState<HealthState>({
    status: "checking",
    latencyMs: null,
    label: "Checking...",
    isHttps: typeof window !== "undefined" ? window.location.protocol === "https:" : true,
  });

  const abortControllerRef = useRef<AbortController | null>(null);

  const checkHealth = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const isHttps = typeof window !== "undefined" ? window.location.protocol === "https:" : true;
    const start = performance.now();

    try {
      // Ping canonical public health endpoint
      const res = await fetch(`${API_BASE_URL}/health/`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });

      const elapsed = Math.round(performance.now() - start);

      if (res.ok) {
        let label = "System Optimal";
        let status: HealthState["status"] = "optimal";

        if (elapsed > 600) {
          status = "slow";
          label = "High Latency";
        } else if (elapsed > 250) {
          status = "normal";
          label = "System Normal";
        }

        setHealth({
          status,
          latencyMs: elapsed,
          label,
          isHttps,
        });

        // Trigger heartbeat pulse on successful response
        setPulse(true);
        setTimeout(() => setPulse(false), 900);
      } else {
        setHealth({
          status: "offline",
          latencyMs: null,
          label: "Service Degraded",
          isHttps,
        });
      }
    } catch (err: unknown) {
      if ((err as Error)?.name === "AbortError") return;
      setHealth({
        status: "offline",
        latencyMs: null,
        label: "Offline",
        isHttps,
      });
    }
  }, []);

  useEffect(() => {
    const initialProbe = window.setTimeout(() => {
      void checkHealth();
    }, 0);

    const interval = setInterval(() => {
      // Avoid excessive pings when document is backgrounded
      if (typeof document !== "undefined" && document.hidden) return;
      void checkHealth();
    }, 15000);

    return () => {
      window.clearTimeout(initialProbe);
      clearInterval(interval);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [checkHealth]);

  const toneConfig = {
    optimal: {
      bg: "bg-emerald-500/[0.15]",
      ring: "ring-emerald-500/20",
      text: "text-emerald-500",
      pingBg: "bg-emerald-400",
      dotBg: "bg-emerald-500",
      icon: Activity,
    },
    normal: {
      bg: "bg-sky-500/[0.15]",
      ring: "ring-sky-500/20",
      text: "text-sky-500",
      pingBg: "bg-sky-400",
      dotBg: "bg-sky-500",
      icon: Activity,
    },
    slow: {
      bg: "bg-amber-500/[0.15]",
      ring: "ring-amber-500/20",
      text: "text-amber-500",
      pingBg: "bg-amber-400",
      dotBg: "bg-amber-500",
      icon: AlertTriangle,
    },
    offline: {
      bg: "bg-rose-500/[0.15]",
      ring: "ring-rose-500/20",
      text: "text-rose-500",
      pingBg: "bg-rose-400",
      dotBg: "bg-rose-500",
      icon: WifiOff,
    },
    checking: {
      bg: "bg-muted",
      ring: "ring-border",
      text: "text-muted-foreground",
      pingBg: "bg-muted-foreground",
      dotBg: "bg-muted-foreground",
      icon: Activity,
    },
  }[health.status];

  const Icon = toneConfig.icon;
  const latencyDisplay =
    health.latencyMs !== null
      ? `Latency: ${health.latencyMs}ms`
      : health.status === "checking"
        ? "Probing…"
        : "Unreachable";

  if (collapsed && !isMobile) {
    return (
      <button
        type="button"
        className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-white/[0.04] ring-1 ring-inset ring-white/[0.08] transition hover:bg-white/[0.09] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/50"
        title={`${health.label} (${latencyDisplay}) — ${health.isHttps ? "Secure TLS" : "Active Session"} (click to re-ping)`}
        aria-label={`${health.label} (${latencyDisplay})`}
        onClick={() => void checkHealth()}
      >
        <span className="relative flex h-2.5 w-2.5">
          {pulse ? (
            <span className={`absolute inline-flex h-full w-full animate-ping rounded-full ${toneConfig.pingBg} opacity-75`} />
          ) : null}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${toneConfig.dotBg}`} />
        </span>
      </button>
    );
  }

  return (
    <div
      onClick={() => void checkHealth()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void checkHealth();
        }
      }}
      title="Click to re-check server latency"
      className="group relative flex w-full cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-xl bg-white/[0.04] px-2.5 py-2 ring-1 ring-inset ring-white/[0.07] transition hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
    >
      <div className="flex min-w-0 items-center gap-2">
        <div className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${toneConfig.bg} ring-1 ring-inset ${toneConfig.ring}`}>
          <Icon className={`h-3.5 w-3.5 ${toneConfig.text}`} />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[11.5px] font-semibold leading-none text-[var(--sidebar-foreground)]">
              {health.label}
            </span>
            <span className="relative flex h-1.5 w-1.5 shrink-0">
              {pulse ? (
                <span className={`absolute inline-flex h-full w-full animate-ping rounded-full ${toneConfig.pingBg} opacity-75`} />
              ) : null}
              <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${toneConfig.dotBg}`} />
            </span>
          </div>
          <div className="mt-0.5 truncate text-[10px] font-medium tabular-nums text-[var(--sidebar-item-muted)]">
            {latencyDisplay}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 rounded-md bg-black/20 px-1.5 py-1 ring-1 ring-inset ring-white/[0.05]">
        <ShieldCheck className={`h-3 w-3 ${health.isHttps ? "text-emerald-400" : "text-amber-400"}`} />
        <span className="text-[10px] font-semibold text-[var(--sidebar-item-muted)]">
          {health.status === "offline" ? "Err" : health.isHttps ? "TLS" : "Live"}
        </span>
      </div>
    </div>
  );
}
