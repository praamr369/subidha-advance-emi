"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Crop, RefreshCw, RotateCw, Upload, X, ZoomIn, ZoomOut } from "lucide-react";

type PassportPhotoStudioProps = {
  /** Called whenever a cropped passport portrait is produced or cleared. */
  onChange: (file: File | null, dataUrl: string | null) => void;
  /** Optional initial preview URL (e.g. from profile or remote capture). */
  initialPreviewUrl?: string | null;
  label?: string;
  compact?: boolean;
  disabled?: boolean;
};

// Standard 3.5cm x 4.5cm (7:9) Indian passport portrait proportions at 420x540px
const PASSPORT_OUTPUT_WIDTH = 420;
const PASSPORT_OUTPUT_HEIGHT = 540;
const VIEWPORT_WIDTH = 196;
const VIEWPORT_HEIGHT = 252;

export default function PassportPhotoStudio({
  onChange,
  initialPreviewUrl = null,
  label = "Passport-Type Customer Photo (35 × 45 mm)",
  compact = false,
  disabled = false,
}: PassportPhotoStudioProps) {
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [studioBrightBoost, setStudioBrightBoost] = useState(true);
  const [passportDataUrl, setPassportDataUrl] = useState<string | null>(initialPreviewUrl);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ clientX: number; clientY: number; origX: number; origY: number } | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraFileInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    setPassportDataUrl(initialPreviewUrl ?? null);
  }, [initialPreviewUrl]);

  useEffect(() => {
    return () => {
      stopCamera();
      if (sourceUrl && sourceUrl.startsWith("blob:")) {
        URL.revokeObjectURL(sourceUrl);
      }
    };
  }, [stopCamera, sourceUrl]);

  const loadSourceImage = useCallback(
    (nextSrc: string) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        imageRef.current = img;
        setNaturalSize({ w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });
        setZoom(1);
        setRotationDeg(0);
        setOffset({ x: 0, y: 0 });
        setSourceUrl((prev) => {
          if (prev && prev.startsWith("blob:") && prev !== nextSrc) {
            URL.revokeObjectURL(prev);
          }
          return nextSrc;
        });
      };
      img.src = nextSrc;
    },
    []
  );

  const renderPassportOutput = useCallback(() => {
    const img = imageRef.current;
    if (!img || !naturalSize.w || !naturalSize.h) return;

    const canvas = document.createElement("canvas");
    canvas.width = PASSPORT_OUTPUT_WIDTH;
    canvas.height = PASSPORT_OUTPUT_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Crisp studio white backdrop matching official passport print spec
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PASSPORT_OUTPUT_WIDTH, PASSPORT_OUTPUT_HEIGHT);

    if (studioBrightBoost) {
      ctx.filter = "brightness(1.04) contrast(1.05) saturate(1.03)";
    }

    const rotated = rotationDeg % 180 !== 0;
    const effW = rotated ? naturalSize.h : naturalSize.w;
    const effH = rotated ? naturalSize.w : naturalSize.h;

    const baseCoverScale = Math.max(
      PASSPORT_OUTPUT_WIDTH / effW,
      PASSPORT_OUTPUT_HEIGHT / effH
    );
    const totalScale = baseCoverScale * zoom;

    const viewportToOutputRatio = PASSPORT_OUTPUT_WIDTH / VIEWPORT_WIDTH;
    const drawOffsetX = offset.x * viewportToOutputRatio;
    const drawOffsetY = offset.y * viewportToOutputRatio;

    ctx.save();
    ctx.translate(
      PASSPORT_OUTPUT_WIDTH / 2 + drawOffsetX,
      PASSPORT_OUTPUT_HEIGHT / 2 + drawOffsetY
    );
    ctx.rotate((rotationDeg * Math.PI) / 180);
    ctx.scale(totalScale, totalScale);
    ctx.drawImage(img, -naturalSize.w / 2, -naturalSize.h / 2, naturalSize.w, naturalSize.h);
    ctx.restore();

    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    setPassportDataUrl(dataUrl);

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `passport_photo_${Date.now()}.jpg`, {
          type: "image/jpeg",
        });
        onChange(file, dataUrl);
      },
      "image/jpeg",
      0.92
    );
  }, [naturalSize, zoom, rotationDeg, offset, studioBrightBoost, onChange]);

  // Auto-render cropped passport image whenever transform or studio settings change
  useEffect(() => {
    if (sourceUrl && naturalSize.w > 0) {
      renderPassportOutput();
    }
  }, [sourceUrl, naturalSize, zoom, rotationDeg, offset, studioBrightBoost, renderPassportOutput]);

  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    stopCamera();
    setCameraError(null);
    const objectUrl = URL.createObjectURL(file);
    loadSourceImage(objectUrl);
  };

  const handleOpenLiveCamera = async () => {
    if (disabled) return;
    setCameraError(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      cameraFileInputRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 1280 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      });
    } catch {
      cameraFileInputRef.current?.click();
    }
  };

  const handleCaptureCameraFrame = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const snapCanvas = document.createElement("canvas");
    snapCanvas.width = video.videoWidth;
    snapCanvas.height = video.videoHeight;
    const ctx = snapCanvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    const rawSnap = snapCanvas.toDataURL("image/jpeg", 0.94);
    stopCamera();
    loadSourceImage(rawSnap);
  };

  const handleClear = () => {
    stopCamera();
    imageRef.current = null;
    if (sourceUrl && sourceUrl.startsWith("blob:")) {
      URL.revokeObjectURL(sourceUrl);
    }
    setSourceUrl(null);
    setNaturalSize({ w: 0, h: 0 });
    setPassportDataUrl(null);
    setZoom(1);
    setRotationDeg(0);
    setOffset({ x: 0, y: 0 });
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (cameraFileInputRef.current) cameraFileInputRef.current.value = "";
    onChange(null, null);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!sourceUrl || disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.clientX;
    const dy = e.clientY - dragStartRef.current.clientY;
    setOffset({
      x: Math.max(-140, Math.min(140, dragStartRef.current.origX + dx)),
      y: Math.max(-160, Math.min(160, dragStartRef.current.origY + dy)),
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    dragStartRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{label}</span>
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 dark:bg-sky-950/40 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800">
          <Crop className="h-3 w-3" />
          <span>35 × 45 mm · White Frame</span>
        </span>
      </div>

      {/* Hidden inputs */}
      <input
        ref={fileInputRef}
        id="passport-photo-upload-input"
        type="file"
        accept="image/*"
        disabled={disabled}
        onChange={handleFileInputChange}
        className="hidden"
      />
      <input
        ref={cameraFileInputRef}
        type="file"
        accept="image/*"
        capture="user"
        disabled={disabled}
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Quick Action Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted transition disabled:opacity-50"
        >
          <Upload className="h-3.5 w-3.5 text-primary" />
          <span>{sourceUrl ? "Change Photo" : "Upload Photo"}</span>
        </button>

        <button
          type="button"
          onClick={() => void handleOpenLiveCamera()}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200 transition disabled:opacity-50"
        >
          <Camera className="h-3.5 w-3.5" />
          <span>Camera / Selfie</span>
        </button>

        {(sourceUrl || passportDataUrl) && !disabled && (
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 transition"
          >
            <X className="h-3.5 w-3.5" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {cameraError && (
        <div className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {cameraError}
        </div>
      )}

      {/* Live Webcam Capture Overlay */}
      {cameraActive ? (
        <div className="rounded-xl border border-sky-300 bg-slate-950 p-3 text-center space-y-2">
          <div className="relative mx-auto overflow-hidden rounded-xl border-2 border-white/60 bg-black" style={{ width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT }}>
            <video
              ref={videoRef}
              playsInline
              muted
              className="h-full w-full object-cover"
            />
            {/* Passport Head Alignment Silhouette */}
            <svg
              viewBox="0 0 196 252"
              className="pointer-events-none absolute inset-0 h-full w-full"
              aria-hidden
            >
              <ellipse
                cx="98"
                cy="104"
                rx="54"
                ry="70"
                fill="none"
                stroke="rgba(255,255,255,0.85)"
                strokeWidth="2"
                strokeDasharray="6 4"
              />
              <path
                d="M26 248 C34 198, 66 184, 98 184 C130 184, 162 198, 170 248"
                fill="none"
                stroke="rgba(255,255,255,0.65)"
                strokeWidth="2"
                strokeDasharray="5 4"
              />
            </svg>
          </div>
          <p className="text-[11px] text-slate-300">
            Align face inside the oval with even light &amp; plain background.
          </p>
          <div className="flex justify-center gap-2">
            <button
              type="button"
              onClick={handleCaptureCameraFrame}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <Camera className="h-3.5 w-3.5" />
              <span>Capture Passport Snap</span>
            </button>
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {/* Interactive Cropper + Passport Result Preview */}
      {sourceUrl ? (
        <div className={`rounded-xl border border-border bg-muted/20 p-3 ${compact ? "space-y-3" : "grid gap-4 sm:grid-cols-[auto_1fr] items-start"}`}>
          <div className="flex flex-col items-center gap-2">
            <div
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`relative select-none overflow-hidden rounded-lg border-2 border-primary/40 bg-white shadow-inner touch-none ${
                dragging ? "cursor-grabbing" : "cursor-grab"
              }`}
              style={{ width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT }}
              title="Drag image to center face for passport crop"
            >
              {passportDataUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={passportDataUrl}
                  alt="Cropped passport preview"
                  className="pointer-events-none h-full w-full object-cover"
                />
              ) : null}
              {/* Subtle Non-Destructive Head & Shoulder Alignment Guide */}
              <svg
                viewBox="0 0 196 252"
                className="pointer-events-none absolute inset-0 h-full w-full opacity-75"
                aria-hidden
              >
                <ellipse
                  cx="98"
                  cy="104"
                  rx="50"
                  ry="66"
                  fill="none"
                  stroke="#0284c7"
                  strokeWidth="1.4"
                  strokeDasharray="5 4"
                />
                <line x1="0" y1="104" x2="196" y2="104" stroke="#0284c7" strokeOpacity="0.35" strokeWidth="1" />
                <line x1="98" y1="0" x2="98" y2="252" stroke="#0284c7" strokeOpacity="0.35" strokeWidth="1" />
              </svg>
            </div>
            <div className="text-[10px] font-medium text-muted-foreground">
              Drag to position face inside oval
            </div>
          </div>

          <div className="space-y-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-semibold">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Ready · 35×45mm Portrait (420×540px)</span>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span className="flex items-center gap-1">
                  <ZoomOut className="h-3 w-3" /> Zoom
                </span>
                <span className="font-mono font-semibold text-foreground">{zoom.toFixed(2)}×</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={1}
                  max={2.8}
                  step={0.05}
                  value={zoom}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  aria-label="Passport photo zoom"
                  className="w-full accent-primary"
                />
                <ZoomIn className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setRotationDeg((prev) => (prev + 90) % 360)}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-muted"
              >
                <RotateCw className="h-3 w-3" />
                <span>Rotate 90°</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setRotationDeg(0);
                  setOffset({ x: 0, y: 0 });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-muted"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Center Fit</span>
              </button>
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={studioBrightBoost}
                  onChange={(e) => setStudioBrightBoost(e.target.checked)}
                  className="accent-primary"
                />
                <span>Clean Bright Boost</span>
              </label>
            </div>
          </div>
        </div>
      ) : passportDataUrl ? (
        <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50/40 dark:bg-emerald-950/20 p-2.5">
          <div className="relative h-28 w-[86px] shrink-0 overflow-hidden rounded-lg border-2 border-white shadow-sm ring-1 ring-emerald-300 bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={passportDataUrl} alt="Passport portrait" className="h-full w-full object-cover" />
          </div>
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Passport Photo Captured</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Formatted in 35×45mm passport frame. Upload or re-snap above anytime to adjust framing.
            </p>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-4 text-center text-xs text-muted-foreground">
          Upload an image or take a camera photo to frame it into a crisp passport-type portrait.
        </div>
      )}
    </div>
  );
}
