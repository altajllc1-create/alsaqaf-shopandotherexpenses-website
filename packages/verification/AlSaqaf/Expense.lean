import AlSaqaf.Permission

/-!
# Expense document state machine

```
draft ──submit──▶ submitted ──approve──▶ approved ──pay(part)──▶ partiallyPaid ──pay(rest)──▶ paid
  │                 │   └──reject──▶ rejected        │  └──────────pay(all)───────────────────▶ paid
  └──void──▶ voided ◀┘ (also from approved while nothing is paid)
```
Terminal states: `paid`, `rejected`, `voided`. Amounts are minor units (`Nat`: never negative).
-/

namespace AlSaqaf

inductive Status where
  | draft | submitted | approved | rejected | partiallyPaid | paid | voided
deriving Repr, DecidableEq

def Status.terminal : Status → Bool
  | .paid | .rejected | .voided => true
  | _ => false

abbrev UserId := Nat

structure Expense where
  status      : Status
  total       : Nat
  paid        : Nat
  submittedBy : Option UserId
deriving Repr, DecidableEq

inductive Cmd where
  | submit  (actor : UserId)
  | approve (actor : UserId)
  | reject  (actor : UserId)
  | pay     (actor : UserId) (amount : Nat)
  | void    (actor : UserId)
deriving Repr, DecidableEq

inductive Err where
  | forbidden | illegalTransition | selfApproval | zeroAmount | overpayment | emptyExpense
deriving Repr, DecidableEq

/-- Tenant policy relevant to transitions. -/
structure Policy where
  /-- Permission oracle: does `actor` hold `perm` (already resolved from roles and branch)? -/
  can : UserId → Perm → Bool
  /-- Segregation of duties: the submitter may not approve their own expense. -/
  forbidSelfApproval : Bool

def guard (b : Bool) (e : Err) : Except Err Unit := if b then .ok () else .error e

def step (pol : Policy) (x : Expense) : Cmd → Except Err Expense
  | .submit a => do
      guard (pol.can a .expenseSubmit) .forbidden
      guard (x.status == .draft) .illegalTransition
      guard (x.total > 0) .emptyExpense
      pure { x with status := .submitted, submittedBy := some a }
  | .approve a => do
      guard (pol.can a .expenseApprove) .forbidden
      guard (x.status == .submitted) .illegalTransition
      guard (!(pol.forbidSelfApproval && x.submittedBy == some a)) .selfApproval
      pure { x with status := .approved }
  | .reject a => do
      guard (pol.can a .expenseApprove) .forbidden
      guard (x.status == .submitted) .illegalTransition
      pure { x with status := .rejected }
  | .pay a n => do
      guard (pol.can a .paymentRecord) .forbidden
      guard (x.status == .approved || x.status == .partiallyPaid) .illegalTransition
      guard (n > 0) .zeroAmount
      guard (x.paid + n ≤ x.total) .overpayment
      let p := x.paid + n
      pure { x with paid := p, status := if p = x.total then .paid else .partiallyPaid }
  | .void a => do
      guard (pol.can a .expenseVoid) .forbidden
      guard ((x.status == .draft || x.status == .submitted || x.status == .approved) && x.paid == 0)
        .illegalTransition
      pure { x with status := .voided }

/-- Run a sequence of commands, stopping at the first error. -/
def run (pol : Policy) (x : Expense) : List Cmd → Except Err Expense
  | [] => .ok x
  | c :: cs => do let y ← step pol x c; run pol y cs

/-- The invariant every reachable expense satisfies. -/
def Inv (x : Expense) : Prop :=
  x.paid ≤ x.total ∧
  (x.status = .paid → x.paid = x.total ∧ 0 < x.total) ∧
  (x.status = .partiallyPaid → 0 < x.paid ∧ x.paid < x.total) ∧
  (x.status ∈ [.draft, .submitted, .approved, .rejected, .voided] → x.paid = 0)

def newExpense (total : Nat) : Expense :=
  { status := .draft, total, paid := 0, submittedBy := none }

/-! ## Theorems (tracked in docs/verification.md) -/

/-- E1. New expenses satisfy the invariant. -/
theorem inv_new (total : Nat) : Inv (newExpense total) := by
  sorry

/-- E2. Every transition preserves the invariant (so payments never exceed the total). -/
theorem step_preserves_inv (pol : Policy) (x y : Expense) (c : Cmd)
    (hx : Inv x) (h : step pol x c = .ok y) : Inv y := by
  sorry

/-- E3. Invariant holds after any run. -/
theorem run_preserves_inv (pol : Policy) (x y : Expense) (cs : List Cmd)
    (hx : Inv x) (h : run pol x cs = .ok y) : Inv y := by
  sorry

/-- E4. Safety: `approved` is entered only from `submitted`, by an actor holding
`expense.approve`, and never by the submitter when segregation of duties is on. -/
theorem approved_only_from_submitted (pol : Policy) (x y : Expense) (c : Cmd)
    (h : step pol x c = .ok y) (hy : y.status = .approved) (hx : x.status ≠ .approved) :
    x.status = .submitted ∧ ∃ a, c = .approve a ∧ pol.can a .expenseApprove = true ∧
      (pol.forbidSelfApproval = true → x.submittedBy ≠ some a) := by
  sorry

/-- E5. Safety: `paid` is entered only by a payment from `approved` or `partiallyPaid`. -/
theorem paid_only_from_payable (pol : Policy) (x y : Expense) (c : Cmd)
    (h : step pol x c = .ok y) (hy : y.status = .paid) (hx : x.status ≠ .paid) :
    (x.status = .approved ∨ x.status = .partiallyPaid) ∧ ∃ a n, c = .pay a n := by
  sorry

/-- E6. No double payment: a paid expense rejects every further payment. -/
theorem no_double_pay (pol : Policy) (x : Expense) (a : UserId) (n : Nat)
    (hx : x.status = .paid) : ∃ err, step pol x (.pay a n) = .error err := by
  sorry

/-- E7. Monotonicity: no transition leaves a terminal state. -/
theorem terminal_is_final (pol : Policy) (x : Expense) (c : Cmd)
    (hx : x.status.terminal = true) : ∃ err, step pol x c = .error err := by
  sorry

/-- E8. Every successful transition was authorised by the permission its command requires. -/
theorem step_requires_permission (pol : Policy) (x y : Expense) (c : Cmd)
    (h : step pol x c = .ok y) :
    match c with
    | .submit a  => pol.can a .expenseSubmit = true
    | .approve a => pol.can a .expenseApprove = true
    | .reject a  => pol.can a .expenseApprove = true
    | .pay a _   => pol.can a .paymentRecord = true
    | .void a    => pol.can a .expenseVoid = true := by
  sorry

end AlSaqaf
