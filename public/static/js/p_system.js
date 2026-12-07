/* Activity & health, Team, Plans */
(function () {
  const SL = window.SL, esc = SL.esc, $ = SL.$, $$ = SL.$$;

  /* ---------------- activity ---------------- */
  SL.pages.activity = {
    async render(el) {
      const S = { level: '', q: '', off: 0, lim: 40 };
      el.innerHTML = `<div class="pagehead"><div><h1>Activity & Health</h1><p>Is everything running? See what the bot did and what went wrong.</p></div><div class="actions"><button class="btn btn-ghost" id="rf">${SL.i('refresh')}Refresh</button></div></div><div id="hl">${SL.skel(1, 140)}</div>
        <div class="toolbar mt14"><div class="inwrap search">${SL.i('search')}<input class="input" id="q" placeholder="Search logs…"></div>${[['', 'All'], ['info', 'Info'], ['warn', 'Warnings'], ['error', 'Errors']].map(([k, l]) => `<span class="chip ${k === '' ? 'on' : ''}" data-lv="${k}">${l}</span>`).join('')}<span class="grow"></span><button class="btn btn-ghost btn-sm" id="clr">${SL.i('trash')}Clear log</button></div><div class="card" style="padding:0" id="lg"></div><div id="pg"></div>`;
      const health = async () => {
        const h = await SL.get('/api/health');
        const card = (ok, ic, t, s, warn) => `<div class="statcard"><span class="sic" style="${ok ? 'background:var(--green-bg);color:var(--green)' : warn ? 'background:var(--amber-bg);color:var(--amber)' : 'background:var(--red-bg);color:var(--red)'}">${SL.i(ic)}</span><div><b style="font-size:15px">${t}</b><span>${s}</span></div></div>`;
        const bad = h.connections.filter((c) => c.status !== 'active').length;
        $('#hl').innerHTML = `<div class="grid g4">${card(h.worker_ok, 'cpu', h.worker_ok ? 'Bot engine running' : 'Engine not running', h.worker_ok ? 'Background worker is alive' : 'Restart the service on your server')}${card(h.connections.length && !bad, 'plug', h.connections.length ? `${h.connections.length - bad}/${h.connections.length} accounts healthy` : 'No account connected', h.connections.length ? (bad ? 'Reconnect the red ones' : 'Receiving messages') : 'Go to Connect', !h.connections.length)}${card(!!h.ai || h.key_mode === 'platform', 'sparkles', h.ai ? esc(h.ai.model) : h.key_mode === 'platform' ? 'Platform AI' : 'No AI connected', h.plan_paid ? 'AI replies enabled' : 'Free plan — AI locked', !h.plan_paid)}${card(!h.failed_messages, 'send', h.failed_messages ? `${h.failed_messages} failed messages` : 'All messages delivered', 'Last 24 hours', false)}</div>
        ${h.public_https ? '' : `<div class="alert mt14">${SL.i('alert')}<span>Public URL is <span class="mono">${esc(h.public_url)}</span> — Meta webhooks and voice recording need HTTPS. See README for SSL setup.</span></div>`}${h.ffmpeg ? '' : `<div class="alert blue mt14">${SL.i('info')}<span>ffmpeg is not installed on the server — voice messages recorded in the browser can’t be converted for Messenger/Instagram. <span class="mono">apt install ffmpeg</span></span></div>`}`;
      };
      const load = async () => {
        const j = await SL.get('/api/activity?' + SL.qs({ level: S.level, q: S.q, limit: S.lim, offset: S.off }));
        const col = { info: 'info', warn: 'pending', error: 'failed' };
        $('#lg').innerHTML = j.items.length ? `<table class="t"><tbody>${j.items.map((a) => `<tr><td style="width:90px">${SL.pill(col[a.level] || 'info', a.level)}</td><td><b>${esc(a.title)}</b><div class="xs muted" style="white-space:pre-wrap;word-break:break-word">${esc(a.detail || '')}</div></td><td class="xs muted" style="white-space:nowrap">${esc(a.source || '')}</td><td class="xs muted" style="white-space:nowrap">${SL.datetime(a.created_at)}</td><td style="width:44px"><button class="btn btn-xs btn-ghost btn-icon" data-d="${a.id}">${SL.i('x')}</button></td></tr>`).join('')}</tbody></table>` : SL.empty('activity', 'Nothing logged', 'Events from the bot, webhooks and connections appear here.');
        $('#pg').innerHTML = SL.pager(j.total, S.off, S.lim);
      };
      el.onclick = async (e) => {
        const t = e.target, lv = t.closest('[data-lv]'); if (lv) { S.level = lv.dataset.lv; $$('[data-lv]', el).forEach((c) => c.classList.toggle('on', c === lv)); S.off = 0; return load(); }
        const d = t.closest('[data-d]'); if (d) { await SL.del('/api/activity/' + d.dataset.d); return load(); }
        const pg = t.closest('[data-pg]'); if (pg) { S.off = Math.max(0, S.off + +pg.dataset.pg * S.lim); return load(); }
        if (t.closest('#rf')) { health(); load(); }
        if (t.closest('#clr') && await SL.confirm({ danger: true, title: 'Clear the whole activity log?', confirmText: 'Clear' })) { await SL.del('/api/activity'); load(); }
      };
      $('#q').oninput = SL.debounce((e) => { S.q = e.target.value.trim(); S.off = 0; load(); }, 300);
      await Promise.all([health(), load()]);
    },
  };

  /* ---------------- team ---------------- */
  const PERM = { inbox: 'Inbox', customers: 'Customers', orders: 'Orders', products: 'Products', comments: 'Comments', bot: 'Bot control', alerts: 'Alerts', connect: 'Connect', business: 'Business info', activity: 'Activity' };
  SL.pages.team = {
    async render(el) {
      if (SL.user.role !== 'user') { el.innerHTML = SL.empty('lock', 'Owner only', 'Only the account owner can manage team members.'); return; }
      const paid = SL.user.is_paid;
      const load = async () => {
        const j = await SL.get('/api/team');
        const inner = `<div class="card"><div class="chead"><span class="ico">${SL.i('users')}</span><div class="grow"><h3>Moderators</h3><small>Give teammates their own login with only the sections you allow</small></div><button class="btn btn-primary btn-sm" id="add">${SL.i('plus')}Add moderator</button></div>${j.items.length ? j.items.map((m) => `<div class="prow">${SL.avatar(m.name, null, 40)}<div class="grow"><b>${esc(m.name)}</b> ${m.status === 'blocked' ? SL.pill('failed', 'Blocked') : ''}<div class="xs muted">${esc(m.email)} · ${m.perms.length} permissions${m.last_login ? ' · last login ' + SL.ago(m.last_login) + ' ago' : ''}</div></div><button class="btn btn-xs btn-soft" data-e="${m.id}">${SL.i('edit')}Edit</button><button class="btn btn-xs btn-danger btn-icon" data-d="${m.id}">${SL.i('trash')}</button></div>`).join('') : SL.empty('users', 'No moderators yet', 'Add a teammate to help reply to customers.')}</div>`;
        el.querySelector('#tb').innerHTML = SL.lock(paid, inner, 'Team moderators are included in paid plans.');
        el.onclick = async (e) => {
          const t = e.target; if (t.closest('#add')) return form(null);
          const ed = t.closest('[data-e]'); if (ed) return form(j.items.find((m) => m.id == ed.dataset.e));
          const d = t.closest('[data-d]'); if (d && await SL.confirm({ danger: true, title: 'Remove this moderator?', confirmText: 'Remove' })) { await SL.del('/api/team/' + d.dataset.d); load(); }
        };
        const form = (m) => {
          const perms = new Set(m ? m.perms : ['inbox', 'customers', 'orders']);
          const md = SL.modal({ icon: 'users', title: m ? 'Edit moderator' : 'Add moderator', body: `<div class="fgrid"><div class="field"><label>Name</label><input class="input" id="t-n" value="${esc(m ? m.name : '')}"></div><div class="field"><label>Email</label><input class="input" id="t-e" value="${esc(m ? m.email : '')}" ${m ? 'disabled' : ''}></div><div class="field full"><label>${m ? 'New password (leave empty to keep)' : 'Password'}</label><input class="input" type="text" id="t-p" placeholder="Min 6 characters" autocomplete="off"></div><div class="field full"><label>Can access</label><div class="row gap6 wrap">${j.all_perms.map((p) => `<span class="chip ${perms.has(p) ? 'on' : ''}" data-p="${p}">${PERM[p] || p}</span>`).join('')}</div></div>${m ? `<div class="field full"><label class="row gap10"><input type="checkbox" class="check" id="t-b" ${m.status === 'blocked' ? 'checked' : ''}> Block this moderator</label></div>` : ''}</div>`, actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Save', icon: 'check', onClick: (x, b) => SL.guard(async () => { const body = { name: $('#t-n', md.el).value, perms: $$('[data-p].on', md.el).map((c) => c.dataset.p), password: $('#t-p', md.el).value }; if (m) { body.status = $('#t-b', md.el).checked ? 'blocked' : 'active'; await SL.put('/api/team/' + m.id, body); } else { body.email = $('#t-e', md.el).value; await SL.post('/api/team', body); } SL.toast('Saved'); x.close(); load(); }, b) }] });
          md.el.addEventListener('click', (e) => { const c = e.target.closest('[data-p]'); if (c) c.classList.toggle('on'); });
        };
      };
      el.innerHTML = `<div class="pagehead"><div><h1>Team</h1><p>Moderators sign in at the same login page with their own email.</p></div></div><div id="tb">${SL.skel(2, 80)}</div>`;
      await load();
    },
  };

  /* ---------------- plans ---------------- */
  SL.pages.plans = {
    async render(el) {
      const j = await SL.get('/api/plans'); const cur = j.current;
      const S = { months: 1, plan: null, method: 'bkash', mode: cur.key_mode || 'own' };
      const disc = j.discounts; const pctFor = (m) => { let p = 0; Object.keys(disc).map(Number).sort((a, b) => a - b).forEach((k) => { if (m >= k) p = disc[k]; }); return p; };
      const total = (p, m) => Math.round(p.price * m * (1 - pctFor(m) / 100));
      const st = { pending: 'pending', approved: 'confirmed', rejected: 'cancelled' };
      const draw = () => {
        el.innerHTML = `<div class="pagehead"><div><h1>Plans</h1><p>${cur.is_paid ? `You’re on a paid plan${cur.expires ? ' — active until <b>' + SL.date(cur.expires) + '</b>' : ''}.` : 'Start free. Upgrade when you want the AI to do the chatting for you.'}</p></div></div>
        <div class="row gap10 mb14 wrap"><b>Billing period</b>${[1, 3, 6, 12].map((m) => `<span class="chip ${S.months === m ? 'on' : ''}" data-mo="${m}">${m} month${m > 1 ? 's' : ''}${pctFor(m) ? ` · save ${pctFor(m)}%` : ''}</span>`).join('')}</div>
        <div class="plans">${j.plans.map((p) => { const here = p.id === cur.plan_id && (p.is_free || cur.is_paid); return `<div class="plan ${p.highlight ? 'hl' : ''}">${p.highlight ? '<span class="ribbon">Most popular</span>' : ''}<b style="font-size:18px">${esc(p.name)}</b><div class="${p.highlight ? '' : 'muted'} small">${esc(p.tagline || '')}</div><div class="price">${p.is_free ? 'Free' : SL.money(total(p, S.months))}<small>${p.is_free ? '' : S.months > 1 ? ' / ' + S.months + ' months' : ' / month'}</small></div>${!p.is_free && pctFor(S.months) ? `<div class="xs" style="color:var(--o1);font-weight:700">${SL.money(p.price * S.months)} → you save ${pctFor(S.months)}%</div>` : ''}<ul>${p.features.map((f) => `<li>${SL.i('check')}<span>${esc(f)}</span></li>`).join('')}</ul>${here ? `<button class="btn btn-ghost" disabled style="${p.highlight ? 'color:#fff;border-color:#444' : ''}">Current plan</button>` : p.is_free ? '<button class="btn btn-ghost" disabled>Included</button>' : `<button class="btn btn-primary btn-lg" data-buy="${p.id}">${SL.i('crown')}Choose ${esc(p.name)}</button>`}</div>`; }).join('')}</div>
        ${!cur.is_paid ? `<div class="card mt14"><div class="chead"><span class="ico">${SL.i('key')}</span><div class="grow"><h3>Free plan AI key</h3><small>Choose which AI key will be used when you upgrade</small></div></div><div class="grid g2"><div class="pcard ${cur.key_mode === 'own' ? 'on' : ''}" data-fm="own"><span class="pi" style="background:var(--grad)">${SL.i('key', 20)}</span><div><b>My own API key</b><div class="xs muted">Pay the AI provider yourself</div></div></div><div class="pcard ${cur.key_mode === 'platform' ? 'on' : ''}" data-fm="platform"><span class="pi" style="background:#111114">${SL.i('zap', 20)}</span><div><b>Platform AI key</b><div class="xs muted">Use ours — usage is tracked</div></div></div></div></div>` : ''}
        ${j.payments.length ? `<div class="card mt14"><div class="chead"><span class="ico">${SL.i('card')}</span><div class="grow"><h3>Payment history</h3></div></div><div class="tablewrap" style="border:0"><table class="t"><thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Method</th><th>TrxID</th><th>Status</th></tr></thead><tbody>${j.payments.map((p) => `<tr><td>${SL.date(p.created_at)}</td><td>${esc(p.plan_name || '')} × ${p.months}mo</td><td><b>${SL.money(p.amount)}</b></td><td>${esc(p.method)}</td><td class="mono">${esc(p.txn_id)}</td><td>${SL.pill(st[p.status] || 'pending', p.status === 'approved' ? 'Approved' : p.status === 'rejected' ? 'Rejected' : 'Pending review')}${p.status === 'rejected' && p.note ? `<div class="xs muted">${esc(p.note)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
      };
      const checkout = (plan) => {
        const num = (m) => (m === 'bkash' ? j.pay.bkash : j.pay.nagad) || 'Not set yet';
        const m = SL.modal({ size: 'lg', icon: 'crown', title: `Upgrade to ${plan.name}`, persist: true, body: `<div class="grid g2" style="gap:20px;align-items:start"><div><div class="sblock" style="background:var(--grad-soft);border-color:#ffd9b3"><div class="xs muted">You pay</div><div style="font-size:34px;font-weight:800;letter-spacing:-1px" id="amt"></div><div class="small muted" id="amtd"></div></div><div class="field mt14"><label>Months</label><select class="select" id="mo">${[1, 2, 3, 6, 9, 12].map((x) => `<option value="${x}" ${x === S.months ? 'selected' : ''}>${x} month${x > 1 ? 's' : ''}${pctFor(x) ? ' (−' + pctFor(x) + '%)' : ''}</option>`).join('')}</select></div><div class="field mt14"><label>AI key</label><div class="col gap6"><label class="pcard ${S.mode === 'own' ? 'on' : ''}" data-km="own" style="padding:10px 12px"><b>My own API key</b></label><label class="pcard ${S.mode === 'platform' ? 'on' : ''}" data-km="platform" style="padding:10px 12px"><b>Platform AI key</b></label></div></div></div>
          <div><div class="row gap6 mb14">${['bkash', 'nagad'].map((x) => `<span class="chip ${S.method === x ? 'on' : ''}" data-pm="${x}" style="font-weight:800;padding:9px 18px">${x === 'bkash' ? 'bKash' : 'Nagad'}</span>`).join('')}</div>
          <div class="alert mb14">${SL.i('alert')}<span>Use <b>“Send Money”</b> — not “Payment”. Then paste the Transaction ID below.</span></div><div class="field mb14"><label>Send <b id="amt2"></b> to this ${'' }number</label><div id="numl"></div></div>${j.pay.note ? `<div class="small muted mb14">${esc(j.pay.note)}</div>` : ''}<div class="field mb14"><label>Transaction ID</label><input class="input" id="tx" placeholder="e.g. 9K3A7B2XQ1" style="text-transform:uppercase"></div><div class="field"><label>Your sending number (optional)</label><input class="input" id="sn" placeholder="01XXXXXXXXX"></div></div></div>`,
          actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Submit payment', icon: 'check', onClick: (x, b) => SL.guard(async () => { await SL.post('/api/plans/request', { plan_id: plan.id, months: S.months, method: S.method, txn_id: $('#tx', m.el).value, sender: $('#sn', m.el).value, key_mode: S.mode }); SL.toast('Submitted! We’ll approve it shortly.', 'success', { ms: 6000 }); x.close(); SL.pages.plans.render(el); }, b) }] });
        const upd = () => { $('#amt', m.el).textContent = SL.money(total(plan, S.months)); $('#amt2', m.el).textContent = SL.money(total(plan, S.months)); $('#amtd', m.el).textContent = `${plan.name} × ${S.months} month${S.months > 1 ? 's' : ''}${pctFor(S.months) ? ` · ${pctFor(S.months)}% discount` : ''}`; $('#numl', m.el).innerHTML = SL.copyline(num(S.method)); $$('[data-pm]', m.el).forEach((c) => c.classList.toggle('on', c.dataset.pm === S.method)); $$('[data-km]', m.el).forEach((c) => c.classList.toggle('on', c.dataset.km === S.mode)); };
        upd();
        m.el.addEventListener('click', (e) => { const p = e.target.closest('[data-pm]'); if (p) { S.method = p.dataset.pm; upd(); } const k = e.target.closest('[data-km]'); if (k) { S.mode = k.dataset.km; upd(); } });
        m.el.addEventListener('change', (e) => { if (e.target.id === 'mo') { S.months = +e.target.value; upd(); } });
      };
      el.onclick = async (e) => {
        const t = e.target, mo = t.closest('[data-mo]'); if (mo) { S.months = +mo.dataset.mo; return draw(); }
        const b = t.closest('[data-buy]'); if (b) return checkout(j.plans.find((p) => p.id == b.dataset.buy));
        const f = t.closest('[data-fm]'); if (f) { await SL.guard(() => SL.post('/api/plans/free', { key_mode: f.dataset.fm })); cur.key_mode = f.dataset.fm; SL.toast('Saved'); draw(); }
      };
      draw();
    },
  };
})();
