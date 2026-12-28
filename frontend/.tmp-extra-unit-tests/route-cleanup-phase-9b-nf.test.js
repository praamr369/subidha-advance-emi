"use strict";
/**
 * Phase 9B-NF — No-Flip Operational UI Improvement guard tests.
 *
 * These tests lock the safety boundaries introduced in Phases 9B-NF2 through
 * 9B-NF6. They assert:
 *   - No-flip route policy is documented.
 *   - Canonical aliases still redirect to legacy content-owner routes (no flip).
 *   - Each touched page carries the correct module header copy.
 *   - Customer page does not imply payment/accounting posting.
 *   - Outstandings page separates amount-due from collection/accounting.
 *   - Batch page does not fake draw readiness or winner state.
 *   - Subscription page preserves plan-type boundaries.
 *   - Inventory page does not link stock source workflow to billing/payment creation.
 *
 * All assertions are file-content / file-existence based (no module imports),
 * compatible with raw `node --test frontend/tests/unit/*.test.ts`.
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
const appRoot = (0, node_path_1.join)(thisFileDir, "../../src/app/(dashboard)/admin");
const docsRoot = (0, node_path_1.join)(thisFileDir, "../../../docs/architecture");
const pagePath = (rel) => (0, node_path_1.join)(appRoot, rel, "page.tsx");
const readPage = (rel) => (0, node_fs_1.readFileSync)(pagePath(rel), "utf8");
// ── 1. No-flip policy document exists ──────────────────────────────────────────
(0, node_test_1.default)("Phase 9B-NF: admin-no-flip-route-policy.md exists and states all five policy rules", () => {
    const policyPath = (0, node_path_1.join)(docsRoot, "admin-no-flip-route-policy.md");
    strict_1.default.ok((0, node_fs_1.existsSync)(policyPath), "admin-no-flip-route-policy.md must exist");
    const src = (0, node_fs_1.readFileSync)(policyPath, "utf8");
    strict_1.default.ok(src.includes("content-owner routes stay stable") || src.includes("Existing content-owner"), "Policy must state that existing content-owner routes stay stable");
    strict_1.default.ok(src.includes("aliases for navigation clarity") || src.includes("Canonical module routes are aliases"), "Policy must state canonical routes are aliases for navigation clarity");
    strict_1.default.ok(src.includes("No route ownership flip without explicit approval") || src.includes("No route ownership flip"), "Policy must state no route ownership flip without explicit approval");
    strict_1.default.ok(src.includes("UI consistency") || src.includes("operational clarity") || src.includes("fake UI removal"), "Policy must state cleanup focuses on UI consistency and operational clarity");
    strict_1.default.ok(src.includes("Deletion is postponed") || src.includes("postponed until"), "Policy must state deletion is postponed until a future approved release");
});
// ── 2. No-flip: canonical alias routes still redirect to legacy content owners ──
(0, node_test_1.default)("Phase 9B-NF: profile canonical routes still redirect to legacy content (no flip)", () => {
    const aliasTargets = {
        "profiles/customers": "/admin/customers",
        "profiles/partners": "/admin/partners",
        "profiles/vendors": "/admin/vendors",
        "profiles/branches": "/admin/branches",
        "profiles/staff": "/admin/hr/staff",
        "profiles/parties": "/admin/crm/parties",
    };
    for (const [rel, target] of Object.entries(aliasTargets)) {
        const src = readPage(rel);
        strict_1.default.ok(src.includes(`redirect("${target}")`), `/admin/${rel} must still redirect to ${target} — no flip permitted`);
    }
});
(0, node_test_1.default)("Phase 9B-NF: lucky-plan and finance canonical routes still redirect to legacy content (no flip)", () => {
    const aliasTargets = {
        "lucky-plan/batches": "/admin/batches",
        "lucky-plan/lucky-ids": "/admin/lucky-ids",
        "lucky-plan/draws": "/admin/lucky-draws",
        "finance/outstandings": "/admin/outstandings",
        "finance/customer-advances": "/admin/customer-advances",
    };
    for (const [rel, target] of Object.entries(aliasTargets)) {
        const src = readPage(rel);
        strict_1.default.ok(src.includes(`redirect("${target}")`), `/admin/${rel} must still redirect to ${target} — no flip permitted`);
    }
});
(0, node_test_1.default)("Phase 9B-NF: request hub pages are canonical and legacy request pages still redirect", () => {
    for (const rel of ["requests/online-enquiries", "requests/support", "requests/subscriptions"]) {
        const src = readPage(rel);
        strict_1.default.ok(!src.includes("redirect("), `/admin/${rel} must be a real page, not a redirect`);
    }
    const aliasTargets = {
        "online-enquiries": "/admin/requests/online-enquiries",
        "support-requests": "/admin/requests/support",
        "subscription-requests": "/admin/requests/subscriptions",
    };
    for (const [rel, target] of Object.entries(aliasTargets)) {
        const src = readPage(rel);
        strict_1.default.ok(src.includes(`redirect("${target}")`), `/admin/${rel} must redirect to ${target} — no flip permitted`);
    }
});
// ── 3. Phase 9B-NF2: Customer page — profile source, no payment/accounting implied
(0, node_test_1.default)("Phase 9B-NF2: customers page carries 'Profiles & Parties' module eyebrow", () => {
    const src = readPage("customers");
    strict_1.default.ok(src.includes("Profiles & Parties"), "customers page must carry 'Profiles & Parties' eyebrow");
});
(0, node_test_1.default)("Phase 9B-NF2: customers page carries 'Customer profile source' or 'Customer Profile Source' label", () => {
    const src = readPage("customers");
    strict_1.default.ok(src.includes("Customer profile source") || src.includes("Customer Profile Source"), "customers page must include customer profile source language");
});
(0, node_test_1.default)("Phase 9B-NF2: customers page names Finance Operations, Collections & Cashier, and Accounting & Reconciliation as separate modules", () => {
    const src = readPage("customers");
    strict_1.default.ok(src.includes("Finance Operations"), "customers page must name Finance Operations as the money posture module");
    strict_1.default.ok(src.includes("Collections & Cashier"), "customers page must name Collections & Cashier as the collection module");
    strict_1.default.ok(src.includes("Accounting & Reconciliation"), "customers page must name Accounting & Reconciliation as the bridge module");
});
(0, node_test_1.default)("Phase 9B-NF2: customers page does not imply payment posting or journal creation from the profile page", () => {
    const src = readPage("customers");
    // Acceptable: navigating to collection page. Unacceptable: "Post payment", "Create journal", "Post receipt"
    strict_1.default.ok(!src.includes("Post payment") && !src.includes("Post receipt") && !src.includes("Create journal"), "customers page must not imply payment posting or journal creation");
});
// ── 4. Phase 9B-NF3: Outstandings page — amount due, not collection/reconciliation
(0, node_test_1.default)("Phase 9B-NF3: outstandings page carries 'Finance Operations' module eyebrow", () => {
    const src = readPage("outstandings");
    strict_1.default.ok(src.includes("Finance Operations"), "outstandings page must carry Finance Operations module label");
});
(0, node_test_1.default)("Phase 9B-NF3: outstandings page carries 'Finance source workflow' command header", () => {
    const src = readPage("outstandings");
    strict_1.default.ok(src.includes("Finance source workflow") || src.includes("Finance Operations Source"), "outstandings page must include finance source workflow language");
});
(0, node_test_1.default)("Phase 9B-NF3: outstandings page names Collections & Cashier and Accounting & Reconciliation as separate modules", () => {
    const src = readPage("outstandings");
    strict_1.default.ok(src.includes("Collections & Cashier"), "outstandings page must name Collections & Cashier for collection action");
    strict_1.default.ok(src.includes("Accounting & Reconciliation"), "outstandings page must name Accounting & Reconciliation for bridge/reconciliation");
});
(0, node_test_1.default)("Phase 9B-NF3: outstandings page does not imply collection or reconciliation happens from page load", () => {
    const src = readPage("outstandings");
    strict_1.default.ok(!src.includes("Auto-reconcile") && !src.includes("auto-post") && !src.includes("Auto collect"), "outstandings page must not imply automatic collection or reconciliation");
});
(0, node_test_1.default)("Phase 9B-NF3: outstandings collection button links to real collection page only", () => {
    const src = readPage("outstandings");
    // The collection action must use payment_url from backend or link to collection workspace
    strict_1.default.ok(src.includes("payment_url") || src.includes("Collection Workspace") || src.includes("financeCollect"), "outstandings collection button must link to real collection page from backend state or collection workspace");
});
// ── 5. Phase 9B-NF4: Batch page — Lucky Plan Control, no fake state
(0, node_test_1.default)("Phase 9B-NF4: batches page carries 'Lucky Plan Control' module eyebrow", () => {
    const src = readPage("batches");
    strict_1.default.ok(src.includes("Lucky Plan Control"), "batches page must carry 'Lucky Plan Control' eyebrow or statusBadge");
});
(0, node_test_1.default)("Phase 9B-NF4: batches page carries 'Batch source' or 'Batch Source' label", () => {
    const src = readPage("batches");
    strict_1.default.ok(src.includes("Batch source") || src.includes("Batch Source"), "batches page must include batch source language");
});
(0, node_test_1.default)("Phase 9B-NF4: batches page links to Lucky IDs and Lucky Draws", () => {
    const src = readPage("batches");
    strict_1.default.ok(src.includes("/admin/lucky-ids"), "batches page must link to /admin/lucky-ids");
    strict_1.default.ok(src.includes("/admin/lucky-draws"), "batches page must link to /admin/lucky-draws");
});
(0, node_test_1.default)("Phase 9B-NF4: batches page links to subscriptions filtered by batch", () => {
    const src = readPage("batches");
    strict_1.default.ok(src.includes("plan_type=EMI") || src.includes("batch=${row.id}"), "batches page must link to subscriptions filtered by plan type or batch");
});
(0, node_test_1.default)("Phase 9B-NF4: batches page states winner waiver is future EMI only", () => {
    const src = readPage("batches");
    strict_1.default.ok(src.includes("future EMI") || src.includes("future instalments") || src.includes("future EMI instalment"), "batches page must state winner waiver applies to future EMI only");
});
(0, node_test_1.default)("Phase 9B-NF4: batches page does not contain fake draw readiness claim or fake paid-first-EMI status copy", () => {
    const src = readPage("batches");
    // "Draw readiness" is a legitimate term for explaining the concept; the guard is
    // against hardcoded fake claims such as "Draw ready: Yes" or "Paid first EMI: Yes".
    strict_1.default.ok(!src.includes("Draw ready: Yes") && !src.includes("Paid first EMI: Yes"), "batches page must not contain hardcoded fake draw-ready or paid-first-EMI claims");
    // "No fake draw readiness" is acceptable as explanatory/warning copy on the page.
    // The guard is specifically against presenting a hardcoded fake claim to the user.
    strict_1.default.ok(!src.includes(">Draw ready<") && !src.includes("draw is ready"), "batches page must not present draw-ready as a hardcoded positive claim");
});
// ── 6. Phase 9B-NF5: Subscriptions page — plan-type boundaries clear
(0, node_test_1.default)("Phase 9B-NF5: subscriptions page carries 'Sales & Contracts' module eyebrow", () => {
    const src = readPage("subscriptions");
    strict_1.default.ok(src.includes("Sales & Contracts"), "subscriptions page must carry 'Sales & Contracts' module label");
});
(0, node_test_1.default)("Phase 9B-NF5: subscriptions page carries 'Contract source workflow' language", () => {
    const src = readPage("subscriptions");
    strict_1.default.ok(src.includes("Contract source workflow") || src.includes("Contract Source Workflow"), "subscriptions page must include contract source workflow language");
});
(0, node_test_1.default)("Phase 9B-NF5: subscriptions page separates Advance EMI Lucky Plan context from Rent/Lease", () => {
    const src = readPage("subscriptions");
    strict_1.default.ok(src.includes("Lucky ID") && src.includes("Lucky Plan"), "subscriptions page must mention Lucky ID and Lucky Plan context");
    strict_1.default.ok(src.includes("Rent") && src.includes("Lease"), "subscriptions page must mention Rent and Lease plan types");
    strict_1.default.ok(src.includes("No Lucky ID") || src.includes("no draw") || src.includes("No Lucky Draw"), "subscriptions page must state Rent/Lease have no Lucky ID or draw context");
});
(0, node_test_1.default)("Phase 9B-NF5: subscriptions page states winner waiver is future EMI only", () => {
    const src = readPage("subscriptions");
    strict_1.default.ok(src.includes("future EMI") || src.includes("future instalments"), "subscriptions page must state winner waiver applies to future EMI only");
});
(0, node_test_1.default)("Phase 9B-NF5: subscriptions page names Collections & Cashier for payment/receipt", () => {
    const src = readPage("subscriptions");
    strict_1.default.ok(src.includes("Collections & Cashier"), "subscriptions page must name Collections & Cashier for payment and receipt");
});
(0, node_test_1.default)("Phase 9B-NF5: subscriptions page names Accounting & Reconciliation for bridge/reconciliation", () => {
    const src = readPage("subscriptions");
    strict_1.default.ok(src.includes("Accounting & Reconciliation"), "subscriptions page must name Accounting & Reconciliation");
});
(0, node_test_1.default)("Phase 9B-NF5: subscriptions page names Delivery & Service for delivery/handover", () => {
    const src = readPage("subscriptions");
    strict_1.default.ok(src.includes("Delivery & Service"), "subscriptions page must name Delivery & Service for delivery and handover");
});
// ── 7. Phase 9B-NF6: Inventory page — stock source workflow, no billing/payment creation
(0, node_test_1.default)("Phase 9B-NF6: inventory page carries 'Inventory & Stock' module eyebrow", () => {
    const src = readPage("inventory");
    strict_1.default.ok(src.includes("Inventory & Stock"), "inventory page must carry 'Inventory & Stock' module label");
});
(0, node_test_1.default)("Phase 9B-NF6: inventory page carries 'Stock source workflow' language", () => {
    const src = readPage("inventory");
    strict_1.default.ok(src.includes("Stock source workflow") || src.includes("stock source workflow"), "inventory page must include stock source workflow language");
});
(0, node_test_1.default)("Phase 9B-NF6: inventory page separates stock on hand, available, reserved, and delivery out", () => {
    const src = readPage("inventory");
    strict_1.default.ok(src.includes("on_hand_qty") || src.includes("On hand") || src.includes("On Hand"), "inventory page must show on-hand stock");
    strict_1.default.ok(src.includes("available_qty") || src.includes("Available"), "inventory page must show available stock");
    strict_1.default.ok(src.includes("reserved_qty") || src.includes("Reserved"), "inventory page must show reserved stock");
    strict_1.default.ok(src.includes("Delivery out") || src.includes("EMI_DELIVERY_OUT"), "inventory page must show delivery-out context");
});
(0, node_test_1.default)("Phase 9B-NF6: inventory page names Purchases & Vendors for purchase receipt / supply chain", () => {
    const src = readPage("inventory");
    strict_1.default.ok(src.includes("Purchases & Vendors") || src.includes("purchases"), "inventory page must link or name Purchases & Vendors for purchase receipt");
});
(0, node_test_1.default)("Phase 9B-NF6: inventory page names Accounting & Reconciliation for bridge posting", () => {
    const src = readPage("inventory");
    strict_1.default.ok(src.includes("Accounting & Reconciliation") || src.includes("accounting bridge"), "inventory page must name Accounting & Reconciliation for COGS/bridge posting");
});
(0, node_test_1.default)("Phase 9B-NF6: inventory page does not link stock source to billing or payment creation", () => {
    const src = readPage("inventory");
    strict_1.default.ok(!src.includes("Create vendor payment") && !src.includes("Post purchase bill"), "inventory page must not link stock to billing or payment creation");
});
// ── 8. Phase 9B-NF7: Object detail cockpit polish ──────────────────────────────
// These guard the touched object/detail pages. They are file-content / existence
// based (no module imports). Inventory per-item /inventory/items/[id] detail
// now exists as a read-only drill-down and is asserted below.
const customerDetail = "customers/[id]";
const subscriptionDetail = "subscriptions/[id]";
const batchDetail = "batches/[id]";
const inventoryItemsSource = "inventory/items";
// 8.0 — Touched detail pages exist; inventory per-item [id] detail is now a live drill-down.
(0, node_test_1.default)("Phase 9B-NF7: touched detail pages exist (customer, subscription, batch) and inventory items source exists", () => {
    for (const rel of [customerDetail, subscriptionDetail, batchDetail, inventoryItemsSource]) {
        strict_1.default.ok((0, node_fs_1.existsSync)(pagePath(rel)), `${rel}/page.tsx must exist`);
    }
});
(0, node_test_1.default)("Phase 9B-NF7C: inventory per-item /inventory/items/[id] detail route exists as a drill-down", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)(pagePath("inventory/items/[id]")), "inventory items detail page must exist as a real drill-down");
    const src = readPage("inventory/items/[id]");
    strict_1.default.ok(src.includes("Item summary"), "inventory item detail must include an item summary");
    strict_1.default.ok(src.includes("Stock controls"), "inventory item detail must include stock controls");
});
// 8.1 — Customer detail cockpit (NF7A)
(0, node_test_1.default)("Phase 9B-NF7A: customer detail carries Profiles & Parties + 'Customer profile source'", () => {
    const src = readPage(customerDetail);
    strict_1.default.ok(src.includes("Profiles & Parties"), "customer detail must carry Profiles & Parties module label");
    strict_1.default.ok(src.includes("Customer profile source"), "customer detail must include 'Customer profile source' language");
});
(0, node_test_1.default)("Phase 9B-NF7A: customer detail attributes money, collections, contracts, and accounting to owning modules", () => {
    const src = readPage(customerDetail);
    strict_1.default.ok(src.includes("Money posture belongs to Finance Operations"), "customer detail must state money posture belongs to Finance Operations");
    strict_1.default.ok(src.includes("Collections belong to Collections & Cashier"), "customer detail must state collections belong to Collections & Cashier");
    strict_1.default.ok(src.includes("Contracts belong to Sales & Contracts"), "customer detail must state contracts belong to Sales & Contracts");
    strict_1.default.ok(src.includes("Accounting bridge and reconciliation evidence belong to Accounting & Reconciliation"), "customer detail must attribute accounting bridge/reconciliation evidence to Accounting & Reconciliation");
});
(0, node_test_1.default)("Phase 9B-NF7A: customer detail does not imply payment/accounting posting from the profile page", () => {
    const src = readPage(customerDetail);
    strict_1.default.ok(!src.includes("Post payment") &&
        !src.includes("Post receipt") &&
        !src.includes("Create journal") &&
        !src.includes("Post journal"), "customer detail must not imply payment posting or journal creation");
});
// 8.2 — Subscription detail cockpit (NF7B)
(0, node_test_1.default)("Phase 9B-NF7B: subscription detail carries Sales & Contracts + 'Contract source workflow'", () => {
    const src = readPage(subscriptionDetail);
    strict_1.default.ok(src.includes("Sales & Contracts"), "subscription detail must carry Sales & Contracts module label");
    strict_1.default.ok(src.includes("Contract source workflow"), "subscription detail must include 'Contract source workflow' language");
});
(0, node_test_1.default)("Phase 9B-NF7B: subscription detail preserves Advance EMI vs Rent/Lease Lucky ID boundary", () => {
    const src = readPage(subscriptionDetail);
    strict_1.default.ok(src.includes("Advance EMI uses Lucky ID and batch"), "subscription detail must state Advance EMI uses Lucky ID and batch");
    strict_1.default.ok(src.includes("Rent/Lease has no Lucky ID"), "subscription detail must state Rent/Lease has no Lucky ID");
});
(0, node_test_1.default)("Phase 9B-NF7B: subscription detail states winner waiver means future EMI waiver only", () => {
    const src = readPage(subscriptionDetail);
    strict_1.default.ok(src.includes("Winner waiver means future EMI waiver only"), "subscription detail must state winner waiver means future EMI waiver only");
});
(0, node_test_1.default)("Phase 9B-NF7B: subscription detail attributes payment, delivery, and accounting to owning modules", () => {
    const src = readPage(subscriptionDetail);
    strict_1.default.ok(src.includes("Payment and receipt belong to Collections & Cashier"), "subscription detail must attribute payment and receipt to Collections & Cashier");
    strict_1.default.ok(src.includes("Delivery/handover belongs to Delivery & Service"), "subscription detail must attribute delivery/handover to Delivery & Service");
    strict_1.default.ok(src.includes("Accounting bridge/reconciliation belongs to Accounting & Reconciliation"), "subscription detail must attribute accounting bridge/reconciliation to Accounting & Reconciliation");
});
// 8.3 — Batch detail cockpit (NF7D)
(0, node_test_1.default)("Phase 9B-NF7D: batch detail carries 'Lucky Plan Control — Batch source'", () => {
    const src = readPage(batchDetail);
    strict_1.default.ok(src.includes("Lucky Plan Control — Batch source"), "batch detail must include 'Lucky Plan Control — Batch source' language");
    strict_1.default.ok(src.includes("Lucky IDs 00–99 are batch-scoped"), "batch detail must state Lucky IDs 00–99 are batch-scoped");
});
(0, node_test_1.default)("Phase 9B-NF7D: batch detail does not fake draw readiness or winner state", () => {
    const src = readPage(batchDetail);
    strict_1.default.ok(src.includes("Draw readiness must come from real backend state"), "batch detail must require draw readiness from real backend state");
    strict_1.default.ok(!src.includes("Draw ready: Yes") &&
        !src.includes("Paid first EMI: Yes") &&
        !src.includes(">Draw ready<") &&
        !src.includes("draw is ready"), "batch detail must not present a hardcoded fake draw-ready or winner claim");
});
(0, node_test_1.default)("Phase 9B-NF7D: batch detail states winner waiver future-EMI-only and links Lucky IDs/Draws + batch subscriptions", () => {
    const src = readPage(batchDetail);
    strict_1.default.ok(src.includes("Winner waiver means future EMI waiver only"), "batch detail must state winner waiver means future EMI waiver only");
    strict_1.default.ok(src.includes("/admin/lucky-ids"), "batch detail must link to /admin/lucky-ids");
    strict_1.default.ok(src.includes("/admin/lucky-draws"), "batch detail must link to /admin/lucky-draws");
    strict_1.default.ok(src.includes("Subscriptions filtered by batch") || src.includes("batch_id=${batchId}"), "batch detail must surface subscriptions filtered by batch");
    strict_1.default.ok(src.includes("Payment/receipt belongs to Collections & Cashier"), "batch detail must attribute payment/receipt to Collections & Cashier");
    strict_1.default.ok(src.includes("Accounting bridge/reconciliation belongs to Accounting & Reconciliation"), "batch detail must attribute accounting bridge/reconciliation to Accounting & Reconciliation");
});
// 8.4 — Inventory item source cockpit (NF7C)
(0, node_test_1.default)("Phase 9B-NF7C: inventory items source carries Inventory & Stock + 'Stock source workflow'", () => {
    const src = readPage(inventoryItemsSource);
    strict_1.default.ok(src.includes("Inventory & Stock"), "inventory items source must carry Inventory & Stock module label");
    strict_1.default.ok(src.includes("Stock source workflow"), "inventory items source must include 'Stock source workflow' language");
});
(0, node_test_1.default)("Phase 9B-NF7C: inventory items source shows the stock movement vocabulary", () => {
    const src = readPage(inventoryItemsSource);
    for (const word of [
        "Stock on hand",
        "Available",
        "Reserved",
        "Delivery out",
        "Adjustment",
        "Purchase receipt",
        "Return/hold/maintenance",
    ]) {
        strict_1.default.ok(src.includes(word), `inventory items source must show '${word}'`);
    }
});
(0, node_test_1.default)("Phase 9B-NF7C: inventory items source attributes vendor purchase and accounting bridge to owning modules", () => {
    const src = readPage(inventoryItemsSource);
    strict_1.default.ok(src.includes("Vendor purchase/payable belongs to Purchases & Vendors"), "inventory items source must attribute vendor purchase/payable to Purchases & Vendors");
    strict_1.default.ok(src.includes("Accounting bridge belongs to Accounting & Reconciliation"), "inventory items source must attribute accounting bridge to Accounting & Reconciliation");
});
(0, node_test_1.default)("Phase 9B-NF7C: inventory items source does not imply stock movement creation from page load", () => {
    const src = readPage(inventoryItemsSource);
    strict_1.default.ok(!src.includes("Create stock movement") &&
        !src.includes("Post stock movement") &&
        !src.includes("Create vendor payment") &&
        !src.includes("Post purchase bill"), "inventory items source must not imply stock movement, vendor payment, or purchase bill creation");
});
// 8.5 — Cross-page: no unsafe mutation labels appear without source-module context
(0, node_test_1.default)("Phase 9B-NF7: no unsafe finance/stock posting labels appear on touched detail pages", () => {
    const unsafe = [
        "Post payment",
        "Post receipt",
        "Create journal",
        "Post journal",
        "Auto-reconcile",
        "Auto-post",
        "Reconcile now",
        "Settle now",
        "Create stock movement",
        "Post stock movement",
    ];
    for (const rel of [customerDetail, subscriptionDetail, batchDetail, inventoryItemsSource]) {
        const src = readPage(rel);
        for (const label of unsafe) {
            strict_1.default.ok(!src.includes(label), `${rel} must not contain unsafe mutation label '${label}'`);
        }
    }
});
(0, node_test_1.default)("Phase 9B-NF7: cross-module money references on touched detail pages name the owning module", () => {
    // Each touched page that references collection/money must name Collections & Cashier
    // and/or Accounting & Reconciliation so no cross-boundary action is unattributed.
    for (const rel of [customerDetail, subscriptionDetail, batchDetail]) {
        const src = readPage(rel);
        strict_1.default.ok(src.includes("Collections & Cashier"), `${rel} must name Collections & Cashier for collection/receipt context`);
        strict_1.default.ok(src.includes("Accounting & Reconciliation"), `${rel} must name Accounting & Reconciliation for bridge/reconciliation context`);
    }
});
