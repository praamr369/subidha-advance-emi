"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { WorkspaceSection } from "@/components/ui/workspace";
import { fetchRefundHistory } from "@/services/customer-portal";

type RefundRow = {
  id: number;
  subscription_number: string;
  product_name: string;
  reason: string;
  status: string;
  refund_amount: number;
  created_at: string;
};

const STATUS_COLOR: Record<string, string> = {
  REQUESTED: "bg-yellow-100 text-yellow-800",
  UNDER_REVIEW: "bg-blue-100 text-blue-800",
  COMPLETED: "bg-green-100 text-green-800",
  REJECTED: "bg-red-100 text-red-800",
  CANCELLED: "bg-gray-100 text-gray-600",
};

export default function RefundHistoryPage() {
  const [rows, setRows] = useState<RefundRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchRefundHistory()
      .then((d) => setRows(Array.isArray(d) ? d as RefundRow[] : ((d as { results?: RefundRow[] })?.results ?? [])))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <ERPPageShell
      title="Returns & Refund History"
      subtitle="All your return requests and refund status"
      breadcrumbs={[{ label: "Home", href: "/customer/dashboard" }, { label: "Returns & Refunds" }]}
      actions={[{ href: "/customer/refunds/request", label: "+ New Return", variant: "primary" }]}
    >
      <WorkspaceSection title={`${rows.length} Return Request${rows.length !== 1 ? "s" : ""}`}>
        {loading && <div className="py-8 text-center text-gray-500">Loading...</div>}

        {!loading && rows.length === 0 && (
          <div className="py-12 text-center text-gray-500">
            <div className="text-4xl mb-3">📦</div>
            <p className="font-medium">No return requests</p>
            <p className="text-sm mt-1">Need to return something? Start a new request.</p>
            <Link href="/customer/refunds/request" className="mt-4 inline-block text-blue-600 underline text-sm">
              Request a Return →
            </Link>
          </div>
        )}

        {!loading && rows.length > 0 && (
          <>
            {/* Mobile Card View */}
            <div className="space-y-2.5 md:hidden">
              {rows.map((r) => (
                <Link
                  key={`m-${r.id}`}
                  href={`/customer/refunds/status/${r.id}`}
                  className="block rounded-2xl border border-border bg-card p-3.5 shadow-xs transition active:bg-muted/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-primary">Return #{r.id}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground break-words">
                        {r.subscription_number || "—"}
                      </div>
                    </div>
                    <span className={`shrink-0 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${STATUS_COLOR[r.status] ?? "bg-muted text-muted-foreground"}`}>
                      {r.status?.replace(/_/g, " ")}
                    </span>
                  </div>
                  <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-border/60 pt-2.5 text-xs">
                    <div>
                      <span className="text-muted-foreground">Reason</span>
                      <div className="mt-0.5 font-medium text-foreground break-words">{r.reason?.replace(/_/g, " ") || "—"}</div>
                    </div>
                    <div>
                      <span className="text-muted-foreground">Refund</span>
                      <div className="mt-0.5 font-bold text-foreground tabular-nums">
                        {r.refund_amount > 0 ? `₹${r.refund_amount.toLocaleString("en-IN")}` : "—"}
                      </div>
                    </div>
                  </div>
                  <div className="mt-2 text-[11px] text-muted-foreground">
                    Requested: {new Date(r.created_at).toLocaleDateString("en-IN")}
                  </div>
                </Link>
              ))}
            </div>

            {/* Desktop Table View */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground text-left">
                    <th className="pb-3 pr-4">ID</th>
                    <th className="pb-3 pr-4">Subscription</th>
                    <th className="pb-3 pr-4">Reason</th>
                    <th className="pb-3 pr-4">Status</th>
                    <th className="pb-3 pr-4">Refund</th>
                    <th className="pb-3">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r) => (
                    <tr key={r.id} className="hover:bg-muted/40">
                      <td className="py-3 pr-4">
                        <Link href={`/customer/refunds/status/${r.id}`} className="text-primary underline">
                          #{r.id}
                        </Link>
                      </td>
                      <td className="py-3 pr-4">{r.subscription_number || "—"}</td>
                      <td className="py-3 pr-4">{r.reason?.replace(/_/g, " ") || "—"}</td>
                      <td className="py-3 pr-4">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLOR[r.status] ?? "bg-muted text-muted-foreground"}`}>
                          {r.status?.replace(/_/g, " ")}
                        </span>
                      </td>
                      <td className="py-3 pr-4">
                        {r.refund_amount > 0 ? `₹${r.refund_amount.toLocaleString("en-IN")}` : "—"}
                      </td>
                      <td className="py-3 text-muted-foreground">{new Date(r.created_at).toLocaleDateString("en-IN")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </WorkspaceSection>
    </ERPPageShell>
  );
}
