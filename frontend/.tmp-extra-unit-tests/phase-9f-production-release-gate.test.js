"use strict";
/**
 * Phase 9F — Production Release Gate documentation guard.
 *
 * File-content assertions only, compatible with:
 * node --test tests/unit/phase-9f-production-release-gate.test.ts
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
const gatePath = (0, node_path_1.join)(thisFileDir, "../../../docs/release/phase-9f-production-release-gate.md");
(0, node_test_1.default)("Phase 9F: production release gate document exists", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)(gatePath), "Phase 9F production release gate must exist");
});
(0, node_test_1.default)("Phase 9F: release gate contains every critical invariant label", () => {
    const source = (0, node_fs_1.readFileSync)(gatePath, "utf8");
    const requiredLabels = [
        "Product base price = total contract price",
        "Default EMI = total contract price / tenure months",
        "Customer can have multiple subscriptions",
        "Customer can hold multiple Lucky IDs",
        "One Lucky ID per batch slot",
        "Lucky draw winner receives future EMI waiver only",
        "Rent/Lease has no Lucky ID",
        "Rent/Lease security deposit is refundable liability",
        "Rent/Lease monthly demand remains separate from deposit",
        "Payment, receipt, waiver, delivery, commission, payout, accounting bridge, reconciliation, and audit records remain controlled and auditable",
    ];
    for (const label of requiredLabels) {
        strict_1.default.ok(source.includes(label), `Missing critical invariant: ${label}`);
    }
});
(0, node_test_1.default)("Phase 9F: release gate locks the no-flip route policy", () => {
    const source = (0, node_fs_1.readFileSync)(gatePath, "utf8");
    strict_1.default.ok(source.includes("no-flip admin route policy"));
    strict_1.default.ok(source.includes("Any route flip"));
    strict_1.default.ok(source.includes("canonical routes still redirect to legacy content owners"));
});
(0, node_test_1.default)("Phase 9F: release gate states readiness display is read-only and backend-authoritative", () => {
    const source = (0, node_fs_1.readFileSync)(gatePath, "utf8");
    strict_1.default.ok(source.includes("Readiness display is read-only; backend remains authoritative"));
    strict_1.default.ok(source.includes("must not create or mutate payment, receipt, journal"));
});
(0, node_test_1.default)("Phase 9F: release gate contains a release blocker section", () => {
    const source = (0, node_fs_1.readFileSync)(gatePath, "utf8");
    strict_1.default.ok(source.includes("## 7. Release blockers"));
    strict_1.default.ok(source.includes("Any migration detected unexpectedly"));
    strict_1.default.ok(source.includes("Any frontend build failure"));
});
