-- Recovery for card holds whose "authorized" webhook never arrived.
-- An order waits in pending_payment for the provider to say the card was authorized. If that webhook is lost or the
-- endpoint was disabled, the hold exists at the provider but the order never reaches the kitchen. The worker now asks
-- the provider about such payments. This adds the bookkeeping for that and a list the worker can read across
-- restaurants without reading their rows.
alter table payments add column authorization_checked_at timestamptz;

create index orders_pending_payment_created_idx on orders (created_at) where status = 'pending_payment';

-- Payments still waiting for their authorization, after a grace period for the normal webhook, not looked at in the
-- last minute, and young enough to be worth asking about (older ones are left alone; the provider releases an unused
-- hold by itself).
create function pending_payments_due(p_limit integer)
returns table (restaurant_id uuid, order_id uuid)
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select p.restaurant_id, p.order_id
  from public.orders o
  join public.payments p on p.order_id = o.id and p.restaurant_id = o.restaurant_id
  where o.status = 'pending_payment' and p.provider <> 'manual' and p.status = 'requires_payment'
    and o.created_at <= now() - interval '2 minutes'
    and o.created_at >= now() - interval '24 hours'
    and (p.authorization_checked_at is null or p.authorization_checked_at <= now() - interval '1 minute')
  order by p.authorization_checked_at nulls first, o.created_at
  limit p_limit
$$;

revoke execute on function pending_payments_due(integer) from public;
grant execute on function pending_payments_due(integer) to __APP_ROLE__;
