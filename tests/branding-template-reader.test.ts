import { describe, expect, it } from "vitest";
import { applyBrandingEdit, hasBranding, parseBranding, STOREFRONT_TEMPLATES } from "../lib/restaurant-branding";

// This release reads and keeps a restaurant's storefront design choice without showing or offering any design, so a
// later release that offers the designs can be rolled back to it without losing the choice or the branding.

const branding = {
  colors: { light: { brand: "#17623b" } },
  logo: { src: "/brands/zogam-cafe-badge.png", alt: "Cafe", width: 100, height: 100 },
  tagline: "Welcome",
  featured: ["Noodles"],
  search: true,
};
const edit = { color: "#17623b", colorDark: null, tagline: "Updated", featured: ["Noodles"], search: true };

describe("a restaurant's storefront design choice", () => {
  it("is read with all of its branding, for each of the ten designs", () => {
    expect(STOREFRONT_TEMPLATES).toHaveLength(10);
    for (const template of STOREFRONT_TEMPLATES) {
      expect(parseBranding({ ...branding, template })).toEqual({ ...branding, template });
    }
  });

  it("is kept when the owner saves their branding, for each of the ten designs", () => {
    for (const template of STOREFRONT_TEMPLATES) {
      expect(applyBrandingEdit(parseBranding({ ...branding, template }), edit)).toEqual({ ...branding, template, tagline: "Updated" });
    }
  });

  it("is dropped on its own when this release does not know it, keeping the rest of the branding", () => {
    for (const template of ["minimal", "", 7, null, { name: "cafe" }]) {
      const read = parseBranding({ ...branding, template });
      expect(read).toEqual(branding);
      expect(read).not.toHaveProperty("template");
    }
  });

  it("is never added to a restaurant that has none", () => {
    expect(parseBranding(branding)).not.toHaveProperty("template");
    expect(applyBrandingEdit(branding, edit)).not.toHaveProperty("template");
  });

  it("does not loosen the rest: other unknown fields and invalid branding still mean no custom branding", () => {
    expect(parseBranding({ ...branding, template: "cafe", surprise: true })).toEqual({});
    expect(parseBranding({ ...branding, template: "cafe", colors: { light: { brand: "red" } } })).toEqual({});
  });

  it("does not by itself count as custom branding", () => {
    expect(hasBranding(parseBranding({ template: "signature" }))).toBe(false);
  });
});
