# ST-005 — Heritage

**Status:** First version built and on `main`, switched off for guests (`STOREFRONT_TEMPLATES_ENABLED`); owners can preview it. It has not been checked against the acceptance criteria below, and no accessibility or payment certification is implied. See the [implementation status](../../../STOREFRONT_TEMPLATE.md#implementation-status). **Market:** Traditional and international cuisine. **Personality:** Cultural.

## Visual direction

- Default palette (provisional, merchant-overridable): indigo #263F59, parchment #F7F0DF, rust #9A4029. Derive accessible foreground, hover, focus and dark-mode tokens; raw color selection does not guarantee contrast.
- Typography: Literary serif with legible multilingual sans fallback. Use licensed, approved fonts and language-capable fallbacks.
- Header and navigation: Brand and language-aware navigation on separate rows.
- Hero: Story panel paired with authentic merchant imagery. Supply a graceful text-only fallback when photography is absent.
- Menu: Narrative sections and traditional dish descriptions.
- Product cards: Framed image and descriptive list cards. Show current availability, price, modifier requirements and accessible add action using shared data.
- Categories: Section index with clear text labels.
- Footer: Story, location and contact columns.
- Interaction: buttons and focus rings match this identity while retaining shared keyboard, touch, disabled, loading and error behavior. Keep clear, visible action labels.

## Responsive and configuration

Mobile-first: stack hero and menu into one readable flow, provide reachable cart and scrollable category navigation without page overflow. At tablet expand content where space allows; at desktop use this template's specified layout and keep the cart accessible. Avoid fixed image assumptions and test sparse, missing or portrait photos.

Merchants may override approved logo, colors, typography, hero content, supported menu layout, header and footer settings through the future studio. Controls are bounded by validated, versioned schemas; defaults and unsupported values fall back safely. Do not infer claims about ingredients, culture, packages or serving sizes from the template.

## Acceptance criteria

- Distinct layout and visual hierarchy match this specification on phone, tablet and desktop, including empty, unavailable and image-free menu states.
- Target WCAG 2.2 AA: keyboard, focus, text alternatives, contrast and screen-reader behavior verified; no reliance on color alone. Brand overrides cannot bypass validation.
- Images are responsive, appropriately sized and lazy-loaded when suitable; measure agreed performance budgets on representative devices. Preserve metadata and indexable merchant content without indexing private previews.
- Visual snapshots and functional regression cover cart, modifiers, quote, checkout, payment, QR and order tracking using the common engine and tenant isolation. Completion requires recorded real test evidence.
- Preview, publish, switch, reset and rollback affect appearance only, preserve orders, finance and payment settings, and provide an accessible recovery path.

Shared requirements and release gates: [storefront specification](../../../STOREFRONT_TEMPLATE.md).
