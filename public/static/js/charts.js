/* Tiny SVG chart kit: smooth area/line, sparkline, donut, bars. Animated, hoverable, dependency-free. */
(function () {
  const SL = window.SL, C = (SL.charts = {});
  const NS = 'http://www.w3.org/2000/svg';
  let uid = 0;
  const PAL = ['#ff7a00', '#ffc23d', '#111114', '#c5c9d3', '#ff4d1a', '#7c3aed'];
  C.palette = PAL;

  // Catmull-Rom → cubic Bézier smooth path
  function smooth(pts) {
    if (pts.length < 2) return pts.length ? `M${pts[0][0]},${pts[0][1]}` : '';
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2, t = 0.18;
      d += ` C${p1[0] + (p2[0] - p0[0]) * t},${p1[1] + (p2[1] - p0[1]) * t} ${p2[0] - (p3[0] - p1[0]) * t},${p2[1] - (p3[1] - p1[1]) * t} ${p2[0]},${p2[1]}`;
    }
    return d;
  }
  const nice = (max) => { if (max <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(max))); const n = max / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; };

  C.spark = (vals, color = '#ff7a00', w = 140, h = 60) => {
    vals = vals && vals.length > 1 ? vals : [0, 0];
    vals = vals.map((v, i, a) => { const w2 = [a[i - 1], v, a[i + 1]].filter((x) => x != null); return w2.reduce((x, y) => x + y, 0) / w2.length; });
    const id = 'sp' + ++uid, max = Math.max(...vals, 1), min = Math.min(...vals), rng = max - min || 1;
    const pts = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - 8 - ((v - min) / rng) * (h - 20)]);
    const d = smooth(pts);
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".38"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs><path d="${d} L${w},${h} L0,${h} Z" fill="url(#${id})" style="animation:areaIn 1.2s both"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" style="animation:drawLine 1.4s .1s var(--ease) forwards"/></svg>`;
  };

  /* area / line chart with hover */
  C.area = (host, o) => {
    const labels = o.labels || [], series = o.series || [], H = o.height || 260, W = Math.max(host.clientWidth, 320), padL = 60, padR = 12, padT = 14, padB = 28;
    const all = series.flatMap((s) => s.values), max = nice(Math.max(...all, 1) * 1.08), n = Math.max(labels.length, 2);
    const X = (i) => padL + (i / (n - 1)) * (W - padL - padR), Y = (v) => padT + (1 - v / max) * (H - padT - padB);
    const fmt = o.fmt || SL.compact, id = 'ar' + ++uid;
    let g = ''; for (let k = 0; k <= 4; k++) { const v = (max / 4) * k, y = Y(v); g += `<line x1="${padL}" x2="${W - padR}" y1="${y}" y2="${y}" stroke="#eef0f4" stroke-dasharray="${k ? '4 5' : '0'}"/><text x="${padL - 10}" y="${y + 4}" text-anchor="end" font-size="11" fill="#9aa1ae" font-weight="600">${o.axisFmt ? o.axisFmt(v) : fmt(v)}</text>`; }
    const step = Math.ceil(labels.length / (W < 520 ? 5 : 9)); let xl = '';
    labels.forEach((l, i) => { if (i % step === 0) xl += `<text x="${X(i)}" y="${H - 6}" text-anchor="middle" font-size="11" fill="#9aa1ae" font-weight="600">${l}</text>`; });
    let paths = '';
    series.forEach((s, si) => {
      const col = s.color || PAL[si], pts = s.values.map((v, i) => [X(i), Y(v)]), d = smooth(pts);
      paths += `<defs><linearGradient id="${id}${si}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity="${s.fill === false ? 0 : .28}"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>` +
        (s.fill === false ? '' : `<path d="${d} L${X(n - 1)},${H - padB} L${X(0)},${H - padB} Z" fill="url(#${id}${si})" style="animation:areaIn 1.3s both"/>`) +
        `<path d="${d}" fill="none" stroke="${col}" stroke-width="${s.w || 3}" stroke-linecap="round" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" style="animation:drawLine 1.5s var(--ease) forwards"/>`;
    });
    host.innerHTML = `<div class="chart"><svg viewBox="0 0 ${W} ${H}" height="${H}">${g}${xl}${paths}<line class="cl" y1="${padT}" y2="${H - padB}" stroke="#ff7a00" stroke-width="1.4" stroke-dasharray="4 4" opacity="0"/><g class="dots"></g><rect class="hit" x="${padL}" y="0" width="${W - padL - padR}" height="${H}" fill="transparent"/></svg><div class="ctip"></div></div>`;
    const svg = host.querySelector('svg'), tip = host.querySelector('.ctip'), cl = svg.querySelector('.cl'), dots = svg.querySelector('.dots');
    const move = (e) => {
      const r = svg.getBoundingClientRect(), px = ((e.touches ? e.touches[0].clientX : e.clientX) - r.left) * (W / r.width);
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - padL) / (W - padL - padR)) * (n - 1)))), x = X(i);
      cl.setAttribute('x1', x); cl.setAttribute('x2', x); cl.style.opacity = 1;
      dots.innerHTML = series.map((s, si) => `<circle cx="${x}" cy="${Y(s.values[i] || 0)}" r="5.5" fill="#fff" stroke="${s.color || PAL[si]}" stroke-width="3"/>`).join('');
      tip.innerHTML = `<small>${o.tipLabels ? o.tipLabels[i] : labels[i]}</small>` + series.map((s, si) => `${series.length > 1 ? `<span style="color:${s.color || PAL[si]}">●</span> ${s.name}: ` : ''}${(o.tipFmt || fmt)(s.values[i] || 0)}`).join('<br>');
      tip.style.left = (x / W) * r.width + 'px'; tip.style.top = (Y(Math.max(...series.map((s) => s.values[i] || 0))) / H) * r.height + 'px'; tip.style.opacity = 1;
    };
    const hit = svg.querySelector('.hit'); hit.onmousemove = move; hit.ontouchmove = move; hit.onmouseleave = () => { cl.style.opacity = 0; dots.innerHTML = ''; tip.style.opacity = 0; };
  };

  /* donut */
  C.donut = (host, items, o = {}) => {
    const size = o.size || 190, R = size / 2 - 14, r = R * 0.68, cx = size / 2, total = items.reduce((a, b) => a + b.value, 0) || 1, colors = o.colors || PAL;
    let a0 = -Math.PI / 2, paths = '';
    items.forEach((it, i) => {
      const frac = it.value / total, a1 = a0 + Math.max(frac, 0.0001) * Math.PI * 2 - (items.length > 1 ? 0.025 : 0), large = a1 - a0 > Math.PI ? 1 : 0;
      const P = (rad, a) => [cx + rad * Math.cos(a), cx + rad * Math.sin(a)];
      const [x0, y0] = P(R, a0), [x1, y1] = P(R, a1), [x2, y2] = P(r, a1), [x3, y3] = P(r, a0);
      paths += `<path class="seg" data-i="${i}" d="M${x0},${y0} A${R},${R} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r},${r} 0 ${large} 0 ${x3},${y3} Z" fill="${it.color || colors[i % colors.length]}" style="transform-origin:${cx}px ${cx}px;animation:fadeIn .6s ${i * 0.12}s both,donutIn .8s ${i * 0.12}s var(--ease) both;cursor:pointer;transition:transform .25s var(--ease)"/>`;
      a0 += frac * Math.PI * 2;
    });
    host.innerHTML = `<div class="donutwrap" style="width:${size}px;height:${size}px"><svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">${items.length && total > 0 ? paths : `<circle cx="${cx}" cy="${cx}" r="${(R + r) / 2}" fill="none" stroke="#eef0f4" stroke-width="${R - r}"/>`}</svg><div class="mid"><b>${o.center || ''}</b><span>${o.sub || ''}</span></div></div>`;
    const mid = host.querySelector('.mid'), b = mid.querySelector('b'), s = mid.querySelector('span');
    host.querySelectorAll('.seg').forEach((p) => {
      p.onmouseenter = () => { const it = items[+p.dataset.i]; p.style.transform = 'scale(1.045)'; b.textContent = o.fmt ? o.fmt(it.value) : it.value; s.textContent = it.name; };
      p.onmouseleave = () => { p.style.transform = ''; b.innerHTML = o.center || ''; s.textContent = o.sub || ''; };
    });
  };
  if (!document.getElementById('donutKF')) { const st = document.createElement('style'); st.id = 'donutKF'; st.textContent = '@keyframes donutIn{from{transform:rotate(-40deg) scale(.85)}to{transform:none}}'; document.head.appendChild(st); }

  /* vertical bars */
  C.bars = (host, o) => {
    const labels = o.labels, vals = o.values, H = o.height || 200, W = Math.max(host.clientWidth, 300), pad = 28, max = nice(Math.max(...vals, 1)), bw = Math.min(34, ((W - pad * 2) / vals.length) * 0.58), fmt = o.fmt || SL.compact, id = 'br' + ++uid;
    const step = Math.ceil(labels.length / (W < 520 ? 6 : 12));
    let b = '';
    vals.forEach((v, i) => {
      const x = pad + (i + 0.5) * ((W - pad * 2) / vals.length), h = (v / max) * (H - 36), y = H - 22 - h;
      b += `<rect class="bar" data-i="${i}" x="${x - bw / 2}" y="${y}" width="${bw}" height="${Math.max(h, 2)}" rx="${Math.min(8, bw / 2)}" fill="url(#${id})" style="transform-origin:${x}px ${H - 22}px;animation:barUp .8s ${i * 0.03}s var(--ease) both"/>` + (i % step === 0 ? `<text x="${x}" y="${H - 5}" text-anchor="middle" font-size="10.5" fill="#9aa1ae" font-weight="600">${labels[i]}</text>` : '');
    });
    host.innerHTML = `<div class="chart"><svg viewBox="0 0 ${W} ${H}" height="${H}"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb21e"/><stop offset="1" stop-color="#ff5a14"/></linearGradient></defs><line x1="${pad}" x2="${W - pad}" y1="${H - 22}" y2="${H - 22}" stroke="#eef0f4"/>${b}</svg><div class="ctip"></div></div>`;
    const tip = host.querySelector('.ctip'), svg = host.querySelector('svg');
    host.querySelectorAll('.bar').forEach((r) => {
      r.onmouseenter = () => { const i = +r.dataset.i, bb = r.getBoundingClientRect(), hb = svg.getBoundingClientRect(); tip.innerHTML = `<small>${(o.tipLabels || labels)[i]}</small>${fmt(vals[i])}`; tip.style.left = bb.left - hb.left + bb.width / 2 + 'px'; tip.style.top = bb.top - hb.top + 'px'; tip.style.opacity = 1; };
      r.onmouseleave = () => (tip.style.opacity = 0);
    });
  };
})();
