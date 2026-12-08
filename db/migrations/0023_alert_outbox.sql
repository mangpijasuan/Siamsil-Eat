-- Alerts that must not be lost. An alert about a change to money or orders (a dispute opened, a refund made in the
-- Stripe Dashboard) is saved in the same transaction as the change, then sent. If the app stops before sending, or the
-- alert webhook is down, the order worker sends it on its next run, retrying with a growing delay.

create table alert_outbox (
  id bigint generated always as identity primary key,
  key text not null,
  message text not null,
  fields jsonb not null default '{}',
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now()
);
create index alert_outbox_due_idx on alert_outbox (next_attempt_at);

-- The app only adds alerts, inside its own transactions (reading back the new id, to send that alert after commit).
-- Claiming and removing them goes through the functions below. The order worker runs as the app role and sends every
-- restaurant's alerts, as it already expires every restaurant's orders (orders_past_deadline). Alerts go only to the
-- platform's own alert webhook, never to a restaurant.
grant insert on alert_outbox to __APP_ROLE__;
grant select (id) on alert_outbox to __APP_ROLE__;

-- Claims alerts for sending: the given ones (just saved by a request, and not yet tried, so a request never sends an
-- alert the worker has already claimed), or with no ids every alert that is due. Each claimed alert is put back for a
-- later attempt (1, 2, 4 ... up to 64 minutes, capped before the conversion so it cannot overflow) in case the sender
-- stops before finishing; a sent alert is removed with finish_alert.
create function claim_alerts(p_ids bigint[], p_limit integer)
returns table (id bigint, key text, message text, fields jsonb, attempts integer)
language sql security definer set search_path = pg_catalog, pg_temp as $$
  update public.alert_outbox a
     set attempts = a.attempts + 1,
         next_attempt_at = clock_timestamp() + power(2, least(a.attempts, 6))::int * interval '1 minute'
   where a.id in (
     select o.id from public.alert_outbox o
      where (p_ids is null and o.next_attempt_at <= clock_timestamp()) or (o.id = any (p_ids) and o.attempts = 0)
      order by o.id
      limit p_limit
      for update skip locked)
  returning a.id, a.key, a.message, a.fields, a.attempts
$$;

create function finish_alert(p_id bigint)
returns void language sql security definer set search_path = pg_catalog, pg_temp as $$
  delete from public.alert_outbox where id = p_id
$$;

revoke execute on function claim_alerts(bigint[], integer), finish_alert(bigint) from public;
grant execute on function claim_alerts(bigint[], integer), finish_alert(bigint) to __APP_ROLE__;
