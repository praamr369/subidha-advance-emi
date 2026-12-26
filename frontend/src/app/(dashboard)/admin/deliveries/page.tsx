"use client";
import { useQuery } from "@tanstack/react-query";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import EmptyState from "@/components/feedback/EmptyState";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import { CustomerIntelligenceTrigger } from "@/components/customer-intelligence/CustomerIntelligenceTrigger";
import ReturnedAssetReleaseButton from "@/components/customer-intelligence/ReturnedAssetReleaseButton";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { RegistryPageShell } from "@/components/layout/page-shells";
import {
  buildAdminBillingDocumentRoute,
  buildAdminBillingRegisterRoute,
  buildAdminReconciliationRoute,
} from "@/lib/route-builders";
import { ROUTES } from "@/lib/routes";
import {
  checkDeliveryEligibility,
  createAdminDelivery,
  getAdminDeliverySourceDirectSalePrefill,
  getAdminDeliverySourceSubscriptionPrefill,
  getPhasedReleaseQueue,
  listAdminDeliveries,
  listAdminDeliverySourceDirectSales,
  listAdminDeliverySourceSubscriptions,
  markDirectSaleDeliveryCaseDelivered,
  type DeliveryBucket,
  type DeliveryListResponse,
  type DeliveryRecord,
  type DeliverySourceDirectSale,
  type DeliveryStatus,
  type DeliverySourceSubscription,
  type PhasedReleaseLane,
  type SubscriptionPlanType,
  type SubscriptionDeliveryProgress,
} from "@/services/deliveries";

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
    // Phase 2: blocked delivery styling — prominent orange-red for visibility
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
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

const DEPOSIT_INR = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export default function AdminDeliveriesPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryString = searchParams.toString();

  const initialQ = (searchParams.get("q") || "").trim();
  const initialStatus = (searchParams.get("status") || "").trim().toUpperCase() as
    | DeliveryStatus
    | "";
  const initialBucket = (searchParams.get("bucket") || "").trim().toUpperCase() as DeliveryBucket;
  const initialCustomer = (searchParams.get("customer") || "").trim();
  const initialSubscription = (searchParams.get("subscription") || "").trim();
  const initialPortfolio = (searchParams.get("portfolio") || "").trim().toUpperCase();
  const initialBatch = (searchParams.get("batch") || "").trim();
  const initialDateFrom = (searchParams.get("date_from") || "").trim();
  const initialDateTo = (searchParams.get("date_to") || "").trim();

  const [rows, setRows] = useState<DeliveryRecord[]>([]);
  const [summary, setSummary] = useState<DeliveryListResponse["summary"]>({
    total: 0,
    pending: 0,
    scheduled: 0,
    in_transit: 0,
    dispatched: 0,
    out_for_delivery: 0,
    delivered: 0,
    failed: 0,
    cancelled: 0,
    return_requested: 0,
    returned: 0,
  });
  const [count, setCount] = useState(0);
  const [errorState, setErrorState] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [qInput, setQInput] = useState(initialQ);
  const [statusInput, setStatusInput] = useState<DeliveryStatus | "">(initialStatus);
  const [bucketInput, setBucketInput] = useState<DeliveryBucket>(initialBucket || "");
  const [customerInput, setCustomerInput] = useState(initialCustomer);
  const [subscriptionInput, setSubscriptionInput] = useState(initialSubscription);
  const [batchInput, setBatchInput] = useState(initialBatch);
  const [dateFromInput, setDateFromInput] = useState(initialDateFrom);
  const [dateToInput, setDateToInput] = useState(initialDateTo);

  const [createSubscriptionId, setCreateSubscriptionId] = useState(initialSubscription);
  const [createPortfolio, setCreatePortfolio] = useState<
    "ADVANCE_EMI" | "RENT" | "LEASE" | "DIRECT_SALE"
  >(
    initialPortfolio === "RENT" || initialPortfolio === "LEASE" || initialPortfolio === "DIRECT_SALE"
      ? (initialPortfolio as "RENT" | "LEASE" | "DIRECT_SALE")
      : "ADVANCE_EMI"
  );
  const [createStatus, setCreateStatus] = useState<"PENDING" | "SCHEDULED">("PENDING");
  const [createScheduledDate, setCreateScheduledDate] = useState("");
  const [createReceiverName, setCreateReceiverName] = useState("");
  const [createReceiverPhone, setCreateReceiverPhone] = useState("");
  const [createAddress, setCreateAddress] = useState("");
  const [createNotes, setCreateNotes] = useState("");
  const [createVanNumber, setCreateVanNumber] = useState("");
  const [createTransportBoyName, setCreateTransportBoyName] = useState("");
  const [createTransportBoyPhone, setCreateTransportBoyPhone] = useState("");
  const [createVanFare, setCreateVanFare] = useState("");
  const [createTransportNotes, setCreateTransportNotes] = useState("");
  const [creating, setCreating] = useState(false);
  const [adminOverride, setAdminOverride] = useState(false);
  const [adminOverrideReason, setAdminOverrideReason] = useState("");
  const [eligibility, setEligibility] = useState<{
    eligible: boolean;
    reason: string;
    paid_emi_count: number;
    total_emi_count: number;
    paid_ratio: string;
    is_winner: boolean;
    is_completed: boolean;
    gate?: string;
    plan_type?: string;
    deposit_due?: string;
    deposit_collected?: string;
  } | null>(null);
  const [eligibilityLoading, setEligibilityLoading] = useState(false);
  const [actingCaseId, setActingCaseId] = useState<number | null>(null);
  const [sourceQuery, setSourceQuery] = useState("");
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceResults, setSourceResults] = useState<DeliverySourceSubscription[]>([]);
  const [selectedSource, setSelectedSource] = useState<DeliverySourceSubscription | null>(null);
  const [sourceProgress, setSourceProgress] = useState<SubscriptionDeliveryProgress | null>(null);
  const [createBatchNumber, setCreateBatchNumber] = useState<number>(1);
  const [batchItemQuantities, setBatchItemQuantities] = useState<Record<number, number>>({});
  const [sourcePrefillLoading, setSourcePrefillLoading] = useState(false);

  const createSectionRef = useRef<HTMLDivElement | null>(null);
  const [dsSourceQuery, setDsSourceQuery] = useState("");
  const [dsSourceLoading, setDsSourceLoading] = useState(false);
  const [dsSourceError, setDsSourceError] = useState<string | null>(null);
  const [dsSourceResults, setDsSourceResults] = useState<DeliverySourceDirectSale[]>([]);
  const [selectedDsSource, setSelectedDsSource] = useState<DeliverySourceDirectSale | null>(null);
  const [dsPrefillLoading, setDsPrefillLoading] = useState(false);

  const [phasedQueueOpen, setPhasedQueueOpen] = useState(false);
  const [phasedBatchId, setPhasedBatchId] = useState("");
  const [phasedMinMonths, setPhasedMinMonths] = useState(10);
  const [phasedMaxMonths, setPhasedMaxMonths] = useState<"12" | "all">("12");
  const [phasedZeroArrears, setPhasedZeroArrears] = useState(true);
  const [phasedIncludeReleased, setPhasedIncludeReleased] = useState(false);
  const [phasedQuery, setPhasedQuery] = useState("");

  const phasedQueueQuery = useQuery({
    queryKey: [
      "admin-phased-release-queue",
      phasedBatchId,
      phasedMinMonths,
      phasedMaxMonths,
      phasedZeroArrears,
      phasedIncludeReleased,
      phasedQuery,
    ],
    queryFn: () =>
      getPhasedReleaseQueue({
        batch_id: phasedBatchId || null,
        min_paid_months: phasedMinMonths,
        max_paid_months: phasedMaxMonths === "all" ? "all" : Number(phasedMaxMonths),
        zero_arrears_only: phasedZeroArrears,
        include_released: phasedIncludeReleased,
        q: phasedQuery,
        limit: 150,
      }),
    enabled: phasedQueueOpen,
  });

  function phasedLaneBadge(lane: PhasedReleaseLane): { label: string; cls: string } {
    switch (lane) {
      case "SFEMI_BENEFICIARY":
        return {
          label: "SFEMI Beneficiary",
          cls: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200",
        };
      case "TENURE_COMPLETED":
        return {
          label: "Tenure Completed",
          cls: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200",
        };
      case "PHASED_RELEASE_WINDOW":
        return {
          label: "M10–12 Phased Eligible",
          cls: "border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200",
        };
      case "ARREARS_HOLD":
        return {
          label: "Arrears Hold",
          cls: "border-red-300 bg-red-50 text-red-800 dark:border-red-700 dark:bg-red-950/60 dark:text-red-200",
        };
      case "ALREADY_RELEASED":
        return {
          label: "Already Released",
          cls: "border-border bg-muted text-foreground",
        };
      default:
        return {
          label: "Below Window",
          cls: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200",
        };
    }
  }

  useEffect(() => {
    setQInput(initialQ);
    setStatusInput(initialStatus);
    setBucketInput(initialBucket || "");
    setCustomerInput(initialCustomer);
    setSubscriptionInput(initialSubscription);
    setBatchInput(initialBatch);
    setDateFromInput(initialDateFrom);
    setDateToInput(initialDateTo);
    setCreateSubscriptionId(initialSubscription);
    setCreatePortfolio(
      initialPortfolio === "RENT" || initialPortfolio === "LEASE" || initialPortfolio === "DIRECT_SALE"
        ? (initialPortfolio as "RENT" | "LEASE" | "DIRECT_SALE")
        : "ADVANCE_EMI"
    );
  }, [
    initialBatch,
    initialBucket,
    initialCustomer,
    initialDateFrom,
    initialDateTo,
    initialQ,
    initialStatus,
    initialSubscription,
    initialPortfolio,
  ]);

  function portfolioToPlanType(
    portfolio: "ADVANCE_EMI" | "RENT" | "LEASE" | "DIRECT_SALE"
  ): SubscriptionPlanType | null {
    if (portfolio === "DIRECT_SALE") return null;
    if (portfolio === "ADVANCE_EMI") return "EMI";
    return portfolio;
  }

  const createPlanType = portfolioToPlanType(createPortfolio);

  const activeSelectedDelivery = selectedSource?.delivery_summary?.is_active_delivery
    ? selectedSource.delivery_summary
    : null;

  async function runDsSourceSearch(input: string) {
    const trimmed = input.trim();
    if (!trimmed) {
      setDsSourceResults([]);
      setDsSourceError(null);
      return;
    }

    try {
      setDsSourceLoading(true);
      setDsSourceError(null);
      const payload = await listAdminDeliverySourceDirectSales({ q: trimmed, limit: 20 });
      setDsSourceResults(payload.results);
    } catch (err) {
      setDsSourceResults([]);
      setDsSourceError(toErrorMessage(err, "Unable to search direct sales for delivery tracking."));
    } finally {
      setDsSourceLoading(false);
    }
  }

  async function runSourceSearch(input: string) {
    const trimmed = input.trim();
    if (!trimmed) {
      setSourceResults([]);
      setSourceError(null);
      return;
    }

    try {
      setSourceLoading(true);
      setSourceError(null);
      const payload = await listAdminDeliverySourceSubscriptions({
        q: trimmed,
        plan_type: createPlanType || undefined,
        limit: 20,
      });
      setSourceResults(payload.results);
    } catch (err) {
      setSourceResults([]);
      setSourceError(toErrorMessage(err, "Unable to search subscriptions for delivery creation."));
    } finally {
      setSourceLoading(false);
    }
  }

  const prefillFromSubscriptionId = useCallback(async (subscriptionId: number | string) => {
    const raw = String(subscriptionId).trim();
    if (!raw) return;

    try {
      setSourcePrefillLoading(true);
      setSourceError(null);
      const payload = await getAdminDeliverySourceSubscriptionPrefill(raw);
      setSelectedSource(payload.source);
      setSourceProgress(payload.progress || null);
      setCreateSubscriptionId(String(payload.source.id));
      setCreateReceiverName(payload.defaults.receiver_name || "");
      setCreateReceiverPhone(payload.defaults.receiver_phone || "");
      setCreateAddress(payload.defaults.delivery_address_snapshot || "");
      setCreateNotes(payload.defaults.notes || "");
      setCreateVanNumber(payload.defaults.van_number || "");
      setCreateTransportBoyName(payload.defaults.transport_boy_name || "");
      setCreateTransportBoyPhone(payload.defaults.transport_boy_phone || "");
      setCreateVanFare(payload.defaults.van_fare && Number(payload.defaults.van_fare) > 0 ? payload.defaults.van_fare : "");
      setCreateTransportNotes(payload.defaults.transport_notes || "");
      setCreateBatchNumber(payload.progress?.next_batch_number || 1);
      if (payload.progress?.items) {
        const initialQtys: Record<number, number> = {};
        for (const item of payload.progress.items) {
          // Preselect only what can move today. Unavailable lines stay on the
          // same contract and can be scheduled in a later delivery batch.
          initialQtys[item.product_id] = Math.min(
            item.remaining_quantity,
            Math.max(0, item.available_quantity ?? 0),
          );
        }
        setBatchItemQuantities(initialQtys);
      } else {
        setBatchItemQuantities({});
      }
      setEligibility(null);
      setAdminOverride(false);
      setAdminOverrideReason("");
      try {
        setEligibilityLoading(true);
        const elig = await checkDeliveryEligibility(Number(payload.source.id));
        setEligibility(elig);
      } catch {
        setEligibility(null);
      } finally {
        setEligibilityLoading(false);
      }
    } catch (err) {
      setSelectedSource(null);
      setEligibility(null);
      setSourceError(toErrorMessage(err, "Unable to load subscription delivery prefill."));
    } finally {
      setSourcePrefillLoading(false);
    }
  }, []);

  const prefillFromDirectSaleId = useCallback(async (saleId: number | string) => {
    const raw = String(saleId).trim();
    if (!raw) return;

    try {
      setDsPrefillLoading(true);
      setDsSourceError(null);
      const payload = await getAdminDeliverySourceDirectSalePrefill(raw);
      setSelectedDsSource(payload.source);
      setCreateReceiverName(payload.defaults.receiver_name || "");
      setCreateReceiverPhone(payload.defaults.receiver_phone || "");
      setCreateAddress(payload.defaults.delivery_address_snapshot || "");
      setCreateNotes(payload.defaults.notes || "");
      setCreateVanNumber(payload.defaults.van_number || "");
      setCreateTransportBoyName(payload.defaults.transport_boy_name || "");
      setCreateTransportBoyPhone(payload.defaults.transport_boy_phone || "");
      setCreateVanFare(payload.defaults.van_fare && Number(payload.defaults.van_fare) > 0 ? payload.defaults.van_fare : "");
      setCreateTransportNotes(payload.defaults.transport_notes || "");
    } catch (err) {
      setSelectedDsSource(null);
      setDsSourceError(toErrorMessage(err, "Unable to load direct-sale delivery preview."));
    } finally {
      setDsPrefillLoading(false);
    }
  }, []);

  useEffect(() => {
    if ((searchParams.get("mode") || "").trim().toLowerCase() !== "create") return;
    requestAnimationFrame(() => {
      createSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, [searchParams]);

  useEffect(() => {
    if (!initialSubscription.trim()) return;
    if (createPortfolio === "DIRECT_SALE") return;
    void prefillFromSubscriptionId(initialSubscription.trim());
  }, [createPortfolio, initialSubscription, prefillFromSubscriptionId]);

  const rqQuery = useQuery({
    queryKey: ['adminDeliveries', initialQ, initialStatus, initialBucket, initialCustomer, initialSubscription, initialBatch, initialDateFrom, initialDateTo],
    queryFn: () => listAdminDeliveries({
      q: initialQ || undefined,
      status: initialStatus || undefined,
      bucket: initialBucket || undefined,
      customer: initialCustomer || undefined,
      subscription: initialSubscription || undefined,
      batch: initialBatch || undefined,
      date_from: initialDateFrom || undefined,
      date_to: initialDateTo || undefined,
    }),
  });

  const loading = rqQuery.isLoading;
  const refreshing = rqQuery.isFetching && !rqQuery.isLoading;
  const error = errorState || (rqQuery.error ? toErrorMessage(rqQuery.error, "Failed to load deliveries.") : null);

  const loadPage = useCallback(async () => {
    setErrorState(null);
    await rqQuery.refetch();
  }, [rqQuery]);

  useEffect(() => {
    if (rqQuery.data) {
      setRows(rqQuery.data.results);
      setSummary(rqQuery.data.summary);
      setCount(rqQuery.data.count);
      setErrorState(null);
    } else if (rqQuery.error) {
      setRows([]);
      setCount(0);
    }
  }, [rqQuery.data, rqQuery.error]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = new URLSearchParams();
    if (qInput.trim()) next.set("q", qInput.trim());
    if (statusInput) next.set("status", statusInput);
    if (bucketInput) next.set("bucket", bucketInput);
    if (customerInput.trim()) next.set("customer", customerInput.trim());
    if (subscriptionInput.trim()) next.set("subscription", subscriptionInput.trim());
    if (batchInput.trim()) next.set("batch", batchInput.trim());
    if (dateFromInput) next.set("date_from", dateFromInput);
    if (dateToInput) next.set("date_to", dateToInput);
    const nextQuery = next.toString();
    router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname);
  }

  function clearFilters() {
    setQInput("");
    setStatusInput("");
    setBucketInput("");
    setCustomerInput("");
    setSubscriptionInput("");
    setBatchInput("");
    setDateFromInput("");
    setDateToInput("");
    router.replace(pathname);
  }

  async function handleCreateDelivery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createPortfolio === "DIRECT_SALE") {
      if (!selectedDsSource?.id) {
        setErrorState("Select a direct sale source before syncing delivery desk tracking.");
        return;
      }

      try {
        setCreating(true);
        setMessage(null);
        setErrorState(null);

        const created = await createAdminDelivery({ direct_sale: selectedDsSource.id });
        const deskId = created.service_case_id ?? created.id;
        setMessage(
          `Direct-sale delivery desk row synced (${created.case_no?.trim() ? created.case_no : `CASE-${deskId}`}).`
        );
        setCreateNotes("");
        await loadPage();
        router.push(`/admin/deliveries/direct-sale-cases/${deskId}${queryString ? `?${queryString}` : ""}`);
      } catch (err) {
        setErrorState(toErrorMessage(err, "Failed to sync direct-sale delivery desk row."));
      } finally {
        setCreating(false);
      }
      return;
    }
    if (!createSubscriptionId.trim()) {
      setErrorState("Subscription id is required to create a delivery.");
      return;
    }
    if (activeSelectedDelivery && !sourceProgress?.has_remaining) {
      setErrorState(
        `An active delivery already exists for this subscription (${activeSelectedDelivery.delivery_reference}). Complete or cancel the active delivery before creating a new one.`
      );
      return;
    }

    let batchItemsPayload:
      | { product_id: number; quantity: number; contract_item_id?: number | null; notes?: string }[]
      | undefined = undefined;

    if (sourceProgress && sourceProgress.is_multi_item) {
      const selectedItems = Object.entries(batchItemQuantities)
        .filter(([, qty]) => Number(qty) > 0)
        .map(([productIdStr, qty]) => {
          const pid = Number(productIdStr);
          const progItem = sourceProgress.items.find((i) => i.product_id === pid);
          return {
            product_id: pid,
            quantity: Number(qty),
            contract_item_id: progItem?.contract_item_id ?? null,
          };
        });

      if (selectedItems.length === 0) {
        setErrorState("Please specify at least 1 item quantity to schedule in this delivery batch.");
        return;
      }
      batchItemsPayload = selectedItems;
    }

    try {
      setCreating(true);
      setMessage(null);
      setErrorState(null);

      const created = await createAdminDelivery({
        subscription: Number(createSubscriptionId),
        status: createStatus,
        scheduled_date: createScheduledDate || null,
        receiver_name: createReceiverName.trim() || undefined,
        receiver_phone: createReceiverPhone.trim() || undefined,
        delivery_address_snapshot: createAddress.trim() || undefined,
        notes: createNotes.trim() || undefined,
        van_number: createVanNumber.trim() || undefined,
        transport_boy_name: createTransportBoyName.trim() || undefined,
        transport_boy_phone: createTransportBoyPhone.trim() || undefined,
        van_fare: createVanFare.trim() ? Number(createVanFare).toFixed(2) : undefined,
        transport_notes: createTransportNotes.trim() || undefined,
        admin_override: adminOverride || undefined,
        admin_override_reason: adminOverrideReason.trim() || undefined,
        batch_number: createBatchNumber,
        items: batchItemsPayload,
      });

      setMessage(`Delivery ${created.delivery_reference} created successfully.`);
      setCreateNotes("");
      if (createStatus === "PENDING") setCreateScheduledDate("");
      await loadPage();
      router.push(`/admin/deliveries/${created.id}${queryString ? `?${queryString}` : ""}`);
    } catch (err) {
      setErrorState(toErrorMessage(err, "Failed to create delivery."));
    } finally {
      setCreating(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="Delivery"
      title="Deliveries"
      subtitle="Create, track, and transition subscription-linked delivery records while keeping fulfillment summary and audit history consistent."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Fulfillment", href: ROUTES.admin.deliveries },
        { label: "Deliveries" },
      ]}
      actions={[
        {
          href: ROUTES.admin.subscriptions,
          label: "Subscription Register",
          variant: "secondary",
        },
        {
          href: ROUTES.admin.collections,
          label: "Collections Workspace",
          variant: "secondary",
        },
        {
          href: buildAdminReconciliationRoute({ flagged: true }),
          label: "Flagged Reconciliation",
          variant: "ghost",
        },
      ]}
      statusBadge={{ label: "Internal Delivery Control", tone: "info" }}
      stats={[
        { label: "Pending / Scheduled", value: loading ? "—" : summary.pending + summary.scheduled, tone: !loading && (summary.pending + summary.scheduled) > 0 ? "warning" : "success" },
        { label: "In Transit", value: loading ? "—" : summary.in_transit + summary.dispatched + summary.out_for_delivery, tone: !loading && (summary.in_transit + summary.dispatched + summary.out_for_delivery) > 0 ? "info" : "default" },
        { label: "Delivered", value: loading ? "—" : summary.delivered, tone: "success" },
        { label: "Returns / Failed", value: loading ? "—" : summary.return_requested + summary.returned + summary.failed, tone: !loading && (summary.return_requested + summary.returned + summary.failed) > 0 ? "warning" : "success" },
      ]}
    >
      <RegistryPageShell
        header={
          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div
              className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground sm:text-sm"
              aria-label="Delivery register snapshot"
            >
              <span>
                Visible: <span className="font-semibold tabular-nums text-foreground">{count}</span>
              </span>
              <span>
                Pending:{" "}
                <span className="font-semibold tabular-nums text-foreground">
                  {summary.pending + summary.scheduled}
                </span>
              </span>
              <span>
                In transit:{" "}
                <span className="font-semibold tabular-nums text-foreground">{summary.in_transit}</span>
              </span>
              <span>
                Delivered:{" "}
                <span className="font-semibold tabular-nums text-foreground">{summary.delivered}</span>
              </span>
              <span>
                Returns:{" "}
                <span className="font-semibold tabular-nums text-foreground">
                  {summary.return_requested + summary.returned}
                </span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadPage()}
              disabled={loading || refreshing}
              className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        }
        register={
        <div className="flex flex-col gap-6">
        {loading ? <LoadingBlock label="Loading delivery workspace..." /> : null}

        {!loading && error ? (
          <ErrorState
            title="Unable to load deliveries"
            description={error}
            onRetry={() => void loadPage()}
          />
        ) : null}

        {message ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {message}
          </div>
        ) : null}

        <div className="order-0">
          <SectionCard
            title="SFEMI Phased Release Queue (Months 10–12)"
            description="Read-only operational queue for 90+ member SFEMI batches. Separates SFEMI Beneficiaries, completed tenures, and regular non-selected accounts ready for Admin-approved gradual release based on payment posture and zero arrears. Does not alter any EMI or waiver math."
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPhasedQueueOpen((prev) => !prev)}
                  className="inline-flex h-9 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90"
                >
                  {phasedQueueOpen ? "Hide Phased Release Queue" : "Open Phased Release Queue (M10–12)"}
                </button>
                <Link
                  href={ROUTES.admin.controlPolicies}
                  className="inline-flex h-9 items-center justify-center rounded-xl border border-border bg-background px-3.5 text-sm font-medium text-foreground transition hover:bg-muted"
                >
                  Review / Sync Live Policies
                </Link>
              </div>
              <span className="text-xs font-medium text-muted-foreground">
                Immediate delivery lane: Direct Sale / Hire-Purchase (70%–80% upfront)
              </span>
            </div>

            {phasedQueueOpen ? (
              <div className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 dark:border-emerald-800 dark:bg-emerald-950/40">
                    <div className="text-xs font-medium text-emerald-800 dark:text-emerald-200">SFEMI Beneficiaries Ready</div>
                    <div className="mt-1 text-xl font-semibold tabular-nums text-emerald-950 dark:text-emerald-100">
                      {phasedQueueQuery.data?.summary.beneficiary_ready_count ?? "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 dark:border-sky-800 dark:bg-sky-950/40">
                    <div className="text-xs font-medium text-sky-800 dark:text-sky-200">Tenure Completed Ready</div>
                    <div className="mt-1 text-xl font-semibold tabular-nums text-sky-950 dark:text-sky-100">
                      {phasedQueueQuery.data?.summary.completed_ready_count ?? "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-800 dark:bg-indigo-950/40">
                    <div className="text-xs font-medium text-indigo-800 dark:text-indigo-200">M10–12 Clean Candidates</div>
                    <div className="mt-1 text-xl font-semibold tabular-nums text-indigo-950 dark:text-indigo-100">
                      {phasedQueueQuery.data?.summary.phased_candidate_count ?? "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-red-200 bg-red-50/70 p-3 dark:border-red-800 dark:bg-red-950/40">
                    <div className="text-xs font-medium text-red-800 dark:text-red-200">Held (Overdue Arrears)</div>
                    <div className="mt-1 text-xl font-semibold tabular-nums text-red-950 dark:text-red-100">
                      {phasedQueueQuery.data?.summary.arrears_held_count ?? "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <div className="text-xs font-medium text-muted-foreground">Already Delivered</div>
                    <div className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                      {phasedQueueQuery.data?.summary.already_delivered_count ?? "—"}
                    </div>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-5">
                  <select
                    value={phasedBatchId}
                    onChange={(event) => setPhasedBatchId(event.target.value)}
                    aria-label="Filter phased release by SFEMI batch"
                    className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                  >
                    <option value="">All SFEMI batches</option>
                    {(phasedQueueQuery.data?.batches ?? []).map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.batch_code} ({b.duration_months}m · {b.status})
                      </option>
                    ))}
                  </select>
                  <select
                    value={String(phasedMinMonths)}
                    onChange={(event) => setPhasedMinMonths(Number(event.target.value))}
                    aria-label="Minimum paid EMI months"
                    className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                  >
                    <option value="9">Min 9 paid months</option>
                    <option value="10">Min 10 paid months</option>
                    <option value="11">Min 11 paid months</option>
                    <option value="12">Min 12 paid months</option>
                  </select>
                  <select
                    value={phasedMaxMonths}
                    onChange={(event) => setPhasedMaxMonths(event.target.value as "12" | "all")}
                    aria-label="Maximum paid EMI months"
                    className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                  >
                    <option value="12">Up to Month 12</option>
                    <option value="all">Up to full tenure</option>
                  </select>
                  <input
                    value={phasedQuery}
                    onChange={(event) => setPhasedQuery(event.target.value)}
                    placeholder="Search name, phone, SFEMI ID, product"
                    className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
                  <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-foreground">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={phasedZeroArrears}
                        onChange={(event) => setPhasedZeroArrears(event.target.checked)}
                        className="h-4 w-4 rounded border-border"
                      />
                      Zero arrears only
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={phasedIncludeReleased}
                        onChange={(event) => setPhasedIncludeReleased(event.target.checked)}
                        className="h-4 w-4 rounded border-border"
                      />
                      Show released
                    </label>
                  </div>
                </div>

                {phasedQueueQuery.isLoading ? (
                  <LoadingBlock label="Loading SFEMI phased release queue..." />
                ) : phasedQueueQuery.error ? (
                  <ErrorState
                    title="Unable to load phased release queue"
                    description={toErrorMessage(phasedQueueQuery.error, "Failed to load queue.")}
                    onRetry={() => void phasedQueueQuery.refetch()}
                  />
                ) : (phasedQueueQuery.data?.results.length ?? 0) === 0 ? (
                  <EmptyState
                    title="No SFEMI accounts match this phased release filter"
                    description="Try lowering minimum paid months, choosing another batch, or unchecking Zero arrears only to inspect held accounts."
                  />
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="min-w-full divide-y divide-border text-sm">
                      <thead className="bg-muted/60 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2.5">SFEMI ID / Batch</th>
                          <th className="px-3 py-2.5">Customer & KYC</th>
                          <th className="px-3 py-2.5">Product</th>
                          <th className="px-3 py-2.5">EMIs & Posture</th>
                          <th className="px-3 py-2.5">Release Lane</th>
                          <th className="px-3 py-2.5 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border bg-card">
                        {(phasedQueueQuery.data?.results ?? []).map((row) => {
                          const badge = phasedLaneBadge(row.release_lane);
                          return (
                            <tr key={row.subscription_id} className="hover:bg-muted/30">
                              <td className="px-3 py-2.5 align-top">
                                <div className="font-mono font-semibold text-foreground">
                                  {row.sfemi_id_number ? `ID ${row.sfemi_id_number}` : `SUB-${row.subscription_id}`}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                  {row.batch_code || "No batch"}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 align-top">
                                <div className="font-medium text-foreground">{row.customer_name || "—"}</div>
                                <div className="text-xs text-muted-foreground">
                                  {row.customer_phone || "—"} ·{" "}
                                  <span
                                    className={
                                      row.kyc_verified
                                        ? "font-medium text-emerald-700 dark:text-emerald-300"
                                        : "font-medium text-amber-700 dark:text-amber-300"
                                    }
                                  >
                                    {row.kyc_verified ? "KYC Verified" : "KYC Pending"}
                                  </span>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 align-top">
                                <div className="text-foreground">{row.product_name || "—"}</div>
                                <div className="text-xs text-muted-foreground">
                                  {row.subscription_number || row.contract_reference || `#${row.subscription_id}`}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 align-top">
                                <div className="font-medium tabular-nums text-foreground">
                                  {row.paid_emi_count}/{row.total_emi_count} paid ({row.paid_ratio_pct}%)
                                  {row.waived_emi_count > 0 ? ` · ${row.waived_emi_count} waived` : ""}
                                </div>
                                <div
                                  className={
                                    row.overdue_emi_count === 0
                                      ? "text-xs font-medium text-emerald-700 dark:text-emerald-300"
                                      : "text-xs font-medium text-red-700 dark:text-red-300"
                                  }
                                >
                                  {row.overdue_emi_count === 0
                                    ? "Clean on-time (0 arrears)"
                                    : `${row.overdue_emi_count} overdue EMI(s)`}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 align-top">
                                <span
                                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.cls}`}
                                >
                                  {badge.label}
                                </span>
                                {row.latest_delivery_status ? (
                                  <div className="mt-1 text-xs text-muted-foreground">
                                    Delivery: {row.latest_delivery_status}
                                  </div>
                                ) : null}
                              </td>
                              <td className="px-3 py-2.5 text-right align-top">
                                {row.has_delivered || row.has_open_delivery ? (
                                  row.latest_delivery_id ? (
                                    <Link
                                      href={`/admin/deliveries/${row.latest_delivery_id}`}
                                      className="inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted"
                                    >
                                      View Delivery
                                    </Link>
                                  ) : (
                                    <span className="text-xs text-muted-foreground">Released</span>
                                  )
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCreatePortfolio("ADVANCE_EMI");
                                      void prefillFromSubscriptionId(row.subscription_id);
                                      createSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                                    }}
                                    className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
                                  >
                                    Prepare Delivery
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                      <span>
                        Showing {phasedQueueQuery.data?.results.length ?? 0} of{" "}
                        {phasedQueueQuery.data?.total_matched ?? 0} matched SFEMI accounts.
                      </span>
                      <span>{phasedQueueQuery.data?.safety_contract}</span>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </SectionCard>
        </div>

        <div className="order-1">
          <SectionCard
            title="Filters"
            description="Keep the list shareable and reload-safe for handoff from subscriptions, customers, or batch operations."
          >
            <form className="grid gap-4 lg:grid-cols-4" onSubmit={applyFilters}>
            <input
              value={qInput}
              onChange={(event) => setQInput(event.target.value)}
              placeholder="Search reference, customer, phone, sale no., invoice no."
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            />
            <select
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value as DeliveryStatus | "")}
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="">All statuses</option>
              <option value="PENDING">Pending</option>
              <option value="SCHEDULED">Scheduled</option>
              <option value="BLOCKED_STOCK_UNAVAILABLE">Blocked – Stock Unavailable</option>
              <option value="DISPATCHED">Dispatched</option>
              <option value="OUT_FOR_DELIVERY">Out for delivery</option>
              <option value="DELIVERED">Delivered</option>
              <option value="FAILED">Failed</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="RETURN_REQUESTED">Return requested</option>
              <option value="RETURNED">Returned</option>
            </select>
            <select
              value={bucketInput}
              onChange={(event) => setBucketInput(event.target.value as DeliveryBucket)}
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="">All delivery buckets</option>
              <option value="PENDING">Open / pending</option>
              <option value="READY_DISPATCH">Ready for dispatch</option>
              <option value="DELIVERED">Delivered only</option>
            </select>
            <input
              value={customerInput}
              onChange={(event) => setCustomerInput(event.target.value)}
              placeholder="Customer ID"
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            />
            <input
              value={subscriptionInput}
              onChange={(event) => setSubscriptionInput(event.target.value)}
              placeholder="Subscription ID"
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            />
            <input
              value={batchInput}
              onChange={(event) => setBatchInput(event.target.value)}
              placeholder="Batch ID"
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            />
            <input
              type="date"
              value={dateFromInput}
              onChange={(event) => setDateFromInput(event.target.value)}
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            />
            <input
              type="date"
              value={dateToInput}
              onChange={(event) => setDateToInput(event.target.value)}
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
            />
            <div className="lg:col-span-4 flex flex-wrap gap-3">
              <button
                type="submit"
                className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground"
              >
                Apply Filters
              </button>
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground"
              >
                Clear
              </button>
            </div>
            </form>
          </SectionCard>
        </div>

        <div ref={createSectionRef} className="scroll-mt-28 order-3">
        <SectionCard
          title="Create Delivery"
          description="Subscribe Advance EMI / Rent / Lease deliveries on SubscriptionDelivery, or sync retail desk tracking for direct-sale deliveries that already require fulfillment."
        >
          <form className="grid gap-4" onSubmit={handleCreateDelivery}>
            <div className="grid gap-4 lg:grid-cols-3">
              <label className="grid gap-2">
                <span className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Portfolio
                </span>
                <select
                  value={createPortfolio}
                  onChange={(event) => {
                    const next = event.target.value as typeof createPortfolio;
                    setCreatePortfolio(next);
                    setSelectedSource(null);
                    setSourceResults([]);
                    setSourceQuery("");
                    setSourceError(null);
                    setSelectedDsSource(null);
                    setDsSourceResults([]);
                    setDsSourceQuery("");
                    setDsSourceError(null);
                    setCreateSubscriptionId("");
                    setCreateReceiverName("");
                    setCreateReceiverPhone("");
                    setCreateAddress("");
                    setCreateNotes("");
                  }}
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="ADVANCE_EMI">Advance EMI</option>
                  <option value="RENT">Rent</option>
                  <option value="LEASE">Lease</option>
                  <option value="DIRECT_SALE">Direct Sale</option>
                </select>
              </label>

              <label className="grid gap-2">
                <span className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Start status
                </span>
                <select
                  value={createStatus}
                  onChange={(event) => setCreateStatus(event.target.value as "PENDING" | "SCHEDULED")}
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                  disabled={createPortfolio === "DIRECT_SALE"}
                >
                  <option value="PENDING">Pending</option>
                  <option value="SCHEDULED">Scheduled</option>
                </select>
              </label>

              <label className="grid gap-2">
                <span className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Scheduled date
                </span>
                <input
                  type="date"
                  value={createScheduledDate}
                  onChange={(event) => setCreateScheduledDate(event.target.value)}
                  className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                  disabled={createPortfolio === "DIRECT_SALE" || createStatus !== "SCHEDULED"}
                />
              </label>
            </div>

            {createPortfolio === "DIRECT_SALE" ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <div className="text-sm font-semibold text-foreground">Search direct-sale sources</div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Finds delivery-required retail sales by sale number, invoice document no., customer phone/name, or id.
                  </p>
                  <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                    <input
                      value={dsSourceQuery}
                      onChange={(event) => setDsSourceQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void runDsSourceSearch(dsSourceQuery);
                        }
                      }}
                      placeholder="Search direct sales"
                      className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => void runDsSourceSearch(dsSourceQuery)}
                      disabled={dsSourceLoading}
                      className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-semibold text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {dsSourceLoading ? "Searching..." : "Search"}
                    </button>
                  </div>
                  {dsSourceError ? (
                    <div className="mt-3 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                      {dsSourceError}
                    </div>
                  ) : null}
                  {dsSourceResults.length > 0 ? (
                    <div className="mt-4 space-y-2">
                      {dsSourceResults.map((item) => {
                        const preview = item.delivery_preview;
                        return (
                          <button
                            type="button"
                            key={item.id}
                            onClick={() => void prefillFromDirectSaleId(item.id)}
                            className="w-full rounded-xl border border-border bg-card p-4 text-left transition hover:bg-muted/30 hover:border-ring"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-foreground">
                                  {item.sale_no || `Sale ${item.id}`}
                                  <span className="ml-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                                    Direct Sale
                                  </span>
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                  {item.customer_name_snapshot || "Customer"} · {item.customer_phone_snapshot || "—"}
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                  Invoice {item.invoice_document_no?.trim() ? item.invoice_document_no : "pending"} · Balance{" "}
                                  {item.balance_total ?? "—"}
                                </div>
                              </div>
                              <div className="text-right text-xs text-muted-foreground">
                                <div>{item.status}</div>
                                {preview ? (
                                  <div className={preview.phase_code === "READY_FOR_DELIVERY" ? "text-emerald-700" : ""}>
                                    {preview.phase_label}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mt-4 rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                      Results appear after search.
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <div className="text-sm font-semibold text-foreground">Preview & sync desk row</div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Runs the bridge sync so Operations sees one consolidated DIRECT_SALE_DELIVERY case without duplicating rows.
                  </p>

                  {dsPrefillLoading ? (
                    <div className="mt-4 rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                      Loading direct-sale preview…
                    </div>
                  ) : selectedDsSource ? (
                    <div className="mt-4 space-y-3">
                      <div className="rounded-xl border border-border bg-muted/50 p-4">
                        <div className="text-sm font-semibold text-foreground">
                          {selectedDsSource.sale_no || `Sale ${selectedDsSource.id}`}
                        </div>
                        <div className="mt-2 text-xs text-muted-foreground">
                          Invoice{" "}
                          {selectedDsSource.invoice_document_no?.trim()
                            ? selectedDsSource.invoice_document_no
                            : "pending"}{" "}
                          ({selectedDsSource.invoice_status || "—"})
                        </div>
                        <div className="mt-2 text-sm text-muted-foreground">
                          {selectedDsSource.customer_name_snapshot || "Customer"} ·{" "}
                          {selectedDsSource.customer_phone_snapshot || "—"}
                        </div>
                        <div className="mt-2 text-sm text-muted-foreground">
                          Balance {selectedDsSource.balance_total ?? "—"} · Received {selectedDsSource.received_total ?? "—"}
                        </div>
                        {selectedDsSource.delivery_preview ? (
                          <div className="mt-3 rounded-xl border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
                            <div className="font-semibold text-foreground">
                              {selectedDsSource.delivery_preview.phase_label}
                            </div>
                            <div className="mt-1">
                              Payment {selectedDsSource.delivery_preview.payment_state || "—"} · Invoice gate{" "}
                              {selectedDsSource.delivery_preview.invoice_state || "—"}
                              {selectedDsSource.delivery_preview.stock_blocked ? " · Stock gate" : ""}
                            </div>
                          </div>
                        ) : null}
                      </div>

                      <textarea
                        value={createNotes}
                        onChange={(event) => setCreateNotes(event.target.value)}
                        placeholder="Operational notes for service desk agents"
                        className="min-h-[96px] rounded-xl border border-border bg-background px-3 py-2 text-sm"
                      />

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          disabled={creating}
                          className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {creating ? "Syncing..." : "Sync delivery desk row"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDsSource(null);
                            setDsSourceResults([]);
                          }}
                          className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted"
                        >
                          Clear selection
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <Link className="font-semibold text-primary underline-offset-4 hover:underline" href={ROUTES.admin.billingDirectSaleWorkspace}>
                          Direct Sale workspace
                        </Link>
                        <Link className="font-semibold text-primary underline-offset-4 hover:underline" href={ROUTES.admin.billingDirectSales}>
                          Sales register
                        </Link>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                      Pick a sale from the search results to preview readiness before syncing.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <div className="text-sm font-semibold text-foreground">Select subscription source</div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Search by subscription id, customer phone/name, product, batch, or contract reference. Selecting a
                    subscription autofills receiver and address snapshots.
                  </p>

                  <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                    <input
                      value={sourceQuery}
                      onChange={(event) => setSourceQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void runSourceSearch(sourceQuery);
                        }
                      }}
                      placeholder="Search subscriptions for delivery"
                      className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => void runSourceSearch(sourceQuery)}
                      disabled={sourceLoading}
                      className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-semibold text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {sourceLoading ? "Searching..." : "Search"}
                    </button>
                  </div>

                  {sourceError ? (
                    <div className="mt-3 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                      {sourceError}
                    </div>
                  ) : null}

                  {sourceResults.length > 0 ? (
                    <div className="mt-4 space-y-2">
                      {sourceResults.map((item) => {
                        const summary = item.delivery_summary;
                        const hasActive = Boolean(summary?.is_active_delivery);
                        return (
                          <button
                            type="button"
                            key={item.id}
                            onClick={() => void prefillFromSubscriptionId(item.id)}
                            className="w-full rounded-xl border border-border bg-card p-4 text-left transition hover:bg-muted/30 hover:border-ring"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-foreground">
                                  {item.subscription_number || `SUB-${item.id}`}
                                  <span className="ml-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                                    {item.plan_type === "EMI" ? "Advance EMI" : item.plan_type}
                                  </span>
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                  {item.customer_name || "Customer"} · {item.customer_phone || "—"}
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                  {item.product_name || "Product"} {item.batch_code ? `· ${item.batch_code}` : ""}
                                  {typeof item.lucky_number === "number" ? ` · Lucky ${String(item.lucky_number).padStart(2, "0")}` : ""}
                                </div>
                              </div>
                              <div className="text-right text-xs text-muted-foreground">
                                <div>Fulfillment {item.fulfillment_status || "PENDING"}</div>
                                {summary ? (
                                  <div className={hasActive ? "text-amber-700" : ""}>
                                    Delivery {summary.status} · {summary.delivery_reference}
                                  </div>
                                ) : (
                                  <div>No delivery yet</div>
                                )}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="mt-4 rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                      Search results show up here.
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <div className="text-sm font-semibold text-foreground">Source preview & autofill</div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Review the source and adjust receiver/address fields before creating the delivery record.
                  </p>
                  {/* Phase 9E — readiness note: contract readiness is not evaluated here */}
                  <div className="mt-3 rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
                    <span className="font-medium">Contract readiness is evaluated on subscription detail.</span>
                    {" "}Backend readiness check remains authoritative.
                    {" "}No payment, receipt, journal, stock movement, or reconciliation record is created from this action area.
                    {selectedSource?.id ? (
                      <span>
                        {" "}
                        <Link
                          href={`/admin/subscriptions/${selectedSource.id}`}
                          className="font-semibold text-primary underline-offset-4 hover:underline"
                        >
                          View readiness details →
                        </Link>
                      </span>
                    ) : null}
                  </div>

                  {sourcePrefillLoading ? (
                    <div className="mt-4 rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                      Loading subscription prefill…
                    </div>
                  ) : selectedSource ? (
                    <div className="mt-4 space-y-3">
                      <div className="rounded-xl border border-border bg-muted/50 p-4">
                        <div className="text-sm font-semibold text-foreground">
                          {selectedSource.subscription_number || `SUB-${selectedSource.id}`}
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {selectedSource.plan_type === "EMI" ? "Advance EMI" : selectedSource.plan_type}
                          {selectedSource.contract_reference ? ` · Contract ${selectedSource.contract_reference}` : ""}
                        </div>
                        <div className="mt-2 text-sm text-muted-foreground">
                          {selectedSource.customer_name || "Customer"} · {selectedSource.customer_phone || "—"}
                        </div>
                        <div className="mt-1 text-sm text-muted-foreground">
                          {selectedSource.product_name || "Product"} {selectedSource.product_code ? `(${selectedSource.product_code})` : ""}
                        </div>
                        {activeSelectedDelivery ? (
                          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                            Active delivery exists: {activeSelectedDelivery.delivery_reference} ({activeSelectedDelivery.status}).{" "}
                            <Link
                              href={`/admin/deliveries/${activeSelectedDelivery.id}`}
                              className="font-semibold underline underline-offset-4"
                            >
                              Open delivery
                            </Link>
                          </div>
                        ) : null}
                      </div>

                      {sourceProgress && (
                        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center rounded-md bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground">
                                Batch #{createBatchNumber}
                              </span>
                              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                Item-Wise Partial Delivery
                              </span>
                            </div>
                            <div className="text-xs font-medium text-foreground">
                              Delivered: <span className="font-bold text-emerald-600">{sourceProgress.total_delivered}</span> / {sourceProgress.total_ordered} · Remaining: <span className="font-bold text-primary">{sourceProgress.total_remaining}</span>
                            </div>
                          </div>

                          <div className="overflow-x-auto rounded-lg border border-border bg-card">
                            <table className="w-full text-left text-xs">
                              <thead className="border-b border-border bg-muted/60 text-muted-foreground font-semibold">
                                <tr>
                                  <th className="p-2.5">Product Line Item</th>
                                  <th className="p-2.5 text-center">Ordered</th>
                                  <th className="p-2.5 text-center">Delivered</th>
                                  <th className="p-2.5 text-center">In Transit</th>
                                  <th className="p-2.5 text-center">Remaining</th>
                                  <th className="p-2.5 text-center">Available now</th>
                                  <th className="p-2.5 text-right font-bold text-primary">In This Batch</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-border">
                                {sourceProgress.items.map((it) => (
                                  <tr key={it.product_id} className="hover:bg-muted/30">
                                    <td className="p-2.5 font-medium text-foreground">
                                      {it.product_name}
                                      {it.product_code ? <span className="ml-1 text-muted-foreground text-[11px]">({it.product_code})</span> : null}
                                    </td>
                                    <td className="p-2.5 text-center">{it.ordered_quantity}</td>
                                    <td className="p-2.5 text-center font-medium text-emerald-600">{it.delivered_quantity}</td>
                                    <td className="p-2.5 text-center text-amber-600">{it.in_transit_quantity}</td>
                                    <td className="p-2.5 text-center font-bold">{it.remaining_quantity}</td>
                                    <td className={`p-2.5 text-center font-semibold ${it.available_quantity > 0 ? "text-emerald-600" : "text-amber-700"}`}>
                                      {Math.min(it.remaining_quantity, it.available_quantity ?? 0)}
                                      <div className="text-[10px] font-normal uppercase tracking-wide text-muted-foreground">
                                        {it.stock_status || "not available"}
                                      </div>
                                    </td>
                                    <td className="p-2.5 text-right">
                                      <input
                                        type="number"
                                        min="0"
                                        max={Math.min(it.remaining_quantity, it.available_quantity ?? 0)}
                                        value={batchItemQuantities[it.product_id] ?? 0}
                                        onChange={(e) => {
                                          const val = Math.max(0, Math.min(
                                            it.remaining_quantity,
                                            it.available_quantity ?? 0,
                                            Number(e.target.value) || 0,
                                          ));
                                          setBatchItemQuantities((prev) => ({
                                            ...prev,
                                            [it.product_id]: val,
                                          }));
                                        }}
                                        disabled={it.remaining_quantity === 0 || (it.available_quantity ?? 0) === 0}
                                        className="w-16 rounded border border-input bg-background px-2 py-1 text-right text-xs font-bold text-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
                                      />
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            Quantities are preselected from current availability. Unavailable items remain on the contract and can be scheduled in a later batch; stock ledger entries are posted per item at handover.
                          </div>
                        </div>
                      )}

                      <div className="grid gap-3 sm:grid-cols-2">
                        <input
                          value={createReceiverName}
                          onChange={(event) => setCreateReceiverName(event.target.value)}
                          placeholder="Receiver name"
                          className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                        />
                        <input
                          value={createReceiverPhone}
                          onChange={(event) => setCreateReceiverPhone(event.target.value)}
                          placeholder="Receiver phone"
                          className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                        />
                      </div>
                      <textarea
                        value={createAddress}
                        onChange={(event) => setCreateAddress(event.target.value)}
                        placeholder="Delivery address snapshot"
                        className="min-h-[96px] rounded-xl border border-border bg-background px-3 py-2 text-sm"
                      />
                      <textarea
                        value={createNotes}
                        onChange={(event) => setCreateNotes(event.target.value)}
                        placeholder="Operational notes"
                        className="min-h-[96px] rounded-xl border border-border bg-background px-3 py-2 text-sm"
                      />
                      <div className="rounded-xl border border-amber-300/60 bg-amber-50/40 p-3 dark:bg-amber-950/15 space-y-2">
                        <div className="text-xs font-semibold text-foreground">
                          Delivery Challan Transport &amp; Van Fare (Transport-Only · Off-Ledger)
                        </div>
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <input
                            value={createVanNumber}
                            onChange={(event) => setCreateVanNumber(event.target.value.toUpperCase())}
                            placeholder="Van / Vehicle No"
                            className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                          />
                          <input
                            value={createTransportBoyName}
                            onChange={(event) => setCreateTransportBoyName(event.target.value)}
                            placeholder="Transport Boy Name"
                            className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                          />
                          <input
                            value={createTransportBoyPhone}
                            onChange={(event) => setCreateTransportBoyPhone(event.target.value)}
                            placeholder="Transport Boy Phone"
                            className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                          />
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={createVanFare}
                            onChange={(event) => setCreateVanFare(event.target.value)}
                            placeholder="Van Fare ₹"
                            className="rounded-xl border border-border bg-background px-3 py-2 text-sm"
                          />
                        </div>
                        <input
                          value={createTransportNotes}
                          onChange={(event) => setCreateTransportNotes(event.target.value)}
                          placeholder="Transport notes (not posted to company account)"
                          className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                        />
                      </div>
                      {eligibilityLoading && (
                        <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
                          Checking delivery eligibility...
                        </div>
                      )}
                      {eligibility && (
                        <div
                          className={`rounded-xl border p-3 text-sm ${
                            eligibility.eligible
                              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                              : "border-amber-300 bg-amber-50 text-amber-900"
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-bold ${
                              eligibility.eligible
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-amber-200 text-amber-800"
                            }`}>
                              {eligibility.eligible ? "Eligible" : "Not Eligible"}
                            </span>
                            {eligibility.gate === "SECURITY_DEPOSIT" ? (
                              <span className="text-xs">
                                Deposit {DEPOSIT_INR.format(Number(eligibility.deposit_collected ?? 0))} of{" "}
                                {DEPOSIT_INR.format(Number(eligibility.deposit_due ?? 0))} collected
                              </span>
                            ) : (
                              <span className="text-xs">
                                {eligibility.paid_emi_count}/{eligibility.total_emi_count} EMIs paid
                                ({Math.round(Number(eligibility.paid_ratio) * 100)}%)
                              </span>
                            )}
                            {eligibility.is_winner && (
                              <span className="inline-flex rounded-full bg-yellow-100 border border-yellow-300 px-2 py-0.5 text-xs font-bold text-yellow-800">
                                Draw Winner
                              </span>
                            )}
                          </div>
                          <p className="mt-1.5 text-xs">{eligibility.reason}</p>
                          {!eligibility.eligible && (
                            <div className="mt-3 space-y-2 border-t border-amber-200 pt-3">
                              <label className="flex items-center gap-2 text-xs font-medium">
                                <input
                                  type="checkbox"
                                  checked={adminOverride}
                                  onChange={(e) => setAdminOverride(e.target.checked)}
                                  className="rounded border-amber-400"
                                />
                                Admin Override — force-release delivery
                              </label>
                              {adminOverride && (
                                <textarea
                                  value={adminOverrideReason}
                                  onChange={(e) => setAdminOverrideReason(e.target.value)}
                                  placeholder="Override reason (required)"
                                  className="w-full min-h-[64px] rounded-lg border border-red-300 bg-white px-3 py-2 text-xs text-red-900 placeholder:text-red-400"
                                />
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          disabled={
                            creating ||
                            (Boolean(activeSelectedDelivery) && !sourceProgress?.has_remaining) ||
                            (eligibility !== null && !eligibility.eligible && !adminOverride)
                          }
                          className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {creating
                            ? "Creating..."
                            : adminOverride
                            ? `Force-release delivery Batch #${createBatchNumber} (Admin Override)`
                            : `Schedule delivery Batch #${createBatchNumber}`}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedSource(null);
                            setCreateSubscriptionId("");
                            setEligibility(null);
                            setAdminOverride(false);
                            setAdminOverrideReason("");
                          }}
                          className="inline-flex h-10 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted"
                        >
                          Clear selection
                        </button>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Creating a delivery does not post payments or change EMI financial history. It only opens the controlled fulfillment workflow.
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
                      Select a subscription from the search results to see a preview and autofill defaults.
                    </div>
                  )}
                </div>
              </div>
            )}
          </form>
        </SectionCard>
        </div>

        <div className="order-2 space-y-6">
        {!loading && !error && rows.length === 0 ? (
          <EmptyState
            title="No deliveries found"
            description="No subscription deliveries or active direct-sale delivery cases match the current filters. Direct-sale rows appear when delivery is required and a Service Desk delivery case is open."
          />
        ) : null}

        {!loading && !error && rows.length > 0 ? (
          <SectionCard
            title="Delivery Register"
            description="Open a delivery detail page for safe metadata edits and explicit status transitions."
          >
            <div className="overflow-x-auto">
              <table className="min-w-full border-separate border-spacing-0">
                <thead>
                  <tr className="text-left">
                    {["Reference", "Source", "Customer", "Status", "Schedule", "Delivered", "Receiver", "Actions"].map((label) => (
                      <th
                        key={label}
                        className="border-b border-border px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={`${row.record_kind ?? "SUBSCRIPTION_DELIVERY"}-${row.id}`}
                      className="align-top"
                    >
                      <td className="border-b border-border px-4 py-3 text-sm">
                        <div className="font-medium text-foreground">{row.delivery_reference}</div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          Created {formatDateTime(row.created_at)}
                        </div>
                        {row.record_kind === "DIRECT_SALE_CASE" || row.record_kind === "DIRECT_SALE_DELIVERY" ? (
                          <div className="mt-2 inline-flex rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-sky-800">
                            Direct Sale
                          </div>
                        ) : null}
                      </td>
                      <td className="border-b border-border px-4 py-3 text-sm">
                        {row.record_kind === "DIRECT_SALE_CASE" || row.record_kind === "DIRECT_SALE_DELIVERY" ? (
                          <>
                            <div className="font-medium text-foreground">
                              {row.sale_no || `Sale #${row.direct_sale_id ?? row.id}`}
                            </div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {row.invoice_document_no ? `Invoice ${row.invoice_document_no}` : "Invoice pending"}
                              {row.product_name ? ` · ${row.product_name}` : ""}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="font-medium text-foreground">
                              {row.subscription_number || `SUB-${row.subscription_id ?? "—"}`}
                            </div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {row.product_name || "Unknown product"}
                              {row.batch_code ? ` · ${row.batch_code}` : ""}
                            </div>
                          </>
                        )}
                      </td>
                      <td className="border-b border-border px-4 py-3 text-sm">
                        <div className="font-medium text-foreground">
                          <CustomerIntelligenceTrigger
                            customerId={row.customer_id}
                            customerName={row.customer_name || "—"}
                            scope="admin"
                          />
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {row.customer_phone || "—"}
                        </div>
                      </td>
                      <td className="border-b border-border px-4 py-3 text-sm">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-medium ${statusTone(
                            row.status
                          )}`}
                        >
                          {row.status}
                        </span>
                        {row.admin_override && (
                          <span className="ml-1.5 inline-flex rounded-full border border-red-400 bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-800">
                            Admin Override
                          </span>
                        )}
                        {row.source_reversed ? (
                          <div className="mt-2 flex flex-wrap gap-2">
                            <span className="inline-flex rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-[11px] font-medium text-violet-800">
                              Source reversed
                            </span>
                            {row.return_pickup_required ? (
                              <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800">
                                Return pickup required
                              </span>
                            ) : null}
                            {row.return_pickup_completed ? (
                              <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800">
                                Return completed
                              </span>
                            ) : null}
                            {row.history_only ? (
                              <span className="inline-flex rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[11px] font-medium text-foreground">
                                History only
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                        <div className="mt-2 text-xs text-muted-foreground">
                          {row.record_kind === "DIRECT_SALE_CASE"
                            ? row.delivery_display || row.delivery_phase_label || row.payment_state || "—"
                            : `Fulfillment ${row.fulfillment_status || "PENDING"}`}
                        </div>
                        {row.record_kind === "DIRECT_SALE_CASE" || row.record_kind === "DIRECT_SALE_DELIVERY" ? (
                          <div className="mt-1 text-[11px] text-muted-foreground">
                            Payment {row.payment_state || "—"} · Invoice {row.invoice_state || "—"}
                          </div>
                        ) : null}
                        {row.record_kind !== "SUBSCRIPTION_DELIVERY" && row.service_desk_status ? (
                          <div className="mt-1 text-[11px] text-muted-foreground">
                            Desk {row.service_desk_status}
                          </div>
                        ) : null}
                        {row.record_kind !== "SUBSCRIPTION_DELIVERY" &&
                        (row.payment_state !== "PAID" || row.invoice_state !== "POSTED" || row.stock_state === "STOCK_BLOCKED") ? (
                          <div className="mt-1 text-[11px] font-medium text-amber-700">
                            Blocked: {[
                              row.payment_state !== "PAID" ? "payment due" : null,
                              row.invoice_state !== "POSTED" ? "invoice pending" : null,
                              row.stock_state === "STOCK_BLOCKED" ? "stock outstanding" : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        ) : null}
                      </td>
                      <td className="border-b border-border px-4 py-3 text-sm">
                        {formatDate(row.scheduled_date)}
                      </td>
                      <td className="border-b border-border px-4 py-3 text-sm">
                        {formatDateTime(row.delivered_at)}
                      </td>
                      <td className="border-b border-border px-4 py-3 text-sm">
                        <div className="font-medium text-foreground">{row.receiver_name || "—"}</div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {row.receiver_phone || "—"}
                        </div>
                      </td>
                      <td className="border-b border-border px-4 py-3 text-sm">
                        <div className="flex flex-col gap-2">
                          {row.record_kind !== "SUBSCRIPTION_DELIVERY" ? (
                            <>
                              {row.case_id || row.service_case_id ? (
                                <Link
                                  href={`/admin/deliveries/direct-sale-cases/${row.case_id || row.service_case_id}${
                                    queryString ? `?${queryString}` : ""
                                  }`}
                                  className="text-primary underline-offset-4 hover:underline"
                                >
                                  {row.source_reversed ? "View Delivery (History)" : "Manage Delivery"}
                                </Link>
                              ) : null}
                              {row.source_reversed ? (
                                <div className="text-xs text-muted-foreground">
                                  Original delivery is preserved for history. The source sale has been reversed.
                                </div>
                              ) : null}
                              {row.billing_invoice_id ? (
                                <Link
                                  href={buildAdminBillingDocumentRoute(row.billing_invoice_id)}
                                  className="text-primary underline-offset-4 hover:underline"
                                >
                                  Open Invoice
                                </Link>
                              ) : null}
                              <Link
                                href={
                                  row.direct_sale_id
                                    ? `${ROUTES.admin.billingDirectSaleWorkspace}?highlight_sale=${row.direct_sale_id}`
                                    : ROUTES.admin.billingDirectSaleWorkspace
                                }
                                className="text-primary underline-offset-4 hover:underline"
                              >
                                Open Direct Sale
                              </Link>
                              {row.status === "SCHEDULED" &&
                              row.payment_state === "PAID" &&
                              row.invoice_state === "POSTED" &&
                              row.stock_state !== "STOCK_BLOCKED" &&
                              (row.case_id || row.service_case_id) ? (
                                <button
                                  type="button"
                                  disabled={actingCaseId === (row.case_id || row.service_case_id)}
                                  onClick={async () => {
                                    const caseId = row.case_id || row.service_case_id;
                                    if (!caseId) return;
                                    if (!window.confirm("Mark this direct-sale delivery as delivered?")) return;
                                    try {
                                      setActingCaseId(caseId);
                                      await markDirectSaleDeliveryCaseDelivered(caseId, {
                                        receiver_name: row.receiver_name || row.customer_name || "",
                                        receiver_phone: row.receiver_phone || row.customer_phone || undefined,
                                        delivery_note: "Delivered from delivery register quick action.",
                                      });
                                      await loadPage();
                                      setMessage("Direct-sale delivery marked delivered.");
                                    } catch (err) {
                                      setErrorState(toErrorMessage(err, "Unable to mark delivery as delivered."));
                                    } finally {
                                      setActingCaseId(null);
                                    }
                                  }}
                                  className="text-emerald-700 underline-offset-4 hover:underline disabled:opacity-60"
                                >
                                  Mark Delivered
                                </button>
                              ) : null}
                            </>
                          ) : (
                            <>
                              <Link
                                href={`/admin/deliveries/${row.id}${queryString ? `?${queryString}` : ""}`}
                                className="text-primary underline-offset-4 hover:underline"
                              >
                                View Detail
                              </Link>
                              {row.subscription_id ? (
                                <Link
                                  href={buildAdminBillingRegisterRoute({
                                    subscription: row.subscription_id,
                                  })}
                                  className="text-primary underline-offset-4 hover:underline"
                                >
                                  Billing Docs
                                </Link>
                              ) : null}
                              {row.status === "RETURNED" &&
                              row.subscription_id &&
                              (row.plan_type === "RENT" || row.plan_type === "LEASE") ? (
                                <ReturnedAssetReleaseButton subscriptionId={row.subscription_id} compact />
                              ) : null}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SectionCard>
        ) : null}
        </div>
        </div>
        }
      />
    </ERPPageShell>
  );
}
