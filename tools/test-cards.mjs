// End-to-end: Messenger voice message -> stored -> Gemini gets the audio -> reply sent. Stubbed network, real engine + D1 shim.
import { openD1 } from "./d1shim.mjs";
import fs from "node:fs";
import worker from "../src/index.js";
import * as db from "../src/lib/db.js";
import * as sec from "../src/lib/security.js";
import assert from "node:assert";
const f = "/tmp/cards-test.db"; try { fs.unlinkSync(f); } catch {}
const env = { DB: openD1(f, new URL("../schema.sql", import.meta.url).pathname), SECRET_KEY: "k", ADMIN_PASSWORD: "adminpass1", PBKDF2_ITER: "1000", PUBLIC_URL: "https://t.example" };
const pend = new Set(); const ctx = { waitUntil: (p) => { pend.add(p); p.finally(() => pend.delete(p)); } };
const idle = async () => { while (pend.size) await Promise.allSettled([...pend]); };
const calls = []; let AIOUT = {}; let AIFAIL = 0;
const audio = new Uint8Array(40000).map((_, i) => (i * 7) & 255); audio.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
globalThis.fetch = async (url, o = {}) => {
  url = String(url); calls.push([url, o]);
  if (url.includes("cdn.fb/voice")) return new Response(audio, { headers: { "content-type": "audio/mp4" } });
  if (url.includes("generateContent") && AIFAIL > 0) { AIFAIL--; return new Response(JSON.stringify({ error: { message: "high demand" } }), { status: 503 }); }
  if (url.includes("generateContent")) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(typeof AIOUT === "function" ? AIOUT(String(o.body || "")) : AIOUT) }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } }), { status: 200 });
  if (url.includes("api.microlink.io")) return new Response(JSON.stringify({ data: { screenshot: { url: "https://cdn.ml/shot.png" } } }), { status: 200 });
  if (url.includes("cdn.ml/shot.png")) return new Response(new Uint8Array(5000).fill(7), { headers: { "content-type": "image/png" } });
  if (url.includes("graph.facebook.com")) return new Response(JSON.stringify({ message_id: "mid.out1", first_name: "Rahim", last_name: "K" }), { status: 200 });
  return new Response("{}", { status: 200 });
};
const req = (u, o) => worker.fetch(new Request("https://t.example" + u, o), env, ctx);
await req("/api/health"); await idle();
// owner + paid plan + gemini connection + FB connection
const uid = await db.run("INSERT INTO users(name,email,pw_hash,role,plan_id,plan_expires,created_at) VALUES(?,?,?,?,?,?,?)", ["T", "t@t.t", "x", "user", 3, db.now() + 99999, db.now()]);
await db.run("INSERT INTO ai_connections(owner_id,provider,model,key_enc,is_active,created_at) VALUES(?,?,?,?,?,?)", [uid, "gemini", "gemini-3.5-flash", await sec.enc("AIzaTESTKEY"), 1, db.now()]);
const cid = await db.run("INSERT INTO connections(owner_id,platform,external_id,name,token_enc,status,created_at) VALUES(?,?,?,?,?,?,?)", [uid, "facebook", "PAGE1", "Pg", await sec.enc("tok"), "active", db.now()]);

const bot = await db.get_setting(uid, "bot"); bot.delays = { text: 0, image: 0, audio: 0, video: 0 }; await db.set_setting(uid, "bot", bot);
await db.run("INSERT INTO products(owner_id,name,price,sku,images,active,created_at) VALUES(?,?,?,?,?,1,?)", [uid, "Honey", 500, "423", JSON.stringify(["p/h.jpg"]), db.now()]);
await db.run("INSERT INTO products(owner_id,name,price,sku,images,active,created_at) VALUES(?,?,?,?,?,1,?)", [uid, "Nuts", 300, "11", "[]", db.now()]);
const rt = await import("../src/lib/runtime.js");
const eng = await import("../src/engine.js");
const conn = await db.one("SELECT * FROM connections WHERE id=?", [cid]);
const fbBodies = () => calls.filter((c) => c[0].includes("/messages")).map((c) => JSON.parse(c[1].body));
const run = async (fn) => rt.als.run({ ctx }, async () => { rt.setEnv(env); db.bind(env.DB); await fn(); await idle(); });
// 1) quick replies
AIOUT = { reply: "মধু আর নাটস আছে, কোনটা দেখবেন?", quick_replies: ["মধু", "নাটস/ড্রাই ফ্রুটস", "মধু"] };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a1", type: "text", text: "কি কি প্রোডাক্ট আছে" }));
let b = fbBodies(); const q = b.find((x) => x.message && x.message.quick_replies);
assert(q && q.message.quick_replies.length === 2, "quick replies missing/dup " + JSON.stringify(b));
console.log("quick replies ok");
// 2) carousel
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%'");
calls.length = 0; AIOUT = { reply: "এগুলো দেখুন", show_products: [1, 2] };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a2", type: "text", text: "সব প্রোডাক্ট দেখান" }));
b = fbBodies(); const car = b.find((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic");
assert(car, "no carousel " + JSON.stringify(b));
const els = car.message.attachment.payload.elements; assert(els.length === 2);
assert(els[0].buttons.length === 2 && els[0].buttons[0].payload.startsWith("BUY:") && els[0].buttons[1].type === "web_url" && /\/p\//.test(els[0].buttons[1].url), "buttons " + JSON.stringify(els[0].buttons));
const plink = els[0].buttons[1].url;
const pp = await worker.fetch(new Request(plink), env, ctx); const ph = await pp.text(); assert(pp.status === 200 && /Honey/.test(ph) && /৳500/.test(ph), "product page");
console.log("product page ok");
assert(!/৳/.test(els[0].subtitle || ""), "card subtitle has no price: " + els[0].subtitle)
console.log("carousel ok:", els[0].title, "|", els[0].subtitle);
// 3) postback button -> becomes a message
calls.length = 0; AIOUT = { reply: "কত পিস লাগবে?" };
const pb = { object: "page", entry: [{ id: "PAGE1", messaging: [{ sender: { id: "U1" }, recipient: { id: "PAGE1" }, timestamp: Date.now(), postback: { payload: "BUY:1", title: "এটি নিতে চাই" } }] }] };
await run(async () => { await req("/webhook/meta", { method: "POST", body: JSON.stringify(pb), headers: { "content-type": "application/json" } }); });
const inb = await db.q("SELECT text FROM messages WHERE direction='in' ORDER BY id DESC LIMIT 1");
console.log("postback ->", inb[0] && inb[0].text); assert(inb[0] && /Honey/.test(inb[0].text), "postback not converted");
// 4) order + link + card + public page
calls.length = 0;
AIOUT = { reply: "আপনার অর্ডার গ্রহণ করা হয়েছে", order: { items: [{ product: "Honey", qty: 2, price: 500 }], name: "Rahim", phone: "01711111111", address: "House 5, Mirpur, Dhaka", delivery_charge: 60 } };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a4", type: "text", text: "ok confirm" }));
b = fbBodies();
const box = b.find((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "button");
assert(box && /SL10001/.test(box.message.attachment.payload.text) && box.message.attachment.payload.buttons[0].type === "web_url", "order box missing " + JSON.stringify(b.map((x) => x.message)));
assert(!b.some((x) => x.message && x.message.text && /গ্রহণ করা হয়েছে/.test(x.message.text)), "AI chat text should be replaced by the box");
const link = box.message.attachment.payload.buttons[0].url; console.log("box ok, link:", link);
const im = b.find((x) => x.message && x.message.attachment && x.message.attachment.type === "image");
assert(im && /\/media\/m\/\d+\/invoice-\d+\.png/.test(im.message.attachment.payload.url), "invoice image missing");
console.log("invoice image ok");
// second order from the same customer is ADDED to the first one
calls.length = 0;
AIOUT = { reply: "ঠিক আছে", order: { items: [{ product: "Nuts", qty: 1, price: 300 }], name: "Rahim", phone: "01711111111", address: "House 5, Mirpur, Dhaka" } };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a4b", type: "text", text: "ar nuts o dao, confirm" }));
b = fbBodies(); const box2 = b.find((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "button");
assert(box2 && /Honey/.test(box2.message.attachment.payload.text) && /Nuts/.test(box2.message.attachment.payload.text) && /যোগ হয়েছে/.test(box2.message.attachment.payload.text), "merged box " + JSON.stringify(box2 && box2.message));
assert(box2.message.attachment.payload.buttons[0].url === link, "same order link expected");
assert((await db.one("SELECT COUNT(*) n FROM orders WHERE customer_id=(SELECT id FROM customers LIMIT 1)")).n === 1, "should still be one order");
console.log("merged order ok");
// word match -> card (nut -> Nuts)
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%'");
calls.length = 0; AIOUT = { reply: "জি আছে" };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a4c", type: "text", text: "ami nut o nite chacchi" }));
b = fbBodies(); assert(b.some((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic"), "word-matched card missing");
console.log("word card ok");
const pg = await worker.fetch(new Request(link), env, ctx); const html = await pg.text();
assert(pg.status === 200 && /Honey/.test(html) && /Rahim|Dhaka/.test(html), "order page " + pg.status);
const bad = await worker.fetch(new Request(link.slice(0, -3) + "000"), env, ctx); assert(bad.status === 404, "bad ref should 404");
console.log("order page ok, bad ref", bad.status);
// 4b) one product with 3 photos -> 3 cards
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%'");
await db.run("UPDATE products SET images=? WHERE name='Honey'", [JSON.stringify(["p/h.jpg", "p/h2.jpg", "p/h3.jpg"])]);
calls.length = 0; AIOUT = { reply: "🍯 Honey\n💰 ৳500\n\nনিতে চান?" };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a4d", type: "text", text: "Honey er dam koto" }));
b = fbBodies(); const g3 = b.find((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic");
assert(g3 && g3.message.attachment.payload.elements.length === 3, "3 photo cards expected " + JSON.stringify(g3 && g3.message.attachment.payload.elements.length));
console.log("all photos as cards ok");
// 4c) AI overloaded -> the reply is retried (not silence); extra message; cancel
calls.length = 0; AIOUT = { reply: "জি বলুন", more: ["কোনটা লাগবে?"] }; AIFAIL = 3;
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a4e", type: "text", text: "vai ekta kotha" }));
const texts = fbBodies().map((x) => x.message && x.message.text).filter(Boolean);
assert(texts.includes("জি বলুন") && texts.includes("কোনটা লাগবে?"), "retry should still answer + extra message " + JSON.stringify(texts));
assert((await db.q("SELECT id FROM activity WHERE title LIKE 'AI did not answer%'")).length >= 1, "retry should be logged");
console.log("AI retry + extra message ok");
calls.length = 0; AIOUT = { reply: "ঠিক আছে, ক্যান্সেল করে দিলাম।", cancel_order: true };
await db.run("UPDATE orders SET status='pending'");
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a4f", type: "text", text: "vul hoye geche order cancel koren" }));
assert((await db.one("SELECT status FROM orders LIMIT 1")).status === "cancelled", "order should be cancelled");
console.log("cancel ok");
await db.run("UPDATE orders SET status='pending'");
// 5) exact product name typed (tapped quick reply) -> card is forced
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%'");
calls.length = 0; AIOUT = { reply: "জি, মধু খাঁটি।" };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a6", type: "text", text: "Honey" }));
b = fbBodies(); assert(b.some((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic"), "forced card missing");
console.log("forced card ok");
// 5b) the SAME product again -> no second card
calls.length = 0; AIOUT = { reply: "জি, খাঁটি মধু।", show_products: [1] };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a6b", type: "text", text: "Honey ta kemon?" }));
b = fbBodies(); assert(!b.some((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic"), "card must not repeat for the same product");
assert(b.some((x) => x.message && x.message.text === "জি, খাঁটি মধু।"), "text answer still goes");
// ...but a different product gets its own card once
await db.run("UPDATE orders SET created_at=created_at-200000");
calls.length = 0; AIOUT = { reply: "নাটসও আছে", show_products: [2] };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a6c", type: "text", text: "arekta kisu ache?" }));
b = fbBodies(); assert(b.some((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic"), "other product should get a card");
console.log("card once per product ok");
// 5c) incomplete order is NOT confirmed
await db.run("UPDATE orders SET status='cancelled'");
calls.length = 0; AIOUT = { reply: "অর্ডার কনফার্ম!", order: { items: [{ product: "Honey", qty: 1, price: 500 }], delivery_zone: "inside", name: "Sabbir", phone: "123", address: "Dhaka" } };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a6d", type: "text", text: "nibo" }));
b = fbBodies(); assert(!b.some((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "button"), "no order box for incomplete info");
assert(b.some((x) => x.message && /মোবাইল নম্বর/.test(x.message.text || "") && /ঠিকানা/.test(x.message.text)), "should ask for missing info " + JSON.stringify(b.map((x) => x.message)));
console.log("incomplete order held ok");
// 5d) serious problem -> human takes over, AI switches off
calls.length = 0; AIOUT = { reply: "দুঃখিত, আমাদের টিমের একজন আপনার সাথে শীঘ্রই কথা বলবেন।", needs_human: true, reason: "refund dispute" };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a6e", type: "text", text: "apnara protarok, taka ferot den" }));
assert((await db.one("SELECT ai_enabled a FROM customers LIMIT 1")).a === 0, "AI should be off after handover");
calls.length = 0; AIOUT = { reply: "should not be sent" };
await run(() => eng.on_inbound(conn, "facebook", "U1", { mid: "a6f", type: "text", text: "hello?" }));
assert(fbBodies().length === 0, "AI must stay silent after handover");
console.log("handover ok");
await db.run("UPDATE customers SET ai_enabled=1"); await db.run("UPDATE orders SET status='pending'");
// 6) Buy Now form on the product page
const cu = await db.one("SELECT id FROM customers LIMIT 1");
const pl = await (await import("../src/orders_public.js")).product_link(1, cu.id);
const pgp = await worker.fetch(new Request(pl), env, ctx); const pgh = await pgp.text();
assert(pgp.status === 200 && /Buy Now/.test(pgh) && /Ask in chat/.test(pgh) && /m\.me\/PAGE1/.test(pgh), "product page parts");
calls.length = 0;
const ref = pl.split("/p/")[1];
const bad2 = await worker.fetch(new Request("https://t.example/api/public/order", { method: "POST", body: JSON.stringify({ ref, qty: 2, name: "A", phone: "12", address: "x" }), headers: { "content-type": "application/json" } }), env, ctx);
assert(bad2.status === 400, "validation");
const ok = await worker.fetch(new Request("https://t.example/api/public/order", { method: "POST", body: JSON.stringify({ ref, qty: 2, zone: "outside", name: "Karim", phone: "01712345678", address: "House 5, Bogura Sadar" }), headers: { "content-type": "application/json" } }), env, ctx);
const oj = await ok.json(); await idle();
assert(ok.status === 200 && /\/o\//.test(oj.url), "web order " + JSON.stringify(oj));
b = fbBodies(); assert(b.some((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "button" && /Karim/.test(x.message.attachment.payload.text)), "web order box");
assert(b.some((x) => x.message && x.message.attachment && x.message.attachment.type === "image"), "web invoice image");
console.log("web order ok ->", oj.url);
// ===== ordered flow with options / quantity / delivery area =====
await db.run("INSERT INTO products(owner_id,name,price,sku,images,variants,active,created_at) VALUES(?,?,?,?,?,?,1,?)", [uid, "Trouser", 900, "T1", "[]", JSON.stringify([{ color: "White", size: "32,33,34" }, { color: "Black", size: "32,33,34", price: 950 }]), db.now()]);
const bz = await db.get_setting(uid, "business"); bz.delivery_inside = 60; bz.delivery_outside = 120; await db.set_setting(uid, "business", bz);
await db.run("UPDATE orders SET status='shipped'"); await db.run("DELETE FROM settings WHERE key LIKE 'draft_%'");
const qrOf = (bb) => { const m = bb.find((x) => x.message && x.message.quick_replies); return m ? m.message.quick_replies.map((q) => q.title) : []; };
const txtOf = (bb) => bb.map((x) => x.message && x.message.text).filter(Boolean);
const say = async (mid, text, out) => { calls.length = 0; AIOUT = out; await run(() => eng.on_inbound(conn, "facebook", "U1", { mid, type: "text", text })); return fbBodies(); };
await db.run("UPDATE customers SET phone='', address='', name='Customer 1111' WHERE external_id='U1'");
b = await say("f1", "ami trouser nite chai", { reply: "অর্ডারের জন্য নাম, ফোন নম্বর ও ঠিকানা দিন", buy_intent: true, order_draft: { product: "Trouser" } });
assert(qrOf(b).join() === "White,Black" && /কোনটি নিতে চান/.test(txtOf(b).join()) && !/ঠিকানা/.test(txtOf(b).join()), "step 1 option buttons, contact NOT asked " + JSON.stringify(b.map((x) => x.message)));
b = await say("f2", "white", { reply: "ঠিকানা দিন", buy_intent: true, order_draft: { product: "Trouser", option1: "White" } });
assert(qrOf(b).join() === "32,33,34", "step 2 size buttons " + qrOf(b));
b = await say("f3", "33", { reply: "ফোন নম্বর দিন", buy_intent: true, order_draft: { product: "Trouser", option1: "White", option2: "33" } });
assert(qrOf(b).join() === "১টা,২টা,৩টা", "step 3 qty buttons " + qrOf(b));
b = await say("f4", "2", { reply: "নাম দিন", buy_intent: true, order_draft: { product: "Trouser", option1: "White", option2: "33", qty: 2 } });
assert(qrOf(b).join() === "ঢাকার ভিতরে,ঢাকার বাইরে", "step 4 zone buttons " + qrOf(b));
b = await say("f5", "baire", { reply: "আপনার নাম, ফোন নম্বর ও পূর্ণ ঠিকানা দিন", buy_intent: true, order_draft: { product: "Trouser", option1: "White", option2: "33", qty: 2, zone: "outside" } });
assert(/ঠিকানা/.test(txtOf(b).join()) && qrOf(b).length === 0, "step 5: contact details may be asked now " + JSON.stringify(b.map((x) => x.message)));
console.log("step-by-step order flow ok");
// full order -> box with outside-Dhaka delivery
b = await say("f6", "Sabbir, 01712345678, House 9 Road 2 Dhanmondi Dhaka", { reply: "ok", buy_intent: true, order: { items: [{ product: "Trouser", variant: "White / 33", qty: 2, price: 0 }], delivery_zone: "outside", name: "Sabbir", phone: "01712345678", address: "House 9 Road 2 Dhanmondi Dhaka" } });
const bx = b.find((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "button");
assert(bx && /Trouser/.test(bx.message.attachment.payload.text) && /৳120/.test(bx.message.attachment.payload.text) && /White \/ 33/.test(bx.message.attachment.payload.text), "order box with option + outside delivery " + (bx && bx.message.attachment.payload.text));
console.log("order with options + delivery zone ok");
// general question, AI forgot the buttons -> product names added
await db.run("UPDATE orders SET status='shipped'");
b = await say("f7", "apnader kache ki ki product ache?", { reply: "আমাদের কাছে মধু, নাটস ও ট্রাউজার আছে।" });
assert(qrOf(b).length >= 2, "fallback product buttons " + JSON.stringify(b.map((x) => x.message)));
console.log("fallback product buttons ok");
// Bot Control switches
const bt = await db.get_setting(uid, "bot"); bt.ui = { cards: false, buttons: false, order_box: false, invoice_image: false }; await db.set_setting(uid, "bot", bt);
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%'");
b = await say("f8", "Honey dekhan", { reply: "এই নিন", show_products: [1], quick_replies: ["A", "B"] });
assert(!b.some((x) => x.message && x.message.quick_replies) && !b.some((x) => x.message && x.message.attachment), "cards + buttons switched off");
b = await say("f9", "Sabbir", { reply: "অর্ডার হয়ে গেছে", order: { items: [{ product: "Honey", qty: 1, price: 500 }], delivery_zone: "inside", name: "Sabbir", phone: "01712345678", address: "House 9 Road 2 Dhanmondi Dhaka" } });
assert(!b.some((x) => x.message && x.message.attachment) && txtOf(b).includes("অর্ডার হয়ে গেছে"), "order box + invoice switched off -> plain AI text " + JSON.stringify(b.map((x) => x.message)));
console.log("switches ok");
// ===== cancel + corrected order, fake confirmation, tapped answers =====
await db.set_setting(uid, "bot", { ...(await db.get_setting(uid, "bot")), ui: { cards: true, buttons: true, order_box: true, invoice_image: false } });
await db.run("UPDATE orders SET status='shipped'"); await db.run("DELETE FROM settings WHERE key LIKE 'draft_%'");
const FULL = (v, z) => ({ reply: "ok", buy_intent: true, order: { items: [{ product: "Trouser", variant: v, qty: 1, price: 0 }], delivery_zone: z, name: "Rafi", phone: "01811112222", address: "House 3 Road 4 Uttara Dhaka" } });
b = await say("g1", "order", FULL("White / 32", "inside"));
const o1 = await db.one("SELECT * FROM orders WHERE status='pending' ORDER BY id DESC LIMIT 1");
assert(o1, "first order exists");
b = await say("g2", "vul hoyeche, black 34 hobe", { ...FULL("Black / 34", "inside"), cancel_order: true });
const pend2 = await db.q("SELECT * FROM orders WHERE status='pending'");
const canc = await db.one("SELECT * FROM orders WHERE id=?", [o1.id]);
assert(canc.status === "cancelled" && pend2.length === 1 && /Black/.test(pend2[0].items) && !/White/.test(pend2[0].items), "wrong order cancelled, corrected order separate " + JSON.stringify(pend2.map((x) => x.items)));
assert(txtOf(b).some((x) => /বাতিল/.test(x)), "cancel note sent");
console.log("cancel + corrected order ok");
await db.run("UPDATE orders SET status='shipped'");
b = await say("g3", "trouser nibo", { reply: "আপনার অর্ডার কনফার্ম হয়ে গেছে!", buy_intent: true });
assert(!/কনফার্ম হয়ে/.test(txtOf(b).join()) && (await db.q("SELECT * FROM orders WHERE status='pending'")).length === 0, "fake confirm blocked " + txtOf(b));
console.log("fake confirm blocked ok");
await db.run("DELETE FROM settings WHERE key LIKE 'draft_%'");
b = await say("g4", "trouser nibo", { reply: "ভালো পছন্দ! কোন রংটি নেবেন?", buy_intent: true, order_draft: { product: "Trouser" } });
b = await say("g5", "Black", { reply: "কোন সাইজ লাগবে?", buy_intent: true });
assert(qrOf(b).join() === "32,33,34", "tap captured without order_draft, size buttons " + qrOf(b));
console.log("tap capture ok");
// ===== info questions about colour / size: buttons match the question =====
await db.run("INSERT INTO products(owner_id,name,price,sku,images,variants,active,created_at,category) VALUES(?,?,?,?,?,?,1,?,?)", [uid, "Premium Shirt", 1200, "S1", "[]", JSON.stringify([{ color: "Brown", size: "M,L,XL,XXL" }, { color: "Navy", size: "M,L,XL" }, { color: "Olive", size: "L,XL" }]), db.now(), "Shirt"]);
await db.run("DELETE FROM settings WHERE key LIKE 'draft_%' OR key LIKE 'cards_%'");
const shirtId = (await db.one("SELECT id FROM products WHERE name='Premium Shirt'")).id; await db.set_setting(uid, `cards_${(await db.one("SELECT id FROM customers WHERE external_id='U1'")).id}`, [shirtId]);
b = await say("h1", "Ki ki colour ar ache vai?", { reply: "শার্টগুলো ব্রাউন, নেভি এবং অলিভ কালারে পাওয়া যাচ্ছে। কোন কালারটি আপনার পছন্দ?" });
assert(qrOf(b).join() === "Brown,Navy,Olive", "colour question -> colour buttons " + qrOf(b));
b = await say("h2", "Size ki ki ache?", { reply: "শার্টগুলো এম, এল, এক্সএল সাইজে পেয়ে যাবেন। কোন সাইজটি লাগবে বলুন?", quick_replies: ["Brown", "Navy", "Olive"] });
assert(qrOf(b).join() === "M,L,XL,XXL", "size question -> size buttons, no stale colours " + qrOf(b));
console.log("colour/size info buttons ok");
// ===== general product question -> product-name buttons; Bangla word -> card; card has no price =====
await db.run("DELETE FROM settings WHERE key LIKE 'draft_%' OR key LIKE 'cards_%'");
await db.run("UPDATE products SET description='নরম ফেব্রিক, আরামদায়ক, প্রতিদিনের জন্য দারুণ' WHERE name='Premium Shirt'");
b = await say("i1", "Amr kichu product lagto vai", { reply: "জি ভাই, বলুন কী ধরনের প্রোডাক্ট দেখতে চাচ্ছিলেন?" });
assert(qrOf(b).includes("Premium Shirt") && !qrOf(b).includes("Brown"), "product-name buttons, not colours " + qrOf(b));
b = await say("i2", "শার্ট", { reply: "আমাদের ক্যাজুয়াল শার্টগুলো খুবই আরামদায়ক। আপনার পছন্দের রঙ ও সাইজ বেছে নিতে পারেন:" });
const car9 = b.find((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic");
assert(car9 && car9.message.attachment.payload.elements.some((e) => /Shirt/.test(e.title)) && !car9.message.attachment.payload.elements.some((e) => /৳|দাম/.test(e.subtitle || "")), "Bangla word -> shirt card, no price " + JSON.stringify(b.map((x) => x.message)).slice(0, 400));
assert(!qrOf(b).length, "no option buttons while only browsing " + qrOf(b));
console.log("general question / Bangla card ok");
// ===== product word alone: qualities only + card, no colour question =====
await db.run("DELETE FROM settings WHERE key LIKE 'draft_%' OR key LIKE 'cards_%'");
b = await say("j1", "ট্রাউজার্স", { reply: "আমাদের ট্রাউজার্সগুলো বেশ আরামদায়ক ও সফট ফিনিশিংয়ের। আপনার কোন কালারটি পছন্দ?" });
const car8 = b.find((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic");
assert(car8 && car8.message.attachment.payload.elements.some((e) => /Trouser/.test(e.title)), "trouser card " + JSON.stringify(b.map((x) => x.message)).slice(0, 300));
assert(!/কালার/.test(txtOf(b).join()) && /আরামদায়ক/.test(txtOf(b).join()) && !qrOf(b).length, "qualities only " + txtOf(b));
console.log("product word -> qualities + card ok");
// ===== colour question without cards -> colour buttons; yes/no; payment =====
await db.run("DELETE FROM settings WHERE key LIKE 'draft_%'");
b = await say("k1", "ট্রাউজার্স", { reply: "আমাদের ট্রাউজার্সগুলো বেশ আরামদায়ক। আপনার কোন কালারটি পছন্দ?" });
assert(qrOf(b).join() === "White,Black", "colour question, cards already sent -> colour buttons " + qrOf(b));
b = await say("k2", "কনফার্ম", { reply: "সব ঠিক আছে। অর্ডারটি কনফার্ম করব?" });
assert(qrOf(b).join() === "হ্যাঁ,না", "yes/no buttons " + qrOf(b) + JSON.stringify(txtOf(b)));
b = await say("k3", "ok", { reply: "পেমেন্ট কীভাবে করবেন?" });
assert(qrOf(b).includes("বিকাশ"), "payment buttons " + qrOf(b));
console.log("colour / yes-no / payment buttons ok");
// ===== card once per sale; again when asked / after an order; no stripped text when no card goes =====
await db.run("UPDATE orders SET status='shipped'"); await db.run("DELETE FROM settings WHERE key LIKE 'draft_%' OR key LIKE 'cards_%'");
const hasCard = (bb) => bb.some((x) => x.message && x.message.attachment && x.message.attachment.payload.template_type === "generic");
b = await say("m1", "ট্রাউজার্স", { reply: "আমাদের ট্রাউজার্স আরামদায়ক।", show_products: [(await db.one("SELECT id FROM products WHERE name='Trouser'")).id] });
assert(hasCard(b), "first time: card");
const tid = (await db.one("SELECT id FROM products WHERE name='Trouser'")).id;
b = await say("m2", "trouser er details bolen", { reply: "ট্রাউজার্সটি নরম ফেব্রিকের, দাম ৳900। বাকি সব বিস্তারিত কার্ডে দেখে নিন।", show_products: [tid] });
assert(!hasCard(b) && /৳900/.test(txtOf(b).join()), "same sale, same product: no card, full text kept " + txtOf(b));
b = await say("m3", "ট্রাউজার্সের কার্ড আবার দিন", { reply: "জি, এই নিন।", show_products: [tid] });
assert(hasCard(b), "customer asks again: card again");
b = await say("m4", "order", FULL("White / 32", "inside"));
b = await say("m5", "ট্রাউজার্স", { reply: "আমাদের ট্রাউজার্স আরামদায়ক।", show_products: [tid] });
assert(hasCard(b), "after an order the card may go again");
console.log("card once per sale ok");
// ===== stale draft from an old, unfinished order must not block the product-name buttons =====
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%'");
await db.set_setting(uid, `draft_${(await db.one("SELECT id FROM customers WHERE external_id='U1'")).id}`, { product: "Trouser", option1: "White", _t: 1 });
b = await say("n1", "Vai amr kichu product lagto", { reply: "অবশ্যই, আমাদের কাছে শার্ট, ট্রাউজার্স এবং ক্যাপ রয়েছে। আপনি কোন ধরনের প্রোডাক্ট খুঁজছেন?" });
assert(qrOf(b).includes("Premium Shirt") && qrOf(b).includes("Trouser"), "product-name buttons despite old draft " + qrOf(b));
b = await say("n2", "Vai amr kichu product lagto", { reply: "অবশ্যই, আমাদের কাছে শার্ট, ট্রাউজার্স এবং ক্যাপ রয়েছে। আপনি কোন ধরনের প্রোডাক্ট খুঁজছেন?", buy_intent: true });
assert(qrOf(b).includes("Premium Shirt"), "product-name buttons also when AI marks buy_intent " + qrOf(b));
console.log("stale draft ok");
// ===== misspelled word / reply-only product mention -> card =====
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%' OR key LIKE 'draft_%'");
b = await say("o1", "Shart lagto", { reply: "আমাদের কাছে খুব আরামদায়ক ও প্রিমিয়াম কোয়ালিটির ক্যাজুয়াল শার্ট আছে। কোন কালারের পছন্দ?" });
assert(hasCard(b) && !qrOf(b).length && !/কালার/.test(txtOf(b).join()), "'Shart lagto' -> shirt card, no colour question " + JSON.stringify(b.map((x) => x.message)).slice(0, 300));
await db.run("DELETE FROM settings WHERE key LIKE 'cards_%'");
b = await say("o2", "ei ta ki?", { reply: "শার্টগুলো খুব আরামদায়ক, প্রতিদিনের জন্য ভালো।" });
assert(hasCard(b), "reply names only shirt -> card");
console.log("misspelling card ok");
// ===== a new customer that re-uses an old id must not inherit its card / draft memory =====
const nextId = (await db.one("SELECT COALESCE(MAX(id),0)+1 n FROM customers")).n;
await db.set_setting(uid, `cards_${nextId}`, [(await db.one("SELECT id FROM products WHERE name='Premium Shirt'")).id]);
await db.set_setting(uid, `draft_${nextId}`, { product: "Trouser", option1: "White", _t: db.now() });
await run(() => eng.on_inbound(conn, "facebook", "U-NEW", { mid: "z1", type: "text", text: "Shart lagto" }));
assert(hasCard(fbBodies()), "new customer with a re-used id still gets the shirt card " + JSON.stringify(fbBodies().map((x) => x.message)).slice(0, 200));
const dr = await db.get_setting(uid, `draft_${nextId}`, {});
assert(!dr.option1 && dr.product !== "Trouser", "old draft of a re-used id must be wiped: " + JSON.stringify(dr));
console.log("re-used id ok");
// ===== saved contact details are confirmed, not asked again =====
await db.run("UPDATE orders SET status='shipped'"); await db.run("DELETE FROM settings WHERE key LIKE 'draft_%' OR key LIKE 'cards_%'");
await db.run("UPDATE customers SET phone='01712345678', address='House 5, Bogura Sadar', name='Karim' WHERE external_id='U1'");
const ST = { buy_intent: true, order_draft: { product: "Trouser", option1: "White", option2: "33", qty: 1, zone: "inside" } };
b = await say("p1", "ok nibo", { reply: "আপনার নাম, মোবাইল নম্বর ও ঠিকানা দিন", ...ST });
assert(qrOf(b).join() === "হ্যাঁ, এই ঠিকানায়,নতুন ঠিকানা" && /House 5/.test(txtOf(b).join()), "asks to confirm the saved address " + JSON.stringify(b.map((x) => x.message)).slice(0, 300));
b = await say("p2", "হ্যাঁ, এই ঠিকানায়", { reply: "ok" });
const po = await db.one("SELECT * FROM orders WHERE status='pending' ORDER BY id DESC LIMIT 1");
assert(po && /House 5/.test(po.address) && /Trouser/.test(po.items) && /White/.test(po.items), "order made with the saved address " + JSON.stringify(po));
await db.run("UPDATE orders SET status='shipped'"); await db.run("DELETE FROM settings WHERE key LIKE 'draft_%'");
b = await say("p3", "nibo", { reply: "ঠিকানা দিন", ...ST });
b = await say("p4", "নতুন ঠিকানা", { reply: "দিন" });
assert(/নতুন ঠিকানা/.test(txtOf(b).join()) && !qrOf(b).length, "asks for new details " + txtOf(b));
b = await say("p5", "Rina, 01911112222, Flat 4 Road 3 Gulshan Dhaka", { reply: "ok", buy_intent: true, order: { items: [{ product: "Trouser", variant: "White / 33", qty: 1, price: 0 }], delivery_zone: "inside", name: "Rina", phone: "01911112222", address: "Flat 4 Road 3 Gulshan Dhaka" } });
const po2 = await db.one("SELECT * FROM orders WHERE status='pending' ORDER BY id DESC LIMIT 1");
assert(po2 && /Gulshan/.test(po2.address), "order with the NEW address " + JSON.stringify(po2));
console.log("saved contact confirm ok");
// pairing question after an order: no card of the ordered product
b = await say("p6", "ei trouser er sathe kon shirt manabe?", { reply: "সাদা প্যান্টের সাথে নেভি শার্ট দারুণ লাগবে।", intent: "recommend", show_products: [(await db.one("SELECT id FROM products WHERE name='Trouser'")).id] });
assert(!hasCard(b) && /নেভি/.test(txtOf(b).join()), "pairing advice: text only, no card " + JSON.stringify(b.map((x) => x.message)).slice(0, 200));
// asks about the ordered product -> card again
b = await say("p7", "trouser ta somporke ektu janan", { reply: "ট্রাউজারটা নরম ফেব্রিকের।", intent: "product_info", show_products: [(await db.one("SELECT id FROM products WHERE name='Trouser'")).id] });
assert(hasCard(b), "asks about the ordered product -> card");
console.log("pairing / ordered product card ok");
// ===== stray buttons never travel with a statement; leaving customer gets a real answer =====
await db.run("UPDATE orders SET status='shipped'"); await db.run("DELETE FROM settings WHERE key LIKE 'draft_%'");
b = await say("q1", "ok", { reply: "ঠিক আছে ভাই, দেখে নিন। ভালো থাকবেন!", quick_replies: ["হ্যাঁ", "না"] });
assert(!qrOf(b).length, "statement carries no buttons " + qrOf(b));
let leaveCalls = 0;
b = await say("q2", "pore janabo, onno dokan e dekhi", (body) => { leaveCalls++; return /IMPORTANT NOW/.test(body) ? { reply: "অবশ্যই ভাই, দেখে নেওয়াই ভালো। আমাদের ট্রাউজারের ফেব্রিক নরম, রোজ পরার জন্য আরামদায়ক। ভালো লাগলে বলবেন, আমরা আছি।" } : { reply: "ঠিক আছে ভাই, সমস্যা নেই। ভালো থাকবেন!" }; });
assert(leaveCalls >= 2 && /ফেব্রিক/.test(txtOf(b).join()) && !/ভালো থাকবেন/.test(txtOf(b).join()), "leaving customer got a persuasive answer " + txtOf(b) + " calls " + leaveCalls);
AIOUT = {};
console.log("buttons guard + leaving customer ok");
process.exit(0);