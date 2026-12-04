from decimal import Decimal

from rest_framework import status
from rest_framework.test import APITestCase

from products_pim.models import PimProduct, ProductCategory
from tests.helpers import create_admin_user

URL = "/api/v1/pim/products/"


class PimTreePagingTests(APITestCase):
    """The admin PIM tree pages through blueprints and loads their variant SKUs per page."""

    def setUp(self):
        super().setUp()
        self.client.force_authenticate(user=create_admin_user(username="tree_admin", phone="9364000881"))
        self.category = ProductCategory.objects.create(name="Beds Tree", slug="beds-tree")
        self.bed = self._pim("TR-BED", "Alpha Bed", published=True)
        self.king = self._pim("TR-BED-K", "Alpha Bed King", parent=self.bed)
        self.queen = self._pim("TR-BED-Q", "Alpha Bed Queen", parent=self.bed)
        self.sofa = self._pim("TR-SOFA", "Beta Sofa")

    def _pim(self, code, name, *, parent=None, published=False):
        return PimProduct.objects.create(
            code=code, name=name, category=self.category, parent=parent,
            base_price=Decimal("1000"), is_published=published,
        )

    def _codes(self, response):
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        rows = response.data.get("results", response.data)
        return [r["code"] for r in rows]

    def test_roots_only_lists_blueprints_without_their_skus(self):
        codes = self._codes(self.client.get(URL, {"roots_only": "true", "category": self.category.id}))

        self.assertEqual(sorted(codes), ["TR-BED", "TR-SOFA"])

    def test_blueprints_page_through(self):
        first = self.client.get(URL, {"roots_only": "true", "category": self.category.id, "page_size": 1})
        second = self.client.get(
            URL, {"roots_only": "true", "category": self.category.id, "page_size": 1, "page": 2}
        )

        self.assertEqual(first.data["count"], 2)
        self.assertEqual(len(first.data["results"]), 1)
        self.assertNotEqual(self._codes(first), self._codes(second))

    def test_sku_search_finds_its_blueprint_once(self):
        codes = self._codes(self.client.get(URL, {"roots_only": "true", "search": "TR-BED-K"}))

        self.assertEqual(codes, ["TR-BED"])

    def test_name_search_matching_several_skus_does_not_duplicate(self):
        codes = self._codes(self.client.get(URL, {"roots_only": "true", "search": "Alpha Bed"}))

        self.assertEqual(codes, ["TR-BED"])

    def test_parent_filter_returns_skus_of_the_page(self):
        codes = self._codes(self.client.get(URL, {"parent": f"{self.bed.id},{self.sofa.id}"}))

        self.assertEqual(sorted(codes), ["TR-BED-K", "TR-BED-Q"])

    def test_plain_list_is_unchanged(self):
        codes = self._codes(self.client.get(URL, {"category": self.category.id, "page_size": 50}))

        self.assertEqual(len(codes), 4)

    def test_tree_summary_counts(self):
        response = self.client.get(f"{URL}tree_summary/", {"category": self.category.id})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            response.data, {"blueprints": 2, "published": 1, "draft": 1, "variant_skus": 2}
        )

    def test_tree_summary_follows_search(self):
        response = self.client.get(f"{URL}tree_summary/", {"search": "Beta"})

        self.assertEqual(response.data["blueprints"], 1)
        self.assertEqual(response.data["variant_skus"], 0)

    def test_stock_quantity_and_in_stock_filter(self):
        from inventory.models import InventoryItem
        from products_core.models import Product

        # Create operational product with inventory item for king variant
        core_prod = Product.objects.create(
            name="Alpha Bed King Master",
            product_code="TR-BED-K",
            base_price=Decimal("1500"),
        )
        self.king.source_product = core_prod
        self.king.save(update_fields=["source_product"])

        InventoryItem.objects.create(
            product=core_prod,
            sku="TR-BED-K",
            opening_stock_qty=Decimal("4.000"),
        )

        # Check list response includes current_stock_qty
        resp = self.client.get(URL, {"category": self.category.id})
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        results = resp.data.get("results", resp.data)
        by_code = {r["code"]: r for r in results}

        # King variant has stock 4
        self.assertEqual(by_code["TR-BED-K"]["current_stock_qty"], 4)
        # Queen variant has stock 0
        self.assertEqual(by_code["TR-BED-Q"]["current_stock_qty"], 0)
        # Parent blueprint rolls up child variant stock (4)
        self.assertEqual(by_code["TR-BED"]["current_stock_qty"], 4)
        # Sofa has stock 0
        self.assertEqual(by_code["TR-SOFA"]["current_stock_qty"], 0)

        # Filter in_stock=true
        in_stock_resp = self.client.get(URL, {"in_stock": "true", "category": self.category.id})
        in_stock_codes = self._codes(in_stock_resp)
        self.assertIn("TR-BED-K", in_stock_codes)
        self.assertIn("TR-BED", in_stock_codes)
        self.assertNotIn("TR-BED-Q", in_stock_codes)
        self.assertNotIn("TR-SOFA", in_stock_codes)

    def test_pim_product_type_classification_and_sync(self):
        from products_core.models import Product
        from products_pim.models import PimProduct
        from products_pim.services.core import infer_product_type, ensure_pim_product_for_product

        # 1. Test inference for Commercial Plyboard items
        ply1 = Product.objects.create(
            name='Commercial Plyboard 78"*36"*16mm',
            product_code="COMM-PLYB-7836",
            base_price=Decimal("1250"),
        )
        ply2 = Product.objects.create(
            name='Commercial Plyboard 78"*48"*16mm',
            product_code="COMM-PLYB-7848",
            base_price=Decimal("1650"),
        )
        self.assertEqual(infer_product_type(ply1), "ACCESSORY")
        self.assertEqual(infer_product_type(ply2), "ACCESSORY")

        # 2. Test ensure_pim_product_for_product creates them as ACCESSORY
        pim_ply1 = ensure_pim_product_for_product(ply1)
        self.assertIsNotNone(pim_ply1)
        self.assertEqual(pim_ply1.product_type, "ACCESSORY")

        # 3. Test API filtering by product_type/type
        resp = self.client.get(URL, {"type": "ACCESSORY"})
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        codes = self._codes(resp)
        self.assertIn("COMM-PLYB-7836", codes)
        self.assertNotIn("TR-BED", codes)

        resp2 = self.client.get(URL, {"product_type": "ACCESSORY"})
        self.assertEqual(resp2.status_code, status.HTTP_200_OK)
        codes2 = self._codes(resp2)
        self.assertIn("COMM-PLYB-7836", codes2)

        # 4. Test updating product_type via API syncs to source_product and child variants
        detail_url = f"{URL}{pim_ply1.id}/"
        update_resp = self.client.patch(detail_url, {"product_type": "RAW_MATERIAL"})
        self.assertEqual(update_resp.status_code, status.HTTP_200_OK)
        pim_ply1.refresh_from_db()
        self.assertEqual(pim_ply1.product_type, "RAW_MATERIAL")
        ply1.refresh_from_db()
        self.assertEqual(ply1.item_type, "RAW_MATERIAL")

        # 5. Test updating to FINISHED_GOOD succeeds and is NOT reverted by heuristics
        update_fg_resp = self.client.patch(detail_url, {"product_type": "FINISHED_GOOD"})
        self.assertEqual(update_fg_resp.status_code, status.HTTP_200_OK)
        pim_ply1.refresh_from_db()
        self.assertEqual(pim_ply1.product_type, "FINISHED_GOOD")
        ply1.refresh_from_db()
        self.assertEqual(ply1.item_type, "FINISHED_GOOD")

        # 6. Test finished furniture with material keywords (e.g. PlyBoard & Laminates Bed) infers FINISHED_GOOD
        bed_prod = Product.objects.create(
            name="PlyBoard & Laminates Bed",
            product_code="PLYBOARDLAMI-0001",
            category="Furniture / Bed",
            base_price=Decimal("18500"),
        )
        self.assertEqual(infer_product_type(bed_prod), "FINISHED_GOOD")
        pim_bed = ensure_pim_product_for_product(bed_prod)
        self.assertEqual(pim_bed.product_type, "FINISHED_GOOD")

    def test_list_serializes_variant_id_and_scoped_media_items(self):
        from products_pim.models import MediaKind, MediaScope, ProductMediaItem, ProductVariant

        v_king = ProductVariant.objects.create(product=self.bed, sku="TR-BED-K", price=Decimal("1200"))
        v_queen = ProductVariant.objects.create(product=self.bed, sku="TR-BED-Q", price=Decimal("1100"))

        base_img = ProductMediaItem.objects.create(
            product=self.bed,
            kind=MediaKind.IMAGE,
            scope=MediaScope.ALL_VARIANTS,
            file="https://cdn.example.com/bed-base.jpg",
            is_hero=True,
        )
        king_img_1 = ProductMediaItem.objects.create(
            product=self.bed,
            variant=v_king,
            kind=MediaKind.IMAGE,
            scope=MediaScope.VARIANT,
            file="https://cdn.example.com/bed-king-1.jpg",
            is_hero=True,
        )
        king_img_2 = ProductMediaItem.objects.create(
            product=self.bed,
            variant=v_king,
            kind=MediaKind.IMAGE,
            scope=MediaScope.VARIANT,
            file="https://cdn.example.com/bed-king-2.jpg",
            is_hero=False,
        )
        king_vid = ProductMediaItem.objects.create(
            product=self.bed,
            variant=v_king,
            kind=MediaKind.VIDEO,
            scope=MediaScope.VARIANT,
            file="https://cdn.example.com/bed-king.mp4",
        )
        queen_img = ProductMediaItem.objects.create(
            product=self.bed,
            variant=v_queen,
            kind=MediaKind.IMAGE,
            scope=MediaScope.VARIANT,
            file="https://cdn.example.com/bed-queen.jpg",
            is_hero=True,
        )

        # Calling set_hero on queen must not clear king's hero image
        hero_resp = self.client.post(f"/api/v1/pim/media/{queen_img.id}/set_hero/")
        self.assertEqual(hero_resp.status_code, status.HTTP_200_OK)
        king_img_1.refresh_from_db()
        base_img.refresh_from_db()
        self.assertTrue(king_img_1.is_hero)
        self.assertTrue(base_img.is_hero)

        resp = self.client.get(URL, {"category": self.category.id, "page_size": 50})
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        rows = resp.data.get("results", resp.data)
        by_code = {r["code"]: r for r in rows}

        # Base product exposes own shared media
        base_media = by_code["TR-BED"]["media_items"]
        self.assertEqual([m["id"] for m in base_media], [base_img.id])
        self.assertEqual(by_code["TR-BED"]["image"], "https://cdn.example.com/bed-base.jpg")

        # King variant exposes variant_id, own 2 images + 1 video (with inherited base media marked inherited=True)
        king_row = by_code["TR-BED-K"]
        self.assertEqual(king_row["variant_id"], v_king.id)
        self.assertEqual(king_row["image"], "https://cdn.example.com/bed-king-1.jpg")
        own_king_ids = [m["id"] for m in king_row["media_items"] if m["is_own"]]
        self.assertEqual(set(own_king_ids), {king_img_1.id, king_img_2.id, king_vid.id})
        inherited_king_ids = [m["id"] for m in king_row["media_items"] if m["inherited"]]
        self.assertEqual(inherited_king_ids, [base_img.id])

        # Delete king video via /api/v1/pim/media/{id}/
        del_resp = self.client.delete(f"/api/v1/pim/media/{king_vid.id}/")
        self.assertEqual(del_resp.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(ProductMediaItem.objects.filter(id=king_vid.id).exists())

    def test_multipart_media_upload_and_legacy_clear(self):
        import io
        import tempfile
        from PIL import Image
        from django.core.files.uploadedfile import SimpleUploadedFile
        from django.test import override_settings
        from products_pim.models import MediaKind, MediaScope, ProductMediaItem, ProductVariant

        v_king = ProductVariant.objects.create(
            product=self.bed,
            sku="TR-BED-K",
            price=Decimal("1200"),
            image="https://cdn.example.com/legacy-king.jpg",
            video="https://cdn.example.com/legacy-king.mp4",
        )

        img_buf = io.BytesIO()
        Image.new("RGB", (4, 4), color=(12, 85, 160)).save(img_buf, format="PNG")
        img_file = SimpleUploadedFile("variant-photo.png", img_buf.getvalue(), content_type="image/png")
        vid_file = SimpleUploadedFile("variant-demo.mp4", b"\x00\x00\x00\x18ftypmp42", content_type="video/mp4")

        with tempfile.TemporaryDirectory() as media_dir:
            with override_settings(MEDIA_ROOT=media_dir):
                # 1. Multipart variant image upload with hero flag
                up_img = self.client.post(
                    "/api/v1/pim/media/",
                    {
                        "product": self.bed.id,
                        "variant": v_king.id,
                        "kind": MediaKind.IMAGE,
                        "scope": MediaScope.VARIANT,
                        "is_hero": "true",
                        "file": img_file,
                    },
                    format="multipart",
                    HTTP_HOST="127.0.0.1:8000",
                )
                self.assertEqual(up_img.status_code, status.HTTP_201_CREATED, up_img.data)
                self.assertTrue(up_img.data["is_hero"])
                self.assertEqual(up_img.data["variant"], v_king.id)
                self.assertIn("/pim/gallery/", up_img.data["file_url"])

                # 2. Multipart variant video upload
                up_vid = self.client.post(
                    "/api/v1/pim/media/",
                    {
                        "product": self.bed.id,
                        "variant": v_king.id,
                        "kind": MediaKind.VIDEO,
                        "scope": MediaScope.VARIANT,
                        "file": vid_file,
                    },
                    format="multipart",
                    HTTP_HOST="127.0.0.1:8000",
                )
                self.assertEqual(up_vid.status_code, status.HTTP_201_CREATED, up_vid.data)
                self.assertEqual(up_vid.data["kind"], MediaKind.VIDEO)

                # 3. Verify tree endpoint returns newly uploaded + legacy media items
                list_resp = self.client.get(URL, {"parent": self.bed.id, "page_size": 50})
                self.assertEqual(list_resp.status_code, status.HTTP_200_OK)
                king_row = next(r for r in list_resp.data["results"] if r["code"] == "TR-BED-K")
                own_sources = [(m["kind"], m["source"]) for m in king_row["media_items"] if m["is_own"]]
                self.assertIn(("IMAGE", "media_item"), own_sources)
                self.assertIn(("VIDEO", "media_item"), own_sources)
                self.assertIn(("IMAGE", "variant_image"), own_sources)
                self.assertIn(("VIDEO", "variant_video"), own_sources)

                # 4. Clear legacy variant image and video via PATCH null
                clr_resp = self.client.patch(
                    f"/api/v1/pim/variants/{v_king.id}/",
                    {"image": None, "video": None},
                    format="json",
                )
                self.assertEqual(clr_resp.status_code, status.HTTP_200_OK, clr_resp.data)
                v_king.refresh_from_db()
                self.assertIsNone(v_king.image)
                self.assertIsNone(v_king.video)

                # 5. Clear legacy product image via PATCH null
                bed_img = SimpleUploadedFile("base.png", img_buf.getvalue(), content_type="image/png")
                self.bed.image.save("base.png", bed_img, save=True)
                clr_prod = self.client.patch(f"{URL}{self.bed.id}/", {"image": None}, format="json")
                self.assertEqual(clr_prod.status_code, status.HTTP_200_OK, clr_prod.data)
                self.bed.refresh_from_db()
                self.assertFalse(bool(self.bed.image))
