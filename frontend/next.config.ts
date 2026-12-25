process.env.NEXT_TELEMETRY_DISABLED = "1";
import type { NextConfig } from "next";

function buildRemotePatterns() {
  const candidates = [
    "http://localhost:8000",
    "http://127.0.0.1:8000",
    "http://localhost:8100",
    "http://127.0.0.1:8100",
    "https://images.unsplash.com",
    process.env.NEXT_PUBLIC_API_BASE_URL
      ? process.env.NEXT_PUBLIC_API_BASE_URL.replace(/\/api\/v1\/?$/, "")
      : null,
    process.env.PLAYWRIGHT_API_URL || null,
    process.env.PLAYWRIGHT_BACKEND_ROOT || null,
  ];

  const seen = new Set<string>();
  const patterns: Array<{
    protocol: "http" | "https";
    hostname: string;
    pathname: string;
    port?: string;
  }> = [];

  for (const candidate of candidates) {
    if (!candidate) continue;

    try {
      const url = new URL(candidate);
      const key = `${url.protocol}//${url.hostname}:${url.port}`;

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);

      patterns.push({
        protocol: url.protocol.replace(":", "") as "http" | "https",
        hostname: url.hostname,
        pathname: "/**",
        ...(url.port ? { port: url.port } : {}),
      });
    } catch {
      // Ignore malformed runtime env values and keep the safe defaults.
    }
  }

  return patterns;
}

// ─── Canonical admin route redirects ─────────────────────────────────────────
// Server-level permanent redirects replacing individual page.tsx redirect shims.
// Handled at HTTP layer before React rendering. page.tsx redirect files removed.
const ADMIN_PERMANENT_REDIRECTS: Array<{ source: string; destination: string }> = [
  // Legacy singular / old-name routes
  { source: "/admin/emi/overdue", destination: "/admin/emis/overdue" },
  { source: "/admin/lucky-draw", destination: "/admin/lucky-draws" },
  { source: "/admin/lucky-draw/history", destination: "/admin/lucky-draws" },
  { source: "/admin/staff", destination: "/admin/hr/staff" },
  { source: "/admin/workspace", destination: "/admin/erp" },
  // Reports-center landing → reports hub ([reportKey] sub-route stays)
  { source: "/admin/reports-center", destination: "/admin/reports" },
  // Finance alias routes
  { source: "/admin/finance/outstandings", destination: "/admin/outstandings" },
  { source: "/admin/finance/customer-advances", destination: "/admin/customer-advances" },
  // Commission typo + wrong-group aliases (all → canonical)
  { source: "/admin/finance/commisions", destination: "/admin/finance/commissions" },
  { source: "/admin/partner/commisions", destination: "/admin/finance/commissions" },
  { source: "/admin/partner/commissions", destination: "/admin/finance/commissions" },
  { source: "/admin/partners/commisions", destination: "/admin/finance/commissions" },
  // Lucky Plan alias
  { source: "/admin/lucky-plan/lucky-ids", destination: "/admin/lucky-ids" },
  // Delivery workspace alias → deliveries list
  { source: "/admin/delivery", destination: "/admin/deliveries" },
  { source: "/admin/delivery/workspace", destination: "/admin/deliveries" },
  { source: "/admin/delivery/create", destination: "/admin/deliveries" },
  { source: "/admin/delivery/returns", destination: "/admin/service-desk/returns" },
  { source: "/admin/delivery/pod-capture", destination: "/admin/deliveries/pod-capture" },
  { source: "/admin/delivery/pod-archive", destination: "/admin/deliveries/pod-archive" },
  // Service workspace alias → service-desk
  { source: "/admin/service", destination: "/admin/service-desk" },
  { source: "/admin/service/schedule", destination: "/admin/warranty/service-schedule" },
  // Leads alias (top-level → crm/leads)
  { source: "/admin/leads", destination: "/admin/crm/leads" },
  { source: "/admin/leads/:id*", destination: "/admin/crm/leads" },
  // Settings roles alias
  { source: "/admin/settings/roles", destination: "/admin/settings/roles-permissions" },
  // Audit alias
  { source: "/admin/audit/events", destination: "/admin/audit-logs" },
  // Requests canonical flip: top-level legacy → canonical grouped
  { source: "/admin/online-enquiries", destination: "/admin/requests/online-enquiries" },
  { source: "/admin/online-enquiries/:id*", destination: "/admin/requests/online-enquiries" },
  { source: "/admin/support-requests", destination: "/admin/requests/support" },
  { source: "/admin/support-requests/:id*", destination: "/admin/requests/support" },
  { source: "/admin/subscription-requests", destination: "/admin/requests/subscriptions" },
  { source: "/admin/subscription-requests/:id*", destination: "/admin/requests/subscriptions/:id*" },
  // Duplicate billing routes
  { source: "/admin/billing/direct-sales", destination: "/admin/billing/direct-sale" },
  { source: "/admin/sales/direct-sale/create", destination: "/admin/billing/direct-sale/create" },
  { source: "/admin/sales/direct-sale", destination: "/admin/billing/direct-sale" },
  { source: "/admin/sales", destination: "/admin/billing/direct-sale" },
  // crm/customers detail alias
  { source: "/admin/crm/customers/:id", destination: "/admin/customers/:id" },
  // Setup alias
  { source: "/admin/setup/readiness", destination: "/admin/settings/business-setup" },
  // Additional discovered alias gaps
  { source: "/admin/accounting/attendance", destination: "/admin/hr/attendance" },
  { source: "/admin/accounting/expense-claims", destination: "/admin/hr/expenses" },
  { source: "/admin/accounting/leave", destination: "/admin/hr/leave" },
  { source: "/admin/accounting/reconciliation", destination: "/admin/accounting/bridge-reconciliation" },
  { source: "/admin/accounting/staff", destination: "/admin/hr/staff" },
  { source: "/admin/analytics", destination: "/admin/reports" }, // Query params handled separately if needed
  { source: "/admin/batches/:id/generate-lucky-ids", destination: "/admin/batches/:id" },
  { source: "/admin/finance/reconciliation", destination: "/admin/accounting/bridge-reconciliation" },
  { source: "/admin/hr/expense-claims", destination: "/admin/hr/expenses" },
  { source: "/admin/legacy-dashboard", destination: "/admin/erp" },
  { source: "/admin/lucky-plan/batches", destination: "/admin/batches" },
  { source: "/admin/lucky-plan/draws", destination: "/admin/lucky-draws" },
  { source: "/admin/profiles/branches", destination: "/admin/branches" },
  { source: "/admin/profiles/customers", destination: "/admin/customers" },
  { source: "/admin/profiles/parties", destination: "/admin/crm/parties" },
  { source: "/admin/profiles/partners", destination: "/admin/partners" },
  { source: "/admin/profiles/staff", destination: "/admin/hr/staff" },
  { source: "/admin/profiles/vendors", destination: "/admin/vendors" },
  { source: "/admin/payable", destination: "/admin/payables" },
  { source: "/admin/purchases/vendor-payables", destination: "/admin/payables" }, // type=vendor_settlement
  { source: "/admin/purchases/vendor-payments", destination: "/admin/payables" },
  { source: "/admin/reconciliation", destination: "/admin/accounting/bridge-reconciliation" },
  { source: "/admin/reconciliation/runs", destination: "/admin/accounting/bridge-reconciliation" },
  // Tombstone migration — former app-router redirect stubs moved to edge
  { source: "/admin/close-cokpit", destination: "/admin/close-cockpit" }, // typo
  { source: "/admin/accounting/close-cockpit", destination: "/admin/close-cockpit" },
  { source: "/admin/manufacturing/boms/create", destination: "/admin/manufacturing/boms" },
  { source: "/admin/pim/products", destination: "/admin/products?tab=pim" },
  { source: "/admin/billing/direct-sale/create", destination: "/admin/billing/direct-sale?mode=create" },
  { source: "/admin/payments/create", destination: "/admin/finance/collect" },
  { source: "/admin/payments/history", destination: "/admin/payments" },
  { source: "/admin/partners/commissions", destination: "/admin/finance/commissions" }, // typo/wrong-group
  { source: "/admin/vendors/purchases", destination: "/admin/purchases" },
  { source: "/admin/vendors/purchase-returns", destination: "/admin/purchases/vendor-returns" },
  { source: "/admin/accounting/books/upi", destination: "/admin/accounting/books/bank" },
  // CRM Hub Deduplication redirects
  { source: "/admin/workbench", destination: "/admin/crm" },
  { source: "/admin/workbench/lead-workflow", destination: "/admin/crm/leads" },
  { source: "/admin/crm/pipeline", destination: "/admin/crm/analytics" },
  { source: "/admin/crm/pipeline-analytics", destination: "/admin/crm/analytics" },
];

const ONE_HOUR = 60 * 60;
const ONE_YEAR = 365 * 24 * 60 * 60;

// Content-Security-Policy for production only. In development it is omitted so
// Next's HMR / React Refresh (which need 'unsafe-eval') keep working.
// Allowances reflect what the app actually loads: Unsplash for a couple of CSS
// background images, jsDelivr for the QR-code script used by the print popup,
// and same-origin XHR/SSE for the API. script/style keep 'unsafe-inline'
// because Next injects inline bootstrap scripts and we don't emit per-request
// nonces; the real upload -> stored-XSS fix lives in the backend upload
// validation and the nginx /media sandbox. The locked directives (object-src,
// base-uri, frame-ancestors, form-action) are the high-value, low-breakage ones.
function securityCspHeaders(): Array<{ key: string; value: string }> {
  if (process.env.NODE_ENV !== "production") return [];
  // The browser calls the API (XHR + SSE) at NEXT_PUBLIC_API_BASE_URL. In
  // production that is same-origin, but under the Playwright smoke the app is
  // served on one port and the API on another, so connect-src must include the
  // configured API/site origin or every data fetch is blocked. Same-origin
  // values are harmlessly redundant with 'self'.
  const connectSrc = new Set<string>(["'self'"]);
  for (const key of ["NEXT_PUBLIC_API_BASE_URL", "NEXT_PUBLIC_SITE_URL"]) {
    const raw = process.env[key];
    if (!raw) continue;
    try {
      connectSrc.add(new URL(raw).origin);
    } catch {
      // ignore a malformed env value; 'self' still applies.
    }
  }
  // Always permit Google Analytics, Tag Manager & Meta (Facebook) Pixel telemetry in connect-src
  // so dynamic database-driven tracking IDs can communicate without needing static .env rebuilds.
  connectSrc.add("https://*.google-analytics.com");
  connectSrc.add("https://*.analytics.google.com");
  connectSrc.add("https://*.googletagmanager.com");
  connectSrc.add("https://stats.g.doubleclick.net");
  connectSrc.add("https://connect.facebook.net");
  connectSrc.add("https://www.facebook.com");
  // Google Identity Services (Sign in with Google)
  connectSrc.add("https://accounts.google.com");

  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'self'",
    "img-src 'self' data: blob: https: https://*.google-analytics.com https://*.googletagmanager.com https://www.facebook.com",
    "media-src 'self' data: blob: https:",
    "script-src 'self' 'unsafe-inline' https://accounts.google.com https://cdn.jsdelivr.net https://www.googletagmanager.com https://*.googletagmanager.com https://*.google-analytics.com https://connect.facebook.net",
    "style-src 'self' 'unsafe-inline' https://accounts.google.com",
    "font-src 'self' data:",
    `connect-src ${Array.from(connectSrc).join(" ")}`,
    "frame-src 'self' blob: data: https://accounts.google.com https://www.google.com https://maps.google.com",
    "worker-src 'self' blob:",
  ].join("; ");
  return [{ key: "Content-Security-Policy", value: csp }];
}

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  compress: true,
  poweredByHeader: false,
  experimental: {
    optimizePackageImports: [
      "lucide-react",
      "date-fns",
      "@radix-ui/react-navigation-menu",
      "@radix-ui/react-accordion",
    ],
    cpus: process.env.NEXT_BUILD_CPUS ? parseInt(process.env.NEXT_BUILD_CPUS, 10) : 1,
    staleTimes: {
      dynamic: 0,
      // Next.js 16 requires static stale times to be at least 30 seconds.
      // Operational pages still use React Query for immediate client refreshes.
      static: 30,
    },
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    dangerouslyAllowLocalIP: true,
    formats: ["image/avif", "image/webp"],
    deviceSizes: [360, 414, 640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    qualities: [70, 75, 78, 80, 90],
    remotePatterns: buildRemotePatterns(),
    minimumCacheTTL: ONE_YEAR,
  },
  async headers() {
    return [
      // Public static images (banners, categories, hero) - immutable long-term cache
      {
        source: "/images/:path*",
        headers: [
          { key: "Cache-Control", value: `public, max-age=${ONE_YEAR}, immutable` },
        ],
      },
      // Public uploaded/media assets
      {
        source: "/brand/:path*",
        headers: [
          { key: "Cache-Control", value: `public, max-age=${ONE_HOUR}, stale-while-revalidate=86400` },
        ],
      },
      // Public pages - short cache so content updates are visible quickly
      {
        source: "/(products|about|contact|faq|how-it-works|lucky-plan|partners|customers|winners|winner-history|apply|blog|policies|terms|privacy|rent|lease|direct-sale|lucky-plan-policy|refund-cancellation|warranty|vision-trust|rulebook|udyam-msme|contracts|grievance|payment-policy|service-policy|rental-lease-policy|delivery-policy|direct-sale-policy|lucky-plan-policy|business-compliance|data-requests)(.*)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=300, stale-while-revalidate=600" },
          { key: "X-Robots-Tag", value: "index, follow" },
        ],
      },
      // Auth/dashboard pages: no public caching, no indexing
      {
        source: "/(login|admin|cashier|customer|partner|vendor|unauthorized)(.*)",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      // Security headers for all pages
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-XSS-Protection", value: "1; mode=block" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=(self), payment=(self), usb=()",
          },
          ...securityCspHeaders(),
        ],
      },
    ];
  },
  async rewrites() {
    const rawApiUrl = process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:8000/api/v1";
    const apiOrigin = rawApiUrl.replace(/\/api\/v1\/?$/, "");
    return [
      {
        source: "/media/:path*",
        destination: `${apiOrigin}/media/:path*`,
      },
    ];
  },
  async redirects() {
    return ADMIN_PERMANENT_REDIRECTS.map(({ source, destination }) => ({
      source,
      destination,
      permanent: true,
    }));
  },
};

export default nextConfig;
