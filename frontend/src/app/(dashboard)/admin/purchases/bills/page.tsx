"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { z } from "zod";

import { accountingErrorMessage } from "@/components/accounting/shared";
import AccountingPurchaseBillDetailDrawer, {
  summarizePurchaseBillItems,
} from "@/components/accounting/AccountingPurchaseBillDetailDrawer";
import { listPurchaseBills, type AccountingPurchaseBill } from "@/services/accounting";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ProcurementConfirmDialog from "@/components/procurement/ProcurementConfirmDialog";
import { useWorkflowLauncher } from "@/components/workflows/WorkflowProvider";
import { buildAdminPurchaseBillPrintRoute } from "@/lib/route-builders";
import { ROUTES } from "@/lib/routes";
import SearchableItemSelect from "@/components/inventory/SearchableItemSelect";
import AccessorySelectionPanel, { type AccessorySelectionResult } from "@/components/inventory/AccessorySelectionPanel";
import VendorPayablesToggle from "@/components/vendors/VendorPayablesToggle";
import VendorCatalogQuickPickStrip from "@/components/vendors/VendorCatalogQuickPickStrip";
import {
  createVendorBill,
  listGoodsReceipts,
  listInventoryItems,
  listVendorBills,
  listVendorsLite,
  listStockLocations,
  postVendorBill,
  type GoodsReceipt,
  type InventoryItem,
  type ParentVariantOption,
  type VendorBill,
  type VendorBillLine,
  type VendorLite,
  type StockLocation,
} from "@/services/inventory";

function statusBadge(s: VendorBill["status"]) {
  const map: Record<VendorBill["status"], string> = {
    DRAFT: "bg-blue-50 text-blue-700",
    POSTED: "bg-green-50 text-green-700",
    CANCELLED: "bg-gray-100 text-muted-foreground",
  };
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${map[s] ?? ""}`}>{s}</span>;
}

function fmt(d?: string | null) {
  if (!d) return "—";
  try { return new Date(d).toLocaleDateString("en-IN"); } catch { return d; }
}

function rupees(v?: string | null) {
  if (!v) return "—";
  return `₹${parseFloat(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ── Create Bill form ──────────────────────────────────────────────────────────
interface CreateBillFormProps {
  vendors: VendorLite[];
  receipts: GoodsReceipt[];
  items: InventoryItem[];
  locations: StockLocation[];
  initialVendorId?: string;
  initialItemId?: number;
  initialRate?: string;
  onSaved: (bill: VendorBill) => void;
  onCancel: () => void;
}

const vendorBillSchema = z.object({
  vendorId: z.string().min(1, "Vendor is required."),
  billDate: z.string().min(1, "Date is required."),
  billNo: z.string().optional().default(""),
  grId: z.string().optional().default(""),
  notes: z.string().optional().default(""),
});

function EmptyLine(lineType: "GOODS" | "SERVICE" = "GOODS"): VendorBillLine {
  return {
    line_type: lineType,
    inventory_item: lineType === "SERVICE" ? null : 0,
    description: lineType === "SERVICE" ? "Van Fare / Transport Charge" : "",
    quantity: "1",
    unit_cost: "0",
  };
}

function CreateBillForm({ vendors, receipts, items, locations, initialVendorId = "", initialItemId = 0, initialRate = "", onSaved, onCancel }: CreateBillFormProps) {
  let workflowLauncher: ReturnType<typeof useWorkflowLauncher> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    workflowLauncher = useWorkflowLauncher();
  } catch {
    workflowLauncher = null;
  }
  const today = new Date().toISOString().slice(0, 10);
  const [vendorId, setVendorId] = useState(initialVendorId);
  const [billNo, setBillNo] = useState("");
  const [billDate, setBillDate] = useState(today);
  const [grId, setGrId] = useState("");
  const [stockLocationId, setStockLocationId] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<VendorBillLine[]>(() =>
    initialItemId
      ? [
          {
            line_type: "GOODS",
            inventory_item: initialItemId,
            description: "",
            quantity: "1",
            unit_cost: initialRate || "0",
          },
        ]
      : [EmptyLine()]
  );
  const [openAccLineIdx, setOpenAccLineIdx] = useState<number | null>(null);
  const [lineItemsMap, setLineItemsMap] = useState<Record<number, InventoryItem>>({});
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const vendorReceipts = receipts.filter(
    (r) => !vendorId || String(r.vendor_name) === vendors.find((v) => String(v.id) === vendorId)?.name
  );

  useEffect(() => {
    if (!grId) return;
    const selectedGr = receipts.find((r) => String(r.id) === grId);
    if (!selectedGr || !selectedGr.lines || selectedGr.lines.length === 0) return;
    
    // Auto-fill lines from GR
    const newLines = selectedGr.lines.map(grLine => ({
      inventory_item: Number(grLine.inventory_item),
      quantity: grLine.quantity_received,
      unit_cost: grLine.unit_cost || "0",
      tax_amount: "0.00",
    }));
    
    setLines(newLines);
  }, [grId, receipts]);

  function setLine(i: number, patch: Partial<VendorBillLine>) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }
  function addLine(lineType: "GOODS" | "SERVICE" = "GOODS") {
    setLines((prev) => [...prev, EmptyLine(lineType)]);
  }
  function removeLine(i: number) { setLines((prev) => prev.filter((_, idx) => idx !== i)); }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const result = vendorBillSchema.safeParse({ vendorId, billDate, billNo, grId, notes });
    if (!result.success) {
      for (const issue of result.error.issues) {
        const key = issue.path[0] as string;
        const fieldMap: Record<string, string> = { vendorId: "vendor", billDate: "bill_date" };
        errs[fieldMap[key] ?? key] = issue.message;
      }
    }
    const validLines = lines.filter((l) => {
      const qtyOk = parseFloat(l.quantity) > 0;
      if (!qtyOk) return false;
      if ((l.line_type || "GOODS") === "SERVICE") {
        return Boolean((l.description || "").trim());
      }
      return Boolean(l.inventory_item);
    });
    if (!validLines.length) errs.lines = "At least one goods item or service / van fare line with quantity > 0 is required.";
    if (Object.keys(errs).length) { setErrors(errs); return; }
    setErrors({});
    setBusy(true);
    try {
      const bill = await createVendorBill({
        bill_no: billNo || undefined,
        bill_date: billDate,
        vendor: Number(vendorId),
        stock_location: stockLocationId ? Number(stockLocationId) : undefined,
        goods_receipt: grId ? Number(grId) : null,
        notes,
        lines: validLines.map((l) => {
          const isService = (l.line_type || "GOODS") === "SERVICE";
          return {
            line_type: isService ? "SERVICE" : "GOODS",
            inventory_item: isService ? null : Number(l.inventory_item),
            description: (l.description || "").trim(),
            quantity: l.quantity,
            unit_cost: l.unit_cost,
            tax_amount: l.tax_amount || "0.00",
          };
        }),
      });
      onSaved(bill);
    } catch (err: unknown) {
      setErrors({ submit: accountingErrorMessage(err, "Failed to create vendor bill.") });
    } finally {
      setBusy(false);
    }
  }

  const inputCls = "h-9 w-full rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="f-vendor" className="mb-1 block text-xs font-medium text-muted-foreground">Vendor *</label>
          <select id="f-vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)} className={inputCls}>
            <option value="">— Select Vendor —</option>
            {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          {errors.vendor ? <p className="mt-0.5 text-[10px] text-red-600">{errors.vendor}</p> : null}
        </div>
        <div>
          <label htmlFor="f-bill-date" className="mb-1 block text-xs font-medium text-muted-foreground">Bill Date *</label>
          <input id="f-bill-date" type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} className={inputCls} />
          {errors.bill_date ? <p className="mt-0.5 text-[10px] text-red-600">{errors.bill_date}</p> : null}
        </div>
        <div>
          <label htmlFor="f-vendor-bill-no-optional" className="mb-1 block text-xs font-medium text-muted-foreground">Vendor Bill No (optional)</label>
          <input id="f-vendor-bill-no-optional" type="text" value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="Leave blank to auto-generate" className={inputCls} />
        </div>
        <div>
          <label htmlFor="f-goods-receipt-optional" className="mb-1 block text-xs font-medium text-muted-foreground">Goods Receipt (optional)</label>
          <select id="f-goods-receipt-optional" value={grId} onChange={(e) => setGrId(e.target.value)} className={inputCls}>
            <option value="">— None —</option>
            {vendorReceipts.filter((r) => r.status === "RECEIVED").map((r) => (
              <option key={r.id} value={r.id}>{r.receipt_no} — {fmt(r.receipt_date)}</option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="f-notes" className="mb-1 block text-xs font-medium text-muted-foreground">Notes</label>
          <input id="f-notes" type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Optional" />
        </div>
      </div>

      <VendorCatalogQuickPickStrip
        vendorId={vendorId ? Number(vendorId) : null}
        onPickItem={({ inventoryItemId, productName, unitCost }) => {
          setLines((prev) => {
            const existingIdx = prev.findIndex((ln) => (ln.line_type || "GOODS") === "GOODS" && ln.inventory_item === inventoryItemId);
            if (existingIdx >= 0) {
              return prev.map((ln, idx) =>
                idx === existingIdx
                  ? { ...ln, quantity: String(Number(ln.quantity || 0) + 1), unit_cost: Number(ln.unit_cost || 0) > 0 ? ln.unit_cost : unitCost }
                  : ln
              );
            }
            const emptyIdx = prev.findIndex((ln) => (ln.line_type || "GOODS") === "GOODS" && !ln.inventory_item);
            const newLine: VendorBillLine = {
              line_type: "GOODS",
              inventory_item: inventoryItemId,
              description: productName,
              quantity: "1",
              unit_cost: unitCost,
              tax_amount: "0.00",
            };
            if (emptyIdx >= 0) {
              return prev.map((ln, idx) => (idx === emptyIdx ? newLine : ln));
            }
            return [...prev, newLine];
          });
        }}
      />

      <div>
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <p className="text-xs font-semibold text-foreground">Bill Lines</p>
            {workflowLauncher ? (
              <button
                type="button"
                onClick={() => workflowLauncher?.openWorkflow("admin.createProduct")}
                className="text-[11px] font-semibold text-primary hover:underline"
                title="Create product in PIM drawer without leaving this bill"
              >
                + New Product (Drawer)
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => addLine("GOODS")} className="h-7 rounded-lg border border-border px-3 text-[11px] font-medium hover:bg-muted">+ Add Item</button>
            <button type="button" onClick={() => addLine("SERVICE")} className="h-7 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 text-[11px] font-medium text-blue-700 hover:bg-blue-500/20 dark:text-blue-300">+ Add Van Fare / Service</button>
          </div>
        </div>
        {errors.lines ? <p className="mb-1 text-[10px] text-red-600">{errors.lines}</p> : null}
        <div className="space-y-3">
          {lines.map((line, i) => {
            const isService = (line.line_type || "GOODS") === "SERVICE";
            return (
            <div key={i} className="space-y-1.5">
              <div className="grid grid-cols-1 gap-2 items-center sm:grid-cols-[1fr_80px_90px_80px_32px]">
                {isService ? (
                  <div className="flex items-center gap-1.5">
                    <span className="shrink-0 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:text-blue-300">VAN/SVC</span>
                    <input
                      type="text"
                      placeholder="Service / Van fare description (e.g. Tempo Van Fare)"
                      value={line.description ?? ""}
                      onChange={(e) => setLine(i, { description: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                ) : (
                  <SearchableItemSelect
                    value={line.inventory_item ?? 0}
                    allItems={items}
                    placeholder="Search product by name, code, SKU…"
                    onChange={(val, it) => {
                      const itemId = Number(val) || 0;
                      const autoCost = it?.purchase_unit_cost || it?.standard_unit_cost;
                      const shouldFillCost = (!line.unit_cost || line.unit_cost === "0.00" || line.unit_cost === "0") && autoCost;
                      setLine(i, {
                        inventory_item: itemId,
                        description: it ? (it.product_name || it.product_code || "") : line.description,
                        unit_cost: shouldFillCost ? String(autoCost) : line.unit_cost,
                      });
                      if (it) {
                        setLineItemsMap((prev) => ({ ...prev, [itemId]: it }));
                        if (it.stock_item_type === "FINISHED_GOOD") {
                          setOpenAccLineIdx(i);
                        }
                      }
                    }}
                  />
                )}
                <input type="number" min="0.001" step="0.001" placeholder="Qty" value={line.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} className={inputCls} />
                <input type="number" min="0" step="0.01" placeholder="Unit cost" value={line.unit_cost} onChange={(e) => setLine(i, { unit_cost: e.target.value })} className={inputCls} />
                <input type="number" min="0" step="0.01" placeholder="Tax" value={line.tax_amount ?? ""} onChange={(e) => setLine(i, { tax_amount: e.target.value })} className={inputCls} />
                <button type="button" onClick={() => removeLine(i)} disabled={lines.length === 1} className="h-9 w-8 rounded-lg border border-border text-muted-foreground hover:bg-muted disabled:opacity-30">✕</button>
              </div>

              {(() => {
                const invId = isService ? 0 : Number(line.inventory_item || 0);
                const resolvedItem = invId ? (lineItemsMap[invId] || items.find((it) => it.id === invId)) : undefined;
                if (!resolvedItem || resolvedItem.stock_item_type !== "FINISHED_GOOD") return null;
                return (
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
                          parentQuantity={Math.max(1, Number(line.quantity || 1))}
                          onSwitchParentVariant={(pv: ParentVariantOption) => {
                            const nextCost = Number(pv.purchase_unit_cost || 0) > 0
                              ? Number(pv.purchase_unit_cost).toFixed(2)
                              : Number(pv.standard_unit_cost || 0).toFixed(2);
                            setLine(i, {
                              inventory_item: pv.inventory_item_id,
                              description: pv.name,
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
                                const newLine: VendorBillLine = {
                                  inventory_item: acc.inventoryItemId,
                                  description: `${acc.variantLabel || acc.productName} (Accessory for ${resolvedItem.product_name || resolvedItem.sku || ""})`,
                                  quantity: String(acc.quantity || 1),
                                  unit_cost: Number(acc.unitCost || 0).toFixed(2),
                                  tax_amount: "0.00",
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
                );
              })()}
            </div>
          );
          })}
        </div>
        <p className="mt-1 text-[10px] text-muted-foreground">Columns: Item · Qty · Unit Cost · Tax Amount</p>
      </div>

      {errors.submit ? <p className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">{errors.submit}</p> : null}

      <div className="flex justify-end gap-3 pt-2">
        <button type="button" onClick={onCancel} className="h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted">Cancel</button>
        <button type="submit" disabled={busy} className="h-9 rounded-xl border border-primary bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? "Saving…" : "Save Bill"}
        </button>
      </div>
    </form>
  );
}

// ── Detail drawer ─────────────────────────────────────────────────────────────
interface DetailDrawerProps {
  bill: VendorBill;
  onPosted: (bill: VendorBill) => void;
  onClose: () => void;
}
function BillDetailDrawer({ bill, onPosted, onClose }: DetailDrawerProps) {
  const [postConfirm, setPostConfirm] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);

  async function handlePost() {
    setPostError(null);
    try {
      const result = await postVendorBill(bill.id);
      onPosted(result.vendor_bill);
      setPostConfirm(false);
    } catch (err: unknown) {
      setPostError(accountingErrorMessage(err, "Post failed."));
      throw err;
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex justify-end">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <aside className="relative z-10 flex h-[100dvh] w-full max-w-lg flex-col bg-card pb-[env(safe-area-inset-bottom,0px)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <p className="text-xs text-muted-foreground">Vendor Bill</p>
            <h2 className="text-lg font-semibold text-foreground">{bill.bill_no}</h2>
          </div>
          <button onClick={onClose} className="h-8 w-8 rounded-lg border border-border hover:bg-muted">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div><p className="text-[10px] text-muted-foreground">Status</p>{statusBadge(bill.status)}</div>
            <div><p className="text-[10px] text-muted-foreground">Vendor</p><p className="font-medium">{bill.vendor_name ?? "—"}</p></div>
            <div><p className="text-[10px] text-muted-foreground">Bill Date</p><p>{fmt(bill.bill_date)}</p></div>
            <div><p className="text-[10px] text-muted-foreground">Grand Total</p><p className="font-semibold text-primary">{rupees(bill.grand_total)}</p></div>
            <div><p className="text-[10px] text-muted-foreground">Subtotal</p><p>{rupees(bill.subtotal)}</p></div>
            <div><p className="text-[10px] text-muted-foreground">Tax Total</p><p>{rupees(bill.tax_total)}</p></div>
            {bill.goods_receipt_no ? <div><p className="text-[10px] text-muted-foreground">Goods Receipt</p><p>{bill.goods_receipt_no}</p></div> : null}
            {bill.purchase_order_no ? <div><p className="text-[10px] text-muted-foreground">PO No</p><p>{bill.purchase_order_no}</p></div> : null}
            {bill.posted_journal_entry_no ? <div className="sm:col-span-2"><p className="text-[10px] text-muted-foreground">Journal Entry</p><p>{bill.posted_journal_entry_no}</p></div> : null}
            {bill.notes ? <div className="sm:col-span-2"><p className="text-[10px] text-muted-foreground">Notes</p><p className="whitespace-pre-wrap">{bill.notes}</p></div> : null}
          </div>

          {/* The vendor's overall position — billed, paid, what we owe — so a
              bill is posted/paid with the vendor's full balance in view. */}
          <VendorPayablesToggle vendorId={bill.vendor} />

          <div>
            <p className="mb-2 text-xs font-semibold text-foreground">Bill Lines</p>
            {!bill.lines?.length ? <p className="text-xs text-muted-foreground">No lines.</p> : (
              <div className="ops-table-scroll max-w-full overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr><th className="py-1 pr-3">Item</th><th className="py-1 pr-3">Qty</th><th className="py-1 pr-3">Unit Cost</th><th className="py-1">Tax</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {bill.lines.map((l: VendorBillLine, i: number) => (
                    <tr key={l.id ?? i}>
                      <td className="py-1.5 pr-3">
                        {l.line_type === "SERVICE" || !l.inventory_item
                          ? `${l.description || "Van Fare / Service"} (Service)`
                          : (l.inventory_item_product_name ?? `Item #${l.inventory_item}`)}
                      </td>
                      <td className="py-1.5 pr-3">{l.quantity}</td>
                      <td className="py-1.5 pr-3">₹{parseFloat(l.unit_cost).toFixed(2)}</td>
                      <td className="py-1.5">₹{parseFloat(l.tax_amount ?? "0").toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>

          {bill.status === "POSTED" ? (
            <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-xs text-green-800">
              Bill posted to accounting. Journal entry: {bill.posted_journal_entry_no ?? `#${bill.posted_journal_entry}`}
            </div>
          ) : null}

          {postError ? (
            <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-700">
              <p className="font-semibold">Post failed — accounting blocker</p>
              <p className="mt-1">{postError}</p>
            </div>
          ) : null}
        </div>

        <div className="border-t border-border px-5 py-4 flex gap-3 items-center flex-wrap">
          <Link
            href={buildAdminPurchaseBillPrintRoute(bill.id)}
            className="h-9 rounded-xl border border-amber-300 bg-amber-50 px-4 text-sm font-medium text-amber-900 hover:bg-amber-100"
          >
            PDF / Print
          </Link>
          {bill.status === "DRAFT" ? (
            <button onClick={() => setPostConfirm(true)} className="h-9 rounded-xl border border-green-600 bg-green-600 px-4 text-sm font-semibold text-white hover:bg-green-700">
              Post Bill → Accounting
            </button>
          ) : null}
          <button onClick={onClose} className="ml-auto h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted">Close</button>
        </div>
      </aside>
      {postConfirm ? (
        <ProcurementConfirmDialog
          title="Post Vendor Bill"
          description={`Post ${bill.bill_no} (${rupees(bill.grand_total)}) to accounting? This creates a payable journal entry and cannot be undone.`}
          confirmLabel="Post Bill"
          onConfirm={handlePost}
          onCancel={() => setPostConfirm(false)}
        />
      ) : null}
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function AdminPurchaseBillsPage() {
  const searchParams = useSearchParams();
  const initialSearch = searchParams.get("search") || "";
  const prefillVendor = searchParams.get("vendor") || "";
  const prefillItem = Number(searchParams.get("item") || 0) || 0;
  const prefillRate = searchParams.get("rate") || "";
  
  const [rows, setRows] = useState<VendorBill[]>([]);
  const [accountingBills, setAccountingBills] = useState<AccountingPurchaseBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [vendors, setVendors] = useState<VendorLite[]>([]);
  const [receipts, setReceipts] = useState<GoodsReceipt[]>([]);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [showCreate, setShowCreate] = useState(Boolean(prefillVendor || prefillItem));
  const [selected, setSelected] = useState<VendorBill | null>(null);
  const [selectedAccountingBill, setSelectedAccountingBill] = useState<AccountingPurchaseBill | null>(null);
  const [search, setSearch] = useState(initialSearch);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [billRes, accBillRes, vendorRes, grRes, itemRes, locRes] = await Promise.allSettled([
        listVendorBills(search ? { search } : undefined),
        listPurchaseBills(search ? { search } : undefined),
        listVendorsLite({ page_size: 200, is_active: true }),
        listGoodsReceipts({ status: "RECEIVED", page_size: 200 }),
        listInventoryItems({ is_active: true, page_size: 500 }),
        listStockLocations({ is_active: 1, page_size: 100 }),
      ]);
      if (billRes.status === "fulfilled") setRows(billRes.value.results);
      else if (accBillRes.status !== "fulfilled") setError("Failed to load purchase bills.");
      if (accBillRes.status === "fulfilled") setAccountingBills(accBillRes.value.results);
      if (vendorRes.status === "fulfilled") setVendors(vendorRes.value.results);
      if (grRes.status === "fulfilled") setReceipts(grRes.value.results);
      if (itemRes.status === "fulfilled") setItems(itemRes.value.results);
      if (locRes.status === "fulfilled") setLocations(locRes.value.results);
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => { void load(); }, [load]);

  function handleSaved(bill: VendorBill) {
    setRows((prev) => [bill, ...prev]);
    setShowCreate(false);
  }

  function handlePosted(bill: VendorBill) {
    setRows((prev) => prev.map((r) => (r.id === bill.id ? bill : r)));
    setSelected(bill);
  }

  return (
    <ERPPageShell
      eyebrow="Purchases & Vendors"
      title="Vendor Bills"
      subtitle="Post vendor bills to accounting. Creates a payable journal entry via account mappings."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Purchases", href: ROUTES.admin.purchases },
        { label: "Vendor Bills" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
      stats={[
        { label: "Purchase Bills", value: loading ? "—" : rows.length + accountingBills.length, tone: "info" },
        {
          label: "Draft / Unposted",
          value: loading
            ? "—"
            : rows.filter(r => r.status === "DRAFT").length +
              accountingBills.filter(r => r.status === "DRAFT" || r.status === "APPROVED").length,
          tone:
            !loading &&
            rows.filter(r => r.status === "DRAFT").length +
              accountingBills.filter(r => r.status === "DRAFT" || r.status === "APPROVED").length >
              0
              ? "warning"
              : "success",
        },
        {
          label: "Posted",
          value: loading
            ? "—"
            : rows.filter(r => r.status === "POSTED").length +
              accountingBills.filter(r => r.status === "POSTED").length,
          tone: "success",
        },
        {
          label: "Posted Value",
          value: loading
            ? "—"
            : `₹${(
                rows.filter(r => r.status === "POSTED").reduce((s, r) => s + Number(r.grand_total || 0), 0) +
                accountingBills.filter(r => r.status === "POSTED").reduce((s, r) => s + Number(r.grand_total || 0), 0)
              ).toLocaleString("en-IN")}`,
          tone: "default",
        },
      ]}
    >
      <div className="mb-6 rounded-xl border border-blue-200 bg-blue-50/50 p-4">
        <div className="flex items-start">
          <div className="flex-shrink-0">
            <svg className="h-5 w-5 text-blue-600" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z" clipRule="evenodd" />
            </svg>
          </div>
          <div className="ml-3">
            <h3 className="text-sm font-semibold text-blue-800">Looking for full purchase stock workflow?</h3>
            <div className="mt-1 text-sm text-blue-700">
              <p>Vendor Bills only post accounting journals for existing receipts. To create a purchase bill that automatically moves stock into inventory and creates the journal entry together, use the Accounting Purchase Bills workflow.</p>
            </div>
            <div className="mt-3">
              <Link href={ROUTES.admin.accountingPurchaseBills} className="text-sm font-bold text-blue-800 hover:text-blue-900 underline">
                Go to Accounting Purchase Bills →
              </Link>
            </div>
          </div>
        </div>
      </div>

      {accountingBills.length > 0 ? (
        <ERPSectionShell
          title="Accounting Purchase Bills (Stock Inward + Ledger)"
          description="Bills created via the modern Accounting Purchase Bills workflow. Click any row to inspect all purchased items, quantities, and journal details."
          actions={
            <Link
              href={ROUTES.admin.accountingPurchaseBills}
              className="inline-flex h-8 items-center rounded-xl border border-primary bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              + Create Purchase Bill
            </Link>
          }
        >
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">Bill No</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Vendor</th>
                  <th className="px-4 py-3">Items Bought</th>
                  <th className="px-4 py-3">Grand Total</th>
                  <th className="px-4 py-3">Journal</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Documents</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {accountingBills.map((bill) => {
                  const { lineCount, totalQty, previewText } = summarizePurchaseBillItems(bill);
                  return (
                    <tr
                      key={`acc-${bill.id}`}
                      onClick={() => setSelectedAccountingBill(bill)}
                      className="cursor-pointer hover:bg-muted/40 transition-colors"
                    >
                      <td className="px-4 py-3 font-medium text-primary">{bill.bill_no}</td>
                      <td className="px-4 py-3">{fmt(bill.bill_date)}</td>
                      <td className="px-4 py-3">{bill.vendor_name ?? "—"}</td>
                      <td className="px-4 py-3">
                        <div className="text-xs font-semibold text-foreground">
                          {lineCount} item{lineCount === 1 ? "" : "s"} · {totalQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} qty
                        </div>
                        <div className="max-w-[220px] truncate text-[11px] text-muted-foreground" title={previewText}>
                          {previewText}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium">{rupees(bill.grand_total)}</td>
                      <td className="px-4 py-3 font-mono text-xs text-muted-foreground">{bill.posted_journal_entry_no || "—"}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${bill.status === "POSTED" ? "bg-green-50 text-green-700" : bill.status === "APPROVED" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700"}`}>
                          {bill.status}
                        </span>
                      </td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedAccountingBill(bill)}
                            className="inline-flex h-7 items-center rounded-lg border border-primary/40 bg-primary/10 px-3 text-[11px] font-semibold text-primary hover:bg-primary/20 cursor-pointer"
                          >
                            View Bill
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
        title="Vendor Bills (Against Goods Receipts)"
        description="Posting uses system account mappings. Finance blockers returned by the backend are shown in the detail drawer."
        actions={<button onClick={() => setShowCreate(true)} className="h-8 rounded-xl border border-primary bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90">+ New Bill</button>}
      >
        {loading ? <ERPLoadingState label="Loading vendor bills…" /> : null}
        {!loading && error ? <ERPErrorState title="Load error" description={error} onRetry={() => void load()} /> : null}

        {showCreate ? (
          <div className="mb-6 rounded-xl border border-border bg-card p-5">
            <h3 className="mb-4 text-sm font-semibold text-foreground">New Vendor Bill</h3>
            <CreateBillForm
              vendors={vendors}
              receipts={receipts}
              items={items}
              locations={locations}
              initialVendorId={prefillVendor}
              initialItemId={prefillItem}
              initialRate={prefillRate}
              onSaved={handleSaved}
              onCancel={() => setShowCreate(false)}
            />
          </div>
        ) : null}

        {!loading && !error && rows.length === 0 && !showCreate ? (
          <ERPEmptyState title="No vendor bills" description="Create a vendor bill against a posted goods receipt." />
        ) : null}

        {!loading && !error && rows.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">Bill No</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Vendor</th>
                  <th className="px-4 py-3">Grand Total</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Documents</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((bill) => (
                  <tr key={bill.id} onClick={() => setSelected(bill)} className="cursor-pointer hover:bg-muted/40 transition-colors">
                    <td className="px-4 py-3 font-medium text-primary">{bill.bill_no}</td>
                    <td className="px-4 py-3">{fmt(bill.bill_date)}</td>
                    <td className="px-4 py-3">{bill.vendor_name ?? "—"}</td>
                    <td className="px-4 py-3 font-medium">{rupees(bill.grand_total)}</td>
                    <td className="px-4 py-3">{statusBadge(bill.status)}</td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      <Link
                        href={buildAdminPurchaseBillPrintRoute(bill.id)}
                        className="inline-flex h-7 items-center rounded-lg border border-amber-300 bg-amber-50 px-3 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
                      >
                        PDF / Print
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </ERPSectionShell>

      {selected ? (
        <BillDetailDrawer bill={selected} onPosted={handlePosted} onClose={() => setSelected(null)} />
      ) : null}

      {selectedAccountingBill ? (
        <AccountingPurchaseBillDetailDrawer
          bill={selectedAccountingBill}
          onClose={() => setSelectedAccountingBill(null)}
        />
      ) : null}
    </ERPPageShell>
  );
}

