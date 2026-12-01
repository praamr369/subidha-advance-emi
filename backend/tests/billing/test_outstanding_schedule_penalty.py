from datetime import date, timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from accounting.models import (
    ChartOfAccount,
    ChartOfAccountType,
    CustomerOpeningOutstanding,
    FinanceAccount,
    FinanceAccountKind,
)
from accounting.services.document_sequence_service import DocumentType
from accounting.services.opening_balance_migration_service import create_customer_opening_outstanding
from billing.models import (
    DirectSale,
    OutstandingPenalty,
    OutstandingPenaltyMode,
    OutstandingPenaltyStatus,
)
from billing.services.billing_service import (
    confirm_direct_sale,
    create_direct_sale,
    finalize_direct_sale_invoice,
)
from billing.services.outstanding_ledger_service import (
    OutstandingLedgerFilters,
    build_outstanding_ledger,
)
from inventory.models import InventoryItem
from reminders.models import PaymentReminder, ReminderType
from reminders.services.reminder_generation_service import generate_payment_reminders
from subscriptions.services.dashboard_calendar_service import fetch_dashboard_calendar_events
from tests.helpers import (
    create_admin_user,
    create_customer_profile,
    create_product,
    ensure_document_numbering_profile_for_date,
    ensure_test_accounting_posting_prerequisites,
    ensure_test_collection_purpose_mapping,
)


class OutstandingSchedulePenaltyTests(APITestCase):
    def setUp(self):
        super().setUp()
        self.admin = create_admin_user(username="sched_penalty_admin", phone="9444000011")
        self.client.force_authenticate(user=self.admin)
        ensure_test_accounting_posting_prerequisites(performed_by=self.admin)
        ensure_document_numbering_profile_for_date(DocumentType.DIRECT_SALE, timezone.localdate(), performed_by=self.admin)
        ensure_document_numbering_profile_for_date(DocumentType.TAX_INVOICE, timezone.localdate(), performed_by=self.admin)

        self.customer = create_customer_profile(name="Schedule Test Customer", phone="7444000011")
        self.product = create_product(
            name="Schedule Test Sofa",
            product_code="SCHED-SOFA-001",
            base_price=Decimal("10000.00"),
        )
        InventoryItem.objects.create(
            product=self.product,
            sku="SCHED-SOFA-SKU-001",
            opening_stock_qty=Decimal("5.000"),
            reorder_level_qty=Decimal("1.000"),
            standard_unit_cost=Decimal("7000.00"),
        )
        cash_chart = ChartOfAccount.objects.create(
            code="SCHED-CASH-101",
            name="Schedule Test Cash",
            account_type=ChartOfAccountType.ASSET,
        )
        self.cash_account = FinanceAccount.objects.create(
            name="Schedule Cash Desk",
            kind=FinanceAccountKind.CASH,
            chart_account=cash_chart,
            opening_balance=Decimal("0.00"),
            is_real_settlement_account=True,
        )
        ensure_test_collection_purpose_mapping(finance_account=self.cash_account)

        self.sale = create_direct_sale(
            payload={
                "sale_date": timezone.localdate(),
                "customer": self.customer,
                "tax_mode": "NON_GST",
                "tax_calculation_mode": "NON_GST",
                "finance_account": self.cash_account,
                "delivery_required": False,
                "received_total": Decimal("2000.00"),
                "lines": [
                    {
                        "product": self.product,
                        "description": "Schedule Test Sofa",
                        "quantity": Decimal("1.000"),
                        "unit_price": Decimal("10000.00"),
                        "discount_amount": Decimal("0.00"),
                    }
                ],
            },
            created_by=self.admin,
        )
        confirm_direct_sale(direct_sale_id=self.sale.id, confirmed_by=self.admin)
        self.sale, _ = finalize_direct_sale_invoice(direct_sale_id=self.sale.id, finalized_by=self.admin)

        self.legacy = create_customer_opening_outstanding(
            customer_name="Legacy Schedule Customer",
            phone="7444000022",
            amount=Decimal("5000.00"),
            entry_date=timezone.localdate() - timedelta(days=20),
            notes="Migrated ledger",
            actor=self.admin,
        )

    def test_direct_sale_schedule_manual_penalty_collect_and_waive_flow(self):
        overdue_date = (timezone.localdate() - timedelta(days=5)).isoformat()
        resp = self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/schedule-penalty/",
            {
                "outstanding_due_date": overdue_date,
                "collection_schedule_notes": "Customer promised full balance",
                "penalty_enabled": True,
                "penalty_mode": OutstandingPenaltyMode.DAILY_FIXED,
                "penalty_rate_or_amount": "50.00",
                "penalty_grace_days": 2,
                "penalty_notes": "₹50/day after 2-day grace",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        summary = resp.data["summary"]
        # 5 overdue days - 2 grace days = 3 chargeable days * 50 = 150.00 suggested, but 0 assessed automatically!
        self.assertEqual(summary["outstanding_due_date"], overdue_date)
        self.assertEqual(summary["suggestion"]["suggested_amount"], "150.00")
        self.assertEqual(summary["penalty_totals"]["assessed_total"], "0.00")
        self.assertEqual(OutstandingPenalty.objects.count(), 0)

        # Assess penalty manually
        assess_resp = self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/assess-penalty/",
            {
                "amount": "150.00",
                "reason": "Missed scheduled date by 5 days",
                "post_to_ledger": True,
            },
            format="json",
        )
        self.assertEqual(assess_resp.status_code, status.HTTP_201_CREATED, assess_resp.content)
        penalty_id = assess_resp.data["penalty_id"]
        penalty = OutstandingPenalty.objects.get(pk=penalty_id)
        self.assertEqual(penalty.amount, Decimal("150.00"))
        self.assertEqual(penalty.status, OutstandingPenaltyStatus.ASSESSED)
        self.assertIsNotNone(penalty.assessed_journal_entry_id)
        self.assertEqual(penalty.assessed_journal_entry.status, "POSTED")

        # Partial collection of ₹100.00 via Cash desk
        collect_resp = self.client.post(
            f"/api/v1/admin/outstandings/penalties/{penalty_id}/collect/",
            {
                "amount": "100.00",
                "finance_account_id": self.cash_account.id,
                "reference_no": "PEN-RCPT-1",
            },
            format="json",
        )
        self.assertEqual(collect_resp.status_code, status.HTTP_200_OK, collect_resp.content)
        penalty.refresh_from_db()
        self.assertEqual(penalty.paid_amount, Decimal("100.00"))
        self.assertEqual(penalty.balance_remaining, Decimal("50.00"))
        self.assertEqual(penalty.status, OutstandingPenaltyStatus.PARTIALLY_PAID)

        # Waive remaining ₹50.00
        waive_resp = self.client.post(
            f"/api/v1/admin/outstandings/penalties/{penalty_id}/waive/",
            {"waiver_reason": "Settled remaining on negotiation"},
            format="json",
        )
        self.assertEqual(waive_resp.status_code, status.HTTP_200_OK, waive_resp.content)
        penalty.refresh_from_db()
        self.assertEqual(penalty.waived_amount, Decimal("50.00"))
        self.assertEqual(penalty.balance_remaining, Decimal("0.00"))
        self.assertEqual(penalty.status, OutstandingPenaltyStatus.PAID)

    def test_percent_over_100_rejected_and_principal_settled_with_unpaid_penalty_stays_visible_until_cleared(self):
        # 1. Percentage rate > 100 must be rejected
        bad_resp = self.client.post(
            f"/api/v1/admin/outstandings/DIRECT_SALE/{self.sale.id}/penalty-setup/",
            {
                "penalty_enabled": True,
                "penalty_mode": OutstandingPenaltyMode.PERCENT,
                "penalty_rate_or_amount": "150.00",
            },
            format="json",
        )
        self.assertEqual(bad_resp.status_code, status.HTTP_400_BAD_REQUEST)

        # 2. Schedule due date today -> create DUE reminder, then move due date to overdue -> overdue supersedes DUE
        today = timezone.localdate()
        self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/schedule-penalty/",
            {"outstanding_due_date": today.isoformat()},
            format="json",
        )
        generate_payment_reminders(due_date_on_or_before=today, performed_by=self.admin)
        due_rem = PaymentReminder.objects.get(
            target_direct_sale=self.sale,
            reminder_type=ReminderType.DIRECT_SALE_DUE,
        )
        self.assertEqual(due_rem.status, "PENDING")

        # Assess ₹300 penalty and reschedule to 2 days ago (overdue)
        assess_resp = self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/assess-penalty/",
            {"amount": "300.00", "reason": "Manual default fee", "post_to_ledger": True},
            format="json",
        )
        self.assertEqual(assess_resp.status_code, status.HTTP_201_CREATED)
        pen_id = assess_resp.data["penalty_id"]

        overdue_dt = today - timedelta(days=2)
        self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/schedule-penalty/",
            {"outstanding_due_date": overdue_dt.isoformat()},
            format="json",
        )
        due_rem.refresh_from_db()
        self.assertEqual(due_rem.status, "CANCELLED")

        generate_payment_reminders(due_date_on_or_before=today, performed_by=self.admin)
        overdue_rem = PaymentReminder.objects.get(
            target_direct_sale=self.sale,
            reminder_type=ReminderType.DIRECT_SALE_OVERDUE,
        )
        self.assertEqual(overdue_rem.status, "PENDING")

        # 3. Collect principal in full (₹8000): reminder must STAY open and row must stay visible because ₹300 penalty is still unpaid
        from billing.services.direct_sale_collection_service import collect_direct_sale_payment

        collect_direct_sale_payment(
            direct_sale_id=self.sale.id,
            amount=Decimal("8000.00"),
            collected_by=self.admin,
            finance_account_id=self.cash_account.id,
        )
        overdue_rem.refresh_from_db()
        self.assertEqual(overdue_rem.status, "PENDING")

        ledger = build_outstanding_ledger(filters=OutstandingLedgerFilters(operation="direct_sale", page_size=50))
        ds_row = next((r for r in ledger["results"] if r["id"] == f"DIRECT-SALE-{self.sale.id}"), None)
        self.assertIsNotNone(ds_row)
        self.assertEqual(ds_row["outstanding_amount"], "0.00")
        self.assertEqual(ds_row["penalty_outstanding"], "300.00")

        # 4. Waive the remaining ₹300 penalty -> open overdue reminder auto-cancels
        waive_resp = self.client.post(
            f"/api/v1/admin/outstandings/penalties/{pen_id}/waive/",
            {"waiver_reason": "Cleared after principal settlement"},
            format="json",
        )
        self.assertEqual(waive_resp.status_code, status.HTTP_200_OK)
        overdue_rem.refresh_from_db()
        self.assertEqual(overdue_rem.status, "CANCELLED")

    def test_legacy_schedule_penalty_calendar_and_strict_reminders(self):
        today = timezone.localdate()
        ds_due = today - timedelta(days=3)
        leg_due = today + timedelta(days=2)

        # Set overdue schedule date on DirectSale
        r1 = self.client.post(
            f"/api/v1/admin/outstandings/DIRECT_SALE/{self.sale.id}/penalty-setup/",
            {
                "outstanding_due_date": ds_due.isoformat(),
                "penalty_enabled": True,
                "penalty_mode": OutstandingPenaltyMode.FIXED,
                "penalty_rate_or_amount": "250.00",
                "penalty_grace_days": 0,
            },
            format="json",
        )
        self.assertEqual(r1.status_code, status.HTTP_200_OK, r1.content)
        # Assess a ₹250 penalty on Direct Sale
        r2 = self.client.post(
            f"/api/v1/admin/outstandings/DIRECT_SALE/{self.sale.id}/assess-penalty/",
            {"amount": "250.00", "reason": "Strict overdue Direct Sale fee", "post_to_ledger": True},
            format="json",
        )
        self.assertEqual(r2.status_code, status.HTTP_201_CREATED, r2.content)

        # Set scheduled due date on Legacy Opening Outstanding via opening-balances PATCH
        r3 = self.client.patch(
            f"/api/v1/admin/opening-balances/customers/{self.legacy.id}/",
            {
                "outstanding_due_date": leg_due.isoformat(),
                "collection_schedule_notes": "Follow up next week",
                "penalty_enabled": True,
                "penalty_mode": OutstandingPenaltyMode.PERCENT,
                "penalty_rate_or_amount": "5.00",
            },
            format="json",
        )
        self.assertEqual(r3.status_code, status.HTTP_200_OK, r3.content)
        self.assertEqual(r3.data["outstanding_due_date"], leg_due.isoformat())

        # Outstandings register reflects scheduled dates, strict flag & unpaid penalty
        ledger = build_outstanding_ledger(filters=OutstandingLedgerFilters(page_size=50))
        ds_row = next(r for r in ledger["results"] if r["id"] == f"DIRECT-SALE-{self.sale.id}")
        leg_row = next(r for r in ledger["results"] if r["id"] == f"LEGACY-OUT-{self.legacy.id}")
        self.assertEqual(ds_row["due_date"], ds_due.isoformat())
        self.assertEqual(ds_row["penalty_outstanding"], "250.00")
        self.assertEqual(ds_row["total_with_penalty"], "8250.00")
        self.assertIn("STRICT_DIRECT_SALE_OVERDUE", ds_row["risk_flags"])
        self.assertEqual(leg_row["due_date"], leg_due.isoformat())
        self.assertTrue(leg_row["is_due_date_scheduled"])

        # Calendar emits events on scheduled dates
        cal_ds = fetch_dashboard_calendar_events(
            start_date=ds_due - timedelta(days=1),
            end_date=leg_due + timedelta(days=1),
            user=self.admin,
        )
        self.assertTrue(
            any(ev["source_type"] == "DIRECT_SALE_DUE" and ev["date"] == ds_due.isoformat() for ev in cal_ds),
            f"Expected DIRECT_SALE_DUE in {cal_ds}",
        )
        self.assertTrue(
            any(ev["source_type"] == "LEGACY_DUE" and ev["date"] == leg_due.isoformat() for ev in cal_ds),
            f"Expected LEGACY_DUE in {cal_ds}",
        )

        # Reminder generation creates strict DIRECT_SALE_OVERDUE (including penalty) & LEGACY_DUE
        gen = generate_payment_reminders(due_date_on_or_before=leg_due, performed_by=self.admin)
        self.assertGreaterEqual(gen["created_count"], 2)
        ds_rem = PaymentReminder.objects.filter(
            target_direct_sale=self.sale,
            reminder_type=ReminderType.DIRECT_SALE_OVERDUE,
        ).first()
        self.assertIsNotNone(ds_rem)
        self.assertTrue(ds_rem.is_strict)
        self.assertEqual(ds_rem.amount_due, Decimal("8250.00"))
        self.assertEqual(ds_rem.due_date, ds_due)

        leg_rem = PaymentReminder.objects.filter(
            target_opening_outstanding=self.legacy,
            reminder_type=ReminderType.LEGACY_DUE,
        ).first()
        self.assertIsNotNone(leg_rem)
        self.assertEqual(leg_rem.amount_due, Decimal("5000.00"))
        self.assertEqual(leg_rem.due_date, leg_due)
