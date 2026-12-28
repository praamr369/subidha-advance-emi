from __future__ import annotations

from datetime import date

from django.contrib.auth import get_user_model
from django.db import IntegrityError
from django.test import TestCase

from api.v1.views.admin_partner_outreach import _normalize_name_key, _normalize_phone_10
from crm.models import Lead, ShopDailyChecklist

User = get_user_model()


class CrmChecklistAndDedupUnitTests(TestCase):
    """Unit tests for ShopDailyChecklist completion counter, uniqueness, and outreach normalizers."""

    def test_shop_daily_checklist_completed_count_and_unique_per_day(self):
        staff = User.objects.create_user(username="chk_s1", password="p", phone="9400000001", role="STAFF")
        chk = ShopDailyChecklist.objects.create(
            user=staff,
            checklist_date=date.today(),
            cash_tallied=True,
            pod_uploaded=True,
            free_accessories_checked=False,
            follow_ups_done=True,
            shutter_locked=False,
        )
        self.assertEqual(chk.completed_count, 3)

        with self.assertRaises(IntegrityError):
            ShopDailyChecklist.objects.create(user=staff, checklist_date=date.today())

    def test_partner_outreach_normalizers(self):
        self.assertEqual(_normalize_phone_10("+91 98320-11223"), "9832011223")
        self.assertEqual(_normalize_phone_10("098320 11223"), "9832011223")
        self.assertEqual(_normalize_phone_10("Verify on Maps"), "")
        self.assertEqual(_normalize_phone_10("12345"), "")
        self.assertEqual(_normalize_name_key("Siya  Laxmi, Banquet!"), "siya laxmi banquet")

    def test_lead_stage_changed_at_stamped_on_create(self):
        lead = Lead.objects.create(name="Walk-In Visitor", phone="9400000099", source="WALK_IN")
        self.assertIsNotNone(lead.stage_changed_at)
