// End-to-end: Messenger voice message -> stored -> Gemini gets the audio -> reply sent. Stubbed network, real engine + D1 shim.
import { openD1 } from "./d1shim.mjs";
import fs from "node:fs";
import worker from "../src/index.js";
import * as db from "../src/lib/db.js";
import * as sec from "../src/lib/security.js";
import assert from "node:assert";
const f = "/tmp/voice-test.db"; try { fs.unlinkSync(f); } catch {}
const env = { DB: openD1(f, new URL("../schema.sql", import.meta.url).pathname), SECRET_KEY: "k", ADMIN_PASSWORD: "adminpass1", PBKDF2_ITER: "1000", PUBLIC_URL: "https://t.example" };
const pend = new Set(); const ctx = { waitUntil: (p) => { pend.add(p); p.finally(() => pend.delete(p)); } };
const idle = async () => { while (pend.size) await Promise.allSettled([...pend]); };
const calls = [];
const audio = new Uint8Array(40000).map((_, i) => (i * 7) & 255); audio.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
globalThis.fetch = async (url, o = {}) => {
  url = String(url); calls.push([url, o]);
  if (url.includes("cdn.fb/voice")) return new Response(audio, { headers: { "content-type": "audio/mp4" } });
  if (url.includes("generateContent")) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ reply: "জি, দাম ৫০০ টাকা 😊", stop_followups: false }) }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } }), { status: 200 });
  if (url.includes("graph.facebook.com")) return new Response(JSON.stringify({ message_id: "mid.out1", first_name: "Rahim", last_name: "K" }), { status: 200 });
  return new Response("{}", { status: 200 });
};
const req = (u, o) => worker.fetch(new Request("https://t.example" + u, o), env, ctx);
await req("/api/health"); await idle();
// owner + paid plan + gemini connection + FB connection
const uid = await db.run("INSERT INTO users(name,email,pw_hash,role,plan_id,plan_expires,created_at) VALUES(?,?,?,?,?,?,?)", ["T", "t@t.t", "x", "user", 3, db.now() + 99999, db.now()]);
await db.run("INSERT INTO ai_connections(owner_id,provider,model,key_enc,is_active,created_at) VALUES(?,?,?,?,?,?)", [uid, "gemini", "gemini-3.5-flash", await sec.enc("AIzaTESTKEY"), 1, db.now()]);
const cid = await db.run("INSERT INTO connections(owner_id,platform,external_id,name,token_enc,status,created_at) VALUES(?,?,?,?,?,?,?)", [uid, "facebook", "PAGE1", "Pg", await sec.enc("tok"), "active", db.now()]);
const bot = await db.get_setting(uid, "bot"); bot.delays = { text: 4, image: 4, audio: 4, video: 4 }; await db.set_setting(uid, "bot", bot);
const { on_inbound } = await import("../src/engine.js");
const conn = await db.one("SELECT * FROM connections WHERE id=?", [cid]);
const t0 = Date.now();
await db.run("UPDATE settings SET value=value WHERE 1=0");
await (await import("../src/lib/runtime.js")).als.run({ ctx }, async () => {
  (await import("../src/lib/runtime.js")).setEnv(env); db.bind(env.DB);
  await on_inbound(conn, "facebook", "USER1", { mid: "m1", type: "audio", text: "", media: { url: "https://cdn.fb/voice.mp4" } });
  await idle();
});
const dt = (Date.now() - t0) / 1000;
const g = calls.find((c) => c[0].includes("generateContent"));
assert(g, "Gemini was not called");
const body = JSON.parse(g[1].body);
const parts = body.contents[body.contents.length - 1].parts;
assert(parts.some((p) => p.inline_data && p.inline_data.data.length > 50000), "audio not sent inline to Gemini");
console.log("audio mime sent:", parts.find((p) => p.inline_data).inline_data.mime_type);
const out = await db.q("SELECT sender,text,status FROM messages WHERE direction='out'");
console.log("out:", JSON.stringify(out), "after", dt.toFixed(1), "s");
assert(out.length === 1 && !/😊/.test(out[0].text), "reply missing or emoji not removed");
assert(dt >= 3.5 && dt < 8, "reply should land ~4 s after the message, got " + dt);
console.log("voice flow ok");
process.exit(0);
