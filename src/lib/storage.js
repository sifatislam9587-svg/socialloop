// Media storage. Uses R2 (env.MEDIA) when bound, otherwise D1 (chunked blobs). Keys look like "m/<owner>/<name>.jpg".
import * as db from "./db.js";
import { env } from "./runtime.js";
import { b64, unb64 } from "./util.js";

const CHUNK = 700 * 1024; // D1 rows must stay well below 2 MB (stored as base64 text: ~1.33x)

export async function put(key, bytes, mime = "application/octet-stream") {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const r2 = env() && env().MEDIA;
  if (r2) { await r2.put(key, u8, { httpMetadata: { contentType: mime } }); return key; }
  await db.run("DELETE FROM media_blobs WHERE key=?", [key]);
  for (let i = 0, part = 0; i < Math.max(u8.length, 1); i += CHUNK, part++) {
    await db.run("INSERT INTO media_blobs(key,part,mime,size,data,created_at) VALUES(?,?,?,?,?,?)",
      [key, part, mime, u8.length, b64(u8.subarray(i, i + CHUNK)), db.now()]); // base64 text: far cheaper than a number array on the free CPU limit
  }
  return key;
}
/** -> { bytes: Uint8Array, mime, size } | null */
export async function get(key) {
  const r2 = env() && env().MEDIA;
  if (r2) {
    const o = await r2.get(key); if (!o) return null;
    return { bytes: new Uint8Array(await o.arrayBuffer()), mime: (o.httpMetadata && o.httpMetadata.contentType) || "application/octet-stream", size: o.size };
  }
  const rows = await db.q("SELECT part,mime,size,data FROM media_blobs WHERE key=? ORDER BY part", [key]);
  if (!rows.length) return null;
  const out = new Uint8Array(rows[0].size); let off = 0;
  for (const r of rows) { const d = typeof r.data === "string" ? unb64(r.data) : r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data); out.set(d, off); off += d.length; } // old rows may be byte arrays
  return { bytes: out, mime: rows[0].mime, size: rows[0].size };
}
export async function del(key) {
  const r2 = env() && env().MEDIA;
  if (r2) { await r2.delete(key); return; }
  await db.run("DELETE FROM media_blobs WHERE key=?", [key]);
}
export async function delPrefix(prefix) {
  const r2 = env() && env().MEDIA;
  if (r2) { let cursor; do { const l = await r2.list({ prefix, cursor }); if (l.objects.length) await r2.delete(l.objects.map((o) => o.key)); cursor = l.truncated ? l.cursor : null; } while (cursor); return; }
  await db.run("DELETE FROM media_blobs WHERE key LIKE ? ESCAPE '\\'", [prefix.replace(/[\\%_]/g, "\\$&") + "%"]);
}
export async function exists(key) {
  const r2 = env() && env().MEDIA;
  if (r2) return !!(await r2.head(key));
  return !!(await db.one("SELECT 1 x FROM media_blobs WHERE key=? LIMIT 1", [key]));
}
