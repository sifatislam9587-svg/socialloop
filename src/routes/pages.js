// HTML pages + health check + static fallthrough (Flask: app/__init__.py)
import { get, post } from "../lib/http.js";
import * as orders_public from "../orders_public.js";
import * as engine from "../engine.js";
import { variant_groups, _pick } from "../variants.js";
import * as db from "../lib/db.js";
import * as security from "../lib/security.js";
import { background } from "../lib/runtime.js";

async function asset(c, path, extra = {}) {
  const r = await c.env.ASSETS.fetch(new Request(new URL(path, c.url), { method: "GET" }));
  const h = new Headers(r.headers);
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(r.body, { status: r.status, headers: h });
}
get("/", (c) => c.redirect("/app"));
get("/login", (c) => asset(c, "/static/login.html"));
get("/app", (c) => asset(c, "/static/app.html"));
get("/admin", (c) => asset(c, c.user && c.user.role === "admin" ? "/static/admin.html" : "/static/admin-login.html"));
get("/privacy", (c) => asset(c, "/legal/privacy.html"));
get("/terms", (c) => asset(c, "/legal/terms.html"));
get("/data-deletion", (c) => asset(c, "/legal/data-deletion.html"));
get("/o/<ref>", async (c) => {
  const o = await orders_public.order_from_ref(c.params.ref);
  if (!o) return new Response("Order not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(await orders_public.render_page(o), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
});
get("/p/<ref>", async (c) => {
  const r = await orders_public.product_from_ref(c.params.ref);
  if (!r) return new Response("Product not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(await orders_public.render_product_page(r.p, r.cid), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
});
// "Buy Now" form on the product page -> creates the order, then messages the customer (confirmation, link, invoice picture)
post("/api/public/order", async (c) => {
  if (!security.rate_limit("po:" + c.ip, 10, 600)) return c.err("Too many tries, please wait a few minutes", 429);
  const d = await c.body();
  const r = await orders_public.product_from_ref(d.ref);
  if (!r) return c.err("This link is not valid any more", 404);
  const { p, cid } = r;
  const name = String(d.name || "").trim().slice(0, 80);
  let phone = String(d.phone || "").replace(/[\s\-+]/g, "").replace(/^88/, "").replace(/[০-৯]/g, (x) => "০১২৩৪৫৬৭৮৯".indexOf(x));
  const address = String(d.address || "").trim().slice(0, 300);
  const qty = Math.min(Math.max(parseInt(d.qty, 10) || 1, 1), 20);
  if (name.length < 2) return c.err("Please enter your name");
  if (!/^01[3-9]\d{8}$/.test(phone)) return c.err("Please enter a valid mobile number (01XXXXXXXXX)");
  if (address.length < 8) return c.err("Please enter your full delivery address");
  const cust = cid ? await db.one("SELECT * FROM customers WHERE id=? AND owner_id=?", [cid, p.owner_id]) : null;
  const zone = d.zone === "outside" ? "outside" : "inside";
  // options: the customer must pick every option the product has
  const g = variant_groups(p);
  let a = g.o1.length > 1 ? _pick(d.option1, g.o1) : (g.o1[0] || "");
  if (g.o1.length > 1 && !a) return c.err("Please choose an option");
  const l2 = g.o2For(a);
  let b2 = l2.length > 1 ? _pick(d.option2, l2) : (l2[0] || "");
  if (l2.length > 1 && !b2) return c.err("Please choose a size / variant");
  const price = g.priceOf(a, b2) || Number(p.price) || 0;
  const dch = await engine.delivery_charge_for(p.owner_id, p, zone);
  const variant = g.has ? [a, b2].filter(Boolean).join(" / ") : "";
  const o = await engine.create_order(p.owner_id, cust, { items: [{ product: p.name, variant, qty, price }], name, phone, address, delivery_charge: dch, note: `Web order · ${zone === "outside" ? "Outside Dhaka" : "Inside Dhaka"}` }, "web");
  if (cust) await engine.clear_draft(p.owner_id, cust.id);
  if (cust) background(engine.web_order_confirm(p.owner_id, cust, o).catch(async (e) => { await db.log(p.owner_id, "warn", "engine", "Could not message the customer about the web order", String(e && e.message || e).slice(0, 200)); }));
  return c.json({ ok: true, url: await orders_public.order_link(o.id) || `/o/${await orders_public.order_ref(o.id)}` });
});
get("/healthz", (c) => ({ ok: true }));
get("/static/<path:p>", (c) => asset(c, "/static/" + c.params.p, { "cache-control": "public, max-age=300" }));
