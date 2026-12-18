// Core workspace API: dashboard, inbox, leads/customers, orders, products, FAQs, comments, notifications, activity.
// Port of app/routes_api.py (split in parts, appended below).
import { get, post, put, del } from "../lib/http.js";
import * as db from "../lib/db.js";
import * as security from "../lib/security.js";
import * as storage from "../lib/storage.js";
import * as channels from "../channels.js";
import * as engine from "../engine.js";
import * as notify from "../notify.js";
import { localParts, localToTs, dayStart, startOfDay, fmt } from "../lib/tz.js";
import { like, page_args, csv_response, safe_public_url, truthy, pyround, randHex } from "../lib/util.js";
import { fetchT } from "../lib/runtime.js";

const toInt = (v, d = 0) => { const n = parseInt(v, 10); return Number.isNaN(n) ? d : n; };
const isDigits = (v) => /^\d+$/.test(String(v));
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const media_url_of = (m) => { const p = m.media_path; return !p ? null : p.startsWith("http") ? p : "/media/" + p; };
const N = (v) => Number(v || 0);

/** parse "1,234" / "৳500" style numbers */
export function num(v, dflt = 0.0) {
  const s = String(v ?? "").replace(/,/g, "").replace(/৳/g, "").replace(/\$/g, "").trim();
  if (!s) return dflt;
  const n = Number(s);
  return Number.isNaN(n) ? dflt : n;
}
export function norm_row(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) if (k) out[String(k).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")] = String(v ?? "").trim();
  return out;
}
export function pick(row, ...keys) { for (const k of keys) if (row[k]) return row[k]; return ""; }

/** minimal RFC4180 CSV parser -> array of objects (header row first) */
export function parse_csv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.some((x) => x !== "")) rows.push(row); row = []; }
    else cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); if (row.some((x) => x !== "")) rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0];
  return rows.slice(1).map((r) => { const o = {}; head.forEach((h, i) => { o[h] = r[i] ?? ""; }); return o; });
}
async function read_csv_upload(c) {
  const f = (await c.form()).get("file");
  if (!f || typeof f === "string") return [null, "Choose a CSV file"];
  const buf = new Uint8Array(await f.arrayBuffer());
  let text = null;
  for (const enc of ["utf-8", "utf-16le", "windows-1252"]) {
    try { text = new TextDecoder(enc, { fatal: true }).decode(buf); break; } catch { text = null; }
  }
  if (text === null) return [null, "Could not read the file encoding"];
  return [parse_csv(text), null];
}
export { read_csv_upload };

/** from/to (YYYY-MM-DD) in the owner's timezone -> [startTs|null, endTs|null] */
async function date_range(c, owner) {
  const f = c.args.get("from"), t = c.args.get("to");
  const tz = await engine.tz_of(owner);
  let s = null, e = null;
  if (f) s = dayStart(tz, f);
  if (t) { const x = dayStart(tz, t); e = x === null ? null : startOfDay(x + 36 * 3600, tz, 0); }
  return [s, e, tz];
}

// ================================================================ dashboard
const _pct = (cur, prev) => (!prev ? (!cur ? null : 100.0) : pyround((cur - prev) / prev * 100, 1));
/** Shop income of an order: goods only; delivery charge is the courier's money. */
const _net = (o) => Math.max(N(o.total) - N(o.delivery_charge), 0.0);

async function _period_stats(owner, s, e) {
  const orders = await db.q("SELECT * FROM orders WHERE owner_id=? AND created_at>=? AND created_at<? AND status NOT IN ('cancelled','returned')", [owner, s, e]);
  const nc = await db.one("SELECT COUNT(*) n, SUM(status='customer') c FROM customers WHERE owner_id=? AND created_at>=? AND created_at<?", [owner, s, e]);
  const rev = orders.reduce((a, o) => a + _net(o), 0);
  return [{ revenue: rev, orders: orders.length, customers: nc.n || 0, conversion: nc.n ? pyround((nc.c || 0) / nc.n * 100, 1) : 0.0 }, orders];
}

const ymd = (ts, tz) => { const p = localParts(ts, tz); return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`; };

get("/api/dashboard", async (c) => {
  const owner = c.owner;
  let [s, e, tz] = await date_range(c, owner);
  if (s === null || e === null) {
    const today = startOfDay(db.now(), tz, 0);
    s = startOfDay(today + 3600, tz, -29); e = startOfDay(today + 3600, tz, 1);
  }
  const span = e - s;
  const [cur, orders] = await _period_stats(owner, s, e);
  const [prev] = await _period_stats(owner, s - span, s);

  const sd = ymd(s, tz), ed = ymd(e - 1, tz);
  const days = Math.round((Date.UTC(+ed.slice(0, 4), +ed.slice(5, 7) - 1, +ed.slice(8)) - Date.UTC(+sd.slice(0, 4), +sd.slice(5, 7) - 1, +sd.slice(8))) / 86400000);
  const monthly = days > 62;
  const keyf = (ts) => (monthly ? ymd(ts, tz).slice(0, 7) : ymd(ts, tz));
  const keys = [];
  for (let i = 0; i <= days; i++) {
    const dd = new Date(Date.UTC(+sd.slice(0, 4), +sd.slice(5, 7) - 1, +sd.slice(8) + i)).toISOString().slice(0, 10);
    const k = monthly ? dd.slice(0, 7) : dd;
    if (!keys.length || keys[keys.length - 1] !== k) keys.push(k);
  }
  const rev_by = {}, ord_by = {}, cus_by = {};
  for (const o of orders) { const k = keyf(o.created_at); rev_by[k] = (rev_by[k] || 0) + _net(o); ord_by[k] = (ord_by[k] || 0) + 1; }
  for (const r of await db.q("SELECT created_at FROM customers WHERE owner_id=? AND created_at>=? AND created_at<?", [owner, s, e])) { const k = keyf(r.created_at); cus_by[k] = (cus_by[k] || 0) + 1; }

  const pmap = {};
  for (const p of await db.q("SELECT name,category,images,stock FROM products WHERE owner_id=?", [owner])) pmap[p.name.toLowerCase()] = p;
  const cat = {}, top = {};
  for (const o of orders) {
    for (const it of db.jl(o.items, []) || []) {
      const nm = it.name || "Item", amt = N(it.qty || 1) * N(it.price);
      const p = pmap[String(nm).toLowerCase()];
      const ck = (p && p.category) || "Uncategorized";
      cat[ck] = (cat[ck] || 0) + amt;
      const t = (top[nm] ||= { name: nm, orders: 0, qty: 0, revenue: 0.0, image: null, stock: null });
      t.orders += 1; t.qty += toInt(it.qty || 1, 1); t.revenue += amt;
      if (p) {
        const imgs = db.jl(p.images, []) || [];
        t.image = imgs.length ? (imgs[0].startsWith("http") ? imgs[0] : "/media/" + imgs[0]) : null;
        t.stock = p.stock;
      }
    }
  }
  let cats = Object.entries(cat).sort((a, b) => b[1] - a[1]);
  if (cats.length > 5) cats = [...cats.slice(0, 4), ["Others", cats.slice(4).reduce((a, x) => a + x[1], 0)]];
  const top_list = Object.values(top).sort((a, b) => b.revenue - a.revenue).slice(0, 6);
  for (const t of top_list) t.growth = null;

  const recent = await db.q("SELECT id,order_no,name,total,status,source,created_at FROM orders WHERE owner_id=? ORDER BY id DESC LIMIT 7", [owner]);
  const channels_ = await db.q("SELECT platform, COUNT(*) n FROM customers WHERE owner_id=? AND created_at>=? AND created_at<? GROUP BY platform ORDER BY n DESC", [owner, s, e]);
  const msgs = await db.one(`SELECT SUM(direction='in') inn, SUM(direction='out' AND sender='ai') ai,
      SUM(direction='out' AND sender='admin') admin, SUM(direction='out' AND sender='followup') fu
      FROM messages WHERE owner_id=? AND created_at>=? AND created_at<?`, [owner, s, e]);
  const tok = await db.one("SELECT COALESCE(SUM(tokens_in+tokens_out),0) t, COUNT(*) n FROM ai_usage WHERE owner_id=? AND created_at>=? AND created_at<?", [owner, s, e]);
  const totals = await db.one(`SELECT (SELECT COUNT(*) FROM customers WHERE owner_id=? AND status='lead') leads,
      (SELECT COUNT(*) FROM customers WHERE owner_id=?) customers,
      (SELECT COALESCE(SUM(unread),0) FROM customers WHERE owner_id=?) unread,
      (SELECT COUNT(*) FROM orders WHERE owner_id=? AND status='pending') pending,
      (SELECT COUNT(*) FROM connections WHERE owner_id=? AND status='active') accounts`, [owner, owner, owner, owner, owner]);
  return {
    range: { start: s, end: e, monthly },
    kpi: { revenue: cur.revenue, orders: cur.orders, customers: cur.customers, conversion: cur.conversion,
      d_revenue: _pct(cur.revenue, prev.revenue), d_orders: _pct(cur.orders, prev.orders), d_customers: _pct(cur.customers, prev.customers),
      d_conversion: pyround(cur.conversion - prev.conversion, 1) },
    series: { keys, revenue: keys.map((k) => pyround(rev_by[k] || 0, 2)), orders: keys.map((k) => ord_by[k] || 0), customers: keys.map((k) => cus_by[k] || 0) },
    categories: cats.map(([name, value]) => ({ name, value: pyround(value, 2) })),
    top_products: top_list, recent_orders: recent, channels: channels_,
    ai: { incoming: msgs.inn || 0, ai_replies: msgs.ai || 0, admin_replies: msgs.admin || 0, followups: msgs.fu || 0, tokens: tok.t, calls: tok.n },
    totals,
  };
}, { auth: true });

get("/api/search", async (c) => {
  const owner = c.owner, s = (c.args.get("q") || "").trim();
  if ([...s].length < 2) return { customers: [], orders: [], products: [] };
  const L = like(s);
  return {
    customers: await db.q("SELECT id,name,phone,platform,picture,status FROM customers WHERE owner_id=? AND (name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\') ORDER BY last_msg_at DESC LIMIT 6", [owner, L, L, L]),
    orders: await db.q("SELECT id,order_no,name,total,status FROM orders WHERE owner_id=? AND (order_no LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\') ORDER BY id DESC LIMIT 6", [owner, L, L, L]),
    products: await db.q("SELECT id,name,price,stock FROM products WHERE owner_id=? AND (name LIKE ? ESCAPE '\\' OR sku LIKE ? ESCAPE '\\') LIMIT 6", [owner, L, L]),
  };
}, { auth: true });

// ================================================================ inbox
const get_cust = (c, cid) => db.one("SELECT * FROM customers WHERE id=? AND owner_id=?", [cid, c.owner]);

get("/api/inbox", async (c) => {
  const owner = c.owner;
  const [lim, off] = page_args(c, 40);
  const where = ["c.owner_id=?", "c.last_preview<>''"], args = [owner];
  if (c.args.get("platform")) { where.push("c.platform=?"); args.push(c.args.get("platform")); }
  const f = c.args.get("filter");
  if (f === "unread") where.push("c.unread>0");
  else if (f === "ai_off") where.push("c.ai_enabled=0");
  else if (f === "human") { where.push("c.human_until>?"); args.push(db.now()); }
  else if (f === "pending") where.push("(SELECT direction FROM messages m WHERE m.customer_id=c.id AND m.status<>'failed' ORDER BY m.id DESC LIMIT 1)='in'");
  else if (f === "window") { where.push("(SELECT MAX(created_at) FROM messages m WHERE m.customer_id=c.id AND m.direction='in')>?"); args.push(db.now() - 86400); }
  const stage = c.args.get("stage");
  if (stage === "lead" || stage === "customer") { where.push("c.status=?"); args.push(stage); }
  const q = (c.args.get("q") || "").trim();
  if (q) {
    const L = like(q);
    where.push("(c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR c.last_preview LIKE ? ESCAPE '\\' OR c.id IN (SELECT customer_id FROM messages WHERE owner_id=? AND text LIKE ? ESCAPE '\\'))");
    args.push(L, L, L, owner, L);
  }
  const w = where.join(" AND ");
  const total = (await db.one(`SELECT COUNT(*) n FROM customers c WHERE ${w}`, args)).n;
  const rows = await db.q(`SELECT c.id,c.name,c.picture,c.platform,c.last_preview,c.last_msg_at,c.unread,c.ai_enabled,c.status,c.human_until,
      c.phone, (SELECT name FROM connections WHERE id=c.conn_id) conn_name,
      (SELECT direction FROM messages WHERE customer_id=c.id ORDER BY id DESC LIMIT 1) _dir,
      (SELECT seen_at FROM messages WHERE customer_id=c.id ORDER BY id DESC LIMIT 1) _seen
      FROM customers c WHERE ${w} ORDER BY c.last_msg_at DESC LIMIT ? OFFSET ?`, [...args, lim, off]);
  for (const r of rows) { r.last_out = r._dir === "out"; r.last_seen = r._dir === "out" && !!r._seen; delete r._dir; delete r._seen; }
  const unread = (await db.one("SELECT COALESCE(SUM(unread),0) n FROM customers WHERE owner_id=?", [owner])).n;
  return { items: rows, total, unread };
}, { auth: "inbox" });

get("/api/inbox/<int:cid>/messages", async (c) => {
  const cid = c.params.cid;
  const cu = await get_cust(c, cid);
  if (!cu) return c.err("Conversation not found", 404);
  const lim = Math.min(toInt(c.args.get("limit", 40), 40), 100);
  const before = c.args.get("before"), after = c.args.get("after");
  let rows;
  if (after) rows = await db.q("SELECT * FROM messages WHERE customer_id=? AND id>? ORDER BY id LIMIT 200", [cid, toInt(after)]);
  else if (before) rows = (await db.q("SELECT * FROM messages WHERE customer_id=? AND id<? ORDER BY id DESC LIMIT ?", [cid, toInt(before), lim])).reverse();
  else {
    rows = (await db.q("SELECT * FROM messages WHERE customer_id=? ORDER BY id DESC LIMIT ?", [cid, lim])).reverse();
    if (cu.unread && (((await db.get_setting(c.owner, "bot")).effects || {}).seen ?? true) && cu.platform !== "website") {
      try { await engine.mark_seen(c.owner, cu); } catch { /* ignore */ }
    }
    await db.run("UPDATE customers SET unread=0 WHERE id=?", [cid]);
  }
  for (const m of rows) m.url = media_url_of(m);
  const oc = await db.one("SELECT COUNT(*) n, COALESCE(SUM(total),0) t FROM orders WHERE customer_id=?", [cid]);
  cu.orders_count = oc.n; cu.orders_total = oc.t;
  cu.next_followup = ((await db.one("SELECT MIN(run_at) t FROM jobs WHERE customer_id=? AND status='pending' AND kind IN ('idle','promised','post_order','revive')", [cid])) || {}).t ?? null;
  const rc = await db.q("SELECT id,seen_at,delivered_at FROM messages WHERE customer_id=? AND direction='out' ORDER BY id DESC LIMIT 40", [cid]);
  return { messages: rows, customer: cu, has_more: rows.length >= lim, receipts: rc };
}, { auth: "inbox" });

post("/api/inbox/<int:cid>/send", async (c) => {
  const owner = c.owner, cid = c.params.cid;
  const cu = await get_cust(c, cid);
  if (!cu) return c.err("Conversation not found", 404);
  const ct = c.headers.get("content-type") || "";
  try {
    if (ct.includes("multipart/form-data")) {
      const form = await c.form();
      const f = form.get("file");
      if (f && typeof f !== "string" && f.size >= 0 && f.name !== undefined) {
        const mime = (f.type || "application/octet-stream").split(";")[0];
        let mtype = form.get("type") || (mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : "file");
        if (!["image", "audio", "video", "file"].includes(mtype)) mtype = "file";
        if (cu.platform === "instagram" && mtype === "file") return c.err("Instagram does not support file attachments");
        const rel = await channels.save_media(owner, new Uint8Array(await f.arrayBuffer()), mime);
        await engine.send_out(owner, cu, mtype, String(form.get("text") || "").trim(), rel, "admin", mime);
      } else {
        const text = String(form.get("text") || "").trim();
        if (!text) return c.err("Write a message first");
        await engine.send_out(owner, cu, "text", text, null, "admin");
      }
    } else {
      const text = String((await c.body()).text || "").trim();
      if (!text) return c.err("Write a message first");
      await engine.send_out(owner, cu, "text", text, null, "admin");
    }
  } catch (e) { if (e instanceof channels.ChannelError) return c.err(e.message, 502); throw e; }
  const m = await db.one("SELECT * FROM messages WHERE customer_id=? ORDER BY id DESC LIMIT 1", [cid]);
  m.url = media_url_of(m);
  return { message: m };
}, { auth: "inbox" });

post("/api/inbox/broadcast", async (c) => {
  const owner = c.owner, d = await c.body();
  const text = String(d.text || "").trim();
  const ids = (d.ids || []).filter(isDigits).map(Number).slice(0, 500);
  if (!text || !ids.length) return c.err("Choose customers and write a message");
  let sent = 0, skipped = 0, failed = 0;
  const cutoff = db.now() - 86400;
  for (const cid of ids) {
    const cu = await get_cust(c, cid);
    const last_in = cu ? (await db.one("SELECT MAX(created_at) t FROM messages WHERE customer_id=? AND direction='in'", [cid])).t : null;
    if (!cu || !last_in || last_in < cutoff) { skipped++; continue; }
    try { await engine.send_out(owner, cu, "text", await engine.render_vars(text, cu, owner), null, "admin"); sent++; } catch { failed++; }
  }
  await db.log(owner, "info", "inbox", "Bulk message", `sent ${sent}, skipped ${skipped}, failed ${failed}`);
  return { sent, skipped, failed };
}, { auth: "inbox" });

post("/api/inbox/<int:cid>/retry/<int:mid>", async (c) => {
  const { cid, mid } = c.params;
  const cu = await get_cust(c, cid);
  const m = await db.one("SELECT * FROM messages WHERE id=? AND customer_id=? AND status='failed'", [mid, cid]);
  if (!cu || !m) return c.err("Message not found", 404);
  try { await engine.send_out(c.owner, cu, m.type, m.text || "", m.media_path, m.sender, m.media_mime); }
  catch (e) { if (e instanceof channels.ChannelError) return c.err(e.message, 502); throw e; }
  await db.run("DELETE FROM messages WHERE id=?", [mid]);
  return { ok: true };
}, { auth: "inbox" });

post("/api/inbox/<int:cid>/ai", async (c) => {
  const cid = c.params.cid;
  if (!(await get_cust(c, cid))) return c.err("Not found", 404);
  const on = (await c.body()).enabled ? 1 : 0;
  await db.run("UPDATE customers SET ai_enabled=?, human_until=0 WHERE id=?", [on, cid]);
  if (!on) await db.run("UPDATE jobs SET status='cancelled' WHERE customer_id=? AND status='pending'", [cid]);
  return { ok: true, ai_enabled: on };
}, { auth: "inbox" });

async function _wipe_conversation(owner, ids) {
  for (const cid of ids) {
    for (const m of await db.q("SELECT media_path FROM messages WHERE customer_id=? AND owner_id=? AND media_path IS NOT NULL", [cid, owner])) {
      const rel = m.media_path;
      // never delete a file that a product (or another chat) still uses
      const shared = (await db.one("SELECT 1 x FROM products WHERE owner_id=? AND images LIKE ?", [owner, "%" + rel + "%"]))
        || (await db.one("SELECT 1 x FROM messages WHERE media_path=? AND customer_id<>? LIMIT 1", [rel, cid]))
        || !rel.startsWith("m/");
      if (rel && !rel.startsWith("http") && !shared) { try { await storage.del(rel); } catch { /* ignore */ } }
    }
    await db.run("DELETE FROM messages WHERE customer_id=? AND owner_id=?", [cid, owner]);
    await db.run("DELETE FROM settings WHERE owner_id=? AND key IN (?,?)", [owner, `cards_${cid}`, `draft_${cid}`]); // the chat memory (cards sent, unfinished order) goes with the chat
    await db.run("UPDATE jobs SET status='cancelled' WHERE customer_id=? AND status='pending'", [cid]);
    await db.run("UPDATE customers SET last_preview='', last_msg_at=0, unread=0 WHERE id=? AND owner_id=?", [cid, owner]);
  }
}

del("/api/inbox/<int:cid>", async (c) => {
  if (!(await get_cust(c, c.params.cid))) return c.err("Not found", 404);
  await _wipe_conversation(c.owner, [c.params.cid]);
  return { ok: true };
}, { auth: "inbox" });

post("/api/inbox/bulk-delete", async (c) => {
  const owner = c.owner, d = await c.body();
  let ids;
  if (d.all) ids = (await db.q("SELECT id FROM customers WHERE owner_id=? AND last_preview<>''", [owner])).map((r) => r.id);
  else { ids = []; for (const i of d.ids || []) if (await db.one("SELECT id FROM customers WHERE id=? AND owner_id=?", [toInt(i, -1), owner])) ids.push(toInt(i)); }
  await _wipe_conversation(owner, ids);
  return { ok: true, deleted: ids.length };
}, { auth: "inbox" });

del("/api/messages/<int:mid>", async (c) => {
  const mid = c.params.mid;
  const m = await db.one("SELECT * FROM messages WHERE id=? AND owner_id=?", [mid, c.owner]);
  if (!m) return c.err("Not found", 404);
  await db.run("DELETE FROM messages WHERE id=?", [mid]);
  const last = await db.one("SELECT type,text,created_at FROM messages WHERE customer_id=? ORDER BY id DESC LIMIT 1", [m.customer_id]);
  if (last) await db.run("UPDATE customers SET last_preview=?, last_msg_at=? WHERE id=?", [engine.preview_of(last.type, last.text), last.created_at, m.customer_id]);
  else await db.run("UPDATE customers SET last_preview='', last_msg_at=0 WHERE id=?", [m.customer_id]);
  return { ok: true };
}, { auth: "inbox" });

get("/api/inbox/poll", async (c) => {
  const owner = c.owner;
  const r = await db.one("SELECT COALESCE(MAX(id),0) mid, (SELECT COALESCE(SUM(unread),0) FROM customers WHERE owner_id=?) unread FROM messages WHERE owner_id=?", [owner, owner]);
  const n = (await db.one("SELECT COUNT(*) n FROM notifications WHERE owner_id=? AND is_read=0", [owner])).n;
  return { last_message_id: r.mid, unread: r.unread, notifications: n };
}, { auth: "inbox" });

// ================================================================ customers / leads
async function cust_filter(c, owner, status = null) {
  const where = ["c.owner_id=?"], args = [owner];
  const st = status || c.args.get("status");
  if (st === "lead" || st === "customer") { where.push("c.status=?"); args.push(st); }
  if (c.args.get("platform")) { where.push("c.platform=?"); args.push(c.args.get("platform")); }
  const [s, e] = await date_range(c, owner);
  if (s !== null) { where.push("c.created_at>=?"); args.push(s); }
  if (e !== null) { where.push("c.created_at<?"); args.push(e); }
  const q = (c.args.get("q") || "").trim();
  if (q) {
    const L = like(q);
    where.push("(c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\' OR c.address LIKE ? ESCAPE '\\' OR c.tags LIKE ? ESCAPE '\\')");
    args.push(L, L, L, L, L);
  }
  if (c.args.get("followup") === "1") where.push("EXISTS (SELECT 1 FROM jobs j WHERE j.customer_id=c.id AND j.status='pending' AND j.kind IN ('idle','promised','revive'))");
  return [where.join(" AND "), args];
}

get("/api/customers", async (c) => {
  const owner = c.owner;
  const [w, a] = await cust_filter(c, owner);
  const [lim, off] = page_args(c, 25);
  const order = { old: "c.created_at ASC", name: "c.name COLLATE NOCASE ASC", active: "c.last_msg_at DESC" }[c.args.get("sort")] || "c.created_at DESC";
  const total = (await db.one(`SELECT COUNT(*) n FROM customers c WHERE ${w}`, a)).n;
  const rows = await db.q(`SELECT c.id,c.name,c.picture,c.platform,c.phone,c.email,c.address,c.status,c.source,c.tags,c.notes,c.ai_enabled,
      c.followup_count,c.created_at,c.last_msg_at,c.interest,
      (SELECT MIN(run_at) FROM jobs j WHERE j.customer_id=c.id AND j.status='pending' AND j.kind IN ('idle','promised','revive')) next_followup,
      (SELECT COUNT(*) FROM orders o WHERE o.customer_id=c.id) orders_count,
      (SELECT COALESCE(SUM(total),0) FROM orders o WHERE o.customer_id=c.id AND o.status NOT IN ('cancelled','returned')) orders_total
      FROM customers c WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`, [...a, lim, off]);
  const counts = await db.one("SELECT SUM(status='lead') leads, SUM(status='customer') customers, COUNT(*) total FROM customers WHERE owner_id=?", [owner]);
  return { items: rows, total, counts };
}, { auth: "leads" });

post("/api/customers", async (c) => {
  const owner = c.owner, d = await c.body();
  const name = String(d.name || "").trim();
  if (!name) return c.err("Name is required");
  const plat = String(d.platform || "manual").trim().toLowerCase();
  const ext = "manual-" + security.token(6), t = db.now();
  const cid = await db.run(`INSERT INTO customers(owner_id,platform,external_id,name,phone,email,address,status,tags,notes,source,created_at,updated_at,last_msg_at,ai_enabled)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,0)`,
    [owner, plat, ext, name, d.phone ?? "", d.email ?? "", d.address ?? "", d.status === "lead" || d.status === "customer" ? d.status : "lead", d.tags ?? "", d.notes ?? "", "manual", t, t]);
  const cu = await db.one("SELECT * FROM customers WHERE id=?", [cid]);
  await notify.emit(owner, "lead.created", engine.public_customer(cu));
  return { customer: cu };
}, { auth: "leads" });

put("/api/customers/<int:cid>", async (c) => {
  const cid = c.params.cid;
  if (!(await get_cust(c, cid))) return c.err("Not found", 404);
  const d = await c.body();
  const sets = [], args = [];
  for (const k of ["name", "phone", "email", "address", "tags", "notes", "status", "interest"]) {
    if (k in d) {
      if (k === "status" && d[k] !== "lead" && d[k] !== "customer") continue;
      sets.push(`${k}=?`); args.push(String(d[k]).slice(0, 500));
    }
  }
  if (sets.length) await db.run(`UPDATE customers SET ${sets.join(",")}, updated_at=? WHERE id=?`, [...args, db.now(), cid]);
  const cu = await get_cust(c, cid);
  await notify.emit(c.owner, "customer.updated", engine.public_customer(cu));
  return { customer: cu };
}, { auth: "leads" });

async function _delete_customers(owner, ids) {
  for (const cid of ids) {
    await _wipe_conversation(owner, [cid]);
    await db.run("UPDATE orders SET customer_id=NULL WHERE customer_id=?", [cid]);
    await db.run("DELETE FROM jobs WHERE customer_id=?", [cid]);
    await db.run("DELETE FROM customers WHERE id=? AND owner_id=?", [cid, owner]);
  }
}

del("/api/customers/<int:cid>", async (c) => {
  if (!(await get_cust(c, c.params.cid))) return c.err("Not found", 404);
  await _delete_customers(c.owner, [c.params.cid]);
  return { ok: true };
}, { auth: "leads" });

post("/api/customers/bulk-delete", async (c) => {
  const owner = c.owner, d = await c.body();
  let ids;
  if (d.all) {
    if (!d.confirm) return c.err("Confirmation required");
    const [w, a] = await cust_filter(c, owner);
    ids = (await db.q(`SELECT c.id FROM customers c WHERE ${w}`, a)).map((r) => r.id);
  } else { ids = []; for (const i of d.ids || []) if (await get_cust(c, toInt(i, -1))) ids.push(toInt(i)); }
  await _delete_customers(owner, ids);
  return { ok: true, deleted: ids.length };
}, { auth: "leads" });

get("/api/customers/export.csv", async (c) => {
  const owner = c.owner;
  const [w, a] = await cust_filter(c, owner);
  const rows = await db.q(`SELECT c.* FROM customers c WHERE ${w} ORDER BY c.created_at DESC`, a);
  const tz = await engine.tz_of(owner);
  const f = (t) => (t ? fmt(t, tz, "%Y-%m-%d %H:%M") : "");
  return csv_response(
    rows.map((r) => [r.name, r.phone, r.email, r.address, r.platform, r.status, r.source, r.tags, r.notes, r.followup_count, f(r.created_at)]),
    ["Name", "Phone", "Email", "Address", "Platform", "Status", "Source", "Tags", "Notes", "Follow-ups sent", "Created"],
    `socialloop-${c.args.get("status") || "customers"}-${new Date().toISOString().slice(0, 10)}.csv`);
}, { auth: "leads" });

post("/api/customers/import", async (c) => {
  const owner = c.owner;
  const [rows, e] = await read_csv_upload(c);
  if (e) return c.err(e);
  let added = 0, skipped = 0;
  const t = db.now();
  for (const raw of rows) {
    const r = norm_row(raw);
    const name = pick(r, "name", "full_name", "customer", "customer_name");
    const phone = pick(r, "phone", "mobile", "phone_number", "contact", "number");
    if (!(name || phone)) { skipped++; continue; }
    if (phone && await db.one("SELECT id FROM customers WHERE owner_id=? AND phone=?", [owner, phone])) { skipped++; continue; }
    const plat = (pick(r, "platform", "source", "channel") || "csv").toLowerCase().slice(0, 20);
    const st = pick(r, "status").toLowerCase();
    await db.run(`INSERT INTO customers(owner_id,platform,external_id,name,phone,email,address,status,tags,notes,source,created_at,updated_at,last_msg_at,ai_enabled)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,0)`,
      [owner, plat, "csv-" + security.token(6), name || phone, phone, pick(r, "email"), pick(r, "address"), st === "customer" ? "customer" : "lead", pick(r, "tags", "tag"), pick(r, "notes", "note"), "csv", t, t]);
    added++;
  }
  return { ok: true, added, skipped };
}, { auth: "leads" });

get("/api/followups", async (c) => ({
  items: await db.q(`SELECT j.id job_id, j.kind, j.run_at, c.id, c.name, c.picture, c.platform, c.followup_count
      FROM jobs j JOIN customers c ON c.id=j.customer_id
      WHERE j.owner_id=? AND j.status='pending' AND j.kind IN ('idle','promised','post_order','revive') ORDER BY j.run_at LIMIT 300`, [c.owner]),
}), { auth: "leads" });

post("/api/inbox/<int:cid>/followup", async (c) => {
  const cid = c.params.cid;
  const cu = await get_cust(c, cid);
  if (!cu) return c.err("Conversation not found", 404);
  const off = (await c.body()).off ? 1 : 0;
  await db.run("UPDATE customers SET followup_off=? WHERE id=?", [off, cid]);
  if (!off && cu.fu_stage === "stopped") await db.run("UPDATE customers SET fu_stage='revive', fu_reason='', revive_count=0 WHERE id=?", [cid]);
  if (off) await db.run("UPDATE jobs SET status='cancelled' WHERE customer_id=? AND status='pending' AND kind IN ('idle','promised','post_order','revive')", [cid]);
  return { ok: true, followup_off: off };
}, { auth: "inbox" });

function _aud(d) {
  const a = d.audience || {};
  const f = (v) => { const n = parseFloat(v || 0); return Number.isNaN(n) ? 0 : Math.max(n, 0); };
  return { kind: ["all", "buyers", "leads"].includes(a.kind) ? a.kind : "all", platform: a.platform || "", min_days: f(a.min_days), max_days: f(a.max_days),
    product: String(a.product || "").slice(0, 80), from_date: String(a.from_date || "").slice(0, 10), to_date: String(a.to_date || "").slice(0, 10) };
}

post("/api/campaigns/preview", async (c) => {
  const rows = await engine.campaign_audience(c.owner, _aud(await c.body()));
  const now = db.now();
  const w = (r) => ((r.last_customer_msg_at || 0) > now - 86000 ? "24h" : (r.last_customer_msg_at || 0) > now - 6.9 * 86400 ? "7d" : "old");
  return {
    count: rows.length,
    in24h: rows.filter((r) => (r.last_customer_msg_at || 0) > now - 86000).length,
    in7d: rows.filter((r) => now - 86000 >= (r.last_customer_msg_at || 0) && (r.last_customer_msg_at || 0) > now - 6.9 * 86400).length,
    sample: rows.slice(0, 6).map((r) => r.name),
    customers: rows.slice(0, 400).map((r) => ({ id: r.id, name: r.name, platform: r.platform, w: w(r), interest: r.interest || "" })),
  };
}, { auth: "leads" });

post("/api/campaigns", async (c) => {
  const owner = c.owner, d = await c.body();
  if (!(await security.plan_info(owner)).is_paid) return c.err("Sending to many customers needs a paid plan", 402);
  const text = String(d.text || "").trim();
  if ([...text].length < 3) return c.err("Write the message first");
  const ids = (d.ids || []).filter(isDigits).map(Number);
  const [cid, n] = await engine.start_campaign(owner, text.slice(0, 1500), d.mode === "ai" ? "ai" : "fixed", _aud(d), ids.length ? ids : null);
  if (!n) { await db.run("UPDATE campaigns SET status='done' WHERE id=?", [cid]); return c.err("No customers match this audience"); }
  return { ok: true, id: cid, total: n };
}, { auth: "leads" });

get("/api/campaigns", async (c) => {
  const rows = await db.q("SELECT * FROM campaigns WHERE owner_id=? ORDER BY id DESC LIMIT 8", [c.owner]);
  for (const r of rows) r.audience = db.jl(r.audience, {});
  return { items: rows };
}, { auth: "leads" });

del("/api/campaigns/<int:cid>", async (c) => {
  await db.run("DELETE FROM campaigns WHERE id=? AND owner_id=?", [c.params.cid, c.owner]);
  return { ok: true };
}, { auth: "leads" });

del("/api/followups/<int:jid>", async (c) => {
  await db.run("UPDATE jobs SET status='cancelled' WHERE id=? AND owner_id=?", [c.params.jid, c.owner]);
  return { ok: true };
}, { auth: "leads" });

// ================================================================ orders
const ORDER_STATUSES = ["pending", "confirmed", "on_hold", "hold_followup", "cancel_request", "processing", "shipped", "delivered", "completed", "cancelled", "returned"];

async function order_filter(c, owner) {
  const where = ["o.owner_id=?"], args = [owner];
  const st = c.args.get("status");
  if (ORDER_STATUSES.includes(st)) { where.push("o.status=?"); args.push(st); }
  if (c.args.get("source")) { where.push("o.source=?"); args.push(c.args.get("source")); }
  const [s, e] = await date_range(c, owner);
  if (s !== null) { where.push("o.created_at>=?"); args.push(s); }
  if (e !== null) { where.push("o.created_at<?"); args.push(e); }
  const q = (c.args.get("q") || "").trim();
  if (q) {
    const L = like(q);
    where.push("(o.order_no LIKE ? ESCAPE '\\' OR o.name LIKE ? ESCAPE '\\' OR o.phone LIKE ? ESCAPE '\\' OR o.address LIKE ? ESCAPE '\\')");
    args.push(L, L, L, L);
  }
  return [where.join(" AND "), args];
}
const _order_out = (o) => { o.items = db.jl(o.items, []) || []; return o; };

get("/api/orders", async (c) => {
  const owner = c.owner;
  const [w, a] = await order_filter(c, owner);
  const [lim, off] = page_args(c, 25);
  const rows = (await db.q(`SELECT o.*, (SELECT picture FROM customers WHERE id=o.customer_id) picture,
      (SELECT platform FROM customers WHERE id=o.customer_id) platform
      FROM orders o WHERE ${w} ORDER BY o.id DESC LIMIT ? OFFSET ?`, [...a, lim, off])).map(_order_out);
  const total = await db.one(`SELECT COUNT(*) n, COALESCE(SUM(total),0) amount, COALESCE(SUM(delivery_charge),0) delivery FROM orders o WHERE ${w}`, a);
  const counts = {};
  for (const r of await db.q("SELECT status, COUNT(*) n FROM orders WHERE owner_id=? GROUP BY status", [owner])) counts[r.status] = r.n;
  return { items: rows, total: total.n, amount: total.amount, delivery: total.delivery, goods: pyround(total.amount - total.delivery, 2), counts, statuses: ORDER_STATUSES };
}, { auth: "orders" });

post("/api/orders", async (c) => {
  const owner = c.owner, d = await c.body();
  if (!truthy(d.items)) return c.err("Add at least one item");
  const cu = d.customer_id ? await get_cust(c, toInt(d.customer_id, -1)) : null;
  const o = await engine.create_order(owner, cu, d, "manual");
  return { order: _order_out(await db.one("SELECT * FROM orders WHERE id=?", [o.id])) };
}, { auth: "orders" });

put("/api/orders/<int:oid>", async (c) => {
  const owner = c.owner, oid = c.params.oid, d = await c.body();
  const o = await db.one("SELECT * FROM orders WHERE id=? AND owner_id=?", [oid, owner]);
  if (!o) return c.err("Not found", 404);
  const sets = [], args = [];
  for (const k of ["name", "phone", "address", "note", "payment_status"]) if (k in d) { sets.push(`${k}=?`); args.push(String(d[k]).slice(0, 500)); }
  if (ORDER_STATUSES.includes(d.status)) { sets.push("status=?"); args.push(d.status); }
  if ("items" in d || "delivery_charge" in d || "discount" in d) {
    const items = "items" in d ? d.items : db.jl(o.items, []);
    const clean = []; let sub = 0.0;
    for (const it of items || []) {
      const q = Math.max(Math.trunc(Number(it.qty || 1)) || 1, 1), p = Number(it.price || 0) || 0;
      clean.push({ name: it.name || it.product || "", variant: it.variant || "", qty: q, price: p });
      sub += q * p;
    }
    const dc = Number(("delivery_charge" in d ? d.delivery_charge : o.delivery_charge) || 0) || 0;
    const ds = Number(("discount" in d ? d.discount : o.discount) || 0) || 0;
    sets.push("items=?", "subtotal=?", "delivery_charge=?", "discount=?", "total=?");
    args.push(db.jd(clean), sub, dc, ds, sub + dc - ds);
  }
  if (sets.length) await db.run(`UPDATE orders SET ${sets.join(",")}, updated_at=? WHERE id=?`, [...args, db.now(), oid]);
  const nw = _order_out(await db.one("SELECT * FROM orders WHERE id=?", [oid]));
  if (nw.status !== o.status) {
    try { await engine.schedule_post_order(owner, await db.one("SELECT * FROM orders WHERE id=?", [oid])); }
    catch (e) { await db.log(owner, "warn", "followup", "Could not schedule after-purchase follow-up", e && e.message || e); }
    await notify.emit(owner, "order.updated", nw);
  }
  return { order: nw };
}, { auth: "orders" });

del("/api/orders/<int:oid>", async (c) => {
  await db.run("DELETE FROM orders WHERE id=? AND owner_id=?", [c.params.oid, c.owner]);
  return { ok: true };
}, { auth: "orders" });

post("/api/orders/bulk", async (c) => {
  const owner = c.owner, d = await c.body();
  let ids;
  if (d.all) {
    if (!d.confirm) return c.err("Confirmation required");
    const [w, a] = await order_filter(c, owner);
    ids = (await db.q(`SELECT o.id FROM orders o WHERE ${w}`, a)).map((r) => r.id);
  } else ids = (d.ids || []).map((i) => toInt(i, -1));
  const ok = [];
  for (const i of ids) if (await db.one("SELECT id FROM orders WHERE id=? AND owner_id=?", [i, owner])) ok.push(i);
  if (d.action === "delete") { for (const i of ok) await db.run("DELETE FROM orders WHERE id=?", [i]); }
  else if (d.action === "status" && ORDER_STATUSES.includes(d.status)) {
    for (const i of ok) {
      await db.run("UPDATE orders SET status=?, updated_at=? WHERE id=?", [d.status, db.now(), i]);
      try { await engine.schedule_post_order(owner, await db.one("SELECT * FROM orders WHERE id=?", [i])); } catch { /* ignore */ }
      await notify.emit(owner, "order.updated", _order_out(await db.one("SELECT * FROM orders WHERE id=?", [i])));
    }
  } else return c.err("Unknown action");
  return { ok: true, count: ok.length };
}, { auth: "orders" });

get("/api/orders/export.csv", async (c) => {
  const owner = c.owner;
  const [w, a] = await order_filter(c, owner);
  const rows = await db.q(`SELECT o.* FROM orders o WHERE ${w} ORDER BY o.id DESC`, a);
  const tz = await engine.tz_of(owner);
  return csv_response(
    rows.map((o) => [o.order_no, o.name, o.phone, o.address,
      (db.jl(o.items, []) || []).map((i) => `${i.name} ${i.variant || ""} x${i.qty}`.replace(/  /g, " ")).join("; "),
      o.subtotal, o.delivery_charge, o.discount, o.total, o.status, o.payment_status, o.source, fmt(o.created_at, tz, "%Y-%m-%d %H:%M")]),
    ["Order", "Name", "Phone", "Address", "Items", "Subtotal", "Delivery", "Discount", "Total", "Status", "Payment", "Source", "Created"],
    `socialloop-orders-${new Date().toISOString().slice(0, 10)}.csv`);
}, { auth: "orders" });

// ================================================================ products
function _product_out(p) {
  p.images = db.jl(p.images, []) || [];
  p.image_urls = p.images.map((i) => (i.startsWith("http") ? i : "/media/" + i));
  p.variants = db.jl(p.variants, []) || [];
  return p;
}

get("/api/products", async (c) => {
  const owner = c.owner, where = ["owner_id=?"], args = [owner];
  const q = (c.args.get("q") || "").trim();
  if (q) { const L = like(q); where.push("(name LIKE ? ESCAPE '\\' OR sku LIKE ? ESCAPE '\\' OR brand LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')"); args.push(L, L, L, L); }
  if (c.args.get("category")) { where.push("category=?"); args.push(c.args.get("category")); }
  const w = where.join(" AND "), [lim, off] = page_args(c, 24);
  const total = (await db.one(`SELECT COUNT(*) n FROM products WHERE ${w}`, args)).n;
  const rows = (await db.q(`SELECT * FROM products WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...args, lim, off])).map(_product_out);
  const cats = (await db.q("SELECT DISTINCT category FROM products WHERE owner_id=? AND category<>'' ORDER BY category", [owner])).map((r) => r.category);
  return { items: rows, total, categories: cats };
}, { auth: "products" });

const S = (v, n) => String(v ?? "").trim().slice(0, n);
export function _product_fields(d) {
  const variants = [];
  for (const v of d.variants || []) variants.push({ color: String(v.color || "").trim(), size: String(v.size || "").trim(), stock: Math.trunc(num(v.stock)),
    price: v.price !== null && v.price !== undefined && v.price !== "" ? num(v.price) : null });
  const imgs = (d.images || []).filter(Boolean).map(String).slice(0, 8);
  let stock = Math.trunc(num(d.stock));
  if (variants.length && !truthy(d.stock)) stock = variants.reduce((a, v) => a + v.stock, 0);
  return { name: S(d.name, 200), description: S(d.description, 4000), price: num(d.price), compare_price: num(d.compare_price), min_price: num(d.min_price), stock,
    brand: S(d.brand, 100), sku: S(d.sku, 80), category: S(d.category, 100), delivery_charge: num(d.delivery_charge), tags: S(d.tags, 300),
    images: db.jd(imgs), variants: db.jd(variants), discount_policy: S(d.discount_policy, 500), active: [false, 0, "0"].includes(d.active) ? 0 : 1 };
}

post("/api/products", async (c) => {
  const f = _product_fields(await c.body());
  if (!f.name) return c.err("Product name is required");
  const cols = Object.keys(f);
  const pid = await db.run(`INSERT INTO products(owner_id,${cols.join(",")},created_at) VALUES(?,${cols.map(() => "?").join(",")},?)`, [c.owner, ...Object.values(f), db.now()]);
  return { product: _product_out(await db.one("SELECT * FROM products WHERE id=?", [pid])) };
}, { auth: "products" });

put("/api/products/<int:pid>", async (c) => {
  const pid = c.params.pid;
  if (!(await db.one("SELECT id FROM products WHERE id=? AND owner_id=?", [pid, c.owner]))) return c.err("Not found", 404);
  const f = _product_fields(await c.body());
  if (!f.name) return c.err("Product name is required");
  await db.run(`UPDATE products SET ${Object.keys(f).map((k) => k + "=?").join(",")} WHERE id=?`, [...Object.values(f), pid]);
  return { product: _product_out(await db.one("SELECT * FROM products WHERE id=?", [pid])) };
}, { auth: "products" });

del("/api/products/<int:pid>", async (c) => {
  await db.run("DELETE FROM products WHERE id=? AND owner_id=?", [c.params.pid, c.owner]);
  return { ok: true };
}, { auth: "products" });

post("/api/products/bulk-delete", async (c) => {
  const owner = c.owner, d = await c.body();
  if (d.all) { if (!d.confirm) return c.err("Confirmation required"); await db.run("DELETE FROM products WHERE owner_id=?", [owner]); }
  else for (const i of d.ids || []) await db.run("DELETE FROM products WHERE id=? AND owner_id=?", [toInt(i, -1), owner]);
  return { ok: true };
}, { auth: "products" });

post("/api/upload", async (c) => {
  const f = (await c.form()).get("file");
  if (!f || typeof f === "string" || !(f.type || "").startsWith("image/")) return c.err("Please choose an image file");
  const rel = await channels.save_media(c.owner, new Uint8Array(await f.arrayBuffer()), f.type);
  return { path: rel, url: "/media/" + rel };
}, { auth: true });

function _parse_variants(r) {
  const out = [];
  const raw = pick(r, "variants", "variant");
  if (raw) {
    for (let part of raw.split(/[;|\n]+/)) {
      part = part.trim();
      if (!part) continue;
      const i = part.indexOf(":");
      const label = i < 0 ? part : part.slice(0, i), stock = i < 0 ? "" : part.slice(i + 1);
      const bits = label.split(/[/,-]/).map((b) => b.trim()).filter(Boolean);
      out.push({ color: bits[0] || "", size: bits[1] || "", stock: Math.trunc(num(stock)), price: null });
    }
    return out;
  }
  const colors = pick(r, "colors", "color", "colour").split(/[,;|/]/).map((x) => x.trim()).filter(Boolean);
  const sizes = pick(r, "sizes", "size").split(/[,;|/]/).map((x) => x.trim()).filter(Boolean);
  for (const cl of colors.length ? colors : [""]) for (const sz of sizes.length ? sizes : [""]) if (cl || sz) out.push({ color: cl, size: sz, stock: 0, price: null });
  return out;
}

async function _import_products(owner, rows) {
  let added = 0, updated = 0;
  for (const raw of rows) {
    const r = norm_row(raw);
    const name = pick(r, "name", "title", "product", "product_name");
    if (!name) continue;
    const imgs = pick(r, "image", "images", "image_url", "photo", "picture").split(/[\s,|;]+/).filter((i) => i.startsWith("http")).slice(0, 8);
    const f = _product_fields({
      name, description: pick(r, "description", "details", "about"), price: pick(r, "price", "sale_price", "selling_price"),
      compare_price: pick(r, "compare_price", "old_price", "regular_price", "mrp"), min_price: pick(r, "min_price", "lowest_price", "floor_price"), stock: pick(r, "stock", "quantity", "qty", "inventory"),
      brand: pick(r, "brand"), sku: pick(r, "sku", "code"), category: pick(r, "category", "type"),
      delivery_charge: pick(r, "delivery_charge", "delivery", "shipping"), tags: pick(r, "tags", "tag"),
      discount_policy: pick(r, "discount_policy", "discount"), images: imgs, variants: _parse_variants(r) });
    const ex = await db.one("SELECT id FROM products WHERE owner_id=? AND (LOWER(name)=LOWER(?) OR (sku<>'' AND sku=?))", [owner, name, f.sku]);
    if (ex) {
      const keys = Object.keys(f).filter((k) => k !== "images" || imgs.length);
      await db.run(`UPDATE products SET ${keys.map((k) => k + "=?").join(",")} WHERE id=?`, [...keys.map((k) => f[k]), ex.id]);
      updated++;
    } else {
      const cols = Object.keys(f);
      await db.run(`INSERT INTO products(owner_id,${cols.join(",")},created_at) VALUES(?,${cols.map(() => "?").join(",")},?)`, [owner, ...Object.values(f), db.now()]);
      added++;
    }
  }
  return [added, updated];
}

post("/api/products/import", async (c) => {
  const owner = c.owner, d = await c.body();
  let rows;
  if (d.url) {
    let url = String(d.url).trim();
    const m = /\/spreadsheets\/d\/([\w-]+)/.exec(url);
    if (m) {
      const g = /[#&?]gid=(\d+)/.exec(url);
      url = `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv` + (g ? `&gid=${g[1]}` : "");
    }
    if (!safe_public_url(url)) return c.err("This URL is not allowed");
    try {
      const r = await fetchT(url, {}, 30);
      if (r.status >= 300 || (r.headers.get("content-type") || "").includes("text/html"))
        return c.err("Could not read the sheet. Share it as 'Anyone with the link can view' and try again.");
      rows = parse_csv(new TextDecoder("utf-8").decode(new Uint8Array(await r.arrayBuffer())));
    } catch (e) { return c.err("Could not download: " + String(e && e.message || e).slice(0, 120)); }
  } else {
    const [rs, e] = await read_csv_upload(c);
    if (e) return c.err(e);
    rows = rs;
  }
  const [a, u] = await _import_products(owner, rows);
  return { ok: true, added: a, updated: u };
}, { auth: "products" });

get("/api/products/export.csv", async (c) => {
  const rows = await db.q("SELECT * FROM products WHERE owner_id=? ORDER BY id", [c.owner]);
  const out = rows.map((p) => {
    const v = db.jl(p.variants, []) || [];
    return [p.name, p.description, p.price, p.compare_price, p.stock, p.brand, p.sku, p.category, p.delivery_charge, p.tags,
      (db.jl(p.images, []) || []).join(" "), v.map((x) => `${x.color || ""}/${x.size || ""}:${x.stock || 0}`).join("; "), p.discount_policy];
  });
  return csv_response(out, ["name", "description", "price", "compare_price", "stock", "brand", "sku", "category", "delivery_charge", "tags", "image", "variants", "discount"],
    `socialloop-products-${new Date().toISOString().slice(0, 10)}.csv`);
}, { auth: "products" });

// ================================================================ FAQ
get("/api/faqs", async (c) => ({ items: await db.q("SELECT * FROM faqs WHERE owner_id=? ORDER BY id DESC", [c.owner]) }), { auth: "business" });

post("/api/faqs", async (c) => {
  const d = await c.body();
  if (!String(d.q || "").trim() || !String(d.a || "").trim()) return c.err("Question and answer are both required");
  const fid = await db.run("INSERT INTO faqs(owner_id,q,a,created_at) VALUES(?,?,?,?)", [c.owner, String(d.q).trim().slice(0, 500), String(d.a).trim().slice(0, 2000), db.now()]);
  return { item: await db.one("SELECT * FROM faqs WHERE id=?", [fid]) };
}, { auth: "business" });

put("/api/faqs/<int:fid>", async (c) => {
  const d = await c.body();
  await db.run("UPDATE faqs SET q=?, a=? WHERE id=? AND owner_id=?", [String(d.q || "").trim().slice(0, 500), String(d.a || "").trim().slice(0, 2000), c.params.fid, c.owner]);
  return { ok: true };
}, { auth: "business" });

del("/api/faqs/<int:fid>", async (c) => { await db.run("DELETE FROM faqs WHERE id=? AND owner_id=?", [c.params.fid, c.owner]); return { ok: true }; }, { auth: "business" });
post("/api/faqs/bulk-delete", async (c) => { await db.run("DELETE FROM faqs WHERE owner_id=?", [c.owner]); return { ok: true }; }, { auth: "business" });

// ================================================================ comments
get("/api/comments", async (c) => {
  const owner = c.owner, where = ["cm.owner_id=?"], args = [owner];
  for (const k of ["platform", "status"]) if (c.args.get(k)) { where.push(`cm.${k}=?`); args.push(c.args.get(k)); }
  const [s, e] = await date_range(c, owner);
  if (s !== null) { where.push("cm.created_at>=?"); args.push(s); }
  if (e !== null) { where.push("cm.created_at<?"); args.push(e); }
  const q = (c.args.get("q") || "").trim();
  if (q) { where.push("(cm.text LIKE ? ESCAPE '\\' OR cm.from_name LIKE ? ESCAPE '\\')"); args.push(like(q), like(q)); }
  const w = where.join(" AND "), [lim, off] = page_args(c, 30);
  const total = (await db.one(`SELECT COUNT(*) n FROM comments cm WHERE ${w}`, args)).n;
  const rows = await db.q(`SELECT cm.*, (SELECT name FROM connections WHERE id=cm.conn_id) conn_name FROM comments cm WHERE ${w} ORDER BY cm.id DESC LIMIT ? OFFSET ?`, [...args, lim, off]);
  const stats = await db.one("SELECT COUNT(*) n, SUM(status='hidden') hidden, SUM(status='deleted') deleted, SUM(dm_sent=1) dms, SUM(reply_text<>'') replies FROM comments WHERE owner_id=?", [owner]);
  return { items: rows, total, stats };
}, { auth: "comments" });

get("/api/comments/posts", async (c) => {
  const out = [], errors = [];
  for (const cn of await db.q("SELECT * FROM connections WHERE owner_id=? AND status='active' AND platform IN ('facebook','instagram')", [c.owner])) {
    try {
      const tok = await channels.conn_token(cn);
      if (cn.platform === "facebook") {
        const j = await channels.graph("GET", `${cn.external_id}/posts`, tok, { fields: "id,message,created_time,full_picture,permalink_url", limit: 25 });
        for (const p of j.data || []) out.push({ conn_id: cn.id, conn: cn.name, platform: "facebook", id: p.id, text: (p.message || "").slice(0, 140), time: p.created_time, image: p.full_picture, link: p.permalink_url });
      } else {
        const j = await channels.graph("GET", `${cn.external_id}/media`, tok, { fields: "id,caption,media_url,thumbnail_url,timestamp,permalink", limit: 25 });
        for (const p of j.data || []) out.push({ conn_id: cn.id, conn: cn.name, platform: "instagram", id: p.id, text: (p.caption || "").slice(0, 140), time: p.timestamp, image: p.thumbnail_url || p.media_url, link: p.permalink });
      }
    } catch (e) { errors.push(`${cn.name}: ${String(e && e.message || e).slice(0, 160)}`); }
  }
  return { items: out, errors };
}, { auth: "comments" });

post("/api/comments/<int:cid>/action", async (c) => {
  const cid = c.params.cid, d = await c.body();
  const cm = await db.one("SELECT * FROM comments WHERE id=? AND owner_id=?", [cid, c.owner]);
  const conn = cm ? await db.one("SELECT * FROM connections WHERE id=?", [cm.conn_id]) : null;
  if (!cm || !conn) return c.err("Comment or account not found", 404);
  try {
    const a = d.action;
    if (a === "hide") { await channels.comment_hide(conn, cm.ext_id); await db.run("UPDATE comments SET status='hidden', action='hide' WHERE id=?", [cid]); }
    else if (a === "delete") { await channels.comment_delete(conn, cm.ext_id); await db.run("UPDATE comments SET status='deleted', action='delete' WHERE id=?", [cid]); }
    else if (a === "reply") {
      const text = String(d.text || "").trim();
      if (!text) return c.err("Write a reply first");
      await channels.comment_reply(conn, cm.ext_id, text);
      await db.run("UPDATE comments SET reply_text=? WHERE id=?", [text, cid]);
    } else return c.err("Unknown action");
  } catch (e) { if (e instanceof channels.ChannelError) return c.err(e.message, 502); throw e; }
  return { ok: true };
}, { auth: "comments" });

del("/api/comments/<int:cid>", async (c) => { await db.run("DELETE FROM comments WHERE id=? AND owner_id=?", [c.params.cid, c.owner]); return { ok: true }; }, { auth: "comments" });

post("/api/comments/bulk-delete", async (c) => {
  const d = await c.body();
  if (d.all) await db.run("DELETE FROM comments WHERE owner_id=?", [c.owner]);
  else for (const i of d.ids || []) await db.run("DELETE FROM comments WHERE id=? AND owner_id=?", [toInt(i, -1), c.owner]);
  return { ok: true };
}, { auth: "comments" });

// ================================================================ notifications (bell)
get("/api/notifications", async (c) => {
  const owner = c.owner;
  return {
    items: await db.q("SELECT * FROM notifications WHERE owner_id=? ORDER BY id DESC LIMIT 60", [owner]),
    unread: (await db.one("SELECT COUNT(*) n FROM notifications WHERE owner_id=? AND is_read=0", [owner])).n,
    announcements: await db.q("SELECT * FROM announcements WHERE active=1 ORDER BY id DESC LIMIT 10"),
  };
}, { auth: true });

post("/api/notifications/read", async (c) => {
  const d = await c.body();
  if (truthy(d.ids)) for (const i of d.ids) await db.run("UPDATE notifications SET is_read=1 WHERE id=? AND owner_id=?", [toInt(i, -1), c.owner]);
  else await db.run("UPDATE notifications SET is_read=1 WHERE owner_id=?", [c.owner]);
  return { ok: true };
}, { auth: true });

del("/api/notifications", async (c) => { await db.run("DELETE FROM notifications WHERE owner_id=?", [c.owner]); return { ok: true }; }, { auth: true });

// ================================================================ activity & health
get("/api/activity", async (c) => {
  const owner = c.owner, where = ["owner_id=?"], args = [owner];
  if (c.args.get("level")) { where.push("level=?"); args.push(c.args.get("level")); }
  const q = (c.args.get("q") || "").trim();
  if (q) { where.push("(title LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\')"); args.push(like(q), like(q), like(q)); }
  const w = where.join(" AND "), [lim, off] = page_args(c, 40);
  const total = (await db.one(`SELECT COUNT(*) n FROM activity WHERE ${w}`, args)).n;
  const rows = await db.q(`SELECT * FROM activity WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...args, lim, off]);
  const last24 = await db.one("SELECT SUM(level='error') errors, SUM(level='warn') warnings FROM activity WHERE owner_id=? AND created_at>?", [owner, db.now() - 86400]);
  return { items: rows, total, last24 };
}, { auth: "activity" });

del("/api/activity/<int:aid>", async (c) => { await db.run("DELETE FROM activity WHERE id=? AND owner_id=?", [c.params.aid, c.owner]); return { ok: true }; }, { auth: "activity" });
del("/api/activity", async (c) => { await db.run("DELETE FROM activity WHERE owner_id=?", [c.owner]); return { ok: true }; }, { auth: "activity" });

get("/api/health", async (c) => {
  const owner = c.owner;
  const hb = (((await db.get_setting(0, "heartbeat", {})) || {}).t) || 0;
  const conns = await db.q("SELECT id,platform,name,picture,status,last_event_at,last_error FROM connections WHERE owner_id=?", [owner]);
  const ai_c = await db.one("SELECT provider,model FROM ai_connections WHERE owner_id=? AND is_active=1", [owner]);
  const pi = await security.plan_info(owner);
  const jobs = await db.one("SELECT SUM(status='pending') pending, SUM(status='failed') failed FROM jobs WHERE owner_id=?", [owner]);
  const failed = (await db.one("SELECT COUNT(*) n FROM messages WHERE owner_id=? AND status='failed' AND created_at>?", [owner, db.now() - 86400])).n;
  const pub = (await channels.public_base()) || c.url.origin;
  // the cron trigger beats once a minute, so "alive" = beat within the last 150 s
  return { worker_ok: db.now() - hb < 150, worker_seen: hb, connections: conns, ai: ai_c, plan_paid: pi.is_paid, key_mode: pi.key_mode,
    jobs, failed_messages: failed, public_url: pub, public_https: pub.startsWith("https://"), ffmpeg: false };
}, { auth: "activity" });
