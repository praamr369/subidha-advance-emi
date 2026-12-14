from datetime import date
from decimal import Decimal

from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import BusinessTaxProfile, BusinessTaxRegistrationMode, Vendor
from accounting.services.document_sequence_service import DocumentType
from billing.models import B2BBuyerType, B2BTransactionKind, BillingTaxMode, DirectSaleStatus
from billing.services.b2b_vendor_sale_service import cancel_b2b_vendor_sale, create_b2b_vendor_sale
from contracts.services.rent_lease_contract_service import create_lease_contract, create_rent_contract
from contracts.services.subscription_service import create_emi_subscription
from inventory.models import (
    GoodsReceipt,
    GoodsReceiptLine,
    InventoryItem,
    InventoryItemType,
    PurchaseNeed,
    PurchaseNeedStatus,
    PurchaseOrder,
    StockLocation,
    Warehouse,
)
from inventory.services.procurement_service import post_goods_receipt
from manufacturing.services.production_service import (
    activate_manufacturing_bom,
    post_production_materials,
    post_production_output,
    release_production_job,
    upsert_manufacturing_bom_draft,
    upsert_production_job_draft,
)
from products_core.models import Product
from subscriptions.enums import DeliveryStatus, ProductItemType
from tests.helpers import (
    create_admin_user,
    create_batch,
    create_cashier_user,
    create_customer_profile,
    create_delivery,
    create_lucky_id,
    create_partner_user,
    ensure_document_numbering_profile_for_date,
    ensure_test_accounting_posting_prerequisites,
)


class StockRefillSellToDeliveredWorkflowTests(APITestCase):
    def setUp(self):
        super().setUp()
        BusinessTaxProfile.objects.update(is_active=False)
        BusinessTaxProfile.objects.create(
            mode=BusinessTaxRegistrationMode.GST_UNREGISTERED,
            legal_name="Subidha Furniture",
            state_code="19",
            state_name="West Bengal",
            is_active=True,
        )
        self.admin = create_admin_user(username="refill_wf_admin", phone="9388000101")
        self.cashier = create_cashier_user(username="refill_wf_cashier", phone="9388000102")
        self.partner = create_partner_user(username="refill_wf_partner", phone="9388000103")
        ensure_test_accounting_posting_prerequisites(performed_by=self.admin)
        today = date.today()
        ensure_document_numbering_profile_for_date(DocumentType.DIRECT_SALE, today, performed_by=self.admin)
        ensure_document_numbering_profile_for_date(DocumentType.TAX_INVOICE, today, performed_by=self.admin)
        ensure_document_numbering_profile_for_date(DocumentType.B2B_VENDOR_SALE, today, performed_by=self.admin)

        self.location = StockLocation.objects.create(
            code="REFILL-MAIN",
            name="Main Store",
            location_type="STORE",
            is_default_receiving_location=True,
        )
        self.warehouse = Warehouse.objects.create(
            code="REFILL-WH",
            name="Main Warehouse",
            stock_location=self.location,
        )
        self.customer = create_customer_profile(name="Walk-in Customer", phone="9876543210")
        self.vendor = Vendor.objects.create(name="Royal Timber Suppliers", vendor_code="V-TIMBER-01", phone="9811112222")

        # 1. Finished Good — Low stock (available=2, reorder_level=3)
        self.fg_low = Product.objects.create(
            name="Teak Queen Bed",
            product_code="FG-BED-LOW",
            base_price=Decimal("22000.00"),
            item_type=ProductItemType.FINISHED_GOOD,
            is_active=True,
            is_emi_enabled=True,
            is_rent_enabled=True,
            is_lease_enabled=True,
            is_direct_sale_enabled=True,
        )
        self.fg_low_inv = InventoryItem.objects.create(
            product=self.fg_low,
            sku="FG-BED-LOW",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            default_stock_location=self.location,
            opening_stock_qty=Decimal("2.000"),
            reorder_level_qty=Decimal("3.000"),
            standard_unit_cost=Decimal("15000.00"),
            purchase_unit_cost=Decimal("14000.00"),
        )

        # 2. Finished Good — Out of stock (available=0, reorder_level=2)
        self.fg_out = Product.objects.create(
            name="Walnut Dining Set",
            product_code="FG-DIN-OUT",
            base_price=Decimal("18000.00"),
            item_type=ProductItemType.FINISHED_GOOD,
            is_active=True,
            is_emi_enabled=True,
            is_rent_enabled=True,
            is_lease_enabled=True,
            is_direct_sale_enabled=True,
        )
        self.fg_out_inv = InventoryItem.objects.create(
            product=self.fg_out,
            sku="FG-DIN-OUT",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            default_stock_location=self.location,
            opening_stock_qty=Decimal("0.000"),
            reorder_level_qty=Decimal("2.000"),
            standard_unit_cost=Decimal("12000.00"),
            purchase_unit_cost=Decimal("11500.00"),
        )

        # 3. Accessory — Out of stock (available=0, reorder_level=4)
        self.acc_out = Product.objects.create(
            name="Orthopedic Pillow Pack",
            product_code="ACC-PIL-OUT",
            base_price=Decimal("1200.00"),
            item_type=ProductItemType.ACCESSORY,
            is_active=True,
            is_emi_enabled=False,
            is_direct_sale_enabled=True,
        )
        self.acc_out_inv = InventoryItem.objects.create(
            product=self.acc_out,
            sku="ACC-PIL-OUT",
            stock_item_type=InventoryItemType.ACCESSORY,
            default_stock_location=self.location,
            opening_stock_qty=Decimal("0.000"),
            reorder_level_qty=Decimal("4.000"),
            standard_unit_cost=Decimal("700.00"),
            purchase_unit_cost=Decimal("650.00"),
        )

        # 4. Raw Material — Healthy then consumed in production / low stock for B2B
        self.raw_low = Product.objects.create(
            name="Teak Wood Sheet",
            product_code="RAW-WOOD-LOW",
            base_price=Decimal("800.00"),
            item_type=ProductItemType.RAW_MATERIAL,
            is_active=True,
            is_emi_enabled=False,
            is_direct_sale_enabled=True,
        )
        self.raw_low_inv = InventoryItem.objects.create(
            product=self.raw_low,
            sku="RAW-WOOD-LOW",
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            default_stock_location=self.location,
            opening_stock_qty=Decimal("4.000"),
            reorder_level_qty=Decimal("5.000"),
            standard_unit_cost=Decimal("450.00"),
            purchase_unit_cost=Decimal("420.00"),
        )

        # 5. Healthy Finished Good (available=10, reorder_level=2)
        self.fg_healthy = Product.objects.create(
            name="Classic Study Desk",
            product_code="FG-DESK-OK",
            base_price=Decimal("9000.00"),
            item_type=ProductItemType.FINISHED_GOOD,
            is_active=True,
            is_direct_sale_enabled=True,
        )
        InventoryItem.objects.create(
            product=self.fg_healthy,
            sku="FG-DESK-OK",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            default_stock_location=self.location,
            opening_stock_qty=Decimal("10.000"),
            reorder_level_qty=Decimal("2.000"),
            standard_unit_cost=Decimal("5000.00"),
        )

    def test_billing_product_search_reports_stock_health_and_low_stock_filter(self):
        self.client.force_authenticate(user=self.admin)
        resp = self.client.get("/api/v1/admin/billing/products/search/?stock=low_stock&include_inventory=true")
        self.assertEqual(resp.status_code, status.HTTP_200_OK)
        codes = {r["product_code"]: r for r in resp.data["results"]}
        self.assertIn("FG-BED-LOW", codes)
        self.assertIn("RAW-WOOD-LOW", codes)
        self.assertNotIn("FG-DIN-OUT", codes)
        self.assertNotIn("FG-DESK-OK", codes)

        bed = codes["FG-BED-LOW"]["inventory_status"]
        self.assertTrue(bed["is_low_stock"])
        self.assertTrue(bed["needs_refill"])
        self.assertEqual(bed["stock_health"], "LOW_STOCK")
        self.assertEqual(bed["reorder_level_qty"], "3.000")

    def test_selection_refill_request_permissions_and_contract_superseding(self):
        # Non-staff partner is blocked
        self.client.force_authenticate(user=self.partner)
        forbidden = self.client.post(
            "/api/v1/admin/inventory/stock-needs/selection-request/",
            {"product_id": self.fg_out.id, "channel": "CONTRACT"},
            format="json",
        )
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Cashier can flag an out-of-stock item at product selection time
        self.client.force_authenticate(user=self.cashier)
        created_resp = self.client.post(
            "/api/v1/admin/inventory/stock-needs/selection-request/",
            {
                "product_id": self.fg_out.id,
                "channel": "CONTRACT",
                "requested_quantity": "1.000",
                "customer_id": self.customer.id,
            },
            format="json",
        )
        self.assertEqual(created_resp.status_code, status.HTTP_201_CREATED, created_resp.data)
        need_id = created_resp.data["need"]["id"]

        # Creating an EMI subscription on that out-of-stock FG raises a SUBSCRIPTION_DEMAND need
        # and supersedes the temporary selection request cleanly.
        batch = create_batch(batch_code="BATCH-REFILL-01")
        lucky = create_lucky_id(batch=batch, lucky_number=1)
        sub = create_emi_subscription(
            customer=self.customer,
            product=self.fg_out,
            batch=batch,
            lucky_number=lucky.lucky_number,
            tenure_months=batch.duration_months,
            performed_by=self.admin,
        )
        selection_need = PurchaseNeed.objects.get(pk=need_id)
        self.assertEqual(selection_need.status, PurchaseNeedStatus.CLOSED)

        sub_need = PurchaseNeed.objects.filter(
            product=self.fg_out,
            source_module=PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
            source_object_id=str(sub.id),
        ).first()
        self.assertIsNotNone(sub_need)
        self.assertEqual(sub_need.status, PurchaseNeedStatus.OPEN)

        # Rent contract on low-stock FG + out-of-stock accessory creates LOW_STOCK + SUBSCRIPTION_DEMAND needs
        rent_sub = create_rent_contract(
            customer=self.customer,
            items=[
                {"product": self.fg_low, "quantity": 1, "is_accessory": False},
                {"product": self.acc_out, "quantity": 1, "is_accessory": True, "charge_mode": "CHARGEABLE"},
            ],
            tenure_months=6,
            security_deposit_percent=Decimal("25.00"),
            monthly_yield_percent=Decimal("5.00"),
            performed_by=self.admin,
        )
        rent_low_need = PurchaseNeed.objects.filter(
            product=self.fg_low,
            source_module=PurchaseNeed.SourceModule.LOW_STOCK,
            source_object_id=f"low:contract:{rent_sub.id}:p:{self.fg_low.id}",
        ).first()
        self.assertIsNotNone(rent_low_need)
        self.assertEqual(rent_low_need.demand_snapshot.get("plan_type"), "RENT")
        self.assertTrue(
            PurchaseNeed.objects.filter(
                product=self.acc_out,
                source_module=PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
                source_object_id=str(rent_sub.id),
            ).exists()
        )

        # Lease contract on low-stock FG also triggers low-stock refill alert
        lease_sub = create_lease_contract(
            customer=self.customer,
            product=self.fg_low,
            tenure_months=12,
            security_deposit_percent=Decimal("25.00"),
            monthly_yield_percent=Decimal("4.00"),
            performed_by=self.admin,
        )
        lease_low_need = PurchaseNeed.objects.filter(
            product=self.fg_low,
            source_module=PurchaseNeed.SourceModule.LOW_STOCK,
            source_object_id=f"low:contract:{lease_sub.id}:p:{self.fg_low.id}",
        ).first()
        self.assertIsNotNone(lease_low_need)
        self.assertEqual(lease_low_need.demand_snapshot.get("plan_type"), "LEASE")

    def test_quick_refill_clears_shortage_and_unblocks_blocked_delivery(self):
        batch = create_batch(batch_code="BATCH-REFILL-02")
        lucky = create_lucky_id(batch=batch, lucky_number=1)
        sub = create_emi_subscription(
            customer=self.customer,
            product=self.fg_out,
            batch=batch,
            lucky_number=lucky.lucky_number,
            tenure_months=batch.duration_months,
            performed_by=self.admin,
        )
        blocked_delivery = create_delivery(
            subscription=sub,
            status=DeliveryStatus.BLOCKED_STOCK_UNAVAILABLE,
            delivery_reference="DLV-BLK-001",
            created_by=self.admin,
        )
        need = PurchaseNeed.objects.get(
            product=self.fg_out,
            source_module=PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
            source_object_id=str(sub.id),
        )

        self.client.force_authenticate(user=self.admin)
        refill_resp = self.client.post(
            f"/api/v1/admin/inventory/stock-needs/{need.id}/quick-refill/",
            {
                "quantity": "3.000",
                "unit_cost": "11500.00",
                "stock_location_id": self.location.id,
                "notes": "Urgent showroom stock refill",
            },
            format="json",
        )
        self.assertEqual(refill_resp.status_code, status.HTTP_200_OK, refill_resp.data)
        need.refresh_from_db()
        blocked_delivery.refresh_from_db()
        self.assertEqual(need.status, PurchaseNeedStatus.FULFILLED)
        self.assertEqual(need.shortage_quantity, Decimal("0.000"))
        self.assertEqual(blocked_delivery.status, DeliveryStatus.PENDING)
        self.assertEqual(blocked_delivery.stock_blocked_reason, "")

    def test_direct_sale_low_stock_vs_shortage_and_report_accuracy(self):
        # Create a Direct Sale containing a low-stock Raw Material (avail 4 >= req 1, remaining 3 <= reorder 5)
        # AND an out-of-stock Accessory (avail 0 < req 2).
        self.client.force_authenticate(user=self.admin)
        ds_resp = self.client.post(
            "/api/v1/billing/direct-sales/",
            {
                "sale_date": date.today().isoformat(),
                "customer": self.customer.id,
                "tax_mode": BillingTaxMode.NON_GST,
                "tax_calculation_mode": "NON_GST",
                "delivery_required": True,
                "lines": [
                    {
                        "product": self.raw_low.id,
                        "inventory_item": self.raw_low_inv.id,
                        "description": self.raw_low.name,
                        "quantity": "1.000",
                        "unit_price": "800.00",
                        "discount_amount": "0.00",
                    },
                    {
                        "product": self.acc_out.id,
                        "inventory_item": self.acc_out_inv.id,
                        "description": self.acc_out.name,
                        "quantity": "2.000",
                        "unit_price": "1200.00",
                        "discount_amount": "0.00",
                    },
                ],
            },
            format="json",
        )
        self.assertEqual(ds_resp.status_code, status.HTTP_201_CREATED, ds_resp.data)
        sale_id = ds_resp.data["id"]

        # Raw material got a LOW_STOCK alert (non-blocking), Accessory got a DIRECT_SALE shortage need (blocking)
        self.assertTrue(
            PurchaseNeed.objects.filter(
                product=self.raw_low,
                source_module=PurchaseNeed.SourceModule.LOW_STOCK,
                source_object_id=f"low:direct_sale:{sale_id}:p:{self.raw_low.id}",
            ).exists()
        )
        self.assertTrue(
            PurchaseNeed.objects.filter(
                product=self.acc_out,
                source_module=PurchaseNeed.SourceModule.DIRECT_SALE,
                source_object_id=f"ds:{sale_id}:p:{self.acc_out.id}",
            ).exists()
        )

        # Verify live Sell-to-Delivered Report & Stock Posture
        report_resp = self.client.get("/api/v1/admin/inventory/sell-to-delivered-report/")
        self.assertEqual(report_resp.status_code, status.HTTP_200_OK)
        sp = report_resp.data["stock_posture"]
        self.assertEqual(sp["total_products"], 5)
        self.assertEqual(sp["healthy_in_stock_count"], 1)
        self.assertEqual(sp["low_stock_count"], 2)
        self.assertEqual(sp["out_of_stock_count"], 2)
        self.assertEqual(sp["needs_refill_count"], 4)

        by_type = {row["item_type"]: row for row in report_resp.data["by_item_type"]}
        self.assertEqual(by_type["FINISHED_GOOD"]["total_products"], 3)
        self.assertEqual(by_type["FINISHED_GOOD"]["healthy_in_stock_count"], 1)
        self.assertEqual(by_type["FINISHED_GOOD"]["needs_refill_count"], 2)
        self.assertEqual(by_type["ACCESSORY"]["out_of_stock_count"], 1)
        self.assertEqual(by_type["RAW_MATERIAL"]["low_stock_count"], 1)

        pipeline = report_resp.data["pipeline"]
        self.assertGreaterEqual(pipeline["stage_counts"]["SOLD_OR_CONTRACTED"], 1)
        self.assertGreaterEqual(pipeline["stage_counts"]["NEEDS_REFILL"], 1)
        ds_row = next((r for r in pipeline["items"] if r["record_key"] == f"DIRECT_SALE:{sale_id}"), None)
        self.assertIsNotNone(ds_row)
        self.assertEqual(ds_row["workflow_stage"], "NEEDS_REFILL")

        # Verify Admin Dashboard exposes stock_refill_summary
        dash_resp = self.client.get("/api/v1/admin/dashboard/")
        self.assertEqual(dash_resp.status_code, status.HTTP_200_OK)
        self.assertIn("stock_refill_summary", dash_resp.data)
        srs = dash_resp.data["stock_refill_summary"]
        self.assertEqual(srs["stock_posture"]["needs_refill_count"], 4)
        self.assertGreaterEqual(srs["open_requests_by_channel"]["DIRECT_SALE"], 2)

    def test_b2b_sale_convert_to_pr_po_grn_autoclears_and_cancel_closes_need(self):
        # Draft B2B sale with out-of-stock Accessory creates B2B_SALE PurchaseNeed
        b2b_draft = create_b2b_vendor_sale(
            payload={
                "sale_date": date.today().isoformat(),
                "buyer_type": B2BBuyerType.REGISTERED_VENDOR,
                "vendor_id": self.vendor.id,
                "transaction_kind": B2BTransactionKind.WHOLESALE_SALE,
                "tax_mode": BillingTaxMode.NON_GST,
                "tax_calculation_mode": "NON_GST",
                "stock_location_id": self.location.id,
                "lines": [
                    {
                        "product_id": self.acc_out.id,
                        "description": self.acc_out.name,
                        "quantity": "3.000",
                        "unit_price": "950.00",
                    }
                ],
            },
            created_by=self.admin,
            auto_post=False,
        )
        b2b_need = PurchaseNeed.objects.filter(
            product=self.acc_out,
            source_module=PurchaseNeed.SourceModule.B2B_SALE,
            source_object_id=f"b2b:{b2b_draft.id}:p:{self.acc_out.id}",
        ).first()
        self.assertIsNotNone(b2b_need)
        self.assertEqual(b2b_need.status, PurchaseNeedStatus.OPEN)

        # Admin converts the B2B stock need to an approved Purchase Request + Purchase Order
        self.client.force_authenticate(user=self.admin)
        pr_resp = self.client.post(
            f"/api/v1/admin/inventory/stock-needs/{b2b_need.id}/create-purchase-request/",
            {
                "vendor_id": self.vendor.id,
                "stock_location_id": self.location.id,
                "auto_approve": True,
                "auto_convert_to_po": True,
                "notes": "Restock accessory for B2B wholesale order",
            },
            format="json",
        )
        self.assertEqual(pr_resp.status_code, status.HTTP_201_CREATED, pr_resp.data)
        po_id = pr_resp.data["purchase_order_id"]
        self.assertIsNotNone(po_id)

        b2b_need.refresh_from_db()
        self.assertEqual(b2b_need.status, PurchaseNeedStatus.ORDERED)
        self.assertEqual(b2b_need.demand_snapshot["purchase_order_id"], po_id)

        # Post Goods Receipt against the PO -> automatically resolves B2B PurchaseNeed!
        po = PurchaseOrder.objects.get(pk=po_id)
        po_line = po.lines.first()
        gr = GoodsReceipt.objects.create(
            receipt_date=date.today(),
            purchase_order=po,
            stock_location=self.location,
        )
        GoodsReceiptLine.objects.create(
            goods_receipt=gr,
            purchase_order_line=po_line,
            inventory_item=self.acc_out_inv,
            quantity_received=Decimal("3.000"),
            unit_cost=Decimal("650.00"),
        )
        post_goods_receipt(goods_receipt_id=gr.id, posted_by=self.admin)

        b2b_need.refresh_from_db()
        self.assertEqual(b2b_need.status, PurchaseNeedStatus.FULFILLED)
        self.assertEqual(b2b_need.shortage_quantity, Decimal("0.000"))

        # Second draft B2B bill on out-of-stock FG: cancelling the bill cancels its open PurchaseNeed
        b2b_cancel_draft = create_b2b_vendor_sale(
            payload={
                "sale_date": date.today().isoformat(),
                "buyer_type": B2BBuyerType.REGISTERED_VENDOR,
                "vendor_id": self.vendor.id,
                "transaction_kind": B2BTransactionKind.WHOLESALE_SALE,
                "tax_mode": BillingTaxMode.NON_GST,
                "tax_calculation_mode": "NON_GST",
                "stock_location_id": self.location.id,
                "lines": [
                    {
                        "product_id": self.fg_out.id,
                        "description": self.fg_out.name,
                        "quantity": "1.000",
                        "unit_price": "16000.00",
                    }
                ],
            },
            created_by=self.admin,
            auto_post=False,
        )
        cancel_need = PurchaseNeed.objects.get(
            product=self.fg_out,
            source_module=PurchaseNeed.SourceModule.B2B_SALE,
            source_object_id=f"b2b:{b2b_cancel_draft.id}:p:{self.fg_out.id}",
        )
        self.assertEqual(cancel_need.status, PurchaseNeedStatus.OPEN)
        cancel_b2b_vendor_sale(b2b_sale_id=b2b_cancel_draft.id, performed_by=self.admin, reason="Buyer withdrew")
        cancel_need.refresh_from_db()
        self.assertEqual(cancel_need.status, PurchaseNeedStatus.CANCELLED)

    def test_manufacturing_output_receipt_autoclears_open_contract_need(self):
        batch = create_batch(batch_code="BATCH-MFG-01")
        lucky = create_lucky_id(batch=batch, lucky_number=1)
        sub = create_emi_subscription(
            customer=self.customer,
            product=self.fg_out,
            batch=batch,
            lucky_number=lucky.lucky_number,
            tenure_months=batch.duration_months,
            performed_by=self.admin,
        )
        sub_need = PurchaseNeed.objects.get(
            product=self.fg_out,
            source_module=PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
            source_object_id=str(sub.id),
        )
        self.assertEqual(sub_need.status, PurchaseNeedStatus.OPEN)

        bom = upsert_manufacturing_bom_draft(
            payload={
                "finished_good_inventory_item": self.fg_out_inv,
                "revision_no": 1,
                "is_default": True,
                "lines": [
                    {
                        "inventory_item": self.raw_low_inv,
                        "quantity_per_unit": Decimal("2.000"),
                        "wastage_percent": Decimal("0.00"),
                    }
                ],
            },
            performed_by=self.admin,
        )
        bom, _ = activate_manufacturing_bom(bom_id=bom.id, performed_by=self.admin)
        today = date.today()
        job = upsert_production_job_draft(
            payload={
                "job_date": today,
                "bom": bom,
                "finished_good_inventory_item": self.fg_out_inv,
                "stock_location": self.location,
                "planned_output_qty": Decimal("1.000"),
            },
            performed_by=self.admin,
        )
        release_production_job(job_id=job.id, performed_by=self.admin)
        post_production_materials(job_id=job.id, movement_date=today, performed_by=self.admin)
        post_production_output(
            job_id=job.id,
            output_date=today,
            receipt_lines=[{"quantity": Decimal("1.000")}],
            performed_by=self.admin,
        )

        sub_need.refresh_from_db()
        self.assertEqual(sub_need.status, PurchaseNeedStatus.FULFILLED)
        self.assertEqual(sub_need.shortage_quantity, Decimal("0.000"))

    def test_manual_recheck_resolves_ordered_need_when_stock_available(self):
        # Create an OPEN need, convert to PR+PO (status -> ORDERED), refill stock directly,
        # then call recheck endpoint to verify Admin can manually clear ORDERED needs too.
        batch = create_batch(batch_code="BATCH-RCHK-01")
        lucky = create_lucky_id(batch=batch, lucky_number=1)
        sub = create_emi_subscription(
            customer=self.customer,
            product=self.fg_out,
            batch=batch,
            lucky_number=lucky.lucky_number,
            tenure_months=batch.duration_months,
            performed_by=self.admin,
        )
        need = PurchaseNeed.objects.get(
            product=self.fg_out,
            source_module=PurchaseNeed.SourceModule.SUBSCRIPTION_DEMAND,
            source_object_id=str(sub.id),
        )
        self.client.force_authenticate(user=self.admin)
        self.client.post(
            f"/api/v1/admin/inventory/stock-needs/{need.id}/create-purchase-request/",
            {"vendor_id": self.vendor.id, "auto_approve": True, "auto_convert_to_po": True},
            format="json",
        )
        need.refresh_from_db()
        self.assertEqual(need.status, PurchaseNeedStatus.ORDERED)

        # Simulate external stock arrival
        InventoryItem.objects.filter(pk=self.fg_out_inv.pk).update(opening_stock_qty=Decimal("2.000"))

        recheck_resp = self.client.post(
            f"/api/v1/admin/inventory/stock-needs/{need.id}/recheck/",
            {"resolve_ordered": True},
            format="json",
        )
        self.assertEqual(recheck_resp.status_code, status.HTTP_200_OK, recheck_resp.data)
        need.refresh_from_db()
        self.assertEqual(need.status, PurchaseNeedStatus.FULFILLED)
        self.assertEqual(need.shortage_quantity, Decimal("0.000"))
