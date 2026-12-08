import React from "react";
import { ChevronRight, Paperclip, Plus, ReceiptText, Truck } from "lucide-react";
import { db, fmtDate, money, pct, rows, rpc, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Empty, ErrorNote, PageHeader, Skeleton, Stat, useLoad } from "./ui.jsx";

export function Dashboard() {
  const { t, locale } = useI18n();
  const { can, version, go, addExpense, openExpense } = useApp();
  const dash = useLoad(() => rpc("expense_dashboard", { p_today: today() }), [version]);
  const recent = useLoad(() => rows(db("expense_list").select("id,number,expense_date,unit_number,vendor_name,description,total_minor,attachment_count")
    .not("status", "in", "(voided,draft,submitted,rejected)").order("created_at", { ascending: false }).limit(8)), [version]);

  const d = dash.data;
  const trucks = (d?.units || []).filter(u => BigInt(u.year_minor) > 0n || BigInt(u.month_minor) > 0n);
  const maxYear = trucks.reduce((m, u) => (BigInt(u.year_minor) > m ? BigInt(u.year_minor) : m), 0n);
  const now = new Date();
  const hour = now.getHours();
  const greet = hour < 12 ? t("goodMorning") : hour < 18 ? t("goodAfternoon") : t("goodEvening");

  return (
    <>
      <PageHeader title={greet} sub={fmtDate(today(), locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}>
        {can("expense.create") && <button className="btn primary big" onClick={() => addExpense()}><Plus size={20} /> {t("addExpense")}</button>}
      </PageHeader>

      <ErrorNote error={dash.error || recent.error} />

      <div className="stats">
        <Stat label={t("thisWeek")} value={d ? money(d.week.total_minor, locale) : "…"}
          sub={d && `${d.week.count} ${d.week.count === 1 ? t("expenseOne") : t("expenseMany")} · ${t("since")} ${fmtDate(d.week_from, locale, { month: "short", day: "numeric" })}`}
          onClick={() => go("expenses", { period: "week" })} />
        <Stat label={t("thisMonth")} value={d ? money(d.month.total_minor, locale) : "…"}
          sub={d && `${d.month.count} ${d.month.count === 1 ? t("expenseOne") : t("expenseMany")} · ${fmtDate(d.month_from, locale, { month: "long" })}`}
          onClick={() => go("expenses", { period: "month" })} tone="accent" />
        <Stat label={t("thisYear")} value={d ? money(d.year.total_minor, locale) : "…"}
          sub={d && `${d.year.count} ${d.year.count === 1 ? t("expenseOne") : t("expenseMany")} · ${d.year_from.slice(0, 4)}`}
          onClick={() => go("expenses", { period: "year" })} />
        <Stat label={t("recordedExpenses")} value={d ? d.all.count.toLocaleString(locale === "ar" ? "ar" : "en-US") : "…"}
          sub={d && `${t("allTime")} · ${money(d.all.total_minor, locale)}`}
          onClick={() => go("expenses")} />
      </div>

      <div className="dash-grid">
        <section className="card">
          <div className="card-head">
            <h2>{t("spendingByTruck")}</h2>
            <button className="text-btn" onClick={() => go("trucks")}>{t("compareTrucks")} <ChevronRight size={15} /></button>
          </div>
          {!d ? <Skeleton rows={6} /> : trucks.length === 0 ? (
            <Empty icon={Truck} title={t("noTruckSpend")} />
          ) : (
            <div className="table-wrap">
              <table className="truck-mini">
                <thead>
                  <tr><th>{t("truck")}</th><th className="num">{t("thisMonth")}</th><th className="num">{t("thisYear")}</th><th className="bar-col" aria-hidden="true" /></tr>
                </thead>
                <tbody>
                  {trucks.slice(0, 10).map(u => (
                    <tr key={u.unit_id || "none"} onClick={() => (u.unit_id ? go(`trucks/${u.unit_id}`) : go("expenses", { unit: "none" }))}>
                      <td>{u.unit_id ? <span className="truck-tag">{u.unit_number}</span> : <span className="muted">{t("noTruck")}</span>}</td>
                      <td className="num">{BigInt(u.month_minor) > 0n ? money(u.month_minor, locale) : <span className="muted">—</span>}</td>
                      <td className="num"><b>{money(u.year_minor, locale)}</b></td>
                      <td className="bar-col"><span className="bar"><i style={{ width: `${maxYear > 0n ? pct(u.year_minor, maxYear.toString()) : 0}%` }} /></span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {trucks.length > 10 && <button className="text-btn more" onClick={() => go("trucks")}>{t("seeAllTrucks", { n: trucks.length })}</button>}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>{t("recentExpenses")}</h2>
            <button className="text-btn" onClick={() => go("expenses")}>{t("seeAll")} <ChevronRight size={15} /></button>
          </div>
          {!recent.data ? <Skeleton rows={6} /> : recent.data.length === 0 ? (
            <Empty icon={ReceiptText} title={t("noExpensesYet")}>
              {can("expense.create") && <button className="btn primary" onClick={() => addExpense()}><Plus size={16} /> {t("addFirstExpense")}</button>}
            </Empty>
          ) : (
            <ul className="recent">
              {recent.data.map(x => (
                <li key={x.id}>
                  <button onClick={() => openExpense(x.id)}>
                    <span className="truck-tag">{x.unit_number || "—"}</span>
                    <span className="recent-main">
                      <b>{x.description}</b>
                      <small>{fmtDate(x.expense_date, locale)}{x.vendor_name ? ` · ${x.vendor_name}` : ""}{x.attachment_count > 0 && <> · <Paperclip size={11} /></>}</small>
                    </span>
                    <b className="money">{money(x.total_minor, locale)}</b>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
