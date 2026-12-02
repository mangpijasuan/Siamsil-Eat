import { describe, expect, it } from "vitest";
import { parseBranding, applyBrandingEdit, STOREFRONT_TEMPLATES, brandingEditSchema } from "../lib/restaurant-branding";

describe("Signature branding", () => {
  it("defaults safely and only accepts the known template", () => {
    expect(parseBranding({})).toEqual({});
    expect(parseBranding({ template: "signature", tagline: "Fresh" })).toEqual({ template: "signature", tagline: "Fresh" });
    expect(parseBranding({ template: "unknown" })).toEqual({});
  });
  it("preserves the selection across ordinary branding edits", () => {
    const edit = { color: null, colorDark: null, tagline: "Fresh", search: true, featured: [] };
    expect(applyBrandingEdit({ template: "signature" }, edit).template).toBe("signature");
    expect(applyBrandingEdit({}, edit).template).toBeUndefined();
  });
  it("saves and clears each supported design without losing the merchant's branding", () => {
    const edit = { color: null, colorDark: null, tagline: "Fresh", search: true, featured: [] };
    for (const template of STOREFRONT_TEMPLATES) {
      const saved = applyBrandingEdit({}, brandingEditSchema.parse({ ...edit, template }));
      expect(parseBranding(saved)).toEqual({ template, tagline: "Fresh", search: true });
      expect(applyBrandingEdit(saved, { ...edit, template: null })).toEqual({ tagline: "Fresh", search: true });
    }
    expect(brandingEditSchema.safeParse({ ...edit, template: "invalid" }).success).toBe(false);
  });
});
