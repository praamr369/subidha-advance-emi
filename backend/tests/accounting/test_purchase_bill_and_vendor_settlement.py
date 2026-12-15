from datetime import date
from decimal import Decimal

from django.test import TestCase

from accounting.models import (
    ChartOfAccount,
    ChartOfAccountType,
    FinanceAccount,
    FinanceAccountKind,
    Vendor,
    VendorLedgerEntry,
    VendorSettlement,
)
from accounting.services.purchase_bill_posting_service import approve_purchase_bill, post_purchase_bill_from_accounting
from accounting.services.vendor_settlement_service import post_vendor_settlement
from accounting.services.vendor_ledger_service import get_vendor_outstanding
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    PurchaseBill,
    PurchaseBillLine,
    PurchaseBillStatus,
    StockLedger,
    StockMovementType,
)
from inventory.services.stock_service import upsert_purchase_bill_draft
from tests.helpers import create_admin_user, create_product, ensure_test_accounting_posting_prerequisites


class PurchaseBillAndVendorSettlementTests(TestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="purchase_bill_admin", phone="9381300001")
        ensure_test_accounting_posting_prerequisites(date(2026, 4, 20), performed_by=self.admin)
        product = create_product(name="Purchase Item", product_code="PB-001", base_price=Decimal("1000.00"))
        self.item = InventoryItem.objects.create(
            product=product,
            sku="PB-SKU-001",
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            opening_stock_qty=Decimal("2.000"),
            reorder_level_qty=Decimal("1.000"),
            standard_unit_cost=Decimal("700.00"),
        )
        self.vendor = Vendor.objects.create(name="Vendor One", phone="8800000001")
        cash_chart = ChartOfAccount.objects.create(
            code="PB-CASH-001",
            name="Purchase Cash",
            account_type=ChartOfAccountType.ASSET,
        )
        self.cash_account = FinanceAccount.objects.create(
            name="Purchase Cash Counter",
            kind=FinanceAccountKind.CASH,
            chart_account=cash_chart,
            opening_balance=Decimal("0.00"),
        )

    def test_purchase_bill_posting_and_vendor_settlement(self):
        purchase_bill = upsert_purchase_bill_draft(
            bill_no="PB-202604-001",
            bill_date=date(2026, 4, 20),
            vendor=self.vendor,
            tax_mode="GST",
            finance_account=self.cash_account,
            lines=[
                {
                    "inventory_item": self.item,
                    "description": "Purchase line",
                    "quantity": Decimal("1.000"),
                    "unit_cost": Decimal("1000.00"),
                    "tax_amount": Decimal("180.00"),
                }
            ],
            performed_by=self.admin,
        )
        self.assertEqual(purchase_bill.status, PurchaseBillStatus.DRAFT)
        self.assertEqual(purchase_bill.subtotal, Decimal("1000.00"))
        self.assertEqual(purchase_bill.tax_total, Decimal("180.00"))
        self.assertEqual(purchase_bill.grand_total, Decimal("1180.00"))

        purchase_bill, approved = approve_purchase_bill(
            purchase_bill_id=purchase_bill.id,
            approved_by=self.admin,
        )
        self.assertTrue(approved)
        self.assertEqual(purchase_bill.status, PurchaseBillStatus.APPROVED)

        purchase_bill, posted = post_purchase_bill_from_accounting(
            purchase_bill_id=purchase_bill.id,
            posted_by=self.admin,
        )
        self.assertTrue(posted)
        self.assertEqual(purchase_bill.status, PurchaseBillStatus.POSTED)
        self.assertIsNotNone(purchase_bill.posted_journal_entry_id)
        self.assertTrue(
          StockLedger.objects.filter(
              inventory_item=self.item,
              movement_type=StockMovementType.PURCHASE_IN,
              reference_model="PurchaseBillLine",
          ).exists()
        )
        pb_line = PurchaseBillLine.objects.filter(purchase_bill=purchase_bill).order_by("id").first()
        self.assertIsNotNone(pb_line)
        self.assertTrue(
            StockLedger.objects.filter(
                inventory_item=self.item,
                movement_type=StockMovementType.PURCHASE_IN,
                reference_model="PurchaseBillLine",
                reference_id=f"{purchase_bill.id}:{pb_line.id}",
            ).exists()
        )

        settlement = VendorSettlement.objects.create(
            vendor=self.vendor,
            settlement_date=date(2026, 4, 21),
            amount=Decimal("1180.00"),
            finance_account=self.cash_account,
            purchase_bill=purchase_bill,
        )
        settlement, settlement_posted = post_vendor_settlement(
            vendor_settlement_id=settlement.id,
            posted_by=self.admin,
        )
        self.assertTrue(settlement_posted)
        self.assertEqual(settlement.status, "POSTED")
        self.assertEqual(
            sum(item.debit_amount for item in settlement.posted_journal_entry.lines.all()),
            sum(item.credit_amount for item in settlement.posted_journal_entry.lines.all()),
        )
        self.assertTrue(
            VendorLedgerEntry.objects.filter(
                vendor=self.vendor,
                entry_type="PAYMENT_TO_VENDOR",
                source_type="VENDOR_SETTLEMENT",
                source_id=settlement.id,
                credit=Decimal("1180.00"),
            ).exists()
        )
        self.assertEqual(Decimal(get_vendor_outstanding(self.vendor)["outstanding"]), Decimal("0.00"))

        overpayment = VendorSettlement.objects.create(
            vendor=self.vendor,
            settlement_date=date(2026, 4, 22),
            amount=Decimal("1.00"),
            finance_account=self.cash_account,
            purchase_bill=purchase_bill,
        )
        with self.assertRaisesMessage(ValueError, "exceeds purchase bill outstanding"):
            post_vendor_settlement(vendor_settlement_id=overpayment.id, posted_by=self.admin)

    def test_purchase_bill_with_service_van_fare_line_posts_full_amount_without_stock_movement(self):
        purchase_bill = upsert_purchase_bill_draft(
            bill_no="PB-202604-002",
            bill_date=date(2026, 4, 25),
            vendor=self.vendor,
            tax_mode="NON_GST",
            lines=[
                {
                    "line_type": "GOODS",
                    "inventory_item": self.item,
                    "description": "Teak Wood Plank",
                    "quantity": Decimal("2.000"),
                    "unit_cost": Decimal("500.00"),
                    "tax_amount": Decimal("0.00"),
                },
                {
                    "line_type": "SERVICE",
                    "inventory_item": None,
                    "description": "Van Fare (Tempo Transport)",
                    "quantity": Decimal("1.000"),
                    "unit_cost": Decimal("350.00"),
                    "tax_amount": Decimal("0.00"),
                },
            ],
            performed_by=self.admin,
        )
        self.assertEqual(purchase_bill.subtotal, Decimal("1350.00"))
        self.assertEqual(purchase_bill.grand_total, Decimal("1350.00"))
        self.assertEqual(purchase_bill.lines.count(), 2)

        purchase_bill, _ = approve_purchase_bill(
            purchase_bill_id=purchase_bill.id,
            approved_by=self.admin,
        )
        purchase_bill, posted = post_purchase_bill_from_accounting(
            purchase_bill_id=purchase_bill.id,
            posted_by=self.admin,
        )
        self.assertTrue(posted)
        self.assertIsNotNone(purchase_bill.posted_journal_entry_id)

        je = purchase_bill.posted_journal_entry
        self.assertEqual(
            sum(line.debit_amount for line in je.lines.all()),
            Decimal("1350.00"),
        )
        self.assertEqual(
            sum(line.credit_amount for line in je.lines.all()),
            Decimal("1350.00"),
        )

        # Only GOODS line creates a StockLedger row; SERVICE line does not.
        goods_line = purchase_bill.lines.get(line_type="GOODS")
        service_line = purchase_bill.lines.get(line_type="SERVICE")
        self.assertTrue(
            StockLedger.objects.filter(
                reference_model="PurchaseBillLine",
                reference_id=f"{purchase_bill.id}:{goods_line.id}",
            ).exists()
        )
        self.assertFalse(
            StockLedger.objects.filter(
                reference_model="PurchaseBillLine",
                reference_id=f"{purchase_bill.id}:{service_line.id}",
            ).exists()
        )

        # Full bill amount (goods + van fare) is settled against the vendor.
        settlement = VendorSettlement.objects.create(
            vendor=self.vendor,
            settlement_date=date(2026, 4, 26),
            amount=Decimal("1350.00"),
            finance_account=self.cash_account,
            purchase_bill=purchase_bill,
        )
        settlement, settlement_posted = post_vendor_settlement(
            vendor_settlement_id=settlement.id,
            posted_by=self.admin,
        )
        self.assertTrue(settlement_posted)
        self.assertEqual(Decimal(get_vendor_outstanding(self.vendor)["outstanding"]), Decimal("0.00"))

    def test_purchase_bill_and_inventory_item_list_endpoints_hydrate_without_n_plus_one(self):
        from datetime import timedelta
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        from rest_framework.test import APIClient
        from inventory.models import (
            FinishedGoodAccessoryLink,
            InventoryLot,
            StockLocation,
            VendorBill,
            VendorBillLine,
        )

        client = APIClient()
        client.force_authenticate(user=self.admin)

        loc = StockLocation.objects.create(
            code="PB-WH-1",
            name="PB Warehouse",
            location_type="WAREHOUSE",
            is_active=True,
        )
        fg_product = create_product(name="Finished Bed", product_code="PB-FG-1", base_price=Decimal("5000.00"))
        fg_item = InventoryItem.objects.create(
            product=fg_product,
            sku="PB-FG-SKU-1",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            opening_stock_qty=Decimal("3.000"),
            reorder_level_qty=Decimal("1.000"),
            default_stock_location=loc,
            lot_tracking_enabled=True,
            expiry_tracking_enabled=True,
        )
        acc_product = create_product(name="Bed Rail", product_code="PB-ACC-1", base_price=Decimal("500.00"))
        acc_item = InventoryItem.objects.create(
            product=acc_product,
            sku="PB-ACC-SKU-1",
            stock_item_type=InventoryItemType.ACCESSORY,
            opening_stock_qty=Decimal("1.000"),
            default_stock_location=loc,
        )
        FinishedGoodAccessoryLink.objects.create(
            finished_good=fg_item,
            accessory=acc_item,
            charge_mode="FREE",
            quantity=Decimal("1.000"),
        )
        InventoryLot.objects.create(
            inventory_item=fg_item,
            stock_location=loc,
            lot_code="PB-LOT-1",
            received_date=date(2026, 4, 1),
            expiry_date=date.today() + timedelta(days=10),
        )

        bill = upsert_purchase_bill_draft(
            bill_no="PB-202604-API-1",
            bill_date=date(2026, 4, 20),
            vendor=self.vendor,
            tax_mode="NON_GST",
            stock_location=loc,
            finance_account=self.cash_account,
            lines=[
                {
                    "inventory_item": fg_item,
                    "description": "Bed",
                    "quantity": Decimal("2.000"),
                    "unit_cost": Decimal("1000.00"),
                    "tax_amount": Decimal("0.00"),
                },
                {
                    "line_type": "SERVICE",
                    "inventory_item": None,
                    "description": "Van Fare",
                    "quantity": Decimal("1.000"),
                    "unit_cost": Decimal("200.00"),
                    "tax_amount": Decimal("0.00"),
                },
            ],
            performed_by=self.admin,
        )
        # Ensure defensive handling if tax_profile_snapshot is ever non-dict.
        PurchaseBill.objects.filter(pk=bill.pk).update(tax_profile_snapshot="invalid-snapshot")

        VendorBillLine.objects.create(
            vendor_bill=VendorBill.objects.create(
                bill_no="VB-202604-API-1",
                bill_date=date(2026, 4, 20),
                vendor=self.vendor,
                subtotal=Decimal("500.00"),
                tax_total=Decimal("0.00"),
                grand_total=Decimal("500.00"),
            ),
            line_type="SERVICE",
            description="Legacy freight",
            quantity=Decimal("1.000"),
            unit_cost=Decimal("500.00"),
            taxable_value=Decimal("500.00"),
            line_total=Decimal("500.00"),
        )

        with CaptureQueriesContext(connection) as pb_queries:
            pb_resp = client.get("/api/v1/accounting/purchase-bills/")
        self.assertEqual(pb_resp.status_code, 200)
        pb_results = pb_resp.json()["results"]
        self.assertEqual(len(pb_results), 1)
        self.assertEqual(pb_results[0]["bill_no"], "PB-202604-API-1")
        self.assertEqual(pb_results[0]["posted_settled_amount"], "0.00")
        self.assertEqual(pb_results[0]["outstanding_amount"], "2200.00")
        self.assertFalse(pb_results[0]["itc_claimable"])
        self.assertLess(len(pb_queries), 35)

        with CaptureQueriesContext(connection) as item_queries:
            item_resp = client.get("/api/v1/admin/inventory/items/?is_active=1&stock_tracking_enabled=1&page_size=500")
        self.assertEqual(item_resp.status_code, 200)
        item_results = {row["id"]: row for row in item_resp.json()["results"]}
        fg_row = item_results[fg_item.id]
        self.assertEqual(fg_row["current_stock_qty"], "3.000")
        self.assertEqual(fg_row["stock_status"], "IN_STOCK")
        self.assertEqual(fg_row["accessories_count"], 1)
        self.assertEqual(fg_row["free_accessories_count"], 1)
        self.assertEqual(fg_row["chargeable_accessories_count"], 0)
        self.assertEqual(fg_row["active_lot_count"], 1)
        self.assertEqual(fg_row["expiring_lot_count"], 1)
        self.assertLess(len(item_queries), 35)

        vb_resp = client.get("/api/v1/inventory/vendor-bills/?page_size=100")
        self.assertEqual(vb_resp.status_code, 200)
        self.assertEqual(vb_resp.json()["results"][0]["posted_paid_amount"], "0.00")
        self.assertEqual(vb_resp.json()["results"][0]["outstanding_amount"], "500.00")
