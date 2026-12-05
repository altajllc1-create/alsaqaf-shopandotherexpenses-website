import React, { useMemo, useState } from "react";
import { Download, FileText } from "lucide-react";
import { computeLine, computeStaff, isStaff, money, sortCompanies, sumRows } from "./lib.js";
import { loadHistory } from "./History.jsx";
import { ErrorNote, PageHeader, useAction, useLoad } from "./ui.jsx";

const GROUPS = [["company", "Company"], ["driver", "Driver & truck (per company)"], ["month", "Month"], ["year", "Year"]];
const MONEY_COLS = [["load_pay", "Load Pay"], ["pct_amount", "%"], ["fuel", "Fuel"], ["deduction", "Deduction"], ["credit", "Credit"], ["tolls", "Tolls"],
  ["driver_payment", "Driver Payed"], ["total", "Total"], ["net", "Net"], ["paid_amount", "Driver Payment (paid)"], ["outstanding", "Still Owed"]];

/** Totals for any period, grouped how you want, with Excel / PDF export and a full backup. */
export function Reports({ companies, can }) {
  const h = useLoad(loadHistory, []);
  const act = useAction();
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [to, setTo] = useState(`${new Date().getFullYear()}-12-31`);
  const [company, setCompany] = useState("");
  const [group, setGroup] = useState("company");
  const coById = useMemo(() => Object.fromEntries(companies.map(c => [c.id, c])), [companies]);

  const result = useMemo(() => {
    if (!h.data) return null;
    const weeks = Object.fromEntries(h.data.weeks.map(w => [w.id, w]));
    const rows = h.data.lines.map(l => ({ l, w: weeks[l.week_id] })).filter(({ l, w }) => w && w.week_start <= to && w.week_end >= from && (!company || l.company_id === company))
      .map(({ l, w }) => ({ l, w, c: isStaff(coById[l.company_id]) ? computeStaff(l) : computeLine(l, w.formulas) }));
    const keyOf = ({ l, w }) => group === "company" ? coById[l.company_id]?.name || "—"
      : group === "driver" ? `${coById[l.company_id]?.name || "—"} · ${l.truck_number || "—"} · ${l.driver_name}`
      : group === "month" ? w.week_start.slice(0, 7) : w.week_start.slice(0, 4);
    const m = {};
    for (const r of rows) (m[keyOf(r)] ||= []).push(r);
    const out = Object.entries(m).map(([k, rs]) => ({ k, n: rs.length, weeks: new Set(rs.map(r => r.l.week_id)).size, ...sumRows(rs.map(r => r.c)) }))
      .sort((a, b) => (group === "month" || group === "year" ? a.k.localeCompare(b.k) : b.paid_amount - a.paid_amount));
    return { out, total: sumRows(rows.map(r => r.c)), n: rows.length };
  }, [h.data, from, to, company, group, coById]);

  const columns = [{ label: GROUPS.find(g => g[0] === group)[1], key: "k", width: 40 }, { label: "Payments", key: "n" }, { label: "Weeks", key: "weeks" },
    ...MONEY_COLS.map(([key, label]) => ({ label, key, money: true }))];
  const title = `Payments ${from} to ${to}${company ? ` · ${coById[company]?.name}` : ""} · by ${GROUPS.find(g => g[0] === group)[1].toLowerCase()}`;

  async function exp(kind) {
    await act.run(async () => {
      const { excelTables, pdfTable } = await import("./reportExports.js");
      const totals = { k: "Total", n: result.n, ...result.total };
      if (kind === "pdf") await pdfTable(`report-${from}-${to}.pdf`, { title: "ALSAQQAF LOGISTICS LLC", sub: title, columns, rows: result.out, totals });
      else await excelTables(`report-${from}-${to}.xlsx`, [{ name: "Report", title, columns, rows: result.out, totals }]);
    });
  }
  return (
    <>
      <PageHeader title="Reports & Exports" sub="Totals for any dates, by company, driver, month or year. Download Excel or PDF.">
        <button className="btn" disabled={!result?.n} onClick={() => exp("xlsx")}><Download /> Excel</button>
        <button className="btn" disabled={!result?.n} onClick={() => exp("pdf")}><FileText /> PDF</button>
      </PageHeader>
      <ErrorNote error={h.error || act.error} />
      <div className="toolbar">
        <label className="inline-date">From <input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="inline-date">To <input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
        <select value={company} onChange={e => setCompany(e.target.value)} aria-label="Company">
          <option value="">All companies</option>{sortCompanies(companies).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={group} onChange={e => setGroup(e.target.value)} aria-label="Group by">{GROUPS.map(([v, l]) => <option key={v} value={v}>By {l.toLowerCase()}</option>)}</select>
      </div>
      <p className="hint">A week is included when any of its days falls between the dates. Companies are always listed separately. A full backup of every week is under Settings.</p>
      {!result ? <div className="panel empty">Loading…</div> : (
        <div className="panel flush"><div className="table-wrap">
          <table className="list">
            <thead><tr>{columns.map(c => <th key={c.key} className={c.money || c.key === "n" || c.key === "weeks" ? "r" : ""}>{c.label}</th>)}</tr></thead>
            <tbody>
              {result.out.length === 0 && <tr><td colSpan={columns.length} className="empty">No payments in these dates.</td></tr>}
              {result.out.map(r => <tr key={r.k}>{columns.map(c => <td key={c.key} className={c.key === "k" ? "" : "r"}>{c.money ? money(r[c.key]) : c.key === "k" ? <b>{r.k}</b> : r[c.key]}</td>)}</tr>)}
            </tbody>
            <tfoot><tr><td><b>Total</b></td><td className="r">{result.n}</td><td />{MONEY_COLS.map(([k]) => <td key={k} className="r">{money(result.total[k])}</td>)}</tr></tfoot>
          </table>
        </div></div>
      )}
    </>
  );
}
