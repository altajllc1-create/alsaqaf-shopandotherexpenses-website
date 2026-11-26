# Formal verification

Lean 4 project: `packages/verification` (toolchain pinned in `lean-toolchain`). Build with
`lake build` from that directory. See ADR 0012 for the method.

## Refinement link (how the proofs reach the running code)

1. Each Lean module defines an **executable model** (`allocate`, `lineTax`, `post`, `reverse`,
   `postDated`, `step`, `run`, `rolePerms`, …).
2. The **theorems** below prove properties of those models.
3. `lake exe export-vectors` (slice 2) runs the models over a systematically generated input set and
   writes canonical JSON vectors `{ operation, preState, input, postState | error }` to
   `packages/verification/vectors/`.
4. Two implementations must reproduce every vector exactly:
   - `packages/domain` (TypeScript), in Vitest;
   - the SQL command functions, in integration tests against local Supabase.

So: the theorems say the *model* is right; the vectors say the *implementations agree with the model*
on every generated case. That is strong evidence, not a proof, that the implementations are right.

## Theorem checklist

Status: ☐ stated with `sorry` · ☑ proved (no `sorry`, no `admit`, no unlisted axiom).

### Money — `AlSaqaf/Money.lean`

| ID | Theorem | Plain English | Protects | TS / SQL test | Status |
|----|---------|---------------|----------|---------------|--------|
| M1 | `allocate_length` | Splitting a total gives one part per line. | Line/allocation alignment | `domain/money.vectors.test.ts` | ☐ |
| M2 | `allocate_sum` | The parts always add back up to the total. | No cent lost or invented when spreading tax/discounts across lines | same | ☐ |
| M3 | `allocate_near` | Each part is its fair share, rounded down or up by at most one cent. | Fairness of allocation | same | ☐ |
| M4 | `lineTax_nonneg` | Tax on a non-negative amount is never negative. | Sign errors | `domain/tax.vectors.test.ts` | ☐ |
| M5 | `lineTax_error` | Rounded tax is within half a cent of the exact tax. | Rounding rule | same | ☐ |

### Ledger — `AlSaqaf/Ledger.lean`

| ID | Theorem | Plain English | Protects | TS / SQL test | Status |
|----|---------|---------------|----------|---------------|--------|
| L1 | `Balanced` decidable (instance) | We can always compute whether an entry balances. | The balance check is an algorithm, not a hope | `domain/ledger.vectors.test.ts`, `journal_balance_trigger.test.ts` | ☑ (by construction) |
| L2 | `post_preserves_balanced` | Posting a valid entry to balanced books keeps them balanced. | Trial balance always zero | same | ☐ |
| L3 | `post_rejects_unbalanced` | An unbalanced entry is always refused. | Bad postings | same | ☐ |
| L4 | `reverse_postable` | The reversal of a valid entry is itself valid. | Voids/corrections can always be posted | `ledger.reverse.test.ts` | ☐ |
| L5 | `reverse_cancels` | An entry plus its reversal nets to zero on every account. | Voids undo exactly | same | ☐ |
| L6 | `reverse_reverse` | Reversing twice gives the original entry. | Reversal is well-defined | same | ☐ |

### Period locking — `AlSaqaf/Period.lean`

| ID | Theorem | Plain English | Protects | TS / SQL test | Status |
|----|---------|---------------|----------|---------------|--------|
| P1 | `no_posting_into_closed` | Nothing can be posted into a closed period. | Closed books stay closed | `period_lock_trigger.test.ts` | ☐ |
| P2 | `postDated_preserves_balanced` | Date-checked posting still keeps books balanced. | Combined invariant | same | ☐ |

### Permissions — `AlSaqaf/Permission.lean`

| ID | Theorem | Plain English | Protects | TS / SQL test | Status |
|----|---------|---------------|----------|---------------|--------|
| R1 | `frontline_no_sensitive` | Shop clerks and drivers can never close periods, manage users or reverse journals, whatever combination of those roles they hold. | Privilege escalation | `domain/permissions.test.ts`, `rbac.seed.test.ts` | ☐ |
| R2 | `auditor_read_only` | Auditors only hold read permissions. | Read-only role stays read-only | same | ☐ |
| R3 | `every_command_grantable` | Every write command needs a permission that exists in the policy. | Orphaned / unguarded commands | `commands.permission-map.test.ts` | ☐ |
| R4 | `deny_by_default` | A user with no roles can do nothing. | Default deny | same | ☐ |
| R5 | `approve_pay_separated` | Except the owner, no role can both approve an expense and pay it. | Segregation of duties | same | ☐ |

### Expense state machine — `AlSaqaf/Expense.lean`

| ID | Theorem | Plain English | Protects | TS / SQL test | Status |
|----|---------|---------------|----------|---------------|--------|
| E1 | `inv_new` | A new expense starts in a valid state. | Base case | `domain/expense.vectors.test.ts` | ☐ |
| E2 | `step_preserves_inv` | Every allowed action keeps the expense valid; in particular, payments never exceed the total. | Overpayment | same + `expense_commands.test.ts` | ☐ |
| E3 | `run_preserves_inv` | The above holds for any sequence of actions. | Overpayment across many payments | same | ☐ |
| E4 | `approved_only_from_submitted` | Only a submitted expense can be approved, only by someone with approval permission, and (if enabled) not by the person who submitted it. | Unauthorised / self approval | same | ☐ |
| E5 | `paid_only_from_payable` | An expense becomes paid only through a payment on an approved or partly paid expense. | Skipping approval | same | ☐ |
| E6 | `no_double_pay` | A fully paid expense refuses any further payment. | Double payment | same + concurrency test | ☐ |
| E7 | `terminal_is_final` | Paid, rejected and voided expenses can never change state again. | Reopening closed documents | same | ☐ |
| E8 | `step_requires_permission` | Every successful action was done by someone holding its required permission. | Missing permission checks | same | ☐ |

**Count:** 25 statements; 1 holds by construction; 24 open (`sorry`).

## Axiom allow-list

Only Lean's standard axioms are permitted: `propext`, `Quot.sound`, `Classical.choice`.
`native_decide` is banned. CI checks with `#print axioms` on every theorem above.

## Out of scope for Lean, and what covers it instead

| Not modelled | Compensating control |
|--------------|----------------------|
| React UI, rendering, i18n/RTL | Vitest component tests, Playwright E2E in `en` and `ar`, axe accessibility checks |
| PostgREST / HTTP / Supabase Auth | Integration tests, contract tests (Zod ↔ SQL signatures) |
| SQL engine semantics, triggers, constraints | pgTAP + Vitest integration tests; the same Lean vectors replayed against SQL |
| RLS and tenant isolation | `rls.cross-tenant.test.ts` and per-table RLS tests |
| Concurrency (two payments at once) | Integration tests with parallel transactions; unique constraints on stream versions |
| Hash chain integrity | Property tests (TS ↔ SQL canonical JSON agreement) + nightly verification job |
| Parts inventory | Out of product scope (ADR 0002) |
