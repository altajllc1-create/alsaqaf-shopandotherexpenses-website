/-!
# Permission model

Roles grant permissions; commands require exactly one permission. Checks are always on the
permission, never on the role. See ADR 0002 (roles) and ADR 0005 (enforcement).
-/

namespace AlSaqaf

inductive Role where
  | owner | manager | accountant | shopClerk | driver | auditor
deriving Repr, DecidableEq

inductive Perm where
  | expenseCreate | expenseSubmit | expenseApprove | expenseVoid
  | paymentRecord | paymentVoid
  | unitManage | vendorManage | categoryManage
  | periodClose | journalReverse | userManage | settingsManage
  | branchAll | reportRead | auditRead | expenseReadOwn | expenseReadAll
deriving Repr, DecidableEq

/-- Every state-changing command the API exposes. -/
inductive Command where
  | createExpense | submitExpense | approveExpense | rejectExpense | voidExpense
  | recordPayment | voidPayment
  | registerUnit | updateUnit | registerVendor | updateVendor | manageCategory
  | closePeriod | reverseJournal | inviteUser | assignRole | updateSettings
deriving Repr, DecidableEq

def Command.required : Command → Perm
  | .createExpense  => .expenseCreate
  | .submitExpense  => .expenseSubmit
  | .approveExpense => .expenseApprove
  | .rejectExpense  => .expenseApprove
  | .voidExpense    => .expenseVoid
  | .recordPayment  => .paymentRecord
  | .voidPayment    => .paymentVoid
  | .registerUnit   => .unitManage
  | .updateUnit     => .unitManage
  | .registerVendor => .vendorManage
  | .updateVendor   => .vendorManage
  | .manageCategory => .categoryManage
  | .closePeriod    => .periodClose
  | .reverseJournal => .journalReverse
  | .inviteUser     => .userManage
  | .assignRole     => .userManage
  | .updateSettings => .settingsManage

/-- The policy table (mirrors `app.role_permission` seed data). -/
def rolePerms : Role → List Perm
  | .owner => [.expenseCreate, .expenseSubmit, .expenseApprove, .expenseVoid, .paymentRecord,
               .paymentVoid, .unitManage, .vendorManage, .categoryManage, .periodClose,
               .journalReverse, .userManage, .settingsManage, .branchAll, .reportRead,
               .auditRead, .expenseReadAll]
  | .manager => [.expenseCreate, .expenseSubmit, .expenseApprove, .expenseVoid, .unitManage,
                 .vendorManage, .reportRead, .expenseReadAll]
  | .accountant => [.expenseCreate, .expenseSubmit, .paymentRecord, .paymentVoid,
                    .categoryManage, .periodClose, .journalReverse, .branchAll, .reportRead,
                    .auditRead, .expenseReadAll]
  | .shopClerk => [.expenseCreate, .expenseSubmit, .expenseReadAll]
  | .driver => [.expenseCreate, .expenseSubmit, .expenseReadOwn]
  | .auditor => [.branchAll, .reportRead, .auditRead, .expenseReadAll]

/-- A user's permissions are the union over their roles; no roles means no permissions. -/
def userPerms (roles : List Role) : List Perm := roles.flatMap rolePerms

def has (roles : List Role) (p : Perm) : Bool := (userPerms roles).contains p

def sensitive : List Perm := [.periodClose, .userManage, .journalReverse]

def readOnly : List Perm := [.branchAll, .reportRead, .auditRead, .expenseReadOwn, .expenseReadAll]

/-! ## Theorems (tracked in docs/verification.md) -/

/-- R1. Shop clerks and drivers can never close periods, manage users or reverse journals. -/
theorem frontline_no_sensitive (roles : List Role)
    (h : ∀ r ∈ roles, r = .shopClerk ∨ r = .driver) :
    ∀ p ∈ sensitive, has roles p = false := by
  sorry

/-- R2. Auditors are read-only. -/
theorem auditor_read_only : ∀ p ∈ rolePerms .auditor, p ∈ readOnly := by
  sorry

/-- R3. Every state-changing command requires a permission that some role in the policy holds. -/
theorem every_command_grantable (c : Command) : ∃ r, c.required ∈ rolePerms r := by
  sorry

/-- R4. Deny by default: no roles, no permissions. -/
theorem deny_by_default (p : Perm) : has [] p = false := by
  sorry

/-- R5. Segregation of duties: no single non-owner role can both approve expenses and record
payments. -/
theorem approve_pay_separated (r : Role) (h : r ≠ .owner) :
    ¬ (Perm.expenseApprove ∈ rolePerms r ∧ Perm.paymentRecord ∈ rolePerms r) := by
  sorry

end AlSaqaf
