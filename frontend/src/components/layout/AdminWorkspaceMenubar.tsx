"use client";

import Link from "next/link";
import { AppWindow, BookOpen, Check, CircleHelp, MessageCircle, Plus, Settings, ShieldCheck } from "lucide-react";

import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarTrigger,
} from "@/components/ui/menubar";
import type { NavigationRole } from "@/config/navigation";
import type { WorkflowId } from "@/config/workflows";
import { ROUTES } from "@/lib/routes";
import { openWhatsAppDirectModal } from "@/components/whatsapp/WhatsAppDirectSenderModal";
import { openAdminHelp } from "@/components/admin/help/AdminHelpDrawer";
import { openEodReconciliationDrawer } from "@/components/admin/finance/EodReconciliationDrawer";
import { useAdminWorkspaceDock } from "@/components/layout/AdminWorkspaceDockContext";
import { useWorkflowLauncher } from "@/components/workflows/WorkflowProvider";

export type AdminMenubarQuickAction = {
  key: string;
  label: string;
  title: string;
  href: string;
  workflowId?: WorkflowId;
};

type AdminWorkspaceMenubarProps = {
  role: NavigationRole;
  onOpenCommandPalette: () => void;
  onOpenQuickActions: () => void;
  quickCreateActions?: AdminMenubarQuickAction[];
};

/** Admin-only macOS-style menubar strip for non-destructive navigation accelerators. */
export default function AdminWorkspaceMenubar({
  role,
  onOpenCommandPalette,
  onOpenQuickActions,
  quickCreateActions = [],
}: AdminWorkspaceMenubarProps) {
  const { openWorkflow } = useWorkflowLauncher();
  const {
    windows,
    openInDock,
    restoreWindow,
    tileWindows,
    minimizeAll,
    restoreAll,
    closeAll,
    lastClosedWindow,
    reopenLastClosed,
    isAutoHideChrome,
    toggleAutoHideChrome,
  } = useAdminWorkspaceDock();

  if (role !== "ADMIN") {
    return null;
  }

  return (
    <Menubar className="hidden h-9 rounded-none border-b border-[var(--topbar-border)] bg-[linear-gradient(180deg,color-mix(in_oklab,var(--topbar-control)_92%,white_8%),color-mix(in_oklab,var(--topbar-control)_82%,var(--surface-muted)_18%))] px-2 py-0.5 lg:flex items-center justify-between gap-2">
      <div className="flex shrink-0 items-center">
      {/* File — create & collect shortcuts */}
      <MenubarMenu>
        <MenubarTrigger className="px-2 py-1">File</MenubarTrigger>
        <MenubarContent align="start">
          <MenubarItem asChild>
            <Link href={`${ROUTES.admin.customers}/create`}>New Customer…</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href="/admin/pim/products/create">New Product / PIM…</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.subscriptionsAdvanceEmiCreate}>New Contract…</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.billingDirectSaleCreate}>New Direct Sale…</Link>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem asChild>
            <Link href={ROUTES.admin.financeCollect}>Collect Payment</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.deliveryCreate}>New Delivery</Link>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem
            onClick={() => openEodReconciliationDrawer()}
            className="gap-2 text-primary font-medium cursor-pointer"
          >
            <ShieldCheck className="size-3.5 text-primary" />
            1-Click Solopreneur EOD Close…
          </MenubarItem>
          <MenubarItem
            onClick={() => openWhatsAppDirectModal()}
            className="gap-2 text-emerald-700 dark:text-emerald-400 font-medium"
          >
            <MessageCircle className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            WhatsApp Direct (No save needed)…
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>

      {/* View — palette, quick actions & desktop density */}
      <MenubarMenu>
        <MenubarTrigger className="px-2 py-1">View</MenubarTrigger>
        <MenubarContent align="start">
          <MenubarItem onClick={() => onOpenCommandPalette()} className="justify-between gap-8">
            Command palette
            <span className="shrink-0 rounded border border-border bg-[var(--surface-card-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              Ctrl K
            </span>
          </MenubarItem>
          <MenubarItem onClick={() => onOpenQuickActions()}>Quick actions panel</MenubarItem>
          <MenubarSeparator />
          <MenubarItem onClick={() => toggleAutoHideChrome()} className="justify-between gap-8 cursor-pointer">
            <span className="flex items-center gap-2">
              {isAutoHideChrome && <Check className="size-3.5 text-primary" />}
              <span>Distraction-Free Auto-Hide</span>
            </span>
            <span className="shrink-0 rounded border border-border bg-[var(--surface-card-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground font-mono">
              Alt Z
            </span>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem asChild>
            <Link href={ROUTES.admin.dashboard}>Dashboard overview</Link>
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>

      {/* Go — jump to key module hubs */}
      <MenubarMenu>
        <MenubarTrigger className="px-2 py-1">Go</MenubarTrigger>
        <MenubarContent align="start">
          <MenubarItem asChild>
            <Link href={ROUTES.admin.accounting}>Accounting</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.billing}>Sales &amp; Billing</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.crm}>CRM</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.hr}>HR</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.inventory}>Inventory</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.delivery}>Delivery</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.manufacturing}>Manufacturing</Link>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem asChild>
            <Link href={ROUTES.admin.customers}>Customers</Link>
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>

      {/* Window — Multi-window Workspace Dock controls */}
      <MenubarMenu>
        <MenubarTrigger className="gap-1 px-2 py-1 font-medium">
          <AppWindow className="size-3.5 shrink-0" aria-hidden />
          Window
          {windows.length > 0 && (
            <span className="ml-1 rounded-full bg-primary/20 px-1.5 py-0.2 text-[9px] font-bold text-primary">
              {windows.length}
            </span>
          )}
        </MenubarTrigger>
        <MenubarContent align="start" className="min-w-60">
          <MenubarItem
            onClick={() => openInDock(ROUTES.admin.customers)}
            className="justify-between cursor-pointer"
          >
            <span>New Workspace Window…</span>
            <span className="text-[10px] text-muted-foreground font-mono">Alt W</span>
          </MenubarItem>
          <MenubarItem
            onClick={() => tileWindows("horizontal")}
            disabled={windows.length < 2}
            className="cursor-pointer"
          >
            Tile Windows Side-by-Side (50/50)
          </MenubarItem>
          <MenubarItem
            onClick={() => minimizeAll()}
            disabled={windows.length === 0}
            className="justify-between cursor-pointer"
          >
            <span>Show Dashboard (Minimize All)</span>
            <span className="text-[10px] text-muted-foreground font-mono">Alt D</span>
          </MenubarItem>
          <MenubarItem
            onClick={() => restoreAll()}
            disabled={windows.length === 0}
            className="cursor-pointer"
          >
            Restore All Windows
          </MenubarItem>
          <MenubarItem
            onClick={() => closeAll()}
            disabled={windows.length === 0}
            className="text-red-600 focus:text-red-600 cursor-pointer"
          >
            Close All Windows
          </MenubarItem>
          {lastClosedWindow && (
            <MenubarItem
              onClick={() => reopenLastClosed()}
              className="text-primary font-medium cursor-pointer"
            >
              Reopen Closed Window ({lastClosedWindow.title})
            </MenubarItem>
          )}
          {windows.length > 0 && (
            <>
              <MenubarSeparator />
              {windows.map((w) => (
                <MenubarItem
                  key={w.id}
                  onClick={() => restoreWindow(w.id)}
                  className="justify-between text-xs cursor-pointer"
                >
                  <span className="truncate max-w-[170px]">{w.title}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {w.state === "minimized" ? "(min)" : "active"}
                  </span>
                </MenubarItem>
              ))}
            </>
          )}
        </MenubarContent>
      </MenubarMenu>

      <div className="mx-0.5 hidden h-5 w-px shrink-0 bg-border lg:block" aria-hidden />

      {/* Help & Workflows */}
      <MenubarMenu>
        <MenubarTrigger className="gap-1 px-2 py-1 font-medium text-primary">
          <CircleHelp className="size-3.5 shrink-0" aria-hidden />
          <span>Help<span className="hidden 2xl:inline">&nbsp;&amp; Workflows</span></span>
        </MenubarTrigger>
        <MenubarContent align="start" className="min-w-64">
          <MenubarItem
            onClick={() => openAdminHelp()}
            className="gap-2 font-semibold text-primary focus:bg-primary/10 cursor-pointer"
          >
            <BookOpen className="size-3.5 text-primary" />
            <span className="flex-1">Page Workflow &amp; Setup Guide</span>
            <span className="rounded border border-border bg-[var(--surface-card-elevated)] px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
              F1
            </span>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem onClick={() => openAdminHelp("pim-products")} className="cursor-pointer">
            PIM &amp; Products Guide
          </MenubarItem>
          <MenubarItem onClick={() => openAdminHelp("collections")} className="cursor-pointer">
            Collections &amp; Payments Guide
          </MenubarItem>
          <MenubarItem onClick={() => openAdminHelp("sales-contracts")} className="cursor-pointer">
            Contracts &amp; Direct Sales Guide
          </MenubarItem>
          <MenubarItem onClick={() => openAdminHelp("manufacturing")} className="cursor-pointer">
            BOM &amp; Manufacturing Guide
          </MenubarItem>
          <MenubarItem onClick={() => openAdminHelp("inventory")} className="cursor-pointer">
            Inventory &amp; Stock Ledger Guide
          </MenubarItem>
          <MenubarItem onClick={() => openAdminHelp("purchases-vendors")} className="cursor-pointer">
            Purchases &amp; Vendors Guide
          </MenubarItem>
          <MenubarItem onClick={() => openAdminHelp("accounting-finance")} className="cursor-pointer">
            Accounting &amp; Financial Setup Guide
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem asChild>
            <Link href={ROUTES.admin.operationsCommandCenter}>Operations command center</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.aiAssistant}>AI assistant (read-only)</Link>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem asChild>
            <Link href={ROUTES.public.policies} target="_blank" rel="noreferrer">
              Public policies (new tab)
            </Link>
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>

      {/* Settings */}
      <MenubarMenu>
        <MenubarTrigger className="gap-1 px-2 py-1">
          <Settings className="size-3.5 shrink-0" aria-hidden />
          Settings
        </MenubarTrigger>
        <MenubarContent align="start">
          <MenubarItem asChild>
            <Link href={ROUTES.admin.settings}>Workspace settings</Link>
          </MenubarItem>
          <MenubarItem asChild>
            <Link href={ROUTES.admin.settingsRolesPermissions}>Roles &amp; permissions</Link>
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>
      </div>

      {quickCreateActions.length > 0 ? (
        <div className="hidden min-w-0 flex-1 items-center justify-center gap-1 overflow-x-auto px-1 xl:flex">
          {quickCreateActions.map((action) =>
            action.workflowId ? (
              <button
                key={action.key}
                type="button"
                onClick={() => openWorkflow(action.workflowId!)}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--topbar-border)] bg-[var(--topbar-control)] px-2 text-[11px] font-medium text-foreground transition hover:border-border hover:bg-muted/60 cursor-pointer"
                title={action.title}
              >
                <Plus className="h-3 w-3 shrink-0" />
                {action.label}
              </button>
            ) : (
              <Link
                key={action.key}
                href={action.href}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--topbar-border)] bg-[var(--topbar-control)] px-2 text-[11px] font-medium text-foreground transition hover:border-border hover:bg-muted/60"
                title={action.title}
              >
                <Plus className="h-3 w-3 shrink-0" />
                {action.label}
              </Link>
            )
          )}
        </div>
      ) : null}

      <div className="flex shrink-0 items-center gap-1.5 pr-1">
        <button
          type="button"
          onClick={() => openEodReconciliationDrawer()}
          className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-primary/20 bg-primary/10 px-2 text-[11px] font-semibold text-primary transition hover:bg-primary/20 hover:text-primary/90 cursor-pointer"
          title="1-Click Solopreneur EOD Reconciliation & Ledger Close"
        >
          <ShieldCheck className="size-3.5 shrink-0" />
          <span>EOD Close</span>
        </button>
        <button
          type="button"
          onClick={() => openWhatsAppDirectModal()}
          className="flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-500/20 hover:text-emerald-800 dark:text-emerald-400 dark:hover:text-emerald-300 cursor-pointer"
          title="WhatsApp Web Direct - Send messages, bills, receipts without saving contacts"
        >
          <MessageCircle className="size-3.5 shrink-0 fill-current" />
          <span>WhatsApp Web</span>
        </button>
      </div>
    </Menubar>
  );
}
