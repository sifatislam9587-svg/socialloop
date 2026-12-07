/* Social Loop — PWA layer: service worker, update bar, install, phone notifications, mobile app shell */
(function () {
  const SL = window.SL, esc = SL.esc, $ = SL.$, $$ = SL.$$;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  let reg = null, deferred = null;

  /* ---------------- service worker + "update available" ---------------- */
  function updateBar(w) {
    if ($('#upbar')) return;
    const b = SL.h(`<div class="upbar" id="upbar"><span class="upic">${SL.i('zap')}</span><div class="grow"><b>Update available</b><small>A new version of Social Loop is ready</small></div><button class="upbtn" id="upgo">Update</button><button class="upx" id="upno">${SL.i('x')}</button></div>`);
    document.body.appendChild(b);
    $('#upno', b).onclick = () => b.remove();
    $('#upgo', b).onclick = () => { $('#upgo', b).textContent = '…'; try { w.postMessage('SKIP_WAITING'); } catch (e) { location.reload(); } setTimeout(() => location.reload(), 1500); };
  }
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => {
      try {
        reg = await navigator.serviceWorker.register('/sw.js');
        const watch = (r) => { const w = r.installing; if (!w) return; w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) updateBar(w); }); };
        if (reg.waiting && navigator.serviceWorker.controller) updateBar(reg.waiting);
        reg.addEventListener('updatefound', () => watch(reg));
        let reloading = false; navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading) return; reloading = true; location.reload(); });
        setInterval(() => reg.update().catch(() => {}), 5 * 60 * 1000);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
        navigator.serviceWorker.addEventListener('message', (e) => {
          const d = e.data || {};
          if (d.go) { location.hash = d.go; }
          if (d.push) { SL.poll && SL.poll(true); if (d.push.event !== 'test') SL.toast(`${d.push.title}${d.push.body ? ' — ' + d.push.body : ''}`, 'success', { ms: 4000 }); }
        });
      } catch (e) { /* needs https or localhost */ }
    });
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; SL.canInstall = true; refreshInstall(); });
  window.addEventListener('appinstalled', () => { deferred = null; SL.canInstall = false; refreshInstall(); SL.toast('Social Loop installed 🎉'); });
  SL.install = async () => {
    if (deferred) { deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null; refreshInstall(); return; }
    SL.modal({ size: 'sm', icon: 'phone', title: 'Install Social Loop', body: isIOS
      ? `<ol class="steps"><li>Open this page in <b>Safari</b></li><li>Tap the <b>Share</b> button</li><li>Choose <b>Add to Home Screen</b></li></ol>`
      : `<ol class="steps"><li>Open the browser menu <b>⋮</b></li><li>Tap <b>Install app</b> / <b>Add to Home screen</b></li></ol>`, foot: false });
  };
  function refreshInstall() { $$('[data-install]').forEach((n) => n.classList.toggle('hidden', standalone() || !(SL.canInstall || isIOS || true))); }

  /* ---------------- phone notifications ---------------- */
  const u8 = (s) => { const p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...b].map((c) => c.charCodeAt(0))); };
  const pushOK = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const curSub = async () => { try { const r = await navigator.serviceWorker.ready; return await r.pushManager.getSubscription(); } catch (e) { return null; } };
  SL.pushModal = async () => {
    const st = await SL.get('/api/push/state'); const sub = pushOK() ? await curSub() : null; const on = !!sub && Notification.permission === 'granted';
    const EV = [['message', 'inbox', 'New customer messages', 'Every time a customer writes to you'], ['new_order', 'bag', 'New orders', 'When the AI or you create an order'], ['new_comment', 'comment', 'New comments', 'Comments on your posts'], ['ai_confused', 'bot', 'AI needs help', 'When the AI cannot answer'], ['new_lead', 'userplus', 'New leads', 'First message from a new person'], ['payment', 'wallet', 'Payments', 'Plan payment updates']];
    let note = '';
    if (!pushOK()) note = isIOS && !standalone() ? 'On iPhone, first add Social Loop to your Home Screen (Share → Add to Home Screen), then open it from there and turn this on.' : 'This browser does not support phone notifications.';
    else if (Notification.permission === 'denied') note = 'Notifications are blocked for this site. Allow them in your browser / phone settings, then come back.';
    const m = SL.modal({ size: 'sm', icon: 'bell', title: 'Phone notifications', body: `${note ? `<div class="alert amber">${SL.i('info')}<span>${esc(note)}</span></div>` : ''}
      <div class="pushmain"><div class="grow"><b>${on ? 'Notifications are ON' : 'Notifications are OFF'}</b><div class="xs muted">${st.devices} device${st.devices === 1 ? '' : 's'} connected</div></div><button class="btn ${on ? 'btn-soft' : 'btn-primary'}" id="pton" ${note ? 'disabled' : ''}>${on ? 'Turn off here' : 'Turn on'}</button></div>
      <div class="mt14 bold">Notify me about</div><div class="col" style="gap:0">${EV.map(([k, ic, t, d]) => `<label class="srow"><span class="sic">${SL.i(ic)}</span><span class="grow"><b>${esc(t)}</b><small class="muted">${esc(d)}</small></span><input type="checkbox" class="sw" data-ev="${k}" ${st.prefs.events[k] ? 'checked' : ''}></label>`).join('')}</div>
      <button class="btn btn-soft mt14" id="pttest" style="width:100%" ${on ? '' : 'disabled'}>${SL.i('send')}Send test notification</button>`, foot: false });
    const root = m.el || document;
    $('#pton', root).onclick = async (e) => SL.guard(async () => {
      if (on) { await SL.post('/api/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      else {
        const perm = await Notification.requestPermission(); if (perm !== 'granted') { SL.toast('Permission was not granted', 'error'); return; }
        const r = await navigator.serviceWorker.ready; let s = await r.pushManager.getSubscription();
        if (!s) s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: u8(st.key) });
        await SL.post('/api/push/subscribe', { subscription: s.toJSON() });
      }
      m.close ? m.close() : $('.overlay') && $('.overlay').remove(); SL.pushModal();
    }, e.currentTarget);
    $$('[data-ev]', root).forEach((c) => c.onchange = async () => { const events = {}; $$('[data-ev]', root).forEach((x) => events[x.dataset.ev] = x.checked); await SL.put('/api/push/prefs', { events }).catch(() => {}); });
    $('#pttest', root).onclick = (e) => SL.guard(async () => { const r = await SL.post('/api/push/test'); SL.toast(r.failed.length ? r.failed[0] : 'Sent — check your notifications', r.failed.length ? 'error' : 'success'); }, e.currentTarget);
  };

  /* ---------------- mobile app shell ---------------- */
  const TAB_PREF = ['dashboard', 'inbox', 'orders', 'customers'];
  SL.mobileInit = () => {
    if ($('#mtab')) return;
    const nav = SL.cfg.nav.filter((n) => !n.sep && (SL.user.role !== 'moderator' || !n.perm || SL.user.perms.includes(n.perm)));
    const byId = Object.fromEntries(nav.map((n) => [n.id, n]));
    let tabs = TAB_PREF.filter((id) => byId[id]); if (tabs.length < 4) tabs = tabs.concat(nav.map((n) => n.id).filter((id) => !tabs.includes(id))).slice(0, 4);
    const rest = nav.filter((n) => !tabs.includes(n.id));
    const first = (SL.user.name || '').split(' ')[0];
    // header pieces
    const tb = $('.topbar');
    tb.insertAdjacentHTML('afterbegin', `<div class="mtitle"><span class="mlogo"><img src="/static/icons/icon-192.png" alt=""></span><div><small id="msub"></small><b id="mt"></b></div></div>`);
    tb.insertAdjacentHTML('beforeend', `<button class="tb-btn sq msearchbtn" id="msb">${SL.i('search')}</button>`);
    $('#msb').onclick = () => { document.body.classList.toggle('msearch'); if (document.body.classList.contains('msearch')) $('#gsq').focus(); };
    $('#gsq').addEventListener('blur', () => setTimeout(() => document.body.classList.remove('msearch'), 200));
    $('#prof').addEventListener('click', (e) => { if (matchMedia('(max-width:900px)').matches) { e.stopImmediatePropagation(); e.preventDefault(); openMore(); } }, true);
    // bottom tab bar
    const tab = (id) => `<a class="mt" data-t="${id}" href="#/${id}"><span class="mti">${SL.i(byId[id].icon)}<em class="mbd"></em></span><span class="mtl">${esc(byId[id].label.replace(' & Health', ''))}</span></a>`;
    document.body.insertAdjacentHTML('beforeend', `<nav class="mtab" id="mtab">${tabs.map(tab).join('')}<a class="mt" data-t="more" id="mmore"><span class="mti">${SL.i('grid')}</span><span class="mtl">More</span></a></nav>`);
    $('#mmore').onclick = () => openMore();
    const sync = () => {
      const id = (location.hash.replace(/^#\/?/, '') || SL.cfg.home).split(/[/?]/)[0];
      $$('#mtab .mt').forEach((a) => a.classList.toggle('on', a.dataset.t === id || (a.dataset.t === 'more' && !tabs.includes(id))));
      const n = byId[id] || byId[SL.cfg.home]; $('#mt').textContent = n ? SL.tr ? SL.tr(n.label) : n.label : '';
      const h = new Date().getHours(); $('#msub').textContent = id === SL.cfg.home ? `${h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}, ${first}` : 'Social Loop';
      document.body.classList.remove('msearch'); document.body.dataset.page = id;
    };
    window.addEventListener('hashchange', sync); sync();
    // keep tab badges in sync with the sidebar badges
    const oldBadge = SL.setNavBadge; SL.setNavBadge = (id, n) => { oldBadge(id, n); const b = $(`#mtab [data-t="${id}"] .mbd`); if (b) { b.textContent = n ? (n > 99 ? '99+' : n) : ''; b.classList.toggle('on', !!n); } };
    // hide tab bar while a chat is open
    new MutationObserver(() => document.body.classList.toggle('chatopen', !!$('#ib.chatopen'))).observe($('#panel'), { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
    // sheet
    function openMore() {
      $('.msheet') && $('.msheet').remove();
      const u = SL.user, paid = u.is_paid;
      const el = SL.h(`<div class="msheet-wrap"><div class="msheet-bg"></div><div class="msheet"><i class="grab"></i>
        <div class="mprof"><span class="avatar" style="width:52px;height:52px;font-size:19px">${esc(SL.initials(u.name))}${u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : ''}</span><div class="grow"><b>${esc(u.name)}</b><small>${u.role === 'admin' ? 'Super Admin' : u.role === 'moderator' ? 'Moderator' : 'Owner'}${u.plan ? ' · ' + esc(u.plan.name) : ''}</small></div>${u.role !== 'moderator' && !paid ? `<a class="btn btn-primary btn-sm" href="#/plans">Upgrade</a>` : ''}</div>
        <div class="mgrid">${rest.map((n) => `<a href="#/${n.id}" data-go>${`<span class="mgi">${SL.i(n.icon)}</span>`}<span>${esc(n.label.replace(' & Health', ''))}</span></a>`).join('')}</div>
        <div class="mlist">
          <a data-act="push"><span class="mli">${SL.i('bell')}</span><b>Phone notifications</b>${SL.i('chevr')}</a>
          <a data-act="install" data-install class="${standalone() ? 'hidden' : ''}"><span class="mli">${SL.i('phone')}</span><b>Install app</b>${SL.i('chevr')}</a>
          <div class="mrow"><span class="mli">${SL.i('globe')}</span><b>Language</b><span class="mlang" id="mlang"><button data-l="en">English</button><button data-l="bn">বাংলা</button></span></div>
          <a data-act="profile"><span class="mli">${SL.i('user')}</span><b>Profile & password</b>${SL.i('chevr')}</a>
          <a data-act="out" class="danger"><span class="mli">${SL.i('logout')}</span><b>Sign out</b></a>
        </div><div class="mver">Social Loop · ${esc(window.__SL_BUILD || '')}</div></div></div>`);
      document.body.appendChild(el);
      const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 220); };
      $('.msheet-bg', el).onclick = close;
      el.addEventListener('click', async (e) => {
        if (e.target.closest('[data-go]')) { close(); return; }
        const l = e.target.closest('[data-l]'); if (l) { const real = $(`#langsw [data-l="${l.dataset.l}"]`); real && real.click(); $$('#mlang button', el).forEach((b) => b.classList.toggle('on', b === l)); return; }
        const a = e.target.closest('[data-act]'); if (!a) return; close();
        if (a.dataset.act === 'push') SL.pushModal(); if (a.dataset.act === 'install') SL.install(); if (a.dataset.act === 'profile') SL.profileModal();
        if (a.dataset.act === 'out') { await SL.post('/api/auth/logout'); location.href = SL.cfg.adminOnly ? '/admin' : '/login'; }
      });
      const cur = document.documentElement.lang === 'bn' ? 'bn' : 'en'; $$('#mlang button', el).forEach((b) => b.classList.toggle('on', b.dataset.l === cur));
      let y0 = null; const sh = $('.msheet', el); sh.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
      sh.addEventListener('touchmove', (e) => { if (y0 == null) return; const d = e.touches[0].clientY - y0; if (d > 0 && sh.scrollTop <= 0) sh.style.transform = `translateY(${d}px)`; }, { passive: true });
      sh.addEventListener('touchend', (e) => { const d = parseFloat((sh.style.transform.match(/[\d.]+/) || [0])[0]); sh.style.transform = ''; y0 = null; if (d > 90) close(); });
    }
    SL.openMore = openMore;
    // first-visit install hint (phones, browser only)
    try { if (!standalone() && matchMedia('(max-width:900px)').matches && !localStorage.getItem('sl_inst')) setTimeout(() => { if (!$('.insthint') && !$('.overlay')) { const h = SL.h(`<div class="insthint"><span class="mlogo"><img src="/static/icons/icon-192.png" alt=""></span><div class="grow"><b>Get the Social Loop app</b><small>Faster, full screen, with notifications</small></div><button class="upbtn" id="ih-go">Install</button><button class="upx" id="ih-x">${SL.i('x')}</button></div>`); document.body.appendChild(h); $('#ih-go', h).onclick = () => { h.remove(); SL.install(); localStorage.setItem('sl_inst', '1'); }; $('#ih-x', h).onclick = () => { h.remove(); localStorage.setItem('sl_inst', '1'); }; } }, 6000); } catch (e) { /* storage blocked */ }
  };
  document.addEventListener('visibilitychange', () => {});
})();
