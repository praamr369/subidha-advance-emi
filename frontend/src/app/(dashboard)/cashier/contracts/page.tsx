"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState, type FormEvent } from "react";
import { CheckCircle2, FilePlus2, UserPlus } from "lucide-react";

import ERPAuditNote from "@/components/erp/ERPAuditNote";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ActionButton from "@/components/ui/ActionButton";
import { money } from "@/lib/dashboard-summary";
import {
  createCashierContract,
  getCashierContractOptions,
  listCashierContracts,
  listCashierFinanceAccounts,
  listCashierProducts,
  searchCashierCustomers,
  type CashierBranchInfo,
  type CashierCatalogProduct,
  type CashierContractBatchOption,
  type CashierContractRecord,
  type CashierCounterInfo,
  type CashierCustomerRecord,
  type FinanceAccount,
} from "@/services/cashier";

type ContractPlan = "EMI" | "RENT" | "LEASE";

function CashierContractsContent() {
  const searchParams = useSearchParams();
  const initialProductIdParam = searchParams.get("product_id");

  const [loading, setLoading] = useState(true);
  const [branchInfo, setBranchInfo] = useState<CashierBranchInfo | null>(null);
  const [counterInfo, setCounterInfo] = useState<CashierCounterInfo | null>(null);
  const [batches, setBatches] = useState<CashierContractBatchOption[]>([]);
  const [products, setProducts] = useState<CashierCatalogProduct[]>([]);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [contracts, setContracts] = useState<CashierContractRecord[]>([]);

  const [planType, setPlanType] = useState<ContractPlan>("EMI");
  const [customerMode, setCustomerMode] = useState<"EXISTING" | "NEW">("EXISTING");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<CashierCustomerRecord[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<CashierCustomerRecord | null>(null);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [newCustomerCity, setNewCustomerCity] = useState("");

  const [selectedProductId, setSelectedProductId] = useState("");
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [sfemiNumber, setSfemiNumber] = useState("");
  const [tenureMonths, setTenureMonths] = useState("12");
  const [depositPercent, setDepositPercent] = useState("20");
  const [yieldPercent, setYieldPercent] = useState("5");
  const [initialDepositPayment, setInitialDepositPayment] = useState("");
  const [depositMethod, setDepositMethod] = useState<"CASH" | "UPI" | "BANK">("CASH");
  const [depositAccountId, setDepositAccountId] = useState("");
  const [depositReferenceNo, setDepositReferenceNo] = useState("");
  const [handoverNotes, setHandoverNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [createdContract, setCreatedContract] = useState<CashierContractRecord | null>(null);

  const eligibleProducts = useMemo(() => {
    return products.filter((p) => {
      if (planType === "EMI") return p.is_emi_enabled;
      if (planType === "RENT") return p.is_rent_enabled;
      return p.is_lease_enabled;
    });
  }, [products, planType]);

  const selectedBatch = useMemo(
    () => batches.find((b) => String(b.id) === selectedBatchId) ?? null,
    [batches, selectedBatchId]
  );

  const matchingDepositAccounts = useMemo(
    () =>
      financeAccounts.filter(
        (acc) => acc.kind === depositMethod && acc.collection_ready !== false
      ),
    [financeAccounts, depositMethod]
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const [opts, prodResp, faResp, listResp] = await Promise.all([
          getCashierContractOptions(),
          listCashierProducts({ page_size: 100 }),
          listCashierFinanceAccounts({ is_active: 1, page_size: 100 }),
          listCashierContracts(),
        ]);
        if (cancelled) return;
        setBranchInfo(opts.branch ?? null);
        setCounterInfo(opts.assigned_counter ?? null);
        setBatches(opts.batches ?? []);
        if ((opts.batches ?? []).length > 0) {
          setSelectedBatchId(String(opts.batches[0].id));
          setTenureMonths(String(opts.batches[0].duration_months));
        }
        setProducts(prodResp.results ?? []);
        setFinanceAccounts(faResp.results ?? []);
        setContracts(listResp.results ?? []);
        if (initialProductIdParam) {
          setSelectedProductId(initialProductIdParam);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to load contract desk."
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [initialProductIdParam]);

  useEffect(() => {
    if (eligibleProducts.length > 0) {
      const stillValid = eligibleProducts.some((p) => String(p.id) === selectedProductId);
      if (!stillValid) {
        setSelectedProductId(String(eligibleProducts[0].id));
      }
    } else {
      setSelectedProductId("");
    }
  }, [eligibleProducts, selectedProductId]);

  useEffect(() => {
    if (matchingDepositAccounts.length > 0) {
      setDepositAccountId(String(matchingDepositAccounts[0].id));
    } else {
      setDepositAccountId("");
    }
  }, [matchingDepositAccounts]);

  async function handleSearchCustomers(event?: FormEvent) {
    event?.preventDefault();
    const res = await searchCashierCustomers(customerQuery);
    setCustomerResults(res.results);
  }

  async function handleCreateContract(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setCreatedContract(null);

    if (customerMode === "EXISTING" && !selectedCustomer) {
      setErrorMessage("Select an existing customer or add a new customer.");
      return;
    }
    if (
      customerMode === "NEW" &&
      (!newCustomerName.trim() || !newCustomerPhone.trim())
    ) {
      setErrorMessage("New customer name and phone are required.");
      return;
    }
    if (!selectedProductId) {
      setErrorMessage("Select an eligible active product.");
      return;
    }
    if (planType === "EMI" && !selectedBatchId) {
      setErrorMessage("Select an open SFEMI batch.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await createCashierContract({
        plan_type: planType,
        customer_id: customerMode === "EXISTING" ? selectedCustomer?.id : null,
        new_customer_name: customerMode === "NEW" ? newCustomerName.trim() : undefined,
        new_customer_phone: customerMode === "NEW" ? newCustomerPhone.trim() : undefined,
        new_customer_city: customerMode === "NEW" ? newCustomerCity.trim() : undefined,
        product_id: Number(selectedProductId),
        batch_id: planType === "EMI" ? Number(selectedBatchId) : null,
        lucky_number: planType === "EMI" && sfemiNumber ? Number(sfemiNumber) : null,
        tenure_months:
          planType === "EMI"
            ? selectedBatch?.duration_months || Number(tenureMonths || 12)
            : Number(tenureMonths || 12),
        security_deposit_percent:
          planType !== "EMI" ? Number(depositPercent || 20) : undefined,
        monthly_yield_percent:
          planType !== "EMI" ? Number(yieldPercent || 5) : undefined,
        initial_deposit_payment:
          planType !== "EMI" && initialDepositPayment
            ? Number(initialDepositPayment)
            : null,
        deposit_payment_method: depositMethod,
        deposit_finance_account_id: depositAccountId ? Number(depositAccountId) : null,
        deposit_reference_no: depositReferenceNo.trim(),
        handover_notes: handoverNotes.trim(),
      });
      setCreatedContract(res.contract);
      setSfemiNumber("");
      setInitialDepositPayment("");
      setDepositReferenceNo("");
      setHandoverNotes("");
      const [refreshedOpts, refreshedList] = await Promise.all([
        getCashierContractOptions(),
        listCashierContracts(),
      ]);
      setBatches(refreshedOpts.batches ?? []);
      setContracts(refreshedList.results ?? []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not create contract."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="Branch Contract Desk"
      title={branchInfo ? `Contracts · ${branchInfo.code}` : "Cashier Contract Desk"}
      subtitle="Create SFEMI Advance EMI, Rent, and Lease contracts strictly inside your assigned branch. Critical waivers, draws, reversals, and product costs stay admin-only."
      helperNote={
        counterInfo
          ? `Counter ${counterInfo.code} (${counterInfo.name}) active. Any upfront cash deposit uses counter cash; digital deposits support unified Bank/UPI.`
          : "Contracts created here belong to your assigned branch."
      }
      helperTone="info"
      breadcrumbs={[
        { label: "Cashier", href: "/cashier" },
        { label: "Create Contract" },
      ]}
      actions={[
        { href: "/cashier/products", label: "All Products", variant: "secondary" },
        { href: "/cashier/collect", label: "Collect EMI", variant: "ghost" },
      ]}
      statusBadge={{
        label: branchInfo ? `${branchInfo.code} Scoped` : "Branch Desk",
        tone: "info",
      }}
    >
      {loading ? (
        <ERPLoadingState label="Loading contract desk..." />
      ) : (
        <div className="space-y-6">
          {createdContract ? (
            <div className="rounded-[1.4rem] border border-emerald-200 bg-emerald-50 p-4 text-emerald-950">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                <div>
                  <p className="text-sm font-bold">
                    {createdContract.plan_type} Contract {createdContract.subscription_number} created
                  </p>
                  <p className="text-xs text-emerald-800">
                    {createdContract.customer_name} · {createdContract.product_name} · Monthly{" "}
                    {money(createdContract.monthly_amount)}
                    {createdContract.lucky_number ? ` · SFEMI ID #${createdContract.lucky_number}` : ""}
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {errorMessage ? (
            <ERPAuditNote title="Contract validation" tone="warning">
              {errorMessage}
            </ERPAuditNote>
          ) : null}

          <ERPSectionShell
            title="New Customer Contract"
            description="Enroll a customer into SFEMI Advance EMI, Rent, or Lease."
          >
            <div className="mb-4 flex flex-wrap gap-2">
              {(["EMI", "RENT", "LEASE"] as const).map((plan) => (
                <button
                  key={plan}
                  type="button"
                  onClick={() => setPlanType(plan)}
                  className={`h-10 rounded-xl border px-4 text-xs font-semibold transition ${
                    planType === plan
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  {plan === "EMI" ? "SFEMI Advance EMI" : plan === "RENT" ? "Furniture Rent" : "Furniture Lease"}
                </button>
              ))}
            </div>

            <form onSubmit={handleCreateContract} className="space-y-5">
              {/* Customer */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="mb-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setCustomerMode("EXISTING")}
                    className={`h-9 rounded-lg border px-3 text-xs font-semibold ${
                      customerMode === "EXISTING"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700"
                    }`}
                  >
                    Search Existing Customer
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomerMode("NEW")}
                    className={`inline-flex h-9 items-center gap-1 rounded-lg border px-3 text-xs font-semibold ${
                      customerMode === "NEW"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700"
                    }`}
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Quick Enroll Customer
                  </button>
                </div>

                {customerMode === "EXISTING" ? (
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input
                        value={customerQuery}
                        onChange={(e) => setCustomerQuery(e.target.value)}
                        placeholder="Search by phone or name..."
                        className="h-10 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                      />
                      <ActionButton
                        type="button"
                        variant="secondary"
                        onClick={() => void handleSearchCustomers()}
                      >
                        Find
                      </ActionButton>
                    </div>
                    {selectedCustomer ? (
                      <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
                        <span>
                          {selectedCustomer.name} · {selectedCustomer.phone}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedCustomer(null)}
                          className="underline"
                        >
                          Clear
                        </button>
                      </div>
                    ) : null}
                    {customerResults.length > 0 && !selectedCustomer ? (
                      <div className="max-h-36 divide-y divide-slate-100 overflow-auto rounded-xl border border-slate-200 bg-white">
                        {customerResults.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => setSelectedCustomer(c)}
                            className="flex w-full justify-between px-3 py-2 text-left text-xs hover:bg-slate-50"
                          >
                            <span className="font-semibold">{c.name}</span>
                            <span className="text-slate-500">{c.phone}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <input
                      value={newCustomerName}
                      onChange={(e) => setNewCustomerName(e.target.value)}
                      placeholder="Full Name *"
                      className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                    />
                    <input
                      value={newCustomerPhone}
                      onChange={(e) => setNewCustomerPhone(e.target.value)}
                      placeholder="Mobile Phone *"
                      className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                    />
                    <input
                      value={newCustomerCity}
                      onChange={(e) => setNewCustomerCity(e.target.value)}
                      placeholder="City"
                      className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                    />
                  </div>
                )}
              </div>

              {/* Plan details */}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  Product ({eligibleProducts.length} eligible)
                  <select
                    value={selectedProductId}
                    onChange={(e) => setSelectedProductId(e.target.value)}
                    className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    {eligibleProducts.length === 0 ? (
                      <option value="">No active {planType} products available</option>
                    ) : (
                      eligibleProducts.map((p) => (
                        <option key={p.id} value={String(p.id)}>
                          {p.name} · Selling {money(p.sale_price || p.base_price)}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                {planType === "EMI" ? (
                  <>
                    <label className="grid gap-1 text-xs font-medium text-slate-700">
                      Open SFEMI Batch
                      <select
                        value={selectedBatchId}
                        onChange={(e) => {
                          setSelectedBatchId(e.target.value);
                          setSfemiNumber("");
                        }}
                        className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                      >
                        {batches.length === 0 ? (
                          <option value="">No open SFEMI batches</option>
                        ) : (
                          batches.map((b) => (
                            <option key={b.id} value={String(b.id)}>
                              {b.batch_code} · {b.duration_months}m · {b.available_slots} slots open
                            </option>
                          ))
                        )}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-slate-700">
                      SFEMI ID Slot (optional, auto-assigns next available)
                      <select
                        value={sfemiNumber}
                        onChange={(e) => setSfemiNumber(e.target.value)}
                        className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                      >
                        <option value="">Auto-pick next available SFEMI ID</option>
                        {(selectedBatch?.available_sfemi_numbers ?? []).map((num) => (
                          <option key={num} value={String(num)}>
                            SFEMI #{num}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                ) : (
                  <>
                    <label className="grid gap-1 text-xs font-medium text-slate-700">
                      Tenure (months)
                      <input
                        type="number"
                        min={1}
                        value={tenureMonths}
                        onChange={(e) => setTenureMonths(e.target.value)}
                        className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                      />
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-slate-700">
                      Security Deposit (%)
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={depositPercent}
                        onChange={(e) => setDepositPercent(e.target.value)}
                        className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                      />
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-slate-700">
                      Monthly Yield (%)
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={yieldPercent}
                        onChange={(e) => setYieldPercent(e.target.value)}
                        className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                      />
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-slate-700">
                      Upfront Deposit Collected (optional, ₹)
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={initialDepositPayment}
                        onChange={(e) => setInitialDepositPayment(e.target.value)}
                        placeholder="0.00"
                        className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                      />
                    </label>
                    {Number(initialDepositPayment || 0) > 0 ? (
                      <>
                        <label className="grid gap-1 text-xs font-medium text-slate-700">
                          Deposit Payment Method
                          <select
                            value={depositMethod}
                            onChange={(e) =>
                              setDepositMethod(e.target.value as "CASH" | "UPI" | "BANK")
                            }
                            className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                          >
                            <option value="CASH">Counter Cash</option>
                            <option value="UPI">Unified UPI</option>
                            <option value="BANK">Unified Bank</option>
                          </select>
                        </label>
                        <label className="grid gap-1 text-xs font-medium text-slate-700">
                          Deposit Account
                          <select
                            value={depositAccountId}
                            onChange={(e) => setDepositAccountId(e.target.value)}
                            className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                          >
                            {matchingDepositAccounts.map((a) => (
                              <option key={a.id} value={String(a.id)}>
                                {a.name} ({a.kind})
                              </option>
                            ))}
                          </select>
                        </label>
                        {depositMethod !== "CASH" ? (
                          <label className="grid gap-1 text-xs font-medium text-slate-700 sm:col-span-2">
                            Deposit UTR / Transaction Reference *
                            <input
                              value={depositReferenceNo}
                              onChange={(e) => setDepositReferenceNo(e.target.value)}
                              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                            />
                          </label>
                        ) : null}
                      </>
                    ) : null}
                  </>
                )}
              </div>

              <ActionButton
                type="submit"
                variant="primary"
                size="lg"
                disabled={submitting}
                leftIcon={<FilePlus2 className="h-4 w-4" />}
              >
                {submitting ? "Creating Contract..." : `Create ${planType} Contract`}
              </ActionButton>
            </form>
          </ERPSectionShell>

          <ERPSectionShell
            title="Recent Branch Contracts"
            description="Contracts created for your assigned branch."
          >
            {contracts.length === 0 ? (
              <ERPEmptyState
                title="No branch contracts found"
                description="Contracts enrolled at this branch will appear here."
              />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {contracts.slice(0, 12).map((c) => (
                  <div
                    key={c.id}
                    className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-950">
                          {c.subscription_number}
                        </p>
                        <p className="text-xs text-slate-500">
                          {c.customer_name} · {c.customer_phone}
                        </p>
                      </div>
                      <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                        {c.plan_type}
                      </span>
                    </div>
                    <p className="mt-2 truncate text-xs font-medium text-slate-800">
                      {c.product_name}
                      {c.lucky_number ? ` · SFEMI #${c.lucky_number}` : ""}
                    </p>
                    <div className="mt-2 flex justify-between text-xs text-slate-600">
                      <span>Monthly: {money(c.monthly_amount)}</span>
                      <span>{c.tenure_months}m · {c.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </ERPSectionShell>
        </div>
      )}
    </ERPPageShell>
  );
}

export default function CashierContractsPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-slate-500">Loading contract desk...</div>}>
      <CashierContractsContent />
    </Suspense>
  );
}
