// Tiny Flask-like router. Patterns use Flask syntax: /api/orders/<int:oid>, /uploads/<path:p>, /x/<name>
import * as db from "./db.js";
import * as sec from "./security.js";

const routes = [];
export function route(method, pattern, handler, opts = {}) {
  const names = [];
  const rx = new RegExp("^" + pattern.replace(/<(?:(int|path|string):)?(\w+)>/g, (_, t, n) => {
    names.push([n, t === "int"]);
    return t === "path" ? "(.+)" : t === "int" ? "(\\d+)" : "([^/]+)";
  }) + "/?$");
  const methods = (Array.isArray(method) ? method : [method]).map((m) => m.toUpperCase());
  routes.push({ methods, rx, names, handler, opts });
}
export const get = (p, h, o) => route("GET", p, h, o);
export const post = (p, h, o) => route("POST", p, h, o);
export const put = (p, h, o) => route("PUT", p, h, o);
export const del = (p, h, o) => route("DELETE", p, h, o);
export const patch = (p, h, o) => route("PATCH", p, h, o);

class Args {
  constructor(sp) { this.sp = sp; }
  get(k, d = null) { const v = this.sp.get(k); return v === null ? d : v; }
  getlist(k) { return this.sp.getAll(k); }
  has(k) { return this.sp.has(k); }
  keys() { return [...this.sp.keys()]; }
  toObject() { return Object.fromEntries(this.sp.entries()); }
}

export const COOKIE = "sl_session";
export class Ctx {
  constructor(req, env, ctx) {
    this.req = req; this.env = env; this.exec = ctx; this.url = new URL(req.url); this.method = req.method.toUpperCase();
    this.args = new Args(this.url.searchParams); this.params = {}; this.user = null; this.owner = null;
    this.headers = req.headers; this._cookies = []; this._body = undefined;
    this.ip = req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "0.0.0.0";
    this.secure = this.url.protocol === "https:";
  }
  /** parsed JSON body or {} (like Flask get_json(silent=True) or {}) */
  async body() {
    if (this._body === undefined) { try { this._body = (await this.req.clone().json()) || {}; } catch { this._body = {}; } }
    return this._body;
  }
  async form() { try { return await this.req.formData(); } catch { return new FormData(); } }
  async text() { try { return await this.req.text(); } catch { return ""; } }
  async bytes() { return new Uint8Array(await this.req.arrayBuffer()); }
  cookie(name) {
    const m = (this.headers.get("cookie") || "").split(/;\s*/).find((x) => x.startsWith(name + "="));
    return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
  }
  setCookie(name, value, { maxAge = 0, httpOnly = true, sameSite = "Lax", path = "/" } = {}) {
    let s = `${name}=${encodeURIComponent(value)}; Path=${path}; SameSite=${sameSite}`;
    if (httpOnly) s += "; HttpOnly";
    if (this.secure) s += "; Secure";
    if (maxAge) s += `; Max-Age=${maxAge}`;
    this._cookies.push(s);
  }
  async login(uid) { this.setCookie(COOKIE, await sec.sign_session({ uid, exp: db.now() + 30 * 86400 }), { maxAge: 30 * 86400 }); }
  logout() { this.setCookie(COOKIE, "", { maxAge: -1 }); this._cookies[this._cookies.length - 1] += "; Expires=Thu, 01 Jan 1970 00:00:00 GMT"; }
  json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
  }
  err(msg, code = 400, extra = {}) { return this.json({ error: msg, ...extra }, code); }
  text_(body, status = 200, headers = {}) { return new Response(body, { status, headers }); }
  redirect(url, code = 302) { return new Response(null, { status: code, headers: { location: url } }); }
}

function wrapResult(c, r) {
  if (r instanceof Response) return r;
  if (Array.isArray(r) && r.length >= 2 && typeof r[1] === "number") return c.json(r[0], r[1], r[2] || {});
  if (r === undefined || r === null) return c.json({ ok: true });
  if (typeof r === "string") return new Response(r, { headers: { "content-type": "text/html; charset=utf-8" } });
  return c.json(r);
}

function finish(c, res) {
  const h = new Headers(res.headers);
  for (const s of c._cookies) h.append("set-cookie", s);
  if (!h.has("x-content-type-options")) h.set("x-content-type-options", "nosniff");
  if (!h.has("x-frame-options")) h.set("x-frame-options", "SAMEORIGIN");
  if (!h.has("referrer-policy")) h.set("referrer-policy", "same-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

/** returns Response or null when nothing matches */
export async function dispatch(req, env, execCtx) {
  const c = new Ctx(req, env, execCtx);
  const path = c.url.pathname;
  for (const r of routes) {
    if (!r.methods.includes(c.method)) continue;
    const m = r.rx.exec(path);
    if (!m) continue;
    r.names.forEach(([n, isInt], i) => { c.params[n] = isInt ? Number(m[i + 1]) : decodeURIComponent(m[i + 1]); });
    try {
      const sess = await sec.read_session(c.cookie(COOKIE));
      if (sess && sess.uid) {
        const u = await db.one("SELECT * FROM users WHERE id=?", [sess.uid]);
        c.user = u && u.status !== "blocked" ? u : null;
      }
      c.owner = sec.owner_id(c.user);
      const a = r.opts.auth;
      if (a) {
        const mutating = ["POST", "PUT", "DELETE", "PATCH"].includes(c.method);
        if (a === "admin") {
          if (!c.user || c.user.role !== "admin") return finish(c, c.err("Admin only", 403));
          if (mutating && !req.headers.get("x-sl")) return finish(c, c.err("Bad request", 400));
        } else {
          if (!c.user) return finish(c, c.err("Please sign in", 401));
          if (typeof a === "string" && !sec.has_perm(c.user, a)) return finish(c, c.err("You don't have permission for this section", 403));
          if (mutating && !req.headers.get("x-sl")) return finish(c, c.err("Bad request", 400));
          await sec.expire_if_needed(c.owner);
        }
      }
      if (r.opts.paid && !(await sec.plan_info(c.owner)).is_paid)
        return finish(c, c.err("This feature is locked on the Free plan. Upgrade to Pro to unlock.", 402, { locked: true }));
      return finish(c, wrapResult(c, await r.handler(c)));
    } catch (e) {
      console.error("route error", c.method, path, e && e.stack || e);
      return finish(c, c.err("Something went wrong on the server", 500));
    }
  }
  return null;
}
