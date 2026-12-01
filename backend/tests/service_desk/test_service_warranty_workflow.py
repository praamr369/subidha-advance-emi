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
    EmployeeProfile,
    EmploymentType,
    FinanceAccount,
    FinanceAccountKind,
    JournalEntryStatus,
)
from accounts.models import StaffIdentity, User, UserRole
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


class ServiceCatalogPimVarianceAndPdfTests(APITestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="svc_pim_admin", phone="9420000001")
        ensure_test_accounting_posting_prerequisites(
            reference_date=date(2026, 4, 16), performed_by=self.admin
        )
        self.cust_user = create_customer_user(username="svc_pim_cust", phone="9420000002")
        self.customer = create_customer_profile(
            user=self.cust_user, name="Catalog Service Customer", phone="9420000002"
        )
        self.other_cust_user = create_customer_user(username="svc_pim_other", phone="9420000003")
        create_customer_profile(
            user=self.other_cust_user, name="Other Customer", phone="9420000003"
        )
        self.location = StockLocation.objects.create(code="SVC-PIM-WH", name="Main Workshop")
        self.raw_prod = create_product(
            name="PU Sealer 1L",
            product_code="RM-PU-SEAL",
            base_price=Decimal("450.00"),
        )
        self.raw_item = InventoryItem.objects.create(
            product=self.raw_prod,
            sku="RM-PU-SEAL",
            stock_item_type=InventoryItemType.RAW_MATERIAL,
            unit_of_measure="LTR",
            default_stock_location=self.location,
            standard_unit_cost=Decimal("400.00"),
        )
        from accounting.models import EmployeeProfile, Vendor

        self.employee = EmployeeProfile.objects.create(
            name="Arjun Staff Polish",
            phone="9877700011",
            designation="Master Polisher",
            joining_date=date(2026, 1, 1),
            piece_rate_amount=Decimal("600.00"),
        )
        self.vendor = Vendor.objects.create(
            name="Apex 3rd Party Service Co",
            phone="9877700022",
            address="Asansol Industrial Area",
        )

    def test_service_catalog_materials_staff_third_party_and_pim_sync(self):
        from products_core.models import Product
        from products_pim.models import PimProduct

        self.client.force_authenticate(user=self.admin)

        # 1. Create In-House Staff service with attached raw materials & staff via API
        res = self.client.post(
            "/api/v1/admin/inventory/service-catalog/",
            {
                "code": "SVC-BED-PU",
                "name": "Bed PU Melamine Polish",
                "service_type": ServiceType.POLISH,
                "category": "Polishing",
                "standard_price": "2500.00",
                "tax_rate_percent": "18.00",
                "status": "ACTIVE",
                "fulfillment_mode": "IN_HOUSE_STAFF",
                "estimated_other_cost": "100.00",
                "default_materials": [
                    {
                        "inventory_item_id": self.raw_item.id,
                        "default_quantity": "2.000",
                        "estimated_unit_cost": "400.00",
                        "is_billable_to_customer": False,
                    }
                ],
                "staff_assignments": [
                    {
                        "employee_id": self.employee.id,
                        "labour_charge": "900.00",
                        "is_primary": True,
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(res.data["estimated_material_cost"], "800.00")
        self.assertEqual(res.data["estimated_labour_cost"], "900.00")
        self.assertEqual(res.data["total_estimated_cost"], "1800.00")
        self.assertEqual(res.data["estimated_margin"], "700.00")
        self.assertEqual(len(res.data["default_materials"]), 1)
        self.assertEqual(len(res.data["staff_assignments"]), 1)

        # Verify bi-directional sync created Product(SERVICE) and PimProduct(SERVICE)
        self.assertTrue(Product.objects.filter(product_code="SVC-BED-PU", item_type="SERVICE").exists())
        pim = PimProduct.objects.filter(code="SVC-BED-PU", product_type="SERVICE").first()
        self.assertIsNotNone(pim)
        self.assertEqual(res.data["pim_product_id"], pim.id)

        # 2. 3rd-party service requires name & phone (no internal staff needed)
        bad_tp = self.client.post(
            "/api/v1/admin/inventory/service-catalog/",
            {
                "code": "SVC-3P-BAD",
                "name": "Outsourced Glass Work",
                "service_type": ServiceType.REPAIR,
                "standard_price": "1500.00",
                "fulfillment_mode": "THIRD_PARTY",
            },
            format="json",
        )
        self.assertEqual(bad_tp.status_code, status.HTTP_400_BAD_REQUEST)

        good_tp = self.client.post(
            "/api/v1/admin/inventory/service-catalog/",
            {
                "code": "SVC-3P-GLASS",
                "name": "Outsourced Beveled Mirror Fitting",
                "service_type": ServiceType.INSTALLATION,
                "standard_price": "1800.00",
                "fulfillment_mode": "THIRD_PARTY",
                "third_party_provider_name": "Star Glass Agency",
                "third_party_provider_phone": "9832100000",
                "third_party_provider_details": "Includes toughened glass fitting",
                "estimated_labour_cost": "1100.00",
            },
            format="json",
        )
        self.assertEqual(good_tp.status_code, status.HTTP_201_CREATED)
        self.assertEqual(good_tp.data["fulfillment_mode"], "THIRD_PARTY")
        self.assertEqual(good_tp.data["staff_assignments"], [])

        # 3. Options endpoint exposes materials, HR employees, technicians, vendors
        opts = self.client.get("/api/v1/admin/inventory/service-catalog/options/")
        self.assertEqual(opts.status_code, status.HTTP_200_OK)
        self.assertTrue(any(e["id"] == self.employee.id for e in opts.data["employees"]))
        self.assertTrue(any(v["id"] == self.vendor.id for v in opts.data["vendors"]))

    def test_apply_catalog_over_under_estimate_variance_and_service_pdfs(self):
        self.client.force_authenticate(user=self.admin)

        cat_res = self.client.post(
            "/api/v1/admin/inventory/service-catalog/",
            {
                "code": "SVC-ALMIRAH-FIX",
                "name": "Almirah Lock & Polish Service",
                "service_type": ServiceType.REPAIR,
                "standard_price": "2000.00",
                "tax_rate_percent": "18.00",
                "fulfillment_mode": "IN_HOUSE_STAFF",
                "estimated_other_cost": "100.00",
                "default_materials": [
                    {
                        "inventory_item_id": self.raw_item.id,
                        "default_quantity": "1.000",
                        "estimated_unit_cost": "400.00",
                        "is_billable_to_customer": True,
                        "customer_charge_amount": "500.00",
                    }
                ],
                "staff_assignments": [
                    {
                        "employee_id": self.employee.id,
                        "labour_charge": "800.00",
                        "is_primary": True,
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(cat_res.status_code, status.HTTP_201_CREATED)
        cat_id = cat_res.data["id"]

        # Create request for registered customer & apply catalog defaults
        req_res = self.client.post(
            "/api/v1/admin/service-warranty-requests/",
            {
                "customer_id": self.customer.id,
                "service_mode": ServiceWarrantyMode.OUT_OF_WARRANTY_PAID,
                "service_category": "REPAIR",
                "issue_title": "Almirah lock & polish",
            },
            format="json",
        )
        self.assertEqual(req_res.status_code, status.HTTP_201_CREATED)
        req_id = req_res.data["id"]

        applied = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/apply-catalog/",
            {"service_catalog_item_id": cat_id, "replace_existing": True},
            format="json",
        )
        self.assertEqual(applied.status_code, status.HTTP_200_OK)
        # 2000 service + 360 GST (18%) + 500 billable material = 2860.00
        self.assertEqual(applied.data["total_service_charge"], "2860.00")
        self.assertEqual(applied.data["estimated_total_cost"], "1300.00")  # 800 labour + 400 mat + 100 other
        self.assertEqual(applied.data["estimate_variance_status"], "ON_ESTIMATE")

        # Post-service cost overrun (Under-Estimated): actual labour rises from 800 -> 1200
        under = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/estimate-variance/",
            {
                "actual_labour_cost": "1200.00",
                "estimate_variance_reason": "Extra 2 hours carpenter rework required.",
            },
            format="json",
        )
        self.assertEqual(under.status_code, status.HTTP_200_OK)
        self.assertEqual(under.data["estimate_variance_status"], "UNDER_ESTIMATED")
        self.assertEqual(under.data["estimate_variance_amount"], "400.00")

        # Post-service cost savings (Over-Estimated): actual labour adjusted to 600, other to 50
        over = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/estimate-variance/",
            {
                "actual_labour_cost": "600.00",
                "actual_other_cost": "50.00",
                "estimate_variance_reason": "Completed faster than estimated.",
            },
            format="json",
        )
        self.assertEqual(over.status_code, status.HTTP_200_OK)
        self.assertEqual(over.data["estimate_variance_status"], "OVER_ESTIMATED")
        self.assertEqual(over.data["estimate_variance_amount"], "-250.00")

        # Assign 3rd-party provider (no internal staff needed)
        tp_assign = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/assign-technician/",
            {
                "fulfillment_mode": "THIRD_PARTY",
                "third_party_vendor_id": self.vendor.id,
                "technician_labour_cost": "700.00",
            },
            format="json",
        )
        self.assertEqual(tp_assign.status_code, status.HTTP_200_OK)
        self.assertEqual(tp_assign.data["fulfillment_mode"], "THIRD_PARTY")
        self.assertEqual(tp_assign.data["third_party_provider_name"], "Apex 3rd Party Service Co")
        self.assertEqual(tp_assign.data["third_party_provider_phone"], "9877700022")

        # Admin PDF documents: PROFORMA, INVOICE, BUSINESS_SHEET
        for doc_type in ("PROFORMA", "INVOICE", "BUSINESS_SHEET"):
            pdf_res = self.client.get(
                f"/api/v1/admin/service-warranty-requests/{req_id}/document/?doc_type={doc_type}"
            )
            self.assertEqual(pdf_res.status_code, status.HTTP_200_OK)
            self.assertEqual(pdf_res["Content-Type"], "application/pdf")
            self.assertTrue(pdf_res.content.startswith(b"%PDF"))

        # Customer security: owner can download PROFORMA/INVOICE, blocked from BUSINESS_SHEET, other customer gets 404
        self.client.force_authenticate(user=self.cust_user)
        cust_proforma = self.client.get(
            f"/api/v1/warranty/service-requests/{req_id}/document/?doc_type=PROFORMA"
        )
        self.assertEqual(cust_proforma.status_code, status.HTTP_200_OK)
        self.assertTrue(cust_proforma.content.startswith(b"%PDF"))

        cust_biz = self.client.get(
            f"/api/v1/warranty/service-requests/{req_id}/document/?doc_type=BUSINESS_SHEET"
        )
        self.assertEqual(cust_biz.status_code, status.HTTP_400_BAD_REQUEST)

        self.client.force_authenticate(user=self.other_cust_user)
        other_dl = self.client.get(
            f"/api/v1/warranty/service-requests/{req_id}/document/?doc_type=INVOICE"
        )
        self.assertEqual(other_dl.status_code, status.HTTP_404_NOT_FOUND)


class WorkerStaffInterconnectionApiTest(APITestCase):
    def setUp(self):
        from django.utils import timezone

        self.admin = User.objects.create_user(
            username="svc_worker_admin",
            phone="9990001234",
            password="pass",
            role=UserRole.ADMIN,
            is_staff=True,
        )
        today = timezone.localdate()

        # Non-worker HR / Accounting office profiles — MUST be excluded from worker selectors & sync
        self.hr_employee = EmployeeProfile.objects.create(
            name="Priya HR Manager",
            phone="9900110001",
            designation="HR Manager",
            department="HR",
            joining_date=today,
            employment_type=EmploymentType.PERMANENT_MONTHLY,
            is_active=True,
        )
        self.accounts_employee = EmployeeProfile.objects.create(
            name="Amit Accountant",
            phone="9900110002",
            designation="Senior Accountant",
            department="ACCOUNTING",
            joining_date=today,
            employment_type=EmploymentType.PERMANENT_MONTHLY,
            is_active=True,
        )

        # Worker profiles across monthly, hourly, daily, and piece/project pay models
        self.monthly_worker = EmployeeProfile.objects.create(
            name="Raju Monthly Carpenter",
            phone="9900220001",
            designation="Carpenter",
            department="WORKSHOP",
            joining_date=today,
            employment_type=EmploymentType.PERMANENT_MONTHLY,
            base_salary=Decimal("18000.00"),
            is_active=True,
        )
        self.daily_worker = EmployeeProfile.objects.create(
            name="Manoj Daily Polisher",
            phone="9900220002",
            designation="Polish Man",
            department="FINISHING",
            joining_date=today,
            employment_type=EmploymentType.DAILY_WAGE,
            daily_wage_rate=Decimal("700.00"),
            is_active=True,
        )
        self.project_worker = EmployeeProfile.objects.create(
            name="Karan Project Installer",
            phone="9900220003",
            designation="Installer",
            department="SERVICE",
            joining_date=today,
            employment_type=EmploymentType.PIECE_RATE,
            piece_rate_amount=Decimal("950.00"),
            is_active=True,
        )

    def test_worker_filtering_sync_staff_login_creation_and_staff_portal_jobs(self):
        self.client.force_authenticate(user=self.admin)

        # 1. Options APIs exclude HR & Accounting staff and keep only worker/labour staff
        w_opts = self.client.get("/api/v1/admin/service-warranty-options/")
        self.assertEqual(w_opts.status_code, status.HTTP_200_OK)
        emp_names = {e["name"] for e in w_opts.data["employees"]}
        self.assertIn("Raju Monthly Carpenter", emp_names)
        self.assertIn("Manoj Daily Polisher", emp_names)
        self.assertIn("Karan Project Installer", emp_names)
        self.assertNotIn("Priya HR Manager", emp_names)
        self.assertNotIn("Amit Accountant", emp_names)

        c_opts = self.client.get("/api/v1/admin/inventory/service-catalog/options/")
        self.assertEqual(c_opts.status_code, status.HTTP_200_OK)
        cat_emp_names = {e["name"] for e in c_opts.data["employees"]}
        self.assertIn("Raju Monthly Carpenter", cat_emp_names)
        self.assertNotIn("Priya HR Manager", cat_emp_names)
        self.assertNotIn("Amit Accountant", cat_emp_names)

        # 2. Sync Worker Staff Accounts populates ServiceTechnician strictly from worker EmployeeProfiles
        sync_res = self.client.post("/api/v1/admin/service-technicians/sync-workers/", {}, format="json")
        self.assertEqual(sync_res.status_code, status.HTTP_200_OK)
        self.assertEqual(sync_res.data["created"], 3)
        self.assertEqual(sync_res.data["total_workers"], 3)
        synced_names = {t["name"] for t in sync_res.data["results"]}
        self.assertIn("Raju Monthly Carpenter", synced_names)
        self.assertNotIn("Priya HR Manager", synced_names)

        # 3. Create an hourly wage worker with interconnected EmployeeProfile + StaffIdentity login account
        create_res = self.client.post(
            "/api/v1/admin/service-technicians/",
            {
                "name": "Suresh Hourly Fitter",
                "phone": "9900334455",
                "role": "TECHNICIAN",
                "engagement_type": "HOURLY_WAGE",
                "hourly_rate": "250.00",
                "default_labour_rate": "500.00",
                "create_employee_profile": True,
                "create_staff_login": True,
                "username": "suresh_fitter",
            },
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        self.assertTrue(create_res.data["has_staff_login"])
        self.assertEqual(create_res.data["staff_username"], "suresh_fitter")
        self.assertTrue(create_res.data.get("temporary_password"))
        self.assertEqual(create_res.data["engagement_type"], "HOURLY_WAGE")
        self.assertIsNotNone(create_res.data["employee_id"])

        staff_user = User.objects.get(username="suresh_fitter")
        self.assertEqual(staff_user.role, UserRole.STAFF)
        self.assertTrue(StaffIdentity.objects.filter(user=staff_user, employee_id=create_res.data["employee_id"]).exists())

        # 4. Create a service request and assign it to the worker technician
        req_res = self.client.post(
            "/api/v1/admin/service-warranty-requests/",
            {
                "customer_name": "Walk-In Customer",
                "customer_phone": "9811100099",
                "customer_address": "Salt Lake Sector V",
                "service_mode": ServiceWarrantyMode.OUT_OF_WARRANTY_PAID,
                "issue_title": "Cupboard hinge & channel fitting",
            },
            format="json",
        )
        self.assertEqual(req_res.status_code, status.HTTP_201_CREATED)
        req_id = req_res.data["id"]

        assign_res = self.client.post(
            f"/api/v1/admin/service-warranty-requests/{req_id}/assign-technician/",
            {
                "fulfillment_mode": "IN_HOUSE_STAFF",
                "technician_id": create_res.data["id"],
                "technician_labour_cost": "500.00",
            },
            format="json",
        )
        self.assertEqual(assign_res.status_code, status.HTTP_200_OK)
        self.assertEqual(assign_res.data["assigned_employee_id"], create_res.data["employee_id"])

        # 5. Logged-in Staff Portal worker fetches own jobs & marks IN_PROGRESS -> COMPLETED (no profit exposure)
        self.client.force_authenticate(user=staff_user)
        jobs_res = self.client.get("/api/v1/staff/service-jobs/")
        self.assertEqual(jobs_res.status_code, status.HTTP_200_OK)
        self.assertEqual(jobs_res.data["count"], 1)
        job = jobs_res.data["results"][0]
        self.assertEqual(job["id"], req_id)
        self.assertEqual(job["technician_labour_cost"], "500.00")
        self.assertNotIn("net_service_profit", job)

        prog_res = self.client.post(
            f"/api/v1/staff/service-jobs/{req_id}/status/",
            {"status": "IN_PROGRESS"},
            format="json",
        )
        self.assertEqual(prog_res.status_code, status.HTTP_200_OK)
        self.assertEqual(prog_res.data["status"], "IN_PROGRESS")

        done_res = self.client.post(
            f"/api/v1/staff/service-jobs/{req_id}/status/",
            {"status": "COMPLETED"},
            format="json",
        )
        self.assertEqual(done_res.status_code, status.HTTP_200_OK)
        self.assertEqual(done_res.data["status"], "COMPLETED")

        # 6. Disabled StaffIdentity cannot access /api/v1/staff/service-jobs/
        StaffIdentity.objects.filter(user=staff_user).update(login_enabled=False)
        blocked_jobs = self.client.get("/api/v1/staff/service-jobs/")
        self.assertEqual(blocked_jobs.status_code, status.HTTP_403_FORBIDDEN)

        # 7. Admin edge cases: duplicate prevention, PATCH -> EmployeeProfile sync, unlink, vendor guard, PDF escaping
        self.client.force_authenticate(user=self.admin)

        # Creating with existing phone updates/reuses instead of duplicating
        dedup_res = self.client.post(
            "/api/v1/admin/service-technicians/",
            {
                "name": "Suresh Hourly Fitter",
                "phone": "9900334455",
                "engagement_type": "PROJECT_WORK",
                "project_rate": "650.00",
            },
            format="json",
        )
        self.assertEqual(dedup_res.data["id"], create_res.data["id"])
        self.assertEqual(
            EmployeeProfile.objects.get(pk=create_res.data["employee_id"]).employment_type,
            EmploymentType.PIECE_RATE,
        )

        # Reject 3rd-party vendor with create_staff_login=True
        bad_vendor = self.client.post(
            "/api/v1/admin/service-technicians/",
            {
                "name": "External Vendor Agency",
                "phone": "9900887766",
                "engagement_type": "VENDOR_PARTNER",
                "create_staff_login": True,
            },
            format="json",
        )
        self.assertEqual(bad_vendor.status_code, status.HTTP_400_BAD_REQUEST)

        # Explicit employee_id=None unlinks employee cleanly
        unlink_res = self.client.patch(
            f"/api/v1/admin/service-technicians/{create_res.data['id']}/",
            {"employee_id": None},
            format="json",
        )
        self.assertEqual(unlink_res.status_code, status.HTTP_200_OK)
        self.assertIsNone(unlink_res.data["employee_id"])

        # PDF special XML characters (& < >) in customer name, title & variance reason render safely
        xml_req = self.client.post(
            "/api/v1/admin/service-warranty-requests/",
            {
                "customer_name": "Roy & Sons <VIP>",
                "customer_phone": "9811199988",
                "customer_address": "Block A & B > 2nd Floor",
                "service_mode": ServiceWarrantyMode.OUT_OF_WARRANTY_PAID,
                "issue_title": "Hinge & Polish <Urgent>",
                "issue_description": "Check wood & polish quality.",
            },
            format="json",
        )
        self.assertEqual(xml_req.status_code, status.HTTP_201_CREATED)
        pdf_res = self.client.get(
            f"/api/v1/admin/service-warranty-requests/{xml_req.data['id']}/document/?doc_type=BUSINESS_SHEET"
        )
        self.assertEqual(pdf_res.status_code, status.HTTP_200_OK)
        self.assertTrue(pdf_res.content.startswith(b"%PDF"))

        # Service catalog clearing materials & staff resets estimated costs cleanly
        svc_create = self.client.post(
            "/api/v1/admin/inventory/service-catalog/",
            {
                "code": "SRV-EDGE-01",
                "name": "Edge Case Service",
                "service_type": ServiceType.REPAIR,
                "standard_price": "1500.00",
                "fulfillment_mode": "IN_HOUSE_STAFF",
                "default_materials": [{"material_name": "Glue & Nails", "default_quantity": "2", "estimated_unit_cost": "100.00"}],
                "staff_assignments": [{"employee_id": self.monthly_worker.id, "labour_charge": "400.00"}],
            },
            format="json",
        )
        self.assertEqual(svc_create.status_code, status.HTTP_201_CREATED)
        self.assertEqual(svc_create.data["estimated_material_cost"], "200.00")
        self.assertEqual(svc_create.data["estimated_labour_cost"], "400.00")

        svc_clear = self.client.patch(
            f"/api/v1/admin/inventory/service-catalog/{svc_create.data['id']}/",
            {"default_materials": [], "staff_assignments": []},
            format="json",
        )
        self.assertEqual(svc_clear.status_code, status.HTTP_200_OK)
        self.assertEqual(svc_clear.data["estimated_material_cost"], "0.00")
        self.assertEqual(svc_clear.data["estimated_labour_cost"], "0.00")
