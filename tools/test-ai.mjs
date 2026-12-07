import * as db from "../src/lib/db.js";
import { setEnv } from "../src/lib/runtime.js";
import * as ai from "../src/ai.js";
import assert from "node:assert";
db.bind({ prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }), run: async () => ({ meta: { last_row_id: 1, changes: 1 } }) }) }) });
setEnv({});
assert.deepEqual(ai.split_keys("a, b\nc;a"), ["a", "b", "c"]);
assert.equal(ai.merge_keys("a\nb", "b c"), "a\nb\nc");
assert.deepEqual(ai.tails("abcdef"), ["…cdef"]);
assert.equal(ai.sniff_mime("application/octet-stream", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])), "image/png");
assert.equal(ai.sniff_mime("", new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]), "audio"), "audio/mp4");
assert.equal(ai._cooldown("gemini error 429: per day quota"), 3600);
assert.equal(ai._cooldown("error 503"), 20);
assert.deepEqual(ai.extract_json('```json\n{"reply":"hi"}\n```'), { reply: "hi" });
assert.equal(ai.salvage_reply('{"reply":"আপনাকে\\nধন্যবাদ", "x'), "আপনাকে\nধন্যবাদ");
assert.equal(ai.salvage_reply('{"foo":1'), "");
assert.equal(ai.clean_reply("**hi**\n\n\n\nthere #"), "hi\n\nthere");
const cred = { provider: "gemini", model: "gemini-2.5-flash", key: "k1", keys: ["k1", "k2"], source: "own" };
let n = 0;
globalThis.fetch = async (url, o) => {
  n++;
  if (n === 1) return new Response("quota exceeded", { status: 429 });
  assert.match(url, /gemini-2\.5-flash:generateContent/); assert.equal(o.headers["x-goog-api-key"], "k2");
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "hello" }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } }));
};
const [t, u] = await ai.generate(1, "sys", [{ role: "user", text: "hi", media: [["image", "image/png", new Uint8Array([1])]] }], { cred, json_mode: true });
assert.equal(t, "hello"); assert.equal(u.tokens_in, 3);
// openai
globalThis.fetch = async (url, o) => { const b = JSON.parse(o.body); assert.equal(b.max_completion_tokens, 2500); return new Response(JSON.stringify({ choices: [{ message: { content: "yo" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })); };
assert.equal((await ai.generate(1, "s", [{ role: "user", text: "x" }], { cred: { provider: "openai", model: "gpt-5", key: "k", source: "own" } }))[0], "yo");
// anthropic
globalThis.fetch = async (url, o) => new Response(JSON.stringify({ content: [{ type: "text", text: "a" }], usage: { input_tokens: 1, output_tokens: 2 } }));
assert.equal((await ai.generate(1, "s", [{ role: "assistant", text: "x" }], "followup".length ? { cred: { provider: "anthropic", model: "claude-sonnet-5", key: "k", source: "own" } } : {}))[0], "a");
// no-ffmpeg video, no helper
assert.equal(await ai.describe(1, cred, "video", "video/mp4", new Uint8Array(20 * 1024 * 1024)), null);
assert.equal(ai._ffmpeg(), false);
globalThis.fetch = async () => new Response(JSON.stringify({ models: [{ name: "models/gemini-x", supportedGenerationMethods: ["generateContent"] }, { name: "models/text-embedding-004", supportedGenerationMethods: ["generateContent"] }] }));
assert.equal((await ai.live_models("gemini", "k")).length, 1);
assert.deepEqual(await ai.test_key("openai", "k"), [true, "Key is valid"]);
console.log("ai ok");
