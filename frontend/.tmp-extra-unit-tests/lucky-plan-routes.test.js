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
const appRoot = (0, node_path_1.join)(thisFileDir, "../../src/app/(dashboard)/admin/lucky-plan");
// ── Route constants ───────────────────────────────────────────────────────────
(0, node_test_1.default)("canonical Lucky Plan route constants are defined in ROUTES", () => {
    strict_1.default.ok(routesSource.includes("luckyPlanControl:"), "Missing luckyPlanControl route key");
    strict_1.default.ok(routesSource.includes("luckyPlanBatches:"), "Missing luckyPlanBatches route key");
    strict_1.default.ok(routesSource.includes("luckyPlanLuckyIds:"), "Missing luckyPlanLuckyIds route key");
    strict_1.default.ok(routesSource.includes("luckyPlanDraws:"), "Missing luckyPlanDraws route key");
    strict_1.default.ok(routesSource.includes("luckyPlanWinners:"), "Missing luckyPlanWinners route key");
});
(0, node_test_1.default)("canonical Lucky Plan route paths are correct", () => {
    strict_1.default.ok(routesSource.includes('"/admin/lucky-plan"'), "Missing /admin/lucky-plan path");
    strict_1.default.ok(routesSource.includes('"/admin/lucky-plan/batches"'), "Missing /admin/lucky-plan/batches path");
    strict_1.default.ok(routesSource.includes('"/admin/lucky-plan/lucky-ids"'), "Missing /admin/lucky-plan/lucky-ids path");
    strict_1.default.ok(routesSource.includes('"/admin/lucky-plan/draws"'), "Missing /admin/lucky-plan/draws path");
    strict_1.default.ok(routesSource.includes('"/admin/lucky-plan/winners"'), "Missing /admin/lucky-plan/winners path");
});
// ── Legacy routes still defined ───────────────────────────────────────────────
(0, node_test_1.default)("legacy Lucky Plan route constants still exist in ROUTES (backward compat)", () => {
    strict_1.default.ok(routesSource.includes("batches:"), "Missing legacy batches route key");
    strict_1.default.ok(routesSource.includes("luckyIds:"), "Missing legacy luckyIds route key");
    strict_1.default.ok(routesSource.includes("luckyDraws:"), "Missing legacy luckyDraws route key");
    strict_1.default.ok(routesSource.includes('"/admin/batches"'), "Missing legacy /admin/batches path");
    strict_1.default.ok(routesSource.includes('"/admin/lucky-ids"'), "Missing legacy /admin/lucky-ids path");
    strict_1.default.ok(routesSource.includes('"/admin/lucky-draws"'), "Missing legacy /admin/lucky-draws path");
});
// ── Admin route registry ──────────────────────────────────────────────────────
(0, node_test_1.default)("admin route registry Lucky Plan Control group links to canonical routes", () => {
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanControl"), "Missing luckyPlanControl in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanBatches"), "Missing luckyPlanBatches in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanLuckyIds"), "Missing luckyPlanLuckyIds in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanDraws"), "Missing luckyPlanDraws in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.luckyPlanWinners"), "Missing luckyPlanWinners in registry");
});
(0, node_test_1.default)("admin route registry Lucky Plan Control is correctly grouped", () => {
    const lines = registrySource.split("\n");
    const luckyPlanStart = lines.findIndex((l) => l.includes('"Lucky Plan Control"'));
    strict_1.default.ok(luckyPlanStart !== -1, "Lucky Plan Control group not found");
    // Find the next group boundary (// ── N. comment)
    let luckyPlanEnd = lines.length;
    for (let i = luckyPlanStart + 1; i < lines.length; i++) {
        if (/\/\/ ── \d+\./.test(lines[i])) {
            luckyPlanEnd = i;
            break;
        }
    }
    const block = lines.slice(luckyPlanStart, luckyPlanEnd).join("\n");
    strict_1.default.ok(block.includes("luckyPlanControl"), "luckyPlanControl must appear in Lucky Plan Control block");
    strict_1.default.ok(block.includes("luckyPlanBatches"), "luckyPlanBatches must appear in Lucky Plan Control block");
    strict_1.default.ok(block.includes("luckyPlanDraws"), "luckyPlanDraws must appear in Lucky Plan Control block");
});
// ── Rent/lease separation ─────────────────────────────────────────────────────
(0, node_test_1.default)("rent/lease routes are not inside Lucky Plan Control block in registry", () => {
    const lines = registrySource.split("\n");
    const luckyPlanStart = lines.findIndex((l) => l.includes('"Lucky Plan Control"'));
    strict_1.default.ok(luckyPlanStart !== -1, "Lucky Plan Control group not found");
    let luckyPlanEnd = lines.length;
    for (let i = luckyPlanStart + 1; i < lines.length; i++) {
        if (/\/\/ ── \d+\./.test(lines[i])) {
            luckyPlanEnd = i;
            break;
        }
    }
    const block = lines.slice(luckyPlanStart, luckyPlanEnd).join("\n");
    strict_1.default.ok(!block.includes("rentLease") && !block.includes("rent-lease"), "Rent/lease must not appear inside Lucky Plan Control registry block");
});
(0, node_test_1.default)("rent/lease route constants still exist in ROUTES", () => {
    strict_1.default.ok(routesSource.includes("rentLease:"), "Missing rentLease route key");
    strict_1.default.ok(routesSource.includes('"/admin/rent-lease"'), "Missing /admin/rent-lease path");
});
// ── Page files exist ──────────────────────────────────────────────────────────
(0, node_test_1.default)("lucky-plan hub page file exists", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appRoot, "page.tsx")), "Missing /admin/lucky-plan/page.tsx");
});
(0, node_test_1.default)("lucky-plan redirect alias page files exist", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appRoot, "batches/page.tsx")), "Missing /admin/lucky-plan/batches/page.tsx");
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appRoot, "lucky-ids/page.tsx")), "Missing /admin/lucky-plan/lucky-ids/page.tsx");
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appRoot, "draws/page.tsx")), "Missing /admin/lucky-plan/draws/page.tsx");
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(appRoot, "winners/page.tsx")), "Missing /admin/lucky-plan/winners/page.tsx");
});
(0, node_test_1.default)("lucky-plan redirect pages redirect to legacy routes", () => {
    const batchesPage = (0, node_fs_1.readFileSync)((0, node_path_1.join)(appRoot, "batches/page.tsx"), "utf8");
    const luckyIdsPage = (0, node_fs_1.readFileSync)((0, node_path_1.join)(appRoot, "lucky-ids/page.tsx"), "utf8");
    const drawsPage = (0, node_fs_1.readFileSync)((0, node_path_1.join)(appRoot, "draws/page.tsx"), "utf8");
    strict_1.default.ok(batchesPage.includes('redirect("/admin/batches")'), "batches page must redirect to /admin/batches");
    strict_1.default.ok(luckyIdsPage.includes('redirect("/admin/lucky-ids")'), "lucky-ids page must redirect to /admin/lucky-ids");
    strict_1.default.ok(drawsPage.includes('redirect("/admin/lucky-draws")'), "draws page must redirect to /admin/lucky-draws");
});
(0, node_test_1.default)("lucky-plan winners page uses the service-backed winners register without fake data", () => {
    const winnersPage = (0, node_fs_1.readFileSync)((0, node_path_1.join)(appRoot, "winners/page.tsx"), "utf8");
    const drawsService = (0, node_fs_1.readFileSync)((0, node_path_1.join)(thisFileDir, "../../src/services/draws/index.ts"), "utf8");
    strict_1.default.ok(winnersPage.includes("listLuckyDrawWinners"), "winners page must use the service-backed winners register");
    strict_1.default.ok(drawsService.includes("/admin/lucky-draws/winners/"), "winners service must call the backend winners action");
    strict_1.default.ok(!winnersPage.toLowerCase().includes("mock") && !winnersPage.includes("fake winner"), "winners page must not render mocked or fake winner data");
});
