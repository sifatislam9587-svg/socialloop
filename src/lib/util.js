// Small shared helpers (replace odds and ends of Python's stdlib used across routes).
export const like = (s) => "%" + String(s).replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_") + "%";

/** python page_args(default, cap) -> [limit, offset]; c = request ctx */
export function page_args(c, dflt = 50, cap = 200) {
  const lim = parseInt(c.args.get("limit", dflt), 10), off = parseInt(c.args.get("offset", 0), 10);
  if (Number.isNaN(lim) || Number.isNaN(off)) return [dflt, 0];
  return [Math.min(Math.max(lim, 1), cap), Math.max(off, 0)];
}
const csvCell = (v) => { const s = v === null || v === undefined ? "" : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
/** CSV download Response with UTF-8 BOM (Excel friendly) */
export function csv_response(rows, header, name) {
  const body = "\ufeff" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename=${name}` } });
}
/** Block SSRF: http/https only, no literal private/loopback hosts (Workers cannot reach private IPs anyway). */
export function safe_public_url(url) {
  try {
    const u = new URL(url);
    if (!["http:", "https:"].includes(u.protocol) || !u.hostname) return false;
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h === "::1" || h === "[::1]") return false;
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
    if (m) { const [a, b] = [+m[1], +m[2]];
      if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224) return false; }
    if (h.startsWith("[") || h.includes(":")) return false;
    return true;
  } catch { return false; }
}
export const urlsafeToken = (n = 24) => { const b = crypto.getRandomValues(new Uint8Array(n)); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export const randHex = (n = 16) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, "0")).join("");
export const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => { const bin = atob(s), n = bin.length, out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = bin.charCodeAt(i); return out; };
export const mimeExt = (mime) => ({ "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/ogg": ".ogg", "audio/webm": ".webm", "audio/wav": ".wav", "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov", "application/pdf": ".pdf" }[(mime || "").split(";")[0].trim().toLowerCase()] || ".bin");
export const extMime = (name) => ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", webm: "video/webm", wav: "audio/wav", mp4: "video/mp4", mov: "video/quicktime", pdf: "application/pdf", svg: "image/svg+xml" }[String(name).split(".").pop().toLowerCase()] || "application/octet-stream");
/** Python truthiness: [] {} "" 0 null undefined are falsy (JS treats [] and {} as truthy!) */
export const truthy = (v) => (Array.isArray(v) ? v.length > 0 : v && typeof v === "object" ? Object.keys(v).length > 0 : !!v);
/** Python round(x, n) (banker's rounding) */
export function pyround(x, n = 0) {
  const m = 10 ** n, v = x * m, r = Math.round(v);
  return (Math.abs(v % 1) === 0.5 ? 2 * Math.round(v / 2) : r) / m;
}
