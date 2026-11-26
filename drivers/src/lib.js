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
// Same project and same origin as the expenses site, so the stored session is shared.
export const supabase = configError ? null : createClient(url, anon);

/** Table or view in schema `fleet` (RLS-filtered to the signed-in company). */
export const fleet = table => supabase.schema("fleet").from(table);

export async function run(query) {
  const { data, error } = await query;
  if (error) throw new Error(friendly(error));
  return data;
}

export async function apiRpc(name, args = {}) {
  const { data, error } = await supabase.schema("api").rpc(name, args);
  if (error) throw new Error(friendly(error));
  return data;
}

export async function fleetRpc(name, args = {}) {
  const { data, error } = await supabase.schema("fleet").rpc(name, args);
  if (error) throw new Error(friendly(error));
  return data;
}

function friendly(error) {
  const m = error.message || String(error);
  if (/truck_unit_uq/.test(m)) return "Another truck already uses that unit number.";
  if (/driver_number_uq/.test(m)) return "Another driver already uses that driver number.";
  if (/row-level security|permission denied/i.test(m)) return "You don't have permission to make this change.";
  if (/cdl_state_check/.test(m)) return "CDL state must be a two-letter code, like NY.";
  if (/ssn_check/.test(m)) return "SSN must look like 123-45-6789.";
  if (/hiring_link_url_check/.test(m)) return "Website must start with https:// or http://";
  return m;
}

// ------------------------------------------------------------- statuses

export const HIRING = [
  ["complete", "Complete", "green"],
  ["pending", "Pending", "yellow"],
  ["incomplete", "Incomplete", "red"],
  ["not_required", "Not required", "gray"]
];
export const HIRING_COLS = [
  ["application", "Application"],
  ["drug_test", "Drug Test"],
  ["psp", "PSP"],
  ["mvr", "MVR"],
  ["clearinghouse", "Clearinghouse"]
];

const TRUCK_LABEL = {
  complete: ["Complete", "green"], valid: ["Valid", "green"], ready: ["Ready", "green"],
  cab: ["CAB", "green"], installed: ["Installed", "green"],
  temporary: ["Temp", "yellow"], pending: ["Pending", "yellow"], checking: ["Checking", "yellow"],
  expired: ["Expired", "red"], incomplete: ["Incomplete", "red"], not_ready: ["Not ready", "red"],
  no_registration: ["No registration", "red"], none: ["None", "red"], not_installed: ["Not installed", "red"],
  no_inspection: ["No inspection", "red"]
};
export const truckStatus = v => TRUCK_LABEL[v] || [v, "gray"];
export const hiringStatus = v => {
  const h = HIRING.find(x => x[0] === v);
  return h ? [h[1], h[2]] : [v, "gray"];
};
// Each truck column offers the words used in the sheet, grouped green → yellow → red.
export const TRUCK_COLS = [
  ["registration", "Registration", ["cab", "valid", "temporary", "pending", "no_registration", "expired"]],
  ["nys_inspection", "NY & KY", ["complete", "pending", "none", "expired"]],
  ["stickers", "Signs", ["installed", "pending", "not_installed"]],
  ["eld", "ELD", ["ready", "pending", "not_ready"]],
  ["inspection", "Inspection", ["valid", "checking", "pending", "expired", "no_inspection"]],
  ["insurance", "Insurance", ["valid", "temporary", "pending", "expired"]]
];

// ------------------------------------------------------------- formatting

export function fmtDate(d) {
  if (!d) return "";
  const [y, m, day] = d.split("-");
  return `${m}/${day}/${y}`;
}

/** "expired" | "soon" (within 30 days) | "" for an ISO date. */
export function expiryState(d) {
  if (!d) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = (new Date(`${d}T00:00:00`) - today) / 86400000;
  if (days < 0) return "expired";
  if (days <= 30) return "soon";
  return "";
}

export const maskSsn = last4 => (last4 ? `•••-••-${last4}` : "");
export const truckLabel = t => [t.unit_number, [t.year, t.make, t.model].filter(Boolean).join(" ")].filter(Boolean).join(" — ");

export function downloadCsv(filename, header, rows) {
  const esc = v => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [header, ...rows].map(r => r.map(esc).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const today = () => new Date().toISOString().slice(0, 10);
