"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "react-qr-code";
import { Loader2, Printer, QrCode as QrIcon, Search, ShieldCheck, X } from "lucide-react";

import { accountingDate, accountingErrorMessage } from "@/components/accounting/shared";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import {
  listLots,
  verifyStockQr,
  type LotTrackingResult,
  type StockQrVerifyResponse,
  type VerifiedLotDetail,
} from "@/services/inventory";

const ITEM_TYPE_OPTIONS = [
  { value: "", label: "All Types (FG + RM + Accessory)" },
  { value: "FINISHED_GOOD", label: "Finished Good" },
  { value: "RAW_MATERIAL", label: "Raw Material" },
  { value: "ACCESSORY", label: "Accessory" },
];

const ITEM_TYPE_BADGE: Record<string, string> = {
  FINISHED_GOOD: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  RAW_MATERIAL: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  ACCESSORY: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200",
};

function esc(val: string | number | null | undefined): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function openPrintableLotQrLabel(lot: {
  lot_code: string;
  qr_code?: string;
  product_name?: string;
  product_code?: string;
  sku?: string;
  item_type_display?: string;
  vendor_name?: string;
  source_type_display?: string;
}) {
  const qrValue = lot.qr_code || `SUBIDHA-LOT:${lot.lot_code}`;
  const container = document.getElementById(`qr-svg-${lot.lot_code}`);
  const svgMarkup = container ? container.innerHTML : "";
  const win = window.open("", "_blank");
  if (!win) return;
  const originLabel = lot.vendor_name || lot.source_type_display || "Stock";
  win.document.write(`<!DOCTYPE html>
<html>
<head>
  <title>QR Lot Sticker - ${esc(lot.lot_code)}</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 0; padding: 16px; background: #fff; color: #111; }
    .label { width: 4in; height: 3in; border: 1.5px solid #111; border-radius: 6px; padding: 12px; box-sizing: border-box; display: flex; gap: 12px; align-items: center; }
    .qr-box { width: 1.5in; height: 1.5in; flex-shrink: 0; display: flex; align-items: center; justify-content: center; border: 1px solid #ddd; padding: 6px; }
    .qr-box svg { width: 100%; height: 100%; }
    .meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .brand { font-size: 10px; font-weight: bold; letter-spacing: 0.08em; text-transform: uppercase; color: #555; }
    .type { display: inline-block; font-size: 10px; font-weight: bold; background: #f3f4f6; padding: 2px 6px; border-radius: 4px; width: fit-content; }
    .name { font-size: 14px; font-weight: bold; line-height: 1.25; }
    .code { font-family: monospace; font-size: 11px; font-weight: bold; background: #f5f5f5; padding: 2px 5px; border-radius: 3px; word-break: break-all; }
    .vendor { font-size: 11px; color: #222; }
    @media print { body { margin: 0; padding: 0; } }
  </style>
</head>
<body>
  <div class="label">
    <div class="qr-box">${svgMarkup}</div>
    <div class="meta">
      <div class="brand">Subidha Furniture • Trace QR</div>
      ${lot.item_type_display ? `<div class="type">${esc(lot.item_type_display)}</div>` : ""}
      <div class="name">${esc(lot.product_name || lot.product_code)}</div>
      <div class="code">${esc(lot.lot_code)}</div>
      <div class="vendor"><strong>Source:</strong> ${esc(originLabel)}</div>
      ${lot.sku ? `<div class="vendor"><strong>SKU:</strong> ${esc(lot.sku)}</div>` : ""}
      <div class="vendor" style="font-size:9px;color:#666;">${esc(qrValue)}</div>
    </div>
  </div>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`);
  win.document.close();
}

interface StockQrVerifyPanelProps {
  /** When embedded inside /admin/products (PIM), show a searchable lot table for FG / RM / Accessory below the verifier. */
  showAllTypesLotTable?: boolean;
  /** Optional initial code to verify immediately. */
  initialCode?: string;
}

export default function StockQrVerifyPanel({ showAllTypesLotTable = false, initialCode = "" }: StockQrVerifyPanelProps) {
  const [scanInput, setScanInput] = useState(initialCode);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [result, setResult] = useState<StockQrVerifyResponse | null>(null);
  const [selectedLotId, setSelectedLotId] = useState<number | null>(null);

  const [itemTypeFilter, setItemTypeFilter] = useState("");
  const [lotSearch, setLotSearch] = useState("");
  const [lotRows, setLotRows] = useState<LotTrackingResult[]>([]);
  const [lotsLoading, setLotsLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const runVerify = useCallback(async (rawCode?: string) => {
    const code = (rawCode ?? scanInput).trim();
    if (!code) {
      setVerifyError("Scan or paste a Lot QR code, lot code, barcode, or SKU.");
      return;
    }
    setVerifying(true);
    setVerifyError(null);
    try {
      const data = await verifyStockQr(code);
      setResult(data);
      setSelectedLotId(data.lot?.id ?? data.lots[0]?.id ?? null);
    } catch (err) {
      setResult(null);
      setSelectedLotId(null);
      setVerifyError(accountingErrorMessage(err, `No matching stock lot or item found for "${code}".`));
    } finally {
      setVerifying(false);
    }
  }, [scanInput]);

  useEffect(() => {
    if (initialCode) {
      void runVerify(initialCode);
    }
  }, [initialCode, runVerify]);

  const loadLots = useCallback(async () => {
    if (!showAllTypesLotTable) return;
    setLotsLoading(true);
    try {
      const resp = await listLots({
        search: lotSearch.trim() || undefined,
        item_type: itemTypeFilter || undefined,
        page_size: 50,
      });
      setLotRows(resp.results ?? []);
    } catch {
      setLotRows([]);
    } finally {
      setLotsLoading(false);
    }
  }, [showAllTypesLotTable, lotSearch, itemTypeFilter]);

  useEffect(() => {
    if (!showAllTypesLotTable) return;
    const t = setTimeout(() => { void loadLots(); }, 250);
    return () => clearTimeout(t);
  }, [showAllTypesLotTable, loadLots]);

  const activeLot: VerifiedLotDetail | null =
    result?.lots.find((l) => l.id === selectedLotId) ?? result?.lot ?? null;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <QrIcon className="h-5 w-5 text-primary" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Verify Stock Origin by QR / Lot / Barcode / SKU
              </h3>
              <p className="text-xs text-muted-foreground">
                Works for Finished Goods, Raw Materials, and Accessories — trace Vendor 1 vs Vendor 2 vs In-House Manufactured batches.
              </p>
            </div>
          </div>
          {result && (
            <button
              type="button"
              onClick={() => { setResult(null); setVerifyError(null); setScanInput(""); inputRef.current?.focus(); }}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
            >
              <X className="h-3.5 w-3.5" /> Clear
            </button>
          )}
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); void runVerify(); }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              ref={inputRef}
              type="text"
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              placeholder="Scan QR (e.g. SUBIDHA-LOT:LOT-V1-...), enter Lot Code, Barcode, or SKU…"
              className="h-10 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm outline-none focus:border-ring"
            />
          </div>
          <button
            type="submit"
            disabled={verifying}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {verifying ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            Verify &amp; Trace
          </button>
        </form>

        {verifyError && (
          <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {verifyError}
          </div>
        )}

        {result && !activeLot && result.item && (
          <div className="mt-4 rounded-lg border bg-muted/30 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{result.item.product_name}</span>
              <span className="font-mono text-xs text-muted-foreground">{result.item.sku}</span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${ITEM_TYPE_BADGE[result.item.item_type] || "bg-muted text-foreground"}`}>
                {result.item.item_type_display}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              No batch/lot records exist yet for this item (current stock: {result.item.current_stock_quantity}). Enable{" "}
              <strong>Lot Tracking</strong> on the item or enter a Lot Code on GRN / Purchase Bill to track vendor origin per batch.
            </p>
          </div>
        )}

        {result && activeLot && (
          <div className="mt-4 space-y-4">
            {result.lots.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {result.lots.length} batches under this SKU:
                </span>
                {result.lots.map((lot) => (
                  <button
                    key={lot.id}
                    type="button"
                    onClick={() => setSelectedLotId(lot.id)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                      lot.id === activeLot.id
                        ? "border-primary bg-primary text-primary-foreground"
                        : "bg-background hover:bg-muted text-foreground"
                    }`}
                  >
                    {lot.lot_code} · {lot.vendor_name || lot.source_type_display || "Stock"} ({parseFloat(lot.quantity_on_hand).toFixed(0)})
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-[152px_1fr] gap-4 rounded-xl border bg-muted/20 p-4">
              <div className="flex flex-col items-center gap-2">
                <div
                  id={`qr-svg-${activeLot.lot_code}`}
                  className="rounded-lg border bg-white p-2"
                >
                  <QRCode value={activeLot.qr_code || `SUBIDHA-LOT:${activeLot.lot_code}`} size={116} />
                </div>
                <button
                  type="button"
                  onClick={() => openPrintableLotQrLabel(activeLot)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border bg-background px-2 py-1.5 text-xs font-medium hover:bg-muted"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Print QR Label
                </button>
              </div>

              <div className="space-y-3 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    Verified ({result.matched_by})
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${ITEM_TYPE_BADGE[activeLot.item_type] || "bg-muted text-foreground"}`}>
                    {activeLot.item_type_display || activeLot.item_type}
                  </span>
                  <ERPStatusBadge status={activeLot.status} label={activeLot.status} />
                </div>

                <div>
                  <div className="text-base font-semibold text-foreground">{activeLot.product_name}</div>
                  <div className="font-mono text-xs text-muted-foreground">
                    Lot: {activeLot.lot_code} · SKU: {activeLot.sku || "—"} · QR: {activeLot.qr_code}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="rounded-lg border bg-background p-2.5">
                    <div className="text-muted-foreground">Source / Vendor</div>
                    <div className="mt-0.5 font-semibold text-foreground">
                      {activeLot.vendor_name || activeLot.source_type_display || "—"}
                    </div>
                    {activeLot.vendor_name && (
                      <div className="text-[11px] text-muted-foreground">{activeLot.source_type_display}</div>
                    )}
                  </div>
                  <div className="rounded-lg border bg-background p-2.5">
                    <div className="text-muted-foreground">Orig / Remaining</div>
                    <div className="mt-0.5 font-semibold text-foreground">
                      {parseFloat(activeLot.quantity_received || "0").toFixed(0)} / {parseFloat(activeLot.quantity_on_hand || "0").toFixed(0)} {activeLot.unit_of_measure}
                    </div>
                  </div>
                  <div className="rounded-lg border bg-background p-2.5">
                    <div className="text-muted-foreground">Unit Cost</div>
                    <div className="mt-0.5 font-semibold text-foreground">
                      ₹{parseFloat(activeLot.unit_cost || "0").toFixed(2)}
                    </div>
                  </div>
                  <div className="rounded-lg border bg-background p-2.5">
                    <div className="text-muted-foreground">Location / Received</div>
                    <div className="mt-0.5 font-semibold text-foreground">{activeLot.location_name || activeLot.location_code || "—"}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {activeLot.received_date ? accountingDate(activeLot.received_date) : "—"}
                    </div>
                  </div>
                </div>

                <div className="text-xs text-muted-foreground">
                  Origin Doc: <strong className="text-foreground">{activeLot.source_model || "Manual"}</strong>
                  {activeLot.source_id ? ` #${activeLot.source_id}` : ""}
                  {activeLot.vendor_phone ? ` · Vendor Phone: ${activeLot.vendor_phone}` : ""}
                </div>
              </div>
            </div>

            {result.sales_trace.length > 0 && (
              <div className="rounded-lg border overflow-hidden">
                <div className="bg-muted/40 px-3 py-2 text-xs font-semibold text-foreground">
                  Sold / Allocated to Customers ({result.sales_trace.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b bg-muted/20 text-left text-muted-foreground">
                        <th className="px-3 py-2">Sale No</th>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">Customer</th>
                        <th className="px-3 py-2">Lot</th>
                        <th className="px-3 py-2 text-right">Qty</th>
                        <th className="px-3 py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {result.sales_trace.map((s) => (
                        <tr key={s.id}>
                          <td className="px-3 py-2 font-mono font-medium">{s.sale_no || `#${s.sale_id}`}</td>
                          <td className="px-3 py-2">{s.sale_date ? accountingDate(s.sale_date) : "—"}</td>
                          <td className="px-3 py-2 font-medium">{s.customer_name || "—"}</td>
                          <td className="px-3 py-2 font-mono">{s.lot_code}</td>
                          <td className="px-3 py-2 text-right">{parseFloat(s.quantity).toFixed(0)}</td>
                          <td className="px-3 py-2 text-right">₹{parseFloat(s.line_total).toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {result.movements.length > 0 && (
              <div className="rounded-lg border overflow-hidden">
                <div className="bg-muted/40 px-3 py-2 text-xs font-semibold text-foreground">
                  Stock Movement Trail ({result.movements.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b bg-muted/20 text-left text-muted-foreground">
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">Type</th>
                        <th className="px-3 py-2">Lot</th>
                        <th className="px-3 py-2 text-right">In</th>
                        <th className="px-3 py-2 text-right">Out</th>
                        <th className="px-3 py-2">Reference</th>
                        <th className="px-3 py-2">Location</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {result.movements.map((m) => (
                        <tr key={m.id}>
                          <td className="px-3 py-2 whitespace-nowrap">{m.movement_date ? accountingDate(m.movement_date) : "—"}</td>
                          <td className="px-3 py-2 font-medium">{m.movement_type_display || m.movement_type}</td>
                          <td className="px-3 py-2 font-mono">{m.lot_code}</td>
                          <td className="px-3 py-2 text-right text-emerald-700 dark:text-emerald-300">
                            {parseFloat(m.quantity_in) > 0 ? `+${parseFloat(m.quantity_in).toFixed(0)}` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right text-rose-700 dark:text-rose-300">
                            {parseFloat(m.quantity_out) > 0 ? `-${parseFloat(m.quantity_out).toFixed(0)}` : "—"}
                          </td>
                          <td className="px-3 py-2 font-mono">{m.reference_model} #{m.reference_id}</td>
                          <td className="px-3 py-2">{m.warehouse_name || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {showAllTypesLotTable && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 border-b p-3 bg-muted/20">
            <input
              type="text"
              value={lotSearch}
              onChange={(e) => setLotSearch(e.target.value)}
              placeholder="Search lot, QR, product, SKU, or vendor…"
              className="h-9 flex-1 rounded-md border bg-background px-3 text-sm"
            />
            <select
              value={itemTypeFilter}
              onChange={(e) => setItemTypeFilter(e.target.value)}
              className="h-9 rounded-md border bg-background px-3 text-sm"
            >
              {ITEM_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
          {lotsLoading ? (
            <div className="p-6 text-center text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin inline mr-2" />
              Loading lots…
            </div>
          ) : !lotRows.length ? (
            <div className="p-6 text-center text-sm text-muted-foreground">
              No lots found for the selected filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b bg-muted/30 text-left text-muted-foreground">
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">Lot Code</th>
                    <th className="px-3 py-2.5">Product / SKU</th>
                    <th className="px-3 py-2.5">Source / Vendor</th>
                    <th className="px-3 py-2.5 text-right">Orig / Left</th>
                    <th className="px-3 py-2.5 text-right">Unit Cost</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {lotRows.map((row) => (
                    <tr key={row.id} className="hover:bg-muted/20">
                      <td className="px-3 py-2.5">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${ITEM_TYPE_BADGE[row.item_type || ""] || "bg-muted text-foreground"}`}>
                          {row.item_type_display || row.item_type || "—"}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono font-semibold">{row.lot_code}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-foreground">{row.product_name}</div>
                        <div className="text-muted-foreground">{row.sku || row.product_code}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        {row.vendor_name || row.source_type_display || row.source_model || "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold">
                        {row.quantity_received && parseFloat(row.quantity_received) > 0
                          ? `${parseFloat(row.quantity_received).toFixed(0)} / ${parseFloat(row.quantity_on_hand).toFixed(0)}`
                          : parseFloat(row.quantity_on_hand).toFixed(0)}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {row.unit_cost && parseFloat(row.unit_cost) > 0 ? `₹${parseFloat(row.unit_cost).toFixed(2)}` : "—"}
                      </td>
                      <td className="px-3 py-2.5">
                        <ERPStatusBadge status={row.status} label={row.status} />
                      </td>
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => { setScanInput(row.qr_code || row.lot_code); void runVerify(row.qr_code || row.lot_code); }}
                          className="inline-flex items-center gap-1 rounded border bg-background px-2.5 py-1 font-medium hover:bg-muted"
                        >
                          <QrIcon className="h-3 w-3" /> Trace
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
