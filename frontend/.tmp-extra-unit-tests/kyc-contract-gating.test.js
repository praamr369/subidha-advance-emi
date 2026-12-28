"use strict";
/**
 * KYC contract gating — frontend static-assertion tests.
 *
 * Asserts that:
 * 1. KycReadinessPanel is present in the subscription create page
 * 2. The activate button is gated on `canActivate` (which requires KYC readiness)
 * 3. Save as Draft is always allowed (gated on `canSaveAsDraft`, not KYC)
 * 4. Direct sale is shown as KYC optional, not blocked
 * 5. Missing documents do not show a fake verified state
 * 6. The KYC readiness service types are correctly exported
 * 7. The `save_as_draft` flag is threaded through rent/lease API calls
 *
 * All assertions run under raw node --test (no bundler needed).
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const rootDir = process.cwd();
const createPageSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(rootDir, "src/domains/subscriptions/pages/SubscriptionCreatePage.tsx"), "utf8");
const panelSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(rootDir, "src/domains/subscriptions/components/KycReadinessPanel.tsx"), "utf8");
const kycServiceSource = (0, node_fs_1.readFileSync)((0, node_path_1.join)(rootDir, "src/services/kyc-readiness.ts"), "utf8");
// ---------------------------------------------------------------------------
// 1. Component presence
// ---------------------------------------------------------------------------
(0, node_test_1.default)("KycReadinessPanel component file exists", () => {
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(rootDir, "src/domains/subscriptions/components/KycReadinessPanel.tsx")), "KycReadinessPanel.tsx must exist in the subscriptions components directory");
});
(0, node_test_1.default)("SubscriptionCreatePage imports KycReadinessPanel", () => {
    strict_1.default.ok(createPageSource.includes("KycReadinessPanel"), "SubscriptionCreatePage must import and render KycReadinessPanel");
});
(0, node_test_1.default)("SubscriptionCreatePage renders KycReadinessPanel for rent/lease/emi", () => {
    strict_1.default.ok(createPageSource.includes("<KycReadinessPanel"), "SubscriptionCreatePage JSX must include <KycReadinessPanel");
    strict_1.default.ok(createPageSource.includes("isRentPlan || isLeasePlan || isEmiPlan"), "KYC readiness panel must be shown for RENT, LEASE, and EMI plan types");
});
// ---------------------------------------------------------------------------
// 2. Activate button gating
// ---------------------------------------------------------------------------
(0, node_test_1.default)("activate-contract button is gated on canActivate, not canSubmit", () => {
    strict_1.default.ok(createPageSource.includes("data-testid=\"activate-contract-button\""), "Activate Contract button must have data-testid for identification");
    // The activate button must use canActivate (which incorporates KYC readiness)
    strict_1.default.ok(createPageSource.includes("!canActivate || submitting"), "Activate Contract button disabled condition must reference canActivate");
});
(0, node_test_1.default)("canActivate gates rent/lease on KYC readiness from the backend", () => {
    strict_1.default.ok(createPageSource.includes("kycReadiness && !kycReadiness.can_activate"), "canActivate must be false when readiness is loaded and can_activate is false");
});
(0, node_test_1.default)("canActivate passes through for EMI (gate is at activation step, not creation)", () => {
    strict_1.default.ok(createPageSource.includes("if (isEmiPlan) return canSubmit"), "EMI plan type must not be gated on KYC readiness at subscription creation");
});
// ---------------------------------------------------------------------------
// 3. Save as Draft is always allowed
// ---------------------------------------------------------------------------
(0, node_test_1.default)("Save as Draft button exists and is not KYC-gated", () => {
    strict_1.default.ok(createPageSource.includes("data-testid=\"save-draft-button\""), "Save as Draft button must have data-testid for identification");
    strict_1.default.ok(createPageSource.includes("!canSaveAsDraft || submitting"), "Save as Draft disabled condition must reference canSaveAsDraft (no KYC check)");
    // canSaveAsDraft must NOT reference kycReadiness
    const canSaveDraftSection = createPageSource.slice(createPageSource.indexOf("const canSaveAsDraft"), createPageSource.indexOf("const canSaveAsDraft") + 500);
    strict_1.default.ok(!canSaveDraftSection.includes("kycReadiness"), "canSaveAsDraft must not reference kycReadiness — draft saves bypass the KYC gate");
});
(0, node_test_1.default)("Save as Draft passes save_as_draft: true to the API", () => {
    strict_1.default.ok(createPageSource.includes("saveAsDraft: true"), "handleSubmit must be called with saveAsDraft: true from the Save as Draft button");
    strict_1.default.ok(createPageSource.includes("save_as_draft: asDraft"), "rent/lease API body must include save_as_draft field");
});
// ---------------------------------------------------------------------------
// 4. Direct sale is KYC optional
// ---------------------------------------------------------------------------
(0, node_test_1.default)("KycReadinessPanel shows direct sale as KYC optional", () => {
    strict_1.default.ok(panelSource.includes("is_direct_sale"), "KycReadinessPanel must check is_direct_sale flag from the readiness response");
    strict_1.default.ok(panelSource.includes("KYC optional for direct sale"), "KycReadinessPanel must label direct sale as KYC optional, not blocked");
});
// ---------------------------------------------------------------------------
// 5. Missing docs do not show fake verified state
// ---------------------------------------------------------------------------
(0, node_test_1.default)("KycReadinessPanel shows MISSING for absent documents, not VERIFIED", () => {
    // The panel must not render a present/verified label when doc.present is false
    strict_1.default.ok(panelSource.includes("doc.present ? (doc.status || \"PRESENT\") : \"MISSING\""), "Panel must show MISSING when a document is absent, never a verified-looking label");
});
(0, node_test_1.default)("KycReadinessPanel shows separate status for PENDING documents", () => {
    strict_1.default.ok(panelSource.includes("\"PENDING\""), "Panel must distinguish PENDING uploads from verified documents");
});
// ---------------------------------------------------------------------------
// 6. KYC readiness service types are exported
// ---------------------------------------------------------------------------
(0, node_test_1.default)("kyc-readiness service exports ContractKycReadiness type", () => {
    strict_1.default.ok(kycServiceSource.includes("export type ContractKycReadiness"), "kyc-readiness.ts must export ContractKycReadiness type");
});
(0, node_test_1.default)("kyc-readiness service exports fetchContractKycReadiness function", () => {
    strict_1.default.ok(kycServiceSource.includes("export async function fetchContractKycReadiness"), "kyc-readiness.ts must export the fetchContractKycReadiness async function");
});
(0, node_test_1.default)("kyc-readiness service includes all required readiness fields", () => {
    strict_1.default.ok(kycServiceSource.includes("can_activate"), "readiness type must include can_activate");
    strict_1.default.ok(kycServiceSource.includes("can_generate_final_contract"), "readiness type must include can_generate_final_contract");
    strict_1.default.ok(kycServiceSource.includes("can_deliver"), "readiness type must include can_deliver");
    strict_1.default.ok(kycServiceSource.includes("missing_documents"), "readiness type must include missing_documents");
    strict_1.default.ok(kycServiceSource.includes("blocker_codes"), "readiness type must include blocker_codes");
    strict_1.default.ok(kycServiceSource.includes("blocker_messages"), "readiness type must include blocker_messages");
    strict_1.default.ok(kycServiceSource.includes("exception_approved"), "readiness type must include exception_approved");
});
// ---------------------------------------------------------------------------
// 7. API integration correctness
// ---------------------------------------------------------------------------
(0, node_test_1.default)("kyc-readiness service calls the correct backend endpoint", () => {
    strict_1.default.ok(kycServiceSource.includes("/admin/customers/"), "fetchContractKycReadiness must call /admin/customers/<id>/contract-readiness/");
    strict_1.default.ok(kycServiceSource.includes("contract-readiness"), "fetchContractKycReadiness must target the contract-readiness endpoint");
    strict_1.default.ok(kycServiceSource.includes("plan_type"), "fetchContractKycReadiness must pass plan_type as a query parameter");
});
(0, node_test_1.default)("KycReadinessPanel uses onReadinessChange callback to lift state", () => {
    strict_1.default.ok(panelSource.includes("onReadinessChange"), "KycReadinessPanel must accept and call onReadinessChange to lift readiness state");
    strict_1.default.ok(createPageSource.includes("onReadinessChange={setKycReadiness}"), "SubscriptionCreatePage must wire onReadinessChange to setKycReadiness state setter");
});
