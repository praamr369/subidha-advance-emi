import { ROUTES } from "@/lib/routes";

export type AdminRouteRegistryItem = {
  label: string;
  href: string;
  group: string;
  permission: "ADMIN";
  description: string;
  status: "active" | "deferred";
  badgeSource?: string;
  children?: AdminRouteRegistryItem[];
};

function item(
  group: string,
  label: string,
  href: string,
  description: string,
  options: Partial<Pick<AdminRouteRegistryItem, "badgeSource" | "children" | "status">> = {}
): AdminRouteRegistryItem {
  return {
    label,
    href,
    group,
    permission: "ADMIN",
    description,
    status: options.status ?? "active",
    badgeSource: options.badgeSource,
    children: options.children,
  };
}

// â”€â”€ Navigation v2 â€” 14 canonical modules â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
// Group order here matches the canonical business module taxonomy:
//   docs/architecture/admin-module-taxonomy.md
//   docs/architecture/admin-route-migration-map.md
//
// Rules:
//  - All routes must remain reachable (no path deletions).
//  - Items moved between groups here are navigation-only changes.
//  - Items marked migrate_then_alias in the migration map still point to the
//    current legacy paths until canonical path aliases are created (Phase 2+).
//  - Manufacturing is kept as group 15 (not in canonical 14) until a decision
//    to merge or expand it is made.

export const ADMIN_ROUTE_TREE: AdminRouteRegistryItem[] = [
  // â”€â”€ 1. Command Center â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  item("Command Center", "Admin Dashboard", ROUTES.admin.dashboard, "Daily overview, critical KPIs, urgent queues, and quick actions."),
  item(
    "Command Center",
    "Today",
    ROUTES.admin.today,
    "Solopreneur morning brief, action queues, and end-of-day close."
  ),
  item("Command Center", "Today Work / Operations", ROUTES.admin.todayWork, "Daily exception and action queue.", { badgeSource: "today_work_count" }),
  item("Command Center", "Operations Command Center", ROUTES.admin.operationsCommandCenter, "Cross-module operational controls."),
  item("Command Center", "Global Search", ROUTES.admin.globalSearch, "Search across customers, contracts, payments, and operations."),
  item("Command Center", "Notifications", ROUTES.admin.notifications, "In-app system alerts, job outcomes, and operational signals.", { badgeSource: "unread_count" }),
  item("Command Center", "AI Assistant", ROUTES.admin.aiAssistant, "Read-only internal knowledge assistant with source citations."),
  item("Command Center", "AI Readiness", ROUTES.admin.aiReadiness, "AI feature flags, retrieval posture, and safety readiness checks."),
  item("Command Center", "AI Query Log", ROUTES.admin.aiQueryLog, "AI assistant query history and response audit trail."),
  item("Command Center", "AI Sources", ROUTES.admin.aiSources, "AI knowledge source configuration and ingestion status."),
  item("Command Center", "ERP Home", ROUTES.admin.erp, "Unified ERP command center."),
  item("Command Center", "Operations Hub", ROUTES.admin.operations, "Operations landing page."),
  item("Command Center", "Documents", ROUTES.admin.documents, "Document repository and management."),
  item("Command Center", "Close Cockpit", ROUTES.admin.closeCockpit, "End-of-day close cockpit for all operational modules."),

  // â”€â”€ 2. Profiles & Parties â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Phase 2: canonical /admin/profiles/* routes are now live as redirect aliases.
  item("Profiles & Parties", "Profiles Hub", ROUTES.admin.profiles, "Master identity landing page for all profile sub-modules."),
  item("Profiles & Parties", "Partners", ROUTES.admin.profilesPartners, "Partner register and identity cockpit.", {
    children: [
      item("Profiles & Parties", "Collection Requests", ROUTES.admin.partnersCollectionRequests, "Unified approval queue for partner-submitted collection reports and payment requests. Review, approve, or reject.", {
        badgeSource: "queue.partner_collection_requests_pending",
      }),
    ],
  }),
  item("Profiles & Parties", "Vendors", ROUTES.admin.profilesVendors, "Vendor identity register. Procurement operations remain under Purchases & Vendors."),
  item("Profiles & Parties", "Staff Profiles", ROUTES.admin.profilesStaff, "Staff identity and HR context. Payroll operations remain under HR & Staff."),
  item("Profiles & Parties", "Branches", ROUTES.admin.profilesBranches, "Branch identity and operational status."),
  item("Profiles & Parties", "Branch Reporting", ROUTES.admin.branchReporting, "Branch-level performance and operational reporting."),
  item("Profiles & Parties", "Partners Workspace", ROUTES.admin.partnersWorkspace, "Partner operations workspace."),
  item("Profiles & Parties", "Partner Commissions", ROUTES.admin.partnersCommissions, "Partner commission ledger and earnings."),
  item("Profiles & Parties", "Partner Payment Requests", "/admin/partner-payment-requests", "Partner payment request queue."),

  // â”€â”€ 3. CRM & Customers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Phase 6: CRM & Customers owns customer lifecycle, demands, follow-up, KYC, 
  // public enquiries, support intake, and subscription request approval.
  item("CRM & Customers", "CRM Workspace", ROUTES.admin.crmWorkspace, "Operational CRM hub with customer profiles, lead management, follow-ups, and KYC queue."),
  item("CRM & Customers", "Customers", ROUTES.admin.profilesCustomers, "Customer register and identity cockpit.", {
    children: [
      item("CRM & Customers", "Party Master", ROUTES.admin.profilesParties, "Party-centric 360 records across customers, partners, vendors, and staff."),
      item("CRM & Customers", "KYC", ROUTES.admin.crmKyc, "KYC review queue.", { badgeSource: "queue.customer_kyc_pending" }),
      item("CRM & Customers", "AML Screening", ROUTES.admin.amlScreening, "Anti-Money Laundering screening records and PEP flag management."),
      item("CRM & Customers", "KYC Re-verification Queue", ROUTES.admin.kycReverification, "KYC documents expiring soon or overdue for re-verification.", { badgeSource: "kyc_reverification_count" }),
      item("CRM & Customers", "KYC Expiry Notifications", ROUTES.admin.kycExpiryNotifications, "Preview and send email reminders to customers with expiring KYC documents."),
      item("CRM & Customers", "Customer Disputes", ROUTES.admin.crmDisputes, "Manage customer complaints and dispute resolution workflow."),
    ]
  }),
  item("CRM & Customers", "Leads", ROUTES.admin.crmLeads, "Lead register.", {
    children: [
      item("CRM & Customers", "Follow-ups", ROUTES.admin.crmFollowUps, "Follow-up tasks.", { badgeSource: "due_followups_count" }),
      item("CRM & Customers", "Lead Conversion", "/admin/crm/leads/conversion", "Convert leads to registered customers with automatic mapping and tracking through the fulfillment pipeline."),
      item("CRM & Customers", "Lead Registration", "/admin/crm/leads/register", "Track registered customers and their conversions across all subscription types (EMI, RENT, LEASE) and direct sales."),
    ]
  }),
  item("CRM & Customers", "CRM Dashboard", ROUTES.admin.crmDashboard, "CRM operational dashboard with key metrics."),
  item("CRM & Customers", "CRM Leaderboard", ROUTES.admin.crmLeaderboard, "Sales and partner performance leaderboard."),
  item("CRM & Customers", "CRM Analytics", "/admin/crm/analytics", "Unified analytics: current metrics, conversion funnel, product performance, and historical trends with customizable date ranges."),
  item("CRM & Customers", "Customers Create", ROUTES.admin.customersCreate, "Create a new customer record."),
  item("CRM & Customers", "Defaulters", ROUTES.admin.defaulters, "Defaulter watchlist and escalation queue."),
  item("CRM & Customers", "Online Requests", ROUTES.admin.requestsOnlineRequests, "Online enquiry and request queue from public-facing channels."),
  item("CRM & Customers", "Requests Hub", ROUTES.admin.requestsHub, "Unified request intake hub. Request intake only â€” no financial posting from this page.", {
    children: [
      item("CRM & Customers", "Support", ROUTES.admin.requestsSupport, "Customer support intake. Request intake â€” service execution remains in Service Desk.", { badgeSource: "open_support_ticket_count" }),
      item("CRM & Customers", "Subscription Requests", ROUTES.admin.requestsSubscriptions, "Controlled approval queue for subscription requests. No silent contract/payment creation.", { badgeSource: "queue.subscription_requests_pending" }),
      item("CRM & Customers", "Product Requests", ROUTES.admin.subscriptionRequests, "Controlled approval queue for product requests (e.g. direct sale requests).", { badgeSource: "queue.product_requests_pending" }),
    ]
  }),

  // â”€â”€ 4. Sales & Contracts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Rent/lease contract items are included here (canonical route family:
  // /admin/subscriptions, /admin/rent-lease). Collection/delivery sub-tasks
  // for rent/lease live under Collections & Cashier and Delivery & Service.
  item("Sales & Contracts", "Sales Workspace", ROUTES.admin.salesWorkspace, "Sales pipeline and fulfillment handoff."),
  item("Sales & Contracts", "Advance EMI / Subscriptions", `${ROUTES.admin.subscriptions}?plan_type=EMI`, "Advance EMI subscription register.", { badgeSource: "queue.contract_approvals_pending" }),
  item("Sales & Contracts", "Prepayment & Advance Delivery", ROUTES.admin.subscriptions, "Advance EMI prepayment unlock â€” customers pay 60-70% of remaining EMIs to get product delivered immediately (no promotional benefit selection).", { badgeSource: "queue.contract_activation_pending" }),
  item("Sales & Contracts", "Create Advance EMI Contract", ROUTES.admin.subscriptionsAdvanceEmiCreate, "Create an Advance EMI contract."),
  item("Sales & Contracts", "Direct Sale", ROUTES.admin.billingDirectSaleWorkspace, "Direct-sale billing workspace and register."),
  item("Sales & Contracts", "Create Direct Sale Invoice", ROUTES.admin.billingDirectSaleCreate, "Open full-page direct-sale invoice creation."),
  item("Sales & Contracts", "B2B Vendor Sales", ROUTES.admin.billingB2bSales, "B2B wholesale sales & stock transfers to vendors at PIM wholesale rates (GST & Non-GST bills)."),
  item("Sales & Contracts", "Billing / Invoices / Receipts", ROUTES.admin.billing, "Billing cockpit for invoices, receipts, document registers, and returns.", {
    children: [
      item("Sales & Contracts", "Invoices", ROUTES.admin.billingInvoices, "Invoice register."),
      item("Sales & Contracts", "Receipts", ROUTES.admin.billingReceipts, "Receipt register."),
      item("Sales & Contracts", "Document Register", ROUTES.admin.billingRegister, "Billing document register."),
      item("Sales & Contracts", "Credit Notes", ROUTES.admin.billingCreditNotes, "Credit note register."),
      item("Sales & Contracts", "Debit Notes", ROUTES.admin.billingDebitNotes, "Debit note register."),
    ],
  }),
  item("Sales & Contracts", "Billing Cashbook", ROUTES.admin.billingCashBook, "Billing cashbook register."),
  item("Sales & Contracts", "Billing Dailybook", ROUTES.admin.billingDailyBook, "Billing daily register."),
  item("Sales & Contracts", "Billing Contracts", ROUTES.admin.billingContracts, "Contract billing register."),
  item("Sales & Contracts", "Billing Reversals", ROUTES.admin.billingReversals, "Billing reversal register."),
  item("Sales & Contracts", "Billing Reversal Workbench", ROUTES.admin.billingReversalWorkbench, "Reversal workbench for billing documents."),
  item("Sales & Contracts", "EMIs Pending", ROUTES.admin.emisPending, "Pending EMI installment queue."),
  item("Sales & Contracts", "Contract Amendments", ROUTES.admin.contractAmendments, "Admin decision register for amendment requests.", {
    children: [
      item("Sales & Contracts", "Product Recontract Report", ROUTES.admin.contractAmendmentsRecontractReport, "Read-only evidence report for recontract previews and addendum eligibility."),
      item("Sales & Contracts", "New Amendment", ROUTES.admin.contractAmendmentsNew, "Create a new contract amendment request."),
    ],
  }),
  item("Sales & Contracts", "Schemes", ROUTES.admin.schemes, "Scheme configuration and management."),
  item("Sales & Contracts", "Reviews", ROUTES.admin.reviews, "Customer review and feedback register."),

  // Rent / lease contract sub-section
  item("Sales & Contracts", "Rent/Lease Cockpit", ROUTES.admin.rentLease, "Rent and lease cockpit."),
  item("Sales & Contracts", "Rental Assets", ROUTES.admin.rentLeaseAssets, "Every physical rental unit — on hire, back from hire, under repair — with release to available."),
  item("Sales & Contracts", "Rent Contracts", `${ROUTES.admin.subscriptions}?plan_type=RENT`, "Rent contract register."),
  item("Sales & Contracts", "Lease Contracts", `${ROUTES.admin.subscriptions}?plan_type=LEASE`, "Lease contract register."),
  item("Sales & Contracts", "Create Rent", ROUTES.admin.subscriptionsRentCreate, "Create a rent contract."),
  item("Sales & Contracts", "Create Lease", ROUTES.admin.subscriptionsLeaseCreate, "Create a lease contract."),
  item("Sales & Contracts", "Monthly Demands", `${ROUTES.admin.emis}?plan_type=RENT_LEASE`, "Rent and lease monthly demand visibility."),

  // ── 5. SFEMI Control ─────────────────────────────────────────
  // Phase 3: canonical /admin/lucky-plan/* routes are now live as redirect aliases.
  // Legacy paths remain active:
  //   /admin/batches      â†’ /admin/lucky-plan/batches  (migrate_then_alias)
  //   /admin/lucky-ids    â†’ /admin/lucky-plan/lucky-ids (migrate_then_alias)
  //   /admin/lucky-draws  â†’ /admin/lucky-plan/draws    (migrate_then_alias)
  // Winners route is implemented as a read-only register page.
  item("SFEMI Control", "SFEMI Control", ROUTES.admin.luckyPlanControl, "SFEMI hub: batches, SFEMI IDs, promotional benefits, and audit evidence.", { badgeSource: "pending_draw_count" }),
  item("SFEMI Control", "Batches", ROUTES.admin.luckyPlanBatches, "Batch lifecycle and promotional benefit scope.", { badgeSource: "pending_draw_count" }),
  item("SFEMI Control", "SFEMI IDs", ROUTES.admin.luckyPlanLuckyIds, "SFEMI ID register and allocation grid."),
  item("SFEMI Control", "SFEMI Benefits", ROUTES.admin.luckyPlanDraws, "Promotional benefit schedule and execution evidence.", { badgeSource: "pending_draw_count" }),
  item("SFEMI Control", "Benefit Recipients", ROUTES.admin.luckyPlanWinners, "Promotional benefit recipient visibility and EMI waiver audit trail."),
  item("SFEMI Control", "Analytics", ROUTES.admin.luckyPlanAnalytics, "Promotional benefit performance metrics: recipients, waiver totals, success rate."),
  item("SFEMI Control", "Benefit Audit", ROUTES.admin.luckyPlanDrawAudit, "Cryptographic promotional benefit audit trail and evidence."),
  item("SFEMI Control", "Benefit Authorisations", ROUTES.admin.luckyPlanDrawAuthorisations, "Promotional benefit authorisation queue and approval workflow."),
  item("SFEMI Control", "Waiver Settlements", ROUTES.admin.luckyPlanWaiverSettlements, "Promotional benefit waiver settlement processing and tracking."),
  item("SFEMI Control", "Create Benefit Selection", ROUTES.admin.luckyDrawsCreate, "Create a new promotional benefit selection."),
  item("SFEMI Control", "Create SFEMI Batch", ROUTES.admin.batchesCreate, "Create a new SFEMI batch."),

  // â”€â”€ 6. Collections & Cashier â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  item("Collections & Cashier", "Collection", ROUTES.admin.financeCollect, "Unified collection workspace.", { badgeSource: "overdue_count" }),
  item("Collections & Cashier", "Payments", ROUTES.admin.payments, "Payment register."),
  item("Collections & Cashier", "Settlements", ROUTES.admin.settlements, "Bank statement and UPI settlement evidence imports with manual allocations."),
  item("Collections & Cashier", "Day Closes", ROUTES.admin.settlementsDayCloses, "Cashier day close."),
  item("Collections & Cashier", "Cashier Variance Monitor", ROUTES.admin.settlementsCashierVariance, "List day-close cash variance breaches and dispatch escalation emails to management."),
  item("Collections & Cashier", "Collections Hub", ROUTES.admin.collections, "Collection operations landing page."),
  item("Collections & Cashier", "Collection Control Center", ROUTES.admin.collectionsControlCenter, "Collection control center with queue management."),
  item("Collections & Cashier", "Bank Imports", ROUTES.admin.settlementsBankImports, "Bank statement import and matching."),
  item("Collections & Cashier", "UPI Imports", ROUTES.admin.settlementsUpiImports, "UPI settlement import and matching."),
  item("Collections & Cashier", "Cashier Close", ROUTES.admin.paymentsCashierClose, "Cashier close and cash handover."),
  item("Collections & Cashier", "Payment Reversals", ROUTES.admin.paymentsReversals, "Payment reversal register."),
  item("Collections & Cashier", "Reminders", ROUTES.admin.reminders, "Payment reminder configuration and queue.", {
    children: [
      item("Collections & Cashier", "Payment Reminders", ROUTES.admin.remindersPaymentReminders, "Automated payment reminder dispatch."),
      item("Collections & Cashier", "WhatsApp Outbox", ROUTES.admin.remindersWhatsApp, "Click-to-send WhatsApp messages for receipts, deliveries, draws and reminders."),
      item("Collections & Cashier", "Reminder Templates", ROUTES.admin.remindersTemplates, "Reminder message templates."),
    ],
  }),

  // â”€â”€ 7. Finance Operations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Finance Operations = source-of-money workflow records.
  // Answers: who owes money, who gets money, what came in/out, what is pending.
  // Does NOT include COA, journals, accounting periods, trial balance, P&L,
  // or balance sheet â€” those are Accounting & Reconciliation.
  item("Finance Operations", "Finance Control Center", "/admin/finance-control", "Unified solopreneur finance control center.", { badgeSource: "outstanding_count" }),
  item("Finance Operations", "Owner Fund Injections", ROUTES.admin.financeOwnerFunds, "Record capital injections or owner loans into the business. Every entry posts a real double-entry journal."),
  item("Finance Operations", "Finance Workspace", ROUTES.admin.finance, "Finance source workflow workspace: receivables, payables, deposits, commissions, payouts, and reversals.", { badgeSource: "today_work_count" }),
  item("Finance Operations", "Daily Close", ROUTES.admin.financeDailyClose, "Solopreneur end of day unified closing and ledger posting."),
  item("Finance Operations", "Outstandings", ROUTES.admin.financeOutstandings, "Unified collectible dues across EMI, rent, lease, direct sale, and invoices. Finance source workflow.", { badgeSource: "outstanding_count" }),
  item("Finance Operations", "Customer Credits", ROUTES.admin.financeCustomerCredits, "Customer credit source records. Finance source workflow."),
  item("Finance Operations", "Customer Advances", ROUTES.admin.financeCustomerAdvances, "Customer advance liability source records. Finance source workflow."),
  item("Finance Operations", "Deposits", ROUTES.admin.financeDeposits, "Security deposit source records: receipt, refund posture, damage recovery. Finance source workflow.", {
    badgeSource: "queue.deposit_refunds_pending",
  }),
  item("Finance Operations", "Refunds", ROUTES.admin.financeRefunds, "Customer refund source cases surfaced from reversal control.", { badgeSource: "pending_refund_count" }),
  item("Finance Operations", "Commissions", ROUTES.admin.financeCommissions, "Commission source register: partner earnings from subscription and sale workflows."),
  item("Finance Operations", "Payout Batches", ROUTES.admin.financePayoutBatches, "Partner payout batches: source payout obligations before accounting bridge."),
  item("Finance Operations", "Internal Transfers", ROUTES.admin.financeTransfers, "Internal ledger transfers between settlement finance accounts."),
  item("Finance Operations", "Reversal Control", ROUTES.admin.financeReversalControl, "Audited admin pipeline for cancellation, reversal, returns, refunds, and customer-credit decisions.", { badgeSource: "pending_reversal_count" }),
  item("Finance Operations", "Reversal Reconciliation", ROUTES.admin.financeReversalReconciliation, "Queue for unresolved reversal, refund, stock return, and delivery return links.", { badgeSource: "pending_reversal_count" }),
  item("Finance Operations", "Settled Commissions", ROUTES.admin.financeSettledCommissions, "Settled commission history and payout evidence."),
  item("Finance Operations", "Customer Advances", "/admin/customer-advances", "Customer advance liability register."),
  item("Finance Operations", "Advance Forfeitures", ROUTES.admin.financeAdvanceForfeitures, "Customer advance forfeiture processing per legal policy."),
  item("Finance Operations", "Bad Debt Write-off", ROUTES.admin.financeBadDebt, "Bad debt identification and write-off workflow."),
  item("Finance Operations", "Forfeiture Invoices", ROUTES.admin.financeForfeitureInvoices, "Forfeiture invoice register for advance forfeitures."),
  item("Finance Operations", "Reconciliation Signoffs", ROUTES.admin.financeReconciliationSignoffs, "Reconciliation evidence and signoff queue."),
  item("Finance Operations", "Revenue Workbench", ROUTES.admin.revenueWorkbench, "Revenue recognition and finance analysis workbench."),
  item("Finance Operations", "Opening Balances â€” Customers", ROUTES.admin.openingBalancesCustomers, "Set customer opening balances for migration."),
  item("Finance Operations", "Recovery Settlement", ROUTES.admin.recoveryCasesSettlement, "Recovery case settlement processing."),
  item("Finance Operations", "Refund Inspection", ROUTES.admin.refundsInspection, "Refund inspection and verification queue."),
  item("Finance Operations", "Refund Processing", ROUTES.admin.refundsProcess, "Refund processing and disbursement."),
  item("Finance Operations", "Repossessions", ROUTES.admin.repossessions, "Asset repossession cases and workflow."),

  // â”€â”€ 8. Accounting & Reconciliation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  item("Accounting & Reconciliation", "Reconciliation", ROUTES.admin.financeCanonicalReconciliation, "Reconciliation queue.", {
    badgeSource: "queue.reconciliation_pending",
  }),
  item("Accounting & Reconciliation", "Accounting Control Center", ROUTES.admin.accountingControlCenter, "Accounting KPIs and controls."),
  item("Accounting & Reconciliation", "Accounting Setup", ROUTES.admin.accountingSetup, "Finance account to COA mappings."),
  item("Accounting & Reconciliation", "Chart of Accounts", ROUTES.admin.accountingChartOfAccounts, "Chart of accounts."),
  item("Accounting & Reconciliation", "Finance Accounts", ROUTES.admin.accountingFinanceAccounts, "Finance account register."),
  item("Accounting & Reconciliation", "Journals", ROUTES.admin.accountingJournals, "Journal entry register."),
  item("Accounting & Reconciliation", "Books", ROUTES.admin.accountingBooks, "Money movement control center.", {
    children: [
      item("Accounting & Reconciliation", "Cash Book", ROUTES.admin.accountingBooksCash, "Cash book."),
      item("Accounting & Reconciliation", "Bank / UPI Book", ROUTES.admin.accountingBooksBank, "Bank / UPI book."),
      item("Accounting & Reconciliation", "Sales Book", ROUTES.admin.accountingBooksSales, "Sales book."),
      item("Accounting & Reconciliation", "Purchase Book", ROUTES.admin.accountingBooksPurchase, "Purchase book."),
    ],
  }),
  item("Accounting & Reconciliation", "GST / Tax Invoices", ROUTES.admin.accountingGst, "GST workspace and tax invoice register.", {
    children: [
      item("Accounting & Reconciliation", "Tax Invoices", ROUTES.admin.accountingTaxInvoices, "Tax invoice register."),
      item("Accounting & Reconciliation", "Credit Notes", ROUTES.admin.accountingCreditNotes, "Accounting credit note register."),
      item("Accounting & Reconciliation", "Debit Notes", ROUTES.admin.accountingDebitNotes, "Accounting debit note register."),
    ],
  }),
  item("Accounting & Reconciliation", "Accounting Periods", ROUTES.admin.accountingPeriods, "Period locks, close readiness, and year-end close governance."),
  item("Accounting & Reconciliation", "Financial Intelligence", ROUTES.admin.accountingFinancialIntelligence, "Read-only finance posture across collections, billing, bridge, reconciliation, liabilities, controls, inventory, and trial balance."),
  item("Accounting & Reconciliation", "Trial Balance Check", ROUTES.admin.accountingTrialBalanceCheck, "Read-only debit/credit automation checks over posted journals."),
  item("Accounting & Reconciliation", "Ledger Health & Review", ROUTES.admin.accountingLedgerHealth, "Unified ledger health diagnostic, automated double-entry verification, and direct review navigation routes."),
  item("Accounting & Reconciliation", "Liability Reconciliation", ROUTES.admin.accountingLiabilityReconciliation, "Read-only customer advance and security deposit liability diagnostics."),
  item("Accounting & Reconciliation", "Accounting Exports", ROUTES.admin.accountingExports, "Read-only JSON and CSV accounting reports from the P4E export endpoints."),
  item("Accounting & Reconciliation", "TDS Deductions", ROUTES.admin.accountingTds, "Tax Deducted at Source on vendor payments â€” record, track, and mark deposited."),
  item("Accounting & Reconciliation", "TCS Collections", ROUTES.admin.accountingTcs, "Tax Collected at Source on customer transactions â€” record, track, and mark deposited."),
  item("Accounting & Reconciliation", "Assets", ROUTES.admin.accountingAssets, "Fixed asset register and tracking."),
  item("Accounting & Reconciliation", "Depreciation", ROUTES.admin.accountingDepreciation, "Asset depreciation schedules and posting."),
  item("Accounting & Reconciliation", "Expenses", ROUTES.admin.accountingExpenses, "Accounting expense register."),
  item("Accounting & Reconciliation", "Purchase Bills (Accounting)", ROUTES.admin.accountingPurchaseBills, "Purchase bill accounting entries."),
  item("Accounting & Reconciliation", "Salary Accounting", "/admin/accounting/salary", "Salary accounting entries and payroll journals."),
  item("Accounting & Reconciliation", "Setup Mapping Audit", ROUTES.admin.accountingSetupMappingAudit, "Finance-to-COA mapping audit and diagnostics."),
  item("Accounting & Reconciliation", "Staff Ledger", ROUTES.admin.accountingStaffLedger, "Staff financial ledger entries."),
  item("Accounting & Reconciliation", "Vendor Accounting", ROUTES.admin.accountingVendors, "Vendor accounting entries and payable ledger."),
  item("Accounting & Reconciliation", "ITR Pack", ROUTES.admin.accountingItrPack, "Income tax return data pack export."),
  item("Accounting & Reconciliation", "Export Reports", ROUTES.admin.accountingExportReports, "Accounting export reports (JSON/CSV)."),
  item("Accounting & Reconciliation", "Core Finance Complete", ROUTES.admin.accountingFinanceComplete, "IFRS-16 lease accounting (ROU asset & liability), asset depreciation, cost centre P&L, cash flow, fund flow, financial ratios, deferred tax."),
  item("Accounting & Reconciliation", "Trial Balance", ROUTES.admin.accountingTrialBalance, "Trial balance report."),
  item("Accounting & Reconciliation", "Profit & Loss", ROUTES.admin.accountingProfitLoss, "Profit and loss report."),
  item("Accounting & Reconciliation", "Balance Sheet", ROUTES.admin.accountingBalanceSheet, "Balance sheet report."),

  // â”€â”€ 10. Inventory & Stock â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  item("Inventory & Stock", "Inventory Dashboard", ROUTES.admin.inventory, "Inventory operations workspace."),
  item("Inventory & Stock", "Products", ROUTES.admin.products, "Product catalog used by contract and sale workflows."),
  item("Inventory & Stock", "Product Timeline & P&L Matrix", ROUTES.admin.productsTimeline, "Chronological product price, vendor sourcing, manufacturing cost, and profit/loss ledger across all product types."),
  item("Inventory & Stock", "Product Workspace", ROUTES.admin.productsWorkspace, "Product operations workspace."),
  item("Inventory & Stock", "Product Masters", ROUTES.admin.productsMasters, "Product category, subcategory, and UOM setup."),
  item("Inventory & Stock", "PIM Products", ROUTES.admin.pimProducts, "Enterprise PIM â€” category-specific attributes and SKU variants."),
  item("Inventory & Stock", "PIM Categories", ROUTES.admin.pimCategories, "PIM category tree with attribute templates."),
  item("Inventory & Stock", "PIM Manage Categories", ROUTES.admin.pimCategoriesManage, "Create and edit PIM categories, subcategories and attribute types."),
  item("Inventory & Stock", "Product Reviews", ROUTES.admin.reviews, "Moderate customer reviews, approve/reject, and sync approved reviews to Google Business, Facebook, WhatsApp, and Instagram."),
  item("Inventory & Stock", "Product Brochures", ROUTES.admin.brochures, "Read-only customer catalog PDF generation and sharing. No stock reservation, billing, contract, payment, or accounting posting."),
  item("Inventory & Stock", "Brochure Settings", ROUTES.admin.brochureSettings, "Operational publication visibility, brochure pricing, descriptions, featured order, and badges. Settings only; no operational or financial posting."),
  item("Inventory & Stock", "Brochure Enquiries", ROUTES.admin.brochureEnquiries, "Customer interest captured from public brochure links with CRM lead tracking and staff follow-up."),
  item("Inventory & Stock", "Brochure Quotations", ROUTES.admin.brochureQuotations, "Non-financial quotation drafts, PDFs, public share links, and agreement-in-principle status tracking."),
  item("Inventory & Stock", "Items / Products", ROUTES.admin.inventoryItems, "Inventory item master."),
  item("Inventory & Stock", "Barcode / Lots", ROUTES.admin.inventoryLots, "Barcode, QR, lot, and expiry tracking."),
  item("Inventory & Stock", "Stock on Hand", ROUTES.admin.inventoryStockOnHand, "Current stock posture.", { badgeSource: "low_stock_count" }),
  item("Inventory & Stock", "Stock Ledger", ROUTES.admin.inventoryLedger, "Stock ledger."),
  item("Inventory & Stock", "Movements", ROUTES.admin.inventoryMovements, "Stock movement register."),
  item("Inventory & Stock", "Adjustments", ROUTES.admin.inventoryAdjustments, "Stock adjustment workflow.", { badgeSource: "inspection_stock_count" }),
  item("Inventory & Stock", "Opening Stock", ROUTES.admin.inventoryOpeningStock, "Opening stock setup."),
  item("Inventory & Stock", "Locations", ROUTES.admin.inventoryLocations, "Stock locations."),
  item("Inventory & Stock", "Maintenance & Vendor Stock", ROUTES.admin.maintenance, "Send finished goods, rental assets, and sold goods to own workshop or vendor warehouse maintenance; track transport cost, vendor stock, van fare, estimates, and ledger posting."),
  item("Inventory & Stock", "Valuation", ROUTES.admin.inventoryValuation, "Inventory valuation visibility."),
  item("Inventory & Stock", "Demand Planning", ROUTES.admin.inventoryDemandPlanning, "Inventory demand planning."),
  item("Inventory & Stock", "Purchase Needs", ROUTES.admin.inventoryPurchaseNeeds, "Purchase need planning."),
  item("Inventory & Stock", "Readiness", ROUTES.admin.inventoryReadiness, "Inventory readiness checks."),
  item("Inventory & Stock", "Profiles", ROUTES.admin.inventoryProfiles, "Inventory profiles."),
  item("Inventory & Stock", "Reservations", ROUTES.admin.inventoryReservations, "Active stock reservations by item and purpose. Read-only; release via source workflow."),
  item("Inventory & Stock", "Service Profile", ROUTES.admin.inventoryServiceCatalog, "Admin-managed catalog of services (installation, warranty, maintenance, AMC, etc.)."),
  item("Inventory & Stock", "Finished Goods", ROUTES.admin.inventoryFinishedGoods, "Finished goods inventory with barcode and QR tracking."),
  item("Inventory & Stock", "Raw Materials", ROUTES.admin.inventoryRawMaterials, "Raw material inventory register."),
  item("Inventory & Stock", "Accessories", ROUTES.admin.inventoryAccessories, "Accessory inventory register."),
  item("Inventory & Stock", "Accessory Variant Groups", ROUTES.admin.inventoryAccessoryVariantGroups, "Accessory variant group configuration."),
  item("Inventory & Stock", "Stock Needs", ROUTES.admin.inventoryStockNeeds, "Stock replenishment needs analysis."),
  item("Inventory & Stock", "Inventory Workspace", ROUTES.admin.inventoryWorkspace, "Inventory operations workspace with quick actions."),
  item("Inventory & Stock", "Create Product", ROUTES.admin.productsCreate, "Create a new product."),
  item("Inventory & Stock", "Import Products", ROUTES.admin.productsImport, "Bulk product import."),
  item("Inventory & Stock", "Create PIM Product", ROUTES.admin.pimProductsCreate, "Create a PIM product with variants."),

  // â”€â”€ 10. Purchases & Vendors â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Purchase source workflow: vendor profile â†’ request â†’ order â†’ receipt â†’ stock increase
  //   â†’ purchase bill â†’ vendor payable â†’ vendor payment â†’ accounting bridge â†’ reconciliation.
  // Vendor identity/profile remains under Profiles & Parties (/admin/profiles/vendors).
  // /admin/vendors is the procurement operations register (keep_temporarily per migration map).
  item("Purchases & Vendors", "Purchases Hub", ROUTES.admin.purchases, "Purchase source workflow: request â†’ order â†’ receipt â†’ bill â†’ payable â†’ payment. Vendor procurement chain."),
  item("Purchases & Vendors", "Purchase Requests", ROUTES.admin.purchaseRequests, "Purchase request register. First step in the purchase source workflow."),
  item("Purchases & Vendors", "Purchase Orders", ROUTES.admin.purchaseOrders, "Purchase order register. Authorised procurement commitments."),
  item("Purchases & Vendors", "Purchase Receipts", ROUTES.admin.purchaseReceipts, "Purchase receipt register. Goods receipt creates stock ledger IN entries."),
  item("Purchases & Vendors", "Purchase Bills", ROUTES.admin.purchaseBills, "Purchase bill register. Bills create vendor payable obligations."),
  item("Purchases & Vendors", "Vendor Payables", ROUTES.admin.purchaseVendorPayables, "Vendor payable source: payable obligations from entered purchase bills."),
  item("Purchases & Vendors", "Vendor Payments", ROUTES.admin.purchaseVendorPayments, "Vendor payment register: payments against vendor payable source records."),
  item("Purchases & Vendors", "Vendor Returns", ROUTES.admin.purchaseVendorReturns, "Vendor return register."),
  item("Purchases & Vendors", "Vendors", ROUTES.admin.vendors, "Vendor procurement register. Vendor identity/profile is under Profiles & Parties."),
  item("Purchases & Vendors", "Vendor Products", ROUTES.admin.vendorsProducts, "Vendor product catalog."),
  item("Purchases & Vendors", "Vendor Ledger", ROUTES.admin.vendorsLedger, "Vendor payable ledger entries."),
  item("Purchases & Vendors", "Vendor Outstanding", ROUTES.admin.vendorsOutstanding, "Vendor payable outstanding summary."),
  item("Purchases & Vendors", "Vendor Settlements", ROUTES.admin.accountingVendorSettlements, "Vendor settlement workflow."),
  item("Purchases & Vendors", "Vendor Agreements", ROUTES.admin.purchaseVendorAgreements, "Vendor agreement and contract register."),
  item("Purchases & Vendors", "Vendor Categories", ROUTES.admin.vendorsCategories, "Vendor category configuration."),
  item("Purchases & Vendors", "Vendor Settlements (Payments)", ROUTES.admin.vendorsSettlements, "Vendor settlement register."),
  item("Purchases & Vendors", "Quotes / Sourcing", ROUTES.admin.vendorsQuotes, "Vendor quote requests and sourcing.", {
    children: [
      item("Purchases & Vendors", "Vendor Sourcing", ROUTES.admin.vendorsSourcing, "Read-only sourcing suggestions based on location and score."),
    ],
  }),

  // â”€â”€ 11. Manufacturing â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Not in canonical 14; kept until a module decision is made.
  item("Manufacturing", "Manufacturing Dashboard", ROUTES.admin.manufacturing, "Manufacturing operations."),
  item("Manufacturing", "BOMs", ROUTES.admin.manufacturingBoms, "Bill of materials."),
  item("Manufacturing", "Production Jobs", ROUTES.admin.manufacturingJobs, "Production jobs."),

  // â”€â”€ 12. Delivery & Service â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Includes rent/lease possession, handover, and return inspection routes.
  item("Delivery & Service", "Deliveries", ROUTES.admin.deliveries, "Delivery register for subscription and direct-sale handoffs.", { badgeSource: "pending_delivery_count" }),
  item("Delivery & Service", "Logistics Cockpit", ROUTES.admin.logisticsCockpit, "Central command for all pending deliveries, dispatch operations, and logistics alerts.", { badgeSource: "queue.delivery_blocked" }),
  item("Delivery & Service", "Delivery Workspace", ROUTES.admin.deliveryWorkspace, "Handover and delivery document workflow."),
  item("Delivery & Service", "Proof of Delivery (POD) Capture", ROUTES.admin.deliveryPODCapture, "Capture photos + signature + GPS at delivery for audit trail."),
  item("Delivery & Service", "POD Archive & Export", ROUTES.admin.deliveryPODArchive, "Year-end POD batch export (ZIP with JSON + CSV + images) for legal and security procedures."),
  item("Delivery & Service", "Delivery Returns", ROUTES.admin.deliveryReturns, "Delivery return workflow."),
  item("Delivery & Service", "Possession / Handover", `${ROUTES.admin.deliveries}?plan_type=RENT_LEASE`, "Rent and lease possession and handover queue."),
  item("Delivery & Service", "Return Inspections", `${ROUTES.admin.serviceDeskReturns}?plan_type=RENT_LEASE`, "Rent and lease return inspection queue.", { badgeSource: "queue.return_inspections_pending" }),
  item("Delivery & Service", "Service Control Center", ROUTES.admin.serviceDesk, "Unified control center â€” find any customer product issue (service, warranty, return, exchange, void, cancel) by customer name/phone, sales ID, service ID, return ID, or contract ID."),
  item("Delivery & Service", "Cases", ROUTES.admin.serviceDeskCases, "Service desk cases.", { badgeSource: "open_support_ticket_count" }),
  item("Delivery & Service", "Complaints", ROUTES.admin.serviceDeskComplaints, "Complaint register."),
  item("Delivery & Service", "Returns", ROUTES.admin.serviceDeskReturns, "Return queue."),
  item("Delivery & Service", "Tickets", ROUTES.admin.serviceDeskTickets, "Service ticket register.", { badgeSource: "open_support_ticket_count" }),
  item("Delivery & Service", "Warranty Claims", ROUTES.admin.warrantyClaims, "Warranty claim register â€” filing, review, and approval."),
  item("Delivery & Service", "Service Schedule", ROUTES.admin.warrantyServiceSchedule, "Schedule technicians and dates for approved warranty service jobs."),
  item("Delivery & Service", "Consumer Defect Claims", ROUTES.admin.consumerDefectClaims, "Consumer defect claim register and processing."),
  item("Delivery & Service", "Consumer Return Requests", ROUTES.admin.consumerReturnRequests, "Consumer return request register."),

  // â”€â”€ 13. HR & Staff â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Phase 7: HR & Staff owns people operations only.
  // Answers: who works for the business? Is the staff profile complete?
  //          Is onboarding complete? Is attendance configured? Is payroll setup complete?
  //          Which salary sheet/payment workflow applies? Which documents/KYC are attached?
  // Does NOT own: payroll journal auto-posting, accounting bridge reconciliation,
  //               reconciliation evidence â€” those belong to Accounting & Reconciliation.
  item("HR & Staff", "HR Dashboard", ROUTES.admin.hr, "Staff HR workspace: daily command center for staff profiles, onboarding workflow, attendance, payroll setup, and salary payment source. No payroll accounting posting from this group."),
  item("HR & Staff", "Staff", ROUTES.admin.hrStaff, "Staff profile source: recruit, onboard, and manage staff records. Payroll setup and salary payment remain separate controlled workflows. No payroll/accounting posting from staff creation."),
  item("HR & Staff", "Attendance", ROUTES.admin.hrAttendance, "Attendance source workflow: mark and review attendance records. Attendance does not auto-generate payroll sheets or salary payments."),
  item("HR & Staff", "Payroll", ROUTES.admin.hrPayroll, "Payroll setup: configure staff pay basis, salary effective dates, and payroll periods. Salary sheets and salary payments are separate steps. No payroll journal posting from this page."),
  item("HR & Staff", "Salary Payments", ROUTES.admin.hrSalaryPayments, "Salary payment source: record and view salary payments against existing salary sheets. Payroll accounting bridge status and reconciliation evidence are in Accounting & Reconciliation."),
  item("HR & Staff", "Staff Advances", ROUTES.admin.hrStaffAdvances, "Create, approve, disburse, and recover staff advances with explicit settlement accounts and balanced journals."),
  item("HR & Staff", "Leave", ROUTES.admin.hrLeave, "Onboarding workflow â€” leave: approve or reject staff leave requests through the existing leave workflow."),
  item("HR & Staff", "Expenses", ROUTES.admin.hrExpenses, "Employee expense claims: approve or reject claims through the existing expense workflow. No journal posting from this page."),
  item("HR & Staff", "Staff Documents", ROUTES.admin.hrStaffDocuments, "Staff documents and KYC: upload, maintain, toggle active/inactive status, and use the review endpoint for verify/reject decisions."),
  item("HR & Staff", "Create Staff", ROUTES.admin.hrStaffCreate, "Create a new staff member."),

  // â”€â”€ 14. BI & Reports â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Phase 8: BI & Reports is read-only decision-support only.
  // These pages answer: which products sell, which customers are risky, which batches
  // perform well, which stock is stuck, which money is unreconciled, what trend needs action.
  //
  // What this group must NOT do:
  //   - Create payments, receipts, journals, money movements, stock movements.
  //   - Create salary payments, commissions, or payout records.
  //   - Repair mappings, post accounting bridge entries, mark reconciliation complete.
  //   - Change contract, request, delivery, or payroll state.
  //
  // Drill-down targets (links go TO source modules, no mutation from here):
  //   customer risk  â†’ Profiles / Customers or CRM KYC
  //   overdue        â†’ Finance Operations / Outstandings
  //   collections    â†’ Collections & Cashier
  //   bridge blocker â†’ Accounting & Reconciliation
  //   stock risk     â†’ Inventory & Stock
  //   purchase risk  → Purchases & Vendors
  //   HR risk        → HR & Staff
  //   batch risk     → SFEMI Control
  //
  // Trial Balance, P&L, Balance Sheet remain under Accounting & Reconciliation (not here).
  item("BI & Reports", "BI Dashboards", ROUTES.admin.bi, "Read-only BI control center. Decision support only — no posting from this page."),
  item("BI & Reports", "Reports & Governance", "/admin/reports-governance", "Dedicated control room for analytical reporting, audit logs, and privacy compliance."),
  item("BI & Reports", "Profitability View", ROUTES.admin.biProfitability, "Read-only income, waiver, deposit liability, and monthly operating summary. Source-linked report. No posting from this page."),
  item("BI & Reports", "Customer Insights", ROUTES.admin.biCustomers, "Read-only customer activity, overdue, repeat, and churn-risk posture. Drill down to Profiles / Customers or CRM KYC for action."),
  item("BI & Reports", "Batch Performance BI", ROUTES.admin.biBatches, "Read-only fill rate, payment discipline, default rate, and benefit completion. Drill down to SFEMI Control for action."),
  item("BI & Reports", "Cashflow Dashboard", ROUTES.admin.biCashflow, "Read-only daily inflow, expected inflow, and overdue exposure. Drill down to Finance Operations / Outstandings for action."),
  item("BI & Reports", "Inventory Intelligence", ROUTES.admin.biInventory, "Read-only fast-moving, slow-moving, and stock-risk intelligence. Drill down to Inventory & Stock for action."),
  item("BI & Reports", "HR Cost Insights", ROUTES.admin.biHr, "Read-only salary/revenue ratio, department costs, and employment-type cost split. Drill down to HR & Staff for action."),
  item("BI & Reports", "Reports Center", ROUTES.admin.reportsCenter, "SME report catalog and report launch center. Redirects to Reports & analysis with catalog view."),
  item("BI & Reports", "Reports & Analysis", ROUTES.admin.reports, "Unified analytics hub: windowed analytics, live posture, SME report catalog, and decision-support shortcuts. Read-only BI. No posting from this page."),
  item("BI & Reports", "Revenue Report", ROUTES.admin.reportsRevenue, "Source-linked revenue report from payment register. Decision support only. Drill down to Collections & Cashier / Payments for action."),
  item("BI & Reports", "Collections Report", ROUTES.admin.reportsCollections, "Source-linked collection analytics posture. Decision support only. Drill down to Finance Operations / Outstandings for action."),
  item("BI & Reports", "Overdue EMI Report", ROUTES.admin.reportsOverdue, "Source-linked overdue EMI exposure with row-level drill-down. Decision support only. Drill down to Finance Operations / Outstandings for action."),
  item("BI & Reports", "Customer Analytics", ROUTES.admin.reportsCustomerAnalytics, "Read-only customer cohort and lifecycle analytics. Decision support only. Drill down to Profiles / Customers for action."),
  item("BI & Reports", "Batch Performance Report", ROUTES.admin.reportsBatchPerformance, "Source-linked SFEMI batch performance — benefit, enrollment, SFEMI ID progression. Decision support only. Drill down to SFEMI Control for action."),
  item("BI & Reports", "Partner Reports", ROUTES.admin.reportsPartners, "Source-linked partner performance — customers, contracts, collections, commission posture. Decision support only. Drill down to Profiles / Partners for action."),
  item("BI & Reports", "Waiver Loss Report", ROUTES.admin.reportsWaiverLoss, "Source-linked waiver and loss analytics with auditable source references. Decision support only. Drill down to SFEMI Control for action."),
  item("BI & Reports", "Analytics Workspace", ROUTES.admin.analytics, "Read-only analytics workspace â€” redirects to Reports & analysis live posture view. Decision support only. No posting from this page."),
  item("BI & Reports", "Risk Monitor", ROUTES.admin.analyticsRiskMonitor, "Read-only overdue EMI risk watchlist for collection escalation. Source-linked report. Drill down to Finance Operations / Outstandings for action."),
  item("BI & Reports", "Churn Analysis", ROUTES.admin.analyticsChurnAnalysis, "Read-only churn-risk and defaulted subscription watchlist. Source-linked report. Drill down to Profiles / Customers for action."),
  item("BI & Reports", "Partial Payment Tool", ROUTES.admin.partialPaymentTool, "Waterfall allocation calculator â€” preview how a partial payment distributes across pending EMIs. Preview only; no records modified."),
  item("BI & Reports", "Scheduled Report Export", ROUTES.admin.scheduledReportExport, "Generate and email CSV exports for outstanding EMIs, overdue, TDS, batch fill rates, or KYC expiry."),
  item("BI & Reports", "Batch Alerts", ROUTES.admin.batchAlerts, "Run threshold-based batch performance health checks and dispatch alert emails."),
  item("BI & Reports", "Advance EMI Report", ROUTES.admin.reportsAdvanceEmi, "Advance EMI analytics and performance."),
  item("BI & Reports", "Contracts Report", ROUTES.admin.reportsContracts, "Contract lifecycle and status analytics."),
  item("BI & Reports", "CRM Report", ROUTES.admin.reportsCrm, "CRM pipeline and conversion analytics."),
  item("BI & Reports", "Delivery Report", ROUTES.admin.reportsDelivery, "Delivery performance and logistics analytics."),
  item("BI & Reports", "Direct Sales Report", ROUTES.admin.reportsDirectSales, "Direct sale analytics and trends."),
  item("BI & Reports", "Finance Report", ROUTES.admin.reportsFinance, "Financial analytics and cash position."),
  item("BI & Reports", "GSTR Report", ROUTES.admin.reportsGstr, "GST return data and filing readiness."),
  item("BI & Reports", "Inventory Report", ROUTES.admin.reportsInventory, "Inventory analytics and stock health."),
  item("BI & Reports", "Money In/Out Report", ROUTES.admin.reportsMoneyInOut, "Money inflow and outflow analytics."),
  item("BI & Reports", "Reconciliation Report", ROUTES.admin.reportsReconciliation, "Reconciliation analytics and status."),
  item("BI & Reports", "Rent/Lease Report", ROUTES.admin.reportsRentLease, "Rent and lease analytics."),

  // â”€â”€ 17. Growth & Offers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  item("Growth & Offers", "Growth Hub", ROUTES.admin.growth, "Growth configuration hub: plan templates, offer packages, growth requests, partner performance, and retention intelligence."),
  item("Growth & Offers", "Plan Templates", ROUTES.admin.growthPlanTemplates, "Reusable EMI, RENT, and LEASE plan configuration blueprints. Admin config only â€” no subscription created automatically."),
  item("Growth & Offers", "Offer Packages", ROUTES.admin.growthOfferPackages, "Time-bounded offers built on plan templates. Preview/config only â€” no subscription, EMI, or payment created."),
  item("Growth & Offers", "Growth Requests", ROUTES.admin.growthRequests, "Customer renewal, upgrade, exchange, and plan conversion requests. Request workflow only â€” no subscription mutated automatically."),
  item("Growth & Offers", "Partner Performance", ROUTES.admin.growthPartnerPerformance, "Read-only partner activity: referrals, collections, overdue, commissions, and risk flags. No payout or commission mutation."),
  item("Growth & Offers", "Retention Intelligence", ROUTES.admin.growthRetention, "Customer retention signals and suggested follow-up actions. Read-only advisory â€” no payments, penalties, or messages sent."),

  // â”€â”€ 16. Enterprise Control â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  item("Enterprise Control", "Control Desk", ROUTES.admin.controlRoot, "Enterprise control hub: approvals, policies, exceptions, cash sessions, close controls, and data quality."),
  item("Enterprise Control", "Approval Queue", ROUTES.admin.controlApprovals, "Maker-checker approvals pending a decision. Approve or reject controlled actions."),
  item("Enterprise Control", "Business Policies", ROUTES.admin.controlPolicies, "Toggle enterprise control policies (e.g. cash variance approval requirement)."),
  item("Enterprise Control", "Exception Desk", ROUTES.admin.controlExceptions, "Control exceptions raised by automated integrity checks. Open exceptions block month-end close."),
  item("Enterprise Control", "Cash Counter Sessions", ROUTES.admin.controlCashSessions, "Open and closed cash counter sessions with declared cash and variance status."),
  item("Enterprise Control", "Daily Close", ROUTES.admin.controlDailyClose, "Daily close readiness checks and execution history."),
  item("Enterprise Control", "Month-End Close", ROUTES.admin.controlMonthEndClose, "Month-end close readiness, dry-run, and execute controls. No financial records are mutated."),
  item("Enterprise Control", "Data Quality Center", ROUTES.admin.dataQuality, "11 read-only integrity checks across customers, contracts, payments, and accounting."),

  // â”€â”€ 15. Settings & Governance â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  item("Settings & Governance", "Settings", ROUTES.admin.settings, "Settings cockpit."),
  item("Settings & Governance", "Sidebar & Navigation Customizer", ROUTES.admin.settingsNavigation, "Interactive desktop layout builder to reorder parent modules, rearrange pages, and toggle sidebar visibility."),
  item("Settings & Governance", "Staff Users", ROUTES.admin.settingsUsers, "Internal staff users."),
  item("Settings & Governance", "MFA Setup", "/admin/settings/mfa", "Manage your Two-Factor Authentication settings."),
  item("Settings & Governance", "Roles & Permissions", ROUTES.admin.settingsRolesPermissions, "Role setup and access control."),
  item("Settings & Governance", "Business Profile", ROUTES.admin.settingsBusinessSetupProfile, "Business profile."),
  item("Settings & Governance", "Business Setup", ROUTES.admin.settingsBusinessSetup, "Fresh-start readiness, finance setup, branch/counter setup, documents, inventory onboarding."),
  item("Settings & Governance", "Business Setup Checklist", ROUTES.admin.settingsBusinessSetupChecklist, "Setup readiness checklist."),
  item("Settings & Governance", "Compliance & Policies", ROUTES.admin.settingsCompliancePolicies, "Contract templates, e-sign evidence, seller-of-record, GST, stamp-duty, grievance, and direct-selling readiness controls alongside public policies."),
  item("Settings & Governance", "Legal & GST Controls", ROUTES.admin.settingsLegalControls, "DB-backed GST mode, waiver launch status, refund SLA, partner receipt approval, KYC masking, deposit inspection, and late-charge controls."),
  item("Settings & Governance", "Counters / Cash Desks", ROUTES.admin.counters, "Cash counter and desk configuration."),
  item("Settings & Governance", "Finance Setup", ROUTES.admin.settingsFinance, "Finance setup."),
  item("Settings & Governance", "Document Numbering", ROUTES.admin.settingsBusinessSetupDocumentNumbering, "Invoice and receipt sequence readiness and configuration."),
  item("Settings & Governance", "Public Site Settings", ROUTES.admin.settingsBusinessSetupPublicSite, "Public site settings."),
  item("Settings & Governance", "KYC Compliance", ROUTES.admin.complianceKyc, "Free-only KYC governance across SFEMI, rent, lease, delivery, refunds, and benefit recipient settlement."),
  item("Settings & Governance", "Brand & Business Data Center", ROUTES.admin.brandData, "Public business profile, social links, and media reference center."),
  item("Settings & Governance", "Imports / Backups", ROUTES.admin.settingsImports, "Import, export, and readiness tools."),

  // Audit logs were missing from navigation â€” added here (gap filled)
  item("Settings & Governance", "Audit Logs", ROUTES.admin.auditLogs, "System-wide audit trail."),
  item("Settings & Governance", "Audit Events", ROUTES.admin.auditEvents, "Granular audit event log."),
  item("Settings & Governance", "Backup & Restore", ROUTES.admin.settingsBackupRestore, "Data backup and restore operations."),
  item("Settings & Governance", "Business Settings", ROUTES.admin.settingsBusiness, "Core business settings and configuration."),
  item("Settings & Governance", "Business Compliance", ROUTES.admin.settingsBusinessCompliance, "Business compliance configuration and evidence."),
  item("Settings & Governance", "Branches & Desks Setup", ROUTES.admin.settingsBusinessSetupBranchesDesks, "Branch and counter/desk configuration."),
  item("Settings & Governance", "Data Migration", ROUTES.admin.settingsBusinessSetupDataMigration, "Legacy data migration tools and import center."),
  item("Settings & Governance", "Dry Runs", ROUTES.admin.settingsBusinessSetupDryRuns, "Dry run execution and validation."),
  item("Settings & Governance", "Email & SMTP Setup", ROUTES.admin.settingsBusinessSetupEmailSmtp, "Email configuration and SMTP settings."),
  item("Settings & Governance", "Finance Accounts Setup", "/admin/settings/business-setup/finance-accounts", "Finance account onboarding setup."),
  item("Settings & Governance", "MSME / Udyam", ROUTES.admin.settingsBusinessSetupMsme, "MSME/Udyam registration and configuration."),
  item("Settings & Governance", "Print & Branding", ROUTES.admin.settingsBusinessSetupPrintBranding, "Print templates and branding configuration."),
  item("Settings & Governance", "Factory Reset", ROUTES.admin.settingsBusinessSetupReset, "Factory reset and data wipe controls."),
  item("Settings & Governance", "Staff Setup", ROUTES.admin.settingsBusinessSetupStaff, "Staff onboarding setup."),
  item("Settings & Governance", "Local Sandbox", ROUTES.admin.settingsLocalSandbox, "Local development sandbox and testing tools."),
  item("Settings & Governance", "Masters Config", ROUTES.admin.settingsMasters, "Master data configuration (categories, UOM, etc)."),
  item("Settings & Governance", "Create User", ROUTES.admin.settingsUsersCreate, "Create a new staff user account."),
  item("Settings & Governance", "Compliance Tax Profile", ROUTES.admin.complianceTaxProfile, "Business tax profile and GSTIN configuration."),
  item("Settings & Governance", "Tax Readiness", ROUTES.admin.complianceTaxReadiness, "Tax compliance readiness checks."),
  item("Settings & Governance", "Party Tax Profiles", ROUTES.admin.compliancePartyTaxProfiles, "Party (customer/vendor) tax profile register."),
  item("Settings & Governance", "Product Tax Profiles", ROUTES.admin.complianceProductTaxProfiles, "Product HSN/SAC and tax rate configuration."),
  item("Settings & Governance", "Receipt Samples", ROUTES.admin.receiptsSample, "Sample receipt templates for preview and testing.", {
    children: [
      item("Settings & Governance", "Acknowledgement Sample", ROUTES.admin.receiptsSampleAcknowledgement, "Sample acknowledgement receipt."),
      item("Settings & Governance", "Invoice Sample", ROUTES.admin.receiptsSampleInvoice, "Sample invoice receipt."),
      item("Settings & Governance", "Payment Sample", ROUTES.admin.receiptsSamplePayment, "Sample payment receipt."),
      item("Settings & Governance", "Subscription Sample", ROUTES.admin.receiptsSampleSubscription, "Sample subscription receipt."),
      item("Settings & Governance", "Waiver Sample", ROUTES.admin.receiptsSampleWaiver, "Sample waiver receipt."),
    ],
  }),
  item("Settings & Governance", "Privacy & DPDP", ROUTES.admin.privacyCompliance, "Privacy compliance dashboard and DPDP Act controls.", {
    children: [
      item("Settings & Governance", "Breaches", ROUTES.admin.privacyBreaches, "Data breach register."),
      item("Settings & Governance", "Breach Notifications", ROUTES.admin.privacyBreachNotifications, "Breach notification dispatch and tracking."),
      item("Settings & Governance", "Data Retention", ROUTES.admin.privacyDataRetention, "Data retention policy configuration."),
      item("Settings & Governance", "Erasure Requests", ROUTES.admin.privacyErasureRequests, "Data erasure (right to be forgotten) request queue."),
      item("Settings & Governance", "Grievances", ROUTES.admin.privacyGrievances, "Privacy grievance register."),
      item("Settings & Governance", "Retention Schedule", ROUTES.admin.privacyRetentionSchedule, "Data retention schedule and automation."),
    ],
  }),
];

export const ADMIN_ROUTE_ALIASES: Record<string, string> = {
  // â”€â”€ All handled by permanent HTTP redirects in next.config.ts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Kept here for programmatic use (breadcrumb builders, link validators, tests).
  // Source â†’ canonical destination.
  "/admin/setup/readiness": ROUTES.admin.settingsBusinessSetup,
  "/admin/workspace": ROUTES.admin.erp,
  "/admin/staff": ROUTES.admin.hrStaff,
  "/admin/leads": ROUTES.admin.leads,
  "/admin/service": ROUTES.admin.serviceDesk,
  "/admin/delivery": ROUTES.admin.deliveries,
  "/admin/settings/roles": ROUTES.admin.settingsRolesPermissions,
  "/admin/audit/events": ROUTES.admin.auditLogs,
  "/admin/reports-center": ROUTES.admin.reports,
  "/admin/lucky-draw": ROUTES.admin.luckyDraws,
  "/admin/lucky-draw/history": ROUTES.admin.luckyDraws,
  "/admin/emi/overdue": ROUTES.admin.emisOverdue,
  "/admin/subscriptions/create": ROUTES.admin.subscriptionsAdvanceEmiCreate,
  "/admin/payments/history": ROUTES.admin.payments,
  "/admin/payments/create": ROUTES.admin.financeCollect,
  "/admin/payments/reconciliation": ROUTES.admin.financeCanonicalReconciliation,
  "/admin/finance/commissions": ROUTES.admin.financeCommissions,
  "/admin/finance/reconciliation": ROUTES.admin.financeCanonicalReconciliation,
  "/admin/finance/outstandings": ROUTES.admin.outstandings,
  "/admin/finance/customer-advances": ROUTES.admin.financeCustomerAdvances,
  "/admin/billing/direct-sales": ROUTES.admin.billingDirectSaleWorkspace,
  "/admin/sales": ROUTES.admin.billingDirectSaleWorkspace,
  // â”€â”€ requests/ is now canonical â€” old top-level paths are legacy aliases â”€â”€â”€
  // Online Enquiries removed: unified into CRM Leads + Online Requests workflow
  "/admin/support-requests": ROUTES.admin.requestsSupport,
  "/admin/subscription-requests": ROUTES.admin.requestsSubscriptions,
  "/admin/workbench": ROUTES.admin.crmWorkspace,
  "/admin/workbench/lead-workflow": ROUTES.admin.crmLeads,
  "/admin/crm/pipeline": ROUTES.admin.crmAnalytics,
  "/admin/crm/pipeline-analytics": ROUTES.admin.crmAnalytics,
};

function flattenTree(items: AdminRouteRegistryItem[]): AdminRouteRegistryItem[] {
  return items.flatMap((row) => [
    row,
    ...(row.children ? flattenTree(row.children) : []),
  ]);
}

export const ADMIN_ROUTE_REGISTRY: AdminRouteRegistryItem[] = flattenTree(ADMIN_ROUTE_TREE);
