// Single source of truth for payment instruments across collection + payable
// forms. Solopreneur model: cash desk + one Bank/UPI holding account. Every
// non-cash instrument (UPI scanner, transfer, cheque, deposit) settles into the
// same bank account — only the process differs. Card and payment gateway are
// intentionally excluded (legacy records may still carry them).

export const PAYMENT_METHOD_OPTIONS = [
  { value: "CASH", label: "Cash" },
  { value: "UPI", label: "UPI" },
  { value: "TRANSFER", label: "Bank Transfer" },
  { value: "CHEQUE", label: "Cheque" },
  { value: "DEPOSIT", label: "Bank Deposit" },
] as const;

export type PaymentMethodValue = (typeof PAYMENT_METHOD_OPTIONS)[number]["value"];

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: "Cash",
  UPI: "UPI",
  TRANSFER: "Bank Transfer",
  CHEQUE: "Cheque",
  DEPOSIT: "Bank Deposit",
  // Legacy values kept only so historical records render a friendly label.
  BANK: "Bank",
  CARD: "Card",
};

/** A method settles to cash only when it is CASH; everything else is Bank/UPI. */
export function isCashMethod(method: string | null | undefined): boolean {
  return (method || "").toUpperCase() === "CASH";
}

const ONLINE_PAYMENT_METHODS = new Set([
  "UPI",
  "TRANSFER",
  "BANK_TRANSFER",
  "BANK",
  "DEPOSIT",
  "ONLINE",
  "CARD",
  "NETBANKING",
  "IMPS",
  "NEFT",
  "RTGS",
  "RAZORPAY",
  "WALLET",
]);

const ONLINE_FINANCE_ACCOUNT_KINDS = new Set(["UPI", "BANK", "PAYMENT_GATEWAY"]);

/** Return true when the method (or selected FinanceAccount kind) is an online/digital channel requiring a UTR / Transaction Reference No. */
export function isOnlinePaymentMethod(
  method: string | null | undefined,
  accountKind?: string | null | undefined,
): boolean {
  const normalizedMethod = (method || "").trim().toUpperCase();
  if (normalizedMethod) {
    return ONLINE_PAYMENT_METHODS.has(normalizedMethod);
  }
  const normalizedKind = (accountKind || "").trim().toUpperCase();
  return ONLINE_FINANCE_ACCOUNT_KINDS.has(normalizedKind);
}

/** Label text for transaction/UTR reference inputs across collection and payment screens. */
export function referenceFieldLabel(
  method: string | null | undefined,
  accountKind?: string | null | undefined,
): string {
  return isOnlinePaymentMethod(method, accountKind)
    ? "UTR / Transaction Reference No. *"
    : "Reference No. (Optional)";
}

/** Input placeholder for transaction/UTR reference inputs. */
export function referenceFieldPlaceholder(
  method: string | null | undefined,
  accountKind?: string | null | undefined,
): string {
  return isOnlinePaymentMethod(method, accountKind)
    ? "Enter mandatory UTR / IMPS / UPI Txn Ref No."
    : "Optional manual / receipt note";
}
