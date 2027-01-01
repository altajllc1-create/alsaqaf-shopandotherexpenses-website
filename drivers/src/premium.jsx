import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Bell, BellOff, CheckCircle2, Columns3, Download, Plus, Printer, Search, SlidersHorizontal, Truck, User } from "lucide-react";
import { HIRING_COLS, TRUCK_COLS, downloadCsv, expiryState, fleet, fmtDate, hiringStatus, run, today, truckStatus } from "./lib.js";
import { Badge, ErrorNote, Modal, PageHeader, useLoad } from "./ui.jsx";

// Personal choices (theme, layout, columns, reminders) stay in this browser.
export function usePref(key, initial) {
  const k = `fleet.${key}`;
  const [v, setV] = useState(() => {
    try { return JSON.parse(localStorage.getItem(k)) ?? initial; } catch { return initial; }
  });
  useEffect(() => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } }, [k, v]);
  return [v, setV];
}

const daysTo = d => {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(`${d}T00:00:00`) - t) / 86400000);
};
export const when = n => (n < 0 ? `Expired ${-n} day${n === -1 ? "" : "s"} ago` : n === 0 ? "Expires today" : `${n} day${n === 1 ? "" : "s"} left`);
const openChecks = d => HIRING_COLS.filter(([k]) => d[k] === "pending" || d[k] === "incomplete");

export function expirations(drivers, trucks) {
  const out = [];
  const add = (page, r, name, what, field, contact) => r[field] && out.push({ id: `${r.id}:${what}:${r[field]}`, page, open: r.id, name, what, field, date: r[field], days: daysTo(r[field]), phone: contact?.phone, contact: contact?.name });
  for (const d of drivers) if (d.active) {
    add("drivers", d, d.name, "CDL", "cdl_expiration", d);
    add("drivers", d, d.name, "Medical card", "medical_card_expiration", d);
  }
  for (const t of trucks) if (t.active) {
    const driver = drivers.find(d => d.active && d.truck_id === t.id);
    add("trucks", t, `Unit ${t.unit_number}`, "Registration", "registration_expiration", driver);
    add("trucks", t, `Unit ${t.unit_number}`, "Inspection", "inspection_expiration", driver);
  }
  return out.sort((a, b) => a.days - b.days);
}

const ExpRow = ({ x, go, children }) => (
  <li>
    <button className="att-row" onClick={() => go(x.page, { open: x.open })}>
      {x.page === "drivers" ? <User /> : <Truck />}
      <span><b>{x.name}</b><small>{x.what} · {fmtDate(x.date)}</small></span>
      <Badge label={when(x.days)} tone={x.days < 0 ? "red" : x.days <= 30 ? "yellow" : "gray"} />
    </button>
    {children}
  </li>
);

// ------------------------------------------------------------- notifications
export function Notifications({ items, go }) {
  const [open, setOpen] = useState(false);
  const [windowDays, setWindowDays] = usePref("reminderDays", 30);
  const [snoozed, setSnoozed] = usePref("snoozed", {});
  const box = useRef(null);
  useEffect(() => {
    const out = e => !box.current?.contains(e.target) && setOpen(false);
    const esc = e => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", out);
    window.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", out); window.removeEventListener("keydown", esc); };
  }, []);
  const due = items.filter(x => x.days <= windowDays);
  const live = due.filter(x => !(snoozed[x.id] > Date.now()));
  return (
    <div className="pop-wrap" ref={box}>
      <button className="icon-btn" aria-label={`Reminders: ${live.length}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Bell />{live.length > 0 && <span className="bell-count">{live.length}</span>}
      </button>
      {open && (
        <div className="pop notif">
          <div className="pop-head"><b>Reminders</b>
            <select value={windowDays} onChange={e => setWindowDays(Number(e.target.value))} aria-label="Remind me">
              {[14, 30, 60, 90].map(n => <option key={n} value={n}>{n} days ahead</option>)}
            </select>
          </div>
          <ul className="att-list">
            {live.map(x => (
              <ExpRow key={x.id} x={x} go={(...a) => { setOpen(false); go(...a); }}>
                <button className="icon-btn tiny" title="Hide for 7 days" aria-label={`Hide ${x.name} ${x.what} for 7 days`}
                  onClick={() => setSnoozed({ ...snoozed, [x.id]: Date.now() + 7 * 86400000 })}><BellOff /></button>
              </ExpRow>
            ))}
          </ul>
          {!live.length && <p className="all-clear"><CheckCircle2 /> Nothing needs a reminder.</p>}
          {due.length > live.length && <button className="link-button" onClick={() => setSnoozed({})}>Show {due.length - live.length} hidden</button>}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------- search everything / quick actions
export function Palette({ drivers, trucks, pages, actions, go, onClose }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    const hit = (...v) => v.some(x => String(x ?? "").toLowerCase().includes(s));
    const cmds = [...actions.map(a => ({ ...a, kind: "Action" })), ...pages.map(([k, l, I]) => ({ label: l, Icon: I, kind: "Page", run: () => go(k) }))]
      .filter(c => hit(c.label));
    if (!s) return cmds;
    return [
      ...drivers.filter(d => hit(d.name, d.driver_number, d.phone, d.cdl_number, d.unit_number))
        .map(d => ({ label: d.name, note: [d.driver_number && `#${d.driver_number}`, d.unit_number && `Unit ${d.unit_number}`, !d.active && "Inactive"].filter(Boolean).join(" · "), Icon: User, kind: "Driver", run: () => go("drivers", { open: d.id }) })),
      ...trucks.filter(t => hit(t.unit_number, t.vin, t.plate_number, t.make, t.model, t.driver_names))
        .map(t => ({ label: `Unit ${t.unit_number}`, note: [t.year, t.make, t.plate_number, t.driver_names].filter(Boolean).join(" · "), Icon: Truck, kind: "Truck", run: () => go("trucks", { open: t.id }) })),
      ...cmds
    ].slice(0, 12);
  }, [q, drivers, trucks, pages, actions, go]);
  const pick = r => { if (r) { onClose(); r.run(); } };
  function key(e) {
    if (e.key === "ArrowDown") { e.preventDefault(); setAt(i => Math.min(i + 1, results.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setAt(i => Math.max(i - 1, 0)); }
    if (e.key === "Enter") { e.preventDefault(); pick(results[at]); }
    if (e.key === "Escape") onClose();
  }
  return (
    <div className="modal-backdrop top" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search">
        <div className="palette-in"><Search /><input autoFocus value={q} onChange={e => { setQ(e.target.value); setAt(0); }} onKeyDown={key} placeholder="Find a driver, truck, VIN, plate, phone or page…" aria-label="Search everything" /></div>
        <ul>
          {results.map((r, i) => (
            <li key={`${r.kind}${r.label}${i}`}><button className={i === at ? "on" : ""} onMouseMove={() => setAt(i)} onClick={() => pick(r)}>
              <r.Icon /><span><b>{r.label}</b>{r.note && <small>{r.note}</small>}</span><em>{r.kind}</em>
            </button></li>
          ))}
        </ul>
        {!results.length && <p className="empty">Nothing found for “{q}”.</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------- dashboard
const WIDGETS = [["numbers", "Key numbers"], ["expirations", "Expiring soon"], ["hiring", "Hiring items still open"], ["trucks", "Truck readiness"], ["activity", "Recent activity"]];

export function Dashboard({ go, data, loading, error, canLog }) {
  const { drivers, items } = data;
  const trucks = data.trucks.filter(t => t.active);
  const [layout, setLayout] = usePref("dashboard", WIDGETS.map(w => ({ key: w[0], on: true })));
  const [editing, setEditing] = useState(false);
  const order = [...layout.filter(l => WIDGETS.some(w => w[0] === l.key)), ...WIDGETS.filter(w => !layout.some(l => l.key === w[0])).map(w => ({ key: w[0], on: true }))];
  const title = k => WIDGETS.find(w => w[0] === k)[1];
  const move = (i, by) => { const n = [...order]; [n[i], n[i + by]] = [n[i + by], n[i]]; setLayout(n); };

  const active = drivers.filter(d => d.active);
  const open = active.map(d => ({ d, list: openChecks(d) })).filter(x => x.list.length).sort((a, b) => b.list.length - a.list.length);
  const openCount = open.reduce((n, x) => n + x.list.length, 0);
  const due = items.filter(x => x.days <= 60);
  const free = trucks.filter(t => Number(t.active_drivers) === 0).length;
  const stats = [
    ["Total Drivers", drivers.length, "drivers", { active: "all" }],
    ["Active Drivers", active.length, "drivers"],
    ["Total Trucks", data.trucks.length, "trucks", { active: "all" }, trucks.length < data.trucks.length ? `${data.trucks.length - trucks.length} inactive` : ""],
    ["Available Trucks", free, "trucks", { ready: "available" }],
    ["Pending Hiring Requirements", openCount, "drivers", null, openCount ? `${open.length} driver${open.length === 1 ? "" : "s"} with open items` : "All caught up"]
  ];
  const body = {
    numbers: () => (
      <div className="stats">
        {stats.map(([label, value, to, intent, note], i) => (
          <button key={label} className={i === 4 && value ? "stat attention" : "stat"} onClick={() => go(to, intent)}>
            <span className="stat-label">{label}</span><span className="stat-value">{loading ? "–" : value}</span>{note && !loading && <span className="stat-note">{note}</span>}
          </button>
        ))}
      </div>
    ),
    expirations: () => due.length
      ? <><ul className="att-list">{due.slice(0, 7).map(x => <ExpRow key={x.id} x={x} go={go} />)}</ul>{due.length > 7 && <button className="link-button" onClick={() => go("renewals")}>See all {due.length}</button>}</>
      : <p className="all-clear"><CheckCircle2 /> Nothing expires in the next 60 days.</p>,
    hiring: () => open.length
      ? <ul className="att-list">{open.slice(0, 7).map(({ d, list }) => (
          <li key={d.id}><button className="att-row" onClick={() => go("drivers", { open: d.id })}><User /><span><b>{d.name}</b><small>{list.map(c => c[1]).join(", ")}</small></span><Badge label={`${list.length} open`} tone="yellow" /></button></li>))}</ul>
      : <p className="all-clear"><CheckCircle2 /> Every active driver is complete.</p>,
    trucks: () => (
      <ul className="bars">{TRUCK_COLS.map(([k, l]) => {
        const ok = trucks.filter(t => truckStatus(t[k])[1] === "green").length;
        return <li key={k}><span>{l}</span><div className="bar"><i style={{ width: `${trucks.length ? (ok / trucks.length) * 100 : 0}%` }} /></div><b>{ok} of {trucks.length}</b></li>;
      })}</ul>
    ),
    activity: () => <ActivityList limit={6} />
  };
  return (
    <>
      <PageHeader title="Dashboard" sub="What needs you today.">
        <button className="btn" onClick={() => setEditing(true)}><SlidersHorizontal /> Customize</button>
      </PageHeader>
      <ErrorNote error={error} />
      <div className="widgets">
        {order.filter(w => w.on && (w.key !== "activity" || canLog)).map(w => w.key === "numbers"
          ? <div key={w.key} className="full-row">{body.numbers()}</div>
          : <section key={w.key} className="panel"><h2 className="panel-title">{title(w.key)}</h2>{loading ? <p className="muted">Loading…</p> : body[w.key]()}</section>)}
      </div>
      {editing && (
        <Modal title="Customize dashboard" sub="Choose what you see and in what order. Saved on this device." onClose={() => setEditing(false)}>
          <ul className="arrange">
            {order.map((w, i) => (
              <li key={w.key}>
                <label className="check-label"><input type="checkbox" checked={w.on} onChange={() => setLayout(order.map(x => (x.key === w.key ? { ...x, on: !x.on } : x)))} />{title(w.key)}</label>
                <button className="icon-btn tiny" aria-label={`Move ${title(w.key)} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></button>
                <button className="icon-btn tiny" aria-label={`Move ${title(w.key)} down`} disabled={i === order.length - 1} onClick={() => move(i, 1)}><ArrowDown /></button>
              </li>
            ))}
          </ul>
          <div className="modal-actions"><button className="btn push" onClick={() => setLayout(WIDGETS.map(w => ({ key: w[0], on: true })))}>Reset</button><button className="btn primary" onClick={() => setEditing(false)}>Done</button></div>
        </Modal>
      )}
    </>
  );
}

// ------------------------------------------------------------- activity history
const ENTITY = { driver: "Driver", truck: "Truck", hiring_link: "Hiring link", driver_note: "Driver note" };
const FIELD = { truck_id: "Assigned unit", nys_inspection: "NY & KY", stickers: "Signs", ssn_last4: "SSN", ...Object.fromEntries([...HIRING_COLS, ...TRUCK_COLS].map(c => [c[0], c[1]])) };
const field = k => FIELD[k] || k.replace(/_/g, " ").replace(/^./, c => c.toUpperCase()).replace("Cdl", "CDL").replace("Vin", "VIN");
const val = v => (v === null || v === undefined || v === "" ? "empty" : /^\d{4}-\d\d-\d\d$/.test(v) ? fmtDate(v) : v === "true" ? "yes" : v === "false" ? "no" : String(v).replace(/_/g, " "));
const describe = c => Object.entries(c || {}).map(([k, x]) => (x.hidden ? `${field(k)} changed` : `${field(k)}: ${val(x.from)} → ${val(x.to)}`)).join(" · ");
const stamp = ts => new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export function ActivityList({ limit = 20, entityId, rows }) {
  const own = useLoad(() => {
    if (rows) return Promise.resolve(rows);
    let query = fleet("activity").select("*").order("id", { ascending: false }).limit(limit);
    if (entityId) query = query.eq("entity_id", entityId);
    return run(query);
  }, [entityId, limit, rows]);
  const list = rows || own.data || [];
  return (
    <>
      <ErrorNote error={own.error} />
      <ul className="activity">
        {list.map(a => (
          <li key={a.id}><i className={a.action} /><div><b>{ENTITY[a.entity] || a.entity}{entityId ? "" : ` ${a.label || ""}`} {a.action}</b>
            {a.action === "changed" && <span>{describe(a.changes)}</span>}<small>{a.actor_name || "System"} · {stamp(a.at)}</small></div></li>
        ))}
      </ul>
      {!own.loading && !own.error && !list.length && <p className="muted">No changes recorded yet.</p>}
    </>
  );
}

export function Activity() {
  const [q, setQ] = useState("");
  const [entity, setEntity] = useState("");
  const [max, setMax] = useState(200);
  const log = useLoad(() => {
    let query = fleet("activity").select("*").order("id", { ascending: false }).limit(max);
    if (entity) query = query.eq("entity", entity);
    return run(query);
  }, [entity, max]);
  const s = q.trim().toLowerCase();
  const rows = useMemo(() => (log.data || []).filter(a => !s || [a.label, a.actor_name, describe(a.changes)].some(v => (v || "").toLowerCase().includes(s))), [log.data, s]);
  return (
    <>
      <PageHeader title="Activity" sub="Every change: who made it, and when. Entries can't be edited.">
        <button className="btn" disabled={!rows.length} onClick={() => downloadCsv(`activity-${today()}.csv`, ["When", "Who", "Type", "Name", "Action", "Details"],
          rows.map(a => [stamp(a.at), a.actor_name, ENTITY[a.entity], a.label, a.action, describe(a.changes)]))}><Download /> Export</button>
      </PageHeader>
      <section className="panel">
        <div className="toolbar">
          <div className="search"><Search /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, person or change…" aria-label="Search activity" /></div>
          <select value={entity} onChange={e => setEntity(e.target.value)} aria-label="Type"><option value="">Everything</option>{Object.entries(ENTITY).map(([k, l]) => <option key={k} value={k}>{l}s</option>)}</select>
          <span className="count">{rows.length} shown</span>
        </div>
        <ErrorNote error={log.error} />
        {log.data && <ActivityList rows={rows} />}
        {log.data?.length === max && <button className="link-button" onClick={() => setMax(max + 200)}>Load older changes</button>}
      </section>
    </>
  );
}

// ------------------------------------------------------------- reports
export function Reports({ data, loading, error }) {
  const { drivers, items } = data;
  const trucks = useMemo(() => data.trucks.filter(t => t.active), [data.trucks]);
  const [pick, setPick] = useState("exp");
  const reports = useMemo(() => {
    const active = drivers.filter(d => d.active);
    const miss = (r, pairs) => pairs.filter(([k]) => !r[k]).map(p => p[1]).join(", ");
    return [
      ["exp", "Expirations", "Everything expired or expiring in the next 90 days", ["Name", "Item", "Date", "Status"], items.filter(x => x.days <= 90).map(x => [x.name, x.what, fmtDate(x.date), when(x.days)])],
      ["hiring", "Hiring compliance", "Every hiring check for active drivers", ["Driver #", "Driver", ...HIRING_COLS.map(c => c[1]), "Open items"], active.map(d => [d.driver_number, d.name, ...HIRING_COLS.map(([k]) => hiringStatus(d[k])[0]), openChecks(d).length])],
      ["truck", "Truck compliance", "Status and dates for every truck", ["Unit", ...TRUCK_COLS.map(c => c[1]), "Reg. exp.", "Inspection exp."], trucks.map(t => [t.unit_number, ...TRUCK_COLS.map(([k]) => truckStatus(t[k])[0]), fmtDate(t.registration_expiration), fmtDate(t.inspection_expiration)])],
      ["assign", "Assignments", "Who drives what, and which trucks are free", ["Unit", "Truck", "Plate", "Driver"], trucks.map(t => [t.unit_number, [t.year, t.make, t.model].filter(Boolean).join(" "), t.plate_number, t.driver_names || "Available"])],
      ["missing", "Missing information", "Blank fields that should be filled in", ["Type", "Name", "Missing"], [
        ...active.map(d => ["Driver", d.name, miss(d, [["phone", "Phone"], ["cdl_number", "CDL number"], ["cdl_expiration", "CDL expiration"], ["medical_card_expiration", "Medical card expiration"], ["date_of_birth", "Date of birth"]])]),
        ...trucks.map(t => ["Truck", `Unit ${t.unit_number}`, miss(t, [["vin", "VIN"], ["plate_number", "Plate"], ["registration_expiration", "Registration expiration"], ["inspection_expiration", "Inspection expiration"]])])
      ].filter(r => r[2])],
      ["inactive", "Inactive", "Trucks and drivers that are not in use", ["Type", "Name", "Since", "Reason"], [
        ...data.trucks.filter(t => !t.active).map(t => ["Truck", `Unit ${t.unit_number}`, fmtDate(t.inactive_since), t.inactive_reason]),
        ...drivers.filter(d => !d.active).map(d => ["Driver", d.name, "", ""])]]
    ];
  }, [drivers, trucks, items, data.trucks]);
  const [key, title, sub, head, rows] = reports.find(r => r[0] === pick);
  return (
    <>
      <PageHeader title="Reports" sub="Pick a report, then export it or print it to PDF.">
        <button className="btn" disabled={!rows.length} onClick={() => window.print()}><Printer /> Print / PDF</button>
        <button className="btn primary" disabled={!rows.length} onClick={() => downloadCsv(`${key}-report-${today()}.csv`, head, rows)}><Download /> Export</button>
      </PageHeader>
      <ErrorNote error={error} />
      <div className="tabs" role="tablist">{reports.map(r => <button key={r[0]} role="tab" aria-selected={pick === r[0]} onClick={() => setPick(r[0])}>{r[1]} <span>{r[4].length}</span></button>)}</div>
      <section className="panel report">
        <h2 className="panel-title">{title}</h2><p className="muted">{sub} · {fmtDate(today())}</p>
        <div className="table-wrap"><table><thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c === null || c === undefined || c === "" ? "—" : c}</td>)}</tr>)}</tbody></table>
          {!rows.length && <div className="empty">{loading ? "Loading…" : "Nothing to report."}</div>}
        </div>
      </section>
    </>
  );
}

// ------------------------------------------------------------- roles
const ROLE_ROWS = [["See drivers and trucks", "fleet.read"], ["Add, edit and delete", "fleet.manage"], ["Share one truck between drivers", "fleet.override"], ["See full SSN", "driver.ssn"], ["Review driver applications", "applications.manage"], ["See the activity history", "audit.read", "fleet.manage"], ["See Driver Payments", "payroll.read"]];
export function Access({ ctx, can }) {
  return (
    <>
      <PageHeader title="Roles & Access" sub={`You are signed in as: ${(ctx.roles || []).join(", ").replace(/_/g, " ")}`}>
        <a className="btn primary" href="/">Manage users</a>
      </PageHeader>
      <section className="panel"><h2 className="panel-title">What you can do here</h2>
        <ul className="bars access">{ROLE_ROWS.map(([l, ...p]) => { const ok = p.some(can); return <li key={l}><span>{l}</span><Badge label={ok ? "Allowed" : "No access"} tone={ok ? "green" : "gray"} /></li>; })}</ul>
        <p className="muted">Roles are enforced by the database, not only hidden on screen. Add people and change their role on the Users page of the Expenses website; it is the same login.</p>
      </section>
    </>
  );
}

// ------------------------------------------------------------- table columns + phone cards
/** Column chooser; also labels each cell so the table can become cards on a phone. */
export function Columns({ table, names, locked = 1 }) {
  const [hidden, setHidden] = usePref(`cols2.${table}`, []);
  const [open, setOpen] = useState(false);
  const css = names.map((n, i) => {
    const cell = `.tbl-${table} > * > tr > :nth-child(${i + 1})`;
    return `${hidden.includes(n) ? `${cell}{display:none!important}` : ""}@media(max-width:1240px){.tbl-${table} > tbody > tr > td:nth-child(${i + 1})::before{content:"${n}"}}`;
  }).join("");
  return (
    <>
      <style>{css}</style>
      <button type="button" className="btn" onClick={() => setOpen(true)}><Columns3 /> Columns{hidden.length > 0 && ` (${names.length - hidden.length}/${names.length})`}</button>
      {open && (
        <Modal title="Choose columns" sub="Hidden columns stay in the record and in exports." onClose={() => setOpen(false)}>
          <div className="col-pick">{names.slice(locked).map(n => <label key={n} className="check-label"><input type="checkbox" checked={!hidden.includes(n)} onChange={() => setHidden(hidden.includes(n) ? hidden.filter(x => x !== n) : [...hidden, n])} />{n}</label>)}</div>
          <div className="modal-actions"><button className="btn push" onClick={() => setHidden([])}>Show all</button><button className="btn primary" onClick={() => setOpen(false)}>Done</button></div>
        </Modal>
      )}
    </>
  );
}

export const matchesExpiry = (filter, ...dates) => !filter || (filter === "missing" ? dates.some(d => !d) : dates.some(d => expiryState(d) === filter));
export const ExpiryFilter = ({ value, onChange }) => (
  <select value={value} onChange={e => onChange(e.target.value)} aria-label="Expiration dates">
    <option value="">Any expiration</option><option value="expired">Expired</option><option value="soon">Expires within 30 days</option><option value="missing">Date missing</option>
  </select>
);
