# Domains

Where Foody lives on the internet today, how to keep it movable, and what changes when Siamsil Technologies acquires `siamsil.com`. Domain choices, DNS and the hosting panel are the founder's. This page records what the code needs and what to check.

## Decisions

| Question | Decision | Status |
| --- | --- | --- |
| Run on `siamsil.org` now, and move to `siamsil.com` later? | Yes. Nothing about launch waits for `.com`. | Recommended, founder to confirm |
| Production address of Foody | One address, chosen **once, before any QR code is printed**, because a printed code carries its address for years. **First check whether `siamsil.com` can be bought at a reasonable price.** If it can, use it from day one for the commercial product and keep `.org` for staging and the mission site. If the product stays on `.org`, use a neutral name such as `app.siamsil.org`, not `eat.siamsil.org`: the product name is not settled. | **Founder to choose** |
| Staging address | `steos-staging.siamsil.org` (exists) | In use |
| Product subdomain per industry (`restaurant.siamsil.org`, `retail.siamsil.org` ...) | Not now. Siamsil is one multi-tenant platform with configurable modules, not an app per industry (see [PRODUCT_VISION.md](PRODUCT_VISION.md)). Use the product name for the product. | Recommended |
| Separate `id`, `api`, `console`, `docs`, `help`, `status` services | Not now. Sign-in and the API live inside this app. Add a subdomain when a separate system really exists. `status` and `docs` are the likely first. | Recommended |
| Keep both `siamsil.org` and `siamsil.com` long term | Yes. `.com` for the commercial brand, `.org` for literature, education and cultural preservation, and `.tech` for developer services and infrastructure **only when those exist**. Today `siamsil.org` opens on the company landing page and also serves Literature; the company page moves to `.com` later, with permanent redirects. | Founder's strategy |
| A restaurant's own domain (such as `order.zogamcafe.com`) | Not built. Customers of ChowNow and TapTapEat expect it. Treat as a later feature, see below. | Not built |

## Proposed address structure

The founder's proposal for the Siamsil ecosystem, with the status of each address. Keep every existing route and deployment as it is. An address is **reserved** on paper but not deployed until something real is behind it, because an empty "coming soon" site weakens trust and adds certificates, email setup and monitoring.

| Division | Proposed address | Status | Notes |
| --- | --- | --- | --- |
| Siamsil Technologies (corporate) | `siamsil.org` | **In use** (founder) | The landing page: who Siamsil is and its products. It is served by the `siamsil-literature` repository. Once `siamsil.com` exists the company page can move there; plan the redirects for that day |
| Foody (this app) | See "Production address" above | **Decision open** | Staging is `steos-staging.siamsil.org` |
| Siamsil Literature | `siamsil.org/literature` now, `literature.siamsil.org` later | **In use now; the move is decided** (founder), not scheduled | Only the home page is at `/literature`. The tools keep their addresses (`/zomidictionary`, `/bible`, `/library` and the rest). See "Moving Literature" below |
| Literature's API | `api.siamsil.org` | In use | Belongs to Literature, not to this app. Do not reuse the name for Foody |
| Church Hub | `siamsil.org/church-manager` | In use, preview with sample data | Records are kept in each visitor's browser, tied to this address |
| Siamsil Intelligence | `ai.siamsil.org` | Reserved, not deployed | |
| Siamsil Eat | `eat.siamsil.org` | **Not recommended yet** | "Siamsil Eat" is not an approved name (`lib/branding.ts` and [PRODUCT_NAMES.md](PRODUCT_NAMES.md) name the product Foody). A QR code printed with `eat.` carries that word for years |
| Siamsil Pay | `pay.siamsil.org` | **Hold back** | Payments are powered by Stripe and Siamsil does not hold money. A "pay" address suggests it does, and there is no product behind it |
| Siamsil Web Services | `cloud.siamsil.org` | Reserved, not deployed | |
| Siamsil ID | `id.siamsil.org` | Reserved, not deployed | Sign-in lives inside this app. See the cookie rule below before building a shared sign-in |
| Siamsil Developers | `developer.siamsil.org` | Reserved, not deployed | `siamsil.tech` is the likely long-term home |

## Rules that keep it movable

- **Session cookies stay host-only** (as `sr_session` is today). A cookie shared across `*.siamsil.org` can be read or overwritten by every sibling subdomain.
- **Never put restaurant or customer content on a subdomain of a domain whose cookies are shared.** Restaurant sites, if they are ever offered, go on a separate domain (for example `siamsil.site`), not `zogam.siamsil.org`.
- **One purpose per domain.** Do not host the commercial product on a domain whose long-term purpose is the mission site, unless you accept years of redirects.
- **Every address comes from configuration** (`APP_URL`), never from code. Table QR codes are the one exception: they take the address of the page that prints them, so print them only from the final address.
- **Create an address when something exists behind it,** and with its own certificate, email sender and monitoring.

## What depends on the domain today

The code has no hardcoded `siamsil.org` or `siamsil.com`. These are the places the address matters.

| What | Where it comes from | What a move changes |
| --- | --- | --- |
| Sign-in links in email, and the origin check on the sign-in confirmation | `APP_URL` (HTTPS required in production) | Change the variable. Links already emailed point at the old address, so keep the old address answering. |
| The order worker's call to the expiry route | `APP_URL` or `ORDER_WORKER_URL` | Change the variable and restart the worker. |
| Sender of sign-in email | `LOGIN_FROM_EMAIL` on a domain verified in Resend | Verify the new domain in Resend (SPF, DKIM, DMARC) before switching. Mail from an unverified domain goes to spam or is refused. |
| Stripe webhook endpoint (`/api/webhooks/stripe`) | Configured in the Stripe Dashboard, with its own signing secret | Add the new endpoint **alongside** the old one, update `STRIPE_WEBHOOK_SECRET`, then remove the old one after a day with no events. Stripe Connect settings that list a domain need updating too. |
| Staff sign-in session | Cookie `sr_session`, host-only (no `Domain` attribute) | A different host is a different cookie, so everyone signs in again once. This is expected. |
| Customers' order links | The link is `<address>/order/<token>`. Lookups use a stored hash, so the token stays valid on a new host. | Customers who hold an old link need the old address to keep redirecting to the new one. |
| Table QR codes | `app/tables/qr/page.tsx` builds each code from the **address of the page that prints it** (`window.location.origin`), not from a setting. | **Print QR codes only from the final production address.** A sheet printed from staging or a temporary address carries that address forever. |
| Storefront links a restaurant shares (`/r/<slug>`) | The address visitors used | Same as order links: keep old addresses redirecting. |
| Robots and indexing | `ROBOTS_NOINDEX=true` on staging only | Set it on every non-production hostname. Leave it unset in production. |
| Throttling by client address | `TRUSTED_CLIENT_IP_HEADER` | Unchanged, but re-check `/api/health` after any ingress change. |
| Certificates | Handled by the host (Coolify / Let's Encrypt) | Each new hostname needs its own certificate before traffic is moved. |

## Keep the address in configuration

- Read the public address only from `APP_URL` (and `ORDER_WORKER_URL` for the worker). Do not type a hostname into a screen, email, test or script.
- Platform name, tagline and footer stay in `lib/branding.ts`; domain names do not belong there or anywhere else in the code.
- If a second address is ever needed in code (for example a separate sign-in host), add one named variable in [DEPLOYMENT.md](DEPLOYMENT.md), do not derive it by string-editing `APP_URL`.
- Existing variable names stay as they are. Adding `BASE_DOMAIN`, `AUTH_URL` or `API_URL` is only worth doing when something reads them, and then it is a founder-approved change.

## Moving to siamsil.com

Do these in order. Moving takes weeks to settle, not a single deploy.

1. Acquire `siamsil.com`. Set up DNS and the certificate for the new hostname, pointing at the same app. Both addresses now answer.
2. In Resend, verify the new sending domain and send a test sign-in link. Do not change `LOGIN_FROM_EMAIL` until it arrives in Gmail and one other provider.
3. In Stripe, add the new webhook endpoint (test mode first, in staging) and confirm one successful event arrives. Then do the same in live mode **only with the founder's approval**.
4. Switch `APP_URL` (and the worker's setting) to the new address. Redeploy. Check `/api/ready`, `/api/health`, a sign-in, and one order from its link.
5. Turn the old address into a permanent redirect to the new one for the same path. Keep it for as long as any printed QR code or emailed link could still exist (treat it as years, not months).
6. Reprint QR codes from the new address when convenient. Old ones keep working through the redirect.
7. Remove the old Stripe webhook endpoint only after a full day with no events on it.
8. Update the written places that name the address: the launch checklist evidence, the Stripe sandbox guide's examples, and any restaurant's printed material.

Test the whole sequence on staging first, with a staging name on the new domain, before touching production.

## Moving Literature to literature.siamsil.org

Not scheduled. The work is in the `siamsil-literature` repository. Before moving:

1. **Decide what happens to data saved in browsers.** Workspace words, history and progress, and Church Hub records, are stored in the visitor's browser for `siamsil.org`. A new address cannot read them, and a redirect does not carry them over. Give people a way to export and import, or move the data, first.
2. Create the DNS record and certificate, and serve the site at the new address.
3. Redirect every Literature path on `siamsil.org` permanently to the same path on the new address, and `/literature` to its home page. Leave `/` as the company page.
4. Update the site address setting (`SIAMSIL_SITE_URL`), the sitemap and the search engine records. Add the new address to the API's allowed list (`SIAMSIL_CORS_ORIGINS`).
5. Expect installed apps to need reinstalling, because an installed app belongs to its address.

## Not covered here

- Restaurant-owned domains. Needs a design: a domain-to-restaurant lookup, a certificate per domain, and sign-in kept on the platform address. Raise it as a roadmap item (see [PRODUCT_ROADMAP.md](PRODUCT_ROADMAP.md)) before building.
- A shared sign-in across Siamsil products. Do not build it until there is a second product that needs it.
- Tenant (restaurant) sites on their own addresses. See the rules above.
- Choosing, buying or pointing DNS for any domain. Founder.
