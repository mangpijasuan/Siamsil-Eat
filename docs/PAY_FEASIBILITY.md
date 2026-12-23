# Siamsil Pay: feasibility note

**Status: exploratory. Nothing is built and nothing is promised.** This page keeps the idea and the questions in one place so they do not have to be remembered, and so no one starts building a money product by accident. It is not legal or financial advice. The founder decides; anything touching live payments needs the founder's approval ([CLAUDE.md](../CLAUDE.md)).

## 1. Where we are today

- Foody takes card payments for a restaurant through **Stripe Connect direct charges** on that restaurant's own Stripe account. The card is authorized when the guest orders and captured when the kitchen accepts. Siamsil takes an application fee. **Siamsil never holds the guest's or the restaurant's money.**
- Payments are described as "payments powered by Stripe". **Siamsil Pay is a planned name only**, not a product ([PRODUCT_NAMES.md](PRODUCT_NAMES.md)). The address `pay.siamsil.org` is held back for the same reason ([DOMAINS.md](DOMAINS.md)).
- Payment code lives in `lib/payments/`, behind a provider interface (`lib/payments/provider.ts`). Stripe and a fake provider implement it. Recovery of lost webhooks is in [PAYMENT_RECOVERY.md](PAYMENT_RECOVERY.md).
- Real Stripe validation is not finished ([LAUNCH_EVIDENCE.md](LAUNCH_EVIDENCE.md)). That comes before anything here.

## 2. The idea

A wallet app like a mobile carrier's: an available balance, load money, send money to another person, a virtual gift card, request funds, scheduled and pending payments, linked accounts, and a personal QR code. The founder asked whether Siamsil Pay could be like that.

## 3. Three levels

| Level | What it is | What it needs | Fit with the plan |
| --- | --- | --- | --- |
| **1. What we do now** | Card payment to a restaurant's own Stripe account, plus our fee | Stripe Connect, already built | Keep exactly as it is |
| **2. Closed-loop balance for one restaurant** | Gift cards or store credit usable only at that restaurant | A ledger of balances, state gift-card rules, accounting for the liability, refund and fraud rules. Usually lighter than a general wallet, but not free of rules | Possible after launch, as part of loyalty. Needs an accountant and a lawyer first |
| **3. Open wallet with person-to-person transfers** | Holding balances and moving money between people, like the ad | In the US this usually means money-transmitter licensing (federal registration, and state licenses in most states), identity checks, anti-money-laundering controls, consumer protection duties, and normally a licensed bank partner. Stripe's rules and the partner's rules decide what is allowed | **Not in the 90-day plan.** A company-sized project, not a feature |

## 4. The ad's features, mapped

| Feature in the ad | What it really is | Status here |
| --- | --- | --- |
| Available balance, load money | Stored value | Not built; Level 2 or 3 |
| Send money to another wallet | Person-to-person transfer | Not built; Level 3 |
| Virtual gift card | A gift card (rules depend on where it can be used) | Not built; Level 2 or 3 |
| Pay a merchant | A merchant payment | **Built**, as Level 1 |
| My QR code | A scannable code | QR codes exist for table ordering |
| Request funds, pending, scheduled payments | Features on top of a wallet | Not built |
| Linked bank accounts | Connecting accounts to move money in and out | Not built |

## 5. Questions to answer before any build

Fill these in with dates and sources. Leave a question blank until it has a real answer.

### A fintech or payments lawyer

| Question | Answer | Source and date |
| --- | --- | --- |
| Does Level 2 (a closed-loop balance at one restaurant) need any license, registration or special disclosures in Oklahoma and in other states we may serve? | | |
| What gift-card rules apply (expiry, fees, disclosures, unclaimed-balance reporting)? | | |
| Does Level 3 require money-transmitter licenses, and in which states? Is a licensed partner enough? | | |
| Can Siamsil Technologies, as currently set up, offer any of this, or does it need a separate entity? | | |
| What can we say, and not say, in marketing ("wallet", "Pay", "balance")? | | |
| Anything about our existing application-fee model that we should check now? | | |

### Stripe

| Question | Answer | Source and date |
| --- | --- | --- |
| Does Stripe allow a Connect platform to offer stored balances or closed-loop credit? Under what program? | | |
| Which Stripe products (if any) support Level 2 or 3, and on what terms? | | |
| Is there anything in our current platform setup that Stripe wants changed? | | |

### A licensed banking or program partner (only if Level 3 is still wanted)

| Question | Answer | Source and date |
| --- | --- | --- |
| Who holds the funds and who carries the license? | | |
| What compliance duties stay with us (identity checks, monitoring, reporting)? | | |
| Costs: setup, per-transaction, minimums, and the people we would need | | |
| Time from signing to launch | | |

### An accountant

| Question | Answer | Source and date |
| --- | --- | --- |
| How is an unredeemed gift-card or store-credit balance treated (liability, revenue timing)? | | |
| How do refunds of credit-funded orders work in reports? | | |

## 6. If Level 2 is ever built

These are the design rules to carry in, not a plan.

- **A ledger, not a number you overwrite.** Append-only entries for issue, spend, refund and expiry, with one balance derived from them, written in the same database transaction as the order. This is the same idea as the immutable split-payment ledger in PR #42.
- **Tenant isolation as always:** restaurant id on every row, row-level security, composite foreign keys ([MULTI_TENANCY.md](MULTI_TENANCY.md)).
- **Single-statement spend guard,** such as `update … set balance = balance - x where balance >= x`, with an idempotency key, so a double tap cannot overspend.
- **Never raw card data,** and credit is separate from the Stripe payment: a partly credit-funded order has a credit entry and a card payment that must add up to the order total.
- **Reports and refunds** must say which part was card and which was credit.
- **Fraud and abuse limits** (purchase limits, rate limits) decided before launch.

## 7. Other payment processors

The provider interface means a second processor is another class in `lib/payments/`, but each one brings its own webhooks, refunds, disputes, reconciliation and tests, which is weeks of work per processor. Add one only when a paying restaurant needs it (for example, one already on another system), not in advance.

## 8. When to split the payment code into its own repository or package

Not now. Consider it only when **all** of these are true:

1. A second app really needs the same payment code (MCFinance is the candidate; its code has not been reviewed here and uses a different stack).
2. Restaurant payments have taken real transactions, including refunds, disputes and recovery, so the interface is proven.
3. There is a named maintainer and an agreed release process for both apps.

Then extract a **private package**, with its own repository only if it needs its own release cycle. Do not make it a service called over the network.

## 9. Gates before any Pay work

- The Stripe sandbox scenarios are confirmed and Zogam Cafe has taken a live order ([90_DAY_EXECUTION_PLAN.md](90_DAY_EXECUTION_PLAN.md)).
- The expansion gates in that plan are met: ten paying locations, three months of reliable operation, written support procedures, positive contribution margin, no unresolved critical payment or security issue.
- The answers in section 5 are in writing, with advice from a qualified lawyer.
- The founder approves, in writing, the specific level and scope.

## 10. Until then, do not

- Use "wallet", "balance", "send money" or "Siamsil Pay" in the product, on the website or in marketing.
- Create `pay.siamsil.org` or a repository named for the product.
- Hold funds anywhere except through Stripe's own flows.
- Change pricing, fees or live payment configuration without the founder's approval.

## 11. Decisions for the founder

- Whether Level 2 (restaurant gift cards or store credit) is worth exploring after launch.
- Whether Level 3 is a goal at all, given the licensing, partner and compliance load.
- Who to ask: a fintech lawyer, a Stripe contact, an accountant. When.
- Whether the name "Siamsil Pay" should be kept for a future product or reconsidered.
