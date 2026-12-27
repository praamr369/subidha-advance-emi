"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  Command,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from "lucide-react";

import SidebarHoverCard from "@/components/layout/SidebarHoverCard";
import { cn } from "@/lib/utils";

export type AdminNavItem = {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
  badgeSource?: string;
  children?: AdminNavItem[];
};

export type AdminNavGroup = {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  items: AdminNavItem[];
};

type AdminSidebarNavProps = {
  groups: AdminNavGroup[];
  activeHref: string | null;
  brandName: string;
  roleLabel: string;
  isMobile: boolean;
  collapsed?: boolean;
  navQuery: string;
  onNavQueryChange: (value: string) => void;
  expandedGroups: Record<string, boolean>;
  onToggleGroup: (title: string, defaultOpen: boolean) => void;
  favorites: string[];
  onToggleFavorite: (href: string) => void;
  canFavorite: boolean;
  badges: Record<string, number>;
  favoriteLinks: AdminNavItem[];
  recentLinks?: Array<{ label: string; href: string }>;
  frequentLinks?: Array<{ label: string; href: string; count: number }>;
  searchHistory?: string[];
  onRecordSearch?: (query: string) => void;
  onClearSearchHistory?: () => void;
  countsForGroup?: (groupTitle: string) => Array<{ label: string; value: number }>;
  brandSlot: ReactNode;
  footerSlot: ReactNode;
  onToggleCollapse: () => void;
  onClose?: () => void;
  onOpenCustomizer?: () => void;
  onOpenCommandPalette?: () => void;
};

function flatten(items: AdminNavItem[]): AdminNavItem[] {
  return items.flatMap((item) =>
    item.children?.length ? [item, ...flatten(item.children)] : [item]
  );
}

function isGroupActive(group: AdminNavGroup, activeHref: string | null): boolean {
  if (!activeHref) return false;
  return flatten(group.items).some((item) => item.href === activeHref);
}

type FlyoutState = {
  key: string;
  rect: DOMRect;
  pinned: boolean;
};

export default function AdminSidebarNav({
  groups,
  activeHref,
  brandName,
  roleLabel,
  isMobile,
  collapsed = false,
  navQuery,
  onNavQueryChange,
  expandedGroups,
  onToggleGroup,
  favorites,
  onToggleFavorite,
  canFavorite,
  badges,
  favoriteLinks,
  recentLinks = [],
  frequentLinks = [],
  searchHistory = [],
  onRecordSearch,
  onClearSearchHistory,
  countsForGroup,
  brandSlot,
  footerSlot,
  onToggleCollapse,
  onClose,
  onOpenCustomizer,
  onOpenCommandPalette,
}: AdminSidebarNavProps) {
  const searchId = useId();
  const searching = navQuery.trim().length > 0;
  const [searchFocused, setSearchFocused] = useState(false);
  const [expandedNested, setExpandedNested] = useState<Record<string, boolean>>({});
  const [flyout, setFlyout] = useState<FlyoutState | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const railNavRef = useRef<HTMLElement>(null);

  const isCompactDesktop = collapsed && !isMobile;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleCloseFlyout = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setFlyout((current) => (current?.pinned ? current : null));
    }, 160);
  }, [clearCloseTimer]);

  const closeFlyoutNow = useCallback(() => {
    clearCloseTimer();
    setFlyout(null);
  }, [clearCloseTimer]);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  // Close pinned flyout on outside click
  useEffect(() => {
    if (!flyout || !isCompactDesktop) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("[data-sidebar-flyout='true']")) return;
      if (target.closest("[data-sidebar-rail-trigger='true']")) return;
      closeFlyoutNow();
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [flyout, isCompactDesktop, closeFlyoutNow]);

  const groupMeta = useMemo(
    () =>
      groups.map((group) => {
        const flatItems = flatten(group.items);
        return {
          title: group.title,
          count: flatItems.filter((i) => !i.children?.length).length,
          active: isGroupActive(group, activeHref),
          badgeCount: flatItems.reduce(
            (sum, item) => sum + (item.badgeSource ? (badges[item.badgeSource] ?? 0) : 0),
            0
          ),
        };
      }),
    [groups, activeHref, badges]
  );

  function renderItem(item: AdminNavItem, depth = 0, scopeKey = "main"): ReactNode {
    const Icon = item.icon;
    const active = item.href === activeHref;
    const hasChildren = Boolean(item.children?.length);
    const childActive = hasChildren
      ? flatten(item.children!).some((c) => c.href === activeHref)
      : false;
    const nestedKey = `${scopeKey}:${item.href}:${item.label}:${depth}`;
    const isNestedOpen =
      hasChildren &&
      (searching || childActive || (expandedNested[nestedKey] ?? false));
    const badgeCount = item.badgeSource ? badges[item.badgeSource] ?? 0 : 0;
    const isFav = favorites.includes(item.href);

    if (item.disabled) {
      return (
        <div
          key={nestedKey}
          className="flex min-h-[2.15rem] items-center gap-2.5 rounded-xl px-2.5 text-[12.5px] font-medium text-[var(--sidebar-item-muted)] opacity-50"
          aria-disabled="true"
          title="Not available yet"
          style={depth > 0 ? { paddingLeft: `${0.65 + depth * 0.75}rem` } : undefined}
        >
          <Icon className="h-[0.95rem] w-[0.95rem] shrink-0" />
          <span className="truncate">{item.label}</span>
        </div>
      );
    }

    return (
      <div key={nestedKey}>
        <div
          className={cn(
            "group/navrow relative flex min-h-[2.2rem] md:min-h-[2.1rem] items-center rounded-xl transition-all duration-150",
            active
              ? "bg-[linear-gradient(180deg,color-mix(in_oklab,var(--sidebar-primary)_21%,transparent),color-mix(in_oklab,var(--sidebar-primary)_10%,transparent))] ring-1 ring-inset ring-[color-mix(in_oklab,var(--sidebar-primary)_42%,transparent)] shadow-[inset_0_1px_1px_color-mix(in_oklab,white_18%,transparent),0_4px_12px_-4px_color-mix(in_oklab,var(--sidebar-primary)_28%,transparent)]"
              : childActive
                ? "bg-white/[0.04]"
                : "hover:bg-white/[0.055]"
          )}
        >
          {active ? (
            <span
              className="absolute left-1 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-[var(--sidebar-primary)]"
              aria-hidden
            />
          ) : null}
          <Link
            href={item.href}
            onClick={() => {
              if (searching && onRecordSearch) {
                onRecordSearch(navQuery);
              }
              if (isMobile && onClose) onClose();
            }}
            aria-current={active ? "page" : undefined}
            title={item.label}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45"
            style={depth > 0 ? { paddingLeft: `${0.65 + depth * 0.75}rem` } : undefined}
          >
            <Icon
              className={cn(
                "h-[0.98rem] w-[0.98rem] shrink-0 transition-colors",
                active || childActive
                  ? "text-[var(--sidebar-primary)]"
                  : "text-[var(--sidebar-item-muted)]/85 group-hover/navrow:text-[var(--sidebar-foreground)]"
              )}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[12.5px] leading-snug",
                active
                  ? "font-semibold text-[var(--sidebar-foreground)]"
                  : "font-medium text-[var(--sidebar-item-muted)] group-hover/navrow:text-[var(--sidebar-foreground)]"
              )}
            >
              {item.label}
            </span>
          </Link>

          {badgeCount > 0 ? (
            <span
              className="mr-1 inline-flex min-w-[1.2rem] items-center justify-center rounded-full bg-[var(--sidebar-primary)] px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums text-[var(--sidebar-primary-foreground)] shadow-sm"
              title={`${badgeCount} pending`}
            >
              {badgeCount}
            </span>
          ) : null}

          {hasChildren ? (
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setExpandedNested((prev) => ({
                  ...prev,
                  [nestedKey]: !isNestedOpen,
                }));
              }}
              className="mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/[0.04] text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.1] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 cursor-pointer"
              aria-label={isNestedOpen ? `Collapse ${item.label}` : `Expand ${item.label}`}
              aria-expanded={isNestedOpen}
              title={isNestedOpen ? "Collapse sub-pages" : "Expand sub-pages"}
            >
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform duration-150",
                  isNestedOpen ? "rotate-0" : "-rotate-90"
                )}
              />
            </button>
          ) : canFavorite ? (
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onToggleFavorite(item.href);
              }}
              className={cn(
                "mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-primary)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45",
                isFav
                  ? "opacity-100 text-[var(--sidebar-primary)]"
                  : "opacity-0 group-hover/navrow:opacity-100"
              )}
              aria-label={isFav ? "Remove pin" : "Pin to favorites"}
              title={isFav ? "Pinned" : "Pin"}
            >
              <Star
                className={cn(
                  "h-[0.85rem] w-[0.85rem]",
                  isFav ? "fill-[var(--sidebar-primary)]" : ""
                )}
              />
            </button>
          ) : null}
        </div>

        {hasChildren ? (
          <div
            className={cn(
              "grid transition-all duration-150 ease-out",
              isNestedOpen
                ? "grid-rows-[1fr] opacity-100"
                : "pointer-events-none grid-rows-[0fr] opacity-0"
            )}
          >
            <div className="overflow-hidden">
              <div className="ml-3 mt-0.5 space-y-0.5 border-l border-white/[0.09] pl-1.5">
                {item.children!.map((child) => renderItem(child, depth + 1, scopeKey))}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // ── COMPACT DESKTOP ICON RAIL ───────────────────────────────────────────────
  if (isCompactDesktop) {
    const activeFlyoutGroup =
      flyout && flyout.key !== "__pinned__"
        ? groups.find((g) => g.title === flyout.key)
        : null;
    const isPinnedFlyout = flyout?.key === "__pinned__";

    return (
      <div className="flex h-full min-h-0 flex-col items-center">
        {/* Compact Header: Brand + Expand Button */}
        <div className="flex w-full shrink-0 flex-col items-center gap-2 border-b border-white/[0.07] px-2 py-2.5">
          <div title={`${brandName} (${roleLabel} workspace)`}>
            {brandSlot}
          </div>
          <button
            type="button"
            onClick={() => {
              closeFlyoutNow();
              onToggleCollapse();
            }}
            data-testid="sidebar-expand-button"
            aria-label="Expand sidebar"
            title="Expand sidebar (Ctrl+B)"
            className="inline-flex h-8 w-10 items-center justify-center rounded-xl bg-white/[0.05] text-[var(--sidebar-item-muted)] ring-1 ring-inset ring-white/[0.08] transition hover:bg-white/[0.11] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/50 cursor-pointer"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
        </div>

        {/* Compact Utility Bar: Search (⌘K), Pinned Dropdown, Customize */}
        <div className="flex w-full shrink-0 flex-col items-center gap-1 border-b border-white/[0.07] px-2 py-2">
          {onOpenCommandPalette ? (
            <button
              type="button"
              onClick={() => {
                closeFlyoutNow();
                onOpenCommandPalette();
              }}
              aria-label="Search modules (Cmd+K)"
              title="Quick Search (Ctrl+K)"
              className="inline-flex h-9 w-10 items-center justify-center rounded-xl bg-white/[0.04] text-[var(--sidebar-item-muted)] ring-1 ring-inset ring-white/[0.07] transition hover:bg-white/[0.1] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/50 cursor-pointer"
            >
              <Search className="h-4 w-4" />
            </button>
          ) : null}

          <button
            type="button"
            data-sidebar-rail-trigger="true"
            onMouseEnter={(event) => {
              clearCloseTimer();
              const rect = event.currentTarget.getBoundingClientRect();
              setFlyout((prev) =>
                prev?.key === "__pinned__" && prev.pinned
                  ? prev
                  : { key: "__pinned__", rect, pinned: false }
              );
            }}
            onMouseLeave={scheduleCloseFlyout}
            onClick={(event) => {
              clearCloseTimer();
              const rect = event.currentTarget.getBoundingClientRect();
              setFlyout((prev) =>
                prev?.key === "__pinned__" && prev.pinned
                  ? null
                  : { key: "__pinned__", rect, pinned: true }
              );
            }}
            aria-label="Pinned & Recent pages"
            aria-expanded={isPinnedFlyout}
            aria-haspopup="menu"
            title={`Pinned (${favoriteLinks.length}) & Recent`}
            className={cn(
              "relative inline-flex h-9 w-10 items-center justify-center rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/50 cursor-pointer",
              isPinnedFlyout
                ? "bg-[var(--sidebar-primary)]/20 text-[var(--sidebar-primary)] ring-1 ring-inset ring-[var(--sidebar-primary)]/40"
                : "text-[var(--sidebar-item-muted)] hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)]"
            )}
          >
            <Star
              className={cn(
                "h-4 w-4",
                favoriteLinks.length > 0 ? "text-[var(--sidebar-primary)]" : ""
              )}
            />
            {favoriteLinks.length > 0 ? (
              <span className="absolute right-1 top-1 inline-flex h-3.5 min-w-[0.875rem] items-center justify-center rounded-full bg-[var(--sidebar-primary)] px-1 text-[9px] font-bold leading-none text-[var(--sidebar-primary-foreground)]">
                {favoriteLinks.length}
              </span>
            ) : null}
          </button>

          {onOpenCustomizer ? (
            <button
              type="button"
              onClick={() => {
                closeFlyoutNow();
                onOpenCustomizer();
              }}
              aria-label="Customize Sidebar"
              title="Customize Sidebar Layout"
              className="inline-flex h-9 w-10 items-center justify-center rounded-xl text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/50 cursor-pointer"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        {/* Module Icon Rail */}
        <nav
          ref={railNavRef}
          onScroll={() => {
            if (flyout) {
              closeFlyoutNow();
            }
          }}
          className="min-h-0 flex-1 w-full overflow-y-auto overflow-x-hidden px-2 py-2 space-y-1"
          aria-label={`${roleLabel} compact sidebar navigation`}
        >
          {groups.map((group, index) => {
            const meta = groupMeta[index];
            const GroupIcon = group.icon;
            const isOpen = flyout?.key === group.title;

            return (
              <div key={group.title} className="relative flex justify-center">
                {meta.active ? (
                  <span
                    aria-hidden
                    className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--sidebar-primary)]"
                  />
                ) : null}
                <button
                  type="button"
                  data-sidebar-rail-trigger="true"
                  onMouseEnter={(event) => {
                    clearCloseTimer();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setFlyout((prev) => {
                      if (prev?.pinned && prev.key !== group.title) return prev;
                      if (prev?.key === group.title && prev.pinned) return prev;
                      return { key: group.title, rect, pinned: false };
                    });
                  }}
                  onMouseLeave={scheduleCloseFlyout}
                  onFocus={(event) => {
                    clearCloseTimer();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setFlyout({ key: group.title, rect, pinned: false });
                  }}
                  onClick={(event) => {
                    clearCloseTimer();
                    const rect = event.currentTarget.getBoundingClientRect();
                    setFlyout((prev) =>
                      prev?.key === group.title && prev.pinned
                        ? null
                        : { key: group.title, rect, pinned: true }
                    );
                  }}
                  aria-label={group.title}
                  aria-expanded={isOpen}
                  aria-haspopup="menu"
                  title={`${group.title} (${meta.count})`}
                  className={cn(
                    "relative inline-flex h-10 w-10 items-center justify-center rounded-xl transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/50 cursor-pointer",
                    meta.active || isOpen
                      ? "bg-[linear-gradient(180deg,color-mix(in_oklab,var(--sidebar-primary)_24%,transparent),color-mix(in_oklab,var(--sidebar-primary)_12%,transparent))] text-[var(--sidebar-primary)] ring-1 ring-inset ring-[color-mix(in_oklab,var(--sidebar-primary)_42%,transparent)] shadow-[0_4px_12px_-4px_color-mix(in_oklab,var(--sidebar-primary)_35%,transparent)]"
                      : "text-[var(--sidebar-item-muted)] hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)]"
                  )}
                >
                  <GroupIcon className="h-[1.15rem] w-[1.15rem]" />
                  {meta.badgeCount > 0 ? (
                    <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[var(--sidebar-primary)] px-1 text-[9.5px] font-bold leading-none tabular-nums text-[var(--sidebar-primary-foreground)] shadow-sm ring-2 ring-[var(--sidebar-surface)]">
                      {meta.badgeCount > 99 ? "99+" : meta.badgeCount}
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })}
        </nav>

        {/* Compact Footer */}
        <div className="w-full shrink-0 border-t border-white/[0.07] px-2 py-2.5">
          {footerSlot}
        </div>

        {/* Portal Floating Dropdown for Pinned or Active Group */}
        {isPinnedFlyout && flyout ? (
          <SidebarHoverCard
            title="Pinned & Quick Access"
            icon={Star}
            anchorRect={flyout.rect}
            items={
              favoriteLinks.length > 0
                ? favoriteLinks
                : groups[0]?.items.slice(0, 5) ?? []
            }
            activeHref={activeHref}
            badges={badges}
            favorites={favorites}
            onToggleFavorite={onToggleFavorite}
            canFavorite={canFavorite}
            recentRoutes={recentLinks}
            pinned={flyout.pinned}
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleCloseFlyout}
            onClose={closeFlyoutNow}
          />
        ) : activeFlyoutGroup && flyout ? (
          <SidebarHoverCard
            title={activeFlyoutGroup.title}
            icon={activeFlyoutGroup.icon}
            anchorRect={flyout.rect}
            items={activeFlyoutGroup.items}
            activeHref={activeHref}
            badges={badges}
            counts={countsForGroup ? countsForGroup(activeFlyoutGroup.title) : []}
            favorites={favorites}
            onToggleFavorite={onToggleFavorite}
            canFavorite={canFavorite}
            recentRoutes={recentLinks}
            pinned={flyout.pinned}
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleCloseFlyout}
            onClose={closeFlyoutNow}
          />
        ) : null}
      </div>
    );
  }

  // ── EXPANDED DESKTOP & MOBILE SIDEBAR ───────────────────────────────────────
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <div className="shrink-0 px-3 pt-3 pb-2">
        <div className="flex items-center gap-2.5 rounded-2xl bg-white/[0.04] px-2.5 py-2 ring-1 ring-inset ring-white/[0.07]">
          {brandSlot}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold leading-tight tracking-tight text-[var(--sidebar-foreground)]">
              {brandName}
            </div>
            <div className="truncate text-[10.5px] font-medium text-[var(--sidebar-section-label)]">
              {roleLabel} workspace
            </div>
          </div>
          <button
            type="button"
            onClick={isMobile ? onClose : onToggleCollapse}
            data-testid={isMobile ? undefined : "sidebar-collapse-button"}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 cursor-pointer"
            aria-label={isMobile ? "Close sidebar" : "Collapse sidebar"}
            title={isMobile ? "Close" : "Collapse sidebar (Ctrl+B)"}
          >
            {isMobile ? (
              <X className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Command bar / sidebar filter */}
      <div className="shrink-0 px-3 pb-2.5">
        <div className="relative">
          <label htmlFor={searchId} className="sr-only">
            Filter menu modules
          </label>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sidebar-item-muted)]" />
          <input
            id={searchId}
            name="sidebarSearch"
            type="search"
            value={navQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => {
              window.setTimeout(() => setSearchFocused(false), 160);
            }}
            onChange={(event) => onNavQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && navQuery.trim().length >= 2 && onRecordSearch) {
                onRecordSearch(navQuery);
              }
            }}
            placeholder="Filter menu..."
            aria-label="Filter menu modules"
            className="h-10 sm:h-9 w-full rounded-xl border border-white/[0.18] !bg-white/[0.07] pl-8.5 pr-9 text-base md:text-[12.5px] !text-[var(--sidebar-foreground)] !shadow-none ring-0 placeholder:!text-[var(--sidebar-item-muted)]/85 focus:outline-none focus:border-[var(--sidebar-ring)]/75 focus:!bg-white/[0.1] focus:ring-2 focus:ring-[var(--sidebar-ring)]/35"
          />
          {searching ? (
            <button
              type="button"
              onClick={() => onNavQueryChange("")}
              className="absolute right-2 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md text-[var(--sidebar-item-muted)] hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)]"
              aria-label="Clear filter"
              title="Clear filter"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        {/* Previous search history chips when input is focused and empty */}
        {!searching && searchFocused && searchHistory.length > 0 ? (
          <div className="mt-2 rounded-xl border border-white/[0.1] bg-white/[0.04] p-2">
            <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--sidebar-section-label)]">
              <span>Previous searches</span>
              {onClearSearchHistory ? (
                <button
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onClearSearchHistory();
                  }}
                  className="text-[10px] font-medium normal-case tracking-normal text-[var(--sidebar-item-muted)] hover:text-[var(--sidebar-foreground)] cursor-pointer"
                >
                  Clear
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {searchHistory.map((term) => (
                <button
                  key={term}
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onNavQueryChange(term);
                  }}
                  className="inline-flex max-w-full items-center truncate rounded-full border border-white/[0.14] bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-[var(--sidebar-foreground)] transition hover:border-[var(--sidebar-primary)]/50 hover:bg-[var(--sidebar-primary)]/15 cursor-pointer"
                  title={`Filter menu by "${term}"`}
                >
                  {term}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {onOpenCustomizer ? (
          <button
            type="button"
            onClick={onOpenCustomizer}
            className="mt-2 flex w-full items-center justify-between rounded-xl bg-[linear-gradient(135deg,color-mix(in_oklab,var(--sidebar-primary)_16%,transparent),color-mix(in_oklab,var(--sidebar-primary)_5%,transparent))] px-2.5 py-1.5 text-[11.5px] font-semibold text-[var(--sidebar-foreground)] ring-1 ring-inset ring-[var(--sidebar-primary)]/28 shadow-sm transition hover:bg-[var(--sidebar-primary)]/20 cursor-pointer"
            title="Open Live Desktop Navigation Customizer"
          >
            <span className="flex items-center gap-2">
              <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--sidebar-primary)]" />
              <span>Customize Sidebar</span>
            </span>
            <span className="rounded bg-[var(--sidebar-primary)]/20 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-[var(--sidebar-primary)]">
              LIVE
            </span>
          </button>
        ) : null}
      </div>

      {/* Scroll area */}
      <nav
        className="min-h-0 flex-1 overflow-y-auto px-3 pb-3"
        aria-label={`${roleLabel} sidebar navigation`}
      >
        {/* Pinned */}
        {favoriteLinks.length > 0 && !searching ? (
          <div className="mb-3">
            <div className="flex items-center justify-between px-1.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--sidebar-section-label)]">
              <span>Pinned</span>
              <span className="tabular-nums opacity-75">{favoriteLinks.length}</span>
            </div>
            <div className="space-y-0.5">
              {favoriteLinks.map((item) => renderItem(item, 0, "pinned"))}
            </div>
          </div>
        ) : null}

        {/* Recent (deduplicated against Pinned) */}
        {!searching && recentLinks.filter((r) => !favorites.includes(r.href)).length > 0 ? (
          <div className="mb-3">
            <div className="flex items-center justify-between px-1.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--sidebar-section-label)]">
              <span>Recent</span>
              <span className="tabular-nums opacity-75">
                {recentLinks.filter((r) => !favorites.includes(r.href)).slice(0, 4).length}
              </span>
            </div>
            <div className="space-y-0.5">
              {recentLinks
                .filter((r) => !favorites.includes(r.href))
                .slice(0, 4)
                .map((item) => (
                  <div
                    key={`recent:${item.href}`}
                    className="group/navrow relative flex min-h-[2rem] items-center rounded-xl transition-colors hover:bg-white/[0.055]"
                  >
                    <Link
                      href={item.href}
                      onClick={isMobile ? onClose : undefined}
                      title={item.label}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-1 text-[12px]",
                        activeHref === item.href
                          ? "font-semibold text-[var(--sidebar-foreground)]"
                          : "font-medium text-[var(--sidebar-item-muted)] group-hover/navrow:text-[var(--sidebar-foreground)]"
                      )}
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--sidebar-primary)]/60" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    </Link>
                    {canFavorite ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          onToggleFavorite(item.href);
                        }}
                        className="mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--sidebar-item-muted)] opacity-0 transition hover:bg-white/[0.08] hover:text-[var(--sidebar-primary)] group-hover/navrow:opacity-100 focus-visible:opacity-100 cursor-pointer"
                        aria-label={`Pin ${item.label}`}
                        title={`Pin ${item.label}`}
                      >
                        <Star className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                ))}
            </div>
          </div>
        ) : null}

        {/* Most Used (deduplicated against Pinned) */}
        {!searching && frequentLinks.filter((f) => !favorites.includes(f.href)).length > 0 ? (
          <div className="mb-3">
            <div className="flex items-center justify-between px-1.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[var(--sidebar-section-label)]">
              <span>Most Used</span>
              <span className="tabular-nums opacity-75">
                {frequentLinks.filter((f) => !favorites.includes(f.href)).slice(0, 4).length}
              </span>
            </div>
            <div className="space-y-0.5">
              {frequentLinks
                .filter((f) => !favorites.includes(f.href))
                .slice(0, 4)
                .map((item) => (
                  <div
                    key={`freq:${item.href}`}
                    className="group/navrow relative flex min-h-[2rem] items-center rounded-xl transition-colors hover:bg-white/[0.055]"
                  >
                    <Link
                      href={item.href}
                      onClick={isMobile ? onClose : undefined}
                      title={`${item.label} (${item.count} visits)`}
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-1 text-[12px]",
                        activeHref === item.href
                          ? "font-semibold text-[var(--sidebar-foreground)]"
                          : "font-medium text-[var(--sidebar-item-muted)] group-hover/navrow:text-[var(--sidebar-foreground)]"
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      <span className="shrink-0 rounded bg-white/[0.07] px-1 py-0.5 text-[9.5px] font-semibold tabular-nums text-[var(--sidebar-section-label)]">
                        {item.count}×
                      </span>
                    </Link>
                    {canFavorite ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          onToggleFavorite(item.href);
                        }}
                        className="mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--sidebar-item-muted)] opacity-0 transition hover:bg-white/[0.08] hover:text-[var(--sidebar-primary)] group-hover/navrow:opacity-100 focus-visible:opacity-100 cursor-pointer"
                        aria-label={`Pin ${item.label}`}
                        title={`Pin ${item.label}`}
                      >
                        <Star className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                ))}
            </div>
          </div>
        ) : null}

        {/* Category accordion */}
        <div className="space-y-1">
          {groups.map((group, index) => {
            const meta = groupMeta[index];
            const GroupIcon = group.icon;
            const anyGroupExplicitlyOpen = groups.some(
              (g) => expandedGroups[g.title] === true
            );
            const open =
              searching ||
              expandedGroups[group.title] === true ||
              (!anyGroupExplicitlyOpen && meta.active);

            return (
              <div
                key={group.title}
                className={cn(
                  "rounded-2xl transition-colors",
                  open
                    ? "bg-white/[0.025] ring-1 ring-inset ring-white/[0.06]"
                    : ""
                )}
              >
                <button
                  type="button"
                  onClick={() => onToggleGroup(group.title, meta.active)}
                  className="flex w-full items-center gap-2.5 rounded-2xl px-2 py-2 text-left transition hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/45 cursor-pointer"
                  aria-expanded={open}
                >
                  <span
                    className={cn(
                      "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset transition-colors",
                      meta.active
                        ? "bg-[linear-gradient(180deg,color-mix(in_oklab,var(--sidebar-primary)_24%,transparent),color-mix(in_oklab,var(--sidebar-primary)_12%,transparent))] text-[var(--sidebar-primary)] ring-[color-mix(in_oklab,var(--sidebar-primary)_42%,transparent)] shadow-[inset_0_1px_1px_color-mix(in_oklab,white_20%,transparent),0_2px_8px_-2px_color-mix(in_oklab,var(--sidebar-primary)_30%,transparent)]"
                        : "bg-white/[0.04] text-[var(--sidebar-item-muted)] ring-white/[0.07]"
                    )}
                  >
                    <GroupIcon className="h-[1rem] w-[1rem]" />
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-[12.5px] font-semibold tracking-tight",
                      meta.active
                        ? "text-[var(--sidebar-foreground)]"
                        : "text-[var(--sidebar-item-muted)]"
                    )}
                  >
                    {group.title}
                  </span>
                  {meta.badgeCount > 0 ? (
                    <span
                      className="inline-flex min-w-[1.2rem] items-center justify-center rounded-full bg-[var(--sidebar-primary)] px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums text-[var(--sidebar-primary-foreground)] shadow-sm"
                      title={`${meta.badgeCount} pending action items in ${group.title}`}
                    >
                      {meta.badgeCount}
                    </span>
                  ) : null}
                  <span
                    className="shrink-0 text-[10.5px] font-medium tabular-nums text-[var(--sidebar-section-label)]"
                    title={`${meta.count} pages in ${group.title}`}
                  >
                    {meta.count}
                  </span>
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 shrink-0 text-[var(--sidebar-item-muted)] transition-transform duration-150",
                      open ? "rotate-0" : "-rotate-90"
                    )}
                  />
                </button>
                <div
                  className={cn(
                    "grid transition-all duration-150 ease-out",
                    open
                      ? "grid-rows-[1fr] opacity-100"
                      : "pointer-events-none grid-rows-[0fr] opacity-0"
                  )}
                >
                  <div className="overflow-hidden">
                    <div className="space-y-0.5 px-1.5 pb-2">
                      {group.items.map((item) =>
                        renderItem(item, 0, group.title)
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {groups.length === 0 ? (
            <div className="rounded-xl bg-white/[0.03] px-3 py-5 text-center text-[12.5px] text-[var(--sidebar-item-muted)]">
              <div>No modules match &ldquo;{navQuery}&rdquo;.</div>
              <button
                type="button"
                onClick={() => onNavQueryChange("")}
                className="mt-2 inline-flex items-center gap-1 rounded-lg bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold text-[var(--sidebar-foreground)] hover:bg-white/[0.1]"
              >
                Clear filter
              </button>
            </div>
          ) : null}
        </div>
      </nav>

      {/* Footer */}
      <div className="shrink-0 border-t border-white/[0.07] px-3 py-2.5">
        {footerSlot}
      </div>
    </div>
  );
}
