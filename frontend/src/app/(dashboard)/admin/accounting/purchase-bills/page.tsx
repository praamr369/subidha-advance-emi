"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";

import type { EnterpriseColumnDef } from "@/components/enterprise/columns";
import EnterpriseDataTable from "@/components/enterprise/EnterpriseDataTable";
import AccountingPurchaseBillDetailDrawer, {
  summarizePurchaseBillItems,
} from "@/components/accounting/AccountingPurchaseBillDetailDrawer";
import { buildAdminPurchaseBillPrintRoute } from "@/lib/route-builders";
import {
  AccountingNotice,
  AccountingRefreshButton,
  accountingDate,
  accountingErrorMessage,
  accountingFieldClassName,
  accountingMoney,
} from "@/components/accounting/shared";
import { ACCOUNTING_REGISTER_DIRECTORY_GROUPS } from "@/components/admin/control-center/businessControlDirectories";
import { WorkspaceDirectory } from "@/components/admin/control-center/WorkspaceDirectory";
import ConfirmActionButton from "@/components/ui/ConfirmActionButton";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { WorkspaceSection } from "@/components/ui/workspace";
import { ROUTES } from "@/lib/routes";
import VendorPayablesToggle from "@/components/vendors/VendorPayablesToggle";
import AccessorySelectionPanel, { type AccessorySelectionResult } from "@/components/inventory/AccessorySelectionPanel";
import SearchableItemSelect from "@/components/inventory/SearchableItemSelect";
import VendorCatalogQuickPickStrip from "@/components/vendors/VendorCatalogQuickPickStrip";
import type { InventoryItem, ParentVariantOption, StockLocation, VendorBill } from "@/services/inventory";
import { listInventoryItems, listStockLocations, listVendorBills } from "@/services/inventory";
import type {
  AccountingPurchaseBill,
  AccountingPurchaseBillLine,
  FinanceAccount,
  Vendor,
} from "@/services/accounting";
import {
  approvePurchaseBill,
  cancelPurchaseBill,
  createPurchaseBill,
  listFinanceAccounts,
  listPurchaseBills,
  listVendors,
  postPurchaseBill,
  updatePurchaseBill,
} from "@/services/accounting";
import { getComplianceTaxProfile } from "@/services/compliance";
import type { BusinessTaxMode } from "@/types/compliance";

type PurchaseLineForm = {
  line_type: "GOODS" | "SERVICE";
  inventory_item: string;
  description: string;
  quantity: string;
  unit_cost: string;
  tax_amount: string;
};

type PurchaseBillForm = {
  bill_no: string;
  bill_date: string;
  vendor: string;
  tax_mode: "GST" | "NON_GST";
  stock_location: string;
  finance_account: string;
  notes: string;
  lines: PurchaseLineForm[];
};

function blankLine(lineType: "GOODS" | "SERVICE" = "GOODS"): PurchaseLineForm {
  return {
    line_type: lineType,
    inventory_item: "",
    description: lineType === "SERVICE" ? "Van Fare / Transport Charge" : "",
    quantity: "1.000",
    unit_cost: "0.00",
    tax_amount: "0.00",
  };
}

function emptyForm(): PurchaseBillForm {
  return {
    bill_no: "",
    bill_date: new Date().toISOString().slice(0, 10),
    vendor: "",
    tax_mode: "NON_GST",
    stock_location: "",
    finance_account: "",
    notes: "",
    lines: [blankLine()],
  };
}

function lineTaxableValue(line: PurchaseLineForm): number {
  return Number(line.quantity || 0) * Number(line.unit_cost || 0);
}

function lineTotal(line: PurchaseLineForm, taxMode: PurchaseBillForm["tax_mode"]): number {
  const taxableValue = lineTaxableValue(line);
  return taxableValue + (taxMode === "GST" ? Number(line.tax_amount || 0) : 0);
}

function toLineForm(line: AccountingPurchaseBillLine): PurchaseLineForm {
  const lineType =
    line.line_type === "SERVICE" || !line.inventory_item ? "SERVICE" : "GOODS";
  return {
    line_type: lineType,
    inventory_item: line.inventory_item ? String(line.inventory_item) : "",
    description: line.description ?? "",
    quantity: line.quantity,
    unit_cost: line.unit_cost,
    tax_amount: line.tax_amount ?? "0.00",
  };
}

export default function AccountingPurchaseBillsPage() {
  const searchParams = useSearchParams();
  const prefillVendor = searchParams.get("vendor") || "";
  const prefillItem = searchParams.get("item") || "";
  const prefillRate = searchParams.get("rate") || "";

  const [rows, setRows] = useState<AccountingPurchaseBill[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);
  const [legacyBills, setLegacyBills] = useState<VendorBill[]>([]);
  const [selectedBillId, setSelectedBillId] = useState<number | null>(null);
  const [form, setForm] = useState<PurchaseBillForm>(() => ({
    ...emptyForm(),
    vendor: prefillVendor,
    lines: prefillItem
      ? [
          {
            line_type: "GOODS",
            inventory_item: prefillItem,
            description: "",
            quantity: "1.000",
            unit_cost: prefillRate || "0.00",
            tax_amount: "0.00",
          },
        ]
      : [blankLine()],
  }));
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeTaxMode, setActiveTaxMode] = useState<BusinessTaxMode>("GST_UNREGISTERED");
  const [openAccLineIdx, setOpenAccLineIdx] = useState<number | null>(null);
  const [viewingBill, setViewingBill] = useState<AccountingPurchaseBill | null>(null);

  const purchaseBillsQuery = useQuery({
    queryKey: ["accounting", "purchase-bills"],
    queryFn: () => listPurchaseBills(),
  });

  const lookupsQuery = useQuery({
    queryKey: ["accounting", "purchase-bills", "lookups"],
    queryFn: async () => {
      const [
        vendorResult,
        financeResult,
        locationResult,
        itemResult,
        complianceResult,
        legacyBillsResult,
      ] = await Promise.allSettled([
        listVendors({ is_active: 1 }),
        listFinanceAccounts({ is_active: 1 }),
        listStockLocations({ is_active: 1 }),
        listInventoryItems({ is_active: 1, stock_tracking_enabled: 1, page_size: 500 }),
        getComplianceTaxProfile(),
        listVendorBills({ page_size: 100 }),
      ]);

      const failedLookups: string[] = [];
      if (vendorResult.status === "rejected") failedLookups.push("vendors");
      if (financeResult.status === "rejected") failedLookups.push("finance accounts");
      if (locationResult.status === "rejected") failedLookups.push("stock locations");
      if (itemResult.status === "rejected") failedLookups.push("inventory items");
      if (complianceResult.status === "rejected") failedLookups.push("tax profile");
      if (legacyBillsResult.status === "rejected") failedLookups.push("legacy vendor bills");

      return {
        vendors: vendorResult.status === "fulfilled" ? (vendorResult.value?.results ?? []) : null,
        financeAccounts: financeResult.status === "fulfilled" ? (financeResult.value?.results ?? []) : null,
        locations: locationResult.status === "fulfilled" ? (locationResult.value?.results ?? []) : null,
        inventoryItems: itemResult.status === "fulfilled" ? (itemResult.value?.results ?? []) : null,
        taxMode: complianceResult.status === "fulfilled" ? (complianceResult.value?.active?.mode ?? null) : null,
        legacyBills: legacyBillsResult.status === "fulfilled" ? (legacyBillsResult.value?.results ?? []) : null,
        lookupWarning:
          failedLookups.length > 0
            ? `Some lookup lists failed to load (${failedLookups.join(", ")}). Purchase Register remains available; use Refresh or item search as needed.`
            : null,
      };
    },
  });

  const loading = purchaseBillsQuery.isLoading;
  const refreshing =
    (purchaseBillsQuery.isRefetching && !purchaseBillsQuery.isLoading) ||
    (lookupsQuery.isRefetching && !lookupsQuery.isLoading);
  const registerError = purchaseBillsQuery.error
    ? accountingErrorMessage(purchaseBillsQuery.error, "Failed to load purchase bills.")
    : null;
  const lookupWarning = lookupsQuery.data?.lookupWarning ?? null;
  const error = registerError || actionError;

  useEffect(() => {
    if (purchaseBillsQuery.data) {
      setRows(Array.isArray(purchaseBillsQuery.data.results) ? purchaseBillsQuery.data.results : []);
      setActionError(null);
    }
  }, [purchaseBillsQuery.data]);

  useEffect(() => {
    const data = lookupsQuery.data;
    if (!data) return;
    if (data.vendors) setVendors(data.vendors);
    if (data.financeAccounts) setFinanceAccounts(data.financeAccounts);
    if (data.locations) setLocations(data.locations);
    if (data.inventoryItems) setInventoryItems(data.inventoryItems);
    if (data.legacyBills) setLegacyBills(data.legacyBills);
    if (data.taxMode) setActiveTaxMode(data.taxMode);
  }, [lookupsQuery.data]);

  const loadPage = useCallback(async () => {
    await Promise.all([purchaseBillsQuery.refetch(), lookupsQuery.refetch()]);
  }, [purchaseBillsQuery, lookupsQuery]);

  const selectedBill = useMemo(
    () => rows.find((row) => row.id === selectedBillId) ?? null,
    [rows, selectedBillId]
  );
  const isNonGstBusiness = activeTaxMode === "GST_UNREGISTERED";

  const rawMaterialReadyCount = inventoryItems.filter(
    (item) => item.stock_item_type === "RAW_MATERIAL"
  ).length;

  function handleImportLegacy(idString: string) {
    if (!idString) return;
    const legacy = legacyBills.find((b) => String(b.id) === idString);
    if (!legacy) return;
    
    const isGst = Number(legacy.tax_total || 0) > 0;
    
    setForm((current) => ({
      ...current,
      bill_no: legacy.bill_no,
      bill_date: legacy.bill_date,
      vendor: legacy.vendor ? String(legacy.vendor) : current.vendor,
      tax_mode: isGst ? "GST" : "NON_GST",
      notes: legacy.notes || current.notes,
      lines: legacy.lines.map((line) => ({
        line_type: line.line_type === "SERVICE" || !line.inventory_item ? "SERVICE" : "GOODS",
        inventory_item: line.inventory_item ? String(line.inventory_item) : "",
        description: line.description || "",
        quantity: String(line.quantity || "1.000"),
        unit_cost: String(line.unit_cost || "0.00"),
        tax_amount: String(line.tax_amount || "0.00"),
      })),
    }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setActionError(null);
    setNotice(null);
    try {
      const payload = {
        bill_no: form.bill_no,
        bill_date: form.bill_date,
        vendor: Number(form.vendor),
        tax_mode: form.tax_mode,
        stock_location: form.stock_location ? Number(form.stock_location) : null,
        finance_account: form.finance_account ? Number(form.finance_account) : null,
        notes: form.notes,
        lines: form.lines.map((line) => ({
          line_type: line.line_type,
          inventory_item:
            line.line_type === "SERVICE"
              ? null
              : line.inventory_item
                ? Number(line.inventory_item)
                : null,
          description: line.description,
          quantity: line.quantity,
          unit_cost: line.unit_cost,
          tax_amount: form.tax_mode === "GST" ? line.tax_amount : "0.00",
        })),
      };
      if (selectedBill) {
        await updatePurchaseBill(selectedBill.id, payload);
        setNotice(`Purchase bill ${selectedBill.bill_no} updated.`);
      } else {
        await createPurchaseBill(payload);
        setNotice("Purchase bill created.");
      }
      setSelectedBillId(null);
      setForm(emptyForm());
      await loadPage();
    } catch (err) {
      setActionError(accountingErrorMessage(err, "Failed to save purchase bill."));
    } finally {
      setSaving(false);
    }
  }

  function resetForm() {
    setSelectedBillId(null);
    setForm(emptyForm());
    setNotice(null);
    setActionError(null);
  }

  const columns: EnterpriseColumnDef<AccountingPurchaseBill>[] = [
    { key: "bill_date", header: "Date", render: (row) => accountingDate(row.bill_date) },
    { key: "bill_no", header: "Bill" },
    {
      key: "branch_name",
      header: "Branch",
      render: (row) => row.branch_code || row.branch_name || "Primary default",
    },
    { key: "vendor_name", header: "Vendor" },
    {
      key: "items_summary",
      header: "Items",
      render: (row) => {
        const { lineCount, totalQty, previewText } = summarizePurchaseBillItems(row);
        return (
          <div className="min-w-[160px]">
            <div className="text-xs font-semibold text-foreground">
              {lineCount} item{lineCount === 1 ? "" : "s"} · {totalQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} qty
            </div>
            <div className="truncate max-w-[220px] text-[11px] text-muted-foreground" title={previewText}>
              {previewText}
            </div>
          </div>
        );
      },
    },
    { key: "stock_location_name", header: "Inward Location" },
    { key: "status", header: "Status" },
    { key: "grand_total", header: "Grand Total", render: (row) => accountingMoney(row.grand_total) },
    { key: "posted_journal_entry_no", header: "Journal" },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setViewingBill(row)}
            className="rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-xs font-semibold text-primary transition hover:bg-primary/20 cursor-pointer"
          >
            View Bill
          </button>
          <Link
            href={buildAdminPurchaseBillPrintRoute(row.id, "accounting")}
            className="inline-flex items-center rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
          >
            Print
          </Link>
          {row.status === "DRAFT" ? (
            <button
              type="button"
              onClick={() => {
                setSelectedBillId(row.id);
                setForm({
                  bill_no: row.bill_no,
                  bill_date: row.bill_date,
                  vendor: String(row.vendor),
                  tax_mode: row.tax_mode as "GST" | "NON_GST",
                  stock_location: row.stock_location ? String(row.stock_location) : "",
                  finance_account: row.finance_account ? String(row.finance_account) : "",
                  notes: row.notes ?? "",
                  lines: row.lines?.length ? row.lines.map(toLineForm) : [blankLine()],
                });
                setNotice(null);
                setActionError(null);
              }}
              className="rounded-xl border border-border bg-background px-3 py-2 text-xs font-medium text-foreground transition hover:bg-muted"
            >
              Edit
            </button>
          ) : null}
          {row.status === "DRAFT" ? (
            <ConfirmActionButton
              label="Approve"
              title={`Approve ${row.bill_no}?`}
              description="Approval freezes the draft purchase bill before stock inward and accounting posting."
              onConfirm={async () => {
                await approvePurchaseBill(row.id);
                setNotice(`Purchase bill ${row.bill_no} approved.`);
                await loadPage();
              }}
              variant="secondary"
            />
          ) : null}
          {row.status === "APPROVED" ? (
            <ConfirmActionButton
              label="Post"
              title={`Post ${row.bill_no}?`}
              description="Posting writes stock inward and the linked accounting entry through one controlled service flow."
              onConfirm={async () => {
                await postPurchaseBill(row.id);
                setNotice(`Purchase bill ${row.bill_no} posted.`);
                await loadPage();
              }}
              variant="primary"
            />
          ) : null}
          {row.status !== "POSTED" && row.status !== "CANCELLED" ? (
            <ConfirmActionButton
              label="Cancel"
              title={`Cancel ${row.bill_no}?`}
              description="This cancels the draft or approved purchase bill before posting."
              onConfirm={async () => {
                await cancelPurchaseBill(row.id, "Cancelled from accounting purchase bills page.");
                setNotice(`Purchase bill ${row.bill_no} cancelled.`);
                await loadPage();
              }}
              variant="destructive"
            />
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <ERPPageShell
      eyebrow="Accounting Purchase Control"
      title="Purchase Bills"
      subtitle="Draft, approve, and post purchase-side stock inward documents through controlled inventory and accounting services without touching billing, EMI, or payment truth."
      helperNote="Purchase bills remain accounting-side source documents for stock inward and payable recognition. Billing and cashier flows remain separate."
      helperTone="info"
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Accounting", href: ROUTES.admin.accounting },
        { label: "Purchase Bills" },
      ]}
      actions={[
        { href: ROUTES.admin.vendors, label: "Vendor Register", variant: "secondary" },
        { href: ROUTES.admin.inventoryItems, label: "Inventory Items", variant: "secondary" },
        { href: ROUTES.admin.vendorsSettlements, label: "Vendor Settlements", variant: "primary" },
      ]}
      stats={[
        { label: "Bills", value: String(rows.length), tone: "info" },
        { label: "Approved", value: String(rows.filter((row) => row.status === "APPROVED").length), tone: "warning" },
        { label: "Posted", value: String(rows.filter((row) => row.status === "POSTED").length), tone: "success" },
        { label: "Raw-Material Ready Items", value: String(rawMaterialReadyCount), tone: rawMaterialReadyCount > 0 ? "warning" : "default" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" }}
    >
      <div className="space-y-6">
        <div className="flex justify-end">
          <AccountingRefreshButton loading={loading} refreshing={refreshing} onClick={() => void loadPage()} />
        </div>

        {notice ? <AccountingNotice message={notice} /> : null}
        {error ? <AccountingNotice tone="danger" message={error} /> : null}
        {lookupWarning ? <AccountingNotice tone="info" message={lookupWarning} /> : null}

        <WorkspaceDirectory
          title="Accounting control map"
          description="Jump between purchase bills, vendors, settlements, books, and statements from one accounting business-control workspace."
          groups={ACCOUNTING_REGISTER_DIRECTORY_GROUPS}
        />

        <WorkspaceSection
          title={selectedBill ? "Edit Draft Purchase Bill" : "Create Draft Purchase Bill"}
          description="Draft purchase bills stay editable until approval. Posting later performs stock inward and accounting recognition together."
        >
          {!selectedBill && (
            <div className="mb-4 rounded-xl border border-primary/20 bg-primary/5 p-4">
              <label className="mb-2 block text-sm font-semibold text-primary">Import Data from Legacy Vendor Bill</label>
              <select 
                className={accountingFieldClassName()} 
                onChange={(e) => { handleImportLegacy(e.target.value); e.target.value = ""; }}
                defaultValue=""
              >
                <option value="">-- Select a legacy bill to auto-fill this form --</option>
                {legacyBills.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bill_no} ({b.vendor_name || 'No Vendor'}) - {b.bill_date}
                  </option>
                ))}
              </select>
              <p className="mt-2 text-xs text-muted-foreground">Select a legacy Vendor Bill to instantly populate the supplier, dates, taxes, and product lines below.</p>
            </div>
          )}
          <div className="mb-4 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm">
            <p>
              Current tax mode:{" "}
              <span className="font-medium">
                {isNonGstBusiness ? "GST Unregistered (Non-GST operations)" : activeTaxMode}
              </span>
            </p>
            <p>
              ITC claimable:{" "}
              <span className="font-medium">{isNonGstBusiness ? "No" : "Yes (subject to active GST mode)"}</span>
            </p>
            {isNonGstBusiness ? (
              <p className="text-muted-foreground">
                Supplier GST can be captured on purchase lines and is posted to landed cost instead of Input GST.
              </p>
            ) : null}
          </div>
          <form className="space-y-5" onSubmit={handleSubmit}>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <label className="text-sm text-muted-foreground">
                Supplier bill no
                <input className={accountingFieldClassName()} value={form.bill_no} onChange={(event) => setForm((current) => ({ ...current, bill_no: event.target.value }))} required />
              </label>
              <label className="text-sm text-muted-foreground">
                Bill date
                <input type="date" className={accountingFieldClassName()} value={form.bill_date} onChange={(event) => setForm((current) => ({ ...current, bill_date: event.target.value }))} required />
              </label>
              <label className="text-sm text-muted-foreground">
                Vendor
                <select className={accountingFieldClassName()} value={form.vendor} onChange={(event) => setForm((current) => ({ ...current, vendor: event.target.value }))} required>
                  <option value="">Select vendor</option>
                  {vendors.map((vendor) => (
                    <option key={vendor.id} value={vendor.id}>
                      {vendor.name}
                    </option>
                  ))}
                </select>
              </label>
              {form.vendor ? (
                // The chosen vendor's balance — billed, paid, what we owe — so a
                // purchase bill is drafted with the vendor's position in view.
                // Keyed by vendor so switching vendors never shows stale figures.
                <div className="md:col-span-2 xl:col-span-3 space-y-3">
                  <VendorPayablesToggle key={form.vendor} vendorId={Number(form.vendor)} />
                  <VendorCatalogQuickPickStrip
                    vendorId={Number(form.vendor)}
                    onPickItem={({ inventoryItemId, productName, unitCost }) => {
                      setForm((current) => {
                        const existingIdx = current.lines.findIndex(
                          (ln) => ln.line_type === "GOODS" && ln.inventory_item === String(inventoryItemId)
                        );
                        if (existingIdx >= 0) {
                          return {
                            ...current,
                            lines: current.lines.map((ln, idx) =>
                              idx === existingIdx
                                ? {
                                    ...ln,
                                    quantity: (Number(ln.quantity || 0) + 1).toFixed(3),
                                    unit_cost: Number(ln.unit_cost || 0) > 0 ? ln.unit_cost : unitCost,
                                  }
                                : ln
                            ),
                          };
                        }
                        const emptyIdx = current.lines.findIndex(
                          (ln) => ln.line_type === "GOODS" && !ln.inventory_item
                        );
                        const newLine: PurchaseLineForm = {
                          line_type: "GOODS",
                          inventory_item: String(inventoryItemId),
                          description: productName,
                          quantity: "1.000",
                          unit_cost: unitCost,
                          tax_amount: "0.00",
                        };
                        return {
                          ...current,
                          lines:
                            emptyIdx >= 0
                              ? current.lines.map((ln, idx) => (idx === emptyIdx ? newLine : ln))
                              : [...current.lines, newLine],
                        };
                      });
                    }}
                  />
                </div>
              ) : null}
              <label className="text-sm text-muted-foreground">
                Tax mode
                <select className={accountingFieldClassName()} value={form.tax_mode} onChange={(event) => setForm((current) => ({ ...current, tax_mode: event.target.value as "GST" | "NON_GST" }))}>
                  <option value="GST">GST</option>
                  <option value="NON_GST">Non-GST</option>
                </select>
              </label>
              <label className="text-sm text-muted-foreground">
                Stock location
                <select className={accountingFieldClassName()} value={form.stock_location} onChange={(event) => setForm((current) => ({ ...current, stock_location: event.target.value }))}>
                  <option value="">Use item default</option>
                  {locations.map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.code} · {location.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm text-muted-foreground">
                Finance account
                <select className={accountingFieldClassName()} value={form.finance_account} onChange={(event) => setForm((current) => ({ ...current, finance_account: event.target.value }))}>
                  <option value="">Post to accounts payable later</option>
                  {financeAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm text-muted-foreground xl:col-span-3">
                Notes
                <textarea className={accountingFieldClassName()} value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} rows={3} />
              </label>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-foreground">Purchase lines</div>
                  <div className="text-xs text-muted-foreground">
                    Select stock-tracked inventory items or add Service / Van Fare lines included in the full vendor bill &amp; settlement total.
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setForm((current) => ({ ...current, lines: [...current.lines, blankLine("GOODS")] }))}
                    className="rounded-xl border border-border bg-background px-3 py-2 text-sm font-medium text-foreground transition hover:bg-muted"
                  >
                    + Add Goods Line
                  </button>
                  <button
                    type="button"
                    onClick={() => setForm((current) => ({ ...current, lines: [...current.lines, blankLine("SERVICE")] }))}
                    className="rounded-xl border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-sm font-medium text-blue-700 transition hover:bg-blue-500/20 dark:text-blue-300"
                  >
                    + Add Van Fare / Service
                  </button>
                </div>
              </div>

              {form.lines.map((line, index) => {
                const isServiceLine = line.line_type === "SERVICE";
                const selectedItem =
                  !isServiceLine
                    ? inventoryItems.find((item) => String(item.id) === line.inventory_item) ?? null
                    : null;
                const lastCost = selectedItem?.purchase_unit_cost ?? selectedItem?.standard_unit_cost ?? null;
                return (
                  <div key={`${index}-${line.line_type}-${line.inventory_item}`} className="rounded-[1.2rem] border border-border bg-background p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <span className={`inline-flex rounded-lg px-2.5 py-1 text-[11px] font-semibold ${isServiceLine ? "bg-blue-500/15 text-blue-700 dark:text-blue-300" : "bg-muted text-foreground"}`}>
                        {isServiceLine ? "Service / Van Fare (Non-Stock)" : "Goods Item (Stock-Tracked)"}
                      </span>
                      <select
                        className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground"
                        value={line.line_type}
                        onChange={(event) => {
                          const nextType = event.target.value === "SERVICE" ? "SERVICE" : "GOODS";
                          setForm((current) => ({
                            ...current,
                            lines: current.lines.map((entry, entryIndex) =>
                              entryIndex === index
                                ? {
                                    ...entry,
                                    line_type: nextType,
                                    inventory_item: nextType === "SERVICE" ? "" : entry.inventory_item,
                                    description:
                                      nextType === "SERVICE" && !entry.description
                                        ? "Van Fare / Transport Charge"
                                        : entry.description,
                                  }
                                : entry
                            ),
                          }));
                        }}
                      >
                        <option value="GOODS">Goods (Stock Item)</option>
                        <option value="SERVICE">Service / Van Fare</option>
                      </select>
                    </div>
                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
                      {isServiceLine ? (
                        <label className="text-sm text-muted-foreground xl:col-span-2">
                          Service / Van fare description
                          <input
                            className={accountingFieldClassName()}
                            placeholder="e.g. Van Fare / Freight / Unloading Charge"
                            value={line.description}
                            onChange={(event) =>
                              setForm((current) => ({
                                ...current,
                                lines: current.lines.map((entry, entryIndex) =>
                                  entryIndex === index
                                    ? { ...entry, description: event.target.value }
                                    : entry
                                ),
                              }))
                            }
                            required
                          />
                        </label>
                      ) : (
                        <div className="text-sm text-muted-foreground xl:col-span-2">
                          <span className="mb-1 block">Inventory item</span>
                          <SearchableItemSelect
                            allItems={inventoryItems}
                            value={line.inventory_item}
                            placeholder="Search product by name, code, SKU…"
                            onChange={(itemId, item) => {
                              if (item && !inventoryItems.some((it) => it.id === item.id)) {
                                setInventoryItems((prev) => [...prev, item]);
                              }
                              setForm((current) => ({
                                ...current,
                                lines: current.lines.map((entry, entryIndex) =>
                                  entryIndex === index
                                    ? {
                                        ...entry,
                                        inventory_item: itemId,
                                        // Auto-fill cost from last purchase cost or standard cost
                                        unit_cost: item?.purchase_unit_cost
                                          ? parseFloat(item.purchase_unit_cost).toFixed(2)
                                          : item?.standard_unit_cost
                                            ? parseFloat(item.standard_unit_cost).toFixed(2)
                                            : entry.unit_cost,
                                      }
                                    : entry
                                ),
                              }));
                              if (item?.stock_item_type === "FINISHED_GOOD") {
                                setOpenAccLineIdx(index);
                              } else if (openAccLineIdx === index) {
                                setOpenAccLineIdx(null);
                              }
                            }}
                            required
                          />
                          {selectedItem && lastCost ? (
                            <p className="mt-1 text-[10px] text-emerald-700">
                              ✓ Last purchase price: {accountingMoney(lastCost)}
                              {selectedItem.purchase_unit_cost ? " (auto-filled)" : " (std cost, editable)"}
                            </p>
                          ) : selectedItem ? (
                            <p className="mt-1 text-[10px] text-muted-foreground">No previous purchase cost — enter manually.</p>
                          ) : null}
                          {selectedItem?.stock_item_type === "FINISHED_GOOD" && (
                            <button
                              type="button"
                              onClick={() => setOpenAccLineIdx(openAccLineIdx === index ? null : index)}
                              className="mt-1.5 inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/10"
                            >
                              {openAccLineIdx === index ? "Hide Variants & Accessories" : "Select Variants & Vendor Accessories"}
                            </button>
                          )}
                        </div>
                      )}
                      <label className="text-sm text-muted-foreground">
                        Quantity
                        <input
                          type="number"
                          min="0.001"
                          step="0.001"
                          className={accountingFieldClassName()}
                          value={line.quantity}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              lines: current.lines.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? { ...entry, quantity: event.target.value }
                                  : entry
                              ),
                            }))
                          }
                          required
                        />
                      </label>
                      <label className="text-sm text-muted-foreground">
                        Unit cost
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className={accountingFieldClassName()}
                          value={line.unit_cost}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              lines: current.lines.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? { ...entry, unit_cost: event.target.value }
                                  : entry
                              ),
                            }))
                          }
                          required
                        />
                      </label>
                      <label className="text-sm text-muted-foreground">
                        Tax amount
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className={accountingFieldClassName()}
                          value={line.tax_amount}
                          onChange={(event) =>
                            setForm((current) => ({
                              ...current,
                              lines: current.lines.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? { ...entry, tax_amount: event.target.value }
                                  : entry
                              ),
                            }))
                          }
                          disabled={form.tax_mode === "NON_GST"}
                        />
                        {form.tax_mode === "NON_GST" ? (
                          <span className="mt-0.5 block text-[10px] text-muted-foreground">Disabled (Non-GST mode)</span>
                        ) : null}
                      </label>
                      {!isServiceLine ? (
                        <label className="text-sm text-muted-foreground xl:col-span-4">
                          Description / note
                          <input
                            className={accountingFieldClassName()}
                            value={line.description}
                            onChange={(event) =>
                              setForm((current) => ({
                                ...current,
                                lines: current.lines.map((entry, entryIndex) =>
                                  entryIndex === index
                                    ? { ...entry, description: event.target.value }
                                    : entry
                                ),
                              }))
                            }
                          />
                        </label>
                      ) : null}
                      <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
                        <div>{selectedItem?.unit_of_measure || "PCS"} · {selectedItem?.stock_item_type || "Select item"}</div>
                        <div className="mt-1 font-medium text-foreground">
                          Line total {accountingMoney(lineTotal(line, form.tax_mode))}
                        </div>
                      </div>
                    </div>
                    {openAccLineIdx === index && selectedItem && selectedItem.stock_item_type === "FINISHED_GOOD" && (
                      <div className="mt-3 rounded-xl border border-primary/25 bg-muted/20 p-3">
                        <AccessorySelectionPanel
                          productId={selectedItem.product || 0}
                          itemId={selectedItem.id}
                          mode="purchase"
                          compact
                          parentQuantity={Math.max(1, Number(line.quantity || 1))}
                          onSwitchParentVariant={(pv: ParentVariantOption) => {
                            if (!inventoryItems.some((it) => it.id === pv.inventory_item_id)) {
                              setInventoryItems((prev) => [
                                ...prev,
                                {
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
                              ]);
                            }
                            const nextCost = Number(pv.purchase_unit_cost || 0) > 0
                              ? Number(pv.purchase_unit_cost).toFixed(2)
                              : Number(pv.standard_unit_cost || 0).toFixed(2);
                            setForm((current) => ({
                              ...current,
                              lines: current.lines.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? {
                                      ...entry,
                                      inventory_item: String(pv.inventory_item_id),
                                      unit_cost: nextCost,
                                    }
                                  : entry
                              ),
                            }));
                          }}
                          onConfirm={(res: AccessorySelectionResult) => {
                            const newItemsToCache: InventoryItem[] = [];
                            for (const acc of res.accessories) {
                              if (!inventoryItems.some((it) => it.id === acc.inventoryItemId)) {
                                newItemsToCache.push({
                                  id: acc.inventoryItemId,
                                  product: acc.productId,
                                  product_name: acc.productName,
                                  product_code: acc.productCode,
                                  sku: acc.sku,
                                  unit_of_measure: acc.unitOfMeasure,
                                  stock_item_type: "ACCESSORY",
                                  purchase_unit_cost: acc.unitCost,
                                  standard_unit_cost: acc.unitCost,
                                } as unknown as InventoryItem);
                              }
                            }
                            if (newItemsToCache.length > 0) {
                              setInventoryItems((prev) => [...prev, ...newItemsToCache]);
                            }
                            setForm((current) => {
                              const nextLines = [...current.lines];
                              for (const acc of res.accessories) {
                                const accIdStr = String(acc.inventoryItemId);
                                const existingIdx = nextLines.findIndex((l) => l.inventory_item === accIdStr);
                                const desc = `${acc.variantLabel || acc.productName} (Accessory for ${selectedItem.sku || selectedItem.product_code || selectedItem.product_name})`;
                                const newLine: PurchaseLineForm = {
                                  line_type: "GOODS",
                                  inventory_item: accIdStr,
                                  description: desc,
                                  quantity: String(Number(acc.quantity || 1).toFixed(3)),
                                  unit_cost: Number(acc.unitCost || 0).toFixed(2),
                                  tax_amount: "0.00",
                                };
                                if (existingIdx >= 0) {
                                  nextLines[existingIdx] = newLine;
                                } else {
                                  nextLines.push(newLine);
                                }
                              }
                              return { ...current, lines: nextLines };
                            });
                            setOpenAccLineIdx(null);
                          }}
                          onCancel={() => setOpenAccLineIdx(null)}
                        />
                      </div>
                    )}
                    {form.lines.length > 1 ? (
                      <div className="mt-3">
                        <button
                          type="button"
                          onClick={() =>
                            setForm((current) => ({
                              ...current,
                              lines: current.lines.filter((_, entryIndex) => entryIndex !== index),
                            }))
                          }
                          className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive transition hover:bg-destructive/20"
                        >
                          Remove Line
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {/* Grand total preview */}
              <div className="flex justify-end">
                <div className="rounded-xl border border-primary/20 bg-primary/5 px-5 py-3 text-right space-y-1">
                  <div className="flex justify-end gap-4 text-xs text-muted-foreground">
                    <span>
                      Goods:{" "}
                      {accountingMoney(
                        form.lines
                          .filter((line) => line.line_type !== "SERVICE")
                          .reduce((sum, line) => sum + lineTaxableValue(line), 0)
                      )}
                    </span>
                    <span>
                      Services / Van Fare:{" "}
                      {accountingMoney(
                        form.lines
                          .filter((line) => line.line_type === "SERVICE")
                          .reduce((sum, line) => sum + lineTaxableValue(line), 0)
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">Bill grand total (preview)</p>
                  <p className="text-lg font-bold text-primary">
                    {accountingMoney(form.lines.reduce((sum, line) => sum + lineTotal(line, form.tax_mode), 0))}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-95 disabled:opacity-60"
              >
                {saving ? "Saving..." : selectedBill ? "Update Draft Purchase Bill" : "Create Draft Purchase Bill"}
              </button>
              {selectedBill ? (
                <button
                  type="button"
                  onClick={resetForm}
                  className="rounded-xl border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition hover:bg-muted"
                >
                  Reset
                </button>
              ) : null}
            </div>
          </form>
        </WorkspaceSection>

        <WorkspaceSection
          title="Purchase Register"
          description="Use the register to review draft, approved, and posted purchase bills alongside their stock inward and accounting lifecycle."
        >
          <EnterpriseDataTable
            data={rows}
            columns={columns}
            loading={loading}
            error={registerError}
            onRetry={() => void purchaseBillsQuery.refetch()}
            emptyTitle="No purchase bills found"
            emptyDescription="Create the first draft purchase bill above."
          />
        </WorkspaceSection>
      </div>

      {viewingBill ? (
        <AccountingPurchaseBillDetailDrawer bill={viewingBill} onClose={() => setViewingBill(null)} />
      ) : null}
    </ERPPageShell>
  );
}
