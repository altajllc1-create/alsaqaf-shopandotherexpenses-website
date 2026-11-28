import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays, Check, ChevronLeft, ChevronRight, CircleAlert, FileSpreadsheet, FileText, Loader2, Plus, Printer, Search,
  Trash2, UserPlus
} from "lucide-react";
import {
  addDays, computeLine, fleet, fmtDay, fmtWeek, calculator, money, parseAmount, pay, payRpc, pctLabel, run, sortCompanies,
  sortLines, STATUS, statusFor, statusInfo, sumRows, todayIso, visibleColumns, weekStartFor, FORMULA_STEPS
} from "./lib.js";
import { Confirm, ErrorNote, Modal, useAction, useLoad } from "./ui.jsx";
import { exportExcel, exportPdf } from "./exporters.js";

// ------------------------------------------------------------- autosave

function useAutosave() {
  const pending = useRef(new Map());
  const timers = useRef(new Map());
  const [state, setState] = useState({ status: "saved", error: "" });

  const flush = useCallback(async id => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    const patch = pending.current.get(id);
    if (!patch) return;
    pending.current.delete(id);
    try {
      await run(pay("line").update(patch).eq("id", id));
      if (!pending.current.size) setState({ status: "saved", error: "" });
    } catch (e) {
      pending.current.set(id, { ...patch, ...(pending.current.get(id) || {}) });
      setState({ status: "error", error: e.message });
    }
  }, []);

  const queue = useCallback((id, patch) => {
    pending.current.set(id, { ...(pending.current.get(id) || {}), ...patch });
    clearTimeout(timers.current.get(id));
    timers.current.set(id, setTimeout(() => flush(id), 600));
    setState({ status: "saving", error: "" });
  }, [flush]);

  const flushAll = useCallback(() => Promise.all([...pending.current.keys()].map(flush)), [flush]);

  useEffect(() => {
    const warn = e => {
      if (pending.current.size) {
        flushAll();
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      flushAll();
    };
  }, [flushAll]);

  return { ...state, queue, flushAll };
}

function SaveState({ status, error, onRetry }) {
  if (status === "saving") return <span className="save-state"><Loader2 className="spin" /> Saving…</span>;
  if (status === "error") {
    return (
      <span className="save-state bad" title={error}>
        <CircleAlert /> Not saved <button className="link" onClick={onRetry}>Try again</button>
      </span>
    );
  }
  return <span className="save-state ok"><Check /> All changes saved</span>;
}

// ------------------------------------------------------------- cells

function moveFocus(e) {
  const keys = { Enter: 1, ArrowDown: 1, ArrowUp: -1 };
  const dir = keys[e.key];
  if (!dir || (e.key === "Enter" && e.shiftKey)) return;
  const r = Number(e.currentTarget.dataset.r), c = e.currentTarget.dataset.c;
  const next = document.querySelector(`[data-r="${r + dir}"][data-c="${c}"]`);
  if (next) {
    e.preventDefault();
    next.focus();
    next.select?.();
  }
}

/** Number cell: shows "$1,234.00" until focused, then the raw number. Calculates as you type. */
function AmountInput({ value, onChange, kind, disabled, r, c, label }) {
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState("");
  const invalid = focused && parseAmount(text) === undefined;
  const shown = focused ? text
    : value === null || value === undefined ? ""
    : kind === "money" ? money(value) : String(+Number(value).toFixed(3));
  return (
    <input
      className={`cell-input num${invalid ? " invalid" : ""}${kind === "money" && value < 0 ? " neg" : ""}`}
      inputMode="decimal" value={shown} disabled={disabled} aria-label={label} data-r={r} data-c={c}
      onFocus={e => { setText(value === null || value === undefined ? "" : String(value)); setFocused(true); requestAnimationFrame(() => e.target.select()); }}
      onBlur={() => setFocused(false)}
      onKeyDown={moveFocus}
      onChange={e => {
        setText(e.target.value);
        const n = parseAmount(e.target.value);
        if (n !== undefined && (kind !== "pct" || n === null || (n >= 0 && n <= 100))) onChange(n === null && kind === "pct" ? 0 : n);
      }}
    />
  );
}

function TextInput({ value, onChange, onCommit, disabled, r, c, label, className = "" }) {
  return (
    <input className={`cell-input ${className}`} value={value || ""} disabled={disabled} aria-label={label} data-r={r} data-c={c}
      onChange={e => onChange(e.target.value)} onBlur={onCommit} onKeyDown={moveFocus} />
  );
}

// ------------------------------------------------------------- add driver

export function DriverForm({ companies, defaultCompany, driver, fleetDrivers, onSave, onClose, title }) {
  const act = useAction();
  const [f, setF] = useState(() => ({
    company_id: driver?.company_id || defaultCompany || companies[0]?.id || "",
    name: driver?.name || "",
    truck_number: driver?.truck_number || "",
    fleet_driver_id: driver?.fleet_driver_id || ""
  }));
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));
  function pickFleet(id) {
    const d = fleetDrivers.find(x => x.id === id);
    setF(s => ({ ...s, fleet_driver_id: id, ...(d ? { name: d.name, truck_number: d.unit_number || s.truck_number } : {}) }));
  }
  async function submit(e) {
    e.preventDefault();
    const row = { company_id: f.company_id, name: f.name.trim(), truck_number: f.truck_number.trim() || null, fleet_driver_id: f.fleet_driver_id || null };
    if ((await act.run(() => onSave(row))) !== undefined) onClose();
  }
  return (
    <Modal title={title || (driver ? "Edit driver" : "Add driver")} onClose={onClose}>
      <form onSubmit={submit} className="form">
        {fleetDrivers?.length > 0 && (
          <label>Pick from Driver Information <span className="hint-inline-plain">optional</span>
            <select value={f.fleet_driver_id} onChange={e => pickFleet(e.target.value)}>
              <option value="">— Not linked —</option>
              {fleetDrivers.map(d => (
                <option key={d.id} value={d.id}>{d.name}{d.unit_number ? ` · Unit ${d.unit_number}` : ""}{d.active ? "" : " (inactive)"}</option>
              ))}
            </select>
          </label>
        )}
        <div className="grid g2">
          <label>Driver name
            <input value={f.name} onChange={e => set("name", e.target.value)} required autoFocus />
          </label>
          <label>Truck number
            <input value={f.truck_number} onChange={e => set("truck_number", e.target.value)} />
          </label>
        </div>
        <label>Company
          <select value={f.company_id} onChange={e => set("company_id", e.target.value)} required>
            {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={act.busy}>{driver ? "Save" : "Add driver"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------- the sheet

export function Sheet({ can, settings, companies, drivers, reloadOrg, weekStart, setWeekStart, goSettings }) {
  const manage = can("payroll.manage");
  const dow = settings?.week_start_dow ?? 0;
  const today = todayIso();
  const thisWeek = weekStartFor(today, dow);

  const weeks = useLoad(() => run(pay("week").select("id, week_start").order("week_start", { ascending: false })), []);
  const data = useLoad(async () => {
    const w = await run(pay("week").select("*").eq("week_start", weekStart).maybeSingle());
    if (!w) return { week: null, lines: [] };
    const lines = await run(pay("line").select("*").eq("week_id", w.id));
    return { week: w, lines };
  }, [weekStart]);

  const [lines, setLines] = useState([]);
  useEffect(() => { setLines(data.data?.lines || []); }, [data.data]);
  const week = data.data?.week || null;
  const save = useAutosave();

  const fleetDrivers = useLoad(async () => (can("fleet.read")
    ? run(fleet("driver_list").select("id, name, unit_number, active").order("name")) : []), []);

  const [q, setQ] = useState("");
  const [companyFilter, setCompanyFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [adding, setAdding] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [deletingWeek, setDeletingWeek] = useState(false);
  const [busy, setBusy] = useState("");
  const create = useAction();

  const formulas = week?.formulas;
  const calc = calculator(formulas);
  const columns = visibleColumns(settings, calc.manualDriverPayment);
  const companyById = useMemo(() => Object.fromEntries(companies.map(c => [c.id, c])), [companies]);
  const editableWeek = week && week.week_end >= today;

  // filtering
  const needle = q.trim().toLowerCase();
  const shown = lines.filter(l => {
    if (companyFilter && l.company_id !== companyFilter) return false;
    if (statusFilter && l.status !== statusFilter) return false;
    if (!needle) return true;
    const co = companyById[l.company_id]?.name || "";
    return [l.driver_name, l.truck_number, co].some(s => (s || "").toLowerCase().includes(needle));
  });
  const filtered = shown.length !== lines.length;

  const groups = sortCompanies([...new Set(shown.map(l => l.company_id))].map(id => companyById[id] || { id, name: "Company", sort: 0 }))
    .map(company => ({ company, lines: sortLines(shown.filter(l => l.company_id === company.id)) }));
  // keep empty active companies visible (so you can add their first driver) when not filtering
  if (!filtered && week) {
    for (const c of sortCompanies(companies.filter(c => c.active))) {
      if (!groups.some(g => g.company.id === c.id)) groups.push({ company: c, lines: [] });
    }
  }

  const computed = shown.map(l => computeLine(l, formulas));
  const totals = sumRows(computed);
  const unpaid = computed.filter(c => c.owed > 0.004).length;

  const missing = week ? drivers.filter(d => d.active && companyById[d.company_id]?.active && !lines.some(l => l.driver_id === d.id)) : [];
  const allEmpty = lines.every(l => isEmpty(l));

  // ---- edits
  function patchLine(line, patch) {
    const next = { ...line, ...patch };
    const extra = {};
    if ("paid_amount" in patch) {
      const c = computeLine(next, formulas);
      extra.status = statusFor(c);
      if (c.paid > 0 && !next.paid_date) extra.paid_date = today;
    }
    if (patch.status === "paid") {
      const c = computeLine(next, formulas);
      if (next.paid_amount === null || next.paid_amount === undefined) {
        if (c.driver_payment > 0) extra.paid_amount = c.driver_payment;
      }
      if (!next.paid_date) extra.paid_date = today;
    }
    const full = { ...patch, ...extra };
    setLines(ls => ls.map(l => (l.id === line.id ? { ...l, ...full } : l)));
    if ("driver_name" in full && !full.driver_name.trim()) return; // a name is required; wait for one
    save.queue(line.id, full);
  }

  async function commitDriver(line) {
    if (!editableWeek || !manage) return;
    const d = drivers.find(x => x.id === line.driver_id);
    if (!d) return;
    const name = (line.driver_name || "").trim(), truck = (line.truck_number || "").trim() || null;
    if (!name || (name === d.name && truck === (d.truck_number || null))) return;
    await save.flushAll();
    try {
      await run(pay("driver").update({ name, truck_number: truck }).eq("id", d.id));
      reloadOrg();
    } catch { /* the line itself is saved; the driver list keeps its old value */ }
  }

  async function createWeek() {
    const r = await create.run(() => payRpc("open_week", { p_start: weekStart }));
    if (r !== undefined) {
      data.reload();
      weeks.reload();
    }
  }

  async function addDriver(row) {
    const d = await run(pay("driver").insert(row).select().single());
    const company = companyById[row.company_id];
    await run(pay("line").upsert({
      week_id: week.id, company_id: row.company_id, driver_id: d.id, driver_name: d.name, truck_number: d.truck_number,
      pct: company?.default_pct ?? settings?.default_pct ?? 12
    }, { onConflict: "week_id,driver_id", ignoreDuplicates: true }));
    reloadOrg();
    data.reload();
  }

  async function addMissing() {
    setBusy("missing");
    try {
      await run(pay("line").upsert(missing.map(d => ({
        week_id: week.id, company_id: d.company_id, driver_id: d.id, driver_name: d.name, truck_number: d.truck_number, sort: d.sort,
        pct: companyById[d.company_id]?.default_pct ?? settings?.default_pct ?? 12
      })), { onConflict: "week_id,driver_id", ignoreDuplicates: true }));
      data.reload();
    } finally {
      setBusy("");
    }
  }

  const exportArgs = (company = null) => {
    const gs = company ? groups.filter(g => g.company.id === company.id) : groups.filter(g => g.lines.length);
    const comp = gs.flatMap(g => g.lines).map(l => computeLine(l, formulas));
    const t = sumRows(comp);
    return {
      week, groups: gs, columns, defaultPct: settings?.default_pct ?? 12, company,
      title: company ? company.name : undefined,
      summary: [["Load Pay", money(t.load_pay)], ["Fuel", money(t.fuel)], ["Deductions", money(t.deduction)],
        ["Driver Payments", money(t.driver_payment)], ["Net", money(t.net)], ["Paid", money(t.paid_amount)], ["Still Owed", money(t.outstanding)]]
    };
  };
  async function doExport(kind, company = null) {
    setBusy(kind + (company?.id || ""));
    try {
      await save.flushAll();
      if (kind === "xlsx") await exportExcel(exportArgs(company));
      else await exportPdf(exportArgs(company));
    } catch (e) {
      alertError(e);
    } finally {
      setBusy("");
    }
  }
  const [exportError, setExportError] = useState("");
  const alertError = e => setExportError(`Export failed: ${e.message || e}`);

  // ---- render
  const cards = [
    ["Total Load Pay", totals.load_pay],
    ["Total Fuel", totals.fuel],
    ["Total Deductions", totals.deduction, totals.tolls ? `plus ${money(totals.tolls)} tolls` : ""],
    ["Total Driver Payments", totals.driver_payment],
    ["Total Net", totals.net],
    ["Total Paid", totals.paid_amount, "", "good"],
    ["Outstanding / Not Paid", totals.outstanding, unpaid ? `Owed to ${unpaid} driver${unpaid === 1 ? "" : "s"}` : totals.driver_payment ? "Everyone is paid" : "", totals.outstanding > 0 ? "bad" : "good"]
  ];
  let rowIndex = 0;

  return (
    <>
      <header className="page-header sheet-header">
        <div>
          <h1>Weekly Driver Payments</h1>
          <p>{fmtWeek(weekStart)}{weekStart === thisWeek ? " · This week" : ""}</p>
        </div>
        {week && (
          <div className="header-actions no-print">
            <SaveState status={save.status} error={save.error} onRetry={save.flushAll} />
            <button className="btn" onClick={() => doExport("xlsx")} disabled={!!busy}><FileSpreadsheet /> Excel</button>
            <button className="btn" onClick={() => doExport("pdf")} disabled={!!busy}><FileText /> PDF</button>
            <button className="btn" onClick={() => window.print()}><Printer /> Print</button>
          </div>
        )}
      </header>

      <div className="week-bar no-print">
        <button className="btn icon" onClick={() => setWeekStart(addDays(weekStart, -7))} aria-label="Previous week"><ChevronLeft /></button>
        <div className="week-label"><CalendarDays /> <b>{fmtWeek(weekStart)}</b></div>
        <button className="btn icon" onClick={() => setWeekStart(addDays(weekStart, 7))} aria-label="Next week"><ChevronRight /></button>
        <label className="week-jump">
          <span className="sr-only">Go to the week containing</span>
          <input type="date" value={weekStart} onChange={e => e.target.value && setWeekStart(weekStartFor(e.target.value, dow))} />
        </label>
        {weekStart !== thisWeek && <button className="btn" onClick={() => setWeekStart(thisWeek)}>This week</button>}
        {weeks.data?.length > 0 && (
          <select className="saved-weeks" value={weeks.data.some(w => w.week_start === weekStart) ? weekStart : ""}
            onChange={e => e.target.value && setWeekStart(e.target.value)} aria-label="Saved weeks">
            <option value="">Saved weeks ({weeks.data.length})</option>
            {weeks.data.map(w => <option key={w.id} value={w.week_start}>{fmtWeek(w.week_start)}</option>)}
          </select>
        )}
      </div>

      <ErrorNote error={data.error || create.error || exportError} />

      {data.loading && !data.data ? <div className="panel empty">Loading…</div> : !week ? (
        <div className="panel create-week">
          <CalendarDays className="big" />
          <h2>No payment sheet for {fmtWeek(weekStart)} yet</h2>
          <p>Creating it copies your companies and {drivers.filter(d => d.active).length} active drivers. All payment numbers start blank; earlier weeks stay as they are.</p>
          {manage ? (
            <button className="btn primary" onClick={createWeek} disabled={create.busy}><Plus /> Create weekly payment sheet</button>
          ) : <p className="muted">Ask someone with payroll access to create it.</p>}
        </div>
      ) : (
        <>
          <div className="cards">
            {cards.map(([label, value, note, tone]) => (
              <div key={label} className={`card ${tone || ""}`}>
                <span className="card-label">{label}</span>
                <span className="card-value">{money(value)}</span>
                {note && <span className="card-note">{note}</span>}
              </div>
            ))}
          </div>

          <div className="toolbar no-print">
            <div className="search">
              <Search />
              <input placeholder="Search driver, truck or company" value={q} onChange={e => setQ(e.target.value)} />
            </div>
            <select value={companyFilter} onChange={e => setCompanyFilter(e.target.value)} aria-label="Company">
              <option value="">All companies</option>
              {sortCompanies(companies.filter(c => c.active || lines.some(l => l.company_id === c.id))).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} aria-label="Payment status">
              <option value="">All statuses</option>
              {STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {filtered && <button className="btn ghost" onClick={() => { setQ(""); setCompanyFilter(""); setStatusFilter(""); }}>Clear filters</button>}
            <span className="count">{shown.length} of {lines.length} drivers</span>
          </div>

          {manage && missing.length > 0 && (
            <div className="notice no-print">
              <UserPlus />
              <span>{missing.length} active driver{missing.length === 1 ? " isn't" : "s aren't"} on this week's sheet: {missing.slice(0, 4).map(d => d.name).join(", ")}{missing.length > 4 ? "…" : ""}</span>
              <button className="btn small" onClick={addMissing} disabled={busy === "missing"}>Add to this week</button>
            </div>
          )}

          <div className="sheet-wrap">
            <table className="pay-sheet">
              <colgroup>{columns.map(c => <col key={c.key} className={`col-${c.key}`} />)}<col className="col-actions no-print" /></colgroup>
              {groups.map(({ company, lines: gl }) => {
                const comp = gl.map(l => computeLine(l, formulas));
                const t = sumRows(comp);
                return (
                  <tbody key={company.id} className="company">
                    <tr className="company-head">
                      <th colSpan={columns.length + 1}>
                        <div className="company-bar">
                          <span className="company-name">{company.name}{!company.active && <small> (archived)</small>}</span>
                          <span className="company-meta">{gl.length} driver{gl.length === 1 ? "" : "s"}</span>
                          <span className="company-actions no-print">
                            {manage && company.active && <button className="chip" onClick={() => setAdding(company.id)}><Plus /> Driver</button>}
                            {gl.length > 0 && <button className="chip" onClick={() => doExport("xlsx", company)} disabled={!!busy}><FileSpreadsheet /> Excel</button>}
                            {gl.length > 0 && <button className="chip" onClick={() => doExport("pdf", company)} disabled={!!busy}><FileText /> PDF</button>}
                          </span>
                        </div>
                      </th>
                    </tr>
                    <tr className="col-head">
                      {columns.map(c => (
                        <th key={c.key} className={`k-${c.kind} c-${c.key}`}>{c.key === "pct_amount" ? pctLabel(gl, company.default_pct ?? settings?.default_pct ?? 12) : c.label}</th>
                      ))}
                      <th className="no-print" aria-label="Actions" />
                    </tr>
                    {gl.length === 0 && (
                      <tr><td colSpan={columns.length + 1} className="empty-row">No drivers in this company yet{manage ? " — use “+ Driver” above." : "."}</td></tr>
                    )}
                    {gl.map((l, i) => {
                      const c = comp[i];
                      const r = rowIndex++;
                      const [, statusLabel, tone] = statusInfo(l.status);
                      return (
                        <tr key={l.id} className={`line ${tone}`}>
                          {columns.map(col => {
                            const cls = `k-${col.kind} c-${col.key}`;
                            const dis = !manage;
                            switch (col.kind) {
                              case "text":
                                return (
                                  <td key={col.key} className={`${cls} driver-info`}>
                                    <TextInput value={l[col.key]} disabled={dis} r={r} c={col.key} label={col.label}
                                      className={col.key === "driver_name" ? "strong" : ""}
                                      onChange={v => patchLine(l, { [col.key]: col.key === "truck_number" ? v || null : v })}
                                      onCommit={() => commitDriver(lines.find(x => x.id === l.id))} />
                                  </td>
                                );
                              case "count": case "money": case "pct":
                                return (
                                  <td key={col.key} className={cls}>
                                    <AmountInput value={l[col.key]} kind={col.kind} disabled={dis} r={r} c={col.key} label={`${col.label}, ${l.driver_name}`}
                                      onChange={v => patchLine(l, { [col.key]: v })} />
                                    {col.kind === "pct" && <span className="pct-sign">%</span>}
                                  </td>
                                );
                              case "calc":
                                return (
                                  <td key={col.key} className={`${cls} calc${c[col.key] < 0 ? " neg" : ""}${col.key === "owed" && c.owed > 0 ? " owe" : ""}`}>
                                    {Number.isNaN(c[col.key]) ? <span className="formula-err" title="Check the formula in Settings">Error</span> : c[col.key] ? money(c[col.key]) : <span className="zero">–</span>}
                                  </td>
                                );
                              case "date":
                                return (
                                  <td key={col.key} className={cls}>
                                    <input type="date" className="cell-input date" value={l.paid_date || ""} disabled={dis} data-r={r} data-c={col.key}
                                      aria-label={`Date paid, ${l.driver_name}`} onChange={e => patchLine(l, { paid_date: e.target.value || null })} />
                                  </td>
                                );
                              case "status":
                                return (
                                  <td key={col.key} className={cls}>
                                    <select className={`status-select ${tone}`} value={l.status} disabled={dis} data-r={r} data-c={col.key}
                                      aria-label={`Payment status, ${l.driver_name}`} onChange={e => patchLine(l, { status: e.target.value })}>
                                      {STATUS.map(([v, lab]) => <option key={v} value={v}>{lab}</option>)}
                                    </select>
                                    <span className="print-only">{statusLabel}</span>
                                  </td>
                                );
                              default:
                                return (
                                  <td key={col.key} className={cls}>
                                    <TextInput value={l.notes} disabled={dis} r={r} c="notes" label={`Notes, ${l.driver_name}`}
                                      onChange={v => patchLine(l, { notes: v || null })} />
                                  </td>
                                );
                            }
                          })}
                          <td className="row-actions no-print">
                            {manage && isEmpty(l) && (
                              <button className="icon-btn tiny danger" title="Remove from this week" aria-label={`Remove ${l.driver_name} from this week`}
                                onClick={() => setRemoving(l)}><Trash2 /></button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {gl.length > 0 && (
                      <tr className="totals">
                        {columns.map((col, i) => (
                          <td key={col.key} className={`k-${col.kind} c-${col.key}${t[col.key] < 0 ? " neg" : ""}`}>
                            {i === 0 ? <b>Total</b> : col.kind === "count" ? (t.blocks || "") : (col.kind === "money" || col.kind === "calc") && col.key in t ? money(t[col.key]) : ""}
                          </td>
                        ))}
                        <td className="no-print" />
                      </tr>
                    )}
                  </tbody>
                );
              })}
              {groups.filter(g => g.lines.length).length > 1 && (
                <tbody>
                  <tr className="grand">
                    {columns.map((col, i) => (
                      <td key={col.key} className={`k-${col.kind} c-${col.key}`}>
                        {i === 0 ? <b>GRAND TOTAL</b> : col.kind === "count" ? (totals.blocks || "") : (col.kind === "money" || col.kind === "calc") && col.key in totals ? money(totals[col.key]) : ""}
                      </td>
                    ))}
                    <td className="no-print" />
                  </tr>
                </tbody>
              )}
            </table>
          </div>

          <div className="sheet-foot no-print">
            <p className="formula-note">
              <b>How this week is calculated:</b>{" "}
              {FORMULA_STEPS.map(([k, label]) => {
                const src = (formulas?.[k] || "").trim();
                if (k === "driver_payment" && !src) return <span key={k}>{label} = typed in · </span>;
                return <span key={k}>{label} = <code>{src}</code>{k !== "owed" ? " · " : ""}</span>;
              })}
              {can("payroll.settings") && <> <button className="link" onClick={goSettings}>Change formulas</button></>}
            </p>
            {manage && allEmpty && (
              <button className="btn ghost-danger small" onClick={() => setDeletingWeek(true)}><Trash2 /> Delete this empty sheet</button>
            )}
          </div>
          <p className="print-only print-foot">Printed {fmtDay(today)} · ALSAQQAF LOGISTICS LLC</p>
        </>
      )}

      {adding && (
        <DriverForm companies={companies.filter(c => c.active)} defaultCompany={adding} fleetDrivers={fleetDrivers.data || []}
          title="Add driver to this week" onSave={addDriver} onClose={() => setAdding(null)} />
      )}
      {removing && (
        <Confirm title="Remove from this week?" confirmLabel="Remove"
          message={`${removing.driver_name} will be taken off the ${fmtWeek(weekStart)} sheet. They stay in your driver list.`}
          onConfirm={async () => {
            await run(pay("line").delete().eq("id", removing.id));
            setLines(ls => ls.filter(l => l.id !== removing.id));
          }}
          onClose={() => setRemoving(null)} />
      )}
      {deletingWeek && (
        <Confirm title="Delete this empty sheet?" confirmLabel="Delete sheet"
          message={`The ${fmtWeek(weekStart)} sheet has no numbers in it. Deleting it removes the empty sheet only; you can create it again any time.`}
          onConfirm={async () => {
            await run(pay("week").delete().eq("id", week.id));
            data.reload();
            weeks.reload();
          }}
          onClose={() => setDeletingWeek(false)} />
      )}
    </>
  );
}

function isEmpty(l) {
  const z = v => v === null || v === undefined || Number(v) === 0;
  return z(l.blocks) && z(l.load_pay) && z(l.fuel) && z(l.deduction) && z(l.tolls) && z(l.credit) && z(l.driver_payment)
    && z(l.paid_amount) && !l.paid_date && l.status === "not_paid" && !(l.notes || "").trim();
}
