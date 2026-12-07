// Media storage. Uses R2 (env.MEDIA) when bound, otherwise D1 (chunked blobs). Keys look like "m/<owner>/<name>.jpg".
import * as db from "./db.js";
import { env } from "./runtime.js";

const CHUNK = 900 * 1024; // D1 rows must stay well below 2 MB

export async function put(key, bytes, mime = "application/octet-stream") {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const r2 = env() && env().MEDIA;
  if (r2) { await r2.put(key, u8, { httpMetadata: { contentType: mime } }); return key; }
  await db.run("DELETE FROM media_blobs WHERE key=?", [key]);
  for (let i = 0, part = 0; i < Math.max(u8.length, 1); i += CHUNK, part++) {
    await db.run("INSERT INTO media_blobs(key,part,mime,size,data,created_at) VALUES(?,?,?,?,?,?)",
      [key, part, mime, u8.length, Array.from(u8.slice(i, i + CHUNK)), db.now()]);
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
  for (const r of rows) { const d = r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data); out.set(d, off); off += d.length; }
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
