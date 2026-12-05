-- Calls to the payment provider no longer run inside a database transaction that holds the order's row lock: a slow
-- provider could otherwise hold a pooled connection for every call in flight and exhaust the pool for every restaurant.
-- Instead an order records the provider step it is waiting on while no lock is held. Another action on the order is
-- refused while the step is fresh, and a step left behind by a crash can be taken over once it is stale. Every provider
-- call uses a fixed idempotency key, so taking a step over repeats it safely.
alter table orders
  add column payment_operation text check (payment_operation in ('capture', 'cancel', 'refund', 'release')),
  add column payment_operation_at timestamptz,
  add constraint orders_payment_operation_has_time check ((payment_operation is null) = (payment_operation_at is null));
