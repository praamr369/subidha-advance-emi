"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useCallback, useState } from "react";

import RoleGuard from "@/components/guards/RoleGuard";
import PartnerMobileBottomNav from "@/components/layout/PartnerMobileBottomNav";
import RoleSidebar from "@/components/layout/RoleSidebar";
import { WorkspaceBrandMark } from "@/components/brand/WorkspaceBrandMark";
import { brandConfig } from "@/config/brand";
import { useAuth } from "@/hooks/useAuth";
import { useLogout } from "@/hooks/useLogout";
import { InstallAppMenuItem } from "@/components/common/PwaInstallPrompt";
import { PushNotificationToggle } from "@/components/common/PushNotificationToggle";
import { LogOut, FileText, ScrollText, Bell, LineChart, Package, ShieldCheck, CreditCard, ChevronRight, Home, Users, Wallet, ClipboardList, Wrench, User, BadgePercent } from "lucide-react";
import Link from "next/link";

export default function PartnerShellRouter({ children }: { children: ReactNode }) {
  const pathname = usePathname() || "";
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { user } = useAuth();
  const { logout, isLoggingOut } = useLogout();
  
  const displayName = user?.name || "Partner";

  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);
  const openMobileMenu = useCallback(() => setMobileMenuOpen(true), []);

  return (
    <RoleGuard allowedRoles={["PARTNER"]}>
      <div className="relative overflow-x-clip bg-background min-h-screen max-w-150 mx-auto border-x border-border shadow-sm flex flex-col">
        {/* Mobile Top Header */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-background/90 px-4 backdrop-blur-xl">
          <div className="flex items-center gap-2.5">
            <WorkspaceBrandMark size={32} variant="onLight" className="rounded-lg shadow-xs" />
            <div>
              <div className="text-xs font-bold leading-none tracking-tight text-foreground">
                {brandConfig.companyName}
              </div>
              <div className="mt-1 inline-block rounded bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                {displayName} · Partner
              </div>
            </div>
          </div>
          <button
            onClick={logout}
            disabled={isLoggingOut}
            className="inline-flex size-10 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground active:scale-95 disabled:opacity-50"
            title="Log out"
          >
            <LogOut className="size-5" />
          </button>
        </header>

        <main className="flex-1 pb-24">
          {children}
        </main>

        <PartnerMobileBottomNav pathname={pathname} onOpenMenu={openMobileMenu} />

        <RoleSidebar mobile mobileOpen={mobileMenuOpen} onOverlayClick={closeMobileMenu}>
          <div className="flex h-full flex-col overflow-y-auto p-4 bg-card text-card-foreground">
            <div className="mb-6 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <WorkspaceBrandMark size={32} variant="onLight" className="rounded-lg shadow-xs" />
                <div>
                  <h2 className="text-sm font-bold text-foreground">{brandConfig.companyName}</h2>
                  <p className="text-xs text-muted-foreground">{displayName} · Partner Portal</p>
                </div>
              </div>
              <button aria-label="Close menu"
                onClick={closeMobileMenu}
                className="rounded-full bg-muted p-2 text-muted-foreground transition hover:bg-muted/80"
              >
                <ChevronRight className="size-4 rotate-180" />
              </button>
            </div>

            <nav className="flex flex-col gap-1">
              <p className="px-4 pt-1 pb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Overview</p>
              <SidebarLink href="/partner" icon={Home} label="Dashboard" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/customers" icon={Users} label="Customers" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/subscriptions" icon={ScrollText} label="Subscriptions" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/catalog" icon={Package} label="Product Catalog" onClick={closeMobileMenu} />

              <p className="px-4 pt-3 pb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Requests &amp; Service</p>
              <SidebarLink href="/partner/subscription-requests" icon={ClipboardList} label="Subscription Requests" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/product-requests" icon={ClipboardList} label="Product Requests" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/contract-amendments" icon={ScrollText} label="Contract Amendments" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/kyc-requests" icon={ShieldCheck} label="KYC Requests" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/service-desk" icon={Wrench} label="Service Desk" onClick={closeMobileMenu} />

              <p className="px-4 pt-3 pb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Money &amp; Reports</p>
              <SidebarLink href="/partner/collections" icon={Wallet} label="Collections" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/collection-requests" icon={Wallet} label="Collection Requests" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/payments" icon={CreditCard} label="Payments History" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/commissions" icon={BadgePercent} label="Commissions" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/payouts" icon={FileText} label="Payouts" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/reports" icon={LineChart} label="Reports" onClick={closeMobileMenu} />

              <p className="px-4 pt-3 pb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Account</p>
              <SidebarLink href="/partner/notifications" icon={Bell} label="Notifications" onClick={closeMobileMenu} />
              <SidebarLink href="/partner/profile" icon={User} label="My Profile &amp; KYC" onClick={closeMobileMenu} />
            </nav>

            <div className="mt-auto pt-6 pb-4 space-y-3">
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

function SidebarLink({ href, icon: Icon, label, onClick }: { href: string; icon: React.ComponentType<{ className?: string }>; label: string; onClick: () => void }) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className="flex min-h-[44px] items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted active:scale-95"
    >
      <Icon className="size-5 text-muted-foreground" />
      {label}
    </Link>
  );
}
