import { apiFetch } from "@/lib/api";

export type CollectionSplit = {
  amount: string;
  payment_method: "CASH" | "UPI" | "TRANSFER" | "CHEQUE" | "DEPOSIT" | "BANK" | "CARD";
  finance_account_id: number;
  reference_no?: string;
};

export type UnifiedCollectionPayload = {
  source_type: string;
  source_id: number;
  amount: string;
  payment_method: "CASH" | "UPI" | "TRANSFER" | "CHEQUE" | "DEPOSIT" | "BANK" | "CARD";
  finance_account_id: number;
  /** Split tender: when present, amounts must sum to `amount`. */
  splits?: CollectionSplit[];
  reference_no?: string;
  notes?: string;
  note?: string;
  receipt_date?: string;
  payment_date?: string;
  branch_id?: number | null;
  cash_counter_id?: number | null;
  idempotency_key?: string;
};

export type UnifiedCollectionSplitResult = {
  amount: string;
  payment_method: string;
  finance_account_id: number;
  receipt_id?: number | string | null;
  receipt_no?: string | null;
  receipt_number?: string | null;
  receipt_pdf_path?: string;
  receipt_pdf_filename?: string;
  payment_id?: number | null;
  rent_lease_collection_id?: number | null;
  created?: boolean;
};

export type UnifiedCollectionResponse = {
  detail?: string;
  receipt_status?: string;
  message?: string;
  source_type?: string;
  receipt_id?: number | string | null;
  receipt_no?: string | null;
  receipt_number?: string | null;
  receipt_pdf_path?: string;
  receipt_pdf_filename?: string;
  rent_lease_collection_id?: number | null;
  rent_lease_collection_number?: string | null;
  deposit_source_transaction_id?: number | null;
  deposit_source_reference?: string | null;
  legacy_settlement_id?: number | null;
  collection_no?: string | null;
  amount_collected?: string;
  payment_method?: string;
  payment_date?: string;
  reference_no?: string;
  contract_reference?: string;
  subscription_id?: number | null;
  payment_id?: number | null;
  customer_id?: number | null;
  customer_name?: string;
  customer_phone?: string;
  customer_email?: string;
  split_payment?: boolean;
  split_count?: number;
  splits?: UnifiedCollectionSplitResult[];
  [key: string]: unknown;
};

export async function processUnifiedCollection(payload: UnifiedCollectionPayload) {
  return apiFetch<UnifiedCollectionResponse>("/admin/receivables/collect/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
