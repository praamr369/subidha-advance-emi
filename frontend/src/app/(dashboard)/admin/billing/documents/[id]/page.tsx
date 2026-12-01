"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import type { EnterpriseColumnDef } from "@/components/enterprise/columns";
import EnterpriseDataTable from "@/components/enterprise/EnterpriseDataTable";
import { BILLING_CONTROL_DIRECTORY_GROUPS } from "@/components/admin/control-center/businessControlDirectories";
import { WorkspaceDirectory } from "@/components/admin/control-center/WorkspaceDirectory";
import ShareActions from "@/components/communications/ShareActions";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import BillingPrintDocument from "@/components/print/BillingPrintDocument";
import { PrintActions } from "@/components/documents";
import DirectSaleSignatureModal from "@/components/billing/DirectSaleSignatureModal";
import InvoiceDeliveryPanel from "./InvoiceDeliveryPanel";
import ProductPostureCard, {
  normalizeProductPosture,
  type ProductPosture,
} from "@/components/customers/ProductPostureCard";
import { apiFetch } from "@/lib/api";
import ActionButton from "@/components/ui/ActionButton";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { WorkspaceSection } from "@/components/ui/workspace";
import DirectSaleCollectDrawer from "@/features/direct-sale/components/DirectSaleCollectDrawer";
import AddPostDeliveryItemModal from "@/features/direct-sale/components/AddPostDeliveryItemModal";
import { accountingDate, accountingErrorMessage, accountingMoney } from "@/components/accounting/shared";
import {
  getBillingInvoice,
  listBillingCreditNotes,
  listBillingDebitNotes,
  listReceiptDocuments,
  type BillingCreditNote,
  type BillingDebitNote,
  type BillingInvoice,
  type BillingInvoiceLine,
  type ReceiptDocument,
} from "@/services/billing";
import {
  buildAdminBillingInvoicesRoute,
  buildAdminBillingReceiptsRoute,
  buildAdminBillingRegisterRoute,
  buildAdminDirectSalePrintRoute,
  buildAdminSubscriptionRoute,
} from "@/lib/route-builders";
import { ROUTES } from "@/lib/routes";
import { toAmountInWordsINR } from "@/lib/print/formatters";

function DetailValue({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-background p-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 text-sm text-foreground">{value}</div>
    </div>
  );
}

export default function BillingDocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const documentId = params?.id;
  const [invoice, setInvoice] = useState<BillingInvoice | null>(null);
  const [receipts, setReceipts] = useState<ReceiptDocument[]>([]);
  const [creditNotes, setCreditNotes] = useState<BillingCreditNote[]>([]);
  const [debitNotes, setDebitNotes] = useState<BillingDebitNote[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [collectDrawerOpen, setCollectDrawerOpen] = useState(false);
  const [postDeliveryOpen, setPostDeliveryOpen] = useState(false);
  const [signingSaleId, setSigningSaleId] = useState<number | null>(null);
  // The invoice customer's position across Advance EMI, rent/lease and direct
  // sales — the same breakdown as the customer pages.
  const [customerPosture, setCustomerPosture] = useState<ProductPosture | null>(null);
  const [customerPostureState, setCustomerPostureState] = useState<"idle" | "loading" | "error">("idle");
  const invoiceCustomerId = invoice?.customer ?? null;

  useEffect(() => {
    if (!invoiceCustomerId) {
      setCustomerPosture(null);
      setCustomerPostureState("idle");
      return;
    }
    let cancelled = false;
    setCustomerPostureState("loading");
    apiFetch<unknown>(`/admin/customers/${invoiceCustomerId}/product-posture/`, { cache: "no-store" })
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
  }, [invoiceCustomerId]);

  const { data: queryData, isLoading: loading, error: queryError, refetch } = useQuery({
    queryKey: ["billing_document_detail", documentId],
    queryFn: async () => {
      if (!documentId) throw new Error("Billing document id is missing.");
      const invoicePayload = await getBillingInvoice(documentId);
      const [receiptPayload, creditPayload, debitPayload] = await Promise.all([
        listReceiptDocuments({ billing_invoice: documentId }),
        listBillingCreditNotes({ original_invoice: documentId }),
        listBillingDebitNotes({ original_invoice: documentId }),
      ]);
      return {
        invoice: invoicePayload,
        receipts: receiptPayload.results,
        creditNotes: creditPayload.results,
        debitNotes: debitPayload.results,
      };
    },
    enabled: !!documentId,
  });

  const loadPage = useCallback(async () => {
    if (documentId) {
      await refetch();
    }
  }, [refetch, documentId]);

  useEffect(() => {
    if (queryData) {
      setInvoice(queryData.invoice);
      setReceipts(queryData.receipts);
      setCreditNotes(queryData.creditNotes);
      setDebitNotes(queryData.debitNotes);
      setError(null);
    }
  }, [queryData]);

  useEffect(() => {
    if (queryError) {
      setInvoice(null);
      setReceipts([]);
      setCreditNotes([]);
      setDebitNotes([]);
      setError(accountingErrorMessage(queryError, "Failed to load the billing document detail."));
    }
  }, [queryError]);

  const lineColumns: EnterpriseColumnDef<BillingInvoiceLine>[] = [
    { key: "product_code", header: "Product" },
    {
      key: "display_sku",
      header: "SKU",
      render: (row) =>
        (row.display_sku && row.display_sku.trim()) ||
        (row.inventory_item_sku && row.inventory_item_sku.trim()) ||
        (row.product_code && row.product_code.trim()) ||
        "—",
    },
    {
      key: "stock_tracking_label",
      header: "Stock tracking",
      render: (row) => row.stock_tracking_label?.trim() || "—",
    },
    { key: "description", header: "Description" },
    { key: "quantity", header: "Qty" },
    { key: "unit_price", header: "Unit Price", render: (row) => accountingMoney(row.unit_price) },
    { key: "taxable_value", header: "Taxable", render: (row) => accountingMoney(row.taxable_value) },
    { key: "line_total", header: "Line Total", render: (row) => accountingMoney(row.line_total) },
  ];

  const relatedRows = useMemo(() => {
    const rows: Array<{
      key: string;
      document: string;
      date: string;
      status: string;
      amount: string;
      href?: string | null;
    }> = [];

    for (const receipt of receipts) {
      rows.push({
        key: `receipt-${receipt.id}`,
        document: receipt.receipt_no || `Receipt ${receipt.id}`,
        date: receipt.receipt_date,
        status: receipt.status,
        amount: receipt.amount,
        href: null,
      });
    }

    for (const note of creditNotes) {
      rows.push({
        key: `credit-${note.id}`,
        document: note.note_no || `Credit Note ${note.id}`,
        date: note.note_date,
        status: note.status,
        amount: note.total_adjustment,
        href: null,
      });
    }

    for (const note of debitNotes) {
      rows.push({
        key: `debit-${note.id}`,
        document: note.note_no || `Debit Note ${note.id}`,
        date: note.note_date,
        status: note.status,
        amount: note.total_adjustment,
        href: null,
      });
    }

    return rows.sort((left, right) => Date.parse(right.date) - Date.parse(left.date));
  }, [creditNotes, debitNotes, receipts]);

  const relatedColumns: EnterpriseColumnDef<(typeof relatedRows)[number]>[] = [
    { key: "date", header: "Date", render: (row) => accountingDate(row.date) },
    { key: "document", header: "Document" },
    { key: "status", header: "Status" },
    { key: "amount", header: "Amount", render: (row) => accountingMoney(row.amount) },
  ];
  const isHistoryOnlyInvoice = ["VOID", "CANCELLED", "REVERSED", "CREDITED_FULLY"].includes(
    String(invoice?.status || "").toUpperCase()
  );

  return (
    <ERPPageShell
      className="receipt-print-page"
      eyebrow="Billing Document Detail"
      title={invoice?.document_no || (documentId ? `Billing Document ${documentId}` : "Billing Document")}
      subtitle="Billing detail stays document-first: the invoice mirrors retail or subscription source state, while receipts and notes remain separate additive documents."
      helperNote="This detail surface preserves billing-document-first review. Receipts, notes, subscriptions, and direct sales remain linked but operationally separate."
      helperTone="info"
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Billing", href: ROUTES.admin.billing },
        { label: "Document Register", href: ROUTES.admin.billingRegister },
        { label: invoice?.document_no || `Document ${documentId || "—"}` },
      ]}
      actions={[
        ...(invoice?.direct_sale
          ? [
              {
                href: buildAdminDirectSalePrintRoute(invoice.direct_sale),
                label: "🖨️ Modern A4 Print",
                variant: "primary" as const,
              },
              {
                label: "✍️ Sign Invoice",
                onClick: () => setSigningSaleId(invoice.direct_sale as number),
                variant: "secondary" as const,
              },
            ]
          : []),
        ...(invoice?.can_add_post_delivery_item
          ? [
              {
                label: "+ Add Forgotten Item / Ply",
                onClick: () => setPostDeliveryOpen(true),
                variant: "secondary" as const,
              },
            ]
          : []),
        { href: ROUTES.admin.billingRegister, label: "Back to Register", variant: "secondary" },
        ...(invoice?.subscription
          ? [
              {
                href: buildAdminSubscriptionRoute(invoice.subscription),
                label: "Open Subscription",
                variant: "secondary" as const,
              },
            ]
          : []),
        ...(invoice?.direct_sale
          ? [
              {
                href: ROUTES.admin.billingDirectSales,
                label: "Direct Sales",
                variant: "secondary" as const,
              },
            ]
          : []),
        ...(invoice
          ? [
              {
                href: buildAdminBillingReceiptsRoute({ billing_invoice: invoice.id }),
                label: "Receipts",
                variant: "secondary" as const,
              },
              {
                href: buildAdminBillingInvoicesRoute({
                  subscription: invoice.subscription,
                  direct_sale: invoice.direct_sale,
                  source_type: invoice.source_type,
                }),
                label: "Invoice Register",
                variant: "secondary" as const,
              },
            ]
          : []),
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
    >
      <WorkspaceDirectory
        className="receipt-print-hide"
        title="Billing route map"
        description="Move between document review, related registers, notes, contracts, and posted billing books without leaving the billing workspace."
        groups={BILLING_CONTROL_DIRECTORY_GROUPS}
      />

      {loading ? <ERPLoadingState label="Loading billing document detail..." /> : null}
      {!loading && error ? <ERPErrorState title="Billing detail load failed" description={error} /> : null}

      {!loading && !error && invoice ? (
        <>
          <div className="receipt-print-hide space-y-5">
            {invoice.direct_sale &&
            String(invoice.status || "").toUpperCase() === "POSTED" &&
            !isHistoryOnlyInvoice &&
            Number(invoice.balance_total || 0) > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <div>
                  <div className="font-semibold">Direct-sale balance is pending</div>
                  <div className="mt-1">
                    Balance {accountingMoney(invoice.balance_total)} on {invoice.direct_sale_no || `Direct Sale ${invoice.direct_sale}`}.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCollectDrawerOpen(true)}
                  className="inline-flex h-10 items-center justify-center rounded-xl bg-amber-800 px-4 text-sm font-semibold text-white transition hover:bg-amber-900"
                >
                  Collect Direct-Sale Balance
                </button>
              </div>
            ) : null}
            {isHistoryOnlyInvoice ? (
              <div className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-foreground">
                <div className="font-semibold">This invoice is voided and preserved for history</div>
                <div className="mt-1 text-muted-foreground">
                  It is not active outstanding. Collection actions are disabled and this page stays read-only for audit/history.
                </div>
              </div>
            ) : null}
            {invoice.direct_sale &&
            ["VOID", "CANCELLED", "REVERSED", "CREDITED_FULLY"].includes(String(invoice.status || "").toUpperCase()) ? (
              <div className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-foreground">
                <div className="font-semibold">Direct sale reversed/archived</div>
                <div className="mt-1 text-muted-foreground">
                  This direct sale has been reversed/returned and archived from active collection. Documents remain visible for history and audit.
                </div>
              </div>
            ) : null}

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <DetailValue label="Invoice Date" value={accountingDate(invoice.invoice_date)} />
              <DetailValue label="Billing Channel" value={invoice.billing_channel} />
              <DetailValue label="Source" value={invoice.direct_sale_no || invoice.source_reference || invoice.source_type || "Manual"} />
              <DetailValue label="Status" value={invoice.status} />
              <DetailValue label="Customer" value={invoice.customer_name_snapshot || invoice.customer_name || "Walk-in"} />
              <DetailValue label="Phone" value={invoice.customer_phone_snapshot || "—"} />
              <DetailValue label="Grand Total" value={accountingMoney(invoice.grand_total)} />
              <DetailValue
                label="Active Balance"
                value={isHistoryOnlyInvoice ? "History only (0 active)" : accountingMoney(invoice.balance_total)}
              />
            </div>

            {invoice.customer ? (
              <WorkspaceSection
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
              </WorkspaceSection>
            ) : null}

            <WorkspaceSection
              title="Document Trace"
              description="The document keeps explicit source references so direct-sale, subscription, and receipt drill-downs remain auditable."
            >
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                <DetailValue label="Document Type" value={invoice.document_type || "INVOICE"} />
                <DetailValue label="Source Type" value={invoice.source_type || "MANUAL"} />
                <DetailValue label="Source Reference" value={invoice.source_reference || "—"} />
                <DetailValue
                  label="Linked Direct Sale"
                  value={
                    invoice.direct_sale ? (
                      <ActionButton
                        href={buildAdminBillingRegisterRoute({
                          direct_sale: invoice.direct_sale,
                        })}
                        variant="outline"
                        className="h-8 px-3 text-xs"
                      >
                        {invoice.direct_sale_no || `Direct Sale ${invoice.direct_sale}`}
                      </ActionButton>
                    ) : (
                      "—"
                    )
                  }
                />
              </div>
            </WorkspaceSection>

            <InvoiceDeliveryPanel invoiceId={invoice.id} documentNo={invoice.document_no} />

            <WorkspaceSection
              title="Invoice Lines"
              description="Product, SKU, and inventory references are reused from the shared product and stock masters."
            >
              <EnterpriseDataTable
                data={invoice.lines}
                columns={lineColumns}
                emptyTitle="No invoice lines"
                emptyDescription="This document does not have any line items."
              />
            </WorkspaceSection>

            <WorkspaceSection
              title="Related Documents"
              description="Receipts and note adjustments remain separate additive documents linked back to this billing record."
            >
              <EnterpriseDataTable
                data={relatedRows}
                columns={relatedColumns}
                emptyTitle="No related documents"
                emptyDescription="No receipts, credit notes, or debit notes are linked to this billing invoice yet."
              />
            </WorkspaceSection>
          </div>

          <PrintActions
            className="mb-4"
            title="Modern Document Print & Digital Signatures"
            description="Print the high-resolution single-page A4 document or capture customer & store digital signatures."
            buttonLabel={invoice.direct_sale ? "🖨️ Open Modern Single-Page A4 PDF" : "Print / Save PDF"}
            onPrint={() => {
              if (invoice.direct_sale) {
                window.location.href = buildAdminDirectSalePrintRoute(invoice.direct_sale);
              } else {
                window.print();
              }
            }}
            secondaryAction={
              invoice.direct_sale ? (
                <button
                  type="button"
                  onClick={() => setSigningSaleId(invoice.direct_sale as number)}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3.5 text-xs font-semibold text-primary transition hover:bg-primary/20 shadow-xs cursor-pointer"
                  title="Capture signatures via phone touchscreen QR or countertop canvas"
                >
                  <span>✍️ Sign Invoice (Phone QR & Counter)</span>
                </button>
              ) : null
            }
          />
          <div className="mb-6">
            <ShareActions
              title="Billing Document"
              message={`Billing document: ${invoice.document_no || invoice.source_reference || `#${invoice.id}`}\nTotal: ${accountingMoney(invoice.grand_total)}\n(Requires login to view)`}
              whatsappPhone={invoice.customer_phone_snapshot || null}
              label="Share"
            />
          </div>

          <BillingPrintDocument
            title={invoice.tax_mode === "GST" ? "GST Tax Invoice" : "Retail Invoice"}
            subtitle={`${invoice.billing_channel} document detail with source trace and linked documents.`}
            reference={invoice.document_no || invoice.source_reference || "Invoice"}
            meta={`Customer ${invoice.customer_name_snapshot || invoice.customer_name || "Walk-in"}`}
            statusLabel={invoice.status}
            statusToneClassName={
              invoice.status === "POSTED"
                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : invoice.status === "APPROVED"
                ? "border-amber-200 bg-amber-50 text-amber-700"
                : "border-border bg-muted text-foreground"
            }
            partyFields={[
              {
                label: "Customer",
                value: invoice.customer_name_snapshot || invoice.customer_name || "Walk-in",
                emphasize: true,
              },
              { label: "Phone", value: invoice.customer_phone_snapshot || "—" },
              { label: "GSTIN", value: invoice.customer_gstin || "—" },
              {
                label: "Branch",
                value: invoice.branch_name || invoice.branch_code || "Primary",
              },
            ]}
            referenceFields={[
              { label: "Invoice Date", value: invoice.invoice_date },
              { label: "Billing Channel", value: invoice.billing_channel },
              { label: "Tax Mode", value: invoice.tax_mode },
              {
                label: "Source Reference",
                value:
                  invoice.direct_sale_no ||
                  invoice.source_reference ||
                  invoice.source_type ||
                  "Manual",
              },
            ]}
            summaryFields={[
              { label: "Sub Total", value: accountingMoney(invoice.subtotal) },
              { label: "Tax Total", value: accountingMoney(invoice.tax_total) },
              { label: "Grand Total", value: accountingMoney(invoice.grand_total), emphasize: true },
              { label: "Received", value: accountingMoney(invoice.received_total) },
              {
                label: isHistoryOnlyInvoice ? "Balance Due (History only)" : "Balance Due",
                value: isHistoryOnlyInvoice ? accountingMoney(0) : accountingMoney(invoice.balance_total),
                emphasize: true,
              },
            ]}
            detailFields={[
              { label: "Document Status", value: invoice.status },
              {
                label: "Amount In Words",
                value: toAmountInWordsINR(invoice.grand_total),
              },
              {
                label: "Payment Reference",
                value: invoice.payment_reference
                  ? `${invoice.payment_method_display || "TXN"} · ${invoice.payment_reference}`
                  : invoice.payment_method_display
                    ? `${invoice.payment_method_display} (No external ref)`
                    : "—",
              },
              { label: "Terms", value: invoice.terms || "—" },
              { label: "Notes", value: invoice.notes || "—" },
            ]}
            lineItems={invoice.lines.map((line) => ({
              description: (line.tax_profile_snapshot as Record<string, unknown> | undefined)?.post_delivery_addon
                ? `${line.description} [Post-Delivery Add-on]`
                : line.description,
              quantity: line.quantity,
              unitPrice: accountingMoney(line.unit_price),
              lineTotal: accountingMoney(line.line_total),
            }))}
          />
          <DirectSaleCollectDrawer
            open={collectDrawerOpen}
            saleId={invoice.direct_sale ?? null}
            onClose={() => setCollectDrawerOpen(false)}
            onCollected={() => setReloadKey((current) => current + 1)}
          />
          <AddPostDeliveryItemModal
            open={postDeliveryOpen}
            onClose={() => setPostDeliveryOpen(false)}
            invoiceId={invoice.id}
            directSaleId={invoice.direct_sale ?? null}
            documentLabel={invoice.document_no || invoice.direct_sale_no || `Invoice #${invoice.id}`}
            taxMode={invoice.tax_mode}
            existingLines={invoice.lines}
            onAdded={() => {
              void refetch();
            }}
          />
          {signingSaleId && (
            <DirectSaleSignatureModal
              saleId={signingSaleId}
              isOpen={signingSaleId !== null}
              onClose={() => setSigningSaleId(null)}
              onSignatureSaved={() => {
                refetch();
              }}
            />
          )}
        </>
      ) : null}
    </ERPPageShell>
  );
}
