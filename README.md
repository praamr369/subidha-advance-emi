# SUBIDHA CORE — Subidha EMI (SFEMI), Retail, Rental & ERP System

Production enterprise retail, POS, **SFEMI Advance EMI**, direct billing, furniture rental/leasing, accounting, manufacturing, and party-management platform for **Subidha Furniture**.

Built for daily showroom and multi-branch operations with strict append-only financial integrity, auditability, offline resilience, role-isolated workspaces, and compliant **SFEMI** terminology across customer and administrative workflows.

---

## Tech Stack

### Backend (`backend/`)
- **Framework**: Python, Django (`5.2`), Django REST Framework (`3.17`), `drf-spectacular` (OpenAPI 3.0)
- **Database**: PostgreSQL (`psycopg2-binary`), SQLite fallback for local development/tests
- **Auth & Security**: JWT (`djangorestframework_simplejwt` + token blacklisting), role-based permissions, TOTP (`pyotp`), encrypted at-rest secrets
- **PDF & Media Engine**: ReportLab (`4.2.5`), Pillow (`12.3.0`), `qrcode`
- **Background Workers**: Celery + Redis

### Frontend (`frontend/`)
- **Framework**: Next.js (`16`, App Router), React (`19`), TypeScript (`5.9`)
- **UI & Forms**: Tailwind CSS (`v4`), shadcn/ui & Radix UI, `lucide-react`, Framer Motion, React Hook Form + Zod
- **State, Media & 3D**: TanStack React Query (`v5`), `react-easy-crop` (Passport Photo Studio), `react-qr-code`, Three.js & `@google/model-viewer`
- **Quality & Testing**: ESLint (`9`), custom route registry validator (`check:routes`), Playwright E2E, offline/unit test runners

---

## Core Business Capabilities

### 1. SFEMI Advance EMI & Batch Subscriptions
- Batch creation and lifecycle management with deterministic **SFEMI ID** slot allocation (`subscriptions` & batch engine).
- Support for multiple financially independent subscriptions per customer across products and batches.
- Deterministic EMI schedule generation, advance collection, partial payments, prepayments, delinquency/defaulter recovery tracking, cancellation, and formal contract amendments / recontracting.
- **SFEMI Monthly Promotional Benefit**: Idempotent, auditable eligibility evaluation that waives **remaining future EMIs only** without ever mutating already-settled historical payments.

### 2. Direct Sales, POS Billing & Collection Control Center
- Fast showroom **Direct Sale** billing (`DirectSale`), B2B sales, GST Tax Invoices and Commercial Non-GST Invoices, credit/debit notes, and unapplied customer advances.
- Unified payment collection desk (Cash, UPI, Bank, Cheque, Gateway) with split settlement desk and Cashier Day-Close variance workflows.
- Reversal/Void workbench using compensating reversal ledger entries (preserving append-only history).
- Self-service Customer Direct Sale Portal (`/customer/direct-sales` and `/customer/direct-sales/[id]`) for registered portal customers.

### 3. Furniture Rental & Leasing (LIVE)
- Active rental and leasing contracts (`contracts`) with segregated deposit accounting, recurring monthly rent/lease demands, asset inventory hire tracking (`/admin/rent-lease/assets`), handover/return condition inspection checklists (Grades A–D), and damage/dues recovery workflows.
- Security deposit liability lifecycle (collection, adjustment, deduction, forfeiture, and net bank-transfer refunds) bridged directly into double-entry accounting without overlapping SFEMI ID or promotional benefit rails.
- Full Rent & Lease parameters are configured dynamically in **Business Rule Controls** (`/admin/settings/legal-controls`) and displayed in the **Business Module Hub** (`/admin/settings/business`).

### 4. Party Profiles, KYC, Passport Photos & Digital Signatures
- Unified Party Profiles across **Customers, Vendors, Partners, Staff, and CRM Parties** with both admin management and party self-service profile updates.
- **Passport Photo Studio**: Webcam/mobile camera capture, aspect-ratio cropping (`react-easy-crop`), background cleanup, and QR-linked mobile handover photo/signature capture (`/mobile-handover/[sessionId]`).
- **Digital Signatures & Photo ID Proofs**: Persistent party signatures, **Sign / Stamp Tab** canvas counter-signing (`sign-contract/[token]`, `sign-invoice/[token]`), and verified KYC ID proofs (Aadhaar, PAN, Voter ID, etc.) automatically embedded into generated Contract PDFs.

### 5. Modern Branded PDF Engine
- Server-side ReportLab generation (`backend/contracts/services/document_pdf_service.py` & `pdf_branding_service.py`) for:
  - SFEMI Contract Agreements (with party passport photo, signature, Photo ID proof, and authorised signatory)
  - Direct Sale Invoices (`GET /api/v1/billing/direct-sales/{id}/pdf/`) & Billing Invoices
  - Payment Receipts & Security Deposit Receipts
  - Staff Salary Payslips
  - Customer Financial Statements & Delivery Challans
- Includes Business Setup logo, diagonal/branded watermarks, QR/UPI verification blocks, Customer/Authorised signature blocks, and cross-platform sanitized filenames.

### 6. WhatsApp Web Direct Connect · Universal Party Hub
- **Zero-API-fee WhatsApp Web integration** (`web.whatsapp.com/send`) with automatic WhatsApp Outbox audit logging (`reminders`, `/api/v1/reminders/whatsapp/`).
- Pre-built party-aware message templates for **Customers, Vendors, Partners, Staff, and Direct numbers**:
  - Bill / Invoice, Payment Receipt, Account & Credentials, Contract Created / Active, Instalment Due, Outstanding / Overdue
  - Delivery Scheduled, Out For Delivery, Delivered / Handover, Warranty / Repair, Service Job Update
  - SFEMI Promotional Benefit, Rental Returned, Brochure & Catalog Share, Offer / Promo, and CRM Follow-up
- **Smart Link Separation**: Registered webapp customers receive clickable Customer Portal document links; walk-in/unregistered snapshot customers receive complete itemized text templates without invalid portal links.
- **Linux Ubuntu & Desktop PWA Compatible**: Uses `useSyncExternalStore` capability detection (`Download PDF File` + `Save PDF + WhatsApp Web` with 15s deferred `blob:` URL revocation on Linux/desktop browsers, plus native OS `Share PDF Direct` on Android/Windows/macOS).

### 7. Inventory, PIM, Procurement & Manufacturing
- Multi-variant **Product Information Management (`products_pim`)** with inline media thumbnails, 3D model support, HSN/SAC & tax profiles, and variant pricing.
- Append-only **Stock Ledger**, opening balances, stock adjustments, multi-warehouse/branch tracking, and automated stock reservations synchronized with dispatch.
- Procurement workflows covering vendor onboarding, RFQ/vendor quotes, purchase bills, vendor settlements/payments, and purchase returns.
- **Manufacturing**: Production jobs, Bills of Materials (BOM), WIP tracking, finished goods inward, and **Production Labor Lines** accrued directly into accounting & staff salary generation.

### 8. Double-Entry Accounting & Tax Compliance
- Full Chart of Accounts (`accounting`), Finance Accounts with dynamic `FinanceAccountCoaMapping` resolution, and automated lifecycle accounting bridges across EMI, Direct Sales, Rent/Lease, Security Deposits, Advances, Commissions, Vendor Purchases, Assets/Depreciation, Expenses, and Payroll.
- Live financial statements (**Trial Balance, Profit & Loss, Balance Sheet**), Cash/Bank/Sales/Purchase books, GST vs Non-GST tax posture, TDS/TCS registers, Fiscal Period Close Cockpit, and Bridge/Trial-Balance Reconciliation Control Towers.

### 9. CRM, Growth, Service Desk, Warranty & Delivery Logistics
- Walk-in lead capture and conversion pipelines, shareable digital product brochures & quotations (`/brochures/[token]`, `/quotations/[token]`), referrals, and promotional offers.
- Service Desk, warranty registration/eligibility checks, repair claims, extended warranty plans, and support ticketing.
- Logistics cockpit, dispatch scheduling, Proof of Delivery (POD), and customer token-based handover verification (`/delivery-handover/[token]`).

### 10. Workforce (HR), BI Analytics, AI Assistant, Migration & Privacy
- **HR & Payroll**: Staff KYC/profiles, attendance, leave management, daily tasks, staff ledger, and monthly salary sheet calculation & payslip generation.
- **BI & Control Room**: Live analytics across profitability, cashflow, inventory, batches, customer churn/risk, and Solopreneur Today command view.
- **Data Migration Center**: Staged spreadsheet/legacy import workflows (`migration_center`) with traceable `migration_batch_number` lineage for customer opening balances and legacy receivables.
- **AI & Governance**: Optional RAG AI Assistant (`ai_assistant` / n8n webhook integration), immutable audit logs, AML/risk monitoring, server backup center, and DPDP-aligned customer privacy/consent/data-export/erasure workflows.
- **Offline-First Resilience**: IndexedDB offline mutation outbox with FIFO priority replay, cross-tab sync mutex, provisional ID remapping, and desktop window-close guards.

---

## Business Module — Profile Fields, Live Business Lines & Operating Rules

Admin surfaces: **`/admin/settings/business`** (Business Hub), **`/admin/settings/business-setup/profile`** (Unified Profile & Brand), **`/admin/settings/legal-controls`** (Business & Rent/Lease Rules), **`/admin/settings/business-setup/print-branding`** (PDF Terms, Watermark & Signatory), and **`/admin/settings/compliance-policies`** (Proofs & Policy Governance).

### Business Profile & Print/Brand Fields (`BusinessProfile`, `PublicBusinessProfile`, `DocumentPrintSettings`)
- **Identity & Legal Status**: `legal_name`, `trade_name`, `business_code`, `business_type` (Sole Proprietorship, Partnership, LLP, Pvt Ltd, OPC, Public Ltd, HUF), `year_of_establishment`, `is_active`, `is_legacy_migration`.
- **Tax, Corporate & Local Registrations**: `gstin`, `pan_number`, `tan_number`, `cin_number`, `udyam_number`, `enterprise_type` (`MICRO`/`SMALL`/`MEDIUM`), `enterprise_name`, `nic_code`, `trade_license_number`, `shop_act_number`.
- **Authorized Signatory & Document Branding**: `authorized_signatory_name`, `authorized_signatory_designation`, uploaded `business_logo`, `authorized_signature`, `show_logo`, `show_watermark`, `show_upi_qr`, `document_layout_density`, per-document printed terms (`invoice_terms`, `receipt_terms`, `delivery_challan_terms`, `subscription_contract_terms`, `rent_lease_contract_terms`, `purchase_bill_terms`, `vendor_voucher_terms`, `account_statement_terms`).
- **Banking & Payment Collection**: `bank_name`, `bank_account_number`, `bank_ifsc_code`, `bank_branch`, `upi_id`, Payment Gateway credentials.
- **Address, Contact & Public Storefront**: Billing address (`address_line_1/2`, `landmark`, `city`, `district`, `state`, `postal_code` with PIN autofill, `country`), phones/emails (`primary_email`, `primary_phone`, `alternate_phone`, `support_email`, `support_phone`, `whatsapp_phone`), social links, `business_hours`, `map_url`, and zero-env analytics/SEO (`google_analytics_id`, `meta_pixel_id`, `google_search_console_id`, `seo_local_area`, `meta_title`, `meta_description`, `meta_keywords`).
- **Numbering & Locale**: `invoice_prefix`, `receipt_prefix`, FY-scoped sequential `DocumentSequence` profiles, `default_currency_code` (`INR`), `timezone_name` (`Asia/Kolkata`).

### All Active Business Lines (`BusinessRulePolicy`)
- `sfemi_enabled` (`true`) — **SFEMI Advance EMI Subscriptions**
- `direct_sale_enabled` (`true`) — **Direct Showroom & B2B Sales**
- `rent_enabled` (`true`) — **Furniture Rent Contracts**
- `lease_enabled` (`true`) — **Furniture Lease Contracts**

### Rent & Lease Business Details & Operating Rules
| Rule / Field | Default / Constraint | Governing Behavior |
| --- | --- | --- |
| **Security Deposit Range** | `20.00%` – `30.00%` (Default `20.00%`) | Mandatory refundable liability held in segregated deposit ledger prior to dispatch; never mixed with monthly rent. |
| **Default Monthly Yield** | `5.00%` per month | Monthly hire charge calculated as `product base value × monthly yield % ÷ 100`. |
| **Minimum / Lease Tenures** | Rent ≥ `1` month · Lease `6–24` months | Short-term flexible rent vs structured long-term corporate/household leasing. |
| **Stock & Possession Gate** | Physical Stock-on-Hand + Unit Lock | Rental/Lease cannot activate without physical available stock; active hire locks units from direct sale. |
| **Mandatory Activation Gate** | KYC + Premises Proof (`true`) | Activation blocked until verified identity proof, address proof, and tenancy/ownership proof are recorded. |
| **Sub-Leasing & Relocation** | Strictly Prohibited (`true`) | Title stays with Subidha Furniture; pledging, sub-letting, selling, or moving assets without written consent is barred. |
| **Grace Period & Arrears Cutoff** | `5`-day grace · `45`-day arrears cutoff | Overdue rent/lease past 45 days triggers default notice, contract termination, and asset repossession. |
| **Written Closure Notice** | `30` days prior notice | Standard notice window required before voluntary closure & pickup scheduling. |
| **Return Inspection & Grades** | Mandatory (`true`) — Grades A–D | Deposit refund is gated behind documented handover vs return inspection and itemized repair/cleaning/missing-part deductions. |
| **Deposit Refund SLA** | `7–15` working days post-inspection | Net deposit balance (after approved dues/deductions) refunded electronically without interest. |
| **Lease Buyout / Ownership** | Configurable (`lease_buyout_allowed`) | Allows approved buyout/ownership transfer terms on qualifying leases without SFEMI overlap. |

### SFEMI, Direct Sale & Compliance Rules (`BusinessRulePolicy`)
- **SFEMI Legal Classification**: `benefit_type` (`CONTRACTUAL_WAIVER`), `selection_method` (`HASH_FAIRNESS`), `funding_source` (`COMPANY_MARGIN`; `CUSTOMER_POOL_BLOCKED` rejected at model validation), and `risk_status` launch gate (future unpaid EMIs waived only; `60%–80%` advance delivery threshold; `30`-day default repossession cutoff; `7`-working-day standard refund SLA).
- **Direct Sale Rules**: `direct_sale_quotation_validity_days` (`7` days) and `direct_sale_return_window_days` (`3` days for verified manufacturing defects or specification mismatch).
- **Compliance & Tax Gates**: Enforced `kyc_masking_required`, `partner_receipt_admin_approval_required`, `gst_documents_require_hsn_sac`, strictly non-punitive `"Late Payment Charge"` wording (`penalty`/`fine`/`punishment` blocked), and automatic switching between GST Tax Documents and Commercial Non-GST Bills (`Retail Bill`, `Sale Bill`, `Money Receipt`, `Security Deposit Receipt`, `Commercial Waiver Note`, `Commercial Credit Note`, `Refund Record`).

---

## Frontend Role Workspaces (`frontend/src/app`)

| Portal | Route Prefix | UX Shell | Core Responsibilities |
| --- | --- | --- | --- |
| **Admin Control Room** | `/admin/*` | Desktop-first ERP/POS | Full store & solopreneur control across accounting, billing, SFEMI contracts, rent/lease, PIM inventory, manufacturing, CRM, HR, BI, reconciliation, and setup |
| **Cashier Desk** | `/cashier/*` | Counter POS | Fast collections, counter billing, payment verification, contracts view, and day-close variance submission |
| **Customer Portal** | `/customer/*` | Mobile-first PWA | View SFEMI subscriptions, EMI schedules, Direct Sale invoices & PDFs, receipts, KYC/profile photos, deliveries, warranty claims, and service tickets |
| **Partner Portal** | `/partner/*` | Mobile-first | Customer onboarding, KYC requests, collection requests, subscription requests, commissions, and payouts |
| **Vendor Portal** | `/vendor/*` | Mobile-first | Purchase orders, vendor quotes, product catalog, supplier ledger, outstanding balances, and purchase returns |
| **Staff Portal** | `/staff/*` | Mobile-first | Attendance, leave requests, assigned tasks, salary history, KYC, and downloadable PDF payslips |
| **Public Website** | `/*` | Responsive storefront | Product showcase, SFEMI informational & verification pages, rental/lease & direct sale enquiries, public legal/policy pages, and external token e-signing |

---

## Architecture Principles & Non-Negotiable Rules

1. **One Customer, Multiple Contracts**: Each SFEMI subscription, rental, lease, or direct sale is financially independent and traceable.
2. **Append-Only Financial Truth**: Never destructively `DELETE`, `DROP`, or overwrite settled payments, EMI schedules, stock movements, or journal entries—use audited compensating reversal/adjustment flows.
3. **Additive Schema Evolution**: Prefer nullable columns, additive tables, and backward-safe enums/defaults.
4. **Thin Views & UI, Fat Backend Services**: Financial truth, totals, waivers, ledger postings, and permissions live strictly in backend services—never computed solely in the frontend.
5. **Single Canonical Terminology**: All user-facing text, banners, marketing copy, and new documentation must use **SFEMI**, **Subidha EMI (SFEMI)**, **SFEMI ID**, and **SFEMI Monthly Promotional Benefit**.

---

## Environment Setup

### Backend (`backend/.env`)
The backend reads configuration from `backend/.env` in local development (`backend/.env.example`):

1. Copy `backend/.env.example` to `backend/.env`.
2. Set `DJANGO_SECRET_KEY` (and `JWT_SIGNING_KEY` for production).
3. Configure PostgreSQL via `DATABASE_URL` or `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT`.
   - When no DB variables are set in local development mode, Django safely falls back to local `db.sqlite3`.

**Production rules**:
- Explicit `DJANGO_ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, and `CSRF_TRUSTED_ORIGINS` are strictly enforced outside local development (missing production secrets fail fast on boot).
- Behind an HTTPS reverse proxy (Nginx/Caddy), set `TRUST_X_FORWARDED_PROTO=true` (and `USE_X_FORWARDED_HOST=true` if forwarding hosts).
- Static assets use manifest static storage outside local development (`STATIC_ROOT`, `MEDIA_ROOT`).

### Frontend (`frontend/`)
- Calls `http://127.0.0.1:8000/api/v1` by default in local development, or `NEXT_PUBLIC_API_URL` / configured proxy origin in production.

---

## Local Development & Verification Commands

### Backend
```bash
# Run dev server (from repo root)
backend/venv/bin/python backend/manage.py runserver 8000

# System & migration checks
backend/venv/bin/python backend/manage.py check --settings=core.settings.test
backend/venv/bin/python backend/manage.py makemigrations --check --dry-run

# Verify every frontend API call matches a live backend route
backend/venv/bin/python backend/manage.py check_frontend_api_urls --baseline api_url_baseline.txt --fail-on-missing --settings=core.settings.test

# Run scoped tests
backend/venv/bin/python backend/manage.py test tests.api.test_whatsapp_outbox --settings=core.settings.test
```

### Frontend
```bash
cd frontend
npm run dev              # Local Next.js server (http://localhost:3000)
npm run check:routes     # Route registry & broken link check across 650+ routes
npm run lint             # ESLint verification
npm run typecheck        # Next typegen + TypeScript check (tsc --noEmit)
npm run test:unit        # KYC, dashboard presets, invoice delivery, production fixes, offline suite
npm run build            # Full production Next.js build (Linux & Windows compatible)
```

### Release-Candidate & Health Endpoints
- `bash scripts/run-release-candidate.sh` — Full release validation orchestrating backend checks, frontend checks, and smoke suites.
- `GET /healthz/` & `GET /api/v1/public/health/` — Process liveness probes.
- `GET /readyz/` & `GET /api/v1/public/readiness/` — Database and migration readiness probes.

---

## Repository Structure

```text
subidha-advance-emi/
├── backend/                 # Django 5 + DRF modular ERP & /api/v1 backend
├── frontend/                # Next.js 16 App Router + TypeScript + PWA frontend
├── compliance_templates/    # Statutory & policy template seeds
├── docs/                    # Architecture, accounting bridges, operations, SEO & release docs
├── scripts/                 # Release candidate runner, env checks & agent sync utilities
├── docker-compose.yml       # Containerized stack definition
├── nginx.conf               # Reverse proxy configuration
├── AGENTS.md                # Canonical AI guardrails & engineering contract
├── CLAUDE.md                # Operational UI/backend instructions
├── CHANGELOG.md
└── README.md
```

---

## Instructions for AI Assistants

All AI assistants (**Antigravity, Claude, Gemini, Codex, Cursor, Copilot, Windsurf**) **MUST** read and obey before making any change:
- `AGENTS.md` (strict 6-rule safety & SFEMI terminology guardrails)
- `docs/STRICT_GUARDRAILS.md`
- `docs/SUBIDHA_CORE_PROJECT_RULEBOOK.md`
- `docs/admin-ui/subidha_admin_desktop_ui_priority_handover.md` (before frontend UI work)

Never run destructive DB or file commands, never commit/push autonomously without explicit user approval, reuse existing files/services additively, verify every change with the appropriate gates above, and preserve backward compatibility across SFEMI, Direct Sales, Rental, Lease, and Accounting ledgers.
