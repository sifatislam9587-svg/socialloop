/* Comments page */
(function () {
  const SL = window.SL, esc = SL.esc, $ = SL.$, $$ = SL.$$;
  SL.pages.comments = {
    range: true,
    async render(el) {
      const S = { q: '', platform: '', status: '', off: 0, lim: 30, sel: new Set(), items: [] };
      el.innerHTML = `<div class="pagehead"><div><h1>Comments</h1><p>Every comment on your Facebook & Instagram posts — with what the bot did about it.</p></div><div class="actions"><a class="btn btn-soft" href="#/bot/comments">${SL.i('settings')}Comment automation</a></div></div>
        <div class="grid g4 mb14" id="stats"></div>
        <div class="toolbar"><div class="inwrap search">${SL.i('search')}<input class="input" id="q" placeholder="Search comments or names…"></div><select class="select" id="pf" style="width:150px"><option value="">All channels</option><option value="facebook">Facebook</option><option value="instagram">Instagram</option></select><select class="select" id="st" style="width:150px"><option value="">Any status</option><option value="visible">Visible</option><option value="hidden">Hidden</option><option value="deleted">Deleted</option></select><span class="grow"></span><button class="btn btn-ghost btn-sm" id="dall">${SL.i('trash')}Clear all records</button></div>
        <div id="selbar"></div><div id="list">${SL.skel(5, 80)}</div><div id="pg"></div>`;
      const load = async () => {
        const j = await SL.get('/api/comments?' + SL.qs({ q: S.q, platform: S.platform, status: S.status, limit: S.lim, offset: S.off, ...SL.rangeParams() }));
        S.items = j.items; const st = j.stats;
        $('#stats').innerHTML = [['comment', 'Total comments', st.n || 0], ['eyeoff', 'Hidden', st.hidden || 0, 'background:var(--violet-bg);color:var(--violet)'], ['trash', 'Deleted', st.deleted || 0, 'background:var(--red-bg);color:var(--red)'], ['send', 'Replies / DMs sent', (st.replies || 0) + ' / ' + (st.dms || 0), 'background:var(--green-bg);color:var(--green)']].map(([ic, l, n, s]) => `<div class="statcard"><span class="sic" style="${s || ''}">${SL.i(ic)}</span><div><b>${n}</b><span>${l}</span></div></div>`).join('');
        $('#list').innerHTML = j.items.length ? `<div class="col gap6">${j.items.map((c) => `<div class="card flat row" style="align-items:flex-start;padding:14px 16px;gap:14px" data-id="${c.id}"><input type="checkbox" class="check ck" data-id="${c.id}" ${S.sel.has(c.id) ? 'checked' : ''} style="margin-top:10px"><span class="avwrap">${SL.avatar(c.from_name || '?', null, 42, c.platform)}</span><div class="grow"><div class="row gap6 wrap"><b>${esc(c.from_name || 'Unknown')}</b>${SL.pill(c.status)}<span class="xs muted">· ${SL.ago(c.created_at)} ago · ${esc(c.conn_name || '')}</span></div><div style="margin:4px 0;white-space:pre-wrap;word-break:break-word">${esc(c.text)}</div>${c.bad_reason ? `<div class="xs" style="color:var(--violet);font-weight:700">${SL.i('shield')} ${esc(c.bad_reason)}</div>` : ''}${c.reply_text ? `<div class="small muted row gap6" style="align-items:flex-start;margin-top:4px">${SL.i('reply')}<span>You replied: ${esc(c.reply_text)}</span></div>` : ''}${c.dm_sent ? `<div class="xs" style="color:var(--green);font-weight:700;margin-top:3px">${SL.i('send')} Private message sent to inbox</div>` : ''}</div><div class="row gap4">${c.status === 'visible' ? `<button class="btn btn-xs btn-soft" data-act="reply" data-id="${c.id}">${SL.i('reply')}Reply</button><button class="btn btn-xs btn-ghost" data-act="hide" data-id="${c.id}">${SL.i('eyeoff')}Hide</button><button class="btn btn-xs btn-ghost" data-act="delete" data-id="${c.id}" title="Delete on ${c.platform}">${SL.i('ban')}</button>` : ''}<button class="btn btn-xs btn-danger btn-icon" data-act="rm" data-id="${c.id}" title="Remove record">${SL.i('trash')}</button></div></div>`).join('')}</div>` : SL.empty('comment', 'No comments yet', 'When people comment on your posts, they show up here. Make sure your Facebook page / Instagram account is connected.');
        $('#pg').innerHTML = SL.pager(j.total, S.off, S.lim); selbar();
      };
      const selbar = () => { $('#selbar').innerHTML = S.sel.size ? `<div class="selbar"><b>${S.sel.size} selected</b><span class="grow"></span><button class="btn btn-sm btn-primary" id="delsel">${SL.i('trash')}Remove records</button></div>` : ''; };
      SL.onRange = () => { S.off = 0; load(); };
      $('#q').oninput = SL.debounce((e) => { S.q = e.target.value.trim(); S.off = 0; load(); }, 300); $('#pf').onchange = (e) => { S.platform = e.target.value; S.off = 0; load(); }; $('#st').onchange = (e) => { S.status = e.target.value; S.off = 0; load(); };
      $('#dall').onclick = async () => { if (await SL.confirm({ danger: true, title: 'Clear all comment records?', text: 'Only the records in Social Loop are removed — the comments stay on Facebook / Instagram.', confirmText: 'Clear all' })) { await SL.guard(() => SL.post('/api/comments/bulk-delete', { all: true })); SL.toast('Cleared'); load(); } };
      el.addEventListener('click', async (e) => {
        const t = e.target;
        if (t.closest('#delsel')) { await SL.guard(() => SL.post('/api/comments/bulk-delete', { ids: [...S.sel] })); S.sel.clear(); SL.toast('Removed'); return load(); }
        const pg = t.closest('[data-pg]'); if (pg) { S.off = Math.max(0, S.off + +pg.dataset.pg * S.lim); return load(); }
        const a = t.closest('[data-act]'); if (!a) return; const id = +a.dataset.id, c = S.items.find((x) => x.id === id);
        if (a.dataset.act === 'rm') { await SL.del('/api/comments/' + id); SL.toast('Record removed'); load(); }
        else if (a.dataset.act === 'hide') { await SL.guard(async () => { await SL.post(`/api/comments/${id}/action`, { action: 'hide' }); SL.toast('Comment hidden'); load(); }, a); }
        else if (a.dataset.act === 'delete') { if (await SL.confirm({ danger: true, title: 'Delete this comment?', text: `It will be deleted from ${SL.platName(c.platform)} too.`, confirmText: 'Delete' })) { await SL.guard(async () => { await SL.post(`/api/comments/${id}/action`, { action: 'delete' }); SL.toast('Comment deleted'); load(); }); } }
        else if (a.dataset.act === 'reply') { const m = SL.modal({ icon: 'reply', title: 'Reply to ' + esc(c.from_name || 'comment'), body: `<div class="alert blue" style="font-weight:500">${esc(c.text)}</div><div class="field mt14"><label>Your reply</label><textarea class="textarea" id="rt"></textarea></div>`, actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (x) => x.close() }, { label: 'Send reply', icon: 'send', onClick: (x, b) => SL.guard(async () => { await SL.post(`/api/comments/${id}/action`, { action: 'reply', text: $('#rt', m.el).value }); SL.toast('Reply posted'); x.close(); load(); }, b) }] }); }
      });
      el.addEventListener('change', (e) => { const t = e.target; if (t.classList.contains('ck')) { t.checked ? S.sel.add(+t.dataset.id) : S.sel.delete(+t.dataset.id); selbar(); } });
      await load();
    },
  };
})();
