"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Package, RefreshCw, Search, ShoppingBag, FilePlus2 } from "lucide-react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ActionButton from "@/components/ui/ActionButton";
import { money } from "@/lib/dashboard-summary";
import {
  listCashierProducts,
  type CashierCatalogProduct,
} from "@/services/cashier";

const PLAN_OPTIONS = [
  { value: "ALL", label: "All Products" },
  { value: "DIRECT_SALE", label: "Direct Sale" },
  { value: "EMI", label: "SFEMI" },
  { value: "RENT", label: "Rent" },
  { value: "LEASE", label: "Lease" },
] as const;

const STOCK_OPTIONS = [
  { value: "all", label: "All Stock" },
  { value: "in_stock", label: "In Stock" },
  { value: "low_stock", label: "Low Stock" },
  { value: "out_of_stock", label: "Out of Stock" },
] as const;

export default function CashierProductsCatalogPage() {
  const [query, setQuery] = useState("");
  const [planType, setPlanType] = useState<string>("ALL");
  const [stockFilter, setStockFilter] = useState<string>("all");
  const [products, setProducts] = useState<CashierCatalogProduct[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [branchId, setBranchId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadCatalog(overrides?: {
    q?: string;
    plan?: string;
    stock?: string;
  }) {
    setLoading(true);
    setError(null);
    try {
      const payload = await listCashierProducts({
        q: overrides?.q ?? query,
        plan_type: overrides?.plan ?? planType,
        stock: overrides?.stock ?? stockFilter,
        page_size: 60,
      });
      setProducts(payload.results);
      setTotalCount(payload.count);
      setBranchId(payload.branch_id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load product catalog.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleSearch(event: FormEvent) {
    event.preventDefault();
    void loadCatalog();
  }

  return (
    <ERPPageShell
      eyebrow="Cashier Counter"
      title="All Products Catalog"
      subtitle="Browse all active furniture items, customer selling prices, GST rates, and stock availability without exposing internal purchase or cost pricing."
      helperNote="Only customer selling prices and stock availability are visible here. Internal purchase costs, margins, and vendor pricing stay hidden."
      helperTone="info"
      breadcrumbs={[
        { label: "Cashier", href: "/cashier" },
        { label: "Products" },
      ]}
      actions={[
        {
          href: "/cashier/billing/direct-sale",
          label: "Sell Item (POS)",
          variant: "primary",
        },
        {
          href: "/cashier/contracts",
          label: "Create Contract",
          variant: "secondary",
        },
      ]}
      statusBadge={{ label: `${totalCount} Active Items`, tone: "info" }}
    >
      <div className="space-y-5">
        <form
          onSubmit={handleSearch}
          className="grid gap-3 rounded-[1.5rem] border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]"
        >
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search product name, SKU, code, or category..."
              className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-4 text-sm outline-none transition focus:border-slate-400 focus:bg-white"
            />
          </div>

          <select
            value={planType}
            onChange={(event) => {
              const nextPlan = event.target.value;
              setPlanType(nextPlan);
              void loadCatalog({ plan: nextPlan });
            }}
            className="h-11 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium text-slate-700 outline-none"
          >
            {PLAN_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={stockFilter}
            onChange={(event) => {
              const nextStock = event.target.value;
              setStockFilter(nextStock);
              void loadCatalog({ stock: nextStock });
            }}
            className="h-11 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-medium text-slate-700 outline-none"
          >
            {STOCK_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <ActionButton
            type="submit"
            variant="primary"
            disabled={loading}
            leftIcon={<RefreshCw className={loading ? "h-4 w-4 animate-spin" : "h-4 w-4"} />}
          >
            Search
          </ActionButton>
        </form>

        {loading ? <ERPLoadingState label="Loading catalog..." /> : null}
        {!loading && error ? (
          <ERPErrorState
            title="Unable to load catalog"
            description={error}
            onRetry={() => void loadCatalog()}
          />
        ) : null}

        {!loading && !error && products.length === 0 ? (
          <ERPEmptyState
            title="No matching products found"
            description="Adjust your search term, plan filter, or stock filter."
          />
        ) : null}

        {!loading && !error && products.length > 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {products.map((product) => {
              const branchStock = product.inventory_status?.branch_on_hand;
              const availableStock = product.inventory_status?.available ?? "0.000";
              const inStock = Boolean(product.inventory_status?.is_in_stock);
              return (
                <article
                  key={product.id}
                  className="flex flex-col justify-between rounded-[1.4rem] border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          {product.category || "Furniture"}
                          {product.brand ? ` · ${product.brand}` : ""}
                        </p>
                        <h3 className="mt-1 truncate text-base font-semibold text-slate-950">
                          {product.name}
                        </h3>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {product.product_code || "No code"}
                          {product.sku ? ` · SKU ${product.sku}` : ""}
                        </p>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          inStock
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-amber-50 text-amber-800"
                        }`}
                      >
                        <Package className="h-3 w-3" />
                        {inStock ? "In stock" : "Out of stock"}
                      </span>
                    </div>

                    <div className="mt-4 flex items-baseline justify-between rounded-xl bg-slate-50 px-3 py-2.5">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Selling Price
                        </p>
                        <p className="text-lg font-bold text-slate-950">
                          {money(product.sale_price || product.base_price)}
                        </p>
                      </div>
                      <div className="text-right text-xs text-slate-600">
                        <p>
                          GST:{" "}
                          <span className="font-semibold text-slate-900">
                            {product.gst_rate ? `${product.gst_rate}%` : "Exempt / N/A"}
                          </span>
                        </p>
                        <p className="mt-0.5">
                          {branchId && branchStock !== null && branchStock !== undefined
                            ? `Branch stock: ${branchStock}`
                            : `Available: ${availableStock}`}
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {product.is_direct_sale_enabled ? (
                        <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                          Direct Sale
                        </span>
                      ) : null}
                      {product.is_emi_enabled ? (
                        <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                          SFEMI
                        </span>
                      ) : null}
                      {product.is_rent_enabled ? (
                        <span className="rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">
                          Rent
                        </span>
                      ) : null}
                      {product.is_lease_enabled ? (
                        <span className="rounded-md bg-purple-50 px-2 py-0.5 text-[11px] font-medium text-purple-700">
                          Lease
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
                    <Link
                      href={`/cashier/billing/direct-sale?product_id=${product.id}`}
                      className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white transition hover:bg-slate-800"
                    >
                      <ShoppingBag className="h-3.5 w-3.5" />
                      Sell Item
                    </Link>
                    {product.is_emi_enabled || product.is_rent_enabled || product.is_lease_enabled ? (
                      <Link
                        href={`/cashier/contracts?product_id=${product.id}`}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
                      >
                        <FilePlus2 className="h-3.5 w-3.5" />
                        Contract
                      </Link>
                    ) : (
                      <span className="inline-flex h-10 items-center justify-center rounded-xl border border-dashed border-slate-200 px-2 text-[11px] text-slate-400">
                        POS only
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
      </div>
    </ERPPageShell>
  );
}
