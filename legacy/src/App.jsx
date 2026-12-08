import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, Banknote, HandCoins, Languages, LayoutDashboard, LogOut, Menu, Plus, ReceiptText, Store, Truck, Users as UsersIcon, X } from "lucide-react";
import { clientError, configError, db, rows, rpc, supabase } from "./lib.js";
import { I18n, makeT } from "./i18n.js";
import { AppCtx } from "./appContext.js";
import { ToastProvider } from "./ui.jsx";
import { Login } from "./Auth.jsx";
import { Dashboard } from "./Dashboard.jsx";
import { ExpensesPage } from "./Expenses.jsx";
import { ExpenseForm } from "./ExpenseForm.jsx";
import { ExpenseDetail } from "./ExpenseDetail.jsx";
import { TruckDetail, TrucksPage } from "./Trucks.jsx";
import { ShopDetail, ShopsPage } from "./Shops.jsx";
import { PaymentsPage } from "./Payments.jsx";
import { ReportsPage } from "./Reports.jsx";
import { UsersPage } from "./Users.jsx";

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

/** "#/trucks/abc?period=month" → { path: "trucks/abc", params } */
function readHash() {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  return { path: path || "dashboard", params: new URLSearchParams(query || "") };
}

export default function App() {
  const [locale, setLocale] = useState(() => storedLocale() || "en");
  const t = useMemo(() => makeT(locale), [locale]);
  const i18n = useMemo(() => ({ locale, t }), [locale, t]);

  const [session, setSession] = useState(null);
  const [phase, setPhase] = useState("loading"); // loading | login | context | ready | denied
  const [ctx, setCtx] = useState(null);
  const [error, setError] = useState("");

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
    setPhase(s ? "context" : "login"); // password only, no authenticator code (ADR 0020)
  }, []);

  const loadContext = useCallback(async () => {
    try {
      const c = await rpc("my_context");
      setCtx(c);
      if (!c?.tenant) return setPhase("denied");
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
      if (event === "SIGNED_IN" || event === "SIGNED_OUT") evaluate(s);
    });
    return () => sub.subscription.unsubscribe();
  }, [evaluate]);

  useEffect(() => {
    if (phase === "context") loadContext();
  }, [phase, loadContext]);

  async function signOut() {
    await supabase.auth.signOut();
    setCtx(null);
    window.location.hash = "";
  }

  function switchLocale() {
    const next = locale === "ar" ? "en" : "ar";
    setLocale(next);
    if (phase === "ready") rpc("set_my_locale", { p_locale: next }).catch(() => {});
  }

  const wrap = node => <I18n.Provider value={i18n}><ToastProvider>{node}</ToastProvider></I18n.Provider>;

  if (configError || clientError) {
    return wrap(
      <SetupScreen title="Website configuration error">
        <p className="error-note">{configError || clientError}</p>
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
  if (phase === "loading" || phase === "context") return wrap(<div className="loading-screen"><img src="/logo.jpg" alt="" /><span>{t("loading")}</span></div>);
  if (phase === "login") return wrap(<Login onLanguage={switchLocale} />);
  if (phase === "denied") {
    return wrap(
      <SetupScreen title={t("noAccess")}>
        <p className="error-note">{error || t("noAccessMsg")}</p>
        <button className="btn primary" onClick={signOut}>{t("signOut")}</button>
      </SetupScreen>
    );
  }
  return wrap(<Shell ctx={ctx} email={session?.user?.email || ""} signOut={signOut} switchLocale={switchLocale} />);
}

function Shell({ ctx, email, signOut, switchLocale }) {
  const i18n = React.useContext(I18n);
  const { t } = i18n;
  const perms = useMemo(() => new Set(ctx.permissions || []), [ctx]);
  const can = useCallback(p => perms.has(p), [perms]);

  const [route, setRoute] = useState(readHash);
  const [menuOpen, setMenuOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [form, setForm] = useState(null); // { row, prefill }
  const [detail, setDetail] = useState(null); // expense id
  const [ref, setRef] = useState({ units: [], vendors: [], categories: [], loaded: false });

  useEffect(() => {
    const onHash = () => {
      setRoute(readHash());
      setMenuOpen(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // trucks, shops and categories for every form and filter; reloaded after any change
  useEffect(() => {
    let live = true;
    Promise.all([
      rows(db("expense_category").select("id,key,group,name_en,name_ar,is_active,expense_account_id").order("group").order("name_en")),
      rows(db("unit").select("id,unit_number,status").is("deleted_at", null).order("unit_number")),
      rows(db("vendor").select("id,name,phone,email,address,notes,payment_terms_days,is_active").is("deleted_at", null).order("name"))
    ]).then(([categories, units, vendors]) => live && setRef({ categories, units, vendors, loaded: true }))
      .catch(() => live && setRef(r => ({ ...r, loaded: true })));
    return () => { live = false; };
  }, [version]);

  const go = useCallback((path, params) => {
    const q = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString() : "";
    window.location.hash = `#/${path}${q ? `?${q}` : ""}`;
  }, []);
  const changed = useCallback(() => setVersion(v => v + 1), []);
  const addExpense = useCallback(prefill => setForm({ row: null, prefill }), []);
  const editExpense = useCallback(row => setForm({ row, prefill: null }), []);
  const openExpense = useCallback(id => setDetail(id), []);

  // press N anywhere (outside a text field) to add an expense
  useEffect(() => {
    const onKey = e => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (e.key.toLowerCase() !== "n" || e.ctrlKey || e.metaKey || e.altKey || ["input", "textarea", "select"].includes(tag) || e.target.isContentEditable) return;
      if (form || detail || !can("expense.create")) return;
      e.preventDefault();
      addExpense();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [form, detail, can, addExpense]);

  const app = useMemo(() => ({ ctx, can, ref, version, changed, go, addExpense, editExpense, openExpense }),
    [ctx, can, ref, version, changed, go, addExpense, editExpense, openExpense]);

  const nav = [
    ["dashboard", t("dashboard"), LayoutDashboard, true],
    ["expenses", t("expenses"), ReceiptText, can("expense.read_all") || can("expense.read_own")],
    ["trucks", t("trucks"), Truck, can("expense.read_all")],
    ["payments", t("paymentsNav"), HandCoins, can("expense.read_all") || can("payment.record")],
    ["shops", t("shops"), Store, can("expense.read_all")],
    ["reports", t("reports"), BarChart3, can("expense.read_all")],
    ["users", t("usersTab"), UsersIcon, can("user.manage")]
  ].filter(n => n[3]);
  const [section, sub] = route.path.split("/");
  const current = nav.some(n => n[0] === section) ? section : "dashboard";

  let page;
  if (current === "expenses") page = <ExpensesPage params={route.params} />;
  else if (current === "trucks" && sub) page = <TruckDetail id={sub} />;
  else if (current === "trucks") page = <TrucksPage />;
  else if (current === "payments") page = <PaymentsPage params={route.params} />;
  else if (current === "shops" && sub) page = <ShopDetail id={sub} />;
  else if (current === "shops") page = <ShopsPage />;
  else if (current === "reports") page = <ReportsPage />;
  else if (current === "users") page = <UsersPage />;
  else page = <Dashboard />;

  const roles = (ctx.roles || []).join(", ").replace(/_/g, " ");

  return (
    <AppCtx.Provider value={app}>
      <div className={menuOpen ? "shell menu-open" : "shell"}>
        <aside className="sidebar">
          <div className="brand">
            <img src="/logo.jpg" alt="" />
            <div>
              <b>ALSAQQAF</b>
              <small>{t("appName")}</small>
            </div>
            <button className="icon-btn close-menu" onClick={() => setMenuOpen(false)} aria-label={t("close")}><X size={20} /></button>
          </div>
          <nav>
            {nav.map(([key, label, Icon]) => (
              <a key={key} href={`#/${key}`} className={current === key ? "nav active" : "nav"} aria-current={current === key ? "page" : undefined}>
                <Icon size={19} /> {label}
              </a>
            ))}
          </nav>
          <div className="side-bottom">
            {(can("fleet.read") || can("payroll.read")) && <div className="side-label">{t("otherSites")}</div>}
            {can("fleet.read") && <a className="side-link" href="/drivers/"><Truck size={16} /> {t("driversFleet")}</a>}
            {can("payroll.read") && <a className="side-link" href="/payroll/"><Banknote size={16} /> {t("driverPayments")}</a>}
            <div className="user-row">
              <span className="avatar">{email.charAt(0).toUpperCase() || "?"}</span>
              <div>
                <b title={email}>{email}</b>
                <small>{roles}</small>
              </div>
            </div>
            <div className="side-actions">
              <button className="side-link" onClick={switchLocale}><Languages size={16} /> {t("language")}</button>
              <button className="side-link" onClick={signOut}><LogOut size={16} /> {t("signOut")}</button>
            </div>
          </div>
        </aside>
        <div className="scrim" onClick={() => setMenuOpen(false)} />

        <header className="topbar">
          <button className="icon-btn" onClick={() => setMenuOpen(true)} aria-label={t("menu")}><Menu size={22} /></button>
          <span className="topbar-title">{t("appName")}</span>
          {can("expense.create") ? <button className="btn primary small" onClick={() => addExpense()}><Plus size={16} /> {t("add")}</button> : <span />}
        </header>

        <main className="main">
          <div className="content">{page}</div>
        </main>


        {detail && <ExpenseDetail id={detail} onClose={() => setDetail(null)} />}
        {form && ref.loaded && (
          <ExpenseForm row={form.row} prefill={form.prefill} onClose={() => setForm(null)} onSaved={() => changed()} />
        )}
      </div>
    </AppCtx.Provider>
  );
}
