import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Banknote, BarChart3, CheckSquare, CreditCard, History, Languages, LayoutDashboard, LogOut, Menu, MonitorSmartphone,
  ReceiptText, Settings as SettingsIcon, Truck, X
} from "lucide-react";
import { clientError, configError, rpc, supabase } from "./lib.js";
import { I18n, makeT } from "./i18n.js";
import { Login, Mfa } from "./Auth.jsx";
import { Expenses } from "./Expenses.jsx";
import { Approvals, Audit, Dashboard, Fleet, Payments, Reports, Sessions, Settings } from "./Screens.jsx";

function SetupScreen({ title, children }) {
  return (
    <div className="setup-screen">
      <div className="setup-card">
        <img src="/logo.jpg" alt="" />
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

const storedLocale = () => {
  try {
    return localStorage.getItem("locale");
  } catch {
    return null;
  }
};

const initialLocale = () => {
  try {
    return localStorage.getItem("locale") || "en";
  } catch {
    return "en";
  }
};

export default function App() {
  const [locale, setLocale] = useState(initialLocale);
  const t = useMemo(() => makeT(locale), [locale]);
  const i18n = useMemo(() => ({ locale, t }), [locale, t]);

  const [session, setSession] = useState(null);
  const [phase, setPhase] = useState("loading"); // loading | login | mfa | context | ready | denied
  const [ctx, setCtx] = useState(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState("dashboard");
  const [openExpense, setOpenExpense] = useState(null);
  const [sessions, setSessions] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
    try {
      localStorage.setItem("locale", locale);
    } catch {
      /* private mode */
    }
  }, [locale]);

  const evaluate = useCallback(async s => {
    setSession(s);
    if (!s) return setPhase("login");
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error) {
      setError(error.message);
      return setPhase("login");
    }
    if (data.currentLevel !== "aal2") return setPhase("mfa");
    setPhase("context");
  }, []);

  const loadContext = useCallback(async () => {
    try {
      const c = await rpc("my_context");
      if (!c?.tenant) {
        setCtx(c);
        return setPhase("denied");
      }
      setCtx(c);
      if (c.profile?.locale && !storedLocale()) setLocale(c.profile.locale);
      setPhase("ready");
    } catch (e) {
      setError(e.message);
      setPhase("denied");
    }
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
    if (phase === "context") loadContext();
  }, [phase, loadContext]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page]);

  async function signOut() {
    await supabase.auth.signOut();
    setCtx(null);
    setPage("dashboard");
  }

  function switchLocale() {
    const next = locale === "ar" ? "en" : "ar";
    setLocale(next);
    if (phase === "ready") rpc("set_my_locale", { p_locale: next }).catch(() => {});
  }

  const wrap = node => <I18n.Provider value={i18n}>{node}</I18n.Provider>;

  if (configError || clientError) {
    return wrap(
      <SetupScreen title="Website configuration error">
        <p className="error">{configError || clientError}</p>
        <p>Fix the value in Vercel → Settings → Environment Variables, then redeploy the site.</p>
      </SetupScreen>
    );
  }
  if (!supabase) {
    return wrap(
      <SetupScreen title="Finish website setup">
        <p>Add your Supabase project URL and anon key to the .env file, then restart the site.</p>
      </SetupScreen>
    );
  }
  if (phase === "loading" || phase === "context") return wrap(<div className="loading">Loading workspace…</div>);
  if (phase === "login") return wrap(<Login />);
  if (phase === "mfa") return wrap(<Mfa onVerified={() => setPhase("context")} onSignOut={signOut} />);
  if (phase === "denied") {
    return wrap(
      <SetupScreen title={t("noAccess")}>
        <p className="error">{error || t("noAccessMsg")}</p>
        <button className="primary" onClick={signOut}>{t("signOut")}</button>
      </SetupScreen>
    );
  }

  const perms = new Set(ctx.permissions || []);
  const can = p => perms.has(p);
  const nav = [
    ["dashboard", t("dashboard"), LayoutDashboard, can("report.read") || can("expense.read_all")],
    ["expenses", t("expenses"), ReceiptText, can("expense.read_all") || can("expense.read_own")],
    ["approvals", t("approvals"), CheckSquare, can("expense.approve")],
    ["payments", t("payments"), CreditCard, can("payment.record")],
    ["fleet", t("fleet"), Truck, can("unit.manage") || can("vendor.manage") || can("report.read") || can("expense.read_all")],
    ["reports", t("reports"), BarChart3, can("report.read")],
    ["settings", t("settings"), SettingsIcon, can("settings.manage") || can("category.manage") || can("period.close") || can("user.manage")],
    ["audit", t("audit"), History, can("audit.read")]
  ].filter(n => n[3]);
  const current = nav.some(n => n[0] === page) ? page : nav[0]?.[0];
  const openExpenseDetail = id => {
    setOpenExpense(id);
    setPage("expenses");
  };

  const email = session?.user?.email || "";
  const go = key => {
    setPage(key);
    setMenuOpen(false);
  };

  return wrap(
    <div className={menuOpen ? "app-shell menu-open" : "app-shell"}>
      <header className="topbar">
        <button className="icon-btn" onClick={() => setMenuOpen(true)} aria-label={t("menu")}><Menu /></button>
        <div className="topbar-brand">
          <img src="/logo.jpg" alt="" />
          <span>ALSAQQAF</span>
        </div>
        <button className="icon-btn" onClick={switchLocale} aria-label={t("language")}><Languages /></button>
      </header>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <aside className="sidebar">
        <div className="brand">
          <img src="/logo.jpg" alt="" />
          <div className="brand-text">
            <b>ALSAQQAF</b>
            <small>{t("tagline")}</small>
          </div>
          <button className="icon-btn" onClick={() => setMenuOpen(false)} aria-label={t("close")}><X /></button>
        </div>
        <div className="nav-label">{t("mainMenu")}</div>
        <nav>
          {nav.map(([key, label, Icon]) => (
            <button key={key} className={current === key ? "nav active" : "nav"} onClick={() => go(key)} aria-current={current === key ? "page" : undefined}>
              <Icon />
              {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="user-card">
            <span className="avatar">{email.charAt(0) || "?"}</span>
            <div>
              <b title={email}>{email}</b>
              <small>{(ctx.roles || []).join(", ").replace(/_/g, " ")}</small>
            </div>
          </div>
          {can("fleet.read") && <a className="side-action" href="/drivers/"><Truck /> {t("driversFleet")}</a>}
          {can("payroll.read") && <a className="side-action" href="/payroll/"><Banknote /> {t("driverPayments")}</a>}
          <button className="side-action" onClick={switchLocale}><Languages /> {t("language")}</button>
          <button className="side-action" onClick={() => { setSessions(true); setMenuOpen(false); }}><MonitorSmartphone /> {t("sessions")}</button>
          <button className="side-action" onClick={signOut}><LogOut /> {t("signOut")}</button>
        </div>
      </aside>

      <main className="main">
        <div className="content">
          {current === "dashboard" && <Dashboard onOpen={go} />}
          {current === "expenses" && <Expenses ctx={ctx} can={can} openExpenseId={openExpense} onOpenHandled={() => setOpenExpense(null)} />}
          {current === "approvals" && <Approvals onOpenExpense={openExpenseDetail} />}
          {current === "payments" && <Payments />}
          {current === "fleet" && <Fleet can={can} />}
          {current === "reports" && <Reports />}
          {current === "settings" && <Settings ctx={ctx} can={can} onContextChanged={loadContext} />}
          {current === "audit" && <Audit />}
          <footer>{t("company")} · {t("tagline")}</footer>
        </div>
      </main>
      {sessions && <Sessions onClose={() => setSessions(false)} />}
    </div>
  );
}
