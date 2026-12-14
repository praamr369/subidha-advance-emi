from __future__ import annotations

import io
import tempfile
from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from PIL import Image
from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import (
    CompensationComponentType,
    CustomerOpeningOutstanding,
    EmployeeAttendance,
    EmployeeProfile,
    EmployeeStatus,
    FinanceAccount,
    SalaryPayment,
    SalarySheet,
    SalarySheetLine,
    Vendor,
)
from accounting.services.document_sequence_service import DocumentType
from accounts.models import StaffIdentity, UserRole
from billing.models import BillingInvoice, DirectSale, DirectSaleLine, DirectSaleStatus
from commissions.services.commission_statement_service import render_commission_statement_pdf
from contracts.services.contract_pdf_service import (
    generate_advance_emi_contract_pdf,
    generate_contract_pdf_for_subscription,
    render_advance_emi_contract_pdf,
)
from contracts.services.document_pdf_service import (
    render_delivery_handover_pdf,
    render_invoice_pdf,
    render_receipt_pdf,
    render_rent_contract_pdf,
    render_rent_lease_receipt_pdf,
    render_security_deposit_pdf,
)
from contracts.services.rent_lease_contract_service import create_rent_contract
from documents.services.pdf_service import (
    generate_contract_pdf,
    generate_invoice_pdf,
    generate_kyc_pdf,
    generate_receipt_pdf,
)
from inventory.models import PurchaseBill, PurchaseOrder, VendorPayment
from payments.models import Payment
from reminders.models import WhatsAppEventType
from reminders.services.whatsapp_outbox_service import TEMPLATES, build_whatsapp_web_link
from subscriptions.models_business_setup import BusinessProfile
from subscriptions.models_document_print_settings import DocumentPrintSettings
from subscriptions.enums import SubscriptionStatus
from subscriptions.models import RentLeaseBillingDemand, RentLeaseDemandType
from tests.helpers import (
    create_admin_user,
    create_batch,
    create_customer_profile,
    create_customer_user,
    create_delivery,
    create_lucky_id,
    create_partner_user,
    create_product,
    create_subscription,
    create_user,
    ensure_document_numbering_profile_for_date,
    ensure_test_accounting_posting_prerequisites,
)


def _make_png_upload(name: str, color: tuple[int, int, int, int]) -> SimpleUploadedFile:
    buf = io.BytesIO()
    Image.new("RGBA", (180, 72), color=color).save(buf, format="PNG")
    return SimpleUploadedFile(name, buf.getvalue(), content_type="image/png")


class ModernBrandedPdfAndWhatsAppPartyHubTests(APITestCase):
    def setUp(self):
        super().setUp()
        cache.clear()
        self._tmp_media = tempfile.TemporaryDirectory()
        self._media_override = override_settings(MEDIA_ROOT=self._tmp_media.name)
        self._media_override.enable()

        self.admin = create_admin_user(username="modern_pdf_admin", phone="9388000001")
        ensure_test_accounting_posting_prerequisites(date(2026, 12, 1), performed_by=self.admin)

        BusinessProfile.objects.all().delete()
        DocumentPrintSettings.objects.all().delete()
        self.biz = BusinessProfile.objects.create(
            legal_name="Subidha Furniture Pvt Ltd",
            trade_name="Subidha Furniture",
            primary_phone="+919476490946",
            primary_email="support@subidhafurniture.test",
            gstin="19ABCDE1234F1Z5",
            pan_number="ABCDE1234F",
            is_active=True,
        )
        self.print_settings = DocumentPrintSettings.objects.create(
            business_profile=self.biz,
            business_name="Subidha Furniture",
            business_logo=_make_png_upload("logo.png", (84, 51, 16, 255)),
            authorized_signature=_make_png_upload("auth_sig.png", (20, 40, 100, 230)),
            authorized_signatory_label="Authorised Signatory · MD",
            show_logo=True,
            show_watermark=True,
            is_active=True,
        )
        cache.clear()

        self.partner = create_partner_user(username="wa_partner_hub", phone="9832111222")
        self.cust_user = create_customer_user(username="wa_cust_user", phone="9832000111", email="cust@test.local")
        self.customer = create_customer_profile(
            user=self.cust_user,
            name="Mantu Badyakar",
            phone="9832000111",
        )
        self.customer.created_by_partner_user = self.partner
        self.customer.profile_photo = _make_png_upload("cust_photo.png", (40, 100, 140, 255))
        self.customer.signature = _make_png_upload("cust_sig.png", (15, 15, 85, 230))
        self.customer.save()

        self.product = create_product(
            name="Sheet Wardrobe",
            product_code="SW-100",
            base_price=Decimal("13500.00"),
        )
        self.product.is_rent_enabled = True
        self.product.is_emi_enabled = True
        self.product.save(update_fields=["is_rent_enabled", "is_emi_enabled"])

    def tearDown(self):
        cache.clear()
        self._media_override.disable()
        self._tmp_media.cleanup()
        super().tearDown()

    def test_all_modern_pdfs_render_with_logo_watermark_and_authorized_signature(self):
        # 1. Documents Platypus PDFs
        inv_bytes = generate_invoice_pdf({
            "ref_no": "INV-2026-001",
            "date": "2026-12-13",
            "customer_name": "Mantu Badyakar",
            "customer_address": "Dhadka, Asansol",
            "items": [{"description": "Sheet Wardrobe", "qty": 1, "rate": 13500.0, "amount": 13500.0}],
            "total": 13500.0,
            "tax": 0.0,
            "grand_total": 13500.0,
        })
        self.assertTrue(inv_bytes.startswith(b"%PDF"))
        self.assertTrue(generate_receipt_pdf({"ref_no": "RCT-001", "date": "2026-12-13", "customer_name": "Mantu", "amount": 1500.0}).startswith(b"%PDF"))
        self.assertTrue(generate_contract_pdf({"ref_no": "CON-001", "date": "2026-12-13", "clauses": ["Pay on time."]}).startswith(b"%PDF"))
        self.assertTrue(generate_kyc_pdf({"ref_no": "KYC-001", "date": "2026-12-13", "full_name": "Mantu"}).startswith(b"%PDF"))

        # 2. Rent & Advance EMI Contract PDFs + Security Deposit & Receipt PDFs
        rent_sub = create_rent_contract(
            customer=self.customer,
            product=self.product,
            tenure_months=6,
            start_date=date(2026, 12, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        self.assertTrue(generate_contract_pdf_for_subscription(subscription=rent_sub, performed_by=self.admin).file.name)
        self.assertTrue(render_rent_contract_pdf(contract=rent_sub.rent_profile).startswith(b"%PDF"))

        demand = RentLeaseBillingDemand.objects.filter(
            subscription=rent_sub,
            demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
        ).first()
        self.assertIsNotNone(demand)
        self.assertTrue(render_security_deposit_pdf(deposit_or_contract=demand).startswith(b"%PDF"))

        fake_tx = SimpleNamespace(
            id=99,
            subscription=rent_sub,
            customer=self.customer,
            transaction_number="DEP-2026-099",
            transaction_date=date(2026, 12, 13),
            amount=Decimal("2700.00"),
            payment_method="UPI",
            external_reference_no="UTR123456",
            metadata={"payment_method": "UPI"},
        )
        self.assertTrue(render_rent_lease_receipt_pdf(transaction=fake_tx, kind="deposit").startswith(b"%PDF"))

        batch = create_batch(batch_code="DEC2026", duration_months=12, total_slots=100)
        lucky = create_lucky_id(batch=batch, lucky_number=7)
        emi_sub = create_subscription(
            customer=self.customer,
            product=self.product,
            batch=batch,
            lucky_id=lucky,
            tenure_months=12,
            monthly_amount=Decimal("1125.00"),
            status=SubscriptionStatus.ACTIVE,
        )
        self.assertTrue(generate_advance_emi_contract_pdf(subscription=emi_sub, performed_by=self.admin).file.name)
        self.assertTrue(render_advance_emi_contract_pdf(subscription=emi_sub).startswith(b"%PDF"))

        dlv = create_delivery(
            subscription=emi_sub,
            receiver_name="Mantu Receiver",
            receiver_phone="9832000100",
            delivery_address_snapshot="Asansol, West Bengal",
            created_by=self.admin,
        )
        self.assertTrue(render_delivery_handover_pdf(delivery=dlv).startswith(b"%PDF"))

        # 3. Commission statement PDF
        comm_pdf = render_commission_statement_pdf({
            "filters": {"partner_label": "wa_partner_hub", "status": "ALL", "date_from": "", "date_to": ""},
            "summary": {"total_commission": "500.00", "pending_commission": "500.00", "settled_commission": "0.00", "reversed_commission": "0.00"},
            "row_count": 1,
            "rows": [{
                "commission_id": 1,
                "partner_username": "wa_partner_hub",
                "payment_reference_no": "PAY-1",
                "payment_id": 1,
                "subscription_number": "SUB-1",
                "amount": "500.00",
                "status": "PENDING",
                "payout_batch_code": "",
            }],
        })
        self.assertTrue(comm_pdf.startswith(b"%PDF"))

    def test_staff_profile_agreement_salary_slip_and_receipt_pdfs_and_endpoints(self):
        emp = EmployeeProfile.objects.create(
            name="Rohan Verma",
            phone="9832444555",
            designation="Master Carpenter",
            department="Production",
            joining_date=date(2026, 1, 10),
            base_salary=Decimal("18000.00"),
            is_active=True,
            employment_status=EmployeeStatus.ACTIVE,
            profile_photo=_make_png_upload("emp_photo.png", (70, 90, 120, 255)),
            signature=_make_png_upload("emp_sig.png", (10, 60, 40, 220)),
        )
        other_emp = EmployeeProfile.objects.create(
            name="Other Staff",
            phone="9832444556",
            designation="Helper",
            department="Warehouse",
            joining_date=date(2026, 2, 1),
            base_salary=Decimal("11000.00"),
            is_active=True,
            employment_status=EmployeeStatus.ACTIVE,
        )
        staff_user = create_user(username="rohan_staff", role=UserRole.STAFF, phone="9832444555")
        StaffIdentity.objects.create(user=staff_user, employee=emp, login_enabled=True)
        other_user = create_user(username="other_staff", role=UserRole.STAFF, phone="9832444556")
        StaffIdentity.objects.create(user=other_user, employee=other_emp, login_enabled=True)

        sheet = SalarySheet.objects.create(
            employee=emp,
            year=2026,
            month=12,
            gross_amount=Decimal("18000.00"),
            deductions_amount=Decimal("500.00"),
            net_amount=Decimal("17500.00"),
        )
        SalarySheetLine.objects.create(
            salary_sheet=sheet,
            component_name="Basic Salary",
            component_type=CompensationComponentType.EARNING,
            amount=Decimal("18000.00"),
        )
        fa = FinanceAccount.objects.filter(is_active=True).first()
        sp = SalaryPayment.objects.create(
            salary_sheet=sheet,
            payment_date=date(2026, 12, 10),
            amount=Decimal("10000.00"),
            finance_account=fa,
            reference_no="UTR-SAL-1001",
        )

        self.client.force_authenticate(user=self.admin)
        for url in (
            f"/api/v1/admin/hr/staff/{emp.id}/profile-pdf/",
            f"/api/v1/admin/hr/staff/{emp.id}/salary-agreement-pdf/",
            f"/api/v1/admin/hr/payroll/{sheet.id}/payslip-pdf/",
            f"/api/v1/admin/hr/salary-payments/{sp.id}/receipt-pdf/",
        ):
            res = self.client.get(url)
            self.assertEqual(res.status_code, status.HTTP_200_OK, url)
            self.assertEqual(res["Content-Type"], "application/pdf")
            self.assertTrue(res.content.startswith(b"%PDF"), url)

        # Owner-scoped staff portal payslip PDF
        self.client.force_authenticate(user=staff_user)
        own_pdf = self.client.get(f"/api/v1/staff/payslips/{sheet.id}/pdf/")
        self.assertEqual(own_pdf.status_code, status.HTTP_200_OK)
        self.assertTrue(own_pdf.content.startswith(b"%PDF"))

        # Other staff user must receive 404 (cannot view someone else's payslip PDF)
        self.client.force_authenticate(user=other_user)
        denied = self.client.get(f"/api/v1/staff/payslips/{sheet.id}/pdf/")
        self.assertEqual(denied.status_code, status.HTTP_404_NOT_FOUND)

    def test_whatsapp_web_link_sfemi_terminology_and_universal_party_hub_apis(self):
        # 1. Verify canonical WhatsApp Web deep-link & strict SFEMI wording
        link = build_whatsapp_web_link("919832000111", "Hello SFEMI")
        self.assertTrue(link.startswith("https://web.whatsapp.com/send?phone=919832000111"))

        for value, label in WhatsAppEventType.choices:
            combined = f"{value} {label} {TEMPLATES.get(value, '')}".lower()
            self.assertNotIn("lucky plan", combined)
            self.assertNotIn("lucky draw", combined)
            self.assertNotIn("lucky id", combined)

        # 2. Snapshot walk-in customer + legacy customer + vendor + partner + staff fixtures
        ds_series = ensure_document_numbering_profile_for_date(
            DocumentType.DIRECT_SALE, date(2026, 12, 1), performed_by=self.admin
        )
        walkin_sale = DirectSale.objects.create(
            sale_no="DS-WALKIN-777",
            sale_date=date(2026, 12, 12),
            financial_year=ds_series.financial_year,
            doc_series=ds_series,
            customer=None,
            status=DirectSaleStatus.INVOICED,
            subtotal=Decimal("8500.00"),
            taxable_total=Decimal("8500.00"),
            grand_total=Decimal("8500.00"),
            received_total=Decimal("5000.00"),
            balance_total=Decimal("3500.00"),
            customer_name_snapshot="Bikram Snap Walkin",
            customer_phone_snapshot="9832999888",
        )
        DirectSaleLine.objects.create(
            direct_sale=walkin_sale,
            product=self.product,
            description="Walkin Table",
            quantity=Decimal("1.000"),
            unit_price=Decimal("8500.00"),
            taxable_value=Decimal("8500.00"),
            line_total=Decimal("8500.00"),
        )
        CustomerOpeningOutstanding.objects.create(
            customer=None,
            customer_name="Legacy Hari",
            phone="9832777666",
            outstanding_amount=Decimal("4200.00"),
            collected_amount=Decimal("200.00"),
            entry_date=date(2026, 1, 1),
        )
        vendor = Vendor.objects.create(name="Royal Timber Suppliers", phone="9832666555", vendor_code="VND-TIM-1")
        PurchaseBill.objects.create(
            bill_no="PB-2026-101",
            bill_date=date(2026, 12, 5),
            vendor=vendor,
            subtotal=Decimal("22000.00"),
            tax_total=Decimal("0.00"),
            grand_total=Decimal("22000.00"),
        )
        fa = FinanceAccount.objects.filter(is_active=True).first()
        VendorPayment.objects.create(
            payment_no="VP-2026-201",
            payment_date=date(2026, 12, 6),
            vendor=vendor,
            amount=Decimal("10000.00"),
            finance_account=fa,
            reference_no="NEFT-V-88",
        )
        batch = create_batch(batch_code="WA2026", duration_months=12, total_slots=100)
        wa_lucky = create_lucky_id(batch=batch, lucky_number=8)
        sub = create_subscription(
            customer=self.customer,
            product=self.product,
            batch=batch,
            lucky_id=wa_lucky,
            partner=self.partner,
            tenure_months=12,
            monthly_amount=Decimal("1200.00"),
            status=SubscriptionStatus.ACTIVE,
        )
        Payment.objects.create(
            subscription=sub,
            customer=self.customer,
            amount=Decimal("1200.00"),
            payment_date=date(2026, 12, 11),
            method="CASH",
            reference_no="PAY-PRT-9",
        )

        self.client.force_authenticate(user=self.admin)

        # Party search tests (Walk-in Snapshot, Legacy, Vendor, Partner)
        snap_res = self.client.get("/api/v1/reminders/whatsapp/party-search/", {"role": "CUSTOMER", "q": "Bikram"})
        self.assertEqual(snap_res.status_code, 200)
        self.assertTrue(any(r["source_kind"] == "SNAPSHOT_CUSTOMER" and r["phone"] == "9832999888" for r in snap_res.data["results"]))

        leg_res = self.client.get("/api/v1/reminders/whatsapp/party-search/", {"role": "CUSTOMER", "q": "Legacy Hari"})
        self.assertEqual(leg_res.status_code, 200)
        self.assertTrue(any(r["source_kind"] == "LEGACY_CUSTOMER" for r in leg_res.data["results"]))

        vnd_res = self.client.get("/api/v1/reminders/whatsapp/party-search/", {"role": "VENDOR", "q": "Royal Timber"})
        self.assertEqual(vnd_res.status_code, 200)
        self.assertEqual(len(vnd_res.data["results"]), 1)

        prt_res = self.client.get("/api/v1/reminders/whatsapp/party-search/", {"role": "PARTNER", "q": "wa_partner_hub"})
        self.assertEqual(prt_res.status_code, 200)
        self.assertEqual(prt_res.data["results"][0]["customer_count"], 1)

        # Party documents tests (Snapshot walk-in vs Registered DirectSale, Partner, Vendor)
        snap_docs = self.client.get(
            "/api/v1/reminders/whatsapp/party-documents/",
            {"role": "CUSTOMER", "phone": "9832999888", "name": "Bikram Snap Walkin", "origin": "https://subidha.example"},
        )
        self.assertEqual(snap_docs.status_code, 200)
        self.assertFalse(snap_docs.data["is_registered"])
        walkin_bill = next(b for b in snap_docs.data["bills_invoices"] if b["document_no"] == "DS-WALKIN-777")
        self.assertEqual(walkin_bill["doc_url"], "")
        self.assertFalse(walkin_bill["is_registered"])
        self.assertIn("Walkin Table", walkin_bill["items_summary"])
        self.assertEqual(walkin_bill["pdf_api_path"], f"/billing/direct-sales/{walkin_sale.id}/pdf/")

        ds_pdf_res = self.client.get(f"/api/v1/billing/direct-sales/{walkin_sale.id}/pdf/")
        self.assertEqual(ds_pdf_res.status_code, 200)
        self.assertEqual(ds_pdf_res["Content-Type"], "application/pdf")
        self.assertTrue(ds_pdf_res.content.startswith(b"%PDF"))

        reg_sale = DirectSale.objects.create(
            sale_no="DS-REG-888",
            sale_date=date(2026, 12, 12),
            financial_year=ds_series.financial_year,
            doc_series=ds_series,
            customer=self.customer,
            status=DirectSaleStatus.INVOICED,
            subtotal=Decimal("9500.00"),
            taxable_total=Decimal("9500.00"),
            grand_total=Decimal("9500.00"),
            received_total=Decimal("9500.00"),
            balance_total=Decimal("0.00"),
            customer_name_snapshot=self.customer.name,
            customer_phone_snapshot=self.customer.phone,
        )
        reg_docs = self.client.get(
            "/api/v1/reminders/whatsapp/party-documents/",
            {"role": "CUSTOMER", "party_id": self.customer.id, "origin": "https://subidha.example"},
        )
        self.assertEqual(reg_docs.status_code, 200)
        self.assertTrue(reg_docs.data["is_registered"])
        reg_bill = next(b for b in reg_docs.data["bills_invoices"] if b["document_no"] == "DS-REG-888")
        self.assertEqual(reg_bill["doc_url"], f"https://subidha.example/customer/direct-sales/{reg_sale.id}")
        self.assertTrue(reg_bill["is_registered"])

        prt_docs = self.client.get(
            "/api/v1/reminders/whatsapp/party-documents/",
            {"role": "PARTNER", "party_id": self.partner.id},
        )
        self.assertEqual(prt_docs.status_code, 200)
        self.assertEqual(prt_docs.data["customer_count"], 1)
        self.assertTrue(any(p["receipt"] == "PAY-PRT-9" for p in prt_docs.data["partner_customer_payments"]))

        vnd_docs = self.client.get(
            "/api/v1/reminders/whatsapp/party-documents/",
            {"role": "VENDOR", "party_id": vendor.id},
        )
        self.assertEqual(vnd_docs.status_code, 200)
        self.assertTrue(any(b["bill_no"] == "PB-2026-101" for b in vnd_docs.data["vendor_bills"]))

        # Compose using walk-in BILL_INVOICE (must NOT contain /products or View Invoice link)
        walkin_compose = self.client.post(
            "/api/v1/reminders/whatsapp/compose/",
            {
                "phone": "9832999888",
                "name": "Bikram Snap Walkin",
                "event_type": WhatsAppEventType.BILL_INVOICE,
                "ref": "DS-WALKIN-777",
                "date": "2026-12-12",
                "amount": "8500.00",
                "paid_amount": "5000.00",
                "balance": "3500.00",
                "items_summary": "Walkin Table x1",
                "doc_url": "",
            },
            format="json",
        )
        self.assertEqual(walkin_compose.status_code, 201, walkin_compose.data)
        self.assertNotIn("/products", walkin_compose.data["body"])
        self.assertNotIn("View Invoice:", walkin_compose.data["body"])
        self.assertIn("Walkin Table x1", walkin_compose.data["body"])

        # Compose using new premade event types
        compose_res = self.client.post(
            "/api/v1/reminders/whatsapp/compose/",
            {
                "phone": "9832999888",
                "name": "Bikram Snap Walkin",
                "event_type": WhatsAppEventType.CUSTOMER_WELCOME,
                "username": "bikram99",
                "password_hint": "Use OTP",
                "portal_url": "https://subidha.example/login",
                "ref": "CUST-SNAP-1",
            },
            format="json",
        )
        self.assertEqual(compose_res.status_code, 201, compose_res.data)
        self.assertIn("web.whatsapp.com/send?", compose_res.data["web_link"])
        self.assertIn("bikram99", compose_res.data["body"])
