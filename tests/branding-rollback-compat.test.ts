import { describe, expect, it } from "vitest";
import { applyBrandingEdit, parseBranding } from "../lib/restaurant-branding";

describe("Signature rollback-compatible branding reader", () => {
  const branding = {
    colors: { light: { brand: "#17623b" } },
    logo: { src: "/brands/zogam-cafe-badge.png", alt: "Cafe", width: 100, height: 100 },
    tagline: "Welcome", featured: ["Noodles"], search: true,
  };

  it("keeps known merchant branding when Signature was selected", () => {
    expect(parseBranding({ ...branding, template: "signature" })).toEqual(branding);
  });

  it("retains merchant branding but drops the template if an owner saves on the compatibility release", () => {
    const read = parseBranding({ ...branding, template: "signature" });
    const saved = applyBrandingEdit(read, { color: "#17623b", colorDark: null, tagline: "Updated", featured: ["Noodles"], search: true });
    expect(saved).toEqual({ ...branding, tagline: "Updated" });
    expect(saved).not.toHaveProperty("template");
  });

  it("still rejects unknown fields, invalid templates, and invalid branding", () => {
    expect(parseBranding({ ...branding, template: "other" })).toEqual({});
    expect(parseBranding({ ...branding, template: "signature", surprise: true })).toEqual({});
    expect(parseBranding({ ...branding, template: "signature", colors: { light: { brand: "red" } } })).toEqual({});
  });
});
