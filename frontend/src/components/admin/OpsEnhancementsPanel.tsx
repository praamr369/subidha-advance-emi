"use client";

import { useCallback, useEffect, useState } from "react";
import { MessageCircle, Plus, RefreshCw } from "lucide-react";

import EmptyState from "@/components/feedback/EmptyState";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import { apiFetch } from "@/lib/api";

export type OpsEnhancerTab =
  | "free-accessories"
  | "exchange"
  | "delivery-trips"
  | "warranty-recovery"
  | "sfemi-watch"
  | "batch-stress"
  | "market-rates";

type FreeAccRow = {
  source_type: "GRN" | "PURCHASE_BILL";
  line_id: number;
  doc_no: string;
  vendor_name: string;
  vendor_phone: string;
  item_label: string;
  free_item_description: string;
  expected_free_qty: string;
  received_free_qty: string;
  short_free_qty: string;
  free_item_status: string;
  free_item_note: string;
};

type ExchangeRow = {
  id: number;
  exchange_no: string;
  customer_name: string;
  customer_phone: string;
  item_description: string;
  category: string;
  agreed_exchange_value: string;
  refurbish_cost: string;
  resale_value: string;
  net_profit_or_loss: string;
  status: string;
};

type DeliveryTripRow = {
  id: number;
  subscription_id: number;
  customer_name: string;
  customer_phone: string;
  product_name: string;
  status: string;
  delivery_zone: string;
  van_fare: string | null;
  has_pod: boolean;
  delivered_date: string | null;
  review_requested_at: string | null;
};

type WarrantyRecoveryRow = {
  id: number;
  product_name: string;
  claim_status: string;
  vendor_name: string;
  vendor_recovery_expected: string;
  vendor_recovery_received: string;
  pending_recovery: string;
  vendor_credit_note_ref: string;
  vendor_recovery_status: string;
};

type EarlyWatchRow = {
  subscription_id: number;
  customer_name: string;
  customer_phone: string;
  batch_code: string;
  late_payment_count: number;
  max_days_late: number;
  avg_days_late: number;
  risk_band: string;
};

type BatchStressRow = {
  batch_id: number;
  batch_code: string;
  status: string;
  total_slots: number;
  member_count: number;
  delivered_count: number;
  undelivered_count: number;
  collected_cash: string;
  waived_amount: string;
  undelivered_obligation: string;
  coverage_ratio_pct: number;
  stress_band: "HEALTHY" | "WATCH" | "STRESS" | "CLEAR";
};

type MarketRateRow = {
  id: number;
  product_code: string;
  name: string;
  base_price: string;
  wholesale_price: string | null;
  market_reference_price: string | null;
  market_reference_note: string;
};

function waUrl(phone: string, text: string): string {
  const digits = (phone || "").replace(/\D/g, "");
  const full = digits.length === 10 ? `91${digits}` : digits;
  return full
    ? `https://wa.me/${full}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

const TABS: Array<{ id: OpsEnhancerTab; label: string }> = [
  { id: "free-accessories", label: "Free Accessories (PO/GRN/Bill)" },
  { id: "exchange", label: "Exchange / Buyback" },
  { id: "delivery-trips", label: "Van Fare & Reviews" },
  { id: "warranty-recovery", label: "Warranty Recovery" },
  { id: "sfemi-watch", label: "SFEMI Early Watch" },
  { id: "batch-stress", label: "Batch Cash Stress" },
  { id: "market-rates", label: "Market Ref. Rates" },
];

export default function OpsEnhancementsPanel({
  initialTab = "free-accessories",
}: {
  initialTab?: OpsEnhancerTab;
}) {
  const [tab, setTab] = useState<OpsEnhancerTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [freeRows, setFreeRows] = useState<FreeAccRow[]>([]);
  const [freeSummary, setFreeSummary] = useState({ short_pending_count: 0, total_short_free_qty: "0.000", po_expected_count: 0 });

  const [exRows, setExRows] = useState<ExchangeRow[]>([]);
  const [exSummary, setExSummary] = useState({ total_items: 0, realized_net_pnl: "0.00" });
  const [showExForm, setShowExForm] = useState(false);
  const [exForm, setExForm] = useState({ customer_name: "", customer_phone: "", item_description: "", category: "Furniture", agreed_exchange_value: "", refurbish_cost: "0" });

  const [tripRows, setTripRows] = useState<DeliveryTripRow[]>([]);
  const [zoneTotals, setZoneTotals] = useState<Array<{ zone: string; count: number; total_van_fare: string }>>([]);

  const [warRows, setWarRows] = useState<WarrantyRecoveryRow[]>([]);
  const [warPending, setWarPending] = useState("0.00");

  const [watchRows, setWatchRows] = useState<EarlyWatchRow[]>([]);
  const [stressRows, setStressRows] = useState<BatchStressRow[]>([]);
  const [stressSummary, setStressSummary] = useState({ stress_batch_count: 0, total_collected_cash: "0.00", total_undelivered_obligation: "0.00" });
  const [rateRows, setRateRows] = useState<MarketRateRow[]>([]);
  const [rateSearch, setRateSearch] = useState("");

  const loadTab = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === "free-accessories") {
        const res = await apiFetch<{
          summary: { short_pending_count: number; total_short_free_qty: string; po_expected_count: number };
          results: FreeAccRow[];
        }>("/admin/ops/free-accessories/");
        setFreeRows(res.results ?? []);
        setFreeSummary(res.summary);
      } else if (tab === "exchange") {
        const res = await apiFetch<{
          summary: { total_items: number; realized_net_pnl: string };
          results: ExchangeRow[];
        }>("/admin/ops/exchange-buybacks/");
        setExRows(res.results ?? []);
        setExSummary(res.summary);
      } else if (tab === "delivery-trips") {
        const res = await apiFetch<{
          zones: Array<{ zone: string; count: number; total_van_fare: string }>;
          results: DeliveryTripRow[];
        }>("/admin/ops/delivery-trips/");
        setTripRows(res.results ?? []);
        setZoneTotals(res.zones ?? []);
      } else if (tab === "warranty-recovery") {
        const res = await apiFetch<{
          summary: { pending_recovery_total: string };
          results: WarrantyRecoveryRow[];
        }>("/admin/ops/warranty-vendor-recovery/");
        setWarRows(res.results ?? []);
        setWarPending(res.summary?.pending_recovery_total ?? "0.00");
      } else if (tab === "sfemi-watch") {
        const res = await apiFetch<{ results: EarlyWatchRow[] }>("/admin/ops/sfemi-early-warning/");
        setWatchRows(res.results ?? []);
      } else if (tab === "batch-stress") {
        const res = await apiFetch<{
          summary: { stress_batch_count: number; total_collected_cash: string; total_undelivered_obligation: string };
          results: BatchStressRow[];
        }>("/admin/ops/batch-cash-stress/");
        setStressRows(res.results ?? []);
        setStressSummary(res.summary);
      } else if (tab === "market-rates") {
        const qs = rateSearch.trim() ? `?search=${encodeURIComponent(rateSearch.trim())}` : "";
        const res = await apiFetch<{ results: MarketRateRow[] }>(`/admin/ops/market-reference/${qs}`);
        setRateRows(res.results ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load operational data.");
    } finally {
      setLoading(false);
    }
  }, [tab, rateSearch]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  const markFreeSettled = async (row: FreeAccRow) => {
    setNotice(null);
    try {
      await apiFetch(`/admin/ops/free-accessories/${row.source_type}/${row.line_id}/`, {
        method: "PATCH",
        body: JSON.stringify({
          received_free_qty: row.expected_free_qty,
          free_item_status: "CLAIM_SETTLED",
          free_item_note: "Collected later from vendor.",
        }),
      });
      setNotice(`Marked ${row.doc_no} free accessory as settled.`);
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed.");
    }
  };

  const createExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/admin/ops/exchange-buybacks/", {
        method: "POST",
        body: JSON.stringify(exForm),
      });
      setExForm({ customer_name: "", customer_phone: "", item_description: "", category: "Furniture", agreed_exchange_value: "", refurbish_cost: "0" });
      setShowExForm(false);
      setNotice("Exchange / buyback item logged.");
      await loadTab();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create exchange entry.");
    }
  };

  const markReviewSent = async (row: DeliveryTripRow) => {
    const msg = [
      `নমস্কার ${row.customer_name}, Subidha Furniture (Asansol) থেকে আপনার ${row.product_name || "অর্ডার"} পৌঁছে গেছে।`,
      `আমাদের সার্ভিস কেমন লাগলো? অনুগ্রহ করে ১ মিনিট সময় দিয়ে Google Maps-এ রিভিউ ও ফটো দিন!`,
      `বন্ধু বা পরিবারকে SFEMI রেফার করে Authorised Partner হতে ভিজিট করুন: https://subidhafurnitureasansol.com/partners`,
    ].join("\n");
    window.open(waUrl(row.customer_phone, msg), "_blank", "noopener,noreferrer");
    try {
      await apiFetch(`/admin/ops/delivery-trips/${row.id}/`, {
        method: "PATCH",
        body: JSON.stringify({ review_requested_now: true }),
      });
      setNotice(`Review request logged for ${row.customer_name}.`);
      await loadTab();
    } catch {
      /* non-blocking */
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-muted/30 p-1.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTab(t.id);
              setNotice(null);
            }}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === t.id
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => void loadTab()}
          className="ml-auto inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs hover:bg-muted"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {notice ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}

      {loading ? <LoadingBlock label="Loading operations workbench..." /> : null}
      {!loading && error ? <ErrorState title="Operations tool notice" description={error} onRetry={() => void loadTab()} /> : null}

      {/* TAB 1: FREE ACCESSORIES SHORT-RECEIPT */}
      {!loading && !error && tab === "free-accessories" ? (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="text-[11px] uppercase text-muted-foreground">Short Pending Claims</div>
              <div className="mt-0.5 text-xl font-bold text-amber-700 dark:text-amber-300">{freeSummary.short_pending_count}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[11px] uppercase text-muted-foreground">Total Missing Free Qty</div>
              <div className="mt-0.5 text-xl font-bold">{Number(freeSummary.total_short_free_qty || 0).toLocaleString("en-IN")}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[11px] uppercase text-muted-foreground">PO Lines Expecting Free Items</div>
              <div className="mt-0.5 text-xl font-bold">{freeSummary.po_expected_count}</div>
            </div>
          </div>
          {freeRows.length === 0 ? (
            <EmptyState
              title="No free-accessory shortages tracked"
              description="Record expected_free_qty & free_item_description on PO, Goods Receipt (GRN), or Purchase Bill lines — zero ₹/GST impact!"
            />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-2 text-left">Doc / Type</th>
                    <th className="px-3 py-2 text-left">Vendor</th>
                    <th className="px-3 py-2 text-left">Free Accessory</th>
                    <th className="px-3 py-2 text-center">Expected</th>
                    <th className="px-3 py-2 text-center">Received</th>
                    <th className="px-3 py-2 text-center">Short</th>
                    <th className="px-3 py-2 text-center">Status</th>
                    <th className="px-3 py-2 text-left">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {freeRows.map((row) => (
                    <tr key={`${row.source_type}-${row.line_id}`}>
                      <td className="px-3 py-2 font-medium">{row.doc_no} <span className="text-muted-foreground">({row.source_type})</span></td>
                      <td className="px-3 py-2">{row.vendor_name || "—"}</td>
                      <td className="px-3 py-2">{row.free_item_description || row.item_label}</td>
                      <td className="px-3 py-2 text-center">{Number(row.expected_free_qty)}</td>
                      <td className="px-3 py-2 text-center">{Number(row.received_free_qty)}</td>
                      <td className="px-3 py-2 text-center font-bold text-rose-700">{Number(row.short_free_qty)}</td>
                      <td className="px-3 py-2 text-center">{row.free_item_status}</td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          {row.free_item_status === "SHORT_PENDING" ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void markFreeSettled(row)}
                                className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                              >
                                Mark Settled
                              </button>
                              <a
                                href={waUrl(
                                  row.vendor_phone,
                                  `Namaste ${row.vendor_name || ""}, against ${row.doc_no}, complimentary free item "${row.free_item_description || row.item_label}" is short by ${Number(row.short_free_qty)} qty. Please send in next dispatch. - Subidha Furniture`
                                )}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-700"
                              >
                                <MessageCircle className="h-3 w-3" />
                                Remind
                              </a>
                            </>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 2: EXCHANGE / BUYBACK */}
      {!loading && !error && tab === "exchange" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-muted-foreground">
              Tracked: <strong>{exSummary.total_items}</strong> · Realized Net P&amp;L: <strong>₹{Number(exSummary.realized_net_pnl || 0).toLocaleString("en-IN")}</strong>
            </div>
            <button
              type="button"
              onClick={() => setShowExForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
              Log Exchange
            </button>
          </div>
          {showExForm ? (
            <form onSubmit={(e) => void createExchange(e)} className="grid grid-cols-1 gap-2 rounded-xl border border-border bg-card p-3 md:grid-cols-3">
              <input required placeholder="Customer Name *" value={exForm.customer_name} onChange={(e) => setExForm((f) => ({ ...f, customer_name: e.target.value }))} className="rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
              <input placeholder="Customer Phone" value={exForm.customer_phone} onChange={(e) => setExForm((f) => ({ ...f, customer_phone: e.target.value }))} className="rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
              <input required placeholder="Old Item (e.g. Old Fridge 185L) *" value={exForm.item_description} onChange={(e) => setExForm((f) => ({ ...f, item_description: e.target.value }))} className="rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
              <input type="number" step="0.01" placeholder="Agreed Exchange ₹" value={exForm.agreed_exchange_value} onChange={(e) => setExForm((f) => ({ ...f, agreed_exchange_value: e.target.value }))} className="rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
              <input type="number" step="0.01" placeholder="Refurbish Cost ₹" value={exForm.refurbish_cost} onChange={(e) => setExForm((f) => ({ ...f, refurbish_cost: e.target.value }))} className="rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
              <button type="submit" className="rounded bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">Save Exchange</button>
            </form>
          ) : null}
          {exRows.length === 0 ? (
            <EmptyState title="No exchange / buyback entries" description="Track old beds, almirahs, or fridges taken on exchange and see real resale profit or loss." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-2 text-left">Ex No</th>
                    <th className="px-3 py-2 text-left">Customer</th>
                    <th className="px-3 py-2 text-left">Old Item</th>
                    <th className="px-3 py-2 text-right">Exchange ₹</th>
                    <th className="px-3 py-2 text-right">Refurbish ₹</th>
                    <th className="px-3 py-2 text-right">Resale ₹</th>
                    <th className="px-3 py-2 text-right">Net P&amp;L ₹</th>
                    <th className="px-3 py-2 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {exRows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 font-mono">{r.exchange_no}</td>
                      <td className="px-3 py-2">{r.customer_name}</td>
                      <td className="px-3 py-2">{r.item_description}</td>
                      <td className="px-3 py-2 text-right">₹{Number(r.agreed_exchange_value).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right">₹{Number(r.refurbish_cost).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right">₹{Number(r.resale_value).toLocaleString("en-IN")}</td>
                      <td className={`px-3 py-2 text-right font-semibold ${Number(r.net_profit_or_loss) < 0 ? "text-rose-700" : "text-emerald-700"}`}>
                        ₹{Number(r.net_profit_or_loss).toLocaleString("en-IN")}
                      </td>
                      <td className="px-3 py-2 text-center">{r.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 3: VAN FARE & POST-DELIVERY REVIEW LOOP */}
      {!loading && !error && tab === "delivery-trips" ? (
        <div className="space-y-3">
          {zoneTotals.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {zoneTotals.map((z) => (
                <div key={z.zone} className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs">
                  <strong>{z.zone}:</strong> {z.count} trip(s) · Fare ₹{Number(z.total_van_fare).toLocaleString("en-IN")}
                </div>
              ))}
            </div>
          ) : null}
          {tripRows.length === 0 ? (
            <EmptyState title="No delivery trips yet" description="Deliveries appear here with zone van fare tracking and 1-click Google Review WhatsApp loop." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-2 text-left">Customer</th>
                    <th className="px-3 py-2 text-left">Product</th>
                    <th className="px-3 py-2 text-left">Zone / Ward</th>
                    <th className="px-3 py-2 text-right">Van Fare ₹</th>
                    <th className="px-3 py-2 text-center">POD</th>
                    <th className="px-3 py-2 text-center">Status</th>
                    <th className="px-3 py-2 text-left">Review Loop</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {tripRows.map((d) => (
                    <tr key={d.id}>
                      <td className="px-3 py-2">{d.customer_name || "—"}</td>
                      <td className="px-3 py-2">{d.product_name || "—"}</td>
                      <td className="px-3 py-2">{d.delivery_zone || "Unassigned"}</td>
                      <td className="px-3 py-2 text-right">{d.van_fare ? `₹${Number(d.van_fare).toLocaleString("en-IN")}` : "—"}</td>
                      <td className="px-3 py-2 text-center">{d.has_pod ? "Verified" : "Pending"}</td>
                      <td className="px-3 py-2 text-center">{d.status}</td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          onClick={() => void markReviewSent(d)}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-700"
                        >
                          <MessageCircle className="h-3 w-3" />
                          {d.review_requested_at ? "Resend Review WA" : "Ask Review WA"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 4: WARRANTY VENDOR RECOVERY */}
      {!loading && !error && tab === "warranty-recovery" ? (
        <div className="space-y-3">
          <div className="text-xs text-muted-foreground">
            Pending Vendor Recovery: <strong className="text-rose-700">₹{Number(warPending).toLocaleString("en-IN")}</strong>
          </div>
          {warRows.length === 0 ? (
            <EmptyState title="No warranty claims logged" description="Warranty claims show expected vs received vendor credit notes here so nothing comes out of your pocket." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-2 text-left">Product</th>
                    <th className="px-3 py-2 text-left">Vendor</th>
                    <th className="px-3 py-2 text-right">Expected ₹</th>
                    <th className="px-3 py-2 text-right">Received ₹</th>
                    <th className="px-3 py-2 text-right">Pending ₹</th>
                    <th className="px-3 py-2 text-left">Credit Note Ref</th>
                    <th className="px-3 py-2 text-center">Recovery Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {warRows.map((w) => (
                    <tr key={w.id}>
                      <td className="px-3 py-2">{w.product_name}</td>
                      <td className="px-3 py-2">{w.vendor_name || "—"}</td>
                      <td className="px-3 py-2 text-right">₹{Number(w.vendor_recovery_expected).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right">₹{Number(w.vendor_recovery_received).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right font-semibold text-rose-700">₹{Number(w.pending_recovery).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 font-mono">{w.vendor_credit_note_ref || "—"}</td>
                      <td className="px-3 py-2 text-center">{w.vendor_recovery_status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 5: SFEMI EARLY WARNING (READ-ONLY) */}
      {!loading && !error && tab === "sfemi-watch" ? (
        watchRows.length === 0 ? (
          <EmptyState
            title="No early-warning members right now"
            description="Active SFEMI members who pay 2+ installments 2–30 days late appear here before turning overdue."
          />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-card">
            <table className="min-w-full divide-y divide-border text-xs">
              <thead className="bg-muted/40">
                <tr>
                  <th className="px-3 py-2 text-left">Customer</th>
                  <th className="px-3 py-2 text-left">Phone</th>
                  <th className="px-3 py-2 text-left">Batch</th>
                  <th className="px-3 py-2 text-center">Late Paid Count</th>
                  <th className="px-3 py-2 text-center">Avg Days Late</th>
                  <th className="px-3 py-2 text-center">Max Days Late</th>
                  <th className="px-3 py-2 text-center">Watch Band</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {watchRows.map((w) => (
                  <tr key={w.subscription_id}>
                    <td className="px-3 py-2 font-medium">{w.customer_name}</td>
                    <td className="px-3 py-2 font-mono">{w.customer_phone}</td>
                    <td className="px-3 py-2">{w.batch_code || "—"}</td>
                    <td className="px-3 py-2 text-center font-bold">{w.late_payment_count}</td>
                    <td className="px-3 py-2 text-center">{w.avg_days_late}d</td>
                    <td className="px-3 py-2 text-center">{w.max_days_late}d</td>
                    <td className="px-3 py-2 text-center">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${w.risk_band === "HIGH_WATCH" ? "bg-rose-500/15 text-rose-700" : "bg-amber-500/15 text-amber-700"}`}>
                        {w.risk_band}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {/* TAB 6: BATCH CASH STRESS TEST */}
      {!loading && !error && tab === "batch-stress" ? (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
              <div className="text-[11px] uppercase text-muted-foreground">Total Collected Cash</div>
              <div className="mt-0.5 text-lg font-bold text-emerald-700 dark:text-emerald-300">₹{Number(stressSummary.total_collected_cash || 0).toLocaleString("en-IN")}</div>
            </div>
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="text-[11px] uppercase text-muted-foreground">Undelivered Obligation</div>
              <div className="mt-0.5 text-lg font-bold text-amber-700 dark:text-amber-300">₹{Number(stressSummary.total_undelivered_obligation || 0).toLocaleString("en-IN")}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[11px] uppercase text-muted-foreground">Stress Batches (&lt;30% Cover)</div>
              <div className={`mt-0.5 text-lg font-bold ${stressSummary.stress_batch_count > 0 ? "text-rose-700" : "text-emerald-700"}`}>
                {stressSummary.stress_batch_count}
              </div>
            </div>
          </div>
          {stressRows.length === 0 ? (
            <EmptyState title="No active SFEMI batches" description="Batches with active subscriptions appear here with cash coverage vs remaining delivery obligations." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-2 text-left">Batch</th>
                    <th className="px-3 py-2 text-center">Members</th>
                    <th className="px-3 py-2 text-center">Delivered / Left</th>
                    <th className="px-3 py-2 text-right">Collected Cash ₹</th>
                    <th className="px-3 py-2 text-right">Waived ₹</th>
                    <th className="px-3 py-2 text-right">Undelivered Oblig. ₹</th>
                    <th className="px-3 py-2 text-center">Cash Cover %</th>
                    <th className="px-3 py-2 text-center">Stress Band</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {stressRows.map((b) => (
                    <tr key={b.batch_id}>
                      <td className="px-3 py-2 font-semibold">{b.batch_code}</td>
                      <td className="px-3 py-2 text-center">{b.member_count}</td>
                      <td className="px-3 py-2 text-center">{b.delivered_count} / {b.undelivered_count}</td>
                      <td className="px-3 py-2 text-right text-emerald-700">₹{Number(b.collected_cash).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right">₹{Number(b.waived_amount).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right font-semibold">₹{Number(b.undelivered_obligation).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-center font-bold">{b.coverage_ratio_pct}%</td>
                      <td className="px-3 py-2 text-center">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            b.stress_band === "STRESS"
                              ? "bg-rose-500/15 text-rose-700"
                              : b.stress_band === "WATCH"
                                ? "bg-amber-500/15 text-amber-700"
                                : "bg-emerald-500/15 text-emerald-700"
                          }`}
                        >
                          {b.stress_band}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 7: MARKET REFERENCE RATES */}
      {!loading && !error && tab === "market-rates" ? (
        <div className="space-y-3">
          <input
            type="text"
            placeholder="Search product name or code..."
            value={rateSearch}
            onChange={(e) => setRateSearch(e.target.value)}
            className="w-full max-w-sm rounded-lg border border-border bg-background px-3 py-1.5 text-xs"
          />
          {rateRows.length === 0 ? (
            <EmptyState title="No products found" description="Try a different search term." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="px-3 py-2 text-left">Code</th>
                    <th className="px-3 py-2 text-left">Product</th>
                    <th className="px-3 py-2 text-right">Our Base ₹</th>
                    <th className="px-3 py-2 text-right">Wholesale ₹</th>
                    <th className="px-3 py-2 text-right">Market Ref ₹</th>
                    <th className="px-3 py-2 text-left">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rateRows.map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-2 font-mono">{p.product_code}</td>
                      <td className="px-3 py-2 font-medium">{p.name}</td>
                      <td className="px-3 py-2 text-right">₹{Number(p.base_price).toLocaleString("en-IN")}</td>
                      <td className="px-3 py-2 text-right">{p.wholesale_price ? `₹${Number(p.wholesale_price).toLocaleString("en-IN")}` : "—"}</td>
                      <td className="px-3 py-2 text-right">{p.market_reference_price ? `₹${Number(p.market_reference_price).toLocaleString("en-IN")}` : "—"}</td>
                      <td className="px-3 py-2 text-muted-foreground">{p.market_reference_note || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
