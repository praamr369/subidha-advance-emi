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
// Phase 2: canonical profile routes exist in routes.ts
(0, node_test_1.default)("profile canonical routes are defined in ROUTES", () => {
    const expectedKeys = [
        "profiles:",
        "profilesCustomers:",
        "profilesPartners:",
        "profilesVendors:",
        "profilesStaff:",
        "profilesBranches:",
        "profilesParties:",
    ];
    for (const key of expectedKeys) {
        strict_1.default.ok(routesSource.includes(key), `Missing route key: ${key}`);
    }
});
(0, node_test_1.default)("profile canonical route paths are correct", () => {
    strict_1.default.ok(routesSource.includes('"/admin/profiles"'), "Missing /admin/profiles");
    strict_1.default.ok(routesSource.includes('"/admin/profiles/customers"'), "Missing /admin/profiles/customers");
    strict_1.default.ok(routesSource.includes('"/admin/profiles/partners"'), "Missing /admin/profiles/partners");
    strict_1.default.ok(routesSource.includes('"/admin/profiles/vendors"'), "Missing /admin/profiles/vendors");
    strict_1.default.ok(routesSource.includes('"/admin/profiles/staff"'), "Missing /admin/profiles/staff");
    strict_1.default.ok(routesSource.includes('"/admin/profiles/branches"'), "Missing /admin/profiles/branches");
    strict_1.default.ok(routesSource.includes('"/admin/profiles/parties"'), "Missing /admin/profiles/parties");
});
// Navigation registry contains Profiles & Parties group with canonical routes
(0, node_test_1.default)("admin route registry has Profiles & Parties group with canonical routes", () => {
    strict_1.default.ok(registrySource.includes('"Profiles & Parties"'), "Missing Profiles & Parties group");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.profiles"), "Missing profiles hub in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.profilesCustomers"), "Missing profilesCustomers in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.profilesPartners"), "Missing profilesPartners in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.profilesVendors"), "Missing profilesVendors in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.profilesStaff"), "Missing profilesStaff in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.profilesBranches"), "Missing profilesBranches in registry");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.profilesParties"), "Missing profilesParties in registry");
});
// Old legacy routes remain in the registry (backward compatibility)
(0, node_test_1.default)("legacy profile routes still exist in registry for backward compatibility", () => {
    strict_1.default.ok(registrySource.includes("ROUTES.admin.partnerPaymentRequests"), "Missing partnerPaymentRequests child route");
    strict_1.default.ok(registrySource.includes("ROUTES.admin.partnersCollectionRequests"), "Missing partnersCollectionRequests child route");
});
// Taxonomy has profiles_parties module with correct canonical root
(0, node_test_1.default)("module taxonomy has profiles_parties module with correct canonical root", () => {
    strict_1.default.ok(taxonomySource.includes('"profiles_parties"'), "Missing profiles_parties module key in taxonomy");
    strict_1.default.ok(taxonomySource.includes('"/admin/profiles"'), "Missing /admin/profiles canonical root in taxonomy");
    strict_1.default.ok(taxonomySource.includes('"/admin/profiles/customers"'), "Missing /admin/profiles/customers in taxonomy primaryRoutes");
    strict_1.default.ok(taxonomySource.includes('"profile"'), "Missing profile effect type in taxonomy");
});
// Safety: profile pages must not appear in financial workflow groups
(0, node_test_1.default)("profile routes do not appear under financial module groups in registry", () => {
    const lines = registrySource.split("\n");
    const financialGroups = ["Finance Operations", "Accounting & Reconciliation", "Collections & Cashier"];
    for (const group of financialGroups) {
        const groupBlockStart = lines.findIndex((l) => l.includes(`"${group}"`));
        if (groupBlockStart === -1)
            continue;
        const groupBlock = lines.slice(groupBlockStart, groupBlockStart + 50).join("\n");
        strict_1.default.ok(!groupBlock.includes("profilesCustomers") &&
            !groupBlock.includes("profilesPartners") &&
            !groupBlock.includes("profilesVendors"), `Profile routes must not appear inside ${group} navigation block`);
    }
});
