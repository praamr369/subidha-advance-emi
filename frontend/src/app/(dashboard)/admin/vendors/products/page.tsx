"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  FolderTree,
  Package,
  Plus,
  RefreshCw,
  Repeat2,
  Search,
  Sparkles,
  Tag,
} from "lucide-react";

import { accountingErrorMessage } from "@/components/accounting/shared";
import ERPDataToolbar from "@/components/erp/ERPDataToolbar";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import SearchableItemSelect from "@/components/inventory/SearchableItemSelect";
import DrawerShell from "@/components/ui/DrawerShell";
import ProductAttributeBadges, { ProductThumbnail } from "@/components/ui/ProductAttributeBadges";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import { listInventoryItems, type InventoryItem } from "@/services/inventory";
import {
  createAdminVendorProduct,
  getAdminVendorCatalogHub,
  syncAdminVendorCatalog,
  updateAdminVendorProduct,
  type VendorCatalogHubResponse,
  type VendorProduct,
} from "@/services/vendor-ops";
import { listVendors, type Vendor } from "@/services/vendors";

type SourceTab = "ALL" | "REPEAT" | "AUTO_PURCHASE" | "MANUAL";

function formatQty(raw: string | undefined): string {
  const n = Number(raw || 0);
  if (!Number.isFinite(n)) return "0";
  return n.toLocaleString("en-IN", { maximumFractionDigits: 3 });
}

function itemTypeLabel(t?: string): string {
  switch ((t || "").toUpperCase()) {
    case "FINISHED_GOOD":
      return "Finished Good";
    case "RAW_MATERIAL":
      return "Raw Material";
    case "ACCESSORY":
      return "Accessory";
    case "SERVICE":
      return "Service";
    default:
      return t || "—";
  }
}

function buildReorderUrl(base: string, row: VendorProduct): string {
  const params = new URLSearchParams();
  if (row.vendor) params.set("vendor", String(row.vendor));
  if (row.inventory_item_id) params.set("item", String(row.inventory_item_id));
  const effRate = row.last_unit_cost || row.base_quote_price;
  if (effRate && Number(effRate) > 0) params.set("rate", Number(effRate).toFixed(2));
  return `${base}?${params.toString()}`;
}

export default function AdminVendorProductsHubPage() {
  const searchParams = useSearchParams();
  const initialVendorParam = searchParams.get("vendor") || "";

  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);
  const [vendorId, setVendorId] = useState<string>(initialVendorParam);
  const [hub, setHub] = useState<VendorCatalogHubResponse | null>(null);

  const [sourceTab, setSourceTab] = useState<SourceTab>("ALL");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [selectedSubcategory, setSelectedSubcategory] = useState("");
  const [itemTypeFilter, setItemTypeFilter] = useState("");
  const [sortBy, setSortBy] = useState("repeat_desc");
  const [searchText, setSearchText] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingHub, setLoadingHub] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add catalog line drawer
  const [addOpen, setAddOpen] = useState(false);
  const [addVendorId, setAddVendorId] = useState<string>(initialVendorParam);
  const [addInventoryItemId, setAddInventoryItemId] = useState<string>("");
  const [addName, setAddName] = useState("");
  const [addSku, setAddSku] = useState("");
  const [addCategory, setAddCategory] = useState("");
  const [addSubcategory, setAddSubcategory] = useState("");
  const [addMaterial, setAddMaterial] = useState("");
  const [addQuotePrice, setAddQuotePrice] = useState("");
  const [addLeadDays, setAddLeadDays] = useState("0");
  const [addMinQty, setAddMinQty] = useState("1.000");
  const [addNotes, setAddNotes] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Inspector / edit drawer
  const [inspectRow, setInspectRow] = useState<VendorProduct | null>(null);
  const [editName, setEditName] = useState("");
  const [editSku, setEditSku] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editSubcategory, setEditSubcategory] = useState("");
  const [editMaterial, setEditMaterial] = useState("");
  const [editSize, setEditSize] = useState("");
  const [editQuotePrice, setEditQuotePrice] = useState("");
  const [editMinQty, setEditMinQty] = useState("1.000");
  const [editLeadDays, setEditLeadDays] = useState("0");
  const [editActive, setEditActive] = useState(true);
  const [editNotes, setEditNotes] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      listVendors({ page_size: 250 }),
      listInventoryItems({ is_active: true, page_size: 500 }).catch(() => ({ results: [] })),
    ])
      .then(([vendorPayload, itemPayload]) => {
        if (!active) return;
        const vList = Array.isArray(vendorPayload) ? vendorPayload : (vendorPayload.results ?? []);
        setVendors(vList);
        setInventoryItems(itemPayload.results ?? []);
        setLoadingList(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(accountingErrorMessage(err, "Failed to load vendors."));
        setLoadingList(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const loadHub = useCallback(async () => {
    setLoadingHub(true);
    try {
      const payload = await getAdminVendorCatalogHub({
        vendor: vendorId || undefined,
        category: selectedCategory || undefined,
        subcategory: selectedSubcategory || undefined,
        item_type: itemTypeFilter || undefined,
        repeat_only: sourceTab === "REPEAT" ? "true" : undefined,
        source_origin: sourceTab === "AUTO_PURCHASE" || sourceTab === "MANUAL" ? sourceTab : undefined,
        active: includeInactive ? "all" : "true",
        q: searchText.trim() || undefined,
        sort: sortBy,
      });
      setHub(payload);
      setError(null);
    } catch (err) {
      setError(accountingErrorMessage(err, "Failed to load vendor catalog hub."));
    } finally {
      setLoadingHub(false);
    }
  }, [
    vendorId,
    selectedCategory,
    selectedSubcategory,
    itemTypeFilter,
    sourceTab,
    includeInactive,
    searchText,
    sortBy,
  ]);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  async function handleSyncFromPurchases() {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const parsedVendor = vendorId ? Number(vendorId) : null;
      const res = await syncAdminVendorCatalog(parsedVendor);
      setNotice(
        `Synced vendor catalog from purchase history: ${res.created_count} new SKU line${
          res.created_count === 1 ? "" : "s"
        } captured, ${res.updated_count} updated across ${res.vendors_processed} supplier${
          res.vendors_processed === 1 ? "" : "s"
        }.`
      );
      await loadHub();
    } catch (err) {
      setError(accountingErrorMessage(err, "Failed to sync vendor catalog from purchases."));
    } finally {
      setSyncing(false);
    }
  }

  function openInspector(row: VendorProduct) {
    setInspectRow(row);
    setEditName(row.product_name || "");
    setEditSku(row.vendor_sku || "");
    setEditCategory(row.category_text || "");
    setEditSubcategory(row.subcategory_text || "");
    setEditMaterial(row.material || "");
    setEditSize(row.size_description || "");
    setEditQuotePrice(row.base_quote_price || "0.00");
    setEditMinQty(row.min_order_qty || "1.000");
    setEditLeadDays(String(row.lead_time_days ?? 0));
    setEditActive(Boolean(row.active));
    setEditNotes(row.notes || "");
    setEditError(null);
  }

  async function handleSaveEdit(ev: FormEvent) {
    ev.preventDefault();
    if (!inspectRow || !inspectRow.vendor) return;
    setEditBusy(true);
    setEditError(null);
    try {
      const updated = await updateAdminVendorProduct(inspectRow.vendor, inspectRow.id, {
        product_name: editName.trim(),
        vendor_sku: editSku.trim(),
        category_text: editCategory.trim(),
        subcategory_text: editSubcategory.trim(),
        material: editMaterial.trim(),
        size_description: editSize.trim(),
        base_quote_price: editQuotePrice.trim() || "0.00",
        min_order_qty: editMinQty.trim() || "1.000",
        lead_time_days: Number(editLeadDays || 0),
        active: editActive,
        notes: editNotes.trim(),
      });
      setNotice(`Updated vendor catalog SKU "${updated.product_name}".`);
      setInspectRow(null);
      await loadHub();
    } catch (err) {
      setEditError(accountingErrorMessage(err, "Failed to update catalog line."));
    } finally {
      setEditBusy(false);
    }
  }

  async function handleAddSubmit(ev: FormEvent) {
    ev.preventDefault();
    const targetVendorId = Number(addVendorId || vendorId || 0);
    if (!targetVendorId) {
      setAddError("Please choose a vendor.");
      return;
    }
    if (!addName.trim()) {
      setAddError("Product name is required.");
      return;
    }
    const matchedItem = addInventoryItemId
      ? inventoryItems.find((it) => String(it.id) === addInventoryItemId)
      : null;

    setAddBusy(true);
    setAddError(null);
    try {
      await createAdminVendorProduct(targetVendorId, {
        internal_product: matchedItem?.product ?? null,
        product_name: addName.trim(),
        vendor_sku: addSku.trim(),
        category_text: addCategory.trim(),
        subcategory_text: addSubcategory.trim(),
        item_type_snapshot: matchedItem?.stock_item_type || "",
        material: addMaterial.trim(),
        base_quote_price: addQuotePrice.trim() || "0.00",
        lead_time_days: Number(addLeadDays || 0),
        min_order_qty: addMinQty.trim() || "1.000",
        notes: addNotes.trim(),
        active: true,
      });
      setNotice(`Added "${addName.trim()}" to vendor catalog.`);
      setAddOpen(false);
      setAddInventoryItemId("");
      setAddName("");
      setAddSku("");
      setAddCategory("");
      setAddSubcategory("");
      setAddMaterial("");
      setAddQuotePrice("");
      setAddLeadDays("0");
      setAddMinQty("1.000");
      setAddNotes("");
      await loadHub();
    } catch (err) {
      setAddError(accountingErrorMessage(err, "Failed to add catalog line."));
    } finally {
      setAddBusy(false);
    }
  }

  const summary = hub?.summary;
  const rows = hub?.results ?? [];
  const categories = hub?.categories ?? [];
  const repeatHighlights = hub?.repeat_highlights ?? [];
  const selectedVendorObj = useMemo(
    () => (vendorId ? vendors.find((v) => String(v.id) === vendorId) ?? null : null),
    [vendorId, vendors]
  );

  return (
    <ERPPageShell
      eyebrow="Purchases & Vendors"
      title="Vendor catalog hub"
      subtitle="Intelligent supplier catalog auto-captured from your Purchase Bills, Purchase Orders, and Goods Receipts — grouped by category, subcategory, and repeat purchases."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Vendors", href: ROUTES.admin.vendors },
        { label: "Catalog Hub" },
      ]}
      statusBadge={{ label: "Intelligent Purchase Hub", tone: "info" as const }}
      actions={[
        {
          onClick: () => void handleSyncFromPurchases(),
          label: syncing ? "Syncing…" : "Sync from Purchases",
          variant: "secondary",
        },
        {
          onClick: () => {
            setAddVendorId(vendorId || (vendors[0] ? String(vendors[0].id) : ""));
            setAddError(null);
            setAddOpen(true);
          },
          label: "+ Add Catalog Line",
          variant: "primary",
        },
        { href: ROUTES.admin.purchaseOrders, label: "Purchase Orders", variant: "secondary" },
        { href: ROUTES.admin.accountingPurchaseBills, label: "Purchase Bills", variant: "secondary" },
        { href: ROUTES.admin.vendors, label: "Vendor Register", variant: "secondary" },
      ]}
      stats={[
        {
          label: "Catalog SKUs",
          value: loadingHub ? "—" : summary?.total_skus ?? 0,
          tone: "info",
          hint: summary ? `${summary.auto_captured_count} auto-captured` : undefined,
        },
        {
          label: "Repeat Purchases (2+x)",
          value: loadingHub ? "—" : summary?.repeat_skus_count ?? 0,
          tone: (summary?.repeat_skus_count ?? 0) > 0 ? "success" : "default",
          hint: "Ordered 2 or more times",
        },
        {
          label: "Categories / Subcategories",
          value: loadingHub ? "—" : `${summary?.categories_count ?? 0} / ${summary?.subcategories_count ?? 0}`,
          tone: "default",
          hint: summary ? `Across ${summary.total_vendors_count} vendor(s)` : undefined,
        },
        {
          label: "Total Purchased Spend",
          value: loadingHub ? "—" : formatRupee(summary?.total_purchased_spend ?? "0.00"),
          tone: "default",
          hint: summary ? `${formatQty(summary.total_purchased_qty)} total units` : undefined,
        },
      ]}
    >
      {error ? (
        <ERPErrorState
          title="Unable to load vendor catalog hub"
          description={error}
          onRetry={() => void loadHub()}
        />
      ) : null}

      {notice ? (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      ) : null}

      <ERPDataToolbar
        left={
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor="vendor-select" className="text-xs font-semibold text-muted-foreground">
              Supplier:
            </label>
            <select
              id="vendor-select"
              className="h-9 min-w-[210px] rounded-xl border border-border bg-background px-3 text-sm"
              value={vendorId}
              disabled={loadingList}
              onChange={(e) => {
                setVendorId(e.target.value);
                setSelectedCategory("");
                setSelectedSubcategory("");
              }}
            >
              <option value="">{loadingList ? "Loading…" : "All Vendors (Global Hub)"}</option>
              {vendors.map((v) => (
                <option key={v.id} value={String(v.id)}>
                  {v.display_name || v.name || `Vendor ${v.id}`}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Search SKU, product, category, subcategory…"
                className="h-9 w-64 rounded-xl border border-border bg-background pl-8 pr-3 text-sm"
              />
            </div>

            <select
              value={itemTypeFilter}
              onChange={(e) => setItemTypeFilter(e.target.value)}
              className="h-9 rounded-xl border border-border bg-background px-2.5 text-xs font-medium"
            >
              <option value="">All Item Types</option>
              <option value="FINISHED_GOOD">Finished Goods</option>
              <option value="RAW_MATERIAL">Raw Materials</option>
              <option value="ACCESSORY">Accessories</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="h-9 rounded-xl border border-border bg-background px-2.5 text-xs font-medium"
            >
              <option value="repeat_desc">Sort: Most Repeated</option>
              <option value="spend_desc">Sort: Highest Spend</option>
              <option value="recent_desc">Sort: Most Recent</option>
              <option value="cost_asc">Sort: Lowest Unit Cost</option>
              <option value="name_asc">Sort: Name A–Z</option>
            </select>
          </div>
        }
        right={
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={includeInactive}
                onChange={(e) => setIncludeInactive(e.target.checked)}
              />
              Show inactive
            </label>
            {selectedVendorObj ? (
              <Link
                className="rounded-lg border border-border bg-background px-3 py-1.5 font-medium text-primary hover:bg-muted"
                href={`${ROUTES.admin.vendors}/${selectedVendorObj.id}`}
              >
                Open {selectedVendorObj.display_name || selectedVendorObj.name} →
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => void handleSyncFromPurchases()}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 font-semibold hover:bg-muted disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Syncing…" : "Sync Purchases"}
            </button>
          </div>
        }
      />

      {/* Category / Subcategory Explorer + Repeat Purchases Spotlight */}
      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <ERPSectionShell
          title="Purchased Categories & Subcategories"
          description={
            selectedVendorObj
              ? `Product categories & subcategories sourced from ${selectedVendorObj.display_name || selectedVendorObj.name}. Click to filter.`
              : "Product categories & subcategories automatically grouped from all vendor purchases. Click any pill to filter."
          }
          actions={
            selectedCategory || selectedSubcategory ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory("");
                  setSelectedSubcategory("");
                }}
                className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
              >
                Clear filter ({selectedCategory}
                {selectedSubcategory ? ` › ${selectedSubcategory}` : ""})
              </button>
            ) : null
          }
        >
          {loadingHub ? (
            <ERPLoadingState label="Grouping categories…" />
          ) : categories.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
              No category taxonomy captured yet for this filter. Click <strong>Sync Purchases</strong> to import historical Purchase Bills, Orders, and Receipts.
            </div>
          ) : (
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1 text-xs">
              {categories.map((cat) => {
                const catActive = selectedCategory === cat.category && !selectedSubcategory;
                return (
                  <div
                    key={cat.category}
                    className={`rounded-xl border p-2.5 transition ${
                      selectedCategory === cat.category
                        ? "border-primary/50 bg-primary/5"
                        : "border-border bg-muted/20"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (catActive) {
                            setSelectedCategory("");
                            setSelectedSubcategory("");
                          } else {
                            setSelectedCategory(cat.category);
                            setSelectedSubcategory("");
                          }
                        }}
                        className="flex items-center gap-1.5 font-semibold text-foreground hover:text-primary text-left"
                      >
                        <FolderTree className="h-3.5 w-3.5 text-primary" />
                        <span>{cat.category}</span>
                        <span className="rounded-full bg-background border border-border px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {cat.sku_count} SKU{cat.sku_count === 1 ? "" : "s"}
                        </span>
                        {cat.repeat_count > 0 ? (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            {cat.repeat_count} repeat
                          </span>
                        ) : null}
                      </button>
                      <div className="text-right tabular-nums text-muted-foreground">
                        <span className="font-semibold text-foreground">{formatRupee(cat.total_spend)}</span>
                        {" · "}
                        {formatQty(cat.total_qty)} units
                      </div>
                    </div>

                    {cat.subcategories.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {cat.subcategories.map((sc) => {
                          const scActive =
                            selectedCategory === cat.category &&
                            selectedSubcategory === sc.subcategory;
                          return (
                            <button
                              key={`${cat.category}::${sc.subcategory}`}
                              type="button"
                              onClick={() => {
                                if (scActive) {
                                  setSelectedCategory("");
                                  setSelectedSubcategory("");
                                } else {
                                  setSelectedCategory(cat.category);
                                  setSelectedSubcategory(sc.subcategory);
                                }
                              }}
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                                scActive
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-border bg-background text-foreground hover:bg-muted"
                              }`}
                            >
                              <Tag className="h-2.5 w-2.5" />
                              <span>{sc.subcategory}</span>
                              <span className="opacity-75">({sc.sku_count})</span>
                              {sc.repeat_count > 0 ? (
                                <span className="font-semibold text-emerald-600 dark:text-emerald-300">
                                  · {sc.repeat_count}↻
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </ERPSectionShell>

        <ERPSectionShell
          title="Repeatedly Purchased Products (Fast Reorder)"
          description="Products ordered 2 or more times from suppliers, ranked by reorder frequency & spend with last landed rate."
          actions={
            repeatHighlights.length > 0 ? (
              <button
                type="button"
                onClick={() => setSourceTab((curr) => (curr === "REPEAT" ? "ALL" : "REPEAT"))}
                className="rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-primary hover:bg-muted"
              >
                {sourceTab === "REPEAT" ? "Show All SKUs" : "Filter Table to Repeat Only"}
              </button>
            ) : null
          }
        >
          {loadingHub ? (
            <ERPLoadingState label="Finding repeat purchases…" />
          ) : repeatHighlights.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
              No repeat purchases recorded yet (items purchased in 2+ separate bills or purchase orders appear here automatically).
            </div>
          ) : (
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1 text-xs">
              {repeatHighlights.slice(0, 8).map((row) => (
                <div
                  key={`rep-${row.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/20 px-3 py-2"
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <ProductThumbnail
                      src={row.internal_product_thumbnail_url}
                      alt={row.internal_product_name || row.product_name}
                      size="xs"
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openInspector(row)}
                          className="whitespace-normal break-words font-semibold text-foreground hover:text-primary text-left"
                        >
                          {row.internal_product_name || row.product_name}
                        </button>
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                          <Repeat2 className="h-3 w-3" />
                          {row.purchase_count}x Repeat
                        </span>
                      </div>
                      <div className="text-[11px] text-muted-foreground whitespace-normal break-words">
                        {row.vendor_name} · {row.category_text || "General"}
                        {row.subcategory_text ? ` › ${row.subcategory_text}` : ""}
                        {" · "}
                        {formatQty(row.total_purchased_qty)} units ({formatRupee(row.total_purchased_amount)})
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right tabular-nums">
                      <div className="font-semibold text-foreground">
                        {formatRupee(row.last_unit_cost || row.base_quote_price || "0.00")}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        last rate{row.avg_unit_cost ? ` · avg ${formatRupee(row.avg_unit_cost)}` : ""}
                      </div>
                    </div>
                    {row.inventory_item_id ? (
                      <Link
                        href={buildReorderUrl(ROUTES.admin.purchaseOrders, row)}
                        className="rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/20"
                      >
                        + PO
                      </Link>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </ERPSectionShell>
      </div>

      {/* Main Catalog Register */}
      <ERPSectionShell
        title="Vendor Product Catalog & Purchase Memory"
        description="Every product purchased through Purchase Bills, Purchase Orders, Goods Receipts, or added manually — click any row to inspect price history or edit."
        actions={
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ["ALL", `All (${summary?.total_skus ?? 0})`],
                ["REPEAT", `Repeat Only (${summary?.repeat_skus_count ?? 0})`],
                ["AUTO_PURCHASE", `Auto-Captured (${summary?.auto_captured_count ?? 0})`],
                ["MANUAL", "Manual / Quoted"],
              ] as [SourceTab, string][]
            ).map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setSourceTab(tabKey)}
                className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                  sourceTab === tabKey
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-muted"
                }`}
              >
                {tabLabel}
              </button>
            ))}
          </div>
        }
      >
        {loadingHub ? <ERPLoadingState label="Loading vendor catalog…" /> : null}

        {!loadingHub && rows.length === 0 ? (
          <ERPEmptyState
            title="No catalog lines found"
            description={
              vendorId
                ? "No catalog lines or purchases matched for this vendor filter. Click 'Sync from Purchases' to scan past bills/orders, or add a SKU line manually."
                : "No vendor catalog lines match your filters yet."
            }
          />
        ) : null}

        {!loadingHub && rows.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-border bg-card text-sm">
            <table className="w-full min-w-[980px] text-left">
              <thead className="bg-muted/60 text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="p-3">Product &amp; SKU</th>
                  <th className="p-3">Category &amp; Subcategory</th>
                  <th className="p-3">Supplier</th>
                  <th className="p-3 text-right">Purchases &amp; Qty</th>
                  <th className="p-3 text-right">Last / Avg Cost</th>
                  <th className="p-3 text-right">Total Spend</th>
                  <th className="p-3">Last Bought</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/70">
                {rows.map((row) => {
                  const effCost = row.last_unit_cost || row.base_quote_price || "0.00";
                  const hasCheaperVendor =
                    row.best_market_unit_cost &&
                    row.best_market_vendor_id &&
                    row.best_market_vendor_id !== row.vendor &&
                    Number(row.best_market_unit_cost) < Number(effCost);

                  return (
                    <tr
                      key={row.id}
                      onClick={() => openInspector(row)}
                      className="cursor-pointer transition hover:bg-muted/35"
                    >
                      <td className="p-3 align-top">
                        <div className="flex items-start gap-2.5 min-w-[220px]">
                          <ProductThumbnail
                            src={row.internal_product_thumbnail_url}
                            alt={row.internal_product_name || row.product_name}
                            size="sm"
                            className="mt-0.5"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-foreground whitespace-normal break-words">
                                {row.internal_product_name || row.product_name || "—"}
                              </span>
                              {row.source_origin === "AUTO_PURCHASE" ? (
                                <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                                  <Sparkles className="h-2.5 w-2.5" />
                                  Auto
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span className="font-mono">{row.vendor_sku || row.internal_product_code || "—"}</span>
                              {row.item_type_snapshot ? (
                                <span className="rounded border border-border bg-muted/50 px-1.5 py-0 text-[10px]">
                                  {itemTypeLabel(row.item_type_snapshot)}
                                </span>
                              ) : null}
                              {row.material ? <span>· {row.material}</span> : null}
                            </div>
                            <ProductAttributeBadges
                              attributes={row.internal_product_attributes}
                              nameFallback={row.internal_product_name || row.product_name}
                              size="xs"
                              className="mt-1"
                            />
                          </div>
                        </div>
                      </td>
                      <td className="p-3 align-top">
                        <div className="font-medium text-foreground">{row.category_text || "—"}</div>
                        <div className="text-xs text-muted-foreground">
                          {row.subcategory_text || "No subcategory"}
                        </div>
                      </td>
                      <td className="p-3 align-top">
                        <div className="font-medium text-foreground">{row.vendor_name || "—"}</div>
                        {row.vendor_code ? (
                          <div className="font-mono text-[11px] text-muted-foreground">{row.vendor_code}</div>
                        ) : null}
                      </td>
                      <td className="p-3 text-right align-top tabular-nums">
                        <div className="flex items-center justify-end gap-1.5">
                          {row.is_repeat_purchase ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                              <Repeat2 className="h-3 w-3" />
                              {row.purchase_count}x Repeat
                            </span>
                          ) : (row.purchase_count ?? 0) > 0 ? (
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
                              1x Order
                            </span>
                          ) : (
                            <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                              Quoted
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {formatQty(row.total_purchased_qty)} qty
                        </div>
                      </td>
                      <td className="p-3 text-right align-top tabular-nums">
                        <div className="font-semibold text-foreground">{formatRupee(effCost)}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {row.avg_unit_cost ? `Avg ${formatRupee(row.avg_unit_cost)}` : `Quote ${formatRupee(row.base_quote_price || "0")}`}
                        </div>
                        {hasCheaperVendor ? (
                          <div className="mt-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            Alt: {formatRupee(row.best_market_unit_cost!)} ({row.best_market_vendor_name})
                          </div>
                        ) : null}
                      </td>
                      <td className="p-3 text-right align-top tabular-nums font-medium text-foreground">
                        {formatRupee(row.total_purchased_amount || "0.00")}
                      </td>
                      <td className="p-3 align-top text-xs">
                        <div className="font-medium text-foreground">{row.last_purchased_at || "—"}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {row.last_purchase_reference || (row.lead_time_days ? `Lead ${row.lead_time_days}d` : "—")}
                        </div>
                      </td>
                      <td className="p-3 align-top">
                        <ERPStatusBadge status={row.active ? "ACTIVE" : "INACTIVE"} />
                      </td>
                      <td className="p-3 text-right align-top" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          {row.inventory_item_id ? (
                            <>
                              <Link
                                href={buildReorderUrl(ROUTES.admin.purchaseOrders, row)}
                                className="rounded-lg border border-primary/40 bg-primary/10 px-2 py-1 text-[11px] font-semibold text-primary hover:bg-primary/20"
                              >
                                + PO
                              </Link>
                              <Link
                                href={buildReorderUrl(ROUTES.admin.accountingPurchaseBills, row)}
                                className="rounded-lg border border-border bg-background px-2 py-1 text-[11px] font-semibold hover:bg-muted"
                              >
                                + Bill
                              </Link>
                            </>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => openInspector(row)}
                            className="rounded-lg border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted"
                          >
                            Edit
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </ERPSectionShell>

      {/* Add Catalog Line Drawer */}
      <DrawerShell
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add Vendor Catalog Line"
        description="Link an existing inventory item (recommended) or enter a supplier SKU with category and subcategory."
        size="default"
      >
        <form className="space-y-3 text-sm" onSubmit={(e) => void handleAddSubmit(e)}>
          {addError ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs font-medium text-destructive">
              {addError}
            </div>
          ) : null}

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">Vendor *</label>
            <select
              value={addVendorId}
              onChange={(e) => setAddVendorId(e.target.value)}
              className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
              required
            >
              <option value="">Select vendor</option>
              {vendors.map((v) => (
                <option key={v.id} value={String(v.id)}>
                  {v.display_name || v.name || `Vendor ${v.id}`}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Link Internal Inventory Product (optional)
            </label>
            <SearchableItemSelect
              value={addInventoryItemId}
              allItems={inventoryItems}
              placeholder="Search existing product/raw material to auto-fill…"
              onChange={(val, item) => {
                setAddInventoryItemId(val);
                if (item) {
                  setAddName(item.product_name || item.name || "");
                  setAddSku(item.sku || item.product_code || "");
                  setAddCategory(item.category || "");
                  setAddSubcategory(item.subcategory || "");
                  const cost = item.purchase_unit_cost || item.standard_unit_cost;
                  if (cost) setAddQuotePrice(Number(cost).toFixed(2));
                }
              }}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Product Name *</label>
              <input
                type="text"
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                placeholder="e.g. Century 18mm Plywood"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Vendor SKU</label>
              <input
                type="text"
                value={addSku}
                onChange={(e) => setAddSku(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                placeholder="SKU / Code"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Category</label>
              <input
                type="text"
                value={addCategory}
                onChange={(e) => setAddCategory(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                placeholder="e.g. Raw Materials / Beds"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Subcategory</label>
              <input
                type="text"
                value={addSubcategory}
                onChange={(e) => setAddSubcategory(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                placeholder="e.g. Plywood / King Bed"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Quoted Rate (₹)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={addQuotePrice}
                onChange={(e) => setAddQuotePrice(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                placeholder="0.00"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Lead Time (Days)</label>
              <input
                type="number"
                min="0"
                value={addLeadDays}
                onChange={(e) => setAddLeadDays(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Min Order Qty</label>
              <input
                type="number"
                step="0.001"
                min="0.001"
                value={addMinQty}
                onChange={(e) => setAddMinQty(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">Material</label>
              <input
                type="text"
                value={addMaterial}
                onChange={(e) => setAddMaterial(e.target.value)}
                className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                placeholder="e.g. Teak / MS Steel"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">Notes</label>
            <textarea
              rows={2}
              value={addNotes}
              onChange={(e) => setAddNotes(e.target.value)}
              className="w-full rounded-xl border border-border bg-background p-2.5 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={addBusy}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              {addBusy ? "Saving…" : "Save Catalog Line"}
            </button>
          </div>
        </form>
      </DrawerShell>

      {/* Inspector & Edit Drawer */}
      <DrawerShell
        open={Boolean(inspectRow)}
        onClose={() => setInspectRow(null)}
        title={inspectRow ? inspectRow.product_name : "Catalog SKU Inspector"}
        description={
          inspectRow
            ? `${inspectRow.vendor_name || "Vendor"} · ${inspectRow.vendor_sku || inspectRow.internal_product_code || "No SKU"}`
            : undefined
        }
        size="wide"
      >
        {inspectRow ? (
          <div className="space-y-5 text-sm">
            {/* Purchase Intelligence Summary */}
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-border bg-muted/30 p-3.5 sm:grid-cols-4">
              <div>
                <div className="text-[11px] uppercase text-muted-foreground">Times Purchased</div>
                <div className="mt-0.5 font-bold text-foreground">
                  {inspectRow.purchase_count ?? 0} order(s)
                  {inspectRow.is_repeat_purchase ? " (Repeat)" : ""}
                </div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-muted-foreground">Total Bought</div>
                <div className="mt-0.5 font-bold tabular-nums text-foreground">
                  {formatQty(inspectRow.total_purchased_qty)} units · {formatRupee(inspectRow.total_purchased_amount || "0.00")}
                </div>
              </div>
              <div>
                <div className="text-[11px] uppercase text-muted-foreground">Rate Range (Last / Avg)</div>
                <div className="mt-0.5 font-bold tabular-nums text-foreground">
                  {inspectRow.last_unit_cost ? formatRupee(inspectRow.last_unit_cost) : "—"} /{" "}
                  {inspectRow.avg_unit_cost ? formatRupee(inspectRow.avg_unit_cost) : "—"}
                </div>
                {inspectRow.min_unit_cost || inspectRow.max_unit_cost ? (
                  <div className="text-[11px] text-muted-foreground">
                    Min {formatRupee(inspectRow.min_unit_cost || "0")} – Max {formatRupee(inspectRow.max_unit_cost || "0")}
                  </div>
                ) : null}
              </div>
              <div>
                <div className="text-[11px] uppercase text-muted-foreground">First / Last Purchase</div>
                <div className="mt-0.5 font-semibold text-foreground">
                  {inspectRow.first_purchased_at || "—"} → {inspectRow.last_purchased_at || "—"}
                </div>
                {inspectRow.last_purchase_reference ? (
                  <div className="font-mono text-[11px] text-muted-foreground">
                    Ref: {inspectRow.last_purchase_reference}
                  </div>
                ) : null}
              </div>
            </div>

            {inspectRow.inventory_item_id ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-xs">
                  <Package className="h-4 w-4 text-primary" />
                  <span>
                    Linked Inventory Item:{" "}
                    <strong>{inspectRow.internal_product_code || inspectRow.internal_product_name}</strong>
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link
                    href={buildReorderUrl(ROUTES.admin.purchaseOrders, inspectRow)}
                    className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
                  >
                    + Create Purchase Order
                  </Link>
                  <Link
                    href={buildReorderUrl(ROUTES.admin.accountingPurchaseBills, inspectRow)}
                    className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold hover:bg-muted"
                  >
                    + Create Purchase Bill
                  </Link>
                </div>
              </div>
            ) : null}

            {/* Edit Form */}
            <form className="space-y-3" onSubmit={(e) => void handleSaveEdit(e)}>
              {editError ? (
                <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs font-medium text-destructive">
                  {editError}
                </div>
              ) : null}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Product Name *</label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Vendor SKU</label>
                  <input
                    type="text"
                    value={editSku}
                    onChange={(e) => setEditSku(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Category</label>
                  <input
                    type="text"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Subcategory</label>
                  <input
                    type="text"
                    value={editSubcategory}
                    onChange={(e) => setEditSubcategory(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Base Quote Rate (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={editQuotePrice}
                    onChange={(e) => setEditQuotePrice(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Lead Time (Days)</label>
                  <input
                    type="number"
                    min="0"
                    value={editLeadDays}
                    onChange={(e) => setEditLeadDays(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Min Order Qty</label>
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    value={editMinQty}
                    onChange={(e) => setEditMinQty(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Material</label>
                  <input
                    type="text"
                    value={editMaterial}
                    onChange={(e) => setEditMaterial(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Size / Dimensions</label>
                  <input
                    type="text"
                    value={editSize}
                    onChange={(e) => setEditSize(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div className="flex items-center pt-5">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editActive}
                      onChange={(e) => setEditActive(e.target.checked)}
                    />
                    Active in Sourcing &amp; Reorder Suggestions
                  </label>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">Notes</label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full rounded-xl border border-border bg-background p-2.5 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setInspectRow(null)}
                  className="h-9 rounded-xl border border-border bg-background px-4 text-sm font-medium hover:bg-muted"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={editBusy}
                  className="h-9 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {editBusy ? "Saving…" : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        ) : null}
      </DrawerShell>
    </ERPPageShell>
  );
}
