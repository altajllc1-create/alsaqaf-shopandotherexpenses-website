import React, { useState } from "react";
import { Languages, Lock } from "lucide-react";
import { supabase } from "./lib.js";
import { useI18n } from "./i18n.js";

export function Login({ onLanguage }) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) setError(/invalid login/i.test(error.message) ? t("badLogin") : /fetch/i.test(error.message) ? t("err_network") : error.message);
    setBusy(false);
  }

  return (
    <div className="login">
      <div className="login-brand">
        <img src="/logo.jpg" alt="" />
        <div>
          <b>{t("company")}</b>
          <small>{t("appName")}</small>
        </div>
      </div>
      <form className="login-card" onSubmit={submit}>
        <span className="login-icon"><Lock size={20} /></span>
        <h1>{t("loginTitle")}</h1>
        <p>{t("loginSub")}</p>
        <label className="field">
          <span className="field-label">{t("email")}</span>
          <input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" autoFocus />
        </label>
        <label className="field">
          <span className="field-label">{t("password")}</span>
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" />
        </label>
        {error && <div className="error-note" role="alert">{error}</div>}
        <button className="btn primary full big" disabled={busy}>{busy ? t("signingIn") : t("signIn")}</button>
      </form>
      <button className="text-btn login-lang" onClick={onLanguage}><Languages size={15} /> {t("language")}</button>
    </div>
  );
}
