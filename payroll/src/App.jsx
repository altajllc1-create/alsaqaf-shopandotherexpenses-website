import React, { useCallback, useEffect, useState } from "react";
import { BarChart3, Building2, ClipboardList, FileCheck2, FileSpreadsheet, ExternalLink, History as HistoryIcon, LogOut, Menu, ReceiptText, Settings as SettingsIcon, Sheet as SheetIcon, Truck, Users as UsersIcon, X } from "lucide-react";
import { configError, pay, payRpc, run, supabase, todayIso, weekStartFor } from "./lib.js";
import { Invite, Login } from "./Auth.jsx";
import { Sheet } from "./Sheet.jsx";
import { History } from "./History.jsx";
import { Companies } from "./Companies.jsx";
import { Settings } from "./Settings.jsx";
import { Users } from "./Users.jsx";
import { AuditLog } from "./AuditLog.jsx";
import { ImportReview } from "./ImportReview.jsx";
import { TaxCenter } from "./TaxCenter.jsx";
import { Reports } from "./Reports.jsx";
import { ErrorNote, useLoad } from "./ui.jsx";

const NAV = [
  ["sheet", "Weekly Payments", SheetIcon],
  ["history", "Historical Payments", HistoryIcon, "payroll.history"],
  ["companies", "Drivers & Companies", Building2],
  ["tax", "Year-End Tax Center", FileCheck2, "payroll.tax"],
  ["reports", "Reports & Exports", BarChart3, "payroll.history"],
  ["import", "Import Review", FileSpreadsheet, "payroll.import"],
  ["settings", "Settings", SettingsIcon],
  ["users", "User Management", UsersIcon, "payroll.users"],
  ["audit", "Audit Log", ClipboardList, "payroll.audit"]
];

function readHash() {
  const [page, week] = window.location.hash.slice(1).split("/");
  return { page: NAV.some(n => n[0] === page) ? page : "sheet", week: /^\d{4}-\d{2}-\d{2}$/.test(week || "") ? week : null };
}

function Workspace({ ctx, account, session, signOut }) {
  const perms = new Set(ctx.permissions || []);
  const can = p => perms.has(p);
  const seesExpenses = can("expense.read_all") || can("expense.read_own");
  const [page, setPage] = useState(() => readHash().page);
  const [weekStart, setWeekStart] = useState(() => readHash().week);
  const [menuOpen, setMenuOpen] = useState(false);

  const org = useLoad(async () => {
    const [settings, companies, drivers] = await Promise.all([
      run(pay("settings").select("*").maybeSingle()),
      run(pay("company").select("*").order("sort").order("name")),
      run(pay("driver").select("*").order("sort").order("name"))
    ]);
    return { settings: settings || { default_pct: 12, week_start_dow: 0, formulas: {}, hidden_columns: [] }, companies, drivers };
  }, []);
  const settings = org.data?.settings;
  const week = weekStart || (settings ? weekStartFor(todayIso(), settings.week_start_dow) : null);

  useEffect(() => {
    const onHash = () => {
      const h = readHash();
      setPage(h.page);
      if (h.week) setWeekStart(h.week);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    const want = page === "sheet" && weekStart ? `#sheet/${weekStart}` : `#${page}`;
    if (window.location.hash !== want) window.history.pushState(null, "", want);
  }, [page, weekStart]);
  useEffect(() => { window.scrollTo(0, 0); }, [page]);

  const go = key => {
    setPage(key);
    setMenuOpen(false);
  };
  const person = account?.name || session?.user?.email || "";
  const levelName = { administrator: "Administrator", manager: "Manager", viewer: "View only" }[account?.level]
    || (ctx.roles || []).join(", ").replace(/_/g, " ");
  const props = { can, settings, companies: org.data?.companies || [], drivers: org.data?.drivers || [], reloadOrg: org.reload };

  return (
    <div className={menuOpen ? "shell menu-open" : "shell"}>
      <header className="topbar no-print">
        <button className="icon-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu"><Menu /></button>
        <span className="topbar-title">Driver Payments</span>
      </header>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <aside className="sidebar no-print">
        <div className="brand">
          <img src={`${import.meta.env.BASE_URL}logo.jpg`} alt="" />
          <div>
            <b>ALSAQQAF</b>
            <small>Driver Payments</small>
          </div>
          <button className="icon-btn close" onClick={() => setMenuOpen(false)} aria-label="Close menu"><X /></button>
        </div>
        <nav>
          {NAV.filter(n => !n[3] || can(n[3])).map(([key, label, Icon]) => (
            <button key={key} className={page === key ? "nav active" : "nav"} onClick={() => go(key)} aria-current={page === key ? "page" : undefined}>
              <Icon /> {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          {(seesExpenses || can("fleet.read")) && <span className="side-heading">Other websites</span>}
          {seesExpenses && <a className="side-link" href="/"><ReceiptText /> Shop & Expenses <ExternalLink className="tail" /></a>}
          {can("fleet.read") && <a className="side-link" href="/drivers/"><Truck /> Drivers & Fleet <ExternalLink className="tail" /></a>}
          <div className="user">
            <span className="avatar">{person.charAt(0) || "?"}</span>
            <div>
              <b title={person}>{person}</b>
              <small>{levelName}{account?.username ? ` · ${account.username}` : ""}</small>
            </div>
          </div>
          <button className="side-link" onClick={signOut}><LogOut /> Sign out</button>
        </div>
      </aside>

      <main className="main">
        <ErrorNote error={org.error} />
        {!org.data ? <div className="loading">Loading…</div> : (
          <>
            {page === "sheet" && <Sheet {...props} weekStart={week} setWeekStart={setWeekStart} goSettings={() => go("settings")} />}
            {page === "history" && <History companies={props.companies} openWeek={w => { setWeekStart(w); go("sheet"); }} />}
            {page === "companies" && <Companies {...props} />}
            {page === "tax" && can("payroll.tax") && <TaxCenter companies={props.companies} drivers={props.drivers} can={can} />}
            {page === "reports" && can("payroll.history") && <Reports companies={props.companies} can={can} />}
            {page === "import" && can("payroll.import") && <ImportReview companies={props.companies} drivers={props.drivers} can={can} reloadOrg={org.reload} />}
            {page === "settings" && <Settings {...props} />}
            {page === "users" && can("payroll.users") && <Users myPermissions={perms} />}
            {page === "audit" && can("payroll.audit") && <AuditLog />}
          </>
        )}
      </main>
    </div>
  );
}

/** The one-time token from a setup link (#invite/<token>). */
function readInvite() {
  return window.location.hash.match(/^#invite\/([0-9a-f]{64})$/)?.[1] || null;
}

export default function App() {
  const [phase, setPhase] = useState("loading");
  const [session, setSession] = useState(null);
  const [ctx, setCtx] = useState(null);
  const [account, setAccount] = useState(null);
  const [invite, setInvite] = useState(readInvite);
  const [error, setError] = useState("");

  const evaluate = useCallback(async s => {
    setSession(s);
    if (!s) return setPhase("login");
    setPhase("context"); // password only on this site (ADR 0019)
  }, []);

  useEffect(() => {
    const onHash = () => readInvite() && setInvite(readInvite());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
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
    payRpc("my_context")
      .then(async c => {
        setCtx(c);
        setAccount(await payRpc("my_account"));
        setPhase(c?.tenant && (c.permissions || []).includes("payroll.read") ? "ready" : "denied");
      })
      .catch(e => {
        setError(e.message);
        setPhase("denied");
      });
  }, [phase]);

  async function signOut() {
    await supabase.auth.signOut();
    setCtx(null);
    setAccount(null);
  }

  if (configError) return <div className="center-screen"><div className="error">{configError}</div></div>;
  if (invite) return <Invite token={invite} onDone={() => {
    window.history.replaceState(null, "", window.location.pathname);
    setInvite(null);
  }} />;
  if (phase === "loading" || phase === "context") return <div className="center-screen loading">Loading…</div>;
  if (phase === "login") return <Login />;
  if (phase === "denied") {
    return (
      <div className="center-screen">
        <div className="notice-card">
          <h1>No access</h1>
          <p>{error || "This account doesn't have access to driver payments, or its access was turned off. Ask your administrator."}</p>
          <button className="btn primary" onClick={signOut}>Sign out</button>
        </div>
      </div>
    );
  }
  return <Workspace ctx={ctx} account={account} session={session} signOut={signOut} />;
}
