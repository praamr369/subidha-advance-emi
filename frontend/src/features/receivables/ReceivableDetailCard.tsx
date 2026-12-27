"use client";

import { QrCode } from "lucide-react";

import { openDynamicUpiQrModal, type DynamicUpiQrSourceType, type UpiQrPreset } from "@/components/payments/dynamic-upi-qr-events";
import { formatCurrency } from "@/lib/format";
import type { UnifiedReceivableResult } from "@/services/receivables";

interface ReceivableDetailCardProps {
  receivable: UnifiedReceivableResult;
}

export default function ReceivableDetailCard({ receivable }: ReceivableDetailCardProps) {
  const dueAmt = Number(receivable.due_amount || 0);
  const overdueAmt = Number(receivable.overdue_amount || 0);
  const refLabel = receivable.display_reference || receivable.reference_no || `REC-${receivable.source_id ?? ""}`;

  function handleOpenQr() {
    const qrSourceMap: Record<string, DynamicUpiQrSourceType> = {
      ADVANCE_EMI: "EMI",
      RENT: "RENT",
      LEASE: "LEASE",
      DIRECT_SALE: "DIRECT_SALE",
      LEGACY_RECEIVABLE: "LEGACY_RECEIVABLE",
    };
    const presets: UpiQrPreset[] = [];
    if (overdueAmt > 0 && overdueAmt < dueAmt) {
      presets.push({ label: "Overdue Portion", amount: overdueAmt, defaultNote: `Overdue ${refLabel}` });
    }
    if (dueAmt > 0) {
      presets.push({ label: "Full Due", amount: dueAmt, defaultNote: `Payment ${refLabel}` });
    }
    openDynamicUpiQrModal({
      title: `${receivable.source_type.replace("_", " ")} Payment QR`,
      subtitle: `${refLabel} · ${receivable.customer_name || "Customer"}`,
      referenceNo: refLabel,
      customerName: receivable.customer_name || "",
      customerPhone: receivable.phone_masked || "",
      customerId: receivable.customer_id ?? null,
      defaultAmount: dueAmt > 0 ? dueAmt : undefined,
      presets,
      sourceType: qrSourceMap[receivable.source_type] || "OUTSTANDING",
      sourceId: receivable.source_id ?? undefined,
    });
  }

  return (
    <div className="mb-6 rounded-xl border bg-card text-card-foreground shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-4">
        <div>
          <h3 className="text-lg font-semibold leading-none tracking-tight">
            Billing Details Confirmation
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            Verify the customer and contract information before posting collection.
          </p>
        </div>
        <button
          type="button"
          onClick={handleOpenQr}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-500/20 dark:text-indigo-300 cursor-pointer"
        >
          <QrCode className="h-3.5 w-3.5" />
          <span>Send Payment QR</span>
        </button>
      </div>
      <div className="p-6 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        <div className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Customer Name</p>
          <p className="font-medium">{receivable.customer_name || "N/A"}</p>
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Phone</p>
          <p className="font-medium">{receivable.phone_masked || "N/A"}</p>
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Reference / Invoice</p>
          <p className="font-medium">{receivable.display_reference || receivable.reference_no}</p>
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Type</p>
          <p className="font-medium">{receivable.source_type}</p>
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Product Summary</p>
          <p className="font-medium">{receivable.product_summary || "N/A"}</p>
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Amount Due</p>
          <p className="font-medium text-emerald-600">
            {formatCurrency(Number(receivable.due_amount) || 0)}
          </p>
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-muted-foreground">Contract Total</p>
          <p className="font-medium">
            {formatCurrency(Number(receivable.total_amount) || 0)}
          </p>
        </div>
      </div>
    </div>
  );
}
