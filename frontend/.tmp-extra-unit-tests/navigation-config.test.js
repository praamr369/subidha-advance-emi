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
const navigationSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(thisFileDir, "../../src/config/navigation.ts"), "utf8");
const registrySource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(thisFileDir, "../../src/config/admin-route-registry.ts"), "utf8");
// Phase 1: canonical 14 business module groups are present in navigation icon map
(0, node_test_1.default)("admin sidebar has Phase 1 canonical business module groups", () => {
    const expectedGroupLabels = [
        "Command Center",
        "Profiles & Parties",
        "CRM & Requests",
        "Sales & Contracts",
        "Lucky Plan Control",
        "Collections & Cashier",
        "Finance Operations",
        "Accounting & Reconciliation",
        "Inventory & Stock",
        "Purchases & Vendors",
        "Delivery & Service",
        "HR & Staff",
        "BI & Reports",
        "Settings & Governance",
    ];
    for (const label of expectedGroupLabels) {
        strict_1.default.ok(navigationSource.includes(`"${label}"`), `Missing canonical module group label: "${label}"`);
    }
});
// Phase 3: Lucky Plan Control group links to canonical /admin/lucky-plan/* routes
(0, node_test_1.default)("Lucky Plan Control registry items use canonical /admin/lucky-plan/* routes", () => {
    strict_1.default.ok(registrySource.includes('"Lucky Plan Control"'), "Missing Lucky Plan Control group in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanControl"), "Missing luckyPlanControl route in Lucky Plan registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanBatches"), "Missing luckyPlanBatches route in Lucky Plan registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanLuckyIds"), "Missing luckyPlanLuckyIds route in Lucky Plan registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanDraws"), "Missing luckyPlanDraws route in Lucky Plan registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanWinners"), "Missing luckyPlanWinners route in Lucky Plan registry");
});
// Phase 3: Rent/Lease is NOT inside Lucky Plan Control
(0, node_test_1.default)("rent/lease routes do not appear inside Lucky Plan Control navigation block", () => {
    const lines = registrySource.split("\n");
    const luckyPlanStart = lines.findIndex((l) => l.includes('"Lucky Plan Control"'));
    strict_1.default.ok(luckyPlanStart !== -1, "Lucky Plan Control group not found in registry");
    // Find next group boundary after Lucky Plan Control
    let luckyPlanEnd = lines.length;
    for (let i = luckyPlanStart + 1; i < lines.length; i++) {
        const line = lines[i];
        // Group boundary: a new group comment or item() call with a different group string
        if (/\/\/ ── \d+\./.test(line)) {
            luckyPlanEnd = i;
            break;
        }
    }
    const luckyPlanBlock = lines.slice(luckyPlanStart, luckyPlanEnd).join("\n");
    strict_1.default.ok(!luckyPlanBlock.includes("rentLease") && !luckyPlanBlock.includes("rent-lease"), "Rent/lease routes must not be inside Lucky Plan Control navigation block");
});
// Phase 3: vendor role navigation still works
(0, node_test_1.default)("vendor role navigation exists", () => {
    strict_1.default.ok(navigationSource.includes("VENDOR: ["));
    strict_1.default.ok(navigationSource.includes('href: "/vendor/quotes"') || navigationSource.includes("VENDOR_ROUTES"));
    strict_1.default.ok(navigationSource.includes('href: "/vendor/ledger"') || navigationSource.includes("VENDOR_ROUTES"));
    strict_1.default.ok(navigationSource.includes('href: "/vendor/notifications"') || navigationSource.includes("VENDOR_ROUTES"));
});
(0, node_test_1.default)("Settings & Governance sidebar includes business compliance route", () => {
    const lines = registrySource.split("\n");
    const settingsStart = lines.findIndex((line) => line.includes('"Settings & Governance"'));
    strict_1.default.ok(settingsStart !== -1, "Settings & Governance group not found in registry");
    const settingsBlock = lines.slice(settingsStart).join("\n");
    strict_1.default.ok(settingsBlock.includes("ROUTES.admin.settingsBusinessCompliance"), "Settings & Governance sidebar must expose Business Compliance");
    strict_1.default.ok(settingsBlock.includes("Contract templates, e-sign evidence"), "Business Compliance sidebar description must expose contract/e-sign governance scope");
    strict_1.default.ok(settingsBlock.includes("ROUTES.admin.settingsLegalControls"), "Settings & Governance sidebar must expose Legal & GST Controls");
    strict_1.default.ok(settingsBlock.includes("DB-backed GST mode"), "Legal & GST Controls sidebar description must expose DB-backed settings scope");
});
