// Background work on Workers: Cron tick every minute + short "kick" for delayed replies. Port of app/scheduler.py.
import * as db from "./lib/db.js";
import * as security from "./lib/security.js";
import { background, sleep } from "./lib/runtime.js";
import * as engine from "./engine.js";
import * as channels from "./channels.js";

async function _claim_due(limit) {
  const rows = await db.q("SELECT * FROM jobs WHERE status='pending' AND run_at<=? ORDER BY run_at LIMIT ?", [db.now(), limit]);
  const out = [];
  for (const r of rows) {
    const { changes } = await db.exec("UPDATE jobs SET status='running' WHERE id=? AND status='pending'", [r.id]);
    if (changes) out.push(r);
  }
  return out;
}

async function _run_job(job) {
  try {
    if (job.kind === "reply") await engine.process_reply(job);
    else if (["idle", "promised", "post_order", "revive"].includes(job.kind)) await engine.process_followup(job);
    else if (job.kind === "campaign") await engine.process_campaign(job);
    await db.run("UPDATE jobs SET status='done' WHERE id=? AND status='running'", [job.id]);
  } catch (e) {
    await db.run("UPDATE jobs SET status='failed' WHERE id=?", [job.id]);
    await engine.err(job.owner_id, "Background job crashed", e);
  }
}

/** claim + run jobs that are due right now */
export async function run_due(limit = 3) {
  for (const j of await _claim_due(limit)) await _run_job(j);
}

/** call right after inserting a job: if it is due within ~25 s, run it from this request's waitUntil (keeps typing-delay replies fast) */
export function kick(run_at) {
  const wait = run_at - db.now();
  if (wait > 25) return Promise.resolve();
  return background((async () => { if (wait > 0) await sleep(wait * 1000); await run_due(3); })());
}

/** Cron (every minute) */
export async function tick() {
  try { await db.set_setting(0, "heartbeat", { t: db.now() }); } catch { /* keep going */ }
  try {
    await security.expire_all();
    await db.run("DELETE FROM jobs WHERE status IN ('done','cancelled','failed') AND created_at<?", [db.now() - 3 * 86400]);
    await db.run("UPDATE jobs SET status='pending' WHERE status='running' AND kind='reply' AND run_at<?", [db.now() - 75]); // Worker was cut off mid-reply -> try again at once
    await db.run("UPDATE jobs SET status='pending' WHERE status='running' AND run_at<?", [db.now() - 600]);
  } catch (e) { try { await db.log(0, "error", "scheduler", "Worker loop error", String(e && e.message || e)); } catch { /* ignore */ } }
  if (db.now() - _last_ig > 6 * 3600) {
    _last_ig = db.now();
    try { await channels.refresh_ig_tokens(); } catch { /* ignore */ }
  }
  await run_due(5);
}
let _last_ig = 0;
