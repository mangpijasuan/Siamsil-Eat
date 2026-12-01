# Competitive strategy

How Siamsil Restaurant takes the strengths of the main restaurant-ordering systems and goes after their weaknesses. This page is strategy and a build ordering. It does not set prices, fees or features. [COMPETITIVE_COMPARISON.md](COMPETITIVE_COMPARISON.md) holds the verified ChowNow numbers; this page builds on it.

**Status, 2026-12-01:** the product is not live. Zogam Cafe is the pilot, and the Stripe sandbox run, staging checks and owner confirmations are still open ([90_DAY_EXECUTION_PLAN.md](90_DAY_EXECUTION_PLAN.md), [LAUNCH_EVIDENCE.md](LAUNCH_EVIDENCE.md)). Nothing below is a reason to start building something before the first restaurant pays.

## 1. What we know and what we do not

| Fact | Source | Status |
| --- | --- | --- |
| ChowNow plans, setup fee, card fee, what is included | ChowNow's pricing page, read 2026-11-27 (see the comparison doc) | Verified on their page |
| Square Online: free tier, no monthly fee to start, syncs with Square POS | A pasted summary, no source link | **Unverified** |
| Toast Online Ordering: about $75 a month add-on, Toast POS from about $69 a month, hardware | A pasted summary, no source link | **Unverified** |
| Owner.com: $249 to $499 a month, or a 5% guest-funded fee; built-in email and SMS marketing and a search-optimized site | A pasted summary, no source link | **Unverified** |
| Marketplace commissions of 20% to 30% | A pasted summary. Zogam's own DoorDash rate is 15% (founder) | Zogam's rate is real; the range is **unverified** |
| Every "weakness" in section 2 | Reasoning from the pricing models above, not from customer evidence | **Hypotheses to test** |

Before any of this appears in sales material: read each competitor's current pricing page and terms, write the date and link in the table above, and mark each weakness as confirmed, wrong or unknown. Blanks for that are in section 6.

## 2. Advantage to take, weakness to exploit

| Competitor | Their advantage | Likely weakness (to verify) | Our response | Built today |
| --- | --- | --- | --- | --- |
| **Square Online** | Free to start, quick setup, one account for POS and online | Generic rather than restaurant-first; kitchen depth is limited (unverified) | A percentage with no monthly fee, and a setup an owner can finish alone | The pricing model exists (unapproved experiments in `lib/pricing.ts`). **Setup is not self-serve:** the founder runs the importer and sets the Stripe account id by a database command |
| **Toast** | Kitchen depth: kitchen screens, printers, modifiers; a full restaurant POS | Cost stacks up (software, add-ons, hardware); likely a contract and its own hardware (unverified) | Kitchen screen, modifiers, till and table ordering that run on a tablet or browser, with no hardware purchase | Kitchen screen, modifiers, till, QR dine-in, split payments (PR #42 not merged). **No printed tickets, no station routing** |
| **ChowNow** | Direct ordering without marketplace commissions, listings on Google and Apple Maps, a branded app, 24/7 support, 30+ POS integrations | Cost (verified from their page): $229 to $449 a month plus a setup fee of $119 to $499 plus 2.95% + $0.29 per card payment. **Unverified:** whether a restaurant must run a separate POS. The pasted summary says ChowNow works independently of your POS, and their page lists 30+ POS integrations, so assume it does **not** require one | One login for ordering, kitchen and till, with nothing to integrate; a much lower cost for a small restaurant with few orders. Do not claim ChowNow forces a POS purchase | The stack, yes. **No marketplace, no listings, no app, no 24/7 support, no integrations** |
| **Owner.com** | A website that ranks in search, automated email and SMS marketing, repeat-customer tools | Priced at $249 to $499 a month or a 5% fee; marketing-led, so may be thin on kitchen operations (unverified) | The storefront is the restaurant's own page; "Order again" brings customers back | Order again, promo codes. **No website builder, no search tools, no email or SMS marketing, no loyalty** |
| **DoorDash, Uber Eats** | Discovery of new customers, couriers | High commission, and the diner belongs to the platform | Do not compete: let them find new customers, and move repeat customers to direct ordering. The comparison doc has the per-order saving for Zogam | Direct ordering, QR, order link. **No delivery** |

## 3. Positioning

Working line, to be used only when every part is true: *the restaurant's own online ordering, kitchen screen and till in one place, for a percentage of each order and no monthly fee.*

What makes it credible today: the kitchen screen, till, QR table ordering, order-again, direct card payments into the restaurant's own Stripe account, and honest reports.

Rules, in addition to those in the comparison doc:

- Do not say "commission-free". A percentage is charged per order.
- Do not claim a feature that is not built (section 4). In particular: no order-ready messages, no printers, no loyalty or marketing, no delivery, and no automated dispute handling.
- Do not say a competitor requires something (a POS, a contract, hardware) until a source confirms it.
- Say what a restaurant keeps, with numbers for their volume, and show the sources.
- Do not compare with a competitor's price without the page and date.

## 4. Gaps to close, in order

Only items that help Zogam and the next few restaurants are "Now" or "Next". Everything else waits until there is a paying base, per the expansion gates in [90_DAY_EXECUTION_PLAN.md](90_DAY_EXECUTION_PLAN.md).

| When | Gap | Why | Size | Notes |
| --- | --- | --- | --- | --- |
| **Launch gate** | Payment certification: test partial and external refunds, test dispute notifications, and have reconciliation **or a documented, tested manual control with a named owner and a daily review** | `docs/LAUNCH_CHECKLIST.md` (lines 17 and 101) makes this mandatory before real payments. Unresolved material discrepancies block launch. The first Dashboard refund (order #9) is part of it | Small to medium for the manual control | **Not optional.** Automation of dispute handling (alerts, evidence, reporting) is "Later" |
| **Now** | Message when an order is accepted and ready (text or email) | Most visible gap for a diner; listed as not built in the launch checklist | Medium | Needs an email or SMS provider, consent wording and an opt-out. Decide email first, text later |
| **Now** | Test that Apple Pay and Google Pay appear at checkout | Fast checkout is a main reason people order direct. Card is the only payment type enabled (`lib/payments/stripe.ts`); whether wallets show has **not been tested**. They may need a domain registration on the Stripe account | Small | Check in the Stripe sandbox and on a real phone before launch |
| **Now** | "Order direct" kit: link, QR cards, steps for Google Business Profile, receipt insert | Cheap and moves repeat customers off marketplaces | Small | Needs the production address first ([DOMAINS.md](DOMAINS.md)). Check marketplace terms before putting inserts in delivery bags |
| **Next** | Self-serve owner onboarding | Founder time per restaurant is the real limit on how many can be taken | Large | Includes entering the Stripe connection without database access. Needs a decision on how a restaurant is vetted |
| **Next** | Printed kitchen tickets | Many kitchens expect paper; Toast competes on it | Medium | Needs a real printer test at the restaurant |
| **Later** | Automated dispute and chargeback handling (alerts, evidence, reports), beyond the launch manual control | Reduces daily manual work | Medium | Only the manual control above is required for launch |
| **Later** | Email or SMS marketing and loyalty | Owner.com and ChowNow sell it | Large | Not before there are customers to market to |
| **Later** | Search-friendly restaurant page and listings on Google, Apple Maps, Yelp | Discovery is where marketplaces win | Medium to large | Start with the Google Business Profile steps in the kit |
| **Later** | Station routing on the kitchen screen | Toast's depth; needs bigger kitchens | Medium | Not for a small cafe |
| **Skip** | Integrations with other restaurant systems | We are the POS. Integrating with Toast or Square makes us a feature of a competitor | | Say "all-in-one". Accept that restaurants tied to another POS are not customers yet |
| **Skip** | A marketplace or consumer app | Not our model; see [PRODUCT_VISION.md](PRODUCT_VISION.md) | | Restaurant brand first |

## 5. The name

The founder intends to keep the Siamsil name and call the restaurant product **SiamsilEat**. `main` currently says **Siamsil Restaurant** (`lib/branding.ts`, PR #55), and [PRODUCT_NAMES.md](PRODUCT_NAMES.md) describes it. Nothing has been renamed.

Before adopting it: a trademark and domain check; say the name aloud next to "Uber Eats" and "Stripe"; ask a few restaurant owners; and decide whether "Eat" suggests a consumer app, since diners see the restaurant's brand, not ours. If it is adopted, the change is in `lib/branding.ts` and the docs, and should not happen during the pilot.

## 6. To verify before using any of this in sales

| Item | Link and date read | Confirmed, wrong or unknown |
| --- | --- | --- |
| Square Online price, fees, restaurant features | | |
| Toast online ordering and POS price, hardware, contract term | | |
| Owner.com price and fee model, contract term | | |
| ChowNow contract term, cancellation, free trial | | |
| Marketplace commission tiers for Uber Eats and DoorDash | | |
| Zogam's actual DoorDash and Uber Eats statements for three months | | |
| Three restaurant owners asked what annoys them about their current system | | |

## 7. Decisions for the founder

- The restaurant product name: Siamsil Restaurant (on `main`) or SiamsilEat.
- Whether "Now" items one and two (ready messages, wallet payments) must exist before the first live order.
- How much time to give to self-serve onboarding before the second restaurant.
- Pricing. Nothing here changes it.
