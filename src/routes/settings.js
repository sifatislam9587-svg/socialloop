// Bot settings, business info, AI connect, account connect (OAuth + manual), webhooks, plans, team, profile.  Port of app/routes_settings.py
import { get, post, put, del } from "../lib/http.js";
import * as db from "../lib/db.js";
import * as security from "../lib/security.js";
import * as ai from "../ai.js";
import * as channels from "../channels.js";
import * as notify from "../notify.js";
import * as engine from "../engine.js";
import { PROVIDERS, public_catalog } from "../catalog.js";
import { safe_public_url, randHex, truthy, pyround } from "../lib/util.js";
import { fetchT } from "../lib/runtime.js";

const MASK = "••••••••";
const SETTING_PERM = { bot: "bot", comments: "comments", followup: "bot", alerts: "alerts", business: "business", media: "connect" };
const PAID_ONLY = new Set(["bot", "comments", "followup", "alerts"]);
const clone = (x) => JSON.parse(JSON.stringify(x));
const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function _public_alerts(cfg) {
  cfg = clone(cfg);
  if (cfg.telegram && cfg.telegram.token) cfg.telegram.token = MASK;
  return cfg;
}

// ================================================================ settings
get("/api/settings", async (c) => {
  const owner = c.owner, out = {};
  for (const k of Object.keys(SETTING_PERM)) out[k] = await db.get_setting(owner, k);
  out.alerts = _public_alerts(out.alerts);
  const pi = await security.plan_info(owner);
  return { settings: out, is_paid: pi.is_paid, timezones: ["Asia/Dhaka", "Asia/Kolkata", "Asia/Dubai", "Asia/Karachi", "Asia/Kuala_Lumpur", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"] };
}, { auth: true });

put("/api/settings/<key>", async (c) => {
  const key = c.params.key, u = c.user;
  if (!hasKey(SETTING_PERM, key)) return c.err("Unknown setting", 404);
  if (!security.has_perm(u, SETTING_PERM[key])) return c.err("You don't have permission for this section", 403);
  const owner = c.owner;
  if (PAID_ONLY.has(key) && !(await security.plan_info(owner)).is_paid) return c.json({ error: "Locked on the Free plan. Upgrade to Pro to unlock.", locked: true }, 402);
  const d = await c.body();
  const cur = await db.get_setting(owner, key);
  if (key === "alerts") {
    const tg = d.telegram || {};
    const tok = tg.token;
    if (tok === undefined || tok === null || tok === MASK) tg.token = (cur.telegram || {}).token || "";
    else if (tok) tg.token = await security.enc(String(tok).trim());
    d.telegram = tg;
  }
  if (key === "bot" && "timezone" in d) {
    try { engine.tz_by_name(d.timezone); } catch { return c.err("Unknown timezone"); }
  }
  if (key === "comments" && "rules" in d) {
    const base = db.DEFAULTS.comments, clean = [];
    for (const r of (d.rules || []).slice(0, 50)) {
      if (!isObj(r)) continue;
      const posts = (r.posts || []).map((x) => String(x).trim()).filter(Boolean).slice(0, 100);
      if (!posts.length) continue;
      clean.push({ id: String(r.id || randHex(4)), name: String(r.name || "").slice(0, 80), posts,
        reply: db.deep_merge(base.reply, r.reply || {}), dm: db.deep_merge(base.dm, r.dm || {}) });
    }
    d.rules = clean;
  }
  if (key === "comments" && "moderation" in d && isObj(d.moderation) && typeof d.moderation.words === "string")
    d.moderation.words = d.moderation.words.split(/[,\n]/).map((w) => w.trim()).filter(Boolean);
  const nv = db.deep_merge(cur, d);
  await db.set_setting(owner, key, nv);
  return { ok: true, value: key === "alerts" ? _public_alerts(nv) : nv };
}, { auth: true });

post("/api/bot/toggle", async (c) => {
  const cur = await db.get_setting(c.owner, "bot");
  cur.enabled = !!(await c.body()).enabled;
  await db.set_setting(c.owner, "bot", cur);
  await db.log(c.owner, "info", "bot", "Bot turned " + (cur.enabled ? "ON" : "OFF"));
  return { ok: true, enabled: cur.enabled };
}, { auth: "bot", paid: true });

post("/api/alerts/test", async (c) => {
  const res = await notify.test_alert(c.owner);
  if (!truthy(res)) return c.err("Add a Telegram token + chat ID, or an email first");
  return { result: res };
}, { auth: "alerts" });

post("/api/business/generate-prompt", async (c) => {
  const owner = c.owner, d = await c.body();
  const b = await db.get_setting(owner, "business");
  const meta = `Shop name: ${d.shop || b.shop}\nWhat we sell: ${d.sells || ""}\nTone: ${d.tone || "friendly"}\n` +
    `Language: ${d.language || "Bangla / English / Banglish mirroring the customer"}\nExtra rules: ${d.extra || ""}\n` +
    `About: ${b.about}\nDelivery: ${b.delivery}\nReturn policy: ${b.returns}`;
  const system = "You are an expert prompt engineer for e-commerce sales chatbots. Write a complete SYSTEM PROMPT (plain text, no markdown fences) for an AI " +
    "assistant that chats with customers on Facebook Messenger, Instagram and WhatsApp. It must: define persona and tone; require answering only from " +
    "provided business data (never inventing prices, stock, policies); keep replies short; mirror the customer's language; guide customers to choose a " +
    "product then collect name, phone, full address, product/variant and quantity; confirm the order before finalising; handle objections, discounts per " +
    "policy, delivery and returns; escalate to a human when unsure. Do NOT include JSON/output-format instructions. Use {shop} where the shop name goes.";
  try {
    const [text] = await ai.generate(owner, system, [{ role: "user", text: meta, media: [] }], { kind: "prompt", max_tokens: 1500 });
    return { prompt: String(text).trim() };
  } catch (e) { if (e instanceof ai.AIError) return c.err(e.message); throw e; }
}, { auth: "business", paid: true });

// ================================================================ AI models
async function _ai_conn_out(r) {
  const k = await security.dec(r.key_enc);
  return { id: r.id, provider: r.provider, model: r.model, label: r.label, is_active: !!r.is_active, key_tail: k ? "…" + k.slice(-4) : "" };
}
async function _media_status(owner) {
  const out = { settings: await ai.media_settings(owner), kinds: {} };
  for (const k of ["image", "audio", "video"]) {
    const h = await ai.helper_cred(owner, k);
    let act = null;
    try { act = await ai.resolve(owner); } catch { act = null; }
    const native = !!(act && ai.can_read(act, k));
    out.kinds[k] = { native, helper: h ? h.provider + " · " + h.model : null, ffmpeg: k === "video" ? !!ai._ffmpeg() : null };
  }
  return out;
}

get("/api/ai", async (c) => {
  const owner = c.owner, pi = await security.plan_info(owner), plat = await ai.platform_ai();
  const conns = [];
  for (const r of await db.q("SELECT * FROM ai_connections WHERE owner_id=? ORDER BY id DESC", [owner])) conns.push(await _ai_conn_out(r));
  return { catalog: public_catalog(), connections: conns, key_mode: pi.key_mode, is_paid: pi.is_paid, media: await _media_status(owner),
    platform: { ready: !!(plat.provider && plat.key && plat.model), provider: plat.provider, model: plat.model } };
}, { auth: "connect" });

post("/api/ai", async (c) => {
  const owner = c.owner, d = await c.body();
  const prov = d.provider, model = String(d.model || "").trim();
  if (!hasKey(PROVIDERS, prov)) return c.err("Choose an AI provider");
  if (!model) return c.err("Choose a model");
  const ex = await db.one("SELECT * FROM ai_connections WHERE owner_id=? AND provider=?", [owner, prov]);
  let ks = ai.split_keys(String(d.key || "").trim());
  if (!ks.length && ex) ks = ai.split_keys(await security.dec(ex.key_enc)).slice(0, 1);
  if (!ks.length) return c.err("Paste your API key");
  const key = ks[0];
  if (d.verify === undefined || d.verify) {
    const [ok, msg] = await ai.test_key(prov, key);
    if (!ok) return c.err("The provider rejected this key — " + msg);
  }
  await db.run("UPDATE ai_connections SET is_active=0 WHERE owner_id=?", [owner]);
  const label = d.label || PROVIDERS[prov].name;
  if (ex) await db.run("UPDATE ai_connections SET key_enc=?, model=?, label=?, is_active=1 WHERE id=?", [await security.enc(key), model, label, ex.id]);
  else await db.run("INSERT INTO ai_connections(owner_id,provider,key_enc,model,is_active,label,created_at) VALUES(?,?,?,?,1,?,?)", [owner, prov, await security.enc(key), model, label, db.now()]);
  await db.log(owner, "info", "ai", `AI connected: ${PROVIDERS[prov].name} / ${model}`);
  return { ok: true };
}, { auth: "connect", paid: true });

post("/api/ai/<int:aid>/activate", async (c) => {
  const owner = c.owner, d = await c.body();
  if (!(await db.one("SELECT id FROM ai_connections WHERE id=? AND owner_id=?", [c.params.aid, owner]))) return c.err("Not found", 404);
  await db.run("UPDATE ai_connections SET is_active=0 WHERE owner_id=?", [owner]);
  await db.run("UPDATE ai_connections SET is_active=1, model=COALESCE(NULLIF(?,''),model) WHERE id=?", [d.model || "", c.params.aid]);
  return { ok: true };
}, { auth: "connect", paid: true });

del("/api/ai/<int:aid>", async (c) => {
  await db.run("DELETE FROM ai_connections WHERE id=? AND owner_id=?", [c.params.aid, c.owner]);
  return { ok: true };
}, { auth: "connect" });

async function _key_from(c, d) {
  let key = String(d.key || "").trim();
  if (!key && d.id) {
    const r = await db.one("SELECT * FROM ai_connections WHERE id=? AND owner_id=?", [parseInt(d.id, 10), c.owner]);
    key = r ? await security.dec(r.key_enc) : "";
  }
  return key;
}
post("/api/ai/test", async (c) => {
  const d = await c.body(), key = await _key_from(c, d);
  if (!hasKey(PROVIDERS, d.provider) || !key) return c.err("Provider and key required");
  const [ok, message] = await ai.test_key(d.provider, ai.split_keys(key)[0]);
  return { ok, message };
}, { auth: "connect" });

post("/api/ai/models", async (c) => {
  const d = await c.body(), key = await _key_from(c, d);
  if (!hasKey(PROVIDERS, d.provider) || !key) return c.err("Provider and key required");
  try { return { models: await ai.live_models(d.provider, ai.split_keys(key)[0]) }; }
  catch (e) { if (e instanceof ai.AIError) return c.err(e.message); throw e; }
}, { auth: "connect" });

post("/api/ai/key-mode", async (c) => {
  const mode = (await c.body()).mode;
  if (mode !== "own" && mode !== "platform") return c.err("Invalid mode");
  await db.run("UPDATE users SET key_mode=? WHERE id=?", [mode, c.owner]);
  return { ok: true };
}, { auth: "connect" });

// ================================================================ accounts
class UserError extends Error {}
async function _quota_ok(owner) {
  const p = (await security.plan_info(owner)).plan, mx = p.max_accounts || 0;
  if (mx && (await db.one("SELECT COUNT(*) n FROM connections WHERE owner_id=?", [owner])).n >= mx)
    throw new UserError(`Your ${p.name} plan allows up to ${mx} connected accounts. Upgrade to add more.`);
}

export async function save_connection(owner, platform, ext_id, name, picture, token, mode = "oneclick", extra = null) {
  const ex = await db.one("SELECT * FROM connections WHERE platform=? AND external_id=?", [platform, String(ext_id)]);
  if (ex && ex.owner_id !== owner) throw new UserError(`This ${platform} account is already connected to another Social Loop workspace`);
  if (ex) {
    await db.run("UPDATE connections SET name=?, picture=COALESCE(?,picture), token_enc=?, status='active', last_error=NULL, mode=?, extra=? WHERE id=?",
      [name, picture, await security.enc(token), mode, db.jd(extra || {}), ex.id]);
    return ex.id;
  }
  await _quota_ok(owner);
  return db.run("INSERT INTO connections(owner_id,platform,external_id,name,picture,token_enc,extra,status,mode,created_at) VALUES(?,?,?,?,?,?,?,'active',?,?)",
    [owner, platform, String(ext_id), name, picture, await security.enc(token), db.jd(extra || {}), mode, db.now()]);
}

function _conn_out(r) {
  const ex = db.jl(r.extra, {}) || {};
  return { id: r.id, platform: r.platform, name: r.name, picture: r.picture, external_id: r.external_id, status: r.status, mode: r.mode,
    last_event_at: r.last_event_at, last_error: r.last_error, created_at: r.created_at, display: ex.display ?? null };
}
async function _site_token(owner) {
  let t = await db.get_setting(owner, "site_token");
  if (!t) { t = security.token(18); await db.set_setting(owner, "site_token", t); }
  return t;
}
const base_of = async (c) => (await channels.public_base()) || c.url.origin;

get("/api/connections", async (c) => {
  const owner = c.owner;
  const p = (await db.get_setting(0, "platform", {})) || {};
  const pi = await security.plan_info(owner), base = await base_of(c);
  const [app_id, app_secret] = await channels.meta_app();
  const rows = (await db.q("SELECT * FROM connections WHERE owner_id=? ORDER BY id", [owner])).map(_conn_out);
  const [ig_id, ig_secret] = await channels.ig_app();
  const waid = await channels.wa_config_id();
  return { items: rows, meta_ready: !!(app_id && app_secret), ig_ready: !!(ig_id && ig_secret), wa_ready: !!(app_id && app_secret && waid), wa_config_id: waid,
    app_id, graph_ver: channels.GRAPH_VER, webhook_url: base + "/webhook/meta", verify_token: p.meta_verify_token ?? null,
    site_hook: `${base}/hook/order/${await _site_token(owner)}`, max_accounts: pi.plan.max_accounts, base, pending: truthy(await db.get_setting(owner, "meta_pending")) };
}, { auth: "connect" });

del("/api/connections/<int:cid>", async (c) => {
  const r = await db.one("SELECT * FROM connections WHERE id=? AND owner_id=?", [c.params.cid, c.owner]);
  if (r) {
    await db.run("UPDATE customers SET conn_id=NULL WHERE conn_id=?", [c.params.cid]);
    await db.run("DELETE FROM connections WHERE id=?", [c.params.cid]);
    await db.log(c.owner, "info", "connect", `Disconnected ${r.platform}: ${r.name}`);
  }
  return { ok: true };
}, { auth: "connect" });

async function _verify(platform, ext_id, token) {
  if (platform === "whatsapp") {
    const j = await channels.graph("GET", ext_id, token, { fields: "display_phone_number,verified_name" });
    return [j.verified_name || j.display_phone_number, null, { display: j.display_phone_number }];
  }
  if (platform === "instagram") {
    const j = await channels.graph("GET", ext_id, token, { fields: "username,name,profile_picture_url" });
    return [j.username || j.name, j.profile_picture_url ?? null, {}];
  }
  const j = await channels.graph("GET", ext_id, token, { fields: "name,picture{url}" });
  return [j.name, (((j.picture || {}).data) || {}).url ?? null, {}];
}

post("/api/connections/manual", async (c) => {
  const owner = c.owner, d = await c.body();
  const plat = d.platform, ext = String(d.external_id || "").trim(), tok = String(d.token || "").trim();
  if (!["facebook", "instagram", "whatsapp"].includes(plat) || !ext || !tok) return c.err("Platform, account ID and access token are required");
  let name, pic, extra;
  try { [name, pic, extra] = await _verify(plat, ext, tok); }
  catch (e) { if (e instanceof channels.ChannelError) return c.err("Meta rejected these details: " + e.message); throw e; }
  if (d.app_secret) extra.app_secret_enc = await security.enc(String(d.app_secret).trim());
  let warn = null, cid;
  try {
    if (plat === "facebook") {
      if (!(await channels.subscribe_page(ext, tok))) warn = "Connected, but could not subscribe the page to webhooks automatically. Subscribe it in the Meta app dashboard.";
    } else if (plat === "instagram" && d.page_id) await channels.subscribe_page(String(d.page_id).trim(), tok);
    else if (plat === "whatsapp" && d.waba_id) {
      await channels.graph("POST", `${String(d.waba_id).trim()}/subscribed_apps`, tok);
      extra.waba_id = String(d.waba_id).trim();
    }
    cid = await save_connection(owner, plat, ext, name || ext, pic, tok, "manual", extra);
  } catch (e) {
    if (e instanceof UserError || e instanceof channels.ChannelError) return c.err(e.message);
    throw e;
  }
  await db.log(owner, "info", "connect", `Connected ${plat} (manual): ${name}`);
  return { ok: true, id: cid, warning: warn };
}, { auth: "connect" });

post("/api/connections/<int:cid>/test", async (c) => {
  const owner = c.owner, cid = c.params.cid;
  const r = await db.one("SELECT * FROM connections WHERE id=? AND owner_id=?", [cid, owner]);
  if (!r) return c.err("Not found", 404);
  try {
    if (channels.is_ig_login(r)) await channels.graph("GET", `${channels.ig_graph()}/me`, await channels.conn_token(r), { fields: "user_id,username" });
    else await _verify(r.platform, r.external_id, await channels.conn_token(r));
    await db.run("UPDATE connections SET status='active', last_error=NULL WHERE id=?", [cid]);
    return { ok: true };
  } catch (e) {
    if (!(e instanceof channels.ChannelError)) throw e;
    await db.run("UPDATE connections SET status='error', last_error=? WHERE id=?", [String(e.message).slice(0, 200), cid]);
    await notify.alert(owner, "token_expired", `${r.platform[0].toUpperCase() + r.platform.slice(1)} connection problem`, `${r.name}: ${e.message}`);
    return { ok: false, error: e.message };
  }
}, { auth: "connect" });

// ---------------------------------------------------------------- Meta OAuth (one-click)
const _redirect_uri = async (c) => (await base_of(c)) + "/connect/meta/callback";
const MS = "sl_meta";

get("/connect/meta/start", async (c) => {
  const u = c.user;
  if (!u || !security.has_perm(u, "connect")) return c.redirect("/login");
  const [app_id, secret] = await channels.meta_app();
  if (!(app_id && secret)) return c.redirect("/app#/connect?error=" + "One-click connect is not set up yet. Use the manual option or ask the admin.");
  const state = security.token(16);
  const t = c.args.get("target");
  c.setCookie(MS, await security.sign_session({ state, target: ["facebook", "instagram", "whatsapp"].includes(t) ? t : "all", exp: db.now() + 1800 }), { maxAge: 1800 });
  const q = new URLSearchParams({ client_id: app_id, redirect_uri: await _redirect_uri(c), state, scope: channels.meta_scopes(["facebook", "instagram", "whatsapp"].includes(t) ? t : ""), response_type: "code" });
  return c.redirect(`https://www.facebook.com/${channels.GRAPH_VER}/dialog/oauth?${q}`);
});

get("/connect/meta/callback", async (c) => {
  const u = c.user;
  if (!u) return c.redirect("/login");
  const owner = c.owner;
  const st = await security.read_session(c.cookie(MS));
  c.setCookie(MS, "", { maxAge: -1 });
  if (c.args.get("error") || !st || c.args.get("state") !== st.state || !c.args.get("code")) return c.redirect("/app#/connect?error=Connection+was+cancelled");
  const [app_id, secret] = await channels.meta_app();
  let pages, wa = [], tok;
  try {
    let t = await channels.graph("GET", "oauth/access_token", null, { client_id: app_id, client_secret: secret, redirect_uri: await _redirect_uri(c), code: c.args.get("code") });
    tok = t.access_token;
    try { // long-lived token; if Meta refuses, keep the normal one
      const t2 = await channels.graph("GET", "oauth/access_token", null, { grant_type: "fb_exchange_token", client_id: app_id, client_secret: secret, fb_exchange_token: tok });
      tok = t2.access_token || tok;
    } catch (e2) { if (!(e2 instanceof channels.ChannelError)) throw e2; await db.log(owner, "warn", "connect", "Could not extend Facebook token (continuing)", e2.message); }
    if (!tok) throw new channels.ChannelError("no token");
    pages = ((await channels.graph("GET", "me/accounts", tok, { fields: "id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}", limit: 100 })).data) || [];
    try {
      const biz = ((await channels.graph("GET", "me/businesses", tok, { fields: "id,name,owned_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number,verified_name}}", limit: 50 })).data) || [];
      for (const b of biz) for (const w of ((b.owned_whatsapp_business_accounts || {}).data) || []) for (const n of ((w.phone_numbers || {}).data) || [])
        wa.push({ id: n.id, number: n.display_phone_number, name: n.verified_name, waba_id: w.id });
    } catch (e) { if (!(e instanceof channels.ChannelError)) throw e; }
  } catch (e) {
    if (!(e instanceof channels.ChannelError)) throw e;
    await db.log(owner, "error", "connect", "Facebook login failed", e.message);
    return c.redirect("/app#/connect?error=" + encodeURIComponent("Meta login failed: " + String(e.message).slice(0, 220) +
      (/client secret/i.test(e.message) ? " — the App secret saved in Admin → Settings does not match this Meta app. Copy it again from Meta → App settings → Basic and Save." : "")));
  }
  const target = st.target || "all";
  await db.set_setting(owner, "meta_pending", { blob: await security.enc(JSON.stringify({ pages, wa, user_token: tok })), at: db.now(), target });
  return c.redirect("/app#/connect?pick=1&target=" + target);
});

// ---------------------------------------------------------------- Instagram Login (one-click, no Facebook Page needed)
const _ig_redirect_uri = async (c) => (await base_of(c)) + "/connect/instagram/callback";
const IGS = "sl_ig";

get("/connect/instagram/start", async (c) => {
  const u = c.user;
  if (!u || !security.has_perm(u, "connect")) return c.redirect("/login");
  const [ig_id, ig_secret] = await channels.ig_app();
  if (!(ig_id && ig_secret)) return c.redirect("/app#/connect?error=" + encodeURIComponent("Instagram login is not set up yet (admin must add the Instagram App ID & secret)."));
  const state = security.token(16);
  c.setCookie(IGS, await security.sign_session({ state, exp: db.now() + 1800 }), { maxAge: 1800 });
  const q = new URLSearchParams({ client_id: ig_id, redirect_uri: await _ig_redirect_uri(c), response_type: "code", scope: channels.IG_SCOPES, state, enable_fb_login: "0", force_authentication: "1" });
  return c.redirect("https://www.instagram.com/oauth/authorize?" + q);
});

get("/connect/instagram/callback", async (c) => {
  const u = c.user;
  if (!u) return c.redirect("/login");
  const owner = c.owner;
  const st = await security.read_session(c.cookie(IGS));
  c.setCookie(IGS, "", { maxAge: -1 });
  const code = (c.args.get("code") || "").split("#")[0];
  if (c.args.get("error") || !st || c.args.get("state") !== st.state || !code)
    return c.redirect("/app#/connect?error=" + encodeURIComponent("Instagram connection was cancelled" + (c.args.get("error_description") ? ": " + c.args.get("error_description") : "")));
  let name, ok;
  try {
    let [tok, uid] = await channels.ig_exchange_code(code, await _ig_redirect_uri(c));
    const me = await channels.graph("GET", `${channels.ig_graph()}/me`, tok, { fields: "user_id,username,name,profile_picture_url,account_type" });
    uid = String(me.user_id || uid || me.id);
    name = me.username || me.name || uid;
    await save_connection(owner, "instagram", uid, name, me.profile_picture_url ?? null, tok, "oneclick", { ig_login: true, token_at: db.now() });
    ok = await channels.ig_subscribe(tok);
  } catch (e) {
    if (e instanceof UserError) return c.redirect("/app#/connect?error=" + encodeURIComponent(e.message));
    if (!(e instanceof channels.ChannelError)) throw e;
    await db.log(owner, "error", "connect", "Instagram login failed", e.message);
    return c.redirect("/app#/connect?error=" + encodeURIComponent("Instagram login failed: " + String(e.message).slice(0, 220)));
  }
  await db.log(owner, "info", "connect", `Connected Instagram (login): ${name}` + (ok ? "" : " — could not subscribe to webhooks automatically"));
  return c.redirect("/app#/connect?ok=" + encodeURIComponent(`Instagram @${name} connected` + (ok ? "" : " (subscribe webhooks in the Meta app: Instagram → API setup)")));
});

// ---------------------------------------------------------------- WhatsApp Embedded Signup
post("/api/connect/whatsapp/embedded", async (c) => {
  const owner = c.owner, d = await c.body();
  const [app_id, secret] = await channels.meta_app();
  const code = String(d.code || "").trim();
  let pid = String(d.phone_number_id || "").trim(), waba = String(d.waba_id || "").trim();
  if (!(app_id && secret)) return c.err("Meta app is not configured by the admin");
  if (!code) return c.err("Meta did not return a login code — please try again");
  let name, warn = null, on_app = false, cid;
  try {
    const t = await channels.graph("GET", "oauth/access_token", null, { client_id: app_id, client_secret: secret, code });
    const tok = t.access_token;
    if (!waba || !pid) { // fall back: find them from the token
      const dbg = await channels.graph("GET", "debug_token", null, { input_token: tok, access_token: `${app_id}|${secret}` });
      for (const g of ((dbg.data || {}).granular_scopes || []))
        if (g.scope === "whatsapp_business_management" && (g.target_ids || []).length && !waba) waba = String(g.target_ids[0]);
      if (waba && !pid) {
        const nums = (await channels.graph("GET", `${waba}/phone_numbers`, tok, { fields: "id" })).data || [];
        pid = nums.length ? String(nums[0].id) : "";
      }
    }
    if (!(waba && pid)) return c.err("Could not find the WhatsApp number — finish all steps in the Meta window and try again");
    const info = await channels.graph("GET", pid, tok, { fields: "display_phone_number,verified_name" });
    const extra = { display: info.display_phone_number, waba_id: waba, embedded: true };
    // new numbers must be registered with the Cloud API; numbers coming from the WhatsApp Business app (coexistence) must NOT be
    try { on_app = !!((await channels.graph("GET", pid, tok, { fields: "is_on_biz_app" })).is_on_biz_app); } catch (e) { if (!(e instanceof channels.ChannelError)) throw e; }
    if (!on_app && !d.coexistence) {
      const pin = String(Math.floor(100000 + Math.random() * 900000));
      try {
        await channels.graph("POST", `${pid}/register`, tok, null, { messaging_product: "whatsapp", pin });
        extra.pin_enc = await security.enc(pin);
      } catch (e) {
        if (!(e instanceof channels.ChannelError)) throw e;
        await db.log(owner, "warn", "connect", "WhatsApp number registration step", e.message);
        warn = "Number connected, but Meta did not confirm Cloud API registration yet: " + String(e.message).slice(0, 150);
      }
    }
    try { await channels.graph("POST", `${waba}/subscribed_apps`, tok); }
    catch (e) { if (!(e instanceof channels.ChannelError)) throw e; warn = (warn ? warn + " | " : "") + "Could not subscribe the number to webhooks: " + String(e.message).slice(0, 150); }
    name = info.verified_name || info.display_phone_number || pid;
    cid = await save_connection(owner, "whatsapp", pid, name, null, tok, "embedded", extra);
  } catch (e) {
    if (e instanceof UserError) return c.err(e.message);
    if (!(e instanceof channels.ChannelError)) throw e;
    await db.log(owner, "error", "connect", "WhatsApp embedded signup failed", e.message);
    return c.err("WhatsApp connect failed: " + String(e.message).slice(0, 220));
  }
  await db.log(owner, "info", "connect", `Connected WhatsApp (embedded signup${on_app ? ", coexistence" : ""}): ${name}`);
  return { ok: true, id: cid, warning: warn, coexistence: on_app };
}, { auth: "connect" });

async function _pending(owner) {
  const p = await db.get_setting(owner, "meta_pending");
  if (!p || db.now() - (p.at || 0) > 1800) return null;
  try { return JSON.parse(await security.dec(p.blob)); } catch { return null; }
}

get("/api/connect/meta/pending", async (c) => {
  const p = await _pending(c.owner);
  if (!p) return { pages: [], whatsapp: [] };
  const pages = p.pages.map((x) => ({ id: x.id, name: x.name, picture: (((x.picture || {}).data) || {}).url ?? null,
    instagram: x.instagram_business_account ? { id: x.instagram_business_account.id, username: x.instagram_business_account.username } : null }));
  return { pages, whatsapp: p.wa, target: ((await db.get_setting(c.owner, "meta_pending")) || {}).target || "all" };
}, { auth: "connect" });

post("/api/connect/meta/finish", async (c) => {
  const owner = c.owner, d = await c.body();
  const p = await _pending(owner);
  if (!p) return c.err("Session expired — click Connect again");
  const done = [], errors = [];
  const wp = new Set((d.pages || []).map(String)), wi = new Set((d.instagram || []).map(String)), ww = new Set((d.whatsapp || []).map(String));
  for (const pg of p.pages) {
    try {
      if (wp.has(pg.id)) {
        await save_connection(owner, "facebook", pg.id, pg.name, (((pg.picture || {}).data) || {}).url ?? null, pg.access_token, "oneclick");
        await channels.subscribe_page(pg.id, pg.access_token);
        done.push("Facebook: " + pg.name);
      }
      const ig = pg.instagram_business_account;
      if (ig && wi.has(ig.id)) {
        await save_connection(owner, "instagram", ig.id, ig.username || pg.name, ig.profile_picture_url ?? null, pg.access_token, "oneclick", { page_id: pg.id });
        await channels.subscribe_page(pg.id, pg.access_token);
        done.push("Instagram: " + (ig.username || ""));
      }
    } catch (e) { if (e instanceof UserError) errors.push(e.message); else throw e; }
  }
  for (const n of p.wa) {
    if (!ww.has(n.id)) continue;
    try {
      await channels.graph("POST", `${n.waba_id}/subscribed_apps`, p.user_token);
      await save_connection(owner, "whatsapp", n.id, n.name || n.number, null, p.user_token, "oneclick", { display: n.number, waba_id: n.waba_id });
      done.push("WhatsApp: " + n.number);
    } catch (e) { if (e instanceof UserError || e instanceof channels.ChannelError) errors.push(e.message); else throw e; }
  }
  await db.run("DELETE FROM settings WHERE owner_id=? AND key='meta_pending'", [owner]);
  for (const x of done) await db.log(owner, "info", "connect", "Connected " + x);
  return { ok: true, connected: done, errors };
}, { auth: "connect" });

// ================================================================ outgoing webhooks
get("/api/hooks", async (c) => {
  const rows = await db.q("SELECT id,name,url,events,active,last_status,last_at,(secret<>'') has_secret FROM hooks WHERE owner_id=?", [c.owner]);
  for (const r of rows) r.events = db.jl(r.events, []);
  return { items: rows, events: notify.EVENTS };
}, { auth: "connect" });

function _hook_fields(d) {
  const url = String(d.url || "").trim();
  if (!/^https?:\/\//.test(url) || !safe_public_url(url)) throw new UserError("Enter a valid public URL (https://…)");
  let evs = (d.events || []).filter((e) => notify.EVENTS.includes(e));
  if (!evs.length) evs = ["*"];
  return [String(d.name || "Webhook").slice(0, 80), url, db.jd(evs)];
}

post("/api/hooks", async (c) => {
  const d = await c.body();
  let f; try { f = _hook_fields(d); } catch (e) { if (e instanceof UserError) return c.err(e.message); throw e; }
  const hid = await db.run("INSERT INTO hooks(owner_id,name,url,secret,events,active) VALUES(?,?,?,?,?,1)", [c.owner, f[0], f[1], String(d.secret || "").trim(), f[2]]);
  return { ok: true, id: hid };
}, { auth: "connect", paid: true });

put("/api/hooks/<int:hid>", async (c) => {
  const d = await c.body();
  let f; try { f = _hook_fields(d); } catch (e) { if (e instanceof UserError) return c.err(e.message); throw e; }
  await db.run("UPDATE hooks SET name=?, url=?, events=?, active=?, secret=CASE WHEN ?<>'' THEN ? ELSE secret END WHERE id=? AND owner_id=?",
    [f[0], f[1], f[2], d.active === false ? 0 : 1, d.secret || "", d.secret || "", c.params.hid, c.owner]);
  return { ok: true };
}, { auth: "connect", paid: true });

del("/api/hooks/<int:hid>", async (c) => {
  await db.run("DELETE FROM hooks WHERE id=? AND owner_id=?", [c.params.hid, c.owner]);
  return { ok: true };
}, { auth: "connect" });

post("/api/hooks/<int:hid>/test", async (c) => {
  const h = await db.one("SELECT * FROM hooks WHERE id=? AND owner_id=?", [c.params.hid, c.owner]);
  if (!h) return c.err("Not found", 404);
  try {
    const r = await fetchT(h.url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "SocialLoop/1.0", "x-socialloop-event": "test" },
      body: JSON.stringify({ event: "test", timestamp: db.now(), data: { message: "Hello from Social Loop" } }) }, 12);
    await db.run("UPDATE hooks SET last_status=?, last_at=? WHERE id=?", [String(r.status), db.now(), c.params.hid]);
    return { ok: r.status < 300, status: r.status };
  } catch (e) {
    await db.run("UPDATE hooks SET last_status='error', last_at=? WHERE id=?", [db.now(), c.params.hid]);
    return { ok: false, error: String(e && e.message || e).slice(0, 150) };
  }
}, { auth: "connect" });

// ================================================================ plans & payments
get("/api/plans", async (c) => {
  const owner = c.owner, pi = await security.plan_info(owner);
  const pl = (await db.get_setting(0, "platform", {})) || {};
  const plans = await db.q("SELECT * FROM plans WHERE active=1 ORDER BY sort,id");
  for (const p of plans) p.features = db.jl(p.features, []);
  const pays = await db.q("SELECT p.*, (SELECT name FROM plans WHERE id=p.plan_id) plan_name FROM payments p WHERE user_id=? ORDER BY id DESC LIMIT 10", [owner]);
  return { plans, current: { plan_id: pi.plan.id, expires: pi.expires, is_paid: pi.is_paid, key_mode: pi.key_mode },
    pay: { bkash: pl.bkash_number ?? null, nagad: pl.nagad_number ?? null, note: pl.pay_note ?? null },
    discounts: truthy(pl.month_discounts) ? pl.month_discounts : { "3": 5, "6": 10, "12": 20 },
    platform_ai_ready: !!(await ai.platform_ai()).key, payments: pays };
}, { auth: true });

post("/api/plans/free", async (c) => {
  const mode = (await c.body()).key_mode;
  if (mode !== "own" && mode !== "platform") return c.err("Choose how the AI key is provided");
  await db.run("UPDATE users SET key_mode=? WHERE id=?", [mode, c.owner]);
  return { ok: true };
}, { auth: true });

post("/api/plans/request", async (c) => {
  const u = c.user;
  if (u.role === "moderator") return c.err("Only the account owner can buy a plan", 403);
  const d = await c.body();
  const plan = await db.one("SELECT * FROM plans WHERE id=? AND active=1 AND is_free=0", [d.plan_id ?? null]);
  if (!plan) return c.err("Choose a paid plan");
  let months = parseInt(d.months || 1, 10);
  if (Number.isNaN(months)) months = 1;
  if (!(months >= 1 && months <= 24)) return c.err("Months must be between 1 and 24");
  const method = d.method;
  if (method !== "bkash" && method !== "nagad") return c.err("Choose bKash or Nagad");
  const txn = String(d.txn_id || "").replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z0-9]{6,30}$/.test(txn)) return c.err("Enter the Transaction ID from your payment SMS");
  if (await db.one("SELECT id FROM payments WHERE txn_id=? AND status!='rejected'", [txn])) return c.err("This Transaction ID has already been submitted");
  const mode = d.key_mode === "own" || d.key_mode === "platform" ? d.key_mode : "own";
  const disc = (((await db.get_setting(0, "platform", {})) || {}).month_discounts);
  const dd = truthy(disc) ? disc : { "3": 5, "6": 10, "12": 20 };
  let pct = 0;
  for (const [m, p] of Object.entries(dd).map(([k, v]) => [parseInt(k, 10), v]).sort((a, b) => a[0] - b[0])) if (months >= m) pct = p;
  const amount = pyround(plan.price * months * (1 - pct / 100), 2);
  const pid = await db.run("INSERT INTO payments(user_id,plan_id,months,amount,method,txn_id,sender,key_mode,status,created_at) VALUES(?,?,?,?,?,?,?,?,'pending',?)",
    [u.id, plan.id, months, amount, method, txn, String(d.sender || "").slice(0, 40), mode, db.now()]);
  await db.run("UPDATE users SET key_mode=? WHERE id=?", [mode, u.id]);
  for (const a of await db.q("SELECT id FROM users WHERE role='admin'")) {
    await notify.notify(a.id, "payment", "New membership request", `${u.name} — ${plan.name} × ${months} mo — ${amount} via ${method} (TrxID ${txn})`, "#/payments");
    await notify.alert(a.id, "payment", "New membership request", `${u.name} (${u.email}) requested ${plan.name} for ${months} month(s), ${amount} via ${method}. TrxID: ${txn}`);
  }
  return { ok: true, id: pid, amount };
}, { auth: true });

// ================================================================ team (moderators)
const _clean_perms = (p) => (p || []).filter((x) => security.ALL_PERMS.includes(x));

get("/api/team", async (c) => {
  const u = c.user;
  if (u.role !== "user") return c.err("Only the account owner can manage the team", 403);
  const rows = await db.q("SELECT id,name,email,perms,status,last_login,created_at FROM users WHERE owner_id=? AND role='moderator'", [u.id]);
  for (const r of rows) r.perms = db.jl(r.perms, []);
  return { items: rows, all_perms: security.ALL_PERMS };
}, { auth: true });

post("/api/team", async (c) => {
  const u = c.user;
  if (u.role !== "user") return c.err("Only the account owner can manage the team", 403);
  const d = await c.body();
  const email = String(d.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || [...String(d.password || "")].length < 6 || !String(d.name || "").trim()) return c.err("Name, valid email and a password of 6+ characters are required");
  if (await db.one("SELECT id FROM users WHERE email=?", [email])) return c.err("This email is already registered", 409);
  await db.run("INSERT INTO users(name,email,pw_hash,role,owner_id,perms,status,plan_id,created_at) VALUES(?,?,?,?,?,?,?,1,?)",
    [String(d.name).trim(), email, await security.hash_pw(d.password), "moderator", u.id, db.jd(_clean_perms(d.perms)), "active", db.now()]);
  return { ok: true };
}, { auth: true, paid: true });

put("/api/team/<int:mid>", async (c) => {
  const u = c.user, mid = c.params.mid;
  const m = await db.one("SELECT * FROM users WHERE id=? AND owner_id=? AND role='moderator'", [mid, u.id]);
  if (u.role !== "user" || !m) return c.err("Not found", 404);
  const d = await c.body();
  await db.run("UPDATE users SET name=?, perms=?, status=? WHERE id=?",
    [String(d.name || m.name).trim(), db.jd(_clean_perms("perms" in d ? d.perms : db.jl(m.perms, []))), d.status === "blocked" ? "blocked" : "active", mid]);
  if (d.password) {
    if ([...String(d.password)].length < 6) return c.err("Password must be at least 6 characters");
    await db.run("UPDATE users SET pw_hash=? WHERE id=?", [await security.hash_pw(d.password), mid]);
  }
  return { ok: true };
}, { auth: true });

del("/api/team/<int:mid>", async (c) => {
  const u = c.user;
  if (u.role === "user") await db.run("DELETE FROM users WHERE id=? AND owner_id=? AND role='moderator'", [c.params.mid, u.id]);
  return { ok: true };
}, { auth: true });

// ================================================================ profile
put("/api/profile", async (c) => {
  const u = c.user, d = await c.body();
  if (String(d.name || "").trim()) await db.run("UPDATE users SET name=? WHERE id=?", [String(d.name).trim().slice(0, 80), u.id]);
  if (d.new_password) {
    if ([...String(d.new_password)].length < 6) return c.err("Password must be at least 6 characters");
    if (u.pw_hash && !(await security.check_pw(u.pw_hash, d.current_password || ""))) return c.err("Current password is wrong");
    await db.run("UPDATE users SET pw_hash=? WHERE id=?", [await security.hash_pw(d.new_password), u.id]);
  }
  return { ok: true, user: await security.user_public(await db.one("SELECT * FROM users WHERE id=?", [u.id])) };
}, { auth: true });
