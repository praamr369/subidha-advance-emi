"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import { WorkspaceSection } from "@/components/ui/workspace";
import ProductMediaSlideshow from "@/components/public/ui/ProductMediaSlideshow";
import type { ProductSlide } from "@/components/public/ui/product-slides";
import { formatRupee } from "@/lib/utils/currency";
import { toBrowserReachableMediaUrl } from "@/lib/media";
import {
  getCatalogFacets,
  listCatalogProducts,
  type CatalogFacets,
  type CatalogProduct,
  type CatalogPurposeKey,
  type CatalogRole,
} from "@/services/catalog";
import {
  getPublicProductSuggestions,
  type PublicSearchConcept,
} from "@/services/public";

export type CatalogCta = {
  label: string;
  href: string;
  variant?: "primary" | "secondary";
};

export type CatalogBrowserProps = {
  role: CatalogRole;
  /** Build the action links shown on each product card (empty = read-only). */
  buildCtas?: (product: CatalogProduct) => CatalogCta[];
  /** Optional note rendered above the grid (role-specific guidance). */
  helperNote?: string;
};

const PURPOSE_BADGE_STYLES: Record<CatalogPurposeKey, string> = {
  emi: "bg-blue-500/10 text-blue-600 dark:text-blue-300",
  rent: "bg-amber-500/10 text-amber-600 dark:text-amber-300",
  lease: "bg-purple-500/10 text-purple-600 dark:text-purple-300",
  direct_sale: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300",
  purchase_request: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
};

const ALL_PURPOSES = "";

export default function CatalogBrowser({ role, buildCtas, helperNote }: CatalogBrowserProps) {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [facets, setFacets] = useState<CatalogFacets | null>(null);
  const [purpose, setPurpose] = useState<CatalogPurposeKey | "">(ALL_PURPOSES);
  const [category, setCategory] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [appliedSearch, setAppliedSearch] = useState<string>("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [suggestionConcepts, setSuggestionConcepts] = useState<PublicSearchConcept[]>([]);
  const [suggestionNames, setSuggestionNames] = useState<string[]>([]);
  const searchRef = useRef<HTMLFormElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setShowSuggestions(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setSuggestionConcepts([]);
      setSuggestionNames([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await getPublicProductSuggestions(trimmed, 6, controller.signal);
        setSuggestionConcepts(res.concepts);
        setSuggestionNames(res.suggestions);
      } catch {
        /* best-effort multilingual suggestions */
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search]);

  useEffect(() => {
    let active = true;
    void getCatalogFacets(role)
      .then((data) => {
        if (active) setFacets(data);
      })
      .catch(() => {
        /* facets are best-effort; grid still loads */
      });
    return () => {
      active = false;
    };
  }, [role]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await listCatalogProducts(role, {
        purpose: purpose || undefined,
        category: category || undefined,
        search: appliedSearch || undefined,
        page_size: 24,
      });
      setProducts(response.results);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load products.");
    } finally {
      setLoading(false);
    }
  }, [role, purpose, category, appliedSearch]);

  useEffect(() => {
    void load();
  }, [load]);

  const purposeFilters = useMemo(() => {
    const base: { key: CatalogPurposeKey | ""; label: string; count: number | null }[] = [
      { key: ALL_PURPOSES, label: "All", count: facets?.total ?? null },
    ];
    for (const p of facets?.purposes ?? []) {
      base.push({ key: p.key, label: p.label, count: p.count });
    }
    return base;
  }, [facets]);

  return (
    <WorkspaceSection
      title="Approved product catalog"
      description={
        helperNote ??
        "Browse products the admin has approved. Each product shows the business purposes it supports."
      }
    >
      {/* Filter rail */}
      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          {purposeFilters.map((p) => (
            <button
              key={p.key || "all"}
              type="button"
              onClick={() => setPurpose(p.key)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                purpose === p.key
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background hover:bg-muted"
              }`}
            >
              {p.label}
              {p.count != null ? (
                <span className="rounded-full bg-black/10 px-1.5 text-[10px] dark:bg-white/10">
                  {p.count}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
          >
            <option value="">All categories</option>
            {(facets?.categories ?? []).map((cat) => (
              <option key={cat.name} value={cat.name}>
                {cat.name} ({cat.count})
              </option>
            ))}
          </select>
          <form
            ref={searchRef}
            className="relative flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setShowSuggestions(false);
              setAppliedSearch(search.trim());
            }}
          >
            <input
              type="search"
              value={search}
              onFocus={() => setShowSuggestions(true)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setShowSuggestions(false);
              }}
              onChange={(event) => {
                setSearch(event.target.value);
                setShowSuggestions(true);
              }}
              aria-label="Search products in English, Bengali, or Hindi"
              placeholder="Search bed, palang, খাট, अलमारी…"
              className="h-9 w-64 rounded-lg border border-border bg-background px-3 text-sm"
            />
            <button
              type="submit"
              className="h-9 rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted"
            >
              Search
            </button>
            {showSuggestions &&
              search.trim() &&
              (suggestionConcepts.length > 0 || suggestionNames.length > 0) && (
                <div className="absolute left-0 top-[calc(100%+4px)] z-40 w-80 max-w-[90vw] rounded-xl border border-border bg-card p-2 shadow-xl">
                  {suggestionConcepts.length > 0 && (
                    <div className="mb-1.5 flex flex-wrap gap-1 border-b border-border/50 pb-1.5">
                      {suggestionConcepts.map((c) => (
                        <button
                          key={c.key}
                          type="button"
                          onClick={() => {
                            const next = c.label_en || c.key;
                            setSearch(next);
                            setAppliedSearch(next);
                            setShowSuggestions(false);
                          }}
                          className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary hover:text-primary-foreground"
                        >
                          {c.display_label}
                        </button>
                      ))}
                    </div>
                  )}
                  {suggestionNames.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => {
                        setSearch(name);
                        setAppliedSearch(name);
                        setShowSuggestions(false);
                      }}
                      className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-xs text-foreground hover:bg-muted"
                    >
                      {name}
                    </button>
                  ))}
                </div>
              )}
          </form>
        </div>
      </div>

      {loading ? <ERPLoadingState label="Loading catalog…" /> : null}
      {!loading && error ? (
        <ERPErrorState title="Unable to load catalog" description={error} onRetry={() => void load()} />
      ) : null}
      {!loading && !error && products.length === 0 ? (
        <ERPEmptyState
          title="No products found"
          description="No approved products match the selected filters."
        />
      ) : null}

      {!loading && !error && products.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {products.map((product) => {
            const ctas = buildCtas?.(product) ?? [];
            return (
              <div
                key={product.id}
                className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card"
              >
                <div className="flex aspect-video items-center justify-center bg-muted/40 relative">
                  {(() => {
                    const slides: ProductSlide[] = [];
                    if (product.image) {
                      const url = toBrowserReachableMediaUrl(product.image);
                      if (url) slides.push({ type: "image", src: url });
                    }
                    if (product.media_items) {
                      product.media_items.forEach((mi) => {
                        const url = toBrowserReachableMediaUrl(mi.url);
                        if (url && !slides.some((s) => s.src === url)) {
                          slides.push({ type: mi.kind === "VIDEO" ? "video" : "image", src: url });
                        }
                      });
                    }
                    if (slides.length > 0) {
                      return (
                        <ProductMediaSlideshow
                          slides={slides}
                          alt={product.name}
                          href={ctas[0]?.href}
                          category={product.category}
                          sizes="(max-width: 768px) 100vw, 33vw"
                        />
                      );
                    }
                    return (
                      <span className="text-xs uppercase tracking-wide text-muted-foreground">
                        {product.category || "Product"}
                      </span>
                    );
                  })()}
                </div>
                <div className="flex flex-1 flex-col gap-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs uppercase tracking-wide text-muted-foreground">
                        {product.category || "Uncategorised"}
                      </p>
                      <h3 className="text-sm font-semibold text-foreground">{product.name}</h3>
                    </div>
                    <span className="whitespace-nowrap text-sm font-semibold text-foreground">
                      {formatRupee(product.base_price)}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {product.purposes.map((p) => (
                      <span
                        key={p.key}
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${PURPOSE_BADGE_STYLES[p.key]}`}
                      >
                        {p.label}
                      </span>
                    ))}
                  </div>
                  {product.flags?.rent && product.rent_yield_estimates && (
                    <div className="mt-1 rounded-md border border-amber-100 bg-amber-50/50 p-2 text-xs dark:border-amber-900/30 dark:bg-amber-900/10">
                      <div className="font-semibold text-amber-700 dark:text-amber-400">Est. Monthly Rent:</div>
                      <div className="mt-0.5 flex justify-between text-amber-600 dark:text-amber-300">
                        <span>Short tenure (8-10%):</span>
                        <span>{formatRupee(Number(product.rent_yield_estimates.short_tenure_min))} - {formatRupee(Number(product.rent_yield_estimates.short_tenure_max))}</span>
                      </div>
                      <div className="flex justify-between text-amber-600 dark:text-amber-300">
                        <span>Long tenure (5-7%):</span>
                        <span>{formatRupee(Number(product.rent_yield_estimates.long_tenure_min))} - {formatRupee(Number(product.rent_yield_estimates.long_tenure_max))}</span>
                      </div>
                    </div>
                  )}
                  {product.description ? (
                    <p className="line-clamp-2 text-xs text-muted-foreground">{product.description}</p>
                  ) : null}
                  {ctas.length > 0 ? (
                    <div className="mt-auto flex flex-wrap gap-2 pt-2">
                      {ctas.map((cta) => (
                        <Link
                          key={cta.href + cta.label}
                          href={cta.href}
                          className={`inline-flex h-8 items-center rounded-lg px-3 text-xs font-medium ${
                            cta.variant === "secondary"
                              ? "border border-border hover:bg-muted"
                              : "bg-primary text-primary-foreground hover:opacity-90"
                          }`}
                        >
                          {cta.label}
                        </Link>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </WorkspaceSection>
  );
}
