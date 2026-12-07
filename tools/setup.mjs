// One-time Cloudflare setup:  node tools/setup.mjs
// 1) logs in to Cloudflare if needed  2) creates the D1 database  3) writes its id into wrangler.toml  4) creates the tables
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const toml = path.join(root, "wrangler.toml");
const run = (cmd, inherit = false) => spawnSync(cmd, { shell: true, encoding: "utf8", stdio: inherit ? "inherit" : ["inherit", "pipe", "pipe"] });
const say = (m) => console.log("\n" + m);

export function findId(text) {
  const m = String(text || "").match(/database_id["']?\s*[=:]\s*["']([0-9a-fA-F-]{36})["']/);
  return m ? m[1] : null;
}

if (!fs.existsSync(path.join(root, "node_modules"))) { say("Installing packages (npm install)..."); if (run("npm install", true).status) process.exit(1); }

say("Checking Cloudflare login...");
const who = run("npx wrangler whoami");
if (who.status || /not authenticated|not logged in/i.test((who.stdout || "") + (who.stderr || ""))) {
  say("A browser window will open — log in to Cloudflare and click Allow.");
  if (run("npx wrangler login", true).status) { console.error("Login failed."); process.exit(1); }
}

const UUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
export function idFromList(text) {
  const t = String(text || ""), i = t.indexOf("[");
  try {
    const arr = JSON.parse(t.slice(i, t.lastIndexOf("]") + 1));
    const row = arr.find((r) => (r.name || r.database_name) === "social-loop-db");
    const v = row && (row.uuid || row.database_id || row.id);
    return v && UUID.test(v) ? v.match(UUID)[0] : null;
  } catch { return null; }
}
function existingId() {
  let id = idFromList(run("npx wrangler d1 list --json").stdout);
  if (id) return id;
  const info = run("npx wrangler d1 info social-loop-db --json");
  const txt = (info.stdout || "") + (info.stderr || "");
  id = findId(txt) || (txt.match(/"(?:uuid|database_id|id)"\s*:\s*"([0-9a-fA-F-]{36})"/) || [])[1];
  if (id) return id;
  const plain = run("npx wrangler d1 info social-loop-db");
  return ((plain.stdout || "") + (plain.stderr || "")).match(UUID)?.[0] || null;
}

let body = fs.readFileSync(toml, "utf8");
if (body.includes("PASTE-YOUR-D1-DATABASE-ID-HERE")) {
  say("Creating the D1 database (social-loop-db)...");
  const r = run("npx wrangler d1 create social-loop-db");
  const out = (r.stdout || "") + (r.stderr || "");
  let id = findId(out);
  if (!id) id = existingId();  // database was created earlier -> look it up
  if (!id) { console.error("Could not read the database id. Output was:\n" + out); process.exit(1); }
  body = body.replace("PASTE-YOUR-D1-DATABASE-ID-HERE", id);
  fs.writeFileSync(toml, body);
  console.log("database_id written to wrangler.toml: " + id);
} else console.log("wrangler.toml already has a database id — skipping create.");

say("Creating the tables...");
if (run("npx wrangler d1 execute social-loop-db --remote --file=schema.sql", true).status) { console.error("Table creation failed."); process.exit(1); }
say("DONE. Next: set ADMIN_EMAIL in wrangler.toml, then run 2-first-push-github.bat");
