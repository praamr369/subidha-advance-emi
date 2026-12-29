from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from accounting.models import Vendor
from branch_control.models import Branch
from contracts.models import ContractItem
from customers.models import Customer
from inventory.models import InventoryItem, StockLocation
from products_core.models import Product
from service_desk.models import MaintenanceLocationMode, MaintenanceOrder, MaintenanceSourceType
from subscriptions.models import (
    InspectionCondition,
    InspectionOutcome,
    PlanType,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    RentLeaseDemandType,
    RentLeaseDepositTransaction,
    RentLeaseDepositTransactionType,
    RentLeaseReturnInspection,
    RentSubscriptionProfile,
    Subscription,
    SubscriptionStatus,
)

User = get_user_model()


class ReturnInspectionFoolproofWorkflowTests(APITestCase):
    """TDD integration suite for Phase A + Phase B foolproof return inspection & settlement."""

    def setUp(self):
        self.admin = User.objects.create_superuser(
            username="ri_admin", password="p", phone="9500000001", email="ri@t.com"
        )
        self.customer_user = User.objects.create_user(
            username="ri_cust", password="p", phone="9500000002", role="CUSTOMER"
        )
        self.customer = Customer.objects.create(user=self.customer_user, name="Anita Pal", phone="9500000002")
        self.branch, _ = Branch.objects.get_or_create(code="MAIN", defaults={"name": "Main Branch"})
        self.showroom_loc, _ = StockLocation.objects.get_or_create(
            code="SHW-1", defaults={"name": "South Dhadka Showroom", "branch": self.branch}
        )
        self.workshop_loc, _ = StockLocation.objects.get_or_create(
            code="WRK-1", defaults={"name": "Repair Workshop", "branch": self.branch}
        )
        self.vendor = Vendor.objects.create(
            name="Asansol Polish Vendor", vendor_code="V-RI-1", phone="9832012345"
        )
        self.product = Product.objects.create(
            product_code="RI-SOFA-1",
            name="3-Seater Sofa",
            base_price=Decimal("20000.00"),
            is_active=True,
            is_rent_enabled=True,
            is_rent_ready=True,
        )
        self.inv_item = InventoryItem.objects.create(
            product=self.product,
            sku="RI-SOFA-1",
            stock_tracking_enabled=True,
            default_stock_location=self.showroom_loc,
        )
        self.sub = Subscription.objects.create(
            customer=self.customer,
            product=self.product,
            plan_type=PlanType.RENT,
            tenure_months=3,
            start_date=date.today() - timedelta(days=30),
            total_amount=Decimal("3000.00"),
            monthly_amount=Decimal("1000.00"),
            branch=self.branch,
            status=SubscriptionStatus.RETURN_PENDING,
        )
        RentSubscriptionProfile.objects.create(
            subscription=self.sub,
            security_deposit_percent=Decimal("25.00"),
            monthly_yield_percent=Decimal("5.00"),
            security_deposit_amount=Decimal("3000.00"),
            refundable_security_deposit=Decimal("3000.00"),
        )
        self.item1 = ContractItem.objects.create(
            subscription=self.sub,
            product=self.product,
            quantity=1,
            unit_base_price=Decimal("12000.00"),
            total_base_price=Decimal("12000.00"),
            monthly_amount=Decimal("600.00"),
            security_deposit_amount=Decimal("1800.00"),
        )
        self.item2 = ContractItem.objects.create(
            subscription=self.sub,
            product=self.product,
            quantity=1,
            unit_base_price=Decimal("8000.00"),
            total_base_price=Decimal("8000.00"),
            monthly_amount=Decimal("400.00"),
            security_deposit_amount=Decimal("1200.00"),
        )
        from contracts.services.rent_lease_billing_service import _deposit_reference_key
        self.deposit_demand = RentLeaseBillingDemand.objects.create(
            subscription=self.sub,
            demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
            amount=Decimal("3000.00"),
            collected_amount=Decimal("3000.00"),
            held_amount=Decimal("3000.00"),
            refundable_amount=Decimal("3000.00"),
            status=RentLeaseDemandStatus.PAID,
            due_date=date.today() - timedelta(days=30),
            reference_key=_deposit_reference_key(self.sub),
        )
        self.rent_demand = RentLeaseBillingDemand.objects.create(
            subscription=self.sub,
            demand_type=RentLeaseDemandType.RENT_MONTHLY,
            amount=Decimal("1000.00"),
            collected_amount=Decimal("0.00"),
            billing_period_start=date.today() - timedelta(days=30),
            billing_period_end=date.today(),
            due_date=date.today() - timedelta(days=15),
            status=RentLeaseDemandStatus.PENDING,
            reference_key=f"RENT-{self.sub.id}-M1",
        )
        self.client.force_authenticate(user=self.admin)

    def test_record_accepts_condition_alias_and_itemized_deductions(self):
        # Create inspection
        rc = self.client.post(f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/")
        self.assertEqual(rc.status_code, 201)

        # Record using legacy "condition" key + Phase A/B fields
        rr = self.client.post(
            f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/record/",
            {
                "condition": InspectionCondition.FAIR,
                "outcome": InspectionOutcome.MAINTENANCE_REQUIRED,
                "damage_deduction_amount": "400.00",
                "unpaid_rent_deduction_amount": "1000.00",
                "late_fee_deduction_amount": "100.00",
                "transport_deduction_amount": "0.00",
                "deposit_refund_amount": "1500.00",
                "target_stock_location": self.workshop_loc.id,
                "repair_vendor": self.vendor.id,
                "damage_notes": "Armrest polish scratch",
                "stock_routing_notes": "Send to polish vendor",
                "item_inspections": [
                    {"contract_item_id": self.item1.id, "product_name": "3-Seater Sofa #1", "condition": "GOOD", "outcome": "SELLABLE", "damage_amount": "0.00"},
                    {"contract_item_id": self.item2.id, "product_name": "3-Seater Sofa #2", "condition": "FAIR", "outcome": "MAINTENANCE_REQUIRED", "damage_amount": "400.00"},
                ],
            },
            format="json",
        )
        self.assertEqual(rr.status_code, 200, rr.data)
        self.assertEqual(rr.data["condition_recorded"], InspectionCondition.FAIR)
        self.assertEqual(rr.data["unpaid_rent_deduction_amount"], "1000.00")
        self.assertEqual(rr.data["late_fee_deduction_amount"], "100.00")
        self.assertEqual(rr.data["total_deduction_amount"], "1500.00")
        self.assertEqual(rr.data["target_stock_location"], self.workshop_loc.id)
        self.assertEqual(rr.data["repair_vendor"], self.vendor.id)
        self.assertEqual(len(rr.data["item_inspections"]), 2)

        # GET returns settlement_checklist, contract_items, stock_locations, vendors
        rg = self.client.get(f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/")
        self.assertEqual(rg.status_code, 200)
        self.assertIn("settlement_checklist", rg.data)
        self.assertEqual(len(rg.data["contract_items"]), 2)
        self.assertTrue(len(rg.data["stock_locations"]) >= 1)
        self.assertTrue(len(rg.data["vendors"]) >= 1)

    def test_approve_separates_rent_offset_creates_vendor_repair_order_and_routes_location(self):
        self.client.post(f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/")
        self.client.post(
            f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/record/",
            {
                "condition_recorded": InspectionCondition.DAMAGED,
                "outcome": InspectionOutcome.MAINTENANCE_REQUIRED,
                "damage_deduction_amount": "400.00",
                "unpaid_rent_deduction_amount": "1000.00",
                "late_fee_deduction_amount": "100.00",
                "transport_deduction_amount": "0.00",
                "deposit_refund_amount": "1500.00",
                "target_stock_location": self.workshop_loc.id,
                "repair_vendor": self.vendor.id,
                "damage_notes": "Armrest tear",
            },
            format="json",
        )

        ra = self.client.post(f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/approve/", {}, format="json")
        self.assertEqual(ra.status_code, 200, ra.data)

        # Separate deposit transactions: RENT_OFFSET (1000) vs DEDUCTION (500 = damage 400 + late 100)
        offset_tx = RentLeaseDepositTransaction.objects.filter(
            subscription=self.sub, transaction_type=RentLeaseDepositTransactionType.RENT_OFFSET
        ).first()
        damage_tx = RentLeaseDepositTransaction.objects.filter(
            subscription=self.sub, transaction_type=RentLeaseDepositTransactionType.DEDUCTION
        ).first()
        self.assertIsNotNone(offset_tx)
        self.assertEqual(offset_tx.amount, Decimal("1000.00"))
        self.assertIsNotNone(damage_tx)
        self.assertEqual(damage_tx.amount, Decimal("500.00"))

        # Unpaid rent demand is now PAID!
        self.rent_demand.refresh_from_db()
        self.assertEqual(self.rent_demand.collected_amount, Decimal("1000.00"))
        self.assertEqual(self.rent_demand.status, RentLeaseDemandStatus.PAID)

        # Deposit demand balance updated: 3000 - 1500 = 1500 refundable
        self.deposit_demand.refresh_from_db()
        self.assertEqual(self.deposit_demand.deducted_amount, Decimal("1500.00"))
        self.assertEqual(self.deposit_demand.refundable_amount, Decimal("1500.00"))

        # Auto-created MaintenanceOrder linked to vendor!
        insp = RentLeaseReturnInspection.objects.get(subscription=self.sub)
        self.assertIsNotNone(insp.maintenance_order_id)
        mo = MaintenanceOrder.objects.get(pk=insp.maintenance_order_id)
        self.assertEqual(mo.source_type, MaintenanceSourceType.RENTAL_ASSET)
        self.assertEqual(mo.location_mode, MaintenanceLocationMode.VENDOR_WAREHOUSE)
        self.assertEqual(mo.vendor_id, self.vendor.id)

        # Contract moved to RETURNED
        self.sub.refresh_from_db()
        self.assertEqual(self.sub.status, SubscriptionStatus.RETURNED)

    def test_approve_blocks_over_deduction_beyond_deposit(self):
        self.client.post(f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/")
        self.client.post(
            f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/record/",
            {
                "condition_recorded": InspectionCondition.DAMAGED,
                "outcome": InspectionOutcome.DAMAGED,
                "damage_deduction_amount": "2500.00",
                "unpaid_rent_deduction_amount": "1000.00",
                "deposit_refund_amount": "0.00",
                "damage_notes": "Total exceed",
            },
            format="json",
        )
        ra = self.client.post(f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/approve/", {}, format="json")
        self.assertEqual(ra.status_code, 400)

    def test_non_admin_forbidden(self):
        self.client.force_authenticate(user=self.customer_user)
        self.assertEqual(self.client.get(f"/api/v1/admin/contracts/{self.sub.id}/return-inspection/").status_code, 403)


class ReturnDateAmendmentTests(APITestCase):
    """TDD suite for amending or delaying expected/actual return dates on ProductPossession."""

    def setUp(self):
        from subscriptions.models import PossessionStatus, ProductPossession

        self.PossessionStatus = PossessionStatus
        self.ProductPossession = ProductPossession

        self.admin = User.objects.create_superuser(
            username="rd_admin", password="p", phone="9600000001", email="rd@t.com"
        )
        self.customer_user = User.objects.create_user(
            username="rd_cust", password="p", phone="9600000002", role="CUSTOMER"
        )
        self.customer = Customer.objects.create(user=self.customer_user, name="Rina Das", phone="9600000002")
        self.branch, _ = Branch.objects.get_or_create(code="MAIN", defaults={"name": "Main Branch"})
        self.product = Product.objects.create(
            product_code="RD-SOFA-1",
            name="2-Seater Sofa",
            base_price=Decimal("15000.00"),
            is_active=True,
            is_rent_enabled=True,
            is_rent_ready=True,
        )
        self.sub = Subscription.objects.create(
            customer=self.customer,
            product=self.product,
            plan_type=PlanType.RENT,
            tenure_months=3,
            start_date=date.today() - timedelta(days=40),
            total_amount=Decimal("3000.00"),
            monthly_amount=Decimal("1000.00"),
            branch=self.branch,
            status=SubscriptionStatus.HANDED_OVER,
        )
        self.handover_date = date.today() - timedelta(days=30)
        self.expected_date = date.today() + timedelta(days=15)
        self.possession = ProductPossession.objects.create(
            subscription=self.sub,
            product=self.product,
            customer=self.customer,
            status=PossessionStatus.WITH_CUSTOMER,
            handover_date=self.handover_date,
            expected_return_date=self.expected_date,
        )

    def test_delay_expected_return_date_records_audit_history(self):
        self.client.force_authenticate(user=self.admin)
        new_expected = self.expected_date + timedelta(days=14)

        resp = self.client.post(
            f"/api/v1/admin/contracts/{self.sub.id}/possession/return-date/",
            {
                "expected_return_date": new_expected.isoformat(),
                "reason": "Customer requested 2-week extension due to home painting.",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.possession.refresh_from_db()
        self.assertEqual(self.possession.expected_return_date, new_expected)

        history = resp.data.get("return_date_history") or []
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["reason"], "Customer requested 2-week extension due to home painting.")
        self.assertEqual(history[0]["changes"]["expected_return_date"]["old"], self.expected_date.isoformat())
        self.assertEqual(history[0]["changes"]["expected_return_date"]["new"], new_expected.isoformat())

        get_resp = self.client.get(f"/api/v1/admin/contracts/{self.sub.id}/possession/")
        self.assertEqual(get_resp.status_code, 200)
        self.assertEqual(len(get_resp.data.get("return_date_history") or []), 1)

    def test_amend_actual_return_date_after_return_initiated(self):
        old_actual = date.today() - timedelta(days=2)
        new_actual = date.today() + timedelta(days=3)
        self.possession.status = self.PossessionStatus.UNDER_INSPECTION
        self.possession.actual_return_date = old_actual
        self.possession.return_condition_notes = "Initial pickup note"
        self.possession.save(update_fields=["status", "actual_return_date", "return_condition_notes", "updated_at"])

        self.client.force_authenticate(user=self.admin)
        resp = self.client.patch(
            f"/api/v1/admin/contracts/{self.sub.id}/possession/return-date/",
            {
                "actual_return_date": new_actual.isoformat(),
                "reason": "Van rescheduled; pickup delayed by 5 days.",
                "return_condition_notes": "Customer confirmed evening slot.",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.possession.refresh_from_db()
        self.assertEqual(self.possession.actual_return_date, new_actual)
        self.assertIn("Customer confirmed evening slot.", self.possession.return_condition_notes)
        self.assertIn("Initial pickup note", self.possession.return_condition_notes)
        self.assertEqual(resp.data["return_date_history"][0]["changes"]["actual_return_date"]["old"], old_actual.isoformat())
        self.assertEqual(resp.data["return_date_history"][0]["changes"]["actual_return_date"]["new"], new_actual.isoformat())

    def test_validation_guards_and_locked_states(self):
        self.client.force_authenticate(user=self.admin)
        url = f"/api/v1/admin/contracts/{self.sub.id}/possession/return-date/"

        # Missing reason
        r = self.client.post(url, {"expected_return_date": (self.expected_date + timedelta(days=5)).isoformat()}, format="json")
        self.assertEqual(r.status_code, 400)

        # Unchanged date
        r = self.client.post(
            url,
            {"expected_return_date": self.expected_date.isoformat(), "reason": "No change test"},
            format="json",
        )
        self.assertEqual(r.status_code, 400)

        # Earlier than handover date
        r = self.client.post(
            url,
            {"expected_return_date": (self.handover_date - timedelta(days=1)).isoformat(), "reason": "Invalid date"},
            format="json",
        )
        self.assertEqual(r.status_code, 400)

        # Cannot amend actual_return_date before return initiated
        r = self.client.post(
            url,
            {"actual_return_date": date.today().isoformat(), "reason": "Too early"},
            format="json",
        )
        self.assertEqual(r.status_code, 400)

        # Cannot amend actual_return_date once inspection is APPROVED
        self.possession.status = self.PossessionStatus.UNDER_INSPECTION
        self.possession.actual_return_date = date.today()
        self.possession.save(update_fields=["status", "actual_return_date", "updated_at"])
        RentLeaseReturnInspection.objects.create(
            subscription=self.sub,
            status="APPROVED",
            outcome=InspectionOutcome.SELLABLE,
            condition_recorded=InspectionCondition.GOOD,
        )
        r = self.client.post(
            url,
            {"actual_return_date": (date.today() + timedelta(days=2)).isoformat(), "reason": "Too late"},
            format="json",
        )
        self.assertEqual(r.status_code, 400)

        # Cannot amend anything once possession is CLOSED
        self.possession.status = self.PossessionStatus.CLOSED
        self.possession.save(update_fields=["status", "updated_at"])
        r = self.client.post(
            url,
            {"expected_return_date": (self.expected_date + timedelta(days=7)).isoformat(), "reason": "Already closed"},
            format="json",
        )
        self.assertEqual(r.status_code, 400)

    def test_role_isolation(self):
        url = f"/api/v1/admin/contracts/{self.sub.id}/possession/return-date/"
        payload = {"expected_return_date": (self.expected_date + timedelta(days=7)).isoformat(), "reason": "Delay"}

        self.assertEqual(self.client.post(url, payload, format="json").status_code, 401)

        self.client.force_authenticate(user=self.customer_user)
        self.assertEqual(self.client.post(url, payload, format="json").status_code, 403)


class DepositRefundSafetyApiTests(APITestCase):
    """TDD suite for Cash/UPI channel match, required reference_no, and idempotent deposit refunds."""

    def setUp(self):
        from accounting.models import FinanceAccountKind
        from tests.accounting.helpers import seed_bridge_ready_environment
        from tests.helpers import create_payment_collection_finance_account

        self.admin = User.objects.create_superuser(
            username="dr_admin", password="p", phone="9700000001", email="dr@t.com"
        )
        self.customer_user = User.objects.create_user(
            username="dr_cust", password="p", phone="9700000002", role="CUSTOMER"
        )
        self.customer = Customer.objects.create(user=self.customer_user, name="Suman Roy", phone="9700000002")
        self.branch, _ = Branch.objects.get_or_create(code="MAIN", defaults={"name": "Main Branch"})
        self.today = date.today()
        self.env = seed_bridge_ready_environment(self.today, performed_by=self.admin)
        self.cash_fa = create_payment_collection_finance_account(
            code="TEST-CASH-DR",
            name="Shop Cash Drawer",
            kind=FinanceAccountKind.CASH,
        )
        self.upi_fa = create_payment_collection_finance_account(
            code="TEST-UPI-DR",
            name="Store UPI Bank",
            kind=FinanceAccountKind.UPI,
        )
        self.product = Product.objects.create(
            product_code="DR-SOFA-1",
            name="3-Seater Sofa",
            base_price=Decimal("20000.00"),
            is_active=True,
            is_rent_enabled=True,
            is_rent_ready=True,
        )
        self.sub = Subscription.objects.create(
            customer=self.customer,
            product=self.product,
            plan_type=PlanType.RENT,
            tenure_months=3,
            start_date=self.today - timedelta(days=30),
            total_amount=Decimal("3000.00"),
            monthly_amount=Decimal("1000.00"),
            branch=self.branch,
            status=SubscriptionStatus.RETURNED,
        )
        RentSubscriptionProfile.objects.create(
            subscription=self.sub,
            security_deposit_percent=Decimal("25.00"),
            monthly_yield_percent=Decimal("5.00"),
            security_deposit_amount=Decimal("3000.00"),
            refundable_security_deposit=Decimal("3000.00"),
        )
        from contracts.services.rent_lease_billing_service import _deposit_reference_key
        self.deposit_demand = RentLeaseBillingDemand.objects.create(
            subscription=self.sub,
            demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
            amount=Decimal("3000.00"),
            collected_amount=Decimal("3000.00"),
            held_amount=Decimal("3000.00"),
            refundable_amount=Decimal("3000.00"),
            status=RentLeaseDemandStatus.PAID,
            due_date=self.today - timedelta(days=30),
            reference_key=_deposit_reference_key(self.sub),
        )
        self.url = "/api/v1/admin/finance/deposits/refund/"

    def test_requires_reference_no_and_finance_account(self):
        self.client.force_authenticate(user=self.admin)

        # Missing finance_account_id
        r = self.client.post(
            self.url,
            {"subscription_id": self.sub.id, "amount": "500.00", "payment_method": "CASH", "reference_no": "CASH-1"},
            format="json",
        )
        self.assertEqual(r.status_code, 400)

        # Missing reference_no
        r = self.client.post(
            self.url,
            {
                "subscription_id": self.sub.id,
                "amount": "500.00",
                "payment_method": "CASH",
                "finance_account_id": self.cash_fa.id,
                "reference_no": "   ",
            },
            format="json",
        )
        self.assertEqual(r.status_code, 400)

    def test_blocks_cash_upi_channel_mismatch(self):
        self.client.force_authenticate(user=self.admin)

        # CASH with UPI finance account
        r = self.client.post(
            self.url,
            {
                "subscription_id": self.sub.id,
                "amount": "500.00",
                "payment_method": "CASH",
                "finance_account_id": self.upi_fa.id,
                "reference_no": "CASH-MISMATCH-1",
            },
            format="json",
        )
        self.assertEqual(r.status_code, 400)

        # UPI with CASH finance account
        r = self.client.post(
            self.url,
            {
                "subscription_id": self.sub.id,
                "amount": "500.00",
                "payment_method": "UPI",
                "finance_account_id": self.cash_fa.id,
                "reference_no": "UPI-MISMATCH-1",
            },
            format="json",
        )
        self.assertEqual(r.status_code, 400)

    def test_cash_and_upi_refunds_auto_idempotent_no_duplicate(self):
        self.client.force_authenticate(user=self.admin)

        payload_cash = {
            "subscription_id": self.sub.id,
            "amount": "1000.00",
            "payment_method": "CASH",
            "finance_account_id": self.cash_fa.id,
            "payment_date": self.today.isoformat(),
            "reference_no": "CASH-SUB1-001",
        }
        r1 = self.client.post(self.url, payload_cash, format="json")
        self.assertEqual(r1.status_code, 200, r1.content)
        self.assertEqual(r1.data["refundable_amount"], "2000.00")

        # Exact replay WITHOUT explicit idempotency_key -> backend derives it from reference_no!
        r2 = self.client.post(self.url, payload_cash, format="json")
        self.assertEqual(r2.status_code, 200, r2.content)
        self.assertEqual(r2.data["refundable_amount"], "2000.00")
        self.assertEqual(r2.data["deposit_source_transaction_id"], r1.data["deposit_source_transaction_id"])

        # UPI refund succeeds with matching UPI finance account
        payload_upi = {
            "subscription_id": self.sub.id,
            "amount": "2000.00",
            "payment_method": "UPI",
            "finance_account_id": self.upi_fa.id,
            "payment_date": self.today.isoformat(),
            "reference_no": "UTR436123456789",
        }
        r3 = self.client.post(self.url, payload_upi, format="json")
        self.assertEqual(r3.status_code, 200, r3.content)
        self.assertEqual(r3.data["refundable_amount"], "0.00")

        # Only 2 DEPOSIT_REFUND transactions exist (no duplicate!)
        refund_count = RentLeaseDepositTransaction.objects.filter(
            subscription=self.sub,
            transaction_type=RentLeaseDepositTransactionType.DEPOSIT_REFUND,
        ).count()
        self.assertEqual(refund_count, 2)

        # Over-refund blocked
        r4 = self.client.post(
            self.url,
            {
                "subscription_id": self.sub.id,
                "amount": "100.00",
                "payment_method": "CASH",
                "finance_account_id": self.cash_fa.id,
                "reference_no": "CASH-OVER-1",
            },
            format="json",
        )
        self.assertEqual(r4.status_code, 400)

    def test_refund_role_isolation(self):
        payload = {
            "subscription_id": self.sub.id,
            "amount": "500.00",
            "payment_method": "CASH",
            "finance_account_id": self.cash_fa.id,
            "reference_no": "CASH-AUTH-1",
        }
        self.assertEqual(self.client.post(self.url, payload, format="json").status_code, 401)
        self.client.force_authenticate(user=self.customer_user)
        self.assertEqual(self.client.post(self.url, payload, format="json").status_code, 403)
