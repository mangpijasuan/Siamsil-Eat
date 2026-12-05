# Stire — integrated technology ecosystem master plan v1.0

**Stire** (STYRE, /staɪr/) is the founder-approved commercial ecosystem of Siamsil Technologies. *One Ecosystem. Endless Possibilities.* Stire Restaurant is its first industry product. SROS, STEOS and Siamsil Restaurant are earlier branding directions; see [REBRANDING_MIGRATION.md](REBRANDING_MIGRATION.md). The existing filename is retained for link compatibility. This is a plan, not evidence of completed implementation.

This page is the short version of the plan. The detail is in [PRODUCT_VISION.md](PRODUCT_VISION.md), [PRODUCT_ROADMAP.md](PRODUCT_ROADMAP.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## What we are building

A platform a business runs for itself: its own storefront, customers, payments and operations, configured for its business type by turning modules on. We evolve the working restaurant platform. We do not start over, and we do not build a separate application for each industry.

## Target website and product architecture

| Surface | Proposed hostname | Scope |
| --- | --- | --- |
| Corporate | siamsil.org | Siamsil Technologies corporate identity |
| Marketing | stire.siamsil.org | Ecosystem home, products, solutions, pricing, resources, company, contact |
| Workspace | app.stire.siamsil.org | Authenticated restaurant management, role-scoped navigation |
| Ordering | order.stire.siamsil.org | Merchant-branded storefronts, QR ordering and tracking |
| Staging | stire-staging.siamsil.org | Isolated testing |
| Future services | docs, status, api, id under stire.siamsil.org | Only when justified by operational needs |

Hostnames are proposals, not verified DNS or deployed services. Start with one application and existing routes; introduce host separation only after TLS, DNS, cookie scope, CSRF/origin checks, login links, webhook endpoints, proxy trust and rollback are verified. Nested subdomains require appropriate certificate coverage. Preserve existing storefront and QR URLs; never redirect signed webhook POSTs or private order tokens blindly. Keep staging isolated and noindexed. Do not change the current staging host without approval.

### Product portfolio

- Business: Restaurant first; POS, KDS and Ordering are integrated modules. Retail, Inventory and ERP are future.
- Financial: Pay, Trade, Invest, Finance, Books and Tax are future concepts; no new regulated activities or Olbos Trade consolidation without separate approval and legal review.
- Technology: Web, Cloud, Security, Automation and Grader are future.
- Intelligence: AI, Agents, Analytics, Research and Data are future.
- Education: Academy and LMS are future.

Do not advertise planned capabilities as available. Keep merchant identity independent. Product entitlements and staff permissions must be enforced server-side, not merely hidden in navigation.

### Application organization

Retain Next.js, TypeScript, PostgreSQL, Stripe Connect, existing workers and tenant RLS. Use route groups for marketing, workspace and authentication only where useful; preserve external paths, including /r, /t, /order and /api. Keep shared logic in lib, migrations in db, assets in public, workers in scripts, and tests/e2e as existing. Do not move files solely for naming. No new database, microservice or identity system is required for the pilot.

### Design system

French navy #183153, gold #D4AF37 and white; accessible light and dark variants. Centralize platform branding in lib/branding.ts; preserve merchant-specific colors and logos. Marketing navigation should expose products, solutions, resources, company, pricing and sign-in. Workspace navigation should expose only authorized operational modules. Use responsive layouts, accessible keyboard/focus states, consistent components and honest empty/error/loading states. Final logo assets remain pending.

## Where we are

- **Built and merged:** pickup ordering with card authorization and capture, QR dine-in with pay now or pay later, a staff till with discounts and receipts, a kitchen screen, a menu editor with photos, promo codes, an owner dashboard and reports, email sign-in, database-enforced tenant isolation, and CI. Zogam Cafe has a branded storefront and a menu importer.
- **Not yet proven:** real Stripe payments, real email delivery, a live restaurant, and any business type other than restaurants.
- **Not built:** recurring subscription billing, business-type onboarding with module flags, barcode and retail features, inventory, and everything else in the module list.

## Principles

1. Modular monolith first. No microservices until a real problem needs them.
2. One platform, many modules. Industries are configurations, not forks.
3. Tenant isolation is enforced in the database, not only in code.
4. Never store raw card data. Sensitive financial actions need explicit approval.
5. Keep working software working. Evolve; do not rewrite.
6. Build a module only when a paying customer needs it. Define its boundaries first.

## Sequence

1. Launch Zogam Cafe for real and learn from it.
2. Validate the existing percentage-based fee options with actual customer and support costs; improve onboarding. Subscription billing requires founder approval.
3. Retail foundations are deferred until Restaurant meets expansion gates; then validate a universal catalog and barcodes.
4. Inventory and suppliers, then finance, then the enterprise modules, then intelligence.

Full ERP, advanced accounting, fuel integration, payroll and manufacturing are deferred until the first commercial platform is stable.

## Rebranding and website delivery sequence

1. Brand foundation: merge the founder decision, reconcile existing branding changes, update configuration, metadata, assets and tests.
2. Marketing: build the ecosystem home and Restaurant landing page; expose only verified features and approved pricing. Preserve sign-in and merchant routes.
3. Workspace: improve navigation, responsive dashboard and design consistency without changing permissions or payment behavior.
4. Infrastructure: separately approve repository rename and hostname migration; verify DNS/TLS, email, session behavior, webhooks, health, backups and rollback.
5. Pilot: prioritize storefront/checkout improvements, Stripe sandbox reconciliation, actual tax configuration, real device testing, backup restore and launch checklist. Live payments require explicit approval.
6. Expansion: apply the existing commercial gates before building retail or other modules.

Use focused PRs, review and regression checks (typecheck, unit/integration tests, build and relevant browser tests). Targets: WCAG 2.2 AA, Lighthouse performance 90+, accessibility and SEO 95+ on applicable public pages, 99.9% availability as an aspirational measured service objective, zero known critical security issues, cross-tenant leaks or duplicate captures. These are targets, not verified scores. Preserve existing launch gates in PRODUCT_ROADMAP.md and LAUNCH_CHECKLIST.md; this plan does not waive them.

## Decisions that belong to the founder

Pricing, fees and anything involving live payments; the trademark and legal-entity questions in [REBRANDING_MIGRATION.md](REBRANDING_MIGRATION.md); renaming production identifiers and the GitHub repository; and which modules to build next.
