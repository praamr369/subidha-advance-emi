"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Building2, CheckCircle2, FileText, RefreshCw, Scale, ShieldCheck } from "lucide-react";

import {
  BizActionTile,
  BizAlertBanner,
  BizFieldGrid,
  BizFieldTile,
  BizSectionCard,
  BizStatTile,
  BizStatusPill,
  BizWorkspaceTemplate,
} from "@/components/admin/business-setup/design-system";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import { ROUTES } from "@/lib/routes";
import {
  getBusinessProfile,
  getDocumentPrintSettings,
  syncBusinessIdentity,
  type BusinessProfile,
  type DocumentPrintSettings,
} from "@/services/business-setup";
import { getBusinessRulePolicy } from "@/services/compliance";
import { getAdminPublicBusinessProfile, type PublicBusinessProfile } from "@/services/public-site";
import type { BusinessRulePolicyReadiness } from "@/types/compliance";

const operationalItems = [
  {
    title: "Business & Brand Setup",
    description: "Edit legal identity, GST/FY posture, MSME, signatory, banking, UPI, showroom GPS, messaging gateway, and SEO.",
    href: ROUTES.admin.settingsBusinessSetupProfile,
    badge: "Core",
    badgeTone: "info" as const,
  },
  {
    title: "MSME / Udyam Certificate",
    description: "Manage Udyam number, enterprise category, dates, turnover, investment, and upload PDF/image certificate.",
    href: "/admin/settings/business-setup/msme",
    badge: "Updated",
    badgeTone: "success" as const,
  },
  {
    title: "Legal, Rent/Lease & Business Rules",
    description: "Configure active business lines, deposit %, monthly yield %, arrears cutoff, closure notice, and refund SLA.",
    href: ROUTES.admin.settingsLegalControls,
  },
  {
    title: "Rent / Lease Operations Cockpit",
    description: "Manage active rent and lease contracts, deposits, monthly demands, rental asset inventory, returns, and bridges.",
    href: ROUTES.admin.rentLease,
  },
  {
    title: "Print Branding & PDF Terms",
    description: "Upload business logo and authorized signature, toggle watermarks/UPI QR, and sync identity fields in 1 click.",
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
    title: "Audit logs",
    description: "Review immutable evidence for payment, delivery, billing, policy rules, and admin actions.",
    href: ROUTES.admin.auditLogs,
  },
];

export default function AdminSettingsBusinessPage() {
  const [bp, setBp] = useState<BusinessProfile | null>(null);
  const [pub, setPub] = useState<PublicBusinessProfile | null>(null);
  const [rules, setRules] = useState<BusinessRulePolicyReadiness | null>(null);
  const [printSettings, setPrintSettings] = useState<DocumentPrintSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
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

  async function handleQuickSync() {
    setSyncing(true);
    setSyncNotice(null);
    setError(null);
    try {
      const res = await syncBusinessIdentity({ target: "all", overwrite: false });
      setSyncNotice(res.message);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sync identity fields.");
    } finally {
      setSyncing(false);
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

  const activeLineCount = [
    policy?.sfemi_enabled !== false,
    policy?.direct_sale_enabled !== false,
    policy?.rent_enabled !== false,
    policy?.lease_enabled !== false,
  ].filter(Boolean).length;

  return (
    <BizWorkspaceTemplate
      eyebrow="Settings & Business Hub"
      title="Business Profile, Rent/Lease Details & Rules"
      subtitle="Unified Atomic Design control center for registered business identity, tax posture, showroom GPS (admin-only), Rent/Lease rules, and operational workspaces."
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
      statusBadge={{ label: "Admin Only", tone: "info" }}
      identitySyncStatus={bp?.identity_sync_status}
      syncingIdentity={syncing}
      onSyncIdentity={() => void handleQuickSync()}
    >
      {loading ? <LoadingBlock label="Loading business details & rules..." /> : null}
      {!loading && error ? <ErrorState message={error} onRetry={() => void loadAll()} /> : null}
      {!loading && syncNotice ? <BizAlertBanner tone="success" message={syncNotice} /> : null}

      {!loading ? (
        <div className="space-y-6">
          {/* Top KPI Strip (Molecules) */}
          <BizFieldGrid columns={4}>
            <BizStatTile
              label="Active Business Lines"
              value={`${activeLineCount} / 4`}
              sublabel="SFEMI, Direct Sale, Rent, Lease"
              tone="success"
            />
            <BizStatTile
              label="Accounting Tax Mode"
              value={rules?.tax_profile?.mode ?? "GST_UNREGISTERED"}
              sublabel={bp?.accounting_tax_status ? (bp.accounting_tax_status.in_sync ? "In sync with profile" : "Out of sync with profile") : "Read from accounting"}
              tone={bp?.accounting_tax_status?.in_sync === false ? "warning" : "info"}
            />
            <BizStatTile
              label="Showroom GPS (Private)"
              value={bp?.latitude != null && bp?.longitude != null ? "Tagged" : "Not Set"}
              sublabel={bp?.serviceable_radius_km != null ? `Radius: ${bp.serviceable_radius_km} km` : "Set in Business Profile"}
              tone={bp?.latitude != null ? "success" : "neutral"}
            />
            <BizStatTile
              label="Rule Gate Status"
              value={rules?.status ?? "—"}
              sublabel={`FY starts month ${bp?.financial_year_start_month ?? 4}`}
              tone="neutral"
            />
          </BizFieldGrid>

          {/* Active Live Business Lines */}
          <BizSectionCard
            title="Live Business Operations & Tax Posture"
            description="All active business lines governed under this Business Profile and Business Rule Policy."
            icon={<ShieldCheck className="h-4 w-4 text-emerald-600" />}
            actions={
              <button
                type="button"
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            }
          >
            <div className="flex flex-wrap gap-2">
              {[
                { label: "SFEMI Advance EMI", enabled: policy?.sfemi_enabled !== false },
                { label: "Direct Showroom / B2B Sale", enabled: policy?.direct_sale_enabled !== false },
                { label: "Furniture Rent (Live)", enabled: policy?.rent_enabled !== false },
                { label: "Furniture Lease (Live)", enabled: policy?.lease_enabled !== false },
              ].map((line) => (
                <BizStatusPill
                  key={line.label}
                  label={`${line.label}: ${line.enabled ? "Active" : "Paused"}`}
                  tone={line.enabled ? "success" : "neutral"}
                  icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                />
              ))}
              <BizStatusPill label={`Tax Mode: ${rules?.tax_profile?.mode ?? "GST_UNREGISTERED"}`} tone="info" />
              <BizStatusPill label={`Rule Gate: ${rules?.status ?? "—"}`} tone="neutral" />
            </div>
          </BizSectionCard>

          {/* Complete Business Profile Data Fields */}
          <BizSectionCard
            title="Every Business Identity, Tax, MSME & Banking Field"
            icon={<Building2 className="h-4 w-4 text-primary" />}
            actions={
              <Link href={ROUTES.admin.settingsBusinessSetupProfile} className="text-xs font-semibold text-primary hover:underline">
                Edit all profile fields →
              </Link>
            }
          >
            <BizFieldGrid columns={4}>
              <BizFieldTile label="Legal Name" value={bp?.legal_name} />
              <BizFieldTile label="Trade / Brand Name" value={bp?.trade_name || pub?.display_name} />
              <BizFieldTile label="Business Code" value={bp?.business_code} mono />
              <BizFieldTile label="Business Type" value={bp?.business_type?.replace(/_/g, " ")} />
              <BizFieldTile label="Year of Establishment" value={bp?.year_of_establishment} />
              <BizFieldTile label="GSTIN" value={bp?.gstin} mono />
              <BizFieldTile
                label="GST Registered / Mode"
                value={`${bp?.is_gst_registered ? "Yes" : "No"} · ${bp?.default_tax_mode ?? "NON_GST"}${bp?.gst_composition_scheme ? " (Composition)" : ""}`}
              />
              <BizFieldTile
                label="GST State Code / FY Start"
                value={`${bp?.gst_state_code || "—"} · Month ${bp?.financial_year_start_month ?? 4}`}
                mono
              />
              <BizFieldTile
                label="Showroom GPS (Admin Only)"
                value={bp?.latitude != null && bp?.longitude != null ? `${bp.latitude}, ${bp.longitude}` : "Not tagged"}
                mono
              />
              <BizFieldTile
                label="Serviceable Delivery Radius"
                value={bp?.serviceable_radius_km != null ? `${bp.serviceable_radius_km} km` : "Not set"}
              />
              <BizFieldTile label="PAN Number" value={bp?.pan_number} mono />
              <BizFieldTile label="TAN Number" value={bp?.tan_number} mono />
              <BizFieldTile label="CIN Number" value={bp?.cin_number} mono />
              <BizFieldTile label="Udyam / MSME Number" value={bp?.udyam_number} mono />
              <BizFieldTile label="MSME Enterprise Category" value={bp?.enterprise_type} />
              <BizFieldTile label="MSME Registered Name" value={bp?.enterprise_name} />
              <BizFieldTile label="NIC Activity Code" value={bp?.nic_code} mono />
              <BizFieldTile label="Trade License No." value={bp?.trade_license_number} mono />
              <BizFieldTile label="Shop & Establishment No." value={bp?.shop_act_number} mono />
              <BizFieldTile label="Authorized Signatory" value={bp?.authorized_signatory_name} />
              <BizFieldTile label="Signatory Designation" value={bp?.authorized_signatory_designation} />
              <BizFieldTile label="Bank Name" value={bp?.bank_name} />
              <BizFieldTile label="Bank Account No." value={bp?.bank_account_number} mono />
              <BizFieldTile label="Bank IFSC Code" value={bp?.bank_ifsc_code} mono />
              <BizFieldTile label="Bank Branch" value={bp?.bank_branch} />
              <BizFieldTile label="UPI ID" value={bp?.upi_id} mono />
              <BizFieldTile label="Primary Phone / Alternate" value={[bp?.primary_phone, bp?.alternate_phone].filter(Boolean).join(" / ")} />
              <BizFieldTile label="Primary Email" value={bp?.primary_email} />
              <BizFieldTile label="Website URL" value={bp?.website_url} />
              <BizFieldTile label="Business Hours" value={pub?.business_hours} />
              <BizFieldTile
                label="Showroom Open / Close"
                value={pub?.showroom_open_time || pub?.showroom_close_time ? `${String(pub?.showroom_open_time || "—").slice(0, 5)} – ${String(pub?.showroom_close_time || "—").slice(0, 5)}` : "Not set"}
              />
              <BizFieldTile
                label="Weekly Off Days"
                value={Array.isArray(pub?.weekly_off_days) && pub.weekly_off_days.length ? pub.weekly_off_days.join(", ") : "None set"}
              />
              <BizFieldTile label="Fallback Invoice / Receipt Prefix" value={[bp?.invoice_prefix || "—", bp?.receipt_prefix || "—"].join(" / ")} mono />
              <BizFieldTile label="Currency / Timezone" value={`${bp?.default_currency_code ?? "INR"} · ${bp?.timezone_name ?? "Asia/Kolkata"}`} />
              <BizFieldTile label="Legacy Data Migration Mode" value={bp?.is_legacy_migration} />
              <BizFieldTile label="Active Business Profile" value={bp?.is_active} />
            </BizFieldGrid>

            <BizFieldGrid columns={2}>
              <BizFieldTile label="Registered Billing Address" value={fullAddress} />
              <BizFieldTile label="Public Display Address & Local SEO Areas" value={[pub?.address_text, pub?.seo_local_area].filter(Boolean).join(" · ")} />
            </BizFieldGrid>
          </BizSectionCard>

          {/* Complete Rent & Lease Business Details & Operating Rules */}
          <BizSectionCard
            title="Rent & Lease Business Details & Operating Rules"
            icon={<FileText className="h-4 w-4 text-primary" />}
            actions={
              <>
                <Link href={ROUTES.admin.rentLease} className="text-xs font-semibold text-primary hover:underline">
                  Rent/Lease Cockpit →
                </Link>
                <Link href={ROUTES.admin.settingsLegalControls} className="text-xs font-semibold text-primary hover:underline">
                  Edit Rent/Lease Rules →
                </Link>
                <Link href={ROUTES.admin.settingsBusinessSetupPrintBranding} className="text-xs font-semibold text-primary hover:underline">
                  Edit Contract Terms →
                </Link>
              </>
            }
          >
            <BizFieldGrid columns={4}>
              <BizFieldTile
                label="Security Deposit Range (%)"
                value={`${policy?.rent_min_security_deposit_percent ?? "20.00"}% to ${policy?.rent_max_security_deposit_percent ?? "30.00"}% (Default ${policy?.rent_default_security_deposit_percent ?? "20.00"}%)`}
              />
              <BizFieldTile
                label="Default Monthly Rental Yield (%)"
                value={`${policy?.rent_default_monthly_yield_percent ?? "5.00"}% of asset value / month`}
              />
              <BizFieldTile
                label="Rent / Lease Tenure Windows"
                value={`Rent >= ${policy?.rent_min_tenure_months ?? 1} month · Lease ${policy?.lease_min_tenure_months ?? 6} to ${policy?.lease_max_tenure_months ?? 24} months`}
              />
              <BizFieldTile label="Monthly Grace Period" value={`${policy?.rent_lease_grace_period_days ?? 5} days`} />
              <BizFieldTile label="Arrears Repossession Cutoff" value={`${policy?.rent_lease_arrears_cutoff_days ?? 45} days overdue`} />
              <BizFieldTile label="Closure Written Notice" value={`${policy?.rent_lease_closure_notice_days ?? 30} days prior notice`} />
              <BizFieldTile label="Deposit Refund SLA" value={`${policy?.deposit_refund_min_working_days ?? 7} to ${policy?.deposit_refund_max_working_days ?? 15} working days`} />
              <BizFieldTile label="Return Inspection & Grades" value={policy?.deposit_refund_requires_inspection !== false ? "Required (Grade A-D)" : "Optional"} />
              <BizFieldTile label="KYC, Premises & Stock Gate" value={policy?.rent_lease_kyc_and_premises_required !== false ? "Mandatory + Stock Lock" : "Permissive"} />
              <BizFieldTile label="Sub-Leasing & Relocation" value={policy?.rent_lease_subletting_prohibited !== false ? "Strictly Prohibited" : "Allowed by contract"} />
              <BizFieldTile label="Lease Buyout / Ownership Transfer" value={policy?.lease_buyout_allowed !== false ? "Allowed on qualifying leases" : "Return only"} />
              <BizFieldTile label="SFEMI Participation on Rent/Lease" value="Excluded (Separate rails)" />
            </BizFieldGrid>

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
          </BizSectionCard>

          {/* Direct Sale, SFEMI & Legal Compliance Rules */}
          <BizSectionCard
            title="SFEMI, Direct Sale & Legal Compliance Rules"
            icon={<Scale className="h-4 w-4 text-primary" />}
            actions={
              <Link href={ROUTES.admin.settingsCompliancePolicies} className="text-xs font-semibold text-primary hover:underline">
                Open Compliance &amp; Policy Governance →
              </Link>
            }
          >
            <BizFieldGrid columns={4}>
              <BizFieldTile label="SFEMI Classification" value={policy?.plan_type?.replace(/_/g, " ")} />
              <BizFieldTile label="Promotional Benefit & Source" value={`${policy?.benefit_type?.replace(/_/g, " ") ?? "—"} · ${policy?.funding_source?.replace(/_/g, " ") ?? "—"}`} />
              <BizFieldTile label="Selection & Launch Status" value={`${policy?.selection_method?.replace(/_/g, " ") ?? "—"} · ${policy?.risk_status?.replace(/_/g, " ") ?? "—"}`} />
              <BizFieldTile label="SFEMI Advance Delivery Gate" value={`${policy?.sfemi_advance_delivery_min_percent ?? "60.00"}% to ${policy?.sfemi_advance_delivery_max_percent ?? "80.00"}% · ${policy?.sfemi_default_repossession_days ?? 30}d cutoff`} />
              <BizFieldTile label="Direct Sale Quote / Return Window" value={`Quote valid ${policy?.direct_sale_quotation_validity_days ?? 7}d · Return ${policy?.direct_sale_return_window_days ?? 3}d`} />
              <BizFieldTile label="Refund SLA / Late Charge" value={`${policy?.refund_sla_working_days ?? 7}w days · ${policy?.late_payment_charge_enabled ? policy?.late_payment_charge_label : "Late Charge Disabled"}`} />
              <BizFieldTile label="KYC Masking Enforced" value={policy?.kyc_masking_required} />
              <BizFieldTile label="Partner Receipt Admin Approval" value={policy?.partner_receipt_admin_approval_required} />
            </BizFieldGrid>
          </BizSectionCard>

          {/* Operational & Governance Workspaces (Action Tile Grid) */}
          <BizFieldGrid columns={4}>
            {operationalItems.map((item) => (
              <BizActionTile
                key={item.title}
                title={item.title}
                description={item.description}
                href={item.href}
                badge={item.badge}
                badgeTone={item.badgeTone}
              />
            ))}
          </BizFieldGrid>
        </div>
      ) : null}
    </BizWorkspaceTemplate>
  );
}
