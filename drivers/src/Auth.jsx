import React, { useEffect, useState } from "react";
import { supabase } from "./lib.js";

function Card({ children, onSubmit }) {
  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={onSubmit}>
        <div className="login-brand">
          <img src={`${import.meta.env.BASE_URL}logo.jpg`} alt="" />
          <div>
            <b>ALSAQQAF LOGISTICS</b>
            <small>Drivers & Fleet</small>
          </div>
        </div>
        {children}
      </form>
    </div>
  );
}

export function Login() {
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
      <h1>Sign in</h1>
      <p>Use the same account as the expenses website.</p>
      <label>Email address
        <input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" />
      </label>
      <label>Password
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="btn primary full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </Card>
  );
}

/** Second factor: ask for the authenticator code, or enrol one (QR code) the first time. */
export function Mfa({ onVerified, onSignOut }) {
  const [factorId, setFactorId] = useState(null);
  const [enroll, setEnroll] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) return setError(error.message);
      const verified = (data.totp || []).find(f => f.status === "verified");
      if (verified) return setFactorId(verified.id);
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
    await supabase.auth.refreshSession();
    setBusy(false);
    onVerified();
  }

  return (
    <Card onSubmit={submit}>
      <h1>{enroll ? "Set up two-step login" : "Two-step login"}</h1>
      <p>{enroll ? "Scan this QR code with your authenticator app, then enter the 6-digit code." : "Enter the 6-digit code from your authenticator app."}</p>
      {enroll && (
        <div className="mfa-enroll">
          <img src={enroll.qr} alt="QR code" />
          <small>Can't scan? Enter this key: <code>{enroll.secret}</code></small>
        </div>
      )}
      <label>6-digit code
        <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code}
          onChange={e => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="btn primary full" disabled={busy || !factorId}>Verify</button>
      <button type="button" className="link-button" onClick={onSignOut}>Sign out</button>
    </Card>
  );
}
