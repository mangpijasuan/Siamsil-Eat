# Storefront template rollout

The owner can preview ten layouts using their restaurant’s actual menu. The previews are signed-in, read-only storefronts. They do not change the saved design or the guest’s cart. Selecting **Current layout** and saving clears the selected template when publishing is available.

The layouts use the same pricing, item choices, availability, cart and payment flow. They use merchant photos where available and fall back to text and the existing menu layout where appropriate. Templates use merchant colors when configured. Missing contact, menu or dietary data is never filled with sample claims.

## Release order

1. Deploy the template-compatible reader and editor to every serving instance. Verify that an owner edit preserves the restaurant’s brand and saved template. Use this release or a newer compatible release as the rollback target.
2. Deploy the layouts with `STOREFRONT_TEMPLATES_ENABLED` unset. This permits owner previews and serves the existing design to guests. Verify the public and owner screens, mixed-version reads and rollback in staging.
3. After the founder approves activation, set `STOREFRONT_TEMPLATES_ENABLED=true` on the serving instances. A template becomes public for a restaurant when its owner saves that template. Existing restaurants with no selection keep the current storefront.

If publishing needs to be paused, unset the flag on all serving instances. The app serves the current storefront and preserves the saved selection. Before returning to code older than the compatibility release, clear saved selections through a compatible release while publishing is enabled and verify the resulting records.

Before public activation, confirm the exact staging release, repeat the checkout smoke test with Stripe Sandbox, and check the selected layout with the restaurant’s actual photos, colors and device sizes. Keep publishing disabled until Zogam Cafe has taken its first live order, unless the founder approves an earlier activation. The automated browser suite uses the fake payment provider.
