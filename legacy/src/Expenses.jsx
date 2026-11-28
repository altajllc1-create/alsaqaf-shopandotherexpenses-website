import React, { useEffect, useMemo, useState } from "react";
import { Download, Paperclip, Pencil, Plus, RotateCcw, Search, Trash2, X } from "lucide-react";
import { centsToInput, db, downloadCsv, localDate, money, newKey, rows, rpc, supabase, toCents, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { ErrorNote, Modal, PageHeader, Tabs, useAction, useLoad } from "./ui.jsx";

const PAGE = 50;

/** Trucks, shops and expense types used by the form and the filters. */
export function useRefData(deps = []) {
  return useLoad(async () => {
    const [categories, units, vendors] = await Promise.all([
      rows(db("expense_category").select("id,key,group,name_en,name_ar,is_active").order("group").order("name_en")),
      rows(db("unit").select("id,unit_number,status").order("unit_number")),
      rows(db("vendor").select("id,name,is_active").order("name"))
    ]);
    return { categories, units, vendors };
  }, deps);
}

// Quick date ranges for the date filter.
function presetRange(key) {
  const d = new Date();
  const y = d.getFullYear(), m = d.getMonth();
  const iso = (yy, mm, dd) => localDate(new Date(yy, mm, dd));
  switch (key) {
    case "thisMonth": return { from: iso(y, m, 1), to: iso(y, m + 1, 0) };
    case "lastMonth": return { from: iso(y, m - 1, 1), to: iso(y, m, 0) };
    case "thisYear": return { from: `${y}-01-01`, to: `${y}-12-31` };
    case "lastYear": return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    default: return { from: "", to: "" };
  }
}

const EMPTY = { q: "", unit: "", vendor: "", range: "", from: "", to: "", paid: "" };

export function Expenses({ ctx, can }) {
  const { t, locale } = useI18n();
  const [f, setF] = useState(EMPTY);
  const [query, setQuery] = useState("");
  const [view, setView] = useState("list"); // list | months | deleted
  const [page, setPage] = useState(0);
  const [form, setForm] = useState(null); // {} for new, row for edit
  const [deleting, setDeleting] = useState(null);
  const [tick, setTick] = useState(0);
  const ref = useRefData([tick]);
  const act = useAction();
  const set = patch => { setF(s => ({ ...s, ...patch })); setPage(0); };

  useEffect(() => {
    const h = setTimeout(() => { setQuery(f.q.trim()); setPage(0); }, 250);
    return () => clearTimeout(h);
  }, [f.q]);

  const deleted = view === "deleted";
  const filters = [query, f.unit, f.vendor, f.from, f.to, f.paid, deleted];
  const applyFilters = qb => {
    qb = deleted ? qb.eq("status", "voided") : qb.neq("status", "voided");
    if (query) qb = qb.ilike("search_text", `%${query.toLowerCase()}%`);
    if (f.unit) qb = qb.eq("unit_id", f.unit);
    if (f.vendor) qb = qb.eq("vendor_id", f.vendor);
    if (f.from) qb = qb.gte("expense_date", f.from);
    if (f.to) qb = qb.lte("expense_date", f.to);
    if (f.paid === "paid") qb = qb.eq("status", "paid");
    if (f.paid === "unpaid") qb = qb.neq("status", "paid");
    return qb.order("expense_date", { ascending: false }).order("number", { ascending: false });
  };
  const list = useLoad(async () => {
    if (view === "months") return { data: [], count: 0 };
    return rows(applyFilters(db("expense_list").select("*", { count: "exact" })).range(page * PAGE, page * PAGE + PAGE - 1));
  }, [...filters, page, view, tick]);
  const totals = useLoad(() => rpc("expense_totals", {
    p_q: query || null, p_unit: f.unit || null, p_vendor: f.vendor || null, p_from: f.from || null, p_to: f.to || null,
    p_paid: f.paid === "paid" ? true : f.paid === "unpaid" ? false : null
  }), [...filters, tick]);

  const refresh = () => setTick(x => x + 1);
  const pages = Math.max(1, Math.ceil((list.data?.count || 0) / PAGE));
  const filtered = JSON.stringify({ ...f, q: f.q.trim() }) !== JSON.stringify(EMPTY);
  const units = ref.data?.units || [];
  const vendors = ref.data?.vendors || [];
  const catName = names => (names || "").split(", ").filter(n => !/uncategori[sz]ed/i.test(n)).join(", ");
  const tot = totals.data || {};

  async function exportCsv() {
    await act.run(async () => {
      const all = [];
      for (let from = 0; ; from += 1000) {
        const chunk = await rows(applyFilters(db("expense_list").select("*")).range(from, from + 999));
        all.push(...chunk);
        if (chunk.length < 1000) break;
      }
      downloadCsv(`truck-expenses-${today()}.csv`,
        [t("date"), t("number"), t("unit"), t("vendor"), t("category"), t("description"), t("amount"), t("paidCol")],
        all.map(x => [x.expense_date, x.number, x.unit_number || "", x.vendor_name || "", x.category_names || "", x.description,
          centsToInput(x.total_minor), x.status === "paid" ? t("paid") : t("notPaid")]));
    });
  }
  function exportMonths() {
    downloadCsv(`monthly-totals-${today()}.csv`, [t("month"), t("expenseCount"), t("total")],
      (tot.months || []).map(m => [m.month, m.count, centsToInput(m.total_minor)]));
  }
  async function togglePaid(x) {
    if (await act.run(() => rpc("set_expense_paid", { p_id: x.id, p_paid: x.status !== "paid" }))) refresh();
  }
  async function restore(x) {
    if (await act.run(() => rpc("restore_expense", { p_id: x.id }))) refresh();
  }
  const monthLabel = m => new Date(`${m}-15T12:00:00`).toLocaleDateString(locale === "ar" ? "ar" : "en-US", { month: "long", year: "numeric" });

  return (
    <>
      <PageHeader title={t("expenses")} sub={t("expensesSub")}>
        <button className="secondary strong" onClick={view === "months" ? exportMonths : exportCsv} disabled={act.busy}>
          <Download size={15} /> {t("exportCsv")}
        </button>
        {can("expense.create") && (
          <button className="primary" onClick={() => setForm({})}><Plus size={16} /> {t("addExpense")}</button>
        )}
      </PageHeader>

      {!deleted && (
        <div className="summary-strip">
          <div><small>{filtered ? t("totalFiltered") : t("totalExpenses")}</small><b>{money(tot.total_minor, locale)}</b><span>{tot.count ?? 0} {t("expenseCount").toLowerCase()}</span></div>
          <div><small>{t("notPaid")}</small><b className={Number(tot.unpaid_minor) > 0 ? "red" : ""}>{money(tot.unpaid_minor, locale)}</b></div>
          <div><small>{t("thisMonthTotal")}</small><b>{money((tot.months || []).find(m => m.month === today().slice(0, 7))?.total_minor || 0, locale)}</b></div>
        </div>
      )}

      <section className="panel">
        <Tabs value={view} onChange={v => { setView(v); setPage(0); }}
          items={[["list", t("allExpenses")], ["months", t("monthlyTotals")], ["deleted", t("deletedExpenses")]]} />

        <div className="filters">
          <div className="search">
            <Search size={16} />
            <input placeholder={t("search")} value={f.q} onChange={e => set({ q: e.target.value })} aria-label={t("search")} />
          </div>
          <select value={f.unit} onChange={e => set({ unit: e.target.value })} aria-label={t("unit")}>
            <option value="">{t("allTrucks")}</option>
            {units.map(u => <option key={u.id} value={u.id}>{u.unit_number}</option>)}
          </select>
          <select value={f.vendor} onChange={e => set({ vendor: e.target.value })} aria-label={t("vendor")}>
            <option value="">{t("allShops")}</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          <select value={f.range} aria-label={t("date")}
            onChange={e => { const r = e.target.value; set({ range: r, ...(r === "custom" ? {} : presetRange(r)) }); }}>
            <option value="">{t("anyDate")}</option>
            {["thisMonth", "lastMonth", "thisYear", "lastYear", "custom"].map(k => <option key={k} value={k}>{t(k)}</option>)}
          </select>
          {f.range === "custom" && (
            <>
              <input type="date" value={f.from} onChange={e => set({ from: e.target.value })} aria-label={t("fromDate")} />
              <input type="date" value={f.to} onChange={e => set({ to: e.target.value })} aria-label={t("toDate")} />
            </>
          )}
          {!deleted && (
            <select value={f.paid} onChange={e => set({ paid: e.target.value })} aria-label={t("paidCol")}>
              <option value="">{t("paidAndNot")}</option>
              <option value="paid">{t("paid")}</option>
              <option value="unpaid">{t("notPaid")}</option>
            </select>
          )}
          {filtered && <button className="text-link" onClick={() => { setF(EMPTY); setPage(0); }}><X size={13} /> {t("clearFilters")}</button>}
        </div>

        <ErrorNote error={list.error || totals.error || act.error} />

        {view === "months" ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t("month")}</th><th className="num">{t("expenseCount")}</th><th className="num">{t("total")}</th></tr></thead>
              <tbody>
                {(tot.months || []).map(m => (
                  <tr key={m.month} className="clickable" onClick={() => {
                    const [y, mm] = m.month.split("-").map(Number);
                    set({ range: "custom", from: localDate(new Date(y, mm - 1, 1)), to: localDate(new Date(y, mm, 0)) });
                    setView("list");
                  }}>
                    <td><b>{monthLabel(m.month)}</b></td><td className="num">{m.count}</td><td className="num"><b>{money(m.total_minor, locale)}</b></td>
                  </tr>
                ))}
                {(tot.months || []).length > 0 && (
                  <tr className="total-row"><td><b>{t("total")}</b></td><td className="num">{tot.count}</td><td className="num"><b>{money(tot.total_minor, locale)}</b></td></tr>
                )}
              </tbody>
            </table>
            {!totals.loading && !(tot.months || []).length && <div className="empty">{t("noExpenses")}</div>}
            {(tot.months || []).length > 0 && <p className="hint pad">{t("monthHint")}</p>}
          </div>
        ) : (
          <>
            {deleted && <p className="hint pad">{t("deletedHint")}</p>}
            <div className="table-wrap">
              <table className="expense-table">
                <thead>
                  <tr>
                    <th>{t("date")}</th><th>{t("unit")}</th><th>{t("vendor")}</th><th>{t("description")}</th>
                    <th className="num">{t("amount")}</th><th>{t("paidCol")}</th><th aria-label={t("actions")}></th>
                  </tr>
                </thead>
                <tbody>
                  {(list.data?.data || []).map(x => {
                    const editable = !deleted && (["draft", "rejected"].includes(x.status) ? can("expense.create") : can("expense.void"));
                    return (
                      <tr key={x.id} className={editable ? "clickable" : ""} onClick={() => editable && setForm(x)}>
                        <td className="nowrap">{x.expense_date}<small className="sub mono">{x.number}</small></td>
                        <td><b>{x.unit_number || "—"}</b></td>
                        <td>{x.vendor_name || "—"}</td>
                        <td>
                          {x.description}
                          {x.attachment_count > 0 && <Paperclip size={12} className="inline-icon" aria-label={t("receipts")} />}
                          {catName(x.category_names) && <small className="sub">{catName(x.category_names)}</small>}
                        </td>
                        <td className="num"><b>{money(x.total_minor, locale)}</b></td>
                        <td onClick={e => e.stopPropagation()}>
                          {deleted ? <span className="status st-voided">{t("deleted")}</span>
                            : ["draft", "submitted", "rejected"].includes(x.status) ? <span className="status st-draft">{t("notSaved")}</span>
                            : can("payment.record") ? (
                              <button className={`paid-toggle ${x.status === "paid" ? "on" : ""}`} disabled={act.busy} onClick={() => togglePaid(x)}
                                title={x.status === "paid" ? t("markNotPaid") : t("markPaid")}>
                                {x.status === "paid" ? t("paid") : t("notPaid")}
                              </button>
                            ) : <span className={`status ${x.status === "paid" ? "st-paid" : "st-submitted"}`}>{x.status === "paid" ? t("paid") : t("notPaid")}</span>}
                        </td>
                        <td className="nowrap" onClick={e => e.stopPropagation()}><div className="row-actions">
                          {deleted ? (
                            can("expense.void") && <button className="secondary small" disabled={act.busy} onClick={() => restore(x)}><RotateCcw size={13} /> {t("restore")}</button>
                          ) : (
                            <>
                              {editable && <button className="icon-action" title={t("edit")} aria-label={`${t("edit")} ${x.number}`} onClick={() => setForm(x)}><Pencil size={15} /></button>}
                              {can("expense.void") && <button className="icon-action danger" title={t("delete")} aria-label={`${t("delete")} ${x.number}`} onClick={() => setDeleting(x)}><Trash2 size={15} /></button>}
                            </>
                          )}
                        </div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!list.loading && !(list.data?.data || []).length && <div className="empty">{deleted ? t("noDeleted") : t("noExpenses")}</div>}
            </div>
            {pages > 1 && (
              <div className="pager">
                <button className="secondary" disabled={page === 0} onClick={() => setPage(p => p - 1)}>{t("prev")}</button>
                <span>{page + 1} / {pages}</span>
                <button className="secondary" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>{t("next")}</button>
              </div>
            )}
          </>
        )}
      </section>

      {form && (
        <ExpenseForm ctx={ctx} can={can} ref_={ref} row={form.id ? form : null} onClose={() => setForm(null)}
          onSaved={() => { setForm(null); refresh(); }} />
      )}
      {deleting && (
        <Modal title={t("deleteTitle")} onClose={() => setDeleting(null)}>
          <p className="confirm-text">
            <b>{deleting.number}</b> · {deleting.expense_date} · {deleting.unit_number || "—"} · {deleting.vendor_name || "—"} · <b>{money(deleting.total_minor, locale)}</b>
          </p>
          <p className="confirm-text">{t("deleteMsg")}</p>
          <DeleteButtons onClose={() => setDeleting(null)} onConfirm={async () => { await rpc("delete_expense", { p_id: deleting.id }); refresh(); }} />
        </Modal>
      )}
    </>
  );
}

function DeleteButtons({ onConfirm, onClose }) {
  const { t } = useI18n();
  const act = useAction();
  return (
    <>
      <ErrorNote error={act.error} />
      <div className="modal-actions">
        <button type="button" className="secondary" onClick={onClose}>{t("cancel")}</button>
        <button type="button" className="primary danger" disabled={act.busy}
          onClick={async () => { if (await act.run(async () => { await onConfirm(); return true; })) onClose(); }}>{t("delete")}</button>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ add / edit

export function ExpenseForm({ ctx, can, ref_, row, onClose, onSaved }) {
  const { t, locale } = useI18n();
  const cats = (ref_.data?.categories || []);
  const firstShop = cats.find(c => c.is_active && c.group === "shop")?.id || "";
  const full = useLoad(async () => {
    if (!row) return null;
    const [[e], lines, attachments] = await Promise.all([
      rows(db("expense").select("*").eq("id", row.id)),
      rows(db("expense_line").select("*").eq("expense_id", row.id).order("line_no")),
      rows(db("attachment").select("*").eq("expense_id", row.id).order("uploaded_at"))
    ]);
    return { e, lines, attachments };
  }, [row?.id]);

  const [h, setH] = useState(null);
  const [lines, setLines] = useState(null);
  const [paid, setPaid] = useState(false);
  const [file, setFile] = useState(null);
  const [newUnit, setNewUnit] = useState(null);
  const [newVendor, setNewVendor] = useState(null);
  const act = useAction();

  // fill the form once (new: defaults; edit: the saved expense)
  useEffect(() => {
    if (h) return;
    if (!row) {
      setH({ expense_date: today(), unit_id: "", vendor_id: "", description: "" });
      setLines([{ category_id: firstShop, description: "", quantity: "1", price: "", tax_rate_id: "" }]);
      return;
    }
    if (!full.data) return;
    const { e, lines: ls } = full.data;
    setH({ expense_date: e.expense_date, unit_id: e.unit_id || "", vendor_id: e.vendor_id || "", description: e.description });
    setLines(ls.map(l => ({ category_id: l.category_id, description: l.description || "", quantity: String(Number(l.quantity)),
      price: centsToInput(l.unit_price_minor), tax_rate_id: l.tax_rate_id || "" })));
    setPaid(e.status === "paid" || Number(e.paid_minor) > 0);
  }, [full.data, row]);
  useEffect(() => {
    if (lines && !lines[0].category_id && firstShop) setLines(ls => [{ ...ls[0], category_id: firstShop }, ...ls.slice(1)]);
  }, [firstShop]);

  if (!h || !lines) {
    return <Modal title={row ? `${t("editExpense")} ${row.number}` : t("newExpense")} onClose={onClose}>
      <ErrorNote error={full.error} /><div className="loading small">…</div></Modal>;
  }

  const multi = lines.length > 1 || lines.some(l => Number(l.quantity) !== 1 || l.tax_rate_id);
  const setLine = (i, patch) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const catName = c => (locale === "ar" ? c.name_ar : c.name_en);
  const catOptions = ["shop", "other"].map(g => (
    <optgroup key={g} label={t(g)}>
      {cats.filter(c => c.group === g && (c.is_active || lines.some(l => l.category_id === c.id))).map(c => <option key={c.id} value={c.id}>{catName(c)}</option>)}
    </optgroup>
  ));
  const partly = row && full.data && Number(full.data.e.paid_minor) > 0 && full.data.e.status !== "paid";

  async function save(e) {
    e.preventDefault();
    const ok = await act.run(async () => {
      let unitId = h.unit_id, vendorId = h.vendor_id;
      if (newUnit?.trim()) unitId = (await rpc("register_unit", { p: { unit_number: newUnit.trim() } })).id;
      if (newVendor?.trim()) vendorId = (await rpc("register_vendor", { p: { name: newVendor.trim() } })).id;
      const payloadLines = lines.map((l, i) => {
        const cents = toCents(l.price);
        if (cents === null || cents === "0") throw new Error(`${t("amountMissing")}${lines.length > 1 ? ` (${i + 1})` : ""}`);
        if (!l.category_id) throw new Error(t("category"));
        return {
          category_id: l.category_id, unit_price_minor: cents, quantity: String(l.quantity || "1"),
          ...(l.description ? { description: l.description } : {}), ...(l.tax_rate_id ? { tax_rate_id: l.tax_rate_id } : {})
        };
      });
      const p = { expense_date: h.expense_date, description: h.description, unit_id: unitId || null, vendor_id: vendorId || null, lines: payloadLines };
      const saved = row
        ? await rpc("save_expense", { p_id: row.id, p_expected_version: full.data.e.version, p, p_paid: paid })
        : await rpc("save_expense", { p_id: null, p_expected_version: null, p: { ...p, idempotency_key: newKey() }, p_paid: paid });
      if (file) await uploadReceipt(ctx, saved.id, file);
      return true;
    });
    if (ok) onSaved();
  }

  async function openReceipt(a) {
    const { data, error } = await supabase.storage.from("receipts").createSignedUrl(a.storage_key, 300);
    if (error) return act.setError(error.message);
    window.open(data.signedUrl, "_blank", "noopener");
  }

  return (
    <Modal title={row ? `${t("editExpense")} ${row.number}` : t("newExpense")} onClose={onClose} wide={multi}>
      <form onSubmit={save}>
        <div className="form-grid">
          <label>{t("date")}
            <input type="date" value={h.expense_date} onChange={e => setH({ ...h, expense_date: e.target.value })} required />
          </label>
          <label>{t("unit")}
            {newUnit !== null ? (
              <span className="inline-new">
                <input autoFocus placeholder={t("truckNumberPh")} value={newUnit} onChange={e => setNewUnit(e.target.value)} />
                <button type="button" className="icon-action" onClick={() => setNewUnit(null)} aria-label={t("cancel")}><X size={14} /></button>
              </span>
            ) : (
              <select value={h.unit_id} onChange={e => (e.target.value === "__new" ? setNewUnit("") : setH({ ...h, unit_id: e.target.value }))}>
                <option value="">{t("none")}</option>
                {(ref_.data?.units || []).map(u => <option key={u.id} value={u.id}>{u.unit_number}</option>)}
                {can("unit.manage") && <option value="__new">{t("addNewUnit")}</option>}
              </select>
            )}
          </label>
        </div>
        <label>{t("vendor")}
          {newVendor !== null ? (
            <span className="inline-new">
              <input autoFocus placeholder={t("shopNamePh")} value={newVendor} onChange={e => setNewVendor(e.target.value)} />
              <button type="button" className="icon-action" onClick={() => setNewVendor(null)} aria-label={t("cancel")}><X size={14} /></button>
            </span>
          ) : (
            <select value={h.vendor_id} onChange={e => (e.target.value === "__new" ? setNewVendor("") : setH({ ...h, vendor_id: e.target.value }))}>
              <option value="">{t("none")}</option>
              {(ref_.data?.vendors || []).filter(v => v.is_active || v.id === h.vendor_id).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              {can("vendor.manage") && <option value="__new">{t("addNewVendor")}</option>}
            </select>
          )}
        </label>

        {!multi ? (
          <div className="form-grid">
            <label>{t("category")}
              <select value={lines[0].category_id} onChange={e => setLine(0, { category_id: e.target.value })} required>{catOptions}</select>
            </label>
            <label>{t("amountUsd")}
              <input inputMode="decimal" placeholder="0.00" value={lines[0].price} onChange={e => setLine(0, { price: e.target.value })} required />
            </label>
          </div>
        ) : (
          <div className="lines-editor">
            <small className="hint">{t("multiLineNote")}</small>
            {lines.map((l, i) => (
              <div className="line-row" key={i}>
                <select value={l.category_id} onChange={e => setLine(i, { category_id: e.target.value })} aria-label={t("category")}>{catOptions}</select>
                <input placeholder={t("description")} value={l.description} onChange={e => setLine(i, { description: e.target.value })} />
                <input className="qty" inputMode="decimal" title={t("quantity")} aria-label={t("quantity")} value={l.quantity} onChange={e => setLine(i, { quantity: e.target.value })} />
                <input className="price" inputMode="decimal" placeholder={t("unitPrice")} aria-label={t("unitPrice")} value={l.price} onChange={e => setLine(i, { price: e.target.value })} />
                {lines.length > 1 && <button type="button" className="icon-action" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} aria-label={t("delete")}>×</button>}
              </div>
            ))}
          </div>
        )}

        <label>{t("description")}
          <textarea rows="2" placeholder={t("descriptionPh")} value={h.description} onChange={e => setH({ ...h, description: e.target.value })} required />
        </label>

        {can("payment.record") && (
          <label className="check-label paid-check">
            <input type="checkbox" checked={paid} onChange={e => setPaid(e.target.checked)} /> {t("paidCheck")}
            {partly && <small className="hint"> {t("partlyPaidNote")}</small>}
          </label>
        )}

        <label>{t("receipt")}
          <input type="file" accept="image/jpeg,image/png,image/heic,application/pdf" onChange={e => setFile(e.target.files?.[0] || null)} />
        </label>
        {full.data?.attachments?.length > 0 && (
          <ul className="plain-list receipts-list">
            {full.data.attachments.map(a => (
              <li key={a.id}><button type="button" className="text-link" onClick={() => openReceipt(a)}><Paperclip size={12} /> {a.file_name}</button> <small>{Math.round(a.byte_size / 1024)} KB</small></li>
            ))}
          </ul>
        )}

        <ErrorNote error={act.error || full.error} />
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>{t("cancel")}</button>
          <button className="primary" disabled={act.busy}>{act.busy ? t("saving") : t("save")}</button>
        </div>
      </form>
    </Modal>
  );
}

export async function uploadReceipt(ctx, expenseId, file) {
  if (file.size > 10 * 1024 * 1024) throw new Error("Receipt is larger than 10 MB");
  const safe = file.name.replace(/[^\w.-]+/g, "_").slice(-80);
  const path = `${ctx.tenant.id}/${expenseId}/${Date.now()}-${safe}`;
  const { error } = await supabase.storage.from("receipts").upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(error.message);
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const sha = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  await rpc("add_attachment", {
    p_expense: expenseId, p_storage_key: path, p_file_name: file.name, p_content_type: file.type, p_byte_size: file.size, p_sha256: sha
  });
}
