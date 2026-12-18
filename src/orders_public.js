// Public pages that need no login: order status /o/<ref>, product page + buy form /p/<ref>.
// Refs are "<id in base36>-<12 hex HMAC>" so they cannot be guessed and need no extra database column.
import * as db from "./lib/db.js";
import * as security from "./lib/security.js";
import * as channels from "./channels.js";
import * as storage from "./lib/storage.js";
import { env } from "./lib/runtime.js";
import { variant_groups } from "./variants.js";

const te = new TextEncoder();
async function hmac(msg) {
  const key = await crypto.subtle.importKey("raw", te.encode("order-link:" + security.SECRET()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, te.encode(msg)));
  return [...sig.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function order_ref(id) { return `${Number(id).toString(36)}-${await hmac("order:" + id)}`; }
export async function order_link(id) {
  const base = await channels.public_base();
  return base ? `${base}/o/${await order_ref(id)}` : "";
}
export async function order_from_ref(ref) {
  const m = /^([0-9a-z]+)-([0-9a-f]{12})$/.exec(String(ref || ""));
  if (!m) return null;
  const id = parseInt(m[1], 36);
  if (!id || (await hmac("order:" + id)) !== m[2]) return null;
  return db.one("SELECT * FROM orders WHERE id=?", [id]);
}
// product ref carries the customer id too (so a web order can be linked back to the chat)
export async function product_link(pid, cid = 0) {
  const base = await channels.public_base();
  return base ? `${base}/p/${Number(pid).toString(36)}.${Number(cid || 0).toString(36)}-${await hmac(`product:${pid}:${cid || 0}`)}` : "";
}
export async function product_from_ref(ref) {
  const m = /^([0-9a-z]+)\.([0-9a-z]+)-([0-9a-f]{12})$/.exec(String(ref || ""));
  if (!m) return null;
  const pid = parseInt(m[1], 36), cid = parseInt(m[2], 36);
  if (!pid || (await hmac(`product:${pid}:${cid}`)) !== m[3]) return null;
  const p = await db.one("SELECT * FROM products WHERE id=? AND active=1", [pid]);
  return p ? { p, cid } : null;
}

/** Shop name + logo + "chat with us" address for the page the customer talked to. */
export async function shop_info(owner, cid = 0) {
  const b = (await db.get_setting(owner, "business")) || {};
  let conn = null;
  if (cid) { const cu = await db.one("SELECT conn_id FROM customers WHERE id=? AND owner_id=?", [cid, owner]); if (cu && cu.conn_id) conn = await db.one("SELECT * FROM connections WHERE id=?", [cu.conn_id]); }
  if (!conn) conn = await db.one("SELECT * FROM connections WHERE owner_id=? AND status='active' ORDER BY id LIMIT 1", [owner]);
  let name = b.shop && b.shop !== "My Shop" ? b.shop : (conn && conn.name) || b.shop || "Our shop";
  let logo = "/static/img/logo.svg", chat = "";
  if (conn && conn.platform === "facebook" && conn.external_id) { logo = `https://graph.facebook.com/${conn.external_id}/picture?type=square&width=200&height=200`; chat = `https://m.me/${conn.external_id}`; }
  else if (conn && conn.platform === "instagram" && conn.name) chat = `https://ig.me/m/${String(conn.name).replace(/^@/, "")}`;
  return { name, logo, chat };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "৳" + (Math.round(Number(n || 0) * 100) / 100).toLocaleString("en-US");
const STEPS = ["Received", "Packed", "On the way", "Delivered"];
function stepOf(st) {
  if (["delivered", "completed"].includes(st)) return 3;
  if (st === "shipped") return 2;
  if (["processing", "confirmed"].includes(st)) return 1;
  return 0;
}
const absImg = (base, r) => (String(r).startsWith("http") ? r : `${base}/media/${r}`);

const BASE_CSS = `*{box-sizing:border-box}body{margin:0;min-height:100vh;background:linear-gradient(160deg,#dbe6ff,#eef2ff 45%,#e0f4ff);font:15px/1.55 system-ui,-apple-system,"Segoe UI","Noto Sans Bengali",sans-serif;color:#15204a;padding:14px}
.card{max-width:480px;margin:0 auto;background:#fff;border-radius:22px;overflow:hidden;box-shadow:0 24px 60px -30px rgba(52,84,209,.55)}
.top{background:linear-gradient(135deg,#4f6ef7,#3b8cff);color:#fff;padding:16px 20px;display:flex;align-items:center;gap:12px}
.top img{width:46px;height:46px;border-radius:50%;object-fit:cover;background:#fff;border:2px solid #fff;flex:none}
.top h1{margin:0;font-size:18px;line-height:1.2}.top small{opacity:.85;display:block;font-size:11.5px;letter-spacing:.06em;text-transform:uppercase}.top .no{margin-left:auto;text-align:right;font-size:20px;font-weight:800}
.lbl{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#7a84ad;font-weight:700;margin:16px 0 6px}
.foot{text-align:center;padding:14px 22px 22px;color:#7a84ad;font-size:13px}.foot b{color:#15204a}`;

export async function render_page(o) {
  const si = await shop_info(o.owner_id, o.customer_id || 0);
  const base = await channels.public_base();
  const items = db.jl(o.items, []) || [];
  const dead = ["cancelled", "returned", "cancel_request"].includes(o.status);
  const step = stepOf(o.status);
  const d = new Date((o.created_at || 0) * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Dhaka" });
  const track = dead
    ? `<div class="dead">This order is ${esc(String(o.status).replace(/_/g, " "))}.</div>`
    : `<div class="steps">${STEPS.map((s, i) => `<div class="st ${i <= step ? "on" : ""}"><i></i><span>${s}</span></div>`).join("")}</div>`;
  const rows = [];
  for (const i of items) {
    const nm = i.name || i.product || "Item";
    const p = await db.one("SELECT images FROM products WHERE owner_id=? AND LOWER(name)=LOWER(?)", [o.owner_id, nm]);
    const im = p ? (db.jl(p.images, []) || [])[0] : null;
    const v = i.variant ? ` · ${esc(i.variant)}` : "";
    const q = Number(i.qty || 1), pr = Number(i.price || 0);
    rows.push(`<div class="row">${im ? `<img src="${esc(absImg(base, im))}" alt="">` : `<span class="ph"></span>`}<div class="g"><b>${esc(nm)}</b><small>${q} × ${money(pr)}${v}</small></div><b>${money(q * pr)}</b></div>`);
  }
  const pay = o.payment_status === "paid" ? "Paid" : "Cash on delivery";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Order ${esc(o.order_no)} — ${esc(si.name)}</title><meta name="robots" content="noindex">
<link rel="icon" href="/static/img/logo.svg" type="image/svg+xml">
<style>${BASE_CSS}
.body{padding:18px 20px}.steps{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:4px}.st{text-align:center;font-size:12px;color:#9aa3c7}.st i{display:block;height:5px;border-radius:5px;background:#e3e8fb;margin-bottom:6px}
.st.on{color:#2f4fe0;font-weight:700}.st.on i{background:linear-gradient(90deg,#4f6ef7,#3b8cff)}.dead{background:#fff1f1;color:#c0392b;border-radius:12px;padding:12px;font-weight:600}
.row{display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid #eef0fa}.row img,.row .ph{width:54px;height:54px;border-radius:12px;object-fit:cover;background:#eef2ff;flex:none}.row .g{flex:1}.row small{display:block;color:#7a84ad}
.tot{display:flex;justify-content:space-between;padding:5px 0;color:#55608a}.grand{background:#f1f4ff;border-radius:14px;padding:14px;margin-top:10px;display:flex;justify-content:space-between;align-items:center;font-size:18px;font-weight:800}
.grand small{display:block;font-size:12px;color:#7a84ad;font-weight:500}
</style></head><body><div class="card" id="inv">
<div class="top"><img src="${esc(si.logo.startsWith("http") ? si.logo : (base || "") + si.logo)}" alt=""><div><small>Order status</small><h1>${esc(si.name)}</h1></div><div class="no"><small>Order</small>${esc(o.order_no)}</div></div>
<div class="body">${track}<div style="color:#7a84ad;font-size:13px;margin-top:8px">Placed ${esc(d)}</div>
<div class="lbl">Deliver to</div><div><b>${esc(o.name || "")}</b><br>${esc(o.phone || "")}<br>${esc(o.address || "")}</div>
<div class="lbl">${items.length} item${items.length === 1 ? "" : "s"}</div>${rows.join("") || "<div class='row'><span>—</span></div>"}
<div class="tot" style="margin-top:8px"><span>Subtotal</span><span>${money(o.subtotal)}</span></div>
<div class="tot"><span>Delivery</span><span>${Number(o.delivery_charge) ? money(o.delivery_charge) : "Free"}</span></div>
${Number(o.discount) ? `<div class="tot"><span>Discount</span><span>−${money(o.discount)}</span></div>` : ""}
<div class="grand"><div>Total<small>${pay}</small></div><span>${money(o.total)}</span></div></div>
<div class="foot">Thank you for shopping with <b>${esc(si.name)}</b><br>Questions? Just reply in your chat with us.<br><small>Powered by Social Loop</small></div>
</div></body></html>`;
}

/** A real PNG of the invoice: a screenshot service renders our own order page; the picture is stored here and sent as a normal photo. */
export async function invoice_png(o) {
  const link = await order_link(o.id);
  if (!link) throw new Error("PUBLIC_URL is not set");
  const key = (env() || {}).MICROLINK_KEY;
  const q = new URLSearchParams({ url: link, screenshot: "true", meta: "false", element: "#inv", type: "png", "viewport.width": "520", "viewport.height": "900", "viewport.deviceScaleFactor": "2", waitUntil: "networkidle2", waitForTimeout: "800" });
  const r = await fetch("https://api.microlink.io/?" + q.toString(), { headers: key ? { "x-api-key": key } : {} });
  const j = await r.json().catch(() => ({}));
  const u = j && j.data && j.data.screenshot && j.data.screenshot.url;
  if (!u) throw new Error("screenshot service said: " + String((j && (j.message || j.status)) || r.status).slice(0, 160));
  const img = await fetch(u);
  const bytes = new Uint8Array(await img.arrayBuffer());
  if (bytes.length < 3000) throw new Error("screenshot was empty");
  const rel = `m/${o.owner_id}/invoice-${o.id}.png`;
  await storage.put(rel, bytes, "image/png");
  return rel;
}

// ---------------------------------------------------------------- product page
export async function render_product_page(p, cid = 0) {
  const si = await shop_info(p.owner_id, cid);
  const base = await channels.public_base();
  const imgs = (db.jl(p.images, []) || []).map((r) => absImg(base, r));
  const vars = (db.jl(p.variants, []) || []).map((v) => (typeof v === "string" ? v : [v.color, v.size, v.name, v.value].filter(Boolean).join(" / "))).filter(Boolean);
  const cmp = Number(p.compare_price) > Number(p.price) ? `<s>${money(p.compare_price)}</s>` : "";
  const desc = esc(p.description || "").replace(/\n/g, "<br>");
  const ref = (await product_link(p.id, cid)).split("/p/")[1] || "";
  const dc = Number(p.delivery_charge) || 0;
  const bz = (await db.get_setting(p.owner_id, "business")) || {};
  const zv = (k) => (bz[k] === "" || bz[k] === null || bz[k] === undefined || isNaN(Number(bz[k]))) ? null : Number(bz[k]);
  const ZIN = dc > 0 ? dc : zv("delivery_inside"), ZOUT = dc > 0 ? dc : zv("delivery_outside");
  const g = variant_groups(p);
  const VG = { o1: g.o1, by: g.by, rows: (db.jl(p.variants, []) || []).map((v) => ({ a: String(v.color || "").trim(), bs: String(v.size || "").split(/[,،|]/).map((x) => x.trim()).filter(Boolean), price: Number(v.price) || 0 })) };
  const logo = si.logo.startsWith("http") ? si.logo : (base || "") + si.logo;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(p.name)} — ${esc(si.name)}</title><meta name="robots" content="noindex">
<meta property="og:title" content="${esc(p.name)}">${imgs[0] ? `<meta property="og:image" content="${esc(imgs[0])}">` : ""}
<link rel="icon" href="/static/img/logo.svg" type="image/svg+xml">
<style>${BASE_CSS}
body{padding:0 0 92px;background:#eef2ff}.card{border-radius:0 0 22px 22px;max-width:520px}
.top{position:sticky;top:0;z-index:5}
.gal{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;background:#f1f4ff}.gal img{flex:none;width:100%;aspect-ratio:1/1;object-fit:cover;scroll-snap-align:center}
.cnt{text-align:center;font-size:12px;color:#7a84ad;padding:6px 0 0}
.body{padding:6px 20px 20px}h2{margin:8px 0 2px;font-size:22px}.code{color:#7a84ad;font-size:13px}.price{font-size:28px;font-weight:800;color:#2f4fe0;margin:6px 0}.price s{font-size:15px;color:#9aa3c7;font-weight:500;margin-left:8px}
.pill{display:inline-block;background:#eaf0ff;color:#2f4fe0;border-radius:20px;padding:3px 11px;font-size:12.5px;font-weight:600;margin:3px 6px 0 0}
.bar{position:fixed;left:0;right:0;bottom:0;z-index:6;background:#fff;box-shadow:0 -10px 30px -18px rgba(52,84,209,.5);padding:12px 14px;display:flex;gap:10px;max-width:520px;margin:0 auto}
.btn{height:48px;border-radius:14px;font:700 15px inherit;font-family:inherit;border:0;cursor:pointer;display:flex;align-items:center;justify-content:center;text-decoration:none}
.ghost{flex:0 0 36%;background:#fff;border:1.5px solid #4f6ef7;color:#2f4fe0}.main{flex:1;background:linear-gradient(90deg,#7c3aed,#4f6ef7);color:#fff;box-shadow:0 10px 22px -12px rgba(99,102,241,.8)}
.ov{position:fixed;inset:0;background:rgba(15,23,60,.5);z-index:20;display:none;align-items:flex-end;justify-content:center}.ov.on{display:flex}
.sheet{background:#fff;width:100%;max-width:520px;border-radius:22px 22px 0 0;padding:18px 18px 22px;max-height:94vh;overflow:auto}
.sh-top{display:flex;gap:12px;align-items:center}.sh-top img{width:56px;height:56px;border-radius:12px;object-fit:cover}.sh-top b{display:block}.x{margin-left:auto;border:0;background:#eef2ff;width:36px;height:36px;border-radius:50%;font-size:18px;cursor:pointer}
.qty{display:flex;align-items:center;gap:6px;border:1.5px solid #dfe5fb;border-radius:14px;padding:4px}.qty button{width:34px;height:34px;border:0;background:#eef2ff;border-radius:10px;font-size:18px;cursor:pointer}.qty span{min-width:26px;text-align:center;font-weight:700}
.fl{display:block;font-size:13px;color:#55608a;margin:12px 0 5px;font-weight:600}.in{width:100%;border:1.5px solid #dfe5fb;border-radius:14px;padding:12px 14px;font:inherit;background:#f7f8ff}.in:focus{outline:0;border-color:#7c8cff;background:#fff}
.chips{display:flex;flex-wrap:wrap;gap:8px}.chips button{border:1.5px solid #dfe5fb;background:#fff;border-radius:12px;padding:9px 14px;font:600 14px inherit;font-family:inherit;color:#33406e;cursor:pointer}.chips button.on{background:linear-gradient(90deg,#7c3aed,#4f6ef7);color:#fff;border-color:transparent}
.seg{display:grid;grid-template-columns:1fr 1fr;border:1.5px solid #dfe5fb;border-radius:14px;padding:4px;gap:4px}.seg button{border:0;background:none;padding:11px;border-radius:11px;font:600 14px inherit;font-family:inherit;color:#55608a;cursor:pointer}.seg button.on{background:linear-gradient(90deg,#7c3aed,#4f6ef7);color:#fff}
.sum{display:flex;justify-content:space-between;color:#55608a;padding:4px 0}.tt{font-weight:800;font-size:18px;color:#15204a}.err{color:#c0392b;font-weight:600;margin-top:10px;display:none}
</style></head><body><div class="card">
<div class="top"><img src="${esc(logo)}" alt=""><div><h1>${esc(si.name)}</h1><small>Official shop page</small></div></div>
${imgs.length ? `<div class="gal" id="gal">${imgs.map((u) => `<img src="${esc(u)}" alt="${esc(p.name)}" loading="lazy">`).join("")}</div>${imgs.length > 1 ? `<div class="cnt" id="cnt">1 / ${imgs.length} · swipe</div>` : ""}` : ""}
<div class="body"><h2>${esc(p.name)}</h2>${p.sku ? `<div class="code">Code ${esc(p.sku)}</div>` : ""}<div class="price">${money(p.price)}${cmp}</div>
${Number(p.stock) > 0 ? `<span class="pill">In stock</span>` : ""}${p.brand ? `<span class="pill">${esc(p.brand)}</span>` : ""}${p.category ? `<span class="pill">${esc(p.category)}</span>` : ""}
${vars.length ? `<div class="lbl">Options</div>${vars.map((v) => `<span class="pill">${esc(v)}</span>`).join("")}` : ""}
${desc ? `<div class="lbl">Details</div><div>${desc}</div>` : ""}
<div class="lbl">Delivery</div><div>${dc ? `Delivery charge ${money(dc)}` : (ZIN !== null || ZOUT !== null) ? `Inside Dhaka ${money(ZIN || 0)} · Outside Dhaka ${money(ZOUT || 0)}` : "Delivery charge is confirmed by the shop"} · Cash on delivery</div></div>
<div class="foot">Powered by Social Loop</div></div>
<div class="bar">${si.chat ? `<a class="btn ghost" href="${esc(si.chat)}">Ask in chat</a>` : `<button class="btn ghost" onclick="history.back()">Back</button>`}<button class="btn main" id="buy">Buy Now · ${money(p.price)}</button></div>
<div class="ov" id="ov"><div class="sheet">
<div class="sh-top">${imgs[0] ? `<img src="${esc(imgs[0])}" alt="">` : ""}<div><b>${esc(p.name)}</b><span class="code">${p.sku ? "Code " + esc(p.sku) : ""}</span></div><button class="x" id="cl">×</button></div>
${g.o1.length > 1 ? `<label class="fl">Choose option</label><div class="chips" id="c1">${g.o1.map((x) => `<button type="button" data-v="${esc(x)}">${esc(x)}</button>`).join("")}</div>` : ""}
<div id="c2w" style="display:none"><label class="fl">Choose size / variant</label><div class="chips" id="c2"></div></div>
<div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px"><b>Quantity</b><div class="qty"><button id="mi">−</button><span id="q">1</span><button id="pl">+</button></div></div>
<label class="fl">Your name</label><input class="in" id="nm" autocomplete="name">
<label class="fl">Mobile number</label><input class="in" id="ph" inputmode="tel" autocomplete="tel" placeholder="01XXXXXXXXX">
<label class="fl">Delivery address</label><textarea class="in" id="ad" rows="2" autocomplete="street-address"></textarea>
<div class="seg" style="margin-top:12px"><button id="z1" class="on">Inside Dhaka</button><button id="z2">Outside Dhaka</button></div>
<div style="margin-top:14px"><div class="sum"><span>Product × <span id="q2">1</span></span><span id="sb">${money(p.price)}</span></div><div class="sum"><span>Delivery</span><span id="dl">${dc ? money(dc) : "Confirmed by the shop"}</span></div><div class="sum tt"><span>Total · Cash on delivery</span><span id="tt">${money(p.price)}${dc ? "" : " + delivery"}</span></div></div>
<div class="err" id="er"></div>
<button class="btn main" id="go" style="width:100%;margin-top:12px">Confirm order · ${money(p.price)}</button>
</div></div>
<script>
const P0=${Number(p.price) || 0},ZIN=${ZIN === null ? "null" : ZIN},ZOUT=${ZOUT === null ? "null" : ZOUT},REF=${JSON.stringify(ref)},VG=${JSON.stringify(VG).replace(/</g, "\\u003c")};let q=1,zone="inside",o1="",o2="";const $=(i)=>document.getElementById(i);
const dch=()=>{const v=zone==="outside"?ZOUT:ZIN;return v===null?null:v};
const pr=()=>{for(const r of VG.rows){if(r.price&&(!VG.o1.length||r.a===o1)&&(!r.bs.length||r.bs.indexOf(o2)>=0||(!o2&&r.bs.length===1)))return r.price}return P0};
const o2list=()=>{const l=VG.o1.length>1?(VG.by[o1]||[]):[...new Set(Object.keys(VG.by).flatMap((k)=>VG.by[k]))];return l};
const m=(n)=>"৳"+Math.round(n).toLocaleString("en-US");
function calc(){const P=pr(),D=dch();$("q").textContent=q;$("q2").textContent=q;$("sb").textContent=m(P*q);$("dl").textContent=D===null?"Confirmed by the shop":(D?m(D):"Free");$("tt").textContent=m(P*q+(D||0))+(D===null?" + delivery":"");$("go").textContent="Confirm order · "+m(P*q+(D||0));$("buy").textContent="Buy Now · "+m(P)}
function draw2(){const l=o2list(),w=$("c2w");if(l.length>1&&(VG.o1.length<2||o1)){w.style.display="block";$("c2").innerHTML=l.map((x)=>'<button type="button" data-v="'+x.replace(/"/g,"&quot;")+'" class="'+(x===o2?"on":"")+'">'+x+"</button>").join("")}else{w.style.display="none";if(l.length===1)o2=l[0]}}
if($("c1"))$("c1").onclick=(e)=>{const b=e.target.closest("button");if(!b)return;o1=b.dataset.v;o2="";[...$("c1").children].forEach((x)=>x.classList.toggle("on",x===b));draw2();calc()};
$("c2").onclick=(e)=>{const b=e.target.closest("button");if(!b)return;o2=b.dataset.v;draw2();calc()};
if(VG.o1.length===1)o1=VG.o1[0];draw2();
$("buy").onclick=()=>{$("ov").classList.add("on")};$("cl").onclick=()=>{$("ov").classList.remove("on")};
$("mi").onclick=()=>{if(q>1){q--;calc()}};$("pl").onclick=()=>{if(q<20){q++;calc()}};
$("z1").onclick=()=>{zone="inside";$("z1").className="on";$("z2").className="";calc()};$("z2").onclick=()=>{zone="outside";$("z2").className="on";$("z1").className="";calc()};calc();
const g=$("gal");if(g&&$("cnt"))g.onscroll=()=>{$("cnt").textContent=(Math.round(g.scrollLeft/g.clientWidth)+1)+" / ${imgs.length} · swipe"};
$("go").onclick=async()=>{const e=$("er");e.style.display="none";const b=$("go");b.disabled=true;b.style.opacity=.6;
 try{const r=await fetch("/api/public/order",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ref:REF,qty:q,zone,option1:o1,option2:o2,name:$("nm").value,phone:$("ph").value,address:$("ad").value})});
  const j=await r.json();if(!r.ok)throw new Error(j.error||"Something went wrong");location.href=j.url}
 catch(x){e.textContent=x.message;e.style.display="block";b.disabled=false;b.style.opacity=1}};
</script></body></html>`;
}
