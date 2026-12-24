const base = (import.meta.env.VITE_SUPABASE_URL || "").trim();
const anon = (import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

export class ApplyError extends Error {
  constructor(code, fields) { super(code); this.code = code; this.fields = fields; }
}

async function call(body) {
  const multipart = body instanceof FormData;
  let res;
  try {
    res = await fetch(`${base}/functions/v1/apply`, {
      method: "POST", body: multipart ? body : JSON.stringify(body),
      headers: { apikey: anon, ...(multipart ? {} : { "Content-Type": "application/json" }) }
    });
  } catch { throw new ApplyError("offline"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApplyError(data.error || "server", data.fields);
  return data;
}

export const startSession = () => call({ action: "start" });
export const submitApplication = body => call({ ...body, action: "submit" });
export function uploadPhoto({ session, token }, kind, blob) {
  const f = new FormData();
  f.append("session", session);
  f.append("token", token);
  f.append("kind", kind);
  f.append("file", blob, `${kind}.jpg`);
  return call(f);
}

async function decode(file) {
  try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { /* older phones */ }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch { throw new ApplyError("not_a_photo"); } finally { URL.revokeObjectURL(url); }
}

function draw(img, w, h, max) {
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  const x = c.getContext("2d", { willReadFrequently: max < 1000 });
  x.fillStyle = "#fff";
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// Sharp text has strong edges. Compares each pixel with its neighbours (variance of the Laplacian).
function sharpness(c) {
  const { width: w, height: h } = c, d = c.getContext("2d").getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  let sum = 0, sq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    sum += v; sq += v * v; n++;
  }
  return sq / n - (sum / n) ** 2;
}

/** Turns any phone photo into a readable JPEG that uploads fast (and drops its GPS location data). */
export async function preparePhoto(file) {
  const img = await decode(file);
  const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
  if (Math.max(w, h) < 640 || Math.min(w, h) < 350) throw new ApplyError("too_small");
  const blurry = sharpness(draw(img, w, h, 700)) < 45;
  const blob = await new Promise(r => draw(img, w, h, 2200).toBlob(r, "image/jpeg", 0.86));
  img.close?.();
  if (!blob) throw new ApplyError("not_a_photo");
  return { blob, blurry };
}
