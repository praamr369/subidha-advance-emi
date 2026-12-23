"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useCallback, useState } from "react";

import RoleGuard from "@/components/guards/RoleGuard";
import CustomerMobileBottomNav from "@/components/layout/CustomerMobileBottomNav";
import RoleSidebar from "@/components/layout/RoleSidebar";
import { WorkspaceBrandMark } from "@/components/brand/WorkspaceBrandMark";
import { brandConfig } from "@/config/brand";
import { useAuth } from "@/hooks/useAuth";
import { useLogout } from "@/hooks/useLogout";
import { InstallAppMenuItem } from "@/components/common/PwaInstallPrompt";
import { PushNotificationToggle } from "@/components/common/PushNotificationToggle";
import {
  Bell,
  ChevronRight,
  ClipboardList,
  CreditCard,
  FileText,
  Gift,
  HelpCircle,
  Home,
  LogOut,
  MapPin,
  Menu,
  Package,
  RefreshCw,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  Star,
  Store,
  Truck,
  User,
} from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

const CUSTOMER_QUICK_TABS = [
  { href: "/customer", label: "Dashboard", exact: true },
  { href: "/", label: "Public Store", exact: true },
  { href: "/products", label: "All Products" },
  { href: "/customer/direct-sales", label: "Orders & Direct Sales" },
  { href: "/customer/contracts", label: "Contracts & Terms" },
  { href: "/customer/emis", label: "EMI Schedule" },
  { href: "/customer/payments", label: "Payments" },
  { href: "/customer/receipts", label: "Receipts" },
  { href: "/customer/invoices", label: "Invoices" },
  { href: "/customer/deliveries", label: "Deliveries" },
  { href: "/customer/warranty/check", label: "Warranty" },
  { href: "/customer/warranty/service-history", label: "Service History" },
  { href: "/customer/support", label: "Support" },
  { href: "/customer/profile", label: "Profile & GPS Address" },
] as const;

function isPrintDocumentRoute(pathname: string): boolean {
  return /\/print\/?$/.test(pathname) || /\/contract\/print\/?$/.test(pathname);
}

export default function CustomerShellRouter({
  children,
  publicNav,
  publicFooter,
}: {
  children: ReactNode;
  publicNav?: ReactNode;
  publicFooter?: ReactNode;
}) {
  const pathname = usePathname() || "";
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { user } = useAuth();
  const { logout, isLoggingOut } = useLogout();

  const displayName = user?.name || "Customer";
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);
  const openMobileMenu = useCallback(() => setMobileMenuOpen(true), []);

  if (isPrintDocumentRoute(pathname)) {
    return <RoleGuard allowedRoles={["CUSTOMER"]}>{children}</RoleGuard>;
  }

  return (
    <RoleGuard allowedRoles={["CUSTOMER"]}>
      <div className="relative flex min-h-screen w-full flex-col overflow-x-clip bg-background">
        {/* Shared Public Storefront Header (with Customer Account Menu) */}
        {publicNav ? (
          <div className="w-full">{publicNav}</div>
        ) : (
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-background/90 px-4 backdrop-blur-xl">
            <div className="flex items-center gap-2.5">
              <WorkspaceBrandMark size={32} variant="onLight" className="rounded-lg shadow-xs" />
              <div>
                <div className="text-xs font-bold leading-none tracking-tight text-foreground">
                  {brandConfig.companyName}
                </div>
                <div className="mt-1 inline-block rounded bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                  {displayName}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Link
                href="/customer/notifications"
                className="inline-flex size-10 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground active:scale-95"
                title="Notifications"
              >
                <Bell className="size-5" />
              </Link>
              <button
                onClick={logout}
                disabled={isLoggingOut}
                className="inline-flex size-10 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground active:scale-95 disabled:opacity-50"
                title="Log out"
              >
                <LogOut className="size-5" />
              </button>
            </div>
          </header>
        )}

        {/* Unified Customer Account + Storefront Quick Navigation Strip */}
        <div className="w-full border-b border-border bg-card/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-2 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={openMobileMenu}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground transition hover:bg-muted active:scale-95 touch-manipulation"
              aria-label="Open full customer menu"
            >
              <Menu className="size-3.5" />
              <span>All Menu</span>
            </button>
            <div className="flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5 [-webkit-overflow-scrolling:touch] [scrollbar-width:none]">
              {CUSTOMER_QUICK_TABS.map((tab) => {
                const active = "exact" in tab && tab.exact
                  ? pathname === tab.href
                  : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
                return (
                  <Link
                    key={tab.href}
                    href={tab.href}
                    className={cn(
                      "inline-flex min-h-[36px] shrink-0 items-center rounded-full px-3 py-1.5 text-xs font-semibold transition touch-manipulation active:scale-95",
                      active
                        ? "bg-primary text-primary-foreground shadow-xs"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    )}
                  >
                    {tab.label}
                  </Link>
                );
              })}
            </div>
            <Link
              href="/customer/notifications"
              className="hidden sm:inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-lg border border-border bg-background p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
              title="Notifications"
            >
              <Bell className="size-4" />
            </Link>
          </div>
        </div>

        <main className={cn("mx-auto w-full max-w-7xl flex-1 sm:px-2 lg:px-4", publicFooter ? "pb-6 lg:pb-12" : "pb-24 lg:pb-12")}>
          {children}
        </main>

        {/* Shared Public Footer with Business Details, Legal & Policy Links */}
        {publicFooter ? <div className="w-full pb-20 lg:pb-0">{publicFooter}</div> : null}

        <div className="lg:hidden">
          <CustomerMobileBottomNav pathname={pathname} onOpenMenu={openMobileMenu} />
        </div>

        <RoleSidebar mobile alwaysDrawer mobileOpen={mobileMenuOpen} onOverlayClick={closeMobileMenu}>
          <div className="flex h-full flex-col overflow-y-auto bg-card text-card-foreground">
            {/* Drawer header */}
            <div className="flex items-center justify-between px-4 pt-5 pb-4 border-b border-border">
              <div className="flex items-center gap-2.5">
                <WorkspaceBrandMark size={32} variant="onLight" className="rounded-lg shadow-xs" />
                <div>
                  <h2 className="text-sm font-bold text-foreground">{brandConfig.companyName}</h2>
                  <p className="text-xs text-muted-foreground">{displayName} · Customer</p>
                </div>
              </div>
              <button aria-label="Close menu"
                onClick={closeMobileMenu}
                className="rounded-full bg-muted p-2 text-muted-foreground transition hover:bg-muted/80"
              >
                <ChevronRight className="size-4 rotate-180" />
              </button>
            </div>

            <nav className="flex flex-col gap-1 p-3">
              <p className="px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Storefront &amp; Business</p>
              <SidebarLink href="/" icon={Home} label="Public Store Home" onClick={closeMobileMenu} />
              <SidebarLink href="/products" icon={Store} label="All Products (Public)" onClick={closeMobileMenu} />
              <SidebarLink href="/direct-sale" icon={Package} label="Direct Sale Store" onClick={closeMobileMenu} />
              <SidebarLink href="/rent" icon={ScrollText} label="Furniture Rent" onClick={closeMobileMenu} />
              <SidebarLink href="/lease" icon={ScrollText} label="Furniture Lease" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/catalog" icon={Package} label="Approved Catalog" onClick={closeMobileMenu} />
              <SidebarLink href="/about" icon={HelpCircle} label="About Business" onClick={closeMobileMenu} />
              <SidebarLink href="/contact" icon={HelpCircle} label="Contact & Showroom" onClick={closeMobileMenu} />
              <SidebarLink href="/policies" icon={FileText} label="Business Policies & Terms" onClick={closeMobileMenu} />

              <p className="px-3 py-2 pt-4 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Contracts & Plans</p>
              <SidebarLink href="/customer/contracts" icon={ScrollText} label="My Contracts" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/subscriptions" icon={Package} label="Subscriptions" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/product-requests" icon={ClipboardList} label="Product Requests" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/contract-amendments" icon={RefreshCw} label="Amendments" onClick={closeMobileMenu} />

              <p className="px-3 py-2 pt-4 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Payments</p>
              <SidebarLink href="/customer/emis" icon={CreditCard} label="EMI Schedule" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/payments" icon={CreditCard} label="Payments & Receipts" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/payment-schedule" icon={FileText} label="Payment Schedule" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/invoices" icon={FileText} label="Invoices" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/receipts" icon={FileText} label="Receipts" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/account-statement" icon={FileText} label="Account Statement" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/finance" icon={FileText} label="Finance Summary" onClick={closeMobileMenu} />

              <p className="px-3 py-2 pt-4 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">SFEMI</p>
              <SidebarLink href="/customer/lucky-plan/lucky-id" icon={Star} label="My SFEMI ID" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/lucky-plan/eligibility" icon={Gift} label="Benefit Eligibility" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/lucky-draws" icon={Gift} label="Benefit Results" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/lucky-plan/history" icon={Star} label="Benefit History" onClick={closeMobileMenu} />

              <p className="px-3 py-2 pt-4 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Delivery & Returns</p>
              <SidebarLink href="/customer/deliveries" icon={Truck} label="Deliveries" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/direct-sales" icon={Package} label="Direct Sales" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/returns" icon={RotateCcw} label="Returns" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/refunds/history" icon={RotateCcw} label="Refunds" onClick={closeMobileMenu} />

              <p className="px-3 py-2 pt-4 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Warranty &amp; Support</p>
              <SidebarLink href="/customer/warranty/check" icon={ShieldCheck} label="Warranty Status" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/warranty/claim" icon={ShieldCheck} label="Warranty &amp; Add-On Service" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/warranty/service-history" icon={ClipboardList} label="Service History" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/support" icon={HelpCircle} label="Support Tickets" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/reviews" icon={Star} label="My Reviews" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/referrals" icon={Gift} label="Referrals" onClick={closeMobileMenu} />

              <p className="px-3 py-2 pt-4 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Account</p>
              <SidebarLink href="/customer/profile" icon={User} label="My Profile & Addresses" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/profile#saved-addresses" icon={MapPin} label="Tag GPS Address" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/kyc" icon={ShieldCheck} label="KYC Documents" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/documents" icon={FileText} label="Documents" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/notifications" icon={Bell} label="Notifications" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/comms/preferences" icon={Bell} label="Comm. Preferences" onClick={closeMobileMenu} />
              <SidebarLink href="/customer/privacy/dashboard" icon={ShieldCheck} label="Privacy Dashboard" onClick={closeMobileMenu} />
            </nav>

            <div className="mt-auto px-3 pb-6 pt-4 border-t border-border space-y-3">
              <PushNotificationToggle compact />
              <InstallAppMenuItem onComplete={closeMobileMenu} />
              <button
                onClick={() => {
                  closeMobileMenu();
                  logout();
                }}
                disabled={isLoggingOut}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm font-bold text-destructive transition hover:bg-destructive/20 disabled:opacity-50"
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

function SidebarLink({
  href,
  icon: Icon,
  label,
  onClick,
}: {
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted active:scale-95"
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      {label}
    </Link>
  );
}
