// Public order link + status page (no login): /o/<ref>. The ref is "<id in base36>-<signature>", so it cannot be guessed
// and needs no extra database column.
import * as db from "./lib/db.js";
import * as security from "./lib/security.js";
import * as channels from "./channels.js";

const te = new TextEncoder();
async function sign(id) {
  const key = await crypto.subtle.importKey("raw", te.encode("order-link:" + security.SECRET()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, te.encode("order:" + id)));
  return [...sig.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function order_ref(id) { return `${Number(id).toString(36)}-${await sign(id)}`; }
export async function order_link(id) {
  const base = await channels.public_base();
  return base ? `${base}/o/${await order_ref(id)}` : "";
}
export async function order_from_ref(ref) {
  const m = /^([0-9a-z]+)-([0-9a-f]{12})$/.exec(String(ref || ""));
  if (!m) return null;
  const id = parseInt(m[1], 36);
  if (!id || (await sign(id)) !== m[2]) return null;
  return db.one("SELECT * FROM orders WHERE id=?", [id]);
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

export async function render_page(o) {
  const b = (await db.get_setting(o.owner_id, "business")) || {};
  const shop = b.shop || "Our shop";
  const items = db.jl(o.items, []) || [];
  const dead = ["cancelled", "returned", "cancel_request"].includes(o.status);
  const step = stepOf(o.status);
  const d = new Date((o.created_at || 0) * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Dhaka" });
  const track = dead
    ? `<div class="dead">This order is ${esc(String(o.status).replace(/_/g, " "))}.</div>`
    : `<div class="steps">${STEPS.map((s, i) => `<div class="st ${i <= step ? "on" : ""}"><i></i><span>${s}</span></div>`).join("")}</div>`;
  const rows = items.map((i) => {
    const nm = i.name || i.product || "Item";
    const v = i.variant ? ` <small>${esc(i.variant)}</small>` : "";
    const q = Number(i.qty || 1), pr = Number(i.price || 0);
    return `<div class="row"><div><b>${esc(nm)}</b>${v}<small>${q} × ${money(pr)}</small></div><b>${money(q * pr)}</b></div>`;
  }).join("");
  const pay = o.payment_status === "paid" ? "Paid" : "Cash on delivery";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Order ${esc(o.order_no)} — ${esc(shop)}</title><meta name="robots" content="noindex">
<link rel="icon" href="/static/img/logo.svg" type="image/svg+xml">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:linear-gradient(160deg,#dbe6ff,#eef2ff 45%,#e0f4ff);font:15px/1.5 system-ui,-apple-system,"Segoe UI","Noto Sans Bengali",sans-serif;color:#15204a;padding:18px}
.card{max-width:460px;margin:0 auto;background:#fff;border-radius:22px;overflow:hidden;box-shadow:0 24px 60px -30px rgba(52,84,209,.55)}
.top{background:linear-gradient(135deg,#4f6ef7,#3b8cff);color:#fff;padding:20px 22px;display:flex;justify-content:space-between;align-items:center;gap:12px}
.top h1{margin:0;font-size:20px}.top small{opacity:.85;display:block;font-size:12px;letter-spacing:.08em;text-transform:uppercase}.top .no{font-size:22px;font-weight:800;text-align:right}
.body{padding:20px 22px}.lbl{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#7a84ad;font-weight:700;margin:16px 0 6px}
.steps{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:6px}.st{text-align:center;font-size:12px;color:#9aa3c7}.st i{display:block;height:5px;border-radius:5px;background:#e3e8fb;margin-bottom:6px}
.st.on{color:#2f4fe0;font-weight:700}.st.on i{background:linear-gradient(90deg,#4f6ef7,#3b8cff)}.dead{background:#fff1f1;color:#c0392b;border-radius:12px;padding:12px;font-weight:600}
.row{display:flex;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid #eef0fa}.row small{display:block;color:#7a84ad;font-weight:400}
.tot{display:flex;justify-content:space-between;padding:6px 0;color:#55608a}.grand{background:#f1f4ff;border-radius:14px;padding:14px;margin-top:10px;display:flex;justify-content:space-between;font-size:18px;font-weight:800}
.grand small{display:block;font-size:12px;color:#7a84ad;font-weight:500}.foot{text-align:center;padding:16px 22px 22px;color:#7a84ad;font-size:13px}.foot b{color:#15204a}
</style></head><body><div class="card" id="inv">
<div class="top"><div><small>Order status</small><h1>${esc(shop)}</h1></div><div class="no"><small>Order</small>${esc(o.order_no)}</div></div>
<div class="body">${track}<div style="color:#7a84ad;font-size:13px;margin-top:8px">Placed ${esc(d)}</div>
<div class="lbl">Deliver to</div><div><b>${esc(o.name || "")}</b><br>${esc(o.phone || "")}<br>${esc(o.address || "")}</div>
<div class="lbl">Items</div>${rows || "<div class='row'><span>—</span></div>"}
<div class="tot"><span>Subtotal</span><span>${money(o.subtotal)}</span></div>
<div class="tot"><span>Delivery</span><span>${Number(o.delivery_charge) ? money(o.delivery_charge) : "Free"}</span></div>
${Number(o.discount) ? `<div class="tot"><span>Discount</span><span>−${money(o.discount)}</span></div>` : ""}
<div class="grand"><div>Total<small>${pay}</small></div><span>${money(o.total)}</span></div></div>
<div class="foot">Thank you for shopping with <b>${esc(shop)}</b><br>Questions? Just reply in your chat with us.<br><small>Powered by Social Loop</small></div>
</div></body></html>`;
}

// ---------------------------------------------------------------- product page  /p/<ref>
async function psign(id) {
  const key = await crypto.subtle.importKey("raw", te.encode("order-link:" + security.SECRET()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, te.encode("product:" + id)));
  return [...sig.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function product_link(id) {
  const base = await channels.public_base();
  return base ? `${base}/p/${Number(id).toString(36)}-${await psign(id)}` : "";
}
export async function product_from_ref(ref) {
  const m = /^([0-9a-z]+)-([0-9a-f]{12})$/.exec(String(ref || ""));
  if (!m) return null;
  const id = parseInt(m[1], 36);
  if (!id || (await psign(id)) !== m[2]) return null;
  return db.one("SELECT * FROM products WHERE id=? AND active=1", [id]);
}
/** URL of a PNG picture of the invoice, rendered by a public screenshot service from our own order page (Workers cannot draw images). */
export async function invoice_image_url(o) {
  const link = await order_link(o.id);
  if (!link) return "";
  return "https://api.microlink.io/?" + new URLSearchParams({ url: link, screenshot: "true", meta: "false", embed: "screenshot.url", element: "#inv", "viewport.width": "520", "viewport.height": "900", "viewport.deviceScaleFactor": "2", type: "png", waitUntil: "networkidle2" }).toString();
}
export async function render_product_page(p) {
  const b = (await db.get_setting(p.owner_id, "business")) || {};
  const shop = b.shop || "Our shop";
  const base = await channels.public_base();
  const imgs = (db.jl(p.images, []) || []).map((r) => (String(r).startsWith("http") ? r : `${base}/media/${r}`));
  const vars = (db.jl(p.variants, []) || []).map((v) => (typeof v === "string" ? v : v.name || v.value || "")).filter(Boolean);
  const cmp = Number(p.compare_price) > Number(p.price) ? `<s>${money(p.compare_price)}</s>` : "";
  const stock = p.stock === null || p.stock === undefined || Number(p.stock) > 0 ? "In stock" : "Out of stock";
  const desc = esc(p.description || "").replace(/\n/g, "<br>");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(p.name)} — ${esc(shop)}</title><meta name="robots" content="noindex">
<meta property="og:title" content="${esc(p.name)}">${imgs[0] ? `<meta property="og:image" content="${esc(imgs[0])}">` : ""}
<link rel="icon" href="/static/img/logo.svg" type="image/svg+xml">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:linear-gradient(160deg,#dbe6ff,#eef2ff 45%,#e0f4ff);font:15px/1.6 system-ui,-apple-system,"Segoe UI","Noto Sans Bengali",sans-serif;color:#15204a;padding:18px}
.card{max-width:520px;margin:0 auto;background:#fff;border-radius:22px;overflow:hidden;box-shadow:0 24px 60px -30px rgba(52,84,209,.55)}
.top{background:linear-gradient(135deg,#4f6ef7,#3b8cff);color:#fff;padding:18px 22px}.top h1{margin:0;font-size:20px}.top small{opacity:.85;font-size:12px;letter-spacing:.08em;text-transform:uppercase}
.main{width:100%;display:block;aspect-ratio:1/1;object-fit:cover;background:#f1f4ff}
.th{display:flex;gap:8px;padding:10px 14px;overflow-x:auto}.th img{width:64px;height:64px;border-radius:10px;object-fit:cover;cursor:pointer;border:2px solid transparent;flex:none}.th img.on{border-color:#4f6ef7}
.body{padding:8px 22px 22px}h2{margin:6px 0 4px;font-size:22px}.price{font-size:26px;font-weight:800;color:#2f4fe0}.price s{font-size:15px;color:#9aa3c7;font-weight:500;margin-left:8px}
.pill{display:inline-block;background:#eaf0ff;color:#2f4fe0;border-radius:20px;padding:3px 11px;font-size:12.5px;font-weight:600;margin:4px 6px 0 0}.ok{background:#e6f7ee;color:#15803d}
.lbl{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#7a84ad;font-weight:700;margin:18px 0 6px}
.foot{text-align:center;padding:14px 22px 22px;color:#7a84ad;font-size:13px}.foot b{color:#15204a}
</style></head><body><div class="card">
<div class="top"><small>Product</small><h1>${esc(shop)}</h1></div>
${imgs[0] ? `<img class="main" id="m" src="${esc(imgs[0])}" alt="${esc(p.name)}">` : ""}
${imgs.length > 1 ? `<div class="th">${imgs.map((u, i) => `<img src="${esc(u)}" class="${i ? "" : "on"}" onclick="m.src=this.src;document.querySelectorAll('.th img').forEach(x=>x.classList.toggle('on',x===this))">`).join("")}</div>` : ""}
<div class="body"><h2>${esc(p.name)}</h2><div class="price">${money(p.price)}${cmp}</div>
<span class="pill ${stock === "In stock" ? "ok" : ""}">${stock}</span>${p.sku ? `<span class="pill">Code ${esc(p.sku)}</span>` : ""}${p.brand ? `<span class="pill">${esc(p.brand)}</span>` : ""}${p.category ? `<span class="pill">${esc(p.category)}</span>` : ""}
${vars.length ? `<div class="lbl">Options</div>${vars.map((v) => `<span class="pill">${esc(v)}</span>`).join("")}` : ""}
${desc ? `<div class="lbl">Details</div><div>${desc}</div>` : ""}</div>
<div class="foot">To order, just reply in your chat with <b>${esc(shop)}</b><br><small>Powered by Social Loop</small></div>
</div></body></html>`;
}

