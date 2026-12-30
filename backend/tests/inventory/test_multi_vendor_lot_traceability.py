from datetime import date
from decimal import Decimal

from django.test import TestCase
from rest_framework.test import APIClient

from accounting.models import (
    Vendor,
)
from billing.models import BillingInvoiceLine, DirectSaleLine
from billing.services.billing_service import create_direct_sale, finalize_direct_sale_invoice
from inventory.models import (
    GoodsReceipt,
    GoodsReceiptLine,
    InventoryItem,
    InventoryItemType,
    InventoryLot,
    InventoryLotStatus,
    PurchaseBill,
    PurchaseBillLine,
    PurchaseBillLineType,
    PurchaseBillStatus,
    PurchaseOrder,
    PurchaseOrderLine,
    StockLedger,
    StockLocation,
    StockMovementType,
)
from inventory.services.lot_tracking_list_service import build_lot_tracking_list
from inventory.services.procurement_service import post_goods_receipt
from inventory.services.stock_service import post_purchase_bill
from tests.helpers import (
    create_admin_user,
    create_customer_profile,
    create_product,
    ensure_test_accounting_posting_prerequisites,
)

_REF_DATE = date(2026, 6, 1)


class MultiVendorLotTraceabilityTests(TestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="lot_trace_admin", phone="9382101001")
        ensure_test_accounting_posting_prerequisites(_REF_DATE, performed_by=self.admin)
        self.customer = create_customer_profile(name="Lot Customer", phone="9876500111")
        self.location = StockLocation.objects.create(code="LOT-WH1", name="Main Warehouse")
        self.vendor_1 = Vendor.objects.create(name="Vendor One", phone="9800000001")
        self.vendor_2 = Vendor.objects.create(name="Vendor Two", phone="9800000002")

        self.product_x = create_product(
            name="Queen Bed X",
            product_code="BED-X-001",
            base_price=Decimal("12000.00"),
        )
        self.item_x = InventoryItem.objects.create(
            product=self.product_x,
            sku="SKU-BED-X",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            opening_stock_qty=Decimal("0.000"),
            standard_unit_cost=Decimal("8000.00"),
            default_stock_location=self.location,
            lot_tracking_enabled=True,
        )

        self.product_y = create_product(
            name="Chair Y",
            product_code="CHR-Y-001",
            base_price=Decimal("2500.00"),
        )
        self.item_y = InventoryItem.objects.create(
            product=self.product_y,
            sku="SKU-CHR-Y",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            opening_stock_qty=Decimal("0.000"),
            standard_unit_cost=Decimal("1500.00"),
            default_stock_location=self.location,
            lot_tracking_enabled=True,
        )

    def _receive_from_vendor(self, *, vendor, po_no, gr_no, qty, unit_cost, item=None):
        inv_item = item or self.item_x
        po = PurchaseOrder.objects.create(
            po_no=po_no,
            po_date=_REF_DATE,
            vendor=vendor,
            stock_location=self.location,
        )
        pol = PurchaseOrderLine.objects.create(
            purchase_order=po,
            inventory_item=inv_item,
            quantity=qty,
            unit_cost=unit_cost,
            tax_amount=Decimal("0.00"),
        )
        gr = GoodsReceipt.objects.create(
            receipt_no=gr_no,
            receipt_date=_REF_DATE,
            purchase_order=po,
            stock_location=self.location,
        )
        GoodsReceiptLine.objects.create(
            goods_receipt=gr,
            purchase_order_line=pol,
            inventory_item=inv_item,
            quantity_received=qty,
            unit_cost=unit_cost,
        )
        post_goods_receipt(goods_receipt_id=gr.id, posted_by=self.admin)
        return gr

    def test_same_sku_creates_distinct_vendor_lots_on_grn(self):
        self._receive_from_vendor(
            vendor=self.vendor_1,
            po_no="PO-V1-001",
            gr_no="GR-V1-001",
            qty=Decimal("6.000"),
            unit_cost=Decimal("8000.00"),
        )
        self._receive_from_vendor(
            vendor=self.vendor_2,
            po_no="PO-V2-001",
            gr_no="GR-V2-001",
            qty=Decimal("4.000"),
            unit_cost=Decimal("8500.00"),
        )

        lots = list(
            InventoryLot.objects.filter(inventory_item=self.item_x)
            .select_related("vendor")
            .order_by("id")
        )
        self.assertEqual(len(lots), 2)

        lot_v1, lot_v2 = lots[0], lots[1]
        self.assertEqual(lot_v1.vendor_id, self.vendor_1.id)
        self.assertEqual(lot_v1.source_type, "VENDOR_PURCHASE")
        self.assertEqual(lot_v1.quantity_received, Decimal("6.000"))
        self.assertEqual(lot_v1.quantity_on_hand, Decimal("6.000"))
        self.assertEqual(lot_v1.unit_cost, Decimal("8000.00"))
        self.assertTrue(lot_v1.lot_code)

        self.assertEqual(lot_v2.vendor_id, self.vendor_2.id)
        self.assertEqual(lot_v2.source_type, "VENDOR_PURCHASE")
        self.assertEqual(lot_v2.quantity_received, Decimal("4.000"))
        self.assertEqual(lot_v2.quantity_on_hand, Decimal("4.000"))
        self.assertEqual(lot_v2.unit_cost, Decimal("8500.00"))
        self.assertNotEqual(lot_v1.lot_code, lot_v2.lot_code)

        # Total SKU stock is 10
        self.assertEqual(self.item_x.current_stock_quantity(), Decimal("10.000"))

        # List service exposes vendor filter & metadata
        res = build_lot_tracking_list(vendor_id=self.vendor_1.id)
        self.assertEqual(res["count"], 1)
        self.assertEqual(res["results"][0]["vendor_name"], "Vendor One")
        self.assertEqual(res["results"][0]["source_type"], "VENDOR_PURCHASE")
        self.assertEqual(res["results"][0]["unit_cost"], "8000.00")
        self.assertEqual(res["results"][0]["quantity_received"], "6.000")

    def test_purchase_bill_post_creates_vendor_lot(self):
        bill = PurchaseBill.objects.create(
            bill_no="PB-LOT-001",
            bill_date=_REF_DATE,
            vendor=self.vendor_1,
            stock_location=self.location,
            status=PurchaseBillStatus.APPROVED,
            subtotal=Decimal("24000.00"),
            tax_total=Decimal("0.00"),
            grand_total=Decimal("24000.00"),
        )
        PurchaseBillLine.objects.create(
            purchase_bill=bill,
            line_type=PurchaseBillLineType.GOODS,
            inventory_item=self.item_x,
            description="Queen Bed X",
            quantity=Decimal("3.000"),
            unit_cost=Decimal("8000.00"),
            taxable_value=Decimal("24000.00"),
            tax_amount=Decimal("0.00"),
            line_total=Decimal("24000.00"),
        )
        post_purchase_bill(purchase_bill_id=bill.id, posted_by=self.admin)

        lot = InventoryLot.objects.get(inventory_item=self.item_x)
        self.assertEqual(lot.vendor_id, self.vendor_1.id)
        self.assertEqual(lot.source_type, "VENDOR_PURCHASE")
        self.assertEqual(lot.quantity_received, Decimal("3.000"))
        self.assertEqual(lot.quantity_on_hand, Decimal("3.000"))
        self.assertEqual(lot.unit_cost, Decimal("8000.00"))

    def test_sell_specific_vendor_lot_deducts_only_that_lot_and_traces_ledger(self):
        self._receive_from_vendor(
            vendor=self.vendor_1,
            po_no="PO-S-V1",
            gr_no="GR-S-V1",
            qty=Decimal("6.000"),
            unit_cost=Decimal("8000.00"),
        )
        self._receive_from_vendor(
            vendor=self.vendor_2,
            po_no="PO-S-V2",
            gr_no="GR-S-V2",
            qty=Decimal("4.000"),
            unit_cost=Decimal("8500.00"),
        )
        lot_v1 = InventoryLot.objects.get(inventory_item=self.item_x, vendor=self.vendor_1)
        lot_v2 = InventoryLot.objects.get(inventory_item=self.item_x, vendor=self.vendor_2)

        sale = create_direct_sale(
            payload={
                "customer": self.customer,
                "sale_date": _REF_DATE,
                "lines": [
                    {
                        "product": self.product_x,
                        "inventory_item": self.item_x,
                        "inventory_lot": lot_v1,
                        "description": "Queen Bed X (from Vendor 1)",
                        "quantity": Decimal("2.000"),
                        "unit_price": Decimal("12000.00"),
                    }
                ],
            },
            created_by=self.admin,
        )
        finalize_direct_sale_invoice(direct_sale_id=sale.id, finalized_by=self.admin)
        invoice = sale.billing_invoices.order_by("-id").first()

        lot_v1.refresh_from_db()
        lot_v2.refresh_from_db()
        self.assertEqual(lot_v1.quantity_on_hand, Decimal("4.000"))
        self.assertEqual(lot_v1.status, InventoryLotStatus.ACTIVE)
        self.assertEqual(lot_v2.quantity_on_hand, Decimal("4.000"))

        sale_line = DirectSaleLine.objects.get(direct_sale=sale)
        self.assertEqual(sale_line.inventory_lot_id, lot_v1.id)
        self.assertEqual(sale_line.lot_code_snapshot, lot_v1.lot_code)
        self.assertEqual(sale_line.lot_source_vendor_name, "Vendor One")

        inv_line = BillingInvoiceLine.objects.get(invoice=invoice)
        self.assertEqual(inv_line.inventory_lot_id, lot_v1.id)
        self.assertEqual(inv_line.lot_code_snapshot, lot_v1.lot_code)

        ledger = StockLedger.objects.get(
            movement_type=StockMovementType.SALE_OUT,
            reference_model="BillingInvoiceLine",
            reference_id=f"{invoice.id}:{inv_line.id}",
        )
        self.assertEqual(ledger.inventory_lot_id, lot_v1.id)

        # Selling all remaining 4 from Vendor 2 closes Vendor 2's lot cleanly
        sale_2 = create_direct_sale(
            payload={
                "customer": self.customer,
                "sale_date": _REF_DATE,
                "lines": [
                    {
                        "product": self.product_x,
                        "inventory_item": self.item_x,
                        "inventory_lot": lot_v2,
                        "description": "Queen Bed X (from Vendor 2)",
                        "quantity": Decimal("4.000"),
                        "unit_price": Decimal("12000.00"),
                    }
                ],
            },
            created_by=self.admin,
        )
        finalize_direct_sale_invoice(direct_sale_id=sale_2.id, finalized_by=self.admin)
        lot_v2.refresh_from_db()
        self.assertEqual(lot_v2.quantity_on_hand, Decimal("0.000"))
        self.assertEqual(lot_v2.status, InventoryLotStatus.CLOSED)

    def test_overselling_vendor_lot_is_blocked(self):
        self._receive_from_vendor(
            vendor=self.vendor_2,
            po_no="PO-OS-V2",
            gr_no="GR-OS-V2",
            qty=Decimal("4.000"),
            unit_cost=Decimal("8500.00"),
        )
        lot_v2 = InventoryLot.objects.get(inventory_item=self.item_x, vendor=self.vendor_2)

        sale = create_direct_sale(
            payload={
                "customer": self.customer,
                "sale_date": _REF_DATE,
                "lines": [
                    {
                        "product": self.product_x,
                        "inventory_item": self.item_x,
                        "inventory_lot": lot_v2,
                        "description": "Queen Bed X oversell test",
                        "quantity": Decimal("5.000"),
                        "unit_price": Decimal("12000.00"),
                    }
                ],
            },
            created_by=self.admin,
        )
        with self.assertRaises(ValueError):
            finalize_direct_sale_invoice(direct_sale_id=sale.id, finalized_by=self.admin)

    def test_cross_sku_lot_rejected_and_api_available_only(self):
        self._receive_from_vendor(
            vendor=self.vendor_1,
            po_no="PO-X-1",
            gr_no="GR-X-1",
            qty=Decimal("6.000"),
            unit_cost=Decimal("8000.00"),
            item=self.item_x,
        )
        self._receive_from_vendor(
            vendor=self.vendor_2,
            po_no="PO-Y-1",
            gr_no="GR-Y-1",
            qty=Decimal("2.000"),
            unit_cost=Decimal("1500.00"),
            item=self.item_y,
        )
        lot_y = InventoryLot.objects.get(inventory_item=self.item_y)
        with self.assertRaises(Exception):
            create_direct_sale(
                payload={
                    "customer": self.customer,
                    "sale_date": _REF_DATE,
                    "lines": [
                        {
                            "product": self.product_x,
                            "inventory_item": self.item_x,
                            "inventory_lot": lot_y,
                            "description": "Wrong lot",
                            "quantity": Decimal("1.000"),
                            "unit_price": Decimal("12000.00"),
                        }
                    ],
                },
                created_by=self.admin,
            )

        # API anonymous blocked + admin gets available lots with vendor details
        anon_client = APIClient()
        self.assertEqual(anon_client.get("/api/v1/inventory/lots/").status_code, 401)

        client = APIClient()
        client.force_authenticate(user=self.admin)
        resp = client.get(f"/api/v1/inventory/lots/?inventory_item={self.item_x.id}&available_only=true")
        self.assertEqual(resp.status_code, 200)
        rows = resp.data["results"] if isinstance(resp.data, dict) else resp.data
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["vendor_name"], "Vendor One")
        self.assertEqual(rows[0]["source_type"], "VENDOR_PURCHASE")
        self.assertEqual(Decimal(str(rows[0]["quantity_on_hand"])), Decimal("6.000"))

    def test_sell_without_lot_remains_backward_compatible(self):
        self._receive_from_vendor(
            vendor=self.vendor_1,
            po_no="PO-BC-1",
            gr_no="GR-BC-1",
            qty=Decimal("3.000"),
            unit_cost=Decimal("8000.00"),
        )
        sale = create_direct_sale(
            payload={
                "customer": self.customer,
                "sale_date": _REF_DATE,
                "lines": [
                    {
                        "product": self.product_x,
                        "inventory_item": self.item_x,
                        "description": "No lot selected",
                        "quantity": Decimal("1.000"),
                        "unit_price": Decimal("12000.00"),
                    }
                ],
            },
            created_by=self.admin,
        )
        finalize_direct_sale_invoice(direct_sale_id=sale.id, finalized_by=self.admin)
        sale_line = DirectSaleLine.objects.get(direct_sale=sale)
        self.assertIsNone(sale_line.inventory_lot_id)
