"use client";

import { useEffect, useState } from "react";
import { downloadAuthenticatedFile } from "@/lib/export/auth-download";
import { openWhatsAppDirectModal } from "@/components/whatsapp/whatsapp-direct-events";
import { listBranches, listCashCounters, type BranchRecord, type CashCounterRecord } from "@/services/branch-control";
import { listFinanceAccounts, type FinanceAccount } from "@/services/accounting";
import UnifiedReceivableSearchPanel from "@/features/receivables/UnifiedReceivableSearchPanel";
import ReceivableWorkbenchPanel from "@/features/receivables/ReceivableWorkbenchPanel";
import {
  fetchAdminReceivableWorkbench,
  searchAdminReceivables,
  type ReceivableWorkbench,
  type UnifiedReceivableResult,
} from "@/services/receivables";
import { normalizeApiError } from "@/services/api/errors";
import AdminUniversalCollectForm from "@/domains/payments/components/AdminUniversalCollectForm";
import ReceivableDetailCard from "@/features/receivables/ReceivableDetailCard";
import { type UnifiedCollectionResponse } from "@/services/collections";

export default function AdminPaymentCollectPage({
  variant = "page",
  queryString = "",
  onCreated,
}: {
  variant?: "page" | "drawer";
  queryString?: string;
  onCreated?: (paymentId: number) => void;
} = {}) {
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [counters, setCounters] = useState<CashCounterRecord[]>([]);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<UnifiedReceivableResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  
  const [selectedReceivable, setSelectedReceivable] = useState<UnifiedReceivableResult | null>(null);
  const [successResponse, setSuccessResponse] = useState<UnifiedCollectionResponse | null>(null);
  const [lastCollectedContext, setLastCollectedContext] = useState<{
    receivable: UnifiedReceivableResult | null;
    customerPhone: string;
    customerName: string;
    customerId: number | null;
  } | null>(null);

  const [workbench, setWorkbench] = useState<ReceivableWorkbench | null>(null);
  const [workbenchLoading, setWorkbenchLoading] = useState(false);
  const [workbenchError, setWorkbenchError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadMasters() {
      try {
        const [branchPayload, counterPayload, financeAccountPayload] = await Promise.all([
          listBranches({ status: "ACTIVE" }),
          listCashCounters({ is_active: "true" }),
          listFinanceAccounts({ is_active: 1, page_size: 100, for_payment_collection: "true" }),
        ]);
        if (!active) return;
        setBranches(branchPayload.results);
        setCounters(counterPayload.results);
        setFinanceAccounts(financeAccountPayload.results.filter((account) => account.is_active));
      } catch (err) {
        console.error("Failed to load masters", err);
      }
    }
    void loadMasters();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (queryString) {
      let q = queryString.trim();
      let contextStr: string | undefined = undefined;
      
      if (q.startsWith("?")) {
        const params = new URLSearchParams(q);
        const sub = params.get("subscription");
        const out = params.get("outstanding");
        const directSale = params.get("direct_sale") || params.get("direct_sale_id") || params.get("sale_id");
        const ctx = params.get("context");
        
        if (ctx) contextStr = ctx.toUpperCase();
        
        if (sub) {
          q = `subscription:${sub}`;
        } else if (out) {
          q = `outstanding:${out}`;
        } else if (directSale) {
          q = `direct_sale:${directSale}`;
        } else {
          q = Array.from(params.values())[0] || q;
        }
      }
      
      setSearchQuery(q);
      void handleSearch(q, contextStr);
    }
  }, [queryString]);

  async function handleSearch(query: string, autoSelectContext?: string, suppressAutoSelect = false) {
    const trimmed = query.trim();
    setSearchError(null);
    // Do NOT clear successResponse here: handleSuccess() re-invokes handleSearch
    // to refresh the row list, and clearing here races the banner off-screen
    // within one render tick. The banner is dismissed explicitly by the
    // "Collect Another Payment" button or by successResponse being replaced
    // by a subsequent collection.

    if (!trimmed) {
      setSearchResults([]);
      return;
    }

    setIsSearching(true);
    try {
      const payload = await searchAdminReceivables(trimmed);
      setSearchResults(payload.results);

      if (autoSelectContext === "SECURITY_DEPOSIT") {
        const depositRow = payload.results.find((row) => 
          row.result_type === "DEPOSIT" || row.secondary_badges?.includes("DEPOSIT") || row.source_type === "RENT" || row.source_type === "LEASE"
        );
        if (depositRow) {
          handleSelectReceivable(depositRow);
        } else if (payload.results.length === 1) {
          handleSelectReceivable(payload.results[0]);
        }
      } else if (!suppressAutoSelect && payload.results.length === 1 && (query.startsWith("subscription:") || query.startsWith("outstanding:"))) {
        handleSelectReceivable(payload.results[0]);
      }
    } catch (error) {
      setSearchResults([]);
      setSearchError(normalizeApiError(error).message || "Unable to search receivables.");
    } finally {
      setIsSearching(false);
    }
  }

  function loadWorkbench(sourceType: UnifiedReceivableResult["source_type"], sourceId: number) {
    setWorkbench(null);
    setWorkbenchError(null);
    setWorkbenchLoading(true);
    fetchAdminReceivableWorkbench({ source_type: sourceType, source_id: sourceId })
      .then((payload) => setWorkbench(payload))
      .catch((error) => setWorkbenchError(normalizeApiError(error).message || "Unable to load customer position."))
      .finally(() => setWorkbenchLoading(false));
  }

  function handleSelectReceivable(row: UnifiedReceivableResult) {
    if (row.primary_action === "VIEW_ONLY" || row.primary_action === "DISABLED") {
      setSearchError(`Collection is disabled for this record: ${row.disabled_reason || "Read-only"}`);
      return;
    }
    setSearchError(null);
    setSuccessResponse(null);
    setSelectedReceivable(row);
    if (row.source_id) {
      loadWorkbench(row.source_type, row.source_id);
    }
  }

  function handleSelectOtherDue(sourceType: string, sourceId: number) {
    const match = searchResults.find(
      (row) => row.source_type === sourceType && row.source_id === sourceId
    );
    if (match) {
      handleSelectReceivable(match);
      return;
    }
    // Not in current results — search by the workbench customer so the cashier can pick it.
    const customerName = workbench?.customer?.name;
    if (customerName) {
      setSearchQuery(customerName);
      void handleSearch(customerName);
    }
  }

  function handleSuccess(response: UnifiedCollectionResponse) {
    setLastCollectedContext({
      receivable: selectedReceivable,
      customerPhone: workbench?.customer?.phone || "",
      customerName: workbench?.customer?.name || selectedReceivable?.customer_name || "Customer",
      customerId: workbench?.customer?.id ?? selectedReceivable?.customer_id ?? null,
    });
    setSuccessResponse(response);
    setSelectedReceivable(null);
    setWorkbench(null);
    setWorkbenchError(null);
    if (onCreated && response.payment_id) {
      onCreated(response.payment_id as number);
    }
    // Refresh search results in background
    if (searchQuery) {
      void handleSearch(searchQuery, undefined, true);
    }
  }

  function resolveReceiptMeta(response: UnifiedCollectionResponse) {
    const sourceType = String(
      response.source_type || lastCollectedContext?.receivable?.source_type || ""
    ).toUpperCase();
    const receiptNo = String(
      response.receipt_number ||
        response.receipt_no ||
        response.rent_lease_collection_number ||
        response.deposit_source_reference ||
        response.collection_no ||
        (response.receipt_id ? `RCT-${response.receipt_id}` : "")
    ).trim();

    let pdfPath = (response.receipt_pdf_path || "").trim();
    if (!pdfPath) {
      if (sourceType === "LEGACY_RECEIVABLE" && response.legacy_settlement_id) {
        pdfPath = `/admin/rent-lease-receipts/legacy-${response.legacy_settlement_id}/pdf/`;
      } else if (
        (sourceType === "RENT" || sourceType === "LEASE") &&
        response.rent_lease_collection_id
      ) {
        pdfPath = `/admin/rent-lease-receipts/collection-${response.rent_lease_collection_id}/pdf/`;
      } else if (sourceType === "SECURITY_DEPOSIT" && response.deposit_source_transaction_id) {
        pdfPath = `/admin/rent-lease-receipts/deposit-${response.deposit_source_transaction_id}/pdf/`;
      } else if (sourceType !== "LEGACY_RECEIVABLE" && response.receipt_id) {
        pdfPath = `/admin/receipts/${response.receipt_id}/pdf/`;
      }
    }

    const safeFilePart = (receiptNo || "payment").replace(/[^A-Za-z0-9._-]+/g, "-");
    const pdfFilename = (response.receipt_pdf_filename || `receipt-${safeFilePart}.pdf`).trim();
    const amountPaid = String(
      response.amount_collected ||
        lastCollectedContext?.receivable?.due_amount ||
        lastCollectedContext?.receivable?.total_amount ||
        ""
    ).trim();
    const paymentMode = String(response.payment_method || "CASH").trim();
    const paymentDate = String(
      response.payment_date || new Date().toISOString().slice(0, 10)
    ).trim();
    const contractRef = String(
      response.contract_reference ||
        lastCollectedContext?.receivable?.display_reference ||
        lastCollectedContext?.receivable?.reference_no ||
        receiptNo
    ).trim();
    const customerId =
      response.customer_id ?? lastCollectedContext?.customerId ?? null;
    const customerName = String(
      response.customer_name || lastCollectedContext?.customerName || "Customer"
    ).trim();
    const customerPhone = String(
      response.customer_phone || lastCollectedContext?.customerPhone || ""
    ).trim();
    const customerEmail = String(response.customer_email || "").trim();
    const planLabel =
      sourceType === "ADVANCE_EMI"
        ? "SFEMI"
        : sourceType === "DIRECT_SALE"
          ? "Direct Sale"
          : sourceType === "SECURITY_DEPOSIT"
            ? "Security Deposit"
            : sourceType === "LEGACY_RECEIVABLE"
              ? "Outstanding Balance"
              : sourceType || "Payment";

    return {
      sourceType,
      receiptNo,
      pdfPath,
      pdfFilename,
      amountPaid,
      paymentMode,
      paymentDate,
      contractRef,
      customerId,
      customerName,
      customerPhone,
      customerEmail,
      planLabel,
      subscriptionId: response.subscription_id ?? null,
    };
  }

  function handleSendReceiptModal(response: UnifiedCollectionResponse) {
    const meta = resolveReceiptMeta(response);
    openWhatsAppDirectModal({
      partyType: "CUSTOMER",
      isRegistered: Boolean(meta.customerId),
      customerId: meta.customerId,
      subscriptionId: meta.subscriptionId,
      phone: meta.customerPhone,
      email: meta.customerEmail,
      name: meta.customerName,
      eventType: "PAYMENT_RECEIPT",
      ref: meta.contractRef || meta.receiptNo,
      receipt: meta.receiptNo || meta.contractRef,
      amount: meta.amountPaid,
      paymentMode: meta.paymentMode,
      date: meta.paymentDate,
      planLabel: meta.planLabel,
      pdfApiPath: meta.pdfPath,
      pdfFilename: meta.pdfFilename,
      sourceModel: meta.subscriptionId ? "Subscription" : "ReceiptDocument",
      sourceId: String(
        meta.subscriptionId || response.receipt_id || response.legacy_settlement_id || ""
      ),
    });
  }

  function handleCancel() {
    setSelectedReceivable(null);
    setWorkbench(null);
    setWorkbenchError(null);
  }

  return (
    <div className="space-y-6">
      {successResponse && (() => {
        const meta = resolveReceiptMeta(successResponse);
        const splitReceipts = Array.isArray(successResponse.splits)
          ? successResponse.splits.filter((s) => s.receipt_pdf_path)
          : [];
        return (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-6 py-5 shadow-sm">
            <div className="flex items-start space-x-3 mb-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-lg font-medium text-emerald-900">Payment Collected Successfully</h3>
                <p className="text-sm text-emerald-700">{successResponse.message || successResponse.detail}</p>
              </div>
            </div>

            <div className="mb-4 grid gap-2 rounded-lg border border-emerald-200 bg-white/80 p-3 text-xs text-emerald-950 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Receipt No</span>
                <span className="font-mono font-semibold">{meta.receiptNo || "—"}</span>
              </div>
              <div>
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Payment Type / Ref</span>
                <span className="font-medium">{meta.planLabel} · {meta.contractRef || "—"}</span>
              </div>
              <div>
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Amount &amp; Mode</span>
                <span className="font-semibold">
                  {meta.amountPaid ? `₹${meta.amountPaid}` : "—"} · {meta.paymentMode}
                </span>
              </div>
              <div>
                <span className="block text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Customer / Date</span>
                <span className="font-medium">{meta.customerName} · {meta.paymentDate}</span>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-3">
              {meta.pdfPath && (
                <button
                  type="button"
                  onClick={() => void downloadAuthenticatedFile(meta.pdfPath, meta.pdfFilename)}
                  className="inline-flex items-center rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2"
                >
                  <svg className="mr-2 h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Download Receipt PDF
                </button>
              )}
              <button
                type="button"
                onClick={() => handleSendReceiptModal(successResponse)}
                className="inline-flex items-center rounded-md border border-blue-300 bg-blue-50 px-4 py-2 text-sm font-medium text-blue-800 shadow-sm hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
              >
                Send Receipt (WhatsApp + Gmail)
              </button>
              <button
                type="button"
                onClick={() => {
                  setSuccessResponse(null);
                  setLastCollectedContext(null);
                }}
                className="inline-flex items-center rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
              >
                Collect Another Payment
              </button>
              {queryString && queryString.includes("subscription=") && (
                <a
                  href={`/admin/subscriptions/${new URLSearchParams(queryString.startsWith("?") ? queryString : `?${queryString}`).get("subscription")}`}
                  className="inline-flex items-center rounded-md border border-indigo-300 bg-indigo-50 px-4 py-2 text-sm font-medium text-indigo-700 shadow-sm hover:bg-indigo-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
                >
                  Back to Contract
                </a>
              )}
            </div>

            {splitReceipts.length > 1 && (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-emerald-200 pt-3 text-xs">
                <span className="font-semibold text-emerald-900">Split Tender Receipts:</span>
                {splitReceipts.map((s, idx) => (
                  <button
                    key={`${s.receipt_pdf_path}-${idx}`}
                    type="button"
                    onClick={() =>
                      void downloadAuthenticatedFile(
                        s.receipt_pdf_path!,
                        s.receipt_pdf_filename || `receipt-split-${idx + 1}.pdf`
                      )
                    }
                    className="inline-flex items-center rounded border border-emerald-300 bg-white px-2.5 py-1 font-medium text-emerald-800 hover:bg-emerald-100"
                  >
                    #{idx + 1} {s.payment_method} ₹{s.amount} ({s.receipt_number || s.receipt_no || "PDF"})
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      <UnifiedReceivableSearchPanel
        title="Universal Collection Search"
        description="Search across Advance EMI, Direct Sale, Rent, Lease, and Legacy receivables to post a collection."
        query={searchQuery}
        results={searchResults}
        loading={isSearching}
        error={searchError}
        searched={searchResults.length > 0}
        onQueryChange={setSearchQuery}
        onSearch={handleSearch}
        onCollectSelect={handleSelectReceivable}
        onRetrySearch={() => void handleSearch(searchQuery)}
      />

      {selectedReceivable && (
        <div className="mt-8 space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-300">
          <ReceivableDetailCard receivable={selectedReceivable} />

          <ReceivableWorkbenchPanel
            workbench={workbench}
            loading={workbenchLoading}
            error={workbenchError}
            onSelectOtherDue={handleSelectOtherDue}
          />

          <div className="rounded-xl border bg-card text-card-foreground shadow-sm">
            <div className="border-b px-6 py-4">
              <h3 className="text-lg font-semibold leading-none tracking-tight">
                Collection Form
              </h3>
            </div>
            <div className="p-6">
              <AdminUniversalCollectForm
                receivable={selectedReceivable}
                branches={branches}
                counters={counters}
                financeAccounts={financeAccounts}
                onSuccess={handleSuccess}
                onCancel={handleCancel}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
