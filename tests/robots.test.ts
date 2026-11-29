import { afterEach, describe, expect, it } from "vitest";
import { GET } from "../app/robots.txt/route";

const original = process.env.ROBOTS_NOINDEX;
afterEach(() => {
  if (original === undefined) delete process.env.ROBOTS_NOINDEX;
  else process.env.ROBOTS_NOINDEX = original;
});

describe("robots.txt", () => {
  it("tells crawlers to stay away when the environment is marked as not for search engines", async () => {
    process.env.ROBOTS_NOINDEX = "true";
    const response = GET();
    expect(await response.text()).toBe("User-agent: *\nDisallow: /\n");
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
  });

  it("allows crawling by default, which is what production needs", async () => {
    delete process.env.ROBOTS_NOINDEX;
    const response = GET();
    expect(await response.text()).toBe("User-agent: *\nAllow: /\n");
    expect(response.headers.get("Cache-Control")).toBe("no-store, max-age=0");
  });

  it("is not switched on by a value other than 'true'", async () => {
    for (const value of ["false", "1", "yes", ""]) {
      process.env.ROBOTS_NOINDEX = value;
      expect(await GET().text(), value).toBe("User-agent: *\nAllow: /\n");
    }
  });
});
