# ADR 0008 — Audit trail is the hash-chained event log

- Status: Accepted
- Date: 2026-11-25

## Context
The prompt requires an append-only audit log with before/after hashes and a hash chain. ADR 0004
already makes every write produce an immutable domain event.

## Decision
- `app.domain_event` **is** the audit log. Each row stores: `tenant_id`, `seq` (per-tenant gap-free
  sequence), `stream_type`, `stream_id`, `stream_version`, `event_type`, `event_version`, `payload`
  (jsonb), `actor_id`, `request_id`, `occurred_at`, `before_hash`, `after_hash`, `prev_hash`, `hash`.
- `hash = sha256(prev_hash || canonical_json(row without hash))`, computed by a `BEFORE INSERT`
  trigger that locks the tenant's chain head row (`app.event_chain_head`) so the chain is linear.
  Canonical JSON = keys sorted, no insignificant whitespace (implemented in SQL and TS, tested to agree).
- No role has UPDATE, DELETE or TRUNCATE on `app.domain_event`; a trigger additionally raises on
  UPDATE/DELETE as defence in depth.
- A nightly worker job re-computes the chain and raises an alert (and an `AuditChainBroken` event in
  a separate table) on mismatch.
- Read access: users with `audit.read` (owner, auditor, accountant) via RLS.

## Consequences
- One write path for audit; impossible to change data without leaving a chained record.
- The chain proves tampering *after the fact*; it does not prevent a superuser from rewriting history.
  Mitigation: the nightly job exports the chain head hash to an off-database location (object
  storage, write-once bucket policy).
