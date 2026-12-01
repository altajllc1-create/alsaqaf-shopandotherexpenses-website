// Payroll user management: the few steps that need Supabase Auth's admin API (creating and deleting logins,
// setting a first password from a one-time link, removing a lost authenticator). Every rule about who may do
// what lives in the database (pay.user_*) and runs with the caller's own token, so the database sees the real
// person and requires an authenticator-verified session. The database is asked BEFORE any Auth admin step.
//
// verify_jwt is off in config.toml because opening a setup link happens before signing in; only the two link
// actions use the service role in the database. See ADR 0018.
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DOMAIN = "users.alsaqqaf.invalid"; // reserved: can never receive mail (same in payroll/src/lib.js)
const LINK_HOURS = 72;
const MIN_PASSWORD = 12;

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(URL_, SERVICE, opts);

const cors = {
  "Access-Control-Allow-Origin": "*", // no cookies are used; access depends on the Authorization header
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

class Refused extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Db = <T = unknown>(fn: string, args: Record<string, unknown>) => Promise<T>;
// deno-lint-ignore no-explicit-any
const database = (client: any): Db => async (fn, args) => {
  const { data, error } = await client.schema("pay").rpc(fn, args);
  if (error) {
    if (/^PGRST30/.test(error.code)) throw new Refused("Your session has ended. Sign in again.", 401);
    if (/^missing permission|^permission denied/.test(error.message)) throw new Refused("You don't have permission to manage users.", 403);
    // Messages raised on purpose by the pay.user_* functions are safe to show.
    if (["22023", "42501", "P0002", "23505"].includes(error.code)) throw new Refused(error.message, error.code === "42501" ? 403 : 400);
    throw error;
  }
  return data;
};

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const random = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const text = (v: unknown) => (typeof v === "string" ? v : "");

async function newLink() {
  const token = random(32);
  return { token, hash: await sha256(token), expires: new Date(Date.now() + LINK_HOURS * 3600_000).toISOString() };
}

async function removeFactors(userId: string) {
  const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
  if (error) throw error;
  for (const f of data.factors) {
    const { error } = await admin.auth.admin.mfa.deleteFactor({ userId, id: f.id });
    if (error) throw error;
  }
}

const must = ({ error }: { error: unknown }) => {
  if (error) throw error;
};

async function handle(req: Request) {
  const body = await req.json().catch(() => ({}));
  const action = text(body.action);

  // ---- from a setup link, before signing in
  const link_db = database(admin);
  if (action === "invite") {
    const hash = await sha256(text(body.token));
    const found = await link_db<{ name: string; login: string } | null>("invite_lookup", { p_hash: hash });
    if (!found) throw new Refused("This setup link has expired or was already used. Ask your administrator for a new one.");
    return { name: found.name, login: found.login };
  }
  if (action === "accept") {
    const password = text(body.password);
    if (password.length < MIN_PASSWORD) throw new Refused(`Use at least ${MIN_PASSWORD} characters for the password.`);
    if (new TextEncoder().encode(password).length > 72) throw new Refused("That password is too long (72 characters at most).");
    const hash = await sha256(text(body.token));
    const found = await link_db<{ login: string; email: string } | null>("invite_lookup", { p_hash: hash });
    if (found && password.toLowerCase().includes(found.login.toLowerCase())) throw new Refused("The password can't contain your user ID.");
    const userId = found ? await link_db<string | null>("invite_consume", { p_hash: hash }) : null;
    if (!found || !userId) throw new Refused("This setup link has expired or was already used. Ask your administrator for a new one.");
    try {
      await removeFactors(userId); // whoever holds this link sets up their own authenticator from scratch
      const { error } = await admin.auth.admin.updateUserById(userId, { password });
      if (error) throw error.code === "weak_password" ? new Refused(error.message) : error;
      await link_db("invite_finish", { p_user: userId });
    } catch (e) {
      await link_db("invite_restore", { p_user: userId, p_hash: hash });
      throw e;
    }
    return { email: found.email };
  }

  // ---- administrators, as themselves
  const db = database(createClient(URL_, ANON, { ...opts, global: { headers: { Authorization: req.headers.get("Authorization") || "" } } }));
  const user = text(body.user_id);
  const perms = Array.isArray(body.permissions) ? body.permissions.map(String) : null;

  if (action === "create") {
    const username = text(body.username).trim().toLowerCase();
    const common = { p_username: username, p_name: text(body.name), p_level: text(body.level), p_permissions: perms };
    await db("user_check_create", common);
    const link = await newLink();
    const { data, error } = await admin.auth.admin.createUser({
      email: `${username}@${DOMAIN}`,
      password: random(32), // unknown to everyone; replaced when the link is used
      email_confirm: true
    });
    if (error) throw error.code === "email_exists" ? new Refused("That user ID is already taken.") : error;
    try {
      await db("user_register", { ...common, p_user: data.user.id, p_email: text(body.email), p_invite_hash: link.hash, p_expires: link.expires });
    } catch (e) {
      await admin.auth.admin.deleteUser(data.user.id);
      throw e;
    }
    return { user_id: data.user.id, token: link.token, expires_at: link.expires };
  }
  if (action === "update") {
    await db("user_update", { p_user: user, p_name: text(body.name), p_email: text(body.email), p_level: text(body.level), p_permissions: perms });
    return { ok: true };
  }
  if (action === "disable" || action === "enable") {
    const enabled = action === "enable";
    await db("user_set_enabled", { p_user: user, p_enabled: enabled });
    must(await admin.auth.admin.updateUserById(user, { ban_duration: enabled ? "none" : "876000h" }));
    return { ok: true };
  }
  if (action === "link" || action === "reset") {
    const link = await newLink();
    const reset = action === "reset";
    await db("user_new_link", { p_user: user, p_reset: reset, p_invite_hash: link.hash, p_expires: link.expires });
    if (reset) {
      await removeFactors(user);
      must(await admin.auth.admin.updateUserById(user, { password: random(32) }));
    }
    return { token: link.token, expires_at: link.expires };
  }
  if (action === "remove") {
    await db("user_remove", { p_user: user });
    must(await admin.auth.admin.deleteUser(user)); // also deletes their password, authenticator and sessions
    return { ok: true };
  }
  throw new Refused("Unknown action.");
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  try {
    return json(await handle(req));
  } catch (e) {
    if (e instanceof Refused) return json({ error: e.message }, e.status);
    console.error("payroll-users failed:", (e as { code?: string })?.code ?? "", (e as Error)?.message ?? e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
