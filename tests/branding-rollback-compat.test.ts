import { describe, expect, it } from "vitest";
import { applyBrandingEdit, parseBranding } from "../lib/restaurant-branding";

describe("Signature rollback-compatible branding reader", () => {
  const branding = {
    colors: { light: { brand: "#17623b" } },
    logo: { src: "/brands/zogam-cafe-badge.png", alt: "Cafe", width: 100, height: 100 },
    tagline: "Welcome", featured: ["Noodles"], search: true,
  };

  it("retains the Signature field and all merchant branding on read", () => {
    expect(parseBranding({ ...branding, template: "signature" })).toEqual({ ...branding, template: "signature" });
  });

  it("preserves the Signature selection and merchant branding on an owner edit", () => {
    const read = parseBranding({ ...branding, template: "signature" });
    const saved = applyBrandingEdit(read, { color: "#17623b", colorDark: null, tagline: "Updated", featured: ["Noodles"], search: true });
    expect(saved).toEqual({ ...branding, template: "signature", tagline: "Updated" });
  });

  it("does not enable Signature for existing restaurants", () => {
    expect(parseBranding(branding)).toEqual(branding);
    expect(applyBrandingEdit(branding, { color: "#17623b", colorDark: null, tagline: "Updated", featured: ["Noodles"], search: true })).not.toHaveProperty("template");
  });

  it("still rejects unknown fields, invalid templates, and invalid branding", () => {
    expect(parseBranding({ ...branding, template: "other" })).toEqual({});
    expect(parseBranding({ ...branding, template: "signature", surprise: true })).toEqual({});
    expect(parseBranding({ ...branding, template: "signature", colors: { light: { brand: "red" } } })).toEqual({});
  });
});
