"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, Trash2, Upload } from "lucide-react";
import { z } from "zod";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { WorkspaceSection } from "@/components/ui/workspace";
import { ApiError, apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";

type MSMEInfo = {
  udyam_number: string | null;
  enterprise_name: string;
  enterprise_type: "MICRO" | "SMALL" | "MEDIUM" | "" | null;
  registered_at: string | null;
  valid_until: string | null;
  turnover_cr: number | string | null;
  investment_lakh: number | string | null;
  certificate_url: string | null;
  nic_code: string | null;
  is_registered?: boolean;
};

const ENTERPRISE_LIMITS = [
  { type: "MICRO", investment: "Up to ₹1 crore", turnover: "Up to ₹5 crore" },
  { type: "SMALL", investment: "Up to ₹10 crore", turnover: "Up to ₹50 crore" },
  { type: "MEDIUM", investment: "Up to ₹50 crore", turnover: "Up to ₹250 crore" },
];

const MAX_CERT_BYTES = 5 * 1024 * 1024;
const ALLOWED_CERT_EXT = [".pdf", ".jpg", ".jpeg", ".png", ".webp"];

function extractErrorMessage(err: unknown): { summary: string; fields: Record<string, string> } {
  const fields: Record<string, string> = {};
  if (err instanceof ApiError) {
    for (const [k, msgs] of Object.entries(err.fieldErrors || {})) {
      if (msgs.length > 0) fields[k] = msgs[0];
    }
    const fieldSummary = Object.entries(fields)
      .map(([k, v]) => (k === "non_field_errors" ? v : `${k.replace(/_/g, " ")}: ${v}`))
      .join(" ");
    return {
      summary: fieldSummary || err.readableMessage || err.message || "Failed to update MSME details.",
      fields,
    };
  }
  return {
    summary: err instanceof Error && err.message ? err.message : "Failed to update MSME details. Please try again.",
    fields,
  };
}

function hydrateForm(data: MSMEInfo): Partial<MSMEInfo> {
  return {
    udyam_number: data.udyam_number ?? "",
    enterprise_name: data.enterprise_name ?? "",
    enterprise_type: (data.enterprise_type ?? "") as MSMEInfo["enterprise_type"],
    nic_code: data.nic_code ?? "",
    registered_at: data.registered_at ? String(data.registered_at).slice(0, 10) : "",
    valid_until: data.valid_until ? String(data.valid_until).slice(0, 10) : "",
    turnover_cr: data.turnover_cr ?? "",
    investment_lakh: data.investment_lakh ?? "",
    certificate_url: data.certificate_url ?? null,
  };
}

const msmeSchema = z
  .object({
    udyam_number: z
      .string()
      .optional()
      .nullable()
      .transform((v) => (v ?? "").trim().toUpperCase())
      .refine(
        (v) => !v || /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(v),
        "Udyam number must follow the format UDYAM-XX-00-0000000."
      ),
    enterprise_type: z.enum(["MICRO", "SMALL", "MEDIUM", ""]).nullable().optional(),
    enterprise_name: z.string().max(200, "Enterprise name must be 200 characters or fewer.").optional().default(""),
    nic_code: z.string().max(20, "NIC code must be 20 characters or fewer.").optional().nullable(),
    registered_at: z.string().optional().nullable(),
    valid_until: z.string().optional().nullable(),
    turnover_cr: z
      .union([z.string(), z.number(), z.null()])
      .optional()
      .refine((v) => v === null || v === undefined || String(v).trim() === "" || (!Number.isNaN(Number(v)) && Number(v) >= 0), "Turnover must be a non-negative number."),
    investment_lakh: z
      .union([z.string(), z.number(), z.null()])
      .optional()
      .refine((v) => v === null || v === undefined || String(v).trim() === "" || (!Number.isNaN(Number(v)) && Number(v) >= 0), "Investment must be a non-negative number."),
  })
  .refine(
    (data) => {
      if (data.registered_at && data.valid_until) {
        return data.valid_until >= data.registered_at;
      }
      return true;
    },
    { message: "Valid Until date cannot be earlier than Registered On date.", path: ["valid_until"] }
  );

export default function MSMEPage() {
  const [info, setInfo] = useState<MSMEInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<Partial<MSMEInfo>>({});
  const [certificateFile, setCertificateFile] = useState<File | null>(null);
  const [clearCertificate, setClearCertificate] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  async function loadMsme() {
    setLoading(true);
    setLoadError(null);
    try {
      const data = (await apiFetch(apiPaths.business.msme)) as MSMEInfo;
      setInfo(data);
      setForm(hydrateForm(data));
    } catch (err) {
      setLoadError(extractErrorMessage(err).summary);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadMsme();
  }, []);

  function startEditing() {
    setErrors({});
    setBannerError(null);
    setBannerSuccess(null);
    setCertificateFile(null);
    setClearCertificate(false);
    if (info) setForm(hydrateForm(info));
    setEditing(true);
  }

  function handleFileSelect(file: File | null) {
    setErrors((prev) => {
      const next = { ...prev };
      delete next.udyam_certificate;
      return next;
    });
    if (!file) {
      setCertificateFile(null);
      return;
    }
    const lower = file.name.toLowerCase();
    const okExt = ALLOWED_CERT_EXT.some((ext) => lower.endsWith(ext));
    if (!okExt) {
      setErrors((prev) => ({ ...prev, udyam_certificate: "Only PDF, JPG, JPEG, PNG, or WEBP files are allowed." }));
      setCertificateFile(null);
      return;
    }
    if (file.size > MAX_CERT_BYTES) {
      setErrors((prev) => ({ ...prev, udyam_certificate: "Certificate file must be 5 MB or smaller." }));
      setCertificateFile(null);
      return;
    }
    setClearCertificate(false);
    setCertificateFile(file);
  }

  const handleSave = async () => {
    setBannerError(null);
    setBannerSuccess(null);

    const result = msmeSchema.safeParse(form);
    if (!result.success) {
      const errs: Record<string, string> = {};
      for (const issue of result.error.issues) {
        const key = String(issue.path[0] ?? "form");
        if (!errs[key]) errs[key] = issue.message;
      }
      setErrors(errs);
      setBannerError("Please fix the highlighted fields before saving.");
      return;
    }

    setErrors({});
    setSaving(true);
    try {
      let updated: MSMEInfo;
      if (certificateFile || clearCertificate) {
        const fd = new FormData();
        fd.append("udyam_number", result.data.udyam_number || "");
        fd.append("enterprise_type", result.data.enterprise_type || "");
        fd.append("enterprise_name", (result.data.enterprise_name || "").trim());
        fd.append("nic_code", (result.data.nic_code || "").trim());
        fd.append("registered_at", result.data.registered_at || "");
        fd.append("valid_until", result.data.valid_until || "");
        fd.append("turnover_cr", form.turnover_cr !== null && form.turnover_cr !== undefined ? String(form.turnover_cr).trim() : "");
        fd.append("investment_lakh", form.investment_lakh !== null && form.investment_lakh !== undefined ? String(form.investment_lakh).trim() : "");
        if (certificateFile) fd.append("udyam_certificate", certificateFile);
        if (clearCertificate) fd.append("clear_certificate", "true");

        updated = (await apiFetch(apiPaths.business.msme, {
          method: "PATCH",
          body: fd,
        })) as MSMEInfo;
      } else {
        updated = (await apiFetch(apiPaths.business.msme, {
          method: "PATCH",
          body: {
            udyam_number: result.data.udyam_number || "",
            enterprise_type: result.data.enterprise_type || "",
            enterprise_name: (result.data.enterprise_name || "").trim(),
            nic_code: (result.data.nic_code || "").trim(),
            registered_at: result.data.registered_at || "",
            valid_until: result.data.valid_until || "",
            turnover_cr: form.turnover_cr !== null && form.turnover_cr !== undefined ? String(form.turnover_cr).trim() : "",
            investment_lakh: form.investment_lakh !== null && form.investment_lakh !== undefined ? String(form.investment_lakh).trim() : "",
          },
        })) as MSMEInfo;
      }

      setInfo(updated);
      setForm(hydrateForm(updated));
      setCertificateFile(null);
      setClearCertificate(false);
      setEditing(false);
      setBannerSuccess("Udyam / MSME certificate details saved successfully.");
    } catch (err) {
      const parsed = extractErrorMessage(err);
      setErrors(parsed.fields);
      setBannerError(parsed.summary);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ERPPageShell
      title="Udyam / MSME Registration"
      subtitle="Full MSME certificate and Udyam registration details (edit anytime)"
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Settings", href: "/admin/settings" },
        { label: "Business Setup", href: "/admin/settings/business-setup" },
        { label: "MSME" },
      ]}
    >
      <div className="max-w-3xl mx-auto space-y-6">
        <WorkspaceSection title="MSME Classification">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {ENTERPRISE_LIMITS.map((e) => (
              <div
                key={e.type}
                className={`p-3 rounded-lg border text-center ${
                  info?.enterprise_type === e.type
                    ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                    : "border-border"
                }`}
              >
                <div className="font-bold text-sm">{e.type}</div>
                <div className="text-xs text-muted-foreground mt-1">Investment: {e.investment}</div>
                <div className="text-xs text-muted-foreground">Turnover: {e.turnover}</div>
              </div>
            ))}
          </div>
        </WorkspaceSection>

        <WorkspaceSection title="Registration &amp; Certificate Details">
          {loadError ? (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <div className="flex-1">
                <p className="font-semibold">Failed to load MSME details</p>
                <p className="text-xs mt-0.5">{loadError}</p>
              </div>
              <button
                type="button"
                onClick={() => void loadMsme()}
                className="rounded border border-red-300 px-2.5 py-1 text-xs font-semibold hover:bg-red-100 dark:hover:bg-red-900/40"
              >
                Retry
              </button>
            </div>
          ) : null}

          {bannerError ? (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{bannerError}</span>
            </div>
          ) : null}

          {bannerSuccess ? (
            <div
              role="status"
              className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200"
            >
              <CheckCircle2 className="size-4 shrink-0" />
              <span>{bannerSuccess}</span>
            </div>
          ) : null}

          {loading ? <div className="py-6 text-center text-muted-foreground">Loading MSME details...</div> : null}

          {!loading && !editing && info ? (
            <div className="space-y-4">
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">Udyam Number</dt>
                  <dd className="font-mono font-semibold mt-1">{info.udyam_number || "Not registered"}</dd>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">Enterprise Type</dt>
                  <dd className="font-semibold mt-1">{info.enterprise_type || "—"}</dd>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">Enterprise Name (on Certificate)</dt>
                  <dd className="font-semibold mt-1">{info.enterprise_name || "—"}</dd>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">NIC Activity Code</dt>
                  <dd className="font-mono font-semibold mt-1">{info.nic_code || "—"}</dd>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">Registered On</dt>
                  <dd className="font-semibold mt-1">
                    {info.registered_at ? new Date(info.registered_at).toLocaleDateString("en-IN") : "—"}
                  </dd>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">Valid Until / Next Review</dt>
                  <dd className="font-semibold mt-1">
                    {info.valid_until ? new Date(info.valid_until).toLocaleDateString("en-IN") : "—"}
                  </dd>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">Annual Turnover</dt>
                  <dd className="font-semibold mt-1">
                    {info.turnover_cr !== null && info.turnover_cr !== undefined && info.turnover_cr !== ""
                      ? `₹${info.turnover_cr} crore`
                      : "—"}
                  </dd>
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
                  <dt className="text-xs text-muted-foreground">Plant / Equipment Investment</dt>
                  <dd className="font-semibold mt-1">
                    {info.investment_lakh !== null && info.investment_lakh !== undefined && info.investment_lakh !== ""
                      ? `₹${info.investment_lakh} lakh`
                      : "—"}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex items-center gap-2 text-sm">
                  <FileText className="size-4 text-primary" />
                  <span className="font-medium">
                    {info.certificate_url ? "Udyam Certificate uploaded" : "No certificate uploaded yet"}
                  </span>
                </div>
                {info.certificate_url ? (
                  <a
                    href={info.certificate_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/5 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/10"
                  >
                    View Certificate <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
              </div>

              <button
                type="button"
                onClick={startEditing}
                className="min-h-[44px] w-full rounded-lg border border-border bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                Edit / Update MSME Certificate Details
              </button>
            </div>
          ) : null}

          {!loading && editing ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="f-udyam-number" className="block text-sm font-medium mb-1">
                    Udyam Registration Number
                  </label>
                  <input
                    id="f-udyam-number"
                    type="text"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono uppercase"
                    value={form.udyam_number || ""}
                    onChange={(e) => setForm({ ...form, udyam_number: e.target.value.toUpperCase() })}
                    placeholder="UDYAM-WB-00-0000000"
                  />
                  {errors.udyam_number ? <p className="text-xs text-destructive mt-1">{errors.udyam_number}</p> : null}
                </div>

                <div>
                  <label htmlFor="f-enterprise-type" className="block text-sm font-medium mb-1">
                    Enterprise Type
                  </label>
                  <select
                    id="f-enterprise-type"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2"
                    value={form.enterprise_type || ""}
                    onChange={(e) => setForm({ ...form, enterprise_type: e.target.value as MSMEInfo["enterprise_type"] })}
                  >
                    <option value="">Select category...</option>
                    <option value="MICRO">Micro</option>
                    <option value="SMALL">Small</option>
                    <option value="MEDIUM">Medium</option>
                  </select>
                  {errors.enterprise_type ? <p className="text-xs text-destructive mt-1">{errors.enterprise_type}</p> : null}
                </div>

                <div>
                  <label htmlFor="f-nic-code" className="block text-sm font-medium mb-1">
                    NIC Activity Code
                  </label>
                  <input
                    id="f-nic-code"
                    type="text"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono"
                    value={form.nic_code || ""}
                    onChange={(e) => setForm({ ...form, nic_code: e.target.value })}
                    placeholder="e.g. 47591"
                  />
                  {errors.nic_code ? <p className="text-xs text-destructive mt-1">{errors.nic_code}</p> : null}
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="f-enterprise-name" className="block text-sm font-medium mb-1">
                    Enterprise Name (as printed on Udyam Certificate)
                  </label>
                  <input
                    id="f-enterprise-name"
                    type="text"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2"
                    value={form.enterprise_name || ""}
                    onChange={(e) => setForm({ ...form, enterprise_name: e.target.value })}
                    placeholder="Registered enterprise legal/trading name"
                  />
                  {errors.enterprise_name ? <p className="text-xs text-destructive mt-1">{errors.enterprise_name}</p> : null}
                </div>

                <div>
                  <label htmlFor="f-registered-at" className="block text-sm font-medium mb-1">
                    Registered On (Optional)
                  </label>
                  <input
                    id="f-registered-at"
                    type="date"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2"
                    value={form.registered_at || ""}
                    onChange={(e) => setForm({ ...form, registered_at: e.target.value })}
                  />
                  {errors.registered_at ? <p className="text-xs text-destructive mt-1">{errors.registered_at}</p> : null}
                </div>

                <div>
                  <label htmlFor="f-valid-until" className="block text-sm font-medium mb-1">
                    Valid Until / Review Date (Optional)
                  </label>
                  <input
                    id="f-valid-until"
                    type="date"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2"
                    value={form.valid_until || ""}
                    onChange={(e) => setForm({ ...form, valid_until: e.target.value })}
                  />
                  {errors.valid_until ? <p className="text-xs text-destructive mt-1">{errors.valid_until}</p> : null}
                </div>

                <div>
                  <label htmlFor="f-turnover-cr" className="block text-sm font-medium mb-1">
                    Annual Turnover in ₹ Crore (Optional)
                  </label>
                  <input
                    id="f-turnover-cr"
                    type="number"
                    min="0"
                    step="0.01"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2"
                    value={form.turnover_cr ?? ""}
                    onChange={(e) => setForm({ ...form, turnover_cr: e.target.value })}
                    placeholder="e.g. 2.50"
                  />
                  {errors.turnover_cr ? <p className="text-xs text-destructive mt-1">{errors.turnover_cr}</p> : null}
                </div>

                <div>
                  <label htmlFor="f-investment-lakh" className="block text-sm font-medium mb-1">
                    Investment in ₹ Lakh (Optional)
                  </label>
                  <input
                    id="f-investment-lakh"
                    type="number"
                    min="0"
                    step="0.01"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2"
                    value={form.investment_lakh ?? ""}
                    onChange={(e) => setForm({ ...form, investment_lakh: e.target.value })}
                    placeholder="e.g. 15.00"
                  />
                  {errors.investment_lakh ? <p className="text-xs text-destructive mt-1">{errors.investment_lakh}</p> : null}
                </div>

                <div className="sm:col-span-2 rounded-lg border border-dashed border-border bg-muted/20 p-4 space-y-2">
                  <label htmlFor="f-udyam-cert" className="flex items-center gap-2 text-sm font-semibold">
                    <Upload className="size-4 text-primary" />
                    Udyam Certificate File (PDF / Image, max 5 MB)
                  </label>
                  <input
                    id="f-udyam-cert"
                    type="file"
                    accept=".pdf,image/jpeg,image/png,image/webp"
                    onChange={(e) => handleFileSelect(e.target.files?.[0] ?? null)}
                    className="w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-primary file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary-foreground"
                  />
                  {certificateFile ? (
                    <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                      Selected: {certificateFile.name} ({Math.round(certificateFile.size / 1024)} KB)
                    </p>
                  ) : null}
                  {info?.certificate_url && !clearCertificate && !certificateFile ? (
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <a
                        href={info.certificate_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-semibold text-primary underline"
                      >
                        Current certificate
                      </a>
                      <button
                        type="button"
                        onClick={() => setClearCertificate(true)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-destructive hover:underline"
                      >
                        <Trash2 className="size-3.5" /> Remove current file
                      </button>
                    </div>
                  ) : null}
                  {clearCertificate ? (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      Current certificate will be removed when you save.{" "}
                      <button type="button" onClick={() => setClearCertificate(false)} className="underline font-semibold">
                        Undo
                      </button>
                    </p>
                  ) : null}
                  {errors.udyam_certificate ? (
                    <p className="text-xs text-destructive">{errors.udyam_certificate}</p>
                  ) : null}
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setErrors({});
                    setBannerError(null);
                    setCertificateFile(null);
                    setClearCertificate(false);
                  }}
                  className="min-h-[44px] flex-1 rounded-lg border border-border py-2 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving}
                  className="min-h-[44px] flex-1 rounded-lg bg-primary py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {saving ? "Saving..." : "Save MSME Details"}
                </button>
              </div>
            </div>
          ) : null}
        </WorkspaceSection>
      </div>
    </ERPPageShell>
  );
}
