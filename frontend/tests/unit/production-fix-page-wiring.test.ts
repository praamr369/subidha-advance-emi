import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const rootDir = process.cwd();

const collectPageSource = readFileSync(
  join(rootDir, "src/domains/payments/pages/AdminPaymentCollectPage.tsx"),
  "utf8"
);
const adjustmentsPageSource = readFileSync(
  join(rootDir, "src/app/(dashboard)/admin/inventory/adjustments/page.tsx"),
  "utf8"
);

test("collect page wires UnifiedReceivableSearchPanel and AdminUniversalCollectForm", () => {
  assert.ok(collectPageSource.includes("<UnifiedReceivableSearchPanel"));
  assert.ok(collectPageSource.includes("<AdminUniversalCollectForm"));
});

test("collect page wires ReceivableDetailCard and ReceivableWorkbenchPanel", () => {
  assert.ok(collectPageSource.includes("<ReceivableDetailCard"));
  assert.ok(collectPageSource.includes("<ReceivableWorkbenchPanel"));
});

test("collect page handles successful collection and exposes receipt download action", () => {
  assert.ok(collectPageSource.includes("Payment Collected Successfully"));
  assert.ok(collectPageSource.includes("downloadAuthenticatedFile"));
  assert.ok(collectPageSource.includes("Download Receipt PDF"));
});

test("collect page filters finance accounts to active ones for payment collection", () => {
  assert.ok(collectPageSource.includes('for_payment_collection: "true"'));
  assert.ok(collectPageSource.includes("account.is_active"));
});

test("adjustments register separates load errors from posting/validation errors", () => {
  // The data table only receives the load error surface.
  assert.ok(adjustmentsPageSource.includes("error={loadError}"));
  assert.ok(adjustmentsPageSource.includes("setFormError"));
  assert.ok(adjustmentsPageSource.includes("setActionError"));
  // A posting blocker must never be routed into the table's load-error prop.
  assert.ok(!adjustmentsPageSource.includes("error={error}"));
});

test("adjustments register disables Post when the row cannot be posted", () => {
  assert.ok(adjustmentsPageSource.includes("disabled={row.can_post === false}"));
  assert.ok(adjustmentsPageSource.includes("adjustmentRowBlockerLabel"));
});

test("adjustment form labels the unit cost field and previews line valuation", () => {
  assert.ok(adjustmentsPageSource.includes("Unit cost for this adjustment"));
  assert.ok(adjustmentsPageSource.includes("computeLineValuationPreview"));
  assert.ok(adjustmentsPageSource.includes("No standard cost on this item. Enter unit cost before posting."));
  assert.ok(adjustmentsPageSource.includes("Not available"));
});

test("DynamicUpiQrModal supports all outstanding source types, masked-phone fallback, and global host", () => {
  const modalSource = readFileSync(
    join(rootDir, "src/components/payments/DynamicUpiQrModal.tsx"),
    "utf8"
  );
  const eventsSource = readFileSync(
    join(rootDir, "src/components/payments/dynamic-upi-qr-events.ts"),
    "utf8"
  );
  for (const kind of [
    "DIRECT_SALE",
    "SUBSCRIPTION",
    "EMI",
    "RENT",
    "LEASE",
    "BILLING_INVOICE",
    "LEGACY_RECEIVABLE",
    "OUTSTANDING",
    "CUSTOM",
  ]) {
    assert.ok(eventsSource.includes(`"${kind}"`), `Missing source type ${kind}`);
  }
  assert.ok(eventsSource.includes("export function openDynamicUpiQrModal"));
  assert.ok(modalSource.includes("openDynamicUpiQrModal"));
  assert.ok(modalSource.includes("export function DynamicUpiQrModalHost"));
  assert.ok(modalSource.includes('rawPhone.includes("*")'));
  assert.ok(modalSource.includes("function escapeHtml"));

  const shellSource = readFileSync(
    join(rootDir, "src/components/layout/DashboardShell.tsx"),
    "utf8"
  );
  assert.ok(shellSource.includes("<DynamicUpiQrModalHost />"));
  assert.ok(shellSource.includes('(role === "ADMIN" || role === "CASHIER") ? <WhatsAppDirectSenderModal />'));
});

test("UPI Payment QR send action is wired across all outstanding, overdue, invoice, B2B, customer, and cashier pages", () => {
  const qrWiredFiles = [
    "src/app/(dashboard)/admin/outstandings/page.tsx",
    "src/components/outstandings/OutstandingSchedulePenaltyDrawer.tsx",
    "src/features/receivables/UnifiedReceivableSearchPanel.tsx",
    "src/features/receivables/ReceivableDetailCard.tsx",
    "src/app/(dashboard)/admin/collections/page.tsx",
    "src/app/(dashboard)/admin/emis/overdue/page.tsx",
    "src/app/(dashboard)/admin/reports/overdue/page.tsx",
    "src/app/(dashboard)/admin/billing/invoices/page.tsx",
    "src/app/(dashboard)/admin/billing/b2b-sales/page.tsx",
    "src/app/(dashboard)/admin/billing/b2b-sales/[id]/page.tsx",
    "src/app/(dashboard)/admin/customers/page.tsx",
    "src/app/(dashboard)/admin/customers/[id]/page.tsx",
    "src/app/(dashboard)/cashier/collect/page.tsx",
    "src/features/direct-sale/components/CashierDirectSaleCollectPanel.tsx",
    "src/components/whatsapp/WhatsAppDirectSenderModal.tsx",
  ];
  for (const relPath of qrWiredFiles) {
    const content = readFileSync(join(rootDir, relPath), "utf8");
    assert.ok(
      content.includes("openDynamicUpiQrModal"),
      `${relPath} must wire openDynamicUpiQrModal`
    );
  }
});

test("accountingErrorMessage guards against leaking raw HTML error pages", () => {
  const sharedSource = readFileSync(
    join(rootDir, "src/components/accounting/shared.tsx"),
    "utf8"
  );
  assert.ok(sharedSource.includes("looksLikeHtmlError"));
  assert.ok(sharedSource.includes("<!doctype html"));
});

test("ReviewRequestWhatsAppButton builds webapp and Google review WhatsApp links and is wired to bills, contracts, and customers", () => {
  const buttonSource = readFileSync(
    join(rootDir, "src/components/reviews/ReviewRequestWhatsAppButton.tsx"),
    "utf8"
  );
  assert.ok(buttonSource.includes("getPublicReviews"));
  assert.ok(buttonSource.includes("google_write_url"));
  assert.ok(buttonSource.includes("/reviews"));
  assert.ok(buttonSource.includes("openWhatsAppDirectModal"));
  assert.ok(buttonSource.includes("text: reviewMessage"));
  assert.ok(!/lucky\s*(plan|draw|id)/i.test(buttonSource));

  const wiredPages = [
    "src/app/(dashboard)/admin/billing/direct-sale/[id]/page.tsx",
    "src/app/(dashboard)/admin/subscriptions/[id]/page.tsx",
    "src/app/(dashboard)/admin/customers/[id]/page.tsx",
  ];
  for (const relPath of wiredPages) {
    const pageSource = readFileSync(join(rootDir, relPath), "utf8");
    assert.ok(pageSource.includes("ReviewRequestWhatsAppButton"), `Missing ReviewRequestWhatsAppButton in ${relPath}`);
    assert.ok(pageSource.includes("customerPhone="), `Missing customerPhone prop in ${relPath}`);
  }
});
