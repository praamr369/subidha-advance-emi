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

test("rent/lease actual dates setup, amendment, and per-item overstay daily yield UI are wired cleanly", () => {
  const contractsSvc = readFileSync(join(rootDir, "src/services/contracts.ts"), "utf8");
  assert.ok(contractsSvc.includes("export async function getContractDates"));
  assert.ok(contractsSvc.includes("export async function amendContractDates"));
  assert.ok(contractsSvc.includes("export async function getContractOverstayPreview"));
  assert.ok(contractsSvc.includes("export async function chargeContractOverstay"));

  const lifecyclePage = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/subscriptions/[id]/lifecycle/page.tsx"),
    "utf8"
  );
  assert.ok(lifecyclePage.includes("Contract Dates Setup & Amendment"));
  assert.ok(lifecyclePage.includes("Overstay / Holdover Charge (Per-Item Daily Yield from Security Deposit)"));
  assert.ok(lifecyclePage.includes("amendContractDates("));
  assert.ok(lifecyclePage.includes("chargeContractOverstay("));

  const createPage = readFileSync(
    join(rootDir, "src/domains/subscriptions/pages/SubscriptionCreatePage.tsx"),
    "utf8"
  );
  assert.ok(createPage.includes("Actual Dates &amp; Overstay Yield Setup"));
  assert.ok(createPage.includes("collection_start_date"));
  assert.ok(createPage.includes("overstay_daily_yield_percent"));
  assert.ok(createPage.includes("overstay_days_basis"));

  const detailPage = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/subscriptions/[id]/page.tsx"),
    "utf8"
  );
  assert.ok(detailPage.includes("Actual Contract Dates &amp; Overstay Status"));
  assert.ok(detailPage.includes("currentCollectionStartDate"));

  const settleModal = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/subscriptions/[id]/SettleRentLeaseContractModal.tsx"),
    "utf8"
  );
  assert.ok(settleModal.includes("preview.overstay"));

  const scheduleModal = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/subscriptions/[id]/GenerateRentLeaseLedgerModal.tsx"),
    "utf8"
  );
  assert.ok(scheduleModal.includes("collection_start_date"));

  const printPage = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/rent-lease/contracts/[id]/contract/print/page.tsx"),
    "utf8"
  );
  assert.ok(printPage.includes("contract_terms_bundle"));
  assert.ok(printPage.includes("Collection Start Date"));
  assert.ok(printPage.includes("Security Deposit Date"));
  assert.ok(printPage.includes("Product Handover Date"));
  assert.ok(printPage.includes("Contract End / Return Due"));
  assert.ok(printPage.includes("Overstay Daily Yield"));
  assert.ok(printPage.includes("Security Deposit, Damage Grades &amp; Refund Policy"));
  assert.ok(printPage.includes("Recorded Overstay Daily Yield Deductions"));
  assert.ok(printPage.includes("Date Amendment History (Audited)"));
});

test("Hybrid Gmail SMTP + WhatsApp Universal Party Hub is wired cleanly with SFEMI terminology", () => {
  const eventsFile = readFileSync(
    join(rootDir, "src/components/whatsapp/whatsapp-direct-events.ts"),
    "utf8"
  );
  assert.ok(eventsFile.includes('export type CommunicationChannel = "whatsapp" | "email" | "hybrid"'));
  assert.ok(eventsFile.includes("email?: string"));
  assert.ok(eventsFile.includes("subscriptionId?: number | null"));

  const svcFile = readFileSync(join(rootDir, "src/services/whatsapp.ts"), "utf8");
  assert.ok(svcFile.includes("export function getHybridEmailStatus"));
  assert.ok(svcFile.includes("/reminders/whatsapp/email-status/"));
  assert.ok(svcFile.includes("export function sendHybridEmail"));
  assert.ok(svcFile.includes("/reminders/whatsapp/send-email/"));
  assert.ok(svcFile.includes("export function getHybridEmailLogs"));
  assert.ok(svcFile.includes("/reminders/whatsapp/email-logs/"));

  const modalFile = readFileSync(
    join(rootDir, "src/components/whatsapp/WhatsAppDirectSenderModal.tsx"),
    "utf8"
  );
  assert.ok(modalFile.includes("WhatsApp &amp; Gmail Hybrid · Universal Party Hub"));
  assert.ok(modalFile.includes("Gmail SMTP Ready"));
  assert.ok(modalFile.includes("/admin/settings/business-setup/email-smtp"));
  assert.ok(modalFile.includes("Gmail (SMTP)"));
  assert.ok(modalFile.includes("Hybrid (Both)"));
  assert.ok(modalFile.includes("Attach PDF Document"));
  assert.ok(modalFile.includes("Include EMI / Rent Schedule"));
  assert.ok(modalFile.includes("Send via Gmail (SMTP)"));
  assert.ok(modalFile.includes("Send Gmail + Open WhatsApp Web"));
  assert.ok(modalFile.includes("2. Sent (Gmail SMTP Accepted)"));
  assert.ok(modalFile.includes("Gmail Delivery Log"));
  assert.ok(!modalFile.toLowerCase().includes("lucky plan"));
  assert.ok(!modalFile.toLowerCase().includes("lucky draw"));
  assert.ok(!modalFile.toLowerCase().includes("lucky id"));

  const rentPrintPage = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/rent-lease/contracts/[id]/contract/print/page.tsx"),
    "utf8"
  );
  assert.ok(rentPrintPage.includes("email: customer?.email"));
  assert.ok(rentPrintPage.includes("subscriptionId: subscription.id"));

  const emiPrintPage = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/subscriptions/[id]/contract/print/page.tsx"),
    "utf8"
  );
  assert.ok(emiPrintPage.includes("email: customer?.email"));
  assert.ok(emiPrintPage.includes("subscriptionId: subscription.id"));
});

test("Rent/lease closing settlement shows deposit deductions with reasons, PDF share, QR, and Cash/UPI/Bank collection", () => {
  const settleModal = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/subscriptions/[id]/SettleRentLeaseContractModal.tsx"),
    "utf8"
  );
  assert.ok(settleModal.includes("depositDeductions"));
  assert.ok(settleModal.includes("Send Payment QR (UPI)"));
  assert.ok(settleModal.includes("Collect Balance (QR Ref / UPI / Bank / Cash)"));
  assert.ok(settleModal.includes("processUnifiedCollection("));
  assert.ok(settleModal.includes("Send Closing PDF (WhatsApp + Gmail)"));
  assert.ok(settleModal.includes("Customer shortfall beyond deposit"));
  assert.ok(settleModal.includes('eventType: "DEPOSIT_SETTLEMENT"'));
  assert.ok(settleModal.includes("deductionAmount:"));
  assert.ok(settleModal.includes("netAmount:"));

  const lifecyclePage = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/subscriptions/[id]/lifecycle/page.tsx"),
    "utf8"
  );
  assert.ok(lifecyclePage.includes("Closing Settlement · Remaining Security Deposit & Balance Collection"));
  assert.ok(lifecyclePage.includes("SettleRentLeaseContractModal"));
  assert.ok(lifecyclePage.includes("Send Contract PDF (WhatsApp + Gmail)"));
  assert.ok(lifecyclePage.includes("Send Closing PDF (WhatsApp + Gmail)"));
  assert.ok(lifecyclePage.includes("Send Payment QR (UPI)"));
  assert.ok(lifecyclePage.includes("openDynamicUpiQrModal("));
  assert.ok(lifecyclePage.includes("openWhatsAppDirectModal("));
  assert.ok(lifecyclePage.includes('eventType: "DEPOSIT_SETTLEMENT"'));

  const modalFile = readFileSync(
    join(rootDir, "src/components/whatsapp/WhatsAppDirectSenderModal.tsx"),
    "utf8"
  );
  assert.ok(modalFile.includes('label: "Closing Contract"'));
  assert.ok(modalFile.includes("Contract Closing & Security Deposit Settlement"));
  assert.ok(modalFile.includes("Deduction Reason / Breakdown"));
  assert.ok(modalFile.includes("Balance / Shortfall Due (₹)"));
  assert.ok(modalFile.includes("if (data.deductionAmount !== undefined)"));
  assert.ok(modalFile.includes("if (data.netAmount !== undefined)"));

  const eventsFile = readFileSync(
    join(rootDir, "src/components/whatsapp/whatsapp-direct-events.ts"),
    "utf8"
  );
  assert.ok(eventsFile.includes("deductionAmount?: string | number;"));
  assert.ok(eventsFile.includes("netAmount?: string | number;"));
});

test("Finished Goods, Accessories, Raw Materials, and Services use strict per-type categories and manager shortcuts", () => {
  const pimSvc = readFileSync(join(rootDir, "src/services/pim/index.ts"), "utf8");
  assert.ok(pimSvc.includes("strict?: boolean"));
  assert.ok(pimSvc.includes('sp.set("strict", "1")'));

  const workbench = readFileSync(
    join(rootDir, "src/components/admin/pim/CategoryManageWorkbench.tsx"),
    "utf8"
  );
  assert.ok(workbench.includes("initialTypeFilter?: CategoryTypeFilter"));
  assert.ok(workbench.includes("cat.product_type === typeFilter"));
  assert.ok(!workbench.includes('cat.product_type === typeFilter || cat.product_type === "ALL"'));
  assert.ok(workbench.includes("Create ${TYPE_FILTER_LABELS[typeFilter]} Category"));

  const pimForm = readFileSync(
    join(rootDir, "src/components/admin/pim/PimProductForm.tsx"),
    "utf8"
  );
  assert.ok(pimForm.includes("categories.filter((c) => c.product_type === productType)"));
  assert.ok(pimForm.includes("initialTypeFilter={productType}"));
  assert.ok(!pimForm.includes('optgroup label="Other Categories"'));
  assert.ok(pimForm.includes("Current Category (Unmatched — please re-map)"));

  const accessories = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/inventory/accessories/page.tsx"),
    "utf8"
  );
  assert.ok(accessories.includes('product_type: "ACCESSORY", strict: true'));
  assert.ok(accessories.includes('initialTypeFilter="ACCESSORY"'));
  assert.ok(accessories.includes("buildSuggestedAccessoryCode"));
  assert.ok(accessories.includes("Create &amp; Open Profile"));
  assert.ok(accessories.includes("Manage Accessory Categories"));
  assert.ok(accessories.includes("Category (Accessories)"));
  assert.ok(accessories.includes("Subcategory (Accessories)"));

  const rawMaterials = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/inventory/raw-materials/page.tsx"),
    "utf8"
  );
  assert.ok(rawMaterials.includes('product_type: "RAW_MATERIAL", strict: true'));
  assert.ok(rawMaterials.includes('initialTypeFilter="RAW_MATERIAL"'));
  assert.ok(rawMaterials.includes("buildSuggestedRawMaterialCode"));
  assert.ok(rawMaterials.includes("Manage Raw Material Categories"));

  const serviceCatalog = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/inventory/service-catalog/page.tsx"),
    "utf8"
  );
  assert.ok(serviceCatalog.includes('product_type: "SERVICE", strict: true'));
  assert.ok(serviceCatalog.includes('initialTypeFilter="SERVICE"'));
  assert.ok(serviceCatalog.includes("Category (Services)"));
});

test("Universal Collection Workspace generates receipt PDF and offers WhatsApp + Gmail sharing for all payment types", () => {
  const collectSvc = readFileSync(join(rootDir, "src/services/collections.ts"), "utf8");
  assert.ok(collectSvc.includes("receipt_pdf_path?: string"));
  assert.ok(collectSvc.includes("receipt_number?: string | null"));
  assert.ok(collectSvc.includes("customer_email?: string"));
  assert.ok(collectSvc.includes("splits?: UnifiedCollectionSplitResult[]"));

  const collectPage = readFileSync(
    join(rootDir, "src/domains/payments/pages/AdminPaymentCollectPage.tsx"),
    "utf8"
  );
  assert.ok(collectPage.includes("Download Receipt PDF"));
  assert.ok(collectPage.includes("Send Receipt (WhatsApp + Gmail)"));
  assert.ok(collectPage.includes("openWhatsAppDirectModal("));
  assert.ok(collectPage.includes('eventType: "PAYMENT_RECEIPT"'));
  assert.ok(collectPage.includes("/admin/rent-lease-receipts/legacy-"));
  assert.ok(collectPage.includes("/admin/rent-lease-receipts/collection-"));
  assert.ok(collectPage.includes("/admin/rent-lease-receipts/deposit-"));
  assert.ok(collectPage.includes("Split Tender Receipts:"));
  assert.ok(collectPage.includes("Receipt No"));
  assert.ok(!collectPage.toLowerCase().includes("lucky plan"));
  assert.ok(!collectPage.toLowerCase().includes("lucky draw"));
  assert.ok(!collectPage.toLowerCase().includes("lucky id"));
});

test("Finance Deposits panel explains Refund Approval ID, lists pending approvals, and supports Van Fare / Transport deductions", () => {
  const financeSvc = readFileSync(join(rootDir, "src/services/phase4-finance.ts"), "utf8");
  assert.ok(financeSvc.includes("pending_refund_approvals?:"));

  const depositsPage = readFileSync(
    join(rootDir, "src/app/(dashboard)/admin/finance/deposits/page.tsx"),
    "utf8"
  );
  assert.ok(depositsPage.includes('"Van Fare / Transport"'));
  assert.ok(depositsPage.includes("What is Refund Approval ID?"));
  assert.ok(depositsPage.includes("Use Approval #"));
  assert.ok(depositsPage.includes("pending_refund_approvals"));
  assert.ok(depositsPage.includes("Refund Approval ID"));
  assert.ok(depositsPage.includes("effectiveDeductionReason"));
  assert.ok(depositsPage.includes("Will save deduction reason as:"));
});
