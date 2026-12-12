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
    get_branding_context,
)


def _subscription_number(subscription: Subscription) -> str:
    return (
        getattr(subscription, "contract_reference", None)
        or getattr(subscription, "subscription_number", None)
        or f"SUB-{subscription.id}"
    )


def _business_header_lines() -> list[str]:
    branding = get_branding_context()
    if not branding or (not branding.address and not branding.phone and not branding.email):
        profile = BusinessProfile.get_current()
        if not profile:
            return ["Subidha Furniture", "Subidha EMI (SFEMI)"]
    lines = [branding.business_name]
    if branding.address:
        lines.append(branding.address)
    if branding.phone:
        lines.append(f"Phone: {branding.phone}")
    if branding.email:
        lines.append(f"Email: {branding.email}")
    if getattr(branding, "website", ""):
        lines.append(f"Website: {branding.website}")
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

    # Compose PDF
    buffer = BytesIO()
    c = canvas.Canvas(buffer, pagesize=A4)
    width, height = A4

    margin_x = 16 * mm
    cursor_y = height - (52 * mm)

    def draw_line(text: str, *, size: int = 10, leading: float = 13.5):
        nonlocal cursor_y
        c.setFont("Helvetica", size)
        c.drawString(margin_x, cursor_y, text)
        cursor_y -= leading

    def draw_rule():
        nonlocal cursor_y
        cursor_y -= 2
        c.setLineWidth(0.6)
        c.line(margin_x, cursor_y, width - margin_x, cursor_y)
        cursor_y -= 10

    c.setTitle(f"{contract_title} {contract_no}")
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=margin_x,
        branding=branding,
        document_no=contract_no,
        generated_at=generated_date,
    )

    draw_rule()
    draw_line(f"{contract_title}", size=13, leading=16)
    draw_line(f"Contract No: {contract_no}", size=10)
    draw_line(f"Generated: {generated_date}", size=10)
    draw_line(f"Version: 1", size=10)
    draw_rule()

    # Party + product
    draw_line("Customer", size=11, leading=14.5)
    draw_line(f"Name: {customer.name}", size=10)
    draw_line(f"Phone: {customer.phone}", size=10)

    contract_items = list(subscription.contract_items.select_related("product").order_by("id")) if hasattr(subscription, "contract_items") else []
    if len(contract_items) > 1:
        draw_line(f"Attached Furniture Assets ({len(contract_items)} Items)", size=11, leading=14.5)
        for idx, itm in enumerate(contract_items, 1):
            p = itm.product
            draw_line(
                f"{idx}. {p.name} ({getattr(p, 'product_code', '')}) - Qty: {itm.quantity} | "
                f"Base: INR {itm.total_base_price:,.2f} | Yield: {itm.monthly_yield_percent}% (INR {itm.monthly_amount:,.2f}/mo) | "
                f"Deposit: INR {itm.security_deposit_amount:,.2f} ({itm.security_deposit_percent}%)",
                size=9, leading=12
            )
    else:
        draw_line("Product", size=11, leading=14.5)
        draw_line(f"Product: {product.name} ({product.product_code})", size=10)
    draw_line(f"Plan Type: {subscription.plan_type}", size=10)
    draw_rule()

    # Financial summary
    draw_line("Financial Summary", size=11, leading=14.5)
    draw_line(f"Contract Value: INR {subscription.total_amount:.2f}", size=10)
    draw_line(f"Tenure (months): {subscription.tenure_months}", size=10)
    draw_line(f"Recurring Amount (monthly): INR {subscription.monthly_amount:.2f}", size=10)
    draw_line(f"Security Deposit (%): {profile.security_deposit_percent}", size=10)
    draw_line(f"Security Deposit (amount): INR {profile.security_deposit_amount:.2f}", size=10)
    if buyout_line:
        draw_line(buyout_line, size=10)
    if ownership_line:
        draw_line(ownership_line, size=10)
    draw_rule()

    # Clauses (summary)
    draw_line("Operational Clauses Summary", size=11, leading=14.5)
    draw_line("- Security deposit is refundable subject to return-condition assessment.", size=10)
    draw_line("- Deductions may apply based on inspection notes and recorded return condition.", size=10)
    draw_line("- This is an operational template for internal use and lawyer review.", size=10)
    draw_line("- This document does not claim legal enforceability.", size=10)
    draw_rule()

    # Terms snapshot (truncated)
    terms = (profile.contract_terms_snapshot or "").strip()
    if terms:
        draw_line("Terms Snapshot (for audit)", size=11, leading=14.5)
        for line in terms.splitlines()[:18]:
            if not line.strip():
                continue
            draw_line(line.strip()[:110], size=9, leading=12.5)
        draw_rule()

    # Signatures + attached photo & ID proof summary
    draw_line("Signatures", size=11, leading=14.5)
    sig_y_start = cursor_y
    draw_line("Customer Signature: ____________________________", size=10)
    cursor_y -= 6
    draw_line("Authorized Signature: __________________________", size=10)

    draw_contract_signatures_and_annexure(
        canvas=c,
        subscription=subscription,
        width=width,
        height=height,
        margin_x=margin_x,
        sig_y_start=sig_y_start,
        contract_no=contract_no,
        doc_label=f"{subscription.plan_type} Contract Annexure",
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
    """Generate Advance EMI (Lucky Plan) contract PDF.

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

    buffer = BytesIO()
    c = rl_canvas.Canvas(buffer, pagesize=A4)
    width, height = A4
    mx = 16 * mm
    cy = height - (52 * mm)

    def line(text: str, size: int = 10, lead: float = 14.0):
        nonlocal cy
        c.setFont("Helvetica", size)
        c.drawString(mx, cy, text)
        cy -= lead

    def rule():
        nonlocal cy
        cy -= 3
        c.setLineWidth(0.6)
        c.line(mx, cy, width - mx, cy)
        cy -= 10

    c.setTitle(f"Advance EMI Contract {contract_no}")
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=contract_no,
        generated_at=generated_date,
    )

    rule()
    line("ADVANCE EMI CONTRACT — SUBIDHA EMI (SFEMI)", size=13, lead=17)
    line(f"Contract No: {contract_no}", size=10)
    line(f"Version: {new_version}   Generated: {generated_date}", size=9, lead=13)
    rule()

    line("CUSTOMER DETAILS", size=11, lead=15)
    line(f"Name: {customer.name}", size=10)
    line(f"Phone: {customer.phone}", size=10)
    address = getattr(customer, "address", None) or ""
    if address:
        line(f"Address: {address}", size=10)
    kyc_status = getattr(customer, "kyc_status", "PENDING")
    line(f"KYC Status: {kyc_status}", size=10)
    rule()

    line("PRODUCT DETAILS", size=11, lead=15)
    line(f"Product: {product.name}", size=10)
    line(f"Product Code: {getattr(product, 'product_code', product.pk)}", size=10)
    if getattr(product, "sku", None):
        line(f"SKU: {product.sku}", size=10)
    if getattr(product, "brand", None):
        line(f"Brand: {product.brand}", size=10)
    if getattr(product, "category", None):
        cat_str = product.category
        if getattr(product, "subcategory", None):
            cat_str += f" / {product.subcategory}"
        line(f"Category: {cat_str}", size=10)
    if getattr(product, "hsn_sac_code", None):
        line(f"HSN/SAC: {product.hsn_sac_code}", size=10)
    specs = getattr(product, "base_specs", None) or {}
    if specs:
        line("Specifications:", size=10)
        for k, v in list(specs.items())[:10]:
            line(f"  - {k}: {v}", size=9, lead=12)
    from products_core.models import ProductRelationship
    accessories = list(ProductRelationship.objects.filter(
        product_id=product.id, relationship_type="ACCESSORY",
    ).select_related("related_product").order_by("id"))
    free_accs = [a for a in accessories if a.charge_mode == "FREE" or a.is_price_included_in_parent]
    paid_accs = [a for a in accessories if a.charge_mode == "CHARGEABLE" and not a.is_price_included_in_parent]
    if free_accs:
        line("Included Accessories (Bundled / Free):", size=10)
        for acc in free_accs:
            rp = acc.related_product
            parts = [rp.name]
            if rp.product_code:
                parts.append(f"Code: {rp.product_code}")
            if rp.sku:
                parts.append(f"SKU: {rp.sku}")
            parts.append(f"Qty: {acc.quantity:.0f}")
            line(f"  - {' | '.join(parts)}", size=9, lead=12)
    if paid_accs:
        line("Optional / Paid Add-on Accessories:", size=10)
        for acc in paid_accs:
            rp = acc.related_product
            parts = [rp.name]
            if rp.product_code:
                parts.append(f"Code: {rp.product_code}")
            parts.append(f"Qty: {acc.quantity:.0f}")
            parts.append(f"Price: INR {acc.sale_price:.2f}")
            line(f"  - {' | '.join(parts)}", size=9, lead=12)
    line(f"Base Price (Total Contract Value): INR {subscription.total_amount:.2f}", size=10)
    rule()

    line("CONTRACT TERMS", size=11, lead=15)
    line(f"Plan Type: Subidha EMI (SFEMI Advance EMI)", size=10)
    line(f"Tenure: {subscription.tenure_months} months", size=10)
    line(f"Monthly EMI: INR {subscription.monthly_amount:.2f}", size=10)
    line(f"Start Date: {subscription.start_date}", size=10)
    if batch:
        line(f"Batch: {batch.batch_code if hasattr(batch, 'batch_code') else (batch.batch_name if hasattr(batch, 'batch_name') else batch.pk)}", size=10)
    if lucky:
        line(f"SFEMI ID: {lucky.lucky_number if hasattr(lucky, 'lucky_number') else lucky.pk}", size=10)
    rule()

    line("SFEMI MONTHLY PROMOTIONAL BENEFIT", size=11, lead=15)
    line("Monthly promotional selection follows transparent commit/hash verification.", size=9, lead=13)
    line("Selected SFEMI ID receives remaining future EMIs waived per program policy.", size=9, lead=13)
    line("One selected ID per batch per cycle; decision is auditable.", size=9, lead=13)
    rule()

    line("SIGNATURE", size=11, lead=15)
    sig_y_start = cy
    line("Customer Signature: _____________________________", size=10)
    cy -= 6
    line("Date: _______________", size=10)
    line("Admin / Company Representative: _____________________________", size=10)
    cy -= 6
    line("Date: _______________", size=10)
    rule()

    line("This document is an operational record generated by SUBIDHA CORE.", size=8, lead=11)
    line("Subject to final legal review. Not a standalone legal contract.", size=8, lead=11)

    draw_contract_signatures_and_annexure(
        canvas=c,
        subscription=subscription,
        width=width,
        height=height,
        margin_x=mx,
        sig_y_start=sig_y_start,
        contract_no=contract_no,
        doc_label="SFEMI / Advance EMI Contract Annexure",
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
):
    """Draw customer photo/signature on Page 1 and append a clean Page 2 Annexure with Photo ID Proof."""
    from reportlab.lib import colors
    from reportlab.lib.units import mm
    from subscriptions.services.pdf_branding_service import (
        draw_brand_header_footer,
        get_branding_context,
    )

    attachments = resolve_contract_identity_attachments(subscription)
    photo_field = attachments["photo_field"]
    sig_field = attachments["sig_field"]
    sig_timestamp = attachments["sig_timestamp"]
    id_proof_doc = attachments["id_proof_doc"]

    # Draw Page 1 Photo & Signature cleanly in the reserved right/left boxes
    photo_reader = _prepare_reportlab_image(photo_field)
    if photo_reader is not None:
        box_x = 144 * mm
        box_y = max(24 * mm, sig_y_start - 30 * mm)
        canvas.saveState()
        canvas.setStrokeColor(colors.HexColor("#cbd5e1"))
        canvas.setLineWidth(0.6)
        canvas.rect(box_x, box_y, 32 * mm, 32 * mm, stroke=1, fill=0)
        canvas.drawImage(
            photo_reader,
            box_x + 1 * mm,
            box_y + 1 * mm,
            width=30 * mm,
            height=30 * mm,
            preserveAspectRatio=True,
        )
        canvas.setFont("Helvetica", 7)
        canvas.setFillColor(colors.HexColor("#475569"))
        canvas.drawCentredString(box_x + 16 * mm, box_y - 3.5 * mm, "Customer Photo")
        canvas.restoreState()

    sig_reader = _prepare_reportlab_image(sig_field)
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
        canvas.setFillColor(colors.HexColor("#334155"))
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
    branding = get_branding_context()
    draw_brand_header_footer(
        canvas=canvas,
        width=width,
        height=height,
        margin_x=margin_x,
        branding=branding,
        document_no=f"{contract_no} · KYC",
        generated_at=generated_label,
    )

    y = height - (44 * mm)
    canvas.setFillColor(colors.HexColor("#0f172a"))
    canvas.setFont("Helvetica-Bold", 11)
    canvas.drawString(margin_x, y, f"{doc_label.upper()} — IDENTITY, SIGNATURE & PHOTO ID PROOF")
    y -= 16

    cust_name = getattr(customer, "name", "—") if customer else "—"
    cust_phone = getattr(customer, "phone", "—") if customer else "—"
    cust_code = getattr(customer, "customer_code", "") or f"CUST-{getattr(customer, 'pk', '')}"
    kyc_status = getattr(customer, "kyc_status", "PENDING") if customer else "—"
    canvas.setFont("Helvetica", 9.5)
    canvas.drawString(
        margin_x,
        y,
        f"Customer: {cust_name} ({cust_code})  |  Phone: {cust_phone}  |  KYC Status: {kyc_status}",
    )
    y -= 14

    card_gap = 8 * mm
    usable_w = width - (2 * margin_x)
    half_w = (usable_w - card_gap) / 2.0
    card_h = 54 * mm
    card_bottom = y - card_h

    # Card 1: Passport / Profile Photo
    canvas.setStrokeColor(colors.HexColor("#cbd5e1"))
    canvas.setLineWidth(0.8)
    canvas.rect(margin_x, card_bottom, half_w, card_h, stroke=1, fill=0)
    canvas.setFont("Helvetica-Bold", 9)
    canvas.drawString(margin_x + 4 * mm, y - 5.5 * mm, "1. Passport / Profile Photograph")
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(colors.HexColor("#475569"))
    canvas.drawString(
        margin_x + 4 * mm,
        y - 9.5 * mm,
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
        canvas.drawString(margin_x + 4 * mm, card_bottom + 20 * mm, "No customer photograph uploaded yet.")

    # Card 2: Customer Signature
    sig_card_x = margin_x + half_w + card_gap
    canvas.setFillColor(colors.HexColor("#0f172a"))
    canvas.rect(sig_card_x, card_bottom, half_w, card_h, stroke=1, fill=0)
    canvas.setFont("Helvetica-Bold", 9)
    canvas.drawString(sig_card_x + 4 * mm, y - 5.5 * mm, "2. Customer Registered Signature")
    canvas.setFont("Helvetica", 7.5)
    canvas.setFillColor(colors.HexColor("#475569"))
    sig_meta = (attachments["sig_source"] or "Not Captured").replace("_", " ").title()
    if sig_timestamp is not None:
        sig_meta = f"{sig_meta} · {sig_timestamp.strftime('%d %b %Y, %I:%M %p')}"
    canvas.drawString(sig_card_x + 4 * mm, y - 9.5 * mm, sig_meta[:58])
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
        canvas.drawString(sig_card_x + 4 * mm, card_bottom + 20 * mm, "No customer signature recorded yet.")

    # Card 3: Attached Photo ID Proof (Aadhaar / Voter ID / PAN / Passport / DL)
    id_top = card_bottom - 8 * mm
    id_bottom = 24 * mm
    id_h = max(45 * mm, id_top - id_bottom)
    canvas.setFillColor(colors.HexColor("#0f172a"))
    canvas.rect(margin_x, id_bottom, usable_w, id_h, stroke=1, fill=0)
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
        canvas.setFillColor(colors.HexColor("#334155"))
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

    canvas.showPage()


def render_advance_emi_contract_pdf(*, subscription) -> bytes:
    """Render an SFEMI / Advance EMI contract PDF dynamically with Photo, Signature & Photo ID Proof."""
    from io import BytesIO
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    from subscriptions.services.pdf_branding_service import (
        draw_brand_header_footer,
        get_branding_context,
    )
    from contracts.services.subscription_service import get_subscription_selected_accessories

    buffer = BytesIO()
    c = canvas.Canvas(buffer, pagesize=A4, pageCompression=0)
    width, height = A4
    mx = 18 * mm
    cy = height - (48 * mm)

    contract_no = getattr(subscription, "subscription_number", None) or f"SUB-{subscription.id}"
    generated_label = timezone.localdate().strftime("%d %b %Y")
    branding = get_branding_context()
    c.setTitle(f"SUBIDHA SFEMI / ADVANCE EMI CONTRACT {contract_no}")
    draw_brand_header_footer(
        canvas=c,
        width=width,
        height=height,
        margin_x=mx,
        branding=branding,
        document_no=contract_no,
        generated_at=generated_label,
    )

    def line(text: str, size: int = 10, lead: float = 14):
        nonlocal cy
        if cy < 32 * mm:
            c.showPage()
            draw_brand_header_footer(
                canvas=c,
                width=width,
                height=height,
                margin_x=mx,
                branding=branding,
                document_no=contract_no,
                generated_at=generated_label,
            )
            cy = height - (48 * mm)
        c.setFont("Helvetica", size)
        c.drawString(mx, cy, text)
        cy -= lead

    def rule():
        nonlocal cy
        cy -= 2
        c.setLineWidth(0.5)
        c.line(mx, cy, width - mx, cy)
        cy -= 10

    customer = subscription.customer
    product = subscription.product
    batch = getattr(subscription, "batch", None)
    lucky = getattr(subscription, "lucky_id", None)

    line("SUBIDHA SFEMI / ADVANCE EMI AGREEMENT", size=12, lead=16)
    line(f"Contract Ref: {contract_no}   |   Status: {subscription.status}", size=9.5)
    rule()

    line("CUSTOMER DETAILS", size=11, lead=15)
    line(f"Name: {customer.name}   |   Phone: {customer.phone}", size=10)
    if getattr(customer, "address", None):
        line(f"Address: {customer.address} {getattr(customer, 'city', '')}".strip()[:95], size=9.5)
    line(f"KYC Status: {getattr(customer, 'kyc_status', 'PENDING')}", size=9.5)
    rule()

    line("PRODUCT & FINANCIAL SUMMARY", size=11, lead=15)
    line(f"Product: {product.name} ({product.product_code or '—'})", size=10)
    accessories = get_subscription_selected_accessories(subscription)
    for acc in accessories:
        if getattr(acc, "charge_mode", "") == "CHARGEABLE":
            rp = acc.related_product
            line(f"  + {rp.name} (Qty {acc.quantity:.0f}): INR {acc.sale_price:.2f}", size=9, lead=12)
    line(f"Plan Type: Subidha EMI (SFEMI Advance EMI)   |   Tenure: {subscription.tenure_months} months", size=10)
    line(f"Total Contract Value: INR {subscription.total_amount:.2f}   |   Monthly EMI: INR {subscription.monthly_amount:.2f}", size=10)
    line(f"Start Date: {subscription.start_date}", size=10)
    if batch:
        line(f"Batch: {getattr(batch, 'batch_code', None) or getattr(batch, 'batch_name', None) or batch.pk}", size=10)
    if lucky:
        line(f"SFEMI ID: {getattr(lucky, 'lucky_number', None) or lucky.pk}", size=10)
    rule()

    line("SFEMI MONTHLY PROMOTIONAL BENEFIT", size=11, lead=15)
    line("Monthly promotional selection follows transparent hash/commit verification per batch.", size=9, lead=13)
    line("Selected SFEMI ID receives remaining future EMIs waived per program policy.", size=9, lead=13)
    rule()

    line("SIGNATURES", size=11, lead=15)
    sig_y_start = cy
    line("Customer Signature: _____________________________", size=10)
    cy -= 6
    line("Authorized Signatory: ___________________________", size=10)
    rule()

    draw_contract_signatures_and_annexure(
        canvas=c,
        subscription=subscription,
        width=width,
        height=height,
        margin_x=mx,
        sig_y_start=sig_y_start,
        contract_no=contract_no,
        doc_label="SFEMI Contract KYC Annexure",
    )
    c.save()
    pdf_bytes = buffer.getvalue()
    buffer.close()
    return pdf_bytes
