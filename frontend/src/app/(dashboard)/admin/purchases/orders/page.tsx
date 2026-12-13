"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";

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
import VendorCatalogQuickPickStrip from "@/components/vendors/VendorCatalogQuickPickStrip";
import { useWorkflowLauncher } from "@/components/workflows/WorkflowProvider";
import { ROUTES } from "@/lib/routes";
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  listInventoryItems,
  listPurchaseOrders,
  listVendorsLite,
  type InventoryItem,
  type ParentVariantOption,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type VendorLite,
} from "@/services/inventory";

function statusBadge(s: PurchaseOrder["status"]) {
  const map: Record<PurchaseOrder["status"], string> = {
    DRAFT: "bg-blue-50 text-blue-700",
    SENT: "bg-indigo-50 text-indigo-700",
    PARTIALLY_RECEIVED: "bg-amber-50 text-amber-700",
    RECEIVED: "bg-green-50 text-green-700",
    BILLED: "bg-purple-50 text-purple-700",
    CANCELLED: "bg-gray-100 text-muted-foreground",
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${map[s] ?? ""}`}>
      {s.replace(/_/g, " ")}
    </span>
  );
}

function fmt(d?: string | null) {
  if (!d) return "—";
  try { return new Date(d).toLocaleDateString("en-IN"); } catch { return d; }
}

function EmptyLine(): PurchaseOrderLine {
  return { inventory_item: 0, quantity: "1", unit_cost: "0.00", tax_amount: "0.00" };
}

const purchaseOrderSchema = z.object({
  vendorId: z.string().min(1, "Vendor is required."),
  poDate: z.string().min(1, "Date is required."),
  expectedDate: z.string().optional().default(""),
  notes: z.string().optional().default(""),
});
type PurchaseOrderFormValues = z.infer<typeof purchaseOrderSchema>;

// ── Create PO form ────────────────────────────────────────────────────────────
interface CreatePOFormProps {
  vendors: VendorLite[];
  items: InventoryItem[];
  initialVendorId?: string;
  initialItemId?: number;
  initialRate?: string;
  onSaved: (po: PurchaseOrder) => void;
  onCancel: () => void;
}
function CreatePOForm({ vendors, items, initialVendorId = "", initialItemId = 0, initialRate = "", onSaved, onCancel }: CreatePOFormProps) {
  let workflowLauncher: ReturnType<typeof useWorkflowLauncher> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    workflowLauncher = useWorkflowLauncher();
  } catch {
    workflowLauncher = null;
  }
  const today = new Date().toISOString().slice(0, 10);
  const {
    register,
    handleSubmit: rhfHandleSubmit,
    watch,
    formState: { errors: formErrors },
  } = useForm<PurchaseOrderFormValues>({
    resolver: zodResolver(purchaseOrderSchema),
    mode: "onBlur",
    defaultValues: { vendorId: initialVendorId, poDate: today, expectedDate: "", notes: "" },
  });
  const selectedVendorIdNum = Number(watch("vendorId") || 0) || null;
  const [lines, setLines] = useState<PurchaseOrderLine[]>(() =>
    initialItemId
      ? [
          {
            inventory_item: initialItemId,
            quantity: "1",
            unit_cost: initialRate || "0.00",
            tax_amount: "0.00",
          },
        ]
      : [EmptyLine()]
  );
  const [openAccLineIdx, setOpenAccLineIdx] = useState<number | null>(null);
  const [lineItemsMap, setLineItemsMap] = useState<Record<number, InventoryItem>>({});
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function setLine(i: number, patch: Partial<PurchaseOrderLine>) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  }
  function addLine() { setLines((prev) => [...prev, EmptyLine()]); }
  function removeLine(i: number) { setLines((prev) => prev.filter((_, idx) => idx !== i)); }

  async function onSubmit(values: PurchaseOrderFormValues) {
    const errs: Record<string, string> = {};
    const validLines = lines.filter((l) => l.inventory_item);
    if (!validLines.length) errs.lines = "At least one line item is required.";
    validLines.forEach((l: PurchaseOrderLine, i: number) => {
      if (parseFloat(l.quantity) <= 0) errs[`qty_${i}`] = "Quantity must be > 0.";
      if (parseFloat(l.unit_cost) < 0) errs[`cost_${i}`] = "Unit cost cannot be negative.";
    });
    if (Object.keys(errs).length) { setErrors(errs); return; }
    setErrors({});
    setBusy(true);
    try {
      const po = await createPurchaseOrder({
        vendor: Number(values.vendorId),
        po_date: values.poDate,
        expected_date: values.expectedDate || null,
        notes: values.notes ?? "",
        lines: validLines.map((l) => ({
          inventory_item: Number(l.inventory_item),
          description: l.description ?? "",
          quantity: l.quantity,
          unit_cost: l.unit_cost,
          tax_amount: l.tax_amount ?? "0.00",
        })),
      });
      onSaved(po);
    } catch (err: unknown) {
      const detail = (err as { body?: { detail?: string; lines?: string } })?.body;
      setErrors({ submit: detail?.detail ?? detail?.lines ?? "Failed to create purchase order." });
    } finally {
      setBusy(false);
    }
  }

  const inputCls = "h-9 w-full rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";

  return (
    <form onSubmit={(e) => void rhfHandleSubmit(onSubmit)(e)} className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="f-vendor" className="mb-1 block text-xs font-medium text-muted-foreground">Vendor *</label>
          <select id="f-vendor" {...register("vendorId")} className={inputCls}>
            <option value="">— Select vendor —</option>
            {vendors.filter((v) => v.is_active).map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
          {formErrors.vendorId ? <p className="mt-0.5 text-[10px] text-red-600">{formErrors.vendorId.message}</p> : null}
        </div>
        <div>
          <label htmlFor="f-po-date" className="mb-1 block text-xs font-medium text-muted-foreground">PO Date *</label>
          <input id="f-po-date" type="date" {...register("poDate")} className={inputCls} />
          {formErrors.poDate ? <p className="mt-0.5 text-[10px] text-red-600">{formErrors.poDate.message}</p> : null}
        </div>
        <div>
          <label htmlFor="f-expected-delivery" className="mb-1 block text-xs font-medium text-muted-foreground">Expected Delivery</label>
          <input id="f-expected-delivery" type="date" {...register("expectedDate")} className={inputCls} />
        </div>
        <div>
          <label htmlFor="f-notes" className="mb-1 block text-xs font-medium text-muted-foreground">Notes</label>
          <input id="f-notes" type="text" {...register("notes")} className={inputCls} placeholder="Optional" />
        </div>
      </div>

      <VendorCatalogQuickPickStrip
        vendorId={selectedVendorIdNum}
        onPickItem={({ inventoryItemId, productName, unitCost }) => {
          setLines((prev) => {
            const existingIdx = prev.findIndex((ln) => ln.inventory_item === inventoryItemId);
            if (existingIdx >= 0) {
              return prev.map((ln, idx) =>
                idx === existingIdx
                  ? { ...ln, quantity: String(Number(ln.quantity || 0) + 1), unit_cost: Number(ln.unit_cost || 0) > 0 ? ln.unit_cost : unitCost }
                  : ln
              );
            }
            const emptyIdx = prev.findIndex((ln) => !ln.inventory_item);
            const newLine: PurchaseOrderLine = {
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
            <p className="text-xs font-semibold text-foreground">Line Items</p>
            {workflowLauncher ? (
              <button
                type="button"
                onClick={() => workflowLauncher?.openWorkflow("admin.createProduct")}
                className="text-[11px] font-semibold text-primary hover:underline"
                title="Create product in PIM drawer without leaving this PO"
              >
                + New Product (Drawer)
              </button>
            ) : null}
          </div>
          <button type="button" onClick={addLine} className="h-7 rounded-lg border border-border px-3 text-[11px] font-medium hover:bg-muted">
            + Add Line
          </button>
        </div>
        {errors.lines ? <p className="mb-1 text-[10px] text-red-600">{errors.lines}</p> : null}
        <div className="space-y-2">
          {lines.map((line, i) => {
            const resolvedItem = lineItemsMap[line.inventory_item] || items.find((it) => it.id === line.inventory_item);
            return (
              <div key={i} className="space-y-1.5">
                <div className="grid grid-cols-1 gap-2 items-center sm:grid-cols-[1fr_80px_90px_80px_32px]">
                  <SearchableItemSelect
                    value={line.inventory_item}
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
                        if (it.stock_item_type === "FINISHED_GOOD") setOpenAccLineIdx(i);
                      }
                    }}
                  />
                  <input
                    type="number"
                    min="0.001"
                    step="0.001"
                    placeholder="Qty"
                    value={line.quantity}
                    onChange={(e) => setLine(i, { quantity: e.target.value })}
                    className={inputCls}
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Unit cost"
                    value={line.unit_cost}
                    onChange={(e) => setLine(i, { unit_cost: e.target.value })}
                    className={inputCls}
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Tax"
                    value={line.tax_amount ?? ""}
                    onChange={(e) => setLine(i, { tax_amount: e.target.value })}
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
                          parentQuantity={Math.max(1, Number(line.quantity || 1))}
                          onSwitchParentVariant={(pv: ParentVariantOption) => {
                            const nextCost = Number(pv.purchase_unit_cost || 0) > 0
                              ? Number(pv.purchase_unit_cost).toFixed(2)
                              : Number(pv.standard_unit_cost || 0).toFixed(2);
                            setLine(i, { inventory_item: pv.inventory_item_id, description: pv.name, unit_cost: nextCost });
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
                                const newLine: PurchaseOrderLine = {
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
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-1 text-[10px] text-muted-foreground">Columns: Item · Qty · Unit Cost · Tax</p>
      </div>

      {errors.submit ? <p className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">{errors.submit}</p> : null}

      <div className="flex justify-end gap-3 pt-2">
        <button type="button" onClick={onCancel} className="h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted">Cancel</button>
        <button type="submit" disabled={busy} className="h-9 rounded-xl border border-primary bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? "Creating…" : "Create PO"}
        </button>
      </div>
    </form>
  );
}

// ── Detail drawer ─────────────────────────────────────────────────────────────
interface DetailDrawerProps {
  po: PurchaseOrder;
  onCancelled: (po: PurchaseOrder) => void;
  onClose: () => void;
}
function PODetailDrawer({ po, onCancelled, onClose }: DetailDrawerProps) {
  const [cancelConfirm, setCancelConfirm] = useState(false);

  async function handleCancel() {
    const result = await cancelPurchaseOrder(po.id);
    onCancelled(result.purchase_order);
    setCancelConfirm(false);
  }

  const canCancel = po.status === "DRAFT";
  const lineTotal = po.lines.reduce((sum: number, l: PurchaseOrderLine) => sum + parseFloat(l.unit_cost) * parseFloat(l.quantity), 0);

  return (
    <div className="fixed inset-0 z-[70] flex justify-end">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <aside className="relative z-10 flex h-[100dvh] w-full max-w-lg flex-col bg-card pb-[env(safe-area-inset-bottom,0px)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <p className="text-xs text-muted-foreground">Purchase Order</p>
            <h2 className="text-lg font-semibold text-foreground">{po.po_no}</h2>
          </div>
          <button onClick={onClose} className="h-8 w-8 rounded-lg border border-border hover:bg-muted">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div><p className="text-[10px] text-muted-foreground">Status</p>{statusBadge(po.status)}</div>
            <div><p className="text-[10px] text-muted-foreground">Vendor</p><p className="font-medium">{po.vendor_name ?? `#${po.vendor}`}</p></div>
            <div><p className="text-[10px] text-muted-foreground">PO Date</p><p>{fmt(po.po_date)}</p></div>
            <div><p className="text-[10px] text-muted-foreground">Expected</p><p>{fmt(po.expected_date)}</p></div>
            {po.stock_location_name ? <div><p className="text-[10px] text-muted-foreground">Stock Location</p><p>{po.stock_location_name}</p></div> : null}
            {po.notes ? <div className="sm:col-span-2"><p className="text-[10px] text-muted-foreground">Notes</p><p className="whitespace-pre-wrap">{po.notes}</p></div> : null}
          </div>

          <div>
            <p className="mb-2 text-xs font-semibold text-foreground">Line Items</p>
            {po.lines.length === 0 ? (
              <p className="text-xs text-muted-foreground">No lines recorded.</p>
            ) : (
              <div className="ops-table-scroll max-w-full overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr><th className="py-1 pr-3">Item</th><th className="py-1 pr-3">Qty</th><th className="py-1 pr-3">Unit Cost</th><th className="py-1">Tax</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {po.lines.map((l: PurchaseOrderLine, i: number) => (
                    <tr key={l.id ?? i}>
                      <td className="py-1.5 pr-3">{l.inventory_item_product_name ?? `Item #${l.inventory_item}`}</td>
                      <td className="py-1.5 pr-3">{l.quantity}</td>
                      <td className="py-1.5 pr-3">₹{parseFloat(l.unit_cost).toFixed(2)}</td>
                      <td className="py-1.5">₹{parseFloat(l.tax_amount ?? "0").toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
            <p className="mt-2 text-right text-xs font-semibold text-foreground">Subtotal: ₹{lineTotal.toFixed(2)}</p>
          </div>
        </div>

        <div className="border-t border-border px-5 py-4 flex gap-3">
          {canCancel ? (
            <button
              onClick={() => setCancelConfirm(true)}
              className="h-9 rounded-xl border border-red-300 bg-red-50 px-4 text-sm font-semibold text-red-700 hover:bg-red-100"
            >
              Cancel PO
            </button>
          ) : (
            <span className="text-xs text-muted-foreground italic">Cancel only available in DRAFT state.</span>
          )}
          <button onClick={onClose} className="ml-auto h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted">Close</button>
        </div>
      </aside>
      {cancelConfirm ? (
        <ProcurementConfirmDialog
          title="Cancel Purchase Order"
          description={`Cancel PO ${po.po_no}? This action cannot be undone.`}
          confirmLabel="Yes, Cancel PO"
          confirmTone="danger"
          onConfirm={handleCancel}
          onCancel={() => setCancelConfirm(false)}
        />
      ) : null}
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function AdminPurchaseOrdersPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [rows, setRows] = useState<PurchaseOrder[]>([]);
  const [directBills, setDirectBills] = useState<AccountingPurchaseBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [vendors, setVendors] = useState<VendorLite[]>([]);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const prefillVendor = searchParams.get("vendor") || "";
  const prefillItem = Number(searchParams.get("item") || 0) || 0;
  const prefillRate = searchParams.get("rate") || "";
  const [showCreate, setShowCreate] = useState(Boolean(prefillVendor || prefillItem));
  const [selected, setSelected] = useState<PurchaseOrder | null>(null);
  const [selectedDirectBill, setSelectedDirectBill] = useState<AccountingPurchaseBill | null>(null);

  // Restore drawer from ?id= query param
  useEffect(() => {
    const id = searchParams.get("id");
    if (id && rows.length > 0) {
      const found = rows.find((r) => String(r.id) === id);
      if (found) setSelected(found);
    }
  }, [searchParams, rows]);

  function openDrawer(po: PurchaseOrder) {
    setSelected(po);
    router.replace(`?id=${po.id}`, { scroll: false });
  }

  function closeDrawer() {
    setSelected(null);
    router.replace("?", { scroll: false });
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const search = searchParams.get("search") || undefined;
      const [poRes, billRes, vendorRes, itemRes] = await Promise.allSettled([
        listPurchaseOrders(search ? { search } : undefined),
        listPurchaseBills(search ? { search } : undefined),
        listVendorsLite(),
        listInventoryItems({ is_active: true, page_size: 500 }),
      ]);
      if (poRes.status === "fulfilled") setRows(poRes.value.results);
      else if (billRes.status !== "fulfilled") setError("Failed to load purchase orders.");
      if (billRes.status === "fulfilled") setDirectBills(billRes.value.results);
      if (vendorRes.status === "fulfilled") setVendors(vendorRes.value.results);
      if (itemRes.status === "fulfilled") setItems(itemRes.value.results);
    } finally {
      setLoading(false);
    }
  }, [searchParams]);

  useEffect(() => { void load(); }, [load]);

  function handleSaved(po: PurchaseOrder) {
    setRows((prev) => [po, ...prev]);
    setShowCreate(false);
  }

  function handleCancelled(po: PurchaseOrder) {
    setRows((prev) => prev.map((r) => (r.id === po.id ? po : r)));
    setSelected(po);
  }

  return (
    <ERPPageShell
      eyebrow="Purchases & Vendors"
      title="Purchase Orders"
      subtitle="Create and manage purchase orders. Cancel is only available in Draft state."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Purchases", href: ROUTES.admin.purchases },
        { label: "Purchase Orders" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
      stats={[
        { label: "Purchase Orders", value: loading ? "—" : rows.length, tone: "info" },
        { label: "Draft", value: loading ? "—" : rows.filter(r => r.status === "DRAFT").length, tone: "default" },
        { label: "Awaiting Receipt", value: loading ? "—" : rows.filter(r => r.status === "SENT" || r.status === "PARTIALLY_RECEIVED").length, tone: !loading && rows.filter(r => r.status === "SENT" || r.status === "PARTIALLY_RECEIVED").length > 0 ? "warning" : "success" },
        { label: "Received / Direct Billed", value: loading ? "—" : rows.filter(r => r.status === "RECEIVED" || r.status === "BILLED").length + directBills.filter(b => b.status === "POSTED").length, tone: "success" },
      ]}
    >
      {directBills.length > 0 ? (
        <ERPSectionShell
          title="Direct Vendor Purchases (Accounting Purchase Bills)"
          description="Purchases entered directly via Accounting Purchase Bills (without a separate PO). Click any row to view all bought items, quantities, and bill totals."
          actions={
            <Link
              href={ROUTES.admin.accountingPurchaseBills}
              className="inline-flex h-8 items-center rounded-xl border border-primary bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              + New Accounting Purchase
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
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {directBills.map((bill) => {
                  const { lineCount, totalQty, previewText } = summarizePurchaseBillItems(bill);
                  return (
                    <tr
                      key={`direct-po-${bill.id}`}
                      onClick={() => setSelectedDirectBill(bill)}
                      className="cursor-pointer hover:bg-muted/40 transition-colors"
                    >
                      <td className="px-4 py-3 font-medium text-primary">{bill.bill_no}</td>
                      <td className="px-4 py-3">{fmt(bill.bill_date)}</td>
                      <td className="px-4 py-3">{bill.vendor_name ?? `#${bill.vendor}`}</td>
                      <td className="px-4 py-3">
                        <div className="text-xs font-semibold text-foreground">
                          {lineCount} item{lineCount === 1 ? "" : "s"} · {totalQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} qty
                        </div>
                        <div className="max-w-[220px] truncate text-[11px] text-muted-foreground" title={previewText}>
                          {previewText}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium">₹{Number(bill.grand_total || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td className="px-4 py-3">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${bill.status === "POSTED" ? "bg-green-50 text-green-700" : bill.status === "APPROVED" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700"}`}>
                          {bill.status === "POSTED" ? "BILLED / RECEIVED" : bill.status}
                        </span>
                      </td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedDirectBill(bill)}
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
        title="Purchase Orders (Formal PO Workflow)"
        description="Click a row to view details and actions."
        actions={<button onClick={() => setShowCreate(true)} className="h-8 rounded-xl border border-primary bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90">+ New PO</button>}
      >
        {loading ? <ERPLoadingState label="Loading purchase orders…" /> : null}
        {!loading && error ? <ERPErrorState title="Load error" description={error} onRetry={() => void load()} /> : null}

        {showCreate ? (
          <div className="mb-6 rounded-xl border border-border bg-card p-5">
            <h3 className="mb-4 text-sm font-semibold text-foreground">New Purchase Order</h3>
            <CreatePOForm
              vendors={vendors}
              items={items}
              initialVendorId={prefillVendor}
              initialItemId={prefillItem}
              initialRate={prefillRate}
              onSaved={handleSaved}
              onCancel={() => setShowCreate(false)}
            />
          </div>
        ) : null}

        {!loading && !error && rows.length === 0 && !showCreate ? (
          <ERPEmptyState title="No purchase orders" description="Create the first purchase order." />
        ) : null}

        {!loading && !error && rows.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">PO No</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Vendor</th>
                  <th className="px-4 py-3">Expected</th>
                  <th className="px-4 py-3">Lines</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((po) => (
                  <tr
                    key={po.id}
                    onClick={() => openDrawer(po)}
                    className="cursor-pointer hover:bg-muted/40 transition-colors"
                  >
                    <td className="px-4 py-3 font-medium text-primary">{po.po_no}</td>
                    <td className="px-4 py-3">{fmt(po.po_date)}</td>
                    <td className="px-4 py-3">{po.vendor_name ?? `#${po.vendor}`}</td>
                    <td className="px-4 py-3 text-muted-foreground">{fmt(po.expected_date)}</td>
                    <td className="px-4 py-3 text-muted-foreground">{po.lines?.length ?? 0}</td>
                    <td className="px-4 py-3">{statusBadge(po.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </ERPSectionShell>

      {selected ? (
        <PODetailDrawer
          po={selected}
          onCancelled={handleCancelled}
          onClose={closeDrawer}
        />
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
