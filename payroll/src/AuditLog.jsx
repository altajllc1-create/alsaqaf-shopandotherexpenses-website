import React, { useEffect, useState } from "react";
import { COLUMNS, pay, run } from "./lib.js";
import { ErrorNote, PageHeader } from "./ui.jsx";
import { LEVELS, PERMISSIONS } from "./Users.jsx";

const PAGE = 100;
const FILTERS = [["", "Everything"], ["payments", "Payments and weeks"], ["companies", "Companies, drivers and settings"], ["user", "Users and logins"]];
const ENTITIES = { payments: ["line", "company_receipt", "week"], companies: ["company", "driver", "settings"], user: ["user"] };
const ENTITY = { line: "payment", company_receipt: "pay received", week: "week", company: "company", driver: "driver", settings: "settings" };
const VERB = { insert: "Added", update: "Edited", delete: "Deleted" };
const ACTIONS = {
  login: "Signed in", user_added: "Added user", user_changed: "Changed user", user_enabled: "Enabled user", user_disabled: "Disabled user",
  user_removed: "Removed user", authenticator_reset: "Reset authenticator", link_sent: "Created setup link", password_set: "Used setup link"
};
const FIELDS = {
  ...Object.fromEntries(COLUMNS.map(c => [c.key, c.label])),
  pct: "Percentage", default_pct: "Percentage", amount: "Pay received", received_date: "Date received", name: "Name", active: "Active", sort: "Order",
  week_start: "Week start", week_start_dow: "Week starts on", hidden_columns: "Hidden columns", formulas: "Formulas", kind: "Section type",
  level: "Permission level", permissions: "Permissions", email: "Email"
};
const HIDE = new Set(["week_id", "company_id", "driver_id", "fleet_driver_id"]);
const PERM = Object.fromEntries(PERMISSIONS.map(p => [p[0], p[1]]));

function show(key, v) {
  if (v === null || v === undefined || v === "") return "empty";
  if (key === "level") return LEVELS[v]?.label || v;
  if (Array.isArray(v)) return v.map(x => PERM[x] || x).join(", ") || "none";
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k} = ${x || "typed in"}`).join("; ");
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v).replace(/_/g, " ");
}

export function AuditLog() {
  const [filter, setFilter] = useState("");
  const [state, setState] = useState({ rows: [], more: false, loading: true, error: "" });

  async function load(before, f) {
    let q = pay("audit_log").select("*").order("id", { ascending: false }).limit(PAGE);
    if (ENTITIES[f]) q = q.in("entity", ENTITIES[f]);
    if (before) q = q.lt("id", before);
    return run(q);
  }
  useEffect(() => {
    let live = true;
    setState({ rows: [], more: false, loading: true, error: "" });
    load(null, filter)
      .then(rows => live && setState({ rows, more: rows.length === PAGE, loading: false, error: "" }))
      .catch(e => live && setState({ rows: [], more: false, loading: false, error: e.message }));
    return () => { live = false; };
  }, [filter]);
  async function more() {
    setState(s => ({ ...s, loading: true }));
    try {
      const rows = await load(state.rows[state.rows.length - 1].id, filter);
      setState(s => ({ ...s, rows: [...s.rows, ...rows], more: rows.length === PAGE, loading: false }));
    } catch (e) {
      setState(s => ({ ...s, loading: false, error: e.message }));
    }
  }

  return (
    <>
      <PageHeader title="Audit Log" sub="Who changed what, and when. Entries can't be edited or deleted." />
      <ErrorNote error={state.error} />
      <div className="toolbar">
        <select value={filter} onChange={e => setFilter(e.target.value)} aria-label="Show">
          {FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      <section className="panel flush">
        <div className="table-wrap">
          <table className="list audit">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Changes</th></tr></thead>
            <tbody>
              {!state.rows.length && <tr><td colSpan={4} className="empty">{state.loading ? "Loading…" : "Nothing recorded yet."}</td></tr>}
              {state.rows.map(r => (
                <tr key={r.id}>
                  <td>{new Date(r.at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</td>
                  <td><b>{r.actor_name}</b></td>
                  <td className="wrap">{ACTIONS[r.action] || `${VERB[r.action] || r.action} ${ENTITY[r.entity] || r.entity}`}
                    {r.label && !(r.action === "login") && r.label !== "Settings" && <small className="sub">{r.label}</small>}</td>
                  <td className="wrap">
                    {Object.entries(r.changes || {}).filter(([k]) => !HIDE.has(k)).map(([k, [a, b]]) => (
                      <div key={k}><span className="muted">{FIELDS[k] || k}:</span> {r.action === "delete" ? show(k, a) : r.action === "insert" || a === null ? show(k, b) : <>{show(k, a)} → {show(k, b)}</>}</div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {state.more && <div className="load-more"><button className="btn" onClick={more} disabled={state.loading}>{state.loading ? "Loading…" : "Show older entries"}</button></div>}
    </>
  );
}
