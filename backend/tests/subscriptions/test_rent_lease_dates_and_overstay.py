"""TDD tests for Rent/Lease actual dates setup, date amendments, and per-item overstay daily yield charges from security deposit."""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from contracts.models import ContractItem
from contracts.services.rent_lease_billing_service import (
    _add_months,
    build_deposit_settlement,
    ensure_security_deposit_demand,
    generate_monthly_demands_for_subscription,
)
from contracts.services.rent_lease_contract_service import (
    create_lease_contract,
    create_rent_contract,
)
from contracts.services.rent_lease_settlement_service import build_settlement_preview
from deliveries.services.product_possession_service import record_handover
from subscriptions.models import (
    AuditLog,
    InspectionCondition,
    InspectionOutcome,
    InspectionStatus,
    PlanType,
    PossessionStatus,
    ProductPossession,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    RentLeaseDemandType,
    RentLeaseDepositTransaction,
    RentLeaseDepositTransactionType,
    RentLeaseReturnInspection,
    Subscription,
    SubscriptionStatus,
)
from tests.helpers import (
    create_admin_user,
    create_customer_profile,
    create_product,
)

User = get_user_model()


class RentLeaseDatesAndOverstayTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = create_admin_user(username="rl_dates_admin", phone="9108800001")
        self.customer = create_customer_profile(name="Dates Customer", phone="9108800002")
        self.customer_user = self.customer.user

        self.bed = create_product(
            name="Queen Bed",
            product_code="RLD-BED-01",
            base_price=Decimal("20000.00"),
        )
        type(self.bed).objects.filter(pk=self.bed.pk).update(
            is_rent_enabled=True, is_lease_enabled=True, is_emi_enabled=True
        )
        self.bed.refresh_from_db()

        self.sofa = create_product(
            name="3-Seater Sofa",
            product_code="RLD-SOFA-01",
            base_price=Decimal("30000.00"),
        )
        type(self.sofa).objects.filter(pk=self.sofa.pk).update(
            is_rent_enabled=True, is_lease_enabled=True
        )
        self.sofa.refresh_from_db()

        self.pillow = create_product(
            name="Free Pillow",
            product_code="RLD-PIL-01",
            base_price=Decimal("500.00"),
        )
        type(self.pillow).objects.filter(pk=self.pillow.pk).update(
            is_rent_enabled=True, is_lease_enabled=True
        )
        self.pillow.refresh_from_db()

    def _fund_deposit(self, sub: Subscription, amount: Decimal) -> RentLeaseBillingDemand:
        dep = ensure_security_deposit_demand(subscription=sub, performed_by=self.admin)
        type(dep).objects.filter(pk=dep.pk).update(
            amount=amount,
            collected_amount=amount,
            held_amount=amount,
            refundable_amount=amount,
            deducted_amount=Decimal("0.00"),
            status=RentLeaseDemandStatus.PAID,
        )
        dep.refresh_from_db()
        return dep

    # ── 1. Actual Dates Setup at Creation ────────────────────────────────────

    def test_rent_contract_create_persists_all_actual_dates_and_collection_due_dates(self):
        rent_start = date(2027, 1, 1)
        collection_start = date(2027, 1, 10)
        deposit_date = date(2026, 12, 28)
        handover_date = date(2027, 1, 2)
        expected_end = date(2027, 4, 15)

        self.client.force_authenticate(self.admin)
        resp = self.client.post(
            "/api/v1/admin/contracts/rent/",
            {
                "customer": self.customer.pk,
                "items": [
                    {
                        "product": self.bed.pk,
                        "quantity": 1,
                        "unit_base_price": "20000.00",
                        "monthly_yield_percent": "5.00",
                        "security_deposit_percent": "25.00",
                        "overstay_daily_yield_percent": "0.2500",
                    },
                    {
                        "product": self.sofa.pk,
                        "quantity": 1,
                        "unit_base_price": "30000.00",
                        "monthly_yield_percent": "6.00",
                        "security_deposit_percent": "20.00",
                    },
                ],
                "tenure_months": 3,
                "start_date": rent_start.isoformat(),
                "collection_start_date": collection_start.isoformat(),
                "deposit_due_date": deposit_date.isoformat(),
                "handover_date": handover_date.isoformat(),
                "expected_return_date": expected_end.isoformat(),
                "overstay_days_basis": 30,
                "security_deposit_percent": "22.00",
                "monthly_yield_percent": "5.00",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201, resp.data)
        sub = Subscription.objects.get(pk=resp.data["id"])
        profile = sub.rent_profile
        self.assertEqual(sub.start_date, rent_start)
        self.assertEqual(profile.collection_start_date, collection_start)
        self.assertEqual(profile.security_deposit_date, deposit_date)
        self.assertEqual(profile.overstay_days_basis, 30)

        possession = ProductPossession.objects.get(subscription=sub)
        self.assertEqual(possession.handover_date, handover_date)
        self.assertEqual(possession.expected_return_date, expected_end)

        # record_handover without explicit date preserves the configured handover_date
        record_handover(possession=possession, handed_over_by=self.admin)
        possession.refresh_from_db()
        self.assertEqual(possession.handover_date, handover_date)

        # Deposit demand due date matches security_deposit_date
        dep = RentLeaseBillingDemand.objects.get(
            subscription=sub, demand_type=RentLeaseDemandType.SECURITY_DEPOSIT
        )
        self.assertEqual(dep.due_date, deposit_date)

        # Monthly demands use rent_start for billing period and collection_start for due_date
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )
        demands = list(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).order_by("billing_period_start")
        )
        self.assertEqual(len(demands), 3)
        self.assertEqual(demands[0].billing_period_start, rent_start)
        self.assertEqual(demands[0].due_date, collection_start)
        self.assertEqual(demands[1].billing_period_start, _add_months(rent_start, 1))
        self.assertEqual(demands[1].due_date, _add_months(collection_start, 1))

        # Per-item overstay_daily_yield_percent saved on ContractItem
        bed_item = ContractItem.objects.get(subscription=sub, product=self.bed)
        sofa_item = ContractItem.objects.get(subscription=sub, product=self.sofa)
        self.assertEqual(bed_item.overstay_daily_yield_percent, Decimal("0.2500"))
        self.assertIsNone(sofa_item.overstay_daily_yield_percent)

        # Detail API exposes contract_dates
        detail_resp = self.client.get(f"/api/v1/admin/subscriptions/{sub.pk}/")
        self.assertEqual(detail_resp.status_code, 200)
        cd = detail_resp.data["contract_dates"]
        self.assertEqual(cd["rent_start_date"], rent_start.isoformat())
        self.assertEqual(cd["collection_start_date"], collection_start.isoformat())
        self.assertEqual(cd["security_deposit_date"], deposit_date.isoformat())
        self.assertEqual(cd["handover_date"], handover_date.isoformat())
        self.assertEqual(cd["expected_return_date"], expected_end.isoformat())

    def test_create_rejects_expected_return_before_handover(self):
        with self.assertRaises(ValidationError):
            create_rent_contract(
                customer=self.customer,
                product=self.bed,
                tenure_months=3,
                start_date=date(2027, 1, 1),
                handover_date=date(2027, 2, 10),
                expected_return_date=date(2027, 2, 1),
                security_deposit_percent=Decimal("20.00"),
                performed_by=self.admin,
            )

    def test_lease_contract_create_persists_dates_and_overstay_basis(self):
        sub = create_lease_contract(
            customer=self.customer,
            product=self.bed,
            tenure_months=6,
            start_date=date(2027, 1, 1),
            collection_start_date=date(2027, 1, 15),
            deposit_due_date=date(2026, 12, 30),
            handover_date=date(2027, 1, 3),
            expected_return_date=date(2027, 7, 3),
            overstay_days_basis=30,
            security_deposit_percent=Decimal("25.00"),
            performed_by=self.admin,
        )
        self.assertEqual(sub.lease_profile.collection_start_date, date(2027, 1, 15))
        self.assertEqual(sub.lease_profile.security_deposit_date, date(2026, 12, 30))
        self.assertEqual(sub.lease_profile.overstay_days_basis, 30)
        poss = ProductPossession.objects.get(subscription=sub)
        self.assertEqual(poss.handover_date, date(2027, 1, 3))
        self.assertEqual(poss.expected_return_date, date(2027, 7, 3))

    # ── 2. Unified Dates Amendment & Guards ──────────────────────────────────

    def test_amend_dates_shifts_uncollected_schedule_in_place_and_logs_audit(self):
        sub = create_rent_contract(
            customer=self.customer,
            product=self.bed,
            tenure_months=3,
            start_date=date(2027, 1, 1),
            collection_start_date=date(2027, 1, 1),
            deposit_due_date=date(2026, 12, 30),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )
        orig_ids = list(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            )
            .order_by("billing_period_start")
            .values_list("id", flat=True)
        )
        bed_item = ContractItem.objects.get(subscription=sub)

        self.client.force_authenticate(self.admin)
        # Same-month shift (Jan 1 -> Jan 10) + collection start Jan 15 + deposit Jan 5 + handover Jan 3 + item daily rate
        resp = self.client.patch(
            f"/api/v1/admin/contracts/{sub.pk}/dates/",
            {
                "rent_start_date": "2027-01-10",
                "collection_start_date": "2027-01-15",
                "security_deposit_date": "2027-01-05",
                "handover_date": "2027-01-03",
                "expected_return_date": "2027-04-10",
                "overstay_days_basis": 30,
                "item_overstay_rates": [
                    {
                        "contract_item_id": bed_item.pk,
                        "overstay_daily_yield_percent": "0.2000",
                    }
                ],
                "reason": "Customer shifted delivery & billing cycle by mutual agreement.",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        sub.refresh_from_db()
        sub.rent_profile.refresh_from_db()
        bed_item.refresh_from_db()
        poss = ProductPossession.objects.get(subscription=sub)

        self.assertEqual(sub.start_date, date(2027, 1, 10))
        self.assertEqual(sub.rent_profile.collection_start_date, date(2027, 1, 15))
        self.assertEqual(sub.rent_profile.security_deposit_date, date(2027, 1, 5))
        self.assertEqual(poss.handover_date, date(2027, 1, 3))
        self.assertEqual(poss.expected_return_date, date(2027, 4, 10))
        self.assertEqual(bed_item.overstay_daily_yield_percent, Decimal("0.2000"))

        # Preserves exact same demand rows (no DELETE) and shifts due_date/period properly
        demands = list(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).order_by("billing_period_start")
        )
        self.assertEqual([d.id for d in demands], orig_ids)
        self.assertEqual(demands[0].billing_period_start, date(2027, 1, 10))
        self.assertEqual(demands[0].due_date, date(2027, 1, 15))
        self.assertEqual(demands[1].due_date, date(2027, 2, 15))

        dep = RentLeaseBillingDemand.objects.get(
            subscription=sub, demand_type=RentLeaseDemandType.SECURITY_DEPOSIT
        )
        self.assertEqual(dep.due_date, date(2027, 1, 5))

        history = resp.data["date_amendment_history"]
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["event"], "RENT_LEASE_DATES_AMENDED")
        self.assertEqual(history[0]["changes"]["rent_start_date"]["new"], "2027-01-10")
        self.assertEqual(history[0]["changes"]["collection_start_date"]["new"], "2027-01-15")

    def test_amend_collection_start_preserves_collected_months_and_blocks_rent_start_move(self):
        sub = create_rent_contract(
            customer=self.customer,
            product=self.bed,
            tenure_months=3,
            start_date=date(2027, 1, 1),
            collection_start_date=date(2027, 1, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )
        demands = list(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).order_by("billing_period_start")
        )
        # Mark Month 1 as collected
        type(demands[0]).objects.filter(pk=demands[0].pk).update(
            collected_amount=demands[0].amount, status=RentLeaseDemandStatus.PAID
        )

        self.client.force_authenticate(self.admin)
        # Moving rent_start_date must be refused once money is collected
        bad_resp = self.client.patch(
            f"/api/v1/admin/contracts/{sub.pk}/dates/",
            {"rent_start_date": "2027-01-15", "reason": "Try moving paid schedule"},
            format="json",
        )
        self.assertEqual(bad_resp.status_code, 400)

        # Moving collection_start_date shifts ONLY uncollected future months (Month 2 & 3)
        ok_resp = self.client.patch(
            f"/api/v1/admin/contracts/{sub.pk}/dates/",
            {"collection_start_date": "2027-01-12", "reason": "Customer salary date is 12th"},
            format="json",
        )
        self.assertEqual(ok_resp.status_code, 200, ok_resp.data)
        demands[0].refresh_from_db()
        demands[1].refresh_from_db()
        demands[2].refresh_from_db()
        self.assertEqual(demands[0].due_date, date(2027, 1, 1))  # untouched (PAID)
        self.assertEqual(demands[1].due_date, date(2027, 2, 12))
        self.assertEqual(demands[2].due_date, date(2027, 3, 12))

    def test_dates_and_overstay_enforce_reason_role_and_status_guards(self):
        sub = create_rent_contract(
            customer=self.customer,
            product=self.bed,
            tenure_months=3,
            start_date=date(2027, 1, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        # Anonymous -> 401
        self.assertEqual(self.client.get(f"/api/v1/admin/contracts/{sub.pk}/dates/").status_code, 401)
        self.assertEqual(self.client.get(f"/api/v1/admin/contracts/{sub.pk}/overstay/").status_code, 401)

        # Customer -> 403
        self.client.force_authenticate(self.customer_user)
        self.assertEqual(self.client.get(f"/api/v1/admin/contracts/{sub.pk}/dates/").status_code, 403)
        self.assertEqual(self.client.get(f"/api/v1/admin/contracts/{sub.pk}/overstay/").status_code, 403)

        # Admin without reason -> 400
        self.client.force_authenticate(self.admin)
        no_reason = self.client.patch(
            f"/api/v1/admin/contracts/{sub.pk}/dates/",
            {"expected_return_date": "2027-04-20"},
            format="json",
        )
        self.assertEqual(no_reason.status_code, 400)

        # actual_return_date blocked after APPROVED inspection
        RentLeaseReturnInspection.objects.create(
            subscription=sub,
            status=InspectionStatus.APPROVED,
            condition_recorded=InspectionCondition.GOOD,
            outcome=InspectionOutcome.SELLABLE,
        )
        approved_resp = self.client.patch(
            f"/api/v1/admin/contracts/{sub.pk}/dates/",
            {"actual_return_date": "2027-04-10", "reason": "Try post-approval edit"},
            format="json",
        )
        self.assertEqual(approved_resp.status_code, 400)

    # ── 3. Per-Item Overstay Daily Yield Charge from Security Deposit ────────

    def test_overstay_zero_when_on_time_and_exact_per_item_math_when_overdue(self):
        sub = create_rent_contract(
            customer=self.customer,
            items=[
                {
                    "product": self.bed.pk,
                    "quantity": 1,
                    "unit_base_price": "20000.00",
                    "monthly_yield_percent": "5.00",
                    "security_deposit_percent": "25.00",
                },
                {
                    "product": self.sofa.pk,
                    "quantity": 1,
                    "unit_base_price": "30000.00",
                    "monthly_yield_percent": "6.00",
                    "security_deposit_percent": "25.00",
                },
                {
                    "product": self.pillow.pk,
                    "quantity": 2,
                    "unit_base_price": "0.00",
                    "monthly_yield_percent": "5.00",
                    "security_deposit_percent": "0.00",
                    "is_accessory": True,
                    "charge_mode": "FREE",
                },
            ],
            tenure_months=1,
            start_date=date(2027, 1, 1),
            expected_return_date=date(2027, 1, 31),
            security_deposit_percent=Decimal("25.00"),
            performed_by=self.admin,
        )
        self._fund_deposit(sub, Decimal("12500.00"))

        self.client.force_authenticate(self.admin)

        # On time -> 0 days, 0.00 charge
        on_time = self.client.get(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/?as_of_date=2027-01-31"
        )
        self.assertEqual(on_time.status_code, 200, on_time.data)
        self.assertEqual(on_time.data["overstay_days"], 0)
        self.assertEqual(on_time.data["gross_overstay_amount"], "0.00")
        self.assertFalse(on_time.data["can_charge"])

        # Exact 30 days -> Bed 1000.00 + Sofa 1800.00 + Free Pillow 0.00 = 2800.00 (no rounding drift!)
        full_month = self.client.get(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/?as_of_date=2027-03-02"
        )
        self.assertEqual(full_month.status_code, 200, full_month.data)
        self.assertEqual(full_month.data["overstay_days"], 30)
        self.assertEqual(full_month.data["gross_overstay_amount"], "2800.00")
        by_prod = {it["product_id"]: it for it in full_month.data["items"]}
        self.assertEqual(by_prod[self.bed.pk]["overstay_amount"], "1000.00")
        self.assertEqual(by_prod[self.sofa.pk]["overstay_amount"], "1800.00")
        self.assertEqual(by_prod[self.pillow.pk]["overstay_amount"], "0.00")

        # 6 days -> Bed (20000*5%*6/30=200.00) + Sofa (30000*6%*6/30=360.00) = 560.00
        six_days = self.client.get(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/?as_of_date=2027-02-06"
        )
        self.assertEqual(six_days.data["overstay_days"], 6)
        self.assertEqual(six_days.data["gross_overstay_amount"], "560.00")
        self.assertTrue(six_days.data["can_charge"])

        # Charge 6 days from security deposit (with idempotency key)
        charge1 = self.client.post(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/",
            {
                "as_of_date": "2027-02-06",
                "idempotency_key": "OVS-TEST-KEY-1",
                "reason": "6-day holdover past Jan 31",
            },
            format="json",
        )
        self.assertEqual(charge1.status_code, 200, charge1.data)
        self.assertTrue(charge1.data["created"])
        self.assertEqual(charge1.data["deducted_amount"], "560.00")
        self.assertEqual(charge1.data["deposit_after"]["refundable_amount"], "11940.00")

        # Replay with same idempotency_key -> no double charge
        replay = self.client.post(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/",
            {
                "as_of_date": "2027-02-06",
                "idempotency_key": "OVS-TEST-KEY-1",
            },
            format="json",
        )
        self.assertEqual(replay.status_code, 200)
        self.assertFalse(replay.data["created"])

        # Incremental charge through day 10 (gross 933.33, already charged 560.00, net 373.33)
        # Bed: 1000 * 10 / 30 = 333.33; Sofa: 1800 * 10 / 30 = 600.00; Total = 933.33
        charge2 = self.client.post(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/",
            {"as_of_date": "2027-02-10"},
            format="json",
        )
        self.assertEqual(charge2.status_code, 200, charge2.data)
        self.assertTrue(charge2.data["created"])
        self.assertEqual(charge2.data["deducted_amount"], "373.33")
        self.assertEqual(charge2.data["deposit_after"]["deducted_amount"], "933.33")
        self.assertEqual(charge2.data["deposit_after"]["refundable_amount"], "11566.67")

        # Deposit statement includes OVERSTAY_CHARGE entries clearly typed
        stmt = build_deposit_settlement(sub)
        overstay_lines = [d for d in stmt["deductions"] if d.get("type") == "OVERSTAY_CHARGE"]
        self.assertEqual(len(overstay_lines), 2)

        # Calling again on day 10 with nothing left -> 400
        dup = self.client.post(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/",
            {"as_of_date": "2027-02-10"},
            format="json",
        )
        self.assertEqual(dup.status_code, 400)

        # Verify accounting bridge result was returned cleanly (DEFERRED when bridge not enabled)
        self.assertIn(charge1.data["bridge_result"]["status"], {"DEFERRED", "POSTED", "ALREADY_POSTED", "BLOCKED"})

        # Verify settlement preview exposes overstay info
        settle_prev = build_settlement_preview(sub)
        self.assertIn("overstay", settle_prev)
        self.assertEqual(settle_prev["overstay"]["already_charged_amount"], "933.33")

    def test_overstay_custom_daily_yield_override_and_deposit_shortfall_cap(self):
        sub = create_rent_contract(
            customer=self.customer,
            product=self.bed,
            tenure_months=1,
            start_date=date(2027, 1, 1),
            expected_return_date=date(2027, 1, 31),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        # Small deposit of 300.00
        self._fund_deposit(sub, Decimal("300.00"))
        bed_item = ContractItem.objects.get(subscription=sub)

        self.client.force_authenticate(self.admin)
        # Custom daily yield 0.5000% of 20,000 = 100.00/day -> 5 days = 500.00 > 300.00 deposit
        preview = self.client.post(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/",
            {
                "as_of_date": "2027-02-05",
                "item_rate_overrides": [
                    {"contract_item_id": bed_item.pk, "overstay_daily_yield_percent": "0.5000"}
                ],
                "charge_amount": "400.00",  # exceeds 300.00 refundable deposit -> must fail!
            },
            format="json",
        )
        self.assertEqual(preview.status_code, 400)

        # Auto-cap deducts 300.00 and surfaces 200.00 customer shortfall
        capped = self.client.post(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/",
            {
                "as_of_date": "2027-02-05",
                "item_rate_overrides": [
                    {"contract_item_id": bed_item.pk, "overstay_daily_yield_percent": "0.5000"}
                ],
            },
            format="json",
        )
        self.assertEqual(capped.status_code, 200, capped.data)
        self.assertEqual(capped.data["deducted_amount"], "300.00")
        self.assertEqual(capped.data["shortfall_amount"], "200.00")
        self.assertEqual(capped.data["deposit_after"]["refundable_amount"], "0.00")

        tx = RentLeaseDepositTransaction.objects.get(
            subscription=sub,
            transaction_type=RentLeaseDepositTransactionType.OVERSTAY_CHARGE,
        )
        self.assertEqual(tx.metadata["gross_overstay_amount"], "500.00")
        self.assertEqual(tx.metadata["shortfall_amount"], "200.00")

    def test_overstay_handles_partial_item_return_quantity(self):
        sub = create_rent_contract(
            customer=self.customer,
            items=[
                {
                    "product": self.bed.pk,
                    "quantity": 2,
                    "unit_base_price": "20000.00",
                    "monthly_yield_percent": "5.00",
                    "security_deposit_percent": "20.00",
                }
            ],
            tenure_months=1,
            start_date=date(2027, 1, 1),
            expected_return_date=date(2027, 1, 31),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        self._fund_deposit(sub, Decimal("8000.00"))
        bed_item = ContractItem.objects.get(subscription=sub)
        # 1 unit returned on Feb 3 (3 days overstay = 100.00), 1 unit still out on Feb 6 (6 days = 200.00)
        bed_item.returned_quantity = 1
        bed_item.returned_at = timezone.make_aware(
            timezone.datetime(2027, 2, 3, 12, 0, 0)
        )
        bed_item.save(update_fields=["returned_quantity", "returned_at"])

        self.client.force_authenticate(self.admin)
        resp = self.client.get(
            f"/api/v1/admin/contracts/{sub.pk}/overstay/?as_of_date=2027-02-06"
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["gross_overstay_amount"], "300.00")
        item_row = resp.data["items"][0]
        self.assertEqual(item_row["returned_quantity"], 1)
        self.assertEqual(item_row["billable_quantity"], 1)
        self.assertEqual(item_row["overstay_amount"], "300.00")

    # ── 4. Complete Contract Terms, Policies, Dates & Daily Rates in Contract ─

    def test_contract_terms_bundle_and_default_snapshot_include_all_dates_policies_and_rates(self):
        from contracts.services.rent_lease_contract_service import (
            build_rent_lease_contract_terms_bundle,
        )

        sub = create_rent_contract(
            customer=self.customer,
            items=[
                {
                    "product": self.bed.pk,
                    "quantity": 1,
                    "unit_base_price": "20000.00",
                    "monthly_yield_percent": "5.00",
                    "security_deposit_percent": "25.00",
                    "overstay_daily_yield_percent": "0.2500",
                },
                {
                    "product": self.sofa.pk,
                    "quantity": 1,
                    "unit_base_price": "30000.00",
                    "monthly_yield_percent": "6.00",
                    "security_deposit_percent": "20.00",
                },
            ],
            tenure_months=3,
            start_date=date(2027, 1, 1),
            collection_start_date=date(2027, 1, 10),
            deposit_due_date=date(2026, 12, 28),
            handover_date=date(2027, 1, 2),
            expected_return_date=date(2027, 4, 15),
            overstay_days_basis=30,
            security_deposit_percent=Decimal("22.00"),
            performed_by=self.admin,
        )

        # Default snapshot persisted on profile contains every key date & policy
        snapshot_text = sub.rent_profile.contract_terms_snapshot
        self.assertIn("2027-01-01", snapshot_text)
        self.assertIn("2027-01-10", snapshot_text)
        self.assertIn("2026-12-28", snapshot_text)
        self.assertIn("2027-01-02", snapshot_text)
        self.assertIn("2027-04-15", snapshot_text)
        self.assertIn("Overstay", snapshot_text)
        self.assertIn("Minimum 1-month", snapshot_text)
        self.assertIn("Date Amendment", snapshot_text)
        self.assertIn("security deposit", snapshot_text.lower())

        bundle = build_rent_lease_contract_terms_bundle(sub)
        self.assertEqual(bundle["dates"]["rent_start_date"], "2027-01-01")
        self.assertEqual(bundle["dates"]["collection_start_date"], "2027-01-10")
        self.assertEqual(bundle["dates"]["security_deposit_date"], "2026-12-28")
        self.assertEqual(bundle["dates"]["handover_date"], "2027-01-02")
        self.assertEqual(bundle["dates"]["expected_return_date"], "2027-04-15")
        self.assertEqual(bundle["policy"]["overstay_days_basis"], 30)
        self.assertIn("damage_grades", bundle["policy"])
        self.assertEqual(len(bundle["items"]), 2)
        self.assertEqual(bundle["items"][0]["effective_daily_yield_percent"], "0.2500")
        self.assertEqual(bundle["items"][1]["daily_rate_line"], "60.00")
        self.assertGreaterEqual(len(bundle["clauses"]), 6)

        # Detail API exposes contract_terms_bundle cleanly
        self.client.force_authenticate(self.admin)
        detail = self.client.get(f"/api/v1/admin/subscriptions/{sub.pk}/")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.data["contract_terms_bundle"]["dates"]["collection_start_date"], "2027-01-10")
        self.assertEqual(detail.data["contract_terms_bundle"]["policy"]["overstay_days_basis"], 30)

    def test_rent_and_lease_pdfs_embed_all_dates_policies_and_overstay_daily_rates(self):
        from contracts.services.contract_pdf_service import generate_contract_pdf_for_subscription
        from contracts.services.document_pdf_service import (
            render_lease_contract_pdf,
            render_rent_contract_pdf,
        )
        from contracts.services.rent_lease_billing_service import (
            amend_rent_lease_contract_dates,
            charge_overstay_from_security_deposit,
        )

        rent_sub = create_rent_contract(
            customer=self.customer,
            product=self.bed,
            tenure_months=1,
            start_date=date(2027, 1, 1),
            collection_start_date=date(2027, 1, 10),
            deposit_due_date=date(2026, 12, 28),
            handover_date=date(2027, 1, 2),
            expected_return_date=date(2027, 1, 31),
            overstay_days_basis=30,
            security_deposit_percent=Decimal("25.00"),
            performed_by=self.admin,
        )
        self._fund_deposit(rent_sub, Decimal("5000.00"))
        amend_rent_lease_contract_dates(
            subscription=rent_sub,
            performed_by=self.admin,
            collection_start_date="2027-01-12",
            reason="Salary cycle alignment",
        )
        charge_overstay_from_security_deposit(
            subscription=rent_sub,
            performed_by=self.admin,
            as_of_date="2027-02-06",
            reason="6-day holdover",
        )

        rent_pdf = render_rent_contract_pdf(contract=rent_sub.rent_profile).decode("latin-1", errors="ignore")
        for expected in (
            "2027-01-01",
            "2027-01-12",
            "2026-12-28",
            "2027-01-02",
            "2027-01-31",
            "OVERSTAY",
            "SECURITY DEPOSIT",
            "DATE AMENDMENT",
            "200.00",
            "Salary cycle alignment",
            "Minimum 1-month",
        ):
            self.assertIn(expected.lower(), rent_pdf.lower(), f"Missing '{expected}' in rent PDF")

        # Saved contract PDF snapshot also includes all dates, policies & daily yield rate
        doc = generate_contract_pdf_for_subscription(subscription=rent_sub, performed_by=self.admin)
        doc.file.open("rb")
        try:
            saved_pdf = doc.file.read().decode("latin-1", errors="ignore")
        finally:
            doc.file.close()
        for expected in ("2027-01-01", "2027-01-12", "2026-12-28", "2027-01-02", "2027-01-31", "overstay", "minimum 1-month"):
            self.assertIn(expected.lower(), saved_pdf.lower(), f"Missing '{expected}' in saved contract PDF")

        # Lease contract PDF parity
        lease_sub = create_lease_contract(
            customer=self.customer,
            product=self.sofa,
            tenure_months=6,
            start_date=date(2027, 2, 1),
            collection_start_date=date(2027, 2, 15),
            deposit_due_date=date(2027, 1, 25),
            handover_date=date(2027, 2, 3),
            expected_return_date=date(2027, 8, 3),
            overstay_days_basis=30,
            security_deposit_percent=Decimal("25.00"),
            performed_by=self.admin,
        )
        lease_pdf = render_lease_contract_pdf(contract=lease_sub.lease_profile).decode("latin-1", errors="ignore")
        for expected in ("2027-02-01", "2027-02-15", "2027-01-25", "2027-02-03", "2027-08-03", "overstay", "security deposit"):
            self.assertIn(expected.lower(), lease_pdf.lower(), f"Missing '{expected}' in lease PDF")

    def test_closing_contract_settlement_pdf_and_email_include_all_deductions_with_reasons_and_shortfall(self):
        from django.core import mail
        from contracts.services.document_pdf_service import render_rent_contract_pdf
        from contracts.services.rent_lease_billing_service import (
            charge_overstay_from_security_deposit,
            record_damage_deduction,
        )
        from contracts.services.rent_lease_contract_service import (
            build_rent_lease_contract_terms_bundle,
        )
        from subscriptions.models_email_smtp_settings import EmailSMTPSettings

        sub = create_rent_contract(
            customer=self.customer,
            product=self.bed,
            tenure_months=1,
            start_date=date(2027, 1, 1),
            expected_return_date=date(2027, 1, 31),
            security_deposit_percent=Decimal("25.00"),
            performed_by=self.admin,
        )
        self._fund_deposit(sub, Decimal("1000.00"))

        # Record BOTH a damage deduction and an overstay charge with explicit reasons
        record_damage_deduction(
            subscription=sub,
            amount=Decimal("250.00"),
            reason="Leg scratch repair polish",
            performed_by=self.admin,
        )
        charge_overstay_from_security_deposit(
            subscription=sub,
            performed_by=self.admin,
            as_of_date="2027-02-06",
            reason="6-day late return holdover",
        )

        bundle = build_rent_lease_contract_terms_bundle(sub)
        ds = bundle["deposit_settlement"]
        self.assertIsNotNone(ds)
        reasons = [d["reason"] for d in ds["deductions"]]
        types = {d["type"] for d in ds["deductions"]}
        self.assertIn("DEDUCTION", types)
        self.assertIn("OVERSTAY_CHARGE", types)
        self.assertTrue(any("Leg scratch repair polish" in r for r in reasons), reasons)
        self.assertTrue(any("6-day late return holdover" in r for r in reasons), reasons)
        self.assertEqual(ds["deducted"], "450.00")
        self.assertEqual(ds["refund_due"], "550.00")

        # Settlement preview surfaces closing identity + shortfall math from backend
        prev = build_settlement_preview(sub)
        self.assertEqual(prev["contract_number"], sub.subscription_number)
        self.assertEqual(prev["plan_type"], "RENT")
        self.assertIn("net_uncharged_overstay", prev)
        self.assertIn("total_charges_due", prev)
        self.assertIn("projected_refund_after_overstay", prev)
        self.assertIn("customer_shortfall", prev)
        self.assertIn("customer_email", prev)

        # Contract PDF embeds ALL deductions with their exact reasons and refund due
        pdf_txt = render_rent_contract_pdf(contract=sub.rent_profile).decode("latin-1", errors="ignore")
        for expected in (
            "Leg scratch repair polish",
            "6-day late return holdover",
            "450.00",
            "550.00",
            "DEDUCTION",
            "OVERSTAY CHARGE",
        ):
            self.assertIn(expected.lower(), pdf_txt.lower(), f"Missing '{expected}' in closing PDF")

        # Hybrid Gmail email includes all deposit deductions + reasons in text & HTML
        EmailSMTPSettings.objects.all().delete()
        s = EmailSMTPSettings(
            smtp_host="smtp.gmail.com",
            smtp_port=587,
            use_tls=True,
            use_ssl=False,
            smtp_username="store@gmail.com",
            from_email="store@gmail.com",
            from_name="Subidha Furniture",
            is_enabled=True,
            is_active=True,
        )
        s.set_app_password("abcd efgh ijkl mnop")
        s.save()
        mail.outbox.clear()

        self.client.force_authenticate(self.admin)
        res = self.client.post(
            "/api/v1/reminders/whatsapp/send-email/",
            {
                "email": "closing.cust@gmail.com",
                "subscription": sub.pk,
                "event_type": "CONTRACT_ACTIVATED",
                "ref": sub.subscription_number,
                "text": "Closing contract statement attached.",
                "attach_pdf": True,
                "include_schedule": True,
            },
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(len(mail.outbox), 1)
        sent = mail.outbox[0]
        html_alt = next(b for b, ct in sent.alternatives if ct == "text/html")
        for expected in ("Leg scratch repair polish", "6-day late return holdover", "550.00"):
            self.assertIn(expected, sent.body)
            self.assertIn(expected, html_alt)
