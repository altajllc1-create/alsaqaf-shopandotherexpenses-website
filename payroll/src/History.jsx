import React, { useMemo, useState } from "react";
import { ChevronRight, Download, FileText, Search } from "lucide-react";
import {
  computeLine, computeStaff, fmtMonth, fmtShort, fmtWeek, isStaff, money, monthKey, pay, receiptInfo, run, sortCompanies, STATUS,
  statusInfo, sumRows, methodLabel
} from "./lib.js";
import { ErrorNote, PageHeader, useLoad } from "./ui.jsx";

/** PostgREST returns at most 1000 rows per request, so page through everything. */
export async function fetchAll(make) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = await run(make().range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

export async function loadHistory() {
  const [weeks, lines, receipts] = await Promise.all([
    run(pay("week").select("*").order("week_start", { ascending: false })),
    fetchAll(() => pay("line").select("*").order("id")),
    fetchAll(() => pay("company_receipt").select("*").order("id"))
  ]);
  return { weeks, lines, receipts };
}

const TABS = [["weeks", "Weekly history"], ["companies", "By company"], ["months", "Monthly totals"], ["years", "Yearly totals"], ["drivers", "Driver & truck lookup"]];

export function History({ companies, openWeek }) {
  const h = useLoad(loadHistory, []);
  const [tab, setTab] = useState("weeks");
  const [q, setQ] = useState("");
  const [company, setCompany] = useState("");
  const [status, setStatus] = useState("");
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const companyById = useMemo(() => Object.fromEntries(companies.map(c => [c.id, c])), [companies]);
  const weekById = useMemo(() => Object.fromEntries((h.data?.weeks || []).map(w => [w.id, w])), [h.data]);

  // every line with its week and calculated values
  const rows = useMemo(() => (h.data?.lines || []).map(l => {
    const w = weekById[l.week_id];
    return { l, w, c: isStaff(companyById[l.company_id]) ? computeStaff(l) : computeLine(l, w?.formulas) };
  }).filter(r => r.w), [h.data, weekById, companyById]);

  const years = [...new Set((h.data?.weeks || []).map(w => w.week_start.slice(0, 4)))].sort().reverse();
  const needle = q.trim().toLowerCase();
  const match = r => {
    if (company && r.l.company_id !== company) return false;
    if (status && r.l.status !== status) return false;
    if (year && !r.w.week_start.startsWith(year)) return false;
    if (month && r.w.week_start.slice(5, 7) !== month) return false;
    if (from && r.w.week_end < from) return false;
    if (to && r.w.week_start > to) return false;
    if (!needle) return true;
    return [r.l.driver_name, r.l.truck_number, companyById[r.l.company_id]?.name, r.w.week_start, r.l.notes].some(s => (s || "").toLowerCase().includes(needle));
  };
  const picked = rows.filter(match);
  const filtering = !!(needle || company || status || year || month || from || to);

  const byWeek = groupBy(picked, r => r.l.week_id);
  const weekRows = (h.data?.weeks || []).filter(w => (!year || w.week_start.startsWith(year)) && (!month || w.week_start.slice(5, 7) === month) && (!filtering || byWeek[w.id]))
    .map(w => ({ w, rs: byWeek[w.id] || [] }));
  const byMonth = groupBy(picked, r => monthKey(r.w.week_start));
  const monthRows = Object.keys(byMonth).sort().reverse().map(k => ({ k, rs: byMonth[k], weeks: new Set(byMonth[k].map(r => r.l.week_id)).size }));
  const byYear = groupBy(picked, r => r.w.week_start.slice(0, 4));
  const yearRows = Object.keys(byYear).sort().reverse().map(k => ({ k, rs: byYear[k], weeks: new Set(byYear[k].map(r => r.l.week_id)).size }));
  const lookupRows = [...picked].sort((a, b) => b.w.week_start.localeCompare(a.w.week_start) || a.l.driver_name.localeCompare(b.l.driver_name));
  const all = sumRows(picked.map(r => r.c));
  // week × company: what each company paid its drivers, and the pay received from it
  const receiptOf = (weekId, companyId) => (h.data?.receipts || []).find(r => r.week_id === weekId && r.company_id === companyId);
  const companyRows = Object.values(groupBy(picked, r => r.l.week_id + "|" + r.l.company_id))
    .map(rs => ({ w: rs[0].w, company: companyById[rs[0].l.company_id] || { name: "Company", sort: 0 }, rs }))
    .sort((a, b) => b.w.week_start.localeCompare(a.w.week_start)
      || (isStaff(a.company) - isStaff(b.company)) || (!a.company.active - !b.company.active) || (a.company.sort - b.company.sort)
      || a.company.name.localeCompare(b.company.name));

  async function exportRows(kind) {
    const { excelTables, pdfTable, PAYMENT_COLUMNS } = await import("./reportExports.js");
    const data = lookupRows.map(({ l, w, c }) => ({ week: fmtWeek(w.week_start), pay_date: w.pay_date || "", company: companyById[l.company_id]?.name || "", truck: l.truck_number || "",
      driver: l.driver_name, blocks: l.blocks ?? "", load_pay: c.load_pay, pct: l.pct ?? "", pct_amount: c.pct_amount, fuel: c.fuel, deduction: c.deduction, credit: c.credit,
      tolls: c.tolls, driver_payment: c.driver_payment, total: c.total, net: c.net, paid_amount: c.paid_amount, status: statusInfo(l.status)[1], paid_date: l.paid_date || "",
      method: methodLabel(l.paid_method), notes: l.notes || "", source: w.source === "import" ? "Imported" : "" }));
    const totals = { week: "Total", ...sumRows(picked.map(r => r.c)) };
    const sum = rs => { const t = sumRows(rs.map(r => r.c)); return { ...t, deduction: t.deduction + t.tolls }; };
    const periodCols = first => [{ label: first, key: "k" }, { label: "Weeks", key: "weeks" }, { label: "Load Pay", key: "load_pay", money: true }, { label: "%", key: "pct_amount", money: true },
      { label: "Fuel", key: "fuel", money: true }, { label: "Deductions + tolls", key: "deduction", money: true }, { label: "Credits", key: "credit", money: true },
      { label: "Driver Payed", key: "driver_payment", money: true }, { label: "Net", key: "net", money: true }, { label: "Driver Payment (paid)", key: "paid_amount", money: true }, { label: "Still Owed", key: "outstanding", money: true }];
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === "pdf") return pdfTable(`payments-history-${stamp}.pdf`, { title: "ALSAQQAF LOGISTICS LLC · Payment history", sub: `${data.length} payments${filtering ? " (filtered)" : ""}`,
      columns: PAYMENT_COLUMNS.filter(c => !["pay_date", "blocks", "pct", "source"].includes(c.key)), rows: data, totals });
    return excelTables(`payments-history-${stamp}.xlsx`, [
      { name: "Payments", columns: PAYMENT_COLUMNS, rows: data, totals },
      { name: "Weekly totals", columns: periodCols("Week"), rows: weekRows.filter(x => x.rs.length).map(({ w, rs }) => ({ k: fmtWeek(w.week_start), weeks: 1, ...sum(rs) })) },
      { name: "Monthly totals", columns: periodCols("Month"), rows: monthRows.map(({ k, rs, weeks }) => ({ k: fmtMonth(k), weeks, ...sum(rs) })) },
      { name: "Yearly totals", columns: periodCols("Year"), rows: yearRows.map(({ k, rs, weeks }) => ({ k, weeks, ...sum(rs) })) }
    ]);
  }

  return (
    <>
      <PageHeader title="Historical Payments" sub="Every week is kept, including imported history. Search any driver, truck, company or date; see weekly, monthly and yearly totals.">
        <button className="btn" disabled={!picked.length} onClick={() => exportRows("xlsx")}><Download /> Excel</button>
        <button className="btn" disabled={!picked.length} onClick={() => exportRows("pdf")}><FileText /> PDF</button>
      </PageHeader>
      <ErrorNote error={h.error} />

      <div className="cards compact">
        <div className="card"><span className="card-label">Weeks saved</span><span className="card-value">{(h.data?.weeks || []).length}</span></div>
        <div className="card"><span className="card-label">Load Pay{filtering ? " (filtered)" : ""}</span><span className="card-value">{money(all.load_pay)}</span></div>
        <div className="card"><span className="card-label">Driver Payments</span><span className="card-value">{money(all.driver_payment)}</span></div>
        <div className="card good"><span className="card-label">Paid</span><span className="card-value">{money(all.paid_amount)}</span></div>
        <div className={`card ${all.outstanding > 0 ? "bad" : "good"}`}><span className="card-label">Still Owed</span><span className="card-value">{money(all.outstanding)}</span></div>
      </div>

      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "tab active" : "tab"} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      <div className="toolbar">
        <div className="search">
          <Search />
          <input placeholder="Search driver, truck or company" value={q} onChange={e => setQ(e.target.value)} />
        </div>
        <select value={company} onChange={e => setCompany(e.target.value)} aria-label="Company">
          <option value="">All companies</option>
          {sortCompanies(companies).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label="Payment status">
          <option value="">All statuses</option>
          {STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select value={year} onChange={e => setYear(e.target.value)} aria-label="Year">
          <option value="">All years</option>
          {years.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        <select value={month} onChange={e => setMonth(e.target.value)} aria-label="Month">
          <option value="">All months</option>
          {MONTHS.map((m, i) => <option key={m} value={String(i + 1).padStart(2, "0")}>{m}</option>)}
        </select>
        <label className="inline-date">From <input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="inline-date">To <input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
        {filtering && <button className="btn ghost" onClick={() => { setQ(""); setCompany(""); setStatus(""); setYear(""); setMonth(""); setFrom(""); setTo(""); }}>Clear filters</button>}
      </div>

      {h.loading && !h.data ? <div className="panel empty">Loading…</div> : (
        <div className="panel flush">
          <div className="table-wrap">
            {tab === "weeks" && (
              <table className="list">
                <thead>
                  <tr><th>Week</th><th className="r">Drivers</th><th className="r">Load Pay</th><th className="r">Fuel</th><th className="r">Deductions</th>
                    <th className="r">Driver Payments</th><th className="r">Net</th><th className="r">Paid</th><th className="r">Still Owed</th><th>Status</th><th /></tr>
                </thead>
                <tbody>
                  {weekRows.length === 0 && <tr><td colSpan={11} className="empty">No weeks yet. Create one from Weekly Payments.</td></tr>}
                  {weekRows.map(({ w, rs }) => {
                    const t = sumRows(rs.map(r => r.c));
                    const unpaid = rs.filter(r => r.c.owed > 0.004).length;
                    const started = t.driver_payment || t.paid_amount || t.load_pay;
                    return (
                      <tr key={w.id} className="clickable" onClick={() => openWeek(w.week_start)}>
                        <td><b>{fmtWeek(w.week_start)}</b>{w.source === "import" && <span className="pill gray" title="Brought in from the old spreadsheet">Imported</span>}</td>
                        <td className="r">{rs.length}</td>
                        <td className="r">{money(t.load_pay)}</td>
                        <td className="r">{money(t.fuel)}</td>
                        <td className="r">{money(t.deduction + t.tolls)}</td>
                        <td className="r">{money(t.driver_payment)}</td>
                        <td className="r">{money(t.net)}</td>
                        <td className="r">{money(t.paid_amount)}</td>
                        <td className={`r${t.outstanding > 0 ? " owe" : ""}`}>{money(t.outstanding)}</td>
                        <td>{!started ? <span className="muted">No payments yet</span> : unpaid ? <span className="pill red">Owed to {unpaid}</span> : <span className="pill green">All paid</span>}</td>
                        <td className="r"><ChevronRight className="chev" /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {tab === "companies" && (
              <table className="list">
                <thead>
                  <tr><th>Week</th><th>Company</th><th className="r">Drivers</th><th className="r">Load Pay</th><th className="r">Driver Payed</th>
                    <th className="r">Net</th><th className="r">Driver Payment (paid)</th><th className="r">Still Owed</th><th className="r">Pay Received</th><th>Pay Received Status</th></tr>
                </thead>
                <tbody>
                  {companyRows.length === 0 && <tr><td colSpan={10} className="empty">Nothing to show yet.</td></tr>}
                  {companyRows.map(({ w, company: co, rs }) => {
                    const t = sumRows(rs.map(r => r.c));
                    const rc = isStaff(co) ? null : receiptOf(w.id, co.id);
                    const [, label, tone] = receiptInfo(rc?.status);
                    return (
                      <tr key={w.id + co.id} className="clickable" onClick={() => openWeek(w.week_start)}>
                        <td className="nowrap">{fmtWeek(w.week_start)}</td>
                        <td><b>{co.name}</b></td>
                        <td className="r">{rs.length}</td>
                        <td className="r">{isStaff(co) ? "" : money(t.load_pay)}</td>
                        <td className="r">{money(t.driver_payment)}</td>
                        <td className="r">{isStaff(co) ? "" : money(t.net)}</td>
                        <td className="r">{money(t.paid_amount)}</td>
                        <td className={`r${t.outstanding > 0 ? " owe" : ""}`}>{money(t.outstanding)}</td>
                        <td className="r">{rc ? money(Number(rc.amount) || 0) : ""}</td>
                        <td>{rc ? <span className={`pill ${tone}`}>{label}</span> : isStaff(co) ? <span className="muted">Office staff</span> : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {tab === "months" && (
              <table className="list">
                <thead>
                  <tr><th>Month</th><th className="r">Weeks</th><th className="r">Load Pay</th><th className="r">%</th><th className="r">Fuel</th><th className="r">Deductions</th>
                    <th className="r">Credits</th><th className="r">Driver Payments</th><th className="r">Net</th><th className="r">Paid</th><th className="r">Still Owed</th></tr>
                </thead>
                <tbody>
                  {monthRows.length === 0 && <tr><td colSpan={11} className="empty">Nothing to show yet.</td></tr>}
                  {monthRows.map(({ k, rs, weeks }) => {
                    const t = sumRows(rs.map(r => r.c));
                    return (
                      <tr key={k}>
                        <td><b>{fmtMonth(k)}</b></td>
                        <td className="r">{weeks}</td>
                        <td className="r">{money(t.load_pay)}</td>
                        <td className="r">{money(t.pct_amount)}</td>
                        <td className="r">{money(t.fuel)}</td>
                        <td className="r">{money(t.deduction + t.tolls)}</td>
                        <td className="r">{money(t.credit)}</td>
                        <td className="r">{money(t.driver_payment)}</td>
                        <td className="r">{money(t.net)}</td>
                        <td className="r">{money(t.paid_amount)}</td>
                        <td className={`r${t.outstanding > 0 ? " owe" : ""}`}>{money(t.outstanding)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                {monthRows.length > 1 && (
                  <tfoot>
                    <tr><td><b>Total</b></td><td /><td className="r">{money(all.load_pay)}</td><td className="r">{money(all.pct_amount)}</td><td className="r">{money(all.fuel)}</td>
                      <td className="r">{money(all.deduction + all.tolls)}</td><td className="r">{money(all.credit)}</td><td className="r">{money(all.driver_payment)}</td>
                      <td className="r">{money(all.net)}</td><td className="r">{money(all.paid_amount)}</td><td className="r">{money(all.outstanding)}</td></tr>
                  </tfoot>
                )}
              </table>
            )}

            {tab === "years" && (
              <table className="list">
                <thead>
                  <tr><th>Year</th><th className="r">Weeks</th><th className="r">Load Pay</th><th className="r">%</th><th className="r">Fuel</th><th className="r">Deductions</th>
                    <th className="r">Credits</th><th className="r">Driver Payments</th><th className="r">Net</th><th className="r">Paid</th><th className="r">Still Owed</th></tr>
                </thead>
                <tbody>
                  {yearRows.length === 0 && <tr><td colSpan={11} className="empty">Nothing to show yet.</td></tr>}
                  {yearRows.map(({ k, rs, weeks }) => {
                    const t = sumRows(rs.map(r => r.c));
                    return (
                      <tr key={k}>
                        <td><b>{k}</b></td>
                        <td className="r">{weeks}</td>
                        <td className="r">{money(t.load_pay)}</td>
                        <td className="r">{money(t.pct_amount)}</td>
                        <td className="r">{money(t.fuel)}</td>
                        <td className="r">{money(t.deduction + t.tolls)}</td>
                        <td className="r">{money(t.credit)}</td>
                        <td className="r">{money(t.driver_payment)}</td>
                        <td className="r">{money(t.net)}</td>
                        <td className="r">{money(t.paid_amount)}</td>
                        <td className={`r${t.outstanding > 0 ? " owe" : ""}`}>{money(t.outstanding)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                {yearRows.length > 1 && (
                  <tfoot>
                    <tr><td><b>Total</b></td><td /><td className="r">{money(all.load_pay)}</td><td className="r">{money(all.pct_amount)}</td><td className="r">{money(all.fuel)}</td>
                      <td className="r">{money(all.deduction + all.tolls)}</td><td className="r">{money(all.credit)}</td><td className="r">{money(all.driver_payment)}</td>
                      <td className="r">{money(all.net)}</td><td className="r">{money(all.paid_amount)}</td><td className="r">{money(all.outstanding)}</td></tr>
                  </tfoot>
                )}
              </table>
            )}

            {tab === "drivers" && (
              <table className="list">
                <thead>
                  <tr><th>Week</th><th>Company</th><th>Truck #</th><th>Driver</th><th className="r">Load Pay</th><th className="r">Fuel</th>
                    <th className="r">Deductions</th><th className="r">Credit</th><th className="r">Earned</th><th className="r">Paid</th><th>Date Paid</th>
                    <th className="r">Still Owed</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {lookupRows.length === 0 && <tr><td colSpan={13} className="empty">No payments match.</td></tr>}
                  {lookupRows.slice(0, 2000).map(({ l, w, c }) => {
                    const [, label, tone] = statusInfo(l.status);
                    return (
                      <tr key={l.id} className="clickable" onClick={() => openWeek(w.week_start)}>
                        <td className="nowrap">{fmtWeek(w.week_start)}</td>
                        <td>{companyById[l.company_id]?.name}</td>
                        <td>{l.truck_number}</td>
                        <td><b>{l.driver_name}</b></td>
                        <td className="r">{money(c.load_pay)}</td>
                        <td className="r">{money(c.fuel)}</td>
                        <td className="r">{money(c.deduction + c.tolls)}</td>
                        <td className="r">{money(c.credit)}</td>
                        <td className="r">{money(c.driver_payment)}</td>
                        <td className="r">{money(c.paid_amount)}</td>
                        <td>{fmtShort(l.paid_date)}</td>
                        <td className={`r${c.owed > 0 ? " owe" : ""}`}>{money(c.owed)}</td>
                        <td><span className={`pill ${tone}`}>{label}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
                {lookupRows.length > 0 && (
                  <tfoot>
                    <tr><td colSpan={4}><b>Total ({lookupRows.length} payment{lookupRows.length === 1 ? "" : "s"})</b>{lookupRows.length > 2000 ? " · showing the latest 2000 (export for all)" : ""}</td>
                      <td className="r">{money(all.load_pay)}</td><td className="r">{money(all.fuel)}</td><td className="r">{money(all.deduction + all.tolls)}</td>
                      <td className="r">{money(all.credit)}</td><td className="r">{money(all.driver_payment)}</td><td className="r">{money(all.paid_amount)}</td><td />
                      <td className="r">{money(all.outstanding)}</td><td /></tr>
                  </tfoot>
                )}
              </table>
            )}
          </div>
        </div>
      )}
      {tab === "months" && <p className="hint">A week counts toward the month it starts in. Deductions include tolls.</p>}
    </>
  );
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function groupBy(list, key) {
  const m = {};
  for (const x of list) (m[key(x)] ||= []).push(x);
  return m;
}
