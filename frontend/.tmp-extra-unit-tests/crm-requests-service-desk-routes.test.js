"use strict";
/**
 * Phase 6 — CRM, Requests, and Service Desk route smoke tests.
 *
 * Guards:
 *  - CRM & Requests group owns request intake routes; no accounting/payment/delivery-execution routes.
 *  - Delivery & Service group owns service desk and delivery execution routes.
 *  - canonical /admin/requests/* aliases exist and redirect to real legacy pages.
 *  - Party Master remains under Profiles & Parties, not request execution.
 *  - No request route is placed under Accounting & Reconciliation.
 *  - Partner payment requests are classified under CRM & Requests (intake only).
 *  - Partner collection requests remain in Profiles & Parties (controlled queue).
 */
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
// ── Route constants ───────────────────────────────────────────────────────────
(0, node_test_1.default)("Phase 6: canonical /admin/requests/* route constants exist in routes.ts", () => {
    strict_1.default.ok(routesSource.includes('requestsHub:'), "Missing requestsHub route constant");
    strict_1.default.ok(routesSource.includes('requestsOnlineEnquiries:'), "Missing requestsOnlineEnquiries route constant");
    strict_1.default.ok(routesSource.includes('requestsSupport:'), "Missing requestsSupport route constant");
    strict_1.default.ok(routesSource.includes('requestsSubscriptions:'), "Missing requestsSubscriptions route constant");
});
(0, node_test_1.default)("Phase 6: canonical /admin/requests/* route paths are correct", () => {
    strict_1.default.ok(routesSource.includes('"/admin/requests"'), "Missing /admin/requests path");
    strict_1.default.ok(routesSource.includes('"/admin/requests/online-enquiries"'), "Missing /admin/requests/online-enquiries path");
    strict_1.default.ok(routesSource.includes('"/admin/requests/support"'), "Missing /admin/requests/support path");
    strict_1.default.ok(routesSource.includes('"/admin/requests/subscriptions"'), "Missing /admin/requests/subscriptions path");
});
// ── CRM & Requests group ──────────────────────────────────────────────────────
(0, node_test_1.default)("Phase 6: CRM & Requests group exists in registry", () => {
    strict_1.default.ok(registrySource.includes('"CRM & Requests"'), "Missing CRM & Requests group in registry");
});
(0, node_test_1.default)("Phase 6: CRM & Requests group contains core CRM routes", () => {
    strict_1.default.ok(registrySource.includes("ROUTES.admin.crmWorkspace"), "Missing crmWorkspace in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.crmLeads"), "Missing crmLeads in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.crmPipeline"), "Missing crmPipeline in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.crmFollowUps"), "Missing crmFollowUps in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.crmKyc"), "Missing crmKyc in CRM & Requests");
});
(0, node_test_1.default)("Phase 6: CRM & Requests group contains request intake routes", () => {
    strict_1.default.ok(registrySource.includes("ROUTES.admin.requestsOnlineEnquiries"), "Missing requestsOnlineEnquiries in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.requestsSupport"), "Missing requestsSupport in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.requestsSubscriptions"), "Missing requestsSubscriptions in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.partnerPaymentRequests"), "Missing partnerPaymentRequests in CRM & Requests");
});
(0, node_test_1.default)("Phase 6: CRM & Requests group contains /admin/requests/* hub routes", () => {
    strict_1.default.ok(registrySource.includes("ROUTES.admin.requestsHub"), "Missing requestsHub in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.requestsOnlineEnquiries"), "Missing requestsOnlineEnquiries in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.requestsSupport"), "Missing requestsSupport in CRM & Requests");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.requestsSubscriptions"), "Missing requestsSubscriptions in CRM & Requests");
});
(0, node_test_1.default)("Phase 6: CRM & Requests group does not contain accounting, payment-posting, purchase, inventory, or delivery-execution routes", () => {
    const lines = registrySource.split("\n");
    const crmStart = lines.findIndex((l) => l.includes('"CRM & Requests"'));
    // Find the next group after CRM & Requests (Sales & Contracts)
    const nextGroup = lines.findIndex((l, i) => i > crmStart && l.includes('"Sales & Contracts"'));
    const crmBlock = lines.slice(crmStart, nextGroup > crmStart ? nextGroup : crmStart + 120).join("\n");
    const forbidden = [
        "accountingJournals",
        "accountingBridgeReconciliation",
        "accountingPeriods",
        "accountingChartOfAccounts",
        "financeReversalControl",
        "financePayoutBatches",
        "financeCommissions",
        "purchaseOrders",
        "purchaseBills",
        "purchaseVendorPayments",
        "inventoryMovements",
        "inventoryAdjustments",
        "deliveryWorkspace",
        "deliveryReturns",
        "serviceDeskTickets",
    ];
    for (const routeKey of forbidden) {
        strict_1.default.ok(!crmBlock.includes(routeKey), `CRM & Requests block must not contain ${routeKey} (accounting/payment/purchase/inventory/delivery-execution route)`);
    }
});
// ── Delivery & Service group ──────────────────────────────────────────────────
(0, node_test_1.default)("Phase 6: Delivery & Service group contains delivery routes", () => {
    strict_1.default.ok(registrySource.includes("ROUTES.admin.deliveries"), "Missing deliveries in Delivery & Service");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.deliveryWorkspace"), "Missing deliveryWorkspace in Delivery & Service");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.deliveryReturns"), "Missing deliveryReturns in Delivery & Service");
});
(0, node_test_1.default)("Phase 6: Delivery & Service group contains service desk routes", () => {
    strict_1.default.ok(registrySource.includes("ROUTES.admin.serviceDesk"), "Missing serviceDesk in Delivery & Service");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.serviceDeskComplaints"), "Missing serviceDeskComplaints in Delivery & Service");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.serviceDeskReturns"), "Missing serviceDeskReturns in Delivery & Service");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.serviceDeskTickets"), "Missing serviceDeskTickets in Delivery & Service");
});
(0, node_test_1.default)("Phase 6: delivery_service taxonomy primaryRoutes contains service-desk routes", () => {
    strict_1.default.ok(taxonomySource.includes('"delivery_service"'), "Missing delivery_service module key");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.serviceDeskCases"), "Missing serviceDeskCases in delivery_service primaryRoutes");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.serviceDeskComplaints"), "Missing serviceDeskComplaints in delivery_service primaryRoutes");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.serviceDeskReturns"), "Missing serviceDeskReturns in delivery_service primaryRoutes");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.serviceDeskTickets"), "Missing serviceDeskTickets in delivery_service primaryRoutes");
});
// ── Profiles & Parties — Party Master ────────────────────────────────────────
(0, node_test_1.default)("Phase 6: Party Master (profilesParties) remains under Profiles & Parties in registry", () => {
    const lines = registrySource.split("\n");
    const profilesStart = lines.findIndex((l) => l.includes('"Profiles & Parties"'));
    const nextGroup = lines.findIndex((l, i) => i > profilesStart && l.includes('"CRM & Requests"'));
    const profilesBlock = lines.slice(profilesStart, nextGroup > profilesStart ? nextGroup : profilesStart + 80).join("\n");
    strict_1.default.ok(profilesBlock.includes("ROUTES.admin.profilesParties"), "profilesParties must remain in Profiles & Parties group");
});
(0, node_test_1.default)("Phase 6: Party Master is not placed under any request-execution group in registry", () => {
    const lines = registrySource.split("\n");
    const crmStart = lines.findIndex((l) => l.includes('"CRM & Requests"'));
    const crmEnd = lines.findIndex((l, i) => i > crmStart && l.includes('"Sales & Contracts"'));
    const crmBlock = lines.slice(crmStart, crmEnd > crmStart ? crmEnd : crmStart + 120).join("\n");
    strict_1.default.ok(!crmBlock.includes("profilesParties"), "profilesParties must not appear inside CRM & Requests group");
});
// ── Accounting & Reconciliation — no request routes ───────────────────────────
(0, node_test_1.default)("Phase 6: no request intake route is placed under Accounting & Reconciliation", () => {
    const lines = registrySource.split("\n");
    const acctStart = lines.findIndex((l) => l.includes('"Accounting & Reconciliation"'));
    const nextGroup = lines.findIndex((l, i) => i > acctStart && l.includes('"Inventory & Stock"'));
    const acctBlock = lines.slice(acctStart, nextGroup > acctStart ? nextGroup : acctStart + 80).join("\n");
    const requestRoutes = [
        "supportRequests",
        "subscriptionRequests",
        "onlineEnquiries",
        "partnerPaymentRequests",
        "requestsHub",
        "crmLeads",
        "crmKyc",
    ];
    for (const key of requestRoutes) {
        strict_1.default.ok(!acctBlock.includes(key), `Request route ${key} must not appear under Accounting & Reconciliation`);
    }
});
// ── ADMIN_ROUTE_ALIASES coverage ──────────────────────────────────────────────
(0, node_test_1.default)("Phase 6: ADMIN_ROUTE_ALIASES contains legacy request routes → /admin/requests/* mappings", () => {
    strict_1.default.ok(registrySource.includes('"/admin/online-enquiries"') && registrySource.includes("ROUTES.admin.requestsOnlineEnquiries"), "ADMIN_ROUTE_ALIASES must map /admin/online-enquiries → requestsOnlineEnquiries");
    strict_1.default.ok(registrySource.includes('"/admin/support-requests"') && registrySource.includes("ROUTES.admin.requestsSupport"), "ADMIN_ROUTE_ALIASES must map /admin/support-requests → requestsSupport");
    strict_1.default.ok(registrySource.includes('"/admin/subscription-requests"') && registrySource.includes("ROUTES.admin.requestsSubscriptions"), "ADMIN_ROUTE_ALIASES must map /admin/subscription-requests → requestsSubscriptions");
});
// ── crm_requests taxonomy ─────────────────────────────────────────────────────
(0, node_test_1.default)("Phase 6: crm_requests taxonomy module contains request hub and alias routes", () => {
    strict_1.default.ok(taxonomySource.includes('"crm_requests"'), "Missing crm_requests module key in taxonomy");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.requestsHub"), "Missing requestsHub in crm_requests primaryRoutes");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.requestsOnlineEnquiries"), "Missing requestsOnlineEnquiries in crm_requests primaryRoutes");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.requestsSupport"), "Missing requestsSupport in crm_requests primaryRoutes");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.requestsSubscriptions"), "Missing requestsSubscriptions in crm_requests primaryRoutes");
    strict_1.default.ok(taxonomySource.includes("ROUTES.admin.partnerPaymentRequests"), "Missing partnerPaymentRequests in crm_requests primaryRoutes");
});
(0, node_test_1.default)("Phase 6: crm_requests taxonomy safetyRule forbids silent contract/payment/accounting creation", () => {
    const lines = taxonomySource.split("\n");
    // Match the object definition line (key: "crm_requests") not the type union line
    const crmStart = lines.findIndex((l) => l.includes('key: "crm_requests"'));
    const nextModule = lines.findIndex((l, i) => i > crmStart && l.includes('key: "sales_contracts"'));
    const crmBlock = lines.slice(crmStart, nextModule > crmStart ? nextModule : crmStart + 60).join("\n");
    strict_1.default.ok(crmBlock.includes("safetyRule"), "crm_requests must have a safetyRule");
    strict_1.default.ok(crmBlock.includes("contract") || crmBlock.includes("payment") || crmBlock.includes("accounting"), "crm_requests safetyRule must reference the financial mutation prohibition");
});
// ── Partner request queue placement ──────────────────────────────────────────
(0, node_test_1.default)("Phase 6: partnerPaymentRequests appears in CRM & Requests group, not Profiles & Parties as parent item", () => {
    const lines = registrySource.split("\n");
    // Find Profiles & Parties block (before CRM & Requests)
    const profilesStart = lines.findIndex((l) => l.includes('"Profiles & Parties"'));
    const crmStart = lines.findIndex((l) => l.includes('"CRM & Requests"'));
    const crmEnd = lines.findIndex((l, i) => i > crmStart && l.includes('"Sales & Contracts"'));
    const crmBlock = lines.slice(crmStart, crmEnd > crmStart ? crmEnd : crmStart + 120).join("\n");
    // partnerPaymentRequests must be in CRM & Requests
    strict_1.default.ok(crmBlock.includes("partnerPaymentRequests"), "partnerPaymentRequests must be in CRM & Requests");
    // partnerPaymentRequests must not appear as a top-level Profiles & Parties item (it can appear in the comment only)
    // Check it's not in an item() call inside the profiles block
    const profilesItemLines = lines
        .slice(profilesStart, crmStart)
        .filter((l) => l.includes('item(') && l.includes('partnerPaymentRequests'));
    strict_1.default.equal(profilesItemLines.length, 0, "partnerPaymentRequests must not be an item() call inside Profiles & Parties");
});
(0, node_test_1.default)("Phase 6: partnersCollectionRequests remains reachable under Profiles & Parties as child of Partners", () => {
    const lines = registrySource.split("\n");
    const profilesStart = lines.findIndex((l) => l.includes('"Profiles & Parties"'));
    const crmStart = lines.findIndex((l) => l.includes('"CRM & Requests"'));
    const profilesBlock = lines.slice(profilesStart, crmStart).join("\n");
    strict_1.default.ok(profilesBlock.includes("partnersCollectionRequests"), "partnersCollectionRequests must remain under Profiles & Parties");
});
