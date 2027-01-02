from __future__ import annotations

from io import BytesIO

from django.utils import timezone

from contracts.services.contract_pdf_service import (
    draw_contract_signatures_and_annexure,
    resolve_contract_identity_attachments,
)
from subscriptions.services.pdf_branding_service import (
    PdfBrandingContext,
    draw_brand_header_footer,
    draw_brand_watermark,
    draw_modern_kv_card,
    draw_modern_signature_block,
    draw_modern_table,
    draw_modern_title_strip,
    get_branding_context,
)


def _mask_phone(phone: str | None) -> str:
    value = (phone or "").strip()
    if len(value) <= 4:
        return value
    return f"{'*' * max(0, len(value) - 4)}{value[-4:]}"


def _draw_common_header(
    *,
    canvas,
    width,
    height,
    margin_x,
    document_no: str,
    title: str,
    doc_badge: str = "OFFICIAL RECORD",
    branding: PdfBrandingContext | None = None,
):
    resolved_branding = branding or get_branding_context()
    generated_at = timezone.now()
    generated_label = generated_at.strftime("%d %b %Y %H:%M")
    draw_brand_watermark(canvas=canvas, width=width, height=height, branding=resolved_branding)
    draw_brand_header_footer(
        canvas=canvas,
        width=width,
        height=height,
        margin_x=margin_x,
        branding=resolved_branding,
        document_no=document_no,
        generated_at=generated_label,
        doc_badge=doc_badge,
    )
    canvas.setTitle(f"{title} {document_no}")
    return generated_label, resolved_branding


def _resolve_customer_party_signature(customer):
    """Find customer's signature field/timestamp from Customer or linked PartyMaster."""
    if customer is None:
        return None, None
    sig = getattr(customer, "signature", None)
    sig_ts = getattr(customer, "signature_updated_at", None)
    if sig:
        return sig, sig_ts
    try:
        from crm.models import PartyLink, PartyLinkRole

        link = (
            PartyLink.objects.select_related("party")
            .filter(
                role_type=PartyLinkRole.CUSTOMER,
                source_app_label=customer._meta.app_label,
                source_model="Customer",
                source_pk=customer.pk,
            )
            .first()
        )
        party = getattr(link, "party", None)
        if party is not None and getattr(party, "signature", None):
            return party.signature, getattr(party, "signature_updated_at", None)
    except Exception:
        pass
    return None, None


def _render_contract_pdf(*, subscription, profile, contract_kind: str) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    from products_core.models import ProductRelationship

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    contract_no = (
        getattr(subscription, "contract_reference", None)
        or getattr(subscription, "subscription_number", None)
        or f"SUB-{subscription.id}"
    )
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=contract_no,
        title=f"{contract_kind} Contract",
        doc_badge=f"{contract_kind.upper()} CONTRACT",
    )

    def _new_page() -> float:
        c.showPage()
        _draw_common_header(
            canvas=c,
            width=width,
            height=height,
            margin_x=mx,
            document_no=contract_no,
            title=f"{contract_kind} Contract",
            doc_badge=f"{contract_kind.upper()} CONTRACT",
            branding=branding,
        )
        return height - (42 * mm)

    customer = getattr(subscription, "customer", None)
    product = getattr(subscription, "product", None)
    monthly_label = "Rent" if contract_kind.upper() == "RENT" else "Lease"
    attachments = resolve_contract_identity_attachments(subscription)

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title=f"{contract_kind.upper()} AGREEMENT",
        subtitle=f"Contract Number: {contract_no} · Issue Date: {timezone.localdate()} · {generated_label}",
        status_badge=str(subscription.status),
    )

    cust_rows = [
        ("Customer Name", getattr(customer, "name", "Customer") or "Customer"),
        ("Phone (Masked)", _mask_phone(getattr(customer, "phone", "")) or "—"),
        ("Customer Code", getattr(customer, "customer_code", None) or f"CUST-{getattr(customer, 'pk', '')}"),
        ("KYC Status", str(getattr(customer, "kyc_status", "PENDING") or "PENDING")),
        ("Customer Address", getattr(customer, "address", "") or "N/A"),
    ]
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Customer & Identity Details",
        rows=cust_rows,
        cols=2,
        photo_source=attachments.get("photo_field"),
    )

    from contracts.services.rent_lease_contract_service import (
        build_rent_lease_contract_terms_bundle,
    )

    bundle = build_rent_lease_contract_terms_bundle(subscription) or {}
    dates = bundle.get("dates") or {}
    policy = bundle.get("policy") or {}
    bundle_items = bundle.get("items") or []
    clauses = bundle.get("clauses") or []
    overstay_txs = bundle.get("recorded_overstay_deductions") or []
    deposit_settlement = bundle.get("deposit_settlement") or {}
    deposit_deductions = list(deposit_settlement.get("deductions") or [])
    overstay_summary = bundle.get("overstay_summary") or {}
    date_history = bundle.get("date_amendment_history") or []
    days_basis = int(dates.get("overstay_days_basis") or policy.get("overstay_days_basis") or 30)

    if bundle_items:
        item_rows = [
            [
                str(idx),
                f"{itm['product_name']} ({itm.get('product_code') or '—'})",
                str(itm["quantity"]),
                f"INR {itm['total_base_price']}",
                f"{itm['monthly_yield_percent']}% / mo",
                f"{itm['effective_daily_yield_percent']}%/d (INR {itm['daily_rate_line']}/d)",
            ]
            for idx, itm in enumerate(bundle_items, 1)
        ]
        y = draw_modern_table(
            c,
            x=mx,
            y=y,
            width=usable_w,
            headers=["#", "Furniture Asset", "Qty", "Base Value", f"Mo. {monthly_label}", "Overstay Daily Rate"],
            rows=item_rows,
            col_widths=[8 * mm, 60 * mm, 11 * mm, 27 * mm, 26 * mm, 48 * mm],
            alignments=["LEFT", "LEFT", "RIGHT", "RIGHT", "RIGHT", "RIGHT"],
            page_break_fn=_new_page,
        )
    elif product is not None:
        prod_rows = [
            ("Product Name", getattr(product, "name", "Product")),
            ("Product Code", getattr(product, "product_code", None) or str(getattr(product, "id", "—"))),
            ("SKU / Brand", f"{getattr(product, 'sku', '') or '—'} / {getattr(product, 'brand', '') or '—'}"),
            ("HSN / SAC", getattr(product, "hsn_sac_code", None) or "—"),
        ]
        specs = getattr(product, "base_specs", None) or {}
        if specs:
            prod_rows.append(("Specifications", ", ".join(f"{k}: {v}" for k, v in list(specs.items())[:5])))
        y = draw_modern_kv_card(
            c,
            x=mx,
            y=y,
            width=usable_w,
            title="Leased / Rented Asset Specifications",
            rows=prod_rows,
            cols=2,
        )
        accs = list(
            ProductRelationship.objects.filter(product_id=product.id, relationship_type="ACCESSORY")
            .select_related("related_product")
            .order_by("id")
        )
        if accs:
            acc_rows = [
                [
                    str(idx),
                    f"{a.related_product.name} ({a.related_product.product_code or a.related_product.sku or '—'})",
                    f"{a.quantity:.0f}",
                    "Included (Free)" if (a.charge_mode == "FREE" or a.is_price_included_in_parent) else f"Add-on INR {a.sale_price:.2f}",
                ]
                for idx, a in enumerate(accs, 1)
            ]
            y = draw_modern_table(
                c,
                x=mx,
                y=y,
                width=usable_w,
                headers=["#", "Attached Accessory", "Qty", "Mode"],
                rows=acc_rows,
                col_widths=[10 * mm, 98 * mm, 16 * mm, 56 * mm],
                alignments=["LEFT", "LEFT", "RIGHT", "RIGHT"],
                page_break_fn=_new_page,
            )

    if y < 78 * mm:
        y = _new_page()
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Contract Dates Schedule (Actual & Due Dates)",
        rows=[
            (f"{monthly_label} Start Date", dates.get("rent_start_date") or str(subscription.start_date)),
            ("Collection Start Date", dates.get("collection_start_date") or str(subscription.start_date)),
            ("Security Deposit Date", dates.get("security_deposit_date") or "—"),
            ("Deposit Paid Date", dates.get("security_deposit_paid_date") or "Pending / Unpaid"),
            ("Product Handover Date", dates.get("handover_date") or "Pending handover"),
            ("Contract End / Return Due", dates.get("expected_return_date") or "—"),
            ("Actual Return Date", dates.get("actual_return_date") or "Pending return"),
            ("Overstay Yield Basis", f"{days_basis} days / month"),
        ],
        cols=2,
    )

    if y < 72 * mm:
        y = _new_page()
    fin_rows = [
        (f"Monthly {monthly_label}", f"INR {subscription.monthly_amount:,.2f}"),
        ("Contract Total Value", f"INR {subscription.total_amount:,.2f}"),
        ("Security Deposit", f"INR {profile.security_deposit_amount:,.2f} ({profile.security_deposit_percent}%)"),
        ("Refundable Deposit", f"INR {profile.refundable_security_deposit:,.2f} (Status: {profile.refund_status})"),
        ("Deductions Recorded", f"INR {deposit_settlement.get('deducted') or f'{profile.deduction_amount:.2f}'}"),
        ("Deposit Received", f"INR {deposit_settlement.get('received') or '0.00'}"),
        ("Refund Due / Paid", f"INR {deposit_settlement.get('refund_due') or f'{profile.refundable_security_deposit:.2f}'} / Paid INR {deposit_settlement.get('refund_paid') or '0.00'}"),
        ("Remaining Refund Bal.", f"INR {deposit_settlement.get('refund_balance') or f'{profile.refundable_security_deposit:.2f}'} ({deposit_settlement.get('status') or profile.refund_status})"),
        ("Overstay Shortfall", f"INR {overstay_summary.get('customer_shortfall') or '0.00'}"),
        ("Tenure", f"{subscription.tenure_months} Months"),
        ("Deposit Policy Range", f"{policy.get('security_deposit_range_label', '20%–30%')} · Refund {policy.get('refund_window_label', '7–15 working days')}"),
        ("Grace / Arrears / Notice", f"Grace {policy.get('grace_period_days', 5)}d · Arrears {policy.get('arrears_cutoff_days', 45)}d · Notice {policy.get('closure_notice_days', 30)}d"),
        ("Handover Notes", (profile.handover_notes or "N/A")[:80]),
        ("Return Inspection", (profile.return_inspection_notes or "N/A")[:80]),
    ]
    if contract_kind.upper() == "LEASE":
        fin_rows.append(
            ("Buyout Amount", f"INR {profile.buyout_amount:,.2f}" if getattr(profile, "buyout_amount", None) is not None else "—")
        )
        fin_rows.append(
            ("Ownership Transfer", "Allowed" if getattr(profile, "ownership_transfer_allowed", False) else "Not allowed")
        )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title=f"{monthly_label} Financial & Security Deposit Summary",
        rows=fin_rows,
        cols=2,
    )

    if deposit_deductions:
        if y < 70 * mm:
            y = _new_page()
        ded_rows = [
            [
                str(d.get("transaction_number") or "—"),
                str(d.get("date") or "—"),
                str(d.get("type") or "DEDUCTION").replace("_", " "),
                f"INR {d.get('amount') or '0.00'}",
                str(d.get("reason") or "—")[:48],
            ]
            for d in deposit_deductions
        ]
        y = draw_modern_table(
            c,
            x=mx,
            y=y,
            width=usable_w,
            headers=["Voucher", "Date", "Type", "Deducted", "Reason"],
            rows=ded_rows,
            col_widths=[28 * mm, 21 * mm, 31 * mm, 24 * mm, 76 * mm],
            alignments=["LEFT", "LEFT", "LEFT", "RIGHT", "LEFT"],
            page_break_fn=_new_page,
        )
        if y < 65 * mm:
            y = _new_page()
        y = draw_modern_kv_card(
            c,
            x=mx,
            y=y,
            width=usable_w,
            title="Security Deposit Deduction Details & Reasons",
            rows=[
                (
                    f"{d.get('transaction_number') or '—'}",
                    f"{str(d.get('type') or 'DEDUCTION').replace('_', ' ')} | INR {d.get('amount') or '0.00'} on {d.get('date') or '—'} | Reason: {d.get('reason') or '—'}",
                )
                for d in deposit_deductions
            ],
            cols=1,
        )
    elif overstay_txs:
        if y < 65 * mm:
            y = _new_page()
        ovs_rows = [
            [
                str(tx.get("transaction_number") or "—"),
                str(tx.get("transaction_date") or "—"),
                str(tx.get("as_of_date") or "—"),
                str(tx.get("overstay_days") or 0),
                f"INR {tx.get('amount') or '0.00'}",
                str(tx.get("reason") or "")[:44],
            ]
            for tx in overstay_txs
        ]
        y = draw_modern_table(
            c,
            x=mx,
            y=y,
            width=usable_w,
            headers=["Voucher", "Date", "As-Of", "Days", "Deducted", "Note"],
            rows=ovs_rows,
            col_widths=[28 * mm, 21 * mm, 21 * mm, 12 * mm, 24 * mm, 74 * mm],
            alignments=["LEFT", "LEFT", "LEFT", "RIGHT", "RIGHT", "LEFT"],
            page_break_fn=_new_page,
        )

    if date_history:
        if y < 65 * mm:
            y = _new_page()
        hist_rows = []
        for idx, entry in enumerate(date_history[:8], 1):
            change_parts = []
            for field, diff in (entry.get("changes") or {}).items():
                if isinstance(diff, dict):
                    change_parts.append(f"{field}: {diff.get('old') or '—'} -> {diff.get('new') or '—'}")
                elif isinstance(diff, list):
                    change_parts.append(f"{field}: {len(diff)} item(s)")
            hist_rows.append(
                (
                    f"Amendment #{idx} ({(entry.get('at') or '')[:10]})",
                    f"{'; '.join(change_parts)} | Reason: {entry.get('reason') or '—'}",
                )
            )
        y = draw_modern_kv_card(
            c,
            x=mx,
            y=y,
            width=usable_w,
            title="Date Amendment History (Audited Changes)",
            rows=hist_rows,
            cols=1,
        )

    if clauses:
        for chunk_idx in range(0, len(clauses), 4):
            chunk = clauses[chunk_idx : chunk_idx + 4]
            if y < 95 * mm:
                y = _new_page()
            card_title = (
                "Terms, Security Deposit, Overstay & Date Amendment Policies"
                if chunk_idx == 0
                else "Terms & Policies (Continued)"
            )
            y = draw_modern_kv_card(
                c,
                x=mx,
                y=y,
                width=usable_w,
                title=card_title,
                rows=[(cl["title"], cl["text"]) for cl in chunk],
                cols=1,
            )

    custom_terms = (profile.contract_terms_snapshot or "").strip()
    if custom_terms and "Overstay / Holdover Daily Yield Policy" not in custom_terms:
        extra_lines = [ln.strip() for ln in custom_terms.splitlines() if ln.strip()]
        for chunk_idx in range(0, len(extra_lines), 6):
            chunk = extra_lines[chunk_idx : chunk_idx + 6]
            if y < 75 * mm:
                y = _new_page()
            y = draw_modern_kv_card(
                c,
                x=mx,
                y=y,
                width=usable_w,
                title="Additional Contract Terms Snapshot",
                rows=[(f"Note {chunk_idx + i + 1}", ln) for i, ln in enumerate(chunk)],
                cols=1,
            )

    if y < 48 * mm:
        y = _new_page()
    sig_ts_text = (
        f"Signed {attachments['sig_timestamp'].strftime('%d %b %Y, %I:%M %p')}"
        if attachments.get("sig_timestamp")
        else (getattr(customer, "name", "Customer") or "Customer Signature")
    )
    id_note = "Photo ID Proof attached in KYC Annexure" if attachments.get("id_proof_doc") else "KYC Photo ID pending upload"
    y = draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label=branding.customer_signature_label or "Customer / Lessee Signature",
        left_sig_source=attachments.get("sig_field"),
        left_subtitle=f"{sig_ts_text} · {id_note}",
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Authorised Signatory",
    )

    draw_contract_signatures_and_annexure(
        canvas=c,
        subscription=subscription,
        width=width,
        height=height,
        margin_x=mx,
        sig_y_start=y,
        contract_no=contract_no,
        doc_label=f"{contract_kind.title()} Contract Annexure",
        draw_page1_overlays=False,
    )
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_invoice_pdf(*, invoice) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    from products_core.models import ProductRelationship

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    document_no = invoice.document_no or f"INV-{invoice.id}"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=document_no,
        title="Direct Sale Invoice",
        doc_badge="DIRECT SALE INVOICE",
    )

    def _new_page() -> float:
        c.showPage()
        _draw_common_header(
            canvas=c,
            width=width,
            height=height,
            margin_x=mx,
            document_no=document_no,
            title="Direct Sale Invoice",
            doc_badge="DIRECT SALE INVOICE",
            branding=branding,
        )
        return height - (42 * mm)

    customer = getattr(invoice, "customer", None)
    customer_name = invoice.customer_name_snapshot or getattr(customer, "name", "Customer")
    customer_phone = invoice.customer_phone_snapshot or getattr(customer, "phone", "")
    sale_no = getattr(getattr(invoice, "direct_sale", None), "sale_no", None) or invoice.source_reference or "N/A"
    delivery_status = getattr(getattr(invoice, "direct_sale", None), "status", None) or "N/A"

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="DIRECT SALE INVOICE",
        subtitle=f"Invoice No: {document_no} · Issue Date: {invoice.invoice_date} · {generated_label}",
        status_badge=str(invoice.status),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Billed To & Order Reference",
        rows=[
            ("Customer Name", str(customer_name)),
            ("Phone (Masked)", _mask_phone(customer_phone) or "—"),
            ("Source Sale Ref", str(sale_no)),
            ("Fulfillment Status", str(delivery_status)),
        ],
        cols=2,
        photo_source=getattr(customer, "profile_photo", None),
    )

    item_rows = []
    raw_lines = (
        invoice.lines.select_related("product").all()
        if hasattr(invoice.lines, "select_related")
        else list(invoice.lines or [])
    )
    for idx, item in enumerate(raw_lines, 1):
        product = getattr(item, "product", None)
        label = getattr(item, "item_name_snapshot", None) or getattr(item, "description", None) or getattr(product, "name", "Item")
        meta = []
        if product is not None:
            if getattr(product, "product_code", None):
                meta.append(product.product_code)
            if getattr(product, "hsn_sac_code", None):
                meta.append(f"HSN {product.hsn_sac_code}")
            if getattr(product, "brand", None):
                meta.append(product.brand)
        desc = f"{label}" + (f" ({' · '.join(meta)})" if meta else "")
        item_tax = getattr(item, "tax_amount", None)
        if item_tax is None:
            item_tax = (
                (getattr(item, "cgst_amount", 0) or 0)
                + (getattr(item, "sgst_amount", 0) or 0)
                + (getattr(item, "igst_amount", 0) or 0)
            )
        item_rows.append(
            [
                str(idx),
                desc,
                f"{item.quantity}",
                f"INR {item.unit_price:,.2f}",
                f"INR {item_tax:,.2f}",
                f"INR {item.line_total:,.2f}",
            ]
        )
        if product is not None:
            accs = list(
                ProductRelationship.objects.filter(product_id=product.id, relationship_type="ACCESSORY")
                .select_related("related_product")
                .order_by("id")
            )
            for acc in accs[:4]:
                rp = acc.related_product
                item_rows.append(["", f"  + {rp.name} (Accessory)", f"{acc.quantity:.0f}", "Included", "—", "—"])

    if not item_rows:
        item_rows = [["—", "No invoice line items recorded.", "0", "0.00", "0.00", "0.00"]]

    y = draw_modern_table(
        c,
        x=mx,
        y=y,
        width=usable_w,
        headers=["#", "Item / HSN / Specifications", "Qty", "Unit Price", "Tax", "Line Total"],
        rows=item_rows,
        col_widths=[9 * mm, 75 * mm, 14 * mm, 28 * mm, 24 * mm, 30 * mm],
        alignments=["LEFT", "LEFT", "RIGHT", "RIGHT", "RIGHT", "RIGHT"],
        page_break_fn=_new_page,
    )

    if y < 65 * mm:
        y = _new_page()
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Financial Totals & Settlement",
        rows=[
            ("Subtotal", f"INR {invoice.subtotal:,.2f}"),
            ("Discount", f"INR {invoice.discount_total:,.2f}"),
            ("GST / Tax", f"INR {invoice.tax_total:,.2f}"),
            ("Grand Total", f"INR {invoice.grand_total:,.2f}"),
            ("Amount Received", f"INR {invoice.received_total:,.2f}"),
            ("Balance Due", f"INR {invoice.balance_total:,.2f}"),
        ],
        cols=3,
    )

    sig_src, sig_ts = _resolve_customer_party_signature(customer)
    direct_sale_obj = getattr(invoice, "direct_sale", None)
    if not sig_src and direct_sale_obj is not None and getattr(direct_sale_obj, "customer_signature", ""):
        sig_src = direct_sale_obj.customer_signature
        sig_ts = getattr(direct_sale_obj, "customer_signed_at", None)
    auth_sig_src = branding.authorized_signature_path
    if direct_sale_obj is not None and getattr(direct_sale_obj, "authorized_signature", "") and not auth_sig_src:
        auth_sig_src = direct_sale_obj.authorized_signature
    if y < 48 * mm:
        y = _new_page()
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label=branding.customer_signature_label or "Customer / Receiver",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else str(customer_name),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=auth_sig_src,
        right_subtitle="Authorised Signatory",
    )

    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_direct_sale_invoice_pdf(*, direct_sale) -> bytes:
    """Render an invoice PDF for a DirectSale (uses linked BillingInvoice when present)."""
    from types import SimpleNamespace

    invoice = None
    if hasattr(direct_sale, "billing_invoices"):
        invoice = (
            direct_sale.billing_invoices.select_related("customer", "direct_sale")
            .prefetch_related("lines__product")
            .order_by("-id")
            .first()
        )
    if invoice is not None:
        return render_invoice_pdf(invoice=invoice)

    lines = list(direct_sale.lines.select_related("product").all()) if hasattr(direct_sale, "lines") else []
    wrapper = SimpleNamespace(
        id=direct_sale.id,
        document_no=getattr(direct_sale, "billing_invoice_no", None) or direct_sale.sale_no or f"DS-{direct_sale.id}",
        invoice_date=direct_sale.sale_date,
        status=direct_sale.status,
        customer=getattr(direct_sale, "customer", None),
        customer_name_snapshot=getattr(direct_sale, "customer_name_snapshot", ""),
        customer_phone_snapshot=getattr(direct_sale, "customer_phone_snapshot", ""),
        direct_sale=direct_sale,
        source_reference=direct_sale.sale_no,
        subtotal=direct_sale.subtotal,
        discount_total=direct_sale.discount_total,
        tax_total=direct_sale.tax_total,
        grand_total=direct_sale.grand_total,
        received_total=direct_sale.received_total,
        balance_total=direct_sale.balance_total,
        lines=lines,
    )
    return render_invoice_pdf(invoice=wrapper)


def render_receipt_pdf(*, receipt) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    from products_core.models import ProductRelationship

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    receipt_no = receipt.receipt_no or f"RCT-{receipt.id}"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=receipt_no,
        title="Payment Receipt",
        doc_badge="PAYMENT RECEIPT",
    )

    def _new_page() -> float:
        c.showPage()
        _draw_common_header(
            canvas=c,
            width=width,
            height=height,
            margin_x=mx,
            document_no=receipt_no,
            title="Payment Receipt",
            doc_badge="PAYMENT RECEIPT",
            branding=branding,
        )
        return height - (42 * mm)

    from api.v1.serializers.billing import resolve_receipt_payment_summary

    payment = getattr(receipt, "payment", None)
    customer = getattr(receipt, "customer", None)
    customer_name = receipt.customer_name_snapshot or getattr(customer, "name", "Customer")
    customer_phone = receipt.customer_phone_snapshot or getattr(customer, "phone", "")
    summary = resolve_receipt_payment_summary(receipt)
    collected_by = summary["collected_by_username"] or "N/A"
    finance_account_name = getattr(getattr(receipt, "finance_account", None), "name", None) or "N/A"
    payment_method = summary["payment_method"] or "CASH"
    balance_after = summary["balance_after_payment"]
    payment_status = summary["payment_status"] or str(receipt.status)
    payment_count = summary["payment_count"]
    ledger_type = summary["ledger_type"]

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="PAYMENT RECEIPT",
        subtitle=f"Receipt No: {receipt_no} · Date: {receipt.receipt_date} · {generated_label}",
        status_badge=str(receipt.status),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Payer & Payment Details",
        rows=[
            ("Received From", str(customer_name)),
            ("Phone (Masked)", _mask_phone(customer_phone) or "—"),
            ("Amount Received", f"INR {receipt.amount:,.2f}"),
            ("Payment Method", str(payment_method)),
            ("Payment Status", str(payment_status)),
            ("Balance After Payment", f"INR {float(balance_after):,.2f}" if balance_after is not None else "—"),
            ("Payments Count", str(payment_count) if payment_count else "—"),
            ("Ledger Type", str(ledger_type)),
            ("Settlement Account", str(finance_account_name)),
            ("Collected By", str(collected_by)),
            ("Source Reference", str(receipt.source_reference or "—")),
        ],
        cols=2,
        photo_source=getattr(customer, "profile_photo", None),
    )

    product = getattr(getattr(receipt, "subscription", None), "product", None)
    item_rows = []
    if product is not None:
        item_rows.append(
            [
                "1",
                f"{product.name} ({getattr(product, 'product_code', None) or getattr(product, 'sku', '—')})",
                "1",
                f"INR {receipt.amount:,.2f}",
            ]
        )
        for acc in ProductRelationship.objects.filter(product_id=product.id, relationship_type="ACCESSORY").select_related("related_product").order_by("id")[:4]:
            item_rows.append(["", f"  + {acc.related_product.name}", f"{acc.quantity:.0f}", "Included"])
    elif getattr(receipt, "direct_sale", None) is not None:
        for idx, line_item in enumerate(receipt.direct_sale.lines.select_related("product").all(), 1):
            p = getattr(line_item, "product", None)
            name = getattr(line_item, "item_name_snapshot", None) or getattr(p, "name", "Sale Item")
            item_rows.append([str(idx), name, f"{line_item.quantity}", f"INR {line_item.line_total:,.2f}"])

    if item_rows:
        y = draw_modern_table(
            c,
            x=mx,
            y=y,
            width=usable_w,
            headers=["#", "Contract / Sale Item Summary", "Qty", "Amount"],
            rows=item_rows,
            col_widths=[10 * mm, 122 * mm, 16 * mm, 32 * mm],
            alignments=["LEFT", "LEFT", "RIGHT", "RIGHT"],
            page_break_fn=_new_page,
        )

    sig_src, sig_ts = _resolve_customer_party_signature(customer)
    if y < 48 * mm:
        y = _new_page()
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label=branding.customer_signature_label or "Customer / Payer Signature",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else str(customer_name),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Authorised Signatory",
    )

    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_delivery_handover_pdf(*, delivery) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    delivery_ref = delivery.delivery_reference or f"DLV-{delivery.id}"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=delivery_ref,
        title="Delivery Handover",
        doc_badge="DELIVERY HANDOVER",
    )

    subscription = delivery.subscription
    customer = getattr(subscription, "customer", None)
    contract_reference = getattr(subscription, "contract_reference", None) or f"SUB-{subscription.id}"
    van_no = (getattr(delivery, "van_number", "") or getattr(subscription, "van_number", "") or "").strip()
    boy_name = (getattr(delivery, "transport_boy_name", "") or getattr(subscription, "transport_boy_name", "") or "").strip()
    boy_phone = (getattr(delivery, "transport_boy_phone", "") or getattr(subscription, "transport_boy_phone", "") or "").strip()
    fare_val = getattr(delivery, "van_fare", None)
    if fare_val is None:
        fare_val = getattr(subscription, "van_fare", None)

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="DELIVERY & HANDOVER CHALLAN",
        subtitle=f"Delivery Ref: {delivery_ref} · Contract: {contract_reference} · {generated_label}",
        status_badge=str(delivery.status),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Recipient & Delivery Address",
        rows=[
            ("Customer", getattr(customer, "name", "Customer") or "Customer"),
            ("Customer Phone (Masked)", _mask_phone(getattr(customer, "phone", "")) or "—"),
            ("Receiver Name", delivery.receiver_name or getattr(customer, "name", "N/A") or "N/A"),
            ("Receiver Phone (Masked)", _mask_phone(delivery.receiver_phone) or "—"),
            ("Delivery Address", delivery.delivery_address_snapshot or getattr(customer, "address", "N/A") or "N/A"),
        ],
        cols=2,
        photo_source=getattr(customer, "profile_photo", None),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Dispatch, Van & Handover Logistics",
        rows=[
            ("Van / Vehicle Number", van_no or "—"),
            ("Transport Boy / Driver", f"{boy_name or '—'}" + (f" ({_mask_phone(boy_phone)})" if boy_phone else "")),
            ("Transport Van Fare", f"INR {fare_val:,.2f}" if fare_val is not None else "Included / N/A"),
            ("Issue Date", str(timezone.localdate())),
        ],
        cols=2,
    )

    sig_src, sig_ts = _resolve_customer_party_signature(customer)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Customer / Receiver Handover Signature",
        left_sig_source=sig_src,
        left_subtitle=f"Received in good condition · {sig_ts.strftime('%d %b %Y')}" if sig_ts else "Receiver Acknowledgement",
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Dispatch Authorised Signatory",
    )

    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_rent_contract_pdf(*, contract) -> bytes:
    return _render_contract_pdf(subscription=contract.subscription, profile=contract, contract_kind="RENT")


def render_lease_contract_pdf(*, contract) -> bytes:
    return _render_contract_pdf(subscription=contract.subscription, profile=contract, contract_kind="LEASE")


def render_security_deposit_pdf(*, deposit_or_contract) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    demand = deposit_or_contract
    subscription = demand.subscription
    customer = getattr(subscription, "customer", None)
    product = getattr(subscription, "product", None)
    contract_ref = getattr(subscription, "contract_reference", None) or f"SUB-{subscription.id}"
    document_no = demand.reference_key or f"DEP-{demand.id}"

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=document_no,
        title="Security Deposit",
        doc_badge="SECURITY DEPOSIT",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="SECURITY DEPOSIT RECEIPT & LIABILITY RECORD",
        subtitle=f"Ref: {document_no} · Contract: {contract_ref} · {generated_label}",
        status_badge=str(getattr(demand, "status", subscription.status)),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Customer & Contract Summary",
        rows=[
            ("Customer Name", getattr(customer, "name", "Customer") or "Customer"),
            ("Phone (Masked)", _mask_phone(getattr(customer, "phone", "")) or "—"),
            ("Customer Address", getattr(customer, "address", "") or "N/A"),
            ("Product / Asset", getattr(product, "name", "Product") or "Product"),
            ("Contract Status", str(subscription.status)),
        ],
        cols=2,
        photo_source=getattr(customer, "profile_photo", None),
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Security Deposit Liability Breakdown",
        rows=[
            ("Deposit Amount", f"INR {demand.amount:,.2f}"),
            ("Refundable Balance", f"INR {demand.refundable_amount:,.2f}"),
            ("Deduction Amount", f"INR {demand.deducted_amount:,.2f}"),
            ("Payment Method", str((getattr(demand, "metadata", None) or {}).get("payment_method", "N/A"))),
            ("Liability Notice", "Deposit is refundable subject to dues, damage, and return inspection."),
        ],
        cols=2,
    )

    sig_src, sig_ts = _resolve_customer_party_signature(customer)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label=branding.customer_signature_label or "Customer / Depositor Signature",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else getattr(customer, "name", "Customer"),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Authorised Signatory",
    )

    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_rent_lease_receipt_pdf(*, transaction, kind: str) -> bytes:
    """Render modern payment evidence for a rent/lease collection, deposit receipt, or legacy balance collection."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    if kind == "legacy":
        from decimal import Decimal
        receivable = transaction.receivable
        customer = getattr(receivable, "customer", None)
        buf = BytesIO()
        c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
        width, height = A4
        mx = 15 * mm
        usable_w = width - (2 * mx)

        document_no = getattr(transaction, "collection_no", None) or f"LEG-RCT-{transaction.id}"
        title = "OUTSTANDING BALANCE RECEIPT"
        generated_label, branding = _draw_common_header(
            canvas=c,
            width=width,
            height=height,
            margin_x=mx,
            document_no=document_no,
            title=title,
            doc_badge="PAYMENT RECEIPT",
        )

        legacy_ref = f"LEG-{receivable.id}"
        receipt_date = getattr(transaction, "receipt_date", None) or timezone.localdate()
        pay_method = getattr(transaction, "payment_method", None) or "CASH"
        ext_ref = getattr(transaction, "reference_no", None) or "N/A"
        cust_name = getattr(customer, "name", None) or getattr(receivable, "customer_name", "Customer") or "Customer"
        cust_phone = getattr(customer, "phone", None) or getattr(receivable, "phone", "") or ""
        balance_rem = max(Decimal("0.00"), (receivable.outstanding_amount or Decimal("0.00")) - (receivable.collected_amount or Decimal("0.00")))

        y = height - (42 * mm)
        y = draw_modern_title_strip(
            c,
            x=mx,
            y=y,
            width=usable_w,
            title=title,
            subtitle=f"Receipt No: {document_no} · Ref: {legacy_ref} · {generated_label}",
            status_badge="CONFIRMED",
        )

        y = draw_modern_kv_card(
            c,
            x=mx,
            y=y,
            width=usable_w,
            title="Customer & Outstanding Details",
            rows=[
                ("Customer Name", str(cust_name)),
                ("Phone (Masked)", _mask_phone(cust_phone) or "—"),
                ("Outstanding Ref", legacy_ref),
                ("Original Balance", f"INR {Decimal(str(receivable.outstanding_amount or 0)):,.2f}"),
                ("Total Collected", f"INR {Decimal(str(receivable.collected_amount or 0)):,.2f}"),
                ("Remaining Balance", f"INR {balance_rem:,.2f}"),
            ],
            cols=2,
            photo_source=getattr(customer, "profile_photo", None) if customer else None,
        )

        y = draw_modern_kv_card(
            c,
            x=mx,
            y=y,
            width=usable_w,
            title="Payment & Receipt Particulars",
            rows=[
                ("Receipt Number", str(document_no)),
                ("Receipt Date", str(receipt_date)),
                ("Amount Received", f"INR {Decimal(str(transaction.amount or 0)):,.2f}"),
                ("Payment Method", str(pay_method)),
                ("External / Txn Ref", str(ext_ref)),
                ("Policy Notice", "This receipt confirms payment received against the customer opening / outstanding balance."),
            ],
            cols=2,
        )

        sig_src, sig_ts = _resolve_customer_party_signature(customer) if customer else (None, None)
        draw_modern_signature_block(
            c,
            x=mx,
            y=y,
            width=usable_w,
            branding=branding,
            left_label=branding.customer_signature_label or "Customer / Payer Signature",
            left_sig_source=sig_src,
            left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else str(cust_name),
            right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
            right_sig_source=branding.authorized_signature_path,
            right_subtitle="Authorised Signatory",
        )

        c.showPage()
        c.save()
        data = buf.getvalue()
        buf.close()
        return data

    subscription = transaction.subscription
    customer = getattr(transaction, "customer", None) or getattr(subscription, "customer", None)
    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    document_no = getattr(transaction, "transaction_number", None) or getattr(transaction, "collection_number", None) or f"RCT-{transaction.id}"
    is_deposit = kind == "deposit"
    title = "SECURITY DEPOSIT RECEIPT" if is_deposit else "RENT / LEASE PAYMENT RECEIPT"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=document_no,
        title=title,
        doc_badge="DEPOSIT RECEIPT" if is_deposit else "RENT / LEASE RECEIPT",
    )

    contract_ref = getattr(subscription, "subscription_number", None) or getattr(subscription, "contract_reference", None) or f"SUB-{subscription.id}"
    receipt_date = getattr(transaction, "transaction_date", None) or getattr(transaction, "payment_date", None) or timezone.localdate()
    pay_method = getattr(transaction, "payment_method", None) or (getattr(transaction, "metadata", None) or {}).get("payment_method", "N/A")
    ext_ref = getattr(transaction, "external_reference_no", None) or "N/A"
    product = getattr(subscription, "product", None)

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title=title,
        subtitle=f"Receipt No: {document_no} · Contract: {contract_ref} · {generated_label}",
        status_badge="CONFIRMED",
    )

    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Customer & Contract Details",
        rows=[
            ("Customer Name", getattr(customer, "name", "Customer") or "Customer"),
            ("Phone (Masked)", _mask_phone(getattr(customer, "phone", "")) or "—"),
            ("Contract Ref", str(contract_ref)),
            ("Asset / Product", getattr(product, "name", "Rented / Leased Furniture") or "—"),
        ],
        cols=2,
        photo_source=getattr(customer, "profile_photo", None),
    )

    liability_note = (
        "Security deposit is refundable subject to contract dues, damage assessment, and return inspection. Records customer liability (not rent income)."
        if is_deposit
        else "This receipt confirms official collection against the rent/lease billing schedule."
    )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Payment & Receipt Particulars",
        rows=[
            ("Receipt Number", str(document_no)),
            ("Receipt Date", str(receipt_date)),
            ("Amount Received", f"INR {transaction.amount:,.2f}"),
            ("Payment Method", str(pay_method)),
            ("External / Txn Ref", str(ext_ref)),
            ("Policy Notice", liability_note),
        ],
        cols=2,
    )

    sig_src, sig_ts = _resolve_customer_party_signature(customer)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label=branding.customer_signature_label or "Customer / Payer Signature",
        left_sig_source=sig_src,
        left_subtitle=f"Signed {sig_ts.strftime('%d %b %Y')}" if sig_ts else getattr(customer, "name", "Customer"),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Authorised Signatory",
    )

    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_deposit_refund_pdf(*, refund_or_deposit_action) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    demand = refund_or_deposit_action
    subscription = demand.subscription
    customer = getattr(subscription, "customer", None)
    transactions = list(
        subscription.deposit_transactions.filter(transaction_type__in=["REFUNDED", "DEPOSIT_REFUND"]).order_by("-created_at")[:1]
    )
    approved_transactions = list(
        subscription.deposit_transactions.filter(transaction_type="REFUND_APPROVED").order_by("-created_at")[:1]
    )
    refund_tx = transactions[0] if transactions else None
    approved_tx = approved_transactions[0] if approved_transactions else None

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)
    document_no = f"REFUND-{demand.reference_key or demand.id}"
    contract_ref = subscription.contract_reference or f"SUB-{subscription.id}"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=document_no,
        title="Deposit Refund",
        doc_badge="DEPOSIT REFUND",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="SECURITY DEPOSIT REFUND VOUCHER",
        subtitle=f"Ref: {document_no} · Contract: {contract_ref} · {generated_label}",
        status_badge=str(demand.status),
    )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Deposit Refund Summary",
        rows=[
            ("Customer Name", getattr(customer, "name", "Customer") or "Customer"),
            ("Contract Ref", str(contract_ref)),
            ("Original Deposit", f"INR {demand.amount:,.2f}"),
            ("Approved Refund Amount", f"INR {getattr(approved_tx, 'amount', 0):,.2f}"),
            ("Deduction Amount", f"INR {demand.deducted_amount:,.2f}"),
            ("Refund Status", str(demand.status)),
            ("Approved By / Date", f"{getattr(getattr(approved_tx, 'approved_by', None), 'username', 'N/A')} · {getattr(approved_tx, 'created_at', 'N/A')}"),
            ("Refund Note", getattr(refund_tx, "reason", "") or "N/A"),
        ],
        cols=2,
        photo_source=getattr(customer, "profile_photo", None),
    )
    sig_src, _ = _resolve_customer_party_signature(customer)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Customer Refund Acknowledgement",
        left_sig_source=sig_src,
        left_subtitle=getattr(customer, "name", "Customer"),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Authorised Signatory",
    )
    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_deposit_deduction_pdf(*, deduction_or_deposit_action) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    demand = deduction_or_deposit_action
    subscription = demand.subscription
    customer = getattr(subscription, "customer", None)
    deduction_tx = subscription.deposit_transactions.filter(transaction_type="DEDUCTION").order_by("-created_at").first()

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)
    document_no = f"DEDUCTION-{demand.reference_key or demand.id}"
    contract_ref = subscription.contract_reference or f"SUB-{subscription.id}"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=document_no,
        title="Deposit Deduction",
        doc_badge="DEPOSIT DEDUCTION",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="SECURITY DEPOSIT DEDUCTION NOTICE",
        subtitle=f"Ref: {document_no} · Contract: {contract_ref} · {generated_label}",
        status_badge="ASSESSED",
    )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Deduction Assessment Details",
        rows=[
            ("Customer Name", getattr(customer, "name", "Customer") or "Customer"),
            ("Contract Ref", str(contract_ref)),
            ("Deducted Amount", f"INR {demand.deducted_amount:,.2f}"),
            ("Remaining Refundable Balance", f"INR {demand.refundable_amount:,.2f}"),
            ("Inspection / Damage Ref", str(getattr(deduction_tx, "inspection_id", None) or "N/A")),
            ("Reason", getattr(deduction_tx, "reason", "") or "N/A"),
        ],
        cols=2,
    )
    sig_src, _ = _resolve_customer_party_signature(customer)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Customer Acknowledgement",
        left_sig_source=sig_src,
        left_subtitle=getattr(customer, "name", "Customer"),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Authorised Signatory",
    )
    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_return_inspection_pdf(*, return_or_inspection_record) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    inspection = return_or_inspection_record
    subscription = inspection.subscription
    customer = getattr(subscription, "customer", None)

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)
    document_no = f"INSPECT-{inspection.id}"
    contract_ref = subscription.contract_reference or f"SUB-{subscription.id}"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=document_no,
        title="Return Inspection",
        doc_badge="RETURN INSPECTION",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="RETURN ASSET INSPECTION REPORT",
        subtitle=f"Inspection Ref: {document_no} · Contract: {contract_ref} · {generated_label}",
        status_badge=str(inspection.condition_recorded or "INSPECTED"),
    )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Asset Return & Inspection Findings",
        rows=[
            ("Customer Name", getattr(customer, "name", "Customer") or "Customer"),
            ("Phone (Masked)", _mask_phone(getattr(customer, "phone", "")) or "—"),
            ("Return / Inspection Date", str(inspection.inspection_date or "N/A")),
            ("Recorded Condition", str(inspection.condition_recorded or "N/A")),
            ("Damage Notes", str(inspection.damage_notes or "N/A")),
            ("Stock Routing / Parts", str(inspection.stock_routing_notes or "N/A")),
            ("Inspector", str(getattr(getattr(inspection, "inspected_by", None), "username", "N/A"))),
            ("Approved By", str(getattr(getattr(inspection, "approved_by", None), "username", "N/A"))),
        ],
        cols=2,
        photo_source=getattr(customer, "profile_photo", None),
    )
    sig_src, _ = _resolve_customer_party_signature(customer)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Customer Acknowledgement Signature",
        left_sig_source=sig_src,
        left_subtitle=getattr(customer, "name", "Customer"),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Inspection Signatory",
    )
    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def _render_adjustment_note_pdf(*, note, is_credit: bool) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas

    buf = BytesIO()
    c = canvas.Canvas(buf, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    prefix = "CRN" if is_credit else "DBN"
    title = "CREDIT NOTE" if is_credit else "DEBIT NOTE"
    note_no = note.note_no or f"{prefix}-{note.id}"
    generated_label, branding = _draw_common_header(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        document_no=note_no,
        title=title.title(),
        doc_badge=title,
    )

    original_invoice = note.original_invoice
    customer = getattr(original_invoice, "customer", None) if original_invoice else None
    customer_name = getattr(original_invoice, "customer_name_snapshot", "") or getattr(customer, "name", "Customer")
    customer_phone = getattr(original_invoice, "customer_phone_snapshot", "") or getattr(customer, "phone", "")
    orig_doc = getattr(original_invoice, "document_no", None) or "N/A"

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title=title,
        subtitle=f"Note No: {note_no} · Note Date: {note.note_date} · Orig Invoice: {orig_doc}",
        status_badge="ADJUSTED",
    )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Party & Reference Invoice",
        rows=[
            ("Customer", str(customer_name)),
            ("Phone (Masked)", _mask_phone(customer_phone) or "—"),
            ("Original Invoice", str(orig_doc)),
            ("Stock Effect", str(note.stock_effect or "NONE")),
            ("Reason", str(note.reason or "—")),
            ("Generated", generated_label),
        ],
        cols=2,
    )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Financial Adjustment Breakdown",
        rows=[
            ("Taxable Adjustment", f"INR {note.taxable_adjustment:,.2f}"),
            ("GST / Tax Adjustment", f"INR {note.tax_adjustment:,.2f}"),
            ("Total Adjustment", f"INR {note.total_adjustment:,.2f}"),
        ],
        cols=3,
    )
    sig_src, _ = _resolve_customer_party_signature(customer)
    draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label="Party / Customer Acknowledgement",
        left_sig_source=sig_src,
        left_subtitle=str(customer_name),
        right_label=branding.authorized_signatory_label or f"For {branding.business_name}",
        right_sig_source=branding.authorized_signature_path,
        right_subtitle="Authorised Signatory",
    )
    c.showPage()
    c.save()
    data = buf.getvalue()
    buf.close()
    return data


def render_credit_note_pdf(*, note) -> bytes:
    return _render_adjustment_note_pdf(note=note, is_credit=True)


def render_debit_note_pdf(*, note) -> bytes:
    return _render_adjustment_note_pdf(note=note, is_credit=False)
