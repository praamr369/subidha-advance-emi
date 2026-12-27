// frontend/src/components/payments/dynamic-upi-qr-events.ts
// Lightweight event launcher extracted from DynamicUpiQrModal.tsx
// so callers do not eagerly bundle the 790+ line QR modal component.

export type DynamicUpiQrSourceType =
  | "DIRECT_SALE"
  | "SUBSCRIPTION"
  | "EMI"
  | "RENT"
  | "LEASE"
  | "BILLING_INVOICE"
  | "LEGACY_RECEIVABLE"
  | "OUTSTANDING"
  | "CUSTOM";

export type UpiQrPreset = {
  label: string;
  amount: number | string;
  description?: string;
  defaultNote?: string;
};

export interface DynamicUpiQrModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  referenceNo?: string;
  customerName?: string;
  customerPhone?: string;
  customerId?: number | null;
  defaultAmount?: number | string;
  presets?: UpiQrPreset[];
  sourceType?: DynamicUpiQrSourceType;
  sourceId?: number | string;
}

export type DynamicUpiQrLaunchPayload = Omit<DynamicUpiQrModalProps, "isOpen" | "onClose">;

export const DYNAMIC_UPI_QR_EVENT_NAME = "subidha:open-dynamic-upi-qr";

/** Dispatch global event so any outstanding, collection, billing, or customer workbench can open the Payment QR modal. */
export function openDynamicUpiQrModal(payload: DynamicUpiQrLaunchPayload): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<DynamicUpiQrLaunchPayload>(DYNAMIC_UPI_QR_EVENT_NAME, {
        detail: payload,
      })
    );
  }
}
