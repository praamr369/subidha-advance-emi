from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import (
    ChartOfAccount,
    ChartOfAccountType,
    FinanceAccount,
    FinanceAccountKind,
    JournalEntryStatus,
    Vendor,
)
from accounts.models import User, UserRole
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    StockLocation,
    StockLocationType,
    StockMovementType,
)
from inventory.services.stock_movement_service import post_movement
from products_core.models import Product, RentalAsset
from service_desk.models import MaintenanceOrder, MaintenanceOrderStatus
from service_desk.services.maintenance_service import get_location_physical_qty
from subscriptions.enums import AssetConditionGrade, RentalAssetStatus
from tests.helpers import (
    ensure_test_accounting_posting_prerequisites,
    ensure_test_collection_purpose_mapping,
)


class MaintenanceWorkflowApiTest(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(
            username="maint_admin",
            phone="9988776600",
            password="pass",
            role=UserRole.ADMIN,
            is_staff=True,
        )
        ensure_test_accounting_posting_prerequisites(
            reference_date=timezone.localdate(),
            performed_by=self.admin,
        )
        self.showroom = StockLocation.objects.create(
            code="SHOWROOM-MAIN",
            name="Main Showroom",
            location_type=StockLocationType.SHOWROOM,
            is_active=True,
        )
        self.godown = StockLocation.objects.create(
            code="GODOWN-CENTRAL",
            name="Central Godown",
            location_type=StockLocationType.WAREHOUSE,
            is_active=True,
        )
        self.fg_product = Product.objects.create(
            product_code="PRD-BED-TEAK",
            name="Teak King Bed & Side Table",
            base_price=Decimal("42000.00"),
            is_active=True,
        )
        self.fg_item = InventoryItem.objects.create(
            product=self.fg_product,
            sku="SKU-BED-TEAK",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            default_stock_location=self.showroom,
            preferred_stock_location=self.showroom,
            standard_unit_cost=Decimal("25000.00"),
            is_active=True,
        )
        post_movement(
            inventory_item=self.fg_item,
            movement_type=StockMovementType.OPENING_BALANCE_IN,
            quantity=Decimal("10.000"),
            stock_location=self.showroom,
            notes="Initial showroom stock",
        )

        self.raw_product = Product.objects.create(
            product_code="RAW-POLISH-01",
            name="Wood Polish & Thinner",
            base_price=Decimal("600.00"),
            is_active=True,
        )
        self.raw_item = InventoryItem.objects.create(
            product=self.raw_product,
            sku="RAW-POL-01",
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            default_stock_location=self.godown,
            unit_of_measure="LTR",
            standard_unit_cost=Decimal("350.00"),
            is_active=True,
        )
        post_movement(
            inventory_item=self.raw_item,
            movement_type=StockMovementType.PURCHASE_IN,
            quantity=Decimal("20.000"),
            stock_location=self.godown,
            notes="Initial polish stock",
        )

        self.vendor = Vendor.objects.create(
            name="Royal Polish & Joinery Vendor",
            phone="9877711223",
            is_active=True,
        )
        self.asset_avail = RentalAsset.objects.create(
            product=self.fg_product,
            inventory_item=self.fg_item,
            asset_code="RA-BED-001",
            purchase_cost=Decimal("25000.00"),
            current_location=self.showroom,
            status=RentalAssetStatus.AVAILABLE,
            condition_grade=AssetConditionGrade.GOOD,
        )
        self.asset_retired = RentalAsset.objects.create(
            product=self.fg_product,
            inventory_item=self.fg_item,
            asset_code="RA-BED-002",
            purchase_cost=Decimal("25000.00"),
            current_location=self.showroom,
            status=RentalAssetStatus.RETIRED,
            condition_grade=AssetConditionGrade.DAMAGED,
        )

        self.cash_coa = ChartOfAccount.objects.create(
            code="1001",
            name="Cash In Hand",
            account_type=ChartOfAccountType.ASSET,
            is_active=True,
        )
        self.fa = FinanceAccount.objects.create(
            name="Main Cash Drawer",
            kind=FinanceAccountKind.CASH,
            chart_account=self.cash_coa,
            is_active=True,
        )
        ensure_test_collection_purpose_mapping(finance_account=self.fa)

    def test_finished_good_own_workshop_and_vendor_warehouse_stock_report_and_scrap(self):
        self.client.force_authenticate(user=self.admin)

        # 1. Edge case: reject dispatching more stock than available at source_location
        over_res = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "FINISHED_GOOD",
                "location_mode": "OWN_WAREHOUSE",
                "inventory_item_id": self.fg_item.id,
                "source_location_id": self.showroom.id,
                "quantity": "15.000",
                "issue_title": "Over-quantity guard check",
                "dispatch_immediately": True,
            },
            format="json",
        )
        self.assertEqual(over_res.status_code, status.HTTP_400_BAD_REQUEST)

        # 2. Send 2.000 units to Own Workshop Maintenance
        own_create = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "FINISHED_GOOD",
                "location_mode": "OWN_WAREHOUSE",
                "inventory_item_id": self.fg_item.id,
                "source_location_id": self.showroom.id,
                "quantity": "2.000",
                "issue_title": "Headboard polish & rail alignment",
                "outbound_transport_cost": "450.00",
                "estimated_repair_cost": "1000.00",
                "estimated_transport_cost": "800.00",
                "dispatch_immediately": True,
            },
            format="json",
        )
        self.assertEqual(own_create.status_code, status.HTTP_201_CREATED)
        own_id = own_create.data["id"]
        self.assertEqual(own_create.data["status"], MaintenanceOrderStatus.DISPATCHED)
        self.assertTrue(own_create.data["stock_dispatched"])
        self.assertEqual(get_location_physical_qty(self.fg_item, self.showroom), Decimal("8.000"))

        # Guard: cannot dispatch an already-dispatched order again or cancel it without returning stock
        self.assertEqual(
            self.client.post(f"/api/v1/admin/maintenance/orders/{own_id}/dispatch/", {}, format="json").status_code,
            status.HTTP_400_BAD_REQUEST,
        )
        self.assertEqual(
            self.client.post(f"/api/v1/admin/maintenance/orders/{own_id}/cancel/", {}, format="json").status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # 3. Also send 1.000 unit from Showroom to Vendor Warehouse
        vend_create = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "FINISHED_GOOD",
                "location_mode": "VENDOR_WAREHOUSE",
                "inventory_item_id": self.fg_item.id,
                "source_location_id": self.showroom.id,
                "vendor_id": self.vendor.id,
                "quantity": "1.000",
                "issue_title": "External lacquer refinish & veneer fix",
                "outbound_transport_cost": "300.00",
                "vendor_repair_charge": "1500.00",
                "dispatch_immediately": True,
            },
            format="json",
        )
        self.assertEqual(vend_create.status_code, status.HTTP_201_CREATED)
        vend_id = vend_create.data["id"]
        self.assertEqual(get_location_physical_qty(self.fg_item, self.showroom), Decimal("7.000"))

        # 4. Vendor + Workshop Stock & Maintenance Report shows 3.000 units held (2 own + 1 vendor)
        rep = self.client.get("/api/v1/admin/maintenance/vendor-stock-report/")
        self.assertEqual(rep.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(rep.data["kpis"]["total_finished_goods_held_qty"]), Decimal("3.000"))
        self.assertEqual(Decimal(rep.data["kpis"]["total_transport_cost"]), Decimal("750.00"))
        self.assertEqual(Decimal(rep.data["kpis"]["total_vendor_repair_charge"]), Decimal("1500.00"))

        # Stock-on-hand intelligence includes maintenance_qty & sellable_qty
        soh = self.client.get("/api/v1/admin/inventory/stock-on-hand/?filter=all")
        self.assertEqual(soh.status_code, status.HTTP_200_OK)
        fg_row = next(r for r in soh.data["results"] if r["inventory_item_id"] == self.fg_item.id)
        self.assertEqual(Decimal(fg_row["physical_qty"]), Decimal("10.000"))
        self.assertEqual(Decimal(fg_row["maintenance_qty"]), Decimal("3.000"))
        self.assertEqual(Decimal(fg_row["sellable_qty"]), Decimal("7.000"))

        # 5. Complete Own Workshop order & return 2.000 units to Central Godown with raw material deduction
        start_own = self.client.post(f"/api/v1/admin/maintenance/orders/{own_id}/start/", {}, format="json")
        self.assertEqual(start_own.status_code, status.HTTP_200_OK)

        upd_own = self.client.post(
            f"/api/v1/admin/maintenance/orders/{own_id}/costs/",
            {
                "workshop_labour_cost": "700.00",
                "material_lines": [
                    {
                        "inventory_item_id": self.raw_item.id,
                        "quantity": "2.000",
                        "unit_cost": "350.00",
                    }
                ],
                "deduct_material_stock": True,
            },
            format="json",
        )
        self.assertEqual(upd_own.status_code, status.HTTP_200_OK)
        self.assertEqual(upd_own.data["raw_material_cost"], "700.00")
        self.raw_item.refresh_from_db()
        self.assertEqual(self.raw_item.current_stock_quantity(), Decimal("18.000"))

        comp_own = self.client.post(
            f"/api/v1/admin/maintenance/orders/{own_id}/complete/",
            {
                "outcome": "RETURNED",
                "return_location_id": self.godown.id,
                "return_transport_cost": "350.00",
            },
            format="json",
        )
        self.assertEqual(comp_own.status_code, status.HTTP_200_OK, comp_own.data)
        self.assertEqual(comp_own.data["status"], MaintenanceOrderStatus.COMPLETED_RETURNED)
        self.assertEqual(get_location_physical_qty(self.fg_item, self.godown), Decimal("2.000"))

        # 6. Scrap Vendor Warehouse unit (1.000 unit irreparably damaged -> DAMAGE stock out)
        scrap_vend = self.client.post(
            f"/api/v1/admin/maintenance/orders/{vend_id}/complete/",
            {"outcome": "SCRAPPED", "work_notes": "Severe water warp, scrapped"},
            format="json",
        )
        self.assertEqual(scrap_vend.status_code, status.HTTP_200_OK)
        self.assertEqual(scrap_vend.data["status"], MaintenanceOrderStatus.SCRAPPED)
        self.fg_item.refresh_from_db()
        self.assertEqual(self.fg_item.current_stock_quantity(), Decimal("9.000"))

    def test_rental_asset_and_sold_good_maintenance_van_fare_estimate_ledger_and_pdfs(self):
        self.client.force_authenticate(user=self.admin)

        # 1. Edge case: cannot send RETIRED/ineligible asset to maintenance
        bad_rent = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "RENTAL_ASSET",
                "location_mode": "OWN_WAREHOUSE",
                "rental_asset_id": self.asset_retired.id,
                "issue_title": "Invalid retired asset dispatch",
            },
            format="json",
        )
        self.assertEqual(bad_rent.status_code, status.HTTP_400_BAD_REQUEST)

        # 2. Send AVAILABLE rental asset to maintenance -> becomes UNDER_REPAIR
        rent_res = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "RENTAL_ASSET",
                "location_mode": "VENDOR_WAREHOUSE",
                "rental_asset_id": self.asset_avail.id,
                "vendor_id": self.vendor.id,
                "issue_title": "Frame welding & caster wheel replacement",
                "outbound_transport_cost": "250.00",
                "vendor_repair_charge": "900.00",
                "dispatch_immediately": True,
            },
            format="json",
        )
        self.assertEqual(rent_res.status_code, status.HTTP_201_CREATED)
        self.asset_avail.refresh_from_db()
        self.assertEqual(self.asset_avail.status, RentalAssetStatus.UNDER_REPAIR)

        # Edge case: reject duplicate active order on same rental asset
        dup_rent = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "RENTAL_ASSET",
                "location_mode": "OWN_WAREHOUSE",
                "rental_asset_id": self.asset_avail.id,
                "issue_title": "Duplicate attempt",
            },
            format="json",
        )
        self.assertEqual(dup_rent.status_code, status.HTTP_400_BAD_REQUEST)

        # Complete rental asset -> returns cleanly to AVAILABLE without mutating FG physical stock
        fg_before = self.fg_item.current_stock_quantity()
        rent_done = self.client.post(
            f"/api/v1/admin/maintenance/orders/{rent_res.data['id']}/complete/",
            {"outcome": "RETURNED", "return_transport_cost": "250.00"},
            format="json",
        )
        self.assertEqual(rent_done.status_code, status.HTTP_200_OK)
        self.asset_avail.refresh_from_db()
        self.assertEqual(self.asset_avail.status, RentalAssetStatus.AVAILABLE)
        self.assertEqual(self.fg_item.current_stock_quantity(), fg_before)

        # 3. Sold Goods Maintenance: Estimate + Customer Van Fare + Ledger + All 4 PDFs (& < > safe)
        sold_res = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "SOLD_GOOD",
                "location_mode": "OWN_WAREHOUSE",
                "product_id": self.fg_product.id,
                "customer_name": "Das & Chatterjee <VIP>",
                "customer_phone": "9830011223",
                "customer_address": "Park Street & Camac Junction",
                "issue_title": "Refurbish Sold Wardrobe & Locks",
                "estimated_repair_cost": "1000.00",
                "estimated_material_cost": "500.00",
                "estimated_transport_cost": "300.00",
                "estimated_van_fare_charge": "400.00",
                "outbound_transport_cost": "250.00",
                "return_transport_cost": "200.00",
                "workshop_labour_cost": "1200.00",
                "is_customer_billable": True,
                "customer_repair_charge": "2000.00",
                "customer_van_fare": "400.00",
                "customer_tax_rate_percent": "18.00",
                "dispatch_immediately": True,
            },
            format="json",
        )
        self.assertEqual(sold_res.status_code, status.HTTP_201_CREATED)
        sold_id = sold_res.data["id"]

        # Expected customer total: (2000 + 400) * 1.18 = 2832.00; total_maintenance_cost: 250 + 200 + 1200 = 1650.00
        # Estimated total cost: 1000 + 500 + 300 = 1800.00 -> Actual 1650 - 1800 = -150.00 (OVER_ESTIMATED / cost saved)
        self.assertEqual(sold_res.data["total_customer_charge"], "2832.00")
        self.assertEqual(sold_res.data["total_maintenance_cost"], "1650.00")
        self.assertEqual(sold_res.data["estimate_variance_status"], "OVER_ESTIMATED")
        self.assertEqual(sold_res.data["estimate_variance_amount"], "-150.00")

        # Complete and post to accounting ledger with partial customer collection & full cost payout
        self.client.post(
            f"/api/v1/admin/maintenance/orders/{sold_id}/complete/",
            {"outcome": "RETURNED"},
            format="json",
        )
        settle = self.client.post(
            f"/api/v1/admin/maintenance/orders/{sold_id}/settle-ledger/",
            {
                "customer_paid_now": "2832.00",
                "customer_finance_account_id": self.fa.id,
                "vendor_paid_now": "1650.00",
                "cost_finance_account_id": self.fa.id,
                "post_to_ledger": True,
            },
            format="json",
        )
        self.assertEqual(settle.status_code, status.HTTP_200_OK)
        self.assertTrue(settle.data["ledger_posted"])
        self.assertIsNotNone(settle.data["journal_entry_id"])

        order_obj = MaintenanceOrder.objects.get(pk=sold_id)
        self.assertEqual(order_obj.journal_entry.status, JournalEntryStatus.POSTED)
        je_lines = list(order_obj.journal_entry.lines.all())
        self.assertEqual(
            sum((l.debit_amount for l in je_lines), Decimal("0.00")),
            sum((l.credit_amount for l in je_lines), Decimal("0.00")),
        )

        # Edge case: post-ledger mutation blocked cleanly
        blocked_upd = self.client.post(
            f"/api/v1/admin/maintenance/orders/{sold_id}/costs/",
            {"workshop_labour_cost": "9999.00"},
            format="json",
        )
        self.assertEqual(blocked_upd.status_code, status.HTTP_400_BAD_REQUEST)

        # All 4 ReportLab PDFs render cleanly even with '& < >' in names
        for doc_type in ("CHALLAN", "ESTIMATE", "INVOICE", "COST_SHEET"):
            pdf_res = self.client.get(
                f"/api/v1/admin/maintenance/orders/{sold_id}/document/?doc_type={doc_type}"
            )
            self.assertEqual(pdf_res.status_code, status.HTTP_200_OK)
            self.assertEqual(pdf_res["Content-Type"], "application/pdf")
            self.assertTrue(pdf_res.content.startswith(b"%PDF"))
