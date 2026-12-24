// Driver application tests against the LOCAL stack only (needs `supabase functions serve`).
// Usage: SB_ANON=… SB_SERVICE=… node tests/applications.test.mjs
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";
import { LEGAL } from "../../supabase/functions/_shared/legal.js";
const URL_ = process.env.SB_URL || "http://127.0.0.1:54321";
if (!/127\.0\.0\.1|localhost/.test(URL_)) throw new Error("Refusing to run against a non-local database.");
const opts = { db: { schema: "fleet" }, auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(URL_, process.env.SB_SERVICE, opts);
const anon = createClient(URL_, process.env.SB_ANON, opts);
let passed = 0, failed = 0;
const ok = (c, n) => (c ? passed++ : (failed++, console.error("FAIL:", n)));
const none = async (p, n) => { const { data, error } = await p; ok(error || !data || (Array.isArray(data) && !data.length), n); };
const stamp = Date.now();
const sql = q => execFileSync("docker", ["exec", "-i", "supabase_db_alsaqaf-shopandotherexpenses-website", "psql", "-U", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1"], { input: q }).toString().trim();
const home = sql("select fleet.application_tenant()"), made = [];
sql("insert into app.tenant (name, legal_name) select 'ZZ OTHER COMPANY TEST', 'ZZ OTHER COMPANY TEST' where not exists (select 1 from app.tenant where name = 'ZZ OTHER COMPANY TEST')");
const otherCompany = sql("select id from app.tenant where name = 'ZZ OTHER COMPANY TEST'");
async function user(role, tenant = home, name = role) {
  const email = `app-${name}.${stamp}@test.local`, password = "test-password-123";
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `T ${role}` } });
  if (error) throw error;
  made.push(data.user.id);
  sql(`insert into app.user_profile (user_id, display_name) values ('${data.user.id}', 'T ${name}') on conflict (user_id) do update set display_name = excluded.display_name;
    insert into app.membership (tenant_id, user_id, status, created_by) values ('${tenant}', '${data.user.id}', 'active', '${data.user.id}');
    insert into app.user_role (tenant_id, user_id, role_id, created_by) select '${tenant}', '${data.user.id}', id, '${data.user.id}' from app.role where key = '${role}' and tenant_id is null;`);
  const c = createClient(URL_, process.env.SB_ANON, opts);
  const s = await c.auth.signInWithPassword({ email, password }); if (s.error) throw s.error;
  c.token = s.data.session.access_token;
  return c;
}
const O = await user("owner"), M = await user("manager"), D = await user("accountant"), V = await user("auditor"), X = await user("owner", otherCompany, "outsider");

const ip = `10.9.${stamp % 250}.${(stamp >> 8) % 250}`;
const post = async body => {
  const f = body instanceof FormData;
  const r = await fetch(`${URL_}/functions/v1/apply`, { method: "POST", body: f ? body : JSON.stringify(body), headers: { "cf-connecting-ip": ip, ...(f ? {} : { "content-type": "application/json" }) } });
  return { status: r.status, ...(await r.json()) };
};
const photo = new Uint8Array(9000).fill(7); photo.set([0xff, 0xd8, 0xff, 0xe0]);
const put = (s, kind, bytes = photo, token = s.token) => { const f = new FormData(); f.set("session", s.session); f.set("token", token); f.set("kind", kind); f.set("file", new Blob([bytes]), "x.jpg"); return post(f); };
const cdl = `T${stamp}`;
const signed = () => Object.fromEntries(LEGAL.map(d => [d.doc, { version: d.version, at: new Date().toISOString(), language: "ar" }]));
const body = (s, form = {}, extra = {}) => ({
  action: "submit", ...s, language: "ar", no_medical_card: true, certified: true, signature: "data:image/png;base64," + "A".repeat(600), signed: signed(),
  form: { full_name: "Test Applicant", phone: "٧١٦-555-0100", email: "Test@Example.com", address: "1 Test St, Buffalo, NY 14201", cdl_number: cdl, cdl_state: "NY",
    cdl_expiration: "01/31/2030", date_of_birth: "05/20/1985", experience: "", ...form }, ...extra
});

// --- the public form
const s = await post({ action: "start" }); ok(s.session && s.token?.length === 64, "start");
ok((await post(body(s))).error === "documents_missing", "photos are required");
ok((await put(s, "cdl_front", new TextEncoder().encode("<script>".repeat(1000)))).error === "not_a_photo", "a non-photo is refused");
ok((await put(s, "cdl_front", photo, "0".repeat(64))).error === "session_expired", "wrong token cannot add photos");
ok((await put(s, "passport")).error === "bad_request", "unknown document type refused");
for (const k of ["cdl_front", "cdl_back", "ssn_card"]) ok((await put(s, k)).ok, `upload ${k}`);
ok((await put(s, "cdl_front")).ok, "a photo can be replaced");
ok((await post(body(s, {}, { no_medical_card: false }))).error === "documents_missing", "medical card required unless told otherwise");
const bad = await post(body(s, { phone: "123", cdl_expiration: "02/30/2030", date_of_birth: "01/01/2020", full_name: "محمد علي" }));
ok(bad.error === "check_form" && ["phone", "cdl_expiration", "date_of_birth", "full_name"].every(k => bad.fields[k]), "server checks the form itself");
const { psp, ...three } = signed();
ok((await post(body(s, {}, { signed: three }))).error === "not_signed", "every document must be signed");
ok((await post(body(s, {}, { certified: false }))).error === "not_certified", "certification required");
ok((await post(body(s, {}, { signature: "" }))).error === "signature_missing", "signature required");
const [a, b] = await Promise.all([post(body(s)), post(body(s))]);
ok(/^FH-\d{6}-[2-9A-Z]{5}$/.test(a.reference || ""), "reference number " + JSON.stringify(a));
ok(a.reference === b.reference, "double tap makes one application");
ok((await admin.from("application").select("id").eq("cdl_number", cdl)).data.length === 1, "one row saved");
ok((await put(s, "cdl_front")).error === "session_expired", "no photo changes after submitting");
const s2 = await post({ action: "start" }); for (const k of ["cdl_front", "cdl_back", "ssn_card"]) await put(s2, k);
ok((await post(body(s2, { cdl_number: cdl.toLowerCase().replace("t", "t-") }))).error === "already_applied", "same CDL cannot have two open applications");

// --- who can see what
const id = s.session;
for (const [c, n] of [[anon, "signed-out"], [D, "accountant"], [V, "auditor"], [X, "another company's owner"]]) {
  for (const t of ["application", "application_document", "application_signature", "application_note", "application_event", "application_session"]) await none(c.from(t).select("id".replace("id", t === "application_signature" ? "doc" : "id")), `${n} cannot read ${t}`);
  ok((await c.rpc("application_set_status", { p_id: id, p_status: "approved" })).error, `${n} cannot change status`);
}
ok((await anon.rpc("application_start", { p_token_hash: "x", p_ip_hash: "x" })).error && (await O.rpc("application_submit", { p_session: id, p_token_hash: "x", p: {}, p_signatures: [], p_ip: "", p_agent: "" })).error, "form functions are not callable from outside");
const row = (await O.from("application").select("*").eq("id", id).single()).data;
ok(row.phone === "(716) 555-0100" && row.email === "test@example.com" && row.status === "new" && row.language === "ar", "saved cleanly, Arabic digits converted");
const sig = (await M.from("application_signature").select("*").eq("application_id", id).order("position")).data;
ok(sig.length === 4 && sig.every((x, i) => x.body === LEGAL[i].body) && sig[0].body_ar && !sig[1].body_ar, "exact signed wording stored");
const docs = (await M.from("application_document").select("id, kind").eq("session_id", id)).data;
const doc = k => docs.find(d => d.kind === k).id;
const file = async (c, d) => { const r = await fetch(`${URL_}/functions/v1/application-file`, { method: "POST", headers: { authorization: `Bearer ${c.token || process.env.SB_ANON}`, "content-type": "application/json" }, body: JSON.stringify({ document_id: d }) }); return { status: r.status, type: r.headers.get("content-type"), bytes: Buffer.from(await r.arrayBuffer()) }; };
const got = await file(O, doc("ssn_card")); ok(got.bytes.equals(Buffer.from(photo)) && got.type === "application/octet-stream", "owner opens the Social Security card");
ok((await file(M, doc("cdl_front"))).bytes.equals(Buffer.from(photo)), "manager opens the CDL");
ok((await file(M, doc("ssn_card"))).status === 403, "manager cannot open the Social Security card");
for (const [c, n] of [[anon, "signed-out"], [D, "accountant"], [V, "auditor"], [X, "another company's owner"]]) ok((await file(c, doc("cdl_front"))).status >= 400, `${n} cannot open photos`);
for (const c of [anon, O, M]) {
  ok((await c.storage.from("applications").download(`${id}/ssn_card`)).error, "photos cannot be read straight from storage");
  ok((await c.storage.from("applications").createSignedUrl(`${id}/ssn_card`, 60)).error, "links to photos cannot be made");
}
ok((await fetch(`${URL_}/storage/v1/object/public/applications/${id}/ssn_card`)).status >= 400, "no public link");

// --- managing
await none(O.from("application").update({ full_name: "Changed" }).eq("id", id).select(), "applications cannot be rewritten");
await none(O.from("application").delete().eq("id", id).select(), "applications cannot be deleted");
await none(O.from("application_event").delete().eq("application_id", id).select(), "history cannot be deleted");
ok((await O.rpc("application_add_driver", { p_id: id })).error, "not a driver before approval");
ok(!(await M.rpc("application_set_status", { p_id: id, p_status: "under_review" })).error, "manager starts review");
ok(!(await M.from("application_note").insert({ application_id: id, body: "Called, left message" })).error, "private note");
ok(!(await O.rpc("application_set_status", { p_id: id, p_status: "approved" })).error, "owner approves");
ok(!(await O.from("driver").select("id").eq("cdl_number", cdl)).data.length, "approval alone does not add a driver");
const drv = await O.rpc("application_add_driver", { p_id: id }); ok(drv.data, "approved applicant added");
ok((await O.rpc("application_add_driver", { p_id: id })).error, "cannot be added twice");
const ev = (await O.from("application_event").select("action, actor_name").eq("application_id", id)).data;
ok(ev.filter(e => e.action === "status").length === 2 && ev.some(e => e.action === "document_viewed" && e.actor_name === "T owner") && ev.some(e => e.action === "driver_added"), "history complete");

// --- correcting an application
const upd = (c, p) => c.rpc("application_update", { p_id: id, p });
ok(!(await upd(M, { full_name: "Test Corrected", phone: "(716) 555-0199" })).error, "manager corrects information");
for (const [c, n] of [[anon, "signed-out"], [D, "accountant"], [V, "auditor"], [X, "another company's owner"]]) ok((await upd(c, { full_name: "Nope Nope" })).error, `${n} cannot edit`);
for (const p of [{ status: "new" }, { signature_png: "x" }, { reference: "x" }, { phone: "12" }, { cdl_state: "New York" }, { date_of_birth: null }]) ok((await upd(O, p)).error, "refused edit " + JSON.stringify(p));
const fixed = (await O.from("application").select("*").eq("id", id).single()).data;
ok(fixed.full_name === "Test Corrected" && fixed.email === "test@example.com" && fixed.signature_png === row.signature_png, "only the chosen fields change");
ok((await O.from("application_signature").select("signed_name").eq("application_id", id)).data.every(x => x.signed_name === "Test Applicant"), "signed documents keep the signed name");
const edit = JSON.parse((await O.from("application_event").select("detail").eq("application_id", id).eq("action", "edited").single()).data.detail);
ok(edit.length === 2 && edit[0][1] === "Test Applicant" && edit[0][2] === "Test Corrected", "old and new answers in the history");
const swap = async (c, kind, bytes) => { const f = new FormData(); f.set("application_id", id); f.set("kind", kind); f.set("file", new Blob([bytes]), "x.jpg"); return (await fetch(`${URL_}/functions/v1/application-file`, { method: "POST", headers: { authorization: `Bearer ${c.token || process.env.SB_ANON}` }, body: f })).status; };
const photo2 = photo.map((x, i) => (i > 10 ? 9 : x));
for (const [c, n] of [[anon, "signed-out"], [D, "accountant"], [V, "auditor"], [X, "another company's owner"]]) ok((await swap(c, "cdl_front", photo2)) >= 400, `${n} cannot replace photos`);
ok((await swap(M, "ssn_card", photo2)) === 403, "manager cannot replace the Social Security card");
ok((await swap(O, "cdl_front", new TextEncoder().encode("not a photo ".repeat(900)))) === 400, "a non-photo cannot replace a photo");
ok((await swap(M, "cdl_front", photo2)) === 200 && (await swap(O, "ssn_card", photo2)) === 200 && (await swap(M, "medical_front", photo2)) === 200, "photos replaced and added");
const now = (await O.from("application_document").select("id, kind").eq("session_id", id)).data, old = (await O.from("application_document_old").select("id, kind, replaced_by").eq("session_id", id)).data;
ok(now.length === 4 && old.length === 2, "new photos current, earlier ones kept");
ok((await file(O, now.find(d => d.kind === "cdl_front").id)).bytes.equals(Buffer.from(photo2)) && (await file(O, old.find(d => d.kind === "cdl_front").id)).bytes.equals(Buffer.from(photo)), "new and earlier photo both open");
ok((await file(M, old.find(d => d.kind === "ssn_card").id)).status === 403, "manager cannot open the earlier Social Security card");
await none(D.from("application_document_old").select("id"), "accountant cannot list earlier photos");
ok((await O.rpc("application_save_document", { p_id: id, p_kind: "cdl_front", p_path: "x", p_mime: "image/jpeg", p_size: 1, p_sha256: "x", p_actor: null, p_actor_name: "x" })).error, "photo records cannot be written directly");
ok((await O.from("application").select("no_medical_card").eq("id", id).single()).data.no_medical_card === false, "adding a medical card clears 'no medical card'");

// --- unfinished forms are removed, photos included
await admin.from("application_session").update({ created_at: new Date(Date.now() - 3 * 86400000).toISOString() }).eq("id", s2.session);
await post({ action: "start" });
ok(!(await admin.from("application_session").select("id").eq("id", s2.session)).data.length, "old unfinished form removed");
ok((await admin.storage.from("applications").download(`${s2.session}/ssn_card`)).error, "its photos removed");
let limited = false; for (let i = 0; i < 16 && !limited; i++) limited = (await post({ action: "start" })).error === "rate_limited"; ok(limited, "too many forms from one place are stopped");

// tidy up the test records (only the ones this run made)
const mine = (await admin.from("application_session").select("ip_hash").eq("id", id).single()).data.ip_hash;
await admin.from("driver").delete().eq("id", drv.data);
await admin.from("application").delete().eq("id", id);
await admin.storage.from("applications").remove((await admin.storage.from("applications").list(id)).data.map(x => `${id}/${x.name}`));
await admin.from("application_session").delete().eq("ip_hash", mine);
sql(`delete from auth.users where id in (${made.map(x => `'${x}'`).join(",")})`);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
