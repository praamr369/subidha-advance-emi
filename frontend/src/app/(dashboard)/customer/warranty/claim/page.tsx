"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { FileCheck2, Hammer, ShieldCheck, Sparkles, UploadCloud, Wrench } from "lucide-react";

import CustomerPageShell from "@/components/layout/CustomerPageShell";
import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import {
  createCustomerServiceRequest,
  listCustomerServiceCatalog,
  type ServiceCatalogEntry,
  type ServiceWarrantyCategory,
  type ServiceWarrantyMode,
} from "@/services/service-warranty";

type Subscription = {
  id: number;
  product_name: string;
  subscription_number: string;
  product_id: number;
};

const SERVICE_CATEGORIES: { value: ServiceWarrantyCategory; label: string }[] = [
  { value: "WARRANTY_DEFECT", label: "Warranty Manufacturing / Structural Defect" },
  { value: "CARPENTER", label: "Carpenter Repair & Joinery" },
  { value: "POLISH", label: "Furniture Polishing & Finishing" },
  { value: "REPAIR", label: "General Repair & Refurbishment" },
  { value: "INSTALLATION", label: "Assembly & Installation" },
  { value: "HARDWARE", label: "Hardware / Hinges / Channels / Locks" },
  { value: "UPHOLSTERY", label: "Upholstery & Cushion Work" },
  { value: "MAINTENANCE", label: "Maintenance / Servicing" },
  { value: "OTHER", label: "Other Service" },
];

const inputCls =
  "w-full rounded-2xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/30";

export default function CustomerServiceAndWarrantyRequestPage() {
  const router = useRouter();
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [catalog, setCatalog] = useState<ServiceCatalogEntry[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  const [serviceMode, setServiceMode] = useState<ServiceWarrantyMode>("WARRANTY_FREE");
  const [serviceCategory, setServiceCategory] = useState<ServiceWarrantyCategory>("WARRANTY_DEFECT");
  const [subscriptionId, setSubscriptionId] = useState("");
  const [productName, setProductName] = useState("");
  const [catalogItemId, setCatalogItemId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [serialNumber, setSerialNumber] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [issueTitle, setIssueTitle] = useState("");
  const [issueDescription, setIssueDescription] = useState("");
  const [preferredDate, setPreferredDate] = useState("");
  const [address, setAddress] = useState("");
  const [billFile, setBillFile] = useState<File | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [subsRes, catRes] = await Promise.all([
          apiFetch(`${apiPaths.customer.subscriptions}?page_size=50`).catch(() => ({ results: [] })),
          listCustomerServiceCatalog().catch(() => ({ count: 0, results: [] })),
        ]);
        if (!active) return;
        const subRows = Array.isArray(subsRes)
          ? (subsRes as Subscription[])
          : ((subsRes as { results?: Subscription[] })?.results ?? []);
        setSubs(subRows);
        setCatalog(catRes.results || []);
      } finally {
        if (active) setLoadingInit(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  function handleModeChange(mode: ServiceWarrantyMode) {
    setServiceMode(mode);
    setError(null);
    if (mode === "WARRANTY_FREE") {
      setServiceCategory("WARRANTY_DEFECT");
    } else if (serviceCategory === "WARRANTY_DEFECT") {
      setServiceCategory("REPAIR");
    }
  }

  function handleCatalogSelect(idStr: string) {
    setCatalogItemId(idStr);
    const chosen = catalog.find((c) => String(c.id) === idStr);
    if (chosen) {
      if (!issueTitle.trim()) {
        setIssueTitle(chosen.name);
      }
      if (chosen.service_type === "POLISH") setServiceCategory("POLISH");
      else if (chosen.service_type === "INSTALLATION") setServiceCategory("INSTALLATION");
      else if (chosen.service_type === "REPAIR") setServiceCategory("REPAIR");
      else if (chosen.service_type === "MAINTENANCE") setServiceCategory("MAINTENANCE");
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!issueTitle.trim()) {
      setError("Please enter a short title for the service or issue.");
      return;
    }
    if (serviceMode === "WARRANTY_FREE" && !billFile) {
      setError("A valid warranty bill or invoice file (PDF, JPG, PNG, or WEBP) is required for free warranty service.");
      return;
    }

    const chosenSub = subs.find((s) => String(s.id) === subscriptionId);
    const fd = new FormData();
    fd.append("service_mode", serviceMode);
    fd.append("service_category", serviceCategory);
    fd.append("issue_title", issueTitle.trim());
    fd.append("issue_description", issueDescription.trim());
    if (subscriptionId) {
      fd.append("subscription_id", subscriptionId);
    }
    if (chosenSub?.product_id) {
      fd.append("product_id", String(chosenSub.product_id));
      fd.append("product_name", chosenSub.product_name);
    } else if (productName.trim()) {
      fd.append("product_name", productName.trim());
    }
    if (catalogItemId) fd.append("service_catalog_item_id", catalogItemId);
    if (invoiceNumber.trim()) fd.append("invoice_number_input", invoiceNumber.trim());
    if (serialNumber.trim()) fd.append("serial_number", serialNumber.trim());
    if (purchaseDate) fd.append("purchase_date", purchaseDate);
    if (preferredDate) fd.append("preferred_date", preferredDate);
    if (address.trim()) fd.append("customer_address", address.trim());
    if (billFile) fd.append("warranty_bill_file", billFile);

    setSubmitting(true);
    try {
      const created = await createCustomerServiceRequest(fd);
      router.push(`/customer/warranty/status/${created.id}?kind=service`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit service request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const todayStr = new Date().toISOString().split("T")[0];

  return (
    <CustomerPageShell
      title="Warranty & Add-On Service Request"
      subtitle="Claim free warranty service with bill upload or book a carpenter, polish man, or technician"
      backHref="/customer/warranty/service-history"
      backLabel="Service History"
    >
      <div className="mx-auto max-w-2xl space-y-5 px-4 pb-8">
        {/* Quick link to history */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card p-3.5 text-xs">
          <span className="text-muted-foreground">
            Track existing warranty verifications, assigned technician phone numbers, and service bills.
          </span>
          <Link
            href="/customer/warranty/service-history"
            className="font-semibold text-primary underline-offset-2 hover:underline"
          >
            View My Service Requests →
          </Link>
        </div>

        {/* Service Mode Switcher */}
        <div className="grid gap-3 sm:grid-cols-3">
          <button
            type="button"
            onClick={() => handleModeChange("WARRANTY_FREE")}
            className={`flex flex-col items-start gap-1.5 rounded-2xl border p-4 text-left transition ${
              serviceMode === "WARRANTY_FREE"
                ? "border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-500/20 dark:bg-emerald-950/30"
                : "border-border bg-card hover:border-primary/40"
            }`}
          >
            <ShieldCheck className="size-5 text-emerald-600" />
            <div className="text-sm font-bold text-foreground">In-Warranty Service</div>
            <p className="text-xs text-muted-foreground">
              Upload valid warranty bill. Free service after admin verification.
            </p>
          </button>

          <button
            type="button"
            onClick={() => handleModeChange("ADDON_AFTER_WARRANTY")}
            className={`flex flex-col items-start gap-1.5 rounded-2xl border p-4 text-left transition ${
              serviceMode === "ADDON_AFTER_WARRANTY"
                ? "border-primary bg-primary/5 ring-2 ring-primary/20"
                : "border-border bg-card hover:border-primary/40"
            }`}
          >
            <Sparkles className="size-5 text-primary" />
            <div className="text-sm font-bold text-foreground">After-Warranty Add-On</div>
            <p className="text-xs text-muted-foreground">
              Polish, carpenter work, or repair after warranty expires.
            </p>
          </button>

          <button
            type="button"
            onClick={() => handleModeChange("OUT_OF_WARRANTY_PAID")}
            className={`flex flex-col items-start gap-1.5 rounded-2xl border p-4 text-left transition ${
              serviceMode === "OUT_OF_WARRANTY_PAID"
                ? "border-amber-500 bg-amber-50/70 ring-2 ring-amber-500/20 dark:bg-amber-950/30"
                : "border-border bg-card hover:border-primary/40"
            }`}
          >
            <Hammer className="size-5 text-amber-600" />
            <div className="text-sm font-bold text-foreground">Without-Warranty Service</div>
            <p className="text-xs text-muted-foreground">
              Any furniture repair, assembly, or polish (chargeable).
            </p>
          </button>
        </div>

        {/* Form */}
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 rounded-3xl border border-border bg-card p-5 shadow-sm">
          {error ? (
            <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          ) : null}

          {/* Subscription or Manual Product */}
          {!loadingInit && subs.length > 0 ? (
            <div>
              <label htmlFor="sw-sub" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                Select Purchased Plan / Subscription (optional)
              </label>
              <select
                id="sw-sub"
                className={inputCls}
                value={subscriptionId}
                onChange={(e) => {
                  setSubscriptionId(e.target.value);
                  const found = subs.find((s) => String(s.id) === e.target.value);
                  if (found) setProductName(found.product_name);
                }}
              >
                <option value="">Other product / Direct purchase / Not listed</option>
                {subs.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.subscription_number} — {s.product_name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="sw-product-name" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                Furniture / Product Name
              </label>
              <input
                id="sw-product-name"
                type="text"
                className={inputCls}
                placeholder="e.g. Teak Double Bed / Wardrobe / Sofa"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="sw-category" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                Service Type *
              </label>
              <select
                id="sw-category"
                className={inputCls}
                value={serviceCategory}
                onChange={(e) => setServiceCategory(e.target.value as ServiceWarrantyCategory)}
              >
                {SERVICE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {serviceMode !== "WARRANTY_FREE" && catalog.length > 0 ? (
            <div>
              <label htmlFor="sw-catalog" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                Choose Add-On Service Package (optional)
              </label>
              <select
                id="sw-catalog"
                className={inputCls}
                value={catalogItemId}
                onChange={(e) => handleCatalogSelect(e.target.value)}
              >
                <option value="">Custom service (admin will quote exact charge)</option>
                {catalog.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.service_type}) — Est. ₹{item.standard_price}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div>
            <label htmlFor="sw-title" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
              Issue / Work Summary *
            </label>
            <input
              id="sw-title"
              type="text"
              className={inputCls}
              placeholder={
                serviceMode === "WARRANTY_FREE"
                  ? "e.g. Bed hydraulic lift jammed / Frame joint crack"
                  : "e.g. Full bed melamine polishing & hinge replacement"
              }
              value={issueTitle}
              onChange={(e) => setIssueTitle(e.target.value)}
              required
            />
          </div>

          <div>
            <label htmlFor="sw-desc" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
              Detailed Description & Materials Needed (if known)
            </label>
            <textarea
              id="sw-desc"
              rows={3}
              className={inputCls}
              placeholder="Describe the issue, polish finish, carpenter repair needed, or any broken hardware..."
              value={issueDescription}
              onChange={(e) => setIssueDescription(e.target.value)}
            />
          </div>

          {/* Warranty Bill Upload Section */}
          <div
            className={`rounded-2xl border p-4 ${
              serviceMode === "WARRANTY_FREE"
                ? "border-emerald-300 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20"
                : "border-border bg-muted/30"
            }`}
          >
            <div className="flex items-start gap-2.5">
              <UploadCloud className="mt-0.5 size-5 shrink-0 text-emerald-600" />
              <div className="flex-1 space-y-2">
                <div className="text-xs font-bold text-foreground">
                  {serviceMode === "WARRANTY_FREE"
                    ? "Upload Valid Warranty Bill / Invoice * (Mandatory for Free Warranty)"
                    : "Upload Purchase Bill / Photo (Optional)"}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Accepted formats: PDF, JPG, PNG, WEBP (max 5 MB). Admin will verify your warranty bill before approving free service.
                </p>

                <div className="grid gap-3 sm:grid-cols-3">
                  <input
                    type="text"
                    className={inputCls}
                    placeholder="Bill / Invoice #"
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                  />
                  <input
                    type="text"
                    className={inputCls}
                    placeholder="Serial / Warranty Card #"
                    value={serialNumber}
                    onChange={(e) => setSerialNumber(e.target.value)}
                  />
                  <input
                    type="date"
                    className={inputCls}
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    max={todayStr}
                    title="Purchase / Delivery Date"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <label className="flex flex-1 cursor-pointer items-center justify-between gap-3 rounded-xl border border-dashed border-primary/50 bg-background px-3.5 py-2.5 text-xs hover:bg-muted/40">
                    <span className="truncate font-medium text-foreground">
                      {billFile ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                          <FileCheck2 className="size-4" /> {billFile.name} (
                          {(billFile.size / 1024).toFixed(0)} KB)
                        </span>
                      ) : (
                        "Tap to choose warranty bill (PDF / Image)…"
                      )}
                    </span>
                    <span className="shrink-0 rounded-lg bg-primary/10 px-2.5 py-1 font-semibold text-primary">
                      Browse
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0] ?? null;
                        if (!file) {
                          setBillFile(null);
                          return;
                        }
                        if (file.size > 5 * 1024 * 1024) {
                          setError("Warranty bill file must be 5 MB or smaller.");
                          e.target.value = "";
                          return;
                        }
                        const okType = [
                          "application/pdf",
                          "image/jpeg",
                          "image/png",
                          "image/webp",
                        ].includes(file.type) || /\.(pdf|jpe?g|png|webp)$/i.test(file.name);
                        if (!okType) {
                          setError("Only PDF, JPG, PNG, or WEBP files are accepted for warranty bills.");
                          e.target.value = "";
                          return;
                        }
                        setError(null);
                        setBillFile(file);
                      }}
                    />
                  </label>
                  {billFile ? (
                    <button
                      type="button"
                      onClick={() => setBillFile(null)}
                      className="rounded-xl border border-border px-3 py-2.5 text-xs font-semibold text-muted-foreground hover:bg-muted"
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="sw-pref-date" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                Preferred Visit Date
              </label>
              <input
                id="sw-pref-date"
                type="date"
                className={inputCls}
                min={todayStr}
                value={preferredDate}
                onChange={(e) => setPreferredDate(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="sw-address" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                Visit Address (optional if same as profile)
              </label>
              <input
                id="sw-address"
                type="text"
                className={inputCls}
                placeholder="House / Flat, Street, Landmark"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-primary px-5 py-3 text-sm font-bold text-primary-foreground shadow-sm transition hover:opacity-95 disabled:opacity-50"
          >
            <Wrench className="size-4" />
            {submitting
              ? "Submitting Request..."
              : serviceMode === "WARRANTY_FREE"
                ? "Submit Warranty Bill & Request Free Service"
                : "Submit Service Request"}
          </button>
        </form>
      </div>
    </CustomerPageShell>
  );
}
