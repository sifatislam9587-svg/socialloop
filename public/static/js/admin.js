/* Social Loop — Admin panel */
(function () {
  const SL = window.SL, esc = SL.esc, $ = SL.$, $$ = SL.$$;
  const A = '/api/admin';
  const NAV = [
    { id: 'overview', label: 'Overview', icon: 'home' },
    { id: 'users', label: 'Users', icon: 'users' },
    { id: 'payments', label: 'Approvals', icon: 'card' },
    { id: 'plans', label: 'Plans', icon: 'crown' },
    { id: 'aiusage', label: 'AI Usage', icon: 'cpu' },
    { sep: 'Platform' },
    { id: 'announce', label: 'Announcements', icon: 'bell' },
    { id: 'platform', label: 'Settings', icon: 'settings' },
    { id: 'logs', label: 'System Logs', icon: 'activity' },
  ];
  const planPill = (u) => (u.is_paid ? `<span class="pill active">${esc(u.plan_name)}</span>` : '<span class="pill gray">Free</span>');
  const stat = (ic, n, l, s) => `<div class="statcard"><span class="sic" style="${s || ''}">${SL.i(ic)}</span><div><b>${n}</b><span>${l}</span></div></div>`;

  /* ---------------- overview ---------------- */
  SL.pages.overview = {
    async render(el) {
      el.innerHTML = `<div class="pagehead"><div><h1>Admin overview</h1><p>Everything happening across your Social Loop platform.</p></div></div>${SL.skel(2, 120)}`;
      const j = await SL.get(A + '/overview'); const u = j.users;
      const kp = [['dark', 'users', 'Total users', u.total, `${u.free} free · ${u.pro} paid`], ['', 'clock', 'Awaiting approval', u.pending_approval, 'Pending payments'], ['', 'crown', 'Pro users', u.pro, `${u.total ? Math.round((u.pro / u.total) * 100) : 0}% of users`], ['', 'wallet', 'Revenue (30 days)', SL.money(j.revenue.last30), 'Total ' + SL.money(j.revenue.total)]];
      el.innerHTML = `<div class="pagehead"><div><h1>Admin overview</h1><p>Everything happening across your Social Loop platform.</p></div><div class="actions">${j.worker_ok ? '<span class="pill active">Engine running</span>' : '<span class="pill failed">Engine stopped</span>'}</div></div>
      <div class="grid g4 mb14">${kp.map(([c, ic, l, v, s], i) => `<div class="kpi ${c} reveal" style="animation-delay:${i * 70}ms"><div class="top"><span class="kico">${SL.i(ic)}</span></div><span class="lbl">${l}</span><div class="val">${v}</div><div class="small ${c ? '' : 'muted'}" style="${c ? 'color:#a1a4b0' : ''}">${s}</div></div>`).join('')}</div>
      <div class="grid" style="grid-template-columns:2fr 1fr;gap:16px" id="g2"><div class="card"><div class="chead"><span class="ico">${SL.i('trendup')}</span><div class="grow"><h3>New signups</h3><small>Last 30 days</small></div></div><div id="c1"></div></div>
      <div class="card"><div class="chead"><span class="ico">${SL.i('layers')}</span><div class="grow"><h3>Plan usage</h3></div></div><div id="c2" class="center"></div></div></div>
      <div class="grid g4 mt14">${stat('plug', SL.num(j.accounts.n || 0), 'Connected accounts', '')}${stat('comment', SL.num(j.messages_today), 'Messages (24h)', 'background:var(--blue-bg);color:var(--blue)')}${stat('zap', SL.compact(j.ai.platform_tokens), `Platform AI tokens · ${SL.num(j.ai.platform_calls)} calls`, 'background:var(--violet-bg);color:var(--violet)')}${stat('alert', j.errors24, 'Errors (24h)', j.errors24 ? 'background:var(--red-bg);color:var(--red)' : 'background:var(--green-bg);color:var(--green)')}</div>
      <div class="card mt14"><div class="chead"><span class="ico">${SL.i('userplus')}</span><div class="grow"><h3>Newest users</h3></div><a class="btn btn-sm btn-soft" href="#/users">View all</a></div>${j.recent_users.map((r) => `<div class="prow">${SL.avatar(r.name, null, 36)}<div class="grow"><b>${esc(r.name)}</b><div class="xs muted">${esc(r.email)}</div></div><span class="xs muted">${SL.ago(r.created_at)} ago</span></div>`).join('') || '<div class="muted">No users yet</div>'}</div>`;
      const cols = ['#6b85ff', '#3b5bdb', '#ff5a1f', '#ffd29a'];
      SL.charts.area($('#c1'), { labels: j.signups.days.map((d) => d.slice(5)), series: [{ name: 'Signups', values: j.signups.values, color: '#6b85ff' }], height: 220, fmt: SL.num, axisFmt: SL.num });
      const tot = j.distribution.reduce((s, x) => s + x.n, 0);
      SL.charts.donut($('#c2'), j.distribution.map((d, i) => ({ label: d.name, value: d.n, color: cols[i % 4] })), { size: 170, center: String(tot), sub: 'Users', fmt: SL.num });
    },
  };

  /* ---------------- users ---------------- */
  SL.pages.users = {
    async render(el) {
      const S = { q: '', filter: '', off: 0, lim: 25, sel: new Set(), items: [] };
      el.innerHTML = `<div class="pagehead"><div><h1>Users</h1><p>Every customer account on your platform.</p></div><div class="actions"><button class="btn btn-primary" id="add">${SL.i('plus')}Create user</button></div></div>
      <div class="toolbar"><div class="inwrap search">${SL.i('search')}<input class="input" id="q" placeholder="Search name or email…"></div>${[['', 'All'], ['pro', 'Paid'], ['free', 'Free'], ['pending', 'Awaiting approval'], ['platform_key', 'Platform key'], ['own_key', 'Own key'], ['blocked', 'Blocked']].map(([k, l]) => `<span class="chip ${k === '' ? 'on' : ''}" data-f="${k}">${l}</span>`).join('')}</div><div id="selbar"></div><div class="card" style="padding:0;overflow:auto" id="tb"></div><div id="pg"></div>`;
      const selbar = () => { $('#selbar').innerHTML = S.sel.size ? `<div class="selbar"><b>${S.sel.size} selected</b><span class="grow"></span><button class="btn btn-sm btn-ghost" data-bulk="block">Block</button><button class="btn btn-sm btn-ghost" data-bulk="unblock">Unblock</button><button class="btn btn-sm btn-primary" data-bulk="delete">${SL.i('trash')}Delete</button></div>` : ''; };
      const load = async () => {
        const j = await SL.get(A + '/users?' + SL.qs({ q: S.q, filter: S.filter, limit: S.lim, offset: S.off })); S.items = j.items;
        $('#tb').innerHTML = j.items.length ? `<table class="t"><thead><tr><th style="width:36px"></th><th>User</th><th>Plan</th><th>Accounts</th><th>Customers</th><th>AI key</th><th>Platform AI tokens</th><th>Joined</th><th></th></tr></thead><tbody>${j.items.map((u) => `<tr data-id="${u.id}" style="cursor:pointer"><td><input type="checkbox" class="check ck" data-id="${u.id}" ${S.sel.has(u.id) ? 'checked' : ''}></td><td><div class="row">${SL.avatar(u.name, u.avatar, 36)}<div><b>${esc(u.name)}</b> ${u.status === 'blocked' ? SL.pill('failed', 'Blocked') : ''}${u.pending_payment ? ' <span class="pill pending">Awaiting approval</span>' : ''}<div class="xs muted">${esc(u.email)}</div></div></div></td><td>${planPill(u)}${u.is_paid ? `<div class="xs muted">until ${SL.date(u.plan_expires)}</div>` : ''}</td><td>${u.accounts}</td><td>${SL.num(u.customers)}</td><td>${u.key_mode === 'platform' ? '<span class="pill info nodot">Platform</span>' : '<span class="pill gray nodot">Own</span>'}</td><td>${u.platform_tokens ? SL.compact(u.platform_tokens) : '—'}</td><td class="xs muted">${SL.date(u.created_at)}</td><td class="right"><button class="btn btn-xs btn-ghost btn-icon" data-more="${u.id}">${SL.i('more')}</button></td></tr>`).join('')}</tbody></table>` : SL.empty('users', 'No users found');
        $('#pg').innerHTML = SL.pager(j.total, S.off, S.lim); selbar();
      };
      const detail = async (id) => {
        const j = await SL.get(A + '/users/' + id); const u = j.user; const plans = (await SL.get(A + '/plans')).items;
        const d = SL.drawer({ title: u.name, body: `<div class="row mb14">${SL.avatar(u.name, u.avatar, 56)}<div class="grow"><h3>${esc(u.name)}</h3><div class="muted small">${esc(u.email)}</div><div class="mt8">${planPill(u)} ${u.status === 'blocked' ? SL.pill('failed', 'Blocked') : ''}</div></div></div>
        <div class="grid g2 mb14">${stat('plug', u.accounts, 'Accounts')}${stat('users', SL.num(u.customers), 'Customers')}${stat('bag', SL.num(u.orders), 'Orders')}${stat('zap', SL.compact(u.platform_tokens), 'Platform AI tokens', 'background:var(--violet-bg);color:var(--violet)')}</div>
        <div class="sblock"><b>Plan & key</b><div class="fgrid mt8"><div class="field"><label>Plan</label><select class="select" id="d-plan">${plans.map((p) => `<option value="${p.id}" ${p.id == u.plan_id && (p.is_free || u.is_paid) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div><div class="field"><label>Months (if paid)</label><input class="input" type="number" id="d-mo" value="1" min="1"></div><div class="field"><label>AI key mode</label><select class="select" id="d-km"><option value="own" ${u.key_mode === 'own' ? 'selected' : ''}>Own API key</option><option value="platform" ${u.key_mode === 'platform' ? 'selected' : ''}>Platform AI key</option></select></div><div class="field"><label>New password</label><input class="input" id="d-pw" placeholder="Leave empty to keep"></div></div><button class="btn btn-primary mt14" id="d-save">${SL.i('check')}Save changes</button></div>
        <div class="sblock"><b>Connected accounts</b>${j.connections.length ? j.connections.map((c) => `<div class="prow">${SL.logo(c.platform, 30)}<div class="grow"><b>${esc(c.name)}</b><div class="xs muted">${c.status}${c.last_event_at ? ' · last event ' + SL.ago(c.last_event_at) + ' ago' : ''}</div></div><button class="btn btn-xs btn-danger btn-icon" data-dc="${c.id}">${SL.i('trash')}</button></div>`).join('') : '<div class="muted small mt8">None connected</div>'}</div>
        <div class="sblock"><b>AI connections</b>${j.ai_connections.length ? j.ai_connections.map((c) => `<div class="prow"><div class="grow"><b>${esc(c.provider)}</b> <span class="mono xs muted">${esc(c.model)}</span></div>${c.is_active ? '<span class="pill active">In use</span>' : ''}</div>`).join('') : '<div class="muted small mt8">None</div>'}</div>
        <div class="sblock"><b>Payments</b>${j.payments.length ? j.payments.map((p) => `<div class="prow"><div class="grow"><b>${esc(p.plan_name)} × ${p.months}mo</b> · ${SL.money(p.amount)}<div class="xs muted">${esc(p.method)} · ${esc(p.txn_id)} · ${SL.date(p.created_at)}</div></div>${SL.pill(p.status === 'approved' ? 'confirmed' : p.status === 'rejected' ? 'cancelled' : 'pending', p.status)}</div>`).join('') : '<div class="muted small mt8">No payments</div>'}</div>
        ${j.moderators.length ? `<div class="sblock"><b>Moderators</b>${j.moderators.map((m) => `<div class="prow"><div class="grow">${esc(m.name)} <span class="xs muted">${esc(m.email)}</span></div></div>`).join('')}</div>` : ''}
        <div class="row gap10 mt14"><button class="btn ${u.status === 'blocked' ? 'btn-soft' : 'btn-ghost'} grow" id="d-blk">${SL.i(u.status === 'blocked' ? 'check' : 'ban')}${u.status === 'blocked' ? 'Unblock user' : 'Block user'}</button><button class="btn btn-danger" id="d-del">${SL.i('trash')}Delete</button></div>` });
        const b = d.el;
        $('#d-save', b).onclick = (e) => SL.guard(async () => { const body = { key_mode: $('#d-km', b).value, new_password: $('#d-pw', b).value }; const pid = +$('#d-plan', b).value; if (!(pid == u.plan_id && (u.is_paid || plans.find((p) => p.id == pid).is_free))) { body.plan_id = pid; body.months = +$('#d-mo', b).value; } await SL.put(A + '/users/' + id, body); SL.toast('User updated'); d.close(); load(); }, e.currentTarget);
        $('#d-blk', b).onclick = (e) => SL.guard(async () => { await SL.put(A + '/users/' + id, { status: u.status === 'blocked' ? 'active' : 'blocked' }); SL.toast(u.status === 'blocked' ? 'Unblocked' : 'Blocked'); d.close(); load(); }, e.currentTarget);
        $('#d-del', b).onclick = async () => { if (await SL.confirm({ danger: true, title: `Delete ${u.name}?`, text: 'All their data — accounts, customers, orders, messages — will be permanently deleted.', typed: 'DELETE', confirmText: 'Delete user' })) { await SL.del(A + '/users/' + id); SL.toast('User deleted'); d.close(); load(); } };
        b.addEventListener('click', async (e) => { const c = e.target.closest('[data-dc]'); if (c && await SL.confirm({ danger: true, title: 'Disconnect this account?', confirmText: 'Disconnect' })) { await SL.del(A + '/connections/' + c.dataset.dc); d.close(); detail(id); } });
      };
      const create = () => { const m = SL.modal({ icon: 'userplus', title: 'Create user', body: `<div class="col gap14"><div class="field"><label>Name</label><input class="input" id="n"></div><div class="field"><label>Email</label><input class="input" id="e"></div><div class="field"><label>Password</label><input class="input" id="p" placeholder="Min 6 characters"></div></div>`, actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Create', icon: 'check', onClick: (x, b) => SL.guard(async () => { await SL.post(A + '/users', { name: $('#n', m.el).value, email: $('#e', m.el).value, password: $('#p', m.el).value }); SL.toast('User created'); x.close(); load(); }, b) }] }); };
      el.addEventListener('click', async (e) => {
        const t = e.target; if (t.closest('#add')) return create();
        const f = t.closest('[data-f]'); if (f) { S.filter = f.dataset.f; $$('[data-f]', el).forEach((c) => c.classList.toggle('on', c === f)); S.off = 0; return load(); }
        const pg = t.closest('[data-pg]'); if (pg) { S.off = Math.max(0, S.off + +pg.dataset.pg * S.lim); return load(); }
        const bk = t.closest('[data-bulk]'); if (bk) { const a = bk.dataset.bulk; if (a === 'delete' && !(await SL.confirm({ danger: true, title: `Delete ${S.sel.size} users?`, text: 'All their data is permanently removed.', typed: 'DELETE', confirmText: 'Delete' }))) return; await SL.post(A + '/users/bulk', { ids: [...S.sel], action: a }); S.sel.clear(); SL.toast('Done'); return load(); }
        if (t.closest('.ck')) return; const mo = t.closest('[data-more]'); const tr = t.closest('tr[data-id]'); if (mo || tr) detail(+(mo || tr).dataset[mo ? 'more' : 'id']);
      });
      el.addEventListener('change', (e) => { const t = e.target; if (t.classList.contains('ck')) { t.checked ? S.sel.add(+t.dataset.id) : S.sel.delete(+t.dataset.id); selbar(); } });
      $('#q').oninput = SL.debounce((e) => { S.q = e.target.value.trim(); S.off = 0; load(); }, 300);
      await load();
    },
  };

  /* ---------------- payments / approvals ---------------- */
  SL.pages.payments = {
    async render(el) {
      let status = 'pending', q = '';
      el.innerHTML = `<div class="pagehead"><div><h1>Approvals</h1><p>bKash / Nagad payments waiting for your confirmation.</p></div></div><div id="tabs"></div><div class="toolbar"><div class="inwrap search">${SL.i('search')}<input class="input" id="q" placeholder="Search TrxID, name, email…"></div></div><div id="ls"></div>`;
      const load = async () => {
        const j = await SL.get(A + '/payments?' + SL.qs({ status, q })); const c = j.counts;
        $('#tabs').innerHTML = `<div class="tabs">${[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']].map(([k, l]) => `<a href="javascript:void 0" data-s="${k}" class="${status === k ? 'on' : ''}">${l} <span class="pill ${k === 'pending' ? 'pending' : 'gray'} nodot xs" style="margin-left:4px">${c[k] || 0}</span></a>`).join('')}</div>`;
        $('#ls').innerHTML = j.items.length ? `<div class="col gap10">${j.items.map((p) => `<div class="card flat row wrap" style="padding:16px 18px;gap:16px">${SL.avatar(p.user_name, null, 44)}<div class="grow" style="min-width:200px"><b>${esc(p.user_name)}</b> <span class="xs muted">${esc(p.user_email)}</span><div class="small mt8"><b>${esc(p.plan_name)}</b> × ${p.months} month${p.months > 1 ? 's' : ''} · AI key: <b>${p.key_mode === 'platform' ? 'Platform' : 'Own'}</b></div><div class="xs muted mt8">${esc(p.method.toUpperCase())} · TrxID <span class="mono bold">${esc(p.txn_id)}</span>${p.sender ? ' · from ' + esc(p.sender) : ''} · ${SL.datetime(p.created_at)}</div>${p.note ? `<div class="xs" style="color:var(--red)">Note: ${esc(p.note)}</div>` : ''}</div><div style="text-align:right"><b style="font-size:22px">${SL.money(p.amount)}</b></div><div class="row gap6">${p.status !== 'approved' ? `<button class="btn btn-primary btn-sm" data-ok="${p.id}">${SL.i('check')}Approve</button>` : ''}${p.status !== 'rejected' ? `<button class="btn btn-ghost btn-sm" data-no="${p.id}">${SL.i('x')}Reject</button>` : ''}${p.status !== 'pending' ? `<button class="btn btn-ghost btn-sm" data-pe="${p.id}">Back to pending</button>` : ''}<button class="btn btn-danger btn-sm btn-icon" data-dl="${p.id}">${SL.i('trash')}</button></div></div>`).join('')}</div>` : SL.empty('card', 'Nothing here', status === 'pending' ? 'No payments waiting for approval.' : 'No ' + status + ' payments.');
      };
      el.addEventListener('click', async (e) => {
        const t = e.target, s = t.closest('[data-s]'); if (s) { status = s.dataset.s; return load(); }
        const ok = t.closest('[data-ok]'); if (ok) return SL.guard(async () => { await SL.post(`${A}/payments/${ok.dataset.ok}/approve`, {}); SL.toast('Approved — plan activated'); load(); }, ok);
        const no = t.closest('[data-no]'); if (no) { const m = SL.modal({ icon: 'x', title: 'Reject payment', body: `<div class="field"><label>Reason (shown to the user)</label><input class="input" id="rn" placeholder="e.g. Transaction ID not found"></div>`, actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Reject', cls: 'btn-danger', onClick: (x, b) => SL.guard(async () => { await SL.post(`${A}/payments/${no.dataset.no}/reject`, { note: $('#rn', m.el).value }); x.close(); load(); }, b) }] }); return; }
        const pe = t.closest('[data-pe]'); if (pe) { await SL.post(`${A}/payments/${pe.dataset.pe}/pending`, {}); return load(); }
        const dl = t.closest('[data-dl]'); if (dl && await SL.confirm({ danger: true, title: 'Delete this payment record?', confirmText: 'Delete' })) { await SL.del(`${A}/payments/${dl.dataset.dl}`); load(); }
      });
      $('#q').oninput = SL.debounce((e) => { q = e.target.value.trim(); load(); }, 300);
      SL.refreshPayments = load; await load();
    },
  };

  /* ---------------- plans ---------------- */
  SL.pages.plans = {
    async render(el) {
      const load = async () => {
        const j = await SL.get(A + '/plans');
        el.innerHTML = `<div class="pagehead"><div><h1>Plans</h1><p>Edit prices, features and limits — changes show instantly on every user’s Plans page.</p></div><div class="actions"><button class="btn btn-primary" id="add">${SL.i('plus')}New plan</button></div></div><div class="plans">${j.items.map((p) => `<div class="plan ${p.highlight ? 'hl' : ''}" style="${p.active ? '' : 'opacity:.55'}">${p.highlight ? '<span class="ribbon">Highlighted</span>' : ''}<b style="font-size:18px">${esc(p.name)}</b><div class="small ${p.highlight ? '' : 'muted'}">${esc(p.tagline || '')}</div><div class="price">${p.is_free ? 'Free' : SL.money(p.price)}<small>${p.is_free ? '' : ' / month'}</small></div><div class="xs ${p.highlight ? '' : 'muted'}">${p.users} users · ${p.max_accounts ? 'max ' + p.max_accounts + ' accounts' : 'unlimited accounts'}${p.active ? '' : ' · hidden'}</div><ul>${p.features.map((f) => `<li>${SL.i('check')}<span>${esc(f)}</span></li>`).join('')}</ul><div class="row gap6"><button class="btn btn-primary grow" data-e="${p.id}">${SL.i('edit')}Edit</button>${p.is_free ? '' : `<button class="btn btn-danger btn-icon" data-d="${p.id}">${SL.i('trash')}</button>`}</div></div>`).join('')}</div>`;
        const form = (p) => { p = p || { name: '', tagline: '', price: 0, features: [], max_accounts: 0, highlight: 0, active: 1, sort: 10 }; const m = SL.modal({ size: 'lg', icon: 'crown', title: p.id ? 'Edit ' + p.name : 'New plan', body: `<div class="fgrid"><div class="field"><label>Name</label><input class="input" id="p-n" value="${esc(p.name)}"></div><div class="field"><label>Price / month</label><input class="input" type="number" id="p-p" value="${p.price}" ${p.is_free ? 'disabled' : ''}></div><div class="field full"><label>Tagline</label><input class="input" id="p-t" value="${esc(p.tagline)}"></div><div class="field"><label>Max connected accounts (0 = unlimited)</label><input class="input" type="number" id="p-m" value="${p.max_accounts}"></div><div class="field"><label>Sort order</label><input class="input" type="number" id="p-s" value="${p.sort}"></div><div class="field full"><label>Features (one per line)</label><textarea class="textarea" id="p-f" style="min-height:160px">${esc(p.features.join('\n'))}</textarea></div><label class="row gap10"><input type="checkbox" class="check" id="p-h" ${p.highlight ? 'checked' : ''}>Highlight as “Most popular”</label><label class="row gap10"><input type="checkbox" class="check" id="p-a" ${p.active ? 'checked' : ''} ${p.is_free ? 'disabled' : ''}>Visible to users</label></div>`, actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Save', icon: 'check', onClick: (x, b) => SL.guard(async () => { const body = { name: $('#p-n', m.el).value, tagline: $('#p-t', m.el).value, price: $('#p-p', m.el).value, max_accounts: $('#p-m', m.el).value, sort: $('#p-s', m.el).value, features: $('#p-f', m.el).value, highlight: $('#p-h', m.el).checked, active: $('#p-a', m.el).checked }; if (p.id) await SL.put(A + '/plans/' + p.id, body); else await SL.post(A + '/plans', body); SL.toast('Plan saved'); x.close(); load(); }, b) }] }); };
        el.onclick = async (e) => { const t = e.target; if (t.closest('#add')) return form(null); const ed = t.closest('[data-e]'); if (ed) return form(j.items.find((p) => p.id == ed.dataset.e)); const d = t.closest('[data-d]'); if (d && await SL.confirm({ danger: true, title: 'Delete this plan?', text: 'Plans with users cannot be deleted.', confirmText: 'Delete' })) { await SL.guard(async () => { await SL.del(A + '/plans/' + d.dataset.d); load(); }); } };
      };
      await load();
    },
  };

  /* ---------------- ai usage ---------------- */
  SL.pages.aiusage = {
    async render(el) {
      let days = 30, source = '';
      el.innerHTML = `<div class="pagehead"><div><h1>AI usage</h1><p>Token consumption — see who is using your platform AI key.</p></div><div class="actions"><select class="select" id="dy" style="width:140px">${[7, 30, 90].map((d) => `<option value="${d}" ${d === 30 ? 'selected' : ''}>Last ${d} days</option>`).join('')}</select><select class="select" id="sr" style="width:150px"><option value="">All sources</option><option value="platform">Platform key</option><option value="own">Own key</option></select></div></div><div id="b"></div>`;
      const load = async () => {
        const j = await SL.get(A + '/ai-usage?' + SL.qs({ days, source }));
        $('#b').innerHTML = `<div class="grid g4 mb14">${stat('zap', SL.num(j.total.calls), 'AI calls')}${stat('cpu', SL.compact(j.total.tokens), 'Total tokens', 'background:var(--violet-bg);color:var(--violet)')}${j.by_kind.slice(0, 2).map((k) => stat('sparkles', SL.compact(k.tokens), k.kind + ' tokens', 'background:var(--blue-bg);color:var(--blue)')).join('')}</div>
        <div class="card mb14"><div class="chead"><span class="ico">${SL.i('trendup')}</span><div class="grow"><h3>Tokens per day</h3><small><span style="color:#4f6ef7">●</span> platform key &nbsp; <span style="color:#3b5bdb">●</span> own key</small></div></div><div id="ch"></div></div>
        <div class="card" style="padding:0;overflow:auto"><div style="padding:18px 20px 6px"><h3>By user</h3></div>${j.per_user.length ? `<table class="t"><thead><tr><th>User</th><th>Key mode</th><th>Calls</th><th>Tokens in</th><th>Tokens out</th><th>Platform tokens</th><th>Own tokens</th><th>Last used</th></tr></thead><tbody>${j.per_user.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="xs muted">${esc(u.email)}</div></td><td>${u.key_mode}</td><td>${SL.num(u.calls)}</td><td>${SL.num(u.tin)}</td><td>${SL.num(u.tout)}</td><td><b>${SL.num(u.platform_tokens)}</b></td><td>${SL.num(u.own_tokens)}</td><td class="xs muted">${SL.ago(u.last_used)} ago</td></tr>`).join('')}</tbody></table>` : SL.empty('cpu', 'No AI usage yet')}</div>
        ${j.by_model.length ? `<div class="card mt14" style="padding:0;overflow:auto"><div style="padding:18px 20px 6px"><h3>By model</h3></div><table class="t"><thead><tr><th>Provider</th><th>Model</th><th>Source</th><th>Calls</th><th>Tokens</th></tr></thead><tbody>${j.by_model.map((m) => `<tr><td>${esc(m.provider)}</td><td class="mono">${esc(m.model)}</td><td>${m.source}</td><td>${SL.num(m.calls)}</td><td>${SL.num(m.tokens)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
        SL.charts.bars($('#ch'), { labels: j.series.keys.map((k) => k.slice(5)), values: j.series.keys.map((_, i) => j.series.platform[i] + j.series.own[i]), height: 220, fmt: SL.num });
      };
      $('#dy').onchange = (e) => { days = +e.target.value; load(); }; $('#sr').onchange = (e) => { source = e.target.value; load(); };
      await load();
    },
  };

  /* ---------------- announcements ---------------- */
  SL.pages.announce = {
    async render(el) {
      const load = async () => {
        const j = await SL.get(A + '/announcements');
        el.innerHTML = `<div class="pagehead"><div><h1>Announcements</h1><p>Messages that appear in every user’s notification bell.</p></div><div class="actions"><button class="btn btn-primary" id="add">${SL.i('plus')}New announcement</button></div></div>${j.items.length ? j.items.map((a) => `<div class="card flat row mb14" style="gap:14px;${a.active ? '' : 'opacity:.55'}"><span class="sic statcard" style="padding:0;border:0;box-shadow:none"><span class="sic" style="${{ success: 'background:var(--green-bg);color:var(--green)', warning: 'background:var(--amber-bg);color:var(--amber)', info: 'background:var(--blue-bg);color:var(--blue)' }[a.kind]}">${SL.i('bell')}</span></span><div class="grow"><b>${esc(a.title)}</b><div class="muted small" style="white-space:pre-wrap">${esc(a.body || '')}</div><div class="xs muted mt8">${SL.datetime(a.created_at)}${a.active ? '' : ' · hidden'}</div></div><button class="btn btn-xs btn-ghost" data-t="${a.id}">${a.active ? 'Hide' : 'Show'}</button><button class="btn btn-xs btn-danger btn-icon" data-d="${a.id}">${SL.i('trash')}</button></div>`).join('') : SL.empty('bell', 'No announcements', 'Post an update, maintenance notice or offer to all users.')}`;
        el.onclick = async (e) => {
          const t = e.target, tg = t.closest('[data-t]'); if (tg) { const a = j.items.find((x) => x.id == tg.dataset.t); await SL.put(A + '/announcements/' + a.id, { ...a, active: !a.active }); return load(); }
          const d = t.closest('[data-d]'); if (d) { await SL.del(A + '/announcements/' + d.dataset.d); return load(); }
          if (t.closest('#add')) { const m = SL.modal({ icon: 'bell', title: 'New announcement', body: `<div class="col gap14"><div class="field"><label>Title</label><input class="input" id="at"></div><div class="field"><label>Message</label><textarea class="textarea" id="ab"></textarea></div><div class="field"><label>Type</label><select class="select" id="ak"><option value="info">Info</option><option value="success">Good news</option><option value="warning">Warning</option></select></div></div>`, actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Publish', icon: 'send', onClick: (x, b) => SL.guard(async () => { await SL.post(A + '/announcements', { title: $('#at', m.el).value, body: $('#ab', m.el).value, kind: $('#ak', m.el).value }); SL.toast('Published'); x.close(); load(); }, b) }] }); }
        };
      };
      await load();
    },
  };

  /* ---------------- platform settings ---------------- */
  SL.pages.platform = {
    async render(el) {
      const j = await SL.get(A + '/platform'); const s = j.settings; const tab = {};
      const F = (id, l, v, o = {}) => `<div class="field ${o.full ? 'full' : ''}"><label>${l}</label>${o.secret ? `<div class="inwrap"><input class="input" type="password" id="${id}" value="${esc(v || '')}" autocomplete="off"><button class="eye" type="button">${SL.i('eye')}</button></div>` : `<input class="input" id="${id}" value="${esc(v ?? '')}" placeholder="${esc(o.ph || '')}" ${o.type ? `type="${o.type}"` : ''}>`}${o.hint ? `<small class="muted xs">${o.hint}</small>` : ''}</div>`;
      const dd = s.month_discounts;
      el.innerHTML = `<div class="pagehead"><div><h1>Platform settings</h1><p>Global configuration for your Social Loop installation.</p></div><div class="actions"><button class="btn btn-primary" id="sv">${SL.i('check')}Save all</button></div></div>
      <div class="col gap14">
      <div class="card"><div class="chead"><span class="ico">${SL.i('globe')}</span><div class="grow"><h3>General</h3></div></div><div class="fgrid">${F('app_name', 'Product name', s.app_name)}${F('public_url', 'Public URL (HTTPS)', s.public_url, { ph: 'https://app.yourdomain.com', hint: 'Used for webhooks, OAuth callbacks and media links.' })}<label class="row gap10"><input type="checkbox" class="check" id="signup_open" ${s.signup_open ? 'checked' : ''}>Allow new sign-ups</label></div></div>
      <div class="card"><div class="chead"><span class="ico" style="background:#1877f2;color:#fff">${SL.i('plug')}</span><div class="grow"><h3>Meta app (Facebook · Instagram · WhatsApp)</h3><small>Enables one-click connect for all your users</small></div></div><div class="fgrid">${F('meta_app_id', 'App ID', s.meta_app_id)}${F('meta_app_secret', 'App secret', s.meta_app_secret, { secret: 1 })}${F('meta_verify_token', 'Webhook verify token', s.meta_verify_token, { hint: 'Paste the same token in the Meta developer console.' })}<div class="field"><label>Webhook callback URL</label>${SL.copyline((s.public_url || location.origin) + '/webhook/meta')}</div><div class="field full"><label>OAuth redirect URI to whitelist</label>${SL.copyline((s.public_url || location.origin) + '/connect/meta/callback')}</div></div></div>
      <div class="card"><div class="chead"><span class="ico" style="background:linear-gradient(135deg,#feda75,#d62976,#4f5bd5);color:#fff">${SL.i('plug')}</span><div class="grow"><h3>Instagram Login (no Facebook Page needed)</h3><small>Meta app → Instagram → API setup with Instagram login: copy the Instagram app ID &amp; secret (different from the Meta App ID)</small></div></div><div class="fgrid">${F('ig_app_id', 'Instagram app ID', s.ig_app_id)}${F('ig_app_secret', 'Instagram app secret', s.ig_app_secret, { secret: 1 })}<div class="field full"><label>Valid OAuth redirect URI (Instagram business login)</label>${SL.copyline((s.public_url || location.origin) + '/connect/instagram/callback')}</div></div></div>
      <div class="card"><div class="chead"><span class="ico" style="background:#25d366;color:#fff">${SL.i('plug')}</span><div class="grow"><h3>WhatsApp Embedded Signup</h3><small>Facebook Login for Business → Configurations → create one for WhatsApp Embedded Signup, paste its Configuration ID</small></div></div><div class="fgrid">${F('wa_config_id', 'Configuration ID', s.wa_config_id, { full: 1 })}</div></div>
      <div class="card"><div class="chead"><span class="ico">${SL.i('user')}</span><div class="grow"><h3>Google sign-in</h3></div></div><div class="fgrid">${F('google_client_id', 'Client ID', s.google_client_id)}${F('google_client_secret', 'Client secret', s.google_client_secret, { secret: 1 })}<div class="field full"><label>Authorized redirect URI</label>${SL.copyline((s.public_url || location.origin) + '/auth/google/callback')}</div></div></div>
      <div class="card"><div class="chead"><span class="ico">${SL.i('wallet')}</span><div class="grow"><h3>Payments</h3><small>Customers pay with “Send Money” to these numbers</small></div></div><div class="fgrid">${F('bkash_number', 'bKash number', s.bkash_number, { ph: '01XXXXXXXXX' })}${F('nagad_number', 'Nagad number', s.nagad_number, { ph: '01XXXXXXXXX' })}${F('pay_note', 'Note shown at checkout', s.pay_note, { full: 1, ph: 'e.g. Personal numbers — use Send Money only.' })}<div class="field full"><label>Multi-month discounts (%)</label><div class="row gap10 wrap">${['3', '6', '12'].map((k) => `<div class="row gap6"><span class="small bold">${k} mo</span><input class="input sm" style="width:80px" type="number" data-disc="${k}" value="${dd[k] ?? 0}"><span class="muted">%</span></div>`).join('')}</div></div></div></div>
      <div class="card"><div class="chead"><span class="ico">${SL.i('cpu')}</span><div class="grow"><h3>Platform AI key</h3><small>Used by customers who choose “Platform AI key”. Their usage is tracked.</small></div><button class="btn btn-ghost btn-sm" id="tai">${SL.i('shield')}Test</button></div><div class="fgrid"><div class="field"><label>Provider</label><select class="select" id="ai_p">${j.catalog.map((p) => `<option value="${p.id}" ${s.ai.provider === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div><div class="field"><label>Model</label><input class="input" id="ai_m" list="mdl" value="${esc(s.ai.model)}"><datalist id="mdl"></datalist></div><div class="field full"><label>API keys <span class="muted" style="font-weight:500">— add several free keys; when one runs out or is busy, the next one is used</span></label>${(s.ai.key_tails || []).length ? `<div class="row gap6 wrap" style="margin-bottom:8px">${s.ai.key_tails.map((t, i) => `<span class="pill green nodot">saved ${esc(t)}<button type="button" data-rmk="${i}" style="border:0;background:none;cursor:pointer;margin-left:6px;font-weight:800">✕</button></span>`).join('')}</div>` : ''}<div id="akrows"><input class="input akin" type="password" style="margin-bottom:6px" placeholder="Paste a new key to ADD it (saved keys are kept)" autocomplete="off"></div><button class="btn btn-soft btn-sm" type="button" id="akadd">${SL.i('plus')}Add another key</button></div></div></div>
      <div class="card"><div class="chead"><span class="ico">${SL.i('mail')}</span><div class="grow"><h3>Email (SMTP)</h3><small>For email alerts</small></div><button class="btn btn-ghost btn-sm" id="tsm">${SL.i('send')}Send test</button></div><div class="fgrid">${F('smtp_host', 'Host', s.smtp_host, { ph: 'smtp.gmail.com' })}${F('smtp_port', 'Port', s.smtp_port, { type: 'number' })}${F('smtp_user', 'Username', s.smtp_user)}${F('smtp_pass', 'Password', s.smtp_pass, { secret: 1 })}${F('smtp_from', 'From address', s.smtp_from, { full: 1 })}</div></div></div>`;
      const fill = () => { const p = j.catalog.find((x) => x.id === $('#ai_p').value); $('#mdl').innerHTML = p.models.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join(''); }; fill(); $('#ai_p').onchange = () => { fill(); $('#ai_m').value = ''; };
      const val = (id) => $('#' + id).value;
      const collect = () => ({ app_name: val('app_name'), public_url: val('public_url'), signup_open: $('#signup_open').checked, meta_app_id: val('meta_app_id'), meta_app_secret: val('meta_app_secret'), meta_verify_token: val('meta_verify_token'), ig_app_id: val('ig_app_id'), ig_app_secret: val('ig_app_secret'), wa_config_id: val('wa_config_id'), google_client_id: val('google_client_id'), google_client_secret: val('google_client_secret'), bkash_number: val('bkash_number'), nagad_number: val('nagad_number'), pay_note: val('pay_note'), month_discounts: Object.fromEntries($$('[data-disc]').map((i) => [i.dataset.disc, i.value || 0])), smtp_host: val('smtp_host'), smtp_port: val('smtp_port'), smtp_user: val('smtp_user'), smtp_pass: val('smtp_pass'), smtp_from: val('smtp_from'), ai: { provider: val('ai_p'), model: val('ai_m'), key: $$('.akin').map((x) => x.value.trim()).filter(Boolean).join('\n') } });
      $('#akadd').onclick = () => { const i = document.createElement('input'); i.className = 'input akin'; i.type = 'password'; i.style.marginBottom = '6px'; i.placeholder = 'Another API key'; i.autocomplete = 'off'; $('#akrows').appendChild(i); i.focus(); };
      $$('[data-rmk]').forEach((b) => (b.onclick = (e) => SL.guard(async () => { await SL.put(A + '/platform', { ai: { provider: val('ai_p'), model: val('ai_m'), remove: +b.dataset.rmk } }); SL.toast('Key removed'); SL.go(location.hash); }, e.currentTarget)));
      const save = () => SL.put(A + '/platform', collect());
      $('#sv').onclick = (e) => SL.guard(async () => { await save(); SL.toast('Settings saved'); }, e.currentTarget);
      $('#tai').onclick = (e) => SL.guard(async () => { await save(); const r = await SL.post(A + '/platform/test-ai', {}); SL.toast(r.message, r.ok ? 'success' : 'error', { ms: 6000 }); }, e.currentTarget);
      $('#tsm').onclick = (e) => SL.guard(async () => { await save(); const r = await SL.post(A + '/platform/test-smtp', {}); SL.toast(r.ok ? 'Test email sent to your admin address' : r.error, r.ok ? 'success' : 'error', { ms: 6000 }); }, e.currentTarget);
    },
  };

  /* ---------------- logs ---------------- */
  SL.pages.logs = {
    async render(el) {
      let level = '', off = 0; const lim = 50;
      el.innerHTML = `<div class="pagehead"><div><h1>System logs</h1><p>Errors and events across all users.</p></div><div class="actions"><button class="btn btn-ghost" id="clr">${SL.i('trash')}Clear all</button></div></div><div class="toolbar">${[['', 'All'], ['info', 'Info'], ['warn', 'Warnings'], ['error', 'Errors']].map(([k, l]) => `<span class="chip ${k === '' ? 'on' : ''}" data-lv="${k}">${l}</span>`).join('')}</div><div class="card" style="padding:0;overflow:auto" id="lg"></div><div id="pg"></div>`;
      const load = async () => {
        const j = await SL.get(A + `/logs?` + SL.qs({ level, limit: lim, offset: off })); const col = { info: 'info', warn: 'pending', error: 'failed' };
        $('#lg').innerHTML = j.items.length ? `<table class="t"><tbody>${j.items.map((a) => `<tr><td style="width:90px">${SL.pill(col[a.level] || 'info', a.level)}</td><td><b>${esc(a.title)}</b><div class="xs muted" style="white-space:pre-wrap;word-break:break-word">${esc(a.detail || '')}</div></td><td class="xs muted">${esc(a.email || 'system')}</td><td class="xs muted" style="white-space:nowrap">${SL.datetime(a.created_at)}</td></tr>`).join('')}</tbody></table>` : SL.empty('activity', 'No logs');
        $('#pg').innerHTML = SL.pager(j.total, off, lim);
      };
      el.onclick = async (e) => { const t = e.target, lv = t.closest('[data-lv]'); if (lv) { level = lv.dataset.lv; $$('[data-lv]', el).forEach((c) => c.classList.toggle('on', c === lv)); off = 0; return load(); } const pg = t.closest('[data-pg]'); if (pg) { off = Math.max(0, off + +pg.dataset.pg * lim); return load(); } if (t.closest('#clr') && await SL.confirm({ danger: true, title: 'Clear all system logs?', confirmText: 'Clear' })) { await SL.del(A + '/logs'); load(); } };
      await load();
    },
  };

  /* ---------------- boot + new-payment popup ---------------- */
  let lastPending = null;
  async function watchPayments() {
    if (document.hidden) return;
    try {
      const j = await SL.get(A + '/payments?status=pending&limit=5'); const n = j.counts.pending || 0;
      const b = $('#nav a[data-r="payments"] .bdg'); if (b) { b.textContent = n || ''; b.classList.toggle('on', !!n); }
      if (lastPending !== null && n > lastPending) {
        const p = j.items[0]; SL.sound && SL.sound();
        const m = SL.modal({ icon: 'bell', title: 'New membership request', body: `<div class="sblock" style="background:var(--grad-soft);border-color:#ffd9b3"><b style="font-size:17px">${esc(p.user_name)}</b><div class="muted small">${esc(p.user_email)}</div><div class="mt14 row between"><span><b>${esc(p.plan_name)}</b> × ${p.months} month(s)</span><b style="font-size:24px">${SL.money(p.amount)}</b></div><div class="xs muted mt8">${p.method.toUpperCase()} · TrxID <span class="mono bold">${esc(p.txn_id)}</span></div></div>`, actions: [{ label: 'Later', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Review now', icon: 'check', onClick: (x) => { x.close(); SL.go('#/payments'); SL.refreshPayments && SL.refreshPayments(); } }] });
      }
      lastPending = n;
    } catch (e) { /* ignore */ }
  }
  SL.boot({
    name: 'Social Loop', tag: 'Admin console', home: 'overview', adminOnly: true, nav: NAV, searchPh: 'Search users by name or email…',
    search: async (q) => {
      const j = await SL.get(A + '/users?' + SL.qs({ q, limit: 6 }));
      return j.items.length ? '<h6>Users</h6>' + j.items.map((u) => `<a href="#/users">${SL.avatar(u.name, u.avatar, 30)}<div><b>${esc(u.name)}</b><div class="xs muted">${esc(u.email)}</div></div></a>`).join('') : '<div class="empty" style="padding:22px">No matches</div>';
    },
    onReady: () => { document.getElementById('boot') && document.getElementById('boot').remove(); watchPayments(); setInterval(watchPayments, 8000); },
  });
})();
