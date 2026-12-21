"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Loader2, MessageSquare, ShieldCheck, XCircle } from "lucide-react";

import { FormSection } from "@/components/ui/operations";
import {
  getMessagingGatewaySettings,
  saveMessagingGatewaySettings,
  testMessagingGatewaySettings,
  type MessagingGatewaySettings,
} from "@/services/business-setup";

export default function MessagingGatewayCard() {
  const [settings, setSettings] = useState<MessagingGatewaySettings | null>(null);
  const [otpMode, setOtpMode] = useState<MessagingGatewaySettings["otp_delivery_backend"]>("auto");
  const [allowEmailFallback, setAllowEmailFallback] = useState(true);
  const [smsProvider, setSmsProvider] = useState<MessagingGatewaySettings["sms_gateway_provider"]>("disabled");
  const [smsUrl, setSmsUrl] = useState("");
  const [smsToken, setSmsToken] = useState("");
  const [smsSenderId, setSmsSenderId] = useState("");
  const [waUrl, setWaUrl] = useState("");
  const [waToken, setWaToken] = useState("");
  const [timeoutSec, setTimeoutSec] = useState(10);
  const [isEnabled, setIsEnabled] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function loadSettings() {
    setLoading(true);
    try {
      const data = await getMessagingGatewaySettings();
      setSettings(data);
      setOtpMode(data.otp_delivery_backend || "auto");
      setAllowEmailFallback(Boolean(data.otp_allow_email_fallback));
      setSmsProvider(data.sms_gateway_provider || "disabled");
      setSmsUrl(data.sms_gateway_url || "");
      setSmsSenderId(data.sms_sender_id || "");
      setWaUrl(data.whatsapp_gateway_url || "");
      setTimeoutSec(data.timeout_seconds || 10);
      setIsEnabled(Boolean(data.is_enabled));
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to load messaging gateway settings.",
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSettings();
  }, []);

  async function handleSave() {
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await saveMessagingGatewaySettings({
        otp_delivery_backend: otpMode,
        otp_allow_email_fallback: allowEmailFallback,
        sms_gateway_provider: smsProvider,
        sms_gateway_url: smsUrl.trim(),
        sms_gateway_token: smsToken.trim() || undefined,
        sms_sender_id: smsSenderId.trim(),
        whatsapp_gateway_url: waUrl.trim(),
        whatsapp_gateway_token: waToken.trim() || undefined,
        timeout_seconds: Math.min(60, Math.max(1, Number(timeoutSec) || 10)),
        is_enabled: isEnabled,
      });
      setSettings(updated);
      setSmsToken("");
      setWaToken("");
      setFeedback({ tone: "success", text: "SMS / WhatsApp / OTP gateway settings saved." });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Failed to save messaging gateway settings.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await testMessagingGatewaySettings();
      setSettings(res.settings);
      setFeedback({ tone: res.success ? "success" : "error", text: res.message });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Readiness check failed.",
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <FormSection
      title="SMS, WhatsApp API & OTP Gateway (Encrypted)"
      description="Manage OTP delivery and HTTP SMS/WhatsApp tokens securely from the database without editing .env files. API tokens are encrypted at rest and never shown back."
    >
      <div className="mt-2 space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            Loading messaging gateway settings...
          </div>
        ) : (
          <>
            {feedback ? (
              <div
                className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                  feedback.tone === "success"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300"
                    : "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
                }`}
              >
                {feedback.tone === "success" ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{feedback.text}</span>
              </div>
            ) : null}

            <div className="grid gap-4 md:grid-cols-2">
              <label className="flex items-center gap-3 rounded-xl border border-input bg-background px-3 py-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={isEnabled}
                  onChange={(e) => setIsEnabled(e.target.checked)}
                />
                <span className="flex items-center gap-1.5 font-medium">
                  <MessageSquare className="h-4 w-4 text-primary" />
                  Enable DB Messaging Gateway
                </span>
              </label>

              <label className="flex items-center gap-3 rounded-xl border border-input bg-background px-3 py-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={allowEmailFallback}
                  onChange={(e) => setAllowEmailFallback(e.target.checked)}
                />
                <span className="font-medium">Allow Email OTP Fallback</span>
              </label>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">OTP Delivery Mode</label>
                <select
                  value={otpMode}
                  onChange={(e) => setOtpMode(e.target.value as MessagingGatewaySettings["otp_delivery_backend"])}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="auto">Auto (SMS then Email fallback)</option>
                  <option value="sms">SMS Only</option>
                  <option value="email">Email Only</option>
                  <option value="sms_email">Both SMS and Email</option>
                  <option value="console">Console Log (Dev Only)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">SMS Gateway Provider</label>
                <select
                  value={smsProvider}
                  onChange={(e) => setSmsProvider(e.target.value as MessagingGatewaySettings["sms_gateway_provider"])}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="disabled">Disabled</option>
                  <option value="console">Console Log (Dev Only)</option>
                  <option value="http_json">HTTP JSON Webhook / API</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">SMS Gateway URL</label>
                <input
                  type="url"
                  value={smsUrl}
                  onChange={(e) => setSmsUrl(e.target.value)}
                  placeholder="https://sms-provider.example/send"
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                  SMS API Token {settings?.has_sms_token ? <span className="text-emerald-600">(Saved encrypted)</span> : null}
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <input
                    type="password"
                    value={smsToken}
                    onChange={(e) => setSmsToken(e.target.value)}
                    placeholder={settings?.has_sms_token ? "Leave blank to keep saved token" : "Enter SMS API token"}
                    className="w-full rounded-xl border border-input bg-background py-2 pl-9 pr-3 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">SMS Sender ID</label>
                <input
                  type="text"
                  maxLength={20}
                  value={smsSenderId}
                  onChange={(e) => setSmsSenderId(e.target.value)}
                  placeholder="e.g. SUBIDH"
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">Timeout (seconds)</label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={timeoutSec}
                  onChange={(e) => setTimeoutSec(Number(e.target.value) || 10)}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">WhatsApp API Gateway URL</label>
                <input
                  type="url"
                  value={waUrl}
                  onChange={(e) => setWaUrl(e.target.value)}
                  placeholder="https://wa-provider.example/messages"
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                  WhatsApp API Token {settings?.has_whatsapp_token ? <span className="text-emerald-600">(Saved encrypted)</span> : null}
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <input
                    type="password"
                    value={waToken}
                    onChange={(e) => setWaToken(e.target.value)}
                    placeholder={settings?.has_whatsapp_token ? "Leave blank to keep saved token" : "Enter WhatsApp token"}
                    className="w-full rounded-xl border border-input bg-background py-2 pl-9 pr-3 text-sm"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                {saving ? "Saving..." : "Save Messaging Settings"}
              </button>
              <button
                type="button"
                onClick={() => void handleTest()}
                disabled={testing}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
              >
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {testing ? "Checking..." : "Run Readiness Check"}
              </button>
            </div>
          </>
        )}
      </div>
    </FormSection>
  );
}
