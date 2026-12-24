import React, { useCallback, useEffect, useState } from "react";
import { Banknote, ExternalLink, FileText, LayoutDashboard, Link2, LogOut, Menu, ReceiptText, Truck, Users, X } from "lucide-react";
import { apiRpc, configError, fleet, fleetRpc, supabase } from "./lib.js";
import { Login } from "./Auth.jsx";
import { Drivers } from "./Drivers.jsx";
import { Trucks } from "./Trucks.jsx";
import { Applications } from "./Applications.jsx";
import { HiringLinks } from "./Links.jsx";
import { ErrorNote, PageHeader, useLoad } from "./ui.jsx";

const NAV = [
  ["dashboard", "Dashboard", LayoutDashboard],
  ["drivers", "Driver Information", Users],
  ["trucks", "Truck Information", Truck],
  ["applications", "Driver Applications", FileText],
  ["links", "Hiring Links", Link2]
];

function Dashboard({ go }) {
  const d = useLoad(() => fleetRpc("dashboard"), []);
  const v = d.data || {};
  const stats = [
    ["Total Drivers", v.drivers, "drivers"],
    ["Active Drivers", v.active_drivers, "drivers"],
    ["Total Trucks", v.trucks, "trucks"],
    ["Available Trucks", v.available_trucks, "trucks"],
    ["Pending Hiring Requirements", v.pending_requirements, "drivers",
      v.drivers_with_pending ? `${v.drivers_with_pending} driver${v.drivers_with_pending === 1 ? "" : "s"} with open items` : "All caught up"]
  ];
  return (
    <>
      <PageHeader title="Dashboard" sub="Drivers, trucks and hiring at a glance." />
      <ErrorNote error={d.error} />
      <div className="stats">
        {stats.map(([label, value, to, note], i) => (
          <button key={label} className={i === 4 && value ? "stat attention" : "stat"} onClick={() => go(to)}>
            <span className="stat-label">{label}</span>
            <span className="stat-value">{d.loading && value === undefined ? "–" : value ?? 0}</span>
            {note && <span className="stat-note">{note}</span>}
          </button>
        ))}
      </div>
    </>
  );
}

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
      if (NAV.some(n => n[0] === h)) setPage(h);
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
  const go = key => {
    setPage(key);
    setMenuOpen(false);
  };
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
          {NAV.filter(n => n[0] !== "applications" || reviews).map(([key, label, Icon]) => (
            <button key={key} className={page === key ? "nav active" : "nav"} onClick={() => go(key)} aria-current={page === key ? "page" : undefined}>
              <Icon /> {label}{key === "applications" && newApps > 0 && <span className="nav-count" title={`${newApps} new`}>{newApps}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <a className="side-link" href="/"><ReceiptText /> Expenses website <ExternalLink className="tail" /></a>
          {can("payroll.read") && <a className="side-link" href="/payroll/"><Banknote /> Driver Payments <ExternalLink className="tail" /></a>}
          <div className="user">
            <span className="avatar">{email.charAt(0) || "?"}</span>
            <div>
              <b title={email}>{email}</b>
              <small>{(ctx.roles || []).join(", ").replace(/_/g, " ")}</small>
            </div>
          </div>
          <button className="side-link" onClick={signOut}><LogOut /> Sign out</button>
        </div>
      </aside>

      <main className="main">
        {page === "dashboard" && <Dashboard go={go} />}
        {page === "drivers" && <Drivers can={can} />}
        {page === "trucks" && <Trucks can={can} />}
        {page === "applications" && reviews && <Applications can={can} newCount={newApps} onChanged={checkApps} />}
        {page === "links" && <HiringLinks can={can} />}
      </main>
    </div>
  );
}
