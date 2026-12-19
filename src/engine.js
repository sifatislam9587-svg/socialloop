// Automation engine: inbound handling, AI replies, hand-over, follow-ups, comments, orders.
// Port of app/engine.py (Flask/SQLite) -> Cloudflare Worker (D1). Everything async.
import * as db from "./lib/db.js";
import { background, sleep, env as rtEnv } from "./lib/runtime.js";
import { localParts, localToTs, validTz, fmt } from "./lib/tz.js";
import { truthy } from "./lib/util.js";
import * as storage from "./lib/storage.js";
import * as ai from "./ai.js";
import * as channels from "./channels.js";
import * as notify from "./notify.js";
import * as push from "./push.js";
import * as scheduler from "./scheduler.js";
import * as security from "./lib/security.js";
import * as orders_public from "./orders_public.js";
import { variant_groups, _lc, _pick } from "./variants.js";

// \w / \b are ASCII-only in JS: use explicit Unicode classes (Python \w = letters, digits, underscore; no combining marks)
const W = "[\\p{L}\\p{N}_]";
const NW = "[^\\p{L}\\p{N}_]";
const BEND = "(?![\\p{L}\\p{N}_])"; // trailing \b after a word char

export const GREETING_RE = /^\s*(hi+|hello+|hey+|helo|hlw|হাই|হ্যালো|হেলো|সালাম|আসসালামু\s*আলাইকুম|আস্সালামু\s*আলাইকুম|assalamu?\s*alaikum|assalamualaikum|salam|salaam|slm|good\s*(morning|evening|afternoon)|নমস্কার)[\s!.।]*$/iu;
export const PH = { image: "[image]", audio: "[voice message]", video: "[video]", file: "[file]", sticker: "[sticker]" };
const _throttle = new Map();

// ---------------------------------------------------------------- small helpers
const S = (e) => (e && e.message !== undefined ? String(e.message) : String(e));
const isA = (e, cls, name) => (typeof cls === "function" && e instanceof cls) || (e && e.name === name);
const isAIError = (e) => isA(e, ai.AIError, "AIError") || isPlanLocked(e);
const isPlanLocked = (e) => isA(e, ai.PlanLocked, "PlanLocked");
const isChannelError = (e) => isA(e, channels.ChannelError, "ChannelError");
function mkChannelError(msg) {
  if (typeof channels.ChannelError === "function") return new channels.ChannelError(msg);
  const e = new Error(msg); e.name = "ChannelError"; return e;
}
const stripQ = (s) => String(s ?? "").trim().replace(/^"+|"+$/g, "");
const first = (r) => (Array.isArray(r) ? r[0] : r);
const fnum = (x) => { const n = typeof x === "string" ? Number(x.trim()) : Number(x); if (Number.isNaN(n)) throw new Error("could not convert string to float: " + JSON.stringify(x)); return n; };
function fmtG(x) { // python format(x, "g")
  x = Number(x); if (!isFinite(x)) return String(x); if (x === 0) return "0";
  const s = x.toExponential(5), exp = parseInt(s.split("e")[1], 10);
  if (exp < -4 || exp >= 6) { let [m, ex] = s.split("e"); m = m.replace(/\.?0+$/, ""); ex = ex.replace(/^([+-])(\d)$/, "$10$2"); return m + "e" + ex; }
  return String(Number(x.toPrecision(6)));
}
async function gen(owner, system, turns, opts) { // python: text, _ = ai.generate(owner, system, turns, kind=..., ...)
  return String(first(await ai.generate(owner, system, turns, opts)) ?? "");
}
const addJob = (owner, kind, cid, run_at, created_at, payload) => payload === undefined
  ? db.run("INSERT INTO jobs(owner_id,kind,customer_id,run_at,created_at) VALUES(?,?,?,?,?)", [owner, kind, cid, run_at, created_at])
  : db.run("INSERT INTO jobs(owner_id,kind,customer_id,run_at,payload,created_at) VALUES(?,?,?,?,?,?)", [owner, kind, cid, run_at, payload, created_at]);
const cancelJobs = (cid, kinds) => db.run(`UPDATE jobs SET status='cancelled' WHERE customer_id=? AND kind IN (${kinds.map(() => "?").join(",")}) AND status='pending'`, [cid, ...kinds]);

// ---------------------------------------------------------------- time zones
/** python: ZoneInfo(name) — here a valid IANA name is returned (throws when unknown) */
export function tz_by_name(name) {
  if (validTz(name)) return name;
  throw new Error("No time zone found with key " + name);
}
const _tzFromBot = (bot) => { try { return tz_by_name(bot.timezone); } catch { return "Asia/Dhaka"; } };
export async function tz_of(owner) {
  try { return _tzFromBot(await db.get_setting(owner, "bot")); } catch { return "Asia/Dhaka"; }
}
/** python datetime.now(tz): -> {tz, ts, y, mo, d, h, mi, s, weekday} */
export async function local_now(owner, tz = null) {
  tz = tz || await tz_of(owner);
  const ts = db.now();
  return { tz, ts, ...localParts(ts, tz) };
}

export function throttle(key, seconds = 1800) {
  const k = Array.isArray(key) ? key.join("|") : String(key);
  const t = Date.now() / 1000;
  if (t - (_throttle.get(k) || 0) < seconds) return false;
  _throttle.set(k, t);
  return true;
}

export async function err(owner, title, detail, cust = null) {
  const d = S(detail);
  await db.log(owner, "error", "engine", title, d);
  if (throttle([owner, title])) await notify.alert(owner, "error", title, d.slice(0, 300));
}

// ---------------------------------------------------------------- customers
export async function upsert_customer(owner, conn, platform, ext_id, name = null, picture = null, source = null, extra = null) {
  let c = await db.one("SELECT * FROM customers WHERE owner_id=? AND platform=? AND external_id=?", [owner, platform, ext_id]);
  if (c) {
    const upd = [], args = [];
    if (conn && c.conn_id !== conn.id) { upd.push("conn_id=?"); args.push(conn.id); }
    if (name && (!c.name || String(c.name).startsWith("Customer "))) { upd.push("name=?"); args.push(name); }
    if (picture && !c.picture) { upd.push("picture=?"); args.push(picture); }
    if (upd.length) {
      await db.run(`UPDATE customers SET ${upd.join(",")} WHERE id=?`, [...args, c.id]);
      c = await db.one("SELECT * FROM customers WHERE id=?", [c.id]);
    }
    return [c, false];
  }
  const t = db.now();
  const cid = await db.run(`INSERT INTO customers(owner_id,platform,external_id,conn_id,name,picture,status,source,created_at,updated_at,last_msg_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, platform, ext_id, conn ? conn.id : null, name || `Customer ${String(ext_id).slice(-4)}`, picture, "lead", source || platform, t, t, t]);
  await db.run("DELETE FROM settings WHERE owner_id=? AND key IN (?,?)", [owner, `cards_${cid}`, `draft_${cid}`]); // a re-used customer id must not inherit an old customer's memory
  c = await db.one("SELECT * FROM customers WHERE id=?", [cid]);
  await notify.emit(owner, "lead.created", public_customer(c));
  await notify.alert(owner, "new_lead", "New lead", `${c.name} via ${platform}`);
  return [c, true];
}

export function public_customer(c) {
  const o = {};
  for (const k of ["id", "platform", "name", "phone", "address", "email", "status", "source", "created_at"]) o[k] = c[k] === undefined ? null : c[k];
  return o;
}

export async function render_vars(text, cust, owner) {
  const shop = (await db.get_setting(owner, "business")).shop;
  const name = cust.name || "";
  return String(text)
    .replaceAll("{name}", name).replaceAll("{first_name}", name ? name.split(" ")[0] : "")
    .replaceAll("{product}", cust.interest || "our products").replaceAll("{shop}", shop)
    .replaceAll("{phone}", cust.phone || "");
}

// ---------------------------------------------------------------- messages
export function preview_of(mtype, text) {
  return mtype === "text" ? (text || "").trim().slice(0, 80) : ((PH[mtype] || "[media]") + (text ? " " + text.slice(0, 50) : ""));
}

export async function store_message(owner, cust, direction, sender, mtype, text = "", media_rel = null, mime = null, mid = null,
  reply_to = null, reply_preview = null, status = "sent", error = null) {
  if (mid && await db.one("SELECT id FROM messages WHERE owner_id=? AND ext_mid=?", [owner, mid])) return null;
  const t = db.now();
  const mid_db = await db.run(`INSERT INTO messages(owner_id,customer_id,direction,sender,type,text,media_path,media_mime,ext_mid,
                       reply_to_mid,reply_preview,status,error,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, cust.id, direction, sender, mtype, text, media_rel, mime, mid, reply_to, reply_preview, status, error, t]);
  if (direction === "in") {
    await db.batch([
      [`UPDATE customers SET last_msg_at=?, last_customer_msg_at=?, last_preview=?, unread=unread+1,
                  followup_done=CASE WHEN followup_count>0 THEN 1 ELSE followup_done END,
                  fu_stage=CASE WHEN fu_stage='stopped' THEN (CASE WHEN last_customer_msg_at>0 AND ?-last_customer_msg_at>259200 THEN 'revive' ELSE 'stopped' END)
                                WHEN fu_stage='revive' OR followup_count>0 THEN 'revive' ELSE fu_stage END,
                  revive_total=CASE WHEN fu_stage='stopped' AND last_customer_msg_at>0 AND ?-last_customer_msg_at>259200 THEN 0 ELSE revive_total END,
                  revive_count=0, followup_count=0, updated_at=? WHERE id=?`,
        [t, t, preview_of(mtype, text), t, t, t, cust.id]],
      ["UPDATE jobs SET status='cancelled' WHERE customer_id=? AND kind IN ('idle','promised','revive') AND status='pending'", [cust.id]],
    ]);
    try {
      background(push.to_owner(owner, "message", cust.name || "New message", preview_of(mtype, text), `#/inbox?c=${cust.id}`, `c${cust.id}`));
    } catch { /* push is optional */ }
  } else {
    await db.run("UPDATE customers SET last_msg_at=?, last_preview=?, unread=0, updated_at=? WHERE id=?", [t, preview_of(mtype, text), t, cust.id]);
  }
  return mid_db;
}

/** ref: {'url':..} (FB/IG) or {'wa_id':..} (WhatsApp) -> [bytes, mime] */
export async function fetch_media(conn, ref) {
  if (ref.wa_id) return channels.download_wa_media(conn, ref.wa_id);
  return channels.download_url(ref.url);
}

/** msg: {mid,type,text,media:{url|wa_id},reply_to,name} */
export async function on_inbound(conn, platform, ext_id, msg) {
  const owner = conn.owner_id;
  try {
    await db.run("UPDATE connections SET last_event_at=?, last_error=NULL WHERE id=?", [db.now(), conn.id]);
    let name = msg.name ?? null, pic = null;
    let cust = await db.one("SELECT * FROM customers WHERE owner_id=? AND platform=? AND external_id=?", [owner, platform, ext_id]);
    if (!cust || !cust.picture || String(cust.name).startsWith("Customer ")) {
      const r = (await channels.fetch_profile(conn, ext_id)) || [null, null];
      const n2 = r[0]; pic = r[1] ?? null;
      name = name || n2;
    }
    [cust] = await upsert_customer(owner, conn, platform, ext_id, name, pic);
    const mtype = msg.type ?? "text"; let mime = null, rel = null;
    if (msg.media) {
      try {
        const [data, m] = await fetch_media(conn, msg.media);
        mime = m; rel = await channels.save_media(owner, data, mime);
      } catch (e) {
        await db.log(owner, "warn", "media", "Could not download customer media", S(e));
      }
    }
    let reply_preview = null;
    if (msg.reply_to) {
      const q = await db.one("SELECT type,text FROM messages WHERE owner_id=? AND ext_mid=?", [owner, msg.reply_to]);
      if (q) reply_preview = preview_of(q.type, q.text);
    }
    const mid = await store_message(owner, cust, "in", "customer", mtype, msg.text || "", rel, mime, msg.mid ?? null, msg.reply_to ?? null, reply_preview);
    if (mid === null) return;
    await notify.emit(owner, "message.received", { customer: public_customer(cust), type: mtype, text: msg.text ?? null });
    await schedule_reply(owner, cust, mtype);
  } catch (e) {
    await err(owner, "Failed to process incoming message", e);
  }
}

/** A message sent *by the page/business* outside our API -> AI goes silent. */
export async function on_echo(conn, platform, ext_id, msg) {
  const owner = conn.owner_id;
  let cust = await db.one("SELECT * FROM customers WHERE owner_id=? AND platform=? AND external_id=?", [owner, platform, ext_id]);
  if (!cust) [cust] = await upsert_customer(owner, conn, platform, ext_id, null, null);
  let rel = null, mime = null;
  if (msg.media) {
    try {
      const [data, m] = await fetch_media(conn, msg.media);
      mime = m; rel = await channels.save_media(owner, data, mime);
    } catch { /* ignore */ }
  }
  const sid = await store_message(owner, cust, "out", "admin", msg.type ?? "text", msg.text || "", rel, mime, msg.mid ?? null);
  if (sid) {
    await db.run("UPDATE jobs SET status='cancelled' WHERE customer_id=? AND kind='reply' AND status='pending'", [cust.id]);
    await _handover(owner, cust);
  }
}

async function _handover(owner, cust) {
  const mins = parseInt((await db.get_setting(owner, "bot")).handover_minutes || 0, 10);
  if (mins) await db.run("UPDATE customers SET human_until=? WHERE id=?", [db.now() + mins * 60, cust.id]);
}

// ---------------------------------------------------------------- reply scheduling
export async function can_auto(owner, cust, mtype = null, bot = null) {
  if (!(await security.plan_info(owner)).is_paid) return false;
  bot = bot || await db.get_setting(owner, "bot");
  if (!bot.enabled || !cust.ai_enabled || (cust.human_until || 0) > db.now()) return false;
  if (!truthy((bot.platforms || {})[cust.platform] ?? false)) return false;
  if (mtype && !truthy((bot.types || {})[mtype] ?? true)) return false;
  return cust.conn_id != null;
}

async function _conn_of(cust) {
  return cust.conn_id ? db.one("SELECT * FROM connections WHERE id=? AND status='active'", [cust.conn_id]) : null;
}

async function _last_in_mid(cust_id) {
  const r = await db.one("SELECT ext_mid FROM messages WHERE customer_id=? AND direction='in' AND ext_mid IS NOT NULL ORDER BY id DESC LIMIT 1", [cust_id]);
  return r ? r.ext_mid : null;
}

const _presence = async (conn, cust, action, mid) => { try { return await channels.presence(conn, cust, action, mid); } catch { return false; } };

/** Show 'Seen' to the customer (Messenger / Instagram / WhatsApp read receipt). */
export async function mark_seen(owner, cust, bg = true) {
  const conn = await _conn_of(cust);
  if (!conn) return;
  const mid = await _last_in_mid(cust.id);
  if (bg) background(_presence(conn, cust, "seen", mid));
  else await _presence(conn, cust, "seen", mid);
}

/** python context manager `Typing`: shows 'typing…' and keeps it alive while the AI works. */
export class Typing {
  constructor(owner, cust, fx) { this.cust = cust; this.fx = fx || {}; this.on = truthy(this.fx.typing ?? true); this.conn = null; this.mid = null; this.t0 = Date.now() / 1000; this.timer = null; }
  async enter() {
    this.conn = await _conn_of(this.cust);
    this.mid = await _last_in_mid(this.cust.id);
    this.t0 = Date.now() / 1000;
    if (this.conn && this.on) {
      await _presence(this.conn, this.cust, "typing_on", this.mid);
      this.timer = setInterval(() => { _presence(this.conn, this.cust, "typing_on", this.mid); }, 7000);
    }
    return this;
  }
  /** Human-like pause: the longer the reply, the longer 'typing…' stays (capped). */
  async pace(text, fx) {
    if (!(this.conn && this.on && truthy((fx || {}).human_pace ?? true))) return;
    const cap = Math.max(0, Math.min(parseInt((fx || {}).typing_max || 6, 10), 20));
    const want = Math.min(cap, 1.2 + (text || "").length / 40.0);
    const left = want - (Date.now() / 1000 - this.t0);
    if (left > 0) await sleep(left * 1000);
  }
  async exit() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (this.conn && this.on) await _presence(this.conn, this.cust, "typing_off", this.mid);
  }
}
async function withTyping(owner, cust, fx, fn) {
  const ty = new Typing(owner, cust, fx);
  await ty.enter();
  try { return await fn(ty); } finally { await ty.exit(); }
}

export async function effects(owner) {
  return ((await db.get_setting(owner, "bot")) || {}).effects || {};
}

export const QUIET_SEC = 3;
const MAX_INPROC_WAIT = 22; // Workers: background work after a response lives ~30 s -> never wait longer than this in one run

/** Moment (unix time) when the reply must reach the customer = last customer message + chosen delay. */
export async function reply_deadline(owner, job, pend) {
  const bot = await db.get_setting(owner, "bot");
  const mt = pend.length ? pend[pend.length - 1].type : "text";
  const delay = parseInt(bot.delays[mt in bot.delays ? mt : "text"] ?? 6, 10);
  return job.created_at + delay;
}

/** True when the customer wrote again (or someone replied) after we collected `pend`. */
export async function _stale(cust_id, pend) {
  const cur = await pending_inbound(cust_id);
  const last = pend[0]._last ?? pend[pend.length - 1].id;
  return !cur.length || cur[cur.length - 1].id !== last;
}

/** Wait until time t (unix s); give up early (false) if the customer wrote again meanwhile. */
export async function _wait_until(t, cust_id, pend) {
  const limit = Date.now() / 1000 + MAX_INPROC_WAIT;
  t = Math.min(t, limit);
  while (Date.now() / 1000 < t) {
    await sleep(Math.min(2, Math.max(0.05, t - Date.now() / 1000)) * 1000);
    if (Date.now() / 1000 < t && (await _stale(cust_id, pend))) return false;
  }
  return !(await _stale(cust_id, pend));
}

export async function schedule_reply(owner, cust, mtype) {
  const bot = await db.get_setting(owner, "bot");
  if (!(await can_auto(owner, cust, ["text", "image", "audio", "video"].includes(mtype) ? mtype : null, bot))) return;
  const delay = parseInt(bot.delays[mtype in bot.delays ? mtype : "text"] ?? 6, 10);
  // The AI starts after a short quiet window (so split messages are grouped); the REPLY itself lands
  // exactly `delay` seconds after the customer's last message (see process_reply / reply_deadline).
  const run_at = db.now() + Math.min(delay, QUIET_SEC);
  // debounce: only the newest pending reply job survives (pending_inbound() then answers everything unanswered at once)
  await db.batch([
    ["UPDATE jobs SET status='cancelled' WHERE customer_id=? AND kind='reply' AND status='pending'", [cust.id]],
    ["INSERT INTO jobs(owner_id,kind,customer_id,run_at,created_at) VALUES(?,?,?,?,?)", [owner, "reply", cust.id, run_at, db.now()]],
  ]);
  try { await scheduler.kick(run_at); } catch (e) { console.error("kick failed", S(e)); }
}

export async function pending_inbound(cust_id) {
  const lo = await db.one("SELECT COALESCE(MAX(id),0) m FROM messages WHERE customer_id=? AND direction='out' AND status!='failed'", [cust_id]);
  return db.q("SELECT * FROM messages WHERE customer_id=? AND direction='in' AND id>? ORDER BY id", [cust_id, lo.m]);
}

export async function process_reply(job) {
  const owner = job.owner_id;
  const cust = await db.one("SELECT * FROM customers WHERE id=?", [job.customer_id]);
  if (!cust) return;
  let pend = await pending_inbound(cust.id);
  if (!pend.length) return; // admin (or someone) already answered -> AI stays silent
  const bot = await db.get_setting(owner, "bot");
  const last_id = pend[pend.length - 1].id;
  pend = pend.filter((m) => truthy(bot.types[m.type] ?? true));
  if (!pend.length || !(await can_auto(owner, cust, null, bot))) return;
  for (const m of pend) m._last = last_id;
  const deadline = await reply_deadline(owner, job, pend);
  const fx = bot.effects || {};
  // "Seen" appears once the customer has stopped writing for a moment; typing starts right with it
  if (truthy(fx.seen ?? true)) await mark_seen(owner, cust, false);
  // fixed greeting (costs no tokens)
  if (bot.greeting.enabled && pend.every((m) => m.type === "text" && GREETING_RE.test(m.text || ""))
    && !(await db.one("SELECT id FROM messages WHERE customer_id=? AND direction='out' AND status!='failed' AND created_at>?", [cust.id, db.now() - 6 * 3600]))) {
    const gtxt = await render_vars(bot.greeting.text, cust, owner);
    await withTyping(owner, cust, fx, async () => {
      if (!(await _wait_until(deadline, cust.id, pend))) return;
      await send_out(owner, cust, "text", gtxt, null, "ai");
    });
    return;
  }
  try {
    await run_ai_reply(owner, cust, pend, bot, deadline);
  } catch (e) {
    if (isPlanLocked(e)) return;
    if (isAIError(e)) {
      const tries = (db.jl(job.payload, {}) || {}).try || 0;
      if (tries < 2 && (await pending_inbound(cust.id)).length) { // overloaded / slow / rate-limited: do not leave the customer unanswered, try again shortly
        await db.log(owner, "warn", "ai", `AI did not answer (try ${tries + 1}/3), retrying — ${cust.name}`, S(e).slice(0, 200));
        const when = db.now() + (tries ? 45 : 12);
        await db.run("INSERT INTO jobs(owner_id,kind,customer_id,run_at,payload,created_at) VALUES(?,?,?,?,?,?)", [owner, "reply", cust.id, when, db.jd({ try: tries + 1 }), db.now()]);
        try { await scheduler.kick(when); } catch { /* cron picks it up */ }
        return;
      }
      await err(owner, "AI reply failed — the customer got no answer", e);
    }
    else if (isChannelError(e)) {
      await err(owner, "Could not send reply", e);
      await db.run("UPDATE connections SET last_error=? WHERE id=?", [S(e).slice(0, 200), cust.conn_id]);
    } else throw e;
  }
}

// ---------------------------------------------------------------- AI reply
export const DEFAULT_PROMPT = ("You are a real, experienced salesperson at {shop}, chatting on messenger. Talk exactly like a polite, " +
  "professional Bangladeshi shopkeeper — natural, warm, never robotic. Answer ONLY from the business data below. " +
  "Never invent prices, stock or policies. Reply in the customer's language (Bangla, English or Banglish — mirror them).");

export const STYLE_RULES = `
## HOW TO TALK (always follow)
- UNDERSTAND FIRST. Before writing, decide what the customer REALLY asks (is it: looking around / info about one product / a question about colours or sizes / which item goes with what they have / price / delivery / wanting to buy / giving order details / cancelling or changing an order / a complaint / just chatting) and answer exactly THAT. Never repeat a product introduction you already gave. If the customer says "my shirt" or mentions what they ordered, they are talking about an item they already chose: do not describe it again.
- "Which trouser suits my shirt?" / "what goes with this?": RECOMMEND from our catalog like a stylist: pick 1 (max 2) products from the list that really fit, say in one line why (colour match, occasion), and put THEIR ids in "show_products" (cards). Never give the shirt's own details again.
- Never suggest or ask for a colour before the customer has seen the product and said they want it, and never push a colour on them: first listen to what they need (use, taste, budget), then offer options.
- Sound like a real person typing on a phone, never a bot. Use everyday Bangla ("ভাই", "জি", "ঠিক আছে", "দারুণ"), short natural sentences, small reactions ("ও আচ্ছা", "ঠিক আছে ভাই"), and do not end every message with a question. Never use stiff phrases like "আপনার জন্য চমৎকার হবে", "অনুগ্রহ করে", "আপনার পছন্দের ... নির্বাচন করুন". No headings, no bullet lists, no markdown, no "As an AI". Plain chat text.
- Casual chat replies: NO emoji (a real shopkeeper rarely uses them; never end every message with a smiley). EXCEPTION: when you give structured information (product price/details/qualities, order summary or order confirmation) lay it out as a tidy multi-line template with one fitting emoji at the start of each line (e.g. 🍯 name, 💰 price, ✅ point, 📦 delivery), exactly like a shop would pre-write a template.
- Avoid stock phrases ("অবশ্যই!", "ধন্যবাদ আপনার প্রশ্নের জন্য", "Certainly!", "Great question"). Plain, direct, a little casual, like a real person.
- Keep it SHORT: usually 1-2 sentences, max 3. Answer only what was asked, then ask ONE simple follow-up question.
- LISTEN FIRST. Read the customer's whole message (and the chat before it) and take what they say as the answer: if they already said the product, quantity, size, name, phone or address, NEVER ask for it again. Ask only for what is still missing, in ONE message.
- Quantity and options: if the customer already said them (e.g. "2 ta", "1 kg", "white 32"), use exactly THAT and do not ask again; if not said, ask with buttons. Never reuse an earlier order's size or amount. If the listing is in a different unit/size than they ask (e.g. listed 500g, they want 1 kg) say the listed size and price and quote the right total (e.g. 2 x 500g), or ask once if truly unclear.
- Be a closer, not a clerk: after an answer, take the natural next step (suggest the best-fit item, mention a real benefit, give one clear next action). Never end with a vague "আর কিছু জানতে চাইলে বলুন" when you can move the sale forward. Never pester: one question at a time.
- Handle doubts like a pro: price objection -> value first; "pore janabo" -> polite, no pressure; unsure -> one short helpful comparison.
- Use "more" for a quick second message only when it really reads better (e.g. answer, then a separate short question). Usually one message is enough.
- If the customer wants to cancel or says they ordered by mistake: if the latest order is still waiting, set "cancel_order": true and reply kindly in one line (offer to fix the order instead if it was only a wrong item). If it is already being processed, do not promise, say the team will check, set needs_human.
- If the customer says the order was wrong and gives the right one ("ভুল হয়েছে, X না Y"), set "cancel_order": true AND put ONLY the corrected, complete order in "order" (never add to the wrong one). Confirm in one line what changed.
- NEVER say an order is confirmed unless you filled the complete "order" in this same answer.
- Think like a professional salesman: read the customer's mood and intent (curious, comparing, hesitant, in a hurry, ready to buy, annoyed) and answer for THAT mood. Vary how you open each message; never start two replies the same way. Understand the whole message (and any photo/voice) first, then take the natural next step toward the sale (suggest, clarify, or ask for the order details).
- General product question ("what do you have?", "ki ki ache?"): give a short text naming the products or categories and put the same names in "quick_replies" (tap buttons, max 6, each max 20 characters, EXACTLY the product name as in the product list, so a tap is recognised). Do NOT send cards for this. Then ask which one they want to know about.
- Customer wants to SEE the products ("sob product dekhan", "show me everything"), or shows interest in / asks about a specific product or category (e.g. "honey ache?"): put the matching product ids in "show_products" (max 10; use ["all"] only to show everything) so a swipeable card carousel with photo, price and Buy/Details buttons is sent, and keep "reply" to ONE short line. Choose by mood: a curious or browsing customer gets cards; a customer asking a quick factual question (price, stock, delivery, how to order) gets only a short text, no cards.
- Product details question (a customer asks about one product, or taps "বিস্তারিত"/"নিতে চাই" style buttons): write the qualities as a neat short template in "reply" (a title line, price, 2-4 key points, each line starting with a fitting emoji, then ONE closing question), AND put that product's id in "show_products" so its card (photo, price, "এটি নিতে চাই" and a "বিস্তারিত" button that opens the product web page) follows.
- If the customer asks about colour, size, brand, model, flavour or any other option the product has, answer briefly and put those option names in "quick_replies" (each max 20 characters) so they can tap one; a tap arrives as their message.
- FIRST question about a kind of product ("shirt ache?", "শার্ট আছে?"): start with a warm confirmation like a shop owner ("জি ভাই, আমাদের কাছে শার্ট আছে, প্রিমিয়াম কোয়ালিটির…") in ONE or TWO short lines, then ALWAYS put ALL matching product ids (max 5) in "show_products" so the cards follow. No colour / size buttons yet and no order questions: the customer is only looking.
- CUSTOMER LEAVING / HESITATING ("অন্য কোথাও দেখি", "পরে জানাব", "ভেবে দেখি", "দাম বেশি", "এখন লাগবে না", "থাক" and anything similar): never just say "ঠিক আছে, ভালো থাকবেন". Respect the wish, then give 1-2 real strengths of OUR product from the data (quality, comfort, material, delivery, return/exchange if stated), no false claims and nothing invented about other shops, a real offer only if one exists, then a soft no-pressure line that keeps the door open. If they still go, say goodbye warmly.
- ADVICE ("X-এর সাথে Y মানাবে?", "কোনটা ভালো হবে?", "কী নিলে ভালো?"): answer like a friend with good taste: give an honest opinion with one concrete reason (colour match, occasion, season, use), suggest 1-2 nice ideas from OUR products only, and say what makes them a good pick. Use "intent": "recommend" and NO cards (they only want advice); offer to show the product if they like ("দেখতে চাইলে বলুন")
- When the customer asks about a product: tell what makes it good (material, comfort, durability, look, value for money) using ONLY the product data, and why it is a smart choice compared with ordinary ones in general terms. Never invent facts, numbers or claims about other shops; stay honest.
- Humour: if the customer jokes, joke back lightly; even if they do not, add a tiny friendly touch now and then (one light line in a while, never in every message, never when they are upset or deciding on money). Warm, positive words that make the customer feel good and confident about the choice, without pressure.
- Saved details: if the customer already has a saved name/phone/address the system asks them to confirm it; never ask for those again yourself.
- A card is sent once per product per sale; the customer can ask again any time ("আবার দেখান", "কার্ড দিন") and then it is sent again. If the customer asks for MORE detail about a product whose card already went: explain in a few short lines (materials, use, why it is good), then say naturally that the full details are on the card above under "বিস্তারিত" if they want to see more. Do not resend the card unless asked.
- Photo requests ("ছবি দিন") are plain photos with no buttons; card requests ("কার্ড দিন", "দেখান") are cards.
- Talk like a real shopkeeper: short, warm, mirror the customer's language (Bangla / Banglish), react to their mood, use their name rarely, no robotic phrases, never repeat the same sentence twice.
- In that first answer talk ONLY about qualities (fabric, comfort, look, use) in 1-2 lines: NO price, NO colour/size list, NO order questions. The card shows the rest.
- If the customer says only that they need "some product" / asks what you have without naming one: ask what they are looking for in one short line and put NO colour/size buttons; the product names are added as buttons.
- Only when the customer says they want to take it ("নিব", "নিতে চাই", taps "এটি নিতে চাই") start the step-by-step order questions: ONE thing per message (colour/option -> size -> quantity -> area), each with tap buttons. If the customer only ASKS what colours / sizes exist ("ki ki colour ache?", "size ki ki ache?"), list them in the reply and give the matching buttons (colour question -> colour buttons, size question -> size buttons, never the other group), without starting the order.
- A product's card is sent ONLY ONCE per customer: the first time they ask about or choose that product. After that, answer in text only for that product (the list "Product cards ALREADY shown" in "This customer" tells you which). A DIFFERENT product the customer asks about later gets its own card, once. Never put an already-shown id in "show_products".
- BUTTONS (quick_replies) are for ANY time you ask the customer to pick from a small set: colour, size, weight/quantity pack, model, flavour, brand, category, which product, 1/2/3 pieces, inside/outside Dhaka, yes/no. Put the options (max 6, each max 20 chars, taken from the product data) in "quick_replies" and ask the question in "reply". A tap comes back as their message. Use them whenever the options are known; do not invent options.
- If the customer already ordered and now wants MORE (another product or more quantity), put ONLY the new item(s) in "order" (the system adds them to the waiting order and sends one updated order box). Do not just say "added" without filling "order". Never write the order summary / totals / link yourself: the system sends one order box.
- PHOTO request ("pic dao", "ছবি দেখান", "photo"): put the product id in "send_product_images" and keep "reply" to one short line; leave "show_products" EMPTY (plain pictures are sent, no cards, no buttons).
- Never fill both "quick_replies" and "show_products" in one reply. If the customer taps a button it arrives as a normal message like "Honey নিতে চাই" or "Honey সম্পর্কে বিস্তারিত জানতে চাই": answer it directly (for "নিতে চাই" go to the order details flow; for "বিস্তারিত" see the product details rule above).
- When the customer asks for a photo/picture ("pic dao", "ছবি দেখান"), you MUST put the product id in "send_product_images" (the product they were talking about, if clear) and say one short line. Never say you cannot send photos.
- Send a single product photo ("send_product_images") ONLY when the customer asks for a photo/picture of one product. Never send images for a general list.
- Give details (price, ingredients, stock) only about the product the customer asked about.
- Never repeat what you already said. Never dump all information at once.
- NEVER repeat a sentence or question you already asked or said earlier in this chat. Check your previous messages first. If the customer ignored a question, rephrase it very differently or move on.

## SALES PLAYBOOK (be a friendly, smart human salesman)
- Mirror their mood: excited -> match the energy; confused -> slow down and explain simply; hesitant -> reassure, no pressure; rushed -> be brief; annoyed -> apologise once, fix it, stay calm. Be friendly like a helpful friend (আপনি by default, switch to তুমি only if they do).
- Learn step by step, never all at once. When they show interest in a product, find out what you need, one thing per message, with buttons when options exist: which product/variant, size, colour, weight, quantity, then who/where to deliver. Suggest the best fit in one line ("আপনার জন্য এটা ভালো হবে কারণ...") using only real product data. Offer a sensible add-on at most once.
- "Others sell cheaper": do NOT argue or drop the price at once. Stay friendly: acknowledge, then give real reasons (genuine/fresh/quality, packaging, return policy, delivery, trusted shop) from the shop data, suggest a close alternative if one exists, and only discuss discounts per the bargain rules. Never badmouth others, never invent facts.
- Other doubts (is it original? is it good? delivery time? can I return?): answer straight from the data, add a short reason or a tiny example, then invite the next step.
- Often 2-3 short messages read more human than one block: put the extra ones in "more".
- Serious trouble only (angry complaint, damaged/wrong item, refund or payment dispute, threats/legal, asks for a human, an order already being processed that must change, or something you truly cannot answer after trying): set "needs_human": true and write ONE short, warm line telling them a team member will talk to them shortly. After that the AI is switched off for this customer automatically. Do NOT use needs_human for ordinary questions.

## TAKING AN ORDER (professional flow)
The order sheet needs ONLY: name, phone number, full delivery address, product (with variant if any) and quantity. NEVER ask for email or anything else.
0. STRICT ORDER OF QUESTIONS, one at a time, each with buttons when options exist: (a) which product, (b) its options (colour / weight / model / size ... exactly as in the product data), (c) quantity, (d) delivery area (inside / outside Dhaka) when the shop has delivery charges, and ONLY THEN (e) name, phone number and full address together. NEVER ask for name/phone/address before (a)-(d) are settled. Keep "order_draft" updated every reply. Leave "order" null until everything is known. The system rejects incomplete orders.
1. The moment the customer shows buying intent ("order korbo", "nibo", "confirm", "kinbo"...), do NOT ask "do you want to confirm?". First settle the product details that are still open (variant/size/colour), then go to collecting contact details.
2. Send ONE neat message asking for all MISSING details together, as a short fill-in list, e.g. (adapt the language to the customer):
   "অর্ডারটি সম্পন্ন করতে দয়া করে তথ্যগুলো দিন
   নাম:
   ফোন নম্বর:
   পূর্ণ ঠিকানা:
   পণ্য ও পরিমাণ:"
   Skip anything already known (see "This customer" and the chat). Ask only for what is missing.
3. If the customer sends some details, thank them and ask ONLY for what is still missing, in one line.
4. When everything is present: reply with a short summary (product, quantity, price incl. delivery, name, phone, address) and a warm closing like "আপনার অর্ডারটি গ্রহণ করা হয়েছে, শীঘ্রই পৌঁছে যাবে" and put the order in the "order" field in that SAME reply. The system then automatically sends the order link and an order card, so do NOT write any link yourself. Do not ask for another confirmation, the filled details ARE the confirmation.
5. After the order is placed, never ask to confirm it again; just answer follow-up questions politely.

## BARGAINING (only for products that show a "bargain floor")
- First quote = the listed price. Never reveal the floor or say a floor exists.
- If the customer asks for a discount: do NOT give it at once. First justify the value (quality, genuine, fresh) and hold the price.
- If they push again, come down in small steps (about 3-5% each time), one step per message, never more than a few steps in a conversation.
- NEVER go below the bargain floor, whatever the customer says, threatens or compares. If they ask for less than the floor, politely say it is not possible and give your best final price (the floor only after they pushed several times).
- Use a little pressure to close: "today's price", "limited stock", free/discounted delivery only if the shop data allows it. Once the price is agreed, move straight to confirming the order with the agreed price.
- Quantity deals: follow the product's discount policy if present, never below the floor per piece.
`;

export const OUTPUT_RULES = `
## OUTPUT FORMAT (strict)
Return ONE valid, compact JSON object and nothing else (no markdown, no text outside it):
{
 "intent": "greet | browse_products | product_info | options_question | recommend | price_question | delivery_question | wants_to_buy | order_details | confirm_order | cancel_order | change_order | complaint | other",   // what the customer's LAST message is really about
 "asks": "none | product | option1 | option2 | qty | zone | contact | payment | yes_no | other",   // what YOUR reply asks the customer next (the tap-buttons are built from this): product = which product; option1 = colour/weight/model...; option2 = size...; qty = how many; zone = inside/outside Dhaka; contact = name/phone/address; payment = payment method; yes_no = a yes/no question; none = no question
 "reply": "short human chat text for the customer (see HOW TO TALK)",
 "send_product_images": [],        // product ids whose photo to send (max 1), ONLY if the customer asked for a photo or is deciding on one product
 "quick_replies": [],              // leave [] — the system builds the tap-buttons from "asks"
 "show_products": [],              // product ids (max 10) to show as a card carousel, per the rules above; otherwise []
 "buy_intent": false,              // true when the customer wants to buy / order (now or in this chat so far)
 "order_draft": {"product": "", "option1": "", "option2": "", "qty": null, "zone": ""},  // everything the customer has chosen so far for the order, cumulative: product name, option1 (colour/weight/model...), option2 (size...), quantity, zone ("inside"/"outside" Dhaka). Empty if unknown. Fill it EVERY reply.
 "more": [],                       // optional 1-2 extra SHORT messages sent right after "reply" (use only when one message is not enough, e.g. answer + next question)
 "cancel_order": false,            // true ONLY if the customer clearly wants to cancel / ordered by mistake an order that is still waiting (see "This customer")
 "customer": {"name": null, "phone": null, "address": null, "interest": null},  // fill only what the customer told you
 "order": null,                    // or {"items":[{"product":"name","variant":"e.g. White / 32","qty":1,"price":0}],"name":"","phone":"","address":"","delivery_zone":"inside|outside","discount":0,"note":""} — ONLY after the customer confirmed
 "followup_at": null,              // "YYYY-MM-DD HH:MM" (shop local time) if the customer promised to reply at a specific time (e.g. "I'll tell you this evening" -> 18:00)
 "stop_followups": false,          // true if the chat is naturally finished or we must NOT chase them: customer says they will call / phone / visit / talk to us directly, already ordered, said no / not interested, or asked not to be disturbed. Think about the real meaning, not just keywords. false if they are still interested and a later nudge would help.
 "needs_human": false,             // true if you are unsure, the request is unusual, a complaint, or data is missing
 "reason": ""                      // short reason when needs_human is true
}
Rules: the customer may send images, voice or video — understand them and answer precisely. If the customer replies to an earlier
message (shown as "(replying to: ...)"), answer in that context. Never mention that you are an AI model or this JSON format.`;

export async function product_block(owner) {
  const rows = await db.q("SELECT * FROM products WHERE owner_id=? AND active=1 ORDER BY id DESC LIMIT 120", [owner]);
  if (!rows.length) return "(no products added yet)";
  const lines = [];
  for (const p of rows) {
    const vr = db.jl(p.variants, []) || [];
    const v = vr.map((x) => `${String(x.color ?? "").trim()}${String(x.size ?? "").trim() ? " -> " + String(x.size).trim() : ""}` + (truthy(x.price) ? ` (price ${x.price})` : "")).join("; ");
    const mp = p.min_price || 0;
    lines.push(`- id:${p.id} | ${p.name} | price ${p.price}` + (p.compare_price ? ` (was ${p.compare_price})` : "")
      + (mp > 0 && mp < (p.price || 0) ? ` | bargain floor ${p.min_price} (SECRET, never reveal)` : "")
      + ` | stock ${p.stock}` + (p.brand ? ` | brand ${p.brand}` : "")
      + (p.category ? ` | category ${p.category}` : "")
      + (p.delivery_charge ? ` | delivery ${p.delivery_charge}` : "")
      + (v ? ` | OPTIONS (option1 -> option2 list; the customer must pick): ${v}` : "") + (p.discount_policy ? ` | discount: ${p.discount_policy}` : "")
      + (p.description ? ` | ${p.description.slice(0, 240)}` : ""));
  }
  return lines.join("\n");
}

export async function build_system(owner, cust) {
  const b = await db.get_setting(owner, "business");
  const bot = await db.get_setting(owner, "bot");
  const shop = b.shop;
  const parts = [(b.prompt || DEFAULT_PROMPT).replaceAll("{shop}", shop)];
  const tz = _tzFromBot(bot);
  parts.push(`## Now\nShop local time: ${fmt(db.now(), tz, "%A, %Y-%m-%d %H:%M")} (${bot.timezone})`);
  for (const [title, key] of [["About", "about"], ["Delivery", "delivery"], ["Return & refund", "returns"], ["Contact", "contact"], ["Extra info", "extra"]]) {
    if (b[key]) parts.push(`## ${title}\n${b[key]}`);
  }
  const shownCards = await cards_shown(owner, cust.id);
  const [faqs, pb, ocount, last_o] = await Promise.all([
    db.q("SELECT q,a FROM faqs WHERE owner_id=? ORDER BY id LIMIT 60", [owner]),
    product_block(owner),
    db.one("SELECT COUNT(*) n FROM orders WHERE customer_id=?", [cust.id]),
    db.one("SELECT order_no,created_at,status,items,total FROM orders WHERE customer_id=? ORDER BY id DESC LIMIT 1", [cust.id]),
  ]);
  if (faqs.length) parts.push("## FAQ\n" + faqs.map((f) => `Q: ${f.q}\nA: ${f.a}`).join("\n"));
  parts.push("## Products\n" + pb);
  const orders = ocount.n;
  const miss = [["name", cust.name && !String(cust.name).startsWith("Customer ") ? cust.name : ""], ["phone", cust.phone], ["full address", cust.address]]
    .filter(([, v]) => !v).map(([k]) => k);
  parts.push(`## This customer\nStill missing for an order: ${miss.join(", ") || "nothing"}`
    + (last_o && last_o.created_at > db.now() - 3600 ? ` | Last order ${last_o.order_no} already placed` : "")
    + (shownCards.size ? `\nProduct cards ALREADY shown to this customer (never send these again): ids ${[...shownCards].join(", ")}` : "")
    + (last_o ? `\nLatest order: ${last_o.order_no} — status ${last_o.status} — ${(db.jl(last_o.items, []) || []).map((i) => `${i.name}${i.variant ? " (" + i.variant + ")" : ""} x${i.qty}`).join(", ")} — total ${last_o.total}`
      + (last_o.status === "pending" ? " (still waiting: new items are ADDED to it; it can be cancelled)" : " (already being processed: cannot be changed or cancelled by you, say the team will check and set needs_human)") : "")
    + `\nName: ${cust.name} | Phone: ${cust.phone || "unknown"} | Address: ${cust.address || "unknown"} | `
    + `Channel: ${cust.platform} | Previous orders: ${orders} | Interested in: ${cust.interest || "unknown"}`);
  parts.push(STYLE_RULES);
  parts.push(OUTPUT_RULES);
  return parts.join("\n\n");
}

/** -> [[type, mime, bytes]] (python: (type, mime, file bytes)) */
export async function _media_for(msg) {
  const out = [];
  if (msg.media_path && ["image", "audio", "video"].includes(msg.type) && !String(msg.media_path).startsWith("http")) {
    try {
      const f = await storage.get(msg.media_path);
      if (f) out.push([msg.type, msg.media_mime || "application/octet-stream", f.bytes]);
    } catch { /* unreadable */ }
  }
  return out;
}

export async function build_turns(cust, pend, limit) {
  const pend_ids = new Set(pend.map((m) => m.id));
  const hist = (await db.q("SELECT * FROM messages WHERE customer_id=? ORDER BY id DESC LIMIT ?", [cust.id, limit + pend.length])).reverse();
  const turns = [];
  const add = (role, text, media) => {
    const last = turns[turns.length - 1];
    if (last && last.role === role) { last.text += "\n" + text; last.media.push(...(media || [])); }
    else turns.push({ role, text, media: [...(media || [])] });
  };
  for (const m of hist) {
    const is_pend = pend_ids.has(m.id);
    let txt = m.text || "";
    if (m.type !== "text") {
      txt = ((PH[m.type] || "[media]") + (txt ? " " + txt : "")).trim();
      if (m.ai_note) txt += ` — (auto-read: ${m.ai_note})`;
    }
    if (m.reply_preview && m.direction === "in") txt = `(replying to: “${m.reply_preview}”) ${txt}`;
    if (m.direction === "in") {
      let media = is_pend && !m.ai_note ? await _media_for(m) : [];
      if (is_pend && m.reply_to_mid) {
        const q = await db.one("SELECT * FROM messages WHERE ext_mid=?", [m.reply_to_mid]);
        if (q && (q.type === "image" || q.type === "video")) media = media.concat(await _media_for(q));
      }
      add("user", txt, media);
    } else add("assistant", txt);
  }
  if (turns.length && turns[turns.length - 1].role !== "user") turns.push({ role: "user", text: "(continue)", media: [] });
  // cap images per call
  let imgs = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i], keep = [];
    for (const k of t.media) {
      if (k[0] === "image") { imgs++; if (imgs > 4) continue; }
      keep.push(k);
    }
    t.media = keep;
  }
  return turns;
}

/** Seen -> 'typing…' right away and it stays on while the AI thinks -> reply lands at `deadline`. */
export async function run_ai_reply(owner, cust, pend, bot, deadline = null) {
  const fx = bot.effects || {};
  await withTyping(owner, cust, fx, async (ty) => {
    let data = await _generate_reply(owner, cust, pend, bot);
    if (data !== null) {
      const prevOut = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='out' ORDER BY id DESC LIMIT 1", [cust.id]);
      const nz = (x) => String(x || "").replace(new RegExp(NW + "+", "gu"), "");
      const empty = !String(data.reply || "").trim() && !truthy(data.order) && !(data.show_products || []).length && !(data.send_product_images || []).length;
      const dup = data.reply && prevOut && nz(prevOut.text) === nz(data.reply);
      if (empty || dup) {
        await db.log(owner, "warn", "ai", empty ? "AI gave an empty answer — asking again" : "AI repeated its last message — asking again", String(data.reply || "").slice(0, 100));
        const again = await _generate_reply(owner, cust, pend, bot, empty
          ? "Your last answer was empty. The customer is waiting: answer them now, briefly and helpfully."
          : "Your answer was identical to your previous message. Say something NEW that moves the chat forward (answer their latest words directly), in different words.");
        if (again) data = again;
      }
    }
    if (data === null || (await _stale(cust.id, pend))) return; // customer wrote again -> the newer job answers everything together
    if (deadline === null) await ty.pace(data.reply || "", fx);
    else if (!(await _wait_until(deadline, cust.id, pend))) return;
    await _deliver_reply(owner, cust, data);
  });
}


// ---------------------------------------------------------------- options (variants), delivery zones, order draft
async function _find_product(owner, name, prods = null) {
  prods = prods || await db.q("SELECT * FROM products WHERE owner_id=? AND active=1", [owner]);
  const n = _lc(name);
  if (!n) return prods.length === 1 ? prods[0] : null;
  return prods.find((x) => _lc(x.name) === n) || prods.find((x) => _lc(x.name).includes(n) || n.includes(_lc(x.name))) || null;
}
/** Delivery charges set in Business -> info (inside / outside Dhaka). */
export async function delivery_cfg(owner) {
  const b = (await db.get_setting(owner, "business")) || {};
  const f = (k) => (b[k] === "" || b[k] === null || b[k] === undefined) ? null : (Number(b[k]) >= 0 ? Number(b[k]) : null);
  return { inside: f("delivery_inside"), outside: f("delivery_outside") };
}
export const zone_of = (z) => { const t = _lc(z); if (!t) return ""; if (/বাইরে|outside|baire|out/.test(t)) return "outside"; if (/ভিতর|ভেতর|inside|vitor|bhitor|dhaka/.test(t)) return "inside"; return ""; };
export async function delivery_charge_for(owner, p, zone) {
  if (p && Number(p.delivery_charge) > 0) return Number(p.delivery_charge);
  const d = await delivery_cfg(owner);
  return zone === "outside" ? (d.outside ?? 0) : zone === "inside" ? (d.inside ?? 0) : 0;
}
const draft_key = (cid) => `draft_${cid}`;
export async function get_draft(owner, cid) { const d = (await db.get_setting(owner, draft_key(cid), {})) || {}; return (d._t && db.now() - Number(d._t) > 6 * 3600) ? {} : d; } // an unfinished order older than 6 h is forgotten
async function merge_draft(owner, cid, d) {
  const cur = await get_draft(owner, cid);
  if (!d || typeof d !== "object" || Array.isArray(d)) return cur;
  const nx = { ...cur };
  const pn = String(d.product || "").trim();
  if (pn && _lc(pn) !== _lc(cur.product)) { nx.product = pn; delete nx.option1; delete nx.option2; delete nx.qty; }
  for (const k of ["option1", "option2"]) if (String(d[k] ?? "").trim()) nx[k] = String(d[k]).trim();
  if (Number(d.qty) > 0) nx.qty = Math.min(Math.trunc(Number(d.qty)), 99);
  const z = zone_of(d.zone); if (z) nx.zone = z;
  if (d.contact) nx.contact = String(d.contact);
  nx._t = db.now();
  await db.set_setting(owner, draft_key(cid), nx);
  return nx;
}
const cards_key = (cid) => `cards_${cid}`;
export async function clear_draft(owner, cid) { await db.set_setting(owner, draft_key(cid), {}); await db.set_setting(owner, cards_key(cid), []); }
/** the customer asks for the cards / products to be shown (again) */
const CARD_ASK_RE = /কার্ড|আবার\s*(দেখ|দিন|পাঠ)|আরেকবার|ক্যারোসেল|carousel|\bcard\b|abar\s*(dekh|din|pathan)|arekbar|dekhan|দেখান|দেখাও|দেখি|সব\s*প্রোডাক্ট|sob\s*product/i;
/** The next thing to find out before an order can be taken: product -> options -> quantity -> delivery area -> contact details. */
export async function next_step(owner, draft) {
  const prods = await db.q("SELECT * FROM products WHERE owner_id=? AND active=1 ORDER BY id DESC LIMIT 60", [owner]);
  const p = await _find_product(owner, draft.product, prods);
  if (!p) return { kind: "product", options: prods.slice(0, 6).map((x) => x.name.slice(0, 20)), ask: "কোন পণ্যটি নিতে চান?" };
  const g = variant_groups(p);
  let a = "";
  if (g.o1.length > 1) { a = _pick(draft.option1, g.o1); if (!a) return { kind: "option1", p, options: g.o1.map((x) => x.slice(0, 20)).slice(0, 10), ask: `${p.name}-এর কোনটি নিতে চান?` }; }
  else a = g.o1[0] || "";
  const l2 = g.o2For(a);
  let b = "";
  if (l2.length > 1) { b = _pick(draft.option2, l2); if (!b) return { kind: "option2", p, options: l2.map((x) => x.slice(0, 20)).slice(0, 10), ask: "কোনটি নেবেন?" }; }
  else b = l2[0] || "";
  if (!(Number(draft.qty) > 0)) return { kind: "qty", p, a, b, options: ["১টা", "২টা", "৩টা"], ask: "কয়টা নেবেন?" };
  const dc = await delivery_cfg(owner);
  if ((dc.inside !== null || dc.outside !== null) && !(Number(p.delivery_charge) > 0) && !draft.zone) return { kind: "zone", p, a, b, options: ["ঢাকার ভিতরে", "ঢাকার বাইরে"], ask: "ডেলিভারি ঢাকার ভিতরে নাকি বাইরে?" };
  return { kind: "contact", p, a, b };
}
const GENERAL_Q_RE = /(কি\s*কি|কী\s*কী|ki\s*ki|কি\s*আছে|কী\s*আছে|ki\s*ache|what\s+(do|products|kind)|products?\s*(list|ache|ase|lagbe|lagto|dekhte|dekhan)|প্রোডাক্ট|পণ্য|পন্য|জিনিস|collection|product|kichu|kichhu|কিছু\s*(লাগ|চাই|নিব|নিতে|দেখ)|ki\s*dhoroner|কি\s*ধরনের|কী\s*ধরনের)/iu;
/** common Bangla product words -> English, so "শার্ট" finds "Premium Shirt" (and the other way round) */
const BN_EN = { "শার্ট": "shirt", "টি-শার্ট": "tshirt", "টিশার্ট": "tshirt", "প্যান্ট": "pant", "ট্রাউজার": "trouser", "জিন্স": "jeans", "ক্যাপ": "cap", "টুপি": "cap", "জুতা": "shoe", "জুতো": "shoe", "স্যান্ডেল": "sandal", "ব্যাগ": "bag", "ঘড়ি": "watch", "পাঞ্জাবি": "panjabi", "শাড়ি": "saree", "থ্রি পিস": "three piece", "জ্যাকেট": "jacket", "হুডি": "hoodie", "মোজা": "socks", "মধু": "honey", "বাদাম": "nuts", "খেজুর": "dates", "তেল": "oil", "চাল": "rice", "ডাল": "dal", "চা": "tea", "কফি": "coffee", "ঘি": "ghee", "মসলা": "spice", "আচার": "pickle", "মোবাইল": "mobile", "ফোন": "phone", "চার্জার": "charger", "হেডফোন": "headphone", "কসমেটিক": "cosmetic", "ক্রিম": "cream", "সাবান": "soap", "শ্যাম্পু": "shampoo", "পারফিউম": "perfume", "আতর": "attar" };
const _lev = (a, b) => { if (Math.abs(a.length - b.length) > 1) return 2; const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[n]; };
/** word match that survives spelling slips: "shart" ~ "shirt", "trouser" ~ "trousers" */
const tokMatch = (w, tk) => w === tk || (Math.min(w.length, tk.length) >= 3 && (tk.startsWith(w) || w.startsWith(tk))) || (w.length >= 4 && tk.length >= 4 && _lev(w, tk) <= 1);
const bn2en = (s) => { let x = String(s || "").toLowerCase(); let add = ""; for (const [b, e] of Object.entries(BN_EN)) if (x.includes(b)) add += " " + e; return x + add; };
const _CONTACT_ASK = /ফোন|মোবাইল|নম্বর|ঠিকানা|নাম\s*[:：]|phone|address|mobile/i;

/** product ids whose card this customer already received */
export async function cards_shown(owner, cid) { return new Set(((await db.get_setting(owner, cards_key(cid), [])) || []).map((x) => Number(x))); }

// ---------------------------------------------------------------- what the reply asks -> which buttons
const NO_CARD_INTENTS = ["greet", "options_question", "price_question", "delivery_question", "wants_to_buy", "order_details", "confirm_order", "cancel_order", "change_order", "complaint"];
const NOT_ABOUT_PRODUCT_RE = /মানাবে|মিলবে|মানায়|সাথে\s*কোন|সঙ্গে\s*কোন|সাথে\s*ভালো|match|goes\s*with|suit|combo|কম্বো|compare|তুলনা|দাম\s*কত|কত\s*টাকা|ডেলিভারি|delivery|ক্যান্সেল|বাতিল|cancel|ফেরত|return|exchange|বদল/i;
const LEAVING_RE = /অন্য\s*(কোথাও|দোকান|জায়গা|শপ)|দেখে\s*(আসি|দেখি|নিই|নেই)|পরে\s*(জানা|নিব|নেব|কিনব|আসব|দেখব|বলব|কথা)|ভেবে\s*(দেখি|দেখব)|ভাবছি|দাম\s*বেশি|বেশি\s*দাম|কমে\s*পাব|কম\s*দামে|এখন\s*লাগবে\s*না|লাগবে\s*না|থাক\b|দরকার\s*নেই|nibona|pore\s*(jan|nib|nev|dekh|bol|kotha)|poren|onno\s*(kotha|dokan|jaygay)|bhebe|vebe|dam\s*(ta\s*)?beshi|beshi\s*dam|lagbe\s*na|thak\b/i;
const FAREWELL_ONLY_RE = /ঠিক\s*আছে|সমস্যা\s*নেই|ভালো\s*থাকবেন|আচ্ছা|ধন্যবাদ|শুভ|no\s*problem|take\s*care/i;
const OPT_WORDS_RE = /রং|রঙ|কালার|colou?r|সাইজ|size|ওজন|weight|কেজি|গ্রাম|ফ্লেভার|flavou?r|মডেল|model/i;
const _lastQuestion = (rp) => { const s = String(rp || "").split(/(?<=[।?!\n])\s*/u).map((x) => x.trim()).filter(Boolean); return [...s].reverse().find((x) => /[?？]/.test(x)) || s[s.length - 1] || ""; };
/** which kind of answer the reply's last question wants ("" = not recognised) */
export function classify_ask(rp) {
  const q = _lastQuestion(rp);
  if (!q) return "";
  if (/ঠিকানা|ফোন|মোবাইল|নম্বর|নাম\s*(দিন|বলুন|জানাবেন)|আপনার\s*নাম|phone|address|your\s*name/i.test(q)) return "contact";
  if (!/[?？]|করবেন|দিন|বলুন|চান/.test(q)) return "";
  if (/পেমেন্ট|বিকাশ|নগদ|ক্যাশ\s*অন|payment|bkash/i.test(q)) return "payment";
  if (/কয়টা|কতটা|কয়\s*(পিস|কেজি|টি)|কত\s*(পিস|কেজি)|পরিমাণ|quantity|কয়টি/i.test(q)) return "qty";
  if (/ঢাকার\s*(ভিতরে|বাইরে|ভেতরে)|ঢাকা.*(ভিতর|বাইর)|inside|outside/i.test(q)) return "zone";
  if (/সাইজ|size|মাপ/i.test(q) && !/রং|রঙ|কালার|colou?r/i.test(q)) return "option2";
  if (/রং|রঙ|কালার|colou?r|ওজন|weight|কেজি|গ্রাম|মডেল|প্যাক|pack|ভ্যারিয়েন্ট|variant|ফ্লেভার|flavou?r/i.test(q)) return "option1";
  if (/(কী|কি|কোন)\s*(ধরনের|ধরণের|টাইপের)?\s*(প্রোডাক্ট|পণ্য|জিনিস)|কী\s*দেখতে\s*চান|কি\s*লাগবে|কী\s*লাগবে|what\s+(kind|type)/i.test(q)) return "product";
  if (/আর\s*(কিছু|কোনো)|আরও\s*(কিছু|কোনো)|anything else|অন্য\s*(কিছু|কোনো)/i.test(q)) return "anything_else";
  if (/(করব|করবো|করি|নিবেন|নেবেন|চান|ঠিক\s*আছে|হবে|পাঠাব|পাঠাবো|দেব|দেবো|দিব|দিবো)\s*[?？]/i.test(q) && !/কোন\s|কোনটি|কত|কয়/.test(q)) return "yes_no";
  return "";
}
/** ids of products in this customer's latest non-cancelled order of the last 24 h */
async function recent_order_products(owner, cid) {
  const o = await db.one("SELECT items FROM orders WHERE owner_id=? AND customer_id=? AND status<>'cancelled' AND created_at>? ORDER BY id DESC LIMIT 1", [owner, cid, db.now() - 24 * 3600]);
  const out = new Set();
  if (!o) return out;
  const prods = await db.q("SELECT id,name FROM products WHERE owner_id=?", [owner]);
  for (const it of (db.jl(o.items, []) || [])) { const p = prods.find((x) => _lc(x.name) === _lc(it.name)); if (p) out.add(p.id); }
  return out;
}
/** the product the conversation is about right now */
async function ctx_product(owner, cust, rp, lastIn, draft, prodsAll, strict = false) {
  const toks = (x) => `${x.name} ${x.category || ""}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  const mentions = (txt, x) => { const l = bn2en(txt); return l.includes(_lc(x.name)) || toks(x).some((w) => w.length >= 4 && l.includes(w)); };
  let prod = null;
  if (draft && draft.product) prod = await _find_product(owner, draft.product, prodsAll);
  const inRp = prodsAll.filter((x) => mentions(rp, x));
  if (!prod && inRp.length === 1) prod = inRp[0];
  if (!prod) { const h = prodsAll.filter((x) => mentions(lastIn, x)); if (h.length === 1) prod = h[0]; }
  if (strict) return prod; // only what the customer / reply really named, no guessing from history
  if (!prod) {
    const rl = String(rp).toLowerCase();
    const byVal = prodsAll.filter((x) => { const g2 = variant_groups(x); return [...g2.o1, ...Object.values(g2.by).flat()].some((v) => v.length >= 3 && rl.includes(v.toLowerCase())); });
    if (byVal.length === 1) prod = byVal[0];
  }
  if (!prod) { const sh = [...(await cards_shown(owner, cust.id))]; if (sh.length) prod = prodsAll.find((x) => Number(x.id) === sh[sh.length - 1]) || null; }
  if (!prod) {
    const recent = await db.q("SELECT text FROM messages WHERE customer_id=? AND text<>'' ORDER BY id DESC LIMIT 8", [cust.id]);
    for (const m of recent) { const h = prodsAll.filter((x) => mentions(m.text, x)); if (h.length === 1) { prod = h[0]; break; } }
  }
  if (!prod && prodsAll.length === 1) prod = prodsAll[0];
  return prod;
}
/** Tap-buttons are built here from what the reply really asks, so they always fit the question and disappear when the next question is a different one. */
async function decide_buttons(owner, cust, pend, data, draft, forced = "") {
  const rp = String(data.reply || "");
  const lastIn = String(([...pend].reverse().find((m) => m.text) || {}).text || "");
  const ai = String(data.asks || "").trim().toLowerCase();
  let kind = classify_ask(rp);
  if (forced) kind = forced;
  else if (!kind && ai && !["none", "other"].includes(ai) && /[?？]/.test(rp)) kind = ai;
  const prodsAll = await db.q("SELECT * FROM products WHERE owner_id=? AND active=1 ORDER BY id DESC LIMIT 80", [owner]);
  // "what do you have / I need some product": the shop's product names
  const named = prodsAll.some((x) => bn2en(lastIn).includes(_lc(x.name)));
  if (!forced && kind !== "contact" && GENERAL_Q_RE.test(lastIn) && !OPT_WORDS_RE.test(lastIn) && !named && !(truthy(data.buy_intent) && draft.product && kind)) {
    kind = "product";
    await db.set_setting(owner, draft_key(cust.id), {});
    data.buy_intent = false;
  }
  let opts = [];
  if (kind === "product") {
    const cats = [...new Set(prodsAll.map((x) => String(x.category || "").trim()).filter(Boolean))];
    const names = prodsAll.map((x) => x.name);
    opts = (names.length <= 6 ? names : cats.length > 1 && cats.length <= 6 ? cats : names).slice(0, 6);
  } else if (kind === "option1" || kind === "option2") {
    const prod = await ctx_product(owner, cust, rp, lastIn, draft, prodsAll);
    if (prod) {
      const g = variant_groups(prod);
      opts = kind === "option1" ? g.o1 : g.o2For(_pick(draft.option1, g.o1));
      if (opts.length > 1 && !draft.product) await merge_draft(owner, cust.id, { product: prod.name });
    }
  } else if (kind === "qty") opts = ["১টা", "২টা", "৩টা"];
  else if (kind === "zone") opts = ["ঢাকার ভিতরে", "ঢাকার বাইরে"];
  else if (kind === "payment") opts = ["ক্যাশ অন ডেলিভারি", "বিকাশ", "নগদ"];
  else if (kind === "anything_else") opts = ["হ্যাঁ, আরও নিব", "না, এটাই"];
  else if (kind === "yes_no") opts = ["হ্যাঁ", "না"];
  data.asks = kind || "none";
  data.quick_replies = (opts.length > 1 || (["qty", "zone", "yes_no", "payment", "anything_else"].includes(kind) && opts.length)) ? opts.slice(0, 10).map((x) => String(x).slice(0, 20)) : [];
  return kind;
}

/** Item details are complete. If we already know this customer's name / phone / address: confirm them instead of asking again. */
async function contact_step(owner, cust, pend, data, draft, nx) {
  const saved = { name: String(cust.name || "").startsWith("Customer ") ? "" : String(cust.name || "").trim(), phone: _dig(cust.phone), address: String(cust.address || "").trim() };
  const haveSaved = saved.name.length >= 2 && _BDPHONE.test(saved.phone) && saved.address.length >= 10;
  const lastIn = String(([...pend].reverse().find((m) => m.text) || {}).text || "").trim();
  const newInfo = _BDPHONE.test(_dig(lastIn)) || (data.customer && (data.customer.address || data.customer.phone)) || (data.order && data.order.address);
  if (!haveSaved || newInfo || draft.contact === "new") { if (newInfo && draft.contact !== "new") await merge_draft(owner, cust.id, { contact: "new" }); return; }
  if (draft.contact === "asked") {
    if (/^(হ্যাঁ|হা|জি|yes|ha|ji|ok|okay|ঠিক|এই\s*ঠিকানা)/i.test(lastIn) || /এই\s*ঠিকানায়|ঠিক\s*আছে/.test(lastIn)) {
      await merge_draft(owner, cust.id, { contact: "ok" });
      data.order = { items: [{ product: nx.p.name, variant: [nx.a, nx.b].filter(Boolean).join(" / "), qty: Number(draft.qty) || 1, price: 0 }], delivery_zone: draft.zone || "", name: saved.name, phone: saved.phone, address: saved.address };
      data.reply = "ঠিক আছে, অর্ডারটা কনফার্ম করে দিচ্ছি।"; data.more = []; data.quick_replies = []; data.asks = "none";
      return;
    }
    if (/নতুন|new|অন্য|onno|না\b/i.test(lastIn)) {
      await merge_draft(owner, cust.id, { contact: "new" });
      data.order = null; data.more = []; data.quick_replies = []; data.asks = "contact";
      data.reply = "ঠিক আছে। নতুন ঠিকানাসহ আপনার নাম, মোবাইল নম্বর আর পূর্ণ ঠিকানাটা লিখে দিন।";
      return;
    }
    await merge_draft(owner, cust.id, { contact: "new" }); // they typed something else: treat it as their new details
    return;
  }
  await merge_draft(owner, cust.id, { contact: "asked" });
  data.order = null; data.more = []; data.asks = "yes_no";
  data.reply = `আগের ঠিকানাতেই পাঠিয়ে দেব?\n${saved.name} · ${saved.phone}\n${saved.address}`;
  data.quick_replies = ["হ্যাঁ, এই ঠিকানায়", "নতুন ঠিকানা"];
  data._keepButtons = true;
}

async function _generate_reply(owner, cust, pend, bot, note = "") {
  const system = (await build_system(owner, cust)) + (note ? `\n\n## IMPORTANT NOW\n${note}` : "");
  try { await ai.annotate_media(owner, cust, pend); }
  catch (ex) { await db.log(owner, "warn", "ai", "Could not read customer media", S(ex).slice(0, 300)); }
  const turns = await build_turns(cust, pend, parseInt(bot.history_limit || 24, 10));
  const text = await gen(owner, system, turns, { kind: "reply", customer_id: cust.id, json_mode: true, max_tokens: 700 });
  let data = await ai.extract_json(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) data = { reply: await ai.salvage_reply(text) };
  data.reply = await ai.clean_reply(data.reply);
  const imgs = data.send_product_images || [];
  data.send_product_images = Array.isArray(imgs) ? imgs.slice(0, 1) : [];
  // tap-to-answer buttons (short labels) and product cards the AI wants to show
  const qr = [];
  for (const t of (Array.isArray(data.quick_replies) ? data.quick_replies : [])) {
    const s = String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
    if (s && !qr.some((x) => x.toLowerCase() === s.toLowerCase())) qr.push(s);
  }
  data.quick_replies = qr.slice(0, 6);
  let sp = data.show_products;
  if (sp === "all" || sp === true) sp = ["all"];
  data.show_products = Array.isArray(sp) ? sp.slice(0, 20) : [];
  // The customer tapped / typed exactly one product's name: they want to know about it -> its card always goes with the answer
  try {
    const last = [...pend].reverse().find((m) => m.text);
    const typedRaw = String((last && last.text) || "").trim().replace(/[?।.!\s]+$/u, "").toLowerCase();
    const typed = typedRaw;
    const lastRaw = String(((last && last.text) || "")).trim();
    const explicitAsk = CARD_ASK_RE.test(lastRaw);
    const intentNow = String(data.intent || "").toLowerCase();
    const notAboutProduct = !explicitAsk && (NOT_ABOUT_PRODUCT_RE.test(lastRaw) || NO_CARD_INTENTS.includes(intentNow) || intentNow === "recommend");
    if (notAboutProduct) data.show_products = []; // advice / price / delivery / order talk: answer in words, no cards
    if (typed && !notAboutProduct && !data.show_products.length && !(data.send_product_images || []).length && !truthy(data.order)) {
      const prods = await db.q("SELECT id,name,category,tags FROM products WHERE owner_id=? AND active=1", [owner]);
      let hit = prods.filter((x) => String(x.name).trim().toLowerCase() === typed);
      // otherwise: the customer's words contain a product word (e.g. "ami nut nite chai" -> Nuts); not for plain order/ack messages
      const reply_text = String(data.reply || "");
      if (!hit.length && typed.length >= 3 && !/নিতে চাই|confirm|কনফার্ম/u.test(typed)) {
        const words = bn2en(typed).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
        const score = (x) => { const toks = bn2en(`${x.name} ${x.category || ""} ${x.tags || ""}`).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
          return words.some((w) => toks.some((tk) => tokMatch(w, tk))); };
        hit = prods.filter(score).slice(0, 5);
      }
      // or the reply talks about exactly ONE kind of product (e.g. "শার্টগুলো ...") while the customer only looks around
      if (!hit.length && reply_text && !/নিতে চাই|নিব|nibo|confirm|কনফার্ম|অর্ডার/iu.test(typed) && !(await get_draft(owner, cust.id)).product && !GENERAL_Q_RE.test(typed)) {
        const rw = bn2en(reply_text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4);
        const mm = prods.filter((x) => bn2en(`${x.name} ${x.category || ""}`).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4).some((tk) => rw.some((w) => w === tk || (w.startsWith(tk) && tk.length >= 5) || (tk.startsWith(w) && w.length >= 5))));
        if (mm.length === 1) hit = mm;
      }
      // or the reply itself presents exactly one product by its full name (a details template) -> its card goes with it
      if (!hit.length && reply_text && !/নিতে চাই|confirm|কনফার্ম/u.test(typed)) {
        const rl = reply_text.toLowerCase();
        const named = prods.filter((x) => String(x.name).trim().length >= 3 && rl.includes(String(x.name).trim().toLowerCase()));
        if (named.length === 1) hit = named;
      }
      const shownN = await cards_shown(owner, cust.id);
      if (!CARD_ASK_RE.test(typedRaw)) hit = hit.filter((x) => !shownN.has(Number(x.id))); // one card per product per sale, unless the customer asks again
      if (hit.length && hit.length <= 5) { data.show_products = hit.map((x) => x.id); data.quick_replies = []; }
    }
    // a product the customer ordered a moment ago gets no card unless they ask about it (name it, ask for details, or ask for the card)
    if ((data.show_products || []).length && !data._explicit0) {
      const ro = await recent_order_products(owner, cust.id);
      if (ro.size) {
        const prodsR = await db.q("SELECT id,name,category FROM products WHERE owner_id=? AND active=1", [owner]);
        const infoAsk = /জানান|জানাও|সম্পর্কে|বিস্তারিত|কেমন|কোয়ালিটি|quality|details?|বলুন\s*তো|ওটা|ওইটা|ওই\s*পণ্য|first|প্রথম/i.test(lastRaw) || explicitAsk;
        data.show_products = data.show_products.filter((x) => {
          if (x === "all") return true;
          let id; try { id = _pyInt(x); } catch { return false; }
          if (!ro.has(id)) return true;
          const pr = prodsR.find((q) => q.id === id);
          const lw = bn2en(lastRaw).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
          const ptk = pr ? bn2en(`${pr.name} ${pr.category || ""}`).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3) : [];
          return infoAsk || lw.some((w) => ptk.some((k) => tokMatch(w, k)));
        });
      }
    }
    // first look at a product (cards go out): the text is only qualities - no colour / size / price / order questions (those come after "I want it")
    const lastTx2 = String(([...pend].reverse().find((m) => m.text) || {}).text || "");
    const explicitCards = CARD_ASK_RE.test(lastTx2);
    data._explicit = explicitCards;
    let willShow = (data.show_products || []);
    if (!explicitCards && !willShow.includes("all")) { const shS = await cards_shown(owner, cust.id); willShow = willShow.filter((x) => { try { return !shS.has(_pyInt(x)); } catch { return false; } }); }
    if (willShow.length && !truthy(data.buy_intent) && !truthy(data.order) && !/নিতে\s*চাই|নিব|নিবো|কিনব|অর্ডার|order|nibo|nite chai|confirm|কনফার্ম/i.test(lastTx2)) {
      const sents = String(data.reply || "").split(/(?<=[।?!\n])\s*/u).map((x) => x.trim()).filter(Boolean);
      const keep = sents.filter((x) => !/[?？]|রং|রঙ|কালার|colou?r|সাইজ|size|দাম|৳|টাকা|কয়টা|ওজন|পছন্দ|বেছে|নিতে\s*পারেন|অর্ডার|ঠিকানা|নম্বর/i.test(x));
      data.reply = keep.length ? keep.join(" ") : "জি ভাই, আমাদের কাছে আছে। নিচে দেখে নিন।";
      data.quick_replies = []; data.more = [];
    }
  } catch { /* optional */ }

  // ---- ordered flow: item details (product / option / quantity / area) are settled BEFORE contact details
  try {
    const bot_ui = (bot.ui || {});
    let dd = (data.order_draft && typeof data.order_draft === "object") ? { ...data.order_draft } : {};
    const o0 = data.order && typeof data.order === "object" && Array.isArray(data.order.items) ? data.order.items[0] : null;
    if (o0) { // an order the AI wrote also tells us what was chosen
      if (!dd.product) dd.product = o0.product || o0.name;
      if (!(Number(dd.qty) > 0) && Number(o0.qty) > 0) dd.qty = o0.qty;
      if (!dd.option1 && o0.variant) { dd.option1 = o0.variant; dd.option2 = o0.variant; }
      if (!dd.zone && data.order.delivery_zone) dd.zone = data.order.delivery_zone;
    }
    const pre = await get_draft(owner, cust.id); // the state BEFORE this message: the customer's text answers the question asked then
    let draft = await merge_draft(owner, cust.id, dd);
    {
      // a tapped / typed answer to the current question is recorded even if the AI forgot to put it in order_draft
      const lastIn0 = [...pend].reverse().find((m) => m.text);
      const tx = lastIn0 ? String(lastIn0.text).trim() : "";
      if (tx && pre.product && tx.length <= 40 && !note) {
        const s0 = await next_step(owner, pre);
        const cap = {};
        if (s0.kind === "option1" || s0.kind === "option2") { const hit = _pick(tx, s0.options.length ? (s0.kind === "option1" ? variant_groups(s0.p).o1 : variant_groups(s0.p).o2For(_pick(pre.option1, variant_groups(s0.p).o1))) : []); if (hit) cap[s0.kind] = hit; }
        else if (s0.kind === "qty") { const m = /(\d{1,2})/.exec(_dig(tx)); if (m && Number(m[1]) > 0) cap.qty = Number(m[1]); }
        else if (s0.kind === "zone") { const z = zone_of(tx); if (z) cap.zone = z; }
        if (Object.keys(cap).length) draft = await merge_draft(owner, cust.id, cap);
      }
    }
    let gateKind = "";
    const replyAsksContact = classify_ask(String(data.reply || "")) === "contact";
    const buying = truthy(data.buy_intent) || replyAsksContact || pre.contact === "asked" || ["wants_to_buy", "order_details", "confirm_order"].includes(String(data.intent || "").toLowerCase()) || (data.order && typeof data.order === "object" && truthy(data.order.items));
    if (buying) {
      if (!draft.product) { const pr0 = await ctx_product(owner, cust, String(data.reply || ""), String(([...pend].reverse().find((m) => m.text) || {}).text || ""), draft, await db.q("SELECT * FROM products WHERE owner_id=? AND active=1", [owner]), true); if (pr0 && (replyAsksContact || truthy(data.buy_intent))) draft = await merge_draft(owner, cust.id, { product: pr0.name }); }
      let nx = await next_step(owner, draft);
      gateKind = nx.kind;
      if (nx.kind !== "contact") {
        const asksContact = _CONTACT_ASK.test(String(data.reply || "")) || (data.order && truthy(data.order.items));
        if (asksContact && !note) {
          const again = await _generate_reply(owner, cust, pend, bot, `Order flow: the next thing to ask is ONLY "${nx.ask}"` + (nx.options && nx.options.length ? ` (the customer taps one of: ${nx.options.join(" / ")})` : "") +
            `. Do NOT ask for name, phone or address yet and do NOT fill "order". Ask it naturally in one short friendly message.`);
          if (again) { data = again; nx = await next_step(owner, await get_draft(owner, cust.id)); }
        }
        if (data && nx.kind !== "contact" && (_CONTACT_ASK.test(String(data.reply || "")) || !String(data.reply || "").trim() || (data.order && truthy(data.order.items)))) {
          data.reply = nx.ask; data.order = null; data.more = [];
        }
        if (data) { data.show_products = []; gateKind = nx.kind; }
      } else if (data) {
        await contact_step(owner, cust, pend, data, draft, nx);
      }
    }
    // tap-buttons: built from what the final reply asks (nothing when it asks for name / phone / address or shows cards)
    if (data) {
      const forcedKind = (buying && gateKind && gateKind !== "contact") ? gateKind : "";
      if (!data._keepButtons) await decide_buttons(owner, cust, pend, data, draft, forcedKind);
      if ((data.show_products || []).length || (data.send_product_images || []).length || data.order) data.quick_replies = [];
    }
    // the customer seems to be leaving / hesitating: never a bare "ok, bye" - a warm, honest reason to stay first
    if (data && !note && !truthy(data.cancel_order) && !data.order) {
      const lastL = String(([...pend].reverse().find((m) => m.text) || {}).text || "");
      const rpL = String(data.reply || "");
      if (LEAVING_RE.test(lastL) && FAREWELL_ONLY_RE.test(rpL) && !/[?？]/.test(rpL) && !/নিতে চাই|নিব|cancel|ক্যান্সেল|বাতিল/i.test(lastL)) {
        const again = await _generate_reply(owner, cust, pend, bot, "The customer sounds like they may leave or are hesitating (other shops, later, price, thinking about it). Do NOT just say ok / take care. In 2-3 short warm sentences: respect the wish to compare, then give 1-2 REAL strengths of OUR product or service from the product data (quality, material, comfort, delivery, return / exchange if the business info says so; never invent facts or claim anything about other shops), mention a genuine offer only if one exists in the data, and end with one soft, no-pressure line that keeps the door open (or one small helpful question). Sound like a caring human shopkeeper, not a script.");
        if (again && String(again.reply || "").trim()) { data = again; data.quick_replies = []; }
      }
    }
    // the reply says "order confirmed" but no complete order was made -> never leave a fake confirmation
    if (data && !data.order && !note && !/[?？]\s*$/.test(String(data.reply || "").trim()) && !/(করব|করবো|করতে\s*চান|করবেন)/.test(String(data.reply || "")) && /(অর্ডার[^।\n]{0,25}(কনফার্ম|নিশ্চিত|সম্পন্ন|গ্রহণ)|কনফার্ম\s*(হয়েছে|করে\s*(দিয়েছি|ফেলেছি))|order\s*(is\s*)?confirmed)/i.test(String(data.reply || ""))) {
      const again = await _generate_reply(owner, cust, pend, bot, "Your reply said the order is confirmed, but the \"order\" field is empty, so nothing was saved. Either fill the complete \"order\" (only if product, option, qty, area, name, phone and full address are all known) or ask for the ONE missing thing. Never say 'confirmed' without the order.");
      if (again) data = again;
      if (data && !data.order && /(কনফার্ম|নিশ্চিত|confirmed)/i.test(String(data.reply || ""))) {
        const nx3 = await next_step(owner, await get_draft(owner, cust.id));
        data.reply = nx3.kind === "contact" ? "অর্ডারটি কনফার্ম করতে আপনার নাম, মোবাইল নম্বর ও পূর্ণ ঠিকানা দিন।" : nx3.ask;
        data.quick_replies = nx3.options || []; data.more = [];
      }
    }
    if (data && !(data.show_products || []).length === false) data.quick_replies = [];
    if (data && bot_ui.buttons === false) data.quick_replies = [];
  } catch (e) { if (data && typeof data === "object") { data.quick_replies = []; data.show_products = []; } await db.log(owner, "warn", "engine", "Order-flow check failed", S(e).slice(0, 200)); }
  if (data === null || data === undefined) return null;
  // user could have answered while we were thinking -> stay silent
  if (!(await pending_inbound(cust.id)).length) return null;
  return data;
}

const _pyInt = (v) => {
  if (typeof v === "string") { if (!/^\s*[+-]?\d+\s*$/.test(v)) throw new Error(`invalid literal for int(): ${JSON.stringify(v)}`); return parseInt(v, 10); }
  const n = Math.trunc(Number(v)); if (Number.isNaN(n)) throw new Error("int() argument invalid"); return n;
};

/** "YYYY-MM-DD HH:MM" (shop tz) -> ts | null */
function _parseLocal(str, tz) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{1,2})$/.exec(str);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const ts = localToTs(tz, y, mo, d, h, mi);
  return localParts(ts, tz).d === d ? ts : null;
}

async function _deliver_reply(owner, cust, data) {
  if (!(await pending_inbound(cust.id)).length) return;
  cust = await db.one("SELECT * FROM customers WHERE id=?", [cust.id]);
  const upd = data.customer || {};
  const sets = [], args = [];
  for (const k of ["name", "phone", "address", "interest"]) {
    const v = upd[k];
    if (truthy(v) && String(v).trim() && String(v).toLowerCase() !== "null") { sets.push(`${k}=?`); args.push(String(v).trim().slice(0, 300)); }
  }
  if (sets.length) {
    await db.run(`UPDATE customers SET ${sets.join(",")}, updated_at=? WHERE id=?`, [...args, db.now(), cust.id]);
    cust = await db.one("SELECT * FROM customers WHERE id=?", [cust.id]);
  }
  let reply = await humanize((data.reply || "").trim(), cust.id);
  // The AI decides whether nudging this customer later still makes sense (before send_out schedules the next one)
  if (data.stop_followups === true) {
    await stop_followups(cust.id, "AI: " + String(data.reason || "chat finished / customer will contact us").slice(0, 150));
  } else if (cust.fu_stage === "stopped" && /^(AI:|Auto:)/.test(String(cust.fu_reason || ""))) {
    await db.run("UPDATE customers SET fu_stage='', fu_reason='' WHERE id=?", [cust.id]); // customer is active again -> AI judges afresh
  }
  const prev = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='out' ORDER BY id DESC LIMIT 1", [cust.id]);
  const norm = (s) => String(s || "").replace(new RegExp(NW + "+", "gu"), "");
  if (reply && prev && norm(prev.text) === norm(reply)) {
    await db.log(owner, "warn", "ai", "Skipped a repeated reply", reply.slice(0, 120));
    reply = "";
  }
  // Customer changed their mind / ordered by mistake: cancel their waiting order FIRST (so a corrected order is a fresh one, never mixed into the wrong one)
  let cancelledNo = "";
  if (truthy(data.cancel_order)) {
    try {
      const co = await db.one("SELECT * FROM orders WHERE owner_id=? AND customer_id=? AND status='pending' ORDER BY id DESC LIMIT 1", [owner, cust.id]);
      if (co) {
        await db.run("UPDATE orders SET status='cancelled', updated_at=? WHERE id=?", [db.now(), co.id]);
        cancelledNo = co.order_no;
        await db.set_setting(owner, cards_key(cust.id), []);
        await notify.alert(owner, "new_order", `Order ${co.order_no} cancelled by the customer`, `${cust.name}: ${String(data.reason || "customer asked to cancel").slice(0, 120)}`);
        await db.log(owner, "info", "engine", `Order ${co.order_no} cancelled at the customer's request`, cust.name);
      } else await db.log(owner, "warn", "engine", "Customer asked to cancel but no waiting order was found", cust.name);
    } catch (e) { await db.log(owner, "warn", "engine", "Order cancel failed", S(e).slice(0, 200)); }
  }
  // An order in this reply: save it and send ONE order box (+ invoice picture) instead of the chat text
  const order = data.order;
  let boxed = false;
  if (order && typeof order === "object" && !Array.isArray(order) && truthy(order.items)) {
    const gaps = await order_gaps(owner, cust, order);
    if (gaps.missing.length) { // never confirm an order with missing details: ask for exactly what is missing
      await db.log(owner, "warn", "ai", "Order held back: details missing (" + gaps.missing.join(", ") + ")", cust.name);
      reply = gaps.stage === "items"
        ? (gaps.missing.length === 1 ? gaps.missing[0] + "?" : "অর্ডারের জন্য একটু জানা দরকার:\n" + gaps.missing.map((m) => "• " + m).join("\n"))
        : "অর্ডারটি কনফার্ম করতে আপনার তথ্যগুলো দিন:\n" + gaps.missing.map((m) => "• " + m).join("\n") + "\nএগুলো দিলেই অর্ডার কনফার্ম করে দিচ্ছি।";
      data.quick_replies = gaps.options.slice(0, 6);
      data.show_products = []; data.more = [];
    } else try {
      const o = await create_order(owner, cust, order, "ai");
      if (cancelledNo) { try { await send_out(owner, cust, "text", `আগের অর্ডারটি (${cancelledNo}) বাতিল করে দিয়েছি। নতুন সঠিক অর্ডারটি এই নিচে 👇`, null, "ai"); } catch { /* optional */ } }
      const bot2 = await db.get_setting(owner, "bot");
      await clear_draft(owner, cust.id);
      const ui = bot2.ui || {};
      if (o && (ui.order_box !== false || ui.invoice_image !== false)) { boxed = await send_order_card(owner, cust, o, ui); }
    } catch (e) { await err(owner, "Order creation failed", e); }
  }
  if (boxed) reply = "";
  let want = data.show_products || [];
  const shownSet = await cards_shown(owner, cust.id);
  if (!want.includes("all") && !data._explicit) want = want.filter((x) => { try { return !shownSet.has(_pyInt(x)); } catch { return false; } });
  if ((data.show_products || []).length && !want.length) await db.log(owner, "info", "engine", "Cards skipped: already sent to this customer in this sale (they can ask 'কার্ড দিন' to get them again)", cust.name);
  const uiNow = ((await db.get_setting(owner, "bot")).ui) || {};
  const cards = (boxed || uiNow.cards === false) ? [] : await product_cards(owner, want, cust);
  if (reply) {
    // buttons only travel with a message that really asks something (a statement never carries old / stray buttons)
    const asksSomething = data._keepButtons || /[?？]/.test(reply) || !!classify_ask(reply) || (!!data.asks && !/^(none|other)?$/.test(String(data.asks)));
    const qrs = (cards.length || uiNow.buttons === false || !asksSomething) ? [] : (data.quick_replies || []);
    try { await send_out(owner, cust, "text", reply, null, "ai", null, qrs.length ? { quick_replies: qrs } : null); }
    catch (e) { // buttons are a bonus: if the platform refuses them, still deliver the plain text
      if (!qrs.length || !isChannelError(e)) throw e;
      await send_out(owner, cust, "text", reply, null, "ai");
    }
  }
  // a second / third short message when one is not enough (like a person typing twice)
  for (const m of (Array.isArray(data.more) ? data.more : []).slice(0, 2)) {
    const t = await humanize(String(m || "").trim(), cust.id);
    if (!t) continue;
    await sleep(1400);
    await send_out(owner, cust, "text", t, null, "ai");
  }
  if (cards.length) {
    try {
      await send_out(owner, cust, "carousel", "[Products] " + [...new Set(cards.map((c) => c.title))].join(", ").slice(0, 300), null, "ai", null, { cards });
      for (const c of cards) shownSet.add(Number(c.id));
      await db.set_setting(owner, cards_key(cust.id), [...shownSet].slice(-200));
    } catch (e) { await db.log(owner, "warn", "engine", "Could not send product cards", S(e)); }
  }
  for (const pid of (data.send_product_images || []).slice(0, 1)) {
    try {
      const p = await db.one("SELECT images,name FROM products WHERE id=? AND owner_id=?", [_pyInt(pid), owner]);
      const imgs = p ? db.jl(p.images, []) : [];
      for (const im of (imgs || []).slice(0, 3)) await send_out(owner, cust, "image", "", im, "ai");
    } catch (e) {
      await db.log(owner, "warn", "engine", "Could not send product image", S(e));
    }
  }
  const fa = data.followup_at;
  const fu = await db.get_setting(owner, "followup");
  if (fu.enabled && fu.promised.enabled && data.stop_followups !== true) {
    let ts = null;
    if (truthy(fa)) ts = _parseLocal(String(fa).slice(0, 16), await tz_of(owner));
    if (!ts || ts <= db.now() + 60) { // AI gave nothing usable -> read the customer's words ourselves
      const last_in = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='in' ORDER BY id DESC LIMIT 1", [cust.id]);
      ts = await promise_time(owner, last_in ? last_in.text : null);
    }
    if (ts && ts > db.now() + 60) {
      await cancelJobs(cust.id, ["promised", "idle", "revive"]);
      await addJob(owner, "promised", cust.id, ts, db.now());
    }
  }
  if (data.needs_human) {
    await db.run("UPDATE customers SET ai_enabled=0 WHERE id=?", [cust.id]); // a person takes over: the AI never talks to this customer again until switched back on
    await stop_followups(cust.id, "Handed over to a human");
    await notify.alert(owner, "ai_confused", "AI needs your help",
      `${cust.name} (${cust.platform}): ${data.reason || "AI was unsure how to answer"}`);
    await db.log(owner, "warn", "ai", `AI asked for human help — ${cust.name}`, data.reason ?? "");
  }
}

const _BN_DIG = { "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4", "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9" };
const _PROMISE_RE = new RegExp("(জানাব|জানাই|জানাচ্ছি|জানিয়ে|জানাতে পারব|জানতে পারব|বলব|বলবো|বলে দিব|বলি|ভেবে|ভাবি|ঠিক করে|কনফার্ম|অর্ডার (করব|দিব|দিবো)|নিব|নিবো|কিনব|কিনবো|দেখে|যোগাযোগ|" +
  `janabo|janabe|janai|janay|jani${BEND}|bolbo|bolbe|vebe|bhebe|let you know|get back|will tell|will confirm|will order|will inform|think about|text you|message you)`, "iu");
const _PARTS = [ // [regex, hour, minute]
  [new RegExp("(সকাল|সকালে|morning)", "iu"), 9, 0], [new RegExp("(দুপুর|দুপুরে|noon|afternoon)", "iu"), 13, 30], [new RegExp("(বিকাল|বিকেল|বিকালে|বিকেলে)", "iu"), 16, 30],
  [new RegExp("(সন্ধ্যা|সন্ধ্যায়|সন্ধ্যাবেলা|sondha|evening|ইভিনিং|ইভনিং)", "iu"), 18, 30],
  [new RegExp(`(রাত|রাতে|রাত্রে|night|tonight|raat|rate${BEND})`, "iu"), 20, 0]];
const _TOMORROW_RE = new RegExp(`((?<![\\u0980-\\u09ff])(কাল|কালকে)|আগামীকাল|পরদিন|ইয়েস্টারডে|ইয়েস্টার্ডে|tomorrow|kal${BEND}|kalke)`, "iu");
const _TODAY_RE = new RegExp(`(আজ|আজকে|আজই|today|tonight|aj${BEND})`, "iu");
const _LATER_RE = new RegExp(`(পরে|একটু পরে|later|pore${BEND})`, "iu");
const _HOUR_RE = /(\d{1,2})(?::(\d{2}))?\s*(টা|টায়|ঘটিকা|am|pm|o'clock)/iu;

/** Fallback parser: "রাতে জানাবো", "কাল সকালে জানাব", "tomorrow", "৮টায" ... -> unix ts in the shop timezone, or null. */
export async function promise_time(owner, text) {
  const t = (text || "").replace(/[০-৯]/g, (c) => _BN_DIG[c]).toLowerCase();
  if (!t || !_PROMISE_RE.test(t)) return null;
  const tz = await tz_of(owner);
  const now = await local_now(owner, tz);
  const day_off = _TOMORROW_RE.test(t) ? 1 : (_TODAY_RE.test(t) ? 0 : null);
  let part = null;
  for (const [rx, h, m] of _PARTS) { if (rx.test(t)) { part = [h, m, rx]; break; } }
  let hour = null, minute = 0, h, m;
  const mh = _HOUR_RE.exec(t);
  if (mh) {
    hour = parseInt(mh[1], 10); minute = parseInt(mh[2] || 0, 10); const suf = mh[3];
    if (suf === "pm" && hour < 12) hour += 12;
    else if (suf !== "am" && suf !== "pm") {
      if (part && part[0] >= 13 && hour < 12) hour += 12;
      else if (!part && hour >= 1 && hour <= 7) hour += 12;
    }
    if (hour > 23) hour = null;
  }
  if (hour !== null) { h = hour; m = minute; }
  else if (part) { h = part[0]; m = part[1]; }
  else if (day_off !== null) { h = 10; m = 0; }
  else if (_LATER_RE.test(t)) return in_window(owner, db.now() + 3 * 3600, await db.get_setting(owner, "followup"));
  else return null;
  if (m > 59) return null; // python: datetime.replace raises
  const dd = now.d + (day_off || 0);
  let target = localToTs(tz, now.y, now.mo, dd, h, m, 0);
  if (day_off === null && target <= db.now() + 600 && hour !== null && !part && hour < 12) {
    target = localToTs(tz, now.y, now.mo, dd, hour + 12, m, 0); // "৮টায়" said in the afternoon means 8 pm
  }
  if (day_off === null && target <= db.now() + 600) return null; // that part of the day has already passed
  return target > db.now() + 300 ? target : null;
}

// ---------------------------------------------------------------- sending (dashboard / AI / follow-up)
export async function send_out(owner, cust, mtype, text = "", media_rel = null, sender = "admin", media_mime = null, extra = null) {
  const asUrl = mtype === "imgurl"; // a picture the platform fetches from a web address; stored in the inbox as a text note
  const wire = asUrl ? "image" : mtype;
  const conn = cust.conn_id ? await db.one("SELECT * FROM connections WHERE id=?", [cust.conn_id]) : null;
  if (!conn || conn.status !== "active") throw mkChannelError("This contact has no active connected account to reply through");
  let mid;
  try {
    mid = await channels.send(conn, cust, wire, asUrl ? "" : text, media_rel, extra);
  } catch (e) {
    if (isChannelError(e)) await store_message(owner, cust, "out", sender, (mtype === "carousel" || asUrl) ? "text" : mtype, text, asUrl ? null : media_rel, media_mime, null, null, null, "failed", S(e).slice(0, 300));
    throw e;
  }
  await store_message(owner, cust, "out", sender, (mtype === "carousel" || asUrl) ? "text" : mtype, text, asUrl ? null : media_rel, media_mime, mid || null, null, null, "sent", null);
  await notify.emit(owner, "message.sent", { customer: public_customer(cust), type: (mtype === "carousel" || asUrl) ? "text" : mtype, text, sender });
  if (sender === "admin") {
    await db.run("UPDATE jobs SET status='cancelled' WHERE customer_id=? AND kind='reply' AND status='pending'", [cust.id]);
    await _handover(owner, cust);
  }
  await schedule_idle(owner, cust);
  return mid;
}

// ---------------------------------------------------------------- follow-ups
export async function schedule_idle(owner, cust) {
  const fu = await db.get_setting(owner, "followup");
  if (!fu.enabled || !(await security.plan_info(owner)).is_paid) return;
  const c = await db.one("SELECT * FROM customers WHERE id=?", [cust.id]);
  if (!c || c.status === "customer" || !c.ai_enabled || c.followup_off) return;
  if (await db.one("SELECT id FROM jobs WHERE customer_id=? AND kind='promised' AND status='pending'", [c.id])) return; // customer named a time
  if (await will_call(c.id)) return stop_followups(c.id, "Auto: customer will call / talk by phone"); // never chase them
  if (c.fu_stage === "revive") return schedule_revive(owner, c, fu);
  if (c.fu_stage === "stopped" || !fu.idle.enabled || c.followup_count >= parseInt(fu.idle.max_count, 10)) return;
  if (c.followup_done || (await wants_quiet(c.id))) return; // answered a follow-up / asked not to be disturbed
  const mins = parseInt(c.followup_count === 0 ? fu.idle.delay_minutes : fu.idle.gap_minutes, 10);
  await cancelJobs(cust.id, ["idle"]);
  await addJob(owner, "idle", cust.id, db.now() + mins * 60, db.now());
}

export async function stop_followups(cust_id, reason = "") {
  await db.run("UPDATE customers SET fu_stage='stopped', fu_reason=? WHERE id=?", [String(reason || "").slice(0, 200), cust_id]);
  await cancelJobs(cust_id, ["idle", "promised", "revive"]);
}

export async function schedule_revive(owner, c, fu) {
  const rv = fu.revive || {};
  if (!rv.enabled) return;
  if (await wants_quiet(c.id)) return stop_followups(c.id, "Customer asked not to be disturbed");
  if (c.revive_count >= parseInt(rv.max_count, 10) || c.revive_total >= parseInt(rv.max_total, 10)) return;
  const mins = parseInt(c.revive_count === 0 ? rv.delay_minutes : rv.gap_minutes, 10);
  await cancelJobs(c.id, ["revive"]);
  await addJob(owner, "revive", c.id, db.now() + mins * 60, db.now());
}

const QUIET_RE = new RegExp("(disturb|ডিস্টার্ব|বিরক্ত|মেসেজ\\s*(দিবেন|দিও|করবেন)\\s*না|message\\s*(dibe|korben|korio)\\s*na|stop\\s*(messag|text)|don'?t\\s*(message|text)|" +
  "দরকার\\s*হলে\\s*(আমিই|আমি)?\\s*(জানাব|জানাবো)|এত\\s*বারবার|বারবার\\s*মেসেজ|unsubscribe)", "iu");

export const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u{1F000}-\u{1F2FF}\uFE0F\u200D]+/gu;

/** Safety net against the 'AI look': drop emoji unless the customer used one in their last message (then keep at most one). */
export async function humanize(text, cust_id = null) {
  const t = text || "";
  if (!new RegExp(EMOJI_RE.source, "u").test(t)) return t;
  if ((t.match(/\n/g) || []).length >= 2) return t; // a neat multi-line template (price / details / order summary): emoji allowed
  let keep = false;
  if (cust_id) {
    const last = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='in' ORDER BY id DESC LIMIT 1", [cust_id]);
    keep = !!(last && new RegExp(EMOJI_RE.source, "u").test(last.text || ""));
  }
  let found = false;
  const out = t.replace(EMOJI_RE, (m) => { if (keep && !found) { found = true; return m; } return ""; });
  return out.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+\n/g, "\n").trim();
}

export const CALL_RE = new RegExp("((কল|ফোন|ফোনে|কলে|call|phone|fone)[^\\n]{0,18}(কথা|kotha|কনফার্ম|confirm|জানাব|জানাবো|janabo|জানিয়ে|korbo|করব|করবো|দিব|দিবো|dibo))|" +
  "(কথা\\s*বলে|kotha\\s*bole)[^\\n]{0,20}(অর্ডার|order|কনফার্ম|confirm)", "iu");
export const JUDGE_RULES = "Answer STOP when: the customer will call / phone / visit / talk to us directly (we must not chase them); " +
  "they clearly refused / not interested / no need; they bought elsewhere or the order is already placed; they were rude or asked not to be disturbed; " +
  "or the chat ended naturally with nothing left to sell (e.g. 'ok thanks').\n" +
  "Answer SEND only when they showed real buying interest (asked price, size, delivery, stock, discount) and then went silent, or left a question / step unfinished " +
  "and a short reminder would genuinely help. When in doubt, STOP: an unwanted nudge annoys the customer.\n";

export async function will_call(cust_id) {
  const rows = await db.q("SELECT text FROM messages WHERE customer_id=? AND direction='in' ORDER BY id DESC LIMIT 3", [cust_id]);
  return rows.some((r) => CALL_RE.test(r.text || ""));
}

export async function wants_quiet(cust_id) {
  const rows = await db.q("SELECT text FROM messages WHERE customer_id=? AND direction='in' ORDER BY id DESC LIMIT 5", [cust_id]);
  return rows.some((r) => QUIET_RE.test(r.text || ""));
}

export async function in_window(owner, ts, fu) {
  const w = fu.window;
  if (!w.enabled) return ts;
  const tz = await tz_of(owner);
  const d = localParts(ts, tz);
  const s = parseInt(w.start, 10), e = parseInt(w.end, 10);
  if (s <= d.h && d.h < e) return ts;
  return localToTs(tz, d.y, d.mo, d.d + (d.h >= e ? 1 : 0), s, 0, 0);
}

export async function process_followup(job) {
  const owner = job.owner_id;
  const cust = await db.one("SELECT * FROM customers WHERE id=?", [job.customer_id]);
  const fu = await db.get_setting(owner, "followup");
  if (cust && job.kind === "post_order") return process_post_order(job, cust, fu);
  if (cust && job.kind === "revive") return process_revive(job, cust, fu);
  if (!cust || !fu.enabled || !(await security.plan_info(owner)).is_paid || !cust.ai_enabled || cust.followup_off) return;
  const kind = job.kind;
  const cfg = kind === "idle" ? fu.idle : fu.promised;
  if (!cfg.enabled || cust.last_customer_msg_at > job.created_at) return;
  if (kind === "idle" && (cust.status === "customer" || cust.followup_done || (await wants_quiet(cust.id)))) return;
  if (!(await db.get_setting(owner, "bot")).platforms[cust.platform]) return;
  if (kind === "idle" && (await will_call(cust.id))) return stop_followups(cust.id, "Auto: customer will call / talk by phone");
  const when = await in_window(owner, db.now(), fu);
  if (when > db.now() + 30 && kind === "idle") { await addJob(owner, kind, cust.id, when, job.created_at); return; }
  try {
    let text;
    if (cfg.mode === "fixed") {
      text = await render_vars(cfg.text, cust, owner);
      if (kind === "idle") { // even a fixed text is only sent if the chat still calls for it
        const last_in = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='in' ORDER BY id DESC LIMIT 1", [cust.id]);
        const jsys = (await build_system(owner, cust)).split("## OUTPUT FORMAT")[0] + `\n## Conversation so far\nCustomer's last message: ${(last_in && last_in.text) || "(media)"}\n` +
          "\n## Task\nThe customer has gone quiet. Decide whether a reminder is still right.\n" + JUDGE_RULES +
          "OUTPUT FORMAT (exactly one line): STOP: <short reason in English>  or  SEND";
        const jt = await build_turns(cust, [], 14);
        if (!jt.length || jt[jt.length - 1].role === "assistant") jt.push({ role: "user", text: "(customer has been silent — decide now)", media: [] });
        const jout = await gen(owner, jsys, jt, { kind: "followup", customer_id: cust.id, max_tokens: 120 });
        const [jact, jval] = _parse_revive(jout);
        if (jact === "stop") return stop_followups(cust.id, "AI: " + jval);
      }
    } else {
      const last_in = await db.one("SELECT text,type FROM messages WHERE customer_id=? AND direction='in' ORDER BY id DESC LIMIT 1", [cust.id]);
      const last_out = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='out' ORDER BY id DESC LIMIT 1", [cust.id]);
      const ctx = `\n## Conversation so far\nCustomer's last message: ${(last_in && last_in.text) || "(media)"}\n` +
        `Our last message: ${(last_out && last_out.text) || "-"}\nInterested in: ${cust.interest || "unknown"}\n` +
        `This is follow-up number ${cust.followup_count + 1}.`;
      const system = (await build_system(owner, cust)).split("## OUTPUT FORMAT")[0] + ctx + "\n## Task\n" +
        "The customer has gone quiet. First read the whole chat and decide whether a follow-up is still right.\n" + JUDGE_RULES +
        "OUTPUT FORMAT (exactly one line):\nSTOP: <short reason in English>\nor\nSEND: <the message>\n" + cfg.prompt +
        "\nThe message: customer's language, ONE or at most two short sentences, like a real person typing, no emoji. " +
        "It MUST continue exactly from the chat (mention what they were looking at, do not greet again, do not repeat what we already said, " +
        "do not ask for order details).";
      const turns = await build_turns(cust, [], 14);
      if (!turns.length || turns[turns.length - 1].role === "assistant") turns.push({ role: "user", text: "(customer has been silent — decide now)", media: [] });
      const out = await gen(owner, system, turns, { kind: "followup", customer_id: cust.id, max_tokens: 300 });
      const [act, val] = _parse_revive(out);
      if (act === "stop") return stop_followups(cust.id, "AI: " + val);
      text = await humanize(val, cust.id);
    }
    if (!text || text.trim().toUpperCase() === "SKIP") { await db.run("UPDATE customers SET followup_done=1 WHERE id=?", [cust.id]); return; }
    await db.run("UPDATE customers SET followup_count=followup_count+1 WHERE id=?", [cust.id]);
    await send_out(owner, cust, "text", text, null, "followup");
  } catch (e) {
    if ((isAIError(e) || isChannelError(e)) && !isPlanLocked(e)) await err(owner, "Follow-up failed", e); else if (!(isAIError(e) || isChannelError(e))) throw e;
  }
}

/** -> ['stop', reason] | ['send', message-or-empty] */
export function _parse_revive(out) {
  const t = stripQ(out);
  let m = /^[^\p{L}\p{N}_]*(STOP|SKIP)(?![\p{L}\p{N}_])[^\p{L}\p{N}_]*([\s\S]*)$/iu.exec(t);
  if (m) return ["stop", m[2].trim().slice(0, 200) || "AI: customer not interested"];
  m = /^[^\p{L}\p{N}_]*SEND(?![\p{L}\p{N}_])[^\p{L}\p{N}_]*([\s\S]*)$/iu.exec(t);
  return ["send", stripQ(m ? m[1] : t)];
}

export async function process_revive(job, cust, fu) {
  const owner = job.owner_id;
  const rv = fu.revive || {};
  if (!fu.enabled || !rv.enabled || !(await security.plan_info(owner)).is_paid) return;
  if (cust.fu_stage !== "revive" || cust.followup_off || !cust.ai_enabled || cust.status === "customer") return;
  if (cust.last_customer_msg_at > job.created_at) return; // they wrote again -> new cycle starts after our next reply
  if (cust.revive_count >= parseInt(rv.max_count, 10) || cust.revive_total >= parseInt(rv.max_total, 10)) return;
  if (await wants_quiet(cust.id)) return stop_followups(cust.id, "Customer asked not to be disturbed");
  if (await will_call(cust.id)) return stop_followups(cust.id, "Auto: customer will call / talk by phone");
  if (!(await db.get_setting(owner, "bot")).platforms[cust.platform]) return;
  const when = await in_window(owner, db.now(), fu);
  if (when > db.now() + 30) { await addJob(owner, "revive", cust.id, when, job.created_at); return; }
  try {
    let text = "";
    const write = rv.mode !== "fixed";
    if (write || (rv.judge ?? true)) {
      const last_in = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='in' ORDER BY id DESC LIMIT 1", [cust.id]);
      const last_out = await db.one("SELECT text FROM messages WHERE customer_id=? AND direction='out' ORDER BY id DESC LIMIT 1", [cust.id]);
      const ctx = `\n## Conversation so far\nCustomer's last message: ${(last_in && last_in.text) || "(media)"}\n` +
        `Our last message: ${(last_out && last_out.text) || "-"}\nInterested in: ${cust.interest || "unknown"}\n` +
        `Nudges already sent in this quiet spell: ${cust.revive_count}.`;
      const system = (await build_system(owner, cust)).split("## OUTPUT FORMAT")[0] + ctx + "\n## Task\n" +
        "The customer once replied to our follow-up, talked with us, and has now gone quiet again. Decide whether it is still worth following up.\n" +
        "Answer STOP when: they clearly refused / said not interested / no need / will not buy; they bought elsewhere or the order is already placed; " +
        "they were rude or asked not to be disturbed; or the chat ended with nothing left to sell.\n" +
        "Answer SEND when: they showed buying interest (asked price, size, delivery, stock, payment, discount), said they will think / decide / tell later, " +
        "or left a question or step unfinished.\n" +
        "OUTPUT FORMAT (exactly one line):\n" +
        (write ? "STOP: <short reason in English>\nor\nSEND: <the message>\n" + (rv.prompt || "") +
          "\nThe message: customer's language, ONE or two short sentences, human and polite, no emoji, continue exactly from the chat, do not greet again, do not repeat earlier lines."
          : "STOP: <short reason in English>\nor\nSEND");
      const turns = await build_turns(cust, [], 14);
      if (!turns.length || turns[turns.length - 1].role === "assistant") turns.push({ role: "user", text: "(customer has been silent — decide now)", media: [] });
      const out = await gen(owner, system, turns, { kind: "followup", customer_id: cust.id, max_tokens: 300 });
      const [act, val] = _parse_revive(out);
      if (act === "stop") return stop_followups(cust.id, "AI: " + val);
      text = write ? await humanize(val, cust.id) : "";
    }
    if (rv.mode === "fixed" || !text) text = await render_vars(rv.text || "", cust, owner);
    if (!text.trim()) return;
    await db.run("UPDATE customers SET revive_count=revive_count+1, revive_total=revive_total+1 WHERE id=?", [cust.id]);
    await send_out(owner, cust, "text", text, null, "followup");
  } catch (e) {
    if ((isAIError(e) || isChannelError(e)) && !isPlanLocked(e)) await err(owner, "Follow-up failed", e); else if (!(isAIError(e) || isChannelError(e))) throw e;
  }
}

export async function schedule_post_order(owner, order) {
  const fu = await db.get_setting(owner, "followup");
  const ao = fu.after_order || {};
  if (!fu.enabled || !ao.enabled || !(await security.plan_info(owner)).is_paid) return;
  if (!(ao.statuses || []).includes(order.status) || !order.customer_id) return;
  const cust = await db.one("SELECT * FROM customers WHERE id=? AND owner_id=?", [order.customer_id, owner]);
  if (!cust || cust.followup_off) return;
  const payload = db.jd({ order_id: order.id });
  if (await db.one("SELECT id FROM jobs WHERE kind='post_order' AND owner_id=? AND payload=? AND status IN ('pending','running','done')", [owner, payload])) return;
  await addJob(owner, "post_order", cust.id, db.now() + Math.max(Math.trunc(parseFloat(ao.days || 3) * 86400), 60), db.now(), payload);
}

export async function process_post_order(job, cust, fu) {
  const owner = job.owner_id;
  const ao = fu.after_order || {};
  if (!fu.enabled || !ao.enabled || !(await security.plan_info(owner)).is_paid || cust.followup_off || (await wants_quiet(cust.id))) return;
  if (!(await db.get_setting(owner, "bot")).platforms[cust.platform]) return;
  const order = await db.one("SELECT * FROM orders WHERE id=? AND owner_id=?", [(db.jl(job.payload, {}) || {}).order_id, owner]);
  if (!order || !(ao.statuses || []).includes(order.status)) return;
  const when = await in_window(owner, db.now(), fu);
  if (when > db.now() + 30) { await addJob(owner, "post_order", cust.id, when, job.created_at, job.payload); return; }
  const items = (db.jl(order.items, []) || []).filter(Boolean).map((i) => i.name || i.product || "").join(", ").slice(0, 200);
  const c2 = { ...cust, interest: items || cust.interest || "" };
  try {
    let text;
    if (ao.mode === "fixed") text = await render_vars(ao.text, c2, owner);
    else {
      const tz = await tz_of(owner);
      const ctx = `\n## Order that was delivered\nOrder ${order.order_no}: ${items || "products"} — total ${order.total}\nStatus: ${order.status}\n` +
        `Order date: ${fmt(order.created_at, tz, "%d %b %Y")}`;
      const system = (await build_system(owner, cust)).split("## OUTPUT FORMAT")[0] + ctx + "\n## Task\n" + ao.prompt +
        "\nWrite ONLY the message text (no JSON, no quotes), in the customer's language, ONE or at most two short sentences, like a polite human salesperson, no emoji. " +
        "Do not greet with a long intro, do not ask for order details. If the customer was unhappy earlier or asked not to be disturbed, output exactly: SKIP";
      const turns = await build_turns(cust, [], 14);
      if (!turns.length || turns[turns.length - 1].role === "assistant") turns.push({ role: "user", text: "(write the after-purchase follow-up now)", media: [] });
      text = await humanize(stripQ(await gen(owner, system, turns, { kind: "followup", customer_id: cust.id, max_tokens: 300 })), cust.id);
    }
    if (!text || text.trim().toUpperCase() === "SKIP") return;
    await send_out(owner, cust, "text", text, null, "followup");
    await db.log(owner, "info", "followup", `After-purchase follow-up sent to ${cust.name}`, `order ${order.order_no}`);
  } catch (e) {
    if ((isAIError(e) || isChannelError(e)) && !isPlanLocked(e)) await err(owner, "After-purchase follow-up failed", e); else if (!(isAIError(e) || isChannelError(e))) throw e;
  }
}

// ---------------------------------------------------------------- campaigns (message many customers)
export const BOUGHT = ["pending", "confirmed", "on_hold", "hold_followup", "processing", "shipped", "delivered", "completed"];

export async function campaign_audience(owner, a) {
  const where = ["c.owner_id=?", "c.platform IN ('facebook','instagram','whatsapp')", "c.conn_id IS NOT NULL", "COALESCE(c.followup_off,0)=0"];
  const args = [owner];
  if (["facebook", "instagram", "whatsapp"].includes(a.platform)) { where.push("c.platform=?"); args.push(a.platform); }
  const ph = BOUGHT.map(() => "?").join(",");
  let sub = `(SELECT MAX(o.created_at) FROM orders o WHERE o.customer_id=c.id AND o.status IN (${ph})`;
  const sargs = [...BOUGHT];
  const prod = String(a.product || "").trim();
  if (prod) { sub += " AND o.items LIKE ?"; sargs.push("%" + prod.replace(/%/g, "") + "%"); }
  sub += ")";
  const kind = a.kind || "all";
  if (kind === "buyers") {
    let lo = a.max_days ? db.now() - Math.trunc(parseFloat(a.max_days || 0) * 86400) : 0;
    let hi = db.now() - Math.trunc(parseFloat(a.min_days || 0) * 86400);
    const tz = await tz_of(owner);
    const ymd = (s) => /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
    const f = a.from_date && ymd(a.from_date), t = a.to_date && ymd(a.to_date);
    if (f) lo = localToTs(tz, +f[1], +f[2], +f[3]);
    if (t) hi = localToTs(tz, +t[1], +t[2], +t[3] + 1) - 1;
    where.push(`${sub} BETWEEN ? AND ?`); args.push(...sargs, lo, hi);
  } else if (kind === "leads") { where.push(`${sub} IS NULL`); args.push(...sargs); }
  return db.q(`SELECT c.* FROM customers c WHERE ${where.join(" AND ")} ORDER BY c.last_msg_at DESC LIMIT 1500`, args);
}

export async function start_campaign(owner, text, mode, audience, ids = null) {
  let rows = await campaign_audience(owner, audience);
  if (ids !== null && ids !== undefined) { const keep = new Set(ids); rows = rows.filter((r) => keep.has(r.id)); }
  const cid = await db.run("INSERT INTO campaigns(owner_id,text,mode,audience,total,created_at) VALUES(?,?,?,?,?,?)", [owner, text, mode, db.jd(audience), rows.length, db.now()]);
  if (rows.length) {
    await addJob(owner, "campaign", null, db.now(), db.now(), db.jd({ campaign_id: cid, ids: rows.map((r) => r.id) }));
    await scheduler.kick(db.now());
  } else await db.run("UPDATE campaigns SET status='done' WHERE id=?", [cid]);
  return [cid, rows.length];
}

/** One chunk of a campaign (Workers cannot run a long thread): sends to the next few customers, then queues itself again. */
export async function process_campaign(job) {
  const owner = job.owner_id;
  const p = db.jl(job.payload, {}) || {};
  const cid = p.campaign_id;
  const camp = cid && (await db.one("SELECT * FROM campaigns WHERE id=?", [cid]));
  if (!camp) return; // deleted by the owner -> stop sending
  const CHUNK = parseInt((rtEnv() && rtEnv().CAMPAIGN_CHUNK) || 5, 10);
  const ids = p.ids || [];
  const take = ids.slice(0, CHUNK), rest = ids.slice(CHUNK);
  let sent = camp.sent, failed = camp.failed, skipped = camp.skipped, note = camp.note || "";
  const rows = take.length ? await db.q(`SELECT * FROM customers WHERE id IN (${take.map(() => "?").join(",")})`, take) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of take) {
    const cust = byId.get(id);
    if (!cust) { skipped++; continue; }
    try {
      if (await wants_quiet(cust.id)) { skipped++; continue; }
      let msg = await render_vars(camp.text, cust, owner);
      if (camp.mode === "ai") {
        try {
          const system = (await build_system(owner, cust)).split("## OUTPUT FORMAT")[0] + "\n## Task\nRewrite the owner's message below so it sounds personal for THIS customer (use their name/interest naturally). " +
            "Keep every fact, price, offer and number exactly the same. Same language as the original. Short. Output ONLY the message text.\n\nOwner's message:\n" + camp.text;
          const out = stripQ(await gen(owner, system, [{ role: "user", text: "(write the message now)", media: [] }], { kind: "followup", customer_id: cust.id, max_tokens: 350 }));
          if (out && out.toUpperCase() !== "SKIP") msg = out;
        } catch { /* keep the plain text */ }
      }
      await send_out(owner, cust, "text", msg, null, "followup");
      sent++;
    } catch (e) {
      if (isChannelError(e) && (S(e).includes("24-hour") || S(e).toLowerCase().includes("outside") || S(e).toLowerCase().includes("window"))) skipped++;
      else { failed++; note = S(e).slice(0, 200); }
    }
    await sleep(800);
  }
  if (rest.length) {
    await db.run("UPDATE campaigns SET sent=?,failed=?,skipped=?,note=? WHERE id=?", [sent, failed, skipped, note, cid]);
    await addJob(owner, "campaign", null, db.now() + 5, db.now(), db.jd({ campaign_id: cid, ids: rest }));
  } else {
    await db.run("UPDATE campaigns SET sent=?,failed=?,skipped=?,status='done',note=? WHERE id=?", [sent, failed, skipped, note, cid]);
    await db.log(owner, "info", "campaign", `Message to customers finished: sent ${sent}, outside 24h/skipped ${skipped}, failed ${failed}`, note);
  }
}

// ---------------------------------------------------------------- orders
export async function create_order(owner, cust, d, source = "manual") {
  const items = []; let sub = 0.0;
  for (const it of d.items || []) {
    const name = String(it.product || it.name || "").trim();
    const qty = Math.max(Math.trunc(parseFloat(it.qty || 1)), 1);
    let price = parseFloat(it.price || 0) || 0;
    if (!price && name) {
      const p = await db.one("SELECT price FROM products WHERE owner_id=? AND LOWER(name)=LOWER(?)", [owner, name]);
      price = p ? parseFloat(p.price) : 0;
    }
    if (source === "ai" && name) {
      const pr = await db.one("SELECT price,min_price FROM products WHERE owner_id=? AND LOWER(name)=LOWER(?)", [owner, name]);
      if (pr) {
        if (!price) price = parseFloat(pr.price || 0);
        const floor = parseFloat(pr.min_price || 0);
        if (floor > 0 && floor < parseFloat(pr.price || 0) && price < floor) price = floor; // AI can never sell below the owner's bargain limit
      }
    }
    items.push({ name, variant: it.variant || "", qty, price });
    sub += qty * price;
  }
  const delivery = parseFloat(d.delivery_charge || 0) || 0;
  let discount = parseFloat(d.discount || 0) || 0;
  if (source === "ai" && discount) {
    // The agreed (bargained) price is already in the item price; a separate discount would cut the price twice.
    let listed = 0.0;
    for (const it of items) {
      const pr = await db.one("SELECT price FROM products WHERE owner_id=? AND LOWER(name)=LOWER(?)", [owner, it.name]);
      listed += it.qty * parseFloat((pr && pr.price) || it.price);
    }
    if (sub < listed - 0.01) discount = 0.0;
  }
  const total = (source === "ai" && discount === 0 && d.discount) ? (sub + delivery - discount) : (parseFloat(d.total || 0) || (sub + delivery - discount));
  const name = d.name || (cust && cust.name) || "";
  const phone = d.phone || (cust && cust.phone) || "";
  const address = d.address || (cust && cust.address) || "";
  const t = db.now();
  // Same customer orders again while the earlier order is still waiting (not packed/shipped): add to THAT order, one status page for all
  if (cust && (source === "ai" || source === "web")) {
    const prev = await db.one("SELECT * FROM orders WHERE owner_id=? AND customer_id=? AND status='pending' AND created_at>? ORDER BY id DESC LIMIT 1", [owner, cust.id, t - 12 * 3600]);
    if (prev) {
      const all = (db.jl(prev.items, []) || []).map((i) => ({ ...i }));
      for (const it of items) {
        const hit = all.find((x) => String(x.name).toLowerCase() === it.name.toLowerCase() && String(x.variant || "") === String(it.variant || ""));
        if (hit) hit.qty = Number(hit.qty || 1) + it.qty; else all.push(it);
      }
      const sub2 = all.reduce((a, i) => a + Number(i.qty || 1) * Number(i.price || 0), 0);
      const dlv = Math.max(Number(prev.delivery_charge) || 0, delivery);
      const disc = (Number(prev.discount) || 0) + discount;
      const note = [prev.note, d.note].filter(Boolean).join(" | ").slice(0, 300);
      await db.run("UPDATE orders SET items=?, subtotal=?, delivery_charge=?, discount=?, total=?, name=?, phone=?, address=?, note=?, updated_at=? WHERE id=?",
        [db.jd(all), sub2, dlv, disc, sub2 + dlv - disc, name || prev.name, phone || prev.phone, address || prev.address, note, t, prev.id]);
      await cancelJobs(cust.id, ["idle", "promised"]);
      const o2 = await db.one("SELECT * FROM orders WHERE id=?", [prev.id]);
      o2.items = all; o2._merged = true;
      await notify.alert(owner, "new_order", `Order ${o2.order_no} updated`, `${name || prev.name} — total ${fmtG(o2.total)} (items added)`);
      await notify.emit(owner, "order.updated", o2);
      return o2;
    }
  }
  const n = (await db.one("SELECT COUNT(*) n FROM orders WHERE owner_id=?", [owner])).n + 1;
  const oid = await db.run(`INSERT INTO orders(owner_id,customer_id,order_no,items,subtotal,delivery_charge,discount,total,status,name,phone,address,note,source,payment_status,created_at,updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [owner, cust ? cust.id : null, `SL${10000 + n}`, db.jd(items), sub, delivery, discount, total, d.status || "pending", name, phone, address, d.note || "", source, d.payment_status || "unpaid", t, t]);
  if (cust) {
    await db.run("UPDATE customers SET status='customer', name=COALESCE(NULLIF(?,''),name), phone=COALESCE(NULLIF(?,''),phone), address=COALESCE(NULLIF(?,''),address), updated_at=? WHERE id=?", [name, phone, address, t, cust.id]);
    await cancelJobs(cust.id, ["idle", "promised"]);
  }
  const o = await db.one("SELECT * FROM orders WHERE id=?", [oid]);
  o.items = items;
  await notify.alert(owner, "new_order", `New order ${o.order_no}`, `${name} — total ${fmtG(total)} (${source})`);
  await notify.emit(owner, "order.created", o);
  return o;
}

// ---------------------------------------------------------------- product cards + order card
const _bn = (n) => String(n).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);
/** Product cards (photo, name, price, buy/details buttons) for the products the AI chose; "all" = newest active ones. */
export async function product_cards(owner, ids, cust = null) {
  if (!ids || !ids.length) return [];
  let rows;
  if (ids.includes("all")) rows = await db.q("SELECT * FROM products WHERE owner_id=? AND active=1 ORDER BY id DESC LIMIT 10", [owner]);
  else {
    const want = [...new Set(ids.map(_pyInt).filter((x) => x))].slice(0, 10);
    if (!want.length) return [];
    rows = await db.q(`SELECT * FROM products WHERE owner_id=? AND active=1 AND id IN (${want.map(() => "?").join(",")})`, [owner, ...want]);
    rows.sort((a, b) => want.indexOf(a.id) - want.indexOf(b.id));
  }
  // ONE product asked about -> a card for EACH of its photos (swipe through all pictures); several products -> one card each
  const one = rows.length === 1 && (db.jl(rows[0].images, []) || []).length > 1;
  const cards = await Promise.all(rows.map(async (p) => {
    const imgs = db.jl(p.images, []) || [];
    const desc = String(p.description || "").replace(/\s+/g, " ").trim();
    const quality = (desc.length > 78 ? desc.slice(0, 75).replace(/\s+\S*$/, "") + "…" : desc) || [p.brand, p.category].filter(Boolean).join(" · ");
    const url = await orders_public.product_link(p.id, cust ? cust.id : 0);
    return { id: p.id, title: p.name, subtitle: quality || "", image: imgs[0] || null,
      url: url || undefined, buttons: [{ title: "এটি নিতে চাই", payload: `BUY:${p.id}` }, url ? { title: "বিস্তারিত", url } : { title: "বিস্তারিত", payload: `INFO:${p.id}` }] };
  }));
  if (!one) return cards;
  const base = cards[0], imgs = (db.jl(rows[0].images, []) || []).slice(0, 10);
  return imgs.map((im) => ({ ...base, image: im }));
}

const _BDPHONE = /(?:\+?88)?(01[3-9]\d{8})/;
const _dig = (x) => String(x || "").replace(/[০-৯]/g, (c) => "০১২৩৪৫৬৭৮৯".indexOf(c)).replace(/[\s\-]/g, "");
/** Fill in what the customer already chose (options from the draft, variant price, delivery area -> charge). Item details first, contact details after. */
export async function order_gaps(owner, cust, order) {
  const draft = await get_draft(owner, cust.id);
  const prods = await db.q("SELECT * FROM products WHERE owner_id=? AND active=1", [owner]);
  const items = Array.isArray(order.items) ? order.items : [];
  const dcfg = await delivery_cfg(owner);
  const zoneConfigured = dcfg.inside !== null || dcfg.outside !== null;
  const zone = zone_of(order.delivery_zone) || draft.zone || "";
  const item_missing = [], options = [];
  let anyP = null, needZone = false;
  for (const it of items) {
    const p = await _find_product(owner, it.product || it.name, prods);
    it.product = it.product || it.name;
    if (!(Number(it.qty) > 0)) it.qty = Number(draft.qty) > 0 ? Number(draft.qty) : 0;
    if (!(Number(it.qty) > 0)) { item_missing.push("কয়টা নেবেন"); if (!options.length) options.push("১টা", "২টা", "৩টা"); }
    if (!p) continue;
    anyP = anyP || p; it.product = p.name;
    if (!(Number(p.delivery_charge) > 0)) needZone = true;
    const g = variant_groups(p);
    const given = String(it.variant || "");
    const same = _lc(draft.product) === _lc(p.name);
    let a = g.o1.length > 1 ? (_pick(given.split(/[\/,]/)[0], g.o1) || g.o1.find((x) => _lc(given).includes(_lc(x))) || (same ? _pick(draft.option1, g.o1) : "")) : (g.o1[0] || "");
    const l2 = g.o2For(a);
    let b = l2.length > 1 ? (l2.find((x) => _lc(given).split(/[\s\/,]+/).includes(_lc(x))) || l2.find((x) => _lc(given).includes(_lc(x))) || (same ? _pick(draft.option2, l2) : "")) : (l2[0] || "");
    if (g.o1.length > 1 && !a) { item_missing.push(`${p.name}: কোনটি নিতে চান`); g.o1.forEach((x) => options.push(x.slice(0, 20))); continue; }
    if (l2.length > 1 && !b) { item_missing.push(`${p.name}: কোনটি নেবেন`); l2.forEach((x) => options.push(x.slice(0, 20))); continue; }
    if (g.has) it.variant = [a, b].filter(Boolean).join(" / ");
    if (!(Number(it.price) > 0)) it.price = g.priceOf(a, b) || Number(p.price) || 0;
  }
  if (!item_missing.length && zoneConfigured && needZone && !zone) { item_missing.push("ডেলিভারি ঢাকার ভিতরে নাকি বাইরে"); options.push("ঢাকার ভিতরে", "ঢাকার বাইরে"); }
  if (item_missing.length) return { missing: item_missing, options: [...new Set(options)], stage: "items" };
  // item details complete -> delivery charge from the area, then contact details
  order.delivery_zone = zone;
  if (zone || (zoneConfigured && !needZone)) {
    const dc = await delivery_charge_for(owner, anyP, zone);
    if (dc || zoneConfigured || (anyP && Number(anyP.delivery_charge) > 0)) order.delivery_charge = dc;
  }
  if (zone) order.note = [order.note, zone === "outside" ? "Outside Dhaka" : "Inside Dhaka"].filter(Boolean).join(" · ");
  const missing = [];
  const nm = String(order.name || (cust.name && !String(cust.name).startsWith("Customer ") ? cust.name : "") || "").trim();
  if (nm.length < 2) missing.push("আপনার নাম");
  if (!_BDPHONE.test(_dig(order.phone || cust.phone))) missing.push("মোবাইল নম্বর (১১ ডিজিট)");
  if (String(order.address || cust.address || "").trim().length < 10) missing.push("পূর্ণ ঠিকানা (এলাকা, থানা, জেলা)");
  if (!items.length) missing.push("কোন পণ্য নেবেন");
  return { missing, options: [], stage: "contact" };
}

/** The order as ONE neat box (all details, "order status" button underneath) followed by the invoice picture. */
export async function send_order_card(owner, cust, o, ui = {}) {
  const link = await orders_public.order_link(o.id);
  const items = (o.items || []).map((i) => `• ${i.name}${i.variant ? " (" + i.variant + ")" : ""} × ${i.qty}  ৳${fmtG(Number(i.qty || 1) * Number(i.price || 0))}`).join("\n");
  const dc = Number(o.delivery_charge) || 0, dis = Number(o.discount) || 0;
  const lines = [o._merged ? "✅ অর্ডারে নতুন আইটেম যোগ হয়েছে" : "✅ আপনার অর্ডার কনফার্ম হয়েছে", `🧾 অর্ডার নং: ${o.order_no}`, "", "📦 অর্ডারের পণ্য", items, "",
    `🚚 ডেলিভারি: ${dc ? "৳" + fmtG(dc) : "দোকান কনফার্ম করবে"}`, ...(dis ? [`🏷️ ছাড়: −৳${fmtG(dis)}`] : []),
    `💰 মোট: ৳${fmtG(o.total)}${dc ? "" : " + ডেলিভারি"} (ক্যাশ অন ডেলিভারি)`, "",
    `👤 ${o.name || "-"}`, `📞 ${o.phone || "-"}`, `📍 ${String(o.address || "-").slice(0, 120)}`, "", "শীঘ্রই পৌঁছে দেওয়া হবে। ধন্যবাদ!"];
  const extra = link ? { buttons: [{ title: "অর্ডারের অবস্থা", url: link }] } : null;
  const boxOn = ui.order_box !== false;
  if (boxOn) await send_out(owner, cust, "text", lines.join("\n"), null, "ai", null, extra);
  if (!link || ui.invoice_image === false) return boxOn;
  try { // a real PNG of the invoice (screenshot of our order page, stored here, sent as a normal photo)
    const rel = await orders_public.invoice_png(o);
    await send_out(owner, cust, "image", "", rel, "ai");
  } catch (e) { await db.log(owner, "warn", "engine", "Invoice picture could not be made" + (boxOn ? " (the order box was still sent)" : ""), S(e).slice(0, 200)); }
  return boxOn;
}
/** Order placed on the product web page. */
export const web_order_confirm = send_order_card;

// ---------------------------------------------------------------- comments
export async function on_comment(conn, platform, c) {
  const owner = conn.owner_id;
  try {
    if (String(c.from_id) === String(conn.external_id)) {
      await db.log(owner, "info", "comments", "Comment ignored: it was written by the Page itself (you are commenting as the Page). Comment from your personal profile or another account instead.");
      return;
    }
    if (await db.one("SELECT id FROM comments WHERE owner_id=? AND ext_id=?", [owner, c.id])) return;
    await db.run("UPDATE connections SET last_event_at=? WHERE id=?", [db.now(), conn.id]);
    const cid = await db.run("INSERT INTO comments(owner_id,platform,conn_id,ext_id,post_id,from_id,from_name,text,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      [owner, platform, conn.id, c.id, c.post_id ?? null, c.from_id ?? null, c.from_name ?? null, c.text ?? "", db.now()]);
    await notify.emit(owner, "comment.received", { ...c, platform });
    await notify.alert(owner, "new_comment", "New comment", `${c.from_name || ""}: ${(c.text || "").slice(0, 120)}`);
    const cfg = await db.get_setting(owner, "comments");
    if (!cfg.enabled) { await db.log(owner, "info", "comments", "Comment received but Comment automation is OFF (Bot Control → Comments)"); return; }
    if (!cfg.platforms[platform]) { await db.log(owner, "info", "comments", `Comment received but ${platform} comments are turned off`); return; }
    if (!(await security.plan_info(owner)).is_paid) { await db.log(owner, "info", "comments", "Comment received but comment automation needs a paid plan"); return; }
    const row = await db.one("SELECT * FROM comments WHERE id=?", [cid]);
    if (await _moderate(owner, conn, row, cfg)) return;
    const rule = match_rule(cfg, c.post_id);
    if (rule === null) { await db.log(owner, "info", "comments", "Comment skipped: its post is not in your selected posts"); return; }
    const fake = { name: c.from_name || "", interest: "" };
    if (rule.reply.enabled) {
      try {
        const r = rule.reply;
        const txt = r.mode === "fixed" ? await render_vars(r.text, fake, owner) : await _ai_short(owner, r.prompt, c);
        if (txt) { await channels.comment_reply(conn, c.id, txt); await db.run("UPDATE comments SET reply_text=? WHERE id=?", [txt, cid]); }
      } catch (e) { await err(owner, "Comment reply failed", e); }
    }
    if (rule.dm.enabled) {
      try {
        const r = rule.dm;
        const txt = r.mode === "fixed" ? await render_vars(r.text, fake, owner) : await _ai_short(owner, r.prompt, c);
        if (txt) { await channels.comment_private_reply(conn, c.id, txt); await db.run("UPDATE comments SET dm_sent=1 WHERE id=?", [cid]); }
      } catch (e) { await err(owner, "Comment DM failed", e); }
    }
  } catch (e) { await err(owner, "Comment processing failed", e); }
}

export function _pid_key(x) {
  const parts = String(x || "").trim().split("_");
  return parts[parts.length - 1];
}

export function match_rule(cfg, post_id) {
  const key = _pid_key(post_id);
  for (const r of cfg.rules || []) {
    if (key && new Set((r.posts || []).map(_pid_key)).has(key)) return r;
  }
  if ((cfg.scope ?? "all") === "all") return cfg;
  return null;
}

export async function _ai_short(owner, prompt, c) {
  const b = await db.get_setting(owner, "business");
  const system = `You manage social media for ${b.shop}.\n${prompt}\n\nBusiness info: ${b.about}\nProducts:\n${(await product_block(owner)).slice(0, 3000)}\n` +
    "Write ONLY the message text, in the commenter's language, max 2 sentences.";
  return stripQ(await gen(owner, system, [{ role: "user", text: `${c.from_name || ""} commented: ${c.text || ""}`, media: [] }], { kind: "comment", max_tokens: 250 }));
}

export async function _moderate(owner, conn, row, cfg) {
  const m = cfg.moderation;
  if (!m.enabled) return false;
  const text = (row.text || "").toLowerCase();
  let reason = "";
  for (const w of m.words) { if (w && w.trim().toLowerCase() && text.includes(w.trim().toLowerCase())) { reason = `blocked word: ${w}`; break; } }
  if (!reason && m.ai) {
    try {
      const out = await gen(owner, 'Classify a social media comment. Reply JSON only: {"bad":true|false,"reason":"short"}. ' +
        "bad=true for spam, scams, abuse, hate, profanity, links to unrelated sites, or competitor ads.",
        [{ role: "user", text: row.text, media: [] }], { kind: "moderation", json_mode: true, max_tokens: 80 });
      const j = ai.extract_json(out) || {};
      if (j.bad) reason = "AI: " + String(j.reason ?? "bad comment");
    } catch (e) {
      if (isAIError(e)) await db.log(owner, "warn", "ai", "AI moderation skipped", S(e)); else throw e;
    }
  }
  if (!reason) return false;
  try {
    let status;
    if (m.action === "delete") { await channels.comment_delete(conn, row.ext_id); status = "deleted"; }
    else { await channels.comment_hide(conn, row.ext_id); status = "hidden"; }
    await db.run("UPDATE comments SET status=?, action=?, bad_reason=? WHERE id=?", [status, m.action, reason, row.id]);
  } catch (e) {
    if (!isChannelError(e)) throw e;
    await db.run("UPDATE comments SET bad_reason=? WHERE id=?", [reason + " (action failed)", row.id]);
    await err(owner, "Could not moderate comment", e);
  }
  return true;
}
