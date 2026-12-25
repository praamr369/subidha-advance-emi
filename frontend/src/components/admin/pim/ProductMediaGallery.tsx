"use client";
import { useEffect, useState, useRef } from "react";
import {
  Box,
  Eye,
  ImagePlus,
  Video,
  Trash2,
  Star,
  StarOff,
  Film,
  Smartphone,
  Play,
  Loader2,
  X,
  Upload,
} from "lucide-react";
import {
  pimService,
  type PimMediaItem,
  type PimProduct,
  type PimProductListMediaItem,
  type PimVariant,
} from "@/services/pim";
import ModelPreviewDialog from "./ModelPreviewDialog";

interface Props {
  productId: number;
  variants?: PimVariant[];
}

type UploadKind = PimMediaItem["kind"];
type UploadTarget = { scope: "ALL_VARIANTS"; variant?: undefined } | { scope: "VARIANT"; variant: PimVariant };

const MB = 1024 * 1024;
const LIMITS: Record<UploadKind, { accept: string; maxBytes: number; label: string }> = {
  IMAGE: { accept: "image/png,image/jpeg,image/webp,image/gif,image/avif,image/*", maxBytes: 25 * MB, label: "Image" },
  VIDEO: {
    accept: "video/mp4,video/webm,video/quicktime,video/x-m4v,video/3gpp,.mp4,.webm,.mov,.m4v,.3gp,video/*",
    maxBytes: 50 * MB,
    label: "Video",
  },
  MODEL_3D: { accept: ".glb,model/gltf-binary", maxBytes: 25 * MB, label: "3D model" },
};

function errorText(err: unknown, fallback: string) {
  return err instanceof Error && err.message ? err.message : fallback;
}

export default function ProductMediaGallery({ productId, variants = [] }: Props) {
  const [items, setItems] = useState<PimMediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<PimMediaItem | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const iosInputRef = useRef<HTMLInputElement>(null);
  const pendingUpload = useRef<UploadTarget & { kind: UploadKind }>({ scope: "ALL_VARIANTS", kind: "IMAGE" });
  const pendingIosItem = useRef<number | null>(null);

  async function load() {
    setLoading(true);
    try {
      const data = await pimService.listMedia({ product: productId });
      setItems(data);
    } catch {
      setError("Failed to load media gallery.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [productId]);

  function triggerUpload(target: UploadTarget, kind: UploadKind) {
    pendingUpload.current = { ...target, kind };
    if (fileInputRef.current) {
      fileInputRef.current.accept = LIMITS[kind].accept;
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  }

  function triggerIosAttach(itemId: number) {
    pendingIosItem.current = itemId;
    if (iosInputRef.current) {
      iosInputRef.current.value = "";
      iosInputRef.current.click();
    }
  }

  async function onFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const { kind } = pendingUpload.current;
    const limit = LIMITS[kind];
    if (file.size > limit.maxBytes) {
      setError(`${limit.label} must be under ${limit.maxBytes / MB}MB.`);
      return;
    }
    if (kind === "MODEL_3D" && !file.name.toLowerCase().endsWith(".glb")) {
      setError("3D model must be a .glb file (binary glTF, modelled in metres).");
      return;
    }
    setUploading(true);
    setError(null);
    const fd = new FormData();
    fd.append("product", String(productId));
    fd.append("kind", kind);
    fd.append("scope", pendingUpload.current.scope);
    fd.append("file", file);
    if (pendingUpload.current.scope === "VARIANT" && pendingUpload.current.variant) {
      fd.append("variant", String(pendingUpload.current.variant.id));
    }
    // Automatically star the first image uploaded into this exact scope/variant
    if (kind === "IMAGE") {
      const scopeVariantId = pendingUpload.current.scope === "VARIANT" ? pendingUpload.current.variant?.id : null;
      const hasHeroInScope = items.some(
        (i) =>
          i.kind === "IMAGE" &&
          i.is_hero &&
          i.scope === pendingUpload.current.scope &&
          (pendingUpload.current.scope !== "VARIANT" || i.variant === scopeVariantId)
      );
      if (!hasHeroInScope) {
        fd.append("is_hero", "true");
      }
    }
    try {
      const created = await pimService.uploadMedia(fd);
      setItems((prev) => [...prev, created]);
      if (created.kind === "MODEL_3D") setPreviewItem(created);
    } catch (err) {
      setError(errorText(err, "Upload failed. Please try again."));
    } finally {
      setUploading(false);
    }
  }

  async function onIosFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const itemId = pendingIosItem.current;
    if (!file || itemId === null) return;
    if (!file.name.toLowerCase().endsWith(".usdz")) {
      setError("iPhone model must be a .usdz file.");
      return;
    }
    if (file.size > 25 * MB) {
      setError("iPhone model must be under 25MB.");
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const updated = await pimService.attachIosModel(itemId, file);
      setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
    } catch (err) {
      setError(errorText(err, "Could not attach the iPhone model."));
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(id: number) {
    if (!confirm("Delete this media item?")) return;
    try {
      await pimService.deleteMedia(id);
      setItems((prev) => prev.filter((i) => i.id !== id));
    } catch {
      setError("Failed to delete.");
    }
  }

  async function handleSetHero(id: number) {
    try {
      const updated = await pimService.setHeroMedia(id);
      // Hero is scoped per kind + scope + variant (matches backend _clear_hero_in_scope),
      // so starring Variant A's photo never clears Variant B's or Shared hero photos.
      setItems((prev) =>
        prev.map((i) => {
          const sameScope =
            i.kind === updated.kind &&
            i.scope === updated.scope &&
            (updated.scope !== "VARIANT" || i.variant === updated.variant);
          return sameScope ? { ...i, is_hero: i.id === updated.id } : i;
        })
      );
    } catch {
      setError("Failed to set hero.");
    }
  }

  const sharedItems = items.filter((i) => i.scope === "ALL_VARIANTS");
  const variantItems = (v: PimVariant) => items.filter((i) => i.scope === "VARIANT" && i.variant === v.id);
  const cardActions = { onDelete: handleDelete, onSetHero: handleSetHero, onPreview: setPreviewItem, onAttachIos: triggerIosAttach };

  return (
    <section className="rounded-lg border p-5 space-y-5">
      {/* Hidden file inputs */}
      <input ref={fileInputRef} type="file" className="hidden" onChange={onFileSelected} />
      <input ref={iosInputRef} type="file" accept=".usdz,model/vnd.usdz+zip" className="hidden" onChange={onIosFileSelected} />

      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Media Gallery</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Shared images/videos + per-variant media. Hero image shown as primary in catalog. A 3D model (.glb, real
            size in metres) adds &ldquo;View in your room&rdquo; AR to the product page.
          </p>
        </div>
        {uploading && (
          <span className="text-xs text-blue-600 font-medium animate-pulse">Uploading…</span>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
      )}

      {/* Shared (all-variants) gallery */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Shared — All Variants</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => triggerUpload({ scope: "ALL_VARIANTS" }, "IMAGE")}
              disabled={uploading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted transition disabled:opacity-50"
            >
              <ImagePlus className="h-3.5 w-3.5" /> Add Image
            </button>
            <button
              type="button"
              onClick={() => triggerUpload({ scope: "ALL_VARIANTS" }, "VIDEO")}
              disabled={uploading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted transition disabled:opacity-50"
            >
              <Film className="h-3.5 w-3.5" /> Add Video
            </button>
            <button
              type="button"
              onClick={() => triggerUpload({ scope: "ALL_VARIANTS" }, "MODEL_3D")}
              disabled={uploading}
              title="Binary glTF (.glb) modelled at real size in metres, up to 25MB"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted transition disabled:opacity-50"
            >
              <Box className="h-3.5 w-3.5" /> Add 3D Model (AR)
            </button>
          </div>
        </div>
        {loading ? (
          <div className="text-xs text-muted-foreground px-2">Loading…</div>
        ) : sharedItems.length === 0 ? (
          <div className="rounded-lg border-2 border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
            No shared media yet — add images, a video or a 3D model that apply to all variants.
          </div>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
            {sharedItems.map((item) => (
              <MediaCard key={item.id} item={item} {...cardActions} />
            ))}
          </div>
        )}
      </div>

      {/* Per-variant media */}
      {variants.length > 0 && (
        <div className="space-y-3">
          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Per-Variant Media</span>
          <div className="space-y-3">
            {variants.map((v) => {
              const vItems = variantItems(v);
              return (
                <div key={v.id} className="rounded-lg border border-border bg-muted/10 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-foreground">{v.sku}</span>
                      {v.variant_label && v.variant_label !== v.sku && (
                        <span className="text-xs text-muted-foreground">— {v.variant_label}</span>
                      )}
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => triggerUpload({ scope: "VARIANT", variant: v }, "IMAGE")}
                        disabled={uploading}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted transition disabled:opacity-50"
                      >
                        <ImagePlus className="h-3 w-3" /> Image
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerUpload({ scope: "VARIANT", variant: v }, "VIDEO")}
                        disabled={uploading}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted transition disabled:opacity-50"
                      >
                        <Film className="h-3 w-3" /> Video
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerUpload({ scope: "VARIANT", variant: v }, "MODEL_3D")}
                        disabled={uploading}
                        title="3D model for this size/finish only — overrides the shared model on this variant's page"
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted transition disabled:opacity-50"
                      >
                        <Box className="h-3 w-3" /> 3D
                      </button>
                    </div>
                  </div>
                  {vItems.length > 0 ? (
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                      {vItems.map((item) => (
                        <MediaCard key={item.id} item={item} {...cardActions} />
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">No variant-specific media — upload an image, video or 3D model for this SKU.</p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {previewItem && <ModelPreviewDialog item={previewItem} onClose={() => setPreviewItem(null)} />}
    </section>
  );
}

function MediaCard({
  item,
  onDelete,
  onSetHero,
  onPreview,
  onAttachIos,
}: {
  item: PimMediaItem;
  onDelete: (id: number) => void;
  onSetHero: (id: number) => void;
  onPreview: (item: PimMediaItem) => void;
  onAttachIos: (id: number) => void;
}) {
  const url = item.file_url || item.file;
  const isModel = item.kind === "MODEL_3D";
  return (
    <div className="group relative rounded-lg overflow-hidden border border-border bg-muted/20 aspect-square">
      {item.kind === "IMAGE" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={item.title || "media"} className="h-full w-full object-cover" />
      ) : isModel ? (
        <div className="h-full w-full flex flex-col items-center justify-center gap-1 bg-gradient-to-br from-indigo-50 to-sky-100 dark:from-indigo-950/60 dark:to-sky-950/60">
          <Box className="h-6 w-6 text-indigo-600 dark:text-indigo-300" />
          <span className="text-[10px] font-semibold text-indigo-700 dark:text-indigo-200">3D · AR</span>
          <span className="text-[9px] text-indigo-700/70 dark:text-indigo-200/70">
            {item.ios_file ? "iPhone: .usdz" : "iPhone: auto"}
          </span>
        </div>
      ) : (
        <div className="h-full w-full flex flex-col items-center justify-center bg-black/80 gap-1">
          <Video className="h-6 w-6 text-white" />
          <span className="text-[10px] text-white/70">Video</span>
          {item.title && <span className="text-[10px] text-white/50 truncate px-1 max-w-full">{item.title}</span>}
        </div>
      )}

      {item.is_hero && (
        <div className="absolute top-1 left-1 rounded-full bg-yellow-400 p-0.5" title={isModel ? "Primary 3D model" : "Hero image"}>
          <Star className="h-3 w-3 text-yellow-900" fill="currentColor" />
        </div>
      )}

      <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition flex items-center justify-center gap-1.5">
        {isModel && (
          <>
            <button
              type="button"
              onClick={() => onPreview(item)}
              title="Preview and check real size"
              className="rounded-full bg-white/90 p-1.5 hover:bg-white transition"
            >
              <Eye className="h-3.5 w-3.5 text-slate-900" />
            </button>
            <button
              type="button"
              onClick={() => onAttachIos(item.id)}
              title={item.ios_file ? "Replace iPhone (.usdz) file" : "Attach iPhone (.usdz) file — optional"}
              className="rounded-full bg-white/90 p-1.5 hover:bg-white transition"
            >
              <Smartphone className="h-3.5 w-3.5 text-slate-900" />
            </button>
          </>
        )}
        {item.kind !== "VIDEO" && !item.is_hero && (
          <button
            type="button"
            onClick={() => onSetHero(item.id)}
            title={isModel ? "Use as primary 3D model" : "Set as hero"}
            className="rounded-full bg-yellow-400/90 p-1.5 hover:bg-yellow-400 transition"
          >
            <StarOff className="h-3.5 w-3.5 text-yellow-900" />
          </button>
        )}
        <button
          type="button"
          onClick={() => onDelete(item.id)}
          title="Delete"
          className="rounded-full bg-red-500/90 p-1.5 hover:bg-red-500 transition"
        >
          <Trash2 className="h-3.5 w-3.5 text-white" />
        </button>
      </div>
    </div>
  );
}

function getRowMediaItems(product: PimProduct): PimProductListMediaItem[] {
  // Respect an explicit API media_items array (even when empty []) so child variants
  // never fabricate a fake "own hero" thumbnail from a fallback product.image.
  if (Array.isArray(product.media_items)) {
    return product.media_items;
  }
  if (product.image) {
    return [
      {
        id: null,
        kind: "IMAGE",
        scope: product.parent_id ? "VARIANT" : "ALL_VARIANTS",
        file_url: product.image,
        title: product.code,
        is_hero: true,
        display_order: 0,
        variant: product.variant_id ?? null,
        variant_sku: product.parent_id ? product.code : null,
        source: "product_image",
        is_own: true,
        inherited: false,
      },
    ];
  }
  return [];
}

function canDeleteListMediaItem(item: PimProductListMediaItem, product: PimProduct): boolean {
  if (!item.is_own) return false;
  if (item.source === "media_item") return item.id !== null;
  if (item.source === "variant_image" || item.source === "variant_video") {
    return Boolean(product.variant_id);
  }
  if (item.source === "product_image") return true;
  return false;
}

async function deleteListMediaItem(item: PimProductListMediaItem, product: PimProduct): Promise<void> {
  if (item.source === "media_item" && item.id !== null) {
    await pimService.deleteMedia(item.id);
    return;
  }
  if (item.source === "variant_image" && product.variant_id) {
    await pimService.patchVariant(product.variant_id, { image: null });
    return;
  }
  if (item.source === "variant_video" && product.variant_id) {
    await pimService.patchVariant(product.variant_id, { video: null });
    return;
  }
  if (item.source === "product_image") {
    await pimService.updateProduct(product.id, { image: null });
  }
}

export function ProductRowMediaCell({
  product,
  isChild = false,
  onMediaUpdated,
}: {
  product: PimProduct;
  isChild?: boolean;
  onMediaUpdated: (productId: number) => Promise<void> | void;
}) {
  const [uploadingState, setUploadingState] = useState<{ kind: "IMAGE" | "VIDEO"; done: number; total: number } | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [activePreviewItem, setActivePreviewItem] = useState<PimProductListMediaItem | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);

  const allItems = getRowMediaItems(product);
  const ownItems = allItems.filter((item) => item.is_own);
  const inheritedItems = allItems.filter((item) => !item.is_own && item.inherited);
  const variantPreviewItems = allItems.filter((item) => !item.is_own && !item.inherited);

  const visibleItems = ownItems.length > 0
    ? ownItems
    : inheritedItems.length > 0
      ? inheritedItems.slice(0, 2)
      : variantPreviewItems.slice(0, 4);

  const MAX_THUMBS = 4;
  const shownThumbs = visibleItems.slice(0, MAX_THUMBS);
  const overflowCount = Math.max(0, visibleItems.length - MAX_THUMBS);
  const hasOwnImages = ownItems.some((item) => item.kind === "IMAGE");

  async function handleFilesSelected(files: FileList | null, kind: "IMAGE" | "VIDEO") {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    const maxBytes = LIMITS[kind].maxBytes;
    const oversized = list.find((f) => f.size > maxBytes);
    if (oversized) {
      setError(`${oversized.name} exceeds ${maxBytes / MB}MB limit.`);
      return;
    }

    setError(null);
    setUploadingState({ kind, done: 0, total: list.length });

    // Variant SKU rows always keep scope=VARIANT so uploads never bleed across siblings
    const targetProductId = product.parent_id && product.variant_id ? product.parent_id : product.id;
    const targetScope = product.parent_id ? "VARIANT" : "ALL_VARIANTS";

    let failed = 0;
    let firstError: string | null = null;

    for (let idx = 0; idx < list.length; idx += 1) {
      const file = list[idx];
      const fd = new FormData();
      fd.append("product", String(targetProductId));
      fd.append("kind", kind);
      fd.append("scope", targetScope);
      fd.append("file", file);
      if (targetScope === "VARIANT" && product.variant_id) {
        fd.append("variant", String(product.variant_id));
      }
      if (kind === "IMAGE" && !hasOwnImages && idx === 0) {
        fd.append("is_hero", "true");
      }
      try {
        await pimService.uploadMedia(fd);
      } catch (err) {
        failed += 1;
        if (!firstError) {
          firstError = errorText(err, `Failed to upload ${file.name}.`);
        }
      }
      setUploadingState({ kind, done: idx + 1, total: list.length });
    }

    setUploadingState(null);
    if (firstError) {
      setError(failed === list.length ? firstError : `${failed} of ${list.length} upload(s) failed.`);
    }
    await onMediaUpdated(product.id);
  }

  async function handleDelete(item: PimProductListMediaItem, key: string) {
    if (!canDeleteListMediaItem(item, product)) return;
    if (!confirm(`Delete this ${item.kind === "VIDEO" ? "video" : "image"}?`)) return;
    setDeletingKey(key);
    setError(null);
    try {
      await deleteListMediaItem(item, product);
      await onMediaUpdated(product.id);
    } catch (err) {
      setError(errorText(err, "Failed to delete media."));
    } finally {
      setDeletingKey(null);
    }
  }

  function openGallery(initialItem?: PimProductListMediaItem) {
    setActivePreviewItem(initialItem ?? visibleItems[0] ?? null);
    setModalOpen(true);
  }

  const busy = uploadingState !== null || deletingKey !== null;

  return (
    <div className={`mt-2 space-y-1.5 ${isChild ? "pl-6" : "pl-6"}`}>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files, "IMAGE");
          e.target.value = "";
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept={LIMITS.VIDEO.accept}
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files, "VIDEO");
          e.target.value = "";
        }}
      />

      {/* Thumbnails strip */}
      <div className="flex flex-wrap items-center gap-1.5">
        {shownThumbs.length > 0 ? (
          <>
            {shownThumbs.map((item, idx) => {
              const key = `${item.source}-${item.id ?? item.file_url}-${idx}`;
              const deletable = canDeleteListMediaItem(item, product);
              const isDeleting = deletingKey === key;
              return (
                <div
                  key={key}
                  className={`group/thumb relative h-10 w-10 shrink-0 overflow-hidden rounded-lg border bg-muted/30 transition ${
                    item.is_own
                      ? "border-border shadow-2xs hover:border-primary/60"
                      : "border-dashed border-border/80 opacity-80 hover:opacity-100"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => openGallery(item)}
                    className="block h-full w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    title={
                      item.inherited
                        ? "Inherited from base product — click to view or upload variant-specific media"
                        : item.kind === "VIDEO"
                          ? "Click to play video"
                          : "Click to view / manage media"
                    }
                  >
                    {item.kind === "VIDEO" ? (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-slate-900 text-white">
                        <Play className="h-3.5 w-3.5 fill-white" />
                        <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide opacity-80">Vid</span>
                      </div>
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.file_url}
                        alt={item.title || product.code}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    )}
                  </button>

                  {item.is_hero && item.is_own && item.kind === "IMAGE" ? (
                    <span
                      className="pointer-events-none absolute left-0.5 top-0.5 rounded-full bg-amber-400 p-0.5 shadow-2xs"
                      title="Primary hero photo"
                    >
                      <Star className="h-2 w-2 text-amber-950" fill="currentColor" />
                    </span>
                  ) : null}

                  {item.inherited ? (
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/65 text-center text-[8px] font-semibold uppercase tracking-wider text-white">
                      Base
                    </span>
                  ) : !item.is_own && item.variant_sku ? (
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-black/65 px-0.5 text-center text-[8px] font-medium text-white">
                      Var
                    </span>
                  ) : null}

                  {deletable ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete(item, key);
                      }}
                      title={`Delete ${item.kind === "VIDEO" ? "video" : "image"}`}
                      aria-label={`Delete ${item.kind === "VIDEO" ? "video" : "image"}`}
                      className="absolute right-0.5 top-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-red-600/90 text-white opacity-0 shadow-xs transition hover:bg-red-700 group-hover/thumb:opacity-100 focus-visible:opacity-100 disabled:opacity-50 cursor-pointer"
                    >
                      {isDeleting ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <X className="h-2.5 w-2.5" />}
                    </button>
                  ) : null}
                </div>
              );
            })}

            {overflowCount > 0 ? (
              <button
                type="button"
                onClick={() => openGallery(visibleItems[MAX_THUMBS])}
                className="inline-flex h-10 min-w-10 items-center justify-center rounded-lg border border-border bg-muted/60 px-2 text-xs font-semibold text-foreground transition hover:bg-muted cursor-pointer"
                title={`View all ${visibleItems.length} media items`}
              >
                +{overflowCount}
              </button>
            ) : null}
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => imageInputRef.current?.click()}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-dashed border-border bg-muted/20 px-2.5 text-[11px] font-medium text-muted-foreground transition hover:border-primary/50 hover:bg-muted/50 hover:text-foreground cursor-pointer disabled:opacity-50"
            title="Upload one or multiple photos"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            <span>Add photos</span>
          </button>
        )}
      </div>

      {/* Inline Upload & Manage Bar */}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => imageInputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground transition hover:bg-muted disabled:opacity-50 cursor-pointer"
          title="Upload one or multiple images"
        >
          <ImagePlus className="h-3 w-3 text-primary" />
          <span>+ Photo</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => videoInputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground transition hover:bg-muted disabled:opacity-50 cursor-pointer"
          title="Upload product or variant video"
        >
          <Film className="h-3 w-3 text-violet-600 dark:text-violet-400" />
          <span>+ Video</span>
        </button>
        {allItems.length > 0 ? (
          <button
            type="button"
            onClick={() => openGallery()}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground cursor-pointer"
            title="Open media gallery to view, set hero, upload, or delete"
          >
            <Eye className="h-3 w-3" />
            <span>Media ({ownItems.length > 0 ? ownItems.length : allItems.length})</span>
          </button>
        ) : null}
        {uploadingState ? (
          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-primary">
            <Loader2 className="h-3 w-3 animate-spin" />
            {uploadingState.done}/{uploadingState.total}
          </span>
        ) : null}
      </div>

      {error ? (
        <div className="max-w-[230px] rounded border border-red-200 bg-red-50 px-2 py-1 text-[10px] text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {modalOpen ? (
        <ProductRowMediaModal
          product={product}
          initialItem={activePreviewItem}
          onClose={() => setModalOpen(false)}
          onMediaUpdated={onMediaUpdated}
        />
      ) : null}
    </div>
  );
}

function ProductRowMediaModal({
  product,
  initialItem,
  onClose,
  onMediaUpdated,
}: {
  product: PimProduct;
  initialItem: PimProductListMediaItem | null;
  onClose: () => void;
  onMediaUpdated: (productId: number) => Promise<void> | void;
}) {
  const allItems = getRowMediaItems(product);
  const ownItems = allItems.filter((item) => item.is_own);
  const fallbackItems = allItems.filter((item) => !item.is_own);
  const [selectedKey, setSelectedKey] = useState<{ file_url: string; id: number | null } | null>(
    initialItem ? { file_url: initialItem.file_url, id: initialItem.id } : null
  );
  const selected =
    (selectedKey
      ? allItems.find((item) => item.file_url === selectedKey.file_url && item.id === selectedKey.id)
      : null) ??
    ownItems[0] ??
    fallbackItems[0] ??
    null;
  const setSelected = (item: PimProductListMediaItem | null) => {
    setSelectedKey(item ? { file_url: item.file_url, id: item.id } : null);
  };
  const [uploadingState, setUploadingState] = useState<{ kind: "IMAGE" | "VIDEO"; done: number; total: number } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function uploadFiles(files: FileList | null, kind: "IMAGE" | "VIDEO") {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    const maxBytes = LIMITS[kind].maxBytes;
    const oversized = list.find((f) => f.size > maxBytes);
    if (oversized) {
      setError(`${oversized.name} exceeds ${maxBytes / MB}MB limit.`);
      return;
    }

    setError(null);
    setUploadingState({ kind, done: 0, total: list.length });
    const targetProductId = product.parent_id && product.variant_id ? product.parent_id : product.id;
    const targetScope = product.parent_id ? "VARIANT" : "ALL_VARIANTS";
    const hasOwnImages = ownItems.some((item) => item.kind === "IMAGE");

    let failed = 0;
    let firstError: string | null = null;
    for (let idx = 0; idx < list.length; idx += 1) {
      const file = list[idx];
      const fd = new FormData();
      fd.append("product", String(targetProductId));
      fd.append("kind", kind);
      fd.append("scope", targetScope);
      fd.append("file", file);
      if (targetScope === "VARIANT" && product.variant_id) {
        fd.append("variant", String(product.variant_id));
      }
      if (kind === "IMAGE" && !hasOwnImages && idx === 0) {
        fd.append("is_hero", "true");
      }
      try {
        await pimService.uploadMedia(fd);
      } catch (err) {
        failed += 1;
        if (!firstError) firstError = errorText(err, `Failed to upload ${file.name}.`);
      }
      setUploadingState({ kind, done: idx + 1, total: list.length });
    }
    setUploadingState(null);
    if (firstError) {
      setError(failed === list.length ? firstError : `${failed} of ${list.length} upload(s) failed.`);
    }
    await onMediaUpdated(product.id);
  }

  async function handleSetHero(item: PimProductListMediaItem) {
    if (item.source !== "media_item" || item.id === null) return;
    setBusyId(`hero-${item.id}`);
    setError(null);
    try {
      await pimService.setHeroMedia(item.id);
      await onMediaUpdated(product.id);
    } catch (err) {
      setError(errorText(err, "Could not update hero image."));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteItem(item: PimProductListMediaItem) {
    if (!canDeleteListMediaItem(item, product)) return;
    if (!confirm(`Delete this ${item.kind === "VIDEO" ? "video" : "image"}?`)) return;
    const key = `${item.source}-${item.id ?? item.file_url}`;
    setBusyId(key);
    setError(null);
    try {
      await deleteListMediaItem(item, product);
      await onMediaUpdated(product.id);
    } catch (err) {
      setError(errorText(err, "Could not delete media item."));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xs sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[min(92dvh,calc(100vh-1rem))] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            void uploadFiles(e.target.files, "IMAGE");
            e.target.value = "";
          }}
        />
        <input
          ref={videoInputRef}
          type="file"
          accept={LIMITS.VIDEO.accept}
          multiple
          className="hidden"
          onChange={(e) => {
            void uploadFiles(e.target.files, "VIDEO");
            e.target.value = "";
          }}
        />

        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-xs font-semibold text-primary">{product.code}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {product.parent_id ? "Variant SKU Media" : "Base Product Media"}
              </span>
            </div>
            <h3 className="truncate text-sm font-semibold text-foreground">
              {product.full_name || product.name}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              disabled={uploadingState !== null}
              onClick={() => imageInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition hover:opacity-95 disabled:opacity-50 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Photos
            </button>
            <button
              type="button"
              disabled={uploadingState !== null}
              onClick={() => videoInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground transition hover:bg-muted disabled:opacity-50 cursor-pointer"
            >
              <Film className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />
              Upload Video
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close media modal"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4">
          {uploadingState ? (
            <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-xs font-medium text-primary">
              <Loader2 className="h-4 w-4 animate-spin" />
              Uploading {uploadingState.kind === "VIDEO" ? "video" : "image"} {uploadingState.done} of {uploadingState.total}…
            </div>
          ) : null}

          {error ? (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
              {error}
            </div>
          ) : null}

          {/* Active Preview Stage */}
          {selected ? (
            <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-3">
              <div className="relative flex min-h-56 max-h-80 items-center justify-center overflow-hidden rounded-lg bg-black/90">
                {selected.kind === "VIDEO" ? (
                  <video
                    key={selected.file_url}
                    src={selected.file_url}
                    controls
                    playsInline
                    className="max-h-76 w-full object-contain"
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={selected.file_url}
                    alt={selected.title || product.code}
                    className="max-h-76 w-full object-contain"
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">
                    {selected.title || (selected.kind === "VIDEO" ? "Product Video" : "Product Photo")}
                  </span>
                  {selected.is_hero && selected.is_own ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                      <Star className="h-3 w-3" fill="currentColor" /> Primary Hero
                    </span>
                  ) : null}
                  {selected.inherited ? (
                    <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                      Inherited from base product
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-2">
                  {selected.is_own && selected.source === "media_item" && selected.id !== null && selected.kind === "IMAGE" && !selected.is_hero ? (
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleSetHero(selected)}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                    >
                      <Star className="h-3.5 w-3.5" /> Set as Hero
                    </button>
                  ) : null}
                  {canDeleteListMediaItem(selected, product) ? (
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleDeleteItem(selected)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border-2 border-dashed border-border bg-muted/20 px-4 py-10 text-center space-y-2">
              <ImagePlus className="mx-auto h-8 w-8 text-muted-foreground/60" />
              <div className="text-sm font-medium text-foreground">No images or videos yet for {product.code}</div>
              <p className="text-xs text-muted-foreground">Upload one or multiple photos, or a product video above.</p>
            </div>
          )}

          {/* Own Media Grid */}
          {ownItems.length > 0 ? (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {product.parent_id ? `Variant ${product.code} Gallery (${ownItems.length})` : `Product Gallery (${ownItems.length})`}
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2.5">
                {ownItems.map((item, idx) => {
                  const key = `${item.source}-${item.id ?? item.file_url}-${idx}`;
                  const isActive = selected?.file_url === item.file_url && selected?.id === item.id;
                  const deletable = canDeleteListMediaItem(item, product);
                  return (
                    <div
                      key={key}
                      className={`group relative aspect-square overflow-hidden rounded-xl border bg-muted/20 transition ${
                        isActive ? "border-primary ring-2 ring-primary/30" : "border-border hover:border-primary/50"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelected(item)}
                        className="block h-full w-full cursor-pointer"
                      >
                        {item.kind === "VIDEO" ? (
                          <div className="flex h-full w-full flex-col items-center justify-center bg-slate-900 text-white">
                            <Play className="h-6 w-6 fill-white" />
                            <span className="mt-1 text-[10px] font-medium opacity-80">Video</span>
                          </div>
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={item.file_url} alt={item.title || product.code} className="h-full w-full object-cover" />
                        )}
                      </button>

                      {item.is_hero && item.kind === "IMAGE" ? (
                        <span className="pointer-events-none absolute left-1 top-1 rounded-full bg-amber-400 p-0.5 shadow-xs" title="Hero">
                          <Star className="h-3 w-3 text-amber-950" fill="currentColor" />
                        </span>
                      ) : null}

                      <div className="absolute right-1 top-1 flex gap-1 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                        {item.source === "media_item" && item.id !== null && item.kind === "IMAGE" && !item.is_hero ? (
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleSetHero(item);
                            }}
                            title="Set as hero"
                            className="rounded-full bg-amber-400/95 p-1 text-amber-950 shadow-xs hover:bg-amber-400 cursor-pointer"
                          >
                            <StarOff className="h-3 w-3" />
                          </button>
                        ) : null}
                        {deletable ? (
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteItem(item);
                            }}
                            title="Delete"
                            className="rounded-full bg-red-600/95 p-1 text-white shadow-xs hover:bg-red-700 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Inherited / Variant Previews (Read-only context) */}
          {fallbackItems.length > 0 ? (
            <div className="space-y-2 border-t border-border pt-3">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {product.parent_id ? "Inherited from Base Blueprint" : "Variant Previews"}
              </div>
              <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                {fallbackItems.map((item, idx) => {
                  const key = `fb-${item.source}-${item.id ?? item.file_url}-${idx}`;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSelected(item)}
                      className="relative aspect-square overflow-hidden rounded-xl border border-dashed border-border bg-muted/20 opacity-80 transition hover:opacity-100 cursor-pointer"
                    >
                      {item.kind === "VIDEO" ? (
                        <div className="flex h-full w-full flex-col items-center justify-center bg-slate-900 text-white">
                          <Play className="h-5 w-5 fill-white" />
                        </div>
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={item.file_url} alt={item.title || product.code} className="h-full w-full object-cover" />
                      )}
                      <span className="absolute inset-x-0 bottom-0 truncate bg-black/65 px-1 py-0.5 text-[9px] font-medium text-white">
                        {item.inherited ? "Base" : item.variant_sku || "Variant"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
