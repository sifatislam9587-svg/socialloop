// PWA: manifest, service worker, Web Push subscription endpoints.  Port of app/routes_push.py
import { get, post, put } from "../lib/http.js";
import * as db from "../lib/db.js";
import * as push from "../push.js";

async function assetText(c, path) {
  const r = await c.env.ASSETS.fetch(new Request(new URL(path, c.url), { method: "GET" }));
  return r.ok ? await r.text() : "";
}
let _build = null;
/** changes whenever sw.js or app.html changes (every deploy that touches the front-end) */
async function build_id(c) {
  if (c.env.BUILD_ID) return String(c.env.BUILD_ID);
  if (_build) return _build;
  const t = (await assetText(c, "/static/sw.js")) + (await assetText(c, "/static/app.html"));
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  _build = [...new Uint8Array(h)].slice(0, 5).map((x) => x.toString(16).padStart(2, "0")).join("");
  return _build;
}

get("/manifest.webmanifest", async () => {
  const m = {
    name: "Social Loop", short_name: "Social Loop",
    description: "Unified inbox & AI sales assistant for Messenger, Instagram and WhatsApp",
    id: "/app", start_url: "/app", scope: "/", display: "standalone", display_override: ["standalone", "minimal-ui"],
    orientation: "portrait", background_color: "#0b0b0d", theme_color: "#0b0b0d", lang: "en", categories: ["business", "productivity"],
    icons: [
      { src: "/static/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/static/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/static/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(m), { headers: { "content-type": "application/manifest+json", "cache-control": "no-cache" } });
});

get("/sw.js", async (c) => {
  const js = (await assetText(c, "/static/sw.js")).replace(/__BUILD__/g, await build_id(c));
  return new Response(js, { headers: { "content-type": "application/javascript", "cache-control": "no-cache", "service-worker-allowed": "/" } });
});

get("/api/app/version", async (c) => ({ build: await build_id(c) }));

get("/api/push/state", async (c) => {
  const n = (await db.one("SELECT COUNT(*) c FROM push_subs WHERE owner_id=?", [c.owner])).c;
  return { key: await push.public_key(), devices: n, prefs: await push.prefs(c.owner) };
}, { auth: true });

post("/api/push/subscribe", async (c) => {
  const d = await c.body();
  const s = d.subscription || {}, k = s.keys || {};
  if (!(s.endpoint && k.p256dh && k.auth)) return c.err("Invalid subscription");
  await db.run("DELETE FROM push_subs WHERE endpoint=?", [s.endpoint]);
  await db.run("INSERT INTO push_subs(owner_id,user_id,endpoint,p256dh,auth,ua,created_at) VALUES(?,?,?,?,?,?,?)",
    [c.owner, c.user.id, s.endpoint, k.p256dh, k.auth, (c.headers.get("user-agent") || "").slice(0, 200), db.now()]);
  return { ok: true };
}, { auth: true });

post("/api/push/unsubscribe", async (c) => {
  const ep = (await c.body()).endpoint || "";
  await db.run("DELETE FROM push_subs WHERE endpoint=? AND owner_id=?", [ep, c.owner]);
  return { ok: true };
}, { auth: true });

put("/api/push/prefs", async (c) => {
  const ev = (await c.body()).events || {};
  const cur = await push.prefs(c.owner);
  for (const k of Object.keys(cur.events)) if (k in ev) cur.events[k] = !!ev[k];
  await db.set_setting(c.owner, "push", cur);
  return { ok: true, prefs: cur };
}, { auth: true });

post("/api/push/test", async (c) => {
  const subs = await db.q("SELECT * FROM push_subs WHERE owner_id=?", [c.owner]);
  if (!subs.length) return c.err("No phone is subscribed yet");
  let ok = 0; const bad = [];
  for (const s of subs) {
    try { await push.send_one(s, { title: "Social Loop", body: "✅ Phone notifications are working!", link: "#/dashboard", tag: "test", event: "test" }); ok++; }
    catch (e) { bad.push(String(e && e.message || e).slice(0, 120)); }
  }
  return { ok, failed: bad };
}, { auth: true });
