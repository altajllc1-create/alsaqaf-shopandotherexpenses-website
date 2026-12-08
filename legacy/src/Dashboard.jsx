import React from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, CircleDollarSign, FileWarning, Paperclip, Plus, ReceiptText, TrendingUp, Truck } from "lucide-react";
import { addDays, db, fmtDate, money, pct, rows, rpc, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { useApp } from "./appContext.js";
import { Empty, ErrorNote, PageHeader, Skeleton, Stat, useLoad } from "./ui.jsx";

const big = v => BigInt(v || 0);

export function Dashboard() {
  const { t, locale } = useI18n();
  const { can, version, go, addExpense, openExpense } = useApp();
  const dash = useLoad(() => rpc("expense_dashboard", { p_today: today() }), [version]);
  const recent = useLoad(() => rows(db("expense_list").select("id,number,expense_date,unit_number,vendor_name,description,total_minor,attachment_count,pay_status")
    .not("status", "in", "(voided,draft,submitted,rejected)").order("created_at", { ascending: false }).limit(8)), [version]);

  const d = dash.data;
  const m = d?.money;
  // trucks in number order (007, 20, 150 … 2040); "no specific truck" last
  const trucks = (d?.units || []).filter(u => big(u.year_minor) > 0n || big(u.month_minor) > 0n)
    .sort((a, b) => String(a.unit_number ?? "~").localeCompare(String(b.unit_number ?? "~"), undefined, { numeric: true }));
  const maxYear = trucks.reduce((mx, u) => (big(u.year_minor) > mx ? big(u.year_minor) : mx), 0n);
  const hour = new Date().getHours();
  const greet = hour < 12 ? t("goodMorning") : hour < 18 ? t("goodAfternoon") : t("goodEvening");
  const n = x => Number(x).toLocaleString(locale === "ar" ? "ar" : "en-US");
  const bills = c => `${n(c)} ${c === 1 ? t("billOne") : t("billMany")}`;
  const $ = v => money(v, locale);

  return (
    <>
      <PageHeader title={greet} sub={fmtDate(today(), locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}>
        {can("expense.create") && <button className="btn primary big" onClick={() => addExpense()}><Plus size={20} /> {t("addExpense")}</button>}
      </PageHeader>

      <ErrorNote error={dash.error || recent.error} />

      {/* 1. total weekly / monthly / yearly expenses */}
      <div className="stats">
        <Stat label={t("thisWeek")} value={d ? $(d.week.total_minor) : "…"}
          sub={d && `${d.week.count} ${d.week.count === 1 ? t("expenseOne") : t("expenseMany")} · ${t("since")} ${fmtDate(d.week_from, locale, { month: "short", day: "numeric" })}`}
          onClick={() => go("expenses", { period: "week" })} />
        <Stat label={t("thisMonth")} value={d ? $(d.month.total_minor) : "…"}
          sub={d && `${d.month.count} ${d.month.count === 1 ? t("expenseOne") : t("expenseMany")} · ${fmtDate(d.month_from, locale, { month: "long" })}`}
          onClick={() => go("expenses", { period: "month" })} tone="accent" />
        <Stat label={t("thisYear")} value={d ? $(d.year.total_minor) : "…"}
          sub={d && `${d.year.count} ${d.year.count === 1 ? t("expenseOne") : t("expenseMany")} · ${d.year_from.slice(0, 4)}`}
          onClick={() => go("expenses", { period: "year" })} />
        <Stat label={t("allTimeSpent")} value={d ? $(d.all.total_minor) : "…"}
          sub={d && `${d.all.count} ${d.all.count === 1 ? t("expenseOne") : t("expenseMany")} · ${t("allTime")}`}
          onClick={() => go("expenses")} />
      </div>

      {/* 2. paid  3. unpaid */}
      <div className="money-cards">
        <article className="money-card paid">
          <button className="mc-main" onClick={() => go("expenses", { pay: "paid" })}>
            <span className="mc-label"><CheckCircle2 size={16} /> {t("paidExpenses")}</span>
            <b>{m ? $(m.paid_full_minor) : "…"}</b>
            <span className="mc-sub">{m ? t("fullyPaidBills", { n: bills(m.paid_count) }) : ""}</span>
            <ChevronRight className="mc-go" size={18} />
          </button>
          <div className="mc-rows">
            <button onClick={() => go("payments")}>
              <span>{t("totalPaidAll")}</span><b>{m ? $(m.paid_minor) : "…"}</b>
            </button>
            <button onClick={() => go("expenses", { pay: "partial" })}>
              <span>{t("paidOnPartial")}</span><b>{m ? $(m.partial_paid_minor) : "…"}</b>
            </button>
          </div>
        </article>

        <article className="money-card unpaid">
          <button className="mc-main" onClick={() => go("expenses", { pay: "unpaid" })}>
            <span className="mc-label"><CircleDollarSign size={16} /> {t("unpaidExpenses")}</span>
            <b>{m ? $(m.open_minor) : "…"}</b>
            <span className="mc-sub">{m ? t("owedOn", { n: bills(m.open_count), u: n(m.unpaid_count), p: n(m.partial_count) }) : ""}</span>
            <ChevronRight className="mc-go" size={18} />
          </button>
          <div className="mc-rows">
            <button className={m && m.overdue_count > 0 ? "warn" : ""} onClick={() => go("expenses", { pay: "overdue", sort: "dueSoonest" })}>
              <span>{t("overdueRow", { n: m ? n(m.overdue_count) : "…" })}</span><b>{m ? $(m.overdue_minor) : "…"}</b>
            </button>
            <button onClick={() => go("expenses", { pay: "due_soon", sort: "dueSoonest" })}>
              <span>{t("dueSoonRow", { n: m ? n(m.due_soon_count) : "…" })}</span><b>{m ? $(m.due_soon_minor) : "…"}</b>
            </button>
          </div>
        </article>
      </div>

      {/* balance summary: original = paid + remaining */}
      <div className="balance-strip">
        <button onClick={() => go("expenses")}>
          <small>{t("originalTotal")}</small><b>{m ? $(m.total_minor) : "…"}</b>
        </button>
        <span className="op" aria-hidden="true">=</span>
        <button onClick={() => go("payments")}>
          <small>{t("totalPaidAll")}</small><b className="paid">{m ? $(m.paid_minor) : "…"}</b>
        </button>
        <span className="op" aria-hidden="true">+</span>
        <button onClick={() => go("expenses", { pay: "unpaid" })}>
          <small>{t("remainingBalance")}</small><b className="owed">{m ? $(m.open_minor) : "…"}</b>
        </button>
        <span className="sep" aria-hidden="true" />
        <button onClick={() => go("expenses", { pay: "partial" })}>
          <small>{t("partiallyPaidAmt", { n: m ? n(m.partial_count) : "…" })}</small>
          <b>{m ? $(m.partial_paid_minor) : "…"}</b>
          {m && big(m.partial_total_minor) > 0n && <i className="mini-bar"><i style={{ width: `${pct(m.partial_paid_minor, m.partial_total_minor)}%` }} /></i>}
        </button>
      </div>

      {d && <Alerts d={d} />}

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
                      <td className="num">{big(u.month_minor) > 0n ? $(u.month_minor) : <span className="muted">—</span>}</td>
                      <td className="num"><b>{$(u.year_minor)}</b></td>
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
                    <span className="recent-amt">
                      <b className="money">{$(x.total_minor)}</b>
                      <small className={`ps ${x.pay_status}`}>{t(`ps_${x.pay_status}`)}</small>
                    </span>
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

/** Only alerts that need attention; nothing shows when there's nothing to do. */
function Alerts({ d }) {
  const { t, locale } = useI18n();
  const { go, openExpense } = useApp();
  const m = d.money;
  const a = d.alerts;
  const $ = v => money(v, locale);
  const items = [];

  if (m.overdue_count > 0) {
    items.push(
      <AlertBlock key="overdue" tone="red" icon={AlertTriangle} title={t("al_overdue", { n: m.overdue_count, amount: $(m.overdue_minor) })}
        more={m.overdue_count > a.overdue.length ? t("seeAllN", { n: m.overdue_count }) : t("openList")} onMore={() => go("expenses", { pay: "overdue", sort: "dueSoonest" })}>
        {a.overdue.map(x => (
          <AlertRow key={x.id} x={x} onClick={() => openExpense(x.id)} right={$(x.open_minor)}
            note={<span className="due overdue">{t(x.days === 1 ? "overdueDay" : "overdueDays", { n: x.days })}</span>} />
        ))}
      </AlertBlock>
    );
  }
  if (m.due_soon_count > 0) {
    items.push(
      <AlertBlock key="soon" tone="yellow" icon={CalendarClock} title={t("al_dueSoon", { n: m.due_soon_count, amount: $(m.due_soon_minor) })}
        more={m.due_soon_count > a.due_soon.length ? t("seeAllN", { n: m.due_soon_count }) : t("openList")} onMore={() => go("expenses", { pay: "due_soon", sort: "dueSoonest" })}>
        {a.due_soon.map(x => (
          <AlertRow key={x.id} x={x} onClick={() => openExpense(x.id)} right={$(x.open_minor)}
            note={<span className="due soon">{x.days === 0 ? t("dueToday") : t(x.days === 1 ? "dueInDay" : "dueInDays", { n: x.days })}</span>} />
        ))}
      </AlertBlock>
    );
  }
  if (m.partial_count > 0) {
    items.push(
      <AlertBlock key="partial" tone="gray" icon={CircleDollarSign}
        title={t("al_partial", { n: m.partial_count, amount: $(m.partial_open_minor) })}
        more={t("openList")} onMore={() => go("expenses", { pay: "partial", sort: "owedMost" })} />
    );
  }
  if (a.large.length > 0) {
    items.push(
      <AlertBlock key="large" tone="gray" icon={TrendingUp} title={t("al_large", { n: a.large.length })}>
        {a.large.map(x => (
          <AlertRow key={x.id} x={x} onClick={() => openExpense(x.id)} right={$(x.total_minor)}
            note={<span className="muted">{fmtDate(x.expense_date, locale, { month: "short", day: "numeric" })}</span>} />
        ))}
      </AlertBlock>
    );
  }
  if (m.no_receipt_count > 0) {
    const from = addDays(d.today, -89);
    items.push(
      <AlertBlock key="receipt" tone="gray" icon={FileWarning} title={t("al_noReceipt", { n: m.no_receipt_count })}
        more={t("openList")} onMore={() => go("expenses", { pay: "no_receipt", period: "custom", from, to: d.today })} />
    );
  }

  return (
    <section className="card alerts">
      <div className="card-head"><h2>{t("alertsTitle")}</h2></div>
      {items.length === 0 ? (
        <p className="all-good"><CheckCircle2 size={17} /> {t("al_none")}</p>
      ) : <div className="alert-list">{items}</div>}
    </section>
  );
}

function AlertBlock({ tone, icon: Icon, title, children, more, onMore }) {
  return (
    <div className={`alert-block ${tone}`}>
      <div className="alert-title">
        <Icon size={17} />
        <b>{title}</b>
        {more && <button className="text-btn" onClick={onMore}>{more} <ChevronRight size={14} /></button>}
      </div>
      {children && <ul>{children}</ul>}
    </div>
  );
}

function AlertRow({ x, note, right, onClick }) {
  const { t } = useI18n();
  return (
    <li>
      <button onClick={onClick}>
        <span className="truck-tag">{x.unit_number || "—"}</span>
        <span className="alert-main"><b>{x.description}</b><small>{x.vendor_name || t("noShop")} · {note}</small></span>
        <b className="money">{right}</b>
      </button>
    </li>
  );
}
