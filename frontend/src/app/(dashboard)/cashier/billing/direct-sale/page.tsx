"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  UserPlus,
} from "lucide-react";

import ERPAuditNote from "@/components/erp/ERPAuditNote";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ActionButton from "@/components/ui/ActionButton";
import { money } from "@/lib/dashboard-summary";
import {
  createCashierDirectSale,
  getCashierDashboard,
  listCashierDirectSales,
  listCashierFinanceAccounts,
  listCashierProducts,
  searchCashierCustomers,
  type CashierBranchInfo,
  type CashierCatalogProduct,
  type CashierCounterInfo,
  type CashierCustomerRecord,
  type CashierDirectSaleRecord,
  type FinanceAccount,
} from "@/services/cashier";
import {
  previewCashierDirectSaleBilling,
  type DirectSalePreviewResponse,
} from "@/services/direct-sale-workspace";

type CartLine = {
  product: CashierCatalogProduct;
  quantity: number;
  discount_amount: number;
};

type PaymentMethodOption = "CASH" | "UPI" | "BANK";

function CashierDirectSaleBillingContent() {
  const searchParams = useSearchParams();
  const initialProductIdParam = searchParams.get("product_id");

  const [branchInfo, setBranchInfo] = useState<CashierBranchInfo | null>(null);
  const [counterInfo, setCounterInfo] = useState<CashierCounterInfo | null>(null);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [recentSales, setRecentSales] = useState<CashierDirectSaleRecord[]>([]);

  const [productQuery, setProductQuery] = useState("");
  const [productRows, setProductRows] = useState<CashierCatalogProduct[]>([]);
  const [searchingProducts, setSearchingProducts] = useState(false);

  const [customerMode, setCustomerMode] = useState<"EXISTING" | "NEW">("EXISTING");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<CashierCustomerRecord[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<CashierCustomerRecord | null>(null);
  const [searchingCustomers, setSearchingCustomers] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState("");
  const [newCustomerPhone, setNewCustomerPhone] = useState("");
  const [newCustomerCity, setNewCustomerCity] = useState("");

  const [cart, setCart] = useState<CartLine[]>([]);
  const [taxMode, setTaxMode] = useState<"NON_GST" | "GST">("NON_GST");
  const [deliveryRequired, setDeliveryRequired] = useState(false);
  const [collectNow, setCollectNow] = useState(true);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodOption>("CASH");
  const [selectedFinanceAccountId, setSelectedFinanceAccountId] = useState("");
  const [paidAmount, setPaidAmount] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [notes, setNotes] = useState("");

  const [preview, setPreview] = useState<DirectSalePreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [createdSale, setCreatedSale] = useState<CashierDirectSaleRecord | null>(null);

  const matchingAccounts = useMemo(
    () =>
      financeAccounts.filter(
        (acc) => acc.kind === paymentMethod && acc.collection_ready !== false
      ),
    [financeAccounts, paymentMethod]
  );

  const cartComputedTotal = useMemo(() => {
    return cart.reduce((acc, item) => {
      const unit = Number(item.product.sale_price || item.product.base_price || 0);
      const lineSub = Math.max(0, unit * item.quantity - item.discount_amount);
      return acc + lineSub;
    }, 0);
  }, [cart]);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      try {
        const [dash, faResp, prodResp, salesResp] = await Promise.all([
          getCashierDashboard(),
          listCashierFinanceAccounts({ is_active: 1, page_size: 100 }),
          listCashierProducts({ page_size: 25 }),
          listCashierDirectSales(),
        ]);
        if (cancelled) return;
        setBranchInfo(dash.branch ?? null);
        setCounterInfo(dash.assigned_counter ?? null);
        setFinanceAccounts(faResp.results ?? []);
        setProductRows(prodResp.results ?? []);
        setRecentSales(salesResp.results ?? []);

        if (initialProductIdParam) {
          const targetId = Number(initialProductIdParam);
          const found = (prodResp.results ?? []).find((p) => p.id === targetId);
          if (found) {
            setCart([{ product: found, quantity: 1, discount_amount: 0 }]);
          }
        }
      } catch {
        // Handled per interaction if bootstrap partially fails
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [initialProductIdParam]);

  useEffect(() => {
    if (matchingAccounts.length > 0) {
      const exists = matchingAccounts.some((a) => String(a.id) === selectedFinanceAccountId);
      if (!exists) {
        setSelectedFinanceAccountId(String(matchingAccounts[0].id));
      }
    } else {
      setSelectedFinanceAccountId("");
    }
  }, [matchingAccounts, selectedFinanceAccountId]);

  useEffect(() => {
    if (!collectNow) {
      setPaidAmount("0");
    } else if (preview?.grand_total) {
      setPaidAmount(preview.grand_total);
    } else if (cart.length > 0 && !paidAmount) {
      setPaidAmount(cartComputedTotal.toFixed(2));
    }
  }, [collectNow, preview?.grand_total, cart.length, cartComputedTotal, paidAmount]);

  async function handleSearchProducts(event?: FormEvent) {
    event?.preventDefault();
    setSearchingProducts(true);
    try {
      const payload = await listCashierProducts({ q: productQuery, page_size: 30 });
      setProductRows(payload.results);
    } finally {
      setSearchingProducts(false);
    }
  }

  async function handleSearchCustomers(event?: FormEvent) {
    event?.preventDefault();
    setSearchingCustomers(true);
    try {
      const payload = await searchCashierCustomers(customerQuery);
      setCustomerResults(payload.results);
    } finally {
      setSearchingCustomers(false);
    }
  }

  function addToCart(product: CashierCatalogProduct) {
    setCreatedSale(null);
    setErrorMessage(null);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [...prev, { product, quantity: 1, discount_amount: 0 }];
    });
  }

  function updateCartItem(index: number, patch: Partial<CartLine>) {
    setCart((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row))
    );
  }

  function removeCartItem(index: number) {
    setCart((prev) => prev.filter((_, i) => i !== index));
  }

  async function handlePreviewSale() {
    if (cart.length === 0) return;
    setPreviewLoading(true);
    setErrorMessage(null);
    try {
      const payload = await previewCashierDirectSaleBilling({
        lines: cart.map((item) => ({
          product_id: item.product.id,
          quantity: item.quantity,
          unit_price: Number(item.product.sale_price || item.product.base_price || 0),
          discount_amount: item.discount_amount || 0,
        })),
        paid_amount: collectNow ? Number(paidAmount || cartComputedTotal) : 0,
      });
      setPreview(payload);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to preview bill.");
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleSubmitSale(event: FormEvent) {
    event.preventDefault();
    setErrorMessage(null);
    setCreatedSale(null);

    if (cart.length === 0) {
      setErrorMessage("Add at least one item to create a POS bill.");
      return;
    }
    if (customerMode === "EXISTING" && !selectedCustomer) {
      setErrorMessage("Select an existing customer or switch to Walk-in / New Customer.");
      return;
    }
    if (
      customerMode === "NEW" &&
      (!newCustomerName.trim() || !newCustomerPhone.trim())
    ) {
      setErrorMessage("New customer name and phone number are required.");
      return;
    }

    const numericPaid = collectNow
      ? Number(paidAmount || preview?.grand_total || cartComputedTotal)
      : 0;
    if (numericPaid > 0 && !selectedFinanceAccountId) {
      setErrorMessage(
        paymentMethod === "CASH"
          ? "No counter cash account is linked to your desk."
          : "Select a unified Bank or UPI account."
      );
      return;
    }
    if (numericPaid > 0 && paymentMethod !== "CASH" && !paymentReference.trim()) {
      setErrorMessage("UTR / transaction reference is required for Bank or UPI collections.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await createCashierDirectSale({
        customer_id: customerMode === "EXISTING" ? selectedCustomer?.id : null,
        new_customer_name: customerMode === "NEW" ? newCustomerName.trim() : undefined,
        new_customer_phone: customerMode === "NEW" ? newCustomerPhone.trim() : undefined,
        new_customer_city: customerMode === "NEW" ? newCustomerCity.trim() : undefined,
        tax_mode: taxMode,
        delivery_required: deliveryRequired,
        paid_amount: numericPaid,
        payment_method: paymentMethod,
        finance_account_id: selectedFinanceAccountId
          ? Number(selectedFinanceAccountId)
          : null,
        payment_reference: paymentReference.trim(),
        notes: notes.trim(),
        auto_finalize: true,
        lines: cart.map((item) => ({
          product_id: item.product.id,
          quantity: item.quantity,
          discount_amount: item.discount_amount || 0,
        })),
      });

      setCreatedSale(response.direct_sale);
      setCart([]);
      setPreview(null);
      setPaymentReference("");
      setNotes("");
      const updatedSales = await listCashierDirectSales();
      setRecentSales(updatedSales.results ?? []);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not complete POS sale.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="Cashier POS"
      title={branchInfo ? `Sell Item (POS) · ${branchInfo.code}` : "Sell Item (POS)"}
      subtitle="Create branch direct-sale bills for walk-in or registered customers using counter Cash or unified Bank / UPI settlement."
      helperNote={
        counterInfo
          ? `Counter Cash uses drawer ${counterInfo.code} (${counterInfo.name}). Bank & UPI use unified central accounts. Product cost remains hidden.`
          : "Digital Bank & UPI settlement is available; Cash drawer collection requires a branch Cash Counter assignment."
      }
      helperTone="info"
      breadcrumbs={[
        { label: "Cashier", href: "/cashier" },
        { label: "Sell Item (POS)" },
      ]}
      actions={[
        { href: "/cashier/products", label: "All Products", variant: "secondary" },
        { href: "/cashier/contracts", label: "Create Contract", variant: "secondary" },
        {
          href: "/cashier/collect?workflow=direct-sale",
          label: "Collect Receivable",
          variant: "ghost",
        },
      ]}
      statusBadge={{
        label: counterInfo ? `${counterInfo.code} Ready` : "Digital Only",
        tone: counterInfo ? "info" : "warning",
      }}
    >
      <div className="space-y-6">
        {createdSale ? (
          <div className="rounded-[1.4rem] border border-emerald-200 bg-emerald-50 p-4 text-emerald-950">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                <div>
                  <p className="text-sm font-bold">
                    Bill {createdSale.sale_no} finalized ({createdSale.billing_invoice_no || "Invoice Posted"})
                  </p>
                  <p className="text-xs text-emerald-800">
                    Customer: {createdSale.customer_name} · Total {money(createdSale.grand_total)} · Received{" "}
                    {money(createdSale.received_total)} · Balance {money(createdSale.balance_total)}
                  </p>
                </div>
              </div>
              {Number(createdSale.balance_total) > 0 ? (
                <Link
                  href={`/cashier/collect?workflow=direct-sale&direct_sale=${createdSale.id}`}
                  className="inline-flex h-9 items-center rounded-xl bg-emerald-700 px-3 text-xs font-semibold text-white"
                >
                  Collect Remaining
                </Link>
              ) : null}
            </div>
          </div>
        ) : null}

        {errorMessage ? (
          <ERPAuditNote title="POS validation" tone="warning">
            {errorMessage}
          </ERPAuditNote>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
          {/* Left: Product search & customer selector */}
          <div className="space-y-6">
            <ERPSectionShell
              title="1. Select Customer"
              description="Search an existing customer or enter walk-in buyer details."
            >
              <div className="mb-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => setCustomerMode("EXISTING")}
                  className={`h-10 flex-1 rounded-xl border px-3 text-xs font-semibold transition ${
                    customerMode === "EXISTING"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  Existing Customer
                </button>
                <button
                  type="button"
                  onClick={() => setCustomerMode("NEW")}
                  className={`inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
                    customerMode === "NEW"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-700"
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Walk-in / New
                </button>
              </div>

              {customerMode === "EXISTING" ? (
                <div className="space-y-3">
                  <form onSubmit={handleSearchCustomers} className="flex gap-2">
                    <input
                      type="search"
                      value={customerQuery}
                      onChange={(e) => setCustomerQuery(e.target.value)}
                      placeholder="Search name, phone, or customer code..."
                      className="h-11 flex-1 rounded-xl border border-slate-200 bg-white px-3.5 text-sm outline-none"
                    />
                    <ActionButton type="submit" variant="secondary" disabled={searchingCustomers}>
                      {searchingCustomers ? "..." : "Find"}
                    </ActionButton>
                  </form>
                  {selectedCustomer ? (
                    <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm">
                      <div>
                        <p className="font-semibold text-emerald-950">{selectedCustomer.name}</p>
                        <p className="text-xs text-emerald-800">
                          {selectedCustomer.phone} {selectedCustomer.city ? `· ${selectedCustomer.city}` : ""}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedCustomer(null)}
                        className="text-xs font-semibold text-emerald-800 underline"
                      >
                        Change
                      </button>
                    </div>
                  ) : null}
                  {customerResults.length > 0 && !selectedCustomer ? (
                    <div className="max-h-44 divide-y divide-slate-100 overflow-auto rounded-xl border border-slate-200 bg-white">
                      {customerResults.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setSelectedCustomer(c)}
                          className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-sm hover:bg-slate-50"
                        >
                          <span className="font-medium text-slate-900">{c.name}</span>
                          <span className="text-xs text-slate-500">{c.phone}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    value={newCustomerName}
                    onChange={(e) => setNewCustomerName(e.target.value)}
                    placeholder="Customer Full Name *"
                    className="h-11 rounded-xl border border-slate-200 bg-white px-3.5 text-sm outline-none"
                  />
                  <input
                    value={newCustomerPhone}
                    onChange={(e) => setNewCustomerPhone(e.target.value)}
                    placeholder="Mobile Phone *"
                    className="h-11 rounded-xl border border-slate-200 bg-white px-3.5 text-sm outline-none"
                  />
                  <input
                    value={newCustomerCity}
                    onChange={(e) => setNewCustomerCity(e.target.value)}
                    placeholder="City / Area (optional)"
                    className="h-11 rounded-xl border border-slate-200 bg-white px-3.5 text-sm outline-none sm:col-span-2"
                  />
                </div>
              )}
            </ERPSectionShell>

            <ERPSectionShell
              title="2. Add Products to Bill"
              description="Customer selling prices & stock only. Internal purchase cost is not shown."
            >
              <form onSubmit={handleSearchProducts} className="mb-3 flex gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
                  <input
                    type="search"
                    value={productQuery}
                    onChange={(e) => setProductQuery(e.target.value)}
                    placeholder="Search item name, SKU, code..."
                    className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none"
                  />
                </div>
                <ActionButton type="submit" variant="secondary" disabled={searchingProducts}>
                  {searchingProducts ? "..." : "Search"}
                </ActionButton>
              </form>

              {productRows.length > 0 ? (
                <div className="max-h-80 divide-y divide-slate-100 overflow-auto rounded-xl border border-slate-200 bg-white">
                  {productRows.map((row) => (
                    <div
                      key={row.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-950">
                          {row.name}
                        </p>
                        <p className="text-xs text-slate-500">
                          {money(row.sale_price || row.base_price)} ·{" "}
                          {row.inventory_status?.branch_on_hand !== null &&
                          row.inventory_status?.branch_on_hand !== undefined
                            ? `Branch stock ${row.inventory_status.branch_on_hand}`
                            : `Stock ${row.inventory_status?.available ?? "0"}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => addToCart(row)}
                        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <ERPEmptyState
                  title="No products matched"
                  description="Search by product name or SKU to add items."
                />
              )}
            </ERPSectionShell>
          </div>

          {/* Right: Cart & Payment Checkout */}
          <form onSubmit={handleSubmitSale} className="space-y-6">
            <ERPSectionShell
              title="3. POS Cart & Settlement"
              description="Review quantities, compute bill preview, and settle via Counter Cash or Unified Bank/UPI."
            >
              {cart.length === 0 ? (
                <ERPEmptyState
                  title="Cart is empty"
                  description="Tap Add on products to build a direct-sale invoice."
                />
              ) : (
                <div className="space-y-3">
                  {cart.map((line, idx) => {
                    const price = Number(
                      line.product.sale_price || line.product.base_price || 0
                    );
                    const total = Math.max(0, price * line.quantity - line.discount_amount);
                    return (
                      <div
                        key={line.product.id}
                        className="rounded-xl border border-slate-200 bg-white p-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-slate-950">
                              {line.product.name}
                            </p>
                            <p className="text-xs text-slate-500">
                              Price {money(price)} {line.product.gst_rate ? `· GST ${line.product.gst_rate}%` : ""}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeCartItem(idx)}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        <div className="mt-2.5 grid grid-cols-3 gap-2">
                          <label className="text-xs text-slate-600">
                            Qty
                            <input
                              type="number"
                              min={1}
                              step="1"
                              value={line.quantity}
                              onChange={(e) =>
                                updateCartItem(idx, {
                                  quantity: Math.max(1, Number(e.target.value || 1)),
                                })
                              }
                              className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2 text-sm font-semibold"
                            />
                          </label>
                          <label className="text-xs text-slate-600">
                            Discount (₹)
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={line.discount_amount}
                              onChange={(e) =>
                                updateCartItem(idx, {
                                  discount_amount: Math.max(0, Number(e.target.value || 0)),
                                })
                              }
                              className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2 text-sm"
                            />
                          </label>
                          <div className="text-right">
                            <span className="text-xs text-slate-500">Line Total</span>
                            <p className="mt-1.5 text-sm font-bold text-slate-950">
                              {money(total)}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5">
                    <div>
                      <p className="text-xs text-slate-500">Estimated Total</p>
                      <p className="text-lg font-bold text-slate-950">
                        {preview ? money(preview.grand_total) : money(cartComputedTotal)}
                      </p>
                    </div>
                    <ActionButton
                      type="button"
                      variant="outline"
                      onClick={handlePreviewSale}
                      disabled={previewLoading}
                    >
                      {previewLoading ? "Checking..." : "Preview Stock & Total"}
                    </ActionButton>
                  </div>
                </div>
              )}

              {preview?.stock_warnings?.length ? (
                <ERPAuditNote title="Stock notice" tone="warning">
                  {preview.stock_warnings.map((w) => w.message).join(" ")}
                </ERPAuditNote>
              ) : null}

              <div className="mt-4 space-y-3 border-t border-slate-200 pt-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-xs font-medium text-slate-700">
                    Tax Mode
                    <select
                      value={taxMode}
                      onChange={(e) => setTaxMode(e.target.value as "NON_GST" | "GST")}
                      className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                    >
                      <option value="NON_GST">Non-GST</option>
                      <option value="GST">GST Invoice</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 pt-4 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={deliveryRequired}
                      onChange={(e) => setDeliveryRequired(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                    Schedule Van / Delivery dispatch
                  </label>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <label className="flex items-center justify-between text-sm font-semibold text-slate-900">
                    <span>Collect Payment Now</span>
                    <input
                      type="checkbox"
                      checked={collectNow}
                      onChange={(e) => setCollectNow(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                  </label>

                  {collectNow ? (
                    <div className="mt-3 space-y-3">
                      <div className="grid grid-cols-3 gap-2">
                        {(["CASH", "UPI", "BANK"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setPaymentMethod(m)}
                            className={`h-10 rounded-xl border text-xs font-semibold transition ${
                              paymentMethod === m
                                ? "border-slate-900 bg-slate-900 text-white"
                                : "border-slate-200 bg-white text-slate-700"
                            }`}
                          >
                            {m === "CASH" ? "Counter Cash" : m === "UPI" ? "Unified UPI" : "Unified Bank"}
                          </button>
                        ))}
                      </div>

                      <label className="grid gap-1 text-xs font-medium text-slate-700">
                        {paymentMethod === "CASH"
                          ? "Counter Cash Account (Branch Scoped)"
                          : "Unified Settlement Account (All Branches)"}
                        <select
                          value={selectedFinanceAccountId}
                          onChange={(e) => setSelectedFinanceAccountId(e.target.value)}
                          className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                        >
                          {matchingAccounts.length === 0 ? (
                            <option value="">No active {paymentMethod} account ready</option>
                          ) : (
                            matchingAccounts.map((acc) => (
                              <option key={acc.id} value={String(acc.id)}>
                                {acc.name} ({acc.collection_scope === "COUNTER_CASH" ? acc.counter_code || "Counter Cash" : "Unified Digital"})
                              </option>
                            ))
                          )}
                        </select>
                      </label>

                      <div className="grid gap-2 sm:grid-cols-2">
                        <label className="grid gap-1 text-xs font-medium text-slate-700">
                          Amount Received (₹)
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={paidAmount}
                            onChange={(e) => setPaidAmount(e.target.value)}
                            className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold"
                          />
                        </label>
                        {paymentMethod !== "CASH" ? (
                          <label className="grid gap-1 text-xs font-medium text-slate-700">
                            UTR / Transaction Ref *
                            <input
                              value={paymentReference}
                              onChange={(e) => setPaymentReference(e.target.value)}
                              placeholder="Enter UTR / Ref No"
                              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm"
                            />
                          </label>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>

                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional bill note..."
                  className="w-full rounded-xl border border-slate-200 bg-white p-3 text-sm outline-none"
                />

                <ActionButton
                  type="submit"
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={submitting || cart.length === 0}
                  leftIcon={<ShoppingCart className="h-4 w-4" />}
                >
                  {submitting
                    ? "Creating Direct Sale..."
                    : collectNow
                      ? "Finalize Bill & Collect"
                      : "Create Credit Invoice"}
                </ActionButton>
              </div>
            </ERPSectionShell>
          </form>
        </div>

        <ERPSectionShell
          title="Recent Branch Direct Sales"
          description="Only direct sales inside your assigned branch appear here."
        >
          {recentSales.length === 0 ? (
            <ERPEmptyState
              title="No branch direct sales yet"
              description="Direct sales created at this branch counter will appear here."
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {recentSales.slice(0, 9).map((sale) => (
                <div
                  key={sale.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-slate-950">{sale.sale_no}</p>
                      <p className="text-xs text-slate-500">
                        {sale.customer_name} · {sale.customer_phone}
                      </p>
                    </div>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      {sale.status}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between text-xs text-slate-600">
                    <span>Grand: {money(sale.grand_total)}</span>
                    <span className="font-semibold text-slate-900">
                      Balance: {money(sale.balance_total)}
                    </span>
                  </div>
                  {Number(sale.balance_total) > 0 ? (
                    <div className="mt-3">
                      <Link
                        href={`/cashier/collect?workflow=direct-sale&direct_sale=${sale.id}`}
                        className="inline-flex h-9 w-full items-center justify-center rounded-xl border border-slate-200 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        Collect Balance
                      </Link>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </ERPSectionShell>
      </div>
    </ERPPageShell>
  );
}

export default function CashierDirectSaleBillingPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-slate-500">Loading POS desk...</div>}>
      <CashierDirectSaleBillingContent />
    </Suspense>
  );
}
