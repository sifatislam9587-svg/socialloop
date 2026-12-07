/* Unified inbox */
(function () {
  const SL = window.SL, esc = SL.esc, $ = SL.$, $$ = SL.$$;
  const EMOJI = '😀😃😄😁😊😍🥰😘😉😎🤗🤝🙏👍👌👏🎉🔥💛❤️✨🌟💯✅📦🚚🛍️💳📞⏰😅🙂😢🤔'.match(/\p{Extended_Pictographic}(️)?/gu);
  let S;

  const convHtml = (c, i) => `<div class="conv ${S.cur === c.id ? 'on' : ''} ${c.unread ? 'unread' : ''}" data-id="${c.id}" style="animation-delay:${Math.min(i, 12) * 25}ms"><input type="checkbox" class="check ck" data-ck="${c.id}" ${S.sel.has(c.id) ? 'checked' : ''}>${SL.avatar(c.name, c.picture, 46, c.platform, true)}<div class="grow"><div class="nm"><span class="ellip">${esc(c.name)}</span>${!c.ai_enabled ? `<span title="AI off for this customer" style="color:var(--muted2);font-size:13px">${SL.i('ban')}</span>` : ''}<time>${SL.ago(c.last_msg_at)}</time></div><div class="row gap6"><span class="pv ellip grow">${c.last_out ? `<span class="tick ${c.last_seen ? 'seen' : ''}">${c.last_seen ? '✓✓' : '✓'}</span> ` : ''}${esc(c.last_preview || '')}</span>${c.unread ? `<span class="ub">${c.unread}</span>` : ''}</div></div></div>`;

  const bubble = (m) => {
    const out = m.direction === 'out';
    let inner = '';
    if (m.reply_preview) inner += `<div class="quote">${SL.i('reply')} ${esc(m.reply_preview)}</div>`;
    if (m.url && m.type === 'image') inner += `<img class="mi" src="${esc(m.url)}" data-lb loading="lazy" alt="image">`;
    else if (m.url && m.type === 'video') inner += `<video controls preload="metadata" src="${esc(m.url)}"></video>`;
    else if (m.url && m.type === 'audio') inner += `<audio controls preload="metadata" src="${esc(m.url)}"></audio>`;
    else if (m.url && m.type === 'file') inner += `<a class="fileb" href="${esc(m.url)}" target="_blank">${SL.i('file')} Attachment</a>`;
    else if (m.type !== 'text' && !m.text) inner += `<span style="opacity:.7">${SL.i({ image: 'image', video: 'video', audio: 'mic' }[m.type] || 'file')} ${esc(m.type)} (unavailable)</span>`;
    if (m.ai_note) inner += `<div class="ainote" title="What the AI understood from this ${esc(m.type)}">${SL.i('sparkles')}<span>${esc(m.ai_note)}</span></div>`;
    if (m.text) inner += `<div>${esc(m.text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="text-decoration:underline">$1</a>')}</div>`;
    const tag = out ? (m.sender === 'ai' ? '<span class="mtag">✦ AI</span>' : m.sender === 'followup' ? '<span class="mtag fu">⏱ Follow-up</span>' : '<span class="mtag admin">You</span>') : '';
    return `<div class="msg ${out ? 'out' : 'in'} ${out && m.sender === 'ai' ? 'ai' : ''} ${out && m.sender === 'followup' ? 'followup' : ''} ${m.status === 'failed' ? 'failed' : ''}" data-mid="${m.id}"><div class="bub">${inner}</div><div class="mmeta">${tag}<span>${SL.time(m.created_at)}</span>${m.status === 'failed' ? `<span style="color:var(--red);font-weight:700" title="${esc(m.error || '')}">${SL.i('alert')} Failed</span><a data-retry="${m.id}" style="color:var(--o2);font-weight:700;cursor:pointer">Retry</a>` : ''}${out && m.status !== 'failed' ? `<span class="tick ${m.seen_at ? 'seen' : ''}" title="${m.seen_at ? 'Seen ' + SL.time(m.seen_at) : m.delivered_at ? 'Delivered' : 'Sent'}">${m.seen_at ? '✓✓ Seen' : m.delivered_at ? '✓✓' : '✓'}</span>` : ''}${out && m.sender !== 'customer' ? `<a data-delmsg="${m.id}" style="cursor:pointer;opacity:.5" title="Remove from dashboard">${SL.i('trash')}</a>` : ''}</div></div>`;
  };
  const dayDivs = (msgs) => { let last = '', h = ''; msgs.forEach((m) => { const d = SL.dayLabel(m.created_at); if (d !== last) { h += `<div class="day">${d}</div>`; last = d; } h += bubble(m); }); return h; };

  async function loadList(keepScroll) {
    const j = await SL.get('/api/inbox?' + SL.qs({ q: S.q, filter: S.filter === 'all' ? '' : S.filter, platform: S.platform, limit: 80 }));
    S.items = j.items; S.total = j.total; SL.setNavBadge('inbox', j.unread);
    const box = $('#ibl'); if (!box) return; const sc = box.scrollTop;
    box.innerHTML = j.items.length ? j.items.map(convHtml).join('') : SL.empty('inbox', S.q ? 'No conversations found' : 'No conversations yet', S.q ? 'Try a different search.' : 'Messages from Messenger, Instagram and WhatsApp will appear here.', S.q ? '' : '<a class="btn btn-primary btn-sm" href="#/connect">Connect an account</a>');
    if (keepScroll) box.scrollTop = sc;
  }

  function infoHtml(c) {
    const paid = SL.user.is_paid;
    return `<div class="center"><span class="avwrap">${SL.avatar(c.name, c.picture, 84, c.platform, true).replace('avatar"', 'avatar big"')}</span><h3 style="font-size:18px;margin-top:12px">${esc(c.name)}</h3><div class="row gap6" style="justify-content:center;margin-top:4px">${SL.pill(c.status)}<span class="muted small">${SL.platName(c.platform)}</span></div></div>
      <div class="kv"><div>${SL.i('phone')}<span><small>Phone</small>${esc(c.phone || '—')}</span></div><div>${SL.i('mail')}<span><small>Email</small>${esc(c.email || '—')}</span></div><div>${SL.i('pin')}<span><small>Address</small>${esc(c.address || '—')}</span></div>
      <div>${SL.i('tag')}<span><small>Interested in</small>${esc(c.interest || '—')}</span></div><div>${SL.i('bag')}<span><small>Orders</small>${c.orders_count} · ${SL.money(c.orders_total)}</span></div>
      <div>${SL.i('clock')}<span><small>Follow-up</small>${c.followup_off ? 'Switched off' : c.next_followup ? 'Next ' + SL.inFuture(c.next_followup) : 'None scheduled'}${c.followup_count ? ` · ${c.followup_count} sent` : ''}</span></div>
      <div class="fusw"><span style="flex:1"><small>Follow-up messages</small>${c.followup_off ? 'OFF for this customer' : c.fu_stage === 'stopped' ? 'Stopped by AI' : c.fu_stage === 'revive' ? 'ON · interested customer' : 'ON'}</span><label class="switch"><input type="checkbox" id="fusw" ${c.followup_off ? '' : 'checked'}><i></i></label></div>${c.fu_stage === 'stopped' && !c.followup_off && c.fu_reason ? `<div class="xs muted" style="margin:-4px 0 8px">${esc(c.fu_reason)}</div>` : ''}
      <div>${SL.i('calendar')}<span><small>First contact</small>${SL.date(c.created_at)}</span></div></div>
      ${c.notes ? `<div class="alert mt14" style="font-weight:500">${SL.i('file')}<span>${esc(c.notes)}</span></div>` : ''}
      <div class="col mt20"><button class="btn btn-ghost" data-edit>${SL.i('edit')}Edit details</button><button class="btn btn-soft" data-order>${SL.i('bag')}Create order</button><button class="btn btn-danger" data-delconv>${SL.i('trash')}Delete conversation</button></div>
      ${paid ? '' : `<div class="alert mt14">${SL.i('lock')}<span>AI auto-replies are locked on the Free plan. <a href="#/plans" class="bold" style="text-decoration:underline">Upgrade</a></span></div>`}`;
  }

  function chatShell(c) {
    const paid = SL.user.is_paid, handover = c.human_until > Date.now() / 1000;
    $('#ibc').className = 'ib-chat';
    $('#ibc').innerHTML = `<div class="chat-head"><button class="btn btn-ghost btn-icon backbtn" data-back>${SL.i('chevl')}</button>${SL.avatar(c.name, c.picture, 42, c.platform, true)}<div class="grow"><div class="nm ellip">${esc(c.name)}</div><div class="xs muted">${SL.platName(c.platform)}${handover ? ' · <b style="color:var(--o2)">You are handling this chat</b>' : ''}</div></div>
      <label class="row gap6" title="${paid ? 'Let AI answer this customer' : 'Locked on Free plan'}" style="cursor:pointer"><span class="small bold">AI</span><span class="switch"><input type="checkbox" id="aisw" ${c.ai_enabled ? 'checked' : ''} ${paid ? '' : 'disabled'}><i></i></span></label>
      <button class="btn btn-ghost btn-icon" data-info title="Customer info">${SL.i('user')}</button><button class="btn btn-ghost btn-icon" data-more>${SL.i('more')}</button></div>
      <div class="chat-body" id="cbody"></div>
      <div class="composer" id="comp"><button class="cbtn" data-attach title="Attach image / video / file">${SL.i('paperclip')}</button><button class="cbtn" data-emoji title="Emoji">${SL.i('smile')}</button><textarea id="ctext" rows="1" placeholder="Type a message…  (Enter to send, Shift+Enter for new line)"></textarea><button class="cbtn" data-mic title="Record voice message">${SL.i('mic')}</button><button class="cbtn send" data-send>${SL.i('send')}</button></div>`;
    $('#ibi').innerHTML = infoHtml(c);
  }

  async function openConv(id, fromPoll) {
    S.cur = id; $$('.conv').forEach((x) => x.classList.toggle('on', +x.dataset.id === id));
    const j = await SL.get(`/api/inbox/${id}/messages`); S.msgs = j.messages; S.cust = j.customer; S.hasMore = j.has_more;
    $('#ib').classList.add('chatopen'); chatShell(j.customer);
    const b = $('#cbody'); b.innerHTML = dayDivs(S.msgs); b.scrollTop = b.scrollHeight;
    const row = $(`.conv[data-id="${id}"]`); if (row) { row.classList.remove('unread'); const u = $('.ub', row); u && u.remove(); }
    SL.get('/api/inbox/poll').then((p) => SL.setNavBadge('inbox', p.unread));
    b.onscroll = async () => { if (b.scrollTop < 60 && S.hasMore && !S.loadingOld && S.msgs.length) { S.loadingOld = true; const old = b.scrollHeight; const r = await SL.get(`/api/inbox/${id}/messages?before=${S.msgs[0].id}`); S.msgs = [...r.messages, ...S.msgs]; S.hasMore = r.has_more; b.innerHTML = dayDivs(S.msgs); b.scrollTop = b.scrollHeight - old; S.loadingOld = false; } };
    if (!fromPoll) $('#ctext') && $('#ctext').focus();
  }

  async function refreshChat() {
    if (!S.cur || !S.msgs) return;
    const last = S.msgs.length ? S.msgs[S.msgs.length - 1].id : 0;
    const j = await SL.get(`/api/inbox/${S.cur}/messages?after=${last}`);
    S.cust = j.customer; const info = $('#ibi'); if (info) info.innerHTML = infoHtml(j.customer);
    let rcChanged = false; (j.receipts || []).forEach((r) => { const m = S.msgs.find((x) => x.id === r.id); if (m && (m.seen_at !== r.seen_at || m.delivered_at !== r.delivered_at)) { m.seen_at = r.seen_at; m.delivered_at = r.delivered_at; rcChanged = true; } });
    if (rcChanged && !j.messages.length) { const b = $('#cbody'), keep = b.scrollTop; b.innerHTML = dayDivs(S.msgs); b.scrollTop = keep; }
    if (j.messages.length) { const b = $('#cbody'), atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 140; S.msgs.push(...j.messages); b.innerHTML = dayDivs(S.msgs); if (atEnd) b.scrollTop = b.scrollHeight; }
  }

  async function sendText() {
    const t = $('#ctext'); const text = t.value.trim(); if (!text) return; t.value = ''; t.style.height = '';
    const tmp = { id: 'tmp' + Date.now(), direction: 'out', sender: 'admin', type: 'text', text, created_at: Date.now() / 1000, status: 'sent' };
    const b = $('#cbody'); b.insertAdjacentHTML('beforeend', bubble(tmp).replace('class="msg', 'style="opacity:.6" class="msg')); b.scrollTop = b.scrollHeight;
    try { const r = await SL.post(`/api/inbox/${S.cur}/send`, { text }); S.msgs.push(r.message); }
    catch (e) { SL.toast(e.message, 'error', { ms: 6000 }); }
    await refreshChat().catch(() => {}); b.innerHTML = dayDivs(S.msgs); b.scrollTop = b.scrollHeight; loadList(true);
  }
  async function sendFile(file, type, caption) {
    const b = $('#cbody'); const tmp = { id: 'tmp', direction: 'out', sender: 'admin', type: 'text', text: '⏳ Sending ' + (type || 'file') + '…', created_at: Date.now() / 1000, status: 'sent' };
    b.insertAdjacentHTML('beforeend', bubble(tmp)); b.scrollTop = b.scrollHeight;
    try { const r = await SL.upload(`/api/inbox/${S.cur}/send`, file, { type: type || '', text: caption || '' }); S.msgs.push(r.message); }
    catch (e) { SL.toast(e.message, 'error', { ms: 7000 }); }
    await refreshChat().catch(() => {}); b.innerHTML = dayDivs(S.msgs); b.scrollTop = b.scrollHeight; loadList(true);
  }

  // voice recorder
  let rec = null;
  async function startRec() {
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { SL.toast('Microphone blocked. Voice recording needs HTTPS (or localhost) and mic permission.', 'error', { ms: 6000 }); return; }
    const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : {}); const chunks = []; let cancelled = false, t0 = Date.now();
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.onstop = () => { stream.getTracks().forEach((t) => t.stop()); clearInterval(rec.int); rebuildComposer(); if (!cancelled && chunks.length) { const type = mr.mimeType || 'audio/webm'; sendFile(new File(chunks, 'voice.' + (type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm'), { type }), 'audio'); } rec = null; };
    rec = { mr, cancel: () => { cancelled = true; mr.stop(); }, stop: () => mr.stop() }; mr.start();
    $('#comp').innerHTML = `<button class="cbtn" data-rcancel title="Cancel">${SL.i('trash')}</button><div class="recbar"><span class="dotr"></span><span id="rtime">0:00</span><span class="wave">${Array.from({ length: 22 }, (_, i) => `<i style="animation-delay:${i * 60}ms"></i>`).join('')}</span><span class="grow"></span><span class="small">Recording…</span></div><button class="cbtn send" data-rsend title="Send voice message">${SL.i('send')}</button>`;
    rec.int = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); const r = $('#rtime'); if (r) r.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }, 300);
  }
  function rebuildComposer() { const c = $('#comp'); if (!c) return; c.innerHTML = `<button class="cbtn" data-attach title="Attach image / video / file">${SL.i('paperclip')}</button><button class="cbtn" data-emoji title="Emoji">${SL.i('smile')}</button><textarea id="ctext" rows="1" placeholder="Type a message…  (Enter to send, Shift+Enter for new line)"></textarea><button class="cbtn" data-mic title="Record voice message">${SL.i('mic')}</button><button class="cbtn send" data-send>${SL.i('send')}</button>`; }

  function editModal(c) {
    const m = SL.modal({ icon: 'edit', title: 'Edit customer', body: `<div class="fgrid"><div class="field"><label>Name</label><input class="input" id="e-n" value="${esc(c.name)}"></div><div class="field"><label>Phone</label><input class="input" id="e-p" value="${esc(c.phone || '')}"></div><div class="field"><label>Email</label><input class="input" id="e-e" value="${esc(c.email || '')}"></div><div class="field"><label>Tags</label><input class="input" id="e-t" value="${esc(c.tags || '')}" placeholder="vip, dhaka"></div><div class="field full"><label>Address</label><textarea class="textarea" id="e-a" style="min-height:64px">${esc(c.address || '')}</textarea></div><div class="field full"><label>Private notes</label><textarea class="textarea" id="e-o" style="min-height:64px">${esc(c.notes || '')}</textarea></div></div>`,
      actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Save', onClick: (x, b) => SL.guard(async () => { await SL.put('/api/customers/' + c.id, { name: $('#e-n', m.el).value, phone: $('#e-p', m.el).value, email: $('#e-e', m.el).value, tags: $('#e-t', m.el).value, address: $('#e-a', m.el).value, notes: $('#e-o', m.el).value }); SL.toast('Saved'); x.close(); await refreshChat(); loadList(true); }, b) }] });
  }

  SL.pages.inbox = {
    flush: true,
    refresh() { if (!S) return; loadList(true).catch(() => {}); refreshChat().catch(() => {}); },
    async render(el, ctx) {
      S = { q: '', filter: 'all', platform: '', cur: null, sel: new Set(), selMode: false, items: [], msgs: [] };
      el.innerHTML = `<div class="inbox" id="ib"><div class="ib-list"><div class="ib-head row"><h2 class="grow">Inbox</h2><button class="btn btn-ghost btn-sm btn-icon" data-selmode title="Select conversations">${SL.i('check')}</button><button class="btn btn-ghost btn-sm btn-icon" data-listmore>${SL.i('more')}</button></div>
        <div style="padding:0 16px 10px"><div class="inwrap">${SL.i('search')}<input class="input sm" id="ibq" placeholder="Search name, phone or message…" style="padding-left:38px"></div></div>
        <div class="ib-filters" id="ibf"><span class="chip logo" data-p="facebook" title="Facebook">${SL.logo('facebook', 24)}</span><span class="chip logo" data-p="instagram" title="Instagram">${SL.logo('instagram', 24)}</span><span class="chip logo" data-p="whatsapp" title="WhatsApp">${SL.logo('whatsapp', 24)}</span><span class="chip" data-ftoggle title="Filters" style="margin-left:auto;padding:0 9px">${SL.i('filter')}</span><div id="ibx" style="flex:1 0 100%;display:none;flex-wrap:wrap;gap:6px">${[['all', 'All'], ['pending', 'Pending'], ['unread', 'Unread'], ['window', 'Last 24h'], ['ai_off', 'AI off'], ['human', 'Handled by me']].map(([k, l]) => `<span class="chip ${k === 'all' ? 'on' : ''}" data-f="${k}">${l}</span>`).join('')}</div></div>
        <div id="selbar"></div><div class="ib-scroll" id="ibl">${SL.skel(6, 62)}</div></div>
        <div class="ib-chat none" id="ibc"><div class="empty"><div class="eic">${SL.i('inbox')}</div><b>Select a conversation</b><p>Reply on Messenger, Instagram and WhatsApp — all from here.</p></div></div><div class="ib-info" id="ibi"></div></div>`;
      const ib = $('#ib'); if (innerWidth < 1280) ib.classList.add('noinfo');
      await loadList(); if (ctx.query.get('c')) openConv(+ctx.query.get('c'));
      const updSel = () => { $('#selbar').innerHTML = S.selMode ? `<div class="selbar" style="margin:0 12px 8px"><b>${S.sel.size} selected</b><span class="grow"></span><button class="btn btn-xs btn-ghost" data-selall>Select all</button><button class="btn btn-xs btn-soft" data-bcast ${S.sel.size ? '' : 'disabled'}>Send message</button><button class="btn btn-xs btn-primary" data-delsel ${S.sel.size ? '' : 'disabled'}>${SL.i('trash')}Delete</button><button class="btn btn-xs btn-ghost" data-selmode>Done</button></div>` : ''; ib.classList.toggle('selmode', S.selMode); };
      const searchDeb = SL.debounce(() => loadList(), 280);
      ib.addEventListener('input', (e) => { if (e.target.id === 'ibq') { S.q = e.target.value.trim(); searchDeb(); } if (e.target.id === 'ctext') { e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 130) + 'px'; } });
      ib.addEventListener('keydown', (e) => { if (e.target.id === 'ctext' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendText(); } });
      ib.addEventListener('change', async (e) => {
        if (e.target.id === 'fusw') { const on = e.target.checked; try { await SL.post(`/api/inbox/${S.cur}/followup`, { off: !on }); S.cust.followup_off = on ? 0 : 1; if (on && S.cust.fu_stage === 'stopped') { S.cust.fu_stage = 'revive'; S.cust.fu_reason = ''; } const info = $('#ibi'); if (info) info.innerHTML = infoHtml(S.cust); SL.toast('Follow-ups ' + (on ? 'turned ON' : 'turned OFF') + ' for this customer', on ? 'success' : 'warn'); } catch (er) { e.target.checked = !on; } return; }
        if (e.target.id === 'aisw') { const on = e.target.checked; try { await SL.post(`/api/inbox/${S.cur}/ai`, { enabled: on }); SL.toast('AI ' + (on ? 'enabled' : 'disabled') + ' for this customer', on ? 'success' : 'warn'); S.cust.ai_enabled = on ? 1 : 0; loadList(true); } catch (er) { e.target.checked = !on; SL.toast(er.message, 'error'); } }
        const ck = e.target.closest('[data-ck]'); if (ck) { ck.checked ? S.sel.add(+ck.dataset.ck) : S.sel.delete(+ck.dataset.ck); $('#ibl').querySelector(`.conv[data-id="${ck.dataset.ck}"]`).classList.toggle('on', ck.checked); updSel(); }
      });
      ib.addEventListener('click', async (e) => {
        const t = e.target, q = (s) => t.closest(s);
        if (q('[data-lb]')) { const lb = SL.h(`<div class="lightbox"><img src="${esc(t.src)}"></div>`); document.body.appendChild(lb); lb.onclick = () => lb.remove(); return; }
        const ft = q('[data-ftoggle]'); if (ft) { const x = $('#ibx'); const open = x.style.display === 'none'; x.style.display = open ? 'flex' : 'none'; ft.classList.toggle('on', open || S.filter !== 'all'); return; }
        const f = q('[data-f]'); if (f) { S.filter = f.dataset.f; S.platform = ''; $$('#ibf .chip').forEach((c) => c.classList.toggle('on', c === f)); return loadList(); }
        const p = q('[data-p]'); if (p) { const on = S.platform === p.dataset.p; S.platform = on ? '' : p.dataset.p; S.filter = 'all'; $$('#ibf .chip').forEach((c) => c.classList.toggle('on', !on && c === p)); if (on) $('#ibf [data-f="all"]').classList.add('on'); return loadList(); }
        if (q('[data-selmode]')) { S.selMode = !S.selMode; S.sel.clear(); $$('.ck').forEach((c) => (c.checked = false)); return updSel(); }
        if (q('[data-selall]')) { S.items.forEach((c) => S.sel.add(c.id)); $$('.ck').forEach((c) => (c.checked = true)); return updSel(); }
        if (q('[data-bcast]')) { if (!S.sel.size) return; const ids = [...S.sel]; const m = SL.modal({ icon: 'send', title: `Message ${ids.length} customer${ids.length > 1 ? 's' : ''}`, body: `<div class="alert blue mb14">${SL.i('info')}<span>Meta only allows free messages to people who wrote to you in the <b>last 24 hours</b>. Others in your selection are skipped automatically.</span></div><div class="field"><label>Message</label><textarea class="textarea" id="bc-t" style="min-height:120px" placeholder="Hi {first_name}, …"></textarea><small class="xs muted">Variables: {name} {first_name}</small></div>`, actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Send', icon: 'send', onClick: (x, b) => SL.guard(async () => { const r = await SL.post('/api/inbox/broadcast', { ids, text: $('#bc-t', m.el).value }); SL.toast(`Sent to ${r.sent}` + (r.skipped ? ` · skipped ${r.skipped} (outside 24h)` : '') + (r.failed ? ` · failed ${r.failed}` : ''), r.failed ? 'warn' : 'success', { ms: 6000 }); x.close(); S.sel.clear(); updSel(); loadList(true); }, b) }] }); return; }
        if (q('[data-delsel]')) { if (await SL.confirm({ danger: true, title: `Delete ${S.sel.size} conversation(s)?`, text: 'All messages in the selected conversations will be removed from Social Loop. This does not delete them on Facebook / Instagram / WhatsApp.', confirmText: 'Delete' })) { await SL.guard(() => SL.post('/api/inbox/bulk-delete', { ids: [...S.sel] })); if (S.sel.has(S.cur)) { S.cur = null; $('#ibc').className = 'ib-chat none'; $('#ibc').innerHTML = ''; $('#ib').classList.remove('chatopen'); } S.sel.clear(); S.selMode = false; updSel(); loadList(); SL.toast('Deleted'); } return; }
        if (q('[data-listmore]')) return SL.menu(q('[data-listmore]'), [{ icon: 'refresh', label: 'Refresh', onClick: () => loadList() }, { icon: 'trash', label: 'Delete all conversations', danger: true, onClick: async () => { if (await SL.confirm({ danger: true, title: 'Delete ALL conversations?', text: 'Every conversation in your inbox will be removed from Social Loop. Customers and orders are kept.', typed: 'DELETE', confirmText: 'Delete all' })) { await SL.guard(() => SL.post('/api/inbox/bulk-delete', { all: true })); S.cur = null; $('#ibc').className = 'ib-chat none'; $('#ibc').innerHTML = ''; $('#ib').classList.remove('chatopen'); loadList(); SL.toast('All conversations deleted'); } } }], { right: true });
        const cv = q('.conv'); if (cv && !t.closest('.ck')) { if (S.selMode) { const c = $('.ck', cv); c.checked = !c.checked; c.dispatchEvent(new Event('change', { bubbles: true })); return; } return openConv(+cv.dataset.id); }
        if (q('[data-back]')) { ib.classList.remove('chatopen'); return; }
        if (q('[data-info]')) { ib.classList.toggle('noinfo'); if (innerWidth < 1280) { const c = S.cust; SL.drawer({ title: 'Customer', body: infoHtml(c), onMount: (d) => { d.root.addEventListener('click', (ev) => { if (ev.target.closest('[data-edit]')) { d.close(); editModal(S.cust); } if (ev.target.closest('[data-order]')) { d.close(); SL.orderModal && SL.orderModal(S.cust); } if (ev.target.closest('[data-delconv]')) { d.close(); ib.querySelector('[data-more]').click(); } }); } }); } return; }
        if (q('[data-more]')) return SL.menu(q('[data-more]'), [{ icon: 'edit', label: 'Edit customer', onClick: () => editModal(S.cust) }, { icon: 'bag', label: 'Create order', onClick: () => SL.orderModal && SL.orderModal(S.cust) }, '-', { icon: 'trash', label: 'Delete conversation', danger: true, onClick: async () => { if (await SL.confirm({ danger: true, title: 'Delete this conversation?', text: 'The messages are removed from Social Loop only.', confirmText: 'Delete' })) { await SL.del('/api/inbox/' + S.cur); S.cur = null; $('#ibc').className = 'ib-chat none'; $('#ibc').innerHTML = `<div class="empty"><div class="eic">${SL.i('inbox')}</div><b>Conversation deleted</b></div>`; ib.classList.remove('chatopen'); loadList(); SL.toast('Conversation deleted'); } } }], { right: true });
        if (q('[data-edit]')) return editModal(S.cust);
        if (q('[data-order]')) return SL.orderModal && SL.orderModal(S.cust);
        if (q('[data-delconv]')) return ib.querySelector('[data-more]').click();
        const dm = q('[data-delmsg]'); if (dm) { await SL.del('/api/messages/' + dm.dataset.delmsg); S.msgs = S.msgs.filter((m) => m.id != dm.dataset.delmsg); $('#cbody').innerHTML = dayDivs(S.msgs); loadList(true); return; }
        const rt = q('[data-retry]'); if (rt) { await SL.guard(() => SL.post(`/api/inbox/${S.cur}/retry/${rt.dataset.retry}`)); S.msgs = S.msgs.filter((m) => m.id != rt.dataset.retry); await refreshChat(); $('#cbody').innerHTML = dayDivs(S.msgs); return; }
        if (q('[data-send]')) return sendText();
        if (q('[data-attach]')) return SL.pickFile('image/*,video/*,application/pdf,.doc,.docx,.xlsx', (f) => { const type = f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : f.type.startsWith('audio/') ? 'audio' : 'file'; const cap = $('#ctext').value.trim(); $('#ctext').value = ''; sendFile(f, type, cap); });
        if (q('[data-emoji]')) { const old = $('.emojipop'); if (old) return old.remove(); const pop = SL.h(`<div class="pop emoji emojipop" style="position:absolute;bottom:68px;left:60px">${EMOJI.map((x) => `<button type="button">${x}</button>`).join('')}</div>`); $('#ibc').appendChild(pop); pop.onclick = (ev) => { const b = ev.target.closest('button'); if (b) { const ta = $('#ctext'); ta.value += b.textContent; ta.focus(); } }; setTimeout(() => document.addEventListener('mousedown', function off(ev) { if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('mousedown', off); } }), 0); return; }
        if (q('[data-mic]')) return startRec(); if (q('[data-rcancel]')) return rec && rec.cancel(); if (q('[data-rsend]')) return rec && rec.stop();
      });
      return () => { if (rec) rec.cancel(); S = null; };
    },
  };
})();
