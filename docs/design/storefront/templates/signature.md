# ST-001 — Signature

**Status:** First version built and on `main`, switched off for guests (`STOREFRONT_TEMPLATES_ENABLED`); owners can preview it. It has not been checked against the acceptance criteria below, and no accessibility or payment certification is implied. See the [implementation status](../../../STOREFRONT_TEMPLATE.md#implementation-status). **Market:** General-purpose premium restaurants. **Personality:** Editorial.

## Visual direction

- Reference palette (merchant-overridable): forest green #173F35, dark green #0F2F27, cream #F7F3EA, paper #FFFDF8, paprika #C95A36 and gold #D6A73E. These are prototype values, subject to contrast verification. Derive accessible foreground, hover, focus and dark-mode tokens; raw color selection does not guarantee contrast.
- Typography: Fraunces serif display and DM Sans body, as shown in the prototype; spacious editorial rhythm. Use licensed, approved fonts and language-capable fallbacks.
- Header and navigation: Left-aligned merchant seal, name and location, with status and a prominent order button on the right. The prototype's preview picker and KDS link are demonstration controls, not public storefront requirements.
- Hero: Full-width food photograph with a dark gradient overlay and left-aligned editorial headline, descriptive text and pickup metadata; on mobile the text sits toward the bottom of the image. Supply a graceful text-only fallback when photography is absent.
- Menu: Searchable, photo-led editorial grid: three columns on desktop, two on tablet and one on mobile.
- Product cards: Rounded image cards with name, price, description and an add-to-order action; on mobile the image sits beside the content. Show current availability, price, modifier requirements and accessible add action using shared data.
- Categories: Scrollable horizontal category pills; the prototype does not establish sticky behavior.
- Footer: Dark, compact footer with merchant identity and pickup details; any platform attribution follows the merchant's approved branding settings.
- Interaction: buttons and focus rings match this identity while retaining shared keyboard, touch, disabled, loading and error behavior. Keep clear, visible action labels.

## Responsive and configuration

Mobile-first: adapt the overlaid hero and stack the menu into one readable flow, provide reachable cart and scrollable category navigation without page overflow. At tablet expand content where space allows; at desktop use this template's specified layout and keep the cart accessible. Avoid fixed image assumptions and test sparse, missing or portrait photos.

Merchants may override approved logo, colors, typography, hero content, supported menu layout, header and footer settings through the future studio. Controls are bounded by validated, versioned schemas; defaults and unsupported values fall back safely. Do not infer claims about ingredients, culture, packages or serving sizes from the template.

## Reference and production boundaries

The uploaded `Restaurant Ordering UI.zip` is a React/Vite visual prototype, inspected in `src/App.tsx` and `src/index.css`. Its two selector entries are example restaurant data sharing one layout, not two complete production templates. It includes a right-side cart drawer, mobile bottom cart and item customization dialog that can inform shared components. The prototype's fixed status, pickup estimates, example menus, calculated tax, mock card fields, simulated order completion and KDS behavior are demonstrations only; use real tenant and server-authoritative data and the existing Stripe integration. Never copy raw card inputs into production. The included food image and externally loaded fonts need rights and licensing review before reuse. The prototype's `Siamsil Eat` footer is not an approved product name.

The source was inspected; its rendered appearance, accessibility and usability were not independently tested. Adopt visual ideas only after accessibility, responsive and real-device validation.

## Acceptance criteria

- Distinct layout and visual hierarchy match this specification on phone, tablet and desktop, including empty, unavailable and image-free menu states.
- Target WCAG 2.2 AA: keyboard, focus, text alternatives, contrast and screen-reader behavior verified; no reliance on color alone. Brand overrides cannot bypass validation.
- Images are responsive, appropriately sized and lazy-loaded when suitable; measure agreed performance budgets on representative devices. Preserve metadata and indexable merchant content without indexing private previews.
- Visual snapshots and functional regression cover cart, modifiers, quote, checkout, payment, QR and order tracking using the common engine and tenant isolation. Completion requires recorded real test evidence.
- Preview, publish, switch, reset and rollback affect appearance only, preserve orders, finance and payment settings, and provide an accessible recovery path.

Shared requirements and release gates: [storefront specification](../../../STOREFRONT_TEMPLATE.md).
