import { createClient } from "@supabase/supabase-js";

const url = (import.meta.env.VITE_SUPABASE_URL || "").trim();
const anon = (import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

function configProblem() {
  if (!url || !anon) return "The Supabase URL or anon key is missing from the site settings.";
  try {
    const u = new URL(url);
    const local = ["127.0.0.1", "localhost"].includes(u.hostname);
    if (u.protocol !== "https:" && !local) return "VITE_SUPABASE_URL must start with https://";
  } catch {
    return "VITE_SUPABASE_URL is not a valid web address.";
  }
  return null;
}

export const configError = configProblem();
// Same project and same origin as the expenses and fleet sites, so the stored session is shared.
export const supabase = configError ? null : createClient(url, anon);

/** Table in schema `pay` (RLS-filtered to the signed-in company). */
export const pay = table => supabase.schema("pay").from(table);

export async function run(query) {
  const { data, error } = await query;
  if (error) throw new Error(friendly(error));
  return data;
}

export async function payRpc(name, args = {}) {
  const { data, error } = await supabase.schema("pay").rpc(name, args);
  if (error) throw new Error(friendly(error));
  return data;
}

// Supabase allows one account per email, so people who share the company email sign in with a user ID. It maps
// to an internal address on a reserved domain (same in supabase/functions/payroll-users).
const USER_DOMAIN = "users.alsaqqaf.invalid";
export const loginEmail = login => {
  const s = login.trim();
  return s.includes("@") ? s : `${s.toLowerCase()}@${USER_DOMAIN}`;
};

/** User management and setup links (Edge Function payroll-users). */
export async function usersApi(action, args = {}) {
  const { data, error } = await supabase.functions.invoke("payroll-users", { body: { action, ...args } });
  if (!error) return data;
  const body = await error.context?.json?.().catch(() => null);
  throw new Error(body?.error || "The user service couldn't be reached. Please try again.");
}

function friendly(error) {
  const m = error.message || String(error);
  if (/company_name_uq/.test(m)) return "Another company already has that name.";
  if (/line_week_driver_uq/.test(m)) return "That driver is already on this week's sheet.";
  if (/row-level security|permission denied|missing permission/i.test(m)) return "You don't have permission to make this change.";
  if (/violates foreign key/.test(m)) return "This record is still used on a weekly sheet, so it was kept.";
  return m;
}

// ------------------------------------------------------------- money and numbers

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const money = v => (v === null || v === undefined || Number.isNaN(v) ? "" : usd.format(v));
export const moneyOrDash = v => (v ? money(v) : "–");
export const num = v => (v === null || v === undefined || v === "" ? 0 : Number(v));
export const round2 = v => Math.round((v + Number.EPSILON) * 100) / 100;

/** "1,234.50" / "$1,234.50" / "-20" → number; "" → null; anything else → undefined (invalid). */
export function parseAmount(text) {
  const s = String(text).replace(/[$,\s]/g, "");
  if (s === "") return null;
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return undefined;
  return Number(s);
}

// ------------------------------------------------------------- dates and weeks

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const toUtc = iso => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const fromUtc = dt => dt.toISOString().slice(0, 10);

export function todayIso() {
  const n = new Date();
  return fromUtc(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())));
}
export const addDays = (iso, n) => fromUtc(new Date(toUtc(iso).getTime() + n * 86400000));
/** The first day of the week (starting on weekday `dow`) that contains `iso`. */
export function weekStartFor(iso, dow) {
  const d = toUtc(iso);
  return addDays(iso, -((d.getUTCDay() - dow + 7) % 7));
}
export function fmtDay(iso) {
  if (!iso) return "";
  const d = toUtc(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
export function fmtShort(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}
/** "Nov 15 – Nov 21, 2026" (or "Dec 27, 2026 – Jan 2, 2027"). */
export function fmtWeek(start) {
  const a = toUtc(start), b = toUtc(addDays(start, 6));
  const left = `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}`;
  const right = `${MONTHS[b.getUTCMonth()]} ${b.getUTCDate()}, ${b.getUTCFullYear()}`;
  return a.getUTCFullYear() === b.getUTCFullYear() ? `${left} – ${right}` : `${left}, ${a.getUTCFullYear()} – ${right}`;
}
export const monthKey = iso => iso.slice(0, 7);
export const fmtMonth = key => `${MONTHS_LONG[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;

// ------------------------------------------------------------- formulas
//
// A tiny, safe expression language (no eval): numbers, the variables below, + - * / and
// parentheses, and min(), max(), abs(), round(x, digits).

export const INPUT_VARS = {
  blocks: "Blocks / Loads",
  load_pay: "Load Pay",
  pct: "Percentage (e.g. 12)",
  fuel: "Fuel",
  deduction: "Deduction",
  tolls: "Tolls",
  credit: "Credit",
  paid: "Driver Payment (amount actually paid)"
};
// Calculated in this order; each formula may use the inputs and anything calculated above it.
export const FORMULA_STEPS = [
  ["pct_amount", "Percentage amount", "The money in the 12% column."],
  ["driver_payment", "Driver Payed", "Leave empty to type each driver's amount by hand."],
  ["total", "Total", ""],
  ["net", "Net", ""],
  ["owed", "Still owed to driver", "What's left to pay after the amount actually paid."]
];
export const DEFAULT_FORMULAS = {
  pct_amount: "load_pay * pct / 100",
  driver_payment: "",
  total: "load_pay - pct_amount - fuel - deduction - tolls + credit",
  net: "total - driver_payment",
  owed: "driver_payment - paid"
};

const FUNCS = {
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  abs: x => Math.abs(x),
  round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d
};

function tokenize(src) {
  const out = [];
  const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_][A-Za-z0-9_]*)|(.))/gy;
  let m;
  while (re.lastIndex < src.length && (m = re.exec(src))) {
    if (m[1] !== undefined) out.push({ t: "num", v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: "id", v: m[2].toLowerCase() });
    else if (m[3] !== undefined && m[3].trim()) {
      if (!"+-*/(),".includes(m[3])) throw new Error(`"${m[3]}" isn't allowed`);
      out.push({ t: m[3] });
    }
  }
  return out;
}

/** Parses a formula into a function of the variables. Throws a readable error. */
export function compileFormula(src, allowed) {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const take = t => {
    if (peek()?.t !== t) throw new Error(t === ")" ? "a closing bracket is missing" : `expected "${t}"`);
    return toks[i++];
  };
  function expr() {
    let n = term();
    while (peek()?.t === "+" || peek()?.t === "-") {
      const op = toks[i++].t, a = n, b = term();
      n = op === "+" ? v => a(v) + b(v) : v => a(v) - b(v);
    }
    return n;
  }
  function term() {
    let n = unary();
    while (peek()?.t === "*" || peek()?.t === "/") {
      const op = toks[i++].t, a = n, b = unary();
      n = op === "*" ? v => a(v) * b(v) : v => { const d = b(v); return d === 0 ? 0 : a(v) / d; };
    }
    return n;
  }
  function unary() {
    if (peek()?.t === "-") { i++; const a = unary(); return v => -a(v); }
    if (peek()?.t === "+") { i++; return unary(); }
    return primary();
  }
  function primary() {
    const tk = peek();
    if (!tk) throw new Error("the formula ends too early");
    if (tk.t === "num") { i++; return () => tk.v; }
    if (tk.t === "(") { i++; const n = expr(); take(")"); return n; }
    if (tk.t === "id") {
      i++;
      if (peek()?.t === "(") {
        const f = FUNCS[tk.v];
        if (!f) throw new Error(`unknown function "${tk.v}"`);
        i++;
        const args = [];
        if (peek()?.t !== ")") { args.push(expr()); while (peek()?.t === ",") { i++; args.push(expr()); } }
        take(")");
        return v => f(...args.map(a => a(v)));
      }
      if (!allowed.includes(tk.v)) throw new Error(`"${tk.v}" can't be used here`);
      return v => v[tk.v] ?? 0;
    }
    throw new Error(`unexpected "${tk.t}"`);
  }
  if (!toks.length) throw new Error("the formula is empty");
  const fn = expr();
  if (i < toks.length) throw new Error(`unexpected "${toks[i].v ?? toks[i].t}"`);
  return fn;
}

/** Compiles a full formula set. Returns { steps, errors } — errors keyed by step. */
export function compileSet(formulas) {
  const f = { ...DEFAULT_FORMULAS, ...(formulas || {}) };
  const allowed = Object.keys(INPUT_VARS);
  const steps = [];
  const errors = {};
  for (const [key] of FORMULA_STEPS) {
    const src = (f[key] || "").trim();
    if (key === "driver_payment" && !src) {
      steps.push([key, null]); // typed by hand
    } else {
      try {
        steps.push([key, compileFormula(src || DEFAULT_FORMULAS[key], allowed)]);
      } catch (e) {
        errors[key] = e.message;
        steps.push([key, () => NaN]);
      }
    }
    allowed.push(key);
  }
  return { steps, errors, manualDriverPayment: !(f.driver_payment || "").trim() };
}

const cache = new Map();
export function calculator(formulas) {
  const k = JSON.stringify(formulas || {});
  if (!cache.has(k)) cache.set(k, compileSet(formulas));
  return cache.get(k);
}

/** All values for one payment line, inputs and calculated. */
export function computeLine(line, formulas) {
  const { steps } = calculator(formulas);
  const v = {
    blocks: num(line.blocks), load_pay: num(line.load_pay), pct: num(line.pct), fuel: num(line.fuel),
    deduction: num(line.deduction), tolls: num(line.tolls), credit: num(line.credit), paid: num(line.paid_amount)
  };
  for (const [key, fn] of steps) {
    v[key] = fn ? round2(fn(v)) : num(line.driver_payment);
  }
  v.paid_amount = v.paid;
  return v;
}

/** The status that matches an amount paid (used when the amount changes). */
export function statusFor(c) {
  if (c.paid <= 0) return "not_paid";
  if (c.owed <= 0.004) return "paid";
  return "partial";
}

export const SUM_KEYS = ["blocks", "load_pay", "pct_amount", "fuel", "deduction", "tolls", "credit", "driver_payment", "total", "net", "paid_amount", "owed"];
export function sumRows(computed) {
  const t = Object.fromEntries(SUM_KEYS.map(k => [k, 0]));
  t.outstanding = 0;
  for (const c of computed) {
    for (const k of SUM_KEYS) t[k] = round2(t[k] + (Number.isFinite(c[k]) ? c[k] : 0));
    if (c.owed > 0) t.outstanding = round2(t.outstanding + c.owed);
  }
  return t;
}

// ------------------------------------------------------------- sheet columns

export const STATUS = [
  ["not_paid", "Not Paid", "red"],
  ["partial", "Partially Paid", "yellow"],
  ["paid", "Paid", "green"]
];
export const statusInfo = v => STATUS.find(s => s[0] === v) || STATUS[0];

/** kind: text | count | money | pct | calc | date | status | notes */
export const COLUMNS = [
  // Same order and names as the Google Sheet; Date Paid and Still Owed are extras, and Note sits at the far right.
  { key: "truck_number", label: "Truck#", kind: "text", fixed: true },
  { key: "driver_name", label: "Driver", kind: "text", fixed: true },
  { key: "blocks", label: "Blocks / Loads", kind: "count" },
  { key: "load_pay", label: "Load Pay", kind: "money" },
  { key: "pct", label: "Rate", kind: "pct" },
  { key: "pct_amount", label: "%", kind: "calc" },
  { key: "fuel", label: "Fuel", kind: "money" },
  { key: "deduction", label: "Deduction", kind: "money" },
  { key: "credit", label: "Credit", kind: "money" },
  { key: "tolls", label: "Tolls", kind: "money" },
  { key: "driver_payment", label: "Driver Payed", kind: "money" },
  { key: "total", label: "Total", kind: "calc" },
  { key: "net", label: "Net", kind: "calc" },
  { key: "paid_amount", label: "Driver Payment", kind: "money" },
  { key: "status", label: "Status", kind: "status", fixed: true },
  { key: "paid_date", label: "Date Paid", kind: "date" },
  { key: "paid_method", label: "Paid by", kind: "method" },
  { key: "owed", label: "Still Owed", kind: "calc" },
  { key: "notes", label: "Note", kind: "notes" }
];

// Office staff rows: a name, what they're owed this week, and what was paid.
export const STAFF_COLUMNS = [
  { key: "driver_name", label: "Name", kind: "text" },
  { key: "driver_payment", label: "Pay", kind: "money" },
  { key: "paid_amount", label: "Paid", kind: "money" },
  { key: "status", label: "Status", kind: "status" },
  { key: "paid_date", label: "Date Paid", kind: "date" },
  { key: "paid_method", label: "Paid by", kind: "method" },
  { key: "owed", label: "Still Owed", kind: "calc" },
  { key: "notes", label: "Note", kind: "notes" }
];
export const isStaff = company => company?.kind === "staff";
/** Staff pay is simple: owed = pay − paid (the trucking formulas don't apply). */
export function computeStaff(line) {
  const dp = num(line.driver_payment), paid = num(line.paid_amount);
  const z = { blocks: 0, load_pay: 0, pct: 0, pct_amount: 0, fuel: 0, deduction: 0, tolls: 0, credit: 0, total: 0, net: 0 };
  return { ...z, driver_payment: dp, paid, paid_amount: paid, owed: round2(dp - paid) };
}

// How a payment was made. Card and payment-app payments are reported on 1099-K by that company, not on 1099-NEC.
export const PAID_METHODS = [
  ["cash", "Cash"], ["check", "Check"], ["ach", "Bank transfer (ACH)"], ["zelle", "Zelle"], ["wire", "Wire"],
  ["card", "Card"], ["payment_app", "Payment app (PayPal, Venmo…)"], ["other", "Other"]
];
export const methodLabel = v => PAID_METHODS.find(m => m[0] === v)?.[1] || "";

export const RECEIPT_STATUS = [
  ["not_received", "Not Received", "red"],
  ["partial", "Partially Received", "yellow"],
  ["received", "Received", "green"]
];
export const receiptInfo = v => RECEIPT_STATUS.find(s => s[0] === v) || RECEIPT_STATUS[0];
export const HIDEABLE = COLUMNS.filter(c => !c.fixed);

/** The percentage header for a group of lines: "12%" when they share one rate. */
export function pctLabel(lines, fallback) {
  const set = new Set(lines.map(l => Number(l.pct)));
  const p = set.size === 1 ? [...set][0] : set.size === 0 ? Number(fallback) : null;
  return p === null ? "%" : `${+p.toFixed(3)}%`;
}

export function visibleColumns(settings, manualDriverPayment) {
  const hidden = new Set(settings?.hidden_columns || []);
  return COLUMNS.filter(c => !hidden.has(c.key)).map(c =>
    c.key === "driver_payment" && !manualDriverPayment ? { ...c, kind: "calc" } : c);
}

export function sortLines(lines) {
  return [...lines].sort((a, b) =>
    (a.sort - b.sort)
    || String(a.truck_number || "~").localeCompare(String(b.truck_number || "~"), undefined, { numeric: true })
    || a.driver_name.localeCompare(b.driver_name));
}
// Trucking companies by their order; Office Staff always last.
export const sortCompanies = list => [...list].sort((a, b) =>
  ((a.kind === "staff") - (b.kind === "staff")) || (!a.active - !b.active) || (a.sort - b.sort) || a.name.localeCompare(b.name));

export function download(filename, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
