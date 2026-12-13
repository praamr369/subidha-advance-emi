from __future__ import annotations

import calendar
from decimal import Decimal
from io import BytesIO

from django.utils import timezone

from subscriptions.services.pdf_branding_service import (
    draw_brand_header_footer,
    draw_brand_watermark,
    draw_modern_kv_card,
    draw_modern_signature_block,
    draw_modern_table,
    draw_modern_title_strip,
    get_branding_context,
)


def _fmt_money(value) -> str:
    if value is None:
        return "Not configured"
    return f"INR {Decimal(str(value)):,.2f}"


def _resolve_employee_signature(employee):
    sig = getattr(employee, "signature", None)
    sig_ts = getattr(employee, "signature_updated_at", None)
    if sig:
        return sig, sig_ts
    try:
        from crm.models import PartyLink, PartyLinkRole

        link = (
            PartyLink.objects.select_related("party")
            .filter(
                role_type=PartyLinkRole.STAFF,
                source_app_label=employee._meta.app_label,
                source_model="EmployeeProfile",
                source_pk=employee.pk,
            )
            .first()
        )
        party = getattr(link, "party", None)
        if party is not None and getattr(party, "signature", None):
            return party.signature, getattr(party, "signature_updated_at", None)
    except Exception:
        pass
    return None, None


def _mask_acct(value: str | None) -> str:
    raw = (value or "").strip()
    if len(raw) <= 4:
        return raw or "—"
    return f"{'*' * max(0, len(raw) - 4)}{raw[-4:]}"


def render_staff_profile_pdf(*, employee) -> bytes:
    """Render a modern printable staff profile sheet with photo, branding & dual signatures."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)
    branding = get_branding_context()
    doc_no = employee.employee_code or f"STAFF-{employee.id}"
    generated_at = timezone.localdate().strftime("%d %b %Y")

    c.setTitle(f"Staff Profile - {doc_no}")
    draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=doc_no,
        generated_at=generated_at,
        doc_badge="STAFF PROFILE",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="STAFF MEMBER PROFILE DOSSIER",
        subtitle=f"Employee Code: {doc_no} · Joined: {employee.joining_date or '—'} · Generated: {generated_at}",
        status_badge=str(employee.employment_status or ("ACTIVE" if employee.is_active else "INACTIVE")),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Personal & Role Information",
        rows=[
            ("Full Name", employee.name or "—"),
            ("Employee Code", doc_no),
            ("Phone Number", employee.phone or "—"),
            ("Designation", employee.designation or "—"),
            ("Department", employee.department or "—"),
            ("Employment Type", str(employee.employment_type or "—")),
            ("Branch", employee.branch.name if employee.branch_id else "Global / Unassigned"),
            ("Work Location", employee.work_location or "—"),
            ("Reporting Manager", employee.reporting_manager or "—"),
            ("Address", (employee.address or "On file").replace("\n", ", ")[:85]),
        ],
        cols=2,
        photo_source=getattr(employee, "profile_photo", None),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Compensation, Payment & KYC Summary",
        rows=[
            ("Base Monthly Salary", _fmt_money(employee.base_salary)),
            ("Daily Wage Rate", _fmt_money(employee.daily_wage_rate)),
            ("Hourly Wage Rate", _fmt_money(employee.hourly_wage_rate)),
            ("Overtime Rate / Hr", _fmt_money(employee.overtime_rate_per_hour)),
            ("Payment Mode", str(employee.payment_mode or "CASH")),
            ("Bank Account / UPI", _mask_acct(employee.bank_account_number) if employee.bank_account_number else (employee.upi_id or "—")),
            ("KYC Document", f"{employee.kyc_id_type or '—'} · {employee.kyc_id_number or '—'}"),
            ("KYC Status", "Verified" if employee.kyc_verified else "Pending Verification"),
        ],
        cols=2,
    )

    if employee.notes:
        y = draw_modern_kv_card(
            c,
            x=mx,
            y=y,
            width=usable_w,
            title="HR Operational Notes",
            rows=[("Notes", employee.notes[:180])],
            cols=1,
        )

    sig_src, sig_ts = _resolve_employee_signature(employee)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Staff Member Signature",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else employee.name,
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="HR / Authorised Signatory",
    )

    c.showPage()
    c.save()
    pdf = buf.getvalue()
    buf.close()
    return pdf


def render_salary_agreement_pdf(*, employee) -> bytes:
    """Render a modern printable salary agreement / compensation structure PDF."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)
    branding = get_branding_context()
    doc_no = f"SAG-{employee.employee_code or employee.id}"
    generated_at = timezone.localdate().strftime("%d %b %Y")

    c.setTitle(f"Salary Agreement - {employee.employee_code}")
    draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=doc_no,
        generated_at=generated_at,
        doc_badge="SALARY AGREEMENT",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="STAFF EMPLOYMENT & SALARY AGREEMENT",
        subtitle=f"Agreement Ref: {doc_no} · Effective: {employee.salary_effective_from or employee.joining_date or '—'} · Generated: {generated_at}",
        status_badge=str(employee.employment_status or "ACTIVE"),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Employee Particulars",
        rows=[
            ("Employee Name", employee.name or "—"),
            ("Employee Code", employee.employee_code or f"STAFF-{employee.id}"),
            ("Phone", employee.phone or "—"),
            ("Designation / Dept", f"{employee.designation or '—'} / {employee.department or '—'}"),
            ("Employment Type", str(employee.employment_type or "PERMANENT_MONTHLY")),
            ("Branch", employee.branch.name if employee.branch_id else "Global / Head Office"),
            ("Joining Date", str(employee.joining_date or "—")),
            ("Cost Center", employee.cost_center_code or "DEFAULT"),
        ],
        cols=2,
        photo_source=getattr(employee, "profile_photo", None),
    )

    comp_rows = [
        ["Base Monthly Salary", _fmt_money(employee.base_salary), "Fixed monthly compensation"],
        ["Daily Wage Rate", _fmt_money(employee.daily_wage_rate), "Per-day attendance wage (if applicable)"],
        ["Hourly Wage Rate", _fmt_money(employee.hourly_wage_rate), f"Standard day: {employee.standard_daily_hours or 8} hrs"],
        ["Piece Rate", f"{_fmt_money(employee.piece_rate_amount)} / {employee.piece_rate_unit_label or 'unit'}", "Production / workshop output rate"],
        ["Overtime Rate / Hr", _fmt_money(employee.overtime_rate_per_hour), "Approved extra working hours"],
    ]
    y = draw_modern_table(
        c,
        x=mx,
        y=y,
        width=usable_w,
        headers=["Compensation Component", "Agreed Rate", "Policy Notes"],
        rows=comp_rows,
        col_widths=[56 * mm, 48 * mm, 76 * mm],
        alignments=["LEFT", "RIGHT", "LEFT"],
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Payroll Disbursement, Statutory & Schedule Terms",
        rows=[
            ("Pay Day", f"Day {employee.salary_pay_day or 5} of following month"),
            ("Payment Mode", str(employee.payment_mode or "CASH")),
            ("Salary Ledger", employee.payroll_expense_account.name if employee.payroll_expense_account_id else "Default Payroll Expense"),
            ("PF / ESI / PT", f"PF: {'Yes' if employee.pf_eligible else 'No'} · ESI: {'Yes' if employee.esi_eligible else 'No'} · PT: {'Yes' if employee.pt_eligible else 'No'}"),
            ("Shift & Weekly Off", f"{employee.shift_name or 'Regular Shift'} · Off: {employee.weekly_off or 'As scheduled'}"),
            ("Audit Clause", "Salary payouts and deductions (advances, PF/ESI, leave) follow approved monthly salary sheets."),
        ],
        cols=2,
    )

    sig_src, sig_ts = _resolve_employee_signature(employee)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Employee Acceptance Signature",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else employee.name,
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Employer / Authorised Signatory",
    )

    c.showPage()
    c.save()
    pdf = buf.getvalue()
    buf.close()
    return pdf


def render_salary_sheet_payslip_pdf(*, salary_sheet) -> bytes:
    """Render a modern Monthly Salary Slip (Payslip) PDF for a SalarySheet."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    employee = salary_sheet.employee
    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)
    branding = get_branding_context()

    month_name = calendar.month_name[int(salary_sheet.month or 1)] if 1 <= int(salary_sheet.month or 0) <= 12 else str(salary_sheet.month)
    doc_no = f"PAY-{salary_sheet.year}{int(salary_sheet.month):02d}-{salary_sheet.id}"
    generated_at = timezone.localdate().strftime("%d %b %Y")

    def _new_page() -> float:
        c.showPage()
        draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
        draw_brand_header_footer(
            canvas=c,
            width=width,
            height=height,
            margin_x=mx,
            branding=branding,
            document_no=doc_no,
            generated_at=generated_at,
            doc_badge="SALARY SLIP",
        )
        return height - (42 * mm)

    c.setTitle(f"Salary Payslip - {employee.name} ({month_name} {salary_sheet.year})")
    draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=doc_no,
        generated_at=generated_at,
        doc_badge="SALARY SLIP",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title=f"MONTHLY SALARY SLIP — {month_name.upper()} {salary_sheet.year}",
        subtitle=f"Payslip Ref: {doc_no} · Period Code: {getattr(salary_sheet.payroll_period, 'code', None) or f'{salary_sheet.year}-{salary_sheet.month:02d}'} · Generated: {generated_at}",
        status_badge=str(salary_sheet.status),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Employee & Payment Profile",
        rows=[
            ("Employee Name", employee.name or "—"),
            ("Employee Code", employee.employee_code or f"STAFF-{employee.id}"),
            ("Phone", employee.phone or "—"),
            ("Designation / Dept", f"{employee.designation or '—'} / {employee.department or '—'}"),
            ("Branch", employee.branch.name if employee.branch_id else "Head Office"),
            ("Payment Mode / Bank", f"{employee.payment_mode or 'CASH'} · {_mask_acct(employee.bank_account_number)}"),
        ],
        cols=2,
        photo_source=getattr(employee, "profile_photo", None),
    )

    line_rows = []
    for idx, line in enumerate(salary_sheet.lines.all(), 1):
        qty_rate = (
            f"{line.quantity} x {line.rate:,.2f}"
            if (line.quantity is not None and line.rate is not None)
            else "Fixed / Direct"
        )
        line_rows.append(
            [
                str(idx),
                line.component_name,
                str(line.component_type),
                qty_rate,
                f"INR {line.amount:,.2f}",
            ]
        )
    if not line_rows:
        line_rows = [["1", "Consolidated Monthly Compensation", "EARNING", "Standard", f"INR {salary_sheet.gross_amount:,.2f}"]]

    y = draw_modern_table(
        c,
        x=mx,
        y=y,
        width=usable_w,
        headers=["#", "Component / Particular", "Type", "Qty / Rate", "Amount"],
        rows=line_rows,
        col_widths=[10 * mm, 74 * mm, 28 * mm, 34 * mm, 34 * mm],
        alignments=["LEFT", "LEFT", "LEFT", "RIGHT", "RIGHT"],
        page_break_fn=_new_page,
    )

    paid_total = sum((Decimal(str(p.amount or 0)) for p in salary_sheet.salary_payments.all()), Decimal("0.00"))
    outstanding = max(Decimal("0.00"), Decimal(str(salary_sheet.net_amount or 0)) - paid_total)
    if y < 70 * mm:
        y = _new_page()
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Net Salary & Disbursement Summary",
        rows=[
            ("Gross Earnings", f"INR {salary_sheet.gross_amount:,.2f}"),
            ("Total Deductions", f"INR {salary_sheet.deductions_amount:,.2f}"),
            ("Net Payable Salary", f"INR {salary_sheet.net_amount:,.2f}"),
            ("Total Paid to Date", f"INR {paid_total:,.2f}"),
            ("Balance Outstanding", f"INR {outstanding:,.2f}"),
            ("Journal Entry Ref", getattr(salary_sheet.posted_journal_entry, "entry_no", None) or "Pending Post"),
        ],
        cols=3,
    )

    sig_src, sig_ts = _resolve_employee_signature(employee)
    if y < 48 * mm:
        y = _new_page()
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Employee Receipt Signature",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else employee.name,
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="HR / Finance Authorised Signatory",
    )

    c.showPage()
    c.save()
    pdf = buf.getvalue()
    buf.close()
    return pdf


def render_salary_payment_receipt_pdf(*, salary_payment) -> bytes:
    """Render a modern Salary Payment Disbursement Receipt PDF for a SalaryPayment."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    sheet = salary_payment.salary_sheet
    employee = sheet.employee
    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)
    branding = get_branding_context()

    month_name = calendar.month_name[int(sheet.month or 1)] if 1 <= int(sheet.month or 0) <= 12 else str(sheet.month)
    doc_no = salary_payment.reference_no or f"SPR-{salary_payment.id}"
    generated_at = timezone.localdate().strftime("%d %b %Y")

    c.setTitle(f"Salary Payment Receipt - {doc_no}")
    draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=doc_no,
        generated_at=generated_at,
        doc_badge="SALARY RECEIPT",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="STAFF SALARY PAYMENT RECEIPT",
        subtitle=f"Voucher Ref: {doc_no} · Salary Month: {month_name} {sheet.year} · Payment Date: {salary_payment.payment_date}",
        status_badge="DISBURSED",
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Payee (Staff) & Period Details",
        rows=[
            ("Employee Name", employee.name or "—"),
            ("Employee Code", employee.employee_code or f"STAFF-{employee.id}"),
            ("Phone", employee.phone or "—"),
            ("Designation / Dept", f"{employee.designation or '—'} / {employee.department or '—'}"),
            ("Salary Period", f"{month_name} {sheet.year}"),
            ("Branch", salary_payment.branch.name if salary_payment.branch_id else "Head Office"),
        ],
        cols=2,
        photo_source=getattr(employee, "profile_photo", None),
    )

    paid_total = sum((Decimal(str(p.amount or 0)) for p in sheet.salary_payments.all()), Decimal("0.00"))
    balance_due = max(Decimal("0.00"), Decimal(str(sheet.net_amount or 0)) - paid_total)
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Disbursement & Accounting Voucher Particulars",
        rows=[
            ("Paid Amount (This Txn)", f"INR {salary_payment.amount:,.2f}"),
            ("Payment Date", str(salary_payment.payment_date)),
            ("Paid From Account", salary_payment.finance_account.name if salary_payment.finance_account_id else "—"),
            ("UTR / Cheque Ref", salary_payment.reference_no or f"Cash Voucher #{salary_payment.id}"),
            ("Salary Sheet Net", f"INR {sheet.net_amount:,.2f}"),
            ("Balance Pending", f"INR {balance_due:,.2f}"),
            ("Journal Entry No", getattr(salary_payment.posted_journal_entry, "entry_no", None) or "—"),
        ],
        cols=2,
    )

    sig_src, sig_ts = _resolve_employee_signature(employee)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Received By (Staff Signature)",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else employee.name,
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Paid By / Authorised Signatory",
    )

    c.showPage()
    c.save()
    pdf = buf.getvalue()
    buf.close()
    return pdf
