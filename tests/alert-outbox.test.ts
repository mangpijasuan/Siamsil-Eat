import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { deliverQueuedAlerts, MAX_ALERT_ATTEMPTS, queueAlert, queueAlertNow } from "../lib/alert-outbox";
import { pool, withTenant } from "../lib/db";
import { log } from "../lib/log";
import { asOwner, createFixture, deleteFixture, type Fixture } from "./helpers";

let a: Fixture;
beforeAll(async () => {
  a = await createFixture("outbox");
});
afterAll(() => deleteFixture(a));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const key = () => `test-outbox:${crypto.randomUUID()}`;
const row = async (id: string) =>
  (await asOwner((c) => c.query("select attempts, next_attempt_at > now() as later from alert_outbox where id = $1", [id]))).rows[0];
const webhook = (status: number | Error) => {
  vi.stubEnv("ALERT_WEBHOOK_URL", "https://alerts.example.test");
  const send = vi.fn<typeof fetch>();
  if (status instanceof Error) send.mockRejectedValue(status);
  else send.mockResolvedValue(new Response(null, { status }));
  vi.stubGlobal("fetch", send);
  return send;
};

describe("alerts saved with a change", () => {
  it("exist only if the transaction commits", async () => {
    const k = key();
    let id = "";
    await expect(withTenant(a.restaurantId, async (db) => {
      id = await queueAlert(db, k, "Rolled back");
      throw new Error("roll back");
    })).rejects.toThrow("roll back");
    expect(await row(id)).toBeUndefined();
  });

  it("are sent after commit and then removed", async () => {
    const send = webhook(200);
    const k = key();
    const id = await withTenant(a.restaurantId, (db) => queueAlert(db, k, "A dispute was opened", { disputeId: "dp_1" }));
    expect(await deliverQueuedAlerts([id])).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(String(send.mock.calls[0][1]?.body)).toContain("A dispute was opened");
    expect(await row(id)).toBeUndefined();
  });

  it("stay saved when the alert webhook fails, and the worker sends them later without the throttle", async () => {
    webhook(new Error("alert provider unavailable"));
    const k = key();
    const id = await withTenant(a.restaurantId, (db) => queueAlert(db, k, "A dispute was opened"));
    expect(await deliverQueuedAlerts([id])).toBe(0);
    expect(await row(id)).toEqual({ attempts: 1, later: true });

    // The webhook is back, and the alert's retry time has come: the worker's run sends it, although its key was
    // throttled by the first attempt.
    await asOwner((c) => c.query("update alert_outbox set next_attempt_at = now() where id = $1", [id]));
    const send = webhook(200);
    await deliverQueuedAlerts();
    expect(send.mock.calls.some(([, init]) => String(init?.body).includes("A dispute was opened"))).toBe(true);
    expect(await row(id)).toBeUndefined();
  });

  it("are dropped with an error log after the last attempt", async () => {
    webhook(500);
    const error = vi.spyOn(log, "error");
    const k = key();
    const id = await withTenant(a.restaurantId, (db) => queueAlert(db, k, "Never delivered"));
    // Its last attempt comes from the worker, which retries alerts already tried.
    await asOwner((c) => c.query("update alert_outbox set attempts = $2 - 1, next_attempt_at = now() where id = $1", [id, MAX_ALERT_ATTEMPTS]));
    expect(await deliverQueuedAlerts()).toBe(0);
    expect(await row(id)).toBeUndefined();
    expect(error).toHaveBeenCalledWith("alert.undeliverable", { key: k, attempts: MAX_ALERT_ATTEMPTS });
  });

  it("are sent at once, without the throttle, when they cannot be saved", async () => {
    const send = webhook(200);
    const k = key();
    vi.spyOn(pool, "query").mockRejectedValueOnce(new Error("database down") as never);
    expect(await queueAlertNow(k, "Saved nowhere")).toBeNull();
    vi.spyOn(pool, "query").mockRejectedValueOnce(new Error("database down") as never);
    expect(await queueAlertNow(k, "Saved nowhere again")).toBeNull();
    // Both were posted: the second was not dropped by the throttle the first one used.
    expect(send.mock.calls.map(([, init]) => String(init?.body))).toEqual([
      expect.stringContaining("Saved nowhere"), expect.stringContaining("Saved nowhere again"),
    ]);
  });

  it("fail the caller when they can be neither saved nor sent, so its sender retries", async () => {
    webhook(new Error("alert provider unavailable"));
    vi.spyOn(pool, "query").mockRejectedValueOnce(new Error("database down") as never);
    await expect(queueAlertNow(key(), "Nowhere to go")).rejects.toMatchObject({ status: 503 });
  });

  it("are not sent again by a request once the worker has claimed them", async () => {
    const send = webhook(500);
    const k = key();
    const id = await withTenant(a.restaurantId, (db) => queueAlert(db, k, "Claimed by the worker"));
    // The worker claims it first (and fails to send); the request that saved it then finds it already taken.
    await deliverQueuedAlerts();
    const calls = send.mock.calls.length;
    expect(await deliverQueuedAlerts([id])).toBe(0);
    expect(send.mock.calls.length).toBe(calls);
    expect((await row(id)).attempts).toBe(1);
    await asOwner((c) => c.query("delete from alert_outbox where id = $1", [id]));
  });

  it("keep being claimed after many attempts, with the delay capped", async () => {
    webhook(500);
    const k = key();
    const id = await withTenant(a.restaurantId, (db) => queueAlert(db, k, "Many attempts"));
    await asOwner((c) => c.query("update alert_outbox set attempts = 40, next_attempt_at = now() where id = $1", [id]));
    const claimed = await asOwner((c) => c.query("select attempts from claim_alerts(null, 50) where id = $1", [id]));
    expect(claimed.rows[0]).toEqual({ attempts: 41 });
    const after = await asOwner((c) => c.query("select next_attempt_at - now() < interval '65 minutes' as capped from alert_outbox where id = $1", [id]));
    expect(after.rows[0]).toEqual({ capped: true });
    await asOwner((c) => c.query("delete from alert_outbox where id = $1", [id]));
  });

  it("cannot be read or removed by the app except through its functions", async () => {
    const k = key();
    const id = await withTenant(a.restaurantId, (db) => queueAlert(db, k, "Private"));
    const client = await pool.connect();
    try {
      await expect(client.query("select key from alert_outbox where id = $1", [id])).rejects.toThrow(/permission denied/);
      await expect(client.query("delete from alert_outbox where id = $1", [id])).rejects.toThrow(/permission denied/);
    } finally {
      client.release();
    }
    await deliverQueuedAlerts([id]);
  });
});
