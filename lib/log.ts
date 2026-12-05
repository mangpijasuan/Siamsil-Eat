// Structured logging: one JSON object per line, which every log host can search and filter.
//   log.info("order.accepted", { orderId, restaurantId })
// Fields whose names look personal or secret are replaced with "[redacted]", so a careless call
// cannot leak a customer's phone number or a sign-in token into the logs.

type Level = "debug" | "info" | "warn" | "error";
type Threshold = Level | "silent";
export type Fields = Record<string, unknown>;

const ORDER: Record<Threshold, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const SENSITIVE = /(token|secret|password|authorization|cookie|api_?key|email|phone|customer_?name|card)/i;

function minLevel(): number {
  const wanted = (process.env.LOG_LEVEL || (process.env.NODE_ENV === "test" ? "silent" : "info")) as Threshold;
  return ORDER[wanted] ?? ORDER.info;
}

// What an error may tell the logs. Its message is never logged: database and payment provider messages can quote the
// values that caused them (a phone number, an email address). These fields are codes and identifiers, which is what
// an operator needs to find the cause: the PostgreSQL SQLSTATE and constraint, the Stripe error type, code and request
// id, the HTTP status, or the system call that failed.
const ERROR_FIELDS = [
  "code", "type", "statusCode", "status", "syscall", "errno", "address", "port",
  "routine", "schema", "table", "column", "constraint", "dataType", "decline_code", "requestId",
] as const;
const MAX_FRAMES = 12;

function describeError(error: Error, depth: number): Fields {
  const out: Fields = { name: error.constructor.name };
  for (const field of ERROR_FIELDS) {
    const value = (error as unknown as Record<string, unknown>)[field];
    if ((typeof value === "string" && value.length <= 120) || (typeof value === "number" && Number.isFinite(value))) out[field] = value;
  }
  // Only the "at ..." lines: the stack's first line repeats the message.
  const frames = (error.stack ?? "").split("\n").map((line) => line.trim()).filter((line) => line.startsWith("at ")).slice(0, MAX_FRAMES);
  if (frames.length) out.stack = frames;
  if (depth < 2) {
    if (error.cause instanceof Error) out.cause = describeError(error.cause, depth + 1);
    if (error instanceof AggregateError) {
      out.errors = error.errors.slice(0, 3).flatMap((inner) => (inner instanceof Error ? [describeError(inner, depth + 1)] : []));
    }
  }
  return out;
}

function clean(value: unknown, depth = 0, forAlert = false): unknown {
  if (value instanceof Error) {
    // Alerts leave the server, so they get the error's class and nothing else.
    return forAlert ? { name: value.constructor.name } : describeError(value, 0);
  }
  if (value instanceof Date) return Number.isFinite(value.valueOf()) ? value.toISOString() : null;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return depth > 4 ? "[…]" : value.map((v) => clean(v, depth + 1, forAlert));
  if (value && typeof value === "object") {
    if (depth > 4) return "[…]";
    const out: Fields = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE.test(k) ? "[redacted]" : clean(v, depth + 1, forAlert);
    return out;
  }
  return value;
}

/** The log lines' redaction, stricter for errors, for text that leaves the server (alerts). */
export const redact = (fields: Fields): Fields => clean(fields, 0, true) as Fields;

/** Groups API paths by route while removing request-specific identifiers. */
export function safePath(pathname: string): string {
  return pathname
    .replace(/^(\/api\/(?:r|orders|staff\/menu\/(?:categories|items|modifier-groups|modifier-options)))\/[^/]+(?=\/|$)/, "$1/:id")
    .replace(/^(\/api\/staff\/orders)\/[^/]+(?=\/)/, "$1/:id")
    .replace(/\/[^/]{20,}(?=\/|$)/g, "/:id")
    .replace(/\/$/, "");
}

function write(level: Level, event: string, fields: Fields = {}) {
  if (ORDER[level] < minLevel()) return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...(clean(fields) as Fields) });
  if (level === "error" || level === "warn") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

export const log = {
  debug: (event: string, fields?: Fields) => write("debug", event, fields),
  info: (event: string, fields?: Fields) => write("info", event, fields),
  warn: (event: string, fields?: Fields) => write("warn", event, fields),
  error: (event: string, fields?: Fields) => write("error", event, fields),
};
