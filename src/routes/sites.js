// Website connect: tracking script, visitor / form-lead capture, website orders, site management.  Port of app/routes_sites.py
import { get, post, put, del, route } from "../lib/http.js";
import * as db from "../lib/db.js";
import * as security from "../lib/security.js";
import * as channels from "../channels.js";
import * as engine from "../engine.js";
import { SCRIPT } from "../lib/tracker.js";

const _host = (u) => { let h = ""; try { h = new URL(u.includes("//") ? u : "//" + u, "http://x").hostname.toLowerCase(); } catch { h = ""; } return h.startsWith("www.") ? h.slice(4) : h; };
const clip = (s, n = 300) => String(s ?? "").trim().slice(0, n);
const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);

export function clean_domains(raw) {
  if (typeof raw === "string") raw = raw.split(/[,\s]+/);
  const out = [];
  for (const d of raw || []) { const h = _host(String(d).trim()); if (h && !out.includes(h)) out.push(h); }
  return out.slice(0, 20);
}
function origin_ok(site, origin) {
  const doms = db.jl(site.domains, []) || [];
  if (!doms.length) return true;
  const h = _host(origin || "");
  return !!h && doms.some((d) => h === d || h.endsWith("." + d));
}
const cors = (origin = "*") => ({ "access-control-allow-origin": origin || "*", vary: "Origin", "access-control-allow-headers": "Content-Type", "access-control-allow-methods": "POST, OPTIONS" });
const site_by_token = (t) => db.one("SELECT * FROM sites WHERE token=? AND active=1", [t]);
const _device = (ua) => (["mobile", "android", "iphone"].some((k) => (ua || "").toLowerCase().includes(k)) ? "mobile" : "desktop");
const base_of = async (c) => (await channels.public_base()) || c.url.origin;

get("/sl/<token>.js", async (c) => {
  const site = await site_by_token(c.params.token);
  const base = await base_of(c);
  const js = site ? SCRIPT.replace("__URL__", `${base}/hook/site/${c.params.token}/e`) : "/* Social Loop: unknown or disabled site */";
  return new Response(js, { headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" } });
});

const _link_visitor = (owner, visitor, cid) => db.run("UPDATE site_events SET customer_id=? WHERE owner_id=? AND visitor=? AND (customer_id IS NULL OR customer_id=0)", [cid, owner, visitor]);

async function _website_customer(owner, visitor, f) {
  const [cust] = await engine.upsert_customer(owner, null, "website", "v-" + visitor.slice(0, 40), null, null, "website");
  const sets = [], args = [];
  for (const col of ["phone", "email", "address"]) if (f[col]) { sets.push(`${col}=?`); args.push(clip(f[col], 200)); }
  if (f.name && (!cust.name || cust.name.startsWith("Customer "))) { sets.push("name=?"); args.push(clip(f.name, 80)); }
  const tags = (cust.tags || "").split(",").filter((t) => t && t !== "visitor");
  const has_order = await db.one("SELECT 1 x FROM orders WHERE customer_id=?", [cust.id]);
  if (!has_order && !tags.includes("form-filled")) { tags.push("form-filled"); sets.push("tags=?"); args.push(tags.join(",")); }
  sets.push("updated_at=?"); args.push(db.now());
  await db.run(`UPDATE customers SET ${sets.join(",")} WHERE id=?`, [...args, cust.id]);
  return db.one("SELECT * FROM customers WHERE id=?", [cust.id]);
}

const EV = "INSERT INTO site_events(owner_id,site_id,visitor,customer_id,type,url,ref,title,device,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)";

route(["POST", "OPTIONS"], "/hook/site/<token>/e", async (c) => {
  const origin = c.headers.get("origin") || "";
  if (c.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  const site = await site_by_token(c.params.token);
  if (!site) return c.json({ error: "unknown site" }, 404, cors(origin));
  if (origin && !origin_ok(site, origin)) return c.json({ error: "domain not allowed" }, 403, cors(origin));
  if (!security.rate_limit("se:" + c.ip + c.params.token, 120, 60)) return c.json({ error: "slow down" }, 429, cors(origin));
  let d = {};
  try { d = JSON.parse((await c.text()) || "{}"); } catch { d = {}; }
  if (!isObj(d)) d = {};
  const owner = site.owner_id;
  const visitor = String(d.v || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  if (!visitor) return c.json({ ok: false }, 400, cors(origin));
  const t = d.t, dev = _device(c.headers.get("user-agent"));
  if (t === "lead" && isObj(d.f)) {
    const f = {};
    for (const [k, v] of Object.entries(d.f)) if (["name", "phone", "email", "address"].includes(k)) f[k] = clip(v, 200);
    if (f.phone || f.email) {
      const cu = await _website_customer(owner, visitor, f);
      await _link_visitor(owner, visitor, cu.id);
      await db.run(EV, [owner, site.id, visitor, cu.id, "form", clip(d.url), clip(d.ref), clip(d.title, 120), dev, db.now()]);
    }
  } else if (t === "order" && isObj(d.o)) {
    const r = await _create_order(owner, d.o, visitor, site.id);
    return c.json({ ok: true, order_no: r }, 200, cors(origin));
  } else {
    const [cu, isnew] = await engine.upsert_customer(owner, null, "website", "v-" + visitor.slice(0, 40), null, null, "website");
    if (isnew) await db.run("UPDATE customers SET tags='visitor' WHERE id=?", [cu.id]);
    const last = await db.one("SELECT url,created_at FROM site_events WHERE owner_id=? AND visitor=? ORDER BY id DESC LIMIT 1", [owner, visitor]);
    if (!(last && last.url === clip(d.url) && db.now() - last.created_at < 20))
      await db.run(EV, [owner, site.id, visitor, cu.id, "view", clip(d.url), clip(d.ref), clip(d.title, 120), dev, db.now()]);
  }
  return c.json({ ok: true }, 200, cors(origin));
});

async function _create_order(owner, d, visitor = null, site_id = 0) {
  let items = d.items;
  if (!(Array.isArray(items) && items.length) && d.product)
    items = [{ product: d.product, variant: d.variant, qty: d.qty || d.quantity || 1, price: d.price }];
  if (!(Array.isArray(items) && items.length)) return null;
  let cust;
  if (visitor) [cust] = await engine.upsert_customer(owner, null, "website", "v-" + visitor.slice(0, 40), d.name || d.customer_name, null, "website");
  else {
    const key = String(d.phone || d.email || "").trim() || "web-" + security.token(6);
    [cust] = await engine.upsert_customer(owner, null, "website", key, d.name || d.customer_name, null, "website");
  }
  const tags = (cust.tags || "").split(",").filter((t) => t && t !== "form-filled" && t !== "visitor").join(",");
  await db.run("UPDATE customers SET phone=COALESCE(NULLIF(?,''),phone), email=COALESCE(NULLIF(?,''),email), address=COALESCE(NULLIF(?,''),address), tags=? WHERE id=?",
    [clip(d.phone, 40), clip(d.email, 120), clip(d.address, 300), tags, cust.id]);
  cust = await db.one("SELECT * FROM customers WHERE id=?", [cust.id]);
  const o = await engine.create_order(owner, cust, { ...d, items }, "website");
  if (visitor) {
    await _link_visitor(owner, visitor, cust.id);
    await db.run("INSERT INTO site_events(owner_id,site_id,visitor,customer_id,type,created_at) VALUES(?,?,?,?,?,?)", [owner, site_id, visitor, cust.id, "order", db.now()]);
  }
  return o.order_no;
}

route(["POST", "OPTIONS"], "/hook/site/<token>/order", async (c) => {
  const origin = c.headers.get("origin") || "";
  if (c.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  const site = await site_by_token(c.params.token);
  if (!site) return c.json({ error: "unknown site" }, 404, cors(origin));
  if (origin && !origin_ok(site, origin)) return c.json({ error: "domain not allowed" }, 403, cors(origin));
  if (!security.rate_limit("so:" + c.ip, 60, 60)) return c.json({ error: "slow down" }, 429, cors(origin));
  let d = await c.body();
  if (!Object.keys(d).length) { const f = await c.form(); d = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v)])); }
  const no = await _create_order(site.owner_id, d);
  if (!no) return c.json({ error: "items required" }, 400, cors(origin));
  return c.json({ ok: true, order_no: no }, 200, cors(origin));
});

// ---------------------------------------------------------------- management API
async function _site_out(s, base) {
  const since = db.now() - 30 * 86400;
  const ev = await db.one("SELECT COUNT(CASE WHEN type='view' THEN 1 END) views, COUNT(DISTINCT visitor) visitors, MAX(created_at) last FROM site_events WHERE site_id=? AND created_at>?", [s.id, since]);
  const leads = (await db.one("SELECT COUNT(DISTINCT customer_id) n FROM site_events WHERE site_id=? AND type='form' AND created_at>?", [s.id, since])).n;
  const o = { id: s.id, name: s.name, domains: db.jl(s.domains, []) || [], active: s.active, token: s.token, created_at: s.created_at,
    script_url: `${base}/sl/${s.token}.js`, order_url: `${base}/hook/site/${s.token}/order`,
    views: ev.views || 0, visitors: ev.visitors || 0, leads, last_seen: ev.last };
  o.script = `<script async src="${o.script_url}"></script>`;
  return o;
}

get("/api/sites", async (c) => {
  const base = await base_of(c);
  const rows = await db.q("SELECT * FROM sites WHERE owner_id=? ORDER BY id", [c.owner]);
  const items = []; for (const s of rows) items.push(await _site_out(s, base));
  return { items, base };
}, { auth: "connect" });

post("/api/sites", async (c) => {
  const d = await c.body();
  const name = clip(d.name, 80);
  if (!name) return c.err("Website name is required");
  const sid = await db.run("INSERT INTO sites(owner_id,name,domains,token,created_at) VALUES(?,?,?,?,?)", [c.owner, name, db.jd(clean_domains(d.domains)), security.token(14), db.now()]);
  return { site: await _site_out(await db.one("SELECT * FROM sites WHERE id=?", [sid]), await base_of(c)) };
}, { auth: "connect" });

put("/api/sites/<int:sid>", async (c) => {
  const s = await db.one("SELECT * FROM sites WHERE id=? AND owner_id=?", [c.params.sid, c.owner]);
  if (!s) return c.err("Not found", 404);
  const d = await c.body();
  const name = clip(d.name, 80) || s.name;
  const doms = "domains" in d ? clean_domains(d.domains) : db.jl(s.domains, []);
  const active = (("active" in d ? d.active : s.active) ? 1 : 0);
  await db.run("UPDATE sites SET name=?, domains=?, active=? WHERE id=?", [name, db.jd(doms), active, c.params.sid]);
  return { ok: true };
}, { auth: "connect" });

del("/api/sites/<int:sid>", async (c) => {
  await db.run("DELETE FROM site_events WHERE site_id=? AND owner_id=?", [c.params.sid, c.owner]);
  await db.run("DELETE FROM sites WHERE id=? AND owner_id=?", [c.params.sid, c.owner]);
  return { ok: true };
}, { auth: "connect" });

get("/api/customers/<int:cid>/activity", async (c) => {
  if (!(await db.one("SELECT id FROM customers WHERE id=? AND owner_id=?", [c.params.cid, c.owner]))) return c.err("Not found", 404);
  return { items: await db.q("SELECT type,url,title,ref,device,created_at FROM site_events WHERE customer_id=? AND owner_id=? ORDER BY id DESC LIMIT 40", [c.params.cid, c.owner]) };
}, { auth: "customers" });
