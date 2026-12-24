# Recovering a payment whose authorization webhook never arrived

## The problem

A card order waits in `pending_payment` until the payment provider tells us the card was authorized (the `payment_intent.amount_capturable_updated` webhook). Only then does the order reach the kitchen and the Orders list.

If that webhook is lost, the money is held on the guest's card but nothing on our side knows. This happened with **order #26** in the Stripe sandbox: the staging Connect webhook was disabled, the card was authorized for $13.14, and the order never appeared in the kitchen or in Orders. The existing expiry worker only looks at orders already **awaiting acceptance**, so it never saw the order, and nothing would have released the hold. (A hold that is never captured is released by the card network after about a week. The guest's card is blocked until then.)

## What the worker does now

Every minute the worker (`POST /api/internal/expire-orders`) also asks the provider about orders that are still waiting for their authorization, and acts on the answer.

| The provider says | Order younger than 10 minutes | Order older than 10 minutes |
| --- | --- | --- |
| Card **held**, amount matches | Sent to the kitchen with a fresh acceptance window (five minutes, or until 15 minutes after opening if the restaurant is closed) | **Hold released**; order becomes Cancelled |
| Card held, amount **differs** from the order | Left alone, alert sent | Left alone, alert sent |
| **Captured** somewhere else | Order and payment brought in line (accepted, captured) | Same |
| **Canceled** somewhere else | Order cancelled, promo code use returned | Same |
| Not paid yet, or still processing | Left alone, asked again later | Left alone, asked again later |
| Provider cannot be reached | Nothing changes, alert sent, asked again after a minute | Same |

| Setting | Value | Where |
| --- | --- | --- |
| Grace before the first question (the normal webhook usually arrives in seconds) | 2 minutes | `pending_payments_due` (migration 0024) |
| A late authorization is still sent to the kitchen up to | 10 minutes after the order was placed | `REVIVE_WINDOW_MS` in `lib/orders.ts` |
| Asked again no sooner than | 1 minute | `pending_payments_due` |
| Orders older than this are no longer asked about | 24 hours | `pending_payments_due` |

The order and payment state changes go through the same function the real webhook uses (`applyPaymentEvent`), so there is one place that decides what an authorization, a capture or a cancellation means. The recovery event has a fixed id per payment and state, so repeating recovery can never apply it twice.

## What the guest, the kitchen and the owner see

- **Recovered:** the kitchen sees the order as a normal new order with a five-minute countdown. The guest's page moves from "Confirming your payment" to "Sent to the kitchen".
- **Released:** the guest's page says "Order cancelled", and the card hold is gone. The order appears in the owner's Orders list as Cancelled, with the guest's name and total, so the owner can see it happened.
- **Alerts:** each outcome has its own alert, so one does not hide another (alerts are throttled to one per key every 15 minutes): `payment-recovery-sent`, `payment-recovery-released`, `payment-recovery-mismatch` and `payment-recovery-failed`. Every outcome is also written to the log. Several of these in a row mean the webhook endpoint is broken and should be looked at.
- **The worker's response** now includes `payments: { recovered, released, reconciled }`.

## Races

| Situation | Result | Test |
| --- | --- | --- |
| The real webhook arrives while recovery is asking the provider | The webhook wins. Recovery re-checks under the order lock, finds the order already with the kitchen, and leaves the hold alone | "leaves the hold with the kitchen when the real webhook lands while the provider is being asked" |
| The real webhook arrives while a release is in progress | The release has claimed the order's payment step (the provider is called with no lock held), so the webhook is answered 503 and Stripe retries it; the retry finds a cancelled order and a released hold and does nothing | "makes a webhook that lands in the middle of a release wait…" |
| The webhook arrives after a release | Refused ("ignored"); the order stays cancelled | "stays cancelled if the authorization webhook arrives after the hold was released" |
| The webhook arrives after recovery | Answered, changes nothing, deadline unchanged | "is recovered once however often the sweep runs…" |
| Two sweeps at once | At most one recovery | "is recovered once when two sweeps run at the same moment" |
| The provider refuses to release | The order stays as it is, alert sent, retried after a minute | "keeps the order and tries the release again…" |
| The kitchen accepts a recovered order | A normal capture | "reaches the kitchen when the hold is found shortly after the order…" |

## What it does not do

- It does not touch a payment the guest has not finished. Those are released after 30 minutes by the abandoned-checkout sweep (`releaseAbandonedCheckouts`, migration 0019), which never cancels a held card. An order another request is already updating with the provider is skipped and looked at again on a later run.
- It stops asking after 24 hours. A hold that old is left to expire at the card network.
- It does not recover a missed *failed* payment event, a missed *capture* confirmation after acceptance, or a missed refund event. Refunds already have their own reconciliation.
- It does not tell the guest by email or text. That needs the order notifications that are not built yet.

## Releasing this change

1. **Run migration 0024 before the new code takes traffic** (`npm run db:migrate`, as in [DEPLOYMENT.md](DEPLOYMENT.md)). The new code reads a column and a function that the migration creates. Deploying the code first would make every worker run fail, the same mistake that broke the Orders page when 0018 was missing.
2. Deploy. Check `/api/health` is ok and the worker is running.
3. Test mode only until the founder approves otherwise.

## Testing it in the Stripe sandbox (test keys only)

This reproduces order #26 and proves the fix. Use the staging site, the demo connected account and card `4242 4242 4242 4242`.

**A. A late authorization reaches the kitchen**
1. In Stripe (test mode), **disable** the staging Connect webhook endpoint.
2. Place a card order. Note the order number and the payment id. In Stripe the payment shows *Uncaptured*.
3. In the app the order does **not** appear in the kitchen or in Orders. The guest's page says "Confirming your payment".
4. Wait about 3 minutes (2 minutes of grace plus the worker's next minute). Check the kitchen. The order should appear with a five-minute countdown, and the guest's page should say "Sent to the kitchen".
5. Accept it. In Stripe the payment becomes *Succeeded*.
6. **Re-enable** the webhook. Resend the original authorization event from Stripe's event list. The app answers 200 and nothing changes.

**B. A stale hold is released**
1. Disable the webhook again. Place a card order. Do not accept anything.
2. **Stop the order worker** (or pause its scheduler) and wait about 12 minutes, so the order is older than 10 minutes before anything looks at it. `/api/health` will show the worker as failing after five minutes. That is expected here.
3. Start the worker again. Within a minute: Stripe shows the payment as *Canceled*, the guest's page says "Order cancelled", the order shows as Cancelled in Orders, and it never appeared in the kitchen.
4. Re-enable the webhook and resend the authorization event. The response says `ignored`, and the order stays cancelled.

Record what you saw, with payment ids, in [LAUNCH_EVIDENCE.md](LAUNCH_EVIDENCE.md).

## Decisions for the founder

- **The 10-minute window.** Longer sends older orders to a kitchen that may have forgotten them; shorter releases the hold of a guest who is still waiting. Ten minutes is a starting point.
- **Telling the guest** when a hold is released (needs email or text).
- **Whether a released hold should show in Orders** as Cancelled. It does today, which is useful for the owner but can look odd.
