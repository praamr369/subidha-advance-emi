"use client";

import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Clock, Search, Star, X } from "lucide-react";

import { cn } from "@/lib/utils";

export type SidebarFlyoutItem = {
  label: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  disabled?: boolean;
  badgeSource?: string;
  children?: SidebarFlyoutItem[];
};

type SidebarHoverCardAction = {
  label: string;
  href: string;
};

type SidebarHoverCardProps = {
  title: string;
  icon?: ComponentType<{ className?: string }>;
  anchorRect: DOMRect | null;
  items: SidebarFlyoutItem[];
  activeHref: string | null;
  badges?: Record<string, number>;
  counts?: Array<{ label: string; value: number }>;
  favorites?: string[];
  onToggleFavorite?: (href: string) => void;
  canFavorite?: boolean;
  recentRoutes?: SidebarHoverCardAction[];
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onClose?: () => void;
  onNavigate?: () => void;
  pinned?: boolean;
};

function flattenFlyoutItems(items: SidebarFlyoutItem[]): SidebarFlyoutItem[] {
  return items.flatMap((item) =>
    item.children?.length ? [item, ...flattenFlyoutItems(item.children)] : [item]
  );
}

function filterFlyoutItems(items: SidebarFlyoutItem[], query: string): SidebarFlyoutItem[] {
  const result: SidebarFlyoutItem[] = [];
  for (const item of items) {
    const selfMatch =
      item.label.toLowerCase().includes(query) || item.href.toLowerCase().includes(query);
    const children = item.children ? filterFlyoutItems(item.children, query) : undefined;
    if (selfMatch || (children && children.length > 0)) {
      result.push({ ...item, children });
    }
  }
  return result;
}

export default function SidebarHoverCard({
  title,
  icon: TitleIcon,
  anchorRect,
  items,
  activeHref,
  badges = {},
  counts = [],
  favorites = [],
  onToggleFavorite,
  canFavorite = false,
  recentRoutes = [],
  onMouseEnter,
  onMouseLeave,
  onClose,
  onNavigate,
  pinned = false,
}: SidebarHoverCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [expandedChildren, setExpandedChildren] = useState<Record<string, boolean>>({});

  const normalizedFilter = filterQuery.trim().toLowerCase();
  const totalFlatCount = useMemo(
    () => flattenFlyoutItems(items).filter((i) => !i.children?.length).length,
    [items]
  );
  const showFilterInput = items.length >= 7 || totalFlatCount >= 8;

  const visibleItems = useMemo(() => {
    if (!normalizedFilter) return items;
    return filterFlyoutItems(items, normalizedFilter);
  }, [items, normalizedFilter]);

  useLayoutEffect(() => {
    const panel = cardRef.current;
    if (!panel || !anchorRect || typeof window === "undefined") return;
    const panelHeight = panel.offsetHeight || 360;
    const panelWidth = panel.offsetWidth || 304;
    const margin = 12;
    const maxTop = Math.max(margin, window.innerHeight - panelHeight - margin);
    const desiredTop = Math.max(margin, Math.min(anchorRect.top - 8, maxTop));
    const maxLeft = Math.max(margin, window.innerWidth - panelWidth - margin);
    const desiredLeft = Math.min(anchorRect.right + 10, maxLeft);
    panel.style.top = `${desiredTop}px`;
    panel.style.left = `${desiredLeft}px`;
  }, [anchorRect, visibleItems.length, counts.length, recentRoutes.length, expandedChildren]);

  useEffect(() => {
    if (!onClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (typeof document === "undefined" || !anchorRect) {
    return null;
  }

  function renderFlyoutRow(item: SidebarFlyoutItem, depth = 0): ReactNode {
    const Icon = item.icon;
    const active = item.href === activeHref;
    const hasChildren = Boolean(item.children?.length);
    const childActive = hasChildren
      ? flattenFlyoutItems(item.children!).some((c) => c.href === activeHref)
      : false;
    const itemKey = `${item.href}:${item.label}:${depth}`;
    const isExpanded =
      hasChildren &&
      (normalizedFilter.length > 0 ||
        childActive ||
        (expandedChildren[itemKey] ?? false));
    const badgeCount = item.badgeSource ? badges[item.badgeSource] ?? 0 : 0;
    const isFav = favorites.includes(item.href);

    if (item.disabled) {
      return (
        <div
          key={itemKey}
          className="flex min-h-[2rem] items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--sidebar-item-muted)] opacity-50"
          aria-disabled="true"
          title="Not available yet"
          style={depth > 0 ? { paddingLeft: `${0.625 + depth * 0.75}rem` } : undefined}
        >
          <Icon className="h-[0.95rem] w-[0.95rem] shrink-0" />
          <span className="truncate">{item.label}</span>
        </div>
      );
    }

    return (
      <div key={itemKey} className="space-y-0.5">
        <div
          className={cn(
            "group/flyrow relative flex min-h-[2.05rem] items-center rounded-lg transition-colors",
            active
              ? "bg-[linear-gradient(180deg,color-mix(in_oklab,var(--sidebar-primary)_22%,transparent),color-mix(in_oklab,var(--sidebar-primary)_11%,transparent))] ring-1 ring-inset ring-[color-mix(in_oklab,var(--sidebar-primary)_40%,transparent)]"
              : childActive
                ? "bg-white/[0.05]"
                : "hover:bg-white/[0.06]"
          )}
        >
          {active ? (
            <span
              className="absolute left-1 top-1/2 h-3.5 w-[3px] -translate-y-1/2 rounded-full bg-[var(--sidebar-primary)]"
              aria-hidden
            />
          ) : null}
          <Link
            href={item.href}
            onClick={() => {
              onNavigate?.();
              onClose?.();
            }}
            role="menuitem"
            aria-current={active ? "page" : undefined}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-ring)]/50"
            style={depth > 0 ? { paddingLeft: `${0.625 + depth * 0.75}rem` } : undefined}
          >
            <Icon
              className={cn(
                "h-[0.95rem] w-[0.95rem] shrink-0 transition-colors",
                active || childActive
                  ? "text-[var(--sidebar-primary)]"
                  : "text-[var(--sidebar-item-muted)] group-hover/flyrow:text-[var(--sidebar-foreground)]"
              )}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[12.5px]",
                active
                  ? "font-semibold text-[var(--sidebar-foreground)]"
                  : "font-medium text-[var(--sidebar-item-muted)] group-hover/flyrow:text-[var(--sidebar-foreground)]"
              )}
            >
              {item.label}
            </span>
          </Link>

          {badgeCount > 0 ? (
            <span className="mr-1 inline-flex min-w-[1.2rem] items-center justify-center rounded-full bg-[var(--sidebar-primary)] px-1.5 py-0.5 text-[10px] font-bold leading-none text-[var(--sidebar-primary-foreground)]">
              {badgeCount}
            </span>
          ) : null}

          {hasChildren ? (
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setExpandedChildren((prev) => ({
                  ...prev,
                  [itemKey]: !isExpanded,
                }));
              }}
              className="mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)]"
              aria-label={isExpanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
              aria-expanded={isExpanded}
            >
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform duration-150",
                  isExpanded ? "rotate-0" : "-rotate-90"
                )}
              />
            </button>
          ) : canFavorite && onToggleFavorite ? (
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onToggleFavorite(item.href);
              }}
              className={cn(
                "mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-primary)]",
                isFav
                  ? "opacity-100 text-[var(--sidebar-primary)]"
                  : "opacity-0 group-hover/flyrow:opacity-100 focus-visible:opacity-100"
              )}
              aria-label={isFav ? "Remove pin" : "Pin to favorites"}
              title={isFav ? "Pinned" : "Pin"}
            >
              <Star
                className={cn(
                  "h-3.5 w-3.5",
                  isFav ? "fill-[var(--sidebar-primary)]" : ""
                )}
              />
            </button>
          ) : null}
        </div>

        {hasChildren && isExpanded ? (
          <div className="ml-3 space-y-0.5 border-l border-white/[0.1] pl-1.5">
            {item.children!.map((child) => renderFlyoutRow(child, depth + 1))}
          </div>
        ) : null}
      </div>
    );
  }

  return createPortal(
    <div
      ref={cardRef}
      data-sidebar-flyout="true"
      role="menu"
      aria-label={`${title} navigation`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{ position: "fixed" }}
      className={cn(
        "z-[160] w-[19rem] rounded-2xl border border-[var(--sidebar-rail-border)]/90 text-[var(--sidebar-foreground)]",
        "bg-[linear-gradient(180deg,color-mix(in_oklab,var(--sidebar-surface-alt)_86%,black_14%),color-mix(in_oklab,var(--sidebar-surface)_92%,black_8%))]",
        "shadow-[0_24px_60px_-18px_rgba(0,0,0,0.65),0_0_0_1px_rgba(255,255,255,0.05)] backdrop-blur-xl",
        "animate-in fade-in-0 duration-100"
      )}
    >
      {/* Invisible hover bridge on the left edge so moving cursor from rail to card never drops hover */}
      <div
        aria-hidden
        className="absolute -left-3.5 top-0 h-full w-3.5 bg-transparent"
      />

      {/* Header */}
      <div className="flex items-center gap-2.5 border-b border-white/[0.08] px-3 py-2.5">
        {TitleIcon ? (
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--sidebar-primary)]/15 text-[var(--sidebar-primary)] ring-1 ring-inset ring-[var(--sidebar-primary)]/30">
            <TitleIcon className="h-4 w-4" />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold tracking-tight text-[var(--sidebar-foreground)]">
            {title}
          </div>
          <div className="text-[10.5px] font-medium text-[var(--sidebar-section-label)]">
            {totalFlatCount} {totalFlatCount === 1 ? "page" : "pages"}
            {pinned ? " · Pinned open" : ""}
          </div>
        </div>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--sidebar-item-muted)] transition hover:bg-white/[0.08] hover:text-[var(--sidebar-foreground)]"
            aria-label={`Close ${title} menu`}
            title="Close (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {/* Live operational counts if any */}
      {counts.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 border-b border-white/[0.06] px-3 py-2">
          {counts.map((count) => (
            <div
              key={count.label}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-2 py-1 ring-1 ring-inset ring-white/[0.07]"
            >
              <span className="text-[10px] font-medium uppercase tracking-wider text-[var(--sidebar-section-label)]">
                {count.label}
              </span>
              <span className="text-[11px] font-bold tabular-nums text-[var(--sidebar-primary)]">
                {count.value}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {/* Inline filter for larger modules */}
      {showFilterInput ? (
        <div className="border-b border-white/[0.06] px-2.5 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sidebar-item-muted)]" />
            <input
              type="search"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              placeholder={`Filter ${title}...`}
              aria-label={`Filter ${title}`}
              className="h-8 w-full rounded-lg bg-white/[0.05] pl-8 pr-7 text-[12px] text-[var(--sidebar-foreground)] ring-1 ring-inset ring-white/[0.08] placeholder:text-[var(--sidebar-item-muted)]/75 focus:outline-none focus:ring-2 focus:ring-[var(--sidebar-ring)]/45"
            />
            {filterQuery ? (
              <button
                type="button"
                onClick={() => setFilterQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--sidebar-item-muted)] hover:text-[var(--sidebar-foreground)]"
                aria-label="Clear filter"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Scrollable dropdown items */}
      <div className="max-h-[min(64vh,28rem)] overflow-y-auto p-1.5 space-y-0.5">
        {visibleItems.length > 0 ? (
          visibleItems.map((item) => renderFlyoutRow(item))
        ) : (
          <div className="px-3 py-5 text-center text-xs text-[var(--sidebar-item-muted)]">
            No pages match &ldquo;{filterQuery}&rdquo;
          </div>
        )}
      </div>

      {/* Recent quick links */}
      {recentRoutes.length > 0 && !normalizedFilter ? (
        <div className="border-t border-white/[0.07] px-2.5 py-2">
          <div className="mb-1 flex items-center gap-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--sidebar-section-label)]">
            <Clock className="h-3 w-3" />
            <span>Recent</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {recentRoutes.slice(0, 3).map((route) => (
              <Link
                key={route.href}
                href={route.href}
                onClick={() => {
                  onNavigate?.();
                  onClose?.();
                }}
                className="max-w-[8.5rem] truncate rounded-md bg-white/[0.05] px-2 py-1 text-[11px] font-medium text-[var(--sidebar-item-muted)] ring-1 ring-inset ring-white/[0.06] transition hover:bg-white/[0.1] hover:text-[var(--sidebar-foreground)]"
                title={route.label}
              >
                {route.label}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
    </div>,
    document.body
  );
}
