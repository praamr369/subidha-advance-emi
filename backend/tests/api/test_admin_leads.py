from datetime import date
from decimal import Decimal

from rest_framework import status
from rest_framework.test import APITestCase

from billing.services.billing_service import create_direct_sale
from inventory.models import InventoryItem
from subscriptions.models import AuditLog, PublicLead, PublicLeadIntent, PublicLeadStatus
from crm.services.public_lead_service import create_public_lead
from tests.helpers import (
    create_admin_user,
    create_batch,
    create_cashier_user,
    create_customer_profile,
    create_customer_user,
    create_lucky_id,
    create_product,
    create_subscription,
)


class AdminLeadApiTests(APITestCase):
    def setUp(self):
        self.admin = create_admin_user(username="lead_admin", phone="9000000801")
        self.cashier = create_cashier_user(
            username="lead_cashier",
            phone="9000000802",
        )
        self.product = create_product(
            name="Lead Product",
            product_code="LEAD-001",
        )
        self.client.force_authenticate(user=self.admin)

    def test_public_lead_submission_with_product_context_still_works(self):
        self.client.force_authenticate(user=None)

        response = self.client.post(
            "/api/v1/public/leads/",
            {
                "name": "Mina Akter",
                "phone": "9800000001",
                "city": "Dhaka",
                "product_id": self.product.id,
                "interested_product": "",
                "preferred_emi_amount": "2500.00",
                "notes": "Looking for monthly follow-up.",
            },
            format="json",
        )

        self.assertEqual(
            response.status_code,
            status.HTTP_201_CREATED,
            msg=f"Unexpected lead submission response: {response.status_code} {response.data}",
        )

        lead = PublicLead.objects.get(pk=response.data["lead_id"])
        self.assertEqual(lead.product_id, self.product.id)
        self.assertEqual(lead.status, PublicLeadStatus.NEW)
        self.assertIn(self.product.name, lead.interested_product)
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_CREATED,
            ).exists()
        )

    def test_admin_can_create_walk_in_quotation_lead_with_follow_up(self):
        response = self.client.post(
            "/api/v1/admin/leads/",
            {
                "name": "Walk-In Quotation",
                "phone": "9800000011",
                "city": "Dhaka",
                "product_id": self.product.id,
                "interested_product": "Wardrobe premium quote",
                "preferred_emi_amount": "3500.00",
                "intent": "QUOTATION",
                "source": "OFFLINE_WALK_IN",
                "notes": "Customer asked for quotation first.",
                "admin_notes": "Schedule evening callback.",
                "follow_up_required": True,
                "follow_up_on": "2026-04-20",
                "follow_up_note": "Confirm final quotation.",
                "assigned_to": self.cashier.id,
            },
            format="json",
        )

        self.assertEqual(
            response.status_code,
            status.HTTP_201_CREATED,
            msg=f"Unexpected admin lead create response: {response.status_code} {response.data}",
        )
        self.assertEqual(response.data["intent"], "QUOTATION")
        self.assertEqual(response.data["source"], "OFFLINE_WALK_IN")
        self.assertEqual(response.data["assigned_to_id"], self.cashier.id)
        self.assertEqual(response.data["follow_up_required"], True)
        self.assertEqual(response.data["follow_up_on"], "2026-04-20")

        lead = PublicLead.objects.get(pk=response.data["id"])
        self.assertEqual(lead.intent, PublicLeadIntent.QUOTATION)
        self.assertEqual(lead.source, "OFFLINE_WALK_IN")
        self.assertTrue(lead.follow_up_required)
        self.assertEqual(str(lead.follow_up_on), "2026-04-20")
        self.assertEqual(lead.assigned_to_id, self.cashier.id)
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_ASSIGNED,
            ).exists()
        )

    def test_admin_lead_list_filters_and_summary(self):
        contacted = create_public_lead(
            name="Rupa",
            phone="9800000002",
            city="Dhaka",
            interested_product="Wardrobe",
            product=self.product,
        )
        contacted.status = PublicLeadStatus.CONTACTED
        contacted.save(update_fields=["status"])

        create_public_lead(
            name="Karim",
            phone="9800000003",
            city="Chattogram",
            interested_product="Bed",
        )

        response = self.client.get(
            "/api/v1/admin/leads/?status=CONTACTED&q=9800000002"
        )

        self.assertEqual(
            response.status_code,
            status.HTTP_200_OK,
            msg=f"Unexpected lead list response: {response.status_code} {response.data}",
        )
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["summary"]["contacted"], 1)
        self.assertEqual(response.data["results"][0]["id"], contacted.id)

    def test_admin_lead_status_update_sets_contacted_timestamp_and_audit(self):
        lead = create_public_lead(
            name="Status Lead",
            phone="9800000004",
            interested_product="Sofa",
        )

        response = self.client.post(
            f"/api/v1/admin/leads/{lead.id}/status/",
            {"status": "CONTACTED"},
            format="json",
        )

        self.assertEqual(
            response.status_code,
            status.HTTP_200_OK,
            msg=f"Unexpected lead status response: {response.status_code} {response.data}",
        )

        lead.refresh_from_db()
        self.assertEqual(lead.status, PublicLeadStatus.CONTACTED)
        self.assertIsNotNone(lead.contacted_at)
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_STATUS_UPDATED,
            ).exists()
        )

    def test_admin_lead_assign_and_note_update_work(self):
        lead = create_public_lead(
            name="Ops Lead",
            phone="9800000005",
            interested_product="Dining Table",
        )

        assign_response = self.client.post(
            f"/api/v1/admin/leads/{lead.id}/assign/",
            {"assigned_to": self.cashier.id},
            format="json",
        )
        self.assertEqual(
            assign_response.status_code,
            status.HTTP_200_OK,
            msg=f"Unexpected lead assign response: {assign_response.status_code} {assign_response.data}",
        )

        note_response = self.client.post(
            f"/api/v1/admin/leads/{lead.id}/notes/",
            {"note": "Customer requested evening follow-up.", "mode": "append"},
            format="json",
        )
        self.assertEqual(
            note_response.status_code,
            status.HTTP_200_OK,
            msg=f"Unexpected lead note response: {note_response.status_code} {note_response.data}",
        )

        detail_response = self.client.get(f"/api/v1/admin/leads/{lead.id}/")
        self.assertEqual(detail_response.status_code, status.HTTP_200_OK)

        lead.refresh_from_db()
        self.assertEqual(lead.assigned_to_id, self.cashier.id)
        self.assertIn("evening follow-up", lead.admin_notes)
        self.assertEqual(detail_response.data["assigned_to_id"], self.cashier.id)
        self.assertIn("evening follow-up", detail_response.data["admin_notes"])
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_ASSIGNED,
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_NOTE_UPDATED,
            ).exists()
        )

    def test_admin_lead_status_cannot_mark_converted_without_real_linkage(self):
        lead = create_public_lead(
            name="Blocked Convert",
            phone="9800000006",
            interested_product="Wardrobe",
        )

        response = self.client.post(
            f"/api/v1/admin/leads/{lead.id}/status/",
            {"status": "CONVERTED"},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        lead.refresh_from_db()
        self.assertEqual(lead.status, PublicLeadStatus.NEW)
        self.assertIsNone(lead.converted_customer_id)
        self.assertIsNone(lead.converted_subscription_id)

    def test_admin_lead_conversion_completion_links_real_records_and_audits(self):
        lead = create_public_lead(
            name="Converted Lead",
            phone="9800000007",
            interested_product="Sofa Set",
            product=self.product,
        )
        customer_user = create_customer_user(
            username="lead_converted_customer",
            phone="9800000017",
        )
        customer = create_customer_profile(
            user=customer_user,
            name="Converted Customer",
            phone="9800000017",
        )
        batch = create_batch(batch_code="LEADCONVERT1")
        lucky_id = create_lucky_id(batch=batch, lucky_number=12)
        subscription = create_subscription(
            customer=customer,
            product=self.product,
            batch=batch,
            lucky_id=lucky_id,
        )

        response = self.client.post(
            f"/api/v1/admin/leads/{lead.id}/convert/",
            {
                "customer_id": customer.id,
                "subscription_id": subscription.id,
            },
            format="json",
        )

        self.assertEqual(
            response.status_code,
            status.HTTP_200_OK,
            msg=f"Unexpected lead conversion response: {response.status_code} {response.data}",
        )

        lead.refresh_from_db()
        self.assertEqual(lead.status, PublicLeadStatus.CONVERTED)
        self.assertEqual(lead.converted_customer_id, customer.id)
        self.assertEqual(lead.converted_subscription_id, subscription.id)
        self.assertEqual(lead.converted_by_id, self.admin.id)
        self.assertIsNotNone(lead.converted_at)
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_CUSTOMER_LINKED,
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_SUBSCRIPTION_LINKED,
            ).exists()
        )
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_CONVERTED,
            ).exists()
        )

    def test_admin_lead_conversion_can_derive_customer_from_subscription(self):
        lead = create_public_lead(
            name="Subscription Only Lead",
            phone="9800000008",
            interested_product="Bed",
            product=self.product,
        )
        customer_user = create_customer_user(
            username="lead_subscription_customer",
            phone="9800000018",
        )
        customer = create_customer_profile(
            user=customer_user,
            name="Subscription Customer",
            phone="9800000018",
        )
        batch = create_batch(batch_code="LEADCONVERT2")
        lucky_id = create_lucky_id(batch=batch, lucky_number=13)
        subscription = create_subscription(
            customer=customer,
            product=self.product,
            batch=batch,
            lucky_id=lucky_id,
        )

        response = self.client.post(
            f"/api/v1/admin/leads/{lead.id}/convert/",
            {"subscription_id": subscription.id},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        lead.refresh_from_db()
        self.assertEqual(lead.converted_customer_id, customer.id)
        self.assertEqual(lead.converted_subscription_id, subscription.id)

    def test_admin_lead_conversion_can_link_direct_sale_and_return_party_context(self):
        lead = create_public_lead(
            name="Retail Lead",
            phone="9800000009",
            interested_product="Dining Set",
            product=self.product,
        )
        customer_user = create_customer_user(
            username="lead_direct_sale_customer",
            phone="9800000019",
        )
        customer = create_customer_profile(
            user=customer_user,
            name="Retail Customer",
            phone="9800000019",
        )
        inventory_item = InventoryItem.objects.create(
            product=self.product,
            sku="LEAD-RETAIL-SKU-001",
            opening_stock_qty=Decimal("4.000"),
        )
        from tests.helpers import ensure_test_accounting_posting_prerequisites
        ensure_test_accounting_posting_prerequisites(posting_date=date(2026, 4, 10))
        direct_sale = create_direct_sale(
            payload={
                "sale_date": date(2026, 4, 10),
                "customer": customer,
                "delivery_required": False,
                "received_total": Decimal("5000.00"),
                "customer_name_snapshot": customer.name,
                "customer_phone_snapshot": customer.phone,
                "lines": [
                    {
                        "product": self.product,
                        "inventory_item": inventory_item,
                        "description": "Retail lead line",
                        "quantity": "1.000",
                        "unit_price": "5000.00",
                        "discount_amount": "0.00",
                        "taxable_value": "5000.00",
                        "gst_rate": None,
                        "cgst_amount": "0.00",
                        "sgst_amount": "0.00",
                        "igst_amount": "0.00",
                        "line_total": "5000.00",
                        "hsn_sac_code": "",
                    }
                ],
            },
            created_by=self.admin,
        )

        response = self.client.post(
            f"/api/v1/admin/leads/{lead.id}/convert/",
            {"direct_sale_id": direct_sale.id},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        lead.refresh_from_db()
        self.assertEqual(lead.status, PublicLeadStatus.CONVERTED)
        self.assertEqual(lead.converted_customer_id, customer.id)
        self.assertEqual(lead.converted_direct_sale_id, direct_sale.id)
        self.assertEqual(response.data["converted_direct_sale_id"], direct_sale.id)
        self.assertTrue(response.data["party_id"])
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="PublicLead",
                object_id=lead.id,
                action_type=AuditLog.ActionType.LEAD_DIRECT_SALE_LINKED,
            ).exists()
        )

    def test_workbench_lead_tracker_and_prepayment_endpoints_work_without_500(self):
        customer_user = create_customer_user(username="lead_cust_user", phone="9800000077")
        customer = create_customer_profile(user=customer_user, name="Lead Tracker Cust", phone="9800000077")
        batch = create_batch(batch_code="LTB2026", duration_months=12, total_slots=100)
        lucky = create_lucky_id(batch=batch, lucky_number=3)
        sub = create_subscription(
            customer=customer,
            product=self.product,
            batch=batch,
            lucky_id=lucky,
            tenure_months=12,
            monthly_amount=Decimal("1000.00"),
        )
        lead = create_public_lead(name="Lead Workbench Cust", phone="9800000077", source="PUBLIC_SITE")
        lead.converted_customer = customer
        lead.save(update_fields=["converted_customer"])

        self.client.force_authenticate(user=self.admin)

        lead_resp = self.client.get(f"/api/v1/admin/workbench/customer/{customer.id}/lead/")
        self.assertEqual(lead_resp.status_code, status.HTTP_200_OK, lead_resp.data)
        self.assertEqual(lead_resp.data["data"]["source"], "PUBLIC_SITE")

        upd_resp = self.client.post(
            f"/api/v1/admin/workbench/customer/{customer.id}/lead/{lead.id}/update/",
            {"assigned_to_id": self.cashier.id, "new_stage": "CONTACTED"},
            format="json",
        )
        self.assertEqual(upd_resp.status_code, status.HTTP_200_OK, upd_resp.data)

        tracker_resp = self.client.get(f"/api/v1/admin/lead-tracker/customer/{customer.id}/subscriptions/")
        self.assertEqual(tracker_resp.status_code, status.HTTP_200_OK, tracker_resp.data)
        self.assertEqual(len(tracker_resp.data["data"]["subscriptions"]["emi"]), 1)

        calc_resp = self.client.get(f"/api/v1/admin/subscriptions/{sub.id}/prepayment/calculate/")
        self.assertEqual(calc_resp.status_code, status.HTTP_200_OK, calc_resp.data)

        unlock_resp = self.client.post(
            f"/api/v1/admin/subscriptions/{sub.id}/prepayment/unlock-delivery/",
            {"amount": str(calc_resp.data["prepayment_required"]), "request_delivery": False},
            format="json",
        )
        self.assertEqual(unlock_resp.status_code, status.HTTP_200_OK, unlock_resp.data)
