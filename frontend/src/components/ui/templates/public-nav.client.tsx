"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  ChevronDown,
  ClipboardList,
  CreditCard,
  FileText,
  LogOut,
  MapPin,
  Menu,
  MessageCircle,
  Package,
  ScrollText,
  ShieldCheck,
  Store,
  Truck,
  User,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import BrandLockup from "@/components/public/BrandLockup";
import GlobalSearch from "@/components/public/GlobalSearch";
import LanguageSwitcher from "@/components/public/LanguageSwitcher";
import ThemeToggle from "@/components/ui/ThemeToggle";
import {
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
} from "@/components/ui/navigation-menu";
import { useAuth } from "@/hooks/useAuth";
import { useLogout } from "@/hooks/useLogout";
import { ROUTES } from "@/lib/routes";
import { getText, publicContent, type PublicLanguage } from "@/lib/public-i18n";
import { cn } from "@/lib/utils";

function isActivePath(pathname: string, href: string): boolean {
  if (href === ROUTES.public.home) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

type PublicNavClientProps = {
  logoSrc?: string;
  companyName?: string;
  brandSubtitle?: string;
  whatsappLink?: string | null;
  dictionary: {
    links: readonly string[];
    apply: string;
    register: string;
    login: string;
    whatsapp: string;
    navigate: string;
    quickActions: string;
    language: string;
  };
  language: PublicLanguage;
};

const MOBILE_MENU_ID = "public-mobile-navigation";

const CUSTOMER_MENU_LINKS = [
  { href: "/customer", label: "My Dashboard", icon: Store },
  { href: "/customer/direct-sales", label: "Orders & Direct Sales", icon: Package },
  { href: "/customer/contracts", label: "Contracts & Terms", icon: ScrollText },
  { href: "/customer/emis", label: "EMI Schedule", icon: CreditCard },
  { href: "/customer/payments", label: "Payments & Receipts", icon: FileText },
  { href: "/customer/invoices", label: "Invoices", icon: FileText },
  { href: "/customer/deliveries", label: "Deliveries & Tracking", icon: Truck },
  { href: "/customer/warranty/check", label: "Warranty & Claims", icon: ShieldCheck },
  { href: "/customer/warranty/service-history", label: "Service History", icon: ClipboardList },
  { href: "/customer/profile", label: "Profile & GPS Addresses", icon: MapPin },
  { href: "/customer/notifications", label: "Notifications", icon: Bell },
] as const;

function getRoleDashboardHref(role?: string | null): string {
  const normalized = String(role || "").toUpperCase();
  if (normalized === "ADMIN") return "/admin";
  if (normalized === "CASHIER") return "/cashier";
  if (normalized === "PARTNER") return "/partner";
  if (normalized === "VENDOR") return "/vendor";
  if (normalized === "STAFF") return "/staff";
  return "/customer";
}

export default function PublicNavClient({
  logoSrc,
  companyName,
  brandSubtitle,
  whatsappLink,
  dictionary,
  language,
}: PublicNavClientProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const { user, isAuthenticated, role } = useAuth();
  const { logout, isLoggingOut } = useLogout();

  const normalizedRole = String(role || user?.role || "").toUpperCase();
  const isCustomer = isAuthenticated && normalizedRole === "CUSTOMER";
  const isOtherRole = isAuthenticated && Boolean(normalizedRole) && normalizedRole !== "CUSTOMER";
  const firstName = (user?.name || "Customer").trim().split(/\s+/)[0] || "Customer";

  useEffect(() => {
    setAccountOpen(false);
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (accountRef.current && !accountRef.current.contains(event.target as Node)) {
        setAccountOpen(false);
      }
    }
    if (accountOpen) {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [accountOpen]);

  const links = [
    { href: ROUTES.public.home, label: dictionary.links[0] },
    { href: ROUTES.public.products, label: dictionary.links[1] },
    { href: ROUTES.public.contracts, label: dictionary.links[2] },
    { href: ROUTES.public.howItWorks, label: dictionary.links[3] },
    { href: ROUTES.public.about, label: dictionary.links[4] },
    { href: ROUTES.public.contact, label: dictionary.links[5] },
    { href: ROUTES.public.blog, label: dictionary.links[6] },
  ];

  const actions = [
    { href: ROUTES.public.apply, label: dictionary.apply, variant: "primary" as const },
    { href: ROUTES.public.register, label: dictionary.register, variant: "secondary" as const },
    { href: ROUTES.public.login, label: dictionary.login, variant: "secondary" as const },
  ];

  const showWhatsApp = useMemo(() => Boolean((whatsappLink || "").trim()), [whatsappLink]);
  const trustBadge = getText(publicContent.nav.trustBadge, language);

  return (
    <nav className="public-nav" aria-label="Primary navigation">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3 sm:px-6 lg:px-8 lg:py-4">
        <div className="flex items-center justify-between gap-2 sm:gap-4">
          <Link href={ROUTES.public.home} className="min-w-0 flex-1 lg:flex-none" onClick={() => setMobileOpen(false)}>
            <BrandLockup compact logoSrc={logoSrc} companyName={companyName} subtitle={brandSubtitle} />
          </Link>
          
          {/* GlobalSearch moved to the second row to prevent squishing */}
          
          <div className="hidden lg:flex shrink-0 items-center gap-3">
            <ThemeToggle variant="public" />
            <LanguageSwitcher value={language} />
            
            <div className="h-5 w-px bg-border/60 mx-1" aria-hidden="true" />
            
            {showWhatsApp ? (
              <Link
                href={whatsappLink as string}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface-card-elevated)_88%,transparent)] px-3 text-sm font-medium text-foreground shadow-[0_16px_32px_-26px_rgba(15,23,42,0.72)] transition hover:-translate-y-0.5 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2 dark:shadow-[0_16px_32px_-26px_rgba(0,0,0,0.5)]"
              >
                <MessageCircle className="h-4 w-4" />
                {dictionary.whatsapp}
              </Link>
            ) : null}

            {isCustomer ? (
              <div className="relative" ref={accountRef}>
                <button
                  type="button"
                  onClick={() => setAccountOpen((prev) => !prev)}
                  aria-expanded={accountOpen}
                  aria-haspopup="menu"
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-primary/25 bg-primary/10 px-3.5 text-sm font-semibold text-primary shadow-[0_16px_32px_-26px_rgba(15,23,42,0.72)] transition hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2"
                >
                  <User className="h-4 w-4" />
                  <span className="max-w-[120px] truncate">Hello, {firstName}</span>
                  <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", accountOpen && "rotate-180")} />
                </button>
                {accountOpen ? (
                  <div
                    role="menu"
                    className="absolute right-0 top-[calc(100%+8px)] z-50 w-72 overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
                  >
                    <div className="border-b border-border bg-muted/40 px-4 py-3">
                      <p className="text-xs font-medium text-muted-foreground">Signed in as Customer</p>
                      <p className="truncate text-sm font-bold text-foreground">{user?.name || "Customer"}</p>
                    </div>
                    <div className="max-h-[60vh] overflow-y-auto p-1.5">
                      {CUSTOMER_MENU_LINKS.map((item) => {
                        const Icon = item.icon;
                        return (
                          <Link
                            key={item.href}
                            href={item.href}
                            role="menuitem"
                            onClick={() => setAccountOpen(false)}
                            className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground transition hover:bg-muted"
                          >
                            <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                            <span>{item.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                    <div className="border-t border-border p-1.5">
                      <button
                        type="button"
                        disabled={isLoggingOut}
                        onClick={() => {
                          setAccountOpen(false);
                          logout();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold text-destructive transition hover:bg-destructive/10 disabled:opacity-50"
                      >
                        <LogOut className="h-4 w-4 shrink-0" />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : isOtherRole ? (
              <Link
                href={getRoleDashboardHref(normalizedRole)}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-primary/25 bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-[0_16px_32px_-26px_rgba(15,23,42,0.72)] transition hover:-translate-y-0.5"
              >
                <User className="h-4 w-4" />
                Open Dashboard
              </Link>
            ) : (
              actions.map((action) => (
                <Link
                  key={action.href}
                  href={action.href}
                  className={cn(
                    "inline-flex h-9 items-center rounded-lg border px-4 text-sm font-medium shadow-[0_16px_32px_-26px_rgba(15,23,42,0.72)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2 dark:shadow-[0_16px_32px_-26px_rgba(0,0,0,0.5)]",
                    action.variant === "primary"
                      ? "border-primary/25 bg-primary text-primary-foreground hover:-translate-y-0.5"
                      : "border-[var(--border)] bg-[color-mix(in_oklab,var(--surface-card-elevated)_88%,transparent)] text-foreground hover:-translate-y-0.5 hover:bg-muted/50"
                  )}
                >
                  {action.label}
                </Link>
              ))
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2 lg:hidden">
            <ThemeToggle variant="public" />
            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface-card-elevated)_90%,transparent)] text-foreground shadow-[0_12px_26px_-18px_rgba(15,23,42,0.65)] transition hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2 dark:shadow-[0_12px_26px_-18px_rgba(0,0,0,0.45)]"
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileOpen}
              aria-controls={MOBILE_MENU_ID}
            >
              {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="hidden lg:flex items-center justify-between border-t border-border/40 pt-3 gap-6">
          <NavigationMenu className="flex max-w-none shrink-0">
            <NavigationMenuList className="flex-wrap gap-1">
              {links.map((link) => {
                const active = isActivePath(pathname, link.href);
                return (
                  <NavigationMenuItem key={link.href}>
                    <NavigationMenuLink asChild active={active}>
                      <Link
                        href={link.href}
                        className={cn(
                          "px-3 py-1.5 text-[13px] font-semibold rounded-md transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2",
                          active ? "text-primary bg-primary/10" : "text-muted-foreground hover:text-foreground"
                        )}
                        aria-current={active ? "page" : undefined}
                      >
                        {link.label}
                      </Link>
                    </NavigationMenuLink>
                  </NavigationMenuItem>
                );
              })}
            </NavigationMenuList>
          </NavigationMenu>

          <div className="flex flex-1 justify-end max-w-2xl">
            <GlobalSearch />
          </div>
        </div>

        <div className="hidden rounded-xl border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface-card-soft)_82%,transparent)] px-4 py-2 text-xs font-semibold text-muted-foreground lg:block">
          {trustBadge}
        </div>

        {mobileOpen ? (
            <div
              id={MOBILE_MENU_ID}
              className="grid max-h-[calc(100dvh-5.5rem)] gap-3 overflow-y-auto overscroll-contain rounded-[1.4rem] border border-[var(--border)] bg-[var(--surface-card-elevated)] p-2 pb-20 shadow-[0_24px_70px_-48px_rgba(15,23,42,0.68)] lg:hidden"
            >
              <div className="rounded-xl border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface-card-elevated)_88%,transparent)] p-3">
                <LanguageSwitcher value={language} />
                <ThemeToggle variant="public" className="mt-2" />
                <div className="mt-2 text-xs font-semibold text-muted-foreground">{trustBadge}</div>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface-card-elevated)_88%,transparent)] p-3">
                <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  {dictionary.navigate}
                </div>
                    <div className="mt-2 mb-4 px-1">
                      <GlobalSearch />
                    </div>

                    <div className="grid gap-1">
                      {links.map((link) => {
                    const active = isActivePath(pathname, link.href);
                    return (
                      <Link
                        key={link.href}
                        href={link.href}
                        onClick={() => setMobileOpen(false)}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "min-h-11 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2",
                          active
                            ? "bg-primary text-primary-foreground shadow-[0_10px_26px_-20px_rgba(15,23,42,0.8)] dark:shadow-[0_10px_26px_-20px_rgba(0,0,0,0.55)]"
                            : "text-foreground hover:bg-muted/50"
                        )}
                      >
                        {link.label}
                      </Link>
                    );
                  })}
                </div>
              </div>
    
              {isCustomer ? (
                <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">
                    My Account ({firstName})
                  </div>
                  <div className="grid gap-1">
                    {CUSTOMER_MENU_LINKS.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setMobileOpen(false)}
                          className="flex min-h-10 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-foreground hover:bg-background/80"
                        >
                          <Icon className="h-4 w-4 shrink-0 text-primary" />
                          {item.label}
                        </Link>
                      );
                    })}
                    <button
                      type="button"
                      disabled={isLoggingOut}
                      onClick={() => {
                        setMobileOpen(false);
                        logout();
                      }}
                      className="mt-1 flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm font-semibold text-destructive"
                    >
                      <LogOut className="h-4 w-4" />
                      Sign Out
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="grid gap-2 rounded-xl border border-[var(--border)] bg-[color-mix(in_oklab,var(--surface-card-elevated)_88%,transparent)] p-3">
                <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  {dictionary.quickActions}
                </div>
                {showWhatsApp ? (
                  <Link
                    href={whatsappLink as string}
                    onClick={() => setMobileOpen(false)}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-card-elevated)] px-4 text-sm font-semibold text-foreground shadow-[0_16px_32px_-26px_rgba(15,23,42,0.72)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2 dark:shadow-[0_16px_32px_-26px_rgba(0,0,0,0.5)]"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {dictionary.whatsapp}
                  </Link>
                ) : null}
                {isOtherRole ? (
                  <Link
                    href={getRoleDashboardHref(normalizedRole)}
                    onClick={() => setMobileOpen(false)}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl border border-primary/25 bg-primary px-4 text-sm font-semibold text-primary-foreground"
                  >
                    Open Dashboard
                  </Link>
                ) : !isCustomer ? (
                  actions.map((action) => (
                    <Link
                      key={action.href}
                      href={action.href}
                      onClick={() => setMobileOpen(false)}
                      className={cn(
                        "inline-flex min-h-11 items-center justify-center rounded-xl border px-4 text-sm font-semibold shadow-[0_16px_32px_-26px_rgba(15,23,42,0.72)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]/45 focus-visible:ring-offset-2 dark:shadow-[0_16px_32px_-26px_rgba(0,0,0,0.5)]",
                        action.variant === "primary"
                          ? "border-primary/25 bg-primary text-primary-foreground"
                          : "border-[var(--border)] bg-[var(--surface-card-elevated)] text-foreground"
                      )}
                    >
                      {action.label}
                    </Link>
                  ))
                ) : null}
              </div>
            </div>
        ) : null}
      </div>
    </nav>
  );
}
