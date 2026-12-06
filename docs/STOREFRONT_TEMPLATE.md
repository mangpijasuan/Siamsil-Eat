# Siamsil Restaurant — Storefront Template System v1.1

**Status: owner-approved product direction. A first version of all ten layouts is on `main`, switched off for guests; the Design Studio is future work.** Neither is a prerequisite for the first commercial launch. Resolve the kitchen connectivity issue, run and record the Stripe sandbox scenarios, and prioritize the first paying restaurant under [the 90-day plan](90_DAY_EXECUTION_PLAN.md). No production deployment or claim of certification follows from this document. PR #42 remains open and is outside this work.

## Collection and design foundation

The [official registry](design/storefront/REGISTRY.md) defines ST-001 through ST-010 and links individual specifications. Each template has its own typography, responsive header, navigation, hero, menu, cards, category controls, interactions and footer—not merely a palette change. Merchant brand overrides must remain accessible. The uploaded Figma Restaurant Ordering UI is the primary visual reference for Signature and the shared component foundation; the source-inspected layout mapping and prototype limitations are in [Signature](design/storefront/templates/signature.md). Rendered appearance, rights, accessibility and implementation remain to be verified. Specifications are design intent, not a claim that the reference was implemented or fully audited.

Today `restaurants.branding` supports validated colors, a locally provisioned logo, tagline, menu search, favorites and a `template` choice (one of the ten IDs); the owner-facing editor offers a subset. It is not an upload system or publishing studio. See [architecture](ARCHITECTURE.md). Preserve Zogam Cafe's existing look and behavior until a separately reviewed migration and opt-in rollout.

The [visual direction and first Signature implementation slice](design/storefront/VISUAL_DIRECTION.md) maps the owner's twelve reference screenshots to the collection and records the work needed for the first implementation PR.

## Implementation status

Last updated 6 December 2026.

| | State |
| --- | --- |
| Ten layouts (`app/r/[slug]/storefront-designs.ts`, `storefront-templates.css`) | On `main` ([#66](https://github.com/mangpijasuan/Siamsil-Restaurant/pull/66), [#84](https://github.com/mangpijasuan/Siamsil-Restaurant/pull/84)). First versions: each has its own hero and menu layout and accent, not yet the full per-template typography, header, footer and interaction detail written in the template pages. |
| Guests see a chosen design | **Off.** Only when `STOREFRONT_TEMPLATES_ENABLED=true` is set on the web app. Unset, every guest gets the current storefront and owners cannot publish a design. See [STOREFRONT_DESIGN_ROLLOUT.md](STOREFRONT_DESIGN_ROLLOUT.md) and [DEPLOYMENT.md](DEPLOYMENT.md). |
| Owner preview | Done: a design picker and an owner-only read-only preview on real menu data (`/r/preview/<design>`), which cannot take orders. |
| Safe reading and editing | Done ([#81](https://github.com/mangpijasuan/Siamsil-Restaurant/pull/81), [#83](https://github.com/mangpijasuan/Siamsil-Restaurant/pull/83)): an unknown design name falls back to the current storefront without losing the restaurant's branding; saving other branding keeps the saved design; a design alone is not custom branding. |
| Browser tests | Each design at phone, tablet and desktop sizes, light and dark, with and without photos; one guest checkout per design. Not yet visual-regression baselines or an accessibility audit. |
| Design Studio (drafts, publish history, rollback, uploads, customization) | Not built. |
| Accessibility (WCAG 2.2 AA), real-device checks, performance budgets | Not done. |

Phases 1 to 5 of the roadmap below therefore have a first version on `main`, switched off; Phases 6 and 7 are not started. Turning designs on for a real restaurant is a founder decision.

## Shared commerce and boundaries

Use the existing Next.js multi-tenant application and existing shared menu, availability, modifiers, cart, server-side quoting, order lifecycle, payment and Stripe Connect integrations, platform fee calculation, tax, discounts, refunds, KDS, QR ordering, tracking, customer management, reporting and authentication as applicable. These names describe integration boundaries and the intended platform; they do not assert that every capability (such as full inventory, loyalty or AI) exists today. Future capabilities integrate through the same shared engine; do not duplicate payment or order-processing logic per template. Maintain existing server-side tenant isolation and roles.

Appearance selection, draft, preview, publish, switching, reset and rollback must never modify menu or business data, payment settings, active orders, fees or financial records. Prices, availability, discounts and totals remain server-authoritative. A single appearance publish may not change the checkout flow or financial policy.

## Storefront Design Studio — future scope

- Ten-template gallery and representative desktop, tablet and mobile previews; previews use tenant-scoped draft data and never create real orders or expose private content to search engines.
- Owner-authorized configuration for logo, approved typography and colors, hero image and content, supported menu layouts, header and footer. Keep inputs structured and allowlisted; no arbitrary HTML, CSS, scripts, unsafe external URLs or unchecked uploads. Validate media type, size, ownership, processing and retention before asset upload is enabled.
- Versioned tenant-owned schemas with explicit defaults, migration and backwards compatibility. Unknown template IDs or invalid configs safely fall back to the current compatible presentation; do not overwrite existing branding. Define conversion and test it before adoption.
- Persist drafts separately from the published configuration. Publish atomically with authorization, validation, optimistic concurrency and an audit record. Version history shows who changed what and when. Rollback republishes a validated earlier appearance as a new version, without reverting business records. Preview and reset do not publish implicitly.
- Handle asset lifecycle, including protection from orphan cleanup for published and retained rollback versions, before supporting uploads. Restore behavior and cache invalidation must be verified before release.

## Quality and release gates

Target WCAG 2.2 AA and verify contrast, keyboard and assistive technology, focus, touch targets, zoom and reflow across templates, themes and merchant overrides. Test tenant isolation and owner-only changes on the server; security-review schema and uploads. Verify responsive images, performance budgets and SEO, including preview privacy. Establish visual regression baselines for mobile, tablet and desktop, missing images and long content; review image changes with humans.

Run cross-template functional regression for menu availability, modifiers, cart, quote, checkout, Stripe sandbox capture/refund and webhook replay, QR and order tracking, plus tenant isolation and publish/rollback. Include concurrent edits, cache behavior, failure recovery and no-change checks on orders and financial settings. Record dated environment, commit, results and limitations. A design specification alone is not evidence of accessibility, security or payment certification.

## Implementation roadmap

These phases are sequenced increments (see the implementation status above), subject to the launch gates and separate implementation review; each can be split into small PRs.

1. Shared design system and template engine, versioned configuration and safe fallback.
2. Signature and opt-in Zogam Cafe integration, preserving existing branding.
3. Café, Express and Essential.
4. Prestige, Heritage and Hearth.
5. Harvest, Urban and Grand.
6. Complete Design Studio with secure customization, drafts, previews, version history and rollback.
7. Cross-template quality, security, accessibility, performance and payment validation before any broader release.

A template's readiness is independent of its registry entry. Implement and validate preview/publish mechanisms in safe increments when needed by earlier phases; Phase 6 completes the full studio rather than implying earlier work has no safety controls.

## Commercial direction

Offer all ten templates to paying restaurants without per-template fees as the intended commercial direction. Subscription, transaction commission and optional service pricing require separate founder decisions and implementation; no fee, payment behavior or pricing changes are authorized by this specification. Every template uses the same approved transaction model and fee calculation, subject to the applicable order and payment method. Retail, grocery, wholesale and services are possible future directions, not current restaurant launch commitments.
