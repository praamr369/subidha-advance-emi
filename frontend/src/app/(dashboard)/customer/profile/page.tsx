"use client";
import { useQuery } from "@tanstack/react-query";

import { formatRupee } from "@/lib/utils/currency";
import { CheckCircle2, ExternalLink, FileText, GitBranch, Loader2, LocateFixed, MapPin, Plus, RefreshCw, Star } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import CustomerPageShell, { CPageCard, CPageSection, CPageStats, CPageStat } from "@/components/layout/CustomerPageShell";
import PartyMediaPanel from "@/components/profile/PartyMediaPanel";
import StatusBadge from "@/components/ui/status-badge";
import {
  getCustomerProfile,
  changeCustomerUsername,
  updateCustomerProfile,
  type CustomerProfileResponse,
} from "@/services/customer";
import {
  createCustomerAddress,
  listCustomerAddresses,
  listCustomerKycDocuments,
  submitCustomerKycDocument,
  listCustomerReferrals,
  lookupCustomerPincode,
  setPrimaryCustomerAddress,
  updateCustomerAddress,
  type CustomerAddressRecord,
  type CustomerKycDocumentRecord,
  type CustomerReferralRecord,
} from "@/services/customer/index";
import { useLogout } from "@/hooks/useLogout";

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    const raw = error.message.trim();
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed.detail === "string") return parsed.detail;
      for (const [field, value] of Object.entries(parsed)) {
        if (Array.isArray(value) && value.length > 0) return `${field}: ${String(value[0])}`;
        if (typeof value === "string") return `${field}: ${value}`;
      }
    } catch { return raw; }
    return raw;
  }
  return "Failed to load customer profile.";
}

const inputCls = "w-full min-h-[48px] rounded-2xl border border-border bg-card px-4 py-3 text-base sm:text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/30 transition touch-manipulation";

export default function CustomerProfilePage() {
  const { logout, isLoggingOut } = useLogout();
  const [data, setData] = useState<CustomerProfileResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");

  const [kycDocs, setKycDocs] = useState<CustomerKycDocumentRecord[]>([]);
  const [kycStatus, setKycStatus] = useState<string>("");
  const [kycDocType, setKycDocType] = useState("AADHAAR");
  const [kycFile, setKycFile] = useState<File | null>(null);
  const [kycSubmitting, setKycSubmitting] = useState(false);
  const [kycError, setKycError] = useState<string | null>(null);
  const [kycSuccess, setKycSuccess] = useState(false);

  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [signatureUrl, setSignatureUrl] = useState<string | null>(null);
  const [signatureUpdatedAt, setSignatureUpdatedAt] = useState<string | null>(null);

  const [referrals, setReferrals] = useState<CustomerReferralRecord[]>([]);

  // Saved GPS Addresses state
  const [addresses, setAddresses] = useState<CustomerAddressRecord[]>([]);
  const [addrType, setAddrType] = useState<"HOME" | "OFFICE" | "OTHER">("HOME");
  const [addrLine1, setAddrLine1] = useState("");
  const [addrLine2, setAddrLine2] = useState("");
  const [addrCity, setAddrCity] = useState("");
  const [addrDistrict, setAddrDistrict] = useState("");
  const [addrState, setAddrState] = useState("");
  const [addrPin, setAddrPin] = useState("");
  const [addrLat, setAddrLat] = useState<string>("");
  const [addrLng, setAddrLng] = useState<string>("");
  const [addrAccuracy, setAddrAccuracy] = useState<number | null>(null);
  const [addrPrimary, setAddrPrimary] = useState(false);
  const [geoLoading, setGeoLoading] = useState(false);
  const [addrSaving, setAddrSaving] = useState(false);
  const [addrUpdatingId, setAddrUpdatingId] = useState<number | null>(null);
  const [pinLoading, setPinLoading] = useState(false);
  const [addrMsg, setAddrMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [newUsername, setNewUsername] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [usernameSaving, setUsernameSaving] = useState(false);
  const [usernameMsg, setUsernameMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  function hydrate(payload: CustomerProfileResponse) {
    setData(payload);
    setName(payload.name);
    setPhone(payload.phone);
    setEmail(payload.email || "");
    setAddress(payload.address || "");
    setCity(payload.city || "");
    const raw = payload as unknown as Record<string, unknown>;
    if (raw["profile_photo_url"]) setPhotoUrl(String(raw["profile_photo_url"]));
    if (raw["signature_url"]) setSignatureUrl(String(raw["signature_url"]));
    if (raw["signature_updated_at"]) setSignatureUpdatedAt(String(raw["signature_updated_at"]));
    if (payload.kyc_status) setKycStatus(payload.kyc_status);
  }

  const query = useQuery({
    queryKey: ['customerProfile'],
    queryFn: async () => {
      const [profileResult, kycResult, referralResult, addressResult] = await Promise.allSettled([
        getCustomerProfile(),
        listCustomerKycDocuments(),
        listCustomerReferrals(),
        listCustomerAddresses(),
      ]);
      if (profileResult.status === "rejected") throw profileResult.reason;
      return { profileResult, kycResult, referralResult, addressResult };
    }
  });

  const loading = query.isLoading || query.isFetching;
  const pageError = query.error ? toErrorMessage(query.error) : null;
  const error = pageError || formError;

  const loadPage = useCallback(async () => {
    await query.refetch();
  }, [query]);

  useEffect(() => {
    if (query.data) {
      hydrate(query.data.profileResult.value as CustomerProfileResponse);
      if (query.data.kycResult.status === "fulfilled") {
        setKycDocs(query.data.kycResult.value.results);
        setKycStatus(query.data.kycResult.value.kyc_status);
      }
      if (query.data.referralResult.status === "fulfilled") {
        setReferrals(query.data.referralResult.value.results);
      }
      if (query.data.addressResult.status === "fulfilled") {
        setAddresses(query.data.addressResult.value);
      }
    }
  }, [query.data]);

  function capturePhoneGps(onSuccess?: (lat: number, lng: number, accuracy: number) => void) {
    setAddrMsg(null);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setAddrMsg({ type: "error", text: "GPS geolocation is not supported on this device/browser." });
      return;
    }
    setGeoLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const acc = Math.round(pos.coords.accuracy || 0);
        setGeoLoading(false);
        if (onSuccess) {
          onSuccess(lat, lng, acc);
        } else {
          setAddrLat(lat.toFixed(6));
          setAddrLng(lng.toFixed(6));
          setAddrAccuracy(acc);
          setAddrMsg({
            type: "success",
            text: `GPS pin captured (${lat.toFixed(6)}, ${lng.toFixed(6)})${acc ? `, accuracy ~${acc}m` : ""}. Now save address to upload.`,
          });
        }
      },
      (err) => {
        setGeoLoading(false);
        const msg =
          err.code === err.PERMISSION_DENIED
            ? "Location permission denied. Please allow location access in browser/phone settings."
            : err.code === err.TIMEOUT
            ? "GPS request timed out. Move near a window or open area and try again."
            : "Unable to detect device GPS location right now.";
        setAddrMsg({ type: "error", text: msg });
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }

  async function handlePincodeAutofill() {
    const cleanPin = addrPin.trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      setAddrMsg({ type: "error", text: "Enter a valid 6-digit Indian pincode first." });
      return;
    }
    setPinLoading(true);
    setAddrMsg(null);
    try {
      const info = await lookupCustomerPincode(cleanPin);
      if (info.city) setAddrCity(info.city);
      if (info.district) setAddrDistrict(info.district);
      if (info.state) setAddrState(info.state);
      if (!addrLat.trim() && info.latitude != null && info.longitude != null) {
        setAddrLat(Number(info.latitude).toFixed(6));
        setAddrLng(Number(info.longitude).toFixed(6));
      }
      setAddrMsg({ type: "success", text: `Pincode ${cleanPin} matched: ${info.city}, ${info.state}.` });
    } catch (err) {
      setAddrMsg({ type: "error", text: toErrorMessage(err) });
    } finally {
      setPinLoading(false);
    }
  }

  async function handleAddressSave(e: React.FormEvent) {
    e.preventDefault();
    setAddrMsg(null);
    if (!addrLine1.trim() || !addrCity.trim() || !/^\d{6}$/.test(addrPin.trim())) {
      setAddrMsg({ type: "error", text: "Address line 1, city, and 6-digit pincode are required." });
      return;
    }
    setAddrSaving(true);
    try {
      const saved = await createCustomerAddress({
        address_type: addrType,
        line1: addrLine1.trim(),
        line2: addrLine2.trim(),
        city: addrCity.trim(),
        district: addrDistrict.trim(),
        state: addrState.trim(),
        postal_code: addrPin.trim(),
        country: "India",
        latitude: addrLat.trim() ? Number(addrLat) : null,
        longitude: addrLng.trim() ? Number(addrLng) : null,
        is_primary: addrPrimary,
        is_delivery_address: true,
        is_billing_address: true,
      });
      setAddresses((prev) => {
        const next = saved.is_primary ? prev.map((a) => ({ ...a, is_primary: false })) : prev;
        return [saved, ...next];
      });
      setAddrLine1("");
      setAddrLine2("");
      setAddrCity("");
      setAddrDistrict("");
      setAddrState("");
      setAddrPin("");
      setAddrLat("");
      setAddrLng("");
      setAddrAccuracy(null);
      setAddrPrimary(false);
      setAddrMsg({ type: "success", text: "Address & GPS pin saved to your account." });
    } catch (err) {
      setAddrMsg({ type: "error", text: toErrorMessage(err) });
    } finally {
      setAddrSaving(false);
    }
  }

  async function handleSetPrimary(addressId: number) {
    setAddrUpdatingId(addressId);
    setAddrMsg(null);
    try {
      const updated = await setPrimaryCustomerAddress(addressId);
      setAddresses((prev) =>
        prev.map((a) => ({ ...a, is_primary: a.id === updated.id }))
      );
      setAddrMsg({ type: "success", text: "Primary delivery address updated." });
    } catch (err) {
      setAddrMsg({ type: "error", text: toErrorMessage(err) });
    } finally {
      setAddrUpdatingId(null);
    }
  }

  function handleUpdateExistingGps(addressId: number) {
    capturePhoneGps(async (lat, lng, acc) => {
      setAddrUpdatingId(addressId);
      try {
        const updated = await updateCustomerAddress(addressId, {
          latitude: lat,
          longitude: lng,
        });
        setAddresses((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        setAddrMsg({
          type: "success",
          text: `GPS pin updated (${lat.toFixed(6)}, ${lng.toFixed(6)})${acc ? `, ~${acc}m accuracy` : ""}.`,
        });
      } catch (err) {
        setAddrMsg({ type: "error", text: toErrorMessage(err) });
      } finally {
        setAddrUpdatingId(null);
      }
    });
  }

  async function handleKycSubmit() {
    if (!kycFile) { setKycError("Please select a document file."); return; }
    setKycSubmitting(true);
    setKycError(null);
    setKycSuccess(false);
    try {
      const result = await submitCustomerKycDocument({ document_type: kycDocType, file: kycFile, notes: undefined });
      setKycStatus(result.kyc_status);
      setKycDocs((prev) => [result.document, ...prev]);
      setKycSuccess(true);
      setKycFile(null);
    } catch (err) {
      setKycError(toErrorMessage(err));
    } finally {
      setKycSubmitting(false);
    }
  }

  async function handleProfileSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveSuccess(false);
    setFormError(null);
    try {
      const payload = await updateCustomerProfile({ name: name.trim(), phone: phone.trim(), email: email.trim(), address: address.trim(), city: city.trim() });
      hydrate(payload);
      setSaveSuccess(true);
    } catch (err) {
      setFormError(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleUsernameChange(e: React.FormEvent) {
    e.preventDefault();
    setUsernameSaving(true);
    setUsernameMsg(null);
    try {
      const response = await changeCustomerUsername({ new_username: newUsername.trim(), current_password: currentPassword });
      if (response.changed && response.requires_relogin) {
        setUsernameMsg({ type: "success", text: "Username changed. Please sign in again." });
        setCurrentPassword("");
        setTimeout(() => void logout(), 1200);
        return;
      }
      setUsernameMsg({ type: "success", text: "Username updated." });
      setCurrentPassword("");
      await loadPage();
    } catch (err) {
      setUsernameMsg({ type: "error", text: toErrorMessage(err) });
    } finally {
      setUsernameSaving(false);
    }
  }

  return (
    <CustomerPageShell
      title="My Profile"
      subtitle="Manage your account details and identity"
      backHref="/customer"
      backLabel="Dashboard"
      actions={
        <button
          type="button"
          onClick={() => void loadPage()}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      }
    >
      {loading ? <ERPLoadingState label="Loading profile…" /> : null}
      {!loading && error && !data ? (
        <ERPErrorState title="Unable to load profile" description={error} onRetry={() => void loadPage()} />
      ) : null}

      {!loading && data ? (
        <>
          {/* Stats */}
          <CPageStats>
            <CPageStat label="Active" value={data.summary.active_subscriptions ?? 0} tone="success" />
            <CPageStat label="Total" value={data.summary.total_subscriptions ?? 0} />
            <CPageStat label="Won" value={data.summary.won_subscriptions ?? 0} tone={(data.summary.won_subscriptions ?? 0) > 0 ? "info" : "default"} />
            <CPageStat label="Paid" value={formatRupee(data.summary.total_paid_amount ?? 0)} tone="success" />
          </CPageStats>

          {/* Quick links */}
          <CPageSection>
            <div className="grid grid-cols-2 gap-2">
              {[
                { href: "/customer/subscriptions", label: "Subscriptions" },
                { href: "/customer/payments", label: "Payments" },
                { href: "/customer/support", label: "Support" },
                { href: "/customer/subscription-requests", label: "New Request" },
              ].map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="flex h-10 items-center justify-center rounded-xl border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted transition active:scale-95"
                >
                  {link.label}
                </Link>
              ))}
            </div>
          </CPageSection>

          {/* Profile Photo & Signature */}
          <CPageSection title="Passport Photo & Registered Signature">
            <PartyMediaPanel
              entityLabel="Customer"
              description="Saved directly to your customer and party profile for SFEMI, Rent, and Lease contracts."
              photoUrl={photoUrl}
              signatureUrl={signatureUrl}
              signatureUpdatedAt={signatureUpdatedAt}
              photoUploadPath="/customer/profile/photo/"
              signatureUploadPath="/customer/profile/signature/"
              onUpdated={(res) => {
                if (res.profile_photo_url ?? res.photo_url) {
                  setPhotoUrl(res.profile_photo_url ?? res.photo_url ?? null);
                }
                if (res.signature_url) setSignatureUrl(res.signature_url);
                if (res.signature_updated_at) setSignatureUpdatedAt(res.signature_updated_at);
              }}
            />
          </CPageSection>

          {/* Contact details form */}
          <CPageSection title="Contact Details">
            <CPageCard>
              {error ? <div className="mb-3 rounded-xl bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700">{error}</div> : null}
              {saveSuccess ? <div className="mb-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-700">Profile updated successfully.</div> : null}
              <form onSubmit={(e) => void handleProfileSave(e)} className="space-y-3">
                {[
                  { id: "name", label: "Full Name *", value: name, setter: setName, type: "text" },
                  { id: "phone", label: "Phone *", value: phone, setter: setPhone, type: "tel" },
                  { id: "email", label: "Email", value: email, setter: setEmail, type: "email" },
                  { id: "city", label: "City", value: city, setter: setCity, type: "text" },
                ].map(({ id, label, value, setter, type }) => (
                  <div key={id}>
                    <label className="block text-xs font-semibold text-muted-foreground mb-1.5">{label}</label>
                    <input id={id} type={type} value={value} onChange={(e) => setter(e.target.value)} className={inputCls} />
                  </div>
                ))}
                <div>
                  <label htmlFor="f-address" className="block text-xs font-semibold text-muted-foreground mb-1.5">Address</label>
                  <textarea id="f-address"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    rows={3}
                    className={`${inputCls} resize-none`}
                  />
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full rounded-2xl bg-primary py-3 text-sm font-bold text-primary-foreground transition active:scale-95 disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save Changes"}
                </button>
              </form>
            </CPageCard>
          </CPageSection>

          {/* Change username */}
          <CPageSection title="Change Username">
            <CPageCard>
              {usernameMsg ? (
                <div className={`mb-3 rounded-xl px-3 py-2 text-xs ${usernameMsg.type === "success" ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30" : "bg-red-50 text-red-700 dark:bg-red-950/30"}`}>
                  {usernameMsg.text}
                </div>
              ) : null}
              <form onSubmit={(e) => void handleUsernameChange(e)} className="space-y-3">
                <div>
                  <label htmlFor="f-new-username" className="block text-xs font-semibold text-muted-foreground mb-1.5">New Username</label>
                  <input id="f-new-username" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} className={inputCls} placeholder="letters, numbers, dots, underscores" required />
                </div>
                <div>
                  <label htmlFor="f-current-password" className="block text-xs font-semibold text-muted-foreground mb-1.5">Current Password</label>
                  <input id="f-current-password" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={inputCls} required />
                </div>
                <button
                  type="submit"
                  disabled={usernameSaving || isLoggingOut}
                  className="w-full rounded-2xl bg-primary py-3 text-sm font-bold text-primary-foreground transition active:scale-95 disabled:opacity-50"
                >
                  {usernameSaving ? "Updating…" : "Change Username"}
                </button>
              </form>
            </CPageCard>
          </CPageSection>

          {/* Saved GPS Delivery Addresses */}
          <CPageSection title="Saved Delivery Addresses & GPS Location" className="scroll-mt-24">
            <div id="saved-addresses" className="space-y-3">
              {addrMsg ? (
                <div
                  className={`rounded-2xl border px-4 py-3 text-xs font-semibold ${
                    addrMsg.type === "success"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300"
                      : "border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300"
                  }`}
                >
                  {addrMsg.text}
                </div>
              ) : null}

              {addresses.length > 0 ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {addresses.map((addr) => {
                    const hasGps = addr.latitude != null && addr.longitude != null && addr.latitude !== "" && addr.longitude !== "";
                    const mapHref = hasGps
                      ? `https://www.google.com/maps?q=${addr.latitude},${addr.longitude}`
                      : null;
                    return (
                      <CPageCard key={addr.id}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-foreground">
                                {addr.address_type}
                              </span>
                              {addr.is_primary ? (
                                <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                                  <Star className="size-3" /> Primary
                                </span>
                              ) : null}
                              {hasGps ? (
                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                                  <CheckCircle2 className="size-3" /> GPS Tagged
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-2 text-sm font-semibold text-foreground">{addr.line1}</p>
                            {addr.line2 ? <p className="text-xs text-muted-foreground">{addr.line2}</p> : null}
                            <p className="text-xs text-muted-foreground">
                              {addr.city}{addr.district ? `, ${addr.district}` : ""}, {addr.state} - {addr.postal_code}
                            </p>
                            {hasGps ? (
                              <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                                Pin: {Number(addr.latitude).toFixed(6)}, {Number(addr.longitude).toFixed(6)}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
                          <button
                            type="button"
                            disabled={geoLoading || addrUpdatingId === addr.id}
                            onClick={() => handleUpdateExistingGps(addr.id)}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/5 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/10 disabled:opacity-50 touch-manipulation"
                          >
                            <LocateFixed className="size-3.5" />
                            {addrUpdatingId === addr.id ? "Updating…" : hasGps ? "Update GPS Pin" : "Tag Phone GPS"}
                          </button>
                          {mapHref ? (
                            <a
                              href={mapHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-border px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-muted touch-manipulation"
                            >
                              <ExternalLink className="size-3.5" /> Open Map
                            </a>
                          ) : null}
                          {!addr.is_primary ? (
                            <button
                              type="button"
                              disabled={addrUpdatingId === addr.id}
                              onClick={() => void handleSetPrimary(addr.id)}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-border px-3.5 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 touch-manipulation"
                            >
                              Set Primary
                            </button>
                          ) : null}
                        </div>
                      </CPageCard>
                    );
                  })}
                </div>
              ) : (
                <CPageCard>
                  <p className="text-sm text-muted-foreground">No saved GPS delivery addresses yet. Add your address below and tag your current phone location for faster delivery.</p>
                </CPageCard>
              )}

              <CPageCard>
                <form onSubmit={(e) => void handleAddressSave(e)} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <MapPin className="size-4 text-primary" />
                      <h3 className="text-sm font-bold text-foreground">Add New Address with Phone GPS</h3>
                    </div>
                    <button
                      type="button"
                      disabled={geoLoading}
                      onClick={() => capturePhoneGps()}
                      className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground shadow-xs transition hover:opacity-90 active:scale-95 disabled:opacity-50 touch-manipulation"
                    >
                      {geoLoading ? <Loader2 className="size-3.5 animate-spin" /> : <LocateFixed className="size-3.5" />}
                      {geoLoading ? "Detecting GPS…" : "Use My Current Location"}
                    </button>
                  </div>

                  {addrLat && addrLng ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                      <span className="font-mono font-semibold">
                        Tagged GPS: {addrLat}, {addrLng}{addrAccuracy ? ` (±${addrAccuracy}m)` : ""}
                      </span>
                      <a
                        href={`https://www.google.com/maps?q=${addrLat},${addrLng}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold underline"
                      >
                        Preview Map <ExternalLink className="size-3" />
                      </a>
                    </div>
                  ) : null}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="addr-type" className="mb-1 block text-xs font-semibold text-muted-foreground">Address Type</label>
                      <select
                        id="addr-type"
                        value={addrType}
                        onChange={(e) => setAddrType(e.target.value as "HOME" | "OFFICE" | "OTHER")}
                        className={inputCls}
                      >
                        <option value="HOME">Home</option>
                        <option value="OFFICE">Office</option>
                        <option value="OTHER">Other</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="addr-pin" className="mb-1 block text-xs font-semibold text-muted-foreground">Pincode *</label>
                      <div className="flex gap-2">
                        <input
                          id="addr-pin"
                          type="text"
                          inputMode="numeric"
                          autoComplete="postal-code"
                          maxLength={6}
                          value={addrPin}
                          onChange={(e) => setAddrPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                          placeholder="713301"
                          className={inputCls}
                        />
                        <button
                          type="button"
                          disabled={pinLoading || addrPin.length !== 6}
                          onClick={() => void handlePincodeAutofill()}
                          className="min-h-[48px] shrink-0 rounded-2xl border border-border bg-muted/50 px-4 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50 touch-manipulation"
                        >
                          {pinLoading ? "…" : "Lookup"}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="addr-line1" className="mb-1 block text-xs font-semibold text-muted-foreground">House / Flat / Street Address *</label>
                    <input
                      id="addr-line1"
                      type="text"
                      autoComplete="street-address"
                      value={addrLine1}
                      onChange={(e) => setAddrLine1(e.target.value)}
                      placeholder="House No, Road, Locality"
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <label htmlFor="addr-line2" className="mb-1 block text-xs font-semibold text-muted-foreground">Landmark / Near By</label>
                    <input
                      id="addr-line2"
                      type="text"
                      value={addrLine2}
                      onChange={(e) => setAddrLine2(e.target.value)}
                      placeholder="Opposite temple, market, school, etc."
                      className={inputCls}
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label htmlFor="addr-city" className="mb-1 block text-xs font-semibold text-muted-foreground">City *</label>
                      <input id="addr-city" type="text" autoComplete="address-level2" value={addrCity} onChange={(e) => setAddrCity(e.target.value)} className={inputCls} />
                    </div>
                    <div>
                      <label htmlFor="addr-district" className="mb-1 block text-xs font-semibold text-muted-foreground">District</label>
                      <input id="addr-district" type="text" value={addrDistrict} onChange={(e) => setAddrDistrict(e.target.value)} className={inputCls} />
                    </div>
                    <div>
                      <label htmlFor="addr-state" className="mb-1 block text-xs font-semibold text-muted-foreground">State *</label>
                      <input id="addr-state" type="text" autoComplete="address-level1" value={addrState} onChange={(e) => setAddrState(e.target.value)} className={inputCls} />
                    </div>
                  </div>

                  <label className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <input
                      type="checkbox"
                      checked={addrPrimary}
                      onChange={(e) => setAddrPrimary(e.target.checked)}
                      className="size-4 rounded border-border accent-primary"
                    />
                    Make this my primary delivery address
                  </label>

                  <button
                    type="submit"
                    disabled={addrSaving}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-primary py-3 text-sm font-bold text-primary-foreground transition active:scale-95 disabled:opacity-50 touch-manipulation"
                  >
                    <Plus className="size-4" />
                    {addrSaving ? "Saving Address…" : "Save Address & GPS Pin"}
                  </button>
                </form>
              </CPageCard>
            </div>
          </CPageSection>

          {/* KYC */}
          <CPageSection title="KYC Verification">
            <CPageCard>
              <div className="flex items-center gap-3 mb-3">
                <span className="text-sm text-muted-foreground">Status:</span>
                <StatusBadge status={kycStatus || data.kyc_status || "PENDING"} size="md" />
              </div>

              {(kycStatus === "PENDING" || kycStatus === "REJECTED" || !kycStatus) ? (
                <div className="space-y-3">
                  {kycError ? <div className="rounded-xl bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700">{kycError}</div> : null}
                  {kycSuccess ? <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 text-xs text-emerald-700">Document submitted for review.</div> : null}
                  <div>
                    <label htmlFor="f-document-type" className="block text-xs font-semibold text-muted-foreground mb-1.5">Document Type</label>
                    <select id="f-document-type" value={kycDocType} onChange={(e) => setKycDocType(e.target.value)} className={inputCls}>
                      {[["AADHAAR", "Aadhaar Card"], ["PAN", "PAN Card"], ["PASSPORT", "Passport"], ["DRIVING_LICENSE", "Driving Licence"], ["VOTER_ID", "Voter ID"]].map(([v, l]) => (
                        <option key={v} value={v}>{l}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="f-document-file" className="block text-xs font-semibold text-muted-foreground mb-1.5">Document File *</label>
                    <input id="f-document-file"
                      type="file"
                      accept="image/*,.pdf"
                      onChange={(e) => setKycFile(e.target.files?.[0] ?? null)}
                      className="w-full text-sm text-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-primary file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary-foreground"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleKycSubmit()}
                    disabled={kycSubmitting || !kycFile}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl bg-primary py-3 text-sm font-bold text-primary-foreground transition active:scale-95 disabled:opacity-50"
                  >
                    <FileText className="size-4" />
                    {kycSubmitting ? "Submitting…" : "Submit for Review"}
                  </button>
                </div>
              ) : kycStatus === "APPROVED" || kycStatus === "VERIFIED" ? (
                <p className="text-sm text-emerald-600 dark:text-emerald-400">Your KYC is verified. No further action needed.</p>
              ) : null}

              {kycDocs.length > 0 ? (
                <div className="mt-4 space-y-2 border-t border-border pt-4">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Submitted Documents</p>
                  {kycDocs.map((doc) => (
                    <div key={doc.id} className="flex items-center justify-between rounded-xl border border-border px-3 py-2 text-sm">
                      <div>
                        <div className="font-semibold">{doc.document_type}</div>
                        <div className="text-xs text-muted-foreground">{doc.original_filename || "Unnamed"}</div>
                      </div>
                      <StatusBadge status={doc.status} size="sm" />
                    </div>
                  ))}
                </div>
              ) : null}
            </CPageCard>
          </CPageSection>

          {/* Referrals */}
          {referrals.length > 0 ? (
            <CPageSection
              title="Referrals"
              action={<Link href="/customer/referrals" className="text-xs font-semibold text-primary">View all</Link>}
            >
              <div className="space-y-2">
                {referrals.slice(0, 5).map((r) => (
                  <CPageCard key={r.id}>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-sm font-semibold">{r.referred_name || "Unknown"}</div>
                        {r.referred_phone ? <div className="text-xs text-muted-foreground">{r.referred_phone}</div> : null}
                      </div>
                      <div className="text-xs">
                        {r.commission_approved ? (
                          <span className="font-semibold text-emerald-600">₹{r.commission_amount} approved</span>
                        ) : (
                          <span className="text-muted-foreground">Pending</span>
                        )}
                      </div>
                    </div>
                  </CPageCard>
                ))}
                <Link
                  href="/customer/referrals"
                  className="flex items-center justify-center gap-1.5 rounded-2xl border border-border bg-background py-3 text-xs font-semibold text-foreground hover:bg-muted"
                >
                  <GitBranch className="size-3.5" />
                  View All Referrals
                </Link>
              </div>
            </CPageSection>
          ) : null}
        </>
      ) : null}
    </CustomerPageShell>
  );
}
