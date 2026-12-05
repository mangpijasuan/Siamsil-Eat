import { Client } from "pg";
import { declinePlanRequest, pendingPlanRequests, setPricingPlan } from "../lib/pricing-admin";
import { PLANS } from "../lib/pricing";

// The founder's command for restaurant pricing plans. Uses DATABASE_OWNER_URL.
//
//   npm run pricing:plan -- list
//   npm run pricing:plan -- approve <request-id> --by "<your name>"
//   npm run pricing:plan -- decline <request-id> --by "<your name>"
//   npm run pricing:plan -- set <restaurant-slug> <plan> --by "<your name>" [--note "<why>"]

const usage = `Usage:
  npm run pricing:plan -- list
  npm run pricing:plan -- approve <request-id> --by "<your name>"
  npm run pricing:plan -- decline <request-id> --by "<your name>"
  npm run pricing:plan -- set <restaurant-slug> <plan> --by "<your name>" [--note "<why>"]
Plans: ${Object.keys(PLANS).join(", ")}`;

function parse(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[++i] ?? "";
    else positional.push(argv[i]);
  }
  return { positional, flags };
}

async function main() {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error("DATABASE_OWNER_URL is not set");
  const { positional: [command, ...args], flags } = parse(process.argv.slice(2));
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (command === "list") {
      const pending = await pendingPlanRequests(client);
      if (pending.length === 0) console.log("No pending plan requests.");
      for (const p of pending) console.log(`${p.id}  ${p.restaurant} (${p.slug})  ${p.from} -> ${p.to}  asked ${p.createdAt.toISOString()}`);
    } else if (command === "approve" && args[0] && flags.by) {
      const request = await client.query(
        "select q.plan, r.slug from pricing_plan_requests q join restaurants r on r.id = q.restaurant_id where q.id = $1",
        [args[0]],
      );
      if (request.rowCount !== 1) throw new Error("No request with that id");
      const done = await setPricingPlan(client, { restaurant: request.rows[0].slug, plan: request.rows[0].plan, by: flags.by, requestId: args[0], note: flags.note });
      console.log(`Approved: ${request.rows[0].slug} moved from ${done.from} to ${done.to}. New orders use it.`);
    } else if (command === "decline" && args[0] && flags.by) {
      await declinePlanRequest(client, args[0], flags.by);
      console.log("Declined. The restaurant keeps its plan.");
    } else if (command === "set" && args[0] && args[1] && flags.by) {
      const done = await setPricingPlan(client, { restaurant: args[0], plan: args[1], by: flags.by, note: flags.note });
      console.log(`${args[0]} moved from ${done.from} to ${done.to}. New orders use it.`);
    } else {
      console.log(usage);
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
