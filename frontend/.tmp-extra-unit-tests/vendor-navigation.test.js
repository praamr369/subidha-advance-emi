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
// Phase 1: canonical group is "Purchases & Vendors" (was "Vendors & Procurement" in pre-Phase-1 draft)
(0, node_test_1.default)("admin sidebar includes Purchases & Vendors group with procurement content", () => {
    strict_1.default.ok(registrySource.includes('"Purchases & Vendors"'), 'Missing canonical "Purchases & Vendors" group in registry');
    strict_1.default.ok(registrySource.includes("Vendor Sourcing"), "Missing Vendor Sourcing item");
    strict_1.default.ok(registrySource.includes("Vendor Ledger"), "Missing Vendor Ledger item");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.vendorsProducts"), "Missing vendorsProducts route in registry");
    strict_1.default.ok(registrySource.includes("Online Enquiries"), "Missing Online Enquiries item");
});
(0, node_test_1.default)("vendor role navigation exists", () => {
    strict_1.default.ok(navigationSource.includes("VENDOR: ["));
    strict_1.default.ok(navigationSource.includes('href: "/vendor/quotes"') || navigationSource.includes("VENDOR_ROUTES"));
    strict_1.default.ok(navigationSource.includes('href: "/vendor/ledger"') || navigationSource.includes("VENDOR_ROUTES"));
    strict_1.default.ok(navigationSource.includes('href: "/vendor/notifications"') || navigationSource.includes("VENDOR_ROUTES"));
});
