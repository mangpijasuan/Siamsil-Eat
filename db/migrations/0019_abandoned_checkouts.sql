-- Card checkouts nobody finished paying for. createCheckout saves the order (and takes a promo use) before the guest
-- enters a card, so a guest who closes the tab used to leave a pending_payment order, an open PaymentIntent and a used
-- promo code behind forever. The order worker now releases them after a while: the PaymentIntent is cancelled, the promo
-- use is given back and the order becomes 'abandoned'. Like pending_payment, staff never see abandoned orders.
alter table orders drop constraint orders_status_check;
alter table orders add constraint orders_status_check check (status in (
  'pending_payment', 'awaiting_acceptance', 'accepted', 'ready', 'completed',
  'declined', 'cancelled', 'expired', 'payment_failed', 'abandoned'));

create index orders_pending_payment_idx on orders (created_at) where status = 'pending_payment';

-- Release sweep: card checkouts still unpaid after p_minutes, across every restaurant. expiry_retry_at holds back an
-- order whose release failed, or whose card went through before its webhook arrived, so it is not retried every minute.
create function checkouts_abandoned(p_minutes integer, p_limit integer)
returns table (restaurant_id uuid, order_id uuid)
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select o.restaurant_id, o.id from public.orders o
  where o.status = 'pending_payment' and o.created_at <= now() - make_interval(mins => p_minutes)
    and (o.expiry_retry_at is null or o.expiry_retry_at <= now())
  order by o.created_at limit p_limit
$$;
revoke execute on function checkouts_abandoned(integer, integer) from public;
grant execute on function checkouts_abandoned(integer, integer) to __APP_ROLE__;
