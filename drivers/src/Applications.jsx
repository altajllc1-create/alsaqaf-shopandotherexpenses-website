import React, { useEffect, useMemo, useRef, useState } from "react";
import { Ban, CheckCircle2, Clock3, Copy, Download, ExternalLink, Eye, FolderOpen, Inbox, Lock, Mail, MessageSquare, Pencil, Phone, Plus, Printer, Search, Upload, UserPlus } from "lucide-react";
import { fleetRpc, expiryState, fleet, fmtDate, run, supabase } from "./lib.js";
import { Badge, Confirm, ErrorNote, Modal, PageHeader, SortTh, sortRows, useAction, useLoad } from "./ui.jsx";
import { getLang, ltr, tr } from "./lang.js";
import { ApplyError, preparePhoto } from "./apply/api.js";
import { TEXT } from "./apply/text.js";
import { checkInfo, formatPhone, isoDate, latinDigits, phoneDigits, STATES } from "../../supabase/functions/_shared/validate.js";

const STATUS = { new: ["New", "blue"], under_review: ["Under review", "yellow"], approved: ["Approved", "green"], rejected: ["Rejected", "red"] };
const CARDS = [["", "Total applications", Inbox, "blue"], ["new", "New", FolderOpen, "cyan"], ["under_review", "Under review", Clock3, "amber"],
  ["approved", "Approved", CheckCircle2, "green"], ["rejected", "Rejected", Ban, "red"]];
const DOCS = [["cdl_front", "CDL front"], ["cdl_back", "CDL back"], ["medical_front", "Medical card front"], ["medical_back", "Medical card back"], ["ssn_card", "Social Security card"]];
const docName = k => tr((DOCS.find(d => d[0] === k) || [k, k])[1]);
const LIST = "id, reference, status, full_name, phone, email, address, cdl_number, cdl_state, cdl_expiration, date_of_birth, experience, no_medical_card, language, signer_ip, driver_id, submitted_at";

const when = ts => ltr(new Date(ts).toLocaleString(undefined, { month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" }));
const digits = s => (s || "").replace(/\D/g, "");
const StatusBadge = ({ s }) => <Badge label={STATUS[s][0]} tone={STATUS[s][1]} />;

// The easy address drivers get. On this computer it opens the local preview instead.
const LOCAL = /^(localhost|127\.0\.0\.1|.*\.localhost)$/.test(window.location.hostname);
const APPLY_LINK = LOCAL ? `http://apply.fasthawksllc.localhost:${window.location.port}` : "https://apply.fasthawksllc.com";

export function Applications({ can, onChanged, newCount }) {
  const [tick, setTick] = useState(0);
  // newCount is refreshed by the menu every few seconds; when it changes, so does this list.
  const apps = useLoad(() => run(fleet("application").select(LIST).order("submitted_at", { ascending: false })), [tick, newCount]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState({ key: "submitted_at", dir: "desc" });
  const [open, setOpen] = useState(null);
  const [copied, setCopied] = useState(false);
  const list = apps.data || [];
  const link = APPLY_LINK;
  const reload = () => { setTick(x => x + 1); onChanged(); };

  const shown = useMemo(() => {
    const n = q.trim().toLowerCase(), nd = digits(q);
    return sortRows(list.filter(a => (!status || a.status === status) && (!n ||
      [a.full_name, a.email, a.reference, a.cdl_number, a.address].some(v => (v || "").toLowerCase().includes(n)) ||
      (nd.length >= 3 && digits(a.phone).includes(nd)))), sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps.data, q, status, sort]);
  const viewing = open && list.find(a => a.id === open);

  return (
    <>
      <PageHeader title={tr("Driver Applications")} sub={tr("FAST HAWKS LLC applicants. They are not drivers until you approve them and add them.")}>
        <button className="btn" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { window.prompt("Copy this link:", link); } }}>
          <Copy /> {copied ? tr("Copied") : tr("Copy application link")}
        </button>
        <a className="btn primary" href={APPLY_LINK} target="_blank" rel="noreferrer"><ExternalLink /> {tr("Open application")}</a>
      </PageHeader>

      <div className="stats app-stats">
        {CARDS.map(([k, label, Icon, tone]) => (
          <button key={k} className={`stat tone-${tone}${status === k ? " picked" : ""}`} aria-pressed={status === k} onClick={() => setStatus(k)}>
            <span className="stat-icon"><Icon size={20} /></span>
            <span className="stat-label">{tr(label)}</span>
            <span className="stat-value">{apps.data ? (k ? list.filter(a => a.status === k).length : list.length) : "–"}</span>
          </button>
        ))}
      </div>

      <section className="panel">
        <div className="toolbar">
          <div className="search"><Search /><input placeholder={tr("Search name, phone, email, CDL or reference…")} value={q} onChange={e => setQ(e.target.value)} aria-label={tr("Search applicants")} /></div>
          <select value={status} onChange={e => setStatus(e.target.value)} aria-label={tr("Application status")}>
            <option value="">{tr("All statuses")}</option>
            {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{tr(v[0])}</option>)}
          </select>
          <span className="count">{shown.length} {tr("shown")}</span>
        </div>
        <ErrorNote error={apps.error} />
        <div className="table-wrap">
          <table>
            <thead><tr>
              <SortTh k="full_name" sort={sort} setSort={setSort}>{tr("Applicant")}</SortTh>
              <SortTh k="status" sort={sort} setSort={setSort}>{tr("Status")}</SortTh>
              <SortTh k="phone" sort={sort} setSort={setSort}>{tr("Phone")}</SortTh>
              <SortTh k="cdl_state" sort={sort} setSort={setSort}>{tr("CDL")}</SortTh>
              <SortTh k="submitted_at" sort={sort} setSort={setSort}>{tr("Submitted")}</SortTh>
              <SortTh k="reference" sort={sort} setSort={setSort}>{tr("Reference")}</SortTh>
            </tr></thead>
            <tbody>
              {shown.map(a => (
                <tr key={a.id} className="clickable" onClick={() => setOpen(a.id)}>
                  <td><button type="button" className="row-link">{a.full_name}</button>{a.driver_id && <span className="tag ok-tag">{tr("On driver list")}</span>}</td>
                  <td><StatusBadge s={a.status} /></td>
                  <td className="nowrap">{ltr(a.phone)}</td>
                  <td className="nowrap">{a.cdl_state} <span className="mono">{a.cdl_number}</span></td>
                  <td className="nowrap">{when(a.submitted_at)}</td>
                  <td className="mono nowrap">{a.reference}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!apps.loading && !apps.error && !shown.length && (
            <div className="empty">{list.length ? tr("No applications match.") : tr("No applications yet. Send drivers the application link to get started.")}</div>
          )}
        </div>
      </section>
      {viewing && <Detail app={viewing} can={can} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

const FIELDS = { full_name: "Full name", phone: "Phone", email: "Email", address: "Home address", cdl_number: "CDL number", cdl_state: "CDL state",
  cdl_expiration: "CDL expiration", date_of_birth: "Date of birth", experience: "Trucking experience", no_medical_card: "Has no medical card" };
// The same wording the driver sees for a bad photo or field.
const applyMessage = code => TEXT[getLang()].err[code];

async function sendPhoto(app, kind, file) {
  try {
    const { blob, blurry } = await preparePhoto(file);
    const body = new FormData();
    body.append("application_id", app.id);
    body.append("kind", kind);
    body.append("file", blob, `${kind}.jpg`);
    const { error } = await supabase.functions.invoke("application-file", { body });
    if (error) {
      const code = (await error.context?.json?.().catch(() => ({})))?.error;
      throw new Error(applyMessage(code) || code || applyMessage("server"));
    }
    return { blurry };
  } catch (e) { throw e instanceof ApplyError ? new Error(applyMessage(e.code)) : e; }
}

async function getPhoto({ id, mime }, download) {
  const { data, error } = await supabase.functions.invoke("application-file", { body: { document_id: id, download } });
  if (error) {
    let m = error.message;
    try { m = (await error.context.json()).error || m; } catch { /* keep */ }
    throw new Error(m);
  }
  if (!(data instanceof Blob)) throw new Error("The document could not be opened. Try again.");
  return new Blob([data], { type: mime });
}

function describe(e) {
  if (e.action === "submitted") return tr("Application submitted");
  if (e.action === "driver_added") return tr("Added to the driver list");
  if (e.action === "document_viewed") return tr("Viewed {0}", docName(e.detail));
  if (e.action === "document_downloaded") return tr("Downloaded {0}", docName(e.detail));
  if (e.action === "document_replaced") return tr("Replaced {0}", docName(e.detail));
  if (e.action === "document_added") return tr("Added {0}", docName(e.detail));
  if (e.action === "edited") {
    const show = (k, v) => (v === true ? tr("Yes") : v === false ? tr("No") : !v ? "—" : /_expiration|_birth/.test(k) ? ltr(fmtDate(v)) : ltr(v));
    return <>{tr("Edited the information")}{JSON.parse(e.detail).map(([k, o, n]) => <span key={k} className="app-change"><b>{tr(FIELDS[k] || k)}:</b> <bdi>{show(k, o)}</bdi> {getLang() === "ar" ? "←" : "→"} <bdi>{show(k, n)}</bdi></span>)}</>;
  }
  const [from, to] = (e.detail || "").split(" > ");
  return tr("Status changed from {0} to {1}", tr(STATUS[from]?.[0] || from), tr(STATUS[to]?.[0] || to));
}

function Detail({ app: a, can, onClose, onChanged }) {
  const [tick, setTick] = useState(0);
  const again = () => setTick(x => x + 1);
  const by = (t, cols = "*") => fleet(t).select(cols).eq("application_id", a.id);
  const docs = useLoad(() => run(fleet("application_document").select("id, kind, size, mime").eq("session_id", a.id)), [a.id, tick]);
  const older = useLoad(() => run(fleet("application_document_old").select("id, kind, mime, replaced_at, replaced_by").eq("session_id", a.id).order("replaced_at", { ascending: false })), [a.id, tick]);
  const signs = useLoad(() => run(by("application_signature").order("position")), [a.id]);
  const notes = useLoad(() => run(by("application_note").order("created_at", { ascending: false })), [a.id, tick]);
  const events = useLoad(() => run(by("application_event").order("at", { ascending: false })), [a.id, a.status, tick]);
  const [photo, setPhoto] = useState(null);
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState("");
  const [notice, setNotice] = useState("");
  const picker = useRef(null), target = useRef("");
  const act = useAction();
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  const setStatus = s => act.run(async () => { await fleetRpc("application_set_status", { p_id: a.id, p_status: s }); onChanged(); });
  const openPhoto = (d, download) => act.run(async () => {
    const url = URL.createObjectURL(await getPhoto(d, download));
    if (download) {
      const l = document.createElement("a");
      l.href = url;
      l.download = `${a.reference}-${d.kind}.${d.mime.split("/")[1].replace("jpeg", "jpg")}`;
      l.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } else setPhoto({ url, kind: d.kind });
    again();
  });
  const pick = kind => { target.current = kind; setNotice(""); picker.current.click(); };
  const picked = async e => {
    const file = e.target.files?.[0], kind = target.current;
    e.target.value = "";
    if (!file) return;
    setSending(kind);
    const r = await act.run(() => sendPhoto(a, kind, file));
    setSending("");
    if (r) { setNotice(tr(r.blurry ? "{0} was saved, but it may be blurry. Open it and make sure you can read it." : "{0} was saved.", docName(kind))); onChanged(); again(); }
  };
  const addNote = async e => {
    e.preventDefault();
    if (note.trim() && await act.run(() => run(fleet("application_note").insert({ application_id: a.id, body: note.trim() })).then(() => true))) { setNote(""); again(); }
  };
  const print = () => act.run(async () => {
    const { signature_png } = await run(fleet("application").select("signature_png").eq("id", a.id).single());
    printSigned(a, signs.data || [], signature_png);
  });

  const exp = expiryState(a.cdl_expiration);
  const facts = [["Date of birth", fmtDate(a.date_of_birth)], ["Home address", ltr(a.address)], ["CDL number", <span className="mono" key="c">{a.cdl_number}</span>], ["CDL state", a.cdl_state],
    ["CDL expiration", <span key="e" className={exp ? `date ${exp}` : ""}>{fmtDate(a.cdl_expiration)}{exp === "expired" ? tr(" (expired)") : exp ? tr(" (expires soon)") : ""}</span>],
    ["Language", tr(a.language === "ar" ? "Arabic" : "English")], ["Submitted", when(a.submitted_at)]];

  return (
    <Modal wide title={a.full_name} sub={a.reference} onClose={photo || adding || editing ? () => {} : onClose}>
      <div className="app-bar">
        <StatusBadge s={a.status} />
        <div className="app-moves">
          <button className="btn" disabled={act.busy} onClick={() => setEditing(true)}><Pencil /> {tr("Edit information")}</button>
          {a.status !== "under_review" && <button className="btn" disabled={act.busy} onClick={() => setStatus("under_review")}><Clock3 /> {a.status === "new" ? tr("Start review") : tr("Move to review")}</button>}
          {a.status !== "rejected" && <button className="btn ghost-danger" disabled={act.busy} onClick={() => setStatus("rejected")}><Ban /> {tr("Reject")}</button>}
          {a.status !== "approved" && <button className="btn primary" disabled={act.busy} onClick={() => setStatus("approved")}><CheckCircle2 /> {tr("Approve")}</button>}
          {a.status === "approved" && !a.driver_id && <button className="btn primary" disabled={act.busy} onClick={() => setAdding(true)}><UserPlus /> {tr("Add to driver list")}</button>}
          {a.driver_id && <span className="tag ok-tag">{tr("On driver list")}</span>}
        </div>
      </div>
      <ErrorNote error={act.error || docs.error || signs.error || notes.error || events.error || older.error} />
      {notice && !act.error && <div className="app-notice" role="status">{notice}</div>}
      <input ref={picker} type="file" accept="image/*" hidden onChange={picked} data-photo-picker />
      <div className="app-contact">
        <a className="btn" href={`tel:+1${digits(a.phone)}`}><Phone /> {ltr(a.phone)}</a>
        <a className="btn" href={`sms:+1${digits(a.phone)}`}><MessageSquare /> {tr("Text")}</a>
        <a className="btn" href={`mailto:${encodeURIComponent(a.email).replace("%40", "@")}?subject=${encodeURIComponent(`FAST HAWKS LLC application ${a.reference}`)}`}><Mail /> {a.email}</a>
      </div>

      <div className="detail-cols">
        <div>
          <h3>{tr("Information")}</h3>
          <dl className="facts">{facts.map(([k, v]) => <React.Fragment key={k}><dt>{tr(k)}</dt><dd>{v}</dd></React.Fragment>)}</dl>
          <h3>{tr("Trucking experience")}</h3>
          <p className="app-exp" dir="auto">{a.experience || <span className="muted">{tr("Not provided")}</span>}</p>
        </div>
        <div>
          <h3>{tr("Documents")}</h3>
          <ul className="app-list">
            {DOCS.map(([k, label]) => {
              const d = (docs.data || []).find(x => x.kind === k);
              const locked = k === "ssn_card" && !can("driver.ssn");
              return (
                <li key={k}>
                  <span>{tr(label)}</span>
                  {d && locked ? <span className="muted app-locked"><Lock size={14} /> {tr("Owner only")}</span>
                    : d ? <span className="app-btns">
                      <button className="btn" disabled={act.busy} onClick={() => openPhoto(d, false)} aria-label={tr("View {0}", tr(label))}><Eye /> {tr("View")}</button>
                      <button className="btn" disabled={act.busy} onClick={() => openPhoto(d, true)} aria-label={tr("Download {0}", tr(label))}><Download /></button>
                      <button className="btn" disabled={act.busy} onClick={() => pick(k)} aria-label={tr("Replace {0}", tr(label))}><Upload /> {sending === k ? tr("Saving…") : tr("Replace")}</button>
                    </span>
                    : <span className="app-btns"><span className="muted">{docs.loading ? "…" : k === "medical_front" && a.no_medical_card ? tr("Has no medical card") : tr("Not provided")}</span>
                      {!docs.loading && !locked && <button className="btn" disabled={act.busy} onClick={() => pick(k)} aria-label={tr("Add {0}", tr(label))}><Upload /> {sending === k ? tr("Saving…") : tr("Add photo")}</button>}</span>}
                </li>
              );
            })}
          </ul>
          {(older.data || []).length > 0 && (
            <details className="app-older">
              <summary>{tr("Earlier photos ({0})", older.data.length)}</summary>
              <ul className="app-list">{older.data.map(d => (
                <li key={d.id}><span>{docName(d.kind)}<small>{tr("Replaced by {0}", d.replaced_by)} · {when(d.replaced_at)}</small></span>
                  {d.kind === "ssn_card" && !can("driver.ssn") ? <span className="muted app-locked"><Lock size={14} /> {tr("Owner only")}</span>
                    : <button className="btn" disabled={act.busy} onClick={() => openPhoto(d, false)}><Eye /> {tr("View")}</button>}</li>
              ))}</ul>
            </details>
          )}
          <h3>{tr("Signed documents")}</h3>
          <ul className="app-list">
            {(signs.data || []).map(s => <li key={s.doc}><span>{s.doc === "psp" ? tr("PSP Disclosure and Authorization") : tr(s.title)}</span><small className="muted nowrap">{when(s.signed_at)}</small></li>)}
          </ul>
          <button className="btn app-print" disabled={act.busy || !signs.data} onClick={print}><Printer /> {tr("Print or save signed documents")}</button>
        </div>
      </div>

      <div className="notes">
        <h3>{tr("Private notes")}</h3>
        <form className="note-add" onSubmit={addNote}>
          <textarea rows={2} maxLength={5000} placeholder={tr("Only owners and managers can see these notes…")} value={note} onChange={e => setNote(e.target.value)} aria-label={tr("New private note")} />
          <button className="btn primary" disabled={act.busy || !note.trim()}><Plus /> {tr("Add note")}</button>
        </form>
        <ul className="note-list">{(notes.data || []).map(n => (
          <li key={n.id} className="note"><div className="note-meta"><span><b>{n.author_name}</b> · {when(n.created_at)}</span></div><p className="note-body" dir="auto">{n.body}</p></li>
        ))}</ul>
      </div>
      <h3>{tr("History")}</h3>
      <ul className="app-history">{(events.data || []).map(e => <li key={e.id}><span>{describe(e)}</span><small>{e.actor_name} · {when(e.at)}</small></li>)}</ul>

      {photo && (
        <Modal wide title={docName(photo.kind)} sub={a.full_name} onClose={() => setPhoto(null)}><img className="app-photo" src={photo.url} alt={docName(photo.kind)} /></Modal>
      )}
      {editing && <EditInfo app={a} hasMedical={(docs.data || []).some(d => d.kind === "medical_front")} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); again(); }} />}
      {adding && (
        <Confirm title={tr("Add to driver list")} confirmLabel={tr("Add driver")} tone="primary" onClose={() => setAdding(false)}
          message={<>{tr("Add")} <b>{a.full_name}</b> {tr("to Driver Information as an active driver? Drug test, PSP, MVR and Clearinghouse will start as pending.")}</>}
          onConfirm={async () => { await fleetRpc("application_add_driver", { p_id: a.id }); onChanged(); again(); }} />
      )}
    </Modal>
  );
}

function EditInfo({ app: a, hasMedical, onClose, onSaved }) {
  const [f, setF] = useState(() => Object.fromEntries(Object.keys(FIELDS).map(k => [k, k === "no_medical_card" ? a[k] : a[k] || ""])));
  const [bad, setBad] = useState({});
  const act = useAction();
  const set = (k, v) => { setF(s => ({ ...s, [k]: v })); setBad(({ [k]: _, ...rest }) => rest); };
  async function save(e) {
    e.preventDefault();
    const us = d => fmtDate(d); // the shared checks read dates as MM/DD/YYYY
    const problems = checkInfo({ ...f, cdl_expiration: us(f.cdl_expiration), date_of_birth: us(f.date_of_birth) });
    if (problems.cdl_expiration === "expired") delete problems.cdl_expiration; // staff may record a real, expired date
    setBad(problems);
    if (Object.keys(problems).length) return;
    const text = k => latinDigits(f[k]).trim().replace(/\s+/g, " ");
    const next = { full_name: text("full_name"), phone: formatPhone(phoneDigits(f.phone)), email: text("email").toLowerCase(), address: text("address"), cdl_number: text("cdl_number").toUpperCase(),
      cdl_state: f.cdl_state, cdl_expiration: isoDate(us(f.cdl_expiration)), date_of_birth: isoDate(us(f.date_of_birth)), experience: latinDigits(f.experience).trim(), no_medical_card: f.no_medical_card };
    if (await act.run(() => fleetRpc("application_update", { p_id: a.id, p: next }).then(() => true))) onSaved();
  }
  const field = (k, props = {}, cls) => (
    <label className={cls}>{tr(FIELDS[k])}
      {k === "cdl_state" ? <select value={f[k]} onChange={e => set(k, e.target.value)} aria-invalid={!!bad[k]}>{STATES.map(s => <option key={s}>{s}</option>)}</select>
        : k === "experience" ? <textarea rows={3} dir="auto" maxLength={2000} value={f[k]} onChange={e => set(k, e.target.value)} aria-invalid={!!bad[k]} />
          : <input value={f[k]} onChange={e => set(k, e.target.value)} aria-invalid={!!bad[k]} {...props} />}
      {bad[k] && <small className="field-bad" role="alert">{applyMessage(bad[k])}</small>}
    </label>
  );
  return (
    <Modal wide title={tr("Edit information")} sub={a.reference} onClose={onClose}>
      <form onSubmit={save} noValidate className="app-edit">
        <div className="grid g3">
          {field("full_name", { autoFocus: true, maxLength: 120 }, "span2")}{field("phone", { type: "tel", maxLength: 24 })}
          {field("address", { maxLength: 300 }, "span2")}{field("email", { type: "email", maxLength: 200 })}
          {field("cdl_number", { maxLength: 30 })}{field("cdl_state")}{field("cdl_expiration", { type: "date" })}
          {field("date_of_birth", { type: "date" })}
        </div>
        {field("experience")}
        {!hasMedical && <label className="check-label"><input type="checkbox" checked={f.no_medical_card} onChange={e => set("no_medical_card", e.target.checked)} />{tr("Has no medical card")}</label>}
        <p className="hint">{tr("The driver's original answers stay in the history. The documents they signed don't change.")}</p>
        {a.driver_id && <p className="hint">{tr("This person is already on your driver list. Make the same change in Driver Information.")}</p>}
        <ErrorNote error={act.error} />
        <div className="modal-actions"><button type="button" className="btn" onClick={onClose}>{tr("Cancel")}</button><button className="btn primary" disabled={act.busy}>{act.busy ? tr("Saving…") : tr("Save changes")}</button></div>
      </form>
    </Modal>
  );
}

// One signed document per printed page. Built with textContent only, so nothing an applicant typed can run as code.
function printSigned(a, docs, png) {
  const w = window.open("", "_blank");
  if (!w) throw new Error("Allow pop-ups for this site to print.");
  const d = w.document;
  const add = (parent, tag, text, cls) => { const e = d.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; parent.append(e); return e; };
  d.title = `${a.reference} ${a.full_name} signed documents`;
  add(d.head, "style", `body{font:12.5px/1.5 Arial,Tahoma,sans-serif;color:#111;margin:32px;max-width:760px}section{break-after:page;margin-bottom:40px}section:last-child{break-after:auto}
    h1{font-size:17px}p{margin:0 0 9px}.s{margin-top:18px;border-top:1px solid #999;padding-top:10px;break-inside:avoid}.s img{height:64px;display:block}.c{color:#444;font-size:11.5px}`);
  const signature = parent => {
    const s = add(parent, "div", "", "s");
    if (/^data:image\/png;base64,/.test(png)) add(s, "img").src = png;
    return s;
  };
  for (const x of docs) {
    const sec = add(d.body, "section");
    add(sec, "h1", x.title);
    x.body.split("\n\n").forEach(p => add(sec, "p", p));
    const s = signature(sec);
    add(s, "div", `Signed electronically by ${x.signed_name}`);
    add(s, "div", `Date: ${new Date(x.signed_at).toLocaleString("en-US", { dateStyle: "long", timeStyle: "long" })}`);
    if (x.body_ar) {
      const ar = add(d.body, "section");
      ar.dir = "rtl"; ar.lang = "ar";
      add(ar, "h1", x.title_ar);
      x.body_ar.split("\n\n").forEach(p => add(ar, "p", p));
      add(signature(ar), "div", x.signed_name);
    }
  }
  const rec = add(d.body, "section");
  add(rec, "h1", "Electronic signature record");
  [["Applicant", a.full_name], ["Reference", a.reference], ["Submitted", new Date(a.submitted_at).toLocaleString("en-US", { dateStyle: "long", timeStyle: "long" })],
    ["Internet address (IP)", a.signer_ip || "Not recorded"], ["Language used", a.language === "ar" ? "Arabic" : "English"],
    ["Certification", "The applicant checked: I confirm that all the information I provided is true and accurate."]].forEach(([k, v]) => add(rec, "p", `${k}: ${v}`));
  docs.forEach(x => add(rec, "p", `${x.title}, version ${x.version}, signed ${new Date(x.signed_at).toLocaleString("en-US")}`, "c"));
  setTimeout(() => { w.focus(); w.print(); }, 400);
}
