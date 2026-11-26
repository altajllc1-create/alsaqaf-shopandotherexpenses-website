# ADR 0003 — Supabase instead of a custom Fastify API

- Status: Accepted (owner confirmed 2026-11-25)
- Date: 2026-11-25
- Deviates from: build prompt §2 (Fastify API, OpenAPI as source of truth, custom JWT/refresh/TOTP)

## Context
The existing app already runs on Supabase (Postgres + Auth + Storage). The prompt specified a
self-built Node/Fastify API with hand-rolled auth. For a single company with a small team, building
and operating our own auth server, refresh-token rotation and file signing is more attack surface
than it removes.

## Decision
Use Supabase as the platform:

- **Postgres 16+** (Supabase-managed) is the system of record and the enforcement point for
  authorization (RLS), validation (constraints, command functions) and integrity (triggers).
- **Supabase Auth** for identity: Argon2/bcrypt hashing managed by GoTrue, short-lived access JWTs,
  rotating refresh tokens with reuse detection, TOTP MFA, session revoke (ADR 0015).
- **Supabase Storage** for receipts: private bucket, RLS on `storage.objects`, signed URLs; Postgres
  stores only the object key.
- **No custom HTTP API for writes.** Clients call command functions via PostgREST RPC (ADR 0005).
- **Contracts:** instead of OpenAPI-first, the source of truth is the SQL command signatures. We
  generate TypeScript types with `supabase gen types` and keep Zod schemas in `packages/contracts`
  that mirror each command's input; a contract test asserts the Zod schemas and DB signatures agree.
- A Node **worker** (`apps/worker`) consumes events (ADR 0010).

## Consequences
- Fewer moving parts; auth, MFA and storage signing are maintained by Supabase.
- Business rules live partly in SQL (PL/pgSQL). We compensate with pgTAP + Vitest integration tests
  and Lean-generated vectors run against the SQL functions (ADR 0012).
- Security headers/CSP are set at the static host (Vercel) for the web app; PostgREST/Auth endpoints
  are covered by Supabase's configuration. Rate limiting on auth uses Supabase's built-in limits;
  rate limiting on RPC uses a per-user token bucket table checked inside command functions.
- Vendor lock-in is moderate: everything is standard Postgres except `auth.*`/`storage.*`, which are
  isolated behind helper functions (`app.current_user_id()`, `app.current_tenant_id()`).
