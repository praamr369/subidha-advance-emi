"""Click-to-send WhatsApp outbox and the catalogue feed.

Nothing here sends a WhatsApp message: wa.me links only pre-fill a chat. What
these tests pin is that the right message is prepared for the right person, that
preparing it can never break the event that triggered it, and that staff actions
move a message through QUEUED -> OPENED -> SENT (or SKIPPED) exactly once.
"""
from __future__ import annotations

import csv
import io
from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock
from urllib.parse import unquote

from django.core import mail
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework.test import APITestCase

from accounting.models import EmployeeProfile, EmployeeStatus, Vendor
from accounts.models import StaffIdentity, UserRole
from billing.models import DirectSale, DirectSaleLine, DirectSaleStatus
from tests.helpers import (
    create_admin_user,
    create_batch,
    create_customer_profile,
    create_customer_user,
    create_lucky_id,
    create_partner_user,
    create_product,
    create_subscription,
    create_user,
    ensure_document_numbering_profile_for_date,
)
from contracts.services.rent_lease_billing_service import generate_monthly_demands_for_subscription
from contracts.services.rent_lease_contract_service import create_rent_contract
from payments.models import Emi, EmiStatus
from reminders.models import WhatsAppEventType, WhatsAppMessage, WhatsAppMessageStatus
from reminders.services.whatsapp_outbox_service import (
    mark_sent,
    normalize_phone_e164,
    open_message,
    queue_delivery_update,
    queue_draw_winner,
    queue_payment_receipt,
    queue_whatsapp_message,
    render_message,
    skip_message,
)
from subscriptions.models import AuditLog, Product
from subscriptions.models_email_smtp_settings import EmailSMTPSettings
from accounting.services.document_sequence_service import DocumentType


class PhoneAndTemplateTests(TestCase):
    def test_ten_digit_number_gets_india_prefix(self):
        self.assertEqual(normalize_phone_e164("98765 43210"), "919876543210")

    def test_leading_zero_trunk_prefix_is_replaced(self):
        self.assertEqual(normalize_phone_e164("09876543210"), "919876543210")

    def test_international_number_is_kept(self):
        self.assertEqual(normalize_phone_e164("+91 98765-43210"), "919876543210")

    def test_unknown_placeholder_renders_dash_not_error(self):
        body = render_message(WhatsAppEventType.PAYMENT_RECEIPT, {"name": "Asha"})
        self.assertIn("Dear Asha", body)
        self.assertIn("—", body)


class QueueTests(TestCase):
    def setUp(self):
        self.customer = create_customer_profile(name="Asha Roy", phone="9800011111")

    def test_queue_creates_prefilled_message(self):
        message = queue_whatsapp_message(
            event_type=WhatsAppEventType.KYC_VERIFIED, customer=self.customer
        )
        self.assertIsNotNone(message)
        self.assertEqual(message.status, WhatsAppMessageStatus.QUEUED)
        self.assertEqual(message.phone_e164, "919800011111")
        self.assertIn("Asha Roy", message.body)

    def test_no_phone_returns_none_instead_of_raising(self):
        # create_customer_profile's default login user is always "customer_test",
        # which setUp already used, so give this customer its own user. Then blank
        # the number, since the helper also needs a phone for that user.
        no_phone = create_customer_profile(
            user=create_customer_user(username="wa_no_phone", phone="9800099999"),
            name="No Phone",
            phone="9800099999",
        )
        type(no_phone).objects.filter(pk=no_phone.pk).update(phone="")
        no_phone.refresh_from_db()
        self.assertIsNone(
            queue_whatsapp_message(event_type=WhatsAppEventType.KYC_VERIFIED, customer=no_phone)
        )

    def test_dedupe_key_prevents_duplicates(self):
        first = queue_whatsapp_message(
            event_type=WhatsAppEventType.KYC_VERIFIED, customer=self.customer, dedupe_key="k1"
        )
        second = queue_whatsapp_message(
            event_type=WhatsAppEventType.KYC_VERIFIED, customer=self.customer, dedupe_key="k1"
        )
        self.assertEqual(first.pk, second.pk)
        self.assertEqual(WhatsAppMessage.objects.count(), 1)

    def test_payment_receipt_includes_amount_and_reference(self):
        payment = SimpleNamespace(
            pk=501,
            amount=Decimal("2333.33"),
            payment_date=date(2026, 9, 9),
            reference_no="UPI-77",
            customer=self.customer,
            subscription=None,
        )
        message = queue_payment_receipt(payment)
        self.assertIn("2,333.33", message.body)
        self.assertIn("UPI-77", message.body)
        self.assertEqual(message.source_model, "Payment")
        # A retried collection must not queue a second receipt.
        self.assertEqual(queue_payment_receipt(payment).pk, message.pk)


class EventHookTests(TestCase):
    def setUp(self):
        self.admin = create_admin_user(username="wa_hook_admin", phone="9381700011")
        self.customer = create_customer_profile(name="Rent Customer", phone="9800022222")
        self.product = create_product(
            name="Teak Bed", product_code="WA-BED-1", base_price=Decimal("21000.00")
        )
        Product.objects.filter(pk=self.product.pk).update(is_rent_enabled=True)
        self.product.refresh_from_db()
        self.subscription = create_rent_contract(
            customer=self.customer,
            product=self.product,
            tenure_months=9,
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
            save_as_draft=True,
        )

    def _delivery(self, status, pk=1):
        return SimpleNamespace(
            pk=pk, status=status, subscription=self.subscription, scheduled_date=date(2026, 9, 12)
        )

    def test_each_delivery_status_maps_to_its_own_message(self):
        expected = {
            "SCHEDULED": WhatsAppEventType.DELIVERY_SCHEDULED,
            "OUT_FOR_DELIVERY": WhatsAppEventType.OUT_FOR_DELIVERY,
            "DELIVERED": WhatsAppEventType.DELIVERED,
            "RETURNED": WhatsAppEventType.HANDOVER_RETURNED,
        }
        for status, event_type in expected.items():
            message = queue_delivery_update(self._delivery(status))
            self.assertEqual(message.event_type, event_type, status)
            self.assertIn("Teak Bed", message.body)

    def test_intermediate_status_queues_nothing(self):
        self.assertIsNone(queue_delivery_update(self._delivery("DISPATCHED")))

    def test_rent_contract_is_described_as_rent_not_emi(self):
        message = queue_whatsapp_message(
            event_type=WhatsAppEventType.CONTRACT_ACTIVATED, subscription=self.subscription
        )
        self.assertIn("rent contract", message.body)
        self.assertNotIn("Advance EMI", message.body)

    def test_draw_winner_message(self):
        message = queue_draw_winner(subscription=self.subscription, draw_month=3)
        self.assertIn("month 3", message.body)
        self.assertEqual(queue_draw_winner(subscription=self.subscription, draw_month=3).pk, message.pk)


class StaffActionTests(TestCase):
    def setUp(self):
        self.admin = create_admin_user(username="wa_act_admin", phone="9381700012")
        customer = create_customer_profile(name="Action Customer", phone="9800033333")
        self.message = queue_whatsapp_message(
            event_type=WhatsAppEventType.KYC_VERIFIED, customer=customer
        )

    def test_open_returns_wa_me_link_with_prefilled_text(self):
        result = open_message(message=self.message, performed_by=self.admin)
        self.assertTrue(result["link"].startswith("https://wa.me/919800033333?text="))
        self.assertIn("Action Customer", unquote(result["link"]))
        self.message.refresh_from_db()
        self.assertEqual(self.message.status, WhatsAppMessageStatus.OPENED)
        self.assertEqual(self.message.opened_by, self.admin)

    def test_mark_sent_records_who_and_when(self):
        mark_sent(message=self.message, performed_by=self.admin)
        self.message.refresh_from_db()
        self.assertEqual(self.message.status, WhatsAppMessageStatus.SENT)
        self.assertIsNotNone(self.message.sent_at)
        self.assertEqual(self.message.sent_by, self.admin)

    def test_sent_message_cannot_be_skipped(self):
        mark_sent(message=self.message, performed_by=self.admin)
        with self.assertRaises(ValueError):
            skip_message(message=self.message, performed_by=self.admin, reason="late")

    def test_skipped_message_cannot_be_opened(self):
        skip_message(message=self.message, performed_by=self.admin, reason="duplicate")
        with self.assertRaises(ValueError):
            open_message(message=self.message, performed_by=self.admin)


class OutboxApiTests(APITestCase):
    base = "/api/v1/reminders/whatsapp/"

    def setUp(self):
        self.admin = create_admin_user(username="wa_outbox_admin", phone="9381700013")
        self.partner = create_partner_user(username="wa_outbox_partner", phone="9381700014")
        self.customer = create_customer_profile(name="API Customer", phone="9800044444")
        self.message = queue_whatsapp_message(
            event_type=WhatsAppEventType.KYC_VERIFIED, customer=self.customer
        )

    def test_admin_lists_pending_messages(self):
        self.client.force_authenticate(user=self.admin)
        response = self.client.get(self.base, {"status": "PENDING"})
        self.assertEqual(response.status_code, 200)
        rows = response.data["results"] if isinstance(response.data, dict) else response.data
        self.assertEqual([row["id"] for row in rows], [self.message.pk])

    def test_whatsapp_path_is_not_swallowed_by_reminder_router(self):
        """The reminder router is mounted at "" and would read "whatsapp" as a pk."""
        self.client.force_authenticate(user=self.admin)
        self.assertEqual(self.client.get(f"{self.base}summary/").status_code, 200)

    def test_open_then_mark_sent_flow(self):
        self.client.force_authenticate(user=self.admin)
        opened = self.client.post(f"{self.base}{self.message.pk}/open/")
        self.assertEqual(opened.status_code, 200)
        self.assertIn("wa.me/919800044444", opened.data["link"])
        sent = self.client.post(f"{self.base}{self.message.pk}/mark-sent/")
        self.assertEqual(sent.status_code, 200)
        self.assertEqual(sent.data["status"], "SENT")

    def test_compose_queues_custom_text(self):
        self.client.force_authenticate(user=self.admin)
        response = self.client.post(
            f"{self.base}compose/",
            {"customer": self.customer.pk, "text": "Your sofa cover is ready."},
            format="json",
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["body"], "Your sofa cover is ready.")

    def test_partner_cannot_access_outbox(self):
        self.client.force_authenticate(user=self.partner)
        self.assertEqual(self.client.get(self.base).status_code, 403)


class CatalogFeedTests(APITestCase):
    url = "/api/v1/public/catalog/whatsapp-feed.csv"

    def setUp(self):
        self.product = create_product(
            name="Oak Wardrobe", product_code="FEED-WR-1", base_price=Decimal("32000.00")
        )

    def _rows(self, response):
        return list(csv.DictReader(io.StringIO(response.content.decode("utf-8"))))

    def test_feed_is_public_csv_with_meta_columns(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/csv", response["Content-Type"])
        header = response.content.decode("utf-8").splitlines()[0]
        self.assertEqual(
            header, "id,title,description,availability,condition,price,link,image_link,brand"
        )

    def test_product_without_image_is_left_out(self):
        rows = self._rows(self.client.get(self.url))
        self.assertNotIn("FEED-WR-1", [row["id"] for row in rows])

    def test_product_with_image_is_listed_with_inr_price_and_absolute_links(self):
        with mock.patch(
            "api.v1.views.whatsapp_catalog.PublicProductSerializer.get_image",
            return_value="/media/products/oak.jpg",
        ):
            rows = self._rows(self.client.get(self.url))
        row = next(r for r in rows if r["id"] == "FEED-WR-1")
        self.assertEqual(row["price"], "32000.00 INR")
        self.assertTrue(row["image_link"].startswith("http"))
        self.assertTrue(row["link"].endswith("/products/FEED-WR-1"))


class HybridGmailCommunicatorTests(APITestCase):
    base = "/api/v1/reminders/whatsapp/"

    def setUp(self):
        mail.outbox.clear()
        self.admin = create_admin_user(username="hybrid_mail_admin", phone="9382700001")
        self.partner = create_partner_user(
            username="hybrid_mail_partner",
            phone="9382700002",
            email="partner.subidha@gmail.com",
        )
        self.cust_user = create_customer_user(
            username="hybrid_mail_cust",
            phone="9800055555",
            email="buyer.subidha@gmail.com",
        )
        self.customer = create_customer_profile(
            user=self.cust_user,
            name="Asha Buyer",
            phone="9800055555",
        )
        self.product = create_product(
            name="Sal Wood Wardrobe",
            product_code="HYB-WR-1",
            base_price=Decimal("24000.00"),
        )
        Product.objects.filter(pk=self.product.pk).update(is_rent_enabled=True, is_emi_enabled=True)
        self.product.refresh_from_db()

    def _enable_smtp(self):
        EmailSMTPSettings.objects.all().delete()
        s = EmailSMTPSettings(
            smtp_host="smtp.gmail.com",
            smtp_port=587,
            use_tls=True,
            use_ssl=False,
            smtp_username="subidha.store@gmail.com",
            from_email="subidha.store@gmail.com",
            from_name="Subidha Furniture",
            is_enabled=True,
            is_active=True,
        )
        s.set_app_password("abcd efgh ijkl mnop")
        s.save()
        return s

    def test_email_status_enforces_roles_and_hides_secrets(self):
        anon = self.client.get(f"{self.base}email-status/")
        self.assertEqual(anon.status_code, 401)

        self.client.force_authenticate(user=self.cust_user)
        cust_res = self.client.get(f"{self.base}email-status/")
        self.assertEqual(cust_res.status_code, 403)

        self.client.force_authenticate(user=self.partner)
        partner_res = self.client.get(f"{self.base}email-status/")
        self.assertEqual(partner_res.status_code, 403)

        self.client.force_authenticate(user=self.admin)
        disabled = self.client.get(f"{self.base}email-status/")
        self.assertEqual(disabled.status_code, 200)
        self.assertFalse(disabled.data["enabled"])

        self._enable_smtp()
        enabled = self.client.get(f"{self.base}email-status/")
        self.assertEqual(enabled.status_code, 200)
        self.assertTrue(enabled.data["enabled"])
        self.assertTrue(enabled.data["configured"])
        self.assertEqual(enabled.data["from_email"], "subidha.store@gmail.com")
        self.assertEqual(enabled.data["smtp_host"], "smtp.gmail.com")
        raw_blob = str(enabled.data).lower()
        self.assertNotIn("password", raw_blob)
        self.assertNotIn("abcd efgh", raw_blob)

    def test_send_email_requires_enabled_smtp_and_valid_inputs(self):
        self.client.force_authenticate(user=self.admin)
        res = self.client.post(
            f"{self.base}send-email/",
            {"email": "walkin@gmail.com", "text": "Hello customer"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data.get("code"), "SMTP_NOT_ENABLED")

        self._enable_smtp()
        bad_email = self.client.post(
            f"{self.base}send-email/",
            {"email": "not-an-email", "text": "Hello customer"},
            format="json",
        )
        self.assertEqual(bad_email.status_code, 400)

        empty_text = self.client.post(
            f"{self.base}send-email/",
            {"email": "walkin@gmail.com", "text": "   "},
            format="json",
        )
        self.assertEqual(empty_text.status_code, 400)

    def test_send_direct_sale_invoice_email_attaches_real_pdf_and_logs_audit(self):
        self._enable_smtp()
        ds_series = ensure_document_numbering_profile_for_date(
            DocumentType.DIRECT_SALE, date(2026, 12, 1), performed_by=self.admin
        )
        sale = DirectSale.objects.create(
            sale_no="DS-HYB-001",
            sale_date=date(2026, 12, 15),
            financial_year=ds_series.financial_year,
            doc_series=ds_series,
            customer=None,
            status=DirectSaleStatus.INVOICED,
            subtotal=Decimal("10000.00"),
            taxable_total=Decimal("10000.00"),
            grand_total=Decimal("10000.00"),
            received_total=Decimal("4000.00"),
            balance_total=Decimal("6000.00"),
            customer_name_snapshot="Walkin Mail Buyer",
            customer_phone_snapshot="9800088877",
        )
        DirectSaleLine.objects.create(
            direct_sale=sale,
            product=self.product,
            description="Sal Wood Wardrobe",
            quantity=Decimal("1.000"),
            unit_price=Decimal("10000.00"),
            taxable_value=Decimal("10000.00"),
            line_total=Decimal("10000.00"),
        )

        self.client.force_authenticate(user=self.admin)
        res = self.client.post(
            f"{self.base}send-email/",
            {
                "email": "walkin.buyer@gmail.com",
                "name": "Walkin Mail Buyer",
                "phone": "9800088877",
                "event_type": "BILL_INVOICE",
                "ref": "DS-HYB-001",
                "text": "Dear Walkin Mail Buyer, <script>alert(1)</script> invoice attached.",
                "pdf_api_path": f"/billing/direct-sales/{sale.id}/pdf/",
                "pdf_filename": "invoice-DS-HYB-001.pdf",
                "attach_pdf": True,
                "also_queue_whatsapp": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["email_sent"])
        self.assertEqual(res.data["attached_files"], ["invoice-DS-HYB-001.pdf"])
        self.assertIsNotNone(res.data["whatsapp_message"])
        self.assertIn("wa.me/919800088877", res.data["whatsapp_message"]["wa_link"])
        self.assertIn("web.whatsapp.com/send", res.data["whatsapp_message"]["web_link"])

        self.assertEqual(len(mail.outbox), 1)
        sent = mail.outbox[0]
        self.assertEqual(sent.to, ["walkin.buyer@gmail.com"])
        self.assertIn("DS-HYB-001", sent.subject)
        self.assertEqual(len(sent.attachments), 1)
        fname, content, mime = sent.attachments[0]
        self.assertEqual(fname, "invoice-DS-HYB-001.pdf")
        self.assertEqual(mime, "application/pdf")
        self.assertTrue(content.startswith(b"%PDF-"))
        html_alt = next(body for body, ct in sent.alternatives if ct == "text/html")
        self.assertNotIn("<script>", html_alt)
        self.assertIn("&lt;script&gt;", html_alt)
        self.assertTrue(
            AuditLog.objects.filter(
                metadata__event="HYBRID_COMMUNICATION_EMAIL_SENT",
                metadata__recipient_email="walkin.buyer@gmail.com",
            ).exists()
        )

    def test_send_rent_contract_email_includes_pdf_dates_and_schedule(self):
        self._enable_smtp()
        rent_sub = create_rent_contract(
            customer=self.customer,
            product=self.product,
            tenure_months=3,
            start_date=date(2026, 12, 1),
            collection_start_date=date(2026, 12, 5),
            deposit_due_date=date(2026, 12, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
            save_as_draft=False,
        )
        generate_monthly_demands_for_subscription(
            subscription=rent_sub,
            generate_full_schedule=True,
            performed_by=self.admin,
        )

        self.client.force_authenticate(user=self.admin)
        res = self.client.post(
            f"{self.base}send-email/",
            {
                "email": "buyer.subidha@gmail.com",
                "name": "Asha Buyer",
                "subscription": rent_sub.id,
                "event_type": "CONTRACT_ACTIVATED",
                "ref": rent_sub.subscription_number,
                "text": "Please find your rent agreement and monthly schedule attached.",
                "pdf_api_path": f"/admin/rent-contracts/{rent_sub.id}/pdf/",
                "pdf_filename": f"contract-{rent_sub.subscription_number}.pdf",
                "attach_pdf": True,
                "include_schedule": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["schedule_included"])
        self.assertGreaterEqual(res.data["schedule_rows"], 3)
        self.assertEqual(len(mail.outbox), 1)
        sent = mail.outbox[0]
        self.assertIn("2026-12-05", sent.body)
        self.assertIn("RENT", sent.body.upper())
        self.assertEqual(len(sent.attachments), 1)
        self.assertTrue(sent.attachments[0][1].startswith(b"%PDF-"))
        html_alt = next(body for body, ct in sent.alternatives if ct == "text/html")
        self.assertIn("<table", html_alt)
        self.assertIn("2026-12-05", html_alt)
        self.assertNotIn("lucky plan", (sent.body + html_alt).lower())
        self.assertNotIn("lucky draw", (sent.body + html_alt).lower())
        self.assertNotIn("lucky id", (sent.body + html_alt).lower())

    def test_send_sfemi_contract_email_includes_pdf_and_emi_schedule(self):
        self._enable_smtp()
        batch = create_batch(batch_code="HYB2026", duration_months=3, start_date=date(2026, 12, 1))
        lucky = create_lucky_id(batch=batch, lucky_number=7)
        sub = create_subscription(
            customer=self.customer,
            product=self.product,
            batch=batch,
            lucky_id=lucky,
            total_amount=Decimal("3000.00"),
            monthly_amount=Decimal("1000.00"),
            tenure_months=3,
            start_date=date(2026, 12, 1),
        )
        for m in range(1, 4):
            Emi.objects.get_or_create(
                subscription=sub,
                month_no=m,
                defaults={
                    "due_date": date(2026, 12, m),
                    "amount": Decimal("1000.00"),
                    "status": EmiStatus.PENDING,
                },
            )

        self.client.force_authenticate(user=self.admin)
        res = self.client.post(
            f"{self.base}send-email/",
            {
                "email": "buyer.subidha@gmail.com",
                "subscription": sub.id,
                "event_type": "CONTRACT_ACTIVATED",
                "text": "Your SFEMI agreement and EMI schedule are attached.",
                "attach_pdf": True,
                "include_schedule": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["schedule_included"])
        self.assertEqual(res.data["schedule_rows"], 3)
        self.assertEqual(len(mail.outbox), 1)
        sent = mail.outbox[0]
        self.assertIn("1000.00", sent.body)
        self.assertEqual(len(sent.attachments), 1)
        self.assertTrue(sent.attachments[0][1].startswith(b"%PDF-"))
        html_alt = next(body for body, ct in sent.alternatives if ct == "text/html")
        self.assertIn("SFEMI", html_alt)
        self.assertNotIn("lucky plan", (sent.body + html_alt).lower())
        self.assertNotIn("lucky draw", (sent.body + html_alt).lower())
        self.assertNotIn("lucky id", (sent.body + html_alt).lower())

    def test_send_email_blocks_ssrf_paths_and_unsafe_uploads(self):
        self._enable_smtp()
        self.client.force_authenticate(user=self.admin)

        for bad_path in (
            "http://evil.example/secret.pdf",
            "https://internal.local/admin/invoices/1/pdf/",
            "/admin/invoices/../../etc/passwd",
        ):
            res = self.client.post(
                f"{self.base}send-email/",
                {
                    "email": "buyer.subidha@gmail.com",
                    "text": "Test",
                    "pdf_api_path": bad_path,
                },
                format="json",
            )
            self.assertEqual(res.status_code, 400, bad_path)

        fake_html = SimpleUploadedFile(
            "receipt.pdf", b"<html><script>alert(1)</script></html>", content_type="application/pdf"
        )
        bad_upload = self.client.post(
            f"{self.base}send-email/",
            {
                "email": "buyer.subidha@gmail.com",
                "text": "Test fake pdf",
                "attachment": fake_html,
            },
            format="multipart",
        )
        self.assertEqual(bad_upload.status_code, 400)
        self.assertEqual(len(mail.outbox), 0)

        good_pdf = SimpleUploadedFile("brochure.pdf", b"%PDF-1.4\n%test\n%%EOF", content_type="application/pdf")
        ok_upload = self.client.post(
            f"{self.base}send-email/",
            {
                "email": "buyer.subidha@gmail.com",
                "text": "Test valid upload",
                "attachment": good_pdf,
            },
            format="multipart",
        )
        self.assertEqual(ok_upload.status_code, 200, ok_upload.data)
        self.assertEqual(ok_upload.data["attached_files"], ["brochure.pdf"])
        self.assertEqual(len(mail.outbox), 1)

    def test_party_search_and_documents_return_email_addresses(self):
        vendor = Vendor.objects.create(
            name="Mail Timber Co",
            phone="9800066666",
            email="sales@mailtimber.com",
            vendor_code="VND-MAIL-1",
        )
        emp = EmployeeProfile.objects.create(
            name="Mail Staff",
            employee_code="EMP-MAIL-1",
            phone="9800077777",
            designation="Sales",
            department="Sales",
            joining_date=date(2026, 1, 1),
            base_salary=Decimal("12000.00"),
            is_active=True,
            employment_status=EmployeeStatus.ACTIVE,
        )
        staff_user = create_user(
            username="mail_staff_user",
            role=UserRole.STAFF,
            phone="9800077777",
            email="staff.subidha@gmail.com",
        )
        StaffIdentity.objects.create(user=staff_user, employee=emp, login_enabled=True)

        self.client.force_authenticate(user=self.admin)

        cust_search = self.client.get(f"{self.base}party-search/", {"role": "CUSTOMER", "q": "Asha Buyer"})
        self.assertEqual(cust_search.data["results"][0]["email"], "buyer.subidha@gmail.com")
        cust_docs = self.client.get(f"{self.base}party-documents/", {"role": "CUSTOMER", "party_id": self.customer.id})
        self.assertEqual(cust_docs.data["email"], "buyer.subidha@gmail.com")

        vnd_search = self.client.get(f"{self.base}party-search/", {"role": "VENDOR", "q": "Mail Timber"})
        self.assertEqual(vnd_search.data["results"][0]["email"], "sales@mailtimber.com")
        vnd_docs = self.client.get(f"{self.base}party-documents/", {"role": "VENDOR", "party_id": vendor.id})
        self.assertEqual(vnd_docs.data["email"], "sales@mailtimber.com")

        prt_search = self.client.get(f"{self.base}party-search/", {"role": "PARTNER", "q": "hybrid_mail_partner"})
        self.assertEqual(prt_search.data["results"][0]["email"], "partner.subidha@gmail.com")
        prt_docs = self.client.get(f"{self.base}party-documents/", {"role": "PARTNER", "party_id": self.partner.id})
        self.assertEqual(prt_docs.data["email"], "partner.subidha@gmail.com")

        stf_search = self.client.get(f"{self.base}party-search/", {"role": "STAFF", "q": "Mail Staff"})
        self.assertEqual(stf_search.data["results"][0]["email"], "staff.subidha@gmail.com")
        stf_docs = self.client.get(f"{self.base}party-documents/", {"role": "STAFF", "party_id": emp.id})
        self.assertEqual(stf_docs.data["email"], "staff.subidha@gmail.com")

    def test_env_smtp_fallback_powers_status_send_and_settings_view(self):
        from django.test import override_settings

        EmailSMTPSettings.objects.all().delete()
        self.client.force_authenticate(user=self.admin)

        with override_settings(
            EMAIL_BACKEND_FALLBACK="django.core.mail.backends.smtp.EmailBackend",
            EMAIL_HOST="smtp.gmail.com",
            EMAIL_PORT=587,
            EMAIL_HOST_USER="envstore@gmail.com",
            EMAIL_HOST_PASSWORD="super-secret-env-app-password",
            EMAIL_USE_TLS=True,
            EMAIL_USE_SSL=False,
            DEFAULT_FROM_EMAIL="Subidha Store <envstore@gmail.com>",
        ):
            status_res = self.client.get(f"{self.base}email-status/")
            self.assertEqual(status_res.status_code, 200)
            self.assertTrue(status_res.data["enabled"])
            self.assertTrue(status_res.data["configured"])
            self.assertEqual(status_res.data["source"], "ENV")
            self.assertEqual(status_res.data["from_email"], "envstore@gmail.com")
            self.assertEqual(status_res.data["smtp_host"], "smtp.gmail.com")
            self.assertNotIn("super-secret-env-app-password", str(status_res.data))

            settings_res = self.client.get("/api/v1/admin/settings/email-smtp/")
            self.assertEqual(settings_res.status_code, 200)
            self.assertTrue(settings_res.data["env_fallback_active"])
            self.assertEqual(settings_res.data["env_smtp_host"], "smtp.gmail.com")
            self.assertEqual(settings_res.data["env_from_email"], "envstore@gmail.com")
            self.assertNotIn("super-secret-env-app-password", str(settings_res.data))

            send_res = self.client.post(
                f"{self.base}send-email/",
                {
                    "email": "walkin.env@gmail.com",
                    "name": "Env Walkin",
                    "text": "Invoice sent using backend .env Gmail SMTP.",
                    "ref": "INV-ENV-01",
                },
                format="json",
            )
            self.assertEqual(send_res.status_code, 200, send_res.data)
            self.assertTrue(send_res.data["email_sent"])
            self.assertEqual(send_res.data["smtp_source"], "ENV")
            self.assertEqual(send_res.data["from_email"], "envstore@gmail.com")
            self.assertEqual(len(mail.outbox), 1)
            self.assertEqual(mail.outbox[0].to, ["walkin.env@gmail.com"])
            self.assertTrue(
                AuditLog.objects.filter(
                    metadata__event="HYBRID_COMMUNICATION_EMAIL_SENT",
                    metadata__smtp_source="ENV",
                    metadata__recipient_email="walkin.env@gmail.com",
                ).exists()
            )

    def test_sending_and_sent_webhooks_and_email_logs_confirm_smtp_delivery(self):
        from unittest import mock
        from django.test import override_settings

        self._enable_smtp()
        self.client.force_authenticate(user=self.admin)

        captured_events = []

        def _fake_urlopen(req, timeout=5):
            import json
            captured_events.append((req.headers.get("X-subidha-event"), json.loads(req.data.decode("utf-8"))))
            cm = mock.MagicMock()
            cm.__enter__.return_value = mock.MagicMock(status=200)
            return cm

        with override_settings(HYBRID_EMAIL_WEBHOOK_URL="https://hooks.example.test/email"), mock.patch(
            "subscriptions.services.email_smtp_settings_service.urllib.request.urlopen",
            side_effect=_fake_urlopen,
        ):
            res = self.client.post(
                f"{self.base}send-email/",
                {
                    "email": "confirm.user@gmail.com",
                    "name": "Confirm User",
                    "event_type": "CONTRACT_ACTIVATED",
                    "plan_label": "rent",
                    "ref": "RENT-2026-0002",
                    "text": "Your rent agreement is active.",
                },
                format="json",
            )

        self.assertEqual(res.status_code, 200, res.data)
        self.assertTrue(res.data["email_sent"])
        self.assertTrue(res.data["smtp_accepted"])
        self.assertEqual(res.data["smtp_count"], 1)
        self.assertTrue(res.data["delivery_id"].startswith("mail-"))
        self.assertIn("@subidhafurniture.local", res.data["message_id"])
        self.assertIn("Rent Contract & Schedule", res.data["subject"])
        self.assertTrue(res.data["webhook_events"]["sending"]["delivered"])
        self.assertTrue(res.data["webhook_events"]["sent"]["delivered"])

        self.assertEqual([ev for ev, _ in captured_events], ["email.sending", "email.sent"])
        self.assertEqual(captured_events[0][1]["delivery_id"], res.data["delivery_id"])
        self.assertEqual(captured_events[1][1]["delivery_id"], res.data["delivery_id"])
        self.assertTrue(captured_events[1][1]["smtp_accepted"])

        # Both SENDING and SENT rows visible via email-logs endpoint (admin/cashier only)
        logs_res = self.client.get(f"{self.base}email-logs/", {"email": "confirm.user@gmail.com"})
        self.assertEqual(logs_res.status_code, 200)
        statuses = [row["status"] for row in logs_res.data["results"]]
        self.assertIn("SENDING", statuses)
        self.assertIn("SENT", statuses)

        self.client.force_authenticate(user=self.cust_user)
        denied = self.client.get(f"{self.base}email-logs/")
        self.assertEqual(denied.status_code, 403)

    def test_closing_contract_template_whatsapp_multilang_and_gmail_subject(self):
        from reminders.services.whatsapp_outbox_service import render_message

        ctx = {
            "name": "Asha Buyer",
            "plan_label": "RENT",
            "ref": "RENT-2026-0099",
            "product": "Teak Sofa Set",
            "status": "RETURNED",
            "amount": "5000.00",
            "deduction_amount": "1200.00",
            "reason": "OVERSTAY CHARGE ₹700 (3 days); Repair ₹500",
            "net_amount": "3800.00",
            "balance": "450.00",
            "payment_mode": "UPI",
            "receipt": "UTR123456789",
            "date": "2027-01-01",
            "doc_url": "https://subidha.test/customer/contracts",
        }
        en = render_message(WhatsAppEventType.DEPOSIT_SETTLEMENT, ctx, language="en")
        hi = render_message(WhatsAppEventType.DEPOSIT_SETTLEMENT, ctx, language="hi")
        bn = render_message(WhatsAppEventType.DEPOSIT_SETTLEMENT, ctx, language="bn")

        for body in (en, hi, bn):
            self.assertIn("RENT-2026-0099", body)
            self.assertIn("5000.00", body)
            self.assertIn("1200.00", body)
            self.assertIn("OVERSTAY CHARGE ₹700 (3 days); Repair ₹500", body)
            self.assertIn("3800.00", body)
            self.assertIn("450.00", body)
            self.assertIn("UTR123456789", body)
            self.assertIn("https://subidha.test/customer/contracts", body)
            self.assertNotIn("lucky plan", body.lower())
            self.assertNotIn("lucky draw", body.lower())
            self.assertNotIn("lucky id", body.lower())
            self.assertNotIn("{closing_plan}", body)

        self.assertIn("closing & security deposit settlement", en.lower())
        self.assertIn("QR / UPI / Bank / Cash", en)
        self.assertIn("क्लोजिंग और सिक्योरिटी डिपॉजिट सेटलमेंट", hi)
        self.assertIn("ক্লোজিং ও সিকিউরিটি ডিপোজিট নিষ্পত্তি", bn)

        # Verify optional lines vanish cleanly when unset/zero
        minimal = render_message(
            WhatsAppEventType.DEPOSIT_SETTLEMENT,
            {
                "name": "Asha Buyer",
                "plan_label": "LEASE",
                "ref": "LEASE-2026-0001",
                "product": "Bed Frame",
                "amount": "4000.00",
                "deduction_amount": "0.00",
                "net_amount": "4000.00",
                "balance": "0.00",
                "payment_mode": "Cash",
                "receipt": "DEP-1",
                "date": "2027-01-01",
            },
            language="en",
        )
        self.assertIn("Lease contract LEASE-2026-0001", minimal)
        self.assertNotIn("Deduction Reason", minimal)
        self.assertNotIn("Balance / Shortfall Due", minimal)
        self.assertNotIn("Closing Contract PDF / Portal", minimal)

        # Gmail send-email uses dedicated Closing Contract subject
        self._enable_smtp()
        self.client.force_authenticate(user=self.admin)
        mail.outbox.clear()
        email_res = self.client.post(
            f"{self.base}send-email/",
            {
                "email": "closing.buyer@gmail.com",
                "name": "Asha Buyer",
                "event_type": "DEPOSIT_SETTLEMENT",
                "plan_label": "RENT",
                "ref": "RENT-2026-0099",
                "text": en,
            },
            format="json",
        )
        self.assertEqual(email_res.status_code, 200, email_res.data)
        self.assertEqual(
            email_res.data["subject"],
            "Subidha Furniture: Rent Contract Closing & Security Deposit Settlement — RENT-2026-0099",
        )
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn("OVERSTAY CHARGE", mail.outbox[0].body)
