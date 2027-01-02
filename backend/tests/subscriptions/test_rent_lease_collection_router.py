from datetime import date
from decimal import Decimal

from django.apps import apps
from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import (
    AccountingPeriod,
    AccountingPeriodStatus,
    ChartOfAccount,
    ChartOfAccountType,
    DocumentSequence,
    FinancialYear,
    JournalEntry,
)
from subscriptions.models import (
    AuditLog,
    Payment,
    PlanType,
    RentLeaseBillingDemand,
    RentLeaseDemandStatus,
    RentLeaseDemandType,
    RentLeaseDepositTransaction,
)
from contracts.services.rent_lease_billing_service import (
    collect_security_deposit,
    ensure_security_deposit_demand,
    generate_monthly_demands_for_subscription,
)
from contracts.services.rent_lease_contract_service import create_lease_contract, create_rent_contract
from tests.helpers import (
    create_admin_user,
    create_cashier_user,
    create_customer_profile,
    create_partner_user,
    create_payment_collection_finance_account,
    create_product,
)


def _model_count(app_label: str, model_name: str) -> int | None:
    try:
        model = apps.get_model(app_label, model_name)
    except LookupError:
        return None
    return model.objects.count()


class RentLeaseUnifiedCollectionRouterTests(APITestCase):
    def setUp(self):
        self.admin = create_admin_user(username="rl_collect_admin", phone="9101000001")
        self.cashier = create_cashier_user(username="rl_collect_cashier", phone="9101000002")
        self.partner = create_partner_user(username="rl_collect_partner", phone="9101000003")
        self.customer = create_customer_profile(name="RL Collection Customer", phone="9101000004")
        self.finance_account = create_payment_collection_finance_account(
            code="RL-COLL-CASH",
            name="RL Collection Cash Desk",
            kind="CASH",
        )
        self.rent_product = create_product(
            name="Rent Collection Sofa",
            product_code="RL-RENT-COLLECT",
            base_price=Decimal("12000.00"),
        )
        self.rent_product.is_rent_enabled = True
        self.rent_product.save(update_fields=["is_rent_enabled"])
        self.lease_product = create_product(
            name="Lease Collection Bed",
            product_code="RL-LEASE-COLLECT",
            base_price=Decimal("18000.00"),
        )
        self.lease_product.is_lease_enabled = True
        self.lease_product.save(update_fields=["is_lease_enabled"])
        self.financial_year = FinancialYear.objects.create(
            code="FY2026-27",
            name="FY 2026-27",
            start_date=date(2026, 4, 1),
            end_date=date(2027, 3, 31),
            is_active=True,
        )
        # Rent/lease journals are dated on the collection's payment date (not
        # today), so the months these tests collect in (June 2026 onwards)
        # need open periods of their own.
        for code, label, start, end in (
            ("FY2026-27-JUN", "June 2026", date(2026, 6, 1), date(2026, 6, 30)),
            ("FY2026-27-JUL", "July 2026", date(2026, 7, 1), date(2026, 7, 31)),
            ("FY2026-27-AUG", "August 2026", date(2026, 8, 1), date(2026, 8, 31)),
            ("FY2026-27-SEP", "September 2026", date(2026, 9, 1), date(2026, 9, 30)),
        ):
            AccountingPeriod.objects.create(
                code=code,
                label=label,
                name=label,
                financial_year=self.financial_year,
                start_date=start,
                end_date=end,
                status=AccountingPeriodStatus.OPEN,
            )
        DocumentSequence.objects.create(
            series_code="JE-2026-27",
            document_type="JOURNAL_ENTRY",
            financial_year="2026-27",
            financial_year_ref=self.financial_year,
            prefix="JE",
            pattern="JE/{FY}/{number}",
            next_number=1,
        )

    def _collect(self, subscription, amount="1000.00", reference_no="RL-COLLECT-001"):
        self.client.force_authenticate(user=self.admin)
        return self.client.post(
            "/api/v1/admin/receivables/collect/",
            {
                "source_type": subscription.plan_type,
                "source_id": subscription.id,
                "amount": amount,
                "payment_method": "CASH",
                "finance_account_id": self.finance_account.id,
                "reference_no": reference_no,
                "payment_date": "2026-06-01",
                "note": "source collection test",
            },
            format="json",
        )

    def test_admin_can_collect_rent_security_deposit_without_payment_or_journal(self):
        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        ensure_security_deposit_demand(subscription=subscription, performed_by=self.admin)
        before = {
            "payments": Payment.objects.count(),
            "journals": JournalEntry.objects.count(),
            "receipts": _model_count("billing", "ReceiptDocument"),
            "movements": _model_count("accounting", "MoneyMovement"),
            "settlements": _model_count("settlements", "SettlementAllocation"),
            "reconciliation_items": _model_count("reconciliation", "ReconciliationItem"),
        }

        response = self._collect(subscription, amount="1000.00", reference_no="RL-DEP-COLLECT-001")

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["source_type"], "RENT")
        self.assertEqual(response.data["demand_type"], RentLeaseDemandType.SECURITY_DEPOSIT)
        demand = RentLeaseBillingDemand.objects.get(pk=response.data["demand_id"])
        self.assertEqual(demand.collected_amount, Decimal("1000.00"))
        self.assertEqual(demand.status, RentLeaseDemandStatus.PARTIAL)
        tx = RentLeaseDepositTransaction.objects.filter(
            subscription=subscription,
            demand=demand,
            transaction_type="DEPOSIT_RECEIPT",
        ).latest("id")
        self.assertEqual(response.data["deposit_source_model"], "payments.RentLeaseDepositTransaction")
        self.assertEqual(response.data["deposit_source_transaction_id"], tx.id)
        self.assertEqual(tx.metadata["reference_no"], "RL-DEP-COLLECT-001")
        self.assertEqual(tx.metadata["finance_account_id"], self.finance_account.id)
        self.assertEqual(Payment.objects.count(), before["payments"])
        self.assertEqual(JournalEntry.objects.count(), before["journals"])
        for key, count in before.items():
            if count is not None and key not in {"payments", "journals"}:
                app_model = {
                    "receipts": ("billing", "ReceiptDocument"),
                    "movements": ("accounting", "MoneyMovement"),
                    "settlements": ("settlements", "SettlementAllocation"),
                    "reconciliation_items": ("reconciliation", "ReconciliationItem"),
                }[key]
                self.assertEqual(_model_count(*app_model), count)

    def test_admin_can_collect_monthly_rent_after_deposit_is_paid(self):
        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            monthly_yield_percent=Decimal("10.00"),
            performed_by=self.admin,
        )
        collect_security_deposit(
            subscription=subscription,
            amount=Decimal("2400.00"),
            performed_by=self.admin,
            reference_no="RL-DEP-PAID",
        )
        generate_monthly_demands_for_subscription(
            subscription=subscription,
            through_date=date(2026, 6, 1),
            performed_by=self.admin,
        )

        response = self._collect(subscription, amount="1000.00", reference_no="RL-RENT-MONTHLY-001")

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, msg=str(response.data))
        self.assertEqual(response.data["demand_type"], RentLeaseDemandType.RENT_MONTHLY)
        demand = RentLeaseBillingDemand.objects.get(pk=response.data["demand_id"])
        self.assertEqual(demand.collected_amount, Decimal("1000.00"))
        self.assertEqual(demand.status, RentLeaseDemandStatus.PARTIAL)
        self.assertTrue(
            AuditLog.objects.filter(
                model_name="Subscription",
                object_id=subscription.id,
                metadata__event="RENT_LEASE_MONTHLY_DEMAND_COLLECTED",
            ).exists()
        )

    def test_advance_rent_months_collected_same_day_each_post_a_journal(self):
        # Regression: the journal key was (subscription, today, amount), so
        # collecting several equal months in advance on one day posted only
        # the first month and silently dropped the rest from the ledger.
        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        collect_security_deposit(
            subscription=subscription,
            amount=Decimal("2400.00"),
            performed_by=self.admin,
            reference_no="RL-ADV-DEP",
        )
        generate_monthly_demands_for_subscription(
            subscription=subscription,
            through_date=date(2026, 8, 1),
            performed_by=self.admin,
        )
        demands = list(
            RentLeaseBillingDemand.objects.filter(
                subscription=subscription, demand_type=RentLeaseDemandType.RENT_MONTHLY
            ).order_by("due_date")
        )
        self.assertGreaterEqual(len(demands), 3)

        for index, demand in enumerate(demands[:3], start=1):
            response = self._collect(subscription, amount=str(demand.amount), reference_no=f"RL-ADV-{index}")
            self.assertEqual(response.status_code, status.HTTP_201_CREATED, msg=str(response.data))

        journals = JournalEntry.objects.filter(
            source_model="Subscription",
            source_id=str(subscription.id),
            source_type="RENT_LEASE_MONTHLY_PAYMENT",
        )
        self.assertEqual(journals.count(), 3)
        self.assertEqual(len({row.source_reference for row in journals}), 3)
        self.assertTrue(all(row.entry_date == date(2026, 6, 1) for row in journals))

    def test_future_payment_date_is_rejected_for_rent_collection(self):
        from datetime import timedelta

        from django.utils import timezone

        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        collect_security_deposit(
            subscription=subscription,
            amount=Decimal("2400.00"),
            performed_by=self.admin,
            reference_no="RL-FUT-DEP",
        )
        generate_monthly_demands_for_subscription(
            subscription=subscription,
            through_date=date(2026, 6, 1),
            performed_by=self.admin,
        )
        self.client.force_authenticate(user=self.admin)
        response = self.client.post(
            "/api/v1/admin/receivables/collect/",
            {
                "source_type": subscription.plan_type,
                "source_id": subscription.id,
                "amount": "1000.00",
                "payment_method": "CASH",
                "finance_account_id": self.finance_account.id,
                "reference_no": "RL-FUT-001",
                "payment_date": (timezone.localdate() + timedelta(days=30)).isoformat(),
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, msg=str(response.data))
        self.assertFalse(apps.get_model("payments", "RentLeaseCollection").objects.filter(subscription=subscription).exists())

    def test_admin_can_collect_monthly_lease_after_deposit_is_paid(self):
        subscription = create_lease_contract(
            customer=self.customer,
            product=self.lease_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            monthly_yield_percent=Decimal("10.00"),
            performed_by=self.admin,
        )
        collect_security_deposit(
            subscription=subscription,
            amount=Decimal("3600.00"),
            performed_by=self.admin,
            reference_no="RL-LEASE-DEP-PAID",
        )
        generate_monthly_demands_for_subscription(
            subscription=subscription,
            through_date=date(2026, 6, 1),
            performed_by=self.admin,
        )

        response = self._collect(subscription, amount="1500.00", reference_no="RL-LEASE-MONTHLY-001")

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["source_type"], PlanType.LEASE)
        self.assertEqual(response.data["demand_type"], RentLeaseDemandType.LEASE_MONTHLY)
        demand = RentLeaseBillingDemand.objects.get(pk=response.data["demand_id"])
        self.assertEqual(demand.collected_amount, Decimal("1500.00"))
        self.assertEqual(demand.status, RentLeaseDemandStatus.PARTIAL)

    def test_over_collection_is_rejected(self):
        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        ensure_security_deposit_demand(subscription=subscription, performed_by=self.admin)

        response = self._collect(subscription, amount="999999.00", reference_no="RL-OVER-COLLECT")

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        demand = RentLeaseBillingDemand.objects.get(
            subscription=subscription,
            demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
        )
        self.assertEqual(demand.collected_amount, Decimal("0.00"))

    def test_partner_cannot_use_admin_rent_lease_collection_endpoint(self):
        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            performed_by=self.admin,
        )
        ensure_security_deposit_demand(subscription=subscription, performed_by=self.admin)
        self.client.force_authenticate(user=self.partner)

        response = self.client.post(
            "/api/v1/admin/receivables/collect/",
            {
                "source_type": "RENT",
                "source_id": subscription.id,
                "amount": "100.00",
                "payment_method": "CASH",
                "finance_account_id": self.finance_account.id,
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_admin_can_collect_remaining_security_deposit_with_security_deposit_source_type_and_upi_utr(self):
        bank_account = create_payment_collection_finance_account(
            code="RL-COLL-BANK",
            name="Main UPI / Bank Account",
            kind="BANK",
        )
        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("25.00"),  # 25% of 12000 = 3000.00
            monthly_yield_percent=Decimal("10.00"),
            performed_by=self.admin,
        )
        collect_security_deposit(
            subscription=subscription,
            amount=Decimal("2100.00"),
            performed_by=self.admin,
            reference_no="RL-DEP-INIT",
        )
        generate_monthly_demands_for_subscription(
            subscription=subscription,
            through_date=date(2026, 7, 1),
            performed_by=self.admin,
        )
        self.client.force_authenticate(user=self.admin)

        missing_utr = self.client.post(
            "/api/v1/admin/receivables/collect/",
            {
                "source_type": "SECURITY_DEPOSIT",
                "source_id": subscription.id,
                "amount": "900",
                "payment_method": "UPI",
                "finance_account_id": bank_account.id,
                "payment_date": "2026-06-06",
            },
            format="json",
        )
        self.assertEqual(missing_utr.status_code, status.HTTP_400_BAD_REQUEST)

        response = self.client.post(
            "/api/v1/admin/receivables/collect/",
            {
                "source_type": "SECURITY_DEPOSIT",
                "source_id": subscription.id,
                "amount": "900",
                "payment_method": "UPI",
                "finance_account_id": bank_account.id,
                "reference_no": "506904481928",
                "payment_date": "2026-06-06",
                "note": f"Security deposit collection for SUB-{subscription.id}",
                "idempotency_key": f"SEC-DEP-{subscription.id}-TEST",
            },
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, msg=str(response.data))
        self.assertEqual(response.data["source_type"], "SECURITY_DEPOSIT")
        self.assertEqual(response.data["demand_type"], RentLeaseDemandType.SECURITY_DEPOSIT)
        self.assertEqual(response.data["payment_method"], "UPI")
        self.assertEqual(response.data["finance_account_id"], bank_account.id)

        deposit_demand = RentLeaseBillingDemand.objects.get(
            subscription=subscription,
            demand_type=RentLeaseDemandType.SECURITY_DEPOSIT,
        )
        self.assertEqual(deposit_demand.collected_amount, Decimal("3000.00"))
        self.assertEqual(deposit_demand.status, RentLeaseDemandStatus.PAID)

        tx = RentLeaseDepositTransaction.objects.get(pk=response.data["deposit_source_transaction_id"])
        self.assertEqual(tx.amount, Decimal("900.00"))
        self.assertEqual(tx.external_reference_no, "506904481928")
        self.assertEqual(tx.finance_account_id, bank_account.id)

        # Monthly rent demands remain untouched
        monthly_collected = sum(
            d.collected_amount
            for d in RentLeaseBillingDemand.objects.filter(
                subscription=subscription,
                demand_type=RentLeaseDemandType.RENT_MONTHLY,
            )
        )
        self.assertEqual(monthly_collected, Decimal("0.00"))

    def test_collection_returns_receipt_pdf_and_customer_contact_for_rent_deposit_and_legacy(self):
        from django.core import mail
        from accounting.models import ChartOfAccount, CustomerOpeningOutstanding
        from subscriptions.models import EmailSMTPSettings
        from tests.helpers import create_customer_profile, create_customer_user

        subscription = create_rent_contract(
            customer=self.customer,
            product=self.rent_product,
            tenure_months=6,
            start_date=date(2026, 6, 1),
            security_deposit_percent=Decimal("20.00"),
            monthly_yield_percent=Decimal("10.00"),
            performed_by=self.admin,
        )
        # 1a. Security deposit receipt PDF via unified collection
        ensure_security_deposit_demand(subscription=subscription, performed_by=self.admin)
        dep_res = self._collect(subscription, amount="2400.00", reference_no="RL-DEP-RCT-900")
        self.assertEqual(dep_res.status_code, status.HTTP_201_CREATED, msg=str(dep_res.data))
        self.assertTrue(dep_res.data["receipt_pdf_path"].startswith("/admin/rent-lease-receipts/deposit-"))
        dep_pdf = self.client.get(f"/api/v1{dep_res.data['receipt_pdf_path']}")
        self.assertEqual(dep_pdf.status_code, status.HTTP_200_OK)
        self.assertEqual(dep_pdf["Content-Type"], "application/pdf")
        self.assertTrue(dep_pdf.content.startswith(b"%PDF"))

        # 1b. Rent monthly collection returns receipt metadata + working PDF + customer contact
        generate_monthly_demands_for_subscription(
            subscription=subscription,
            through_date=date(2026, 6, 1),
            performed_by=self.admin,
        )
        self.client.force_authenticate(user=self.admin)
        rent_res = self._collect(subscription, amount="1000.00", reference_no="RL-RCT-900")
        self.assertEqual(rent_res.status_code, status.HTTP_201_CREATED, msg=str(rent_res.data))
        self.assertTrue(rent_res.data["receipt_number"])
        self.assertTrue(rent_res.data["receipt_pdf_path"].startswith("/admin/rent-lease-receipts/collection-"))
        self.assertTrue(rent_res.data["receipt_pdf_filename"].endswith(".pdf"))
        self.assertEqual(rent_res.data["amount_collected"], "1000.00")
        self.assertEqual(rent_res.data["payment_method"], "CASH")
        self.assertEqual(rent_res.data["customer_id"], self.customer.id)
        self.assertEqual(rent_res.data["customer_name"], self.customer.name)
        self.assertEqual(rent_res.data["customer_phone"], self.customer.phone)

        pdf_res = self.client.get(f"/api/v1{rent_res.data['receipt_pdf_path']}")
        self.assertEqual(pdf_res.status_code, status.HTTP_200_OK)
        self.assertEqual(pdf_res["Content-Type"], "application/pdf")
        self.assertTrue(pdf_res.content.startswith(b"%PDF"))

        # 2. Legacy outstanding balance collection returns legacy receipt PDF + customer isolation
        if not ChartOfAccount.objects.filter(system_code="CUSTOMER_RECEIVABLE", is_active=True).exists():
            ChartOfAccount.objects.create(
                code="AR-1000",
                name="Accounts Receivable",
                system_code="CUSTOMER_RECEIVABLE",
                account_type="ASSET",
                is_active=True,
            )
        legacy = CustomerOpeningOutstanding.objects.create(
            customer=self.customer,
            customer_name=self.customer.name,
            phone=self.customer.phone,
            outstanding_amount=Decimal("2500.00"),
            entry_date="2026-04-01",
            outstanding_due_date="2026-04-15",
        )
        leg_res = self.client.post(
            "/api/v1/admin/receivables/collect/",
            {
                "source_type": "LEGACY_RECEIVABLE",
                "source_id": legacy.id,
                "amount": "500.00",
                "payment_method": "CASH",
                "finance_account_id": self.finance_account.id,
                "reference_no": "LEG-CASH-01",
                "payment_date": "2026-06-06",
            },
            format="json",
        )
        self.assertEqual(leg_res.status_code, status.HTTP_201_CREATED, msg=str(leg_res.data))
        self.assertTrue(leg_res.data["receipt_pdf_path"].startswith("/admin/rent-lease-receipts/legacy-"))
        self.assertEqual(leg_res.data["amount_collected"], "500.00")
        leg_pdf = self.client.get(f"/api/v1{leg_res.data['receipt_pdf_path']}")
        self.assertEqual(leg_pdf.status_code, status.HTTP_200_OK)
        self.assertEqual(leg_pdf["Content-Type"], "application/pdf")
        self.assertTrue(leg_pdf.content.startswith(b"%PDF"))

        # Cross-customer access must return 404
        other_user = create_customer_user(username="other_legacy_cust", phone="9876500112")
        create_customer_profile(user=other_user, name="Other Cust", phone="9876500112")
        self.client.force_authenticate(user=other_user)
        cust_key = f"legacy-{leg_res.data['legacy_settlement_id']}"
        denied = self.client.get(f"/api/v1/customer/rent-lease-receipts/{cust_key}/pdf/")
        self.assertEqual(denied.status_code, status.HTTP_404_NOT_FOUND)

        # 3. Hybrid Gmail SMTP accepts receipt PDF path and attaches the PDF
        EmailSMTPSettings.objects.all().delete()
        smtp = EmailSMTPSettings(
            smtp_host="smtp.gmail.com",
            smtp_port=587,
            use_tls=True,
            use_ssl=False,
            smtp_username="subidha.store@gmail.com",
            from_email="subidha.store@gmail.com",
            from_name="Subidha Furniture",
            is_enabled=True,
            is_active=True,
        )
        smtp.set_app_password("abcd efgh ijkl mnop")
        smtp.save()
        mail.outbox.clear()
        self.client.force_authenticate(user=self.admin)
        email_res = self.client.post(
            "/api/v1/reminders/whatsapp/send-email/",
            {
                "email": "receipt.buyer@gmail.com",
                "name": self.customer.name,
                "event_type": "PAYMENT_RECEIPT",
                "ref": rent_res.data["contract_reference"],
                "text": f"Payment receipt {rent_res.data['receipt_number']} attached.",
                "pdf_api_path": rent_res.data["receipt_pdf_path"],
                "pdf_filename": rent_res.data["receipt_pdf_filename"],
                "attach_pdf": True,
                "include_schedule": False,
            },
            format="json",
        )
        self.assertEqual(email_res.status_code, status.HTTP_200_OK, msg=str(email_res.data))
        self.assertTrue(email_res.data["email_sent"])
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(len(mail.outbox[0].attachments), 1)
        self.assertTrue(mail.outbox[0].attachments[0][0].endswith(".pdf"))
