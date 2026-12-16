/* Connect: accounts / AI models / website */
(function () {
  const SL = window.SL, esc = SL.esc, $ = SL.$, $$ = SL.$$;
  const pcol = { facebook: '#1877f2', instagram: '#e1306c', whatsapp: '#25d366' };

  /* ---------------- accounts ---------------- */
  const PNAME = { facebook: 'Facebook Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp Business' };
  const PDESC = { facebook: 'Messenger inbox, comment replies and AI sales assistant for your Page.', instagram: 'Instagram DMs and comments. Connect directly with your Instagram Professional account.', whatsapp: 'WhatsApp Business messages in the same inbox.' };
  function oneClick(p, j) {
    const off = 'pointer-events:none;opacity:.5';
    const btn = (href, ok, label, pp, extra = '') => `<a class="btn btn-primary" ${href ? `href="${href}"` : ''} ${extra} style="height:46px;padding:0 22px;${ok ? '' : off}">${SL.logo(pp, 22)}${label}</a>`;
    const warn = (t) => `<div class="alert mb14">${SL.i('info')}<span>${t}</span></div>`;
    if (p === 'instagram') {
      return `<p class="muted mb14">Log in with your Instagram Professional (Business/Creator) account. No Facebook Page is needed.</p>
        ${j.ig_ready ? '' : warn('Instagram login hasn’t been enabled by the platform admin yet — use Manual connect below' + (j.meta_ready ? ', or the Facebook Page method.' : '.'))}
        <div class="row gap10 wrap">${btn('/connect/instagram/start', j.ig_ready, 'Continue with Instagram', 'instagram')}
        ${j.meta_ready ? `<a class="btn btn-ghost" href="/connect/meta/start?target=instagram" style="height:46px">Use my Facebook Page instead</a>` : ''}</div>`;
    }
    if (p === 'whatsapp') {
      return `<p class="muted mb14">Official WhatsApp Embedded Signup. Choose how your number is set up:</p>
        ${j.wa_ready ? '' : warn('WhatsApp Embedded Signup hasn’t been enabled by the platform admin yet — use Manual connect below.')}
        <div class="row gap10 wrap">${btn('', j.wa_ready, 'Connect WhatsApp Business', 'whatsapp', 'id="wa-es" data-mode="new"')}
        <a class="btn btn-ghost ${j.wa_ready ? '' : 'disabled'}" id="wa-es2" data-mode="coex" style="height:46px;${j.wa_ready ? '' : off}">Use my existing WhatsApp Business app (phone + dashboard)</a></div>
        <div class="xs muted mt14" id="wa-st"></div>`;
    }
    return `<p class="muted mb14">Log in with Facebook and choose the Page(s) to connect.</p>
      ${j.meta_ready ? '' : warn('One-click connect hasn’t been enabled by the platform admin yet — use Manual connect below.')}
      ${btn('/connect/meta/start?target=facebook', j.meta_ready, 'Continue with Facebook', 'facebook')}`;
  }
  let fbSdk;
  function loadFB(appId, ver) {
    if (fbSdk) return fbSdk;
    fbSdk = new Promise((res, rej) => {
      window.fbAsyncInit = () => { window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: ver }); res(window.FB); };
      const s = document.createElement('script'); s.async = true; s.src = 'https://connect.facebook.net/en_US/sdk.js'; s.onerror = () => { fbSdk = null; rej(new Error('Could not load the Facebook SDK (blocked by browser or network).')); };
      document.head.appendChild(s);
    });
    return fbSdk;
  }
  async function embeddedSignup(j, mode, st, done) {
    const say = (t) => { if (st) st.textContent = t; };
    try {
      say('Opening Meta…');
      const FB = await loadFB(j.app_id, j.graph_ver || 'v21.0');
      let ids = null;
      const onMsg = (ev) => {
        if (!/facebook\.com$/.test(new URL(ev.origin).hostname)) return;
        try { const d = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data; if (d && d.type === 'WA_EMBEDDED_SIGNUP') { if (d.event && d.event.startsWith('FINISH')) ids = d.data || {}; else if (d.event === 'CANCEL') say('Cancelled.'); } } catch (e) { /* not ours */ }
      };
      window.addEventListener('message', onMsg);
      const extras = { setup: {}, sessionInfoVersion: '3' };
      if (mode === 'coex') extras.featureType = 'whatsapp_business_app_onboarding';
      FB.login((resp) => {
        setTimeout(async () => {
          window.removeEventListener('message', onMsg);
          const code = resp && resp.authResponse && resp.authResponse.code;
          if (!code) { say('Not completed. You can try again.'); return; }
          say('Finishing…');
          const r = await SL.post('/api/connect/whatsapp/embedded', { code, phone_number_id: ids && ids.phone_number_id, waba_id: ids && ids.waba_id, coexistence: mode === 'coex' });
          if (r.ok) { SL.toast('WhatsApp connected' + (r.coexistence ? ' (works on your phone too)' : ''), 'success'); if (r.warning) SL.toast(r.warning, 'warning', { ms: 9000 }); done(); } else say(r.error || 'Failed');
        }, 600);
      }, { config_id: j.wa_config_id, response_type: 'code', override_default_response_type: true, extras });
    } catch (e) { say(e.message || 'Failed'); }
  }
  function connectModal(p, j, done) {
    const ph = { facebook: ['Page ID', 'Page access token', ''], instagram: ['Instagram Business Account ID', 'Access token', 'Linked Facebook Page ID (recommended)'], whatsapp: ['Phone Number ID', 'System-user / permanent access token', 'WhatsApp Business Account (WABA) ID'] }[p];
    const m = SL.modal({ size: 'lg', icon: 'plug', title: 'Connect ' + PNAME[p], body: `<div class="row gap10 mb14">${SL.logo(p, 38)}<div class="muted small">${PDESC[p]}</div></div>
      <div id="cm-one">${oneClick(p, j)}</div>
      <div class="sblock mt14"><div class="row" style="cursor:pointer" id="mtoggle"><span class="thumb">${SL.i('key')}</span><div class="grow"><b>Manual connect</b><div class="small muted">Advanced — paste an access token yourself</div></div><span id="marr">${SL.i('chevd')}</span></div>
      <div id="cm-man" class="hidden mt14"><div class="fgrid"><div class="field"><label>${ph[0]}</label><input class="input" id="m-id" autocomplete="off"></div><div class="field full"><label>Access token</label><div class="inwrap"><input class="input" type="password" id="m-t" autocomplete="off" placeholder="${ph[1]}"><button class="eye" type="button">${SL.i('eye')}</button></div></div>${p === 'facebook' ? '' : `<div class="field"><label>${ph[2]}</label><input class="input" id="m-x1" autocomplete="off"></div>`}<div class="field"><label>App secret (only for your own Meta app)</label><input class="input" type="password" id="m-sec" autocomplete="off" placeholder="Optional"></div></div>
        <hr style="border:0;border-top:1px dashed var(--line2);margin:16px 0"><b class="small">Webhook settings for your own Meta app</b><div class="xs muted mb8">Add this callback URL & verify token in Meta → Webhooks and subscribe to <span class="mono">${{ facebook: 'messages, messaging_postbacks, feed', instagram: 'messages, comments', whatsapp: 'messages' }[p]}</span>.</div><div class="col gap6"><div><div class="xs muted">Callback URL</div>${SL.copyline(j.webhook_url)}</div><div><div class="xs muted">Verify token</div>${SL.copyline(j.verify_token || '')}</div></div></div></div>`,
      actions: [{ label: 'Close', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Connect account', icon: 'plug', id: 'cm-go', onClick: (x, b) => SL.guard(async () => { const r = await SL.post('/api/connections/manual', { platform: p, external_id: $('#m-id', m.el).value, token: $('#m-t', m.el).value, page_id: p === 'instagram' ? $('#m-x1', m.el).value : '', waba_id: p === 'whatsapp' ? $('#m-x1', m.el).value : '', app_secret: $('#m-sec', m.el).value }); SL.toast(r.warning || 'Account connected', r.warning ? 'warn' : 'success', { ms: 6000 }); x.close(); done(); }, b) }] });
    const go = () => m['Connect account'];
    const sw = (open) => { $('#cm-man', m.el).classList.toggle('hidden', !open); $('#marr', m.el).style.transform = open ? 'rotate(180deg)' : ''; const g = go(); if (g) g.style.display = open ? '' : 'none'; };
    m.el.addEventListener('click', (e) => { if (e.target.closest('#mtoggle')) sw($('#cm-man', m.el).classList.contains('hidden')); });
    m.el.addEventListener('click', (e) => { const w = e.target.closest('#wa-es,#wa-es2'); if (w && j.wa_ready) { e.preventDefault(); embeddedSignup(j, w.dataset.mode, $('#wa-st', m.el), () => { m.close(); done(); }); } });
    setTimeout(() => sw(false), 0);
  }
  async function accountsTab(box, ctx) {
    const j = await SL.get('/api/connections');
    const by = (p) => j.items.filter((c) => c.platform === p);
    const used = j.items.length, max = j.max_accounts;
    if (ctx.query.get('ok')) SL.toast(ctx.query.get('ok'), 'success', { ms: 7000 });
    box.innerHTML = `${ctx.query.get('error') ? `<div class="alert red mb14">${SL.i('alert')}<span>${esc(ctx.query.get('error'))}</span></div>` : ''}
      <div class="row between wrap mb14"><div><h3 style="font-size:18px">Integrations</h3><div class="small muted">Connect each channel separately — one click or manually with your own token.</div></div><div class="small muted">${max ? `<b>${used}</b> / ${max} accounts` : `<b>${used}</b> accounts connected`}</div></div>
      <div class="grid g3 mb14">${['facebook', 'instagram', 'whatsapp'].map((p) => `<div class="card col" style="gap:0"><div class="row">${SL.logo(p, 44)}<div class="grow"><b style="font-size:16px">${PNAME[p]}</b><div class="xs muted">${by(p).length ? by(p).length + ' connected' : 'Not connected'}</div></div><span class="statdot ${by(p).length ? '' : 'gray'}"></span></div>
        <p class="muted small mt14" style="min-height:40px">${PDESC[p]}</p>
        ${by(p).length ? `<div class="col gap6 mb14">${by(p).map((c) => `<div class="row" style="padding:10px;background:#fafbfc;border-radius:14px;border:1px solid var(--line)">${SL.avatar(c.name, c.picture, 34)}<div class="grow" style="min-width:0"><b class="ellip" style="display:block">${esc(c.name)}</b><span class="xs muted"><span class="statdot ${c.status === 'active' ? '' : 'red'}" style="width:7px;height:7px;animation:none"></span> ${c.status === 'active' ? (c.last_event_at ? 'Last event ' + SL.ago(c.last_event_at) + ' ago' : 'Connected') : esc(c.last_error || 'Needs attention')}${c.display ? ' · ' + esc(c.display) : ''}</span></div><button class="btn btn-xs btn-ghost btn-icon" data-test="${c.id}" title="Test connection">${SL.i('refresh')}</button><button class="btn btn-xs btn-danger btn-icon" data-disc="${c.id}" title="Disconnect">${SL.i('x')}</button></div>`).join('')}</div>` : ''}
        <button class="btn ${by(p).length ? 'btn-soft' : 'btn-primary'}" data-cp="${p}" style="margin-top:auto">${SL.i('plug')}${by(p).length ? 'Connect another' : 'Connect Integration'}</button></div>`).join('')}</div>
      ${/^https:/.test(j.base) ? '' : `<div class="alert mt14">${SL.i('alert')}<span>Your site is not on HTTPS (<span class="mono">${esc(j.base)}</span>). Facebook, Instagram and WhatsApp only deliver messages to an HTTPS address — set up your domain & SSL on the VPS (see README) and set the public URL in the admin panel.</span></div>`}`;
    box.onclick = async (e) => {
      const cp = e.target.closest('[data-cp]'); if (cp) return connectModal(cp.dataset.cp, j, () => accountsTab(box, ctx));
      const d = e.target.closest('[data-disc]'); if (d && await SL.confirm({ danger: true, title: 'Disconnect this account?', text: 'The bot and inbox stop receiving messages from it. Existing conversations stay in Social Loop.', confirmText: 'Disconnect' })) { await SL.del('/api/connections/' + d.dataset.disc); SL.toast('Disconnected'); accountsTab(box, ctx); }
      const t = e.target.closest('[data-test]'); if (t) { await SL.guard(async () => { const r = await SL.post(`/api/connections/${t.dataset.test}/test`); SL.toast(r.ok ? 'Connection works ✔' : r.error, r.ok ? 'success' : 'error', { ms: 6000 }); accountsTab(box, ctx); }, t); }
    };
    if (ctx.query.get('pick')) pickModal(ctx.query.get('target') || 'all', () => accountsTab(box, ctx));
  }
  async function pickModal(target, done) {
    const j = await SL.get('/api/connect/meta/pending'); target = j.target || target;
    const pages = target === 'instagram' ? j.pages.filter((p) => p.instagram) : target === 'whatsapp' ? [] : j.pages;
    const wa = target === 'facebook' || target === 'instagram' ? [] : j.whatsapp;
    const fin = () => history.replaceState(null, '', '#/connect');
    if (!pages.length && !wa.length) { SL.toast(target === 'instagram' ? 'No Instagram Business account is linked to your Facebook Pages.' : target === 'whatsapp' ? 'No WhatsApp Business numbers found on that Facebook account.' : 'No Pages found on that Facebook account.', 'warn', { ms: 7000 }); fin(); return; }
    const m = SL.modal({ size: 'lg', icon: 'plug', title: 'Choose what to connect', persist: true, body: `<p class="muted mb14">Select the accounts Social Loop should manage.</p>${pages.map((p) => `<div class="sblock row" style="padding:14px;margin-bottom:10px">${target === 'instagram' ? '' : `<input type="checkbox" class="check" data-pg="${p.id}" checked>`}${SL.avatar(p.name, p.picture, 40)}<div class="grow"><b>${esc(p.name)}</b><div class="xs muted">${target === 'instagram' ? 'Facebook Page linked to Instagram' : 'Facebook Page · Messenger & comments'}</div></div>${p.instagram ? `<label class="row gap6"><input type="checkbox" class="check" data-ig="${p.instagram.id}" checked>${SL.logo('instagram', 22)}<span class="small bold">@${esc(p.instagram.username || 'instagram')}</span></label>` : '<span class="xs muted">No Instagram linked</span>'}</div>`).join('')}${wa.length ? `<h4 style="margin:16px 0 8px">WhatsApp Business numbers</h4>${wa.map((w) => `<div class="sblock row" style="padding:14px;margin-bottom:10px"><input type="checkbox" class="check" data-wa="${w.id}" checked>${SL.logo('whatsapp', 34)}<div class="grow"><b>${esc(w.number || w.id)}</b><div class="xs muted">${esc(w.name || '')}</div></div></div>`).join('')}` : ''}`,
      actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => { x.close(); fin(); } }, { label: 'Connect selected', icon: 'check', onClick: (x, b) => SL.guard(async () => { const g = (a) => $$(`[data-${a}]:checked`, m.el).map((i) => i.dataset[a]); const r = await SL.post('/api/connect/meta/finish', { pages: g('pg'), instagram: g('ig'), whatsapp: g('wa') }); r.errors.forEach((er) => SL.toast(er, 'error', { ms: 7000 })); if (r.connected.length) SL.toast('Connected: ' + r.connected.join(', ')); x.close(); fin(); done(); }, b) }] });
  }

  /* ---------------- AI models ---------------- */
  async function aiTab(box) {
    const j = await SL.get('/api/ai'); const paid = j.is_paid;
    let sel = (j.connections.find((c) => c.is_active) || {}).provider || 'gemini', model = (j.connections.find((c) => c.is_active) || {}).model || '', filter = 'all', q = '', live = null;
    const capB = (m) => ['text', 'image', 'audio', 'video'].map((k) => `<span class="cap ${m[k] ? 'y' : ''}" title="${m[k] ? 'Understands' : 'Cannot understand'} ${k === 'audio' ? 'voice' : k}">${SL.i({ text: 'text', image: 'image', audio: 'mic', video: 'video' }[k])}${{ text: 'Text', image: 'Image', audio: 'Voice', video: 'Video' }[k]}</span>`).join('');
    const mediaCard = () => {
      const md = j.media || { settings: {}, kinds: {} }; const lab = { image: ['Images', 'image'], audio: ['Voice messages', 'mic'], video: ['Videos', 'video'] };
      return `<div class="card mb14"><div class="chead"><span class="ico">${SL.i('layers')}</span><div class="grow"><h3>Media understanding</h3><small>If your main model can’t see images, hear voice or watch video, a helper model reads them for it — so the bot never ignores a customer’s photo or voice note</small></div></div><div class="col gap10">${['image', 'audio', 'video'].map((k) => { const s = md.kinds[k] || {}; const cur = md.settings[k] || 'auto'; const st = s.native ? `<span class="pill green nodot">Main model understands it natively</span>` : s.helper ? `<span class="pill info nodot">Helper: ${esc(s.helper)}</span>` : `<span class="pill red nodot">No helper available — add a Gemini or OpenAI key</span>`; return `<div class="row gap10 wrap" style="padding:10px 12px;background:#fafbfc;border:1px solid var(--line);border-radius:14px"><span class="thumb">${SL.i(lab[k][1])}</span><b style="min-width:120px">${lab[k][0]}</b><div class="grow">${st}${k === 'video' && !s.native && s.ffmpeg === false ? ' <span class="xs muted">ffmpeg not installed — only short clips with a Gemini helper work</span>' : ''}</div><select class="select" data-media="${k}" style="width:190px"><option value="auto" ${cur === 'auto' ? 'selected' : ''}>Automatic</option>${j.connections.map((c) => `<option value="${c.id}" ${String(cur) === String(c.id) ? 'selected' : ''}>Use ${esc(c.provider)}</option>`).join('')}<option value="off" ${cur === 'off' ? 'selected' : ''}>Off</option></select></div>`; }).join('')}</div></div>`;
    };
    const draw = () => {
      const prov = j.catalog.find((p) => p.id === sel); const existing = j.connections.find((c) => c.provider === sel);
      let models = (live || prov.models).slice().reverse().filter((m) => (filter === 'all' || m[filter]) && (!q || (m.id + m.label).toLowerCase().includes(q)));
      const inner = `<div class="card mb14"><div class="chead"><span class="ico">${SL.i('key')}</span><div class="grow"><h3>Who pays for AI?</h3><small>Choose how the bot gets its AI power</small></div></div><div class="grid g2"><div class="pcard ${j.key_mode === 'own' ? 'on' : ''}" data-km="own"><span class="pi" style="background:var(--grad)">${SL.i('key', 20)}</span><div><b>My own API key</b><div class="xs muted">You pay the AI provider directly — best price, full control</div></div></div><div class="pcard ${j.key_mode === 'platform' ? 'on' : ''}" data-km="platform"><span class="pi" style="background:#3b5bdb">${SL.i('zap', 20)}</span><div><b>Platform AI key</b><div class="xs muted">Use Social Loop’s AI — usage is tracked ${j.platform.ready ? '' : '· <span style="color:var(--red)">not set up yet</span>'}</div></div></div></div></div>
      ${mediaCard()}
      ${j.key_mode === 'platform' ? `<div class="alert blue">${SL.i('zap')}<span>You’re using the platform’s AI${j.platform.ready ? ` (<b>${esc(j.platform.provider)} · ${esc(j.platform.model)}</b>)` : ''}. No key needed.</span></div>` : `
      <div class="card mb14"><div class="chead"><span class="ico">${SL.i('cpu')}</span><div class="grow"><h3>Choose an AI</h3><small>Every model each provider has released is listed, with what it can understand</small></div></div><div class="pgrid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px">${j.catalog.map((p) => `<div class="pcard ${sel === p.id ? 'on' : ''}" data-prov="${p.id}" style="padding:11px 12px"><span class="pi" style="background:${p.color};width:36px;height:36px;font-size:14px">${esc(p.name[0])}</span><div style="min-width:0"><b class="ellip" style="display:block">${esc(p.name)}</b><div class="xs muted">${p.models.length} models${j.connections.find((c) => c.provider === p.id) ? ' · <span style="color:var(--green)">saved</span>' : ''}</div></div></div>`).join('')}</div></div>
      <div class="card mb14"><div class="chead"><span class="ico" style="background:${prov.color};color:#fff;font-weight:800">${esc(prov.name[0])}</span><div class="grow"><h3>${esc(prov.name)}</h3><small>Get a key at <a href="${esc(prov.docs)}" target="_blank" rel="noopener" style="color:var(--o2);font-weight:700">${esc(prov.docs.replace('https://', ''))}</a></small></div></div>
        <div class="field mb14"><label>API key ${existing ? `<span class="pill green nodot" style="margin-left:6px">saved ${esc(existing.key_tail)}</span>` : ''}</label><div class="inwrap"><input class="input" type="password" id="ak" placeholder="${existing ? 'Leave empty to keep the saved key' : esc(prov.key_hint)}" autocomplete="off"><button class="eye" type="button">${SL.i('eye')}</button></div></div>
        <div class="row between wrap gap6 mb14"><b>Model</b><div class="row gap6 wrap"><div class="inwrap" style="width:200px">${SL.i('search')}<input class="input sm" id="mq" placeholder="Search models" value="${esc(q)}"></div>${[['all', 'All'], ['image', 'Sees images'], ['audio', 'Hears voice'], ['video', 'Watches video']].map(([k, l]) => `<span class="chip ${filter === k ? 'on' : ''}" data-flt="${k}">${l}</span>`).join('')}<button class="btn btn-sm btn-ghost" id="lm">${SL.i('refresh')}Load live list</button></div></div>
        <div class="col gap6" style="max-height:380px;overflow:auto;padding:2px">${models.map((m) => `<div class="mcard ${model === m.id ? 'on' : ''}" data-m="${esc(m.id)}"><div class="grow" style="min-width:0"><b>${esc(m.label)}</b> <span class="xs muted mono">${esc(m.id)}</span>${m.year ? ` <span class="pill gray nodot xs">${m.year}</span>` : ''}</div><div class="row gap4 wrap" style="justify-content:flex-end">${capB(m)}</div></div>`).join('') || '<div class="muted small">No model matches.</div>'}</div>
        <div class="row gap10 mt14 wrap"><input class="input" id="cm" placeholder="…or type a custom model ID" style="max-width:320px"><span class="grow"></span><button class="btn btn-ghost" id="tk">${SL.i('shield')}Test key</button><button class="btn btn-primary" id="sv">${SL.i('check')}Save & activate</button></div></div>
      ${j.connections.length ? `<div class="card"><div class="chead"><span class="ico">${SL.i('layers')}</span><div class="grow"><h3>Saved AI connections</h3></div></div>${j.connections.map((c) => { const p = j.catalog.find((x) => x.id === c.provider); return `<div class="prow"><span class="pi" style="width:38px;height:38px;border-radius:12px;background:${p.color};color:#fff;display:grid;place-items:center;font-weight:800">${esc(p.name[0])}</span><div class="grow"><b>${esc(p.name)}</b> <span class="muted mono xs">${esc(c.model)}</span><div class="xs muted">Key ${esc(c.key_tail)}</div></div>${c.is_active ? '<span class="pill active">In use</span>' : `<button class="btn btn-xs btn-soft" data-act="${c.id}">Use this</button>`}<button class="btn btn-xs btn-danger btn-icon" data-rm="${c.id}">${SL.i('trash')}</button></div>`; }).join('')}</div>` : ''}`}`;
      box.innerHTML = SL.lock(paid, inner, 'Connecting an AI model is part of the Pro plan. Upgrade to switch on AI replies.');
      const ak = $('#ak', box); if (ak && box._ak) ak.value = box._ak; if (ak) ak.oninput = () => (box._ak = ak.value);
    };
    draw();
    box.onclick = async (e) => {
      const t = e.target;
      const km = t.closest('[data-km]'); if (km) { await SL.guard(() => SL.post('/api/ai/key-mode', { mode: km.dataset.km })); j.key_mode = km.dataset.km; return draw(); }
      const pr = t.closest('[data-prov]'); if (pr) { sel = pr.dataset.prov; live = null; model = (j.connections.find((c) => c.provider === sel) || {}).model || ''; box._ak = ''; return draw(); }
      const fl = t.closest('[data-flt]'); if (fl) { filter = fl.dataset.flt; return draw(); }
      const mc = t.closest('[data-m]'); if (mc) { model = mc.dataset.m; $$('.mcard', box).forEach((x) => x.classList.toggle('on', x === mc)); return; }
      if (t.closest('#lm')) { await SL.guard(async () => { const ex = j.connections.find((c) => c.provider === sel); const r = await SL.post('/api/ai/models', { provider: sel, key: $('#ak', box).value, id: ex && ex.id }); live = r.models; SL.toast(`Loaded ${r.models.length} models from ${sel}`); draw(); }, t.closest('#lm')); return; }
      if (t.closest('#tk')) { await SL.guard(async () => { const ex = j.connections.find((c) => c.provider === sel); const r = await SL.post('/api/ai/test', { provider: sel, key: $('#ak', box).value, id: ex && ex.id }); SL.toast(r.message, r.ok ? 'success' : 'error', { ms: 6000 }); }, t.closest('#tk')); return; }
      if (t.closest('#sv')) { const mdl = $('#cm', box).value.trim() || model; if (!mdl) return SL.toast('Choose a model', 'warn'); await SL.guard(async () => { await SL.post('/api/ai', { provider: sel, key: $('#ak', box).value, model: mdl }); SL.toast('AI connected & activated'); box._ak = ''; aiTab(box); }, t.closest('#sv')); return; }
      const ac = t.closest('[data-act]'); if (ac) { await SL.guard(() => SL.post(`/api/ai/${ac.dataset.act}/activate`, {})); SL.toast('Switched'); return aiTab(box); }
      const rm = t.closest('[data-rm]'); if (rm && await SL.confirm({ danger: true, title: 'Remove this AI connection?', text: 'The saved key is deleted.', confirmText: 'Remove' })) { await SL.del('/api/ai/' + rm.dataset.rm); SL.toast('Removed'); aiTab(box); }
    };
    box.onchange = async (e) => { const md = e.target.closest('[data-media]'); if (md) { await SL.guard(() => SL.put('/api/settings/media', { [md.dataset.media]: md.value })); SL.toast('Saved'); aiTab(box); } };
    box.oninput = (e) => { if (e.target.id === 'mq') { q = e.target.value.toLowerCase(); const pos = e.target.selectionStart; draw(); const n = $('#mq', box); n.focus(); n.setSelectionRange(pos, pos); } };
  }

  /* ---------------- website ---------------- */
  function siteModal(s, done) {
    const base = (SL.user && SL.user.base) || location.origin;
    const orderJs = (u) => `fetch("${u}", {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify({\n    name: "Customer name",\n    phone: "01XXXXXXXXX",\n    address: "Full delivery address",\n    items: [{ product: "Oversized Tee", variant: "White / M", qty: 1, price: 850 }],\n    delivery_charge: 60\n  })\n});`;
    const result = (s) => `<div class="alert blue mb14">${SL.i('check')}<span>Script ready. Paste it just before the closing <span class="mono">&lt;/head&gt;</span> (or <span class="mono">&lt;/body&gt;</span>) tag of every page — Shopify, WordPress, Wix, custom HTML, anything.</span></div>
      <label class="bold small">Tracking script</label><div class="mt8 mb14">${SL.codebox(s.script)}</div>
      <div class="col gap6 small mb14"><div>${SL.i('eye')} Every visitor appears in <b>Customers</b> (channel “Website”, tag <span class="mono">visitor</span>) with pages viewed.</div><div>${SL.i('edit')} Anyone who types a phone number or e-mail in a form — even if they leave without submitting — is saved with tag <span class="mono">form-filled</span>. Passwords & card fields are never read; add <span class="mono">data-sl-ignore</span> to any input to skip it.</div><div>${SL.i('bag')} Orders: call <span class="mono">SocialLoop.order({…})</span> from your checkout, or POST to the order API below.</div></div>
      <label class="bold small">Order API (optional)</label><div class="mt8 mb8">${SL.copyline(s.order_url)}</div>${SL.codebox(orderJs(s.order_url))}
      <div class="row gap10 mt14"><button class="btn btn-soft" id="tst">${SL.i('send')}Send a test order</button><span class="small muted">Creates an order named “Test Buyer”.</span></div>
      <div class="xs muted mt14">Privacy: tell your visitors about this tracking in your site’s privacy policy.</div>`;
    const m = SL.modal({ size: 'lg', icon: 'globe', title: s ? 'Website: ' + s.name : 'Connect Website', body: s ? result(s) : `<p class="muted mb14">Add your website to track visitors, capture people who fill a form, and receive website orders — all inside Customers & Orders.</p><div class="col gap14"><div class="field"><label>Website name</label><input class="input" id="w-n" placeholder="My Shop"></div><div class="field"><label>Website URL (Domains)</label><textarea class="textarea" id="w-d" style="min-height:70px" placeholder="myshop.com, www.myshop.com"></textarea><div class="xs muted mt8">Only these domains can send data. Separate with commas or new lines. Leave empty to allow any domain.</div></div></div>`,
      actions: s ? [{ label: 'Done', icon: 'check', onClick: (x) => { x.close(); done(); } }] : [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Generate Script', icon: 'zap', onClick: (x, b) => SL.guard(async () => { const r = await SL.post('/api/sites', { name: $('#w-n', m.el).value, domains: $('#w-d', m.el).value }); x.close(); siteModal(r.site, done); }, b) }] });
    m.el.addEventListener('click', (e) => { const t = e.target.closest('#tst'); if (t && s) SL.guard(async () => { const r = await fetch(s.order_url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Test Buyer', phone: '01000000000', address: 'Test address', items: [{ product: 'Test product', qty: 1, price: 100 }] }) }); if (!r.ok) throw new Error('Endpoint returned ' + r.status); SL.toast('Test order created — see Orders'); }, t); });
  }
  async function websiteTab(box) {
    const j = await SL.get('/api/sites');
    const draw = () => {
      box.innerHTML = `<div class="row between wrap mb14"><div><h3 style="font-size:18px">Website connect</h3><div class="small muted">Track visitors, capture form leads and receive orders from your websites.</div></div><button class="btn btn-primary" id="addw">${SL.i('plus')}Connect Website</button></div>
      ${j.items.length ? `<div class="grid g2">${j.items.map((s) => `<div class="card"><div class="row">${SL.logo('website', 40)}<div class="grow" style="min-width:0"><b class="ellip" style="display:block;font-size:16px">${esc(s.name)}</b><div class="xs muted ellip">${s.domains.length ? esc(s.domains.join(', ')) : 'Any domain'}</div></div><label class="switch" title="Enable / disable"><input type="checkbox" data-on="${s.id}" ${s.active ? 'checked' : ''}><i></i></label></div>
        <div class="grid g3 mt14" style="gap:8px">${[['Visitors', s.visitors], ['Page views', s.views], ['Form leads', s.leads]].map(([l, v]) => `<div style="background:#fafbfc;border:1px solid var(--line);border-radius:14px;padding:10px;text-align:center"><b style="font-size:20px">${SL.num(v)}</b><div class="xs muted">${l} · 30d</div></div>`).join('')}</div>
        <div class="row gap6 mt14"><span class="xs muted grow">${s.last_seen ? 'Last activity ' + SL.ago(s.last_seen) + ' ago' : 'No activity yet — install the script'}</span><button class="btn btn-xs btn-soft" data-sc="${s.id}">${SL.i('link')}Script</button><button class="btn btn-xs btn-danger btn-icon" data-dw="${s.id}">${SL.i('trash')}</button></div></div>`).join('')}</div>` : `<div class="card">${SL.empty('globe', 'No website connected', 'Add your website to start tracking visitors and orders.')}</div>`}`;
    };
    draw();
    box.onclick = async (e) => {
      const t = e.target;
      if (t.closest('#addw')) return siteModal(null, () => websiteTab(box));
      const sc = t.closest('[data-sc]'); if (sc) return siteModal(j.items.find((s) => s.id == sc.dataset.sc), () => websiteTab(box));
      const dw = t.closest('[data-dw]'); if (dw && await SL.confirm({ danger: true, title: 'Remove this website?', text: 'The script stops working. Customers and orders already collected are kept.', confirmText: 'Remove' })) { await SL.del('/api/sites/' + dw.dataset.dw); SL.toast('Removed'); websiteTab(box); }
    };
    box.onchange = async (e) => { const o = e.target.closest('[data-on]'); if (o) { await SL.put('/api/sites/' + o.dataset.on, { active: o.checked ? 1 : 0 }); SL.toast(o.checked ? 'Enabled' : 'Disabled'); } };
  }

  SL.pages.connect = {
    async render(el, ctx) {
      const tab = ctx.sub || 'accounts';
      el.innerHTML = `<div class="pagehead"><div><h1>Connect</h1><p>Link your channels, AI models, website and other tools.</p></div></div>${SL.tabs([['accounts', 'Accounts', 'plug'], ['ai', 'AI Models', 'cpu', !SL.user.is_paid], ['website', 'Website', 'globe']], tab, 'connect')}<div id="cb">${SL.skel(3, 90)}</div>`;
      const box = $('#cb'); await ({ accounts: accountsTab, ai: aiTab, website: websiteTab }[tab] || accountsTab)(box, ctx);
    },
  };
})();
