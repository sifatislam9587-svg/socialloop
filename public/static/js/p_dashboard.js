/* Dashboard page */
(function () {
  const SL = window.SL, esc = SL.esc, $ = SL.$;
  const label = (k, monthly) => { if (monthly) { const [y, m] = k.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: '2-digit' }); } const d = new Date(k + 'T00:00'); return d.toLocaleDateString('en-US', { month: 'short', day: '2-digit' }); };
  const tipLabel = (k, monthly) => monthly ? new Date(k + '-01T00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : new Date(k + 'T00:00').toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const delta = (v, pp) => v == null ? `<div class="delta"><span>no previous data</span></div>` : `<div class="delta ${v >= 0 ? 'up' : 'down'}">${SL.i(v >= 0 ? 'arrowup' : 'arrowdown')}${Math.abs(v)}${pp ? ' pts' : '%'} <span>vs last period</span></div>`;

  SL.pages.dashboard = {
    range: true,
    async render(el) {
      el.innerHTML = `<div class="pagehead"><div><h1>Dashboard</h1><p>Track your business performance and growth in real time.</p></div><div class="actions" id="dhActions"></div></div>
        <div id="onboard"></div>
        <div class="grid g4" id="kpis">${[0, 1, 2, 3].map(() => '<div class="skel" style="height:132px;border-radius:20px"></div>').join('')}</div>
        <div class="dash-grid mt20" id="dgrid"></div>`;
      let seg = 'revenue', data;
      const paid = SL.user.is_paid, canBot = SL.user.role !== 'moderator' || SL.user.perms.includes('bot');
      $('#dhActions').innerHTML = `<button class="btn btn-ghost" id="dhExp">${SL.i('download')}Export orders</button><a class="btn btn-dark" href="#/inbox">${SL.i('inbox')}Open inbox</a>`;
      $('#dhExp').onclick = () => SL.download('/api/orders/export.csv?' + SL.qs(SL.rangeParams()));

      const draw = () => {
        const d = data, k = d.kpi, s = d.series;
        const cards = [
          { cls: 'dark', icon: 'bar', lbl: 'Total Revenue', v: k.revenue, pre: SL.cur, d: delta(k.d_revenue), sp: s.revenue, col: '#6b85ff' },
          { icon: 'cart', lbl: 'Total Orders', v: k.orders, d: delta(k.d_orders), sp: s.orders, col: '#4f6ef7' },
          { icon: 'users', lbl: 'New Customers', v: k.customers, d: delta(k.d_customers), sp: s.customers, col: '#4f6ef7' },
          { icon: 'trendup', lbl: 'Conversion Rate', v: k.conversion, suf: '%', dec: 1, d: delta(k.d_conversion, true), sp: s.customers.map((x, i) => x + (s.orders[i] || 0)), col: '#4f6ef7' },
        ];
        $('#kpis').innerHTML = cards.map((c, i) => `<div class="kpi ${c.cls || ''} reveal" style="animation-delay:${i * 80}ms"><div class="top"><span class="kico">${SL.i(c.icon)}</span><span class="menu">${SL.i('more')}</span></div><span class="lbl">${c.lbl}</span><div class="val" data-n="${c.v}" data-pre="${c.pre || ''}" data-suf="${c.suf || ''}" data-dec="${c.dec || 0}">0</div>${c.d}${SL.charts.spark(c.sp, c.col)}</div>`).join('');
        SL.$$('#kpis .val').forEach((v) => SL.countUp(v, +v.dataset.n, { pre: v.dataset.pre, suf: v.dataset.suf, dec: +v.dataset.dec }));

        const cats = d.categories, catTotal = cats.reduce((a, b) => a + b.value, 0), catCols = ['#4f6ef7', '#93c5fd', '#1e3a8a', '#cbd5e1', '#64748b'];
        const ai = d.ai, tot = d.totals;
        $('#dgrid').innerHTML = `
          <div class="card span8 reveal" style="animation-delay:.1s"><div class="chead"><span class="ico">${SL.i('trendup')}</span><div class="grow"><h3>Revenue Overview</h3><small>Total ${seg} · ${esc(SL.rangeLabel())}</small></div><div class="seg" id="segc"><button data-s="revenue" class="${seg === 'revenue' ? 'on' : ''}">Revenue</button><button data-s="orders" class="${seg === 'orders' ? 'on' : ''}">Orders</button><button data-s="customers" class="${seg === 'customers' ? 'on' : ''}">Customers</button></div></div><div id="cmain"></div></div>
          <div class="card span4 reveal" style="animation-delay:.18s"><div class="chead"><span class="ico">${SL.i('pie')}</span><div class="grow"><h3>Sales by Category</h3></div></div>${cats.length ? `<div class="row gap14 wrap" style="justify-content:center"><div id="cdon"></div><div class="legend" style="min-width:140px">${cats.map((c, i) => `<div><i style="background:${catCols[i % 5]}"></i>${esc(c.name)}<b>${Math.round((c.value / catTotal) * 100)}%</b></div>`).join('')}</div></div>` : SL.empty('pie', 'No sales yet', 'Category split appears after your first orders.')}</div>
          <div class="card span5 reveal" style="animation-delay:.24s"><div class="chead"><span class="ico">${SL.i('star')}</span><div class="grow"><h3>Top Selling Products</h3></div><a class="btn btn-xs btn-ghost" href="#/business/products">View all ${SL.i('chevr')}</a></div>
            ${d.top_products.length ? `<div class="tablewrap" style="border:0"><table class="t cmp"><thead><tr><th>Product</th><th class="num">Orders</th><th class="num">Revenue</th><th class="num">Stock</th></tr></thead><tbody>${d.top_products.map((p) => `<tr><td><div class="row"><span class="thumb">${p.image ? `<img src="${esc(p.image)}" alt="">` : SL.i('package')}</span><b class="ellip" style="max-width:150px">${esc(p.name)}</b></div></td><td class="num">${SL.num(p.qty)}</td><td class="num">${SL.money(p.revenue)}</td><td class="num">${p.stock == null ? '—' : p.stock}</td></tr>`).join('')}</tbody></table></div>` : SL.empty('package', 'No sales yet', 'Your best sellers will appear here.')}</div>
          <div class="card span4 reveal" style="animation-delay:.3s"><div class="chead"><span class="ico">${SL.i('bag')}</span><div class="grow"><h3>Recent Orders</h3></div><a class="btn btn-xs btn-ghost" href="#/orders">View all ${SL.i('chevr')}</a></div>
            ${d.recent_orders.length ? d.recent_orders.map((o) => `<div class="prow"><span class="avatar" style="width:38px;height:38px;font-size:13px;background:#e3e9ff;color:#c2570a">${esc(SL.initials(o.name || 'NA'))}</span><div class="grow"><b class="ellip" style="display:block">${esc(o.name || 'Customer')}</b><span class="xs muted">#${esc(o.order_no)} · ${SL.ago(o.created_at)}</span></div><div class="right"><b>${SL.money(o.total)}</b><div>${SL.pill(o.status)}</div></div></div>`).join('') : SL.empty('bag', 'No orders yet', 'New orders will show up here instantly.')}</div>
          <div class="card span3 reveal" style="animation-delay:.36s"><div class="chead"><span class="ico">${SL.i('globe')}</span><div class="grow"><h3>Customers by Channel</h3></div></div>
            ${d.channels.length ? d.channels.map((c) => { const t = d.channels.reduce((a, b) => a + b.n, 0); const p = Math.round((c.n / t) * 100); return `<div style="margin-bottom:16px"><div class="row" style="margin-bottom:6px">${SL.logo(c.platform, 22)}<b>${SL.platName(c.platform)}</b><span class="grow"></span><b>${SL.num(c.n)}</b><span class="xs muted">${p}%</span></div><div class="chbar"><i style="width:0;background:${{ facebook: '#1877f2', instagram: '#e1306c', whatsapp: '#25d366' }[c.platform] || '#4f6ef7'}" data-w="${p}"></i></div></div>`; }).join('') : SL.empty('globe', 'No customers yet', 'Connect a channel to start.')}</div>
          <div class="card span12 reveal" style="animation-delay:.4s"><div class="chead"><span class="ico">${SL.i('sparkles')}</span><div class="grow"><h3>AI Assistant Activity</h3><small>Messages handled in this period</small></div>${canBot ? (paid ? `<span class="row gap6"><span class="small muted">Bot</span><label class="switch"><input type="checkbox" id="botsw"><i></i></label></span>` : `<a class="btn btn-sm btn-soft" href="#/plans">${SL.i('lock')}Unlock AI</a>`) : ''}</div>
            <div class="grid g4"><div class="statcard"><span class="sic">${SL.i('inbox')}</span><div><b data-n="${ai.incoming}">0</b><span>Customer messages</span></div></div><div class="statcard"><span class="sic" style="background:#3b5bdb;color:#60a5fa">${SL.i('bot')}</span><div><b data-n="${ai.ai_replies}">0</b><span>AI replies</span></div></div><div class="statcard"><span class="sic" style="background:var(--blue-bg);color:var(--blue)">${SL.i('usercheck')}</span><div><b data-n="${ai.admin_replies}">0</b><span>Your replies</span></div></div><div class="statcard"><span class="sic" style="background:var(--violet-bg);color:var(--violet)">${SL.i('clock')}</span><div><b data-n="${ai.followups}">0</b><span>Follow-ups sent</span></div></div></div>
            <div class="row gap20 wrap mt14 muted small"><span>${SL.i('zap')} <b>${SL.compact(ai.tokens)}</b> tokens used · ${SL.num(ai.calls)} AI calls</span><span>${SL.i('userplus')} <b>${tot.leads}</b> open leads</span><span>${SL.i('inbox')} <b>${tot.unread}</b> unread</span><span>${SL.i('bag')} <b>${tot.pending}</b> pending orders</span></div></div>`;
        SL.$$('#dgrid .statcard b[data-n]').forEach((b) => SL.countUp(b, +b.dataset.n, { dur: 900 }));
        setTimeout(() => SL.$$('.chbar i[data-w]').forEach((i) => (i.style.width = i.dataset.w + '%')), 80);
        if (cats.length) SL.charts.donut($('#cdon'), cats.map((c, i) => ({ ...c, color: catCols[i % 5] })), { size: 178, center: SL.cur + SL.compact(catTotal), sub: 'Total Sales', fmt: SL.money });
        const monthly = d.range.monthly;
        const plot = () => { const isMoney = seg === 'revenue'; SL.charts.area($('#cmain'), { labels: s.keys.map((k) => label(k, monthly)), tipLabels: s.keys.map((k) => tipLabel(k, monthly)), series: [{ name: seg[0].toUpperCase() + seg.slice(1), values: s[seg], color: '#6b85ff' }], height: 270, fmt: isMoney ? (v) => SL.money(v) : (v) => SL.num(v), axisFmt: (v) => (isMoney ? SL.cur : '') + SL.compact(v) }); };
        plot(); $('#segc').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; seg = b.dataset.s; SL.$$('#segc button').forEach((x) => x.classList.toggle('on', x === b)); plot(); };
        const bs = $('#botsw'); if (bs) { SL.get('/api/settings').then((j) => (bs.checked = j.settings.bot.enabled)); bs.onchange = () => SL.guard(async () => { await SL.post('/api/bot/toggle', { enabled: bs.checked }); SL.toast('Bot turned ' + (bs.checked ? 'ON' : 'OFF'), bs.checked ? 'success' : 'warn'); }); }
      };
      const load = async () => {
        data = await SL.get('/api/dashboard?' + SL.qs(SL.rangeParams(true)));
        draw();
        // onboarding checklist
        const [pr, cn] = await Promise.all([SL.get('/api/products?limit=1').catch(() => ({ total: 0 })), SL.get('/api/connections').catch(() => ({ items: [] }))]);
        const steps = [['Connect a channel', 'Facebook, Instagram or WhatsApp', data.totals.accounts > 0, '#/connect', 'plug'], ['Add your products', 'Prices, stock, variants', pr.total > 0, '#/business/products', 'package'], ['Connect an AI model', 'Gemini, GPT, Claude, Grok…', false, '#/connect/ai', 'bot', !SL.user.is_paid], ['Write your AI prompt', 'Tell the AI how to sell', false, '#/business', 'sparkles', !SL.user.is_paid]];
        const done = steps.filter((x) => x[2]).length;
        $('#onboard').innerHTML = done >= 2 && data.totals.accounts > 0 ? '' : `<div class="card mb14 reveal" style="background:linear-gradient(135deg,#f3f6ff,#fff);border-color:#ffe0c2"><div class="chead" style="margin-bottom:10px"><span class="ico">${SL.i('zap')}</span><div class="grow"><h3>Get started with Social Loop</h3><small>${done} of ${steps.length} steps done</small></div></div><div class="progress mb14"><i style="width:${(done / steps.length) * 100}%"></i></div><div class="grid g4">${steps.map((s, i) => `<a href="${s[3]}" class="pcard ${s[2] ? 'on' : ''}"><span class="pi" style="background:${s[2] ? 'var(--green)' : 'var(--grad)'}">${SL.i(s[2] ? 'check' : s[4])}</span><div><b>${i + 1}. ${s[0]}</b><div class="xs muted">${s[1]}${s[5] ? ' · Pro' : ''}</div></div></a>`).join('')}</div></div>`;
      };
      SL.onRange = load; await load();
      const rs = SL.debounce(() => data && draw(), 250); window.addEventListener('resize', rs);
      return () => window.removeEventListener('resize', rs);
    },
  };
})();
