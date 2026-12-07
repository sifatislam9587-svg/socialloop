// Run the Worker locally on plain Node (no wrangler needed):  node tools/dev.mjs [--db file.db] [--port 8787] [--cron 5]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openD1 } from "./d1shim.mjs";
import worker from "../src/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const port = Number(arg("port", 8787));
const dbFile = arg("db", path.join(root, ".dev", "dev.db"));
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

const MIME = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", ico: "image/x-icon", webmanifest: "application/manifest+json", woff2: "font/woff2" };
const publicDir = path.join(root, "public");
const ASSETS = { async fetch(req) {
  const u = new URL(req.url); const f = path.join(publicDir, decodeURIComponent(u.pathname));
  if (!f.startsWith(publicDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return new Response("Not found", { status: 404 });
  return new Response(fs.readFileSync(f), { headers: { "content-type": MIME[f.split(".").pop()] || "application/octet-stream" } });
} };

export const env = {
  DB: openD1(dbFile, path.join(root, "schema.sql")), ASSETS,
  SECRET_KEY: process.env.SECRET_KEY || "dev-secret-key", ADMIN_EMAIL: process.env.ADMIN_EMAIL || "admin@socialloop.app",
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || "admin12345", PUBLIC_URL: process.env.PUBLIC_URL || "", PBKDF2_ITER: process.env.PBKDF2_ITER || "20000",
};
const pending = new Set();
const ctx = () => ({ waitUntil: (p) => { pending.add(p); p.finally(() => pending.delete(p)); }, passThroughOnException() {} });
export const idle = async () => { while (pending.size) await Promise.allSettled([...pending]); };

http.createServer(async (rq, rs) => {
  const chunks = []; for await (const c of rq) chunks.push(c);
  const body = Buffer.concat(chunks);
  const url = `http://${rq.headers.host}${rq.url}`;
  const req = new Request(url, { method: rq.method, headers: rq.headers, body: ["GET", "HEAD"].includes(rq.method) ? undefined : body });
  const res = await worker.fetch(req, env, ctx());
  const h = {}; res.headers.forEach((v, k) => { h[k] = v; });
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : []; if (sc.length) h["set-cookie"] = sc;
  rs.writeHead(res.status, h); rs.end(Buffer.from(await res.arrayBuffer()));
}).listen(port, () => console.log(`Social Loop (Workers build) on http://localhost:${port}  db=${dbFile}`));

const cron = Number(arg("cron", 0));
if (cron) setInterval(() => worker.scheduled({}, env, ctx()).catch((e) => console.error("cron", e)), cron * 1000);
