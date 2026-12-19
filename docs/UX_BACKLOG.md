# UX backlog

A ranked list of interface and experience improvements, made from a design audit and from our own review of PR #62. It is a backlog, not a commitment. Each item is a separate small pull request, and none of them starts before the launch gates in [90_DAY_EXECUTION_PLAN.md](90_DAY_EXECUTION_PLAN.md) allow it.

**Where this came from, and how far to trust it**

- **Design audit (Figma, 2026-11-30).** A review of the code, screens, design system and end-to-end tests. It was **not** a session on real devices. Its praise ("strong payment retry", "good KDS polling logic", "accessible sheets") has not been tested on a tablet or phone.
- **Our review of #62 (2026-12-01).** Typecheck, 312 tests, build and 48 browser checks at phone, tablet and desktop on the fixed commit `8d72bec`.
- **Spot checks of the audit's numbers.** Storefront 564 lines, POS 555, kitchen 443, design-system CSS 933. The audit's figures are close (it said about 470 and 950 for the last two). The phone header is a horizontal tab strip today.

## How items are tagged

| Tag | Meaning |
| --- | --- |
| **Launch** | Should exist, or be decided, before the first live order at Zogam Cafe |
| **After launch** | Good, and worth doing once a restaurant is paying and using the product |
| **Later** | Larger, or only worth it with more restaurants |
| **Skip** | Not now, and some of it conflicts with our own decisions |

Size: **S** (a day or less), **M** (a few days), **L** (a week or more).

## 1. Launch

| # | Item | Size | Why, and what is true today |
| --- | --- | --- | --- |
| 1 | **PR #62: kitchen screen restyle.** Merge after the tablet check below | S | Reviewed and fixed (restored `<h1>Kitchen</h1>`, "Connected" instead of "All systems operational", theme tokens instead of hardcoded colors, "Main kitchen" removed). Still a draft. One note: the `<h1>` sits inside a `<span>`; a `<div>` is the correct wrapper |
| 2 | **Test the kitchen screen on a real tablet** (full screen, sound, sleep, reconnecting) | S | In the plan under devices; nobody has done it |
| 3 | **Customer message when an order is accepted and ready**, with explicit consent | M | Not built (launch checklist "Not built yet"). The most visible gap for a diner. Decide email first, text later. Needs a provider, opt-in wording and opt-out |
| 4 | **Verify Apple Pay and Google Pay at checkout** | S | Only `card` is enabled in `lib/payments/stripe.ts`; whether wallets show is untested. May need a domain registration on the Stripe account |
| 5 | **Allergy notice at checkout** | S | There is a free-text note on items and a "call a waiter" prompt that mentions allergies, but no notice. Wording is a legal and food-safety question for the founder and Zogam |
| 6 | **Holiday and exceptional hours** | M | I found no support for dates outside the weekly hours. With holidays close, the pause-ordering switch is the workaround until this exists |
| 7 | **Production address chosen** before any QR code is printed | S | Table QR codes carry the address of the page that printed them ([DOMAINS.md](DOMAINS.md)) |

## 2. After launch

### Staff navigation and structure

| # | Item | Size | Notes |
| --- | --- | --- | --- |
| 8 | **Mobile staff navigation:** bottom bar (Home, Kitchen, Tables, POS, More), restaurant name and current screen in the header | M | The phone header is a horizontal strip of tabs and will get crowded. Touches every staff screen |
| 9 | **Manager sections** in place of one long "Hours & settings": Online ordering, Profile, Branding, Hours, Tables, Kitchen, Payments, Staff, Notifications, Billing, each with a status and last-saved state | L | Do it as the settings grow, in steps. Split hours from ordering settings first |
| 10 | **Onboarding checklist** on the dashboard: restaurant info, logo, menu, hours, tax and tips, connect Stripe, tablet, tables and QR, test order, test refund, publish link | L | Matters most for the second restaurant. Today the founder runs the menu importer and sets the Stripe account by a database command |
| 11 | **Dashboard split:** "Right now" (orders, tables needing attention, ordering status) and "Business performance" (sales, trends) | M | Staff see operations; owners also see performance |

### Customer ordering

| # | Item | Size | Notes |
| --- | --- | --- | --- |
| 12 | **Staged checkout:** menu, cart, details, payment, confirmation, instead of everything in one long sheet | L | Keep server-side pricing, Stripe handling and retry protection exactly as they are |
| 13 | **Edit item choices from the cart**; pickup place and instructions kept in view | M | |
| 14 | **Clearer closed and scheduled-order presentation**; store contact and pickup instructions | S | |
| 15 | **Say where tips go** (kitchen staff or the whole team) | S | Wording the restaurant sets |
| 16 | **Dietary and allergen labels** on dishes | M | Needs the owner to supply the data. Not a substitute for the notice in #5 |

### Operations screens

| # | Item | Size | Notes |
| --- | --- | --- | --- |
| 17 | **Kitchen:** decline reasons, undo for routine steps, recently-completed order recovery, due time versus elapsed time | M | Separate small PRs, after #62 |
| 18 | **Kitchen:** wake lock and full-screen recovery on tablets | S | Learn from the real-tablet test |
| 19 | **One live-status component** for kitchen, tables and others: Live, Reconnecting, Offline, Action pending, Action failed, Data may be stale | M | The new "Connected" wording in #62 is a start |
| 20 | **One pattern for destructive actions** (refund, decline, cancel, delete): confirm, show the money consequence, progress, result, retry | M | |
| 21 | **Tables:** fewer color families (Available, Active, Needs attention, Ready, Paid), keep the exact state as text, stronger service-request cue | M | Never rely on color alone |
| 22 | **Orders:** removable filter chips, date range, payment and refund filters, detail drawer, mobile cards instead of sideways scrolling | M | |
| 23 | **Menu editor:** sections for basics, price, choices and availability; duplicate item; bulk availability; unsaved-change warning; menu preview | L | |
| 24 | **Reports:** a plain-language summary first; estimated card fees clearly labeled as estimates; CSV export | M | Keep fee figures honest, never exact |
| 25 | **Pricing page:** show current plan and effective rate at the restaurant's real volume; confirm before changing | M | Pricing decisions stay with the founder |
| 26 | **Sign-in:** show the restaurant when known, say which email to use, a route for missing access, session-expiry message | S | |

## 3. Later

| # | Item | Notes |
| --- | --- | --- |
| 27 | **Full-screen POS layout:** categories and ticket always visible, big cash and card actions, a held-orders drawer | The POS component is large and handles ordering, terminal mode, held tickets and payment together |
| 28 | **Split large components** along real workflows (storefront, POS, kitchen) | Do it as part of the items above, not as a separate project |
| 29 | **Move recurring inline styles into design-system classes** | Gradually |
| 30 | Kitchen station routing, expo mode, item-level completion, printer status, capacity modes | Printed tickets are not built either |
| 31 | Staff and role management screen, device management, multi-location switching | Not checked here; confirm what exists before planning |
| 32 | Customer retention and loyalty, holiday-hours automation, saved filters, floor-map for tables | After there is a base of customers |
| 33 | Support and issue reporting inside the app | Founder-led support for the pilot is enough |

## 4. Skip for now

- Native restaurant apps.
- A marketplace, or a delivery fleet.
- Complex inventory and payroll.
- Enterprise multi-location features.
- A major design-system rewrite.
- **The audit's new names** (Siamsil Eat, Manager). They would replace "Siamsil Ordering" in `lib/branding.ts` and add a product. Diners also should not see a Siamsil product name on a restaurant's own storefront. Settle the product name first ([COMPETITIVE_STRATEGY.md](COMPETITIVE_STRATEGY.md), [PRODUCT_NAMES.md](PRODUCT_NAMES.md)), then change names only through `lib/branding.ts`.

## 5. Principle from the audit

The product needs a clearer hierarchy more than it needs more features: ordering should feel effortless to a diner, the till fast to a cashier, the kitchen screen urgent, and the manager screens organized. They share data and the design foundation, but should not all feel like one interface with different content.

## 6. Rules for working from this list

- One item per pull request, small, with tests and screenshots at phone, tablet and desktop sizes.
- Preserve working behavior: server-side pricing, payments, roles, and tenant isolation do not change as part of a visual change.
- Reuse the design system tokens. No hardcoded colors.
- Do not start an "After launch" item before the first restaurant has paid and the launch gates are met.

## Storefront collection — after launch

The owner approved ten distinct template directions and a future merchant Design Studio. See [the specification](STOREFRONT_TEMPLATE.md) and [registry](design/storefront/REGISTRY.md). This is planned work, not a first-launch gate; preserve launch priorities, merchant data and shared checkout. Break implementation into separately reviewed increments.
