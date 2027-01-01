import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banknote, BarChart3, CalendarClock, ExternalLink, FileText, History, Keyboard, LayoutDashboard, Link2, LogOut, Menu, Moon, Palette as PaletteIcon, Plus, ReceiptText, Rows3, Search, ShieldCheck, Sun, Truck, Users, X } from "lucide-react";
import { apiRpc, configError, fleet, run, supabase } from "./lib.js";
import { Login } from "./Auth.jsx";
import { Drivers } from "./Drivers.jsx";
import { Trucks } from "./Trucks.jsx";
import { Applications } from "./Applications.jsx";
import { HiringLinks } from "./Links.jsx";
import { Modal, useLoad } from "./ui.jsx";
import { Renewals } from "./renewals.jsx";
import { Access, Activity, Dashboard, Notifications, Palette, Reports, expirations, usePref } from "./premium.jsx";

const NAV = [
  ["dashboard", "Dashboard", LayoutDashboard],
  ["drivers", "Driver Information", Users],
  ["trucks", "Truck Information", Truck],
  ["renewals", "Renewals", CalendarClock],
  ["applications", "Driver Applications", FileText],
  ["links", "Hiring Links", Link2],
  ["reports", "Reports", BarChart3],
  ["activity", "Activity", History],
  ["access", "Roles & Access", ShieldCheck]
];

const EMPTY = { drivers: [], trucks: [], items: [] };

export default function App() {
  const [phase, setPhase] = useState("loading");
  const [session, setSession] = useState(null);
  const [ctx, setCtx] = useState(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState(() => {
    const h = window.location.hash.slice(1);
    return NAV.some(n => n[0] === h) ? h : "dashboard";
  });
  const [menuOpen, setMenuOpen] = useState(false);

  const evaluate = useCallback(async s => {
    setSession(s);
    if (!s) return setPhase("login");
    setPhase("context"); // password only, no authenticator code (ADR 0020)
  }, []);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => evaluate(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "MFA_CHALLENGE_VERIFIED") evaluate(s);
    });
    return () => sub.subscription.unsubscribe();
  }, [evaluate]);

  useEffect(() => {
    if (phase !== "context") return;
    apiRpc("my_context")
      .then(c => {
        setCtx(c);
        setPhase(c?.tenant && (c.permissions || []).includes("fleet.read") ? "ready" : "denied");
      })
      .catch(e => {
        setError(e.message);
        setPhase("denied");
      });
  }, [phase]);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.slice(1);
      if (NAV.some(n => n[0] === h)) { setIntent(x => ({ n: x.n + 1 })); setPage(h); }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (window.location.hash.slice(1) !== page) window.history.pushState(null, "", `#${page}`);
    window.scrollTo(0, 0);
  }, [page]);

  // New applications show up on their own: checked every 10 seconds while the page is open.
  const reviews = phase === "ready" && (ctx?.permissions || []).includes("applications.manage");
  const [newApps, setNewApps] = useState(0);
  const checkApps = useCallback(async () => {
    const { count, error: e } = await fleet("application").select("id", { count: "exact", head: true }).eq("status", "new");
    if (!e) setNewApps(count || 0);
  }, []);
  useEffect(() => {
    if (!reviews) return;
    checkApps();
    const t = setInterval(() => document.visibilityState === "visible" && checkApps(), 10000);
    window.addEventListener("focus", checkApps);
    return () => { clearInterval(t); window.removeEventListener("focus", checkApps); };
  }, [reviews, checkApps]);

  // One shared copy of the lists feeds the dashboard, reminders, search and reports.
  const ready = phase === "ready";
  const lists = useLoad(async () => {
    if (!ready) return null;
    const [drivers, trucks] = await Promise.all([run(fleet("driver_list").select("*").order("name")), run(fleet("truck_list").select("*").order("unit_number"))]);
    return { drivers, trucks, items: expirations(drivers, trucks) };
  }, [ready, page]);
  const data = lists.data || EMPTY;

  const [theme, setTheme] = usePref("theme", window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const [look, setLook] = usePref("look4", "cream");
  const otherLook = { cream: "graphite", graphite: "orange", orange: "classic", classic: "cream" }[look] || "cream";
  useEffect(() => {
    document.documentElement.dataset.look = look === "classic" ? "classic" : "bold";
    document.documentElement.dataset.tone = look;
  }, [look]);
  const [compact, setCompact] = usePref("compact", false);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const [intent, setIntent] = useState({ n: 0 });
  const [finding, setFinding] = useState(false);
  const [help, setHelp] = useState(false);
  const go = useCallback((key, extra) => {
    setIntent(x => ({ ...extra, n: x.n + 1 }));
    setPage(key);
    setMenuOpen(false);
  }, []);
  const manages = (ctx?.permissions || []).includes("fleet.manage");
  const seesLog = manages || (ctx?.permissions || []).includes("audit.read");
  const pages = useMemo(() => NAV.filter(n => (n[0] !== "applications" || reviews) && (n[0] !== "activity" || seesLog)), [reviews, seesLog]);
  const actions = useMemo(() => [
    ...(manages ? [{ label: "Add driver", Icon: Plus, run: () => go("drivers", { add: true }) }, { label: "Add truck", Icon: Plus, run: () => go("trucks", { add: true }) }] : []),
    { label: theme === "dark" ? "Switch to light mode" : "Switch to dark mode", Icon: theme === "dark" ? Sun : Moon, run: () => setTheme(theme === "dark" ? "light" : "dark") },
    { label: `Switch to ${otherLook} look`, Icon: PaletteIcon, run: () => setLook(otherLook) }
  ], [manages, theme, go, setTheme, otherLook, setLook]);
  const keys = useRef(null);
  keys.current = e => {
    if (!ready) return;
    const modal = document.querySelector(".modal-backdrop");
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (!modal) setFinding(true); return; }
    if (modal || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.key === "/") { e.preventDefault(); setFinding(true); }
    else if (e.key === "?") setHelp(true);
    else if (e.key === "n" && manages) { e.preventDefault(); go("drivers", { add: true }); }
    else if (e.key === "t" && manages) { e.preventDefault(); go("trucks", { add: true }); }
    else if (pages[Number(e.key) - 1]) go(pages[Number(e.key) - 1][0]);
  };
  useEffect(() => {
    const f = e => keys.current(e);
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, []);

  async function signOut() {
    await supabase.auth.signOut();
    setCtx(null);
  }

  if (configError) return <div className="center-screen"><div className="error">{configError}</div></div>;
  if (phase === "loading" || phase === "context") return <div className="center-screen loading">Loading…</div>;
  if (phase === "login") return <Login />;
  if (phase === "denied") {
    return (
      <div className="center-screen">
        <div className="notice-card">
          <h1>No access</h1>
          <p>{error || "This account doesn't have access to driver and truck information. Ask the owner to give you a role."}</p>
          <button className="btn primary" onClick={signOut}>Sign out</button>
        </div>
      </div>
    );
  }

  const perms = new Set(ctx.permissions || []);
  const can = p => perms.has(p);
  const email = session?.user?.email || "";

  return (
    <div className={menuOpen ? "shell menu-open" : "shell"}>
      <header className="topbar">
        <button className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu"><Menu /></button>
        <span className="topbar-title">Drivers & Fleet</span>
      </header>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <aside className="sidebar">
        <div className="brand">
          <img src={`${import.meta.env.BASE_URL}logo.jpg`} alt="" />
          <div>
            <b>ALSAQQAF</b>
            <small>Drivers & Fleet</small>
          </div>
          <button className="icon-btn close" onClick={() => setMenuOpen(false)} aria-label="Close menu"><X /></button>
        </div>
        <nav>
          {pages.map(([key, label, Icon]) => (
            <button key={key} title={label} className={page === key ? "nav active" : "nav"} onClick={() => go(key)} aria-current={page === key ? "page" : undefined}>
              <Icon /> {label}{key === "applications" && newApps > 0 && <span className="nav-count" title={`${newApps} new`}>{newApps}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <a className="side-link" href="/" title="Expenses website"><ReceiptText /> Expenses website <ExternalLink className="tail" /></a>
          {can("payroll.read") && <a className="side-link" href="/payroll/" title="Driver Payments"><Banknote /> Driver Payments <ExternalLink className="tail" /></a>}
          <div className="user">
            <span className="avatar">{email.charAt(0) || "?"}</span>
            <div>
              <b title={email}>{email}</b>
              <small>{(ctx.roles || []).join(", ").replace(/_/g, " ")}</small>
            </div>
          </div>
          <button className="side-link" title="Sign out" onClick={signOut}><LogOut /> Sign out</button>
        </div>
      </aside>

      <main className={compact ? "main compact" : "main"}>
        <div className="appbar">
          <button className="find" onClick={() => setFinding(true)}><Search /><span>Search drivers, trucks, pages…</span><kbd>Ctrl K</kbd></button>
          <span className="gap" />
          <button className="icon-btn hide-sm" title="Keyboard shortcuts" aria-label="Keyboard shortcuts" onClick={() => setHelp(true)}><Keyboard /></button>
          <button className="icon-btn hide-sm" title={compact ? "Comfortable rows" : "Compact rows"} aria-label="Compact rows" aria-pressed={compact} onClick={() => setCompact(!compact)}><Rows3 /></button>
          <button className="btn look-btn" title={`Switch to the ${otherLook} look`} onClick={() => setLook(otherLook)}><PaletteIcon /> <span className="hide-sm">{look[0].toUpperCase() + look.slice(1)} look</span></button>
          <button className="icon-btn" title={theme === "dark" ? "Light mode" : "Dark mode"} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun /> : <Moon />}</button>
          <Notifications items={data.items} go={go} />
        </div>
        {page === "dashboard" && <Dashboard go={go} data={data} loading={!lists.data && !lists.error} error={lists.error} canLog={seesLog} />}
        {page === "drivers" && <Drivers key={intent.n} intent={intent} go={go} can={can} onChanged={lists.reload} canLog={seesLog} />}
        {page === "trucks" && <Trucks key={intent.n} intent={intent} go={go} can={can} onChanged={lists.reload} canLog={seesLog} />}
        {page === "renewals" && <Renewals items={data.items} loading={!lists.data && !lists.error} error={lists.error} can={can} go={go} onChanged={lists.reload} />}
        {page === "reports" && <Reports data={data} loading={!lists.data && !lists.error} error={lists.error} />}
        {page === "activity" && seesLog && <Activity />}
        {page === "access" && <Access ctx={ctx} can={can} />}
        {page === "applications" && reviews && <Applications can={can} newCount={newApps} onChanged={checkApps} />}
        {page === "links" && <HiringLinks can={can} />}
      </main>
      {finding && <Palette drivers={data.drivers} trucks={data.trucks} pages={pages} actions={actions} go={go} onClose={() => setFinding(false)} />}
      {help && (
        <Modal title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <dl className="keys">
            <dt><kbd>Ctrl K</kbd> <kbd>/</kbd></dt><dd>Search everything</dd>
            {manages && <><dt><kbd>N</kbd></dt><dd>Add driver</dd><dt><kbd>T</kbd></dt><dd>Add truck</dd></>}
            {pages.map((p, i) => <React.Fragment key={p[0]}><dt><kbd>{i + 1}</kbd></dt><dd>{p[1]}</dd></React.Fragment>)}
            <dt><kbd>Esc</kbd></dt><dd>Close a window</dd>
          </dl>
        </Modal>
      )}
    </div>
  );
}
