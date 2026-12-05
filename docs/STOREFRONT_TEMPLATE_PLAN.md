# Storefront template plan

How to use the Figma prototype of the customer storefront ("Restaurant Ordering UI", exported 2026-12-01) in the real product. The prototype is a visual and flow reference. It is **not** code to paste in. This page lists what to take, what not to copy, what data we are missing, and a safe order of small pull requests.

**Timing.** None of this starts before the Stripe sandbox run is confirmed and the first live order at Zogam Cafe has been taken, unless the founder decides otherwise. The storefront and checkout are where payment happens, and a redesign during validation would blur the test. See [90_DAY_EXECUTION_PLAN.md](90_DAY_EXECUTION_PLAN.md) and [UX_BACKLOG.md](UX_BACKLOG.md).

## 1. What the prototype is

| | Prototype | Our product |
| --- | --- | --- |
| Stack | Vite, React 19 and plain CSS (Tailwind is installed but barely used) | Next.js App Router, React 19, TypeScript, our design system (`app/ds.css`, `app/ui.tsx`) |
| Data | Hardcoded: two templates (a sample restaurant and Zogam), one stock photo cropped per dish | Real menus from the database, restaurant data and per-restaurant branding |
| Prices and tax | Computed in the browser (extras at a flat $1.50, tax at 8.52%) | **Item prices, discounts and tax are computed by the server.** The one exception today is the tip: the browser works out `tipCents` from the chosen percentage of the server's subtotal and sends it, and the server only checks that it is between 0 and $1,000. Whether to move that to the server is a separate decision |
| Payment | Plain text boxes for card number, expiry and CVC, prefilled with `4242 4242 4242 4242` | Card details go straight from the browser to Stripe's own payment element |
| Scope | One file, 836 lines: storefront, item sheet, cart drawer, staged checkout, confirmation page, and a separate kitchen display prototype | Many screens with tests at phone, tablet and desktop sizes |

The export's own `CLAUDE.md`, `AGENTS.md`, `.figma/` and `.tmp/` files belong to the Figma tool. They are not part of our repository and must not be committed.

## 2. Do not copy

| What the prototype does | Why not | Instead |
| --- | --- | --- |
| Card number, expiry and CVC text boxes | We never handle raw card data | Keep Stripe's payment element. Restyle around it |
| "100% goes to the restaurant team" under tips | A claim about where money goes. It must be true for the restaurant | A restaurant-controlled sentence, or none |
| "Pickup in 20–30 min" and "Today, 6:10–6:20 PM" | Hardcoded | The server's pickup times, from the restaurant's hours and prep time |
| A random order number | Fake | The real order number |
| Email field, and "we'll share updates" | We collect name and phone today. Email needs backend work and consent | Add only with the order-ready notification feature (backlog 3) |
| Prefilled "Alex Morgan" details | Demo data | Our saved-details behavior, which fills only what the guest typed before |
| Zogam's address "6930 S Lewis Ave, Tulsa" and "From the Chin Hills to Tulsa" | Unverified. The owner must confirm | Owner-entered data (see section 4) |
| Footer "Designed and powered by Siamsil Eat" | "Siamsil Eat" is not an approved identity. The approved names are in `lib/branding.ts` and [PRODUCT_NAMES.md](PRODUCT_NAMES.md) (Siamsil Restaurant). "Powered by" is off by default on restaurant storefronts and is the founder's choice | Show no product name on diner pages; follow `branding.poweredBy.enabled` |
| "All systems operational" (kitchen footer) | Overclaims. It was already removed from the kitchen restyle (#62) for this reason | "Connected" |
| The "Template preview" dropdown and "Simulate new order" button | Design tools | An owner setting, if at all. Never visible to diners |
| Google Fonts loaded from Google's servers | Slower, and sends every visitor's address to a third party | Self-host the fonts, or use system fonts |
| Everything computed in the browser | See prices above | Server-authoritative pricing stays exactly as it is |

## 3. What is worth taking

All of it rebuilt with our tokens and real data, never copied as code.

### Look (from `index.css`)

| Token | Prototype value | Use |
| --- | --- | --- |
| Green | `#173f35` (dark `#0f2f27`, soft `#dfece4`) | The sample restaurant. Close to Zogam's own forest green. Comes from the restaurant's branding data, not hardcoded |
| Cream and paper | `#f7f3ea`, `#fffdf8` | Page and card surfaces |
| Ink and muted | `#17201d`, `#68726e` | Text. Check contrast (below) |
| Paprika and gold | `#c95a36`, `#d6a73e` | Prices, accents |
| Fonts | Fraunces (headings), DM Sans (body) | Both open-licensed. Self-host |
| Radius and shadow | Cards 19px, soft large shadow, hover lift of 4px | Reuse our radius and shadow tokens; keep the lift subtle and respect reduced-motion |
| Breakpoints | 900px and 640px | Ours are different. Verify at phone, tablet and desktop sizes |

### Layouts and flow

| Prototype piece | What to take | Our file today |
| --- | --- | --- |
| Header: logo seal, name, tagline, open status, order button, cart button | A clear header with a live "Open until …" from the real hours | `app/r/[slug]/Storefront.tsx` |
| Hero with photo, headline and a few facts | Optional hero for restaurants that supply a photo and text | `Storefront.tsx`, branding data |
| Menu: search, category chips, 3-column photo cards on desktop, list cards with a left photo on phone | The card layout and chips. Must work with no photo | `Storefront.tsx`, `ds.css` |
| Item sheet: photo, required choice row, extras, quantity, price on the add button | Visual hierarchy only. Choices, extras and prices come from the server | `app/r/[slug]/ItemSheet.tsx` |
| Cart drawer with pickup note, line editing, empty state | Editing a line from the cart (backlog 13) | `Storefront.tsx` |
| Staged checkout: Details, Payment, Done; an order summary panel; "your card is charged only after the restaurant accepts" | The staged structure and the summary panel (backlog 12) | `app/r/[slug]/Checkout.tsx` |
| Confirmation with a four-step status track | A clearer status | `app/order/[token]/page.tsx` |
| Template concept (the same page with different copy and colors) | Data, not code | `lib/restaurant-branding.ts`, `app/manage/StorefrontLook.tsx` |

### Kitchen ideas in the prototype (separate PRs, after launch)

Confirming a decline with "release the payment hold"; an undo toast; elapsed against promised time; a recently-completed list with restore; print ticket; item-level checkoff; station filter; capacity modes (normal, busy, very busy, paused); move a ticket back. These match backlog items 17, 18 and 30. Station routing and capacity modes need server support that does not exist.

## 4. Data we do not have

| Needed for | Missing today | Notes |
| --- | --- | --- |
| Header, footer, cart note | **Showing the address and phone, and an owner screen to edit them.** The data itself already exists | The location record already stores the address line, city, state, postal code and phone (`locations`), and receipts read the default location's. Reuse those fields; do not add restaurant-level copies, or the storefront and receipts will disagree. Today no screen or importer sets them (database only), and the storefront does not show them |
| Hero | **Hero photo** and **headline and description copy** | Branding data has a logo, tagline and favorites. No hero or longer text |
| Cards | **Dish labels** (Guest favorite, Vegetarian, Plant-based, House special) | `featured` gives favorites only. Dietary labels need item data from the owner and a decision on wording |
| Template choice | **Owner selection, preview and public rendering** | `restaurants.branding.template` can store a supported layout name. Deploy that compatibility before enabling template selection. |
| Open status | Real hours text such as "Open until 8:30 PM" | Hours exist; the sentence must be built from them and the time zone |
| Tips copy | What tips are used for | The current checkout says "Tip for the kitchen". A restaurant-controlled sentence, so the wording matches what the restaurant does |

Any new field needs an owner screen, validation, tests, and a migration run **before** the code is deployed.

## 5. Order of work

One small pull request each, with screenshots at phone, tablet and desktop sizes, a version with no photos, and contrast checks. None starts until section 6 is met.

1. **Fonts and tokens.** Self-hosted fonts; map the palette to our existing tokens. No visible layout change.
2. **Menu page look.** Header, optional hero, search, chips and cards, behind a per-restaurant setting that is **off by default**. Zogam is the first to turn it on.
3. **Restaurant data.** An owner screen to edit the default location's address and phone (no migration; the fields exist), and showing them on the storefront. Hero photo and hero copy are new fields and need a migration, validation and an owner screen.
4. **Item sheet polish.** Visual only.
5. **Staged checkout.** Details, then Payment, then Confirmation, with the summary panel. Server pricing, Stripe handling and retry protection exactly as they are. Needs its own end-to-end tests.
6. **Cart line editing and confirmation status track.**
7. **Kitchen improvements,** one idea per pull request.

## 6. Conditions before starting

- The Stripe scenarios in [STRIPE_SANDBOX.md](STRIPE_SANDBOX.md) are confirmed in [LAUNCH_EVIDENCE.md](LAUNCH_EVIDENCE.md).
- Zogam Cafe has taken its first live order, or the founder has decided to do this earlier and accepted the risk.
- Names follow `lib/branding.ts` and [PRODUCT_NAMES.md](PRODUCT_NAMES.md): the approved product identity is **Siamsil Restaurant**, and the founder is keeping the Siamsil name for now. Templates show no product name. "Siamsil Eat" and "Stire" are not approved identities and must not appear.
- Contrast, no-photo and three-size checks are part of each pull request.

## 7. Checks that apply to every step

| Check | How |
| --- | --- |
| Contrast | Body text and small uppercase labels at least 4.5:1; prices in paprika on cream tested; text on the hero photo tested at several image brightnesses |
| No photo | Every card, the header and the hero work with none |
| Three sizes | Phone, tablet and desktop, with no sideways scrolling |
| Reduced motion | Hover lifts and drawer animation respect it |
| Keyboard and screen reader | Focus order, labels and the drawer and sheet focus handling kept |
| Pricing | The browser shows server-returned item prices, discounts and tax. The tip amount is computed in the browser today (see section 1); a template must not change that behavior |
| Restaurant brand | The diner sees the restaurant's brand, not Siamsil's, unless the founder turns "Powered by" on |
| Money paths | Tests for checkout, retry, decline, expiry and refund all still pass |
