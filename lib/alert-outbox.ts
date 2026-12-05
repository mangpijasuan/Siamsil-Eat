import { sql } from "drizzle-orm";
import { sendAlert } from "./alerts";
import { pool, type Tx } from "./db";
import { HttpError } from "./http";
import { log, type Fields } from "./log";

// Alerts that must not be lost: saved in the same transaction as the change they report, then sent once it commits.
// If the app stops first, or the alert webhook is down, the order worker sends them on its next run (every minute),
// retrying with a growing delay. See db/migrations/0023_alert_outbox.sql.
//
// Without ALERT_WEBHOOK_URL there is nowhere to send an alert: it is logged at error level and removed, as alerts
// always have been. Alerts saved while the webhook is unset are not sent later when one is configured.

/** Saves an alert in the caller's transaction and returns its id. It exists only if the transaction commits. */
export async function queueAlert(db: Tx, key: string, message: string, fields: Fields = {}): Promise<string> {
  const { rows } = await db.execute<{ id: string }>(
    sql`insert into alert_outbox (key, message, fields) values (${key}, ${message}, ${JSON.stringify(fields)}::jsonb) returning id`,
  );
  return String(rows[0].id);
}

/**
 * Saves an alert outside any transaction. If it cannot be saved, it is sent at once instead (skipping the throttle,
 * since nothing is left to retry it). If that fails too, this throws, so the caller fails and its sender retries.
 */
export async function queueAlertNow(key: string, message: string, fields: Fields = {}): Promise<string | null> {
  try {
    const { rows } = await pool.query<{ id: string }>(
      "insert into alert_outbox (key, message, fields) values ($1, $2, $3::jsonb) returning id", [key, message, JSON.stringify(fields)],
    );
    return String(rows[0].id);
  } catch (error) {
    log.warn("alert.outbox_unavailable", { key, error });
    if (!(await sendAlert(key, message, fields, { throttle: false }))) {
      throw new HttpError(503, "An alert could not be saved or sent. Retry this request.");
    }
    return null;
  }
}

/** After this many failed attempts (about a day of retries) an alert is logged as undeliverable and dropped. */
export const MAX_ALERT_ATTEMPTS = 30;

/**
 * Sends saved alerts: the given ids (a request sending what it just saved), or with no ids every alert that is due
 * (the order worker). Never throws. Returns how many were sent.
 */
export async function deliverQueuedAlerts(ids: string[] | null = null, limit = 50): Promise<number> {
  if (ids && ids.length === 0) return 0;
  let sent = 0;
  try {
    const { rows } = await pool.query<{ id: string; key: string; message: string; fields: Fields; attempts: number }>(
      "select * from claim_alerts($1::bigint[], $2)", [ids, limit],
    );
    for (const row of rows) {
      const delivered = await sendAlert(row.key, row.message, row.fields, { throttle: row.attempts <= 1 });
      if (delivered || row.attempts >= MAX_ALERT_ATTEMPTS) {
        if (!delivered) log.error("alert.undeliverable", { key: row.key, attempts: row.attempts });
        await pool.query("select finish_alert($1)", [row.id]);
        if (delivered) sent++;
      }
    }
  } catch (error) {
    log.error("alert.outbox_failed", { error });
  }
  return sent;
}
