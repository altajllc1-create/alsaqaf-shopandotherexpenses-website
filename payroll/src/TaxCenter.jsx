import React, { useMemo, useState } from "react";
import { AlertTriangle, Download, Eye, FileText, Plus, Search, Upload, Users as UsersIcon } from "lucide-react";
import { fmtShort, fmtWeek, methodLabel, money, pay, payRpc, run, sortCompanies, supabase } from "./lib.js";
import { ErrorNote, Modal, PageHeader, useAction, useLoad } from "./ui.jsx";

export const CLASSIFICATIONS = [
  ["individual", "Individual / sole proprietor / single-member LLC"], ["c_corp", "C corporation"], ["s_corp", "S corporation"],
  ["partnership", "Partnership"], ["trust_estate", "Trust / estate"], ["llc_c", "LLC taxed as C corporation"], ["llc_s", "LLC taxed as S corporation"],
  ["llc_p", "LLC taxed as partnership"], ["other", "Other"]
];
const PAYEE_TYPES = [["contractor", "Independent contractor (1099)"], ["employee", "Employee (W-2, not a 1099)"], ["not_reportable", "Not reportable"]];
const W9 = { missing: ["Missing", "red"], requested: ["Requested", "yellow"], received: ["Received", "green"] };
const FORM_STATUS = { draft: ["Prepared (draft)", "yellow"], reviewed: ["Reviewed", "yellow"], finalized: ["Finalized", "green"], void: ["Void", "red"] };
const FILING = { not_filed: "Not filed", submitted: "Submitted", accepted: "Accepted by IRS", rejected: "Rejected" };
const n = v => Number(v || 0);
const masked = k => (k?.tin_last4 ? (k.tin_type === "EIN" ? `**-***${k.tin_last4}` : `***-**-${k.tin_last4}`) : "");
const thisYear = new Date().getFullYear();

async function loadTax(year) {
  const [rules, payers, contractors, links, forms, adjustments, payments] = await Promise.all([
    run(pay("tax_rule").select("*").order("tax_year", { ascending: false })),
    run(pay("tax_payer").select("*").order("created_at")),
    run(pay("contractor").select("*").order("legal_name")),
    run(pay("contractor_driver").select("*")),
    run(pay("tax_form").select("*").eq("tax_year", year).order("prepared_at")),
    run(pay("tax_adjustment").select("*").eq("tax_year", year).order("adj_date")),
    payRpc("tax_payments", { p_year: year })
  ]);
  const allForms = await run(pay("tax_form").select("id, tax_year, status, filing_status"));
  return { rules, payers, contractors, links, forms, adjustments, payments, allForms };
}

const TABS = [["dashboard", "Dashboard"], ["contractors", "Contractors"], ["forms", "1099 Forms"], ["payments", "Payments"], ["setup", "Payer & tax rules"], ["history", "Previous years"]];

export function TaxCenter({ companies, drivers, can }) {
  const [year, setYear] = useState(thisYear);
  const [company, setCompany] = useState("");
  const [tab, setTab] = useState("dashboard");
  const [open, setOpen] = useState(null); // contractor detail
  const h = useLoad(() => loadTax(year), [year]);
  const d = h.data;

  const model = useMemo(() => {
    if (!d) return null;
    const rule = d.rules.find(r => r.tax_year === year && r.form === "1099-NEC");
    const payer = d.payers.find(p => p.is_default) || d.payers[0];
    const coById = Object.fromEntries(companies.map(c => [c.id, c]));
    const pays = d.payments.filter(p => !company || p.company_id === company);
    const byContractor = {};
    for (const p of d.payments) {
      if (!p.contractor_id) continue;
      const x = (byContractor[p.contractor_id] ||= { total: 0, reportable: 0, perPayer: {}, companies: {}, assumed: 0 });
      x.total += n(p.amount);
      if (p.reportable) { x.reportable += n(p.amount); x.perPayer[p.payer_id] = (x.perPayer[p.payer_id] || 0) + n(p.amount); }
      x.companies[p.company_id] = (x.companies[p.company_id] || 0) + n(p.amount);
      if (p.date_basis === "week_end_assumed") x.assumed++;
    }
    const issuesOf = k => {
      const out = [];
      if (k.payee_type === "contractor") {
        if (k.w9_status !== "received") out.push("W-9 missing");
        if (!k.tin_last4) out.push("TIN missing");
        if (!k.tax_classification) out.push("Classification not set");
        if (!k.address1 || !k.city || !k.state || !k.zip) out.push("Address incomplete");
        if (["c_corp", "s_corp", "llc_c", "llc_s"].includes(k.tax_classification)) out.push("Corporation: usually no 1099 — confirm");
      }
      return out;
    };
    const requires = k => rule && Object.values(byContractor[k.id]?.perPayer || {}).some(v => v >= n(rule.threshold));
    const unlinked = {};
    for (const p of d.payments) if (!p.contractor_id && p.driver_id) {
      const u = (unlinked[p.driver_id] ||= { driver_id: p.driver_id, name: p.driver_name, company_id: p.company_id, total: 0 });
      u.total += n(p.amount);
    }
    return { rule, payer, coById, pays, byContractor, issuesOf, requires, unlinked: Object.values(unlinked) };
  }, [d, year, company, companies]);

  const years = [...new Set([thisYear, ...(d?.rules || []).map(r => r.tax_year), ...(d?.allForms || []).map(f => f.tax_year)])].sort((a, b) => b - a);

  return (
    <>
      <PageHeader title="Year-End Tax Center / 1099 Management"
        sub="Prepare 1099s from recorded payments. Preparing a form here is not filing it: file with the IRS (IRIS, FIRE or a filing service) and record the confirmation.">
        <select value={year} onChange={e => setYear(Number(e.target.value))} aria-label="Tax year">{years.map(y => <option key={y} value={y}>Tax year {y}</option>)}</select>
        <select value={company} onChange={e => setCompany(e.target.value)} aria-label="Company">
          <option value="">All companies</option>{sortCompanies(companies).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </PageHeader>
      <ErrorNote error={h.error} />
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "tab active" : "tab"} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {!d || !model ? <div className="panel empty">Loading…</div> : <>
        {!model.rule && <div className="notice warn"><AlertTriangle /> There is no 1099-NEC rule for {year}. Add the threshold and due dates for {year} under Payer &amp; tax rules (check the current IRS instructions).</div>}
        {!model.payer && <div className="notice warn"><AlertTriangle /> Your company (the payer) isn't set up yet. Add its legal name, EIN and address under Payer &amp; tax rules.</div>}
        {tab === "dashboard" && <Dashboard {...{ d, model, year, company, companies, setTab, setOpen }} />}
        {tab === "contractors" && <Contractors {...{ d, model, year, drivers, companies, can, reload: h.reload, setOpen }} />}
        {tab === "forms" && <Forms {...{ d, model, year, can, reload: h.reload }} />}
        {tab === "payments" && <Payments {...{ d, model, year, companies }} />}
        {tab === "setup" && <Setup {...{ d, model, year, can, reload: h.reload }} />}
        {tab === "history" && <History {...{ d, years, setYear, setTab }} />}
        {open && <ContractorDetail k={d.contractors.find(c => c.id === open)} {...{ d, model, year, companies, can, reload: h.reload, onClose: () => setOpen(null) }} />}
      </>}
    </>
  );
}

function Card({ label, value, tone = "", note, onClick }) {
  return <div className={`card ${tone}${onClick ? " clickable" : ""}`} onClick={onClick}><span className="card-label">{label}</span><span className="card-value">{value}</span>{note && <span className="card-note">{note}</span>}</div>;
}

function Dashboard({ d, model, year, company, companies, setTab, setOpen }) {
  const { pays, byContractor, issuesOf, requires, rule, unlinked, coById } = model;
  const total = pays.reduce((a, p) => a + n(p.amount), 0);
  const reportable = pays.filter(p => p.reportable).reduce((a, p) => a + n(p.amount), 0);
  const ks = d.contractors.filter(k => !company || byContractor[k.id]?.companies[company]);
  const req = ks.filter(requires);
  const review = ks.filter(k => byContractor[k.id] && issuesOf(k).length);
  const missingW9 = ks.filter(k => byContractor[k.id] && k.payee_type === "contractor" && k.w9_status !== "received");
  const missingTin = ks.filter(k => byContractor[k.id] && k.payee_type === "contractor" && !k.tin_last4);
  const forms = d.forms.filter(f => f.status !== "void");
  const cnt = s => forms.filter(f => f.status === s).length;
  const byCompany = {};
  for (const p of pays) { const c = (byCompany[p.company_id] ||= { total: 0, reportable: 0 }); c.total += n(p.amount); if (p.reportable) c.reportable += n(p.amount); }
  const assumed = pays.filter(p => p.date_basis === "week_end_assumed").length;
  const tasks = [
    !model.payer && "Set up your company (payer) with its EIN and address",
    !rule && `Add the ${year} 1099-NEC rule (threshold and due dates)`,
    unlinked.length && `Link ${unlinked.length} driver record${unlinked.length === 1 ? "" : "s"} with ${year} payments to a contractor profile`,
    missingW9.length && `Collect ${missingW9.length} W-9${missingW9.length === 1 ? "" : "s"}`,
    missingTin.length && `Enter ${missingTin.length} missing TIN${missingTin.length === 1 ? "" : "s"}`,
    req.filter(k => !forms.some(f => f.contractor_id === k.id)).length && `Prepare ${req.filter(k => !forms.some(f => f.contractor_id === k.id)).length} 1099-NEC form(s)`,
    cnt("draft") && `Review ${cnt("draft")} prepared form(s)`,
    cnt("reviewed") && `Finalize ${cnt("reviewed")} reviewed form(s)`,
    forms.filter(f => f.status === "finalized" && !f.delivered_on).length && `Give ${forms.filter(f => f.status === "finalized" && !f.delivered_on).length} recipient(s) their copy${rule?.recipient_due ? ` by ${fmtShort(rule.recipient_due)}` : ""}`,
    forms.filter(f => f.status === "finalized" && !["submitted", "accepted"].includes(f.filing_status)).length && `File ${forms.filter(f => f.status === "finalized" && !["submitted", "accepted"].includes(f.filing_status)).length} form(s) with the IRS${rule?.irs_due ? ` by ${fmtShort(rule.irs_due)}` : ""} and record the confirmation`,
    assumed && `${assumed} payment(s) have no Date Paid; the week's last day is used. Add Date Paid where the year could change (late December weeks).`
  ].filter(Boolean);
  return (
    <>
      <div className="cards compact">
        <Card label={`Payments in ${year}`} value={money(total)} note={company ? coById[company]?.name : "all companies"} />
        <Card label="Reportable on 1099-NEC" value={money(reportable)} note={rule ? `threshold ${money(n(rule.threshold))} per person` : "no rule for this year"} />
        <Card label="Need a 1099" value={req.length} onClick={() => setTab("contractors")} />
        <Card label="Contractors needing review" value={review.length} tone={review.length ? "bad" : "good"} onClick={() => setTab("contractors")} />
        <Card label="Missing W-9" value={missingW9.length} tone={missingW9.length ? "bad" : "good"} />
        <Card label="Missing TIN" value={missingTin.length} tone={missingTin.length ? "bad" : "good"} />
      </div>
      <div className="cards compact">
        <Card label="1099s prepared" value={cnt("draft") + cnt("reviewed") + cnt("finalized")} onClick={() => setTab("forms")} />
        <Card label="Reviewed" value={cnt("reviewed") + cnt("finalized")} />
        <Card label="Finalized" value={cnt("finalized")} tone={cnt("finalized") ? "good" : ""} />
        <Card label="Given to recipient" value={forms.filter(f => f.delivered_on).length} />
        <Card label="Filed (confirmed)" value={forms.filter(f => ["submitted", "accepted"].includes(f.filing_status)).length} note="recorded from your filing service" />
      </div>
      <div className="grid g2">
        <div className="panel">
          <h3 className="panel-title">Outstanding year-end tasks</h3>
          {tasks.length ? <ol>{tasks.map((t, i) => <li key={i}>{t}</li>)}</ol> : <p className="success">Nothing outstanding for {year}.</p>}
        </div>
        <div className="panel flush">
          <h3 className="panel-title">Payments by company</h3>
          <table className="list"><thead><tr><th>Company</th><th className="r">Paid</th><th className="r">Reportable</th></tr></thead>
            <tbody>{Object.entries(byCompany).sort((a, b) => b[1].total - a[1].total).map(([id, v]) => (
              <tr key={id}><td>{coById[id]?.name || "—"}</td><td className="r">{money(v.total)}</td><td className="r">{money(v.reportable)}</td></tr>))}</tbody></table>
          <p className="hint">Companies are kept separate here. 1099 totals are added up per payer (the legal entity that paid), as set under Payer &amp; tax rules.</p>
        </div>
      </div>
      <div className="panel flush">
        <h3 className="panel-title">Payments by contractor</h3>
        <table className="list"><thead><tr><th>Contractor</th><th className="r">Paid</th><th className="r">Reportable</th><th>1099</th><th>Needs</th></tr></thead>
          <tbody>{ks.filter(k => byContractor[k.id]).sort((a, b) => byContractor[b.id].total - byContractor[a.id].total).map(k => (
            <tr key={k.id} className="clickable" onClick={() => setOpen(k.id)}>
              <td><b>{k.legal_name}</b>{k.business_name && <div className="muted">{k.business_name}</div>}</td>
              <td className="r">{money(byContractor[k.id].total)}</td><td className="r">{money(byContractor[k.id].reportable)}</td>
              <td>{requires(k) ? <span className="pill green">Required</span> : <span className="muted">Below threshold / not reportable</span>}</td>
              <td>{issuesOf(k).map(i => <span key={i} className="pill red">{i}</span>)}</td></tr>))}</tbody></table>
      </div>
    </>
  );
}

function Contractors({ d, model, year, drivers, companies, can, reload, setOpen }) {
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState(null);
  const [proposing, setProposing] = useState(false);
  const { byContractor, issuesOf, requires, unlinked, coById } = model;
  const linksOf = id => d.links.filter(l => l.contractor_id === id).map(l => drivers.find(x => x.id === l.driver_id)).filter(Boolean);
  const needle = q.trim().toLowerCase();
  const shown = d.contractors.filter(k => !needle || [k.legal_name, k.business_name, k.tin_last4, ...linksOf(k.id).map(x => `${x.name} ${x.truck_number}`)]
    .some(s => (s || "").toLowerCase().includes(needle)));
  return (
    <>
      {unlinked.length > 0 && (
        <div className="notice warn"><AlertTriangle /> {unlinked.length} driver record{unlinked.length === 1 ? "" : "s"} with {year} payments {unlinked.length === 1 ? "isn't" : "aren't"} linked to a contractor profile, so {unlinked.length === 1 ? "its" : "their"} payments aren't counted yet.
          <button className="btn small" onClick={() => setProposing(true)}><UsersIcon /> Create or link profiles</button></div>
      )}
      <div className="toolbar">
        <div className="search"><Search /><input placeholder="Search name, business, last 4 of TIN, driver or truck" value={q} onChange={e => setQ(e.target.value)} /></div>
        <button className="btn primary" onClick={() => setEditing({})}><Plus /> New contractor profile</button>
      </div>
      <div className="panel flush"><div className="table-wrap">
        <table className="list">
          <thead><tr><th>Legal name</th><th>Driver records</th><th>Type</th><th>TIN</th><th>W-9</th><th className="r">{year} paid</th><th className="r">Reportable</th><th>1099</th><th>Needs attention</th><th /></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={10} className="empty">No contractor profiles yet.</td></tr>}
            {shown.map(k => {
              const x = byContractor[k.id];
              const [wl, wt] = W9[k.w9_status];
              return (
                <tr key={k.id}>
                  <td className="clickable" onClick={() => setOpen(k.id)}><b>{k.legal_name}</b>{k.business_name && <div className="muted">{k.business_name}</div>}</td>
                  <td>{linksOf(k.id).map(dr => <div key={dr.id} className="muted">{coById[dr.company_id]?.name} · {dr.truck_number || "—"} · {dr.name}</div>)}</td>
                  <td>{PAYEE_TYPES.find(p => p[0] === k.payee_type)?.[1].split(" (")[0]}<div className="muted">{CLASSIFICATIONS.find(c => c[0] === k.tax_classification)?.[1] || "classification not set"}</div></td>
                  <td className="nowrap">{masked(k) || <span className="owe">missing</span>}</td>
                  <td><span className={`pill ${wt}`}>{wl}</span></td>
                  <td className="r">{money(x?.total || 0)}</td><td className="r">{money(x?.reportable || 0)}</td>
                  <td>{requires(k) ? <span className="pill green">Required</span> : ""}</td>
                  <td>{x ? issuesOf(k).map(i => <span key={i} className="pill red">{i}</span>) : null}</td>
                  <td><button className="btn small" onClick={() => setEditing(k)}>Edit</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div></div>
      {editing && <ContractorForm k={editing.id ? editing : null} links={editing.id ? d.links.filter(l => l.contractor_id === editing.id) : []}
        allLinks={d.links} drivers={drivers} companies={companies} can={can} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {proposing && <ProposeProfiles unlinked={unlinked} d={d} drivers={drivers} coById={coById} onClose={() => setProposing(false)} onDone={() => { setProposing(false); reload(); }} />}
    </>
  );
}

const normName = s => (s || "").toLowerCase().replace(/[^a-z]/g, "");

/** One profile per person: the same name under several companies is proposed as one contractor, for you to confirm. */
function ProposeProfiles({ unlinked, d, drivers, coById, onClose, onDone }) {
  const act = useAction();
  const groups = {};
  for (const u of unlinked) {
    const dr = drivers.find(x => x.id === u.driver_id);
    const key = normName(dr?.name || u.name);
    (groups[key] ||= { name: dr?.name || u.name, items: [] }).items.push({ ...u, dr });
  }
  const list = Object.values(groups).sort((a, b) => a.name.localeCompare(b.name));
  const [pick, setPick] = useState(() => Object.fromEntries(list.map(g => {
    const existing = d.contractors.find(k => normName(k.legal_name) === normName(g.name));
    return [g.name, existing ? existing.id : (coById[g.items[0].company_id]?.kind === "staff" ? "skip" : "new")];
  })));
  async function apply() {
    await act.run(async () => {
      for (const g of list) {
        const choice = pick[g.name];
        if (choice === "skip") continue;
        let id = choice;
        if (choice === "new") {
          const [k] = await run(pay("contractor").insert({ legal_name: g.name }).select());
          id = k.id;
        }
        await run(pay("contractor_driver").insert(g.items.map(i => ({ driver_id: i.driver_id, contractor_id: id }))));
      }
      onDone();
    });
  }
  return (
    <Modal wide title="Create or link contractor profiles" sub="Driver records with the same name are proposed as one person. Check each line: two different people can share a name, and office staff may be employees." onClose={onClose}>
      <div className="table-wrap" style={{ maxHeight: "55vh" }}>
        <table className="list">
          <thead><tr><th>Name</th><th>Driver records (company · truck)</th><th className="r">Paid</th><th>Action</th></tr></thead>
          <tbody>{list.map(g => (
            <tr key={g.name}>
              <td><b>{g.name}</b></td>
              <td>{g.items.map(i => <div key={i.driver_id} className="muted">{coById[i.company_id]?.name} · {i.dr?.truck_number || "—"}{i.dr && !i.dr.active ? " (archived)" : ""}</div>)}</td>
              <td className="r">{money(g.items.reduce((a, i) => a + i.total, 0))}</td>
              <td><select value={pick[g.name]} onChange={e => setPick({ ...pick, [g.name]: e.target.value })}>
                <option value="new">Create new profile "{g.name}"</option>
                <option value="skip">Skip for now</option>
                {d.contractors.map(k => <option key={k.id} value={k.id}>Link to {k.legal_name}</option>)}
              </select></td>
            </tr>))}</tbody>
        </table>
      </div>
      <ErrorNote error={act.error} />
      <div className="modal-actions"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={act.busy} onClick={apply}>Apply</button></div>
    </Modal>
  );
}

function ContractorForm({ k, links, allLinks, drivers, companies, can, onClose, onSaved }) {
  const act = useAction();
  const [f, setF] = useState(() => ({
    legal_name: "", business_name: "", tax_classification: "", payee_type: "contractor", tin_type: "SSN", address1: "", address2: "", city: "", state: "", zip: "",
    email: "", phone: "", w9_status: "missing", w9_signed_on: "", w9_received_on: "", backup_withholding: false, exempt_payee_code: "", notes: "", ...(k || {})
  }));
  const [tin, setTin] = useState("");
  const [revealed, setRevealed] = useState("");
  const [file, setFile] = useState(null);
  const [linked, setLinked] = useState(() => new Set(links.map(l => l.driver_id)));
  const taken = new Set(allLinks.filter(l => l.contractor_id !== k?.id).map(l => l.driver_id));
  const coName = id => companies.find(c => c.id === id)?.name || "";
  const set = (key, v) => setF(x => ({ ...x, [key]: v }));
  const field = (key, label, props = {}) => <label>{label}<input value={f[key] ?? ""} onChange={e => set(key, e.target.value)} {...props} /></label>;

  async function save(e) {
    e.preventDefault();
    await act.run(async () => {
      const row = { legal_name: f.legal_name.trim(), business_name: f.business_name || null, tax_classification: f.tax_classification || null, payee_type: f.payee_type,
        tin_type: f.tin_type || null, address1: f.address1 || null, address2: f.address2 || null, city: f.city || null, state: (f.state || "").toUpperCase() || null,
        zip: f.zip || null, email: f.email || null, phone: f.phone || null, w9_status: f.w9_status, w9_signed_on: f.w9_signed_on || null,
        w9_received_on: f.w9_received_on || null, backup_withholding: !!f.backup_withholding, exempt_payee_code: f.exempt_payee_code || null, notes: f.notes || null };
      const saved = k ? (await run(pay("contractor").update(row).eq("id", k.id).select()))[0] : (await run(pay("contractor").insert(row).select()))[0];
      if (tin.trim()) await payRpc("set_tin", { p_kind: "contractor", p_id: saved.id, p_tin: tin, p_type: f.tin_type });
      if (file) {
        const path = `${saved.tenant_id}/w9/${saved.id}/${Date.now()}-${file.name.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
        const { error } = await supabase.storage.from("tax-documents").upload(path, file, { upsert: false });
        if (error) throw new Error(error.message);
        await run(pay("contractor").update({ w9_file: path, w9_status: "received", w9_received_on: f.w9_received_on || new Date().toISOString().slice(0, 10) }).eq("id", saved.id));
      }
      const before = new Set(links.map(l => l.driver_id));
      const add = [...linked].filter(x => !before.has(x)), remove = [...before].filter(x => !linked.has(x));
      if (add.length) await run(pay("contractor_driver").insert(add.map(driver_id => ({ driver_id, contractor_id: saved.id }))));
      if (remove.length) await run(pay("contractor_driver").delete().in("driver_id", remove).eq("contractor_id", saved.id));
      onSaved();
    });
  }
  async function reveal() {
    const reason = window.prompt("Why do you need the full number? (This is written to the audit log.)");
    if (!reason) return;
    await act.run(async () => setRevealed((await payRpc("reveal_tin", { p_kind: "contractor", p_id: k.id, p_reason: reason })) || "none on file"));
  }
  async function openW9() {
    await act.run(async () => {
      const { data, error } = await supabase.storage.from("tax-documents").createSignedUrl(k.w9_file, 120);
      if (error) throw new Error(error.message);
      window.open(data.signedUrl, "_blank", "noopener");
    });
  }
  return (
    <Modal wide title={k ? `Tax profile · ${k.legal_name}` : "New contractor tax profile"} sub="From the person's Form W-9. The TIN is stored encrypted; only the last 4 digits are shown." onClose={onClose}>
      <form className="form" onSubmit={save}>
        <div className="grid g2">
          {field("legal_name", "Legal name (W-9 line 1)", { required: true })}
          {field("business_name", "Business name, if different (W-9 line 2)")}
          <label>Federal tax classification<select value={f.tax_classification || ""} onChange={e => set("tax_classification", e.target.value)}>
            <option value="">Not set</option>{CLASSIFICATIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>How they are paid<select value={f.payee_type} onChange={e => set("payee_type", e.target.value)}>{PAYEE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label>TIN type<select value={f.tin_type || ""} onChange={e => set("tin_type", e.target.value)}><option value="SSN">SSN</option><option value="EIN">EIN</option><option value="ITIN">ITIN</option></select></label>
          <label>TIN {k?.tin_last4 ? `(on file: ${masked(k)}; type a new one to replace it)` : ""}
            <input value={tin} onChange={e => setTin(e.target.value)} autoComplete="off" inputMode="numeric" placeholder={k?.tin_last4 ? "Leave empty to keep" : "9 digits"} /></label>
          {field("address1", "Street address")}{field("address2", "Apt / suite")}
          {field("city", "City")}{field("state", "State (2 letters)", { maxLength: 2 })}{field("zip", "ZIP")}
          {field("email", "Email", { type: "email" })}{field("phone", "Phone")}
          <label>W-9<select value={f.w9_status} onChange={e => set("w9_status", e.target.value)}>{Object.entries(W9).map(([v, [l]]) => <option key={v} value={v}>{l}</option>)}</select></label>
          {field("w9_signed_on", "W-9 signed on", { type: "date" })}{field("w9_received_on", "W-9 received on", { type: "date" })}
          <label>Upload W-9 (PDF or photo)<input type="file" accept="application/pdf,image/*" onChange={e => setFile(e.target.files?.[0] || null)} /></label>
          {field("exempt_payee_code", "Exempt payee code (W-9 line 4), if any")}
          <label className="check-label"><input type="checkbox" checked={!!f.backup_withholding} onChange={e => set("backup_withholding", e.target.checked)} /> Subject to backup withholding</label>
        </div>
        {k && <div className="toolbar">
          {k.w9_file && <button type="button" className="btn" onClick={openW9}><FileText /> View W-9 on file</button>}
          {k.tin_last4 && can("payroll.tax_reveal") && <button type="button" className="btn" onClick={reveal}><Eye /> Reveal full TIN</button>}
          {revealed && <code>{revealed}</code>}
        </div>}
        <fieldset><legend>Driver records paid to this person</legend>
          <p className="hint">Link every driver record of this person, under every company. Payments from different companies stay listed per company.</p>
          <div className="pick-list" style={{ maxHeight: 180, overflow: "auto" }}>
            {sortCompanies(companies).flatMap(c => drivers.filter(x => x.company_id === c.id)).map(dr => (
              <label key={dr.id} className="check-label"><input type="checkbox" disabled={taken.has(dr.id)} checked={linked.has(dr.id)}
                onChange={() => setLinked(s => { const x = new Set(s); x.has(dr.id) ? x.delete(dr.id) : x.add(dr.id); return x; })} />
                {coName(dr.company_id)} · {dr.truck_number || "—"} · {dr.name}{dr.active ? "" : " (archived)"}{taken.has(dr.id) ? " — linked to someone else" : ""}</label>))}
          </div>
        </fieldset>
        <label>Notes<textarea value={f.notes || ""} onChange={e => set("notes", e.target.value)} /></label>
        <ErrorNote error={act.error} />
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={act.busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function ContractorDetail({ k, d, model, year, companies, can, reload, onClose }) {
  const act = useAction();
  const [adding, setAdding] = useState(false);
  const [adj, setAdj] = useState({ adj_date: `${year}-12-31`, amount: "", kind: "correction", method: "", company_id: "", reason: "" });
  if (!k) return null;
  const pays = d.payments.filter(p => p.contractor_id === k.id).sort((a, b) => (a.pay_date || "").localeCompare(b.pay_date || ""));
  const coName = id => companies.find(c => c.id === id)?.name || "—";
  const group = fn => { const m = {}; for (const p of pays) { const key = fn(p); (m[key] ||= { total: 0, reportable: 0 }); m[key].total += n(p.amount); if (p.reportable) m[key].reportable += n(p.amount); } return Object.entries(m); };
  const Table = ({ title, rows, fmt = x => x }) => (
    <div className="panel flush"><h3 className="panel-title">{title}</h3>
      <table className="list"><thead><tr><th /><th className="r">Paid</th><th className="r">Reportable</th></tr></thead>
        <tbody>{rows.map(([key, v]) => <tr key={key}><td>{fmt(key)}</td><td className="r">{money(v.total)}</td><td className="r">{money(v.reportable)}</td></tr>)}</tbody></table></div>);
  async function addAdjustment(e) {
    e.preventDefault();
    await act.run(async () => {
      await run(pay("tax_adjustment").insert({ contractor_id: k.id, tax_year: year, adj_date: adj.adj_date, amount: Number(adj.amount), kind: adj.kind,
        method: adj.method || null, company_id: adj.company_id || null, reason: adj.reason }));
      setAdding(false); reload();
    });
  }
  const x = model.byContractor[k.id];
  return (
    <Modal wide title={`${k.legal_name} · ${year}`} sub={`${masked(k) || "No TIN"} · W-9 ${W9[k.w9_status][0].toLowerCase()} · ${money(x?.total || 0)} paid, ${money(x?.reportable || 0)} reportable`} onClose={onClose}>
      <div className="grid g2">
        <Table title="By company" rows={group(p => coName(p.company_id))} />
        <Table title="By month" rows={group(p => (p.pay_date || "").slice(0, 7)).sort()} />
        <Table title="By truck" rows={group(p => p.truck_number || "—")} />
        <Table title="By week" rows={group(p => p.week_start || "adjustment").sort()} fmt={w => (w === "adjustment" ? "Adjustments" : fmtWeek(w))} />
      </div>
      <div className="panel flush"><h3 className="panel-title">Every payment</h3>
        <div className="table-wrap" style={{ maxHeight: 300 }}><table className="list">
          <thead><tr><th>Pay date</th><th>Week</th><th>Company</th><th>Truck</th><th>Method</th><th className="r">Amount</th><th>Counts?</th></tr></thead>
          <tbody>{pays.map(p => <tr key={p.source + p.ref_id}>
            <td>{fmtShort(p.pay_date)}{p.date_basis === "week_end_assumed" && <span className="muted" title="No Date Paid recorded; the week's last day is used"> *</span>}</td>
            <td>{p.week_start ? fmtWeek(p.week_start) : p.source}</td><td>{coName(p.company_id)}</td><td>{p.truck_number}</td><td>{methodLabel(p.method) || <span className="muted">not recorded</span>}</td>
            <td className="r">{money(n(p.amount))}</td><td>{p.reportable ? <span className="pill green">Yes</span> : <span className="muted">{p.reason}</span>}</td></tr>)}</tbody>
        </table></div>
      </div>
      {can("payroll.tax") && (adding ? (
        <form className="form panel" onSubmit={addAdjustment}>
          <div className="grid g2">
            <label>Date<input type="date" value={adj.adj_date} onChange={e => setAdj({ ...adj, adj_date: e.target.value })} required /></label>
            <label>Amount (negative for a refund or reversal)<input value={adj.amount} onChange={e => setAdj({ ...adj, amount: e.target.value })} required inputMode="decimal" /></label>
            <label>Kind<select value={adj.kind} onChange={e => setAdj({ ...adj, kind: e.target.value })}><option value="correction">Correction</option><option value="refund">Refund</option><option value="reversal">Reversal</option><option value="other_payment">Other payment</option></select></label>
            <label>Company<select value={adj.company_id} onChange={e => setAdj({ ...adj, company_id: e.target.value })}><option value="">—</option>{companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <label>Method<select value={adj.method} onChange={e => setAdj({ ...adj, method: e.target.value })}><option value="">Not recorded</option><option value="cash">Cash</option><option value="check">Check</option><option value="ach">ACH</option><option value="zelle">Zelle</option><option value="card">Card</option><option value="payment_app">Payment app</option><option value="other">Other</option></select></label>
            <label>Reason<input value={adj.reason} onChange={e => setAdj({ ...adj, reason: e.target.value })} required /></label>
          </div>
          <ErrorNote error={act.error} />
          <div className="modal-actions"><button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button><button className="btn primary" disabled={act.busy}>Add adjustment</button></div>
        </form>) : <button className="btn" onClick={() => setAdding(true)}><Plus /> Add refund, reversal or correction</button>)}
    </Modal>
  );
}

function Forms({ d, model, year, can, reload }) {
  const act = useAction();
  const [filing, setFiling] = useState(null);
  const [delivering, setDelivering] = useState(null);
  const { requires, issuesOf } = model;
  const kById = Object.fromEntries(d.contractors.map(k => [k.id, k]));
  const missingForms = d.contractors.filter(k => requires(k) && !d.forms.some(f => f.contractor_id === k.id && f.status !== "void"));
  async function prepareAll() {
    await act.run(async () => { for (const k of missingForms) await payRpc("tax_prepare", { p_year: year, p_contractor: k.id }); reload(); });
  }
  async function step(f, status) {
    await act.run(async () => {
      await payRpc("tax_set_status", { p_form: f.id, p_status: status });
      if (status === "finalized") {
        const [fresh] = await run(pay("tax_form").select("*").eq("id", f.id));
        // The payer EIN may not be shortened on recipient copies; recipient TINs may (IRS rules), so only the EIN is revealed.
        const payerTin = can("payroll.tax_reveal") ? await payRpc("reveal_tin", { p_kind: "payer", p_id: fresh.payer_id, p_reason: `Kept copy of finalized 1099-NEC ${year}` }).catch(() => null) : null;
        const { form1099NecPdf } = await import("./taxPdf.js");
        const { blob } = await form1099NecPdf(fresh, { tins: { payer: payerTin }, copies: ["Copy B", "Copy C"], save: false });
        const path = `${fresh.tenant_id}/forms/${year}/${fresh.id}.pdf`;
        const { error } = await supabase.storage.from("tax-documents").upload(path, blob, { contentType: "application/pdf", upsert: false });
        if (!error) await payRpc("tax_set_pdf", { p_form: fresh.id, p_path: path });
      }
      reload();
    });
  }
  async function pdf(f) {
    await act.run(async () => {
      if (f.pdf_path) {
        const { data, error } = await supabase.storage.from("tax-documents").createSignedUrl(f.pdf_path, 120);
        if (error) throw new Error(error.message);
        return window.open(data.signedUrl, "_blank", "noopener");
      }
      const { form1099NecPdf } = await import("./taxPdf.js");
      await form1099NecPdf(f, { copies: ["Copy B", "Copy C"] }); // draft: masked numbers
    });
  }
  async function exportFiling(full) {
    await act.run(async () => {
      const forms = d.forms.filter(f => f.status === "finalized");
      if (!forms.length) throw new Error("Finalize forms first.");
      const tins = {};
      if (full) {
        const reason = window.prompt("Full TINs will be in this file. Why is it needed? (written to the audit log)");
        if (!reason) return;
        tins.payer = await payRpc("reveal_tin", { p_kind: "payer", p_id: forms[0].payer_id, p_reason: reason });
        for (const f of forms) tins[f.contractor_id] = await payRpc("reveal_tin", { p_kind: "contractor", p_id: f.contractor_id, p_reason: reason });
      }
      const { filingExport } = await import("./taxPdf.js");
      await filingExport({ year, forms, contractors: d.contractors, tins });
    });
  }
  return (
    <>
      <div className="notice"><b>Preparing is not filing.</b> Finalized forms here are your prepared copies. Copy A must be filed with the IRS electronically (IRS IRIS or FIRE, required when you file 10 or more information returns{model.rule ? ` for ${year}` : ""}) or through a filing service. Record the confirmation here once the IRS has it.</div>
      <div className="toolbar">
        <button className="btn primary" disabled={!missingForms.length || act.busy} onClick={prepareAll}>Prepare {missingForms.length} form{missingForms.length === 1 ? "" : "s"} for people over the threshold</button>
        <button className="btn" onClick={() => exportFiling(false)}><Download /> Filing data (masked TINs)</button>
        {can("payroll.tax_reveal") && <button className="btn" onClick={() => exportFiling(true)}><Download /> Filing data for accountant (full TINs)</button>}
      </div>
      <ErrorNote error={act.error} />
      <div className="panel flush"><div className="table-wrap">
        <table className="list">
          <thead><tr><th>Recipient</th><th className="r">Box 1</th><th>How calculated</th><th>Status</th><th>Blocking finalize</th><th>Recipient copy</th><th>IRS filing</th><th /></tr></thead>
          <tbody>
            {d.forms.length === 0 && <tr><td colSpan={8} className="empty">No forms prepared for {year} yet.</td></tr>}
            {d.forms.map(f => {
              const k = kById[f.contractor_id] || {};
              const [sl, st] = FORM_STATUS[f.status];
              const probs = f.status === "finalized" || f.status === "void" ? [] : issuesOf(k).concat(f.payer_snapshot?.tin_last4 ? [] : ["Payer EIN missing"]);
              return (
                <tr key={f.id}>
                  <td><b>{f.recipient_snapshot.legal_name}</b>{f.corrected_of && <span className="pill yellow">Corrected</span>}<div className="muted">{f.form} · TIN {f.recipient_snapshot.tin_last4 ? `…${f.recipient_snapshot.tin_last4}` : "missing"}</div></td>
                  <td className="r"><b>{money(n(f.box1))}</b></td>
                  <td className="muted">{(f.calc.payments || []).filter(p => p.reportable).length} payments counted, {money(n(f.calc.excluded_total))} not counted
                    {f.calc.assumed_dates ? <div>{f.calc.assumed_dates} without Date Paid</div> : null}
                    <div>{Object.entries(f.calc.by_company || {}).map(([c, v]) => `${c}: ${money(n(v))}`).join(" · ")}</div></td>
                  <td><span className={`pill ${st}`}>{sl}</span><div className="muted">prepared {fmtShort(f.prepared_at.slice(0, 10))}{f.finalized_at && <> · finalized {fmtShort(f.finalized_at.slice(0, 10))}</>}</div></td>
                  <td>{probs.map(p => <span key={p} className="pill red">{p}</span>)}</td>
                  <td>{f.delivered_on ? `${fmtShort(f.delivered_on)} · ${f.delivered_method || ""}` : f.status === "finalized" && can("payroll.tax_finalize") ? <button className="btn small" onClick={() => setDelivering(f)}>Record</button> : "—"}</td>
                  <td>{FILING[f.filing_status]}{f.filing_confirmation && <div className="muted">{f.filed_via} · {f.filing_confirmation} · {fmtShort(f.filed_on)}</div>}
                    {f.status === "finalized" && can("payroll.tax_finalize") && <div><button className="btn small" onClick={() => setFiling(f)}>Record filing</button></div>}</td>
                  <td className="nowrap">
                    <button className="btn small" onClick={() => pdf(f)}><FileText /> PDF</button>{" "}
                    {f.status === "draft" && <><button className="btn small" onClick={() => act.run(async () => { await payRpc("tax_prepare", { p_year: year, p_contractor: f.contractor_id, p_payer: f.payer_id }); reload(); })}>Recalculate</button>{" "}
                      <button className="btn small" onClick={() => step(f, "reviewed")}>Mark reviewed</button></>}
                    {f.status === "reviewed" && <><button className="btn small" onClick={() => step(f, "draft")}>Back to draft</button>{" "}
                      {can("payroll.tax_finalize") && <button className="btn small primary" onClick={() => step(f, "finalized")}>Finalize</button>}</>}
                    {f.status === "finalized" && <button className="btn small" onClick={() => act.run(async () => { await payRpc("tax_prepare", { p_year: year, p_contractor: f.contractor_id, p_payer: f.payer_id }); reload(); })}>Prepare correction</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div></div>
      {delivering && <SmallForm title="Recipient copy given" fields={[["on", "Date", "date"], ["method", "How (mail, in person, email with consent)", "text"]]}
        onClose={() => setDelivering(null)} onSave={async v => { await payRpc("tax_record_delivery", { p_form: delivering.id, p_on: v.on, p_method: v.method }); setDelivering(null); reload(); }} />}
      {filing && <SmallForm title="Record IRS filing" sub="Only record what your filing service or the IRS confirmed."
        fields={[["status", "Status", ["submitted", "accepted", "rejected", "not_filed"]], ["via", "Filed through (IRIS, FIRE, service name)", "text"], ["confirmation", "Receipt / confirmation ID", "text"], ["on", "Date", "date"]]}
        onClose={() => setFiling(null)} onSave={async v => { await payRpc("tax_record_filing", { p_form: filing.id, p_status: v.status || "submitted", p_via: v.via, p_confirmation: v.confirmation, p_on: v.on || null }); setFiling(null); reload(); }} />}
    </>
  );
}

function SmallForm({ title, sub, fields, onSave, onClose }) {
  const act = useAction();
  const [v, setV] = useState({});
  return (
    <Modal title={title} sub={sub} onClose={onClose}>
      <form className="form" onSubmit={async e => { e.preventDefault(); await act.run(() => onSave(v)); }}>
        {fields.map(([k, label, type]) => <label key={k}>{label}{Array.isArray(type)
          ? <select value={v[k] || type[0]} onChange={e => setV({ ...v, [k]: e.target.value })}>{type.map(o => <option key={o} value={o}>{FILING[o] || o}</option>)}</select>
          : <input type={type} value={v[k] || ""} onChange={e => setV({ ...v, [k]: e.target.value })} />}</label>)}
        <ErrorNote error={act.error} />
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={act.busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function Payments({ d, model, year, companies }) {
  const [q, setQ] = useState("");
  const [only, setOnly] = useState("");
  const kName = id => d.contractors.find(k => k.id === id)?.legal_name || "";
  const coName = id => companies.find(c => c.id === id)?.name || "";
  const needle = q.trim().toLowerCase();
  const rows = model.pays.filter(p => (only === "" || String(p.reportable) === only) &&
    (!needle || [p.driver_name, p.truck_number, kName(p.contractor_id), coName(p.company_id), p.pay_date].some(s => (s || "").toLowerCase().includes(needle))));
  async function exportX() {
    const { excelTables } = await import("./reportExports.js");
    await excelTables(`tax-${year}-payments.xlsx`, [{ name: `Payments ${year}`, title: `Payments counted for tax year ${year}`, columns: [
      { label: "Pay date", key: "pay_date" }, { label: "Date basis", key: "date_basis" }, { label: "Week", key: "week_start" }, { label: "Company", key: "company" },
      { label: "Truck#", key: "truck_number" }, { label: "Driver record", key: "driver_name" }, { label: "Contractor", key: "contractor" },
      { label: "Amount", key: "amount", money: true }, { label: "Method", key: "method" }, { label: "Reportable", key: "rep" }, { label: "Why", key: "reason", width: 50 }],
      rows: rows.map(p => ({ ...p, company: coName(p.company_id), contractor: kName(p.contractor_id), method: methodLabel(p.method), rep: p.reportable ? "Yes" : "No" })) }]);
  }
  return (
    <div className="panel flush">
      <div className="toolbar">
        <div className="search"><Search /><input placeholder="Search driver, truck, contractor, company or date" value={q} onChange={e => setQ(e.target.value)} /></div>
        <select value={only} onChange={e => setOnly(e.target.value)}><option value="">All payments</option><option value="true">Counts toward 1099</option><option value="false">Not counted</option></select>
        <button className="btn" onClick={exportX}><Download /> Excel</button>
      </div>
      <div className="table-wrap"><table className="list">
        <thead><tr><th>Pay date</th><th>Week</th><th>Company</th><th>Truck</th><th>Driver</th><th>Contractor</th><th className="r">Amount</th><th>Method</th><th>Counts?</th></tr></thead>
        <tbody>{rows.slice(0, 1000).map(p => <tr key={p.source + p.ref_id}>
          <td>{fmtShort(p.pay_date)}{p.date_basis === "week_end_assumed" ? " *" : ""}</td><td>{p.week_start ? fmtWeek(p.week_start) : "Adjustment"}</td>
          <td>{coName(p.company_id)}</td><td>{p.truck_number}</td><td>{p.driver_name}</td><td>{kName(p.contractor_id) || <span className="owe">not linked</span>}</td>
          <td className="r">{money(n(p.amount))}</td><td>{methodLabel(p.method)}</td><td>{p.reportable ? <span className="pill green">Yes</span> : <span className="muted">{p.reason}</span>}</td></tr>)}</tbody>
      </table></div>
      <p className="hint">* No Date Paid was recorded; the last day of the week is used to decide the tax year.</p>
    </div>
  );
}

function Setup({ d, model, year, can, reload }) {
  const act = useAction();
  const p = model.payer || {};
  const [f, setF] = useState({ legal_name: "", dba: "", address1: "", address2: "", city: "", state: "", zip: "", phone: "", email: "", ...p });
  const [ein, setEin] = useState("");
  const [rule, setRule] = useState(null);
  async function savePayer(e) {
    e.preventDefault();
    await act.run(async () => {
      const row = { legal_name: f.legal_name, dba: f.dba || null, address1: f.address1 || null, address2: f.address2 || null, city: f.city || null,
        state: (f.state || "").toUpperCase() || null, zip: f.zip || null, phone: f.phone || null, email: f.email || null, is_default: true };
      const saved = p.id ? (await run(pay("tax_payer").update(row).eq("id", p.id).select()))[0] : (await run(pay("tax_payer").insert(row).select()))[0];
      if (ein.trim()) await payRpc("set_tin", { p_kind: "payer", p_id: saved.id, p_tin: ein });
      setEin(""); reload();
    });
  }
  async function saveRule(e) {
    e.preventDefault();
    await act.run(async () => {
      const row = { tax_year: Number(rule.tax_year), form: rule.form || "1099-NEC", threshold: Number(rule.threshold), irs_due: rule.irs_due || null, recipient_due: rule.recipient_due || null,
        efile_required_at: Number(rule.efile_required_at || 10), excluded_methods: rule.excluded_methods_text.split(",").map(s => s.trim()).filter(Boolean),
        exempt_classifications: rule.exempt_text.split(",").map(s => s.trim()).filter(Boolean), notes: rule.notes || null, source_url: rule.source_url || null };
      await run(pay("tax_rule").upsert(row, { onConflict: "tenant_id,tax_year,form" }));
      setRule(null); reload();
    });
  }
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  return (
    <div className="grid g2">
      <form className="panel form" onSubmit={savePayer}>
        <h3 className="panel-title">Your company (the payer on every 1099)</h3>
        <p className="hint">The trucking companies (Movado, Adani, …) are the companies you work with. The payer is your own legal entity that pays the drivers.</p>
        {[["legal_name", "Legal name"], ["dba", "DBA (optional)"], ["address1", "Street address"], ["address2", "Suite"], ["city", "City"], ["state", "State"], ["zip", "ZIP"], ["phone", "Phone"], ["email", "Email"]]
          .map(([k, l]) => <label key={k}>{l}<input value={f[k] || ""} onChange={e => set(k, e.target.value)} required={k === "legal_name"} /></label>)}
        <label>EIN {p.tin_last4 ? `(on file: **-***${p.tin_last4})` : "(not on file)"}<input value={ein} onChange={e => setEin(e.target.value)} autoComplete="off" placeholder={p.tin_last4 ? "Leave empty to keep" : "12-3456789"} /></label>
        <ErrorNote error={act.error} />
        <button className="btn primary" disabled={act.busy || !can("payroll.tax")}>Save payer</button>
      </form>
      <div className="panel flush">
        <h3 className="panel-title">Tax rules by year</h3>
        <p className="hint">Thresholds and deadlines are stored here, not written into the program. Check the IRS Instructions for Forms 1099-MISC and 1099-NEC each year and update them.</p>
        <table className="list"><thead><tr><th>Year</th><th>Form</th><th className="r">Threshold</th><th>IRS due</th><th>Recipient due</th><th>Not counted</th><th /></tr></thead>
          <tbody>{d.rules.map(r => <tr key={r.tax_year + r.form}><td><b>{r.tax_year}</b></td><td>{r.form}</td><td className="r">{money(n(r.threshold))}</td>
            <td>{fmtShort(r.irs_due)}</td><td>{fmtShort(r.recipient_due)}</td><td className="muted">{(r.excluded_methods || []).map(methodLabel).join(", ")}; {(r.exempt_classifications || []).join(", ")}</td>
            <td><button className="btn small" onClick={() => setRule({ ...r, excluded_methods_text: (r.excluded_methods || []).join(", "), exempt_text: (r.exempt_classifications || []).join(", ") })}>Edit</button></td></tr>)}</tbody></table>
        <div className="toolbar"><button className="btn" onClick={() => { const last = d.rules[0] || {}; setRule({ ...last, tax_year: (last.tax_year || year) + 1, irs_due: "", recipient_due: "",
          notes: "Copied from the previous year — check the IRS instructions for this year's threshold (indexed for inflation from 2027).", excluded_methods_text: (last.excluded_methods || ["card", "payment_app"]).join(", "),
          exempt_text: (last.exempt_classifications || ["c_corp", "s_corp", "llc_c", "llc_s"]).join(", ") }); }}><Plus /> Add a year</button></div>
        {d.rules.map(r => r.notes && <p key={r.tax_year} className="hint"><b>{r.tax_year}:</b> {r.notes} {r.source_url && <a href={r.source_url} target="_blank" rel="noreferrer">IRS instructions</a>}</p>)}
      </div>
      {rule && (
        <Modal title={`1099 rule for ${rule.tax_year}`} onClose={() => setRule(null)}>
          <form className="form" onSubmit={saveRule}>
            <label>Tax year<input type="number" value={rule.tax_year} onChange={e => setRule({ ...rule, tax_year: e.target.value })} required /></label>
            <label>Report when payments to a person reach<input value={rule.threshold ?? ""} onChange={e => setRule({ ...rule, threshold: e.target.value })} required inputMode="decimal" /></label>
            <label>File with IRS by<input type="date" value={rule.irs_due || ""} onChange={e => setRule({ ...rule, irs_due: e.target.value })} /></label>
            <label>Give recipients their copy by<input type="date" value={rule.recipient_due || ""} onChange={e => setRule({ ...rule, recipient_due: e.target.value })} /></label>
            <label>E-filing required at (number of returns)<input type="number" value={rule.efile_required_at ?? 10} onChange={e => setRule({ ...rule, efile_required_at: e.target.value })} /></label>
            <label>Payment methods not counted (reported on 1099-K)<input value={rule.excluded_methods_text} onChange={e => setRule({ ...rule, excluded_methods_text: e.target.value })} /></label>
            <label>Classifications not counted (corporations)<input value={rule.exempt_text} onChange={e => setRule({ ...rule, exempt_text: e.target.value })} /></label>
            <label>Notes<textarea value={rule.notes || ""} onChange={e => setRule({ ...rule, notes: e.target.value })} /></label>
            <label>Source<input value={rule.source_url || ""} onChange={e => setRule({ ...rule, source_url: e.target.value })} /></label>
            <ErrorNote error={act.error} />
            <div className="modal-actions"><button type="button" className="btn" onClick={() => setRule(null)}>Cancel</button><button className="btn primary" disabled={act.busy}>Save</button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function History({ d, years, setYear, setTab }) {
  return (
    <div className="panel flush">
      <p className="hint">Every tax year is kept. Finalized forms never change; a correction is a new form linked to the original.</p>
      <table className="list"><thead><tr><th>Tax year</th><th className="r">Forms</th><th className="r">Finalized</th><th className="r">Filed (confirmed)</th><th /></tr></thead>
        <tbody>{years.map(y => { const fs = d.allForms.filter(f => f.tax_year === y && f.status !== "void"); return (
          <tr key={y} className="clickable" onClick={() => { setYear(y); setTab("forms"); }}><td><b>{y}</b></td><td className="r">{fs.length}</td>
            <td className="r">{fs.filter(f => f.status === "finalized").length}</td><td className="r">{fs.filter(f => ["submitted", "accepted"].includes(f.filing_status)).length}</td>
            <td className="r"><button className="btn small">Open</button></td></tr>); })}</tbody></table>
    </div>
  );
}
