from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APITestCase

from subscriptions.models_business_setup import PublicBusinessProfile


class PublicBusinessProfileApiTests(APITestCase):
    def setUp(self):
        cache.clear()

    def tearDown(self):
        cache.clear()

    def test_public_profile_returns_null_when_missing(self):
        response = self.client.get("/api/v1/public/business-profile/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNone(response.data.get("profile"))

    def test_public_profile_returns_safe_fields(self):
        PublicBusinessProfile.objects.all().delete()
        PublicBusinessProfile.objects.create(
            display_name="Subidha Furniture",
            tagline="Designed for the way you live",
            support_phone="9101000001",
            whatsapp_phone="9101000001",
            facebook_url="https://facebook.com/subidha",
            is_active=True,
        )

        response = self.client.get("/api/v1/public/business-profile/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        profile = response.data.get("profile")
        self.assertIsInstance(profile, dict)

        # Explicitly ensure admin/internal-only fields are not returned.
        self.assertNotIn("id", profile)
        self.assertNotIn("is_active", profile)
        self.assertNotIn("created_at", profile)

        self.assertEqual(profile.get("display_name"), "Subidha Furniture")
        self.assertEqual(profile.get("tagline"), "Designed for the way you live")

    def test_public_profile_exposes_deduped_mobile_and_landline_contact_phones(self):
        from business_setup.models import BusinessProfile

        BusinessProfile.objects.update_or_create(
            pk=1,
            defaults={
                "legal_name": "Subidha Furniture",
                "primary_phone": "+919476490946",
                "alternate_phone": "03414063199",
            },
        )
        PublicBusinessProfile.objects.all().delete()
        PublicBusinessProfile.objects.create(
            display_name="Subidha Furniture",
            support_phone="+03414063199",
            whatsapp_phone="9476490946",
            is_active=True,
        )

        response = self.client.get("/api/v1/public/business-profile/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        profile = response.data.get("profile")
        self.assertEqual(profile.get("primary_phone"), "+919476490946")
        self.assertEqual(profile.get("support_phone"), "+03414063199")
        self.assertEqual(profile.get("contact_phones"), ["+919476490946", "+03414063199"])

