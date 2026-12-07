// Web Push (RFC 8030 / 8291 / 8292) with WebCrypto only. Port of app/push.py.
import * as db from "./lib/db.js";
import * as security from "./lib/security.js";
import { background, fetchT } from "./lib/runtime.js";

const te = new TextEncoder();
export const b64e = (b) => { const u = b instanceof Uint8Array ? b : new Uint8Array(b); let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export const b64d = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

const pemToDer = (pem) => Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
const derToPem = (der) => { let s = ""; for (const x of der) s += String.fromCharCode(x); return "-----BEGIN PRIVATE KEY-----\n" + btoa(s).replace(/(.{64})/g, "$1\n") + "\n-----END PRIVATE KEY-----\n"; };

let _vk = null;
/** -> [privateKey (CryptoKey), publicKeyB64url]; generated once and kept encrypted in platform settings (same format as the Python app: PKCS8 PEM) */
async function _vapid() {
  if (_vk) return _vk;
  const s = await db.get_setting(0, "vapid", null);
  let key;
  if (s && s.priv) {
    key = await crypto.subtle.importKey("pkcs8", pemToDer(await security.dec(s.priv)), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  } else {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
    await db.set_setting(0, "vapid", { priv: await security.enc(derToPem(der)) });
    key = kp.privateKey;
  }
  const jwk = await crypto.subtle.exportKey("jwk", key);
  _vk = [key, b64e(cat(new Uint8Array([4]), b64d(jwk.x), b64d(jwk.y)))];
  return _vk;
}
export async function public_key() { return (await _vapid())[1]; }

export async function _jwt(aud) {
  const [key] = await _vapid();
  const head = b64e(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64e(te.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:admin@socialloop.app" })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(`${head}.${claims}`))); // raw r||s
  return `${head}.${claims}.${b64e(sig)}`;
}

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}

/** RFC 8291 aes128gcm content encoding. as_key = optional {privateKey, publicKey} (tests), salt = optional 16 bytes */
export async function encrypt(p256dh, auth, payload, as_key = null, salt = null) {
  const ua_pub = b64d(p256dh), auth_secret = b64d(auth);
  const kp = as_key || (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]));
  const as_pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const ua_key = await crypto.subtle.importKey("raw", ua_pub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: ua_key }, kp.privateKey, 256));
  salt = salt || crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(auth_secret, shared, cat(te.encode("WebPush: info\0"), ua_pub, as_pub), 32);
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, cat(payload, new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([as_pub.length]), as_pub, ct); // record size 4096
}

export async function send_one(sub, data, ttl = 86400) {
  const ep = sub.endpoint, u = new URL(ep);
  const body = await encrypt(sub.p256dh, sub.auth, te.encode(JSON.stringify(data)));
  const h = { Authorization: `vapid t=${await _jwt(`${u.protocol}//${u.host}`)}, k=${await public_key()}`, "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream", TTL: String(ttl), Urgency: "high" };
  const r = await fetchT(ep, { method: "POST", headers: h, body }, 15);
  if (r.status === 404 || r.status === 410) { await db.run("DELETE FROM push_subs WHERE id=?", [sub.id]); return "gone"; }
  if (r.status >= 300) throw new Error(`push ${r.status}: ${(await r.text()).slice(0, 150)}`);
  return "sent";
}

export async function prefs(owner) { return db.get_setting(owner, "push"); }

/** Send a phone notification to every device of this owner (if that event is enabled). */
export async function to_owner(owner, event, title, body = "", link = "", tag = null, wait = false) {
  let subs;
  try {
    subs = await db.q("SELECT * FROM push_subs WHERE owner_id=?", [owner]);
    if (!subs.length) return;
    const ev = (await prefs(owner)).events;
    if (ev[event] === false || ev[event] === 0) return; // python: events.get(event, True)
  } catch { return; }
  const data = { title: String(title).slice(0, 80), body: String(body).slice(0, 200), link: link || "#/dashboard", tag: tag || event, event };
  const work = (async () => {
    for (const s of subs) { try { await send_one(s, data); } catch (e) { await db.log(owner, "warning", "push", "Phone notification failed", String(e && e.message || e)); } }
  })();
  if (wait) await work; else background(work);
}
