import * as db from "../src/lib/db.js";
import { setEnv } from "../src/lib/runtime.js";
import * as ch from "../src/channels.js";
import assert from "node:assert";
const rows = {};
db.bind({ prepare: (sql) => ({ bind: (...a) => ({
  first: async () => (/FROM settings/.test(sql) ? null : null), all: async () => ({ results: [] }),
  run: async () => ({ meta: { last_row_id: 1, changes: 1 } }) }) }) });
setEnv({ PUBLIC_URL: "https://x.example/" });
const calls = [];
globalThis.fetch = async (url, o) => { calls.push([url, o]); return new Response(JSON.stringify({ message_id: "m1", messages: [{ id: "wa1" }] }), { status: 200 }); };
assert.equal(await ch.public_base(), "https://x.example");
const conn = { platform: "facebook", token_enc: "", external_id: "123", owner_id: 1 };
const cust = { external_id: "u1", last_customer_msg_at: Date.now() / 1000 - 10 };
assert.equal(await ch.send(conn, cust, "text", "hi"), "m1");
assert.match(calls[0][0], /graph\.facebook\.com\/v21\.0\/me\/messages/);
assert.equal(JSON.parse(calls[0][1].body).messaging_type, "RESPONSE");
await ch.send(conn, cust, "image", "cap", "m/1/a.jpg");
assert.equal(JSON.parse(calls[1][1].body).message.attachment.payload.url, "https://x.example/media/m/1/a.jpg");
assert.equal(calls.length, 3);
const wa = { platform: "whatsapp", token_enc: "", external_id: "999" };
assert.equal(await ch.send(wa, { external_id: "88" }, "text", "yo"), "wa1");
// old window: HUMAN_AGENT then error -> ChannelError
globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "nope", code: 10 } }), { status: 400 });
await assert.rejects(ch.send(conn, { external_id: "u", last_customer_msg_at: 1 }, "text", "x"), /Outside Meta's 24-hour messaging window — nope \(code 10\)/);
assert.equal(await ch.subscribe_page("p", "t"), false);
assert.equal(await ch.presence(conn, cust, "seen"), false);
// media
globalThis.fetch = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]), { status: 200 });
const [b, mime] = await ch.download_url("https://a/b");
assert.equal(mime, "image/jpeg"); assert.equal(b.length, 4);
assert.equal(await ch.media_file("../x"), null);
assert.equal(await ch.convert_audio("m/1/a.webm", "whatsapp"), "m/1/a.webm");
console.log("channels ok");
