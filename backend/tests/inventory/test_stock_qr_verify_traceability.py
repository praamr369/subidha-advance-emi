from datetime import date
from decimal import Decimal

from django.test import TestCase
from rest_framework.test import APIClient

from accounting.models import Vendor
from billing.services.billing_service import create_direct_sale, finalize_direct_sale_invoice
from inventory.models import (
    GoodsReceipt,
    GoodsReceiptLine,
    InventoryItem,
    InventoryItemType,
    InventoryLot,
    PurchaseOrder,
    PurchaseOrderLine,
    StockLocation,
)
from inventory.services.lot_tracking_list_service import build_lot_tracking_list
from inventory.services.procurement_service import post_goods_receipt
from tests.helpers import (
    create_admin_user,
    create_customer_profile,
    create_product,
    ensure_test_accounting_posting_prerequisites,
)

_REF_DATE = date(2026, 6, 5)


class StockQrVerifyTraceabilityTests(TestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="qr_verify_admin", phone="9382201001")
        self.customer = create_customer_profile(name="QR Buyer", phone="9876500222")
        ensure_test_accounting_posting_prerequisites(_REF_DATE, performed_by=self.admin)
        self.location = StockLocation.objects.create(code="QR-WH1", name="Main Godown")
        self.vendor_1 = Vendor.objects.create(name="Ply Vendor A", phone="9811111111")
        self.vendor_2 = Vendor.objects.create(name="Hardware Vendor B", phone="9822222222")

        # 1. Finished Good
        self.fg_product = create_product(name="Sofa Set FG", product_code="FG-SOFA-1", base_price=Decimal("18000.00"))
        self.fg_item = InventoryItem.objects.create(
            product=self.fg_product,
            sku="SKU-FG-SOFA",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            default_stock_location=self.location,
            lot_tracking_enabled=True,
        )
        # 2. Raw Material
        self.rm_product = create_product(name="Teak Plywood 18mm", product_code="RM-PLY-18", base_price=Decimal("1500.00"))
        self.rm_item = InventoryItem.objects.create(
            product=self.rm_product,
            sku="SKU-RM-PLY18",
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            default_stock_location=self.location,
            lot_tracking_enabled=True,
        )
        # 3. Accessory
        self.acc_product = create_product(name="Soft Close Hinge", product_code="ACC-HNG-1", base_price=Decimal("120.00"))
        self.acc_item = InventoryItem.objects.create(
            product=self.acc_product,
            sku="SKU-ACC-HINGE",
            stock_item_type=InventoryItemType.ACCESSORY,
            default_stock_location=self.location,
            lot_tracking_enabled=True,
        )

    def _receive(self, item, vendor, po_no, gr_no, qty, cost):
        po = PurchaseOrder.objects.create(po_no=po_no, po_date=_REF_DATE, vendor=vendor, stock_location=self.location)
        pol = PurchaseOrderLine.objects.create(
            purchase_order=po, inventory_item=item, quantity=qty, unit_cost=cost, tax_amount=Decimal("0.00")
        )
        gr = GoodsReceipt.objects.create(receipt_no=gr_no, receipt_date=_REF_DATE, purchase_order=po, stock_location=self.location)
        GoodsReceiptLine.objects.create(
            goods_receipt=gr, purchase_order_line=pol, inventory_item=item, quantity_received=qty, unit_cost=cost
        )
        post_goods_receipt(goods_receipt_id=gr.id, posted_by=self.admin)
        return InventoryLot.objects.get(inventory_item=item, source_model="GoodsReceiptLine", source_id__startswith=f"{gr.id}:")

    def test_all_item_types_auto_get_unique_qr_and_filter_by_type(self):
        fg_lot = self._receive(self.fg_item, self.vendor_1, "PO-FG-1", "GR-FG-1", Decimal("5.000"), Decimal("11000.00"))
        rm_lot = self._receive(self.rm_item, self.vendor_1, "PO-RM-1", "GR-RM-1", Decimal("20.000"), Decimal("1100.00"))
        acc_lot = self._receive(self.acc_item, self.vendor_2, "PO-ACC-1", "GR-ACC-1", Decimal("50.000"), Decimal("80.00"))

        for lot in (fg_lot, rm_lot, acc_lot):
            self.assertTrue(lot.qr_code.startswith("SUBIDHA-LOT:"), f"Missing QR on {lot.lot_code}: {lot.qr_code!r}")
            self.assertTrue(lot.barcode)

        rm_list = build_lot_tracking_list(item_type_filter="RAW_MATERIAL")
        self.assertEqual(rm_list["count"], 1)
        self.assertEqual(rm_list["results"][0]["item_type"], "RAW_MATERIAL")
        self.assertEqual(rm_list["results"][0]["vendor_name"], "Ply Vendor A")
        self.assertEqual(rm_list["results"][0]["qr_code"], rm_lot.qr_code)

        acc_list = build_lot_tracking_list(item_type_filter="ACCESSORY")
        self.assertEqual(acc_list["count"], 1)
        self.assertEqual(acc_list["results"][0]["item_type"], "ACCESSORY")
        self.assertEqual(acc_list["results"][0]["vendor_name"], "Hardware Vendor B")

    def test_verify_qr_api_traces_vendor_movements_and_customer_sales(self):
        fg_lot = self._receive(self.fg_item, self.vendor_1, "PO-QRS-1", "GR-QRS-1", Decimal("4.000"), Decimal("11000.00"))
        rm_lot = self._receive(self.rm_item, self.vendor_2, "PO-QRM-1", "GR-QRM-1", Decimal("10.000"), Decimal("1150.00"))

        # Sell 1 unit from fg_lot to verify sales trace
        sale = create_direct_sale(
            payload={
                "customer": self.customer,
                "sale_date": _REF_DATE,
                "lines": [
                    {
                        "product": self.fg_product,
                        "inventory_item": self.fg_item,
                        "inventory_lot": fg_lot,
                        "description": "Sofa Set FG",
                        "quantity": Decimal("1.000"),
                        "unit_price": Decimal("18000.00"),
                    }
                ],
            },
            created_by=self.admin,
        )
        finalize_direct_sale_invoice(direct_sale_id=sale.id, finalized_by=self.admin)

        # Auth check
        anon = APIClient()
        self.assertEqual(anon.get(f"/api/v1/inventory/lots/verify-qr/?code={fg_lot.qr_code}").status_code, 401)

        client = APIClient()
        client.force_authenticate(user=self.admin)

        # 1. Verify Finished Good Lot QR
        resp = client.get(f"/api/v1/inventory/lots/verify-qr/?code={fg_lot.qr_code}")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["matched_by"], "LOT_QR")
        self.assertEqual(resp.data["lot"]["vendor_name"], "Ply Vendor A")
        self.assertEqual(resp.data["lot"]["item_type"], "FINISHED_GOOD")
        self.assertEqual(Decimal(str(resp.data["lot"]["quantity_on_hand"])), Decimal("3.000"))
        self.assertTrue(len(resp.data["movements"]) >= 2)
        self.assertEqual(len(resp.data["sales_trace"]), 1)
        self.assertEqual(resp.data["sales_trace"][0]["customer_name"], "QR Buyer")

        # 2. Verify Raw Material Lot by plain lot_code
        rm_resp = client.get(f"/api/v1/inventory/lots/verify-qr/?code={rm_lot.lot_code}")
        self.assertEqual(rm_resp.status_code, 200)
        self.assertEqual(rm_resp.data["matched_by"], "LOT_CODE")
        self.assertEqual(rm_resp.data["lot"]["item_type"], "RAW_MATERIAL")
        self.assertEqual(rm_resp.data["lot"]["vendor_name"], "Hardware Vendor B")

        # 3. Verify SKU fallback returns all lots for SKU
        sku_resp = client.get("/api/v1/inventory/lots/verify-qr/?code=SKU-RM-PLY18")
        self.assertEqual(sku_resp.status_code, 200)
        self.assertEqual(sku_resp.data["matched_by"], "ITEM_SKU")
        self.assertEqual(len(sku_resp.data["lots"]), 1)

        # 4. Unknown QR returns 404
        miss = client.get("/api/v1/inventory/lots/verify-qr/?code=DOES-NOT-EXIST-999")
        self.assertEqual(miss.status_code, 404)
