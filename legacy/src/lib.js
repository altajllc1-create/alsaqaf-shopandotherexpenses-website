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

// ------------------------------------------------------------- money (integer cents, ADR 0007)

/** "12.3" → "1230". Returns null for anything that isn't a positive amount with ≤ 2 decimals. */
export function toCents(input) {
  const s = String(input ?? "").trim().replace(/,/g, "");
  const m = /^(\d{1,13})(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const cents = BigInt(m[1]) * 100n + BigInt((m[2] || "").padEnd(2, "0") || "0");
  return cents.toString();
}

/** "1230" → "12.30" for form fields. */
export function centsToInput(cents) {
  const c = BigInt(cents || 0);
  return `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
}

export function money(cents, locale = "en", currency = "USD") {
  const c = BigInt(cents || 0);
  const neg = c < 0n;
  const abs = neg ? -c : c;
  const value = Number(abs / 100n) + Number(abs % 100n) / 100;
  const s = new Intl.NumberFormat(locale === "ar" ? "ar" : "en-US", { style: "currency", currency }).format(value);
  return neg ? `-${s}` : s;
}

export const sumCents = (list, pick) => list.reduce((acc, x) => acc + BigInt(pick(x) || 0), 0n).toString();

// ------------------------------------------------------------- dates

export const localDate = date => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};
export const today = () => localDate(new Date());

/** Preset → { from, to } (inclusive ISO dates); null bounds mean open-ended. */
export function periodRange(preset, custom = {}) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  switch (preset) {
    case "month":
      return { from: localDate(new Date(y, m, 1)), to: localDate(new Date(y, m + 1, 0)) };
    case "quarter": {
      const q = Math.floor(m / 3) * 3;
      return { from: localDate(new Date(y, q, 1)), to: localDate(new Date(y, q + 3, 0)) };
    }
    case "year":
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case "custom":
      return { from: custom.from || null, to: custom.to || null };
    default:
      return { from: null, to: null };
  }
}

export function downloadCsv(filename, header, data) {
  const esc = v => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "﻿" + [header, ...data].map(r => r.map(esc).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export const newKey = () =>
  (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
