import React, { useState } from "react";
import { Check, Copy, KeyRound, Link2, Pencil, Power, Share2, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { payRpc, usersApi } from "./lib.js";
import { Badge, Confirm, ErrorNote, Modal, PageHeader, useAction, useLoad } from "./ui.jsx";

// Same lists as pay.level_permissions() in the database, which is what enforces them.
export const PERMISSIONS = [
  ["payroll.read", "View weekly payments", "Always included."],
  ["payroll.history", "View previous weeks", ""],
  ["payroll.edit", "Enter and edit payments", "Amounts, payment status, pay received, and starting a new week."],
  ["payroll.notes", "Add and edit notes", ""],
  ["payroll.companies", "Manage companies and drivers", ""],
  ["payroll.pct", "Change percentages", "Company and driver percentages."],
  ["payroll.history_manage", "Manage payment history", "Edit weeks that ended more than 7 days ago, and delete sheets and rows."],
  ["payroll.settings", "Change settings and formulas", ""],
  ["payroll.users", "Manage users", "Add, change and remove people."],
  ["payroll.audit", "View the audit log", ""],
  ["payroll.import", "Review historical imports", "See the Import Review page and approve or leave out imported records. Finalizing also needs Manage payment history."],
  ["payroll.tax", "Year-End Tax Center", "Contractor tax profiles, W-9s and preparing 1099s. Shows only the last 4 digits of tax IDs."],
  ["payroll.tax_reveal", "See full tax IDs", "Show a complete SSN or EIN. Each time is written to the audit log with a reason."],
  ["payroll.tax_finalize", "Finalize 1099s", "Lock reviewed forms and record delivery and IRS filing."]
];
export const LEVELS = {
  administrator: { label: "Administrator", help: "Full access to everything, including users.", keys: PERMISSIONS.map(p => p[0]) },
  manager: { label: "Manager", help: "Enters and edits payments and notes, and views previous weeks.", keys: ["payroll.read", "payroll.history", "payroll.edit", "payroll.notes"] },
  viewer: { label: "View only", help: "Sees payments. Can't change anything.", keys: ["payroll.read", "payroll.history"] }
};
const STATUS = {
  active: ["Active", "green"],
  invited: ["Invited", "yellow"],
  needs_authenticator: ["Active", "green"], // no authenticator needed on payments (ADR 0019)
  link_expired: ["Setup link expired", "red"],
  disabled: ["Disabled", "gray"]
};
const when = iso => (iso ? new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : "Never");
const same = (a, b) => a.length === b.length && a.every(k => b.includes(k));
const isCustom = u => u.level in LEVELS && !same(u.permissions, LEVELS[u.level].keys);

function LinkDialog({ name, login, token, expires, reset, onClose }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}${import.meta.env.BASE_URL}#invite/${token}`;
  const message = `Set up your ALSAQQAF Driver Payments login. Your user ID is ${login}. Open this link: ${url}`;
  return (
    <Modal title={reset ? `New setup link for ${name}` : `${name} is ready to register`} onClose={onClose}>
      <div className="form">
        <p className="confirm-text">Send this link only to {name}, for example by text message. They'll choose their own password.</p>
        <label>User ID<input readOnly value={login} /></label>
        <label>Setup link
          <input readOnly value={url} onFocus={e => e.target.select()} />
          <small className="hint">Works once, until {when(expires)}. It won't be shown again, but you can always create a new one.</small>
        </label>
        <div className="notice">
          <ShieldCheck />
          <span>Don't send it to the shared company inbox. Anyone who opens the link first can set up this account.</span>
        </div>
        <div className="modal-actions">
          {navigator.share && <button type="button" className="btn" onClick={() => navigator.share({ text: message }).catch(() => {})}><Share2 /> Share</button>}
          <button type="button" className="btn primary" onClick={async () => {
            try {
              await navigator.clipboard.writeText(message);
              setCopied(true);
            } catch { /* the link stays selectable above */ }
          }}>{copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy message"}</button>
          <button type="button" className="btn" onClick={onClose}>Done</button>
        </div>
      </div>
    </Modal>
  );
}

function UserForm({ user, mine, defaultEmail, onSaved, onClose }) {
  const act = useAction();
  const [name, setName] = useState(user?.name || "");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState(user ? user.email || "" : defaultEmail);
  const [level, setLevel] = useState(user?.level || "manager");
  const [keys, setKeys] = useState(user?.permissions || LEVELS.manager.keys);
  const custom = !same(keys, LEVELS[level].keys);
  const [open, setOpen] = useState(custom);
  const toggle = k => setKeys(ks => (ks.includes(k) ? ks.filter(x => x !== k) : [...ks, k]));
  async function submit(e) {
    e.preventDefault();
    const args = { name: name.trim(), email: email.trim(), level, permissions: keys };
    const id = username.trim().toLowerCase();
    const r = await act.run(() => (user ? usersApi("update", { user_id: user.user_id, ...args }) : usersApi("create", { username: id, ...args })));
    if (r !== undefined) onSaved(user ? null : { name: args.name, login: id, token: r.token, expires: r.expires_at });
  }
  return (
    <Modal title={user ? `Edit ${user.name}` : "Add user"} sub={user ? `User ID: ${user.username}` : undefined} onClose={onClose}>
      <form onSubmit={submit} className="form">
        <div className={user ? "" : "grid g2"}>
          <label>Full name
            <input value={name} onChange={e => setName(e.target.value)} required maxLength={100} autoFocus autoComplete="off" />
          </label>
          {!user && (
            <label>User ID
              <input value={username} onChange={e => setUsername(e.target.value)} required autoComplete="off" autoCapitalize="none" spellCheck={false}
                pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,30}" title="3 to 31 letters, numbers, dots, dashes or underscores" placeholder="e.g. sara" />
            </label>
          )}
        </div>
        <label>Email
          <input type="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={200} autoComplete="off" />
          <small className="hint">Everyone can use the same company email. People sign in with their user ID, not this email.</small>
        </label>
        <fieldset className="scope-choice">
          <legend>Permission level</legend>
          {Object.entries(LEVELS).map(([k, l]) => (
            <label key={k} className={level === k ? "on" : ""}>
              <input type="radio" name="level" value={k} checked={level === k} disabled={!l.keys.every(x => mine.has(x))}
                onChange={() => { setLevel(k); setKeys(l.keys); }} />
              <span><b>{l.label}{level === k && custom ? " (customized)" : ""}</b><small>{l.help}</small></span>
            </label>
          ))}
        </fieldset>
        <button type="button" className="link perm-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? "Hide permissions" : "Customize permissions"}</button>
        {open && (
          <div className="perm-list">
            {PERMISSIONS.map(([k, label, help]) => (
              <label key={k} className="check-label">
                <input type="checkbox" checked={keys.includes(k)} disabled={k === "payroll.read" || (!mine.has(k) && !keys.includes(k))} onChange={() => toggle(k)} />
                <span>{label}{help && <small>{help}</small>}</span>
              </label>
            ))}
          </div>
        )}
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={act.busy}>{user ? "Save" : "Add user"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function Users({ myPermissions }) {
  const list = useLoad(() => payRpc("list_users"), []);
  const [editing, setEditing] = useState(null); // {} = new
  const [link, setLink] = useState(null);
  const [confirm, setConfirm] = useState(null); // { kind, user }
  const act = useAction();
  const users = list.data || [];
  const me = users.find(u => u.is_me);

  async function sendLink(user, action) {
    const r = await usersApi(action, { user_id: user.user_id });
    setLink({ name: user.name, login: user.username || user.email, token: r.token, expires: r.expires_at, reset: action === "reset" });
    list.reload();
  }
  async function enable(user) {
    if ((await act.run(() => usersApi("enable", { user_id: user.user_id }))) !== undefined) list.reload();
  }
  const C = confirm && {
    disable: {
      title: `Disable ${confirm.user.name}?`, label: "Disable",
      message: `They'll be signed out right away and can't sign in until you enable them again. Nobody else is affected.${confirm.user.level === "member" ? " This also blocks them from the Shop & Expenses and Drivers & Fleet websites." : ""}`,
      run: async () => { await usersApi("disable", { user_id: confirm.user.user_id }); list.reload(); }
    },
    remove: {
      title: `Remove ${confirm.user.name}?`, label: "Remove user",
      message: "Their login and password are deleted and they're signed out right away. Payments they entered stay, and the audit log keeps their name. Nobody else is affected.",
      run: async () => { await usersApi("remove", { user_id: confirm.user.user_id }); list.reload(); }
    },
    reset: {
      title: `Reset ${confirm.user.name}'s password?`, label: "Reset password",
      message: "Their old password stops working and they're signed out right away. You'll get a one-time link for them to choose a new password.",
      run: () => sendLink(confirm.user, "reset")
    }
  }[confirm.kind];

  return (
    <>
      <PageHeader title="User Management" sub="Each person has their own user ID and password, even when the email is the same.">
        <button className="btn primary" onClick={() => setEditing({})}><UserPlus /> Add user</button>
      </PageHeader>
      <ErrorNote error={list.error || act.error} />
      {!list.data ? !list.error && <div className="panel empty">Loading…</div> : (
        <section className="panel flush">
          <div className="table-wrap">
            <table className="list users">
              <thead><tr><th>Person</th><th>User ID</th><th>Permission</th><th>Status</th><th>Last login</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {users.map(u => {
                  const [label, tone] = STATUS[u.status] || [u.status, "gray"];
                  const own = u.level in LEVELS;
                  return (
                    <tr key={u.user_id} className={u.status === "disabled" ? "inactive" : ""}>
                      <td><b>{u.name}</b>{u.is_me && <span className="tag">You</span>}{u.email && u.email !== u.name && <small className="sub">{u.email}</small>}</td>
                      <td>{u.username || <span className="muted">Uses email</span>}</td>
                      <td>{own ? LEVELS[u.level].label : (u.roles || []).join(", ")}{isCustom(u) && <span className="tag">Customized</span>}</td>
                      <td><Badge label={label} tone={tone} /></td>
                      <td>{when(u.last_login_at)}</td>
                      <td className="row-actions">
                        {u.can_manage && (
                          <>
                            {u.status !== "disabled" && (u.status === "invited" || u.status === "link_expired") &&
                              <button className="icon-btn tiny" disabled={act.busy} title="New setup link" aria-label={`New setup link for ${u.name}`} onClick={() => act.run(() => sendLink(u, "link"))}><Link2 /></button>}
                            {(u.status === "active" || u.status === "needs_authenticator") &&
                              <button className="icon-btn tiny" title="Reset password" aria-label={`Reset ${u.name}'s password`} onClick={() => setConfirm({ kind: "reset", user: u })}><KeyRound /></button>}
                            {own && <button className="icon-btn tiny" title="Edit" aria-label={`Edit ${u.name}`} onClick={() => setEditing(u)}><Pencil /></button>}
                            {u.status === "disabled"
                              ? <button className="btn small" disabled={act.busy} onClick={() => enable(u)}>Enable</button>
                              : <button className="icon-btn tiny" title="Disable" aria-label={`Disable ${u.name}`} onClick={() => setConfirm({ kind: "disable", user: u })}><Power /></button>}
                            {own && <button className="icon-btn tiny danger" title="Remove" aria-label={`Remove ${u.name}`} onClick={() => setConfirm({ kind: "remove", user: u })}><Trash2 /></button>}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {editing && <UserForm user={editing.user_id ? editing : null} mine={myPermissions} defaultEmail={me?.email || ""}
        onClose={() => setEditing(null)} onSaved={l => { setEditing(null); if (l) setLink(l); list.reload(); }} />}
      {C && <Confirm title={C.title} message={C.message} confirmLabel={C.label} onConfirm={C.run} onClose={() => setConfirm(null)} />}
      {link && <LinkDialog {...link} onClose={() => setLink(null)} />}
    </>
  );
}
