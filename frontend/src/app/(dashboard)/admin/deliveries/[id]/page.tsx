"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { useParams, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import EmptyState from "@/components/feedback/EmptyState";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import { DetailPageShell } from "@/components/layout/page-shells";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { apiFetch } from "@/lib/api";
import ProductPostureCard, {
  normalizeProductPosture,
  type ProductPosture,
} from "@/components/customers/ProductPostureCard";
import ReturnedAssetReleaseButton from "@/components/customer-intelligence/ReturnedAssetReleaseButton";
import { buildAdminBillingRegisterRoute } from "@/lib/route-builders";
import {
  cancelAdminDelivery,
  getAdminDelivery,
  markAdminDeliveryDelivered,
  markAdminDeliveryFailed,
  markAdminDeliveryReturned,
  requestAdminDeliveryReturn,
  transitionAdminDelivery,
  splitAdminDelivery,
  updateAdminDelivery,
  verifyDeliveryKitting,
  type DeliveryRecord,
} from "@/services/deliveries";
import { getDeliveryHandoverLink, type HandoverLinkResponse } from "@/services/pod";

type AuditEntry = {
  id: number;
  action_type: string;
  performed_by_username?: string | null;
  metadata?: Record<string, unknown>;
  created_at?: string | null;
};

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

function formatDate(value?: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleDateString("en-IN");
}

function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleString("en-IN");
}

function statusTone(status?: string | null): string {
  switch ((status || "").toUpperCase()) {
    case "DELIVERED":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "RETURN_REQUESTED":
    case "RETURNED":
      return "border-violet-200 bg-violet-50 text-violet-700";
    case "FAILED":
    case "CANCELLED":
      return "border-red-200 bg-red-50 text-red-700";
    // Phase 2: blocked delivery
    case "BLOCKED_STOCK_UNAVAILABLE":
      return "border-orange-400 bg-orange-50 text-orange-800 font-semibold";
    case "DISPATCHED":
    case "OUT_FOR_DELIVERY":
      return "border-sky-200 bg-sky-50 text-sky-700";
    case "SCHEDULED":
      return "border-blue-200 bg-blue-50 text-blue-700";
    default:
      return "border-amber-200 bg-amber-50 text-amber-700";
  }
}

function summarizeAudit(entry: AuditEntry): string {
  const metadata = entry.metadata || {};
  switch (entry.action_type) {
    case "DELIVERY_CREATED":
      return `Delivery created in ${String(metadata.status || "PENDING")} state.`;
    case "DELIVERY_UPDATED":
      return `Metadata updated: ${Object.keys((metadata.changed_fields as Record<string, unknown>) || {}).join(", ") || "details changed"}.`;
    case "DELIVERY_DISPATCHED":
    case "DELIVERY_COMPLETED":
    case "DELIVERY_FAILED":
    case "DELIVERY_CANCELLED":
    case "DELIVERY_RETURN_REQUESTED":
    case "DELIVERY_RETURNED":
    case "DELIVERY_STATUS_CHANGED":
      return `Status changed from ${String(metadata.old_status || "—")} to ${String(metadata.new_status || "—")}.`;
    default:
      return "Delivery activity recorded.";
  }
}

function SectionCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
      <div>
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">{description}</p>
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function DetailValue({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 text-sm text-foreground">{value}</div>
    </div>
  );
}

export default function AdminDeliveryDetailPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const deliveryId = params?.id;

  const [delivery, setDelivery] = useState<DeliveryRecord | null>(null);
  const [timeline, setTimeline] = useState<AuditEntry[]>([]);
  const [errorState, setErrorState] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const [scheduledDate, setScheduledDate] = useState("");
  const [receiverName, setReceiverName] = useState("");
  const [receiverPhone, setReceiverPhone] = useState("");
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [vanNumber, setVanNumber] = useState("");
  const [transportBoyName, setTransportBoyName] = useState("");
  const [transportBoyPhone, setTransportBoyPhone] = useState("");
  const [vanFare, setVanFare] = useState("");
  const [transportNotes, setTransportNotes] = useState("");
  const [splitQuantities, setSplitQuantities] = useState<Record<number, number>>({});
  const [splitDecisions, setSplitDecisions] = useState<Record<number, "YES" | "NO">>({});
  const [splitDate, setSplitDate] = useState("");
  const [splitBusy, setSplitBusy] = useState(false);

  const [handoverData, setHandoverData] = useState<HandoverLinkResponse | null>(null);
  const [handoverLoading, setHandoverLoading] = useState(false);
  const [copySuccess, setCopySuccess] = useState(false);

  const fetchHandoverLink = async () => {
    if (!delivery) return;
    setHandoverLoading(true);
    try {
      const data = await getDeliveryHandoverLink(delivery.id);
      setHandoverData(data);
    } catch (err) {
      setErrorState(toErrorMessage(err, "Failed to generate handover link."));
    } finally {
      setHandoverLoading(false);
    }
  };

  const backHref = useMemo(() => {
    const qs = searchParams.toString();
    return qs ? `/admin/deliveries?${qs}` : "/admin/deliveries";
  }, [searchParams]);

  const rqQuery = useQuery({
    queryKey: ["adminDeliveryDetail", deliveryId],
    queryFn: async () => {
      if (!deliveryId) throw new Error("Delivery id is missing.");
      const [deliveryPayload, timelinePayload] = await Promise.all([
        getAdminDelivery(deliveryId),
        apiFetch<{ results?: AuditEntry[] }>(
          `/admin/audit-logs/timeline/SubscriptionDelivery/${deliveryId}/`
        ),
      ]);
      return { deliveryPayload, timelinePayload };
    },
    enabled: !!deliveryId,
  });

  const loading = rqQuery.isLoading;
  const refreshing = rqQuery.isFetching && !rqQuery.isLoading;
  const error = errorState || (rqQuery.error ? toErrorMessage(rqQuery.error, "Failed to load delivery detail.") : null);

  useEffect(() => {
    if (rqQuery.data) {
      const { deliveryPayload, timelinePayload } = rqQuery.data;
      setDelivery(deliveryPayload);
      setTimeline(timelinePayload.results || []);
      setScheduledDate(deliveryPayload.scheduled_date || "");
      setReceiverName(deliveryPayload.receiver_name || "");
      setReceiverPhone(deliveryPayload.receiver_phone || "");
      setAddress(deliveryPayload.delivery_address_snapshot || "");
      setNotes(deliveryPayload.notes || "");
      setReason(deliveryPayload.failure_reason || "");
      setVanNumber(deliveryPayload.van_number || "");
      setTransportBoyName(deliveryPayload.transport_boy_name || "");
      setTransportBoyPhone(deliveryPayload.transport_boy_phone || "");
      setVanFare(deliveryPayload.van_fare && Number(deliveryPayload.van_fare) > 0 ? deliveryPayload.van_fare : "");
      setTransportNotes(deliveryPayload.transport_notes || "");
    } else if (rqQuery.error) {
      setDelivery(null);
      setTimeline([]);
    }
  }, [rqQuery.data, rqQuery.error]);

  const loadPage = useCallback(async () => {
    await rqQuery.refetch();
  }, [rqQuery]);

  // The customer's position across Advance EMI, rent/lease and direct sales —
  // the same breakdown as the customer pages — so the delivery team sees what
  // is owed before handing over.
  const postureCustomerId = delivery?.customer_id ?? null;
  const [customerPosture, setCustomerPosture] = useState<ProductPosture | null>(null);
  const [customerPostureState, setCustomerPostureState] = useState<"idle" | "loading" | "error">("idle");

  useEffect(() => {
    if (!postureCustomerId) {
      setCustomerPosture(null);
      setCustomerPostureState("idle");
      return;
    }
    let cancelled = false;
    setCustomerPostureState("loading");
    apiFetch<unknown>(`/admin/customers/${postureCustomerId}/product-posture/`, { cache: "no-store" })
      .then((data) => {
        if (cancelled) return;
        setCustomerPosture(normalizeProductPosture(data));
        setCustomerPostureState("idle");
      })
      .catch(() => {
        if (cancelled) return;
        setCustomerPosture(null);
        setCustomerPostureState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [postureCustomerId]);

  const [kittingItems, setKittingItems] = useState<Record<string, { serial_number: string; warranty_months: number; warranty_card_number: string; verified: boolean }>>({});
  const [kittingNotes, setKittingNotes] = useState("");
  const [kittingBusy, setKittingBusy] = useState(false);

  useEffect(() => {
    if (delivery?.kitting_checklist) {
      const initial: Record<string, { serial_number: string; warranty_months: number; warranty_card_number: string; verified: boolean }> = {};
      delivery.kitting_checklist.forEach((item) => {
        initial[item.item_key] = {
          serial_number: item.serial_number || "",
          warranty_months: item.warranty_months || 0,
          warranty_card_number: item.warranty_card_number || "",
          verified: Boolean(delivery.kitting_checklist_verified || item.verified),
        };
      });
      setKittingItems(initial);
      setKittingNotes(delivery.kitting_notes || "");
    }
  }, [delivery?.id, delivery?.kitting_checklist, delivery?.kitting_checklist_verified, delivery?.kitting_notes]);

  async function handleVerifyKitting() {
    if (!delivery || kittingBusy) return;
    setKittingBusy(true);
    try {
      const isDirectSale = delivery.record_kind === "DIRECT_SALE_DELIVERY" || delivery.source_type === "DIRECT_SALE";
      const idToVerify = isDirectSale ? (delivery.case_id || delivery.id) : delivery.id;
      const itemsPayload = (delivery.kitting_checklist || []).map((item) => ({
        ...item,
        delivery_item_id: item.delivery_item_id,
        line_id: item.line_id,
        serial_number: kittingItems[item.item_key]?.serial_number || "",
        warranty_months: kittingItems[item.item_key]?.warranty_months || 0,
        warranty_card_number: kittingItems[item.item_key]?.warranty_card_number || "",
        verified: kittingItems[item.item_key]?.verified ?? true,
      }));
      const updated = await verifyDeliveryKitting(idToVerify, {
        items: itemsPayload,
        notes: kittingNotes,
      }, isDirectSale);
      setDelivery(updated);
      setMessage("Warehouse kitting & truck dispatch checklist successfully verified and approved.");
      await loadPage();
    } catch (err) {
      setErrorState(toErrorMessage(err, "Failed to verify kitting checklist."));
    } finally {
      setKittingBusy(false);
    }
  }

  async function handleMetadataSave() {
    if (!delivery) return;

    try {
      setActionLoading("metadata");
      setMessage(null);
      const updated = await updateAdminDelivery(delivery.id, {
        scheduled_date: scheduledDate || null,
        receiver_name: receiverName,
        receiver_phone: receiverPhone,
        delivery_address_snapshot: address,
        notes,
        failure_reason: reason,
        van_number: vanNumber.trim(),
        transport_boy_name: transportBoyName.trim(),
        transport_boy_phone: transportBoyPhone.trim(),
        van_fare: vanFare.trim() ? Number(vanFare).toFixed(2) : "0.00",
        transport_notes: transportNotes.trim(),
      });
      setDelivery(updated);
      setMessage("Delivery metadata updated.");
      await loadPage();
    } catch (err) {
      setErrorState(toErrorMessage(err, "Failed to update delivery metadata."));
    } finally {
      setActionLoading(null);
    }
  }

  async function handleTransition(
    action:
      | "SCHEDULED"
      | "DISPATCHED"
      | "OUT_FOR_DELIVERY"
      | "DELIVERED"
      | "FAILED"
      | "CANCELLED"
      | "RETURN_REQUESTED"
      | "RETURNED"
  ) {
    if (!delivery) return;

    try {
      setActionLoading(action);
      setMessage(null);
      let updated: DeliveryRecord;

      if (action === "DELIVERED") {
        updated = await markAdminDeliveryDelivered(delivery.id, {
          receiver_name: receiverName,
          receiver_phone: receiverPhone,
          notes,
          van_number: vanNumber.trim(),
          transport_boy_name: transportBoyName.trim(),
          transport_boy_phone: transportBoyPhone.trim(),
          van_fare: vanFare.trim() ? Number(vanFare).toFixed(2) : "0.00",
          transport_notes: transportNotes.trim(),
        });
      } else if (action === "FAILED") {
        updated = await markAdminDeliveryFailed(delivery.id, {
          reason,
          notes,
        });
      } else if (action === "CANCELLED") {
        updated = await cancelAdminDelivery(delivery.id, {
          reason,
          notes,
        });
      } else if (action === "RETURN_REQUESTED") {
        updated = await requestAdminDeliveryReturn(delivery.id, { notes });
      } else if (action === "RETURNED") {
        updated = await markAdminDeliveryReturned(delivery.id, { notes });
      } else {
        updated = await transitionAdminDelivery(delivery.id, {
          status: action,
          scheduled_date: scheduledDate || null,
          notes,
          van_number: vanNumber.trim(),
          transport_boy_name: transportBoyName.trim(),
          transport_boy_phone: transportBoyPhone.trim(),
          van_fare: vanFare.trim() ? Number(vanFare).toFixed(2) : "0.00",
          transport_notes: transportNotes.trim(),
        });
      }

      setDelivery(updated);
      setMessage(`Delivery moved to ${updated.status}.`);
      await loadPage();
    } catch (err) {
      setErrorState(toErrorMessage(err, `Failed to update delivery status to ${action}.`));
    } finally {
      setActionLoading(null);
    }
  }

  const availableActions = useMemo(() => {
    switch (delivery?.status) {
      case "PENDING":
        return ["SCHEDULED", "CANCELLED"] as const;
      case "SCHEDULED":
        return ["DISPATCHED", "FAILED", "CANCELLED"] as const;
      case "DISPATCHED":
        return ["OUT_FOR_DELIVERY", "FAILED", "CANCELLED"] as const;
      case "OUT_FOR_DELIVERY":
        return ["DELIVERED", "FAILED"] as const;
      case "DELIVERED":
        return ["RETURN_REQUESTED"] as const;
      case "RETURN_REQUESTED":
        return ["RETURNED"] as const;
      default:
        return [] as const;
    }
  }, [delivery?.status]);

  return (
    <ERPPageShell
      eyebrow="Delivery"
      title={delivery ? delivery.delivery_reference : "Delivery Detail"}
      subtitle="Inspect delivery facts, update operational metadata, and perform explicit lifecycle transitions with audit history."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Deliveries", href: "/admin/deliveries" },
        { label: delivery?.delivery_reference || "Detail" },
      ]}
      actions={[
        { href: backHref, label: "Back to Deliveries", variant: "secondary" },
        ...(delivery?.subscription_id
          ? [
              {
                href: `/admin/subscriptions/${delivery.subscription_id}`,
                label: "Open Subscription",
                variant: "secondary" as const,
              },
            ]
          : []),
        ...(delivery?.customer_id
          ? [
              {
                href: `/admin/customers/${delivery.customer_id}`,
                label: "Open Customer",
                variant: "secondary" as const,
              },
            ]
          : []),
        ...(delivery?.subscription_id
          ? [
              {
                href: buildAdminBillingRegisterRoute({
                  subscription: delivery.subscription_id,
                }),
                label: "Billing Docs",
                variant: "secondary" as const,
              },
            ]
          : []),
      ]}
      stats={[
        { label: "Status", value: delivery?.status || "—" },
        { label: "Fulfillment", value: delivery?.fulfillment_status || "—" },
        { label: "Scheduled", value: formatDate(delivery?.scheduled_date) },
        { label: "Delivered", value: formatDateTime(delivery?.delivered_at) },
      ]}
      statusBadge={{
        label: delivery?.status || "Delivery Detail",
        tone:
          delivery?.status === "DELIVERED"
            ? "success"
            : delivery?.status === "FAILED" || delivery?.status === "CANCELLED"
            ? "danger"
            : "info",
      }}
    >
      <DetailPageShell
        objectHeader={
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void loadPage()}
              disabled={loading || refreshing}
              className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-semibold text-foreground transition hover:bg-muted/30 hover:border-ring disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        }
        statusActions={
          message ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              {message}
            </div>
          ) : null
        }
        sections={
          <div className="space-y-6">

        {loading ? <LoadingBlock label="Loading delivery detail..." /> : null}

        {!loading && error ? (
          <ErrorState
            title="Unable to load delivery detail"
            description={error}
            onRetry={() => void loadPage()}
          />
        ) : null}

        {message ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {message}
          </div>
        ) : null}

        {!loading && !error && !delivery ? (
          <EmptyState
            title="Delivery not found"
            description="No delivery record was returned for this route."
          />
        ) : null}

        {!loading && !error && delivery ? (
          <>
            <SectionCard
              title="Delivery snapshot"
              description="Current status, contract context, and receiver information."
            >
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <DetailValue label="Reference" value={delivery.delivery_reference} />
                <DetailValue
                  label="Status"
                  value={
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${statusTone(
                        delivery.status
                      )}`}
                    >
                      {delivery.status}
                    </span>
                  }
                />
                <DetailValue
                  label="Subscription"
                  value={
                    delivery.subscription_number || `SUB-${delivery.subscription_id ?? "—"}`
                  }
                />
                <DetailValue
                  label="Batch Number"
                  value={
                    <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-bold text-foreground">
                      Batch #{delivery.batch_number ?? 1}
                    </span>
                  }
                />
                <DetailValue
                  label="Contract Fulfillment"
                  value={
                    <span className="inline-flex rounded-full border border-border px-2 py-0.5 text-xs font-semibold">
                      {delivery.fulfillment_status || "PENDING"}
                    </span>
                  }
                />
                <DetailValue label="Customer" value={delivery.customer_name || "—"} />
                <DetailValue label="Phone" value={delivery.customer_phone || "—"} />
                <DetailValue label="Product" value={delivery.product_name || "—"} />
                <DetailValue label="Batch" value={delivery.batch_code || "—"} />
                <DetailValue label="Lucky Number" value={delivery.lucky_number ?? "—"} />
                <DetailValue label="Scheduled" value={formatDate(delivery.scheduled_date)} />
                <DetailValue label="Dispatched" value={formatDateTime(delivery.dispatched_at)} />
                <DetailValue
                  label="Out for Delivery"
                  value={formatDateTime(delivery.out_for_delivery_at)}
                />
                <DetailValue label="Delivered" value={formatDateTime(delivery.delivered_at)} />
                <DetailValue label="Failed" value={formatDateTime(delivery.failed_at)} />
                <DetailValue label="Cancelled" value={formatDateTime(delivery.cancelled_at)} />
                <DetailValue
                  label="Inventory Stock Status"
                  value={`${delivery.inventory_stock_status || "not available"}${
                    delivery.inventory_available_qty ? ` (${delivery.inventory_available_qty} available)` : ""
                  }`}
                />
                {/* Phase 2: show block reason when BLOCKED_STOCK_UNAVAILABLE */}
                {delivery.status === "BLOCKED_STOCK_UNAVAILABLE" && delivery.stock_blocked_reason && (
                  <div className="col-span-full rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-900">
                    <p className="text-xs font-semibold">Blocked – Stock Unavailable</p>
                    <p className="mt-1 text-xs text-amber-800">{delivery.stock_blocked_reason}</p>
                  </div>
                )}
                {delivery.admin_override && (
                  <div className="col-span-full rounded-md border border-red-300 bg-red-50 p-3 text-red-900">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex rounded-full border border-red-400 bg-red-100 px-2.5 py-0.5 text-xs font-bold text-red-800">
                        Admin Override
                      </span>
                      <span className="text-xs text-red-700">
                        Delivery force-released bypassing eligibility gate
                      </span>
                    </div>
                    {delivery.admin_override_reason && (
                      <p className="mt-1.5 text-xs text-red-800">
                        <span className="font-medium">Reason:</span> {delivery.admin_override_reason}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-red-600">
                      By {delivery.admin_override_by_username || "—"} on{" "}
                      {formatDateTime(delivery.admin_override_at)}
                    </p>
                  </div>
                )}
                <DetailValue
                  label="Return Requested"
                  value={formatDateTime(delivery.return_requested_at)}
                />
                <DetailValue label="Returned" value={formatDateTime(delivery.returned_at)} />
              </div>
            </SectionCard>

            <SectionCard
              title={`Delivery Batch Items (Batch #${delivery.batch_number ?? 1})`}
              description="Manage each item independently: ready stock can be dispatched, unavailable stock remains pending, and delivered quantities are recorded separately."
            >
              <div className="space-y-4">
                {delivery.delivery_items && delivery.delivery_items.length > 0 ? (
                  <div className="overflow-x-auto rounded-xl border border-border bg-card">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-border bg-muted/60 text-muted-foreground font-semibold">
                        <tr>
                          <th className="p-3">Product Name</th>
                          <th className="p-3">Product Code</th>
                          <th className="p-3 text-center">Batch Quantity</th>
                          <th className="p-3 text-center">Ready / Status</th>
                          <th className="p-3 text-center">Delivered</th>
                          <th className="p-3">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {(delivery.delivery_items ?? []).map((it) => (
                          <tr key={it.id || it.product_id} className="hover:bg-muted/30">
                            <td className="p-3 font-medium text-foreground">{it.product_name}</td>
                            <td className="p-3 font-mono text-muted-foreground">{it.product_code || "—"}</td>
                            <td className="p-3 text-center font-bold text-primary">{it.quantity}</td>
                            <td className="p-3 text-center">
                              <span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-bold ${
                                it.readiness === "DELIVERED" ? "bg-emerald-100 text-emerald-700" :
                                it.readiness === "IN_TRANSIT" ? "bg-blue-100 text-blue-700" :
                                (it.available_quantity ?? 0) >= it.quantity ? "bg-amber-100 text-amber-700" : "bg-red-100 text-red-700"
                              }`}>
                                {it.readiness === "DELIVERED" ? "Delivered" : it.readiness === "IN_TRANSIT" ? "In transit" : it.readiness === "READY_TO_DISPATCH" ? "Ready to dispatch" : "Stock unavailable"}
                              </span>
                              {it.readiness !== "DELIVERED" ? <div className="mt-1 text-[10px] text-muted-foreground">Available: {it.available_quantity ?? 0}</div> : null}
                            </td>
                            <td className="p-3 text-center font-semibold text-emerald-600">{it.delivered_quantity ?? 0} / {it.quantity}</td>
                            <td className="p-3 text-muted-foreground">{it.notes || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
                    Standard delivery item: <span className="font-semibold text-foreground">{delivery.product_name || "Product"}</span> (Qty: 1).
                  </div>
                )}

                {((delivery.delivery_items?.some((item) => item.quantity > 1) || (delivery.delivery_items?.length ?? 0) > 1) &&
                  ["PENDING", "SCHEDULED", "DISPATCHED", "OUT_FOR_DELIVERY"].includes(delivery.status)) ? (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
                    <div className="text-sm font-semibold text-amber-950">Partial handover / split this batch</div>
                    <p className="mt-1 text-xs text-amber-900">Enter what was delivered today. Remaining quantities become a separate pending or scheduled batch, while this original batch stays in history.</p>
                    <div className="mt-3 overflow-x-auto rounded-lg border border-amber-200 bg-background">
                      <table className="w-full text-left text-xs"><tbody className="divide-y divide-border">
                        {(delivery.delivery_items ?? []).map((it) => (
                          <tr key={`split-${it.id}`}>
                            <td className="p-2 font-medium">{it.product_name}</td><td className="p-2 text-right">{it.quantity} total</td>
                            <td className="p-2"><select value={splitDecisions[it.id || 0] ?? "NO"} onChange={(event) => { const decision = event.target.value as "YES" | "NO"; setSplitDecisions((current) => ({ ...current, [it.id || 0]: decision })); if (decision === "NO") setSplitQuantities((current) => ({ ...current, [it.id || 0]: 0 })); }} className="mr-2 rounded border border-border px-2 py-1"><option value="YES">Yes — today</option><option value="NO">No — later</option></select><input type="number" min={0} max={it.quantity} disabled={(splitDecisions[it.id || 0] ?? "NO") === "NO"} value={splitQuantities[it.id || 0] ?? 0} onChange={(event) => setSplitQuantities((current) => ({ ...current, [it.id || 0]: Number(event.target.value) }))} className="w-24 rounded border border-border px-2 py-1 disabled:bg-muted" /></td>
                          </tr>
                        ))}
                      </tbody></table>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <label className="text-xs font-medium text-amber-950">Later batch date <input type="date" value={splitDate} onChange={(event) => setSplitDate(event.target.value)} className="ml-2 rounded border border-border bg-background px-2 py-1" /></label>
                      <button type="button" disabled={splitBusy} onClick={async () => { try { setSplitBusy(true); const items = Object.entries(splitQuantities).map(([delivery_item_id, quantity]) => ({ delivery_item_id: Number(delivery_item_id), quantity })).filter((item) => item.quantity > 0); await splitAdminDelivery(delivery.id, items, splitDate || undefined, "Item-level partial delivery recorded from delivery workspace."); window.location.reload(); } catch (error) { window.alert(error instanceof Error ? error.message : "Unable to split delivery batch."); } finally { setSplitBusy(false); } }} className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60">{splitBusy ? "Splitting…" : "Record partial delivery"}</button>
                    </div>
                  </div>
                ) : null}

                {delivery.delivery_progress && (
                  <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Contract Delivery Progress
                      </div>
                      <div className="text-xs font-medium text-foreground">
                        Delivered: <span className="font-bold text-emerald-600">{delivery.delivery_progress.total_delivered}</span> / {delivery.delivery_progress.total_ordered} · Remaining: <span className="font-bold text-primary">{delivery.delivery_progress.total_remaining}</span>
                      </div>
                    </div>

                    <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-emerald-600 transition-all duration-300"
                        style={{
                          width: `${
                            delivery.delivery_progress.total_ordered > 0
                              ? Math.min(100, Math.round((delivery.delivery_progress.total_delivered / delivery.delivery_progress.total_ordered) * 100))
                              : 0
                          }%`,
                        }}
                      />
                    </div>

                    {delivery.delivery_progress.has_remaining && delivery.subscription_id ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <span className="text-xs text-muted-foreground">
                          {delivery.delivery_progress.total_remaining} item(s) remain undelivered across this contract.
                        </span>
                        <a
                          href={`/admin/deliveries?mode=create&subscription=${delivery.subscription_id}`}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition hover:opacity-90"
                        >
                          + Schedule Delivery Batch #{delivery.delivery_progress.next_batch_number}
                        </a>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </SectionCard>

            {/* Warehouse Kitting & Truck Dispatch Checklist */}
            <SectionCard
              title="🚚 Warehouse Kitting & Truck Dispatch Checklist"
              description="Verify all primary finished goods, bundled accessories, and outsourced vendor add-ons before loading onto the delivery vehicle."
            >
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 p-3">
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
                      delivery.kitting_checklist_verified
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-300"
                        : "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 border border-amber-300"
                    }`}>
                      {delivery.kitting_checklist_verified ? "✅ Kit Verified & Inspected" : "⚠️ Kit Pending Verification"}
                    </span>
                    {delivery.kitting_verified_at && (
                      <span className="text-xs text-muted-foreground">
                        Verified {formatDateTime(delivery.kitting_verified_at)} {delivery.kitting_verified_by_username ? `by @${delivery.kitting_verified_by_username}` : ""}
                      </span>
                    )}
                  </div>
                  {delivery.kitting_notes && (
                    <span className="text-xs italic text-muted-foreground">
                      Note: {delivery.kitting_notes}
                    </span>
                  )}
                </div>

                {delivery.kitting_checklist && delivery.kitting_checklist.length > 0 ? (
                  <div className="overflow-x-auto rounded-xl border border-border bg-card">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-border bg-muted/60 text-muted-foreground font-semibold">
                        <tr>
                          <th className="p-3 w-12 text-center">Pack</th>
                          <th className="p-3">Item / Component</th>
                          <th className="p-3">Type & Sourcing</th>
                          <th className="p-3">Customer Pricing</th>
                          <th className="p-3">Stock Mode</th>
                          <th className="p-3">Serial / IMEI #</th>
                          <th className="p-3">Warranty</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {delivery.kitting_checklist.map((item) => {
                          const state = kittingItems[item.item_key] || {
                            serial_number: item.serial_number || "",
                            warranty_months: item.warranty_months || 0,
                            warranty_card_number: item.warranty_card_number || "",
                            verified: Boolean(delivery.kitting_checklist_verified || item.verified),
                          };
                          return (
                            <tr key={item.item_key} className="hover:bg-muted/30">
                              <td className="p-3 text-center">
                                <input
                                  type="checkbox"
                                  checked={state.verified}
                                  onChange={(e) => {
                                    setKittingItems((prev) => ({
                                      ...prev,
                                      [item.item_key]: {
                                        ...state,
                                        verified: e.target.checked,
                                      },
                                    }));
                                  }}
                                  className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                                />
                              </td>
                              <td className="p-3">
                                <div className="font-semibold text-foreground flex items-center gap-1.5">
                                  {item.is_parent ? "⭐ " : "↳ "}
                                  {item.product_name}
                                </div>
                                <div className="font-mono text-[11px] text-muted-foreground">
                                  {item.product_code || "—"} · Qty: {item.quantity}
                                </div>
                              </td>
                              <td className="p-3">
                                {item.sourcing_type === "OUTSOURCED_SEPARATE" ? (
                                  <span className="inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-300">
                                    🔄 Outsourced ({item.sourcing_vendor_name || "Vendor"})
                                  </span>
                                ) : item.is_parent ? (
                                  <span className="inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold bg-primary/10 text-primary">
                                    Main Product
                                  </span>
                                ) : (
                                  <span className="inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold bg-teal-50 text-teal-800 border border-teal-200">
                                    📦 Supplied with Parent
                                  </span>
                                )}
                              </td>
                              <td className="p-3">
                                {item.charge_mode === "CHARGEABLE" ? (
                                  <span className="font-semibold text-blue-700">
                                    Paid Add-on {item.sale_price ? `(₹${item.sale_price})` : ""}
                                  </span>
                                ) : (
                                  <span className="text-emerald-700 font-medium">
                                    ✨ Free / Included
                                  </span>
                                )}
                              </td>
                              <td className="p-3">
                                {item.isolation_mode === "DEDICATED_KIT" ? (
                                  <span className="text-purple-700 font-medium text-[11px]">
                                    🔒 Dedicated Kit
                                  </span>
                                ) : (
                                  <span className="text-slate-600 font-medium text-[11px]">
                                    📦 Shared Pool
                                  </span>
                                )}
                              </td>
                              <td className="p-3">
                                <input
                                  type="text"
                                  placeholder="e.g. SN-89212"
                                  value={state.serial_number}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setKittingItems((prev) => ({
                                      ...prev,
                                      [item.item_key]: {
                                        ...state,
                                        serial_number: val,
                                      },
                                    }));
                                  }}
                                  className="h-7 w-32 rounded border border-border bg-background px-2 text-xs font-mono outline-none focus:border-ring"
                                />
                              </td>
                              <td className="p-3">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={0}
                                    max={120}
                                    placeholder="Mo"
                                    value={state.warranty_months || ""}
                                    onChange={(e) => {
                                      const val = Number(e.target.value) || 0;
                                      setKittingItems((prev) => ({
                                        ...prev,
                                        [item.item_key]: {
                                          ...state,
                                          warranty_months: val,
                                        },
                                      }));
                                    }}
                                    className="h-7 w-14 rounded border border-border bg-background px-1.5 text-xs font-mono text-center outline-none focus:border-ring"
                                  />
                                  <span className="text-[11px] text-muted-foreground">mos</span>
                                  <input
                                    type="text"
                                    placeholder="Card #"
                                    value={state.warranty_card_number}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setKittingItems((prev) => ({
                                        ...prev,
                                        [item.item_key]: {
                                          ...state,
                                          warranty_card_number: val,
                                        },
                                      }));
                                    }}
                                    className="h-7 w-24 rounded border border-border bg-background px-1.5 text-xs font-mono outline-none focus:border-ring"
                                  />
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
                    No accessories attached to this delivery record. Parent product ready for standard dispatch.
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <input
                    type="text"
                    placeholder="Kitting inspection notes (e.g. Remote tested, stabilizer unboxed and inspected)…"
                    value={kittingNotes}
                    onChange={(e) => setKittingNotes(e.target.value)}
                    className="h-9 flex-1 min-w-[220px] rounded-lg border border-border bg-background px-3 text-xs outline-none focus:border-ring"
                  />
                  <button
                    type="button"
                    onClick={handleVerifyKitting}
                    disabled={kittingBusy}
                    className="inline-flex h-9 items-center justify-center rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-60 shadow-sm"
                  >
                    {kittingBusy ? "Verifying Kit…" : "✓ Verify & Approve Kit for Dispatch"}
                  </button>
                </div>
              </div>
            </SectionCard>

            {delivery.status === "RETURNED" &&
            delivery.subscription_id &&
            (delivery.plan_type === "RENT" || delivery.plan_type === "LEASE") ? (
              <SectionCard
                title="Returned rental unit"
                description="The unit came back on this return. Release it once it is repaired or checked; any maintenance hold from its return inspection is lifted too."
              >
                <ReturnedAssetReleaseButton subscriptionId={delivery.subscription_id} />
              </SectionCard>
            ) : null}

            {delivery.customer_id ? (
              <SectionCard
                title="Customer Position by Product"
                description="This customer's Advance EMI, rent/lease and direct-sale position — the same breakdown as the customer pages."
              >
                {customerPostureState === "loading" ? (
                  <p className="text-sm text-muted-foreground">Loading customer position…</p>
                ) : customerPostureState === "error" ? (
                  <p className="text-sm text-muted-foreground">Customer position is unavailable right now.</p>
                ) : customerPosture ? (
                  <ProductPostureCard posture={customerPosture} />
                ) : null}
              </SectionCard>
            ) : null}

            <SectionCard
              title="Metadata"
              description="Receiver and address fields stay editable here. Status transitions remain explicit actions below."
            >
              <div className="grid gap-4 lg:grid-cols-2">
                <input
                  type="date"
                  value={scheduledDate}
                  onChange={(event) => setScheduledDate(event.target.value)}
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                />
                <input
                  value={receiverName}
                  onChange={(event) => setReceiverName(event.target.value)}
                  placeholder="Receiver name"
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                />
                <input
                  value={receiverPhone}
                  onChange={(event) => setReceiverPhone(event.target.value)}
                  placeholder="Receiver phone"
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                />
                <input
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Failure / cancellation reason"
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                />
                <textarea
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder="Delivery address snapshot"
                  className="min-h-[96px] rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring lg:col-span-2"
                />
                <textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Operational notes"
                  className="min-h-[96px] rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring lg:col-span-2"
                />
                <div className="lg:col-span-2 rounded-xl border border-amber-300/60 bg-amber-50/40 p-4 dark:bg-amber-950/15 space-y-3">
                  <div>
                    <div className="text-sm font-semibold text-foreground">
                      Delivery Challan Transport &amp; Van Fare (Transport-Only Finance)
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Included in Handover / Delivery Challan PDF and tracked in the Transport-Only register — never posted to company ledger.
                    </p>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                    <input
                      value={vanNumber}
                      onChange={(event) => setVanNumber(event.target.value.toUpperCase())}
                      placeholder="Van / Vehicle No"
                      className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <input
                      value={transportBoyName}
                      onChange={(event) => setTransportBoyName(event.target.value)}
                      placeholder="Transport Boy Name"
                      className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <input
                      value={transportBoyPhone}
                      onChange={(event) => setTransportBoyPhone(event.target.value)}
                      placeholder="Transport Boy Phone"
                      className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={vanFare}
                      onChange={(event) => setVanFare(event.target.value)}
                      placeholder="Van Fare (Off-Ledger ₹)"
                      className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                  <input
                    value={transportNotes}
                    onChange={(event) => setTransportNotes(event.target.value)}
                    placeholder="Transport notes (route / settlement note)"
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
                <div className="lg:col-span-2">
                  <button
                    type="button"
                    onClick={() => void handleMetadataSave()}
                    disabled={actionLoading === "metadata"}
                    className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {actionLoading === "metadata" ? "Saving..." : "Save Metadata"}
                  </button>
                </div>
              </div>
            </SectionCard>

            <SectionCard
              title="Proof of Delivery & Driver Mobile Handover"
              description="Send a secure mobile link to your delivery boy or customer so they can capture product condition photos and customer touchscreen signature at the doorstep without logging into the admin portal."
            >
              {delivery.status === "DELIVERED" ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-emerald-800 font-semibold text-sm">
                    <span className="flex items-center justify-center w-5 h-5 rounded-full bg-emerald-200 text-emerald-800 text-xs">
                      ✓
                    </span>
                    Delivery Verified & Handover Completed
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    This order has been verified with Proof of Delivery (POD). Handover photos and the customer&apos;s signature are securely stored for future return & warranty audit trails.
                  </p>
                  <div>
                    <Link
                      href="/admin/deliveries/pod-archive"
                      className="inline-flex h-9 items-center justify-center rounded-xl border border-border bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted/30"
                    >
                      Open POD Archive & Year-End Export →
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {handoverData ? (
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-indigo-900">
                          Active Driver Handover Link
                        </span>
                        <span className="text-[11px] text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded-full font-medium">
                          Valid for {handoverData.expires_in_days} days
                        </span>
                      </div>

                      <div className="flex gap-2">
                        <input
                          type="text"
                          readOnly
                          value={
                            typeof window !== "undefined"
                              ? `${window.location.origin}${handoverData.handover_url}`
                              : handoverData.handover_url
                          }
                          className="flex-1 h-9 rounded-xl border border-border bg-background px-3 text-xs text-foreground font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof window !== "undefined") {
                              const fullUrl = `${window.location.origin}${handoverData.handover_url}`;
                              navigator.clipboard.writeText(fullUrl);
                              setCopySuccess(true);
                              setTimeout(() => setCopySuccess(false), 2000);
                            }
                          }}
                          className="inline-flex h-9 items-center justify-center rounded-xl bg-indigo-600 hover:bg-indigo-700 px-3 text-xs font-semibold text-white transition"
                        >
                          {copySuccess ? "✓ Copied" : "Copy Link"}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof window !== "undefined") {
                              const fullUrl = `${window.location.origin}${handoverData.handover_url}`;
                              const recipient = delivery.receiver_name || "Customer";
                              const text = `Subidha Furniture Delivery Handover Link for ${recipient}: ${fullUrl}\n\nPlease tap the link to take product quality photos and complete digital signature.`;
                              const digits = (delivery.receiver_phone || "").replace(/\D/g, "");
                              const norm = digits.length === 10 ? `91${digits}` : digits;
                              const params = new URLSearchParams();
                              if (norm) params.set("phone", norm);
                              params.set("text", text);
                              params.set("type", "phone_number");
                              params.set("app_absent", "0");
                              window.open(`https://web.whatsapp.com/send/?${params.toString()}`, "_blank", "noopener,noreferrer");
                            }
                          }}
                          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-3 text-xs font-semibold text-emerald-800 transition"
                        >
                          <span>💬</span> Share on WhatsApp Web
                        </button>

                        <a
                          href={handoverData.handover_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-xl border border-border bg-background hover:bg-muted/30 px-3 text-xs font-semibold text-foreground transition"
                        >
                          <span>📱</span> Open Mobile Screen
                        </a>
                      </div>

                      <p className="text-[11px] text-muted-foreground">
                        The delivery agent can open this link on their mobile browser to take product pictures, recipient pictures, and collect on-screen finger signatures. No login required.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void fetchHandoverLink()}
                        disabled={handoverLoading}
                        className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-4 text-sm font-semibold text-white shadow-sm disabled:opacity-60 transition"
                      >
                        {handoverLoading ? "Generating..." : "🔗 Generate Driver Handover Link (WhatsApp/SMS)"}
                      </button>

                      <Link
                        href="/admin/deliveries/pod-capture"
                        className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-semibold text-foreground hover:bg-muted/30 transition"
                      >
                        Open In-Desk POD Form
                      </Link>
                    </div>
                  )}
                </div>
              )}
            </SectionCard>

            <SectionCard
              title="Transition actions"
              description="Only valid next actions are shown. Failed and cancelled actions require a reason."
            >
              {availableActions.length === 0 ? (
                <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
                  This delivery is in a terminal state. No further lifecycle transition is available from here.
                </div>
              ) : (
                <div className="flex flex-wrap gap-3">
                  {availableActions.map((action) => (
                    <button
                      key={action}
                      type="button"
                      onClick={() => void handleTransition(action)}
                      disabled={actionLoading === action}
                      className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-semibold text-foreground transition hover:bg-muted/30 hover:border-ring disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {actionLoading === action
                        ? "Working..."
                        : action
                            .replaceAll("_", " ")
                            .toLowerCase()
                            .replace(/\b\w/g, (char) => char.toUpperCase())}
                    </button>
                  ))}
                </div>
              )}
            </SectionCard>
          </>
        ) : null}
          </div>
        }
        timelineAside={
          !loading && !error && delivery ? (
            <SectionCard
              title="Action history"
              description="Delivery lifecycle changes are recorded from the backend service layer."
            >
              {timeline.length === 0 ? (
                <EmptyState
                  title="No delivery audit events"
                  description="This record does not have any timeline entries yet."
                />
              ) : (
                <div className="space-y-3">
                  {timeline.map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-xl border border-border bg-muted/50 px-4 py-3"
                    >
                      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {entry.action_type}
                      </div>
                      <div className="mt-1 text-sm text-foreground">
                        {summarizeAudit(entry)}
                      </div>
                      <div className="mt-2 text-xs text-muted-foreground">
                        {formatDateTime(entry.created_at)} · {entry.performed_by_username || "System"}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          ) : null
        }
      />
    </ERPPageShell>
  );
}
