// SUBIDHA CORE — Enterprise Offline Service Worker (v6.0)
// Full PWA resilience for Admin ERP/POS, Customers, Partners, Staff, Vendors, and Counter POS.

const STATIC_CACHE_NAME = "subidha-core-static-v6";
const PAGES_CACHE_NAME = "subidha-core-pages-v6";
const RSC_CACHE_NAME = "subidha-core-rsc-v6";
const API_CACHE_NAME = "subidha-core-api-v6";

const STATIC_ASSETS = [
  "/brand/logo.png",
  "/brand/icon-192.png",
  "/brand/icon-512.png",
  "/brand/icon-maskable-192.png",
  "/brand/icon-maskable-512.png",
  "/apple-touch-icon.png",
  "/favicon.ico",
  "/favicon-32x32.png",
  "/favicon-16x16.png",
  "/manifest.webmanifest",
];

const CORE_APP_ROUTES = [
  "/",
  "/login",
  "/business/login",
  "/customer",
  "/customer/dashboard",
  "/customer/catalog",
  "/customer/payments",
  "/customer/contracts",
  "/partner",
  "/partner/catalog",
  "/partner/customers",
  "/partner/collections",
  "/staff",
  "/staff/profile",
  "/vendor",
  "/admin",
  "/admin/today",
  "/admin/erp",
  "/admin/offline",
  // Sell, Billing, Customers, Subscriptions
  "/admin/billing",
  "/admin/billing/direct-sale",
  "/admin/billing/invoices",
  "/admin/billing/receipts",
  "/admin/customers",
  "/admin/subscriptions",
  "/admin/emis",
  // Purchases & Vendors
  "/admin/purchases",
  "/admin/purchases/requests",
  "/admin/purchases/orders",
  "/admin/purchases/receipts",
  "/admin/purchases/bills",
  "/admin/vendors",
  // Staff & HR
  "/admin/hr",
  "/admin/hr/staff",
  "/admin/hr/attendance",
  "/admin/hr/leave",
  "/admin/hr/expenses",
  "/admin/hr/payroll",
  "/admin/hr/salary-payments",
  // Inventory & Products
  "/admin/inventory",
  "/admin/inventory/stock-on-hand",
  "/admin/inventory/items",
  "/admin/inventory/adjustments",
  "/admin/inventory/ledger",
  "/admin/inventory/movements",
  "/admin/inventory/locations",
  "/admin/products",
  // Accounting
  "/admin/accounting",
  "/admin/accounting/chart-of-accounts",
  "/admin/accounting/finance-accounts",
  "/admin/accounting/journals",
  "/admin/accounting/expenses",
  "/admin/accounting/books",
  "/admin/accounting/books/cash",
  "/admin/accounting/books/bank",
  "/admin/accounting/trial-balance",
  "/admin/accounting/profit-loss",
  "/admin/accounting/balance-sheet",
  // Finance & Collections
  "/admin/finance",
  "/admin/finance-control",
  "/admin/finance/collect",
  "/admin/finance/daily-close",
  "/admin/finance/outstandings",
  "/admin/finance/transfers",
  "/admin/payments",
  "/admin/collections",
  "/admin/settlements",
  // Manufacturing & Deliveries
  "/admin/manufacturing",
  "/admin/manufacturing/jobs",
  "/admin/manufacturing/boms",
  "/admin/deliveries",
];

function buildRscCacheKey(url) {
  const params = new URLSearchParams(url.search);
  params.delete("_rsc");
  const qs = params.toString();
  return qs ? `${url.pathname}?${qs}` : url.pathname;
}

function extractStaticAssetUrls(text) {
  const urls = new Set();
  if (!text) return [];
  const matches = text.matchAll(/(\/_next\/static\/[^"'\s\\<>`)]+)/g);
  for (const m of matches) {
    const candidate = m[1];
    if (
      candidate.endsWith(".js") ||
      candidate.endsWith(".css") ||
      candidate.endsWith(".woff2") ||
      candidate.endsWith(".woff") ||
      candidate.endsWith(".png") ||
      candidate.endsWith(".svg")
    ) {
      urls.add(candidate);
    }
  }
  return Array.from(urls);
}

async function cacheStaticAssetsFromText(staticCache, text) {
  const assetUrls = extractStaticAssetUrls(text);
  for (const assetUrl of assetUrls) {
    try {
      const already = await staticCache.match(assetUrl);
      if (already) continue;
      const res = await fetch(assetUrl);
      if (res && res.ok) {
        await staticCache.put(assetUrl, res);
      }
    } catch {
      // ignore individual static asset cache failure
    }
  }
}

async function preCacheRoutes(routes) {
  const [pagesCache, rscCache, staticCache] = await Promise.all([
    caches.open(PAGES_CACHE_NAME),
    caches.open(RSC_CACHE_NAME),
    caches.open(STATIC_CACHE_NAME),
  ]);

  for (const route of routes) {
    try {
      const res = await fetch(route, { credentials: "same-origin" });
      if (res && res.ok) {
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("text/html")) {
          await pagesCache.put(route, res.clone());
        }
        const htmlText = await res.text();
        await cacheStaticAssetsFromText(staticCache, htmlText);
      }

      try {
        const rscRes = await fetch(route, {
          headers: { RSC: "1" },
          credentials: "same-origin",
        });
        if (rscRes && rscRes.ok) {
          const rscCt = (rscRes.headers.get("content-type") || "").toLowerCase();
          // Store RSC strictly in RSC_CACHE_NAME — never overwrite HTML in PAGES_CACHE_NAME
          if (!rscCt.includes("text/html")) {
            await rscCache.put(route, rscRes.clone());
            const rscText = await rscRes.text();
            await cacheStaticAssetsFromText(staticCache, rscText);
          }
        }
      } catch {
        // ignore individual RSC cache failure
      }
    } catch {
      // ignore individual route cache failure
    }
  }
}

// Install: Cache critical static assets immediately
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch(() => {});
    })
  );
  self.skipWaiting();
});

// Activate: Clean up older cache versions and claim clients
self.addEventListener("activate", (event) => {
  const currentCaches = [
    STATIC_CACHE_NAME,
    PAGES_CACHE_NAME,
    RSC_CACHE_NAME,
    API_CACHE_NAME,
  ];
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (!currentCaches.includes(key)) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Listen for dynamic route pre-caching from the client
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "PRE_CACHE_ROUTES") {
    const routes =
      Array.isArray(event.data.routes) && event.data.routes.length > 0
        ? event.data.routes
        : CORE_APP_ROUTES;
    event.waitUntil(preCacheRoutes(routes));
  }
});

// Fetch: Strategy depending on request type
self.addEventListener("fetch", (event) => {
  const request = event.request;

  // Never intercept non-GET requests (handled by client outbox)
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);

  // CRITICAL CSP GUARD: Only intercept same-origin requests
  if (url.origin !== self.location.origin) {
    return;
  }

  // Never cache authentication token endpoints or health probes
  if (
    url.pathname.includes("/auth/refresh/") ||
    url.pathname.includes("/auth/token/") ||
    url.pathname.includes("/health")
  ) {
    return;
  }

  // 1. Static Next.js Bundles, Manifest & Assets: Cache-first with network fallback
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/brand/") ||
    url.pathname.startsWith("/images/") ||
    url.pathname.endsWith(".png") ||
    url.pathname.endsWith(".jpg") ||
    url.pathname.endsWith(".jpeg") ||
    url.pathname.endsWith(".webp") ||
    url.pathname.endsWith(".svg") ||
    url.pathname.endsWith(".ico") ||
    url.pathname.endsWith(".woff2") ||
    url.pathname.endsWith(".woff") ||
    url.pathname.endsWith(".webmanifest") ||
    url.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(
      caches.open(STATIC_CACHE_NAME).then((staticCache) =>
        staticCache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request)
            .then((response) => {
              if (response && response.status === 200) {
                staticCache.put(request, response.clone());
              }
              return response;
            })
            .catch(() => new Response("", { status: 404 }));
        })
      )
    );
    return;
  }

  // 2. Next.js App Router Client-Side Route Transitions (RSC / _rsc)
  // Check RSC_CACHE_NAME ONLY (never PAGES_CACHE_NAME) and key by pathname without _rsc hash.
  if (
    request.headers.get("RSC") === "1" ||
    url.searchParams.has("_rsc")
  ) {
    const rscKey = buildRscCacheKey(url);
    event.respondWith(
      caches.open(RSC_CACHE_NAME).then((rscCache) =>
        fetch(request)
          .then((response) => {
            if (response && response.status === 200) {
              const ct = (response.headers.get("content-type") || "").toLowerCase();
              if (!ct.includes("text/html")) {
                rscCache.put(rscKey, response.clone());
              }
            }
            return response;
          })
          .catch(async () => {
            const exactRsc = await rscCache.match(rscKey);
            if (exactRsc) return exactRsc;

            const pathRsc = await rscCache.match(url.pathname);
            if (pathRsc) return pathRsc;

            return new Response(
              JSON.stringify({ error: "Offline: Route not cached", offline: true }),
              { status: 503, headers: { "Content-Type": "application/json" } }
            );
          })
      )
    );
    return;
  }

  // 3. Full Page Navigation (HTML): Network-first with HTML-only cache fallback
  if (request.mode === "navigate") {
    event.respondWith(
      caches.open(PAGES_CACHE_NAME).then((pagesCache) =>
        fetch(request)
          .then((response) => {
            if (response && response.status === 200) {
              const ct = (response.headers.get("content-type") || "").toLowerCase();
              if (ct.includes("text/html")) {
                pagesCache.put(request, response.clone());
                pagesCache.put(url.pathname, response.clone());
              }
            }
            return response;
          })
          .catch(async () => {
            // 1. Exact requested URL in PAGES_CACHE_NAME
            const cached = await pagesCache.match(request);
            if (cached) return cached;

            // 2. Exact pathname (ignoring query strings) in PAGES_CACHE_NAME
            const pathCached = await pagesCache.match(url.pathname);
            if (pathCached) return pathCached;

            // 3. Role-specific cached HTML shells for offline navigation
            if (url.pathname.startsWith("/customer")) {
              const customerShell = await pagesCache.match("/customer");
              if (customerShell) return customerShell;
            }
            if (url.pathname.startsWith("/partner")) {
              const partnerShell = await pagesCache.match("/partner");
              if (partnerShell) return partnerShell;
            }
            if (url.pathname.startsWith("/staff")) {
              const staffShell = await pagesCache.match("/staff");
              if (staffShell) return staffShell;
            }
            if (url.pathname.startsWith("/vendor")) {
              const vendorShell = await pagesCache.match("/vendor");
              if (vendorShell) return vendorShell;
            }
            if (url.pathname.startsWith("/admin")) {
              const adminShell = await pagesCache.match("/admin");
              if (adminShell) return adminShell;
            }
            const homeShell = await pagesCache.match("/");
            if (homeShell && (url.pathname === "/" || url.pathname.startsWith("/public"))) {
              return homeShell;
            }

            // 4. Default Offline Shell
            return new Response(
              `<!DOCTYPE html>
              <html lang="en">
              <head>
                <meta charset="utf-8"/>
                <title>Subidha — Offline</title>
                <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
                <style>
                  body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; padding: 1rem; box-sizing: border-box; }
                  .card { max-width: 440px; width: 100%; padding: 2rem; text-align: center; background: #1e293b; border-radius: 1.25rem; border: 1px solid #334155; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); }
                  h1 { font-size: 1.35rem; margin-bottom: 0.75rem; color: #f59e0b; }
                  p { font-size: 0.9rem; line-height: 1.5; color: #94a3b8; margin-bottom: 1.5rem; }
                  button { background: #0284c7; color: white; border: none; padding: 0.75rem 1.5rem; font-weight: 600; border-radius: 0.75rem; cursor: pointer; font-size: 0.95rem; width: 100%; }
                  button:hover { background: #0369a1; }
                </style>
              </head>
              <body>
                <div class="card">
                  <h1>Device Offline</h1>
                  <p>You are currently offline. Any previously cached views, customer details, and queued actions will remain safely available and reconnect once online.</p>
                  <button onclick="window.location.reload()">Retry Connection</button>
                </div>
              </body>
              </html>`,
              { status: 200, headers: { "Content-Type": "text/html" } }
            );
          })
      )
    );
    return;
  }

  // 4. Same-origin API GET Requests: Network-first with cache fallback
  if (url.pathname.startsWith("/api/v1/")) {
    event.respondWith(
      caches.open(API_CACHE_NAME).then((apiCache) =>
        fetch(request)
          .then((response) => {
            if (response && response.status === 200) {
              apiCache.put(request, response.clone());
            }
            return response;
          })
          .catch(async () => {
            const cached = await apiCache.match(request);
            if (cached) return cached;

            const exactWithoutQuery = await apiCache.match(url.pathname);
            if (exactWithoutQuery) return exactWithoutQuery;

            return new Response(
              JSON.stringify({ error: "Offline: Network unavailable.", offline: true }),
              { status: 503, headers: { "Content-Type": "application/json" } }
            );
          })
      )
    );
    return;
  }
});

// ---------------------------------------------------------------------------
// Free Web Push (VAPID) Lock-Screen Notifications
// ---------------------------------------------------------------------------
self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const title = payload.title || "Subidha Furniture";
  const targetUrl = typeof payload.url === "string" && payload.url.startsWith("/") ? payload.url : "/";
  const options = {
    body: payload.body || "You have a new update from Subidha Furniture.",
    icon: payload.icon || "/brand/icon-192.png",
    badge: payload.badge || "/brand/icon-192.png",
    tag: payload.tag || "subidha-alert",
    renotify: true,
    data: { url: targetUrl },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification?.data?.url;
  const targetPath = typeof rawUrl === "string" && rawUrl.startsWith("/") ? rawUrl : "/";
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client && client.url.startsWith(self.location.origin)) {
          if ("navigate" in client) {
            return client.navigate(targetUrl).then((navigated) => (navigated || client).focus());
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
