// Auth helpers, token encryption (Fernet-compatible), sessions, plan logic. Same names as app/security.py (async).
import * as db from "./db.js";
import { env } from "./runtime.js";

export const ALL_PERMS = ["inbox", "leads", "customers", "orders", "products", "comments", "bot", "alerts", "connect", "business", "activity"];

const te = new TextEncoder(), td = new TextDecoder();
export function b64u(buf) {
  const b = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
  let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_");
}
export function b64uDecode(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function SECRET() {
  const s = env() && env().SECRET_KEY;
  if (!s) throw new Error("SECRET_KEY is not set (wrangler secret put SECRET_KEY)");
  return String(s).trim();
}
const sha256 = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s)));

let _fk = null, _fkFor = null;
async function fernetKeys() {
  const sec = SECRET();
  if (_fk && _fkFor === sec) return _fk;
  const key = await sha256("enc:" + sec); // Python: urlsafe_b64(sha256(...)) -> 32 bytes: [0:16]=signing, [16:32]=encryption
  const sign = await crypto.subtle.importKey("raw", key.slice(0, 16), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const aes = await crypto.subtle.importKey("raw", key.slice(16, 32), { name: "AES-CBC" }, false, ["encrypt", "decrypt"]);
  _fk = { sign, aes }; _fkFor = sec;
  return _fk;
}
/** Fernet-compatible encrypt (tokens written by the old Python app stay readable if SECRET_KEY is the same) */
export async function enc(text) {
  if (!text) return "";
  const { sign, aes } = await fernetKeys();
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, aes, te.encode(text)));
  const head = new Uint8Array(1 + 8 + 16 + ct.length);
  head[0] = 0x80;
  new DataView(head.buffer).setBigUint64(1, BigInt(Math.floor(Date.now() / 1000)));
  head.set(iv, 9); head.set(ct, 25);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", sign, head));
  const out = new Uint8Array(head.length + 32); out.set(head); out.set(mac, head.length);
  let s = ""; for (const x of out) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_"); // padded urlsafe base64 like Fernet
}
export async function dec(token) {
  if (!token) return "";
  try {
    const { sign, aes } = await fernetKeys();
    const raw = b64uDecode(token);
    if (raw[0] !== 0x80 || raw.length < 25 + 16 + 32) return "";
    const body = raw.slice(0, raw.length - 32), mac = raw.slice(raw.length - 32);
    if (!(await crypto.subtle.verify("HMAC", sign, mac, body))) return "";
    const pt = await crypto.subtle.decrypt({ name: "AES-CBC", iv: raw.slice(9, 25) }, aes, raw.slice(25, raw.length - 32));
    return td.decode(pt);
  } catch { return ""; }
}

// ---- passwords: PBKDF2-SHA256 (WebCrypto). Format  pbk$<iterations>$<salt>$<hash>
const PBK_ITER = () => Number((env() && env().PBKDF2_ITER) || 20000);
async function pbk(pw, salt, iter) {
  const k = await crypto.subtle.importKey("raw", te.encode(pw), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, k, 256));
}
export async function hash_pw(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16)); const it = PBK_ITER();
  return `pbk$${it}$${b64u(salt)}$${b64u(await pbk(pw, salt, it))}`;
}
export async function check_pw(h, pw) {
  if (!h || !h.startsWith("pbk$")) return false;
  const [, it, salt, want] = h.split("$");
  const got = b64u(await pbk(pw, b64uDecode(salt), Number(it)));
  let d = 0; for (let i = 0; i < Math.max(got.length, want.length); i++) d |= (got.charCodeAt(i) || 0) ^ (want.charCodeAt(i) || 0);
  return d === 0;
}
export function token(n = 24) { return b64u(crypto.getRandomValues(new Uint8Array(n))); }

// ---- signed session cookie  <payload>.<sig>
let _hk = null, _hkFor = null;
async function hmacKey() {
  const sec = SECRET();
  if (_hk && _hkFor === sec) return _hk;
  _hk = await crypto.subtle.importKey("raw", te.encode("sess:" + sec), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]); _hkFor = sec;
  return _hk;
}
export async function sign_session(obj) {
  const p = b64u(te.encode(JSON.stringify(obj)));
  return p + "." + b64u(await crypto.subtle.sign("HMAC", await hmacKey(), te.encode(p)));
}
export async function read_session(cookieVal) {
  try {
    if (!cookieVal) return null;
    const [p, sig] = cookieVal.split(".");
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(), b64uDecode(sig), te.encode(p)))) return null;
    const o = JSON.parse(td.decode(b64uDecode(p)));
    return o.exp && o.exp < db.now() ? null : o;
  } catch { return null; }
}

// ---- user / permissions
/** c is the request context (router already filled c.user). */
export async function current_user(c) { return c.user || null; }
export const owner_id = (u) => (!u ? null : u.role === "moderator" && u.owner_id ? u.owner_id : u.id);
export function has_perm(u, perm) {
  if (u.role === "admin" || u.role === "user") return true;
  return (db.jl(u.perms, []) || []).includes(perm);
}

// ---- plans
export async function expire_if_needed(oid) {
  const u = await db.one("SELECT id,plan_id,plan_expires FROM users WHERE id=?", [oid]);
  if (u && u.plan_id !== 1 && u.plan_expires && u.plan_expires < db.now()) {
    await db.run("UPDATE users SET plan_id=1, plan_expires=0 WHERE id=?", [oid]);
    await db.run("INSERT INTO notifications(owner_id,kind,title,body,link,created_at) VALUES(?,?,?,?,?,?)",
      [oid, "plan", "Your plan has expired", "You were moved to the Free plan. Renew to unlock AI automation again.", "#/plans", db.now()]);
    await db.log(oid, "warn", "billing", "Plan expired — downgraded to Free");
  }
}
export async function expire_all() {
  for (const r of await db.q("SELECT id FROM users WHERE plan_id!=1 AND plan_expires>0 AND plan_expires<?", [db.now()])) await expire_if_needed(r.id);
}
export async function plan_info(oid) {
  const u = (await db.one("SELECT plan_id,plan_expires,key_mode FROM users WHERE id=?", [oid])) || {};
  const p = (await db.one("SELECT * FROM plans WHERE id=?", [u.plan_id || 1])) || (await db.one("SELECT * FROM plans WHERE id=1"));
  const paid = !!(p && !p.is_free) && ((u.plan_expires || 0) > db.now());
  return { plan: p, is_paid: paid, expires: u.plan_expires || 0, key_mode: u.key_mode || "own" };
}
export async function user_public(u) {
  const oid = owner_id(u), pi = await plan_info(oid);
  return { id: u.id, name: u.name, email: u.email, role: u.role, avatar: u.avatar, owner_id: oid,
    perms: u.role !== "moderator" ? ALL_PERMS : (db.jl(u.perms, []) || []),
    plan: { id: pi.plan.id, name: pi.plan.name }, is_paid: pi.is_paid, plan_expires: pi.expires, key_mode: pi.key_mode };
}

// ---- tiny in-memory rate limiter (per isolate)
const _hits = new Map();
export function rate_limit(key, limit = 8, windowSec = 300) {
  const t = Date.now() / 1000;
  const arr = (_hits.get(key) || []).filter((x) => t - x < windowSec);
  if (arr.length >= limit) { _hits.set(key, arr); return false; }
  arr.push(t); _hits.set(key, arr); return true;
}
