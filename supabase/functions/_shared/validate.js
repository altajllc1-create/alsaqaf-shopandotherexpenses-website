// The same checks run on the driver's phone and again on the server. Returns { field: problemCode }.
export const STATES = ("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND " +
  "OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY").split(" ");
export const REQUIRED_DOCS = ["cdl_front", "cdl_back", "ssn_card"];
export const DOC_KINDS = ["cdl_front", "cdl_back", "medical_front", "medical_back", "ssn_card"];

/** Arabic keyboards type ٠-٩; keep everything in 0-9. */
export const latinDigits = s => String(s ?? "")
  .replace(/[٠-٩]/g, c => c.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, c => c.charCodeAt(0) - 0x6f0);

export function phoneDigits(v) {
  const d = latinDigits(v).replace(/\D/g, "");
  return d.length === 11 && d[0] === "1" ? d.slice(1) : d;
}
export const formatPhone = d => (d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d);

/** "MM/DD/YYYY" → "YYYY-MM-DD", or null when it is not a real date. */
export function isoDate(v) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(latinDigits(v).trim());
  if (!m) return null;
  const [mo, d, y] = [+m[1], +m[2], +m[3]];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && y >= 1900 && y <= 2100 ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

export function checkInfo(f) {
  const e = {};
  const s = k => latinDigits(f[k]).trim();
  if (s("full_name").length < 3 || s("full_name").length > 120 || !/\S\s+\S/.test(s("full_name"))) e.full_name = "name";
  else if (/[^\p{Script=Latin}\p{M}\s.'’,-]/u.test(s("full_name"))) e.full_name = "latin"; // must match the CDL
  if (!/^[2-9]\d{9}$/.test(phoneDigits(f.phone))) e.phone = "phone";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s("email")) || s("email").length > 200) e.email = "email";
  if (s("address").length < 8 || s("address").length > 300) e.address = "address";
  if (!/^[A-Za-z0-9*\- ]{4,30}$/.test(s("cdl_number"))) e.cdl_number = "cdl_number";
  if (!STATES.includes(f.cdl_state)) e.cdl_state = "cdl_state";
  const today = new Date().toISOString().slice(0, 10);
  const exp = isoDate(f.cdl_expiration), dob = isoDate(f.date_of_birth);
  if (!exp) e.cdl_expiration = "date";
  else if (exp < today) e.cdl_expiration = "expired";
  if (!dob) e.date_of_birth = "date";
  else if (dob > `${+today.slice(0, 4) - 18}${today.slice(4)}`) e.date_of_birth = "age";
  else if (dob < `${+today.slice(0, 4) - 100}`) e.date_of_birth = "date";
  if (s("experience").length > 2000) e.experience = "long";
  return e;
}
