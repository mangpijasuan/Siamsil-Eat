-- Refunds and disputes as they really happened, so reports match Stripe.
--
-- Before this, a payment was either refunded in full (with Siamsil's fee assumed refunded too) or not at all. A partial
-- refund made in the Stripe Dashboard was dropped, a Dashboard refund that kept Siamsil's fee was reported as if the
-- fee had been returned, and disputes were not recorded at all.

-- A refund or dispute must name a payment of the same order and restaurant, so it cannot be attached across orders or
-- tenants.
alter table payments add constraint payments_id_order_restaurant_key unique (id, order_id, restaurant_id);

-- One row per refund: Siamsil's own (from the app), one made in the Stripe Dashboard, or money handed back in person.
create table payment_refunds (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants (id) on delete cascade,
  order_id uuid not null,
  payment_id uuid not null,
  -- The provider's refund id; for an in-person refund, a fixed id per payment.
  provider_refund_id text not null,
  amount_cents integer not null check (amount_cents > 0),
  -- The part of Siamsil's fee given back with this refund, as Stripe reports it.
  fee_refunded_cents integer not null default 0 check (fee_refunded_cents >= 0),
  -- For an in-person refund: Siamsil's invoiced fee waived, so it is not billed. No money moved back for it.
  fee_waived_cents integer not null default 0 check (fee_waived_cents >= 0),
  source text not null check (source in ('siamsil', 'stripe_dashboard', 'in_person')),
  refunded_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (payment_id, provider_refund_id),
  foreign key (order_id, restaurant_id) references orders (id, restaurant_id) on delete cascade,
  foreign key (payment_id, order_id, restaurant_id) references payments (id, order_id, restaurant_id) on delete cascade
);
create index payment_refunds_restaurant_time_idx on payment_refunds (restaurant_id, refunded_at);
alter table payment_refunds enable row level security;
create policy tenant_isolation on payment_refunds
  using (restaurant_id = nullif(current_setting('app.restaurant_id', true), '')::uuid)
  with check (restaurant_id = nullif(current_setting('app.restaurant_id', true), '')::uuid);
-- Refunds are a record of money that moved: the app adds them and never changes or removes one.
grant select, insert on payment_refunds to __APP_ROLE__;
revoke update, delete on payment_refunds from __APP_ROLE__;

-- Every refund already recorded in payments becomes a row. This covers only refunds that set payments.refunded_at:
-- a partial refund made in the Stripe Dashboard before this migration was dropped then and is not here. Finding those
-- means listing refunds from Stripe. Siamsil's own card refunds return the fee (refund_application_fee), and
-- refunds before this migration were reported as returning it, so the fee is carried over as it was reported.
insert into payment_refunds (restaurant_id, order_id, payment_id, provider_refund_id, amount_cents, fee_refunded_cents, fee_waived_cents, source, refunded_at)
select p.restaurant_id, p.order_id, p.id,
  coalesce(p.refund_id, 'in_person_' || p.id::text),
  p.amount_cents,
  case when p.provider = 'manual' then 0 else p.fee_cents end,
  case when p.provider = 'manual' then o.fee_cents else 0 end,
  case when p.provider = 'manual' then 'in_person' when p.refund_attempt > 0 then 'siamsil' else 'stripe_dashboard' end,
  p.refunded_at
from payments p join orders o on o.id = p.order_id
where p.refunded_at is not null and p.amount_cents > 0;

-- A customer's dispute (chargeback) of a card payment, kept up to date from Stripe's dispute events.
create table payment_disputes (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants (id) on delete cascade,
  order_id uuid not null,
  payment_id uuid not null,
  provider_dispute_id text not null unique,
  amount_cents integer not null check (amount_cents >= 0),
  reason text not null,
  -- Stripe's dispute status, e.g. needs_response, under_review, won, lost.
  status text not null,
  opened_at timestamptz not null,
  closed_at timestamptz,
  -- The time of the newest Stripe event applied, so an older event delivered late does not undo a newer one.
  event_at timestamptz not null,
  updated_at timestamptz not null default now(),
  foreign key (order_id, restaurant_id) references orders (id, restaurant_id) on delete cascade,
  foreign key (payment_id, order_id, restaurant_id) references payments (id, order_id, restaurant_id) on delete cascade
);
create index payment_disputes_restaurant_idx on payment_disputes (restaurant_id, opened_at);
alter table payment_disputes enable row level security;
create policy tenant_isolation on payment_disputes
  using (restaurant_id = nullif(current_setting('app.restaurant_id', true), '')::uuid)
  with check (restaurant_id = nullif(current_setting('app.restaurant_id', true), '')::uuid);
grant select, insert, update on payment_disputes to __APP_ROLE__;
revoke delete on payment_disputes from __APP_ROLE__;
