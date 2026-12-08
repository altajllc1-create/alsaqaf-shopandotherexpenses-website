import { createClient } from "@supabase/supabase-js";

const url = (import.meta.env.VITE_SUPABASE_URL || "").trim();
const anon = (import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

// Explain a bad configuration on screen instead of crashing to a blank page.
function configProblem() {
  if (!url && !anon) return null; // handled as "finish setup"
  if (!url) return "VITE_SUPABASE_URL is missing.";
  if (!anon) return "VITE_SUPABASE_ANON_KEY is missing.";
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "VITE_SUPABASE_URL is not a valid web address. It must look like https://your-project.supabase.co (no quotes or spaces).";
  }
  const local = ["127.0.0.1", "localhost"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !local) return "VITE_SUPABASE_URL must start with https://";
  return null;
}

export const configError = configProblem();
export let clientError = "";
export let supabase = null;
if (url && anon && !configError) {
  try {
    supabase = createClient(url, anon);
  } catch (e) {
    clientError = e instanceof Error ? e.message : String(e);
  }
}

/** Call a command/read function in schema `api`. Throws Error(message) on failure. */
export async function rpc(name, args = {}) {
  const { data, error } = await supabase.schema("api").rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

/** Query builder for a table/view in schema `app` (read-only, RLS-filtered). */
export const db = table => supabase.schema("app").from(table);

export async function rows(query) {
  const { data, error, count } = await query;
  if (error) throw new Error(error.message);
  return count === undefined || count === null ? data : { data, count };
}

/** Every row of a query, 1000 at a time (PostgREST caps a single response). */
export async function allRows(makeQuery) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const chunk = await rows(makeQuery().range(from, from + 999));
    out.push(...chunk);
    if (chunk.length < 1000) return out;
  }
}

// ------------------------------------------------------------- money (integer cents, ADR 0007)

/** "1,250.5" or "$1250.50" → "125050". Null for anything that isn't a positive amount with ≤ 2 decimals. */
export function toCents(input) {
  const s = String(input ?? "").trim().replace(/[,$\s]/g, "");
  const m = /^(\d{1,13})(?:\.(\d{0,2}))?$/.exec(s) || /^()\.(\d{1,2})$/.exec(s);
  if (!m) return null;
  const cents = BigInt(m[1] || "0") * 100n + BigInt((m[2] || "").padEnd(2, "0") || "0");
  return cents.toString();
}

/** "1230" → "12.30" for form fields. */
export function centsToInput(cents) {
  const c = BigInt(cents || 0);
  return `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
}

/** Cents → a plain number of dollars (for spreadsheets). */
export const centsToNumber = cents => Number(BigInt(cents || 0)) / 100;

export function money(cents, locale = "en", currency = "USD") {
  const c = BigInt(cents || 0);
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const value = Number(abs / 100n) + Number(abs % 100n) / 100;
  const s = new Intl.NumberFormat(locale === "ar" ? "ar" : "en-US", { style: "currency", currency }).format(value);
  return neg ? `-${s}` : s;
}

export const sumCents = (list, pick) => list.reduce((acc, x) => acc + BigInt(pick(x) || 0), 0n).toString();

/** Share of a total as a whole percent (0–100). */
export function pct(part, whole) {
  const w = BigInt(whole || 0);
  if (w <= 0n) return 0;
  return Number((BigInt(part || 0) * 1000n) / w) / 10;
}

// ------------------------------------------------------------- dates (ISO yyyy-mm-dd, local)

export const localDate = date => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};
export const today = () => localDate(new Date());
const parts = iso => iso.split("-").map(Number);
const at = (y, m, d) => localDate(new Date(y, m, d));

export function fmtDate(iso, locale = "en", opts = { month: "short", day: "numeric", year: "numeric" }) {
  if (!iso) return "";
  const [y, m, d] = parts(iso);
  return new Date(y, m - 1, d, 12).toLocaleDateString(locale === "ar" ? "ar" : "en-US", opts);
}
export const fmtMonth = (ym, locale = "en") => fmtDate(`${ym}-01`, locale, { month: "long", year: "numeric" });

/** The Sunday that starts the week containing `iso` (same week as the Driver Payments site). */
export function weekStart(iso) {
  const [y, m, d] = parts(iso);
  const dt = new Date(y, m - 1, d);
  return at(y, m - 1, d - dt.getDay());
}
export const addDays = (iso, n) => {
  const [y, m, d] = parts(iso);
  return at(y, m - 1, d + n);
};

/**
 * A period → { from, to } (inclusive ISO dates, "" = open).
 * kind: all | week | lastWeek | month | lastMonth | year | lastYear | pickMonth (value "YYYY-MM") | pickYear (value "YYYY") | custom
 */
export function periodRange({ kind, value, from, to }) {
  const now = today();
  const [y, m] = parts(now);
  switch (kind) {
    case "week": return { from: weekStart(now), to: addDays(weekStart(now), 6) };
    case "lastWeek": return { from: addDays(weekStart(now), -7), to: addDays(weekStart(now), -1) };
    case "month": return { from: at(y, m - 1, 1), to: at(y, m, 0) };
    case "lastMonth": return { from: at(y, m - 2, 1), to: at(y, m - 1, 0) };
    case "year": return { from: `${y}-01-01`, to: `${y}-12-31` };
    case "lastYear": return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case "pickMonth": {
      if (!/^\d{4}-\d{2}$/.test(value || "")) return { from: "", to: "" };
      const [py, pm] = parts(value);
      return { from: at(py, pm - 1, 1), to: at(py, pm, 0) };
    }
    case "pickYear": return /^\d{4}$/.test(value || "") ? { from: `${value}-01-01`, to: `${value}-12-31` } : { from: "", to: "" };
    case "custom": return { from: from || "", to: to || "" };
    default: return { from: "", to: "" };
  }
}

/** Human label for a period, for page subtitles and export headers. */
export function periodLabel(p, t, locale) {
  const r = periodRange(p);
  switch (p.kind) {
    case "pickMonth": return r.from ? fmtMonth(p.value, locale) : t("p_all");
    case "pickYear": return p.value || t("p_all");
    case "custom":
      if (r.from && r.to) return `${fmtDate(r.from, locale)} – ${fmtDate(r.to, locale)}`;
      if (r.from) return `${t("since")} ${fmtDate(r.from, locale)}`;
      if (r.to) return `${t("until")} ${fmtDate(r.to, locale)}`;
      return t("p_all");
    case "all": case undefined: case "": return t("p_all");
    default: return `${t(`p_${p.kind}`)} (${fmtDate(r.from, locale, { month: "short", day: "numeric" })} – ${fmtDate(r.to, locale)})`;
  }
}

export const yearsBack = (n = 8) => {
  const y = new Date().getFullYear();
  return Array.from({ length: n }, (_, i) => String(y - i));
};

// ------------------------------------------------------------- misc

/** Truck numbers sort like numbers ("99" before "101"). */
export const byUnitNumber = (a, b) => String(a.unit_number ?? "").localeCompare(String(b.unit_number ?? ""), undefined, { numeric: true });

export function download(filename, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const newKey = () =>
  (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export const slug = s => String(s || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();

// ------------------------------------------------------------- payments

/** Payment methods (database enum app.payment_method). */
export const PAY_METHODS = ["check", "ach", "cash", "card", "other"];

/** Whole days from ISO date a to ISO date b (b − a). */
export function daysBetween(a, b) {
  const [ay, am, ad] = parts(a);
  const [by, bm, bd] = parts(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}
