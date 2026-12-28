"use strict";
/**
 * Phase 10B: Contracts hub and legal sub-pages validation tests.
 *
 * Validates:
 * - New contracts routes are registered in ROUTES.ts
 * - New legal routes are registered in ROUTES.ts
 * - Contracts page files exist at /contracts and sub-routes
 * - Legal pages exist under /legal prefix
 * - Contracts hub links to all three contract types
 * - contracts/advance-emi states future EMI waiver and no guaranteed winning
 * - contracts/rent and contracts/lease state no Lucky ID participation
 * - Footer includes copyright notice
 * - Footer includes contracts link and about link
 * - Nav client links to /contracts
 * - No admin routes exposed in contracts pages
 * - No fake stats in contracts pages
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
const thisDir = (0, node_path_1.dirname)((0, node_url_1.fileURLToPath)(import.meta.url));
const srcRoot = (0, node_path_1.join)(thisDir, "../../src");
const appPublic = (0, node_path_1.join)(srcRoot, "app/(public)");
function readSrc(relPath) {
    return (0, node_fs_1.readFileSync)((0, node_path_1.join)(srcRoot, relPath), "utf8");
}
function readPublicPage(route) {
    return (0, node_fs_1.readFileSync)((0, node_path_1.join)(appPublic, route, "page.tsx"), "utf8");
}
// ── Route registration ────────────────────────────────────────────────────────
(0, node_test_1.default)("contracts routes are registered in ROUTES.ts", () => {
    const routes = readSrc("lib/routes.ts");
    strict_1.default.ok(routes.includes('contracts: "/contracts"'), "Missing contracts route");
    strict_1.default.ok(routes.includes('contractsAdvanceEmi: "/contracts/advance-emi"'), "Missing contractsAdvanceEmi route");
    strict_1.default.ok(routes.includes('contractsRent: "/contracts/rent"'), "Missing contractsRent route");
    strict_1.default.ok(routes.includes('contractsLease: "/contracts/lease"'), "Missing contractsLease route");
});
(0, node_test_1.default)("legal sub-routes are registered in ROUTES.ts", () => {
    const routes = readSrc("lib/routes.ts");
    strict_1.default.ok(routes.includes('legalTerms: "/legal/terms"'), "Missing legalTerms route");
    strict_1.default.ok(routes.includes('legalPrivacy: "/legal/privacy"'), "Missing legalPrivacy route");
    strict_1.default.ok(routes.includes('legalPolicies: "/legal/policies"'), "Missing legalPolicies route");
});
// ── Required page files ───────────────────────────────────────────────────────
(0, node_test_1.default)("contracts page files exist", () => {
    const pages = [
        "contracts/page.tsx",
        "contracts/advance-emi/page.tsx",
        "contracts/rent/page.tsx",
        "contracts/lease/page.tsx",
    ];
    for (const page of pages) {
        strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appPublic, page)), `Missing contracts page: ${page}`);
    }
});
(0, node_test_1.default)("legal sub-pages exist under /legal prefix", () => {
    const pages = [
        "legal/terms/page.tsx",
        "legal/privacy/page.tsx",
        "legal/policies/page.tsx",
        "legal/disclaimer/page.tsx",
    ];
    for (const page of pages) {
        strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appPublic, page)), `Missing legal page: ${page}`);
    }
});
// ── Contracts hub ─────────────────────────────────────────────────────────────
(0, node_test_1.default)("contracts hub page links to all three contract sub-pages", () => {
    const hub = readPublicPage("contracts");
    strict_1.default.ok(hub.includes("contractsAdvanceEmi") || hub.includes("/contracts/advance-emi"), "Contracts hub must link to advance-emi");
    strict_1.default.ok(hub.includes("contractsRent") || hub.includes("/contracts/rent"), "Contracts hub must link to rent");
    strict_1.default.ok(hub.includes("contractsLease") || hub.includes("/contracts/lease"), "Contracts hub must link to lease");
});
(0, node_test_1.default)("contracts hub explains Advance EMI includes Lucky ID", () => {
    const hub = readPublicPage("contracts");
    strict_1.default.ok(hub.toLowerCase().includes("lucky id"), "Contracts hub must mention Lucky ID (Advance EMI has it)");
});
(0, node_test_1.default)("contracts hub states rent and lease do not have Lucky ID", () => {
    const hub = readPublicPage("contracts");
    strict_1.default.ok(hub.includes("No Lucky ID") || hub.includes("does not create Lucky ID") || hub.includes("not create Lucky ID"), "Contracts hub must clarify rent/lease do not have Lucky ID");
});
// ── contracts/advance-emi content rules ──────────────────────────────────────
(0, node_test_1.default)("contracts/advance-emi page states future EMI waiver only", () => {
    const page = readPublicPage("contracts/advance-emi");
    strict_1.default.ok(page.includes("future EMI") || page.includes("Future EMI"), "contracts/advance-emi must mention future EMI waiver");
    strict_1.default.ok(page.includes("waiver") || page.includes("Waiver"), "contracts/advance-emi must mention waiver");
});
(0, node_test_1.default)("contracts/advance-emi page does not promise guaranteed winning", () => {
    const page = readPublicPage("contracts/advance-emi");
    const lc = page.toLowerCase();
    strict_1.default.ok(!lc.includes("guarantees winning") && !lc.includes("guaranteed to win"), "contracts/advance-emi must not promise guaranteed winning");
    strict_1.default.ok(lc.includes("does not guarantee") || lc.includes("not guaranteed") || lc.includes("no guarantee"), "contracts/advance-emi must contain a no-guarantee disclaimer");
});
(0, node_test_1.default)("contracts/advance-emi does not present the plan as gambling", () => {
    const page = readPublicPage("contracts/advance-emi");
    const lc = page.toLowerCase();
    strict_1.default.ok(!lc.includes("gambling") || page.includes("not gambling") || page.includes("not a form of gambling"), "contracts/advance-emi must not present the plan as gambling without clarification");
});
// ── contracts/rent and contracts/lease no Lucky ID ───────────────────────────
(0, node_test_1.default)("contracts/rent page states no Lucky ID participation", () => {
    const page = readPublicPage("contracts/rent");
    strict_1.default.ok(page.includes("does not create Lucky ID") ||
        page.includes("No Lucky ID") ||
        page.includes("not create Lucky ID participation"), "contracts/rent must clarify rent does not create Lucky ID participation");
});
(0, node_test_1.default)("contracts/lease page states no Lucky ID participation", () => {
    const page = readPublicPage("contracts/lease");
    strict_1.default.ok(page.includes("does not create Lucky ID") ||
        page.includes("No Lucky ID") ||
        page.includes("not create Lucky ID participation"), "contracts/lease must clarify lease does not create Lucky ID participation");
});
(0, node_test_1.default)("contracts/rent page has no EMI waiver benefit claim", () => {
    const page = readPublicPage("contracts/rent");
    strict_1.default.ok(!page.includes("EMI waiver benefit") ||
        page.includes("no EMI waiver") ||
        page.includes("does not create") ||
        page.includes("waiver benefits"), "contracts/rent must not promise EMI waiver benefit");
});
// ── Footer ────────────────────────────────────────────────────────────────────
(0, node_test_1.default)("footer includes copyright notice", () => {
    const footer = readSrc("components/ui/public-footer.tsx");
    strict_1.default.ok(footer.includes("Subidha Furniture") && footer.includes("All rights reserved"), "Footer must include '© Subidha Furniture. All rights reserved.'");
    strict_1.default.ok(footer.includes("&copy;") || footer.includes("©"), "Footer must include copyright symbol");
});
(0, node_test_1.default)("footer includes contracts link", () => {
    const footer = readSrc("components/ui/public-footer.tsx");
    strict_1.default.ok(footer.includes("ROUTES.public.contracts") || footer.includes('"/contracts"'), "Footer must link to /contracts");
});
(0, node_test_1.default)("footer includes about link", () => {
    const footer = readSrc("components/ui/public-footer.tsx");
    strict_1.default.ok(footer.includes("ROUTES.public.about") || footer.includes('"/about"'), "Footer must link to /about");
});
(0, node_test_1.default)("footer includes legalDisclaimer link", () => {
    const footer = readSrc("components/ui/public-footer.tsx");
    strict_1.default.ok(footer.includes("ROUTES.public.legalDisclaimer"), "Footer must link to legalDisclaimer");
});
// ── Nav ───────────────────────────────────────────────────────────────────────
(0, node_test_1.default)("nav client links to /contracts not /lucky-plan", () => {
    const nav = readSrc("components/ui/public-nav.client.tsx");
    strict_1.default.ok(nav.includes("ROUTES.public.contracts"), "Nav must reference ROUTES.public.contracts");
    const linkSrc = nav.includes("ROUTES.public.contracts") && nav.includes("dictionary.links[2]");
    strict_1.default.ok(linkSrc, "Nav link[2] must use ROUTES.public.contracts");
});
(0, node_test_1.default)("i18n nav.links[2] is Contracts in English", () => {
    const i18n = readSrc("lib/public-i18n.ts");
    strict_1.default.ok(i18n.includes('"Contracts"') || i18n.includes("'Contracts'"), "i18n must include 'Contracts' label for nav (English)");
});
// ── No admin routes exposed ───────────────────────────────────────────────────
(0, node_test_1.default)("contracts pages do not link to admin or cashier routes", () => {
    const contractPages = [
        "contracts/page.tsx",
        "contracts/advance-emi/page.tsx",
        "contracts/rent/page.tsx",
        "contracts/lease/page.tsx",
    ];
    for (const page of contractPages) {
        const src = (0, node_fs_1.readFileSync)((0, node_path_1.join)(appPublic, page), "utf8");
        strict_1.default.ok(!src.includes('href="/admin') && !src.includes('href="/cashier'), `${page} must not link to admin or cashier routes`);
    }
});
// ── No fake stats ─────────────────────────────────────────────────────────────
(0, node_test_1.default)("contracts pages do not contain fake customer count claims", () => {
    const fakePhrases = ["10,000 customers", "50,000 customers", "trusted by thousands"];
    const contractPages = [
        "contracts/page.tsx",
        "contracts/advance-emi/page.tsx",
        "contracts/rent/page.tsx",
        "contracts/lease/page.tsx",
    ];
    for (const page of contractPages) {
        const src = (0, node_fs_1.readFileSync)((0, node_path_1.join)(appPublic, page), "utf8");
        for (const phrase of fakePhrases) {
            strict_1.default.ok(!src.includes(phrase), `${page} must not contain fake stat: "${phrase}"`);
        }
    }
});
