// Sends one applicant photo to a signed-in administrator. There are no links to these photos: the database checks
// the caller's role (Social Security card: owner only) and records the viewing before anything is read.
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { imageType } from "../_shared/image.ts";
import { DOC_KINDS } from "../_shared/validate.js";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const opts = { db: { schema: "fleet" }, auth: { persistSession: false, autoRefreshToken: false } };
const db = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, opts);
const MAX_FILE = 8 * 1024 * 1024;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
const fail = (error: string, status: number) =>
  new Response(JSON.stringify({ error }), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("Method not allowed", 405);
  try {
    const caller = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, {
      ...opts, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }
    });
    // Adding or replacing a photo.
    if ((req.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      if (Number(req.headers.get("content-length") || 0) > MAX_FILE + 10_000) return fail("too_large", 413);
      const form = await req.formData();
      const id = form.get("application_id"), kind = form.get("kind"), file = form.get("file");
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id) || typeof kind !== "string" || !DOC_KINDS.includes(kind) || !(file instanceof File)) return fail("server", 400);
      const { data: who, error: no } = await caller.rpc("application_may_replace", { p_id: id, p_kind: kind });
      if (no) return fail("You don't have permission to make this change.", 403);
      if (file.size > MAX_FILE) return fail("too_large", 413);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mime = imageType(bytes);
      if (!mime || bytes.length < 5000) return fail("not_a_photo", 400);
      const path = `${id}/${kind}-${crypto.randomUUID()}`; // a new name, so the earlier photo is kept
      const up = await db.storage.from("applications").upload(path, bytes, { contentType: mime, cacheControl: "0" });
      if (up.error) throw up.error;
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(x => x.toString(16).padStart(2, "0")).join("");
      const save = await db.rpc("application_save_document", { p_id: id, p_kind: kind, p_path: path, p_mime: mime, p_size: bytes.length, p_sha256: sha256, p_actor: who.id, p_actor_name: who.name });
      if (save.error) { await db.storage.from("applications").remove([path]); throw save.error; }
      return new Response(JSON.stringify({ ok: true }), { headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    const { document_id, download } = await req.json().catch(() => ({}));
    const { data, error } = await caller.rpc("application_open_document", { p_document: document_id, p_download: download === true });
    if (error) return fail("You don't have permission to open this document.", 403);
    const file = await db.storage.from("applications").download(data.path);
    if (file.error) throw file.error;
    // Sent as plain bytes: supabase-js turns an image/* answer into text, which ruins the photo.
    return new Response(file.data, {
      headers: { ...cors, "Content-Type": "application/octet-stream", "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" }
    });
  } catch (e) {
    console.error("application-file", (e as Error)?.message);
    return fail("The document could not be opened. Try again.", 500);
  }
});
