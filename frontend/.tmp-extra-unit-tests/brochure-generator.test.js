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
const here = (0, node_path_1.dirname)((0, node_url_1.fileURLToPath)(import.meta.url));
const serviceSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(here, "../../src/services/brochures.ts"), "utf8");
const pageSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(here, "../../src/app/(dashboard)/admin/brochures/page.tsx"), "utf8");
(0, node_test_1.default)("brochure service uses implemented admin endpoints", () => {
    for (const endpoint of [
        "/admin/brochures/products/",
        "/admin/brochures/preview/",
        "/admin/brochures/generate/",
        "/admin/brochures/product-settings/",
        "/admin/brochures/product-settings/bulk-update/",
        "/admin/brochures/",
        "/admin/brochures/enquiries/",
        "/public/brochures/",
    ]) {
        strict_1.default.ok(serviceSource.includes(endpoint), `Missing brochure endpoint ${endpoint}`);
    }
});
(0, node_test_1.default)("brochure enquiry services and UI routes are wired", () => {
    for (const serviceName of [
        "createPublicBrochureEnquiry",
        "listPublicBrochureProducts",
        "listBrochureEnquiries",
        "getBrochureEnquiry",
        "updateBrochureEnquiry",
        "assignBrochureEnquiry",
        "markBrochureEnquiryContacted",
        "closeBrochureEnquiry",
    ]) {
        strict_1.default.ok(serviceSource.includes(serviceName), `Missing service ${serviceName}`);
    }
    const publicPage = (0, node_fs_1.readFileSync)((0, node_path_1.join)(here, "../../src/app/(public)/brochures/[token]/page.tsx"), "utf8");
    const adminPage = (0, node_fs_1.readFileSync)((0, node_path_1.join)(here, "../../src/app/(dashboard)/admin/brochures/enquiries/page.tsx"), "utf8");
    strict_1.default.ok(publicPage.includes("Submit enquiry"));
    strict_1.default.ok(publicPage.includes("does not reserve stock"));
    strict_1.default.ok(adminPage.includes("Brochure Enquiries"));
    strict_1.default.ok(adminPage.includes("Mark contacted"));
    strict_1.default.ok(adminPage.includes("Possible duplicate"));
    strict_1.default.ok(adminPage.includes("CRM status"));
    strict_1.default.ok(adminPage.includes("Follow-up date/time"));
    strict_1.default.ok(adminPage.includes("Enquiry history"));
});
(0, node_test_1.default)("brochure page exposes operational share and custom-selection states", () => {
    strict_1.default.ok(pageSource.includes('"CUSTOM"'));
    strict_1.default.ok(pageSource.includes("Select at least one product"));
    strict_1.default.ok(pageSource.includes("Copy public link"));
    strict_1.default.ok(pageSource.includes("Copy WhatsApp message"));
    strict_1.default.ok(pageSource.includes("does not reserve stock"));
});
(0, node_test_1.default)("brochure settings manager has typed CRUD, bulk, and operational controls", () => {
    const settingsPageSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(here, "../../src/app/(dashboard)/admin/brochures/settings/page.tsx"), "utf8");
    for (const serviceName of [
        "listBrochureProductSettings",
        "getBrochureProductSettings",
        "updateBrochureProductSettings",
        "bulkUpdateBrochureProductSettings",
    ]) {
        strict_1.default.ok(serviceSource.includes(serviceName), `Missing service ${serviceName}`);
    }
    strict_1.default.ok(settingsPageSource.includes("Brochure Product Settings"));
    strict_1.default.ok(settingsPageSource.includes("Missing settings"));
    strict_1.default.ok(settingsPageSource.includes("Apply to selected"));
    strict_1.default.ok(settingsPageSource.includes("Back to Brochure Generator"));
});
