"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { WorkspaceSection } from "@/components/ui/workspace";
import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";

type ContractLineItem = {
  id?: number;
  product?: number;
  product_id?: number;
  product_name?: string;
};

type Subscription = {
  id: number;
  product_name: string;
  subscription_number: string;
  product_id: number;
  contract_items?: ContractLineItem[];
};

type ProductChoice = {
  key: string;
  subscriptionId: number;
  productId: number;
  label: string;
};

type ExtendedPlan = {
  plan_duration_months?: number;
  plan_cost?: string;
  plan_cost_percentage?: string;
  months?: number;
  cost_percentage?: number;
  estimated_cost?: number;
};

export default function ExtendedWarrantyPage() {
  const searchParams = useSearchParams();
  const qSubId = (searchParams.get("subscription") || "").trim();
  const qProductId = (searchParams.get("product_id") || "").trim();

  const [subs, setSubs] = useState<Subscription[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [plans, setPlans] = useState<ExtendedPlan[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch(`${apiPaths.customer.subscriptions}?page_size=50`)
      .then((d) => setSubs(Array.isArray(d) ? d as Subscription[] : ((d as { results?: Subscription[] })?.results ?? [])))
      .catch(() => {});
  }, []);

  const choices = useMemo<ProductChoice[]>(() => {
    const out: ProductChoice[] = [];
    for (const s of subs) {
      const items = Array.isArray(s.contract_items) ? s.contract_items : [];
      if (items.length > 0) {
        items.forEach((it, idx) => {
          const pid = Number(it.product_id ?? it.product);
          if (!pid) return;
          const cleanName = (it.product_name || s.product_name || `Item ${idx + 1}`)
            .replace(/\s*\([^)]+:[^)]+\)\s*$/i, "")
            .trim();
          out.push({
            key: `sub-${s.id}-${pid}-${idx}`,
            subscriptionId: s.id,
            productId: pid,
            label: `${s.subscription_number} — ${cleanName}${items.length > 1 ? ` (Item ${idx + 1}/${items.length})` : ""}`,
          });
        });
      } else if (s.product_id) {
        out.push({
          key: `sub-${s.id}-${s.product_id}`,
          subscriptionId: s.id,
          productId: s.product_id,
          label: `${s.subscription_number} — ${s.product_name}`,
        });
      }
    }
    return out;
  }, [subs]);

  useEffect(() => {
    if (selectedKey || choices.length === 0 || !qSubId) return;
    const match = choices.find((c) => {
      if (String(c.subscriptionId) !== qSubId) return false;
      return qProductId ? String(c.productId) === qProductId : true;
    });
    if (match) setSelectedKey(match.key);
  }, [choices, qSubId, qProductId, selectedKey]);

  const selectedChoice = choices.find((c) => c.key === selectedKey) || null;

  useEffect(() => {
    if (!selectedChoice) { setPlans([]); return; }
    apiFetch(`${apiPaths.warranty.extendedPlans(selectedChoice.productId)}?subscription_id=${selectedChoice.subscriptionId}`)
      .then((d) => setPlans(Array.isArray(d) ? d as ExtendedPlan[] : ((d as { plans?: ExtendedPlan[] })?.plans ?? [])))
      .catch(() => setPlans([]));
  }, [selectedChoice]);

  const handleEnroll = async () => {
    if (!selectedChoice || selectedPlan === null) {
      setError("Select a product and a plan.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch(apiPaths.warranty.enrolExtended, {
        method: "POST",
        body: JSON.stringify({
          subscription_id: selectedChoice.subscriptionId,
          product_id: selectedChoice.productId,
          plan_duration_months: selectedPlan,
        }),
      });
      setSuccess(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Enrollment failed.");
    } finally {
      setSubmitting(false);
    }
  };

  if (success) {
    return (
      <ERPPageShell title="Extended Warranty Enrollment" subtitle="Enrollment confirmed">
        <div className="max-w-md mx-auto text-center py-12">
          <div className="text-5xl mb-4">✅</div>
          <h2 className="text-xl font-bold mb-2">Enrolled Successfully!</h2>
          <p className="text-gray-600 dark:text-gray-400 text-sm">Your extended warranty is now active. You&apos;ll receive a confirmation.</p>
          <div className="flex gap-3 mt-6 justify-center">
            <a href="/customer/warranty/check" className="px-4 py-2 border rounded-lg text-sm">Check Coverage</a>
          <a href="/customer" className="px-4 py-2 bg-orange-600 text-white rounded-lg text-sm">Back to Dashboard</a>
          </div>
        </div>
      </ERPPageShell>
    );
  }

  return (
    <ERPPageShell
      title="Extended Warranty"
      subtitle="Extend protection beyond the standard warranty period"
      breadcrumbs={[
        { label: "Home", href: "/customer" },
        { label: "Warranty", href: "/customer/warranty/check" },
        { label: "Extended Warranty" },
      ]}
    >
      <div className="max-w-2xl mx-auto space-y-6">
        <WorkspaceSection title="Extended Warranty Plans">
          <div>
            <label htmlFor="f-select-product" className="block text-sm font-medium mb-1">Select Product</label>
            <select id="f-select-product"
              className="w-full min-h-[44px] border rounded-lg px-3 py-2 bg-white dark:bg-gray-800 dark:border-gray-600 mb-4 text-sm"
              value={selectedKey}
              onChange={(e) => { setSelectedKey(e.target.value); setSelectedPlan(null); }}
            >
              <option value="">Choose a product from your contracts...</option>
              {choices.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>

            {plans.length > 0 && (
              <div className="space-y-3">
                <label className="block text-sm font-medium">Choose a Plan</label>
                {plans.map((plan) => {
                  const months = plan.plan_duration_months ?? plan.months ?? 0;
                  const pct = plan.plan_cost_percentage ?? plan.cost_percentage ?? 0;
                  const cost = Number(plan.plan_cost ?? plan.estimated_cost ?? 0);
                  return (
                    <label key={months} className={`flex items-center justify-between p-4 border-2 rounded-lg cursor-pointer transition-colors ${
                      selectedPlan === months ? "border-orange-500 bg-orange-50 dark:bg-orange-900/20" : "border-gray-200 hover:border-gray-300"
                    }`}>
                      <div className="flex items-center gap-3">
                        <input
                          type="radio"
                          name="plan"
                          checked={selectedPlan === months}
                          onChange={() => setSelectedPlan(months)}
                        />
                        <div>
                          <div className="font-semibold">{months}-Month Extension</div>
                          <div className="text-xs text-gray-500">{pct}% of product value</div>
                        </div>
                      </div>
                      {cost > 0 && (
                        <div className="font-bold text-orange-700">₹{cost.toLocaleString("en-IN")}</div>
                      )}
                    </label>
                  );
                })}
              </div>
            )}

            {selectedChoice && plans.length === 0 && !error ? (
              <div className="mt-2 rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
                No extended warranty plans are available for this product (or it is already enrolled).
              </div>
            ) : null}

            {error && <div className="mt-3 text-red-600 text-sm">{error}</div>}

            {selectedChoice && plans.length > 0 && (
              <button
                onClick={handleEnroll}
                disabled={submitting || selectedPlan === null}
                className="mt-4 w-full min-h-[44px] py-2 px-4 bg-orange-600 text-white rounded-lg font-semibold hover:bg-orange-700 disabled:opacity-50"
              >
                {submitting ? "Processing..." : "Enroll in Extended Warranty"}
              </button>
            )}
          </div>
        </WorkspaceSection>

        <WorkspaceSection title="What's Included">
          <ul className="text-sm space-y-1 list-disc list-inside text-blue-800 dark:text-blue-200">
            <li>All manufacturing and structural defect coverage</li>
            <li>Priority technician scheduling</li>
            <li>Same coverage terms as standard warranty</li>
            <li>Transferable if product ownership changes</li>
          </ul>
        </WorkspaceSection>
      </div>
    </ERPPageShell>
  );
}
