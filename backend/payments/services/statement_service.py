from datetime import date
from decimal import Decimal

from django.utils import timezone
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

from payments.services.ledger_service import (
    emi_ledger,
    subscription_summary,
)
from subscriptions.services.pdf_branding_service import (
    draw_brand_header_footer,
    get_branding_context,
)


def generate_subscription_statement_pdf(subscription, file_path):
    """
    Generates a customer statement PDF for one subscription.
    """
    branding = get_branding_context()
    c = canvas.Canvas(file_path, pagesize=A4, pageCompression=0)
    width, height = A4
    margin_x = 15 * mm
    generated_str = timezone.now().strftime("%d %b %Y %H:%M")
    doc_no = (
        getattr(subscription, "subscription_code", None)
        or getattr(subscription, "code", None)
        or f"SUB-{subscription.id}"
    )

    def _draw_chrome():
        draw_brand_header_footer(
            canvas=c,
            width=width,
            height=height,
            margin_x=margin_x,
            branding=branding,
            document_no=doc_no,
            generated_at=generated_str,
            doc_badge="ACCOUNT STATEMENT",
        )

    _draw_chrome()
    y = height - 46 * mm

    # =========================
    # HEADER
    # =========================
    c.setFont("Helvetica-Bold", 13)
    c.drawString(margin_x, y, "Subidha EMI (SFEMI) Account Statement")
    y -= 8 * mm

    # =========================
    # CUSTOMER DETAILS
    # =========================
    customer = subscription.customer
    c.setFont("Helvetica-Bold", 10)
    c.drawString(margin_x, y, "Customer Details")
    y -= 5 * mm

    c.setFont("Helvetica", 9)
    c.drawString(margin_x, y, f"Name: {customer.name}")
    y -= 4 * mm
    c.drawString(margin_x, y, f"Phone: {customer.phone}")
    y -= 6 * mm

    # =========================
    # SUBSCRIPTION DETAILS
    # =========================
    c.setFont("Helvetica-Bold", 10)
    c.drawString(margin_x, y, "Subscription Details")
    y -= 5 * mm

    c.setFont("Helvetica", 9)
    c.drawString(margin_x, y, f"Product: {subscription.product.name}")
    y -= 4 * mm
    c.drawString(margin_x, y, f"Plan Type: {subscription.plan_type}")
    y -= 4 * mm
    c.drawString(margin_x, y, f"Tenure: {subscription.tenure_months} months")
    y -= 6 * mm

    # =========================
    # FINANCIAL SUMMARY
    # =========================
    summary = subscription_summary(subscription)

    c.setFont("Helvetica-Bold", 10)
    c.drawString(margin_x, y, "Financial Summary")
    y -= 5 * mm

    c.setFont("Helvetica", 9)
    c.drawString(margin_x, y, f"Total Amount: ₹{summary['total_due']}")
    y -= 4 * mm
    c.drawString(margin_x, y, f"Paid: ₹{summary['paid']}")
    y -= 4 * mm
    c.drawString(margin_x, y, f"Waived: ₹{summary['waived']}")
    y -= 4 * mm
    c.drawString(margin_x, y, f"Balance: ₹{summary['balance']}")
    y -= 8 * mm

    # =========================
    # EMI LEDGER TABLE
    # =========================
    c.setFont("Helvetica-Bold", 10)
    c.drawString(margin_x, y, "EMI Ledger")
    y -= 6 * mm

    c.setFont("Helvetica-Bold", 8)
    c.drawString(margin_x, y, "Month")
    c.drawString(35 * mm, y, "Due Date")
    c.drawString(60 * mm, y, "Amount")
    c.drawString(80 * mm, y, "Paid")
    c.drawString(100 * mm, y, "Balance")
    c.drawString(125 * mm, y, "Status")
    y -= 4 * mm

    c.setFont("Helvetica", 8)
    for row in emi_ledger(subscription):
        c.drawString(margin_x, y, str(row["month"]))
        c.drawString(35 * mm, y, str(row["due_date"]))
        c.drawString(60 * mm, y, f"₹{row['amount']}")
        c.drawString(80 * mm, y, f"₹{row['paid']}")
        c.drawString(100 * mm, y, f"₹{row['balance']}")
        c.drawString(125 * mm, y, row["status"])
        y -= 4 * mm

        if y < 48 * mm:
            c.showPage()
            _draw_chrome()
            y = height - 46 * mm

    c.save()