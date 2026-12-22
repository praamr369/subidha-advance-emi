"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X, Loader2, ArrowRight, Sparkles, Languages } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  getPublicProductSuggestions,
  trackPublicVisitorEvent,
  type PublicProductSuggestionItem,
  type PublicQuickSuggestion,
  type PublicSearchConcept,
} from "@/services/public";
import { getOrCreateVisitorId } from "@/components/public/PublicVisitorTracker";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";

// Static routes that can be searched locally
const STATIC_PAGES = [
  { title: "FAQ & Help", href: ROUTES.public.faq, type: "Page" },
  { title: "Contact Us", href: ROUTES.public.contact, type: "Page" },
  { title: "About Subidha", href: ROUTES.public.about, type: "Page" },
  { title: "Legal Disclaimer", href: ROUTES.public.legalDisclaimer, type: "Policy" },
  { title: "How it Works", href: ROUTES.public.howItWorks, type: "Page" },
];

const FALLBACK_QUICK_SUGGESTIONS: PublicQuickSuggestion[] = [
  { query: "palang", label: "Bed · খাট / পালঙ্ক · पलंग" },
  { query: "সোফা", label: "Sofa · সোফা" },
  { query: "अलमारी", label: "Almirah · अलमारी" },
  { query: "gadda", label: "Mattress · গদি · गद्दा" },
  { query: "ফ্রিজ", label: "Fridge · ফ্রিজ" },
  { query: "pankha", label: "Fan · পাখা · पंखा" },
];

export default function GlobalSearch() {
  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [matchHint, setMatchHint] = useState("");
  const [concepts, setConcepts] = useState<PublicSearchConcept[]>([]);
  const [nameSuggestions, setNameSuggestions] = useState<string[]>([]);
  const [products, setProducts] = useState<PublicProductSuggestionItem[]>([]);
  const [quickSuggestions, setQuickSuggestions] = useState<PublicQuickSuggestion[]>(
    FALLBACK_QUICK_SUGGESTIONS
  );
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Close dropdown on click outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Debounced multilingual suggestion & product search
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setProducts([]);
      setConcepts([]);
      setNameSuggestions([]);
      setMatchHint("");
      setActiveIndex(-1);
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    setIsLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await getPublicProductSuggestions(trimmed, 6, controller.signal);
        setProducts(res.products);
        setConcepts(res.concepts);
        setNameSuggestions(res.suggestions);
        setMatchHint(res.match_hint);
        if (res.quick_suggestions.length > 0) {
          setQuickSuggestions(res.quick_suggestions);
        }
        setActiveIndex(-1);
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          console.error("Search failed", err);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    }, 200);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const filteredStatic = useMemo(
    () =>
      STATIC_PAGES.filter(
        (page) =>
          page.title.toLowerCase().includes(query.toLowerCase()) ||
          page.type.toLowerCase().includes(query.toLowerCase())
      ),
    [query]
  );

  const navigateToSearch = (term: string) => {
    const q = term.trim();
    if (!q) return;
    setQuery(q);
    setIsOpen(false);
    const visitorId = getOrCreateVisitorId();
    if (visitorId) {
      trackPublicVisitorEvent({
        session_id: visitorId,
        path: `/products?search=${encodeURIComponent(q)}`,
        event_type: "PAGE_VIEW",
        search_query: q,
      }).catch(() => {});
    }
    router.push(`${ROUTES.public.products}?search=${encodeURIComponent(q)}`);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (activeIndex >= 0 && activeIndex < products.length) {
      const target = products[activeIndex];
      setIsOpen(false);
      router.push(`${ROUTES.public.products}/${target.id}`);
      return;
    }
    navigateToSearch(query);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (products.length > 0) {
        setActiveIndex((prev) => (prev + 1) % products.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (products.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? products.length - 1 : prev - 1));
      }
    } else if (e.key === "Escape") {
      setIsOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div className="relative w-full max-w-xl" ref={containerRef}>
      <form
        onSubmit={handleSubmit}
        className="flex h-11 w-full items-center overflow-hidden rounded-full border border-border/80 bg-background focus-within:ring-2 focus-within:ring-primary/20 focus-within:border-primary/50 transition-all shadow-sm"
      >
        <div className="flex h-full items-center justify-center pl-4 pr-2 text-muted-foreground">
          <Search className="h-5 w-5" />
        </div>
        <input
          type="text"
          // A placeholder is not a label: it disappears the moment someone
          // types, and screen readers are inconsistent about announcing it.
          aria-label="Search products in English, Bengali, or Hindi"
          placeholder="Search bed, palang, খাট, अलमारी, fridge..."
          className="h-full w-full bg-transparent px-2 text-sm text-foreground outline-none focus:outline-none focus:ring-0 focus-visible:outline-none placeholder:text-muted-foreground/70"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
          }}
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleKeyDown}
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setQuery("");
              setProducts([]);
              setConcepts([]);
              setNameSuggestions([]);
              setMatchHint("");
              setActiveIndex(-1);
            }}
            className="flex h-full items-center justify-center px-4 text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </form>

      {/* Autocomplete Dropdown */}
      {isOpen && (
        <div className="absolute top-[calc(100%+8px)] right-0 z-50 w-full min-w-[300px] sm:min-w-[460px] max-w-[100vw] overflow-hidden rounded-2xl border border-border bg-card shadow-2xl animate-in fade-in slide-in-from-top-2 duration-150">
          <div className="max-h-[72vh] overflow-y-auto p-2">
            {/* Empty state: teach users they can search in EN / BN / HI */}
            {!query.trim() && (
              <div className="p-2">
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <Languages className="h-3.5 w-3.5 text-primary" />
                  Search in English, বাংলা, or हिंदी
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {quickSuggestions.map((item) => (
                    <button
                      key={item.query}
                      type="button"
                      onClick={() => navigateToSearch(item.query)}
                      className="rounded-full border border-border/70 bg-muted/40 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {query.trim() && isLoading && (
              <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin" />
                <span className="ml-2 text-sm">Finding matching products...</span>
              </div>
            )}

            {query.trim() && !isLoading && (matchHint || concepts.length > 0) && (
              <div className="mb-2 rounded-xl bg-primary/5 px-3 py-2">
                {matchHint && (
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-primary">
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    <span>{matchHint}</span>
                  </div>
                )}
                {concepts.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {concepts.map((concept) => (
                      <button
                        key={concept.key}
                        type="button"
                        onClick={() => navigateToSearch(concept.label_en || concept.key)}
                        className="rounded-full border border-primary/25 bg-background px-2.5 py-1 text-[11px] font-semibold text-foreground transition-colors hover:bg-primary hover:text-primary-foreground"
                      >
                        {concept.display_label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {query.trim() && !isLoading && nameSuggestions.length > 0 && (
              <div className="mb-2">
                <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Suggested Names
                </div>
                <div className="flex flex-wrap gap-1.5 px-2 py-1">
                  {nameSuggestions.slice(0, 5).map((label) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => navigateToSearch(label)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1 text-xs text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                    >
                      <Search className="h-3 w-3 opacity-60" />
                      <span className="max-w-[200px] truncate">{label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {query.trim() && !isLoading && products.length > 0 && (
              <div className="mb-2">
                <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Products
                </div>
                {products.map((p, idx) => (
                  <Link
                    key={p.id}
                    href={`${ROUTES.public.products}/${p.id}`}
                    onClick={() => setIsOpen(false)}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors ${
                      idx === activeIndex ? "bg-primary/10" : "hover:bg-muted"
                    }`}
                  >
                    {p.image ? (
                      <img src={p.image} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted/50">
                        <Search className="h-4 w-4 text-muted-foreground" />
                      </div>
                    )}
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm font-medium text-foreground">{p.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {p.subcategory || p.category}
                      </span>
                    </div>
                    {Number(p.base_price) > 0 && (
                      <span className="shrink-0 text-xs font-semibold text-foreground">
                        {formatRupee(Number(p.base_price))}
                      </span>
                    )}
                  </Link>
                ))}
                <Link
                  href={`${ROUTES.public.products}?search=${encodeURIComponent(query.trim())}`}
                  onClick={() => setIsOpen(false)}
                  className="mt-1 flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium text-primary transition-colors hover:bg-primary/10"
                >
                  View all results for &ldquo;{query}&rdquo;
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            )}

            {query.trim() && !isLoading && filteredStatic.length > 0 && (
              <div>
                <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Pages &amp; Information
                </div>
                {filteredStatic.map((page) => (
                  <Link
                    key={page.href}
                    href={page.href}
                    onClick={() => setIsOpen(false)}
                    className="flex items-center justify-between rounded-xl px-3 py-2 transition-colors hover:bg-muted"
                  >
                    <span className="text-sm font-medium text-foreground">{page.title}</span>
                    <span className="text-xs text-muted-foreground">{page.type}</span>
                  </Link>
                ))}
              </div>
            )}

            {query.trim() && !isLoading && products.length === 0 && filteredStatic.length === 0 && (
              <div className="py-6 text-center">
                <div className="text-sm text-muted-foreground">
                  No results found for &ldquo;{query}&rdquo;
                </div>
                <div className="mt-2 flex flex-wrap justify-center gap-1.5 px-3">
                  {quickSuggestions.slice(0, 4).map((item) => (
                    <button
                      key={item.query}
                      type="button"
                      onClick={() => navigateToSearch(item.query)}
                      className="rounded-full border border-border/70 px-2.5 py-1 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-primary"
                    >
                      Try {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
