import AlSaqaf.Ledger

/-!
# Period locking

Dates are day numbers. A closed period accepts no postings. See ADR 0009.
-/

namespace AlSaqaf

abbrev Day := Nat

structure Period where
  start  : Day
  stop   : Day
  closed : Bool
deriving Repr, DecidableEq

def Period.contains (p : Period) (d : Day) : Bool := p.start ≤ d && d ≤ p.stop

/-- A posting date is accepted iff no closed period contains it. -/
def acceptsPosting (ps : List Period) (d : Day) : Bool :=
  !(ps.any fun p => p.closed && p.contains d)

inductive DatedPostError where
  | periodClosed
  | ledger (e : PostError)
deriving Repr, DecidableEq

def postDated (ps : List Period) (L : Ledger) (d : Day) (e : Entry) :
    Except DatedPostError Ledger :=
  if acceptsPosting ps d then
    match post L e with
    | .ok L' => .ok L'
    | .error err => .error (.ledger err)
  else .error .periodClosed

/-! ## Theorems (tracked in docs/verification.md) -/

/-- P1. No posting is accepted into a closed period. -/
theorem no_posting_into_closed (ps : List Period) (L : Ledger) (d : Day) (e : Entry)
    (p : Period) (hp : p ∈ ps) (hc : p.closed = true) (hd : p.contains d = true) :
    postDated ps L d e = .error .periodClosed := by
  sorry

/-- P2. Dated posting still preserves the ledger invariant. -/
theorem postDated_preserves_balanced (ps : List Period) (L L' : Ledger) (d : Day) (e : Entry)
    (hL : L.Balanced) (h : postDated ps L d e = .ok L') : L'.Balanced := by
  sorry

end AlSaqaf
