from datetime import date, timedelta
from decimal import Decimal

from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import (
    DocumentSequence,
    EmployeeProfile,
    FinancialYear,
    Vendor,
    VendorProduct,
    VendorQuote,
    VendorQuoteRequest,
)
from billing.models import (
    BillingCreditNote,
    BillingCreditNoteLine,
    BillingDocumentStatus,
    BillingInvoice,
    DirectSale,
    DirectSaleLine,
)
from contracts.models import Subscription
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    PurchaseBill,
    PurchaseBillLine,
    PurchaseBillStatus,
    ServiceCatalogItem,
    StockLocation,
    StockLocationType,
)
from manufacturing.models import (
    ManufacturingBom,
    ManufacturingBomLine,
    ManufacturingBomServiceLine,
    ManufacturingBomStatus,
    ProductionJob,
    ProductionJobStatus,
    ProductionLaborLine,
    ProductionMaterialIssueLine,
)
from products_core.models import Product, ProductItemType, ProductStockType
from tests.helpers import (
    create_admin_user,
    create_customer_profile,
    ensure_test_accounting_posting_prerequisites,
)


class ProductTimelineAndPnlApiTests(APITestCase):
    def setUp(self):
        self.admin = create_admin_user(username="admin_timeline_test", phone="9310000001")
        ensure_test_accounting_posting_prerequisites(performed_by=self.admin)
        self.customer = create_customer_profile(name="Timeline Buyer", phone="7310000001")
        self.client.force_authenticate(user=self.admin)

        self.today = date(2026, 6, 20)
        self.fy = FinancialYear.objects.filter(is_active=True).first() or FinancialYear.objects.create(
            code="2026-2027",
            name="FY 2026-27",
            start_date=date(2026, 4, 1),
            end_date=date(2027, 3, 31),
            is_active=True,
        )
        fy_code = self.fy.code
        self.ds_seq, _ = DocumentSequence.objects.get_or_create(
            series_code="TL_DS",
            defaults={
                "financial_year": fy_code,
                "financial_year_ref": self.fy,
                "prefix": "TLDS",
                "next_number": 1,
            },
        )
        self.inv_seq, _ = DocumentSequence.objects.get_or_create(
            series_code="TL_INV",
            defaults={
                "financial_year": fy_code,
                "financial_year_ref": self.fy,
                "prefix": "TLINV",
                "next_number": 1,
            },
        )
        self.cn_seq, _ = DocumentSequence.objects.get_or_create(
            series_code="TL_CN",
            defaults={
                "financial_year": fy_code,
                "financial_year_ref": self.fy,
                "prefix": "TLCN",
                "next_number": 1,
            },
        )
        self.location = StockLocation.objects.create(
            code="WH-TL",
            name="Timeline Store",
            location_type=StockLocationType.WAREHOUSE,
        )
        self.vendor_a = Vendor.objects.create(
            vendor_code="VND-TL-A",
            name="Teak Timber Traders",
            phone="9800000011",
        )
        self.vendor_b = Vendor.objects.create(
            vendor_code="VND-TL-B",
            name="City Hardware Mart",
            phone="9800000022",
        )

    def test_finished_good_full_timeline_sourcing_manufacturing_sales_and_pnl(self):
        # 1. Create Finished Good + Raw Material + Accessory + Service products
        fg = Product.objects.create(
            name="Royal Teak Wardrobe",
            product_code="FG-WARDROBE-1",
            base_price=Decimal("25000.00"),
            item_type=ProductItemType.FINISHED_GOOD,
        )
        fg_item = InventoryItem.objects.create(
            product=fg,
            default_stock_location=self.location,
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            standard_unit_cost=Decimal("16000.00"),
            purchase_unit_cost=Decimal("15500.00"),
            manufacturing_cost_enabled=True,
            manufacturing_raw_material_cost=Decimal("10000.00"),
            manufacturing_labour_cost=Decimal("3000.00"),
            manufacturing_overhead_cost=Decimal("1000.00"),
        )

        rm = Product.objects.create(
            name="Burma Teak Planks",
            product_code="RM-TEAK-01",
            base_price=Decimal("0.00"),
            item_type=ProductItemType.RAW_MATERIAL,
            stock_type=ProductStockType.STOCK_ITEM,
            is_emi_enabled=False,
            is_direct_sale_enabled=False,
        )
        rm_item = InventoryItem.objects.create(
            product=rm,
            default_stock_location=self.location,
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            purchase_unit_cost=Decimal("1200.00"),
        )

        acc = Product.objects.create(
            name="Soft Close Hinge Set",
            product_code="ACC-HINGE-01",
            base_price=Decimal("600.00"),
            item_type=ProductItemType.ACCESSORY,
            stock_type=ProductStockType.STOCK_ITEM,
            is_emi_enabled=False,
        )
        acc_item = InventoryItem.objects.create(
            product=acc,
            default_stock_location=self.location,
            stock_item_type=InventoryItemType.ACCESSORY,
            purchase_unit_cost=Decimal("280.00"),
        )

        svc_prod = Product.objects.create(
            product_code="SVC-POLISH-01",
            name="Melamine Polish & Assembly",
            base_price=Decimal("1500.00"),
            item_type=ProductItemType.SERVICE,
            stock_type=ProductStockType.NON_STOCK,
            is_emi_enabled=False,
        )
        svc_cat, _ = ServiceCatalogItem.objects.get_or_create(
            code="SVC-POLISH-01",
            defaults={
                "name": "Melamine Polish & Assembly",
                "standard_price": Decimal("1500.00"),
            },
        )

        # Vendor catalog & RFQ quote on Raw Material
        VendorProduct.objects.create(
            vendor=self.vendor_a,
            internal_product=rm,
            vendor_sku="VTK-99",
            base_quote_price=Decimal("1150.00"),
            lead_time_days=4,
        )
        rfq = VendorQuoteRequest.objects.create(
            request_no="RFQ-TL-001",
            product=rm,
            product_name=rm.name,
            quantity=Decimal("20.000"),
        )
        VendorQuote.objects.create(
            quote_request=rfq,
            vendor=self.vendor_a,
            quoted_price=Decimal("1180.00"),
            available_quantity=Decimal("50.000"),
            status="QUOTED",
        )

        # Three purchases on FG to verify price UP then DOWN trend
        pb1 = PurchaseBill.objects.create(
            bill_no="PB-TL-001",
            bill_date=self.today - timedelta(days=30),
            vendor=self.vendor_b,
            status=PurchaseBillStatus.APPROVED,
            subtotal=Decimal("14000.00"),
            grand_total=Decimal("14000.00"),
        )
        PurchaseBillLine.objects.create(
            purchase_bill=pb1,
            inventory_item=fg_item,
            quantity=Decimal("1.000"),
            unit_cost=Decimal("14000.00"),
            taxable_value=Decimal("14000.00"),
            tax_amount=Decimal("0.00"),
            line_total=Decimal("14000.00"),
        )
        pb2 = PurchaseBill.objects.create(
            bill_no="PB-TL-002",
            bill_date=self.today - timedelta(days=20),
            vendor=self.vendor_b,
            status=PurchaseBillStatus.APPROVED,
            subtotal=Decimal("16000.00"),
            grand_total=Decimal("16000.00"),
        )
        PurchaseBillLine.objects.create(
            purchase_bill=pb2,
            inventory_item=fg_item,
            quantity=Decimal("1.000"),
            unit_cost=Decimal("16000.00"),
            taxable_value=Decimal("16000.00"),
            tax_amount=Decimal("0.00"),
            line_total=Decimal("16000.00"),
        )
        pb3 = PurchaseBill.objects.create(
            bill_no="PB-TL-003",
            bill_date=self.today - timedelta(days=10),
            vendor=self.vendor_a,
            status=PurchaseBillStatus.APPROVED,
            subtotal=Decimal("15000.00"),
            grand_total=Decimal("15000.00"),
        )
        PurchaseBillLine.objects.create(
            purchase_bill=pb3,
            inventory_item=fg_item,
            quantity=Decimal("1.000"),
            unit_cost=Decimal("15000.00"),
            taxable_value=Decimal("15000.00"),
            tax_amount=Decimal("0.00"),
            line_total=Decimal("15000.00"),
        )

        # Purchase on Raw Material too
        pb_rm = PurchaseBill.objects.create(
            bill_no="PB-RM-001",
            bill_date=self.today - timedelta(days=18),
            vendor=self.vendor_a,
            status=PurchaseBillStatus.APPROVED,
            subtotal=Decimal("12000.00"),
            grand_total=Decimal("12000.00"),
        )
        PurchaseBillLine.objects.create(
            purchase_bill=pb_rm,
            inventory_item=rm_item,
            quantity=Decimal("10.000"),
            unit_cost=Decimal("1200.00"),
            taxable_value=Decimal("12000.00"),
            tax_amount=Decimal("0.00"),
            line_total=Decimal("12000.00"),
        )

        # Manufacturing BOM + Production Job linking FG, RM, ACC, Service
        bom = ManufacturingBom.objects.create(
            bom_no="BOM-WARD-01",
            finished_good_inventory_item=fg_item,
            revision_no=1,
            status=ManufacturingBomStatus.DRAFT,
            is_default=False,
        )
        ManufacturingBomLine.objects.create(
            bom=bom,
            inventory_item=rm_item,
            quantity_per_unit=Decimal("8.000"),
        )
        ManufacturingBomLine.objects.create(
            bom=bom,
            inventory_item=acc_item,
            quantity_per_unit=Decimal("2.000"),
        )
        ManufacturingBomServiceLine.objects.create(
            bom=bom,
            service=svc_cat,
            quantity=Decimal("1.000"),
        )
        emp = EmployeeProfile.objects.create(
            employee_code="EMP-TL-1",
            name="Master Artisan",
            phone="9988776655",
            joining_date=self.today - timedelta(days=90),
            hourly_wage_rate=Decimal("250.00"),
            is_active=True,
        )
        job = ProductionJob.objects.create(
            job_no="JOB-TL-001",
            job_date=self.today - timedelta(days=5),
            status=ProductionJobStatus.COMPLETED,
            bom=bom,
            finished_good_inventory_item=fg_item,
            planned_output_qty=Decimal("2.000"),
            completed_output_qty=Decimal("2.000"),
            total_issued_cost=Decimal("19200.00"),
            labor_cost=Decimal("4000.00"),
            overhead_cost=Decimal("800.00"),
        )
        ProductionMaterialIssueLine.objects.create(
            production_job=job,
            inventory_item=rm_item,
            description="Teak planks issued",
            quantity=Decimal("16.000"),
            unit_cost_snapshot=Decimal("1200.0000"),
            line_total_cost=Decimal("19200.00"),
        )
        ProductionLaborLine.objects.create(
            production_job=job,
            employee=emp,
            service=svc_cat,
            activity_name="Polish & Finish",
            hours_worked=Decimal("8.00"),
            wage_amount=Decimal("2000.00"),
        )

        # Two direct sales at different sell prices to verify sell UP trend & gross profit
        sale1 = DirectSale.objects.create(
            sale_no="DS-TL-001",
            sale_date=self.today - timedelta(days=4),
            financial_year=self.fy.code,
            doc_series=self.ds_seq,
            customer=self.customer,
            status="CONFIRMED",
            subtotal=Decimal("22000.00"),
            taxable_total=Decimal("22000.00"),
            grand_total=Decimal("22000.00"),
            received_total=Decimal("22000.00"),
            balance_total=Decimal("0.00"),
        )
        DirectSaleLine.objects.create(
            direct_sale=sale1,
            product=fg,
            inventory_item=fg_item,
            description="Wardrobe Sale 1",
            quantity=Decimal("1.000"),
            unit_price=Decimal("22000.00"),
            taxable_value=Decimal("22000.00"),
            line_total=Decimal("22000.00"),
        )
        sale2 = DirectSale.objects.create(
            sale_no="DS-TL-002",
            sale_date=self.today,
            financial_year=self.fy.code,
            doc_series=self.ds_seq,
            customer=self.customer,
            status="CONFIRMED",
            subtotal=Decimal("24000.00"),
            taxable_total=Decimal("24000.00"),
            grand_total=Decimal("24000.00"),
            received_total=Decimal("24000.00"),
            balance_total=Decimal("0.00"),
        )
        DirectSaleLine.objects.create(
            direct_sale=sale2,
            product=fg,
            inventory_item=fg_item,
            description="Wardrobe Sale 2",
            quantity=Decimal("1.000"),
            unit_price=Decimal("24000.00"),
            taxable_value=Decimal("24000.00"),
            line_total=Decimal("24000.00"),
        )

        # Linked contract
        Subscription.objects.create(
            customer=self.customer,
            product=fg,
            plan_type="RENT",
            tenure_months=6,
            start_date=self.today,
            total_amount=Decimal("25000.00"),
            monthly_amount=Decimal("1500.00"),
        )

        # ── Verify Finished Good Timeline Sheet API ──
        fg_res = self.client.get(f"/api/v1/admin/products/{fg.id}/timeline/")
        self.assertEqual(fg_res.status_code, status.HTTP_200_OK, fg_res.data)
        data = fg_res.data
        summary = data["summary"]
        self.assertEqual(data["product"]["item_type"], "FINISHED_GOOD")
        self.assertEqual(summary["purchase_count"], 3)
        self.assertEqual(summary["distinct_vendors_count"], 2)
        self.assertEqual(summary["latest_buy_unit_price"], "15000.00")
        self.assertEqual(summary["buy_price_change_amount"], "-1000.00")
        self.assertEqual(summary["buy_price_trend"], "DOWN")
        self.assertEqual(summary["min_buy_unit_price"], "14000.00")
        self.assertEqual(summary["max_buy_unit_price"], "16000.00")

        # Manufacturing check: (19200 material + 2000 labor line + 800 overhead) / 2 = 11000.00 per unit
        self.assertEqual(summary["production_jobs_count"], 1)
        self.assertEqual(summary["latest_mfg_unit_cost"], "11000.00")

        # Sales check: 22000 -> 24000 (+2000 UP), net revenue 46000.00, realized COGS = 11000 * 2 = 22000.00, profit = 24000.00
        self.assertEqual(summary["sales_count"], 2)
        self.assertEqual(summary["net_sales_revenue"], "46000.00")
        self.assertEqual(summary["latest_sell_unit_price"], "24000.00")
        self.assertEqual(summary["sell_price_change_amount"], "2000.00")
        self.assertEqual(summary["sell_price_trend"], "UP")
        self.assertEqual(summary["realized_cogs"], "22000.00")
        self.assertEqual(summary["realized_gross_profit"], "24000.00")
        self.assertEqual(summary["contracts_count"], 1)

        # Filtering query param works
        filt_res = self.client.get(f"/api/v1/admin/products/{fg.id}/timeline/?event_type=PURCHASE")
        self.assertEqual(filt_res.status_code, status.HTTP_200_OK)
        self.assertTrue(all(r["event_type"] == "PURCHASE" for r in filt_res.data["timeline"]))
        self.assertEqual(len(filt_res.data["timeline"]), 3)

        # ── Verify Raw Material Timeline Sheet shows vendor + where consumed ──
        rm_res = self.client.get(f"/api/v1/admin/products/{rm.id}/timeline/")
        self.assertEqual(rm_res.status_code, status.HTTP_200_OK, rm_res.data)
        self.assertEqual(rm_res.data["summary"]["distinct_vendors_count"], 1)
        self.assertEqual(rm_res.data["summary"]["latest_buy_unit_price"], "1200.00")
        self.assertEqual(rm_res.data["summary"]["used_in_boms_count"], 1)
        self.assertEqual(rm_res.data["summary"]["consumed_in_jobs_count"], 1)
        self.assertEqual(rm_res.data["manufacturing"]["used_in_boms"][0]["finished_good_code"], "FG-WARDROBE-1")

        # ── Verify Accessory Timeline Sheet works cleanly ──
        acc_res = self.client.get(f"/api/v1/admin/products/{acc.id}/timeline/")
        self.assertEqual(acc_res.status_code, status.HTTP_200_OK)
        self.assertEqual(acc_res.data["manufacturing"]["used_in_boms"][0]["finished_good_code"], "FG-WARDROBE-1")

        # ── Verify Service Product (no InventoryItem) Timeline Sheet works cleanly ──
        svc_res = self.client.get(f"/api/v1/admin/products/{svc_prod.id}/timeline/")
        self.assertEqual(svc_res.status_code, status.HTTP_200_OK, svc_res.data)
        self.assertEqual(svc_res.data["product"]["service_catalog_code"], "SVC-POLISH-01")
        self.assertEqual(svc_res.data["product"]["effective_selling_price"], "1500.00")
        self.assertEqual(svc_res.data["summary"]["used_in_boms_count"], 1)
        self.assertEqual(svc_res.data["summary"]["consumed_in_jobs_count"], 1)

        # ── Verify All Products Overview Matrix ──
        ov_res = self.client.get("/api/v1/admin/products/timeline-overview/?item_type=FINISHED_GOOD")
        self.assertEqual(ov_res.status_code, status.HTTP_200_OK, ov_res.data)
        self.assertEqual(ov_res.data["totals"]["products_count"], 1)
        row = ov_res.data["results"][0]
        self.assertEqual(row["product_code"], "FG-WARDROBE-1")
        self.assertEqual(row["sourcing_mode"], "BOTH")
        self.assertEqual(row["sales_revenue"], "46000.00")

    def test_credit_note_reduces_net_revenue_and_requires_admin(self):
        prod = Product.objects.create(
            name="Studio Chair",
            product_code="FG-CHAIR-9",
            base_price=Decimal("4000.00"),
            item_type=ProductItemType.FINISHED_GOOD,
        )
        inv_item = InventoryItem.objects.create(
            product=prod,
            default_stock_location=self.location,
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            purchase_unit_cost=Decimal("2500.00"),
        )
        inv = BillingInvoice.objects.create(
            document_no="INV-TL-99",
            invoice_date=self.today,
            financial_year=self.fy.code,
            doc_series=self.inv_seq,
            customer=self.customer,
            status=BillingDocumentStatus.APPROVED,
            subtotal=Decimal("8000.00"),
            taxable_total=Decimal("8000.00"),
            grand_total=Decimal("8000.00"),
            balance_total=Decimal("8000.00"),
        )
        from billing.models import BillingInvoiceLine

        BillingInvoiceLine.objects.create(
            invoice=inv,
            product=prod,
            inventory_item=inv_item,
            description="2 Studio Chairs",
            quantity=Decimal("2.000"),
            unit_price=Decimal("4000.00"),
            taxable_value=Decimal("8000.00"),
            line_total=Decimal("8000.00"),
        )
        cn = BillingCreditNote.objects.create(
            note_no="CN-TL-99",
            note_date=self.today,
            doc_series=self.cn_seq,
            original_invoice=inv,
            status=BillingDocumentStatus.APPROVED,
            taxable_adjustment=Decimal("4000.00"),
            tax_adjustment=Decimal("0.00"),
            total_adjustment=Decimal("4000.00"),
            reason="1 Chair Returned",
        )
        BillingCreditNoteLine.objects.create(
            credit_note=cn,
            inventory_item=inv_item,
            description="Returned Chair",
            quantity=Decimal("1.000"),
            taxable_value=Decimal("4000.00"),
            tax_amount=Decimal("0.00"),
            line_total=Decimal("4000.00"),
        )

        res = self.client.get(f"/api/v1/admin/products/{prod.id}/timeline/")
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(res.data["summary"]["gross_sales_revenue"], "8000.00")
        self.assertEqual(res.data["summary"]["credit_notes_total"], "4000.00")
        self.assertEqual(res.data["summary"]["net_sales_revenue"], "4000.00")
        # 2 sold - 1 returned => net COGS 2500.00, gross profit = 4000 - 2500 = 1500.00
        self.assertEqual(res.data["summary"]["realized_cogs"], "2500.00")
        self.assertEqual(res.data["summary"]["realized_gross_profit"], "1500.00")

        # Permission enforcement check
        self.client.force_authenticate(user=None)
        unauth = self.client.get(f"/api/v1/admin/products/{prod.id}/timeline/")
        self.assertIn(unauth.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
