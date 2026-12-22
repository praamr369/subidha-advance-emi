"use client";

import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import QRCode from "react-qr-code";

import BusinessSetupLinks from "@/components/admin/business-setup/BusinessSetupLinks";
import { BizIdentitySyncBanner } from "@/components/admin/business-setup/design-system";
import MessagingGatewayCard from "@/components/admin/business-setup/MessagingGatewayCard";
import PaymentGatewayCard from "@/components/admin/business-setup/PaymentGatewayCard";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import FormActions from "@/components/ui/FormActions";
import PageHeader from "@/components/ui/PageHeader";
import { FormSection } from "@/components/ui/operations";
import { WorkspaceNotice } from "@/components/ui/role-workspace";
import { usePincodeAutofill } from "@/hooks/usePincodeAutofill";
import { invalidateAfterBusinessSetupMutation } from "@/lib/operational-query-invalidation";
import { clearLiveDocumentThemeCache } from "@/lib/documents/document-theme";
import { ApiError, apiFetch } from "@/lib/api";

import {
  getBusinessProfile,
  saveBusinessProfile,
  getDocumentNumberingState,
  syncBusinessIdentity,
  type BusinessProfile,
  type DocumentNumberingSequence,
  type IdentitySyncStatus,
} from "@/services/business-setup";
import { getBusinessRulePolicy } from "@/services/compliance";
import type { BusinessRulePolicyReadiness } from "@/types/compliance";

import {
  getAdminPublicBusinessProfile,
  saveAdminPublicBusinessProfile,
  type PublicBusinessProfile,
} from "@/services/public-site";

import {
  getBrandDirectProfile,
  saveBrandDirectProfile,
  type BrandDirectProfile,
} from "@/services/brand-data";

type UnifiedProfile = {
  // Formal Identity (BusinessProfile)
  legal_name: string;
  trade_name: string;
  business_code: string;
  business_type: string;
  year_of_establishment: string;
  gstin: string;
  pan_number: string;
  is_gst_registered: boolean;
  default_tax_mode: "NON_GST" | "GST";
  gst_state_code: string;
  gst_composition_scheme: boolean;
  financial_year_start_month: string;
  latitude: string;
  longitude: string;
  serviceable_radius_km: string;
  sync_tax_profile: boolean;
  cin_number: string;
  tan_number: string;
  udyam_number: string;
  enterprise_type: string;
  enterprise_name: string;
  nic_code: string;
  trade_license_number: string;
  shop_act_number: string;
  logo_url: string;

  // Authorized signatory
  authorized_signatory_name: string;
  authorized_signatory_designation: string;

  // Banking details
  bank_name: string;
  bank_account_number: string;
  bank_ifsc_code: string;
  bank_branch: string;
  upi_id: string;

  // Brand Identity (Public / Brand)
  display_name: string;
  tagline: string;
  hero_title: string;
  hero_subtitle: string;
  public_logo_url: string;

  // Contact (BusinessProfile)
  primary_email: string;
  primary_phone: string;
  alternate_phone: string;

  // Contact (Public / Brand)
  support_email: string;
  support_phone: string;
  whatsapp_phone: string;

  // Social Links
  website_url: string;
  whatsapp_link: string;
  facebook_url: string;
  instagram_url: string;
  youtube_url: string;
  justdial_url: string;

  // Formal Address (BusinessProfile)
  address_line_1: string;
  address_line_2: string;
  landmark: string;
  city: string;
  district: string;
  state: string;
  postal_code: string;
  country: string;

  // Public Address & Location (Public / Brand)
  address_text: string;
  map_url: string;
  business_hours: string;
  showroom_open_time: string;
  showroom_close_time: string;
  weekly_off_days: string[];
  delivery_slots_text: string;

  // Web Analytics & Local SEO (Public / Brand - No .env Required)
  google_analytics_id: string;
  meta_pixel_id: string;
  google_search_console_id: string;
  seo_local_area: string;
  meta_title: string;
  meta_description: string;
  meta_keywords: string;

  // Document Settings (BusinessProfile)
  invoice_prefix: string;
  receipt_prefix: string;
  default_currency_code: string;
  timezone_name: string;

  // Status
  is_active: boolean;
  is_legacy_migration: boolean;
};

const initialForm: UnifiedProfile = {
  legal_name: "", trade_name: "", business_code: "", business_type: "", year_of_establishment: "",
  gstin: "", pan_number: "",
  is_gst_registered: false, default_tax_mode: "NON_GST", gst_state_code: "", gst_composition_scheme: false, financial_year_start_month: "4",
  latitude: "", longitude: "", serviceable_radius_km: "", sync_tax_profile: false,
  cin_number: "", tan_number: "", udyam_number: "",
  enterprise_type: "", enterprise_name: "", nic_code: "",
  trade_license_number: "", shop_act_number: "", logo_url: "",
  authorized_signatory_name: "", authorized_signatory_designation: "",
  bank_name: "", bank_account_number: "", bank_ifsc_code: "", bank_branch: "", upi_id: "",
  display_name: "", tagline: "", hero_title: "", hero_subtitle: "", public_logo_url: "",
  primary_email: "", primary_phone: "", alternate_phone: "",
  support_email: "", support_phone: "", whatsapp_phone: "",
  website_url: "", whatsapp_link: "", facebook_url: "", instagram_url: "", youtube_url: "", justdial_url: "",
  address_line_1: "", address_line_2: "", landmark: "", city: "", district: "", state: "", postal_code: "", country: "India",
  address_text: "", map_url: "", business_hours: "",
  showroom_open_time: "", showroom_close_time: "", weekly_off_days: [], delivery_slots_text: "",
  google_analytics_id: "", meta_pixel_id: "", google_search_console_id: "", seo_local_area: "", meta_title: "", meta_description: "", meta_keywords: "",
  default_currency_code: "INR", timezone_name: "Asia/Kolkata",
  invoice_prefix: "", receipt_prefix: "",
  is_active: true,
  is_legacy_migration: false,
};

function toErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const parts = Object.entries(error.fieldErrors).flatMap(([key, messages]) =>
      messages.map((msg) => (key === "non_field_errors" ? msg : `${key}: ${msg}`))
    );
    if (parts.length > 0) return parts.join(" ");
    return error.readableMessage || error.message;
  }
  return error instanceof Error ? error.message : "Failed to save profile.";
}


function LogoUploadButton({ name, disabled, onUploadSuccess, onError }: { name: string; disabled: boolean; onUploadSuccess: (url: string) => void; onError: (msg: string) => void; }) {
  const [uploading, setUploading] = useState(false);
  
  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    
    try {
      setUploading(true);
      const fd = new FormData();
      fd.append("file", file);
      
      const res = await apiFetch<{ url: string }>("/admin/business-profile/logo/upload/", {
        method: "POST",
        body: fd,
      });
      
      onUploadSuccess(res.url);
    } catch (error) {
      onError(toErrorMessage(error));
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }
  
  return (
    <label htmlFor="f-uploading-uploading-direct-upload-void-h" className={`cursor-pointer text-xs font-semibold text-primary hover:underline ${uploading || disabled ? "opacity-50 pointer-events-none" : ""}`}>
      {uploading ? "Uploading..." : "Direct Upload"}
      <input type="file" accept="image/png, image/jpeg, image/svg+xml, image/webp" className="hidden" onChange={(e) => void handleFile(e)} disabled={uploading || disabled} />
    </label>
  );
}
function BusinessHoursPicker({ value, onChange, disabled }: { value: string | undefined; onChange: (val: string) => void; disabled: boolean; }) {
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const [selectedDays, setSelectedDays] = useState<string[]>([]);
  const [openTime, setOpenTime] = useState("10:00");
  const [closeTime, setCloseTime] = useState("20:00");
  const [isInitialized, setIsInitialized] = useState(false);
  
  const updateForm = (newDays: string[], open: string, close: string) => {
      let daysStr = "";
      if (newDays.length === 7) {
          daysStr = "Everyday";
      } else if (newDays.length === 6 && !newDays.includes("Sun")) {
          daysStr = "Mon-Sat";
      } else {
          daysStr = newDays.join(", ");
      }
      
      const formatTime = (time24: string) => {
          const [h, m] = time24.split(":");
          let hour = parseInt(h, 10) || 0;
          const ampm = hour >= 12 ? "PM" : "AM";
          hour = hour % 12;
          if (hour === 0) hour = 12;
          return `${hour}:${m || "00"} ${ampm}`;
      };
      
      const finalStr = newDays.length > 0 ? `${daysStr}: ${formatTime(open)} - ${formatTime(close)}` : "Closed";
      onChange(finalStr);
  };

  useEffect(() => {
      if (isInitialized) return;
      const val = value;
      if (val === undefined) return;

      if (!val) {
          const defDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
          setSelectedDays(defDays);
          setOpenTime("10:00");
          setCloseTime("20:00");
          updateForm(defDays, "10:00", "20:00");
      } else if (val === "Closed") {
          setSelectedDays([]);
      } else {
          const parts = val.split(": ");
          if (parts.length >= 2) {
              const dayPart = parts[0];
              const timePart = parts.slice(1).join(": ");
              
              let newDays: string[] = [];
              if (dayPart === "Everyday") newDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
              else if (dayPart === "Mon-Sat") newDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
              else newDays = dayPart.split(", ").map(d => d.trim()).filter(d => days.includes(d));
              
              if (newDays.length > 0) setSelectedDays(newDays);
              
              const times = timePart.split(" - ");
              if (times.length === 2) {
                  const parseAmPm = (t: string) => {
                      const match = t.match(/(\d+):(\d+)\s*(AM|PM)/i);
                      if (!match) return "10:00";
                      let h = parseInt(match[1]);
                      const m = match[2];
                      const ampm = match[3].toUpperCase();
                      if (ampm === "PM" && h < 12) h += 12;
                      if (ampm === "AM" && h === 12) h = 0;
                      return `${h.toString().padStart(2, '0')}:${m}`;
                  };
                  setOpenTime(parseAmPm(times[0]));
                  setCloseTime(parseAmPm(times[1]));
              }
          }
      }
      setIsInitialized(true);
  }, [value, isInitialized]);

  const toggleDay = (d: string) => {
      const newDays = selectedDays.includes(d) ? selectedDays.filter(x => x !== d) : [...selectedDays, d];
      const ordered = days.filter(day => newDays.includes(day));
      setSelectedDays(ordered);
      updateForm(ordered, openTime, closeTime);
  };
  
  const handleOpen = (e: ChangeEvent<HTMLInputElement>) => {
      setOpenTime(e.target.value);
      updateForm(selectedDays, e.target.value, closeTime);
  };
  
  const handleClose = (e: ChangeEvent<HTMLInputElement>) => {
      setCloseTime(e.target.value);
      updateForm(selectedDays, openTime, e.target.value);
  };

  return (
    <div className="space-y-3 rounded-xl border border-input bg-background px-3 py-2 text-sm">
      <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Business Hours</label>
      
      <div className="flex flex-wrap gap-3 mt-1">
        {days.map(d => (
          <label key={d} className="flex items-center gap-1.5 cursor-pointer select-none">
            <input type="checkbox" checked={selectedDays.includes(d)} onChange={() => toggleDay(d)} disabled={disabled} className="rounded border-input text-primary focus:ring-primary" />
            <span className="text-sm">{d}</span>
          </label>
        ))}
      </div>
      
      <div className="flex items-center gap-6 mt-3 pb-1">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground font-medium">Open</span>
          <input type="time" value={openTime} onChange={handleOpen} disabled={disabled} className="rounded-md border border-input bg-background px-2 py-1 text-sm shadow-sm" />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground font-medium">Close</span>
          <input type="time" value={closeTime} onChange={handleClose} disabled={disabled} className="rounded-md border border-input bg-background px-2 py-1 text-sm shadow-sm" />
        </div>
      </div>
      
      <div className="text-[11px] text-muted-foreground mt-2 pt-2 border-t">
        Saved as: <span className="font-medium text-foreground">{value || "Not set"}</span>
      </div>
    </div>
  );
}

function InputField({ label, name, value, onChange, disabled, placeholder, multiline = false, hint, type = "text", showUpload = false, onUploadSuccess, onError }: { label: string; name: string; value: string | number | boolean | undefined; onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void; disabled: boolean; placeholder?: string; multiline?: boolean; hint?: string; type?: string; showUpload?: boolean; onUploadSuccess?: (url: string) => void; onError?: (msg: string) => void; }) {
  const cls = "w-full rounded-xl border border-input bg-background px-3 py-2 text-sm";
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</label>
        {showUpload && <LogoUploadButton name={name} disabled={disabled} onUploadSuccess={onUploadSuccess!} onError={onError!} />}
      </div>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
      {multiline ? (
        <textarea name={name} value={String(value || "")} onChange={onChange} placeholder={placeholder} disabled={disabled} className={`${cls} min-h-[80px] resize-none`} rows={3} />
      ) : (
        <input type={type} name={name} value={String(value || "")} onChange={onChange} placeholder={placeholder} disabled={disabled} className={cls} />
      )}
    </div>
  );
}

export default function UnifiedBusinessProfilePage() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<UnifiedProfile>(initialForm);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [docSeqs, setDocSeqs] = useState<DocumentNumberingSequence[]>([]);
  const [ruleReadiness, setRuleReadiness] = useState<BusinessRulePolicyReadiness | null>(null);
  const [accountingTaxStatus, setAccountingTaxStatus] = useState<BusinessProfile["accounting_tax_status"] | null>(null);
  const [identitySyncStatus, setIdentitySyncStatus] = useState<IdentitySyncStatus | null>(null);
  const [syncingIdentity, setSyncingIdentity] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [gpsMsg, setGpsMsg] = useState<string | null>(null);

  usePincodeAutofill(form.postal_code, (option) => {
    setForm((current) => ({
      ...current,
      city: option.city || current.city,
      district: option.district || current.district,
      state: option.state || current.state,
    }));
  });

  async function loadProfiles() {
    try {
      setLoading(true);
      setMessage(null);

      const [bp, pub, brand, docState, rules] = await Promise.all([
        getBusinessProfile().catch(() => null),
        getAdminPublicBusinessProfile().catch(() => null),
        getBrandDirectProfile().catch(() => null),
        getDocumentNumberingState().catch(() => null),
        getBusinessRulePolicy().catch(() => null),
      ]);

      if (docState?.sequences) {
        setDocSeqs(docState.sequences);
      }
      if (bp?.accounting_tax_status) {
        setAccountingTaxStatus(bp.accounting_tax_status);
      }
      if (bp?.identity_sync_status) {
        setIdentitySyncStatus(bp.identity_sync_status);
      }
      if (rules) {
        setRuleReadiness(rules);
      }

      setForm({
        ...initialForm,
        // Map BP
        legal_name: bp?.legal_name || "",
        trade_name: bp?.trade_name || "",
        business_code: bp?.business_code || "",
        business_type: bp?.business_type || "",
        year_of_establishment: bp?.year_of_establishment ? String(bp.year_of_establishment) : "",
        gstin: bp?.gstin || "",
        pan_number: bp?.pan_number || "",
        is_gst_registered: Boolean(bp?.is_gst_registered),
        default_tax_mode: bp?.default_tax_mode === "GST" ? "GST" : "NON_GST",
        gst_state_code: bp?.gst_state_code || "",
        gst_composition_scheme: Boolean(bp?.gst_composition_scheme),
        financial_year_start_month: String(bp?.financial_year_start_month ?? 4),
        latitude: bp?.latitude != null ? String(bp.latitude) : "",
        longitude: bp?.longitude != null ? String(bp.longitude) : "",
        serviceable_radius_km: bp?.serviceable_radius_km != null ? String(bp.serviceable_radius_km) : "",
        sync_tax_profile: false,
        cin_number: bp?.cin_number || "",
        tan_number: bp?.tan_number || "",
        udyam_number: bp?.udyam_number || "",
        enterprise_type: bp?.enterprise_type || "",
        enterprise_name: bp?.enterprise_name || "",
        nic_code: bp?.nic_code || "",
        trade_license_number: bp?.trade_license_number || "",
        shop_act_number: bp?.shop_act_number || "",
        logo_url: bp?.logo_url || "",
        authorized_signatory_name: bp?.authorized_signatory_name || "",
        authorized_signatory_designation: bp?.authorized_signatory_designation || "",
        bank_name: bp?.bank_name || "",
        bank_account_number: bp?.bank_account_number || "",
        bank_ifsc_code: bp?.bank_ifsc_code || "",
        bank_branch: bp?.bank_branch || "",
        upi_id: bp?.upi_id || "",
        primary_email: bp?.primary_email || "",
        primary_phone: bp?.primary_phone || "",
        alternate_phone: bp?.alternate_phone || "",
        website_url: bp?.website_url || brand?.social_links?.website_url || "",
        address_line_1: bp?.address_line_1 || "",
        address_line_2: bp?.address_line_2 || "",
        landmark: bp?.landmark || "",
        city: bp?.city || "",
        district: bp?.district || "",
        state: bp?.state || "",
        postal_code: bp?.postal_code || "",
        country: bp?.country || "India",
        invoice_prefix: bp?.invoice_prefix || "",
        receipt_prefix: bp?.receipt_prefix || "",
        default_currency_code: bp?.default_currency_code || "INR",
        timezone_name: bp?.timezone_name || "Asia/Kolkata",
        is_active: bp?.is_active ?? pub?.is_active ?? true,
        is_legacy_migration: bp?.is_legacy_migration ?? false,

        // Map Public & Brand (Brand takes precedence for display strings if pub is empty)
        display_name: pub?.display_name || brand?.display_name || "",
        tagline: pub?.tagline || brand?.tagline || "",
        hero_title: pub?.hero_title || "",
        hero_subtitle: pub?.hero_subtitle || brand?.hero_subtitle || "",
        public_logo_url: pub?.public_logo_url || brand?.public_logo_url || "",
        support_email: pub?.support_email || brand?.support_email || "",
        support_phone: pub?.support_phone || brand?.support_phone || "",
        whatsapp_phone: pub?.whatsapp_phone || brand?.whatsapp_phone || "",
        whatsapp_link: pub?.whatsapp_link || brand?.social_links?.whatsapp_url || "",
        facebook_url: pub?.facebook_url || brand?.social_links?.facebook_url || "",
        instagram_url: pub?.instagram_url || brand?.social_links?.instagram_url || "",
        youtube_url: pub?.youtube_url || brand?.social_links?.youtube_url || "",
        justdial_url: brand?.social_links?.justdial_url || "",
        address_text: pub?.address_text || brand?.address_text || "",
        map_url: pub?.map_url || brand?.map_url || "",
        business_hours: pub?.business_hours || brand?.business_hours || "",
        showroom_open_time: pub?.showroom_open_time ? String(pub.showroom_open_time).slice(0, 5) : "",
        showroom_close_time: pub?.showroom_close_time ? String(pub.showroom_close_time).slice(0, 5) : "",
        weekly_off_days: Array.isArray(pub?.weekly_off_days) ? pub.weekly_off_days : [],
        delivery_slots_text: Array.isArray(pub?.delivery_slots) ? pub.delivery_slots.join("\n") : "",

        // Web Analytics & Local SEO
        google_analytics_id: pub?.google_analytics_id || "",
        meta_pixel_id: pub?.meta_pixel_id || "",
        google_search_console_id: pub?.google_search_console_id || "",
        seo_local_area: pub?.seo_local_area || "",
        meta_title: pub?.meta_title || "",
        meta_description: pub?.meta_description || "",
        meta_keywords: pub?.meta_keywords || "",
      });
    } catch (error) {
      setMessage({ text: toErrorMessage(error), type: "error" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadProfiles();
  }, []);

  function handleChange(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
    const { name, value, type } = event.target;
    setForm((current) => ({
      ...current,
      [name]: type === "checkbox" ? (event.target as HTMLInputElement).checked : value,
    }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);

    try {
      // 1. Business Profile Payload
      const bpPayload: Partial<BusinessProfile> = {
        legal_name: form.legal_name,
        trade_name: form.trade_name,
        business_code: form.business_code,
        business_type: form.business_type || undefined,
        year_of_establishment: form.year_of_establishment ? Number(form.year_of_establishment) : undefined,
        gstin: form.gstin,
        pan_number: form.pan_number,
        cin_number: form.cin_number,
        tan_number: form.tan_number,
        udyam_number: form.udyam_number,
        enterprise_type: (form.enterprise_type || "") as BusinessProfile["enterprise_type"],
        enterprise_name: form.enterprise_name,
        nic_code: form.nic_code,
        trade_license_number: form.trade_license_number,
        shop_act_number: form.shop_act_number,
        authorized_signatory_name: form.authorized_signatory_name,
        authorized_signatory_designation: form.authorized_signatory_designation,
        bank_name: form.bank_name,
        bank_account_number: form.bank_account_number,
        bank_ifsc_code: form.bank_ifsc_code,
        bank_branch: form.bank_branch,
        upi_id: form.upi_id,
        primary_email: form.primary_email,
        primary_phone: form.primary_phone,
        alternate_phone: form.alternate_phone,
        website_url: form.website_url,
        address_line_1: form.address_line_1,
        address_line_2: form.address_line_2,
        landmark: form.landmark,
        city: form.city,
        district: form.district,
        state: form.state,
        postal_code: form.postal_code,
        country: form.country,
        invoice_prefix: form.invoice_prefix,
        receipt_prefix: form.receipt_prefix,
        default_currency_code: form.default_currency_code,
        timezone_name: form.timezone_name,
        logo_url: form.logo_url,
        is_active: form.is_active,
        is_legacy_migration: form.is_legacy_migration,
        is_gst_registered: Boolean(form.is_gst_registered),
        default_tax_mode: form.default_tax_mode,
        gst_state_code: form.gst_state_code.trim(),
        gst_composition_scheme: Boolean(form.gst_composition_scheme && form.is_gst_registered),
        financial_year_start_month: Math.min(12, Math.max(1, Number(form.financial_year_start_month) || 4)),
        latitude: form.latitude.trim() ? Number(form.latitude) : null,
        longitude: form.longitude.trim() ? Number(form.longitude) : null,
        serviceable_radius_km: form.serviceable_radius_km.trim() ? Number(form.serviceable_radius_km) : null,
        sync_tax_profile: Boolean(form.sync_tax_profile),
      };

      // 2. Public Profile Payload
      const pubPayload: Partial<PublicBusinessProfile> = {
        display_name: form.display_name,
        tagline: form.tagline,
        hero_title: form.hero_title,
        hero_subtitle: form.hero_subtitle,
        support_phone: form.support_phone,
        support_email: form.support_email,
        whatsapp_phone: form.whatsapp_phone,
        whatsapp_link: form.whatsapp_link,
        facebook_url: form.facebook_url,
        instagram_url: form.instagram_url,
        youtube_url: form.youtube_url,
        address_text: form.address_text,
        map_url: form.map_url,
        business_hours: form.business_hours,
        showroom_open_time: form.showroom_open_time.trim() ? `${form.showroom_open_time.trim()}:00` : null,
        showroom_close_time: form.showroom_close_time.trim() ? `${form.showroom_close_time.trim()}:00` : null,
        weekly_off_days: form.weekly_off_days,
        delivery_slots: form.delivery_slots_text
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        public_logo_url: form.public_logo_url,
        google_analytics_id: form.google_analytics_id,
        meta_pixel_id: form.meta_pixel_id,
        google_search_console_id: form.google_search_console_id,
        seo_local_area: form.seo_local_area,
        meta_title: form.meta_title,
        meta_description: form.meta_description,
        meta_keywords: form.meta_keywords,
        is_active: form.is_active,
      };

      // 3. Brand Data Payload
      const brandPayload: Partial<BrandDirectProfile & BrandDirectProfile["social_links"]> = {
        display_name: form.display_name,
        tagline: form.tagline,
        hero_subtitle: form.hero_subtitle,
        support_phone: form.support_phone,
        whatsapp_phone: form.whatsapp_phone,
        support_email: form.support_email,
        address_text: form.address_text,
        business_hours: form.business_hours,
        map_url: form.map_url,
        public_logo_url: form.public_logo_url,
        facebook_url: form.facebook_url,
        instagram_url: form.instagram_url,
        youtube_url: form.youtube_url,
        justdial_url: form.justdial_url,
        website_url: form.website_url,
        whatsapp_url: form.whatsapp_link, // Mapped field
      };

      const [bpResult, pubResult, brandResult] = await Promise.allSettled([
        saveBusinessProfile(bpPayload),
        saveAdminPublicBusinessProfile(pubPayload),
        saveBrandDirectProfile(brandPayload),
      ]);
      if (bpResult.status === "rejected") {
        throw bpResult.reason;
      }
      const savedBp = bpResult.value;
      if (savedBp?.accounting_tax_status) {
        setAccountingTaxStatus(savedBp.accounting_tax_status);
      }
      if (savedBp?.identity_sync_status) {
        setIdentitySyncStatus(savedBp.identity_sync_status);
      }
      setForm((prev) => ({ ...prev, sync_tax_profile: false }));

      const partialErrors: string[] = [];
      if (pubResult.status === "rejected") {
        partialErrors.push(`Public Profile: ${toErrorMessage(pubResult.reason)}`);
      }
      if (brandResult.status === "rejected") {
        partialErrors.push(`Brand Data: ${toErrorMessage(brandResult.reason)}`);
      }

      clearLiveDocumentThemeCache();
      if (partialErrors.length > 0) {
        setMessage({
          text: `Business Profile saved, but some sections failed: ${partialErrors.join(" | ")}`,
          type: "error",
        });
      } else {
        setMessage({
          text: savedBp?.accounting_tax_status?.synced
            ? "Unified business profile saved and tax posture synced to live Accounting."
            : "Unified business and brand profile saved successfully.",
          type: "success",
        });
      }
      await invalidateAfterBusinessSetupMutation(queryClient);
    } catch (error) {
      setMessage({ text: toErrorMessage(error), type: "error" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Business & Brand Setup"
        description="Unified workbench for your formal business identity, public site copy, and brand social data."
      />
      <BusinessSetupLinks />

      <BizIdentitySyncBanner
        status={identitySyncStatus}
        syncing={syncingIdentity || loading || saving}
        onSync={async () => {
          setSyncingIdentity(true);
          setMessage(null);
          try {
            const res = await syncBusinessIdentity({ target: "all", overwrite: false });
            setIdentitySyncStatus(res.identity_sync_status);
            setMessage({ text: res.message, type: "success" });
            await loadProfiles();
          } catch (err) {
            setMessage({ text: toErrorMessage(err), type: "error" });
          } finally {
            setSyncingIdentity(false);
          }
        }}
      />

      {loading ? <LoadingBlock label="Loading unified profile..." /> : null}

      {message ? (
        <div className={`rounded-xl border p-4 text-sm shadow-sm ${message.type === "error" ? "border-destructive/40 bg-destructive/10 text-destructive" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
          {message.text}
        </div>
      ) : null}

      {!loading && (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-6">
          <section className="grid gap-5 lg:grid-cols-2">
            <FormSection title="Legal Identity" description="Statutory identifiers, legal name, and formal registration details printed on invoices and letterheads.">
              <div className="text-base font-semibold text-foreground">Business Name & Type</div>
              <div className="mt-4 grid gap-4">
                <InputField label="Legal Name" name="legal_name" value={form.legal_name as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., Subidha Furniture Private Limited" hint="Full registered legal name as per MCA / partnership deed / proprietorship." />
                <InputField label="Trade Name / Brand Name" name="trade_name" value={form.trade_name as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., Subidha Furniture" hint="The name you operate under (may differ from legal name)." />
                <div className="space-y-1">
                  <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Business Type</label>
                  <select id="f-uploading-uploading-direct-upload-void-h" name="business_type" value={form.business_type} onChange={(e) => setForm(c => ({ ...c, business_type: e.target.value }))} disabled={loading || saving}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm">
                    <option value="">— Select type —</option>
                    <option value="SOLE_PROPRIETORSHIP">Sole Proprietorship</option>
                    <option value="PARTNERSHIP">Partnership Firm</option>
                    <option value="LLP">Limited Liability Partnership (LLP)</option>
                    <option value="PRIVATE_LIMITED">Private Limited Company</option>
                    <option value="OPC">One Person Company (OPC)</option>
                    <option value="PUBLIC_LIMITED">Public Limited Company</option>
                    <option value="HUF">Hindu Undivided Family (HUF)</option>
                  </select>
                </div>
                <InputField label="Year of Establishment" name="year_of_establishment" value={form.year_of_establishment as string | undefined} onChange={handleChange} disabled={loading || saving} type="number" placeholder="E.g., 2015" hint="Year your business was founded. Printed on letterheads." />
              </div>

              <div className="mt-6 text-base font-semibold text-foreground">GST & Income Tax</div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <InputField label="GSTIN" name="gstin" value={form.gstin as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., 27AABCU9603R1ZX" hint="15-digit GST Identification Number." />
                <InputField label="PAN Number" name="pan_number" value={form.pan_number as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., AABCU9603R" hint="10-digit Permanent Account Number." />
                <InputField label="TAN Number" name="tan_number" value={form.tan_number as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., ABCD12345E" hint="Tax Deduction Account Number — needed if you deduct TDS." />
                <InputField label="CIN Number" name="cin_number" value={form.cin_number as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., U36100MH2020PTC123456" hint="Company Identification Number (Pvt Ltd / LLP only)." />
              </div>

              <div className="mt-6 text-base font-semibold text-foreground">Other Registrations</div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <InputField label="Udyam / MSME Number" name="udyam_number" value={form.udyam_number as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="UDYAM-MH-00-0000000" hint="MSME registration under Udyam scheme. Helps in priority lending and govt tenders." />
                <div className="space-y-1">
                  <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">MSME Category</label>
                  <select
                    name="enterprise_type"
                    value={form.enterprise_type}
                    onChange={(e) => setForm((c) => ({ ...c, enterprise_type: e.target.value }))}
                    disabled={loading || saving}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                  >
                    <option value="">— Not declared —</option>
                    <option value="MICRO">Micro Enterprise</option>
                    <option value="SMALL">Small Enterprise</option>
                    <option value="MEDIUM">Medium Enterprise</option>
                  </select>
                </div>
                <InputField label="MSME Registered Enterprise Name" name="enterprise_name" value={form.enterprise_name as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="Name as printed on Udyam certificate" />
                <InputField label="NIC Activity Code" name="nic_code" value={form.nic_code as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="e.g. 47591" hint="NIC code declared on Udyam registration." />
                <InputField label="Trade License Number" name="trade_license_number" value={form.trade_license_number as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="Municipal trade license no." hint="Issued by local municipal authority for your shop or showroom." />
                <InputField label="Shop & Establishment No." name="shop_act_number" value={form.shop_act_number as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="Shops Act reg. number" hint="State Labour Dept registration (Shops & Establishments Act)." />
                <InputField label="Internal Business Code" name="business_code" value={form.business_code as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., SFP-001" hint="Internal reference code used within this system." />
              </div>
            </FormSection>

            <FormSection title="Brand & Public Display" description="Public-facing business name, tagline, and copy shown on your website and receipts.">
              <div className="text-base font-semibold text-foreground">Brand Assets</div>
              <div className="mt-4 grid gap-4">
                <InputField label="Display Name (Brand Name)" name="display_name" value={form.display_name as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., Subidha Furniture" />
                <InputField label="Tagline" name="tagline" value={form.tagline as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="Quality furniture for every home" />
                <InputField label="Hero Title" name="hero_title" value={form.hero_title as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="Welcome to Subidha" hint="Used on the public site homepage" />
                <InputField label="Short Description / Hero Subtitle" name="hero_subtitle" value={form.hero_subtitle as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="Brief description shown on homepage or receipts." multiline />
                <InputField label="Document Logo URL" name="logo_url" value={form.logo_url as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="https://... (For invoices)" hint="Logo used on formal documents" showUpload onUploadSuccess={(url) => setForm(c => ({...c, logo_url: url}))} onError={(msg) => setMessage({text: msg, type: "error"})} />
                <InputField label="Public Logo URL" name="public_logo_url" value={form.public_logo_url as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="https://... (For website)" hint="Direct link to your logo image (PNG/SVG)" showUpload onUploadSuccess={(url) => setForm(c => ({...c, public_logo_url: url}))} onError={(msg) => setMessage({text: msg, type: "error"})} />
              </div>

              <div className="mt-8 text-base font-semibold text-foreground">Public Storefront QR Code</div>
              <div className="mt-4 flex flex-col items-center justify-center space-y-4 rounded-xl border border-input bg-muted/20 p-6">
                <div className="rounded-xl bg-white p-4 shadow-sm">
                  <QRCode value={typeof window !== "undefined" ? window.location.origin : "https://example.com"} size={160} />
                </div>
                <div className="text-center">
                  <p className="text-sm font-medium text-foreground">Scan to visit the public home page</p>
                  <p className="text-xs text-muted-foreground mt-1">This QR code directs customers to the root (/) of your website.</p>
                </div>
              </div>
            </FormSection>
          </section>

          <section className="grid gap-5 lg:grid-cols-2">
            <FormSection title="Contact & Social Presence" description="Primary operational contacts and public social links.">
              <div className="text-base font-semibold text-foreground">Phones & Emails</div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <InputField label="Primary Email (Ops)" name="primary_email" value={form.primary_email as string | undefined} onChange={handleChange} disabled={loading || saving} type="email" />
                <InputField label="Support Email (Public)" name="support_email" value={form.support_email as string | undefined} onChange={handleChange} disabled={loading || saving} type="email" />
                <InputField label="Primary Phone (Ops & Public)" name="primary_phone" value={form.primary_phone as string | undefined} onChange={handleChange} disabled={loading || saving} type="tel" hint="Primary mobile/call number shown on invoices and public site" />
                <InputField label="Support Phone (Public / Landline)" name="support_phone" value={form.support_phone as string | undefined} onChange={handleChange} disabled={loading || saving} type="tel" hint="Public support / landline number shown alongside Primary Phone" />
                <InputField label="WhatsApp Phone" name="whatsapp_phone" value={form.whatsapp_phone as string | undefined} onChange={handleChange} disabled={loading || saving} type="tel" hint="10 digit number" />
                <InputField label="Alternate Phone" name="alternate_phone" value={form.alternate_phone as string | undefined} onChange={handleChange} disabled={loading || saving} type="tel" hint="Secondary landline or mobile contact" />
              </div>

              <div className="mt-6 text-base font-semibold text-foreground">Social Links</div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <InputField label="Website URL" name="website_url" value={form.website_url as string | undefined} onChange={handleChange} disabled={loading || saving} hint="Auto-loaded from your saved brand data. Saved to both business profile and public site." />
                <InputField label="WhatsApp Link" name="whatsapp_link" value={form.whatsapp_link as string | undefined} onChange={handleChange} disabled={loading || saving} hint="https://wa.me/..." />
                <InputField label="Facebook URL" name="facebook_url" value={form.facebook_url as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                <InputField label="Instagram URL" name="instagram_url" value={form.instagram_url as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                <InputField label="YouTube URL" name="youtube_url" value={form.youtube_url as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                <InputField label="Justdial URL" name="justdial_url" value={form.justdial_url as string | undefined} onChange={handleChange} disabled={loading || saving}  />
              </div>
            </FormSection>

            <FormSection title="Address & Location" description="Formal billing address and public business hours.">
              <div className="text-base font-semibold text-foreground">Formal Address (Billing)</div>
              <div className="mt-4 grid gap-4">
                <InputField label="Address Line 1" name="address_line_1" value={form.address_line_1 as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                <InputField label="Address Line 2" name="address_line_2" value={form.address_line_2 as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                <div className="grid gap-4 md:grid-cols-2">
                  <InputField label="Postal PIN Code" name="postal_code" value={form.postal_code as string | undefined} onChange={handleChange} disabled={loading || saving} hint="6-digit PIN auto-fills city, district & state" placeholder="e.g. 713301" />
                  <InputField label="City" name="city" value={form.city as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                  <InputField label="District" name="district" value={form.district as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                  <InputField label="State" name="state" value={form.state as string | undefined} onChange={handleChange} disabled={loading || saving}  />
                </div>
              </div>

              <div className="mt-6 text-base font-semibold text-foreground">Public Location Info</div>
              <div className="mt-4 grid gap-4">
                <InputField label="Public Address Text" name="address_text" value={form.address_text as string | undefined} onChange={handleChange} disabled={loading || saving} multiline hint="Readable address for the website" />
                <BusinessHoursPicker value={form.business_hours as string | undefined} onChange={(val) => setForm(c => ({...c, business_hours: val}))} disabled={loading || saving} />
                <InputField label="Google Maps URL" name="map_url" value={form.map_url as string | undefined} onChange={handleChange} disabled={loading || saving} hint="Paste the Share link from Google Maps" />
              </div>
            </FormSection>
          </section>

          <section className="grid gap-5 lg:grid-cols-2">
            <FormSection title="Authorized Signatory" description="Name and designation printed at the signature block on invoices, agreements, and legal documents.">
              <div className="mt-2 grid gap-4">
                <InputField label="Signatory Full Name" name="authorized_signatory_name" value={form.authorized_signatory_name as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., Ravi Kumar" hint="Full name as it should appear on the signature line." />
                <InputField label="Designation" name="authorized_signatory_designation" value={form.authorized_signatory_designation as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., Proprietor / Director / Partner" hint="Title shown below the signature on documents." />
              </div>
            </FormSection>

            <FormSection title="Banking Details" description="Printed on B2B invoices for NEFT / RTGS payments and on receipts for UPI QR.">
              <div className="mt-2 grid gap-4">
                <InputField label="Bank Name" name="bank_name" value={form.bank_name as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., State Bank of India" />
                <div className="grid gap-4 md:grid-cols-2">
                  <InputField label="Account Number" name="bank_account_number" value={form.bank_account_number as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="Account number" />
                  <InputField label="IFSC Code" name="bank_ifsc_code" value={form.bank_ifsc_code as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., SBIN0001234" hint="11-character IFSC code." />
                </div>
                <InputField label="Branch Name" name="bank_branch" value={form.bank_branch as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., Andheri West, Mumbai" />
                <InputField label="UPI ID" name="upi_id" value={form.upi_id as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="E.g., subidha@upi or 9876543210@ybl" hint="Used for QR code on receipts. Most customers pay via UPI." />
              </div>
            </FormSection>
          </section>

          <section className="grid gap-5 lg:grid-cols-2">
            <FormSection
              title="Web Analytics & Search Console"
              description="Configure Google Analytics 4 and Google Search Console directly in the web UI without editing .env or redeploying."
            >
              <div className="text-base font-semibold text-foreground">Google Free Analytics & Verification</div>
              <div className="mt-4 grid gap-4">
                <InputField
                  label="Google Analytics 4 Measurement ID"
                  name="google_analytics_id"
                  value={form.google_analytics_id as string | undefined}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="G-XXXXXXXXXX"
                  hint="Your GA4 Measurement ID (starts with G-). Automatically activates Google Analytics visitor tracking, realtime stats, and bot/crawler filters on all public pages."
                />
                <InputField
                  label="Meta (Facebook) Pixel ID"
                  name="meta_pixel_id"
                  value={form.meta_pixel_id as string | undefined}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="e.g. 123456789012345"
                  hint="Your Meta / Facebook Pixel ID. Enables Facebook and Instagram ad campaign conversion tracking for leads, product views, and registrations."
                />
                <InputField
                  label="Google Search Console Verification Token"
                  name="google_search_console_id"
                  value={form.google_search_console_id as string | undefined}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="e.g. google-site-verification token or code"
                  hint="HTML tag verification code from Google Search Console. Auto-injects the verification meta tag without needing to upload any html file."
                />
              </div>
              <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50/60 p-3 text-xs text-blue-900">
                <span className="font-semibold">Zero Deployment Overhead:</span> Saving here instantly enables real-time visitor tracking and Google site indexing. No developer or Vercel rebuild required.
              </div>
            </FormSection>

            <FormSection
              title="Local SEO & Search Engine Ranking"
              description="Control how your store appears on Google Search in Asansol, Raniganj, and surrounding areas."
            >
              <div className="text-base font-semibold text-foreground">Search Engine Optimization</div>
              <div className="mt-4 grid gap-4">
                <InputField
                  label="Target Local Service Areas"
                  name="seo_local_area"
                  value={form.seo_local_area as string | undefined}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="Asansol, Raniganj, Durgapur, Kulti, Jamuria, West Bengal"
                  hint="Local cities and regions served. Enriches Google structured data (LocalBusiness schema) for top local search ranking."
                />
                <InputField
                  label="Default SEO Meta Title"
                  name="meta_title"
                  value={form.meta_title as string | undefined}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="Subidha Furniture | Best Furniture & SFEMI in Asansol"
                  hint="Custom browser page title for Google Search results (recommended length: 50-60 characters)."
                />
                <InputField
                  label="Default SEO Meta Description"
                  name="meta_description"
                  value={form.meta_description as string | undefined}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="Shop premium home & office furniture in Asansol & Raniganj. SFEMI flexible plans, direct sales, and fast delivery."
                  multiline
                  hint="Meta description shown under your store link in Google search results (recommended length: 140-160 characters)."
                />
                <InputField
                  label="Target SEO Keywords"
                  name="meta_keywords"
                  value={form.meta_keywords as string | undefined}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="furniture store asansol, buy bed online raniganj, sfemi monthly emi furniture, wardrobe asansol"
                  hint="Comma-separated keywords for search engine indexers."
                />
              </div>
            </FormSection>
          </section>

          <section className="grid gap-5">
            <FormSection
              title="Structured Showroom Hours, Weekly Off & Delivery Slots"
              description="Structured timings used for delivery scheduling and public showroom availability."
            >
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Daily Open Time</label>
                  <input
                    type="time"
                    value={form.showroom_open_time}
                    onChange={(e) => setForm((prev) => ({ ...prev, showroom_open_time: e.target.value }))}
                    disabled={loading || saving}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Daily Close Time</label>
                  <input
                    type="time"
                    value={form.showroom_close_time}
                    onChange={(e) => setForm((prev) => ({ ...prev, showroom_close_time: e.target.value }))}
                    disabled={loading || saving}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="mt-4">
                <div className="mb-2 text-xs font-semibold text-muted-foreground">Weekly Off Day(s)</div>
                <div className="flex flex-wrap gap-2">
                  {["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"].map((day) => {
                    const checked = form.weekly_off_days.includes(day);
                    return (
                      <label
                        key={day}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                          checked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="sr-only"
                          checked={checked}
                          onChange={(e) =>
                            setForm((prev) => ({
                              ...prev,
                              weekly_off_days: e.target.checked
                                ? [...prev.weekly_off_days, day]
                                : prev.weekly_off_days.filter((d) => d !== day),
                            }))
                          }
                        />
                        {day.slice(0, 3)}
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="mt-4">
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                  Delivery Slot Windows (one slot per line)
                </label>
                <textarea
                  rows={3}
                  value={form.delivery_slots_text}
                  onChange={(e) => setForm((prev) => ({ ...prev, delivery_slots_text: e.target.value }))}
                  disabled={loading || saving}
                  placeholder={"10:00 AM - 1:00 PM\n2:00 PM - 5:00 PM\n5:00 PM - 8:00 PM"}
                  className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                />
              </div>
            </FormSection>
            <PaymentGatewayCard />
            <MessagingGatewayCard />
          </section>

          <section className="grid gap-5 lg:grid-cols-2">
            <FormSection title="Document settings" description="Document numbering sequences and operational configuration.">
              <div className="flex items-center justify-between">
                <div className="text-base font-semibold text-foreground">Document Numbering</div>
                <a href="/admin/settings/business-setup/document-numbering" className="text-xs font-semibold text-primary hover:underline">
                  Manage sequences →
                </a>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Prefix and counter are managed in Document Numbering. Shown here as read-only for reference.
              </p>
              {docSeqs.length === 0 ? (
                <div className="mt-3 rounded-xl border border-input bg-muted/40 px-3 py-3 text-xs text-muted-foreground">
                  No document sequences configured yet.{" "}
                  <a href="/admin/settings/business-setup/document-numbering" className="font-semibold text-primary hover:underline">Set up Document Numbering →</a>
                </div>
              ) : (
                <div className="ops-table-scroll mt-3 max-w-full overflow-x-auto rounded-xl border border-input">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold text-muted-foreground">Document type</th>
                        <th className="px-3 py-2 text-left font-semibold text-muted-foreground">Prefix</th>
                        <th className="px-3 py-2 text-left font-semibold text-muted-foreground">Next number</th>
                        <th className="px-3 py-2 text-left font-semibold text-muted-foreground">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {docSeqs
                        .map((s) => (
                          <tr key={s.key} className="bg-background hover:bg-muted/30">
                            <td className="px-3 py-2 font-medium text-foreground">{s.name}</td>
                            <td className="px-3 py-2 font-mono text-foreground">{s.prefix || "—"}</td>
                            <td className="px-3 py-2 text-muted-foreground">{s.next_number_preview ?? s.next_number}</td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                s.status === "ready" ? "bg-emerald-100 text-emerald-800" :
                                s.status === "needs_setup" ? "bg-amber-100 text-amber-800" :
                                "bg-red-100 text-red-800"
                              }`}>
                                {s.status === "ready" ? "Ready" : s.status === "needs_setup" ? "Needs setup" : s.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="mt-6 text-base font-semibold text-foreground">Legacy Fallback Prefixes & Locale</div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <InputField label="Default Invoice Prefix" name="invoice_prefix" value={form.invoice_prefix as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="e.g. INV" hint="Fallback invoice prefix stored on BusinessProfile." />
                <InputField label="Default Receipt Prefix" name="receipt_prefix" value={form.receipt_prefix as string | undefined} onChange={handleChange} disabled={loading || saving} placeholder="e.g. RCPT" hint="Fallback receipt prefix stored on BusinessProfile." />
                <InputField label="Currency Code" name="default_currency_code" value={form.default_currency_code as string | undefined} onChange={handleChange} disabled={loading || saving} hint="ISO 4217 code. Default: INR." />
                <InputField label="Timezone" name="timezone_name" value={form.timezone_name as string | undefined} onChange={handleChange} disabled={loading || saving} hint="Default: Asia/Kolkata." />
              </div>
              <div className="mt-4 flex flex-col gap-3">
                <label className="flex items-center gap-3 rounded-xl border border-input bg-background px-3 py-2 text-sm">
                  <input type="checkbox" name="is_active" checked={Boolean(form.is_active)} onChange={handleChange} disabled={loading || saving} />
                  Active business profile
                </label>
                <label className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
                  <input type="checkbox" name="is_legacy_migration" checked={Boolean(form.is_legacy_migration)} onChange={handleChange} disabled={loading || saving} />
                  <div className="flex flex-col">
                    <span className="font-semibold">This is an existing business with legacy data</span>
                    <span className="text-xs text-blue-800">Checking this requires you to explicitly import Legacy Outstandings and Opening Stock before the system is marked as ready for production.</span>
                  </div>
                </label>
              </div>
            </FormSection>

            <FormSection
              title="Indian GST Tax Posture & Financial Year (Hybrid Sync)"
              description="Configure GST registration, state code, composition scheme, and FY start month. Live accounting tax posture only updates when you explicitly tick Sync."
            >
              {accountingTaxStatus ? (
                <div
                  className={`mb-4 rounded-xl border px-3 py-2.5 text-xs ${
                    accountingTaxStatus.in_sync
                      ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200"
                      : "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
                  }`}
                >
                  <span className="font-semibold">
                    {accountingTaxStatus.in_sync ? "In Sync with Accounting:" : "Out of Sync with Accounting:"}
                  </span>{" "}
                  Live billing uses <span className="font-mono font-bold">{accountingTaxStatus.accounting_mode}</span>
                  {accountingTaxStatus.accounting_gstin ? ` (GSTIN: ${accountingTaxStatus.accounting_gstin})` : ""}. Profile setting maps to{" "}
                  <span className="font-mono font-bold">{accountingTaxStatus.desired_mode}</span>.
                </div>
              ) : null}

              <div className="grid gap-4 md:grid-cols-2">
                <label className="flex items-center gap-3 rounded-xl border border-input bg-background px-3 py-2.5 text-sm">
                  <input
                    type="checkbox"
                    name="is_gst_registered"
                    checked={Boolean(form.is_gst_registered)}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        is_gst_registered: e.target.checked,
                        gst_composition_scheme: e.target.checked ? prev.gst_composition_scheme : false,
                      }))
                    }
                    disabled={loading || saving}
                  />
                  <span className="font-medium">GST Registered Business</span>
                </label>

                <label className="flex items-center gap-3 rounded-xl border border-input bg-background px-3 py-2.5 text-sm">
                  <input
                    type="checkbox"
                    name="gst_composition_scheme"
                    checked={Boolean(form.gst_composition_scheme)}
                    onChange={handleChange}
                    disabled={loading || saving || !form.is_gst_registered}
                  />
                  <span className="font-medium">GST Composition Scheme</span>
                </label>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Default Tax Mode</label>
                  <select
                    name="default_tax_mode"
                    value={form.default_tax_mode}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, default_tax_mode: e.target.value === "GST" ? "GST" : "NON_GST" }))
                    }
                    disabled={loading || saving}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                  >
                    <option value="NON_GST">Non-GST (Retail / Commercial Bills)</option>
                    <option value="GST">GST (Tax Invoices)</option>
                  </select>
                </div>

                <InputField
                  label="GST State Code (2-digit)"
                  name="gst_state_code"
                  value={form.gst_state_code}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="e.g. 19 (West Bengal)"
                  hint="Auto-derived from GSTIN first 2 digits if left blank."
                />

                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Financial Year Start Month</label>
                  <select
                    name="financial_year_start_month"
                    value={form.financial_year_start_month}
                    onChange={(e) => setForm((prev) => ({ ...prev, financial_year_start_month: e.target.value }))}
                    disabled={loading || saving}
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                  >
                    {[
                      ["1", "January"], ["2", "February"], ["3", "March"], ["4", "April (India Standard)"],
                      ["5", "May"], ["6", "June"], ["7", "July"], ["8", "August"],
                      ["9", "September"], ["10", "October"], ["11", "November"], ["12", "December"],
                    ].map(([val, label]) => (
                      <option key={val} value={val}>{label}</option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="mt-4 flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50/70 px-3 py-2.5 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                <input
                  type="checkbox"
                  name="sync_tax_profile"
                  checked={Boolean(form.sync_tax_profile)}
                  onChange={handleChange}
                  disabled={loading || saving}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-semibold">Sync this tax posture to live Accounting (BusinessTaxProfile) on Save</span>
                  <span className="block text-xs opacity-80">
                    Leave unchecked for zero impact on live invoices. Check only when you intentionally want live billing to switch GST mode.
                  </span>
                </span>
              </label>
            </FormSection>

            <FormSection
              title="Showroom GPS Pin & Delivery Radius (Admin Only)"
              description="Private admin-only coordinates used for distance checks and delivery radius rules. Never shown on the public website."
            >
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={loading || saving || gpsBusy}
                  onClick={() => {
                    setGpsMsg(null);
                    if (typeof navigator === "undefined" || !navigator.geolocation) {
                      setGpsMsg("GPS geolocation is not supported on this device/browser.");
                      return;
                    }
                    setGpsBusy(true);
                    navigator.geolocation.getCurrentPosition(
                      (pos) => {
                        const lat = pos.coords.latitude.toFixed(6);
                        const lng = pos.coords.longitude.toFixed(6);
                        setForm((prev) => ({ ...prev, latitude: lat, longitude: lng }));
                        setGpsMsg(`Captured showroom pin: ${lat}, ${lng} (±${Math.round(pos.coords.accuracy || 0)}m). Click Save to persist.`);
                        setGpsBusy(false);
                      },
                      () => {
                        setGpsMsg("Unable to capture GPS location. Check browser location permission.");
                        setGpsBusy(false);
                      },
                      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
                    );
                  }}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2 text-xs font-bold text-primary hover:bg-primary/15 disabled:opacity-50"
                >
                  {gpsBusy ? "Detecting GPS..." : "Tag Current Showroom Location (GPS)"}
                </button>
                {form.latitude.trim() && form.longitude.trim() ? (
                  <a
                    href={`https://www.google.com/maps?q=${encodeURIComponent(form.latitude.trim())},${encodeURIComponent(form.longitude.trim())}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-semibold text-primary underline"
                  >
                    Preview Pin on Map →
                  </a>
                ) : null}
              </div>
              {gpsMsg ? <p className="mb-3 text-xs font-medium text-muted-foreground">{gpsMsg}</p> : null}
              <div className="grid gap-4 md:grid-cols-3">
                <InputField
                  label="Showroom Latitude"
                  name="latitude"
                  value={form.latitude}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="e.g. 23.688912"
                />
                <InputField
                  label="Showroom Longitude"
                  name="longitude"
                  value={form.longitude}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="e.g. 86.966123"
                />
                <InputField
                  label="Serviceable Radius (km)"
                  name="serviceable_radius_km"
                  value={form.serviceable_radius_km}
                  onChange={handleChange}
                  disabled={loading || saving}
                  placeholder="e.g. 50"
                />
              </div>
            </FormSection>

            <FormSection
              title="Rent, Lease & Business Rules Posture"
              description="Live active business lines, security deposit / monthly yield defaults, and statutory contract rules."
            >
              {ruleReadiness ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    {[
                      { label: "SFEMI Advance EMI", on: ruleReadiness.policy.sfemi_enabled !== false },
                      { label: "Direct Sale", on: ruleReadiness.policy.direct_sale_enabled !== false },
                      { label: "Furniture Rent", on: ruleReadiness.policy.rent_enabled !== false },
                      { label: "Furniture Lease", on: ruleReadiness.policy.lease_enabled !== false },
                    ].map((line) => (
                      <span
                        key={line.label}
                        className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${
                          line.on
                            ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                            : "border-border bg-muted text-muted-foreground"
                        }`}
                      >
                        {line.on ? "✓" : "○"} {line.label}
                      </span>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl border border-border bg-muted/30 p-3">
                      <div className="text-muted-foreground">Rent/Lease Deposit Range</div>
                      <div className="mt-1 font-semibold text-foreground">
                        {ruleReadiness.policy.rent_min_security_deposit_percent ?? "20.00"}% – {ruleReadiness.policy.rent_max_security_deposit_percent ?? "30.00"}% (Default {ruleReadiness.policy.rent_default_security_deposit_percent ?? "20.00"}%)
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/30 p-3">
                      <div className="text-muted-foreground">Default Monthly Yield</div>
                      <div className="mt-1 font-semibold text-foreground">
                        {ruleReadiness.policy.rent_default_monthly_yield_percent ?? "5.00"}% / month
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/30 p-3">
                      <div className="text-muted-foreground">Arrears Cutoff & Closure Notice</div>
                      <div className="mt-1 font-semibold text-foreground">
                        {ruleReadiness.policy.rent_lease_arrears_cutoff_days ?? 45}d cutoff · {ruleReadiness.policy.rent_lease_closure_notice_days ?? 30}d notice
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/30 p-3">
                      <div className="text-muted-foreground">Lease Tenure & Refund SLA</div>
                      <div className="mt-1 font-semibold text-foreground">
                        {ruleReadiness.policy.lease_min_tenure_months ?? 6}–{ruleReadiness.policy.lease_max_tenure_months ?? 24}m · {ruleReadiness.policy.deposit_refund_min_working_days ?? 7}–{ruleReadiness.policy.deposit_refund_max_working_days ?? 15}w days
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-3 pt-1 text-xs font-semibold">
                    <a href="/admin/settings/legal-controls" className="text-primary hover:underline">
                      Configure Business & Rent/Lease Rules →
                    </a>
                    <a href="/admin/settings/business" className="text-primary hover:underline">
                      Open Full Business Hub →
                    </a>
                    <a href="/admin/settings/business-setup/print-branding" className="text-primary hover:underline">
                      Edit Rent/Lease PDF Terms →
                    </a>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Business rules summary unavailable.{" "}
                  <a href="/admin/settings/legal-controls" className="font-semibold text-primary hover:underline">
                    Open Legal & Business Rules →
                  </a>
                </p>
              )}
            </FormSection>
          </section>

          <WorkspaceNotice tone="warning" title="Sensitive setup area">
            Changing GSTIN, PAN, and document prefix values can affect downstream legal/compliance workflows. Confirm values before saving.
          </WorkspaceNotice>

          <FormActions
            submitLabel="Save Unified Business Profile"
            submitLoadingLabel="Saving..."
            submitting={saving}
            submitDisabled={loading || saving}
            cancel={{
              label: "Back to setup",
              href: "/admin/settings/business-setup",
            }}
          />
        </form>
      )}
    </div>
  );
}
