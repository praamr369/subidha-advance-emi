import importlib.util
from datetime import date
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone

from subscriptions.models import PlanType
from subscriptions.models_business_setup import BusinessProfile
from contracts.services.contract_pdf_service import (
    generate_contract_pdf_for_subscription,
)
from subscriptions.services.pdf_branding_service import get_branding_context
from contracts.services.rent_lease_contract_service import create_rent_contract
from tests.helpers import create_admin_user, create_customer_profile, create_product


class PdfBrandingContextTests(TestCase):
    def setUp(self):
        from django.core.cache import cache
        cache.clear()

    def test_branding_context_defaults_without_active_profile(self):
        BusinessProfile.objects.all().delete()
        branding = get_branding_context()
        self.assertEqual(branding.business_name, "Subidha Furniture")
        self.assertEqual(branding.tax_line, "")
        self.assertEqual(branding.watermark, "SUBIDHA")

    def test_branding_context_maps_pan_number_field_safely(self):
        # The model exposes ``pan_number`` (not ``pan``). Branding must map it
        # without raising AttributeError on the missing ``pan`` attribute.
        self.assertFalse(hasattr(BusinessProfile(), "pan"))
        BusinessProfile.objects.all().delete()
        BusinessProfile.objects.create(
            legal_name="Subidha Furniture Pvt Ltd",
            trade_name="Subidha Furniture",
            primary_phone="9000000001",
            primary_email="hello@example.com",
            gstin="29ABCDE1234F1Z5",
            pan_number="ABCDE1234F",
            is_active=True,
        )
        branding = get_branding_context()
        self.assertIn("PAN: ABCDE1234F", branding.tax_line)
        self.assertIn("GST: 29ABCDE1234F1Z5", branding.tax_line)
        self.assertEqual(branding.phone, "9000000001")
        self.assertEqual(branding.email, "hello@example.com")

    def test_branding_context_handles_missing_optional_branding_fields(self):
        # Only the required legal name is present; PAN/GST/phone/email blank.
        BusinessProfile.objects.all().delete()
        BusinessProfile.objects.create(
            legal_name="Minimal Business",
            is_active=True,
        )
        branding = get_branding_context()
        self.assertEqual(branding.business_name, "Minimal Business")
        self.assertEqual(branding.tax_line, "")
        self.assertEqual(branding.phone, "")
        self.assertEqual(branding.email, "")
        self.assertEqual(branding.watermark, "MINIMAL BUSINESS")


class RentContractPdfWithBrandingTests(TestCase):
    def setUp(self):
        self.admin = create_admin_user(username="branding_admin", phone="9000050001")
        self.customer = create_customer_profile(name="Branding Customer", phone="9000050002")
        self.rent_product = create_product(
            name="Branding Rent Product",
            product_code="BR-RENT-001",
            base_price=Decimal("24000.00"),
        )
        self.rent_product.is_rent_enabled = True
        self.rent_product.save(update_fields=["is_rent_enabled"])

    def _make_rent_subscription(self):
        return create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=timezone.localdate().replace(day=1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )

    def test_rent_contract_pdf_generates_when_profile_has_no_pan_attribute(self):
        # Active profile with no PAN value set must not crash PDF generation.
        BusinessProfile.objects.all().delete()
        BusinessProfile.objects.create(
            legal_name="Subidha Furniture Pvt Ltd",
            trade_name="Subidha Furniture",
            is_active=True,
        )
        subscription = self._make_rent_subscription()
        if importlib.util.find_spec("reportlab") is None:
            self.skipTest("reportlab is not installed in this environment.")
        document = generate_contract_pdf_for_subscription(
            subscription=subscription,
            performed_by=self.admin,
        )
        self.assertEqual(subscription.plan_type, PlanType.RENT)
        self.assertTrue(document.file.name)

    def tearDown(self):
        from django.core.cache import cache
        cache.clear()
        super().tearDown()

    def test_rent_contract_pdf_generates_with_full_branding(self):
        BusinessProfile.objects.all().delete()
        BusinessProfile.objects.create(
            legal_name="Subidha Furniture Pvt Ltd",
            trade_name="Subidha Furniture",
            primary_phone="9000000001",
            primary_email="hello@example.com",
            gstin="29ABCDE1234F1Z5",
            pan_number="ABCDE1234F",
            is_active=True,
        )
        subscription = self._make_rent_subscription()
        if importlib.util.find_spec("reportlab") is None:
            self.skipTest("reportlab is not installed in this environment.")
        document = generate_contract_pdf_for_subscription(
            subscription=subscription,
            performed_by=self.admin,
        )
        self.assertTrue(document.file.name)
        branding = get_branding_context()
        self.assertIn("PAN: ABCDE1234F", branding.tax_line)

    def test_pdf_service_and_branding_override_stale_bootstrap_print_settings(self):
        from datetime import timedelta
        from documents.services.pdf_service import generate_invoice_pdf
        from subscriptions.models_document_print_settings import DocumentPrintSettings

        BusinessProfile.objects.all().delete()
        DocumentPrintSettings.objects.all().delete()
        profile = BusinessProfile.objects.create(
            legal_name="Subidha Furniture",
            trade_name="Subidha Furniture",
            primary_phone="+919476490946",
            primary_email="subidhafurnitureofficial@gmail.com",
            website_url="",
            address_line_1="South Dhadka Sukantapally",
            address_line_2="Near Rupkatha Cinema Hall",
            city="Dakhin Dhadka",
            district="Paschim Bardhaman",
            state="West Bengal",
            postal_code="713302",
            country="India",
            is_active=True,
        )
        stale = DocumentPrintSettings.objects.create(
            business_profile=profile,
            business_name="Subidha Furniture",
            print_email="support@subidhafurnitureasansol.com",
            print_website="www.subidhafurnitureasansol.com",
            print_address="Old Asansol Address",
            print_phone="+919476490946",
            is_active=True,
        )
        DocumentPrintSettings.objects.filter(pk=stale.pk).update(
            updated_at=profile.updated_at - timedelta(days=1)
        )

        branding = get_branding_context()
        self.assertEqual(branding.email, "subidhafurnitureofficial@gmail.com")
        self.assertEqual(branding.website, "")
        self.assertIn("Paschim Bardhaman", branding.address)
        self.assertNotIn("subidhafurnitureasansol", branding.email)
        self.assertNotIn("Old Asansol", branding.address)

        pdf_bytes = generate_invoice_pdf({
            "ref_no": "INV/FY2026-27/00007",
            "date": "2026-12-06",
            "customer_name": "Subhadip Sil",
            "customer_address": "Dakhin Dhadka",
            "items": [{"description": "King Bed", "qty": 1, "rate": 1000.0, "amount": 1000.0}],
            "total": 1000.0,
            "tax": 0.0,
            "grand_total": 1000.0,
        })
        self.assertTrue(pdf_bytes.startswith(b"%PDF"))


def _extract_pdf_text(pdf_bytes: bytes) -> str:
    """Decode raw, ASCII85, and zlib FlateDecode ReportLab PDF streams for text assertions."""
    import base64
    import re
    import zlib

    chunks: list[str] = [pdf_bytes.decode("latin-1", errors="ignore")]
    for match in re.finditer(rb"stream\r?\n(.*?)endstream", pdf_bytes, flags=re.DOTALL):
        raw_stream = match.group(1).strip()
        candidates = [raw_stream]
        for adobe_flag in (raw_stream.endswith(b"~>"), False):
            try:
                candidates.append(
                    base64.a85decode(raw_stream, adobe=adobe_flag, ignorechars=b" \t\r\n")
                )
            except Exception:
                pass
        for candidate in candidates:
            try:
                decoded = zlib.decompress(candidate)
                chunks.append(decoded.decode("latin-1", errors="ignore"))
            except Exception:
                chunks.append(candidate.decode("latin-1", errors="ignore"))
    combined = "\n".join(chunks)
    # Extract PDF literal string tokens (...) and unescape common sequences
    literals = re.findall(r"\(([^()\\]*(?:\\.[^()\\]*)*)\)", combined)
    normalized_literals = " ".join(literals).replace("\\(", "(").replace("\\)", ")").replace("\\\\", "\\")
    return combined + "\n" + normalized_literals


class AllPdfsComprehensiveBusinessIdentityTests(TestCase):
    def setUp(self):
        from django.core.cache import cache

        cache.clear()
        from subscriptions.models_business_setup import (
            PublicBusinessProfile,
            SocialLink,
        )
        from subscriptions.models_document_print_settings import DocumentPrintSettings

        BusinessProfile.objects.all().delete()
        PublicBusinessProfile.objects.all().delete()
        SocialLink.objects.all().delete()
        DocumentPrintSettings.objects.all().delete()

        self.profile = BusinessProfile.objects.create(
            legal_name="Subidha Furniture Enterprise Pvt Ltd",
            trade_name="Subidha Furniture",
            business_type="PRIVATE_LIMITED",
            year_of_establishment=2018,
            primary_phone="+919476490946",
            alternate_phone="03414063199",
            primary_email="subidhafurnitureofficial@gmail.com",
            website_url="https://subidhafurniture.example.in",
            address_line_1="South Dhadka Sukantapally",
            address_line_2="Near Rupkatha Cinema Hall",
            city="Dakhin Dhadka",
            district="Paschim Bardhaman",
            state="West Bengal",
            postal_code="713302",
            country="India",
            gstin="19ABCDE1234F1Z5",
            pan_number="ABCDE1234F",
            udyam_number="UDYAM-WB-19-0012345",
            enterprise_type="MICRO",
            enterprise_name="Subidha Furniture MSME Unit",
            nic_code="31001",
            cin_number="U31000WB2020PTC123456",
            tan_number="CALB12345C",
            trade_license_number="TL-2026-991",
            shop_act_number="SA-2026-882",
            upi_id="subidha.live@okaxis",
            is_active=True,
        )
        self.public_profile = PublicBusinessProfile.objects.create(
            display_name="Subidha Furniture",
            tagline="Quality Furniture Direct & SFEMI Showroom",
            support_phone="03414063199",
            support_email="support@subidhafurniture.test",
            whatsapp_phone="9832000099",
            whatsapp_link="https://wa.me/919832000099",
            facebook_url="https://www.facebook.com/subidhafurniture",
            instagram_url="https://www.instagram.com/subidha_furniture",
            youtube_url="https://www.youtube.com/@SubidhaFurniture",
            business_hours="Mon-Sat 10:00 AM - 08:00 PM",
            is_active=True,
        )
        SocialLink.objects.create(
            platform=SocialLink.Platform.JUSTDIAL,
            label="Justdial",
            url="https://www.justdial.com/Asansol/Subidha-Furniture",
            is_active=True,
            is_public=True,
        )

    def tearDown(self):
        from django.core.cache import cache

        cache.clear()
        super().tearDown()

    def test_branding_context_and_print_settings_sync_include_all_public_and_statutory_details(self):
        from contracts.services.document_print_settings_service import (
            get_resolved_document_print_payload,
            sync_document_print_settings_from_profile,
        )

        # DB sync must succeed within max_length=40 / EmailField / max_length=120 limits
        settings_obj = sync_document_print_settings_from_profile(self.profile, force=True)
        self.assertIsNotNone(settings_obj)

        payload = get_resolved_document_print_payload(settings_obj=settings_obj, profile=self.profile)
        self.assertIn("+919476490946", str(payload["all_phones"]))
        self.assertIn("03414063199", str(payload["all_phones"]))
        self.assertIn("9832000099", str(payload["all_phones"]))
        self.assertIn("subidhafurnitureofficial@gmail.com", str(payload["all_emails"]))
        self.assertIn("support@subidhafurniture.test", str(payload["all_emails"]))
        self.assertIn("UDYAM-WB-19-0012345", str(payload["statutory_summary"]))
        self.assertIn("19ABCDE1234F1Z5", str(payload["statutory_summary"]))
        self.assertIn("U31000WB2020PTC123456", str(payload["statutory_summary"]))
        self.assertIn("TL-2026-991", str(payload["statutory_summary"]))
        self.assertIn("SA-2026-882", str(payload["statutory_summary"]))
        self.assertIn("Mon-Sat 10:00 AM - 08:00 PM", str(payload["business_hours"]))

        branding = get_branding_context()
        self.assertIn("+919476490946", branding.phone)
        self.assertIn("03414063199", branding.phone)
        self.assertIn("9832000099", branding.phone)
        self.assertIn("support@subidhafurniture.test", branding.email)
        self.assertIn("MSME/Udyam: UDYAM-WB-19-0012345", branding.tax_line)
        self.assertIn("GST: 19ABCDE1234F1Z5", branding.tax_line)
        self.assertIn("PAN: ABCDE1234F", branding.tax_line)
        self.assertIn("CIN: U31000WB2020PTC123456", branding.tax_line)
        self.assertIn("Trade Lic: TL-2026-991", branding.tax_line)
        self.assertIn("Shop Act: SA-2026-882", branding.tax_line)
        self.assertIn("Est. 2018", branding.legal_meta)
        self.assertEqual(branding.business_hours, "Mon-Sat 10:00 AM - 08:00 PM")

    def test_all_pdf_generators_render_all_phones_msme_gst_and_public_details(self):
        if importlib.util.find_spec("reportlab") is None:
            self.skipTest("reportlab is not installed in this environment.")

        import io
        from types import SimpleNamespace
        from api.v1.views.customer_lucky_draws import _render_lucky_draw_certificate
        from brochures.services.brochure_pdf_service import build_brochure_pdf
        from brochures.services.brochure_quotation_pdf_service import build_brochure_quotation_pdf
        from documents.services.pdf_service import generate_invoice_pdf, generate_receipt_pdf
        from payments.services.statement_service import generate_subscription_statement_pdf
        from subscriptions.services.reports_center_export_service import (
            build_reports_center_pdf_summary_response,
        )

        admin = create_admin_user(username="pdf_all_admin", phone="9000050901")
        customer = create_customer_profile(name="PDF Audit Customer", phone="9000050902")
        product = create_product(
            name="Royal Heritage Wardrobe",
            product_code="PDF-ALL-001",
            base_price=Decimal("36000.00"),
        )
        product.is_rent_enabled = True
        product.save(update_fields=["is_rent_enabled"])

        rent_sub = create_rent_contract(
            customer=customer,
            product=product,
            tenure_months=6,
            start_date=timezone.localdate().replace(day=1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=admin,
        )
        rent_doc = generate_contract_pdf_for_subscription(subscription=rent_sub, performed_by=admin)
        with rent_doc.file.open("rb") as handle:
            contract_pdf_bytes = handle.read()

        invoice_pdf_bytes = generate_invoice_pdf(
            {
                "ref_no": "INV/2026/001",
                "date": "2026-12-14",
                "customer_name": customer.name,
                "customer_address": "Dakhin Dhadka, Asansol",
                "items": [{"description": "Bed", "qty": 1, "rate": 15000.0, "amount": 15000.0}],
                "total": 15000.0,
                "tax": 0.0,
                "grand_total": 15000.0,
            }
        )
        receipt_pdf_bytes = generate_receipt_pdf(
            {
                "ref_no": "RCT/2026/001",
                "date": "2026-12-14",
                "customer_name": customer.name,
                "payment_mode": "UPI",
                "amount": 5000.0,
                "for_description": "Advance EMI Installment",
            }
        )

        stmt_buf = io.BytesIO()
        generate_subscription_statement_pdf(rent_sub, stmt_buf)
        stmt_pdf_bytes = stmt_buf.getvalue()

        brochure_pdf_bytes = build_brochure_pdf(
            brochure_no="BR-2026-001",
            brochure_type="GENERAL_CATALOGUE",
            title="Subidha Furniture Collection",
            products=[{"name": "King Bed", "category": "Beds", "sale_price": "25000.00"}],
            generated_at=timezone.now(),
        )

        fake_quotation = SimpleNamespace(
            quotation_no="QT-2026-001",
            created_at=timezone.now(),
            validity_date=date(2026, 12, 31),
            expected_delivery_date=None,
            quotation_type="MIXED",
            get_quotation_type_display=lambda: "Rent & Direct Sale",
            customer_name=customer.name,
            phone=customer.phone,
            email="",
            location="Asansol",
            address_text="",
            status="DRAFT",
            lines=SimpleNamespace(
                count=lambda: 1,
                all=lambda: [
                    SimpleNamespace(
                        product_snapshot={},
                        product_code="KB-001",
                        product_name="King Bed",
                        description="",
                        plan_type="DIRECT_SALE",
                        get_plan_type_display=lambda: "Direct Sale",
                        quantity=1,
                        unit_price=Decimal("25000.00"),
                        monthly_amount=Decimal("0.00"),
                        tenure_months=None,
                        security_deposit=Decimal("0.00"),
                        discount_amount=Decimal("0.00"),
                        line_total=Decimal("25000.00"),
                        availability_label="",
                    )
                ]
            ),
            subtotal_amount=Decimal("25000.00"),
            discount_amount=Decimal("0.00"),
            delivery_charge=Decimal("0.00"),
            security_deposit_total=Decimal("0.00"),
            total_payable_now=Decimal("25000.00"),
            recurring_monthly_total=Decimal("0.00"),
            grand_total=Decimal("25000.00"),
            terms_text="Standard quotation terms apply.",
        )
        quotation_pdf_bytes = build_brochure_quotation_pdf(quotation=fake_quotation)

        report_resp = build_reports_center_pdf_summary_response(
            report_key="inventory_summary",
            title="Live Stock Summary",
            summary=[{"label": "Total Products", "value": "12"}],
            columns=[{"header": "Product", "key": "name"}],
            rows=[{"name": "King Bed"}],
            filters={},
            actor=admin,
        )
        report_pdf_bytes = report_resp.content

        fake_draw = SimpleNamespace(
            batch=SimpleNamespace(batch_code="B-2026-01"),
            batch_id=1,
            draw_month="2026-12",
            winner_lucky_id=SimpleNamespace(lucky_number="SFEMI-001"),
            winner_lucky_id_id=1,
            waived_emi_count=2,
            waived_amount=Decimal("3000.00"),
            draw_date=timezone.now(),
            committed_hash="abcdef1234567890abcdef1234567890abcdef1234567890",
        )
        cert_pdf_bytes = _render_lucky_draw_certificate(draw=fake_draw, customer=customer)

        expected_tokens = [
            "+919476490946",
            "03414063199",
            "9832000099",
            "UDYAM-WB-19-0012345",
            "19ABCDE1234F1Z5",
            "ABCDE1234F",
            "U31000WB2020PTC123456",
            "TL-2026-991",
            "SA-2026-882",
            "support@subidhafurniture.test",
        ]

        samples = {
            "contract_pdf": contract_pdf_bytes,
            "invoice_pdf": invoice_pdf_bytes,
            "receipt_pdf": receipt_pdf_bytes,
            "statement_pdf": stmt_pdf_bytes,
            "brochure_pdf": brochure_pdf_bytes,
            "quotation_pdf": quotation_pdf_bytes,
            "reports_center_pdf": report_pdf_bytes,
            "benefit_certificate_pdf": cert_pdf_bytes,
        }

        for name, raw in samples.items():
            self.assertTrue(raw.startswith(b"%PDF"), msg=f"{name} did not produce PDF header")
            text = _extract_pdf_text(raw)
            for token in expected_tokens:
                self.assertIn(token, text, msg=f"{name} missing business detail token: {token}")


class PdfThemeStoreAndPrintSettingsTests(TestCase):
    """TDD suite for global PDF Theme Store, Custom Theme, Invoice Settings, and Print Settings."""

    def setUp(self):
        from rest_framework.test import APIClient
        from tests.helpers import create_customer_user

        self.client = APIClient()
        self.admin = create_admin_user(username="theme_admin", phone="9800000001")
        self.customer_user = create_customer_user(username="theme_cust", phone="9800000002")
        BusinessProfile.objects.all().delete()
        from subscriptions.models_document_print_settings import DocumentPrintSettings

        DocumentPrintSettings.objects.all().delete()
        self.profile = BusinessProfile.objects.create(
            legal_name="Subidha Furniture",
            trade_name="Subidha Furniture",
            primary_phone="9476490946",
            primary_email="subidhafurnitureofficial@gmail.com",
            is_active=True,
        )

    def test_theme_catalog_and_custom_hex_resolution(self):
        from subscriptions.services.pdf_branding_service import (
            PDF_THEME_CATALOG,
            resolve_pdf_theme_palette,
        )

        self.assertGreaterEqual(len(PDF_THEME_CATALOG), 8)
        for key in (
            "HERITAGE_IVORY",
            "MODERN_MINIMAL",
            "LUXURY_GOLD",
            "STYLISH_EMERALD",
            "ADVANCED_GST_TALLY",
            "ROYAL_BLUE",
            "FESTIVE_CRIMSON",
            "SIMPLE_MONO",
        ):
            self.assertIn(key, PDF_THEME_CATALOG)

        luxury = resolve_pdf_theme_palette("LUXURY_GOLD")
        self.assertNotEqual(luxury["header_bg"], resolve_pdf_theme_palette("MODERN_MINIMAL")["header_bg"])

        custom = resolve_pdf_theme_palette(
            "CUSTOM",
            {"header_bg": "#123456", "gold": "NOT-A-HEX", "ink": "#111827"},
        )
        self.assertEqual(custom["header_bg"], "#123456")
        self.assertEqual(custom["ink"], "#111827")
        # Invalid hex must safely fall back to Heritage default
        self.assertTrue(custom["gold"].startswith("#"))
        self.assertEqual(len(custom["gold"]), 7)

    def test_save_and_propagate_theme_and_print_settings_globally(self):
        import json

        self.client.force_authenticate(user=self.admin)
        url = "/api/v1/admin/business-profile/?section=document-print-settings"

        patch_resp = self.client.patch(
            url,
            {
                "theme_key": "LUXURY_GOLD",
                "paper_size": "A5",
                "header_style": "CENTERED",
                "page_margin": "NARROW",
                "font_scale": "COMPACT" if False else "SMALL",
                "copy_label": "CUSTOMER COPY",
                "show_bank_details": False,
                "show_receiver_signature": False,
                "show_tax_column": True,
                "show_discount_column": False,
                "show_amount_in_words": True,
                "custom_theme_colors": json.dumps({"accent": "#d4af37"}),
            },
            format="json",
        )
        self.assertEqual(patch_resp.status_code, 200, patch_resp.content)
        self.assertEqual(patch_resp.data["theme_key"], "LUXURY_GOLD")
        self.assertEqual(patch_resp.data["paper_size"], "A5")
        self.assertEqual(patch_resp.data["header_style"], "CENTERED")
        self.assertEqual(patch_resp.data["page_margin"], "NARROW")
        self.assertEqual(patch_resp.data["font_scale"], "SMALL")
        self.assertEqual(patch_resp.data["copy_label"], "CUSTOMER COPY")
        self.assertFalse(patch_resp.data["show_bank_details"])
        self.assertFalse(patch_resp.data["show_receiver_signature"])
        self.assertFalse(patch_resp.data["show_discount_column"])
        self.assertIn("theme_catalog", patch_resp.data)
        self.assertIn("resolved_theme_palette", patch_resp.data)

        branding = get_branding_context()
        self.assertEqual(branding.theme_key, "LUXURY_GOLD")
        self.assertEqual(branding.paper_size, "A5")
        self.assertEqual(branding.header_style, "CENTERED")
        self.assertEqual(branding.copy_label, "CUSTOMER COPY")
        self.assertFalse(branding.show_bank_details)
        self.assertFalse(branding.show_receiver_signature)
        self.assertFalse(branding.show_discount_column)
        self.assertEqual(branding.palette["header_bg"], patch_resp.data["resolved_theme_palette"]["header_bg"])

    def test_themed_pdf_rendering_succeeds_for_all_header_styles(self):
        if importlib.util.find_spec("reportlab") is None:
            self.skipTest("reportlab is not installed in this environment.")
        from io import BytesIO
        from reportlab.lib.pagesizes import A4
        from reportlab.pdfgen import canvas as rl_canvas
        from subscriptions.models_document_print_settings import DocumentPrintSettings
        from subscriptions.services.pdf_branding_service import (
            draw_brand_header_footer,
            draw_modern_signature_block,
            draw_modern_table,
            draw_modern_title_strip,
        )

        settings_obj = DocumentPrintSettings.objects.create(
            business_profile=self.profile,
            business_name="Subidha Furniture",
            theme_key="STYLISH_EMERALD",
            header_style="CENTERED",
            copy_label="CUSTOMER COPY",
            show_receiver_signature=False,
        )
        for style in ("STANDARD", "CENTERED", "MINIMAL_LINE", "SPLIT_BANNER"):
            settings_obj.header_style = style
            settings_obj.save()
            branding = get_branding_context()
            buf = BytesIO()
            c = rl_canvas.Canvas(buf, pagesize=A4)
            w, h = A4
            draw_brand_header_footer(
                canvas=c,
                width=w,
                height=h,
                margin_x=28,
                branding=branding,
                document_no="INV-THEME-01",
                generated_at="29 Dec 2026 14:30",
                doc_badge="TAX INVOICE",
            )
            y = draw_modern_title_strip(c, x=28, y=h - 130, width=w - 56, title="Tax Invoice", status_badge="PAID")
            y = draw_modern_table(
                c,
                x=28,
                y=y,
                width=w - 56,
                headers=["Item", "Qty", "Total"],
                rows=[["Teak Sofa", "1", "Rs 24,000"]],
                col_widths=[260, 80, w - 56 - 340],
                alignments=["L", "R", "R"],
            )
            draw_modern_signature_block(c, x=28, y=y, width=w - 56, branding=branding)
            c.save()
            self.assertTrue(buf.getvalue().startswith(b"%PDF"))

    def test_role_isolation_on_theme_settings(self):
        url = "/api/v1/admin/business-profile/?section=document-print-settings"
        self.assertEqual(self.client.patch(url, {"theme_key": "ROYAL_BLUE"}, format="json").status_code, 401)
        self.client.force_authenticate(user=self.customer_user)
        self.assertEqual(self.client.patch(url, {"theme_key": "ROYAL_BLUE"}, format="json").status_code, 403)
