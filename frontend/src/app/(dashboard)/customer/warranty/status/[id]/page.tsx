"use client";

import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { ExternalLink, Phone, ShieldCheck, UploadCloud, Wrench } from "lucide-react";

import CustomerPageShell from "@/components/layout/CustomerPageShell";
import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import {
  getCustomerServiceRequest,
  openAuthenticatedBillFile,
  openServiceDocumentPdf,
  uploadCustomerWarrantyBill,
  type ServiceWarrantyRequest,
} from "@/services/service-warranty";

type LegacyClaimStatus = {
  id: number;
  product_name?: string | null;
  warranty_type?: string;
  claim_status?: string;
  status?: string;
  defect_description?: string;
  recommended_remedy?: string;
  claim_submitted_at?: string;
  approved_at?: string | null;
  resolved_at?: string | null;
};

const SERVICE_STEPS = [
  { key: "SUBMITTED", label: "Submitted" },
  { key: "BILL_VERIFICATION_PENDING", label: "Bill Check" },
  { key: "WARRANTY_APPROVED_FREE", label: "Approved" },
  { key: "TECHNICIAN_ASSIGNED", label: "Assigned" },
  { key: "IN_PROGRESS", label: "In Service" },
  { key: "COMPLETED", label: "Completed" },
];

export default function CustomerWarrantyAndServiceStatusPage() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const isServiceKind = searchParams.get("kind") === "service";

  const [serviceReq, setServiceReq] = useState<ServiceWarrantyRequest | null>(null);
  const [legacyClaim, setLegacyClaim] = useState<LegacyClaimStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploadingBill, setUploadingBill] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        if (isServiceKind) {
          const d = await getCustomerServiceRequest(id);
          if (active) setServiceReq(d);
        } else {
          try {
            const d = (await apiFetch(apiPaths.warranty.claimStatus(id))) as LegacyClaimStatus;
            if (active) setLegacyClaim(d);
          } catch {
            const d = await getCustomerServiceRequest(id);
            if (active) setServiceReq(d);
          }
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Could not load request details.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, isServiceKind]);

  async function handleBillUpload(file: File) {
    if (!serviceReq) return;
    setUploadingBill(true);
    try {
      const updated = await uploadCustomerWarrantyBill(serviceReq.id, file);
      setServiceReq(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload bill.");
    } finally {
      setUploadingBill(false);
    }
  }

  function stepIndex(statusVal: string) {
    if (statusVal === "SETTLED_ON_LEDGER") return SERVICE_STEPS.length - 1;
    if (statusVal === "ESTIMATED") return 2;
    const idx = SERVICE_STEPS.findIndex((s) => s.key === statusVal);
    return idx >= 0 ? idx : 0;
  }

  return (
    <CustomerPageShell
      title={serviceReq ? serviceReq.request_no : `Warranty Claim #${id}`}
      subtitle="Track verification, assigned technician, and service status"
      backHref="/customer/warranty/service-history"
      backLabel="Service History"
    >
      <div className="mx-auto max-w-2xl space-y-5 px-4 pb-8">
        {loading ? (
          <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            Loading status...
          </div>
        ) : null}

        {error ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            {error}
          </div>
        ) : null}

        {serviceReq ? (
          <>
            <div className="rounded-3xl border border-border bg-card p-5 shadow-xs space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="font-mono text-xs font-bold text-primary">{serviceReq.request_no}</span>
                  <h2 className="mt-0.5 text-base font-bold text-foreground">{serviceReq.issue_title}</h2>
                  {serviceReq.product_name ? (
                    <p className="text-xs text-muted-foreground">{serviceReq.product_name}</p>
                  ) : null}
                  {serviceReq.subscription_number || serviceReq.direct_sale_no ? (
                    <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">
                      Linked Order: {serviceReq.subscription_number || serviceReq.direct_sale_no}
                    </p>
                  ) : null}
                </div>
                <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-bold text-primary">
                  {serviceReq.status_label}
                </span>
              </div>

              {/* Progress stepper */}
              <div className="flex items-center overflow-x-auto pb-1">
                {SERVICE_STEPS.map((st, idx) => {
                  const cur = stepIndex(serviceReq.status);
                  const done = idx <= cur;
                  return (
                    <div key={st.key} className="flex items-center shrink-0">
                      <div className="flex flex-col items-center">
                        <div
                          className={`flex size-7 items-center justify-center rounded-full text-xs font-bold ${
                            done ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                          }`}
                        >
                          {idx < cur ? "✓" : idx + 1}
                        </div>
                        <span className="mt-1 w-14 text-center text-[10px] text-muted-foreground">
                          {st.label}
                        </span>
                      </div>
                      {idx < SERVICE_STEPS.length - 1 ? (
                        <div className={`mb-4 h-0.5 w-6 ${idx < cur ? "bg-primary" : "bg-muted"}`} />
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {serviceReq.issue_description ? (
                <p className="rounded-xl bg-muted/40 p-3 text-xs text-foreground whitespace-pre-wrap">
                  {serviceReq.issue_description}
                </p>
              ) : null}
            </div>

            {/* Warranty Verification & Bill */}
            <div className="rounded-3xl border border-border bg-card p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-sm font-bold text-foreground">
                  <ShieldCheck className="size-4 text-emerald-600" />
                  Warranty & Bill Verification
                </span>
                <span className="rounded-full border border-border px-2.5 py-0.5 text-xs font-semibold">
                  {serviceReq.warranty_verification_status_label || serviceReq.warranty_verification_status}
                </span>
              </div>

              {serviceReq.warranty_verification_notes ? (
                <p className="text-xs text-muted-foreground">
                  Admin Note: {serviceReq.warranty_verification_notes}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                {serviceReq.has_warranty_bill ? (
                  <button
                    type="button"
                    onClick={() =>
                      void openAuthenticatedBillFile(
                        apiPaths.warranty.serviceRequestBill(serviceReq.id),
                        serviceReq.warranty_bill_name || "warranty-bill"
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                  >
                    <ExternalLink className="size-3.5" /> View Uploaded Bill ({serviceReq.warranty_bill_name || "Bill"})
                  </button>
                ) : null}

                {!serviceReq.has_warranty_bill ||
                serviceReq.warranty_verification_status === "PENDING" ? (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20">
                    <UploadCloud className="size-3.5" />
                    {uploadingBill ? "Uploading..." : serviceReq.has_warranty_bill ? "Replace Bill" : "Upload Warranty Bill"}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf"
                      className="hidden"
                      disabled={uploadingBill}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleBillUpload(f);
                      }}
                    />
                  </label>
                ) : null}
              </div>
            </div>

            {/* Assigned Technician / Carpenter / Polish Man */}
            <div className="rounded-3xl border border-border bg-card p-5 shadow-xs space-y-2.5">
              <div className="flex items-center gap-1.5 text-sm font-bold text-foreground">
                <Wrench className="size-4 text-primary" /> Assigned Specialist
              </div>
              {serviceReq.assigned_person_name ? (
                <div className="grid gap-2 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-muted-foreground">Name & Role</span>
                    <div className="font-semibold text-foreground">
                      {serviceReq.assigned_person_name} ({serviceReq.assigned_person_role?.replace(/_/g, " ")})
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Contact Number</span>
                    <div className="font-semibold text-primary inline-flex items-center gap-1">
                      <Phone className="size-3" /> {serviceReq.assigned_person_phone || "—"}
                    </div>
                  </div>
                  {serviceReq.scheduled_date ? (
                    <div>
                      <span className="text-muted-foreground">Scheduled Visit Date</span>
                      <div className="font-semibold text-foreground">
                        {new Date(serviceReq.scheduled_date).toLocaleDateString("en-IN")}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  An engineer, technician, carpenter, or polish specialist will be assigned shortly.
                </p>
              )}
            </div>

            {/* Services & Charges */}
            <div className="rounded-3xl border border-border bg-card p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-foreground">Service Summary & Charges</span>
                <span className="text-sm font-extrabold text-foreground">
                  {serviceReq.is_free_warranty_service
                    ? "FREE (Warranty)"
                    : `₹${serviceReq.total_service_charge}`}
                </span>
              </div>

              {serviceReq.service_lines && serviceReq.service_lines.length > 0 ? (
                <div className="divide-y divide-border rounded-xl border border-border text-xs">
                  {serviceReq.service_lines.map((line, i) => (
                    <div key={line.id || i} className="flex items-center justify-between px-3 py-2">
                      <div>
                        <span className="font-semibold text-foreground">{line.service_name}</span>
                        <span className="ml-2 text-muted-foreground">× {line.quantity}</span>
                      </div>
                      <span className="font-semibold">
                        {serviceReq.is_free_warranty_service ? "₹0.00" : `₹${line.line_total_charge}`}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {!serviceReq.is_free_warranty_service ? (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Payment Status: {serviceReq.customer_payment_status}</span>
                  <span>Paid: ₹{serviceReq.customer_paid_amount}</span>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void openServiceDocumentPdf(serviceReq.id, "PROFORMA", true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                >
                  <ExternalLink className="size-3.5" /> Service Proforma (PDF)
                </button>
                <button
                  type="button"
                  onClick={() => void openServiceDocumentPdf(serviceReq.id, "INVOICE", true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                >
                  <ExternalLink className="size-3.5" /> Service Invoice (PDF)
                </button>
              </div>

              {serviceReq.resolution_notes ? (
                <div className="rounded-xl bg-emerald-50/70 p-3 text-xs text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                  <strong>Resolution Notes:</strong> {serviceReq.resolution_notes}
                </div>
              ) : null}
            </div>
          </>
        ) : null}

        {legacyClaim ? (
          <div className="rounded-3xl border border-border bg-card p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-foreground">{legacyClaim.product_name || `Claim #${legacyClaim.id}`}</h2>
              <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary">
                {legacyClaim.claim_status || legacyClaim.status}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">{legacyClaim.defect_description}</p>
            {legacyClaim.recommended_remedy ? (
              <p className="text-xs">Remedy: {legacyClaim.recommended_remedy.replace(/_/g, " ")}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </CustomerPageShell>
  );
}
