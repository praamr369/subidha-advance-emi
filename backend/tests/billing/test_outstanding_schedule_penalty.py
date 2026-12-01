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

    def test_direct_sale_3_month_and_6_month_installment_split_fifo_collection_void_calendar_and_reminders(self):
        from billing.models import DirectSaleCollectionInstallment, DirectSaleInstallmentStatus
        from billing.services.billing_service import void_receipt_document
        from billing.services.direct_sale_collection_service import collect_direct_sale_payment

        start_dt = timezone.localdate()
        # 1. Configure 3 installments at default 30-day intervals on ₹8000 balance
        resp = self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/schedule-penalty/",
            {
                "outstanding_due_date": start_dt.isoformat(),
                "collection_installments_count": 3,
                "collection_interval_value": 30,
                "collection_interval_unit": "DAYS",
            },
            format="json",
        )
        self.assertEqual(resp.status_code, status.HTTP_200_OK, resp.content)
        plan = resp.data["summary"]["collection_plan"]
        self.assertEqual(plan["total_installments"], 3)
        insts = plan["installments"]
        self.assertEqual([i["amount"] for i in insts], ["2666.67", "2666.67", "2666.66"])
        self.assertEqual(insts[0]["due_date"], start_dt.isoformat())
        self.assertEqual(insts[1]["due_date"], (start_dt + timedelta(days=30)).isoformat())
        self.assertEqual(insts[2]["due_date"], (start_dt + timedelta(days=60)).isoformat())

        # Calendar emits all 3 installment events
        cal_events = fetch_dashboard_calendar_events(
            start_date=start_dt,
            end_date=start_dt + timedelta(days=65),
            user=self.admin,
        )
        ds_inst_events = [
            ev for ev in cal_events
            if ev["source_type"] == "DIRECT_SALE_DUE" and "Part " in ev["title"]
        ]
        self.assertEqual(len(ds_inst_events), 3)

        # Reminders generate for parts due on/before start_dt + 30d (Part 1 & Part 2)
        generate_payment_reminders(due_date_on_or_before=start_dt + timedelta(days=30), performed_by=self.admin)
        ds_rems = PaymentReminder.objects.filter(
            target_direct_sale=self.sale,
            reminder_type__in=[ReminderType.DIRECT_SALE_DUE, ReminderType.DIRECT_SALE_OVERDUE],
        ).order_by("due_date")
        self.assertEqual(ds_rems.count(), 2)
        self.assertEqual(ds_rems[0].amount_due, Decimal("2666.67"))

        # Collect ₹3000 -> Inst #1 PAID, Inst #2 PARTIAL, Inst #3 PENDING, next due shifts to Part #2
        coll = collect_direct_sale_payment(
            direct_sale_id=self.sale.id,
            amount=Decimal("3000.00"),
            collected_by=self.admin,
            finance_account_id=self.cash_account.id,
        )
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.outstanding_due_date, start_dt + timedelta(days=30))
        active_rows = list(
            DirectSaleCollectionInstallment.objects.filter(direct_sale=self.sale, is_active=True).order_by("installment_no")
        )
        self.assertEqual(active_rows[0].status, DirectSaleInstallmentStatus.PAID)
        self.assertEqual(active_rows[1].status, DirectSaleInstallmentStatus.PARTIAL)
        self.assertEqual(active_rows[1].paid_amount, Decimal("333.33"))
        self.assertEqual(active_rows[2].status, DirectSaleInstallmentStatus.PENDING)

        # Voiding that receipt restores all 3 installments back to PENDING & snaps due date back to Part #1
        void_receipt_document(receipt_id=coll["receipt"].id, reason="Mistake entry", performed_by=self.admin)
        self.sale.refresh_from_db()
        self.assertEqual(self.sale.outstanding_due_date, start_dt)
        for row in DirectSaleCollectionInstallment.objects.filter(direct_sale=self.sale, is_active=True):
            self.assertEqual(row.status, DirectSaleInstallmentStatus.PENDING)
            self.assertEqual(row.paid_amount, Decimal("0.00"))

        # Switch to 6 calendar-month installments starting Jan 31 -> validates month-end clamping & supersession
        resp6 = self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/schedule-penalty/",
            {
                "outstanding_due_date": "2026-01-31",
                "collection_installments_count": 6,
                "collection_interval_value": 1,
                "collection_interval_unit": "MONTHS",
            },
            format="json",
        )
        self.assertEqual(resp6.status_code, status.HTTP_200_OK, resp6.content)
        inst6 = resp6.data["summary"]["collection_plan"]["installments"]
        self.assertEqual(
            [i["due_date"] for i in inst6],
            ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30"],
        )
        self.assertEqual(sum(Decimal(i["amount"]) for i in inst6), Decimal("8000.00"))
        # Zero rows deleted — prior v1 rows remain SUPERSEDED for full audit history
        self.assertEqual(
            DirectSaleCollectionInstallment.objects.filter(
                direct_sale=self.sale,
                status=DirectSaleInstallmentStatus.SUPERSEDED,
            ).count(),
            3,
        )

    def test_create_direct_sale_with_x_paid_y_over_z_times_and_custom_split_validation(self):
        from billing.models import DirectSaleCollectionInstallment

        due1 = (timezone.localdate() + timedelta(days=15)).isoformat()
        create_resp = self.client.post(
            "/api/v1/billing/direct-sales/",
            {
                "sale_date": timezone.localdate().isoformat(),
                "customer_mode": "EXISTING",
                "customer": self.customer.id,
                "tax_mode": "NON_GST",
                "tax_calculation_mode": "NON_GST",
                "finance_account": self.cash_account.id,
                "delivery_required": False,
                "subtotal": "9500.00",
                "discount_total": "0.00",
                "taxable_total": "9500.00",
                "tax_total": "0.00",
                "grand_total": "9500.00",
                "received_total": "3500.00",
                "balance_total": "6000.00",
                "outstanding_due_date": due1,
                "collection_installments_count": 3,
                "collection_interval_value": 30,
                "collection_interval_unit": "DAYS",
                "lines": [
                    {
                        "product": self.product.id,
                        "description": "Schedule Test Sofa",
                        "quantity": "1.000",
                        "unit_price": "9500.00",
                        "discount_amount": "0.00",
                    }
                ],
            },
            format="json",
        )
        self.assertEqual(create_resp.status_code, status.HTTP_201_CREATED, create_resp.content)
        sale_id = create_resp.data["id"]
        insts = list(
            DirectSaleCollectionInstallment.objects.filter(direct_sale_id=sale_id, is_active=True).order_by("installment_no")
        )
        self.assertEqual(len(insts), 3)
        self.assertEqual([i.amount for i in insts], [Decimal("2000.00"), Decimal("2000.00"), Decimal("2000.00")])

        # Mismatched custom installment sum must fail 400
        bad_custom = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/schedule-penalty/",
            {
                "custom_installments": [
                    {"due_date": due1, "amount": "1000.00"},
                    {"due_date": (timezone.localdate() + timedelta(days=45)).isoformat(), "amount": "1000.00"},
                ]
            },
            format="json",
        )
        self.assertEqual(bad_custom.status_code, status.HTTP_400_BAD_REQUEST)

        # Matching custom split succeeds cleanly
        good_custom = self.client.post(
            f"/api/v1/billing/direct-sales/{sale_id}/schedule-penalty/",
            {
                "custom_installments": [
                    {"due_date": due1, "amount": "2500.00", "notes": "First cut"},
                    {"due_date": (timezone.localdate() + timedelta(days=45)).isoformat(), "amount": "3500.00", "notes": "Final cut"},
                ]
            },
            format="json",
        )
        self.assertEqual(good_custom.status_code, status.HTTP_200_OK, good_custom.content)
        plan_custom = good_custom.data["summary"]["collection_plan"]
        self.assertEqual(plan_custom["total_installments"], 2)
        self.assertEqual([i["amount"] for i in plan_custom["installments"]], ["2500.00", "3500.00"])

    def test_calendar_memo_auto_creates_and_updates_for_direct_sale_and_legacy_schedule_changes(self):
        from accounting.services.legacy_receivable_service import settle_legacy_receivable
        from billing.services.direct_sale_collection_service import collect_direct_sale_payment
        from system_jobs.models import DashboardMemo

        today = timezone.localdate()
        ds_d1 = today + timedelta(days=5)
        ds_d2 = today + timedelta(days=35)
        leg_d1 = today + timedelta(days=10)
        leg_d2 = today + timedelta(days=20)

        # 1. Setting 2-part schedule on DirectSale auto-creates 2 DashboardMemo entries
        self.client.post(
            f"/api/v1/billing/direct-sales/{self.sale.id}/schedule-penalty/",
            {
                "outstanding_due_date": ds_d1.isoformat(),
                "collection_installments_count": 2,
                "collection_interval_value": 30,
                "collection_interval_unit": "DAYS",
                "collection_schedule_notes": "Call customer before noon",
            },
            format="json",
        )
        ds_memos = list(
            DashboardMemo.objects.filter(source_type="DIRECT_SALE", source_id=self.sale.id).order_by("installment_no", "id")
        )
        self.assertEqual(len(ds_memos), 2)
        self.assertEqual(ds_memos[0].date, ds_d1)
        self.assertEqual(ds_memos[1].date, ds_d2)
        self.assertFalse(ds_memos[0].is_completed)
        self.assertIn("Part 1/2", ds_memos[0].title)

        # Calendar events API exposes MEMO cards with href and description
        cal = fetch_dashboard_calendar_events(
            start_date=today,
            end_date=ds_d2 + timedelta(days=5),
            user=self.admin,
        )
        memo_evs = [ev for ev in cal if ev["source_type"] == "MEMO" and f"/admin/billing/direct-sale/{self.sale.id}" == ev["href"]]
        self.assertEqual(len(memo_evs), 2)
        self.assertIn("Call customer before noon", memo_evs[0]["description"])

        # Collecting Part 1 (₹4000) updates Part 1 DashboardMemo to completed/emerald in place
        collect_direct_sale_payment(
            direct_sale_id=self.sale.id,
            amount=Decimal("4000.00"),
            collected_by=self.admin,
            finance_account_id=self.cash_account.id,
        )
        ds_memos[0].refresh_from_db()
        ds_memos[1].refresh_from_db()
        self.assertTrue(ds_memos[0].is_completed)
        self.assertEqual(ds_memos[0].color_code, "emerald")
        self.assertFalse(ds_memos[1].is_completed)

        # 2. Setting & then rescheduling Legacy Outstanding updates the SAME DashboardMemo row cleanly
        self.client.patch(
            f"/api/v1/admin/opening-balances/customers/{self.legacy.id}/",
            {
                "outstanding_due_date": leg_d1.isoformat(),
                "collection_schedule_notes": "Old ledger first visit",
            },
            format="json",
        )
        leg_memo = DashboardMemo.objects.get(source_type="LEGACY_RECEIVABLE", source_id=self.legacy.id)
        self.assertEqual(leg_memo.date, leg_d1)
        self.assertIn("5,000.00", leg_memo.title)

        # Update collection date on Legacy -> memo date moves to leg_d2 (in-place update, still 1 row!)
        self.client.patch(
            f"/api/v1/admin/opening-balances/customers/{self.legacy.id}/",
            {
                "outstanding_due_date": leg_d2.isoformat(),
                "collection_schedule_notes": "Rescheduled visit",
            },
            format="json",
        )
        self.assertEqual(
            DashboardMemo.objects.filter(source_type="LEGACY_RECEIVABLE", source_id=self.legacy.id).count(),
            1,
        )
        leg_memo.refresh_from_db()
        self.assertEqual(leg_memo.date, leg_d2)
        self.assertIn("Rescheduled visit", leg_memo.description)

        # Settling Legacy in full marks the synced DashboardMemo as Settled / completed
        settle_legacy_receivable(
            receivable_id=self.legacy.id,
            amount=Decimal("5000.00"),
            payment_method="CASH",
            finance_account_id=self.cash_account.id,
            performed_by=self.admin,
        )
        leg_memo.refresh_from_db()
        self.assertTrue(leg_memo.is_completed)
        self.assertEqual(leg_memo.color_code, "emerald")
        self.assertIn("Settled", leg_memo.description)

        # 3. Direct PATCH endpoint on /api/v1/dashboard/calendar-memos/<pk> updates manual/synced memo cleanly
        patch_resp = self.client.patch(
            f"/api/v1/dashboard/calendar-memos/{leg_memo.id}",
            {"title": "Legacy Collected Verified", "is_completed": True},
            format="json",
        )
        self.assertEqual(patch_resp.status_code, status.HTTP_200_OK, patch_resp.content)
        leg_memo.refresh_from_db()
        self.assertEqual(leg_memo.title, "Legacy Collected Verified")

    def test_penalty_assess_and_waive_update_synced_calendar_memos(self):
        from billing.services.outstanding_schedule_penalty_service import (
            assess_manual_outstanding_penalty,
            waive_outstanding_penalty,
        )
        from system_jobs.models import DashboardMemo

        self.client.force_authenticate(user=self.admin)
        due_dt = timezone.localdate() + timedelta(days=5)
        self.client.patch(
            f"/api/v1/admin/opening-balances/customers/{self.legacy.id}/",
            {"outstanding_due_date": due_dt.isoformat()},
            format="json",
        )
        memo = DashboardMemo.objects.get(source_type="LEGACY_RECEIVABLE", source_id=self.legacy.id)
        self.assertNotIn("+Penalty", memo.title)

        penalty = assess_manual_outstanding_penalty(
            source_type="LEGACY_RECEIVABLE",
            source_id=self.legacy.id,
            amount=Decimal("450.00"),
            reason="Late fee",
            performed_by=self.admin,
        )
        memo.refresh_from_db()
        self.assertIn("+Penalty ₹450.00", memo.title)
        self.assertIn("Unpaid Penalty ₹450.00", memo.description)

        waive_outstanding_penalty(
            penalty_id=penalty.id,
            waiver_reason="Waived by admin",
            performed_by=self.admin,
        )
        memo.refresh_from_db()
        self.assertNotIn("+Penalty", memo.title)
        self.assertNotIn("Unpaid Penalty", memo.description)

    def test_cancel_direct_sale_supersedes_installments_reminders_and_memos(self):
        from billing.models import (
            DirectSaleCollectionInstallment,
            DirectSaleInstallmentStatus,
        )
        from billing.services.outstanding_schedule_penalty_service import (
            configure_direct_sale_collection_schedule,
        )
        from contracts.services.operational_cancellation_service import cancel_direct_sale
        from reminders.models import PaymentReminder, ReminderStatus
        from system_jobs.models import DashboardMemo

        self.client.force_authenticate(user=self.admin)
        cancel_sale = create_direct_sale(
            payload={
                "sale_date": timezone.localdate(),
                "customer": self.customer,
                "tax_mode": "NON_GST",
                "tax_calculation_mode": "NON_GST",
                "finance_account": self.cash_account,
                "delivery_required": True,
                "received_total": Decimal("0.00"),
                "lines": [
                    {
                        "product": self.product,
                        "description": "Cancellable Sofa",
                        "quantity": Decimal("1.000"),
                        "unit_price": Decimal("6000.00"),
                        "discount_amount": Decimal("0.00"),
                    }
                ],
            },
            created_by=self.admin,
        )
        confirm_direct_sale(direct_sale_id=cancel_sale.id, confirmed_by=self.admin)
        cancel_sale, _ = finalize_direct_sale_invoice(
            direct_sale_id=cancel_sale.id,
            finalized_by=self.admin,
        )

        first_due = timezone.localdate() + timedelta(days=2)
        configure_direct_sale_collection_schedule(
            direct_sale_id=cancel_sale.id,
            installments_count=3,
            interval_value=1,
            interval_unit="MONTHS",
            first_due_date=first_due,
            performed_by=self.admin,
        )
        generate_payment_reminders(due_date_on_or_before=first_due + timedelta(days=5))
        self.assertTrue(
            PaymentReminder.objects.filter(
                target_direct_sale_id=cancel_sale.id,
                status=ReminderStatus.PENDING,
            ).exists()
        )

        cancel_direct_sale(
            direct_sale_id=cancel_sale.id,
            actor=self.admin,
            reason="Customer cancelled order prior to collection",
        )
        insts = list(DirectSaleCollectionInstallment.objects.filter(direct_sale_id=cancel_sale.id))
        self.assertEqual(len(insts), 3)
        self.assertTrue(all((not row.is_active) and row.status == DirectSaleInstallmentStatus.SUPERSEDED for row in insts))

        self.assertFalse(
            PaymentReminder.objects.filter(
                target_direct_sale_id=cancel_sale.id,
                status__in=[ReminderStatus.DRAFT, ReminderStatus.PENDING],
            ).exists()
        )
        memos = list(DashboardMemo.objects.filter(source_type="DIRECT_SALE", source_id=cancel_sale.id))
        self.assertEqual(len(memos), 3)
        self.assertTrue(
            all(
                m.is_completed and m.color_code == "slate" and m.title.startswith("[Cancelled/Closed] ")
                for m in memos
            )
        )

    def test_schedule_variance_surfaces_when_sale_balance_changes(self):
        from billing.services.outstanding_schedule_penalty_service import (
            build_penalty_summary_for_target,
            configure_direct_sale_collection_schedule,
        )

        first_due = timezone.localdate() + timedelta(days=4)
        configure_direct_sale_collection_schedule(
            direct_sale_id=self.sale.id,
            installments_count=2,
            interval_value=30,
            interval_unit="DAYS",
            first_due_date=first_due,
            performed_by=self.admin,
        )
        DirectSale.objects.filter(pk=self.sale.id).update(
            grand_total=Decimal("9500.00"),
            balance_total=Decimal("9500.00"),
        )
        summary = build_penalty_summary_for_target(
            source_type="DIRECT_SALE",
            source_id=self.sale.id,
        )
        plan = summary["collection_plan"]
        self.assertEqual(plan["remaining_scheduled_total"], "8000.00")
        self.assertEqual(plan["schedule_variance"], "1500.00")
