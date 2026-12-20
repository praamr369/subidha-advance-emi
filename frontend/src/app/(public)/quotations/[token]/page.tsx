"use client";

import { useEffect, useState } from "react";
import QRCode from "react-qr-code";
import {
  BookOpen,
  Download,
  ExternalLink,
  MessageCircle,
  Package,
  Printer,
  ShieldCheck,
} from "lucide-react";
import { useParams } from "next/navigation";

import { resolveApiMediaUrl } from "@/lib/media";
import {
  displayQuotationPlan,
  getPublicQuotation,
  type PublicBrochureQuotation,
} from "@/services/brochures";

function money(value: string | number | null | undefined): string {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric)
    ? new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
      }).format(numeric)
    : String(value ?? "₹0.00");
}

function resolveImg(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:")) {
    return url;
  }
  return resolveApiMediaUrl(url) || url;
}

export default function PublicQuotationPage() {
  const params = useParams<{ token: string }>();
  const [quotation, setQuotation] = useState<PublicBrochureQuotation | null>(null);
  const [error, setError] = useState("");
  const currentUrl =
    typeof window !== "undefined" ? window.location.href : "";

  useEffect(() => {
    if (!params.token) return;
    let active = true;
    getPublicQuotation(params.token)
      .then((payload) => {
        if (active) setQuotation(payload);
      })
      .catch((reason) => {
        if (active)
          setError(
            reason instanceof Error ? reason.message : "Unable to load quotation."
          );
      });
    return () => {
      active = false;
    };
  }, [params.token]);

  if (error) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16">
        <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-red-900">
          <h1 className="text-xl font-semibold">Quotation unavailable</h1>
          <p className="mt-2 text-sm">{error}</p>
        </div>
      </main>
    );
  }
  if (!quotation) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16 text-center text-muted-foreground">
        Loading quotation...
      </main>
    );
  }

  const rawPhone = quotation.business_contact.phone?.split(/[,/|]/)[0] ?? "";
  const phone = rawPhone.replace(/[^\d+]/g, "");
  const whatsapp = phone
    ? `https://wa.me/${phone.replace(/^\+/, "")}?text=${encodeURIComponent(
        `Hello, I am reviewing quotation ${quotation.quotation_no}. Please confirm availability and booking steps.`
      )}`
    : "";

  const planDisplay =
    quotation.quotation_type_display ||
    displayQuotationPlan(quotation.quotation_type);

  return (
    <main className="mx-auto max-w-5xl space-y-5 px-3 py-6 sm:px-4 sm:py-10 print:p-0">
      {/* Header Card */}
      <section className="rounded-3xl border border-border bg-card p-5 shadow-sm sm:p-7">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-primary">
              {quotation.business_contact.business_name || "Subidha Furniture"}
            </div>
            <h1 className="mt-1.5 text-2xl font-bold sm:text-3xl">
              Customer Quotation &amp; Rate Sheet
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {quotation.quotation_no} · {planDisplay}
            </p>
            {quotation.business_contact.address ? (
              <p className="mt-2 text-xs text-muted-foreground">
                {quotation.business_contact.address}
                {quotation.business_contact.phone
                  ? ` · ${quotation.business_contact.phone}`
                  : ""}
              </p>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-2xl bg-muted/60 px-4 py-3 text-xs sm:text-sm">
            <div>
              <div className="text-[11px] uppercase text-muted-foreground">Status</div>
              <div className="font-bold">{quotation.status}</div>
            </div>
            <div>
              <div className="text-[11px] uppercase text-muted-foreground">Valid Until</div>
              <div className="font-semibold">
                {quotation.validity_date || "On confirmation"}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase text-muted-foreground">Prepared For</div>
              <div className="font-semibold">{quotation.customer_display_name}</div>
            </div>
            <div>
              <div className="text-[11px] uppercase text-muted-foreground">Exp. Delivery</div>
              <div className="font-semibold">
                {quotation.expected_delivery_date || "To be confirmed"}
              </div>
            </div>
          </div>
        </div>

        {/* Action Strip */}
        <div className="mt-5 flex flex-wrap gap-2 print:hidden">
          {quotation.pdf_url ? (
            <a
              href={quotation.pdf_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
            >
              <Download className="h-4 w-4" /> Download Full PDF
            </a>
          ) : null}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-background px-4 py-2.5 text-sm font-semibold cursor-pointer"
          >
            <Printer className="h-4 w-4" /> Print
          </button>
          {whatsapp ? (
            <a
              href={whatsapp}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-xl bg-[#25D366] px-4 py-2.5 text-sm font-semibold text-white"
            >
              <MessageCircle className="h-4 w-4" /> Confirm on WhatsApp
            </a>
          ) : null}
        </div>
      </section>

      {/* Linked Brochure Banner */}
      {quotation.brochure_summary ? (
        <section className="flex flex-col gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
            <div>
              <div className="text-sm font-bold text-foreground">
                Linked Product Brochure: {quotation.brochure_summary.title}
              </div>
              <div className="text-xs text-muted-foreground">
                Ref: {quotation.brochure_summary.brochure_no} — Explore full showroom collection &amp; plan options.
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            {quotation.brochure_summary.pdf_url ? (
              <a
                href={quotation.brochure_summary.pdf_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-600/30 bg-card px-3 py-2 text-xs font-semibold"
              >
                <Download className="h-3.5 w-3.5" /> Brochure PDF
              </a>
            ) : null}
            {quotation.brochure_summary.public_url ? (
              <a
                href={quotation.brochure_summary.public_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-600/30 bg-card px-3 py-2 text-xs font-semibold"
              >
                <ExternalLink className="h-3.5 w-3.5" /> View Brochure
              </a>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Product Cards & Multi-Scheme Rates */}
      <section className="space-y-3">
        <h2 className="px-1 text-lg font-bold">
          Quoted Products &amp; Plan Details ({quotation.lines.length})
        </h2>
        {quotation.lines.map((line, index) => {
          const snap = line.product_snapshot || {};
          const imgUrl = resolveImg(snap.image_url);
          const multi = snap.multi_scheme_quotes;
          const linePlan =
            line.plan_display || displayQuotationPlan(line.plan_type);
          const isSfemi15 =
            line.plan_type === "LUCKY_EMI" && (line.tenure_months ?? 15) === 15;

          return (
            <article
              key={`${line.product_code}-${index}`}
              className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs break-inside-avoid"
            >
              <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start">
                {/* Thumbnail */}
                <div className="flex shrink-0 items-center justify-center sm:w-28">
                  {imgUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={imgUrl}
                      alt={line.product_name}
                      className="h-28 w-28 rounded-xl border border-border object-cover"
                    />
                  ) : (
                    <div className="flex h-24 w-24 items-center justify-center rounded-xl border border-border bg-muted text-muted-foreground">
                      <Package className="h-8 w-8" />
                    </div>
                  )}
                </div>

                {/* Details */}
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-base font-bold text-foreground">
                        {index + 1}. {line.product_name}
                      </h3>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {line.product_code ? (
                          <span className="font-mono">SKU: {line.product_code}</span>
                        ) : null}
                        {snap.category ? <span>· {snap.category}</span> : null}
                        {snap.brand ? <span>· Brand: {snap.brand}</span> : null}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] font-semibold uppercase text-muted-foreground">
                        Line Total
                      </div>
                      <div className="text-lg font-bold text-primary">
                        {money(line.line_total)}
                      </div>
                    </div>
                  </div>

                  {snap.specs?.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {snap.specs.slice(0, 6).map((spec, sIdx) => (
                        <span
                          key={sIdx}
                          className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-foreground"
                        >
                          {spec}
                        </span>
                      ))}
                    </div>
                  ) : line.description ? (
                    <p className="text-xs text-muted-foreground">{line.description}</p>
                  ) : null}

                  <div className="grid grid-cols-2 gap-2 rounded-xl bg-muted/40 p-3 text-xs sm:grid-cols-5">
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">Selected Plan</div>
                      <div className="font-bold text-foreground">{linePlan}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">Qty</div>
                      <div className="font-semibold">{line.quantity}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">
                        {line.plan_type === "DIRECT_SALE" ? "Unit MRP" : "Monthly Rate"}
                      </div>
                      <div className="font-semibold">
                        {line.plan_type === "DIRECT_SALE"
                          ? money(line.unit_price)
                          : `${money(line.monthly_amount)}/mo`}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">Tenure</div>
                      <div className="font-semibold">
                        {line.plan_type === "DIRECT_SALE"
                          ? "Outright"
                          : `${line.tenure_months ?? "—"} mos`}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-muted-foreground">Deposit / Disc.</div>
                      <div className="font-semibold">
                        {Number(line.security_deposit) > 0
                          ? money(line.security_deposit)
                          : "—"}
                        {Number(line.discount_amount) > 0
                          ? ` / -${money(line.discount_amount)}`
                          : ""}
                      </div>
                    </div>
                  </div>

                  {isSfemi15 ? (
                    <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-950">
                      <ShieldCheck className="h-3.5 w-3.5 text-amber-700" />
                      15-Month SFEMI Special Promotion: Remaining Future EMIs Waived under SFEMI Monthly Promotional Benefit rules.
                    </div>
                  ) : null}

                  {snap.public_product_url ? (
                    <div className="print:hidden">
                      <a
                        href={snap.public_product_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" /> View full product page &amp; photos
                      </a>
                    </div>
                  ) : null}
                </div>

                {/* Micro QR to Product */}
                {snap.public_product_url ? (
                  <div className="hidden shrink-0 flex-col items-center gap-1 rounded-xl border border-border bg-white p-2 sm:flex">
                    <QRCode value={snap.public_product_url} size={68} />
                    <span className="text-[9px] font-semibold text-zinc-600">
                      Scan Product
                    </span>
                  </div>
                ) : null}
              </div>

              {/* Multi-Scheme Alternative Rate Comparison Strip */}
              {multi ? (
                <div className="grid gap-2 border-t border-border bg-muted/20 px-4 py-3 text-xs sm:grid-cols-4">
                  {multi.direct_sale?.available && multi.direct_sale.price ? (
                    <div className="rounded-lg border border-border bg-card px-2.5 py-2">
                      <div className="text-[10px] font-bold uppercase text-muted-foreground">
                        Direct Sale (MRP)
                      </div>
                      <div className="font-bold">{money(multi.direct_sale.price)}</div>
                    </div>
                  ) : null}
                  {multi.rent?.available && multi.rent.tenures ? (
                    <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-2.5 py-2">
                      <div className="text-[10px] font-bold uppercase text-sky-800">
                        Rent Options
                      </div>
                      <div className="mt-0.5 space-y-0.5 text-[11px]">
                        {Object.entries(multi.rent.tenures)
                          .sort((a, b) => Number(a[0]) - Number(b[0]))
                          .filter(([t]) => [6, 12, 24].includes(Number(t)))
                          .map(([t, q]) => (
                            <div key={t}>
                              {t}m: <strong>{money(q.monthly_amount)}/mo</strong>
                            </div>
                          ))}
                      </div>
                    </div>
                  ) : null}
                  {multi.lease?.available && multi.lease.tenures ? (
                    <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/5 px-2.5 py-2">
                      <div className="text-[10px] font-bold uppercase text-indigo-800">
                        Lease Options
                      </div>
                      <div className="mt-0.5 space-y-0.5 text-[11px]">
                        {Object.entries(multi.lease.tenures)
                          .sort((a, b) => Number(a[0]) - Number(b[0]))
                          .filter(([t]) => [12, 24, 36].includes(Number(t)))
                          .map(([t, q]) => (
                            <div key={t}>
                              {t}m: <strong>{money(q.monthly_amount)}/mo</strong>
                            </div>
                          ))}
                      </div>
                    </div>
                  ) : null}
                  {multi.sfemi?.available && multi.sfemi.tenures ? (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2">
                      <div className="text-[10px] font-bold uppercase text-amber-900">
                        SFEMI Advance EMI
                      </div>
                      <div className="mt-0.5 space-y-0.5 text-[11px]">
                        {Object.entries(multi.sfemi.tenures)
                          .sort((a, b) => Number(a[0]) - Number(b[0]))
                          .map(([t, q]) => (
                            <div key={t}>
                              {t}m{Number(t) === 15 ? " ★" : ""}:{" "}
                              <strong>{money(q.monthly_amount)}/mo</strong>
                            </div>
                          ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </section>

      {/* Summary + Terms + QR */}
      <section className="grid gap-5 md:grid-cols-[1fr_360px]">
        <div className="space-y-4 rounded-3xl border border-border bg-card p-6">
          <div>
            <h2 className="text-lg font-bold">Terms &amp; Conditions</h2>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
              {quotation.terms_text ||
                "Please contact our showroom team for final terms."}
            </p>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs font-medium leading-5 text-amber-950">
            {quotation.disclaimer}
          </div>
          {currentUrl ? (
            <div className="flex items-center gap-3 rounded-2xl border border-border bg-muted/30 p-3">
              <div className="rounded-lg bg-white p-1.5">
                <QRCode value={currentUrl} size={64} />
              </div>
              <div className="text-xs text-muted-foreground">
                <div className="font-bold text-foreground">Live Quotation QR Code</div>
                Scan anytime to reopen this quotation, check linked brochures, and download the latest PDF.
              </div>
            </div>
          ) : null}
        </div>

        <div className="rounded-3xl border border-border bg-card p-6">
          <h2 className="text-lg font-bold">Amount Summary</h2>
          <dl className="mt-4 space-y-2.5 text-sm">
            {[
              ["Subtotal", quotation.subtotal_amount],
              ["Quotation discount", quotation.discount_amount],
              ["Delivery charge", quotation.delivery_charge],
              ["Refundable deposit", quotation.security_deposit_total],
              ["Total payable now", quotation.total_payable_now],
              ["Recurring monthly", quotation.recurring_monthly_total],
              ["Grand / projected total", quotation.grand_total],
            ].map(([label, value]) => (
              <div
                key={String(label)}
                className={`flex justify-between gap-3 ${
                  label === "Grand / projected total"
                    ? "border-t border-border pt-2.5 text-base font-bold text-primary"
                    : label === "Total payable now"
                    ? "font-bold"
                    : ""
                }`}
              >
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-semibold">
                  {label === "Recurring monthly" && Number(value) > 0
                    ? `${money(value)}/mo`
                    : money(value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </main>
  );
}
