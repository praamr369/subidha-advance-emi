import { getAccessToken } from "@/lib/auth/session";
import { API_BASE_URL } from "@/lib/constants";
import { resolveApiMediaUrl } from "@/lib/media";
import type { ArModel } from "@/lib/model-viewer";
import type { DocumentPrintSettings } from "@/services/business-setup";

export type PublicStats = {
  total_batches: number;
  total_subscriptions: number;
  active_subscriptions: number;
  active_rent_subscriptions: number;
  active_lease_subscriptions: number;
  total_winners: number;
  batch_total_capacity: number;
  batch_available_seats: number;
  batch_reserved_seats: number;
};

export type PublicWinner = {
  id: number;
  batch: string;
  batch_code: string;
  batch_name?: string;
  month: number;
  draw_month: number;
  draw_date: string;
  draw_datetime?: string;
  revealed_at?: string | null;
  lucky_id: string | null;
  winner_lucky_number?: number | null;
  winner_name_masked?: string | null;
  product_name?: string | null;
  committed_hash?: string | null;
  public_commit_hash?: string | null;
  verification_status?: string | null;
  waived_emi_count?: number;
  waived_amount?: string;
  /** Resolved catalogue image for the winner's subscription product, when present. */
  product_image?: string | null;
};

export type PublicLuckyDrawSummary = {
  id: number;
  batch_code: string;
  draw_month: number;
  draw_date: string;
  commitment_published_at?: string | null;
  reveal_timestamp?: string | null;
  public_commit_hash?: string | null;
  eligible_snapshot_count?: number;
  public_verification_status?: string | null;
  verification_status?: string | null;
  public_explanation?: string | null;
  winner_benefit_note?: string | null;
  waiver_scope?: string | null;
  winner_name_masked?: string | null;
  winner_lucky_number?: number | null;
  product_name?: string | null;
  product_image?: string | null;
  waived_emi_count?: number;
  waived_amount?: string | null;
};

export type PublicLuckyDrawSummaryResponse = {
  draw: PublicLuckyDrawSummary | null;
};

export type PublicLuckyDrawCertificateResponse = {
  certificate: PublicLuckyDrawSummary | null;
};

export type PublicLuckyDrawVerification = {
  id: number;
  batch_code: string;
  draw_month: number;
  public_commit_hash?: string | null;
  commitment_published_at?: string | null;
  reveal_timestamp?: string | null;
  eligible_snapshot_count?: number;
  public_verification_status?: string | null;
  verification_status?: string | null;
  revealed_seed?: string | null;
  hash_matches?: boolean | null;
  recalculated_hash?: string | null;
  verification_message?: string | null;
  public_explanation?: string | null;
};

export type PublicLuckyDrawVerificationResponse = {
  verification: PublicLuckyDrawVerification | null;
};

export type PublicLuckyDrawWinnerResponse = {
  winner: PublicLuckyDrawSummary | null;
};

export type PublicLatestWinnerResponse = {
  winner: PublicWinner | null;
};

export type PublicWinnerHistoryResponse = {
  count: number;
  limit: number;
  results: PublicWinner[];
};

export type PublicLeadPayload = {
  name: string;
  phone: string;
  email?: string;
  city?: string;
  product_id?: number;
  interested_product?: string;
  preferred_emi_amount?: string | number;
  notes?: string;
  source?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  referrer?: string;
  session_id?: string;
  hp_field?: string;
};

export type PublicLeadResponse = {
  message: string;
  lead_id?: number;
  created_at?: string;
  data: PublicLeadPayload;
};

export type PublicProduct = {
  id: number;
  product_code: string;
  name: string;
  /** SEO-enriched name: base name + key variant attributes (Size, Material, etc.). Falls back to name. */
  seo_name?: string | null;
  base_price: string;
  /** Min/max price across active variant SKUs. Present on blueprint products where base_price=0. */
  price_range?: { min: string; max: string; count: number } | null;
  /** True when this Product record is a variant SKU (not the base blueprint). */
  is_variant_page?: boolean;
  /** ID of the base Product when this is a variant page. */
  parent_product_id?: number | null;
  /** product_code (URL slug) of the base Product when this is a variant page. */
  parent_product_code?: string | null;
  /** The attributes that define this specific variant (e.g. {Size: "King (6x7)"}). */
  selected_attributes?: Record<string, string>;
  /** Other variant Products under the same blueprint. */
  sibling_variants?: Array<{
    product_id: number;
    product_code: string;
    sku: string;
    label: string;
    price: string;
    image?: string | null;
    attributes: Record<string, string>;
    is_current: boolean;
  }> | null;
  category?: string | null;
  /** Canonical public category slug from the category master (SEO-3). */
  category_slug?: string | null;
  subcategory?: string | null;
  image?: string | null;
  video?: string | null;
  /** Optional extra gallery URLs when the API provides them (deduped with `image` on the client). */
  gallery_images?: string[] | null;
  /** PIM gallery video URLs */
  gallery_videos?: string[] | null;
  /** "View in your room" AR: uploaded model or auto size preview; null when neither exists. */
  ar_model?: ArModel | null;
  description?: string | null;
  pim_description?: string | null;
  stock_status?: "IN_STOCK" | "MAKE_TO_ORDER";
  pim_attributes?: Array<{ name: string; value: string }>;
  pim_variants?: Array<{
    id: number;
    sku: string;
    price: string;
    attributes: Record<string, string>;
    is_low_stock: boolean;
    stock_status?: "IN_STOCK" | "MAKE_TO_ORDER";
    image?: string | null;
    product_id?: number | null;
    product_code?: string | null;
  }>;
  /** Cash / EMI / rent / lease pricing with live offer discounts applied. */
  scheme_pricing?: ProductSchemePricing | null;
  rent_yield_estimates?: { short_tenure_min: string; short_tenure_max: string; long_tenure_min: string; long_tenure_max: string } | null;
};

/** One selectable tenure within a scheme. */
export type SchemeTenureQuote = {
  tenure_months: number;
  monthly_amount: string;
  /** Rent/lease only; null for cash and EMI. */
  security_deposit_percent: string | null;
  security_deposit_amount: string | null;
  /** Security deposit + first instalment. */
  upfront_total: string;
  template_code: string;
};

/** Public shape: offer name and saving only — internal codes stay server-side. */
export type SchemeDiscount = {
  package_name: string;
  amount_off: string;
};

export type SchemeQuote = {
  scheme: PublicScheme;
  available: boolean;
  base_price: string;
  effective_price: string;
  has_discount: boolean;
  discount: SchemeDiscount | null;
  lowest_monthly: string | null;
  tenures: SchemeTenureQuote[];
};

export type PublicScheme = "CASH" | "EMI" | "RENT" | "LEASE";

/** Shared rules so a customer-typed tenure recalculates to the same figures the server would return. */
export type SchemePricingRules = {
  tenure_min: number;
  tenure_max: number;
  tenure_presets: number[];
  deposit_schemes: PublicScheme[];
  deposit_bands: Array<{ up_to: string | null; percent: string }>;
  monthly_yield_percent?: Partial<Record<"RENT" | "LEASE", string>>;
};

export type ProductSchemePricing = {
  product_id: number;
  product_code: string | null;
  priced_on: string;
  cash_price: string | null;
  cash_base_price: string | null;
  cash_has_discount: boolean;
  lowest_monthly: string | null;
  available_schemes: PublicScheme[];
  has_active_batches: boolean;
  schemes: Partial<Record<PublicScheme, SchemeQuote>>;
  rules: SchemePricingRules;
};

export type PublicBusinessProfile = {
  display_name?: string;
  tagline?: string;
  hero_title?: string;
  hero_subtitle?: string;
  support_phone?: string;
  primary_phone?: string;
  alternate_phone?: string;
  contact_phones?: string[];
  support_email?: string;
  whatsapp_phone?: string;
  whatsapp_link?: string;
  facebook_url?: string;
  instagram_url?: string;
  youtube_url?: string;
  address_text?: string;
  map_url?: string;
  business_hours?: string;
  public_logo_url?: string;
  google_analytics_id?: string;
  meta_pixel_id?: string;
  google_search_console_id?: string;
  seo_local_area?: string;
  meta_title?: string;
  meta_description?: string;
  meta_keywords?: string;
  updated_at?: string;
  upi_id?: string;
  merchant_name?: string;
  is_gateway_enabled?: boolean;
  is_autopay_enabled?: boolean;
};

export type PublicPolicyPage = {
  slug: string;
  version: number;
  category: string;
  title: string;
  summary: string;
  content: string;
  rendered_content?: string;
  effective_date?: string | null;
  published_at?: string | null;
  updated_at?: string | null;
};

export type PublicPolicyListItem = {
  slug: string;
  version: number;
  category: string;
  title: string;
  summary: string;
  effective_date?: string | null;
  published_at?: string | null;
  updated_at?: string | null;
};

export type PublicPolicyListResponse = {
  count: number;
  results: PublicPolicyListItem[];
};

export type PublicPolicyDetailResponse = {
  policy: PublicPolicyPage | null;
};

export type PublicBusinessComplianceSummary = {
  business_name: string;
  business_location: string;
  website_url: string;
  business_phone: string;
  business_email: string;
  business_address: string;
  gst_status_text: string;
  udyam_status_text: string;
  public_documents: Array<{
    document_type: string;
    title: string;
    verification_status: string;
    public_summary: string;
    verified_at?: string | null;
  }>;
  private_document_disclaimer: string;
};

type PublicBusinessProfileResponse = {
  profile: PublicBusinessProfile | null;
  document_branding?: DocumentPrintSettings | null;
};

export type PublicProductCategory = {
  id: number;
  name: string;
  slug: string;
  icon: string | null;
  image: string | null;
  display_order: number;
};

export type PublicSearchConcept = {
  key: string;
  label_en: string;
  label_bn: string;
  label_hi: string;
  display_label: string;
};

export type PublicProductSearchMeta = {
  mode: string;
  matched_concepts: PublicSearchConcept[];
  match_hint: string;
  expanded_terms: string[];
  total_matched?: number;
};

export type PublicProductSuggestionItem = {
  id: number;
  product_code: string;
  name: string;
  category: string;
  subcategory: string;
  base_price: string;
  image: string | null;
  matched_label: string;
};

export type PublicQuickSuggestion = {
  query: string;
  label: string;
};

export type PublicProductSuggestionsResponse = {
  query: string;
  mode: string;
  match_hint: string;
  concepts: PublicSearchConcept[];
  suggestions: string[];
  quick_suggestions: PublicQuickSuggestion[];
  products: PublicProductSuggestionItem[];
};

type PublicProductsResponse = {
  count: number;
  next?: string | null;
  previous?: string | null;
  results: PublicProduct[];
  search_meta?: PublicProductSearchMeta;
};

type FetchPublicOptions = RequestInit & {
  cache?: RequestCache;
};

function buildPublicApiUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

async function parseResponseBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") || "";

  if (contentType.includes("application/json")) {
    return response.json().catch(() => null);
  }

  return response.text().catch(() => null);
}

function resolveErrorMessage(body: unknown, fallback: string): string {
  if (typeof body === "string" && body.trim()) {
    return body;
  }

  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;

    if (typeof record.detail === "string" && record.detail.trim()) {
      return record.detail;
    }

    if (typeof record.message === "string" && record.message.trim()) {
      return record.message;
    }

    if (typeof record.error === "string" && record.error.trim()) {
      return record.error;
    }
  }

  return fallback;
}

async function fetchPublic<T>(
  path: string,
  options: FetchPublicOptions = {},
  fallbackMessage = "Unable to load public data."
): Promise<T> {
  const response = await fetch(buildPublicApiUrl(path), {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.headers || {}),
    },
  });

  const body = await parseResponseBody(response);

  if (!response.ok) {
    throw new Error(resolveErrorMessage(body, fallbackMessage));
  }

  return body as T;
}

function normalizePublicProduct(product: PublicProduct): PublicProduct {
  const next: PublicProduct = {
    ...product,
    image: resolveApiMediaUrl(product.image),
  };
  if (Array.isArray(product.gallery_images)) {
    next.gallery_images = product.gallery_images
      .map((url) => resolveApiMediaUrl(url))
      .filter((url): url is string => Boolean(url));
  }
  if (product.ar_model) {
    const src = resolveApiMediaUrl(product.ar_model.src);
    next.ar_model = src
      ? { ...product.ar_model, src, ios_src: resolveApiMediaUrl(product.ar_model.ios_src) }
      : null;
  }
  return next;
}

function normalizePublicWinner(row: PublicWinner): PublicWinner {
  return {
    ...row,
    product_image: resolveApiMediaUrl(row.product_image),
  };
}

function normalizePublicLuckyDraw(row: PublicLuckyDrawSummary): PublicLuckyDrawSummary {
  return {
    ...row,
    product_image: resolveApiMediaUrl(row.product_image),
  };
}

/** Opt-in short-lived Data Cache for server renders that can tolerate slightly stale public data. */
type PublicCacheOptions = { revalidate?: number };

function publicCacheInit(cache?: PublicCacheOptions): FetchPublicOptions {
  return cache?.revalidate ? { next: { revalidate: cache.revalidate } } : { cache: "no-store" };
}

export async function getPublicStats(cache?: PublicCacheOptions): Promise<PublicStats> {
  return fetchPublic<PublicStats>(
    "/public/stats/",
    publicCacheInit(cache),
    "Unable to load live business stats right now."
  );
}

export async function getPublicLatestWinner(cache?: PublicCacheOptions): Promise<PublicLatestWinnerResponse> {
  const payload = await fetchPublic<PublicLatestWinnerResponse>(
    "/public/latest-winner/",
    publicCacheInit(cache),
    "Unable to load the latest winner right now."
  );
  return {
    winner: payload.winner ? normalizePublicWinner(payload.winner) : null,
  };
}

export async function getPublicLuckyDrawLatestSummary(): Promise<PublicLuckyDrawSummaryResponse> {
  const payload = await fetchPublic<PublicLuckyDrawSummaryResponse>(
    "/public/lucky-draws/latest/",
    { cache: "no-store" },
    "Unable to load the latest Lucky Draw summary right now."
  );
  return {
    draw: payload.draw ? normalizePublicLuckyDraw(payload.draw) : null,
  };
}

export async function getPublicLuckyDrawSummary(drawId: number | string): Promise<PublicLuckyDrawSummaryResponse> {
  const payload = await fetchPublic<PublicLuckyDrawSummaryResponse>(
    `/public/lucky-draws/${drawId}/trust-summary/`,
    { cache: "no-store" },
    "Unable to load the Lucky Draw summary right now."
  );
  return {
    draw: payload.draw ? normalizePublicLuckyDraw(payload.draw) : null,
  };
}

export async function getPublicLuckyDrawCertificate(
  drawId: number | string
): Promise<PublicLuckyDrawCertificateResponse> {
  const payload = await fetchPublic<PublicLuckyDrawCertificateResponse>(
    `/public/lucky-draws/${drawId}/certificate/`,
    { cache: "no-store" },
    "Unable to load the Lucky Draw certificate right now."
  );
  return {
    certificate: payload.certificate ? normalizePublicLuckyDraw(payload.certificate) : null,
  };
}

export async function getPublicLuckyDrawVerification(
  drawId: number | string
): Promise<PublicLuckyDrawVerificationResponse> {
  return fetchPublic<PublicLuckyDrawVerificationResponse>(
    `/public/lucky-draws/${drawId}/verification/`,
    { cache: "no-store" },
    "Unable to load the Lucky Draw verification right now."
  );
}

export async function getPublicLuckyDrawWinner(
  drawId: number | string
): Promise<PublicLuckyDrawWinnerResponse> {
  const payload = await fetchPublic<PublicLuckyDrawWinnerResponse>(
    `/public/lucky-draws/${drawId}/winner/`,
    { cache: "no-store" },
    "Unable to load the Lucky Draw winner right now."
  );
  return {
    winner: payload.winner ? normalizePublicLuckyDraw(payload.winner) : null,
  };
}

export async function getPublicWinnerHistory(
  limit = 24
): Promise<PublicWinnerHistoryResponse> {
  const params = new URLSearchParams();
  params.set("limit", String(limit));

  const payload = await fetchPublic<PublicWinnerHistoryResponse>(
    `/public/winner-history/?${params.toString()}`,
    { cache: "no-store" },
    "Unable to load winner history right now."
  );
  return {
    ...payload,
    results: payload.results.map(normalizePublicWinner),
  };
}

export async function getPublicWinners(
  limit = 12
): Promise<PublicWinnerHistoryResponse> {
  const params = new URLSearchParams();
  params.set("limit", String(limit));

  const payload = await fetchPublic<PublicWinnerHistoryResponse>(
    `/public/winners/?${params.toString()}`,
    { cache: "no-store" },
    "Unable to load winners right now."
  );
  return {
    ...payload,
    results: payload.results.map(normalizePublicWinner),
  };
}

export async function listPublicProductCategories(): Promise<PublicProductCategory[]> {
  const payload = await fetchPublic<{ results: PublicProductCategory[] }>(
    "/public/product-categories/",
    { cache: "no-store" },
    "Unable to load categories right now."
  );
  return payload.results || [];
}

export async function listPublicProducts(options?: {
  page?: number;
  limit?: number;
  search?: string;
  category?: string;
  subcategory?: string;
  min_price?: number;
  max_price?: number;
  ordering?: string;
  include_variants?: boolean;
  /** Server renders only: cache the response for this many seconds. */
  revalidate?: number;
}): Promise<{
  products: PublicProduct[];
  count: number;
  next?: string | null;
  previous?: string | null;
  search_meta?: PublicProductSearchMeta;
}> {
  const params = new URLSearchParams();
  if (options?.page) params.set("page", String(options.page));
  if (options?.limit) params.set("page_size", String(options.limit));
  if (options?.search) params.set("search", options.search);
  if (options?.category) params.set("category", options.category);
  if (options?.subcategory) params.set("subcategory", options.subcategory);
  if (options?.min_price) params.set("min_price", String(options.min_price));
  if (options?.max_price) params.set("max_price", String(options.max_price));
  if (options?.ordering) params.set("ordering", options.ordering);
  if (options?.include_variants) params.set("include_variants", "true");

  const qs = params.toString() ? `?${params.toString()}` : "";
  const payload = await fetchPublic<PublicProductsResponse>(
    `/public/products/${qs}`,
    publicCacheInit(options),
    "Unable to load products right now."
  );

  const products = Array.isArray(payload.results)
    ? payload.results.map((product) => normalizePublicProduct(product))
    : [];

  return {
    products,
    count: typeof payload.count === "number" ? payload.count : products.length,
    next: payload.next,
    previous: payload.previous,
    search_meta: payload.search_meta,
  };
}

export async function getPublicProductSuggestions(
  query: string,
  limit = 8,
  signal?: AbortSignal
): Promise<PublicProductSuggestionsResponse> {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  params.set("limit", String(limit));

  const payload = await fetchPublic<PublicProductSuggestionsResponse>(
    `/public/products/suggestions/?${params.toString()}`,
    { cache: "no-store", signal },
    "Unable to load product suggestions right now."
  );

  return {
    query: payload.query || "",
    mode: payload.mode || "quick",
    match_hint: payload.match_hint || "",
    concepts: Array.isArray(payload.concepts) ? payload.concepts : [],
    suggestions: Array.isArray(payload.suggestions) ? payload.suggestions : [],
    quick_suggestions: Array.isArray(payload.quick_suggestions) ? payload.quick_suggestions : [],
    products: Array.isArray(payload.products)
      ? payload.products.map((item) => ({
          ...item,
          image: resolveApiMediaUrl(item.image),
        }))
      : [],
  };
}

export async function getPublicProductDetail(
  id: string | number
): Promise<PublicProduct | null> {
  try {
    const product = await fetchPublic<PublicProduct>(
      `/public/products/${id}/`,
      { cache: "no-store" },
      "Unable to load product details right now."
    );

    return normalizePublicProduct(product);
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes("not found")) {
      return null;
    }

    throw error;
  }
}

export async function submitPublicLead(
  payload: PublicLeadPayload
): Promise<PublicLeadResponse> {
  let enrichedPayload: PublicLeadPayload = { ...payload };

  // Attach stored UTM attribution and session tracking if available
  if (typeof window !== "undefined") {
    try {
      const raw = sessionStorage.getItem("subidha_utm_attribution");
      if (raw) {
        const attribution = JSON.parse(raw) as Record<string, string>;
        enrichedPayload = {
          utm_source: attribution.utm_source,
          utm_medium: attribution.utm_medium,
          utm_campaign: attribution.utm_campaign,
          referrer: attribution.referrer,
          ...enrichedPayload,
        };
      }
      const visId = localStorage.getItem("subidha_visitor_id");
      if (visId && !enrichedPayload.session_id) {
        enrichedPayload.session_id = visId;
      }
    } catch {
      // Ignore storage errors in restricted browser environments
    }
  }

  const response = await fetchPublic<PublicLeadResponse>(
    "/public/leads/",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(enrichedPayload),
    },
    "Unable to submit your enquiry right now."
  );

  // Trigger Google Analytics lead conversion event
  if (typeof window !== "undefined") {
    try {
      if (typeof window.gtag === "function") {
        window.gtag("event", "generate_lead", {
          event_category: "crm_lead",
          event_label: payload.interested_product || "General Enquiry",
          value: payload.preferred_emi_amount ? Number(payload.preferred_emi_amount) : undefined,
        });
      }
    } catch {
      // Ignore analytics dispatch errors
    }
  }

  return response;
}

export async function getPublicBusinessProfile(): Promise<PublicBusinessProfile | null> {
  const payload = await fetchPublic<PublicBusinessProfileResponse>(
    "/public/business-profile/",
    { cache: "no-store" },
    "Unable to load public business profile right now."
  );

  return payload.profile ?? null;
}

export async function getPublicDocumentBranding(): Promise<DocumentPrintSettings | null> {
  const payload = await fetchPublic<PublicBusinessProfileResponse>(
    "/public/business-profile/",
    { cache: "no-store" },
    "Unable to load public business profile right now."
  );

  if (payload.document_branding) {
    return payload.document_branding;
  }
  if (payload.profile) {
    return {
      business_name: payload.profile.merchant_name || payload.profile.display_name || "",
      business_tagline: payload.profile.tagline || "",
      print_address: payload.profile.address_text || "",
      print_phone: payload.profile.support_phone || "",
      print_email: payload.profile.support_email || "",
      print_website: "",
      business_logo_url: payload.profile.public_logo_url || "",
      upi_id: payload.profile.upi_id || "",
    };
  }
  return null;
}

export async function listPublicPolicies(): Promise<PublicPolicyListResponse> {
  return fetchPublic<PublicPolicyListResponse>(
    "/public/policies/",
    { cache: "no-store" },
    "Unable to load public policies right now."
  );
}

export async function getPublicPolicyBySlug(slug: string): Promise<PublicPolicyPage | null> {
  try {
    const payload = await fetchPublic<PublicPolicyDetailResponse>(
      `/public/policies/${slug}/`,
      { cache: "no-store" },
      "Unable to load this policy right now."
    );
    return payload.policy ?? null;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.toLowerCase().includes("not found")
    ) {
      return null;
    }
    throw error;
  }
}

export async function getPublicBusinessComplianceSummary(): Promise<PublicBusinessComplianceSummary> {
  return fetchPublic<PublicBusinessComplianceSummary>(
    "/public/business-compliance/summary/",
    { cache: "no-store" },
    "Unable to load compliance summary right now."
  );
}

export interface ProductReactionSummary {
  product_id: number;
  product_name?: string;
  likes_count: number;
  dislikes_count: number;
  total_reactions: number;
  like_percentage: number;
  user_reaction: "LIKE" | "DISLIKE" | null;
  message?: string;
}

export async function getProductReactions(
  productIdentifier: string | number,
  sessionId?: string
): Promise<ProductReactionSummary> {
  const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : "";
  return fetchPublic<ProductReactionSummary>(
    `/public/products/${productIdentifier}/reactions/${query}`,
    { cache: "no-store" },
    "Unable to load product reactions."
  );
}

export async function reactToProduct(
  productIdentifier: string | number,
  payload: { session_id: string; is_like: boolean; hp_field?: string }
): Promise<ProductReactionSummary> {
  return fetchPublic<ProductReactionSummary>(
    `/public/products/${productIdentifier}/react/`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Unable to record your feedback right now."
  );
}

export type PublicRecommendationItem = {
  id: number;
  product_code?: string;
  slug?: string;
  name: string;
  category?: string;
  base_price?: number | string | null;
  image?: string | null;
  reason?: string;
  score?: number;
  emi_available?: boolean;
  direct_sale_enabled?: boolean;
  rent_enabled?: boolean;
  lease_enabled?: boolean;
};

export type PublicRecommendationsResponse = {
  results: PublicRecommendationItem[];
  personalized: boolean;
  signals_used: string[];
};

export async function getPublicRecommendations(
  limit = 8,
  sessionId?: string
): Promise<PublicRecommendationsResponse> {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (sessionId) params.set("session_id", sessionId);
  const headers: Record<string, string> = {};
  if (typeof window !== "undefined") {
    const token = getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  return fetchPublic<PublicRecommendationsResponse>(
    `/public/recommendations/?${params.toString()}`,
    { headers },
    "Unable to load recommendations right now."
  );
}

export async function trackPublicVisitorEvent(payload: {
  session_id: string;
  path: string;
  event_type?: string;
  product_id?: number | null;
  search_query?: string;
  referrer?: string;
  hp_field?: string;
}): Promise<{ status: string; session_id: string; product_id?: number | null }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (typeof window !== "undefined") {
    const token = getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  return fetchPublic<{ status: string; session_id: string; product_id?: number | null }>(
    "/public/analytics/track/",
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    },
    "Unable to record visitor analytics."
  );
}
