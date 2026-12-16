/* Social Loop service worker — build __BUILD__ */
const BUILD = 'v39-cards';
const CACHE = 'sl-' + BUILD;
const SHELL = ['/app', '/static/css/app.css', '/static/css/mobile.css', '/static/css/glass.css', '/static/js/theme.js', '/static/js/core.js', '/static/js/mobile.js', '/static/img/logo.svg', '/static/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('sl-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); if (e.data === 'GET_BUILD') e.source && e.source.postMessage({ build: BUILD }); });

self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/webhook') || u.pathname === '/sw.js') return;
  if (u.pathname.startsWith('/static/uploads') || u.pathname.startsWith('/media')) return;
  // network first, fall back to cache (so the app still opens offline)
  e.respondWith(fetch(r).then((res) => { if (res.ok && (u.pathname === '/app' || u.pathname.startsWith('/static/'))) { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(r, cp)); } return res; })
    .catch(() => caches.match(r, { ignoreSearch: true }).then((m) => m || (r.mode === 'navigate' ? caches.match('/app') : Response.error()))));
});

self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch (x) { d = { title: 'Social Loop', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const focused = cs.some((c) => c.visibilityState === 'visible' && c.focused);
    cs.forEach((c) => c.postMessage({ push: d }));
    if (focused && d.event !== 'test') return;      // user is looking at the app — the in-app alert is enough
    await self.registration.showNotification(d.title || 'Social Loop', {
      body: d.body || '', icon: '/static/icons/icon-192.png', badge: '/static/icons/badge-96.png', tag: d.tag || 'sl', renotify: true,
      data: { link: d.link || '#/dashboard' }, vibrate: [120, 60, 120], timestamp: Date.now(),
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || '#/dashboard';
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of cs) { if (c.url.includes('/app')) { await c.focus(); c.postMessage({ go: link }); return; } }
    await self.clients.openWindow('/app' + link);
  })());
});
