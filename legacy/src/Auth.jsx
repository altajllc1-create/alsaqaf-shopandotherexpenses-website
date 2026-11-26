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

/**
 * Second factor (ADR 0015). If the user has a verified TOTP factor, ask for a code; otherwise enrol one
 * (QR code) and verify it. On success the session is upgraded to aal2 and onVerified() runs.
 */
export function Mfa({ onVerified, onSignOut }) {
  const { t } = useI18n();
  const [factorId, setFactorId] = useState(null);
  const [enroll, setEnroll] = useState(null); // { qr, secret }
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) return setError(error.message);
      const verified = (data.totp || []).find(f => f.status === "verified");
      if (verified) return setFactorId(verified.id);
      // Remove half-finished enrolments, then start a fresh one.
      for (const f of data.all || []) {
        if (f.factor_type === "totp" && f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const res = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` });
      if (res.error) return setError(res.error.message);
      setFactorId(res.data.id);
      setEnroll({ qr: res.data.totp.qr_code, secret: res.data.totp.secret });
    })();
  }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    if (error) {
      setError(error.message);
      setBusy(false);
      return;
    }
    // The upgraded token passes through the access-token hook, which adds the company claim.
    await supabase.auth.refreshSession();
    setBusy(false);
    onVerified();
  }

  return (
    <Card onSubmit={submit}>
      <div className="eyebrow">{t("workspace")}</div>
      <h1>{enroll ? t("mfaEnrollTitle") : t("mfaTitle")}</h1>
      <p>{enroll ? t("mfaEnrollSub") : t("mfaSub")}</p>
      {enroll && (
        <div className="mfa-enroll">
          <img src={enroll.qr} alt="QR code" />
          <p>
            {t("mfaSecret")} <code>{enroll.secret}</code>
          </p>
        </div>
      )}
      <label>
        {t("code")}
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          value={code}
          onChange={e => setCode(e.target.value.replace(/\D/g, ""))}
          required
          autoFocus
        />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="primary full" disabled={busy || !factorId}>
        {t("verify")}
      </button>
      <button type="button" className="link-button" onClick={onSignOut}>
        {t("signOut")}
      </button>
    </Card>
  );
}
