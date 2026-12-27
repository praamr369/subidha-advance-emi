"use client";
import { Fragment, useState, useMemo, useCallback, useEffect } from "react";
import {
  Plus, Trash2, Check, X, Search, ChevronLeft, ChevronRight,
  Zap, TrendingUp, Package, AlertTriangle, BarChart3, Settings2,
  RefreshCw, Download, Database, Image as ImageIcon, Upload,
  ChevronDown, ChevronUp, Pencil, RefreshCcw, CheckCircle2, Layers, Lock, QrCode, Sparkles,
  Copy, ArrowRight, ShieldCheck, Tag, History
} from "lucide-react";
import VariantHistoryDrawer from "./VariantHistoryDrawer";
import { pimService, type PimVariant, type PimCategoryAttribute, type PimAttributeOption } from "@/services/pim";
import { patchVariantPublishControl } from "@/services/product-pim";
import { type AttributeValues, templateValuesFor } from "./DynamicAttributeForm";
import AttributeValuePicker from "./AttributeValuePicker";
import { formatRupee } from "@/lib/utils/currency";
import { cn } from "@/lib/utils";
import dynamic from "next/dynamic";
import type { QRLabelItem } from "@/components/inventory/QRLabelPrintModal";
const QRLabelPrintModal = dynamic(() => import("@/components/inventory/QRLabelPrintModal"), { ssr: false });
import RelatedProductsSection from "../products/RelatedProductsSection";

export interface ParentWarrantyInfo {
  warranty_enabled?: boolean;
  warranty_months_manufacturing?: number;
  warranty_months_structural?: number;
  warranty_months_extended_max?: number;
  extended_warranty_cost_percentage?: string | number;
}

interface Props {
  productId: number;
  productCode: string;
  productName?: string;
  basePrice?: string;
  variants: PimVariant[];
  allAttributes: PimCategoryAttribute[];
  onRefresh: () => void;
  /** Attribute IDs locked at the parent product level */
  lockedAttributes?: Set<number>;
  /** Parent product's saved attribute values — locked ones are shown read-only in variant editor */
  parentAttrValues?: AttributeValues;
  /** Saves a value (preset) on an attribute from a SKU form; enables quick-add in the dropdowns. */
  onAddOption?: (attr: PimCategoryAttribute, value: string) => Promise<PimAttributeOption>;
  /** Every attribute in the catalogue — same-named attributes' values are offered as templates. */
  templateAttributes?: PimCategoryAttribute[];
  /** Parent product brand (for inheritance/default hints) */
  parentBrand?: string;
  /** Parent product warranty config (for inheritance/default hints) */
  parentWarranty?: ParentWarrantyInfo;
}

interface WorkbenchAttributeOption { id: number; value: string; display_name: string; extra_cost?: string | number; }
interface WorkbenchAttribute {
  id: number; name: string; slug: string; data_type: string;
  is_variant_defining: boolean; is_selected_for_variants?: boolean;
  option_count: number; options: WorkbenchAttributeOption[];
}
interface NewVariantForm {
  sku: string; barcode: string; price: string; cost_price: string; wholesale_price: string;
  quantity_on_hand: string; reorder_level: string; brand: string; attrValues: Record<number, string>;
}
interface VariantEditState {
  sku: string;
  variant_name: string;
  price: string;
  cost_price: string;
  wholesale_price: string;
  barcode: string;
  reorder_level: string;
  brand: string;
  description: string;
  has_custom_warranty: boolean;
  warranty_enabled: boolean;
  warranty_months_manufacturing: string;
  warranty_months_structural: string;
  warranty_months_extended_max: string;
  extended_warranty_cost_percentage: string;
  attrValues: Record<number, string>;
  activeAttrIds: number[];
  removedAttrIds: number[];
}

type SortField = "sku" | "price" | "quantity_on_hand";
type SortDir = "asc" | "desc";
type ActivePanel = null | "add" | "generate" | "bulk-price";
const PAGE_SIZE = 20;
const emptyForm = (defaultBrand = ""): NewVariantForm => ({
  sku: "", barcode: "", price: "", cost_price: "", wholesale_price: "", quantity_on_hand: "0", reorder_level: "0", brand: defaultBrand, attrValues: {},
});

/** Auto-generate the next SKU: productCode + "-A", "-B", … "-Z", "-AA", "-AB", … */
function generateNextSku(productCode: string, existingVariants: PimVariant[]): string {
  const prefix = `${productCode}-`;
  const usedSuffixes = new Set(
    existingVariants
      .map((v) => (v.sku.startsWith(prefix) ? v.sku.slice(prefix.length) : null))
      .filter(Boolean) as string[]
  );
  const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (let i = 0; i < 702; i++) {
    const suffix =
      i < 26
        ? ALPHA[i]
        : ALPHA[Math.floor(i / 26) - 1] + ALPHA[i % 26];
    if (!usedSuffixes.has(suffix)) return `${prefix}${suffix}`;
  }
  return `${prefix}${Date.now()}`;
}

/** Build attrValues pre-fill from the most recently saved variant (copy-last pattern). */
function attrValuesFromVariant(variant: PimVariant): Record<number, string> {
  const out: Record<number, string> = {};
  for (const av of variant.attribute_values) {
    out[av.attribute] =
      av.value_text ?? (av.value_number != null ? String(av.value_number) : "");
  }
  return out;
}

function StatCard({ icon: Icon, label, value, sub, tone }: {
  icon: typeof Package; label: string; value: string | number; sub?: string;
  tone?: "default" | "warn" | "good";
}) {
  const ring = tone === "warn" ? "border-amber-300 dark:border-amber-800"
    : tone === "good" ? "border-emerald-300 dark:border-emerald-800" : "border-border";
  return (
    <div className={`rounded-xl border ${ring} bg-background px-4 py-3 flex items-start gap-3`}>
      <div className="rounded-lg bg-muted p-2"><Icon className="h-4 w-4 text-muted-foreground" /></div>
      <div className="min-w-0">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="text-lg font-semibold tabular-nums leading-tight">{value}</div>
        {sub && <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>}
      </div>
    </div>
  );
}

/** Resolve display label for a locked attribute value */
function lockedDisplayValue(attr: PimCategoryAttribute, rawVal: AttributeValues[number] | undefined): string {
  if (!rawVal) return "—";
  if (attr.data_type === "CHOICE") {
    return attr.options.find((o) => o.value === rawVal.value_text)?.display_name ?? rawVal.value_text ?? "—";
  }
  if (attr.data_type === "BOOLEAN") {
    return rawVal.value_boolean === true ? "Yes" : rawVal.value_boolean === false ? "No" : "—";
  }
  return String(rawVal.value_number || rawVal.value_text || rawVal.value_date || "—");
}

/** Read-only pill shown for a parent-locked attribute */
function LockedAttrDisplay({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs font-medium text-muted-foreground mb-1 flex items-center gap-1">
        {label}
        <span className="rounded bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ml-1">
          Locked by parent
        </span>
      </div>
      <div className="flex items-center gap-2 rounded-lg border border-dashed bg-muted/40 px-3 py-1.5">
        <Lock className="h-3 w-3 text-muted-foreground shrink-0" />
        <span className="text-sm font-medium">{value}</span>
      </div>
    </div>
  );
}

function normalizeAttrVal(val: string): string {
  const v = val.trim().toLowerCase();
  if (v === "true" || v === "yes" || v === "1") return "true";
  if (v === "false" || v === "no" || v === "0") return "false";
  return v;
}

/** Check if variant attribute matches parent blueprint attribute (inherited vs custom override) */
function getInheritanceStatus(
  attrId: number,
  variantValStr: string | undefined,
  parentAttrValues?: AttributeValues
): "inherited" | "overridden" | "none" {
  if (!parentAttrValues || !variantValStr || variantValStr.trim() === "") return "none";
  const parentRaw = parentAttrValues[attrId];
  if (!parentRaw) return "none";
  const parentStr = (
    parentRaw.value_text ??
    (parentRaw.value_number != null
      ? String(parentRaw.value_number)
      : parentRaw.value_boolean != null
      ? (parentRaw.value_boolean ? "Yes" : "No")
      : "")
  ).trim();
  if (!parentStr) return "none";
  return normalizeAttrVal(parentStr) === normalizeAttrVal(variantValStr)
    ? "inherited"
    : "overridden";
}

/** Modal dialog to copy attributes and relations between variants */
function CopyVariantModal({
  targetVariant: initialTarget,
  allVariants,
  onClose,
  onSuccess,
}: {
  targetVariant?: PimVariant;
  allVariants: PimVariant[];
  onClose: () => void;
  onSuccess: (updatedVariant: PimVariant) => void;
}) {
  const [targetId, setTargetId] = useState<number | "">(initialTarget?.id ?? (allVariants[0]?.id ?? ""));
  const [sourceId, setSourceId] = useState<number | "">(() => {
    const other = allVariants.find((v) => v.id !== initialTarget?.id);
    return other ? other.id : "";
  });

  const [copyAttributes, setCopyAttributes] = useState(true);
  const [copyRelations, setCopyRelations] = useState(true);
  const [copyPricing, setCopyPricing] = useState(false);
  const [copyBrand, setCopyBrand] = useState(true);
  const [copyWarranty, setCopyWarranty] = useState(true);
  const [overwriteAttrs, setOverwriteAttrs] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const target = allVariants.find((v) => v.id === targetId);
  const source = allVariants.find((v) => v.id === sourceId);

  const handleCopy = async () => {
    if (!targetId || !sourceId) return;
    if (targetId === sourceId) {
      setError("Source and target variants must be different.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await pimService.copyVariantData(Number(targetId), {
        source_variant_id: Number(sourceId),
        copy_attributes: copyAttributes,
        copy_relations: copyRelations,
        copy_pricing: copyPricing,
        copy_brand: copyBrand,
        copy_warranty: copyWarranty,
        overwrite_attributes: overwriteAttrs,
      });
      setSuccessMsg(res.message);
      setTimeout(() => {
        onSuccess(res.variant);
        onClose();
      }, 1000);
    } catch (err: unknown) {
      const apiErr = err as { message?: string; detail?: string };
      setError(apiErr?.detail || apiErr?.message || "Failed to copy variant data.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/65 p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:p-4 backdrop-blur-xs"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-2xl border border-border bg-card p-4 sm:p-6 shadow-2xl space-y-4 sm:space-y-5 animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b">
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-amber-500/10 p-2 text-amber-600 dark:text-amber-400">
              <Copy className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-foreground">Copy Variant Attributes & Relations</h3>
              <p className="text-xs text-muted-foreground">Duplicate specifications and accessories between variants</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Source -> Target Mapping Card */}
        <div className="rounded-xl border bg-muted/40 p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
            {/* Source */}
            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">Source Variant (Copy from)</label>
              <select
                className="w-full rounded-lg border bg-background px-3 py-2 text-xs font-medium focus:ring-1 focus:ring-primary outline-none"
                value={sourceId}
                onChange={(e) => {
                  setSourceId(e.target.value ? Number(e.target.value) : "");
                  setError(null);
                }}
              >
                <option value="" disabled>Select source variant...</option>
                {allVariants.map((v) => (
                  <option key={v.id} value={v.id} disabled={v.id === targetId}>
                    {v.sku} {v.variant_name ? `(${v.variant_name})` : ""} — {v.attribute_values.length} attrs
                  </option>
                ))}
              </select>
            </div>

            {/* Target */}
            <div>
              <label className="text-xs font-semibold text-foreground mb-1 block">Target Variant (Copy to)</label>
              <select
                className="w-full rounded-lg border bg-background px-3 py-2 text-xs font-medium focus:ring-1 focus:ring-primary outline-none"
                value={targetId}
                onChange={(e) => {
                  setTargetId(e.target.value ? Number(e.target.value) : "");
                  setError(null);
                }}
              >
                <option value="" disabled>Select target variant...</option>
                {allVariants.map((v) => (
                  <option key={v.id} value={v.id} disabled={v.id === sourceId}>
                    {v.sku} {v.variant_name ? `(${v.variant_name})` : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Direction Banner */}
          {source && target && (
            <div className="flex items-center justify-center gap-2 text-xs font-medium text-muted-foreground pt-1">
              <span className="font-mono bg-background border px-2 py-0.5 rounded text-foreground">{source.sku}</span>
              <ArrowRight className="h-3.5 w-3.5 text-primary" />
              <span className="font-mono bg-background border px-2 py-0.5 rounded text-foreground">{target.sku}</span>
            </div>
          )}
        </div>

        {/* Source Attributes Preview */}
        {source && (
          <div className="rounded-xl border border-border/80 bg-background p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-primary" />
                Attributes to Copy ({source.attribute_values.length})
              </span>
              <span className="text-[11px] text-muted-foreground font-mono">₹{Number(source.price).toLocaleString("en-IN")}</span>
            </div>
            {source.attribute_values.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
                {source.attribute_values.map((av) => (
                  <span
                    key={av.attribute}
                    className="inline-flex items-center rounded-md bg-muted px-2 py-1 text-[11px] font-medium text-foreground"
                  >
                    <span className="text-muted-foreground mr-1">{av.attribute_name}:</span>
                    {av.value_text || av.value_number || (av.value_boolean ? "Yes" : "No")}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-amber-600 dark:text-amber-400 italic">
                Source variant has no attributes defined yet.
              </p>
            )}
          </div>
        )}

        {/* Copy Checkboxes / Options */}
        <div className="space-y-2.5 pt-1 text-xs">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={copyAttributes}
              onChange={(e) => setCopyAttributes(e.target.checked)}
              className="mt-0.5 accent-primary h-3.5 w-3.5 rounded"
            />
            <div>
              <span className="font-medium text-foreground">Copy Attributes</span>
              <p className="text-[11px] text-muted-foreground">Clone variant identity and specification attribute values</p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={copyRelations}
              onChange={(e) => setCopyRelations(e.target.checked)}
              className="mt-0.5 accent-primary h-3.5 w-3.5 rounded"
            />
            <div>
              <span className="font-medium text-foreground">Copy Relations & Add-ons</span>
              <p className="text-[11px] text-muted-foreground">Clone attached accessories, raw materials, and relations linked to SKU</p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={overwriteAttrs}
              disabled={!copyAttributes}
              onChange={(e) => setOverwriteAttrs(e.target.checked)}
              className="mt-0.5 accent-primary h-3.5 w-3.5 rounded disabled:opacity-50"
            />
            <div>
              <span className="font-medium text-foreground">Overwrite existing attributes on target</span>
              <p className="text-[11px] text-muted-foreground">Cleanly replaces attributes so target matches source</p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={copyPricing}
              onChange={(e) => setCopyPricing(e.target.checked)}
              className="mt-0.5 accent-primary h-3.5 w-3.5 rounded"
            />
            <div>
              <span className="font-medium text-foreground">Also Copy Price & Cost Price</span>
              <p className="text-[11px] text-muted-foreground">Overwrites target selling price ({target ? `₹${Number(target.price).toLocaleString("en-IN")}` : ""}) with source price</p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={copyBrand}
              onChange={(e) => setCopyBrand(e.target.checked)}
              className="mt-0.5 accent-primary h-3.5 w-3.5 rounded"
            />
            <div>
              <span className="font-medium text-foreground">Copy Brand</span>
              <p className="text-[11px] text-muted-foreground">Clone brand ({source?.brand || source?.effective_brand || "none"}) to target variant</p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={copyWarranty}
              onChange={(e) => setCopyWarranty(e.target.checked)}
              className="mt-0.5 accent-primary h-3.5 w-3.5 rounded"
            />
            <div>
              <span className="font-medium text-foreground">Copy Warranty Configuration</span>
              <p className="text-[11px] text-muted-foreground">Clone warranty terms (manufacturing, structural, extended) from source</p>
            </div>
          </label>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2.5 pt-3 border-t">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl border px-4 py-2 text-xs font-semibold hover:bg-muted transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleCopy}
            disabled={busy || !sourceId || !targetId || sourceId === targetId || (!copyAttributes && !copyRelations && !copyPricing)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {busy ? (
              <>
                <RefreshCcw className="h-3.5 w-3.5 animate-spin" />
                Copying...
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Attributes & Relations
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Pop up window modal editor for a single variant */
function VariantEditModal({
  variant,
  allAttributes,
  lockedAttributes,
  parentAttrValues,
  productId,
  productName,
  onSave,
  onClose,
  onCancel,
  onAddOption,
  templateAttributes,
  onOpenCopyModal,
  relationsKey = 0,
  parentBrand,
  parentWarranty,
}: {
  variant: PimVariant;
  allAttributes: PimCategoryAttribute[];
  lockedAttributes?: Set<number>;
  parentAttrValues?: AttributeValues;
  productId?: number;
  productName?: string;
  onAddOption?: Props["onAddOption"];
  templateAttributes?: PimCategoryAttribute[];
  onSave: (data: VariantEditState) => Promise<void>;
  onClose: () => void;
  onCancel?: () => void;
  onOpenCopyModal?: (variant: PimVariant) => void;
  relationsKey?: number;
  parentBrand?: string;
  parentWarranty?: ParentWarrantyInfo;
}) {
  const handleClose = onClose || onCancel;
  const parseVariantToState = useCallback((v: PimVariant): VariantEditState => {
    const attrValues: Record<number, string> = {};
    const activeIds: number[] = [];
    for (const av of v.attribute_values) {
      const displayVal = (av.value_text && av.value_text.trim() !== "")
        ? av.value_text
        : (av.value_number != null ? String(av.value_number) : av.value_boolean != null ? (av.value_boolean ? "Yes" : "No") : "");
      attrValues[av.attribute] = displayVal;
      activeIds.push(av.attribute);
    }
    // If no attributes exist on this variant yet, start with variant-defining attributes
    if (activeIds.length === 0) {
      for (const a of allAttributes) {
        if (a.is_variant_defining) activeIds.push(a.id);
      }
    }
    const hasCustomWarranty = (v.warranty_enabled !== null && v.warranty_enabled !== undefined) ||
      (v.warranty_months_manufacturing !== null && v.warranty_months_manufacturing !== undefined) ||
      (v.warranty_months_structural !== null && v.warranty_months_structural !== undefined) ||
      (v.warranty_months_extended_max !== null && v.warranty_months_extended_max !== undefined) ||
      (v.extended_warranty_cost_percentage !== null && v.extended_warranty_cost_percentage !== undefined);

    return {
      sku: v.sku,
      variant_name: v.variant_name || v.product_name || "",
      price: v.price,
      cost_price: v.cost_price ?? "",
      wholesale_price: v.wholesale_price ?? "",
      barcode: v.barcode ?? "",
      reorder_level: String(v.reorder_level),
      brand: v.brand ?? "",
      description: v.description ?? "",
      has_custom_warranty: hasCustomWarranty,
      warranty_enabled: v.warranty_enabled !== null && v.warranty_enabled !== undefined ? v.warranty_enabled : (parentWarranty?.warranty_enabled ?? true),
      warranty_months_manufacturing: String(v.warranty_months_manufacturing ?? parentWarranty?.warranty_months_manufacturing ?? 12),
      warranty_months_structural: String(v.warranty_months_structural ?? parentWarranty?.warranty_months_structural ?? 0),
      warranty_months_extended_max: String(v.warranty_months_extended_max ?? parentWarranty?.warranty_months_extended_max ?? 0),
      extended_warranty_cost_percentage: String(v.extended_warranty_cost_percentage ?? parentWarranty?.extended_warranty_cost_percentage ?? "0.00"),
      attrValues,
      activeAttrIds: Array.from(new Set(activeIds)),
      removedAttrIds: [],
    };
  }, [allAttributes, parentWarranty]);

  const [state, setState] = useState<VariantEditState>(() => parseVariantToState(variant));
  const [saving, setSaving] = useState(false);
  const [synced, setSynced] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [addAttrOpen, setAddAttrOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<"attributes" | "pricing" | "branding" | "warranty" | "all">("attributes");

  useEffect(() => {
    setState(parseVariantToState(variant));
  }, [variant, parseVariantToState]);

  const set = (key: keyof Omit<VariantEditState, "attrValues" | "activeAttrIds" | "removedAttrIds">, val: string) =>
    setState((s) => ({ ...s, [key]: val }));
  const setAttr = (id: number, val: string) =>
    setState((s) => ({ ...s, attrValues: { ...s.attrValues, [id]: val } }));

  // Pool of attributes: category attributes + variant attributes + templates
  const attrMap = new Map<number, PimCategoryAttribute>();
  for (const a of allAttributes) attrMap.set(a.id, a);
  if (templateAttributes) {
    for (const av of variant.attribute_values) {
      if (!attrMap.has(av.attribute)) {
        const found = templateAttributes.find((t) => t.id === av.attribute);
        if (found) {
          attrMap.set(found.id, found);
        } else {
          attrMap.set(av.attribute, {
            id: av.attribute,
            name: av.attribute_name,
            slug: av.attribute_slug,
            data_type: "TEXT",
            is_required: false,
            is_variant_defining: false,
            min_value: null,
            max_value: null,
            display_order: 999,
            options: [],
          });
        }
      }
    }
  }
  const mergedAttrs = Array.from(attrMap.values());

  const activeAttrs = mergedAttrs.filter((a) => state.activeAttrIds.includes(a.id));
  const locked = activeAttrs.filter((a) => lockedAttributes?.has(a.id));
  const variantDefining = activeAttrs.filter((a) => a.is_variant_defining && !lockedAttributes?.has(a.id));
  const nonDefining = activeAttrs.filter((a) => !a.is_variant_defining && !lockedAttributes?.has(a.id));
  const unassignedAttrs = mergedAttrs.filter(
    (a) => !state.activeAttrIds.includes(a.id) && !lockedAttributes?.has(a.id)
  );

  const handleRemoveAttribute = (attrId: number) => {
    setState((prev) => ({
      ...prev,
      activeAttrIds: prev.activeAttrIds.filter((id) => id !== attrId),
      removedAttrIds: Array.from(new Set([...prev.removedAttrIds, attrId])),
      attrValues: {
        ...prev.attrValues,
        [attrId]: "",
      },
    }));
  };

  const handleAddAttribute = (attrId: number) => {
    setState((prev) => ({
      ...prev,
      activeAttrIds: Array.from(new Set([...prev.activeAttrIds, attrId])),
      removedAttrIds: prev.removedAttrIds.filter((id) => id !== attrId),
      attrValues: {
        ...prev.attrValues,
        [attrId]: prev.attrValues[attrId] ?? "",
      },
    }));
    setAddAttrOpen(false);
  };

  const computeStructuredName = useCallback(() => {
    const base = (productName || "Product").trim();

    // Map active non-locked attributes
    const activeAttrsList = state.activeAttrIds
      .map((id) => mergedAttrs.find((a) => a.id === id))
      .filter((a): a is PimCategoryAttribute => !!a && !lockedAttributes?.has(a.id));

    // Prefer variant-defining attributes if any have non-empty values
    const definingWithValues = activeAttrsList.filter(
      (a) => a.is_variant_defining && (state.attrValues[a.id] ?? "").trim() !== ""
    );
    const candidateList = definingWithValues.length > 0
      ? definingWithValues
      : activeAttrsList.filter((a) => (state.attrValues[a.id] ?? "").trim() !== "");

    const parts: string[] = [];
    for (const attr of candidateList) {
      const val = (state.attrValues[attr.id] ?? "").trim();
      if (!val) continue;
      parts.push(`${attr.name}: ${val}`);
    }

    if (parts.length === 0) return base.slice(0, 255);

    let structured = `${base} (${parts.join(", ")})`;
    if (structured.length > 255) {
      structured = structured.slice(0, 252).trim() + "...";
    }
    return structured;
  }, [productName, state.activeAttrIds, state.attrValues, mergedAttrs, lockedAttributes]);

  const handleAutoStructureName = () => {
    const structured = computeStructuredName();
    set("variant_name", structured.slice(0, 255));
  };

  useEffect(() => {
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  const handleSave = useCallback(async (andClose = true) => {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(state);
      setSynced(true);
      if (andClose) {
        setTimeout(() => {
          handleClose?.();
        }, 350);
      } else {
        setTimeout(() => setSynced(false), 2500);
      }
    } catch (err: unknown) {
      const apiErr = err as { message?: string; detail?: string };
      const rawMsg = apiErr?.detail || apiErr?.message || "Failed to save variant attributes";
      const cleanMsg = rawMsg.includes("<html") || rawMsg.includes("<!doctype") || rawMsg.includes("Server Error (500)")
        ? "Server encountered an error saving variant. Please verify attribute values and try again."
        : rawMsg;
      setSaveError(cleanMsg);
    } finally {
      setSaving(false);
    }
  }, [onSave, state, handleClose]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handleClose?.();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        e.stopPropagation();
        if (!saving && state.price) {
          void handleSave(true);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [handleClose, saving, state.price, handleSave]);

  // A plain render function, not a nested component: a component declared inside
  // render is re-created on every keystroke, which dropped input focus.
  function renderAttrInput(attr: PimCategoryAttribute) {
    const val = state.attrValues[attr.id] ?? "";
    let effectiveAttr = attr;
    if ((!attr.options || attr.options.length === 0) && templateAttributes) {
      const match = templateAttributes.find((t) => t.id === attr.id);
      if (match && match.options && match.options.length > 0) {
        effectiveAttr = match;
      }
    }
    if (effectiveAttr.data_type === "BOOLEAN") {
      return (
        <div className="flex gap-3 mt-1">
          {["Yes", "No"].map((l) => (
            <label key={l} className="flex items-center gap-1.5 text-xs cursor-pointer">
              <input type="radio" name={`bool-${variant.id}-${effectiveAttr.id}`}
                checked={val === l} onChange={() => setAttr(effectiveAttr.id, l)} className="accent-primary" />
              {l}
            </label>
          ))}
        </div>
      );
    }
    return (
      <AttributeValuePicker
        attr={effectiveAttr}
        value={val}
        onChange={(next) => setAttr(effectiveAttr.id, next)}
        onAddOption={onAddOption}
        templateAttributes={templateAttributes}
      />
    );
  }

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:p-5 bg-black/65 backdrop-blur-xs overflow-y-auto"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget && !saving) handleClose?.();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-variant-title"
    >
      <div
        className="relative w-full max-w-5xl max-h-[min(92dvh,calc(100vh-1rem))] flex flex-col rounded-2xl border-2 border-primary/20 bg-card shadow-2xl animate-in fade-in zoom-in-95 duration-150 overflow-hidden my-auto ring-1 ring-black/10"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3 sm:px-6 sm:py-4 bg-muted/40 shrink-0 flex-wrap gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary shrink-0 shadow-2xs">
              <Pencil className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1 flex-wrap">
                <span className="font-medium text-foreground flex items-center gap-1">
                  <Package className="h-3.5 w-3.5 text-primary" /> {productName || "Base Product"}
                </span>
                <ChevronRight className="h-3 w-3 text-muted-foreground" />
                <span className="font-semibold text-primary font-mono bg-primary/10 px-1.5 py-0.5 rounded border border-primary/20">
                  {variant.sku}
                </span>
                <span className="inline-flex items-center rounded-full bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300 px-2 py-0.5 text-[10px] font-semibold border border-violet-200 dark:border-violet-800">
                  <Sparkles className="h-2.5 w-2.5 mr-1" /> Pop-up Over Pop-up • Variant Attributes
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 id="modal-variant-title" className="text-base font-bold text-foreground">
                  Edit Variant: <span className="font-mono text-primary">{variant.sku}</span>
                </h3>
                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  variant.is_active ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400" : "bg-muted text-muted-foreground"
                }`}>
                  {variant.is_active ? "Active" : "Inactive"}
                </span>
                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  variant.is_published ? "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-400" : "bg-muted text-muted-foreground"
                }`}>
                  {variant.is_published ? "Live" : "Draft"}
                </span>
              </div>
              <p className="text-xs text-muted-foreground truncate mt-0.5">
                {state.variant_name || productName || "Configure specifications, identity, pricing and stock"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenCopyModal && (
              <button
                type="button"
                onClick={() => onOpenCopyModal(variant)}
                title="Copy defined attributes and relations from another variant"
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-50 dark:bg-amber-950/30 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors shadow-2xs"
              >
                <Copy className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                <span className="hidden sm:inline">Copy From Variant...</span>
              </button>
            )}
            <button
              aria-label="Close"
              type="button"
              onClick={handleClose}
              disabled={saving}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Quick Segmented Navigation Bar */}
        <div className="flex items-center gap-1.5 px-6 py-2 bg-muted/20 border-b border-border/80 overflow-x-auto text-xs shrink-0">
          <button
            type="button"
            onClick={() => setActiveSection("attributes")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer",
              activeSection === "attributes"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            Attributes &amp; Specs
            <span className={cn(
              "rounded-full px-1.5 py-0.2 text-[10px]",
              activeSection === "attributes" ? "bg-white/20 text-white" : "bg-muted text-muted-foreground"
            )}>
              {activeAttrs.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSection("pricing")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer",
              activeSection === "pricing"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            <span>₹ Pricing &amp; Stock</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSection("branding")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer",
              activeSection === "branding"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            <Tag className="h-3.5 w-3.5" />
            Title &amp; Brand
          </button>
          <button
            type="button"
            onClick={() => setActiveSection("warranty")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition-colors cursor-pointer",
              activeSection === "warranty"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Warranty &amp; BOM
          </button>
          <button
            type="button"
            onClick={() => setActiveSection("all")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ml-auto",
              activeSection === "all"
                ? "bg-foreground text-background shadow-xs font-semibold"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            View All Sections
          </button>
        </div>

        {/* Scrollable Content Body */}
        <div className="overflow-y-auto flex-1 p-6 space-y-6">

        {/* Brand & Title Variation Control (When Branding or All) */}
        {(activeSection === "branding" || activeSection === "all") && (
          <div className="space-y-4">
            {/* Variant Brand Override */}
            <div className="rounded-lg border border-border/70 bg-background/80 p-3.5 space-y-2">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <Tag className="h-3.5 w-3.5 text-primary" />
            Variant Brand Override
          </label>
          <div className="flex items-center gap-1.5">
            {parentBrand && (
              <button
                type="button"
                onClick={() => set("brand", parentBrand)}
                className="rounded bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                Use Base Brand ({parentBrand})
              </button>
            )}
            {state.brand && (
              <button
                type="button"
                onClick={() => set("brand", "")}
                className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-destructive transition-colors"
              >
                Clear (Inherit Base)
              </button>
            )}
          </div>
        </div>
        <input
          type="text"
          maxLength={150}
          className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm font-medium focus:ring-1 focus:ring-primary"
          value={state.brand}
          onChange={(e) => set("brand", e.target.value.slice(0, 150))}
          placeholder={parentBrand ? `Inherited from Base: ${parentBrand}` : "e.g. Havells, Bajaj, Orient, Hindware..."}
        />
        <p className="text-[11px] text-muted-foreground">
          {state.brand ? (
            <span className="text-amber-600 dark:text-amber-400 font-medium">Custom brand set specifically for this variant SKU.</span>
          ) : (
            <span>Inherits base parent product brand ({parentBrand || "none"}). Enter brand name here if this variant belongs to a different manufacturer/brand.</span>
          )}
        </p>
      </div>

      {/* Product Name Variation Control */}
      <div className="rounded-lg border border-border/70 bg-background/80 p-3.5 space-y-2">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <Pencil className="h-3.5 w-3.5 text-primary" />
            Variant Product Name / Title
          </label>
          <div className="flex items-center gap-1.5 flex-wrap">
            {onOpenCopyModal && (
              <button
                type="button"
                onClick={() => onOpenCopyModal(variant)}
                title="Copy defined attributes and relations from another variant"
                className="inline-flex items-center gap-1 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 px-2 py-0.5 text-[11px] font-semibold hover:bg-amber-500/20 transition-colors"
              >
                <Copy className="h-3 w-3" /> Copy From Variant...
              </button>
            )}
            <button
              type="button"
              onClick={handleAutoStructureName}
              title="Auto-build structured title from base product name and variant attributes"
              className="inline-flex items-center gap-1 rounded bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/20 transition-colors"
            >
              <Sparkles className="h-3 w-3" /> Auto-structure Name
            </button>
            {productName && (
              <button
                type="button"
                onClick={() => set("variant_name", productName)}
                title="Reset name to match the base product name"
                className="rounded bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                Reset to Base
              </button>
            )}
            {state.variant_name && (
              <button
                type="button"
                onClick={() => set("variant_name", "")}
                title="Clear custom override (system will auto-generate structured name)"
                className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-destructive transition-colors"
              >
                Clear Override
              </button>
            )}
          </div>
        </div>
        <input
          type="text"
          maxLength={255}
          className="w-full rounded-lg border bg-background px-3 py-1.5 text-sm font-medium focus:ring-1 focus:ring-primary"
          value={state.variant_name}
          onChange={(e) => set("variant_name", e.target.value.slice(0, 255))}
          placeholder={computeStructuredName() || "System auto-generates title from attributes..."}
        />
        <p className="text-[11px] text-muted-foreground">
          Custom identity title for this SKU. If blank, system automatically displays: <span className="font-medium text-foreground">{computeStructuredName()}</span>
        </p>
      </div>
    </div>
  )}

  {/* Attributes & Specifications Section (When Attributes or All) */}
  {(activeSection === "attributes" || activeSection === "all") && (
    <div className="space-y-5">
      {/* Active Variant Attribute Combination Strip */}
      <div className="rounded-xl border border-primary/20 bg-primary/5 p-3.5 space-y-2">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <span className="text-xs font-bold uppercase tracking-wide text-primary">
              Active Variant Attribute Combination
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {variantDefining.length} key identity attributes · {nonDefining.length} specs · {locked.length} locked
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {variantDefining.map((a) => {
            const val = state.attrValues[a.id]?.trim();
            return (
              <span
                key={a.id}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium border shadow-2xs",
                  val
                    ? "bg-card text-foreground border-primary/40 font-semibold"
                    : "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300"
                )}
              >
                <span className="text-muted-foreground font-normal">{a.name}:</span>
                <strong className={val ? "text-primary" : "italic text-amber-600"}>
                  {val || "Not set"}
                </strong>
              </span>
            );
          })}
          {nonDefining.map((a) => {
            const val = state.attrValues[a.id]?.trim();
            if (!val) return null;
            return (
              <span
                key={a.id}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted-foreground bg-muted/60 border border-border"
              >
                <span>{a.name}:</span>
                <span className="font-medium text-foreground">{val}</span>
              </span>
            );
          })}
        </div>
      </div>

      {/* Locked parent attributes — read-only */}
      {locked.length > 0 && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/30 dark:bg-amber-950/20 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <span className="text-xs font-bold uppercase tracking-wide text-amber-700 dark:text-amber-400">
              Inherited from Base Product (locked)
            </span>
            <span className="text-[10px] text-muted-foreground">
              These blueprint attributes cascade to all variants
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {locked.map((attr) => (
              <LockedAttrDisplay
                key={attr.id}
                label={attr.name}
                value={lockedDisplayValue(attr, parentAttrValues?.[attr.id])}
              />
            ))}
          </div>
        </div>
      )}

      {/* Variant-defining attributes (identity) — editable with delete control */}
      {variantDefining.length > 0 && (
        <div className="rounded-xl border border-violet-200 dark:border-violet-900 bg-violet-50/20 dark:bg-violet-950/10 p-4 space-y-3">
          <div className="flex items-center justify-between gap-1.5 flex-wrap">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-violet-600 dark:text-violet-400" />
              <span className="text-xs font-bold uppercase tracking-wide text-violet-700 dark:text-violet-300">
                Variant Identity Attributes
              </span>
              <span className="rounded-full bg-violet-100 text-violet-800 dark:bg-violet-900/60 dark:text-violet-300 px-2 py-0.2 text-[10px] font-bold">
                Defines SKU
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">
              Attributes defining this specific SKU variant
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {variantDefining.map((attr) => {
              const val = state.attrValues[attr.id]?.trim();
              const inh = getInheritanceStatus(attr.id, val, parentAttrValues);
              return (
                <div
                  key={attr.id}
                  className={cn(
                    "rounded-xl border p-3 shadow-xs space-y-1.5 transition-all bg-card",
                    val
                      ? "border-violet-300 dark:border-violet-700 ring-1 ring-violet-500/10"
                      : "border-border/80 hover:border-violet-300"
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <label className="text-xs font-bold text-foreground truncate" title={attr.name}>
                        {attr.name}
                      </label>
                      <span className="rounded bg-violet-100 text-violet-800 dark:bg-violet-900/50 dark:text-violet-300 px-1.5 py-0.2 text-[9px] font-bold">
                        KEY
                      </span>
                      {inh === "inherited" && (
                        <span className="rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 px-1.5 py-0.2 text-[9px] font-medium border border-slate-200 dark:border-slate-700">
                          Inherited
                        </span>
                      )}
                      {inh === "overridden" && (
                        <span className="rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 px-1.5 py-0.2 text-[9px] font-medium border border-amber-300 dark:border-amber-700">
                          Custom
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttribute(attr.id)}
                      title={`Remove ${attr.name} from this variant`}
                      className="text-muted-foreground/50 hover:text-destructive hover:bg-destructive/10 p-1 rounded transition-colors"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {renderAttrInput(attr)}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Non-defining attributes — editable with delete control */}
      {nonDefining.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                Specification Attributes
              </span>
              <span className="text-[10px] text-muted-foreground bg-muted px-2 py-0.5 rounded-full font-medium">
                {nonDefining.length} specs
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">Additional SKU specs</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {nonDefining.map((attr) => {
              const val = state.attrValues[attr.id]?.trim();
              const inh = getInheritanceStatus(attr.id, val, parentAttrValues);
              return (
              <div
                key={attr.id}
                className="rounded-xl border border-border/80 bg-card p-3 shadow-2xs space-y-1.5 hover:border-border transition-colors"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <label className="text-xs font-semibold text-foreground truncate" title={attr.name}>
                      {attr.name}
                    </label>
                    <span className="rounded bg-muted px-1.5 py-0.2 text-[9px] font-medium text-muted-foreground">
                      {attr.data_type}
                    </span>
                    {inh === "inherited" && (
                      <span className="rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 px-1.5 py-0.2 text-[9px] font-medium border border-slate-200 dark:border-slate-700">
                        Inherited
                      </span>
                    )}
                    {inh === "overridden" && (
                      <span className="rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 px-1.5 py-0.2 text-[9px] font-medium border border-amber-300 dark:border-amber-700">
                        Custom
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveAttribute(attr.id)}
                    title={`Remove ${attr.name} from this variant`}
                    className="text-muted-foreground/50 hover:text-destructive hover:bg-destructive/10 p-1 rounded transition-colors"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {renderAttrInput(attr)}
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Add Attribute to this Variant control */}
      {unassignedAttrs.length > 0 && (
        <div className="pt-1">
          {addAttrOpen ? (
            <div className="flex items-center gap-2 max-w-lg bg-card border rounded-xl p-2.5 shadow-sm">
              <select
                autoFocus
                className="flex-1 rounded-lg border bg-background px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary"
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) handleAddAttribute(Number(e.target.value));
                }}
              >
                <option value="" disabled>Choose an attribute to add to this variant...</option>
                <optgroup label="Variant Key Attributes">
                  {unassignedAttrs
                    .filter((a) => a.is_variant_defining)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        ★ {a.name} (Key Variant)
                      </option>
                    ))}
                </optgroup>
                <optgroup label="Specification Attributes">
                  {unassignedAttrs
                    .filter((a) => !a.is_variant_defining)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.data_type})
                      </option>
                    ))}
                </optgroup>
              </select>
              <button
                type="button"
                onClick={() => setAddAttrOpen(false)}
                className="rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-muted font-medium"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAddAttrOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-primary/50 bg-primary/5 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/10 transition-colors shadow-2xs cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> + Add Attribute to this Variant
            </button>
          )}
        </div>
      )}
    </div>
  )}

  {/* Pricing & Inventory (When Pricing or All) */}
  {(activeSection === "pricing" || activeSection === "all") && (
    <div className="space-y-4">
      <div className="mb-2">
        <label className="text-xs font-medium">SKU / Product ID *</label>
        <input
          type="text"
          className="mt-1 w-full rounded-lg border bg-background px-3 py-1.5 text-sm font-mono font-semibold"
          value={state.sku}
          onChange={(e) => set("sku", e.target.value)}
        />
        <p className="mt-1 text-[11px] text-muted-foreground">Changing this updates the linked PIM and operational product identifiers.</p>
      </div>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pricing &amp; Inventory</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <label className="text-xs font-medium">Selling Price *</label>
          <div className="relative mt-1">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
            <input
              type="number"
              step="0.01"
              className="w-full rounded-lg border bg-background pl-6 pr-3 py-1.5 text-sm"
              value={state.price}
              onChange={(e) => set("price", e.target.value)}
            />
          </div>
        </div>
        <div>
          <label className="text-xs font-medium">Cost Price</label>
          <div className="relative mt-1">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
            <input
              type="number"
              step="0.01"
              className="w-full rounded-lg border bg-background pl-6 pr-3 py-1.5 text-sm"
              value={state.cost_price}
              onChange={(e) => set("cost_price", e.target.value)}
              placeholder="0.00"
            />
          </div>
        </div>
        <div>
          <label className="text-xs font-medium text-indigo-700 dark:text-indigo-300">Wholesale Price (B2B)</label>
          <div className="relative mt-1">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
            <input
              type="number"
              min="0"
              step="0.01"
              className="w-full rounded-lg border border-indigo-200 dark:border-indigo-800 bg-background pl-6 pr-3 py-1.5 text-sm"
              value={state.wholesale_price}
              onChange={(e) => set("wholesale_price", e.target.value)}
              placeholder="0.00"
            />
          </div>
        </div>
        <div>
          <label htmlFor={`f-barcode-${variant.id}`} className="text-xs font-medium">Barcode</label>
          <input
            id={`f-barcode-${variant.id}`}
            type="text"
            className="mt-1 w-full rounded-lg border bg-background px-3 py-1.5 text-sm font-mono"
            value={state.barcode}
            onChange={(e) => set("barcode", e.target.value)}
            placeholder="EAN/UPC"
          />
        </div>
        <div>
          <label htmlFor="f-reorder-level" className="text-xs font-medium">Reorder Level</label>
          <input
            id="f-reorder-level"
            type="number"
            className="mt-1 w-full rounded-lg border bg-background px-3 py-1.5 text-sm"
            value={state.reorder_level}
            onChange={(e) => set("reorder_level", e.target.value)}
          />
        </div>
      </div>

      {(() => {
        const cs = variant.costing_summary;
        const prodCost = Number(state.cost_price || 0) > 0 ? Number(state.cost_price) : Number(cs?.product_cost || 0);
        const accCost = Number(cs?.accessories_cost || 0);
        const totalCost = prodCost + accCost;
        const sellPrice = Number(state.price || cs?.selling_price || 0);
        const netProfit = sellPrice - totalCost;
        const marginPct = sellPrice > 0 ? (netProfit / sellPrice) * 100 : 0;
        const addonsCost = Number(cs?.addons_cost || 0);
        const addonsSale = Number(cs?.addons_selling_price || 0);
        return (
          <div className="rounded-lg border border-border/80 bg-muted/25 p-3 space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Costing, Accessories &amp; Net Margin
              </span>
              {cs && cs.accessories_count > 0 && (
                <span className="text-[11px] text-muted-foreground">
                  Includes {cs.accessories_count} attached item{cs.accessories_count !== 1 ? "s" : ""}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-6 text-xs">
              <div className="rounded border bg-background px-2.5 py-1.5">
                <div className="text-[10px] text-muted-foreground">Product Cost</div>
                <div className="font-semibold tabular-nums">{formatRupee(prodCost)}</div>
              </div>
              <div className="rounded border bg-background px-2.5 py-1.5">
                <div className="text-[10px] text-muted-foreground">+ Included Acc.</div>
                <div className="font-semibold tabular-nums">{formatRupee(accCost)}</div>
              </div>
              <div className="rounded border bg-background px-2.5 py-1.5">
                <div className="text-[10px] text-muted-foreground">= Total Cost</div>
                <div className="font-bold tabular-nums">{formatRupee(totalCost)}</div>
              </div>
              <div className="rounded border bg-background px-2.5 py-1.5">
                <div className="text-[10px] text-muted-foreground">Selling Price</div>
                <div className="font-bold tabular-nums text-primary">{formatRupee(sellPrice)}</div>
              </div>
              <div className="rounded border bg-background px-2.5 py-1.5">
                <div className="text-[10px] text-muted-foreground">Net Profit</div>
                <div className={`font-bold tabular-nums ${netProfit >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                  {netProfit >= 0 ? "+" : ""}{formatRupee(netProfit)}
                </div>
              </div>
              <div className="rounded border bg-background px-2.5 py-1.5">
                <div className="text-[10px] text-muted-foreground">Profit % (Selling)</div>
                <div className={`font-bold tabular-nums ${sellPrice <= 0 ? "text-muted-foreground" : marginPct >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                  {sellPrice > 0 ? `${marginPct.toFixed(2)}%` : "—"}
                </div>
              </div>
            </div>
            {(addonsCost > 0 || addonsSale > 0) && (
              <div className="text-[11px] text-muted-foreground flex flex-wrap gap-3 pt-1">
                <span>Optional Paid Add-ons Cost: <strong className="text-foreground">{formatRupee(addonsCost)}</strong></span>
                <span>Add-on Sale Price: <strong className="text-foreground">+{formatRupee(addonsSale)}</strong></span>
                {cs && (
                  <span>
                    Combined Margin: <strong className="text-emerald-700 dark:text-emerald-400">{formatRupee(Number(cs.with_addons_net_profit))} ({Number(cs.with_addons_margin_percent).toFixed(2)}%)</strong>
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  )}

  {/* Warranty, Description & Relations (When Warranty or All) */}
  {(activeSection === "warranty" || activeSection === "all") && (
    <div className="space-y-4">
      {/* Variant Warranty Information Override */}
      <div className="rounded-lg border border-border/70 bg-background/80 p-3.5 space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <span className="text-xs font-semibold uppercase tracking-wide">Variant Warranty Information</span>
          </div>
          <label className="flex items-center gap-1.5 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={state.has_custom_warranty}
              onChange={(e) => {
                const checked = e.target.checked;
                setState((s) => ({
                  ...s,
                  has_custom_warranty: checked,
                  ...(checked ? {
                    warranty_enabled: s.warranty_enabled ?? parentWarranty?.warranty_enabled ?? true,
                    warranty_months_manufacturing: s.warranty_months_manufacturing || String(parentWarranty?.warranty_months_manufacturing ?? 12),
                    warranty_months_structural: s.warranty_months_structural || String(parentWarranty?.warranty_months_structural ?? 0),
                    warranty_months_extended_max: s.warranty_months_extended_max || String(parentWarranty?.warranty_months_extended_max ?? 0),
                    extended_warranty_cost_percentage: s.extended_warranty_cost_percentage || String(parentWarranty?.extended_warranty_cost_percentage ?? "0.00"),
                  } : {}),
                }));
              }}
              className="accent-primary"
            />
            <span>Override Base Warranty</span>
          </label>
        </div>

        {!state.has_custom_warranty ? (
          <div className="rounded-md bg-muted/40 p-2.5 text-xs text-muted-foreground flex items-center justify-between flex-wrap gap-2">
            <span>
              Inheriting base warranty: {parentWarranty?.warranty_enabled ? `${parentWarranty.warranty_months_manufacturing || 12}m manufacturing, ${parentWarranty.warranty_months_structural || 0}m structural, ${parentWarranty.warranty_months_extended_max || 0}m ext (${parentWarranty.extended_warranty_cost_percentage || 0}%)` : "Warranty disabled on base product"}
            </span>
            <button
              type="button"
              onClick={() => {
                setState((s) => ({
                  ...s,
                  has_custom_warranty: true,
                  warranty_enabled: parentWarranty?.warranty_enabled ?? true,
                  warranty_months_manufacturing: String(parentWarranty?.warranty_months_manufacturing ?? 12),
                  warranty_months_structural: String(parentWarranty?.warranty_months_structural ?? 0),
                  warranty_months_extended_max: String(parentWarranty?.warranty_months_extended_max ?? 0),
                  extended_warranty_cost_percentage: String(parentWarranty?.extended_warranty_cost_percentage ?? "0.00"),
                }));
              }}
              className="text-[11px] text-primary hover:underline font-semibold"
            >
              Customize Warranty for this SKU
            </button>
          </div>
        ) : (
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={state.warranty_enabled}
                  onChange={(e) => setState((s) => ({ ...s, warranty_enabled: e.target.checked }))}
                  className="accent-primary h-3.5 w-3.5"
                />
                <span>Enable Warranty for this variant</span>
              </label>
              <button
                type="button"
                onClick={() => setState((s) => ({ ...s, has_custom_warranty: false }))}
                className="text-[11px] text-muted-foreground hover:text-foreground"
              >
                Revert to Base Product Warranty
              </button>
            </div>

            {state.warranty_enabled && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="text-[11px] font-medium text-muted-foreground block mb-1">Manufacturing (Months)</label>
                  <input
                    type="number"
                    min="0"
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs bg-background"
                    value={state.warranty_months_manufacturing}
                    onChange={(e) => set("warranty_months_manufacturing", e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-muted-foreground block mb-1">Structural (Months)</label>
                  <input
                    type="number"
                    min="0"
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs bg-background"
                    value={state.warranty_months_structural}
                    onChange={(e) => set("warranty_months_structural", e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-muted-foreground block mb-1">Extended Max (Months)</label>
                  <input
                    type="number"
                    min="0"
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs bg-background"
                    value={state.warranty_months_extended_max}
                    onChange={(e) => set("warranty_months_extended_max", e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-[11px] font-medium text-muted-foreground block mb-1">Extended Cost (%)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs bg-background"
                    value={state.extended_warranty_cost_percentage}
                    onChange={(e) => set("extended_warranty_cost_percentage", e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Variant Description Override */}
      <div className="rounded-lg border border-border/70 bg-background/80 p-3.5 space-y-2">
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold text-foreground">Variant Description (optional)</label>
          {state.description && (
            <button
              type="button"
              onClick={() => set("description", "")}
              className="text-[11px] text-muted-foreground hover:text-destructive transition-colors"
            >
              Clear Override
            </button>
          )}
        </div>
        <textarea
          rows={2}
          className="w-full rounded-lg border bg-background px-3 py-1.5 text-xs focus:ring-1 focus:ring-primary"
          value={state.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="Override product description specifically for this SKU variant..."
        />
        <p className="text-[11px] text-muted-foreground">
          {state.description ? "Custom description active for this variant." : "Inherits base product description unless overridden."}
        </p>
      </div>

      {/* Related Products / BOM */}
      {productId && variant.sku && (
        <div className="border-t border-border mt-2 pt-4">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Relations & Add-ons</h4>
          <RelatedProductsSection
            key={`${variant.sku}-${relationsKey}`}
            productId={productId}
            productName={variant.variant_label || variant.sku}
            saving={saving}
            lockedParentVariantSku={variant.sku}
          />
        </div>
      )}
    </div>
  )}

      {saveError && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive">
          {saveError}
        </div>
      )}

        </div>

        {/* Sticky Footer Actions */}
        <div className="border-t border-border px-6 py-3.5 bg-muted/30 flex items-center justify-between shrink-0 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            {synced && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" /> Changes saved &amp; synced to catalog
              </span>
            )}
            <span className="text-[11px] text-muted-foreground hidden md:inline">
              Tip: Press <kbd className="px-1.5 py-0.5 rounded border bg-background font-mono text-[10px]">Esc</kbd> to cancel, <kbd className="px-1.5 py-0.5 rounded border bg-background font-mono text-[10px]">Ctrl+S</kbd> to save
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleClose}
              disabled={saving}
              className="rounded-xl border border-input bg-background px-4 py-2 text-xs font-semibold text-foreground hover:bg-muted transition"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSave(false)}
              disabled={saving || !state.price}
              className="inline-flex items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition disabled:opacity-50"
              title="Save changes and keep pop-up window open"
            >
              Save &amp; Keep Open
            </button>
            <button
              type="button"
              onClick={() => void handleSave(true)}
              disabled={saving || !state.price}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-5 py-2 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 transition disabled:opacity-50"
              title="Save changes and close pop-up window"
            >
              {saving ? (
                <>
                  <RefreshCcw className="h-3.5 w-3.5 animate-spin" /> Saving…
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" /> Save &amp; Close
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function VariantManager({
  productId,
  productCode,
  productName,
  basePrice,
  variants,
  allAttributes,
  onRefresh,
  lockedAttributes,
  parentAttrValues,
  onAddOption,
  templateAttributes,
  parentBrand,
  parentWarranty,
}: Props) {
  const [wbAttributes, setWbAttributes] = useState<WorkbenchAttribute[]>([]);
  const [selectedAttrIds, setSelectedAttrIds] = useState<Set<number>>(new Set());
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  const [form, setForm] = useState<NewVariantForm>(() => emptyForm(parentBrand));
  const [saving, setSaving] = useState(false);

  // Editing variant modal state
  const [editingVariantId, setEditingVariantId] = useState<number | null>(null);
  const [copyModalTarget, setCopyModalTarget] = useState<PimVariant | null>(null);
  const [historyVariant, setHistoryVariant] = useState<PimVariant | null>(null);
  const [relationsKey, setRelationsKey] = useState(0);

  const editingVariant = useMemo(
    () => (editingVariantId != null ? variants.find((v) => v.id === editingVariantId) ?? null : null),
    [variants, editingVariantId]
  );

  useEffect(() => {
    if (activePanel === "generate" && productCode) {
      pimService.getWorkbenchAttributes(productCode).then((data) => {
        setWbAttributes(data.attributes);
        const selected = new Set<number>();
        data.attributes.forEach((a: WorkbenchAttribute) => { if (a.is_selected_for_variants) selected.add(a.id); });
        setSelectedAttrIds(selected);
      });
    }
  }, [activePanel, productCode]);

  const toggleAttrSelection = (id: number) => {
    const next = new Set(selectedAttrIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelectedAttrIds(next);
  };

  // Quick-add in the Auto-Generate panel. Generation combines each ticked
  // attribute's saved values, so a value (typed, or borrowed from a same-named
  // attribute in another category) is saved on the attribute first.
  const [wbDraft, setWbDraft] = useState<Record<number, string>>({});
  const [wbBusyId, setWbBusyId] = useState<number | null>(null);
  const [wbErrors, setWbErrors] = useState<Record<number, string>>({});

  // Workbench attributes carry a lighter shape; the quick-add helpers take a full attribute.
  const asCategoryAttribute = useCallback(
    (wb: WorkbenchAttribute): PimCategoryAttribute =>
      allAttributes.find((a) => a.id === wb.id) ?? {
        id: wb.id,
        name: wb.name,
        slug: wb.slug,
        data_type: wb.data_type as PimCategoryAttribute["data_type"],
        is_required: false,
        is_variant_defining: wb.is_variant_defining,
        min_value: null,
        max_value: null,
        display_order: 0,
        options: wb.options.map((o, i) => ({
          id: o.id,
          value: o.value,
          display_name: o.display_name,
          display_order: i,
          extra_cost: o.extra_cost ?? 0,
        })),
      },
    [allAttributes],
  );

  const addWorkbenchValue = async (wb: WorkbenchAttribute, raw: string) => {
    const value = raw.trim();
    if (!value || !onAddOption) return;
    setWbBusyId(wb.id);
    setWbErrors((prev) => ({ ...prev, [wb.id]: "" }));
    try {
      const option = await onAddOption(asCategoryAttribute(wb), value);
      setWbAttributes((prev) =>
        prev.map((a) =>
          a.id !== wb.id || a.options.some((o) => o.id === option.id)
            ? a
            : {
                ...a,
                option_count: a.option_count + 1,
                options: [
                  ...a.options,
                  { id: option.id, value: option.value, display_name: option.display_name, extra_cost: option.extra_cost },
                ],
              },
        ),
      );
      setWbDraft((prev) => ({ ...prev, [wb.id]: "" }));
      setPreviewData(null); // a new value changes the combinations
    } catch (err: unknown) {
      setWbErrors((prev) => ({ ...prev, [wb.id]: (err as { message?: string })?.message ?? "Could not add value." }));
    } finally {
      setWbBusyId(null);
    }
  };

  // Table state
  const [search, setSearch] = useState("");
  const [filterAttr, setFilterAttr] = useState<Record<string, string>>({});
  const [sortField, setSortField] = useState<SortField>("sku");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  // Inline price/stock edit (quick)
  const [editingStock, setEditingStock] = useState<number | null>(null);
  const [stockQty, setStockQty] = useState("");
  const [editingPrice, setEditingPrice] = useState<number | null>(null);
  const [priceVal, setPriceVal] = useState("");

  // Generate state
  const [pricingRules, setPricingRules] = useState<Record<string, string>>({});
  const [clearExisting, setClearExisting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genResult, setGenResult] = useState<{ created: number; skipped: number; total: number } | null>(null);
  const [previewData, setPreviewData] = useState<{
    total_combinations: number; price_range: { min: number; max: number };
    sample_skus: { sku: string; price: number; attributes: Record<string, string> }[];
  } | null>(null);

  // Bulk price state
  const [bulkMode, setBulkMode] = useState<"percent" | "fixed">("percent");
  const [bulkAmount, setBulkAmount] = useState("");
  const [bulkApplying, setBulkApplying] = useState(false);

  // Image upload
  const [uploadingImage, setUploadingImage] = useState<number | null>(null);

  // QR label printing
  const [printItem, setPrintItem] = useState<QRLabelItem | null>(null);
  const [bulkPrintItems, setBulkPrintItems] = useState<QRLabelItem[] | null>(null);

  const handleImageUpload = async (id: number, file: File) => {
    setUploadingImage(id);
    try { await pimService.updateVariantImage(id, file); onRefresh(); }
    catch { /* */ } finally { setUploadingImage(null); }
  };

  const stats = useMemo(() => {
    if (variants.length === 0) return null;
    const prices = variants.map((v) => Number(v.price));
    const totalStock = variants.reduce((s, v) => s + v.quantity_on_hand, 0);
    const lowStock = variants.filter((v) => v.is_low_stock).length;
    const active = variants.filter((v) => v.is_active).length;
    return { total: variants.length, active, minPrice: Math.min(...prices), maxPrice: Math.max(...prices), totalStock, lowStock };
  }, [variants]);

  const attrFilters = useMemo(() => {
    const map: Record<string, Set<string>> = {};
    for (const v of variants) {
      for (const av of v.attribute_values) {
        if (!map[av.attribute_slug]) map[av.attribute_slug] = new Set();
        map[av.attribute_slug].add(av.value_text);
      }
    }
    return map;
  }, [variants]);

  const filtered = useMemo(() => {
    let list = variants;
    if (search) {
      const q = search.toLowerCase();
      list = list.filter((v) =>
        v.sku.toLowerCase().includes(q) ||
        v.variant_label.toLowerCase().includes(q) ||
        v.attribute_values.some((a) => a.value_text.toLowerCase().includes(q))
      );
    }
    for (const [slug, value] of Object.entries(filterAttr)) {
      if (!value) continue;
      list = list.filter((v) => v.attribute_values.some((a) => a.attribute_slug === slug && a.value_text === value));
    }
    list = [...list].sort((a, b) => {
      let cmp = 0;
      if (sortField === "sku") cmp = a.sku.localeCompare(b.sku);
      else if (sortField === "price") cmp = Number(a.price) - Number(b.price);
      else cmp = a.quantity_on_hand - b.quantity_on_hand;
      return sortDir === "asc" ? cmp : -cmp;
    });
    return list;
  }, [variants, search, filterAttr, sortField, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageVariants = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortField(field); setSortDir("asc"); }
  };
  const sortIcon = (field: SortField) => sortField === field ? (sortDir === "asc" ? " ↑" : " ↓") : "";

  const allPageSelected = pageVariants.length > 0 && pageVariants.every((v) => selected.has(v.id));
  const toggleAll = () => {
    const next = new Set(selected);
    if (allPageSelected) pageVariants.forEach((v) => next.delete(v.id));
    else pageVariants.forEach((v) => next.add(v.id));
    setSelected(next);
  };
  const toggleOne = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
  };

  const handleCreate = async () => {
    if (!form.sku || !form.price) return;
    setSaving(true);
    try {
      await pimService.createVariant(productId, {
        sku: form.sku, barcode: form.barcode || undefined, price: form.price,
        cost_price: form.cost_price || undefined,
        wholesale_price: form.wholesale_price.trim() ? form.wholesale_price.trim() : null,
        brand: form.brand ? form.brand.trim() : undefined,
        quantity_on_hand: Number(form.quantity_on_hand), reorder_level: Number(form.reorder_level),
        attribute_values: Object.entries(form.attrValues)
          .filter(([, v]) => v)
          .map(([attrIdStr, v]) => {
            const attrId = Number(attrIdStr);
            const attrMeta = allAttributes.find((a) => a.id === attrId) || templateAttributes?.find((a) => a.id === attrId);
            const trimmed = (v ?? "").trim();
            const item: { attribute: number; value_text: string; value_number?: number | null; value_boolean?: boolean | null } = {
              attribute: attrId,
              value_text: trimmed,
            };
            if (attrMeta?.data_type === "NUMBER" || attrMeta?.data_type === "DECIMAL") {
              item.value_number = trimmed ? Number(trimmed) : null;
            } else if (attrMeta?.data_type === "BOOLEAN") {
              item.value_boolean = trimmed.toLowerCase() === "yes" ? true : trimmed.toLowerCase() === "no" ? false : null;
            }
            return item;
          }),
      });
      setForm(emptyForm(parentBrand));
      setActivePanel(null);
      onRefresh();
    } catch { /* */ } finally { setSaving(false); }
  };

  const handleDelete = async (id: number) => {
    if (!confirm("Delete this variant?")) return;
    await pimService.deleteVariant(id);
    if (editingVariantId === id) setEditingVariantId(null);
    onRefresh();
  };

  const handleToggleActive = async (id: number, current: boolean) => {
    await pimService.patchVariant(id, { is_active: !current });
    onRefresh();
  };

  const handleTogglePublished = async (v: PimVariant) => {
    // Use child_pim_id (the child PimProduct ID) — that's what the publish control API expects.
    // Fall back to variant id; backend also handles ProductVariant IDs via mapping.
    const targetId = v.child_pim_id ?? v.id;
    await patchVariantPublishControl(productId, { variants: [{ id: targetId, is_published: !v.is_published }] });
    onRefresh();
  };

  const handleBulkDelete = async () => {
    if (selected.size === 0) return;
    if (!confirm(`Delete ${selected.size} selected variant(s)?`)) return;
    for (const id of selected) { await pimService.deleteVariant(id); }
    setSelected(new Set());
    onRefresh();
  };

  const handleStockSave = async (id: number) => {
    await pimService.updateStock(id, Number(stockQty));
    setEditingStock(null);
    onRefresh();
  };
  const handlePriceSave = async (id: number) => {
    await pimService.updateVariantPricing(id, priceVal);
    setEditingPrice(null);
    onRefresh();
  };

  const handleSaveVariantEdit = useCallback(async (variantId: number, state: VariantEditState) => {
    const attrPayload = Object.entries(state.attrValues)
      .filter(([attrIdStr]) => state.activeAttrIds.includes(Number(attrIdStr)))
      .map(([attrIdStr, v]) => {
        const attrId = Number(attrIdStr);
        const attrMeta = allAttributes.find((a) => a.id === attrId) || templateAttributes?.find((a) => a.id === attrId);
        const trimmed = (v ?? "").trim();
        const item: { attribute: number; value_text: string; value_number?: number | null; value_boolean?: boolean | null } = {
          attribute: attrId,
          value_text: trimmed,
        };
        if (attrMeta?.data_type === "NUMBER" || attrMeta?.data_type === "DECIMAL") {
          item.value_number = trimmed ? Number(trimmed) : null;
        } else if (attrMeta?.data_type === "BOOLEAN") {
          item.value_boolean = trimmed.toLowerCase() === "yes" ? true : trimmed.toLowerCase() === "no" ? false : null;
        }
        return item;
      });

    await pimService.updateVariantAttributes(variantId, {
      sku: state.sku.trim().slice(0, 150),
      variant_name: state.variant_name ? state.variant_name.trim().slice(0, 255) : undefined,
      price: state.price,
      cost_price: state.cost_price || undefined,
      wholesale_price: state.wholesale_price.trim() ? state.wholesale_price.trim() : null,
      barcode: state.barcode ? state.barcode.trim().slice(0, 100) : undefined,
      reorder_level: state.reorder_level ? Number(state.reorder_level) : undefined,
      brand: state.brand ? state.brand.trim().slice(0, 150) : "",
      description: state.description ? state.description.trim() : "",
      warranty_enabled: state.has_custom_warranty ? state.warranty_enabled : null,
      warranty_months_manufacturing: state.has_custom_warranty ? Number(state.warranty_months_manufacturing || 0) : null,
      warranty_months_structural: state.has_custom_warranty ? Number(state.warranty_months_structural || 0) : null,
      warranty_months_extended_max: state.has_custom_warranty ? Number(state.warranty_months_extended_max || 0) : null,
      extended_warranty_cost_percentage: state.has_custom_warranty ? (state.extended_warranty_cost_percentage || "0.00") : null,
      attribute_values: attrPayload,
      remove_attributes: state.removedAttrIds,
    });
    onRefresh();
  }, [allAttributes, templateAttributes, onRefresh]);

  const handlePreview = useCallback(async () => {
    if (!productCode) return;
    const rules: Record<string, number> = {};
    for (const [k, v] of Object.entries(pricingRules)) { if (v && Number(v)) rules[k] = Number(v); }
    try {
      const data = await pimService.previewVariants(productCode, rules, Array.from(selectedAttrIds));
      setPreviewData(data);
    } catch { /* */ }
  }, [productCode, pricingRules, selectedAttrIds]);

  const handleGenerate = async () => {
    if (!productCode) return;
    setGenerating(true); setGenResult(null);
    const rules: Record<string, number> = {};
    for (const [k, v] of Object.entries(pricingRules)) { if (v && Number(v)) rules[k] = Number(v); }
    try {
      const result = await pimService.generateVariants(productCode, rules, clearExisting, Array.from(selectedAttrIds));
      setGenResult(result); onRefresh();
    } catch { /* */ } finally { setGenerating(false); }
  };

  const handleBulkPrice = async () => {
    if (!bulkAmount || selected.size === 0) return;
    setBulkApplying(true);
    const updates: Record<string, Record<string, unknown>> = {};
    const amt = Number(bulkAmount);
    for (const v of variants) {
      if (!selected.has(v.id)) continue;
      const newPrice = bulkMode === "percent"
        ? Number(v.price) * (1 + amt / 100)
        : Number(v.price) + amt;
      updates[v.sku] = { price: Math.max(0, Math.round(newPrice * 100) / 100) };
    }
    try {
      await pimService.bulkUpdateVariants(productCode, updates);
      setSelected(new Set()); setBulkAmount(""); setActivePanel(null); onRefresh();
    } catch { /* */ } finally { setBulkApplying(false); }
  };

  function variantToLabel(v: PimVariant): QRLabelItem {
    const attrSummary = v.attribute_values.map((a) => a.value_text).filter(Boolean).join(" / ");
    const origin = typeof window !== "undefined" && window.location.origin
      ? window.location.origin
      : "https://subidhafurnitureasansol.com";
    const base = `${origin}/products/${encodeURIComponent(productCode)}`;
    const publicUrl = v.sku && v.sku !== productCode
      ? `${base}?sku=${encodeURIComponent(v.sku)}`
      : base;
    return {
      id: v.id,
      productName: productName ? `${productName}${attrSummary ? ` (${attrSummary})` : ""}` : (v.variant_label || v.sku),
      productCode: productCode,
      sku: v.sku,
      category: attrSummary || undefined,
      price: v.price != null && Number(v.price) > 0 ? Number(v.price) : undefined,
      qrValue: publicUrl,
      publicUrl: publicUrl,
    };
  }

  function handleBulkPrintQR() {
    const selectedVariants = variants.filter((v) => selected.has(v.id));
    if (selectedVariants.length === 0) return;
    setBulkPrintItems(selectedVariants.map(variantToLabel));
  }

  const exportCsv = () => {
    const attrNames = allAttributes.filter((a) => a.is_variant_defining).map((a) => a.name);
    const header = ["SKU", "Barcode", ...attrNames, "Price", "Cost Price", "Stock", "Reorder Level", "Active"].join(",");
    const rows = [header];
    for (const v of filtered) {
      const attrCols = allAttributes
        .filter((a) => a.is_variant_defining)
        .map((a) => {
          const av = v.attribute_values.find((x) => x.attribute === a.id);
          return `"${(av?.value_text ?? "").replace(/"/g, '""')}"`;
        });
      rows.push([
        v.sku, v.barcode ?? "", ...attrCols,
        v.price, v.cost_price ?? "", String(v.quantity_on_hand), String(v.reorder_level),
        v.is_active ? "Yes" : "No",
      ].join(","));
    }
    const blob = new Blob([rows.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `variants-${productCode}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Summary cards */}
      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard icon={Package} label="Total SKUs" value={stats.total} sub={`${stats.active} active`} />
          <StatCard icon={TrendingUp} label="Price Range" value={`${formatRupee(stats.minPrice)} – ${formatRupee(stats.maxPrice)}`} />
          <StatCard icon={BarChart3} label="Total Inventory" value={stats.totalStock} />
          <StatCard icon={AlertTriangle} label="Low Stock" value={stats.lowStock}
            tone={stats.lowStock > 0 ? "warn" : "good"}
            sub={stats.lowStock > 0 ? `${Math.round(stats.lowStock / stats.total * 100)}% need restock` : "All stocked"}
          />
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input type="text" placeholder="Search SKU, attributes..."
            className="w-full rounded-lg border bg-background pl-9 pr-3 py-2 text-sm outline-none focus:border-ring"
            value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <button type="button" onClick={() => setActivePanel(activePanel === "generate" ? null : "generate")}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition ${activePanel === "generate" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
        ><Zap className="h-4 w-4" /> Auto-Generate</button>
        {selected.size > 0 && (
          <button type="button" onClick={() => setActivePanel(activePanel === "bulk-price" ? null : "bulk-price")}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition ${activePanel === "bulk-price" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}
          ><Settings2 className="h-4 w-4" /> Bulk Price ({selected.size})</button>
        )}
        <button type="button" onClick={() => {
          if (activePanel === "add") { setActivePanel(null); setForm(emptyForm(parentBrand)); return; }
          const autoSku = productCode ? generateNextSku(productCode, variants) : "";
          // Pre-fill attributes from the last saved variant (operator only changes what differs)
          const lastVariant = variants.length > 0 ? variants[variants.length - 1] : null;
          const prefillAttrs = lastVariant ? attrValuesFromVariant(lastVariant) : {};
          setForm({ ...emptyForm(parentBrand), sku: autoSku, price: basePrice ?? "", brand: parentBrand ?? "", attrValues: prefillAttrs });
          setActivePanel("add");
        }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
        ><Plus className="h-4 w-4" /> Add SKU</button>
        {variants.length > 0 && (
          <button type="button" onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm text-muted-foreground hover:bg-muted" title="Export CSV">
            <Download className="h-4 w-4" />
          </button>
        )}
        {variants.length >= 2 && (
          <button type="button" onClick={() => setCopyModalTarget(variants[0])}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted transition" title="Copy attributes and relations between variants">
            <Copy className="h-4 w-4 text-amber-600 dark:text-amber-400" /> Copy Attributes
          </button>
        )}
        {selected.size > 0 && (
          <button type="button" onClick={handleBulkPrintQR}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted transition">
            <QrCode className="h-4 w-4" /> Print QR Labels ({selected.size})
          </button>
        )}
        {selected.size > 0 && (
          <button type="button" onClick={handleBulkDelete}
            className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/30 px-3 py-2 text-sm text-destructive hover:bg-destructive/10">
            <Trash2 className="h-4 w-4" /> Delete ({selected.size})
          </button>
        )}
      </div>

      {/* Attribute filters */}
      {Object.keys(attrFilters).length > 0 && (
        <div className="flex flex-wrap gap-2">
          {Object.entries(attrFilters).map(([slug, values]) => (
            <select key={slug} className="rounded-lg border bg-background px-2 py-1.5 text-xs"
              value={filterAttr[slug] ?? ""}
              onChange={(e) => { setFilterAttr({ ...filterAttr, [slug]: e.target.value }); setPage(1); }}>
              <option value="">{slug.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}: All</option>
              {[...values].sort().map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          ))}
          {Object.values(filterAttr).some(Boolean) && (
            <button type="button" onClick={() => { setFilterAttr({}); setPage(1); }}
              className="rounded-lg border px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted">Clear filters</button>
          )}
        </div>
      )}

      {/* Auto-Generate Panel */}
      {activePanel === "generate" && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="font-semibold flex items-center gap-2"><Zap className="h-4 w-4" /> Auto-Generate Variants</h4>
            <button type="button" onClick={() => setActivePanel(null)} className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>
          <p className="text-xs text-muted-foreground">Select attributes to combine into SKUs. Each combination becomes one variant row with attributes pre-mapped.</p>
          {wbAttributes.length === 0 ? (
            <p className="text-sm text-muted-foreground p-4 border rounded-lg bg-background">Loading attributes...</p>
          ) : (
            <>
              <div className="mb-4">
                <h5 className="text-sm font-medium mb-3 flex items-center gap-2"><Database className="h-4 w-4 text-muted-foreground" />1. Select Attributes to Combine</h5>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {wbAttributes.map((attr) => {
                    const optPreview = attr.options.slice(0, 3).map((o) => o.display_name).join(", ") + (attr.options.length > 3 ? ` +${attr.options.length - 3} more` : "");
                    return (
                      <label htmlFor="f-toggleattrselection-attr-id-attr-name-at" key={attr.id} className={`flex items-start gap-3 p-4 rounded-xl border cursor-pointer transition-colors ${selectedAttrIds.has(attr.id) ? 'border-primary bg-primary/5 shadow-sm' : 'bg-background hover:border-primary/50'}`}>
                        <input type="checkbox" className="mt-1 accent-primary h-4 w-4" checked={selectedAttrIds.has(attr.id)} onChange={() => toggleAttrSelection(attr.id)} />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold truncate">{attr.name}</span>
                            <span className="text-[10px] uppercase tracking-wider font-medium text-muted-foreground bg-muted px-1.5 py-0.5 rounded">{attr.data_type}</span>
                          </div>
                          <div className="text-xs text-muted-foreground bg-background border rounded-md px-2 py-1 truncate">
                            {attr.option_count > 0 ? optPreview : "No values yet: tick it, then add values in step 2"}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-3 mb-4">
                <h5 className="text-sm font-medium flex items-center gap-2">
                  2. Values &amp; pricing (add-ons optional)
                  {basePrice && <span className="text-xs font-normal text-muted-foreground bg-muted px-2 py-0.5 rounded-md">Base: ₹{Number(basePrice).toLocaleString("en-IN")}</span>}
                </h5>
                {wbAttributes.filter((a) => selectedAttrIds.has(a.id)).map((attr) => {
                  const templates = onAddOption ? templateValuesFor(asCategoryAttribute(attr), templateAttributes) : [];
                  const busy = wbBusyId === attr.id;
                  const draft = wbDraft[attr.id] ?? "";
                  return (
                    <div key={attr.id} className="bg-background rounded-lg border p-3">
                      <div className="text-sm font-medium mb-2">{attr.name} <span className="text-xs text-muted-foreground">({attr.options.length} values)</span></div>
                      {attr.options.length === 0 && (
                        <p className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                          No values yet, so this attribute would generate 0 SKUs. Add values below{templates.length > 0 ? " or pick from other categories" : ""}.
                        </p>
                      )}
                      {attr.options.length > 0 && (
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                          {attr.options.map((opt) => {
                            const ruleKey = `${attr.slug}::${opt.value}`;
                            return (
                              <div key={opt.id} className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-1.5">
                                <span className="text-xs flex-1 truncate">{opt.display_name}</span>
                                <div className="flex items-center">
                                  <span className="text-xs text-muted-foreground mr-1">+₹</span>
                                  <input type="number" step="100" placeholder="0"
                                    className="w-16 rounded border px-1.5 py-0.5 text-xs text-right bg-background"
                                    value={pricingRules[ruleKey] ?? ""}
                                    onChange={(e) => setPricingRules({ ...pricingRules, [ruleKey]: e.target.value })}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      {onAddOption && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {templates.map((t) => (
                            <button
                              key={t}
                              type="button"
                              disabled={busy}
                              title="From another category: adds it to this attribute"
                              onClick={() => void addWorkbenchValue(attr, t)}
                              className="inline-flex items-center gap-1 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
                            >
                              <Plus className="h-3 w-3" /> {t}
                            </button>
                          ))}
                          <input
                            type="text"
                            aria-label={`New ${attr.name} value`}
                            placeholder={`Add ${attr.name} value`}
                            value={draft}
                            disabled={busy}
                            onChange={(e) => setWbDraft((prev) => ({ ...prev, [attr.id]: e.target.value }))}
                            onKeyDown={(e) => {
                              // Enter would otherwise submit the surrounding product form.
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void addWorkbenchValue(attr, draft);
                              }
                            }}
                            className="w-40 rounded-md border bg-background px-2 py-1 text-xs"
                          />
                          <button
                            type="button"
                            disabled={busy || !draft.trim()}
                            onClick={() => void addWorkbenchValue(attr, draft)}
                            className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/5 px-2 py-1 text-xs font-semibold text-primary hover:bg-primary/10 disabled:opacity-50"
                          >
                            <Plus className="h-3 w-3" /> Add
                          </button>
                        </div>
                      )}
                      {wbErrors[attr.id] ? <p role="alert" className="mt-1 text-xs text-destructive">{wbErrors[attr.id]}</p> : null}
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={handlePreview} className="inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm hover:bg-muted">
                  <RefreshCw className="h-3.5 w-3.5" /> Preview
                </button>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={clearExisting} onChange={(e) => setClearExisting(e.target.checked)} className="accent-primary" />
                  Clear existing variants first
                </label>
                <button type="button" onClick={handleGenerate} disabled={generating}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
                  <Zap className="h-3.5 w-3.5" /> {generating ? "Generating..." : "Generate All"}
                </button>
              </div>
              {previewData && (
                <div className="rounded-lg border bg-background p-4 space-y-3">
                  <div className="flex gap-4 text-sm">
                    <span><strong>{previewData.total_combinations}</strong> total SKUs</span>
                    <span>Price: <strong>{formatRupee(previewData.price_range.min)}</strong> – <strong>{formatRupee(previewData.price_range.max)}</strong></span>
                  </div>
                  {previewData.sample_skus.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead><tr className="border-b">
                          <th className="px-2 py-1 text-left font-medium text-muted-foreground">Sample SKU</th>
                          <th className="px-2 py-1 text-left font-medium text-muted-foreground">Attributes</th>
                          <th className="px-2 py-1 text-right font-medium text-muted-foreground">Price</th>
                        </tr></thead>
                        <tbody className="divide-y">
                          {previewData.sample_skus.map((s) => (
                            <tr key={s.sku}>
                              <td className="px-2 py-1 font-mono">{s.sku}</td>
                              <td className="px-2 py-1 text-muted-foreground">{Object.values(s.attributes).join(" / ")}</td>
                              <td className="px-2 py-1 text-right">{formatRupee(s.price)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
              {genResult && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30 px-4 py-3 text-sm">
                  Generated <strong>{genResult.created}</strong> new variants
                  {genResult.skipped > 0 && <>, skipped <strong>{genResult.skipped}</strong> (already exist)</>}. Total: <strong>{genResult.total}</strong>.
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Bulk Price Panel */}
      {activePanel === "bulk-price" && selected.size > 0 && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="font-semibold flex items-center gap-2"><Settings2 className="h-4 w-4" /> Bulk Price — {selected.size} variant(s)</h4>
            <button type="button" onClick={() => setActivePanel(null)} className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="text-xs font-medium">Mode</label>
              <select id="f-toggleattrselection-attr-id-attr-name-at" className="mt-1 block w-full rounded-lg border bg-background px-3 py-2 text-sm"
                value={bulkMode} onChange={(e) => setBulkMode(e.target.value as "percent" | "fixed")}>
                <option value="percent">Percentage (%)</option>
                <option value="fixed">Fixed amount (₹)</option>
              </select>
            </div>
            <div>
              <label htmlFor="f-bulkmode-percent-percentage-amount" className="text-xs font-medium">{bulkMode === "percent" ? "Percentage" : "Amount"}</label>
              <input id="f-bulkmode-percent-percentage-amount" type="number" step={bulkMode === "percent" ? "1" : "100"}
                className="mt-1 block w-32 rounded-lg border bg-background px-3 py-2 text-sm"
                value={bulkAmount} onChange={(e) => setBulkAmount(e.target.value)}
                placeholder={bulkMode === "percent" ? "+10 or -5" : "+500"} />
            </div>
            <button type="button" onClick={handleBulkPrice} disabled={bulkApplying || !bulkAmount}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {bulkApplying ? "Applying..." : "Apply"}
            </button>
          </div>
        </div>
      )}

      {/* Add Variant Panel */}
      {activePanel === "add" && (
        <div className="rounded-xl border p-5 space-y-4 bg-muted/20">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold">New Variant (SKU)</h4>
            <button type="button" onClick={() => { setActivePanel(null); setForm(emptyForm(parentBrand)); }} className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="f-sku-auto-generated-editable" className="text-xs font-medium">SKU *
                <span className="ml-1.5 text-[10px] font-normal text-emerald-600 dark:text-emerald-400">auto-generated — editable</span>
              </label>
              <input id="f-sku-auto-generated-editable"
                className="mt-1 w-full rounded-lg border-2 border-primary/40 focus:border-primary px-3 py-1.5 text-sm bg-background font-mono font-semibold"
                value={form.sku}
                onChange={(e) => setForm({ ...form, sku: e.target.value })}
                placeholder="PROD-001-A"
              />
            </div>
            <div>
              <label htmlFor="f-variant-brand" className="text-xs font-medium">Brand (optional)</label>
              <input id="f-variant-brand" className="mt-1 w-full rounded-lg border px-3 py-1.5 text-sm bg-background"
                value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} placeholder={parentBrand || "e.g. Havells, Bajaj..."} />
            </div>
            <div><label htmlFor="f-barcode" className="text-xs font-medium">Barcode</label>
              <input id="f-barcode" className="mt-1 w-full rounded-lg border px-3 py-1.5 text-sm bg-background font-mono"
                value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} placeholder="EAN/UPC (optional)" /></div>
            <div><label htmlFor="f-selling-price" className="text-xs font-medium">Selling Price *</label>
              <input id="f-selling-price" type="number" className="mt-1 w-full rounded-lg border px-3 py-1.5 text-sm bg-background"
                value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="0.00" /></div>
            <div><label htmlFor="f-cost-price" className="text-xs font-medium">Cost Price</label>
              <input id="f-cost-price" type="number" className="mt-1 w-full rounded-lg border px-3 py-1.5 text-sm bg-background"
                value={form.cost_price} onChange={(e) => setForm({ ...form, cost_price: e.target.value })} placeholder="0.00" /></div>
            <div><label htmlFor="f-wholesale-price" className="text-xs font-medium text-indigo-700 dark:text-indigo-300">Wholesale Price (B2B)</label>
              <input id="f-wholesale-price" type="number" min="0" step="0.01" className="mt-1 w-full rounded-lg border border-indigo-200 dark:border-indigo-800 px-3 py-1.5 text-sm bg-background"
                value={form.wholesale_price} onChange={(e) => setForm({ ...form, wholesale_price: e.target.value })} placeholder="0.00" /></div>
            <div><label htmlFor="f-opening-stock" className="text-xs font-medium">Opening Stock</label>
              <input id="f-opening-stock" type="number" className="mt-1 w-full rounded-lg border px-3 py-1.5 text-sm bg-background"
                value={form.quantity_on_hand} onChange={(e) => setForm({ ...form, quantity_on_hand: e.target.value })} /></div>
            <div><label htmlFor="f-reorder-level-2" className="text-xs font-medium">Reorder Level</label>
              <input id="f-reorder-level-2" type="number" className="mt-1 w-full rounded-lg border px-3 py-1.5 text-sm bg-background"
                value={form.reorder_level} onChange={(e) => setForm({ ...form, reorder_level: e.target.value })} /></div>
          </div>
          {allAttributes.length > 0 && (
            <div>
              <p className="text-xs font-medium mb-2 text-muted-foreground">
                Variant Attributes
                <span className="ml-2 text-[10px] font-normal text-muted-foreground/70">
                  (pre-filled from last SKU — change only what differs)
                </span>
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {allAttributes.map((attr) => {
                  const isLocked = lockedAttributes?.has(attr.id);
                  const lockedVal = isLocked
                    ? lockedDisplayValue(attr, parentAttrValues?.[attr.id])
                    : null;
                  if (isLocked) {
                    return (
                      <LockedAttrDisplay key={attr.id} label={attr.name} value={lockedVal ?? "—"} />
                    );
                  }
                  return (
                    <div key={attr.id}>
                      <div className="flex items-center gap-1.5 mb-1">
                        <label className="text-xs font-medium">
                          {attr.name}
                          {attr.is_variant_defining && <Layers className="inline h-3 w-3 ml-1 text-primary" />}
                        </label>
                        {(() => {
                          const inh = getInheritanceStatus(attr.id, form.attrValues[attr.id], parentAttrValues);
                          if (inh === "inherited") {
                            return <span className="rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 px-1.5 py-0.2 text-[9px] font-medium border border-slate-200 dark:border-slate-700">Inherited</span>;
                          }
                          if (inh === "overridden") {
                            return <span className="rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 px-1.5 py-0.2 text-[9px] font-medium border border-amber-300 dark:border-amber-700">Custom</span>;
                          }
                          return null;
                        })()}
                      </div>
                      <AttributeValuePicker
                        attr={attr}
                        value={form.attrValues[attr.id] ?? ""}
                        onChange={(next) => setForm((f) => ({ ...f, attrValues: { ...f.attrValues, [attr.id]: next } }))}
                        onAddOption={onAddOption}
                        templateAttributes={templateAttributes}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={handleCreate} disabled={saving || !form.sku || !form.price}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {saving ? "Saving..." : "Add Variant"}
            </button>
            <button type="button" onClick={() => { setActivePanel(null); setForm(emptyForm()); }}
              className="rounded-lg border px-4 py-2 text-sm hover:bg-muted">Cancel</button>
          </div>
        </div>
      )}

      {/* Variant Table */}
      {variants.length === 0 && activePanel !== "generate" ? (
        <div className="text-center py-10 border rounded-xl">
          <Package className="mx-auto h-10 w-10 text-muted-foreground/40 mb-3" />
          <p className="text-sm text-muted-foreground">No variants yet.</p>
          <p className="text-xs text-muted-foreground mt-1">Add individual SKUs or auto-generate from variant-defining attributes.</p>
        </div>
      ) : variants.length > 0 && (
        <>
          <div className="rounded-xl border overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b">
                  <tr>
                    <th className="px-3 py-2.5 w-8"><input type="checkbox" checked={allPageSelected} onChange={toggleAll} className="accent-primary" /></th>
                    <th className="px-3 py-2.5 w-12 text-center text-muted-foreground">Img</th>
                    <th className="px-3 py-2.5 text-left font-medium text-muted-foreground cursor-pointer select-none" onClick={() => toggleSort("sku")}>SKU{sortIcon("sku")}</th>
                    <th className="px-3 py-2.5 text-left font-medium text-muted-foreground">Attributes</th>
                    <th className="px-3 py-2.5 text-right font-medium text-muted-foreground cursor-pointer select-none" onClick={() => toggleSort("price")}>Selling Price{sortIcon("price")}</th>
                    <th className="px-3 py-2.5 text-right font-medium text-muted-foreground">Cost (Prod + Acc)</th>
                    <th className="px-3 py-2.5 text-right font-medium text-muted-foreground">Net Profit</th>
                    <th className="px-3 py-2.5 text-right font-medium text-muted-foreground">Margin %</th>
                    <th className="px-3 py-2.5 text-right font-medium text-muted-foreground cursor-pointer select-none" onClick={() => toggleSort("quantity_on_hand")}>Stock{sortIcon("quantity_on_hand")}</th>
                    <th className="px-3 py-2.5 text-center font-medium text-muted-foreground w-20">Active</th>
                    <th className="px-3 py-2.5 text-center font-medium text-muted-foreground w-20">Public</th>
                    <th className="px-3 py-2.5 text-center font-medium text-muted-foreground w-24">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {pageVariants.map((v) => (
                    <tr
                      key={v.id}
                      className={`transition-colors ${selected.has(v.id) ? "bg-primary/5" : "hover:bg-muted/30"} ${v.is_low_stock ? "bg-red-50/30 dark:bg-red-950/10" : ""} ${editingVariantId === v.id ? "bg-primary/10" : ""}`}
                    >
                      <td className="px-3 py-2"><input type="checkbox" checked={selected.has(v.id)} onChange={() => toggleOne(v.id)} className="accent-primary" /></td>
                      <td className="px-3 py-2">
                        <div className="relative group w-8 h-8 rounded border bg-muted flex items-center justify-center overflow-hidden">
                          {v.image ? <img src={v.image} alt="Variant" className="w-full h-full object-cover" /> : <ImageIcon className="h-4 w-4 text-muted-foreground/50" />}
                          <label className={`absolute inset-0 flex items-center justify-center cursor-pointer transition-opacity ${uploadingImage === v.id ? "opacity-100 bg-black/20" : "bg-black/50 opacity-0 group-hover:opacity-100"}`}>
                            {uploadingImage === v.id ? <RefreshCw className="h-3 w-3 text-white animate-spin" /> : <Upload className="h-3 w-3 text-white" />}
                            <input type="file" accept="image/*" className="hidden" disabled={uploadingImage === v.id}
                              onChange={(e) => { const file = e.target.files?.[0]; if (file) handleImageUpload(v.id, file); e.target.value = ""; }} />
                          </label>
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setEditingVariantId(v.id)}
                            className="font-mono text-xs font-semibold text-foreground hover:text-primary hover:underline text-left cursor-pointer"
                            title="Click to edit variant specifications"
                          >
                            {v.sku}
                          </button>
                          {(v.brand || v.effective_brand || parentBrand) && (
                            <span
                              className={`inline-flex items-center rounded px-1.5 py-0.2 text-[10px] font-semibold border ${
                                v.brand
                                  ? "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-700"
                                  : "bg-muted text-muted-foreground border-border"
                              }`}
                              title={v.brand ? "Custom Variant Brand Override" : "Inherited from Base Product"}
                            >
                              {v.brand || v.effective_brand || parentBrand}
                            </span>
                          )}
                        </div>
                        {(v.variant_name || v.product_name) && (
                          <div className="text-[11px] text-foreground font-medium truncate max-w-[220px]" title={v.variant_name || v.product_name}>
                            {v.variant_name || v.product_name}
                          </div>
                        )}
                        <div className="flex items-center gap-2 mt-0.5">
                          {v.barcode && <span className="font-mono text-[10px] text-muted-foreground">{v.barcode}</span>}
                          {v.warranty_enabled !== null && v.warranty_enabled !== undefined && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] text-emerald-600 dark:text-emerald-400 font-medium" title="Custom warranty override active">
                              <ShieldCheck className="h-2.5 w-2.5" />
                              Custom Warranty
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className="px-3 py-2 text-xs text-muted-foreground max-w-xs cursor-pointer hover:bg-muted/40 transition-colors"
                        onClick={() => setEditingVariantId(v.id)}
                        title="Click to edit attributes & specifications"
                      >
                        <div className="flex flex-wrap gap-1">
                          {(() => {
                            const chips = v.attribute_values
                              .map((a) => {
                                const display = (a.value_text && a.value_text.trim() !== "")
                                  ? a.value_text
                                  : (a.value_number != null ? String(a.value_number) : a.value_boolean != null ? (a.value_boolean ? "Yes" : "No") : "");
                                const inh = getInheritanceStatus(a.attribute, display, parentAttrValues);
                                return { id: a.attribute, display, name: a.attribute_name, inh };
                              })
                              .filter((c) => c.display);
                            return chips.length > 0 ? (
                              chips.map((c) => (
                                <span
                                  key={c.id}
                                  title={c.name ? `${c.name}: ${c.display} (${c.inh === "inherited" ? "Inherited from Blueprint" : c.inh === "overridden" ? "Custom Override" : "Variant Specific"})` : c.display}
                                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] border ${
                                    c.inh === "inherited"
                                      ? "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700"
                                      : c.inh === "overridden"
                                      ? "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-700 font-medium"
                                      : "bg-muted text-foreground border-border"
                                  }`}
                                >
                                  <span>{c.display}</span>
                                  {c.inh === "inherited" && <span className="text-[9px] opacity-70">Inherited</span>}
                                  {c.inh === "overridden" && <span className="text-[9px] font-semibold text-amber-700 dark:text-amber-400">Custom</span>}
                                </span>
                              ))
                            ) : (
                              <span className="text-muted-foreground/40 italic text-[11px]">No attributes mapped</span>
                            );
                          })()}
                        </div>
                      </td>
                      {/* Price inline edit */}
                      <td className="px-3 py-2 text-right">
                        {editingPrice === v.id ? (
                          <div className="flex items-center justify-end gap-1">
                            <input type="number" className="w-24 rounded border px-2 py-1 text-xs" value={priceVal} onChange={(e) => setPriceVal(e.target.value)} autoFocus />
                            <button type="button" onClick={() => handlePriceSave(v.id)} className="text-green-600 hover:text-green-700"><Check className="h-3.5 w-3.5" /></button>
                            <button type="button" onClick={() => setEditingPrice(null)} className="text-muted-foreground hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
                          </div>
                        ) : (
                          <button className="tabular-nums hover:underline font-medium" onClick={() => { setEditingPrice(v.id); setPriceVal(v.price); }}>
                            {formatRupee(Number(v.price))}
                          </button>
                        )}
                      </td>
                      {/* Cost (Product + Accessories) */}
                      <td className="px-3 py-2 text-right text-xs tabular-nums">
                        {(() => {
                          const cs = v.costing_summary;
                          const prodCost = cs ? Number(cs.product_cost || 0) : Number(v.cost_price || 0);
                          const accCost = cs ? Number(cs.accessories_cost || 0) : 0;
                          const totalCost = cs ? Number(cs.total_cost || 0) : prodCost;
                          return (
                            <div>
                              <div className="font-semibold text-foreground">{formatRupee(totalCost)}</div>
                              {(prodCost > 0 || accCost > 0) && (
                                <div className="text-[10px] text-muted-foreground">
                                  {formatRupee(prodCost)}{accCost > 0 ? ` + ${formatRupee(accCost)} acc` : ""}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      {/* Net Profit */}
                      <td className="px-3 py-2 text-right text-xs tabular-nums">
                        {(() => {
                          const cs = v.costing_summary;
                          const sell = Number(v.price || 0);
                          const totalCost = cs ? Number(cs.total_cost || 0) : Number(v.cost_price || 0);
                          const net = sell - totalCost;
                          return (
                            <span className={`font-semibold ${net >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                              {net >= 0 ? "+" : ""}{formatRupee(net)}
                            </span>
                          );
                        })()}
                      </td>
                      {/* Margin % of Selling Price */}
                      <td className="px-3 py-2 text-right text-xs tabular-nums">
                        {(() => {
                          const cs = v.costing_summary;
                          const sell = Number(v.price || 0);
                          const totalCost = cs ? Number(cs.total_cost || 0) : Number(v.cost_price || 0);
                          const net = sell - totalCost;
                          const pct = sell > 0 ? (net / sell) * 100 : 0;
                          return sell > 0 ? (
                            <span className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                              pct >= 0
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"
                                : "bg-rose-50 text-rose-700 dark:bg-rose-950/30 dark:text-rose-300"
                            }`}>
                              {pct.toFixed(1)}%
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          );
                        })()}
                      </td>
                      {/* Stock inline edit */}
                      <td className="px-3 py-2 text-right">
                        {editingStock === v.id ? (
                          <div className="flex items-center justify-end gap-1">
                            <input type="number" className="w-20 rounded border px-2 py-1 text-xs" value={stockQty} onChange={(e) => setStockQty(e.target.value)} autoFocus />
                            <button type="button" onClick={() => handleStockSave(v.id)} className="text-green-600 hover:text-green-700"><Check className="h-3.5 w-3.5" /></button>
                            <button type="button" onClick={() => setEditingStock(null)} className="text-muted-foreground hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
                          </div>
                        ) : (
                          <button className={`tabular-nums hover:underline ${v.is_low_stock ? "text-red-600 font-medium" : ""}`}
                            onClick={() => { setEditingStock(v.id); setStockQty(String(v.quantity_on_hand)); }}>
                            {v.quantity_on_hand}{v.is_low_stock && <span className="ml-1 text-[10px]">(low)</span>}
                          </button>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <button type="button" title={v.is_active ? "Deactivate" : "Activate"}
                          onClick={() => void handleToggleActive(v.id, v.is_active)}
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${v.is_active ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400 hover:bg-emerald-200" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}>
                          {v.is_active ? "Active" : "Inactive"}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-center">
                        <button type="button" title={v.is_published ? "Set to draft (hide from public)" : "Publish (show on public site)"}
                          onClick={() => void handleTogglePublished(v)}
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${v.is_published ? "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-400 hover:bg-violet-200" : "bg-muted text-muted-foreground hover:bg-muted/80"}`}>
                          {v.is_published ? "Live" : "Draft"}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            title="Edit variant attributes, pricing & specifications"
                            onClick={() => setEditingVariantId(v.id)}
                            className={`rounded-md border p-1 text-xs font-medium transition ${
                              editingVariantId === v.id
                                ? "bg-primary text-primary-foreground border-primary"
                                : "text-muted-foreground hover:bg-primary/10 hover:text-primary hover:border-primary/30"
                            }`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button type="button"
                            title="Copy attributes & relations from another variant"
                            onClick={() => setCopyModalTarget(v)}
                            className="rounded-md border p-1 text-muted-foreground hover:bg-muted hover:text-amber-600 transition">
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="View variant edit history & snapshots"
                            onClick={() => setHistoryVariant(v)}
                            className="rounded-md border p-1 text-muted-foreground hover:bg-muted hover:text-indigo-600 transition">
                            <History className="h-3.5 w-3.5" />
                          </button>
                          <button type="button" title="Print QR label"
                            onClick={() => setPrintItem(variantToLabel(v))}
                            className="rounded-md border p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition">
                            <QrCode className="h-3.5 w-3.5" />
                          </button>
                          <button type="button" onClick={() => handleDelete(v.id)} className="text-destructive/60 hover:text-destructive">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t bg-muted/30 px-4 py-2">
                <div className="text-xs text-muted-foreground">
                  {filtered.length} variant{filtered.length !== 1 ? "s" : ""}{filtered.length !== variants.length ? ` (filtered from ${variants.length})` : ""}
                </div>
                <div className="flex items-center gap-1">
                  <button disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} className="rounded-md border p-1.5 hover:bg-background disabled:opacity-30"><ChevronLeft className="h-3.5 w-3.5" /></button>
                  <span className="px-2 text-xs tabular-nums">{safePage} / {totalPages}</span>
                  <button disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)} className="rounded-md border p-1.5 hover:bg-background disabled:opacity-30"><ChevronRight className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {(printItem || (bulkPrintItems && bulkPrintItems.length > 0)) && (
        <QRLabelPrintModal
          item={printItem}
          items={bulkPrintItems ?? undefined}
          onClose={() => {
            setPrintItem(null);
            setBulkPrintItems(null);
          }}
        />
      )}

      {copyModalTarget && (
        <CopyVariantModal
          targetVariant={copyModalTarget}
          allVariants={variants}
          onClose={() => setCopyModalTarget(null)}
          onSuccess={(updatedVariant) => {
            onRefresh();
            setRelationsKey((k) => k + 1);
          }}
        />
      )}

      {editingVariant && (
        <VariantEditModal
          variant={editingVariant}
          allAttributes={allAttributes}
          lockedAttributes={lockedAttributes}
          parentAttrValues={parentAttrValues}
          productId={productId}
          productName={productName}
          onSave={(state) => handleSaveVariantEdit(editingVariant.id, state)}
          onClose={() => setEditingVariantId(null)}
          onAddOption={onAddOption}
          templateAttributes={templateAttributes}
          onOpenCopyModal={(tgt) => setCopyModalTarget(tgt)}
          relationsKey={relationsKey}
          parentBrand={parentBrand}
          parentWarranty={parentWarranty}
        />
      )}

      <VariantHistoryDrawer
        open={Boolean(historyVariant)}
        onClose={() => setHistoryVariant(null)}
        variant={historyVariant}
      />
    </div>
  );
}
