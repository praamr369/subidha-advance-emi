"use client";

import { useEffect, useState } from "react";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import { accountingErrorMessage } from "@/components/accounting/shared";
import { ROUTES } from "@/lib/routes";
import { listVendorPurchaseReturns } from "@/services/vendor-ops";

export default function VendorPurchaseReturnsPage() {
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void listVendorPurchaseReturns()
      .then((payload) => {
        if (!active) return;
        setRows((payload.results as Record<string, unknown>[]) || []);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setRows([]);
        setError(accountingErrorMessage(err, "Unable to load purchase returns."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <ERPPageShell
      title="Purchase returns"
      subtitle="Vendor-scoped purchase return visibility."
      breadcrumbs={[{ label: "Vendor", href: ROUTES.vendor.dashboard }, { label: "Purchase returns" }]}
    >
      <ERPSectionShell title="Return register" description="Posted returns remain controlled by admin posting and audit trails.">
        {loading ? <ERPLoadingState label="Loading purchase returns..." /> : null}
        {!loading && error ? <ERPErrorState title="Unable to load purchase returns" description={error} /> : null}
        {!loading && !error && rows.length === 0 ? (
          <ERPEmptyState
            title="No returns"
            description="Purchase returns will appear here when procurement/accounting posts them against your vendor account."
          />
        ) : null}
        {!loading && !error && rows.length > 0 ? (
          <>
            {/* Mobile Card View */}
            <div className="space-y-3 md:hidden">
              {rows.map((row, idx) => (
                <div key={idx} className="rounded-2xl border border-border bg-card p-4 shadow-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-foreground">{String(row.return_no ?? "—")}</span>
                    <ERPStatusBadge status={String(row.status ?? "—")} />
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Grand total</span>
                    <span className="text-sm font-bold tabular-nums text-foreground">{String(row.grand_total ?? "—")}</span>
                  </div>
                </div>
              ))}
            </div>
            {/* Desktop Table View */}
            <div className="hidden overflow-auto rounded-2xl border border-border/70 bg-[var(--surface-card-elevated)] text-sm shadow-[inset_0_1px_0_var(--hairline-shine)] md:block">
              <table className="w-full text-left">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="p-3">Return</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, idx) => (
                    <tr key={idx} className="border-t border-border">
                      <td className="p-3 font-medium">{String(row.return_no ?? "—")}</td>
                      <td className="p-3">
                        <ERPStatusBadge status={String(row.status ?? "—")} />
                      </td>
                      <td className="p-3 text-right tabular-nums">{String(row.grand_total ?? "—")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </ERPSectionShell>
    </ERPPageShell>
  );
}
