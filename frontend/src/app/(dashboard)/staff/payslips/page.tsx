"use client";
import { formatRupee } from "@/lib/utils/currency";

import Link from "next/link";

import StaffDataPage from "@/components/staff/StaffDataPage";
import { ROUTES } from "@/lib/routes";
import { getStaffPayslips, type StaffPayslip } from "@/services/staff";


export default function StaffPayslipsPage() {
  return (
    <StaffDataPage<{ results: StaffPayslip[] }>
      title="Payslips"
      description="Read-only history of your own salary sheets and payment posture. Salary payments cannot be created from the staff portal."
      load={getStaffPayslips}
      empty={(data) => !Array.isArray(data.results) || data.results.length === 0}
      emptyMessage="No payslips are available for your profile."
      render={(data) => {
        const rows = Array.isArray(data.results) ? data.results : [];
        return (
          <>
            {/* Mobile Card View */}
            <div className="space-y-3 md:hidden">
              {rows.map((row) => (
                <div key={row.id} className="rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-base font-bold text-foreground">{row.year}-{String(row.month).padStart(2, "0")}</div>
                    <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-foreground">{row.status}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div><span className="text-muted-foreground">Gross</span><div className="font-semibold text-foreground">{formatRupee(row.gross_amount)}</div></div>
                    <div><span className="text-muted-foreground">Deductions</span><div className="font-semibold text-foreground">{formatRupee(row.deductions_amount)}</div></div>
                    <div><span className="text-muted-foreground">Net Salary</span><div className="text-sm font-bold text-foreground">{formatRupee(row.net_amount)}</div></div>
                    <div><span className="text-muted-foreground">Paid</span><div className="font-semibold text-emerald-700 dark:text-emerald-300">{formatRupee(row.payment_total)}</div></div>
                  </div>
                  <Link className="inline-flex min-h-[42px] w-full items-center justify-center rounded-xl border border-border bg-background text-sm font-bold text-foreground hover:bg-muted" href={`${ROUTES.staff.payslips}/${row.id}`}>
                    View Payslip
                  </Link>
                </div>
              ))}
            </div>
            {/* Desktop Table View */}
            <div className="hidden overflow-x-auto rounded-2xl border border-border bg-card shadow-sm md:block">
              <table className="min-w-full divide-y divide-border text-sm">
                <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">Period</th>
                    <th className="px-4 py-3">Gross</th>
                    <th className="px-4 py-3">Deductions</th>
                    <th className="px-4 py-3">Net</th>
                    <th className="px-4 py-3">Paid</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td className="px-4 py-3 font-semibold">{row.year}-{String(row.month).padStart(2, "0")}</td>
                      <td className="px-4 py-3">{formatRupee(row.gross_amount)}</td>
                      <td className="px-4 py-3">{formatRupee(row.deductions_amount)}</td>
                      <td className="px-4 py-3 font-semibold">{formatRupee(row.net_amount)}</td>
                      <td className="px-4 py-3">{formatRupee(row.payment_total)}</td>
                      <td className="px-4 py-3">{row.status}</td>
                      <td className="px-4 py-3"><Link className="font-semibold underline underline-offset-4" href={`${ROUTES.staff.payslips}/${row.id}`}>Open</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        );
      }}
    />
  );
}
