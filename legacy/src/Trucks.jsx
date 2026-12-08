import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Pencil, Plus, RotateCcw, Search, Trash2, Truck } from "lucide-react";
import { db, fmtDate, money, pct, rows, rpc, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Confirm, Empty, ErrorNote, Modal, PageHeader, Segmented, Skeleton, Stat, plain, useAction, useLoad, useToast } from "./ui.jsx";
import { ExpenseList } from "./Expenses.jsx";

const big = v => BigInt(v || 0);
const COLS = [
  ["unit_number", "truck"], ["week_minor", "thisWeek"], ["month_minor", "thisMonth"], ["year_minor", "thisYear"],
  ["all_minor", "allTime"], ["count", "expensesCol"], ["last_date", "lastExpense"]
];

/** Delete a truck (with a confirmation and an Undo), or bring a deleted one back. */
function useTruckDelete(onDeleted) {
  const { t, locale } = useI18n();
  const { changed } = useApp();
  const toast = useToast();
  const [u, setU] = useState(null);
  const restore = async x => {
    await rpc("restore_unit", { p_id: x.unit_id });
    changed();
    toast(t("toastTruckRestored", { truck: x.unit_number }));
  };
  const dialog = u && (
    <Confirm title={t("deleteTruckTitle", { truck: u.unit_number })} confirmLabel={t("deleteTruck")} danger onClose={() => setU(null)}
      onConfirm={async () => {
        await rpc("delete_unit", { p_id: u.unit_id });
        changed();
        onDeleted?.();
        toast(t("toastTruckDeleted", { truck: u.unit_number }), { action: { label: t("undo"), run: () => restore(u) } });
      }}>
      <p>{t(u.count ? "deleteTruckMsg" : "deleteTruckMsgNone", { truck: u.unit_number, count: u.count || 0, amount: money(u.all_minor || "0", locale) })}</p>
    </Confirm>
  );
  return { ask: setU, restore, dialog };
}

export function TrucksPage() {
  const { t, locale } = useI18n();
  const { can, version, go } = useApp();
  const dash = useLoad(() => rpc("expense_dashboard", { p_today: today() }), [version]);
  const [sort, setSort] = useState({ key: "unit_number", desc: false });
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState(null);
  const [showRetired, setShowRetired] = useState(false);
  const del = useTruckDelete();

  const list = useMemo(() => {
    let us = (dash.data?.units || []).filter(u => showRetired || u.status !== "retired" || big(u.all_minor) > 0n);
    if (q.trim()) us = us.filter(u => String(u.unit_number || "").toLowerCase().includes(q.trim().toLowerCase()));
    const { key, desc } = sort;
    const cmp = (a, b) => {
      if (key === "unit_number") return String(a.unit_number ?? "~").localeCompare(String(b.unit_number ?? "~"), undefined, { numeric: true });
      if (key === "last_date") return String(a.last_date || "").localeCompare(String(b.last_date || ""));
      if (key === "count") return a.count - b.count;
      const d = big(a[key]) - big(b[key]);
      return d > 0n ? 1 : d < 0n ? -1 : 0;
    };
    return [...us].sort((a, b) => (desc ? -cmp(a, b) : cmp(a, b)));
  }, [dash.data, sort, q, showRetired]);

  const fleetYear = (dash.data?.units || []).reduce((s, u) => s + big(u.year_minor), 0n);
  const fleetMonth = (dash.data?.units || []).reduce((s, u) => s + big(u.month_minor), 0n);
  const active = (dash.data?.units || []).filter(u => u.unit_id && !u.deleted && u.status !== "retired");
  const maxYear = list.reduce((m, u) => (big(u.year_minor) > m ? big(u.year_minor) : m), 0n);
  const avg = active.length ? (fleetYear / BigInt(active.length)).toString() : "0";
  const header = key => {
    const on = sort.key === key;
    return (
      <button className={on ? "th-sort on" : "th-sort"} onClick={() => setSort(s => ({ key, desc: s.key === key ? !s.desc : key !== "unit_number" }))}>
        {t(COLS.find(c => c[0] === key)[1])} {on && (sort.desc ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}
      </button>
    );
  };

  return (
    <>
      <PageHeader title={t("trucks")} sub={t("trucksSub")}>
        {can("unit.manage") && <button className="btn primary" onClick={() => setEdit({})}><Plus size={17} /> {t("addTruck")}</button>}
      </PageHeader>
      <ErrorNote error={dash.error} />
      <div className="stats three">
        <Stat label={t("fleetThisMonth")} value={dash.data ? money(fleetMonth.toString(), locale) : "…"} />
        <Stat label={t("fleetThisYear")} value={dash.data ? money(fleetYear.toString(), locale) : "…"} tone="accent" />
        <Stat label={t("avgPerTruck")} value={dash.data ? money(avg, locale) : "…"} sub={t("activeTrucks", { n: active.length })} />
      </div>
      <section className="card">
        <div className="toolbar">
          <div className="search-box narrow">
            <Search size={17} />
            <input type="search" placeholder={t("findTruck")} value={q} onChange={e => setQ(e.target.value)} aria-label={t("findTruck")} />
          </div>
          <label className="check small"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} /> <span>{t("showRetired")}</span></label>
          <span className="hint push">{t("clickTruckHint")}</span>
        </div>
        {!dash.data ? <Skeleton rows={8} /> : list.length === 0 ? <Empty icon={Truck} title={t("noTrucks")} /> : (
          <div className="table-wrap">
            <table className="truck-table">
              <thead>
                <tr>
                  <th>{header("unit_number")}</th>
                  <th className="num">{header("week_minor")}</th>
                  <th className="num">{header("month_minor")}</th>
                  <th className="num">{header("year_minor")}</th>
                  <th className="bar-col" aria-label={t("shareOfYear")} />
                  <th className="num">{header("all_minor")}</th>
                  <th className="num">{header("count")}</th>
                  <th>{header("last_date")}</th>
                  {can("unit.manage") && <th />}
                </tr>
              </thead>
              <tbody>
                {list.map(u => (
                  <tr key={u.unit_id || "none"} onClick={() => (u.unit_id ? go(`trucks/${u.unit_id}`) : go("expenses", { unit: "none" }))}>
                    <td data-label={t("truck")}>
                      {u.unit_id ? <span className="truck-tag lg">{u.unit_number}</span> : <span className="muted">{t("noTruck")}</span>}
                      {u.deleted ? <span className="badge red">{t("deleted")}</span> : u.status && u.status !== "active" && <span className="badge">{t(`us_${u.status}`)}</span>}
                    </td>
                    <td className="num" data-label={t("thisWeek")}>{big(u.week_minor) > 0n ? money(u.week_minor, locale) : <span className="muted">—</span>}</td>
                    <td className="num" data-label={t("thisMonth")}>{big(u.month_minor) > 0n ? money(u.month_minor, locale) : <span className="muted">—</span>}</td>
                    <td className="num" data-label={t("thisYear")}><b>{money(u.year_minor, locale)}</b></td>
                    <td className="bar-col"><span className="bar" title={`${pct(u.year_minor, fleetYear.toString())}% ${t("ofFleet")}`}><i style={{ width: `${maxYear > 0n ? pct(u.year_minor, maxYear.toString()) : 0}%` }} /></span></td>
                    <td className="num" data-label={t("allTime")}>{money(u.all_minor, locale)}</td>
                    <td className="num" data-label={t("expensesCol")}>{u.count}</td>
                    <td className="nowrap" data-label={t("lastExpense")}>{u.last_date ? fmtDate(u.last_date, locale) : <span className="muted">—</span>}</td>
                    {can("unit.manage") && (
                      <td className="c-actions" onClick={e => e.stopPropagation()}>
                        {u.unit_id && (
                          <div className="row-actions">
                            {u.deleted ? (
                              <button className="icon-btn" title={t("restore")} aria-label={`${t("restore")} ${u.unit_number}`} onClick={() => del.restore(u)}><RotateCcw /></button>
                            ) : (
                              <>
                                <button className="icon-btn" title={t("editTruck")} aria-label={`${t("edit")} ${u.unit_number}`} onClick={async () => setEdit((await rows(db("unit").select("*").eq("id", u.unit_id)))[0])}><Pencil /></button>
                                <button className="icon-btn danger" title={t("deleteTruck")} aria-label={`${t("delete")} ${u.unit_number}`} onClick={() => del.ask(u)}><Trash2 /></button>
                              </>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {edit && <TruckForm row={edit} onClose={() => setEdit(null)} />}
      {del.dialog}
    </>
  );
}

export function TruckDetail({ id }) {
  const { t, locale } = useI18n();
  const { can, version, go, addExpense } = useApp();
  const [edit, setEdit] = useState(null);
  const [catPeriod, setCatPeriod] = useState("year");
  const del = useTruckDelete(() => go("trucks"));
  const truck = useLoad(async () => (await rows(db("unit").select("*").eq("id", id)))[0], [id, version]);
  const dash = useLoad(() => rpc("expense_dashboard", { p_today: today() }), [version]);
  const y = today().slice(0, 4);
  const cats = useLoad(() => rpc("expense_report", { p_dim: "category", p_unit: id, p_from: catPeriod === "year" ? `${y}-01-01` : null, p_to: catPeriod === "year" ? `${y}-12-31` : null }), [id, catPeriod, version]);
  const u = dash.data?.units.find(x => x.unit_id === id);
  const fleetYear = (dash.data?.units || []).reduce((s, x) => s + big(x.year_minor), 0n);
  const catTotal = (cats.data || []).reduce((s, c) => s + big(c.total_minor), 0n).toString();
  const tr = truck.data;
  const details = tr && [tr.make, tr.model, tr.model_year].filter(Boolean).join(" ");
  const plate = tr && [tr.plate, tr.plate_state].filter(Boolean).join(" ");

  return (
    <>
      <PageHeader
        back={<button className="back-link" onClick={() => go("trucks")}><ArrowLeft size={16} /> {t("allTrucksBack")}</button>}
        title={tr ? `${t("truck")} ${tr.unit_number}` : t("loading")}
        sub={tr && [details, plate && `${t("plate")} ${plate}`, tr.vin && `VIN ${tr.vin}`, tr.status !== "active" && t(`us_${tr.status}`), tr.deleted_at && t("deleted")].filter(Boolean).join(" · ")}>
        {can("unit.manage") && tr && !tr.deleted_at && <button className="btn ghost-danger" onClick={() => del.ask({ unit_id: id, unit_number: tr.unit_number, count: u?.count, all_minor: u?.all_minor })}><Trash2 size={16} /> {t("deleteTruck")}</button>}
        {can("unit.manage") && tr && tr.deleted_at && <button className="btn" onClick={() => del.restore({ unit_id: id, unit_number: tr.unit_number })}><RotateCcw size={16} /> {t("restore")}</button>}
        {can("unit.manage") && tr && !tr.deleted_at && <button className="btn secondary" onClick={() => setEdit(tr)}><Pencil size={16} /> {t("editTruck")}</button>}
        {can("expense.create") && <button className="btn primary" onClick={() => addExpense({ unit_id: id })}><Plus size={18} /> {t("addExpense")}</button>}
      </PageHeader>
      <ErrorNote error={truck.error || dash.error || cats.error} />
      <div className="stats">
        <Stat label={t("thisMonth")} value={u ? money(u.month_minor, locale) : "…"} sub={u && `${t("thisWeek")}: ${money(u.week_minor, locale)}`} />
        <Stat label={t("thisYear")} value={u ? money(u.year_minor, locale) : "…"} tone="accent"
          sub={u && `${u.year_count} ${u.year_count === 1 ? t("expenseOne") : t("expenseMany")} · ${pct(u.year_minor, fleetYear.toString())}% ${t("ofFleet")}`} />
        <Stat label={t("totalExpenses")} value={u ? money(u.all_minor, locale) : "…"} sub={u && `${t("allTime")} · ${u.count} ${u.count === 1 ? t("expenseOne") : t("expenseMany")}`} />
        <Stat label={t("lastExpense")} value={u?.last_date ? fmtDate(u.last_date, locale) : "—"} />
      </div>

      <section className="card">
        <div className="card-head">
          <h2>{t("whereMoneyWent")}</h2>
          <Segmented value={catPeriod} onChange={setCatPeriod} items={[["year", t("thisYear")], ["all", t("allTime")]]} />
        </div>
        {!cats.data ? <Skeleton rows={3} /> : cats.data.length === 0 ? <p className="muted pad">{t("nothingYet")}</p> : (
          <div className="cat-bars">
            {cats.data.map(c => (
              <div key={c.key} className="cat-bar">
                <span>{locale === "ar" && t(`cat_${c.key}`) !== `cat_${c.key}` ? t(`cat_${c.key}`) : c.label}</span>
                <span className="bar"><i style={{ width: `${pct(c.total_minor, catTotal)}%` }} /></span>
                <b>{money(c.total_minor, locale)}</b>
              </div>
            ))}
          </div>
        )}
      </section>

      <ExpenseList key={id} fixedUnit={id} title={t("repairHistory")} />
      {edit && <TruckForm row={edit} onClose={() => setEdit(null)} />}
      {del.dialog}
    </>
  );
}

export function TruckForm({ row, onClose }) {
  const { t } = useI18n();
  const { changed } = useApp();
  const toast = useToast();
  const fields = ["unit_number", "plate", "plate_state", "vin", "make", "model", "model_year", ...(row.id ? ["status"] : [])];
  const [f, setF] = useState(() => Object.fromEntries(fields.map(k => [k, row[k] ?? (k === "status" ? "active" : "")])));
  const act = useAction();
  async function save(e) {
    e.preventDefault();
    // strings throughout; the server turns "" into "empty"
    const p = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, String(v ?? "").trim()]));
    if (p.model_year && !/^\d{4}$/.test(p.model_year)) return act.setError(plain(t("v_year")));
    if (await act.run(() => rpc(row.id ? "update_unit" : "register_unit", row.id ? { p_id: row.id, p } : { p }))) {
      changed();
      toast(row.id ? t("toastTruckSaved") : t("toastTruckAdded", { truck: f.unit_number.trim() }));
      onClose();
    }
  }
  return (
    <Modal title={row.id ? `${t("editTruck")} ${row.unit_number}` : t("addTruck")} onClose={onClose}
      footer={<><button type="button" className="btn secondary" onClick={onClose}>{t("cancel")}</button><button form="truck-form" className="btn primary" disabled={act.busy}>{act.busy ? t("saving") : t("save")}</button></>}>
      <form id="truck-form" onSubmit={save} className="grid-2">
        {fields.map(k => (
          <label key={k} className="field">
            <span className="field-label">{t(`f_${k}`)}{k === "unit_number" && <i> *</i>}</span>
            {k === "status" ? (
              <select value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })}>
                {["active", "out_of_service", "retired"].map(o => <option key={o} value={o}>{t(`us_${o}`)}</option>)}
              </select>
            ) : (
              <input value={f[k]} required={k === "unit_number"} autoFocus={k === "unit_number"} inputMode={k === "model_year" ? "numeric" : undefined}
                onChange={e => setF({ ...f, [k]: e.target.value })} />
            )}
          </label>
        ))}
      </form>
      <ErrorNote error={act.error} />
    </Modal>
  );
}
