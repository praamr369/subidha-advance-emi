from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework.test import APITestCase

from accounts.models import StaffIdentity
from accounting.models import EmployeeProfile, StaffAdvance, Vendor
from branch_control.models import Branch
from commissions.models import Commission
from crm.models import Lead, PartnerOutreachLead, ShopDailyChecklist
from customers.models import Customer
from deliveries.models import Delivery
from inventory.models import (
    FreeItemStatus,
    GoodsReceipt,
    GoodsReceiptLine,
    InventoryItem,
    PurchaseBill,
    PurchaseBillLine,
    PurchaseNeed,
    PurchaseOrder,
    StockLocation,
    Warehouse,
)
from payments.models import Payment
from products_core.models import Product
from service_desk.models import ServiceDeskCase, WarrantyClaim
from subscriptions.models import Batch, Emi, LuckyId, Subscription

User = get_user_model()


class PortalEnhancementsIntegrationTests(APITestCase):
    """Integration + role-isolation tests for Partner, Staff, and Vendor dashboard-extras APIs."""

    def setUp(self):
        self.branch, _ = Branch.objects.get_or_create(code="MAIN", defaults={"name": "Main Branch"})
        self.wh, _ = Warehouse.objects.get_or_create(code="MWH", defaults={"name": "Main WH"})
        self.loc, _ = StockLocation.objects.get_or_create(code="MLOC", defaults={"name": "Main Loc", "branch": self.branch})

        self.partner = User.objects.create_user(username="p_int", password="p", phone="9100000001", role="PARTNER")
        self.staff = User.objects.create_user(username="s_int", password="p", phone="9100000002", role="STAFF")
        self.vendor_user = User.objects.create_user(username="v_int", password="p", phone="9100000003", role="VENDOR")
        self.other_vendor_user = User.objects.create_user(username="v_other", password="p", phone="9100000004", role="VENDOR")
        self.cust_user = User.objects.create_user(username="c_int", password="p", phone="9100000005", role="CUSTOMER")

        self.customer = Customer.objects.create(user=self.cust_user, name="Ramesh Das", phone="9100000005")
        self.product = Product.objects.create(product_code="BED-INT-1", name="Teak Queen Bed", base_price=Decimal("22000.00"), is_active=True)
        self.inv_item = InventoryItem.objects.create(product=self.product, sku="BED-INT-1")
        self.batch = Batch.objects.create(batch_code="B-INT-01", total_slots=100, duration_months=15, draw_day=5, start_date=date.today())
        self.lucky_id = LuckyId.objects.filter(batch=self.batch).first()

        self.sub = Subscription.objects.create(
            customer=self.customer,
            product=self.product,
            partner=self.partner,
            batch=self.batch,
            lucky_id=self.lucky_id,
            plan_type="EMI",
            tenure_months=15,
            start_date=date.today(),
            total_amount=Decimal("15000.00"),
            monthly_amount=Decimal("1000.00"),
            branch=self.branch,
            status="ACTIVE",
        )
        self.emi = Emi.objects.create(subscription=self.sub, month_no=1, due_date=date.today(), amount=Decimal("1000.00"), status="PAID")
        self.pay = Payment.objects.create(customer=self.customer, subscription=self.sub, emi=self.emi, amount=Decimal("1000.00"), payment_date=date.today(), method="UPI")
        Commission.objects.create(
            partner=self.partner,
            subscription=self.sub,
            payment=self.pay,
            emi=self.emi,
            commission_rate=Decimal("5.00"),
            commission_amount=Decimal("500.00"),
            status="PENDING",
        )

        self.emp = EmployeeProfile.objects.create(
            employee_code="EMP-INT-1",
            name="Amit Driver",
            phone="9100000002",
            designation="Delivery Staff",
            branch=self.branch,
            joining_date=date.today() - timedelta(days=90),
            base_salary=Decimal("12000.00"),
            is_active=True,
        )
        StaffIdentity.objects.create(user=self.staff, employee=self.emp, login_enabled=True)
        StaffAdvance.objects.create(employee=self.emp, request_date=date.today(), amount=Decimal("3000.00"), recovered_amount=Decimal("1000.00"), reason="Fuel", status="PARTIALLY_RECOVERED")
        StaffAdvance.objects.create(employee=self.emp, request_date=date.today(), amount=Decimal("5000.00"), recovered_amount=Decimal("0.00"), reason="Draft ignored", status="DRAFT")
        Delivery.objects.create(subscription=self.sub, status="SCHEDULED", scheduled_date=date.today(), driver_name="Amit Driver", driver_phone="9100000002", delivery_address="Dhadka", delivery_zone="Dhadka", van_fare=Decimal("450.00"))

        self.vendor = Vendor.objects.create(name="Nag Ply", vendor_code="V-INT-1", linked_user=self.vendor_user, rating=Decimal("4.60"))
        self.other_vendor = Vendor.objects.create(name="Other Ply", vendor_code="V-INT-2", linked_user=self.other_vendor_user)
        self.po1 = PurchaseOrder.objects.create(po_no="PO-INT-1", po_date=date.today(), vendor=self.vendor, status="SENT", branch=self.branch, stock_location=self.loc)
        self.po2 = PurchaseOrder.objects.create(po_no="PO-INT-2", po_date=date.today(), vendor=self.vendor, status="BILLED", branch=self.branch, stock_location=self.loc)
        self.other_po = PurchaseOrder.objects.create(po_no="PO-INT-9", po_date=date.today(), vendor=self.other_vendor, status="SENT", branch=self.branch, stock_location=self.loc)

        grn = GoodsReceipt.objects.create(receipt_no="GRN-INT-1", receipt_date=date.today(), purchase_order=self.po2, status="DRAFT", branch=self.branch, stock_location=self.loc)
        GoodsReceiptLine.objects.create(goods_receipt=grn, inventory_item=self.inv_item, quantity_received=Decimal("2.000"), unit_cost=Decimal("10000.00"), expected_free_qty=Decimal("4.000"), received_free_qty=Decimal("2.000"), free_item_description="Free pillows", free_item_status=FreeItemStatus.SHORT_PENDING)
        other_grn = GoodsReceipt.objects.create(receipt_no="GRN-INT-9", receipt_date=date.today(), purchase_order=self.other_po, status="DRAFT", branch=self.branch, stock_location=self.loc)
        GoodsReceiptLine.objects.create(goods_receipt=other_grn, inventory_item=self.inv_item, quantity_received=Decimal("1.000"), unit_cost=Decimal("10000.00"), expected_free_qty=Decimal("2.000"), received_free_qty=Decimal("0.000"), free_item_description="SECRET", free_item_status=FreeItemStatus.SHORT_PENDING)

        pb = PurchaseBill.objects.create(bill_no="PB-INT-1", bill_date=date.today(), vendor=self.vendor, status="DRAFT", subtotal=Decimal("10000.00"), tax_total=Decimal("0.00"), grand_total=Decimal("10000.00"), branch=self.branch, stock_location=self.loc)
        PurchaseBillLine.objects.create(purchase_bill=pb, inventory_item=self.inv_item, description="Bolt kit", quantity=Decimal("1.000"), unit_cost=Decimal("10000.00"), taxable_value=Decimal("10000.00"), tax_amount=Decimal("0.00"), line_total=Decimal("10000.00"), expected_free_qty=Decimal("2.000"), received_free_qty=Decimal("1.000"), free_item_description="Free bolt kit", free_item_status=FreeItemStatus.SHORT_PENDING)

        case = ServiceDeskCase.objects.create(issue_summary="Crack", product=self.product, subscription=self.sub, branch=self.branch)
        WarrantyClaim.objects.create(service_case=case, product=self.product, subscription=self.sub, vendor=self.vendor, warranty_start_date=date.today() - timedelta(days=10), warranty_end_date=date.today() + timedelta(days=300), defect_description="Crack", defect_date_discovered=date.today(), vendor_recovery_expected=Decimal("1500.00"), vendor_recovery_received=Decimal("500.00"), vendor_credit_note_ref="CN-1", vendor_recovery_status="PARTIAL")

    def test_partner_extras_and_missing_item_request(self):
        self.client.force_authenticate(user=self.partner)
        r = self.client.get("/api/v1/partner/dashboard-extras/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["month_sfemi_count"], 1)
        self.assertEqual(r.data["pending_commission"], "500.00")

        r2 = self.client.post("/api/v1/partner/missing-item-request/", {"item_name": "Marble Dining 6S", "quantity": 2, "customer_note": "Dhadka"}, format="json")
        self.assertEqual(r2.status_code, 201)
        need = PurchaseNeed.objects.get(pk=r2.data["id"])
        self.assertEqual(need.product_name_snapshot, "Marble Dining 6S")

        self.assertEqual(self.client.get("/api/v1/staff/dashboard-extras/").status_code, 403)
        self.assertEqual(self.client.get("/api/v1/vendor/dashboard-extras/").status_code, 403)

    def test_staff_extras_and_checklist(self):
        self.client.force_authenticate(user=self.staff)
        r = self.client.get("/api/v1/staff/dashboard-extras/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["salary_preview"]["base_salary"], "12000.00")
        self.assertEqual(r.data["salary_preview"]["advance_outstanding"], "2000.00")
        self.assertEqual(r.data["salary_preview"]["estimated_net_in_hand"], "10000.00")
        self.assertEqual(len(r.data["delivery_trips"]), 1)

        r2 = self.client.post("/api/v1/staff/daily-checklist/", {"cash_tallied": True, "pod_uploaded": True}, format="json")
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.data["completed_count"], 2)
        self.assertTrue(ShopDailyChecklist.objects.get(user=self.staff, checklist_date=date.today()).cash_tallied)

    def test_vendor_extras_isolation_and_dispatch(self):
        self.client.force_authenticate(user=self.vendor_user)
        r = self.client.get("/api/v1/vendor/dashboard-extras/")
        self.assertEqual(r.status_code, 200)
        descs = [x["free_item_description"] for x in r.data["short_free_accessories"]]
        self.assertEqual(len(descs), 2)
        self.assertNotIn("SECRET", descs)
        self.assertEqual(r.data["pending_recovery_total"], "1000.00")
        self.assertEqual(r.data["performance"]["received_pos"], 1)

        r2 = self.client.post(f"/api/v1/vendor/purchase-orders/{self.po1.id}/dispatch-update/", {"vehicle_no": "WB-37-AB-1", "challan_ref": "CH-1"}, format="json")
        self.assertEqual(r2.status_code, 200)
        self.po1.refresh_from_db()
        self.assertIn("[DISPATCH ", self.po1.notes)
        self.assertEqual(self.client.post(f"/api/v1/vendor/purchase-orders/{self.other_po.id}/dispatch-update/", {"vehicle_no": "X"}, format="json").status_code, 404)


class PartnerOutreachDedupAndDemandTests(APITestCase):
    """Integration tests for 3-tier partner dedup, non-stock demand intelligence, and ops pk=None regression."""

    def setUp(self):
        self.admin = User.objects.create_superuser(username="adm_pod", password="p", phone="9200000001", email="adm_pod@t.com")
        self.cust_user = User.objects.create_user(username="cust_pod", password="p", phone="9200000002", role="CUSTOMER")
        Warehouse.objects.get_or_create(code="MWH", defaults={"name": "Main WH"})
        self.product = Product.objects.create(product_code="POD-P1", name="Wardrobe", base_price=Decimal("18000.00"), is_active=True)

    @override_settings(GOOGLE_PLACES_API_KEY="test-key")
    def test_three_tier_csv_and_google_places_dedup(self):
        self.client.force_authenticate(user=self.cust_user)
        self.assertEqual(self.client.post("/api/v1/admin/partner-outreach/import-csv/", {}, format="multipart").status_code, 403)

        self.client.force_authenticate(user=self.admin)
        existing = PartnerOutreachLead.objects.create(name="Siya Laxmi Banquet", zone="South Dhadka", phone="")
        csv_text = "\n".join([
            "name,zone,phone,google_place_id,category",
            "Siya Laxmi Banquet!,Dhadka,+91 98320-11223,ChIJ_1,Marriage Hall / Banquet",
            "Alias Hall,Burnpur,9832011223,,Marriage Hall / Banquet",
            "Maa Kali Parlour,Gopalnagar,98320 99887,ChIJ_2,Beauty Parlour / Salon",
        ])
        upload = SimpleUploadedFile("p.csv", csv_text.encode("utf-8"), content_type="text/csv")
        r = self.client.post("/api/v1/admin/partner-outreach/import-csv/", {"file": upload}, format="multipart")
        self.assertEqual(r.status_code, 201)
        self.assertEqual((r.data["created"], r.data["merged_updated"], r.data["skipped_duplicates_or_blank"]), (1, 1, 1))
        existing.refresh_from_db()
        self.assertEqual(existing.google_place_id, "ChIJ_1")

        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {"places": [{"id": "ChIJ_2", "displayName": {"text": "Maa Kali Parlour"}, "formattedAddress": "Gopalnagar Rd", "nationalPhoneNumber": "098320 99887"}]}
        with patch("api.v1.views.admin_partner_outreach.requests.post", return_value=mock_resp):
            rp = self.client.post("/api/v1/admin/partner-outreach/google-places-import/", {"query": "parlour", "zone": "Gopalnagar"}, format="json")
        self.assertEqual(rp.status_code, 201)
        self.assertEqual(rp.data["created"], 0)
        self.assertEqual(rp.data["merged_updated"], 1)

    def test_non_stock_demand_buying_signals_and_budget_parser(self):
        self.client.force_authenticate(user=self.cust_user)
        self.assertEqual(self.client.get("/api/v1/admin/crm/internal/leads/non-stock-demand/").status_code, 403)

        self.client.force_authenticate(user=self.admin)
        lead = Lead.objects.create(name="Riya", phone="9000112233", source="WALK_IN")
        for nm, q, cust, ph, bud, etype, lid in [
            ("6-Seater Dining", 1, "Riya", "9000112233", "28k", "WANT_TO_ORDER", lead.id),
            ("6-Seater Dining", 1, "Raju", "9000112244", "₹26,000", "PRICE_ASK", None),
            ("6-seater dining", 2, "Mina", "9000112255", "30000", "PRICE_ASK", None),
            ("RO Purifier", 1, "Babu", "9000112266", "12000", "WANT_TO_ORDER", None),
            ("Corner Rack", 1, "Tina", "9000112277", "", "PRICE_ASK", None),
        ]:
            r = self.client.post("/api/v1/admin/crm/internal/leads/non-stock-demand/", {"item_name": nm, "quantity": q, "customer_name": cust, "customer_phone": ph, "asked_price_or_budget": bud, "enquiry_type": etype, "crm_lead_id": lid}, format="json")
            self.assertEqual(r.status_code, 201)

        lead.refresh_from_db()
        self.assertIn("6-Seater Dining", lead.notes)
        res = self.client.get("/api/v1/admin/crm/internal/leads/non-stock-demand/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["signal_counts"], {"STOCK_NOW": 1, "TRIAL_1_PC": 1, "WATCH_PREORDER": 1})
        top = res.data["grouped_by_item"][0]
        self.assertEqual((top["avg_budget"], top["min_budget"], top["max_budget"]), ("28000", "26000", "30000"))

    def test_ops_enhancement_pk_get_regression(self):
        self.client.force_authenticate(user=self.admin)
        r1 = self.client.get(f"/api/v1/admin/ops/market-reference/{self.product.id}/")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.data["product_code"], "POD-P1")
        self.assertEqual(self.client.get("/api/v1/admin/ops/market-reference/999999/").status_code, 404)
        self.assertEqual(self.client.get("/api/v1/admin/ops/warranty-vendor-recovery/999999/").status_code, 404)
