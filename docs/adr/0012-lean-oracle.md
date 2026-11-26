# ADR 0012 — Lean 4 as specification and test oracle

- Status: Accepted
- Date: 2026-11-25

## Decision
- `packages/verification` is a Lake project (Lean 4) modelling the pure core: money and
  allocation, journal balance and reversal, expense/payment state machines, permissions, period locks.
- **Deviation from prompt §5.1:** we start on Lean core only (lists, `Int`, `omega`, `simp`,
  `decide`). Mathlib (several GB, slow CI) is added only when a proof genuinely needs it; that
  addition is recorded here. The toolchain is pinned in `lean-toolchain` (currently v4.36.0).
- Every model exposes executable functions. `lake exe export-vectors` emits canonical JSON vectors
  `{ operation, preState, input, postState | error }` to `packages/verification/vectors/`.
- The **refinement link**: two independent implementations must reproduce every vector byte-for-byte
  (after canonical JSON): the TS `packages/domain` (Vitest) and the SQL command functions (integration
  tests against local Supabase). The theorems prove properties of the Lean model; the vectors check
  that the implementations agree with that model on a large, systematically generated input set.
  This is evidence, not proof, that the implementations are correct.
- CI: `lake build` must succeed with zero `sorry`/`admit`; a script rejects any `axiom` not on the
  allow-list in `docs/verification.md`, and `native_decide` is banned.
- Out of scope for Lean: UI, HTTP/PostgREST, SQL engine behaviour, RLS, concurrency. Compensated by
  RLS/integration tests, concurrency tests, contract tests and Playwright E2E.

## Consequences
- During the skeleton phase theorems are stated with `sorry` and tracked in a checklist; CI's
  "no sorry" gate is enabled per module as each is proved, and globally before slice 2 ends.
