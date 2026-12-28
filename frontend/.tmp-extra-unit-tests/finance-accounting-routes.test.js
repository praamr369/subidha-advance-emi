"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const node_url_1 = require("node:url");
const thisFileDir = (0, node_path_1.dirname)((0, node_url_1.fileURLToPath)(import.meta.url));
const routesSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(thisFileDir, "../../src/lib/routes.ts"), "utf8");
const registrySource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(thisFileDir, "../../src/config/admin-route-registry.ts"), "utf8");
const taxonomySource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(thisFileDir, "../../src/config/admin-module-taxonomy.ts"), "utf8");
const financeAppRoot = (0, node_path_1.join)(thisFileDir, "../../src/app/(dashboard)/admin/finance");
const accountingAppRoot = (0, node_path_1.join)(thisFileDir, "../../src/app/(dashboard)/admin/accounting");
const bridgeReconciliationPage = (0, node_path_1.join)(accountingAppRoot, "bridge-reconciliation/page.tsx");
const legacyPaymentListPage = (0, node_path_1.join)(thisFileDir, "../../src/modules/payments/pages/AdminPaymentListPage.tsx");
// ── Phase 4: canonical Finance Operations route constants ─────────────────────
(0, node_test_1.default)("financeOutstandings canonical route constant is defined in ROUTES", () => {
    strict_1.default.ok(routesSource.includes("financeOutstandings:"), "Missing financeOutstandings route key");
    strict_1.default.ok(routesSource.includes('"/admin/finance/outstandings"'), "Missing /admin/finance/outstandings path");
});
(0, node_test_1.default)("financeCustomerAdvances canonical route constant is defined in ROUTES", () => {
    strict_1.default.ok(routesSource.includes("financeCustomerAdvances:"), "Missing financeCustomerAdvances route key");
    strict_1.default.ok(routesSource.includes('"/admin/finance/customer-advances"'), "Missing /admin/finance/customer-advances path");
});
(0, node_test_1.default)("financeCustomerCredits canonical route constant is defined in ROUTES", () => {
    strict_1.default.ok(routesSource.includes("financeCustomerCredits:"), "Missing financeCustomerCredits route key");
    strict_1.default.ok(routesSource.includes('"/admin/finance/customer-credits"'), "Missing /admin/finance/customer-credits path");
});
// ── Finance Operations alias pages exist ──────────────────────────────────────
(0, node_test_1.default)("/admin/finance/outstandings alias page file exists", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(financeAppRoot, "outstandings/page.tsx")), "Missing /admin/finance/outstandings/page.tsx");
});
(0, node_test_1.default)("/admin/finance/customer-advances alias page file exists", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(financeAppRoot, "customer-advances/page.tsx")), "Missing /admin/finance/customer-advances/page.tsx");
});
(0, node_test_1.default)("/admin/finance/outstandings page redirects to /admin/outstandings", () => {
    const page = (0, node_fs_1.readFileSync)((0, node_path_1.join)(financeAppRoot, "outstandings/page.tsx"), "utf8");
    strict_1.default.ok(page.includes('redirect("/admin/outstandings")'), "outstandings alias must redirect to /admin/outstandings");
});
(0, node_test_1.default)("/admin/finance/customer-advances page redirects to /admin/customer-advances", () => {
    const page = (0, node_fs_1.readFileSync)((0, node_path_1.join)(financeAppRoot, "customer-advances/page.tsx"), "utf8");
    strict_1.default.ok(page.includes('redirect("/admin/customer-advances")'), "customer-advances alias must redirect to /admin/customer-advances");
});
(0, node_test_1.default)("legacy payment register includes CARD filter option", () => {
    const page = (0, node_fs_1.readFileSync)(legacyPaymentListPage, "utf8");
    strict_1.default.ok(page.includes('<option value="CARD">CARD</option>'), "Payment list filter must expose CARD");
    strict_1.default.ok(page.includes('<ToggleGroupItem value="CARD">Card</ToggleGroupItem>'), "Payment quick filter must expose CARD");
});
// ── Old routes still exist (backward compat) ──────────────────────────────────
(0, node_test_1.default)("legacy /admin/outstandings page file still exists", () => {
    const outstandingsRoot = (0, node_path_1.join)(thisFileDir, "../../src/app/(dashboard)/admin/outstandings");
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(outstandingsRoot, "page.tsx")), "Legacy /admin/outstandings/page.tsx must remain");
});
// ── Accounting canonical route still exists ───────────────────────────────────
(0, node_test_1.default)("/admin/accounting/bridge-reconciliation page file exists", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)(bridgeReconciliationPage), "Missing /admin/accounting/bridge-reconciliation/page.tsx");
});
(0, node_test_1.default)("bridge reconciliation treats StaffAdvance as a supported backend source", () => {
    const page = (0, node_fs_1.readFileSync)(bridgeReconciliationPage, "utf8");
    strict_1.default.ok(page.includes('{ value: "StaffAdvance", label: "Staff Advance" }'));
    strict_1.default.ok(!page.includes('if (workflow.source_model === "StaffAdvance") return "UNSUPPORTED_BOUNDARY";'), "StaffAdvance status must come from the backend reconciliation payload");
});
// ── Finance Operations registry group — only Finance source routes ────────────
(0, node_test_1.default)("Finance Operations registry group uses canonical financeOutstandings route", () => {
    const lines = registrySource.split("\n");
    const financeStart = lines.findIndex((l) => l.includes('"Finance Operations"'));
    strict_1.default.ok(financeStart !== -1, "Finance Operations group not found in registry");
    let financeEnd = lines.length;
    for (let i = financeStart + 1; i < lines.length; i++) {
        if (/\/\/ ── \d+\./.test(lines[i])) {
            financeEnd = i;
            break;
        }
    }
    const block = lines.slice(financeStart, financeEnd).join("\n");
    strict_1.default.ok(block.includes("financeOutstandings"), "Finance Operations group must include financeOutstandings");
    strict_1.default.ok(block.includes("financeCustomerCredits"), "Finance Operations group must include financeCustomerCredits");
    strict_1.default.ok(block.includes("financeCustomerAdvances"), "Finance Operations group must include financeCustomerAdvances");
});
(0, node_test_1.default)("Finance Operations registry group does not include COA, journals, or periods", () => {
    const lines = registrySource.split("\n");
    const financeStart = lines.findIndex((l) => l.includes('"Finance Operations"'));
    strict_1.default.ok(financeStart !== -1, "Finance Operations group not found in registry");
    let financeEnd = lines.length;
    for (let i = financeStart + 1; i < lines.length; i++) {
        if (/\/\/ ── \d+\./.test(lines[i])) {
            financeEnd = i;
            break;
        }
    }
    const block = lines.slice(financeStart, financeEnd).join("\n");
    strict_1.default.ok(!block.includes("accountingChartOfAccounts"), "Finance Operations group must not include COA (accountingChartOfAccounts)");
    strict_1.default.ok(!block.includes("accountingJournals"), "Finance Operations group must not include Journals (accountingJournals)");
    strict_1.default.ok(!block.includes("accountingPeriods"), "Finance Operations group must not include Periods (accountingPeriods)");
    strict_1.default.ok(!block.includes("accountingTrialBalance"), "Finance Operations group must not include Trial Balance");
    strict_1.default.ok(!block.includes("accountingProfitLoss"), "Finance Operations group must not include P&L");
    strict_1.default.ok(!block.includes("accountingBalanceSheet"), "Finance Operations group must not include Balance Sheet");
});
// ── Accounting & Reconciliation registry group — only ledger/accounting routes ─
(0, node_test_1.default)("Accounting & Reconciliation registry group includes canonical bridge-reconciliation", () => {
    const lines = registrySource.split("\n");
    const acctStart = lines.findIndex((l) => l.includes('"Accounting & Reconciliation"'));
    strict_1.default.ok(acctStart !== -1, "Accounting & Reconciliation group not found in registry");
    let acctEnd = lines.length;
    for (let i = acctStart + 1; i < lines.length; i++) {
        if (/\/\/ ── \d+\./.test(lines[i])) {
            acctEnd = i;
            break;
        }
    }
    const block = lines.slice(acctStart, acctEnd).join("\n");
    strict_1.default.ok(block.includes("financeCanonicalReconciliation"), "Accounting & Reconciliation group must include financeCanonicalReconciliation");
    strict_1.default.ok(block.includes("accountingChartOfAccounts"), "Accounting & Reconciliation group must include COA");
    strict_1.default.ok(block.includes("accountingJournals"), "Accounting & Reconciliation group must include journals");
    strict_1.default.ok(block.includes("accountingPeriods"), "Accounting & Reconciliation group must include periods");
    strict_1.default.ok(block.includes("accountingTrialBalance"), "Accounting & Reconciliation group must include trial balance");
    strict_1.default.ok(block.includes("accountingProfitLoss"), "Accounting & Reconciliation group must include P&L");
    strict_1.default.ok(block.includes("accountingBalanceSheet"), "Accounting & Reconciliation group must include balance sheet");
});
(0, node_test_1.default)("Accounting & Reconciliation group does not include collection/deposit source operations", () => {
    const lines = registrySource.split("\n");
    const acctStart = lines.findIndex((l) => l.includes('"Accounting & Reconciliation"'));
    strict_1.default.ok(acctStart !== -1, "Accounting & Reconciliation group not found in registry");
    let acctEnd = lines.length;
    for (let i = acctStart + 1; i < lines.length; i++) {
        if (/\/\/ ── \d+\./.test(lines[i])) {
            acctEnd = i;
            break;
        }
    }
    const block = lines.slice(acctStart, acctEnd).join("\n");
    // Collections and cashier workflows must NOT be in Accounting & Reconciliation
    strict_1.default.ok(!block.includes("financeCollect"), "Accounting & Reconciliation must not include financeCollect (collection source operation)");
    strict_1.default.ok(!block.includes("settlements"), "Accounting & Reconciliation must not include settlements source operation");
});
// ── financeCanonicalReconciliation points to accounting bridge-reconciliation ──
(0, node_test_1.default)("financeCanonicalReconciliation route constant points to accounting bridge-reconciliation", () => {
    strict_1.default.ok(routesSource.includes('financeCanonicalReconciliation: "/admin/accounting/bridge-reconciliation"'), "financeCanonicalReconciliation must resolve to /admin/accounting/bridge-reconciliation");
});
// ── Module taxonomy — Finance Operations primaryRoutes ────────────────────────
(0, node_test_1.default)("finance_operations taxonomy module includes canonical Phase 4 routes", () => {
    strict_1.default.ok(taxonomySource.includes("financeOutstandings"), "finance_operations taxonomy must include financeOutstandings");
    strict_1.default.ok(taxonomySource.includes("financeCustomerAdvances"), "finance_operations taxonomy must include financeCustomerAdvances");
});
// ── Documented gaps for Phase 4 ───────────────────────────────────────────────
(0, node_test_1.default)("/admin/finance/customer-credits is now implemented as a finance source surface", () => {
    const customerCreditsPath = (0, node_path_1.join)(financeAppRoot, "customer-credits/page.tsx");
    strict_1.default.ok((0, node_fs_1.existsSync)(customerCreditsPath), "/admin/finance/customer-credits/page.tsx must exist");
    const page = (0, node_fs_1.readFileSync)(customerCreditsPath, "utf8");
    strict_1.default.ok(page.includes("Customer Credits"), "customer-credits page must expose customer credits wording");
    strict_1.default.ok(page.includes("listCustomerCredits"), "customer-credits page must use the customer-credits list API");
    strict_1.default.ok(page.includes("createCustomerCredit"), "customer-credits page must use the customer-credits create API");
});
(0, node_test_1.default)("/admin/finance/refunds is a focused view over audited reversal control", () => {
    const refundsPath = (0, node_path_1.join)(financeAppRoot, "refunds/page.tsx");
    strict_1.default.ok((0, node_fs_1.existsSync)(refundsPath), "/admin/finance/refunds page must exist");
    const page = (0, node_fs_1.readFileSync)(refundsPath, "utf8");
    strict_1.default.ok(page.includes("listReversalCases"), "refunds must reuse audited reversal-control cases");
    strict_1.default.ok(page.includes("financeReversalControl"), "refunds must link back to reversal control");
});
