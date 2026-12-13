"""PDF generator for Maintenance Gate Challan, Customer Estimate, Customer Invoice & Business Cost Sheet."""
from __future__ import annotations

import io
from decimal import Decimal
from xml.sax.saxutils import escape as xml_escape

from django.utils import timezone
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import HRFlowable, Image as RLImage, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from service_desk.models import MONEY_ZERO, MaintenanceLocationMode, MaintenanceOrder
from subscriptions.services.pdf_branding_service import get_branding_context, make_platypus_page_decorator


def _esc(val) -> str:
    return xml_escape(str(val or ""))


def _fmt_money(val) -> str:
    amount = Decimal(str(val if val not in (None, "") else MONEY_ZERO)).quantize(Decimal("0.01"))
    return f"Rs. {amount:,.2f}"


def _fmt_qty(val) -> str:
    qty = Decimal(str(val if val not in (None, "") else "1.000")).quantize(Decimal("0.001"))
    text = format(qty, "f").rstrip("0").rstrip(".")
    return text or "0"


def render_maintenance_document_pdf(order: MaintenanceOrder, doc_type: str = "CHALLAN") -> tuple[bytes, str]:
    norm = (doc_type or "CHALLAN").strip().upper()
    if norm not in {"CHALLAN", "ESTIMATE", "INVOICE", "COST_SHEET"}:
        raise ValueError("doc_type must be CHALLAN, ESTIMATE, INVOICE, or COST_SHEET.")

    branding = get_branding_context()
    styles = getSampleStyleSheet()
    small = ParagraphStyle("mnt_small", parent=styles["Normal"], fontSize=8.5, leading=11)
    small_bold = ParagraphStyle("mnt_small_bold", parent=small, fontName="Helvetica-Bold")

    title_map = {
        "CHALLAN": "MAINTENANCE DISPATCH GATE CHALLAN",
        "ESTIMATE": "MAINTENANCE COST & VAN FARE ESTIMATE",
        "INVOICE": "CUSTOMER MAINTENANCE & VAN FARE INVOICE",
        "COST_SHEET": "INTERNAL MAINTENANCE, TRANSPORT & VARIANCE SHEET",
    }

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=15 * mm,
        rightMargin=15 * mm,
        topMargin=42 * mm,
        bottomMargin=18 * mm,
        title=f"{norm} - {order.order_no}",
    )

    story = []
    title_strip = Table(
        [
            [
                Paragraph(
                    f"<font color='#fefce8'><b>{_esc(title_map[norm])}</b></font>",
                    ParagraphStyle("mnt_t", parent=styles["Normal"], fontSize=11, leading=14),
                ),
                Paragraph(
                    f"<font color='#fde68a'><b>{_esc(order.get_status_display())}</b></font><br/><font color='#fefce8' size='8'>Order #: {_esc(order.order_no)} · {_esc(order.get_source_type_display())}</font>",
                    ParagraphStyle("mnt_r", parent=styles["Normal"], fontSize=8.5, leading=11, alignment=2),
                ),
            ]
        ],
        colWidths=[106 * mm, 74 * mm],
    )
    title_strip.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#543310")),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("TOPPADDING", (0, 0), (-1, -1), 7),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(title_strip)
    story.append(Spacer(1, 3.5 * mm))

    dest_label = (
        f"Vendor Warehouse: {_esc(order.vendor_name or (order.maintenance_location.name if order.maintenance_location_id else '—'))} "
        + (f"({_esc(order.vendor_phone)})" if order.vendor_phone else "")
        if order.location_mode == MaintenanceLocationMode.VENDOR_WAREHOUSE
        else f"Own Workshop: {_esc(order.maintenance_location.name if order.maintenance_location_id else 'Own Maintenance Workshop')}"
    )
    left_box = [
        "<b>Item &amp; Source Details</b>",
        f"Item / Asset: {_esc(order.product_name_snapshot)}",
        f"SKU / Asset Code: {_esc(order.sku_snapshot or '—')} | Qty: {_fmt_qty(order.quantity)}",
        f"From Warehouse: {_esc(order.source_location.name if order.source_location_id else '—')}",
        f"Return Warehouse: {_esc(order.return_location.name if order.return_location_id else '—')}",
    ]
    right_box = [
        "<b>Destination &amp; Transport</b>",
        dest_label,
        f"Vehicle / Carrier: {_esc(order.transport_vehicle_details or '—')}",
        f"Customer: {_esc(order.customer_name or 'Internal Business Stock')}"
        + (f" ({_esc(order.customer_phone)})" if order.customer_phone else ""),
        f"Expected Return: {order.expected_return_date.isoformat() if order.expected_return_date else '—'}",
    ]
    it = Table([[Paragraph("<br/>".join(left_box), small), Paragraph("<br/>".join(right_box), small)]], colWidths=[89 * mm, 89 * mm])
    it.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
                ("BOX", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    story.append(it)
    story.append(Spacer(1, 3 * mm))
    story.append(Paragraph(f"<b>Issue / Scope:</b> {_esc(order.issue_title)}", small))
    if order.issue_details:
        story.append(Paragraph(_esc(order.issue_details).replace("\n", "<br/>"), small))
    story.append(Spacer(1, 3 * mm))

    materials = list(order.material_lines.all())

    if norm in {"ESTIMATE", "INVOICE"}:
        rows = [["#", "Charge Head", "Amount"]]
        if norm == "ESTIMATE":
            rows.append(["1", "Estimated Maintenance / Repair Charge", _fmt_money(order.estimated_customer_charge or order.customer_repair_charge)])
            rows.append(["2", "Estimated Customer Van Fare", _fmt_money(order.estimated_van_fare_charge or order.customer_van_fare)])
            tot_est = Decimal(str(order.estimated_customer_charge or order.customer_repair_charge or 0)) + Decimal(str(order.estimated_van_fare_charge or order.customer_van_fare or 0))
            rows.append(["", "Total Estimated Payable", _fmt_money(tot_est)])
        else:
            rows.append(["1", "Maintenance & Repair Service Charge", _fmt_money(order.customer_repair_charge)])
            rows.append(["2", "Customer Van Fare / Transport Charge", _fmt_money(order.customer_van_fare)])
            rows.append(["3", "Billable Replacement Parts / Materials", _fmt_money(order.customer_material_charge)])
            rows.append(["4", f"GST / Tax ({order.customer_tax_rate_percent}%)", _fmt_money(order.customer_tax_amount)])
            rows.append(["", "Total Customer Payable", _fmt_money(order.total_customer_charge)])
            rows.append(["", "Amount Paid", _fmt_money(order.customer_paid_amount)])
        ct = Table(rows, colWidths=[12 * mm, 124 * mm, 42 * mm])
        ct.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("ALIGN", (2, 0), (-1, -1), "RIGHT"),
                    ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#cbd5e1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        story.append(ct)

    if norm == "COST_SHEET":
        story.append(Paragraph("<b>1. Internal Maintenance, Transport &amp; Variance Sheet</b>", small_bold))
        story.append(Spacer(1, 1.5 * mm))
        cost_rows = [
            ["Cost Component", "Estimated", "Actual", "Notes"],
            ["Going Transport Cost", "—", _fmt_money(order.outbound_transport_cost), "To maintenance"],
            ["Return Transport Cost", "—", _fmt_money(order.return_transport_cost), "From maintenance"],
            ["Total Transport Cost", _fmt_money(order.estimated_transport_cost), _fmt_money(order.total_transport_cost), "Going + Return"],
            ["Workshop Labour Cost", _fmt_money(order.estimated_repair_cost), _fmt_money(order.workshop_labour_cost), "Own workshop"],
            ["Vendor Repair Charge", "—", _fmt_money(order.vendor_repair_charge), _esc(order.vendor_name or "—")],
            ["Raw Materials / Parts", _fmt_money(order.estimated_material_cost), _fmt_money(order.raw_material_cost), f"{len(materials)} line(s)"],
            ["Other Expense", "—", _fmt_money(order.other_expense_cost), ""],
            ["Total Internal Cost", _fmt_money(order.estimated_total_cost), _fmt_money(order.total_maintenance_cost), _esc(order.get_estimate_variance_status_display())],
            ["Customer Van Fare & Bill", _fmt_money(order.estimated_customer_charge), _fmt_money(order.total_customer_charge), "If sold/billable"],
            ["Net Margin / (Net Cost)", "—", _fmt_money(order.net_margin_or_cost), "Customer - Cost"],
        ]
        vt = Table(cost_rows, colWidths=[56 * mm, 32 * mm, 32 * mm, 58 * mm])
        vt.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#065f46")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTNAME", (0, 8), (-1, 8), "Helvetica-Bold"),
                    ("ALIGN", (1, 0), (2, -1), "RIGHT"),
                    ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#cbd5e1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 3.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
                ]
            )
        )
        story.append(vt)

    story.append(Spacer(1, 6 * mm))
    auth_sig_flowable = Paragraph("______________________", small)
    if getattr(branding, "authorized_signature_path", ""):
        try:
            auth_sig_flowable = RLImage(branding.authorized_signature_path, width=38 * mm, height=13 * mm)
            auth_sig_flowable.hAlign = "LEFT"
        except Exception:
            auth_sig_flowable = Paragraph("______________________", small)

    sig = Table(
        [
            [auth_sig_flowable, ""],
            [
                f"Prepared / Authorised ({_esc(branding.authorized_signatory_label or branding.business_name)})",
                "Receiver / Vendor Sign: ___________________",
            ],
        ],
        colWidths=[90 * mm, 88 * mm],
    )
    sig.setStyle(
        TableStyle(
            [
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
            ]
        )
    )
    story.append(sig)

    page_decorator = make_platypus_page_decorator(
        branding=branding,
        document_no=order.order_no,
        doc_badge=f"MAINTENANCE {norm}",
    )
    doc.build(story, onFirstPage=page_decorator, onLaterPages=page_decorator)
    return buf.getvalue(), order.order_no
