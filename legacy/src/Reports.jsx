import React, { useMemo, useState } from "react";
import { BarChart3, FileSpreadsheet, FileText } from "lucide-react";
import { addDays, allRows, byUnitNumber, db, fmtDate, fmtMonth, money, pct, periodLabel, periodRange, rpc } from "./lib.js";
import { makeT, useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Empty, ErrorNote, PageHeader, Segmented, Skeleton, useAction, useLoad, useToast } from "./ui.jsx";
import { PeriodPicker } from "./Expenses.jsx";

export const GROUPS = ["week", "month", "year", "unit", "vendor", "category"];

/** Row label for a report group key. */
export function groupLabel(dim, r, t, locale) {
  switch (dim) {
    case "week": return `${fmtDate(r.key, locale, { month: "short", day: "numeric" })} – ${fmtDate(addDays(r.key, 6), locale)}`;
    case "month": return fmtMonth(r.key, locale);
    case "year": return r.key;
    case "unit": return r.key ? `${t("truck")} ${r.label}` : t("noTruck");
    case "vendor": return r.key ? r.label : t("noShop");
    case "category": return locale === "ar" && t(`cat_${r.key}`) !== `cat_${r.key}` ? t(`cat_${r.key}`) : r.label;
    default: return r.label || r.key;
  }
}

export function ReportsPage() {
  const { t, locale } = useI18n();
  const { ref, version, go } = useApp();
  const toast = useToast();
  const act = useAction();
  const [period, setPeriod] = useState({ kind: "year", value: "", from: "", to: "" });
  const [dim, setDim] = useState("month");
  const [unit, setUnit] = useState("");
  const range = periodRange(period);
  const units = useMemo(() => [...ref.units].sort(byUnitNumber), [ref.units]);

  const report = useLoad(() => rpc("expense_report", { p_dim: dim, p_from: range.from || null, p_to: range.to || null, p_unit: unit || null }),
    [dim, range.from, range.to, unit, version]);
  const data = report.data || [];
  const total = data.reduce((s, r) => s + BigInt(r.total_minor), 0n).toString();
  const count = dim === "category" ? null : data.reduce((s, r) => s + Number(r.count), 0);
  const max = data.reduce((m, r) => (BigInt(r.total_minor) > m ? BigInt(r.total_minor) : m), 0n).toString();
  const truckName = unit ? units.find(u => u.id === unit)?.unit_number : null;
  const scope = [periodLabel(period, t, locale), truckName ? `${t("truck")} ${truckName}` : t("allTrucks")].join(" · ");

  function drill(r) {
    const params = {};
    if (unit) params.unit = unit;
    if (dim === "unit") params.unit = r.key || "none";
    if (dim === "vendor" && r.key) params.vendor = r.key;
    if (["week", "month", "year"].includes(dim)) {
      const from = r.key.length === 4 ? `${r.key}-01-01` : r.key.length === 7 ? `${r.key}-01` : r.key;
      const to = r.key.length === 4 ? `${r.key}-12-31` : r.key.length === 7 ? periodRange({ kind: "pickMonth", value: r.key }).to : addDays(r.key, 6);
      Object.assign(params, { period: "custom", from, to });
    } else if (range.from || range.to) {
      Object.assign(params, { period: "custom", from: range.from, to: range.to });
    }
    if (dim === "category") return; // categories are inside bills; no single list filter
    go("expenses", params);
  }

  async function exportAs(kind) {
    const ok = await act.run(async () => {
      const detail = await allRows(() => {
        let qb = db("expense_list").select("*").not("status", "in", "(voided,draft,submitted,rejected)");
        if (unit) qb = qb.eq("unit_id", unit);
        if (range.from) qb = qb.gte("expense_date", range.from);
        if (range.to) qb = qb.lte("expense_date", range.to);
        return qb.order("expense_date").order("number");
      });
      const { exportReport } = await import("./exports.js");
      const te = makeT("en"); // exports are written in English
      const enScope = [periodLabel(period, te, "en"), truckName ? `${te("truck")} ${truckName}` : te("allTrucks")].join(" · ");
      await exportReport(kind, {
        title: `${te("reportTitle")} — ${te(`g_${dim}`)}`, scope: enScope, groupName: te(`gh_${dim}`),
        groups: data.map(r => ({ label: groupLabel(dim, r, te, "en"), count: Number(r.count), total_minor: r.total_minor, share: pct(r.total_minor, total) })),
        total_minor: total, detail
      });
      return true;
    });
    if (ok) toast(t("toastExported"));
  }

  return (
    <>
      <PageHeader title={t("reports")} sub={t("reportsSub")} />
      <section className="card">
        <div className="toolbar">
          <PeriodPicker value={period} onChange={setPeriod} />
          <select value={unit} onChange={e => setUnit(e.target.value)} aria-label={t("truck")}>
            <option value="">{t("allTrucks")}</option>
            {units.map(u => <option key={u.id} value={u.id}>{t("truck")} {u.unit_number}</option>)}
          </select>
          <span className="export-btns push">
            <button className="btn secondary small" disabled={act.busy || !data.length} onClick={() => exportAs("xlsx")}><FileSpreadsheet size={15} /> {t("exportExcel")}</button>
            <button className="btn secondary small" disabled={act.busy || !data.length} onClick={() => exportAs("pdf")}><FileText size={15} /> {t("exportPdf")}</button>
          </span>
        </div>
        <div className="group-tabs">
          <span className="muted">{t("groupBy")}</span>
          <Segmented value={dim} onChange={setDim} label={t("groupBy")} items={GROUPS.map(g => [g, t(`g_${g}`)])} />
        </div>
        <ErrorNote error={report.error || act.error} />

        <div className="report-total">
          <div><small>{t("totalSpent")}</small><b>{money(total, locale)}</b></div>
          {count !== null && <div><small>{t("expensesCol")}</small><b>{count}</b></div>}
          <div className="muted">{scope}</div>
        </div>

        {report.loading && !report.data ? <Skeleton rows={6} /> : data.length === 0 ? <Empty icon={BarChart3} title={t("noDataPeriod")} /> : (
          <div className="table-wrap">
            <table className="report-table">
              <thead>
                <tr><th>{t(`gh_${dim}`)}</th><th className="num">{t("expensesCol")}</th><th className="num">{t("total")}</th><th className="num">{t("share")}</th><th className="bar-col" aria-hidden="true" /></tr>
              </thead>
              <tbody className={report.loading ? "dim" : ""}>
                {data.map(r => (
                  <tr key={r.key || "none"} onClick={() => drill(r)} className={dim === "category" ? "static" : ""}>
                    <td><b>{groupLabel(dim, r, t, locale)}</b></td>
                    <td className="num">{r.count}</td>
                    <td className="num"><b>{money(r.total_minor, locale)}</b></td>
                    <td className="num muted">{pct(r.total_minor, total)}%</td>
                    <td className="bar-col"><span className="bar"><i style={{ width: `${pct(r.total_minor, max)}%` }} /></span></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><td>{t("total")}</td><td className="num">{count ?? ""}</td><td className="num">{money(total, locale)}</td><td className="num">100%</td><td /></tr>
              </tfoot>
            </table>
          </div>
        )}
        {dim === "category" && data.length > 0 && <p className="hint pad">{t("categoryNote")}</p>}
      </section>
    </>
  );
}
