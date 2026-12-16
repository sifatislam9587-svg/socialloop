// HTML pages + health check + static fallthrough (Flask: app/__init__.py)
import { get } from "../lib/http.js";
import * as orders_public from "../orders_public.js";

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
  const p = await orders_public.product_from_ref(c.params.ref);
  if (!p) return new Response("Product not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(await orders_public.render_product_page(p), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60", "x-robots-tag": "noindex" } });
});
get("/healthz", (c) => ({ ok: true }));
get("/static/<path:p>", (c) => asset(c, "/static/" + c.params.p, { "cache-control": "public, max-age=300" }));
