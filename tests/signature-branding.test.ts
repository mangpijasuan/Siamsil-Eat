import { describe, expect, it } from "vitest";
import { parseBranding, applyBrandingEdit } from "../lib/restaurant-branding";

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
});
