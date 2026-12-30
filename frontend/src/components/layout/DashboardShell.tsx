// frontend/src/components/layout/DashboardShell.tsx
"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  Fragment,
  type CSSProperties,
  type ReactNode,
useId } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ArrowLeftRight,
  Award,
  BarChart3,
  BellRing,
  BookOpen,
  Bot,
  Boxes,
  Building2,
  Calendar,
  ChevronDown,
  ChevronRight,
  CircleDollarSign,
  CircleHelp,
  ClipboardList,
  Clock,
  Coins,
  CreditCard,
  Database,
  Download,
  Factory,
  FileCheck,
  FileText,
  FolderTree,
  GaugeCircle,
  Handshake,
  Home,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LayoutGrid,
  LifeBuoy,
  LogOut,
  Maximize2,
  Menu,
  MessageCircle,
  MessageSquare,
  Package,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PieChart,
  Pin,
  PinOff,
  Plus,
  Printer,
  Receipt,
  ReceiptText,
  RotateCcw,
  Scale,
  ScanBarcode,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Star,
  Store,
  Ticket,
  TrendingUp,
  Trophy,
  Truck,
  Upload,
  UserCircle2,
  UserCog,
  UserPlus,
  Users,
  Wallet,
  Warehouse,
  Wrench,
  X,
} from "lucide-react";

import ThemeToggle from "@/components/ui/ThemeToggle";
import NotificationBellDropdown from "@/components/layout/NotificationBellDropdown";
import PortalHeader from "@/components/layout/PortalHeader";
import PortalShell from "@/components/layout/PortalShell";
import AdminSidebarNav from "@/components/layout/AdminSidebarNav";
import PartnerMobileBottomNav from "@/components/layout/PartnerMobileBottomNav";
import CustomerMobileBottomNav from "@/components/layout/CustomerMobileBottomNav";
import RoleSidebar from "@/components/layout/RoleSidebar";
import SidebarHoverCard from "@/components/layout/SidebarHoverCard";
import SidebarLiveStatusWidget from "@/components/layout/SidebarLiveStatusWidget";
import BusinessSetupWorkflowBanner from "@/components/admin/business-setup/BusinessSetupWorkflowBanner";
import WorkflowProvider from "@/components/workflows/WorkflowProvider";
import { openEodReconciliationDrawer } from "@/components/admin/finance/EodReconciliationDrawer";
import { openWhatsAppDirectModal } from "@/components/whatsapp/whatsapp-direct-events";
import type { AdminMenubarQuickAction } from "@/components/layout/AdminWorkspaceMenubar";
import type { WorkflowId } from "@/config/workflows";
import { WorkspaceBrandMark } from "@/components/brand/WorkspaceBrandMark";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { getStoredSession } from "@/lib/auth/session";
import { useLogout } from "@/hooks/useLogout";
import { ROUTES } from "@/lib/routes";
import { brandConfig } from "@/config/brand";
import {
  getNavigationGroupsForRole,
  normalizeRole,
  type NavGroup,
  type NavIconKey,
  type NavigationRole,
} from "@/config/navigation";
import { useAuth } from "@/providers/AuthProvider";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listBranches } from "@/services/branch-control";
import { setActiveBranchId, useActiveBranchId } from "@/lib/branch-store";
import {
  bumpVisitCount,
  clearSearchHistory,
  pushRecent,
  pushSearchHistory,
  readFavorites,
  readRecents,
  readSearchHistory,
  readVisitCounts,
  subscribeWorkspacePrefs,
  toggleFavorite,
} from "@/lib/workspace-prefs";
import { cn } from "@/lib/utils";
import { subscribeRealtime } from "@/lib/realtime";
import { getAdminNavigationBadges, refreshAdminNavigationBadges } from "@/services/navigation-badges";
import { readNavLayout, readNavLayoutServer, subscribeNavLayout, applyNavLayoutToGroups } from "@/lib/navigation-prefs";
import NavigationCustomizerModal from "@/components/layout/NavigationCustomizerModal";

const CommandPalette = dynamic(
  () => import("@/components/workflows/CommandPalette"),
  { ssr: false }
);
const QuickActionLauncher = dynamic(
  () => import("@/components/workflows/QuickActionLauncher"),
  { ssr: false }
);
const WhatsAppDirectSenderModal = dynamic(
  () => import("@/components/whatsapp/WhatsAppDirectSenderModal"),
  { ssr: false }
);
const DynamicUpiQrModalHost = dynamic(
  () => import("@/components/payments/DynamicUpiQrModal").then((mod) => ({ default: mod.DynamicUpiQrModalHost })),
  { ssr: false }
);
const AdminHelpDrawer = dynamic(
  () => import("@/components/admin/help/AdminHelpDrawer"),
  { ssr: false }
);
const EodReconciliationDrawer = dynamic(
  () => import("@/components/admin/finance/EodReconciliationDrawer"),
  { ssr: false }
);
const AdminOfflineControlCenter = dynamic(
  () => import("@/components/admin/offline/AdminOfflineControlCenter"),
  { ssr: false }
);
const AdminWorkspaceDock = dynamic(
  () => import("@/components/layout/AdminWorkspaceDock"),
  { ssr: false }
);
import { useAdminWorkspaceDock } from "@/components/layout/AdminWorkspaceDockContext";
import { openAdminHelp } from "@/components/admin/help/AdminHelpDrawer";

const DashboardShellContext = createContext(false);

type DashboardShellProps = {
  children: ReactNode;
};

type ShellNavItem = {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
  badgeSource?: string;
  children?: ShellNavItem[];
};

type ShellNavGroup = {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  items: ShellNavItem[];
};

const ICON_MAP: Record<NavIconKey, React.ComponentType<{ className?: string }>> = {
  operations: GaugeCircle,
  crm: Handshake,
  billing: ReceiptText,
  inventory: Boxes,
  procurement: ShoppingCart,
  manufacturing: Factory,
  serviceDesk: LifeBuoy,
  accounting: Landmark,
  payroll: UserCog,
  branches: Building2,
  governance: ShieldCheck,
  reminders: BellRing,
  cashCounter: CircleDollarSign,
  dashboard: LayoutDashboard,
  analytics: BarChart3,
  home: Home,
  customers: Users,
  deliveries: Truck,
  leads: Search,
  products: Boxes,
  subscriptions: ClipboardList,
  payments: CreditCard,
  emis: Receipt,
  collections: Wallet,
  batches: Package,
  partners: Users,
  finance: Landmark,
  reconciliation: ShieldCheck,
  commissions: Wallet,
  settledCommissions: CreditCard,
  payoutBatches: ReceiptText,
  luckyIds: Ticket,
  luckyDraws: Trophy,
  reports: BarChart3,
  settings: Settings,
  auditLogs: ShieldCheck,
  profile: UserCircle2,
  support: LifeBuoy,
  collectPayment: CircleDollarSign,
  sparkles: Sparkles,
  bot: Bot,
  calendar: Calendar,
  clock: Clock,
  fileText: FileText,
  fileCheck: FileCheck,
  folderTree: FolderTree,
  barcode: ScanBarcode,
  wrench: Wrench,
  warehouse: Warehouse,
  arrowLeftRight: ArrowLeftRight,
  rotateCcw: RotateCcw,
  scale: Scale,
  bookOpen: BookOpen,
  shieldAlert: ShieldAlert,
  keyRound: KeyRound,
  database: Database,
  trendingUp: TrendingUp,
  pieChart: PieChart,
  messageSquare: MessageSquare,
  userPlus: UserPlus,
  store: Store,
  award: Award,
  coins: Coins,
  printer: Printer,
  sliders: SlidersHorizontal,
  upload: Upload,
  download: Download,
};

const SIDEBAR_COLLAPSED_LEGACY_KEY = "subidha:dashboard-sidebar-collapsed:v1";
const SIDEBAR_GROUPS_KEY = "subidha:dashboard-sidebar-groups:v1";
/** Browser-local layout preference only (max width of dashboard content stage). Not financial data. */
const WORKSPACE_WIDTH_PRESET_KEY = "subidha:workspace-width-preset:v1";
/** Browser-local content width caps (100% zoom friendly; still bounded by viewport). */
const WORKSPACE_WIDTH_CSS_VALUES = ["1440px", "1480px", "1680px"] as const;
const DASHBOARD_SHELL_EVENT = "subidha:dashboard-shell";

function sidebarCollapsedKey(sessionId: number | null, role: NavigationRole) {
  if (!sessionId) return SIDEBAR_COLLAPSED_LEGACY_KEY;
  return `subidha:dashboard-sidebar-collapsed:v2:${sessionId}:${role}`;
}

function readBooleanSetting(key: string, fallback: boolean) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "true";
  } catch {
    return fallback;
  }
}

function subscribeDashboardShell(callback: () => void) {
  if (typeof window === "undefined") return () => undefined;

  window.addEventListener("storage", callback);
  window.addEventListener("subidha:session", callback);
  window.addEventListener(DASHBOARD_SHELL_EVENT, callback);

  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener("subidha:session", callback);
    window.removeEventListener(DASHBOARD_SHELL_EVENT, callback);
  };
}

function notifyDashboardShellChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(DASHBOARD_SHELL_EVENT));
}

function readSessionSnapshot() {
  return JSON.stringify(getStoredSession());
}

function parseSessionSnapshot(snapshot: string): ReturnType<typeof getStoredSession> {
  try {
    return JSON.parse(snapshot) as ReturnType<typeof getStoredSession>;
  } catch {
    return null;
  }
}

function readExpandedGroups(): Record<string, boolean> {
  return {};
}

function subscribeWindowFrame() {
  return () => undefined;
}

function getIsFrame() {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function getIsFrameServer() {
  return false;
}

function readWorkspaceWidthPresetSnapshot(): string {
  if (typeof window === "undefined") return "2";
  try {
    const raw = window.localStorage.getItem(WORKSPACE_WIDTH_PRESET_KEY);
    if (raw === null) return "2";
    const n = Number.parseInt(raw, 10);
    if (n === 0 || n === 1 || n === 2) return String(n);
    return "2";
  } catch {
    return "2";
  }
}

function clampWorkspaceWidthPreset(value: number): 0 | 1 | 2 {
  if (value === 0 || value === 1 || value === 2) return value;
  return 2;
}

function segmentToLabel(segment: string) {
  return segment.replace(/-/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function buildPageTitle(pathname: string) {
  if (pathname === "/admin/counters") return "Counter & Cash Desk Master";
  if (pathname === "/admin/inventory/stock-needs") return "Stock needs";
  const cleaned = pathname.replace(/^\/+|\/+$/g, "");
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length === 0) return "Dashboard";
  const last = segments[segments.length - 1];
  if (/^\d+$/.test(last)) {
    const prev = segments[segments.length - 2] ?? "Details";
    return `${segmentToLabel(prev)} Details`;
  }
  return segmentToLabel(last);
}

function buildBreadcrumb(pathname: string): { label: string }[] {
  const cleaned = pathname.replace(/^\/+|\/+$/g, "");
  const segments = cleaned.split("/").filter(Boolean);
  // Remove role prefix (admin/customer/…), skip pure numeric IDs
  const relative = segments.slice(1).filter((seg) => !/^\d+$/.test(seg));
  if (relative.length === 0) return [];
  return relative.slice(0, 3).map((seg) => ({ label: segmentToLabel(seg) }));
}

function hrefPathname(href: string) {
  return href.split("?")[0] || href;
}

function isActivePath(pathname: string, currentUrl: string, href: string) {
  const cleanHref = hrefPathname(href);
  if (href.includes("?")) {
    if (currentUrl === href || currentUrl.startsWith(`${href}&`)) return true;
  } else if (cleanHref === pathname) {
    return true;
  }
  if (
    cleanHref === ROUTES.admin.dashboard ||
    cleanHref === ROUTES.partner.dashboard ||
    cleanHref === ROUTES.customer.dashboard ||
    cleanHref === ROUTES.cashier.dashboard ||
    cleanHref === ROUTES.vendor.dashboard
  ) {
    return false;
  }
  return pathname.startsWith(`${cleanHref}/`);
}

function getRoleBasePath(role: NavigationRole) {
  switch (role) {
    case "ADMIN":
      return ROUTES.admin.root;
    case "PARTNER":
      return ROUTES.partner.root;
    case "CUSTOMER":
      return ROUTES.customer.root;
    case "CASHIER":
      return ROUTES.cashier.root;
    case "VENDOR":
      return ROUTES.vendor.root;
    default:
      return ROUTES.public.home;
  }
}

function mapNavGroups(groups: NavGroup[]): ShellNavGroup[] {
  const mapItem = (item: NavGroup["items"][number]): ShellNavItem => ({
    label: item.label,
    href: item.href,
    icon: ICON_MAP[item.icon],
    disabled: Boolean(item.disabled),
    badgeSource: item.badgeSource,
    children: item.children
      ?.filter((child) => !child.hidden && typeof child.href === "string" && child.href.trim().length > 0)
      .map(mapItem),
  });

  return groups
    .map((group) => ({
      title: group.title,
      icon: ICON_MAP[group.icon ?? group.items[0]?.icon ?? "dashboard"],
      items: group.items
        .filter((item) => !item.hidden && typeof item.href === "string" && item.href.trim().length > 0)
        .map(mapItem),
    }))
    .filter((group) => group.items.length > 0);
}

function flattenShellItems(items: ShellNavItem[]): ShellNavItem[] {
  return items.flatMap((item) => [item, ...(item.children ? flattenShellItems(item.children) : [])]);
}

function filterShellItems(items: ShellNavItem[], query: string): ShellNavItem[] {
  const matches: ShellNavItem[] = [];
  for (const item of items) {
    const selfMatch = item.label.toLowerCase().includes(query) || item.href.toLowerCase().includes(query);
    const children = item.children ? filterShellItems(item.children, query) : undefined;
    if (selfMatch || (children && children.length > 0)) {
      matches.push({ ...item, children });
    }
  }
  return matches;
}

function formatRoleLabel(role: NavigationRole) {
  if (role === "ADMIN") return "Admin";
  if (role === "PARTNER") return "Partner";
  if (role === "CUSTOMER") return "Customer";
  if (role === "CASHIER") return "Cashier";
  if (role === "VENDOR") return "Vendor";
  return "Workspace";
}

function getProfileHref(role: NavigationRole) {
  switch (role) {
    case "CUSTOMER":
      return ROUTES.customer.profile;
    case "ADMIN":
      return ROUTES.admin.settings;
    case "VENDOR":
      return ROUTES.vendor.profile;
    default:
      return getRoleBasePath(role);
  }
}

function getSettingsHref(role: NavigationRole) {
  switch (role) {
    case "ADMIN":
      return ROUTES.admin.settings;
    case "CUSTOMER":
      return ROUTES.customer.profile;
    default:
      return getRoleBasePath(role);
  }
}

function countsForGroup(groupTitle: string, badges: Record<string, number>): Array<{ label: string; value: number }> {
  const byGroup: Record<string, Array<{ label: string; key: string }>> = {
    "Command Center": [
      { label: "Outstanding", key: "admin.badges.outstanding_count" },
      { label: "Overdue", key: "admin.badges.overdue_count" },
    ],
    "Accounting & Reconciliation": [
      { label: "Overdue", key: "admin.badges.overdue_count" },
      { label: "Unreconciled", key: "admin.badges.unreconciled_count" },
    ],
    "Delivery & Service": [
      { label: "Returns", key: "admin.badges.pending_return_count" },
      { label: "Refunds", key: "admin.badges.pending_refund_count" },
    ],
    "Sales & Contracts": [
      { label: "Delivery", key: "admin.badges.pending_delivery_count" },
    ],
    "SFEMI Control": [
      { label: "Pending Draw", key: "admin.badges.pending_draw_count" },
    ],
    "Inventory & Stock": [
      { label: "Low Stock", key: "admin.badges.low_stock_count" },
      { label: "Inspection", key: "admin.badges.inspection_stock_count" },
    ],
    "CRM & Requests": [{ label: "Support", key: "admin.badges.open_support_ticket_count" }],
  };
  return (byGroup[groupTitle] ?? [])
    .map((row) => ({ label: row.label, value: Number(badges[row.key] ?? 0) }))
    .filter((row) => row.value > 0);
}

function RailTooltip({ label }: { label: string }) {
  return (
    <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 hidden -translate-y-1/2 rounded-md border border-[var(--sidebar-rail-border)] bg-[color-mix(in_oklab,var(--sidebar-surface)_92%,black_8%)] px-2 py-1 text-xs font-medium text-white shadow-lg group-hover:block group-focus-within:block">
      {label}
    </span>
  );
}

function UserDropdown({
  displayName,
  role,
  onLogout,
  isLoggingOut,
  compact = false,
}: {
  displayName: string;
  role: NavigationRole;
  onLogout: () => void;
  isLoggingOut: boolean;
  compact?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const profileHref = getProfileHref(role);
  const settingsHref = getSettingsHref(role);
  const roleLabel = formatRoleLabel(role);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className="relative shrink-0" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={cn(
          "inline-flex items-center border border-[var(--topbar-border)] bg-[linear-gradient(180deg,color-mix(in_oklab,var(--topbar-control)_96%,white_4%),color-mix(in_oklab,var(--topbar-control)_84%,var(--surface-muted)_16%))] shadow-[inset_0_1px_0_rgba(255,255,255,0.82),0_14px_34px_-30px_rgba(15,23,42,0.5)] transition hover:border-border hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/35 cursor-pointer",
          compact ? "h-8 gap-1.5 rounded-lg px-2" : "h-11 gap-2 rounded-xl px-2.5 pr-3"
        )}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-label={`Open account menu for ${displayName}, ${roleLabel}`}
        title={`${displayName} (${roleLabel})`}
      >
        <WorkspaceBrandMark size={compact ? 22 : 32} variant="onLight" />
        {compact ? (
          <span className="hidden min-w-0 items-center gap-1 sm:inline-flex">
            <span className="max-w-[5.5rem] truncate text-xs font-semibold text-foreground">
              {displayName}
            </span>
            <span className="hidden rounded bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground 2xl:inline">
              {roleLabel}
            </span>
          </span>
        ) : (
          <span className="hidden min-w-0 text-left sm:block">
            <span className="block max-w-[min(12rem,28vw)] truncate text-sm font-semibold text-foreground">{displayName}</span>
            <span className="block text-xs text-muted-foreground">{roleLabel}</span>
          </span>
        )}
        <ChevronDown className={cn("shrink-0 text-muted-foreground", compact ? "h-3.5 w-3.5" : "h-4 w-4")} aria-hidden />
      </button>

      {isOpen ? (
        <div
          className="surface-glass absolute right-0 z-50 mt-2 w-56 animate-in fade-in-0 zoom-in-95 rounded-xl p-2 duration-100"
          role="menu"
          aria-label="Account menu"
        >
          <div className="flex items-center gap-3 border-b border-border px-3 py-2">
            <WorkspaceBrandMark size={36} variant="onLight" className="rounded-xl" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-foreground">{displayName}</div>
              <div className="text-xs text-muted-foreground">{formatRoleLabel(role)}</div>
            </div>
          </div>
          <Link
            href={profileHref}
            className="mt-1 flex items-center gap-2 rounded-xl px-3 py-2 text-sm text-foreground transition hover:bg-muted/50"
            onClick={() => setIsOpen(false)}
          >
            <UserCircle2 className="h-4 w-4" />
            Profile
          </Link>
          <Link
            href={settingsHref}
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm text-foreground transition hover:bg-muted/50"
            onClick={() => setIsOpen(false)}
          >
            <Settings className="h-4 w-4" />
            Settings
          </Link>
          <button
            type="button"
            onClick={() => {
              setIsOpen(false);
              onLogout();
            }}
            disabled={isLoggingOut}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-red-700 transition hover:bg-red-50 disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" />
            {isLoggingOut ? "Logging out..." : "Logout"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

type TopbarQuickAction = {
  key: string;
  label: string;
  title: string;
  href: unknown;
  workflowId?: WorkflowId;
};

function isConcreteLinkHref(href: unknown): href is string {
  return typeof href === "string" && href.trim().length > 0;
}

function warnInvalidTopbarAction(action: TopbarQuickAction) {
  if (process.env.NODE_ENV === "production") return;
  console.warn("[Topbar] Skipping quick action with invalid href", {
    key: action.key,
    label: action.label,
    href: action.href,
  });
}

function hasValidTopbarHref(action: TopbarQuickAction): action is TopbarQuickAction & { href: string } {
  const valid = isConcreteLinkHref(action.href);
  if (!valid) warnInvalidTopbarAction(action);
  return valid;
}

function SidebarContent({
  role,
  pathname,
  displayName,
  sessionId,
  onLogout,
  isLoggingOut,
  collapsed,
  onToggleCollapse,
  onClose,
  onOpenCommandPalette,
  workspaceWidthPreset,
  onWorkspaceWidthPresetChange,
}: {
  role: NavigationRole;
  pathname: string;
  displayName: string;
  sessionId: number | null;
  onLogout: () => void;
  isLoggingOut: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onClose?: () => void;
  onOpenCommandPalette?: () => void;
  workspaceWidthPreset: 0 | 1 | 2;
  onWorkspaceWidthPresetChange: (preset: 0 | 1 | 2) => void;
}) {
  const isMobile = typeof onClose === "function";
  const searchParams = useSearchParams();
  const moduleSearchId = useId();
  const [isNavCustomizerOpen, setIsNavCustomizerOpen] = useState(false);
  const customNavLayout = useSyncExternalStore(subscribeNavLayout, readNavLayout, readNavLayoutServer);
  const navGroups = useMemo(() => {
    const canonical = getNavigationGroupsForRole(role);
    if (role === "ADMIN") {
      return mapNavGroups(applyNavLayoutToGroups(canonical, customNavLayout));
    }
    return mapNavGroups(canonical);
  }, [role, customNavLayout]);
  const currentUrl = useMemo(() => {
    const query = searchParams.toString();
    return query ? `${pathname}?${query}` : pathname;
  }, [pathname, searchParams]);
  const activeHref = useMemo(() => {
    const matches = navGroups
      .flatMap((group) => flattenShellItems(group.items))
      .filter((item) => isActivePath(pathname, currentUrl, item.href))
      .sort((left, right) => right.href.length - left.href.length);
    return matches[0]?.href ?? null;
  }, [currentUrl, navGroups, pathname]);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => readExpandedGroups());
  const [roleFlyout, setRoleFlyout] = useState<{ title: string; rect: DOMRect; pinned: boolean } | null>(null);
  const roleCloseTimerRef = useRef<number | null>(null);
  const clearRoleFlyoutTimer = useCallback(() => {
    if (roleCloseTimerRef.current !== null) {
      window.clearTimeout(roleCloseTimerRef.current);
      roleCloseTimerRef.current = null;
    }
  }, []);
  const scheduleRoleFlyoutClose = useCallback(() => {
    clearRoleFlyoutTimer();
    roleCloseTimerRef.current = window.setTimeout(() => {
      setRoleFlyout((current) => (current?.pinned ? current : null));
    }, 160);
  }, [clearRoleFlyoutTimer]);
  const closeRoleFlyoutNow = useCallback(() => {
    clearRoleFlyoutTimer();
    setRoleFlyout(null);
  }, [clearRoleFlyoutTimer]);
  useEffect(() => () => clearRoleFlyoutTimer(), [clearRoleFlyoutTimer]);
  useEffect(() => {
    if (!roleFlyout || !collapsed || isMobile) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("[data-sidebar-flyout='true']")) return;
      if (target.closest("[data-sidebar-rail-trigger='true']")) return;
      closeRoleFlyoutNow();
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [roleFlyout, collapsed, isMobile, closeRoleFlyoutNow]);
  const [navQuery, setNavQuery] = useState("");
  const normalizedNavQuery = navQuery.trim().toLowerCase();
  const [favorites, setFavorites] = useState<string[]>(() => (sessionId ? readFavorites(sessionId, role) : []));
  const [prefsTick, setPrefsTick] = useState(0);
  const [queueBadges, setQueueBadges] = useState<Record<string, number>>({});
  useEffect(() => {
    return subscribeWorkspacePrefs(() => {
      setPrefsTick((tick) => tick + 1);
      if (sessionId) {
        setFavorites(readFavorites(sessionId, role));
      }
    });
  }, [role, sessionId]);
  const allFlattenedNavItems = useMemo(
    () => navGroups.flatMap((group) => flattenShellItems(group.items)),
    [navGroups]
  );
  const favoriteLinks = useMemo(() => {
    if (favorites.length === 0) return [];
    return favorites
      .map((href) => allFlattenedNavItems.find((item) => item.href === href))
      .filter((item): item is ShellNavItem => Boolean(item))
      .slice(0, 6);
  }, [favorites, allFlattenedNavItems]);
  const recentLinks = useMemo(() => {
    if (!sessionId) return [];
    void prefsTick;
    const recentHrefs = readRecents(sessionId, role).slice(0, 8);
    return recentHrefs
      .map((href) => {
        const match = allFlattenedNavItems.find((item) => item.href === href);
        return match ? { href, label: match.label } : null;
      })
      .filter((item): item is { href: string; label: string } => Boolean(item))
      .slice(0, 5);
  }, [allFlattenedNavItems, prefsTick, role, sessionId]);
  const frequentLinks = useMemo(() => {
    if (!sessionId) return [];
    void prefsTick;
    const counts = readVisitCounts(sessionId, role);
    return Object.entries(counts)
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .map(([href, count]) => {
        const match = allFlattenedNavItems.find((item) => item.href === href);
        return match ? { href, label: match.label, count } : null;
      })
      .filter((item): item is { href: string; label: string; count: number } => Boolean(item))
      .slice(0, 5);
  }, [allFlattenedNavItems, prefsTick, role, sessionId]);
  const searchHistory = useMemo(() => {
    if (!sessionId) return [];
    void prefsTick;
    return readSearchHistory(sessionId, role).slice(0, 6);
  }, [prefsTick, role, sessionId]);

  const visibleGroups = useMemo(() => {
    if (!normalizedNavQuery) return navGroups;

    return navGroups
      .map((group) => {
        const groupMatch = group.title.toLowerCase().includes(normalizedNavQuery);
        if (groupMatch) return group;
        return {
          ...group,
          items: filterShellItems(group.items, normalizedNavQuery),
        };
      })
      .filter((group) => group.items.length > 0);
  }, [navGroups, normalizedNavQuery]);

  useEffect(() => {
    if (role !== "ADMIN") return;

    const fetchBadges = () => {
      refreshAdminNavigationBadges()
        .then((payload) => {
          if (payload && typeof payload === "object") {
            setQueueBadges(
              Object.entries(payload).reduce<Record<string, number>>((acc, [key, value]) => {
                const numVal = Number(value || 0);
                acc[key] = numVal;
                acc[`admin.badges.${key}`] = numVal;
                return acc;
              }, {})
            );
          }
        })
        .catch(() => {});
    };

    fetchBadges();
    window.addEventListener("subidha:badges-refresh", fetchBadges);

    const unsubscribe = subscribeRealtime({
      onBadges: (payload) => {
        setQueueBadges(
          Object.entries(payload).reduce<Record<string, number>>((acc, [key, value]) => {
            const numVal = Number(value || 0);
            acc[key] = numVal;
            acc[`admin.badges.${key}`] = numVal;
            return acc;
          }, {})
        );
      },
    });

    return () => {
      unsubscribe();
      window.removeEventListener("subidha:badges-refresh", fetchBadges);
    };
  }, [role]);

  useEffect(() => {
    // Sidebar groups are no longer persisted to allow accordion behavior to reset on fresh load.
  }, []);

  const toggleGroup = useCallback(
    (title: string, defaultOpen: boolean) => {
      if (collapsed && !isMobile) {
        return;
      }
      setExpandedGroups((current) => {
        const isOpening = !(current[title] ?? defaultOpen);
        if (isOpening) {
          return { [title]: true };
        }
        return { [title]: false };
      });
    },
    [collapsed, isMobile]
  );

  const toggleNestedItem = useCallback((key: string, defaultOpen: boolean) => {
    setExpandedGroups((current) => ({
      ...current,
      [key]: !(current[key] ?? defaultOpen),
    }));
  }, []);

  const renderBadge = useCallback(
    (item: ShellNavItem) =>
      item.badgeSource && (queueBadges[item.badgeSource] ?? 0) > 0 ? (
        <span className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white">
          {queueBadges[item.badgeSource]}
        </span>
      ) : null,
    [queueBadges]
  );

  function renderExpandedItem(groupTitle: string, item: ShellNavItem, depth = 0): ReactNode {
      const active = item.href === activeHref;
      const descendants = item.children ? flattenShellItems(item.children) : [];
      const childActive = descendants.some((child) => child.href === activeHref);
      const hasChildren = Boolean(item.children?.length);
      const itemKey = `${groupTitle}:${item.href}:${item.label}`;
      const defaultOpen = childActive || normalizedNavQuery.length > 0;
      const itemOpen = hasChildren && (childActive || (expandedGroups[itemKey] ?? defaultOpen));
      const Icon = item.icon;
      const rowHighlight = !item.disabled && (active || childActive);
      const rowBase = cn(
        "group/item flex min-h-10 items-center gap-1 rounded-lg pr-1 text-sm transition-colors outline-none",
        depth > 0 ? "ml-1" : "",
        item.disabled
          ? "cursor-not-allowed text-[var(--sidebar-item-muted)] opacity-60"
          : rowHighlight
            ? "bg-[color-mix(in_oklab,var(--sidebar-primary)_22%,transparent)] text-[var(--sidebar-foreground)]"
            : "text-[var(--sidebar-item-muted)] hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)]"
      );

      const rowContent = (
        <>
          <span
            className={cn(
              "h-5 w-0.5 shrink-0 rounded-full transition-colors",
              active ? "bg-[var(--sidebar-primary)]" : "bg-transparent"
            )}
            aria-hidden
          />
          <Icon
            className={cn(
              "h-4 w-4 shrink-0",
              active || childActive ? "text-[var(--sidebar-primary)]" : "opacity-90"
            )}
          />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{item.label}</span>
          {renderBadge(item)}
        </>
      );

      const row = item.disabled ? (
        <div className={cn(rowBase, "px-2")} aria-disabled="true" title="Not available yet">
          {rowContent}
        </div>
      ) : (
        <div className={rowBase} title={collapsed ? item.label : undefined}>
          <Link
            href={item.href}
            onClick={isMobile ? onClose : undefined}
            className={cn(
              "flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
            )}
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
          >
            {rowContent}
          </Link>
          {hasChildren ? (
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                toggleNestedItem(itemKey, defaultOpen);
              }}
              className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] transition-colors hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 md:min-h-8 md:min-w-8"
              aria-label={itemOpen ? `Collapse ${item.label}` : `Expand ${item.label}`}
            >
              {itemOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </button>
          ) : sessionId && !collapsed ? (
            <button
              type="button"
              className={cn(
                "inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] opacity-0 transition-colors hover:bg-card/[0.06] hover:text-[var(--sidebar-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 group-hover/item:opacity-100 md:min-h-8 md:min-w-8",
                favorites.includes(item.href) ? "opacity-100 text-[var(--sidebar-primary)]" : ""
              )}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const next = toggleFavorite(sessionId, role, item.href);
                setFavorites(next);
              }}
              aria-label={favorites.includes(item.href) ? "Remove favorite" : "Add favorite"}
              title={favorites.includes(item.href) ? "Favorited" : "Favorite"}
            >
              <Star className={cn("h-4 w-4", favorites.includes(item.href) ? "fill-[var(--sidebar-primary)] text-[var(--sidebar-primary)]" : "")} />
            </button>
          ) : null}
        </div>
      );

      return (
        <div key={itemKey} className="space-y-0.5">
          {row}
          {itemOpen ? (
            <div className="space-y-0.5 border-l border-white/[0.08] pl-2 ml-2">
              {item.children!.map((child) => renderExpandedItem(groupTitle, child, depth + 1))}
            </div>
          ) : null}
        </div>
      );
  }

  if (role === "ADMIN") {
    const adminFooter = collapsed && !isMobile ? (
      <div className="flex flex-col items-center gap-1.5">
        <SidebarLiveStatusWidget isMobile={isMobile} collapsed={true} />
        <Link
          href={getProfileHref(role)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
          title={`Profile — ${displayName} (${formatRoleLabel(role)})`}
          aria-label={`Profile — ${displayName}`}
        >
          <WorkspaceBrandMark size={26} variant="onSidebar" />
        </Link>
        <Link
          href={getSettingsHref(role)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
          title="Settings"
          aria-label="Settings"
        >
          <Settings className="h-4 w-4" />
        </Link>
        <button
          type="button"
          onClick={onLogout}
          disabled={isLoggingOut}
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-red-200/95 transition hover:bg-red-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/35 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          title="Logout"
          aria-label="Logout"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    ) : (
      <div className="space-y-2">
        <div className="flex items-center gap-2.5">
          <WorkspaceBrandMark size={30} variant="onSidebar" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] font-semibold leading-tight text-[var(--sidebar-foreground)]">
              {displayName}
            </div>
            <div className="truncate text-[10.5px] text-[var(--sidebar-section-label)]">
              {formatRoleLabel(role)}
            </div>
          </div>
          <Link
            href={getSettingsHref(role)}
            onClick={isMobile ? onClose : undefined}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.1] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
            title="Settings"
            aria-label="Settings"
          >
            <Settings className="h-3.5 w-3.5" />
          </Link>
        </div>

        <SidebarLiveStatusWidget isMobile={isMobile} collapsed={false} />

        {isMobile ? <GlobalBranchSelector mobile /> : null}

        <div className="flex gap-1.5">
          <Link
            href={getProfileHref(role)}
            onClick={isMobile ? onClose : undefined}
            className="inline-flex h-8 flex-1 items-center justify-center rounded-xl bg-white/[0.05] text-[12px] font-semibold text-[var(--sidebar-foreground)] transition hover:bg-white/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
          >
            Profile
          </Link>
          <button
            type="button"
            onClick={onLogout}
            disabled={isLoggingOut}
            className="inline-flex h-8 flex-1 items-center justify-center rounded-xl bg-white/[0.05] text-[12px] font-semibold text-red-200/95 transition hover:bg-red-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/35 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {isLoggingOut ? "..." : "Logout"}
          </button>
        </div>
      </div>
    );

    return (
      <>
        <AdminSidebarNav
          groups={visibleGroups}
          activeHref={activeHref}
          brandName={brandConfig.companyName}
          roleLabel={formatRoleLabel(role)}
          isMobile={isMobile}
          collapsed={collapsed}
          navQuery={navQuery}
          onNavQueryChange={setNavQuery}
          expandedGroups={expandedGroups}
          onToggleGroup={toggleGroup}
          favorites={favorites}
          onToggleFavorite={(href) => {
            if (!sessionId) return;
            setFavorites(toggleFavorite(sessionId, role, href));
          }}
          canFavorite={Boolean(sessionId)}
          badges={queueBadges}
          favoriteLinks={favoriteLinks}
          recentLinks={recentLinks}
          frequentLinks={frequentLinks}
          searchHistory={searchHistory}
          onRecordSearch={(query) => {
            if (!sessionId) return;
            pushSearchHistory(sessionId, role, query);
          }}
          onClearSearchHistory={() => {
            if (!sessionId) return;
            clearSearchHistory(sessionId, role);
          }}
          countsForGroup={(groupTitle) => countsForGroup(groupTitle, queueBadges)}
          brandSlot={<WorkspaceBrandMark size={30} variant="onSidebar" />}
          footerSlot={adminFooter}
          onToggleCollapse={onToggleCollapse}
          onClose={onClose}
          onOpenCustomizer={() => setIsNavCustomizerOpen(true)}
          onOpenCommandPalette={onOpenCommandPalette}
        />
        <NavigationCustomizerModal
          isOpen={isNavCustomizerOpen}
          onClose={() => setIsNavCustomizerOpen(false)}
        />
      </>
    );
  }

  const activeRoleFlyoutGroup =
    collapsed && !isMobile && roleFlyout
      ? visibleGroups.find((g) => g.title === roleFlyout.title) ?? null
      : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="sticky top-0 z-20 shrink-0 border-b border-white/[0.06] bg-[color-mix(in_oklab,var(--sidebar-surface)_96%,black_4%)]">
        {collapsed && !isMobile ? (
          <div className="flex flex-col items-center gap-2 px-2 py-2.5">
            <WorkspaceBrandMark size={30} variant="onSidebar" />
            <span className="sr-only">
              {brandConfig.companyName}. {formatRoleLabel(role)} workspace.
            </span>
            <button
              type="button"
              onClick={() => {
                closeRoleFlyoutNow();
                onToggleCollapse();
              }}
              className="inline-flex h-8 w-10 items-center justify-center rounded-xl bg-white/[0.05] text-[var(--sidebar-item-muted)] ring-1 ring-inset ring-white/[0.08] transition hover:bg-white/[0.11] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 cursor-pointer"
              data-testid="sidebar-expand-button"
              aria-label="Expand sidebar"
              title="Expand sidebar (Ctrl+B)"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex h-[3.25rem] items-center gap-2.5 px-3 sm:px-3.5">
            <WorkspaceBrandMark size={30} variant="onSidebar" />
            <div
              className="min-w-0 flex-1"
              title={`${brandConfig.systemProductName} — operational shell (internal)`}
            >
              <div className="truncate text-[13px] font-semibold leading-tight tracking-tight text-[var(--sidebar-foreground)]">
                {brandConfig.companyName}
              </div>
              <div className="truncate text-[11px] font-medium text-[var(--sidebar-section-label)]">
                {formatRoleLabel(role)} workspace
              </div>
            </div>

            {!isMobile ? (
              <button
                type="button"
                onClick={() => {
                  closeRoleFlyoutNow();
                  onToggleCollapse();
                }}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 cursor-pointer"
                data-testid="sidebar-collapse-button"
                aria-label="Collapse sidebar"
                title="Collapse sidebar (Ctrl+B)"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="ml-auto inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] transition-colors hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
                aria-label="Close sidebar"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>

      {!collapsed ? (
        <div className="shrink-0 space-y-2.5 border-b border-white/[0.06] px-3 py-2.5 sm:px-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex max-w-[min(100%,14rem)] items-center truncate rounded-full bg-card/[0.06] px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-[var(--sidebar-section-label)]">
              {formatRoleLabel(role)}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-emerald-200/95">
              <span className="size-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_0_2px_rgba(16,185,129,0.25)]" aria-hidden />
              Live
            </span>
          </div>

          {favoriteLinks.length > 0 ? (
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-[0.1em] text-[var(--sidebar-section-label)]">
                Favorites
              </div>
              <div className="space-y-0.5">
                {favoriteLinks.map((item) => (
                  <div key={`fav-${item.href}`} className="group/fav flex min-h-10 items-center gap-1 rounded-lg pr-1 hover:bg-card/[0.04]">
                    <Link
                      href={item.href}
                      onClick={isMobile ? onClose : undefined}
                      className="min-w-0 flex-1 truncate rounded-md px-2 py-2 text-[13px] font-medium text-[var(--sidebar-item-muted)] transition-colors hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
                      aria-label={item.label}
                    >
                      {item.label}
                    </Link>
                    {sessionId ? (
                      <button
                        type="button"
                        className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] opacity-0 transition-colors hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] group-hover/fav:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 md:min-h-8 md:min-w-8"
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          const next = toggleFavorite(sessionId, role, item.href);
                          setFavorites(next);
                        }}
                        aria-label="Remove favorite"
                        title="Remove favorite"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div>
            <label
              htmlFor={moduleSearchId}
              className="mb-1 block text-xs font-semibold uppercase tracking-[0.1em] text-[var(--sidebar-section-label)]"
            >
              Modules
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sidebar-item-muted)] opacity-80" />
              <input
                id={moduleSearchId}
                name="sidebar-module-search"
                type="search"
                value={navQuery}
                onChange={(event) => setNavQuery(event.target.value)}
                placeholder="Search modules"
                className="h-9 w-full rounded-xl border border-white/[0.1] !bg-white/[0.06] pl-9 pr-2.5 text-sm !text-[var(--sidebar-foreground)] !shadow-none placeholder:!text-[var(--sidebar-item-muted)]/75 focus:outline-none focus:border-[var(--sidebar-ring)]/60 focus:!bg-white/[0.09] focus:ring-2 focus:ring-[var(--sidebar-ring)]/35"
              />
            </div>
          </div>

          {!isMobile ? (
          <div
            className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-white/[0.06] pt-2.5"
            title="Layout preference for this browser only (not stored on the server)."
          >
            <span className="text-xs font-semibold uppercase tracking-[0.1em] text-[var(--sidebar-section-label)]">
              View
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
              <ToggleGroup
                type="single"
                value={String(workspaceWidthPreset)}
                data-testid="workspace-width-slider"
                aria-label="Workspace content width preset"
                onValueChange={(value: string) => {
                  if (value !== "0" && value !== "1" && value !== "2") return;
                  onWorkspaceWidthPresetChange(clampWorkspaceWidthPreset(Number.parseInt(value, 10)));
                }}
                className="flex gap-0.5 rounded-md border-0 bg-transparent p-0 shadow-none"
              >
                <ToggleGroupItem
                  value="0"
                  aria-label={`Compact: max content width ${WORKSPACE_WIDTH_CSS_VALUES[0]}`}
                  title={`Compact (${WORKSPACE_WIDTH_CSS_VALUES[0]} cap for components that respect workspace width)`}
                  className="h-8 w-8 rounded-md border-0 bg-transparent p-0 text-[var(--sidebar-item-muted)] shadow-none hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] data-[state=on]:bg-[color-mix(in_oklab,var(--sidebar-primary)_28%,transparent)] data-[state=on]:text-[var(--sidebar-primary)]"
                >
                  <PanelLeft className="mx-auto h-3.5 w-3.5" />
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="1"
                  aria-label={`Balanced: max content width ${WORKSPACE_WIDTH_CSS_VALUES[1]}`}
                  title={`Balanced (${WORKSPACE_WIDTH_CSS_VALUES[1]})`}
                  className="h-8 w-8 rounded-md border-0 bg-transparent p-0 text-[var(--sidebar-item-muted)] shadow-none hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] data-[state=on]:bg-[color-mix(in_oklab,var(--sidebar-primary)_28%,transparent)] data-[state=on]:text-[var(--sidebar-primary)]"
                >
                  <LayoutGrid className="mx-auto h-3.5 w-3.5" />
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="2"
                  aria-label={`Spacious: max content width ${WORKSPACE_WIDTH_CSS_VALUES[2]}`}
                  title={`Spacious (${WORKSPACE_WIDTH_CSS_VALUES[2]})`}
                  className="h-8 w-8 rounded-md border-0 bg-transparent p-0 text-[var(--sidebar-item-muted)] shadow-none hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] data-[state=on]:bg-[color-mix(in_oklab,var(--sidebar-primary)_28%,transparent)] data-[state=on]:text-[var(--sidebar-primary)]"
                >
                  <Maximize2 className="mx-auto h-3.5 w-3.5" />
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>
          ) : null}
        </div>
      ) : null}

      <nav
        onScroll={() => {
          if (roleFlyout && !roleFlyout.pinned) {
            closeRoleFlyoutNow();
          }
        }}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-2",
          collapsed && !isMobile ? "px-2" : "px-2.5 sm:px-3"
        )}
        role="navigation"
        aria-label={`${formatRoleLabel(role)} sidebar navigation`}
      >
        <div className={cn(collapsed && !isMobile ? "space-y-1.5" : "space-y-3")}>
          {visibleGroups.length === 0 && !collapsed ? (
            <div className="rounded-lg bg-card/[0.03] px-3 py-2.5 text-xs text-[var(--sidebar-item-muted)]">
              No navigation matches for &quot;{navQuery.trim()}&quot;.
            </div>
          ) : null}
          {visibleGroups.map((group) => {
            const GroupIcon = group.icon;
            const groupActive = flattenShellItems(group.items).some((item) => item.href === activeHref);
            const defaultOpen = true;
            const groupOpen = !collapsed && (groupActive || (expandedGroups[group.title] ?? defaultOpen));
            const flyoutOpen = collapsed && !isMobile && roleFlyout?.title === group.title;

            return (
              <section
                key={group.title}
                className="group relative space-y-1"
              >
                {collapsed && !isMobile && groupActive ? (
                  <span
                    aria-hidden
                    className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--sidebar-primary)]"
                  />
                ) : null}
                <button
                  type="button"
                  data-sidebar-rail-trigger={collapsed && !isMobile ? "true" : undefined}
                  onMouseEnter={(event) => {
                    if (!collapsed || isMobile) return;
                    clearRoleFlyoutTimer();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setRoleFlyout((prev) => {
                      if (prev?.pinned && prev.title !== group.title) return prev;
                      if (prev?.title === group.title && prev.pinned) return prev;
                      return { title: group.title, rect, pinned: false };
                    });
                  }}
                  onMouseLeave={() => {
                    if (!collapsed || isMobile) return;
                    scheduleRoleFlyoutClose();
                  }}
                  onFocus={(event) => {
                    if (!collapsed || isMobile) return;
                    clearRoleFlyoutTimer();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setRoleFlyout({ title: group.title, rect, pinned: false });
                  }}
                  onClick={(event) => {
                    if (collapsed && !isMobile) {
                      clearRoleFlyoutTimer();
                      const rect = event.currentTarget.getBoundingClientRect();
                      setRoleFlyout((prev) =>
                        prev?.title === group.title && prev.pinned
                          ? null
                          : { title: group.title, rect, pinned: true }
                      );
                      return;
                    }
                    toggleGroup(group.title, defaultOpen);
                  }}
                  className={cn(
                    "flex w-full min-h-10 items-center gap-2 rounded-xl px-2 py-2 text-left text-xs font-semibold uppercase tracking-[0.1em] transition-all outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 cursor-pointer",
                    collapsed && !isMobile ? "mx-auto h-10 w-10 justify-center px-0" : "",
                    collapsed && !isMobile && (groupActive || flyoutOpen)
                      ? "bg-[linear-gradient(180deg,color-mix(in_oklab,var(--sidebar-primary)_24%,transparent),color-mix(in_oklab,var(--sidebar-primary)_12%,transparent))] text-[var(--sidebar-primary)] ring-1 ring-inset ring-[color-mix(in_oklab,var(--sidebar-primary)_42%,transparent)]"
                      : groupActive
                        ? "text-[var(--sidebar-foreground)]"
                        : "text-[var(--sidebar-section-label)] hover:bg-white/[0.06] hover:text-[var(--sidebar-foreground)]"
                  )}
                  aria-expanded={collapsed ? flyoutOpen : groupOpen}
                  aria-haspopup={collapsed ? "menu" : undefined}
                  title={collapsed ? group.title : undefined}
                >
                  <GroupIcon
                    className={cn(
                      "shrink-0 opacity-90",
                      collapsed && !isMobile ? "h-[1.15rem] w-[1.15rem]" : "h-4 w-4",
                      groupActive || flyoutOpen ? "text-[var(--sidebar-primary)]" : ""
                    )}
                  />
                  {!collapsed ? (
                    <>
                      <span className="min-w-0 flex-1 truncate normal-case tracking-normal text-[13px] font-semibold">
                        {group.title}
                      </span>
                      {groupOpen ? <ChevronDown className="h-4 w-4 shrink-0 opacity-70" /> : <ChevronRight className="h-4 w-4 shrink-0 opacity-70" />}
                    </>
                  ) : (
                    <span className="sr-only">{group.title}</span>
                  )}
                </button>

                {groupOpen ? (
                  <div className="space-y-0.5 border-l border-white/[0.08] pl-2 ml-1.5">
                    {group.items.map((item) => renderExpandedItem(group.title, item))}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      </nav>

      {collapsed && !isMobile && activeRoleFlyoutGroup && roleFlyout ? (
        <SidebarHoverCard
          title={activeRoleFlyoutGroup.title}
          icon={activeRoleFlyoutGroup.icon}
          anchorRect={roleFlyout.rect}
          items={activeRoleFlyoutGroup.items}
          activeHref={activeHref}
          badges={queueBadges}
          counts={countsForGroup(activeRoleFlyoutGroup.title, queueBadges)}
          favorites={favorites}
          onToggleFavorite={(href) => {
            if (!sessionId) return;
            setFavorites(toggleFavorite(sessionId, role, href));
          }}
          canFavorite={Boolean(sessionId)}
          recentRoutes={recentLinks}
          pinned={roleFlyout.pinned}
          onMouseEnter={clearRoleFlyoutTimer}
          onMouseLeave={scheduleRoleFlyoutClose}
          onClose={closeRoleFlyoutNow}
        />
      ) : null}

      <div className="sticky bottom-0 z-10 shrink-0 border-t border-white/[0.06] bg-[color-mix(in_oklab,var(--sidebar-surface)_97%,black_3%)] px-3 py-3 sm:px-3.5">
        {!collapsed ? (
          <>
            <div className="flex items-center gap-3">
              <WorkspaceBrandMark size={36} variant="onSidebar" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-[var(--sidebar-foreground)]">{displayName}</div>
                <div className="truncate text-[11px] text-[var(--sidebar-section-label)]">{formatRoleLabel(role)}</div>
              </div>
              <Link
                href={getSettingsHref(role)}
                onClick={isMobile ? onClose : undefined}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] transition-colors hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
                title="Settings"
                aria-label="Settings"
              >
                <Settings className="h-4 w-4" />
              </Link>
            </div>
            <div className="mt-3 flex gap-2">
              <Link
                href={getProfileHref(role)}
                onClick={isMobile ? onClose : undefined}
                className="inline-flex h-10 min-h-10 flex-1 items-center justify-center rounded-lg bg-card/[0.05] text-xs font-semibold text-[var(--sidebar-foreground)] transition-colors hover:bg-card/[0.09] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
              >
                Profile
              </Link>
              <button
                type="button"
                onClick={onLogout}
                disabled={isLoggingOut}
                className="inline-flex h-10 min-h-10 flex-1 items-center justify-center rounded-lg bg-card/[0.05] text-xs font-semibold text-red-200/95 transition-colors hover:bg-red-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/35 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoggingOut ? "Logging out..." : "Logout"}
              </button>
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <div className="group relative">
              <Link
                href={getProfileHref(role)}
                onClick={isMobile ? onClose : undefined}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] transition-colors hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
                title={`Profile — ${displayName}`}
                aria-label={`Profile — ${displayName}`}
              >
                <WorkspaceBrandMark size={28} variant="onSidebar" />
              </Link>
              <RailTooltip label={`Profile (${displayName})`} />
            </div>
            <div className="group relative">
              <Link
                href={getSettingsHref(role)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] transition-colors hover:bg-card/[0.06] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
                title="Settings"
                aria-label="Settings"
              >
                <Settings className="h-4 w-4" />
              </Link>
              <RailTooltip label="Settings" />
            </div>
            <div className="group relative">
              <button
                type="button"
                onClick={onLogout}
                disabled={isLoggingOut}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-red-200/95 transition-colors hover:bg-red-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/35 disabled:cursor-not-allowed disabled:opacity-60"
                title="Logout"
                aria-label="Logout"
              >
                <LogOut className="h-4 w-4" />
              </button>
              <RailTooltip label="Logout" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function getAdminQuickCreateActions(): AdminMenubarQuickAction[] {
  const candidates: TopbarQuickAction[] = [
    { key: "create-customer", label: "Customer", title: "Create customer", href: `${ROUTES.admin.customers}/create`, workflowId: "admin.createCustomer" },
    { key: "create-product", label: "Product", title: "Create product / PIM", href: "/admin/pim/products/create", workflowId: "admin.createProduct" },
    { key: "create-contract", label: "Contract", title: "Create contract", href: ROUTES.admin.subscriptionsAdvanceEmiCreate },
    { key: "create-direct-sale", label: "Direct Sale", title: "Create direct sale", href: ROUTES.admin.billingDirectSaleCreate },
    { key: "collect-payment", label: "Payment", title: "Collect payment", href: ROUTES.admin.financeCollect },
    { key: "open-delivery", label: "Delivery", title: "Open delivery", href: ROUTES.admin.deliveryCreate },
  ];
  return candidates.filter(hasValidTopbarHref);
}

function AdminDockTopbarButton() {
  const { windows, openInDock, restoreAll, minimizeAll } = useAdminWorkspaceDock();
  const count = windows.length;
  const activeCount = windows.filter((w) => w.state !== "minimized").length;

  return (
    <button
      type="button"
      onClick={() => {
        if (count === 0) {
          openInDock(ROUTES.admin.customers, "Customers");
        } else if (activeCount > 0) {
          minimizeAll();
        } else {
          restoreAll();
        }
      }}
      className={cn(
        "hidden h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-xs font-semibold transition cursor-pointer sm:inline-flex",
        count > 0
          ? "border-primary/60 bg-primary/15 text-primary hover:bg-primary/25 shadow-sm"
          : "border-[var(--topbar-border)] bg-[var(--topbar-control)] text-foreground hover:bg-muted/50"
      )}
      aria-label="Workspace Dock (Alt+W)"
      title="Admin Workspace Dock (Alt+W) — Multi-window multitasking"
    >
      <LayoutGrid className="h-3.5 w-3.5 text-primary shrink-0" />
      <span className="hidden xl:inline">Workspace</span>
      {count > 0 && (
        <span className="rounded-full bg-primary/20 px-1.5 py-0.2 text-[10px] font-bold text-primary">
          {count}
        </span>
      )}
    </button>
  );
}

function AdminChromePinButton() {
  const { isAutoHideChrome, toggleAutoHideChrome } = useAdminWorkspaceDock();

  return (
    <button
      type="button"
      onClick={toggleAutoHideChrome}
      className={cn(
        "hidden h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-xs font-semibold transition cursor-pointer md:inline-flex",
        isAutoHideChrome
          ? "border-primary/50 bg-primary/10 text-primary hover:bg-primary/20 shadow-sm"
          : "border-[var(--topbar-border)] bg-[var(--topbar-control)] text-muted-foreground hover:bg-muted/50 hover:text-foreground"
      )}
      title={
        isAutoHideChrome
          ? "Distraction-Free Auto-Hide Active (Alt+Z) — Bars hide until pointer hovers. Click to Pin"
          : "Bars Pinned (Alt+Z) — Click to enable Distraction-Free Auto-Hide"
      }
      aria-label={isAutoHideChrome ? "Pin bars (Alt+Z)" : "Auto-hide bars (Alt+Z)"}
    >
      {isAutoHideChrome ? (
        <PinOff className="h-3.5 w-3.5 shrink-0 text-primary" />
      ) : (
        <Pin className="h-3.5 w-3.5 shrink-0" />
      )}
      <span className="hidden 2xl:inline">
        {isAutoHideChrome ? "Auto-Hide" : "Pinned"}
      </span>
    </button>
  );
}

function GlobalBranchSelector({ mobile = false }: { mobile?: boolean }) {
  const activeBranchId = useActiveBranchId();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["global-active-branches"],
    queryFn: () => listBranches({ status: "ACTIVE" }),
    staleTime: 60_000,
    retry: 1,
  });
  const branches = data?.results ?? [];

  if (branches.length === 0) return null;

  return (
    <label
      className={cn(
        "items-center gap-1.5 rounded-lg border text-xs shadow-xs",
        mobile
          ? "flex w-full border-white/[0.12] bg-white/[0.06] px-2.5 py-2 text-[var(--sidebar-foreground)]"
          : "hidden h-8 shrink-0 border-[var(--topbar-border)] bg-[var(--topbar-control)] px-2 text-foreground lg:inline-flex"
      )}
      title="Filter ERP workspace by branch"
    >
      <Building2 className={cn("h-3.5 w-3.5 shrink-0", mobile ? "text-[var(--sidebar-primary)]" : "text-primary")} aria-hidden />
      <select
        aria-label="Global Active Branch"
        data-testid={mobile ? "mobile-global-branch-selector" : "global-branch-selector"}
        value={activeBranchId}
        onChange={(event) => {
          setActiveBranchId(event.target.value);
          void queryClient.invalidateQueries();
        }}
        className={cn(
          "cursor-pointer bg-transparent text-xs font-medium outline-none",
          mobile ? "w-full text-[var(--sidebar-foreground)] [&>option]:text-foreground" : "max-w-[110px] text-foreground"
        )}
      >
        <option value="">All Branches</option>
        {branches.map((b) => (
          <option key={b.id} value={String(b.id)}>
            {b.code} · {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function Topbar({
  title,
  pathname,
  role,
  displayName,
  onOpenSidebar,
  onOpenCommandPalette,
  onOpenQuickActions,
  onLogout,
  isLoggingOut,
  mobileOpen,
}: {
  title: string;
  pathname: string;
  role: NavigationRole;
  displayName: string;
  onOpenSidebar: () => void;
  onOpenCommandPalette: () => void;
  onOpenQuickActions: () => void;
  onLogout: () => void;
  isLoggingOut: boolean;
  mobileOpen: boolean;
}) {
  // Admin: compact 48px desktop-app topbar with breadcrumb + search + compact actions
  if (role === "ADMIN") {
    const crumbs = buildBreadcrumb(pathname);
    return (
      <PortalHeader>
        <div className="flex h-[52px] items-center justify-between gap-2 px-3 sm:px-5 border-b border-[var(--topbar-border)] bg-[var(--topbar-surface)] backdrop-blur-md">
          {/* Left: mobile hamburger + breadcrumb */}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={onOpenSidebar}
              className="inline-flex h-9 w-9 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--topbar-border)] bg-[var(--topbar-control)] text-foreground transition hover:bg-muted/50 md:hidden"
              aria-label="Open menu"
              aria-expanded={mobileOpen}
              aria-controls="mobile-sidebar-nav"
            >
              <Menu className="h-4 w-4" />
            </button>
            {crumbs.length === 0 ? (
              <span className="truncate text-sm font-semibold text-foreground">{title}</span>
            ) : (
              <nav className="flex min-w-0 items-center gap-0.5 text-sm" aria-label="Breadcrumb">
                {crumbs.map((crumb, i) => (
                  <Fragment key={`${crumb.label}-${i}`}>
                    {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/40" aria-hidden />}
                    <span
                      className={cn(
                        "truncate",
                        i === crumbs.length - 1
                          ? "font-semibold text-foreground"
                          : "hidden text-muted-foreground sm:block"
                      )}
                    >
                      {crumb.label}
                    </span>
                  </Fragment>
                ))}
              </nav>
            )}
          </div>

          {/* Center-right: compact command palette search bar */}
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="hidden h-8 w-36 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--topbar-border)] bg-[color-mix(in_oklab,var(--topbar-control)_80%,var(--surface-muted)_20%)] px-2.5 text-xs text-muted-foreground transition hover:bg-muted/50 hover:text-foreground lg:flex xl:w-44 2xl:w-56"
            aria-label="Open command palette (Ctrl+K)"
            title="Command palette (Ctrl+K)"
            data-testid="command-palette-trigger"
          >
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="flex-1 truncate text-left">
              <span className="2xl:hidden">Search…</span>
              <span className="hidden 2xl:inline">Search anything…</span>
            </span>
            <kbd className="hidden shrink-0 rounded border border-border bg-[var(--surface-card-elevated)] px-1 py-0.5 text-[10px] font-medium xl:inline-flex">
              Ctrl K
            </kbd>
          </button>

          {/* Right: compact action bar */}
          <div className="flex shrink-0 items-center gap-1">
            {/* Search icon for <=md */}
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--topbar-border)] bg-[var(--topbar-control)] text-foreground transition hover:bg-muted/50 lg:hidden"
              aria-label="Open command palette"
              data-testid="command-palette-trigger"
            >
              <Search className="h-3.5 w-3.5" />
            </button>

            {/* Quick actions button */}
            <button
              type="button"
              onClick={onOpenQuickActions}
              className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-primary px-2.5 text-xs font-semibold text-primary-foreground shadow-sm transition hover:opacity-92 cursor-pointer"
              aria-label="Quick actions"
              title="Quick actions"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">New</span>
            </button>

            {/* EOD Close (consolidated from retired desktop menubar) */}
            <button
              type="button"
              onClick={() => openEodReconciliationDrawer()}
              className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--topbar-border)] bg-transparent px-2 text-xs font-medium text-muted-foreground transition hover:border-primary/40 hover:bg-primary/5 hover:text-primary cursor-pointer lg:inline-flex"
              aria-label="EOD Reconciliation Close"
              title="1-Click Solopreneur EOD Close"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden 2xl:inline">EOD</span>
            </button>

            {/* WhatsApp Direct (consolidated from retired desktop menubar) */}
            <button
              type="button"
              onClick={() => openWhatsAppDirectModal()}
              className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--topbar-border)] bg-transparent px-2 text-xs font-medium text-emerald-700 dark:text-emerald-400 transition hover:bg-emerald-500/10 cursor-pointer xl:inline-flex"
              aria-label="WhatsApp Direct"
              title="WhatsApp Direct"
            >
              <MessageCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden 2xl:inline">WhatsApp</span>
            </button>

            {/* Help & Workflow Guide button */}
            <button
              type="button"
              onClick={() => openAdminHelp()}
              className="hidden h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--topbar-border)] bg-transparent px-2 text-xs font-medium text-muted-foreground transition hover:border-primary/40 hover:bg-primary/5 hover:text-foreground cursor-pointer sm:inline-flex"
              aria-label="Workflow & Setup Guide (F1)"
              title="Workflow & Setup Guide (F1)"
            >
              <CircleHelp className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden xl:inline">Help</span>
            </button>

            <AdminDockTopbarButton />
            <GlobalBranchSelector />
            <AdminChromePinButton />
            <AdminOfflineControlCenter />
            <ThemeToggle variant="dashboard" compact />
            <NotificationBellDropdown role={role} compact />
            <UserDropdown displayName={displayName} role={role} onLogout={onLogout} isLoggingOut={isLoggingOut} compact />
          </div>
        </div>
      </PortalHeader>
    );
  }

  // Non-admin: existing layout (cleaned up)
  return (
    <PortalHeader>
      <div className="flex min-h-[4rem] flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 sm:gap-x-4 sm:px-4 lg:px-6">
        <div className="flex min-w-0 max-w-full flex-[1_1_10rem] items-center gap-2 sm:flex-[1_1_38%] sm:gap-3">
          <button
            type="button"
            onClick={onOpenSidebar}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--topbar-border)] bg-[var(--topbar-control)] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.78)] transition hover:bg-muted/50 md:hidden"
            aria-label="Open menu"
            aria-expanded={mobileOpen}
            aria-controls="mobile-sidebar-nav"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <span className="enterprise-eyebrow">{formatRoleLabel(role)} Portal</span>
            <h1 className="min-w-0 max-w-full break-words text-balance text-lg font-semibold tracking-tight text-foreground sm:text-xl">
              {title}
            </h1>
          </div>
        </div>
        <div className="flex min-w-0 max-w-full flex-[1_1_14rem] flex-wrap items-center justify-end gap-2 sm:flex-[0_1_auto]">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--topbar-border)] bg-[var(--topbar-control)] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.78)] transition hover:bg-muted/50 sm:hidden"
            aria-label="Open command palette"
            data-testid="command-palette-trigger"
          >
            <Search className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="hidden h-10 items-center gap-2 rounded-xl border border-[var(--topbar-border)] bg-[var(--topbar-control)] px-3 text-sm font-semibold text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.78)] transition hover:bg-muted/50 sm:inline-flex"
            aria-label="Open command palette (Ctrl+K)"
            data-testid="command-palette-trigger"
          >
            <Search className="h-4 w-4" />
            Search
            <span className="ml-1 rounded-lg border border-border bg-[var(--surface-card-elevated)] px-2 py-1 text-[11px] font-semibold text-muted-foreground">
              Ctrl K
            </span>
          </button>
          <ThemeToggle variant="dashboard" />
          <NotificationBellDropdown role={role} />
          <UserDropdown displayName={displayName} role={role} onLogout={onLogout} isLoggingOut={isLoggingOut} />
        </div>
      </div>
    </PortalHeader>
  );
}

export default function DashboardShell({ children }: DashboardShellProps) {
  const nested = useContext(DashboardShellContext);
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileOpen = mobileMenuOpen;
  const sessionSnapshot = useSyncExternalStore(subscribeDashboardShell, readSessionSnapshot, () => "null");
  const session = useMemo(() => parseSessionSnapshot(sessionSnapshot), [sessionSnapshot]);
  const { logout, isLoggingOut } = useLogout();
  const { role: authRole } = useAuth();
  const role = useMemo(() => {
    const candidate = (authRole || "").trim();
    if (candidate) return normalizeRole(candidate);
    return normalizeRole(session?.role);
  }, [authRole, session]);
  const sessionId = session?.id ?? null;
  const collapsedStorageKey = sidebarCollapsedKey(sessionId, role);
  const sidebarCollapsedSnapshot = useSyncExternalStore(
    subscribeDashboardShell,
    () => (readBooleanSetting(collapsedStorageKey, false) ? "true" : "false"),
    () => "false"
  );
  const sidebarCollapsed = sidebarCollapsedSnapshot === "true";
  const workspaceWidthPresetSnapshot = useSyncExternalStore(
    subscribeDashboardShell,
    readWorkspaceWidthPresetSnapshot,
    () => "2"
  );
  const workspaceWidthPreset = clampWorkspaceWidthPreset(
    Number.parseInt(workspaceWidthPresetSnapshot, 10)
  );
  const workspaceShellStyle = useMemo(
    () =>
      ({
        "--workspace-max-width": WORKSPACE_WIDTH_CSS_VALUES[workspaceWidthPreset],
      }) as CSSProperties,
    [workspaceWidthPreset]
  );
  const persistWorkspaceWidthPreset = useCallback((next: 0 | 1 | 2) => {
    try {
      window.localStorage.setItem(WORKSPACE_WIDTH_PRESET_KEY, String(next));
    } catch {
      // preference-only
    }
    notifyDashboardShellChanged();
  }, []);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandEpoch, setCommandEpoch] = useState(0);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);

  const openCommandPalette = useCallback(() => {
    setCommandEpoch((prev) => prev + 1);
    setCommandOpen(true);
  }, [setCommandEpoch, setCommandOpen]);

  const toggleSidebarCollapse = useCallback(() => {
    const next = !sidebarCollapsed;
    try {
      window.localStorage.setItem(collapsedStorageKey, String(next));
    } catch {
      // Non-critical preference persistence.
    }
    notifyDashboardShellChanged();
  }, [collapsedStorageKey, sidebarCollapsed]);

  const displayName = session?.name || "User";
  const title = pathname === getRoleBasePath(role) ? "Dashboard" : buildPageTitle(pathname);

  useEffect(() => {
    if (nested) return;
    if (!sessionId) return;
    pushRecent(sessionId, role, pathname);
    bumpVisitCount(sessionId, role, pathname);
  }, [nested, pathname, role, sessionId]);

  useEffect(() => {
    if (nested) return;
    void Promise.resolve().then(() => {
      setMobileMenuOpen(false);
    });
  }, [nested, pathname]);

  useEffect(() => {
    if (nested) return;
    function shouldIgnore(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (!target) return false;
      const tag = target.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (shouldIgnore(event)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openCommandPalette();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebarCollapse();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [nested, openCommandPalette, toggleSidebarCollapse]);

  const closeMobileMenu = useCallback(() => {
    setMobileMenuOpen(false);
  }, []);

  const openMobileMenu = useCallback(() => {
    setMobileMenuOpen(true);
  }, []);

  const isInFrame = useSyncExternalStore(subscribeWindowFrame, getIsFrame, getIsFrameServer);
  const searchParams = useSearchParams();
  const isDockedParam =
    searchParams?.get("workspace_docked") === "1" || searchParams?.get("docked") === "1";
  const isWorkspaceDocked = isDockedParam || isInFrame;
  const {
    openInDock,
    isAutoHideChrome,
    isTopBarVisible,
    setIsTopBarVisible,
    lockTopBar,
  } = useAdminWorkspaceDock();
  const adminHeaderRef = useRef<HTMLDivElement>(null);

  // Global Alt+Click Interceptor: Admin can Alt+Click any link to open directly in dock
  useEffect(() => {
    if (nested || role !== "ADMIN" || isWorkspaceDocked) return;

    function handleGlobalLinkClick(e: MouseEvent) {
      if (!e.altKey) return;
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest("a") as HTMLAnchorElement | null;
      if (!anchor || !anchor.href) return;

      try {
        const url = new URL(anchor.href, window.location.origin);
        if (url.origin === window.location.origin && url.pathname.startsWith("/admin")) {
          e.preventDefault();
          e.stopPropagation();
          const route = url.pathname + url.search;
          const text = anchor.textContent?.trim() || undefined;
          openInDock(route, text);
        }
      } catch {
        // safe fallback
      }
    }

    window.addEventListener("click", handleGlobalLinkClick, { capture: true });
    return () => window.removeEventListener("click", handleGlobalLinkClick, { capture: true });
  }, [nested, role, isWorkspaceDocked, openInDock]);

  if (nested) {
    return <>{children}</>;
  }

  if (isWorkspaceDocked) {
    return (
      <DashboardShellContext.Provider value={true}>
        <WorkflowProvider role={role}>
          <div className="min-h-screen bg-background text-foreground antialiased p-3 sm:p-4 pb-12 overflow-x-hidden">
            {children}
          </div>
        </WorkflowProvider>
      </DashboardShellContext.Provider>
    );
  }

  return (
    <DashboardShellContext.Provider value={true}>
      <WorkflowProvider role={role}>
        <div className="relative overflow-x-clip" style={workspaceShellStyle}>
          <PortalShell
            mainClassName={
              role === "ADMIN"
                ? "pb-[calc(4rem+env(safe-area-inset-bottom,0px))] md:pb-12"
                : role === "PARTNER" || role === "CUSTOMER"
                ? "pb-16 md:pb-0"
                : undefined
            }
            sidebar={
              <RoleSidebar collapsed={sidebarCollapsed}>
                <SidebarContent
                  key={`sidebar:${role}:${sessionId ?? "anon"}`}
                  role={role}
                  pathname={pathname}
                  displayName={displayName}
                  sessionId={sessionId}
                  onLogout={logout}
                  isLoggingOut={isLoggingOut}
                  collapsed={sidebarCollapsed}
                  onToggleCollapse={toggleSidebarCollapse}
                  onOpenCommandPalette={openCommandPalette}
                  workspaceWidthPreset={workspaceWidthPreset}
                  onWorkspaceWidthPresetChange={persistWorkspaceWidthPreset}
                />
              </RoleSidebar>
            }
            header={
              role === "ADMIN" ? (
                <>
                  {isAutoHideChrome && !isTopBarVisible && (
                    <div
                      onMouseEnter={() => {
                        setIsTopBarVisible(true);
                        lockTopBar(true);
                      }}
                      className="absolute top-0 inset-x-0 h-3 z-30 cursor-pointer group flex justify-center pointer-events-auto"
                      title="Hover to reveal Top Bar (Alt+Z)"
                    >
                      <div className="w-16 h-1 rounded-full bg-primary/30 group-hover:bg-primary transition-all duration-200 mt-0.5 shadow-sm" />
                    </div>
                  )}
                  <div
                    ref={adminHeaderRef}
                    onMouseEnter={() => {
                      lockTopBar(true);
                      setIsTopBarVisible(true);
                    }}
                    onMouseLeave={() => lockTopBar(false)}
                    onFocus={() => lockTopBar(true)}
                    onBlur={(e) => {
                      if (!adminHeaderRef.current?.contains(e.relatedTarget as Node)) {
                        lockTopBar(false);
                      }
                    }}
                    className={cn(
                      "transition-all duration-300 ease-out",
                      isAutoHideChrome
                        ? cn(
                            "absolute top-0 inset-x-0 z-[41]",
                            isTopBarVisible
                              ? "translate-y-0 opacity-100 shadow-xl"
                              : "-translate-y-full opacity-0 pointer-events-none"
                          )
                        : "relative z-[25] translate-y-0 opacity-100 pointer-events-auto shadow-none"
                    )}
                  >
                    <Topbar
                      title={title}
                      pathname={pathname}
                      role={role}
                      displayName={displayName}
                      onOpenSidebar={openMobileMenu}
                      onOpenCommandPalette={openCommandPalette}
                      onOpenQuickActions={() => setQuickActionsOpen(true)}
                      onLogout={logout}
                      isLoggingOut={isLoggingOut}
                      mobileOpen={mobileOpen}
                    />
                  </div>
                </>
              ) : (
                <Fragment>
                  <Topbar
                    title={title}
                    pathname={pathname}
                    role={role}
                    displayName={displayName}
                    onOpenSidebar={openMobileMenu}
                    onOpenCommandPalette={openCommandPalette}
                    onOpenQuickActions={() => setQuickActionsOpen(true)}
                    onLogout={logout}
                    isLoggingOut={isLoggingOut}
                    mobileOpen={mobileOpen}
                  />
                </Fragment>
              )
            }
          >
            <>
              <BusinessSetupWorkflowBanner role={role} pathname={pathname} />
              {children}
            </>
          </PortalShell>

          {role === "PARTNER" ? (
            <PartnerMobileBottomNav pathname={pathname} onOpenMenu={openMobileMenu} />
          ) : null}
          {role === "CUSTOMER" ? (
            <CustomerMobileBottomNav pathname={pathname} onOpenMenu={openMobileMenu} />
          ) : null}

          <RoleSidebar mobile mobileOpen={mobileOpen} onOverlayClick={closeMobileMenu}>
            <div id="mobile-sidebar-nav" className="flex h-full min-h-0 flex-col">
            <SidebarContent
              key={`sidebar-mobile:${role}:${sessionId ?? "anon"}`}
              role={role}
              pathname={pathname}
              displayName={displayName}
              sessionId={sessionId}
              onLogout={logout}
              isLoggingOut={isLoggingOut}
              collapsed={false}
              onToggleCollapse={toggleSidebarCollapse}
              onClose={closeMobileMenu}
              onOpenCommandPalette={openCommandPalette}
              workspaceWidthPreset={workspaceWidthPreset}
              onWorkspaceWidthPresetChange={persistWorkspaceWidthPreset}
            />
            </div>
          </RoleSidebar>

          <QuickActionLauncher
            open={quickActionsOpen}
            onClose={() => {
              setQuickActionsOpen(false);
              closeMobileMenu();
            }}
            role={role}
            sessionId={sessionId}
            currentPathname={pathname}
          />
          <CommandPalette
            key={`command:${role}:${sessionId ?? "anon"}:${commandEpoch}`}
            open={commandOpen}
            onClose={() => {
              setCommandOpen(false);
              closeMobileMenu();
            }}
            role={role}
            sessionId={sessionId}
            currentPathname={pathname}
          />
          <DynamicUpiQrModalHost />
          {(role === "ADMIN" || role === "CASHIER") ? <WhatsAppDirectSenderModal /> : null}
          {role === "ADMIN" ? (
            <>
              <AdminHelpDrawer />
              <EodReconciliationDrawer />
              <AdminWorkspaceDock />
            </>
          ) : null}
        </div>
      </WorkflowProvider>
    </DashboardShellContext.Provider>
  );
}
