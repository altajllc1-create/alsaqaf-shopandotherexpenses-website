// Public driver application: start a form, receive photos, submit. No sign-in, so everything is checked here
// and nothing about any application is ever sent back except its own reference number.
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { imageType } from "../_shared/image.ts";
import { LEGAL } from "../_shared/legal.js";
import { checkInfo, DOC_KINDS, formatPhone, isoDate, latinDigits, phoneDigits } from "../_shared/validate.js";

const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(Deno.env.get("SUPABASE_URL")!, SERVICE, { db: { schema: "fleet" }, auth: { persistSession: false, autoRefreshToken: false } });
const BUCKET = "applications";
const MAX_FILE = 8 * 1024 * 1024;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const fail = (code: string, status = 400, extra = {}) => json({ error: code, ...extra }, status);

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (v: string | Uint8Array) =>
  hex(await crypto.subtle.digest("SHA-256", typeof v === "string" ? new TextEncoder().encode(v) : v));
const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/.test(v);
const ipOf = (req: Request) =>
  (req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "unknown").trim().slice(0, 60);

// Photos from forms that were never finished do not stay around.
async function cleanUp() {
  const cutoff = new Date(Date.now() - 48 * 3600_000).toISOString();
  const { data } = await db.from("application_session").select("id, application(id), application_document(path)")
    .lt("created_at", cutoff).is("application", null).limit(25);
  for (const s of data || []) {
    const paths = (s.application_document as { path: string }[]).map(d => d.path);
    if (paths.length) {
      const { error } = await db.storage.from(BUCKET).remove(paths);
      if (error) { console.error("cleanup", error.message); continue; }
    }
    await db.from("application_session").delete().eq("id", s.id);
  }
}

async function upload(req: Request) {
  if (Number(req.headers.get("content-length") || 0) > MAX_FILE + 10_000) return fail("too_large", 413);
  const form = await req.formData();
  const session = form.get("session"), token = form.get("token"), kind = form.get("kind"), file = form.get("file");
  if (!isId(session) || typeof token !== "string" || typeof kind !== "string" || !DOC_KINDS.includes(kind) || !(file instanceof File)) return fail("bad_request");
  if (file.size > MAX_FILE) return fail("too_large", 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = imageType(bytes);
  if (!mime || bytes.length < 5000) return fail("not_a_photo");
  const { data: ok, error } = await db.rpc("application_claim_upload", { p_session: session, p_token_hash: await sha256(token) });
  if (error) throw error;
  if (!ok) return fail("session_expired", 403);
  const path = `${session}/${kind}`;
  const up = await db.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: true, cacheControl: "0" });
  if (up.error) throw up.error;
  const row = await db.from("application_document").upsert(
    { session_id: session, kind, path, mime, size: bytes.length, sha256: await sha256(bytes), uploaded_at: new Date().toISOString() },
    { onConflict: "session_id,kind" });
  if (row.error) throw row.error;
  return json({ ok: true });
}

async function submit(body: Record<string, any>, req: Request) {
  if (!isId(body.session) || typeof body.token !== "string") return fail("session_expired", 403);
  const f = body.form && typeof body.form === "object" ? body.form : {};
  const fields = checkInfo(f);
  if (Object.keys(fields).length) return fail("check_form", 400, { fields });
  if (body.certified !== true) return fail("not_certified");
  const png = typeof body.signature === "string" ? body.signature : "";
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png) || png.length < 500 || png.length > 300_000) return fail("signature_missing");
  const signed = body.signed && typeof body.signed === "object" ? body.signed : {};
  // Every document must be signed, and signed in the wording the server holds today.
  if (LEGAL.some(d => signed[d.doc]?.version !== d.version)) return fail("not_signed");

  const now = Date.now();
  const text = (k: string) => latinDigits(f[k]).trim().replace(/\s+/g, " ");
  const language = body.language === "ar" ? "ar" : "en";
  const { data, error } = await db.rpc("application_submit", {
    p_session: body.session, p_token_hash: await sha256(body.token),
    p: {
      full_name: text("full_name"), phone: formatPhone(phoneDigits(f.phone)), email: text("email").toLowerCase(), address: text("address"),
      cdl_number: text("cdl_number").toUpperCase(), cdl_state: f.cdl_state, cdl_expiration: isoDate(f.cdl_expiration),
      date_of_birth: isoDate(f.date_of_birth), experience: latinDigits(f.experience).trim(), no_medical_card: body.no_medical_card === true,
      language, signature_png: png
    },
    p_signatures: LEGAL.map((d, i) => {
      const at = Date.parse(signed[d.doc].at);
      const arabic = signed[d.doc].language === "ar";
      return {
        doc: d.doc, position: i + 1, version: d.version, title: d.title, body: d.body,
        title_ar: arabic ? d.title_ar : null, body_ar: arabic ? d.body_ar : null,
        signed_at: new Date(at > now - 86_400_000 && at < now ? at : now).toISOString()
      };
    }),
    p_ip: ipOf(req), p_agent: (req.headers.get("user-agent") || "").slice(0, 300)
  });
  if (error) {
    const known = ["session_expired", "documents_missing", "already_applied"].find(k => error.message.includes(k));
    if (known) return fail(known, known === "session_expired" ? 403 : 409);
    throw error;
  }
  return json({ ok: true, reference: data.reference });
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("bad_request", 405);
  try {
    if ((req.headers.get("content-type") || "").startsWith("multipart/form-data")) return await upload(req);
    const raw = await req.text();
    if (raw.length > 400_000) return fail("too_large", 413);
    let body: Record<string, any>;
    try { body = JSON.parse(raw); } catch { return fail("bad_request"); }
    if (body?.action === "start") {
      const token = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
      const { data, error } = await db.rpc("application_start", { p_token_hash: await sha256(token), p_ip_hash: await sha256(SERVICE + ipOf(req)) });
      if (error) {
        if (error.message.includes("rate_limited")) return fail("rate_limited", 429);
        throw error;
      }
      await cleanUp().catch(e => console.error("cleanup", e?.message));
      return json({ session: data, token });
    }
    if (body?.action === "submit") return await submit(body, req);
    return fail("bad_request");
  } catch (e) {
    console.error("apply", (e as Error)?.message); // never log what the applicant typed
    return fail("server", 500);
  }
});
