// In-app notifications, Telegram alerts and outgoing webhooks (CRM / n8n / Make / Zapier). Port of app/notify.py.
import * as db from "./lib/db.js";
import * as security from "./lib/security.js";
import { background, fetchT } from "./lib/runtime.js";
import * as push from "./push.js";

const S = (e) => (e && e.message !== undefined ? String(e.message) : String(e));

export async function notify(owner, kind, title, body = "", link = "") {
  await db.run("INSERT INTO notifications(owner_id,kind,title,body,link,created_at) VALUES(?,?,?,?,?,?)", [owner, kind, title, String(body).slice(0, 500), link, db.now()]);
}

async function _telegram(token, chat_id, text) {
  const r = await fetchT(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id, text: String(text).slice(0, 3800), parse_mode: "HTML", disable_web_page_preview: true }),
  }, 20);
  if (r.status >= 300) throw new Error("Telegram: " + (await r.text()).slice(0, 200));
}

/** Email needs raw SMTP, which Cloudflare Workers cannot open. Use Telegram alerts instead. */
async function _email() {
  throw new Error("Email (SMTP) alerts are not available on the Cloudflare build — use Telegram alerts");
}
export async function send_email(to, subject, body) { return _email(to, subject, body); }

const LINKS = { error: "#/activity", token_expired: "#/activity", new_order: "#/orders", new_comment: "#/comments", new_lead: "#/customers", ai_confused: "#/inbox", payment: "#/plans" };

export async function alert(owner, event, title, body = "") {
  const link = LINKS[event] || "#/inbox";
  await notify(owner, event, title, body, ["error", "token_expired"].includes(event) ? "#/activity" : "");
  try { await push.to_owner(owner, event, title, body, link); } catch { /* never break the caller */ }
  const cfg = await db.get_setting(owner, "alerts");
  if (!cfg.events[event]) return;
  const text = `<b>Social Loop</b> — ${title}\n${body}`;
  await background((async () => {
    try {
      const tg = cfg.telegram;
      if (tg.enabled && tg.token && tg.chat_id) await _telegram((await security.dec(tg.token)) || tg.token, tg.chat_id, text);
    } catch (e) { await db.log(owner, "error", "alerts", "Alert delivery failed", S(e)); }
  })());
}

export async function test_alert(owner) {
  const cfg = await db.get_setting(owner, "alerts");
  const out = {};
  const tg = cfg.telegram;
  if (tg.token && tg.chat_id) {
    try { await _telegram((await security.dec(tg.token)) || tg.token, tg.chat_id, "✅ <b>Social Loop</b> test alert — Telegram is connected."); out.telegram = "sent"; }
    catch (e) { out.telegram = S(e).slice(0, 160); }
  }
  if (cfg.email && cfg.email.to) out.email = "Email alerts are not available on the Cloudflare build — use Telegram";
  return out;
}

// ---------------------------------------------------------------- outgoing webhooks
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmacHex(secret, bodyBytes) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, bodyBytes));
}

export async function emit(owner, event, data) {
  const all = await db.q("SELECT * FROM hooks WHERE owner_id=? AND active=1", [owner]);
  const hooks = all.filter((h) => { const ev = db.jl(h.events, []) || []; return ev.includes(event) || ev.includes("*"); });
  if (!hooks.length) return;
  const payload = { event, timestamp: db.now(), data };
  await background((async () => {
    const body = new TextEncoder().encode(JSON.stringify(payload, (k, v) => (typeof v === "bigint" ? Number(v) : v)));
    for (const h of hooks) {
      const headers = { "content-type": "application/json", "user-agent": "SocialLoop/1.0", "x-socialloop-event": event };
      if (h.secret) headers["x-socialloop-signature"] = "sha256=" + (await hmacHex(h.secret, body));
      let st;
      try {
        const r = await fetchT(h.url, { method: "POST", headers, body }, 15);
        st = String(r.status);
        if (r.status >= 300) await db.log(owner, "warn", "webhook", `Webhook '${h.name}' returned ${r.status}`, (await r.text()).slice(0, 300));
      } catch (e) { st = "error"; await db.log(owner, "error", "webhook", `Webhook '${h.name}' failed`, S(e)); }
      await db.run("UPDATE hooks SET last_status=?, last_at=? WHERE id=?", [st, db.now(), h.id]);
    }
  })());
}

export const EVENTS = ["lead.created", "customer.updated", "message.received", "message.sent", "order.created", "order.updated", "comment.received"];
