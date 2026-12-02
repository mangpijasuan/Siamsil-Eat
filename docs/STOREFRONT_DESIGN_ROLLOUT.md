# Storefront design implementation: review required

This branch combines the draft Signature and compatibility work with an initial selection of ten presentations. The nine additional treatments are preliminary CSS variations, not finished or visually validated designs. They share the production storefront and checkout. No restaurant is changed until an owner saves a selection.

Do not deploy or enable this branch as-is. Earlier versions reject unrecognized template names and can discard restaurant branding during reads or edits. A separate reader-only compatibility release accepting all ten values must be deployed to every instance first, with tested mixed-version behavior and rollback. Review how old clients preserve the selected field. Test owner authorization and restaurant isolation.

Before activation, run PostgreSQL and browser suites, test checkout and accessibility, and review every design at phone, tablet and desktop sizes, with and without photos, in light and dark mode. Test the rollback procedure. The outstanding Stripe missed-webhook recovery is an independent live-payment blocker.
