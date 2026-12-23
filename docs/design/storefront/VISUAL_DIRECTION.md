# Storefront visual direction and first implementation slice (history)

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

## Phone photo experience

Current baseline on main (source inspection, not a device test): the owner menu editor selects, previews, replaces and removes a food photo. It uses the browser to orient and resize images to a maximum dimension of 1200 pixels and encodes JPEG at quality 0.85 before upload. The server accepts JPEG, PNG or WebP up to 1.5 MB and limits each restaurant to 500 stored images. Browser decoding support, including iPhone HEIC/HEIF, varies and must be tested on actual devices; unsupported formats show an error. Stored uploads are converted images, not preserved originals. Menu image cleanup removes unattached photos. Existing hero selection uses a featured menu photo when available.

Signature must present existing owner photos well at different aspect ratios and provide a graceful no-photo layout. Test portrait, landscape, dim and low-resolution samples on iPhone Safari and Android Chrome; avoid stretching, verify important food remains in frame, and measure loading on mobile connections. Use appropriately sized images, preserve orientation and do not invent or replace merchant photos.

Future merchant workflow: guide image selection and consent to use photos; offer a crop/focal-point control with accessible controls and a reset, plus previews at phone, tablet and desktop sizes. Provide understandable progress, failure and retry states; do not publish unfinished edits. Decide whether original retention is needed and document size, privacy, metadata stripping, limits, and delete behavior before promising it. Plan dedicated hero and logo uploads, image ownership, validation, version retention and orphan-cleanup changes separately from existing menu photos. Keep tenant isolation and confirm that older published and rollback assets cannot be pruned.

Acceptance: real-device evidence for supported phone formats and orientation; large or unsupported files fail helpfully; changes appear only for the correct tenant; published images load quickly; sparse menus remain attractive; and editing or replacing a photo does not change orders, prices or payment settings. Crop, rotation, focal-point editing and cross-device studio previews are planned capabilities, not verified as currently available.

## First implementation slice — Signature

*This plan has been carried out: Signature and the other nine layouts are on `main`, switched off for guests. The steps below are kept as the original plan; the [implementation status](../../STOREFRONT_TEMPLATE.md#implementation-status) says what is and is not done. Steps 4 to 6 (real-device and accessibility checks, sandbox evidence, owner review) are still open.*

After launch priorities permit, prepare a separate small implementation PR based on the current merged code:

1. Inspect the current storefront, merchant branding, checkout and existing tests. Inventory the real Zogam menu and image coverage; use the Figma export as a visual reference, not a production payment implementation.
2. Build an opt-in Signature presentation in the existing application behind a safe default so existing restaurants, including Zogam, keep their current storefront unless separately enabled. Preserve server pricing, cart, modifiers, QR ordering, checkout, Stripe and tenant boundaries. No merchant data or payment settings change.
3. Implement responsive hero, menu categories, search, product cards or sparse-photo rows, desktop cart access and mobile cart. Existing logo and merchant colors must survive, and missing imagery needs a graceful fallback. No new mock card fields or simulated transaction states.
4. Demonstrate desktop, tablet and phone screens using realistic non-sensitive sample data, including no-photo, closed, sold-out and long-text cases. Check keyboard navigation, focus, contrast, zoom, reduced motion and screen-reader labels; record limitations.
5. Run the repository-required typecheck, test and build, plus targeted visual and ordering regression tests. Exercise modifier selection, quote, cart, checkout and QR without changing production data. Record Stripe sandbox evidence separately; do not infer payment certification from mocks.
6. Request owner review of screenshots, accessibility results and rollout/rollback instructions. No deployment or activation follows from this plan.

The full configuration studio, dedicated hero and logo uploads, publishing history and rollback are separate future work; existing menu-photo uploads are available as described above. Do not imply they exist after this first slice. Protect the first commercial launch: kitchen connectivity, the Stripe sandbox and the first paying restaurant remain priorities. PR #42 is out of scope.
