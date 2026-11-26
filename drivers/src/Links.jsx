import React, { useState } from "react";
import { ExternalLink, Pencil, ShieldCheck } from "lucide-react";
import { fleet, run } from "./lib.js";
import { ErrorNote, Modal, PageHeader, useAction, useLoad } from "./ui.jsx";

const SECTIONS = [
  ["application", "Application"],
  ["screening", "Driver Screening"],
  ["dot", "DOT Compliance"]
];

const host = url => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export function HiringLinks({ can }) {
  const manage = can("fleet.manage");
  const [tick, setTick] = useState(0);
  const links = useLoad(() => run(fleet("hiring_link").select("*").order("sort")), [tick]);
  const [edit, setEdit] = useState(null);

  return (
    <>
      <PageHeader title="Hiring Links" sub="The websites used for each hiring step. Links open in a new tab." />
      <ErrorNote error={links.error} />
      <div className="link-sections">
        {SECTIONS.map(([key, title]) => (
          <section key={key} className="panel link-section">
            <h2>{title}</h2>
            <ul className="links">
              {(links.data || []).filter(l => l.section === key).map(l => (
                <li key={l.id}>
                  <div className="link-text">
                    <b>{l.label}{l.official && <span className="official" title="Official government website"><ShieldCheck /> Official</span>}</b>
                    {l.url ? <small>{host(l.url)}</small> : <small className="muted">No website set{manage ? " — click Edit to add your provider" : ""}</small>}
                  </div>
                  <div className="link-actions">
                    {manage && <button className="icon-btn tiny" aria-label={`Edit ${l.label}`} onClick={() => setEdit(l)}><Pencil /></button>}
                    {l.url ? (
                      <a className="btn open" href={l.url} target="_blank" rel="noopener noreferrer">OPEN WEBSITE <ExternalLink /></a>
                    ) : (
                      <span className="btn open disabled" aria-disabled="true">OPEN WEBSITE <ExternalLink /></span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {edit && <LinkForm link={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setTick(x => x + 1); }} />}
    </>
  );
}

function LinkForm({ link, onClose, onSaved }) {
  const [label, setLabel] = useState(link.label);
  const [url, setUrl] = useState(link.url || "");
  const act = useAction();

  async function save(e) {
    e.preventDefault();
    let u = url.trim();
    if (u && !/^https?:\/\//i.test(u)) u = `https://${u}`;
    if (u) {
      try {
        new URL(u);
      } catch {
        return act.setError("That doesn't look like a website address.");
      }
    }
    const ok = await act.run(() => run(fleet("hiring_link").update({ label: label.trim(), url: u || null }).eq("id", link.id).select("id")));
    if (ok) onSaved();
  }

  return (
    <Modal title={`Edit ${link.label}`} sub={link.official ? "This is pre-filled with the official government website." : "Enter the website of the provider you use."} onClose={onClose}>
      <form onSubmit={save}>
        <label>Name<input value={label} onChange={e => setLabel(e.target.value)} required /></label>
        <label>Website address<input value={url} placeholder="https://provider.example.com/login" onChange={e => setUrl(e.target.value)} inputMode="url" autoFocus /></label>
        <ErrorNote error={act.error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={act.busy}>Save</button>
        </div>
      </form>
    </Modal>
  );
}
