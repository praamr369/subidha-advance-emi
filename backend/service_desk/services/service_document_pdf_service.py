"""PDF generation for Service Proforma, Service Invoice, and Business Cost & Variance Sheet."""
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

from service_desk.models import MONEY_ZERO, ServiceRequestFulfillmentMode, ServiceWarrantyRequest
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


def ensure_service_document_number(req: ServiceWarrantyRequest, doc_type: str) -> str:
    """Assign and persist sequential-style Proforma or Invoice number on first generation."""
    now = timezone.now()
    norm = (doc_type or "PROFORMA").strip().upper()
    if norm == "PROFORMA":
        if not req.proforma_no:
            req.proforma_no = f"SPRF-{req.request_no}"[:40]
            req.proforma_generated_at = now
            req.save(update_fields=["proforma_no", "proforma_generated_at", "updated_at"])
        return req.proforma_no
    if norm == "INVOICE":
        if not req.service_invoice_no:
            req.service_invoice_no = f"SINV-{req.request_no}"[:40]
            req.service_invoice_generated_at = now
            req.save(update_fields=["service_invoice_no", "service_invoice_generated_at", "updated_at"])
        return req.service_invoice_no
    return f"SBIZ-{req.request_no}"[:40]


def render_service_document_pdf(req: ServiceWarrantyRequest, doc_type: str = "PROFORMA") -> tuple[bytes, str]:
    """Render a PROFORMA, INVOICE, or BUSINESS_SHEET PDF for a ServiceWarrantyRequest."""
    norm = (doc_type or "PROFORMA").strip().upper()
    if norm not in {"PROFORMA", "INVOICE", "BUSINESS_SHEET"}:
        raise ValueError("doc_type must be PROFORMA, INVOICE, or BUSINESS_SHEET.")

    doc_no = ensure_service_document_number(req, norm)
    branding = get_branding_context()
    styles = getSampleStyleSheet()
    small = ParagraphStyle("srv_small", parent=styles["Normal"], fontSize=8.5, leading=11)
    small_bold = ParagraphStyle("srv_small_bold", parent=small, fontName="Helvetica-Bold")
    title_style = ParagraphStyle("srv_title", parent=styles["Heading2"], fontSize=13, leading=16, alignment=2)

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=15 * mm,
        rightMargin=15 * mm,
        topMargin=42 * mm,
        bottomMargin=18 * mm,
        title=f"{norm} - {doc_no}",
    )

    heading_map = {
        "PROFORMA": "SERVICE PROFORMA / ESTIMATE",
        "INVOICE": "FREE WARRANTY SERVICE VOUCHER" if req.is_free_warranty_service else "SERVICE INVOICE",
        "BUSINESS_SHEET": "SERVICE BUSINESS COST, LABOUR & VARIANCE SHEET",
    }

    story = []
    title_strip = Table(
        [
            [
                Paragraph(
                    f"<font color='#fefce8'><b>{_esc(heading_map[norm])}</b></font>",
                    ParagraphStyle("srv_t", parent=styles["Normal"], fontSize=11, leading=14),
                ),
                Paragraph(
                    f"<font color='#fde68a'><b>{_esc(req.get_status_display())}</b></font><br/><font color='#fefce8' size='8'>Doc #: {_esc(doc_no)} · Req #: {_esc(req.request_no)}</font>",
                    ParagraphStyle("srv_r", parent=styles["Normal"], fontSize=8.5, leading=11, alignment=2),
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

    # Customer & Job Info Box
    prod_label = req.product_name_snapshot or (req.product.name if req.product_id else "—")
    if req.fulfillment_mode == ServiceRequestFulfillmentMode.THIRD_PARTY:
        p_name = _esc(req.third_party_provider_name or req.assigned_person_name or "—")
        p_phone = _esc(req.third_party_provider_phone or req.assigned_person_phone)
        provider_text = (
            f"3rd-Party Provider: {p_name}"
            + (f" ({p_phone})" if p_phone else "")
        )
    else:
        w_name = _esc(req.assigned_person_name or "Pending")
        w_role = _esc((req.assigned_person_role or "").replace("_", " "))
        w_phone = _esc(req.assigned_person_phone)
        provider_text = (
            f"Assigned Worker / Tech: {w_name}"
            + (f" ({w_role})" if w_role else "")
            + (f" · {w_phone}" if w_phone else "")
        )

    cust_left = [
        "<b>Customer Details</b>",
        f"Name: {_esc(req.customer_name)}",
        f"Phone: {_esc(req.customer_phone)}",
        f"Address: {_esc(req.customer_address or '—')}",
        f"Mode: {_esc(req.get_service_mode_display())}",
    ]
    job_right = [
        "<b>Service &amp; Product Details</b>",
        f"Product: {_esc(prod_label)}",
        f"Category: {_esc(req.get_service_category_display())}",
        f"Ref / Bill #: {_esc(req.invoice_number_input or '—')} | Serial: {_esc(req.serial_number or '—')}",
        provider_text,
    ]
    info_table = Table(
        [[Paragraph("<br/>".join(cust_left), small), Paragraph("<br/>".join(job_right), small)]],
        colWidths=[89 * mm, 89 * mm],
    )
    info_table.setStyle(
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
    story.append(info_table)
    story.append(Spacer(1, 3 * mm))

    story.append(Paragraph(f"<b>Issue / Service Scope:</b> {_esc(req.issue_title)}", small))
    if req.issue_description:
        story.append(Paragraph(_esc(req.issue_description).replace("\n", "<br/>"), small))
    story.append(Spacer(1, 3 * mm))

    # Services Table (shown on all 3 documents)
    service_lines = list(req.service_lines.select_related("service_catalog_item").all())
    svc_rows = [["#", "Service Description", "Qty", "Rate", "Tax", "Amount"]]
    svc_subtotal = MONEY_ZERO
    for idx, line in enumerate(service_lines, start=1):
        code_tag = f" [{_esc(line.service_catalog_item.code)}]" if line.service_catalog_item_id else ""
        desc = f"{_esc(line.service_name)}{code_tag}"
        if line.notes:
            desc += f"<br/>{_esc(line.notes)}"
        tax_disp = (
            f"{_fmt_money(line.tax_amount)} ({line.tax_rate_percent}%)"
            if Decimal(str(line.tax_amount or 0)) > MONEY_ZERO
            else "—"
        )
        line_gross = Decimal(str(line.line_total_charge or 0)) + Decimal(str(line.tax_amount or 0))
        svc_subtotal += Decimal(str(line.line_total_charge or 0))
        svc_rows.append(
            [
                str(idx),
                Paragraph(desc, small),
                _fmt_qty(line.quantity),
                _fmt_money(line.unit_charge),
                tax_disp,
                _fmt_money(line_gross),
            ]
        )
    if len(svc_rows) == 1:
        svc_rows.append(["—", Paragraph("No service line items recorded yet.", small), "—", "—", "—", _fmt_money(0)])

    svc_table = Table(svc_rows, colWidths=[10 * mm, 76 * mm, 16 * mm, 24 * mm, 26 * mm, 26 * mm])
    svc_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("ALIGN", (2, 0), (-1, -1), "RIGHT"),
                ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#cbd5e1")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    story.append(Paragraph("<b>1. Services &amp; Labour Charges</b>", small_bold))
    story.append(Spacer(1, 1.5 * mm))
    story.append(svc_table)
    story.append(Spacer(1, 3 * mm))

    # Materials section:
    # - Customer Proforma/Invoice shows billable materials & spare parts (so customer sees full charge details).
    # - Business Sheet shows ALL raw materials (with internal cost, stock status, and billable flag).
    all_materials = list(req.material_lines.select_related("inventory_item", "stock_location").all())
    billable_materials = [m for m in all_materials if m.is_billable_to_customer]

    if norm in {"PROFORMA", "INVOICE"} and billable_materials:
        mat_rows = [["#", "Parts / Materials Billed", "Qty", "UOM", "Customer Charge"]]
        for idx, m in enumerate(billable_materials, start=1):
            mat_rows.append(
                [
                    str(idx),
                    Paragraph(_esc(m.material_name), small),
                    _fmt_qty(m.quantity),
                    _esc(m.unit_of_measure),
                    _fmt_money(m.customer_charge_amount),
                ]
            )
        mat_table = Table(mat_rows, colWidths=[10 * mm, 96 * mm, 20 * mm, 22 * mm, 30 * mm])
        mat_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#334155")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                    ("ALIGN", (2, 0), (-1, -1), "RIGHT"),
                    ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#cbd5e1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        story.append(Paragraph("<b>2. Parts &amp; Materials</b>", small_bold))
        story.append(Spacer(1, 1.5 * mm))
        story.append(mat_table)
        story.append(Spacer(1, 3 * mm))

    # Customer Financial Summary
    mat_bill_total = sum((Decimal(str(m.customer_charge_amount or 0)) for m in billable_materials), MONEY_ZERO)
    balance_due = max(MONEY_ZERO, Decimal(str(req.total_service_charge or 0)) - Decimal(str(req.customer_paid_amount or 0)))
    summary_rows = [
        ["Services Subtotal:", _fmt_money(svc_subtotal)],
        ["Billable Parts / Materials:", _fmt_money(mat_bill_total)],
        ["GST / Tax Total:", _fmt_money(req.tax_total)],
        ["Total Payable:" if norm == "PROFORMA" else "Invoice Total:", _fmt_money(req.total_service_charge)],
    ]
    if norm == "INVOICE":
        summary_rows.append(["Amount Paid:", _fmt_money(req.customer_paid_amount)])
        summary_rows.append(["Balance Due:", _fmt_money(balance_due)])

    sum_table = Table(summary_rows, colWidths=[136 * mm, 42 * mm])
    sum_table.setStyle(
        TableStyle(
            [
                ("ALIGN", (0, 0), (-1, -1), "RIGHT"),
                ("FONTSIZE", (0, 0), (-1, -1), 9),
                ("FONTNAME", (0, 3), (-1, 3), "Helvetica-Bold"),
                ("LINEABOVE", (0, 3), (-1, 3), 0.8, colors.black),
                ("TOPPADDING", (0, 0), (-1, -1), 3),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
            ]
        )
    )
    story.append(sum_table)

    if norm == "BUSINESS_SHEET":
        story.append(Spacer(1, 4 * mm))
        story.append(Paragraph("<b>2. Internal Raw Materials Cost List</b>", small_bold))
        story.append(Spacer(1, 1.5 * mm))
        biz_mat_rows = [["#", "Material / SKU", "Qty", "Unit Cost", "Total Cost", "Stock", "Billable"]]
        for idx, m in enumerate(all_materials, start=1):
            sku = f" ({_esc(m.inventory_item.sku)})" if m.inventory_item_id and m.inventory_item.sku else ""
            biz_mat_rows.append(
                [
                    str(idx),
                    Paragraph(f"{_esc(m.material_name)}{sku}", small),
                    f"{_fmt_qty(m.quantity)} {_esc(m.unit_of_measure)}",
                    _fmt_money(m.unit_cost),
                    _fmt_money(m.total_cost),
                    "Deducted" if m.stock_deducted else "Pending",
                    _fmt_money(m.customer_charge_amount) if m.is_billable_to_customer else "Internal",
                ]
            )
        if len(biz_mat_rows) == 1:
            biz_mat_rows.append(["—", "No raw materials attached.", "—", "—", _fmt_money(0), "—", "—"])
        bm_table = Table(biz_mat_rows, colWidths=[8 * mm, 64 * mm, 22 * mm, 22 * mm, 24 * mm, 18 * mm, 20 * mm])
        bm_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#7c2d12")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTSIZE", (0, 0), (-1, -1), 8),
                    ("ALIGN", (2, 0), (-1, -1), "RIGHT"),
                    ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#cbd5e1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 3.5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
                ]
            )
        )
        story.append(bm_table)
        story.append(Spacer(1, 4 * mm))

        # Estimate vs Actual Variance & Profit Analysis
        story.append(Paragraph("<b>3. Estimate vs Actual Cost &amp; Over/Under-Estimate Variance</b>", small_bold))
        story.append(Spacer(1, 1.5 * mm))
        actual_total_cost = (
            Decimal(str(req.technician_labour_cost or 0))
            + Decimal(str(req.raw_material_cost or 0))
            + Decimal(str(req.other_expense_cost or 0))
        )
        var_rows = [
            ["Cost Component", "Estimated", "Actual", "Variance (Act - Est)"],
            [
                "Workforce / 3rd-Party Labour",
                _fmt_money(req.estimated_labour_cost),
                _fmt_money(req.technician_labour_cost),
                _fmt_money(Decimal(str(req.technician_labour_cost or 0)) - Decimal(str(req.estimated_labour_cost or 0))),
            ],
            [
                "Raw Materials Cost",
                _fmt_money(req.estimated_material_cost),
                _fmt_money(req.raw_material_cost),
                _fmt_money(Decimal(str(req.raw_material_cost or 0)) - Decimal(str(req.estimated_material_cost or 0))),
            ],
            [
                "Other Expense",
                _fmt_money(req.estimated_other_cost),
                _fmt_money(req.other_expense_cost),
                _fmt_money(Decimal(str(req.other_expense_cost or 0)) - Decimal(str(req.estimated_other_cost or 0))),
            ],
            [
                "Total Internal Cost",
                _fmt_money(req.estimated_total_cost),
                _fmt_money(actual_total_cost),
                _fmt_money(req.estimate_variance_amount),
            ],
            [
                "Customer Revenue",
                _fmt_money(req.estimated_customer_charge),
                _fmt_money(req.total_service_charge),
                _fmt_money(Decimal(str(req.total_service_charge or 0)) - Decimal(str(req.estimated_customer_charge or 0))),
            ],
            [
                "Net Service Profit",
                _fmt_money(Decimal(str(req.estimated_customer_charge or 0)) - Decimal(str(req.estimated_total_cost or 0))),
                _fmt_money(req.net_service_profit),
                req.get_estimate_variance_status_display(),
            ],
        ]
        vt = Table(var_rows, colWidths=[66 * mm, 34 * mm, 34 * mm, 44 * mm])
        vt.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#065f46")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("FONTNAME", (0, 4), (-1, 4), "Helvetica-Bold"),
                    ("FONTNAME", (0, 6), (-1, 6), "Helvetica-Bold"),
                    ("FONTSIZE", (0, 0), (-1, -1), 8.2),
                    ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
                    ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#cbd5e1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        story.append(vt)
        if req.estimate_variance_reason:
            story.append(Spacer(1, 2 * mm))
            story.append(Paragraph(f"<b>Admin Variance Note:</b> {_esc(req.estimate_variance_reason)}", small))
        if req.journal_entry_id:
            story.append(
                Paragraph(
                    f"<b>Accounting Ledger:</b> Posted to Journal {_esc(req.journal_entry.entry_no)}",
                    small,
                )
            )

    story.append(Spacer(1, 5 * mm))
    if req.resolution_notes:
        story.append(Paragraph(f"<b>Service / Resolution Notes:</b> {_esc(req.resolution_notes)}", small))
        story.append(Spacer(1, 3 * mm))

    footer_note = (
        "This Service Proforma is an estimate subject to final inspection."
        if norm == "PROFORMA"
        else "Thank you for choosing Subidha Furniture Service Desk."
    )
    story.append(Paragraph(footer_note, small))
    story.append(Spacer(1, 6 * mm))

    auth_sig_flowable = Paragraph("______________________", small)
    if getattr(branding, "authorized_signature_path", ""):
        try:
            auth_sig_flowable = RLImage(branding.authorized_signature_path, width=38 * mm, height=13 * mm)
            auth_sig_flowable.hAlign = "RIGHT"
        except Exception:
            auth_sig_flowable = Paragraph("______________________", small)

    sig_table = Table(
        [
            ["", auth_sig_flowable],
            [
                "Customer Signature: ______________________",
                f"{_esc(branding.authorized_signatory_label or 'Authorised Signatory')} ({_esc(branding.business_name)})",
            ],
        ],
        colWidths=[90 * mm, 88 * mm],
    )
    sig_table.setStyle(
        TableStyle(
            [
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
            ]
        )
    )
    story.append(sig_table)

    page_decorator = make_platypus_page_decorator(
        branding=branding,
        document_no=doc_no,
        doc_badge=f"SERVICE {norm}",
    )
    doc.build(story, onFirstPage=page_decorator, onLaterPages=page_decorator)
    return buf.getvalue(), doc_no
