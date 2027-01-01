from calendar import monthrange
from datetime import date
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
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
    B2BBuyerType,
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
from crm.models import PartyMaster
from inventory.models import InventoryItem, InventoryItemType, StockAdjustment, StockLedger, StockLocation, StockMovementType
from products_core.models import Product
from products_pim.models import PimProduct, ProductCategory, ProductVariant
from products_pim.services.sync_service import PIMSyncService
from subscriptions.enums import ProductItemType
from tests.helpers import create_admin_user, create_cashier_user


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
        # Ensure the current local date (e.g. Jan 2027+ reversals / quick stock-in)
        # always has an open accounting period so this test never breaks on month/year rollover.
        today = timezone.localdate()
        if not AccountingPeriod.objects.filter(
            start_date__lte=today, end_date__gte=today
        ).exists():
            m_start = today.replace(day=1)
            m_end = today.replace(day=monthrange(today.year, today.month)[1])
            AccountingPeriod.objects.create(
                financial_year=self.financial_year,
                code=f"FY2026-27-{today.strftime('%b%y').upper()}",
                label=today.strftime("%B %Y"),
                name=today.strftime("%B %Y"),
                start_date=m_start,
                end_date=m_end,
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

    def test_walkin_unregistered_b2b_sale_posts_wholesale_and_cogs_journals_and_skips_vendor_ledger(self):
        from accounting.models import JournalEntry
        from accounting.services.accounting_bridge_purchase_bill_service import (
            SKIPPED_STOCK_LEDGER_EVENT_KEY,
            stock_ledger_candidate,
        )
        from accounting.services.reporting_service import build_profit_loss
        from subscriptions.services.business_intelligence_service import build_profitability_view
        from subscriptions.services.phase5_filter_service import AdminReportFilter

        client = APIClient()
        client.force_authenticate(user=self.admin)

        res = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "party_mode": "WALK_IN",
                "buyer_name": "Asansol Walk-in Decor Hub",
                "buyer_phone": "9900001234",
                "buyer_address": "Station Road, Asansol",
                "buyer_state_code": "19",
                "sale_date": "2026-12-05",
                "transaction_kind": "WHOLESALE_SALE",
                "tax_mode": "NON_GST",
                "auto_post": True,
                "lines": [
                    {"product_id": self.fg_product.id, "quantity": "2.000"},
                ],
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201, res.content)
        data = res.data
        sale = B2BVendorSale.objects.get(pk=data["id"])
        self.assertIsNone(sale.vendor)
        self.assertEqual(sale.buyer_type, B2BBuyerType.WALKIN_UNREGISTERED)
        self.assertEqual(sale.vendor_name_snapshot, "Asansol Walk-in Decor Hub")
        self.assertEqual(sale.vendor_code_snapshot, "WALKIN")
        self.assertEqual(sale.taxable_total, Decimal("39000.00"))
        # PIM cost_price = 16000.00 * 2 = 32000.00 COGS; Profit = 39000 - 32000 = 7000.00
        self.assertEqual(sale.cogs_total, Decimal("32000.00"))
        self.assertEqual(sale.gross_profit, Decimal("7000.00"))

        # Stock reduced automatically
        self.assertEqual(self.fg_inv.current_stock_quantity(), Decimal("8.000"))

        # Revenue journal credits B2B-4000 WHOLESALE_INCOME (NOT REV-4000)
        rev_lines = list(sale.posted_journal_entry.lines.select_related("chart_account").all())
        credit_codes = {ln.chart_account.code for ln in rev_lines if ln.credit_amount > 0}
        self.assertEqual(credit_codes, {"B2B-4000"})

        # Immediate COGS journal debits COGS-5000 and credits INV-1200
        self.assertIsNotNone(sale.cogs_journal_entry_id)
        cogs_lines = list(sale.cogs_journal_entry.lines.select_related("chart_account").all())
        cogs_debits = {ln.chart_account.code: ln.debit_amount for ln in cogs_lines if ln.debit_amount > 0}
        cogs_credits = {ln.chart_account.code: ln.credit_amount for ln in cogs_lines if ln.credit_amount > 0}
        self.assertEqual(cogs_debits, {"COGS-5000": Decimal("32000.00")})
        self.assertEqual(cogs_credits, {"INV-1200": Decimal("32000.00")})

        # Walk-in sale does NOT create VendorLedgerEntry
        self.assertEqual(VendorLedgerEntry.objects.filter(source_type="B2B_VENDOR_SALE", source_id=sale.id).count(), 0)

        # Payable offset blocked for walk-in
        offset_res = client.post(
            f"/api/v1/billing/b2b-sales/{sale.id}/record-payment/",
            {"amount": "1000.00", "payment_kind": "PAYABLE_OFFSET", "payment_date": "2026-12-05"},
            format="json",
        )
        self.assertEqual(offset_res.status_code, 400)

        # Cash receipt works cleanly for walk-in
        rcpt_res = client.post(
            f"/api/v1/billing/b2b-sales/{sale.id}/record-payment/",
            {
                "amount": "10000.00",
                "payment_kind": "RECEIPT",
                "finance_account_id": self.cash_account.id,
                "payment_method": "CASH",
                "payment_date": "2026-12-05",
            },
            format="json",
        )
        self.assertEqual(rcpt_res.status_code, 201, rcpt_res.content)
        self.assertEqual(rcpt_res.data["b2b_sale"]["balance_total"], "29000.00")

        # COGS Bridge skips StockLedger row already posted directly by B2BVendorSale
        sl_row = StockLedger.objects.get(
            reference_model="B2BVendorSaleLine",
            reference_id=f"{sale.id}:{sale.lines.first().id}",
        )
        candidate = stock_ledger_candidate(sl_row)
        self.assertEqual(candidate["event_key"], SKIPPED_STOCK_LEDGER_EVENT_KEY)

        # P&L & BI reflect wholesale revenue and COGS
        pl = build_profit_loss(start_date=date(2026, 12, 1), end_date=date(2026, 12, 31))
        income_codes = {row["account_code"]: row["amount"] for row in pl["income"]}
        expense_codes = {row["account_code"]: row["amount"] for row in pl["expenses"]}
        self.assertEqual(income_codes.get("B2B-4000"), "39000.00")
        self.assertEqual(expense_codes.get("COGS-5000"), "32000.00")

        bi = build_profitability_view(
            flt=AdminReportFilter(
                date_from=date(2026, 12, 1),
                date_to=date(2026, 12, 31),
                contract_type=None,
                payment_method=None,
                status=None,
                partner_id=None,
                product_id=None,
                category_id=None,
                customer_id=None,
                branch_id=None,
                collected_by_id=None,
                overdue_only=False,
                unreconciled_only=False,
                ignored_filters=[],
            )
        )
        self.assertEqual(bi["summary"]["wholesale_revenue"], "39000.00")
        self.assertEqual(bi["summary"]["wholesale_cogs"], "32000.00")
        self.assertEqual(bi["summary"]["wholesale_profit"], "7000.00")

        # Cancel another unpaid walk-in sale -> reverses both revenue & COGS journals + restores stock
        sale2 = create_b2b_vendor_sale(
            payload={
                "party_mode": "WALK_IN",
                "buyer_name": "Durgapur Walk-in Trader",
                "sale_date": date(2026, 12, 6),
                "tax_mode": BillingTaxMode.NON_GST,
                "lines": [{"product": self.fg_product, "quantity": Decimal("1.000")}],
            },
            created_by=self.admin,
            auto_post=True,
        )
        self.assertEqual(self.fg_inv.current_stock_quantity(), Decimal("7.000"))
        cancel_b2b_vendor_sale(b2b_sale_id=sale2.id, performed_by=self.admin, reason="Buyer returned order")
        self.assertEqual(self.fg_inv.current_stock_quantity(), Decimal("8.000"))
        self.assertTrue(JournalEntry.objects.filter(source_model="B2BVendorSaleCancel", source_id=str(sale2.id)).exists())
        self.assertTrue(JournalEntry.objects.filter(source_model="B2BVendorSaleCogsCancel", source_id=str(sale2.id)).exists())

    def test_inline_new_vendor_creation_and_quick_stock_in_and_admin_cost_search(self):
        StockLocation.objects.create(
            code="MAIN-WH",
            name="Main Wholesale Warehouse",
            is_active=True,
            is_default_receiving_location=True,
        )
        client = APIClient()
        client.force_authenticate(user=self.admin)

        # Quick stock-in adds 5 units of rm_product at cost 1200.00
        stock_res = client.post(
            "/api/v1/billing/b2b-sales/quick-stock-in/",
            {
                "product_id": self.rm_product.id,
                "quantity": "5.000",
                "unit_cost": "1200.00",
                "notes": "Quick stock replenish for B2B",
            },
            format="json",
        )
        self.assertEqual(stock_res.status_code, 201, stock_res.content)
        self.assertEqual(stock_res.data["new_available"], "30.000")
        self.assertEqual(StockAdjustment.objects.filter(pk=stock_res.data["stock_adjustment_id"], status="POSTED").count(), 1)
        self.assertEqual(self.rm_inv.current_stock_quantity(), Decimal("30.000"))

        # Inline create new vendor & sell 4 units of rm_product
        sale_res = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "party_mode": "NEW",
                "new_vendor_name": "Burdwan Timber Co",
                "new_vendor_phone": "9830098300",
                "new_vendor_gstin": "19AAACB1111D1Z5",
                "new_vendor_address": "GT Road, Burdwan",
                "sale_date": "2026-12-07",
                "transaction_kind": "WHOLESALE_SALE",
                "tax_mode": "GST",
                "tax_calculation_mode": "GST_EXCLUSIVE",
                "auto_post": True,
                "lines": [{"product_id": self.rm_product.id, "quantity": "4.000"}],
            },
            format="json",
        )
        self.assertEqual(sale_res.status_code, 201, sale_res.content)
        new_vendor_id = sale_res.data["vendor"]
        self.assertIsNotNone(new_vendor_id)
        self.assertEqual(sale_res.data["buyer_type"], "REGISTERED_VENDOR")
        self.assertTrue(PartyMaster.objects.filter(links__source_reference=f"VENDOR-{new_vendor_id}").exists())
        self.assertEqual(self.rm_inv.current_stock_quantity(), Decimal("26.000"))
        # Cost came from rm_inv standard_unit_cost set during quick stock-in (1200 * 4 = 4800), wholesale 1850 * 4 = 7400
        self.assertEqual(sale_res.data["cogs_total"], "4800.00")
        self.assertEqual(sale_res.data["gross_profit"], "2600.00")

        # Summary includes channel ledger overview and profit
        sum_res = client.get("/api/v1/billing/b2b-sales/summary/")
        self.assertEqual(sum_res.status_code, 200)
        channels = {row["channel"]: row["code"] for row in sum_res.data["channel_ledger_accounts"]}
        self.assertEqual(channels["WHOLESALE_B2B"], "B2B-4000")
        self.assertEqual(channels["DIRECT_SALE"], "REV-4000")
        self.assertEqual(channels["SFEMI"], "EMI-4000")
        self.assertEqual(channels["RENT"], "RENT-4000")
        self.assertEqual(channels["LEASE"], "LEASE-4000")

        # Admin product search exposes cost & wholesale; Cashier search NEVER exposes cost or wholesale
        admin_search = client.get("/api/v1/admin/billing/products/search/?q=FG-BED-001&include_inventory=true")
        self.assertEqual(admin_search.status_code, 200)
        fg_row = next(r for r in admin_search.data["results"] if r["id"] == self.fg_product.id)
        self.assertEqual(fg_row["wholesale_price"], "19500.00")
        self.assertEqual(fg_row["cost_price"], "16000.00")

        cashier_user = create_cashier_user(username="b2b_cashier", phone="9382100099")
        cashier_client = APIClient()
        cashier_client.force_authenticate(user=cashier_user)
        cashier_search = cashier_client.get("/api/v1/cashier/billing/products/search/?q=FG-BED-001&include_all=true")
        self.assertEqual(cashier_search.status_code, 200)
        c_row = next(r for r in cashier_search.data["results"] if r["id"] == self.fg_product.id)
        self.assertNotIn("cost_price", c_row)
        self.assertNotIn("wholesale_price", c_row)

    def test_walkin_b2b_with_initial_payment_string_date_and_zero_price_line(self):
        """Regression test for initial_payment.payment_date ISO string + zero-rate line."""
        main_loc = StockLocation.objects.create(
            code="MAIN",
            name="Main Showroom",
            is_active=True,
            is_default_receiving_location=True,
        )
        rail = Product.objects.create(
            product_code="STEELSIDERAI-0001",
            name="Steel Side Rail(Normal)",
            base_price=Decimal("1500.00"),
            item_type=ProductItemType.ACCESSORY,
            is_emi_enabled=False,
            is_rent_enabled=False,
            is_lease_enabled=False,
            is_direct_sale_enabled=True,
        )
        rail_inv = InventoryItem.objects.create(
            product=rail,
            sku="STEELSIDERAI-0001",
            stock_item_type=InventoryItemType.ACCESSORY,
            default_stock_location=main_loc,
            opening_stock_qty=Decimal("4.000"),
        )
        bed = Product.objects.create(
            product_code="BAHU-BED-MET-K(FX7F",
            name="BAHUBALI BED (Material: Metal, Size: King (6 ft x 7 ft), Base Material: Stainless Steel, Storage: No)",
            base_price=Decimal("13500.00"),
            item_type=ProductItemType.FINISHED_GOOD,
            is_direct_sale_enabled=True,
        )
        bed_inv = InventoryItem.objects.create(
            product=bed,
            sku="BAHU-BED-MET-K(FX7F",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            default_stock_location=main_loc,
            opening_stock_qty=Decimal("1.000"),
            standard_unit_cost=Decimal("6000.00"),
        )

        client = APIClient()
        client.force_authenticate(user=self.admin)
        resp = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "party_mode": "WALK_IN",
                "vendor_id": None,
                "walkin_create_vendor_profile": False,
                "buyer_name": "JK Furniture",
                "buyer_phone": "+91 96149 58896",
                "buyer_gstin": "",
                "buyer_address": "Asansol",
                "buyer_state_code": "",
                "sale_date": "2026-12-11",
                "due_date": None,
                "stock_location": main_loc.id,
                "transaction_kind": "WHOLESALE_SALE",
                "tax_mode": "NON_GST",
                "tax_calculation_mode": "NON_GST",
                "auto_post": True,
                "allow_negative_stock": False,
                "initial_payment": {
                    "amount": "6000.00",
                    "payment_date": "2026-12-11",
                    "payment_kind": "RECEIPT",
                    "finance_account_id": self.cash_account.id,
                    "payment_method": "CASH",
                    "reference_no": "",
                },
                "lines": [
                    {
                        "product_id": rail.id,
                        "description": rail.name,
                        "quantity": "2",
                        "unit_price": "0",
                        "discount_amount": "0.00",
                        "gst_rate": None,
                        "hsn_sac_code": "",
                    },
                    {
                        "product_id": bed.id,
                        "description": bed.name,
                        "quantity": "1",
                        "unit_price": "6000",
                        "discount_amount": "0.00",
                        "gst_rate": None,
                        "hsn_sac_code": "",
                    },
                ],
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.data["status"], "POSTED")
        self.assertEqual(resp.data["grand_total"], "6000.00")
        self.assertEqual(resp.data["cogs_total"], "6000.00")
        self.assertEqual(resp.data["gross_profit"], "0.00")
        self.assertEqual(resp.data["received_total"], "6000.00")
        self.assertEqual(resp.data["balance_total"], "0.00")
        self.assertEqual(len(resp.data["payments"]), 1)
        self.assertEqual(resp.data["payments"][0]["payment_date"], "2026-12-11")
        self.assertEqual(rail_inv.current_stock_quantity(), Decimal("2.000"))
        self.assertEqual(bed_inv.current_stock_quantity(), Decimal("0.000"))

    def test_b2b_payment_resolves_coa_mapping_and_coerces_string_dates_and_errors(self):
        from accounting.services.document_sequence_service import build_document_numbering_readiness
        from accounting.services.period_service import invalidate_period_memo

        other_chart = ChartOfAccount.objects.create(
            code="BANK-9010",
            name="Fallback Bank",
            account_type=ChartOfAccountType.ASSET,
            allow_manual_posting=True,
        )
        upi_chart = ChartOfAccount.objects.create(
            code="UPI-9020",
            name="UPI Mapped Clearing",
            account_type=ChartOfAccountType.ASSET,
            allow_manual_posting=True,
        )
        upi_fa = FinanceAccount.objects.create(
            name="UPI Settlement Desk",
            kind=FinanceAccountKind.UPI,
            chart_account=other_chart,
            is_active=True,
            is_real_settlement_account=True,
        )
        FinanceAccountCoaMapping.objects.create(
            finance_account=upi_fa,
            chart_account=upi_chart,
            purpose=FinanceAccountMappingPurpose.UPI_COLLECTION,
            is_active=True,
            is_default=False,
        )

        sale = create_b2b_vendor_sale(
            payload={
                "party_mode": "WALK_IN",
                "buyer_name": "Mapped COA Walk-in",
                "sale_date": "2026-12-11",
                "tax_mode": BillingTaxMode.NON_GST,
                "lines": [{"product": self.fg_product, "quantity": Decimal("1.000"), "unit_price": Decimal("5000.00")}],
            },
            created_by=self.admin,
            auto_post=True,
        )
        payment = record_b2b_vendor_payment(
            b2b_sale_id=sale.id,
            payment_date="2026-12-11",
            amount=Decimal("2000.00"),
            payment_kind=B2BVendorSalePaymentKind.RECEIPT,
            finance_account_id=upi_fa.id,
            payment_method="UPI",
            created_by=self.admin,
        )
        debit_codes = {
            ln.chart_account.code for ln in payment.posted_journal_entry.lines.select_related("chart_account").all() if ln.debit_amount > 0
        }
        self.assertEqual(debit_codes, {"UPI-9020"})

        readiness = build_document_numbering_readiness(reference_date=date(2026, 12, 11))
        rows_by_type = {row["document_type"]: row for row in readiness["sequences"]}
        self.assertTrue(rows_by_type["B2B_VENDOR_SALE"]["configured"])
        self.assertEqual(rows_by_type["B2B_VENDOR_SALE"]["next_number"], 2)
        self.assertTrue(rows_by_type["B2B_VENDOR_RECEIPT"]["configured"])
        self.assertEqual(rows_by_type["B2B_VENDOR_RECEIPT"]["next_number"], 2)

        client = APIClient()
        client.force_authenticate(user=self.admin)

        # Collision detection catches stale next_number cleanly as 400 instead of IntegrityError 500
        DocumentSequence.objects.filter(document_type="B2B_VENDOR_SALE").update(next_number=1)
        collision = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "party_mode": "WALK_IN",
                "buyer_name": "Collision Test",
                "sale_date": "2026-12-11",
                "lines": [{"product_id": self.fg_product.id, "quantity": "1", "unit_price": "100.00"}],
            },
            format="json",
        )
        self.assertEqual(collision.status_code, 400)
        self.assertIn("already exists", str(collision.data["detail"]))
        DocumentSequence.objects.filter(document_type="B2B_VENDOR_SALE").update(next_number=2)

        bad_prod = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "party_mode": "WALK_IN",
                "buyer_name": "Bad Product Test",
                "sale_date": "2026-12-11",
                "lines": [{"product_id": 999999, "quantity": "1", "unit_price": "100.00"}],
            },
            format="json",
        )
        self.assertEqual(bad_prod.status_code, 400)

        bad_fa = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "party_mode": "WALK_IN",
                "buyer_name": "Bad Finance Account",
                "sale_date": "2026-12-11",
                "auto_post": True,
                "initial_payment": {
                    "amount": "100.00",
                    "payment_date": "2026-12-11",
                    "payment_kind": "RECEIPT",
                    "finance_account_id": 999999,
                    "payment_method": "CASH",
                },
                "lines": [{"product_id": self.fg_product.id, "quantity": "1", "unit_price": "100.00"}],
            },
            format="json",
        )
        self.assertEqual(bad_fa.status_code, 400)

        zero_bill = client.post(
            "/api/v1/billing/b2b-sales/",
            {
                "party_mode": "WALK_IN",
                "buyer_name": "Zero Bill Test",
                "sale_date": "2026-12-11",
                "auto_post": True,
                "lines": [{"product_id": self.acc_product.id, "quantity": "1", "unit_price": "0.00"}],
            },
            format="json",
        )
        self.assertEqual(zero_bill.status_code, 400)
        self.assertIn("greater than zero", str(zero_bill.data["detail"]))

        missing_sale = client.post("/api/v1/billing/b2b-sales/999999/post/", {}, format="json")
        self.assertEqual(missing_sale.status_code, 404)

        # Legacy FY code "FY 2026" aligns sequence automatically instead of failing
        invalidate_period_memo()
        try:
            self.financial_year.code = "FY 2026"
            self.financial_year.save(update_fields=["code"])
            DocumentSequence.objects.filter(document_type="JOURNAL_ENTRY").update(financial_year="2026")
            fy_res = client.post(
                "/api/v1/billing/b2b-sales/",
                {
                    "party_mode": "WALK_IN",
                    "buyer_name": "Legacy FY Code Test",
                    "sale_date": "2026-12-11",
                    "auto_post": True,
                    "lines": [{"product_id": self.fg_product.id, "quantity": "1", "unit_price": "1000.00"}],
                },
                format="json",
            )
            self.assertEqual(fy_res.status_code, 201, fy_res.content)
            self.assertEqual(fy_res.data["financial_year"], "2026")
        finally:
            invalidate_period_memo()
