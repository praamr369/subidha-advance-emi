"use client";

import { useCallback, useEffect, useState } from "react";
import QRCode from "react-qr-code";
import { Check, Copy, Globe, PackagePlus, Printer, Share2, Target } from "lucide-react";

import { apiFetch } from "@/lib/api";

type Lang = "en" | "bn" | "hi";

type PartnerExtras = {
  referral_code: string;
  referral_url: string;
  month_sfemi_count: number;
  monthly_target: number;
  target_remaining: number;
  target_progress_pct: number;
  pending_commission: string;
  settled_commission: string;
  next_payout_date: string;
  commission_rule_note: string;
  products: Array<{ id: number; product_code: string; name: string }>;
};

const COPY: Record<
  Lang,
  {
    targetTitle: string;
    targetSub: (done: number, target: number, rem: number) => string;
    payoutLabel: string;
    pendingLabel: string;
    qrTitle: string;
    qrDesc: string;
    copyBtn: string;
    copied: string;
    shareWa: string;
    printBtn: string;
    missingTitle: string;
    missingDesc: string;
    missingBtn: string;
    submitBtn: string;
    waText: (code: string, url: string) => string;
  }
> = {
  en: {
    targetTitle: "Monthly SFEMI Target",
    targetSub: (done, target, rem) =>
      rem > 0
        ? `${done}/${target} SFEMI done this month — ${rem} more to hit target!`
        : `${done}/${target} SFEMI achieved this month!`,
    payoutLabel: "Next payout window",
    pendingLabel: "Pending commission",
    qrTitle: "My Referral QR & Counter Poster",
    qrDesc: "Show this QR on your shop counter or WhatsApp status so customers link to your Partner ID.",
    copyBtn: "Copy Link",
    copied: "Copied!",
    shareWa: "Share Status",
    printBtn: "Print Card",
    missingTitle: "Customer Missing Item Request",
    missingDesc: "If a customer asks for an item not in store, send it straight to Admin Purchase Needs.",
    missingBtn: "Request Missing Item",
    submitBtn: "Send to Admin",
    waText: (code, url) =>
      `Subidha Furniture (Asansol) — Furniture, Home & Kitchen Appliances on easy monthly SFEMI!\nUse Partner Code: ${code}\nExplore: ${url}\nContact: +91 94764 90946`,
  },
  bn: {
    targetTitle: "মাসিক SFEMI টার্গেট",
    targetSub: (done, target, rem) =>
      rem > 0
        ? `এই মাসে ${done}/${target}টি SFEMI হয়েছে — আর ${rem}টি হলে টার্গেট পূরণ!`
        : `দারুণ! এই মাসে ${done}/${target}টি SFEMI সম্পন্ন হয়েছে!`,
    payoutLabel: "পরবর্তী পেমেন্ট তারিখ",
    pendingLabel: "বাকি কমিশন",
    qrTitle: "আমার রেফারেল QR ও কাউন্টার পোস্টার",
    qrDesc: "এই QR দোকানের কাউন্টারে বা WhatsApp স্ট্যাটাসে দিলে কাস্টমার সরাসরি আপনার নামে যুক্ত হবে।",
    copyBtn: "লিংক কপি",
    copied: "কপি হয়েছে!",
    shareWa: "WhatsApp স্ট্যাটাস",
    printBtn: "প্রিন্ট কার্ড",
    missingTitle: "কাস্টমারের নতুন / মিসিং আইটেম রিকোয়েস্ট",
    missingDesc: "কোনো কাস্টমার স্টোরে নেই এমন জিনিস চাইলে সরাসরি অ্যাডমিনকে জানান।",
    missingBtn: "মিসিং আইটেম পাঠান",
    submitBtn: "অ্যাডমিনকে পাঠান",
    waText: (code, url) =>
      `নমস্কার! Subidha Furniture (Asansol) থেকে Furniture, Home ও Kitchen Appliances এখন সহজ মাসিক SFEMI প্ল্যানে।\nPartner Code: ${code}\nলিংক: ${url}\nWhatsApp: +91 94764 90946`,
  },
  hi: {
    targetTitle: "मासिक SFEMI टारगेट",
    targetSub: (done, target, rem) =>
      rem > 0
        ? `इस महीने ${done}/${target} SFEMI हुए — टारगेट के लिए ${rem} और बाकी!`
        : `बढ़िया! इस महीने ${done}/${target} SFEMI पूरे हुए!`,
    payoutLabel: "अगली पेआउट तारीख",
    pendingLabel: "पेंडिंग कमीशन",
    qrTitle: "मेरा रेफरल QR और काउंटर पोस्टर",
    qrDesc: "यह QR दुकान काउंटर या WhatsApp स्टेटस पर शेयर करें ताकि ग्राहक सीधे आपकी ID से जुड़ें।",
    copyBtn: "लिंक कॉपी",
    copied: "कॉपी हो गया!",
    shareWa: "WhatsApp स्टेटस",
    printBtn: "प्रिंट कार्ड",
    missingTitle: "ग्राहक मिसिंग आइटम रिक्वेस्ट",
    missingDesc: "जो सामान स्टोर में नहीं है, उसकी डिमांड सीधे एडमिन को भेजें।",
    missingBtn: "मिसिंग आइटम भेजें",
    submitBtn: "एडमिन को भेजें",
    waText: (code, url) =>
      `नमस्ते! Subidha Furniture (Asansol) से Furniture, Home और Kitchen Appliances अब आसान मासिक SFEMI प्लान में।\nPartner Code: ${code}\nलिंक: ${url}\nWhatsApp: +91 94764 90946`,
  },
};

export default function PartnerDashboardExtras() {
  const [lang, setLang] = useState<Lang>("bn");
  const [data, setData] = useState<PartnerExtras | null>(null);
  const [copied, setCopied] = useState(false);

  const [showMissing, setShowMissing] = useState(false);
  const [itemName, setItemName] = useState("");
  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState("1");
  const [custNote, setCustNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<PartnerExtras>("/partner/dashboard-extras/");
      setData(res);
    } catch {
      /* keep dashboard resilient if endpoint unavailable */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return null;
  const t = COPY[lang];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(data.referral_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore clipboard deny */
    }
  };

  const handleMissingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemName.trim() && !productId) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ need_no: string; product_name: string }>(
        "/partner/missing-item-request/",
        {
          method: "POST",
          body: JSON.stringify({
            item_name: itemName.trim(),
            product_id: productId ? Number(productId) : null,
            quantity: qty || "1",
            customer_note: custNote.trim(),
          }),
        }
      );
      setNotice(`Request sent: ${res.need_no} (${res.product_name})`);
      setItemName("");
      setProductId("");
      setQty("1");
      setCustNote("");
      setShowMissing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send request.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mb-5 space-y-3">
      {/* BN / HI / EN Language Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card px-3.5 py-2 shadow-xs">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <Globe className="size-3.5 text-primary" />
          Language
        </div>
        <div className="inline-flex rounded-xl border border-border bg-muted/40 p-0.5">
          {([
            ["bn", "বাংলা"],
            ["hi", "हिन्दी"],
            ["en", "English"],
          ] as Array<[Lang, string]>).map(([code, lbl]) => (
            <button
              key={code}
              type="button"
              onClick={() => setLang(code)}
              className={`min-h-8 rounded-lg px-3 text-xs font-bold transition ${
                lang === code
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {/* Monthly Target & Payout Card */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex size-9 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                <Target className="size-4.5" />
              </div>
              <div>
                <div className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                  {t.targetTitle}
                </div>
                <div className="text-sm font-bold text-foreground">
                  {data.month_sfemi_count} / {data.monthly_target} SFEMI ({data.target_progress_pct}%)
                </div>
              </div>
            </div>
            <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-bold text-emerald-700 dark:text-emerald-300">
              {t.pendingLabel}: ₹{Number(data.pending_commission || 0).toLocaleString("en-IN")}
            </span>
          </div>
          <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all"
              style={{ width: `${data.target_progress_pct}%` }}
            />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {t.targetSub(data.month_sfemi_count, data.monthly_target, data.target_remaining)}
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
            <span>
              {t.payoutLabel}: <strong className="text-foreground">{data.next_payout_date}</strong>
            </span>
            <button
              type="button"
              onClick={() => setShowMissing((v) => !v)}
              className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-primary/40 bg-primary/10 px-3 text-xs font-bold text-primary transition hover:bg-primary/20"
            >
              <PackagePlus className="size-3.5" />
              {t.missingBtn}
            </button>
          </div>
        </div>

        {/* Personal Referral QR & Branded Counter Card */}
        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-xs sm:flex-row sm:items-center">
          <div className="mx-auto shrink-0 rounded-xl border border-border bg-white p-2.5 sm:mx-0">
            <QRCode value={data.referral_url} size={96} />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="text-sm font-bold text-foreground">{t.qrTitle}</div>
            <div className="text-xs text-muted-foreground">{t.qrDesc}</div>
            <div className="inline-flex rounded-md bg-muted px-2 py-0.5 font-mono text-xs font-bold text-foreground">
              ID: {data.referral_code}
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-border bg-background px-2.5 text-xs font-semibold hover:bg-muted"
              >
                {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
                {copied ? t.copied : t.copyBtn}
              </button>
              <a
                href={`https://wa.me/?text=${encodeURIComponent(t.waText(data.referral_code, data.referral_url))}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-2.5 text-xs font-bold text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
              >
                <Share2 className="size-3.5" />
                {t.shareWa}
              </a>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-border bg-background px-2.5 text-xs font-semibold hover:bg-muted"
              >
                <Printer className="size-3.5" />
                {t.printBtn}
              </button>
            </div>
          </div>
        </div>
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200">
          {error}
        </div>
      ) : null}

      {/* Missing Item Request Form */}
      {showMissing ? (
        <form
          onSubmit={(e) => void handleMissingSubmit(e)}
          className="grid gap-2.5 rounded-2xl border border-border bg-card p-4 shadow-sm sm:grid-cols-2"
        >
          <div className="sm:col-span-2">
            <div className="text-sm font-bold text-foreground">{t.missingTitle}</div>
            <div className="text-xs text-muted-foreground">{t.missingDesc}</div>
          </div>
          <input
            type="text"
            placeholder="Item name / size / brand (e.g. LG 260L Fridge)"
            value={itemName}
            onChange={(e) => setItemName(e.target.value)}
            className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
          />
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
          >
            <option value="">Or link existing product (optional)</option>
            {data.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.product_code})
              </option>
            ))}
          </select>
          <input
            type="number"
            min="1"
            step="1"
            placeholder="Qty"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
          />
          <input
            type="text"
            placeholder="Customer name / area / note"
            value={custNote}
            onChange={(e) => setCustNote(e.target.value)}
            className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
          />
          <div className="flex justify-end gap-2 sm:col-span-2">
            <button
              type="button"
              onClick={() => setShowMissing(false)}
              className="min-h-10 rounded-xl border border-border px-4 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-10 rounded-xl bg-primary px-5 text-xs font-bold text-primary-foreground disabled:opacity-50"
            >
              {submitting ? "Sending..." : t.submitBtn}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
