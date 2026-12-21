"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type Props = {
  title: string;
  subtitle?: string;
  backHref?: string;
  backLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  noPad?: boolean;
};

export default function CustomerPageShell({
  title,
  subtitle,
  backHref,
  backLabel,
  actions,
  children,
  className,
  noPad,
}: Props) {
  return (
    <div className={cn("min-h-screen bg-background", className)}>
      {/* Page header */}
      <div className="border-b border-border bg-background/95 px-4 pt-4 pb-3 sm:px-6 lg:px-4">
        {backHref ? (
          <Link
            href={backHref}
            className="mb-1.5 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-bold text-muted-foreground transition-colors hover:text-foreground active:bg-muted/60 touch-manipulation -ml-1"
          >
            <ArrowLeft className="size-4" />
            {backLabel ?? "Back"}
          </Link>
        ) : null}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-foreground leading-snug break-words">{title}</h1>
            {subtitle ? (
              <p className="mt-0.5 text-xs font-medium text-muted-foreground leading-relaxed break-words">{subtitle}</p>
            ) : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{actions}</div> : null}
        </div>
      </div>

      {/* Page content */}
      <div className={cn("min-w-0 overflow-x-clip", noPad ? "" : "px-3.5 py-4 sm:px-4")}>{children}</div>
    </div>
  );
}

/* Stat tile for the mobile summary row */
export function CPageStat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: ReactNode;
  tone?: "default" | "success" | "warning" | "danger" | "info";
}) {
  const valueColor = {
    default: "text-foreground",
    success: "text-emerald-700 dark:text-emerald-400",
    warning: "text-amber-700 dark:text-amber-400",
    danger: "text-red-700 dark:text-red-400",
    info: "text-blue-700 dark:text-blue-400",
  }[tone];

  return (
    <div className="min-w-0 flex-1 rounded-2xl border border-border bg-card p-3 sm:p-3.5 shadow-xs">
      <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-muted-foreground leading-tight break-words">{label}</p>
      <p className={cn("mt-1 text-base sm:text-lg font-black leading-tight tabular-nums break-words tracking-tight", valueColor)}>{value}</p>
    </div>
  );
}

/* Row of stat tiles */
export function CPageStats({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap pb-1">{children}</div>;
}

/* Section divider with label */
export function CPageSection({
  title,
  action,
  children,
  className,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mt-4", className)}>
      {title ? (
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-foreground">{title}</h2>
          {action ? <div className="text-xs">{action}</div> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}

/* Mobile pill tab bar */
export function CPageTabs<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: { value: T; label: string; count?: number }[];
  active: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1 [-webkit-overflow-scrolling:touch] [scrollbar-width:none]">
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          onClick={() => onChange(t.value)}
          className={cn(
            "shrink-0 rounded-full px-4 py-2 min-h-[38px] text-xs font-bold transition active:scale-95 touch-manipulation",
            active === t.value
              ? "bg-primary text-primary-foreground shadow-xs"
              : "bg-muted text-muted-foreground hover:text-foreground"
          )}
        >
          {t.label}
          {t.count !== undefined ? (
            <span className="ml-1 opacity-75">({t.count})</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/* Card wrapper for list items */
export function CPageCard({
  children,
  className,
  onClick,
  href,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
  href?: string;
}) {
  const base = cn(
    "rounded-2xl border border-border bg-card p-4 shadow-sm transition",
    (onClick ?? href) && "active:bg-muted/40 cursor-pointer hover:shadow-md",
    className
  );

  if (href) {
    return (
      <Link href={href} className={base}>
        {children}
      </Link>
    );
  }

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cn(base, "w-full text-left")}>
        {children}
      </button>
    );
  }

  return <div className={base}>{children}</div>;
}
