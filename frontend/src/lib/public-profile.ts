import { cache } from "react";

import { brandConfig } from "@/config/brand";
import { getPublicBusinessProfile, type PublicBusinessProfile } from "@/lib/public-api";

export type ResolvedPublicBusinessProfile = PublicBusinessProfile & {
  resolved_display_name: string;
  resolved_tagline: string;
  resolved_whatsapp_link: string | null;
  resolved_logo_src: string;
  resolved_primary_phone: string | null;
  resolved_phones: string[];
};

function normalizePhoneDigits(raw: string): string {
  const digits = Array.from(raw || "")
    .filter((ch) => ch >= "0" && ch <= "9")
    .join("");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  return digits;
}

function phoneDedupeKey(raw: string): string {
  const normalized = normalizePhoneDigits(raw);
  return normalized.replace(/^0+/, "") || normalized || raw.trim().toLowerCase();
}

function resolveContactPhones(profile: PublicBusinessProfile | null): string[] {
  if (!profile) return [];
  const candidates: string[] = [
    ...(Array.isArray(profile.contact_phones) ? profile.contact_phones : []),
    profile.primary_phone || "",
    profile.support_phone || "",
    profile.alternate_phone || "",
  ];
  const waDigits = normalizePhoneDigits(profile.whatsapp_phone || "");
  if (waDigits.length === 10) {
    candidates.push(`+91${waDigits}`);
  }
  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const raw of candidates) {
    const cleaned = (raw || "").trim();
    if (!cleaned) continue;
    const key = phoneDedupeKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(cleaned);
  }
  return resolved;
}

function resolveWhatsAppLink(profile: PublicBusinessProfile | null): string | null {
  if (!profile) return null;
  const direct = (profile.whatsapp_link || "").trim();
  if (direct) return direct;

  const digits = normalizePhoneDigits(profile.whatsapp_phone || "");
  if (digits.length === 10) return `https://wa.me/91${digits}`;
  return null;
}

export const getResolvedPublicBusinessProfile = cache(
  async (): Promise<ResolvedPublicBusinessProfile> => {
    const profile = await getPublicBusinessProfile().catch(() => null);

    const displayName =
      (profile?.display_name || "").trim() ||
      brandConfig.companyName;

    const tagline =
      (profile?.tagline || "").trim() ||
      "Designed for the way you live · Structured monthly plans and transparent winner publishing";

    const logoSrc =
      (profile?.public_logo_url || "").trim() ||
      brandConfig.publicLogoSrc;

    const resolvedPhones = resolveContactPhones(profile);

    return {
      ...(profile || {}),
      resolved_display_name: displayName,
      resolved_tagline: tagline,
      resolved_whatsapp_link: resolveWhatsAppLink(profile),
      resolved_logo_src: logoSrc,
      resolved_primary_phone: resolvedPhones[0] || null,
      resolved_phones: resolvedPhones,
    };
  }
);

