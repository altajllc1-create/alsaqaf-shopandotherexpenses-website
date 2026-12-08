import React, { useMemo, useState } from "react";
import { Banknote, Pencil, Search, Trash2, X } from "lucide-react";
import { PAY_METHODS, allRows, byUnitNumber, centsToInput, daysBetween, db, fmtDate, money, newKey, periodLabel, periodRange, rows, rpc, toCents, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Confirm, Empty, ErrorNote, Modal, PageHeader, Skeleton, useAction, useDebounced, useLoad, useToast } from "./ui.jsx";
import { PeriodPicker } from "./Expenses.jsx";

const big = v => BigInt(v || 0);

// ------------------------------------------------------------- badges

/** Paid / Partially paid / Unpaid. */
export function PayBadge({ status }) {
  const { t } = useI18n();
  if (status === "paid") return <span className="badge green">{t("ps_paid")}</span>;
  if (status === "partial") return <span className="badge yellow">{t("ps_partial")}</span>;
  if (status === "unpaid") return <span className="badge red-soft">{t("ps_unpaid")}</span>;
  return null;
}

/** "Overdue 12 days" / "Due today" / "Due in 3 days" / "Due Dec 1" — only for bills that still owe money. */
export function DueText({ due, open }) {
  const { t, locale } = useI18n();
  if (!due || big(open) <= 0n) return null;
  const days = daysBetween(today(), due);
  if (days < 0) return <span className="due overdue">{t(-days === 1 ? "overdueDay" : "overdueDays", { n: -days })}</span>;
  if (days === 0) return <span className="due soon">{t("dueToday")}</span>;
  if (days <= 7) return <span className="due soon">{t(days === 1 ? "dueInDay" : "dueInDays", { n: days })}</span>;
  return <span className="due">{t("dueOn", { date: fmtDate(due, locale, { month: "short", day: "numeric" }) })}</span>;
}

export const methodLabel = (m, t) => t(`pm_${m}`);

// ------------------------------------------------------------- record / edit a payment

/**
 * Record a payment toward a bill, or correct an existing payment.
 * bill: a row of app.expense_list (or expense_json); payment: a row of app.expense_payment_list when editing.
 */
export function PaymentForm({ bill, payment = null, onClose, onSaved }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const act = useAction();
  const open = big(bill.total_minor) - big(bill.paid_minor);
  const max = open + (payment ? big(payment.amount_minor) : 0n);
  const [f, setF] = useState(() => payment
    ? { amount: centsToInput(payment.amount_minor), date: String(payment.paid_on).slice(0, 10), method: payment.method, reference: payment.reference || "", notes: payment.notes || "" }
    : { amount: centsToInput(open.toString()), date: today(), method: "check", reference: "", notes: "" });
  const [problem, setProblem] = useState({});
  const cents = toCents(f.amount);
  const after = cents === null ? null : max - big(cents);
  const set = patch => { setF(s => ({ ...s, ...patch })); setProblem({}); };

  async function save(e) {
    e.preventDefault();
    const p = {};
    if (cents === null || cents === "0") p.amount = t("v_amount");
    else if (big(cents) > max) p.amount = t("v_overpay", { amount: money(max.toString(), locale) });
    if (!f.date) p.date = t("v_payDate");
    else if (f.date > today()) p.date = t("v_payDateFuture");
    setProblem(p);
    if (Object.keys(p).length) return;
    const body = { amount_minor: cents, paid_on: f.date, method: f.method, reference: f.reference.trim(), notes: f.notes.trim() };
    const res = await act.run(() => payment
      ? rpc("edit_expense_payment", { p_id: payment.payment_id, p: body })
      : rpc("record_expense_payment", { p_expense: bill.id || bill.expense_id, p: { ...body, idempotency_key: newKey() } }));
    if (!res) return;
    toast(payment ? t("toastPaymentEdited") : res.status === "paid"
      ? t("toastPaidFull", { amount: money(cents, locale) })
      : t("toastPaymentSaved", { amount: money(cents, locale), left: money(big(res.total_minor) - big(res.paid_minor), locale) }));
    onSaved?.(res);
    onClose();
  }

  return (
    <Modal title={payment ? t("editPayment") : t("recordPayment")} sub={`${bill.number} · ${bill.description}`} onClose={onClose} size="small"
      footer={<>
        <button type="button" className="btn secondary" onClick={onClose}>{t("cancel")}</button>
        <button form="pay-form" className="btn primary" disabled={act.busy}>{act.busy ? t("saving") : payment ? t("saveChanges") : t("savePayment")}</button>
      </>}>
      <div className="pay-facts">
        <span><small>{t("billAmount")}</small><b>{money(bill.total_minor, locale)}</b></span>
        <span><small>{t("paidSoFar")}</small><b>{money((big(bill.paid_minor) - (payment ? big(payment.amount_minor) : 0n)).toString(), locale)}</b></span>
        <span><small>{t("stillOwed")}</small><b className="owed">{money(max.toString(), locale)}</b></span>
      </div>
      <form id="pay-form" onSubmit={save} noValidate>
        <label className={problem.amount ? "field bad" : "field"}>
          <span className="field-label">{t("payAmount")} <i>*</i></span>
          <span className="with-btn">
            <span className="money-input grow">
              <span>$</span>
              <input autoFocus inputMode="decimal" autoComplete="off" value={f.amount} onChange={e => set({ amount: e.target.value })} />
            </span>
            {cents !== max.toString() && <button type="button" className="btn secondary small" onClick={() => set({ amount: centsToInput(max.toString()) })}>{t("payAll")}</button>}
          </span>
          {problem.amount ? <small className="problem">{problem.amount}</small> : after !== null && after >= 0n && (
            <small className={after === 0n ? "hint ok" : "hint"}>
              {after === 0n ? t("afterPaid") : t("afterPartial", { amount: money(after.toString(), locale) })}
            </small>
          )}
        </label>
        <div className="grid-2">
          <label className={problem.date ? "field bad" : "field"}>
            <span className="field-label">{t("payDate")} <i>*</i></span>
            <input type="date" value={f.date} max={today()} onChange={e => set({ date: e.target.value })} />
            {problem.date && <small className="problem">{problem.date}</small>}
          </label>
          <label className="field">
            <span className="field-label">{t("payMethod")}</span>
            <select value={f.method} onChange={e => set({ method: e.target.value })}>
              {PAY_METHODS.map(m => <option key={m} value={m}>{methodLabel(m, t)}</option>)}
            </select>
          </label>
        </div>
        <label className="field">
          <span className="field-label">{t("payReference")} <em>{t("optional")}</em></span>
          <input value={f.reference} maxLength={200} placeholder={t("payReferencePh")} onChange={e => set({ reference: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">{t("payNotes")} <em>{t("optional")}</em></span>
          <textarea rows="2" value={f.notes} maxLength={2000} onChange={e => set({ notes: e.target.value })} />
        </label>
        {payment && <p className="hint">{t("editPaymentHint")}</p>}
      </form>
      <ErrorNote error={act.error} />
    </Modal>
  );
}

/** "Remove this payment?" with an optional reason. The payment stays in the records as removed. */
export function RemovePayment({ payment, onClose, onDone }) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [reason, setReason] = useState("");
  return (
    <Confirm title={t("removePaymentTitle")} danger confirmLabel={t("removePayment")} onClose={onClose}
      onConfirm={async () => {
        await rpc("remove_expense_payment", { p_id: payment.payment_id, p_reason: reason.trim() || null });
        toast(t("toastPaymentRemoved", { amount: money(payment.amount_minor, locale) }));
        onDone?.();
      }}>
      <div className="confirm-box">
        <b>{money(payment.amount_minor, locale)}</b>
        <span>{fmtDate(String(payment.paid_on).slice(0, 10), locale)} · {methodLabel(payment.method, t)}{payment.reference ? ` · #${payment.reference}` : ""}</span>
        <span>{payment.number} · {payment.description}</span>
      </div>
      <p>{t("removePaymentMsg")}</p>
      <label className="field">
        <span className="field-label">{t("removeReason")} <em>{t("optional")}</em></span>
        <input value={reason} maxLength={500} placeholder={t("removeReasonPh")} onChange={e => setReason(e.target.value)} />
      </label>
    </Confirm>
  );
}

// ------------------------------------------------------------- a bill's payments (inside the expense drawer)

export function BillPayments({ bill, payments, onChanged }) {
  const { t, locale } = useI18n();
  const { can } = useApp();
  const [edit, setEdit] = useState(null);
  const [remove, setRemove] = useState(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const live = payments.filter(p => !p.voided_at);
  const removed = payments.filter(p => p.voided_at);
  const canFix = can("payment.void") && can("payment.record") && bill.status !== "voided";

  return (
    <section className="bill-payments">
      <div className="receipts-head">
        <h3>{t("paymentHistory")} <span className="count">{live.length}</span></h3>
        {removed.length > 0 && (
          <button className="text-btn" onClick={() => setShowRemoved(s => !s)}>{showRemoved ? t("hideRemoved") : t("showRemoved", { n: removed.length })}</button>
        )}
      </div>
      {live.length === 0 && !showRemoved ? <p className="muted">{t("noPaymentsYet")}</p> : (
        <ul className="pay-list">
          {live.map(p => (
            <li key={p.allocation_id}>
              <div className="pay-main">
                <b>{money(p.amount_minor, locale)}</b>
                <span>{fmtDate(String(p.paid_on).slice(0, 10), locale)} · {methodLabel(p.method, t)}{p.reference ? ` · #${p.reference}` : ""}</span>
                {p.notes && <small className="pre">{p.notes}</small>}
              </div>
              <div className="pay-side">
                <small>{big(p.remaining_after_minor) === 0n ? t("paidOffHere") : t("leftAfter", { amount: money(p.remaining_after_minor, locale) })}</small>
                {canFix && (
                  <span className="row-actions">
                    <button className="icon-btn" title={t("editPayment")} aria-label={t("editPayment")} onClick={() => setEdit(p)}><Pencil size={15} /></button>
                    <button className="icon-btn danger" title={t("removePayment")} aria-label={t("removePayment")} onClick={() => setRemove(p)}><Trash2 size={15} /></button>
                  </span>
                )}
              </div>
            </li>
          ))}
          {showRemoved && removed.map(p => (
            <li key={p.allocation_id} className="removed">
              <div className="pay-main">
                <b>{money(p.amount_minor, locale)}</b>
                <span>{fmtDate(String(p.paid_on).slice(0, 10), locale)} · {methodLabel(p.method, t)}{p.reference ? ` · #${p.reference}` : ""}</span>
              </div>
              <div className="pay-side">
                <small>{t("removedOn", { date: fmtDate(String(p.voided_at).slice(0, 10), locale) })}{p.void_reason ? ` — ${voidReason(p.void_reason, t)}` : ""}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      {edit && <PaymentForm bill={bill} payment={edit} onClose={() => setEdit(null)} onSaved={onChanged} />}
      {remove && <RemovePayment payment={remove} onClose={() => setRemove(null)} onDone={onChanged} />}
    </section>
  );
}

/** System reasons are stored in English; show them in the user's language. */
const voidReason = (r, t) =>
  r === "Edited" ? t("vr_edited") : /^Expense edited/.test(r) ? t("vr_expenseEdited") : r === "Expense deleted" ? t("vr_expenseDeleted") : r === "Removed" ? t("vr_removed") : r;

// ------------------------------------------------------------- Payments page

const SORTS = {
  newest: [["paid_on", false], ["created_at", false]],
  oldest: [["paid_on", true], ["created_at", true]],
  highest: [["amount_sort", false], ["paid_on", false]],
  lowest: [["amount_sort", true], ["paid_on", false]]
};
const EMPTY = { q: "", unit: "", vendor: "", method: "", pay: "", period: { kind: "all", value: "", from: "", to: "" }, sort: "newest", removed: false };

export function PaymentsPage({ params }) {
  const { t } = useI18n();
  const initial = useMemo(() => {
    const f = { ...EMPTY, period: { ...EMPTY.period } };
    for (const k of ["unit", "vendor", "method", "pay", "q"]) if (params.get(k)) f[k] = params.get(k);
    if (params.get("period")) f.period = { kind: params.get("period"), value: params.get("value") || "", from: params.get("from") || "", to: params.get("to") || "" };
    return f;
  }, [params]);
  return (
    <>
      <PageHeader title={t("paymentsTitle")} sub={t("paymentsSub")} />
      <PaymentList key={params.toString()} initial={initial} />
    </>
  );
}

/** Every payment toward a bill. Used on the Payments page and on a shop's page (fixedVendor). */
export function PaymentList({ initial = EMPTY, fixedVendor = null, title = null }) {
  const { t, locale } = useI18n();
  const { can, ref, version, changed, openExpense } = useApp();
  const [f, setF] = useState(initial);
  const [page, setPage] = useState(0);
  const [edit, setEdit] = useState(null);
  const [remove, setRemove] = useState(null);
  const q = useDebounced(f.q.trim(), 250);
  const vendor = fixedVendor || f.vendor;
  const range = periodRange(f.period);
  const set = patch => { setF(s => ({ ...s, ...patch })); setPage(0); };
  const PAGE = 50;

  const apply = qb => {
    qb = f.removed ? qb.not("voided_at", "is", null) : qb.is("voided_at", null);
    if (q) qb = qb.ilike("search_text", `%${q.toLowerCase()}%`);
    if (f.unit === "none") qb = qb.is("unit_id", null);
    else if (f.unit) qb = qb.eq("unit_id", f.unit);
    if (vendor) qb = qb.eq("vendor_id", vendor);
    if (f.method) qb = qb.eq("method", f.method);
    if (f.pay) qb = qb.eq("pay_status", f.pay);
    if (range.from) qb = qb.gte("paid_on", range.from);
    if (range.to) qb = qb.lte("paid_on", range.to);
    for (const [col, asc] of SORTS[f.sort]) qb = qb.order(col, { ascending: asc });
    return qb;
  };
  const key = [q, f.unit, vendor, f.method, f.pay, range.from, range.to, f.sort, f.removed, version];
  const list = useLoad(() => rows(apply(db("expense_payment_list").select("*", { count: "exact" })).range(page * PAGE, page * PAGE + PAGE - 1)), [...key, page]);
  const total = useLoad(async () => {
    const all = await allRows(() => apply(db("expense_payment_list").select("amount_sort")));
    return all.reduce((s, r) => s + big(r.amount_sort), 0n).toString();
  }, key);

  const data = list.data?.data || [];
  const count = list.data?.count ?? 0;
  const pages = Math.max(1, Math.ceil(count / PAGE));
  const units = useMemo(() => [...ref.units].sort(byUnitNumber), [ref.units]);
  const filtered = f.q.trim() || f.unit || (!fixedVendor && f.vendor) || f.method || f.pay || f.period.kind !== "all" || f.removed;
  const canFix = can("payment.void") && can("payment.record");

  return (
    <section className="card list-card">
      {title && <div className="card-head"><h2>{title}</h2></div>}
      <div className="toolbar">
        <div className="search-box">
          <Search size={17} />
          <input type="search" placeholder={t("searchPaymentsPh")} value={f.q} onChange={e => set({ q: e.target.value })} aria-label={t("search")} />
        </div>
        <select value={f.unit} onChange={e => set({ unit: e.target.value })} aria-label={t("truck")}>
          <option value="">{t("allTrucks")}</option>
          {units.map(u => <option key={u.id} value={u.id}>{t("truck")} {u.unit_number}</option>)}
          <option value="none">{t("noTruck")}</option>
        </select>
        {!fixedVendor && (
          <select value={f.vendor} onChange={e => set({ vendor: e.target.value })} aria-label={t("shop")}>
            <option value="">{t("allShops")}</option>
            {ref.vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        )}
        <select value={f.pay} onChange={e => set({ pay: e.target.value })} aria-label={t("billStatus")}>
          <option value="">{t("anyBillStatus")}</option>
          <option value="paid">{t("billNowPaid")}</option>
          <option value="partial">{t("billNowPartial")}</option>
          <option value="unpaid">{t("billNowUnpaid")}</option>
        </select>
        <select value={f.method} onChange={e => set({ method: e.target.value })} aria-label={t("payMethod")}>
          <option value="">{t("allMethods")}</option>
          {PAY_METHODS.map(m => <option key={m} value={m}>{methodLabel(m, t)}</option>)}
        </select>
        <PeriodPicker value={f.period} onChange={period => set({ period })} />
        <select value={f.sort} onChange={e => set({ sort: e.target.value })} aria-label={t("sort")}>
          {Object.keys(SORTS).map(k => <option key={k} value={k}>{t(`sort_${k}`)}</option>)}
        </select>
        <label className="check small"><input type="checkbox" checked={f.removed} onChange={e => set({ removed: e.target.checked })} /> <span>{t("removedPayments")}</span></label>
        {filtered && <button className="text-btn" onClick={() => { setF({ ...EMPTY, period: { ...EMPTY.period } }); setPage(0); }}><X size={14} /> {t("clearFilters")}</button>}
      </div>

      <div className="list-summary">
        <span>
          {list.loading && !list.data ? t("loading") : (
            <>
              <b>{count}</b> {count === 1 ? t("paymentOne") : t("paymentMany")}
              {total.data && <> · {f.removed ? t("removedTotal") : t("totalPaidLabel")} <b className="money">{money(total.data, locale)}</b></>}
              {f.period.kind !== "all" && <span className="muted"> · {periodLabel(f.period, t, locale)}</span>}
            </>
          )}
        </span>
      </div>

      <ErrorNote error={list.error || total.error} />

      {list.loading && !list.data ? <Skeleton /> : data.length === 0 ? (
        <Empty icon={Banknote} title={filtered ? t("noPaymentMatches") : t("noPaymentsAtAll")} />
      ) : (
        <div className="table-wrap">
          <table className="pay-table">
            <thead>
              <tr>
                <th>{t("payDate")}</th>
                <th>{t("truck")}</th>
                <th>{t("shop")}</th>
                <th>{t("bill")}</th>
                <th className="num">{t("billAmount")}</th>
                <th className="num">{t("paidThisTime")}</th>
                <th className="num">{f.removed ? t("removeReason") : t("leftAfterCol")}</th>
                <th>{t("payMethod")}</th>
                <th>{t("payReferenceShort")}</th>
                <th aria-label={t("actions")} />
              </tr>
            </thead>
            <tbody className={list.loading ? "dim" : ""}>
              {data.map(p => (
                <tr key={p.allocation_id} className={p.voided_at ? "removed" : ""} onClick={() => openExpense(p.expense_id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && openExpense(p.expense_id)}>
                  <td className="nowrap" data-label={t("payDate")}>{fmtDate(String(p.paid_on).slice(0, 10), locale)}</td>
                  <td data-label={t("truck")}>{p.unit_number ? <span className="truck-tag">{p.unit_number}</span> : <span className="muted">—</span>}</td>
                  <td data-label={t("shop")}>{p.vendor_name || <span className="muted">—</span>}</td>
                  <td className="c-bill" data-label={t("bill")}>
                    <span className="desc">{p.description}</span>
                    <small>{p.number} · {fmtDate(p.expense_date, locale)} <PayBadge status={p.pay_status} /></small>
                  </td>
                  <td className="num" data-label={t("billAmount")}>{money(p.bill_total_minor, locale)}</td>
                  <td className="num" data-label={t("paidThisTime")}><b>{money(p.amount_minor, locale)}</b></td>
                  <td className="num" data-label={f.removed ? t("removeReason") : t("leftAfterCol")}>
                    {p.voided_at ? <small>{voidReason(p.void_reason, t)}</small>
                      : big(p.remaining_after_minor) === 0n ? <span className="ok-text">{t("paidOff")}</span> : money(p.remaining_after_minor, locale)}
                  </td>
                  <td data-label={t("payMethod")}>{methodLabel(p.method, t)}</td>
                  <td data-label={t("payReferenceShort")}>{p.reference || <span className="muted">—</span>}</td>
                  <td className="c-actions" onClick={e => e.stopPropagation()}>
                    {!p.voided_at && canFix && (
                      <div className="row-actions">
                        <button className="icon-btn" title={t("editPayment")} aria-label={t("editPayment")} onClick={() => setEdit(p)}><Pencil size={15} /></button>
                        <button className="icon-btn danger" title={t("removePayment")} aria-label={t("removePayment")} onClick={() => setRemove(p)}><Trash2 size={15} /></button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="pager">
          <button className="btn secondary small" disabled={page === 0} onClick={() => setPage(p => p - 1)}>{t("prev")}</button>
          <span>{t("pageOf", { page: page + 1, pages })}</span>
          <button className="btn secondary small" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>{t("next")}</button>
        </div>
      )}
      {edit && (
        <PaymentForm bill={{ id: edit.expense_id, number: edit.number, description: edit.description, total_minor: edit.bill_total_minor, paid_minor: edit.bill_paid_minor }}
          payment={edit} onClose={() => setEdit(null)} onSaved={changed} />
      )}
      {remove && <RemovePayment payment={remove} onClose={() => setRemove(null)} onDone={changed} />}
    </section>
  );
}

