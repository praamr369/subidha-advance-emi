"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, PackagePlus, Search } from "lucide-react";

import Modal from "@/components/ui/modal";
import { accountingErrorMessage, accountingMoney } from "@/components/accounting/shared";
import { addPostDeliveryItemToDirectSale, addPostDeliveryItemToInvoice } from "@/services/billing";
import { searchBillingProducts, type BillingProductSearchRow } from "@/services/direct-sale-workspace";
import ProductAttributeBadges, { ProductThumbnail } from "@/components/ui/ProductAttributeBadges";

const INPUT_CLASS =
  "w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20";

export type PostDeliveryParentLineOption = {
  id?: number | null;
  description?: string | null;
  is_accessory?: boolean | null;
  is_service?: boolean | null;
};

type AddPostDeliveryItemModalProps = {
  open: boolean;
  onClose: () => void;
  directSaleId?: number | null;
  invoiceId?: number | null;
  documentLabel: string;
  taxMode?: string | null;
  existingLines?: PostDeliveryParentLineOption[];
  onAdded?: () => void | Promise<void>;
};

export default function AddPostDeliveryItemModal({
  open,
  onClose,
  directSaleId,
  invoiceId,
  documentLabel,
  taxMode,
  existingLines = [],
  onAdded,
}: AddPostDeliveryItemModalProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const [products, setProducts] = useState<BillingProductSearchRow[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<BillingProductSearchRow | null>(null);

  const [quantity, setQuantity] = useState("1");
  const [freeIncluded, setFreeIncluded] = useState(false);
  const [unitPrice, setUnitPrice] = useState("0.00");
  const [catalogRate, setCatalogRate] = useState("0.00");
  const [discountAmount, setDiscountAmount] = useState("0.00");
  const [description, setDescription] = useState("");
  const [parentLineId, setParentLineId] = useState("");
  const [deductStock, setDeductStock] = useState(true);
  const [reason, setReason] = useState("Post-delivery forgotten item add-on");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attemptIdempotencyKeyRef = useRef<string | null>(null);

  const parentCandidates = useMemo(
    () =>
      existingLines.filter(
        (line) => line.id && !line.is_accessory && !line.is_service && (line.description || "").trim()
      ),
    [existingLines]
  );

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = setTimeout(async () => {
      setLoadingProducts(true);
      try {
        const res = await searchBillingProducts({
          q: searchTerm.trim() || undefined,
          include_inventory: true,
          page_size: 20,
        });
        if (active) {
          setProducts(res.results || []);
        }
      } catch {
        if (active) setProducts([]);
      } finally {
        if (active) setLoadingProducts(false);
      }
    }, 180);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, searchTerm]);

  function resetForm() {
    setSearchTerm("");
    setSelectedProduct(null);
    setQuantity("1");
    setFreeIncluded(false);
    setUnitPrice("0.00");
    setCatalogRate("0.00");
    setDiscountAmount("0.00");
    setDescription("");
    setParentLineId("");
    setDeductStock(true);
    setReason("Post-delivery forgotten item add-on");
    setError(null);
    attemptIdempotencyKeyRef.current = null;
  }

  function handleSelectProduct(product: BillingProductSearchRow) {
    setSelectedProduct(product);
    const defaultPrice = Number(product.sale_price || product.base_price || 0).toFixed(2);
    setCatalogRate(defaultPrice);
    setUnitPrice(freeIncluded ? "0.00" : defaultPrice);
    setDescription(product.name);
    setDeductStock(product.stock_tracking_enabled !== false);
    setError(null);
    attemptIdempotencyKeyRef.current = null;
  }

  function handleToggleFree(nextFree: boolean) {
    setFreeIncluded(nextFree);
    if (nextFree) {
      setUnitPrice("0.00");
      setDiscountAmount("0.00");
    } else {
      setUnitPrice(catalogRate);
    }
  }

  const parsedQty = Math.max(Number(quantity || 0), 0);
  const parsedRate = Math.max(Number(unitPrice || 0), 0);
  const parsedDiscount = Math.max(Number(discountAmount || 0), 0);
  const previewTotal = Math.max(parsedQty * parsedRate - parsedDiscount, 0);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProduct) {
      setError("Select a product to add to this finalized/delivered order.");
      return;
    }
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setError("Quantity must be greater than zero.");
      return;
    }
    if (!reason.trim()) {
      setError("Audit reason is required.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (!attemptIdempotencyKeyRef.current) {
        attemptIdempotencyKeyRef.current =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `addon-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      }
      const payload = {
        product_id: selectedProduct.id,
        quantity: parsedQty.toFixed(3),
        unit_price: freeIncluded ? "0.00" : parsedRate.toFixed(2),
        discount_amount: parsedDiscount.toFixed(2),
        description: description.trim() || selectedProduct.name,
        is_accessory: Boolean(parentLineId || selectedProduct.stock_item_type === "ACCESSORY"),
        parent_line_id: parentLineId ? Number(parentLineId) : null,
        deduct_stock: selectedProduct.stock_tracking_enabled === false ? false : deductStock,
        reason: reason.trim(),
        idempotency_key: attemptIdempotencyKeyRef.current,
      };

      if (directSaleId) {
        await addPostDeliveryItemToDirectSale(directSaleId, payload);
      } else if (invoiceId) {
        await addPostDeliveryItemToInvoice(invoiceId, payload);
      } else {
        throw new Error("Missing direct sale or invoice identifier.");
      }

      resetForm();
      await onAdded?.();
      onClose();
    } catch (err) {
      setError(accountingErrorMessage(err, "Unable to add post-delivery item."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!submitting) {
          resetForm();
          onClose();
        }
      }}
      title="Add Forgotten Item (Post-Delivery Add-on)"
      size="lg"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950">
          <div className="flex items-center gap-2 font-semibold">
            <PackagePlus className="h-4 w-4 shrink-0 text-amber-700" />
            <span>Authorized Admin Post-Finalization Amendment · {documentLabel}</span>
          </div>
          <p className="mt-1 text-[11px] text-amber-900">
            Adds a missed item (e.g. Commercial ply / accessory) after invoice finalization &amp; delivery,
            deducts inventory stock cleanly, and posts a balanced Debit Note journal if chargeable.
          </p>
        </div>

        {error ? (
          <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {/* Product Search & Selector */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            1. Find Item / Product (e.g. Commercial ply)
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search product name, SKU, or code..."
              className={`${INPUT_CLASS} pl-9`}
              disabled={submitting}
            />
          </div>

          <div className="max-h-44 overflow-y-auto rounded-xl border border-border divide-y divide-border bg-card">
            {loadingProducts ? (
              <div className="px-3 py-3 text-xs text-muted-foreground">Searching products...</div>
            ) : products.length === 0 ? (
              <div className="px-3 py-3 text-xs text-muted-foreground">No matching products found.</div>
            ) : (
              products.map((product) => {
                const isSelected = selectedProduct?.id === product.id;
                const displayName = product.full_name || product.name;
                return (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => handleSelectProduct(product)}
                    className={`flex w-full items-start justify-between gap-3 px-3 py-2 text-left text-xs transition ${
                      isSelected ? "bg-primary/10 font-semibold text-foreground" : "hover:bg-muted/60"
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <ProductThumbnail
                        src={product.thumbnail_url || product.image_url || product.image}
                        alt={displayName}
                        size="sm"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-foreground whitespace-normal break-words">{displayName}</div>
                        <div className="text-[11px] text-muted-foreground">
                          <span className="font-mono">{product.sku || product.product_code}</span>
                          {product.stock_tracking_enabled === false
                            ? " · Non-tracked / Service"
                            : ` · Stock: ${product.inventory_status?.available ?? product.current_stock_qty ?? "0"}`}
                        </div>
                        <ProductAttributeBadges
                          attributes={product.attributes ?? product.base_specs}
                          nameFallback={displayName}
                          size="xs"
                          className="mt-1"
                        />
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono font-semibold text-foreground">
                      {accountingMoney(product.sale_price || product.base_price || 0)}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {selectedProduct ? (
          <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span>Selected: {selectedProduct.name}</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => handleToggleFree(false)}
                  className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                    !freeIncluded
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-background text-muted-foreground"
                  }`}
                >
                  Chargeable ({accountingMoney(catalogRate)})
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleFree(true)}
                  className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                    freeIncluded
                      ? "border-emerald-600 bg-emerald-50 text-emerald-800"
                      : "border-border bg-background text-muted-foreground"
                  }`}
                >
                  Included / Free (₹0.00)
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <label className="grid gap-1 text-xs">
                <span className="font-medium text-foreground">Quantity *</span>
                <input
                  type="number"
                  step="0.001"
                  min="0.001"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className={INPUT_CLASS}
                  disabled={submitting}
                  required
                />
              </label>

              <label className="grid gap-1 text-xs">
                <span className="font-medium text-foreground">Unit Rate (₹)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={unitPrice}
                  onChange={(e) => {
                    setFreeIncluded(Number(e.target.value || 0) === 0);
                    setUnitPrice(e.target.value);
                  }}
                  className={INPUT_CLASS}
                  disabled={submitting || freeIncluded}
                />
              </label>

              <label className="grid gap-1 text-xs">
                <span className="font-medium text-foreground">Discount (₹)</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  className={INPUT_CLASS}
                  disabled={submitting || freeIncluded}
                />
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-xs">
                <span className="font-medium text-foreground">Invoice Line Description</span>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className={INPUT_CLASS}
                  disabled={submitting}
                />
              </label>

              {parentCandidates.length > 0 ? (
                <label className="grid gap-1 text-xs">
                  <span className="font-medium text-foreground">Attach to Item (Optional)</span>
                  <select
                    value={parentLineId}
                    onChange={(e) => setParentLineId(e.target.value)}
                    className={INPUT_CLASS}
                    disabled={submitting}
                  >
                    <option value="">Standalone invoice line</option>
                    {parentCandidates.map((line) => (
                      <option key={line.id} value={String(line.id)}>
                        {line.description}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            {selectedProduct.stock_tracking_enabled !== false ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={deductStock}
                  onChange={(e) => setDeductStock(e.target.checked)}
                  className="h-4 w-4 rounded border-border"
                  disabled={submitting}
                />
                <span>Deduct warehouse stock now ({parsedQty} unit)</span>
              </label>
            ) : null}

            <label className="grid gap-1 text-xs">
              <span className="font-medium text-foreground">Audit Reason *</span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className={INPUT_CLASS}
                placeholder="e.g. Missed Commercial ply during dispatch"
                disabled={submitting}
                required
              />
            </label>

            <div className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                {previewTotal > 0
                  ? taxMode === "GST"
                    ? "Adds line + posts balanced Debit Note (+ applicable GST) + updates balance due"
                    : "Adds line + posts balanced Debit Note + updates balance due"
                  : "Adds ₹0.00 included line + deducts stock (if enabled) + audit log"}
              </span>
              <strong className="font-mono text-sm text-foreground">
                +{accountingMoney(previewTotal)}
                {previewTotal > 0 && taxMode === "GST" ? " + GST" : ""}
              </strong>
            </div>
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => {
              resetForm();
              onClose();
            }}
            disabled={submitting}
            className="rounded-xl border border-border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || !selectedProduct}
            className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? "Adding item..." : "Add Item to Invoice"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
