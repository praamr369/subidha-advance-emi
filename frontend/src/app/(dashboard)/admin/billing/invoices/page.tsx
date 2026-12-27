"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { MessageCircle, QrCode } from "lucide-react";

import { openDynamicUpiQrModal } from "@/components/payments/dynamic-upi-qr-events";

import type { EnterpriseColumnDef } from "@/components/enterprise/columns";
import EnterpriseDataTable from "@/components/enterprise/EnterpriseDataTable";
import { BILLING_CONTROL_DIRECTORY_GROUPS } from "@/components/admin/control-center/businessControlDirectories";
import { WorkspaceDirectory } from "@/components/admin/control-center/WorkspaceDirectory";
import ConfirmActionButton from "@/components/ui/ConfirmActionButton";
import ActionButton from "@/components/ui/ActionButton";
import AdminCancellationDialog from "@/components/ui/AdminCancellationDialog";
import ERPPageShell from "@/components/erp/ERPPageShell";
import BillingPrintDocument from "@/components/print/BillingPrintDocument";
import { PrintActions } from "@/components/documents";
import dynamic from "next/dynamic";
const DirectSaleSignatureModal = dynamic(() => import("@/components/billing/DirectSaleSignatureModal"), { ssr: false });
import InvoiceDeliveryCell from "./InvoiceDeliveryCell";
import { ROUTES } from "@/lib/routes";
import { accountingDate, accountingErrorMessage, accountingMoney } from "@/components/accounting/shared";
import { toAmountInWordsINR } from "@/lib/print/formatters";
import type { BillingInvoice } from "@/services/billing";
import {
  adminFinalizeDirectSaleInvoice,
  approveBillingInvoice,
  cancelBillingInvoice,
  listBillingInvoices,
  postBillingInvoice,
} from "@/services/billing";
import { buildAdminBillingDocumentRoute, buildAdminDirectSalePrintRoute } from "@/lib/route-builders";
import { openWhatsAppDirectModal } from "@/components/whatsapp/whatsapp-direct-events";

export default function BillingInvoicesPage() {
  const searchParams = useSearchParams();
  const [rows, setRows] = useState<BillingInvoice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<BillingInvoice | null>(null);
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  const [signingSaleId, setSigningSaleId] = useState<number | null>(null);

  const { data: queryData, isLoading: loading, error: queryError, refetch } = useQuery({
    queryKey: [
      "billing_invoices",
      searchParams.get("subscription"),
      searchParams.get("customer"),
      searchParams.get("direct_sale"),
      searchParams.get("source_type"),
      searchParams.get("status"),
    ],
    queryFn: async () => {
      const payload = await listBillingInvoices({
        subscription: searchParams.get("subscription") || undefined,
        customer: searchParams.get("customer") || undefined,
        direct_sale: searchParams.get("direct_sale") || undefined,
        source_type: searchParams.get("source_type") || undefined,
        status: searchParams.get("status") || undefined,
      });
      return payload.results;
    },
  });

  const loadPage = useCallback(async () => {
    await refetch();
  }, [refetch]);

  useEffect(() => {
    if (queryData) {
      setRows(queryData);
      setError(null);
    }
  }, [queryData]);

  useEffect(() => {
    if (queryError) {
      setRows([]);
      setError(accountingErrorMessage(queryError, "Failed to load billing invoices."));
    }
  }, [queryError]);

  const invoiceStats = useMemo(() => {
    const isHistory = (status: unknown) =>
      ["VOID", "CANCELLED", "REVERSED", "CREDITED_FULLY"].includes(String(status || "").toUpperCase());
    const totalValue = rows.reduce((sum, row) => sum + Number(row.grand_total || 0), 0);
    const outstanding = rows.reduce(
      (sum, row) => (isHistory(row.status) ? sum : sum + Number(row.balance_total || 0)),
      0
    );
    const posted = rows.filter((row) => String(row.status || "").toUpperCase() === "POSTED").length;
    return { totalValue, outstanding, posted };
  }, [rows]);

  const columns: EnterpriseColumnDef<BillingInvoice>[] = [
    { key: "invoice_date", header: "Date", render: (row) => accountingDate(row.invoice_date) },
    {
      key: "document_no",
      header: "Invoice",
      render: (row) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-mono font-medium text-foreground">{row.document_no || `INV-${row.id}`}</span>
          {row.direct_sale ? (
            <Link
              href={buildAdminDirectSalePrintRoute(row.direct_sale)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 hover:text-amber-900 hover:underline"
              title="Open Modern Single-Page A4 Invoice PDF"
            >
              <span>🖨️ Modern A4 PDF</span>
            </Link>
          ) : null}
        </div>
      ),
    },
    { key: "customer_name_snapshot", header: "Customer" },
    { key: "billing_channel", header: "Channel" },
    { key: "status", header: "Status" },
    { key: "grand_total", header: "Grand Total", render: (row) => accountingMoney(row.grand_total) },
    { key: "received_total", header: "Received", render: (row) => accountingMoney(row.received_total) },
    {
      key: "active_balance",
      header: "Active Balance",
      render: (row) =>
        ["VOID", "CANCELLED", "REVERSED", "CREDITED_FULLY"].includes(String(row.status || "").toUpperCase())
          ? "History only"
          : accountingMoney(row.balance_total),
    },
    {
      key: "delivery",
      header: "Delivery",
      render: (row) => <InvoiceDeliveryCell invoice={row} onChanged={loadPage} />,
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <div className="flex flex-wrap gap-2">
          {(row.next_actions || []).includes("POST_INVOICE") && row.direct_sale ? (
            <button
              type="button"
              onClick={async () => {
                await adminFinalizeDirectSaleInvoice(row.direct_sale as number);
                await loadPage();
              }}
              className="inline-flex h-9 items-center justify-center rounded-lg bg-orange-700 px-3 text-xs font-semibold text-white transition hover:bg-orange-800"
            >
              Finalize Invoice
            </button>
          ) : null}
          {row.status === "DRAFT" ? (
            <ConfirmActionButton
              label="Approve"
              title={`Approve ${row.document_no || `invoice ${row.id}`}?`}
              description="Approval freezes the document content and issues the document number if missing."
              onConfirm={async () => {
                await approveBillingInvoice(row.id);
                await loadPage();
              }}
              variant="secondary"
            />
          ) : null}
          {row.status === "APPROVED" ? (
            <ConfirmActionButton
              label="Post"
              title={`Post ${row.document_no || `invoice ${row.id}`}?`}
              description="Posting will write the sales journal and any linked stock deductions."
              onConfirm={async () => {
                await postBillingInvoice(row.id);
                await loadPage();
              }}
              variant="primary"
            />
          ) : null}
          {["DRAFT", "APPROVED", "POSTED"].includes(row.status) ? (
            <button
              type="button"
              onClick={() => setCancelTarget(row)}
              className="inline-flex h-9 items-center justify-center rounded-lg border border-destructive bg-background px-3 text-xs font-semibold text-destructive transition hover:bg-destructive/10"
            >
              {row.status === "POSTED" ? "Void invoice" : "Cancel invoice"}
            </button>
          ) : null}
          <ActionButton href={buildAdminBillingDocumentRoute(row.id)} variant="outline">
            Open Detail
          </ActionButton>
          {row.direct_sale ? (
            <>
              <ActionButton
                href={buildAdminDirectSalePrintRoute(row.direct_sale)}
                variant="outline"
                className="h-9 px-2.5 text-xs font-semibold gap-1 border-amber-300 bg-amber-50/70 hover:bg-amber-100 text-amber-900 shadow-xs"
                title="Open Modern Single-Page A4 Print Layout"
              >
                🖨️ Modern A4
              </ActionButton>
              <button
                type="button"
                onClick={() => setSigningSaleId(row.direct_sale as number)}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 text-xs font-semibold text-primary transition hover:bg-primary/20 shadow-xs cursor-pointer"
                title="Digitally sign invoice via Phone Touchscreen QR or Countertop Canvas"
              >
                <span>✍️ Sign</span>
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => {
              const isReg = Boolean(row.customer);
              const customerLink = isReg
                ? row.direct_sale
                  ? `/customer/direct-sales/${row.direct_sale}`
                  : "/customer/invoices"
                : "";
              openWhatsAppDirectModal({
                partyType: "CUSTOMER",
                isRegistered: isReg,
                phone: row.customer_phone_snapshot || "",
                name: row.customer_name_snapshot || "",
                customerId: row.customer || null,
                eventType: "BILL_INVOICE",
                amount: row.grand_total,
                paidAmount: row.received_total,
                balance: row.balance_total,
                status: row.status,
                ref: row.document_no || `INV-${row.id}`,
                itemsSummary: (row.lines || [])
                  .slice(0, 4)
                  .map((ln) => ln.description || "")
                  .filter(Boolean)
                  .join(", "),
                docUrl: customerLink,
                pdfApiPath: `/admin/invoices/${row.id}/pdf/`,
                pdfFilename: `invoice-${String(row.document_no || `INV-${row.id}`).replace(/\//g, "-")}.pdf`,
                date: row.invoice_date || "",
                sourceModel: "BillingInvoice",
                sourceId: String(row.id),
              });
            }}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-[#25D366]/40 bg-[#25D366]/10 hover:bg-[#25D366]/20 px-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300 transition cursor-pointer"
            title="Send Invoice to customer via WhatsApp Web / App"
          >
            <MessageCircle className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>WhatsApp</span>
          </button>
          {!["VOID", "CANCELLED", "REVERSED", "CREDITED_FULLY"].includes(String(row.status || "").toUpperCase()) &&
          Number(row.balance_total || 0) > 0 ? (
            <button
              type="button"
              onClick={() =>
                openDynamicUpiQrModal({
                  title: "Invoice Payment QR",
                  subtitle: `${row.document_no || `INV-${row.id}`} · ${row.customer_name_snapshot || "Customer"}`,
                  referenceNo: row.document_no || `INV-${row.id}`,
                  customerName: row.customer_name_snapshot || "",
                  customerPhone: row.customer_phone_snapshot || "",
                  customerId: row.customer || null,
                  defaultAmount: Number(row.balance_total || 0),
                  presets: [
                    {
                      label: "Invoice Balance Due",
                      amount: Number(row.balance_total || 0),
                      defaultNote: `Invoice ${row.document_no || `INV-${row.id}`}`,
                    },
                    ...(Number(row.grand_total || 0) > Number(row.balance_total || 0)
                      ? [
                          {
                            label: "Full Invoice Total",
                            amount: Number(row.grand_total || 0),
                            defaultNote: `Invoice ${row.document_no || `INV-${row.id}`} Full`,
                          },
                        ]
                      : []),
                  ],
                  sourceType: row.direct_sale ? "DIRECT_SALE" : "BILLING_INVOICE",
                  sourceId: row.direct_sale || row.id,
                })
              }
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 px-3 text-xs font-semibold text-indigo-800 dark:text-indigo-300 transition cursor-pointer"
              title="Generate and send UPI Payment QR for this invoice"
            >
              <QrCode className="size-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Payment QR</span>
            </button>
          ) : null}
          {row.direct_sale &&
          row.status === "POSTED" &&
          !["VOID", "CANCELLED", "REVERSED", "CREDITED_FULLY"].includes(String(row.status || "").toUpperCase()) &&
          Number(row.balance_total || 0) > 0 ? (
            <ActionButton
              href={`${ROUTES.admin.financeCollect}?workflow=direct-sale&sale_id=${row.direct_sale}`}
              variant="primary"
            >
              Collect Direct-Sale Balance
            </ActionButton>
          ) : null}
          {(row.next_actions || []).includes("VIEW_RECEIPTS") && row.direct_sale ? (
            <ActionButton href={`${ROUTES.admin.billingReceipts}?direct_sale=${row.direct_sale}`} variant="outline">
              View Receipts
            </ActionButton>
          ) : null}
        </div>
      ),
    },
  ];

  const latestPosted = rows.find((row) => row.status === "POSTED");

  return (
    <ERPPageShell
      className="receipt-print-page"
      eyebrow="Billing Document Control"
      title="Billing Invoices"
      subtitle="Retail and EMI billing documents with controlled approve/post flows."
      helperNote="Invoices stay inside the billing document rail. Posting remains explicit and separate from accounting books and cashier collection activity."
      helperTone="info"
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Billing", href: ROUTES.admin.billing },
        { label: "Invoices" },
      ]}
      actions={[
        {
          label: "WhatsApp Invoice Sender",
          onClick: () => openWhatsAppDirectModal({ eventType: "BILL_INVOICE" }),
          variant: "primary",
        },
        { href: ROUTES.admin.billingRegister, label: "Document Register", variant: "secondary" },
        { href: ROUTES.admin.billingDirectSales, label: "Direct Sales", variant: "secondary" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
      stats={[
        { label: "Invoices", value: loading ? "—" : rows.length, tone: "info" },
        { label: "Posted", value: loading ? "—" : invoiceStats.posted, tone: "success" },
        { label: "Total Value", value: loading ? "—" : accountingMoney(invoiceStats.totalValue), tone: "default" },
        { label: "Active Outstanding", value: loading ? "—" : accountingMoney(invoiceStats.outstanding), tone: !loading && invoiceStats.outstanding > 0 ? "warning" : "success" },
      ]}
    >
      <WorkspaceDirectory
        className="receipt-print-hide"
        title="Billing route map"
        description="Use the shared billing directory to move from invoice review into receipts, notes, contracts, and posted billing books."
        groups={BILLING_CONTROL_DIRECTORY_GROUPS}
      />

      <div className="receipt-print-hide">
        <EnterpriseDataTable
          data={rows}
          columns={columns}
          loading={loading}
          error={error}
          emptyTitle="No billing invoices found"
          emptyDescription="Create a billing invoice to start the retail or EMI-linked billing flow."
        />
      </div>

      <PrintActions
        className="mb-4"
        title="Modern Single-Page A4 Invoice Print & Signatures"
        description="Print the high-resolution single-page A4 document or capture customer & store digital signatures."
        buttonLabel={latestPosted?.direct_sale ? "🖨️ Open Modern Single-Page A4 PDF" : "Print / Save PDF"}
        onPrint={() => {
          if (latestPosted?.direct_sale) {
            window.location.href = buildAdminDirectSalePrintRoute(latestPosted.direct_sale);
          } else {
            window.print();
          }
        }}
        secondaryAction={
          latestPosted?.direct_sale ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSigningSaleId(latestPosted.direct_sale as number)}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3.5 text-xs font-semibold text-primary transition hover:bg-primary/20 shadow-xs cursor-pointer"
                title="Capture signatures via phone touchscreen QR or countertop canvas"
              >
                <span>✍️ Sign Invoice (Phone QR & Counter)</span>
              </button>
              <ActionButton
                href={buildAdminDirectSalePrintRoute(latestPosted.direct_sale)}
                variant="outline"
                className="h-9 px-3 text-xs font-semibold border-amber-300 text-amber-900 bg-amber-50/50 hover:bg-amber-100/50"
              >
                Single-Page A4 Layout
              </ActionButton>
            </div>
          ) : null
        }
      />

      <BillingPrintDocument
        title={latestPosted?.tax_mode === "GST" ? "GST Tax Invoice" : "Retail Invoice"}
        subtitle="Printable invoice preview sourced from posted billing records."
        reference={latestPosted?.document_no || latestPosted?.source_reference || "No posted invoice"}
        meta={latestPosted ? `Customer ${latestPosted.customer_name_snapshot || "Walk-in"}` : "Waiting for a posted invoice"}
        statusLabel={latestPosted?.status}
        statusToneClassName={
          latestPosted?.status === "POSTED"
            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
            : latestPosted?.status === "APPROVED"
            ? "border-amber-200 bg-amber-50 text-amber-700"
            : "border-border bg-muted text-foreground"
        }
        partyFields={[
          {
            label: "Customer",
            value: latestPosted?.customer_name_snapshot || latestPosted?.customer_name || "Walk-in",
            emphasize: true,
          },
          { label: "Phone", value: latestPosted?.customer_phone_snapshot || "—" },
          { label: "GSTIN", value: latestPosted?.customer_gstin || "—" },
          {
            label: "Branch",
            value: latestPosted?.branch_name || latestPosted?.branch_code || "Primary",
          },
        ]}
        referenceFields={[
          { label: "Invoice Date", value: latestPosted?.invoice_date || "—" },
          { label: "Billing Channel", value: latestPosted?.billing_channel || "—" },
          { label: "Tax Mode", value: latestPosted?.tax_mode || "—" },
          {
            label: "Source Ref",
            value:
              latestPosted?.direct_sale_no ||
              latestPosted?.source_reference ||
              latestPosted?.source_type ||
              "Manual",
          },
        ]}
        summaryFields={[
          { label: "Sub Total", value: accountingMoney(latestPosted?.subtotal || 0) },
          { label: "Tax Total", value: accountingMoney(latestPosted?.tax_total || 0) },
          { label: "Grand Total", value: accountingMoney(latestPosted?.grand_total || 0), emphasize: true },
          { label: "Received", value: accountingMoney(latestPosted?.received_total || 0) },
          { label: "Balance Due", value: accountingMoney(latestPosted?.balance_total || 0), emphasize: true },
        ]}
        detailFields={[
          { label: "Document Status", value: latestPosted?.status || "—" },
          {
            label: "Amount In Words",
            value: toAmountInWordsINR(latestPosted?.grand_total || 0),
          },
          {
            label: "Payment Reference",
            value: latestPosted?.source_reference || latestPosted?.direct_sale_no || "—",
          },
          { label: "Terms", value: latestPosted?.terms || "—" },
          { label: "Notes", value: latestPosted?.notes || "—" },
        ]}
        lineItems={(latestPosted?.lines || []).map((line) => ({
          description: line.description,
          quantity: line.quantity,
          unitPrice: accountingMoney(line.unit_price),
          lineTotal: accountingMoney(line.line_total),
        }))}
      />

      <AdminCancellationDialog
        open={cancelTarget !== null}
        sourceType="BILLING_INVOICE"
        sourceReference={cancelTarget?.document_no || `INV-${cancelTarget?.id || ""}`}
        currentStatus={cancelTarget?.status || ""}
        financialImpactSummary={`Grand total ${accountingMoney(cancelTarget?.grand_total || 0)} · Active receipts ${accountingMoney(cancelTarget?.active_receipt_total || 0)} · Void receipts ${accountingMoney(cancelTarget?.void_receipt_total || 0)} · Balance ${accountingMoney(cancelTarget?.balance_total || 0)}`}
        requiresReceiptReversal={Number(cancelTarget?.active_receipt_total || 0) > 0}
        affected={{
          receipts: Number(cancelTarget?.active_receipt_total || 0) > 0,
          invoices: true,
        }}
        onClose={() => {
          if (!cancelSubmitting) setCancelTarget(null);
        }}
        submitting={cancelSubmitting}
        confirmLabel={cancelTarget?.status === "POSTED" ? "Confirm invoice void" : "Confirm invoice cancellation"}
        onConfirm={async (payload) => {
          if (!cancelTarget) return;
          setCancelSubmitting(true);
          try {
            await cancelBillingInvoice(cancelTarget.id, {
              ...payload,
              reversal_policy: cancelTarget.status === "POSTED" ? "CREATE_CREDIT_NOTE" : "NONE",
            });
            setCancelTarget(null);
            await loadPage();
          } catch (err) {
            throw new Error(accountingErrorMessage(err, "Invoice cancellation failed."));
          } finally {
            setCancelSubmitting(false);
          }
        }}
      />

      {signingSaleId && (
        <DirectSaleSignatureModal
          saleId={signingSaleId}
          isOpen={signingSaleId !== null}
          onClose={() => setSigningSaleId(null)}
          onSignatureSaved={() => {
            loadPage();
          }}
        />
      )}
    </ERPPageShell>
  );
}
