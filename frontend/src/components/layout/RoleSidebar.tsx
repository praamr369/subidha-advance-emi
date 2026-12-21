import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

type RoleSidebarProps = {
  children: ReactNode;
  collapsed?: boolean;
  mobileOpen?: boolean;
  mobile?: boolean;
  alwaysDrawer?: boolean;
  onOverlayClick?: () => void;
  className?: string;
};

export default function RoleSidebar({
  children,
  collapsed = false,
  mobileOpen = false,
  mobile = false,
  alwaysDrawer = false,
  onOverlayClick,
  className,
}: RoleSidebarProps) {
  if (mobile) {
    const responsiveHide = alwaysDrawer ? "" : "md:hidden";
    return (
      <>
        {mobileOpen ? (
          <button
            type="button"
            aria-label="Close navigation"
            onClick={onOverlayClick}
            className={cn(
              "dashboard-shell-chrome fixed inset-0 z-[150] bg-[color-mix(in_oklab,black_55%,transparent)] backdrop-blur-[3px] dark:bg-[color-mix(in_oklab,black_72%,transparent)]",
              responsiveHide
            )}
          />
        ) : null}
        <aside
          className={cn(
            "dashboard-shell-chrome fixed inset-y-0 left-0 z-[155] flex h-[100dvh] min-h-0 w-[min(20rem,min(88vw,calc(100vw-1.5rem)))] flex-col border-r border-[var(--sidebar-rail-border)]/80 pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] text-[var(--sidebar-foreground)] transition-transform duration-200",
            responsiveHide,
            "bg-[radial-gradient(circle_at_top_left,rgba(217,119,6,0.06),transparent_32%),linear-gradient(180deg,var(--sidebar-surface),color-mix(in_oklab,var(--sidebar-surface-alt)_78%,black_22%))]",
            "shadow-[0_30px_90px_-58px_rgba(15,23,42,0.84)]",
            mobileOpen ? "translate-x-0" : "-translate-x-full",
            className
          )}
        >
          {children}
        </aside>
      </>
    );
  }

  return (
    <aside
      className={cn(
        "dashboard-shell-chrome flex min-h-0 flex-col border-r border-[var(--sidebar-rail-border)]/80 text-[var(--sidebar-foreground)] transition-[width] duration-200",
        "h-[100dvh] supports-[height:100dvh]:h-[100dvh]",
        "bg-[radial-gradient(circle_at_top_left,rgba(217,119,6,0.06),transparent_32%),linear-gradient(180deg,var(--sidebar-surface),color-mix(in_oklab,var(--sidebar-surface-alt)_76%,black_24%))]",
        "shadow-[24px_0_60px_-52px_rgba(28,25,23,0.45)]",
        collapsed ? "w-[4.25rem]" : "w-64 xl:w-[16.75rem]",
        className
      )}
    >
      {children}
    </aside>
  );
}
