# Launch evidence: Zogam Cafe pickup ordering

What was actually seen, by whom, on which commit. A box in [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md) is ticked only when its result is written here. Items that need the real server, real devices, real accounts or the founder's decision are **not** ticked and are listed at the end.

## Run 1: Claude Code, 2026-11-27

- **Release commit checked:** `main` at `24ffaf5` (clean clone, `npm ci`, no local changes).
- **Environment:** a production-mode build (`next build`, then `next start`, `NODE_ENV=production`) on a scratch PostgreSQL 16.15 database, with `PAYMENTS_PROVIDER=stripe` and **dummy Stripe values** (no Stripe account was contacted; nothing was charged and no live key was used).
- **Not the real server.** These results show the code behaves correctly in production mode. They say nothing about staging or the hosting.

### Build and tests (clean checkout)

| Check | Result |
| --- | --- |
| `npm run typecheck` | passed |
| `npm test` on PostgreSQL 16.15 | 286 tests passed |
| `npm run build` | passed |
| `tests/tenant-isolation.test.ts` | passed, on PostgreSQL 16.15 (also re-run on its own on 2026-11-27 with `tests/auth-and-menu.test.ts` and `tests/health.test.ts`: 37 passed) |

### Health, in production mode

| Scenario | Seen |
| --- | --- |
| No `TRUSTED_CLIENT_IP_HEADER` | `/api/health` 503, `trustedProxy: failing`; `/api/live` 200; `/api/ready` 200. The app refuses to claim healthy when throttling could be bypassed. |
| `TRUSTED_CLIENT_IP_HEADER=x-forwarded-for` and `ROBOTS_NOINDEX=true`, worker running | `/api/health` 200, all checks `ok`. `/robots.txt` was `Disallow: /`. |
| Worker stopped on purpose | Last heartbeat 21:00:49 UTC. `/api/health` stayed 200 until 21:05:47 and was first 503 (`orderWorker: failing`) at 21:06:02, about five minutes after the last heartbeat. |
| Database unreachable | `/api/live` 200 (so the host does not restart-loop the app), `/api/ready` 503, `/api/health` 503 with `database: failing`. |

### Sign-in

- Five sign-in requests for one address and one client address returned 200; the sixth and seventh returned 429 "Too many attempts" (production-mode server, 2026-11-27).
- A sign-in link works once only: `tests/auth-and-menu.test.ts` "makes a link usable once only" passed.
- **Not tested:** that a real email arrives (needs Resend and the real domain).

### Backup and restore drill (development data)

`scripts/backup-restore-drill.sh`, documented in [BACKUP_RESTORE.md](BACKUP_RESTORE.md). Source: a scratch database holding the Zogam Cafe menu (72 items) and one test order. Result: dump, restore into a new empty database, and every table's row count, the 19 row-level-security tables and policies, the app role's 68 table privileges, 57 functions and 154 constraints all matched. The app role saw 0 orders with no tenant selected, in the source and in the copy. The app, started in production mode against the copy, served the known order from its link (HTTP 200, "Zogam Cafe").

**This is a drill on a development database.** It proves the procedure and the script. It does not prove the real server's scheduled backups exist or can be read back.

## Run 2: Stripe Dashboard refund of order #9 on staging, 2026-11-29 to 2026-11-30

Zogam Cafe order #9 ($15.99) in the Stripe **sandbox**, on staging (`steos-staging.siamsil.org`). Seen by the founder in Stripe and the staging app and shown to Claude as screenshots. Test mode only; no live keys were used. Times are CST.

### What was seen

| When | What | Source |
| --- | --- | --- |
| Nov 29, 9:24:10 PM | `refund.created`, source **Dashboard**, on the connected account. `refund.updated` followed at 9:24:11 PM. Both were delivered to `steos-staging-connect` and returned **200 OK**. The payment shows **Refunded** in Stripe | Stripe event deliveries |
| Nov 29, 9:24 PM | These deliveries came from code before PR #59. That code answered 200 and recorded nothing for a refund started in the Dashboard. This is the gap #59 fixes. (Expected from the code; not confirmed in the staging logs) | Code read |
| Nov 30, 12:55 AM | PR #59 merged | GitHub |
| Nov 30, 12:57:16 AM | `refund.created` resent manually. Delivery status **Delivered**, **200 OK**. The response body was **not recorded**, and the effect was not checked. The new code probably was not live yet: the staging Orders page was broken four minutes later (below), so the deploy and the database were out of step | Stripe event deliveries |
| Nov 30, ~1:01 AM | Staging **Orders** showed "Server error (ref ad4a89d9)" | Staging screenshot |
| Nov 30 | **Cause (likely):** the deploy had the code from PR #46 but not its migration `0018_guest_arrival.sql`, which adds `orders.arrived_at` and `arrived_note`. Claude reproduced the same failure on a scratch PostgreSQL 16 database: with 0018's columns removed, loading the orders list failed with `column orders.arrived_at does not exist`; with all migrations applied it worked. The staging log for ref `ad4a89d9` was **not checked** | Local reproduction |
| Dec 1 | Staging database logs showed `orders.arrived_at` missing. The founder backed up `siamsil`, checked the archive listing, then applied migration files 0016 and 0018 manually under `siamsil_owner` and recorded them in `_migrations`. Orders, Kitchen and Tables loaded afterward. This was not a restore drill or a run of the normal migration command. | Founder terminal output and report |

### Follow-up: staging sandbox, Dec 1, 2026

- The founder resent order #9's existing `refund.updated` event at 1:19:06 PM CST. Stripe showed HTTP 200 and the application returned `{"received":true,"result":"applied"}`. Orders showed #9 as Completed and Refunded.
- Reports showed two refunded orders totaling $29.89: order #9 ($15.99) and #10 ($13.90). A second resend at 3:55:18 PM CST returned HTTP 200 and `{"received":true,"result":"duplicate"}`; the report still showed two refunds totaling $29.89. This verifies this particular refund-event replay, not the delayed-webhook portion of scenario E.
- Test order #14 ($12.59, including $1.64 tip) appeared in Kitchen, was accepted and marked completed; Stripe showed authorized then captured and Succeeded, and Reports showed $12.59 for Dec 1. Its uncaptured state before acceptance and the application-fee comparison were not observed, so scenario A remains partial.
- The running image was identified by image tag `b7e508352fa7bc4e508c24a8395f9491e7f17f0c`; its relationship to a source commit has not been independently verified.

### Application fee

The first Events list for the platform account showed no `application_fee.refunded` near 9:24 PM. The only one was at 10:42 PM (USD 0.13), for another order. So the Dashboard refund of #9 **probably did not refund Siamsil's application fee**. This was **not confirmed** on the payment's own page. If it is true, Reports will show the restaurant's net a few cents too high for this order, because Reports assume the fee returns to the restaurant on a refund.

### Not yet recorded (not ticked)

- [x] Response body of a resend after the migration, showing `"result":"applied"`.
- [x] Orders shows #9 as **Completed** with a **Refunded** pill.
- [x] Reports include the $15.99 refund once: two refunds totaling $29.89.
- [x] A second resend returned `duplicate`; the refund count and total stayed the same.
- [ ] The application fee on the payment, and whether it was refunded.
- [ ] The staging commit that was running, and who checked.

The application-fee treatment and staging commit remain unconfirmed. Do not tick the "Cancel after accept" or external-refund items in [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md), and treat the payment-certification gate in section 6 as open.

### Lesson

Migrations must run before the new app takes traffic ([DEPLOYMENT.md](DEPLOYMENT.md), [DEPLOY_COOLIFY.md](DEPLOY_COOLIFY.md)). Here two merged changes (#46 with a migration, and #59) were deployed together and the migration step was missed. A release that adds a migration should say "run migrations first" in its pull request.

### Additional staging sandbox observations, Dec 1, 2026 (CST)

- **Expiry, order #15 ($13.14):** Founder left the order unanswered. Kitchen displayed card on hold and a countdown. The guest page showed the restaurant did not respond, no charge, and a released hold. Stripe showed authorization at 7:16 PM and cancellation at 7:21 PM, without capture. Screenshots and founder's guided test support scenario D; the exact deployed source commit and payment ID were not recorded.
- **Kitchen decline, order #20 ($13.14):** Founder declined the test order. Guest page said the restaurant could not take it and the hold was released. Stripe showed authorization without capture at 8:04 PM and cancellation at 8:05 PM, net $0.00. Founder confirmed the Stripe payment was #20. Exact source commit and payment ID were not recorded.
- **Cancel after acceptance, order #21 ($13.14):** Kitchen showed Paid online; founder canceled it. Stripe showed a $13.14 capture and full $13.14 refund; Orders showed Cancelled and Refunded, and guest page said refunded in full. Stripe displayed $0.68 processing fees. The application fee for #21 and whether it was refunded were not located after refreshing Collected fees; repeat-cancel behavior was not tested. Payment ID and exact source commit remain unrecorded.
- **Application fees:** Stripe showed order #10's $0.13 application fee fully refunded, and order #17 had a $0.04 application fee. Neither establishes order #21's fee.
- **Card decline and retry, order #22 ($13.14):** On Dec 1 the founder observed a card-declined message and confirmed changing to the successful test card on the same checkout. The guest page showed #22 sent to the kitchen; Kitchen showed one #22 paid after acceptance. Stripe's visible payment list showed one failed and one succeeded $13.14 entry, both described as order #22. The Stripe payment detail for `pi_3Ui3fc33OJaZAj4I1uXAYjeD` shows the failed card ending 0002, authorization, and one $13.14 capture on the same timeline. The founder's screenshot of the connected account's All Payments list showed 1–17 of 17 results with one succeeded entry for #22. The exact deployed source commit remains unrecorded.

## Stripe sandbox scenario tracker (docs/STRIPE_SANDBOX.md, A to I)

Status as of 2026-12-01 (nothing newer has been recorded; reconciled 2026-12-22). **0 of the nine scenarios A to I are confirmed: six are partial (A to F) and three are not run (G, H, I).** Scenario J (a missed authorization webhook, added with the recovery work in PR #70) is not run. Every partial has observed staging evidence above, but the deployed source commit and several payment IDs are unrecorded, so payment certification stays open. A scenario is confirmed only when what happened in Stripe and what the app showed agree and are recorded here with dates and payment ids. The "automated tests" column is our own logic tested with the built-in fake provider and simulated events. It shows the code handles the case, but **it is not evidence of Stripe's behavior** and never counts as a pass.

| | Scenario | Real Stripe evidence | Automated tests (fake provider) | Status |
| --- | --- | --- | --- | --- |
| A | Successful order, capture, platform fee | Order #14 ($12.59 with a $1.64 tip): in the Kitchen, accepted and completed; Stripe showed authorized, then captured and *Succeeded*; Reports showed $12.59 for Dec 1. Not observed: the *Uncaptured* state before acceptance, and the application fee in Stripe compared with the fee stored on the order. Order #9 ($15.99) also succeeded, then was refunded | `orders.test.ts`: saves server prices and a fee snapshot, authorizes, captures on accept; `fees.test.ts` | **Partial** |
| B | Declined card, then retry | Order #22: decline, same-checkout retry and one visible succeeded payment observed; payment ID and capture timeline recorded above; exact source commit unrecorded | `orders.test.ts`: a failed card marks the order failed; retryable failure; a retried request does not charge twice | **Partial** |
| C | Decline by the kitchen releases the hold | Order #20: customer message and Stripe cancellation without capture observed | `orders.test.ts`: declining releases the hold and never captures; `promo-lifecycle.test.ts`: code given back | **Partial** |
| D | Order expiry after five minutes (worker running) | Order #15: unanswered order timed out; guest message and Stripe cancellation without capture observed | `orders.test.ts`: releases unanswered orders, refuses a late accept, protects the expiry endpoint | **Partial** |
| E | Delayed or repeated webhook | Order #9 refund event replay returned `applied`, then `duplicate`; refund totals remained unchanged on the second resend. Delayed delivery remains untested. | `orders.test.ts`: ignores a repeated event, retries an early webhook; the Dashboard-refund test replays an event | **Partial** |
| F | Owner cancels after accept, full refund, fee refunded | Order #21: in-app cancellation, full Stripe refund and guest/staff status observed; application fee and repeat cancel unconfirmed | `orders.test.ts`: cancel refunds in full, reconciles a pending refund, worker reconciles | **Partial** |
| G | Failed refund shows "needs attention" and alerts | None | `orders.test.ts`: keeps the order if the refund fails | Not run |
| H | Promo code on a card order | None | `promo-lifecycle.test.ts` (given back on decline, failure and expiry; kept on accept) | Not run |
| I | Reports match Stripe (sales, refunds, fees) | None | `pricing-reports.test.ts`: gross captures and refunds, refund attributed to its own period | Not run |
| J | Missed authorization webhook (the card is held, the webhook never arrives) | None. Order #26 ($13.14) was the real case that led to the fix: authorized with the staging webhook disabled, it never reached the Kitchen or Orders, and the hold was canceled by hand in Stripe. The fix was merged in PR #70 (Dec 18); **it has not been run on staging** | `payment-recovery.test.ts`: 16 tests covering recovery, stale release, duplicates, late webhooks and races; see [PAYMENT_RECOVERY.md](PAYMENT_RECOVERY.md) | Not run |

### What would move each scenario to confirmed

| | Still missing |
| --- | --- |
| A | The *Uncaptured* state before acceptance; the application fee in Stripe compared with the fee stored on the order; payment ID and deployed commit |
| B | The deployed source commit (the payment ID is recorded) |
| C | Payment ID and deployed commit |
| D | Payment ID and deployed commit |
| E | A delayed delivery (disable the endpoint, order, re-enable, let Stripe retry). Scenario J covers part of this |
| F | The application fee on order #21 and whether it was refunded; repeating the cancel never creates a second refund; payment ID and deployed commit |
| G | Not run: a failed refund shows "needs attention" and alerts (see the note about causing one in [STRIPE_SANDBOX.md](STRIPE_SANDBOX.md)) |
| H | Not run: a card order with a promo code, and a declined order returning the code's use |
| I | Not run: `/reports` for a period compared with the Stripe Dashboard; sales and refunds must match exactly, card fees are an estimate |
| J | Not run: run migration 0019 first, deploy, then parts A and B of [PAYMENT_RECOVERY.md](PAYMENT_RECOVERY.md#testing-it-in-the-stripe-sandbox-test-keys-only) |

### Before recording anything new

- **Identify what staging is running.** The image recorded above (`b7e5083`, Dec 1) is an ancestor of the payment-recovery merge (PR #70, Dec 18) and of everything since, including the rename to Foody. Unless staging has been redeployed, none of that is running there. Record the tag or commit and who checked, each time.
- **Migrations before code.** A release that adds a migration (0019 for recovery) must run `npm run db:migrate` before the new code takes traffic. The Dec 1 incident was this step being missed.
- **Payment IDs.** Record the `pi_…` ID for each scenario's order.

Also still open outside A to J: dispute notifications and a reconciliation control (checklist section 6), a real backup restore, the real sign-in email check, and Zogam's confirmed prices, tax rate and hours. The payment-certification gate in [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md) section 6 stays open until all of A to J are confirmed and those are done.

## Not done, and who owns it

| Area | Still needed | Owner |
| --- | --- | --- |
| Stripe | Complete and document every scenario in [STRIPE_SANDBOX.md](STRIPE_SANDBOX.md) against the **test** connected account and staging webhook; partial sandbox evidence is recorded above. | Founder, with Claude |
| Staging | `/api/health` healthy on `steos-staging.siamsil.org`; `DATABASE_URL` and `DATABASE_OWNER_URL` use different roles; migrations ran in the deploy; worker supervised; `ROBOTS_NOINDEX` set. | Founder |
| Backups | Scheduled, off-server, retention written down; one real backup file restored using [BACKUP_RESTORE.md](BACKUP_RESTORE.md); restore time noted. | Founder, with Claude |
| Secrets | `ORDER_TOKEN_SECRET`, `CRON_SECRET` generated and stored; Resend key and domain verified; real sign-in email arrives in Gmail and one other provider. | Founder |
| Zogam content | Owner confirms every price and photo; four dishes have no printed price (Nasi Lemak, Pepper Steak, Red Snapper, Lemon Fish); hours, tax rate, pickup times, address and phone. | Founder, Zogam owner |
| Devices | Kitchen tablet and printer tested at the restaurant. | Founder |
| Live payments | Live Stripe keys, live Connect onboarding, legal entity. **Not started. Stays in sandbox until the founder approves.** | Founder |
