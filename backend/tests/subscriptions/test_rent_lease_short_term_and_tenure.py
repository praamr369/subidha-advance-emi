"""Tests for short-time rent (min 1 month) and post-activation tenure extend/shorten."""
from datetime import date, timedelta
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounting.models import (
    AccountingPeriod,
    AccountingPeriodStatus,
    DocumentSequence,
    FinancialYear,
)
from contracts.services.rent_lease_billing_service import (
    _add_months,
    ensure_security_deposit_demand,
    generate_monthly_demands_for_subscription,
)
from contracts.services.rent_lease_collection_workflow_service import collect_rent_lease_monthly_demand
from contracts.services.rent_lease_contract_service import create_rent_contract
from contracts.services.rent_lease_settlement_service import (
    build_settlement_preview,
    settle_rent_lease_contract,
)
from deliveries.services.product_possession_service import initiate_return, record_handover
from deliveries.services.return_inspection_service import (
    approve_inspection,
    create_return_inspection,
    record_inspection,
)
from subscriptions.models import (
    ContractAmendment,
    InspectionCondition,
    InspectionOutcome,
    ProductPossession,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    RentLeaseDemandType,
    Subscription,
    SubscriptionStatus,
)
from subscriptions.services.subscription_financial_service import build_subscription_financial_snapshot
from tests.helpers import (
    create_admin_user,
    create_customer_profile,
    create_payment_collection_finance_account,
    create_product,
    ensure_test_collection_purpose_mapping,
)


class RentLeaseShortTermAndTenureTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = create_admin_user(username="short_tenure_admin", phone="9105200001")
        self.customer = create_customer_profile(name="Short Tenure Customer", phone="9105200002")
        self.product = create_product(
            name="Short Tenure Bed",
            product_code="ST-BED-01",
            base_price=Decimal("20000.00"),
        )
        type(self.product).objects.filter(pk=self.product.pk).update(is_rent_enabled=True)
        self.product.refresh_from_db()

        self.cash = create_payment_collection_finance_account(
            code="ST-CASH",
            name="Short Tenure Cash Desk",
            kind="CASH",
        )
        ensure_test_collection_purpose_mapping(finance_account=self.cash)
        today = timezone.localdate()
        fy_start_year = today.year if today.month >= 4 else today.year - 1
        fy = FinancialYear.objects.create(
            code=f"FY{fy_start_year}-{str(fy_start_year + 1)[-2:]}",
            name=f"FY {fy_start_year}-{str(fy_start_year + 1)[-2:]}",
            start_date=date(fy_start_year, 4, 1),
            end_date=date(fy_start_year + 1, 3, 31),
            is_active=True,
        )
        month_start = today.replace(day=1)
        next_month = (month_start + timedelta(days=32)).replace(day=1)
        month_end = next_month - timedelta(days=1)
        AccountingPeriod.objects.create(
            code=f"{fy.code}-{today:%b}".upper(),
            label=today.strftime("%B %Y"),
            name=today.strftime("%B %Y"),
            financial_year=fy,
            start_date=month_start,
            end_date=month_end,
            status=AccountingPeriodStatus.OPEN,
        )
        DocumentSequence.objects.create(
            series_code=f"JE-{fy.code}",
            document_type="JOURNAL_ENTRY",
            financial_year=f"{fy_start_year}-{str(fy_start_year + 1)[-2:]}",
            financial_year_ref=fy,
            prefix="JE",
            pattern="JE/{FY}/{number}",
            next_number=1,
        )

    def _create_rent(self, *, tenure_months: int, start_date=None):
        sub = create_rent_contract(
            customer=self.customer,
            product=self.product,
            tenure_months=tenure_months,
            start_date=start_date or timezone.localdate(),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        dep = ensure_security_deposit_demand(subscription=sub, performed_by=self.admin)
        dep_amt = Decimal("4000.00")
        type(dep).objects.filter(pk=dep.pk).update(
            amount=dep_amt,
            collected_amount=dep_amt,
            held_amount=dep_amt,
            refundable_amount=dep_amt,
            status=RentLeaseDemandStatus.PAID,
        )
        return sub

    def test_short_term_two_day_return_requires_full_month_one_rent_without_delivery_row(self):
        today = timezone.localdate()
        sub = self._create_rent(tenure_months=6, start_date=today - timedelta(days=1))
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )
        possession = ProductPossession.objects.get(subscription=sub)
        record_handover(
            possession=possession,
            handed_over_by=self.admin,
            handover_date=today - timedelta(days=1),
        )
        initiate_return(
            possession=possession,
            performed_by=self.admin,
            actual_return_date=today,
        )
        insp = create_return_inspection(subscription=sub, performed_by=self.admin)
        record_inspection(
            inspection=insp,
            inspected_by=self.admin,
            condition=InspectionCondition.GOOD,
            outcome=InspectionOutcome.SELLABLE,
            inspection_date=today,
            deposit_refund_amount=Decimal("4000.00"),
        )
        approve_inspection(inspection=insp, approved_by=self.admin)

        # Month 1 stays active; Months 2-6 are cancelled.
        demands = list(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).order_by("billing_period_start")
        )
        self.assertEqual(len(demands), 6)
        self.assertNotEqual(demands[0].status, RentLeaseDemandStatus.CANCELLED)
        for later in demands[1:]:
            self.assertEqual(later.status, RentLeaseDemandStatus.CANCELLED)

        preview = build_settlement_preview(sub)
        self.assertTrue(preview["goods_went_out"])
        self.assertTrue(preview["minimum_one_month_applied"])
        self.assertEqual(preview["rental_days_used"], 2)
        self.assertEqual(preview["unpaid_rent_amount"], "1000.00")
        self.assertTrue(preview["unpaid_rent_months"][0]["is_first_month"])

        # Cannot close without collecting Month 1 rent.
        with self.assertRaises(ValidationError):
            settle_rent_lease_contract(
                subscription_id=sub.pk,
                action="CLOSE",
                performed_by=self.admin,
                finance_account_id=self.cash.pk,
            )

        # Collect full Month 1 rent, then close cleanly.
        collect_rent_lease_monthly_demand(
            subscription=sub,
            amount=Decimal("1000.00"),
            performed_by=self.admin,
            finance_account_id=self.cash.pk,
            payment_method="CASH",
            payment_date=today,
            reference_no="RENT-M1-2DAY",
        )
        result = settle_rent_lease_contract(
            subscription_id=sub.pk,
            action="CLOSE",
            performed_by=self.admin,
            finance_account_id=self.cash.pk,
        )
        self.assertEqual(result["status"], SubscriptionStatus.CLOSED)
        snapshot = build_subscription_financial_snapshot(Subscription.objects.get(pk=sub.pk))
        self.assertEqual(snapshot["outstanding_amount"], "0.00")

    def test_future_start_date_one_day_handover_still_charges_month_one(self):
        today = timezone.localdate()
        sub = self._create_rent(tenure_months=3, start_date=today + timedelta(days=5))
        # Before handover, future start date created 0 monthly demands.
        self.assertEqual(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).count(),
            0,
        )
        possession = ProductPossession.objects.get(subscription=sub)
        record_handover(possession=possession, handed_over_by=self.admin, handover_date=today)
        # Handover immediately ensures Month 1 exists.
        self.assertEqual(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).count(),
            1,
        )
        initiate_return(possession=possession, performed_by=self.admin, actual_return_date=today)
        insp = create_return_inspection(subscription=sub, performed_by=self.admin)
        record_inspection(
            inspection=insp,
            inspected_by=self.admin,
            condition=InspectionCondition.GOOD,
            outcome=InspectionOutcome.SELLABLE,
            inspection_date=today,
            deposit_refund_amount=Decimal("4000.00"),
        )
        approve_inspection(inspection=insp, approved_by=self.admin)

        month1 = RentLeaseBillingDemand.objects.get(
            subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
        )
        self.assertNotEqual(month1.status, RentLeaseDemandStatus.CANCELLED)
        preview = build_settlement_preview(sub)
        self.assertEqual(preview["unpaid_rent_amount"], "1000.00")

    def test_shorten_12_month_contract_to_6_months_and_extend_6_to_12_months(self):
        today = timezone.localdate()
        sub = self._create_rent(tenure_months=12, start_date=today)
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )

        # 1. Shorten 12 -> 6 months via LEASE_TERM_CHANGE API
        shorten = ContractAmendment.objects.create(
            contract_type="RENT_LEASE",
            rent_lease_contract=sub,
            customer=self.customer,
            requested_by=self.admin,
            requested_role="CUSTOMER",
            amendment_type="LEASE_TERM_CHANGE",
            reason="Customer shortening 12m rent to 6m",
            requested_values={"new_tenure_months": 6},
        )
        self.client.force_authenticate(self.admin)
        preview_res = self.client.get(f"/api/v1/admin/contract-amendments/{shorten.id}/rent-lease-preview/")
        self.assertEqual(preview_res.status_code, 200, preview_res.data)
        self.assertTrue(preview_res.data["execution_supported"])
        self.assertEqual(preview_res.data["tenure_change_direction"], "SHORTEN")
        self.assertEqual(preview_res.data["requested_tenure_months"], 6)
        self.assertEqual(preview_res.data["demands_to_cancel_count"], 6)

        self.client.post(
            f"/api/v1/admin/contract-amendments/{shorten.id}/approve/",
            {"approved_values": {"new_tenure_months": 6}},
            format="json",
        )
        impl_res = self.client.post(f"/api/v1/admin/contract-amendments/{shorten.id}/implement/")
        self.assertEqual(impl_res.status_code, 200, impl_res.data)

        sub.refresh_from_db()
        self.assertEqual(sub.tenure_months, 6)
        self.assertEqual(sub.total_amount, Decimal("6000.00"))
        possession = ProductPossession.objects.get(subscription=sub)
        self.assertEqual(possession.expected_return_date, _add_months(today, 6))

        active_demands = RentLeaseBillingDemand.objects.filter(
            subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
        ).exclude(status=RentLeaseDemandStatus.CANCELLED)
        self.assertEqual(active_demands.count(), 6)

        # 2. Extend 6 -> +3 months (= 9) and +9 months (= 18) via TENURE_EXTENSION API
        extend = ContractAmendment.objects.create(
            contract_type="RENT_LEASE",
            rent_lease_contract=sub,
            customer=self.customer,
            requested_by=self.admin,
            requested_role="CUSTOMER",
            amendment_type="TENURE_EXTENSION",
            reason="Customer extending by 6 more months",
            requested_values={"requested_tenure_extension_months": 6},
        )
        ext_preview = self.client.get(f"/api/v1/admin/contract-amendments/{extend.id}/rent-lease-preview/")
        self.assertEqual(ext_preview.status_code, 200, ext_preview.data)
        self.assertTrue(ext_preview.data["execution_supported"])
        self.assertEqual(ext_preview.data["tenure_change_direction"], "EXTEND")
        self.assertEqual(ext_preview.data["requested_tenure_months"], 12)

        self.client.post(
            f"/api/v1/admin/contract-amendments/{extend.id}/approve/",
            {"approved_values": {"requested_tenure_extension_months": 6}},
            format="json",
        )
        ext_impl = self.client.post(f"/api/v1/admin/contract-amendments/{extend.id}/implement/")
        self.assertEqual(ext_impl.status_code, 200, ext_impl.data)

        sub.refresh_from_db()
        self.assertEqual(sub.tenure_months, 12)
        self.assertEqual(sub.total_amount, Decimal("12000.00"))
        possession.refresh_from_db()
        self.assertEqual(possession.expected_return_date, _add_months(today, 12))
        reactivated_demands = RentLeaseBillingDemand.objects.filter(
            subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
        ).exclude(status=RentLeaseDemandStatus.CANCELLED)
        self.assertEqual(reactivated_demands.count(), 12)

    def test_cannot_shorten_below_one_month_or_below_paid_months(self):
        today = timezone.localdate()
        sub = self._create_rent(tenure_months=12, start_date=today - timedelta(days=200))
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )
        # Collect 7 months of rent
        for _ in range(7):
            collect_rent_lease_monthly_demand(
                subscription=sub,
                amount=Decimal("1000.00"),
                performed_by=self.admin,
                finance_account_id=self.cash.pk,
                payment_method="CASH",
                payment_date=today,
            )

        self.client.force_authenticate(self.admin)

        # Shortening to 0 months is blocked (minimum 1 month)
        zero_amend = ContractAmendment.objects.create(
            contract_type="RENT_LEASE",
            rent_lease_contract=sub,
            customer=self.customer,
            requested_by=self.admin,
            requested_role="CUSTOMER",
            amendment_type="LEASE_TERM_CHANGE",
            reason="Try 0 months",
            requested_values={"new_tenure_months": 0},
        )
        res_zero = self.client.get(f"/api/v1/admin/contract-amendments/{zero_amend.id}/rent-lease-preview/")
        self.assertEqual(res_zero.status_code, 200)
        self.assertFalse(res_zero.data["execution_supported"])
        self.assertTrue(any("at least 1 month" in b for b in res_zero.data["blocker_reasons"]))

        # Shortening to 6 months when 7 months are paid is blocked
        paid_amend = ContractAmendment.objects.create(
            contract_type="RENT_LEASE",
            rent_lease_contract=sub,
            customer=self.customer,
            requested_by=self.admin,
            requested_role="CUSTOMER",
            amendment_type="LEASE_TERM_CHANGE",
            reason="Try 6 months",
            requested_values={"new_tenure_months": 6},
        )
        res_paid = self.client.get(f"/api/v1/admin/contract-amendments/{paid_amend.id}/rent-lease-preview/")
        self.assertEqual(res_paid.status_code, 200)
        self.assertFalse(res_paid.data["execution_supported"])
        self.assertTrue(any("already have collected rent" in b for b in res_paid.data["blocker_reasons"]))

    def test_delivery_flow_same_day_return_blocks_cancel_and_requires_month_one_rent(self):
        """Delivery -> DELIVERED -> RETURNED without Record Handover still tracks possession & charges Month 1."""
        from contracts.services.rent_lease_contract_service import create_lease_contract
        from deliveries.services.delivery_service import (
            create_subscription_delivery,
            mark_subscription_delivery_delivered,
            mark_subscription_delivery_returned,
            request_subscription_delivery_return,
            transition_subscription_delivery_status,
        )
        from subscriptions.models import DeliveryStatus, PossessionStatus

        today = timezone.localdate()
        lease_prod = create_product(
            name="Lease Table", product_code="ST-LEASE-01", base_price=Decimal("20000.00")
        )
        type(lease_prod).objects.filter(pk=lease_prod.pk).update(is_lease_enabled=True)
        lease_prod.refresh_from_db()

        sub = create_lease_contract(
            customer=self.customer,
            product=lease_prod,
            tenure_months=6,
            start_date=today + timedelta(days=3),  # future start date
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        dep = ensure_security_deposit_demand(subscription=sub, performed_by=self.admin)
        type(dep).objects.filter(pk=dep.pk).update(
            amount=Decimal("4000.00"),
            collected_amount=Decimal("4000.00"),
            held_amount=Decimal("4000.00"),
            refundable_amount=Decimal("4000.00"),
            status=RentLeaseDemandStatus.PAID,
        )

        delivery = create_subscription_delivery(
            subscription=sub,
            performed_by=self.admin,
            delivery_reference="DEL-1DAY-TEST",
            scheduled_date=today,
            receiver_name="Test Receiver",
            receiver_phone="9105200002",
        )
        transition_subscription_delivery_status(delivery=delivery, next_status=DeliveryStatus.SCHEDULED, performed_by=self.admin)
        transition_subscription_delivery_status(delivery=delivery, next_status=DeliveryStatus.DISPATCHED, performed_by=self.admin)
        transition_subscription_delivery_status(delivery=delivery, next_status=DeliveryStatus.OUT_FOR_DELIVERY, performed_by=self.admin)
        mark_subscription_delivery_delivered(delivery=delivery, performed_by=self.admin)

        sub.refresh_from_db()
        possession = ProductPossession.objects.get(subscription=sub)
        self.assertEqual(sub.status, SubscriptionStatus.HANDED_OVER)
        self.assertEqual(possession.status, PossessionStatus.WITH_CUSTOMER)

        # Return via delivery on same day without clicking Initiate Return on Possession
        request_subscription_delivery_return(delivery=delivery, performed_by=self.admin)
        mark_subscription_delivery_returned(delivery=delivery, performed_by=self.admin)

        # Cannot CANCEL directly when goods went out & came back without inspection
        Subscription.objects.filter(pk=sub.pk).update(status=SubscriptionStatus.ACTIVE)
        sub.refresh_from_db()
        blocked_preview = build_settlement_preview(sub)
        self.assertEqual(blocked_preview["allowed_actions"], [])
        self.assertTrue(blocked_preview["blockers"])

        # Approving return inspection transitions ACTIVE -> RETURNED & preserves Month 1
        insp = create_return_inspection(subscription=sub, performed_by=self.admin)
        record_inspection(
            inspection=insp,
            inspected_by=self.admin,
            condition=InspectionCondition.GOOD,
            outcome=InspectionOutcome.SELLABLE,
            inspection_date=today,
            deposit_refund_amount=Decimal("4000.00"),
        )
        approve_inspection(inspection=insp, approved_by=self.admin)

        sub.refresh_from_db()
        self.assertEqual(sub.status, SubscriptionStatus.RETURNED)
        preview = build_settlement_preview(sub)
        self.assertIn("CLOSE", preview["allowed_actions"])
        self.assertEqual(preview["unpaid_rent_amount"], "1000.00")

        # Partial payment (400 of 1000) still blocks closing
        collect_rent_lease_monthly_demand(
            subscription=sub,
            amount=Decimal("400.00"),
            performed_by=self.admin,
            finance_account_id=self.cash.pk,
            payment_method="CASH",
            payment_date=today,
            reference_no="LEASE-PARTIAL-400",
        )
        with self.assertRaises(ValidationError):
            settle_rent_lease_contract(
                subscription_id=sub.pk,
                action="CLOSE",
                performed_by=self.admin,
                finance_account_id=self.cash.pk,
            )

        # Collecting remaining 600 allows closing cleanly
        collect_rent_lease_monthly_demand(
            subscription=sub,
            amount=Decimal("600.00"),
            performed_by=self.admin,
            finance_account_id=self.cash.pk,
            payment_method="CASH",
            payment_date=today,
            reference_no="LEASE-BAL-600",
        )
        res = settle_rent_lease_contract(
            subscription_id=sub.pk,
            action="CLOSE",
            performed_by=self.admin,
            finance_account_id=self.cash.pk,
        )
        self.assertEqual(res["status"], SubscriptionStatus.CLOSED)
        self.assertEqual(build_subscription_financial_snapshot(Subscription.objects.get(pk=sub.pk))["outstanding_amount"], "0.00")

    def test_sudden_close_at_month_6_of_12_month_contract_and_adversarial_tenure_inputs(self):
        today = timezone.localdate()
        sub = self._create_rent(tenure_months=12, start_date=today - timedelta(days=155))
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )
        # Collect 6 months
        for i in range(6):
            collect_rent_lease_monthly_demand(
                subscription=sub,
                amount=Decimal("1000.00"),
                performed_by=self.admin,
                finance_account_id=self.cash.pk,
                payment_method="CASH",
                payment_date=today,
                reference_no=f"M6-COLL-{i+1}",
            )

        self.client.force_authenticate(self.admin)

        # Adversarial inputs must be blocked cleanly
        bad_payloads = [
            ("TENURE_EXTENSION", {"requested_tenure_extension_months": -3}, "greater than zero"),
            ("TENURE_EXTENSION", {"new_tenure_months": 6}, "use 'lease_term_change'"),
            ("LEASE_TERM_CHANGE", {"new_tenure_months": "3.5"}, "whole number"),
            ("LEASE_TERM_CHANGE", {"new_tenure_months": True}, "whole number"),
            ("LEASE_TERM_CHANGE", {"new_tenure_months": 121}, "cannot exceed 120"),
            ("LEASE_TERM_CHANGE", {"new_tenure_months": 12}, "already the current"),
            ("LEASE_TERM_CHANGE", {}, "specify"),
        ]
        for am_type, payload, expected_err in bad_payloads:
            with self.subTest(am_type=am_type, payload=payload):
                am = ContractAmendment.objects.create(
                    contract_type="RENT_LEASE",
                    rent_lease_contract=sub,
                    customer=self.customer,
                    requested_by=self.admin,
                    requested_role="CUSTOMER",
                    amendment_type=am_type,
                    reason="Adversarial check",
                    requested_values=payload,
                )
                prev = self.client.get(f"/api/v1/admin/contract-amendments/{am.id}/rent-lease-preview/")
                self.assertEqual(prev.status_code, 200)
                self.assertFalse(prev.data["execution_supported"])
                self.assertTrue(
                    any(expected_err in b.lower() for b in prev.data["blocker_reasons"]),
                    prev.data["blocker_reasons"],
                )

        # Cannot execute an approved extension once contract enters RETURN_PENDING
        ext = ContractAmendment.objects.create(
            contract_type="RENT_LEASE",
            rent_lease_contract=sub,
            customer=self.customer,
            requested_by=self.admin,
            requested_role="CUSTOMER",
            amendment_type="TENURE_EXTENSION",
            reason="Extend before return",
            status="APPROVED",
            approved_by=self.admin,
            requested_values={"requested_tenure_extension_months": 3},
            approved_values={"requested_tenure_extension_months": 3},
        )
        possession = ProductPossession.objects.get(subscription=sub)
        record_handover(possession=possession, handed_over_by=self.admin, handover_date=today - timedelta(days=155))
        initiate_return(possession=possession, performed_by=self.admin, actual_return_date=today)
        sub.refresh_from_db()
        self.assertEqual(sub.status, SubscriptionStatus.RETURN_PENDING)

        blocked_impl = self.client.post(f"/api/v1/admin/contract-amendments/{ext.id}/implement/")
        self.assertEqual(blocked_impl.status_code, 400)

        # Complete return at Month 6 -> Months 7-12 auto-cancel, deposit refunds, contract closes
        insp = create_return_inspection(subscription=sub, performed_by=self.admin)
        record_inspection(
            inspection=insp,
            inspected_by=self.admin,
            condition=InspectionCondition.GOOD,
            outcome=InspectionOutcome.SELLABLE,
            inspection_date=today,
            deposit_refund_amount=Decimal("4000.00"),
        )
        approve_inspection(inspection=insp, approved_by=self.admin)
        settle_res = settle_rent_lease_contract(
            subscription_id=sub.pk,
            action="CLOSE",
            performed_by=self.admin,
            finance_account_id=self.cash.pk,
        )
        self.assertEqual(settle_res["status"], SubscriptionStatus.CLOSED)
        self.assertEqual(settle_res["deposit_refunded"], "4000.00")
        self.assertEqual(build_subscription_financial_snapshot(Subscription.objects.get(pk=sub.pk))["outstanding_amount"], "0.00")

    def test_shorten_to_one_month_then_reextend_multiple_slabs_3_6_9_12(self):
        today = timezone.localdate()
        sub = self._create_rent(tenure_months=6, start_date=today)
        generate_monthly_demands_for_subscription(
            subscription=sub, generate_full_schedule=True, performed_by=self.admin
        )
        self.client.force_authenticate(self.admin)

        # Shorten 6 -> 1 month
        s_am = ContractAmendment.objects.create(
            contract_type="RENT_LEASE",
            rent_lease_contract=sub,
            customer=self.customer,
            requested_by=self.admin,
            requested_role="CUSTOMER",
            amendment_type="LEASE_TERM_CHANGE",
            reason="Shorten to 1 month",
            status="APPROVED",
            approved_by=self.admin,
            requested_values={"new_tenure_months": 1},
            approved_values={"new_tenure_months": 1},
        )
        self.assertEqual(self.client.post(f"/api/v1/admin/contract-amendments/{s_am.id}/implement/").status_code, 200)
        self.assertEqual(
            RentLeaseBillingDemand.objects.filter(
                subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).exclude(status=RentLeaseDemandStatus.CANCELLED).count(),
            1,
        )

        # Re-extend 1 -> +3 (=4), +6 (=10), +9 (=19), +12 (=31)
        expected = 1
        for add_months in (3, 6, 9, 12):
            expected += add_months
            am = ContractAmendment.objects.create(
                contract_type="RENT_LEASE",
                rent_lease_contract=sub,
                customer=self.customer,
                requested_by=self.admin,
                requested_role="CUSTOMER",
                amendment_type="TENURE_EXTENSION",
                reason=f"Extend by {add_months} months",
                status="APPROVED",
                approved_by=self.admin,
                requested_values={"requested_tenure_extension_months": add_months},
                approved_values={"requested_tenure_extension_months": add_months},
            )
            res = self.client.post(f"/api/v1/admin/contract-amendments/{am.id}/implement/")
            self.assertEqual(res.status_code, 200, res.data)
            sub.refresh_from_db()
            self.assertEqual(sub.tenure_months, expected)
            self.assertEqual(
                RentLeaseBillingDemand.objects.filter(
                    subscription=sub, demand_type=RentLeaseDemandType.RENT_MONTHLY
                ).exclude(status=RentLeaseDemandStatus.CANCELLED).count(),
                expected,
            )
