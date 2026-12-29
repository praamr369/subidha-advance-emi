from __future__ import annotations

from datetime import date
from unittest.mock import patch

from django.core import mail
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from tests.helpers import create_admin_user, create_customer_user


@override_settings(EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend")
class CaReportSharingTests(TestCase):
    """TDD suite for CA Reports Sharing settings, filtered ZIP pack, SMTP dispatch, and audit logs."""

    def setUp(self):
        self.client = APIClient()
        self.admin = create_admin_user(username="ca_admin", phone="9900000001")
        self.customer_user = create_customer_user(username="ca_cust", phone="9900000002")
        self.url = "/api/v1/admin/compliance/ca-sharing/"
        self.send_url = "/api/v1/admin/compliance/ca-sharing/send/"
        self.download_url = "/api/v1/admin/compliance/ca-sharing/download/"

    def test_role_isolation(self):
        self.assertEqual(self.client.get(self.url).status_code, 401)
        self.assertEqual(self.client.post(self.send_url, {}, format="json").status_code, 401)
        self.client.force_authenticate(user=self.customer_user)
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.assertEqual(self.client.patch(self.url, {"is_enabled": True}, format="json").status_code, 403)

    def test_enable_requires_ca_email_and_at_least_one_report(self):
        self.client.force_authenticate(user=self.admin)

        # Missing email when enabling
        r = self.client.patch(self.url, {"is_enabled": True, "ca_email": ""}, format="json")
        self.assertEqual(r.status_code, 400)

        # All reports unchecked when enabling
        r = self.client.patch(
            self.url,
            {
                "is_enabled": True,
                "ca_email": "ca@asansoltax.in",
                "share_gstr1_sales": False,
                "share_gstr2_purchases": False,
                "share_cash_bank_book": False,
                "share_trial_balance": False,
            },
            format="json",
        )
        self.assertEqual(r.status_code, 400)

        # Invalid send day > 28
        r = self.client.patch(
            self.url,
            {"is_enabled": True, "ca_email": "ca@asansoltax.in", "send_day_of_month": 31},
            format="json",
        )
        self.assertEqual(r.status_code, 400)

    def test_save_settings_and_gst_status_payload(self):
        self.client.force_authenticate(user=self.admin)
        resp = self.client.patch(
            self.url,
            {
                "is_enabled": True,
                "ca_name": "CA Sourav Mukherjee",
                "ca_firm_name": "Mukherjee & Associates",
                "ca_email": "sourav.ca@example.com",
                "cc_emails": "owner@subidha.test",
                "ca_phone": "9832011223",
                "ca_membership_no": "305412",
                "send_day_of_month": 1,
                "share_gstr1_sales": True,
                "share_gstr2_purchases": True,
                "share_cash_bank_book": False,
                "share_trial_balance": True,
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertTrue(resp.data["settings"]["is_enabled"])
        self.assertEqual(resp.data["settings"]["ca_name"], "CA Sourav Mukherjee")
        self.assertEqual(resp.data["settings"]["ca_email"], "sourav.ca@example.com")
        self.assertIn("next_scheduled_date", resp.data)
        self.assertIn("gst_status", resp.data)
        self.assertIn("logs", resp.data)

    def test_send_filtered_pack_emails_ca_and_logs_audit(self):
        self.client.force_authenticate(user=self.admin)
        self.client.patch(
            self.url,
            {
                "is_enabled": True,
                "ca_name": "CA Sourav",
                "ca_email": "ca.test@example.com",
                "cc_emails": "owner@example.com",
                "share_gstr1_sales": True,
                "share_gstr2_purchases": True,
                "share_cash_bank_book": False,
                "share_trial_balance": False,
            },
            format="json",
        )
        mail.outbox.clear()

        send_resp = self.client.post(
            self.send_url,
            {"year": 2026, "month": 11},
            format="json",
        )
        self.assertEqual(send_resp.status_code, 200, send_resp.content)
        self.assertEqual(send_resp.data["status"], "SENT")
        self.assertEqual(len(mail.outbox), 1)
        sent_msg = mail.outbox[0]
        self.assertEqual(sent_msg.to, ["ca.test@example.com"])
        self.assertEqual(sent_msg.cc, ["owner@example.com"])
        self.assertEqual(len(sent_msg.attachments), 1)

        # Confirm filtered ZIP only contains selected CSVs + README
        import io
        import zipfile

        att_name, att_bytes, _ = sent_msg.attachments[0]
        self.assertTrue(att_name.endswith(".zip"))
        with zipfile.ZipFile(io.BytesIO(att_bytes), "r") as zf:
            names = zf.namelist()
            self.assertIn("GSTR1_Sales_2026_11.csv", names)
            self.assertIn("GSTR2_Purchases_2026_11.csv", names)
            self.assertNotIn("Cash_Bank_Book_2026_11.csv", names)
            self.assertNotIn("Trial_Balance_2026_11.csv", names)
            self.assertIn("README.txt", names)

        # Download endpoint also returns ZIP
        dl = self.client.get(f"{self.download_url}?year=2026&month=11")
        self.assertEqual(dl.status_code, 200)
        self.assertEqual(dl["Content-Type"], "application/zip")

        # Audit log recorded
        get_resp = self.client.get(self.url)
        self.assertEqual(len(get_resp.data["logs"]), 1)
        self.assertEqual(get_resp.data["logs"][0]["status"], "SENT")
        self.assertEqual(get_resp.data["logs"][0]["period_month"], 11)
        self.assertEqual(get_resp.data["logs"][0]["period_year"], 2026)

    def test_scheduled_management_command_is_idempotent(self):
        from django.core.management import call_command

        self.client.force_authenticate(user=self.admin)
        today = date.today()
        self.client.patch(
            self.url,
            {
                "is_enabled": True,
                "ca_email": "cron.ca@example.com",
                "send_day_of_month": min(today.day, 28),
                "share_gstr1_sales": True,
                "share_gstr2_purchases": False,
                "share_cash_bank_book": False,
                "share_trial_balance": False,
            },
            format="json",
        )
        mail.outbox.clear()
        with patch("accounting.management.commands.send_ca_monthly_reports.timezone.localdate", return_value=date(today.year, today.month, min(today.day, 28))):
            call_command("send_ca_monthly_reports")
            call_command("send_ca_monthly_reports")  # second run must skip (idempotent!)
        self.assertEqual(len(mail.outbox), 1)
