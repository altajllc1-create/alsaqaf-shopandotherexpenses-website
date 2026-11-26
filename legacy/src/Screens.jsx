import React, { useMemo, useState } from "react";
import { ArrowRight, CheckCircle2, CheckSquare, Clock, Download, Plus, ShieldAlert, Truck, Wallet, Wrench } from "lucide-react";
import { centsToInput, db, downloadCsv, money, newKey, periodRange, rows, rpc, sumCents, toCents, today } from "./lib.js";
import { useI18n } from "./i18n.js";
import { ErrorNote, Metric, Modal, PageHeader, PeriodPicker, Status, Tabs, useAction, useLoad } from "./ui.jsx";

// ================================================================== dashboard

export function Dashboard({ onOpen }) {
  const { t, locale } = useI18n();
  const [preset, setPreset] = useState("all");
  const [custom, setCustom] = useState({});
  const range = periodRange(preset, custom);
  const d = useLoad(() => rpc("dashboard_totals", { p_from: range.from, p_to: range.to }), [range.from, range.to]);
  const v = d.data || {};
  return (
    <>
      <PageHeader title={t("dashboard")} sub={t("dashSub")}>
        <PeriodPicker value={preset} onChange={setPreset} custom={custom} onCustom={setCustom} />
      </PageHeader>
      <ErrorNote error={d.error} />
      <div className="metrics">
        <Metric icon={Wallet} label={t("totalExpenses")} value={money(v.total_minor, locale)} note={t(preset === "all" ? "allTime" : preset === "custom" ? "custom" : `this${preset[0].toUpperCase()}${preset.slice(1)}`)} />
        <Metric icon={Wrench} tone="sage" label={t("totalShop")} value={money(v.shop_minor, locale)} note={t("shop")} />
        <Metric icon={Truck} tone="slate" label={t("totalOther")} value={money(v.other_minor, locale)} note={t("other")} />
        <Metric icon={Clock} tone="accent" label={t("totalUnpaid")} value={money(v.unpaid_minor, locale)} note={`${v.awaiting_approval ?? 0} ${t("awaiting")}`} red />
      </div>
      {v.awaiting_approval > 0 && (
        <button className="callout" onClick={() => onOpen("approvals")}>
          <span className="callout-icon"><CheckSquare /></span>
          <div>
            <b>{v.awaiting_approval} {t("awaiting")}</b>
            <small>{t("approvals")} · {t("reviewNow")}</small>
          </div>
          <ArrowRight size={18} />
        </button>
      )}
    </>
  );
}

// ================================================================== approval queue

export function Approvals({ onOpenExpense }) {
  const { t, locale } = useI18n();
  const [sel, setSel] = useState({});
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState("");
  const act = useAction();
  const list = useLoad(
    () => rows(db("expense_list").select("*").eq("status", "submitted").order("created_at", { ascending: true })),
    []
  );
  const chosen = Object.keys(sel).filter(k => sel[k]);

  async function approve(ids) {
    await act.run(async () => {
      for (const id of ids) await rpc("approve_expense", { p_id: id });
    });
    setSel({});
    list.reload();
  }

  return (
    <>
      <PageHeader title={t("approvals")} sub={`${list.data?.length ?? 0} ${t("awaiting")}`}>
        <button className="primary" disabled={!chosen.length || act.busy} onClick={() => approve(chosen)}>
          {t("approveAll")} ({chosen.length})
        </button>
      </PageHeader>
      <ErrorNote error={list.error || act.error} />
      <section className="panel">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th><input type="checkbox" checked={!!list.data?.length && chosen.length === list.data.length} onChange={e => setSel(Object.fromEntries((list.data || []).map(x => [x.id, e.target.checked])))} /></th>
                <th>{t("date")}</th><th>{t("number")}</th><th>{t("unit")}</th><th>{t("vendor")}</th><th>{t("description")}</th><th className="num">{t("amount")}</th><th>{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {(list.data || []).map(x => (
                <tr key={x.id}>
                  <td><input type="checkbox" checked={!!sel[x.id]} onChange={e => setSel({ ...sel, [x.id]: e.target.checked })} /></td>
                  <td>{x.expense_date}</td>
                  <td className="mono"><button className="text-link" onClick={() => onOpenExpense(x.id)}>{x.number}</button></td>
                  <td>{x.unit_number || "—"}</td><td>{x.vendor_name || "—"}</td><td>{x.description}</td>
                  <td className="num"><b>{money(x.total_minor, locale)}</b></td>
                  <td className="row-actions">
                    <button className="primary small" disabled={act.busy} onClick={() => approve([x.id])}>{t("approve")}</button>
                    <button className="secondary small" onClick={() => { setRejecting(x); setReason(""); }}>{t("reject")}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!list.loading && !list.data?.length && <div className="empty">{t("noExpenses")}</div>}
        </div>
      </section>
      {rejecting && (
        <Modal title={`${t("reject")} ${rejecting.number}`} onClose={() => setRejecting(null)}>
          <form onSubmit={async e => { e.preventDefault(); if ((await act.run(() => rpc("reject_expense", { p_id: rejecting.id, p_reason: reason }))) !== undefined) { setRejecting(null); list.reload(); } }}>
            <label>{t("reason")}<input autoFocus value={reason} onChange={e => setReason(e.target.value)} minLength={3} required /></label>
            <ErrorNote error={act.error} />
            <div className="modal-actions"><button type="button" className="secondary" onClick={() => setRejecting(null)}>{t("cancel")}</button><button className="primary danger" disabled={act.busy}>{t("reject")}</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}

// ================================================================== record payment (vendor-based allocation)

export function Payments() {
  const { t, locale } = useI18n();
  const vendors = useLoad(() => rows(db("vendor").select("id,name").order("name")), []);
  const [vendor, setVendor] = useState("");
  const [f, setF] = useState({ method: "check", reference: "", paid_on: today() });
  const [alloc, setAlloc] = useState({});
  const [done, setDone] = useState("");
  const act = useAction();
  const open = useLoad(async () => {
    let q = db("expense_list").select("*").in("status", ["approved", "partially_paid"]).order("expense_date");
    q = vendor === "" ? q : vendor === "-" ? q.is("vendor_id", null) : q.eq("vendor_id", vendor);
    return rows(q);
  }, [vendor, done]);

  const allocations = (open.data || [])
    .map(x => ({ expense_id: x.id, amount_minor: toCents(alloc[x.id] || "") }))
    .filter(a => a.amount_minor && a.amount_minor !== "0");
  const total = sumCents(allocations, a => a.amount_minor);

  async function save(e) {
    e.preventDefault();
    const res = await act.run(() =>
      rpc("record_payment", {
        p: {
          method: f.method,
          reference: f.reference || null,
          paid_on: f.paid_on,
          vendor_id: vendor && vendor !== "-" ? vendor : null,
          idempotency_key: newKey(),
          allocations
        }
      })
    );
    if (res) {
      setAlloc({});
      setDone(`${money(res.amount_minor, locale)} ✓`);
    }
  }

  return (
    <>
      <PageHeader title={t("payments")} sub={done || t("unpaidFor")} />
      <form className="panel" onSubmit={save}>
        <div className="form-grid four">
          <label>{t("vendor")}
            <select value={vendor} onChange={e => { setVendor(e.target.value); setAlloc({}); }}>
              <option value="">{t("all")}</option>
              <option value="-">{t("noVendor")}</option>
              {(vendors.data || []).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </label>
          <label>{t("method")}
            <select value={f.method} onChange={e => setF({ ...f, method: e.target.value })}>
              {["cash", "check", "ach", "card"].map(m => <option key={m} value={m}>{t(`m_${m}`)}</option>)}
            </select>
          </label>
          <label>{t("reference")}<input value={f.reference} onChange={e => setF({ ...f, reference: e.target.value })} /></label>
          <label>{t("paidOn")}<input type="date" value={f.paid_on} onChange={e => setF({ ...f, paid_on: e.target.value })} required /></label>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t("date")}</th><th>{t("number")}</th><th>{t("vendor")}</th><th>{t("description")}</th><th className="num">{t("open")}</th><th>{t("allocate")}</th></tr></thead>
            <tbody>
              {(open.data || []).map(x => (
                <tr key={x.id}>
                  <td>{x.expense_date}</td><td className="mono">{x.number}</td><td>{x.vendor_name || "—"}</td><td>{x.description}</td>
                  <td className="num">{money(x.open_minor, locale)}</td>
                  <td className="alloc-cell">
                    <input inputMode="decimal" placeholder="0.00" value={alloc[x.id] || ""} onChange={e => setAlloc({ ...alloc, [x.id]: e.target.value })} />
                    <button type="button" className="text-link" onClick={() => setAlloc({ ...alloc, [x.id]: centsToInput(x.open_minor) })}>max</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!open.loading && !open.data?.length && <div className="empty">{t("noExpenses")}</div>}
        </div>
        <ErrorNote error={open.error || act.error} />
        <div className="modal-actions">
          <b className="push">{t("total")}: {money(total, locale)}</b>
          <button className="primary" disabled={act.busy || !allocations.length}>{t("savePayment")}</button>
        </div>
      </form>
    </>
  );
}

// ================================================================== fleet & vendors

export function Fleet({ can }) {
  const { t } = useI18n();
  const [tab, setTab] = useState("units");
  const [edit, setEdit] = useState(null);
  const units = useLoad(() => rows(db("unit").select("*").order("unit_number")), [edit]);
  const vendors = useLoad(() => rows(db("vendor").select("*").order("name")), [edit]);
  const cost = useLoad(async () => (can("report.read") ? rpc("report_spend", { p_dim: tab === "units" ? "unit" : "vendor" }) : []), [tab, edit]);
  const costOf = id => cost.data?.find(r => r.key === id)?.amount_minor;
  const { locale } = useI18n();
  const manage = tab === "units" ? can("unit.manage") : can("vendor.manage");

  return (
    <>
      <PageHeader title={t("fleet")}>
        {manage && <button className="primary" onClick={() => setEdit({ kind: tab, row: {} })}><Plus size={16} /> {(tab === "units" ? t("addNewUnit") : t("addNewVendor")).replace(/^\+ /, "")}</button>}
      </PageHeader>
      <section className="panel">
        <Tabs value={tab} onChange={setTab} items={[["units", t("units"), units.data?.length], ["vendors", t("vendors"), vendors.data?.length]]} />
        <ErrorNote error={units.error || vendors.error} />
        <div className="table-wrap">
          {tab === "units" ? (
            <table>
              <thead><tr><th>{t("unit")}</th><th>{t("kind")}</th><th>{t("plate")}</th><th>Make / model</th><th>{t("status")}</th><th className="num">{t("total")}</th><th></th></tr></thead>
              <tbody>
                {(units.data || []).map(u => (
                  <tr key={u.id}>
                    <td><b>{u.unit_number}</b> {u.needs_review && <span className="status st-submitted">{t("needsReview")}</span>}</td>
                    <td>{u.kind}</td><td>{[u.plate, u.plate_state].filter(Boolean).join(" ")}</td><td>{[u.model_year, u.make, u.model].filter(Boolean).join(" ")}</td>
                    <td>{u.status}</td><td className="num">{costOf(u.id) ? money(costOf(u.id), locale) : ""}</td>
                    <td>{manage && <button className="text-link" onClick={() => setEdit({ kind: "units", row: u })}>{t("edit")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table>
              <thead><tr><th>{t("name")}</th><th>{t("kind")}</th><th>{t("phone")}</th><th>{t("terms")}</th><th>{t("active")}</th><th className="num">{t("total")}</th><th></th></tr></thead>
              <tbody>
                {(vendors.data || []).map(v => (
                  <tr key={v.id}>
                    <td><b>{v.name}</b></td><td>{v.kind}</td><td>{v.phone || ""}</td><td>{v.payment_terms_days}</td><td>{v.is_active ? "✓" : "—"}</td>
                    <td className="num">{costOf(v.id) ? money(costOf(v.id), locale) : ""}</td>
                    <td>{manage && <button className="text-link" onClick={() => setEdit({ kind: "vendors", row: v })}>{t("edit")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {edit && <FleetForm edit={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function FleetForm({ edit, onClose }) {
  const { t } = useI18n();
  const isUnit = edit.kind === "units";
  const r = edit.row;
  const fields = isUnit
    ? ["unit_number", "kind", "plate", "plate_state", "vin", "make", "model", "model_year", ...(r.id ? ["status"] : [])]
    : ["name", "kind", "phone", "email", "tax_id", "payment_terms_days", ...(r.id ? ["is_active"] : [])];
  const [f, setF] = useState(() => Object.fromEntries(fields.map(k => [k, r[k] ?? (k === "is_active" ? true : "")])));
  const act = useAction();
  const options = {
    kind: isUnit ? ["tractor", "trailer", "other"] : ["repair_shop", "parts", "towing", "roadside", "other"],
    status: ["active", "out_of_service", "retired"]
  };
  async function save(e) {
    e.preventDefault();
    const p = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    const fn = isUnit ? (r.id ? "update_unit" : "register_unit") : r.id ? "update_vendor" : "register_vendor";
    const ok = await act.run(() => rpc(fn, r.id ? { p_id: r.id, p } : { p }));
    if (ok) onClose();
  }
  return (
    <Modal title={r.id ? `${t("edit")} ${r.unit_number || r.name}` : isUnit ? t("addNewUnit") : t("addNewVendor")} onClose={onClose}>
      <form onSubmit={save}>
        <div className="form-grid">
          {fields.map(k => (
            <label key={k}>
              {k.replace(/_/g, " ")}
              {options[k] ? (
                <select value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })}>{options[k].map(o => <option key={o} value={o}>{o.replace(/_/g, " ")}</option>)}</select>
              ) : k === "is_active" ? (
                <input type="checkbox" checked={!!f[k]} onChange={e => setF({ ...f, [k]: e.target.checked })} />
              ) : (
                <input value={f[k]} required={k === "unit_number" || k === "name"} onChange={e => setF({ ...f, [k]: e.target.value })} />
              )}
            </label>
          ))}
        </div>
        <ErrorNote error={act.error} />
        <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>{t("cancel")}</button><button className="primary" disabled={act.busy}>{t("save")}</button></div>
      </form>
    </Modal>
  );
}

// ================================================================== reports

export function Reports() {
  const { t, locale } = useI18n();
  const [tab, setTab] = useState("spend");
  const [dim, setDim] = useState("category");
  const [preset, setPreset] = useState("year");
  const [custom, setCustom] = useState({});
  const range = periodRange(preset, custom);
  const r = useLoad(async () => {
    if (tab === "spend") return rpc("report_spend", { p_dim: dim, p_from: range.from, p_to: range.to });
    if (tab === "ageing") return rpc("report_ageing", {});
    if (tab === "tb") return rpc("report_trial_balance", { p_to: range.to });
    return rpc("report_cash_paid", { p_from: range.from, p_to: range.to });
  }, [tab, dim, range.from, range.to]);

  const cols = {
    spend: [[dim === "month" ? "month" : dim === "category" ? "category" : dim, "label"], ["amount", "amount_minor", true]],
    ageing: [["vendor", "vendor"], ["0–30", "current_minor", true], ["31–60", "d31_60_minor", true], ["61–90", "d61_90_minor", true], ["90+", "d90_plus_minor", true], ["total", "total_minor", true]],
    tb: [["", "code"], ["name", "name"], ["kind", "type"], ["Debit", "debit_minor", true], ["Credit", "credit_minor", true], ["Balance", "balance_minor", true]],
    cash: [["method", "method"], ["#", "payments"], ["amount", "amount_minor", true]]
  }[tab];
  const data = r.data || [];
  const head = cols.map(c => (t(c[0]) === c[0] ? c[0] : t(c[0])));
  const total = tab === "spend" || tab === "cash" ? sumCents(data, x => x.amount_minor) : null;

  return (
    <>
      <PageHeader title={t("reports")}>
        {tab !== "ageing" && <PeriodPicker value={preset} onChange={setPreset} custom={custom} onCustom={setCustom} />}
        <button className="secondary strong" onClick={() => downloadCsv(`${tab}-${today()}.csv`, head, data.map(x => cols.map(c => (c[2] ? centsToInput(x[c[1]]) : x[c[1]]))))}>
          <Download size={14} /> {t("exportCsv")}
        </button>
      </PageHeader>
      <section className="panel">
        <Tabs value={tab} onChange={setTab} items={[["spend", t("spendBy")], ["ageing", t("ageing")], ["tb", t("trialBalance")], ["cash", t("cashPaid")]]} />
        {tab === "spend" && (
          <div className="history-tools">
            <select className="compact" value={dim} onChange={e => setDim(e.target.value)}>
              {["category", "unit", "vendor", "month"].map(d => <option key={d} value={d}>{t(d)}</option>)}
            </select>
          </div>
        )}
        <ErrorNote error={r.error} />
        <div className="table-wrap">
          <table>
            <thead><tr>{cols.map((c, i) => <th key={i} className={c[2] ? "num" : ""}>{head[i]}</th>)}</tr></thead>
            <tbody>
              {data.map((x, i) => (
                <tr key={i}>{cols.map((c, j) => <td key={j} className={c[2] ? "num" : ""}>{c[2] ? money(x[c[1]], locale) : c[1] === "method" ? t(`m_${x[c[1]]}`) : x[c[1]]}</td>)}</tr>
              ))}
              {total !== null && data.length > 0 && (
                <tr className="total-row"><td><b>{t("total")}</b></td>{cols.slice(1).map((c, j) => <td key={j} className="num">{c[1] === "amount_minor" ? <b>{money(total, locale)}</b> : ""}</td>)}</tr>
              )}
            </tbody>
          </table>
          {!r.loading && !data.length && <div className="empty">—</div>}
        </div>
      </section>
    </>
  );
}

// ================================================================== settings

export function Settings({ ctx, can, onContextChanged }) {
  const { t } = useI18n();
  const tabs = [
    can("settings.manage") && ["company", t("companyTab")],
    can("category.manage") && ["categories", t("categoriesTab")],
    can("period.close") && ["periods", t("periodsTab")],
    can("user.manage") && ["users", t("usersTab")]
  ].filter(Boolean);
  const [tab, setTab] = useState(tabs[0]?.[0]);
  return (
    <>
      <PageHeader title={t("settings")} />
      <section className="panel">
        <Tabs value={tab} onChange={setTab} items={tabs} />
        {tab === "company" && <CompanySettings ctx={ctx} onSaved={onContextChanged} />}
        {tab === "categories" && <CategorySettings />}
        {tab === "periods" && <PeriodSettings />}
        {tab === "users" && <UserSettings />}
      </section>
    </>
  );
}

function CompanySettings({ ctx, onSaved }) {
  const { t } = useI18n();
  const [f, setF] = useState({
    name: ctx.tenant.name,
    legal_name: ctx.tenant.legal_name,
    time_zone: ctx.tenant.time_zone,
    default_locale: ctx.tenant.default_locale,
    fiscal_year_start_month: ctx.tenant.fiscal_year_start_month,
    forbid_self_approval: ctx.tenant.forbid_self_approval
  });
  const act = useAction();
  return (
    <form onSubmit={async e => { e.preventDefault(); if (await act.run(() => rpc("update_tenant_settings", { p: f }))) onSaved(); }}>
      <div className="form-grid">
        <label>{t("name")}<input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></label>
        <label>Legal name<input value={f.legal_name} onChange={e => setF({ ...f, legal_name: e.target.value })} /></label>
        <label>Time zone<input value={f.time_zone} onChange={e => setF({ ...f, time_zone: e.target.value })} /></label>
        <label>Fiscal year starts (month)<input type="number" min="1" max="12" value={f.fiscal_year_start_month} onChange={e => setF({ ...f, fiscal_year_start_month: Number(e.target.value) })} /></label>
      </div>
      <label className="check-label">
        <input type="checkbox" checked={!f.forbid_self_approval} onChange={e => setF({ ...f, forbid_self_approval: !e.target.checked })} />
        {t("selfApproval")}
      </label>
      <p className="hint">{t("selfApprovalNote")}</p>
      <ErrorNote error={act.error} />
      <div className="modal-actions"><button className="primary" disabled={act.busy}>{t("save")}</button></div>
    </form>
  );
}

function CategorySettings() {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  const cats = useLoad(() => rows(db("expense_category").select("*, account(code,name_en)").order("group").order("name_en")), [tick]);
  const accounts = useLoad(() => rows(db("account").select("id,code,name_en").eq("type", "expense").order("code")), []);
  const [f, setF] = useState({ key: "", group: "shop", name_en: "", name_ar: "", expense_account_id: "" });
  const act = useAction();
  return (
    <>
      <ErrorNote error={cats.error || act.error} />
      <table className="compact-table">
        <thead><tr><th>{t("category")}</th><th>Group</th><th>Account</th><th>{t("active")}</th></tr></thead>
        <tbody>
          {(cats.data || []).map(c => (
            <tr key={c.id}>
              <td>{c.name_en} <small>{c.name_ar}</small></td><td>{t(c.group)}</td><td>{c.account?.code} {c.account?.name_en}</td>
              <td><input type="checkbox" checked={c.is_active} onChange={async e => { await act.run(() => rpc("set_category_active", { p_id: c.id, p_active: e.target.checked })); setTick(x => x + 1); }} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="inline-form wrap" onSubmit={async e => { e.preventDefault(); if (await act.run(() => rpc("create_category", { p: f }))) { setF({ ...f, key: "", name_en: "", name_ar: "" }); setTick(x => x + 1); } }}>
        <input placeholder="key (e.g. fuel)" value={f.key} onChange={e => setF({ ...f, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} required />
        <select value={f.group} onChange={e => setF({ ...f, group: e.target.value })}><option value="shop">{t("shop")}</option><option value="other">{t("other")}</option></select>
        <input placeholder="Name (English)" value={f.name_en} onChange={e => setF({ ...f, name_en: e.target.value })} required />
        <input placeholder="الاسم (عربي)" value={f.name_ar} onChange={e => setF({ ...f, name_ar: e.target.value })} />
        <select value={f.expense_account_id} onChange={e => setF({ ...f, expense_account_id: e.target.value })} required>
          <option value="">Account…</option>
          {(accounts.data || []).map(a => <option key={a.id} value={a.id}>{a.code} {a.name_en}</option>)}
        </select>
        <button className="primary" disabled={act.busy}><Plus size={14} /> {t("save")}</button>
      </form>
    </>
  );
}

function PeriodSettings() {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  const periods = useLoad(() => rows(db("period").select("*").order("starts_on", { ascending: false })), [tick]);
  const [f, setF] = useState({ name: "", starts: "", ends: "" });
  const act = useAction();
  return (
    <>
      <ErrorNote error={periods.error || act.error} />
      <table className="compact-table">
        <tbody>
          {(periods.data || []).map(p => (
            <tr key={p.id}>
              <td><b>{p.name}</b></td><td>{p.starts_on} → {p.ends_on}</td><td>{p.status}</td>
              <td>{p.status === "open" && <button className="text-link danger" onClick={async () => { await act.run(() => rpc("close_period", { p_id: p.id })); setTick(x => x + 1); }}>{t("closePeriod")}</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="inline-form wrap" onSubmit={async e => { e.preventDefault(); if (await act.run(() => rpc("create_period", { p_name: f.name, p_starts: f.starts, p_ends: f.ends }))) { setF({ name: "", starts: "", ends: "" }); setTick(x => x + 1); } }}>
        <input placeholder={t("name")} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required />
        <input type="date" value={f.starts} onChange={e => setF({ ...f, starts: e.target.value })} required />
        <input type="date" value={f.ends} onChange={e => setF({ ...f, ends: e.target.value })} required />
        <button className="primary" disabled={act.busy}><Plus size={14} /> {t("addPeriod")}</button>
      </form>
    </>
  );
}

function UserSettings() {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  const members = useLoad(async () => {
    const [m, ur, roles, profiles] = await Promise.all([
      rows(db("membership").select("user_id,status,created_at")),
      rows(db("user_role").select("user_id,role_id")),
      rows(db("role").select("id,key,name_en")),
      rows(db("user_profile").select("user_id,display_name"))
    ]);
    return { m, ur, roles, profiles };
  }, [tick]);
  const [f, setF] = useState({ email: "", role: "shop_clerk" });
  const act = useAction();
  const roleNames = uid => (members.data?.ur || []).filter(x => x.user_id === uid).map(x => members.data.roles.find(r => r.id === x.role_id)?.name_en).join(", ");
  return (
    <>
      <ErrorNote error={members.error || act.error} />
      <table className="compact-table">
        <tbody>
          {(members.data?.m || []).map(m => (
            <tr key={m.user_id}>
              <td>{members.data.profiles.find(p => p.user_id === m.user_id)?.display_name || <span className="mono">{m.user_id.slice(0, 8)}</span>}</td>
              <td>{roleNames(m.user_id)}</td><td>{m.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Invite the person first in Supabase → Authentication → Users → Invite, then assign a role here.</p>
      <form className="inline-form wrap" onSubmit={async e => { e.preventDefault(); if (await act.run(() => rpc("assign_role", { p_email: f.email, p_role_key: f.role }))) { setF({ ...f, email: "" }); setTick(x => x + 1); } }}>
        <input type="email" placeholder={t("email")} value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required />
        <select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}>
          {(members.data?.roles || []).map(r => <option key={r.id} value={r.key}>{r.name_en}</option>)}
        </select>
        <button className="primary" disabled={act.busy}>{t("assignRole")}</button>
      </form>
    </>
  );
}

// ================================================================== audit log

export function Audit() {
  const { t, locale } = useI18n();
  const [type, setType] = useState("");
  const chain = useLoad(() => rpc("audit_chain_status"), []);
  const events = useLoad(() => {
    let q = db("domain_event").select("seq,event_type,stream_type,stream_id,actor_id,occurred_at,payload,hash").order("seq", { ascending: false }).limit(200);
    if (type) q = q.eq("event_type", type);
    return rows(q);
  }, [type]);
  const types = useMemo(() => [...new Set((events.data || []).map(e => e.event_type))].sort(), [events.data]);
  return (
    <>
      <PageHeader title={t("audit")}>
        {chain.data && (chain.data.ok ? (
          <span className="badge ok"><CheckCircle2 size={14} /> {t("chainOk")} ({chain.data.events})</span>
        ) : (
          <span className="badge bad"><ShieldAlert size={14} /> {t("chainBroken")} #{chain.data.first_broken_seq}</span>
        ))}
      </PageHeader>
      <section className="panel">
        <div className="history-tools">
          <select className="compact" value={type} onChange={e => setType(e.target.value)}>
            <option value="">{t("all")}</option>
            {types.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        </div>
        <ErrorNote error={chain.error || events.error} />
        <div className="table-wrap">
          <table>
            <thead><tr><th>#</th><th>{t("when")}</th><th>{t("event")}</th><th>Stream</th><th>Details</th><th>Hash</th></tr></thead>
            <tbody>
              {(events.data || []).map(e => (
                <tr key={e.seq}>
                  <td>{e.seq}</td><td>{new Date(e.occurred_at).toLocaleString(locale === "ar" ? "ar" : "en-US")}</td>
                  <td><b>{e.event_type}</b></td><td>{e.stream_type}</td>
                  <td className="mono small">{e.payload?.number || e.payload?.reason || e.payload?.name || e.payload?.unit_number || ""}</td>
                  <td className="mono small">{e.hash.slice(0, 12)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ================================================================== sessions

export function Sessions({ onClose }) {
  const { t, locale } = useI18n();
  const s = useLoad(() => rpc("list_my_sessions"), []);
  const act = useAction();
  return (
    <Modal title={t("sessions")} onClose={onClose}>
      <ErrorNote error={s.error || act.error} />
      <ul className="plain-list">
        {(s.data || []).map(x => (
          <li key={x.id}>
            <b>{x.user_agent?.slice(0, 60) || "—"}</b> <small>{x.ip} · {x.aal} · {new Date(x.updated_at || x.created_at).toLocaleString(locale === "ar" ? "ar" : "en-US")}</small>
            <button className="text-link danger" onClick={async () => { await act.run(() => rpc("revoke_session", { p_id: x.id })); s.reload(); }}>{t("signOut")}</button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export { Status };
