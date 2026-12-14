"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Building2, CheckCircle2, FileText, RefreshCw, Scale, ShieldCheck } from "lucide-react";

import ERPPageShell from "@/components/erp/ERPPageShell";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import { ROUTES } from "@/lib/routes";
import {
  getBusinessProfile,
  getDocumentPrintSettings,
  type BusinessProfile,
  type DocumentPrintSettings,
} from "@/services/business-setup";
import { getBusinessRulePolicy } from "@/services/compliance";
import { getAdminPublicBusinessProfile, type PublicBusinessProfile } from "@/services/public-site";
import type { BusinessRulePolicyReadiness } from "@/types/compliance";

const operationalItems = [
  {
    title: "Business & Brand Setup",
    description: "Edit legal identity, GSTIN/PAN/TAN/CIN, MSME/Udyam details, authorized signatory, banking, UPI, and public contact/SEO.",
    href: ROUTES.admin.settingsBusinessSetupProfile,
  },
  {
    title: "Legal, Rent/Lease & Business Rules",
    description: "Configure active business lines, Rent/Lease deposit %, monthly yield %, arrears cutoff, closure notice, refund SLA, and GST controls.",
    href: ROUTES.admin.settingsLegalControls,
  },
  {
    title: "Rent / Lease Operations Cockpit",
    description: "Manage active rent and lease contracts, deposits, monthly demands, rental asset inventory, returns, and accounting bridges.",
    href: ROUTES.admin.rentLease,
  },
  {
    title: "Print Branding & PDF Terms",
    description: "Upload business logo and authorized signature, toggle watermarks/UPI QR, and customize Rent/Lease & SFEMI PDF clauses.",
    href: ROUTES.admin.settingsBusinessSetupPrintBranding,
  },
  {
    title: "Delivery control",
    description: "Review fulfillment state because SFEMI billing activation and rental handover remain delivery-gated.",
    href: ROUTES.admin.deliveries,
  },
  {
    title: "Reminder operations",
    description: "Manage follow-up queues for SFEMI, rent/lease, and retail due reminders via WhatsApp Web Direct Connect.",
    href: ROUTES.admin.reminders,
  },
  {
    title: "Support requests",
    description: "Operational escalations and customer issues affecting onboarding, rent/lease returns, or servicing.",
    href: ROUTES.admin.supportRequests,
  },
  {
    title: "Audit logs",
    description: "Review immutable evidence for payment, delivery, billing, policy rules, and admin actions.",
    href: ROUTES.admin.auditLogs,
  },
];

function FieldItem({ label, value, mono = false }: { label: string; value?: string | number | boolean | null; mono?: boolean }) {
  const display =
    value === undefined || value === null || value === ""
      ? "—"
      : typeof value === "boolean"
        ? value
          ? "Yes"
          : "No"
        : String(value);
  return (
    <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
      <div className="text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className={`mt-0.5 text-sm font-semibold text-foreground break-words ${mono ? "font-mono" : ""}`}>
        {display}
      </div>
    </div>
  );
}

export default function AdminSettingsBusinessPage() {
  const [bp, setBp] = useState<BusinessProfile | null>(null);
  const [pub, setPub] = useState<PublicBusinessProfile | null>(null);
  const [rules, setRules] = useState<BusinessRulePolicyReadiness | null>(null);
  const [printSettings, setPrintSettings] = useState<DocumentPrintSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [bpData, ruleData, printData, pubData] = await Promise.all([
        getBusinessProfile().catch(() => null),
        getBusinessRulePolicy().catch(() => null),
        getDocumentPrintSettings().catch(() => null),
        getAdminPublicBusinessProfile().catch(() => null),
      ]);
      setBp(bpData);
      setRules(ruleData);
      setPrintSettings(printData);
      setPub(pubData);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load business module details.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const policy = rules?.policy;
  const fullAddress = bp
    ? [bp.address_line_1, bp.address_line_2, bp.landmark, bp.city, bp.district, bp.state, bp.postal_code, bp.country]
        .filter(Boolean)
        .join(", ")
    : "";

  return (
    <ERPPageShell
      eyebrow="Settings & Business Hub"
      title="Business Profile, Rent/Lease Details & Rules"
      subtitle="Unified view of all registered business data fields, active live business lines, Rent/Lease rules, Direct Sale & SFEMI rules, and operational workspaces."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Settings", href: ROUTES.admin.settings },
        { label: "Business" },
      ]}
      actions={[
        { href: ROUTES.admin.settingsBusinessSetupProfile, label: "Edit Business Profile", variant: "primary" },
        { href: ROUTES.admin.settingsLegalControls, label: "Edit Business & Rent/Lease Rules", variant: "secondary" },
        { href: ROUTES.admin.settings, label: "Settings Home", variant: "secondary" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
    >
      {loading && <LoadingBlock label="Loading business details & rules..." />}
      {!loading && error && <ErrorState message={error} onRetry={() => void loadAll()} />}

      {!loading && (
        <div className="space-y-6">
          {/* Active Live Business Lines */}
          <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-card-foreground">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  Live Business Operations &amp; Tax Posture
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  All active business lines governed under this Business Profile and Business Rule Policy.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              {[
                { label: "SFEMI Advance EMI", enabled: policy?.sfemi_enabled !== false },
                { label: "Direct Showroom / B2B Sale", enabled: policy?.direct_sale_enabled !== false },
                { label: "Furniture Rent (Live)", enabled: policy?.rent_enabled !== false },
                { label: "Furniture Lease (Live)", enabled: policy?.lease_enabled !== false },
              ].map((line) => (
                <span
                  key={line.label}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${
                    line.enabled
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-border bg-muted text-muted-foreground"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {line.label}: {line.enabled ? "Active" : "Paused"}
                </span>
              ))}
              <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-900">
                Tax Mode: {rules?.tax_profile?.mode ?? "GST_UNREGISTERED"}
              </span>
              <span className="inline-flex items-center rounded-full border border-border bg-muted px-3 py-1 text-xs font-semibold text-foreground">
                Rule Gate: {rules?.status ?? "—"}
              </span>
            </div>
          </section>

          {/* Complete Business Profile Data Fields */}
          <section className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-primary" />
                <h2 className="text-base font-semibold text-card-foreground">Every Business Identity, Tax, MSME &amp; Banking Field</h2>
              </div>
              <Link href={ROUTES.admin.settingsBusinessSetupProfile} className="text-xs font-semibold text-primary hover:underline">
                Edit all profile fields →
              </Link>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <FieldItem label="Legal Name" value={bp?.legal_name} />
              <FieldItem label="Trade / Brand Name" value={bp?.trade_name || pub?.display_name} />
              <FieldItem label="Business Code" value={bp?.business_code} mono />
              <FieldItem label="Business Type" value={bp?.business_type?.replace(/_/g, " ")} />
              <FieldItem label="Year of Establishment" value={bp?.year_of_establishment} />
              <FieldItem label="GSTIN" value={bp?.gstin} mono />
              <FieldItem label="PAN Number" value={bp?.pan_number} mono />
              <FieldItem label="TAN Number" value={bp?.tan_number} mono />
              <FieldItem label="CIN Number" value={bp?.cin_number} mono />
              <FieldItem label="Udyam / MSME Number" value={bp?.udyam_number} mono />
              <FieldItem label="MSME Enterprise Category" value={bp?.enterprise_type} />
              <FieldItem label="MSME Registered Name" value={bp?.enterprise_name} />
              <FieldItem label="NIC Activity Code" value={bp?.nic_code} mono />
              <FieldItem label="Trade License No." value={bp?.trade_license_number} mono />
              <FieldItem label="Shop & Establishment No." value={bp?.shop_act_number} mono />
              <FieldItem label="Authorized Signatory" value={bp?.authorized_signatory_name} />
              <FieldItem label="Signatory Designation" value={bp?.authorized_signatory_designation} />
              <FieldItem label="Bank Name" value={bp?.bank_name} />
              <FieldItem label="Bank Account No." value={bp?.bank_account_number} mono />
              <FieldItem label="Bank IFSC Code" value={bp?.bank_ifsc_code} mono />
              <FieldItem label="Bank Branch" value={bp?.bank_branch} />
              <FieldItem label="UPI ID" value={bp?.upi_id} mono />
              <FieldItem label="Primary Phone / Alternate" value={[bp?.primary_phone, bp?.alternate_phone].filter(Boolean).join(" / ")} />
              <FieldItem label="Primary Email" value={bp?.primary_email} />
              <FieldItem label="Website URL" value={bp?.website_url} />
              <FieldItem label="Business Hours" value={pub?.business_hours} />
              <FieldItem label="Fallback Invoice / Receipt Prefix" value={[bp?.invoice_prefix || "—", bp?.receipt_prefix || "—"].join(" / ")} mono />
              <FieldItem label="Currency / Timezone" value={`${bp?.default_currency_code ?? "INR"} · ${bp?.timezone_name ?? "Asia/Kolkata"}`} />
              <FieldItem label="Legacy Data Migration Mode" value={bp?.is_legacy_migration} />
              <FieldItem label="Active Business Profile" value={bp?.is_active} />
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              <FieldItem label="Registered Billing Address" value={fullAddress} />
              <FieldItem label="Public Display Address & Local SEO Areas" value={[pub?.address_text, pub?.seo_local_area].filter(Boolean).join(" — ")} />
            </div>
          </section>

          {/* Complete Rent & Lease Business Details & Operating Rules */}
          <section className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-primary" />
                <h2 className="text-base font-semibold text-card-foreground">Rent &amp; Lease Business Details &amp; Operating Rules</h2>
              </div>
              <div className="flex flex-wrap gap-3 text-xs font-semibold">
                <Link href={ROUTES.admin.rentLease} className="text-primary hover:underline">
                  Rent/Lease Cockpit →
                </Link>
                <Link href={ROUTES.admin.settingsLegalControls} className="text-primary hover:underline">
                  Edit Rent/Lease Rules →
                </Link>
                <Link href={ROUTES.admin.settingsBusinessSetupPrintBranding} className="text-primary hover:underline">
                  Edit Contract Terms →
                </Link>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <FieldItem
                label="Security Deposit Range (%)"
                value={`${policy?.rent_min_security_deposit_percent ?? "20.00"}% – ${policy?.rent_max_security_deposit_percent ?? "30.00"}% (Default ${policy?.rent_default_security_deposit_percent ?? "20.00"}%)`}
              />
              <FieldItem
                label="Default Monthly Rental Yield (%)"
                value={`${policy?.rent_default_monthly_yield_percent ?? "5.00"}% of asset value / month`}
              />
              <FieldItem
                label="Rent / Lease Tenure Windows"
                value={`Rent ≥ ${policy?.rent_min_tenure_months ?? 1} month · Lease ${policy?.lease_min_tenure_months ?? 6}–${policy?.lease_max_tenure_months ?? 24} months`}
              />
              <FieldItem
                label="Monthly Grace Period"
                value={`${policy?.rent_lease_grace_period_days ?? 5} days`}
              />
              <FieldItem
                label="Arrears Repossession Cutoff"
                value={`${policy?.rent_lease_arrears_cutoff_days ?? 45} days overdue triggers default & pickup`}
              />
              <FieldItem
                label="Closure Written Notice"
                value={`${policy?.rent_lease_closure_notice_days ?? 30} days prior notice`}
              />
              <FieldItem
                label="Deposit Refund SLA"
                value={`${policy?.deposit_refund_min_working_days ?? 7}–${policy?.deposit_refund_max_working_days ?? 15} working days post-inspection`}
              />
              <FieldItem
                label="Return Inspection & Grades"
                value={policy?.deposit_refund_requires_inspection !== false ? "Required (Grade A–D inspection & deductions)" : "Optional"}
              />
              <FieldItem
                label="KYC, Premises & Stock Gate"
                value={policy?.rent_lease_kyc_and_premises_required !== false ? "Mandatory KYC + Premises Proof + Physical Stock Lock" : "Permissive"}
              />
              <FieldItem
                label="Sub-Leasing & Relocation"
                value={policy?.rent_lease_subletting_prohibited !== false ? "Strictly Prohibited without written consent" : "Allowed by contract"}
              />
              <FieldItem
                label="Lease Buyout / Ownership Transfer"
                value={policy?.lease_buyout_allowed !== false ? "Allowed on qualifying leases" : "Return only"}
              />
              <FieldItem
                label="SFEMI Participation on Rent/Lease"
                value="Excluded (Separate financial & ledger rails)"
              />
            </div>

            {printSettings?.rent_lease_contract_terms ? (
              <div className="rounded-xl border border-border bg-muted/20 p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Active Printed Rent / Lease Contract Terms
                </div>
                <p className="mt-2 whitespace-pre-line text-xs leading-5 text-foreground">
                  {printSettings.rent_lease_contract_terms}
                </p>
              </div>
            ) : null}
          </section>

          {/* Direct Sale, SFEMI & Legal Compliance Rules */}
          <section className="rounded-xl border border-border bg-card p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Scale className="h-4 w-4 text-primary" />
                <h2 className="text-base font-semibold text-card-foreground">SFEMI, Direct Sale &amp; Legal Compliance Rules</h2>
              </div>
              <Link href={ROUTES.admin.settingsCompliancePolicies} className="text-xs font-semibold text-primary hover:underline">
                Open Compliance &amp; Policy Governance →
              </Link>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <FieldItem label="SFEMI Classification" value={policy?.plan_type?.replace(/_/g, " ")} />
              <FieldItem label="Promotional Benefit & Source" value={`${policy?.benefit_type?.replace(/_/g, " ") ?? "—"} · ${policy?.funding_source?.replace(/_/g, " ") ?? "—"}`} />
              <FieldItem label="Selection & Launch Status" value={`${policy?.selection_method?.replace(/_/g, " ") ?? "—"} · ${policy?.risk_status?.replace(/_/g, " ") ?? "—"}`} />
              <FieldItem label="SFEMI Advance Delivery Gate" value={`${policy?.sfemi_advance_delivery_min_percent ?? "60.00"}%–${policy?.sfemi_advance_delivery_max_percent ?? "80.00"}% · ${policy?.sfemi_default_repossession_days ?? 30}d default cutoff`} />
              <FieldItem label="Direct Sale Quote / Return Window" value={`Quote valid ${policy?.direct_sale_quotation_validity_days ?? 7}d · Defect return ${policy?.direct_sale_return_window_days ?? 3}d`} />
              <FieldItem label="Refund SLA / Late Charge" value={`${policy?.refund_sla_working_days ?? 7}w days · ${policy?.late_payment_charge_enabled ? policy?.late_payment_charge_label : "Late Charge Disabled"}`} />
              <FieldItem label="KYC Masking Enforced" value={policy?.kyc_masking_required} />
              <FieldItem label="Partner Receipt Admin Approval" value={policy?.partner_receipt_admin_approval_required} />
            </div>
          </section>

          {/* Operational & Governance Surfaces */}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {operationalItems.map((item) => (
              <Link
                key={item.title}
                href={item.href}
                className="rounded-xl border border-border bg-card p-5 shadow-sm transition hover:border-ring hover:bg-accent/40"
              >
                <div className="text-base font-semibold text-card-foreground">{item.title}</div>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{item.description}</p>
              </Link>
            ))}
          </div>
        </div>
      )}
    </ERPPageShell>
  );
}
