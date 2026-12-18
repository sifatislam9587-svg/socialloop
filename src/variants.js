import * as db from "./lib/db.js";
export const _split2 = (x) => String(x || "").split(/[,،|]/).map((t) => t.trim()).filter(Boolean);
export const _lc = (x) => String(x || "").trim().toLowerCase();
/** A product's options, whatever the business: option 1 (colour / weight / model / pack ...) and option 2 (size / ...). */
export function variant_groups(p) {
  const rows = db.jl(p.variants, []) || [];
  const o1 = [], by = {}, rowprice = [];
  for (const v of rows) {
    const a = String(v.color || "").trim(), bs = _split2(v.size);
    if (a && !o1.includes(a)) o1.push(a);
    by[a] = by[a] || [];
    for (const b of bs) if (!by[a].includes(b)) by[a].push(b);
    if (Number(v.price) > 0) rowprice.push({ a, bs, price: Number(v.price) });
  }
  const o2For = (a) => (a && by[a]) ? by[a] : [...new Set(Object.values(by).flat())];
  const priceOf = (a, b) => { const r = rowprice.find((x) => _lc(x.a) === _lc(a) && (!x.bs.length || x.bs.some((y) => _lc(y) === _lc(b)))) || rowprice.find((x) => !x.a && x.bs.some((y) => _lc(y) === _lc(b))); return r ? r.price : 0; };
  return { o1, by, o2For, priceOf, has: o1.length > 0 || Object.values(by).some((l) => l.length) };
}
export const _pick = (val, list) => { const v = _lc(val); if (!v) return ""; return list.find((x) => _lc(x) === v) || list.find((x) => _lc(x).includes(v) || v.includes(_lc(x))) || ""; };
