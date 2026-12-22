from base64 import b64decode
from tempfile import TemporaryDirectory

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APITestCase

from tests.helpers import create_product


PNG_1X1 = b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9p2Vd7wAAAAASUVORK5CYII="
)


class PublicProductsApiTests(APITestCase):
    def setUp(self):
        super().setUp()
        self.media_dir = TemporaryDirectory()
        self.media_override = override_settings(MEDIA_ROOT=self.media_dir.name)
        self.media_override.enable()
        self.addCleanup(self.media_override.disable)
        self.addCleanup(self.media_dir.cleanup)

    def _create_uploaded_product(self, *, active=True, suffix="001"):
        product = create_product(
            name="Public Catalog Sofa",
            product_code=f"PUBLIC-PRODUCT-{suffix}",
        )
        product.is_active = active
        product.image = SimpleUploadedFile(
            "public-catalog-sofa.png",
            PNG_1X1,
            content_type="image/png",
        )
        product.save(update_fields=["is_active", "image"])
        return product

    def test_public_products_list_exposes_absolute_image_url(self):
        product = self._create_uploaded_product(suffix="001")

        response = self.client.get("/api/v1/public/products/")

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data["count"], 1)
        first_product = response.data["results"][0]
        self.assertEqual(first_product["id"], product.id)
        self.assertTrue(
            first_product["image"].startswith(
                "http://testserver/media/products/public-product-001/"
            ),
            first_product["image"],
        )

    def test_public_product_detail_exposes_absolute_image_url_and_hides_inactive_products(self):
        active_product = self._create_uploaded_product(active=True, suffix="002")
        inactive_product = self._create_uploaded_product(active=False, suffix="003")

        active_response = self.client.get(f"/api/v1/public/products/{active_product.id}/")
        inactive_response = self.client.get(f"/api/v1/public/products/{inactive_product.id}/")

        self.assertEqual(active_response.status_code, status.HTTP_200_OK, active_response.data)
        self.assertTrue(
            active_response.data["image"].startswith(
                "http://testserver/media/products/public-product-002/"
            ),
            active_response.data["image"],
        )
        self.assertEqual(inactive_response.status_code, status.HTTP_404_NOT_FOUND)

    def test_public_product_detail_finds_by_code_and_sku(self):
        product = self._create_uploaded_product(active=True, suffix="004")
        product.sku = "SKU-PUBLIC-004"
        product.save(update_fields=["sku"])

        code_resp = self.client.get(f"/api/v1/public/products/{product.product_code}/")
        self.assertEqual(code_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(code_resp.data["id"], product.id)

        sku_resp = self.client.get(f"/api/v1/public/products/{product.sku}/")
        self.assertEqual(sku_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(sku_resp.data["id"], product.id)

    def test_public_analytics_track_records_visitor_event(self):
        product = self._create_uploaded_product(suffix="trk1")
        response = self.client.post(
            "/api/v1/public/analytics/track/",
            {
                "session_id": "test-session-uuid-1234",
                "path": f"/products/{product.product_code}",
                "event_type": "PRODUCT_VIEW",
                "product_id": product.id,
                "referrer": "https://google.com",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["status"], "tracked")

        from crm.models import WebappVisitorEvent
        event = WebappVisitorEvent.objects.filter(session_id="test-session-uuid-1234").first()
        self.assertIsNotNone(event)
        self.assertEqual(event.event_type, "PRODUCT_VIEW")
        self.assertEqual(event.product_id, product.id)

    def test_public_analytics_track_honeypot_ignored(self):
        response = self.client.post(
            "/api/v1/public/analytics/track/",
            {
                "session_id": "spambot-session",
                "path": "/products/hack",
                "event_type": "PAGE_VIEW",
                "hp_field": "automated-bot-payload",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        from crm.models import WebappVisitorEvent
        self.assertFalse(WebappVisitorEvent.objects.filter(session_id="spambot-session").exists())

    def test_public_product_react_like_and_dislike(self):
        product = self._create_uploaded_product(suffix="react1")

        # Like the product
        like_resp = self.client.post(
            f"/api/v1/public/products/{product.id}/react/",
            {
                "session_id": "voter-session-001",
                "is_like": True,
            },
            format="json",
        )
        self.assertEqual(like_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(like_resp.data["likes_count"], 1)
        self.assertEqual(like_resp.data["dislikes_count"], 0)
        self.assertEqual(like_resp.data["user_reaction"], "LIKE")

        # Second user dislikes the product
        dislike_resp = self.client.post(
            f"/api/v1/public/products/{product.id}/react/",
            {
                "session_id": "voter-session-002",
                "is_like": False,
            },
            format="json",
        )
        self.assertEqual(dislike_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(dislike_resp.data["likes_count"], 1)
        self.assertEqual(dislike_resp.data["dislikes_count"], 1)
        self.assertEqual(dislike_resp.data["total_reactions"], 2)
        self.assertEqual(dislike_resp.data["like_percentage"], 50.0)

        # First user changes their vote to dislike (toggle)
        change_resp = self.client.post(
            f"/api/v1/public/products/{product.id}/react/",
            {
                "session_id": "voter-session-001",
                "is_like": False,
            },
            format="json",
        )
        self.assertEqual(change_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(change_resp.data["likes_count"], 0)
        self.assertEqual(change_resp.data["dislikes_count"], 2)
        self.assertEqual(change_resp.data["user_reaction"], "DISLIKE")

        # Query reactions summary
        summary_resp = self.client.get(
            f"/api/v1/public/products/{product.id}/reactions/?session_id=voter-session-001"
        )
        self.assertEqual(summary_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(summary_resp.data["likes_count"], 0)
        self.assertEqual(summary_resp.data["dislikes_count"], 2)
        self.assertEqual(summary_resp.data["user_reaction"], "DISLIKE")


class MultilingualProductSearchTests(APITestCase):
    def setUp(self):
        super().setUp()
        from products_core.models import ProductCategoryMaster
        from products_core.services.multilingual_search_service import invalidate_search_caches

        invalidate_search_caches()
        self.furniture_cat, _ = ProductCategoryMaster.objects.get_or_create(name="Furniture")
        self.appliance_cat, _ = ProductCategoryMaster.objects.get_or_create(name="Home Appliances")

        self.bed = create_product(name="Sagwan Bed 6 ft x 7 ft Storage", product_code="SRCH-BED-01")
        self.bed.category_master = self.furniture_cat
        self.bed.category = "Furniture"
        self.bed.subcategory = "Bed"
        self.bed.save(update_fields=["category_master", "category", "subcategory"])

        self.wardrobe = create_product(name="Steel 3-Door Almirah Wardrobe", product_code="SRCH-ALM-01")
        self.wardrobe.category_master = self.furniture_cat
        self.wardrobe.category = "Furniture"
        self.wardrobe.subcategory = "Wardrobe"
        self.wardrobe.save(update_fields=["category_master", "category", "subcategory"])

        self.mattress = create_product(name="Orthopedic Foam Mattress", product_code="SRCH-MAT-01")
        self.mattress.category_master = self.furniture_cat
        self.mattress.category = "Furniture"
        self.mattress.subcategory = "Mattress"
        self.mattress.save(update_fields=["category_master", "category", "subcategory"])

        self.dining = create_product(name="Teak Dining Table 6 Seater", product_code="SRCH-DIN-01")
        self.dining.category_master = self.furniture_cat
        self.dining.category = "Furniture"
        self.dining.subcategory = "Dining Table"
        self.dining.save(update_fields=["category_master", "category", "subcategory"])

        self.fridge = create_product(name="Double Door Refrigerator 260L", product_code="SRCH-FRG-01")
        self.fridge.category_master = self.appliance_cat
        self.fridge.category = "Home Appliances"
        self.fridge.subcategory = "Refrigerator"
        self.fridge.save(update_fields=["category_master", "category", "subcategory"])

        self.inverter = create_product(name="Home Inverter 1100VA Pure Sine", product_code="SRCH-INV-01")
        self.inverter.category_master = self.appliance_cat
        self.inverter.category = "Home Appliances"
        self.inverter.subcategory = "Inverter"
        self.inverter.save(update_fields=["category_master", "category", "subcategory"])

    def test_search_matches_english_hindi_bengali_hinglish_banglish_for_bed(self):
        for query in ("bed", "palang", "bichana", "palank", "khat", "charpai", "पलंग", "बिस्तर", "खाट", "খাট", "পালঙ্ক", "বিছানা"):
            resp = self.client.get("/api/v1/public/products/", {"search": query})
            self.assertEqual(resp.status_code, status.HTTP_200_OK, query)
            ids = [item["id"] for item in resp.data["results"]]
            self.assertIn(self.bed.id, ids, f"Query '{query}' did not match bed: {ids}")

    def test_search_matches_other_categories_and_typos(self):
        cases = [
            ("अलमारी", self.wardrobe.id),
            ("almirha", self.wardrobe.id),
            ("gadda", self.mattress.id),
            ("toshok", self.mattress.id),
            ("তোশক", self.mattress.id),
            ("dinning", self.dining.id),
            ("frige", self.fridge.id),
            ("ফ্রিজ", self.fridge.id),
            ("inviter", self.inverter.id),
        ]
        for query, expected_id in cases:
            resp = self.client.get("/api/v1/public/products/", {"search": query})
            self.assertEqual(resp.status_code, status.HTTP_200_OK, query)
            ids = [item["id"] for item in resp.data["results"]]
            self.assertIn(expected_id, ids, f"Query '{query}' did not match expected product {expected_id}: {ids}")

    def test_suggestions_endpoint_returns_concepts_names_and_products(self):
        resp = self.client.get("/api/v1/public/products/suggestions/", {"q": "palang", "limit": 5})
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.data)
        self.assertTrue(len(resp.data["concepts"]) >= 1)
        self.assertEqual(resp.data["concepts"][0]["key"], "bed")
        self.assertIn("Sagwan Bed 6 ft x 7 ft Storage", resp.data["suggestions"])
        self.assertIn(self.bed.id, [p["id"] for p in resp.data["products"]])
        self.assertIn("Bed", resp.data["match_hint"])

    def test_suggestions_endpoint_empty_query_returns_quick_suggestions(self):
        resp = self.client.get("/api/v1/public/products/suggestions/")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(resp.data["mode"], "quick")
        self.assertTrue(len(resp.data["quick_suggestions"]) >= 4)

    def test_vector_similarity_ranking_uses_stored_float32_embeddings(self):
        from unittest.mock import patch

        from products_core.models import ProductSearchIndex
        from products_core.services.multilingual_search_service import (
            embedding_model_name,
            invalidate_search_caches,
            pack_vector_float32,
        )

        ProductSearchIndex.objects.update_or_create(
            product=self.bed,
            defaults={
                "search_text": "custom",
                "concept_keys": [],
                "embedding_bytes": pack_vector_float32([0.99, 0.1, 0.0, 0.0]),
                "embedding_model": embedding_model_name(),
                "embedding_dimensions": 4,
                "content_hash": "vec-bed",
            },
        )
        ProductSearchIndex.objects.update_or_create(
            product=self.fridge,
            defaults={
                "search_text": "custom",
                "concept_keys": [],
                "embedding_bytes": pack_vector_float32([0.0, 1.0, 0.0, 0.0]),
                "embedding_model": embedding_model_name(),
                "embedding_dimensions": 4,
                "content_hash": "vec-fridge",
            },
        )
        invalidate_search_caches()

        with patch(
            "products_core.services.multilingual_search_service.embed_texts_local",
            return_value=[[1.0, 0.0, 0.0, 0.0]],
        ):
            resp = self.client.get("/api/v1/public/products/", {"search": "sleepingspotxyz"})

        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertEqual(resp.data["search_meta"]["mode"], "hybrid_vector")
        ids = [item["id"] for item in resp.data["results"]]
        self.assertEqual(ids[0], self.bed.id)
        self.assertNotIn(self.fridge.id, ids)

    def test_custom_admin_alias_and_rebuild_command(self):
        from io import StringIO

        from django.core.management import call_command

        from products_core.models import ProductSearchAlias, ProductSearchIndex

        out = StringIO()
        call_command("rebuild_product_search_index", "--skip-vectors", stdout=out)
        self.assertTrue(ProductSearchAlias.objects.count() >= 30)
        self.assertTrue(ProductSearchIndex.objects.filter(product=self.bed).exists())

        ProductSearchAlias.objects.create(
            concept_key="custom-shahi-khat",
            display_label_en="Shahi Bed",
            display_label_bn="শাহী খাট",
            display_label_hi="शाही पलंग",
            match_terms=["sagwan"],
            aliases=["rajapalank", "maharajabed"],
            product=self.bed,
            is_active=True,
        )
        resp = self.client.get("/api/v1/public/products/", {"search": "rajapalank"})
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        self.assertIn(self.bed.id, [item["id"] for item in resp.data["results"]])
