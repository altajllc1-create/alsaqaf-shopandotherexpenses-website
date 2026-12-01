import React, { useState } from "react";
import { DatabaseBackup, FileJson, FileSpreadsheet, RotateCcw, Save } from "lucide-react";
import {
  compileSet, computeLine, DAYS, DEFAULT_FORMULAS, download, FORMULA_STEPS, HIDEABLE, INPUT_VARS, money, pay, payRpc, run,
  visibleColumns
} from "./lib.js";
import { ErrorNote, PageHeader, useAction } from "./ui.jsx";
import { exportBackup } from "./exporters.js";
import { fetchAll } from "./History.jsx";

const SAMPLE = { load_pay: 5000, pct: 12, fuel: 900, deduction: 150, tolls: 60, credit: 100, driver_payment: 1800, paid_amount: 1000, blocks: 4 };

function Formulas({ settings, editable, onSaved }) {
  const act = useAction();
  const [f, setF] = useState(() => ({ ...DEFAULT_FORMULAS, ...(settings.formulas || {}) }));
  const [scope, setScope] = useState("current");
  const [sample, setSample] = useState(SAMPLE);
  const [saved, setSaved] = useState("");
  const { errors, manualDriverPayment } = compileSet(f);
  const result = Object.keys(errors).length ? null : computeLine(sample, f);
  const changed = JSON.stringify({ ...DEFAULT_FORMULAS, ...(settings.formulas || {}) }) !== JSON.stringify(f);

  async function save() {
    setSaved("");
    const ok = await act.run(() => payRpc("save_formulas", { p_formulas: f, p_scope: scope }));
    if (ok !== undefined) {
      setSaved(scope === "new" ? "Saved. New weeks will use these formulas." : scope === "current" ? "Saved, and applied to this week and future weeks." : "Saved, and applied to every week.");
      onSaved();
    }
  }

  return (
    <section className="panel settings-block">
      <h2>Payment formulas</h2>
      <p className="hint">Set these to match your Google Sheet. Use the names on the right, <code>+ - * /</code>, brackets, and <code>min()</code>, <code>max()</code>, <code>round(x, 2)</code>. Each formula can use the ones above it.</p>
      <div className="formula-layout">
        <div className="formula-fields">
          {FORMULA_STEPS.map(([k, label, help]) => (
            <label key={k}>
              <span className="label-row">{label} <code className="var">{k}</code></span>
              <input className={`mono-input${errors[k] ? " invalid" : ""}`} value={f[k]} disabled={!editable}
                placeholder={k === "driver_payment" ? "Empty = type it in on the sheet" : ""}
                onChange={e => setF(s => ({ ...s, [k]: e.target.value }))} />
              {errors[k] ? <span className="field-error">{errors[k]}</span> : help ? <span className="hint">{help}</span> : null}
            </label>
          ))}
        </div>
        <aside className="formula-side">
          <h3>Names you can use</h3>
          <ul className="vars">
            {Object.entries(INPUT_VARS).map(([k, v]) => <li key={k}><code>{k}</code> {v}</li>)}
            {FORMULA_STEPS.map(([k, v]) => <li key={k}><code>{k}</code> {v}</li>)}
          </ul>
          <h3>Try it</h3>
          <div className="sample">
            {[["load_pay", "Load Pay"], ["pct", "%"], ["fuel", "Fuel"], ["deduction", "Deduction"], ["tolls", "Tolls"], ["credit", "Credit"],
              ...(manualDriverPayment ? [["driver_payment", "Driver Payment"]] : []), ["paid_amount", "Paid"]].map(([k, label]) => (
              <label key={k}>{label}
                <input type="number" step="0.01" value={sample[k]} onChange={e => setSample(s => ({ ...s, [k]: e.target.value === "" ? 0 : Number(e.target.value) }))} />
              </label>
            ))}
          </div>
          {result && (
            <dl className="sample-out">
              {FORMULA_STEPS.map(([k, label]) => <React.Fragment key={k}><dt>{label}</dt><dd className={result[k] < 0 ? "neg" : ""}>{money(result[k])}</dd></React.Fragment>)}
            </dl>
          )}
        </aside>
      </div>
      {editable && (
        <div className="settings-actions">
          <label className="inline">Apply to
            <select value={scope} onChange={e => setScope(e.target.value)}>
              <option value="new">New weeks only</option>
              <option value="current">This week and future weeks</option>
              <option value="all">Every week, including past weeks</option>
            </select>
          </label>
          <button className="btn" type="button" onClick={() => setF({ ...DEFAULT_FORMULAS })}><RotateCcw /> Starting formulas</button>
          <button className="btn primary" type="button" onClick={save} disabled={act.busy || Object.keys(errors).length > 0 || (!changed && scope === "new")}><Save /> Save formulas</button>
        </div>
      )}
      {scope === "all" && editable && <p className="hint warn-text">“Every week” recalculates past weeks too, which changes their totals.</p>}
      <ErrorNote error={act.error} />
      {saved && <div className="success" role="status">{saved}</div>}
    </section>
  );
}

function General({ settings, editable, mayPct, onSaved }) {
  const act = useAction();
  const [pct, setPct] = useState(settings.default_pct);
  const [dow, setDow] = useState(settings.week_start_dow);
  const [hidden, setHidden] = useState(new Set(settings.hidden_columns || []));
  const [saved, setSaved] = useState(false);
  async function save(e) {
    e.preventDefault();
    setSaved(false);
    const ok = await act.run(() => run(pay("settings").update({ default_pct: Number(pct), week_start_dow: Number(dow), hidden_columns: [...hidden] })
      .eq("tenant_id", settings.tenant_id)));
    if (ok !== undefined) {
      setSaved(true);
      onSaved();
    }
  }
  const toggle = k => setHidden(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  return (
    <form className="panel settings-block" onSubmit={save}>
      <h2>Sheet</h2>
      <div className="grid g2 narrow">
        <label>Default percentage
          <span className="suffix-input"><input type="number" min="0" max="100" step="0.001" value={pct} disabled={!editable || !mayPct} onChange={e => setPct(e.target.value)} required /><span>%</span></span>
          <span className="hint">Used for new weeks. A company can have its own, and you can change any driver's rate on the sheet.</span>
        </label>
        <label>Weeks start on
          <select value={dow} disabled={!editable} onChange={e => setDow(e.target.value)}>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
          <span className="hint">For example, Sunday gives Nov 15 – Nov 21.</span>
        </label>
      </div>
      <h3>Columns on the sheet</h3>
      <div className="col-checks">
        {HIDEABLE.map(c => (
          <label key={c.key} className="check-label">
            <input type="checkbox" checked={!hidden.has(c.key)} disabled={!editable} onChange={() => toggle(c.key)} /> {c.key === "pct_amount" ? "Percentage amount (12%)" : c.label}
          </label>
        ))}
      </div>
      <ErrorNote error={act.error} />
      {saved && <div className="success" role="status">Saved.</div>}
      {editable && <div className="settings-actions"><button className="btn primary" disabled={act.busy}><Save /> Save</button></div>}
    </form>
  );
}

function Backup({ settings, companies, drivers }) {
  const act = useAction();
  async function load() {
    const [weeks, lines, receipts] = await Promise.all([
      run(pay("week").select("*").order("week_start")),
      fetchAll(() => pay("line").select("*").order("id")),
      fetchAll(() => pay("company_receipt").select("*").order("id"))
    ]);
    return { weeks, lines, receipts };
  }
  const stamp = new Date().toISOString().slice(0, 10);
  return (
    <section className="panel settings-block">
      <h2>Backup</h2>
      <p className="hint">Everything is saved in the database automatically. Download a copy any time to keep your own backup.</p>
      <div className="settings-actions start">
        <button className="btn" disabled={act.busy} onClick={() => act.run(async () => {
          const { weeks, lines, receipts } = await load();
          const receiptsByWeek = {};
          for (const r of receipts) (receiptsByWeek[r.week_id] ||= []).push(r);
          const linesByWeek = {};
          for (const l of lines) (linesByWeek[l.week_id] ||= []).push(l);
          for (const k in linesByWeek) linesByWeek[k].sort((a, b) => (a.sort - b.sort) || String(a.truck_number || "~").localeCompare(String(b.truck_number || "~"), undefined, { numeric: true }));
          await exportBackup({ weeks, linesByWeek, receiptsByWeek, companies, drivers, columns: visibleColumns({ hidden_columns: [] }, true), defaultPct: settings.default_pct });
        })}><FileSpreadsheet /> Full backup (Excel)</button>
        <button className="btn" disabled={act.busy} onClick={() => act.run(async () => {
          const { weeks, lines, receipts } = await load();
          const body = JSON.stringify({ exported_at: new Date().toISOString(), settings, companies, drivers, weeks, lines, company_receipts: receipts }, null, 2);
          download(`driver-payments-backup-${stamp}.json`, new Blob([body], { type: "application/json" }));
        })}><FileJson /> Full backup (JSON)</button>
      </div>
      <ErrorNote error={act.error} />
    </section>
  );
}

export function Settings({ can, settings, companies, drivers, reloadOrg }) {
  const editable = can("payroll.settings");
  if (!settings) return null;
  return (
    <>
      <PageHeader title="Settings" sub={editable ? "Formulas, percentage, week start and backups." : "Your account can view these settings but not change them."} />
      <General settings={settings} editable={editable} mayPct={can("payroll.pct")} onSaved={reloadOrg} />
      <Formulas settings={settings} editable={editable} onSaved={reloadOrg} />
      <Backup settings={settings} companies={companies} drivers={drivers} />
      <p className="hint backup-note"><DatabaseBackup /> Weeks and payment lines that hold numbers can't be deleted, and drivers or companies with history are archived instead of deleted.</p>
    </>
  );
}
