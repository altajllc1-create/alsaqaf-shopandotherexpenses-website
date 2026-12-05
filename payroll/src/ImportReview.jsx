import React, { useMemo, useState } from "react";
import { CheckCircle2, Download, FileText, Search, Upload, XCircle } from "lucide-react";
import { fmtShort, fmtWeek, money, pay, payRpc, run, sortCompanies, supabase } from "./lib.js";
import { fetchAll } from "./History.jsx";
import { Confirm, ErrorNote, Modal, PageHeader, useAction, useLoad } from "./ui.jsx";

// What each flag means, in plain words. "blocking" flags need a person to look at the row.
export const FLAG_INFO = {
  week_inferred: ["Week proposed from order", "The original heads this section 'Week 03/27/2026' like 26 others. The week shown was worked out from the section's position.", false],
  week_label_interpreted: ["Week read from pay day", "The heading is a Friday (for example 01/30/2026). It was read as the pay day for the Sunday-Saturday week that ended the Saturday before.", false],
  week_unknown: ["No week", "No week could be given to this record.", true],
  duplicate_week: ["Whole week repeated", "This section repeats the section before it line for line.", true],
  possible_duplicate: ["Possible duplicate", "Exactly the same driver and amounts appear in another week.", true],
  company_missing: ["No company written", "The original has no company heading above this record.", true],
  receipt_suggests_other_company: ["Company may be wrong", "The Pay Received panel shows another company paying exactly this driver's amount.", true],
  sheet_math_differs: ["Original's math differs", "The Total or Net printed in the original doesn't equal its own inputs. The inputs are imported; the website recalculates.", true],
  rate_unusual: ["Unusual percentage", "The % amount is not 10% or 12% of Load Pay.", true],
  paid_but_marked_not_paid: ["Paid but 'Not Paid'", "An amount was paid but the status says Not Paid.", true],
  status_blank: ["No status written", "An amount was paid but no status was written; 'Paid' is proposed.", true],
  two_names_written: ["Two names written", "The row shows one name in the Driver column and another in the middle column.", true],
  not_a_person: ["Not a person", "'Shop Invoice' looks like an expense written in the staff section.", true],
  truck_shared_in_week: ["Truck number repeated", "The same truck number is written for different drivers in this week. The number is kept exactly as written.", false]
};
const flagLabel = f => FLAG_INFO[f]?.[0] || f;
const isBlocking = f => FLAG_INFO[f]?.[2] ?? true;
const DECISION = { pending: ["Pending", "yellow"], approved: ["Approved", "green"], excluded: ["Left out", "red"] };
const num = v => (v === undefined || v === null ? null : Number(v));

async function loadImport() {
  const batches = await run(pay("import_batch").select("*").order("created_at", { ascending: false }));
  const batch = batches[0];
  if (!batch) return { batch: null };
  const [rows, cmap, dmap, rec] = await Promise.all([
    fetchAll(() => pay("import_row").select("*").eq("batch_id", batch.id).order("seq")),
    run(pay("import_company_map").select("*").eq("batch_id", batch.id).order("source_company")),
    run(pay("import_driver_map").select("*").eq("batch_id", batch.id).order("source_company").order("source_name")),
    payRpc("import_reconciliation", { p_batch: batch.id })
  ]);
  return { batch, batches, rows, cmap, dmap, rec };
}

const TABS = [["attention", "Needs attention"], ["weeks", "Weeks"], ["companies", "Companies"], ["drivers", "Drivers"],
  ["reconcile", "Reconciliation"], ["all", "All records"], ["findings", "Findings"]];

export function ImportReview({ companies, drivers, can, reloadOrg }) {
  const h = useLoad(loadImport, []);
  const [tab, setTab] = useState("attention");
  const [finalizing, setFinalizing] = useState(false);
  const act = useAction();
  const d = h.data;
  const open = d?.batch?.status === "review";
  const lines = useMemo(() => (d?.rows || []).filter(r => r.kind === "line"), [d]);

  if (h.loading && !d) return <div className="loading">Loading…</div>;
  if (!d?.batch) return (<><PageHeader title="Historical Import Review" /><ErrorNote error={h.error} /><div className="panel empty">No import has been loaded yet.</div></>);

  const count = fn => lines.filter(fn).length;
  const sumPaid = list => list.reduce((a, r) => a + (num(r.v.paid) || 0), 0);
  const stats = {
    total: lines.length, approved: count(r => r.decision === "approved"), excluded: count(r => r.decision === "excluded"),
    pending: count(r => r.decision === "pending"), imported: count(r => r.line_id),
    noDate: count(r => !r.week_start), noCompany: count(r => r.flags.includes("company_missing")),
    dups: count(r => r.flags.includes("possible_duplicate") || r.flags.includes("duplicate_week")),
    conflicts: count(r => r.flags.some(f => ["sheet_math_differs", "rate_unusual", "paid_but_marked_not_paid", "receipt_suggests_other_company", "two_names_written"].includes(f))),
    review: count(r => r.decision === "pending" && r.flags.some(isBlocking))
  };
  const collisions = sameWeekCollisions(lines, d.cmap, d.dmap);
  const unconfirmed = d.cmap.filter(m => !m.confirmed).length + d.dmap.filter(m => !m.confirmed).length;

  async function decide(ids, decision, note) {
    await act.run(async () => { await payRpc("import_decide", { p_batch: d.batch.id, p_rows: ids, p_decision: decision, p_note: note || null }); h.reload(); });
  }
  async function downloadOriginal() {
    const { data, error } = await supabase.storage.from("import-sources").createSignedUrl(d.batch.source_path, 300);
    if (error) throw error;
    window.open(data.signedUrl, "_blank", "noopener");
  }
  async function attachOriginal(file) {
    const path = `${d.batch.tenant_id}/${d.batch.id}/${file.name.replace(/[^A-Za-z0-9._-]+/g, "-")}`;
    const { error } = await supabase.storage.from("import-sources").upload(path, file, { upsert: false });
    if (error) throw new Error(error.message);
    await payRpc("import_set_source", { p_batch: d.batch.id, p_path: path });
    h.reload();
  }
  async function exportReview() {
    const { exportImportReview } = await import("./reportExports.js");
    await exportImportReview({ batch: d.batch, rows: d.rows, cmap: d.cmap, dmap: d.dmap, rec: d.rec, companies, drivers });
  }

  return (
    <>
      <PageHeader title="Historical Import Review"
        sub={`${d.batch.source_name} · read ${fmtShort(d.batch.created_at.slice(0, 10))} · ${d.batch.status === "finalized" ? `finalized ${fmtShort(d.batch.finalized_at.slice(0, 10))}` : "not finalized — nothing has been written to the weekly sheets yet"}`}>
        {d.batch.source_path ? <button className="btn" onClick={() => act.run(downloadOriginal)}><FileText /> Original file</button> : (
          <label className="btn" title="Keep a copy of the original file with this import"><Upload /> Upload original file
            <input type="file" hidden accept="application/pdf,.xlsx,.xls,.csv" onChange={e => { const f = e.target.files?.[0]; if (f) act.run(() => attachOriginal(f)); }} /></label>
        )}
        <button className="btn" onClick={() => act.run(exportReview)}><Download /> Export review (Excel)</button>
        {open && can("payroll.history_manage") && (
          <button className="btn primary" disabled={stats.pending > 0 || unconfirmed > 0} title={stats.pending || unconfirmed ? "Decide every record and confirm every company and driver first" : ""}
            onClick={() => setFinalizing(true)}>Finalize import</button>
        )}
      </PageHeader>
      <ErrorNote error={h.error || act.error} />

      <div className="cards compact">
        <Card label="Payment records found" value={stats.total} note={`${money(sumPaid(lines))} paid to drivers`} />
        <Card label="Imported to the website" value={stats.imported} tone={stats.imported === stats.total - stats.excluded && stats.imported ? "good" : ""} />
        <Card label="Approved" value={stats.approved} />
        <Card label="Left out" value={stats.excluded} note={money(sumPaid(lines.filter(r => r.decision === "excluded")))} />
        <Card label="Still to decide" value={stats.pending} tone={stats.pending ? "bad" : "good"} />
      </div>
      <div className="cards compact">
        <Card label="Missing dates" value={stats.noDate} tone={stats.noDate ? "bad" : ""} />
        <Card label="Missing company" value={stats.noCompany} tone={stats.noCompany ? "bad" : ""} />
        <Card label="Possible duplicates" value={stats.dups} tone={stats.dups ? "bad" : ""} />
        <Card label="Conflicting amounts" value={stats.conflicts} tone={stats.conflicts ? "bad" : ""} />
        <Card label="Need your review" value={stats.review} tone={stats.review ? "bad" : "good"} note={unconfirmed ? `${unconfirmed} company/driver matches to confirm` : ""} />
      </div>

      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "tab active" : "tab"} onClick={() => setTab(k)}>{label}</button>)}
      </div>

      {tab === "attention" && collisions.length > 0 && (
        <div className="notice warn"><div><b>Same person twice in one week ({collisions.length}).</b> These rows go to the same website person in the same week. The website keeps one line per person per week. If it is the same person, combine them into one line (amounts are added, both originals kept). Otherwise match one row to a different person on the Drivers tab, or leave one out with a reason.
          <ul>{collisions.map(c => <li key={c.key}>{fmtWeek(c.week)}: {c.rows.map(r => `${r.source_name} (${r.source_ref}, paid ${money(num(r.v.paid) || 0)})`).join(" and ")}
            {open && <> <button className="btn small" disabled={act.busy} onClick={() => act.run(async () => { await payRpc("import_combine", { p_batch: d.batch.id, p_rows: c.rows.map(r => r.id), p_note: "Same person, combine into one line" }); h.reload(); })}>Combine into one line</button></>}</li>)}</ul></div></div>
      )}
      {tab === "attention" && <Attention lines={lines} open={open} decide={decide} busy={act.busy} />}
      {tab === "weeks" && <Weeks rows={d.rows} open={open} batch={d.batch} decide={decide} reload={h.reload} />}
      {tab === "companies" && <CompanyMap cmap={d.cmap} companies={companies} open={open} batch={d.batch} reload={h.reload} lines={lines} />}
      {tab === "drivers" && <DriverMap dmap={d.dmap} cmap={d.cmap} companies={companies} drivers={drivers} open={open} batch={d.batch} reload={h.reload} lines={lines} />}
      {tab === "reconcile" && <Reconcile rec={d.rec} rows={d.rows} />}
      {tab === "all" && <RowTable rows={lines} open={open} decide={decide} busy={act.busy} />}
      {tab === "findings" && <Findings batch={d.batch} />}

      {finalizing && (
        <Confirm title="Finalize the historical import?" confirmLabel="Finalize"
          message={`${stats.approved} approved records will be written to the weekly sheets (${stats.excluded} left out). New companies and drivers are added archived. This can't be undone from the website; the original file and every decision stay on record.`}
          onConfirm={async () => { await payRpc("import_finalize", { p_batch: d.batch.id }); h.reload(); reloadOrg(); }}
          onClose={() => setFinalizing(false)} />
      )}
    </>
  );
}

/** Rows that would land on the same website person in the same week (pay.line allows one per week). */
function sameWeekCollisions(lines, cmap, dmap) {
  const target = r => {
    const dm = dmap.find(m => m.source_company === r.source_company && m.source_name === r.source_name);
    const cm = cmap.find(m => m.source_company === r.source_company);
    if (!dm) return null;
    return dm.driver_id || `${cm?.company_id || cm?.new_name}|${(dm.new_name || "").toLowerCase()}|${dm.new_truck || ""}`;
  };
  const g = {};
  for (const r of lines) if (r.week_start && r.decision !== "excluded") { const t = target(r); if (t) (g[r.week_start + "#" + t] ||= []).push(r); }
  return Object.entries(g).filter(([, rs]) => rs.length > 1 && !(rs[0].combine_group && rs.every(r => r.combine_group === rs[0].combine_group))).map(([key, rs]) => ({ key, week: rs[0].week_start, rows: rs }));
}

function Card({ label, value, note, tone = "" }) {
  return <div className={`card ${tone}`}><span className="card-label">{label}</span><span className="card-value">{value}</span>{note && <span className="card-note">{note}</span>}</div>;
}

function Attention({ lines, open, decide, busy }) {
  const groups = Object.keys(FLAG_INFO).filter(isBlocking)
    .map(f => ({ f, rows: lines.filter(r => r.flags.includes(f) && r.decision === "pending") })).filter(g => g.rows.length);
  const clean = lines.filter(r => r.decision === "pending" && !r.flags.some(isBlocking));
  return (
    <>
      {open && clean.length > 0 && (
        <div className="panel">
          <p><b>{clean.length} records</b> have no problems found (only week notes such as "week proposed from order"). Check the Weeks tab, then approve them together.</p>
          <button className="btn primary" disabled={busy} onClick={() => decide(clean.map(r => r.id), "approved")}><CheckCircle2 /> Approve {clean.length} records without problems</button>
        </div>
      )}
      {groups.length === 0 && <div className="panel empty">Nothing waiting for review.</div>}
      {groups.map(({ f, rows }) => (
        <details key={f} className="panel" open={rows.length <= 20}>
          <summary><b>{flagLabel(f)}</b> · {rows.length} record{rows.length === 1 ? "" : "s"} <span className="muted">— {FLAG_INFO[f][1]}</span></summary>
          <RowTable rows={rows} open={open} decide={decide} busy={busy} compact />
        </details>
      ))}
    </>
  );
}

export function RowTable({ rows, open, decide, busy, compact }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(new Set());
  const [excluding, setExcluding] = useState(null);
  const [limit, setLimit] = useState(200);
  const needle = q.trim().toLowerCase();
  const shown = rows.filter(r => !needle || [r.source_name, r.source_truck, r.source_company, r.source_ref, r.week_start, r.week_label, r.v.note]
    .some(s => String(s || "").toLowerCase().includes(needle)));
  const toggle = id => setSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const ids = [...sel].filter(id => shown.some(r => r.id === id));
  return (
    <div className={compact ? "" : "panel flush"}>
      <div className="toolbar">
        {!compact && <div className="search"><Search /><input placeholder="Search driver, truck, company, week or page" value={q} onChange={e => setQ(e.target.value)} /></div>}
        {open && <>
          <button className="btn" disabled={!ids.length || busy} onClick={() => decide(ids, "approved").then(() => setSel(new Set()))}><CheckCircle2 /> Approve {ids.length || ""}</button>
          <button className="btn" disabled={!ids.length || busy} onClick={() => setExcluding(ids)}><XCircle /> Leave out {ids.length || ""}</button>
          <button className="btn ghost" disabled={!ids.length || busy} onClick={() => decide(ids, "pending").then(() => setSel(new Set()))}>Back to pending</button>
          <button className="btn ghost" onClick={() => setSel(new Set(shown.map(r => r.id)))}>Select all {shown.length}</button>
        </>}
      </div>
      <div className="table-wrap">
        <table className="list">
          <thead><tr>{open && <th />}<th>Source</th><th>Week</th><th>Company (as written)</th><th>Truck#</th><th>Driver (as written)</th>
            <th className="r">Load Pay</th><th className="r">%</th><th className="r">Fuel</th><th className="r">Deduction</th><th className="r">Credit</th>
            <th className="r">Driver Payed</th><th className="r">Driver Payment</th><th>Status</th><th>Note</th><th>Checks</th><th>Decision</th></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={17} className="empty">No records.</td></tr>}
            {shown.slice(0, limit).map(r => {
              const [dl, dt] = DECISION[r.decision];
              return (
                <tr key={r.id}>
                  {open && <td><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} aria-label="Select" /></td>}
                  <td className="nowrap muted">#{r.block} · {r.source_ref}</td>
                  <td className="nowrap">{r.week_start ? fmtWeek(r.week_start) : <span className="owe">Unknown</span>}</td>
                  <td>{r.source_company || <span className="owe">(none)</span>}</td>
                  <td>{r.source_truck}</td>
                  <td><b>{r.source_name}</b>{r.v.other_name_written && <div className="muted">also: {r.v.other_name_written}</div>}</td>
                  <td className="r">{money(num(r.v.load_pay))}</td>
                  <td className="r">{money(num(r.v.pct_amount))}{r.target_pct !== null && <div className="muted">{+Number(r.target_pct)}%</div>}</td>
                  <td className="r">{money(num(r.v.fuel))}</td>
                  <td className="r">{money(num(r.v.deduction))}</td>
                  <td className="r">{money(num(r.v.credit))}</td>
                  <td className="r">{money(num(r.v.driver_payed))}</td>
                  <td className="r"><b>{money(num(r.v.paid))}</b></td>
                  <td>{r.v.status || <span className="muted">blank</span>}</td>
                  <td className="muted">{r.v.note}{r.v.receipt_evidence && <div>Panel: {r.v.receipt_evidence}</div>}</td>
                  <td>{r.flags.map(f => <span key={f} className={`pill ${isBlocking(f) ? "red" : "yellow"}`} title={FLAG_INFO[f]?.[1]}>{flagLabel(f)}</span>)}</td>
                  <td><span className={`pill ${dt}`}>{dl}</span>{r.combine_group && <span className="pill gray" title="Added together with another record of the same person and week">Combined</span>}{r.decision_note && <div className="muted">{r.decision_note}</div>}{r.line_id && <div className="muted">In website</div>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {shown.length > limit && <button className="btn ghost load-more" onClick={() => setLimit(l => l + 500)}>Show more ({shown.length - limit} more)</button>}
      {excluding && <ExcludeDialog n={excluding.length} onClose={() => setExcluding(null)}
        onSave={async note => { await decide(excluding, "excluded", note); setSel(new Set()); setExcluding(null); }} />}
    </div>
  );
}

function ExcludeDialog({ n, onSave, onClose }) {
  const [note, setNote] = useState("");
  return (
    <Modal title={`Leave out ${n} record${n === 1 ? "" : "s"}`} sub="They stay on the review list with your reason; nothing is deleted." onClose={onClose}>
      <form className="form" onSubmit={e => { e.preventDefault(); onSave(note); }}>
        <label>Reason<input autoFocus value={note} onChange={e => setNote(e.target.value)} placeholder="For example: duplicate of the week before" required /></label>
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn danger">Leave out</button></div>
      </form>
    </Modal>
  );
}

function Weeks({ rows, open, batch, decide, reload }) {
  const act = useAction();
  const [editing, setEditing] = useState(null);
  const byBlock = {};
  for (const r of rows) (byBlock[r.block] ||= []).push(r);
  const blocks = Object.entries(byBlock).map(([b, rs]) => {
    const ls = rs.filter(r => r.kind === "line");
    const tot = rs.find(r => r.kind === "week_total");
    const note = rs.find(r => r.kind === "note");
    return { block: Number(b), ls, tot, note, first: ls[0] || rs[0] };
  }).sort((a, b) => a.block - b.block);
  const dateCount = {};
  for (const b of blocks) if (b.first.week_start) dateCount[b.first.week_start] = (dateCount[b.first.week_start] || 0) + 1;
  return (
    <div className="panel flush">
      <ErrorNote error={act.error} />
      <div className="table-wrap">
        <table className="list">
          <thead><tr><th>Section</th><th>Heading in the original</th><th>Week</th><th>How the week was found</th><th className="r">Records</th>
            <th className="r">Driver Payment</th><th className="r">Sheet total</th><th>Decided</th><th /></tr></thead>
          <tbody>
            {blocks.map(({ block, ls, tot, first, note }) => {
              const paid = ls.reduce((a, r) => a + (num(r.v.paid) || 0), 0);
              const sheetPaid = tot ? num(tot.v.sheet?.paid) : null;
              const decided = ls.filter(r => r.decision !== "pending").length;
              return (
                <tr key={block}>
                  <td>#{block}<div className="muted">{first.source_ref}</div></td>
                  <td>{first.week_label || <span className="muted">none</span>}</td>
                  <td className="nowrap">{first.week_start ? <b>{fmtWeek(first.week_start)}</b> : <span className="owe">Unknown</span>}
                    {first.pay_date && <div className="muted">paid {fmtShort(first.pay_date)}</div>}
                    {first.week_start && dateCount[first.week_start] > 1 && <div className="owe">Same week as another section</div>}</td>
                  <td>{{ label: "Written in the heading", inferred: "Worked out from the order", none: "Not given" }[first.week_basis]}
                    {first.flags.includes("duplicate_week") && <div><span className="pill red">Repeats section {block - 1}</span></div>}</td>
                  <td className="r">{ls.length}</td>
                  <td className="r">{money(paid)}</td>
                  <td className="r">{sheetPaid !== null ? money(sheetPaid) : ""}{tot?.flags.length > 0 && <div className="muted" title={JSON.stringify(tot.v.differences)}>differs</div>}</td>
                  <td>{decided}/{ls.length}</td>
                  <td className="nowrap">{open && <>
                    <button className="btn small" onClick={() => setEditing({ block, week: first.week_start || "", pay: first.pay_date || "" })}>Change week</button>{" "}
                    <button className="btn small" disabled={!first.week_start} onClick={() => decide(ls.filter(r => r.decision === "pending").map(r => r.id), "approved")}>Approve week</button>
                  </>}
                    {note && <details><summary className="muted">Notes</summary><ul className="muted">{note.v.text.map((t, i) => <li key={i}>{t}</li>)}</ul></details>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editing && (
        <Modal title={`Week for section #${editing.block}`} sub="The week must start on a Sunday (the week start day in Settings). Leave empty if unknown." onClose={() => setEditing(null)}>
          <form className="form" onSubmit={async e => { e.preventDefault();
            if (await act.run(() => payRpc("import_set_week", { p_batch: batch.id, p_block: editing.block, p_week_start: editing.week || null, p_pay_date: editing.pay || null })) !== undefined) { setEditing(null); reload(); } }}>
            <label>Week starts<input type="date" value={editing.week} onChange={e => setEditing({ ...editing, week: e.target.value })} /></label>
            <label>Pay day (if known)<input type="date" value={editing.pay} onChange={e => setEditing({ ...editing, pay: e.target.value })} /></label>
            <ErrorNote error={act.error} />
            <div className="modal-actions"><button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button><button className="btn primary" disabled={act.busy}>Save</button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function CompanyMap({ cmap, companies, open, batch, reload, lines }) {
  const act = useAction();
  const [edit, setEdit] = useState({});
  const usage = s => lines.filter(r => r.source_company === s);
  async function save(m, e = edit[m.source_company] || {}) {
    const companyId = e.company_id ?? m.company_id;
    const newName = e.new_name ?? m.new_name;
    await act.run(async () => {
      await payRpc("import_map_company", { p_batch: batch.id, p_source: m.source_company, p_company: companyId || null, p_new_name: companyId ? null : newName, p_kind: e.kind || m.new_kind });
      reload();
    });
  }
  return (
    <div className="panel flush">
      <p className="hint">Each company heading in the original must be matched to a website company, or added as a new (archived) company. The same driver under two companies is never combined.</p>
      <ErrorNote error={act.error} />
      {open && cmap.some(m => !m.confirmed && (m.company_id || m.new_name)) && (
        <div className="toolbar"><button className="btn" disabled={act.busy} onClick={async () => { for (const m of cmap.filter(x => !x.confirmed && (x.company_id || x.new_name))) await save(m, {}); }}>
          Accept all proposed matches</button></div>
      )}
      <table className="list">
        <thead><tr><th>Heading in the original</th><th className="r">Records</th><th className="r">Driver Payment</th><th>Website company</th><th>Why</th><th>Confirmed</th></tr></thead>
        <tbody>
          {cmap.map(m => {
            const e = edit[m.source_company] || {};
            const cid = e.company_id ?? m.company_id ?? "";
            const u = usage(m.source_company);
            return (
              <tr key={m.source_company}>
                <td><b>{m.source_company || "(no company written)"}</b></td>
                <td className="r">{u.length}</td>
                <td className="r">{money(u.reduce((a, r) => a + (num(r.v.paid) || 0), 0))}</td>
                <td>{open ? (
                  <div className="row-form">
                    <select value={cid || "__new"} onChange={ev => setEdit({ ...edit, [m.source_company]: { ...e, company_id: ev.target.value === "__new" ? null : ev.target.value } })}>
                      <option value="__new">New company…</option>
                      {sortCompanies(companies).map(c => <option key={c.id} value={c.id}>{c.name}{c.active ? "" : " (archived)"}</option>)}
                    </select>
                    {!cid && <input value={e.new_name ?? m.new_name ?? ""} placeholder="New company name" onChange={ev => setEdit({ ...edit, [m.source_company]: { ...e, new_name: ev.target.value } })} />}
                    <button className="btn small" disabled={act.busy || (!cid && !(e.new_name ?? m.new_name))} onClick={() => save(m)}>{m.confirmed ? "Save" : "Confirm"}</button>
                  </div>) : (companies.find(c => c.id === m.company_id)?.name || m.new_name)}</td>
                <td className="muted">{m.suggestion}</td>
                <td>{m.confirmed ? <span className="pill green">Confirmed</span> : <span className="pill yellow">Proposed</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DriverMap({ dmap, cmap, companies, drivers, open, batch, reload, lines }) {
  const act = useAction();
  const [edit, setEdit] = useState({});
  const [q, setQ] = useState("");
  const coOf = s => cmap.find(m => m.source_company === s);
  const key = m => m.source_company + "\u0000" + m.source_name;
  async function save(m, e = edit[key(m)] || {}) {
    const did = e.driver_id ?? m.driver_id;
    await act.run(async () => {
      await payRpc("import_map_driver", { p_batch: batch.id, p_source_company: m.source_company, p_source_name: m.source_name,
        p_driver: did || null, p_new_name: did ? null : (e.new_name ?? m.new_name), p_new_truck: did ? null : (e.new_truck ?? m.new_truck) });
      reload();
    });
  }
  const needle = q.trim().toLowerCase();
  const shown = dmap.filter(m => !needle || (m.source_name + " " + m.source_company + " " + (m.new_name || "")).toLowerCase().includes(needle));
  return (
    <div className="panel flush">
      <p className="hint">Names as written in the original, per company. Match each to a website driver of that company, or add them as an archived driver. Truck numbers are kept as text (007 stays 007); every payment keeps the truck written on it.</p>
      <ErrorNote error={act.error} />
      <div className="toolbar">
        <div className="search"><Search /><input placeholder="Search name or company" value={q} onChange={e => setQ(e.target.value)} /></div>
        {open && <button className="btn" disabled={act.busy} onClick={async () => { for (const m of dmap.filter(x => !x.confirmed && (x.driver_id || x.new_name))) await save(m, {}); }}>Accept all proposed matches</button>}
      </div>
      <div className="table-wrap">
        <table className="list">
          <thead><tr><th>Company (as written)</th><th>Name (as written)</th><th className="r">Records</th><th>Website driver</th><th>Notes</th><th>Confirmed</th></tr></thead>
          <tbody>
            {shown.map(m => {
              const e = edit[key(m)] || {};
              const cm = coOf(m.source_company);
              const pool = drivers.filter(d => d.company_id === cm?.company_id);
              const did = e.driver_id ?? m.driver_id ?? "";
              return (
                <tr key={key(m)}>
                  <td>{m.source_company || "(none)"}<div className="muted">→ {companies.find(c => c.id === cm?.company_id)?.name || cm?.new_name || "not mapped"}</div></td>
                  <td><b>{m.source_name}</b></td>
                  <td className="r">{lines.filter(r => r.source_company === m.source_company && r.source_name === m.source_name).length}</td>
                  <td>{open ? (
                    <div className="row-form">
                      <select value={did || "__new"} onChange={ev => setEdit({ ...edit, [key(m)]: { ...e, driver_id: ev.target.value === "__new" ? null : ev.target.value } })}>
                        <option value="__new">New driver…</option>
                        {pool.map(d => <option key={d.id} value={d.id}>{d.truck_number ? `${d.truck_number} · ` : ""}{d.name}{d.active ? "" : " (archived)"}</option>)}
                      </select>
                      {!did && <>
                        <input value={e.new_name ?? m.new_name ?? ""} placeholder="Name" onChange={ev => setEdit({ ...edit, [key(m)]: { ...e, new_name: ev.target.value } })} />
                        <input className="truck-col" value={e.new_truck ?? m.new_truck ?? ""} placeholder="Truck#" onChange={ev => setEdit({ ...edit, [key(m)]: { ...e, new_truck: ev.target.value } })} />
                      </>}
                      <button className="btn small" disabled={act.busy} onClick={() => save(m)}>{m.confirmed ? "Save" : "Confirm"}</button>
                    </div>) : (drivers.find(x => x.id === m.driver_id)?.name || m.new_name)}</td>
                  <td className="muted">{m.suggestion}</td>
                  <td>{m.confirmed ? <span className="pill green">Confirmed</span> : <span className="pill yellow">Proposed</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Reconcile({ rec, rows }) {
  const totals = rows.filter(r => r.kind === "week_total");
  const t = k => rec.reduce((a, r) => a + Number(r[k] || 0), 0);
  return (
    <>
      <div className="panel flush">
        <h3 className="panel-title">Original vs website, by company and year</h3>
        <div className="table-wrap">
          <table className="list">
            <thead><tr><th>Company</th><th>Year</th><th className="r">Records in original</th><th className="r">Load Pay (original)</th><th className="r">Driver Payment (original)</th>
              <th className="r">Approved</th><th className="r">Left out</th><th className="r">Pending</th><th className="r">In website</th><th className="r">Driver Payment (website)</th><th className="r">Difference</th></tr></thead>
            <tbody>
              {rec.map(r => {
                const diff = Number(r.imported_paid || 0) - Number(r.approved_paid || 0);
                return (
                  <tr key={r.company + r.yr}>
                    <td><b>{r.company}</b></td><td>{r.yr}</td><td className="r">{r.source_rows}</td><td className="r">{money(Number(r.source_load_pay))}</td>
                    <td className="r">{money(Number(r.source_paid))}</td><td className="r">{r.approved_rows}</td>
                    <td className="r">{r.excluded_rows}{Number(r.excluded_paid) ? <div className="muted">{money(Number(r.excluded_paid))}</div> : null}</td>
                    <td className="r">{r.pending_rows}</td><td className="r">{r.imported_rows}</td><td className="r">{money(Number(r.imported_paid || 0))}</td>
                    <td className={`r${r.imported_rows && Math.abs(diff) > 0.004 ? " owe" : ""}`}>{r.imported_rows ? money(diff) : "–"}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr><td colSpan={2}><b>All</b></td><td className="r">{t("source_rows")}</td><td className="r">{money(t("source_load_pay"))}</td><td className="r">{money(t("source_paid"))}</td>
              <td className="r">{t("approved_rows")}</td><td className="r">{t("excluded_rows")}</td><td className="r">{t("pending_rows")}</td><td className="r">{t("imported_rows")}</td>
              <td className="r">{money(t("imported_paid"))}</td><td /></tr></tfoot>
          </table>
        </div>
        <p className="hint">Records combined into one line count as two records but one website line. "Difference" compares what is in the website with what you approved. Every record of the original is counted once: approved, left out (with your reason) or pending.</p>
      </div>
      <div className="panel flush">
        <h3 className="panel-title">Each week's totals row in the original vs the sum of its lines</h3>
        <div className="table-wrap">
          <table className="list">
            <thead><tr><th>Section</th><th>Week</th><th className="r">Load Pay: sheet</th><th className="r">Load Pay: lines</th><th className="r">Driver Payment: sheet</th><th className="r">Driver Payment: lines</th><th>Differences</th></tr></thead>
            <tbody>
              {totals.map(r => (
                <tr key={r.id}>
                  <td>#{r.block}</td><td className="nowrap">{r.week_start ? fmtWeek(r.week_start) : "Unknown"}</td>
                  <td className="r">{money(num(r.v.sheet?.load_pay))}</td><td className="r">{money(num(r.v.lines_sum?.load_pay))}</td>
                  <td className="r">{money(num(r.v.sheet?.paid))}</td><td className="r">{money(num(r.v.lines_sum?.paid))}</td>
                  <td className="muted">{Object.entries(r.v.differences || {}).map(([k, v]) => `${k}: ${money(v)}`).join(" · ") || "none"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function Findings({ batch }) {
  const s = batch.summary || {};
  return (
    <div className="panel">
      <h3 className="panel-title">What was found in the original</h3>
      <p>{s.source_pages} pages, {s.sections} weekly sections, {s.line_rows} payment records ({money(s.paid_total)} Driver Payment, {money(s.load_pay_total)} Load Pay), weeks {s.first_week && fmtWeek(s.first_week)} to {s.last_week && fmtWeek(s.last_week)}.</p>
      <ul>{(s.findings || []).map((f, i) => <li key={i}>{f}</li>)}</ul>
      <p className="hint">File fingerprint (SHA-256): <code>{batch.source_sha256}</code> · read by {batch.parser}</p>
    </div>
  );
}
