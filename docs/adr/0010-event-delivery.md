# ADR 0010 — Event delivery: Postgres consumer offsets, Node worker

- Status: Accepted (owner confirmed 2026-11-25)
- Date: 2026-11-25
- Deviates from: build prompt §2 (BullMQ/Redis or Postgres-backed queue — this picks Postgres)

## Decision
- No separate broker. Events are read straight from `app.domain_event` by consumer name.
- `app.event_consumer (name, tenant_id, last_seq, updated_at)` tracks progress per consumer per
  tenant. The worker claims a consumer row with `SELECT … FOR UPDATE SKIP LOCKED`, reads the next batch
  of events with `seq > last_seq` in order, handles them, and advances `last_seq` in the same
  transaction as any DB side effect (exactly-once for DB effects, at-least-once for external effects,
  which therefore carry idempotency keys).
- Wake-up: `LISTEN app_events` (a trigger issues `pg_notify` with the tenant and seq) plus a 5-second
  poll fallback.
- Failures: after N retries with exponential backoff, the event is recorded in `app.event_dead_letter`
  and the consumer continues (or halts — configurable per consumer; ledger checks halt).
- Scheduled jobs (nightly chain check, trial balance, recurring expenses) run in the same worker
  using a cron library with a Postgres advisory lock so only one instance runs each job.
- The worker sits behind a `EventSource` interface so a broker (NATS/Kafka) can be added later
  without touching consumers.

## Consequences
- One stateful system (Postgres). Redis is not required.
- Throughput is ample for this business; revisit if events exceed ~1,000/s.
