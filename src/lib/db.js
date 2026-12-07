// D1 storage layer. Same function names as app/db.py, but async.
import DEFAULT_JSON from "./defaults.json" with { type: "json" };

export const DEFAULTS = DEFAULT_JSON.DEFAULTS;
export const DEFAULT_PLANS = DEFAULT_JSON.DEFAULT_PLANS;

let DB = null;
export function bind(d1) { DB = d1; }
export function raw() { return DB; }

const norm = (a) => (a || []).map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));
const stmt = (sql, args) => DB.prepare(sql).bind(...norm(args));

/** SELECT many -> array of plain objects */
export async function q(sql, args = []) { return (await stmt(sql, args).all()).results || []; }
/** SELECT one -> object | null */
export async function one(sql, args = []) { return (await stmt(sql, args).first()) || null; }
/** INSERT/UPDATE/DELETE -> last inserted row id */
export async function run(sql, args = []) { const r = await stmt(sql, args).run(); return r.meta.last_row_id; }
/** like run() but returns { changes, last_row_id } (Python: cursor.rowcount / lastrowid) */
export async function exec(sql, args = []) { const r = await stmt(sql, args).run(); return { changes: r.meta.changes, last_row_id: r.meta.last_row_id }; }
/** several statements in one round trip (atomic): batch([[sql, args], ...]) */
export async function batch(list) { return DB.batch(list.map(([s, a]) => stmt(s, a))); }

export const now = () => Math.floor(Date.now() / 1000);

export function jl(v, dflt = null) {
  if (v === null || v === undefined || v === "") return dflt;
  try { return JSON.parse(v); } catch { return dflt; }
}
export const jd = (v) => JSON.stringify(v);

export function deep_merge(base, over) {
  const out = JSON.parse(JSON.stringify(base));
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) out[k] = deep_merge(out[k], v);
    else out[k] = v;
  }
  return out;
}

export async function get_setting(owner, key, dflt = null) {
  const r = await one("SELECT value FROM settings WHERE owner_id=? AND key=?", [owner, key]);
  const val = r ? jl(r.value) : null;
  if (key in DEFAULTS) return deep_merge(DEFAULTS[key], val || {});
  return val !== null && val !== undefined ? val : dflt;
}
export async function set_setting(owner, key, value) {
  await run("INSERT INTO settings(owner_id,key,value) VALUES(?,?,?) ON CONFLICT(owner_id,key) DO UPDATE SET value=excluded.value", [owner, key, jd(value)]);
}
export async function log(owner, level, source, title, detail = "") {
  await run("INSERT INTO activity(owner_id,level,source,title,detail,created_at) VALUES(?,?,?,?,?,?)",
    [owner, level, source, title, String(detail ?? "").slice(0, 4000), now()]);
}
/** python: ensure default plans exist */
export async function seed_plans() {
  if (await one("SELECT id FROM plans LIMIT 1")) return;
  for (const p of DEFAULT_PLANS) {
    await run("INSERT INTO plans(id,name,tagline,price,is_free,features,max_accounts,highlight,active,sort) VALUES(?,?,?,?,?,?,?,?,1,?)",
      [p.id, p.name, p.tagline, p.price, p.is_free, jd(p.features), p.max_accounts, p.highlight, p.sort]);
  }
}
