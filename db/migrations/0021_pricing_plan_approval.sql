-- A restaurant's pricing plan is set by the founder, not by the restaurant. Owners ask for a plan; the founder applies
-- it with `npm run pricing:plan` over the owner connection. Every change to a restaurant's plan or fee is recorded.

-- An owner's request for a plan. At most one is pending per restaurant; a new request replaces it.
create table pricing_plan_requests (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants (id) on delete cascade,
  plan text not null check (plan in ('model_a', 'model_b', 'founding', 'growth')),
  -- The plan the restaurant was on when it asked, so the request reads correctly later.
  current_plan text not null,
  requested_by uuid,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'withdrawn')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text,
  unique (id, restaurant_id),
  constraint pricing_plan_requests_requested_by_fk foreign key (requested_by, restaurant_id)
    references staff_users (id, restaurant_id) on delete set null (requested_by),
  constraint pricing_plan_requests_decided check ((status = 'pending') = (decided_at is null))
);
create unique index pricing_plan_requests_one_pending on pricing_plan_requests (restaurant_id) where status = 'pending';
alter table pricing_plan_requests enable row level security;
create policy tenant_isolation on pricing_plan_requests
  using (restaurant_id = nullif(current_setting('app.restaurant_id', true), '')::uuid)
  with check (restaurant_id = nullif(current_setting('app.restaurant_id', true), '')::uuid);
-- The app may ask and withdraw; the guard below holds it to exactly that. Rows are never deleted by the app.
grant select, insert, update on pricing_plan_requests to __APP_ROLE__;
revoke delete on pricing_plan_requests from __APP_ROLE__;

-- A role that does not own the table (the app) can only add a pending request and withdraw a pending one. Approving and
-- declining, and any other change to a request, are left to the founder's command over the owner connection.
create function pricing_plan_requests_guard() returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if pg_has_role(current_user, (select relowner from pg_class where oid = tg_relid), 'member') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.decided_at is not null or new.decided_by is not null then
      raise exception 'A new pricing plan request must be pending' using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  if old.status <> 'pending' or new.status <> 'withdrawn'
     or new.id <> old.id or new.restaurant_id <> old.restaurant_id or new.plan <> old.plan
     or new.current_plan <> old.current_plan or new.requested_by is distinct from old.requested_by
     or new.created_at <> old.created_at
     -- The record of who withdrew it, and when, is the app's to state only as the app states it.
     or new.decided_by is null or new.decided_by not in ('owner', 'replaced by a new request')
     or new.decided_at is null or new.decided_at not between now() - interval '1 minute' and now() + interval '1 minute' then
    raise exception 'A pricing plan request can only be withdrawn here' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger pricing_plan_requests_guard before insert or update on pricing_plan_requests
  for each row execute function pricing_plan_requests_guard();

-- Every change to a restaurant's plan or fee, written by the trigger below whoever made it.
create table pricing_plan_changes (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references restaurants (id) on delete cascade,
  from_plan text not null,
  to_plan text not null,
  from_fee_bps integer not null,
  to_fee_bps integer not null,
  from_fee_model text not null,
  to_fee_model text not null,
  -- Who made the change: the name the founder gave the pricing command, or else the database user.
  changed_by text not null,
  request_id uuid,
  note text,
  -- The moment of the change, not the start of its transaction, so the history sorts in the order changes happened.
  changed_at timestamptz not null default clock_timestamp(),
  constraint pricing_plan_changes_request_fk foreign key (request_id, restaurant_id)
    references pricing_plan_requests (id, restaurant_id) on delete set null (request_id)
);
create index pricing_plan_changes_restaurant_idx on pricing_plan_changes (restaurant_id, changed_at desc);
alter table pricing_plan_changes enable row level security;
create policy tenant_isolation on pricing_plan_changes
  using (restaurant_id = nullif(current_setting('app.restaurant_id', true), '')::uuid);
-- The app may only read the history. It cannot write, change or remove it.
revoke all on pricing_plan_changes from __APP_ROLE__;
grant select on pricing_plan_changes to __APP_ROLE__;

-- The app role (and anyone else who does not own the table) cannot change a restaurant's plan or fee. The table owner
-- can, and each change is recorded. The pricing command names who made it and which request it answers through
-- app.pricing_changed_by, app.pricing_request_id and app.pricing_note, set for its transaction only.
create function restaurants_pricing_guard() returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.pricing_plan is not distinct from old.pricing_plan
     and new.platform_fee_bps is not distinct from old.platform_fee_bps
     and new.fee_model is not distinct from old.fee_model
     and new.pricing_plan_changed_at is not distinct from old.pricing_plan_changed_at then
    return new;
  end if;
  if not pg_has_role(current_user, (select relowner from pg_class where oid = tg_relid), 'member') then
    raise exception 'A restaurant''s pricing plan is changed by the founder only'
      using errcode = 'insufficient_privilege';
  end if;
  if new.pricing_plan is distinct from old.pricing_plan
     or new.platform_fee_bps is distinct from old.platform_fee_bps
     or new.fee_model is distinct from old.fee_model then
    insert into pricing_plan_changes
      (restaurant_id, from_plan, to_plan, from_fee_bps, to_fee_bps, from_fee_model, to_fee_model, changed_by, request_id, note)
    values (
      new.id, old.pricing_plan, new.pricing_plan, old.platform_fee_bps, new.platform_fee_bps, old.fee_model, new.fee_model,
      coalesce(nullif(current_setting('app.pricing_changed_by', true), ''), session_user::text),
      nullif(current_setting('app.pricing_request_id', true), '')::uuid,
      nullif(current_setting('app.pricing_note', true), '')
    );
  end if;
  return new;
end;
$$;
create trigger restaurants_pricing_guard before update on restaurants
  for each row execute function restaurants_pricing_guard();
