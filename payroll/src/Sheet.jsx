import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays, Check, Pencil, ChevronLeft, ChevronRight, CircleAlert, FileSpreadsheet, FileText, Loader2, Lock, Plus, Printer, Search,
  Trash2, UserPlus
} from "lucide-react";
import {
  addDays, computeLine, computeStaff, fmtDay, fmtWeek, calculator, isStaff, money, parseAmount, pay, payRpc, pctLabel,
  receiptInfo, RECEIPT_STATUS, run, sortCompanies, sortLines, STAFF_COLUMNS, STATUS, statusFor, statusInfo, sumRows, todayIso,
  visibleColumns, weekStartFor, FORMULA_STEPS, PAID_METHODS, methodLabel
} from "./lib.js";
import { Confirm, ErrorNote, Modal, useAction, useLoad } from "./ui.jsx";
import { exportExcel, exportPdf } from "./exporters.js";

// ------------------------------------------------------------- autosave

function useAutosave(table) {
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
      await run(pay(table).update(patch).eq("id", id));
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

/**
 * Note cell: one or two lines of the note while you look at the sheet; click (or arrow/Enter into it)
 * and it opens into a larger box for longer notes. Enter moves to the next row, Shift+Enter adds a line.
 */
function NoteCell({ value, onChange, disabled, r, c, label }) {
  const [editing, setEditing] = useState(false);
  const text = value || "";
  if (editing && !disabled) {
    return (
      <div className="note-cell">
        <textarea className="note-edit" value={text} aria-label={label} data-r={r} data-c={c} autoFocus rows={4}
          placeholder="Type a note…"
          onFocus={e => { const n = e.target.value.length; e.target.setSelectionRange(n, n); }}
          onChange={e => onChange(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={e => {
            if (e.key === "Escape") { e.currentTarget.blur(); return; }
            if (e.key === "Enter" && !e.shiftKey) moveFocus(e);
          }} />
      </div>
    );
  }
  return (
    <div className={`note-view${text ? "" : " empty"}`} tabIndex={disabled ? -1 : 0} role={disabled ? undefined : "button"}
      aria-label={disabled ? undefined : `${label}${text ? `: ${text}` : " (empty)"}`} title={text || undefined}
      data-r={disabled ? undefined : r} data-c={disabled ? undefined : c}
      onFocus={() => !disabled && setEditing(true)}
      onClick={() => !disabled && setEditing(true)}>
      {text || (disabled ? "" : <span className="note-ph">Add note</span>)}
    </div>
  );
}

// ------------------------------------------------------------- company percentage

/** Shown from the green company header: change one company's percentage, for this week and/or later weeks. */
function PctDialog({ company, gl, weekStart, isPastWeek, laterWeeks, defaultPct, onApply, onClose }) {
  const act = useAction();
  const rates = [...new Set(gl.map(l => Number(l.pct)))];
  const current = rates.length === 1 ? rates[0] : rates.length === 0 ? Number(defaultPct) : null;
  const [text, setText] = useState(current === null ? "" : String(+current.toFixed(3)));
  const [scope, setScope] = useState(isPastWeek ? "week" : "week_forward");
  const n = text.trim() === "" ? NaN : Number(text.trim().replace(/%$/, ""));
  const valid = Number.isFinite(n) && n >= 0 && n <= 100 && /^\d+(\.\d{1,3})?%?$/.test(text.trim());
  const thisWeek = scope !== "forward";
  const changing = thisWeek ? gl.filter(l => l.status !== "paid" && Number(l.pct) !== n) : [];
  const withNumbers = changing.filter(l => Number(l.load_pay) > 0);
  const paidKept = thisWeek ? gl.filter(l => l.status === "paid" && Number(l.pct) !== n) : [];
  const fmt = p => `${+Number(p).toFixed(3)}%`;
  const options = [
    ["week_forward", "This week and future weeks", `Changes the ${fmtWeek(weekStart)} sheet and every new week from now on.`],
    ["week", "This week only", `Changes the ${fmtWeek(weekStart)} sheet only. New weeks keep using ${fmt(defaultPct)}.`],
    ["forward", "Future weeks only", `This sheet keeps its current percentage. New weeks start using the new one.`]
  ];
  async function submit(e) {
    e.preventDefault();
    if (!valid) return;
    if ((await act.run(() => onApply(n, scope))) !== undefined) onClose();
  }
  return (
    <Modal title={`${company.name} — percentage`} sub="Only this company changes. Other companies keep their own percentage." onClose={onClose}>
      <form onSubmit={submit} className="form">
        <label>New percentage
          <span className="pct-field">
            <input value={text} onChange={e => setText(e.target.value)} inputMode="decimal" autoFocus required
              aria-invalid={text !== "" && !valid} placeholder="e.g. 12.5" />
            <span>%</span>
          </span>
          <small className="hint">
            {current === null ? `This week's rows use different percentages (${rates.map(fmt).join(", ")}).` : `This week: ${fmt(current)}.`}
            {" "}New weeks: {fmt(defaultPct)}. Any number from 0 to 100; decimals like 12.5 are fine.
          </small>
        </label>
        {text !== "" && !valid && <div className="error" role="alert">Enter a percentage between 0 and 100 (up to 3 decimals).</div>}
        <fieldset className="scope-choice">
          <legend>Apply to</legend>
          {options.map(([v, label, help]) => (
            <label key={v} className={scope === v ? "on" : ""}>
              <input type="radio" name="scope" value={v} checked={scope === v} onChange={() => setScope(v)} />
              <span><b>{label}</b><small>{help}</small></span>
            </label>
          ))}
        </fieldset>
        {valid && (
          <div className="pct-impact" role="status">
            {thisWeek && (changing.length
              ? <p>{changing.length} row{changing.length === 1 ? "" : "s"} on this sheet will change to {fmt(n)}
                  {withNumbers.length ? <> — <b>{withNumbers.length} already {withNumbers.length === 1 ? "has" : "have"} load pay entered, so {withNumbers.length === 1 ? "its" : "their"} totals will be recalculated.</b></> : "."}</p>
              : <p>No rows on this sheet need to change.</p>)}
            {paidKept.length > 0 && (
              <p>{paidKept.length} row{paidKept.length === 1 ? " is" : "s are"} marked <b>Paid</b> and will keep {paidKept.length === 1 ? "its" : "their"} current percentage
                ({paidKept.map(l => l.driver_name).join(", ")}). To change {paidKept.length === 1 ? "it" : "them"}, set the status back first.</p>
            )}
            {scope !== "week" && <p>New weeks will use {fmt(n)}{laterWeeks ? ` (including ${laterWeeks} upcoming sheet${laterWeeks === 1 ? "" : "s"} already created, except Paid rows)` : ""}.</p>}
            <p className="muted">Earlier weeks are never changed.</p>
          </div>
        )}
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!valid || act.busy}>{valid ? `Apply ${fmt(n)}` : "Apply"}</button>
        </div>
      </form>
    </Modal>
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
  const staff = isStaff(companies.find(c => c.id === f.company_id));
  async function submit(e) {
    e.preventDefault();
    const row = { company_id: f.company_id, name: f.name.trim(), truck_number: staff ? null : f.truck_number.trim() || null,
      fleet_driver_id: staff ? null : f.fleet_driver_id || null };
    if ((await act.run(() => onSave(row))) !== undefined) onClose();
  }
  return (
    <Modal title={title || (staff ? (driver ? "Edit office staff" : "Add office staff") : driver ? "Edit driver" : "Add driver")} onClose={onClose}>
      <form onSubmit={submit} className="form">
        {!staff && fleetDrivers?.length > 0 && (
          <label>Pick from Driver Information <span className="hint-inline-plain">optional</span>
            <select value={f.fleet_driver_id} onChange={e => pickFleet(e.target.value)}>
              <option value="">— Not linked —</option>
              {fleetDrivers.map(d => (
                <option key={d.id} value={d.id}>{d.name}{d.unit_number ? ` · Unit ${d.unit_number}` : ""}{d.active ? "" : " (inactive)"}</option>
              ))}
            </select>
          </label>
        )}
        <div className={staff ? "" : "grid g2"}>
          <label>{staff ? "Name" : "Driver name"}
            <input value={f.name} onChange={e => set("name", e.target.value)} required autoFocus />
          </label>
          {!staff && (
            <label>Truck number
              <input value={f.truck_number} onChange={e => set("truck_number", e.target.value)} placeholder="e.g. 007" />
            </label>
          )}
        </div>
        <label>Company / section
          <select value={f.company_id} onChange={e => set("company_id", e.target.value)} required>
            {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={act.busy}>{driver ? "Save" : staff ? "Add person" : "Add driver"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------- the sheet

export function Sheet({ can, settings, companies, drivers, reloadOrg, weekStart, setWeekStart, goSettings }) {
  const dow = settings?.week_start_dow ?? 0;
  const today = todayIso();
  const thisWeek = weekStartFor(today, dow);

  const weeks = useLoad(() => run(pay("week").select("id, week_start").order("week_start", { ascending: false })), []);
  const data = useLoad(async () => {
    const w = await run(pay("week").select("*").eq("week_start", weekStart).maybeSingle());
    if (!w) return { weekStart, week: null, lines: [], receipts: [] };
    const [lines, receipts] = await Promise.all([
      run(pay("line").select("*").eq("week_id", w.id)),
      run(pay("company_receipt").select("*").eq("week_id", w.id))
    ]);
    return { weekStart, week: w, lines, receipts };
  }, [weekStart]);

  const [lines, setLines] = useState([]);
  const [receipts, setReceipts] = useState([]);
  useEffect(() => {
    setLines(data.data?.lines || []);
    setReceipts(data.data?.receipts || []);
  }, [data.data]);
  const week = data.data?.week || null;
  const saveLines = useAutosave("line");
  const saveReceipts = useAutosave("company_receipt");
  const save = {
    status: [saveLines.status, saveReceipts.status].includes("error") ? "error"
      : [saveLines.status, saveReceipts.status].includes("saving") ? "saving" : "saved",
    error: saveLines.error || saveReceipts.error,
    queue: saveLines.queue,
    flushAll: () => Promise.all([saveLines.flushAll(), saveReceipts.flushAll()])
  };

  const fleetDrivers = useLoad(async () => (can("fleet.read")
    ? run(pay("fleet_driver").select("id, name, unit_number, active").order("name")) : []), []);

  const [q, setQ] = useState("");
  const [companyFilter, setCompanyFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [adding, setAdding] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [deletingWeek, setDeletingWeek] = useState(false);
  const [editingPct, setEditingPct] = useState(null); // company id
  const [busy, setBusy] = useState("");
  const create = useAction();

  const formulas = week?.formulas;
  const calc = calculator(formulas);
  const columns = visibleColumns(settings, calc.manualDriverPayment);
  const companyById = useMemo(() => Object.fromEntries(companies.map(c => [c.id, c])), [companies]);
  const editableWeek = week && week.week_end >= today;
  // Weeks that ended more than 7 days ago need their own permission (same rule as pay.week_is_open).
  const pastLocked = addDays(weekStart, 13) < today && !can("payroll.history_manage");
  const mayEdit = can("payroll.edit") && !pastLocked;
  const mayNote = can("payroll.notes") && !pastLocked;
  const mayPct = can("payroll.pct");
  const mayDrivers = can("payroll.companies") && !pastLocked;
  const mayDelete = can("payroll.history_manage");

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

  const ids = new Set(shown.map(l => l.company_id));
  // keep empty active companies visible (so you can add their first driver) when not filtering
  if (!filtered && week) companies.filter(c => c.active).forEach(c => ids.add(c.id));
  const allGroups = sortCompanies([...ids].map(id => companyById[id] || { id, name: "Company", sort: 0 }))
    .map(company => ({ company, lines: sortLines(shown.filter(l => l.company_id === company.id)) }));
  const groups = allGroups.filter(g => !isStaff(g.company));      // trucking companies
  const staffGroups = allGroups.filter(g => isStaff(g.company));  // office staff, always at the bottom

  const computeFor = l => (isStaff(companyById[l.company_id]) ? computeStaff(l) : computeLine(l, formulas));
  const totals = sumRows(groups.flatMap(g => g.lines).map(computeFor));            // drivers only
  const staffTotals = sumRows(staffGroups.flatMap(g => g.lines).map(computeFor));  // office staff only
  const paidAll = totals.paid_amount + staffTotals.paid_amount;
  const outstandingAll = totals.outstanding + staffTotals.outstanding;
  const unpaid = shown.map(computeFor).filter(c => c.owed > 0.004).length;

  // company payments received (one row per trucking company per week)
  const receiptCompanies = sortCompanies(companies.filter(c => !isStaff(c) && (c.active || lines.some(l => l.company_id === c.id))));
  const receivedTotal = receipts.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const notReceived = receiptCompanies.filter(c => (receipts.find(r => r.company_id === c.id)?.status || "not_received") !== "received").length;
  useEffect(() => {
    if (!week || !can("payroll.edit")) return;
    const need = receiptCompanies.filter(c => !receipts.some(r => r.company_id === c.id));
    if (!need.length) return;
    run(pay("company_receipt").upsert(need.map(c => ({ week_id: week.id, company_id: c.id })), { onConflict: "week_id,company_id", ignoreDuplicates: true }))
      .then(() => run(pay("company_receipt").select("*").eq("week_id", week.id)))
      .then(setReceipts)
      .catch(() => { /* shown as read-only until the next load */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [week?.id, receipts.length, companies]);
  function patchReceipt(rc, patch) {
    if (!rc) return;
    const extra = {};
    if ("amount" in patch && patch.amount > 0 && !rc.received_date) extra.received_date = today;
    const full = { ...patch, ...extra };
    setReceipts(rs => rs.map(r => (r.id === rc.id ? { ...r, ...full } : r)));
    saveReceipts.queue(rc.id, full);
  }

  // This week's sheet is created automatically the first time it's opened.
  const autoCreated = useRef("");
  useEffect(() => {
    if (!mayEdit || data.loading || !data.data || data.data.weekStart !== weekStart || data.data.week) return;
    if (weekStart !== thisWeek || autoCreated.current === weekStart) return;
    autoCreated.current = weekStart;
    createWeek();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.loading, data.data, weekStart]);

  const missing = week ? drivers.filter(d => d.active && companyById[d.company_id]?.active && !lines.some(l => l.driver_id === d.id)) : [];
  const allEmpty = lines.every(l => isEmpty(l));

  // ---- edits
  function patchLine(line, patch) {
    const next = { ...line, ...patch };
    const extra = {};
    if ("paid_amount" in patch) {
      const c = computeFor(next);
      extra.status = statusFor(c);
      if (c.paid > 0 && !next.paid_date) extra.paid_date = today;
    }
    if (patch.status === "paid") {
      const c = computeFor(next);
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
    if (!editableWeek || !mayDrivers) return;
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

  // Weeks after this one that are still current/upcoming (week_end >= today). Older weeks are never touched.
  const laterWeekIds = (weeks.data || []).filter(w => w.week_start > weekStart && addDays(w.week_start, 6) >= today).map(w => w.id);

  /** Change one company's percentage. Rows marked Paid and earlier weeks keep what they had. */
  async function applyPct(company, pct, scope) {
    await save.flushAll();
    const weekIds = [...(scope !== "forward" && week ? [week.id] : []), ...(scope !== "week" ? laterWeekIds : [])];
    if (scope !== "week") await run(pay("company").update({ default_pct: pct }).eq("id", company.id));
    if (weekIds.length) {
      await run(pay("line").update({ pct }).eq("company_id", company.id).in("week_id", weekIds).neq("status", "paid"));
    }
    if (scope !== "forward" && week) {
      setLines(ls => ls.map(l => (l.company_id === company.id && l.status !== "paid" ? { ...l, pct } : l)));
    }
    if (scope !== "week") reloadOrg();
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
    const only = g => (company ? g.company.id === company.id : g.lines.length > 0);
    const gs = groups.filter(only);
    const sg = staffGroups.filter(only);
    const t = sumRows(gs.flatMap(g => g.lines).map(computeFor));
    const st = sumRows(sg.flatMap(g => g.lines).map(computeFor));
    const rcs = receiptCompanies.filter(c => !company || c.id === company.id)
      .map(c => ({ company: c, receipt: receipts.find(r => r.company_id === c.id) || {} }));
    const summary = company && isStaff(company)
      ? [["Office Staff Pay", money(st.driver_payment)], ["Paid", money(st.paid_amount)], ["Still Owed", money(st.outstanding)]]
      : [["Load Pay", money(t.load_pay)], ["Fuel", money(t.fuel)], ["Deductions", money(t.deduction)], ["Driver Payed", money(t.driver_payment)],
        ["Net", money(t.net)], ...(sg.length ? [["Office Staff", money(st.driver_payment)]] : []),
        ["Paid", money(t.paid_amount + st.paid_amount)], ["Still Owed", money(t.outstanding + st.outstanding)],
        ["Pay Received", money(rcs.reduce((s, x) => s + (Number(x.receipt.amount) || 0), 0))]];
    return {
      week, groups: gs, staffGroups: sg, receipts: rcs, columns, defaultPct: settings?.default_pct ?? 12, company,
      title: company ? company.name : undefined, summary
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

  // One spreadsheet table: a green header per company, its rows, and its totals.
  let rowIndex = 0;
  function renderTable(groupList, cols, fn, { grand, staff } = {}) {
    const span = cols.length + 1;
    return (
      <div className="sheet-wrap">
        <table className={staff ? "pay-sheet staff" : "pay-sheet"}>
          <colgroup>{cols.map(c => <col key={c.key} className={`col-${staff && c.key === "driver_name" ? "staff_name" : c.key}`} />)}<col className="col-actions no-print" /></colgroup>
          {groupList.map(({ company, lines: gl }) => {
            const comp = gl.map(fn);
            const t = sumRows(comp);
            return (
              <tbody key={company.id} className="company">
                <tr className="company-head">
                  <th colSpan={span}>
                    <div className="company-bar">
                      <span className="company-name">{company.name}{!company.active && <small> (archived)</small>}</span>
                      {!staff && (() => {
                        // The rate shown is the one the open (not Paid) rows use; Paid rows keep the rate they were paid at.
                        const open = gl.filter(l => l.status !== "paid");
                        const fallback = company.default_pct ?? settings?.default_pct ?? 12;
                        const p = pctLabel(open.length ? open : gl, fallback);
                        const paidOther = open.length ? pctLabel(gl.filter(l => l.status === "paid" && `${+Number(l.pct).toFixed(3)}%` !== p), fallback) : null;
                        const paidNote = paidOther && gl.some(l => l.status === "paid" && `${+Number(l.pct).toFixed(3)}%` !== p)
                          ? (paidOther === "%" ? "Paid rows keep their rate" : `Paid rows keep ${paidOther}`) : "";
                        const next = +Number(fallback).toFixed(3) + "%";
                        return (
                          <span className="company-pct">
                            Percentage: <b>{p === "%" ? "mixed" : p}</b>
                            {p !== next && p !== "%" && <small className="no-print"> (new weeks {next})</small>}
                            {paidNote && <small className="no-print"> · {paidNote}</small>}
                            {mayPct && <button className="chip pct-edit no-print" onClick={() => setEditingPct(company.id)}
                              aria-label={`Edit ${company.name} percentage`}><Pencil /> Edit</button>}
                          </span>
                        );
                      })()}
                      <span className="company-meta">{gl.length} {staff ? (gl.length === 1 ? "person" : "people") : (gl.length === 1 ? "driver" : "drivers")}</span>
                      <span className="company-actions no-print">
                        {mayDrivers && company.active && <button className="chip" onClick={() => setAdding(company.id)}><Plus /> {staff ? "Person" : "Driver"}</button>}
                        {gl.length > 0 && <button className="chip" onClick={() => doExport("xlsx", company)} disabled={!!busy}><FileSpreadsheet /> Excel</button>}
                        {gl.length > 0 && <button className="chip" onClick={() => doExport("pdf", company)} disabled={!!busy}><FileText /> PDF</button>}
                      </span>
                    </div>
                  </th>
                </tr>
                <tr className="col-head">
                  {cols.map(c => (
                    <th key={c.key} className={`k-${c.kind} c-${c.key}`}>{c.key === "pct_amount" ? pctLabel(gl.some(l => l.status !== "paid") ? gl.filter(l => l.status !== "paid") : gl, company.default_pct ?? settings?.default_pct ?? 12) : c.label}</th>
                  ))}
                  <th className="no-print" aria-label="Actions" />
                </tr>
                {gl.length === 0 && (
                  <tr><td colSpan={span} className="empty-row">{staff ? "No office staff yet" : "No drivers in this company yet"}{mayDrivers ? ` — use “+ ${staff ? "Person" : "Driver"}” above.` : "."}</td></tr>
                )}
                {gl.map((l, i) => {
                  const c = comp[i];
                  const r = rowIndex++;
                  const [, statusLabel, tone] = statusInfo(l.status);
                  return (
                    <tr key={l.id} className={`line ${tone}`}>
                      {cols.map(col => {
                        const cls = `k-${col.kind} c-${col.key}`;
                        const dis = !(col.kind === "text" ? mayDrivers : col.kind === "pct" ? mayPct && !pastLocked : col.kind === "notes" ? mayNote : mayEdit);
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
                          case "method":
                            return (
                              <td key={col.key} className={cls}>
                                <select className="cell-input method" value={l.paid_method || ""} disabled={dis} data-r={r} data-c={col.key}
                                  aria-label={`Paid by, ${l.driver_name}`} onChange={e => patchLine(l, { paid_method: e.target.value || null })}>
                                  <option value="">–</option>
                                  {PAID_METHODS.map(([v, lab]) => <option key={v} value={v}>{lab}</option>)}
                                </select>
                                <span className="print-only">{methodLabel(l.paid_method)}</span>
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
                                <NoteCell value={l.notes} disabled={dis} r={r} c="notes" label={`Note, ${l.driver_name}`}
                                  onChange={v => patchLine(l, { notes: v || null })} />
                              </td>
                            );
                        }
                      })}
                      <td className="row-actions no-print">
                        {(mayDelete || mayDrivers) && isEmpty(l) && (
                          <button className="icon-btn tiny danger" title="Remove from this week" aria-label={`Remove ${l.driver_name} from this week`}
                            onClick={() => setRemoving(l)}><Trash2 /></button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {gl.length > 0 && (
                  <tr className="totals">
                    {cols.map((col, i) => (i === 1 && !staff ? null :
                      <td key={col.key} colSpan={i === 0 && !staff ? 2 : 1} className={`k-${col.kind} c-${col.key}${t[col.key] < 0 ? " neg" : ""}`}>
                        {i === 0 ? <b>{staff ? "Office staff total" : "Total"}</b> : col.kind === "count" ? (t.blocks || "") : (col.kind === "money" || col.kind === "calc") && col.key in t ? money(t[col.key]) : ""}
                      </td>
                    ))}
                    <td className="no-print" />
                  </tr>
                )}
              </tbody>
            );
          })}
          {grand && groupList.filter(g => g.lines.length).length > 1 && (
            <tbody>
              <tr className="grand">
                {cols.map((col, i) => (i === 1 ? null :
                  <td key={col.key} colSpan={i === 0 ? 2 : 1} className={`k-${col.kind} c-${col.key}`}>
                    {i === 0 ? <b>GRAND TOTAL · ALL COMPANIES</b> : col.kind === "count" ? (grand.blocks || "") : (col.kind === "money" || col.kind === "calc") && col.key in grand ? money(grand[col.key]) : ""}
                  </td>
                ))}
                <td className="no-print" />
              </tr>
            </tbody>
          )}
        </table>
      </div>
    );
  }

  // ---- render
  const cards = [
    ["Total Load Pay", totals.load_pay],
    ["Total Fuel", totals.fuel],
    ["Total Deductions", totals.deduction, totals.tolls ? `plus ${money(totals.tolls)} tolls` : ""],
    ["Total Driver Payments", totals.driver_payment, "Driver Payed column"],
    ["Total Net", totals.net],
    ...(staffGroups.length ? [["Office Staff Pay", staffTotals.driver_payment, "Separate from driver totals"]] : []),
    ["Total Paid", paidAll, staffTotals.paid_amount ? "Drivers and office staff" : "", "good"],
    ["Outstanding / Not Paid", outstandingAll, unpaid ? `Owed to ${unpaid} ${unpaid === 1 ? "person" : "people"}` : totals.driver_payment || staffTotals.driver_payment ? "Everyone is paid" : "", outstandingAll > 0 ? "bad" : "good"],
    ...(receiptCompanies.length ? [["Pay Received", receivedTotal, notReceived ? `${notReceived} compan${notReceived === 1 ? "y" : "ies"} not fully received` : "All received"]] : [])
  ];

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
          <p>Creating it copies your companies, drivers and office staff ({drivers.filter(d => d.active).length} rows). All payment numbers start blank; earlier weeks stay as they are. The current week is created automatically.</p>
          {mayEdit ? (
            <button className="btn primary" onClick={createWeek} disabled={create.busy}><Plus /> Create weekly payment sheet</button>
          ) : <p className="muted">{!can("payroll.history") && addDays(weekStart, 13) < today ? "Your account can't view previous weeks." : "Your account can't create this sheet. Ask an administrator."}</p>}
        </div>
      ) : (
        <>
          {pastLocked && can("payroll.edit") && (
            <div className="notice no-print"><Lock /><span>This is a previous week, so it's view only for your account.</span></div>
          )}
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

          {mayDrivers && missing.length > 0 && (
            <div className="notice no-print">
              <UserPlus />
              <span>{missing.length} active driver{missing.length === 1 ? " isn't" : "s aren't"} on this week's sheet: {missing.slice(0, 4).map(d => d.name).join(", ")}{missing.length > 4 ? "…" : ""}</span>
              <button className="btn small" onClick={addMissing} disabled={busy === "missing"}>Add to this week</button>
            </div>
          )}

          {groups.length > 0 && renderTable(groups, columns, l => computeLine(l, formulas), { grand: totals })}

          {staffGroups.length > 0 && (
            <div className="section-gap">{renderTable(staffGroups, STAFF_COLUMNS, computeStaff, { staff: true })}</div>
          )}

          {receiptCompanies.length > 0 && !filtered && (
            <div className="sheet-wrap receipts section-gap">
              <table className="pay-sheet">
                <colgroup><col className="col-r-company" /><col className="col-r-amount" /><col className="col-r-status" /><col className="col-r-date" /><col className="col-r-note" /></colgroup>
                <tbody className="company">
                  <tr className="company-head">
                    <th colSpan={5}><div className="company-bar"><span className="company-name">COMPANY PAYMENTS RECEIVED</span>
                      <span className="company-meta">{fmtWeek(weekStart)}</span></div></th>
                  </tr>
                  <tr className="col-head">
                    <th>Company</th><th className="k-money">Pay Received</th><th>Pay Received Status</th><th>Date Received</th><th>Note</th>
                  </tr>
                  {receiptCompanies.map((c, i) => {
                    const rc = receipts.find(r => r.company_id === c.id);
                    const [, label, tone] = receiptInfo(rc?.status);
                    const dis = !mayEdit || !rc;
                    const r = 5000 + i;
                    return (
                      <tr key={c.id} className={`line ${tone}`}>
                        <td className="driver-info"><span className="cell-text strong">{c.name}</span></td>
                        <td className="k-money">
                          <AmountInput value={rc?.amount ?? null} kind="money" disabled={dis} r={r} c="r_amount" label={`Pay received, ${c.name}`}
                            onChange={v => patchReceipt(rc, { amount: v })} />
                        </td>
                        <td className="k-status">
                          <select className={`status-select ${tone}`} value={rc?.status || "not_received"} disabled={dis} data-r={r} data-c="r_status"
                            aria-label={`Pay received status, ${c.name}`} onChange={e => patchReceipt(rc, { status: e.target.value })}>
                            {RECEIPT_STATUS.map(([v, lab]) => <option key={v} value={v}>{lab}</option>)}
                          </select>
                          <span className="print-only">{label}</span>
                        </td>
                        <td>
                          <input type="date" className="cell-input date" value={rc?.received_date || ""} disabled={dis} data-r={r} data-c="r_date"
                            aria-label={`Date received, ${c.name}`} onChange={e => patchReceipt(rc, { received_date: e.target.value || null })} />
                        </td>
                        <td>
                          <TextInput value={rc?.notes} disabled={!mayNote || !rc} r={r} c="r_notes" label={`Note, ${c.name}`} onChange={v => patchReceipt(rc, { notes: v || null })} />
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="totals">
                    <td><b>Total received</b></td>
                    <td className="k-money">{money(receivedTotal)}</td>
                    <td colSpan={3} className="left muted-cell">{notReceived ? `${notReceived} compan${notReceived === 1 ? "y" : "ies"} not fully received` : "All received"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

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
            {mayDelete && allEmpty && (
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
      {editingPct && (() => {
        const company = companyById[editingPct];
        if (!company) return null;
        return (
          <PctDialog company={company} gl={lines.filter(l => l.company_id === company.id)} weekStart={weekStart}
            isPastWeek={!!week && week.week_end < today} laterWeeks={laterWeekIds.length}
            defaultPct={company.default_pct ?? settings?.default_pct ?? 12}
            onApply={(pct, scope) => applyPct(company, pct, scope)} onClose={() => setEditingPct(null)} />
        );
      })()}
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
