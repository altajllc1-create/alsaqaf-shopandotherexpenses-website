import React, { useState } from "react";
import { UserPlus } from "lucide-react";
import { db, rows, rpc } from "./lib.js";
import { useI18n } from "./i18n.js";
import { ErrorNote, PageHeader, Skeleton, useAction, useLoad, useToast } from "./ui.jsx";

export function UsersPage() {
  const { t } = useI18n();
  const toast = useToast();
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

  async function add(e) {
    e.preventDefault();
    if (await act.run(() => rpc("assign_role", { p_email: f.email.trim(), p_role_key: f.role }))) {
      toast(t("toastAccess", { email: f.email.trim() }));
      setF({ ...f, email: "" });
      setTick(x => x + 1);
    }
  }

  return (
    <>
      <PageHeader title={t("usersTab")} sub={t("usersSub")} />
      <section className="card">
        <div className="card-head"><h2>{t("peopleWithAccess")}</h2></div>
        <ErrorNote error={members.error} />
        {!members.data ? <Skeleton rows={3} /> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t("person")}</th><th>{t("role")}</th><th>{t("status")}</th></tr></thead>
              <tbody>
                {members.data.m.map(m => (
                  <tr key={m.user_id} className="static">
                    <td><b>{members.data.profiles.find(p => p.user_id === m.user_id)?.display_name || <span className="mono">{m.user_id.slice(0, 8)}</span>}</b></td>
                    <td>{roleNames(m.user_id)}</td>
                    <td><span className={m.status === "active" ? "badge green" : "badge"}>{m.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="card">
        <div className="card-head"><h2>{t("giveAccess")}</h2></div>
        <p className="hint pad">{t("inviteHint")}</p>
        <form className="inline-form" onSubmit={add}>
          <input type="email" placeholder={t("email")} value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required aria-label={t("email")} />
          <select value={f.role} onChange={e => setF({ ...f, role: e.target.value })} aria-label={t("role")}>
            {(members.data?.roles || []).map(r => <option key={r.id} value={r.key}>{r.name_en}</option>)}
          </select>
          <button className="btn primary" disabled={act.busy}><UserPlus size={16} /> {t("assignRole")}</button>
        </form>
        <ErrorNote error={act.error} />
      </section>
    </>
  );
}
