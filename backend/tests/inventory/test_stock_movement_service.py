from datetime import date
from decimal import Decimal

from django.test import TestCase

from inventory.models import InventoryItem, StockMovementType
from inventory.services.stock_service import create_stock_ledger_entry
from tests.helpers import create_admin_user, create_product


class StockMovementServiceTests(TestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="stock_movement_admin", phone="9381500001")
        product = create_product(name="Stock Service Product", product_code="SSP-001", base_price=Decimal("800.00"))
        self.item = InventoryItem.objects.create(
            product=product,
            sku="SSP-SKU-001",
            opening_stock_qty=Decimal("5.000"),
            reorder_level_qty=Decimal("1.000"),
        )

    def test_create_stock_ledger_entry_is_idempotent_by_reference(self):
        first_entry, created = create_stock_ledger_entry(
            inventory_item=self.item,
            movement_type=StockMovementType.ADJUSTMENT_IN,
            movement_date=date(2026, 4, 23),
            quantity_in=Decimal("2.000"),
            reference_model="ManualAdjustment",
            reference_id="MA-001",
            posted_by=self.admin,
        )
        second_entry, created_again = create_stock_ledger_entry(
            inventory_item=self.item,
            movement_type=StockMovementType.ADJUSTMENT_IN,
            movement_date=date(2026, 4, 23),
            quantity_in=Decimal("2.000"),
            reference_model="ManualAdjustment",
            reference_id="MA-001",
            posted_by=self.admin,
        )

        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertEqual(first_entry.id, second_entry.id)

    def test_outbound_delivery_movement_blocks_when_location_stock_insufficient(self):
        with self.assertRaisesMessage(ValueError, "Insufficient stock for outbound movement"):
            create_stock_ledger_entry(
                inventory_item=self.item,
                movement_type=StockMovementType.DELIVERY_OUT,
                movement_date=date(2026, 4, 23),
                quantity_out=Decimal("6.000"),
                reference_model="SubscriptionDelivery",
                reference_id="INV-1:LINE-1",
                posted_by=self.admin,
            )

    def test_create_stock_ledger_entry_falls_back_to_primary_showroom_location(self):
        from branch_control.models import Branch
        from inventory.models import StockLocation

        branch = Branch.objects.filter(is_primary=True).first() or Branch.objects.create(
            code="BR-MAIN-T", name="Main Showroom", is_primary=True
        )
        showroom = StockLocation.objects.create(
            code="MAIN-T",
            name="Main Showroom",
            location_type="SHOWROOM",
            branch=branch,
            is_active=True,
        )
        entry, created = create_stock_ledger_entry(
            inventory_item=self.item,
            movement_type=StockMovementType.SALE_OUT,
            movement_date=date(2026, 12, 13),
            quantity_out=Decimal("1.000"),
            reference_model="BillingInvoiceLine",
            reference_id="8:23",
            notes="INV/FY2026-27/00008",
            posted_by=self.admin,
        )
        self.assertTrue(created)
        self.assertEqual(entry.stock_location_id, showroom.id)

    def test_ledger_list_shows_null_location_rows_supports_multiselect_and_reference_links(self):
        from branch_control.models import Branch
        from inventory.models import StockLedger, StockLocation
        from inventory.services.stock_ledger_service import (
            build_stock_ledger_list,
            export_ledger_csv,
        )

        branch = Branch.objects.filter(is_primary=True).first() or Branch.objects.create(
            code="BR-T2", name="Main Branch", is_primary=True
        )
        loc = StockLocation.objects.create(
            code="LOC-T2",
            name="Main Showroom",
            location_type="SHOWROOM",
            branch=branch,
            is_active=True,
        )

        # Legacy unlocated direct sale row (simulates SL#62 INV/FY2026-27/00008)
        StockLedger.objects.create(
            inventory_item=self.item,
            movement_type=StockMovementType.SALE_OUT,
            movement_date=date(2026, 12, 13),
            quantity_out=Decimal("1.000"),
            stock_location=None,
            reference_model="BillingInvoiceLine",
            reference_id="8:23",
            notes="INV/FY2026-27/00008",
        )
        # Located purchase bill row
        StockLedger.objects.create(
            inventory_item=self.item,
            movement_type=StockMovementType.PURCHASE_IN,
            movement_date=date(2026, 12, 15),
            quantity_in=Decimal("2.000"),
            stock_location=loc,
            reference_model="PurchaseBillLine",
            reference_id="5:13",
            notes="NGP002",
        )
        # Located B2B wholesale sale row
        StockLedger.objects.create(
            inventory_item=self.item,
            movement_type=StockMovementType.SALE_OUT,
            movement_date=date(2026, 12, 13),
            quantity_out=Decimal("1.000"),
            stock_location=None,
            reference_model="B2BVendorSaleLine",
            reference_id="2:4",
            notes="B2B/FY2026-27/00001",
        )

        # Branch filter must NOT hide legacy stock_location=None rows
        data = build_stock_ledger_list(branch_id=branch.id)
        self.assertEqual(data["count"], 3)

        # Multi-select comma-separated movement_type must work
        multi = build_stock_ledger_list(movement_type_filter="SALE_OUT,PURCHASE_IN", branch_id=branch.id)
        self.assertEqual(multi["count"], 3)

        # reference_search matches notes and reference_id
        filtered = build_stock_ledger_list(reference_search="INV/FY2026-27/00008", branch_id=branch.id)
        self.assertEqual(filtered["count"], 1)
        row = filtered["results"][0]
        self.assertEqual(row["source_type"], "DIRECT_SALE")
        self.assertEqual(row["source_href"], "/admin/billing/documents/8")

        # Purchase bill link resolves cleanly
        pb_row = build_stock_ledger_list(reference_search="NGP002", branch_id=branch.id)["results"][0]
        self.assertEqual(pb_row["source_type"], "PURCHASE_BILL")
        self.assertEqual(pb_row["source_href"], "/admin/purchases/bills?search=NGP002")

        # B2B wholesale sale link resolves cleanly
        b2b_row = build_stock_ledger_list(reference_search="B2B/FY2026-27/00001", branch_id=branch.id)["results"][0]
        self.assertEqual(b2b_row["source_type"], "B2B_SALE")
        self.assertEqual(b2b_row["source_href"], "/admin/billing/b2b-sales/2")

        # CSV export exposes linked columns
        csv_rows = export_ledger_csv(branch_id=branch.id)
        self.assertEqual(len(csv_rows), 3)
        self.assertIn("Source Document", csv_rows[0])
        self.assertIn("Linked Contract / Sale", csv_rows[0])
