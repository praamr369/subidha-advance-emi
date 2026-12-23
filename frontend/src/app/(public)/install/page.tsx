"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import QRCode from "react-qr-code";
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  PlusSquare,
  Printer,
  Share2,
  Smartphone,
} from "lucide-react";

import { PushNotificationToggle } from "@/components/common/PushNotificationToggle";
import { brandConfig } from "@/config/brand";
import type { PushLanguage } from "@/services/push";

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

const COPY: Record<
  PushLanguage,
  {
    badge: string;
    heading: string;
    subheading: string;
    installBtn: string;
    installedTitle: string;
    installedDesc: string;
    androidFallbackTitle: string;
    androidFallbackStep1: string;
    androidFallbackStep2: string;
    iosTitle: string;
    iosStep1: string;
    iosStep2: string;
    qrTitle: string;
    qrSubtitle: string;
    copyBtn: string;
    copiedBtn: string;
    whatsappBtn: string;
    printBtn: string;
    posterTitle: string;
    posterSubtitle: string;
    posterSteps: [string, string, string];
    posterFooter: string;
    backHome: string;
    features: [string, string, string];
    whatsappMessage: (url: string) => string;
  }
> = {
  en: {
    badge: "Official Mobile App · 100% Free",
    heading: "Install Subidha Furniture App",
    subheading:
      "One tap to add Subidha to your phone home screen. Track orders, EMI, rent, receipts, warranty & SFEMI updates with real lock-screen alerts.",
    installBtn: "Install Subidha App",
    installedTitle: "App Installed on This Phone",
    installedDesc: "You are already using the installed Subidha app. Enable lock-screen alerts below.",
    androidFallbackTitle: "Android (Chrome / Edge)",
    androidFallbackStep1: "Tap the three dots (⋮) in the top-right corner of Chrome.",
    androidFallbackStep2: "Tap \"Install app\" or \"Add to Home Screen\".",
    iosTitle: "iPhone (Safari)",
    iosStep1: "Tap the Share button at the bottom of Safari.",
    iosStep2: "Scroll down and tap \"Add to Home Screen\", then tap \"Add\".",
    qrTitle: "Showroom QR Code",
    qrSubtitle: "Scan with any phone camera to open this install page and add the app in seconds.",
    copyBtn: "Copy Link",
    copiedBtn: "Copied!",
    whatsappBtn: "Share on WhatsApp",
    printBtn: "Print Showroom QR Poster",
    posterTitle: "Scan to Install Subidha App",
    posterSubtitle: "Free App · No Play Store Needed · Instant EMI, Rent, Delivery & SFEMI Alerts",
    posterSteps: [
      "1. Scan this QR code with your phone camera.",
      "2. Tap \"Install Subidha App\" (Android) or Share → Add to Home Screen (iPhone).",
      "3. Open app & tap \"Enable Notifications\" for free lock-screen alerts.",
    ],
    posterFooter: "Subidha Furniture · Asansol, West Bengal · Official App",
    backHome: "Browse Storefront",
    features: [
      "No Play Store / App Store needed",
      "Works for Customers, Staff, Partners & Vendors",
      "Real lock-screen payment & delivery alerts",
    ],
    whatsappMessage: (url) =>
      `Install the free ${brandConfig.companyName} mobile app for orders, EMI, rent, receipts & instant alerts:\n${url}`,
  },
  hi: {
    badge: "ऑफिशियल मोबाइल ऐप · बिल्कुल मुफ्त",
    heading: "सुविधा फर्नीचर ऐप इंस्टॉल करें",
    subheading:
      "एक टैप में सुविधा ऐप को अपने फोन की होम स्क्रीन पर जोड़ें। ऑर्डर, EMI, रेंट, रसीद, वारंटी और SFEMI अलर्ट सीधे लॉक-स्क्रीन पर पाएं।",
    installBtn: "सुविधा ऐप इंस्टॉल करें",
    installedTitle: "ऐप आपके फोन में इंस्टॉल है",
    installedDesc: "आप पहले से ही सुविधा ऐप इस्तेमाल कर रहे हैं। नीचे लॉक-स्क्रीन अलर्ट चालू करें।",
    androidFallbackTitle: "Android (Chrome / Edge)",
    androidFallbackStep1: "Chrome के ऊपर दाईं तरफ तीन डॉट (⋮) दबाएं।",
    androidFallbackStep2: "\"Install app\" या \"Add to Home Screen\" पर टैप करें।",
    iosTitle: "iPhone (Safari)",
    iosStep1: "Safari के नीचे Share बटन पर टैप करें।",
    iosStep2: "नीचे स्क्रॉल करके \"Add to Home Screen\" चुनें और \"Add\" दबाएं।",
    qrTitle: "शोरूम QR कोड",
    qrSubtitle: "किसी भी फोन के कैमरे से स्कैन करें और तुरंत ऐप इंस्टॉल करें।",
    copyBtn: "लिंक कॉपी करें",
    copiedBtn: "कॉपी हो गया!",
    whatsappBtn: "WhatsApp पर शेयर करें",
    printBtn: "शोरूम QR पोस्टर प्रिंट करें",
    posterTitle: "सुविधा ऐप इंस्टॉल करने के लिए स्कैन करें",
    posterSubtitle: "बिल्कुल मुफ्त ऐप · Play Store की ज़रूरत नहीं · तुरंत EMI, रेंट और SFEMI अलर्ट",
    posterSteps: [
      "1. अपने फोन के कैमरे से इस QR कोड को स्कैन करें।",
      "2. Android पर \"Install Subidha App\" दबाएं (iPhone: Share → Add to Home Screen)।",
      "3. ऐप खोलें और मुफ्त अलर्ट के लिए \"Enable Notifications\" चालू करें।",
    ],
    posterFooter: "Subidha Furniture · आसनसोल, पश्चिम बंगाल · ऑफिशियल ऐप",
    backHome: "स्टोर देखें",
    features: [
      "Play Store डाउनलोड की ज़रूरत नहीं",
      "कस्टमर, स्टाफ, पार्टनर और वेंडर सभी के लिए",
      "असली लॉक-स्क्रीन पेमेंट और डिलीवरी अलर्ट",
    ],
    whatsappMessage: (url) =>
      `${brandConfig.companyName} का मुफ्त मोबाइल ऐप इंस्टॉल करें (ऑर्डर, EMI, रेंट, रसीद और तुरंत अलर्ट):\n${url}`,
  },
  bn: {
    badge: "অফিসিয়াল মোবাইল অ্যাপ · সম্পূর্ণ ফ্রি",
    heading: "সুবিধা ফার্নিচার অ্যাপ ইনস্টল করুন",
    subheading:
      "এক ট্যাপেই সুবিধা অ্যাপ ফোনের হোম স্ক্রিনে যোগ করুন। অর্ডার, EMI, রেন্ট, রসিদ, ওয়ারেন্টি ও SFEMI আপডেট সরাসরি লক-স্ক্রিনে পান।",
    installBtn: "সুবিধা অ্যাপ ইনস্টল করুন",
    installedTitle: "অ্যাপটি এই ফোনে ইনস্টল আছে",
    installedDesc: "আপনি ইতিমধ্যেই সুবিধা অ্যাপ ব্যবহার করছেন। নিচে লক-স্ক্রিন অ্যালার্ট চালু করুন।",
    androidFallbackTitle: "Android (Chrome / Edge)",
    androidFallbackStep1: "Chrome-এর উপরের ডানদিকে তিনটি ডট (⋮) ট্যাপ করুন।",
    androidFallbackStep2: "\"Install app\" বা \"Add to Home Screen\" নির্বাচন করুন।",
    iosTitle: "iPhone (Safari)",
    iosStep1: "Safari-এর নিচে Share বাটনে ট্যাপ করুন।",
    iosStep2: "স্ক্রল করে \"Add to Home Screen\" ট্যাপ করুন, তারপর \"Add\" দিন।",
    qrTitle: "শোরুম QR কোড",
    qrSubtitle: "যেকোনো ফোনের ক্যামেরা দিয়ে স্ক্যান করুন এবং সাথে সাথে অ্যাপ ইনস্টল করুন।",
    copyBtn: "লিংক কপি করুন",
    copiedBtn: "কপি হয়েছে!",
    whatsappBtn: "WhatsApp-এ শেয়ার করুন",
    printBtn: "শোরুম QR পোস্টার প্রিন্ট করুন",
    posterTitle: "সুবিধা অ্যাপ ইনস্টল করতে স্ক্যান করুন",
    posterSubtitle: "ফ্রি অ্যাপ · Play Store লাগবে না · EMI, রেন্ট, ডেলিভারি ও SFEMI অ্যালার্ট",
    posterSteps: [
      "1. ফোনের ক্যামেরা দিয়ে এই QR কোড স্ক্যান করুন।",
      "2. Android-এ \"Install Subidha App\" ট্যাপ করুন (iPhone: Share → Add to Home Screen)।",
      "3. অ্যাপ খুলে ফ্রি লক-স্ক্রিন অ্যালার্টের জন্য \"Enable Notifications\" চালু করুন।",
    ],
    posterFooter: "Subidha Furniture · আসানসোল, পশ্চিমবঙ্গ · অফিসিয়াল অ্যাপ",
    backHome: "স্টোর দেখুন",
    features: [
      "Play Store ডাউনলোডের দরকার নেই",
      "কাস্টমার, স্টাফ, পার্টনার ও ভেন্ডর সবার জন্য",
      "আসল লক-স্ক্রিন পেমেন্ট ও ডেলিভারি অ্যালার্ট",
    ],
    whatsappMessage: (url) =>
      `${brandConfig.companyName}-এর ফ্রি মোবাইল অ্যাপ ইনস্টল করুন (অর্ডার, EMI, রেন্ট, রসিদ ও ইনস্ট্যান্ট অ্যালার্ট):\n${url}`,
  },
};

export default function InstallAppPage() {
  const [lang, setLang] = useState<PushLanguage>("en");
  const [installUrl, setInstallUrl] = useState("https://subidhafurniture.in/install");
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [copied, setCopied] = useState(false);
  const [installStatus, setInstallStatus] = useState<string | null>(null);

  const t = COPY[lang];

  useEffect(() => {
    if (typeof window === "undefined") return;
    setInstallUrl(`${window.location.origin}/install`);

    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsStandalone(standalone);

    const ua = window.navigator.userAgent;
    setIsIOS(/iPad|iPhone|iPod/.test(ua) && !(window as unknown as { MSStream?: unknown }).MSStream);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setIsStandalone(true);
      setDeferredPrompt(null);
      setInstallStatus("installed");
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  const handleInstall = useCallback(async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setIsStandalone(true);
        setInstallStatus("installed");
      }
      setDeferredPrompt(null);
    } catch {
      setInstallStatus("manual");
    }
  }, [deferredPrompt]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(installUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, [installUrl]);

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(t.whatsappMessage(installUrl))}`;

  return (
    <>
      {/* Interactive Screen View (hidden when printing poster) */}
      <main id="main-content" className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 sm:py-10 print:hidden">
        {/* Language Switcher */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-bold text-primary">
            <Smartphone className="size-3.5" />
            {t.badge}
          </span>
          <div className="inline-flex rounded-xl border border-border bg-card p-1 shadow-xs" role="group" aria-label="Language">
            {(
              [
                { code: "en", label: "English" },
                { code: "hi", label: "हिंदी" },
                { code: "bn", label: "বাংলা" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => setLang(opt.code)}
                className={
                  lang === opt.code
                    ? "rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground transition"
                    : "rounded-lg px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:text-foreground"
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Hero Install Card */}
        <div className="grid gap-6 md:grid-cols-5">
          <section className="md:col-span-3 space-y-5 rounded-3xl border border-border bg-card p-5 sm:p-7 text-card-foreground shadow-sm">
            <div className="flex items-center gap-3.5">
              <div className="relative size-14 shrink-0 overflow-hidden rounded-2xl border border-border bg-background shadow-xs">
                <Image
                  src="/brand/icon-192.png"
                  alt={brandConfig.publicLogoAlt}
                  fill
                  className="object-contain p-1.5"
                  priority
                />
              </div>
              <div>
                <h1 className="text-xl font-extrabold tracking-tight text-foreground sm:text-2xl">
                  {t.heading}
                </h1>
                <p className="text-xs font-medium text-muted-foreground">
                  {brandConfig.companyName} · {brandConfig.publicBranchLocation}
                </p>
              </div>
            </div>

            <p className="text-sm leading-relaxed text-foreground/90">{t.subheading}</p>

            {/* Install Action */}
            {isStandalone || installStatus === "installed" ? (
              <div className="flex items-start gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <p className="text-sm font-bold text-foreground">{t.installedTitle}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{t.installedDesc}</p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {deferredPrompt ? (
                  <button
                    type="button"
                    onClick={handleInstall}
                    className="inline-flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-2xl bg-primary px-6 py-3 text-sm font-extrabold text-primary-foreground shadow-sm transition hover:opacity-90 active:scale-[0.99]"
                  >
                    <Download className="size-5" />
                    {t.installBtn}
                  </button>
                ) : null}

                {/* Step-by-step guides (always helpful when deferredPrompt is unavailable or on iPhone) */}
                {isIOS ? (
                  <div className="rounded-2xl border border-primary/25 bg-primary/5 p-4 space-y-2.5">
                    <p className="text-xs font-extrabold uppercase tracking-wide text-primary">{t.iosTitle}</p>
                    <div className="flex items-start gap-2.5 text-xs text-foreground">
                      <Share2 className="mt-0.5 size-4 shrink-0 text-primary" />
                      <span>{t.iosStep1}</span>
                    </div>
                    <div className="flex items-start gap-2.5 text-xs text-foreground">
                      <PlusSquare className="mt-0.5 size-4 shrink-0 text-primary" />
                      <span>{t.iosStep2}</span>
                    </div>
                  </div>
                ) : !deferredPrompt ? (
                  <div className="rounded-2xl border border-border bg-muted/40 p-4 space-y-2.5">
                    <p className="text-xs font-extrabold uppercase tracking-wide text-foreground">
                      {t.androidFallbackTitle}
                    </p>
                    <p className="text-xs text-foreground/90">1. {t.androidFallbackStep1}</p>
                    <p className="text-xs text-foreground/90">2. {t.androidFallbackStep2}</p>
                  </div>
                ) : null}
              </div>
            )}

            {/* Benefits checklist */}
            <ul className="space-y-2 pt-1">
              {t.features.map((item) => (
                <li key={item} className="flex items-center gap-2 text-xs font-medium text-foreground/90">
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            {/* Free Lock-Screen Push Notification Toggle */}
            <div className="pt-2">
              <PushNotificationToggle language={lang} compact />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Link
                href="/"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-border bg-background px-3.5 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted"
              >
                <ExternalLink className="size-3.5" />
                {t.backHome}
              </Link>
            </div>
          </section>

          {/* QR Code & Share Card */}
          <aside className="md:col-span-2 flex flex-col justify-between gap-4 rounded-3xl border border-border bg-card p-5 sm:p-6 text-card-foreground shadow-sm">
            <div className="space-y-2 text-center">
              <h2 className="text-base font-extrabold text-foreground">{t.qrTitle}</h2>
              <p className="text-xs leading-relaxed text-muted-foreground">{t.qrSubtitle}</p>
            </div>

            <div className="mx-auto flex items-center justify-center rounded-2xl border border-border bg-white p-4 shadow-xs">
              <QRCode value={installUrl} size={192} level="H" />
            </div>

            <p className="break-all rounded-xl bg-muted/60 px-3 py-2 text-center font-mono text-[11px] text-foreground">
              {installUrl}
            </p>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground transition hover:opacity-90"
              >
                <Printer className="size-4" />
                {t.printBtn}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted"
                >
                  <Copy className="size-3.5" />
                  {copied ? t.copiedBtn : t.copyBtn}
                </button>
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-emerald-600/30 bg-emerald-600/10 px-3 py-1.5 text-xs font-bold text-emerald-700 transition hover:bg-emerald-600/20 dark:text-emerald-300"
                >
                  <Share2 className="size-3.5" />
                  {t.whatsappBtn}
                </a>
              </div>
            </div>
          </aside>
        </div>
      </main>

      {/* Printable A4 Showroom QR Poster */}
      <section className="hidden print:flex print:min-h-[270mm] print:flex-col print:items-center print:justify-between print:bg-white print:p-10 print:text-slate-900">
        <div className="flex flex-col items-center text-center gap-3">
          <Image
            src="/brand/icon-192.png"
            alt={brandConfig.publicLogoAlt}
            width={88}
            height={88}
            className="rounded-2xl border border-slate-200 p-2"
          />
          <p className="text-sm font-bold uppercase tracking-[0.2em] text-slate-500">
            {brandConfig.companyName}
          </p>
          <h1 className="text-4xl font-black tracking-tight text-slate-900">{t.posterTitle}</h1>
          <p className="max-w-xl text-base font-medium text-slate-600">{t.posterSubtitle}</p>
        </div>

        <div className="my-6 rounded-3xl border-4 border-slate-900 bg-white p-8 shadow-sm">
          <QRCode value={installUrl} size={320} level="H" />
        </div>

        <div className="w-full max-w-2xl space-y-4 text-center">
          <p className="font-mono text-lg font-bold text-slate-800">{installUrl}</p>
          <div className="rounded-2xl border border-slate-300 bg-slate-50 p-6 text-left space-y-2.5">
            {t.posterSteps.map((step) => (
              <p key={step} className="text-base font-semibold text-slate-800">
                {step}
              </p>
            ))}
          </div>
          <p className="pt-2 text-xs font-medium text-slate-500">{t.posterFooter}</p>
        </div>
      </section>
    </>
  );
}
