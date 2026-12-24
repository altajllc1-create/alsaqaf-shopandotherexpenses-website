// The Drivers & Fleet site is English only. These keep Applications.jsx the same as on the SMY site, where it is also Arabic.
export const getLang = () => "en";
export const tr = (text, ...args) => (typeof text === "string" ? text.replace(/\{(\d)\}/g, (_, i) => args[i] ?? "") : text);
export const ltr = s => s;
