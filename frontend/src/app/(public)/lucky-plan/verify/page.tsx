"use client";

import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { ShieldCheck, ShieldAlert, Search, Hash, ReceiptText } from "lucide-react";

import PublicPageShell from "@/components/public/PublicPageShell";
import { apiFetch } from "@/lib/api";
import {
  getPublicLuckyDrawVerification,
  getPublicLuckyDrawSummary,
  type PublicLuckyDrawVerification,
  type PublicLuckyDrawSummary,
} from "@/services/public";

type SeedVerifyResult = {
  valid: boolean;
  computed_hash: string;
  expected_hash: string;
  batch_code?: string;
  committed_at?: string | null;
  algorithm?: string;
  verifies?: string;
};

type ReceiptVerifyResult = {
  verified: boolean;
  doc_type?: string;
  reference_no?: string;
  masked_customer?: string;
  amount?: string;
  received_amount?: string;
  date?: string | null;
  status?: string;
  business_name?: string;
  detail?: string;
};

function Row({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-1 border-b border-border/60 py-3 sm:flex-row sm:items-start sm:justify-between">
      <span className="text-sm font-medium text-muted-foreground">{label}</span>
      <span
        className={`text-sm text-foreground sm:max-w-[60%] sm:text-right ${
          mono ? "break-all font-mono text-xs" : ""
        }`}
      >
        {value ?? "—"}
      </span>
    </div>
  );
}

function VerifyPageContent() {
  const searchParams = useSearchParams();
  const initialEvent = searchParams.get("event") ?? "";
  const initialHash = searchParams.get("hash") ?? "";
  const initialReceipt = searchParams.get("receipt") ?? "";

  const [mode, setMode] = useState<"event" | "hash" | "receipt">(
    initialReceipt ? "receipt" : initialHash && !initialEvent ? "hash" : "event"
  );

  // Event ID lookup state
  const [drawId, setDrawId] = useState(initialEvent);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verification, setVerification] =
    useState<PublicLuckyDrawVerification | null>(null);
  const [summary, setSummary] = useState<PublicLuckyDrawSummary | null>(null);
  const [searched, setSearched] = useState(false);

  // Hash & seed verification state
  const [commitHashInput, setCommitHashInput] = useState(initialHash);
  const [revealSeedInput, setRevealSeedInput] = useState("");
  const [hashLoading, setHashLoading] = useState(false);
  const [hashError, setHashError] = useState<string | null>(null);
  const [seedResult, setSeedResult] = useState<SeedVerifyResult | null>(null);

  // Public receipt QR verification state (privacy-safe: masked customer name only)
  const [receiptInput, setReceiptInput] = useState(initialReceipt);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [receiptResult, setReceiptResult] = useState<ReceiptVerifyResult | null>(null);

  async function runReceiptLookup(rawNo: string) {
    const clean = rawNo.trim();
    if (!clean) {
      setReceiptError("Enter a receipt or invoice number from your bill/QR.");
      return;
    }
    setReceiptLoading(true);
    setReceiptError(null);
    setReceiptResult(null);
    try {
      const res = await apiFetch<ReceiptVerifyResult>(
        `/api/v1/public/verify-receipt/?no=${encodeURIComponent(clean)}`
      );
      setReceiptResult(res);
    } catch (err) {
      setReceiptError(
        err instanceof Error
          ? err.message
          : "No official Subidha Furniture payment or invoice matched this number."
      );
    } finally {
      setReceiptLoading(false);
    }
  }

  useEffect(() => {
    if (initialReceipt && !receiptResult) {
      void runReceiptLookup(initialReceipt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialReceipt]);

  useEffect(() => {
    if (initialEvent && !searched && !verification) {
      void runEventLookup(initialEvent);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEvent]);

  async function runEventLookup(rawId: string) {
    const id = rawId.trim();
    if (!id) {
      setError("Enter a Benefit Event ID to verify.");
      return;
    }
    setLoading(true);
    setError(null);
    setVerification(null);
    setSummary(null);
    try {
      const [verRes, sumRes] = await Promise.all([
        getPublicLuckyDrawVerification(id),
        getPublicLuckyDrawSummary(id).catch(() => ({ draw: null })),
      ]);
      setVerification(verRes.verification);
      setSummary(sumRes.draw);
      setSearched(true);
      if (!verRes.verification) {
        setError("No public verification record found for that Benefit Event ID.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to verify this selection right now."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await runEventLookup(drawId);
  }

  async function handleHashVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanHash = commitHashInput.trim().toLowerCase();
    const cleanSeed = revealSeedInput.trim();
    if (!cleanHash || !cleanSeed) {
      setHashError("Paste both the Commit Hash (from WhatsApp group) and the Revealed Seed.");
      return;
    }
    setHashLoading(true);
    setHashError(null);
    setSeedResult(null);
    try {
      const res = await apiFetch<SeedVerifyResult>("/api/v1/public/lucky-plan/verify-seed/", {
        method: "POST",
        body: JSON.stringify({
          commit_hash: cleanHash,
          reveal_seed: cleanSeed,
        }),
      });
      setSeedResult(res);
    } catch (err) {
      setHashError(
        err instanceof Error ? err.message : "Unable to verify hash and seed right now."
      );
    } finally {
      setHashLoading(false);
    }
  }

  const matches = verification?.hash_matches === true;

  return (
    <PublicPageShell
      title="Verify a Promotional Benefit Event"
      subtitle="Independently confirm any revealed SFEMI benefit selection was provably fair. We publish a commitment hash before each selection and the random seed after so anyone can verify it matches."
      breadcrumbs={[
        { label: "Home", href: "/" },
        { label: "SFEMI", href: "/lucky-plan" },
        { label: "Verify" },
      ]}
    >
      <div className="mx-auto w-full max-w-2xl space-y-6">
        {/* Mode Switcher */}
        <div className="grid grid-cols-1 gap-2 rounded-2xl border border-border bg-card p-1.5 shadow-sm sm:grid-cols-3">
          <button
            type="button"
            onClick={() => setMode("event")}
            className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition ${
              mode === "event"
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Search className="h-4 w-4" />
            By Event ID
          </button>
          <button
            type="button"
            onClick={() => setMode("hash")}
            className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition ${
              mode === "hash"
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Hash className="h-4 w-4" />
            By Hash &amp; Seed
          </button>
          <button
            type="button"
            onClick={() => setMode("receipt")}
            className={`inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition ${
              mode === "receipt"
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <ReceiptText className="h-4 w-4" />
            Receipt Verify (QR)
          </button>
        </div>

        {mode === "event" ? (
          <>
            <form
              onSubmit={handleSubmit}
              className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5 shadow-sm sm:flex-row sm:items-end"
            >
              <div className="flex-1 space-y-1">
                <label htmlFor="draw-id" className="text-sm font-medium text-foreground">
                  Benefit Event ID
                </label>
                <input
                  id="draw-id"
                  type="number"
                  inputMode="numeric"
                  value={drawId}
                  onChange={(e) => setDrawId(e.target.value)}
                  placeholder="e.g. 42"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Search className="h-4 w-4" />
                {loading ? "Verifying…" : "Verify"}
              </button>
            </form>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
                {error}
              </div>
            )}

            {verification && (
              <div className="space-y-6">
                <div
                  className={`flex items-center gap-3 rounded-2xl border p-5 ${
                    matches
                      ? "border-emerald-200 bg-emerald-50 dark:border-emerald-900/50 dark:bg-emerald-950/30"
                      : "border-amber-200 bg-amber-50 dark:border-amber-900/50 dark:bg-amber-950/30"
                  }`}
                >
                  {matches ? (
                    <ShieldCheck className="h-8 w-8 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <ShieldAlert className="h-8 w-8 shrink-0 text-amber-600 dark:text-amber-400" />
                  )}
                  <div>
                    <p
                      className={`text-lg font-semibold ${
                        matches
                          ? "text-emerald-800 dark:text-emerald-200"
                          : "text-amber-800 dark:text-amber-200"
                      }`}
                    >
                      {matches
                        ? "Verified — commitment hash matches the revealed seed"
                        : verification.verification_message ||
                          "This benefit selection has not been revealed or could not be verified yet."}
                    </p>
                    {verification.public_explanation && (
                      <p className="text-sm text-muted-foreground">
                        {verification.public_explanation}
                      </p>
                    )}
                  </div>
                </div>

                <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    Selection details
                  </h2>
                  <Row label="Batch" value={verification.batch_code} />
                  <Row label="Selection month" value={verification.draw_month} />
                  <Row
                    label="Eligible entries (snapshot)"
                    value={verification.eligible_snapshot_count}
                  />
                  <Row
                    label="Commitment published"
                    value={verification.commitment_published_at}
                  />
                  <Row label="Revealed at" value={verification.reveal_timestamp} />
                </section>

                <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    Cryptographic proof
                  </h2>
                  <Row
                    label="Published commitment hash"
                    value={verification.public_commit_hash}
                    mono
                  />
                  <Row label="Revealed seed" value={verification.revealed_seed} mono />
                  <Row
                    label="Recalculated hash (SHA-256 of seed)"
                    value={verification.recalculated_hash}
                    mono
                  />
                  <Row
                    label="Hashes match"
                    value={
                      verification.hash_matches === null ||
                      verification.hash_matches === undefined
                        ? "Not revealed yet"
                        : verification.hash_matches
                        ? "Yes ✓"
                        : "No ✗"
                    }
                  />
                </section>

                {summary && (
                  <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                    <h2 className="mb-2 text-base font-semibold text-foreground">
                      Recipient (privacy-safe)
                    </h2>
                    <Row label="Recipient" value={summary.winner_name_masked} />
                    <Row
                      label="Selected SFEMI ID"
                      value={
                        summary.winner_lucky_number != null
                          ? `#${String(summary.winner_lucky_number).padStart(2, "0")}`
                          : "—"
                      }
                    />
                    <Row label="EMIs waived" value={summary.waived_emi_count} />
                  </section>
                )}
              </div>
            )}

            {!verification && !error && searched && !loading && (
              <p className="text-center text-sm text-muted-foreground">
                No verification record found.
              </p>
            )}
          </>
        ) : mode === "hash" ? (
          <div className="space-y-5">
            <form
              onSubmit={handleHashVerify}
              className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm"
            >
              <div className="space-y-1">
                <label htmlFor="commit-hash" className="text-sm font-medium text-foreground">
                  Commit Hash (from WhatsApp group before selection)
                </label>
                <input
                  id="commit-hash"
                  type="text"
                  value={commitHashInput}
                  onChange={(e) => setCommitHashInput(e.target.value)}
                  placeholder="Paste 64-character SHA-256 hash"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="reveal-seed" className="text-sm font-medium text-foreground">
                  Revealed Seed (published after monthly selection)
                </label>
                <input
                  id="reveal-seed"
                  type="text"
                  value={revealSeedInput}
                  onChange={(e) => setRevealSeedInput(e.target.value)}
                  placeholder="Paste the revealed seed string"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>

              <button
                type="submit"
                disabled={hashLoading}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Hash className="h-4 w-4" />
                {hashLoading ? "Checking SHA-256…" : "Check Hash & Seed Match"}
              </button>
            </form>

            {hashError && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
                {hashError}
              </div>
            )}

            {seedResult && (
              <div className="space-y-4">
                <div
                  className={`flex items-center gap-3 rounded-2xl border p-5 ${
                    seedResult.valid
                      ? "border-emerald-200 bg-emerald-50 dark:border-emerald-900/50 dark:bg-emerald-950/30"
                      : "border-red-200 bg-red-50 dark:border-red-900/50 dark:bg-red-950/30"
                  }`}
                >
                  {seedResult.valid ? (
                    <ShieldCheck className="h-8 w-8 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <ShieldAlert className="h-8 w-8 shrink-0 text-red-600 dark:text-red-400" />
                  )}
                  <div>
                    <p
                      className={`text-lg font-semibold ${
                        seedResult.valid
                          ? "text-emerald-800 dark:text-emerald-200"
                          : "text-red-800 dark:text-red-200"
                      }`}
                    >
                      {seedResult.valid
                        ? "MATCHED — Fair & Unchanged"
                        : "MISMATCH — Hash does not match this seed"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {seedResult.verifies || "SHA-256 comparison completed."}
                    </p>
                  </div>
                </div>

                <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                  <Row label="Algorithm" value={seedResult.algorithm || "sha256(seed)"} mono />
                  <Row label="Expected Commit Hash" value={seedResult.expected_hash} mono />
                  <Row label="Recalculated Hash" value={seedResult.computed_hash} mono />
                </section>
              </div>
            )}
          </div>
        ) : null}

        {mode === "receipt" ? (
          <div className="space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runReceiptLookup(receiptInput);
              }}
              className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5 shadow-sm sm:flex-row sm:items-end"
            >
              <div className="flex-1 space-y-1">
                <label htmlFor="receipt-no" className="text-sm font-medium text-foreground">
                  Official Receipt or Direct Sale Invoice No.
                </label>
                <input
                  id="receipt-no"
                  type="text"
                  value={receiptInput}
                  onChange={(e) => setReceiptInput(e.target.value)}
                  placeholder="e.g. RCP-104 or DS-2026-0001"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>
              <button
                type="submit"
                disabled={receiptLoading}
                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <ReceiptText className="h-4 w-4" />
                {receiptLoading ? "Checking…" : "Verify Receipt"}
              </button>
            </form>

            {receiptError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
                <span>{receiptError}</span>
              </div>
            )}

            {receiptResult?.verified && (
              <div className="space-y-4">
                <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 dark:border-emerald-900/50 dark:bg-emerald-950/30">
                  <ShieldCheck className="h-8 w-8 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <div>
                    <p className="text-lg font-semibold text-emerald-800 dark:text-emerald-200">
                      Verified Official {receiptResult.business_name || "Subidha Furniture"} Record
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Customer details are masked for privacy. Call +91 94764 90946 for any discrepancy.
                    </p>
                  </div>
                </div>
                <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                  <Row label="Document Type" value={receiptResult.doc_type} />
                  <Row label="Reference No." value={receiptResult.reference_no} mono />
                  <Row label="Customer (Masked)" value={receiptResult.masked_customer} />
                  <Row label="Amount" value={receiptResult.amount ? `₹${Number(receiptResult.amount).toLocaleString("en-IN")}` : "—"} />
                  <Row label="Date" value={receiptResult.date} />
                  <Row label="Status / Method" value={receiptResult.status} />
                </section>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </PublicPageShell>
  );
}

export default function PublicLuckyDrawVerifyPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-2xl p-8 text-center text-sm text-muted-foreground">
          Loading verifier…
        </div>
      }
    >
      <VerifyPageContent />
    </Suspense>
  );
}
