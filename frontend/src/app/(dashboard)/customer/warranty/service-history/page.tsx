"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Phone, ShieldCheck, Wrench } from "lucide-react";

import CustomerPageShell from "@/components/layout/CustomerPageShell";
import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import {
  listCustomerServiceRequests,
  type ServiceWarrantyRequest,
} from "@/services/service-warranty";

type LegacyClaim = {
  id: number;
  defect_description?: string;
  claim_status?: string;
  claim_submitted_at?: string;
  resolved_at?: string | null;
  product_name?: string | null;
  warranty_type?: string;
};

const BADGE_STYLE: Record<string, string> = {
  WARRANTY_APPROVED_FREE: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300",
  COMPLETED: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300",
  SETTLED_ON_LEDGER: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300",
  BILL_VERIFICATION_PENDING: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  TECHNICIAN_ASSIGNED: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300",
  IN_PROGRESS: "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300",
  WARRANTY_REJECTED: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300",
};

export default function CustomerServiceHistoryPage() {
  const [requests, setRequests] = useState<ServiceWarrantyRequest[]>([]);
  const [legacyClaims, setLegacyClaims] = useState<LegacyClaim[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [srvRes, legRes] = await Promise.all([
          listCustomerServiceRequests().catch(() => ({ count: 0, results: [] })),
          apiFetch(apiPaths.warranty.serviceHistory).catch(() => ({ results: [] })),
        ]);
        if (!active) return;
        setRequests(srvRes.results || []);
        const legRows = Array.isArray(legRes)
          ? (legRes as LegacyClaim[])
          : ((legRes as { results?: LegacyClaim[] })?.results ?? []);
        setLegacyClaims(legRows);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return (
    <CustomerPageShell
      title="Service & Warranty History"
      subtitle="Track warranty bill approvals, assigned technicians, and add-on services"
      backHref="/customer/warranty/claim"
      backLabel="New Request"
    >
      <div className="mx-auto max-w-2xl space-y-5 px-4 pb-8">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {requests.length} service request{requests.length !== 1 ? "s" : ""}
          </p>
          <Link
            href="/customer/warranty/claim"
            className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground shadow-sm hover:opacity-95"
          >
            <Wrench className="size-3.5" /> + New Service / Warranty Request
          </Link>
        </div>

        {loading ? (
          <div className="rounded-2xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            Loading your service history...
          </div>
        ) : null}

        {!loading && requests.length === 0 && legacyClaims.length === 0 ? (
          <div className="rounded-3xl border border-border bg-card p-10 text-center">
            <Wrench className="mx-auto mb-3 size-8 text-muted-foreground" />
            <p className="text-sm font-semibold text-foreground">No service or warranty requests yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Raise an in-warranty free request with your bill or book a carpenter, polish man, or technician anytime.
            </p>
            <Link
              href="/customer/warranty/claim"
              className="mt-4 inline-flex rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground"
            >
              Request Service Now
            </Link>
          </div>
        ) : null}

        {!loading && requests.length > 0 ? (
          <div className="space-y-3">
            {requests.map((r) => (
              <Link
                key={r.id}
                href={`/customer/warranty/status/${r.id}?kind=service`}
                className="block rounded-2xl border border-border bg-card p-4 shadow-xs transition hover:border-primary/40"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-primary">{r.request_no}</span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold">
                        {r.is_free_warranty_service ? "In-Warranty (Free)" : "Chargeable Service"}
                      </span>
                    </div>
                    <h3 className="mt-1 line-clamp-2 break-words text-sm font-bold text-foreground leading-snug">{r.issue_title}</h3>
                    {r.product_name ? (
                      <p className="text-xs text-muted-foreground">{r.product_name}</p>
                    ) : null}
                    {r.subscription_number || r.direct_sale_no ? (
                      <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">
                        Ref: {r.subscription_number || r.direct_sale_no}
                      </p>
                    ) : null}
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      BADGE_STYLE[r.status] || "bg-muted text-muted-foreground"
                    }`}
                  >
                    {r.status_label || r.status.replace(/_/g, " ")}
                  </span>
                </div>

                {r.assigned_person_name ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl bg-muted/50 px-3 py-2 text-xs">
                    <span className="font-semibold text-foreground">
                      {r.assigned_person_role?.replace(/_/g, " ") || "Technician"}: {r.assigned_person_name}
                    </span>
                    {r.assigned_person_phone ? (
                      <span className="inline-flex items-center gap-1 text-primary">
                        <Phone className="size-3" /> {r.assigned_person_phone}
                      </span>
                    ) : null}
                    {r.scheduled_date ? (
                      <span className="ml-auto text-muted-foreground">
                        Visit: {new Date(r.scheduled_date).toLocaleDateString("en-IN")}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                <div className="mt-2.5 flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    {r.created_at ? new Date(r.created_at).toLocaleDateString("en-IN") : ""}
                    {r.has_warranty_bill ? " · Bill Attached" : ""}
                  </span>
                  <span className="font-semibold text-foreground">
                    {r.is_free_warranty_service
                      ? "FREE (Warranty)"
                      : Number(r.total_service_charge) > 0
                        ? `₹${r.total_service_charge}`
                        : "Quote Pending"}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        ) : null}

        {!loading && legacyClaims.length > 0 ? (
          <div className="space-y-2.5 pt-2">
            <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              <ShieldCheck className="size-3.5" /> Subscription Warranty Claims
            </h2>
            {legacyClaims.map((c) => (
              <Link
                key={`leg-${c.id}`}
                href={`/customer/warranty/status/${c.id}`}
                className="block rounded-2xl border border-border bg-card p-3.5 text-xs hover:border-primary/40"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-foreground">{c.product_name || `Claim #${c.id}`}</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold">
                    {c.claim_status || "SUBMITTED"}
                  </span>
                </div>
                <p className="mt-1 line-clamp-1 text-muted-foreground">{c.defect_description}</p>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </CustomerPageShell>
  );
}
