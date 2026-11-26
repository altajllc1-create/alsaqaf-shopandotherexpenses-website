import AlSaqaf.Money

/-!
# Double-entry ledger

A journal entry is a list of lines; each line debits or credits one account by a positive amount.
An entry is *balanced* when total debits equal total credits. A ledger is a list of posted entries.
See ADR 0009.
-/

namespace AlSaqaf

/-- Account identifier (the SQL uuid is mapped to a dense index in vectors). -/
abbrev AccountId := Nat

structure Line where
  account : AccountId
  debit   : Minor
  credit  : Minor
deriving Repr, DecidableEq

/-- Exactly one side is positive and the other is zero. -/
def Line.WellFormed (l : Line) : Prop :=
  (0 < l.debit ∧ l.credit = 0) ∨ (l.debit = 0 ∧ 0 < l.credit)

instance (l : Line) : Decidable l.WellFormed := by
  unfold Line.WellFormed; infer_instance

abbrev Entry := List Line

def totalDebit (e : Entry) : Minor := (e.map Line.debit).sum
def totalCredit (e : Entry) : Minor := (e.map Line.credit).sum

/-- Debits minus credits. -/
def net (e : Entry) : Minor := totalDebit e - totalCredit e

def Balanced (e : Entry) : Prop := totalDebit e = totalCredit e

/-- L1. Balance is decidable (so the SQL trigger and TS check can compute it). -/
instance (e : Entry) : Decidable (Balanced e) := by
  unfold Balanced; infer_instance

/-- A postable entry is non-empty, has only well-formed lines, and balances. -/
def Postable (e : Entry) : Prop :=
  e ≠ [] ∧ (∀ l ∈ e, l.WellFormed) ∧ Balanced e

instance (e : Entry) : Decidable (Postable e) := by
  unfold Postable; infer_instance

abbrev Ledger := List Entry

def Ledger.net (L : Ledger) : Minor := (L.map AlSaqaf.net).sum
def Ledger.Balanced (L : Ledger) : Prop := L.net = 0

/-- Net movement of one account within an entry. -/
def accountNet (a : AccountId) (e : Entry) : Minor :=
  net (e.filter fun l => l.account == a)

inductive PostError where
  | notPostable
deriving Repr, DecidableEq

def post (L : Ledger) (e : Entry) : Except PostError Ledger :=
  if Postable e then .ok (e :: L) else .error .notPostable

/-- Swap debit and credit on every line. -/
def reverse (e : Entry) : Entry :=
  e.map fun l => { l with debit := l.credit, credit := l.debit }

/-! ## Theorems (tracked in docs/verification.md) -/

/-- L2. Posting preserves the ledger invariant. -/
theorem post_preserves_balanced (L L' : Ledger) (e : Entry)
    (hL : L.Balanced) (h : post L e = .ok L') : L'.Balanced := by
  sorry

/-- L3. Posting rejects every unbalanced entry. -/
theorem post_rejects_unbalanced (L : Ledger) (e : Entry) (h : ¬ Balanced e) :
    post L e = .error .notPostable := by
  sorry

/-- L4. The reversal of a postable entry is postable. -/
theorem reverse_postable (e : Entry) (h : Postable e) : Postable (reverse e) := by
  sorry

/-- L5. Reversal cancels exactly, account by account. -/
theorem reverse_cancels (a : AccountId) (e : Entry) :
    accountNet a e + accountNet a (reverse e) = 0 := by
  sorry

/-- L6. Reversal is an involution. -/
theorem reverse_reverse (e : Entry) : reverse (reverse e) = e := by
  sorry

end AlSaqaf
