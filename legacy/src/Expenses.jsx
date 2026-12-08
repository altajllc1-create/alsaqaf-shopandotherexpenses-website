import React, { useMemo, useState } from "react";
import { ArrowLeft, Banknote, FileSpreadsheet, FileText, Paperclip, Pencil, Plus, ReceiptText, RotateCcw, Search, StickyNote, Trash2, X } from "lucide-react";
import { addDays, allRows, byUnitNumber, db, fmtDate, money, periodLabel, periodRange, rows, rpc, today, yearsBack } from "./lib.js";
import { makeT, useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Empty, ErrorNote, PageHeader, Skeleton, useAction, useDebounced, useLoad, useToast } from "./ui.jsx";
import { canEdit, catText, useDeleteExpense } from "./ExpenseDetail.jsx";
import { DueText, PayBadge, PaymentForm } from "./Payments.jsx";

const PAGE = 50;
export const PERIODS = ["all", "week", "lastWeek", "month", "lastMonth", "year", "lastYear", "pickMonth", "pickYear", "custom"];
const SORTS = {
  newest: [["expense_date", false], ["number", false]],
  oldest: [["expense_date", true], ["number", true]],
  highest: [["total_sort", false], ["expense_date", false]],
  lowest: [["total_sort", true], ["expense_date", false]],
  owedMost: [["open_sort", false], ["expense_date", true]],
  dueSoonest: [["due_date", true, true], ["expense_date", true]]
};
/** Payment filters (same meaning as api.expense_list_summary p_pay and the Dashboard cards). */
export const PAY_FILTERS = ["unpaid", "partial", "paid", "overdue", "due_soon", "no_receipt"];

/** Period picker: a preset select plus a month / year / date-range input when needed. */
export function PeriodPicker({ value, onChange, allowAll = true }) {
  const { t } = useI18n();
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return (
    <div className="period-picker">
      <select value={value.kind} aria-label={t("period")}
        onChange={e => {
          const kind = e.target.value;
          onChange({ kind, value: kind === "pickMonth" ? (value.kind === "pickMonth" ? value.value : thisMonth) : kind === "pickYear" ? String(now.getFullYear()) : "", from: value.from || "", to: value.to || "" });
        }}>
        {PERIODS.filter(k => allowAll || k !== "all").map(k => <option key={k} value={k}>{t(`p_${k}`)}</option>)}
      </select>
      {value.kind === "pickMonth" && (
        <input type="month" value={value.value} max={thisMonth} onChange={e => onChange({ ...value, value: e.target.value })} aria-label={t("p_pickMonth")} />
      )}
      {value.kind === "pickYear" && (
        <select value={value.value} onChange={e => onChange({ ...value, value: e.target.value })} aria-label={t("p_pickYear")}>
          {yearsBack(10).map(y => <option key={y} value={y}>{y}</option>)}
        </select>
      )}
      {value.kind === "custom" && (
        <span className="range">
          <input type="date" value={value.from} onChange={e => onChange({ ...value, from: e.target.value })} aria-label={t("fromDate")} />
          <span>–</span>
          <input type="date" value={value.to} onChange={e => onChange({ ...value, to: e.target.value })} aria-label={t("toDate")} />
        </span>
      )}
    </div>
  );
}

export const EMPTY_FILTERS = { q: "", unit: "", vendor: "", pay: "", period: { kind: "all", value: "", from: "", to: "" }, sort: "newest" };

/** Filters from a route like #/expenses?period=month&unit=… */
export function filtersFromParams(params) {
  const f = { ...EMPTY_FILTERS, period: { ...EMPTY_FILTERS.period } };
  if (params.get("unit")) f.unit = params.get("unit");
  if (params.get("vendor")) f.vendor = params.get("vendor");
  if (params.get("q")) f.q = params.get("q");
  if (PAY_FILTERS.includes(params.get("pay"))) f.pay = params.get("pay");
  if (SORTS[params.get("sort")]) f.sort = params.get("sort");
  const p = params.get("period");
  if (p && PERIODS.includes(p)) f.period = { kind: p, value: params.get("value") || "", from: params.get("from") || "", to: params.get("to") || "" };
  return f;
}

export function ExpensesPage({ params }) {
  const { t } = useI18n();
  const { can, addExpense } = useApp();
  const initial = useMemo(() => filtersFromParams(params), [params]);
  const [deleted, setDeleted] = useState(false);
  const pay = initial.pay;
  return (
    <>
      <PageHeader title={deleted ? t("deletedExpenses") : pay ? t(`title_${pay}`) : t("expenses")} sub={deleted ? t("deletedHint") : pay ? t(`titleSub_${pay}`) : t("expensesSub")}
        back={deleted && <button className="back-link" onClick={() => setDeleted(false)}><ArrowLeft size={16} /> {t("backToExpenses")}</button>}>
        {!deleted && can("expense.create") && <button className="btn primary hide-phone" onClick={() => addExpense()}><Plus size={18} /> {t("addExpense")}</button>}
      </PageHeader>
      <ExpenseList key={`${deleted}-${params.toString()}`} initial={initial} deleted={deleted} />
      {!deleted && can("expense.void") && (
        <p className="page-foot"><button className="text-btn" onClick={() => setDeleted(true)}><Trash2 size={14} /> {t("viewDeleted")}</button></p>
      )}
    </>
  );
}

/**
 * The searchable, filterable expense table. Used on the Expenses page and on each truck's page (fixedUnit).
 */
export function ExpenseList({ initial = EMPTY_FILTERS, fixedUnit = null, fixedVendor = null, deleted = false, title = null }) {
  const { t, locale } = useI18n();
  const { can, ref, version, changed, openExpense, editExpense } = useApp();
  const toast = useToast();
  const del = useDeleteExpense();
  const act = useAction();
  const [f, setF] = useState(initial);
  const [page, setPage] = useState(0);
  const [paying, setPaying] = useState(null);
  const q = useDebounced(f.q.trim(), 250);
  const unit = fixedUnit || f.unit;
  const vendor = fixedVendor || f.vendor;
  const now = today();
  const range = periodRange(f.period);
  const set = patch => { setF(s => ({ ...s, ...patch })); setPage(0); };

  const applyFilters = qb => {
    qb = deleted ? qb.eq("status", "voided") : qb.not("status", "in", "(voided,draft,submitted,rejected)");
    if (q) qb = qb.ilike("search_text", `%${q.toLowerCase()}%`);
    if (unit === "none") qb = qb.is("unit_id", null);
    else if (unit) qb = qb.eq("unit_id", unit);
    if (vendor) qb = qb.eq("vendor_id", vendor);
    if (range.from) qb = qb.gte("expense_date", range.from);
    if (range.to) qb = qb.lte("expense_date", range.to);
    if (!deleted && f.pay) {
      if (f.pay === "paid") qb = qb.eq("status", "paid");
      else if (f.pay === "partial") qb = qb.eq("status", "partially_paid");
      else if (f.pay === "no_receipt") qb = qb.eq("attachment_count", 0);
      else {
        qb = qb.in("status", ["approved", "partially_paid"]);
        if (f.pay === "overdue") qb = qb.lt("due_date", now);
        if (f.pay === "due_soon") qb = qb.gte("due_date", now).lte("due_date", addDays(now, 7));
      }
    }
    for (const [col, asc, nullsLast] of SORTS[f.sort]) qb = qb.order(col, { ascending: asc, ...(nullsLast ? { nullsFirst: false } : {}) });
    return qb;
  };
  const key = [q, unit, vendor, f.pay, range.from, range.to, f.sort, deleted, version];
  const list = useLoad(() => rows(applyFilters(db("expense_list").select("*", { count: "exact" })).range(page * PAGE, page * PAGE + PAGE - 1)), [...key, page]);
  const totals = useLoad(async () => {
    if (deleted) return null;
    return rpc("expense_list_summary", {
      p_q: q || null, p_unit: unit && unit !== "none" ? unit : null, p_vendor: vendor || null, p_from: range.from || null, p_to: range.to || null,
      p_pay: f.pay || null, p_today: now, p_no_truck: unit === "none"
    });
  }, key);

  const data = list.data?.data || [];
  const count = list.data?.count ?? 0;
  const pages = Math.max(1, Math.ceil(count / PAGE));
  const filtered = f.q.trim() || (!fixedUnit && f.unit) || (!fixedVendor && f.vendor) || f.pay || f.period.kind !== "all";
  const units = useMemo(() => [...ref.units].sort(byUnitNumber), [ref.units]);
  const sm = totals.data;

  async function exportAs(kind) {
    const ok = await act.run(async () => {
      const te = makeT("en"); // exports are written in English
      const all = await allRows(() => applyFilters(db("expense_list").select("*")));
      const truck = unit && unit !== "none" ? units.find(u => u.id === unit)?.unit_number : null;
      const shop = vendor ? ref.vendors.find(v => v.id === vendor)?.name : null;
      const filters = [
        periodLabel(f.period, te, "en"),
        truck ? `${te("truck")} ${truck}` : unit === "none" ? te("noTruck") : te("allTrucks"),
        shop ? `${te("shop")}: ${shop}` : null,
        q ? `${te("search")}: "${q}"` : null,
        f.pay ? te(`pf_${f.pay}`) : null
      ].filter(Boolean).join(" · ");
      const { exportExpenseList } = await import("./exports.js");
      await exportExpenseList(kind, { rows: all, filters, title: truck ? `${te("truck")} ${truck} — ${te("expenses")}` : te("expenses") });
      return true;
    });
    if (ok) toast(t("toastExported"));
  }

  return (
    <section className="card list-card">
      {title && <div className="card-head"><h2>{title}</h2></div>}
      <div className="toolbar">
        <div className="search-box">
          <Search size={17} />
          <input type="search" placeholder={t("searchPh")} value={f.q} onChange={e => set({ q: e.target.value })} aria-label={t("search")} />
        </div>
        {!fixedUnit && (
          <select value={f.unit} onChange={e => set({ unit: e.target.value })} aria-label={t("truck")}>
            <option value="">{t("allTrucks")}</option>
            {units.map(u => <option key={u.id} value={u.id}>{t("truck")} {u.unit_number}</option>)}
            <option value="none">{t("noTruck")}</option>
          </select>
        )}
        {!fixedVendor && (
          <select value={f.vendor} onChange={e => set({ vendor: e.target.value })} aria-label={t("shop")}>
            <option value="">{t("allShops")}</option>
            {ref.vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        )}
        {!deleted && (
          <select value={f.pay} onChange={e => set({ pay: e.target.value })} aria-label={t("paymentStatus")} className={f.pay ? "on" : ""}>
            <option value="">{t("pf_all")}</option>
            {PAY_FILTERS.map(k => <option key={k} value={k}>{t(`pf_${k}`)}</option>)}
          </select>
        )}
        <PeriodPicker value={f.period} onChange={period => set({ period })} />
        <select value={f.sort} onChange={e => set({ sort: e.target.value })} aria-label={t("sort")}>
          {Object.keys(SORTS).map(k => <option key={k} value={k}>{t(`sort_${k}`)}</option>)}
        </select>
        {filtered && <button className="text-btn" onClick={() => { setF({ ...EMPTY_FILTERS, period: { ...EMPTY_FILTERS.period } }); setPage(0); }}><X size={14} /> {t("clearFilters")}</button>}
      </div>

      <div className="list-summary">
        <span>
          {list.loading && !list.data ? t("loading") : (
            <>
              <b>{count}</b> {count === 1 ? t("expenseOne") : t("expenseMany")}
              {sm && <>
                {" · "}{t("billsTotal")} <b className="money">{money(sm.total_minor, locale)}</b>
                {" · "}{t("paidLabel")} <b className="money paid">{money(sm.paid_minor, locale)}</b>
                {" · "}{t("owedLabel")} <b className={BigInt(sm.open_minor) > 0n ? "money owed" : "money"}>{money(sm.open_minor, locale)}</b>
              </>}
              {f.period.kind !== "all" && <span className="muted"> · {periodLabel(f.period, t, locale)}</span>}
            </>
          )}
        </span>
        {!deleted && (
          <span className="export-btns">
            <button className="btn secondary small" disabled={act.busy || !count} onClick={() => exportAs("xlsx")}><FileSpreadsheet size={15} /> {t("excel")}</button>
            <button className="btn secondary small" disabled={act.busy || !count} onClick={() => exportAs("pdf")}><FileText size={15} /> {t("pdf")}</button>
          </span>
        )}
      </div>

      <ErrorNote error={list.error || totals.error || act.error} />

      {list.loading && !list.data ? <Skeleton /> : data.length === 0 ? (
        <Empty icon={ReceiptText} title={deleted ? t("noDeleted") : filtered ? t("noMatches") : t("noExpensesYet")}>
          {filtered && <button className="text-btn" onClick={() => setF({ ...EMPTY_FILTERS, period: { ...EMPTY_FILTERS.period } })}>{t("clearFilters")}</button>}
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="expense-table">
            <thead>
              <tr>
                <th>{t("date")}</th>
                {!fixedUnit && <th>{t("truck")}</th>}
                {!fixedVendor && <th>{t("shop")}</th>}
                <th>{t("description")}</th>
                {!deleted && <th>{t("status")}</th>}
                <th className="center">{t("receiptShort")}</th>
                <th className="num">{t("billAmount")}</th>
                {!deleted && <th className="num c-paid">{t("paidCol")}</th>}
                {!deleted && <th className="num c-open">{t("remainingCol")}</th>}
                <th aria-label={t("actions")} />
              </tr>
            </thead>
            <tbody className={list.loading ? "dim" : ""}>
              {data.map(x => (
                <tr key={x.id} onClick={() => openExpense(x.id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && openExpense(x.id)}>
                  <td className="c-date nowrap">{fmtDate(x.expense_date, locale)}</td>
                  {!fixedUnit && <td className="c-truck">{x.unit_number ? <span className="truck-tag">{x.unit_number}</span> : <span className="muted">—</span>}</td>}
                  {!fixedVendor && <td className="c-shop">{x.vendor_name || <span className="muted">—</span>}</td>}
                  <td className="c-desc">
                    <span className="desc">{x.description}</span>
                    <small>
                      {catText(x.category_names)}
                      {x.notes && <span className="note-flag" title={x.notes}><StickyNote size={12} /> {t("hasNotes")}</span>}
                    </small>
                  </td>
                  {!deleted && (
                    <td className="c-status">
                      <PayBadge status={x.pay_status} />
                      <DueText due={x.due_date} open={x.open_minor} />
                    </td>
                  )}
                  <td className="c-receipt center">{x.attachment_count > 0 ? <span className="clip" title={t("receipts")}><Paperclip size={15} />{x.attachment_count > 1 && x.attachment_count}</span> : <span className="muted">—</span>}</td>
                  <td className="c-amount num">
                    <b>{money(x.total_minor, locale)}</b>
                    {!deleted && BigInt(x.open_minor) > 0n && <small className="open-line">{t("owesShort", { amount: money(x.open_minor, locale) })}</small>}
                  </td>
                  {!deleted && <td className="num c-paid">{BigInt(x.paid_minor) > 0n ? money(x.paid_minor, locale) : <span className="muted">—</span>}</td>}
                  {!deleted && <td className="num c-open">{BigInt(x.open_minor) > 0n ? <b className="owed">{money(x.open_minor, locale)}</b> : <span className="ok-text">{t("paidOff")}</span>}</td>}
                  <td className="c-actions" onClick={e => e.stopPropagation()}>
                    <div className="row-actions">
                      {deleted ? (
                        can("expense.void") && <button className="btn secondary small" disabled={act.busy}
                          onClick={async () => { if (await act.run(() => rpc("restore_expense", { p_id: x.id }))) { changed(); toast(t("toastRestored")); } }}>
                          <RotateCcw size={14} /> {t("restore")}
                        </button>
                      ) : (
                        <>
                          {can("payment.record") && BigInt(x.open_minor) > 0n && ["approved", "partially_paid"].includes(x.status) && (
                            <button className="icon-btn pay" title={t("recordPayment")} aria-label={`${t("recordPayment")} ${x.number}`} onClick={() => setPaying(x)}><Banknote size={16} /></button>
                          )}
                          {canEdit(x, can) && <button className="icon-btn" title={t("edit")} aria-label={`${t("edit")} ${x.number}`} onClick={() => editExpense(x)}><Pencil size={16} /></button>}
                          {can("expense.void") && <button className="icon-btn danger" title={t("delete")} aria-label={`${t("delete")} ${x.number}`} onClick={() => del.ask(x)}><Trash2 size={16} /></button>}
                        </>
                      )}
                    </div>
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
      {del.dialog}
      {paying && <PaymentForm bill={paying} onClose={() => setPaying(null)} onSaved={changed} />}
    </section>
  );
}

