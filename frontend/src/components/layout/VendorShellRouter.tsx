"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useCallback, useState } from "react";
import {
  Bell,
  BookOpen,
  ChevronRight,
  FileText,
  Home,
  LayoutGrid,
  LogOut,
  Package,
  Receipt,
  RotateCcw,
  Store,
  User,
  Wallet,
} from "lucide-react";

import { WorkspaceBrandMark } from "@/components/brand/WorkspaceBrandMark";
import { InstallAppMenuItem } from "@/components/common/PwaInstallPrompt";
import { PushNotificationToggle } from "@/components/common/PushNotificationToggle";
import RoleGuard from "@/components/guards/RoleGuard";
import RoleSidebar from "@/components/layout/RoleSidebar";
import { brandConfig } from "@/config/brand";
import { useAuth } from "@/hooks/useAuth";
import { useLogout } from "@/hooks/useLogout";
import { ROUTES } from "@/lib/routes";
import { cn } from "@/lib/utils";

const VENDOR_NAV = [
  { href: ROUTES.vendor.dashboard, label: "Dashboard", icon: Home },
  { href: "/vendor/catalog", label: "Business Catalog", icon: Store },
  { href: ROUTES.vendor.quotes, label: "Quote Requests", icon: Receipt },
  { href: ROUTES.vendor.orders, label: "Purchase Orders", icon: Package },
  { href: ROUTES.vendor.ledger, label: "Ledger", icon: BookOpen },
  { href: ROUTES.vendor.outstanding, label: "Outstanding", icon: Wallet },
  { href: ROUTES.vendor.purchaseReturns, label: "Purchase Returns", icon: RotateCcw },
  { href: ROUTES.vendor.products, label: "My Products", icon: Package },
  { href: ROUTES.vendor.documents, label: "Documents & KYC", icon: FileText },
  { href: ROUTES.vendor.notifications, label: "Notifications", icon: Bell },
  { href: ROUTES.vendor.profile, label: "Profile", icon: User },
] as const;

const VENDOR_MOBILE_TABS = [
  { href: ROUTES.vendor.dashboard, label: "Home", icon: Home },
  { href: ROUTES.vendor.orders, label: "Orders", icon: Package },
  { href: ROUTES.vendor.quotes, label: "Quotes", icon: Receipt },
  { href: ROUTES.vendor.ledger, label: "Ledger", icon: BookOpen },
] as const;

function isActive(pathname: string, href: string): boolean {
  if (href === ROUTES.vendor.dashboard) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function VendorShellRouter({ children }: { children: ReactNode }) {
  const pathname = usePathname() || "";
  const { user } = useAuth();
  const { logout, isLoggingOut } = useLogout();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const displayName = user?.name || "Vendor";
  const openMenu = useCallback(() => setMobileMenuOpen(true), []);
  const closeMenu = useCallback(() => setMobileMenuOpen(false), []);

  return (
    <RoleGuard allowedRoles={["VENDOR"]}>
      <div className="relative flex min-h-screen flex-col overflow-x-clip bg-background text-foreground">
        {/* Sticky Mobile-First Top Header */}
        <header className="sticky top-0 z-30 border-b border-border bg-card/95 px-4 py-3 shadow-xs backdrop-blur-xl">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <WorkspaceBrandMark size={34} variant="onLight" className="shrink-0 rounded-xl shadow-xs" />
              <div className="min-w-0">
                <div className="truncate text-xs font-bold uppercase tracking-wide text-muted-foreground">
                  {brandConfig.companyName} · Vendor Portal
                </div>
                <div className="truncate text-sm font-bold text-foreground sm:text-base">
                  {displayName}
                </div>
              </div>
            </div>

            {/* Desktop Quick Links */}
            <nav className="hidden items-center gap-1 lg:flex" aria-label="Vendor navigation">
              {VENDOR_NAV.slice(0, 8).map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "inline-flex min-h-[38px] items-center rounded-xl border px-2.5 py-1 text-xs font-bold transition",
                    isActive(pathname, item.href)
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted"
                  )}
                >
                  {item.label}
                </Link>
              ))}
              <button
                type="button"
                onClick={openMenu}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-border bg-background px-2.5 py-1 text-xs font-bold text-foreground transition hover:bg-muted"
              >
                <LayoutGrid className="size-3.5" />
                More
              </button>
              <button
                type="button"
                onClick={logout}
                disabled={isLoggingOut}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-border bg-background px-2.5 py-1 text-xs font-bold text-destructive transition hover:bg-destructive hover:text-destructive-foreground disabled:opacity-50"
              >
                <LogOut className="size-3.5" />
                {isLoggingOut ? "..." : "Logout"}
              </button>
            </nav>

            {/* Mobile Header Actions */}
            <div className="flex items-center gap-1.5 lg:hidden">
              <Link
                href={ROUTES.vendor.notifications}
                className="inline-flex size-10 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground active:scale-95"
                aria-label="Notifications"
              >
                <Bell className="size-5" />
              </Link>
              <button
                type="button"
                onClick={logout}
                disabled={isLoggingOut}
                className="inline-flex size-10 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground active:scale-95 disabled:opacity-50"
                aria-label="Sign out"
              >
                <LogOut className="size-5" />
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-3 py-4 pb-24 sm:px-4 sm:py-6 lg:pb-8">
          {children}
        </main>

        {/* Mobile Bottom Navigation */}
        <nav
          className="fixed inset-x-0 bottom-0 z-40 flex h-16 items-stretch border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-md lg:hidden"
          aria-label="Vendor mobile navigation"
        >
          {VENDOR_MOBILE_TABS.map((tab) => {
            const active = isActive(pathname, tab.href);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={cn(
                  "relative flex min-h-[48px] flex-1 flex-col items-center justify-center gap-1 py-1 text-xs font-semibold transition-colors touch-manipulation",
                  active ? "text-primary" : "text-muted-foreground active:text-foreground"
                )}
              >
                <tab.icon className={cn("size-5", active && "scale-105")} />
                <span>{tab.label}</span>
                {active ? <span className="absolute top-0 h-0.5 w-8 rounded-full bg-primary" /> : null}
              </Link>
            );
          })}
          <button
            type="button"
            onClick={openMenu}
            className="flex min-h-[48px] flex-1 flex-col items-center justify-center gap-1 py-1 text-xs font-semibold text-muted-foreground transition-colors active:text-foreground touch-manipulation"
            aria-label="Open vendor menu"
          >
            <LayoutGrid className="size-5" />
            <span>More</span>
          </button>
        </nav>

        {/* Slide-Over Full Navigation Drawer */}
        <RoleSidebar mobile alwaysDrawer mobileOpen={mobileMenuOpen} onOverlayClick={closeMenu}>
          <div className="flex h-full flex-col overflow-y-auto bg-card p-4 text-card-foreground">
            <div className="mb-5 flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2.5">
                <WorkspaceBrandMark size={32} variant="onLight" className="rounded-lg shadow-xs" />
                <div>
                  <h2 className="text-sm font-bold text-foreground">{brandConfig.companyName}</h2>
                  <p className="text-xs text-muted-foreground">{displayName} · Vendor</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={closeMenu}
                className="rounded-full bg-muted p-2 text-muted-foreground transition hover:bg-muted/80"
              >
                <ChevronRight className="size-4 rotate-180" />
              </button>
            </div>

            <nav className="flex flex-col gap-1">
              {VENDOR_NAV.map((item) => {
                const active = isActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={closeMenu}
                    className={cn(
                      "flex min-h-[44px] items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-medium transition-colors active:scale-95",
                      active
                        ? "bg-primary/10 font-bold text-primary"
                        : "text-foreground hover:bg-muted"
                    )}
                  >
                    <item.icon className={cn("size-5", active ? "text-primary" : "text-muted-foreground")} />
                    {item.label}
                  </Link>
                );
              })}
            </nav>

            <div className="mt-auto space-y-3 border-t border-border pt-5 pb-4">
              <PushNotificationToggle compact />
              <InstallAppMenuItem onComplete={closeMenu} />
              <button
                type="button"
                onClick={() => {
                  closeMenu();
                  logout();
                }}
                disabled={isLoggingOut}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-destructive/10 px-4 py-2.5 text-sm font-bold text-destructive transition hover:bg-destructive/20 disabled:opacity-50"
              >
                <LogOut className="size-4" />
                Sign Out
              </button>
            </div>
          </div>
        </RoleSidebar>
      </div>
    </RoleGuard>
  );
}
