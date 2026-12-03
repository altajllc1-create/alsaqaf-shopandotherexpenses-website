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

/** Setup link: choose a password, then sign in. Payments need no authenticator (ADR 0019). */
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
      <h1>{who ? `Welcome, ${who.name}` : "Welcome"}</h1>
      <p>Choose a password only you know.</p>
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
      <button className="btn primary full" disabled={busy || !who}>{busy ? "Saving…" : "Save and sign in"}</button>
    </Card>
  );
}
