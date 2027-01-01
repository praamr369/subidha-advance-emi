"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import {
  DocumentAmountSummary,
  DocumentAuditFooter,
  DocumentHeader,
  DocumentMetadataGrid,
  DocumentPage,
  DocumentPartyPanel,
  DocumentSignatureBlock,
  DocumentTermsBlock,
  DocumentTitleStrip,
} from "@/components/documents/document-shell";
import {
  ContractIdentityAnnexure,
  type AttachedPhotoIdProof,
} from "@/components/documents/ContractIdentityAnnexure";
import { PrintToolbar } from "@/components/documents/print-toolbar";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import { apiFetch } from "@/lib/api";
import {
  useLiveDocumentTheme,
  type DocumentCopyLabel,
} from "@/lib/documents/document-theme";
import {
  documentStatusWatermark,
  formatDocumentDate,
  formatDocumentDateTime,
  formatDocumentMoney,
  joinDocumentLines,
  safeDocumentText,
} from "@/lib/documents/formatters";
import { buildAdminSubscriptionRoute } from "@/lib/route-builders";
import QRCode from "react-qr-code";
const DynamicUpiQrModal = dynamic(() => import("@/components/payments/DynamicUpiQrModal"), { ssr: false });
import { openWhatsAppDirectModal } from "@/components/whatsapp/whatsapp-direct-events";

type PlanType = "RENT" | "LEASE";

type RentLeaseProfile = {
  security_deposit_percent?: string | null;
  monthly_yield_percent?: string | null;
  collection_start_date?: string | null;
  security_deposit_date?: string | null;
  overstay_days_basis?: number | null;
  security_deposit_amount?: string | null;
  refundable_security_deposit?: string | null;
  return_condition_status?: string | null;
  deduction_amount?: string | null;
  refund_amount?: string | null;
  refund_status?: string | null;
  return_inspection_notes?: string | null;
  handover_notes?: string | null;
  contract_terms_snapshot?: string | null;
  buyout_amount?: string | null;
  ownership_transfer_allowed?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
};

type ContractTermsBundle = {
  plan_type: string;
  dates: {
    rent_start_date?: string | null;
    collection_start_date?: string | null;
    security_deposit_date?: string | null;
    security_deposit_due_date?: string | null;
    security_deposit_paid_date?: string | null;
    handover_date?: string | null;
    expected_return_date?: string | null;
    contract_end_date?: string | null;
    actual_return_date?: string | null;
    overstay_days_basis?: number;
    overstay_days?: number;
    is_overstay?: boolean;
  };
  policy: {
    security_deposit_range_label?: string;
    grace_period_days?: number;
    arrears_cutoff_days?: number;
    closure_notice_days?: number;
    refund_window_label?: string;
    overstay_days_basis?: number;
    minimum_rental_policy?: string;
    damage_grades?: Array<{
      grade: string;
      label: string;
      deduction_percent: string;
    }>;
    damage_deduction_matrix_notes?: string;
  };
  items: Array<{
    id: number;
    product_id: number;
    product_name: string;
    product_code?: string;
    quantity: number;
    unit_base_price: string;
    total_base_price: string;
    monthly_yield_percent: string;
    overstay_daily_yield_percent?: string | null;
    effective_daily_yield_percent: string;
    daily_rate_line: string;
    is_accessory?: boolean;
    charge_mode?: string;
  }>;
  clauses: Array<{ title: string; text: string }>;
  custom_terms_snapshot?: string;
  recorded_overstay_deductions?: Array<{
    id: number;
    transaction_number: string;
    amount: string;
    as_of_date?: string | null;
    overstay_days?: number | null;
    reason?: string;
    transaction_date?: string | null;
  }>;
  overstay_summary?: {
    overstay_days?: number;
    gross_overstay_amount?: string;
    already_charged_amount?: string;
    net_chargeable_amount?: string;
    deposit_refundable_remaining?: string;
    customer_shortfall?: string;
  };
  date_amendment_history?: Array<{
    event: string;
    at?: string | null;
    by?: string | null;
    reason?: string;
    changes?: Record<string, unknown>;
  }>;
};

type FinancialSummary = {
  paid_amount?: string | null;
  pending_amount?: string | null;
  remaining_amount?: string | null;
  outstanding_amount?: string | null;
};

type ContractItemRecord = {
  id: number;
  product_id: number;
  product_name: string;
  product_code?: string;
  sku?: string;
  category?: string;
  quantity: number;
  unit_base_price: string;
  total_base_price: string;
  monthly_yield_percent: string;
  monthly_amount: string;
  security_deposit_amount: string;
};

type SubscriptionContractRecord = {
  id: number;
  subscription_number?: string | null;
  contract_reference?: string | null;
  contract_items?: ContractItemRecord[] | null;
  customer?: number | null;
  customer_id?: number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  product_name?: string | null;
  product_code?: string | null;
  plan_type?: string | null;
  tenure_months?: number | null;
  start_date?: string | null;
  created_at?: string | null;
  total_amount?: string | null;
  monthly_amount?: string | null;
  status?: string | null;
  branch_name?: string | null;
  branch_code?: string | null;
  delivery_status?: string | null;
  fulfillment_status?: string | null;
  customer_kyc_status?: string | null;
  customer_profile_photo_url?: string | null;
  customer_signature_url?: string | null;
  customer_signature_signed_at?: string | null;
  customer_photo_id_proof?: AttachedPhotoIdProof | null;
  financial_summary?: FinancialSummary | null;
  rent_profile?: RentLeaseProfile | null;
  lease_profile?: RentLeaseProfile | null;
  contract_terms_bundle?: ContractTermsBundle | null;
  documents?: Array<{
    id: number;
    document_type: string;
    verification_status?: string | null;
    file_url?: string | null;
    notes?: string | null;
    created_at?: string | null;
  }> | null;
};

type CustomerRecord = {
  id: number;
  name?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  email?: string | null;
  kyc_status?: string | null;
  profile_photo_url?: string | null;
  signature_url?: string | null;
  signature_updated_at?: string | null;
};

type ProductPossessionRecord = {
  id?: number | null;
  status?: string | null;
  handover_date?: string | null;
  expected_return_date?: string | null;
  actual_return_date?: string | null;
  handover_condition_notes?: string | null;
  return_condition_notes?: string | null;
  serial_number?: string | null;
};

function statusToken(value: string | null | undefined): string {
  return safeDocumentText(value, "UNKNOWN").toUpperCase();
}

function isRentLeasePlan(value: string | null | undefined): value is PlanType {
  const token = statusToken(value);
  return token === "RENT" || token === "LEASE";
}

function contractReference(subscription: SubscriptionContractRecord): string {
  return (
    safeDocumentText(subscription.contract_reference, "") ||
    safeDocumentText(subscription.subscription_number, "") ||
    `SUB-${subscription.id}`
  );
}

function customerAddress(customer: CustomerRecord | null): string {
  if (!customer) return "—";
  return joinDocumentLines([customer.address, customer.city]);
}

function profileFor(subscription: SubscriptionContractRecord): RentLeaseProfile | null {
  const planType = statusToken(subscription.plan_type);
  if (planType === "RENT") return subscription.rent_profile ?? null;
  if (planType === "LEASE") return subscription.lease_profile ?? null;
  return null;
}

function buildContractTerms(subscription: SubscriptionContractRecord, profile: RentLeaseProfile | null): string[] {
  const bundle = subscription.contract_terms_bundle;
  const terms: string[] = [];
  if (bundle?.clauses?.length) {
    for (const clause of bundle.clauses) {
      terms.push(`${clause.title}: ${clause.text}`);
    }
  } else {
    const planType = statusToken(subscription.plan_type) === "LEASE" ? "Lease" : "Rent";
    terms.push(
      `${planType} contract amount, monthly amount, tenure, deposit, refund, and deduction values are displayed only from backend contract records.`,
      "Minimum 1-month rental applies once furniture is handed over, including short-term returns (1 day, 2 days, or 1 week).",
      "Overstay past the contract end / expected return date accrues per-item daily yield charges (monthly yield % divided by days basis, or item daily yield override) deducted from the held security deposit; any excess remains payable by the customer.",
      "Contract dates and daily yield rates may be amended only with an audited reason; collected rent/deposit receipts are never overwritten.",
      "Refundable security deposit remains subject to backend deposit liability, return inspection, damage grades, deduction, and refund controls."
    );
  }
  const snapshot = safeDocumentText(profile?.contract_terms_snapshot, "");
  if (snapshot && !snapshot.includes("Overstay / Holdover Daily Yield Policy")) {
    terms.push(snapshot);
  }
  terms.push(
    "This print copy is generated from backend records and is not itself a payment receipt, refund approval, possession handover, stock movement, or accounting posting."
  );
  return terms;
}

export default function AdminRentLeaseContractPrintPage() {
  const params = useParams<{ id: string }>();
  const contractId = params?.id;
  const [subscription, setSubscription] = useState<SubscriptionContractRecord | null>(null);
  const [customer, setCustomer] = useState<CustomerRecord | null>(null);
  const [possession, setPossession] = useState<ProductPossessionRecord | null>(null);
  const [copyLabel, setCopyLabel] = useState<DocumentCopyLabel>("Original");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [upiQrModalOpen, setUpiQrModalOpen] = useState(false);
  const docTheme = useLiveDocumentTheme();

  useEffect(() => {
    let mounted = true;

    async function loadContract() {
      if (!contractId) return;
      setLoading(true);
      setError(null);

      try {
        const subscriptionPayload = await apiFetch<SubscriptionContractRecord>(
          `/admin/subscriptions/${contractId}/`,
          { cache: "no-store" }
        );

        if (!subscriptionPayload.documents || subscriptionPayload.documents.length === 0) {
          try {
            const docsRes = await apiFetch<{ results?: SubscriptionContractRecord["documents"] }>(
              `/admin/subscriptions/${contractId}/documents/`,
              { cache: "no-store" }
            );
            if (docsRes?.results?.length) {
              subscriptionPayload.documents = docsRes.results;
            }
          } catch {
            // Secondary document fetch failed; proceed with payload documents
          }
        }

        let customerPayload: CustomerRecord | null = null;
        let possessionPayload: ProductPossessionRecord | null = null;
        const customerId = subscriptionPayload.customer_id ?? subscriptionPayload.customer;

        if (customerId != null) {
          try {
            customerPayload = await apiFetch<CustomerRecord>(
              `/admin/customers/${customerId}/`,
              { cache: "no-store" }
            );
          } catch {
            customerPayload = null;
          }
        }

        try {
          possessionPayload = await apiFetch<ProductPossessionRecord>(
            `/admin/contracts/${contractId}/possession/`,
            { cache: "no-store" }
          );
        } catch {
          possessionPayload = null;
        }

        if (!mounted) return;
        setSubscription(subscriptionPayload);
        setCustomer(customerPayload);
        setPossession(possessionPayload);
      } catch (err) {
        if (!mounted) return;
        setSubscription(null);
        setCustomer(null);
        setPossession(null);
        setError(err instanceof Error ? err.message : "Failed to load rent/lease contract.");
      } finally {
        if (mounted) setLoading(false);
      }
    }

    void loadContract();

    return () => {
      mounted = false;
    };
  }, [contractId]);

  const generatedAt = useMemo(() => new Date().toISOString(), []);

  const customerSignatureDoc = useMemo(() => {
    if (!subscription?.documents?.length) return null;
    return (
      subscription.documents.find(
        (doc) => doc.document_type === "CUSTOMER_SIGNATURE" && doc.file_url
      ) || null
    );
  }, [subscription?.documents]);

  const customerPhotoDoc = useMemo(() => {
    if (!subscription?.documents?.length) return null;
    return (
      subscription.documents.find(
        (doc) => doc.document_type === "CUSTOMER_PHOTO" && doc.file_url
      ) || null
    );
  }, [subscription?.documents]);

  if (loading) {
    return <ERPLoadingState label="Loading rent/lease contract..." />;
  }

  if (error || !subscription) {
    return (
      <ERPErrorState
        title="Unable to load rent/lease contract"
        description={error || "The requested rent/lease contract could not be loaded."}
      />
    );
  }

  if (!isRentLeasePlan(subscription.plan_type)) {
    return (
      <ERPErrorState
        title="Not a rent/lease contract"
        description="This print route is only for RENT or LEASE subscription-backed contracts."
      />
    );
  }

  const planType = statusToken(subscription.plan_type) as PlanType;
  const profile = profileFor(subscription);
  const termsBundle = subscription.contract_terms_bundle ?? null;
  const bundleDates = termsBundle?.dates ?? null;
  const bundlePolicy = termsBundle?.policy ?? null;
  const daysBasis = bundleDates?.overstay_days_basis ?? bundlePolicy?.overstay_days_basis ?? profile?.overstay_days_basis ?? 30;
  const reference = contractReference(subscription);
  const status = statusToken(subscription.status);
  const outstanding =
    subscription.financial_summary?.outstanding_amount ??
    subscription.financial_summary?.remaining_amount ??
    subscription.financial_summary?.pending_amount;
  const watermark = documentStatusWatermark(status);

  const customerSignatureUrl =
    customerSignatureDoc?.file_url ??
    subscription.customer_signature_url ??
    customer?.signature_url ??
    null;
  const customerPhotoUrl =
    customerPhotoDoc?.file_url ??
    subscription.customer_profile_photo_url ??
    customer?.profile_photo_url ??
    null;
  const rawSigTs =
    customerSignatureDoc?.created_at ??
    subscription.customer_signature_signed_at ??
    customer?.signature_updated_at ??
    null;
  const customerSignatureTimestamp = rawSigTs ? formatDocumentDateTime(rawSigTs) : null;

  const resolvedUpiId = (docTheme.upiId || "").trim() || "subidha@upi";
  const resolvedMerchantName = (docTheme.businessName || "").trim() || "Subidha Furniture";
  const monthlyAmt = Number(subscription?.monthly_amount || 0);
  const depositAmt = Number(profile?.security_deposit_amount || 0);

  const rentUpiUri = (() => {
    if (!subscription || monthlyAmt <= 0) return "";
    const params = new URLSearchParams();
    params.set("pa", resolvedUpiId);
    params.set("pn", resolvedMerchantName);
    params.set("am", monthlyAmt.toFixed(2));
    params.set("cu", "INR");
    params.set("tn", `Monthly Rent ${reference}`);
    return `upi://pay?${params.toString()}`;
  })();

  const depositUpiUri = (() => {
    if (!subscription || depositAmt <= 0) return "";
    const params = new URLSearchParams();
    params.set("pa", resolvedUpiId);
    params.set("pn", resolvedMerchantName);
    params.set("am", depositAmt.toFixed(2));
    params.set("cu", "INR");
    params.set("tn", `Security Deposit ${reference}`);
    return `upi://pay?${params.toString()}`;
  })();

  return (
    <>
      <PrintToolbar
        copyLabel={copyLabel}
        onCopyLabelChange={setCopyLabel}
        backHref={buildAdminSubscriptionRoute(subscription.id)}
        onUpiQrClick={() => setUpiQrModalOpen(true)}
        onWhatsAppShare={() => {
          openWhatsAppDirectModal({
            partyType: "CUSTOMER",
            isRegistered: Boolean(subscription.customer),
            customerId: subscription.customer ?? null,
            subscriptionId: subscription.id,
            phone: subscription.customer_phone || customer?.phone || "",
            email: customer?.email || "",
            name: subscription.customer_name || customer?.name || "Customer",
            eventType: String(status || "").toUpperCase() === "ACTIVE" ? "CONTRACT_ACTIVATED" : "CONTRACT_CREATED",
            ref: reference,
            product: subscription.product_name || `${planType} Contract`,
            amount: String(subscription.monthly_amount || "0"),
            tenure: subscription.tenure_months ?? undefined,
            status,
            planLabel: planType,
            docUrl: subscription.customer ? "/customer/contracts" : "",
            pdfApiPath: planType === "LEASE"
              ? `/admin/lease-contracts/${subscription.id}/pdf/`
              : `/admin/rent-contracts/${subscription.id}/pdf/`,
            pdfFilename: `contract-${String(reference).replace(/\//g, "-")}.pdf`,
            sourceModel: "Subscription",
            sourceId: String(subscription.id),
          });
        }}
      />
      <DocumentPage watermark={watermark} theme={docTheme}>
        <DocumentHeader
          copyLabel={copyLabel}
          documentNo={reference}
          documentDate={formatDocumentDate(subscription.start_date || subscription.created_at)}
        />

        <DocumentTitleStrip
          title="RENT / LEASE AGREEMENT"
          subtitle="Read-only agreement generated from backend rent/lease subscription records."
          status={`${planType} · ${status}`}
        />

        <DocumentMetadataGrid
          items={[
            { label: "Contract Ref", value: reference },
            { label: "Contract Type", value: planType === "RENT" ? "Rent" : "Lease" },
            { label: "Status", value: status },
            { label: "Branch", value: safeDocumentText(subscription.branch_name || subscription.branch_code) },
            { label: `${planType === "RENT" ? "Rent" : "Lease"} Start Date`, value: formatDocumentDate(bundleDates?.rent_start_date || subscription.start_date) },
            { label: "Collection Start Date", value: formatDocumentDate(bundleDates?.collection_start_date || profile?.collection_start_date || subscription.start_date) },
            { label: "Security Deposit Date", value: formatDocumentDate(bundleDates?.security_deposit_date || profile?.security_deposit_date || subscription.start_date) },
            { label: "Deposit Paid Date", value: bundleDates?.security_deposit_paid_date ? formatDocumentDate(bundleDates.security_deposit_paid_date) : "Pending / Unpaid" },
            { label: "Product Handover Date", value: formatDocumentDate(bundleDates?.handover_date || possession?.handover_date) },
            { label: "Contract End / Return Due", value: formatDocumentDate(bundleDates?.expected_return_date || possession?.expected_return_date) },
            { label: "Actual Return Date", value: formatDocumentDate(bundleDates?.actual_return_date || possession?.actual_return_date) },
            { label: "Tenure / Overstay Basis", value: `${typeof subscription.tenure_months === "number" ? `${subscription.tenure_months} months` : "—"} · ${daysBasis}d/mo` },
          ]}
        />

        <DocumentPartyPanel
          parties={[
            {
              title: "Customer",
              name: subscription.customer_name || customer?.name,
              phone: subscription.customer_phone || customer?.phone,
              email: customer?.email,
              address: customerAddress(customer),
              photoUrl: customerPhotoUrl,
            },
            {
              title: "Business",
              name: docTheme.businessName,
              phone: docTheme.phone,
              email: docTheme.email,
              address: docTheme.addressLines.join("\n"),
            },
          ]}
        />

        <section className="document-card my-4 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-black uppercase tracking-[0.12em] text-[#8a5a22]">
              {subscription.contract_items && subscription.contract_items.length > 0
                ? `Furniture Assets & Overstay Daily Yield Rates (${subscription.contract_items.length})`
                : "Asset / Product"}
            </div>
            <div className="text-[10px] font-semibold text-[#8a7255]">
              Overstay Basis: {daysBasis} days / month
            </div>
          </div>
          {termsBundle?.items && termsBundle.items.length > 0 ? (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[10px] font-black uppercase tracking-[0.1em] text-[#8a7255]">
                    <th className="py-1.5 px-2">Item</th>
                    <th className="py-1.5 px-2">Code</th>
                    <th className="py-1.5 px-2 text-center">Qty</th>
                    <th className="py-1.5 px-2 text-right">Base Total</th>
                    <th className="py-1.5 px-2 text-right">Mo. Yield</th>
                    <th className="py-1.5 px-2 text-right">Overstay Daily Yield</th>
                    <th className="py-1.5 px-2 text-right">Deposit Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {termsBundle.items.map((itm) => {
                    const matching = subscription.contract_items?.find((c) => c.id === itm.id);
                    return (
                      <tr key={itm.id} className="text-[#2f2418]">
                        <td className="py-2 px-2 font-semibold">
                          {itm.product_name}
                          {itm.is_accessory && itm.charge_mode === "FREE" ? (
                            <span className="ml-1 text-[10px] font-normal text-muted-foreground">(Free Included)</span>
                          ) : null}
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px]">{itm.product_code || "—"}</td>
                        <td className="py-2 px-2 text-center font-semibold">{itm.quantity}</td>
                        <td className="py-2 px-2 text-right font-mono font-semibold">{formatDocumentMoney(itm.total_base_price)}</td>
                        <td className="py-2 px-2 text-right font-mono font-bold text-[#8a5a22]">
                          {matching ? formatDocumentMoney(matching.monthly_amount) : `${itm.monthly_yield_percent}%`}
                          <span className="ml-1 text-[10px] font-normal text-muted-foreground">({itm.monthly_yield_percent}%)</span>
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-semibold text-[#7a3f12]">
                          {formatDocumentMoney(itm.daily_rate_line)}/d
                          <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                            ({itm.effective_daily_yield_percent}%/d)
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-semibold text-[#8a5a22]">
                          {matching ? formatDocumentMoney(matching.security_deposit_amount) : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : subscription.contract_items && subscription.contract_items.length > 0 ? (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[10px] font-black uppercase tracking-[0.1em] text-[#8a7255]">
                    <th className="py-1.5 px-2">Item</th>
                    <th className="py-1.5 px-2">Code</th>
                    <th className="py-1.5 px-2 text-center">Qty</th>
                    <th className="py-1.5 px-2 text-right">Unit Price</th>
                    <th className="py-1.5 px-2 text-right">Line Total</th>
                    <th className="py-1.5 px-2 text-right">Monthly {planType === "RENT" ? "Rent" : "Lease"}</th>
                    <th className="py-1.5 px-2 text-right">Deposit Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {subscription.contract_items.map((itm) => (
                    <tr key={itm.id} className="text-[#2f2418]">
                      <td className="py-2 px-2 font-semibold">{itm.product_name}</td>
                      <td className="py-2 px-2 font-mono text-[11px]">{itm.product_code || "—"}</td>
                      <td className="py-2 px-2 text-center font-semibold">{itm.quantity}</td>
                      <td className="py-2 px-2 text-right font-mono">{formatDocumentMoney(itm.unit_base_price)}</td>
                      <td className="py-2 px-2 text-right font-mono font-semibold">{formatDocumentMoney(itm.total_base_price)}</td>
                      <td className="py-2 px-2 text-right font-mono font-bold text-[#8a5a22]">
                        {formatDocumentMoney(itm.monthly_amount)}
                        <span className="ml-1 text-[10px] font-normal text-muted-foreground">({itm.monthly_yield_percent}%)</span>
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-semibold text-[#8a5a22]">
                        {formatDocumentMoney(itm.security_deposit_amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Asset / Product</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">{safeDocumentText(subscription.product_name)}</div>
              </div>
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Code</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">{safeDocumentText(subscription.product_code)}</div>
              </div>
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Serial / Identifier</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">{safeDocumentText(possession?.serial_number)}</div>
              </div>
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Expected Return</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">{formatDocumentDate(possession?.expected_return_date)}</div>
              </div>
            </div>
          )}
        </section>

        <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
          <section className="document-card rounded-xl border border-border bg-card p-4">
            <div className="text-[11px] font-black uppercase tracking-[0.12em] text-[#8a5a22]">Commercial Terms</div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Monthly {planType === "RENT" ? "Rent" : "Lease"}</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">{formatDocumentMoney(subscription.monthly_amount)}</div>
              </div>
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Payment Cycle</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">Monthly</div>
              </div>
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Handover Date</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">{formatDocumentDate(possession?.handover_date)}</div>
              </div>
              <div>
                <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Actual Return</div>
                <div className="mt-1 text-sm font-semibold text-[#2f2418]">{formatDocumentDate(possession?.actual_return_date)}</div>
              </div>
              {planType === "LEASE" ? (
                <>
                  <div>
                    <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Buyout Amount</div>
                    <div className="mt-1 text-sm font-semibold text-[#2f2418]">{profile?.buyout_amount ? formatDocumentMoney(profile.buyout_amount) : "—"}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Ownership Transfer</div>
                    <div className="mt-1 text-sm font-semibold text-[#2f2418]">{profile?.ownership_transfer_allowed ? "Allowed" : "Not allowed"}</div>
                  </div>
                </>
              ) : null}
            </div>

            <div className="mt-4 rounded-xl border border-[#eadcc6] bg-[#fff6e4] px-4 py-3 text-xs leading-5 text-[#6f5c46]">
              <strong>Billing &amp; Overstay Rule:</strong> Collection begins on{" "}
              <strong>{formatDocumentDate(bundleDates?.collection_start_date || subscription.start_date)}</strong>{" "}
              (grace period: {bundlePolicy?.grace_period_days ?? 5} day(s)). Minimum 1-month rent applies once handed over.
              Retaining any item past{" "}
              <strong>{formatDocumentDate(bundleDates?.expected_return_date || possession?.expected_return_date)}</strong>{" "}
              accrues per-item daily yield charges ({daysBasis}-day basis) deducted from the security deposit; any shortfall remains payable.
            </div>
          </section>

          <DocumentAmountSummary
            rows={[
              { label: "Contract Value", value: formatDocumentMoney(subscription.total_amount), strong: true },
              { label: `Monthly ${planType === "RENT" ? "Rent" : "Lease"}`, value: formatDocumentMoney(subscription.monthly_amount) },
              { label: "Security Deposit", value: formatDocumentMoney(profile?.security_deposit_amount), strong: true },
              { label: "Refundable Deposit", value: formatDocumentMoney(profile?.refundable_security_deposit) },
              { label: "Deduction Amount", value: formatDocumentMoney(profile?.deduction_amount) },
              { label: "Refund Amount", value: formatDocumentMoney(profile?.refund_amount) },
              { label: "Outstanding / Balance", value: formatDocumentMoney(outstanding), strong: true, danger: Number(outstanding ?? 0) > 0 },
            ]}
          />
          <div className="my-3 grid gap-3 sm:grid-cols-2">
            {monthlyAmt > 0 && rentUpiUri ? (
              <div className="document-card flex items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50/50 p-3">
                <div>
                  <div className="text-[10px] font-black uppercase tracking-wider text-indigo-900">
                    Monthly {planType === "RENT" ? "Rent" : "Lease"} · UPI Scan
                  </div>
                  <div className="mt-0.5 text-xs text-indigo-950 font-bold font-mono">
                    {formatDocumentMoney(subscription.monthly_amount)}
                  </div>
                  <div className="text-[9px] text-stone-500 font-mono">
                    UPI: {resolvedUpiId}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setUpiQrModalOpen(true)}
                  className="shrink-0 bg-white p-1 rounded-lg border border-indigo-200 shadow-2xs hover:border-indigo-400 transition cursor-pointer print:cursor-default"
                  title="Click to open dynamic price-written QR pay dialog"
                >
                  <QRCode value={rentUpiUri} size={54} />
                </button>
              </div>
            ) : null}
            {depositAmt > 0 && depositUpiUri ? (
              <div className="document-card flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                <div>
                  <div className="text-[10px] font-black uppercase tracking-wider text-amber-900">
                    Security Deposit · UPI Scan
                  </div>
                  <div className="mt-0.5 text-xs text-amber-950 font-bold font-mono">
                    {formatDocumentMoney(profile?.security_deposit_amount)}
                  </div>
                  <div className="text-[9px] text-stone-500 font-mono">
                    UPI: {resolvedUpiId}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setUpiQrModalOpen(true)}
                  className="shrink-0 bg-white p-1 rounded-lg border border-amber-200 shadow-2xs hover:border-amber-400 transition cursor-pointer print:cursor-default"
                  title="Click to open dynamic price-written QR pay dialog"
                >
                  <QRCode value={depositUpiUri} size={54} />
                </button>
              </div>
            ) : null}
          </div>
        </div>

        <section className="document-card my-5 rounded-xl border border-border bg-card p-4">
          <div className="text-xs font-black uppercase tracking-[0.12em] text-[#6f4e27]">Security Deposit, Damage Grades &amp; Refund Policy</div>
          <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Deposit % (Range)</div>
              <div className="mt-1 text-sm font-semibold text-[#2f2418]">
                {safeDocumentText(profile?.security_deposit_percent)}% ({bundlePolicy?.security_deposit_range_label ?? "20%–30%"})
              </div>
            </div>
            <div>
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Refund Window</div>
              <div className="mt-1 text-sm font-semibold text-[#2f2418]">{bundlePolicy?.refund_window_label ?? "7–15 working days"}</div>
            </div>
            <div>
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Arrears Cutoff / Notice</div>
              <div className="mt-1 text-sm font-semibold text-[#2f2418]">
                {bundlePolicy?.arrears_cutoff_days ?? 45}d cutoff · {bundlePolicy?.closure_notice_days ?? 30}d notice
              </div>
            </div>
            <div>
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Refund / Return Status</div>
              <div className="mt-1 text-sm font-semibold text-[#2f2418]">
                {safeDocumentText(profile?.refund_status)} · {safeDocumentText(profile?.return_condition_status)}
              </div>
            </div>
          </div>
          {bundlePolicy?.damage_grades && bundlePolicy.damage_grades.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {bundlePolicy.damage_grades.map((g) => (
                <span key={g.grade} className="rounded-md border border-[#eadcc6] bg-[#fffaf0] px-2.5 py-1 text-[11px] font-semibold text-[#5b4630]">
                  {g.grade}: {g.deduction_percent}% deduction
                </span>
              ))}
            </div>
          ) : null}
          <p className="mt-3 text-xs leading-5 text-[#6f5c46]">
            Security deposit is a refundable customer liability (not business income). Unpaid rent offsets, overstay daily yield charges, damage deductions, and recovery/transport costs are recorded separately through append-only backend controls.
          </p>
        </section>

        {termsBundle?.recorded_overstay_deductions && termsBundle.recorded_overstay_deductions.length > 0 ? (
          <section className="document-card my-5 rounded-xl border border-amber-300 bg-amber-50/40 p-4">
            <div className="text-xs font-black uppercase tracking-[0.12em] text-amber-900">
              Recorded Overstay Daily Yield Deductions (From Security Deposit)
            </div>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-amber-200 text-[10px] font-black uppercase tracking-[0.1em] text-amber-800">
                    <th className="py-1.5 pr-3">Voucher</th>
                    <th className="py-1.5 pr-3">Date</th>
                    <th className="py-1.5 pr-3">As-Of</th>
                    <th className="py-1.5 pr-3 text-right">Days</th>
                    <th className="py-1.5 pr-3 text-right">Deducted</th>
                    <th className="py-1.5">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-amber-200/70">
                  {termsBundle.recorded_overstay_deductions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-1.5 pr-3 font-mono">{tx.transaction_number}</td>
                      <td className="py-1.5 pr-3">{formatDocumentDate(tx.transaction_date)}</td>
                      <td className="py-1.5 pr-3">{formatDocumentDate(tx.as_of_date)}</td>
                      <td className="py-1.5 pr-3 text-right font-semibold">{tx.overstay_days ?? 0}</td>
                      <td className="py-1.5 pr-3 text-right font-mono font-bold">{formatDocumentMoney(tx.amount)}</td>
                      <td className="py-1.5 text-[#6f5c46]">{tx.reason || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {termsBundle?.date_amendment_history && termsBundle.date_amendment_history.length > 0 ? (
          <section className="document-card my-5 rounded-xl border border-border bg-card p-4">
            <div className="text-xs font-black uppercase tracking-[0.12em] text-[#6f4e27]">
              Date Amendment History (Audited)
            </div>
            <div className="mt-2 space-y-2 text-xs">
              {termsBundle.date_amendment_history.map((entry, idx) => (
                <div key={`${entry.event}-${entry.at ?? idx}`} className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                  <div className="flex flex-wrap justify-between gap-2 font-semibold text-[#2f2418]">
                    <span>{entry.event.replaceAll("_", " ")}</span>
                    <span className="text-[11px] font-normal text-[#8a7255]">
                      {entry.by ? `${entry.by} · ` : ""}{formatDocumentDate(entry.at)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[#6f5c46]">
                    {Object.entries(entry.changes || {}).map(([field, val]) => {
                      if (Array.isArray(val)) return <span key={field}>{field}: {val.length} item(s)</span>;
                      const diff = val as { old?: string | number | null; new?: string | number | null };
                      return (
                        <span key={field}>
                          {field.replaceAll("_", " ")}: {String(diff?.old ?? "—")} → <strong>{String(diff?.new ?? "—")}</strong>
                        </span>
                      );
                    })}
                  </div>
                  {entry.reason ? <div className="mt-0.5 text-[#6f5c46]">Reason: {entry.reason}</div> : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <section className="document-card my-5 rounded-xl border border-border bg-card p-4">
          <div className="text-xs font-black uppercase tracking-[0.12em] text-[#6f4e27]">Return / Handover Condition</div>
          <div className="mt-2 grid gap-4 md:grid-cols-2">
            <div>
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Handover Notes</div>
              <div className="mt-1 whitespace-pre-line text-sm leading-5 text-[#6f5c46]">{safeDocumentText(profile?.handover_notes || possession?.handover_condition_notes)}</div>
            </div>
            <div>
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a7255]">Return / Damage Notes</div>
              <div className="mt-1 whitespace-pre-line text-sm leading-5 text-[#6f5c46]">{safeDocumentText(profile?.return_inspection_notes || possession?.return_condition_notes)}</div>
            </div>
          </div>
        </section>

        <DocumentTermsBlock terms={buildContractTerms(subscription, profile)} />

        <section className="document-card my-5 rounded-xl border border-border bg-card p-4">
          <div className="text-xs font-black uppercase tracking-[0.12em] text-[#6f4e27]">Customer Obligations</div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-[#6f5c46]">
            <li>Pay monthly rent/lease dues and preserve system receipts.</li>
            <li>Use the asset responsibly and report damage, service issues, address changes, or return requests through approved workflows.</li>
            <li>Return or hand over the asset with accessories and condition details as recorded by shop staff.</li>
          </ul>
        </section>

        <section className="document-card my-5 rounded-xl border border-border bg-card p-4">
          <div className="text-xs font-black uppercase tracking-[0.12em] text-[#6f4e27]">Business Obligations</div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-[#6f5c46]">
            <li>Maintain auditable contract, billing, receipt, deposit liability, delivery, possession, and return-inspection records.</li>
            <li>Process deposit deduction and refund only from approved backend workflows and recorded return condition evidence.</li>
            <li>Keep accounting, reconciliation, stock, and delivery state changes separate from this read-only print document.</li>
          </ul>
        </section>

        <DocumentSignatureBlock
          labels={[
            docTheme.signatureLabels.customer,
            docTheme.signatureLabels.authorized,
          ]}
          customerSignatureUrl={customerSignatureUrl}
          customerSignatureTimestamp={customerSignatureTimestamp}
        />

        <ContractIdentityAnnexure
          customerName={subscription.customer_name || customer?.name}
          customerPhone={subscription.customer_phone || customer?.phone}
          kycStatus={subscription.customer_kyc_status || customer?.kyc_status}
          photoUrl={customerPhotoUrl}
          signatureUrl={customerSignatureUrl}
          signatureTimestamp={customerSignatureTimestamp}
          photoIdProof={subscription.customer_photo_id_proof}
        />

        <div className="document-screen-only mt-5 flex justify-between gap-4 text-xs text-[#7c6a56]">
          <Link href={buildAdminSubscriptionRoute(subscription.id)} className="font-semibold text-[#6f4e27] underline-offset-4 hover:underline">
            Back to subscription record
          </Link>
          <span>Read-only contract print generated from existing backend payloads.</span>
        </div>

        <DocumentAuditFooter generatedAt={generatedAt} />
      </DocumentPage>

      {upiQrModalOpen && subscription && (
        <DynamicUpiQrModal
          isOpen={upiQrModalOpen}
          onClose={() => setUpiQrModalOpen(false)}
          title={`${planType === "RENT" ? "Rent" : "Lease"} Agreement Payment QR`}
          subtitle={`${reference} · ${subscription.customer_name || ""}`}
          referenceNo={reference}
          customerName={subscription.customer_name || customer?.name || ""}
          customerPhone={subscription.customer_phone || customer?.phone || ""}
          customerId={subscription.customer_id ?? subscription.customer ?? null}
          defaultAmount={depositAmt > 0 ? depositAmt : monthlyAmt > 0 ? monthlyAmt : Number(outstanding || 0)}
          sourceType="SUBSCRIPTION"
          sourceId={subscription.id}
          presets={[
            ...(depositAmt > 0 ? [{
              label: "Security Deposit",
              amount: depositAmt,
              description: "Security deposit amount",
              defaultNote: `Security Deposit for ${reference}`,
            }] : []),
            ...(monthlyAmt > 0 ? [{
              label: `Monthly ${planType === "RENT" ? "Rent" : "Lease"}`,
              amount: monthlyAmt,
              description: `Monthly installment`,
              defaultNote: `Monthly Rent for ${reference}`,
            }] : []),
            ...(depositAmt > 0 && monthlyAmt > 0 ? [{
              label: "Rent + Security Deposit",
              amount: monthlyAmt + depositAmt,
              description: "Combined monthly rent and security deposit",
              defaultNote: `Rent & Security Deposit for ${reference}`,
            }] : []),
            ...(Number(outstanding || 0) > 0 ? [{
              label: "Total Outstanding",
              amount: Number(outstanding),
              description: "Total contract dues",
              defaultNote: `Contract Outstanding for ${reference}`,
            }] : []),
          ]}
        />
      )}
    </>
  );
}
