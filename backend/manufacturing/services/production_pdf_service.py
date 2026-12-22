"""PDF generator for Production Job Gate Challan & Full Bed Cost Sheet (Wood, Raw Materials, Labour & Outsource)."""
from __future__ import annotations

import io
from decimal import Decimal
from xml.sax.saxutils import escape as xml_escape

from django.utils import timezone
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from manufacturing.models import MONEY_ZERO, ProductionExecutionMode, ProductionJob, ProductionJobType
from manufacturing.services.production_service import build_production_job_cost_sheet
from subscriptions.services.pdf_branding_service import get_branding_context, make_platypus_page_decorator


def _esc(val) -> str:
    return xml_escape(str(val or ""))


def _fmt_money(val) -> str:
    amount = Decimal(str(val if val not in (None, "") else MONEY_ZERO)).quantize(Decimal("0.01"))
    return f"Rs. {amount:,.2f}"


def _fmt_qty(val) -> str:
    qty = Decimal(str(val if val not in (None, "") else "0.000")).quantize(Decimal("0.001"))
    text = format(qty, "f").rstrip("0").rstrip(".")
    return text or "0"


def render_production_document_pdf(job: ProductionJob, doc_type: str = "COST_SHEET") -> tuple[bytes, str]:
    norm = (doc_type or "COST_SHEET").strip().upper()
    if norm not in {"CHALLAN", "COST_SHEET"}:
        raise ValueError("doc_type must be CHALLAN or COST_SHEET.")

    branding = get_branding_context()
    sheet = build_production_job_cost_sheet(job)
    styles = getSampleStyleSheet()
    small = ParagraphStyle("prod_small", parent=styles["Normal"], fontSize=8.5, leading=11)
    small_bold = ParagraphStyle("prod_small_bold", parent=small, fontName="Helvetica-Bold")

    title_map = {
        "CHALLAN": "PRODUCTION / WORKSHOP GATE CHALLAN",
        "COST_SHEET": "PRODUCTION COST SHEET (RAW, LAKRI, LABOUR & OUTSOURCE)",
    }

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=15 * mm,
        rightMargin=15 * mm,
        topMargin=42 * mm,
        bottomMargin=18 * mm,
        title=f"{norm} - {job.job_no}",
    )

    story = []
    mode_label = (
        "Vendor Outsource" if job.execution_mode == ProductionExecutionMode.VENDOR_OUTSOURCE else "In-House Workshop"
    )
    job_type_label = (
        f"Finishing ({job.get_finishing_category_display()})"
        if job.job_type == ProductionJobType.FINISHING and job.finishing_category
        else job.get_job_type_display()
    )
    title_strip = Table(
        [
            [
                Paragraph(
                    f"<font color='#fefce8'><b>{_esc(title_map[norm])}</b></font>",
                    ParagraphStyle("prod_t", parent=styles["Normal"], fontSize=10.5, leading=13.5),
                ),
                Paragraph(
                    f"<font color='#fde68a'><b>{_esc(job.get_status_display())}</b></font><br/>"
                    f"<font color='#fefce8' size='8'>Job #: {_esc(job.job_no)} · {_esc(mode_label)}</font>",
                    ParagraphStyle("prod_r", parent=styles["Normal"], fontSize=8.2, leading=11, alignment=2),
                ),
            ]
        ],
        colWidths=[108 * mm, 72 * mm],
    )
    title_strip.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#1e293b")),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 10),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.extend([title_strip, Spacer(1, 5 * mm)])

    fg_name = job.finished_good_inventory_item.product.name if job.finished_good_inventory_item.product_id else job.finished_good_inventory_item.sku
    stock_rule_note = "Stock-Neutral Finishing (No +1 Duplicate Stock)" if job.job_type == ProductionJobType.FINISHING else "Manufacturing Receipt (+Output Qty)"
    meta_rows = [
        [Paragraph("<b>Product / Bed</b>", small), Paragraph(_esc(f"{fg_name} ({job.finished_good_inventory_item.sku or '-'})"), small_bold),
         Paragraph("<b>Job Type</b>", small), Paragraph(_esc(job_type_label), small)],
        [Paragraph("<b>Job Date</b>", small), Paragraph(_esc(str(job.job_date)), small),
         Paragraph("<b>Output Qty</b>", small), Paragraph(_esc(f"{_fmt_qty(job.completed_output_qty)} / {_fmt_qty(job.planned_output_qty)}"), small)],
        [Paragraph("<b>Location</b>", small), Paragraph(_esc(job.stock_location.name if job.stock_location_id else "-"), small),
         Paragraph("<b>Stock Rule</b>", small), Paragraph(_esc(stock_rule_note), small)],
        [Paragraph("<b>BOM Ref</b>", small), Paragraph(_esc(f"{job.bom.bom_no} (Rev {job.bom.revision_no})" if job.bom_id else "Manual / No BOM"), small),
         Paragraph("<b>Completion Days</b>", small), Paragraph(_esc(f"{job.completion_days} day(s)" if job.completion_days is not None else "Open"), small)],
    ]
    if job.execution_mode == ProductionExecutionMode.VENDOR_OUTSOURCE:
        meta_rows.append(
            [
                Paragraph("<b>Vendor</b>", small), Paragraph(_esc(job.vendor.name if job.vendor_id else "-"), small_bold),
                Paragraph("<b>Challan / Bill</b>", small), Paragraph(_esc(f"{job.vendor_challan_no or '-'}" + (f" · Bill {sheet['vendor_purchase_bill_no']}" if sheet.get("vendor_purchase_bill_no") else "")), small),
            ]
        )
    meta_tbl = Table(meta_rows, colWidths=[28 * mm, 64 * mm, 30 * mm, 58 * mm])
    meta_tbl.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
                ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f8fafc")),
                ("BACKGROUND", (2, 0), (2, -1), colors.HexColor("#f8fafc")),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("PADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.extend([meta_tbl, Spacer(1, 5 * mm)])

    # Raw Materials, Lakri/Wood, Headboard/Footboard & Accessories
    story.append(Paragraph("<b>Raw Materials, Wood (Lakri) &amp; Accessories</b>", small_bold))
    story.append(Spacer(1, 2 * mm))
    if norm == "CHALLAN":
        mat_data = [["#", "Item", "Unit", "Kind", "Qty", "Notes / Part"]]
        for i, ml in enumerate(job.material_issue_lines.select_related("inventory_item", "inventory_item__product", "issued_to_employee").all(), start=1):
            uom = ml.unit_of_measure or ml.inventory_item.unit_of_measure or "PCS"
            part_txt = " / ".join(x for x in [ml.work_part, f"To: {ml.issued_to_employee.name}" if ml.issued_to_employee_id else "", ml.notes] if x)
            mat_data.append([
                str(i),
                _esc(ml.description or ml.inventory_item.product.name),
                _esc(uom),
                _esc(ml.entry_kind),
                _fmt_qty(ml.quantity),
                _esc(part_txt or "-"),
            ])
        if len(mat_data) == 1:
            mat_data.append(["-", "No raw materials issued yet.", "-", "-", "-", "-"])
        mat_tbl = Table(mat_data, colWidths=[8 * mm, 64 * mm, 16 * mm, 18 * mm, 20 * mm, 54 * mm], repeatRows=1)
    else:
        mat_data = [["Material / Wood / Acc", "Unit", "Planned", "Issued", "Return", "Net Used", "Var", "Cost"]]
        for m in sheet["materials"]:
            mat_data.append([
                _esc(m["name"]),
                _esc(m["unit_of_measure"]),
                _fmt_qty(m["planned_qty"]),
                _fmt_qty(m["issued_qty"]),
                _fmt_qty(m["returned_qty"]),
                _fmt_qty(m["net_used_qty"]),
                _fmt_qty(m["variance_qty"]),
                _fmt_money(m["actual_cost"]),
            ])
        if len(mat_data) == 1:
            mat_data.append(["No material lines recorded.", "-", "-", "-", "-", "-", "-", "Rs. 0.00"])
        mat_tbl = Table(mat_data, colWidths=[56 * mm, 14 * mm, 17 * mm, 17 * mm, 16 * mm, 18 * mm, 16 * mm, 26 * mm], repeatRows=1)

    mat_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 7.8),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
                ("PADDING", (0, 0), (-1, -1), 4),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ]
        )
    )
    story.extend([mat_tbl, Spacer(1, 5 * mm)])

    # Staff Labour Table
    story.append(Paragraph("<b>Fitting, Carpentry &amp; Polish Staff Labour</b>", small_bold))
    story.append(Spacer(1, 2 * mm))
    lab_data = [["Staff", "Activity / Part", "Type", "Qty x Rate", "Days", "Wage", "Status"]]
    for lr in job.labor_lines.select_related("employee").all():
        worker_name = lr.employee.name if lr.employee_id else "Unassigned"
        act = f"{lr.activity_name}" + (f" ({lr.work_part})" if lr.work_part else "")
        qty_rate = f"{lr.piece_count or 1} x {_fmt_money(lr.rate_per_unit)}" if lr.rate_per_unit and lr.rate_per_unit > 0 else f"{lr.piece_count or 1} pc"
        pay_status = f"Paid ({lr.payment_mode})" if lr.is_paid else ("Posted" if lr.is_posted else "Pending")
        lab_data.append([
            _esc(worker_name),
            _esc(act),
            _esc(lr.wage_type),
            _esc(qty_rate),
            f"{lr.days_taken}d" if lr.days_taken is not None else "-",
            _fmt_money(lr.wage_amount),
            _esc(pay_status),
        ])
    if len(lab_data) == 1:
        lab_data.append(["No staff labor lines recorded.", "-", "-", "-", "-", "Rs. 0.00", "-"])
    lab_tbl = Table(lab_data, colWidths=[30 * mm, 44 * mm, 20 * mm, 28 * mm, 12 * mm, 23 * mm, 23 * mm], repeatRows=1)
    lab_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 7.6),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
                ("PADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.extend([lab_tbl, Spacer(1, 5 * mm)])

    # Totals summary on COST_SHEET
    if norm == "COST_SHEET":
        t = sheet["totals"]
        tot_rows = [
            ["Raw Material / Wood / Accessories Cost", _fmt_money(t["raw_material_cost"])],
            ["Staff Labour Cost (Fitting / Carpentry / Polish)", _fmt_money(t["labor_cost"])],
            ["Overhead Cost", _fmt_money(t["overhead_cost"])],
            ["Vendor Outsource Bill", _fmt_money(t["vendor_bill_amount"])],
            ["Vendor Transport Cost", _fmt_money(t["vendor_transport_cost"])],
            ["TOTAL PRODUCTION COST", _fmt_money(t["total_production_cost"])],
            [f"FINAL COST PER FINISHED UNIT (Basis: {_fmt_qty(sheet['output_basis_qty'])})", _fmt_money(t["cost_per_finished_unit"])],
        ]
        tot_tbl = Table(tot_rows, colWidths=[125 * mm, 55 * mm])
        tot_tbl.setStyle(
            TableStyle(
                [
                    ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
                    ("FONTNAME", (0, -2), (-1, -1), "Helvetica-Bold"),
                    ("BACKGROUND", (0, -2), (-1, -2), colors.HexColor("#f1f5f9")),
                    ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#dcfce7")),
                    ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                    ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                    ("PADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        story.extend([tot_tbl, Spacer(1, 6 * mm)])
    else:
        story.append(Spacer(1, 8 * mm))
        sig = Table(
            [["Issued By (Store / Admin)", "Received By (Mistri / Vendor)", "Checked By (Owner)"]],
            colWidths=[60 * mm, 60 * mm, 60 * mm],
        )
        sig.setStyle(
            TableStyle(
                [
                    ("LINEABOVE", (0, 0), (-1, 0), 0.6, colors.HexColor("#475569")),
                    ("ALIGN", (0, 0), (-1, 0), "CENTER"),
                    ("FONTSIZE", (0, 0), (-1, 0), 8),
                    ("TOPPADDING", (0, 0), (-1, 0), 5),
                ]
            )
        )
        story.append(sig)
        story.append(Spacer(1, 4 * mm))

    story.append(HRFlowable(width="100%", thickness=0.4, color=colors.HexColor("#cbd5e1")))
    story.append(Spacer(1, 2 * mm))
    story.append(
        Paragraph(
            f"Generated on {timezone.localtime().strftime('%d %b %Y %H:%M')} · {_esc(getattr(branding, 'business_name', None) or 'Subidha Core')}",
            ParagraphStyle("prod_foot", parent=styles["Normal"], fontSize=7.2, textColor=colors.HexColor("#64748b")),
        )
    )

    page_cb = make_platypus_page_decorator(
        branding=branding,
        document_no=job.job_no,
        doc_badge=f"PRODUCTION {norm}",
    )
    doc.build(story, onFirstPage=page_cb, onLaterPages=page_cb)
    filename = f"{norm.lower()}-{job.job_no}.pdf"
    return buf.getvalue(), filename
