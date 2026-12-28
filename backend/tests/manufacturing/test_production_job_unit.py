from __future__ import annotations

from decimal import Decimal

from django.test import TestCase

from inventory.models import InventoryItem
from manufacturing.models import ProductionJob
from products_core.models import Product


class ProductionJobUnitTests(TestCase):
    """Unit tests for Manufacturing ProductionJob creation and planned output invariants."""

    def setUp(self):
        self.product = Product.objects.create(
            product_code="MFG-BED-1",
            name="Workshop Teak Bed",
            base_price=Decimal("18000.00"),
            is_active=True,
        )
        self.fg = InventoryItem.objects.create(product=self.product, sku="MFG-BED-1")

    def test_production_job_persists_planned_qty_and_defaults(self):
        job = ProductionJob.objects.create(
            finished_good_inventory_item=self.fg,
            planned_output_qty=Decimal("5.000"),
        )
        self.assertEqual(job.planned_output_qty, Decimal("5.000"))
        self.assertEqual(job.finished_good_inventory_item_id, self.fg.id)
        self.assertIsNotNone(job.created_at)
