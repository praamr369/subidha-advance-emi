"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";

import BusinessSetupLinks from "@/components/admin/business-setup/BusinessSetupLinks";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { cn } from "@/lib/utils";
import type { IdentitySyncStatus } from "@/services/business-setup";

// ============================================================================
// ATOMS — Smallest reusable business UI primitives
// ============================================================================

export type BizTone = "success" | "warning" | "error" | "info" | "neutral";

const PILL_TONE_CLASS: Record<BizTone, string> = {
  success: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300",
  warning: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300",
  error: "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300",
  info: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900 dark:bg-sky-950/30 dark:text-sky-300",
  neutral: "border-border bg-muted text-muted-foreground",
};

export function BizStatusPill({
  label,
  tone = "neutral",
  icon,
  className,
}: {
  label: string;
  tone?: BizTone;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold leading-none",
        PILL_TONE_CLASS[tone],
        className
      )}
    >
      {icon}
      {label}
    </span>
  );
}

export function BizMonoValue({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("font-mono tabular-nums tracking-tight", className)}>
      {children}
    </span>
  );
}

export function BizFieldLabel({
  htmlFor,
  children,
  required = false,
  hint,
  className,
}: {
  htmlFor?: string;
  children: ReactNode;
  required?: boolean;
  hint?: string;
  className?: string;
}) {
  return (
    <div className={cn("space-y-0.5", className)}>
      <label
        htmlFor={htmlFor}
        className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground"
      >
        {children}
        {required ? <span className="ml-0.5 text-destructive">*</span> : null}
      </label>
      {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

// ============================================================================
// MOLECULES — Combinations of atoms representing clear business concepts
// ============================================================================

export function BizFieldTile({
  label,
  value,
  mono = false,
  className,
}: {
  label: string;
  value?: string | number | boolean | null;
  mono?: boolean;
  className?: string;
}) {
  const display =
    value === undefined || value === null || value === ""
      ? "—"
      : typeof value === "boolean"
        ? value
          ? "Yes"
          : "No"
        : String(value);

  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border border-border/70 bg-muted/20 px-3 py-2",
        className
      )}
    >
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="mt-0.5 break-words text-sm font-semibold text-foreground">
        {mono ? <BizMonoValue>{display}</BizMonoValue> : display}
      </div>
    </div>
  );
}

export function BizStatTile({
  label,
  value,
  sublabel,
  tone = "neutral",
}: {
  label: string;
  value: ReactNode;
  sublabel?: string;
  tone?: BizTone;
}) {
  const valueTone: Record<BizTone, string> = {
    success: "text-emerald-700 dark:text-emerald-400",
    warning: "text-amber-700 dark:text-amber-400",
    error: "text-red-700 dark:text-red-400",
    info: "text-sky-700 dark:text-sky-400",
    neutral: "text-foreground",
  };
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className={cn("mt-1 text-xl font-black tracking-tight", valueTone[tone])}>
        {value}
      </div>
      {sublabel ? (
        <div className="mt-0.5 text-xs text-muted-foreground">{sublabel}</div>
      ) : null}
    </div>
  );
}

export function BizAlertBanner({
  tone = "info",
  title,
  message,
  action,
  className,
}: {
  tone?: Exclude<BizTone, "neutral">;
  title?: string;
  message: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const Icon =
    tone === "success"
      ? CheckCircle2
      : tone === "warning"
        ? AlertTriangle
        : tone === "error"
          ? XCircle
          : Info;

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs",
        PILL_TONE_CLASS[tone],
        className
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0 space-y-0.5">
          {title ? <div className="font-bold">{title}</div> : null}
          <div className="leading-relaxed opacity-95">{message}</div>
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function BizActionTile({
  title,
  description,
  href,
  badge,
  badgeTone = "neutral",
}: {
  title: string;
  description: string;
  href: string;
  badge?: string;
  badgeTone?: BizTone;
}) {
  return (
    <Link
      href={href}
      className="group flex flex-col rounded-xl border border-border bg-card p-5 shadow-xs transition hover:border-ring hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-base font-semibold text-card-foreground group-hover:text-primary">
          {title}
        </h3>
        {badge ? <BizStatusPill label={badge} tone={badgeTone} className="shrink-0 px-2 py-0.5 text-[10px]" /> : null}
      </div>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
    </Link>
  );
}

// ============================================================================
// ORGANISMS — Self-contained business sections composed from molecules
// ============================================================================

export function BizFieldGrid({
  columns = 4,
  children,
  className,
}: {
  columns?: 2 | 3 | 4;
  children: ReactNode;
  className?: string;
}) {
  const colCls =
    columns === 2
      ? "grid gap-3 lg:grid-cols-2"
      : columns === 3
        ? "grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        : "grid gap-3 sm:grid-cols-2 lg:grid-cols-4";
  return <div className={cn(colCls, className)}>{children}</div>;
}

export function BizSectionCard({
  title,
  description,
  icon,
  actions,
  children,
  className,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "space-y-4 rounded-xl border border-border bg-card p-5 shadow-sm",
        className
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold text-card-foreground">
            {icon}
            <span>{title}</span>
          </h2>
          {description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-3">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function BizIdentitySyncBanner({
  status,
  syncing = false,
  onSync,
}: {
  status?: IdentitySyncStatus | null;
  syncing?: boolean;
  onSync?: () => void;
}) {
  if (!status) return null;
  if (status.in_sync) {
    return (
      <BizAlertBanner
        tone="success"
        message="Identity Sync OK: Business Profile, Public Site, and Print Branding are aligned."
      />
    );
  }
  const preview = status.mismatches
    .slice(0, 4)
    .map((m) => `${m.label}${m.is_missing ? " (missing)" : " (differs)"}`)
    .join(", ");
  const extra = status.mismatch_count > 4 ? ` +${status.mismatch_count - 4} more` : "";
  return (
    <BizAlertBanner
      tone="warning"
      title={`3-Way Identity Drift Detected (${status.mismatch_count} field${status.mismatch_count === 1 ? "" : "s"})`}
      message={`${preview}${extra}`}
      action={
        onSync ? (
          <button
            type="button"
            disabled={syncing}
            onClick={onSync}
            className="rounded-lg border border-amber-400 bg-background px-3 py-1.5 text-xs font-bold text-foreground transition hover:bg-muted disabled:opacity-50"
          >
            {syncing ? "Syncing..." : "Sync Missing Fields"}
          </button>
        ) : undefined
      }
    />
  );
}

// ============================================================================
// TEMPLATE — Unified Admin Business Workspace Shell
// ============================================================================

type ShellAction = {
  href?: string;
  onClick?: () => void;
  label: string;
  variant?: "primary" | "secondary";
};

export function BizWorkspaceTemplate({
  eyebrow = "Settings & Business Hub",
  title,
  subtitle,
  breadcrumbs,
  actions,
  statusBadge,
  showQuickTabs = true,
  identitySyncStatus,
  syncingIdentity,
  onSyncIdentity,
  children,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  breadcrumbs: Array<{ label: string; href?: string }>;
  actions?: ShellAction[];
  statusBadge?: { label: string; tone: "info" | "success" | "warning" | "danger" };
  showQuickTabs?: boolean;
  identitySyncStatus?: IdentitySyncStatus | null;
  syncingIdentity?: boolean;
  onSyncIdentity?: () => void;
  children: ReactNode;
}) {
  return (
    <ERPPageShell
      eyebrow={eyebrow}
      title={title}
      subtitle={subtitle}
      breadcrumbs={breadcrumbs}
      actions={actions}
      statusBadge={statusBadge}
    >
      <div className="space-y-5">
        {showQuickTabs ? <BusinessSetupLinks /> : null}
        {identitySyncStatus ? (
          <BizIdentitySyncBanner
            status={identitySyncStatus}
            syncing={syncingIdentity}
            onSync={onSyncIdentity}
          />
        ) : null}
        {children}
      </div>
    </ERPPageShell>
  );
}
