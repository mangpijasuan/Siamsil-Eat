# Storefront visual direction and first implementation slice

Status: design planning only. These are visual inspirations supplied by the owner, not assets or designs licensed for reproduction. Do not copy another brand's logo, exact layout, text, photographs or distinctive artwork. Create original Siamsil designs using merchant-owned or appropriately licensed imagery, fonts and assets.

## Reference mapping

| Template | Reference cues | Original Siamsil direction |
| --- | --- | --- |
| Signature | Figma restaurant UI and pasta ordering page | Photo-led editorial introduction, searchable menu, compact optional rows and visible desktop order summary. Preserve the mobile cart drawer and existing checkout. |
| Café | Daily Grind café and coffee-drink page | Warm restrained café story, featured drinks and pastry cards, distinctive typography and an inviting menu. |
| Express | Burger landing page | High-energy composition, bold product imagery, high-visibility order action and quick-add menu. |
| Prestige | Dark fine-dining presentation | Elegant type, atmospheric imagery, quiet navigation and a legible menu that remains useful for online ordering. |
| Heritage | Traditional Asian-food page | Merchant-led cultural story, food imagery and restrained patterns chosen by the merchant; avoid generic cultural stereotypes. |
| Essential | FoodHub menu and clean food catalog | Search-first ordering, compact category navigation, accessible prices and low-friction item selection, including menus without photographs. |
| Harvest | Green healthy-food page | Airy natural presentation, ingredient-focused imagery and optional labels backed by merchant-supplied data. |
| Urban | StreetBite street-food design | Strong editorial type, compact navigation, asymmetrical composition and an unmistakable order action. |
| Hearth | Casa di Pizza | Warm shared-meal hero, approachable family-style menu and clear contact and pickup information. |
| Grand | Buffet and catering package page | Professional event-oriented presentation and structured package cards, only where the required data and ordering support exist. |

These directions adapt ideas from twelve provided screenshots. They do not promise reservations, delivery, catering packages, nutrition claims or any other unimplemented capability. The Figma source is Signature's primary reference; see [Signature](templates/signature.md).

## Shared polish standard

Use a clear merchant identity, consistent spacing, readable type, accessible contrast and visible focus, responsive image crops, usable touch targets, meaningful empty/loading/error states, and a clear path to the menu and cart. Designs must work with long names and sparse or absent photos, as well as light and dark modes where supported. Verify visual distinctions at phone, tablet and desktop; no template should be a palette-only clone. Mock claims, invented reviews, menu data, availability or pickup estimates must never appear as real merchant information.

## First implementation slice — Signature (planned)

After launch priorities permit, prepare a separate small implementation PR based on the current merged code:

1. Inspect the current storefront, merchant branding, checkout and existing tests. Inventory the real Zogam menu and image coverage; use the Figma export as a visual reference, not a production payment implementation.
2. Build an opt-in Signature presentation in the existing application behind a safe default so existing restaurants, including Zogam, keep their current storefront unless separately enabled. Preserve server pricing, cart, modifiers, QR ordering, checkout, Stripe and tenant boundaries. No merchant data or payment settings change.
3. Implement responsive hero, menu categories, search, product cards or sparse-photo rows, desktop cart access and mobile cart. Existing logo and merchant colors must survive, and missing imagery needs a graceful fallback. No new mock card fields or simulated transaction states.
4. Demonstrate desktop, tablet and phone screens using realistic non-sensitive sample data, including no-photo, closed, sold-out and long-text cases. Check keyboard navigation, focus, contrast, zoom, reduced motion and screen-reader labels; record limitations.
5. Run the repository-required typecheck, test and build, plus targeted visual and ordering regression tests. Exercise modifier selection, quote, cart, checkout and QR without changing production data. Record Stripe sandbox evidence separately; do not infer payment certification from mocks.
6. Request owner review of screenshots, accessibility results and rollout/rollback instructions. No deployment or activation follows from this plan.

The full configuration studio, asset uploads, publishing history and rollback are separate future work. Do not imply they exist after this first slice. Protect the first commercial launch: kitchen connectivity, the Stripe sandbox and the first paying restaurant remain priorities. PR #42 is out of scope.
