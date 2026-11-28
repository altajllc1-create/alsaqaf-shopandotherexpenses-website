import React, { useState } from "react";
import { Plus } from "lucide-react";
import { db, money, rows, rpc } from "./lib.js";
import { useI18n } from "./i18n.js";
import { ErrorNote, Modal, PageHeader, Tabs, useAction, useLoad } from "./ui.jsx";

// ================================================================== trucks & shops

/** Spend per truck / shop from the expense list (deleted expenses excluded). */
async function spendBy(field) {
  const out = {};
  for (let from = 0; ; from += 1000) {
    const chunk = await rows(db("expense_list").select(`${field},total_minor,status`).neq("status", "voided").range(from, from + 999));
    for (const r of chunk) {
      if (!r[field] || ["draft", "submitted", "rejected"].includes(r.status)) continue;
      out[r[field]] = (out[r[field]] || 0n) + BigInt(r.total_minor);
    }
    if (chunk.length < 1000) break;
  }
  return out;
}

export function TrucksShops({ can }) {
  const { t, locale } = useI18n();
  const [tab, setTab] = useState("units");
  const [edit, setEdit] = useState(null);
  const units = useLoad(() => rows(db("unit").select("*").order("unit_number")), [edit]);
  const vendors = useLoad(() => rows(db("vendor").select("*").order("name")), [edit]);
  const spend = useLoad(() => spendBy(tab === "units" ? "unit_id" : "vendor_id"), [tab, edit]);
  const costOf = id => spend.data?.[id];
  const manage = tab === "units" ? can("unit.manage") : can("vendor.manage");

  return (
    <>
      <PageHeader title={t("trucksShops")} sub={t("trucksShopsSub")}>
        {manage && <button className="primary" onClick={() => setEdit({ kind: tab, row: {} })}><Plus size={16} /> {tab === "units" ? t("addTruck") : t("addShop")}</button>}
      </PageHeader>
      <section className="panel">
        <Tabs value={tab} onChange={setTab} items={[["units", t("units"), units.data?.length], ["vendors", t("vendors"), vendors.data?.length]]} />
        <ErrorNote error={units.error || vendors.error || spend.error} />
        <div className="table-wrap">
          {tab === "units" ? (
            <table>
              <thead><tr><th>{t("unit")}</th><th>{t("plate")}</th><th>{t("status")}</th><th className="num">{t("totalSpent")}</th><th></th></tr></thead>
              <tbody>
                {(units.data || []).map(u => (
                  <tr key={u.id}>
                    <td><b>{u.unit_number}</b></td>
                    <td>{[u.plate, u.plate_state].filter(Boolean).join(" ")}</td>
                    <td>{t(`us_${u.status}`)}</td>
                    <td className="num">{costOf(u.id) ? money(costOf(u.id).toString(), locale) : ""}</td>
                    <td>{manage && <button className="text-link" onClick={() => setEdit({ kind: "units", row: u })}>{t("edit")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table>
              <thead><tr><th>{t("name")}</th><th>{t("phone")}</th><th>{t("active")}</th><th className="num">{t("totalSpent")}</th><th></th></tr></thead>
              <tbody>
                {(vendors.data || []).map(v => (
                  <tr key={v.id}>
                    <td><b>{v.name}</b></td><td>{v.phone || ""}</td><td>{v.is_active ? "✓" : "—"}</td>
                    <td className="num">{costOf(v.id) ? money(costOf(v.id).toString(), locale) : ""}</td>
                    <td>{manage && <button className="text-link" onClick={() => setEdit({ kind: "vendors", row: v })}>{t("edit")}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      {edit && <TruckShopForm edit={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function TruckShopForm({ edit, onClose }) {
  const { t } = useI18n();
  const isUnit = edit.kind === "units";
  const r = edit.row;
  const fields = isUnit ? ["unit_number", "plate", "plate_state", "vin", ...(r.id ? ["status"] : [])]
    : ["name", "phone", ...(r.id ? ["is_active"] : [])];
  const [f, setF] = useState(() => Object.fromEntries(fields.map(k => [k, r[k] ?? (k === "is_active" ? true : "")])));
  const act = useAction();
  async function save(e) {
    e.preventDefault();
    const p = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    const fn = isUnit ? (r.id ? "update_unit" : "register_unit") : r.id ? "update_vendor" : "register_vendor";
    if (await act.run(() => rpc(fn, r.id ? { p_id: r.id, p } : { p }))) onClose();
  }
  return (
    <Modal title={r.id ? `${t("edit")} ${r.unit_number || r.name}` : isUnit ? t("addTruck") : t("addShop")} onClose={onClose}>
      <form onSubmit={save}>
        <div className="form-grid">
          {fields.map(k => (
            <label key={k} className={k === "is_active" ? "check-label" : ""}>
              {k === "is_active" ? (
                <><input type="checkbox" checked={!!f[k]} onChange={e => setF({ ...f, [k]: e.target.checked })} /> {t("f_is_active")}</>
              ) : (
                <>
                  {t(`f_${k}`)}
                  {k === "status" ? (
                    <select value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })}>
                      {["active", "out_of_service", "retired"].map(o => <option key={o} value={o}>{t(`us_${o}`)}</option>)}
                    </select>
                  ) : (
                    <input value={f[k]} required={k === "unit_number" || k === "name"} onChange={e => setF({ ...f, [k]: e.target.value })} />
                  )}
                </>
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

// ================================================================== users (owner)

export function Users() {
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
      <PageHeader title={t("usersTab")} sub={t("usersSub")} />
      <section className="panel">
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
        <p className="hint">{t("inviteHint")}</p>
        <form className="inline-form wrap" onSubmit={async e => { e.preventDefault(); if (await act.run(() => rpc("assign_role", { p_email: f.email, p_role_key: f.role }))) { setF({ ...f, email: "" }); setTick(x => x + 1); } }}>
          <input type="email" placeholder={t("email")} value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required />
          <select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}>
            {(members.data?.roles || []).map(r => <option key={r.id} value={r.key}>{r.name_en}</option>)}
          </select>
          <button className="primary" disabled={act.busy}>{t("assignRole")}</button>
        </form>
      </section>
    </>
  );
}
