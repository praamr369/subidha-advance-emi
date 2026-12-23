"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bell, BellOff, BellRing, CheckCircle2, Loader2, ShieldAlert, Smartphone } from "lucide-react";

import { useAuth } from "@/hooks/useAuth";
import {
  getActiveBrowserSubscription,
  getPushStatus,
  isIOSDevice,
  isPushSupported,
  isStandaloneMode,
  sendTestPush,
  subscribeBrowserToPush,
  unsubscribeBrowserFromPush,
  type PushLanguage,
  type PushStatusResponse,
} from "@/services/push";

const COPY: Record<
  PushLanguage,
  {
    title: string;
    subtitle: string;
    enableBtn: string;
    disableBtn: string;
    testBtn: string;
    activeBadge: string;
    loginPrompt: string;
    loginBtn: string;
    unsupported: string;
    iosInstallFirst: string;
    denied: string;
    unconfigured: string;
    testSent: string;
    testFailed: string;
    enabledMsg: string;
    disabledMsg: string;
  }
> = {
  en: {
    title: "Lock-Screen Alerts",
    subtitle: "Get instant EMI, rent, delivery, receipt & SFEMI updates directly on your phone (100% free).",
    enableBtn: "Enable Notifications",
    disableBtn: "Turn Off",
    testBtn: "Send Test Alert",
    activeBadge: "Active on this device",
    loginPrompt: "Sign in to receive personal EMI, rent, delivery and SFEMI lock-screen alerts.",
    loginBtn: "Sign In",
    unsupported: "This browser does not support lock-screen push notifications. Open in Chrome or Edge.",
    iosInstallFirst: "On iPhone, first tap Share and Add to Home Screen. Then open the app icon and enable alerts.",
    denied: "Notifications are blocked in your browser settings. Please allow them for this site and retry.",
    unconfigured: "Server notification keys are not configured yet. Once enabled by admin, alerts will turn on automatically.",
    testSent: "Test notification sent! Check your phone notification shade.",
    testFailed: "Could not send test notification yet.",
    enabledMsg: "Lock-screen notifications are now enabled on this device.",
    disabledMsg: "Notifications turned off on this device.",
  },
  hi: {
    title: "लॉक-स्क्रीन अलर्ट",
    subtitle: "EMI, रेंट, डिलीवरी, रसीद और SFEMI अपडेट सीधे फोन पर पाएं (बिल्कुल मुफ्त)।",
    enableBtn: "नोटिफिकेशन चालू करें",
    disableBtn: "बंद करें",
    testBtn: "टेस्ट अलर्ट भेजें",
    activeBadge: "इस फोन पर चालू है",
    loginPrompt: "अपने EMI, रेंट, डिलीवरी और SFEMI अलर्ट के लिए पहले लॉगिन करें।",
    loginBtn: "लॉगिन करें",
    unsupported: "यह ब्राउज़र लॉक-स्क्रीन नोटिफिकेशन सपोर्ट नहीं करता। Chrome या Edge में खोलें।",
    iosInstallFirst: "iPhone पर पहले Share दबाकर Add to Home Screen करें, फिर होम स्क्रीन आइकन से ऐप खोलकर अलर्ट चालू करें।",
    denied: "ब्राउज़र सेटिंग में नोटिफिकेशन ब्लॉक हैं। कृपया अनुमति (Allow) देकर दोबारा कोशिश करें।",
    unconfigured: "सर्वर पर नोटिफिकेशन कीज़ अभी सेट नहीं हुई हैं। एडमिन द्वारा सेट होते ही यह चालू हो जाएगा।",
    testSent: "टेस्ट अलर्ट भेज दिया गया है! अपने फोन का नोटिफिकेशन बार देखें।",
    testFailed: "टेस्ट अलर्ट अभी नहीं भेजा जा सका।",
    enabledMsg: "इस फोन पर लॉक-स्क्रीन नोटिफिकेशन चालू हो गया है।",
    disabledMsg: "इस फोन पर नोटिफिकेशन बंद कर दिया गया है।",
  },
  bn: {
    title: "লক-স্ক্রিন অ্যালার্ট",
    subtitle: "EMI, রেন্ট, ডেলিভারি, রসিদ ও SFEMI আপডেট সরাসরি ফোনে পান (সম্পূর্ণ ফ্রি)।",
    enableBtn: "নোটিফিকেশন চালু করুন",
    disableBtn: "বন্ধ করুন",
    testBtn: "টেস্ট অ্যালার্ট পাঠান",
    activeBadge: "এই ফোনে চালু আছে",
    loginPrompt: "নিজের EMI, রেন্ট, ডেলিভারি ও SFEMI অ্যালার্ট পেতে আগে লগইন করুন।",
    loginBtn: "লগইন করুন",
    unsupported: "এই ব্রাউজার লক-স্ক্রিন নোটিফিকেশন সাপোর্ট করে না। Chrome বা Edge-এ খুলুন।",
    iosInstallFirst: "iPhone-এ আগে Share চেপে Add to Home Screen করুন, তারপর অ্যাপ আইকন খুলে অ্যালার্ট চালু করুন।",
    denied: "ব্রাউজার সেটিংসে নোটিফিকেশন ব্লক করা আছে। অনুগ্রহ করে Allow করে আবার চেষ্টা করুন।",
    unconfigured: "সার্ভারে নোটিফিকেশন কী এখনো সেট করা হয়নি। অ্যাডমিন সেট করলেই চালু হবে।",
    testSent: "টেস্ট অ্যালার্ট পাঠানো হয়েছে! ফোনের নোটিফিকেশন বার দেখুন।",
    testFailed: "টেস্ট অ্যালার্ট এখনো পাঠানো যায়নি।",
    enabledMsg: "এই ফোনে লক-স্ক্রিন নোটিফিকেশন চালু হয়েছে।",
    disabledMsg: "এই ফোনে নোটিফিকেশন বন্ধ করা হয়েছে।",
  },
};

export function PushNotificationToggle({
  language = "en",
  compact = false,
}: {
  language?: PushLanguage;
  compact?: boolean;
}) {
  const { user } = useAuth();
  const t = COPY[language] || COPY.en;

  const [mounted, setMounted] = useState(false);
  const [supported, setSupported] = useState(true);
  const [iosNeedsInstall, setIosNeedsInstall] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [serverStatus, setServerStatus] = useState<PushStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const syncState = useCallback(async () => {
    const canPush = isPushSupported();
    setSupported(canPush);
    setIosNeedsInstall(isIOSDevice() && !isStandaloneMode());

    if (canPush && typeof Notification !== "undefined") {
      setPermissionDenied(Notification.permission === "denied");
      try {
        const activeSub = await getActiveBrowserSubscription();
        setIsSubscribed(Boolean(activeSub));
      } catch {
        setIsSubscribed(false);
      }
    }

    if (user) {
      try {
        const status = await getPushStatus();
        setServerStatus(status);
      } catch {
        setServerStatus(null);
      }
    }
  }, [user]);

  useEffect(() => {
    setMounted(true);
    void syncState();
  }, [syncState]);

  const handleEnable = async () => {
    if (!serverStatus?.public_key || !serverStatus.configured) {
      setFeedback({ kind: "err", text: t.unconfigured });
      return;
    }
    setLoading(true);
    setFeedback(null);
    try {
      await subscribeBrowserToPush(serverStatus.public_key, language);
      setIsSubscribed(true);
      setPermissionDenied(false);
      setFeedback({ kind: "ok", text: t.enabledMsg });
      void syncState();
    } catch (err) {
      if (typeof Notification !== "undefined" && Notification.permission === "denied") {
        setPermissionDenied(true);
        setFeedback({ kind: "err", text: t.denied });
      } else {
        setFeedback({
          kind: "err",
          text: err instanceof Error ? err.message : t.testFailed,
        });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDisable = async () => {
    setLoading(true);
    setFeedback(null);
    try {
      await unsubscribeBrowserFromPush();
      setIsSubscribed(false);
      setFeedback({ kind: "ok", text: t.disabledMsg });
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof Error ? err.message : "Could not turn off notifications.",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await sendTestPush(language);
      if (res.sent > 0) {
        setFeedback({ kind: "ok", text: t.testSent });
      } else {
        setFeedback({ kind: "err", text: res.reason || t.testFailed });
      }
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof Error ? err.message : t.testFailed,
      });
    } finally {
      setTesting(false);
    }
  };

  if (!mounted) return null;

  return (
    <div
      className={
        compact
          ? "rounded-2xl border border-border bg-card p-3.5 text-card-foreground"
          : "rounded-2xl border border-border bg-card p-4 sm:p-5 text-card-foreground shadow-sm"
      }
    >
      <div className="flex items-start gap-3">
        <div
          className={
            isSubscribed
              ? "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              : "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"
          }
        >
          {isSubscribed ? <BellRing className="size-4.5" /> : <Bell className="size-4.5" />}
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-foreground">{t.title}</h3>
            {isSubscribed ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="size-3" />
                {t.activeBadge}
              </span>
            ) : null}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{t.subtitle}</p>

          {!user ? (
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <p className="text-xs text-foreground/90">{t.loginPrompt}</p>
              <Link
                href="/login?next=/install"
                className="inline-flex min-h-[36px] items-center rounded-xl bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground transition hover:opacity-90"
              >
                {t.loginBtn}
              </Link>
            </div>
          ) : iosNeedsInstall ? (
            <div className="mt-2 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-foreground">
              <Smartphone className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{t.iosInstallFirst}</span>
            </div>
          ) : !supported ? (
            <div className="mt-2 flex items-start gap-2 rounded-xl border border-border bg-muted/60 p-2.5 text-xs text-muted-foreground">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" />
              <span>{t.unsupported}</span>
            </div>
          ) : (
            <div className="space-y-2 pt-2">
              {permissionDenied ? (
                <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {t.denied}
                </p>
              ) : null}
              {serverStatus && !serverStatus.configured ? (
                <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
                  {t.unconfigured}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {!isSubscribed ? (
                  <button
                    type="button"
                    disabled={loading || (serverStatus !== null && !serverStatus.configured)}
                    onClick={handleEnable}
                    className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Bell className="size-3.5" />}
                    {t.enableBtn}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={testing}
                      onClick={handleTest}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
                    >
                      {testing ? <Loader2 className="size-3.5 animate-spin" /> : <BellRing className="size-3.5" />}
                      {t.testBtn}
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={handleDisable}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-border bg-background px-3.5 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted disabled:opacity-50"
                    >
                      <BellOff className="size-3.5" />
                      {t.disableBtn}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {feedback ? (
            <p
              className={
                feedback.kind === "ok"
                  ? "pt-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                  : "pt-1 text-xs font-medium text-destructive"
              }
            >
              {feedback.text}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
