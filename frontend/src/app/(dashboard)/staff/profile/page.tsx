"use client";

import { useState } from "react";

import KycDocumentPanel from "@/components/kyc/KycDocumentPanel";
import PartyMediaPanel from "@/components/profile/PartyMediaPanel";
import StaffDataPage from "@/components/staff/StaffDataPage";
import { getStaffProfile, updateStaffProfile, type StaffProfilePayload } from "@/services/staff";

function StaffProfileDetailsEditor({ data }: { data: StaffProfilePayload }) {
  const [name, setName] = useState(data.profile.name || "");
  const [phone, setPhone] = useState(data.profile.phone || data.user.phone || "");
  const [email, setEmail] = useState(data.user.email || "");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const updated = await updateStaffProfile({
        name: name.trim(),
        phone: phone.trim(),
        email: email.trim(),
      });
      setName(updated.profile.name || "");
      setPhone(updated.profile.phone || updated.user.phone || "");
      setEmail(updated.user.email || "");
      setNotice("Profile details updated and synced to your party record.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
          <h2 className="text-base font-semibold text-foreground">Update personal details</h2>
          {error ? <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">{error}</div> : null}
          {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">{notice}</div> : null}
          <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
            <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
              <span>Full Name *</span>
              <input value={name} onChange={(e) => setName(e.target.value)} required className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
            </label>
            <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
              <span>Phone *</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} required className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
            </label>
            <label className="grid gap-1 text-xs font-semibold text-muted-foreground">
              <span>Email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground" />
            </label>
            <button
              type="submit"
              disabled={saving || !name.trim() || !phone.trim()}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Details"}
            </button>
          </form>
        </section>

        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
          <h2 className="text-base font-semibold text-foreground">Work profile</h2>
          <dl className="mt-4 grid gap-3 text-sm">
            <div><dt className="text-muted-foreground">Employee code</dt><dd className="font-semibold text-foreground">{data.profile.employee_code}</dd></div>
            <div><dt className="text-muted-foreground">Username / Login ID</dt><dd>{data.user.username}</dd></div>
            <div><dt className="text-muted-foreground">Designation</dt><dd>{data.profile.designation || "Not set"}</dd></div>
            <div><dt className="text-muted-foreground">Department</dt><dd>{data.profile.department || "Not set"}</dd></div>
            <div><dt className="text-muted-foreground">Branch</dt><dd>{data.profile.branch_name || "Default branch"}</dd></div>
            <div><dt className="text-muted-foreground">Joining date</dt><dd>{data.profile.joining_date || "Not set"}</dd></div>
            <div><dt className="text-muted-foreground">CRM party</dt><dd>{data.crm_party?.party_no || "Not linked"}</dd></div>
          </dl>
        </section>
      </div>

      <PartyMediaPanel
        entityLabel="Staff"
        photoUrl={data.profile.profile_photo_url ?? data.user.profile_photo_url ?? null}
        signatureUrl={data.profile.signature_url ?? data.user.signature_url ?? null}
        signatureUpdatedAt={data.profile.signature_updated_at ?? data.user.signature_updated_at ?? null}
        photoUploadPath="/staff/profile/photo/"
        signatureUploadPath="/staff/profile/signature/"
      />

      <KycDocumentPanel mode="self" portal="staff" />
    </div>
  );
}

export default function StaffProfilePage() {
  return (
    <StaffDataPage<StaffProfilePayload>
      title="My Profile"
      description="Manage your contact details, photo, signature, and KYC identity documents."
      load={getStaffProfile}
      render={(data) => <StaffProfileDetailsEditor data={data} />}
    />
  );
}
