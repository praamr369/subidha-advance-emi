"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { ROUTES } from "@/lib/routes";
import { cn } from "@/lib/utils";

const links = [
  { href: ROUTES.admin.settingsBusiness, label: "Business Hub" },
  { href: ROUTES.admin.settingsBusinessSetup, label: "Setup Cockpit" },
  { href: ROUTES.admin.settingsBusinessSetupProfile, label: "Business & Brand" },
  { href: "/admin/settings/business-setup/msme", label: "MSME / Udyam" },
  { href: ROUTES.admin.settingsLegalControls, label: "Legal & Rent/Lease Rules" },
  { href: ROUTES.admin.settingsBusinessSetupPrintBranding, label: "Print & PDF Branding" },
  { href: ROUTES.admin.settingsBusinessSetupEmailSmtp, label: "Email (SMTP / OTP)" },
  { href: ROUTES.admin.settingsCompliancePolicies, label: "Compliance & Policies" },
  { href: ROUTES.admin.settingsBusinessSetupBranchesDesks, label: "Branches & Desks" },
  { href: ROUTES.admin.settingsBusinessSetupStaff, label: "Staff & Roles" },
  { href: ROUTES.admin.products, label: "Products" },
  { href: ROUTES.admin.inventoryReadiness, label: "Inventory readiness" },
  { href: ROUTES.admin.inventoryOpeningStock, label: "Opening stock" },
  { href: ROUTES.admin.accountingSetup, label: "Accounting Workbench" },
  { href: ROUTES.admin.settingsBusinessSetupDocumentNumbering, label: "Document Numbering" },
  { href: ROUTES.admin.settingsBusinessSetupDataMigration, label: "Data Migration & Balances" },
  { href: ROUTES.admin.settingsBusinessSetupReset, label: "Dry Runs & Reset" },
];

export default function BusinessSetupLinks() {
  const pathname = usePathname() || "";
  return (
    <div className="flex flex-wrap gap-2">
      {links.map((link) => {
        const active = pathname === link.href;
        return (
          <Link
            key={`${link.label}-${link.href}`}
            href={link.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-full border px-3 py-1.5 text-xs font-medium transition",
              active
                ? "border-primary bg-primary text-primary-foreground shadow-xs"
                : "border-border bg-card text-muted-foreground hover:border-ring hover:text-foreground"
            )}
          >
            {link.label}
          </Link>
        );
      })}
    </div>
  );
}
