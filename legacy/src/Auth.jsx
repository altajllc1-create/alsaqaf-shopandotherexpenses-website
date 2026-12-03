import React, { useEffect, useState } from "react";
import { supabase } from "./lib.js";
import { useI18n } from "./i18n.js";

function Card({ children, onSubmit }) {
  const { t } = useI18n();
  return (
    <div className="login-wrap">
      <aside className="login-aside">
        <div className="brand">
          <img src="/logo.jpg" alt="" />
          <div className="brand-text">
            <b>ALSAQQAF</b>
            <small>{t("tagline")}</small>
          </div>
        </div>
        <blockquote>
          {t("loginQuote")}
          <span>{t("loginQuoteSub")}</span>
        </blockquote>
        <small>{t("company")}</small>
      </aside>
      <main className="login-main">
        <form className="login-card" onSubmit={onSubmit}>
          {children}
        </form>
      </main>
    </div>
  );
}

export function Login() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setError(error.message);
    setBusy(false);
  }

  return (
    <Card onSubmit={submit}>
      <div className="eyebrow">{t("workspace")}</div>
      <h1>{t("loginTitle")}</h1>
      <p>{t("loginSub")}</p>
      <label>
        {t("email")}
        <input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" />
      </label>
      <label>
        {t("password")}
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="primary full" disabled={busy}>
        {busy ? t("signingIn") : t("signIn")}
      </button>
    </Card>
  );
}
