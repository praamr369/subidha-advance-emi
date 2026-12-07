"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

import type { NavigationRole } from "@/config/navigation";
import { cn } from "@/lib/utils";
import { businessSetupKeys } from "@/lib/query-keys";
import { ROUTES } from "@/lib/routes";
import {
  getSetupChecklist,
  type SetupChecklistItem,
} from "@/services/business-setup";

type WorkflowScope = {
  label: string;
  pathPrefix: string;
};

const ADMIN_SENSITIVE_SCOPES: WorkflowScope[] = [
  { label: "Admin dashboard", pathPrefix: ROUTES.admin.dashboard },
  { label: "Subscriptions", pathPrefix: ROUTES.admin.subscriptions },
  { label: "Product requests", pathPrefix: ROUTES.admin.subscriptionRequests },
  { label: "Payments", pathPrefix: ROUTES.admin.payments },
  { label: "Finance collection", pathPrefix: ROUTES.admin.financeCollect },
  { label: "Billing", pathPrefix: ROUTES.admin.billing },
  { label: "Lucky draws", pathPrefix: ROUTES.admin.luckyDraws },
  { label: "Products", pathPrefix: ROUTES.admin.products },
  { label: "Batches", pathPrefix: ROUTES.admin.batches },
];

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return "Unable to verify business setup readiness right now.";
}

function isAdminBusinessSetupPage(pathname: string): boolean {
  return pathname.startsWith(ROUTES.admin.settingsBusinessSetup);
}

function resolveAdminScope(pathname: string): WorkflowScope | null {
  if (isAdminBusinessSetupPage(pathname)) {
    return null;
  }

  const exactDashboard = pathname === ROUTES.admin.dashboard;
  if (exactDashboard) {
    return ADMIN_SENSITIVE_SCOPES[0];
  }

  return (
    ADMIN_SENSITIVE_SCOPES.find((scope) => {
      if (scope.pathPrefix === ROUTES.admin.dashboard) return false;
      return pathname === scope.pathPrefix || pathname.startsWith(`${scope.pathPrefix}/`);
    }) ?? null
  );
}

function isCashierSensitivePath(pathname: string): boolean {
  return (
    pathname === ROUTES.cashier.collect ||
    pathname.startsWith(`${ROUTES.cashier.collect}/`) ||
    pathname === ROUTES.cashier.payments ||
    pathname.startsWith(`${ROUTES.cashier.payments}/`)
  );
}

function isMissingRequiredItem(item: SetupChecklistItem): boolean {
  return item.level === "required" && item.status !== "complete";
}

export default function BusinessSetupWorkflowBanner({
  role,
  pathname,
}: {
  role: NavigationRole;
  pathname: string;
}) {
  const [minimized, setMinimized] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const adminScope = role === "ADMIN" ? resolveAdminScope(pathname) : null;
  const showCashierBanner = role === "CASHIER" && isCashierSensitivePath(pathname);
  const shouldFetchChecklist = Boolean(adminScope);

  const checklistQuery = useQuery({
    queryKey: businessSetupKeys.checklist(),
    queryFn: getSetupChecklist,
    enabled: shouldFetchChecklist,
  });

  const checklist = checklistQuery.data ?? null;
  const loading = shouldFetchChecklist && checklistQuery.isPending;
  const error = checklistQuery.error ? toErrorMessage(checklistQuery.error) : null;

  const missingRequiredItems = useMemo(() => {
    if (!checklist || !Array.isArray(checklist.items)) return [];
    return checklist.items.filter(isMissingRequiredItem);
  }, [checklist]);

  if (showCashierBanner) {
    return (
      <section
        className="pointer-events-none fixed bottom-[calc(3.25rem+env(safe-area-inset-bottom,0px))] left-2 right-2 z-50 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 shadow-xl sm:bottom-12 sm:left-auto sm:right-4 sm:w-[calc(100%-2rem)] sm:max-w-sm [&>*]:pointer-events-auto"
        data-testid="business-setup-readiness-banner"
      >
        <div className="text-sm font-semibold">Counter pre-flight reminder</div>
        <div className="mt-1 flex flex-col gap-1 text-sm leading-6">
          <p>If counter collection or receipt workflows look incomplete,</p>
          <p>pause live posting and ask admin to verify the business setup checklist before continuing operations.</p>
        </div>
      </section>
    );
  }

  if (!adminScope) {
    return null;
  }

  if (loading) {
    return null;
  }

  if (error) {
    return (
      <section
        className="pointer-events-none fixed bottom-[calc(3.25rem+env(safe-area-inset-bottom,0px))] left-2 right-2 z-50 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 shadow-xl sm:bottom-12 sm:left-auto sm:right-4 sm:w-[calc(100%-2rem)] sm:max-w-sm [&>*]:pointer-events-auto"
        data-testid="business-setup-readiness-banner"
      >
        <div className="text-sm font-semibold">Setup readiness could not be verified</div>
        <p className="mt-1 text-sm leading-6">{error}</p>
        <div className="mt-2 flex flex-wrap gap-3">
          <button
            type="button"
            className="text-sm font-medium underline"
            onClick={() => void checklistQuery.refetch()}
          >
            Retry check
          </button>
          <Link className="text-sm font-medium underline" href={ROUTES.admin.settingsBusinessSetupChecklist}>
            Open checklist
          </Link>
        </div>
      </section>
    );
  }

  if (!checklist || checklist.is_ready_for_go_live) {
    return null;
  }

  if (minimized) {
    return (
      <button
        type="button"
        onClick={() => setMinimized(false)}
        className="fixed bottom-[calc(3.25rem+env(safe-area-inset-bottom,0px))] right-2 z-[35] inline-flex items-center gap-2 rounded-full border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 shadow-lg transition hover:bg-amber-100 sm:bottom-12 sm:right-4"
        title="Setup incomplete for live operations. Click to expand."
      >
        <span className="size-2 rounded-full bg-amber-500 animate-pulse" />
        Setup Incomplete
      </button>
    );
  }

  const topMissingItems = missingRequiredItems.slice(0, 3);
  const primaryActionHref = topMissingItems[0]?.route || ROUTES.admin.settingsBusinessSetupChecklist;

  return (
    <>
      {!mobileExpanded && (
        <button
          type="button"
          onClick={() => setMobileExpanded(true)}
          className="fixed bottom-[calc(3.25rem+env(safe-area-inset-bottom,0px))] right-2 z-[35] inline-flex items-center gap-2 rounded-full border border-amber-300 bg-amber-50/95 px-3 py-1.5 text-xs font-semibold text-amber-900 shadow-lg backdrop-blur-xs transition hover:bg-amber-100 sm:hidden"
          title="Setup incomplete for live operations. Tap for details."
        >
          <span className="size-2 rounded-full bg-amber-500 animate-pulse" />
          Setup Notice
        </button>
      )}
      <section
        className={cn(
          "pointer-events-none fixed bottom-[calc(3.25rem+env(safe-area-inset-bottom,0px))] left-2 right-2 z-[36] max-h-[60dvh] overflow-y-auto rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 shadow-xl sm:bottom-12 sm:left-auto sm:right-4 sm:block sm:w-[calc(100%-2rem)] sm:max-w-md [&>*]:pointer-events-auto",
          mobileExpanded ? "block" : "hidden sm:block"
        )}
        data-testid="business-setup-readiness-banner"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-semibold">Setup incomplete for live operations</div>
          <button
            type="button"
            onClick={() => {
              setMobileExpanded(false);
              setMinimized(true);
            }}
            className="rounded p-1 text-amber-800/70 hover:bg-amber-200/60 hover:text-amber-950 transition"
            title="Minimize notification"
          >
            <ChevronDown className="size-4" />
          </button>
        </div>
        <div className="mt-1 flex flex-col gap-1 text-sm leading-6">
          <p>{adminScope.label} is available, but required first-run setup is still incomplete.</p>
          <p>Proceed carefully for review, and complete blockers before live financial posting.</p>
        </div>

        {topMissingItems.length > 0 ? (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            {topMissingItems.map((item) => (
              <li key={item.key}>{item.label}</li>
            ))}
          </ul>
        ) : null}

        <div className="mt-3 flex flex-wrap gap-3">
          <Link
            href={primaryActionHref}
            className="inline-flex items-center rounded-lg border border-amber-400 bg-card px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100"
          >
            Resolve top blocker
          </Link>
          <Link
            href={ROUTES.admin.settingsBusinessSetupChecklist}
            className="inline-flex items-center rounded-lg border border-amber-400 bg-card px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100"
          >
            Open setup checklist
          </Link>
        </div>
      </section>
    </>
  );
}
