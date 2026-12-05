import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "../lib/db";
import { updateBranding } from "../lib/settings";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";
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
    expect(STOREFRONT_TEMPLATES).toEqual(["signature", "cafe", "express", "prestige", "heritage", "essential", "harvest", "urban", "hearth", "grand"]);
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

describe("an owner's branding save", () => {
  let f: Fixture;
  beforeAll(async () => { f = await createFixture("brand-template"); });
  afterAll(() => deleteFixture(f));

  it("keeps a design name from a newer release, and drops anything that is not a plain name", async () => {
    const save = async (template: unknown) => {
      await asOwner((c) => c.query("update restaurants set branding = $2 where id = $1", [f.restaurantId, JSON.stringify({ ...branding, template })]));
      const returned = await withTenant(f.restaurantId, (db) => updateBranding(db, f.restaurantId, edit));
      const { rows } = await asOwner((c) => c.query("select branding from restaurants where id = $1", [f.restaurantId]));
      return { returned, stored: rows[0].branding };
    };
    // Not shown or returned by this release, but still stored after the owner's save.
    const future = await save("minimal");
    expect(future.returned).not.toHaveProperty("template");
    expect(future.stored).toEqual({ ...branding, template: "minimal", tagline: "Updated" });
    for (const junk of [7, { name: "cafe" }, "Not a name", "x".repeat(41), ""]) {
      expect((await save(junk)).stored).not.toHaveProperty("template");
    }
  });

  it("does not overwrite a design choice saved while it was running", async () => {
    await asOwner((c) => c.query("update restaurants set branding = $2 where id = $1", [f.restaurantId, JSON.stringify(branding)]));
    // A newer release saving a design holds the row; the owner's save starts meanwhile and must wait for it.
    await asOwner(async (c) => {
      await c.query("begin");
      await c.query("select 1 from restaurants where id = $1 for update", [f.restaurantId]);
      const save = withTenant(f.restaurantId, (db) => updateBranding(db, f.restaurantId, edit));
      await new Promise((resolve) => setTimeout(resolve, 200));
      await c.query("update restaurants set branding = $2 where id = $1", [f.restaurantId, JSON.stringify({ ...branding, template: "cafe" })]);
      await c.query("commit");
      await save;
    });
    const { rows } = await asOwner((c) => c.query("select branding from restaurants where id = $1", [f.restaurantId]));
    expect(rows[0].branding).toEqual({ ...branding, template: "cafe", tagline: "Updated" });
  });
});
