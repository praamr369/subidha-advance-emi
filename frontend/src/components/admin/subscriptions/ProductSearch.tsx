"use client";

import { useState } from "react";
import { apiFetch, toArray } from "@/lib/api";
import ProductAttributeBadges, { ProductThumbnail } from "@/components/ui/ProductAttributeBadges";

type Product = {
  id: number;
  name: string;
  full_name?: string;
  product_code?: string;
  sku?: string;
  category?: string;
  subcategory?: string;
  base_price?: string;
  image?: string | null;
  image_url?: string | null;
  thumbnail_url?: string | null;
  attributes?: Record<string, unknown>;
  base_specs?: Record<string, string>;
  hsn_sac_code?: string;
  brand?: string;
  unit_of_measure?: string;
};

export default function ProductSearch({
  onSelect,
}: {
  onSelect: (id: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Product[]>([]);

  async function search(q: string) {
    setQuery(q);

    const trimmed = q.trim();
    if (!trimmed) {
      setResults([]);
      return;
    }

    const data = await apiFetch(`/admin/products/search/?q=${encodeURIComponent(trimmed)}`);
    const payload = (data as { results?: unknown[] })?.results ?? data;
    setResults(toArray<Product>(payload));
  }

  return (
    <div className="space-y-1">
      <input
        className="rounded-md border px-3 py-2 text-sm w-full"
        placeholder="Search by name, code, or SKU"
        value={query}
        onChange={(e) => search(e.target.value)}
      />

      {results.length > 0 ? (
        <div className="border rounded bg-card shadow max-h-72 overflow-auto">
          {results.map((p) => {
            const displayName = p.full_name || p.name;
            return (
              <div
                key={p.id}
                className="flex items-start gap-2.5 px-3 py-2.5 hover:bg-muted cursor-pointer text-sm border-b last:border-b-0"
                onClick={() => {
                  onSelect(p.id);
                  setQuery(displayName);
                  setResults([]);
                }}
              >
                <ProductThumbnail
                  src={p.thumbnail_url || p.image_url || p.image}
                  alt={displayName}
                  size="sm"
                  className="mt-0.5"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-foreground whitespace-normal break-words">{displayName}</div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground mt-0.5">
                    {p.product_code && <span className="font-mono">Code: {p.product_code}</span>}
                    {p.sku && <span className="font-mono">SKU: {p.sku}</span>}
                    {p.category && <span>{p.category}{p.subcategory ? ` / ${p.subcategory}` : ""}</span>}
                    {p.base_price && <span className="font-medium text-foreground">₹{p.base_price}</span>}
                    {p.hsn_sac_code && <span>HSN: {p.hsn_sac_code}</span>}
                    {p.unit_of_measure && <span>UOM: {p.unit_of_measure}</span>}
                  </div>
                  <div className="mt-1">
                    <ProductAttributeBadges
                      attributes={p.attributes ?? p.base_specs}
                      nameFallback={displayName}
                      size="xs"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
