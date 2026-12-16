"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Star } from "lucide-react";

import { getPublicReviews } from "@/services/reviews";
import { buildClientDirectWhatsAppUrl } from "@/services/whatsapp";

export interface ReviewRequestWhatsAppButtonProps {
  customerName?: string | null;
  customerPhone?: string | null;
  contextLabel?: string | null;
  productName?: string | null;
  className?: string;
}

export default function ReviewRequestWhatsAppButton({
  customerName,
  customerPhone,
  contextLabel,
  productName,
  className = "",
}: ReviewRequestWhatsAppButtonProps) {
  const { data } = useQuery({
    queryKey: ["public", "reviews-links"],
    queryFn: getPublicReviews,
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const googleWriteUrl = data?.links?.google_write_url ?? null;

  const whatsappHref = useMemo(() => {
    const cleanPhone = (customerPhone || "").trim();
    if (!cleanPhone) return null;

    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "https://subidhafurnitureasansol.com";
    const webappReviewUrl = `${origin}/reviews`;

    const greetingName = (customerName || "Customer").trim();
    const subjectParts = [
      contextLabel?.trim(),
      productName?.trim() ? `(${productName.trim()})` : null,
    ].filter(Boolean);
    const subject =
      subjectParts.length > 0 ? subjectParts.join(" ") : "your furniture order";

    const lines = [
      `Namaste ${greetingName},`,
      "",
      `Thank you for choosing Subidha Furniture, Asansol for ${subject}!`,
      "We hope you are loving our products and service.",
      "",
      "Could you please take 30 seconds to share your valuable review?",
      `• Review on our Webapp: ${webappReviewUrl}`,
    ];

    if (googleWriteUrl) {
      lines.push(`• Review on Google Profile: ${googleWriteUrl}`);
    }

    lines.push(
      "",
      "Your feedback helps us serve you better.",
      "Thank you!",
      "Subidha Furniture, Asansol"
    );

    return buildClientDirectWhatsAppUrl({
      phone: cleanPhone,
      text: lines.join("\n"),
    });
  }, [customerName, customerPhone, contextLabel, productName, googleWriteUrl]);

  if (!whatsappHref) {
    return (
      <button
        type="button"
        disabled
        title="Customer phone number is required to send a WhatsApp review request"
        className={`inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-xs font-medium text-muted-foreground opacity-60 cursor-not-allowed ${className}`}
      >
        <Star className="h-3.5 w-3.5" />
        Request Review (WhatsApp)
      </button>
    );
  }

  return (
    <a
      href={whatsappHref}
      target="_blank"
      rel="noopener noreferrer"
      title="Send Google & Webapp review request via WhatsApp"
      className={`inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/60 ${className}`}
    >
      <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" />
      Request Review (WhatsApp)
    </a>
  );
}
