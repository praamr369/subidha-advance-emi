from datetime import date
from decimal import Decimal

from django.test import TestCase
from rest_framework.test import APIClient

from accounting.models import (
    AccountingPeriod,
    AccountingPeriodStatus,
    BusinessTaxProfile,
    BusinessTaxRegistrationMode,
    ChartOfAccount,
    ChartOfAccountType,
    DocumentSequence,
    FinanceAccount,
    FinanceAccountCoaMapping,
    FinanceAccountKind,
    FinanceAccountMappingPurpose,
    FinancialYear,
    Vendor,
    VendorLedgerEntry,
)
from accounting.services.vendor_ledger_service import append_vendor_ledger_entry, get_vendor_outstanding
from billing.models import (
    B2BTransactionKind,
    B2BVendorSale,
    B2BVendorSalePaymentKind,
    B2BVendorSaleStatus,
    BillingTaxMode,
    DirectSale,
)
from billing.services.b2b_vendor_sale_service import (
    cancel_b2b_vendor_sale,
    create_b2b_vendor_sale,
    post_b2b_vendor_sale,
    record_b2b_vendor_payment,
)
from inventory.models import InventoryItem, InventoryItemType, StockLedger, StockMovementType
from products_core.models import Product
from products_pim.models import PimProduct, ProductCategory, ProductVariant
from products_pim.services.sync_service import PIMSyncService
from subscriptions.enums import ProductItemType
from tests.helpers import create_admin_user


class B2BVendorSaleTests(TestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="b2b_admin", phone="9382100001")
        self.financial_year = FinancialYear.objects.create(
            code="FY2026-27",
            name="FY 2026-27",
            start_date=date(2026, 4, 1),
            end_date=date(2027, 3, 31),
            is_active=True,
            activated_by=self.admin,
        )
        AccountingPeriod.objects.create(
            financial_year=self.financial_year,
            code="FY2026-27-DEC",
            label="December 2026",
            name="December 2026",
            start_date=date(2026, 12, 1),
            end_date=date(2026, 12, 31),
            status=AccountingPeriodStatus.OPEN,
        )
        DocumentSequence.objects.create(
            series_code="JOURNAL",
            document_type="JOURNAL_ENTRY",
            financial_year="2026-27",
            financial_year_ref=self.financial_year,
            prefix="JV",
            pattern="JV/FY{FY}/{number}",
            next_number=1,
        )
        BusinessTaxProfile.objects.create(
            mode=BusinessTaxRegistrationMode.GST_REGULAR,
            legal_name="Subidha Furniture",
            gstin="19AABCS1234F1Z5",
            state_code="19",
            state_name="West Bengal",
            effective_from=date(2026, 4, 1),
            is_active=True,
        )
        self.cash_chart = ChartOfAccount.objects.create(
            code="B2B-CASH-100",
            name="B2B Cash Desk",
            account_type=ChartOfAccountType.ASSET,
            allow_manual_posting=True,
        )
        self.cash_account = FinanceAccount.objects.create(
            name="Main Cash",
            kind=FinanceAccountKind.CASH,
            chart_account=self.cash_chart,
            is_active=True,
            is_real_settlement_account=True,
        )
        FinanceAccountCoaMapping.objects.create(
            finance_account=self.cash_account,
            chart_account=self.cash_chart,
            purpose=FinanceAccountMappingPurpose.CASH_COLLECTION,
            is_active=True,
        )

        self.vendor_intra = Vendor.objects.create(
            name="Asansol Timber & Hardware",
            phone="9800001111",
            gstin="19AACCT9999K1Z2",
            state_code="19",
            state_name="West Bengal",
            address="GT Road, Asansol",
        )
        self.vendor_inter = Vendor.objects.create(
            name="Jharkhand Ply Traders",
            phone="9800002222",
            gstin="20AADCJ8888M1Z9",
            state_code="20",
            state_name="Jharkhand",
            address="Dhanbad",
        )

        self.cat_fg = ProductCategory.objects.create(name="Beds", slug="beds", product_type="FINISHED_GOOD")
        self.cat_rm = ProductCategory.objects.create(name="Plywood", slug="plywood", product_type="RAW_MATERIAL")
        self.cat_acc = ProductCategory.objects.create(name="Hinges", slug="hinges", product_type="ACCESSORY")

        self.pim_fg = PimProduct.objects.create(
            code="FG-BED-001",
            name="Teak Queen Bed",
            category=self.cat_fg,
            base_price=Decimal("25000.00"),
            wholesale_price=Decimal("19500.00"),
            cost_price=Decimal("16000.00"),
            product_type="FINISHED_GOOD",
        )
        self.fg_product = PIMSyncService.sync_pim_product_to_operational_product(self.pim_fg)
        self.fg_product.gst_rate = Decimal("18.00")
        self.fg_product.hsn_sac_code = "9403"
        self.fg_product.save(update_fields=["gst_rate", "hsn_sac_code"])
        self.fg_inv, _ = InventoryItem.objects.get_or_create(
            product=self.fg_product,
            defaults={
                "sku": "FG-BED-001",
                "stock_item_type": InventoryItemType.FINISHED_GOOD,
                "opening_stock_qty": Decimal("10.000"),
            },
        )
        self.fg_inv.opening_stock_qty = Decimal("10.000")
        self.fg_inv.save(update_fields=["opening_stock_qty"])

        self.rm_product = Product.objects.create(
            product_code="RM-PLY-18MM",
            name="Commercial Plyboard 18mm",
            base_price=Decimal("2200.00"),
            wholesale_price=Decimal("1850.00"),
            item_type=ProductItemType.RAW_MATERIAL,
            is_emi_enabled=False,
            is_rent_enabled=False,
            is_lease_enabled=False,
            is_direct_sale_enabled=True,
            gst_rate=Decimal("18.00"),
            hsn_sac_code="4412",
        )
        self.rm_inv = InventoryItem.objects.create(
            product=self.rm_product,
            sku="RM-PLY-18MM",
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            opening_stock_qty=Decimal("25.000"),
        )

        self.acc_product = Product.objects.create(
            product_code="ACC-HINGE-01",
            name="Hydraulic Soft Close Hinge",
            base_price=Decimal("450.00"),
            wholesale_price=Decimal("320.00"),
            item_type=ProductItemType.ACCESSORY,
            is_emi_enabled=False,
            is_rent_enabled=False,
            is_lease_enabled=False,
            is_direct_sale_enabled=True,
            gst_rate=Decimal("18.00"),
            hsn_sac_code="8302",
        )
        self.acc_inv = InventoryItem.objects.create(
            product=self.acc_product,
            sku="ACC-HINGE-01",
            stock_item_type=InventoryItemType.ACCESSORY,
            opening_stock_qty=Decimal("50.000"),
        )

    def test_pim_wholesale_price_syncs_independently_of_base_price(self):
        variant = ProductVariant.objects.create(
            product=self.pim_fg,
            sku="FG-BED-001-KING",
            price=Decimal("28000.00"),
            wholesale_price=Decimal("22000.00"),
            cost_price=Decimal("18000.00"),
        )
        op = PIMSyncService.sync_variant_to_operational_product(variant)
        self.assertEqual(op.base_price, Decimal("28000.00"))
        self.assertEqual(op.wholesale_price, Decimal("22000.00"))
        self.assertEqual(self.fg_product.base_price, Decimal("25000.00"))
        self.assertEqual(self.fg_product.wholesale_price, Decimal("19500.00"))

    def test_b2b_gst_sale_uses_wholesale_price_updates_stock_journal_and_vendor_ledger(self):
        sale = create_b2b_vendor_sale(
            payload={
                "vendor": self.vendor_intra,
                "sale_date": date(2026, 12, 2),
                "transaction_kind": B2BTransactionKind.WHOLESALE_SALE,
                "tax_mode": BillingTaxMode.GST,
                "tax_calculation_mode": DirectSale.TaxCalculationMode.GST_EXCLUSIVE,
                "lines": [
                    {"product": self.fg_product, "quantity": Decimal("2.000")},
                    {"product": self.rm_product, "quantity": Decimal("4.000")},
                    {"product": self.acc_product, "quantity": Decimal("5.000")},
                ],
            },
            created_by=self.admin,
            auto_post=True,
        )
        # Expected taxable = 2*19500 + 4*1850 + 5*320 = 39000 + 7400 + 1600 = 48000.00
        # GST 18% intra-state -> CGST 4320.00 + SGST 4320.00 = 8640.00, Grand = 56640.00
        self.assertEqual(sale.status, B2BVendorSaleStatus.POSTED)
        self.assertEqual(sale.taxable_total, Decimal("48000.00"))
        self.assertEqual(sale.cgst_total, Decimal("4320.00"))
        self.assertEqual(sale.sgst_total, Decimal("4320.00"))
        self.assertEqual(sale.igst_total, Decimal("0.00"))
        self.assertEqual(sale.tax_total, Decimal("8640.00"))
        self.assertEqual(sale.grand_total, Decimal("56640.00"))
        self.assertEqual(sale.balance_total, Decimal("56640.00"))
        self.assertIsNotNone(sale.posted_journal_entry_id)

        # Stock deducted
        self.assertEqual(self.fg_inv.current_stock_quantity(), Decimal("8.000"))
        self.assertEqual(self.rm_inv.current_stock_quantity(), Decimal("21.000"))
        self.assertEqual(self.acc_inv.current_stock_quantity(), Decimal("45.000"))
        self.assertEqual(
            StockLedger.objects.filter(reference_model="B2BVendorSaleLine", movement_type=StockMovementType.SALE_OUT).count(),
            3,
        )

        # Vendor ledger entry created (credit)
        entry = VendorLedgerEntry.objects.get(vendor=self.vendor_intra, source_type="B2B_VENDOR_SALE", source_id=sale.id)
        self.assertEqual(entry.entry_type, "B2B_SALE")
        self.assertEqual(entry.credit, Decimal("56640.00"))

        outstanding = get_vendor_outstanding(self.vendor_intra)
        self.assertEqual(outstanding["b2b_sales"], "56640.00")
        self.assertEqual(outstanding["b2b_receivable"], "56640.00")

        # Record partial cash receipt
        record_b2b_vendor_payment(
            b2b_sale_id=sale.id,
            payment_date=date(2026, 12, 2),
            amount=Decimal("20000.00"),
            payment_kind=B2BVendorSalePaymentKind.RECEIPT,
            finance_account_id=self.cash_account.id,
            payment_method="CASH",
            created_by=self.admin,
        )
        sale.refresh_from_db()
        self.assertEqual(sale.received_total, Decimal("20000.00"))
        self.assertEqual(sale.balance_total, Decimal("36640.00"))

        outstanding_after_cash = get_vendor_outstanding(self.vendor_intra)
        self.assertEqual(outstanding_after_cash["b2b_payments_received"], "20000.00")
        self.assertEqual(outstanding_after_cash["b2b_receivable"], "36640.00")

    def test_non_gst_inter_state_and_payable_offset_and_cancel_reversal(self):
        # Give vendor_inter an opening payable of 10000.00
        append_vendor_ledger_entry(
            vendor_id=self.vendor_inter.id,
            entry_type="OPENING_BALANCE",
            source_type="OPENING",
            source_id=1,
            source_reference="OP-1",
            debit=Decimal("10000.00"),
            credit=Decimal("0.00"),
            created_by=self.admin,
        )
        # Non-GST vendor transfer bill
        transfer_sale = create_b2b_vendor_sale(
            payload={
                "vendor": self.vendor_inter,
                "sale_date": date(2026, 12, 2),
                "transaction_kind": B2BTransactionKind.VENDOR_TRANSFER,
                "tax_mode": BillingTaxMode.NON_GST,
                "lines": [{"product": self.rm_product, "quantity": Decimal("2.000")}],
            },
            created_by=self.admin,
            auto_post=True,
        )
        self.assertEqual(transfer_sale.tax_mode, BillingTaxMode.NON_GST)
        self.assertEqual(transfer_sale.tax_total, Decimal("0.00"))
        self.assertEqual(transfer_sale.grand_total, Decimal("3700.00"))

        # Offset against vendor payable
        record_b2b_vendor_payment(
            b2b_sale_id=transfer_sale.id,
            payment_date=date(2026, 12, 2),
            amount=Decimal("3700.00"),
            payment_kind=B2BVendorSalePaymentKind.PAYABLE_OFFSET,
            created_by=self.admin,
        )
        out = get_vendor_outstanding(self.vendor_inter)
        self.assertEqual(out["outstanding"], "6300.00")
        self.assertEqual(out["b2b_receivable"], "0.00")
        self.assertEqual(out["net_position"], "6300.00")

        # Inter-state GST sale (unpaid) -> IGST, then cancel -> stock restored
        igst_sale = create_b2b_vendor_sale(
            payload={
                "vendor": self.vendor_inter,
                "sale_date": date(2026, 12, 2),
                "tax_mode": BillingTaxMode.GST,
                "tax_calculation_mode": DirectSale.TaxCalculationMode.GST_EXCLUSIVE,
                "lines": [{"product": self.acc_product, "quantity": Decimal("10.000")}],
            },
            created_by=self.admin,
            auto_post=True,
        )
        self.assertEqual(igst_sale.cgst_total, Decimal("0.00"))
        self.assertEqual(igst_sale.sgst_total, Decimal("0.00"))
        self.assertEqual(igst_sale.igst_total, Decimal("576.00"))
        self.assertEqual(igst_sale.grand_total, Decimal("3776.00"))
        self.assertEqual(self.acc_inv.current_stock_quantity(), Decimal("40.000"))

        cancel_b2b_vendor_sale(b2b_sale_id=igst_sale.id, performed_by=self.admin, reason="Order cancelled by vendor")
        igst_sale.refresh_from_db()
        self.assertEqual(igst_sale.status, B2BVendorSaleStatus.CANCELLED)
        self.assertEqual(self.acc_inv.current_stock_quantity(), Decimal("50.000"))
        out_after_cancel = get_vendor_outstanding(self.vendor_inter)
        self.assertEqual(out_after_cancel["b2b_receivable"], "0.00")

    def test_api_b2b_sales_endpoints_and_gstr_b2b(self):
        client = APIClient()
        client.force_authenticate(user=self.admin)

        res = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "vendor_id": self.vendor_intra.id,
                "sale_date": "2026-12-02",
                "transaction_kind": "WHOLESALE_SALE",
                "tax_mode": "GST",
                "tax_calculation_mode": "GST_EXCLUSIVE",
                "auto_post": True,
                "lines": [
                    {"product_id": self.fg_product.id, "quantity": "1.000"},
                ],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.content)
        sale_id = res.data["id"]
        self.assertEqual(res.data["status"], "POSTED")
        self.assertEqual(res.data["grand_total"], "23010.00")

        pay_res = client.post(
            f"/api/v1/billing/b2b-sales/{sale_id}/record-payment/",
            {
                "payment_date": "2026-12-02",
                "amount": "23010.00",
                "payment_kind": "RECEIPT",
                "finance_account_id": self.cash_account.id,
                "payment_method": "CASH",
            },
            format="json",
        )
        self.assertEqual(pay_res.status_code, 201, pay_res.content)
        self.assertEqual(pay_res.data["b2b_sale"]["balance_total"], "0.00")

        sum_res = client.get("/api/v1/billing/b2b-sales/summary/")
        self.assertEqual(sum_res.status_code, 200)
        self.assertEqual(sum_res.data["posted_count"], 1)

        gstr_res = client.get("/api/v1/admin/reports/gstr/?date_from=2026-12-01&date_to=2026-12-31")
        self.assertEqual(gstr_res.status_code, 200)
        self.assertEqual(gstr_res.data["summary"]["b2b_invoices"], 1)
