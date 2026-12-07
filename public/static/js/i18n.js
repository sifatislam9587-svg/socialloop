/* English <-> Bangla switcher. Default English. Translates the live DOM (text, placeholder, title). */
(function () {
  const KEY = 'sl_lang';
  let lang = 'en';
  try { lang = localStorage.getItem(KEY) === 'bn' ? 'bn' : 'en'; } catch (e) {}
  const D = () => window.SL_BN || {};
  const MON = { Jan: 'জানুয়ারি', Feb: 'ফেব্রুয়ারি', Mar: 'মার্চ', Apr: 'এপ্রিল', May: 'মে', Jun: 'জুন', Jul: 'জুলাই', Aug: 'আগস্ট', Sep: 'সেপ্টেম্বর', Oct: 'অক্টোবর', Nov: 'নভেম্বর', Dec: 'ডিসেম্বর' };
  const U = { s: 'সে.', m: 'মি.', h: 'ঘ.', d: 'দিন', w: 'সপ্তাহ', y: 'বছর' };
  const DG = '০১২৩৪৫৬৭৮৯';
  const bn = (x) => String(x).replace(/\d/g, (d) => DG[d]);
  const PAT = [
    [/^(\d+) models?$/, (m) => `${bn(m[1])}টি মডেল`],
    [/^(\d+) connected$/, (m) => `${bn(m[1])}টি কানেক্টেড`],
    [/^(\d+) in stock$/, (m) => `${bn(m[1])}টি স্টকে আছে`],
    [/^(\d+) days? left$/, (m) => `${bn(m[1])} দিন বাকি`],
    [/^(\d+) months?$/, (m) => `${bn(m[1])} মাস`],
    [/^(\d+) months? · save (\d+)%$/, (m) => `${bn(m[1])} মাস · ${bn(m[2])}% সাশ্রয়`],
    [/^(\d+) characters$/, (m) => `${bn(m[1])} অক্ষর`],
    [/^(\d+)–(\d+) of (\d+)$/, (m) => `${bn(m[3])}টির মধ্যে ${bn(m[1])}–${bn(m[2])}`],
    [/^(\d+)\/(\d+) accounts healthy$/, (m) => `${bn(m[1])}/${bn(m[2])} অ্যাকাউন্ট সুস্থ`],
    [/^(\d+) \/ (\d+) accounts$/, (m) => `${bn(m[1])} / ${bn(m[2])} অ্যাকাউন্ট`],
    [/^(\d+) accounts connected$/, (m) => `${bn(m[1])}টি অ্যাকাউন্ট কানেক্টেড`],
    [/^(\d+(?:\.\d+)?) pts$/, (m) => `${bn(m[1])} পয়েন্ট`],
    [/^(\d+)([smhdwy])$/, (m) => `${bn(m[1])}${U[m[2]]}`],
    [/^(\d+)([smhdwy]) ago$/, (m) => `${bn(m[1])}${U[m[2]]} আগে`],
    [/^Last event (\d+)([smhdwy]) ago(.*)$/, (m) => `শেষ ইভেন্ট ${bn(m[1])}${U[m[2]]} আগে${m[3]}`],
    [/^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})(.*)$/, (m) => `${bn(m[1])} ${MON[m[2]]} ${bn(m[3])}${m[4]}`.replace(/AM/, 'পূর্বাহ্ণ').replace(/PM/, 'অপরাহ্ণ')],
    [/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})$/, (m) => `${bn(m[2])} ${MON[m[1]]}`],
    [/^#?(SL\d+) · (\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/, (m) => `#${m[1]} · ${bn(m[2])} ${MON[m[3]]}`],
    [/^(.+?) ×(\d+)$/, (m) => `${m[1]} ×${bn(m[2])}`],
    [/^Connected: (.+)$/, (m) => `কানেক্টেড: ${m[1]}`],
    [/^Status → (.+)$/, (m) => `স্ট্যাটাস → ${tr(m[1])}`],
    [/^AI asked for human help — (.+)$/, (m) => `AI মানুষের সাহায্য চেয়েছে — ${m[1]}`],
    [/^(\d+) tokens used · (\d+) AI calls?$/, (m) => `${bn(m[1])} টোকেন ব্যবহৃত · ${bn(m[2])} AI কল`],
    [/^Urban Threads · (.+)$/, (m) => `Urban Threads · ${tr(m[1])}`],
    [/^(.+) · (\d+) variants?$/, (m) => `${tr(m[1])} · ${bn(m[2])}টি ভ্যারিয়েন্ট`],
    [/^Bot turned (on|off)$/i, (m) => m[1].toLowerCase() === 'on' ? 'বট চালু হয়েছে' : 'বট বন্ধ হয়েছে'],
    [/^Showing (\d+)–(\d+) of (\d+)$/, (m) => `${bn(m[3])}টির মধ্যে ${bn(m[1])}–${bn(m[2])} দেখাচ্ছে`],
    [/^(\d+) selected$/, (m) => `${bn(m[1])}টি নির্বাচিত`],
    [/^Delete (\d+) (.+)\?$/, (m) => `${bn(m[1])}টি ${tr(m[2])} ডিলিট করবেন?`],
    [/^Last (\d+) days$/, (m) => `শেষ ${bn(m[1])} দিন`],
    [/^(\d+) orders?$/, (m) => `${bn(m[1])}টি অর্ডার`],
    [/^(\d+) customers?$/, (m) => `${bn(m[1])}জন কাস্টমার`],
    [/^(\d+) messages?$/, (m) => `${bn(m[1])}টি মেসেজ`],
    [/^(\d+) products?$/, (m) => `${bn(m[1])}টি প্রোডাক্ট`],
  ];
  function tr(s) {
    const t = s.trim(); if (!t) return s;
    const d = D(); if (Object.prototype.hasOwnProperty.call(d, t)) return d[t];
    for (const [re, fn] of PAT) { const m = t.match(re); if (m) return fn(m); }
    return s;
  }
  const orig = new WeakMap(); // text node -> {en, bn}
  const ATTRS = ['placeholder', 'title', 'aria-label'];
  let busy = false;
  const SKIP = /^(SCRIPT|STYLE|CODE|PRE|TEXTAREA|NOSCRIPT)$/;
  function doText(n) {
    if (n.parentNode && SKIP.test(n.parentNode.nodeName)) return;
    if (n.parentNode && n.parentNode.closest && n.parentNode.closest('[data-notr],.codebox,.mono,[contenteditable]')) return;
    const rec = orig.get(n);
    if (lang === 'bn') {
      if (rec && n.data === rec.bn) return;
      const en = n.data, t = en.trim(); if (!t) return;
      const out = tr(en); if (out === en) { orig.delete(n); return; }
      const lead = en.match(/^\s*/)[0], trail = en.match(/\s*$/)[0];
      const b = lead + out + trail; orig.set(n, { en, bn: b }); n.data = b;
    } else if (rec) { if (n.data === rec.bn) n.data = rec.en; orig.delete(n); }
  }
  function doAttrs(el) {
    if (!el.getAttribute || el.closest('[data-notr]')) return;
    for (const a of ATTRS) {
      const v = el.getAttribute(a), k = 'data-en-' + a;
      if (lang === 'bn') {
        const prev = el.getAttribute(k);
        if (prev !== null && v === el.__bn_ && el.__bn_ !== undefined && el.__bnA_ === a) continue;
        if (!v) continue; const o = tr(v); if (o !== v) { el.setAttribute(k, v); el.setAttribute(a, o); }
      } else { const e = el.getAttribute(k); if (e !== null) { el.setAttribute(a, e); el.removeAttribute(k); } }
    }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1 && root.nodeType !== 11) return;
    if (root.nodeType === 1) doAttrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) { n.nodeType === 3 ? doText(n) : doAttrs(n); }
  }
  const mo = new MutationObserver((ms) => {
    if (busy) return; busy = true;
    try {
      for (const m of ms) {
        if (m.type === 'characterData') { const rec = orig.get(m.target); if (!(rec && m.target.data === rec.bn)) { orig.delete(m.target); doText(m.target); } }
        else if (m.type === 'attributes') { if (!/^data-en-/.test(m.attributeName)) { const el = m.target, k = 'data-en-' + m.attributeName; if (lang === 'bn' && el.getAttribute(k) !== null && el.getAttribute(m.attributeName) !== tr(el.getAttribute(k))) el.removeAttribute(k); doAttrs(el); } }
        else m.addedNodes.forEach((x) => walk(x));
      }
      ensureSwitch();
    } finally { busy = false; }
  });
  function flagUS(h = 14) { return `<svg width="${Math.round(h * 1.5)}" height="${h}" viewBox="0 0 30 20" style="border-radius:3px;flex:none"><rect width="30" height="20" fill="#fff"/>${[0, 2, 4, 6, 8, 10, 12].map((i) => `<rect y="${i * 20 / 13}" width="30" height="${20 / 13}" fill="#b22234"/>`).join('')}<rect width="13" height="10.8" fill="#3c3b6e"/>${[1, 2, 3, 4].map((r) => [1, 2, 3, 4, 5].map((c) => `<circle cx="${c * 2.2 - 0.4 + (r % 2 ? 0 : 0)}" cy="${r * 2.1 + 0.4}" r=".55" fill="#fff"/>`).join('')).join('')}</svg>`; }
  function flagBD(h = 14) { return `<svg width="${Math.round(h * 1.5)}" height="${h}" viewBox="0 0 30 20" style="border-radius:3px;flex:none"><rect width="30" height="20" fill="#006a4e"/><circle cx="13.5" cy="10" r="5.6" fill="#f42a41"/></svg>`; }
  window.SL_FLAGS = { us: flagUS, bd: flagBD };
  function ensureSwitch() {
    const bell = document.getElementById('bellbtn'); if (!bell || document.getElementById('langsw')) return;
    const w = document.createElement('div'); w.id = 'langsw'; w.className = 'langsw'; w.setAttribute('data-notr', '');
    w.innerHTML = `<button type="button" data-l="en" title="English">${flagUS(14)}<span>EN</span></button><button type="button" data-l="bn" title="বাংলা">${flagBD(14)}<span>BN</span></button>`;
    bell.parentNode.parentNode.insertBefore(w, bell.parentNode);
    w.addEventListener('click', (e) => { const b = e.target.closest('[data-l]'); if (b) setLang(b.dataset.l); });
    paint();
  }
  function paint() { document.querySelectorAll('#langsw [data-l]').forEach((b) => b.classList.toggle('on', b.dataset.l === lang)); document.documentElement.lang = lang === 'bn' ? 'bn' : 'en'; document.body && document.body.classList.toggle('lang-bn', lang === 'bn'); }
  function setLang(l) {
    lang = l === 'bn' ? 'bn' : 'en'; try { localStorage.setItem(KEY, lang); } catch (e) {}
    busy = true; try { walk(document.body); } finally { busy = false; } paint();
    window.dispatchEvent(new Event('sl-lang'));
  }
  window.SL_I18N = { get lang() { return lang; }, set: setLang, t: (s) => (lang === 'bn' ? tr(s) : s) };
  function start() { mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS }); busy = true; try { walk(document.body); ensureSwitch(); } finally { busy = false; } paint(); }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
