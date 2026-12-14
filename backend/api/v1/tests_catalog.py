from __future__ import annotations

from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils.crypto import get_random_string
from rest_framework.test import APIClient

from accounts.models import UserRole
from subscriptions.models import Customer, PlanType, Product
from products_pim.models import (
    AttributeDataType,
    CategoryAttribute,
    PimProduct,
    ProductCategory,
    ProductVariant,
    VariantAttributeValue,
)
from products.services.catalog_browse_service import serialize_catalog_product

User = get_user_model()


def _make_user(role, phone):
    return User.objects.create_user(
        username=f"user_{get_random_string(8)}",
        password="testpass123",
        role=role,
        phone=phone,
    )


def _make_product(code, **flags):
    defaults = {
        "name": f"Product {code}",
        "base_price": Decimal("10000"),
        "category": "Sofa",
        "is_active": True,
        "is_emi_enabled": True,
        "is_rent_enabled": False,
        "is_lease_enabled": False,
        "is_direct_sale_enabled": True,
    }
    defaults.update(flags)
    # Keep plan_type_default consistent with the enabled mode flags so the
    # Product model's own validation accepts the row.
    if defaults["is_emi_enabled"]:
        defaults.setdefault("plan_type_default", PlanType.EMI)
    elif defaults["is_rent_enabled"]:
        defaults.setdefault("plan_type_default", PlanType.RENT)
    elif defaults["is_lease_enabled"]:
        defaults.setdefault("plan_type_default", PlanType.LEASE)
    else:
        defaults["is_emi_enabled"] = True
        defaults.setdefault("plan_type_default", PlanType.EMI)
    product = Product.objects.create(product_code=code, **defaults)
    # Product creation may provision a draft PIM blueprint through the sync
    # signal. Published-catalog fixtures must explicitly publish that record.
    PimProduct.objects.filter(source_product=product).update(is_published=True)
    return product


class CatalogBrowseTests(TestCase):
    def setUp(self):
        self.customer_user = _make_user(UserRole.CUSTOMER, "7300000001")
        Customer.objects.create(user=self.customer_user, name="Cust", phone="7300000001")
        self.partner_user = _make_user(UserRole.PARTNER, "7300000002")
        self.vendor_user = _make_user(UserRole.VENDOR, "7300000003")

        _make_product("T-EMI", category="Sofa", is_emi_enabled=True, is_direct_sale_enabled=False)
        _make_product(
            "T-RENT",
            category="Office",
            is_emi_enabled=False,
            is_rent_enabled=True,
            is_lease_enabled=True,
            is_direct_sale_enabled=True,
        )
        _make_product(
            "T-SALE",
            category="Kitchen",
            is_emi_enabled=False,
            is_lease_enabled=True,
            is_direct_sale_enabled=True,
        )
        # Inactive product must never surface in the approved catalog.
        _make_product("T-INACTIVE", category="Sofa", is_active=False)
        # Discontinued product must be excluded too.
        _make_product("T-DISC", category="Sofa", lifecycle_status="DISCONTINUED")

    def _client(self, user):
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def test_customer_catalog_lists_only_approved_products(self):
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/")
        self.assertEqual(resp.status_code, 200)
        codes = {row["product_code"] for row in resp.data["results"]}
        self.assertEqual(codes, {"T-EMI", "T-RENT", "T-SALE"})

    def test_purpose_filter_emi(self):
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/?purpose=emi")
        codes = {row["product_code"] for row in resp.data["results"]}
        self.assertEqual(codes, {"T-EMI"})

    def test_purpose_filter_rent(self):
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/?purpose=rent")
        codes = {row["product_code"] for row in resp.data["results"]}
        self.assertEqual(codes, {"T-RENT"})

    def test_purchase_request_purpose_covers_all_products(self):
        resp = self._client(self.customer_user).get(
            "/api/v1/customer/catalog/?purpose=purchase_request"
        )
        codes = {row["product_code"] for row in resp.data["results"]}
        self.assertEqual(codes, {"T-EMI", "T-RENT", "T-SALE"})

    def test_category_filter(self):
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/?category=Kitchen")
        codes = {row["product_code"] for row in resp.data["results"]}
        self.assertEqual(codes, {"T-SALE"})

    def test_search_filter(self):
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/?search=T-RENT")
        codes = {row["product_code"] for row in resp.data["results"]}
        self.assertEqual(codes, {"T-RENT"})

    def test_facets_expose_categories_and_purposes(self):
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/facets/")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["total"], 3)
        categories = {row["name"] for row in resp.data["categories"]}
        self.assertEqual(categories, {"Sofa", "Office", "Kitchen"})
        purposes = {row["key"]: row["count"] for row in resp.data["purposes"]}
        self.assertEqual(purposes["emi"], 1)
        self.assertEqual(purposes["rent"], 1)
        self.assertEqual(purposes["purchase_request"], 3)

    def test_partner_and_vendor_can_read_catalog(self):
        for user in (self.partner_user, self.vendor_user):
            role = user.role
            resp = self._client(user).get(
                f"/api/v1/{'partner' if role == UserRole.PARTNER else 'vendor'}/catalog/"
            )
            self.assertEqual(resp.status_code, 200, msg=role)
            self.assertEqual(len(resp.data["results"]), 3)

    def test_customer_cannot_read_partner_catalog(self):
        resp = self._client(self.customer_user).get("/api/v1/partner/catalog/")
        self.assertEqual(resp.status_code, 403)

    def test_draft_pim_product_is_hidden_from_customer_and_partner_catalogs(self):
        draft = _make_product("T-DRAFT")
        PimProduct.objects.filter(source_product=draft).update(is_published=False)

        for role in ("customer", "partner"):
            resp = self._client(
                self.customer_user if role == "customer" else self.partner_user
            ).get(f"/api/v1/{role}/catalog/?search=T-DRAFT")
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.data["results"], [])

    def test_variant_linked_catalog_product_returns_complete_variant_matrix(self):
        base = _make_product("T-MATRIX", category="Beds")
        base_pim = PimProduct.objects.get(source_product=base)
        category = ProductCategory.objects.create(name="Beds", slug="beds")
        base_pim.category = category
        base_pim.is_published = True
        base_pim.save(update_fields=["category", "is_published"])
        size = CategoryAttribute.objects.create(
            category=category,
            name="Size",
            slug="size",
            data_type=AttributeDataType.CHOICE,
            is_variant_defining=True,
        )
        variant_product = _make_product("T-MATRIX-KING", category="Beds")
        variant_product_pim = PimProduct.objects.get(source_product=variant_product)
        variant_product_pim.parent = base_pim
        variant_product_pim.is_published = True
        variant_product_pim.save(update_fields=["parent", "is_published"])
        variant = ProductVariant.objects.create(
            product=base_pim,
            operational_product=variant_product,
            sku="T-MATRIX-KING",
            price=Decimal("12000"),
        )
        VariantAttributeValue.objects.create(
            variant=variant,
            attribute=size,
            value_text="King",
        )

        payload = serialize_catalog_product(variant_product)
        self.assertEqual(payload["pim_variants"][0]["sku"], "T-MATRIX-KING")
        self.assertEqual(payload["pim_variants"][0]["attributes"], {"Size": "King"})
        self.assertEqual(payload["base_specs"], {"Size": "King"})

    @override_settings(DEBUG=True)
    def test_seed_catalog_demo_command_is_idempotent(self):
        call_command("seed_catalog_demo", "--confirm")
        first = Product.objects.filter(product_code__startswith="CAT-").count()
        self.assertGreaterEqual(first, 10)
        # Re-run must update in place, not duplicate.
        call_command("seed_catalog_demo", "--confirm")
        second = Product.objects.filter(product_code__startswith="CAT-").count()
        self.assertEqual(first, second)
        # Every seeded product is visible in the approved catalog.
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/?page_size=100")
        seeded = [r for r in resp.data["results"] if r["product_code"].startswith("CAT-")]
        self.assertEqual(len(seeded), first)

    def test_purposes_serialized_per_product(self):
        resp = self._client(self.customer_user).get("/api/v1/customer/catalog/?category=Office")
        row = resp.data["results"][0]
        keys = {p["key"] for p in row["purposes"]}
        self.assertEqual(keys, {"rent", "lease", "direct_sale", "purchase_request"})


class GlobalOperationalProductMetadataTests(TestCase):
    def setUp(self):
        self.admin_user = _make_user(UserRole.ADMIN, "7300000099")
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin_user)

    def test_variant_thumbnails_full_pim_name_and_attributes_across_operational_endpoints(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from inventory.services.inventory_profile_service import prepare_inventory_profile_for_product
        from products_pim.models import ProductAttribute, ProductMediaItem, MediaKind, MediaScope

        tiny_gif = (
            b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04"
            b"\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
        )

        cat, _ = ProductCategory.objects.get_or_create(name="Wardrobe", defaults={"slug": "wardrobe"})
        mat_attr = CategoryAttribute.objects.create(
            category=cat,
            name="Base Material",
            slug="base-material",
            data_type=AttributeDataType.CHOICE,
            is_variant_defining=True,
        )
        storage_attr = CategoryAttribute.objects.create(
            category=cat,
            name="Storage",
            slug="storage",
            data_type=AttributeDataType.BOOLEAN,
            is_variant_defining=True,
        )
        frame_attr = CategoryAttribute.objects.create(
            category=cat,
            name="Frame Design",
            slug="frame-design",
            data_type=AttributeDataType.TEXT,
            is_variant_defining=False,
        )

        base_pim = PimProduct.objects.create(
            code="ALNA-BASE",
            name="Alna",
            category=cat,
            is_published=True,
            is_active=True,
        )
        ProductAttribute.objects.create(
            product=base_pim,
            attribute=frame_attr,
            value_text="Classic Arch",
        )
        # Shared blueprint hero image
        ProductMediaItem.objects.create(
            product=base_pim,
            kind=MediaKind.IMAGE,
            scope=MediaScope.ALL_VARIANTS,
            is_hero=True,
            file=SimpleUploadedFile("alna_base.gif", tiny_gif, content_type="image/gif"),
        )

        # Variant 1 has its own variant-scoped photo
        op_var1 = _make_product(
            "ALNA-VAR-1",
            name="Alna (Base Material: Teak Wood, Storage: Yes)",
            category="Wardrobe",
            base_specs={"base-material": "Teak Wood", "storage": True},
        )
        var1 = ProductVariant.objects.create(
            product=base_pim,
            operational_product=op_var1,
            sku="ALNA-VAR-1",
            price=Decimal("15000"),
            is_active=True,
        )
        VariantAttributeValue.objects.create(variant=var1, attribute=mat_attr, value_text="Teak Wood")
        VariantAttributeValue.objects.create(variant=var1, attribute=storage_attr, value_boolean=True)
        ProductMediaItem.objects.create(
            product=base_pim,
            variant=var1,
            kind=MediaKind.IMAGE,
            scope=MediaScope.VARIANT,
            is_hero=True,
            file=SimpleUploadedFile("alna_var1.gif", tiny_gif, content_type="image/gif"),
        )
        prepare_inventory_profile_for_product(product_id=op_var1.id, stock_tracking_enabled=True)

        # Variant 2 has no own photo -> inherits blueprint image
        op_var2 = _make_product(
            "ALNA-VAR-2",
            name="Alna",
            category="Wardrobe",
        )
        var2 = ProductVariant.objects.create(
            product=base_pim,
            operational_product=op_var2,
            sku="ALNA-VAR-2",
            price=Decimal("12000"),
            is_active=True,
        )
        VariantAttributeValue.objects.create(variant=var2, attribute=mat_attr, value_text="Particle Board")
        VariantAttributeValue.objects.create(variant=var2, attribute=storage_attr, value_boolean=False)
        prepare_inventory_profile_for_product(product_id=op_var2.id, stock_tracking_enabled=True)

        # 1. Billing / Direct Sale / ProductSpecSearch endpoint (including attribute search by "Teak")
        billing_resp = self.client.get("/api/v1/admin/billing/products/search/?q=Teak&include_inventory=true")
        self.assertEqual(billing_resp.status_code, 200)
        b_row = next(r for r in billing_resp.data["results"] if r["id"] == op_var1.id)
        self.assertEqual(b_row["name"], "Alna (Base Material: Teak Wood, Storage: Yes)")
        self.assertIn("alna_var1", b_row["thumbnail_url"])
        self.assertEqual(b_row["attributes"]["Base Material"], "Teak Wood")
        self.assertEqual(b_row["attributes"]["Storage"], "Yes")
        self.assertEqual(b_row["attributes"]["Frame Design"], "Classic Arch")

        # 2. InventoryItem list endpoint (SearchableItemSelect -> Purchase Bills / Adjustments / Vendor Products)
        inv_resp = self.client.get("/api/v1/admin/inventory/items/?search=ALNA-VAR")
        self.assertEqual(inv_resp.status_code, 200)
        inv_map = {r["product_code"]: r for r in inv_resp.data["results"]}
        self.assertEqual(inv_map["ALNA-VAR-1"]["product_name"], "Alna (Base Material: Teak Wood, Storage: Yes)")
        self.assertIn("alna_var1", inv_map["ALNA-VAR-1"]["thumbnail_url"])
        self.assertEqual(inv_map["ALNA-VAR-1"]["attributes"]["Base Material"], "Teak Wood")
        # Inherits parent photo & enriches full PIM name on ALNA-VAR-2 even though Product.name was "Alna"
        self.assertEqual(inv_map["ALNA-VAR-2"]["product_name"], "Alna (Base Material: Particle Board, Storage: No)")
        self.assertIn("alna_base", inv_map["ALNA-VAR-2"]["thumbnail_url"])

        # 3. Inventory smart lookup endpoint (ProductPickerCombobox -> Opening Stock / BOM / Jobs / Reversals)
        smart_resp = self.client.get("/api/v1/admin/inventory/items/search/?q=Teak&include_draft=1")
        self.assertEqual(smart_resp.status_code, 200)
        s_row = next(r for r in smart_resp.data["results"] if r["product_id"] == op_var1.id)
        self.assertEqual(s_row["product_name"], "Alna (Base Material: Teak Wood, Storage: Yes)")
        self.assertIn("alna_var1", s_row["thumbnail_url"])
        self.assertEqual(s_row["attributes"]["Storage"], "Yes")

        # 4. Attachment product search (RelatedProductsSection)
        attach_resp = self.client.get("/api/v1/admin/products/search-for-attachment/?q=Particle")
        self.assertEqual(attach_resp.status_code, 200)
        a_row = next(r for r in attach_resp.data["results"] if r["id"] == op_var2.id)
        self.assertEqual(a_row["name"], "Alna (Base Material: Particle Board, Storage: No)")
        self.assertIn("alna_base", a_row["thumbnail_url"])
        self.assertEqual(a_row["attributes"]["Frame Design"], "Classic Arch")
