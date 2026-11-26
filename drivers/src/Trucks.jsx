import React, { useMemo, useState } from "react";
import { Download, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { TRUCK_COLS, downloadCsv, expiryState, fleet, fmtDate, run, today, truckStatus } from "./lib.js";
import { Confirm, ErrorNote, Modal, PageHeader, SortTh, StatusSelect, sortRows, useAction, useLoad } from "./ui.jsx";

const ORDER = ["complete", "valid", "ready", "cab", "installed", "temporary", "checking", "pending",
  "expired", "incomplete", "not_ready", "no_registration", "none", "not_installed", "no_inspection"];

function Expiry({ date }) {
  if (!date) return <span className="muted">—</span>;
  const s = expiryState(date);
  return <span className={s ? `date ${s}` : "date"} title={s === "expired" ? "Expired" : s === "soon" ? "Expires within 30 days" : ""}>{fmtDate(date)}</span>;
}

export function Trucks({ can }) {
  const manage = can("fleet.manage");
  const [tick, setTick] = useState(0);
  const trucks = useLoad(() => run(fleet("truck_list").select("*").order("unit_number")), [tick]);
  const [q, setQ] = useState("");
  const [ready, setReady] = useState("");
  const [sort, setSort] = useState({ key: "unit_number", dir: "asc" });
  const [form, setForm] = useState(null);
  const [del, setDel] = useState(null);
  const [local, setLocal] = useState({});
  const act = useAction();
  const reload = () => {
    setLocal({});
    setTick(x => x + 1);
  };

  const list = useMemo(() => (trucks.data || []).map(t => ({ ...t, ...local[t.id] })), [trucks.data, local]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const f = list.filter(t => {
      if (needle && ![t.unit_number, t.vin, t.plate_number, t.make, t.model, t.driver_names].some(v => (v || "").toLowerCase().includes(needle))) return false;
      const tones = TRUCK_COLS.map(([k]) => truckStatus(t[k])[1]);
      if (ready === "ready" && tones.some(x => x !== "green")) return false;
      if (ready === "attention" && tones.every(x => x === "green")) return false;
      if (ready === "available" && Number(t.active_drivers) > 0) return false;
      if (ready === "assigned" && Number(t.active_drivers) === 0) return false;
      return true;
    });
    return sortRows(f, sort, (r, k) => (TRUCK_COLS.some(c => c[0] === k) ? ORDER.indexOf(r[k]) : r[k]));
  }, [list, q, ready, sort]);

  async function setStatus(t, col, value) {
    setLocal(l => ({ ...l, [t.id]: { ...l[t.id], [col]: value } }));
    const ok = await act.run(() => run(fleet("truck").update({ [col]: value }).eq("id", t.id).select("id")));
    if (!ok) setLocal(l => ({ ...l, [t.id]: { ...l[t.id], [col]: t[col] } }));
  }

  function exportCsv() {
    const header = ["Unit Number", "VIN", "Year", "Make", "Model", "Plate Number", ...TRUCK_COLS.map(c => c[1]), "Registration Expiration", "Inspection Expiration", "Assigned Driver", "Notes"];
    const rows = shown.map(t => [t.unit_number, t.vin, t.year, t.make, t.model, t.plate_number,
      ...TRUCK_COLS.map(([k]) => truckStatus(t[k])[0].toUpperCase()), fmtDate(t.registration_expiration), fmtDate(t.inspection_expiration), t.driver_names, t.notes]);
    downloadCsv(`trucks-${today()}.csv`, header, rows);
  }

  const available = list.filter(t => Number(t.active_drivers) === 0).length;

  return (
    <>
      <PageHeader title="Truck Information" sub={`${list.length} truck${list.length === 1 ? "" : "s"} · ${available} available`}>
        <button className="btn" onClick={exportCsv} disabled={!shown.length}><Download /> Export</button>
        {manage && <button className="btn primary" onClick={() => setForm({})}><Plus /> Add truck</button>}
      </PageHeader>

      <section className="panel">
        <div className="toolbar">
          <div className="search">
            <Search />
            <input placeholder="Search unit, VIN, plate or driver…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search trucks" />
          </div>
          <select value={ready} onChange={e => setReady(e.target.value)} aria-label="Truck filter">
            <option value="">All trucks</option>
            <option value="ready">Fully ready (all green)</option>
            <option value="attention">Needs attention</option>
            <option value="available">Available (no driver)</option>
            <option value="assigned">Assigned</option>
          </select>
          <span className="count">{shown.length} shown</span>
        </div>
        <ErrorNote error={trucks.error || act.error} />

        <div className="table-wrap">
          <table className="sheet">
            <thead>
              <tr>
                <SortTh k="unit_number" sort={sort} setSort={setSort} className="sticky-1">Unit Number</SortTh>
                <SortTh k="vin" sort={sort} setSort={setSort}>VIN</SortTh>
                <SortTh k="year" sort={sort} setSort={setSort}>Year</SortTh>
                <SortTh k="make" sort={sort} setSort={setSort}>Make</SortTh>
                <SortTh k="model" sort={sort} setSort={setSort}>Model</SortTh>
                <SortTh k="plate_number" sort={sort} setSort={setSort}>Plate Number</SortTh>
                {TRUCK_COLS.map(([k, l]) => <SortTh key={k} k={k} sort={sort} setSort={setSort}>{l}</SortTh>)}
                <SortTh k="registration_expiration" sort={sort} setSort={setSort}>Reg. Exp.</SortTh>
                <SortTh k="inspection_expiration" sort={sort} setSort={setSort}>Inspection Exp.</SortTh>
                <SortTh k="driver_names" sort={sort} setSort={setSort}>Assigned Driver</SortTh>
                <th>Notes</th>
                {manage && <th aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {shown.map(t => (
                <tr key={t.id}>
                  <td className="sticky-1"><b>{t.unit_number}</b></td>
                  <td className="mono">{t.vin || <span className="muted">—</span>}</td>
                  <td>{t.year || <span className="muted">—</span>}</td>
                  <td>{t.make || <span className="muted">—</span>}</td>
                  <td>{t.model || <span className="muted">—</span>}</td>
                  <td className="mono">{t.plate_number || <span className="muted">—</span>}</td>
                  {TRUCK_COLS.map(([k, l, opts]) => (
                    <td key={k}>
                      <StatusSelect label={`${l} for unit ${t.unit_number}`} value={t[k]} options={opts.includes(t[k]) ? opts : [t[k], ...opts]}
                        describe={truckStatus} disabled={!manage} onChange={v => setStatus(t, k, v)} />
                    </td>
                  ))}
                  <td className="nowrap"><Expiry date={t.registration_expiration} /></td>
                  <td className="nowrap"><Expiry date={t.inspection_expiration} /></td>
                  <td className="driver-cell">{t.driver_names ? <span>{t.driver_names}{Number(t.active_drivers) > 1 && <span className="tag warn">Shared</span>}</span> : <span className="tag ok">Available</span>}</td>
                  <td className="notes" title={t.notes || ""}>{t.notes || <span className="muted">—</span>}</td>
                  {manage && (
                    <td className="row-actions">
                      <button className="icon-btn tiny" aria-label={`Edit unit ${t.unit_number}`} onClick={() => setForm(t)}><Pencil /></button>
                      <button className="icon-btn tiny danger" aria-label={`Remove unit ${t.unit_number}`} onClick={() => setDel(t)}><Trash2 /></button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {!trucks.loading && !shown.length && (
            <div className="empty">{list.length ? "No trucks match these filters." : "No trucks yet. Add your first truck to get started."}</div>
          )}
        </div>
        <p className="legend">
          <span className="badge green">CAB · Complete · Installed · Ready · Valid</span>
          <span className="badge yellow">Temp · Checking · Pending</span>
          <span className="badge red">No registration · None · Not installed · Not ready · Expired · No inspection</span>
        </p>
      </section>

      {form && <TruckForm initial={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); reload(); }} />}
      {del && (
        <Confirm title="Remove truck" confirmLabel="Remove truck" onClose={() => setDel(null)}
          message={<>Permanently remove unit <b>{del.unit_number}</b>?{del.driver_names ? <> It will be unassigned from <b>{del.driver_names}</b>.</> : null} This can't be undone.</>}
          onConfirm={async () => { await run(fleet("truck").delete().eq("id", del.id).select("id")); reload(); }} />
      )}
    </>
  );
}

const EMPTY = {
  unit_number: "", vin: "", year: "", make: "", model: "", plate_number: "", registration_expiration: "", inspection_expiration: "", notes: "",
  registration: "pending", nys_inspection: "pending", stickers: "pending", eld: "pending", inspection: "pending", insurance: "pending"
};

function TruckForm({ initial, onClose, onSaved }) {
  const editing = !!initial.id;
  const [f, setF] = useState(() => {
    const base = { ...EMPTY };
    for (const k of Object.keys(EMPTY)) if (initial[k] !== undefined && initial[k] !== null) base[k] = String(initial[k]);
    return base;
  });
  const act = useAction();
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));

  async function save(e) {
    e.preventDefault();
    const p = { ...f, unit_number: f.unit_number.trim(), vin: f.vin.trim().toUpperCase() || null, year: f.year ? Number(f.year) : null };
    for (const k of ["make", "model", "plate_number", "registration_expiration", "inspection_expiration", "notes"]) p[k] = (p[k] || "").trim() || null;
    if (p.plate_number) p.plate_number = p.plate_number.toUpperCase();
    const ok = await act.run(() => (editing
      ? run(fleet("truck").update(p).eq("id", initial.id).select("id"))
      : run(fleet("truck").insert(p).select("id"))));
    if (ok) onSaved();
  }

  return (
    <Modal title={editing ? `Edit unit ${initial.unit_number}` : "Add truck"}
      sub={editing && initial.driver_names ? `Assigned to ${initial.driver_names}. Changes show on their driver record.` : undefined}
      onClose={onClose} wide>
      <form onSubmit={save}>
        <div className="grid g3">
          <label>Unit number<input value={f.unit_number} onChange={e => set("unit_number", e.target.value)} required autoFocus /></label>
          <label className="span2">VIN<input value={f.vin} maxLength={17} className="mono-input" onChange={e => set("vin", e.target.value.toUpperCase())} /></label>
          <label>Year<input type="number" min="1950" max="2100" value={f.year} onChange={e => set("year", e.target.value)} /></label>
          <label>Make<input value={f.make} onChange={e => set("make", e.target.value)} /></label>
          <label>Model<input value={f.model} onChange={e => set("model", e.target.value)} /></label>
          <label>Plate number<input value={f.plate_number} onChange={e => set("plate_number", e.target.value)} /></label>
          <label>Registration expiration<input type="date" value={f.registration_expiration} onChange={e => set("registration_expiration", e.target.value)} /></label>
          <label>Inspection expiration<input type="date" value={f.inspection_expiration} onChange={e => set("inspection_expiration", e.target.value)} /></label>
        </div>
        <h3>Status</h3>
        <div className="grid g3">
          {TRUCK_COLS.map(([k, l, opts]) => (
            <label key={k}>{l}
              <select value={f[k]} onChange={e => set(k, e.target.value)}>
                {(opts.includes(f[k]) ? opts : [f[k], ...opts]).map(o => <option key={o} value={o}>{truckStatus(o)[0]}</option>)}
              </select>
            </label>
          ))}
        </div>
        <label>Notes<textarea value={f.notes} onChange={e => set("notes", e.target.value)} rows={3} /></label>
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={act.busy}>{editing ? "Save changes" : "Add truck"}</button>
        </div>
      </form>
    </Modal>
  );
}
