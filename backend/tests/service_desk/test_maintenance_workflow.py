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

    def test_fitting_polish_material_return_and_piece_rate_labor(self):
        """Case B workshop flow: bed stays 1x (no double count), raw material ISSUE/RETURN
        updates godown stock with exact net usage, and per-piece fitting + polish staff
        wages auto-calculate and roll up into order.workshop_labour_cost.
        """
        from accounting.models import EmployeeProfile

        self.client.force_authenticate(user=self.admin)

        mistri = EmployeeProfile.objects.create(
            employee_code="EMP-MISTRI-01",
            name="Raju Mistri",
            phone="9000011111",
            designation="Wood Mistri",
            joining_date=timezone.localdate(),
            is_active=True,
        )
        polisher = EmployeeProfile.objects.create(
            employee_code="EMP-POLISH-01",
            name="Suresh Polisher",
            phone="9000022222",
            designation="Polish Master",
            joining_date=timezone.localdate(),
            is_active=True,
        )

        fg_before = self.fg_item.current_stock_quantity()
        raw_before = self.raw_item.current_stock_quantity()

        # 1. Create & dispatch 1 Teak King Bed to Own Workshop for Fitting + Polish
        create_res = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "FINISHED_GOOD",
                "location_mode": "OWN_WAREHOUSE",
                "inventory_item_id": self.fg_item.id,
                "source_location_id": self.showroom.id,
                "quantity": "1.000",
                "issue_title": "Fitting & PU Polish (Headboard + Footboard + Side Patti)",
                "dispatch_immediately": True,
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED, create_res.data)
        order_id = create_res.data["id"]

        # 2. Issue 2.000 polish + return 0.450 leftover + add piece-rate Mistri (₹800) & Polisher (₹650)
        costs_res = self.client.post(
            f"/api/v1/admin/maintenance/orders/{order_id}/costs/",
            {
                "material_lines": [
                    {
                        "entry_kind": "ISSUE",
                        "stage": "POLISH",
                        "issued_to_employee_id": polisher.id,
                        "inventory_item_id": self.raw_item.id,
                        "material_name": self.raw_product.name,
                        "unit_of_measure": "LTR",
                        "quantity": "2.000",
                        "unit_cost": "600.00",
                    },
                    {
                        "entry_kind": "RETURN",
                        "stage": "POLISH",
                        "issued_to_employee_id": polisher.id,
                        "inventory_item_id": self.raw_item.id,
                        "material_name": self.raw_product.name,
                        "unit_of_measure": "LTR",
                        "quantity": "0.450",
                        "unit_cost": "600.00",
                    },
                ],
                "labor_lines": [
                    {
                        "stage": "FITTING_WOODWORK",
                        "employee_id": mistri.id,
                        "work_part": "Full Bed",
                        "activity_name": "Teak Bed Fitting",
                        "wage_type": "PIECE_RATE",
                        "piece_count": "1.00",
                        "rate_per_unit": "800.00",
                    },
                    {
                        "stage": "POLISH",
                        "employee_id": polisher.id,
                        "work_part": "Full Bed",
                        "activity_name": "Teak Bed Polish",
                        "wage_type": "PIECE_RATE",
                        "piece_count": "1.00",
                        "rate_per_unit": "650.00",
                    },
                ],
                "deduct_material_stock": True,
            },
            format="json",
        )
        self.assertEqual(costs_res.status_code, status.HTTP_200_OK, costs_res.data)

        # Stock check: raw material decreased ONLY by net used (2.000 - 0.450 = 1.550)
        raw_after = self.raw_item.current_stock_quantity()
        self.assertEqual((raw_before - raw_after).quantize(Decimal("0.001")), Decimal("1.550"))

        # Material summary check
        summary = costs_res.data["material_summary"]
        self.assertEqual(len(summary), 1)
        self.assertEqual(summary[0]["issued_qty"], "2.000")
        self.assertEqual(summary[0]["returned_qty"], "0.450")
        self.assertEqual(summary[0]["net_used_qty"], "1.550")
        self.assertEqual(summary[0]["net_cost"], "930.00")
        self.assertEqual(Decimal(summary[0]["live_stock_remaining"]), raw_after)

        # Labour check: ₹800 + ₹650 = ₹1,450 rolled into workshop_labour_cost
        self.assertEqual(costs_res.data["workshop_labour_cost"], "1450.00")
        self.assertEqual(costs_res.data["raw_material_cost"], "930.00")
        self.assertEqual(costs_res.data["total_maintenance_cost"], "2380.00")
        self.assertEqual(costs_res.data["labor_summary"]["total_labor_cost"], "1450.00")
        worker_wages = {w["name"]: w["total_wage"] for w in costs_res.data["labor_summary"]["by_worker"]}
        self.assertEqual(worker_wages["Raju Mistri"], "800.00")
        self.assertEqual(worker_wages["Suresh Polisher"], "650.00")

        # 3. Complete & return bed: total Finished Good stock MUST stay identical (no double counting!)
        comp_res = self.client.post(
            f"/api/v1/admin/maintenance/orders/{order_id}/complete/",
            {"outcome": "RETURNED", "return_location_id": self.showroom.id},
            format="json",
        )
        self.assertEqual(comp_res.status_code, status.HTTP_200_OK, comp_res.data)
        self.assertEqual(self.fg_item.current_stock_quantity(), fg_before)

    def test_mid_job_topup_worker_payout_with_advance_worksheet_and_bom_revision(self):
        """Covers Option C direct Cash/UPI payout + StaffAdvance adjustment + Staff Work Sheet
        + mid-job extra material top-up + Case A cost sheet + Rev+1 BOM revision + vendor outsource.
        """
        from accounting.models import EmployeeProfile, StaffAdvance, StaffAdvanceStatus
        from manufacturing.models import (
            ManufacturingBom,
            ManufacturingBomLine,
            ManufacturingBomStatus,
            ProductionExecutionMode,
            ProductionJob,
            ProductionMaterialEntryKind,
            ProductionMaterialIssueLine,
        )
        from manufacturing.services.production_service import (
            build_production_job_cost_sheet,
            create_bom_revision_from_job,
        )

        self.client.force_authenticate(user=self.admin)
        worker = EmployeeProfile.objects.create(
            employee_code="EMP-POL-ADV",
            name="Bikash Polisher",
            phone="9000033333",
            designation="Polish Master",
            joining_date=timezone.localdate(),
            is_active=True,
        )
        # Disbursed mid-job advance of ₹300
        adv = StaffAdvance.objects.create(
            employee=worker,
            request_date=timezone.localdate(),
            amount=Decimal("300.00"),
            reason="Mid-job workshop advance",
            status=StaffAdvanceStatus.DISBURSED,
        )

        raw_before = self.raw_item.current_stock_quantity()
        create_res = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "FINISHED_GOOD",
                "location_mode": "OWN_WAREHOUSE",
                "inventory_item_id": self.fg_item.id,
                "source_location_id": self.showroom.id,
                "quantity": "1.000",
                "issue_title": "Box Bed Polish (Mid-job top-up)",
                "dispatch_immediately": True,
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED, create_res.data)
        order_id = create_res.data["id"]

        # First material issue (1.000 LTR) + piece-rate labour (₹900)
        res1 = self.client.post(
            f"/api/v1/admin/maintenance/orders/{order_id}/costs/",
            {
                "material_lines": [
                    {
                        "entry_kind": "ISSUE",
                        "stage": "POLISH",
                        "inventory_item_id": self.raw_item.id,
                        "material_name": "Wood Polish",
                        "unit_of_measure": "LTR",
                        "quantity": "1.000",
                        "unit_cost": "350.00",
                    }
                ],
                "labor_lines": [
                    {
                        "stage": "POLISH",
                        "employee_id": worker.id,
                        "activity_name": "Box Bed PU Polish",
                        "wage_type": "PIECE_RATE",
                        "piece_count": "1.00",
                        "rate_per_unit": "900.00",
                        "work_started_date": timezone.localdate().isoformat(),
                    }
                ],
                "deduct_material_stock": True,
            },
            format="json",
        )
        self.assertEqual(res1.status_code, status.HTTP_200_OK, res1.data)
        existing_mat = res1.data["material_lines"][0]
        labor_line_id = res1.data["labor_lines"][0]["id"]
        self.assertEqual(self.raw_item.current_stock_quantity(), raw_before - Decimal("1.000"))

        # Mid-job extra raw material request: keep deducted line + add 0.250 LTR extra (no double-deduction!)
        res2 = self.client.post(
            f"/api/v1/admin/maintenance/orders/{order_id}/costs/",
            {
                "material_lines": [
                    existing_mat,
                    {
                        "entry_kind": "ISSUE",
                        "stage": "POLISH",
                        "inventory_item_id": self.raw_item.id,
                        "material_name": "Wood Polish",
                        "unit_of_measure": "LTR",
                        "quantity": "0.250",
                        "unit_cost": "350.00",
                    },
                ],
                "deduct_material_stock": True,
            },
            format="json",
        )
        self.assertEqual(res2.status_code, status.HTTP_200_OK, res2.data)
        self.assertEqual(self.raw_item.current_stock_quantity(), raw_before - Decimal("1.250"))

        # Option C direct payout: wage ₹900 - ₹200 advance = ₹700 net via Cash account
        pay_res = self.client.post(
            f"/api/v1/admin/maintenance/orders/{order_id}/labor/{labor_line_id}/pay/",
            {
                "finance_account_id": self.fa.id,
                "payment_mode": "CASH",
                "advance_adjust_amount": "200.00",
                "reference_no": "CASH-JOB-01",
            },
            format="json",
        )
        self.assertEqual(pay_res.status_code, status.HTTP_200_OK, pay_res.data)
        paid_line = pay_res.data["labor_lines"][0]
        self.assertTrue(paid_line["is_paid"])
        self.assertEqual(paid_line["advance_adjusted_amount"], "200.00")
        self.assertEqual(paid_line["net_paid_amount"], "700.00")
        adv.refresh_from_db()
        self.assertEqual(adv.recovered_amount, Decimal("200.00"))
        self.assertEqual(adv.status, StaffAdvanceStatus.PARTIALLY_RECOVERED)

        # Admin Staff Work Sheet reflects job, payout, and open advance balance
        ws_res = self.client.get(f"/api/v1/admin/hr/staff/{worker.id}/work-sheet/")
        self.assertEqual(ws_res.status_code, status.HTTP_200_OK, ws_res.data)
        self.assertEqual(ws_res.data["summary"]["total_earned"], "900.00")
        self.assertEqual(ws_res.data["summary"]["total_paid_direct"], "700.00")
        self.assertEqual(ws_res.data["summary"]["total_advance_adjusted"], "200.00")
        self.assertEqual(ws_res.data["summary"]["total_advances_outstanding"], "100.00")

        # Case A: Cost sheet + Vendor Outsource + Create New BOM Revision (Rev+1)
        bom = ManufacturingBom.objects.create(
            finished_good_inventory_item=self.fg_item,
            revision_no=1,
            status=ManufacturingBomStatus.DRAFT,
            is_default=False,
        )
        ManufacturingBomLine.objects.create(
            bom=bom,
            inventory_item=self.raw_item,
            quantity_per_unit=Decimal("2.000"),
            wastage_percent=Decimal("0.00"),
        )
        bom.status = ManufacturingBomStatus.ACTIVE
        bom.is_default = True
        bom.save()

        pj = ProductionJob.objects.create(
            finished_good_inventory_item=self.fg_item,
            bom=bom,
            stock_location=self.showroom,
            planned_output_qty=Decimal("1.000"),
            execution_mode=ProductionExecutionMode.VENDOR_OUTSOURCE,
            vendor=self.vendor,
            vendor_challan_no="CH-OUT-99",
            vendor_bill_amount=Decimal("4500.00"),
            vendor_transport_cost=Decimal("500.00"),
            total_issued_cost=Decimal("875.00"),
        )
        ProductionMaterialIssueLine.objects.create(
            production_job=pj,
            inventory_item=self.raw_item,
            entry_kind=ProductionMaterialEntryKind.ISSUE,
            description="Extra polish used",
            quantity=Decimal("2.500"),
            unit_cost_snapshot=Decimal("350.0000"),
            line_total_cost=Decimal("875.00"),
        )
        sheet = build_production_job_cost_sheet(pj)
        self.assertEqual(sheet["totals"]["total_production_cost"], "5875.00")
        self.assertEqual(sheet["materials"][0]["variance_qty"], "0.500")
        self.assertEqual(sheet["materials"][0]["status"], "EXCESS")

        rev2 = create_bom_revision_from_job(job_id=pj.id, performed_by=self.admin, activate=False)
        self.assertEqual(rev2.revision_no, 2)
        self.assertEqual(rev2.lines.first().quantity_per_unit, Decimal("2.500"))
        # Old Rev 1 stays immutable
        bom.refresh_from_db()
        self.assertEqual(bom.lines.first().quantity_per_unit, Decimal("2.000"))

        # API check: update-costing endpoint & post-labor with employee int ID + dates
        costing_res = self.client.post(
            f"/api/v1/manufacturing/jobs/{pj.id}/update-costing/",
            {
                "execution_mode": "VENDOR_OUTSOURCE",
                "vendor": self.vendor.id,
                "vendor_challan_no": "CH-OUT-100",
                "vendor_bill_amount": "4800.00",
                "vendor_transport_cost": "600.00",
                "overhead_cost": "200.00",
            },
            format="json",
        )
        self.assertEqual(costing_res.status_code, status.HTTP_200_OK, costing_res.data)
        self.assertEqual(costing_res.data["job"]["vendor_challan_no"], "CH-OUT-100")
        self.assertEqual(costing_res.data["job"]["overhead_cost"], "200.00")

        pj.status = "IN_PROGRESS"
        pj.save(update_fields=["status", "updated_at"])
        labor_res = self.client.post(
            f"/api/v1/manufacturing/jobs/{pj.id}/post-labor/",
            {
                "labor_lines": [
                    {
                        "employee": worker.id,
                        "activity_name": "Bed Frame Assembly",
                        "piece_count": 1,
                        "wage_amount": "1200.00",
                        "work_started_date": timezone.localdate().isoformat(),
                        "work_completed_date": timezone.localdate().isoformat(),
                    }
                ]
            },
            format="json",
        )
        self.assertEqual(labor_res.status_code, status.HTTP_200_OK, labor_res.data)
        self.assertEqual(len(labor_res.data["job"]["labor_lines"]), 1)
        self.assertEqual(labor_res.data["job"]["labor_lines"][0]["days_taken"], 0)
        self.assertEqual(labor_res.data["job"]["labor_lines"][0]["wage_amount"], "1200.00")

    def test_production_hybrid_stock_neutral_wood_uom_payout_and_pdfs(self):
        """Proves ProductionJob now matches Maintenance:
        1) FINISHING output receipt is stock-neutral (no +1 duplicate stock).
        2) Wood/Lakri CFT unit + work_part + live godown remaining stock.
        3) Direct Cash/UPI payout + StaffAdvance adjustment reflected in Staff Work Sheet.
        4) Printable Gate Challan & Cost Sheet PDFs return valid %PDF bytes.
        """
        from accounting.models import EmployeeProfile, StaffAdvance, StaffAdvanceStatus
        from manufacturing.models import (
            FinishingCategory,
            ProductionJob,
            ProductionJobStatus,
            ProductionJobType,
            ProductionLaborLine,
            ProductionMaterialEntryKind,
            ProductionMaterialIssueLine,
        )

        self.client.force_authenticate(user=self.admin)
        carpenter = EmployeeProfile.objects.create(
            employee_code="EMP-WOOD-01",
            name="Mahesh Carpenter",
            phone="9000044444",
            designation="Wood Mistri / Carpenter",
            joining_date=timezone.localdate(),
            is_active=True,
        )
        adv = StaffAdvance.objects.create(
            employee=carpenter,
            request_date=timezone.localdate(),
            amount=Decimal("400.00"),
            reason="Lakri job advance",
            status=StaffAdvanceStatus.DISBURSED,
        )

        fg_before = self.fg_item.current_stock_quantity()
        fin_job = ProductionJob.objects.create(
            finished_good_inventory_item=self.fg_item,
            stock_location=self.showroom,
            status=ProductionJobStatus.IN_PROGRESS,
            job_type=ProductionJobType.FINISHING,
            finishing_category=FinishingCategory.POLISH,
            planned_output_qty=Decimal("1.000"),
            total_issued_cost=Decimal("700.00"),
            wip_cost=Decimal("700.00"),
            created_by=self.admin,
        )
        ProductionMaterialIssueLine.objects.create(
            production_job=fin_job,
            inventory_item=self.raw_item,
            issued_to_employee=carpenter,
            unit_of_measure="CFT",
            work_part="Headboard & Lakri Frame",
            entry_kind=ProductionMaterialEntryKind.ISSUE,
            description="Teak Wood Lakri",
            quantity=Decimal("2.000"),
            unit_cost_snapshot=Decimal("350.0000"),
            line_total_cost=Decimal("700.00"),
            is_posted=True,
        )
        ll = ProductionLaborLine.objects.create(
            production_job=fin_job,
            employee=carpenter,
            activity_name="Lakri Fitting & Polish",
            work_part="Full Bed",
            piece_count=1,
            rate_per_unit=Decimal("1000.00"),
            wage_amount=Decimal("1000.00"),
            work_started_date=timezone.localdate(),
            is_posted=True,
        )

        # 1. Post output on FINISHING -> MUST be stock-neutral (no +1 duplicate stock!)
        out_res = self.client.post(
            f"/api/v1/manufacturing/jobs/{fin_job.id}/post-output/",
            {
                "output_date": timezone.localdate().isoformat(),
                "receipt_lines": [{"quantity": "1.000"}],
            },
            format="json",
        )
        self.assertEqual(out_res.status_code, status.HTTP_200_OK, out_res.data)
        self.assertEqual(self.fg_item.current_stock_quantity(), fg_before)

        # 2. Option C direct Cash payout with ₹300 advance adjusted -> net ₹700
        pay_res = self.client.post(
            f"/api/v1/manufacturing/jobs/{fin_job.id}/labor/{ll.id}/pay/",
            {
                "finance_account_id": self.fa.id,
                "payment_mode": "CASH",
                "advance_adjust_amount": "300.00",
                "reference_no": "CASH-PROD-01",
            },
            format="json",
        )
        self.assertEqual(pay_res.status_code, status.HTTP_200_OK, pay_res.data)
        paid_ll = pay_res.data["job"]["labor_lines"][0]
        self.assertTrue(paid_ll["is_paid"])
        self.assertEqual(paid_ll["advance_adjusted_amount"], "300.00")
        self.assertEqual(paid_ll["net_paid_amount"], "700.00")
        adv.refresh_from_db()
        self.assertEqual(adv.recovered_amount, Decimal("300.00"))
        self.assertEqual(adv.status, StaffAdvanceStatus.PARTIALLY_RECOVERED)

        # 3. Cost sheet exposes stock_neutral_finishing + live_stock_remaining + labor_summary
        cs_res = self.client.get(f"/api/v1/manufacturing/jobs/{fin_job.id}/cost-sheet/")
        self.assertEqual(cs_res.status_code, status.HTTP_200_OK, cs_res.data)
        self.assertTrue(cs_res.data["stock_neutral_finishing"])
        self.assertIsNotNone(cs_res.data["materials"][0]["live_stock_remaining"])
        self.assertEqual(cs_res.data["labor_summary"]["paid_total"], "1000.00")
        self.assertEqual(cs_res.data["labor_summary"]["advance_adjusted_total"], "300.00")

        # 4. Staff Work Sheet reflects exact Production payout + advance balance
        ws_res = self.client.get(f"/api/v1/admin/hr/staff/{carpenter.id}/work-sheet/")
        self.assertEqual(ws_res.status_code, status.HTTP_200_OK, ws_res.data)
        self.assertEqual(ws_res.data["summary"]["total_paid_direct"], "700.00")
        self.assertEqual(ws_res.data["summary"]["total_advance_adjusted"], "300.00")
        self.assertEqual(ws_res.data["summary"]["total_advances_outstanding"], "100.00")
        self.assertEqual(ws_res.data["jobs"][0]["payment_mode"], "CASH")

        # 5. Printable Gate Challan & Cost Sheet PDFs render cleanly
        for doc_type in ("CHALLAN", "COST_SHEET"):
            pdf_res = self.client.get(
                f"/api/v1/manufacturing/jobs/{fin_job.id}/document/?doc_type={doc_type}"
            )
            self.assertEqual(pdf_res.status_code, status.HTTP_200_OK)
            self.assertEqual(pdf_res["Content-Type"], "application/pdf")
            self.assertTrue(pdf_res.content.startswith(b"%PDF"))

    def test_maintenance_options_include_onboarding_workshop_staff_and_assign_employee(self):
        """Onboarding/DRAFT HR workshop staff (KYC pending) must appear in Maintenance options
        and be assignable via assigned_employee_id, while INACTIVE and HR-office staff stay excluded.
        """
        from accounting.models import EmployeeProfile, EmployeeStatus, EmploymentType
        from service_desk.services.service_warranty_service import is_worker_employee

        self.client.force_authenticate(user=self.admin)

        today = timezone.localdate()
        onboarding_polisher = EmployeeProfile.objects.create(
            name="Ramesh Polisher",
            phone="9332871507",
            designation="POLISH MASTER",
            department="MANUFACTURING",
            joining_date=today,
            employment_type=EmploymentType.PIECE_RATE,
            employment_status=EmployeeStatus.DRAFT,
            is_active=False,
        )
        inactive_worker = EmployeeProfile.objects.create(
            name="Old Carpenter",
            phone="9332871508",
            designation="Wood Mistri",
            department="MANUFACTURING",
            joining_date=today,
            employment_type=EmploymentType.PIECE_RATE,
            employment_status=EmployeeStatus.INACTIVE,
            is_active=False,
        )
        hr_clerk = EmployeeProfile.objects.create(
            name="HR Desk",
            phone="9332871509",
            designation="HR Manager",
            department="HR",
            joining_date=today,
            employment_type=EmploymentType.PERMANENT_MONTHLY,
            employment_status=EmployeeStatus.DRAFT,
            is_active=False,
        )

        # Default strict worker filter still excludes DRAFT staff (no regression for service desk/sync).
        self.assertFalse(is_worker_employee(onboarding_polisher))
        self.assertTrue(is_worker_employee(onboarding_polisher, include_draft=True))
        self.assertFalse(is_worker_employee(inactive_worker, include_draft=True))
        self.assertFalse(is_worker_employee(hr_clerk, include_draft=True))

        opt_res = self.client.get("/api/v1/admin/maintenance/options/")
        self.assertEqual(opt_res.status_code, status.HTTP_200_OK, opt_res.data)
        emp_ids = [row["id"] for row in opt_res.data["employees"]]
        self.assertIn(onboarding_polisher.id, emp_ids)
        self.assertNotIn(inactive_worker.id, emp_ids)
        self.assertNotIn(hr_clerk.id, emp_ids)

        polisher_row = next(row for row in opt_res.data["employees"] if row["id"] == onboarding_polisher.id)
        self.assertEqual(polisher_row["employment_status"], EmployeeStatus.DRAFT)
        self.assertFalse(polisher_row["is_active"])

        # Order creation accepts assigned_employee_id for onboarding workshop staff.
        create_res = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": "FINISHED_GOOD",
                "location_mode": "OWN_WAREHOUSE",
                "inventory_item_id": self.fg_item.id,
                "source_location_id": self.showroom.id,
                "quantity": "1.000",
                "issue_title": "Bed Polish Work",
                "assigned_employee_id": onboarding_polisher.id,
                "dispatch_immediately": False,
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED, create_res.data)
        self.assertEqual(create_res.data["assigned_employee_id"], onboarding_polisher.id)
        self.assertEqual(create_res.data["assigned_employee_name"], "Ramesh Polisher")
