"use client";

import { useState } from "react";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { ROUTES } from "@/lib/routes";
import { capturePOD } from "@/services/pod";
import SignatureCanvas from "@/components/forms/SignatureCanvas";

export default function PODCapturePage() {
  const [deliveryId, setDeliveryId] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(new Date().toISOString().split("T")[0]);
  const [driverName, setDriverName] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [custSigName, setCustSigName] = useState("");
  const [gpsLat, setGpsLat] = useState("");
  const [gpsLon, setGpsLon] = useState("");
  const [notes, setNotes] = useState("");

  const [photo1, setPhoto1] = useState<File | null>(null);
  const [photo2, setPhoto2] = useState<File | null>(null);
  const [signature, setSignature] = useState<File | null>(null);

  const [preview1, setPreview1] = useState<string | null>(null);
  const [preview2, setPreview2] = useState<string | null>(null);
  const [previewSig, setPreviewSig] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<{ pod_id: number; message: string } | null>(null);

  const handleFileChange = (
    file: File | null,
    setter: (f: File | null) => void,
    previewSetter: (url: string | null) => void
  ) => {
    setter(file);
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        previewSetter(reader.result as string);
      };
      reader.readAsDataURL(file);
    } else {
      previewSetter(null);
    }
  };

  const handleSubmit = async () => {
    if (!deliveryId || !driverName || !custSigName || !photo1 || (!signature && !previewSig)) {
      setError("Delivery ID, driver name, customer signature name, photo 1, and signature are required.");
      return;
    }

    setBusy(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await capturePOD(Number(deliveryId), {
        delivery_date: new Date(deliveryDate).toISOString(),
        driver_name: driverName,
        driver_phone: driverPhone,
        customer_signature_name: custSigName,
        photo_1: photo1,
        photo_2: photo2 || undefined,
        signature_image: signature || undefined,
        signature_data: previewSig || undefined,
        gps_latitude: gpsLat || undefined,
        gps_longitude: gpsLon || undefined,
        notes,
      });

      setSuccess({ pod_id: result.pod_id, message: result.message });

      // Reset form
      setDeliveryId("");
      setDriverName("");
      setDriverPhone("");
      setCustSigName("");
      setPhoto1(null);
      setPhoto2(null);
      setSignature(null);
      setPreview1(null);
      setPreview2(null);
      setPreviewSig(null);
      setNotes("");
    } catch {
      setError("Failed to capture POD. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ERPPageShell
      eyebrow="Delivery"
      title="Capture Proof of Delivery"
      subtitle="Record delivery proof: photos, signature, driver details, and GPS location for audit trail."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Delivery", href: ROUTES.admin.delivery },
        { label: "POD Capture" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
    >

      <div className="rounded-xl border border-border bg-card p-6 space-y-4">
        {/* Delivery Info */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="f-delivery-id" className="text-xs font-semibold text-muted-foreground">Delivery ID *</label>
            <input id="f-delivery-id"
              type="number"
              value={deliveryId}
              onChange={(e) => setDeliveryId(e.target.value)}
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mt-1"
            />
          </div>
          <div>
            <label htmlFor="f-delivery-date" className="text-xs font-semibold text-muted-foreground">Delivery Date *</label>
            <input id="f-delivery-date"
              type="date"
              value={deliveryDate}
              onChange={(e) => setDeliveryDate(e.target.value)}
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mt-1"
            />
          </div>
          <div>
            <label htmlFor="f-driver-name" className="text-xs font-semibold text-muted-foreground">Driver Name *</label>
            <input id="f-driver-name"
              value={driverName}
              onChange={(e) => setDriverName(e.target.value)}
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mt-1"
            />
          </div>
          <div>
            <label htmlFor="f-driver-phone" className="text-xs font-semibold text-muted-foreground">Driver Phone</label>
            <input id="f-driver-phone"
              value={driverPhone}
              onChange={(e) => setDriverPhone(e.target.value)}
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mt-1"
            />
          </div>
          <div>
            <label htmlFor="f-customer-signature-name" className="text-xs font-semibold text-muted-foreground">Customer Signature Name *</label>
            <input id="f-customer-signature-name"
              value={custSigName}
              onChange={(e) => setCustSigName(e.target.value)}
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mt-1"
            />
          </div>
        </div>

        {/* GPS Location */}
        <div className="border-t border-border pt-4 grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="f-gps-latitude" className="text-xs font-semibold text-muted-foreground">GPS Latitude</label>
            <input id="f-gps-latitude"
              type="number"
              step="0.0001"
              placeholder="28.6139"
              value={gpsLat}
              onChange={(e) => setGpsLat(e.target.value)}
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mt-1"
            />
          </div>
          <div>
            <label htmlFor="f-gps-longitude" className="text-xs font-semibold text-muted-foreground">GPS Longitude</label>
            <input id="f-gps-longitude"
              type="number"
              step="0.0001"
              placeholder="77.2090"
              value={gpsLon}
              onChange={(e) => setGpsLon(e.target.value)}
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mt-1"
            />
          </div>
        </div>

        {/* Photos */}
        <div className="border-t border-border pt-4 space-y-3">
          <div className="text-xs font-semibold">Photos & Signature *</div>

          <div>
            <label htmlFor="f-photo-1-item-box-preview1-click-to-uploa" className="text-xs text-muted-foreground">Photo 1: Item/Box *</label>
            <div className="flex gap-2 mt-1">
              <label className="flex-1 h-20 rounded-xl border-2 border-dashed border-border flex items-center justify-center cursor-pointer hover:bg-muted/20 bg-muted/10">
                {preview1 ? (
                  // eslint-disable-next-line @next/next/no-img-element -- local FileReader/object URL upload preview
                  <img src={preview1} alt="preview" className="w-full h-full object-cover rounded" />
                ) : (
                  <span className="text-xs text-muted-foreground">📷 Click to upload</span>
                )}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => handleFileChange(e.target.files?.[0] || null, setPhoto1, setPreview1)}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div>
            <label className="text-xs text-muted-foreground">Photo 2: Customer with Item (Optional)</label>
            <div className="flex gap-2 mt-1">
              <label className="flex-1 h-20 rounded-xl border-2 border-dashed border-border flex items-center justify-center cursor-pointer hover:bg-muted/20 bg-muted/10">
                {preview2 ? (
                  // eslint-disable-next-line @next/next/no-img-element -- local FileReader/object URL upload preview
                  <img src={preview2} alt="preview" className="w-full h-full object-cover rounded" />
                ) : (
                  <span className="text-xs text-muted-foreground">📷 Click to upload</span>
                )}
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => handleFileChange(e.target.files?.[0] || null, setPhoto2, setPreview2)}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-muted-foreground">Signature *</label>
              <span className="text-[11px] text-muted-foreground">Sign on screen or upload image</span>
            </div>

            <div className="space-y-3">
              <SignatureCanvas
                height={150}
                label="Touchscreen Signature Pad"
                onChange={(file, dataUrl) => {
                  setSignature(file);
                  setPreviewSig(dataUrl);
                }}
              />

              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground">Or upload image file:</span>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-border bg-muted/20 hover:bg-muted/40 text-xs font-medium cursor-pointer">
                  <span>📁</span>
                  <span>{signature ? "Replace file" : "Choose signature file"}</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => handleFileChange(e.target.files?.[0] || null, setSignature, setPreviewSig)}
                    className="hidden"
                  />
                </label>
                {previewSig && (
                  <span className="text-xs text-emerald-600 font-medium">✓ Signature loaded</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Notes */}
        <div className="border-t border-border pt-4">
          <label className="text-xs font-semibold text-muted-foreground">Delivery Notes</label>
          <textarea id="f-photo-1-item-box-preview1-click-to-uploa"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g., Delivered to customer, received safely…"
            rows={3}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm mt-1 resize-none"
          />
        </div>

        {/* Messages */}
        {error && <div className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</div>}
        {success && (
          <div className="text-xs text-green-700 bg-green-50 rounded-lg px-3 py-2">
            ✓ POD #{success.pod_id} captured. {success.message}
          </div>
        )}

        {/* Submit */}
        <div className="border-t border-border pt-4">
          <button
            onClick={() => void handleSubmit()}
            disabled={busy}
            className="w-full h-10 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Capturing…" : "Capture Proof of Delivery"}
          </button>
        </div>
      </div>
    </ERPPageShell>
  );
}
