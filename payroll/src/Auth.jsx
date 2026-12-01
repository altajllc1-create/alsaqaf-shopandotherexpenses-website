import React, { useEffect, useState } from "react";
import { loginEmail, supabase, usersApi } from "./lib.js";

function Card({ children, onSubmit }) {
  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={onSubmit}>
        <div className="login-brand">
          <img src={`${import.meta.env.BASE_URL}logo.jpg`} alt="" />
          <div>
            <b>ALSAQQAF LOGISTICS</b>
            <small>Driver Payments</small>
          </div>
        </div>
        {children}
      </form>
    </div>
  );
}

export function Login() {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.signInWithPassword({ email: loginEmail(login), password });
    if (error) {
      setError(error.code === "invalid_credentials" ? "That user ID or password isn't right."
        : error.code === "user_banned" ? "This account is turned off. Ask your administrator." : error.message);
    }
    setBusy(false);
  }

  return (
    <Card onSubmit={submit}>
      <h1>Sign in</h1>
      <p>Use your own user ID. If you already sign in to the expenses website, use that email.</p>
      <label>User ID or email
        <input value={login} onChange={e => setLogin(e.target.value)} required autoComplete="username" autoCapitalize="none" spellCheck={false} />
      </label>
      <label>Password
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" />
      </label>
      {error && <div className="error">{error}</div>}
      <button className="btn primary full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </Card>
  );
}

/** Setup link, step 1: choose a password. Signing in then leads straight to the QR code (Mfa below). */
export function Invite({ token, onDone }) {
  const [who, setWho] = useState(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [bad, setBad] = useState(false);

  useEffect(() => {
    usersApi("invite", { token }).then(setWho).catch(e => {
      setError(e.message);
      setBad(true);
    });
  }, [token]);

  async function submit(e) {
    e.preventDefault();
    if (password !== again) return setError("The two passwords don't match.");
    setBusy(true);
    setError("");
    try {
      const { email } = await usersApi("accept", { token, password });
      await supabase.auth.signOut({ scope: "local" }); // someone else may be signed in on this device
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      onDone();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  if (bad) {
    return (
      <Card onSubmit={e => { e.preventDefault(); onDone(); }}>
        <h1>Setup link</h1>
        <div className="error" role="alert">{error}</div>
        <button className="btn primary full">Go to sign in</button>
      </Card>
    );
  }
  return (
    <Card onSubmit={submit}>
      <span className="step">Step 1 of 2</span>
      <h1>{who ? `Welcome, ${who.name}` : "Welcome"}</h1>
      <p>Choose a password only you know. Next you'll connect your own authenticator app.</p>
      <label>Your user ID
        <input value={who?.login || ""} readOnly autoComplete="username" />
        <small className="hint">Write this down. You'll use it to sign in.</small>
      </label>
      <label>Password
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={12} autoComplete="new-password" />
        <small className="hint">At least 12 characters. A few random words work well.</small>
      </label>
      <label>Password again
        <input type="password" value={again} onChange={e => setAgain(e.target.value)} required autoComplete="new-password" />
      </label>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn primary full" disabled={busy || !who}>{busy ? "Saving…" : "Continue"}</button>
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
      const res = await supabase.auth.mfa.enroll({ factorType: "totp", issuer: "ALSAQQAF Payments", friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` });
      if (res.error) return setError(res.error.message);
      setFactorId(res.data.id);
      setEnroll({ qr: res.data.totp.qr_code, uri: res.data.totp.uri }); // the secret itself is never shown
    })();
  }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    if (error) {
      setError(error.code === "mfa_verification_failed" ? "That code isn't right. Wait for the next code and try again." : error.message);
      setCode("");
      setBusy(false);
      return;
    }
    await supabase.auth.refreshSession();
    setBusy(false);
    onVerified();
  }

  return (
    <Card onSubmit={submit}>
      <h1>{enroll ? "Set up your authenticator" : "Two-step login"}</h1>
      <p>{enroll ? "Scan this QR code with Google Authenticator, Microsoft Authenticator or Authy on your own phone, then enter the 6-digit code. The QR code is only for you, so don't share it." : "Enter the 6-digit code from your authenticator app."}</p>
      {enroll && (
        <div className="mfa-enroll">
          <img src={enroll.qr} alt="QR code" />
          <small>On your phone right now? <a href={enroll.uri}>Open in your authenticator app</a></small>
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
