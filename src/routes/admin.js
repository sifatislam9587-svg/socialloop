// Super-admin panel API (/api/admin/*).  Port of app/routes_admin.py
import { get, post, put, del } from "../lib/http.js";
import * as db from "../lib/db.js";
import * as security from "../lib/security.js";
import * as storage from "../lib/storage.js";
import * as ai from "../ai.js";
import * as notify from "../notify.js";
import { PROVIDERS, public_catalog } from "../catalog.js";
import { like, page_args, truthy } from "../lib/util.js";

const A = { auth: "admin" };
const MASK = "••••••••";
const OWNED_TABLES = ["connections", "ai_connections", "customers", "messages", "orders", "products", "faqs", "comments", "jobs", "hooks",
  "notifications", "activity", "ai_usage", "settings"];
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const _day = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
const lastDays = (n) => { const out = []; for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)); return out; };
const toInt = (v, d = 0) => { const n = parseInt(v, 10); return Number.isNaN(n) ? d : n; };
const toNum = (v) => { const n = parseFloat(v); return Number.isNaN(n) ? 0 : n; };

// ================================================================ overview
get("/api/admin/overview", async () => {
  const now = db.now();
  const users = await db.one("SELECT COUNT(*) total, SUM(status='blocked') blocked, SUM(plan_id!=1 AND plan_expires>?) pro FROM users WHERE role='user'", [now]);
  const total = users.total || 0, pro = users.pro || 0;
  const pending = (await db.one("SELECT COUNT(*) n FROM payments WHERE status='pending'")).n;
  const revenue = (await db.one("SELECT COALESCE(SUM(amount),0) t FROM payments WHERE status='approved'")).t;
  const month_rev = (await db.one("SELECT COALESCE(SUM(amount),0) t FROM payments WHERE status='approved' AND decided_at>?", [now - 30 * 86400])).t;
  const dist = await db.q(`SELECT p.name, COUNT(u.id) n FROM plans p LEFT JOIN users u ON u.plan_id=p.id AND u.role='user'
                           AND (p.is_free=1 OR u.plan_expires>?) GROUP BY p.id ORDER BY p.sort`, [now]);
  const signups = {};
  for (const r of await db.q("SELECT created_at FROM users WHERE role='user' AND created_at>?", [now - 30 * 86400])) { const k = _day(r.created_at); signups[k] = (signups[k] || 0) + 1; }
  const days = lastDays(30);
  const plat = await db.one("SELECT COALESCE(SUM(tokens_in+tokens_out),0) t, COUNT(*) n FROM ai_usage WHERE source='platform'");
  const own = await db.one("SELECT COALESCE(SUM(tokens_in+tokens_out),0) t, COUNT(*) n FROM ai_usage WHERE source='own'");
  const hb = (((await db.get_setting(0, "heartbeat", {})) || {}).t) || 0;
  return {
    users: { total, pending_approval: pending, pro, free: Math.max(total - pro, 0), blocked: users.blocked || 0 },
    revenue: { total: revenue, last30: month_rev }, distribution: dist,
    signups: { days, values: days.map((d) => signups[d] || 0) },
    accounts: await db.one("SELECT COUNT(*) n, SUM(platform='facebook') fb, SUM(platform='instagram') ig, SUM(platform='whatsapp') wa FROM connections"),
    messages_today: (await db.one("SELECT COUNT(*) n FROM messages WHERE created_at>?", [now - 86400])).n,
    ai: { platform_tokens: plat.t, platform_calls: plat.n, own_tokens: own.t, own_calls: own.n },
    worker_ok: now - hb < 150,  // cron beats once a minute
    errors24: (await db.one("SELECT COUNT(*) n FROM activity WHERE level='error' AND created_at>?", [now - 86400])).n,
    recent_users: await db.q("SELECT id,name,email,created_at,plan_id FROM users WHERE role='user' ORDER BY id DESC LIMIT 6"),
  };
}, A);

// ================================================================ users
async function _user_rows(where, args, lim, off) {
  const now = db.now();
  const rows = await db.q(`SELECT u.id,u.name,u.email,u.status,u.plan_id,u.plan_expires,u.key_mode,u.created_at,u.last_login,u.avatar,
      (SELECT name FROM plans WHERE id=u.plan_id) plan_name,
      (SELECT COUNT(*) FROM connections WHERE owner_id=u.id) accounts,
      (SELECT COUNT(*) FROM customers WHERE owner_id=u.id) customers,
      (SELECT COUNT(*) FROM orders WHERE owner_id=u.id) orders,
      (SELECT COALESCE(SUM(tokens_in+tokens_out),0) FROM ai_usage WHERE owner_id=u.id AND source='platform') platform_tokens,
      (SELECT COALESCE(SUM(tokens_in+tokens_out),0) FROM ai_usage WHERE owner_id=u.id AND source='own') own_tokens,
      (SELECT COUNT(*) FROM payments WHERE user_id=u.id AND status='pending') pending_payment
      FROM users u WHERE ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`, [...args, lim, off]);
  for (const r of rows) r.is_paid = r.plan_id !== 1 && r.plan_expires > now;
  return rows;
}

get("/api/admin/users", async (c) => {
  const where = ["u.role='user'"], args = [];
  const f = c.args.get("filter"), now = db.now();
  if (f === "pro") { where.push("u.plan_id!=1 AND u.plan_expires>?"); args.push(now); }
  else if (f === "free") { where.push("(u.plan_id=1 OR u.plan_expires<=?)"); args.push(now); }
  else if (f === "blocked") where.push("u.status='blocked'");
  else if (f === "pending") where.push("EXISTS (SELECT 1 FROM payments p WHERE p.user_id=u.id AND p.status='pending')");
  else if (f === "platform_key") where.push("u.key_mode='platform'");
  else if (f === "own_key") where.push("u.key_mode='own'");
  const q = (c.args.get("q") || "").trim();
  if (q) { where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')"); args.push(like(q), like(q)); }
  const w = where.join(" AND ");
  const [lim, off] = page_args(c, 25);
  const total = (await db.one(`SELECT COUNT(*) n FROM users u WHERE ${w}`, args)).n;
  return { items: await _user_rows(w, args, lim, off), total };
}, A);

get("/api/admin/users/<int:uid>", async (c) => {
  const uid = c.params.uid;
  const rows = await _user_rows("u.id=?", [uid], 1, 0);
  if (!rows.length) return c.err("Not found", 404);
  return {
    user: rows[0],
    connections: await db.q("SELECT id,platform,name,picture,status,mode,last_event_at,last_error,created_at FROM connections WHERE owner_id=?", [uid]),
    payments: await db.q("SELECT p.*, (SELECT name FROM plans WHERE id=p.plan_id) plan_name FROM payments p WHERE user_id=? ORDER BY id DESC LIMIT 20", [uid]),
    ai_connections: await db.q("SELECT provider,model,is_active FROM ai_connections WHERE owner_id=?", [uid]),
    moderators: await db.q("SELECT id,name,email,status FROM users WHERE owner_id=? AND role='moderator'", [uid]),
  };
}, A);

put("/api/admin/users/<int:uid>", async (c) => {
  const uid = c.params.uid;
  const u = await db.one("SELECT * FROM users WHERE id=? AND role='user'", [uid]);
  if (!u) return c.err("Not found", 404);
  const d = await c.body();
  if (d.status === "active" || d.status === "blocked") {
    await db.run("UPDATE users SET status=? WHERE id=?", [d.status, uid]);
    await db.run("UPDATE users SET status=? WHERE owner_id=? AND role='moderator'", [d.status, uid]);
  }
  if (d.key_mode === "own" || d.key_mode === "platform") await db.run("UPDATE users SET key_mode=? WHERE id=?", [d.key_mode, uid]);
  if (d.plan_id !== undefined && d.plan_id !== null) {
    const p = await db.one("SELECT * FROM plans WHERE id=?", [d.plan_id]);
    if (!p) return c.err("Unknown plan");
    if (p.is_free) await db.run("UPDATE users SET plan_id=1, plan_expires=0 WHERE id=?", [uid]);
    else {
      const months = Math.max(toInt(d.months || 1, 1), 1);
      const base = u.plan_id === p.id ? Math.max(db.now(), u.plan_expires) : db.now();
      await db.run("UPDATE users SET plan_id=?, plan_expires=? WHERE id=?", [p.id, base + months * 30 * 86400, uid]);
      await notify.notify(uid, "plan", `${p.name} plan activated`, `Your plan is active for ${months} month(s).`, "#/plans");
    }
  }
  if (d.name) await db.run("UPDATE users SET name=? WHERE id=?", [String(d.name).trim().slice(0, 80), uid]);
  if (d.new_password) {
    if ([...String(d.new_password)].length < 6) return c.err("Password must be at least 6 characters");
    await db.run("UPDATE users SET pw_hash=? WHERE id=?", [await security.hash_pw(d.new_password), uid]);
  }
  return { ok: true };
}, A);

post("/api/admin/users", async (c) => {
  const d = await c.body();
  const email = String(d.email || "").trim().toLowerCase();
  if (!email || [...String(d.password || "")].length < 6 || !String(d.name || "").trim()) return c.err("Name, email and a password of 6+ characters are required");
  if (await db.one("SELECT id FROM users WHERE email=?", [email])) return c.err("Email already registered", 409);
  await db.run("INSERT INTO users(name,email,pw_hash,role,plan_id,created_at) VALUES(?,?,?,?,1,?)", [String(d.name).trim(), email, await security.hash_pw(d.password), "user", db.now()]);
  return { ok: true };
}, A);

export async function purge_user(uid) {
  const ids = [uid, ...(await db.q("SELECT id FROM users WHERE owner_id=?", [uid])).map((r) => r.id)];
  for (const i of ids) {
    for (const t of OWNED_TABLES) await db.run(`DELETE FROM ${t} WHERE owner_id=?`, [i]);
    await db.run("DELETE FROM payments WHERE user_id=?", [i]);
    await db.run("DELETE FROM users WHERE id=?", [i]);
    try { await storage.delPrefix(`m/${i}/`); } catch { /* ignore */ }
  }
}

del("/api/admin/users/<int:uid>", async (c) => {
  if (await db.one("SELECT id FROM users WHERE id=? AND role='user'", [c.params.uid])) await purge_user(c.params.uid);
  return { ok: true };
}, A);

post("/api/admin/users/bulk", async (c) => {
  const d = await c.body(), ids = [];
  for (const x of d.ids || []) { const i = toInt(x, -1); if (i >= 0 && await db.one("SELECT id FROM users WHERE id=? AND role='user'", [i])) ids.push(i); }
  const act = d.action;
  for (const i of ids) {
    if (act === "delete") await purge_user(i);
    else if (act === "block" || act === "unblock") await db.run("UPDATE users SET status=? WHERE id=? OR owner_id=?", [act === "block" ? "blocked" : "active", i, i]);
  }
  return { ok: true, count: ids.length };
}, A);

del("/api/admin/connections/<int:cid>", async (c) => {
  await db.run("UPDATE customers SET conn_id=NULL WHERE conn_id=?", [c.params.cid]);
  await db.run("DELETE FROM connections WHERE id=?", [c.params.cid]);
  return { ok: true };
}, A);

// ================================================================ payments
get("/api/admin/payments", async (c) => {
  const where = ["1=1"], args = [];
  const st = c.args.get("status");
  if (["pending", "approved", "rejected"].includes(st)) { where.push("p.status=?"); args.push(st); }
  const q = (c.args.get("q") || "").trim();
  if (q) { where.push("(p.txn_id LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR p.sender LIKE ? ESCAPE '\\')"); args.push(like(q), like(q), like(q), like(q)); }
  const [lim, off] = page_args(c, 30);
  const rows = await db.q(`SELECT p.*, u.name user_name, u.email user_email, (SELECT name FROM plans WHERE id=p.plan_id) plan_name
                           FROM payments p JOIN users u ON u.id=p.user_id WHERE ${where.join(" AND ")} ORDER BY p.id DESC LIMIT ? OFFSET ?`, [...args, lim, off]);
  const counts = {};
  for (const r of await db.q("SELECT status, COUNT(*) n FROM payments GROUP BY status")) counts[r.status] = r.n;
  return { items: rows, counts };
}, A);

post("/api/admin/payments/<int:pid>/approve", async (c) => {
  const pid = c.params.pid;
  const p = await db.one("SELECT * FROM payments WHERE id=?", [pid]);
  if (!p) return c.err("Not found", 404);
  if (p.status === "approved") return { ok: true };
  const u = await db.one("SELECT * FROM users WHERE id=?", [p.user_id]);
  const plan = await db.one("SELECT * FROM plans WHERE id=?", [p.plan_id]);
  const base = u.plan_id === plan.id ? Math.max(db.now(), u.plan_expires) : db.now();
  const exp = base + p.months * 30 * 86400;
  await db.run("UPDATE users SET plan_id=?, plan_expires=?, key_mode=? WHERE id=?", [plan.id, exp, p.key_mode || u.key_mode, u.id]);
  await db.run("UPDATE payments SET status='approved', decided_at=? WHERE id=?", [db.now(), pid]);
  await notify.notify(u.id, "plan", `🎉 ${plan.name} plan approved`, `Your ${plan.name} plan is active for ${p.months} month(s). AI automation is now unlocked.`, "#/plans");
  return { ok: true };
}, A);

post("/api/admin/payments/<int:pid>/reject", async (c) => {
  const pid = c.params.pid;
  const p = await db.one("SELECT * FROM payments WHERE id=?", [pid]);
  if (!p) return c.err("Not found", 404);
  const note = String((await c.body()).note || "").trim().slice(0, 200);
  await db.run("UPDATE payments SET status='rejected', note=?, decided_at=? WHERE id=?", [note, db.now(), pid]);
  await notify.notify(p.user_id, "plan", "Membership request rejected", note || "We could not verify your payment. Please check the Transaction ID and try again.", "#/plans");
  return { ok: true };
}, A);

post("/api/admin/payments/<int:pid>/pending", async (c) => {
  await db.run("UPDATE payments SET status='pending', decided_at=NULL WHERE id=?", [c.params.pid]);
  return { ok: true };
}, A);

del("/api/admin/payments/<int:pid>", async (c) => {
  await db.run("DELETE FROM payments WHERE id=?", [c.params.pid]);
  return { ok: true };
}, A);

// ================================================================ plans
async function _plan_out(p) {
  p.features = db.jl(p.features, []);
  p.users = (await db.one("SELECT COUNT(*) n FROM users WHERE plan_id=? AND role='user'", [p.id])).n;
  return p;
}
get("/api/admin/plans", async () => {
  const items = [];
  for (const p of await db.q("SELECT * FROM plans ORDER BY sort,id")) items.push(await _plan_out(p));
  return { items };
}, A);

function _plan_fields(d, existing = null) {
  let feats = d.features;
  if (typeof feats === "string") feats = feats.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return [String(d.name || (existing || {}).name || "Plan").slice(0, 60), String(d.tagline || "").slice(0, 140), toNum(d.price || 0),
    db.jd(feats || []), toInt(d.max_accounts || 0), d.highlight ? 1 : 0, d.active === false ? 0 : 1, toInt(d.sort || 0)];
}

post("/api/admin/plans", async (c) => {
  const [n, t, pr, f, mx, hl, ac, so] = _plan_fields(await c.body());
  const pid = await db.run("INSERT INTO plans(name,tagline,price,is_free,features,max_accounts,highlight,active,sort) VALUES(?,?,?,0,?,?,?,?,?)", [n, t, pr, f, mx, hl, ac, so]);
  return { ok: true, id: pid };
}, A);

put("/api/admin/plans/<int:pid>", async (c) => {
  const pid = c.params.pid;
  const p = await db.one("SELECT * FROM plans WHERE id=?", [pid]);
  if (!p) return c.err("Not found", 404);
  let [n, t, pr, f, mx, hl, ac, so] = _plan_fields(await c.body(), p);
  if (p.is_free) { pr = 0; ac = 1; }
  await db.run("UPDATE plans SET name=?,tagline=?,price=?,features=?,max_accounts=?,highlight=?,active=?,sort=? WHERE id=?", [n, t, pr, f, mx, hl, ac, so, pid]);
  return { ok: true };
}, A);

del("/api/admin/plans/<int:pid>", async (c) => {
  const pid = c.params.pid;
  const p = await db.one("SELECT * FROM plans WHERE id=?", [pid]);
  if (!p || p.is_free) return c.err("The Free plan cannot be deleted");
  await db.run("UPDATE users SET plan_id=1, plan_expires=0 WHERE plan_id=? AND role!='admin'", [pid]);
  await db.run("DELETE FROM plans WHERE id=?", [pid]);
  return { ok: true };
}, A);

// ================================================================ AI usage
get("/api/admin/ai-usage", async (c) => {
  const now = db.now();
  let days = toInt(c.args.get("days", 30), 30);
  days = Math.min(Math.max(days, 1), 365);
  const since = now - days * 86400, src = c.args.get("source");
  const [sf, sa] = src === "platform" || src === "own" ? ["AND a.source=?", [src]] : ["", []];
  const per_user = await db.q(`SELECT u.id,u.name,u.email,u.key_mode, COUNT(a.id) calls, COALESCE(SUM(a.tokens_in),0) tin, COALESCE(SUM(a.tokens_out),0) tout,
      COALESCE(SUM(CASE WHEN a.source='platform' THEN a.tokens_in+a.tokens_out END),0) platform_tokens,
      COALESCE(SUM(CASE WHEN a.source='own' THEN a.tokens_in+a.tokens_out END),0) own_tokens, MAX(a.created_at) last_used
      FROM users u JOIN ai_usage a ON a.owner_id=u.id AND a.created_at>? ${sf} WHERE u.role='user' GROUP BY u.id ORDER BY (tin+tout) DESC LIMIT 200`, [since, ...sa]);
  const by_model = await db.q(`SELECT provider,model,source,COUNT(*) calls, SUM(tokens_in+tokens_out) tokens FROM ai_usage a WHERE created_at>? ${sf} GROUP BY provider,model,source ORDER BY tokens DESC LIMIT 30`, [since, ...sa]);
  const by_kind = await db.q(`SELECT kind, COUNT(*) calls, SUM(tokens_in+tokens_out) tokens FROM ai_usage a WHERE created_at>? ${sf} GROUP BY kind`, [since, ...sa]);
  const series = {};
  for (const r of await db.q(`SELECT created_at,source,tokens_in+tokens_out t FROM ai_usage a WHERE created_at>? ${sf}`, [since, ...sa])) {
    const k = _day(r.created_at); (series[k] ||= [0, 0])[r.source === "platform" ? 0 : 1] += r.t;
  }
  const keys = lastDays(days);
  const total = await db.one(`SELECT COUNT(*) calls, COALESCE(SUM(tokens_in+tokens_out),0) tokens FROM ai_usage a WHERE created_at>? ${sf}`, [since, ...sa]);
  return { per_user, by_model, by_kind, total, series: { keys, platform: keys.map((k) => (series[k] || [0, 0])[0]), own: keys.map((k) => (series[k] || [0, 0])[1]) } };
}, A);

// ================================================================ platform settings
async function _platform_public() {
  const p = (await db.get_setting(0, "platform", {})) || {}, pa = (await db.get_setting(0, "platform_ai", {})) || {};
  return {
    app_name: p.app_name ?? "Social Loop", signup_open: p.signup_open ?? true, public_url: p.public_url ?? "",
    meta_app_id: p.meta_app_id ?? "", ig_app_id: p.ig_app_id ?? "", ig_app_secret: p.ig_app_secret_enc ? MASK : "", wa_config_id: p.wa_config_id ?? "", meta_app_secret: p.meta_app_secret_enc ? MASK : "", meta_verify_token: p.meta_verify_token ?? "",
    google_client_id: p.google_client_id ?? "", google_client_secret: p.google_client_secret_enc ? MASK : "",
    bkash_number: p.bkash_number ?? "", nagad_number: p.nagad_number ?? "", pay_note: p.pay_note ?? "",
    month_discounts: truthy(p.month_discounts) ? p.month_discounts : { "3": 5, "6": 10, "12": 20 },
    smtp_host: p.smtp_host ?? "", smtp_port: p.smtp_port ?? 587, smtp_user: p.smtp_user ?? "", smtp_from: p.smtp_from ?? "",
    smtp_pass: p.smtp_pass_enc ? MASK : "",
    ai: { provider: pa.provider ?? "", model: pa.model ?? "", key: "", key_tails: ai.tails(await security.dec(pa.key_enc ?? "")) },
  };
}

get("/api/admin/platform", async () => ({ settings: await _platform_public(), catalog: public_catalog() }), A);

put("/api/admin/platform", async (c) => {
  const d = await c.body();
  const p = (await db.get_setting(0, "platform", {})) || {};
  for (const k of ["app_name", "public_url", "meta_app_id", "ig_app_id", "wa_config_id", "meta_verify_token", "google_client_id", "bkash_number", "nagad_number", "pay_note", "smtp_host", "smtp_user", "smtp_from"])
    if (k in d) p[k] = String(d[k] || "").trim();
  if ("public_url" in p) p.public_url = p.public_url.replace(/\/+$/, "");
  if ("smtp_port" in d) p.smtp_port = toInt(d.smtp_port || 587, 587);
  if ("signup_open" in d) p.signup_open = !!d.signup_open;
  if (d.month_discounts && typeof d.month_discounts === "object" && !Array.isArray(d.month_discounts)) {
    const md = {};
    for (const [k, v] of Object.entries(d.month_discounts)) if (/^\d+$/.test(String(k))) md[String(parseInt(k, 10))] = toNum(v);
    p.month_discounts = md;
  }
  for (const [plain, enc] of [["meta_app_secret", "meta_app_secret_enc"], ["ig_app_secret", "ig_app_secret_enc"], ["google_client_secret", "google_client_secret_enc"], ["smtp_pass", "smtp_pass_enc"]]) {
    const v = d[plain];
    if (v !== undefined && v !== null && v !== MASK) p[enc] = String(v).trim() ? await security.enc(String(v).trim()) : "";
  }
  await db.set_setting(0, "platform", p);
  const a = d.ai;
  if (a && typeof a === "object" && !Array.isArray(a)) {
    const pa = (await db.get_setting(0, "platform_ai", {})) || {};
    if (hasKey(PROVIDERS, a.provider)) pa.provider = a.provider;
    if (a.model) pa.model = String(a.model).trim();
    let cur = await security.dec(pa.key_enc || "");
    if (a.remove !== undefined && a.remove !== null) {
      const ks = ai.split_keys(cur), i = toInt(a.remove, -1);
      if (i >= 0 && i < ks.length) ks.splice(i, 1);
      cur = ks.join("\n");
      pa.key_enc = cur ? await security.enc(cur) : "";
    }
    if (String(a.key || "").trim()) pa.key_enc = await security.enc(ai.merge_keys(cur, a.key));
    await db.set_setting(0, "platform_ai", pa);
  }
  return { ok: true, settings: await _platform_public() };
}, A);

post("/api/admin/platform/test-ai", async (c) => {
  const pa = await ai.platform_ai();
  if (!(pa.provider && pa.key)) return c.err("Save a platform AI provider and key first");
  const res = [];
  for (const k of pa.keys) {
    const [ok, msg] = await ai.test_key(pa.provider, k);
    res.push((ok ? "✓" : "✗") + " …" + k.slice(-4) + (ok ? "" : " " + String(msg).slice(0, 60)));
  }
  return { ok: res.every((r) => r[0] === "✓"), message: `${res.length} key(s): ` + res.join(" · ") };
}, A);

post("/api/admin/platform/test-smtp", async (c) => {
  const to = String((await c.body()).to || "").trim();
  if (!to) return c.err("Enter an email address to send the test to");
  try { await notify.send_email(to, "Social Loop test email", "SMTP is configured correctly."); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 200) }; }
}, A);

// ================================================================ announcements
get("/api/admin/announcements", async () => ({ items: await db.q("SELECT * FROM announcements ORDER BY id DESC") }), A);

post("/api/admin/announcements", async (c) => {
  const d = await c.body();
  if (!String(d.title || "").trim()) return c.err("Title is required");
  const kind = ["info", "success", "warning"].includes(d.kind) ? d.kind : "info";
  const aid = await db.run("INSERT INTO announcements(title,body,kind,active,created_at) VALUES(?,?,?,1,?)", [String(d.title).trim().slice(0, 120), String(d.body || "").trim().slice(0, 1000), kind, db.now()]);
  return { ok: true, id: aid };
}, A);

put("/api/admin/announcements/<int:aid>", async (c) => {
  const d = await c.body(), aid = c.params.aid;
  if ("active" in d) await db.run("UPDATE announcements SET active=? WHERE id=?", [d.active ? 1 : 0, aid]);
  if (d.title) await db.run("UPDATE announcements SET title=?, body=? WHERE id=?", [String(d.title).trim().slice(0, 120), String(d.body || "").slice(0, 1000), aid]);
  return { ok: true };
}, A);

del("/api/admin/announcements/<int:aid>", async (c) => {
  await db.run("DELETE FROM announcements WHERE id=?", [c.params.aid]);
  return { ok: true };
}, A);

// ================================================================ system logs
get("/api/admin/logs", async (c) => {
  const where = ["1=1"], args = [];
  if (c.args.get("level")) { where.push("a.level=?"); args.push(c.args.get("level")); }
  const w = where.join(" AND "), [lim, off] = page_args(c, 50);
  const rows = await db.q(`SELECT a.*, (SELECT email FROM users WHERE id=a.owner_id) email FROM activity a WHERE ${w} ORDER BY a.id DESC LIMIT ? OFFSET ?`, [...args, lim, off]);
  return { items: rows, total: (await db.one(`SELECT COUNT(*) n FROM activity a WHERE ${w}`, args)).n };
}, A);

del("/api/admin/logs", async () => { await db.run("DELETE FROM activity"); return { ok: true }; }, A);
