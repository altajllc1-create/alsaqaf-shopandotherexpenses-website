/-!
# Money

Money is an integer number of minor units (cents for USD). See ADR 0007.

* `lineTax` — sales tax on a non-negative net amount, rate in basis points, rounded half-up.
* `allocate` — split a total across weighted parts with the largest-remainder method so that the
  parts always sum to the total (no minor unit is ever lost or invented).
-/

namespace AlSaqaf

/-- Integer minor units. -/
abbrev Minor := Int

/-- Basis points per whole (10000 bp = 100 %). -/
def bpScale : Int := 10000

/-- Sales tax on `net` at `rateBp` basis points, rounded half-up. Defined for `net ≥ 0`. -/
def lineTax (net : Minor) (rateBp : Nat) : Minor :=
  (net * rateBp + bpScale / 2) / bpScale

/-- Largest-remainder allocation of `total` across `weights`.
Each part gets `⌊total·wᵢ/W⌋`; the leftover `r` minor units go one each to the `r` parts with the
largest remainders (ties broken by lower index). If `W = 0` every part is `0`. -/
def allocate (total : Minor) (weights : List Nat) : List Minor :=
  let W : Int := (weights.sum : Nat)
  if W = 0 then weights.map (fun _ => 0) else
  let base := weights.map fun (w : Nat) => (total * (w : Int)) / W
  let rems := weights.map fun (w : Nat) => (total * (w : Int)) % W
  let r := (total - base.sum).toNat
  let order := ((List.range weights.length).zip rems).mergeSort
    (fun a b => decide (a.2 > b.2) || (decide (a.2 = b.2) && decide (a.1 ≤ b.1)))
  let bonus := (order.take r).map Prod.fst
  ((List.range weights.length).zip base).map fun (i, b) => if bonus.contains i then b + 1 else b

/-! ## Theorems (tracked in docs/verification.md) -/

/-- M1. Allocation returns one part per weight. -/
theorem allocate_length (total : Minor) (weights : List Nat) :
    (allocate total weights).length = weights.length := by
  sorry

/-- M2. Distributive rounding lemma: allocation never changes the sum. -/
theorem allocate_sum (total : Minor) (weights : List Nat) (h : 0 < weights.sum) :
    (allocate total weights).sum = total := by
  sorry

/-- M3. Each part is its exact proportional share rounded down, or that plus one. -/
theorem allocate_near (total : Minor) (weights : List Nat) (h : 0 < weights.sum)
    (i : Nat) (hi : i < weights.length) :
    let W : Int := (weights.sum : Nat)
    let exact := total * (weights[i]'hi) / W
    exact ≤ (allocate total weights)[i]! ∧ (allocate total weights)[i]! ≤ exact + 1 := by
  sorry

/-- M4. Tax on a non-negative amount is non-negative. -/
theorem lineTax_nonneg (net : Minor) (rateBp : Nat) (h : 0 ≤ net) : 0 ≤ lineTax net rateBp := by
  sorry

/-- M5. Half-up rounding error is at most half a minor unit:
`|tax·10000 − net·rate| ≤ 5000`. -/
theorem lineTax_error (net : Minor) (rateBp : Nat) (h : 0 ≤ net) :
    -(bpScale / 2) < lineTax net rateBp * bpScale - net * rateBp ∧
    lineTax net rateBp * bpScale - net * rateBp ≤ bpScale / 2 := by
  sorry

end AlSaqaf
