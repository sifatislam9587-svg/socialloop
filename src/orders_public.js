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
</style></head><body><div class="card">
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
