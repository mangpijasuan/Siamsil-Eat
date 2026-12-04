import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../db/schema";
import { log } from "./log";

const globalForPool = globalThis as unknown as { __pool?: Pool };

/** Pool for the restricted app role. Row-level security applies to every connection. */
export const pool: Pool =
  globalForPool.__pool ?? new Pool({ connectionString: process.env.DATABASE_URL, max: 10, connectionTimeoutMillis: 2000 });
if (!globalForPool.__pool) {
  // An idle connection that drops (database restart, failover, proxy timeout) makes the pool emit "error".
  // Without a listener Node treats it as unhandled and the whole server exits. The pool discards the broken
  // client by itself, so logging is all that is needed.
  pool.on("error", (error) => log.error("db.pool_error", { code: (error as { code?: string }).code ?? null }));
}
if (process.env.NODE_ENV !== "production") globalForPool.__pool = pool;

export type Tx = NodePgDatabase<typeof schema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Runs fn inside a transaction scoped to one restaurant. The tenant id is set with
 * set_config(..., true), so it lasts only for this transaction and cannot leak between requests.
 */
export async function withTenant<T>(restaurantId: string, fn: (db: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(restaurantId)) throw new Error("Invalid restaurant id");
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.restaurant_id', $1, true)", [restaurantId]);
    const result = await fn(drizzle(client, { schema }));
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
