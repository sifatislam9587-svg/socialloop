// Sign-up / sign-in (email+password and Google).  Port of app/routes_auth.py
import { get, post } from "../lib/http.js";
import * as db from "../lib/db.js";
import * as security from "../lib/security.js";
import { fetchT } from "../lib/runtime.js";
import { urlsafeToken } from "../lib/util.js";
import * as channels from "../channels.js";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const dget = (o, k, d) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : d);
const plen = (s) => [...String(s)].length;
const str = (v) => (v == null || v === false || v === "" || v === 0 ? "" : String(v));
const redir = (c, url) => c.redirect(url);
// Popup sign-in: after a successful login the small popup page just closes itself (the login page notices the new session and moves on).
const popupDone = (c, url) => new Response(
  `<!doctype html><meta charset="utf-8"><title>Signing in…</title><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px;color:#333">Signing you in…<script>var to=${JSON.stringify(url)};try{window.close()}catch(e){}setTimeout(function(){location.href=to},1500)</script>`,
  { headers: { "content-type": "text/html; charset=utf-8" } });

async function _platform() { return (await db.get_setting(0, "platform", {})) || {}; }

async function _google_creds(c) {
  const p = await _platform();
  const e = c.env || {};
  const cid = e.GOOGLE_CLIENT_ID || p.google_client_id || "";
  const sec = e.GOOGLE_CLIENT_SECRET || (await security.dec(p.google_client_secret_enc || ""));
  return [cid, sec];
}

async function _redirect_uri(c) {
  const base = (await channels.public_base()) || c.url.origin;
  return base + "/auth/google/callback";
}

async function _login(c, u) {
  await c.login(u.id);
  await db.run("UPDATE users SET last_login=? WHERE id=?", [db.now(), u.id]);
}

// short-lived signed cookie replacing Flask's session["g_state"]
const GCOOKIE = "sl_g";
async function setState(c, name, obj) {
  c.setCookie(name, await security.sign_session({ ...obj, exp: db.now() + 1800 }), { maxAge: 1800 });
}
async function popState(c, name) {
  const o = await security.read_session(c.cookie(name));
  c.setCookie(name, "", { maxAge: -1 });
  return o;
}

get("/api/auth/config", async (c) => {
  const p = await _platform();
  const [cid, sec] = await _google_creds(c);
  return { app_name: dget(p, "app_name", "Social Loop"), google: !!(cid && sec), signup_open: dget(p, "signup_open", true) };
});

post("/api/auth/signup", async (c) => {
  const p = await _platform();
  if (!dget(p, "signup_open", true)) return c.err("Sign-ups are currently closed", 403);
  if (!security.rate_limit("signup:" + (c.ip || ""), 10, 3600)) return c.err("Too many attempts, try again later", 429);
  const d = await c.body();
  const name = str(d.name).trim(), email = str(d.email).trim().toLowerCase(), pw = str(d.password);
  if (plen(name) < 2) return c.err("Please enter your name", 400);
  if (!EMAIL_RE.test(email)) return c.err("Please enter a valid email", 400);
  if (plen(pw) < 6) return c.err("Password must be at least 6 characters", 400);
  if (await db.one("SELECT id FROM users WHERE email=?", [email])) return c.err("An account with this email already exists", 409);
  const uid = await db.run("INSERT INTO users(name,email,pw_hash,role,plan_id,created_at,last_login) VALUES(?,?,?,?,?,?,?)",
    [name, email, await security.hash_pw(pw), "user", 1, db.now(), db.now()]);
  const u = await db.one("SELECT * FROM users WHERE id=?", [uid]);
  await _login(c, u);
  const admin = await db.one("SELECT id FROM users WHERE role='admin' LIMIT 1");
  if (admin) {
    await db.run("INSERT INTO notifications(owner_id,kind,title,body,link,created_at) VALUES(?,?,?,?,?,?)",
      [admin.id, "user", "New user signed up", `${name} <${email}>`, "#/users", db.now()]);
  }
  return { user: await security.user_public(u) };
});

post("/api/auth/login", async (c) => {
  const d = await c.body();
  const email = str(d.email).trim().toLowerCase(), pw = str(d.password);
  if (!security.rate_limit("login:" + email + (c.ip || ""), 8, 300)) return c.err("Too many attempts, wait a few minutes", 429);
  const u = await db.one("SELECT * FROM users WHERE email=?", [email]);
  if (!u || !(await security.check_pw(u.pw_hash, pw))) return c.err("Wrong email or password", 401);
  if (u.status === "blocked") return c.err("Your account has been blocked. Contact support.", 403);
  if (d.admin && u.role !== "admin") return c.err("Wrong email or password", 401);
  if (!d.admin && u.role === "admin") return c.err("This is an administrator account. Please sign in from the admin link.", 403);
  await _login(c, u);
  return { user: await security.user_public(u) };
});

post("/api/auth/logout", async (c) => {
  c.logout();
  return { ok: true };
});

get("/api/auth/me", async (c) => {
  let u = c.user;
  if (!u) return c.err("Not signed in", 401);
  await security.expire_if_needed(security.owner_id(u));
  u = await db.one("SELECT * FROM users WHERE id=?", [u.id]);
  let tz;
  try { tz = (await db.get_setting(security.owner_id(u), "bot")).timezone; if (tz === undefined) throw new Error("no tz"); } catch { tz = "Asia/Dhaka"; }
  return { user: await security.user_public(u), timezone: tz };
});

// ---------------------------------------------------------------- Google
get("/auth/google", async (c) => {
  const [cid, sec] = await _google_creds(c);
  if (!(cid && sec)) return redir(c, "/login?error=Google+sign-in+is+not+configured+yet");
  const state = urlsafeToken(16);
  await setState(c, GCOOKIE, { g_state: state, popup: c.args.get("popup") === "1" });
  const q = new URLSearchParams({ client_id: cid, redirect_uri: await _redirect_uri(c), response_type: "code", scope: "openid email profile", state, prompt: "select_account" });
  return redir(c, "https://accounts.google.com/o/oauth2/v2/auth?" + q.toString());
});

get("/auth/google/callback", async (c) => {
  const [cid, sec] = await _google_creds(c);
  const st = await popState(c, GCOOKIE);
  const popup = !!(st && st.popup);
  const done = (url) => (popup && !url.startsWith("/login") ? popupDone(c, url) : redir(c, url));
  if ((c.args.get("state") ?? null) !== ((st && st.g_state) ?? null) || !c.args.get("code")) return redir(c, "/login?error=Google+sign-in+failed");
  let info;
  try {
    const tr = await fetchT("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: c.args.get("code"), client_id: cid, client_secret: sec, redirect_uri: await _redirect_uri(c), grant_type: "authorization_code" }).toString(),
    }, 20);
    const t = await tr.json();
    if (!t || t.access_token == null) throw new Error("no access_token");
    const ir = await fetchT("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: "Bearer " + t.access_token } }, 20);
    info = await ir.json();
    if (!info || typeof info !== "object") throw new Error("bad userinfo");
  } catch {
    return redir(c, "/login?error=Google+sign-in+failed");
  }
  const email = str(info.email).toLowerCase();
  if (!email || !dget(info, "email_verified", true)) return redir(c, "/login?error=Google+email+not+verified");
  let u = await db.one("SELECT * FROM users WHERE email=?", [email]);
  if (u && u.status === "blocked") return redir(c, "/login?error=Your+account+is+blocked");
  if (!u) {
    if (!dget(await _platform(), "signup_open", true)) return redir(c, "/login?error=Sign-ups+are+closed");
    const uid = await db.run("INSERT INTO users(name,email,google_id,role,plan_id,avatar,created_at,last_login) VALUES(?,?,?,?,?,?,?,?)",
      [info.name || email.split("@")[0], email, info.sub ?? null, "user", 1, info.picture ?? null, db.now(), db.now()]);
    u = await db.one("SELECT * FROM users WHERE id=?", [uid]);
    const admin = await db.one("SELECT id FROM users WHERE role='admin' LIMIT 1");
    if (admin) {
      await db.run("INSERT INTO notifications(owner_id,kind,title,body,link,created_at) VALUES(?,?,?,?,?,?)",
        [admin.id, "user", "New user signed up (Google)", email, "#/users", db.now()]);
    }
  } else {
    await db.run("UPDATE users SET google_id=COALESCE(google_id,?), avatar=COALESCE(avatar,?) WHERE id=?", [info.sub ?? null, info.picture ?? null, u.id]);
  }
  await _login(c, u);
  return done(u.role === "admin" ? "/admin" : "/app");
});
