import { Client } from "pg";
import Stripe from "stripe";
import { checkRefundFees } from "../lib/refund-fee-check";

// Read only: compares the Siamsil fee recorded as refunded with what Stripe reports, for refunds made in the Stripe
// Dashboard (or every Stripe refund with --all). It changes nothing in the database or in Stripe.
//   npm run check:refund-fees [-- --all] [--verbose]

const url = process.env.DATABASE_OWNER_URL;
const key = process.env.STRIPE_SECRET_KEY;
if (!url) throw new Error("DATABASE_OWNER_URL is not set");
if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

async function main() {
  const stripe = new Stripe(key!, { timeout: 10000, maxNetworkRetries: 2 });
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("begin read only");
    const result = await checkRefundFees(
      client,
      async ({ paymentIntentId, accountId }) => {
        const intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] }, { stripeAccount: accountId ?? undefined });
        const charge = intent.latest_charge as Stripe.Charge | null;
        const feeId = typeof charge?.application_fee === "string" ? charge.application_fee : charge?.application_fee?.id;
        if (!feeId) return null;
        const fee = await stripe.applicationFees.retrieve(feeId);
        return { feeRefundedCents: fee.amount_refunded };
      },
      { allSources: process.argv.includes("--all") },
    );
    await client.query("rollback");
    const total = result.matched.length + result.differs.length + result.failed.length;
    console.log(`Checked ${total} refunded payments: ${result.matched.length} match Stripe.\n`);
    if (process.argv.includes("--verbose")) {
      for (const r of result.matched) console.log(`MATCHES  ${r.restaurant} #${r.orderNumber} ${r.paymentIntentId}: ${money(r.recordedCents)} fee returned`);
    }
    for (const r of result.differs) {
      console.log(`DIFFERS  ${r.restaurant} #${r.orderNumber} ${r.paymentIntentId}: recorded ${money(r.recordedCents)} fee returned, Stripe says ${money(r.stripeCents ?? 0)}`);
    }
    for (const r of result.failed) console.log(`FAILED   ${r.restaurant} #${r.orderNumber} ${r.paymentIntentId}: ${r.error}`);
    if (result.differs.length) {
      const kept = result.differs.reduce((s, r) => s + r.recordedCents - (r.stripeCents ?? 0), 0);
      console.log(`\nDifference (recorded minus Stripe): ${money(kept)}. Nothing was changed.`);
      console.log("A refund made in Stripe while this ran can show as a difference until its webhook is recorded: run the check again to confirm.");
    }
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
