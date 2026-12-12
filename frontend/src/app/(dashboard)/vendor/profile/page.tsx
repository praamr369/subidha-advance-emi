"use client";

import { useEffect, useState } from "react";
import ERPDetailGrid from "@/components/erp/ERPDetailGrid";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import KycDocumentPanel from "@/components/kyc/KycDocumentPanel";
import PartyMediaPanel from "@/components/profile/PartyMediaPanel";
import { accountingErrorMessage } from "@/components/accounting/shared";
import { apiFetch } from "@/lib/api";
import { ROUTES } from "@/lib/routes";
import { getVendorProfile, updateVendorProfile } from "@/services/vendor-ops";

export default function VendorProfilePage() {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [contactPerson, setContactPerson] = useState("");
  const [phone, setPhone] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [gstin, setGstin] = useState("");
  const [pan, setPan] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  function hydrate(payload: Record<string, unknown>) {
    setData(payload);
    setName(String(payload?.name || ""));
    setDisplayName(String(payload?.display_name || payload?.name || ""));
    setContactPerson(String(payload?.contact_person || ""));
    setPhone(String(payload?.phone || ""));
    setWhatsapp(String(payload?.whatsapp || ""));
    setEmail(String(payload?.email || ""));
    setAddress(String(payload?.address || ""));
    setGstin(String(payload?.gstin || ""));
    setPan(String(payload?.pan || ""));
  }

  useEffect(() => {
    let active = true;
    void getVendorProfile()
      .then((payload) => {
        if (!active) return;
        hydrate(payload);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setData(null);
        setError(accountingErrorMessage(err, "Unable to load vendor profile."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSaveDetails(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSaveNotice(null);
    try {
      const updated = await updateVendorProfile({
        name: name.trim(),
        display_name: displayName.trim() || name.trim(),
        contact_person: contactPerson.trim(),
        phone: phone.trim(),
        whatsapp: whatsapp.trim(),
        email: email.trim(),
        address: address.trim(),
        gstin: gstin.trim(),
        pan: pan.trim(),
      });
      hydrate(updated);
      setSaveNotice("Vendor profile details updated and synced with party profile.");
    } catch (err) {
      setSaveError(accountingErrorMessage(err, "Unable to update vendor profile."));
    } finally {
      setSaving(false);
    }
  }

  const status = String(data?.status || "—");
  return (
    <ERPPageShell
      title="Vendor profile"
      subtitle="Update your business profile details, photo, registered signature, and KYC documents."
      breadcrumbs={[{ label: "Vendor", href: ROUTES.vendor.dashboard }, { label: "Profile" }]}
    >
      <div className="space-y-6">
        <ERPSectionShell
          title="Profile & contact details"
          description="Keep your contact, address, and tax registration details up to date. Status and credit terms remain admin-controlled."
          actions={!loading && !error ? <ERPStatusBadge status={status} size="md" /> : null}
        >
          {loading ? <ERPLoadingState label="Loading vendor profile..." /> : null}
          {!loading && error ? <ERPErrorState title="Unable to load vendor profile" description={error} /> : null}
          {!loading && !error ? (
            <div className="space-y-5">
              <ERPDetailGrid
                columns={3}
                items={[
                  { label: "Vendor Code", value: String(data?.vendor_code || "—") },
                  { label: "Status", value: status },
                  { label: "Payment Terms", value: String(data?.payment_terms || "—") },
                ]}
              />

              {saveError ? (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                  {saveError}
                </div>
              ) : null}
              {saveNotice ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800">
                  {saveNotice}
                </div>
              ) : null}

              <form onSubmit={(e) => void handleSaveDetails(e)} className="grid gap-4 sm:grid-cols-2">
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>Vendor / Business Name *</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} required className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>Display Name</span>
                  <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>Contact Person</span>
                  <input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>Phone</span>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>WhatsApp</span>
                  <input value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>Email</span>
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>GSTIN</span>
                  <input value={gstin} onChange={(e) => setGstin(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
                  <span>PAN</span>
                  <input value={pan} onChange={(e) => setPan(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
                </label>
                <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground sm:col-span-2">
                  <span>Address</span>
                  <textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground" />
                </label>
                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={saving || !name.trim()}
                    className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
                  >
                    {saving ? "Saving..." : "Save Vendor Details"}
                  </button>
                </div>
              </form>
            </div>
          ) : null}
        </ERPSectionShell>

        {!loading && !error ? (
          <PartyMediaPanel
            entityLabel="Vendor"
            photoUrl={typeof data?.profile_photo_url === "string" ? data.profile_photo_url : null}
            signatureUrl={typeof data?.signature_url === "string" ? data.signature_url : null}
            signatureUpdatedAt={typeof data?.signature_updated_at === "string" ? data.signature_updated_at : null}
            photoUploadPath="/vendor/profile/photo/"
            signatureUploadPath="/vendor/profile/signature/"
            onUpdated={() => {
              void apiFetch<Record<string, unknown>>("/vendor/profile/", { cache: "no-store" })
                .then((next) => hydrate(next))
                .catch(() => {});
            }}
          />
        ) : null}

        <KycDocumentPanel mode="self" portal="vendor" />
      </div>
    </ERPPageShell>
  );
}
