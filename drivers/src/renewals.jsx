import React, { useMemo, useState } from "react";
import { CalendarPlus, CheckCircle2, MessageSquare, Search, Undo2 } from "lucide-react";
import { fleet, fmtDate, run, today } from "./lib.js";
import { Badge, ErrorNote, PageHeader } from "./ui.jsx";
import { when } from "./premium.jsx";

const saveDate = async (x, date) => {
  const rows = await run(fleet(x.page === "drivers" ? "driver" : "truck").update({ [x.field]: date }).eq("id", x.open).select("id"));
  if (!rows?.length) throw new Error("You don't have permission to make this change.");
};

/** An all-day calendar event per date, with a reminder 14 days before. */
function calendarFile(items) {
  const esc = s => String(s).replace(/([\\;,])/g, "\\$1").replace(/\n/g, " ");
  const day = d => d.replace(/-/g, "");
  const next = d => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); return day(t.toISOString().slice(0, 10)); };
  const now = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
  const text = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Drivers and Fleet//EN",
    ...items.flatMap(x => ["BEGIN:VEVENT", `UID:${x.open}-${x.field}@drivers-fleet`, `DTSTAMP:${now}`, `DTSTART;VALUE=DATE:${day(x.date)}`, `DTEND;VALUE=DATE:${next(x.date)}`,
      `SUMMARY:${esc(`${x.name}: ${x.what} expires`)}`, "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(`${x.name}: ${x.what} expires soon`)}`, "TRIGGER:-P14D", "END:VALARM", "END:VEVENT"]),
    "END:VCALENDAR", ""].join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
  a.download = `expirations-${today()}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const textLink = x => `sms:${x.phone}?&body=${encodeURIComponent(`Hi, ${x.page === "drivers" ? "your" : `the truck (${x.name})`} ${x.what === "CDL" ? "CDL" : x.what.toLowerCase()} ${x.days < 0 ? "expired" : "expires"} on ${fmtDate(x.date)}. Please send me the new one.`)}`;

export function Renewals({ items, loading, error, can, go, onChanged }) {
  const manage = can("fleet.manage");
  const [range, setRange] = useState("60");
  const [what, setWhat] = useState("");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(() => new Set());
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState("");
  const [done, setDone] = useState(null);

  const s = q.trim().toLowerCase();
  const shown = useMemo(() => items.filter(x => (range === "expired" ? x.days < 0 : range === "all" || x.days <= Number(range)) && (!what || x.what === what)
    && (!s || x.name.toLowerCase().includes(s) || fmtDate(x.date).includes(s))), [items, range, what, s]);
  const chosen = shown.filter(x => picked.has(x.id));
  const all = shown.length > 0 && chosen.length === shown.length;
  const toggle = id => { const n = new Set(picked); n.has(id) ? n.delete(id) : n.add(id); setPicked(n); };
  const count = Object.entries(chosen.reduce((m, x) => ({ ...m, [x.what]: (m[x.what] || 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join(", ");

  async function write(pairs, undoing) {
    setBusy(true); setFail("");
    const results = await Promise.allSettled(pairs.map(([x, d]) => saveDate(x, d)));
    const ok = pairs.filter((_, i) => results[i].status === "fulfilled");
    const bad = results.find(r => r.status === "rejected");
    if (bad) setFail(`${pairs.length - ok.length} of ${pairs.length} could not be saved: ${bad.reason.message}`);
    setDone(ok.length ? { text: undoing ? `Put back ${ok.length} date${ok.length === 1 ? "" : "s"}.` : `Renewed ${ok.length} to ${fmtDate(pairs[0][1])}.`, undo: undoing ? null : ok.map(([x]) => [x, x.date]) } : null);
    setPicked(new Set()); setDate(""); setBusy(false);
    onChanged();
  }

  return (
    <>
      <PageHeader title="Renewals" sub="Tick what was renewed, pick the new date, save. Active drivers and trucks only.">
        <button className="btn" disabled={!shown.length} onClick={() => calendarFile(shown)}><CalendarPlus /> Add to calendar</button>
      </PageHeader>
      <section className="panel">
        <div className="toolbar">
          <div className="search"><Search /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search driver or unit…" aria-label="Search renewals" /></div>
          <select value={range} onChange={e => setRange(e.target.value)} aria-label="When">
            <option value="expired">Already expired</option><option value="30">Expired or next 30 days</option><option value="60">Expired or next 60 days</option><option value="90">Expired or next 90 days</option><option value="all">All dates</option>
          </select>
          <select value={what} onChange={e => setWhat(e.target.value)} aria-label="Type"><option value="">Every type</option>{["CDL", "Medical card", "Registration", "Inspection"].map(w => <option key={w}>{w}</option>)}</select>
          <span className="count">{shown.length} shown</span>
        </div>
        <ErrorNote error={error || fail} />
        {done && <div className="done-bar" role="status"><CheckCircle2 /> {done.text}{done.undo && <button className="btn" disabled={busy} onClick={() => write(done.undo, true)}><Undo2 /> Undo</button>}</div>}
        {manage && shown.length > 0 && (
          <form className="renew-bar" onSubmit={e => { e.preventDefault(); if (chosen.length && date) write(chosen.map(x => [x, date])); }}>
            <label className="check-label"><input type="checkbox" checked={all} onChange={() => setPicked(all ? new Set() : new Set(shown.map(x => x.id)))} />Select all</label>
            <span className="muted">{chosen.length ? count : "Nothing selected"}</span>
            <label className="new-date">New expiration date <input type="date" value={date} min={today()} onChange={e => setDate(e.target.value)} required /></label>
            <button className="btn primary" disabled={busy || !chosen.length || !date}>{busy ? "Saving…" : `Renew${chosen.length ? ` ${chosen.length}` : ""}`}</button>
          </form>
        )}
        <ul className="renew-list">
          {shown.map(x => (
            <li key={x.id} className={picked.has(x.id) ? "on" : ""}>
              <label className="renew-main">
                {manage && <input type="checkbox" checked={picked.has(x.id)} onChange={() => toggle(x.id)} />}
                <b>{x.name}</b><span>{x.what}</span><span>{fmtDate(x.date)}</span>
              </label>
              <Badge label={when(x.days)} tone={x.days < 0 ? "red" : x.days <= 30 ? "yellow" : "gray"} />
              <span className="renew-act">
                {x.phone && <a className="btn" href={textLink(x)} title={`Text ${x.contact}`}><MessageSquare /> Text</a>}
                <button className="btn" onClick={() => go(x.page, { open: x.open })}>Open</button>
              </span>
            </li>
          ))}
        </ul>
        {!shown.length && <div className="empty">{loading ? "Loading…" : "Nothing here. All dates are fine."}</div>}
      </section>
    </>
  );
}
