# Frontend Architecture & Folder Boundaries

> Canonical standard for `frontend/src/`.  
> Status: **Active** (incremental adoption; no big-bang rewrites, zero deletions of existing working modules).

---

## 1. Directory Ownership Rules

| Directory | Purpose | Allowed | NOT Allowed |
| --- | --- | --- | --- |
| `src/app/` | Next.js App Router pages, layouts, route handlers | Route shells, metadata, thin page composition, `loading.tsx`, `error.tsx` | Heavy inline API clients, financial calculations, large reusable components |
| `src/services/` | Typed backend API client layer (`/api/v1/...`) | `apiFetch` wrappers, request/response types, thin barrel files (`export * from "./domain/..."`) | React hooks, JSX, UI state, financial truth calculations |
| `src/features/` | Vertical business UI workflows (canonical for **new** workflows) | Feature-specific components, hooks, forms, types (e.g. `collections/`, `direct-sale/`, `admin-dashboard/`) | Cross-app generic UI primitives |
| `src/components/` | Shared reusable UI & layout shells | `ui/`, `erp/`, `layout/`, `feedback/`, shared domain cards used across 2+ features | One-off page monoliths |
| `src/lib/` | Pure stateless helpers | Formatters, `localStorage` prefs, validation schemas, route builders, constants | React components, direct `fetch` calls bypassing `src/services/` |
| `src/config/` | Static registries & navigation config | `admin-route-registry.ts`, sidebar definitions, role metadata | Runtime state, API calls |

---

## 2. Freeze Rule for Legacy Overlapping Folders

To stop directory sprawl without breaking existing imports:

- **`src/domains/` (legacy — 11 folders):** **FROZEN.** Do not add new domains here. Existing imports remain valid and untouched until explicitly migrated.
- **`src/modules/` (legacy — only `payments/`):** **FROZEN.** Do not add new modules here. New payment workflows belong in `src/features/` and `src/services/`.
- **New vertical workflows:** Place in **`src/features/<domain>/`** with API calls in **`src/services/<domain>/`**.

---

## 3. Large Service File Split Standard (Barrel Pattern)

When any `src/services/<domain>.ts` exceeds **~1,200 lines**, split it incrementally using a **non-breaking barrel**:

1. Create `src/services/<domain>/` containing focused sub-files (`types.ts`, `<subdomain-a>.ts`, `<subdomain-b>.ts`, ...).
2. Keep `src/services/<domain>.ts` as a thin barrel re-exporting every sub-file (`export * from "./<domain>/..."`).
3. **Never force callers to rewrite imports** (`@/services/<domain>` continues to work unchanged).
4. Verify zero regressions with `npm run typecheck` and targeted `eslint`.

Applied first to:
- `src/services/inventory.ts` (3,186 lines) → `src/services/inventory/` + barrel
- `src/services/accounting.ts` (2,687 lines) → `src/services/accounting/` + barrel

---

## 4. Stylesheet Organization (`src/app/styles/`)

`src/app/globals.css` stays a thin entrypoint importing focused stylesheets in **strict cascade order**:

1. `@import "tailwindcss";`
2. `@import "./styles/theme.css";` — `@theme` tokens, `:root` / `.dark` palettes, `oklch` fallbacks
3. `@import "./styles/public.css";` — `.public-app` marketing/storefront & reveal animations
4. `@import "./styles/admin.css";` — `.dashboard-app`, `.workspace-*`, `.surface-*`, desktop ERP shell
5. `@import "./styles/contrast.css";` — global light/dark readability & pastel-gradient safety net
6. `@import "./styles/print.css";` — `@media print` paper-safe rules

---

## 5. Terminology Guardrail

All newly written frontend copy, labels, and documentation must use **SFEMI** terminology (**SFEMI**, **SFEMI ID**, **SFEMI Beneficiary**, **SFEMI Promotional Benefit**), never legacy lottery wording.

