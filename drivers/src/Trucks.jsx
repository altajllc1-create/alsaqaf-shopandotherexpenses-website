import React, { useMemo, useState } from "react";
import { Download, Pencil, Plus, Power, Search, Trash2, UserPlus } from "lucide-react";
import { TRUCK_COLS, downloadCsv, expiryState, fleet, fleetRpc, fmtDate, run, today, truckStatus } from "./lib.js";
import { Confirm, ErrorNote, Modal, PageHeader, Badge, Chips, Dash, Facts, Section, SortHead, StatusSelect, sortRows, useAction, useLoad } from "./ui.jsx";
import { ActivityList, Columns, ExpiryFilter, matchesExpiry } from "./premium.jsx";

const ORDER = ["complete", "valid", "ready", "cab", "installed", "temporary", "checking", "pending",
  "expired", "incomplete", "not_ready", "no_registration", "none", "not_installed", "no_inspection"];

function Expiry({ date }) {
  if (!date) return <span className="muted">—</span>;
  const s = expiryState(date);
  return <span className={s ? `date ${s}` : "date"} title={s === "expired" ? "Expired" : s === "soon" ? "Expires within 30 days" : ""}>{fmtDate(date)}</span>;
}

const COLUMNS = ["Truck", "VIN & plate", ...TRUCK_COLS.map(c => c[1]), "Driver", "Notes"];
// Dates sit under the status they belong to.
const DATE_FOR = { registration: "registration_expiration", inspection: "inspection_expiration" };
const DATE_LABEL = { registration: "Reg. exp.", inspection: "Insp. exp." };

/** Ask why, warn about the driver, then make the truck inactive. */
function MakeInactive({ truck: t, onClose, onSaved }) {
  const [reason, setReason] = useState("");
  const act = useAction();
  async function save(e) {
    e.preventDefault();
    const ok = await act.run(() => run(fleet("truck").update({ active: false, inactive_reason: reason.trim() || null }).eq("id", t.id).select("id").single()));
    if (ok) onSaved();
  }
  return (
    <Modal title={`Make unit ${t.unit_number} inactive`} sub="Nothing is deleted. You can make it active again any time." onClose={onClose}>
      <form onSubmit={save}>
        <div className="reasons">{["In repair", "Out of service", "Parked", "Sold"].map(r => <button key={r} type="button" className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}</div>
        <label>Reason (optional)<input value={reason} maxLength={200} onChange={e => setReason(e.target.value)} placeholder="Pick one above or type your own" /></label>
        <p className="hint">Its reminders stop and it leaves the active list.</p>
        {t.driver_names && <div className="warning"><div><b>{t.driver_names} will no longer have this truck.</b><span>You can assign another unit afterwards.</span></div></div>}
        <ErrorNote error={act.error} />
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={act.busy}><Power /> Make inactive</button></div>
      </form>
    </Modal>
  );
}

function AssignDriver({ truck: t, onClose, onSaved }) {
  const drivers = useLoad(() => run(fleet("driver_list").select("id,name,driver_number,truck_id,unit_number").eq("active", true).order("name")), []);
  const now = t.driver_ids?.length === 1 ? t.driver_ids[0] : "";
  const [pick, setPick] = useState(now);
  const act = useAction();
  const chosen = (drivers.data || []).find(d => d.id === pick);
  async function save(e) {
    e.preventDefault();
    const ok = await act.run(() => fleetRpc("assign_truck", { p_truck: t.id, p_driver: pick || null }));
    if (ok !== undefined) onSaved();
  }
  return (
    <Modal title={`Driver for unit ${t.unit_number}`} sub={t.driver_names ? `Now: ${t.driver_names}` : "No driver now"} onClose={onClose}>
      <form onSubmit={save}>
        <label>Driver<select value={pick} onChange={e => setPick(e.target.value)} autoFocus>
          <option value="">— No driver —</option>
          {(drivers.data || []).map(d => <option key={d.id} value={d.id}>{d.name}{d.unit_number && d.truck_id !== t.id ? ` · has unit ${d.unit_number}` : d.unit_number ? "" : " · no truck"}</option>)}
        </select></label>
        {t.driver_names && pick !== now && <p className="hint">{t.driver_names} will no longer have unit {t.unit_number}.</p>}
        {chosen?.unit_number && chosen.truck_id !== t.id && <p className="hint">{chosen.name} moves here from unit {chosen.unit_number}.</p>}
        <ErrorNote error={drivers.error || act.error} />
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={act.busy || drivers.loading}>Save</button></div>
      </form>
    </Modal>
  );
}

function TruckDetail({ onActive, onAssign, truck: t, manage, canLog, go, onStatus, onEdit, onDelete, onClose }) {
  const alerts = t.active ? [["Registration", t.registration_expiration], ["Inspection", t.inspection_expiration]].filter(x => expiryState(x[1])) : [];
  return (
    <Modal title={`Unit ${t.unit_number}`} sub={[[t.year, t.make, t.model].filter(Boolean).join(" "), t.active ? t.driver_names || "Available" : "Inactive truck"].filter(Boolean).join(" · ")} onClose={onClose} wide>
      <div className="profile">
        {alerts.length > 0 && <div className="profile-alert">{alerts.map(([l, x]) => (
          <Badge key={l} tone={expiryState(x) === "expired" ? "red" : "yellow"} label={`${l} ${expiryState(x) === "expired" ? "expired" : "expires"} ${fmtDate(x)}`} />))}</div>}
        {!t.active && <div className="off-note"><Power /> <span><b>Inactive{t.inactive_since ? ` since ${fmtDate(t.inactive_since)}` : ""}</b>{t.inactive_reason ? ` · ${t.inactive_reason}` : ""}</span></div>}
        <Section title="Truck status" className="whole">
          <div className="checks">
            {TRUCK_COLS.map(([k, l, opts]) => (
              <div key={k} className="check"><span>{l}</span>
                <StatusSelect label={l} value={t[k]} options={opts.includes(t[k]) ? opts : [t[k], ...opts]} describe={truckStatus} disabled={!manage} onChange={v => onStatus(k, v)} /></div>
            ))}
          </div>
        </Section>
        <Section title="Truck">
          <Facts rows={[["Unit Number", <b key="u">{t.unit_number}</b>], ["Year", t.year], ["Make", t.make], ["Model", t.model]]} />
        </Section>
        <Section title="Registration & inspection">
          <Facts rows={[["VIN", t.vin && <span className="mono">{t.vin}</span>], ["Plate Number", t.plate_number && <span className="mono">{t.plate_number}</span>], ["Registration Exp.", <Expiry key="r" date={t.registration_expiration} />], ["Inspection Exp.", <Expiry key="i" date={t.inspection_expiration} />]]} />
        </Section>
        <Section title="Assigned driver">
          {!t.active ? <p className="muted">Inactive trucks have no driver.</p> : !t.driver_ids?.length ? <span className="tag ok">Available</span> : t.driver_ids.length === 1
            ? <button className="row-link go" onClick={() => go("drivers", { open: t.driver_ids[0] })}>{t.driver_names}</button>
            : <p>{t.driver_names} <span className="tag warn">Shared</span></p>}
          {manage && t.active && <div className="profile-actions"><button className="btn" onClick={onAssign}><UserPlus /> {t.driver_ids?.length ? "Change driver" : "Assign driver"}</button></div>}
        </Section>
        <Section title="Notes" className={canLog ? "half" : "whole"}><p className="app-exp">{t.notes || "No notes."}</p></Section>
        {canLog && <Section title="Change history" className="half"><ActivityList entityId={t.id} /></Section>}
      </div>
      {manage && <div className="modal-actions"><button className="btn ghost-danger push" onClick={onDelete}><Trash2 /> Delete</button><button className="btn" onClick={onActive}><Power /> {t.active ? "Make inactive" : "Make active"}</button><button className="btn primary" onClick={onEdit}><Pencil /> Edit truck</button></div>}
    </Modal>
  );
}

export function Trucks({ can, intent = {}, go, onChanged, canLog }) {
  const manage = can("fleet.manage");
  const [tick, setTick] = useState(0);
  const trucks = useLoad(() => run(fleet("truck_list").select("*").order("unit_number")), [tick]);
  const [q, setQ] = useState("");
  const [ready, setReady] = useState(intent.ready || "");
  const [exp, setExp] = useState("");
  const [view, setView] = useState(intent.open || null);
  const [sort, setSort] = useState({ key: "unit_number", dir: "asc" });
  const [form, setForm] = useState(intent.add && manage ? {} : null);
  const [del, setDel] = useState(null);
  const [off, setOff] = useState(null);
  const [assign, setAssign] = useState(null);
  const [active, setActive] = useState(intent.active || "active");
  const [local, setLocal] = useState({});
  const act = useAction();
  const reload = () => {
    setLocal({});
    setTick(x => x + 1);
    onChanged?.();
  };

  const list = useMemo(() => (trucks.data || []).map(t => ({ ...t, ...local[t.id] })), [trucks.data, local]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const f = list.filter(t => {
      if (needle && ![t.unit_number, t.vin, t.plate_number, t.make, t.model, t.driver_names].some(v => (v || "").toLowerCase().includes(needle))) return false;
      if (active === "active" ? !t.active : active === "inactive" ? t.active : false) return false;
      if (!matchesExpiry(exp, t.registration_expiration, t.inspection_expiration)) return false;
      const tones = TRUCK_COLS.map(([k]) => truckStatus(t[k])[1]);
      if (ready === "ready" && tones.some(x => x !== "green")) return false;
      if (ready === "attention" && tones.every(x => x === "green")) return false;
      if (ready === "available" && (!t.active || Number(t.active_drivers) > 0)) return false;
      if (ready === "assigned" && Number(t.active_drivers) === 0) return false;
      return true;
    });
    return sortRows(f, sort, (r, k) => (TRUCK_COLS.some(c => c[0] === k) ? ORDER.indexOf(r[k]) : r[k]));
  }, [list, q, ready, sort, exp, active]);

  async function setStatus(t, col, value) {
    setLocal(l => ({ ...l, [t.id]: { ...l[t.id], [col]: value } }));
    const ok = await act.run(() => run(fleet("truck").update({ [col]: value }).eq("id", t.id).select("id")));
    if (!ok) setLocal(l => ({ ...l, [t.id]: { ...l[t.id], [col]: t[col] } }));
    else onChanged?.();
  }

  function exportCsv() {
    const header = ["Unit Number", "VIN", "Year", "Make", "Model", "Plate Number", ...TRUCK_COLS.map(c => c[1]), "Registration Expiration", "Inspection Expiration", "Assigned Driver", "Notes", "Active", "Inactive Since", "Inactive Reason"];
    const rows = shown.map(t => [t.unit_number, t.vin, t.year, t.make, t.model, t.plate_number,
      ...TRUCK_COLS.map(([k]) => truckStatus(t[k])[0].toUpperCase()), fmtDate(t.registration_expiration), fmtDate(t.inspection_expiration), t.driver_names, t.notes, t.active ? "Yes" : "No", fmtDate(t.inactive_since), t.inactive_reason]);
    downloadCsv(`trucks-${today()}.csv`, header, rows);
  }

  const viewing = view && list.find(t => t.id === view);
  const live = list.filter(t => (active === "all" ? true : active === "active" ? t.active : !t.active));
  const activeCount = list.filter(t => t.active).length;
  const available = list.filter(t => t.active && Number(t.active_drivers) === 0).length;
  const switchActive = t => (t.active ? setOff(t) : act.run(async () => { await run(fleet("truck").update({ active: true }).eq("id", t.id).select("id").single()); reload(); }));

  return (
    <>
      <PageHeader title="Truck Information" sub={`${activeCount} active · ${list.length - activeCount} inactive · ${available} available`}>
        <button className="btn" onClick={exportCsv} disabled={!shown.length}><Download /> Export</button>
        {manage && <button className="btn primary" onClick={() => setForm({})}><Plus /> Add truck</button>}
      </PageHeader>

      {off && <MakeInactive truck={off} onClose={() => setOff(null)} onSaved={() => { setOff(null); reload(); }} />}
      {assign && <AssignDriver truck={assign} onClose={() => setAssign(null)} onSaved={() => { setAssign(null); reload(); }} />}
      {viewing && !off && !assign && <TruckDetail onActive={() => switchActive(viewing)} onAssign={() => setAssign(viewing)} truck={viewing} manage={manage} canLog={canLog} go={go} onClose={() => setView(null)} onStatus={(k, v) => setStatus(viewing, k, v)}
        onEdit={() => { setForm(viewing); setView(null); }} onDelete={() => { setDel(viewing); setView(null); }} />}

      <section className="panel">
        <Chips items={[
          ["expired", live.filter(x => matchesExpiry("expired", x.registration_expiration, x.inspection_expiration)).length, "red", exp === "expired", () => setExp(exp === "expired" ? "" : "expired")],
          ["expiring in 30 days", live.filter(x => matchesExpiry("soon", x.registration_expiration, x.inspection_expiration)).length, "yellow", exp === "soon", () => setExp(exp === "soon" ? "" : "soon")],
          ["need attention", live.filter(x => TRUCK_COLS.some(([k]) => truckStatus(x[k])[1] !== "green")).length, "yellow", ready === "attention", () => setReady(ready === "attention" ? "" : "attention")],
          ["available", available, "green", ready === "available", () => setReady(ready === "available" ? "" : "available")]
        ]} />
        <div className="toolbar">
          <div className="search">
            <Search />
            <input placeholder="Search unit, VIN, plate or driver…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search trucks" />
          </div>
          <select value={ready} onChange={e => setReady(e.target.value)} aria-label="Truck filter">
            <option value="">Any status</option>
            <option value="ready">Fully ready (all green)</option>
            <option value="attention">Needs attention</option>
            <option value="available">Available (no driver)</option>
            <option value="assigned">Assigned</option>
          </select>
          <select value={active} onChange={e => setActive(e.target.value)} aria-label="Active trucks">
            <option value="active">Active trucks</option><option value="inactive">Inactive trucks</option><option value="all">All trucks</option>
          </select>
          <ExpiryFilter value={exp} onChange={setExp} />
          {(q || ready || exp || active !== "active") && <button className="btn" onClick={() => { setQ(""); setReady(""); setExp(""); setActive("active"); }}>Clear</button>}
          <Columns table="trucks" names={COLUMNS} />
          <span className="count">{shown.length} shown</span>
        </div>
        <ErrorNote error={trucks.error || act.error} />

        <div className="table-wrap">
          <table className="fit cards tbl-trucks">
            <thead>
              <tr>
                <SortHead cols={[["unit_number", "Unit"], ["year", "Year"], ["make", "Make"], ["model", "Model"]]} sort={sort} setSort={setSort} />
                <SortHead cols={[["vin", "VIN"], ["plate_number", "Plate"]]} sort={sort} setSort={setSort} />
                {TRUCK_COLS.map(c => <SortHead key={c[0]} cols={DATE_FOR[c[0]] ? [[c[0], c[1]], [DATE_FOR[c[0]], DATE_LABEL[c[0]]]] : [[c[0], c[1]]]} sort={sort} setSort={setSort} />)}
                <SortHead cols={[["driver_names", "Driver"]]} sort={sort} setSort={setSort} />
                <th>Notes</th>
                {manage && <th aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {shown.map(t => (
                <tr key={t.id} className={t.active ? "clickable" : "clickable inactive"} onClick={() => setView(t.id)}>
                  <td><div><b className="unit">{t.unit_number}</b>{!t.active && <span className="tag">Inactive</span>}<small>{[t.year, t.make, t.model].filter(Boolean).join(" ") || "—"}</small></div></td>
                  <td><div><span className="mono">{t.vin || <Dash />}</span><small>{t.plate_number ? <>Plate <span className="mono">{t.plate_number}</span></> : "No plate"}</small></div></td>
                  {TRUCK_COLS.map(([k, l, opts]) => (
                    <td key={k}><div>
                      <StatusSelect label={`${l} for unit ${t.unit_number}`} value={t[k]} options={opts.includes(t[k]) ? opts : [t[k], ...opts]}
                        describe={truckStatus} disabled={!manage} onChange={v => setStatus(t, k, v)} />
                      {DATE_FOR[k] && <small><Expiry date={t[DATE_FOR[k]]} /></small>}
                    </div></td>
                  ))}
                  <td>{t.driver_names ? <span>{t.driver_names}{Number(t.active_drivers) > 1 && <span className="tag warn">Shared</span>}</span> : t.active ? <span className="tag ok">Available</span> : <span className="muted">{t.inactive_reason || "Inactive"}</span>}</td>
                  <td className="note-cell">{t.notes || <Dash />}</td>
                  {manage && (
                    <td className="row-actions" onClick={e => e.stopPropagation()}>
                      <button className="icon-btn tiny" aria-label={`Edit unit ${t.unit_number}`} onClick={() => setForm(t)}><Pencil /></button>
                      <button className="icon-btn tiny" title={t.active ? "Make inactive" : "Make active"} aria-label={`Make unit ${t.unit_number} ${t.active ? "inactive" : "active"}`} onClick={() => switchActive(t)}><Power /></button>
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
