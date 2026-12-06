import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { restaurants } from "../db/schema";
import { SESSION_COOKIE, consumeLoginToken, requestLogin } from "../lib/auth";
import { pool, withTenant } from "../lib/db";
import { deliverQueuedAlerts } from "../lib/alert-outbox";
import { log } from "../lib/log";
import { outbox } from "../lib/mailer";
import { declinePlanRequest, pendingPlanRequests, setPricingPlan } from "../lib/pricing-admin";
import { GET as getPricing, PUT as putPricing } from "../app/api/staff/pricing/route";
import { DELETE as withdraw, POST as requestPlan } from "../app/api/staff/pricing/request/route";
import { PLAN_REQUESTS_PER_DAY } from "../lib/pricing-requests";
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
/** Runs one statement as the app role, inside the restaurant's tenant, and rolls it back. */
async function asApp(f: Fixture, statement: string, params: unknown[] = []) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.restaurant_id', $1, true)", [f.restaurantId]);
    return await client.query(statement, params);
  } finally {
    await client.query("rollback");
    client.release();
  }
}
const changes = async (f: Fixture) =>
  (await asOwner((c) => c.query("select * from pricing_plan_changes where restaurant_id = $1 order by changed_at", [f.restaurantId]))).rows;

beforeAll(async () => {
  a = await createFixture("plan-a");
  b = await createFixture("plan-b");
  ownerToken = await signIn(a.ownerEmail);
  staffToken = await signIn(a.staffEmail);
});
const rateSubject = (f: Fixture) => crypto.createHash("sha256").update(`pricing-plan-request:${f.restaurantId}`).digest("hex");
beforeEach(async () => {
  await asOwner(async (c) => {
    await c.query("delete from request_rate_windows where subject = any($1)", [[rateSubject(a), rateSubject(b)]]);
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
  it("tells the founder about each request through the alert outbox, sent once it commits", async () => {
    const error = vi.spyOn(log, "error");
    try {
      const first = await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json();
      const second = await (await requestPlan(req("POST", ownerToken, { plan: "founding" }), ctx)).json();
      const keys = error.mock.calls.map(([event]) => event);
      // One alert per request, keyed by the request, so the second is not folded into the first by the throttle.
      expect(keys).toContain(`alert.pricing-plan-request:${first.pendingRequest.id}`);
      expect(keys).toContain(`alert.pricing-plan-request:${second.pendingRequest.id}`);
      // Sent, so nothing is left waiting in the outbox.
      const left = await asOwner((c) => c.query("select count(*)::int as n from alert_outbox where key like 'pricing-plan-request:%' and fields->>'restaurantId' = $1", [a.restaurantId]));
      expect(left.rows[0].n).toBe(0);
    } finally {
      error.mockRestore();
    }
  });

  it("keeps the founder's alert saved for the worker when the alert webhook is down", async () => {
    // Only an alert saved in the outbox survives a failed send: one sent directly would be lost here.
    vi.stubEnv("ALERT_WEBHOOK_URL", "https://alerts.example.test");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error("alert provider unavailable")));
    try {
      const { pendingRequest } = await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json();
      const saved = async () => (await asOwner((c) => c.query("select id, attempts from alert_outbox where key = $1", [`pricing-plan-request:${pendingRequest.id}`]))).rows;
      expect(await saved()).toEqual([expect.objectContaining({ attempts: 1 })]);

      // The webhook is back and the retry is due: the worker sends it and removes it.
      const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
      vi.stubGlobal("fetch", send);
      await asOwner((c) => c.query("update alert_outbox set next_attempt_at = now() where key = $1", [`pricing-plan-request:${pendingRequest.id}`]));
      await deliverQueuedAlerts();
      expect(send.mock.calls.some(([, init]) => String(init?.body).includes(pendingRequest.id))).toBe(true);
      expect(await saved()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("raises no alert for a request that is refused", async () => {
    const error = vi.spyOn(log, "error");
    try {
      expect((await requestPlan(req("POST", ownerToken, { plan: "model_b" }), ctx)).status).toBe(409);
      expect(error.mock.calls.some(([event]) => String(event).startsWith("alert.pricing-plan-request:"))).toBe(false);
      const left = await asOwner((c) => c.query("select count(*)::int as n from alert_outbox where fields->>'restaurantId' = $1", [a.restaurantId]));
      expect(left.rows[0].n).toBe(0);
    } finally {
      error.mockRestore();
    }
  });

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

  it("gets the waiting request back when it asks again for the same plan, with no new alert or use of the allowance", async () => {
    const error = vi.spyOn(log, "error");
    try {
      const first = await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json();
      const again = await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json();
      expect(again.pendingRequest).toEqual(first.pendingRequest);
      expect((await requests(a)).map((r) => [r.plan, r.status])).toEqual([["model_a", "pending"]]);
      expect(error.mock.calls.filter(([event]: unknown[]) => String(event).startsWith("alert.pricing-plan-request"))).toHaveLength(1);
      const used = await asOwner((c) => c.query("select coalesce(sum(hits), 0)::int as n from request_rate_windows where subject = $1", [rateSubject(a)]));
      expect(used.rows[0].n).toBe(1);
    } finally {
      error.mockRestore();
    }
  });

  it("can withdraw a request", async () => {
    const { pendingRequest } = await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json();
    expect((await withdraw(req("DELETE", ownerToken, { id: pendingRequest.id }), ctx)).status).toBe(200);
    expect((await requests(a))[0].status).toBe("withdrawn");
    expect((await withdraw(req("DELETE", ownerToken, { id: pendingRequest.id }), ctx)).status).toBe(404);
  });

  it("withdraws only the request on screen, never a newer one", async () => {
    const first = (await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json()).pendingRequest;
    await requestPlan(req("POST", ownerToken, { plan: "founding" }), ctx); // from another tab
    expect((await withdraw(req("DELETE", ownerToken, { id: first.id }), ctx)).status).toBe(404);
    expect((await requests(a)).map((r) => [r.plan, r.status])).toEqual([["model_a", "withdrawn"], ["founding", "pending"]]);
  });

  it("cannot withdraw a request the founder already decided", async () => {
    const { pendingRequest } = await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json();
    await asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder", requestId: pendingRequest.id }));
    expect((await withdraw(req("DELETE", ownerToken, { id: pendingRequest.id }), ctx)).status).toBe(404);
    expect((await requests(a))[0].status).toBe("approved");
  });

  it(`can ask ${PLAN_REQUESTS_PER_DAY} times a day`, async () => {
    const statuses: number[] = [];
    for (let i = 0; i <= PLAN_REQUESTS_PER_DAY; i++) {
      statuses.push((await requestPlan(req("POST", ownerToken, { plan: i % 2 ? "founding" : "model_a" }), ctx)).status);
    }
    expect(statuses.slice(0, PLAN_REQUESTS_PER_DAY)).toEqual(Array(PLAN_REQUESTS_PER_DAY).fill(201));
    expect(statuses[PLAN_REQUESTS_PER_DAY]).toBe(429);
    expect(await requests(a)).toHaveLength(PLAN_REQUESTS_PER_DAY);
  });

  it("cannot ask for an unknown plan, an unavailable plan or the current plan; staff cannot ask at all", async () => {
    expect((await requestPlan(req("POST", ownerToken, { plan: "nope" }), ctx)).status).toBe(400);
    expect((await requestPlan(req("POST", ownerToken, { plan: "toString" }), ctx)).status).toBe(400);
    expect((await requestPlan(req("POST", ownerToken, { plan: "growth" }), ctx)).status).toBe(409);
    expect((await requestPlan(req("POST", ownerToken, { plan: "model_b" }), ctx)).status).toBe(409);
    expect((await requestPlan(req("POST", staffToken, { plan: "model_a" }), ctx)).status).toBe(403);
    expect((await withdraw(req("DELETE", staffToken, { id: crypto.randomUUID() }), ctx)).status).toBe(403);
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

  it("closes a pending request when setting a plan directly, so it cannot be approved later", async () => {
    await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx);
    const requestId = (await requests(a))[0].id;
    await asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "founding", by: "Founder" }));
    expect((await requests(a))[0]).toMatchObject({ status: "declined", decided_by: "Founder (superseded by a direct plan change)" });
    expect(await asOwner((c) => pendingPlanRequests(c))).not.toContainEqual(expect.objectContaining({ id: requestId }));
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder", requestId }))).rejects.toThrow(/already declined/);
    expect(await plan(a)).toMatchObject({ pricing_plan: "founding" });
  });

  it("finds a restaurant by id as an id only, even when another restaurant's slug looks like that id", async () => {
    const slugB = (await asOwner((c) => c.query("select slug from restaurants where id = $1", [b.restaurantId]))).rows[0].slug;
    await asOwner((c) => c.query("update restaurants set slug = $2 where id = $1", [b.restaurantId, a.restaurantId]));
    try {
      await asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder" }));
      expect(await plan(a)).toMatchObject({ pricing_plan: "model_a" });
      expect(await plan(b)).toMatchObject({ pricing_plan: "model_b" });
      await asOwner((c) => setPricingPlan(c, { restaurant: slugB, plan: "founding", by: "Founder" })).catch(() => undefined);
    } finally {
      await asOwner((c) => c.query("update restaurants set slug = $2 where id = $1", [b.restaurantId, slugB]));
    }
    await asOwner((c) => setPricingPlan(c, { restaurant: slugB, plan: "founding", by: "Founder" }));
    expect(await plan(b)).toMatchObject({ pricing_plan: "founding" });
  });

  it("keeps the change time when setting the plan a restaurant already has", async () => {
    await asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder" }));
    const at = async () => (await asOwner((c) => c.query("select pricing_plan_changed_at::text as t from restaurants where id = $1", [a.restaurantId]))).rows[0].t;
    const before = await at();
    await asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "Founder" }));
    expect(await at()).toBe(before);
    expect(await changes(a)).toHaveLength(1);
  });

  it("must say who is making a change, and cannot use an unavailable plan", async () => {
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "model_a", by: "  " }))).rejects.toThrow(/who/);
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "growth", by: "Founder" }))).rejects.toThrow(/not available/);
    await expect(asOwner((c) => setPricingPlan(c, { restaurant: a.restaurantId, plan: "toString", by: "Founder" }))).rejects.toThrow(/Unknown plan/);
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

  it("lets the app only add a pending request and withdraw one: never approve, decline, reopen or edit", async () => {
    const { pendingRequest } = await (await requestPlan(req("POST", ownerToken, { plan: "model_a" }), ctx)).json();
    const attempts = [
      "update pricing_plan_requests set status = 'approved', decided_at = now(), decided_by = 'me' where id = $1",
      "update pricing_plan_requests set status = 'declined', decided_at = now(), decided_by = 'me' where id = $1",
      "update pricing_plan_requests set plan = 'founding' where id = $1",
      "update pricing_plan_requests set status = 'withdrawn', decided_at = now(), plan = 'founding' where id = $1",
      // Nor misstate who withdrew it, or when.
      "update pricing_plan_requests set status = 'withdrawn', decided_at = now(), decided_by = 'Founder' where id = $1",
      "update pricing_plan_requests set status = 'withdrawn', decided_at = now() - interval '1 day', decided_by = 'owner' where id = $1",
      "update pricing_plan_requests set status = 'withdrawn', decided_at = null, decided_by = 'owner' where id = $1",
    ];
    for (const statement of attempts) {
      await expect(asApp(a, statement, [pendingRequest.id])).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asApp(a,
      "insert into pricing_plan_requests (restaurant_id, plan, current_plan, status, decided_at, decided_by) values ($1, 'founding', 'model_b', 'approved', now(), 'me')",
      [a.restaurantId],
    )).rejects.toMatchObject({ code: "42501" });
    // A withdrawn request cannot be reopened.
    await withdraw(req("DELETE", ownerToken, { id: pendingRequest.id }), ctx);
    await expect(asApp(a,
      "update pricing_plan_requests set status = 'pending', decided_at = null, decided_by = null where id = $1", [pendingRequest.id],
    )).rejects.toMatchObject({ code: "42501" });
    expect((await requests(a)).map((r) => r.status)).toEqual(["withdrawn"]);
  });

  it("orders history by when each change happened, even within one transaction", async () => {
    await asOwner(async (c) => {
      await c.query("begin");
      await c.query("update restaurants set platform_fee_bps = 550 where id = $1", [a.restaurantId]);
      await c.query("update restaurants set platform_fee_bps = 500 where id = $1", [a.restaurantId]);
      await c.query("commit");
    });
    // Compared in the database, to the microsecond: a JavaScript date keeps only milliseconds.
    const { rows } = await asOwner((c) => c.query(
      "select to_fee_bps, changed_at > lag(changed_at) over (order by to_fee_bps desc) as later from pricing_plan_changes where restaurant_id = $1 order by to_fee_bps desc",
      [a.restaurantId],
    ));
    expect(rows.map((r) => [r.to_fee_bps, r.later])).toEqual([[550, null], [500, true]]);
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
