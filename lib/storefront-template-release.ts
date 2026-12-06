/** Keep the existing customer presentation until this deployment is approved for template publishing. */
export function storefrontPublishingEnabled() {
  return process.env.STOREFRONT_TEMPLATES_ENABLED === "true";
}
