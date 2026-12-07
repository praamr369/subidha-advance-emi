"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import AccountingPurchaseBillDetailDrawer, {
  summarizePurchaseBillItems,
} from "@/components/accounting/AccountingPurchaseBillDetailDrawer";
import { buildAdminPurchaseBillPrintRoute } from "@/lib/route-builders";
import { listPurchaseBills, type AccountingPurchaseBill } from "@/services/accounting";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ProcurementConfirmDialog from "@/components/procurement/ProcurementConfirmDialog";
import SearchableItemSelect from "@/components/inventory/SearchableItemSelect";
import AccessorySelectionPanel, { type AccessorySelectionResult } from "@/components/inventory/AccessorySelectionPanel";
import { ROUTES } from "@/lib/routes";
import {
  createGoodsReceipt,
  listGoodsReceipts,
  listInventoryItems,
  listPurchaseOrders,
  postGoodsReceipt,
  type GoodsReceipt,
  type GoodsReceiptLine,
  type InventoryItem,
  type ParentVariantOption,
  type PurchaseOrder,
} from "@/services/inventory";

function statusBadge(s: GoodsReceipt["status"]) {
  const map: Record<GoodsReceipt["status"], string> = {
    DRAFT: "bg-blue-50 text-blue-700",
    RECEIVED: "bg-green-50 text-green-700",
    CANCELLED: "bg-gray-100 text-muted-foreground",
  };
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${map[s] ?? ""}`}>{s}</span>;
}

function fmt(d?: string | null) {
  if (!d) return "—";
  try { return new Date(d).toLocaleDateString("en-IN"); } catch { return d; }
}

// ── Create GR form ────────────────────────────────────────────────────────────
interface CreateGRFormProps {
  purchaseOrders: PurchaseOrder[];
  items: InventoryItem[];
  onSaved: (gr: GoodsReceipt) => void;
  onCancel: () => void;
}
function CreateGRForm({ purchaseOrders, items, onSaved, onCancel }: CreateGRFormProps) {
  const today = new Date().toISOString().slice(0, 10);
  const [poId, setPoId] = useState("");
  const [receiptDate, setReceiptDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<GoodsReceiptLine[]>([{ inventory_item: 0, quantity_received: "1" }]);
  const [openAccLineIdx, setOpenAccLineIdx] = useState<number | null>(null);
  const [lineItemsMap, setLineItemsMap] = useState<Record<number, InventoryItem>>({});
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const selectedPO = purchaseOrders.find((p) => String(p.id) === poId);

  // Prefill lines from PO when PO is selected
  useEffect(() => {
    if (!selectedPO || !selectedPO.lines?.length) return;
    setLines(selectedPO.lines.map((l) => ({
      inventory_item: l.inventory_item,
      purchase_order_line: l.id ?? undefined,
      quantity_received: l.quantity,
      unit_cost: l.unit_cost,
      inventory_item_sku: l.inventory_item_sku,
      inventory_item_product_name: l.inventory_item_product_name,
    })));
  }, [poId]); // eslint-disable-line react-hooks/exhaustive-deps

  function setLine(i: number, patch: Partial<GoodsReceiptLine>) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }
  function addLine() { setLines((prev) => [...prev, { inventory_item: 0, quantity_received: "1" }]); }
  function removeLine(i: number) { setLines((prev) => prev.filter((_, idx) => idx !== i)); }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!poId) errs.po = "Purchase order is required.";
    if (!receiptDate) errs.receipt_date = "Date is required.";
    const validLines = lines.filter((l: GoodsReceiptLine) => l.inventory_item);
    if (!validLines.length) errs.lines = "At least one line is required.";
    if (Object.keys(errs).length) { setErrors(errs); return; }
    setErrors({});
    setBusy(true);
    try {
      const gr = await createGoodsReceipt({
        purchase_order: Number(poId),
        receipt_date: receiptDate,
        notes,
        lines: validLines.map((l: GoodsReceiptLine) => ({
          purchase_order_line: l.purchase_order_line ?? undefined,
          inventory_item: Number(l.inventory_item),
          quantity_received: l.quantity_received,
          unit_cost: l.unit_cost,
          notes: l.notes ?? "",
        })),
      });
      onSaved(gr);
    } catch (err: unknown) {
      const detail = (err as { body?: { detail?: string; lines?: string } })?.body;
      setErrors({ submit: detail?.detail ?? detail?.lines ?? "Failed to create goods receipt." });
    } finally {
      setBusy(false);
    }
  }

  const inputCls = "h-9 w-full rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";
  const draftPOs = purchaseOrders.filter((p) => ["DRAFT", "SENT", "PARTIALLY_RECEIVED"].includes(p.status));

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="f-purchase-order" className="mb-1 block text-xs font-medium text-muted-foreground">Purchase Order *</label>
          <select id="f-purchase-order" value={poId} onChange={(e) => setPoId(e.target.value)} className={inputCls}>
            <option value="">— Select PO —</option>
            {draftPOs.map((p) => (
              <option key={p.id} value={p.id}>{p.po_no} — {p.vendor_name}</option>
            ))}
          </select>
          {errors.po ? <p className="mt-0.5 text-[10px] text-red-600">{errors.po}</p> : null}
        </div>
        <div>
          <label htmlFor="f-receipt-date" className="mb-1 block text-xs font-medium text-muted-foreground">Receipt Date *</label>
          <input id="f-receipt-date" type="date" value={receiptDate} onChange={(e) => setReceiptDate(e.target.value)} className={inputCls} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="f-notes" className="mb-1 block text-xs font-medium text-muted-foreground">Notes</label>
          <input id="f-notes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Optional" />
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <p className="text-xs font-semibold text-foreground">Lines {selectedPO ? "(pre-filled from PO)" : ""}</p>
          <button type="button" onClick={addLine} className="h-7 rounded-lg border border-border px-3 text-[11px] font-medium hover:bg-muted">+ Add</button>
        </div>
        {errors.lines ? <p className="mb-1 text-[10px] text-red-600">{errors.lines}</p> : null}
        <div className="space-y-2">
          {lines.map((line, i) => {
            const resolvedItem = lineItemsMap[line.inventory_item] || items.find((it) => it.id === line.inventory_item);
            return (
              <div key={i} className="space-y-1.5">
                <div className="grid grid-cols-1 gap-2 items-center sm:grid-cols-[1fr_100px_90px_32px]">
                  <SearchableItemSelect
                    value={line.inventory_item}
                    initialLabel={line.inventory_item_product_name}
                    allItems={items}
                    placeholder="Search product by name, code, SKU…"
                    onChange={(val, it) => {
                      const itemId = Number(val) || 0;
                      setLine(i, {
                        inventory_item: itemId,
                        inventory_item_sku: it?.sku || line.inventory_item_sku,
                        inventory_item_product_name: it?.product_name || line.inventory_item_product_name,
                      });
                      if (it) {
                        setLineItemsMap((prev) => ({ ...prev, [itemId]: it }));
                        if (it.stock_item_type === "FINISHED_GOOD") setOpenAccLineIdx(i);
                      }
                    }}
                  />
                  <input
                    type="number"
                    min="0.001"
                    step="0.001"
                    placeholder="Qty received"
                    value={line.quantity_received}
                    onChange={(e) => setLine(i, { quantity_received: e.target.value })}
                    className={inputCls}
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Unit cost"
                    value={line.unit_cost ?? ""}
                    onChange={(e) => setLine(i, { unit_cost: e.target.value })}
                    className={inputCls}
                  />
                  <button type="button" onClick={() => removeLine(i)} disabled={lines.length === 1} className="h-9 w-8 rounded-lg border border-border text-muted-foreground hover:bg-muted disabled:opacity-30">✕</button>
                </div>
                {resolvedItem?.stock_item_type === "FINISHED_GOOD" && (
                  <div className="ml-1 mr-8 space-y-2">
                    <button
                      type="button"
                      onClick={() => setOpenAccLineIdx(openAccLineIdx === i ? null : i)}
                      className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/10"
                    >
                      {openAccLineIdx === i ? "Hide Variants & Accessories" : "Select Variants & Vendor Accessories"}
                    </button>
                    {openAccLineIdx === i && (
                      <div className="rounded-xl border border-primary/25 bg-muted/30 p-3">
                        <AccessorySelectionPanel
                          productId={resolvedItem.product || 0}
                          itemId={resolvedItem.id}
                          mode="purchase"
                          compact
                          parentQuantity={Math.max(1, Number(line.quantity_received || 1))}
                          onSwitchParentVariant={(pv: ParentVariantOption) => {
                            const nextCost = Number(pv.purchase_unit_cost || 0) > 0
                              ? Number(pv.purchase_unit_cost).toFixed(2)
                              : Number(pv.standard_unit_cost || 0).toFixed(2);
                            setLine(i, {
                              inventory_item: pv.inventory_item_id,
                              inventory_item_sku: pv.sku,
                              inventory_item_product_name: pv.name,
                              unit_cost: nextCost,
                            });
                            setLineItemsMap((prev) => ({
                              ...prev,
                              [pv.inventory_item_id]: {
                                id: pv.inventory_item_id,
                                product: pv.product_id,
                                product_name: pv.name,
                                product_code: pv.product_code,
                                sku: pv.sku,
                                unit_of_measure: "PCS",
                                stock_item_type: "FINISHED_GOOD",
                                purchase_unit_cost: pv.purchase_unit_cost,
                                standard_unit_cost: pv.standard_unit_cost,
                              } as unknown as InventoryItem,
                            }));
                          }}
                          onConfirm={(res: AccessorySelectionResult) => {
                            setLines((prev) => {
                              const next = [...prev];
                              for (const acc of res.accessories) {
                                const newLine: GoodsReceiptLine = {
                                  inventory_item: acc.inventoryItemId,
                                  inventory_item_sku: acc.sku,
                                  inventory_item_product_name: acc.variantLabel || acc.productName,
                                  quantity_received: String(acc.quantity || 1),
                                  unit_cost: Number(acc.unitCost || 0).toFixed(2),
                                  notes: `Accessory for ${resolvedItem.product_name || resolvedItem.sku || ""}`,
                                };
                                const existingIdx = next.findIndex((l) => l.inventory_item === acc.inventoryItemId);
                                if (existingIdx >= 0) next[existingIdx] = newLine;
                                else next.push(newLine);
                              }
                              return next;
                            });
                            setOpenAccLineIdx(null);
                          }}
                          onCancel={() => setOpenAccLineIdx(null)}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-1 text-[10px] text-muted-foreground">Columns: Item · Qty Received · Unit Cost</p>
      </div>

      {errors.submit ? <p className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">{errors.submit}</p> : null}

      <div className="flex justify-end gap-3 pt-2">
        <button type="button" onClick={onCancel} className="h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted">Cancel</button>
        <button type="submit" disabled={busy} className="h-9 rounded-xl border border-primary bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? "Saving…" : "Save Receipt"}
        </button>
      </div>
    </form>
  );
}

// ── Detail drawer ─────────────────────────────────────────────────────────────
interface DetailDrawerProps {
  gr: GoodsReceipt;
  onPosted: (gr: GoodsReceipt) => void;
  onClose: () => void;
}
function GRDetailDrawer({ gr, onPosted, onClose }: DetailDrawerProps) {
  const [postConfirm, setPostConfirm] = useState(false);

  async function handlePost() {
    const result = await postGoodsReceipt(gr.id);
    onPosted(result.goods_receipt);
    setPostConfirm(false);
  }

  const canPost = gr.status === "DRAFT";

  return (
    <div className="fixed inset-0 z-[70] flex justify-end">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <aside className="relative z-10 flex h-[100dvh] w-full max-w-lg flex-col bg-card pb-[env(safe-area-inset-bottom,0px)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <p className="text-xs text-muted-foreground">Goods Receipt</p>
            <h2 className="text-lg font-semibold text-foreground">{gr.receipt_no}</h2>
          </div>
          <button onClick={onClose} className="h-8 w-8 rounded-lg border border-border hover:bg-muted">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div><p className="text-[10px] text-muted-foreground">Status</p>{statusBadge(gr.status)}</div>
            <div><p className="text-[10px] text-muted-foreground">Vendor</p><p className="font-medium">{gr.vendor_name ?? "—"}</p></div>
            <div><p className="text-[10px] text-muted-foreground">PO No</p><p>{gr.purchase_order_no ?? `#${gr.purchase_order}`}</p></div>
            <div><p className="text-[10px] text-muted-foreground">Receipt Date</p><p>{fmt(gr.receipt_date)}</p></div>
            {gr.posted_at ? <div><p className="text-[10px] text-muted-foreground">Posted</p><p>{fmt(gr.posted_at)} by {gr.posted_by_username}</p></div> : null}
            {gr.notes ? <div className="sm:col-span-2"><p className="text-[10px] text-muted-foreground">Notes</p><p className="whitespace-pre-wrap">{gr.notes}</p></div> : null}
          </div>

          <div>
            <p className="mb-2 text-xs font-semibold text-foreground">Lines Received</p>
            {!gr.lines?.length ? <p className="text-xs text-muted-foreground">No lines.</p> : (
              <div className="ops-table-scroll max-w-full overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr><th className="py-1 pr-3">Item</th><th className="py-1 pr-3">Qty Received</th><th className="py-1">Unit Cost</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {gr.lines.map((l: GoodsReceiptLine, i: number) => (
                    <tr key={l.id ?? i}>
                      <td className="py-1.5 pr-3">{l.inventory_item_product_name ?? `Item #${l.inventory_item}`}</td>
                      <td className="py-1.5 pr-3">{l.quantity_received}</td>
                      <td className="py-1.5">₹{parseFloat(l.unit_cost ?? "0").toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>

          {gr.status === "RECEIVED" ? (
            <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-xs text-green-800">
              Receipt posted. Stock ledger has been updated. To create a vendor bill, go to Purchase Bills.
            </div>
          ) : null}
        </div>

        <div className="border-t border-border px-5 py-4 flex gap-3 items-center">
          {canPost ? (
            <button onClick={() => setPostConfirm(true)} className="h-9 rounded-xl border border-green-600 bg-green-600 px-4 text-sm font-semibold text-white hover:bg-green-700">
              Post Receipt → Stock
            </button>
          ) : null}
          {!canPost && gr.status === "DRAFT" ? null : null}
          {gr.status !== "DRAFT" && gr.status !== "RECEIVED" ? (
            <span className="text-xs text-muted-foreground italic">Cannot post — status: {gr.status}</span>
          ) : null}
          <button onClick={onClose} className="ml-auto h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted">Close</button>
        </div>
      </aside>
      {postConfirm ? (
        <ProcurementConfirmDialog
          title="Post Goods Receipt"
          description={`Post ${gr.receipt_no}? This creates stock ledger IN entries and cannot be undone.`}
          confirmLabel="Post Receipt"
          onConfirm={handlePost}
          onCancel={() => setPostConfirm(false)}
        />
      ) : null}
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function AdminPurchaseReceiptsPage() {
  const [rows, setRows] = useState<GoodsReceipt[]>([]);
  const [directInwardBills, setDirectInwardBills] = useState<AccountingPurchaseBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [selected, setSelected] = useState<GoodsReceipt | null>(null);
  const [selectedDirectBill, setSelectedDirectBill] = useState<AccountingPurchaseBill | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [grRes, directBillRes, poRes, itemRes] = await Promise.allSettled([
        listGoodsReceipts(),
        listPurchaseBills({ status: "POSTED" }),
        listPurchaseOrders({ page_size: 200 }),
        listInventoryItems({ is_active: true, page_size: 500 }),
      ]);
      if (grRes.status === "fulfilled") setRows(grRes.value.results);
      else if (directBillRes.status !== "fulfilled") setError("Failed to load goods receipts.");
      if (directBillRes.status === "fulfilled") setDirectInwardBills(directBillRes.value.results);
      if (poRes.status === "fulfilled") setPurchaseOrders(poRes.value.results);
      if (itemRes.status === "fulfilled") setItems(itemRes.value.results);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function handleSaved(gr: GoodsReceipt) {
    setRows((prev) => [gr, ...prev]);
    setShowCreate(false);
  }

  function handlePosted(gr: GoodsReceipt) {
    setRows((prev) => prev.map((r) => (r.id === gr.id ? gr : r)));
    setSelected(gr);
  }

  return (
    <ERPPageShell
      eyebrow="Purchases & Vendors"
      title="Goods Receipts"
      subtitle="Receive goods against a PO. Posting creates stock ledger IN entries."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Purchases", href: ROUTES.admin.purchases },
        { label: "Goods Receipts" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
      stats={[
        { label: "Total Receipts / Inward", value: loading ? "—" : rows.length + directInwardBills.length, tone: "info" },
        { label: "Draft GRNs (unposted)", value: loading ? "—" : rows.filter(r => r.status === "DRAFT").length, tone: !loading && rows.filter(r => r.status === "DRAFT").length > 0 ? "warning" : "success" },
        { label: "Received (GRN + Direct Bills)", value: loading ? "—" : rows.filter(r => r.status === "RECEIVED").length + directInwardBills.length, tone: "success" },
      ]}
    >
      {directInwardBills.length > 0 ? (
        <ERPSectionShell
          title="Direct Stock Inward (Posted Accounting Purchase Bills)"
          description="Stock automatically moved into inventory when Accounting Purchase Bills were posted. Click any row to inspect received items and quantities."
        >
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">Bill / Inward Ref</th>
                  <th className="px-4 py-3">Inward Date</th>
                  <th className="px-4 py-3">Vendor</th>
                  <th className="px-4 py-3">Inward Location</th>
                  <th className="px-4 py-3">Items Received</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {directInwardBills.map((bill) => {
                  const { lineCount, totalQty, previewText } = summarizePurchaseBillItems(bill);
                  return (
                    <tr
                      key={`direct-grn-${bill.id}`}
                      onClick={() => setSelectedDirectBill(bill)}
                      className="cursor-pointer hover:bg-muted/40 transition-colors"
                    >
                      <td className="px-4 py-3 font-medium text-primary">{bill.bill_no}</td>
                      <td className="px-4 py-3">{fmt(bill.bill_date)}</td>
                      <td className="px-4 py-3">{bill.vendor_name ?? "—"}</td>
                      <td className="px-4 py-3 text-muted-foreground">{bill.stock_location_name ?? "Item default"}</td>
                      <td className="px-4 py-3">
                        <div className="text-xs font-semibold text-foreground">
                          {lineCount} item{lineCount === 1 ? "" : "s"} · {totalQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} qty
                        </div>
                        <div className="max-w-[220px] truncate text-[11px] text-muted-foreground" title={previewText}>
                          {previewText}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-block rounded-full bg-green-50 px-2 py-0.5 text-[10px] font-bold uppercase text-green-700">
                          RECEIVED (POSTED)
                        </span>
                      </td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedDirectBill(bill)}
                            className="inline-flex h-7 items-center rounded-lg border border-primary/40 bg-primary/10 px-3 text-[11px] font-semibold text-primary hover:bg-primary/20 cursor-pointer"
                          >
                            View Items
                          </button>
                          <Link
                            href={buildAdminPurchaseBillPrintRoute(bill.id, "accounting")}
                            className="inline-flex h-7 items-center rounded-lg border border-amber-300 bg-amber-50 px-3 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
                          >
                            PDF / Print
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </ERPSectionShell>
      ) : null}

      <ERPSectionShell
        title="Goods Receipts (Against PO)"
        description="Post only after physical verification. Stock is not updated until the receipt is posted."
        actions={<button onClick={() => setShowCreate(true)} className="h-8 rounded-xl border border-primary bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90">+ New Receipt</button>}
      >
        {loading ? <ERPLoadingState label="Loading goods receipts…" /> : null}
        {!loading && error ? <ERPErrorState title="Load error" description={error} onRetry={() => void load()} /> : null}

        {showCreate ? (
          <div className="mb-6 rounded-xl border border-border bg-card p-5">
            <h3 className="mb-4 text-sm font-semibold text-foreground">New Goods Receipt</h3>
            <CreateGRForm purchaseOrders={purchaseOrders} items={items} onSaved={handleSaved} onCancel={() => setShowCreate(false)} />
          </div>
        ) : null}

        {!loading && !error && rows.length === 0 && !showCreate ? (
          <ERPEmptyState title="No goods receipts" description="Create a receipt against a purchase order." />
        ) : null}

        {!loading && !error && rows.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">Receipt No</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">PO No</th>
                  <th className="px-4 py-3">Vendor</th>
                  <th className="px-4 py-3">Lines</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((gr) => (
                  <tr key={gr.id} onClick={() => setSelected(gr)} className="cursor-pointer hover:bg-muted/40 transition-colors">
                    <td className="px-4 py-3 font-medium text-primary">{gr.receipt_no}</td>
                    <td className="px-4 py-3">{fmt(gr.receipt_date)}</td>
                    <td className="px-4 py-3">{gr.purchase_order_no ?? `#${gr.purchase_order}`}</td>
                    <td className="px-4 py-3">{gr.vendor_name ?? "—"}</td>
                    <td className="px-4 py-3 text-muted-foreground">{gr.lines?.length ?? 0}</td>
                    <td className="px-4 py-3">{statusBadge(gr.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </ERPSectionShell>

      {selected ? (
        <GRDetailDrawer gr={selected} onPosted={handlePosted} onClose={() => setSelected(null)} />
      ) : null}

      {selectedDirectBill ? (
        <AccountingPurchaseBillDetailDrawer
          bill={selectedDirectBill}
          onClose={() => setSelectedDirectBill(null)}
        />
      ) : null}
    </ERPPageShell>
  );
}
