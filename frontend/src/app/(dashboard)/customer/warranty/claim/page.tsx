"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { CheckCircle2, FileCheck2, Hammer, Package, ShieldCheck, Sparkles, UploadCloud, Wrench } from "lucide-react";

import CustomerPageShell from "@/components/layout/CustomerPageShell";
import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import {
  getCustomerDirectSale,
  listCustomerDirectSales,
  type CustomerDirectSaleDetail,
  type CustomerDirectSaleListItem,
} from "@/services/customer";
import {
  createCustomerServiceRequest,
  listCustomerServiceCatalog,
  type ServiceCatalogEntry,
  type ServiceWarrantyCategory,
  type ServiceWarrantyMode,
} from "@/services/service-warranty";

type ContractLineItem = {
  id?: number;
  product?: number;
  product_id?: number;
  product_name?: string;
  product_code?: string;
  quantity?: number;
};

type Subscription = {
  id: number;
  product_name: string;
  subscription_number: string;
  product_id: number;
  plan_type?: string;
  contract_items?: ContractLineItem[];
};

type SelectableItem = {
  key: string;
  product_id: number | null;
  product_name: string;
  product_code?: string;
  quantity?: number;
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
  const searchParams = useSearchParams();
  const qSubId = (searchParams.get("subscription") || "").trim();
  const qSaleId = (searchParams.get("direct_sale") || "").trim();
  const qProductId = (searchParams.get("product_id") || "").trim();
  const qProductName = (searchParams.get("product_name") || "").trim();
  const qInvoice = (searchParams.get("invoice") || "").trim();
  const qMode = (searchParams.get("mode") || "").trim().toUpperCase();

  const [subs, setSubs] = useState<Subscription[]>([]);
  const [directSales, setDirectSales] = useState<CustomerDirectSaleListItem[]>([]);
  const [selectedSaleDetail, setSelectedSaleDetail] = useState<CustomerDirectSaleDetail | null>(null);
  const [loadingSaleDetail, setLoadingSaleDetail] = useState(false);
  const [catalog, setCatalog] = useState<ServiceCatalogEntry[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);

  const [sourceType, setSourceType] = useState<"SUBSCRIPTION" | "DIRECT_SALE" | "OTHER">(
    qSaleId ? "DIRECT_SALE" : qSubId ? "SUBSCRIPTION" : "SUBSCRIPTION"
  );
  const [serviceMode, setServiceMode] = useState<ServiceWarrantyMode>(
    qMode === "ADDON_AFTER_WARRANTY" || qMode === "OUT_OF_WARRANTY_PAID"
      ? (qMode as ServiceWarrantyMode)
      : "WARRANTY_FREE"
  );
  const [serviceCategory, setServiceCategory] = useState<ServiceWarrantyCategory>(
    qMode === "ADDON_AFTER_WARRANTY" || qMode === "OUT_OF_WARRANTY_PAID" ? "REPAIR" : "WARRANTY_DEFECT"
  );
  const [subscriptionId, setSubscriptionId] = useState(qSubId);
  const [directSaleId, setDirectSaleId] = useState(qSaleId);
  const [selectedProductId, setSelectedProductId] = useState(qProductId);
  const [productName, setProductName] = useState(qProductName);
  const [catalogItemId, setCatalogItemId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState(qInvoice);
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
        const [subsRes, salesRes, catRes] = await Promise.all([
          apiFetch(`${apiPaths.customer.subscriptions}?page_size=50`).catch(() => ({ results: [] })),
          listCustomerDirectSales({ pageSize: 50 }).catch(() => ({ count: 0, results: [] })),
          listCustomerServiceCatalog().catch(() => ({ count: 0, results: [] })),
        ]);
        if (!active) return;
        const subRows = Array.isArray(subsRes)
          ? (subsRes as Subscription[])
          : ((subsRes as { results?: Subscription[] })?.results ?? []);
        setSubs(subRows);
        setDirectSales(salesRes.results || []);
        setCatalog(catRes.results || []);
      } finally {
        if (active) setLoadingInit(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (sourceType !== "DIRECT_SALE" || !directSaleId) {
      setSelectedSaleDetail(null);
      return;
    }
    let active = true;
    setLoadingSaleDetail(true);
    void getCustomerDirectSale(directSaleId)
      .then((detail) => {
        if (!active) return;
        setSelectedSaleDetail(detail);
        if (!invoiceNumber && (detail.invoice_number || detail.document_number)) {
          setInvoiceNumber(detail.invoice_number || detail.document_number || "");
        }
        if (!purchaseDate && detail.sale_date) {
          setPurchaseDate(String(detail.sale_date).slice(0, 10));
        }
        const items = detail.line_items || [];
        if (items.length === 1) {
          const only = items[0];
          const pid = Number(only.product_id) || null;
          if (pid && !selectedProductId) setSelectedProductId(String(pid));
          if (!productName) setProductName(String(only.product_name || only.description || ""));
        } else if (qProductId) {
          const match = items.find((it) => String(it.product_id) === qProductId);
          if (match) {
            setSelectedProductId(qProductId);
            setProductName(String(match.product_name || match.description || qProductName));
          }
        }
      })
      .catch(() => {
        if (active) setSelectedSaleDetail(null);
      })
      .finally(() => {
        if (active) setLoadingSaleDetail(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceType, directSaleId]);

  const selectableItems = useMemo<SelectableItem[]>(() => {
    if (sourceType === "SUBSCRIPTION" && subscriptionId) {
      const sub = subs.find((s) => String(s.id) === subscriptionId);
      if (!sub) return [];
      const items = Array.isArray(sub.contract_items) ? sub.contract_items : [];
      if (items.length > 0) {
        return items.map((it, idx) => ({
          key: `sub-item-${it.id ?? idx}-${it.product_id ?? it.product ?? idx}`,
          product_id: Number(it.product_id ?? it.product) || null,
          product_name: (it.product_name || sub.product_name || `Item ${idx + 1}`).replace(/\s*\([^)]+:[^)]+\)\s*$/i, "").trim(),
          product_code: it.product_code,
          quantity: it.quantity ?? 1,
        }));
      }
      return sub.product_id
        ? [
            {
              key: `sub-primary-${sub.id}-${sub.product_id}`,
              product_id: sub.product_id,
              product_name: sub.product_name || `Product #${sub.product_id}`,
              quantity: 1,
            },
          ]
        : [];
    }
    if (sourceType === "DIRECT_SALE" && selectedSaleDetail) {
      return (selectedSaleDetail.line_items || []).map((line, idx) => ({
        key: `sale-line-${idx}-${line.product_id ?? idx}`,
        product_id: Number(line.product_id) || null,
        product_name: String(line.product_name || line.description || `Item ${idx + 1}`),
        quantity: Number(line.quantity || 1),
      }));
    }
    return [];
  }, [sourceType, subscriptionId, subs, selectedSaleDetail]);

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

    if (sourceType !== "OTHER" && selectableItems.length > 1 && !selectedProductId && !productName.trim()) {
      setError("Please select the specific product from this bulk contract / sale.");
      return;
    }

    const chosenSub = sourceType === "SUBSCRIPTION" ? subs.find((s) => String(s.id) === subscriptionId) : undefined;
    const fd = new FormData();
    fd.append("service_mode", serviceMode);
    fd.append("service_category", serviceCategory);
    fd.append("issue_title", issueTitle.trim());
    fd.append("issue_description", issueDescription.trim());
    if (sourceType === "SUBSCRIPTION" && subscriptionId) {
      fd.append("subscription_id", subscriptionId);
    }
    if (sourceType === "DIRECT_SALE" && directSaleId) {
      fd.append("direct_sale_id", directSaleId);
    }
    const resolvedProductId = selectedProductId || (chosenSub?.product_id ? String(chosenSub.product_id) : "");
    if (resolvedProductId && sourceType !== "OTHER") {
      fd.append("product_id", resolvedProductId);
    }
    if (productName.trim()) {
      fd.append("product_name", productName.trim());
    } else if (chosenSub?.product_name) {
      fd.append("product_name", chosenSub.product_name);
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
      <div className="mx-auto w-full min-w-0 max-w-2xl space-y-5 px-3.5 pb-8 sm:px-4">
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

          {/* Purchase Source Switcher + Multi-Item Product Picker */}
          {!loadingInit && (subs.length > 0 || directSales.length > 0) ? (
            <div className="space-y-3 rounded-2xl border border-border bg-muted/20 p-3.5">
              <div className="text-xs font-bold text-foreground">Which purchase is this for?</div>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSourceType("SUBSCRIPTION");
                    setDirectSaleId("");
                    setSelectedSaleDetail(null);
                  }}
                  className={`min-h-[40px] rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                    sourceType === "SUBSCRIPTION"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted"
                  }`}
                >
                  Contract / Plan
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSourceType("DIRECT_SALE");
                    setSubscriptionId("");
                  }}
                  className={`min-h-[40px] rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                    sourceType === "DIRECT_SALE"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted"
                  }`}
                >
                  Direct Sale
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSourceType("OTHER");
                    setSubscriptionId("");
                    setDirectSaleId("");
                    setSelectedProductId("");
                    setSelectedSaleDetail(null);
                  }}
                  className={`min-h-[40px] rounded-xl border px-2 py-2 text-xs font-semibold transition ${
                    sourceType === "OTHER"
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:bg-muted"
                  }`}
                >
                  Other Product
                </button>
              </div>

              {sourceType === "SUBSCRIPTION" ? (
                <div>
                  <label htmlFor="sw-sub" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                    Select Contract / Subscription
                  </label>
                  <select
                    id="sw-sub"
                    className={inputCls}
                    value={subscriptionId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSubscriptionId(nextId);
                      setSelectedProductId("");
                      const found = subs.find((s) => String(s.id) === nextId);
                      if (found) {
                        const items = Array.isArray(found.contract_items) ? found.contract_items : [];
                        if (items.length === 1) {
                          const onlyPid = items[0].product_id ?? items[0].product;
                          if (onlyPid) setSelectedProductId(String(onlyPid));
                          setProductName(items[0].product_name || found.product_name);
                        } else if (items.length === 0) {
                          if (found.product_id) setSelectedProductId(String(found.product_id));
                          setProductName(found.product_name);
                        } else {
                          setProductName("");
                        }
                      }
                    }}
                  >
                    <option value="">Choose a contract / subscription...</option>
                    {subs.map((s) => {
                      const count = Array.isArray(s.contract_items) ? s.contract_items.length : 0;
                      const suffix = count > 1 ? `(${count} products bundle)` : `— ${s.product_name}`;
                      return (
                        <option key={s.id} value={s.id}>
                          {s.subscription_number} {suffix}
                        </option>
                      );
                    })}
                  </select>
                </div>
              ) : null}

              {sourceType === "DIRECT_SALE" ? (
                <div>
                  <label htmlFor="sw-sale" className="mb-1.5 block text-xs font-semibold text-muted-foreground">
                    Select Direct Sale Invoice
                  </label>
                  <select
                    id="sw-sale"
                    className={inputCls}
                    value={directSaleId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setDirectSaleId(nextId);
                      setSelectedProductId("");
                      setProductName("");
                      const found = directSales.find((d) => String(d.id) === nextId);
                      if (found) {
                        setInvoiceNumber(found.invoice_number || found.document_number || "");
                        if (found.sale_date) setPurchaseDate(String(found.sale_date).slice(0, 10));
                      }
                    }}
                  >
                    <option value="">Choose a direct sale invoice...</option>
                    {directSales.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.invoice_number || d.document_number || `Sale #${d.id}`} ({d.item_count || 1} item{(d.item_count || 1) > 1 ? "s" : ""})
                        {d.item_names && d.item_names.length > 0 ? ` — ${d.item_names.slice(0, 2).join(", ")}` : ""}
                      </option>
                    ))}
                  </select>
                  {loadingSaleDetail ? (
                    <p className="mt-1.5 text-[11px] text-muted-foreground">Loading products from this invoice...</p>
                  ) : null}
                </div>
              ) : null}

              {sourceType !== "OTHER" && selectableItems.length > 0 ? (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                      <Package className="size-3.5 text-primary" />
                      Select Particular Product ({selectableItems.length} item{selectableItems.length > 1 ? "s" : ""})
                    </span>
                    {selectableItems.length > 1 && !selectedProductId ? (
                      <span className="text-[11px] font-medium text-amber-700">Tap 1 product</span>
                    ) : null}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {selectableItems.map((item) => {
                      const itemPidStr = item.product_id ? String(item.product_id) : "";
                      const isSelected =
                        (itemPidStr && selectedProductId === itemPidStr) ||
                        (!itemPidStr && productName === item.product_name);
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => {
                            setSelectedProductId(itemPidStr);
                            setProductName(item.product_name);
                          }}
                          className={`flex min-h-[48px] items-start justify-between gap-2 rounded-xl border p-3 text-left text-xs transition ${
                            isSelected
                              ? "border-primary bg-primary/10 ring-1 ring-primary/30"
                              : "border-border bg-background hover:border-primary/40"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-foreground leading-snug">{item.product_name}</div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              Qty: {item.quantity ?? 1}
                              {item.product_code ? ` · ${item.product_code}` : ""}
                            </div>
                          </div>
                          {isSelected ? (
                            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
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
            className={`min-w-0 overflow-hidden rounded-2xl border p-3.5 sm:p-4 ${
              serviceMode === "WARRANTY_FREE"
                ? "border-emerald-300 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20"
                : "border-border bg-muted/30"
            }`}
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <UploadCloud className="mt-0.5 size-5 shrink-0 text-emerald-600" />
              <div className="min-w-0 flex-1 space-y-2">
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

                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-primary/50 bg-background px-3 py-2.5 text-xs hover:bg-muted/40">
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
