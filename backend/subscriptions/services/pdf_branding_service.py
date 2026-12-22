from __future__ import annotations

import base64
import io
from dataclasses import dataclass
from pathlib import Path

from django.conf import settings
from django.utils import timezone

from subscriptions.models_business_setup import BusinessProfile


@dataclass(frozen=True)
class PdfBrandingContext:
    business_name: str
    address: str
    phone: str
    email: str
    tax_line: str
    watermark: str
    website: str = ""
    tagline: str = ""
    logo_path: str = ""
    authorized_signature_path: str = ""
    authorized_signatory_label: str = "Authorised Signatory"
    customer_signature_label: str = "Customer / Receiver Signature"
    show_logo: bool = True
    show_watermark: bool = True
    footer_note: str = "Computer generated document for business & audit records."
    legal_name: str = ""
    legal_meta: str = ""
    business_hours: str = ""
    social_summary: str = ""
    public_extra_line: str = ""
    upi_id: str = ""
    bank_summary: str = ""


# Warm Subidha Furniture print palette (matches frontend document-shell.tsx)
PALETTE_INK = "#2f2418"
PALETTE_MUTED = "#6f5c46"
PALETTE_BROWN = "#5e3818"
PALETTE_HEADER_BG = "#6f4e27"
PALETTE_GOLD = "#8a5a22"
PALETTE_BORDER = "#d9c39c"
PALETTE_BORDER_SOFT = "#eadcc6"
PALETTE_IVORY = "#fffaf0"
PALETTE_CREAM = "#f5ead8"
PALETTE_TABLE_HEAD = "#f0dfbd"


def _first_branding_value(profile, candidate_fields: tuple[str, ...]) -> str:
    """Return the first non-empty value among candidate attribute names."""
    for field_name in candidate_fields:
        value = getattr(profile, field_name, None)
        if value is None:
            continue
        text = str(value).strip()
        if text:
            return text
    return ""


def _safe_existing_file_path(file_field) -> str:
    if not file_field or not getattr(file_field, "name", ""):
        return ""
    try:
        path = str(file_field.path)
        if path and Path(path).is_file():
            return path
    except Exception:
        return ""
    return ""


def _default_brand_logo_path() -> str:
    base_dir = Path(getattr(settings, "BASE_DIR", "."))
    candidates = [
        base_dir.parent / "frontend" / "public" / "brand" / "logo.png",
        base_dir / "static" / "brand" / "logo.png",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return ""


def get_branding_context() -> PdfBrandingContext:
    from contracts.services.document_print_settings_service import (
        _get_active_public_profile,
        _get_active_tax_profile,
        assemble_comprehensive_business_identity,
        resolve_document_print_identity,
    )
    from subscriptions.models_document_print_settings import DocumentPrintSettings

    profile = BusinessProfile.get_current()
    public_profile = _get_active_public_profile()
    tax_profile = _get_active_tax_profile()
    default_logo = _default_brand_logo_path()

    if not profile and not public_profile and not tax_profile:
        return PdfBrandingContext(
            business_name="Subidha Furniture",
            address="",
            phone="",
            email="",
            tax_line="",
            watermark="SUBIDHA",
            website="",
            tagline="",
            logo_path=default_logo,
            authorized_signature_path="",
            authorized_signatory_label="For Subidha Furniture (Authorised Signatory)",
            customer_signature_label="Customer / Receiver Signature",
            show_logo=True,
            show_watermark=True,
        )

    settings_obj = DocumentPrintSettings.objects.filter(is_active=True).select_related("business_profile").first()
    resolved = resolve_document_print_identity(settings_obj, profile=profile) if (settings_obj or profile) else None
    comprehensive = assemble_comprehensive_business_identity(
        profile=profile,
        public_profile=public_profile,
        tax_profile=tax_profile,
        settings_obj=settings_obj,
        resolved_core=resolved if isinstance(resolved, dict) else None,  # type: ignore[arg-type]
    )

    raw_addr = str(comprehensive.get("print_address") or "")
    address = ", ".join([line.strip() for line in raw_addr.splitlines() if line.strip()])

    business_name = str(comprehensive.get("business_name") or "").strip() or "Subidha Furniture"
    phone = str(comprehensive.get("all_phones") or "").strip()
    email = str(comprehensive.get("all_emails") or "").strip()
    website = str(comprehensive.get("print_website") or "").strip()
    tax_line = str(comprehensive.get("statutory_summary") or "").strip()
    tagline = str(comprehensive.get("business_tagline") or "").strip()

    show_logo = getattr(settings_obj, "show_logo", True) if settings_obj else True
    show_watermark = getattr(settings_obj, "show_watermark", True) if settings_obj else True
    logo_path = _safe_existing_file_path(getattr(settings_obj, "business_logo", None)) if settings_obj else ""
    if not logo_path and show_logo:
        logo_path = default_logo
    auth_sig_path = _safe_existing_file_path(getattr(settings_obj, "authorized_signature", None)) if settings_obj else ""
    auth_label = (
        (getattr(settings_obj, "authorized_signatory_label", "") or "").strip()
        if settings_obj
        else ""
    ) or f"For {business_name}"
    cust_label = (
        (getattr(settings_obj, "customer_signature_label", "") or "").strip()
        if settings_obj
        else ""
    ) or "Customer / Receiver Signature"
    footer_note = (
        (getattr(settings_obj, "report_footer_note", "") or "").strip()
        if settings_obj
        else ""
    ) or "Computer generated document for audit and business records."

    return PdfBrandingContext(
        business_name=business_name,
        address=address,
        phone=phone,
        email=email,
        tax_line=tax_line,
        watermark=(business_name or "SUBIDHA").upper(),
        website=website,
        tagline=tagline,
        logo_path=logo_path if show_logo else "",
        authorized_signature_path=auth_sig_path,
        authorized_signatory_label=auth_label,
        customer_signature_label=cust_label,
        show_logo=bool(show_logo),
        show_watermark=bool(show_watermark),
        footer_note=footer_note,
        legal_name=str(comprehensive.get("legal_name") or ""),
        legal_meta=str(comprehensive.get("legal_meta") or ""),
        business_hours=str(comprehensive.get("business_hours") or ""),
        social_summary=str(comprehensive.get("social_summary") or ""),
        public_extra_line=str(comprehensive.get("public_extra_line") or ""),
        upi_id=str(comprehensive.get("upi_id") or ""),
        bank_summary=str(comprehensive.get("bank_summary") or ""),
    )


def load_reportlab_image_reader(source, *, bg_rgb: tuple[int, int, int] = (255, 255, 255), watermark_opacity: float | None = None):
    """Safely load a local path, FieldFile, or raw image bytes into a white-backed PNG ImageReader."""
    if not source:
        return None
    raw_bytes: bytes | None = None
    try:
        if isinstance(source, (bytes, bytearray)):
            raw_bytes = bytes(source)
        elif isinstance(source, str) and source.strip().startswith("data:image/"):
            header, _, b64_data = source.strip().partition(",")
            if ";base64" in header and b64_data:
                raw_bytes = base64.b64decode(b64_data)
        elif isinstance(source, (str, Path)):
            path = Path(str(source))
            if not path.is_file():
                return None
            raw_bytes = path.read_bytes()
        elif hasattr(source, "path"):
            path_val = str(getattr(source, "path", "") or "")
            if path_val and Path(path_val).is_file():
                raw_bytes = Path(path_val).read_bytes()
        if raw_bytes is None and hasattr(source, "open"):
            source.open("rb")
            try:
                raw_bytes = source.read()
            finally:
                source.close()
    except Exception:
        raw_bytes = None

    if not raw_bytes:
        return None

    try:
        from PIL import Image
        from reportlab.lib.utils import ImageReader

        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgba = img.convert("RGBA")
            if watermark_opacity is not None:
                opacity = max(0.03, min(0.35, float(watermark_opacity)))
                r, g, b, a = rgba.split()
                a = a.point(lambda px: int(px * opacity))
                rgba = Image.merge("RGBA", (r, g, b, a))
            canvas_img = Image.new("RGB", rgba.size, bg_rgb)
            canvas_img.paste(rgba, mask=rgba.split()[3])
            out = io.BytesIO()
            canvas_img.save(out, format="PNG")
            out.seek(0)
            return ImageReader(out)
    except Exception:
        return None


def _wrap_text_lines(canvas, text: str, max_width: float, font_name: str = "Helvetica", font_size: float = 9.0) -> list[str]:
    clean = " ".join(str(text or "").split())
    if not clean:
        return [""]
    words = clean.split(" ")
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip() if current else word
        if canvas.stringWidth(candidate, font_name, font_size) <= max_width:
            current = candidate
        else:
            if current:
                lines.append(current)
            # Hard break very long single tokens
            while canvas.stringWidth(word, font_name, font_size) > max_width and len(word) > 6:
                cut = max(4, int(len(word) * (max_width / max(1.0, canvas.stringWidth(word, font_name, font_size)))) - 1)
                lines.append(word[:cut])
                word = word[cut:]
            current = word
    if current:
        lines.append(current)
    return lines or [""]


def draw_brand_watermark(*, canvas, width: float, height: float, branding: PdfBrandingContext):
    """Draw centered business logo + brand text watermark respecting show_watermark."""
    if not getattr(branding, "show_watermark", True):
        return
    canvas.saveState()
    try:
        from reportlab.lib import colors
        from reportlab.lib.units import mm

        logo_reader = (
            load_reportlab_image_reader(branding.logo_path, bg_rgb=(255, 255, 255), watermark_opacity=0.09)
            if branding.logo_path
            else None
        )
        canvas.translate(width / 2.0, height / 2.0)
        if logo_reader is not None:
            wm_size = 76 * mm
            try:
                iw, ih = logo_reader.getSize()
                scale = min(wm_size / max(1, iw), wm_size / max(1, ih))
                dw = iw * scale
                dh = ih * scale
                canvas.saveState()
                canvas.rotate(18)
                canvas.drawImage(logo_reader, -dw / 2.0, -dh / 2.0 + (8 * mm), width=dw, height=dh, mask=None)
                canvas.restoreState()
            except Exception:
                pass
        canvas.rotate(34)
        canvas.setFillColor(colors.HexColor("#efe5d6"))
        canvas.setFont("Helvetica-Bold", 36)
        canvas.drawCentredString(0, -14 * mm if logo_reader is not None else 0, (branding.watermark or "SUBIDHA")[:22])
    finally:
        canvas.restoreState()


def draw_brand_header_footer(
    *,
    canvas,
    width: float,
    height: float,
    margin_x: float,
    branding: PdfBrandingContext,
    document_no: str,
    generated_at: str,
    doc_badge: str = "OFFICIAL RECORD",
):
    from reportlab.lib import colors
    from reportlab.lib.units import mm

    # Watermark behind page content
    draw_brand_watermark(canvas=canvas, width=width, height=height, branding=branding)

    # Top warm header card (keeps bottom at height - 41.0mm so y = height - 42mm always clears cleanly)
    content_w = width - (2 * margin_x)
    badge_w = 46 * mm
    header_top = height - (6.5 * mm)
    header_h = 34.5 * mm
    header_bottom = header_top - header_h

    canvas.saveState()
    canvas.setFillColor(colors.HexColor(PALETTE_IVORY))
    canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
    canvas.setLineWidth(0.8)
    canvas.roundRect(margin_x, header_bottom, content_w, header_h, 4, fill=1, stroke=1)

    # Bottom accent bar under header
    canvas.setStrokeColor(colors.HexColor(PALETTE_GOLD))
    canvas.setLineWidth(1.8)
    canvas.line(margin_x, header_bottom - 1.2, width - margin_x, header_bottom - 1.2)

    # Logo box on left
    text_left = margin_x + (3.5 * mm)
    logo_reader = load_reportlab_image_reader(branding.logo_path, bg_rgb=(255, 250, 240)) if branding.show_logo else None
    if branding.show_logo:
        logo_box = 20 * mm
        logo_x = margin_x + (3.5 * mm)
        logo_y = header_bottom + ((header_h - logo_box) / 2.0)
        canvas.setFillColor(colors.white)
        canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
        canvas.setLineWidth(0.6)
        canvas.roundRect(logo_x, logo_y, logo_box, logo_box, 3, fill=1, stroke=1)
        if logo_reader is not None:
            try:
                iw, ih = logo_reader.getSize()
                pad = 1.5 * mm
                scale = min((logo_box - 2 * pad) / max(1, iw), (logo_box - 2 * pad) / max(1, ih))
                dw, dh = iw * scale, ih * scale
                canvas.drawImage(
                    logo_reader,
                    logo_x + (logo_box - dw) / 2.0,
                    logo_y + (logo_box - dh) / 2.0,
                    width=dw,
                    height=dh,
                )
            except Exception:
                logo_reader = None
        if logo_reader is None:
            initials = "".join(part[0] for part in (branding.business_name or "SF").split()[:2]).upper() or "SF"
            canvas.setFillColor(colors.HexColor(PALETTE_BROWN))
            canvas.setFont("Helvetica-Bold", 14)
            canvas.drawCentredString(logo_x + logo_box / 2.0, logo_y + logo_box / 2.0 - 5, initials)
        text_left = logo_x + logo_box + (3.5 * mm)

    # Business details in middle (full address, ALL phones, ALL emails, hours, website, MSME/GST/PAN/CIN/etc.)
    info_max_w = max(45 * mm, (width - margin_x - badge_w - (5 * mm)) - text_left)
    min_ty = header_bottom + (1.6 * mm)
    ty = header_top - (4.3 * mm)

    title_text = (branding.business_name or "Subidha Furniture").upper()
    title_size = 11.0 if canvas.stringWidth(title_text, "Helvetica-Bold", 11.0) <= info_max_w else 9.6
    canvas.setFillColor(colors.HexColor(PALETTE_BROWN))
    canvas.setFont("Helvetica-Bold", title_size)
    canvas.drawString(text_left, ty, title_text[:68])
    ty -= 3.1 * mm

    meta_header_parts = []
    if branding.legal_meta:
        meta_header_parts.append(branding.legal_meta)
    if branding.tagline:
        meta_header_parts.append(branding.tagline)
    if meta_header_parts and ty >= min_ty:
        meta_line = "  |  ".join(meta_header_parts)
        canvas.setFillColor(colors.HexColor(PALETTE_GOLD))
        canvas.setFont("Helvetica-Bold", 6.6)
        for line_txt in _wrap_text_lines(canvas, meta_line, info_max_w, "Helvetica-Bold", 6.6)[:1]:
            canvas.drawString(text_left, ty, line_txt)
            ty -= 2.6 * mm

    canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
    if branding.address and ty >= min_ty:
        addr_lines = _wrap_text_lines(canvas, branding.address, info_max_w, "Helvetica", 6.5)[:2]
        canvas.setFont("Helvetica", 6.5)
        for line_txt in addr_lines:
            if ty < min_ty:
                break
            canvas.drawString(text_left, ty, line_txt)
            ty -= 2.35 * mm

    # Dedicated non-truncated row for ALL phone numbers (Primary, Landline, Support, WhatsApp)
    if branding.phone and ty >= min_ty:
        phone_text = branding.phone if ":" in branding.phone else f"Ph: {branding.phone}"
        phone_lines = _wrap_text_lines(canvas, phone_text, info_max_w, "Helvetica-Bold", 6.35)
        canvas.setFillColor(colors.HexColor(PALETTE_INK))
        canvas.setFont("Helvetica-Bold", 6.35)
        for line_txt in phone_lines[:2]:
            if ty < min_ty:
                break
            canvas.drawString(text_left, ty, line_txt)
            ty -= 2.3 * mm

    # Dedicated non-truncated row for Email + Website URL
    ew_parts = []
    if branding.email:
        ew_parts.append(branding.email if ":" in branding.email else f"Email: {branding.email}")
    if branding.website:
        ew_parts.append(f"Web: {branding.website}")
    if ew_parts and ty >= min_ty:
        ew_line = "  |  ".join(ew_parts)
        ew_lines = _wrap_text_lines(canvas, ew_line, info_max_w, "Helvetica", 6.35)
        canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
        canvas.setFont("Helvetica", 6.35)
        for line_txt in ew_lines[:2]:
            if ty < min_ty:
                break
            canvas.drawString(text_left, ty, line_txt)
            ty -= 2.25 * mm

    if branding.tax_line and ty >= min_ty:
        tax_lines = _wrap_text_lines(canvas, branding.tax_line, info_max_w, "Helvetica-Bold", 6.2)
        canvas.setFillColor(colors.HexColor(PALETTE_BROWN))
        canvas.setFont("Helvetica-Bold", 6.2)
        for line_txt in tax_lines[:2]:
            if ty < min_ty:
                break
            canvas.drawString(text_left, ty, line_txt)
            ty -= 2.2 * mm

    # Document ref card on right
    ref_x = width - margin_x - badge_w - (2.5 * mm)
    ref_y = header_bottom + (2.5 * mm)
    ref_h = header_h - (5.0 * mm)
    canvas.setFillColor(colors.white)
    canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
    canvas.setLineWidth(0.7)
    canvas.roundRect(ref_x, ref_y, badge_w, ref_h, 3, fill=1, stroke=1)

    pill_w = badge_w - (6 * mm)
    pill_h = 5.2 * mm
    pill_x = ref_x + (3 * mm)
    pill_y = ref_y + ref_h - (7.5 * mm)
    canvas.setFillColor(colors.HexColor(PALETTE_CREAM))
    canvas.setStrokeColor(colors.HexColor("#c99a47"))
    canvas.roundRect(pill_x, pill_y, pill_w, pill_h, 2.5, fill=1, stroke=1)
    canvas.setFillColor(colors.HexColor(PALETTE_HEADER_BG))
    canvas.setFont("Helvetica-Bold", 6.8)
    canvas.drawCentredString(pill_x + pill_w / 2.0, pill_y + 1.6 * mm, doc_badge[:26].upper())

    canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
    canvas.setFont("Helvetica", 6.6)
    canvas.drawRightString(ref_x + badge_w - (3 * mm), pill_y - (3.6 * mm), "DOCUMENT NO.")
    canvas.setFillColor(colors.HexColor(PALETTE_INK))
    canvas.setFont("Helvetica-Bold", 8.0)
    doc_no_short = str(document_no or "—")
    if canvas.stringWidth(doc_no_short, "Helvetica-Bold", 8.0) > (badge_w - 6 * mm):
        doc_no_short = doc_no_short[:22]
    canvas.drawRightString(ref_x + badge_w - (3 * mm), pill_y - (7.2 * mm), doc_no_short)

    canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
    canvas.setFont("Helvetica", 6.6)
    canvas.drawRightString(ref_x + badge_w - (3 * mm), ref_y + (5.2 * mm), "GENERATED")
    canvas.setFillColor(colors.HexColor(PALETTE_INK))
    canvas.setFont("Helvetica", 7.4)
    canvas.drawRightString(ref_x + badge_w - (3 * mm), ref_y + (2.0 * mm), str(generated_at)[:24])

    # Modern multi-line bottom footer (statutory registrations, public hours/social/UPI, audit trail)
    canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER_SOFT))
    canvas.setLineWidth(0.7)
    canvas.line(margin_x, 14.2 * mm, width - margin_x, 14.2 * mm)

    footer_public_parts = []
    if branding.legal_meta:
        footer_public_parts.append(branding.legal_meta)
    if branding.tax_line:
        footer_public_parts.append(branding.tax_line)
    if branding.business_hours:
        footer_public_parts.append(f"Hours: {branding.business_hours}")
    if branding.upi_id:
        footer_public_parts.append(f"UPI: {branding.upi_id}")
    if branding.social_summary:
        footer_public_parts.append(branding.social_summary)

    footer_audit = f"Generated: {generated_at}  |  Document: {document_no}  |  {branding.footer_note}"

    if footer_public_parts:
        full_info_strip = "  |  ".join(footer_public_parts)
        info_lines = _wrap_text_lines(canvas, full_info_strip, content_w, "Helvetica", 6.2)
        if len(info_lines) >= 2:
            canvas.setFillColor(colors.HexColor(PALETTE_BROWN))
            canvas.setFont("Helvetica", 6.2)
            canvas.drawString(margin_x, 11.4 * mm, info_lines[0])
            canvas.drawString(margin_x, 8.7 * mm, info_lines[1])
            canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
            canvas.setFont("Helvetica", 6.4)
            canvas.drawString(margin_x, 5.7 * mm, _wrap_text_lines(canvas, footer_audit, content_w, "Helvetica", 6.4)[0])
        else:
            canvas.setFillColor(colors.HexColor(PALETTE_BROWN))
            canvas.setFont("Helvetica", 6.3)
            canvas.drawString(margin_x, 10.8 * mm, info_lines[0])
            canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
            canvas.setFont("Helvetica", 6.7)
            canvas.drawString(margin_x, 7.2 * mm, _wrap_text_lines(canvas, footer_audit, content_w, "Helvetica", 6.7)[0])
    else:
        canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
        canvas.setFont("Helvetica", 7.0)
        canvas.drawString(margin_x, 8.8 * mm, _wrap_text_lines(canvas, footer_audit, content_w, "Helvetica", 7.0)[0])
    canvas.restoreState()


def draw_modern_title_strip(
    canvas,
    *,
    x: float,
    y: float,
    width: float,
    title: str,
    subtitle: str = "",
    status_badge: str = "",
) -> float:
    """Draw warm brown banner strip and return next cursor Y below it."""
    from reportlab.lib import colors
    from reportlab.lib.units import mm

    box_h = 14 * mm if subtitle else 10.5 * mm
    bottom = y - box_h
    canvas.saveState()
    canvas.setFillColor(colors.HexColor(PALETTE_HEADER_BG))
    canvas.setStrokeColor(colors.HexColor(PALETTE_BROWN))
    canvas.roundRect(x, bottom, width, box_h, 3.5, fill=1, stroke=1)

    canvas.setFillColor(colors.white)
    canvas.setFont("Helvetica-Bold", 11.5)
    title_y = bottom + box_h - (5.8 * mm)
    canvas.drawString(x + (4.5 * mm), title_y, title.upper()[:72])

    if subtitle:
        canvas.setFillColor(colors.HexColor("#f8ecd8"))
        canvas.setFont("Helvetica", 7.8)
        canvas.drawString(x + (4.5 * mm), bottom + (3.2 * mm), subtitle[:110])

    if status_badge:
        badge_txt = status_badge.upper()[:20]
        bw = max(20 * mm, canvas.stringWidth(badge_txt, "Helvetica-Bold", 7.5) + (7 * mm))
        bx = x + width - bw - (4 * mm)
        by = bottom + (box_h - 6.2 * mm) / 2.0
        canvas.setFillColor(colors.HexColor(PALETTE_IVORY))
        canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
        canvas.roundRect(bx, by, bw, 6.2 * mm, 3.0, fill=1, stroke=1)
        canvas.setFillColor(colors.HexColor(PALETTE_BROWN))
        canvas.setFont("Helvetica-Bold", 7.5)
        canvas.drawCentredString(bx + bw / 2.0, by + 2.0 * mm, badge_txt)

    canvas.restoreState()
    return bottom - (4 * mm)


def draw_modern_kv_card(
    canvas,
    *,
    x: float,
    y: float,
    width: float,
    title: str,
    rows: list[tuple[str, str]],
    cols: int = 2,
    photo_source=None,
) -> float:
    """Draw an ivory/white bordered metadata card with 1–3 columns and optional portrait thumbnail."""
    from reportlab.lib import colors
    from reportlab.lib.units import mm

    cols = max(1, min(3, cols))
    cleaned_rows = [(str(k), str(v if v not in (None, "") else "—")) for k, v in rows]
    photo_reader = load_reportlab_image_reader(photo_source, bg_rgb=(255, 255, 255)) if photo_source else None
    photo_reserve = (22 * mm) if photo_reader is not None else 0.0
    inner_w = width - (8 * mm) - photo_reserve
    col_w = inner_w / cols

    wrapped_entries: list[tuple[str, list[str]]] = []
    for k, v in cleaned_rows:
        lines = _wrap_text_lines(canvas, v, max(20 * mm, col_w - 4 * mm), "Helvetica-Bold", 8.6)[:3]
        wrapped_entries.append((k.upper(), lines))

    row_groups = [wrapped_entries[i : i + cols] for i in range(0, len(wrapped_entries), cols)]
    group_heights = []
    for grp in row_groups:
        max_lines = max(len(item[1]) for item in grp)
        group_heights.append((4.2 * mm) + (max_lines * 3.7 * mm))

    header_h = 6.5 * mm if title else 2.5 * mm
    min_h = (26 * mm) if photo_reader is not None else 0.0
    card_h = max(min_h, header_h + sum(group_heights) + (4.0 * mm))
    bottom = y - card_h

    canvas.saveState()
    canvas.setFillColor(colors.white)
    canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
    canvas.setLineWidth(0.7)
    canvas.roundRect(x, bottom, width, card_h, 3.5, fill=1, stroke=1)

    if title:
        canvas.setFillColor(colors.HexColor(PALETTE_IVORY))
        canvas.roundRect(x + 0.5, y - 6.2 * mm, width - 1, 6.0 * mm, 2.5, fill=1, stroke=0)
        canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER_SOFT))
        canvas.setLineWidth(0.5)
        canvas.line(x, y - 6.4 * mm, x + width, y - 6.4 * mm)
        canvas.setFillColor(colors.HexColor(PALETTE_GOLD))
        canvas.setFont("Helvetica-Bold", 8.2)
        canvas.drawString(x + 4 * mm, y - 4.4 * mm, title.upper()[:70])

    if photo_reader is not None:
        pbox = 18 * mm
        px = x + width - pbox - 3.5 * mm
        py = bottom + card_h - header_h - pbox - 1.5 * mm
        canvas.setFillColor(colors.HexColor(PALETTE_IVORY))
        canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
        canvas.roundRect(px, py, pbox, pbox, 2.5, fill=1, stroke=1)
        try:
            iw, ih = photo_reader.getSize()
            scale = min((pbox - 2 * mm) / max(1, iw), (pbox - 2 * mm) / max(1, ih))
            dw, dh = iw * scale, ih * scale
            canvas.drawImage(photo_reader, px + (pbox - dw) / 2.0, py + (pbox - dh) / 2.0, width=dw, height=dh)
        except Exception:
            pass

    cy = y - header_h - 3.0 * mm
    for grp_idx, grp in enumerate(row_groups):
        for col_idx, (label, lines) in enumerate(grp):
            cx = x + 4 * mm + (col_idx * col_w)
            canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
            canvas.setFont("Helvetica-Bold", 6.8)
            canvas.drawString(cx, cy, label[:36])
            canvas.setFillColor(colors.HexColor(PALETTE_INK))
            canvas.setFont("Helvetica-Bold", 8.5)
            ly = cy - 3.6 * mm
            for ln in lines:
                canvas.drawString(cx, ly, ln)
                ly -= 3.6 * mm
        cy -= group_heights[grp_idx]

    canvas.restoreState()
    return bottom - (3.5 * mm)


def draw_modern_table(
    canvas,
    *,
    x: float,
    y: float,
    width: float,
    headers: list[str],
    rows: list[list[str]],
    col_widths: list[float],
    alignments: list[str] | None = None,
    page_break_fn=None,
) -> float:
    """Draw a warm-themed bordered table on a ReportLab canvas with row wrapping."""
    from reportlab.lib import colors
    from reportlab.lib.units import mm

    aligns = alignments or ["L"] * len(headers)

    def _draw_header(top_y: float) -> float:
        hh = 7.2 * mm
        canvas.saveState()
        canvas.setFillColor(colors.HexColor(PALETTE_TABLE_HEAD))
        canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
        canvas.setLineWidth(0.6)
        canvas.rect(x, top_y - hh, width, hh, fill=1, stroke=1)
        canvas.setFillColor(colors.HexColor(PALETTE_BROWN))
        canvas.setFont("Helvetica-Bold", 7.8)
        cx = x
        for idx, h_txt in enumerate(headers):
            cw = col_widths[idx]
            al = aligns[idx] if idx < len(aligns) else "L"
            if al == "R":
                canvas.drawRightString(cx + cw - 2.2 * mm, top_y - 4.9 * mm, str(h_txt).upper())
            else:
                canvas.drawString(cx + 2.2 * mm, top_y - 4.9 * mm, str(h_txt).upper())
            cx += cw
        canvas.restoreState()
        return top_y - hh

    cy = _draw_header(y)
    for row_idx, row in enumerate(rows):
        cell_lines: list[list[str]] = []
        max_lines = 1
        for col_idx, val in enumerate(row):
            cw = col_widths[col_idx]
            wrapped = _wrap_text_lines(canvas, str(val or "—"), max(8 * mm, cw - 4.4 * mm), "Helvetica", 8.0)[:4]
            cell_lines.append(wrapped)
            max_lines = max(max_lines, len(wrapped))
        rh = max(6.4 * mm, (max_lines * 3.6 * mm) + 2.8 * mm)
        if cy - rh < 24 * mm and page_break_fn is not None:
            cy = page_break_fn()
            cy = _draw_header(cy)

        canvas.saveState()
        canvas.setFillColor(colors.white if row_idx % 2 == 0 else colors.HexColor(PALETTE_IVORY))
        canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER_SOFT))
        canvas.setLineWidth(0.45)
        canvas.rect(x, cy - rh, width, rh, fill=1, stroke=1)
        canvas.setFillColor(colors.HexColor(PALETTE_INK))
        canvas.setFont("Helvetica", 8.0)
        cx = x
        for col_idx, wrapped in enumerate(cell_lines):
            cw = col_widths[col_idx]
            al = aligns[col_idx] if col_idx < len(aligns) else "L"
            ty = cy - 4.2 * mm
            for ln in wrapped:
                if al == "R":
                    canvas.drawRightString(cx + cw - 2.2 * mm, ty, ln)
                else:
                    canvas.drawString(cx + 2.2 * mm, ty, ln)
                ty -= 3.5 * mm
            cx += cw
        canvas.restoreState()
        cy -= rh

    return cy - (3.5 * mm)


def draw_modern_signature_block(
    canvas,
    *,
    x: float,
    y: float,
    width: float,
    branding: PdfBrandingContext,
    left_label: str = "",
    left_sig_source=None,
    left_subtitle: str = "",
    right_label: str = "",
    right_sig_source=None,
    right_subtitle: str = "",
) -> float:
    """Draw dual signature cards with automatic Business Setup Authorised Signature on right."""
    from reportlab.lib import colors
    from reportlab.lib.units import mm

    gap = 6 * mm
    box_w = (width - gap) / 2.0
    box_h = 26 * mm
    bottom = y - box_h

    left_lbl = (left_label or branding.customer_signature_label or "Customer / Receiver Signature").upper()
    right_lbl = (right_label or branding.authorized_signatory_label or f"For {branding.business_name}").upper()
    resolved_right_sig = right_sig_source or branding.authorized_signature_path

    def _draw_one(bx: float, lbl: str, sig_src, sub: str):
        canvas.saveState()
        canvas.setFillColor(colors.white)
        canvas.setStrokeColor(colors.HexColor(PALETTE_BORDER))
        canvas.setLineWidth(0.7)
        canvas.roundRect(bx, bottom, box_w, box_h, 3, fill=1, stroke=1)

        reader = load_reportlab_image_reader(sig_src, bg_rgb=(255, 255, 255))
        if reader is not None:
            try:
                iw, ih = reader.getSize()
                max_w, max_h = box_w - 10 * mm, 13 * mm
                scale = min(max_w / max(1, iw), max_h / max(1, ih))
                dw, dh = iw * scale, ih * scale
                canvas.drawImage(
                    reader,
                    bx + (box_w - dw) / 2.0,
                    bottom + 9.5 * mm + (max_h - dh) / 2.0,
                    width=dw,
                    height=dh,
                )
            except Exception:
                pass

        line_y = bottom + 8.0 * mm
        canvas.setStrokeColor(colors.HexColor(PALETTE_MUTED))
        canvas.setLineWidth(0.6)
        canvas.line(bx + 6 * mm, line_y, bx + box_w - 6 * mm, line_y)
        canvas.setFillColor(colors.HexColor(PALETTE_HEADER_BG))
        canvas.setFont("Helvetica-Bold", 7.6)
        canvas.drawCentredString(bx + box_w / 2.0, bottom + 4.4 * mm, lbl[:42])
        if sub:
            canvas.setFillColor(colors.HexColor(PALETTE_MUTED))
            canvas.setFont("Helvetica", 6.8)
            canvas.drawCentredString(bx + box_w / 2.0, bottom + 1.6 * mm, sub[:48])
        canvas.restoreState()

    _draw_one(x, left_lbl, left_sig_source, left_subtitle)
    _draw_one(x + box_w + gap, right_lbl, resolved_right_sig, right_subtitle or "Authorised Signatory")
    return bottom - (3.5 * mm)


def make_platypus_page_decorator(
    *,
    branding: PdfBrandingContext,
    document_no: str,
    generated_at: str = "",
    doc_badge: str = "OFFICIAL RECORD",
):
    """Return a ReportLab Platypus onFirstPage/onLaterPages callback adding full brand letterhead, watermark, and footer."""
    gen_txt = generated_at or timezone.now().strftime("%d %b %Y %H:%M")

    def _decorate(canvas, doc):
        width, height = doc.pagesize
        margin_x = min(getattr(doc, "leftMargin", 40.0), getattr(doc, "rightMargin", 40.0))
        draw_brand_header_footer(
            canvas=canvas,
            width=width,
            height=height,
            margin_x=margin_x,
            branding=branding,
            document_no=document_no,
            generated_at=gen_txt,
            doc_badge=doc_badge,
        )

    return _decorate

