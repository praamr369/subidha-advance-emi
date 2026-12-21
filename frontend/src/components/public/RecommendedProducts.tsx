"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowRight, Package, Sparkles } from "lucide-react";

import { getOrCreateVisitorId } from "@/components/public/PublicVisitorTracker";
import { useAuth } from "@/hooks/useAuth";
import { resolveApiMediaUrl } from "@/lib/media";
import { getCustomerRecommendations } from "@/services/customer/index";
import { getPublicRecommendations, type PublicRecommendationItem } from "@/services/public";

function formatInr(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || num <= 0) return "";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(num);
}

type Props = {
  mode: "public" | "customer";
  limit?: number;
  title?: string;
  subtitle?: string;
  className?: string;
};

export default function RecommendedProducts({
  mode,
  limit = 8,
  title,
  subtitle,
  className = "",
}: Props) {
  const { isAuthenticated, role } = useAuth();
  const [items, setItems] = useState<PublicRecommendationItem[]>([]);
  const [personalized, setPersonalized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failedImages, setFailedImages] = useState<Record<number, boolean>>({});

  useEffect(() => {
    let active = true;
    const sessionId = getOrCreateVisitorId();
    const isCustomerSession = isAuthenticated && String(role || "").toUpperCase() === "CUSTOMER";

    async function load() {
      setLoading(true);
      try {
        const res =
          mode === "customer" || isCustomerSession
            ? await getCustomerRecommendations(limit, sessionId)
            : await getPublicRecommendations(limit, sessionId);
        if (!active) return;
        setItems(Array.isArray(res?.results) ? res.results : []);
        setPersonalized(Boolean(res?.personalized));
      } catch {
        if (!active) return;
        setItems([]);
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [mode, limit, isAuthenticated, role]);

  if (!loading && items.length === 0) {
    return null;
  }

  const heading =
    title || (personalized ? "Recommended For You" : "Popular Picks From Our Showroom");
  const description =
    subtitle ||
    (personalized
      ? "Picked from your recent searches, viewed items, requests, and orders."
      : "Explore trending furniture and appliances across SFEMI, Direct Sale, Rent, and Lease.");

  return (
    <section className={`space-y-4 ${className}`} aria-label={heading}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-primary">
            <Sparkles className="size-3" />
            <span>{personalized ? "Personalized" : "Trending"}</span>
          </div>
          <h2 className="mt-2 text-lg font-bold tracking-tight text-foreground sm:text-xl">
            {heading}
          </h2>
          <p className="text-xs text-muted-foreground sm:text-sm">{description}</p>
        </div>
        <Link
          href="/products"
          className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline sm:text-sm"
        >
          <span>View all products</span>
          <ArrowRight className="size-3.5" />
        </Link>
      </div>

      {loading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: Math.min(limit, 4) }).map((_, idx) => (
            <div
              key={idx}
              className="h-60 animate-pulse rounded-2xl border border-border bg-muted/40"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3.5 lg:grid-cols-4">
          {items.map((item) => {
            const imgUrl = !failedImages[item.id] ? resolveApiMediaUrl(item.image ?? null) : null;
            const priceText = formatInr(item.base_price);
            const href = `/products/${encodeURIComponent(item.slug || item.product_code || String(item.id))}`;
            return (
              <Link
                key={item.id}
                href={href}
                className="group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-xs transition hover:-translate-y-0.5 hover:shadow-md active:scale-[0.98] touch-manipulation"
              >
                <div className="relative h-36 w-full overflow-hidden bg-muted/40 sm:h-40">
                  {imgUrl ? (
                    <Image
                      src={imgUrl}
                      alt={item.name}
                      fill
                      className="object-cover transition duration-300 group-hover:scale-105"
                      sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                      onError={() =>
                        setFailedImages((prev) => ({ ...prev, [item.id]: true }))
                      }
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center">
                      <Package className="size-9 text-muted-foreground/30" />
                    </div>
                  )}
                  {item.reason ? (
                    <span className="absolute left-2 top-2 max-w-[calc(100%-16px)] truncate rounded-full bg-background/90 px-2.5 py-0.5 text-[10px] font-bold text-foreground shadow-xs backdrop-blur-sm">
                      {item.reason}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-1 flex-col p-3">
                  {item.category ? (
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground truncate">
                      {item.category}
                    </span>
                  ) : null}
                  <h3 className="mt-0.5 line-clamp-2 text-xs font-bold leading-snug text-foreground sm:text-sm">
                    {item.name}
                  </h3>
                  {priceText ? (
                    <div className="mt-1.5 text-sm font-black text-foreground sm:text-base">
                      {priceText}
                    </div>
                  ) : null}
                  <div className="mt-auto flex flex-wrap gap-1 pt-2">
                    {item.emi_available ? (
                      <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-800 dark:bg-purple-950/40 dark:text-purple-300">
                        SFEMI
                      </span>
                    ) : null}
                    {item.direct_sale_enabled ? (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                        Direct Sale
                      </span>
                    ) : null}
                    {item.rent_enabled ? (
                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-800 dark:bg-sky-950/40 dark:text-sky-300">
                        Rent
                      </span>
                    ) : null}
                    {item.lease_enabled ? (
                      <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300">
                        Lease
                      </span>
                    ) : null}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}
