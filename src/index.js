// Social Loop on Cloudflare Workers + D1. Entry point: HTTP (fetch) and Cron (scheduled).
import * as db from "./lib/db.js";
import * as sec from "./lib/security.js";
import { als, setEnv } from "./lib/runtime.js";
import { dispatch } from "./lib/http.js";
import { urlsafeToken } from "./lib/util.js";

import "./routes/pages.js";
import "./routes/auth.js";
import "./routes/api.js";
import "./routes/admin.js";
import "./routes/hooks.js";
import "./routes/settings.js";
import "./routes/sites.js";
import "./routes/push.js";
import * as scheduler from "./scheduler.js";

let booted = false;
async function bootstrap(env) {
  if (booted) return;
  await db.seed_plans();
  if (!(await db.one("SELECT id FROM users WHERE role='admin' LIMIT 1")) && env.ADMIN_PASSWORD) {
    const email = String(env.ADMIN_EMAIL || "admin@socialloop.app").trim().toLowerCase();
    await db.run("INSERT INTO users(name,email,pw_hash,role,plan_id,plan_expires,created_at) VALUES(?,?,?,?,?,?,?)",
      ["Super Admin", email, await sec.hash_pw(env.ADMIN_PASSWORD), "admin", 3, db.now() + 3650 * 86400, db.now()]);
  }
  if (!(await db.get_setting(0, "platform", null))) {
    await db.set_setting(0, "platform", { app_name: "Social Loop", signup_open: true, meta_verify_token: urlsafeToken(9),
      bkash_number: "01XXXXXXXXX", nagad_number: "01XXXXXXXXX",
      pay_note: "Please use SEND MONEY (not Payment), then paste the Transaction ID below." });
  }
  booted = true;
}

function prep(env) { setEnv(env); db.bind(env.DB); }

export default {
  async fetch(request, env, ctx) {
    prep(env);
    return als.run({ ctx }, async () => {
      try {
        await bootstrap(env);
        const res = await dispatch(request, env, ctx);
        if (res) return res;
        return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
      } catch (e) {
        console.error("fatal", e && e.stack || e);
        return new Response(JSON.stringify({ error: "Something went wrong on the server" }), { status: 500, headers: { "content-type": "application/json" } });
      }
    });
  },
  async scheduled(event, env, ctx) {
    prep(env);
    await als.run({ ctx }, async () => { await bootstrap(env); await scheduler.tick(); });
  },
};
