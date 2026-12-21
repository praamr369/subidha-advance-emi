"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { WorkspaceSection } from "@/components/ui/workspace";
import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import {
  getCustomerDirectSale,
  listCustomerDirectSales,
  type CustomerDirectSaleListItem,
} from "@/services/customer";

type ContractLineItem = {
  id?: number;
  product?: number;
  product_id?: number;
  product_name?: string;
  quantity?: number;
};

type Subscription = {
  id: number;
  product_name: string;
  subscription_number: string;
  product_id: number;
  contract_items?: ContractLineItem[];
};

type WarrantyChoice = {
  key: string;
  sourceType: "SUBSCRIPTION" | "DIRECT_SALE";
  sourceId: number;
  productId: number;
  label: string;
  productName: string;
  invoice?: string;
};

type WarrantyInfo = {
  product_id: number;
  product_name: string;
  warranty_enabled: boolean;
  manufacturing_months: number;
  structural_months: number;
  extended_months_max: number;
  purchase_date: string | null;
  manufacturing_expiry: string | null;
  structural_expiry: string | null;
  is_manufacturing_active: boolean;
  is_structural_active: boolean;
  coverage_basis?: string;
  source_type?: string;
  subscription_id?: number;
  direct_sale_id?: number;
  direct_sale_no?: string;
};

export default function WarrantyCheckPage() {
  const searchParams = useSearchParams();
  const qSubId = (searchParams.get("subscription") || "").trim();
  const qSaleId = (searchParams.get("direct_sale") || "").trim();
  const qProductId = (searchParams.get("product_id") || "").trim();

  const [subs, setSubs] = useState<Subscription[]>([]);
  const [sales, setSales] = useState<CustomerDirectSaleListItem[]>([]);
  const [saleChoices, setSaleChoices] = useState<WarrantyChoice[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [info, setInfo] = useState<WarrantyInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([
      apiFetch(`${apiPaths.customer.subscriptions}?page_size=50`)
        .then((d) => setSubs(Array.isArray(d) ? (d as Subscription[]) : ((d as { results?: Subscription[] })?.results ?? [])))
        .catch(() => {}),
      listCustomerDirectSales({ pageSize: 50 })
        .then((d) => setSales(d.results || []))
        .catch(() => {}),
    ]);
  }, []);

  useEffect(() => {
    if (sales.length === 0) return;
    let active = true;
    void Promise.all(
      sales.slice(0, 20).map((s) =>
        getCustomerDirectSale(s.id)
          .then((detail) =>
            (detail.line_items || [])
              .filter((line) => Number(line.product_id) > 0)
              .map((line, idx) => ({
                key: `sale-${s.id}-${line.product_id}-${idx}`,
                sourceType: "DIRECT_SALE" as const,
                sourceId: s.id,
                productId: Number(line.product_id),
                productName: String(line.product_name || line.description || `Product #${line.product_id}`),
                invoice: detail.invoice_number || detail.document_number || "",
                label: `[Direct Sale] ${detail.invoice_number || detail.document_number || `Sale #${s.id}`} — ${line.product_name || line.description || `Item ${idx + 1}`}`,
              }))
          )
          .catch(() => [])
      )
    ).then((nested) => {
      if (active) setSaleChoices(nested.flat());
    });
    return () => {
      active = false;
    };
  }, [sales]);

  const choices = useMemo<WarrantyChoice[]>(() => {
    const subItems: WarrantyChoice[] = [];
    for (const s of subs) {
      const items = Array.isArray(s.contract_items) ? s.contract_items : [];
      if (items.length > 0) {
        items.forEach((it, idx) => {
          const pid = Number(it.product_id ?? it.product);
          if (!pid) return;
          const cleanName = (it.product_name || s.product_name || `Item ${idx + 1}`)
            .replace(/\s*\([^)]+:[^)]+\)\s*$/i, "")
            .trim();
          subItems.push({
            key: `sub-${s.id}-${pid}-${idx}`,
            sourceType: "SUBSCRIPTION",
            sourceId: s.id,
            productId: pid,
            productName: cleanName,
            label: `${s.subscription_number} — ${cleanName}${items.length > 1 ? ` (Item ${idx + 1}/${items.length})` : ""}`,
          });
        });
      } else if (s.product_id) {
        subItems.push({
          key: `sub-${s.id}-${s.product_id}`,
          sourceType: "SUBSCRIPTION",
          sourceId: s.id,
          productId: s.product_id,
          productName: s.product_name,
          label: `${s.subscription_number} — ${s.product_name}`,
        });
      }
    }
    return [...subItems, ...saleChoices];
  }, [subs, saleChoices]);

  const runCheck = useCallback(async (choice: WarrantyChoice) => {
    setLoading(true);
    setError(null);
    try {
      const query =
        choice.sourceType === "DIRECT_SALE"
          ? `?direct_sale_id=${choice.sourceId}`
          : `?subscription_id=${choice.sourceId}`;
      const res = await apiFetch(`${apiPaths.warranty.check(choice.productId)}${query}`);
      setInfo(res as WarrantyInfo);
    } catch {
      setError("Could not fetch warranty information for this product.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedKey || choices.length === 0 || !qProductId) return;
    const match = choices.find((c) => {
      if (String(c.productId) !== qProductId) return false;
      if (qSaleId && c.sourceType === "DIRECT_SALE" && String(c.sourceId) === qSaleId) return true;
      if (qSubId && c.sourceType === "SUBSCRIPTION" && String(c.sourceId) === qSubId) return true;
      return !qSaleId && !qSubId;
    });
    if (match) {
      setSelectedKey(match.key);
      void runCheck(match);
    }
  }, [choices, qProductId, qSaleId, qSubId, selectedKey, runCheck]);

  const selectedChoice = choices.find((c) => c.key === selectedKey) || null;

  const handleCheck = async () => {
    if (!selectedChoice) return;
    await runCheck(selectedChoice);
  };

  const claimHref = selectedChoice
    ? selectedChoice.sourceType === "DIRECT_SALE"
      ? `/customer/warranty/claim?direct_sale=${selectedChoice.sourceId}&product_id=${selectedChoice.productId}&product_name=${encodeURIComponent(selectedChoice.productName)}${selectedChoice.invoice ? `&invoice=${encodeURIComponent(selectedChoice.invoice)}` : ""}`
      : `/customer/warranty/claim?subscription=${selectedChoice.sourceId}&product_id=${selectedChoice.productId}&product_name=${encodeURIComponent(selectedChoice.productName)}`
    : "/customer/warranty/claim";

  const extendedHref =
    selectedChoice && selectedChoice.sourceType === "SUBSCRIPTION"
      ? `/customer/warranty/extended?subscription=${selectedChoice.sourceId}&product_id=${selectedChoice.productId}`
      : "/customer/warranty/extended";

  return (
    <ERPPageShell
      title="Warranty Check"
      subtitle="Check warranty coverage for any product in your contracts or direct sales"
      breadcrumbs={[{ label: "Home", href: "/customer" }, { label: "Warranty" }, { label: "Check Coverage" }]}
    >
      <div className="mx-auto w-full min-w-0 max-w-2xl space-y-6">
        <WorkspaceSection title="Select Product" className="min-w-0 overflow-hidden">
          <div className="flex w-full min-w-0 flex-col gap-3 sm:flex-row">
            <select
              className="w-full min-w-0 flex-1 min-h-[44px] border rounded-lg px-3 py-2 bg-white dark:bg-gray-800 dark:border-gray-600 text-sm"
              value={selectedKey}
              onChange={(e) => { setSelectedKey(e.target.value); setInfo(null); }}
            >
              <option value="">Choose a product from your contracts or sales...</option>
              {choices.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
            <button
              onClick={handleCheck}
              disabled={!selectedKey || loading}
              className="w-full sm:w-auto shrink-0 min-h-[44px] px-4 py-2 bg-blue-600 text-white rounded-lg font-medium disabled:opacity-50 hover:bg-blue-700"
            >
              {loading ? "Checking..." : "Check"}
            </button>
          </div>
          {error && <div className="mt-3 text-red-600 text-sm">{error}</div>}
        </WorkspaceSection>

        {info && (
          <>
            {!info.warranty_enabled ? (
              <WorkspaceSection title="Warranty Status" className="min-w-0 overflow-hidden">
                <div className="text-center py-6">
                  <div className="text-3xl mb-2">❌</div>
                  <p className="font-medium break-words">No warranty on {info.product_name}</p>
                  <p className="text-sm text-gray-500 mt-1">This product does not have a manufacturer warranty.</p>
                </div>
              </WorkspaceSection>
            ) : (
              <WorkspaceSection title={`Warranty Coverage — ${info.product_name}`} className="min-w-0 overflow-hidden">
                <div className="space-y-4">
                  <div className={`p-3.5 sm:p-4 rounded-lg border-2 ${info.is_manufacturing_active ? "border-green-400 bg-green-50 dark:bg-green-900/20" : "border-gray-200 bg-gray-50 dark:bg-gray-800"}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">Manufacturing Warranty</div>
                        <div className="text-sm text-gray-600 dark:text-gray-400 break-words">{info.manufacturing_months} months — defects in materials/workmanship</div>
                      </div>
                      <span className={`shrink-0 px-3 py-1 rounded-full text-xs font-bold ${info.is_manufacturing_active ? "bg-green-500 text-white" : "bg-gray-300 text-gray-600"}`}>
                        {info.is_manufacturing_active ? "ACTIVE" : "EXPIRED"}
                      </span>
                    </div>
                    {info.manufacturing_expiry && (
                      <div className="mt-2 text-sm text-gray-500">
                        Expires: {new Date(info.manufacturing_expiry).toLocaleDateString("en-IN")}
                      </div>
                    )}
                  </div>

                  <div className={`p-3.5 sm:p-4 rounded-lg border-2 ${info.is_structural_active ? "border-blue-400 bg-blue-50 dark:bg-blue-900/20" : "border-gray-200 bg-gray-50 dark:bg-gray-800"}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">Structural Warranty</div>
                        <div className="text-sm text-gray-600 dark:text-gray-400 break-words">{info.structural_months} months — frame & structural integrity</div>
                      </div>
                      <span className={`shrink-0 px-3 py-1 rounded-full text-xs font-bold ${info.is_structural_active ? "bg-blue-500 text-white" : "bg-gray-300 text-gray-600"}`}>
                        {info.is_structural_active ? "ACTIVE" : "EXPIRED"}
                      </span>
                    </div>
                    {info.structural_expiry && (
                      <div className="mt-2 text-sm text-gray-500">
                        Expires: {new Date(info.structural_expiry).toLocaleDateString("en-IN")}
                      </div>
                    )}
                  </div>

                  {info.extended_months_max > 0 && selectedChoice?.sourceType === "SUBSCRIPTION" && (
                    <div className="p-3 bg-purple-50 dark:bg-purple-900/20 rounded-lg border border-purple-200">
                      <div className="text-sm font-medium text-purple-800 dark:text-purple-200">
                        Extended warranty available up to {info.extended_months_max} months
                      </div>
                      <a href={extendedHref} className="text-xs text-purple-600 underline mt-1 inline-block">
                        Enroll in Extended Warranty →
                      </a>
                    </div>
                  )}
                </div>
              </WorkspaceSection>
            )}

            <div className="flex flex-col gap-3 sm:flex-row">
              <a href={claimHref} className="flex-1 py-2.5 text-center bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 text-sm">
                Request Service / Warranty
              </a>
              <a href="/customer/warranty/service-history" className="flex-1 py-2.5 text-center border border-gray-300 rounded-lg text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-800">
                View Service History
              </a>
            </div>
          </>
        )}
      </div>
    </ERPPageShell>
  );
}
