// Facebook Messenger / Instagram / WhatsApp Cloud API plumbing (Meta Graph API). Port of app/channels.py.
import * as db from "./lib/db.js";
import * as security from "./lib/security.js";
import * as storage from "./lib/storage.js";
import { env, fetchT } from "./lib/runtime.js";
import { urlsafeToken, mimeExt, extMime } from "./lib/util.js";
import { sniff_mime } from "./ai.js";

// GRAPH_VER / GRAPH depend on env.GRAPH_VERSION which is only known per request: they are refreshed by _gv() (live bindings).
export let GRAPH_VER = "v21.0";
export let GRAPH = `https://graph.facebook.com/${GRAPH_VER}`;
export function _gv() {
  const v = (env() && env().GRAPH_VERSION) || "v21.0";
  if (v !== GRAPH_VER) { GRAPH_VER = v; GRAPH = `https://graph.facebook.com/${v}`; }
  return v;
}

export class ChannelError extends Error { constructor(m) { super(m); this.name = "ChannelError"; } }

/** code-point aware s[:n] */
const cut = (s, n) => { s = String(s ?? ""); return s.length <= n ? s : [...s].slice(0, n).join(""); };
const pyRstrip = (s) => s.replace(/\/+$/, "");

/** ASYNC (reads settings). */
export async function public_base() {
  const e = env() || {};
  const s = e.PUBLIC_URL || ((await db.get_setting(0, "platform", {})) || {}).public_url || "";
  return pyRstrip(s);
}

export async function conn_token(conn) { return security.dec(conn.token_enc); }

/** graph(method, path, token, params, json, data, files) -> parsed JSON; throws ChannelError. data = form-encoded object. */
export async function graph(method, path, token, params = null, json = null, data = null, files = null) {
  _gv();
  let url = path.startsWith("http") ? path : `${GRAPH}/${path.replace(/^\/+/, "")}`;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== null && v !== undefined) qs.append(k, String(v));
  if ([...qs].length) url += (url.includes("?") ? "&" : "?") + qs.toString();
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  const opts = { method: method.toUpperCase(), headers };
  if (json !== null && json !== undefined) { headers["content-type"] = "application/json"; opts.body = JSON.stringify(json); }
  else if (files) { const fd = new FormData(); for (const [k, v] of Object.entries(data || {})) fd.append(k, String(v)); for (const [k, v] of Object.entries(files)) fd.append(k, v); opts.body = fd; }
  else if (data) { opts.body = new URLSearchParams(Object.entries(data).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, String(v)])); }
  let r, text;
  try {
    r = await fetchT(url, opts, 40);
    text = await r.text();
  } catch (e) {
    throw new ChannelError("Could not reach Meta (network error): " + String((e && e.message) || e).slice(0, 120));
  }
  let j;
  try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  const isObj = j && typeof j === "object" && !Array.isArray(j);
  if (r.status >= 300 || (isObj && j.error)) {
    const err = isObj && j.error && typeof j.error === "object" ? j.error : {};
    const msg = err.message || JSON.stringify(j).slice(0, 300);
    const code = err.code;
    throw new ChannelError(code ? `${msg} (code ${code})` : msg);
  }
  return j;
}

// ---------------------------------------------------------------- media storage
/** Store bytes under m/<owner>/<random><ext>; returns the relative key (URL is /media/<key>). */
export async function save_media(owner, data, mime, ext = null) {
  ext = ext || ((mimeExt((mime || "").split(";")[0])) || ".bin");
  if (ext === ".oga" || ext === ".opus") ext = ".ogg";
  const name = urlsafeToken(14) + ext;
  const base = (mime || "").split(";")[0].trim().toLowerCase();
  const ctype = base && base.includes("/") && base !== "application/octet-stream" ? base : extMime(name);
  const key = `m/${owner}/${name}`;
  await storage.put(key, data, ctype);
  return key;
}

/** ASYNC. -> {bytes, mime, size, key, read_bytes()} | null  (python returned a Path). */
export async function media_file(rel) {
  if (!rel || typeof rel !== "string" || rel.startsWith("/") || rel.split("/").some((p) => p === ".." || p === ".")) return null;
  const o = await storage.get(rel);
  if (!o) return null;
  return { ...o, key: rel, read_bytes() { return o.bytes; } };
}

/** ASYNC (needs public_base). */
export async function media_url(rel) {
  if (!rel) return "";
  if (rel.startsWith("http")) return rel;
  const pb = await public_base();
  if (!pb) throw new ChannelError("PUBLIC_URL is not set — Meta needs a public HTTPS address to fetch media (Admin → Platform settings)");
  return `${pb}/media/${rel}`;
}

/** ffmpeg is not available on Workers: returns the input unchanged (Python does the same without ffmpeg). */
export async function convert_audio(rel, target) { return rel; }

// ---------------------------------------------------------------- sending
/** Send a message to a customer. Returns the platform message id. */
/** Build Messenger/Instagram "generic template" elements from product/order cards. */
async function _elements(cards) {
  const out = [];
  for (const c of (cards || []).slice(0, 10)) {
    const el = { title: cut(c.title || "Item", 78) };
    if (c.subtitle) el.subtitle = cut(c.subtitle, 78);
    if (c.image) { try { el.image_url = await media_url(c.image); } catch { /* card without photo */ } }
    const btns = [];
    for (const b of (c.buttons || []).slice(0, 3)) {
      if (b.url) btns.push({ type: "web_url", url: b.url, title: cut(b.title, 20) });
      else btns.push({ type: "postback", title: cut(b.title, 20), payload: cut(String(b.payload || b.title), 900) });
    }
    if (btns.length) el.buttons = btns;
    if (c.url) el.default_action = { type: "web_url", url: c.url };
    out.push(el);
  }
  return out;
}
const _qr = (list) => (list || []).slice(0, 12).map((t) => ({ content_type: "text", title: cut(String(t), 20), payload: cut(String(t), 900) }));

export async function send(conn, customer, mtype, text = "", media_rel = null, extra = null) {
  const token = await conn_token(conn);
  const plat = conn.platform;
  const to = customer.external_id;
  if (plat === "facebook" || plat === "instagram") {
    const base = "me";
    let msg;
    if (mtype === "text") {
      const bt = ((extra && extra.buttons) || []).filter((b) => b && b.url).slice(0, 3);
      if (bt.length) { // one neat box: the text with link button(s) underneath (button template, up to 640 characters)
        msg = { attachment: { type: "template", payload: { template_type: "button", text: cut(text, 635), buttons: bt.map((b) => ({ type: "web_url", url: b.url, title: cut(b.title, 20) })) } } };
      } else msg = { text: cut(text, 1990) };
      if (extra && (extra.quick_replies || []).length) msg.quick_replies = _qr(extra.quick_replies);
    } else if (mtype === "carousel") {
      msg = { attachment: { type: "template", payload: { template_type: "generic", elements: await _elements(extra && extra.cards) } } };
      if (!msg.attachment.payload.elements.length) throw new ChannelError("Nothing to show in the product cards");
    } else {
      if (mtype === "audio") media_rel = await convert_audio(media_rel, plat);
      msg = { attachment: { type: { image: "image", audio: "audio", video: "video" }[mtype] || "file",
        payload: { url: await media_url(media_rel), is_reusable: false } } };
    }
    const age = Date.now() / 1000 - (customer.last_customer_msg_at || 0);
    // inside Meta's 24 h window = normal reply; outside = try the message tags Meta still allows
    const modes = age <= 86000 ? [["RESPONSE", null]]
      : [...(age <= 6.9 * 86400 ? [["MESSAGE_TAG", "HUMAN_AGENT"]] : []), ["MESSAGE_TAG", "POST_PURCHASE_UPDATE"]];
    let j = null, last = null, body = null;
    for (const [mt, tag] of modes) {
      body = { recipient: { id: to }, messaging_type: mt, message: msg };
      if (tag) body.tag = tag;
      try { j = await graph("POST", _gp(conn, `${base}/messages`), token, null, body); break; }
      catch (e) { if (!(e instanceof ChannelError)) throw e; last = e; }
    }
    if (j === null) throw new ChannelError((age > 86000 ? "Outside Meta's 24-hour messaging window — " : "") + String(last.message));
    const mid = j.message_id ?? "";
    if (!["text", "carousel"].includes(mtype) && text) {
      await graph("POST", _gp(conn, `${base}/messages`), token, null, { recipient: { id: to }, messaging_type: body.messaging_type, ...(body.tag ? { tag: body.tag } : {}), message: { text: cut(text, 1990) } });
    }
    return mid;
  }
  if (plat === "whatsapp") {
    const body = { messaging_product: "whatsapp", to };
    if (mtype === "carousel") { // WhatsApp has no free carousel: send each product as a photo with caption
      let last = "";
      for (const c of ((extra && extra.cards) || []).slice(0, 5)) {
        const cap = [c.title, c.subtitle].filter(Boolean).join("\n");
        const b2 = { messaging_product: "whatsapp", to };
        if (c.image) { b2.type = "image"; b2.image = { link: await media_url(c.image), caption: cut(cap, 1000) }; }
        else { b2.type = "text"; b2.text = { body: cut(cap, 4000), preview_url: true }; }
        const j2 = await graph("POST", `${conn.external_id}/messages`, token, null, b2);
        last = ((j2.messages && j2.messages.length ? j2.messages : [{}])[0]).id ?? last;
      }
      return last;
    }
    const qrs = (extra && extra.quick_replies) || [];
    if (mtype === "text" && extra && (extra.buttons || []).some((b) => b && b.url)) { // WhatsApp: no button template -> link under the text
      text = text + "\n\n" + extra.buttons.filter((b) => b && b.url).map((b) => `${b.title}: ${b.url}`).join("\n");
    }
    if (mtype === "text" && qrs.length) {
      body.type = "interactive";
      if (qrs.length <= 3) body.interactive = { type: "button", body: { text: cut(text, 1000) },
        action: { buttons: qrs.map((t, i) => ({ type: "reply", reply: { id: `qr${i}`, title: cut(String(t), 20) } })) } };
      else body.interactive = { type: "list", body: { text: cut(text, 1000) },
        action: { button: "Options", sections: [{ title: "Options", rows: qrs.slice(0, 10).map((t, i) => ({ id: `qr${i}`, title: cut(String(t), 24) })) }] } };
    } else if (mtype === "text") { body.type = "text"; body.text = { body: cut(text, 4000), preview_url: false }; }
    else {
      if (mtype === "audio") media_rel = await convert_audio(media_rel, "whatsapp");
      const kind = { image: "image", audio: "audio", video: "video" }[mtype] || "document";
      body.type = kind;
      body[kind] = { link: await media_url(media_rel) };
      if (text && ["image", "video", "document"].includes(kind)) body[kind].caption = cut(text, 1000);
    }
    const j = await graph("POST", `${conn.external_id}/messages`, token, null, body);
    return ((j.messages && j.messages.length ? j.messages : [{}])[0]).id ?? "";
  }
  throw new ChannelError("Unsupported platform " + plat);
}

// ---------------------------------------------------------------- presence: "Seen" and "typing…"
/** action: 'seen' | 'typing_on' | 'typing_off'. Best effort — never throws. */
export async function presence(conn, customer, action, last_mid = null) {
  try {
    const token = await conn_token(conn);
    const plat = conn.platform, to = customer.external_id;
    if (plat === "facebook" || plat === "instagram") {
      const act = { seen: "mark_seen", typing_on: "typing_on", typing_off: "typing_off" }[action];
      if (!act) throw new Error("bad action");
      await graph("POST", _gp(conn, "me/messages"), token, null, { recipient: { id: to }, sender_action: act });
    } else if (plat === "whatsapp" && last_mid && (action === "seen" || action === "typing_on")) {
      const body = { messaging_product: "whatsapp", status: "read", message_id: last_mid };
      if (action === "typing_on") body.typing_indicator = { type: "text" };
      await graph("POST", `${conn.external_id}/messages`, token, null, body);
    }
    return true;
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------- profiles & media download
/** Return [name, picture_url]. */
export async function fetch_profile(conn, user_id) {
  const token = await conn_token(conn);
  const plat = conn.platform;
  try {
    if (plat === "facebook") {
      const j = await graph("GET", user_id, token, { fields: "first_name,last_name,profile_pic" });
      if (!j.profile_pic) await db.log(conn.owner_id, "warn", "profile", "Meta sent the name but no profile photo. Raw answer: " + JSON.stringify(j).slice(0, 200));
      return [`${j.first_name ?? ""} ${j.last_name ?? ""}`.trim() || null, j.profile_pic ?? null];
    }
    if (plat === "instagram") {
      const j = await graph("GET", _gp(conn, user_id), token, { fields: "name,username,profile_pic" });
      return [j.name || j.username || null, j.profile_pic ?? null];
    }
  } catch (e) {
    if (!(e instanceof ChannelError)) throw e;
    try {
      await db.log(conn.owner_id, "warn", "profile", "Could not read customer name/photo from Meta (app in Development mode or permission missing)", e.message);
    } catch { /* ignore */ }
  }
  return [null, null];
}

/** -> [bytes(Uint8Array), mime] */
export async function download_url(url, token = null) {
  let r, content;
  try {
    r = await fetchT(url, { headers: token ? { Authorization: "Bearer " + token } : {} }, 60);
    if (r.status < 300) content = new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    throw new ChannelError("download failed: " + String((e && e.message) || e).slice(0, 120));
  }
  if (r.status >= 300) throw new ChannelError(`download failed ${r.status}`);
  let mime = r.headers.get("content-type") || "application/octet-stream";
  try { mime = sniff_mime(mime, content); } catch { /* keep header mime */ }
  return [content, mime];
}

export async function download_wa_media(conn, media_id) {
  const token = await conn_token(conn);
  const j = await graph("GET", media_id, token);
  return download_url(j.url, token);
}

// ---------------------------------------------------------------- comments
export async function comment_reply(conn, comment_id, text) {
  const tok = await conn_token(conn);
  if (conn.platform === "facebook") return graph("POST", `${comment_id}/comments`, tok, null, null, { message: text });
  return graph("POST", _gp(conn, `${comment_id}/replies`), tok, null, null, { message: text });
}

export async function comment_private_reply(conn, comment_id, text) {
  const tok = await conn_token(conn);
  const base = conn.platform === "facebook" ? "me" : conn.external_id;
  return graph("POST", _gp(conn, `${base}/messages`), tok, null, { recipient: { comment_id }, message: { text: cut(text, 1990) } });
}

export async function comment_hide(conn, comment_id) {
  const tok = await conn_token(conn);
  if (conn.platform === "facebook") return graph("POST", comment_id, tok, null, null, { is_hidden: "true" });
  return graph("POST", _gp(conn, comment_id), tok, null, null, { hide: "true" });
}

export async function comment_delete(conn, comment_id) {
  return graph("DELETE", _gp(conn, comment_id), await conn_token(conn));
}

// ---------------------------------------------------------------- OAuth (one-click connect)
export const META_SCOPES_BY = {
  facebook: ["pages_show_list", "pages_messaging", "pages_manage_metadata", "pages_read_engagement", "pages_manage_engagement", "pages_read_user_content"],
  instagram: ["pages_show_list", "pages_manage_metadata", "pages_read_engagement", "pages_messaging", "instagram_basic", "instagram_manage_messages", "instagram_manage_comments"],
  whatsapp: ["business_management", "whatsapp_business_management", "whatsapp_business_messaging"],
};
export const META_SCOPES = [...new Set(Object.values(META_SCOPES_BY).flat())].sort().join(",");
/** Ask Meta only for the permissions the chosen button needs (fewer scary prompts, fewer App-Review items) */
export const meta_scopes = (target) => (META_SCOPES_BY[target] || []).join(",") || META_SCOPES;

// ---------------------------------------------------------------- Instagram Login (no Facebook Page needed)
export const ig_graph = () => `https://graph.instagram.com/${(_gv(), GRAPH_VER)}`;
export const IG_SCOPES = "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments";
export function is_ig_login(conn) {
  try { return !!((db.jl(conn.extra, {}) || {}).ig_login); } catch { return false; }
}
/** Graph path for this connection: graph.instagram.com for Instagram-Login accounts, graph.facebook.com otherwise. */
export function _gp(conn, path) { return is_ig_login(conn) ? `${ig_graph()}/${String(path).replace(/^\/+/, "")}` : path; }
export async function ig_app() {
  const s = (await db.get_setting(0, "platform", {})) || {};
  return [s.ig_app_id ?? "", await security.dec(s.ig_app_secret_enc ?? "")];
}
export async function wa_config_id() { return ((await db.get_setting(0, "platform", {})) || {}).wa_config_id ?? ""; }

/** code -> long-lived Instagram token. Returns [token, user_id]. */
export async function ig_exchange_code(code, redirect_uri) {
  const [app_id, secret] = await ig_app();
  let r, j;
  try {
    r = await fetchT("https://api.instagram.com/oauth/access_token", { method: "POST",
      body: new URLSearchParams({ client_id: app_id, client_secret: secret, grant_type: "authorization_code", redirect_uri, code }) }, 40);
    j = await r.json();
  } catch (e) { throw new ChannelError("Could not reach Instagram: " + String((e && e.message) || e).slice(0, 120)); }
  if (Array.isArray(j.data) && j.data.length) j = j.data[0];
  if (r.status >= 300 || !j.access_token) throw new ChannelError(j.error_message || (j.error || {}).message || JSON.stringify(j).slice(0, 250));
  let tok = j.access_token; const uid = String(j.user_id ?? "");
  try {
    const l = await graph("GET", "https://graph.instagram.com/access_token", null, { grant_type: "ig_exchange_token", client_secret: secret, access_token: tok });
    tok = l.access_token || tok;
  } catch (e) { if (!(e instanceof ChannelError)) throw e; await db.log(0, "warn", "connect", "Instagram long-lived token exchange failed (using short token)", e.message); }
  return [tok, uid];
}
export async function ig_subscribe(token) {
  for (const fields of ["messages,messaging_postbacks,messaging_seen,message_reactions,comments", "messages,messaging_postbacks,comments", "messages"]) {
    try { await graph("POST", `${ig_graph()}/me/subscribed_apps`, token, null, null, { subscribed_fields: fields }); return true; }
    catch (e) { if (!(e instanceof ChannelError)) throw e; }
  }
  return false;
}
/** Instagram-Login tokens live 60 days; refresh those older than 25 days (called from the cron tick). */
export async function refresh_ig_tokens() {
  for (const c of await db.q("SELECT * FROM connections WHERE platform='instagram' AND status='active'")) {
    const ex = db.jl(c.extra, {}) || {};
    if (!ex.ig_login || db.now() - (ex.token_at || 0) < 25 * 86400) continue;
    try {
      const j = await graph("GET", "https://graph.instagram.com/refresh_access_token", null, { grant_type: "ig_refresh_token", access_token: await conn_token(c) });
      if (j.access_token) { ex.token_at = db.now(); await db.run("UPDATE connections SET token_enc=?, extra=? WHERE id=?", [await security.enc(j.access_token), db.jd(ex), c.id]); }
    } catch (e) { if (!(e instanceof ChannelError)) throw e; await db.log(c.owner_id, "warn", "connect", `Could not refresh Instagram token for ${c.name}`, e.message); }
  }
}

/** -> [app_id, app_secret] */
export async function meta_app() {
  const s = (await db.get_setting(0, "platform", {})) || {};
  return [s.meta_app_id ?? "", await security.dec(s.meta_app_secret_enc ?? "")];
}

export async function subscribe_page(page_id, page_token) {
  const F = "messages,messaging_postbacks,message_echoes,feed,message_reactions";
  const tries = [F + ",message_reads,message_deliveries,messaging_seen", F + ",message_reads,message_deliveries", F];
  for (const f of tries) {
    try { await graph("POST", `${page_id}/subscribed_apps`, page_token, null, null, { subscribed_fields: f }); return true; }
    catch (e) { if (!(e instanceof ChannelError)) throw e; }
  }
  return false;
}
