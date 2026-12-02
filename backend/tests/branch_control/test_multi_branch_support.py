from decimal import Decimal

from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import EmployeeProfile, EmployeeStatus, EmploymentType
from accounts.models import StaffIdentity, User, UserRole
from branch_control.models import Branch, BranchStatus
from branch_control.services.branch_service import (
    assigned_branch_ids_for_user,
    get_primary_branch,
    resolve_request_branch_id,
    scope_queryset_to_user_branches,
)
from customers.models import Customer
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    StockLocation,
    StockLocationType,
    StockMovementType,
    StockTransfer,
)
from inventory.services.stock_movement_service import post_movement
from products_core.models import Product
from service_desk.models import MaintenanceLocationMode, MaintenanceOrder, MaintenanceSourceType, ServiceWarrantyRequest
from subscriptions.models import PlanType, Subscription, SubscriptionStatus
from tests.helpers import create_batch, create_lucky_id, create_subscription


class MultiBranchSupportTest(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(
            username="mb_admin",
            phone="9900112200",
            password="pass",
            role=UserRole.ADMIN,
            is_staff=True,
        )
        self.branch_hq = get_primary_branch() or Branch.objects.create(
            code="HQ",
            name="Headquarters",
            status=BranchStatus.ACTIVE,
            is_primary=True,
        )
        self.branch_south = Branch.objects.create(
            code="STH",
            name="South Showroom",
            status=BranchStatus.ACTIVE,
            is_primary=False,
        )
        self.branch_east = Branch.objects.create(
            code="EST",
            name="East Hub",
            status=BranchStatus.ACTIVE,
            is_primary=False,
        )

        self.loc_hq = StockLocation.objects.create(
            code="LOC-HQ",
            name="HQ Warehouse",
            location_type=StockLocationType.WAREHOUSE,
            branch=self.branch_hq,
            is_active=True,
        )
        self.loc_south = StockLocation.objects.create(
            code="LOC-STH",
            name="South Store",
            location_type=StockLocationType.SHOWROOM,
            branch=self.branch_south,
            is_active=True,
        )
        self.loc_east = StockLocation.objects.create(
            code="LOC-EST",
            name="East Warehouse",
            location_type=StockLocationType.WAREHOUSE,
            branch=self.branch_east,
            is_active=True,
        )

        self.product = Product.objects.create(
            product_code="PRD-MB-01",
            name="Multi-Branch Sofa Set",
            base_price=Decimal("30000.00"),
            is_active=True,
        )
        self.item = InventoryItem.objects.create(
            product=self.product,
            sku="SKU-MB-SOFA",
            stock_item_type=InventoryItemType.FINISHED_GOOD,
            default_stock_location=self.loc_hq,
            standard_unit_cost=Decimal("18000.00"),
            reorder_level_qty=Decimal("5.000"),
            is_active=True,
        )
        post_movement(
            inventory_item=self.item,
            movement_type=StockMovementType.OPENING_BALANCE_IN,
            quantity=Decimal("10.000"),
            stock_location=self.loc_hq,
            reference_model="TEST_INIT",
            reference_id=1,
            notes="HQ initial",
        )
        post_movement(
            inventory_item=self.item,
            movement_type=StockMovementType.OPENING_BALANCE_IN,
            quantity=Decimal("4.000"),
            stock_location=self.loc_south,
            reference_model="TEST_INIT",
            reference_id=2,
            notes="South initial",
        )

    def test_staff_multi_branch_assignment_and_hr_filtering(self):
        self.client.force_authenticate(user=self.admin)

        emp = EmployeeProfile.objects.create(
            name="Ramesh MultiBranch",
            phone="9876500001",
            designation="Coordinator",
            department="OPERATIONS",
            branch=self.branch_south,
            joining_date=timezone.localdate(),
            employment_status=EmployeeStatus.ACTIVE,
            employment_type=EmploymentType.PERMANENT_MONTHLY,
            is_active=True,
        )
        emp.allowed_branches.add(self.branch_east)

        staff_user = User.objects.create_user(
            username="ramesh_mb",
            phone="9876500001",
            password="pass",
            role=UserRole.STAFF,
        )
        StaffIdentity.objects.create(
            user=staff_user,
            employee=emp,
            login_enabled=True,
            created_by=self.admin,
        )

        assigned_ids = assigned_branch_ids_for_user(staff_user)
        self.assertEqual(assigned_ids, [self.branch_south.id, self.branch_east.id])

        # Verify scope_queryset_to_user_branches scopes EmployeeProfile cleanly to assigned branches
        scoped_locs = scope_queryset_to_user_branches(
            StockLocation.objects.all(),
            user=staff_user,
            field_name="branch_id",
        )
        self.assertEqual(
            set(scoped_locs.values_list("branch_id", flat=True)),
            {self.branch_south.id, self.branch_east.id},
        )

        # HR endpoint filtering by secondary branch (`allowed_branches`)
        res_east = self.client.get(f"/api/v1/admin/hr/staff/?branch={self.branch_east.id}")
        self.assertEqual(res_east.status_code, status.HTTP_200_OK)
        names_east = [r["name"] for r in res_east.data["results"]]
        self.assertIn("Ramesh MultiBranch", names_east)

        # HR endpoint filtering via X-Branch-Id header for HQ returns empty for Ramesh
        res_hq = self.client.get("/api/v1/admin/hr/staff/", HTTP_X_BRANCH_ID=str(self.branch_hq.id))
        self.assertEqual(res_hq.status_code, status.HTTP_200_OK)
        names_hq = [r["name"] for r in res_hq.data["results"]]
        self.assertNotIn("Ramesh MultiBranch", names_hq)

    def test_inventory_locations_soh_valuation_and_inter_branch_transfer(self):
        self.client.force_authenticate(user=self.admin)

        # 1. Fixed bug: GET /locations/?branch=<south> filters strictly by branch
        loc_res = self.client.get(f"/api/v1/admin/inventory/locations/?branch={self.branch_south.id}")
        self.assertEqual(loc_res.status_code, status.HTTP_200_OK)
        loc_codes = [r["code"] for r in loc_res.data["results"]]
        self.assertEqual(loc_codes, ["LOC-STH"])

        # 2. Stock-on-hand scoped by X-Branch-Id & ?branch=
        soh_hq = self.client.get("/api/v1/admin/inventory/stock-on-hand/?filter=all", HTTP_X_BRANCH_ID=str(self.branch_hq.id))
        self.assertEqual(soh_hq.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(soh_hq.data["results"][0]["physical_qty"]), Decimal("10.000"))

        soh_south = self.client.get(f"/api/v1/admin/inventory/stock-on-hand/?filter=all&branch={self.branch_south.id}")
        self.assertEqual(soh_south.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(soh_south.data["results"][0]["physical_qty"]), Decimal("4.000"))

        # 3. Valuation scoped by branch
        val_south = self.client.get(f"/api/v1/admin/inventory/valuation/?branch_id={self.branch_south.id}")
        self.assertEqual(val_south.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(val_south.data["rows"][0]["on_hand_qty"]), Decimal("4.000"))

        # 4. Execute inter-branch stock transfer: HQ (10) -> East (0), transfer 3 units
        bad_res = self.client.post(
            "/api/v1/admin/inventory/stock-transfers/",
            {
                "inventory_item_id": self.item.id,
                "from_location_id": self.loc_south.id,
                "to_location_id": self.loc_east.id,
                "quantity": "99",
            },
            format="json",
        )
        self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST)

        ok_res = self.client.post(
            "/api/v1/admin/inventory/stock-transfers/",
            {
                "inventory_item_id": self.item.id,
                "from_location_id": self.loc_hq.id,
                "to_location_id": self.loc_east.id,
                "quantity": "3.000",
                "notes": "East showroom rebalance",
            },
            format="json",
        )
        self.assertEqual(ok_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(ok_res.data["from_branch_id"], self.branch_hq.id)
        self.assertEqual(ok_res.data["to_branch_id"], self.branch_east.id)
        self.assertEqual(StockTransfer.objects.count(), 1)

        # Verify updated branch balances: HQ = 7, East = 3
        soh_hq_after = self.client.get(f"/api/v1/admin/inventory/stock-on-hand/?filter=all&branch={self.branch_hq.id}")
        self.assertEqual(Decimal(soh_hq_after.data["results"][0]["physical_qty"]), Decimal("7.000"))

        soh_east_after = self.client.get(f"/api/v1/admin/inventory/stock-on-hand/?filter=all&branch={self.branch_east.id}")
        self.assertEqual(Decimal(soh_east_after.data["results"][0]["physical_qty"]), Decimal("3.000"))

    def test_dashboard_v2_maintenance_and_warranty_branch_filtering(self):
        self.client.force_authenticate(user=self.admin)

        cust_user = User.objects.create_user(
            username="anil_branch_cust",
            phone="9988112233",
            password="pass",
            role=UserRole.CUSTOMER,
        )
        customer = Customer.objects.create(user=cust_user, name="Anil BranchTest", phone="9988112233")
        batch = create_batch(
            batch_code="MB2026B1",
            duration_months=12,
            total_slots=100,
            draw_day=5,
            start_date=timezone.localdate(),
        )
        lucky_1 = create_lucky_id(batch=batch, lucky_number=11)
        lucky_2 = create_lucky_id(batch=batch, lucky_number=12)
        sub_1 = create_subscription(
            customer=customer,
            product=self.product,
            batch=batch,
            lucky_id=lucky_1,
            tenure_months=12,
            monthly_amount=Decimal("2500.00"),
            total_amount=Decimal("30000.00"),
            status=SubscriptionStatus.ACTIVE,
            start_date=timezone.localdate(),
        )
        sub_1.branch = self.branch_hq
        sub_1.save(update_fields=["branch"])

        sub_2 = create_subscription(
            customer=customer,
            product=self.product,
            batch=batch,
            lucky_id=lucky_2,
            tenure_months=12,
            monthly_amount=Decimal("2500.00"),
            total_amount=Decimal("30000.00"),
            status=SubscriptionStatus.ACTIVE,
            start_date=timezone.localdate(),
        )
        sub_2.branch = self.branch_south
        sub_2.save(update_fields=["branch"])

        # Dashboard Summary V2 respects branch_id AND X-Branch-Id
        sum_hq = self.client.get(f"/api/v1/dashboards/summary-v2/?branch_id={self.branch_hq.id}")
        self.assertEqual(sum_hq.status_code, status.HTTP_200_OK)
        self.assertEqual(sum_hq.data["summary"]["active_subscriptions"], 1)

        sum_all = self.client.get("/api/v1/dashboards/summary-v2/")
        self.assertEqual(sum_all.status_code, status.HTTP_200_OK)
        self.assertEqual(sum_all.data["summary"]["active_subscriptions"], 2)

        # Maintenance Order derives branch from source_location and filters by branch
        mo_res = self.client.post(
            "/api/v1/admin/maintenance/orders/",
            {
                "source_type": MaintenanceSourceType.FINISHED_GOOD,
                "location_mode": MaintenanceLocationMode.OWN_WAREHOUSE,
                "inventory_item_id": self.item.id,
                "source_location_id": self.loc_south.id,
                "quantity": "1.000",
                "issue_title": "South Polish Touchup",
            },
            format="json",
        )
        self.assertEqual(mo_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(mo_res.data["branch_id"], self.branch_south.id)

        mo_list_south = self.client.get(f"/api/v1/admin/maintenance/orders/?branch={self.branch_south.id}")
        self.assertEqual(mo_list_south.status_code, status.HTTP_200_OK)
        self.assertEqual(mo_list_south.data["count"], 1)

        mo_list_east = self.client.get("/api/v1/admin/maintenance/orders/", HTTP_X_BRANCH_ID=str(self.branch_east.id))
        self.assertEqual(mo_list_east.status_code, status.HTTP_200_OK)
        self.assertEqual(mo_list_east.data["count"], 0)

        # Service Warranty Request derives branch and filters cleanly
        sw_res = self.client.post(
            "/api/v1/admin/service-warranty-requests/",
            {
                "service_mode": "ADDON_AFTER_WARRANTY",
                "customer_name": "Walk-in East",
                "customer_phone": "9988001122",
                "issue_title": "East Door Hinge",
                "branch_id": self.branch_east.id,
            },
            format="json",
        )
        self.assertEqual(sw_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(sw_res.data["branch_id"], self.branch_east.id)

        sw_list_east = self.client.get(f"/api/v1/admin/service-warranty-requests/?branch_id={self.branch_east.id}")
        self.assertEqual(sw_list_east.status_code, status.HTTP_200_OK)
        self.assertEqual(sw_list_east.data["count"], 1)

        sw_list_hq = self.client.get(f"/api/v1/admin/service-warranty-requests/?branch={self.branch_hq.id}")
        self.assertEqual(sw_list_hq.status_code, status.HTTP_200_OK)
        self.assertEqual(sw_list_hq.data["count"], 0)

    def test_resolve_request_branch_id_ignores_all_and_parses_both_param_and_header(self):
        class DummyReq:
            def __init__(self, qp, headers):
                self.query_params = qp
                self.headers = headers
                self.META = {}

        self.assertEqual(resolve_request_branch_id(DummyReq({"branch": "5"}, {})), 5)
        self.assertEqual(resolve_request_branch_id(DummyReq({"branch_id": "7"}, {})), 7)
        self.assertEqual(resolve_request_branch_id(DummyReq({}, {"X-Branch-Id": "9"})), 9)
        self.assertIsNone(resolve_request_branch_id(DummyReq({}, {"X-Branch-Id": "ALL"})))
        self.assertIsNone(resolve_request_branch_id(DummyReq({"branch": ""}, {"X-Branch-Id": "null"})))
