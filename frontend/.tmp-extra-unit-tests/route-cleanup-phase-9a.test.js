"use strict";
/**
 * Phase 9A — Cleanup Audit & Safe Repo Hygiene unit tests.
 *
 * These tests are CLASSIFICATION + SAFETY guards only. They do not delete or
 * change any route, page, or backend endpoint. They lock in the Phase 9A audit
 * conclusions so a later phase cannot silently:
 *   - drop a route that is intentionally preserved,
 *   - flip a compatibility-alias redirect in the wrong direction,
 *   - turn a documented backend gap into fake data / a dead button,
 *   - merge Manufacturing into Inventory/Purchases without design approval.
 *
 * All assertions are file-content / file-existence based (no module imports),
 * so they run under raw `node --test frontend/tests/unit/*.test.ts`.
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
const appRoot = (0, node_path_1.join)(thisFileDir, "../../src/app/(dashboard)/admin");
const pagePath = (rel) => (0, node_path_1.join)(appRoot, rel, "page.tsx");
const readPage = (rel) => (0, node_fs_1.readFileSync)(pagePath(rel), "utf8");
// ── 1. Phase 9A classified routes all have route constants ─────────────────────
//
// Every route the phase brief asks to "classify, not delete" must still be a
// first-class route constant. This is the do-not-silently-drop guard.
(0, node_test_1.default)("Phase 9A: all classified routes have constants in routes.ts", () => {
    const requiredPaths = [
        "/admin/customers",
        "/admin/partners",
        "/admin/vendors",
        "/admin/hr/staff",
        "/admin/branches",
        "/admin/crm/parties",
        "/admin/batches",
        "/admin/lucky-ids",
        "/admin/lucky-draws",
        "/admin/outstandings",
        // NOTE: legacy "/admin/customer-advances" intentionally omitted — it has a
        // page and is the active redirect target of financeCustomerAdvances, but it
        // has no named ROUTES constant (documented frontend gap / Phase 9B candidate).
        "/admin/requests/online-enquiries",
        "/admin/requests/support",
        "/admin/requests/subscriptions",
        "/admin/service-desk/cases",
        "/admin/vendors/ledger",
        "/admin/vendors/outstanding",
        "/admin/purchases/vendor-returns",
        "/admin/reports/customer-analytics",
        "/admin/manufacturing",
    ];
    for (const p of requiredPaths) {
        strict_1.default.ok(routesSource.includes(`"${p}"`), `Missing classified route constant: ${p}`);
    }
});
// ── 2. Do-not-delete: legacy content-owning pages still exist ──────────────────
//
// These legacy routes still HOST the real page (the canonical /admin/profiles/*,
// /admin/lucky-plan/*, /admin/finance/* paths redirect back to them). Phase 9A
// must keep them on disk.
(0, node_test_1.default)("Phase 9A: legacy content-owning route pages are not deleted", () => {
    const legacyPages = [
        "customers",
        "partners",
        "vendors",
        "hr/staff",
        "branches",
        "crm/parties",
        "batches",
        "lucky-ids",
        "lucky-draws",
        "outstandings",
        "customer-advances",
    ];
    for (const rel of legacyPages) {
        strict_1.default.ok((0, node_fs_1.existsSync)(pagePath(rel)), `Legacy content page must remain: /admin/${rel}`);
    }
});
(0, node_test_1.default)("Phase 9A: request hub legacy pages redirect to canonical request routes", () => {
    const aliasTargets = {
        "online-enquiries": "/admin/requests/online-enquiries",
        "support-requests": "/admin/requests/support",
        "subscription-requests": "/admin/requests/subscriptions",
    };
    for (const [rel, target] of Object.entries(aliasTargets)) {
        const src = readPage(rel);
        strict_1.default.ok(src.includes("redirect("), `/admin/${rel} must be a thin redirect alias`);
        strict_1.default.ok(src.includes(`redirect("${target}")`), `/admin/${rel} must redirect to ${target}`);
    }
});
(0, node_test_1.default)("Phase 9A: canonical request hub pages exist and are not redirects", () => {
    for (const rel of ["requests/online-enquiries", "requests/support", "requests/subscriptions"]) {
        const src = readPage(rel);
        strict_1.default.ok((0, node_fs_1.existsSync)(pagePath(rel)), `Canonical request page must exist: /admin/${rel}`);
        strict_1.default.ok(!src.includes("redirect("), `/admin/${rel} must be a real page, not a redirect`);
    }
});
// ── 3. Compatibility-alias redirect direction is preserved ─────────────────────
//
// The canonical "new" routes are thin redirect aliases pointing BACK to the
// legacy content routes. Locking the direction prevents an accidental redirect
// loop or a premature content move.
(0, node_test_1.default)("Phase 9A: profile canonical routes are thin aliases redirecting to legacy content", () => {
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
        strict_1.default.ok(src.includes("redirect("), `/admin/${rel} must be a thin redirect alias`);
        strict_1.default.ok(src.includes(`redirect("${target}")`), `/admin/${rel} must redirect to ${target}`);
    }
});
(0, node_test_1.default)("Phase 9A: lucky-plan and finance canonical routes redirect to legacy content", () => {
    const aliasTargets = {
        "lucky-plan/batches": "/admin/batches",
        "lucky-plan/lucky-ids": "/admin/lucky-ids",
        "lucky-plan/draws": "/admin/lucky-draws",
        "finance/outstandings": "/admin/outstandings",
        "finance/customer-advances": "/admin/customer-advances",
    };
    for (const [rel, target] of Object.entries(aliasTargets)) {
        const src = readPage(rel);
        strict_1.default.ok(src.includes(`redirect("${target}")`), `/admin/${rel} must redirect to ${target}`);
    }
});
// ── 4. Documented backend gaps are preserved (no fake page) ────────────────────
//
// These paths are intentionally pageless: their backend contract does not exist
// yet. Phase 9A must NOT fabricate a page (that would be fake readiness).
(0, node_test_1.default)("Phase 9A: documented gap routes remain pageless (no fake readiness)", () => {
    const gapPages = ["finance/refunds"];
    for (const rel of gapPages) {
        strict_1.default.ok(!(0, node_fs_1.existsSync)(pagePath(rel)), `/admin/${rel} must remain pageless (documented gap — no backend contract yet)`);
    }
});
// ── 5. Gap pages that DO exist are honest (no fetch, no fake numbers) ──────────
(0, node_test_1.default)("Phase 9A: customer-analytics report is implemented and links to customer profiles", () => {
    const src = readPage("reports/customer-analytics");
    strict_1.default.ok(src.includes("apiFetch"), "customer-analytics must fetch live retention data");
    strict_1.default.ok(src.includes("Open profile"), "customer-analytics must link to customer profile drill-down");
    strict_1.default.ok(!src.includes("not yet implemented") && !src.includes("Not yet implemented"), "customer-analytics must no longer claim it is unimplemented");
});
(0, node_test_1.default)("Phase 9A: lucky-plan winners page is implemented and fetches live winner records", () => {
    const src = readPage("lucky-plan/winners");
    strict_1.default.ok(src.includes("listLuckyDrawWinners"), "winners page must fetch live winner data");
    strict_1.default.ok(src.includes("useEffect"), "winners page must load data on mount");
    strict_1.default.ok(src.includes("future EMI"), "winners page must preserve the future-EMI waiver rule");
    strict_1.default.ok(!src.includes("Gap") && !src.includes("No fake winner data"), "winners page must no longer describe itself as a missing-endpoint gap");
});
(0, node_test_1.default)("Phase 9A: vendor ledger and outstanding pages provide live drill-down", () => {
    const stubPages = ["vendors/ledger", "vendors/outstanding"];
    for (const rel of stubPages) {
        strict_1.default.ok((0, node_fs_1.existsSync)(pagePath(rel)), `Second-pass stub page must exist: /admin/${rel}`);
    }
    const ledger = readPage("vendors/ledger");
    const outstanding = readPage("vendors/outstanding");
    strict_1.default.ok(ledger.includes("Ledger snapshot"), "vendor ledger must expose a live ledger snapshot");
    strict_1.default.ok(ledger.includes("Open vendor detail"), "vendor ledger must link to vendor detail drill-down");
    strict_1.default.ok(outstanding.includes("Outstanding summary"), "vendor outstanding must expose an outstanding summary");
    strict_1.default.ok(outstanding.includes("Open vendor detail"), "vendor outstanding must link to vendor detail drill-down");
});
// ── 6. Safety boundary: classified read-only/stub pages claim no mutation ───────
(0, node_test_1.default)("Phase 9A: classified gap/stub pages contain no posting/settlement/payroll mutation copy", () => {
    const pages = [
        "vendors/ledger",
        "vendors/outstanding",
        "purchases/vendor-returns",
        "reports/customer-analytics",
        "lucky-plan/winners",
    ];
    const unsafe = [
        "auto-post",
        "posted to ledger",
        "payment posted",
        "journal posted",
        "settlement complete",
        "salary paid",
        "payroll posted",
        "marked reconciled",
    ];
    for (const rel of pages) {
        const src = readPage(rel).toLowerCase();
        for (const phrase of unsafe) {
            strict_1.default.ok(!src.includes(phrase), `/admin/${rel} must not imply mutation: "${phrase}"`);
        }
    }
});
// ── 7. Manufacturing stays separate / deferred ─────────────────────────────────
(0, node_test_1.default)("Phase 9A: Manufacturing remains a separate registry group (not merged into Purchases/Inventory)", () => {
    strict_1.default.ok(registrySource.includes('"Manufacturing"'), "Manufacturing group must remain in registry");
    const lines = registrySource.split("\n");
    const purchasesStart = lines.findIndex((l) => l.includes('"Purchases & Vendors"'));
    // Purchases & Vendors block ends at the next "// ── N." group comment.
    let purchasesEnd = lines.length;
    for (let i = purchasesStart + 1; i < lines.length; i++) {
        if (/\/\/ ── \d+\./.test(lines[i])) {
            purchasesEnd = i;
            break;
        }
    }
    const purchasesBlock = lines.slice(purchasesStart, purchasesEnd).join("\n");
    strict_1.default.ok(!purchasesBlock.includes('"Manufacturing"') && !purchasesBlock.includes("ROUTES.admin.manufacturing"), "Manufacturing must not be merged into the Purchases & Vendors group");
});
(0, node_test_1.default)("Phase 9A: Manufacturing pages still exist (deferred, not deleted)", () => {
    for (const rel of ["manufacturing", "manufacturing/boms", "manufacturing/jobs"]) {
        strict_1.default.ok((0, node_fs_1.existsSync)(pagePath(rel)), `Manufacturing page must remain: /admin/${rel}`);
    }
});
// ── 8. service-desk cases navigation points at the live cases page ────────────
(0, node_test_1.default)("Phase 9A: navigation 'Cases' item points at the live service-desk cases route", () => {
    const lines = registrySource.split("\n");
    const casesItem = lines.find((l) => l.includes('item("Delivery & Service", "Cases"'));
    strict_1.default.ok(casesItem, "Delivery & Service must keep a 'Cases' navigation item");
    strict_1.default.ok(casesItem.includes("ROUTES.admin.serviceDeskCases"), "'Cases' nav item must link to the live serviceDeskCases route");
});
// ── 9. Canonical module roots that exist resolve to real pages (route smoke) ───
(0, node_test_1.default)("Phase 9A: canonical module hub routes that exist have page files", () => {
    const hubs = [
        "profiles",
        "lucky-plan",
        "finance",
        "accounting",
        "inventory",
        "purchases",
        "hr",
        "bi",
        "reports",
        "service-desk",
        "crm",
        "requests",
    ];
    for (const rel of hubs) {
        strict_1.default.ok((0, node_fs_1.existsSync)(pagePath(rel)), `Canonical hub page must exist: /admin/${rel}`);
    }
});
// ── 10. Taxonomy still classifies the named routes (classified, not dropped) ─
(0, node_test_1.default)("Phase 9A: taxonomy still owns the classified routes", () => {
    strict_1.default.ok(taxonomySource.includes("serviceDeskCases"), "taxonomy must still classify serviceDeskCases");
    strict_1.default.ok(taxonomySource.includes("reportsCustomerAnalytics"), "taxonomy must still classify reportsCustomerAnalytics");
    strict_1.default.ok(taxonomySource.includes("purchaseVendorReturns"), "taxonomy must still classify purchaseVendorReturns");
    strict_1.default.ok(taxonomySource.includes("vendorsLedger"), "taxonomy must still classify vendorsLedger");
    strict_1.default.ok(taxonomySource.includes("vendorsOutstanding"), "taxonomy must still classify vendorsOutstanding");
});
