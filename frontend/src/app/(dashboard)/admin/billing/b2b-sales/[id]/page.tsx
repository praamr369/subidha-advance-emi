"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Printer, QrCode, Wallet, XCircle } from "lucide-react";

import { openDynamicUpiQrModal } from "@/components/payments/dynamic-upi-qr-events";

import ERPDetailGrid from "@/components/erp/ERPDetailGrid";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import { ROUTES } from "@/lib/routes";
import { buildAdminB2bSalePrintRoute } from "@/lib/route-builders";
import { formatRupee } from "@/lib/utils/currency";
import { listFinanceAccounts, type FinanceAccount } from "@/services/accounting";
import {
  cancelB2bVendorSale,
  getB2bVendorSale,
  postB2bVendorSale,
  recordB2bVendorPayment,
  type B2BPaymentKind,
  type B2BVendorSale,
} from "@/services/b2b-sales";

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const anyErr = err as { detail?: string; message?: string; data?: { detail?: string } };
    return anyErr.data?.detail || anyErr.detail || anyErr.message || fallback;
  }
  return fallback;
}

export default function AdminB2bVendorSaleDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);

  const [sale, setSale] = useState<B2BVendorSale | null>(null);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Payment / offset form
  const [payKind, setPayKind] = useState<B2BPaymentKind>("RECEIPT");
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payAmount, setPayAmount] = useState("");
  const [payFaId, setPayFaId] = useState("");
  const [payMethod, setPayMethod] = useState("CASH");
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [paySubmitting, setPaySubmitting] = useState(false);

  // Cancel / reversal state
  const [showCancelBox, setShowCancelBox] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [actionBusy, setActionBusy] = useState(false);

  const loadDetail = useCallback(async () => {
    if (!Number.isFinite(id) || id < 1) {
      setError("Invalid B2B bill ID.");
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [saleData, faRes] = await Promise.all([
        getB2bVendorSale(id),
        listFinanceAccounts({ is_active: "true", page_size: 100 }),
      ]);
      const realFas = (faRes.results ?? []).filter((fa) => fa.is_real_settlement_account !== false);
      setSale(saleData);
      setFinanceAccounts(realFas);
      setPayAmount(saleData.balance_total);
      if (!payFaId && realFas.length > 0) {
        setPayFaId(String(realFas[0].id));
      }
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Failed to load B2B bill details."));
    } finally {
      setLoading(false);
    }
  }, [id, payFaId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  async function handlePost() {
    if (!sale) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await postB2bVendorSale(sale.id);
      setSale(res.b2b_sale);
      setNotice(`Posted ${res.b2b_sale.bill_no} to inventory, accounting & vendor ledger.`);
    } catch (err) {
      setError(errorMessage(err, "Failed to post B2B bill."));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCancel() {
    if (!sale) return;
    if (sale.status === "POSTED" && !cancelReason.trim()) {
      setError("Cancellation reason is required to reverse a posted B2B bill.");
      return;
    }
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await cancelB2bVendorSale(sale.id, cancelReason.trim() || "Cancelled by admin");
      setSale(res.b2b_sale);
      setShowCancelBox(false);
      setNotice(`B2B bill ${res.b2b_sale.bill_no} cancelled and reversed.`);
    } catch (err) {
      setError(errorMessage(err, "Failed to cancel B2B bill."));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!sale) return;
    setPaySubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await recordB2bVendorPayment(sale.id, {
        payment_date: payDate,
        amount: payAmount,
        payment_kind: payKind,
        finance_account_id: payKind === "RECEIPT" && payFaId ? Number(payFaId) : null,
        payment_method: payKind === "PAYABLE_OFFSET" ? "PAYABLE_OFFSET" : payMethod,
        reference_no: payRef.trim(),
        notes: payNotes.trim(),
      });
      setSale(res.b2b_sale);
      setPayAmount(res.b2b_sale.balance_total);
      setPayRef("");
      setPayNotes("");
      setNotice(`Recorded ${res.payment.receipt_no} (${formatRupee(res.payment.amount)}).`);
    } catch (err) {
      setError(errorMessage(err, "Failed to record payment / offset."));
    } finally {
      setPaySubmitting(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="B2B Wholesale & Vendor Transfers"
      title={sale?.bill_no || `B2B Bill #${id}`}
      subtitle={
        sale
          ? `${sale.vendor_name_snapshot} · ${sale.transaction_kind === "VENDOR_TRANSFER" ? "Vendor Stock Transfer" : "B2B Wholesale Sale"} (${sale.tax_mode})`
          : "Loading B2B vendor bill…"
      }
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "B2B Vendor Sales", href: ROUTES.admin.billingB2bSales },
        { label: sale?.bill_no || `#${id}` },
      ]}
      actions={
        sale
          ? [
              ...(sale.vendor
                ? [{ href: `/admin/vendors/${sale.vendor}`, label: "Open Vendor Workspace", variant: "secondary" as const }]
                : []),
              { href: buildAdminB2bSalePrintRoute(sale.id), label: "Print Bill / Challan", variant: "primary" as const },
            ]
          : undefined
      }
      statusBadge={
        sale
          ? {
              label: sale.status,
              tone: sale.status === "POSTED" ? "success" : sale.status === "CANCELLED" ? "danger" : "warning",
            }
          : undefined
      }
    >
      {loading ? <ERPLoadingState label="Loading B2B bill…" /> : null}
      {!loading && error ? <ERPErrorState title="Notice" description={error} onRetry={() => setError(null)} /> : null}

      {notice ? (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {!loading && sale ? (
        <div className="space-y-6">
          <ERPSectionShell
            title="Bill Snapshot & Actions"
            actions={
              <div className="flex flex-wrap items-center gap-2">
                {sale.status === "DRAFT" ? (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handlePost()}
                    className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {actionBusy ? "Posting…" : "Post Bill (Stock + Accounting + Ledger)"}
                  </button>
                ) : null}
                {sale.status !== "CANCELLED" && Number(sale.received_total) === 0 ? (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setShowCancelBox((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Cancel / Reverse
                  </button>
                ) : null}
                {sale.status !== "CANCELLED" && Number(sale.balance_total) > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      openDynamicUpiQrModal({
                        title: "B2B Sale Payment QR",
                        subtitle: `${sale.bill_no || `B2B-${sale.id}`} · ${sale.vendor_name_snapshot}`,
                        referenceNo: sale.bill_no || `B2B-${sale.id}`,
                        customerName: sale.vendor_name_snapshot || "",
                        customerPhone: sale.vendor_phone_snapshot || "",
                        defaultAmount: Number(sale.balance_total || 0),
                        presets: [
                          {
                            label: "B2B Balance Due",
                            amount: Number(sale.balance_total || 0),
                            defaultNote: `B2B ${sale.bill_no || `B2B-${sale.id}`}`,
                          },
                        ],
                        sourceType: "BILLING_INVOICE",
                        sourceId: sale.id,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs font-semibold text-indigo-800 hover:bg-indigo-500/20 dark:text-indigo-300 cursor-pointer"
                  >
                    <QrCode className="h-3.5 w-3.5" /> Send Payment QR
                  </button>
                ) : null}
                <Link
                  href={buildAdminB2bSalePrintRoute(sale.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold hover:bg-muted"
                >
                  <Printer className="h-3.5 w-3.5" /> Print {sale.tax_mode === "GST" ? "Tax Invoice" : "Bill"}
                </Link>
              </div>
            }
          >
            {showCancelBox ? (
              <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-3">
                <p className="text-xs font-semibold text-rose-800">
                  {sale.status === "POSTED"
                    ? "Reversing a posted B2B bill restores physical stock, posts a reversal journal entry, and appends a reversal entry in the Vendor Ledger."
                    : "Cancel this draft B2B bill."}
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Reason for cancellation / reversal…"
                    className="h-9 flex-1 rounded-lg border bg-white px-3 text-sm"
                  />
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleCancel()}
                    className="h-9 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700"
                  >
                    Confirm Cancel
                  </button>
                </div>
              </div>
            ) : null}

            <ERPDetailGrid
              items={[
                { label: "Bill Number", value: sale.bill_no || `B2B-${sale.id}` },
                { label: "Bill Date", value: sale.sale_date },
                {
                  label: "Buyer Type",
                  value:
                    sale.buyer_type === "WALKIN_UNREGISTERED"
                      ? "Walk-in / Unregistered B2B"
                      : "Registered Vendor",
                },
                {
                  label: "Vendor / Buyer",
                  value: `${sale.vendor_name_snapshot} (${sale.vendor_code_snapshot || "WALKIN"})`,
                },
                { label: "Buyer GSTIN", value: sale.vendor_gstin_snapshot || "Unregistered" },
                { label: "Tax Mode", value: `${sale.tax_mode} (${sale.tax_calculation_mode})` },
                { label: "Kind", value: sale.transaction_kind === "VENDOR_TRANSFER" ? "Vendor Stock Transfer" : "Wholesale Sale" },
                {
                  label: "Revenue Ledger",
                  value: sale.revenue_account
                    ? `${sale.revenue_account.code} · ${sale.revenue_account.name}`
                    : "B2B-4000 · B2B Wholesale Sales Revenue",
                },
                { label: "Revenue Journal", value: sale.journal_entry_no || "Not posted" },
                { label: "COGS Journal", value: sale.cogs_journal_entry_no || "—" },
                { label: "Total COGS", value: formatRupee(sale.cogs_total ?? "0.00") },
                { label: "Gross Profit (Ex-GST)", value: formatRupee(sale.gross_profit ?? "0.00") },
                { label: "Grand Total", value: formatRupee(sale.grand_total) },
                { label: "Collected / Offset", value: formatRupee(sale.received_total) },
                { label: "Balance Due", value: formatRupee(sale.balance_total) },
              ]}
            />
          </ERPSectionShell>

          {/* Line Items */}
          <ERPSectionShell title="Line Items (Wholesale Pricing vs Retail Reference)">
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-left">Item</th>
                    <th className="px-3 py-2 text-left">Type / HSN</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Cost / Retail</th>
                    <th className="px-3 py-2 text-right">Wholesale Rate</th>
                    <th className="px-3 py-2 text-right">Discount</th>
                    <th className="px-3 py-2 text-right">Taxable</th>
                    <th className="px-3 py-2 text-right">Tax (CGST/SGST/IGST)</th>
                    <th className="px-3 py-2 text-right">Profit</th>
                    <th className="px-3 py-2 text-right">Line Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {sale.lines.map((ln) => {
                    const lineTax = Number(ln.cgst_amount) + Number(ln.sgst_amount) + Number(ln.igst_amount);
                    return (
                      <tr key={ln.id}>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold">{ln.description}</div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {ln.product_code_snapshot} {ln.sku_snapshot && ln.sku_snapshot !== ln.product_code_snapshot ? `· ${ln.sku_snapshot}` : ""}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-xs">
                          <div>{ln.item_type_snapshot}</div>
                          {ln.hsn_sac_code ? <div className="font-mono text-muted-foreground">HSN {ln.hsn_sac_code}</div> : null}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {ln.quantity} {ln.unit_of_measure_snapshot}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                          <div>{Number(ln.cost_price_snapshot || 0) > 0 ? formatRupee(ln.cost_price_snapshot) : "—"}</div>
                          <div className="text-[11px]">Ret: {formatRupee(ln.retail_price_snapshot)}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-indigo-700 dark:text-indigo-300">
                          {formatRupee(ln.unit_price)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatRupee(ln.discount_amount)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatRupee(ln.taxable_value)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-xs">
                          {sale.tax_mode === "GST" ? (
                            <div>
                              <div>{formatRupee(lineTax)}</div>
                              <div className="text-[10px] text-muted-foreground">
                                {Number(ln.igst_amount) > 0
                                  ? `IGST ${ln.gst_rate ?? 0}%`
                                  : `C+S ${ln.gst_rate ?? 0}%`}
                              </div>
                            </div>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-xs">
                          <div className={Number(ln.gross_profit ?? 0) >= 0 ? "text-emerald-700 dark:text-emerald-300 font-semibold" : "text-rose-600 font-semibold"}>
                            {formatRupee(ln.gross_profit ?? "0.00")}
                          </div>
                          {Number(ln.cogs_total || 0) > 0 ? (
                            <div className="text-[10px] text-muted-foreground">COGS {formatRupee(ln.cogs_total)}</div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 text-right font-bold tabular-nums">{formatRupee(ln.line_total)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </ERPSectionShell>

          {/* Payment / Payable Offset + History */}
          <div className="grid gap-6 lg:grid-cols-2">
            {sale.status === "POSTED" && Number(sale.balance_total) > 0 ? (
              <ERPSectionShell
                title="Collect Payment or Offset Against Payable"
                description="Record cash/bank/UPI received from vendor or contra-settle against vendor payable."
              >
                <form onSubmit={handleRecordPayment} className="space-y-3 text-sm">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPayKind("RECEIPT")}
                      className={`h-9 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 ${
                        payKind === "RECEIPT" ? "bg-primary text-primary-foreground border-primary" : "bg-background"
                      }`}
                    >
                      <Wallet className="h-3.5 w-3.5" /> Payment Received
                    </button>
                    {sale.vendor ? (
                      <button
                        type="button"
                        onClick={() => setPayKind("PAYABLE_OFFSET")}
                        className={`h-9 rounded-lg border text-xs font-semibold ${
                          payKind === "PAYABLE_OFFSET"
                            ? "bg-indigo-600 text-white border-indigo-600"
                            : "bg-background"
                        }`}
                      >
                        Offset vs Vendor Payable
                      </button>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium mb-1">Date</label>
                      <input
                        type="date"
                        required
                        value={payDate}
                        onChange={(e) => setPayDate(e.target.value)}
                        className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">Amount</label>
                      <input
                        type="number"
                        required
                        min="0.01"
                        max={sale.balance_total}
                        step="0.01"
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                        className="h-9 w-full rounded-lg border bg-background px-3 text-right font-semibold"
                      />
                    </div>
                  </div>
                  {payKind === "RECEIPT" ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <div>
                        <label className="block text-xs font-medium mb-1">Account</label>
                        <select
                          required
                          value={payFaId}
                          onChange={(e) => setPayFaId(e.target.value)}
                          className="h-9 w-full rounded-lg border bg-background px-2 text-xs"
                        >
                          {financeAccounts.map((fa) => (
                            <option key={fa.id} value={fa.id}>
                              {fa.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1">Method</label>
                        <select
                          value={payMethod}
                          onChange={(e) => setPayMethod(e.target.value)}
                          className="h-9 w-full rounded-lg border bg-background px-2 text-xs"
                        >
                          <option value="CASH">Cash</option>
                          <option value="BANK_TRANSFER">Bank / NEFT</option>
                          <option value="UPI">UPI</option>
                          <option value="CHEQUE">Cheque</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1">Reference</label>
                        <input
                          type="text"
                          value={payRef}
                          onChange={(e) => setPayRef(e.target.value)}
                          className="h-9 w-full rounded-lg border bg-background px-2 text-xs"
                        />
                      </div>
                    </div>
                  ) : null}
                  <div>
                    <label className="block text-xs font-medium mb-1">Notes</label>
                    <input
                      type="text"
                      value={payNotes}
                      onChange={(e) => setPayNotes(e.target.value)}
                      placeholder="Optional receipt/settlement remark"
                      className="h-9 w-full rounded-lg border bg-background px-3 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={paySubmitting}
                    className="h-9 w-full rounded-xl bg-primary text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {paySubmitting ? "Recording…" : "Post Payment / Offset"}
                  </button>
                </form>
              </ERPSectionShell>
            ) : null}

            <ERPSectionShell title="Receipts & Payable Offsets History">
              {sale.payments.length === 0 ? (
                <p className="text-xs text-muted-foreground">No payments or payable offsets recorded yet.</p>
              ) : (
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/40 border-b text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 text-left">Receipt No</th>
                        <th className="px-3 py-2 text-left">Date</th>
                        <th className="px-3 py-2 text-left">Kind / Account</th>
                        <th className="px-3 py-2 text-right">Amount</th>
                        <th className="px-3 py-2 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {sale.payments.map((p) => (
                        <tr key={p.id}>
                          <td className="px-3 py-2 font-mono font-semibold">{p.receipt_no}</td>
                          <td className="px-3 py-2 tabular-nums">{p.payment_date}</td>
                          <td className="px-3 py-2">
                            <div className="font-medium">
                              {p.payment_kind === "PAYABLE_OFFSET" ? "Offset vs Payable" : p.payment_method}
                            </div>
                            <div className="text-muted-foreground">
                              {p.finance_account_name || p.journal_entry_no || ""}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">
                            {formatRupee(p.amount)}
                          </td>
                          <td className="px-3 py-2 text-center">
                            <ERPStatusBadge status={p.status} size="sm" />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </ERPSectionShell>
          </div>

          {/* Inventory Stock Ledger Trail */}
          {sale.stock_movements && sale.stock_movements.length > 0 ? (
            <ERPSectionShell
              title="Inventory Stock Ledger Movements"
              description="Automatic StockLedger entries posted for this B2B sale / reversal."
            >
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/40 border-b text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left">Date</th>
                      <th className="px-3 py-2 text-left">Movement</th>
                      <th className="px-3 py-2 text-left">Item / SKU</th>
                      <th className="px-3 py-2 text-left">Location</th>
                      <th className="px-3 py-2 text-right">In Qty</th>
                      <th className="px-3 py-2 text-right">Out Qty</th>
                      <th className="px-3 py-2 text-left">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {sale.stock_movements.map((mv) => (
                      <tr key={mv.id}>
                        <td className="px-3 py-2 tabular-nums">{mv.movement_date}</td>
                        <td className="px-3 py-2 font-mono font-semibold">{mv.movement_type}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium">{mv.product_name}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">{mv.sku}</div>
                        </td>
                        <td className="px-3 py-2">{mv.stock_location_name || "Default"}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-emerald-700 dark:text-emerald-300">
                          {mv.quantity_in}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-rose-700 dark:text-rose-300">
                          {mv.quantity_out}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">{mv.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ERPSectionShell>
          ) : null}
        </div>
      ) : null}
    </ERPPageShell>
  );
}
