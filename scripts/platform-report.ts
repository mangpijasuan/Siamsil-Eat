import { Client } from "pg";
import { branding } from "../lib/branding";

const days = Number(process.argv[2] ?? 30);
const url = process.env.DATABASE_OWNER_URL;
if (!url) throw new Error("DATABASE_OWNER_URL is not set");
if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error("Days must be an integer from 1 to 366");

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

async function main() {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    // Card fees are taken from Stripe payments; refunds give back only what Stripe actually returned (a Dashboard
    // refund can keep the fee). Invoiced fees are on orders the restaurant collected itself (cash, its own card
    // machine) and are billed separately; an in-person refund waives them.
    const { rows } = await client.query(
      `with window_bounds as (select now() - make_interval(days => $1) as since, now() as until),
       card as (
         select p.restaurant_id, count(*) as captures, sum(p.amount_cents) as charged, sum(p.fee_cents) as fee
         from payments p, window_bounds w
         where p.provider <> 'manual' and p.captured_at >= w.since and p.captured_at < w.until
         group by p.restaurant_id
       ),
       invoiced as (
         select o.restaurant_id, count(*) as orders, sum(o.fee_cents) as fee
         from orders o, window_bounds w
         where o.fee_collection = 'invoice' and o.paid_at >= w.since and o.paid_at < w.until
         group by o.restaurant_id
       ),
       refunds as (
         select r.restaurant_id,
           sum(r.amount_cents) filter (where r.source <> 'in_person') as card_refunded,
           sum(r.fee_refunded_cents) filter (where r.source <> 'in_person') as card_fee_refunded,
           sum(r.fee_refunded_cents) filter (where r.source = 'in_person') as invoice_fee_waived
         from payment_refunds r, window_bounds w
         where r.refunded_at >= w.since and r.refunded_at < w.until
         group by r.restaurant_id
       ),
       disputes as (
         select d.restaurant_id, count(*) filter (where d.closed_at is null) as open,
           count(*) filter (where d.opened_at >= w.since) as opened, coalesce(sum(d.amount_cents) filter (where d.opened_at >= w.since), 0) as opened_cents
         from payment_disputes d, window_bounds w
         group by d.restaurant_id
       )
       select * from (
       select r.name,
         coalesce(c.captures, 0)::int as captures,
         (coalesce(c.charged, 0) - coalesce(f.card_refunded, 0))::int as net_charged,
         (coalesce(c.fee, 0) - coalesce(f.card_fee_refunded, 0))::int as card_fee,
         coalesce(i.orders, 0)::int as invoiced_orders,
         (coalesce(i.fee, 0) - coalesce(f.invoice_fee_waived, 0))::int as invoiced_fee,
         coalesce(d.open, 0)::int as disputes_open, coalesce(d.opened, 0)::int as disputes_opened, coalesce(d.opened_cents, 0)::int as disputes_opened_cents
       from restaurants r
       left join card c on c.restaurant_id = r.id
       left join invoiced i on i.restaurant_id = r.id
       left join refunds f on f.restaurant_id = r.id
       left join disputes d on d.restaurant_id = r.id
       where c.restaurant_id is not null or i.restaurant_id is not null or f.restaurant_id is not null or d.open > 0 or d.opened > 0
       ) per_restaurant
       order by card_fee + invoiced_fee desc, name`,
      [days],
    );
    console.log(`${branding.name} revenue, last ${days} days\n`);
    let card = 0;
    let invoiced = 0;
    for (const row of rows) {
      card += row.card_fee;
      invoiced += row.invoiced_fee;
      const disputes = row.disputes_opened || row.disputes_open
        ? `  disputes: ${row.disputes_opened} opened (${money(row.disputes_opened_cents)}), ${row.disputes_open} open`
        : "";
      console.log(`${row.name}  ${row.captures} card captures  net charges ${money(row.net_charged)}  card fees ${money(row.card_fee)}  invoiced fees ${money(row.invoiced_fee)} (${row.invoiced_orders} orders)${disputes}`);
    }
    console.log(`\nCard fees (collected by Stripe, less fees returned with refunds): ${money(card)}`);
    console.log(`Invoiced fees (to bill restaurants, less in-person refunds): ${money(invoiced)}`);
    console.log(`Total: ${money(card + invoiced)}. Subscriptions are excluded.`);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
