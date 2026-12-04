import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { restaurants } from "../db/schema";
import { SESSION_COOKIE, consumeLoginToken, requestLogin } from "../lib/auth";
import { pool, withTenant } from "../lib/db";
import { outbox } from "../lib/mailer";
import { declinePlanRequest, pendingPlanRequests, setPricingPlan } from "../lib/pricing-admin";
import { GET as getPricing, PUT as putPricing } from "../app/api/staff/pricing/route";
import { DELETE as withdraw, POST as requestPlan } from "../app/api/staff/pricing/request/route";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

// A restaurant's plan is the founder's decision. Owners ask; the founder applies it over the owner connection; the
// database refuses plan and fee changes from the app role and records every change.

let a: Fixture;
let b: Fixture;
let ownerToken: string;
let staffToken: string;

async function signIn(email: string) {
  outbox.length = 0;
  await requestLogin(email);
  return (await consumeLoginToken(new URL(outbox[0].url).searchParams.get("token")!))!.sessionToken;
}
const ctx = { params: Promise.resolve({}) };
const req = (method: string, token: string | null, body?: unknown) =>
  new Request("http://localhost/test", {
    method,
    headers: { "content-type": "application/json", ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const plan = async (f: Fixture) =>
  (await asOwner((c) => c.query("select pricing_plan, platform_fee_bps, fee_model from restaurants where id = $1", [f.restaurantId]))).rows[0];
const requests = async (f: Fixture) =>
  (await asOwner((c) => c.query("select id, plan, current_plan, status, requested_by, decided_by from pricing_plan_requests where restaurant_id = $1 order by created_at", [f.restaurantId]))).rows;
const changes = async (f: Fixture) =>
  (await asOwner((c) => c.query("select * from pricing_plan_changes where restaurant_id = $1 order by changed_at", [f.restaurantId]))).rows;

beforeAll(async () => {
  a = await createFixture("plan-a");
  b = await createFixture("plan-b");
  ownerToken = await signIn(a.ownerEmail);
  staffToken = await signIn(a.staffEmail);
});
beforeEach(async () => {
  await asOwner(async (c) => {
    await c.query("delete from pricing_plan_requests where restaurant_id = any($1)", [[a.restaurantId, b.restaurantId]]);
    await c.query("update restaurants set pricing_plan = 'model_b', platform_fee_bps = 600, fee_model = 'all_in' where id = any($1)", [[a.restaurantId, b.restaurantId]]);
    await c.query("delete from pricing_plan_changes where restaurant_id = any($1)", [[a.restaurantId, b.restaurantId]]);
  });
});
afterAll(async () => {
  await deleteFixture(a);
  await deleteFixture(b);
  await pool.end();
});

describe("an owner", () => {
  it("can no longer switch plans directly", async () => {
    const res = await putPricing(req("PUT", ownerToken, { plan: "model_a" }), ctx);
    expect(res.status).toBe(403);
    expect(await plan(a)).toMatchObject({ pricing_plan: "model_b", platform_fee_bps: 600 });
  });

  it("asks for a plan; nothing changes until it is approved", async () => {
    const res = await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.pendingRequest).toMatchObject({ plan: "model_a", currentPlan: "model_b" });
    expect(await plan(a)).toMatchObject({ pricing_plan: "model_b", platform_fee_bps: 600 });
    const [row] = await requests(a);
    expect(row).toMatchObject({ plan: "model_a", current_plan: "model_b", status: "pending" });
    expect(row.requested_by).toBeTruthy();

    const page = await (await getPricing(req("GET", ownerToken), ctx)).json();
    expect(page).toMatchObject({ current: "model_b", pendingRequest: { plan: "model_a" } });
    expect(await changes(a)).toEqual([]);
  });

  it("has one pending request at a time: a new one replaces it", async () => {
    expect((await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).status).toBe(201);
    expect((await requestPlan(req("POST", ownerToken, { plan: "founding" }), ctx)).status).toBe(201);
    expect((await requests(a)).map((r) => [r.plan, r.status])).toEqual([["model_a", "withdrawn"], ["founding", "pending"]]);
  });

  it("can withdraw a request", async () => {
    await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx);
    expect((await withdraw(req("DELETE", ownerToken), ctx)).status).toBe(200);
    expect((await requests(a))[0].status).toBe("withdrawn");
    expect((await withdraw(req("DELETE", ownerToken), ctx)).status).toBe(404);
  });

  it("cannot ask for an unknown plan, an unavailable plan or the current plan; staff cannot ask at all", async () => {
    expect((await requestPlan(req("POST", ownerToken, { plan: "nope" }), ctx)).status).toBe(400);
    expect((await requestPlan(req("POST", ownerToken, { plan: "growth" }), ctx)).status).toBe(409);
    expect((await requestPlan(req("POST", ownerToken, { plan: "model_b" }), ctx)).status).toBe(409);
    expect((await requestPlan(req("POST", staffToken, { plan: "model_a" }), ctx)).status).toBe(403);
    expect((await withdraw(req("DELETE", staffToken), ctx)).status).toBe(403);
    expect((await putPricing(req("PUT", staffToken, { plan: "model_a" }), ctx)).status).toBe(403);
    expect((await requestPlan(req("POST", null, { plan: "model_a" }), ctx)).status).toBe(401);
    expect(await requests(a)).toEqual([]);
  });
});

describe("the founder", () => {
  it("approves a request: the plan and fee change, the request is closed and the change is recorded", async () => {
    await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx);
    const [pending] = await asOwner((c) => pendingPlanRequests(c));
    expect(pending).toMatchObject({ from: "model_b", to: "model_a" });
    const requestId = (await requests(a))[0].id;
    expect(pending.id).toBe(requestId);

    await asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder", requestId, note: "pilot terms" }));
    expect(await plan(a)).toMatchObject({ pricing_plan: "model_a", platform_fee_bps: 300, fee_model: "platform_plus_processing" });
    expect((await requests(a))[0]).toMatchObject({ status: "approved", decided_by: "Founder" });
    expect(await changes(a)).toEqual([expect.objectContaining({
      from_plan: "model_b", to_plan: "model_a", from_fee_bps: 600, to_fee_bps: 300,
      from_fee_model: "all_in", to_fee_model: "platform_plus_processing",
      changed_by: "Founder", request_id: requestId, note: "pilot terms",
    })]);
    const page = await (await getPricing(req("GET", ownerToken), ctx)).json();
    expect(page).toMatchObject({ current: "model_a", pendingRequest: null, history: [{ from: "model_b", to: "model_a" }] });
  });

  it("cannot approve a request for a different plan, another restaurant's request, or one already closed", async () => {
    await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx);
    const requestId = (await requests(a))[0].id;
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "founding", by: "Founder", requestId }))).rejects.toThrow(/asked for model_a/);
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: b.restaurantId, plan: "model_a", by: "Founder", requestId }))).rejects.toThrow(/not for this restaurant/);
    await asOwner((c) => declinePlanRequest(c, requestId, "Founder"));
    expect((await requests(a))[0]).toMatchObject({ status: "declined", decided_by: "Founder" });
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder", requestId }))).rejects.toThrow(/already declined/);
    expect(await plan(a)).toMatchObject({ pricing_plan: "model_b" });
    expect(await plan(b)).toMatchObject({ pricing_plan: "model_b" });
  });

  it("must say who is making a change, and cannot use an unavailable plan", async () => {
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "  " }))).rejects.toThrow(/who/);
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "growth", by: "Founder" }))).rejects.toThrow(/not available/);
    expect(await changes(a)).toEqual([]);
  });
});

describe("the database", () => {
  it("refuses plan and fee changes from the app role, while other restaurant settings still save", async () => {
    for (const set of [{ pricingPlan: "model_a" }, { platformFeeBps: 100 }, { feeModel: "platform_plus_processing" }, { pricingPlanChangedAt: new Date() }]) {
      await expect(withTenant(a.restaurantId, (db) => db.update(restaurants).set(set).where(eq(restaurants.id, a.restaurantId))))
        .rejects.toMatchObject({ cause: expect.objectContaining({ code: "42501" }) });
    }
    await withTenant(a.restaurantId, (db) => db.update(restaurants).set({ taxRateBps: 825 }).where(eq(restaurants.id, a.restaurantId)));
    expect(await plan(a)).toMatchObject({ pricing_plan: "model_b", platform_fee_bps: 600 });
    expect(await changes(a)).toEqual([]);
  });

  it("does not let the app write or erase the change history", async () => {
    await asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder" }));
    const app = await pool.connect();
    try {
      await expect(app.query("insert into pricing_plan_changes (restaurant_id, from_plan, to_plan, from_fee_bps, to_fee_bps, from_fee_model, to_fee_model, changed_by) values ($1, 'a', 'b', 1, 2, 'x', 'y', 'me')", [a.restaurantId])).rejects.toMatchObject({ code: "42501" });
      await expect(app.query("delete from pricing_plan_changes")).rejects.toMatchObject({ code: "42501" });
      await expect(app.query("update pricing_plan_changes set changed_by = 'me'")).rejects.toMatchObject({ code: "42501" });
      await expect(app.query("delete from pricing_plan_requests")).rejects.toMatchObject({ code: "42501" });
    } finally {
      app.release();
    }
    expect(await changes(a)).toHaveLength(1);
  });

  it("records a change made directly over the owner connection, naming the database user", async () => {
    await asOwner((c) => c.query("update restaurants set platform_fee_bps = 550 where id = $1", [a.restaurantId]));
    expect(await changes(a)).toEqual([expect.objectContaining({ from_fee_bps: 600, to_fee_bps: 550, changed_by: "siamsil_owner", request_id: null })]);
  });

  it("lets an owner see only their own restaurant's requests and history", async () => {
    await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx);
    await asOwner((c) => setPricingPlan(c, { restaurant: b.restaurantId, plan: "founding", by: "Founder" }));
    const seen = await withTenant(a.restaurantId, async (db) => ({
      requests: (await db.execute("select restaurant_id from pricing_plan_requests")).rows,
      changes: (await db.execute("select restaurant_id from pricing_plan_changes")).rows,
    }));
    expect(seen.requests.every((r) => r.restaurant_id === a.restaurantId)).toBe(true);
    expect(seen.changes).toEqual([]);
  });
});
