"""Customer-facing warranty endpoints.

These pages have existed since July 2026 and every request 404'd — the routes
were never written. The admin warranty surface existed all along; only the
customer half was missing.

Coverage dates are the substance here: a warranty that starts on the wrong date
either denies a customer cover they paid for, or grants cover the business
never sold.
"""
from datetime import date, timedelta
from unittest.mock import patch
from decimal import Decimal

from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from deliveries.models import Delivery, DeliveryStatus
from service_desk.models import WarrantyClaim, WarrantyExtendedPlan
from service_desk.services.warranty_coverage_service import _add_months, build_coverage
from tests.helpers import (
    create_batch,
    create_customer_profile,
    create_customer_user,
    create_lucky_id,
    create_product,
    create_subscription,
)


class WarrantyTestCase(APITestCase):
    def setUp(self):
        self.user = create_customer_user(username="warr_user", phone="9000007001")
        self.customer = create_customer_profile(
            user=self.user, name="Warranty Customer", phone="9000007001"
        )
        self.other_user = create_customer_user(username="warr_other", phone="9000007002")
        self.other_customer = create_customer_profile(
            user=self.other_user, name="Other Customer", phone="9000007002"
        )
        self.product = create_product(
            name="Warranty Sofa", product_code="TP-WARR", base_price=Decimal("20000.00")
        )
        self.product.warranty_enabled = True
        self.product.warranty_months_manufacturing = 12
        self.product.warranty_months_structural = 24
        self.product.warranty_months_extended_max = 24
        self.product.extended_warranty_cost_percentage = Decimal("5.00")
        self.product.save()
        self.batch = create_batch()
        self.client.force_authenticate(user=self.user)

    def _subscription(self, customer=None, lucky_number=1):
        customer = customer or self.customer
        return create_subscription(
            customer=customer,
            product=self.product,
            batch=self.batch,
            lucky_id=create_lucky_id(batch=self.batch, lucky_number=lucky_number),
        )

    def _deliver(self, subscription, delivered_on: date):
        return Delivery.objects.create(
            subscription=subscription,
            status=DeliveryStatus.DELIVERED,
            scheduled_date=delivered_on,
            delivered_date=delivered_on,
        )


class AddMonthsTests(APITestCase):
    """Month arithmetic decides when cover ends, so it is pinned directly."""

    def test_clamps_to_end_of_shorter_month(self):
        self.assertEqual(_add_months(date(2026, 8, 31), 6), date(2027, 2, 28))

    def test_handles_leap_february(self):
        self.assertEqual(_add_months(date(2027, 8, 31), 6), date(2028, 2, 29))

    def test_same_day_next_year(self):
        self.assertEqual(_add_months(date(2026, 1, 15), 12), date(2027, 1, 15))

    def test_zero_months_is_the_start_date(self):
        self.assertEqual(_add_months(date(2026, 5, 10), 0), date(2026, 5, 10))


class WarrantyCheckTests(WarrantyTestCase):
    def test_coverage_runs_from_delivery_not_signup(self):
        """An advance-EMI customer may pay for months before delivery.

        Starting the clock at signup would silently eat the cover they bought.
        """
        subscription = self._subscription()
        delivered = timezone.localdate() - timedelta(days=30)
        self._deliver(subscription, delivered)

        response = self.client.get(reverse("warranty-check", args=[self.product.id]))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["purchase_date"], delivered.isoformat())
        self.assertEqual(response.data["coverage_basis"], "DELIVERED")
        self.assertEqual(
            response.data["manufacturing_expiry"], _add_months(delivered, 12).isoformat()
        )
        self.assertTrue(response.data["is_manufacturing_active"])

    def test_undelivered_product_reports_no_started_cover(self):
        self._subscription()

        response = self.client.get(reverse("warranty-check", args=[self.product.id]))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsNone(response.data["purchase_date"])
        self.assertEqual(response.data["coverage_basis"], "AWAITING_DELIVERY")
        self.assertFalse(response.data["is_manufacturing_active"])

    def test_expired_manufacturing_but_active_structural(self):
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate() - timedelta(days=400))

        response = self.client.get(reverse("warranty-check", args=[self.product.id]))

        self.assertFalse(response.data["is_manufacturing_active"])
        self.assertTrue(response.data["is_structural_active"])

    def test_disabled_warranty_is_never_active(self):
        self.product.warranty_enabled = False
        self.product.save()
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate())

        response = self.client.get(reverse("warranty-check", args=[self.product.id]))

        self.assertFalse(response.data["warranty_enabled"])
        self.assertFalse(response.data["is_manufacturing_active"])
        self.assertFalse(response.data["is_structural_active"])

    def test_expiry_day_itself_is_still_covered(self):
        """The boundary decides whether a last-day claim is honoured.

        Asserted at service level with fixed dates rather than through the API
        with today's date: deriving "exactly 12 months ago" from today has no
        valid answer on 29 February, which would make this fail once every four
        years for reasons unrelated to the rule being tested.
        """
        subscription = self._subscription()
        delivered = date(2026, 3, 15)
        self._deliver(subscription, delivered)
        expiry = _add_months(delivered, 12)

        for today, expected_active in (
            (expiry - timedelta(days=1), True),
            (expiry, True),  # the boundary: last day is still covered
            (expiry + timedelta(days=1), False),
        ):
            with self.subTest(today=today):
                with patch(
                    "service_desk.services.warranty_coverage_service.timezone.localdate",
                    return_value=today,
                ):
                    coverage = build_coverage(
                        product=self.product, subscription=subscription
                    )

                self.assertEqual(coverage.manufacturing_expiry, expiry)
                self.assertEqual(coverage.is_manufacturing_active, expected_active)

    def test_product_the_customer_does_not_own_is_404(self):
        # create_product defaults product_code to "TP-001", so a second product
        # needs an explicit code or it collides with the one in setUp.
        other_product = create_product(
            name="Not Mine", product_code="TP-NOTMINE", base_price=Decimal("500.00")
        )

        response = self.client.get(reverse("warranty-check", args=[other_product.id]))

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_another_customers_subscription_does_not_grant_coverage(self):
        self._subscription(customer=self.other_customer, lucky_number=9)

        response = self.client.get(reverse("warranty-check", args=[self.product.id]))

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)


class WarrantyClaimTests(WarrantyTestCase):
    def test_filing_creates_a_claim_and_its_service_case(self):
        """WarrantyClaim.service_case is a non-null OneToOne."""
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate() - timedelta(days=10))

        response = self.client.post(
            reverse("warranty-claim-create"),
            {
                "subscription_id": subscription.id,
                "defect_description": "Frame joint has split.",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        claim = WarrantyClaim.objects.get(pk=response.data["id"])
        self.assertIsNotNone(claim.service_case)
        self.assertEqual(claim.claim_status, "SUBMITTED")
        self.assertTrue(claim.is_in_warranty)
        self.assertEqual(claim.defect_classification, "UNVERIFIED")

    def test_out_of_warranty_claim_is_recorded_not_refused(self):
        """The customer is entitled to a decision and a record.

        is_in_warranty carries the honest answer for staff to assess.
        """
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate() - timedelta(days=1200))

        response = self.client.post(
            reverse("warranty-claim-create"),
            {"subscription_id": subscription.id, "defect_description": "Fabric torn."},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertFalse(response.data["is_in_warranty"])

    def test_claim_before_delivery_is_rejected(self):
        subscription = self._subscription()

        response = self.client.post(
            reverse("warranty-claim-create"),
            {"subscription_id": subscription.id, "defect_description": "Broken."},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["coverage_basis"], "AWAITING_DELIVERY")

    def test_cannot_claim_against_another_customers_subscription(self):
        theirs = self._subscription(customer=self.other_customer, lucky_number=9)
        self._deliver(theirs, timezone.localdate())

        response = self.client.post(
            reverse("warranty-claim-create"),
            {"subscription_id": theirs.id, "defect_description": "Mine, honest."},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(WarrantyClaim.objects.count(), 0)

    def test_description_is_required(self):
        subscription = self._subscription()

        response = self.client.post(
            reverse("warranty-claim-create"),
            {"subscription_id": subscription.id, "defect_description": "   "},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_claim_status_is_scoped_to_the_owner(self):
        theirs_sub = self._subscription(customer=self.other_customer, lucky_number=9)
        self._deliver(theirs_sub, timezone.localdate())
        self.client.force_authenticate(user=self.other_user)
        created = self.client.post(
            reverse("warranty-claim-create"),
            {"subscription_id": theirs_sub.id, "defect_description": "Theirs."},
            format="json",
        )
        claim_id = created.data["id"]

        self.client.force_authenticate(user=self.user)
        response = self.client.get(reverse("warranty-claim-status", args=[claim_id]))

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_service_history_lists_only_my_claims(self):
        mine = self._subscription()
        self._deliver(mine, timezone.localdate())
        self.client.post(
            reverse("warranty-claim-create"),
            {"subscription_id": mine.id, "defect_description": "Mine."},
            format="json",
        )

        response = self.client.get(reverse("warranty-service-history"))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)


class ExtendedWarrantyTests(WarrantyTestCase):
    def test_plans_are_offered_up_to_the_configured_maximum(self):
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate())

        response = self.client.get(
            reverse("warranty-extended-plans", args=[self.product.id])
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        months = [p["plan_duration_months"] for p in response.data["plans"]]
        self.assertEqual(months, [12, 24])  # 36 exceeds the 24-month max

    def test_extended_cover_starts_when_the_base_warranty_ends(self):
        """Otherwise the customer pays for months they already have."""
        subscription = self._subscription()
        delivered = timezone.localdate()
        self._deliver(subscription, delivered)

        response = self.client.post(
            reverse("warranty-enroll-extended"),
            {"subscription_id": subscription.id, "plan_duration_months": 12},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        expected_start = _add_months(delivered, 12)
        self.assertEqual(response.data["coverage_start_date"], expected_start.isoformat())
        self.assertEqual(
            response.data["coverage_end_date"], _add_months(expected_start, 12).isoformat()
        )

    def test_enrolment_is_pending_payment_not_active_cover(self):
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate())

        response = self.client.post(
            reverse("warranty-enroll-extended"),
            {"subscription_id": subscription.id, "plan_duration_months": 12},
            format="json",
        )

        self.assertEqual(response.data["payment_status"], "PENDING")

    def test_duration_above_the_maximum_is_rejected(self):
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate())

        response = self.client.post(
            reverse("warranty-enroll-extended"),
            {"subscription_id": subscription.id, "plan_duration_months": 60},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(WarrantyExtendedPlan.objects.count(), 0)

    def test_double_enrolment_is_rejected(self):
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate())
        payload = {"subscription_id": subscription.id, "plan_duration_months": 12}
        self.client.post(reverse("warranty-enroll-extended"), payload, format="json")

        response = self.client.post(
            reverse("warranty-enroll-extended"), payload, format="json"
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(WarrantyExtendedPlan.objects.count(), 1)

    def test_cannot_enrol_before_delivery(self):
        subscription = self._subscription()

        response = self.client.post(
            reverse("warranty-enroll-extended"),
            {"subscription_id": subscription.id, "plan_duration_months": 12},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_product_without_extended_cover_offers_nothing(self):
        self.product.warranty_months_extended_max = 0
        self.product.save()
        subscription = self._subscription()
        self._deliver(subscription, timezone.localdate())

        response = self.client.get(
            reverse("warranty-extended-plans", args=[self.product.id])
        )

        self.assertFalse(response.data["available"])
        self.assertEqual(response.data["plans"], [])


class WarrantyAuthTests(APITestCase):
    def test_anonymous_access_is_refused(self):
        response = self.client.get(reverse("warranty-service-history"))
        self.assertIn(
            response.status_code,
            (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN),
        )

    def test_user_without_a_customer_profile_gets_404(self):
        from tests.helpers import create_admin_user

        self.client.force_authenticate(
            user=create_admin_user(username="warr_admin", phone="9000007009")
        )

        response = self.client.get(reverse("warranty-service-history"))

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)


class MultiProductWarrantyAndServiceTests(WarrantyTestCase):
    """Multi-item RENT/LEASE ContractItem and DirectSaleLine warranty & service tests."""

    def setUp(self):
        super().setUp()
        from billing.models import DirectSale, DirectSaleLine
        from contracts.models import ContractItem, Subscription
        from subscriptions.models import PlanType

        self.product.is_rent_enabled = True
        self.product.save()

        self.second_product = create_product(
            name="Teak Wardrobe", product_code="TP-WARD", base_price=Decimal("32000.00")
        )
        self.second_product.warranty_enabled = True
        self.second_product.warranty_months_manufacturing = 18
        self.second_product.warranty_months_structural = 36
        self.second_product.warranty_months_extended_max = 24
        self.second_product.extended_warranty_cost_percentage = Decimal("4.00")
        self.second_product.is_rent_enabled = True
        self.second_product.save()

        self.unrelated_product = create_product(
            name="Unrelated Table", product_code="TP-UNREL", base_price=Decimal("9000.00")
        )

        self.rent_sub = Subscription.objects.create(
            customer=self.customer,
            product=self.product,
            plan_type=PlanType.RENT,
            tenure_months=12,
            monthly_amount=Decimal("2600.00"),
            total_amount=Decimal("31200.00"),
            start_date=timezone.localdate() - timedelta(days=40),
            status="ACTIVE",
        )
        ContractItem.objects.create(
            subscription=self.rent_sub,
            product=self.product,
            quantity=1,
            unit_base_price=Decimal("20000.00"),
            total_base_price=Decimal("20000.00"),
            monthly_amount=Decimal("1000.00"),
        )
        ContractItem.objects.create(
            subscription=self.rent_sub,
            product=self.second_product,
            quantity=2,
            unit_base_price=Decimal("32000.00"),
            total_base_price=Decimal("64000.00"),
            monthly_amount=Decimal("1600.00"),
        )
        self._deliver(self.rent_sub, timezone.localdate() - timedelta(days=30))

        from billing.models import DirectSale, DirectSaleLine
        from accounting.services.document_sequence_service import DocumentType
        from tests.helpers import create_admin_user, ensure_document_numbering_profile_for_date

        sale_date = timezone.localdate() - timedelta(days=20)
        ds_series = ensure_document_numbering_profile_for_date(
            DocumentType.DIRECT_SALE,
            sale_date,
            performed_by=create_admin_user(username="warr_multi_admin", phone="9000007099"),
        )
        self.sale = DirectSale.objects.create(
            sale_no="DS-MULTI-001",
            customer=self.customer,
            sale_date=sale_date,
            financial_year=ds_series.financial_year,
            doc_series=ds_series,
            status="DELIVERED",
            grand_total=Decimal("52000.00"),
            received_total=Decimal("52000.00"),
            balance_total=Decimal("0.00"),
        )
        DirectSaleLine.objects.create(
            direct_sale=self.sale,
            product=self.product,
            description="Warranty Sofa",
            quantity=1,
            unit_price=Decimal("20000.00"),
            taxable_value=Decimal("20000.00"),
            line_total=Decimal("20000.00"),
        )
        DirectSaleLine.objects.create(
            direct_sale=self.sale,
            product=self.second_product,
            description="Teak Wardrobe",
            quantity=1,
            unit_price=Decimal("32000.00"),
            taxable_value=Decimal("32000.00"),
            line_total=Decimal("32000.00"),
        )

    def test_check_warranty_for_second_contract_item(self):
        url = f"{reverse('warranty-check', args=[self.second_product.id])}?subscription_id={self.rent_sub.id}"
        res = self.client.get(url)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["product_id"], self.second_product.id)
        self.assertEqual(res.data["manufacturing_months"], 18)
        self.assertEqual(res.data["source_type"], "SUBSCRIPTION")
        self.assertEqual(res.data["subscription_id"], self.rent_sub.id)
        self.assertTrue(res.data["is_manufacturing_active"])

    def test_check_warranty_for_direct_sale_line_item(self):
        url = f"{reverse('warranty-check', args=[self.second_product.id])}?direct_sale_id={self.sale.id}"
        res = self.client.get(url)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["product_id"], self.second_product.id)
        self.assertEqual(res.data["coverage_basis"], "DIRECT_SALE")
        self.assertEqual(res.data["source_type"], "DIRECT_SALE")
        self.assertEqual(res.data["direct_sale_id"], self.sale.id)
        self.assertEqual(res.data["purchase_date"], self.sale.sale_date.isoformat())

    def test_claim_targets_selected_contract_item_and_rejects_unrelated_product(self):
        ok_res = self.client.post(
            reverse("warranty-claim-create"),
            {
                "subscription_id": self.rent_sub.id,
                "product_id": self.second_product.id,
                "defect_description": "Wardrobe hinge broken",
            },
            format="json",
        )
        self.assertEqual(ok_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(ok_res.data["product_id"], self.second_product.id)
        claim = WarrantyClaim.objects.get(pk=ok_res.data["id"])
        self.assertEqual(claim.product_id, self.second_product.id)
        self.assertEqual(claim.service_case.product_id, self.second_product.id)

        bad_res = self.client.post(
            reverse("warranty-claim-create"),
            {
                "subscription_id": self.rent_sub.id,
                "product_id": self.unrelated_product.id,
                "defect_description": "Not in contract",
            },
            format="json",
        )
        self.assertEqual(bad_res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_extended_warranty_independent_per_contract_item(self):
        r1 = self.client.post(
            reverse("warranty-enroll-extended"),
            {
                "subscription_id": self.rent_sub.id,
                "product_id": self.product.id,
                "plan_duration_months": 12,
            },
            format="json",
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED)
        r2 = self.client.post(
            reverse("warranty-enroll-extended"),
            {
                "subscription_id": self.rent_sub.id,
                "product_id": self.second_product.id,
                "plan_duration_months": 12,
            },
            format="json",
        )
        self.assertEqual(r2.status_code, status.HTTP_201_CREATED)

    def test_service_request_accepts_direct_sale_and_validates_product(self):
        res = self.client.post(
            reverse("warranty-service-requests"),
            {
                "service_mode": "OUT_OF_WARRANTY_PAID",
                "service_category": "POLISH",
                "direct_sale_id": self.sale.id,
                "product_id": self.second_product.id,
                "issue_title": "Polish teak wardrobe doors",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data["direct_sale_id"], self.sale.id)
        self.assertEqual(res.data["direct_sale_no"], "DS-MULTI-001")
        self.assertEqual(res.data["product_id"], self.second_product.id)
        self.assertEqual(res.data["invoice_number_input"], "DS-MULTI-001")

        bad = self.client.post(
            reverse("warranty-service-requests"),
            {
                "service_mode": "OUT_OF_WARRANTY_PAID",
                "service_category": "REPAIR",
                "direct_sale_id": self.sale.id,
                "product_id": self.unrelated_product.id,
                "issue_title": "Mismatch product",
            },
            format="json",
        )
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)

    def test_idor_blocked_for_other_customers_direct_sale(self):
        self.client.force_authenticate(user=self.other_user)
        res = self.client.get(
            f"{reverse('warranty-check', args=[self.second_product.id])}?direct_sale_id={self.sale.id}"
        )
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
        res2 = self.client.post(
            reverse("warranty-service-requests"),
            {
                "service_mode": "OUT_OF_WARRANTY_PAID",
                "service_category": "REPAIR",
                "direct_sale_id": self.sale.id,
                "product_id": self.second_product.id,
                "issue_title": "Unauthorized",
            },
            format="json",
        )
        self.assertEqual(res2.status_code, status.HTTP_404_NOT_FOUND)
