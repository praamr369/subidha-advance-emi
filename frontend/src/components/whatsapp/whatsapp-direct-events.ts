// frontend/src/components/whatsapp/whatsapp-direct-events.ts
// Lightweight event launcher extracted from WhatsAppDirectSenderModal.tsx
// so callers do not eagerly bundle the 4,100+ line modal component.

export type PartyCategory = "CUSTOMER" | "VENDOR" | "PARTNER" | "STAFF" | "DIRECT";
export type CommunicationChannel = "whatsapp" | "email" | "hybrid";

export type WhatsAppDirectInitialData = {
  partyType?: PartyCategory;
  partyId?: number | null;
  phone?: string;
  email?: string;
  name?: string;
  customerId?: number | null;
  subscriptionId?: number | null;
  initialChannel?: CommunicationChannel;
  isRegistered?: boolean;
  eventType?: string;
  amount?: string | number;
  ref?: string;
  receipt?: string;
  docUrl?: string;
  pdfApiPath?: string;
  pdfFilename?: string;
  itemsSummary?: string;
  product?: string;
  date?: string;
  offerText?: string;
  text?: string;
  deliveryDate?: string;
  paymentMode?: string;
  balance?: string | number;
  deductionAmount?: string | number;
  netAmount?: string | number;
  recoveredAmount?: string | number;
  presentDays?: string | number;
  absentDays?: string | number;
  overtimeHours?: string | number;
  customerName?: string;
  period?: string;
  username?: string;
  passwordHint?: string;
  portalUrl?: string;
  tenure?: string | number;
  sfemiId?: string;
  status?: string;
  reason?: string;
  poRef?: string;
  customerCount?: string | number;
  activeContracts?: string | number;
  customerSummary?: string;
  paidAmount?: string | number;
  month?: string | number;
  planLabel?: string;
  dueDate?: string;
  batchCode?: string;
  billingDay?: string;
  language?: "en" | "hi" | "bn";
  sourceModel?: string;
  sourceId?: string;
};

export const WHATSAPP_DIRECT_EVENT_NAME = "subidha:open-whatsapp-direct";

/** Dispatch custom event so any button in the app can open the sender modal */
export function openWhatsAppDirectModal(data?: WhatsAppDirectInitialData) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<WhatsAppDirectInitialData>(WHATSAPP_DIRECT_EVENT_NAME, {
        detail: data || {},
      })
    );
  }
}
