"use strict";
/**
 * Phase 10A: Public website content validation tests.
 *
 * Validates:
 * - Public pages exist for required routes
 * - Lucky Plan page communicates future EMI waiver only
 * - Lucky Plan page does not promise guaranteed winning
 * - Rent/Lease pages state no Lucky ID
 * - FAQ has required customer questions
 * - Rulebook has required rule sections
 * - Public routes do not expose admin/cashier paths
 * - New routes are registered in ROUTES.ts
 * - Reduced-motion CSS exists
 * - Footer references new pages
 * - LuckyIdGrid has disclaimer about no guaranteed winning
 * - Deposit readiness separated from monthly demand
 * - No fake stats in public content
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
(0, node_test_1.default)("new Phase 10A public routes are registered in ROUTES.ts", () => {
    const routes = readSrc("lib/routes.ts");
    strict_1.default.ok(routes.includes('faq: "/faq"'), "Missing faq route");
    strict_1.default.ok(routes.includes('rulebook: "/rulebook"'), "Missing rulebook route");
    strict_1.default.ok(routes.includes('customers: "/customers"'), "Missing customers route");
    strict_1.default.ok(routes.includes('partners: "/partners"'), "Missing partners route");
    strict_1.default.ok(routes.includes('legalDisclaimer: "/legal/disclaimer"'), "Missing legalDisclaimer route");
});
// ── Required page files ───────────────────────────────────────────────────────
(0, node_test_1.default)("all required public page files exist", () => {
    const pages = [
        "faq/page.tsx",
        "rulebook/page.tsx",
        "customers/page.tsx",
        "partners/page.tsx",
        "legal/disclaimer/page.tsx",
    ];
    for (const page of pages) {
        strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appPublic, page)), `Missing public page: ${page}`);
    }
});
// ── Lucky Plan content rules ──────────────────────────────────────────────────
(0, node_test_1.default)("Lucky Plan page states future EMI waiver only (not full refund)", () => {
    const page = readPublicPage("lucky-plan");
    strict_1.default.ok(page.includes("future EMI") || page.includes("Future EMI"), "Lucky Plan page must mention 'future EMI'");
    strict_1.default.ok(page.includes("waiver") || page.includes("Waiver"), "Lucky Plan page must mention 'waiver'");
});
(0, node_test_1.default)("Lucky Plan page does not promise guaranteed winning", () => {
    const page = readPublicPage("lucky-plan");
    const lc = page.toLowerCase();
    // Phrases that would imply a promise — must NOT appear without negation
    strict_1.default.ok(!lc.includes("guarantees winning") && !lc.includes("guaranteed to win") && !lc.includes("we guarantee winning"), "Lucky Plan page must not promise guaranteed winning");
    // The page must contain a negated form somewhere (e.g. "does not guarantee" or "not guaranteed")
    strict_1.default.ok(lc.includes("does not guarantee") || lc.includes("not guaranteed") || lc.includes("no guarantee"), "Lucky Plan page must contain a disclaimer that winning is not guaranteed");
});
(0, node_test_1.default)("Lucky Plan page does not present the plan as gambling", () => {
    const page = readPublicPage("lucky-plan");
    const lc = page.toLowerCase();
    strict_1.default.ok(!lc.includes("gambling") || page.includes("not gambling") || page.includes("not a form of gambling"), "Lucky Plan page must not present the plan as gambling without clarification");
});
// ── Rent/Lease no Lucky ID ────────────────────────────────────────────────────
(0, node_test_1.default)("Rent page states no Lucky ID participation", () => {
    const rentPage = readPublicPage("rent");
    const rentContent = readSrc("lib/public-content.ts");
    const combined = rentPage + rentContent;
    // The combined source must somewhere say rent has no Lucky ID
    strict_1.default.ok(combined.includes("does not create Lucky ID") ||
        combined.includes("do not use Lucky IDs") ||
        combined.includes("not create Lucky ID participation"), "Rent page or public-content.ts must clarify rent does not use Lucky IDs");
    strict_1.default.ok(combined.toLowerCase().includes("lucky id"), "Rent context must mention Lucky ID (to clarify exclusion)");
});
(0, node_test_1.default)("Lease page states no Lucky ID participation", () => {
    const leasePage = readPublicPage("lease");
    const rentContent = readSrc("lib/public-content.ts");
    const combined = leasePage + rentContent;
    strict_1.default.ok(combined.includes("does not create Lucky ID") ||
        combined.includes("do not use Lucky IDs") ||
        combined.includes("not create Lucky ID participation"), "Lease page or public-content.ts must clarify lease does not use Lucky IDs");
});
// ── RentLeaseComparison shows deposit separation ──────────────────────────────
(0, node_test_1.default)("RentLeaseComparison shows deposit is separate from monthly demand", () => {
    const comp = readSrc("components/public/RentLeaseComparison.tsx");
    strict_1.default.ok(comp.includes("deposit") && comp.includes("monthly"), "RentLeaseComparison must show deposit and monthly demand");
    strict_1.default.ok(comp.includes("separate") || comp.includes("Deposit is separate"), "RentLeaseComparison must state deposit is separate from monthly demand");
});
// ── LuckyIdGrid disclaimer ────────────────────────────────────────────────────
(0, node_test_1.default)("LuckyIdGrid has no-guaranteed-winning disclaimer", () => {
    const grid = readSrc("components/public/LuckyIdGrid.tsx");
    strict_1.default.ok(grid.includes("not guarantee winning") || grid.includes("does not guarantee winning"), "LuckyIdGrid must include disclaimer that Lucky ID does not guarantee winning");
    strict_1.default.ok(grid.includes("explanatory") || grid.includes("Explanatory"), "LuckyIdGrid must be labeled as explanatory");
});
// ── FAQ content ───────────────────────────────────────────────────────────────
(0, node_test_1.default)("Full FAQ includes required customer questions", () => {
    const content = readSrc("lib/public-content.ts");
    const requiredQuestions = [
        "What is a Lucky ID",
        "Can one customer have multiple Lucky IDs",
        "What happens if I win",
        "Do I get",
        "rent or lease part of the Lucky Plan",
        "proof do I get after payment",
        "When does delivery happen",
        "miss an EMI payment",
        "contact the store",
    ];
    for (const q of requiredQuestions) {
        strict_1.default.ok(content.includes(q), `Missing FAQ question about: "${q}"`);
    }
});
(0, node_test_1.default)("FAQ includes explanation that Lucky Plan is not gambling", () => {
    const content = readSrc("lib/public-content.ts");
    strict_1.default.ok(content.includes("not a form of gambling") || content.includes("not gambling"), "FAQ must clarify Lucky Plan is not gambling");
});
// ── Rulebook content ──────────────────────────────────────────────────────────
(0, node_test_1.default)("Rulebook has required sections", () => {
    const content = readSrc("lib/public-content.ts");
    const requiredIds = [
        "lucky-plan-structure",
        "monthly-draw",
        "winner-waiver",
        "payment-discipline",
        "rent-lease-rules",
        "delivery-handover",
        "cancellation-default",
        "customer-responsibilities",
    ];
    for (const id of requiredIds) {
        strict_1.default.ok(content.includes(id), `Missing rulebook section: ${id}`);
    }
});
(0, node_test_1.default)("Rulebook states winner waiver applies to future EMI only", () => {
    const content = readSrc("lib/public-content.ts");
    strict_1.default.ok(content.includes("future EMI waiver only") || content.includes("future EMI — EMI that has already been paid"), "Rulebook must state waiver applies to future EMI only");
});
(0, node_test_1.default)("Rulebook does not contain gambling language without clarification", () => {
    const rulebookPage = readPublicPage("rulebook");
    const lc = rulebookPage.toLowerCase();
    strict_1.default.ok(!lc.includes("gambling") || lc.includes("not gambling"), "Rulebook page must not contain unqualified gambling language");
});
// ── Admin routes not exposed publicly ────────────────────────────────────────
(0, node_test_1.default)("public pages do not link to admin routes", () => {
    const publicPages = [
        "page.tsx", // homepage
        "lucky-plan/page.tsx",
        "rent/page.tsx",
        "lease/page.tsx",
        "faq/page.tsx",
        "rulebook/page.tsx",
        "customers/page.tsx",
        "partners/page.tsx",
    ];
    for (const page of publicPages) {
        const src = (0, node_fs_1.readFileSync)((0, node_path_1.join)(appPublic, page), "utf8");
        strict_1.default.ok(!src.includes('href="/admin') && !src.includes('href="/cashier'), `Public page ${page} must not link to admin or cashier routes`);
    }
});
// ── No fake stats ─────────────────────────────────────────────────────────────
(0, node_test_1.default)("public content does not contain fabricated customer count claims", () => {
    const content = readSrc("lib/public-content.ts");
    const fakePhrases = ["10,000 customers", "50,000 customers", "trusted by thousands"];
    for (const phrase of fakePhrases) {
        strict_1.default.ok(!content.includes(phrase), `public-content.ts must not contain fake stat: "${phrase}"`);
    }
    const homePage = readPublicPage(".");
    for (const phrase of fakePhrases) {
        strict_1.default.ok(!homePage.includes(phrase), `Homepage must not contain fake stat: "${phrase}"`);
    }
});
// ── Reduced-motion support ────────────────────────────────────────────────────
(0, node_test_1.default)("CSS includes prefers-reduced-motion rules for scroll-reveal animations", () => {
    const css = readSrc("app/globals.css");
    strict_1.default.ok(css.includes("prefers-reduced-motion: reduce"), "globals.css must include prefers-reduced-motion media query");
    strict_1.default.ok(css.includes("scroll-reveal-item"), "globals.css must include scroll-reveal-item CSS class");
});
(0, node_test_1.default)("PublicVisualShell CSS module respects prefers-reduced-motion", () => {
    const css = (0, node_fs_1.readFileSync)((0, node_path_1.join)(srcRoot, "components/public/PublicVisualShell.module.css"), "utf8");
    strict_1.default.ok(css.includes("prefers-reduced-motion: reduce"), "PublicVisualShell.module.css must include prefers-reduced-motion");
});
// ── Footer links ──────────────────────────────────────────────────────────────
(0, node_test_1.default)("footer includes links to new Phase 10A pages", () => {
    const footer = readSrc("components/ui/public-footer.tsx");
    strict_1.default.ok(footer.includes('ROUTES.public.faq'), "Footer must link to FAQ");
    strict_1.default.ok(footer.includes('ROUTES.public.rulebook'), "Footer must link to Rulebook");
    strict_1.default.ok(footer.includes('ROUTES.public.customers'), "Footer must link to Customer guide");
    strict_1.default.ok(footer.includes('ROUTES.public.partners'), "Footer must link to Partner program");
    strict_1.default.ok(footer.includes('ROUTES.public.legalDisclaimer'), "Footer must link to Disclaimer");
});
// ── Partners page does not promise self-approval ──────────────────────────────
(0, node_test_1.default)("Partners page does not promise self-approval of commissions", () => {
    const page = readPublicPage("partners");
    strict_1.default.ok(page.includes("cannot self-approve") || page.includes("Payout batches require business approval"), "Partners page must clarify partners cannot self-approve payouts");
});
// ── Customers page has document safety section ────────────────────────────────
(0, node_test_1.default)("Customers page includes document safety section", () => {
    const page = readPublicPage("customers");
    strict_1.default.ok(page.includes("documentsToKeep") || page.includes("Documents every customer should keep"), "Customers page must include document safety section");
    strict_1.default.ok(page.includes("receipt") || page.includes("Receipt"), "Customers page must mention receipts");
});
// ── Disclaimer page ───────────────────────────────────────────────────────────
(0, node_test_1.default)("Legal disclaimer page exists and covers key topics", () => {
    const page = readPublicPage("legal/disclaimer");
    strict_1.default.ok(page.includes("not guarantee"), "Disclaimer must state no guaranteed winning");
    strict_1.default.ok(page.includes("not gambling") || page.includes("not a form of gambling"), "Disclaimer must state not gambling");
    strict_1.default.ok(page.includes("government") || page.includes("approval"), "Disclaimer must address government approval status");
    strict_1.default.ok(page.includes("approved contract"), "Disclaimer must reference approved contract as authoritative");
});
// ── EmiJourneyTimeline has warning notes ─────────────────────────────────────
(0, node_test_1.default)("EmiJourneyTimeline includes waiver disclaimer note", () => {
    const component = readSrc("components/public/EmiJourneyTimeline.tsx");
    strict_1.default.ok(component.includes("Winning is not guaranteed") || component.includes("guarantee"), "EmiJourneyTimeline must include disclaimer about winning");
    strict_1.default.ok(component.includes("future EMI only") || component.includes("Waiver applies to future EMI"), "EmiJourneyTimeline must clarify waiver applies to future EMI only");
});
// ── TrustPillars does not expose admin routes ─────────────────────────────────
(0, node_test_1.default)("TrustPillars component does not link to admin routes", () => {
    const comp = readSrc("components/public/TrustPillars.tsx");
    strict_1.default.ok(!comp.includes('href="/admin') && !comp.includes('href="/cashier'), "TrustPillars must not link to admin or cashier routes");
});
