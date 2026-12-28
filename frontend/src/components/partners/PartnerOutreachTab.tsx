"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ExternalLink,
  MapPin,
  MessageCircle,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Upload,
} from "lucide-react";

import EmptyState from "@/components/feedback/EmptyState";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import { apiFetch } from "@/lib/api";

export type PartnerOutreachLeadRow = {
  id: number;
  name: string;
  category: string;
  zone: string;
  ward_or_gp: string;
  address: string;
  phone: string;
  email: string;
  source: string;
  sfemi_fit: "HIGH" | "MEDIUM" | "SKIP";
  priority: "P1" | "P2" | "P3";
  status:
    | "NEW"
    | "CALLED"
    | "WHATSAPP_SENT"
    | "VISIT_DONE"
    | "ACTIVE_PARTNER"
    | "NOT_INTERESTED";
  handle_or_url: string;
  google_maps_url: string;
  last_called_at: string | null;
  next_follow_up_date: string | null;
  notes: string;
};

type OutreachListPayload = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  google_places_configured: boolean;
  summary: {
    total: number;
    high_fit: number;
    contacted: number;
    active_partners: number;
    skip_count: number;
  };
  facets: {
    categories: string[];
    zones: string[];
  };
  results: PartnerOutreachLeadRow[];
};

const PARTNER_CATEGORIES_30 = [
  "Marriage Hall / Banquet",
  "Catering Service",
  "Event Planner / Decorator",
  "Beauty Parlour / Salon",
  "Interior Designer",
  "Electrical / Hardware",
  "Appliances / Electronics",
  "Real Estate / Property Dealer",
  "Boutique / Local Shop",
  "Contractor / Broker / Other",
  "Mobile Recharge / Repair Shop",
  "Cyber Cafe / CSC / Xerox Center",
  "Kirana / Grocery / Ration Shop",
  "Ladies Tailor / Stitching Center",
  "Photographer / Videographer / Reel",
  "Influencer / Vlogger / FB Page",
  "Digital / Tech / Design Freelancer",
  "Event Anchor / DJ / Sound Rental",
  "Jewelry / Imitation / Gift Shop",
  "Saree / Garment / Footwear Shop",
  "Paint / Plywood / Tiles / Sanitary",
  "AC / Fridge / RO / Chimney Repair",
  "Carpenter / Electrician / Plumber",
  "Gas Agency / Utensil / Crockery",
  "Medical Store / Clinic / Diagnostic",
  "Tuition / Coaching / Dance / Music",
  "Home Baker / Tiffin / Fast Food",
  "Auto / Toto / Cab / Transport Union",
  "LIC / Insurance / Banking CSP Agent",
  "Pandit / Matchmaker / SHG / Club",
];

const STATUS_OPTIONS: Array<{ value: PartnerOutreachLeadRow["status"]; label: string }> = [
  { value: "NEW", label: "New" },
  { value: "CALLED", label: "Called" },
  { value: "WHATSAPP_SENT", label: "WhatsApp Sent" },
  { value: "VISIT_DONE", label: "Showroom Visit" },
  { value: "ACTIVE_PARTNER", label: "Active SFEMI Partner" },
  { value: "NOT_INTERESTED", label: "Not Interested" },
];

const FIT_BADGE: Record<PartnerOutreachLeadRow["sfemi_fit"], string> = {
  HIGH: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  MEDIUM: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  SKIP: "bg-muted text-muted-foreground border-border",
};

function sanitizePhoneForWa(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length >= 11) return digits;
  return "";
}

function buildPartnerInviteUrl(lead: PartnerOutreachLeadRow): string {
  const waDigits = sanitizePhoneForWa(lead.phone);
  const text = [
    `নমস্কার ${lead.name} — Subidha Furniture (Asansol) থেকে বলছি।`,
    "ফার্নিচার, Home Appliances ও Kitchen Appliances — Zero Investment-এ Authorized SFEMI Partner হন!",
    "• শুধুমাত্র verified SFEMI রেফারেলে কমিশন (Rent/Lease-এ কোনো কমিশন নেই)",
    "• কোনো টাকা তোলার ঝামেলা নেই • মোবাইলেই Partner Portal-এ লাইভ হিসাব",
    "অনলাইন রেজিস্ট্রেশন: https://subidhafurnitureasansol.com/partners",
    "WhatsApp: +91 94764 90946 | Landline: 0341-4063199",
  ].join("\n");
  const encoded = encodeURIComponent(text);
  return waDigits
    ? `https://wa.me/${waDigits}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}

export default function PartnerOutreachTab({
  onViewActivePartners,
}: {
  onViewActivePartners?: () => void;
}) {
  const [data, setData] = useState<OutreachListPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [zone, setZone] = useState("");
  const [sfemiFit, setSfemiFit] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(1);

  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({
    name: "",
    category: "Beauty Parlour / Salon",
    zone: "South Dhadka",
    ward_or_gp: "",
    phone: "",
    address: "",
    sfemi_fit: "HIGH",
    notes: "",
  });
  const [adding, setAdding] = useState(false);

  const [showPlacesModal, setShowPlacesModal] = useState(false);
  const [placesForm, setPlacesForm] = useState({
    query: "ladies beauty parlour South Dhadka Asansol",
    category: "Beauty Parlour / Salon",
    zone: "South Dhadka",
    ward_or_gp: "",
    sfemi_fit: "HIGH",
  });
  const [placesBusy, setPlacesBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importingCsv, setImportingCsv] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set("page", String(page));
      qs.set("page_size", "50");
      if (search.trim()) qs.set("search", search.trim());
      if (category) qs.set("category", category);
      if (zone) qs.set("zone", zone);
      if (sfemiFit) qs.set("sfemi_fit", sfemiFit);
      if (statusFilter) qs.set("status", statusFilter);
      const res = await apiFetch<OutreachListPayload>(`/admin/partner-outreach/?${qs}`);
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load partner outreach leads.");
    } finally {
      setLoading(false);
    }
  }, [page, search, category, zone, sfemiFit, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const categoryOptions = useMemo(() => {
    const merged = new Set([...PARTNER_CATEGORIES_30, ...(data?.facets.categories ?? [])]);
    return Array.from(merged).sort();
  }, [data?.facets.categories]);

  const handlePatch = async (
    id: number,
    payload: Record<string, unknown>,
    successMsg?: string
  ) => {
    setBusyId(id);
    setNotice(null);
    try {
      await apiFetch(`/admin/partner-outreach/${id}/`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      if (successMsg) setNotice(successMsg);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update outreach lead.");
    } finally {
      setBusyId(null);
    }
  };

  const handleAddLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addForm.name.trim()) return;
    setAdding(true);
    setNotice(null);
    try {
      await apiFetch("/admin/partner-outreach/", {
        method: "POST",
        body: JSON.stringify(addForm),
      });
      setAddForm({
        name: "",
        category: addForm.category,
        zone: addForm.zone,
        ward_or_gp: "",
        phone: "",
        address: "",
        sfemi_fit: "HIGH",
        notes: "",
      });
      setShowAdd(false);
      setNotice("New outreach lead added.");
      setPage(1);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add outreach lead.");
    } finally {
      setAdding(false);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportingCsv(true);
    setNotice(null);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiFetch<{
        created: number;
        merged_updated?: number;
        skipped_duplicates_or_blank: number;
      }>(
        "/admin/partner-outreach/import-csv/",
        {
          method: "POST",
          body: fd,
        }
      );
      setNotice(
        `CSV imported: ${res.created} added, ${res.merged_updated ?? 0} existing enriched, ${res.skipped_duplicates_or_blank} duplicate/blank skipped.`
      );
      setPage(1);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "CSV import failed.");
    } finally {
      setImportingCsv(false);
    }
  };

  const handlePlacesFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    setPlacesBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await apiFetch<{
        fetched: number;
        created: number;
        merged_updated?: number;
        skipped_existing: number;
      }>(
        "/admin/partner-outreach/google-places-import/",
        {
          method: "POST",
          body: JSON.stringify(placesForm),
        }
      );
      setNotice(
        `Google Places API imported ${res.created} new lead(s), enriched ${res.merged_updated ?? 0} existing (${res.skipped_existing} duplicates skipped, ${res.fetched} fetched).`
      );
      setShowPlacesModal(false);
      setPage(1);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google Places import unavailable.");
    } finally {
      setPlacesBusy(false);
    }
  };

  const summary = data?.summary ?? {
    total: 0,
    high_fit: 0,
    contacted: 0,
    active_partners: 0,
    skip_count: 0,
  };

  return (
    <div className="space-y-4">
      {/* KPI Summary Strip */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-sm">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Total Leads</div>
          <div className="mt-1 text-xl font-semibold text-card-foreground">{summary.total}</div>
        </div>
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 shadow-sm">
          <div className="text-xs uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
            High Fit (Tier 2/3)
          </div>
          <div className="mt-1 text-xl font-semibold text-emerald-700 dark:text-emerald-300">
            {summary.high_fit}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-sm">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">In Outreach</div>
          <div className="mt-1 text-xl font-semibold text-card-foreground">{summary.contacted}</div>
        </div>
        <button
          type="button"
          onClick={() => onViewActivePartners?.()}
          className="rounded-xl border border-border bg-card p-3.5 text-left shadow-sm transition hover:border-primary/50 hover:bg-muted/30"
          title="View Registered Partners list"
        >
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Active SFEMI Partners</div>
          <div className="mt-1 flex items-center justify-between text-xl font-semibold text-card-foreground">
            <span>{summary.active_partners}</span>
            {onViewActivePartners ? (
              <span className="text-[11px] font-medium text-primary">View list →</span>
            ) : null}
          </div>
        </button>
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-sm">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Skip (Direct Cash)</div>
          <div className="mt-1 text-xl font-semibold text-muted-foreground">{summary.skip_count}</div>
        </div>
      </section>

      {notice ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}

      {/* Command Toolbar */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground transition hover:opacity-95"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Lead
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => void handleCsvUpload(e)}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={importingCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {importingCsv ? "Importing..." : "Import CSV"}
          </button>

          <button
            type="button"
            onClick={() => setShowPlacesModal((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium text-foreground transition hover:bg-muted"
          >
            <MapPin className="h-3.5 w-3.5" />
            Fetch Google Places API
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                data?.google_places_configured
                  ? "bg-emerald-500/15 text-emerald-700"
                  : "bg-amber-500/15 text-amber-700"
              }`}
            >
              {data?.google_places_configured ? "Ready" : "Key Needed"}
            </span>
          </button>

          {onViewActivePartners ? (
            <button
              type="button"
              onClick={onViewActivePartners}
              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs font-semibold text-primary transition hover:bg-primary/20"
            >
              View Registered Partners →
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => void load()}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium text-foreground transition hover:bg-muted"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-5">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name, phone, ward..."
              className="w-full rounded-lg border border-border bg-background py-1.5 pl-8 pr-3 text-xs outline-none focus:border-ring"
            />
          </div>
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-ring"
          >
            <option value="">All 30 Categories</option>
            {categoryOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={zone}
            onChange={(e) => {
              setZone(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-ring"
          >
            <option value="">All Zones / Micro-Areas</option>
            {(data?.facets.zones ?? []).map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
          <select
            value={sfemiFit}
            onChange={(e) => {
              setSfemiFit(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-ring"
          >
            <option value="">All SFEMI Fit</option>
            <option value="HIGH">High Fit (Mass/Middle Class)</option>
            <option value="MEDIUM">Medium Fit (Verify Crowd)</option>
            <option value="SKIP">Skip (Direct Cash Showroom)</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-ring"
          >
            <option value="">All Statuses</option>
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Add Single Lead Form */}
      {showAdd ? (
        <form
          onSubmit={(e) => void handleAddLead(e)}
          className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-card p-4 shadow-sm md:grid-cols-3"
        >
          <input
            required
            placeholder="Business / Creator name *"
            value={addForm.name}
            onChange={(e) => setAddForm((f) => ({ ...f, name: e.target.value }))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
          />
          <select
            value={addForm.category}
            onChange={(e) => setAddForm((f) => ({ ...f, category: e.target.value }))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
          >
            {PARTNER_CATEGORIES_30.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            placeholder="Zone (e.g. South Dhadka, Mohishila)"
            value={addForm.zone}
            onChange={(e) => setAddForm((f) => ({ ...f, zone: e.target.value }))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
          />
          <input
            placeholder="AMC Ward / GP (e.g. Ward 14)"
            value={addForm.ward_or_gp}
            onChange={(e) => setAddForm((f) => ({ ...f, ward_or_gp: e.target.value }))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
          />
          <input
            placeholder="Phone / WhatsApp"
            value={addForm.phone}
            onChange={(e) => setAddForm((f) => ({ ...f, phone: e.target.value }))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
          />
          <select
            value={addForm.sfemi_fit}
            onChange={(e) => setAddForm((f) => ({ ...f, sfemi_fit: e.target.value }))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
          >
            <option value="HIGH">High Fit (Mass/Middle Class)</option>
            <option value="MEDIUM">Medium Fit (Verify Crowd)</option>
            <option value="SKIP">Skip (Direct Cash Showroom)</option>
          </select>
          <input
            placeholder="Address / Landmark"
            value={addForm.address}
            onChange={(e) => setAddForm((f) => ({ ...f, address: e.target.value }))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs md:col-span-2"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg border border-border px-3 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={adding}
              className="rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              {adding ? "Saving..." : "Save Lead"}
            </button>
          </div>
        </form>
      ) : null}

      {/* Official Google Places API Import Panel */}
      {showPlacesModal ? (
        <form
          onSubmit={(e) => void handlePlacesFetch(e)}
          className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-sm"
        >
          <div className="text-xs text-muted-foreground">
            Uses the <strong>official Google Places API (New)</strong> — never scrapes Google Maps.{" "}
            {data?.google_places_configured
              ? "API key is configured on the server."
              : "Set GOOGLE_PLACES_API_KEY in /etc/subidha/backend.env to enable live fetch, or use the free Import CSV button above."}
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
            <input
              required
              value={placesForm.query}
              onChange={(e) => setPlacesForm((f) => ({ ...f, query: e.target.value }))}
              placeholder="e.g. beauty parlour South Dhadka Asansol"
              className="rounded-lg border border-border bg-background px-3 py-2 text-xs md:col-span-2"
            />
            <select
              value={placesForm.category}
              onChange={(e) => setPlacesForm((f) => ({ ...f, category: e.target.value }))}
              className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
            >
              {PARTNER_CATEGORIES_30.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              value={placesForm.zone}
              onChange={(e) => setPlacesForm((f) => ({ ...f, zone: e.target.value }))}
              placeholder="Zone (e.g. South Dhadka)"
              className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPlacesModal(false)}
              className="rounded-lg border border-border px-3 py-1.5 text-xs"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={placesBusy}
              className="rounded-lg bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              {placesBusy ? "Fetching..." : "Import via Places API"}
            </button>
          </div>
        </form>
      ) : null}

      {loading ? <LoadingBlock label="Loading outreach leads..." /> : null}
      {!loading && error ? (
        <ErrorState title="Partner outreach notice" description={error} onRetry={() => void load()} />
      ) : null}

      {!loading && !error && (data?.results.length ?? 0) === 0 ? (
        <EmptyState
          title="No outreach leads yet"
          description="Click 'Import CSV' to load your Asansol Partner & Influencer list, add a single lead, or connect GOOGLE_PLACES_API_KEY."
        />
      ) : null}

      {!loading && !error && (data?.results.length ?? 0) > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
          <table className="min-w-full divide-y divide-border text-xs">
            <thead className="bg-muted/40">
              <tr>
                <th className="px-3 py-2.5 text-left font-semibold">Shop / Creator</th>
                <th className="px-3 py-2.5 text-left font-semibold">Category</th>
                <th className="px-3 py-2.5 text-left font-semibold">Zone / Ward</th>
                <th className="px-3 py-2.5 text-left font-semibold">Phone</th>
                <th className="px-3 py-2.5 text-center font-semibold">SFEMI Fit</th>
                <th className="px-3 py-2.5 text-left font-semibold">Status</th>
                <th className="px-3 py-2.5 text-left font-semibold">Quick Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(data?.results ?? []).map((lead) => (
                <tr key={lead.id} className="hover:bg-muted/20">
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-foreground">{lead.name}</div>
                    {lead.address ? (
                      <div className="max-w-xs truncate text-[11px] text-muted-foreground">
                        {lead.address}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">{lead.category || "—"}</td>
                  <td className="px-3 py-2.5">
                    <div>{lead.zone || "—"}</div>
                    {lead.ward_or_gp ? (
                      <div className="text-[11px] text-muted-foreground">{lead.ward_or_gp}</div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 font-mono">{lead.phone || "—"}</td>
                  <td className="px-3 py-2.5 text-center">
                    <span
                      className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${FIT_BADGE[lead.sfemi_fit]}`}
                    >
                      {lead.sfemi_fit}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <select
                      value={lead.status}
                      disabled={busyId === lead.id}
                      onChange={(e) =>
                        void handlePatch(lead.id, { status: e.target.value }, "Status updated.")
                      }
                      className="rounded-md border border-border bg-background px-2 py-1 text-[11px]"
                    >
                      {STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === lead.id}
                        onClick={() =>
                          void handlePatch(lead.id, { log_call_now: true }, `Call logged for ${lead.name}.`)
                        }
                        className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-[11px] hover:bg-muted"
                        title="Log Call"
                      >
                        <Phone className="h-3 w-3" />
                        Called
                      </button>
                      <a
                        href={buildPartnerInviteUrl(lead)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          if (lead.status === "NEW" || lead.status === "CALLED") {
                            void handlePatch(lead.id, { status: "WHATSAPP_SENT" });
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                      >
                        <MessageCircle className="h-3 w-3" />
                        WhatsApp
                      </a>
                      <a
                        href={lead.google_maps_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-[11px] hover:bg-muted"
                      >
                        <ExternalLink className="h-3 w-3" />
                        Maps
                      </a>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {data && data.num_pages > 1 ? (
            <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs">
              <span className="text-muted-foreground">
                Page {data.page} of {data.num_pages} ({data.count} leads)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-border px-2.5 py-1 disabled:opacity-50"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={page >= data.num_pages}
                  onClick={() => setPage((p) => Math.min(data.num_pages, p + 1))}
                  className="rounded border border-border px-2.5 py-1 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
