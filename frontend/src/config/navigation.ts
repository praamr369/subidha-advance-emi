import { ROUTES } from "@/lib/routes";
import { ADMIN_ROUTE_TREE, type AdminRouteRegistryItem } from "@/config/admin-route-registry";

export type NavigationRole = "ADMIN" | "PARTNER" | "CUSTOMER" | "CASHIER" | "VENDOR";

export type NavIconKey =
  | "operations"
  | "crm"
  | "billing"
  | "inventory"
  | "procurement"
  | "manufacturing"
  | "serviceDesk"
  | "accounting"
  | "payroll"
  | "branches"
  | "governance"
  | "reminders"
  | "cashCounter"
  | "dashboard"
  | "analytics"
  | "home"
  | "customers"
  | "deliveries"
  | "leads"
  | "products"
  | "subscriptions"
  | "payments"
  | "emis"
  | "collections"
  | "batches"
  | "partners"
  | "finance"
  | "reconciliation"
  | "commissions"
  | "settledCommissions"
  | "payoutBatches"
  | "luckyIds"
  | "luckyDraws"
  | "reports"
  | "settings"
  | "auditLogs"
  | "profile"
  | "support"
  | "collectPayment"
  | "sparkles"
  | "bot"
  | "calendar"
  | "clock"
  | "fileText"
  | "fileCheck"
  | "folderTree"
  | "barcode"
  | "wrench"
  | "warehouse"
  | "arrowLeftRight"
  | "rotateCcw"
  | "scale"
  | "bookOpen"
  | "shieldAlert"
  | "keyRound"
  | "database"
  | "trendingUp"
  | "pieChart"
  | "messageSquare"
  | "userPlus"
  | "store"
  | "award"
  | "coins"
  | "printer"
  | "sliders"
  | "upload"
  | "download";

export type NavItem = {
  label: string;
  href: string;
  icon: NavIconKey;
  hidden?: boolean;
  disabled?: boolean;
  description?: string;
  badgeSource?: string;
  children?: NavItem[];
};

export type NavGroup = {
  title: string;
  icon?: NavIconKey;
  items: NavItem[];
};

type RoleRouteNamespace = Record<string, string>;

type PartnerRoutes = {
  root: string;
  dashboard: string;
  catalog: string;
  customers: string;
  subscriptions: string;
  subscriptionRequests: string;
  collections: string;
  collectionRequests: string;
  payments: string;
  commissions: string;
  payouts: string;
  contractAmendments: string;
  kycRequests: string;
  serviceDesk: string;
  reports: string;
  notifications: string;
  profile: string;
};

type CustomerRoutes = {
  root: string;
  dashboard: string;
  catalog: string;
  subscriptions: string;
  contractAmendments: string;
  payments: string;
  deliveries: string;
  directSales: string;
  support: string;
  supportNew: string;
  notifications: string;
  profile: string;
};

type CashierRoutes = {
  root: string;
  dashboard: string;
  collect: string;
  collectionControlCenter: string;
  posSale: string;
  products: string;
  contracts: string;
  payments: string;
  dayClose: string;
  notifications: string;
};

type VendorRoutes = {
  root: string;
  dashboard: string;
  catalog: string;
  quotes: string;
  orders: string;
  ledger: string;
  outstanding: string;
  purchaseReturns: string;
  products: string;
  documents: string;
  notifications: string;
  profile: string;
};

type RoleRouteNamespaces = {
  partner?: Partial<PartnerRoutes>;
  customer?: Partial<CustomerRoutes>;
  cashier?: Partial<CashierRoutes>;
  vendor?: Partial<VendorRoutes>;
};

function buildRouteNamespace<T extends RoleRouteNamespace>(namespace: Partial<T> | undefined, fallbacks: T): T {
  const merged: RoleRouteNamespace = { ...fallbacks };

  Object.entries(namespace ?? {}).forEach(([key, value]) => {
    if (typeof value === "string" && value.length > 0) {
      merged[key] = value;
    }
  });

  return merged as T;
}

const roleRouteNamespaces = ROUTES as unknown as RoleRouteNamespaces;

const PARTNER_ROUTES = buildRouteNamespace<PartnerRoutes>(roleRouteNamespaces.partner, {
  root: "/partner",
  dashboard: "/partner",
  catalog: "/partner/catalog",
  customers: "/partner/customers",
  subscriptions: "/partner/subscriptions",
  subscriptionRequests: "/partner/subscription-requests",
  collections: "/partner/collections",
  collectionRequests: "/partner/collection-requests",
  payments: "/partner/payments",
  commissions: "/partner/commissions",
  payouts: "/partner/payouts",
  contractAmendments: "/partner/contract-amendments",
  kycRequests: "/partner/kyc-requests",
  serviceDesk: "/partner/service-desk",
  reports: "/partner/reports",
  notifications: "/partner/notifications",
  profile: "/partner/profile",
});

const CUSTOMER_ROUTES = buildRouteNamespace<CustomerRoutes>(roleRouteNamespaces.customer, {
  root: "/customer",
  dashboard: "/customer/dashboard",
  catalog: "/customer/catalog",
  subscriptions: "/customer/subscriptions",
  contractAmendments: "/customer/contract-amendments",
  payments: "/customer/payments",
  deliveries: "/customer/deliveries",
  directSales: "/customer/direct-sales",
  support: "/customer/support",
  supportNew: "/customer/support/new",
  notifications: "/customer/notifications",
  profile: "/customer/profile",
});

const CASHIER_ROUTES = buildRouteNamespace<CashierRoutes>(roleRouteNamespaces.cashier, {
  root: "/cashier",
  dashboard: "/cashier",
  collect: "/cashier/collect",
  collectionControlCenter: "/cashier/collections/control-center",
  posSale: "/cashier/billing/direct-sale",
  products: "/cashier/products",
  contracts: "/cashier/contracts",
  payments: "/cashier/payments",
  dayClose: "/cashier/day-close",
  notifications: "/cashier/notifications",
});

const VENDOR_ROUTES = buildRouteNamespace<VendorRoutes>(roleRouteNamespaces.vendor, {
  root: "/vendor",
  dashboard: "/vendor",
  catalog: "/vendor/catalog",
  quotes: "/vendor/quotes",
  orders: "/vendor/orders",
  ledger: "/vendor/ledger",
  outstanding: "/vendor/outstanding",
  purchaseReturns: "/vendor/purchase-returns",
  products: "/vendor/products",
  documents: "/vendor/documents",
  notifications: "/vendor/notifications",
  profile: "/vendor/profile",
});

function flattenGroups(groups: NavGroup[]): NavItem[] {
  const flattenItems = (items: NavItem[]): NavItem[] =>
    items.flatMap((item) => [item, ...(item.children ? flattenItems(item.children) : [])]);
  return groups.flatMap((group) => flattenItems(group.items));
}

// Navigation v2 — icon assignments for the 14 canonical business modules.
// Order here controls sidebar group order for ADMIN role.
const ADMIN_MODULE_ICONS: Record<string, NavIconKey> = {
  "Command Center": "dashboard",
  "Profiles & Parties": "partners",
  "CRM & Customers": "crm",
  "Sales & Contracts": "billing",
  "SFEMI Control": "luckyDraws",
  "Collections & Cashier": "collectPayment",
  "Finance Operations": "finance",
  "Accounting & Reconciliation": "accounting",
  "Growth & Offers": "trendingUp",
  "Inventory & Stock": "inventory",
  "Purchases & Vendors": "procurement",
  Manufacturing: "manufacturing",
  "Delivery & Service": "deliveries",
  "HR & Staff": "payroll",
  "BI & Reports": "reports",
  "Enterprise Control": "governance",
  "Settings & Governance": "settings",
};

function resolveAdminItemIcon(row: AdminRouteRegistryItem): NavIconKey {
  const path = row.href.toLowerCase();
  const text = `${row.label} ${path}`.toLowerCase();

  // AI & Assistants
  if (path.includes("/ai-") || text.includes("ai assistant") || text.includes("ai readiness")) return "bot";
  // Search & Discovery
  if (text.includes("global search") || text.includes("sourcing")) return "leads";
  // Notifications & Reminders
  if (text.includes("notification") || text.includes("alert")) return "reminders";
  if (text.includes("whatsapp") || text.includes("dispute") || text.includes("review") || text.includes("grievance") || text.includes("enquir")) {
    return "messageSquare";
  }
  if (text.includes("reminder")) return "reminders";
  // Create actions for people
  if (path.endsWith("/customers/create") || path.endsWith("/users/create") || path.endsWith("/staff/create")) {
    return "userPlus";
  }
  // Security, Risk, Compliance & Defaulters
  if (
    text.includes("aml") ||
    text.includes("defaulter") ||
    text.includes("breach") ||
    text.includes("exception") ||
    text.includes("risk") ||
    text.includes("churn") ||
    text.includes("bad debt") ||
    text.includes("forfeiture")
  ) {
    return "shieldAlert";
  }
  if (text.includes("mfa") || text.includes("roles") || text.includes("kyc") || text.includes("privacy") || text.includes("erasure")) {
    return "keyRound";
  }
  // Close & Approvals & Audits
  if (text.includes("close") || text.includes("approval") || text.includes("authorisation") || text.includes("signoff") || text.includes("check")) {
    return "fileCheck";
  }
  if (text.includes("audit") || text.includes("compliance") || text.includes("policy") || text.includes("policies")) {
    return "auditLogs";
  }
  // Today / Calendar / Schedule / Periods
  if (text.includes("today work") || text.includes("pending") || text.includes("follow-up") || text.includes("schedule") || text.includes("retention")) {
    return "clock";
  }
  if (path.endsWith("/today") || text.includes("period") || text.includes("leave") || text.includes("attendance")) {
    return "calendar";
  }
  // Reversals, Returns, Refunds, Repossessions
  if (text.includes("reversal") || text.includes("return") || text.includes("refund") || text.includes("repossession")) {
    return "rotateCcw";
  }
  // Transfers & Movements
  if (text.includes("transfer") || text.includes("movement") || text.includes("conversion")) {
    return "arrowLeftRight";
  }
  // Exports & Imports & Backup/Migration
  if (text.includes("export") || text.includes("itr") || text.includes("download")) return "download";
  if (text.includes("import")) return "upload";
  if (text.includes("backup") || text.includes("migration") || text.includes("sandbox") || text.includes("data quality") || text.includes("dry run")) {
    return "database";
  }
  // Print & Receipt Samples
  if (text.includes("print") || path.includes("receipts/sample") || text.includes("numbering")) return "printer";
  // Sidebar Customizer & Masters Config
  if (path.includes("settings/navigation") || text.includes("customizer") || text.includes("settings")) return "sliders";
  // Books, Ledgers, Guides & Brochures
  if (text.includes("book") || text.includes("brochure") || text.includes("quotation")) return "bookOpen";
  // Trial Balance / P&L / Balance Sheet / Legal / Valuation
  if (text.includes("trial balance") || text.includes("profit & loss") || text.includes("balance sheet") || text.includes("ledger health") || text.includes("legal") || text.includes("valuation")) {
    return "scale";
  }
  // SFEMI specifics
  if (text.includes("batch")) return "batches";
  if (text.includes("sfemi id")) return "luckyIds";
  if (text.includes("recipient") || text.includes("winner") || text.includes("leaderboard") || text.includes("scheme")) return "award";
  if (text.includes("benefit")) return "luckyDraws";
  // Barcodes / Lots / Finished Goods / PIM Categories
  if (text.includes("barcode") || text.includes("lot") || text.includes("finished good")) return "barcode";
  if (text.includes("categor") || text.includes("pim") || text.includes("master") || text.includes("variant")) return "folderTree";
  if (text.includes("warehouse") || text.includes("location") || text.includes("stock on hand") || text.includes("raw material") || text.includes("opening stock")) {
    return "warehouse";
  }
  if (text.includes("maintenance") || text.includes("repair") || text.includes("warranty") || text.includes("defect") || text.includes("service")) {
    return "wrench";
  }
  // Branches & Stores & Counters
  if (text.includes("branch") || text.includes("counter") || text.includes("desk")) return "branches";
  if (text.includes("b2b") || text.includes("rental") || text.includes("rent") || text.includes("lease")) return "store";
  // Money, Coins, Credits, Advances, Deposits, Tax
  if (
    text.includes("credit") ||
    text.includes("advance") ||
    text.includes("deposit") ||
    text.includes("tds") ||
    text.includes("tcs") ||
    text.includes("owner fund") ||
    text.includes("salary")
  ) {
    return "coins";
  }
  if (text.includes("commission")) return "commissions";
  if (text.includes("payout")) return "payoutBatches";
  if (text.includes("collection") || text.includes("collect")) return "collectPayment";
  if (text.includes("payment") || text.includes("settlement") || text.includes("payable")) return "payments";
  if (text.includes("invoice") || text.includes("receipt") || text.includes("bill") || text.includes("emi")) return "emis";
  // Analytics & BI & Trends
  if (text.includes("analytics") || text.includes("insight") || text.includes("bi ") || text.includes("profitability") || text.includes("intelligence")) {
    return "pieChart";
  }
  if (text.includes("growth") || text.includes("revenue") || text.includes("cashflow") || text.includes("offer") || text.includes("trending")) {
    return "trendingUp";
  }
  if (text.includes("report")) return "reports";
  // Entities
  if (text.includes("customer") || text.includes("party")) return "customers";
  if (text.includes("partner")) return "partners";
  if (text.includes("vendor")) return "procurement";
  if (text.includes("staff") || text.includes("hr ")) return "payroll";
  if (text.includes("product") || text.includes("item") || text.includes("accessor")) return "products";
  if (text.includes("deliver") || text.includes("logistics") || text.includes("pod")) return "deliveries";
  if (text.includes("contract") || text.includes("amendment") || text.includes("subscription")) return "subscriptions";
  if (text.includes("document") || text.includes("note") || text.includes("template")) return "fileText";
  if (text.includes("command center") || text.includes("cockpit") || text.includes("control center") || text.includes("hub") || text.includes("workspace") || text.includes("dashboard")) {
    return "operations";
  }

  return ADMIN_MODULE_ICONS[row.group] ?? "dashboard";
}

function registryItemToNavItem(row: AdminRouteRegistryItem): NavItem {
  return {
    label: row.label,
    href: row.href,
    icon: resolveAdminItemIcon(row),
    description: row.description,
    badgeSource: row.badgeSource,
    disabled: row.status === "deferred",
    children: row.children?.map(registryItemToNavItem),
  };
}

function buildAdminNavigationGroups(): NavGroup[] {
  const byGroup = ADMIN_ROUTE_TREE.reduce<Map<string, AdminRouteRegistryItem[]>>((acc, row) => {
    const items = acc.get(row.group) ?? [];
    items.push(row);
    acc.set(row.group, items);
    return acc;
  }, new Map());

  return Object.keys(ADMIN_MODULE_ICONS)
    .map((title) => ({
      title,
      icon: ADMIN_MODULE_ICONS[title],
      items: (byGroup.get(title) ?? []).map(registryItemToNavItem),
    }))
    .filter((group) => group.items.length > 0);
}

export const ADMIN_PARENT_NAVIGATION: NavGroup[] = buildAdminNavigationGroups();

export const groupedNavigationByRole: Record<NavigationRole, NavGroup[]> = {
  // Full 17-module taxonomy with sub-modules as expandable dropdowns.
  // (Was ADMIN_WORKBENCH_NAVIGATION — condensed dummy landing pages, retired.)
  ADMIN: ADMIN_PARENT_NAVIGATION,
  PARTNER: [
    {
      title: "Home",
      icon: "home",
      items: [{ label: "Dashboard", href: PARTNER_ROUTES.dashboard, icon: "home" }],
    },
    {
      title: "My Work",
      icon: "customers",
      items: [
        { label: "My Customers", href: PARTNER_ROUTES.customers, icon: "customers" },
        { label: "My Subscriptions", href: PARTNER_ROUTES.subscriptions, icon: "subscriptions" },
        { label: "Submit a Collection", href: PARTNER_ROUTES.collections, icon: "collections" },
        { label: "All Payments", href: PARTNER_ROUTES.payments, icon: "payments" },
      ],
    },
    {
      title: "My Earnings",
      icon: "commissions",
      items: [
        { label: "Commission Ledger", href: PARTNER_ROUTES.commissions, icon: "commissions" },
        { label: "Settled Payouts", href: PARTNER_ROUTES.payouts, icon: "payoutBatches" },
      ],
    },
    {
      title: "Products & Contracts",
      icon: "products",
      items: [
        { label: "Product Catalog", href: PARTNER_ROUTES.catalog, icon: "products" },
        { label: "Contract Amendments", href: PARTNER_ROUTES.contractAmendments, icon: "subscriptions" },
      ],
    },
    {
      title: "Requests",
      icon: "serviceDesk",
      items: [
        { label: "Subscription Requests", href: PARTNER_ROUTES.subscriptionRequests, icon: "subscriptions" },
        { label: "KYC & Login Requests", href: PARTNER_ROUTES.kycRequests, icon: "governance" },
        { label: "Help & Service Desk", href: PARTNER_ROUTES.serviceDesk, icon: "support" },
        { label: "Notifications", href: PARTNER_ROUTES.notifications, icon: "reminders" },
      ],
    },
    {
      title: "Reports & Account",
      icon: "reports",
      items: [
        { label: "My Reports", href: PARTNER_ROUTES.reports, icon: "reports" },
        { label: "My Account", href: PARTNER_ROUTES.profile, icon: "profile" },
      ],
    },
  ],
  CUSTOMER: [
    { title: "Dashboard", icon: "home", items: [{ label: "Dashboard", href: CUSTOMER_ROUTES.dashboard, icon: "home" }] },
    { title: "Product Catalog", icon: "products", items: [{ label: "Product Catalog", href: CUSTOMER_ROUTES.catalog, icon: "products" }] },
    {
      title: "My Contracts",
      icon: "subscriptions",
      items: [
        { label: "My Contracts", href: CUSTOMER_ROUTES.subscriptions, icon: "subscriptions" },
        { label: "My amendment requests", href: CUSTOMER_ROUTES.contractAmendments, icon: "subscriptions" },
      ],
    },
    { title: "Payments & Receipts", icon: "payments", items: [{ label: "Payments & Receipts", href: CUSTOMER_ROUTES.payments, icon: "payments" }] },
    { title: "Delivery", icon: "deliveries", items: [{ label: "Delivery", href: CUSTOMER_ROUTES.deliveries, icon: "deliveries" }] },
    {
      title: "Support",
      icon: "support",
      items: [
        { label: "Support", href: CUSTOMER_ROUTES.support, icon: "support" },
        { label: "Returns / Service", href: CUSTOMER_ROUTES.support, icon: "serviceDesk" },
        { label: "SFEMI Promotional Benefit", href: CUSTOMER_ROUTES.subscriptions, icon: "luckyDraws" },
        { label: "Notifications", href: CUSTOMER_ROUTES.notifications, icon: "reminders" },
      ],
    },
    { title: "Profile", icon: "profile", items: [{ label: "Profile", href: CUSTOMER_ROUTES.profile, icon: "profile" }] },
  ],
  CASHIER: [
    { title: "Cashier Dashboard", icon: "dashboard", items: [{ label: "Dashboard", href: CASHIER_ROUTES.dashboard, icon: "dashboard" }] },
    {
      title: "Sales & Contracts",
      icon: "billing",
      items: [
        { label: "Sell Item (POS)", href: CASHIER_ROUTES.posSale, icon: "billing" },
        { label: "All Products", href: CASHIER_ROUTES.products, icon: "products" },
        { label: "Create Contract", href: CASHIER_ROUTES.contracts, icon: "subscriptions" },
      ],
    },
    { title: "Customer Search", icon: "cashCounter", items: [{ label: "Customer Search", href: CASHIER_ROUTES.collect, icon: "customers" }] },
    {
      title: "Collections",
      icon: "collections",
      items: [
        { label: "Collections", href: `${CASHIER_ROUTES.collect}?workflow=unified`, icon: "collectPayment" },
        { label: "Collection Control Center", href: CASHIER_ROUTES.collectionControlCenter, icon: "collections" },
        { label: "Direct-Sale Collection", href: `${CASHIER_ROUTES.collect}?workflow=direct-sale`, icon: "billing" },
        { label: "EMI Collection", href: `${CASHIER_ROUTES.collect}?workflow=advance-emi`, icon: "emis" },
      ],
    },
    {
      title: "Receipts",
      icon: "payments",
      items: [
        { label: "Payment History", href: CASHIER_ROUTES.payments, icon: "payments" },
        { label: "Cash Closing", href: CASHIER_ROUTES.dayClose, icon: "cashCounter" },
      ],
    },
    { title: "Support", icon: "support", items: [{ label: "Notifications", href: CASHIER_ROUTES.notifications, icon: "reminders" }] },
  ],
  VENDOR: [
    { title: "Dashboard", items: [{ label: "Dashboard", href: VENDOR_ROUTES.dashboard, icon: "dashboard", description: "Vendor operational dashboard." }] },
    { title: "Business Catalog", items: [{ label: "Business Catalog", href: VENDOR_ROUTES.catalog, icon: "products", description: "Product categories the business sources from vendors." }] },
    { title: "Quote Requests", items: [{ label: "Quote Requests", href: VENDOR_ROUTES.quotes, icon: "billing", description: "Quote requests and submissions." }] },
    { title: "Purchase Orders", items: [{ label: "Purchase Orders", href: VENDOR_ROUTES.orders, icon: "procurement", description: "Purchase order visibility." }] },
    { title: "Ledger", items: [{ label: "Ledger", href: VENDOR_ROUTES.ledger, icon: "accounting", description: "Vendor ledger entries." }] },
    { title: "Outstanding", items: [{ label: "Outstanding", href: VENDOR_ROUTES.outstanding, icon: "finance", description: "Vendor outstanding balance." }] },
    { title: "Purchase Returns", items: [{ label: "Purchase Returns", href: VENDOR_ROUTES.purchaseReturns, icon: "serviceDesk", description: "Purchase return visibility." }] },
    { title: "Products", items: [{ label: "Products", href: VENDOR_ROUTES.products, icon: "inventory", description: "Vendor product catalog." }] },
    { title: "Documents", items: [{ label: "Documents", href: VENDOR_ROUTES.documents, icon: "reports", description: "Vendor documents and uploads." }] },
    { title: "Support", items: [{ label: "Notifications", href: VENDOR_ROUTES.notifications, icon: "reminders", description: "Role-safe vendor alerts." }] },
    { title: "Profile", items: [{ label: "Profile", href: VENDOR_ROUTES.profile, icon: "crm", description: "Vendor profile and service areas." }] },
  ],
};

export const navigationByRole: Record<NavigationRole, NavItem[]> = {
  ADMIN: flattenGroups(groupedNavigationByRole.ADMIN),
  PARTNER: flattenGroups(groupedNavigationByRole.PARTNER),
  CUSTOMER: flattenGroups(groupedNavigationByRole.CUSTOMER),
  CASHIER: flattenGroups(groupedNavigationByRole.CASHIER),
  VENDOR: flattenGroups(groupedNavigationByRole.VENDOR),
};

export function normalizeRole(role: string | null | undefined): NavigationRole {
  const normalized = (role || "").trim().toUpperCase();
  switch (normalized) {
    case "ADMIN":
      return "ADMIN";
    case "PARTNER":
      return "PARTNER";
    case "CUSTOMER":
      return "CUSTOMER";
    case "CASHIER":
      return "CASHIER";
    case "VENDOR":
      return "VENDOR";
    default:
      return "CUSTOMER";
  }
}

export function getNavigationForRole(role: string | null | undefined): NavItem[] {
  return navigationByRole[normalizeRole(role)];
}

export function getNavigationGroupsForRole(role: string | null | undefined): NavGroup[] {
  return groupedNavigationByRole[normalizeRole(role)];
}

// ------------------------------------------------------------------------------------
// Legacy exports (kept for backward compatibility in imports inside the repo).
// ------------------------------------------------------------------------------------
// The exports below were previously defined at the end of this module.
// They remain here with identical names, but the navigation groups are now
// business-oriented and role-aligned for daily operations use.
// ------------------------------------------------------------------------------------
