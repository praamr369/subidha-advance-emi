from io import BytesIO
from xml.sax.saxutils import escape as xml_escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import HRFlowable, Image as RLImage, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def _build_doc(buffer, title):
    return SimpleDocTemplate(
        buffer,
        pagesize=A4,
        rightMargin=15 * mm,
        leftMargin=15 * mm,
        topMargin=42 * mm,
        bottomMargin=18 * mm,
        title=title,
    )


def _title_strip(doc_type: str, ref_no: str, date_str: str, status_label: str = "VERIFIED"):
    styles = getSampleStyleSheet()
    title_p = Paragraph(
        f"<font color='#fefce8'><b>{xml_escape(str(doc_type or 'DOCUMENT'))}</b></font>",
        ParagraphStyle("doc_strip_l", parent=styles["Normal"], fontSize=11.5, leading=14),
    )
    meta_p = Paragraph(
        f"<font color='#fde68a'><b>{xml_escape(str(status_label))}</b></font><br/>"
        f"<font color='#fefce8' size='8'>Ref: {xml_escape(str(ref_no or 'N/A'))} · Date: {xml_escape(str(date_str or '—'))}</font>",
        ParagraphStyle("doc_strip_r", parent=styles["Normal"], fontSize=8.5, leading=11, alignment=2),
    )
    strip = Table([[title_p, meta_p]], colWidths=[106 * mm, 74 * mm])
    strip.setStyle(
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
    return strip


def _signature_table(branding, left_label: str = "Customer / Party Signature"):
    styles = getSampleStyleSheet()
    small = ParagraphStyle("sig_lbl", parent=styles["Normal"], fontSize=8.5, textColor=colors.HexColor("#543310"))
    small_r = ParagraphStyle("sig_lbl_r", parent=small, alignment=2)
    auth_img = Paragraph("______________________", small_r)
    if getattr(branding, "authorized_signature_path", ""):
        try:
            auth_img = RLImage(branding.authorized_signature_path, width=38 * mm, height=13 * mm)
            auth_img.hAlign = "RIGHT"
        except Exception:
            auth_img = Paragraph("______________________", small_r)

    right_lbl = f"{xml_escape(branding.authorized_signatory_label or 'Authorised Signatory')} ({xml_escape(branding.business_name)})"
    tbl = Table(
        [
            ["", auth_img],
            [Paragraph(f"<b>{xml_escape(left_label)}</b>", small), Paragraph(f"<b>{right_lbl}</b>", small_r)],
        ],
        colWidths=[90 * mm, 90 * mm],
    )
    tbl.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fefce8")),
                ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#d6c5ae")),
                ("TOPPADDING", (0, 0), (-1, -1), 6),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    return tbl


def generate_invoice_pdf(invoice_data: dict) -> bytes:
    """Generates a modern branded Tax Invoice PDF using Business Setup branding, logo, watermark & signature."""
    from subscriptions.services.pdf_branding_service import get_branding_context, make_platypus_page_decorator

    branding = get_branding_context()
    buffer = BytesIO()
    ref_no = str(invoice_data.get("ref_no", "") or "INV-DRAFT")
    date_str = str(invoice_data.get("date", "") or "")
    doc = _build_doc(buffer, f"Invoice_{ref_no}")
    styles = getSampleStyleSheet()
    story = []

    story.append(_title_strip("TAX / COMMERCIAL INVOICE", ref_no, date_str, "ISSUED"))
    story.append(Spacer(1, 3.5 * mm))

    cust_name = xml_escape(str(invoice_data.get("customer_name", "Walk-in Customer")))
    cust_addr = xml_escape(str(invoice_data.get("customer_address", "") or "—"))
    bill_to = Table(
        [
            [Paragraph("<b>BILLED TO (CUSTOMER)</b>", ParagraphStyle("bt_h", parent=styles["Normal"], fontSize=8, textColor=colors.HexColor("#78350f")))],
            [Paragraph(f"<b>{cust_name}</b><br/>{cust_addr}", ParagraphStyle("bt_v", parent=styles["Normal"], fontSize=9.5, leading=13))],
        ],
        colWidths=[180 * mm],
    )
    bill_to.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fefce8")),
                ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#d6c5ae")),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("LEFTPADDING", (0, 0), (-1, -1), 8),
                ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ]
        )
    )
    story.append(bill_to)
    story.append(Spacer(1, 3.5 * mm))

    desc_style = ParagraphStyle("item_desc", parent=styles["Normal"], fontSize=8.5, leading=11)
    table_data = [["#", "Item & Specifications", "Qty", "Rate", "Amount"]]
    for idx, item in enumerate(invoice_data.get("items", []), 1):
        base_desc = str(item.get("description", ""))
        extra_lines = []
        meta_parts = []
        if item.get("product_code"):
            meta_parts.append(f"Code: {item.get('product_code')}")
        if item.get("sku"):
            meta_parts.append(f"SKU: {item.get('sku')}")
        if item.get("hsn_sac_code"):
            meta_parts.append(f"HSN: {item.get('hsn_sac_code')}")
        if meta_parts:
            extra_lines.append(" | ".join(meta_parts))
        specs = item.get("base_specs") or {}
        if isinstance(specs, dict) and specs:
            spec_str = ", ".join(f"{k}: {v}" for k, v in list(specs.items())[:4])
            extra_lines.append(f"Specs: {spec_str}")
        accs = item.get("accessories") or []
        if accs:
            acc_str = ", ".join(f"{a.get('name', '')} x{a.get('qty', 1)}" for a in accs)
            extra_lines.append(f"Accessories: {acc_str}")
        desc_html = xml_escape(base_desc)
        if extra_lines:
            desc_html += "<br/><font size='7' color='#57534e'>" + "<br/>".join(xml_escape(ln) for ln in extra_lines) + "</font>"
        table_data.append(
            [
                str(idx),
                Paragraph(desc_html, desc_style),
                str(item.get("qty", 1)),
                f"INR {item.get('rate', 0):.2f}",
                f"INR {item.get('amount', 0):.2f}",
            ]
        )

    table_data.append(["", "", "", "Subtotal", f"INR {invoice_data.get('total', 0):.2f}"])
    table_data.append(["", "", "", "GST / Tax", f"INR {invoice_data.get('tax', 0):.2f}"])
    table_data.append(["", "", "", "Grand Total", f"INR {invoice_data.get('grand_total', 0):.2f}"])

    items_table = Table(table_data, colWidths=[12 * mm, 92 * mm, 16 * mm, 30 * mm, 30 * mm])
    items_table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#543310")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.HexColor("#fefce8")),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("ALIGN", (2, 0), (-1, -1), "RIGHT"),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("GRID", (0, 0), (-1, -4), 0.4, colors.HexColor("#d6c5ae")),
                ("FONTNAME", (3, -1), (-1, -1), "Helvetica-Bold"),
                ("BACKGROUND", (3, -1), (-1, -1), colors.HexColor("#fef3c7")),
                ("LINEABOVE", (3, -3), (-1, -3), 0.7, colors.HexColor("#b4832b")),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    story.append(items_table)
    story.append(Spacer(1, 6 * mm))
    story.append(_signature_table(branding, branding.customer_signature_label or "Customer / Receiver"))

    decorator = make_platypus_page_decorator(branding=branding, document_no=ref_no, generated_at=date_str, doc_badge="TAX INVOICE")
    doc.build(story, onFirstPage=decorator, onLaterPages=decorator)
    return buffer.getvalue()


def generate_receipt_pdf(receipt_data: dict) -> bytes:
    """Generates a modern branded Payment Receipt PDF."""
    from subscriptions.services.pdf_branding_service import get_branding_context, make_platypus_page_decorator

    branding = get_branding_context()
    buffer = BytesIO()
    ref_no = str(receipt_data.get("ref_no", "") or "RCT-DRAFT")
    date_str = str(receipt_data.get("date", "") or "")
    doc = _build_doc(buffer, f"Receipt_{ref_no}")
    styles = getSampleStyleSheet()
    story = []

    story.append(_title_strip("PAYMENT RECEIPT", ref_no, date_str, "CONFIRMED"))
    story.append(Spacer(1, 4 * mm))

    val_style = ParagraphStyle("rv", parent=styles["Normal"], fontSize=9.5, leading=13)
    data = [
        ["Receipt No", Paragraph(xml_escape(ref_no), val_style)],
        ["Receipt Date", Paragraph(xml_escape(date_str), val_style)],
        ["Received From", Paragraph(f"<b>{xml_escape(str(receipt_data.get('customer_name', '')))}</b>", val_style)],
        ["Payment Mode", Paragraph(xml_escape(str(receipt_data.get("payment_mode", "Cash"))), val_style)],
        ["Amount Received", Paragraph(f"<b>INR {receipt_data.get('amount', 0):.2f}</b>", val_style)],
        ["Towards / Purpose", Paragraph(xml_escape(str(receipt_data.get("for_description", "Contract Payment"))), val_style)],
    ]
    tbl = Table(data, colWidths=[50 * mm, 130 * mm])
    tbl.setStyle(
        TableStyle(
            [
                ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
                ("TEXTCOLOR", (0, 0), (0, -1), colors.HexColor("#78350f")),
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fefce8")),
                ("BACKGROUND", (0, 4), (-1, 4), colors.HexColor("#fef3c7")),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#d6c5ae")),
                ("PADDING", (0, 0), (-1, -1), 7),
            ]
        )
    )
    story.append(tbl)
    story.append(Spacer(1, 8 * mm))
    story.append(_signature_table(branding, branding.customer_signature_label or "Payer Signature"))

    decorator = make_platypus_page_decorator(branding=branding, document_no=ref_no, generated_at=date_str, doc_badge="RECEIPT")
    doc.build(story, onFirstPage=decorator, onLaterPages=decorator)
    return buffer.getvalue()


def generate_contract_pdf(contract_data: dict) -> bytes:
    """Generates a modern branded generic Agreement / Contract PDF."""
    from subscriptions.services.pdf_branding_service import get_branding_context, make_platypus_page_decorator

    branding = get_branding_context()
    buffer = BytesIO()
    ref_no = str(contract_data.get("ref_no", "") or "CON-DRAFT")
    date_str = str(contract_data.get("date", "") or "")
    doc = _build_doc(buffer, f"Contract_{ref_no}")
    styles = getSampleStyleSheet()
    story = []

    story.append(_title_strip("SUBSCRIPTION / SERVICE AGREEMENT", ref_no, date_str, "AGREEMENT"))
    story.append(Spacer(1, 4 * mm))

    body_style = ParagraphStyle("cb", parent=styles["Normal"], fontSize=9.5, leading=13)
    party_a = contract_data.get("party_a") or branding.business_name
    party_b = contract_data.get("party_b") or "Customer"
    eff = contract_data.get("effective_date") or date_str
    meta_tbl = Table(
        [
            [
                Paragraph(f"<b>First Party:</b><br/>{xml_escape(str(party_a))}", body_style),
                Paragraph(f"<b>Second Party:</b><br/>{xml_escape(str(party_b))}", body_style),
                Paragraph(f"<b>Effective Date:</b><br/>{xml_escape(str(eff))}", body_style),
            ]
        ],
        colWidths=[65 * mm, 65 * mm, 50 * mm],
    )
    meta_tbl.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fefce8")),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#d6c5ae")),
                ("PADDING", (0, 0), (-1, -1), 7),
            ]
        )
    )
    story.append(meta_tbl)
    story.append(Spacer(1, 4 * mm))

    story.append(Paragraph("<b>TERMS &amp; CONDITIONS</b>", ParagraphStyle("ch", parent=styles["Normal"], fontSize=10, textColor=colors.HexColor("#543310"))))
    story.append(Spacer(1, 2 * mm))
    for i, clause in enumerate(contract_data.get("clauses", []), 1):
        story.append(Paragraph(f"{i}. {xml_escape(str(clause))}", body_style))
        story.append(Spacer(1, 2 * mm))

    story.append(Spacer(1, 8 * mm))
    story.append(_signature_table(branding, branding.customer_signature_label or "Second Party Signature"))

    decorator = make_platypus_page_decorator(branding=branding, document_no=ref_no, generated_at=date_str, doc_badge="CONTRACT")
    doc.build(story, onFirstPage=decorator, onLaterPages=decorator)
    return buffer.getvalue()


def generate_kyc_pdf(kyc_data: dict) -> bytes:
    """Generates a modern branded KYC Verification Dossier PDF."""
    from subscriptions.services.pdf_branding_service import get_branding_context, make_platypus_page_decorator

    branding = get_branding_context()
    buffer = BytesIO()
    ref_no = str(kyc_data.get("ref_no", "") or "KYC-DRAFT")
    date_str = str(kyc_data.get("date", "") or "")
    doc = _build_doc(buffer, f"KYC_{ref_no}")
    styles = getSampleStyleSheet()
    story = []

    story.append(_title_strip("KYC VERIFICATION SUMMARY", ref_no, date_str, "VERIFIED"))
    story.append(Spacer(1, 4 * mm))

    val_style = ParagraphStyle("kv", parent=styles["Normal"], fontSize=9.5, leading=13)
    data = [
        ["Customer Full Name", Paragraph(f"<b>{xml_escape(str(kyc_data.get('full_name', '')))}</b>", val_style)],
        ["Date of Birth", Paragraph(xml_escape(str(kyc_data.get("dob", ""))), val_style)],
        ["Gender", Paragraph(xml_escape(str(kyc_data.get("gender", ""))), val_style)],
        ["Registered Address", Paragraph(xml_escape(str(kyc_data.get("address", ""))), val_style)],
        ["Aadhaar (Masked)", Paragraph(f"XXXX-XXXX-{xml_escape(str(kyc_data.get('aadhaar_last4', 'XXXX')))}", val_style)],
        ["PAN (Masked)", Paragraph(xml_escape(str(kyc_data.get("pan_masked", ""))), val_style)],
    ]
    tbl = Table(data, colWidths=[55 * mm, 125 * mm])
    tbl.setStyle(
        TableStyle(
            [
                ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
                ("TEXTCOLOR", (0, 0), (0, -1), colors.HexColor("#78350f")),
                ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fefce8")),
                ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#d6c5ae")),
                ("PADDING", (0, 0), (-1, -1), 7),
            ]
        )
    )
    story.append(tbl)
    story.append(Spacer(1, 4 * mm))
    story.append(HRFlowable(width="100%", thickness=0.6, color=colors.HexColor("#d6c5ae")))
    story.append(Spacer(1, 4 * mm))
    story.append(Paragraph("I hereby declare that the KYC information submitted above is true and authentic.", ParagraphStyle("kd", parent=styles["Normal"], fontSize=8.5, textColor=colors.HexColor("#57534e"))))
    story.append(Spacer(1, 6 * mm))
    story.append(_signature_table(branding, branding.customer_signature_label or "Customer Declaration Sign"))

    decorator = make_platypus_page_decorator(branding=branding, document_no=ref_no, generated_at=date_str, doc_badge="KYC RECORD")
    doc.build(story, onFirstPage=decorator, onLaterPages=decorator)
    return buffer.getvalue()
