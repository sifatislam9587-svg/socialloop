// Public endpoints: Meta webhook, website order hook, media files.  Port of app/routes_hooks.py
import { route, get, post } from "../lib/http.js";
import * as db from "../lib/db.js";
import * as security from "../lib/security.js";
import { background } from "../lib/runtime.js";
import * as channels from "../channels.js";
import * as engine from "../engine.js";

// ---------------------------------------------------------------- media
get("/media/<path:rel>", async (c) => {
  const f = await channels.media_file(c.params.rel);
  if (!f) return c.text_("Not found", 404);
  return new Response(f.bytes, { headers: { "content-type": f.mime || "application/octet-stream", "cache-control": "public, max-age=86400" } });
});

// ---------------------------------------------------------------- signature
async function _secrets() {
  const out = [];
  const [, plat] = await channels.meta_app();
  if (plat) out.push(plat);
  const [, igs] = await channels.ig_app();
  if (igs) out.push(igs);
  for (const r of await db.q("SELECT extra FROM connections WHERE extra LIKE '%app_secret_enc%'")) {
    const s = await security.dec((db.jl(r.extra, {}) || {}).app_secret_enc || "");
    if (s) out.push(s);
  }
  return out;
}
async function hmacHex(secret, raw) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, raw))].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function _valid_signature(c, raw) {
  const ss = await _secrets();
  if (!ss.length) return true;
  const sig = c.headers.get("x-hub-signature-256") || "";
  if (!sig.startsWith("sha256=")) return false;
  for (const s of ss) if (safeEq(sig.slice(7), await hmacHex(s, raw))) return true;
  return false;
}
async function _only_secretless(body) {
  const entries = (body && body.entry) || [];
  if (!entries.length) return false;
  for (const en of entries) {
    const plat = body.object === "instagram" ? "instagram" : "facebook";
    const r = await db.one("SELECT extra FROM connections WHERE platform=? AND external_id=? AND status='active'", [plat, String(en.id)]);
    if (!r || (r.extra || "").includes("app_secret_enc")) return false;
  }
  return true;
}

get("/webhook/meta", async (c) => {
  const tok = ((await db.get_setting(0, "platform", {})) || {}).meta_verify_token;
  if (c.args.get("hub.mode") === "subscribe" && tok && c.args.get("hub.verify_token") === tok)
    return c.text_(c.args.get("hub.challenge", ""), 200);
  return c.text_("forbidden", 403);
});

post("/webhook/meta", async (c) => {
  const raw = new Uint8Array(await c.req.arrayBuffer());
  let body = {};
  try { body = JSON.parse(new TextDecoder().decode(raw)) || {}; } catch { body = {}; }
  if (!(await _valid_signature(c, raw)) && !(await _only_secretless(body))) {
    await db.log(0, "error", "webhook", "Meta message rejected: App Secret in Admin → Settings does not match the Meta app that sent it. Paste the App Secret of your current Meta app.");
    return c.text_("bad signature", 403);
  }
  background((async () => { // learn our own public address once, so photos / order links work without manual setup
    try {
      if (!(await channels.public_base()) && c.url.protocol === "https:") {
        const pf = (await db.get_setting(0, "platform", {})) || {};
        pf.public_url = c.url.origin; await db.set_setting(0, "platform", pf);
      }
    } catch { /* optional */ }
    await _dispatch(body);
  })());
  return c.text_("ok", 200);
});

const _conn = (platform, ext) => db.one("SELECT * FROM connections WHERE platform=? AND external_id=? AND status='active'", [platform, String(ext)]);

async function _dispatch(body) {
  const obj = body.object;
  try {
    for (const entry of body.entry || []) {
      if (obj === "page" || obj === "instagram") {
        const plat = obj === "page" ? "facebook" : "instagram";
        const conn = await _conn(plat, entry.id);
        if (!conn) continue;
        for (const ev of entry.messaging || []) await _messaging(conn, plat, ev);
        for (const ch of entry.changes || []) await _change(conn, plat, ch);
      } else if (obj === "whatsapp_business_account") {
        for (const ch of entry.changes || []) await _whatsapp(ch);
      }
    }
  } catch (e) {
    await db.log(0, "error", "webhook", "Webhook dispatch failed", e && e.message || e);
  }
}

function _att_type(a) {
  const t = a.type, p = a.payload || {};
  if (p.sticker_id) return ["sticker", null];
  if (t === "image" || t === "audio" || t === "video") return [t, p.url];
  if (t === "file") return ["file", p.url];
  return ["text", p.url];
}

async function _receipt(conn, ev) {
  const cust = await db.one("SELECT id FROM customers WHERE conn_id=? AND external_id=?", [conn.id, String((ev.sender || {}).id)]);
  if (!cust) return;
  const ts = Math.trunc((ev.timestamp || 0) / 1000) || db.now();
  if (ev.read) {
    const r = ev.read;
    let upto = null;
    if (r.watermark) upto = Math.trunc(r.watermark / 1000);
    else if (r.mid) {
      const m = await db.one("SELECT created_at FROM messages WHERE customer_id=? AND ext_mid=?", [cust.id, r.mid]);
      upto = m ? m.created_at : db.now();
    }
    upto = (upto || db.now()) + 3;
    await db.run("UPDATE messages SET seen_at=?, delivered_at=CASE WHEN delivered_at=0 THEN ? ELSE delivered_at END WHERE customer_id=? AND direction='out' AND seen_at=0 AND created_at<=?", [ts, ts, cust.id, upto]);
  } else if (ev.delivery) {
    const d = ev.delivery;
    const upto = d.watermark ? Math.trunc(d.watermark / 1000) + 3 : db.now();
    await db.run("UPDATE messages SET delivered_at=? WHERE customer_id=? AND direction='out' AND delivered_at=0 AND created_at<=?", [ts, cust.id, upto]);
  }
}

async function _messaging(conn, plat, ev) {
  if (ev.read || ev.delivery) { await _receipt(conn, ev); return; }
  if (ev.postback && !ev.message) { // a button on a product card was tapped -> treat it like the customer typed it
    const pb = ev.postback, payload = String(pb.payload || "");
    const mm = /^(BUY|INFO):(\d+)$/.exec(payload);
    let txt = String(pb.title || "");
    if (mm) {
      const p = await db.one("SELECT name FROM products WHERE id=?", [parseInt(mm[2], 10)]);
      if (p) txt = mm[1] === "BUY" ? `${p.name} নিতে চাই` : `${p.name} সম্পর্কে বিস্তারিত জানতে চাই`;
    }
    if (txt) await engine.on_inbound(conn, plat, String((ev.sender || {}).id), { mid: pb.mid || `pb_${(ev.sender || {}).id}_${ev.timestamp}`, type: "text", text: txt, media: null, reply_to: null });
    return;
  }
  const m = ev.message;
  if (!m || m.is_deleted) return;
  const sender = String((ev.sender || {}).id), recipient = String((ev.recipient || {}).id);
  const reply_to = (m.reply_to || {}).mid;
  const items = [];
  const atts = m.attachments || [];
  if (!atts.length) {
    let txt = m.text || "";
    if ((m.reply_to || {}).story) txt = "[replied to your story] " + txt;
    items.push({ mid: m.mid, type: "text", text: txt, media: null, reply_to });
  }
  atts.forEach((a, i) => {
    const [t, url] = _att_type(a);
    let text = i === 0 ? (m.text || "") : "";
    if (t === "text" && url) {
      text = (text + " " + url).trim();
      if (["story_mention", "share", "reel", "ig_reel"].includes(a.type)) text = `[${a.type.replace(/_/g, " ")}] ` + text;
    }
    const media = url && ["image", "audio", "video", "file"].includes(t) ? { url } : null;
    items.push({ mid: atts.length > 1 ? `${m.mid}_${i}` : m.mid, type: t, text, media, reply_to });
  });
  if (m.is_echo) {
    const app_id = String(m.app_id || "");
    if (app_id && app_id === String((await channels.meta_app())[0])) return;
    for (const it of items) await engine.on_echo(conn, plat, recipient, it);
    return;
  }
  for (const it of items) await engine.on_inbound(conn, plat, sender, it);
}

async function _change(conn, plat, ch) {
  const f = ch.field, v = ch.value || {};
  await db.log(conn.owner_id, "info", "webhook", `Meta sent a '${f}' event (${v.item || ""} ${v.verb || ""})`);
  if (plat === "facebook" && f === "feed" && v.item === "comment" && v.verb === "add")
    await engine.on_comment(conn, plat, { id: v.comment_id, post_id: v.post_id, text: v.message || "", from_id: (v.from || {}).id, from_name: (v.from || {}).name });
  else if (plat === "instagram" && f === "comments")
    await engine.on_comment(conn, plat, { id: v.id, post_id: (v.media || {}).id, text: v.text || "", from_id: (v.from || {}).id, from_name: (v.from || {}).username });
}

async function _whatsapp(ch) {
  const v = ch.value || {};
  const pid = (v.metadata || {}).phone_number_id;
  const conn = await _conn("whatsapp", pid);
  if (!conn) return;
  for (const st of v.statuses || []) {
    const ts = Math.trunc(Number(st.timestamp) || db.now());
    if (st.status === "read")
      await db.run("UPDATE messages SET seen_at=?, delivered_at=CASE WHEN delivered_at=0 THEN ? ELSE delivered_at END WHERE ext_mid=? AND direction='out'", [ts, ts, st.id]);
    else if (st.status === "delivered")
      await db.run("UPDATE messages SET delivered_at=? WHERE ext_mid=? AND direction='out' AND delivered_at=0", [ts, st.id]);
  }
  const names = {};
  for (const x of v.contacts || []) names[x.wa_id] = (x.profile || {}).name;
  for (const m of v.messages || []) {
    let t = m.type || "text", text = "", media = null;
    if (t === "text") text = (m.text || {}).body || "";
    else if (["image", "video", "audio", "document", "sticker"].includes(t)) {
      const blob = m[t] || {};
      text = blob.caption || "";
      if (t === "document") t = "file";
      if (t !== "sticker") media = { wa_id: blob.id };
    } else if (t === "button") { text = (m.button || {}).text || ""; t = "text"; }
    else if (t === "interactive") { const i = m.interactive || {}; text = ((i.button_reply || i.list_reply || {}).title) || ""; t = "text"; }
    else if (t === "location") { const loc = m.location || {}; text = `[location] https://maps.google.com/?q=${loc.latitude},${loc.longitude}`; t = "text"; }
    else { text = `[${t}]`; t = "text"; }
    await engine.on_inbound(conn, "whatsapp", m.from, { mid: m.id, type: t, text, media, reply_to: (m.context || {}).id, name: names[m.from] });
  }
  for (const m of v.message_echoes || [])
    await engine.on_echo(conn, "whatsapp", m.to, { mid: m.id, type: "text", text: (m.text || {}).body || "" });
}

// ---------------------------------------------------------------- website orders
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "Content-Type", "access-control-allow-methods": "POST, OPTIONS" };

route(["POST", "OPTIONS"], "/hook/order/<token>", async (c) => {
  if (c.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!security.rate_limit("site:" + c.ip, 60, 60)) return c.json({ error: "Too many requests" }, 429, CORS);
  const row = await db.one("SELECT owner_id FROM settings WHERE key='site_token' AND value=?", [db.jd(c.params.token)]);
  if (!row) return c.json({ error: "Invalid token" }, 404, CORS);
  const owner = row.owner_id;
  let d = await c.body();
  if (!d || !Object.keys(d).length) { const f = await c.form(); d = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v)])); }
  let items = d.items;
  if (!(Array.isArray(items) && items.length) && d.product)
    items = [{ product: d.product, variant: d.variant, qty: d.qty || d.quantity || 1, price: d.price }];
  if (!(Array.isArray(items) && items.length)) return c.json({ error: "items required" }, 400, CORS);
  const key = String(d.phone || d.email || "").trim() || "web-" + security.token(6);
  const [cust0] = await engine.upsert_customer(owner, null, "website", key, d.name || d.customer_name, null, "website");
  await db.run("UPDATE customers SET phone=COALESCE(NULLIF(?,''),phone), email=COALESCE(NULLIF(?,''),email), address=COALESCE(NULLIF(?,''),address) WHERE id=?",
    [d.phone ?? null, d.email ?? null, d.address ?? null, cust0.id]);
  const cust = await db.one("SELECT * FROM customers WHERE id=?", [cust0.id]);
  const o = await engine.create_order(owner, cust, { ...d, items }, "website");
  return c.json({ ok: true, order_no: o.order_no }, 200, CORS);
});
