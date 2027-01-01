from __future__ import annotations

from io import BytesIO

from django.core.files.base import ContentFile
from django.utils import timezone

from subscriptions.models import (
    AuditLog,
    LeaseSubscriptionProfile,
    PlanType,
    RentSubscriptionProfile,
    Subscription,
    SubscriptionDocument,
    SubscriptionDocumentType,
)
from subscriptions.models_business_setup import BusinessProfile
from subscriptions.services.audit_service import log_audit
from subscriptions.services.pdf_branding_service import (
    draw_brand_header_footer,
    draw_brand_watermark,
    draw_modern_kv_card,
    draw_modern_signature_block,
    draw_modern_table,
    draw_modern_title_strip,
    get_branding_context,
    load_reportlab_image_reader,
)


def _subscription_number(subscription: Subscription) -> str:
    return (
        getattr(subscription, "contract_reference", None)
        or getattr(subscription, "subscription_number", None)
        or f"SUB-{subscription.id}"
    )


def _business_header_lines() -> list[str]:
    branding = get_branding_context()
    if not branding or (not branding.address and not branding.phone and not branding.email and not branding.tax_line):
        profile = BusinessProfile.get_current()
        if not profile:
            return ["Subidha Furniture", "Subidha EMI (SFEMI)"]
    lines = [branding.business_name]
    if getattr(branding, "legal_meta", ""):
        lines.append(branding.legal_meta)
    if getattr(branding, "tagline", ""):
        lines.append(branding.tagline)
    if branding.address:
        lines.append(branding.address)
    if branding.phone:
        lines.append(branding.phone if ":" in branding.phone else f"Phone: {branding.phone}")
    if branding.email:
        lines.append(branding.email if ":" in branding.email else f"Email: {branding.email}")
    if getattr(branding, "website", ""):
        lines.append(f"Website: {branding.website}")
    if getattr(branding, "business_hours", ""):
        lines.append(f"Hours: {branding.business_hours}")
    if getattr(branding, "tax_line", ""):
        lines.append(branding.tax_line)
    if getattr(branding, "social_summary", ""):
        lines.append(branding.social_summary)
    return lines


def generate_contract_pdf_for_subscription(*, subscription: Subscription, performed_by=None) -> SubscriptionDocument:
    """
    Generate and persist a single-page operational contract PDF for RENT/LEASE.

    Notes:
    - This is an operational template for lawyer review (no legal claims).
    - Stored as an auditable SubscriptionDocument row.
    """
    if subscription.plan_type not in (PlanType.RENT, PlanType.LEASE):
        raise ValueError("Contract PDF generation is supported only for RENT/LEASE subscriptions.")

    try:
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.units import mm
        from reportlab.pdfgen import canvas
    except Exception as exc:  # pragma: no cover
        raise RuntimeError(
            "PDF generation dependency missing. Install reportlab in backend requirements."
        ) from exc

    if subscription.plan_type == PlanType.RENT:
        profile: RentSubscriptionProfile = subscription.rent_profile
        document_type = SubscriptionDocumentType.RENT_CONTRACT_PDF
        contract_title = "RENT Contract"
        buyout_line = None
        ownership_line = None
    else:
        profile = subscription.lease_profile  # type: ignore[assignment]
        document_type = SubscriptionDocumentType.LEASE_CONTRACT_PDF
        contract_title = "LEASE Contract"
        buyout_line = (
            f"Buyout Amount: INR {profile.buyout_amount:.2f}"
            if getattr(profile, "buyout_amount", None) is not None
            else None
        )
        ownership_line = (
            "Ownership Transfer Allowed: Yes"
            if getattr(profile, "ownership_transfer_allowed", False)
            else "Ownership Transfer Allowed: No"
        )

    generated_at = timezone.now()
    generated_date = timezone.localdate().strftime("%d %b %Y")
    branding = get_branding_context()

    customer = subscription.customer
    product = subscription.product
    contract_no = _subscription_number(subscription)

    # Compose Modern PDF
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas as rl_canvas

    buffer = BytesIO()
    c = rl_canvas.Canvas(buffer, pagesize=A4, pageCompression=0)
    width, height = A4
    margin_x = 15 * mm
    usable_w = width - (2 * margin_x)

    c.setTitle(f"{contract_title} {contract_no}")
    draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=margin_x,
        branding=branding,
        document_no=contract_no,
        generated_at=generated_date,
        doc_badge=f"{subscription.plan_type} CONTRACT",
    )

    attachments = resolve_contract_identity_attachments(subscription)
    sig_ts_text = (
        f"Signed {attachments['sig_timestamp'].strftime('%d %b %Y, %I:%M %p')}"
        if attachments.get("sig_timestamp")
        else (getattr(customer, "name", "Customer") or "Customer Signature")
    )

    def _new_page() -> float:
        c.showPage()
        draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
        draw_brand_header_footer(
            canvas=c,
            width=width,
            height=height,
            margin_x=margin_x,
            branding=branding,
            document_no=contract_no,
            generated_at=generated_date,
            doc_badge=f"{subscription.plan_type} CONTRACT",
        )
        return height - (42 * mm)

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=margin_x,
        y=y,
        width=usable_w,
        title=f"{contract_title.upper()} AGREEMENT",
        subtitle=f"Contract Ref: {contract_no} · Generated: {generated_date} · Version 1",
        status_badge=str(getattr(subscription, "status", "ACTIVE")),
    )

    cust_rows = [
        ("Customer Name", getattr(customer, "name", "—") or "—"),
        ("Customer Phone", getattr(customer, "phone", "—") or "—"),
        ("Customer Code", getattr(customer, "customer_code", None) or f"CUST-{getattr(customer, 'pk', '')}"),
        ("KYC Status", str(getattr(customer, "kyc_status", "PENDING") or "PENDING")),
        ("Address", f"{getattr(customer, 'address', '') or ''} {getattr(customer, 'city', '') or ''}".strip() or "On file"),
    ]
    y = draw_modern_kv_card(
        c,
        x=margin_x,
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
            x=margin_x,
            y=y,
            width=usable_w,
            headers=["#", "Furniture Asset / SKU", "Qty", "Base Value", "Monthly Yield", "Overstay Daily Rate"],
            rows=item_rows,
            col_widths=[8 * mm, 60 * mm, 11 * mm, 27 * mm, 26 * mm, 48 * mm],
            alignments=["LEFT", "LEFT", "RIGHT", "RIGHT", "RIGHT", "RIGHT"],
            page_break_fn=_new_page,
        )

    if y < 78 * mm:
        y = _new_page()
    y = draw_modern_kv_card(
        c,
        x=margin_x,
        y=y,
        width=usable_w,
        title="Contract Dates Schedule (Actual & Due Dates)",
        rows=[
            ("Rent/Lease Start Date", dates.get("rent_start_date") or str(subscription.start_date)),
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

    summary_rows = [
        ("Plan Type", str(subscription.plan_type)),
        ("Total Contract Value", f"INR {subscription.total_amount:,.2f}"),
        ("Tenure", f"{subscription.tenure_months} Months"),
        ("Total Monthly Recurring", f"INR {subscription.monthly_amount:,.2f}"),
        ("Total Security Deposit", f"INR {profile.security_deposit_amount:,.2f} ({profile.security_deposit_percent}%)"),
        ("Deposit Policy Range", f"{policy.get('security_deposit_range_label', '20%–30%')} · Refund {policy.get('refund_window_label', '7–15 working days')}"),
        ("Grace / Arrears / Notice", f"Grace {policy.get('grace_period_days', 5)}d · Arrears {policy.get('arrears_cutoff_days', 45)}d · Notice {policy.get('closure_notice_days', 30)}d"),
        ("Refundable Remaining", f"INR {profile.refundable_security_deposit:,.2f}"),
    ]
    if buyout_line:
        summary_rows.append(("Buyout Option", f"INR {profile.buyout_amount:,.2f}"))
    if ownership_line:
        summary_rows.append(("Ownership Transfer", "Allowed" if getattr(profile, "ownership_transfer_allowed", False) else "Not Included"))
    if y < 72 * mm:
        y = _new_page()
    y = draw_modern_kv_card(
        c,
        x=margin_x,
        y=y,
        width=usable_w,
        title="Consolidated Financial & Security Deposit Summary",
        rows=summary_rows,
        cols=2,
    )

    if overstay_txs:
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
            x=margin_x,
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
            x=margin_x,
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
                x=margin_x,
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
                x=margin_x,
                y=y,
                width=usable_w,
                title="Additional Contract Terms Snapshot",
                rows=[(f"Note {chunk_idx + i + 1}", ln) for i, ln in enumerate(chunk)],
                cols=1,
            )

    if y < 48 * mm:
        y = _new_page()
    id_doc = attachments.get("id_proof_doc")
    id_note = "Photo ID Proof attached in KYC Annexure" if id_doc else "KYC Photo ID pending upload"
    y = draw_modern_signature_block(
        c,
        x=margin_x,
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
        margin_x=margin_x,
        sig_y_start=y,
        contract_no=contract_no,
        doc_label=f"{subscription.plan_type} Contract Annexure",
        draw_page1_overlays=False,
    )
    c.save()

    pdf_bytes = buffer.getvalue()
    buffer.close()

    filename = f"{subscription.plan_type.lower()}-contract-{contract_no}.pdf".replace("/", "-")
    content = ContentFile(pdf_bytes, name=filename)

    doc = SubscriptionDocument.objects.create(
        subscription=subscription,
        document_type=document_type,
        file=content,
        uploaded_by=performed_by,
        notes=f"Generated contract PDF on {generated_date}.",
    )

    log_audit(
        action_type=AuditLog.ActionType.PAYMENT_FLAGGED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "CONTRACT_PDF_GENERATED",
            "subscription_id": subscription.id,
            "plan_type": subscription.plan_type,
            "document_id": doc.id,
            "document_type": document_type,
            "generated_at": generated_at.isoformat(),
        },
    )

    return doc


def generate_advance_emi_contract_pdf(
    *, subscription: Subscription, performed_by=None
) -> SubscriptionDocument:
    """Generate Subidha EMI (SFEMI) Advance EMI contract PDF.

    Only for EMI plan_type subscriptions.
    Document version increments if regenerated.
    """
    if subscription.plan_type != PlanType.EMI:
        raise ValueError("Advance EMI contract PDF is only for EMI plan_type subscriptions.")

    try:
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.units import mm
        from reportlab.pdfgen import canvas as rl_canvas
    except Exception as exc:  # pragma: no cover
        raise RuntimeError("reportlab is required for PDF generation.") from exc

    # Version tracking
    existing_docs = SubscriptionDocument.objects.filter(
        subscription=subscription,
        document_type=SubscriptionDocumentType.ADVANCE_EMI_CONTRACT_PDF,
    ).order_by("-document_version")
    existing_version = existing_docs.first()
    new_version = (existing_version.document_version + 1) if existing_version else 1

    generated_at = timezone.now()
    generated_date = timezone.localdate().strftime("%d %b %Y")
    branding = get_branding_context()

    customer = subscription.customer
    product = subscription.product
    contract_no = _subscription_number(subscription)

    batch = subscription.batch
    lucky = subscription.lucky_id
    attachments = resolve_contract_identity_attachments(subscription)

    buffer = BytesIO()
    c = rl_canvas.Canvas(buffer, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    def _new_page() -> float:
        c.showPage()
        draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
        draw_brand_header_footer(
            canvas=c,
            width=width,
            height=height,
            margin_x=mx,
            branding=branding,
            document_no=contract_no,
            generated_at=generated_date,
            doc_badge="SFEMI CONTRACT",
        )
        return height - (42 * mm)

    c.setTitle(f"Subidha EMI (SFEMI) Contract {contract_no}")
    draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=contract_no,
        generated_at=generated_date,
        doc_badge="SFEMI CONTRACT",
    )

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="ADVANCE EMI CONTRACT — SUBIDHA EMI (SFEMI)",
        subtitle=f"Contract No: {contract_no} · Version {new_version} · Generated {generated_date}",
        status_badge=str(getattr(subscription, "status", "ACTIVE")),
    )

    cust_rows = [
        ("Customer Name", getattr(customer, "name", "—") or "—"),
        ("Phone Number", getattr(customer, "phone", "—") or "—"),
        ("Customer Code", getattr(customer, "customer_code", None) or f"CUST-{getattr(customer, 'pk', '')}"),
        ("KYC Status", str(getattr(customer, "kyc_status", "PENDING") or "PENDING")),
        ("Address", getattr(customer, "address", None) or "On file"),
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

    prod_rows = [
        ("Product Name", product.name),
        ("Product Code", str(getattr(product, "product_code", product.pk) or "—")),
    ]
    if getattr(product, "sku", None):
        prod_rows.append(("SKU", str(product.sku)))
    if getattr(product, "brand", None):
        prod_rows.append(("Brand", str(product.brand)))
    if getattr(product, "category", None):
        cat_str = product.category + (f" / {product.subcategory}" if getattr(product, "subcategory", None) else "")
        prod_rows.append(("Category", cat_str))
    if getattr(product, "hsn_sac_code", None):
        prod_rows.append(("HSN / SAC", str(product.hsn_sac_code)))

    batch_label = (
        getattr(batch, "batch_code", None) or getattr(batch, "batch_name", None) or getattr(batch, "pk", None) or "—"
    ) if batch else "—"
    sfemi_label = (
        getattr(lucky, "lucky_number", None) or getattr(lucky, "pk", None) or "—"
    ) if lucky else "—"

    prod_rows.extend(
        [
            ("Plan Program", "Subidha EMI (SFEMI Advance EMI)"),
            ("Total Contract Value", f"INR {subscription.total_amount:,.2f}"),
            ("Monthly EMI", f"INR {subscription.monthly_amount:,.2f}"),
            ("Tenure", f"{subscription.tenure_months} Months"),
            ("Start Date", str(subscription.start_date)),
            ("Batch", str(batch_label)),
            ("SFEMI ID", str(sfemi_label)),
        ]
    )
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Product & SFEMI Contract Schedule",
        rows=prod_rows,
        cols=2,
    )

    from products_core.models import ProductRelationship

    accessories = list(
        ProductRelationship.objects.filter(
            product_id=product.id,
            relationship_type="ACCESSORY",
        )
        .select_related("related_product")
        .order_by("id")
    )
    if accessories:
        acc_rows = []
        for idx, acc in enumerate(accessories, 1):
            rp = acc.related_product
            mode = (
                "Included (Free)"
                if (acc.charge_mode == "FREE" or acc.is_price_included_in_parent)
                else f"Paid Add-on (INR {acc.sale_price:,.2f})"
            )
            acc_rows.append(
                [
                    str(idx),
                    f"{rp.name} ({rp.product_code or rp.sku or '—'})",
                    f"{acc.quantity:.0f}",
                    mode,
                ]
            )
        y = draw_modern_table(
            c,
            x=mx,
            y=y,
            width=usable_w,
            headers=["#", "Accessory / Bundle Item", "Qty", "Billing Mode"],
            rows=acc_rows,
            col_widths=[10 * mm, 92 * mm, 16 * mm, 62 * mm],
            alignments=["LEFT", "LEFT", "RIGHT", "RIGHT"],
            page_break_fn=_new_page,
        )

    if y < 65 * mm:
        y = _new_page()
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="SFEMI Monthly Promotional Benefit & Audit Terms",
        rows=[
            ("Benefit Verification", "Monthly promotional selection follows transparent commit/hash verification per batch."),
            ("Remaining EMIs Waived", "Selected SFEMI ID receives remaining future EMIs waived per program policy."),
            ("Audit Record", "This document is an auditable operational record generated by SUBIDHA CORE."),
        ],
        cols=1,
    )

    if y < 48 * mm:
        y = _new_page()
    sig_ts_text = (
        f"Signed {attachments['sig_timestamp'].strftime('%d %b %Y, %I:%M %p')}"
        if attachments.get("sig_timestamp")
        else (getattr(customer, "name", "Customer") or "Customer Signature")
    )
    id_note = "Photo ID attached in KYC Annexure" if attachments.get("id_proof_doc") else "KYC ID pending upload"
    y = draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label=branding.customer_signature_label or "Customer / Subscriber Signature",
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
        doc_label="SFEMI / Advance EMI Contract Annexure",
        draw_page1_overlays=False,
    )
    c.save()
    buffer.seek(0)
    pdf_bytes = buffer.getvalue()

    filename = f"advance_emi_{contract_no.replace('-', '_').lower()}_v{new_version}.pdf"
    doc = SubscriptionDocument(
        subscription=subscription,
        document_type=SubscriptionDocumentType.ADVANCE_EMI_CONTRACT_PDF,
        uploaded_by=performed_by,
        notes=f"SFEMI Advance EMI contract PDF v{new_version} generated {generated_date}.",
        document_version=new_version,
        generated_by=performed_by,
        regeneration_reason="" if new_version == 1 else "Regenerated",
    )
    doc.file.save(filename, ContentFile(pdf_bytes), save=True)

    log_audit(
        action_type=AuditLog.ActionType.SUB_CREATED,
        instance=subscription,
        performed_by=performed_by,
        metadata={
            "event": "ADVANCE_EMI_CONTRACT_PDF_GENERATED",
            "version": new_version,
            "document_id": doc.id,
        },
    )
    return doc


def _prepare_reportlab_image(file_field):
    """Load an ImageField/FileField into a white-backed PNG ImageReader for ReportLab."""
    if not file_field or not getattr(file_field, "name", ""):
        return None
    try:
        from io import BytesIO
        from PIL import Image
        from reportlab.lib.utils import ImageReader

        with file_field.open("rb") as fh:
            raw = fh.read()
        if not raw:
            return None
        img = Image.open(BytesIO(raw))
        if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
            rgba = img.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.split()[3])
            rgb_img = bg
        elif img.mode != "RGB":
            rgb_img = img.convert("RGB")
        else:
            rgb_img = img
        out = BytesIO()
        rgb_img.save(out, format="PNG")
        out.seek(0)
        return ImageReader(out)
    except Exception:
        return None


def resolve_contract_identity_attachments(subscription) -> dict:
    """Resolve customer photo, signature, and Photo ID proof for any contract PDF/UI."""
    from crm.models import PartyLink, PartyLinkRole
    from customers.models import (
        CustomerKycDocument,
        CustomerKycDocumentStatus,
        CustomerKycDocumentType,
        KycDocumentCategory,
    )
    from subscriptions.models import DocumentVerificationStatus, SubscriptionDocumentType

    customer = getattr(subscription, "customer", None)
    party = None
    if customer is not None:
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

    docs_qs = subscription.documents.exclude(
        verification_status=DocumentVerificationStatus.REJECTED
    ).order_by("-id")

    # 1. Customer Photo: Contract CUSTOMER_PHOTO -> Customer.profile_photo -> Party -> KYC photo
    photo_doc = docs_qs.filter(document_type=SubscriptionDocumentType.CUSTOMER_PHOTO).first()
    photo_field = photo_doc.file if (photo_doc and photo_doc.file) else None
    photo_source = "CONTRACT_DOCUMENT" if photo_field else None
    if not photo_field and customer is not None and getattr(customer, "profile_photo", None):
        photo_field = customer.profile_photo
        photo_source = "CUSTOMER_PROFILE"
    if not photo_field and party is not None and getattr(party, "profile_photo", None):
        photo_field = party.profile_photo
        photo_source = "PARTY_PROFILE"
    if not photo_field and customer is not None:
        kyc_photo = (
            CustomerKycDocument.objects.filter(
                customer=customer,
                category=KycDocumentCategory.CUSTOMER_PHOTO,
            )
            .exclude(status=CustomerKycDocumentStatus.REJECTED)
            .order_by("-id")
            .first()
        )
        if kyc_photo and kyc_photo.file:
            photo_field = kyc_photo.file
            photo_source = "KYC_DOCUMENT"

    # 2. Customer Signature: Contract CUSTOMER_SIGNATURE -> Customer.signature -> Party.signature
    sig_doc = docs_qs.filter(document_type=SubscriptionDocumentType.CUSTOMER_SIGNATURE).first()
    sig_field = sig_doc.file if (sig_doc and sig_doc.file) else None
    sig_timestamp = getattr(sig_doc, "created_at", None) if sig_doc else None
    sig_source = "CONTRACT_SIGNATURE" if sig_field else None
    if not sig_field and customer is not None and getattr(customer, "signature", None):
        sig_field = customer.signature
        sig_timestamp = getattr(customer, "signature_updated_at", None)
        sig_source = "CUSTOMER_PROFILE_SIGNATURE"
    if not sig_field and party is not None and getattr(party, "signature", None):
        sig_field = party.signature
        sig_timestamp = getattr(party, "signature_updated_at", None)
        sig_source = "PARTY_PROFILE_SIGNATURE"

    # 3. Photo ID Proof (Aadhaar / Voter ID / PAN / Passport / DL):
    # Prefer APPROVED KYC ID document, then latest non-rejected KYC ID, then contract CUSTOMER_KYC_ID.
    id_types = [
        CustomerKycDocumentType.AADHAAR,
        CustomerKycDocumentType.VOTER_ID,
        CustomerKycDocumentType.PAN,
        CustomerKycDocumentType.PASSPORT,
        CustomerKycDocumentType.DRIVING_LICENSE,
    ]
    id_doc = None
    id_source = None
    if customer is not None:
        base_kyc = CustomerKycDocument.objects.filter(customer=customer).exclude(
            status=CustomerKycDocumentStatus.REJECTED
        )
        id_doc = (
            base_kyc.filter(status=CustomerKycDocumentStatus.APPROVED, document_type__in=id_types)
            .order_by("-id")
            .first()
            or base_kyc.filter(
                status=CustomerKycDocumentStatus.APPROVED,
                category=KycDocumentCategory.ID_PROOF,
            )
            .order_by("-id")
            .first()
            or base_kyc.filter(document_type__in=id_types).order_by("-id").first()
            or base_kyc.filter(category=KycDocumentCategory.ID_PROOF).order_by("-id").first()
        )
        if id_doc is not None and id_doc.file:
            id_source = "CUSTOMER_KYC"
        else:
            id_doc = None

    if id_doc is None:
        sub_id_doc = docs_qs.filter(document_type=SubscriptionDocumentType.CUSTOMER_KYC_ID).first()
        if sub_id_doc and sub_id_doc.file:
            id_doc = sub_id_doc
            id_source = "CONTRACT_DOCUMENT"

    return {
        "customer": customer,
        "party": party,
        "photo_doc": photo_doc,
        "photo_field": photo_field,
        "photo_source": photo_source,
        "sig_doc": sig_doc,
        "sig_field": sig_field,
        "sig_timestamp": sig_timestamp,
        "sig_source": sig_source,
        "id_proof_doc": id_doc,
        "id_proof_source": id_source,
    }


def draw_contract_signatures_and_annexure(
    *,
    canvas,
    subscription,
    width: float,
    height: float,
    margin_x: float,
    sig_y_start: float,
    contract_no: str,
    doc_label: str = "Customer KYC & Identity Annexure",
    draw_page1_overlays: bool = True,
):
    """Draw customer photo/signature on Page 1 (optional) and append Page 2 KYC Photo ID Annexure."""
    from reportlab.lib import colors
    from reportlab.lib.units import mm
    from subscriptions.services.pdf_branding_service import (
        draw_brand_header_footer,
        draw_brand_watermark,
        draw_modern_title_strip,
        get_branding_context,
    )

    attachments = resolve_contract_identity_attachments(subscription)
    photo_field = attachments["photo_field"]
    sig_field = attachments["sig_field"]
    sig_timestamp = attachments["sig_timestamp"]
    id_proof_doc = attachments["id_proof_doc"]
    branding = get_branding_context()

    photo_reader = _prepare_reportlab_image(photo_field)
    sig_reader = _prepare_reportlab_image(sig_field)

    if draw_page1_overlays:
        if photo_reader is not None:
            box_x = 144 * mm
            box_y = max(24 * mm, sig_y_start - 30 * mm)
            canvas.saveState()
            canvas.setStrokeColor(colors.HexColor("#d6c5ae"))
            canvas.setLineWidth(0.7)
            canvas.roundRect(box_x, box_y, 32 * mm, 32 * mm, 2 * mm, stroke=1, fill=0)
            canvas.drawImage(
                photo_reader,
                box_x + 1 * mm,
                box_y + 1 * mm,
                width=30 * mm,
                height=30 * mm,
                preserveAspectRatio=True,
            )
            canvas.setFont("Helvetica", 7)
            canvas.setFillColor(colors.HexColor("#78350f"))
            canvas.drawCentredString(box_x + 16 * mm, box_y - 3.5 * mm, "Customer Photo")
            canvas.restoreState()

        if sig_reader is not None:
            sig_x = 58 * mm
            sig_y = max(22 * mm, sig_y_start - 11 * mm)
            canvas.saveState()
            canvas.drawImage(
                sig_reader,
                sig_x,
                sig_y,
                width=42 * mm,
                height=14 * mm,
                preserveAspectRatio=True,
            )
            canvas.setFont("Helvetica", 7)
            canvas.setFillColor(colors.HexColor("#475569"))
            if sig_timestamp is not None:
                canvas.drawString(
                    sig_x,
                    sig_y - 4 * mm,
                    f"Signed on {sig_timestamp.strftime('%d %b %Y, %I:%M %p')}",
                )
            else:
                canvas.drawString(sig_x, sig_y - 4 * mm, "Party Profile Signature on File")
            canvas.restoreState()

        auth_reader = load_reportlab_image_reader(getattr(branding, "authorized_signature_path", ""))
        if auth_reader is not None:
            auth_x = width - margin_x - 46 * mm
            auth_y = max(22 * mm, sig_y_start - 26 * mm)
            canvas.saveState()
            canvas.drawImage(
                auth_reader,
                auth_x,
                auth_y,
                width=42 * mm,
                height=14 * mm,
                preserveAspectRatio=True,
            )
            canvas.setFont("Helvetica", 7)
            canvas.setFillColor(colors.HexColor("#78350f"))
            canvas.drawString(auth_x, auth_y - 4 * mm, branding.authorized_signatory_label or "Authorised Signatory")
            canvas.restoreState()

        if id_proof_doc is not None:
            doc_label_text = (
                id_proof_doc.get_document_type_display()
                if hasattr(id_proof_doc, "get_document_type_display")
                else str(getattr(id_proof_doc, "document_type", "ID Proof"))
            )
            doc_status_text = getattr(
                id_proof_doc,
                "status",
                getattr(id_proof_doc, "verification_status", "ON_FILE"),
            )
            canvas.saveState()
            canvas.setFont("Helvetica", 8)
            canvas.setFillColor(colors.HexColor("#543310"))
            canvas.drawString(
                margin_x,
                max(16 * mm, sig_y_start - 36 * mm),
                f"Photo ID Proof Attached: {doc_label_text} ({doc_status_text}) — see KYC Annexure page.",
            )
            canvas.restoreState()

    canvas.showPage()

    # Append Page 2 Annexure whenever photo, signature, or Photo ID proof is present
    if photo_field is None and sig_field is None and id_proof_doc is None:
        return

    from django.utils import timezone as dj_timezone

    customer = attachments["customer"]
    generated_label = dj_timezone.localdate().strftime("%d %b %Y")
    draw_brand_watermark(canvas=canvas, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=canvas,
        width=width,
        height=height,
        margin_x=margin_x,
        branding=branding,
        document_no=f"{contract_no} · KYC",
        generated_at=generated_label,
        doc_badge="KYC ANNEXURE",
    )

    usable_w = width - (2 * margin_x)
    y = height - (42 * mm)
    cust_name = getattr(customer, "name", "—") if customer else "—"
    cust_phone = getattr(customer, "phone", "—") if customer else "—"
    cust_code = getattr(customer, "customer_code", "") or f"CUST-{getattr(customer, 'pk', '')}"
    kyc_status = getattr(customer, "kyc_status", "PENDING") if customer else "—"
    y = draw_modern_title_strip(
        canvas,
        x=margin_x,
        y=y,
        width=usable_w,
        title=f"{doc_label.upper()} — IDENTITY & PHOTO ID PROOF",
        subtitle=f"Customer: {cust_name} ({cust_code}) · Phone: {cust_phone}",
        status_badge=f"KYC {kyc_status}",
    )

    card_gap = 6 * mm
    half_w = (usable_w - card_gap) / 2.0
    card_h = 54 * mm
    card_bottom = y - card_h

    # Card 1: Passport / Profile Photo
    canvas.saveState()
    canvas.setFillColor(colors.HexColor("#fefce8"))
    canvas.setStrokeColor(colors.HexColor("#d6c5ae"))
    canvas.setLineWidth(0.8)
    canvas.roundRect(margin_x, card_bottom, half_w, card_h, 2.5 * mm, stroke=1, fill=1)
    canvas.setFillColor(colors.HexColor("#543310"))
    canvas.setFont("Helvetica-Bold", 9)
    canvas.drawString(margin_x + 4 * mm, y - 6 * mm, "1. Passport / Profile Photograph")
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(colors.HexColor("#78350f"))
    canvas.drawString(
        margin_x + 4 * mm,
        y - 10 * mm,
        f"Source: {(attachments['photo_source'] or 'Not Uploaded').replace('_', ' ').title()}",
    )
    if photo_reader is not None:
        canvas.drawImage(
            photo_reader,
            margin_x + (half_w - 36 * mm) / 2.0,
            card_bottom + 4 * mm,
            width=36 * mm,
            height=36 * mm,
            preserveAspectRatio=True,
        )
    else:
        canvas.setFillColor(colors.HexColor("#64748b"))
        canvas.drawString(margin_x + 4 * mm, card_bottom + 20 * mm, "No customer photograph uploaded yet.")

    # Card 2: Customer Signature
    sig_card_x = margin_x + half_w + card_gap
    canvas.setFillColor(colors.HexColor("#fefce8"))
    canvas.setStrokeColor(colors.HexColor("#d6c5ae"))
    canvas.roundRect(sig_card_x, card_bottom, half_w, card_h, 2.5 * mm, stroke=1, fill=1)
    canvas.setFillColor(colors.HexColor("#543310"))
    canvas.setFont("Helvetica-Bold", 9)
    canvas.drawString(sig_card_x + 4 * mm, y - 6 * mm, "2. Customer Registered Signature")
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(colors.HexColor("#78350f"))
    sig_meta = (attachments["sig_source"] or "Not Captured").replace("_", " ").title()
    if sig_timestamp is not None:
        sig_meta = f"{sig_meta} · {sig_timestamp.strftime('%d %b %Y, %I:%M %p')}"
    canvas.drawString(sig_card_x + 4 * mm, y - 10 * mm, sig_meta[:58])
    if sig_reader is not None:
        canvas.drawImage(
            sig_reader,
            sig_card_x + 6 * mm,
            card_bottom + 8 * mm,
            width=half_w - 12 * mm,
            height=30 * mm,
            preserveAspectRatio=True,
        )
    else:
        canvas.setFillColor(colors.HexColor("#64748b"))
        canvas.drawString(sig_card_x + 4 * mm, card_bottom + 20 * mm, "No customer signature recorded yet.")

    # Card 3: Attached Photo ID Proof (Aadhaar / Voter ID / PAN / Passport / DL)
    id_top = card_bottom - 6 * mm
    id_bottom = 22 * mm
    id_h = max(45 * mm, id_top - id_bottom)
    canvas.setFillColor(colors.HexColor("#ffffff"))
    canvas.setStrokeColor(colors.HexColor("#d6c5ae"))
    canvas.roundRect(margin_x, id_bottom, usable_w, id_h, 2.5 * mm, stroke=1, fill=1)
    canvas.setFillColor(colors.HexColor("#543310"))
    canvas.setFont("Helvetica-Bold", 9.5)
    canvas.drawString(margin_x + 4 * mm, id_top - 6 * mm, "3. Attached Photo ID Proof (Aadhaar / Voter ID / PAN / Passport / DL)")

    if id_proof_doc is not None:
        doc_type_display = (
            id_proof_doc.get_document_type_display()
            if hasattr(id_proof_doc, "get_document_type_display")
            else str(getattr(id_proof_doc, "document_type", "ID Proof"))
        )
        doc_status_display = getattr(
            id_proof_doc,
            "status",
            getattr(id_proof_doc, "verification_status", "ON_FILE"),
        )
        filename = (
            getattr(id_proof_doc, "original_filename", None)
            or (id_proof_doc.file.name.split("/")[-1] if getattr(id_proof_doc, "file", None) else "")
        )
        canvas.setFont("Helvetica", 8.5)
        canvas.setFillColor(colors.HexColor("#475569"))
        canvas.drawString(
            margin_x + 4 * mm,
            id_top - 11.5 * mm,
            f"Document: {doc_type_display}  |  Status: {doc_status_display}  |  File: {filename[:55]}",
        )
        id_reader = _prepare_reportlab_image(getattr(id_proof_doc, "file", None))
        if id_reader is not None:
            canvas.drawImage(
                id_reader,
                margin_x + 4 * mm,
                id_bottom + 4 * mm,
                width=usable_w - 8 * mm,
                height=id_h - 19 * mm,
                preserveAspectRatio=True,
                anchor="c",
            )
        else:
            canvas.setFont("Helvetica", 9)
            canvas.drawString(
                margin_x + 4 * mm,
                id_top - 22 * mm,
                "ID proof is stored as a PDF file in the verified KYC dossier.",
            )
            if getattr(id_proof_doc, "notes", ""):
                canvas.drawString(
                    margin_x + 4 * mm,
                    id_top - 28 * mm,
                    f"Notes: {str(id_proof_doc.notes)[:90]}",
                )
    else:
        canvas.setFont("Helvetica", 9)
        canvas.setFillColor(colors.HexColor("#64748b"))
        canvas.drawString(margin_x + 4 * mm, id_top - 18 * mm, "No Photo ID Proof uploaded on customer/contract dossier yet.")

    canvas.restoreState()
    canvas.showPage()


def render_advance_emi_contract_pdf(*, subscription) -> bytes:
    """Render an SFEMI / Advance EMI contract PDF dynamically with Photo, Signature & Photo ID Proof."""
    from io import BytesIO
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas as rl_canvas
    from contracts.services.subscription_service import get_subscription_selected_accessories

    buffer = BytesIO()
    c = rl_canvas.Canvas(buffer, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 15 * mm
    usable_w = width - (2 * mx)

    contract_no = getattr(subscription, "subscription_number", None) or f"SUB-{subscription.id}"
    generated_label = timezone.localdate().strftime("%d %b %Y")
    branding = get_branding_context()
    attachments = resolve_contract_identity_attachments(subscription)

    def _new_page() -> float:
        c.showPage()
        draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
        draw_brand_header_footer(
            canvas=c,
            width=width,
            height=height,
            margin_x=mx,
            branding=branding,
            document_no=contract_no,
            generated_at=generated_label,
            doc_badge="SFEMI CONTRACT",
        )
        return height - (42 * mm)

    c.setTitle(f"SUBIDHA SFEMI / ADVANCE EMI CONTRACT {contract_no}")
    draw_brand_watermark(canvas=c, width=width, height=height, branding=branding)
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=contract_no,
        generated_at=generated_label,
        doc_badge="SFEMI CONTRACT",
    )

    customer = subscription.customer
    product = subscription.product
    batch = getattr(subscription, "batch", None)
    lucky = getattr(subscription, "lucky_id", None)

    y = height - (42 * mm)
    y = draw_modern_title_strip(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="SUBIDHA SFEMI / ADVANCE EMI AGREEMENT",
        subtitle=f"Contract Ref: {contract_no} · Generated: {generated_label}",
        status_badge=str(subscription.status),
    )

    cust_rows = [
        ("Customer Name", getattr(customer, "name", "—") or "—"),
        ("Phone", getattr(customer, "phone", "—") or "—"),
        ("Customer Code", getattr(customer, "customer_code", None) or f"CUST-{getattr(customer, 'pk', '')}"),
        ("KYC Status", str(getattr(customer, "kyc_status", "PENDING") or "PENDING")),
        ("Address", f"{getattr(customer, 'address', '') or ''} {getattr(customer, 'city', '') or ''}".strip() or "On file"),
    ]
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Subscriber Profile",
        rows=cust_rows,
        cols=2,
        photo_source=attachments.get("photo_field"),
    )

    batch_label = (
        getattr(batch, "batch_code", None) or getattr(batch, "batch_name", None) or batch.pk
    ) if batch else "—"
    sfemi_label = (getattr(lucky, "lucky_number", None) or lucky.pk) if lucky else "—"

    fin_rows = [
        ("Product", f"{product.name} ({product.product_code or '—'})"),
        ("Plan Program", "Subidha EMI (SFEMI Advance EMI)"),
        ("Contract Value", f"INR {subscription.total_amount:,.2f}"),
        ("Monthly EMI", f"INR {subscription.monthly_amount:,.2f}"),
        ("Tenure", f"{subscription.tenure_months} Months"),
        ("Start Date", str(subscription.start_date)),
        ("Batch Code", str(batch_label)),
        ("SFEMI ID", str(sfemi_label)),
    ]
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="Product & SFEMI Contract Summary",
        rows=fin_rows,
        cols=2,
    )

    accessories = [
        acc
        for acc in get_subscription_selected_accessories(subscription)
        if getattr(acc, "charge_mode", "") == "CHARGEABLE"
    ]
    if accessories:
        acc_rows = [
            [
                str(idx),
                f"{acc.related_product.name} ({getattr(acc.related_product, 'product_code', '') or '—'})",
                f"{acc.quantity:.0f}",
                f"INR {acc.sale_price:,.2f}",
            ]
            for idx, acc in enumerate(accessories, 1)
        ]
        y = draw_modern_table(
            c,
            x=mx,
            y=y,
            width=usable_w,
            headers=["#", "Optional / Paid Add-on Accessory", "Qty", "Price"],
            rows=acc_rows,
            col_widths=[10 * mm, 114 * mm, 18 * mm, 38 * mm],
            alignments=["LEFT", "LEFT", "RIGHT", "RIGHT"],
            page_break_fn=_new_page,
        )

    if y < 65 * mm:
        y = _new_page()
    y = draw_modern_kv_card(
        c,
        x=mx,
        y=y,
        width=usable_w,
        title="SFEMI Monthly Promotional Benefit",
        rows=[
            ("Verification", "Monthly promotional selection follows transparent hash/commit verification per batch."),
            ("Promotional Waiver", "Selected SFEMI ID receives remaining future EMIs waived per program policy."),
        ],
        cols=1,
    )

    if y < 48 * mm:
        y = _new_page()
    sig_ts_text = (
        f"Signed {attachments['sig_timestamp'].strftime('%d %b %Y, %I:%M %p')}"
        if attachments.get("sig_timestamp")
        else (getattr(customer, "name", "Customer") or "Customer Signature")
    )
    id_note = "Photo ID attached in KYC Annexure" if attachments.get("id_proof_doc") else "KYC ID pending upload"
    y = draw_modern_signature_block(
        c,
        x=mx,
        y=y,
        width=usable_w,
        branding=branding,
        left_label=branding.customer_signature_label or "Customer / Subscriber Signature",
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
        doc_label="SFEMI Contract KYC Annexure",
        draw_page1_overlays=False,
    )
    c.save()
    pdf_bytes = buffer.getvalue()
    buffer.close()
    return pdf_bytes
