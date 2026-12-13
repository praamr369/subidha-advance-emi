"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import {
  DocumentAmountSummary,
  DocumentAuditFooter,
  DocumentHeader,
  DocumentLineItemsTable,
  DocumentMetadataGrid,
  DocumentPage,
  DocumentPartyPanel,
  DocumentSignatureBlock,
  DocumentTermsBlock,
  DocumentTitleStrip,
  type DocumentLineItem,
} from "@/components/documents/document-shell";
import { PrintToolbar } from "@/components/documents/print-toolbar";
import { useLiveDocumentTheme, type DocumentCopyLabel } from "@/lib/documents/document-theme";
import {
  documentStatusWatermark,
  formatDocumentDate,
  formatDocumentMoney,
  numberToIndianWords,
  safeDocumentText,
} from "@/lib/documents/formatters";
import { buildAdminB2bSaleRoute } from "@/lib/route-builders";
import { getB2bVendorSale, type B2BVendorSale } from "@/services/b2b-sales";

function buildLineItems(sale: B2BVendorSale): DocumentLineItem[] {
  return (sale.lines || []).map((line, index) => {
    const taxTotal =
      Number(line.cgst_amount || 0) + Number(line.sgst_amount || 0) + Number(line.igst_amount || 0);
    return {
      key: line.id || `${index}-${line.description}`,
      description: line.description || `Item ${index + 1}`,
      code: [line.sku_snapshot, line.product_code_snapshot, line.hsn_sac_code ? `HSN ${line.hsn_sac_code}` : ""]
        .map((p) => (p || "").trim())
        .filter(Boolean)
        .join(" · "),
      quantity: `${line.quantity} ${line.unit_of_measure_snapshot || "PCS"}`,
      rate: formatDocumentMoney(line.unit_price),
      discount: formatDocumentMoney(line.discount_amount),
      tax: sale.tax_mode === "GST" ? formatDocumentMoney(taxTotal) : "₹0.00",
      total: formatDocumentMoney(line.line_total),
    };
  });
}

export default function B2bVendorSalePrintPage() {
  const params = useParams<{ id: string }>();
  const [sale, setSale] = useState<B2BVendorSale | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copyLabel, setCopyLabel] = useState<DocumentCopyLabel>("Original");
  const docTheme = useLiveDocumentTheme();

  useEffect(() => {
    const id = Number(params.id);
    if (!Number.isFinite(id) || id < 1) {
      setError("Invalid B2B bill ID.");
      setLoading(false);
      return;
    }
    getB2bVendorSale(id)
      .then((res) => {
        setSale(res);
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load B2B bill.");
      })
      .finally(() => setLoading(false));
  }, [params.id]);

  if (loading) {
    return <div className="p-8 text-center text-sm text-muted-foreground">Preparing B2B bill preview…</div>;
  }
  if (error || !sale) {
    return <div className="p-8 text-center text-sm text-rose-600">{error || "B2B bill not found."}</div>;
  }

  const isGst = sale.tax_mode === "GST";
  const isTransfer = sale.transaction_kind === "VENDOR_TRANSFER";
  const docTitle = isGst
    ? isTransfer
      ? "B2B TAX INVOICE / STOCK TRANSFER"
      : "B2B WHOLESALE TAX INVOICE"
    : isTransfer
    ? "VENDOR STOCK TRANSFER CHALLAN (NON-GST)"
    : "B2B WHOLESALE BILL (NON-GST)";

  const amountRows: Array<{ label: string; value: string; strong?: boolean }> = [
    { label: "Subtotal (Wholesale)", value: formatDocumentMoney(sale.subtotal) },
    { label: "Discount", value: `-${formatDocumentMoney(sale.discount_total)}` },
    { label: "Taxable Value", value: formatDocumentMoney(sale.taxable_total) },
  ];
  if (isGst) {
    if (Number(sale.igst_total) > 0) {
      amountRows.push({ label: "IGST", value: formatDocumentMoney(sale.igst_total) });
    } else {
      amountRows.push({ label: "CGST", value: formatDocumentMoney(sale.cgst_total) });
      amountRows.push({ label: "SGST", value: formatDocumentMoney(sale.sgst_total) });
    }
  }
  amountRows.push({ label: "Grand Total", value: formatDocumentMoney(sale.grand_total), strong: true });
  amountRows.push({ label: "Paid / Offset", value: formatDocumentMoney(sale.received_total) });
  amountRows.push({ label: "Balance Receivable", value: formatDocumentMoney(sale.balance_total), strong: true });

  return (
    <div className="min-h-screen bg-muted/30 pt-20 pb-12 print:bg-white print:pt-0 print:pb-0">
      <PrintToolbar
        copyLabel={copyLabel}
        onCopyLabelChange={setCopyLabel}
        backHref={buildAdminB2bSaleRoute(sale.id)}
      />
      <DocumentPage watermark={documentStatusWatermark(sale.status)} theme={docTheme}>
        <DocumentHeader
          copyLabel={copyLabel}
          documentNo={sale.bill_no || `B2B-${sale.id}`}
          documentDate={formatDocumentDate(sale.sale_date)}
        />
        <DocumentTitleStrip
          title={docTitle}
          subtitle={`${isTransfer ? "Material / Stock Transfer" : "Wholesale B2B Supply"} · ${isGst ? "GST Registered Supply" : "Non-GST Supply"}`}
          status={sale.status}
        />
        <DocumentPartyPanel
          parties={[
            {
              title: "Supplier / Billed By",
              name: docTheme.businessName || "Subidha Furniture",
              address: (docTheme.addressLines || []).join(", "),
              phone: docTheme.phone || null,
              email: docTheme.email || null,
              gstin: docTheme.gstLabel || null,
            },
            {
              title:
                sale.buyer_type === "WALKIN_UNREGISTERED"
                  ? "Billed To (Walk-in / Unregistered Buyer)"
                  : "Billed / Transferred To (Vendor)",
              name: sale.vendor_name_snapshot,
              address: [
                sale.vendor_address_snapshot,
                sale.place_of_supply_state_code ? `POS State: ${sale.place_of_supply_state_code}` : "",
              ]
                .filter(Boolean)
                .join(" · "),
              phone: sale.vendor_phone_snapshot || null,
              gstin: sale.vendor_gstin_snapshot || "Unregistered",
            },
          ]}
        />
        <DocumentMetadataGrid
          items={[
            { label: "Bill / Challan No", value: safeDocumentText(sale.bill_no) },
            { label: "Bill Date", value: formatDocumentDate(sale.sale_date) },
            { label: "Due Date", value: sale.due_date ? formatDocumentDate(sale.due_date) : "On Receipt" },
            { label: "Reference / PO", value: safeDocumentText(sale.reference_no) },
            { label: "Dispatch Location", value: safeDocumentText(sale.stock_location_name, "Default Warehouse") },
            { label: "Journal Voucher", value: safeDocumentText(sale.journal_entry_no, "Pending Post") },
          ]}
        />
        <DocumentLineItemsTable items={buildLineItems(sale)} />
        <div className="mt-4 grid gap-4 sm:grid-cols-2 items-start">
          <div className="rounded-lg border p-3 text-xs space-y-1.5">
            <div className="font-semibold uppercase tracking-wide text-muted-foreground">Amount in Words</div>
            <div className="font-medium text-foreground">{numberToIndianWords(sale.grand_total)}</div>
            {sale.notes ? (
              <div className="pt-2 text-muted-foreground">
                <span className="font-semibold text-foreground">Remarks: </span>
                {sale.notes}
              </div>
            ) : null}
          </div>
          <DocumentAmountSummary rows={amountRows} />
        </div>
        <DocumentTermsBlock
          terms={
            sale.terms
              ? sale.terms.split("\n").filter(Boolean)
              : [
                  "Goods supplied/transferred under B2B wholesale billing terms.",
                  "This bill is recorded in the Vendor Ledger and reconciled against payments or purchase payables.",
                ]
          }
        />
        <DocumentSignatureBlock
          labels={["Receiver / Vendor Signature", "Authorized Signatory"]}
        />
        <DocumentAuditFooter />
      </DocumentPage>
    </div>
  );
}
