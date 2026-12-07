/* Social Loop — user app bootstrap */
(function () {
  const SL = window.SL, esc = SL.esc;
  const NAV = [
    { id: 'dashboard', label: 'Dashboard', icon: 'home' },
    { id: 'inbox', label: 'Inbox', icon: 'inbox', perm: 'inbox' },
    { id: 'customers', label: 'Customers', icon: 'users', perm: 'customers' },
    { id: 'orders', label: 'Orders', icon: 'bag', perm: 'orders' },
    { id: 'comments', label: 'Comments', icon: 'comment', perm: 'comments' },
    { sep: 'Automation' },
    { id: 'bot', label: 'Bot Control', icon: 'bot', perm: 'bot', pro: true },
    { id: 'business', label: 'Business', icon: 'briefcase', perm: 'business' },
    { id: 'connect', label: 'Connect', icon: 'plug', perm: 'connect' },
    { sep: 'Workspace' },
    { id: 'activity', label: 'Activity & Health', icon: 'activity', perm: 'activity' },
    { id: 'team', label: 'Team', icon: 'usercheck', perm: 'team' },
    { id: 'plans', label: 'Plans', icon: 'crown' },
  ];
  SL.boot({
    name: 'Social Loop', tag: 'Unified inbox · AI', home: 'dashboard', nav: NAV, searchPh: 'Search customers, orders, products…',
    search: async (q) => {
      const r = await SL.get('/api/search?q=' + encodeURIComponent(q)); let h = '';
      if (r.customers.length) h += '<h6>Customers</h6>' + r.customers.map((c) => `<a href="#/customers?q=${encodeURIComponent(c.name)}">${SL.avatar(c.name, c.picture, 30, c.platform, true)}<div><b>${esc(c.name)}</b><div class="xs muted">${esc(c.phone || SL.platName(c.platform))}</div></div></a>`).join('');
      if (r.orders.length) h += '<h6>Orders</h6>' + r.orders.map((o) => `<a href="#/orders?q=${encodeURIComponent(o.order_no)}"><span class="thumb" style="width:30px;height:30px;border-radius:9px">${SL.i('bag')}</span><div><b>${esc(o.order_no)}</b> · ${esc(o.name || '')}<div class="xs muted">${SL.money(o.total)} · ${esc(o.status)}</div></div></a>`).join('');
      if (r.products.length) h += '<h6>Products</h6>' + r.products.map((p) => `<a href="#/business/products?q=${encodeURIComponent(p.name)}"><span class="thumb" style="width:30px;height:30px;border-radius:9px">${SL.i('package')}</span><div><b>${esc(p.name)}</b><div class="xs muted">${SL.money(p.price)} · stock ${p.stock}</div></div></a>`).join('');
      return h || '<div class="empty" style="padding:22px">No matches</div>';
    },
    onReady: () => {
      document.getElementById('boot') && document.getElementById('boot').remove();
      const foot = SL.$('#sideFoot'); const u = SL.user;
      if (u.role !== 'moderator') {
        const paid = u.is_paid;
        foot.innerHTML = `<div class="upgrade ${paid ? 'pro' : ''}"><div class="crown">${SL.i('crown', 16)}</div><b>${paid ? esc(u.plan.name) + ' plan' : 'Upgrade to Pro'}</b><p>${paid ? SL.until(u.plan_expires) : 'Unlock AI auto-reply, follow-ups & comment automation.'}</p><a class="btn btn-primary btn-sm" href="#/plans">${paid ? 'Manage plan' : 'Upgrade now →'}</a></div>`;
      }
      if (!u.is_paid) SL.$$('#nav a').forEach((a) => { const n = NAV.find((x) => x.id === a.dataset.r); if (n && n.pro) a.insertAdjacentHTML('beforeend', SL.i('lock').replace('class="i"', 'class="i lock"')); });
      SL.onNewNotif = () => {};
      SL.mobileInit && SL.mobileInit();
    },
  });
})();
