import React, { useState } from "react";
import { Building2, Download, Link2, Pencil, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { fleet, pay, payRpc, run, sortCompanies } from "./lib.js";
import { Confirm, ErrorNote, Modal, PageHeader, useAction, useLoad } from "./ui.jsx";
import { DriverForm } from "./Sheet.jsx";

function CompanyForm({ company, can, onClose, onSaved }) {
  const act = useAction();
  const [name, setName] = useState(company?.name || "");
  const [pct, setPct] = useState(company?.default_pct ?? "");
  const [sort, setSort] = useState(company?.sort ?? 0);
  const [kind, setKind] = useState(company?.kind || "trucking");
  async function submit(e) {
    e.preventDefault();
    const row = { name: name.trim(), sort: Number(sort) || 0, kind };
    if (can("payroll.pct")) row.default_pct = pct === "" ? null : Number(pct);
    const ok = await act.run(() => run(company ? pay("company").update(row).eq("id", company.id) : pay("company").insert(row)));
    if (ok !== undefined) {
      onSaved();
      onClose();
    }
  }
  return (
    <Modal title={company ? "Edit company" : "Add company"} onClose={onClose}>
      <form onSubmit={submit} className="form">
        <label>Company name
          <input value={name} onChange={e => setName(e.target.value)} required autoFocus />
        </label>
        <label>Section type
          <select value={kind} onChange={e => setKind(e.target.value)}>
            <option value="trucking">Trucking company (drivers and trucks)</option>
            <option value="staff">Office staff (people paid a set amount, shown at the bottom)</option>
          </select>
        </label>
        <div className="grid g2">
          <label>Percentage for this company
            <input type="number" min="0" max="100" step="0.001" value={pct} placeholder="Use the default" disabled={!can("payroll.pct")} onChange={e => setPct(e.target.value)} />
          </label>
          <label>Order on the sheet
            <input type="number" step="1" value={sort} onChange={e => setSort(e.target.value)} />
          </label>
        </div>
        <p className="hint">Leave the percentage empty to use the default from Settings. A new percentage applies to new weeks; you can still change any driver's rate on the sheet.</p>
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={act.busy}>{company ? "Save" : "Add company"}</button>
        </div>
      </form>
    </Modal>
  );
}

function ImportFleet({ companies, drivers, fleetDrivers, onClose, onDone }) {
  const act = useAction();
  const linked = new Set(drivers.map(d => d.fleet_driver_id).filter(Boolean));
  const names = new Set(drivers.map(d => d.name.trim().toLowerCase()));
  const options = fleetDrivers.filter(d => d.active && !linked.has(d.id));
  const [picked, setPicked] = useState(() => new Set(options.filter(d => !names.has(d.name.trim().toLowerCase())).map(d => d.id)));
  const [companyId, setCompanyId] = useState(companies[0]?.id || "");
  const toggle = id => setPicked(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  async function submit(e) {
    e.preventDefault();
    const rows = options.filter(d => picked.has(d.id)).map(d => ({
      company_id: companyId, name: d.name, truck_number: d.unit_number || null, fleet_driver_id: d.id
    }));
    if (!rows.length) return onClose();
    if ((await act.run(() => run(pay("driver").insert(rows)))) !== undefined) {
      onDone(rows.length);
      onClose();
    }
  }
  return (
    <Modal title="Add drivers from Driver Information" sub="Brings in the name and assigned truck number from your Drivers & Fleet website." onClose={onClose} wide>
      <form onSubmit={submit} className="form">
        {options.length === 0 ? <p className="empty">Every active driver in Driver Information is already here.</p> : (
          <>
            <label>Add them to
              <select value={companyId} onChange={e => setCompanyId(e.target.value)}>
                {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <div className="pick-head">
              <span>{picked.size} of {options.length} selected</span>
              <button type="button" className="link" onClick={() => setPicked(new Set(options.map(d => d.id)))}>Select all</button>
              <button type="button" className="link" onClick={() => setPicked(new Set())}>Select none</button>
            </div>
            <div className="pick-list">
              {options.map(d => (
                <label key={d.id} className="check-label pick">
                  <input type="checkbox" checked={picked.has(d.id)} onChange={() => toggle(d.id)} />
                  <span className="pick-truck">{d.unit_number || "—"}</span>
                  <span>{d.name}</span>
                  {names.has(d.name.trim().toLowerCase()) && <span className="tag warn">same name already here</span>}
                </label>
              ))}
            </div>
          </>
        )}
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          {options.length > 0 && <button className="btn primary" disabled={act.busy || !picked.size}>Add {picked.size} driver{picked.size === 1 ? "" : "s"}</button>}
        </div>
      </form>
    </Modal>
  );
}

export function Companies({ can, companies, drivers, reloadOrg }) {
  const manage = can("payroll.companies");
  const fleetDrivers = useLoad(async () => (can("fleet.read")
    ? run(fleet("driver_list").select("id, name, unit_number, active").order("name")) : []), []);
  const [showArchived, setShowArchived] = useState(false);
  const [editCompany, setEditCompany] = useState(null); // {} = new
  const [editDriver, setEditDriver] = useState(null);   // { company_id } or a driver
  const [removeCompany, setRemoveCompany] = useState(null);
  const [removeDriver, setRemoveDriver] = useState(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  const act = useAction();

  const fleetById = Object.fromEntries((fleetDrivers.data || []).map(d => [d.id, d]));
  const outOfDate = drivers.filter(d => d.active && d.fleet_driver_id && fleetById[d.fleet_driver_id]
    && (fleetById[d.fleet_driver_id].unit_number || null) !== (d.truck_number || null));
  const visible = sortCompanies(companies.filter(c => showArchived || c.active));
  const archivedCount = companies.filter(c => !c.active).length + drivers.filter(d => !d.active).length;

  async function saveDriver(row) {
    if (editDriver?.id) await run(pay("driver").update(row).eq("id", editDriver.id));
    else await run(pay("driver").insert(row));
    reloadOrg();
  }
  async function syncTrucks() {
    const ok = await act.run(async () => {
      for (const d of outOfDate) await run(pay("driver").update({ truck_number: fleetById[d.fleet_driver_id].unit_number || null }).eq("id", d.id));
    });
    if (ok !== undefined) {
      setMessage(`Updated ${outOfDate.length} truck number${outOfDate.length === 1 ? "" : "s"} from Driver Information.`);
      reloadOrg();
    }
  }
  async function restore(table, id) {
    if ((await act.run(() => run(pay(table).update({ active: true }).eq("id", id)))) !== undefined) reloadOrg();
  }

  return (
    <>
      <PageHeader title="Companies & Drivers" sub="Each company gets its own section on the weekly sheet. Changes carry into this week and future weeks; past weeks keep what they had.">
        {manage && can("fleet.read") && <button className="btn" onClick={() => setImporting(true)}><Download /> From Driver Information</button>}
        {manage && <button className="btn primary" onClick={() => setEditCompany({})}><Plus /> Add company</button>}
      </PageHeader>
      <ErrorNote error={act.error || fleetDrivers.error} />
      {message && <div className="success" role="status">{message}</div>}

      {manage && outOfDate.length > 0 && (
        <div className="notice">
          <RefreshCw />
          <span>{outOfDate.length} truck number{outOfDate.length === 1 ? " differs" : "s differ"} from Driver Information ({outOfDate.slice(0, 3).map(d => `${d.name}: ${d.truck_number || "none"} → ${fleetById[d.fleet_driver_id].unit_number || "none"}`).join("; ")}{outOfDate.length > 3 ? "…" : ""}).</span>
          <button className="btn small" onClick={syncTrucks} disabled={act.busy}>Update truck numbers</button>
        </div>
      )}

      {archivedCount > 0 && (
        <label className="check-label archived-toggle">
          <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} /> Show archived ({archivedCount})
        </label>
      )}

      <div className="company-list">
        {visible.map(c => {
          const list = drivers.filter(d => d.company_id === c.id && (showArchived || d.active))
            .sort((a, b) => (a.sort - b.sort) || String(a.truck_number || "~").localeCompare(String(b.truck_number || "~"), undefined, { numeric: true }) || a.name.localeCompare(b.name));
          return (
            <section key={c.id} className={`panel flush company-card${c.active ? "" : " archived"}`}>
              <div className="company-card-head">
                <Building2 />
                <div className="push">
                  <h2>{c.name}{!c.active && <span className="tag">Archived</span>}</h2>
                  <small>{drivers.filter(d => d.company_id === c.id && d.active).length} active {c.kind === "staff" ? "people · office staff" : "drivers"}{c.default_pct !== null ? ` · ${+Number(c.default_pct).toFixed(3)}%` : ""}</small>
                </div>
                {manage && c.active && <button className="btn small" onClick={() => setEditDriver({ company_id: c.id })}><Plus /> {c.kind === "staff" ? "Person" : "Driver"}</button>}
                {manage && c.active && <button className="icon-btn" aria-label={`Edit ${c.name}`} onClick={() => setEditCompany(c)}><Pencil /></button>}
                {manage && c.active && <button className="icon-btn danger" aria-label={`Remove ${c.name}`} onClick={() => setRemoveCompany(c)}><Trash2 /></button>}
                {manage && !c.active && <button className="btn small" onClick={() => restore("company", c.id)}><RotateCcw /> Restore</button>}
              </div>
              <div className="table-wrap">
                <table className="list">
                  <thead><tr><th>Truck#</th><th>{c.kind === "staff" ? "Name" : "Driver"}</th><th>Driver Information</th><th /></tr></thead>
                  <tbody>
                    {list.length === 0 && <tr><td colSpan={4} className="empty">No drivers yet.</td></tr>}
                    {list.map(d => {
                      const f = d.fleet_driver_id && fleetById[d.fleet_driver_id];
                      return (
                        <tr key={d.id} className={d.active ? "" : "inactive"}>
                          <td className="truck-col"><b>{d.truck_number || "—"}</b></td>
                          <td>{d.name}{!d.active && <span className="tag">Archived</span>}</td>
                          <td>{f ? <span className="linked"><Link2 /> Linked{f.unit_number ? ` · Unit ${f.unit_number}` : ""}</span> : <span className="muted">Not linked</span>}</td>
                          <td className="row-actions">
                            {manage && d.active && <button className="icon-btn tiny" aria-label={`Edit ${d.name}`} onClick={() => setEditDriver(d)}><Pencil /></button>}
                            {manage && d.active && <button className="icon-btn tiny danger" aria-label={`Remove ${d.name}`} onClick={() => setRemoveDriver(d)}><Trash2 /></button>}
                            {manage && !d.active && c.active && <button className="btn small" onClick={() => restore("driver", d.id)}><RotateCcw /> Restore</button>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>

      {editCompany && <CompanyForm company={editCompany.id ? editCompany : null} can={can} onClose={() => setEditCompany(null)} onSaved={reloadOrg} />}
      {editDriver && (
        <DriverForm companies={companies.filter(c => c.active)} driver={editDriver.id ? editDriver : null} defaultCompany={editDriver.company_id}
          fleetDrivers={fleetDrivers.data || []} onSave={saveDriver} onClose={() => setEditDriver(null)} />
      )}
      {importing && (
        <ImportFleet companies={companies.filter(c => c.active)} drivers={drivers} fleetDrivers={fleetDrivers.data || []}
          onClose={() => setImporting(false)} onDone={n => { setMessage(`Added ${n} driver${n === 1 ? "" : "s"}. They're on this week's sheet too.`); reloadOrg(); }} />
      )}
      {removeDriver && (
        <Confirm title={`Remove ${removeDriver.name}?`} confirmLabel="Remove driver"
          message="They'll be taken off this week's and future sheets (unless they already have numbers there). If they have payment history, they're archived instead of deleted, so past weeks stay complete."
          onConfirm={async () => {
            const r = await payRpc("remove_driver", { p_driver: removeDriver.id });
            setMessage(r === "archived" ? `${removeDriver.name} has payment history, so they were archived. Past weeks are unchanged.` : `${removeDriver.name} was removed.`);
            reloadOrg();
          }}
          onClose={() => setRemoveDriver(null)} />
      )}
      {removeCompany && (
        <Confirm title={`Remove ${removeCompany.name}?`} confirmLabel="Remove company"
          message="Its drivers are removed too. If any of them have payment history, the company is archived instead, and every past week stays complete."
          onConfirm={async () => {
            const r = await payRpc("remove_company", { p_company: removeCompany.id });
            setMessage(r === "archived" ? `${removeCompany.name} has payment history, so it was archived. Past weeks are unchanged.` : `${removeCompany.name} was removed.`);
            reloadOrg();
          }}
          onClose={() => setRemoveCompany(null)} />
      )}
    </>
  );
}
