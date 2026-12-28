"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Award, ShieldAlert, Truck } from "lucide-react";

import { apiFetch } from "@/lib/api";

type ShortFreeItem = {
  source_type: string;
  doc_no: string;
  item_label: string;
  free_item_description: string;
  expected_free_qty: string;
  received_free_qty: string;
  short_free_qty: string;
};

type WarrantyRecovery = {
  id: number;
  product_name: string;
  vendor_recovery_expected: string;
  vendor_recovery_received: string;
  pending_recovery: string;
  vendor_credit_note_ref: string;
  vendor_recovery_status: string;
};

type VendorExtrasPayload = {
  short_free_accessories: ShortFreeItem[];
  warranty_recoveries: WarrantyRecovery[];
  pending_recovery_total: string;
  performance: {
    rating: string | null;
    quality_score: string | null;
    delivery_score: string | null;
    warranty_score: string | null;
    price_score: string | null;
    total_pos: number;
    received_pos: number;
    completion_rate_pct: number;
  };
};

type OpenPO = {
  id: number;
  po_no?: string;
  status?: string;
};

export default function VendorDashboardExtras({ openPOs }: { openPOs: OpenPO[] }) {
  const [data, setData] = useState<VendorExtrasPayload | null>(null);
  const [selectedPoId, setSelectedPoId] = useState<string>("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [etaDate, setEtaDate] = useState("");
  const [challanRef, setChallanRef] = useState("");
  const [savingDispatch, setSavingDispatch] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<VendorExtrasPayload>("/vendor/dashboard-extras/");
      setData(res);
    } catch {
      /* fail gracefully */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDispatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = selectedPoId || (openPOs[0]?.id ? String(openPOs[0].id) : "");
    if (!targetId) return;
    setSavingDispatch(true);
    setNotice(null);
    setError(null);
    try {
      const res = await apiFetch<{ po_no: string }>(`/vendor/purchase-orders/${targetId}/dispatch-update/`, {
        method: "POST",
        body: JSON.stringify({
          vehicle_no: vehicleNo.trim(),
          driver_phone: driverPhone.trim(),
          eta_date: etaDate.trim(),
          challan_ref: challanRef.trim(),
        }),
      });
      setNotice(`Dispatch details saved for ${res.po_no || `PO-${targetId}`}.`);
      setVehicleNo("");
      setDriverPhone("");
      setEtaDate("");
      setChallanRef("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save dispatch update.");
    } finally {
      setSavingDispatch(false);
    }
  };

  if (!data) return null;

  return (
    <div className="space-y-4">
      {/* Performance & Rating Badge Strip */}
      <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
        <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Award className="h-4 w-4 text-amber-600" />
          Monthly Vendor Performance &amp; Rating
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
          <div className="rounded-xl bg-amber-500/10 p-2.5">
            <div className="text-[11px] text-amber-700 dark:text-amber-300">Overall Rating</div>
            <div className="text-base font-bold">{data.performance.rating ?? "—"} / 5</div>
          </div>
          <div className="rounded-xl bg-muted/50 p-2.5">
            <div className="text-[11px] text-muted-foreground">Quality Score</div>
            <div className="text-base font-bold">{data.performance.quality_score ?? "—"}</div>
          </div>
          <div className="rounded-xl bg-muted/50 p-2.5">
            <div className="text-[11px] text-muted-foreground">Delivery Score</div>
            <div className="text-base font-bold">{data.performance.delivery_score ?? "—"}</div>
          </div>
          <div className="rounded-xl bg-emerald-500/10 p-2.5">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300">PO Completion</div>
            <div className="text-base font-bold text-emerald-700 dark:text-emerald-300">
              {data.performance.completion_rate_pct}%
            </div>
          </div>
          <div className="rounded-xl bg-muted/50 p-2.5">
            <div className="text-[11px] text-muted-foreground">Received / Total PO</div>
            <div className="text-base font-bold">
              {data.performance.received_pos} / {data.performance.total_pos}
            </div>
          </div>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Short Free Accessories Alert Card */}
        <section className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 shadow-sm">
          <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4" />
            Short Free Accessories ({data.short_free_accessories.length})
          </div>
          {data.short_free_accessories.length === 0 ? (
            <div className="text-xs text-muted-foreground">
              All complimentary / bundled accessories are currently received complete.
            </div>
          ) : (
            <div className="space-y-2">
              {data.short_free_accessories.map((item, idx) => (
                <div key={`${item.doc_no}-${idx}`} className="rounded-xl border border-border bg-card p-3 text-xs">
                  <div className="font-semibold text-foreground">
                    {item.doc_no} · {item.free_item_description || item.item_label}
                  </div>
                  <div className="mt-0.5 text-amber-700 dark:text-amber-300">
                    Short by <strong>{Number(item.short_free_qty)}</strong> (Received {Number(item.received_free_qty)} / {Number(item.expected_free_qty)})
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Pending Warranty Recovery / Credit Note Card */}
        <section className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-4 shadow-sm">
          <div className="mb-2 flex items-center justify-between gap-2 text-sm font-bold text-rose-800 dark:text-rose-200">
            <span className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4" />
              Warranty Recovery / Credit Notes
            </span>
            <span>₹{Number(data.pending_recovery_total || 0).toLocaleString("en-IN")}</span>
          </div>
          {data.warranty_recoveries.length === 0 ? (
            <div className="text-xs text-muted-foreground">No pending warranty recovery claims.</div>
          ) : (
            <div className="space-y-2">
              {data.warranty_recoveries.map((w) => (
                <div key={w.id} className="rounded-xl border border-border bg-card p-3 text-xs">
                  <div className="font-semibold text-foreground">{w.product_name}</div>
                  <div className="mt-0.5 text-muted-foreground">
                    Pending: <strong className="text-rose-700">₹{Number(w.pending_recovery).toLocaleString("en-IN")}</strong>
                    {w.vendor_credit_note_ref ? ` · Ref: ${w.vendor_credit_note_ref}` : ""}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 1-Tap Dispatch Ready / Challan Update */}
      {openPOs.length > 0 ? (
        <form
          onSubmit={(e) => void handleDispatchSubmit(e)}
          className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-sm"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Truck className="h-4 w-4 text-primary" />
            1-Tap Mark Dispatched / Challan Update
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <select
              value={selectedPoId || String(openPOs[0]?.id ?? "")}
              onChange={(e) => setSelectedPoId(e.target.value)}
              className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
            >
              {openPOs.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.po_no ?? `PO-${po.id}`} ({po.status ?? "OPEN"})
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Vehicle No (e.g. WB-37-XX)"
              value={vehicleNo}
              onChange={(e) => setVehicleNo(e.target.value)}
              className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
            />
            <input
              type="text"
              placeholder="Driver Phone"
              value={driverPhone}
              onChange={(e) => setDriverPhone(e.target.value)}
              className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
            />
            <input
              type="text"
              placeholder="Challan / LR No."
              value={challanRef}
              onChange={(e) => setChallanRef(e.target.value)}
              className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
            />
            <input
              type="date"
              value={etaDate}
              onChange={(e) => setEtaDate(e.target.value)}
              className="min-h-11 rounded-xl border border-border bg-background px-3 text-xs"
            />
          </div>
          {notice ? <div className="text-xs font-semibold text-emerald-700">{notice}</div> : null}
          {error ? <div className="text-xs text-rose-700">{error}</div> : null}
          <button
            type="submit"
            disabled={savingDispatch}
            className="inline-flex min-h-10 items-center justify-center rounded-xl bg-primary px-5 text-xs font-bold text-primary-foreground disabled:opacity-50"
          >
            {savingDispatch ? "Saving..." : "Send Dispatch Update"}
          </button>
        </form>
      ) : null}
    </div>
  );
}
