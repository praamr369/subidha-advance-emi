from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from reminders.models import PushSubscription
from reminders.services import web_push_service

User = get_user_model()


class FakeWebPushException(Exception):
    def __init__(self, message: str, status_code: int = 500):
        super().__init__(message)
        self.response = SimpleNamespace(status_code=status_code)


class WebPushApiAndServiceTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user_a = User.objects.create_user(
            username="push_customer_a",
            email="push_a@example.com",
            phone="9876500001",
            password="Password123!",
        )
        self.user_b = User.objects.create_user(
            username="push_customer_b",
            email="push_b@example.com",
            phone="9876500002",
            password="Password123!",
        )
        self.endpoint_a = "https://fcm.googleapis.com/fcm/send/device-a-token"
        self.payload = {
            "endpoint": self.endpoint_a,
            "keys": {"p256dh": "BElongKeyA123", "auth": "authSecretA"},
            "language": "hi",
        }

    def test_status_requires_authentication(self):
        resp = self.client.get("/api/v1/reminders/push/status/")
        self.assertIn(resp.status_code, {401, 403})

    @override_settings(VAPID_PUBLIC_KEY="", VAPID_PRIVATE_KEY="")
    def test_status_unconfigured_returns_safe_defaults(self):
        self.client.force_authenticate(user=self.user_a)
        resp = self.client.get("/api/v1/reminders/push/status/")
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(resp.data["configured"])
        self.assertFalse(resp.data["has_keys"])
        self.assertEqual(resp.data["public_key"], "")
        self.assertEqual(resp.data["subscribed_count"], 0)

    def test_subscribe_duplicate_update_and_unsubscribe(self):
        self.client.force_authenticate(user=self.user_a)
        r1 = self.client.post("/api/v1/reminders/push/subscribe/", self.payload, format="json")
        self.assertEqual(r1.status_code, 201)
        self.assertTrue(r1.data["created"])
        self.assertEqual(PushSubscription.objects.count(), 1)

        # Updating same endpoint should NOT create a duplicate row
        updated_payload = {
            "endpoint": self.endpoint_a,
            "keys": {"p256dh": "BElongKeyA999", "auth": "authSecretA2"},
            "language": "bn",
        }
        r2 = self.client.post("/api/v1/reminders/push/subscribe/", updated_payload, format="json")
        self.assertEqual(r2.status_code, 200)
        self.assertFalse(r2.data["created"])
        self.assertEqual(PushSubscription.objects.count(), 1)
        sub = PushSubscription.objects.get()
        self.assertEqual(sub.p256dh, "BElongKeyA999")
        self.assertEqual(sub.language, "bn")

        # User B cannot deactivate User A's endpoint
        self.client.force_authenticate(user=self.user_b)
        r_cross = self.client.post(
            "/api/v1/reminders/push/unsubscribe/",
            {"endpoint": self.endpoint_a},
            format="json",
        )
        self.assertEqual(r_cross.status_code, 200)
        self.assertFalse(r_cross.data["deactivated"])
        sub.refresh_from_db()
        self.assertTrue(sub.is_active)

        # Owner can deactivate
        self.client.force_authenticate(user=self.user_a)
        r_unsub = self.client.post(
            "/api/v1/reminders/push/unsubscribe/",
            {"endpoint": self.endpoint_a},
            format="json",
        )
        self.assertEqual(r_unsub.status_code, 200)
        self.assertTrue(r_unsub.data["deactivated"])
        sub.refresh_from_db()
        self.assertFalse(sub.is_active)

    @override_settings(
        VAPID_PUBLIC_KEY="test-public-key",
        VAPID_PRIVATE_KEY="test-private-key",
        VAPID_CLAIMS_EMAIL="mailto:test@subidha.local",
    )
    def test_send_push_mocks_pywebpush_and_deactivates_410(self):
        sub_ok, _ = web_push_service.save_push_subscription(
            user=self.user_a,
            endpoint="https://fcm.googleapis.com/fcm/send/ok-1",
            p256dh="keyOk",
            auth="authOk",
        )
        sub_gone, _ = web_push_service.save_push_subscription(
            user=self.user_a,
            endpoint="https://fcm.googleapis.com/fcm/send/gone-1",
            p256dh="keyGone",
            auth="authGone",
        )

        def fake_webpush(subscription_info, data, vapid_private_key, vapid_claims, ttl, timeout=None):
            self.assertEqual(timeout, 10)
            if "gone-1" in subscription_info["endpoint"]:
                raise FakeWebPushException("Gone", status_code=410)
            return SimpleNamespace(status_code=201)

        with (
            patch.object(web_push_service, "_HAS_PYWEBPUSH", True),
            patch.object(web_push_service, "WebPushException", FakeWebPushException),
            patch.object(web_push_service, "webpush", side_effect=fake_webpush),
        ):
            res = web_push_service.send_push_to_user(
                user=self.user_a,
                title="Payment Received",
                body="Thank you for your payment.",
                url="/customer/receipts",
            )

        self.assertTrue(res["configured"])
        self.assertEqual(res["sent"], 1)
        self.assertEqual(res["failed"], 1)
        self.assertEqual(res["total"], 2)

        sub_ok.refresh_from_db()
        sub_gone.refresh_from_db()
        self.assertTrue(sub_ok.is_active)
        self.assertIsNotNone(sub_ok.last_sent_at)
        self.assertFalse(sub_gone.is_active)
        self.assertIn("Gone", sub_gone.last_error)

    @override_settings(VAPID_PUBLIC_KEY="", VAPID_PRIVATE_KEY="")
    def test_test_endpoint_handles_missing_vapid_gracefully(self):
        self.client.force_authenticate(user=self.user_a)
        self.client.post("/api/v1/reminders/push/subscribe/", self.payload, format="json")
        resp = self.client.post("/api/v1/reminders/push/test/", {"language": "en"}, format="json")
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(resp.data["configured"])
        self.assertEqual(resp.data["sent"], 0)
        self.assertIn("VAPID", resp.data["reason"])

    def test_all_whatsapp_event_types_have_multilingual_push_meta(self):
        from reminders.models import WhatsAppEventType

        missing = []
        for event_value, _label in WhatsAppEventType.choices:
            if event_value not in web_push_service.WHATSAPP_EVENT_PUSH_META:
                missing.append(event_value)
                continue
            en_title, hi_title, bn_title, url = web_push_service.WHATSAPP_EVENT_PUSH_META[event_value]
            self.assertTrue(en_title.strip(), f"Empty EN title for {event_value}")
            self.assertTrue(hi_title.strip(), f"Empty HI title for {event_value}")
            self.assertTrue(bn_title.strip(), f"Empty BN title for {event_value}")
            self.assertTrue(url.startswith("/"), f"Invalid push URL for {event_value}: {url}")

        self.assertEqual(missing, [], f"Missing push metadata for WhatsApp events: {missing}")
        self.assertEqual(
            web_push_service.get_push_meta_for_whatsapp_event("PAYMENT_RECEIPT", "hi"),
            ("भुगतान प्राप्त हुआ", "/customer/receipts"),
        )
        self.assertEqual(
            web_push_service.get_push_meta_for_whatsapp_event("STAFF_SALARY_PAYMENT", "bn"),
            ("বেতন পরিশোধ সম্পন্ন", "/staff/payslips"),
        )
        self.assertEqual(
            web_push_service.get_push_meta_for_whatsapp_event("PARTNER_COMMISSION_PAID", "en"),
            ("Commission Paid", "/partner/payouts"),
        )
        self.assertEqual(
            web_push_service.get_push_meta_for_whatsapp_event("VENDOR_PO", "en"),
            ("New Purchase Order", "/vendor"),
        )

    def test_phone_fallback_resolves_user_for_direct_push(self):
        users = web_push_service._resolve_whatsapp_push_recipients(
            event_type="STAFF_JOB_ASSIGNED",
            phone_e164="919876500001",
        )
        self.assertEqual([u.pk for u in users], [self.user_a.pk])

    def test_queue_whatsapp_message_mirrors_push_on_commit_and_respects_dedupe_and_opt_out(self):
        from reminders.services.whatsapp_outbox_service import queue_whatsapp_message

        with (
            patch.object(web_push_service, "send_push_for_whatsapp_event") as mock_push,
            self.captureOnCommitCallbacks(execute=True),
        ):
            msg = queue_whatsapp_message(
                event_type="OFFER_PROMOTION",
                phone="9876500001",
                context={"offer_text": "Festive 10% off", "doc_url": "https://example.com/catalog"},
                dedupe_key="push-test-offer-1",
                language="hi",
            )
            self.assertIsNotNone(msg)
            # Duplicate dedupe_key must NOT push a second time
            dup = queue_whatsapp_message(
                event_type="OFFER_PROMOTION",
                phone="9876500001",
                context={"offer_text": "Festive 10% off", "doc_url": "https://example.com/catalog"},
                dedupe_key="push-test-offer-1",
                language="hi",
            )
            self.assertEqual(dup.pk, msg.pk)
            # send_push=False must skip push completely
            skipped_push = queue_whatsapp_message(
                event_type="OFFER_PROMOTION",
                phone="9876500001",
                context={"offer_text": "No push test", "doc_url": "https://example.com/catalog"},
                dedupe_key="push-test-offer-2",
                send_push=False,
            )
            self.assertIsNotNone(skipped_push)

        self.assertEqual(mock_push.call_count, 1)
        kwargs = mock_push.call_args.kwargs
        self.assertEqual(kwargs["event_type"], "OFFER_PROMOTION")
        self.assertEqual(kwargs["phone_e164"], "919876500001")
        self.assertEqual(kwargs["language"], "hi")

    @override_settings(
        VAPID_PUBLIC_KEY="test-public-key",
        VAPID_PRIVATE_KEY='"-----BEGIN PRIVATE KEY-----\\nABC123\\n-----END PRIVATE KEY-----\\n"',
        VAPID_CLAIMS_EMAIL="mailto:test@subidha.local",
    )
    def test_private_key_normalizes_quotes_and_escaped_newlines(self):
        web_push_service.save_push_subscription(
            user=self.user_a,
            endpoint="https://fcm.googleapis.com/fcm/send/pem-test-1",
            p256dh="keyPem",
            auth="authPem",
        )
        captured = {}

        def fake_webpush(subscription_info, data, vapid_private_key, vapid_claims, ttl, timeout=None):
            captured["key"] = vapid_private_key
            captured["timeout"] = timeout
            return SimpleNamespace(status_code=201)

        with (
            patch.object(web_push_service, "_HAS_PYWEBPUSH", True),
            patch.object(web_push_service, "WebPushException", FakeWebPushException),
            patch.object(web_push_service, "webpush", side_effect=fake_webpush),
        ):
            res = web_push_service.send_push_to_user(
                user=self.user_a,
                title="Test",
                body="PEM normalization",
            )

        self.assertEqual(res["sent"], 1)
        self.assertEqual(
            captured["key"],
            "-----BEGIN PRIVATE KEY-----\nABC123\n-----END PRIVATE KEY-----\n",
        )
        self.assertEqual(captured["timeout"], 10)

    def test_async_email_and_push_enqueue_with_fallback(self):
        from system_jobs import tasks as sj_tasks

        # When Celery is active (broker set, eager False), push calls .delay()
        with (
            patch.object(sj_tasks, "_should_enqueue_celery", return_value=True),
            patch.object(sj_tasks.send_whatsapp_event_push_async, "delay") as mock_push_delay,
        ):
            sj_tasks.enqueue_whatsapp_event_push_async(
                event_type="PAYMENT_RECEIPT",
                body="Received ₹1000",
                phone_e164="+919876543210",
            )
            mock_push_delay.assert_called_once()

        # When Celery enqueue raises (broker blip), falls back to sync push without dropping
        with (
            patch.object(sj_tasks, "_should_enqueue_celery", return_value=True),
            patch.object(sj_tasks.send_whatsapp_event_push_async, "delay", side_effect=RuntimeError("redis down")),
            patch.object(web_push_service, "send_push_for_whatsapp_event") as mock_sync_push,
        ):
            sj_tasks.enqueue_whatsapp_event_push_async(
                event_type="PAYMENT_RECEIPT",
                body="Received ₹1000",
                phone_e164="+919876543210",
            )
            mock_sync_push.assert_called_once()

        # When Celery is off (local/test), email falls back cleanly to sync send_mail
        with (
            patch.object(sj_tasks, "_should_enqueue_celery", return_value=False),
            patch("django.core.mail.send_mail", return_value=1) as mock_send_mail,
        ):
            ok = sj_tasks.enqueue_email_async(
                subject="Batch Alert",
                message="Test body",
                recipient_list=["admin@example.com"],
            )
            self.assertTrue(ok)
            mock_send_mail.assert_called_once()

