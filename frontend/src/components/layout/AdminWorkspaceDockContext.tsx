"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { ADMIN_ROUTE_REGISTRY, ADMIN_ROUTE_ALIASES } from "@/config/admin-route-registry";
import { getSession } from "@/lib/auth/session";

export type DockWindowState = "minimized" | "normal" | "maximized";

export type DockWindowPosition = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DockWindow = {
  id: string;
  title: string;
  route: string;
  state: DockWindowState;
  zIndex: number;
  position: DockWindowPosition;
  createdAt: number;
  lastActiveAt: number;
  icon?: string;
};

export type AdminWorkspaceDockContextType = {
  windows: DockWindow[];
  activeWindowId: string | null;
  openInDock: (route: string, title?: string, icon?: string) => void;
  closeWindow: (id: string) => void;
  minimizeWindow: (id: string) => void;
  maximizeWindow: (id: string) => void;
  restoreWindow: (id: string) => void;
  focusWindow: (id: string) => void;
  minimizeAll: () => void;
  restoreAll: () => void;
  closeAll: () => void;
  tileWindows: (layout?: "horizontal" | "vertical") => void;
  updateWindowRoute: (id: string, newRoute: string, newTitle?: string) => void;
  updateWindowPosition: (id: string, position: Partial<DockWindowPosition>) => void;
  isDraggingOrResizing: boolean;
  setDraggingOrResizing: (active: boolean) => void;
  isDockCollapsed: boolean;
  setIsDockCollapsed: (collapsed: boolean | ((prev: boolean) => boolean)) => void;
  isDockSupported: boolean;
  lastClosedWindow: { route: string; title: string; icon?: string } | null;
  reopenLastClosed: () => void;
  isAutoHideChrome: boolean;
  setIsAutoHideChrome: (val: boolean | ((prev: boolean) => boolean)) => void;
  toggleAutoHideChrome: () => void;
  isTopBarVisible: boolean;
  setIsTopBarVisible: (visible: boolean) => void;
  isBottomDockVisible: boolean;
  setIsBottomDockVisible: (visible: boolean) => void;
  lockTopBar: (locked: boolean) => void;
  lockBottomDock: (locked: boolean) => void;
};

const MAX_DOCK_WINDOWS = 8;
const STORAGE_KEY = "subidha:admin:workspace-dock:v1";
const AUTO_HIDE_STORAGE_KEY = "subidha:admin:autohide-chrome:v1";

export function sanitizeAdminRoute(input: string): string | null {
  if (!input) return null;
  let trimmed = input.trim();

  // Block dangerous schemes
  if (
    trimmed.startsWith("//") ||
    trimmed.toLowerCase().startsWith("javascript:") ||
    trimmed.toLowerCase().startsWith("data:") ||
    trimmed.toLowerCase().startsWith("vbscript:")
  ) {
    return null;
  }

  // Handle absolute URL if it is same-origin
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const url = new URL(trimmed);
      if (typeof window !== "undefined" && url.origin !== window.location.origin) {
        return null; // External origin rejected
      }
      trimmed = url.pathname + url.search;
    } catch {
      return null;
    }
  }

  // Ensure leading slash
  if (!trimmed.startsWith("/")) {
    trimmed = `/${trimmed}`;
  }

  // If user typed e.g. "/customers" or "/finance/collect", auto-prefix with "/admin"
  if (!trimmed.startsWith("/admin/") && trimmed !== "/admin") {
    trimmed = `/admin${trimmed}`;
  }

  // Resolve legacy or convenience route aliases (e.g. /admin/sales -> /admin/billing/direct-sale/workspace)
  const [pathname, search] = trimmed.split("?");
  const canonicalPath = ADMIN_ROUTE_ALIASES[pathname] || pathname;
  return search ? `${canonicalPath}?${search}` : canonicalPath;
}

const AdminWorkspaceDockContext = createContext<AdminWorkspaceDockContextType | null>(null);

function routeToDefaultTitle(route: string): string {
  const clean = route.split("?")[0].replace(/\/+$/, "") || "/admin";

  // 1. Check exact match in full admin route registry (covers all 348 admin pages)
  const registryMatch = ADMIN_ROUTE_REGISTRY.find(
    (item) => item.href === clean || item.href === route
  );
  if (registryMatch?.label) {
    return registryMatch.label;
  }

  // 2. Dynamic pattern matching for deep detail / edit / action pages
  const segments = clean.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (segments.length <= 1) return "Admin Dashboard";

  const sub = segments.slice(1).join("/");
  if (sub === "customers") return "Customers";
  if (sub === "customers/create") return "New Customer";
  if (sub.startsWith("customers/")) return "Customer Details";
  if (sub === "subscriptions/advance-emi/create" || sub === "subscriptions/create") return "New SFEMI Contract";
  if (sub === "subscriptions") return "SFEMI Subscriptions";
  if (sub.startsWith("subscriptions/")) return "Subscription Details";
  if (sub === "finance/collect" || sub === "collect") return "Collect Payment";
  if (sub === "billing/direct-sale/create") return "New Direct Sale";
  if (sub === "inventory" || sub === "inventory/stock-needs") return "Stock Needs & Inventory";
  if (sub === "accounting") return "Day Close & Accounting";
  if (sub === "delivery" || sub === "delivery/create") return "Deliveries";
  if (sub === "pim/products" || sub === "products") return "Product Catalog (PIM)";
  if (sub === "crm") return "CRM Workbench";
  if (sub === "cashier") return "Cashier Counter";

  const last = segments[segments.length - 1];
  return last
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function routeToDefaultIcon(route: string): string {
  const clean = route.split("?")[0].replace(/\/+$/, "") || "/admin";

  // Check registry group mapping
  const registryMatch = ADMIN_ROUTE_REGISTRY.find(
    (item) => item.href === clean || item.href === route
  );
  if (registryMatch?.group) {
    switch (registryMatch.group) {
      case "Command Center":
        return "dashboard";
      case "CRM & Customers":
      case "Profiles & Parties":
        return "users";
      case "Sales & Contracts":
        return "receipt";
      case "SFEMI Control":
        return "clipboard";
      case "Collections & Cashier":
        return "credit-card";
      case "Finance Operations":
      case "Accounting & Reconciliation":
        return "landmark";
      case "Inventory & Stock":
        return "boxes";
      case "Purchases & Vendors":
        return "building";
      case "Manufacturing":
        return "factory";
      case "Delivery & Service":
        return "truck";
      case "HR & Staff":
        return "briefcase";
      case "BI & Reports":
        return "chart";
      case "Growth & Offers":
        return "sparkles";
      case "Enterprise Control":
      case "Settings & Governance":
        return "settings";
    }
  }

  const lower = clean.toLowerCase();
  if (lower.includes("customer")) return "users";
  if (lower.includes("subscription") || lower.includes("contract")) return "clipboard";
  if (lower.includes("collect") || lower.includes("payment") || lower.includes("finance")) return "credit-card";
  if (lower.includes("direct-sale") || lower.includes("billing")) return "receipt";
  if (lower.includes("inventory") || lower.includes("stock") || lower.includes("product")) return "boxes";
  if (lower.includes("accounting") || lower.includes("ledger") || lower.includes("reconciliation")) return "landmark";
  if (lower.includes("delivery")) return "truck";
  if (lower.includes("crm")) return "handshake";
  return "layout";
}

function calculateDefaultPosition(index: number): DockWindowPosition {
  if (typeof window === "undefined") {
    return { x: 80, y: 80, width: 980, height: 640 };
  }
  const screenW = window.innerWidth;
  const screenH = window.innerHeight;

  if (screenW < 640) {
    const margin = 6;
    const width = Math.max(280, screenW - margin * 2);
    const height = Math.min(Math.floor(screenH * 0.72), Math.max(300, screenH - 120));
    const offset = (index % 3) * 6;
    return {
      x: margin,
      y: 54 + offset,
      width,
      height,
    };
  }

  const width = Math.min(1060, Math.max(480, Math.floor(screenW * 0.78)));
  const height = Math.min(760, Math.max(420, Math.floor(screenH * 0.76)));

  const stagger = (index % 6) * 28;
  const x = Math.max(40, Math.min(screenW - width - 40, 60 + stagger));
  const y = Math.max(60, Math.min(screenH - height - 80, 70 + stagger));

  return { x, y, width, height };
}

function isRunningInFrame(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function loadInitialSession(): { windows: DockWindow[]; activeWindowId: string | null } {
  if (typeof window === "undefined" || isRunningInFrame()) {
    return { windows: [], activeWindowId: null };
  }
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        windows: DockWindow[];
        activeWindowId: string | null;
      };
      if (Array.isArray(parsed.windows) && parsed.windows.length > 0) {
        const valid = parsed.windows.slice(0, MAX_DOCK_WINDOWS).map((w, idx) => ({
          ...w,
          state: "minimized" as DockWindowState,
          zIndex: 10 + idx,
        }));
        return { windows: valid, activeWindowId: null };
      }
    }
  } catch {
    // safe fallback
  }
  return { windows: [], activeWindowId: null };
}

export function AdminWorkspaceDockProvider({
  children,
  isDockSupported = true,
}: {
  children: ReactNode;
  isDockSupported?: boolean;
}) {
  const isInIframe = isRunningInFrame();
  const effectiveDockSupported = isDockSupported && !isInIframe;

  const [initialSession] = useState(() =>
    effectiveDockSupported ? loadInitialSession() : { windows: [], activeWindowId: null }
  );
  const [windows, setWindows] = useState<DockWindow[]>(initialSession.windows);
  const [activeWindowId, setActiveWindowId] = useState<string | null>(initialSession.activeWindowId);
  const [isDraggingOrResizing, setDraggingOrResizing] = useState(false);
  const [isDockCollapsed, setIsDockCollapsed] = useState(false);
  const [lastClosedWindow, setLastClosedWindow] = useState<{
    route: string;
    title: string;
    icon?: string;
  } | null>(null);
  const maxZRef = useRef(10 + initialSession.windows.length);

  // Distraction-Free Auto-Hide Chrome State
  const [isAutoHideChrome, setIsAutoHideChromeState] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    try {
      const stored = window.localStorage.getItem(AUTO_HIDE_STORAGE_KEY);
      if (stored !== null) {
        return stored === "true";
      }
    } catch {
      // safe fallback
    }
    return true; // default distraction-free auto-hide as requested
  });

  const setIsAutoHideChrome = useCallback((valOrFn: boolean | ((prev: boolean) => boolean)) => {
    setIsAutoHideChromeState((prev) => {
      const next = typeof valOrFn === "function" ? valOrFn(prev) : valOrFn;
      try {
        window.localStorage.setItem(AUTO_HIDE_STORAGE_KEY, String(next));
      } catch {
        // storage fallback
      }
      return next;
    });
  }, []);

  const toggleAutoHideChrome = useCallback(() => {
    setIsAutoHideChrome((prev) => !prev);
  }, [setIsAutoHideChrome]);

  const [isCoarseOrNarrowViewport, setIsCoarseOrNarrowViewport] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(pointer: coarse)") : null;
    const syncViewportMode = () => {
      const narrow = window.innerWidth < 768;
      const coarse = Boolean(mq?.matches);
      setIsCoarseOrNarrowViewport(narrow || coarse);
    };
    syncViewportMode();
    window.addEventListener("resize", syncViewportMode);
    mq?.addEventListener?.("change", syncViewportMode);
    return () => {
      window.removeEventListener("resize", syncViewportMode);
      mq?.removeEventListener?.("change", syncViewportMode);
    };
  }, []);

  const effectiveAutoHideChrome = isAutoHideChrome && !isCoarseOrNarrowViewport;

  const [isTopBarVisible, setIsTopBarVisible] = useState(true);
  const [isBottomDockVisible, setIsBottomDockVisible] = useState(true);
  const topBarLockedRef = useRef(false);
  const bottomDockLockedRef = useRef(false);

  const lockTopBar = useCallback((locked: boolean) => {
    topBarLockedRef.current = locked;
    if (locked) setIsTopBarVisible(true);
  }, []);

  const lockBottomDock = useCallback((locked: boolean) => {
    bottomDockLockedRef.current = locked;
    if (locked) setIsBottomDockVisible(true);
  }, []);

  // Global Pointer tracking for reveal on hover (disabled on touch/mobile viewports so bars stay reachable)
  useEffect(() => {
    if (!effectiveAutoHideChrome) {
      setIsTopBarVisible(true);
      setIsBottomDockVisible(true);
      return;
    }

    let topHideTimer: ReturnType<typeof setTimeout> | null = null;
    let bottomHideTimer: ReturnType<typeof setTimeout> | null = null;

    function handlePointerMove(e: PointerEvent) {
      const y = e.clientY;
      const windowHeight = window.innerHeight;

      // Top trigger threshold (within 42px of top)
      if (y <= 42) {
        if (topHideTimer) {
          clearTimeout(topHideTimer);
          topHideTimer = null;
        }
        setIsTopBarVisible(true);
      } else if (y > 90 && !topBarLockedRef.current) {
        if (!topHideTimer) {
          topHideTimer = setTimeout(() => {
            if (!topBarLockedRef.current) {
              setIsTopBarVisible(false);
            }
            topHideTimer = null;
          }, 320);
        }
      }

      // Bottom trigger threshold (within 36px of bottom)
      if (y >= windowHeight - 36) {
        if (bottomHideTimer) {
          clearTimeout(bottomHideTimer);
          bottomHideTimer = null;
        }
        setIsBottomDockVisible(true);
      } else if (y < windowHeight - 70 && !bottomDockLockedRef.current) {
        if (!bottomHideTimer) {
          bottomHideTimer = setTimeout(() => {
            if (!bottomDockLockedRef.current) {
              setIsBottomDockVisible(false);
            }
            bottomHideTimer = null;
          }, 320);
        }
      }
    }

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      if (topHideTimer) clearTimeout(topHideTimer);
      if (bottomHideTimer) clearTimeout(bottomHideTimer);
    };
  }, [effectiveAutoHideChrome]);

  // Alt + Z keyboard shortcut to toggle distraction-free auto-hide
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.altKey && e.key.toLowerCase() === "z") {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
          return;
        }
        e.preventDefault();
        toggleAutoHideChrome();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleAutoHideChrome]);

  // Clean up on session logout (ignoring unrelated storage events)
  useEffect(() => {
    if (!effectiveDockSupported) return;

    function handleSessionChange(e: Event) {
      // Ignore storage events that do not touch auth session
      if (e instanceof StorageEvent && e.key && e.key !== "subidha_session") {
        return;
      }
      try {
        const session = getSession();
        if (!session) {
          setWindows([]);
          setActiveWindowId(null);
          window.sessionStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        // safe fallback
      }
    }

    window.addEventListener("subidha:session", handleSessionChange);
    window.addEventListener("storage", handleSessionChange);
    return () => {
      window.removeEventListener("subidha:session", handleSessionChange);
      window.removeEventListener("storage", handleSessionChange);
    };
  }, [effectiveDockSupported]);

  // Save session state to sessionStorage
  useEffect(() => {
    if (typeof window === "undefined" || !effectiveDockSupported) return;
    try {
      if (windows.length === 0) {
        window.sessionStorage.removeItem(STORAGE_KEY);
      } else {
        const serializable = windows.map((w) => ({
          id: w.id,
          title: w.title,
          route: w.route,
          state: w.state,
          position: w.position,
          icon: w.icon,
          createdAt: w.createdAt,
          lastActiveAt: w.lastActiveAt,
          zIndex: w.zIndex,
        }));
        window.sessionStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ windows: serializable, activeWindowId })
        );
      }
    } catch {
      // non-critical persistence
    }
  }, [windows, activeWindowId, effectiveDockSupported]);

  const focusWindow = useCallback((id: string) => {
    maxZRef.current += 1;
    const nextZ = maxZRef.current;
    setActiveWindowId(id);
    setWindows((prev) =>
      prev.map((w) => (w.id === id ? { ...w, zIndex: nextZ, lastActiveAt: Date.now() } : w))
    );
  }, []);

  const openInDock = useCallback(
    (route: string, customTitle?: string, icon?: string) => {
      const cleanRoute = sanitizeAdminRoute(route);
      if (!cleanRoute) return;

      const title = customTitle?.trim() || routeToDefaultTitle(cleanRoute);
      const windowIcon = icon || routeToDefaultIcon(cleanRoute);

      setWindows((prev) => {
        // If window with this route already exists, activate & restore it
        const existing = prev.find((w) => w.route === cleanRoute);
        if (existing) {
          maxZRef.current += 1;
          const nextZ = maxZRef.current;
          setActiveWindowId(existing.id);
          return prev.map((w) =>
            w.id === existing.id
              ? {
                  ...w,
                  state: w.state === "minimized" ? "normal" : w.state,
                  zIndex: nextZ,
                  lastActiveAt: Date.now(),
                }
              : w
          );
        }

        // Enforce max window limit: if at capacity, recycle the oldest inactive window
        let baseList = prev;
        if (baseList.length >= MAX_DOCK_WINDOWS) {
          const sorted = [...baseList].sort((a, b) => a.lastActiveAt - b.lastActiveAt);
          const oldest = sorted[0];
          baseList = baseList.filter((w) => w.id !== oldest.id);
        }

        maxZRef.current += 1;
        const nextZ = maxZRef.current;
        const newId = `win-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
        const pos = calculateDefaultPosition(baseList.length);

        const newWindow: DockWindow = {
          id: newId,
          title,
          route: cleanRoute,
          state: "normal",
          zIndex: nextZ,
          position: pos,
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
          icon: windowIcon,
        };

        setActiveWindowId(newId);
        return [...baseList, newWindow];
      });
    },
    []
  );

  const closeWindow = useCallback((id: string) => {
    setWindows((prev) => {
      const target = prev.find((w) => w.id === id);
      if (target) {
        setLastClosedWindow({
          route: target.route,
          title: target.title,
          icon: target.icon,
        });
      }
      const nextList = prev.filter((w) => w.id !== id);
      return nextList;
    });
    setActiveWindowId((prevActive) => (prevActive === id ? null : prevActive));
  }, []);

  const reopenLastClosed = useCallback(() => {
    if (!lastClosedWindow) return;
    openInDock(lastClosedWindow.route, lastClosedWindow.title, lastClosedWindow.icon);
    setLastClosedWindow(null);
  }, [lastClosedWindow, openInDock]);

  const minimizeWindow = useCallback((id: string) => {
    setWindows((prev) =>
      prev.map((w) => (w.id === id ? { ...w, state: "minimized" } : w))
    );
    setActiveWindowId((current) => {
      if (current === id) return null;
      return current;
    });
  }, []);

  const maximizeWindow = useCallback(
    (id: string) => {
      focusWindow(id);
      setWindows((prev) =>
        prev.map((w) => (w.id === id ? { ...w, state: "maximized" } : w))
      );
    },
    [focusWindow]
  );

  const restoreWindow = useCallback(
    (id: string) => {
      focusWindow(id);
      setWindows((prev) =>
        prev.map((w) => (w.id === id ? { ...w, state: "normal" } : w))
      );
    },
    [focusWindow]
  );

  const minimizeAll = useCallback(() => {
    setWindows((prev) => prev.map((w) => ({ ...w, state: "minimized" })));
    setActiveWindowId(null);
  }, []);

  const restoreAll = useCallback(() => {
    maxZRef.current += 1;
    const nextZ = maxZRef.current;
    setWindows((prev) =>
      prev.map((w, idx) => ({
        ...w,
        state: "normal",
        zIndex: nextZ + idx,
      }))
    );
    maxZRef.current += prevWindowsCount();
    function prevWindowsCount() {
      return windows.length;
    }
  }, [windows.length]);

  const closeAll = useCallback(() => {
    setWindows([]);
    setActiveWindowId(null);
  }, []);

  const tileWindows = useCallback(
    (layout: "horizontal" | "vertical" = "horizontal") => {
      if (typeof window === "undefined") return;
      const screenW = window.innerWidth;
      const screenH = window.innerHeight;

      // Filter active non-minimized windows
      setWindows((prev) => {
        const visible = prev.filter((w) => w.state !== "minimized");
        if (visible.length === 0) return prev;

        const count = Math.min(visible.length, 4);
        const topOffset = 64;
        const bottomOffset = 50;
        const availH = screenH - topOffset - bottomOffset;

        return prev.map((w) => {
          const visibleIdx = visible.findIndex((v) => v.id === w.id);
          if (visibleIdx === -1 || visibleIdx >= count) return w;

          let newPos: DockWindowPosition;
          if (layout === "horizontal") {
            const colWidth = Math.floor(screenW / count);
            newPos = {
              x: visibleIdx * colWidth,
              y: topOffset,
              width: colWidth,
              height: availH,
            };
          } else {
            const rowHeight = Math.floor(availH / count);
            newPos = {
              x: 0,
              y: topOffset + visibleIdx * rowHeight,
              width: screenW,
              height: rowHeight,
            };
          }

          return {
            ...w,
            state: "normal",
            position: newPos,
          };
        });
      });
    },
    []
  );

  const updateWindowRoute = useCallback(
    (id: string, newRoute: string, newTitle?: string) => {
      setWindows((prev) =>
        prev.map((w) =>
          w.id === id
            ? {
                ...w,
                route: newRoute,
                title: newTitle || routeToDefaultTitle(newRoute),
              }
            : w
        )
      );
    },
    []
  );

  const updateWindowPosition = useCallback(
    (id: string, partial: Partial<DockWindowPosition>) => {
      setWindows((prev) =>
        prev.map((w) =>
          w.id === id
            ? {
                ...w,
                position: { ...w.position, ...partial },
              }
            : w
        )
      );
    },
    []
  );

  const value = useMemo<AdminWorkspaceDockContextType>(
    () => ({
      windows,
      activeWindowId,
      openInDock,
      closeWindow,
      minimizeWindow,
      maximizeWindow,
      restoreWindow,
      focusWindow,
      minimizeAll,
      restoreAll,
      closeAll,
      tileWindows,
      updateWindowRoute,
      updateWindowPosition,
      isDraggingOrResizing,
      setDraggingOrResizing,
      isDockCollapsed,
      setIsDockCollapsed,
      isDockSupported: effectiveDockSupported,
      lastClosedWindow,
      reopenLastClosed,
      isAutoHideChrome: effectiveAutoHideChrome,
      setIsAutoHideChrome,
      toggleAutoHideChrome,
      isTopBarVisible,
      setIsTopBarVisible,
      isBottomDockVisible,
      setIsBottomDockVisible,
      lockTopBar,
      lockBottomDock,
    }),
    [
      windows,
      activeWindowId,
      openInDock,
      closeWindow,
      minimizeWindow,
      maximizeWindow,
      restoreWindow,
      focusWindow,
      minimizeAll,
      restoreAll,
      closeAll,
      tileWindows,
      updateWindowRoute,
      updateWindowPosition,
      isDraggingOrResizing,
      setDraggingOrResizing,
      isDockCollapsed,
      effectiveDockSupported,
      lastClosedWindow,
      reopenLastClosed,
      effectiveAutoHideChrome,
      setIsAutoHideChrome,
      toggleAutoHideChrome,
      isTopBarVisible,
      setIsTopBarVisible,
      isBottomDockVisible,
      setIsBottomDockVisible,
      lockTopBar,
      lockBottomDock,
    ]
  );

  return (
    <AdminWorkspaceDockContext.Provider value={value}>
      {children}
    </AdminWorkspaceDockContext.Provider>
  );
}

export function useAdminWorkspaceDock() {
  const context = useContext(AdminWorkspaceDockContext);
  if (!context) {
    return {
      windows: [],
      activeWindowId: null,
      openInDock: () => undefined,
      closeWindow: () => undefined,
      minimizeWindow: () => undefined,
      maximizeWindow: () => undefined,
      restoreWindow: () => undefined,
      focusWindow: () => undefined,
      minimizeAll: () => undefined,
      restoreAll: () => undefined,
      closeAll: () => undefined,
      tileWindows: () => undefined,
      updateWindowRoute: () => undefined,
      updateWindowPosition: () => undefined,
      isDraggingOrResizing: false,
      setDraggingOrResizing: () => undefined,
      isDockCollapsed: false,
      setIsDockCollapsed: () => undefined,
      isDockSupported: false,
      lastClosedWindow: null,
      reopenLastClosed: () => undefined,
      isAutoHideChrome: false,
      setIsAutoHideChrome: () => undefined,
      toggleAutoHideChrome: () => undefined,
      isTopBarVisible: true,
      setIsTopBarVisible: () => undefined,
      isBottomDockVisible: true,
      setIsBottomDockVisible: () => undefined,
      lockTopBar: () => undefined,
      lockBottomDock: () => undefined,
    };
  }
  return context;
}
