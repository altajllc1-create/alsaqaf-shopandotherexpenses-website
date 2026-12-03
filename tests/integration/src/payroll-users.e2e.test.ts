/**
 * Payroll users, end to end against a running LOCAL Supabase stack (Auth, REST and the payroll-users Edge
 * Function): registration from a one-time link, separate authenticators, permissions, reset and removal.
 *
 * Run with TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY and TEST_SUPABASE_SERVICE_KEY set (see `supabase status -o env`); skipped otherwise.
 */
import { createHmac } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectionString } from "./db.js";

const URL_ = process.env.TEST_SUPABASE_URL ?? "";
const ANON = process.env.TEST_SUPABASE_ANON_KEY ?? "";
if (URL_ && !/^http:\/\/(127\.0\.0\.1|localhost):/.test(URL_)) throw new Error("TEST_SUPABASE_URL must be local");

const SHARED = "company@alsaqaf.test";
const PW = "correct horse battery";
interface Res { status: number; body: any }
interface Session { token: string; refresh: string }
interface Person { id: string; username: string; secret: string; s: Session }

async function call(path: string, o: { method?: string | undefined; token?: string | undefined; body?: unknown; schema?: string; prefer?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { apikey: ANON, Authorization: `Bearer ${o.token ?? ANON}`, "Content-Type": "application/json" };
  if (o.schema) { headers["Accept-Profile"] = o.schema; headers["Content-Profile"] = o.schema; }
  if (o.prefer) headers.Prefer = o.prefer;
  const r = await fetch(URL_ + path, { method: o.method ?? (o.body === undefined ? "GET" : "POST"), headers, body: o.body === undefined ? null : JSON.stringify(o.body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}
const auth = (path: string, body?: unknown, token?: string, method?: string) => call(`/auth/v1${path}`, { body, token, method });
const users = (action: string, args: object = {}, token?: string) => call("/functions/v1/payroll-users", { body: { action, ...args }, token });
const rpc = (fn: string, args: object, token: string, schema = "pay") => call(`/rest/v1/rpc/${fn}`, { body: args, token, schema });
const rows = (q: string, token: string, schema = "pay") => call(`/rest/v1/${q}`, { token, schema });
const patch = (q: string, body: object, token: string) => call(`/rest/v1/${q}`, { method: "PATCH", body, token, schema: "pay", prefer: "return=representation" });
const mail = (u: string) => `${u}@users.alsaqqaf.invalid`;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

function totp(secret: string, offset = 0): string {
  const bits = [...secret].map(c => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map(b => parseInt(b, 2)));
  const t = Buffer.alloc(8);
  t.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac("sha1", key).update(t).digest();
  return String((h.readUInt32BE(h[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
const login = (email: string, password: string) => auth("/token?grant_type=password", { email, password });
async function enroll(token: string) {
  const r = await auth("/factors", { factor_type: "totp", friendly_name: "Phone" }, token);
  expect(r.status).toBe(200);
  return { id: r.body.id as string, secret: r.body.totp.secret as string };
}
async function verify(token: string, factor: string, code: string): Promise<Res> {
  const c = await auth(`/factors/${factor}/challenge`, {}, token);
  return auth(`/factors/${factor}/verify`, { challenge_id: c.body.id, code }, token);
}
async function signIn(email: string, password: string, secret: string): Promise<Session> {
  const l = await login(email, password);
  expect(l.status).toBe(200);
  const u = await auth("/user", undefined, l.body.access_token);
  const f = u.body.factors.find((x: any) => x.status === "verified");
  const v = await verify(l.body.access_token, f.id, totp(secret));
  expect(v.status).toBe(200);
  return { token: v.body.access_token, refresh: v.body.refresh_token };
}
async function register(admin: string, username: string, level: string, permissions?: string[]): Promise<Person> {
  const c = await users("create", { username, name: `Test ${username}`, email: SHARED, level, permissions }, admin);
  expect(c.body).toMatchObject({ user_id: expect.any(String), token: expect.stringMatching(/^[0-9a-f]{64}$/) });
  return { id: c.body.user_id, username, ...(await setUp(c.body.token, mail(username))) };
}
async function setUp(link: string, email: string) {
  const a = await users("accept", { token: link, password: PW });
  expect(a).toMatchObject({ status: 200, body: { email } });
  const l = await login(email, PW);
  const f = await enroll(l.body.access_token);
  const v = await verify(l.body.access_token, f.id, totp(f.secret));
  expect(v.status).toBe(200);
  return { secret: f.secret, s: { token: v.body.access_token, refresh: v.body.refresh_token } };
}

const iso = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

describe.skipIf(!URL_)("payroll users (end to end)", () => {
  let db: pg.Client;
  let owner: string;
  let ownerId: string;
  let admin: Person, manager: Person, viewer: Person;
  let line: string, oldLine: string, company: string;

  beforeAll(async () => {
    db = new pg.Client({ connectionString: connectionString() });
    await db.connect();
    await db.query("DELETE FROM auth.users WHERE email LIKE '%@users.alsaqqaf.invalid'");
    await db.query("UPDATE pay.user_account SET status = 'removed', invite_hash = null WHERE username IS NOT NULL");
    await db.query("DELETE FROM auth.mfa_factors WHERE user_id = (SELECT id FROM auth.users WHERE email = 'owner@alsaqaf.test')");
    const l = await login("owner@alsaqaf.test", "local-dev-password-1");
    ownerId = l.body.user.id;
    const f = await enroll(l.body.access_token);
    owner = (await verify(l.body.access_token, f.id, totp(f.secret))).body.access_token;

    company = (await rows("company?select=id&limit=1", owner)).body[0].id;
    if (!(await rows("driver?select=id", owner)).body.length) {
      await call("/rest/v1/driver", { body: { company_id: company, name: "Sam Driver", truck_number: "101" }, token: owner, schema: "pay" });
    }
    const now = (await rpc("open_week", { p_start: iso(-2) }, owner)).body;
    const old = (await rpc("open_week", { p_start: iso(-40) }, owner)).body;
    line = (await rows(`line?select=id&week_id=eq.${now}&limit=1`, owner)).body[0].id;
    oldLine = (await rows(`line?select=id&week_id=eq.${old}&limit=1`, owner)).body[0].id;
    await patch(`line?id=eq.${line}`, { load_pay: 1000, fuel: null, paid_amount: null, status: "not_paid", notes: null }, owner);
  }, 60000);
  afterAll(() => db?.end());

  it("registers several people behind one email, each with their own login and authenticator secret", async () => {
    admin = await register(owner, "e2e.admin", "administrator");
    manager = await register(owner, "e2e.manager", "manager");
    viewer = await register(owner, "e2e.viewer", "viewer");
    expect(new Set([admin, manager, viewer].map(p => p.secret)).size).toBe(3);
    expect(new Set([admin, manager, viewer].map(p => p.id)).size).toBe(3);
    for (const p of [admin, manager, viewer]) {
      expect((await rpc("my_account", {}, p.s.token)).body).toMatchObject({ username: p.username });
    }
    const list = (await rpc("list_users", {}, owner)).body as any[];
    const mine = list.filter(u => u.username?.startsWith("e2e."));
    expect(mine).toHaveLength(3);
    for (const u of mine) {
      expect(u).toMatchObject({ email: SHARED, authenticator: true, status: "active" });
      expect(u.last_login_at).toBeTruthy();
    }
    for (const p of [admin, manager, viewer]) expect(JSON.stringify(list)).not.toContain(p.secret);
    expect(JSON.stringify(list)).not.toMatch(/invite_hash|secret|password/i);
    const taken = await users("create", { username: "E2E.Viewer", name: "X", email: SHARED, level: "viewer" }, owner);
    expect(taken).toMatchObject({ status: 400, body: { error: "That user ID is already taken." } });
  }, 30000);

  it("accepts a setup link once, and a rejected password doesn't burn it", async () => {
    const c = await users("create", { username: "e2e.link", name: "Link", email: SHARED, level: "viewer" }, owner);
    const link = c.body.token;
    expect((await rpc("list_users", {}, owner)).body.find((u: any) => u.username === "e2e.link")).toMatchObject({ status: "invited", authenticator: false });
    expect((await users("invite", { token: link })).body).toEqual({ name: "Link", login: "e2e.link" });
    expect((await users("accept", { token: link, password: "short" })).status).toBe(400);
    expect((await users("accept", { token: "0".repeat(64), password: PW })).status).toBe(400);
    expect((await users("accept", { token: link, password: PW })).status).toBe(200);
    expect((await users("accept", { token: link, password: `${PW}2` })).status).toBe(400);
    expect((await users("invite", { token: link })).status).toBe(400);
    expect((await rpc("list_users", {}, owner)).body.find((u: any) => u.username === "e2e.link")).toMatchObject({ status: "needs_authenticator" });
    const stored = await db.query("SELECT count(*)::int n FROM pay.user_account WHERE invite_hash = $1", [link]);
    expect(stored.rows[0].n).toBe(0);
    await users("remove", { user_id: c.body.user_id }, owner);

    const e = await users("create", { username: "e2e.late", name: "Late", email: SHARED, level: "viewer" }, owner);
    await db.query("UPDATE pay.user_account SET invite_expires_at = now() - interval '1 minute' WHERE user_id = $1", [e.body.user_id]);
    expect((await users("accept", { token: e.body.token, password: PW })).status).toBe(400);
    const again = await users("link", { user_id: e.body.user_id }, owner);
    expect((await users("accept", { token: again.body.token, password: PW })).status).toBe(200);
    await users("remove", { user_id: e.body.user_id }, owner);
  }, 30000);

  it("every website takes a password alone (ADRs 0019, 0020)", async () => {
    const t = (await login(mail("e2e.admin"), PW)).body.access_token;
    expect((await rows("line?select=id", t)).body.length).toBeGreaterThan(0);
    expect((await rpc("my_account", {}, t)).body).toMatchObject({ username: "e2e.admin" });
    expect((await rpc("my_context", {}, t)).body).toMatchObject({ tenant: { id: expect.any(String) } });
    const o = (await login("owner@alsaqaf.test", "local-dev-password-1")).body.access_token;
    expect((await rpc("my_context", {}, o, "api")).body).toMatchObject({ tenant: { id: expect.any(String) } });
    expect((await rpc("my_context", {}, owner, "api")).body).toMatchObject({ tenant: { id: expect.any(String) } });
    expect((await rows("driver_list?select=id", o, "fleet")).body).toEqual((await rows("driver_list?select=id", owner, "fleet")).body);
    expect((await rows("fleet_driver?select=id", o)).body).toEqual((await rows("fleet_driver?select=id", owner)).body);
    expect(Object.keys((await rows("fleet_driver?limit=1", owner)).body[0] ?? { id: 1, name: 1, unit_number: 1, active: 1 }).sort()).toEqual(["active", "id", "name", "unit_number"]);
    expect((await login(mail("e2e.admin"), "wrong password 123")).status).toBe(400);
  }, 30000);

  it("Manager: edits payments and notes, and nothing else", async () => {
    const t = manager.s.token;
    expect((await patch(`line?id=eq.${line}`, { fuel: 120.5, paid_amount: 300, status: "partial" }, t)).body[0]).toMatchObject({ fuel: 120.5, load_pay: 1000 });
    expect((await patch(`line?id=eq.${line}`, { notes: "call back" }, t)).body[0].notes).toBe("call back");
    expect((await rows(`line?id=eq.${oldLine}`, t)).body).toHaveLength(1);
    expect((await patch(`line?id=eq.${oldLine}`, { fuel: 1 }, t)).status).toBe(403);
    expect((await patch(`line?id=eq.${line}`, { pct: 5 }, t)).status).toBe(403);
    expect((await patch(`line?id=eq.${line}`, { driver_name: "X" }, t)).status).toBe(403);
    expect((await patch(`company?id=eq.${company}`, { default_pct: 1 }, t)).body).toEqual([]);
    expect((await call("/rest/v1/company", { body: { name: "New Co" }, token: t, schema: "pay" })).status).toBe(403);
    expect((await call("/rest/v1/driver", { body: { company_id: company, name: "Y" }, token: t, schema: "pay" })).status).toBe(403);
    expect((await patch("settings?week_start_dow=gte.0", { default_pct: 1 }, t)).body).toEqual([]);
    expect((await rpc("save_formulas", { p_formulas: {}, p_scope: "all" }, t)).status).toBe(403);
    expect((await rpc("list_users", {}, t)).status).toBe(403);
    expect((await users("remove", { user_id: viewer.id }, t)).status).toBe(403);
    expect((await rpc("audit_events", {}, t)).status).toBe(403);
    expect((await rows("domain_event?select=seq&stream_type=like.payroll*", t, "app")).body).toEqual([]);
    for (const x of ["vendor", "account", "expense_category"]) expect((await rows(`${x}?select=id`, t, "app")).body).toEqual([]);
    expect((await rows("account?select=id", owner, "app")).body.length).toBeGreaterThan(0);
    expect((await rpc("open_week", { p_start: iso(5) }, t)).status).toBe(200);
    expect((await rpc("open_week", { p_start: iso(-80) }, t)).status).toBe(403);
    expect((await rows("expense?select=id", t, "app")).body).toEqual([]);
    expect((await call("/rest/v1/rpc/user_remove", { body: { p_user: viewer.id }, token: t, schema: "pay" })).status).toBe(403);
    // an administrator can't pull an existing login in, and the link functions aren't reachable by clients
    expect((await rpc("user_register", { p_user: ownerId, p_username: "e2e.grab", p_name: "X", p_email: "", p_level: "viewer", p_permissions: null, p_invite_hash: "a".repeat(64), p_expires: new Date().toISOString() }, admin.s.token)).status).toBe(400);
    for (const a of [t, admin.s.token, ANON]) expect((await rpc("invite_finish", { p_user: viewer.id }, a)).status).toBeGreaterThanOrEqual(401);
    expect((await rows("user_account?select=user_id", t)).status).toBeGreaterThanOrEqual(401);
  }, 30000);

  it("View only: reads everything, changes nothing", async () => {
    const t = viewer.s.token;
    expect((await rows("line?select=id", t)).body.length).toBeGreaterThan(1);
    expect((await patch(`line?id=eq.${line}`, { fuel: 9 }, t)).body).toEqual([]);
    expect((await patch(`line?id=eq.${line}`, { notes: "x" }, t)).body).toEqual([]);
    expect((await call(`/rest/v1/line?id=eq.${line}`, { method: "DELETE", token: t, schema: "pay", prefer: "return=representation" })).body).toEqual([]);
    expect((await rpc("open_week", { p_start: iso(12) }, t)).status).toBe(403);
    expect((await rpc("remove_driver", { p_driver: "00000000-0000-0000-0000-000000000000" }, t)).status).toBe(403);
    expect((await rpc("remove_company", { p_company: company }, t)).status).toBe(403);
  }, 30000);

  it("custom permissions apply at once, and nobody can hand out or manage more than they have", async () => {
    const edit = (p: Person, level: string, permissions: string[], as: string) =>
      users("update", { user_id: p.id, name: `Test ${p.username}`, email: SHARED, level, permissions }, as);
    expect((await edit(viewer, "viewer", ["payroll.read", "payroll.notes"], admin.s.token)).status).toBe(200);
    expect((await patch(`line?id=eq.${line}`, { notes: "seen" }, viewer.s.token)).body[0].notes).toBe("seen");
    expect((await patch(`line?id=eq.${line}`, { fuel: 1 }, viewer.s.token)).status).toBe(403);
    expect((await rows(`line?id=eq.${oldLine}`, viewer.s.token)).body).toEqual([]); // no "previous weeks"
    await edit(viewer, "viewer", ["payroll.read", "payroll.history"], admin.s.token);
    expect((await patch(`line?id=eq.${line}`, { notes: "no" }, viewer.s.token)).body).toEqual([]);

    // a manager allowed to manage users still can't create or touch someone more powerful, or themselves
    const m = ["payroll.read", "payroll.history", "payroll.edit", "payroll.notes"];
    await edit(manager, "manager", [...m, "payroll.users"], admin.s.token);
    const mt = manager.s.token;
    expect((await users("create", { username: "e2e.boss", name: "Boss", level: "administrator" }, mt)).status).toBe(403);
    expect((await users("create", { username: "e2e.pct", name: "Pct", level: "manager", permissions: ["payroll.pct"] }, mt)).status).toBe(403);
    expect((await users("create", { username: "e2e.exp", name: "Exp", level: "manager", permissions: ["expense.void"] }, admin.s.token)).status).toBe(400);
    expect((await edit(manager, "administrator", [...m, "payroll.users"], mt)).status).toBe(400);
    expect((await users("disable", { user_id: admin.id }, mt)).status).toBe(403);
    expect((await users("reset", { user_id: ownerId }, mt)).status).toBe(403);
    await edit(manager, "manager", m, admin.s.token);
    expect((await users("disable", { user_id: viewer.id }, mt)).status).toBe(403);

    // a payroll administrator can't manage the owner, or themselves
    expect((await users("disable", { user_id: ownerId }, admin.s.token)).status).toBe(403);
    expect((await users("reset", { user_id: ownerId }, admin.s.token)).status).toBe(403);
    expect((await users("remove", { user_id: admin.id }, admin.s.token)).status).toBe(400);
  }, 30000);

  it("disabling one person ends their access immediately and leaves the others alone", async () => {
    expect((await rows("line?select=id", viewer.s.token)).body.length).toBeGreaterThan(0);
    expect((await users("disable", { user_id: viewer.id }, admin.s.token)).status).toBe(200);
    expect((await rows("line?select=id", viewer.s.token)).body).toEqual([]);
    expect((await auth("/token?grant_type=refresh_token", { refresh_token: viewer.s.refresh })).status).toBeGreaterThanOrEqual(400);
    expect((await login(mail("e2e.viewer"), PW)).status).toBeGreaterThanOrEqual(400);
    expect((await rows("line?select=id", manager.s.token)).body.length).toBeGreaterThan(0);
    expect((await rpc("list_users", {}, owner)).body.find((u: any) => u.user_id === viewer.id).status).toBe("disabled");

    const oldToken = viewer.s.token;
    await wait(1100);
    expect((await users("enable", { user_id: viewer.id }, admin.s.token)).status).toBe(200);
    expect((await rows("line?select=id", oldToken)).body).toEqual([]); // the old session stays dead
    viewer.s = await signIn(mail("e2e.viewer"), PW, viewer.secret);
    expect((await rows("line?select=id", viewer.s.token)).body.length).toBeGreaterThan(0);
  }, 30000);

  it("resetting an authenticator kills the old phone and needs a new one", async () => {
    const oldToken = manager.s.token;
    const oldSecret = manager.secret;
    const r = await users("reset", { user_id: manager.id }, admin.s.token);
    expect(r.status).toBe(200);
    expect((await rows("line?select=id", oldToken)).body).toEqual([]);
    expect((await login(mail("e2e.manager"), PW)).status).toBe(400); // the old password alone can't enrol a new phone
    const factors = await db.query("SELECT count(*)::int n FROM auth.mfa_factors WHERE user_id = $1", [manager.id]);
    expect(factors.rows[0].n).toBe(0);
    expect((await rpc("list_users", {}, owner)).body.find((u: any) => u.user_id === manager.id)).toMatchObject({ status: "invited", authenticator: false });
    await wait(1100);
    Object.assign(manager, await setUp(r.body.token, mail("e2e.manager")));
    expect(manager.secret).not.toBe(oldSecret);
    expect((await rows("line?select=id", oldToken)).body).toEqual([]);
    expect((await rows("line?select=id", manager.s.token)).body.length).toBeGreaterThan(0);
    const l = await login(mail("e2e.manager"), PW);
    const f = (await auth("/user", undefined, l.body.access_token)).body.factors[0];
    expect((await verify(l.body.access_token, f.id, totp(oldSecret))).status).toBeGreaterThanOrEqual(400);
  }, 30000);

  it("resets someone who signs in with their own email, who then uses that email again", async () => {
    await db.query("DELETE FROM auth.users WHERE email = 'books@alsaqaf.test'");
    const key = process.env.TEST_SUPABASE_SERVICE_KEY!;
    const made = await call("/auth/v1/admin/users", { token: key, body: { email: "books@alsaqaf.test", password: PW, email_confirm: true } });
    expect((await rpc("assign_role", { p_email: "books@alsaqaf.test", p_role_key: "accountant" }, owner, "api")).status).toBe(200);
    const l = await login("books@alsaqaf.test", PW);
    const f = await enroll(l.body.access_token);
    const old = (await verify(l.body.access_token, f.id, totp(f.secret))).body.access_token;
    expect((await rpc("my_account", {}, old)).body).toMatchObject({ username: null, level: "member" });
    expect((await users("remove", { user_id: made.body.id }, owner)).status).toBe(400); // also used by the other websites
    const reset = await users("reset", { user_id: made.body.id }, owner);
    expect(reset.status).toBe(200);
    expect((await rows("line?select=id", old)).body).toEqual([]);
    await wait(1100);
    const again = await setUp(reset.body.token, "books@alsaqaf.test");
    expect(again.secret).not.toBe(f.secret);
    expect((await rows("line?select=id", again.s.token)).body.length).toBeGreaterThan(0);
    await db.query("DELETE FROM auth.users WHERE id = $1", [made.body.id]);
  }, 30000);

  it("removing one person deletes only their login, and the audit log keeps their name", async () => {
    expect((await users("remove", { user_id: manager.id }, admin.s.token)).status).toBe(200);
    expect((await rows("line?select=id", manager.s.token)).body).toEqual([]);
    expect((await login(mail("e2e.manager"), PW)).status).toBe(400);
    const left = await db.query(`SELECT (SELECT count(*) FROM auth.users WHERE id = $1)::int u, (SELECT count(*) FROM auth.mfa_factors WHERE user_id = $1)::int f,
                                        (SELECT count(*) FROM app.role WHERE key = 'payroll_user:' || $1::text)::int r`, [manager.id]);
    expect(left.rows[0]).toEqual({ u: 0, f: 0, r: 0 });
    for (const p of [admin, viewer]) expect((await rows("line?select=id", p.s.token)).body.length).toBeGreaterThan(0);
    expect((await rpc("list_users", {}, owner)).body.some((u: any) => u.user_id === manager.id)).toBe(false);
    expect((await rows(`line?id=eq.${line}&select=fuel,load_pay`, owner)).body[0]).toEqual({ fuel: 120.5, load_pay: 1000 });

    const log = ((await rpc("audit_events", { p_limit: 200 }, owner)).body as any[]);
    const edits = log.filter(x => x.actor_id === manager.id && x.event_type === "PayrollLineEdited");
    expect(edits[0]).toMatchObject({ actor_name: "Test e2e.manager (e2e.manager)" });
    expect(JSON.stringify(edits)).toContain("120.5");
    const acts = log.filter(x => x.stream_id === manager.id).map(x => x.event_type);
    expect(acts).toEqual(expect.arrayContaining(["PayrollUserAdded", "PayrollSignedIn", "PayrollUserChanged", "PayrollAuthenticatorReset", "PayrollSetupLinkUsed", "PayrollUserRemoved"]));
    expect(log.find(x => x.stream_id === manager.id && x.event_type === "PayrollUserAdded").actor_id).toBe(ownerId);
    expect(log.find(x => x.stream_id === manager.id && x.event_type === "PayrollUserRemoved").actor_id).toBe(admin.id);

    const again = await users("create", { username: "e2e.manager", name: "New person", email: SHARED, level: "manager" }, admin.s.token);
    expect(again.status).toBe(200);
    expect(again.body.user_id).not.toBe(manager.id);
    await users("remove", { user_id: again.body.user_id }, admin.s.token);
  }, 30000);

  it("records deletions, and nobody can rewrite the log", async () => {
    const w = (await rpc("open_week", { p_start: iso(40) }, owner)).body;
    await call(`/rest/v1/week?id=eq.${w}`, { method: "DELETE", token: owner, schema: "pay" });
    const del = (await rows(`domain_event?stream_id=eq.${w}&select=event_type,actor_id`, owner, "app")).body;
    expect(del).toEqual(expect.arrayContaining([{ event_type: "PayrollWeekAdded", actor_id: ownerId }, { event_type: "PayrollWeekDeleted", actor_id: ownerId }]));
    expect((await call("/rest/v1/domain_event?seq=gt.0", { method: "DELETE", token: owner, schema: "app" })).status).toBeGreaterThanOrEqual(400);
    await expect(db.query("DELETE FROM app.domain_event")).rejects.toThrow(/append-only/);
    expect((await rpc("audit_chain_status", {}, owner, "api")).body).toMatchObject({ ok: true });
    for (const u of [admin, viewer]) expect((await users("remove", { user_id: u.id }, owner)).status).toBe(200);
  }, 30000);
});
