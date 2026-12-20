from __future__ import annotations

import io
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse
from xml.sax.saxutils import escape

from django.conf import settings
from reportlab.graphics.barcode.qr import QrCodeWidget
from reportlab.graphics.shapes import Drawing
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    Image,
    KeepTogether,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

from subscriptions.services.pdf_branding_service import (
    get_branding_context,
    make_platypus_page_decorator,
)

DISPLAY_PLAN_LABELS = {
    "DIRECT_SALE": "Direct Sale",
    "RENT": "Rent",
    "LEASE": "Lease",
    "LUCKY_EMI": "SFEMI Advance EMI",
    "MIXED": "Multi-Plan",
}


def display_plan_label(plan_code: str | None) -> str:
    if not plan_code:
        return "Custom"
    return DISPLAY_PLAN_LABELS.get(str(plan_code).upper(), str(plan_code).replace("_", " ").title())

DISCLAIMER = (
    "This quotation is not an invoice, receipt, contract, subscription, or stock "
    "reservation. Final billing, payment, stock availability, delivery, and contract "
    "creation require admin approval and separate confirmation."
)

INK = colors.HexColor("#2F2418")
BROWN = colors.HexColor("#5B3A29")
GOLD = colors.HexColor("#8A5A22")
CREAM = colors.HexColor("#F6EFE7")
IVORY = colors.HexColor("#FFFAF0")
BORDER = colors.HexColor("#D7C7B6")
MUTED = colors.HexColor("#5F574F")
GREEN_BG = colors.HexColor("#ECFDF5")
GREEN_TEXT = colors.HexColor("#065F46")
AMBER_BG = colors.HexColor("#FFFBEB")
AMBER_BORDER = colors.HexColor("#FCD34D")
AMBER_TEXT = colors.HexColor("#78350F")


def _money(value) -> str:
    try:
        amount = Decimal(str(value or "0")).quantize(Decimal("0.01"))
        return f"Rs. {amount:,.2f}"
    except Exception:
        return f"Rs. {value or '0.00'}"


def _build_qr(value: str, size_mm: float = 16.0) -> Drawing | None:
    text = (value or "").strip()
    if not text:
        return None
    try:
        size = size_mm * mm
        widget = QrCodeWidget(text)
        bounds = widget.getBounds()
        w = bounds[2] - bounds[0]
        h = bounds[3] - bounds[1]
        if w <= 0 or h <= 0:
            return None
        drawing = Drawing(size, size, transform=[size / w, 0, 0, size / h, 0, 0])
        drawing.add(widget)
        return drawing
    except Exception:
        return None


def _resolve_local_image(image_url: str | None) -> Path | None:
    """Safely resolve a product image from local MEDIA_ROOT only (no external HTTP)."""
    if not image_url or not isinstance(image_url, str):
        return None
    raw = image_url.strip()
    if not raw or raw.startswith("data:"):
        return None

    media_url = str(getattr(settings, "MEDIA_URL", "/media/") or "/media/")
    media_root = Path(getattr(settings, "MEDIA_ROOT", "") or "")
    if not media_root.exists():
        return None

    parsed = urlparse(raw)
    path_str = parsed.path if parsed.scheme else raw
    rel = ""
    if path_str.startswith(media_url):
        rel = path_str[len(media_url):].lstrip("/")
    elif path_str.startswith("/media/"):
        rel = path_str[len("/media/"):].lstrip("/")
    elif not parsed.scheme and not path_str.startswith("/"):
        rel = path_str.lstrip("/")

    if not rel or ".." in rel:
        return None
    candidate = (media_root / rel).resolve()
    try:
        candidate.relative_to(media_root.resolve())
    except ValueError:
        return None
    if candidate.is_file() and candidate.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
        return candidate
    return None


def _safe_thumb(image_url: str | None, size_mm: float = 19.0):
    local_path = _resolve_local_image(image_url)
    if local_path is None:
        return None
    try:
        # Convert WebP / RGBA safely via PIL into PNG bytes for ReportLab
        from PIL import Image as PilImage

        with PilImage.open(local_path) as im:
            im = im.convert("RGB")
            im.thumbnail((240, 240))
            buf = io.BytesIO()
            im.save(buf, format="PNG")
            buf.seek(0)
            return Image(buf, width=size_mm * mm, height=size_mm * mm, kind="proportional")
    except Exception:
        return None


def _multi_scheme_strip(multi_quotes: dict, styles) -> Table | None:
    if not isinstance(multi_quotes, dict) or not multi_quotes:
        return None
    cells = []
    ds = multi_quotes.get("direct_sale") or {}
    if ds.get("available") and ds.get("price"):
        cells.append(
            Paragraph(
                f"<b><font color='#5B3A29'>Direct Sale</font></b><br/>{_money(ds['price'])}",
                styles["SchemeCell"],
            )
        )
    rent = multi_quotes.get("rent") or {}
    if rent.get("available") and rent.get("tenures"):
        parts = [
            f"{t}m: {_money(q.get('monthly_amount'))}/mo"
            for t, q in sorted(rent["tenures"].items(), key=lambda x: int(x[0]))
            if int(t) in (6, 12, 24)
        ]
        dep = f"<br/><font color='#5F574F'>Dep: {_money(rent.get('deposit_amount'))}</font>" if rent.get("deposit_amount") else ""
        if parts:
            cells.append(
                Paragraph(
                    f"<b><font color='#0369A1'>Rent Options</font></b><br/>{' | '.join(parts)}{dep}",
                    styles["SchemeCell"],
                )
            )
    lease = multi_quotes.get("lease") or {}
    if lease.get("available") and lease.get("tenures"):
        parts = [
            f"{t}m: {_money(q.get('monthly_amount'))}/mo"
            for t, q in sorted(lease["tenures"].items(), key=lambda x: int(x[0]))
            if int(t) in (12, 24, 36)
        ]
        if parts:
            cells.append(
                Paragraph(
                    f"<b><font color='#4338CA'>Lease Options</font></b><br/>{' | '.join(parts)}",
                    styles["SchemeCell"],
                )
            )
    sfemi = multi_quotes.get("sfemi") or {}
    if sfemi.get("available") and sfemi.get("tenures"):
        parts = []
        for t, q in sorted(sfemi["tenures"].items(), key=lambda x: int(x[0])):
            tag = " (Promo*)" if int(t) == 15 else ""
            parts.append(f"{t}m: {_money(q.get('monthly_amount'))}/mo{tag}")
        if parts:
            cells.append(
                Paragraph(
                    f"<b><font color='#92400E'>SFEMI Plans</font></b><br/>{' | '.join(parts)}<br/>"
                    "<font color='#78350F'>*15m: Remaining Future EMIs Waived</font>",
                    styles["SchemeCell"],
                )
            )
    if not cells:
        return None
    col_w = 180 * mm / len(cells)
    return Table(
        [cells],
        colWidths=[col_w] * len(cells),
        style=TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), IVORY),
                ("BOX", (0, 0), (-1, -1), 0.4, BORDER),
                ("INNERGRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#EADCC6")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        ),
    )


def _line_card(index: int, line, styles) -> KeepTogether:
    snap = line.product_snapshot if isinstance(line.product_snapshot, dict) else {}
    thumb = _safe_thumb(snap.get("image_url"), size_mm=18.0)
    qr = _build_qr(snap.get("public_product_url") or "", size_mm=16.0)

    meta_bits = []
    if line.product_code:
        meta_bits.append(f"SKU: {escape(line.product_code)}")
    if snap.get("category"):
        meta_bits.append(escape(str(snap["category"])))
    if snap.get("brand"):
        meta_bits.append(f"Brand: {escape(str(snap['brand']))}")
    meta_html = " · ".join(meta_bits)

    specs_html = ""
    specs = snap.get("specs")
    if isinstance(specs, list) and specs:
        specs_html = "<br/><font size='7' color='#5F574F'>" + escape(" | ".join(str(s) for s in specs[:5])) + "</font>"
    elif line.description:
        specs_html = "<br/><font size='7' color='#5F574F'>" + escape(line.description) + "</font>"

    avail_html = (
        f"<br/><font size='7' color='#065F46'><b>{escape(line.availability_label)}</b></font>"
        if line.availability_label
        else ""
    )

    name_cell = Paragraph(
        f"<b>{index}. {escape(line.product_name)}</b>"
        + (f"<br/><font size='7' color='#6B625C'>{meta_html}</font>" if meta_html else "")
        + specs_html
        + avail_html,
        styles["LineName"],
    )

    plan_label = display_plan_label(line.plan_type)
    if line.plan_type == "DIRECT_SALE":
        rate_str = _money(line.unit_price)
        tenure_str = "Outright"
    else:
        rate_str = f"{_money(line.monthly_amount)}/mo"
        tenure_str = f"{line.tenure_months or '-'} mos"

    promo_note = ""
    if line.plan_type == "LUCKY_EMI" and (line.tenure_months or 15) == 15:
        promo_note = "<br/><font size='6.5' color='#92400E'>15m Promo: Future EMIs Waived</font>"

    header_row = [
        thumb if thumb else Paragraph("<font size='7' color='#9CA3AF'>No photo</font>", styles["QuoteSmallCenter"]),
        name_cell,
        qr if qr else Paragraph("", styles["QuoteSmall"]),
    ]
    top_table = Table(
        [header_row],
        colWidths=[22 * mm, 138 * mm, 20 * mm],
        style=TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("ALIGN", (0, 0), (0, 0), "CENTER"),
                ("ALIGN", (2, 0), (2, 0), "CENTER"),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("BACKGROUND", (0, 0), (-1, -1), colors.white),
                ("LINEABOVE", (0, 0), (-1, 0), 0.7, BROWN),
                ("LINEBEFORE", (0, 0), (0, -1), 0.5, BORDER),
                ("LINEAFTER", (-1, 0), (-1, -1), 0.5, BORDER),
            ]
        ),
    )

    detail_table = Table(
        [
            ["Selected Plan", "Qty", "Rate", "Tenure", "Deposit", "Discount", "Line Total"],
            [
                Paragraph(f"<b>{escape(plan_label)}</b>{promo_note}", styles["QuoteSmall"]),
                str(line.quantity),
                rate_str,
                tenure_str,
                _money(line.security_deposit) if line.security_deposit else "-",
                _money(line.discount_amount) if line.discount_amount else "-",
                Paragraph(f"<b>{escape(_money(line.line_total))}</b>", styles["QuoteSmallRight"]),
            ],
        ],
        colWidths=[42 * mm, 12 * mm, 29 * mm, 19 * mm, 25 * mm, 24 * mm, 29 * mm],
        style=TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), CREAM),
                ("TEXTCOLOR", (0, 0), (-1, 0), BROWN),
                ("FONTSIZE", (0, 0), (-1, 0), 7.2),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 1), (-1, 1), 7.8),
                ("ALIGN", (1, 0), (1, -1), "CENTER"),
                ("ALIGN", (2, 0), (2, -1), "RIGHT"),
                ("ALIGN", (3, 0), (3, -1), "CENTER"),
                ("ALIGN", (4, 0), (-1, -1), "RIGHT"),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("GRID", (0, 0), (-1, -1), 0.4, BORDER),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
                ("TOPPADDING", (0, 0), (-1, -1), 3.5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
            ]
        ),
    )

    flowables = [top_table, detail_table]
    strip = _multi_scheme_strip(snap.get("multi_scheme_quotes") or {}, styles)
    if strip:
        flowables.append(strip)
    flowables.append(Spacer(1, 3.5 * mm))
    return KeepTogether(flowables)


def build_brochure_quotation_pdf(*, quotation, public_url="") -> bytes:
    branding = get_branding_context()
    buffer = io.BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        rightMargin=15 * mm,
        leftMargin=15 * mm,
        topMargin=42 * mm,
        bottomMargin=18 * mm,
        title=quotation.quotation_no,
        author=branding.business_name,
    )
    styles = getSampleStyleSheet()
    styles.add(
        ParagraphStyle(
            name="QuoteSmall",
            parent=styles["Normal"],
            fontSize=7.8,
            leading=10.5,
            textColor=INK,
        )
    )
    styles.add(
        ParagraphStyle(
            name="QuoteSmallRight",
            parent=styles["Normal"],
            fontSize=7.8,
            leading=10.5,
            alignment=2,
            textColor=INK,
        )
    )
    styles.add(
        ParagraphStyle(
            name="QuoteSmallCenter",
            parent=styles["Normal"],
            fontSize=7.2,
            leading=9.5,
            alignment=1,
            textColor=MUTED,
        )
    )
    styles.add(
        ParagraphStyle(
            name="LineName",
            parent=styles["Normal"],
            fontSize=8.8,
            leading=11.5,
            textColor=INK,
        )
    )
    styles.add(
        ParagraphStyle(
            name="SchemeCell",
            parent=styles["Normal"],
            fontSize=6.8,
            leading=9.2,
            textColor=INK,
        )
    )
    styles.add(
        ParagraphStyle(
            name="QuoteMuted",
            parent=styles["Normal"],
            fontSize=8,
            leading=11,
            textColor=MUTED,
        )
    )

    plan_display = display_plan_label(quotation.quotation_type)
    cust_address = ", ".join(filter(None, [quotation.location, quotation.address_text])) or "-"

    story = [
        Paragraph(
            f"<font color='#5B3A29'><b>Customer Quotation &amp; Rate Sheet</b></font>",
            styles["Heading1"],
        ),
        Spacer(1, 2 * mm),
        Table(
            [
                ["Quotation No", quotation.quotation_no, "Date", quotation.created_at.strftime("%d %b %Y")],
                [
                    "Valid Until",
                    quotation.validity_date.strftime("%d %b %Y") if quotation.validity_date else "On confirmation",
                    "Plan Type",
                    plan_display,
                ],
                ["Prepared For", quotation.customer_name, "Phone", quotation.phone],
                ["Email", quotation.email or "-", "Status", quotation.status],
                [
                    "Address / Location",
                    cust_address,
                    "Exp. Delivery",
                    quotation.expected_delivery_date.strftime("%d %b %Y") if quotation.expected_delivery_date else "-",
                ],
            ],
            colWidths=[32 * mm, 63 * mm, 28 * mm, 57 * mm],
            style=TableStyle(
                [
                    ("GRID", (0, 0), (-1, -1), 0.45, BORDER),
                    ("BACKGROUND", (0, 0), (0, -1), CREAM),
                    ("BACKGROUND", (2, 0), (2, -1), CREAM),
                    ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
                    ("FONTNAME", (2, 0), (2, -1), "Helvetica-Bold"),
                    ("TEXTCOLOR", (0, 0), (0, -1), BROWN),
                    ("TEXTCOLOR", (2, 0), (2, -1), BROWN),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("FONTSIZE", (0, 0), (-1, -1), 8),
                    ("LEFTPADDING", (0, 0), (-1, -1), 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            ),
        ),
        Spacer(1, 4 * mm),
    ]

    # Linked Brochure callout
    if getattr(quotation, "brochure_id", None) and getattr(quotation, "brochure", None):
        brochure = quotation.brochure
        brochure_text = (
            f"<b>Linked Brochure:</b> {escape(brochure.title)} "
            f"({escape(brochure.brochure_no)})<br/>"
            f"<font size='7' color='#5F574F'>Ask our showroom team or scan the quotation QR code "
            "to view/download the complete linked product brochure.</font>"
        )
        story.extend(
            [
                Table(
                    [[Paragraph(brochure_text, styles["QuoteSmall"])]],
                    colWidths=[180 * mm],
                    style=TableStyle(
                        [
                            ("BACKGROUND", (0, 0), (-1, -1), GREEN_BG),
                            ("BOX", (0, 0), (-1, -1), 0.5, GREEN_TEXT),
                            ("LEFTPADDING", (0, 0), (-1, -1), 7),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 7),
                            ("TOPPADDING", (0, 0), (-1, -1), 4.5),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
                        ]
                    ),
                ),
                Spacer(1, 4 * mm),
            ]
        )

    story.append(
        Paragraph(
            f"<b>Quoted Products &amp; Plan Comparison</b> ({quotation.lines.count()} item(s))",
            styles["Heading3"],
        )
    )
    story.append(Spacer(1, 2 * mm))

    for idx, line in enumerate(quotation.lines.all(), 1):
        story.append(_line_card(idx, line, styles))

    # Summary + Quotation QR side by side
    summary_table = Table(
        [
            ["Subtotal", _money(quotation.subtotal_amount)],
            ["Quotation discount", f"-{_money(quotation.discount_amount)}" if quotation.discount_amount else _money(0)],
            ["Delivery charge", _money(quotation.delivery_charge)],
            ["Refundable security deposit", _money(quotation.security_deposit_total)],
            ["Total payable now", _money(quotation.total_payable_now)],
            ["Recurring monthly total", f"{_money(quotation.recurring_monthly_total)}/mo"],
            ["Grand / projected total", _money(quotation.grand_total)],
        ],
        colWidths=[58 * mm, 36 * mm],
        style=TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.45, BORDER),
                ("BACKGROUND", (0, 0), (0, -1), CREAM),
                ("BACKGROUND", (0, -1), (-1, -1), BROWN),
                ("TEXTCOLOR", (0, -1), (-1, -1), colors.white),
                ("FONTNAME", (0, -1), (-1, -1), "Helvetica-Bold"),
                ("FONTNAME", (0, 4), (-1, 4), "Helvetica-Bold"),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("FONTSIZE", (0, 0), (-1, -1), 8.2),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        ),
    )

    public_qr = _build_qr(public_url, size_mm=24.0)
    if public_qr and public_url:
        qr_box = Table(
            [
                [public_qr],
                [Paragraph(f"<b>Scan for live quotation &amp; PDF</b><br/><font size='6.2' color='#5F574F'>{escape(public_url[:80])}</font>", styles["QuoteSmallCenter"])],
            ],
            colWidths=[80 * mm],
            style=TableStyle(
                [
                    ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("BACKGROUND", (0, 0), (-1, -1), IVORY),
                    ("BOX", (0, 0), (-1, -1), 0.45, BORDER),
                    ("TOPPADDING", (0, 0), (-1, -1), 6),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                ]
            ),
        )
        summary_block = Table(
            [[qr_box, "", summary_table]],
            colWidths=[80 * mm, 6 * mm, 94 * mm],
            style=TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ]
            ),
        )
    else:
        summary_block = summary_table

    story.append(KeepTogether([Spacer(1, 2 * mm), summary_block, Spacer(1, 5 * mm)]))

    terms_html = escape(quotation.terms_text or "Terms available from our showroom team.").replace("\n", "<br/>")
    story.append(
        KeepTogether(
            [
                Paragraph("<b>Terms &amp; Conditions</b>", styles["Heading4"]),
                Paragraph(terms_html, styles["QuoteMuted"]),
                Spacer(1, 3 * mm),
                Table(
                    [[Paragraph(f"<b>Important:</b> {escape(DISCLAIMER)}", styles["QuoteSmall"])]],
                    colWidths=[180 * mm],
                    style=TableStyle(
                        [
                            ("BACKGROUND", (0, 0), (-1, -1), AMBER_BG),
                            ("BOX", (0, 0), (-1, -1), 0.5, AMBER_BORDER),
                            ("TEXTCOLOR", (0, 0), (-1, -1), AMBER_TEXT),
                            ("LEFTPADDING", (0, 0), (-1, -1), 6),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                            ("TOPPADDING", (0, 0), (-1, -1), 4),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                        ]
                    ),
                ),
                Spacer(1, 6 * mm),
                Table(
                    [
                        [
                            Paragraph(
                                f"<br/><br/>____________________________<br/><b>{escape(branding.customer_signature_label)}</b><br/>"
                                f"<font size='7' color='#5F574F'>{escape(quotation.customer_name)}</font>",
                                styles["QuoteSmallCenter"],
                            ),
                            Paragraph(
                                f"<br/><br/>____________________________<br/><b>{escape(branding.authorized_signatory_label)}</b><br/>"
                                f"<font size='7' color='#5F574F'>{escape(branding.business_name)}</font>",
                                styles["QuoteSmallCenter"],
                            ),
                        ]
                    ],
                    colWidths=[90 * mm, 90 * mm],
                    style=TableStyle(
                        [
                            ("BOX", (0, 0), (0, 0), 0.4, BORDER),
                            ("BOX", (1, 0), (1, 0), 0.4, BORDER),
                            ("BACKGROUND", (0, 0), (-1, -1), IVORY),
                            ("TOPPADDING", (0, 0), (-1, -1), 5),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                        ]
                    ),
                ),
            ]
        )
    )

    decorator = make_platypus_page_decorator(
        branding=branding,
        document_no=quotation.quotation_no,
        doc_badge="QUOTATION",
    )
    document.build(story, onFirstPage=decorator, onLaterPages=decorator)
    return buffer.getvalue()
