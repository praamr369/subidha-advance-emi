from datetime import date
from decimal import Decimal

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import (
    ChartOfAccount,
    ChartOfAccountType,
    FinanceAccount,
    FinanceAccountKind,
    JournalEntryStatus,
)
from inventory.models import (
    InventoryItem,
    InventoryItemType,
    ServiceCatalogItem,
    ServiceType,
    StockLedger,
    StockLocation,
    StockMovementType,
)
from inventory.services.stock_movement_service import post_movement
from service_desk.models import (
    ServicePaymentStatus,
    ServiceTechnician,
    ServiceTechnicianRole,
    ServiceWarrantyMode,
    ServiceWarrantyRequest,
    ServiceWarrantyRequestStatus,
    WarrantyBillVerificationStatus,
)
from service_desk.services.service_warranty_service import (
    assign_technician_to_request,
    create_service_warranty_request,
    settle_and_post_service_ledger,
    transition_service_warranty_status,
    update_services_and_materials,
    verify_warranty_bill,
)
from tests.helpers import (
    create_admin_user,
    create_customer_profile,
    create_customer_user,
    create_product,
    ensure_test_accounting_posting_prerequisites,
    ensure_test_collection_purpose_mapping,
)


def _fake_pdf_upload(name: str = "warranty_bill.pdf") -> SimpleUploadedFile:
    return SimpleUploadedFile(name, b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", content_type="application/pdf")


def _fake_png_upload(name: str = "bill_photo.png") -> SimpleUploadedFile:
    return SimpleUploadedFile(
        name,
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR",
        content_type="image/png",
    )


class ServiceWarrantyWorkflowServiceTests(TestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="srv_warr_admin", phone="9400001001")
        ensure_test_accounting_posting_prerequisites(
            reference_date=date(2026, 4, 16), performed_by=self.admin
        )
        self.customer_user = create_customer_user(username="srv_warr_cust", phone="9400001002")
        self.customer = create_customer_profile(
            user=self.customer_user, name="Registered Buyer", phone="9400001002"
        )
        self.cash_chart = ChartOfAccount.objects.create(
            code="SRV-CASH-TEST",
            name="Service Test Cash",
            account_type=ChartOfAccountType.ASSET,
        )
        self.cash_account = FinanceAccount.objects.create(
            name="Service Counter Cash",
            kind=FinanceAccountKind.CASH,
            chart_account=self.cash_chart,
            opening_balance=Decimal("0.00"),
        )
        ensure_test_collection_purpose_mapping(finance_account=self.cash_account)

        self.location = StockLocation.objects.create(code="SRV-WH", name="Workshop Store")
        self.raw_product = create_product(
            name="Melamine Polish Can 1L",
            product_code="RM-POL-01",
            base_price=Decimal("300.00"),
        )
        self.raw_material = InventoryItem.objects.create(
            product=self.raw_product,
            sku="RM-POL-01",
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            unit_of_measure="LTR",
            default_stock_location=self.location,
            standard_unit_cost=Decimal("200.00"),
        )
        post_movement(
            inventory_item=self.raw_material,
            movement_type=StockMovementType.OPENING_BALANCE_IN,
            quantity=Decimal("10.000"),
            stock_location=self.location,
            posted_by=self.admin,
            notes="Opening raw material stock",
        )
        self.catalog_polish = ServiceCatalogItem.objects.create(
            code="SVC-POLISH-BED",
            name="Double Bed Full Polishing",
            service_type=ServiceType.POLISH,
            standard_price=Decimal("2000.00"),
        )

    def test_in_warranty_requires_bill_and_admin_approves_free_service(self):
        with self.assertRaisesMessage(ValueError, "upload a valid warranty bill"):
            create_service_warranty_request(
                service_mode=ServiceWarrantyMode.WARRANTY_FREE,
                issue_title="Bed joint squeak",
                customer=self.customer,
                created_by_role="CUSTOMER",
                created_by=self.customer_user,
            )

        req = create_service_warranty_request(
            service_mode=ServiceWarrantyMode.WARRANTY_FREE,
            issue_title="Bed joint squeak",
            issue_description="Frame joint loose within 6 months.",
            customer=self.customer,
            created_by_role="CUSTOMER",
            created_by=self.customer_user,
            warranty_bill_file=_fake_pdf_upload(),
            invoice_number_input="INV-2026-88",
        )
        self.assertEqual(req.status, ServiceWarrantyRequestStatus.BILL_VERIFICATION_PENDING)
        self.assertEqual(req.warranty_verification_status, WarrantyBillVerificationStatus.PENDING)
        self.assertTrue(req.is_registered_customer)
        self.assertIsNotNone(req.service_case)

        # Admin verifies uploaded bill and approves free warranty service
        approved = verify_warranty_bill(
            request_id=req.id,
            decision="APPROVE_FREE",
            notes="Bill INV-2026-88 verified valid.",
            verified_by=self.admin,
        )
        self.assertEqual(approved.status, ServiceWarrantyRequestStatus.WARRANTY_APPROVED_FREE)
        self.assertEqual(approved.warranty_verification_status, WarrantyBillVerificationStatus.APPROVED_FREE)
        self.assertTrue(approved.is_free_warranty_service)
        self.assertEqual(approved.total_service_charge, Decimal("0.00"))
        self.assertEqual(approved.customer_payment_status, ServicePaymentStatus.NOT_APPLICABLE)

    def test_walkin_chargeable_service_2000_charge_1500_labour_500_profit_on_ledger(self):
        # Admin registers service for unregistered walk-in customer (no user account)
        req = create_service_warranty_request(
            service_mode=ServiceWarrantyMode.ADDON_AFTER_WARRANTY,
            issue_title="After-warranty teak bed polish",
            customer=None,
            customer_name="Walk-in Sunita Devi",
            customer_phone="9876500001",
            customer_address="Barasat, Kolkata",
            created_by_role="ADMIN",
            created_by=self.admin,
            product_name_snapshot="Teak King Bed",
        )
        self.assertFalse(req.is_registered_customer)
        self.assertIsNone(req.customer)

        # Admin adds ₹2,000 service charge from catalog
        req = update_services_and_materials(
            request_id=req.id,
            actor=self.admin,
            service_lines=[
                {
                    "service_catalog_item_id": self.catalog_polish.id,
                    "service_name": self.catalog_polish.name,
                    "service_type": "POLISH",
                    "quantity": "1.000",
                    "unit_charge": "2000.00",
                }
            ],
        )
        self.assertEqual(req.total_service_charge, Decimal("2000.00"))

        # Admin hires polish man with phone & ₹1,500 labour fee
        req = assign_technician_to_request(
            request_id=req.id,
            assigned_by=self.admin,
            person_name="Raju Polish Man",
            person_phone="9830011223",
            person_role=ServiceTechnicianRole.POLISH_MAN,
            labour_details="Master melamine polish specialist",
            technician_labour_cost="1500.00",
            scheduled_date=date(2026, 4, 17),
            save_to_directory=True,
        )
        self.assertEqual(req.status, ServiceWarrantyRequestStatus.TECHNICIAN_ASSIGNED)
        self.assertEqual(req.technician_labour_cost, Decimal("1500.00"))
        self.assertEqual(req.net_service_profit, Decimal("500.00"))
        self.assertTrue(ServiceTechnician.objects.filter(phone="9830011223").exists())

        # Settle customer ₹2,000 + pay labour ₹1,500 & post balanced journal on ledger
        req = settle_and_post_service_ledger(
            request_id=req.id,
            actor=self.admin,
            customer_paid_now="2000.00",
            customer_finance_account_id=self.cash_account.id,
            labour_paid_now="1500.00",
            labour_finance_account_id=self.cash_account.id,
            post_to_ledger=True,
            entry_date=date(2026, 4, 16),
        )
        self.assertTrue(req.ledger_posted)
        self.assertEqual(req.status, ServiceWarrantyRequestStatus.SETTLED_ON_LEDGER)
        self.assertEqual(req.total_service_charge, Decimal("2000.00"))
        self.assertEqual(req.technician_labour_cost, Decimal("1500.00"))
        self.assertEqual(req.net_service_profit, Decimal("500.00"))
        self.assertIsNotNone(req.journal_entry)
        self.assertEqual(req.journal_entry.status, JournalEntryStatus.POSTED)

        lines = list(req.journal_entry.lines.all())
        total_dr = sum((l.debit_amount for l in lines), Decimal("0.00"))
        total_cr = sum((l.credit_amount for l in lines), Decimal("0.00"))
        self.assertEqual(total_dr, total_cr)
        self.assertEqual(total_dr, Decimal("3500.00"))

    def test_raw_material_consumption_deducts_stock_and_posts_to_ledger(self):
        req = create_service_warranty_request(
            service_mode=ServiceWarrantyMode.OUT_OF_WARRANTY_PAID,
            issue_title="Without warranty wardrobe polish + repair",
            customer_name="Unregistered Mohit",
            customer_phone="9876500099",
            created_by_role="ADMIN",
            created_by=self.admin,
        )
        req = assign_technician_to_request(
            request_id=req.id,
            assigned_by=self.admin,
            person_name="Bikash Carpenter",
            person_phone="9811122233",
            person_role=ServiceTechnicianRole.CARPENTER,
            technician_labour_cost="1000.00",
        )
        req = update_services_and_materials(
            request_id=req.id,
            actor=self.admin,
            service_lines=[
                {
                    "service_name": "Wardrobe Polish & Door Alignment",
                    "service_type": "POLISH",
                    "quantity": "1.000",
                    "unit_charge": "2000.00",
                }
            ],
            material_lines=[
                {
                    "inventory_item_id": self.raw_material.id,
                    "quantity": "2.000",
                    "unit_cost": "200.00",
                    "stock_location_id": self.location.id,
                }
            ],
            deduct_material_stock=True,
        )
        # 2000 charge - 1000 labour - (2 * 200 = 400 materials) = 600 profit
        self.assertEqual(req.raw_material_cost, Decimal("400.00"))
        self.assertEqual(req.net_service_profit, Decimal("600.00"))
        self.assertEqual(self.raw_material.current_stock_quantity(), Decimal("8.000"))
        self.assertTrue(
            StockLedger.objects.filter(
                inventory_item=self.raw_material,
                reference_model="ServiceWarrantyRequest",
                reference_id=str(req.id),
            ).exists()
        )


class ServiceWarrantyApiSecurityTests(APITestCase):
    def setUp(self):
        super().setUp()
        self.cust_a_user = create_customer_user(username="api_cust_a", phone="9410000001")
        self.cust_a = create_customer_profile(user=self.cust_a_user, name="Cust A", phone="9410000001")
        self.cust_b_user = create_customer_user(username="api_cust_b", phone="9410000002")
        self.cust_b = create_customer_profile(user=self.cust_b_user, name="Cust B", phone="9410000002")

    def test_spoofed_html_bill_upload_is_rejected_and_ownership_enforced(self):
        self.client.force_authenticate(user=self.cust_a_user)
        spoofed = SimpleUploadedFile("evil.png", b"<script>alert(1)</script>", content_type="image/png")
        res = self.client.post(
            reverse("warranty-service-requests"),
            {
                "service_mode": ServiceWarrantyMode.WARRANTY_FREE,
                "issue_title": "Broken hinge",
                "warranty_bill_file": spoofed,
            },
            format="multipart",
        )
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

        # Valid PNG upload succeeds
        res_ok = self.client.post(
            reverse("warranty-service-requests"),
            {
                "service_mode": ServiceWarrantyMode.WARRANTY_FREE,
                "issue_title": "Broken hinge",
                "warranty_bill_file": _fake_png_upload(),
            },
            format="multipart",
        )
        self.assertEqual(res_ok.status_code, status.HTTP_201_CREATED)
        req_id = res_ok.data["id"]
        # Customer projection never exposes internal profit/cost fields
        self.assertNotIn("net_service_profit", res_ok.data)
        self.assertNotIn("technician_labour_cost", res_ok.data)

        # Customer B cannot access Customer A's request or bill
        self.client.force_authenticate(user=self.cust_b_user)
        other_res = self.client.get(reverse("warranty-service-request-detail", args=[req_id]))
        self.assertEqual(other_res.status_code, status.HTTP_404_NOT_FOUND)
        other_bill = self.client.get(reverse("warranty-service-request-bill", args=[req_id]))
        self.assertEqual(other_bill.status_code, status.HTTP_404_NOT_FOUND)

    def test_admin_api_end_to_end_walkin_charge_labour_materials_and_ledger(self):
        admin = create_admin_user(username="srv_api_admin", phone="9410000099")
        ensure_test_accounting_posting_prerequisites(
            reference_date=date(2026, 4, 16), performed_by=admin
        )
        cash_chart = ChartOfAccount.objects.create(
            code="SRV-API-CASH",
            name="Service API Cash",
            account_type=ChartOfAccountType.ASSET,
        )
        cash_fa = FinanceAccount.objects.create(
            name="Service API Cash Desk",
            kind=FinanceAccountKind.CASH,
            chart_account=cash_chart,
            opening_balance=Decimal("0.00"),
        )
        ensure_test_collection_purpose_mapping(finance_account=cash_fa)

        self.client.force_authenticate(user=admin)

        # Register walk-in customer without user registration
        create_res = self.client.post(
            "/api/v1/admin/service-warranty-requests/",
            {
                "service_mode": "OUT_OF_WARRANTY_PAID",
                "service_category": "CARPENTER",
                "customer_name": "Walk-In Amit",
                "customer_phone": "9800011122",
                "issue_title": "Carpenter door hinge & polish",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        req_id = create_res.data["id"]

        # Assign carpenter with phone & ₹1,500 labour
        assign_res = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/assign-technician/",
            {
                "assigned_person_name": "Karan Carpenter",
                "assigned_person_phone": "9811199988",
                "assigned_person_role": "CARPENTER",
                "technician_labour_cost": "1500.00",
                "save_to_directory": True,
            },
            format="json",
        )
        self.assertEqual(assign_res.status_code, status.HTTP_200_OK)
        self.assertEqual(assign_res.data["assigned_person_name"], "Karan Carpenter")

        # Add ₹2,000 service charge
        svc_res = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/services-materials/",
            {
                "service_lines": [
                    {
                        "service_name": "Carpenter & Polish Service",
                        "service_type": "POLISH",
                        "quantity": "1.000",
                        "unit_charge": "2000.00",
                    }
                ],
                "material_lines": [],
            },
            format="json",
        )
        self.assertEqual(svc_res.status_code, status.HTTP_200_OK)
        self.assertEqual(svc_res.data["net_service_profit"], "500.00")

        # Settle & post to ledger
        settle_res = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/settle-ledger/",
            {
                "customer_paid_now": "2000.00",
                "customer_finance_account_id": cash_fa.id,
                "labour_paid_now": "1500.00",
                "labour_finance_account_id": cash_fa.id,
                "post_to_ledger": True,
                "entry_date": "2026-04-16",
            },
            format="json",
        )
        self.assertEqual(settle_res.status_code, status.HTTP_200_OK)
        self.assertTrue(settle_res.data["ledger_posted"])
        self.assertEqual(settle_res.data["net_service_profit"], "500.00")

        ledger_res = self.client.get("/api/v1/admin/service-warranty-ledger/")
        self.assertEqual(ledger_res.status_code, status.HTTP_200_OK)
        self.assertEqual(ledger_res.data["totals"]["total_profit"], "500.00")

        # Bill download endpoint returns 404 cleanly when no bill was attached
        bill_missing = self.client.get(f"/api/v1/admin/service-warranty-requests/{req_id}/bill/")
        self.assertEqual(bill_missing.status_code, status.HTTP_404_NOT_FOUND)

    def test_post_ledger_immutability_and_deferred_settlement_and_warranty_conversion(self):
        admin = create_admin_user(username="srv_edge_admin", phone="9410000199")
        ensure_test_accounting_posting_prerequisites(
            reference_date=date(2026, 4, 16), performed_by=admin
        )
        cash_chart = ChartOfAccount.objects.create(
            code="SRV-EDGE-CASH",
            name="Service Edge Cash",
            account_type=ChartOfAccountType.ASSET,
        )
        cash_fa = FinanceAccount.objects.create(
            name="Service Edge Cash Desk",
            kind=FinanceAccountKind.CASH,
            chart_account=cash_chart,
            opening_balance=Decimal("0.00"),
        )
        ensure_test_collection_purpose_mapping(finance_account=cash_fa)

        # 1. Warranty claim submitted -> admin rejects warranty & converts to chargeable
        req = create_service_warranty_request(
            service_mode=ServiceWarrantyMode.WARRANTY_FREE,
            issue_title="Broken leg due to water damage",
            customer_name="Edge Customer",
            customer_phone="9800099900",
            created_by_role="ADMIN",
            created_by=admin,
            warranty_bill_file=_fake_pdf_upload("edge_bill.pdf"),
        )
        req = verify_warranty_bill(
            request_id=req.id,
            decision="REJECT_CONVERT_PAID",
            notes="Water damage excluded from warranty; converted to paid repair.",
            verified_by=admin,
        )
        self.assertFalse(req.is_free_warranty_service)
        self.assertEqual(req.service_mode, ServiceWarrantyMode.OUT_OF_WARRANTY_PAID)

        # Verify admin can download the uploaded PDF bill with application/pdf content type
        self.client.force_authenticate(user=admin)
        dl = self.client.get(f"/api/v1/admin/service-warranty-requests/{req.id}/bill/")
        self.assertEqual(dl.status_code, status.HTTP_200_OK)
        self.assertIn("pdf", dl["Content-Type"])

        # 2. Price service ₹2,000 + labour ₹1,500, post to ledger on credit (unpaid initially)
        req = assign_technician_to_request(
            request_id=req.id,
            assigned_by=admin,
            person_name="Suresh Carpenter",
            person_phone="9822233344",
            person_role=ServiceTechnicianRole.CARPENTER,
            technician_labour_cost="1500.00",
        )
        req = update_services_and_materials(
            request_id=req.id,
            actor=admin,
            service_lines=[
                {
                    "service_name": "Leg Replacement",
                    "service_type": "REPAIR",
                    "quantity": "1.000",
                    "unit_charge": "2000.00",
                }
            ],
        )
        req = settle_and_post_service_ledger(
            request_id=req.id,
            actor=admin,
            post_to_ledger=True,
            entry_date=date(2026, 4, 16),
        )
        self.assertTrue(req.ledger_posted)
        self.assertEqual(req.customer_payment_status, ServicePaymentStatus.UNPAID)

        # 3. Post-ledger mutations must be blocked
        with self.assertRaises(ValueError):
            verify_warranty_bill(
                request_id=req.id,
                decision="APPROVE_FREE",
                verified_by=admin,
            )
        with self.assertRaises(ValueError):
            assign_technician_to_request(
                request_id=req.id,
                assigned_by=admin,
                person_name="Suresh Carpenter",
                person_phone="9822233344",
                technician_labour_cost="1200.00",
            )
        with self.assertRaises(ValueError):
            transition_service_warranty_status(
                request_id=req.id,
                next_status=ServiceWarrantyRequestStatus.CANCELLED,
                actor=admin,
            )

        # 4. Subsequent settlement collects ₹2,000 & pays ₹1,500 via incremental journal
        req = settle_and_post_service_ledger(
            request_id=req.id,
            actor=admin,
            customer_paid_now="2000.00",
            customer_finance_account_id=cash_fa.id,
            labour_paid_now="1500.00",
            labour_finance_account_id=cash_fa.id,
            post_to_ledger=True,
            entry_date=date(2026, 4, 16),
        )
        self.assertEqual(req.customer_payment_status, ServicePaymentStatus.PAID)
        self.assertIsNotNone(req.labour_payout_journal_entry)
        self.assertEqual(req.labour_payout_journal_entry.status, JournalEntryStatus.POSTED)
