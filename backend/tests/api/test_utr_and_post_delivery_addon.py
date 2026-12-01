from datetime import date
from decimal import Decimal

from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import (
    ChartOfAccount,
    ChartOfAccountType,
    EmployeeProfile,
    FinanceAccount,
    FinanceAccountKind,
    SalarySheetStatus,
    Vendor,
)
from accounting.services.document_sequence_service import DocumentType
from accounting.services.salary_posting_service import approve_salary_sheet, post_salary_sheet
from accounting.services.vendor_payment_desk_service import pay_vendor_advance, pay_vendor_bills
from api.v1.serializers.accounting import SalaryPaymentSerializer
from api.v1.serializers.accounting_phase3 import VendorSettlementSerializer
from api.v1.serializers.contract_references import UnifiedReceivableCollectSerializer
from api.v1.serializers.finance_operations import (
    CashierAdvanceCollectionSerializer,
    CashierPaymentCollectionSerializer,
    FinanceTransferCreateSerializer,
)
from api.v1.serializers.inventory import VendorPaymentSerializer
from api.v1.serializers.partner_collection_request import PartnerCollectionRequestCreateSerializer
from billing.models import (
    BillingDebitNote,
    DirectSale,
    DirectSaleStatus,
    ReceiptDocument,
)
from inventory.models import InventoryItem, StockLedger, StockMovementType
from tests.accounting.helpers import seed_bridge_ready_environment
from tests.helpers import (
    create_admin_user,
    create_cashier_user,
    create_customer_profile,
    create_product,
    ensure_document_numbering_profile_for_date,
    ensure_test_accounting_posting_prerequisites,
    ensure_test_collection_purpose_mapping,
)


class GlobalOnlineUtrAndPostDeliveryAddonTests(APITestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="utr_addon_admin", phone="9399000011")
        self.cashier = create_cashier_user(username="utr_addon_cashier", phone="9399000012")
        self.client.force_authenticate(user=self.admin)

        ensure_test_accounting_posting_prerequisites(performed_by=self.admin)
        ensure_test_accounting_posting_prerequisites(date(2026, 4, 1), performed_by=self.admin)
        for doc_type in (
            DocumentType.DIRECT_SALE,
            DocumentType.TAX_INVOICE,
            DocumentType.DIRECT_SALE_RECEIPT,
            DocumentType.DEBIT_NOTE,
            DocumentType.JOURNAL_ENTRY,
        ):
            ensure_document_numbering_profile_for_date(doc_type, date.today(), performed_by=self.admin)
            ensure_document_numbering_profile_for_date(doc_type, date(2026, 4, 16), performed_by=self.admin)

        seed_bridge_ready_environment(performed_by=self.admin)

        self.customer = create_customer_profile(name="Bivash Pal Test", phone="8145620419")
        self.bed_product = create_product(
            name="Hybrid Square Bed",
            product_code="BED-HYB-001",
            base_price=Decimal("15000.00"),
        )
        self.bed_item = InventoryItem.objects.create(
            product=self.bed_product,
            sku="BED-HYB-SKU-001",
            opening_stock_qty=Decimal("5.000"),
            reorder_level_qty=Decimal("1.000"),
            standard_unit_cost=Decimal("10000.00"),
        )
        self.ply_product = create_product(
            name="Commercial ply",
            product_code="PLY-COMM-001",
            base_price=Decimal("850.00"),
        )
        self.ply_item = InventoryItem.objects.create(
            product=self.ply_product,
            sku="PLY-COMM-SKU-001",
            opening_stock_qty=Decimal("10.000"),
            reorder_level_qty=Decimal("2.000"),
            standard_unit_cost=Decimal("600.00"),
        )

        cash_coa = ChartOfAccount.objects.create(
            code="UTR-TEST-CASH-001",
            name="UTR Test Cash",
            account_type=ChartOfAccountType.ASSET,
        )
        upi_coa = ChartOfAccount.objects.create(
            code="UTR-TEST-UPI-001",
            name="UTR Test UPI",
            account_type=ChartOfAccountType.ASSET,
        )
        bank_coa = ChartOfAccount.objects.create(
            code="UTR-TEST-BANK-001",
            name="UTR Test Bank",
            account_type=ChartOfAccountType.ASSET,
        )

        self.cash_account = FinanceAccount.objects.create(
            name="Showroom Cash Counter",
            kind=FinanceAccountKind.CASH,
            chart_account=cash_coa,
            opening_balance=Decimal("100000.00"),
        )
        self.upi_account = FinanceAccount.objects.create(
            name="Showroom Business UPI",
            kind=FinanceAccountKind.UPI,
            chart_account=upi_coa,
            opening_balance=Decimal("100000.00"),
        )
        self.bank_account = FinanceAccount.objects.create(
            name="Showroom HDFC Current",
            kind=FinanceAccountKind.BANK,
            chart_account=bank_coa,
            opening_balance=Decimal("100000.00"),
        )
        ensure_test_collection_purpose_mapping(finance_account=self.cash_account)
        ensure_test_collection_purpose_mapping(finance_account=self.upi_account)
        ensure_test_collection_purpose_mapping(finance_account=self.bank_account)

    def _base_direct_sale_payload(self, *, received="0.00", balance="15000.00", account=None, extra=None):
        payload = {
            "sale_date": str(date.today()),
            "customer": self.customer.id,
            "tax_mode": "NON_GST",
            "finance_account": (account or self.cash_account).id,
            "delivery_required": True,
            "customer_name_snapshot": self.customer.name,
            "customer_phone_snapshot": self.customer.phone,
            "subtotal": "15000.00",
            "discount_total": "0.00",
            "taxable_total": "15000.00",
            "tax_total": "0.00",
            "grand_total": "15000.00",
            "received_total": received,
            "balance_total": balance,
            "lines": [
                {
                    "product": self.bed_product.id,
                    "inventory_item": self.bed_item.id,
                    "description": "Hybrid Square Bed (Metal, King)",
                    "quantity": "1.000",
                    "unit_price": "15000.00",
                    "discount_amount": "0.00",
                    "taxable_value": "15000.00",
                    "gst_rate": None,
                    "cgst_amount": "0.00",
                    "sgst_amount": "0.00",
                    "igst_amount": "0.00",
                    "line_total": "15000.00",
                }
            ],
        }
        if extra:
            payload.update(extra)
        return payload

    def test_direct_sale_create_and_collect_require_utr_on_online_channels_only(self):
        # 1. Online immediate payment on Direct Sale create WITHOUT UTR -> rejected 400
        bad_res = self.client.post(
            "/api/v1/billing/direct-sales/",
            self._base_direct_sale_payload(
                received="5000.00",
                balance="10000.00",
                account=self.upi_account,
                extra={"payment_method": "UPI"},
            ),
            format="json",
        )
        self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST, bad_res.data)
        self.assertIn("payment_reference", bad_res.data)

        # 2. Online immediate payment WITH UTR -> 201 + propagates to finalized invoice & receipt
        good_res = self.client.post(
            "/api/v1/billing/direct-sales/",
            self._base_direct_sale_payload(
                received="5000.00",
                balance="10000.00",
                account=self.upi_account,
                extra={"payment_method": "UPI", "payment_reference": "UTR-INIT-5000"},
            ),
            format="json",
        )
        self.assertEqual(good_res.status_code, status.HTTP_201_CREATED, good_res.data)
        sale_id = good_res.data["id"]

        finalize_res = self.client.post(f"/api/v1/billing/direct-sales/{sale_id}/finalize-invoice/", {}, format="json")
        self.assertEqual(finalize_res.status_code, status.HTTP_200_OK, finalize_res.data)
        invoice_id = finalize_res.data["direct_sale"]["billing_invoice_id"]

        # Verify Invoice & DirectSale serializer expose the UTR instead of generic sale ref
        inv_res = self.client.get(f"/api/v1/billing/invoices/{invoice_id}/")
        self.assertEqual(inv_res.status_code, status.HTTP_200_OK)
        self.assertEqual(inv_res.data["payment_reference"], "UTR-INIT-5000")
        self.assertEqual(inv_res.data["payment_method_display"], "UPI")

        # 3. Subsequent Direct Sale collect via UPI/Bank WITHOUT reference_no -> rejected 400
        bad_collect = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/collect/",
            {
                "amount": "2000.00",
                "payment_method": "UPI",
                "finance_account_id": self.upi_account.id,
            },
            format="json",
        )
        self.assertEqual(bad_collect.status_code, status.HTTP_400_BAD_REQUEST, bad_collect.data)

        # 4. Subsequent Direct Sale collect via CASH WITHOUT reference_no -> allowed 201
        cash_collect = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/collect/",
            {
                "amount": "2000.00",
                "payment_method": "CASH",
                "finance_account_id": self.cash_account.id,
            },
            format="json",
        )
        self.assertEqual(cash_collect.status_code, status.HTTP_201_CREATED, cash_collect.data)

        # 5. Subsequent Direct Sale collect via TRANSFER WITH UTR -> allowed 201
        bank_collect = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/collect/",
            {
                "amount": "8000.00",
                "payment_method": "TRANSFER",
                "finance_account_id": self.bank_account.id,
                "reference_no": "UTR-IMPS-8000",
            },
            format="json",
        )
        self.assertEqual(bank_collect.status_code, status.HTTP_201_CREATED, bank_collect.data)
        latest_receipt = ReceiptDocument.objects.filter(direct_sale_id=sale_id).order_by("-id").first()
        self.assertIn("[collection-ref:UTR-IMPS-8000]", latest_receipt.notes)

        # 6. Multi-receipt payment reference aggregation exposes BOTH UTRs on invoice & sale
        inv_after = self.client.get(f"/api/v1/billing/invoices/{invoice_id}/")
        self.assertEqual(inv_after.status_code, status.HTTP_200_OK)
        self.assertIn("UTR-INIT-5000", inv_after.data["payment_reference"])
        self.assertIn("UTR-IMPS-8000", inv_after.data["payment_reference"])

        # 7. Spoofing method="CASH" while selecting an online UPI/Bank account STILL requires UTR
        spoof_res = self.client.post(
            "/api/v1/billing/direct-sales/",
            self._base_direct_sale_payload(
                received="1000.00",
                balance="14000.00",
                account=self.upi_account,
                extra={"payment_method": "CASH"},
            ),
            format="json",
        )
        self.assertEqual(spoof_res.status_code, status.HTTP_400_BAD_REQUEST, spoof_res.data)
        self.assertIn("payment_reference", spoof_res.data)

    def test_global_serializers_and_vendor_salary_enforce_online_utr(self):
        # Unified receivable single & split
        s_bad_single = UnifiedReceivableCollectSerializer(
            data={
                "source_type": "DIRECT_SALE",
                "source_id": 1,
                "amount": "100.00",
                "payment_method": "UPI",
                "finance_account_id": self.upi_account.id,
            }
        )
        self.assertFalse(s_bad_single.is_valid())
        self.assertIn("reference_no", s_bad_single.errors)

        s_bad_split = UnifiedReceivableCollectSerializer(
            data={
                "source_type": "DIRECT_SALE",
                "source_id": 1,
                "amount": "100.00",
                "payment_method": "CASH",
                "finance_account_id": self.cash_account.id,
                "splits": [
                    {"amount": "40.00", "payment_method": "CASH", "finance_account_id": self.cash_account.id},
                    {"amount": "60.00", "payment_method": "UPI", "finance_account_id": self.upi_account.id},
                ],
            }
        )
        self.assertFalse(s_bad_split.is_valid())
        self.assertIn("splits", s_bad_split.errors)

        # Cashier collection & advance serializers
        c_bad = CashierPaymentCollectionSerializer(
            data={
                "emi_id": 1,
                "amount": "500.00",
                "payment_method": "UPI",
                "finance_account_id": self.upi_account.id,
            }
        )
        self.assertFalse(c_bad.is_valid())
        self.assertIn("reference_no", c_bad.errors)

        adv_bad = CashierAdvanceCollectionSerializer(
            data={
                "customer_id": self.customer.id,
                "amount": "500.00",
                "method": "BANK",
                "finance_account_id": self.bank_account.id,
            }
        )
        self.assertFalse(adv_bad.is_valid())
        self.assertIn("reference_no", adv_bad.errors)

        # VendorPaymentSerializer & vendor desk service
        vendor = Vendor.objects.create(name="UTR Vendor", phone="9988776655")
        vp_bad = VendorPaymentSerializer(
            data={
                "vendor": vendor.id,
                "payment_date": str(date.today()),
                "amount": "1200.00",
                "finance_account": self.bank_account.id,
                "reference_no": "",
            }
        )
        self.assertFalse(vp_bad.is_valid())
        self.assertIn("reference_no", vp_bad.errors)

        vp_good = VendorPaymentSerializer(
            data={
                "vendor": vendor.id,
                "payment_date": str(date.today()),
                "amount": "1200.00",
                "finance_account": self.bank_account.id,
                "reference_no": "UTR-VEND-1200",
            }
        )
        self.assertTrue(vp_good.is_valid(), vp_good.errors)

        with self.assertRaises(DjangoValidationError):
            pay_vendor_advance(
                vendor_id=vendor.id,
                amount=Decimal("1000.00"),
                finance_account_id=self.upi_account.id,
                payment_date=date.today(),
                reference_no="",
                posted_by=self.admin,
            )

        with self.assertRaises(DjangoValidationError):
            pay_vendor_bills(
                vendor_id=vendor.id,
                allocations=[],
                finance_account_id=self.bank_account.id,
                payment_date=date.today(),
                reference_no="",
                posted_by=self.admin,
            )

        # SalaryPaymentSerializer
        emp = EmployeeProfile.objects.create(
            employee_code="EMP-UTR-01",
            name="Staff UTR",
            joining_date=timezone.localdate(),
            base_salary=Decimal("5000.00"),
        )
        sheet = emp.salary_sheets.create(
            year=timezone.localdate().year,
            month=timezone.localdate().month,
            gross_amount=Decimal("5000.00"),
            deductions_amount=Decimal("0.00"),
            net_amount=Decimal("5000.00"),
        )
        approve_salary_sheet(salary_sheet_id=sheet.id, approved_by=self.admin)
        post_salary_sheet(salary_sheet_id=sheet.id, posted_by=self.admin)

        sal_bad = SalaryPaymentSerializer(
            data={
                "salary_sheet": sheet.id,
                "payment_date": str(date.today()),
                "amount": "5000.00",
                "finance_account": self.bank_account.id,
                "reference_no": "",
            }
        )
        self.assertFalse(sal_bad.is_valid())
        self.assertIn("reference_no", sal_bad.errors)

        sal_cash_ok = SalaryPaymentSerializer(
            data={
                "salary_sheet": sheet.id,
                "payment_date": str(date.today()),
                "amount": "5000.00",
                "finance_account": self.cash_account.id,
                "reference_no": "",
            }
        )
        self.assertTrue(sal_cash_ok.is_valid(), sal_cash_ok.errors)

    def test_permissioned_post_delivery_addon_for_commercial_ply_free_and_chargeable(self):
        # Create paid cash Direct Sale, finalize, and deliver
        create_res = self.client.post(
            "/api/v1/billing/direct-sales/",
            self._base_direct_sale_payload(
                received="15000.00",
                balance="0.00",
                account=self.cash_account,
                extra={"payment_method": "CASH"},
            ),
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED, create_res.data)
        sale_id = create_res.data["id"]

        fin_res = self.client.post(f"/api/v1/billing/direct-sales/{sale_id}/finalize-invoice/", {}, format="json")
        self.assertEqual(fin_res.status_code, status.HTTP_200_OK, fin_res.data)
        invoice_id = fin_res.data["direct_sale"]["billing_invoice_id"]

        # Simulate completed physical delivery on sale & delivery request
        DirectSale.objects.filter(id=sale_id).update(
            status=DirectSaleStatus.DELIVERED,
            delivered_at=timezone.now(),
        )

        # 1. Cashier without admin/capability permission gets 403 Forbidden
        self.client.force_authenticate(user=self.cashier)
        forbidden_res = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/add-post-delivery-item/",
            {"product_id": self.ply_product.id, "quantity": "1.000", "unit_price": "0.00"},
            format="json",
        )
        self.assertEqual(forbidden_res.status_code, status.HTTP_403_FORBIDDEN)

        # 2. Admin adds forgotten ₹0.00 Commercial ply (included free)
        self.client.force_authenticate(user=self.admin)
        free_res = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/add-post-delivery-item/",
            {
                "product_id": self.ply_product.id,
                "quantity": "2.000",
                "unit_price": "0.00",
                "deduct_stock": True,
                "reason": "Missed Commercial ply included with bed",
            },
            format="json",
        )
        self.assertEqual(free_res.status_code, status.HTTP_201_CREATED, free_res.data)
        self.assertIsNone(free_res.data["debit_note"])
        self.assertEqual(free_res.data["stock_created_count"], 1)
        self.assertEqual(Decimal(free_res.data["direct_sale"]["grand_total"]), Decimal("15000.00"))
        self.assertEqual(len(free_res.data["direct_sale"]["lines"]), 2)

        # Verify Commercial ply stock deducted by 2 (10 -> 8) and bed untouched
        self.ply_item.refresh_from_db()
        ply_outs = StockLedger.objects.filter(
            inventory_item=self.ply_item,
            quantity_out__gt=Decimal("0.000"),
        )
        self.assertEqual(ply_outs.count(), 1)
        self.assertEqual(ply_outs.first().quantity_out, Decimal("2.000"))

        # 3. Admin adds chargeable Commercial ply (2 x ₹850 = ₹1,700) via invoice endpoint
        charge_res = self.client.post(
            f"/api/v1/billing/invoices/{invoice_id}/add-post-delivery-item/",
            {
                "product_id": self.ply_product.id,
                "quantity": "2.000",
                "unit_price": "850.00",
                "deduct_stock": True,
                "reason": "Additional Commercial ply sheet billed after delivery",
            },
            format="json",
        )
        self.assertEqual(charge_res.status_code, status.HTTP_201_CREATED, charge_res.data)
        self.assertIsNotNone(charge_res.data["debit_note"])
        self.assertEqual(charge_res.data["stock_created_count"], 1)
        self.assertEqual(Decimal(charge_res.data["direct_sale"]["grand_total"]), Decimal("16700.00"))
        self.assertEqual(Decimal(charge_res.data["direct_sale"]["balance_total"]), Decimal("1700.00"))
        self.assertEqual(Decimal(charge_res.data["invoice"]["grand_total"]), Decimal("16700.00"))
        self.assertEqual(Decimal(charge_res.data["invoice"]["balance_total"]), Decimal("1700.00"))

        debit_note = BillingDebitNote.objects.get(id=charge_res.data["debit_note"]["id"])
        self.assertIsNotNone(debit_note.posted_journal_entry_id)

        # 4. Newly added ₹1,700 balance can be collected via UPI with mandatory UTR
        collect_after_res = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/collect/",
            {
                "amount": "1700.00",
                "payment_method": "UPI",
                "finance_account_id": self.upi_account.id,
                "reference_no": "UTR-PLY-1700",
            },
            format="json",
        )
        self.assertEqual(collect_after_res.status_code, status.HTTP_201_CREATED, collect_after_res.data)
        self.assertEqual(Decimal(collect_after_res.data["direct_sale"]["balance_total"]), Decimal("0.00"))
        self.assertEqual(collect_after_res.data["direct_sale"]["payment_state"], "PAID")

        # 5. Idempotency check on post-delivery addon: repeating same idempotency_key returns 200 without duplicating
        idem_key = "addon-idem-ply-999"
        first_idem = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/add-post-delivery-item/",
            {
                "product_id": self.ply_product.id,
                "quantity": "1.000",
                "unit_price": "0.00",
                "deduct_stock": False,
                "idempotency_key": idem_key,
            },
            format="json",
        )
        self.assertEqual(first_idem.status_code, status.HTTP_201_CREATED, first_idem.data)
        second_idem = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/add-post-delivery-item/",
            {
                "product_id": self.ply_product.id,
                "quantity": "1.000",
                "unit_price": "0.00",
                "deduct_stock": False,
                "idempotency_key": idem_key,
            },
            format="json",
        )
        self.assertEqual(second_idem.status_code, status.HTTP_200_OK, second_idem.data)
        self.assertTrue(second_idem.data["already_applied"])
        self.assertEqual(len(second_idem.data["direct_sale"]["lines"]), 4)

    def test_settlement_partner_and_finance_transfer_online_utr(self):
        vendor = Vendor.objects.create(name="Settlement Vendor", phone="9911223344")
        vs_bad = VendorSettlementSerializer(
            data={
                "vendor": vendor.id,
                "settlement_date": str(date.today()),
                "amount": "500.00",
                "finance_account": self.bank_account.id,
                "reference_no": "",
            }
        )
        self.assertFalse(vs_bad.is_valid())
        self.assertIn("reference_no", vs_bad.errors)

        vs_cash_ok = VendorSettlementSerializer(
            data={
                "vendor": vendor.id,
                "settlement_date": str(date.today()),
                "amount": "500.00",
                "finance_account": self.cash_account.id,
                "reference_no": "",
            }
        )
        self.assertTrue(vs_cash_ok.is_valid(), vs_cash_ok.errors)

        pcr_bad = PartnerCollectionRequestCreateSerializer(
            data={
                "subscription": 1,
                "amount": "500.00",
                "payment_mode": "UPI",
                "paid_at": str(date.today()),
                "reference_no": "",
            }
        )
        self.assertFalse(pcr_bad.is_valid())
        self.assertIn("reference_no", pcr_bad.errors)

        ft_bad = FinanceTransferCreateSerializer(
            data={
                "movement_date": str(date.today()),
                "from_finance_account_id": self.cash_account.id,
                "to_finance_account_id": self.bank_account.id,
                "amount": "1000.00",
                "confirm": True,
                "idempotency_key": "ft-utr-check-1",
                "reference_no": "",
            }
        )
        self.assertFalse(ft_bad.is_valid())
        self.assertIn("reference_no", ft_bad.errors)

        ft_good = FinanceTransferCreateSerializer(
            data={
                "movement_date": str(date.today()),
                "from_finance_account_id": self.cash_account.id,
                "to_finance_account_id": self.bank_account.id,
                "amount": "1000.00",
                "confirm": True,
                "idempotency_key": "ft-utr-check-2",
                "reference_no": "UTR-TRF-1000",
            }
        )
        self.assertTrue(ft_good.is_valid(), ft_good.errors)
