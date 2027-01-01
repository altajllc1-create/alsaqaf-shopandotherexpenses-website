import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Copy, Download, MessageSquare, Phone, Power, Eye, EyeOff, Pencil, Plus, Search, StickyNote, Trash2 } from "lucide-react";
import {
  HIRING, HIRING_COLS, downloadCsv, expiryState, fleet, fmtDate, hiringStatus, maskSsn, run, today, truckLabel
} from "./lib.js";
import { Badge, Confirm, ErrorNote, Modal, PageHeader, Chips, Dash, Facts, Section, SortHead, StatusSelect, sortRows, useAction, useLoad } from "./ui.jsx";
import { ActivityList, Columns, ExpiryFilter, matchesExpiry } from "./premium.jsx";

const STATUS_KEYS = HIRING.map(h => h[0]);
const statusOrder = v => STATUS_KEYS.indexOf(v);

function Expiry({ date }) {
  const s = expiryState(date);
  if (!date) return <span className="muted">—</span>;
  return <span className={s ? `date ${s}` : "date"} title={s === "expired" ? "Expired" : s === "soon" ? "Expires within 30 days" : ""}>{fmtDate(date)}</span>;
}

function SsnCell({ driver, canSee }) {
  const [full, setFull] = useState(null);
  const act = useAction();
  if (!driver.ssn_last4) return <span className="muted">—</span>;
  if (!canSee) return <span className="mono">{maskSsn(driver.ssn_last4)}</span>;
  return (
    <span className="ssn" onClick={e => e.stopPropagation()}>
      <span className="mono">{full || maskSsn(driver.ssn_last4)}</span>
      <button type="button" className="icon-btn tiny" aria-label={full ? "Hide SSN" : "Show SSN"} disabled={act.busy}
        onClick={() => (full ? setFull(null) : act.run(async () => {
          const r = await run(fleet("driver_ssn").select("ssn").eq("driver_id", driver.id).maybeSingle());
          setFull(r?.ssn || null);
        }))}>
        {full ? <EyeOff /> : <Eye />}
      </button>
    </span>
  );
}

const COLUMNS = ["Driver", "Truck", ...HIRING_COLS.map(c => c[1]), "CDL", "Medical card", "Birth date & SSN"];

export function Drivers({ can, intent = {}, go, onChanged, canLog }) {
  const manage = can("fleet.manage");
  const [tick, setTick] = useState(0);
  const drivers = useLoad(() => run(fleet("driver_list").select("*").order("name")), [tick]);
  const trucks = useLoad(() => run(fleet("truck_list").select("*").order("unit_number")), [tick]);
  const [noteTick, setNoteTick] = useState(0);
  const noteRows = useLoad(() => run(fleet("driver_note").select("driver_id")), [tick, noteTick]);
  const noteCount = useMemo(() => {
    const m = {};
    for (const r of noteRows.data || []) m[r.driver_id] = (m[r.driver_id] || 0) + 1;
    return m;
  }, [noteRows.data]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [check, setCheck] = useState("");
  const [active, setActive] = useState(intent.active || "active");
  const [exp, setExp] = useState("");
  const [sort, setSort] = useState({ key: "driver_number", dir: "asc" });
  const [form, setForm] = useState(intent.add && manage ? {} : null);
  const [view, setView] = useState(intent.open || null);
  const [del, setDel] = useState(null);
  const [swap, setSwap] = useState(null);
  const [local, setLocal] = useState({});
  const act = useAction();
  const reload = () => { setTick(x => x + 1); onChanged?.(); };

  useEffect(() => setLocal({}), [drivers.data]);
  const list = useMemo(() => (drivers.data || []).map(d => ({ ...d, ...local[d.id] })), [drivers.data, local]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const cols = check ? [check] : HIRING_COLS.map(c => c[0]);
    const filtered = list.filter(d => {
      if (active === "active" && !d.active) return false;
      if (active === "inactive" && d.active) return false;
      if (needle && ![d.name, d.driver_number, d.unit_number, d.cdl_number, d.phone, d.vin].some(v => (v || "").toLowerCase().includes(needle))) return false;
      if (!matchesExpiry(exp, d.cdl_expiration, d.medical_card_expiration)) return false;
      if (status === "open") return cols.some(c => d[c] === "pending" || d[c] === "incomplete");
      if (status === "complete") return cols.every(c => d[c] === "complete" || (!check && d[c] === "not_required"));
      if (status) return cols.some(c => d[c] === status);
      return true;
    });
    return sortRows(filtered, sort, (r, k) => (HIRING_COLS.some(c => c[0] === k) ? statusOrder(r[k]) : r[k]));
  }, [list, q, status, check, active, sort, exp]);

  async function setHiring(d, col, value) {
    setLocal(l => ({ ...l, [d.id]: { ...l[d.id], [col]: value } }));
    const ok = await act.run(() => run(fleet("driver").update({ [col]: value }).eq("id", d.id).select("id")));
    if (!ok) setLocal(l => ({ ...l, [d.id]: { ...l[d.id], [col]: d[col] } }));
    else onChanged?.();
  }

  function exportCsv() {
    const header = ["Driver #", "Driver Name", "Active", ...HIRING_COLS.map(c => c[1]), "Phone Number", "CDL Number", "CDL State",
      "Date of Birth", "CDL Expiration", "Medical Card Expiration", "SSN", "Assigned Unit", "VIN", "Year", "Make", "Model"];
    const rows = shown.map(d => [d.driver_number, d.name, d.active ? "Yes" : "No", ...HIRING_COLS.map(c => hiringStatus(d[c[0]])[0].toUpperCase()),
      d.phone, d.cdl_number, d.cdl_state, fmtDate(d.date_of_birth), fmtDate(d.cdl_expiration), fmtDate(d.medical_card_expiration),
      maskSsn(d.ssn_last4).replace(/•/g, "*"), d.unit_number, d.vin, d.year, d.make, d.model]);
    downloadCsv(`drivers-${today()}.csv`, header, rows);
  }

  const counts = { all: list.length, active: list.filter(d => d.active).length };
  const live = list.filter(x => (active === "all" ? true : active === "active" ? x.active : !x.active));
  const viewing = view && list.find(d => d.id === view);

  return (
    <>
      <PageHeader title="Driver Information" sub={`${counts.active} active · ${counts.all} total`}>
        <button className="btn" onClick={exportCsv} disabled={!shown.length}><Download /> Export</button>
        {manage && <button className="btn primary" onClick={() => setForm({})}><Plus /> Add driver</button>}
      </PageHeader>

      <section className="panel">
        <Chips items={[
          ["expired", live.filter(x => matchesExpiry("expired", x.cdl_expiration, x.medical_card_expiration)).length, "red", exp === "expired", () => setExp(exp === "expired" ? "" : "expired")],
          ["expiring in 30 days", live.filter(x => matchesExpiry("soon", x.cdl_expiration, x.medical_card_expiration)).length, "yellow", exp === "soon", () => setExp(exp === "soon" ? "" : "soon")],
          ["with open hiring checks", live.filter(x => HIRING_COLS.some(([k]) => x[k] === "pending" || x[k] === "incomplete")).length, "yellow", status === "open", () => setStatus(status === "open" ? "" : "open")]
        ]} />
        <div className="toolbar">
          <div className="search">
            <Search />
            <input placeholder="Search name, unit or CDL…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search drivers" />
          </div>
          <select value={status} onChange={e => setStatus(e.target.value)} aria-label="Hiring status">
            <option value="">Any hiring status</option>
            <option value="open">Open (pending or incomplete)</option>
            {HIRING.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select value={check} onChange={e => setCheck(e.target.value)} aria-label="Hiring check">
            <option value="">All checks</option>
            {HIRING_COLS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select value={active} onChange={e => setActive(e.target.value)} aria-label="Active drivers">
            <option value="active">Active drivers</option>
            <option value="inactive">Inactive drivers</option>
            <option value="all">All drivers</option>
          </select>
          <ExpiryFilter value={exp} onChange={setExp} />
          {(q || status || check || exp || active !== "active") && <button className="btn" onClick={() => { setQ(""); setStatus(""); setCheck(""); setExp(""); setActive("active"); }}>Clear</button>}
          <Columns table="drivers" names={COLUMNS} locked={1} />
          <span className="count">{shown.length} shown</span>
        </div>
        <ErrorNote error={drivers.error || trucks.error || act.error} />

        <div className="table-wrap">
          <table className="fit cards tbl-drivers">
            <thead>
              <tr>
                <SortHead cols={[["driver_number", "#"], ["name", "Driver"], ["phone", "Phone"]]} sort={sort} setSort={setSort} />
                <SortHead cols={[["unit_number", "Unit"], ["year", "Year"], ["vin", "VIN"]]} sort={sort} setSort={setSort} />
                {HIRING_COLS.map(c => <SortHead key={c[0]} cols={[c]} sort={sort} setSort={setSort} />)}
                <SortHead cols={[["cdl_number", "CDL"], ["cdl_state", "State"], ["cdl_expiration", "Expires"]]} sort={sort} setSort={setSort} />
                <SortHead cols={[["medical_card_expiration", "Medical exp."]]} sort={sort} setSort={setSort} />
                <SortHead cols={[["date_of_birth", "Birth date, SSN"]]} sort={sort} setSort={setSort} />
              </tr>
            </thead>
            <tbody>
              {shown.map(d => (
                <tr key={d.id} className={d.active ? "clickable" : "clickable inactive"} onClick={() => setView(d.id)}>
                  <td><div className="who"><span className="num">{d.driver_number || "—"}</span><div>
                    <b>{d.name}</b>{!d.active && <span className="tag">Inactive</span>}
                    {noteCount[d.id] > 0 && <span className="tag note" title={`${noteCount[d.id]} note${noteCount[d.id] === 1 ? "" : "s"}`}><StickyNote />{noteCount[d.id]}</span>}
                    <small>{d.phone || "No phone"}</small></div></div></td>
                  <td><div>{d.unit_number ? <><b className="unit">{d.unit_number}</b>{d.year && <span className="soft"> · {d.year}</span>}</> : <span className="muted">Unassigned</span>}{d.truck_shared && <span className="tag warn">Shared</span>}
                    {d.vin && <small className="mono">{d.vin}</small>}</div></td>
                  {HIRING_COLS.map(([k, l]) => (
                    <td key={k}>
                      <StatusSelect label={`${l} for ${d.name}`} value={d[k]} options={STATUS_KEYS} describe={hiringStatus}
                        disabled={!manage} onChange={v => setHiring(d, k, v)} />
                    </td>
                  ))}
                  <td><div><span className="mono">{d.cdl_number || <Dash />}</span>{d.cdl_state && <span className="soft"> {d.cdl_state}</span>}
                    <small><Expiry date={d.cdl_expiration} /></small></div></td>
                  <td><Expiry date={d.medical_card_expiration} /></td>
                  <td><div>{d.date_of_birth ? fmtDate(d.date_of_birth) : <Dash />}<small><SsnCell driver={d} canSee={can("driver.ssn")} /></small></div></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!drivers.loading && !shown.length && (
            <div className="empty">{list.length ? "No drivers match these filters." : "No drivers yet. Add your first driver to get started."}</div>
          )}
        </div>
      </section>

      {swap && (
        <Confirm title={swap.active ? "Make driver inactive" : "Make driver active"} confirmLabel={swap.active ? "Make inactive" : "Make active"} tone="primary" onClose={() => setSwap(null)}
          message={swap.active ? <><b>{swap.name}</b> leaves the active list and reminders stop.{swap.unit_number ? <> Unit <b>{swap.unit_number}</b> becomes available.</> : null} Nothing is deleted.</> : <><b>{swap.name}</b> goes back on the active list without a truck.</>}
          onConfirm={async () => { await run(fleet("driver").update({ active: !swap.active }).eq("id", swap.id).select("id").single()); reload(); }} />
      )}
      {viewing && !swap && (
        <DriverDetail driver={viewing} onActive={() => setSwap(viewing)} go={go} canLog={canLog} can={can} onNotesChanged={() => setNoteTick(x => x + 1)} onClose={() => setView(null)} onHiring={(k, v) => setHiring(viewing, k, v)}
          onEdit={() => { setForm(viewing); setView(null); }} onDelete={() => { setDel(viewing); setView(null); }} />
      )}
      {form && (
        <DriverForm initial={form} trucks={(trucks.data || []).filter(t => t.active || t.id === form.truck_id)} can={can} onClose={() => setForm(null)}
          onSaved={() => { setForm(null); reload(); }} />
      )}
      {del && (
        <Confirm title="Delete driver" confirmLabel="Delete driver" onClose={() => setDel(null)}
          message={<>Permanently delete <b>{del.name}</b>{del.unit_number ? <> and free unit <b>{del.unit_number}</b></> : null}? This can't be undone. To keep their record, edit the driver and mark them inactive instead.</>}
          onConfirm={async () => { await run(fleet("driver").delete().eq("id", del.id).select("id")); reload(); }} />
      )}
    </>
  );
}

function DriverDetail({ onActive, go, canLog, driver: d, can, onClose, onHiring, onEdit, onDelete, onNotesChanged }) {
  const manage = can("fleet.manage");
  const alerts = [["CDL", d.cdl_expiration], ["Medical card", d.medical_card_expiration]].filter(x => expiryState(x[1]));
  return (
    <Modal title={d.name} sub={[d.active ? "Active driver" : "Inactive driver", d.driver_number && `Driver # ${d.driver_number}`, d.unit_number && `Unit ${d.unit_number}`].filter(Boolean).join(" · ")} onClose={onClose} wide>
      <div className="profile">
        {alerts.length > 0 && <div className="profile-alert">{alerts.map(([l, x]) => (
          <Badge key={l} tone={expiryState(x) === "expired" ? "red" : "yellow"} label={`${l} ${expiryState(x) === "expired" ? "expired" : "expires"} ${fmtDate(x)}`} />))}</div>}
        <Section title="Hiring checks" className="whole">
          <div className="checks">
            {HIRING_COLS.map(([k, l]) => (
              <div key={k} className="check"><span>{l}</span>
                <StatusSelect label={l} value={d[k]} options={STATUS_KEYS} describe={hiringStatus} disabled={!manage} onChange={v => onHiring(k, v)} /></div>
            ))}
          </div>
        </Section>
        <Section title="Driver">
          <Facts rows={[["Driver #", d.driver_number], ["Phone Number", d.phone], ["Date of Birth", fmtDate(d.date_of_birth)], ["SSN", <SsnCell key="s" driver={d} canSee={can("driver.ssn")} />]]} />
          {d.phone && <div className="profile-actions">
            <a className="btn" href={`tel:${d.phone}`}><Phone /> Call</a>
            <a className="btn" href={`sms:${d.phone}`}><MessageSquare /> Text</a>
            <button className="btn" onClick={() => navigator.clipboard?.writeText(d.phone)}><Copy /> Copy</button>
          </div>}
        </Section>
        <Section title="License & medical">
          <Facts rows={[["CDL Number", d.cdl_number && <span className="mono">{d.cdl_number}</span>], ["CDL State", d.cdl_state], ["CDL Expiration", <Expiry key="c" date={d.cdl_expiration} />], ["Medical Card Exp.", <Expiry key="m" date={d.medical_card_expiration} />]]} />
        </Section>
        <Section title="Assigned truck">
          {d.truck_id ? <Facts rows={[
            ["Unit", <React.Fragment key="u"><button className="row-link go" onClick={() => go("trucks", { open: d.truck_id })}>{d.unit_number}</button>{d.truck_shared && <span className="tag warn">Shared</span>}</React.Fragment>],
            ["VIN", d.vin && <span className="mono">{d.vin}</span>], ["Year", d.year], ["Make", d.make], ["Model", d.model]]} /> : <p className="muted">No truck assigned.</p>}
        </Section>
        <div className={canLog ? "info half" : "info whole"}><DriverNotes driverId={d.id} manage={manage} onChanged={onNotesChanged} /></div>
        {canLog && <Section title="Change history" className="half"><ActivityList entityId={d.id} /></Section>}
      </div>
      {manage && (
        <div className="modal-actions">
          <button className="btn ghost-danger push" onClick={onDelete}><Trash2 /> Delete</button>
          <button className="btn" onClick={onActive}><Power /> {d.active ? "Make inactive" : "Make active"}</button>
          <button className="btn primary" onClick={onEdit}><Pencil /> Edit driver</button>
        </div>
      )}
    </Modal>
  );
}

function fmtWhen(ts) {
  return new Date(ts).toLocaleString(undefined, { month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function DriverNotes({ driverId, manage, onChanged }) {
  const notes = useLoad(() => run(fleet("driver_note").select("*").eq("driver_id", driverId).order("created_at", { ascending: false })), [driverId]);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(null);
  const [editText, setEditText] = useState("");
  const [del, setDel] = useState(null);
  const act = useAction();
  const done = () => { notes.reload(); onChanged?.(); };

  async function add(e) {
    e.preventDefault();
    const body = text.trim();
    if (!body || act.busy) return;
    const ok = await act.run(() => run(fleet("driver_note").insert({ driver_id: driverId, body }).select("id")));
    if (ok) { setText(""); done(); }
  }
  async function saveEdit(n) {
    const body = editText.trim();
    if (!body) return act.setError("A note can't be empty. Use Delete to remove it.");
    const ok = await act.run(() => run(fleet("driver_note").update({ body }).eq("id", n.id).select("id")));
    if (ok) { setEditing(null); done(); }
  }

  const list = notes.data || [];
  return (
    <div className="notes">
      <h3>Notes{list.length > 0 && <span className="tag">{list.length}</span>}</h3>
      {manage && (
        <form className="note-add" onSubmit={add}>
          <textarea rows={3} maxLength={5000} placeholder="Write a note about this driver…" value={text} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) add(e); }} aria-label="New note" />
          <button className="btn primary" disabled={act.busy || !text.trim()}><Plus /> Add note</button>
        </form>
      )}
      <ErrorNote error={notes.error || act.error} />
      {!notes.loading && !notes.error && !list.length && <p className="muted">No notes yet.</p>}
      <ul className="note-list">
        {list.map(n => (
          <li key={n.id} className="note">
            <div className="note-meta">
              <span><b>{n.author_name || "Unknown"}</b> · {fmtWhen(n.created_at)}{n.updated_at && <span className="muted"> · edited {fmtWhen(n.updated_at)}</span>}</span>
              {manage && editing !== n.id && (
                <span className="note-actions">
                  <button type="button" className="icon-btn tiny" aria-label="Edit note" onClick={() => { setEditing(n.id); setEditText(n.body); act.setError(""); }}><Pencil /></button>
                  <button type="button" className="icon-btn tiny danger" aria-label="Delete note" onClick={() => setDel(n)}><Trash2 /></button>
                </span>
              )}
            </div>
            {editing === n.id ? (
              <div className="note-edit">
                <textarea rows={3} maxLength={5000} value={editText} onChange={e => setEditText(e.target.value)} aria-label="Edit note" autoFocus />
                <div className="note-edit-actions">
                  <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
                  <button type="button" className="btn primary" disabled={act.busy} onClick={() => saveEdit(n)}>Save</button>
                </div>
              </div>
            ) : (
              <p className="note-body">{n.body}</p>
            )}
          </li>
        ))}
      </ul>
      {del && (
        <Confirm title="Delete note" confirmLabel="Delete note" onClose={() => setDel(null)}
          message="Delete this note? This can't be undone."
          onConfirm={async () => { await run(fleet("driver_note").delete().eq("id", del.id).select("id")); done(); }} />
      )}
    </div>
  );
}

const EMPTY = {
  driver_number: "", name: "", active: true, phone: "", cdl_number: "", cdl_state: "", date_of_birth: "", cdl_expiration: "",
  medical_card_expiration: "", truck_id: "", truck_shared: false,
  application: "pending", drug_test: "pending", psp: "pending", mvr: "pending", clearinghouse: "pending"
};

function formatSsn(v) {
  const n = v.replace(/\D/g, "").slice(0, 9);
  return [n.slice(0, 3), n.slice(3, 5), n.slice(5)].filter(Boolean).join("-");
}

function DriverForm({ initial, trucks, can, onClose, onSaved }) {
  const editing = !!initial.id;
  const [f, setF] = useState(() => {
    const base = { ...EMPTY };
    for (const k of Object.keys(EMPTY)) if (initial[k] !== undefined && initial[k] !== null) base[k] = initial[k];
    return base;
  });
  const canSsn = can("driver.ssn");
  const [ssn, setSsn] = useState("");
  const [ssnOrig, setSsnOrig] = useState("");
  const act = useAction();
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));

  useEffect(() => {
    if (!editing || !canSsn) return;
    run(fleet("driver_ssn").select("ssn").eq("driver_id", initial.id).maybeSingle())
      .then(r => { setSsn(r?.ssn || ""); setSsnOrig(r?.ssn || ""); })
      .catch(() => {});
  }, [editing, canSsn, initial.id]);

  const truck = trucks.find(t => t.id === f.truck_id);
  const others = truck ? (truck.driver_ids || []).filter(id => id !== initial.id) : [];
  const taken = f.active && truck && others.length > 0;
  const takenBy = taken ? truck.driver_names.split(", ").filter(n => n !== initial.name).join(", ") || truck.driver_names : "";
  const blocked = taken && !(f.truck_shared && can("fleet.override"));

  async function save(e) {
    e.preventDefault();
    if (canSsn && ssn && !/^\d{3}-\d{2}-\d{4}$/.test(ssn)) return act.setError("SSN must have 9 digits, like 123-45-6789.");
    const p = {
      ...f,
      driver_number: f.driver_number.trim() || null,
      name: f.name.trim(),
      cdl_state: f.cdl_state.trim().toUpperCase() || null,
      truck_id: f.active && f.truck_id ? f.truck_id : null,
      truck_shared: !!(taken && f.truck_shared)
    };
    for (const k of ["phone", "cdl_number", "date_of_birth", "cdl_expiration", "medical_card_expiration"]) p[k] = (p[k] || "").trim() || null;
    const ok = await act.run(async () => {
      const saved = editing
        ? await run(fleet("driver").update(p).eq("id", initial.id).select("id").single())
        : await run(fleet("driver").insert(p).select("id").single());
      if (canSsn && ssn !== ssnOrig) {
        if (ssn) await run(fleet("driver_ssn").upsert({ driver_id: saved.id, ssn }).select("driver_id"));
        else await run(fleet("driver_ssn").delete().eq("driver_id", saved.id).select("driver_id"));
      }
    });
    if (ok) onSaved();
  }

  return (
    <Modal title={editing ? `Edit ${initial.name}` : "Add driver"} onClose={onClose} wide>
      <form onSubmit={save}>
        <div className="grid g4">
          <label>Driver #<input value={f.driver_number} onChange={e => set("driver_number", e.target.value)} /></label>
          <label className="span3">Driver name<input value={f.name} onChange={e => set("name", e.target.value)} required autoFocus /></label>
        </div>

        <h3>Hiring checks</h3>
        <div className="grid g5">
          {HIRING_COLS.map(([k, l]) => (
            <label key={k}>{l}
              <select value={f[k]} onChange={e => set(k, e.target.value)}>
                {HIRING.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
              </select>
            </label>
          ))}
        </div>

        <h3>Driver & CDL details</h3>
        <div className="grid g3">
          <label>Phone number<input type="tel" value={f.phone} onChange={e => set("phone", e.target.value)} /></label>
          <label>CDL number<input value={f.cdl_number} onChange={e => set("cdl_number", e.target.value)} /></label>
          <label>CDL state<input value={f.cdl_state} maxLength={2} placeholder="NY" onChange={e => set("cdl_state", e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))} /></label>
          <label>Date of birth<input type="date" value={f.date_of_birth} onChange={e => set("date_of_birth", e.target.value)} /></label>
          <label>CDL expiration<input type="date" value={f.cdl_expiration} onChange={e => set("cdl_expiration", e.target.value)} /></label>
          <label>Medical card expiration<input type="date" value={f.medical_card_expiration} onChange={e => set("medical_card_expiration", e.target.value)} /></label>
          {canSsn && (
            <label><span className="label-row">SSN <span className="hint-inline">Restricted</span></span>
              <input value={ssn} inputMode="numeric" autoComplete="off" placeholder="123-45-6789" onChange={e => setSsn(formatSsn(e.target.value))} />
            </label>
          )}
        </div>

        <h3>Assigned truck</h3>
        <div className="assign">
          <label>Assigned unit
            <select value={f.active ? f.truck_id : ""} disabled={!f.active} onChange={e => setF(s => ({ ...s, truck_id: e.target.value, truck_shared: false }))}>
              <option value="">— No truck —</option>
              {trucks.map(t => {
                const busy = (t.driver_ids || []).some(id => id !== initial.id);
                return <option key={t.id} value={t.id}>{truckLabel(t)}{busy ? ` · assigned to ${t.driver_names}` : " · available"}</option>;
              })}
            </select>
          </label>
          {truck && f.active && (
            <dl className="truck-preview">
              <dt>VIN</dt><dd className="mono">{truck.vin || "—"}</dd>
              <dt>Year</dt><dd>{truck.year || "—"}</dd>
              <dt>Make</dt><dd>{truck.make || "—"}</dd>
              <dt>Model</dt><dd>{truck.model || "—"}</dd>
            </dl>
          )}
          {!f.active && <p className="hint">Inactive drivers don't hold a truck. Saving frees any truck this driver had.</p>}
          {!trucks.length && <p className="hint">No trucks yet. Add trucks on the Truck Information page.</p>}
        </div>
        {taken && (
          <div className="warning">
            <AlertTriangle />
            <div>
              <b>Unit {truck.unit_number} is already assigned to {takenBy}.</b>
              {can("fleet.override") ? (
                <label className="check-label">
                  <input type="checkbox" checked={f.truck_shared} onChange={e => set("truck_shared", e.target.checked)} />
                  Override and assign it to both drivers
                </label>
              ) : (
                <span>Pick another truck, or ask an owner or manager to override.</span>
              )}
            </div>
          </div>
        )}

        <label className="check-label">
          <input type="checkbox" checked={f.active} onChange={e => set("active", e.target.checked)} />
          Active driver
        </label>

        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={act.busy || blocked}>{editing ? "Save changes" : "Add driver"}</button>
        </div>
      </form>
    </Modal>
  );
}

export { Badge };
