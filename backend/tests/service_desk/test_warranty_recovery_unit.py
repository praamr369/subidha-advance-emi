from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from accounting.models import Vendor
from products_core.models import Product
from service_desk.models import ServiceDeskCase, WarrantyClaim

User = get_user_model()


class WarrantyVendorRecoveryIntegrationTests(APITestCase):
    """Integration tests for Service Desk Warranty Claim -> Vendor Recovery lifecycle."""

    def setUp(self):
        self.admin = User.objects.create_superuser(username="sd_adm", password="p", phone="9300000001", email="sd@t.com")
        self.product = Product.objects.create(product_code="SD-P1", name="Sofa 3S", base_price=Decimal("16000.00"), is_active=True)
        self.vendor = Vendor.objects.create(name="Foam Supplier", vendor_code="V-SD-1")
        self.case = ServiceDeskCase.objects.create(issue_summary="Cushion sag", product=self.product)
        self.claim = WarrantyClaim.objects.create(
            service_case=self.case,
            product=self.product,
            vendor=self.vendor,
            warranty_start_date=date.today() - timedelta(days=30),
            warranty_end_date=date.today() + timedelta(days=335),
            defect_description="Foam sag",
            defect_date_discovered=date.today(),
        )

    def test_vendor_recovery_auto_status_transitions_and_pk_detail(self):
        self.client.force_authenticate(user=self.admin)

        r1 = self.client.patch(
            f"/api/v1/admin/ops/warranty-vendor-recovery/{self.claim.id}/",
            {"vendor_recovery_expected": "2000.00", "vendor_recovery_received": "0.00"},
            format="json",
        )
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.data["vendor_recovery_status"], "PENDING")
        self.assertEqual(r1.data["pending_recovery"], "2000.00")

        r2 = self.client.patch(
            f"/api/v1/admin/ops/warranty-vendor-recovery/{self.claim.id}/",
            {"vendor_recovery_received": "800.00", "vendor_credit_note_ref": "CN-10"},
            format="json",
        )
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.data["vendor_recovery_status"], "PARTIAL")
        self.assertEqual(r2.data["pending_recovery"], "1200.00")

        r3 = self.client.patch(
            f"/api/v1/admin/ops/warranty-vendor-recovery/{self.claim.id}/",
            {"vendor_recovery_received": "2000.00"},
            format="json",
        )
        self.assertEqual(r3.status_code, 200)
        self.assertEqual(r3.data["vendor_recovery_status"], "RECOVERED")

        rg = self.client.get(f"/api/v1/admin/ops/warranty-vendor-recovery/{self.claim.id}/")
        self.assertEqual(rg.status_code, 200)
        self.assertEqual(rg.data["vendor_credit_note_ref"], "CN-10")
