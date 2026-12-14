import type { Metadata } from "next";

import { brandConfig } from "@/config/brand";
import type { ResolvedPublicBusinessProfile } from "@/lib/public-profile";

const fallbackBaseUrl = "https://subidha.example.com";
const defaultSiteName = "Subidha Furniture";
const defaultDescription =
  "Subidha Furniture public site for Subidha EMI (SFEMI) Advance EMI, rent, lease, direct sale, product enquiry, and clear customer policies.";
const productsSearchPath = "/products?search={search_term_string}";

export function getPublicSiteUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_SITE_URL || fallbackBaseUrl).trim();
  return raw.replace(/\/+$/, "");
}

export function absolutePublicUrl(path = "/"): string {
  const trimmed = path.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const normalizedPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${getPublicSiteUrl()}${normalizedPath}`;
}

function defaultSocialImagePath(): string {
  return "/images/hero_living_room.jpg";
}

export function buildPublicMetadata(input: {
  title: string;
  description: string;
  path: string;
  imagePath?: string;
  noIndex?: boolean;
}): Metadata {
  const canonicalPath = input.path.startsWith("/") ? input.path : `/${input.path}`;
  const title = input.title === "Home" ? defaultSiteName : `${input.title} | ${defaultSiteName}`;
  const description = input.description || defaultDescription;
  const imageUrl = absolutePublicUrl(input.imagePath || defaultSocialImagePath());
  const url = absolutePublicUrl(canonicalPath);

  return {
    metadataBase: new URL(getPublicSiteUrl()),
    // `absolute` opts out of the root layout's "%s | Subidha Furniture"
    // template. This function has already composed the full title, so letting
    // the template run again produced "Subidha Furniture | Subidha Furniture"
    // on the homepage — the first thing a screen reader announces, and the
    // text that shows in a search result and a bookmark.
    title: { absolute: title },
    description,
    alternates: { canonical: canonicalPath },
    robots: input.noIndex
      ? { index: false, follow: false }
      : {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            "max-image-preview": "large",
            "max-snippet": -1,
            "max-video-preview": -1,
          },
        },
    openGraph: {
      title,
      description,
      url,
      siteName: defaultSiteName,
      type: "website",
      locale: "en_IN",
      images: [
        {
          url: imageUrl,
          width: 1200,
          height: 630,
          alt: `${defaultSiteName} public website`,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [imageUrl],
    },
  };
}

export function buildOrganizationJsonLd(profile?: Partial<ResolvedPublicBusinessProfile>) {
  const name = profile?.resolved_display_name || profile?.display_name || defaultSiteName;
  const url = getPublicSiteUrl();
  const logo = profile?.resolved_logo_src || brandConfig.publicLogoSrc;
  const sameAs = [profile?.facebook_url, profile?.instagram_url, profile?.youtube_url]
    .map((value) => (value || "").trim())
    .filter(Boolean);

  return {
    "@context": "https://schema.org",
    "@type": "FurnitureStore",
    "@id": `${url}/#organization`,
    name,
    description: profile?.meta_description || profile?.resolved_tagline || profile?.tagline || defaultDescription,
    url,
    logo: absolutePublicUrl(logo),
    image: absolutePublicUrl(defaultSocialImagePath()),
    areaServed: {
      "@type": "AdministrativeArea",
      name: profile?.seo_local_area || "Asansol, West Bengal, India",
    },
    address: profile?.address_text
      ? {
          "@type": "PostalAddress",
          streetAddress: profile.address_text,
          addressLocality: "Asansol",
          addressRegion: "West Bengal",
          addressCountry: "IN",
        }
      : undefined,
    telephone: profile?.resolved_phones?.length ? profile.resolved_phones : profile?.support_phone || undefined,
    email: profile?.support_email || undefined,
    sameAs: sameAs.length > 0 ? sameAs : undefined,
  };
}

export function buildWebsiteJsonLd() {
  const url = getPublicSiteUrl();

  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${url}/#website`,
    name: defaultSiteName,
    url,
    publisher: { "@id": `${url}/#organization` },
    inLanguage: ["en-IN", "bn-IN", "hi-IN"],
    potentialAction: {
      "@type": "SearchAction",
      target: `${url}${productsSearchPath}`,
      "query-input": "required name=search_term_string",
    },
  };
}

export function buildBreadcrumbJsonLd(items: Array<{ name: string; path?: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      ...(item.path ? { item: absolutePublicUrl(item.path) } : {}),
    })),
  };
}

/**
 * FAQPage JSON-LD. Only pass FAQs that are also rendered visibly on the page —
 * Google requires FAQ structured data to match on-page content.
 */
export function buildFaqJsonLd(faqs: ReadonlyArray<{ question: string; answer: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: { "@type": "Answer", text: faq.answer },
    })),
  };
}

/**
 * ItemList JSON-LD for a category landing page. Pass only public-visible items;
 * never include internal cost/stock/accounting fields.
 */
export function buildItemListJsonLd(items: ReadonlyArray<{ name: string; path: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      url: absolutePublicUrl(item.path),
    })),
  };
}

/**
 * Product JSON-LD for a public product detail page. Uses only public-safe
 * fields. Deliberately omits `review`, `aggregateRating`, and stock
 * `availability` — there is no verified review system and internal stock must
 * not be exposed. `Offer` is included only when a valid public price exists.
 */
export function buildProductJsonLd(input: {
  name: string;
  path: string;
  description?: string | null;
  image?: string | null;
  category?: string | null;
  sku?: string | null;
  price?: string | number | null;
}) {
  const numericPrice = Number(input.price);
  const hasPrice = Number.isFinite(numericPrice) && numericPrice > 0;
  const payload: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: input.name,
    url: absolutePublicUrl(input.path),
    brand: { "@type": "Brand", name: defaultSiteName },
  };
  if (input.description) payload.description = input.description;
  if (input.image) payload.image = [input.image];
  if (input.category) payload.category = input.category;
  if (input.sku) payload.sku = input.sku;
  if (hasPrice) {
    payload.offers = {
      "@type": "Offer",
      priceCurrency: "INR",
      price: String(Math.round(numericPrice)),
      url: absolutePublicUrl(input.path),
      seller: { "@type": "Organization", name: defaultSiteName },
    };
  }
  return payload;
}
