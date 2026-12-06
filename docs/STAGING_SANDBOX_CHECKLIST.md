# Staging and Stripe sandbox run sheet

One pass, in order, from an empty Coolify staging site to a fully tested Stripe **test** account. Each line says what to do and what counts as a pass. The detailed steps live in the guides it links to; this page is the order to do them in and the boxes to tick.

**Test mode only.** Keys start with `sk_test_` and `pk_test_`. No live keys, no real cards, no real restaurant money. Going live is a separate founder decision ([LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md), sections 8 to 10).

Write every result (date, who, release commit, Stripe payment ids for anything odd) in [LAUNCH_EVIDENCE.md](LAUNCH_EVIDENCE.md), then tick the matching box in the launch checklist.

**Release commit under test:** `__________` · **Staging URL:** `__________` · **Date:** `__________` · **By:** `__________`

## 1. Staging site on Coolify

Guide: [DEPLOY_COOLIFY.md](DEPLOY_COOLIFY.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

- [ ] Staging has its **own** database, secrets, domain and Stripe test account; nothing is shared with production.
- [ ] PostgreSQL 16 with the two roles: the owner role for migrations, the restricted `siamsil_app` role for the app (it must not own the tables).
- [ ] `npm run db:migrate` ran with the owner connection **before** the app took traffic, and listed every migration up to the newest in `db/migrations`.
- [ ] Web app variables set on the web app resource: `DATABASE_URL`, `APP_DB_ROLE`, `APP_URL` (the HTTPS staging address), `ORDER_TOKEN_SECRET` and `CRON_SECRET` (each 32+ random characters, different from each other), `PAYMENTS_PROVIDER=stripe`, `ROBOTS_NOINDEX=true`, `TRUSTED_CLIENT_IP_HEADER` (only once the origin refuses direct traffic). `STOREFRONT_TEMPLATES_ENABLED` left **unset**. Redeployed after saving.
- [ ] HTTPS works and the site loads at the staging domain. `/robots.txt` says `Disallow: /`.
- [ ] Staging is behind a login or allow-list, or at least not linked from anywhere public.
- [ ] Order worker running (`npm run worker:orders` as its own resource, or a scheduled call to `POST /api/internal/expire-orders` every minute with `Authorization: Bearer $CRON_SECRET`).
- [ ] `GET /api/health` returns 200 with every check `ok` (database, worker heartbeat, client-IP setting). An uptime monitor points at it.

## 2. Alerts, email and backups

- [ ] `ALERT_WEBHOOK_URL` points at a channel someone reads. A deliberate test alert arrived.
- [ ] `RESEND_API_KEY` and `LOGIN_FROM_EMAIL` set; the sender domain is verified in Resend.
- [ ] The owner signed in through an emailed link on a phone and on a computer. The link arrived within a minute and was not in spam.
- [ ] Automatic database backups run at least daily and are stored away from the database server. Retention written down.
- [ ] **One restore done:** a backup restored into a separate empty database, the app started against it, a known order found. ([BACKUP_RESTORE.md](BACKUP_RESTORE.md)) Until this works there is no backup.

## 3. Connect Stripe test mode

Guide: [STRIPE_SANDBOX.md](STRIPE_SANDBOX.md), setup steps 1 to 6.

- [ ] Test connected account created for the **demo** restaurant (not Zogam's real details), onboarding complete, card payments active. `acct_` id noted.
- [ ] `restaurants.stripe_account_id` set for the demo restaurant on the **staging** database.
- [ ] `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` (test keys) set in Coolify; redeployed.
- [ ] Connect webhook added at `https://<staging>/api/webhooks/stripe` with all **ten** events: `payment_intent.amount_capturable_updated`, `payment_intent.succeeded`, `payment_intent.canceled`, `payment_intent.payment_failed`, `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`.
- [ ] Its signing secret is in `STRIPE_WEBHOOK_SECRET`; redeployed.
- [ ] Checkout shows Stripe's card form, not the fake test panel.

## 4. Payment scenarios

Each passes only when Siamsil and the Stripe Dashboard agree. Steps are in [STRIPE_SANDBOX.md](STRIPE_SANDBOX.md).

| | Scenario | Pass when |
| --- | --- | --- |
| [ ] | A. Successful order (`4242…`) | Uncaptured in Stripe until the kitchen accepts, then Succeeded; application fee matches the order |
| [ ] | B. Declined card, then retry (`…0002`, then `4242…`) | One order, one successful payment |
| [ ] | C. Kitchen declines | Hold released in Stripe; guest sees the order declined |
| [ ] | D. Nobody accepts for 5 minutes | Order expires, hold released |
| [ ] | E. Webhook resent from Stripe | Answered 200, nothing changes twice |
| [ ] | F. Owner cancels after accepting | Full refund in Stripe, including Siamsil's fee; order shows refunded |
| [ ] | G. Failed refund | App shows it needs attention and an alert arrives |
| [ ] | H. Promo code | Discount, tax and fee match the charge; a failed order gives the code's use back |
| [ ] | 3D Secure (`…3155`) | Order arrives once after the challenge |
| [ ] | Abandoned checkout | After 30 minutes unpaid, the payment is cancelled in Stripe and the order never shows to staff |
| [ ] | Full refund in the Stripe Dashboard | Order shows refunded in Siamsil |
| [ ] | Partial refund in the Stripe Dashboard | Order unchanged, alert says part was refunded, reports show the refund |
| [ ] | Dispute opened (`4000 0000 0000 0259`) | "Customer disputed a card payment" alert arrives |
| [ ] | Dispute lost and won | Closing alert for each; a lost dispute comes off "What you keep" in reports, a won one does not |
| [ ] | Missed authorization webhook (only once [#70](https://github.com/mangpijasuan/Siamsil-Restaurant/pull/70) is merged) | Steps A and B in [PAYMENT_RECOVERY.md](PAYMENT_RECOVERY.md) pass |
| [ ] | I. Reports match Stripe | Sales and refunds match exactly; card fees differ only by Stripe's actual fee versus Siamsil's estimate |

## 5. The rest of the app on staging

- [ ] Pricing: the owner requests a plan at `/pricing`, an alert arrives, and `npm run pricing:plan -- list` then `approve` (or `decline`) works from the founder's machine. The new plan applies only to new orders.
- [ ] QR dine-in, pay later: a table order reaches the kitchen and is marked paid at the till. No Stripe call.
- [ ] Till: a cash sale with a discount prints or shows a receipt.
- [ ] Kitchen screen, till and storefront checked on the restaurant's **actual** tablet and phone; the printer, if used.
- [ ] Staff (non-owner) cannot open owner-only screens or data.
- [ ] Storefront designs: with `STOREFRONT_TEMPLATES_ENABLED` unset, owners can preview designs but not publish them, and guests see the current storefront.

## 6. Before calling staging done

- [ ] Every alert that fired during the run was read and explained.
- [ ] `/api/health` still `ok` at the end.
- [ ] Every result, with payment ids, written in [LAUNCH_EVIDENCE.md](LAUNCH_EVIDENCE.md).
- [ ] Anything that failed has an issue or a pull request, and is listed as blocking or not blocking in the launch checklist.
