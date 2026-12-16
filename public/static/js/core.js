/* Social Loop — core runtime (no framework, no build step) */
(function () {
  const SL = (window.SL = { pages: {}, state: {}, cur: '৳' });
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  SL.$ = $; SL.$$ = $$;
  SL.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const esc = SL.esc;
  SL.h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  SL.debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  SL.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ------------------------------------------------------------ icons */
  const P = {
    home: '<path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
    inbox: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    bag: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
    package: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    comment: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/>',
    bot: '<rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><path d="M8 16h.01M16 16h.01"/>',
    plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z"/>',
    briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    crown: '<path d="m2 4 3 12h14l3-12-6 7-4-7-4 7z"/><path d="M5 20h14"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    chevd: '<path d="m6 9 6 6 6-6"/>', chevl: '<path d="m15 18-6-6 6-6"/>', chevr: '<path d="m9 18 6-6-6-6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    check: '<path d="M20 6 9 17l-5-5"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
    send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    video: '<path d="m22 8-6 4 6 4z"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
    tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><path d="M7 7h.01"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff: '<path d="M17.9 17.9A10.4 10.4 0 0 1 12 19c-6.4 0-10-7-10-7a18 18 0 0 1 5.1-5.9M9.9 5.2A10 10 0 0 1 12 5c6.4 0 10 7 10 7a18 18 0 0 1-2.2 3.2"/><path d="M14.1 14.1a3 3 0 1 1-4.2-4.2"/><path d="m2 2 20 20"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/>',
    sparkles: '<path d="m12 3 1.9 5.6 5.6 1.9-5.6 1.9L12 18l-1.9-5.6-5.6-1.9 5.6-1.9z"/><path d="M19 3v4M17 5h4M5 17v4M3 19h4"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z"/><path d="M12 9v4M12 17h.01"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/>',
    dollar: '<path d="M12 1v22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    trendup: '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>',
    arrowright: '<path d="M5 12h14M13 5l7 7-7 7"/>', arrowleft: '<path d="M19 12H5M11 5l-7 7 7 7"/>',
    arrowup: '<path d="M12 19V5M5 12l7-7 7 7"/>', arrowdown: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
    cart: '<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/>',
    star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.3-6.2 3.3L7 14.2l-5-4.9 6.9-1z"/>',
    userplus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    megaphone: '<path d="m3 11 18-5v12L3 14z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    wallet: '<path d="M20 12V8H6a2 2 0 0 1 0-4h12v4"/><path d="M4 6v12a2 2 0 0 0 2 2h14v-4"/><path d="M18 12a2 2 0 0 0 0 4h4v-4z"/>',
    server: '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
    layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
    bar: '<path d="M12 20V10M18 20V4M6 20v-4"/>',
    pie: '<path d="M21.2 15.9A10 10 0 1 1 8 2.8"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>',
    card: '<rect x="1" y="4" width="22" height="16" rx="2"/><path d="M1 10h22"/>',
    play: '<path d="m6 3 14 9-14 9z"/>', stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    truck: '<path d="M1 3h15v13H1z"/><path d="M16 8h4l3 3v5h-7z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    grid: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
    external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6M10 14 21 3"/>',
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
    reply: '<path d="m9 17-5-5 5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
    usercheck: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="m16 11 2 2 4-4"/>',
    block: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    hash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
    text: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  };
  SL.i = (n, size) => `<svg class="i" viewBox="0 0 24 24"${size ? ` style="font-size:${size}px"` : ''}>${P[n] || P.info}</svg>`;

  /* ------------------------------------------------------------ brand + platform logos */
  SL.brand = (size = 34) => `<svg class="logo" width="${size}" height="${size}" viewBox="0 0 300 300" fill="none"><defs><linearGradient id="slg" x1="285" y1="20" x2="40" y2="285" gradientUnits="userSpaceOnUse"><stop stop-color="#38bdf8"/><stop offset=".5" stop-color="#4f6ef7"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs><g fill="url(#slg)"><path d="M127 13H42a27 27 0 0 0-27 27v88a27 27 0 0 0 27 27h85z"/><path d="M127 19V13h122a49 49 0 0 1 49 49 49 49 0 0 1-49 49h-5C190 111 137 84 127 19z"/><g transform="rotate(180 156 156)"><path d="M127 13H42a27 27 0 0 0-27 27v88a27 27 0 0 0 27 27h85z"/><path d="M127 19V13h122a49 49 0 0 1 49 49 49 49 0 0 1-49 49h-5C190 111 137 84 127 19z"/></g></g></svg>`;
  const LOGOS = {
    facebook: '<circle cx="12" cy="12" r="12" fill="#1877F2"/><path fill="#fff" d="M16.7 15.5l.5-3.5h-3.3V9.8c0-1 .5-1.9 2-1.9h1.5V4.9s-1.4-.2-2.7-.2c-2.7 0-4.5 1.7-4.5 4.7V12H7.1v3.5h3.1V24c.6.1 1.3.2 1.9.2s1.3-.1 1.9-.2v-8.5z"/>',
    instagram: '<rect width="24" height="24" rx="6.5" fill="url(#sl-ig)"/><rect x="5.6" y="5.6" width="12.8" height="12.8" rx="4" stroke="#fff" stroke-width="1.6" fill="none"/><circle cx="12" cy="12" r="3.1" stroke="#fff" stroke-width="1.6" fill="none"/><circle cx="16.1" cy="7.9" r="1" fill="#fff"/>',
    whatsapp: '<circle cx="12" cy="12" r="12" fill="#25D366"/><path d="M12 4.9a7 7 0 0 0-6 10.6L5 19.2l3.8-1A7 7 0 1 0 12 4.9z" stroke="#fff" stroke-width="1.5" fill="none" stroke-linejoin="round"/><path fill="#fff" d="M9.5 8.9c.2-.4.4-.4.6-.4h.4c.1 0 .3 0 .4.3l.6 1.4c0 .1 0 .3-.1.4l-.4.5c-.1.1-.1.2 0 .4.4.7 1 1.3 1.8 1.7.2.1.3.1.4 0l.5-.6c.1-.1.3-.2.4-.1l1.4.7c.2.1.3.2.3.3 0 .5-.3 1-.7 1.3-.5.3-1 .4-1.7.2-2.2-.6-3.8-2.4-4.5-4.1-.2-.6-.2-1.2.1-1.7z"/>',
    messenger: '<circle cx="12" cy="12" r="12" fill="url(#sl-ms)"/><path fill="#fff" d="M12 5.2c-3.8 0-6.7 2.8-6.7 6.4 0 1.9.8 3.5 2.1 4.7v2.4l2.3-1.3c.7.2 1.5.3 2.3.3 3.8 0 6.7-2.8 6.7-6.4S15.800 5.200 12 5.200zm.7 8.600-1.700-1.800-3.300 1.800 3.600-3.800 1.700 1.800 3.300-1.800z"/>',
    website: '<circle cx="12" cy="12" r="12" fill="#111114"/><g stroke="#60a5fa" stroke-width="1.5" fill="none" stroke-linecap="round"><circle cx="12" cy="12" r="6.2"/><path d="M5.8 12h12.4M12 5.8c2 1.8 2.8 4 2.8 6.2s-.8 4.400-2.800 6.200c-2-1.800-2.800-4-2.800-6.200s.8-4.400 2.800-6.200z"/></g>',
    manual: '<circle cx="12" cy="12" r="12" fill="#e3e9ff"/><g stroke="#4f6ef7" stroke-width="1.7" fill="none" stroke-linecap="round"><circle cx="12" cy="9.5" r="3"/><path d="M6.500 18c.6-3 2.900-4.500 5.500-4.500s4.900 1.500 5.500 4.500"/></g>',
  };
  SL.logo = (n, size = 22) => `<svg class="platlogo" width="${size}" height="${size}" viewBox="0 0 24 24">${LOGOS[n] || LOGOS.manual}</svg>`;
  SL.platName = (p) => ({ facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', website: 'Website', manual: 'Manual', csv: 'CSV import' }[p] || p);
  function injectDefs() {
    if ($('#sl-defs')) return;
    document.body.insertAdjacentHTML('beforeend', '<svg id="sl-defs" width="0" height="0" style="position:absolute"><defs><radialGradient id="sl-ig" cx="0.2" cy="1" r="1.1"><stop offset="0" stop-color="#fd5"/><stop offset=".12" stop-color="#ffd551"/><stop offset=".45" stop-color="#ff543e"/><stop offset=".62" stop-color="#c837ab"/><stop offset="1" stop-color="#4f5bd5"/></radialGradient><linearGradient id="sl-ms" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#0099ff"/><stop offset=".6" stop-color="#a033ff"/><stop offset="1" stop-color="#ff5280"/></linearGradient></defs></svg>');
  }
  SL.injectDefs = injectDefs;

  /* ------------------------------------------------------------ formatting */
  SL.num = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  SL.money = (n) => SL.cur + SL.num(Math.round((n || 0) * 100) / 100);
  SL.compact = (n) => { n = Number(n || 0); if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B'; if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'; if (n >= 1e4) return (n / 1e3).toFixed(1) + 'K'; return SL.num(n); };
  SL.ago = (ts) => {
    if (!ts) return '—';
    const d = Date.now() / 1000 - ts;
    if (d < 45) return 'now'; if (d < 3600) return Math.floor(d / 60) + 'm'; if (d < 86400) return Math.floor(d / 3600) + 'h';
    if (d < 604800) return Math.floor(d / 86400) + 'd';
    return new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  };
  // every time on screen follows the SHOP timezone (Bot Control → Shop timezone), not the computer's clock setting
  const tzo = () => { try { if (SL.tz) { new Intl.DateTimeFormat('en', { timeZone: SL.tz }); return { timeZone: SL.tz }; } } catch (e) { /* unknown zone */ } return {}; };
  SL.time = (ts) => new Date(ts * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...tzo() });
  SL.date = (ts) => (ts ? new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...tzo() }) : '—');
  SL.datetime = (ts) => (ts ? SL.date(ts) + ', ' + SL.time(ts) : '—');
  SL.dayLabel = (ts) => {
    const d = new Date(ts * 1000), o = tzo(), key = (x) => x.toLocaleDateString('en-CA', o);
    if (key(d) === key(new Date())) return 'Today';
    if (key(d) === key(new Date(Date.now() - 864e5))) return 'Yesterday';
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: key(d).slice(0, 4) === key(new Date()).slice(0, 4) ? undefined : 'numeric', ...o });
  };
  SL.until = (ts) => { const d = Math.ceil((ts - Date.now() / 1000) / 86400); return d <= 0 ? 'expired' : d + ' day' + (d > 1 ? 's' : '') + ' left'; };
  SL.inFuture = (ts) => {
    const d = ts - Date.now() / 1000;
    if (d < 90) return 'any moment'; if (d < 3600) return 'in ' + Math.round(d / 60) + ' min';
    if (d < 86400) return 'in ' + Math.round(d / 3600) + ' h'; return new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' ' + SL.time(ts);
  };
  SL.initials = (n) => (String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?');
  SL.avatar = (name, pic, size = 40, plat, cust) => `<span class="avwrap"><span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * .38)}px">${esc(SL.initials(name))}${pic ? `<img src="${esc(pic)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>${plat ? `<span class="pbadge">${SL.logo(plat, 100).replace('width="100" height="100"', 'width="100%" height="100%"')}</span>` : ''}</span>`;
  SL.pill = (s, label) => `<span class="pill ${esc(s)}">${esc(label || String(s).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()))}</span>`;
  SL.sw = (key, on, attrs = '') => `<label class="switch"><input type="checkbox" data-k="${key}" ${on ? 'checked' : ''} ${attrs}><i></i></label>`;
  SL.empty = (icon, title, text = '', action = '') => `<div class="empty"><div class="eic">${SL.i(icon)}</div><b>${esc(title)}</b><p>${esc(text)}</p>${action ? `<div class="mt14">${action}</div>` : ''}</div>`;
  SL.skel = (n = 4, h = 56) => Array.from({ length: n }, () => `<div class="skel" style="height:${h}px;margin-bottom:12px"></div>`).join('');
  SL.countUp = (el, to, opts = {}) => {
    const { dur = 1100, pre = '', suf = '', dec = 0 } = opts; const start = performance.now();
    const fmt = (v) => pre + (opts.compact ? SL.compact(v) : v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })) + suf;
    if (matchMedia('(prefers-reduced-motion:reduce)').matches) { el.textContent = fmt(to); return; }
    const tick = (t) => { const p = Math.min((t - start) / dur, 1); const e = 1 - Math.pow(1 - p, 4); el.textContent = fmt(to * e); if (p < 1) requestAnimationFrame(tick); else el.textContent = fmt(to); };
    requestAnimationFrame(tick);
  };

  /* ------------------------------------------------------------ api */
  SL.api = async (method, url, body, form) => {
    const opt = { method, credentials: 'same-origin', headers: { 'X-SL': '1' } };
    if (form) opt.body = body; else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let r; try { r = await fetch(url, opt); } catch (e) { throw Object.assign(new Error('Network error — check your connection'), { network: true }); }
    let j = null; try { j = await r.json(); } catch (e) { /* not json */ }
    const onAuthPage = !!document.getElementById('alf') || location.pathname.startsWith('/login');
    if (r.status === 401 && !onAuthPage) { location.href = location.pathname.startsWith('/admin') ? '/admin' : '/login'; throw Object.assign(new Error('Please sign in'), { status: 401 }); }
    if (!r.ok) { const er = new Error((j && j.error) || 'Request failed (' + r.status + ')'); er.status = r.status; er.locked = j && j.locked; throw er; }
    return j;
  };
  SL.get = (u) => SL.api('GET', u); SL.post = (u, b) => SL.api('POST', u, b || {}); SL.put = (u, b) => SL.api('PUT', u, b || {}); SL.del = (u, b) => SL.api('DELETE', u, b);
  SL.upload = (u, file, extra = {}) => { const f = new FormData(); f.append('file', file); Object.entries(extra).forEach(([k, v]) => f.append(k, v)); return SL.api('POST', u, f, true); };
  SL.qs = (o) => Object.entries(o).filter(([, v]) => v !== '' && v != null && v !== false).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  SL.guard = async (fn, btn) => {
    if (btn) { btn.classList.add('disabled'); btn.dataset.h = btn.innerHTML; btn.innerHTML = '<span class="spin"></span>'; }
    try { return await fn(); }
    catch (e) { if (e.locked) SL.lockedToast(); else SL.toast(e.message, 'error'); return undefined; }
    finally { if (btn && btn.isConnected) { btn.classList.remove('disabled'); btn.innerHTML = btn.dataset.h; } }
  };
  SL.lockedToast = () => SL.toast('This feature is part of the Pro plan. Upgrade to unlock it.', 'warn', { action: 'Upgrade', href: '#/plans' });

  /* ------------------------------------------------------------ toast / modal / drawer */
  SL.toast = (msg, type = 'success', o = {}) => {
    let box = $('#toasts'); if (!box) { box = SL.h('<div class="toasts" id="toasts"></div>'); document.body.appendChild(box); }
    const ic = { success: 'check', error: 'x', info: 'bell', warn: 'alert' }[type] || 'check';
    const t = SL.h(`<div class="toast ${type}"><span class="ti">${SL.i(ic)}</span><span>${esc(msg)}</span>${o.action ? `<a href="${o.href || '#'}" class="bold" style="color:#60a5fa;margin-left:6px">${esc(o.action)}</a>` : ''}</div>`);
    box.appendChild(t); setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, o.ms || 3800);
  };
  SL.modal = (o) => {
    const el = SL.h(`<div class="overlay"><div class="modal ${o.size || ''}"><div class="mh">${o.icon ? `<span class="avatar" style="width:38px;height:38px;border-radius:12px;font-size:18px">${SL.i(o.icon)}</span>` : ''}<h3>${o.title || ''}</h3><button class="x" data-close>${SL.i('x')}</button></div><div class="mb">${o.body || ''}</div>${o.foot === false ? '' : `<div class="mf"></div>`}</div></div>`);
    document.body.appendChild(el);
    const ctl = { el, root: $('.modal', el), close: () => { el.style.opacity = 0; setTimeout(() => el.remove(), 150); document.removeEventListener('keydown', esck); o.onClose && o.onClose(); } };
    const esck = (e) => { if (e.key === 'Escape') ctl.close(); }; document.addEventListener('keydown', esck);
    el.addEventListener('mousedown', (e) => { if (e.target === el && !o.persist) ctl.close(); });
    $('[data-close]', el).onclick = ctl.close;
    const mf = $('.mf', el);
    if (mf) (o.actions || [{ label: 'Close', cls: 'btn-ghost', onClick: () => ctl.close() }]).forEach((a) => {
      const b = SL.h(`<button class="btn ${a.cls || 'btn-primary'}">${a.icon ? SL.i(a.icon) : ''}${esc(a.label)}</button>`);
      b.onclick = async () => { const r = await a.onClick(ctl, b); if (r !== false && a.close) ctl.close(); }; mf.appendChild(b); ctl[a.key || a.label] = b;
    });
    o.onMount && o.onMount(ctl); return ctl;
  };
  SL.confirm = (o) => new Promise((res) => {
    const m = SL.modal({ size: 'sm', icon: o.danger ? 'trash' : 'help', title: esc(o.title || 'Are you sure?'), body: `<p class="muted">${o.text || ''}</p>${o.typed ? `<div class="field mt14"><label>Type <b>${esc(o.typed)}</b> to confirm</label><input class="input" id="cf-typed" autocomplete="off"></div>` : ''}`,
      onClose: () => res(false),
      actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: () => { res(false); m.close(); } }, { label: o.confirmText || 'Confirm', cls: o.danger ? 'btn-primary' : 'btn-primary', onClick: () => { if (o.typed && $('#cf-typed', m.el).value.trim() !== o.typed) { SL.toast('Confirmation text does not match', 'error'); return false; } res(true); m.el.remove(); } }] });
    if (o.danger) { const b = $('.mf .btn-primary', m.el); b.style.background = 'linear-gradient(135deg,#ef4444,#b91c1c)'; b.style.boxShadow = '0 10px 22px -10px rgba(220,38,38,.7)'; }
  });
  SL.drawer = (o) => {
    const el = SL.h(`<div class="overlay" style="justify-content:flex-end;align-items:stretch;padding:0"><div class="drawer" style="position:relative;top:auto;right:auto;bottom:auto;margin:12px"><div class="mh"><h3>${o.title || ''}</h3><button class="x" data-close>${SL.i('x')}</button></div><div class="mb">${o.body || ''}</div><div class="mf"></div></div></div>`);
    document.body.appendChild(el);
    const ctl = { el, root: $('.drawer', el), close: () => { el.style.opacity = 0; setTimeout(() => el.remove(), 150); } };
    el.addEventListener('mousedown', (e) => { if (e.target === el) ctl.close(); }); $('[data-close]', el).onclick = ctl.close;
    const mf = $('.mf', el); (o.actions || []).forEach((a) => { const b = SL.h(`<button class="btn ${a.cls || 'btn-primary'}">${a.icon ? SL.i(a.icon) : ''}${esc(a.label)}</button>`); b.onclick = () => a.onClick(ctl, b); mf.appendChild(b); });
    if (!(o.actions || []).length) mf.remove(); o.onMount && o.onMount(ctl); return ctl;
  };
  SL.menu = (anchor, items, o = {}) => {
    $$('.pop.menu').forEach((n) => n.remove());
    const m = SL.h(`<div class="pop menu">${items.map((it, i) => it === '-' ? '<hr>' : `<a data-i="${i}" class="${it.danger ? 'danger' : ''}">${it.icon ? SL.i(it.icon) : ''}${esc(it.label)}</a>`).join('')}</div>`);
    const host = anchor.offsetParent && anchor.closest('.panel,.modal,.drawer,.topbar') || document.body; host.style.position = host.style.position || 'relative';
    document.body.appendChild(m); const r = anchor.getBoundingClientRect();
    m.style.position = 'fixed'; m.style.top = r.bottom + 6 + 'px'; m.style.left = Math.max(8, Math.min(innerWidth - 210, o.right ? r.right - 200 : r.left)) + 'px';
    const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off, true); } }; setTimeout(() => document.addEventListener('mousedown', off, true), 0);
    m.onclick = (e) => { const a = e.target.closest('a'); if (!a) return; m.remove(); document.removeEventListener('mousedown', off, true); items[+a.dataset.i].onClick(); };
  };
  SL.copy = async (text) => { try { await navigator.clipboard.writeText(text); } catch (e) { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); } SL.toast('Copied'); };
  SL.codebox = (code) => `<div class="codebox"><button class="btn btn-xs btn-ghost copy" data-copy>${SL.i('copy')}Copy</button>${esc(code)}</div>`;
  SL.copyline = (txt) => `<div class="copyline"><span>${esc(txt)}</span><button class="btn btn-sm btn-soft" data-copy="${esc(txt)}">${SL.i('copy')}Copy</button></div>`;
  SL.lock = (paid, inner, msg) => paid ? inner : `<div class="lockwrap locked">${inner}<div class="lockov"><div class="lic">${SL.i('lock')}</div><b style="font-size:18px">Pro feature</b><p class="muted" style="max-width:340px">${esc(msg || 'AI automation is locked on the Free plan. Upgrade to Pro to switch it on.')}</p><a class="btn btn-primary" href="#/plans">${SL.i('crown')}Upgrade to Pro</a></div></div>`;
  SL.pager = (total, offset, limit) => total <= limit ? '' : `<div class="pager"><span class="small">${offset + 1}–${Math.min(offset + limit, total)} of ${SL.num(total)}</span><button class="btn btn-ghost btn-xs btn-icon" data-pg="-1" ${offset <= 0 ? 'disabled' : ''}>${SL.i('chevl')}</button><button class="btn btn-ghost btn-xs btn-icon" data-pg="1" ${offset + limit >= total ? 'disabled' : ''}>${SL.i('chevr')}</button></div>`;
  SL.download = (url) => { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); };
  SL.pickFile = (accept, cb, multiple) => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept || ''; i.multiple = !!multiple; i.onchange = () => i.files.length && cb(multiple ? [...i.files] : i.files[0]); i.click(); };

  // global delegated behaviours: copy buttons, ripple, password eye
  document.addEventListener('click', (e) => {
    const c = e.target.closest('[data-copy]');
    if (c) { const v = c.dataset.copy || (c.closest('.codebox') ? c.closest('.codebox').innerText.replace(/^\s*Copy\s*/, '') : ''); SL.copy(v); }
    const eye = e.target.closest('.eye');
    if (eye) { const i = eye.parentElement.querySelector('input'); i.type = i.type === 'password' ? 'text' : 'password'; eye.innerHTML = SL.i(i.type === 'password' ? 'eye' : 'eyeoff'); }
  });
  document.addEventListener('mousedown', (e) => {
    const b = e.target.closest('.btn-primary,.btn-dark'); if (!b || b.disabled) return;
    const r = b.getBoundingClientRect(), s = Math.max(r.width, r.height), d = document.createElement('span');
    d.className = 'ripple'; d.style.cssText = `width:${s}px;height:${s}px;left:${e.clientX - r.left - s / 2}px;top:${e.clientY - r.top - s / 2}px`; b.appendChild(d); setTimeout(() => d.remove(), 600);
  });

  /* ------------------------------------------------------------ date range (calendar) */
  const fmtD = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const PRESETS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', 'Last 7 days'], ['last30', 'Last 30 days'], ['thisMonth', 'This month'], ['lastMonth', 'Last month'], ['all', 'All time'], ['custom', 'Custom range']];
  SL.rangeFor = (key, a, b) => {
    const t = new Date(); t.setHours(0, 0, 0, 0); const day = (n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d; };
    if (key === 'today') return { from: fmtD(t), to: fmtD(t) };
    if (key === 'yesterday') return { from: fmtD(day(-1)), to: fmtD(day(-1)) };
    if (key === 'last7') return { from: fmtD(day(-6)), to: fmtD(t) };
    if (key === 'last30') return { from: fmtD(day(-29)), to: fmtD(t) };
    if (key === 'thisMonth') return { from: fmtD(new Date(t.getFullYear(), t.getMonth(), 1)), to: fmtD(t) };
    if (key === 'lastMonth') return { from: fmtD(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: fmtD(new Date(t.getFullYear(), t.getMonth(), 0)) };
    if (key === 'all') return { from: '', to: '' };
    return { from: a, to: b };
  };
  SL.range = (() => { try { const s = JSON.parse(sessionStorage.getItem('sl_range')); if (s && s.key) { return s; } } catch (e) { /* ignore */ } return { key: 'last30', ...SL.rangeFor('last30') }; })();
  SL.rangeLabel = () => { const r = SL.range; if (r.key !== 'custom') return (PRESETS.find((p) => p[0] === r.key) || [])[1] || 'Date'; const f = (s) => new Date(s + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); return r.from === r.to ? f(r.from) : f(r.from) + ' – ' + f(r.to); };
  SL.rangeParams = (forceFrom) => { const r = SL.range; const o = {}; if (r.from) o.from = r.from; else if (forceFrom) o.from = '2020-01-01'; if (r.to) o.to = r.to; else if (forceFrom) o.to = fmtD(new Date()); return o; };
  SL.setRange = (r) => { SL.range = r; try { sessionStorage.setItem('sl_range', JSON.stringify(r)); } catch (e) { /* ignore */ } const l = $('#rangeLbl'); if (l) l.textContent = SL.rangeLabel(); SL.onRange && SL.onRange(); };
  SL.openRange = (anchor) => {
    const old = $('.drpop'); if (old) { old.remove(); return; }
    let view = SL.range.from ? new Date(SL.range.from + 'T00:00') : new Date(); view.setDate(1);
    let a = SL.range.from, b = SL.range.to, key = SL.range.key;
    const pop = SL.h('<div class="drpop"></div>'); anchor.parentElement.appendChild(pop);
    const draw = () => {
      const y = view.getFullYear(), m = view.getMonth(), first = new Date(y, m, 1).getDay(), days = new Date(y, m + 1, 0).getDate(), today = fmtD(new Date());
      let cells = ''; for (let i = 0; i < first; i++) cells += '<button disabled></button>';
      for (let d = 1; d <= days; d++) {
        const s = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0'); const edge = s === a || s === b, inr = a && b && s > a && s < b;
        cells += `<button data-d="${s}" class="${edge ? 'edge' : inr ? 'in' : ''} ${s === today ? 'today' : ''}">${d}</button>`;
      }
      pop.innerHTML = `<div class="drpre">${PRESETS.filter((p) => p[0] !== 'custom').map(([k, l]) => `<button data-p="${k}" class="${key === k ? 'on' : ''}">${l}</button>`).join('')}<button data-p="custom" class="${key === 'custom' ? 'on' : ''}">Custom range</button></div>
      <div class="drcal"><div class="mh"><button data-nav="-1">${SL.i('chevl')}</button><span>${view.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span><button data-nav="1">${SL.i('chevr')}</button></div>
      <div class="cal">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((x) => `<b>${x}</b>`).join('')}${cells}</div>
      <div class="row between mt14"><span class="small muted">${a ? new Date(a + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '…'} → ${b ? new Date(b + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '…'}</span><button class="btn btn-primary btn-sm" data-apply>Apply</button></div></div>`;
    };
    draw();
    pop.onclick = (e) => {
      e.stopPropagation(); const p = e.target.closest('[data-p]'), d = e.target.closest('[data-d]'), n = e.target.closest('[data-nav]');
      if (p) { if (p.dataset.p === 'custom') { key = 'custom'; draw(); } else { const r = SL.rangeFor(p.dataset.p); SL.setRange({ key: p.dataset.p, ...r }); pop.remove(); } }
      else if (n) { view.setMonth(view.getMonth() + +n.dataset.nav); draw(); }
      else if (d) { key = 'custom'; if (!a || (a && b)) { a = d.dataset.d; b = ''; } else if (d.dataset.d < a) { b = a; a = d.dataset.d; } else b = d.dataset.d; draw(); }
      else if (e.target.closest('[data-apply]')) { if (!a) return SL.toast('Pick a start date', 'warn'); SL.setRange({ key: 'custom', from: a, to: b || a }); pop.remove(); }
    };
    setTimeout(() => { const off = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) { pop.remove(); document.removeEventListener('mousedown', off); } }; document.addEventListener('mousedown', off); }, 0);
  };

  /* ------------------------------------------------------------ shell + router */
  SL.boot = async (cfg) => {
    SL.cfg = cfg; injectDefs();
    try { const j = await SL.get('/api/auth/me'); SL.user = j.user; SL.tz = j.timezone || null; } catch (e) { return; }
    if (cfg.adminOnly && SL.user.role !== 'admin') { location.href = '/app'; return; }
    if (!cfg.adminOnly && SL.user.role === 'admin') { location.href = '/admin'; return; }
    const nav = cfg.nav.filter((n) => n.sep || SL.user.role !== 'moderator' || !n.perm || SL.user.perms.includes(n.perm));
    document.body.innerHTML = `<div class="shell"><aside class="side" id="side"><div class="brand">${SL.brand(36)}<div><b>${esc(cfg.name)}</b><small>${esc(cfg.tag)}</small></div></div><nav class="nav" id="nav"></nav><div id="sideFoot"></div></aside>
      <div class="mainwrap"><div class="topbar"><button class="burger" id="burger">${SL.i('menu')}</button>
      <div class="gsearch" id="gs">${SL.i('search')}<input id="gsq" placeholder="${esc(cfg.searchPh || 'Search…')}" autocomplete="off"></div><span class="grow"></span>
      <div class="daterange hidden" id="drwrap"><button class="tb-btn" id="drbtn">${SL.i('calendar')}<span id="rangeLbl" class="lbl">${esc(SL.rangeLabel())}</span>${SL.i('chevd')}</button></div>
      <button class="tb-btn sq" id="themebtn" title="Light / Dark"></button><div style="position:relative"><button class="tb-btn sq" id="bellbtn">${SL.i('bell')}<span class="dot hidden" id="belldot"></span></button></div>
      <div class="profile" id="prof"><span class="avatar" style="width:40px;height:40px">${esc(SL.initials(SL.user.name))}${SL.user.avatar ? `<img src="${esc(SL.user.avatar)}" alt="">` : ''}</span><div><b>${esc(SL.user.name)}</b><small>${SL.user.role === 'admin' ? 'Super Admin' : SL.user.role === 'moderator' ? 'Moderator' : 'Owner'}</small></div>${SL.i('chevd')}</div></div>
      <main class="panel" id="panel"></main></div></div><div class="toasts" id="toasts"></div>`;
    injectDefs();
    $('#nav').innerHTML = nav.map((n) => n.sep ? `<div class="sep">${esc(n.sep)}</div>` : `<a data-r="${n.id}" href="#/${n.id}">${SL.i(n.icon)}<span>${esc(n.label)}</span><em class="bdg"></em></a>`).join('');
    $('#burger').onclick = () => { $('#side').classList.add('open'); const s = SL.h('<div class="scrim"></div>'); document.body.appendChild(s); s.onclick = () => { $('#side').classList.remove('open'); s.remove(); }; };
    $('#nav').onclick = () => { $('#side').classList.remove('open'); const s = $('.scrim'); s && s.remove(); };
    $('#drbtn').onclick = () => SL.openRange($('#drbtn'));
    $('#bellbtn').onclick = () => SL.toggleBell();
    $('#prof').onclick = (e) => SL.menu($('#prof'), [{ icon: 'user', label: 'Profile & password', onClick: SL.profileModal }, { icon: 'bell', label: 'Phone notifications', onClick: () => SL.pushModal && SL.pushModal() }, { icon: 'phone', label: 'Install app', onClick: () => SL.install && SL.install() }, ...(cfg.adminOnly ? [] : [{ icon: 'crown', label: 'Plan & billing', onClick: () => (location.hash = '#/plans') }]), '-', { icon: 'logout', label: 'Sign out', danger: true, onClick: async () => { await SL.post('/api/auth/logout'); location.href = cfg.adminOnly ? '/admin' : '/login'; } }], { right: true });
    // global search
    const gs = $('#gsq'); let box;
    gs.oninput = SL.debounce(async () => {
      const q = gs.value.trim(); box && box.remove(); if (q.length < 2 || !cfg.search) return;
      const r = await cfg.search(q).catch(() => null); if (!r) return; box = SL.h(`<div class="gresults">${r}</div>`); $('#gs').appendChild(box);
      box.onclick = () => { box.remove(); gs.value = ''; };
    }, 250);
    document.addEventListener('mousedown', (e) => { if (box && !$('#gs').contains(e.target)) box.remove(); });
    window.addEventListener('hashchange', SL.route);
    cfg.onReady && cfg.onReady(); SL.route(); SL.poll(true); setInterval(SL.poll, 6000);
  };
  SL.route = async () => {
    const parts = (location.hash.replace(/^#\/?/, '') || SL.cfg.home).split('?')[0].split('/'); let id = parts[0], sub = parts[1] || '';
    if (!SL.pages[id]) { id = SL.cfg.home; sub = ''; }
    const tok = (SL.routeTok = (SL.routeTok || 0) + 1); $$('.overlay,.drawer,.drawer-scrim,.popover').forEach((n) => n.remove());
    const page = SL.pages[id]; SL.cleanup && SL.cleanup(); SL.cleanup = null; SL.current = id;
    $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.r === id));
    $('#drwrap').classList.toggle('hidden', !page.range);
    const panel = $('#panel'); panel.scrollTop = 0; panel.innerHTML = `<div class="page${page.flush ? ' flush' : ''}" id="pageRoot"></div>`;
    SL.onRange = null;
    try { const c = await page.render($('#pageRoot'), { sub, query: new URLSearchParams((location.hash.split('?')[1]) || '') }); if (typeof c === 'function') SL.cleanup = c; }
    catch (e) { if (tok !== SL.routeTok) return; if (!e.network && e.status !== 401) console.error(e); $('#pageRoot').innerHTML = SL.empty('alert', 'Something went wrong', e.message || 'Please try again'); }
  };
  SL.go = (h) => { if (location.hash === h) SL.route(); else location.hash = h; };
  SL.tabs = (items, cur, base) => `<div class="tabs">${items.map(([k, l, ic, lk]) => `<a href="#/${base}/${k}" class="${cur === k ? 'on' : ''}">${ic ? SL.i(ic) : ''}${esc(l)}${lk ? SL.i('lock') : ''}</a>`).join('')}</div>`;

  /* ------------------------------------------------------------ bell + polling */
  let bellOpen = false;
  SL.toggleBell = async () => {
    const old = $('.bellpop'); if (old) { old.remove(); bellOpen = false; return; }
    bellOpen = true; const pop = SL.h(`<div class="bellpop"><div class="bh"><b>Notifications</b><span class="grow"></span><button class="btn btn-xs btn-soft" data-all>Mark all read</button><button class="btn btn-xs btn-ghost" data-clear>${SL.i('trash')}</button></div><div class="bl">${SL.skel(3, 54)}</div></div>`);
    $('#bellbtn').parentElement.appendChild(pop);
    const load = async () => {
      const j = await SL.get('/api/notifications'); const ic = { order: 'bag', new_order: 'bag', error: 'alert', payment: 'wallet', user: 'userplus', plan: 'crown', ai_confused: 'bot', token_expired: 'key', new_lead: 'userplus', new_comment: 'comment' };
      $('.bl', pop).innerHTML = (j.announcements || []).map((a) => `<div class="ann ${a.kind}"><span style="font-size:20px">${a.kind === 'warning' ? '⚠️' : a.kind === 'success' ? '🎉' : '📣'}</span><div><b>${esc(a.title)}</b><p>${esc(a.body)}</p></div></div>`).join('') +
        (j.items.length ? j.items.map((n) => `<div class="ni ${n.is_read ? '' : 'unread'}" data-id="${n.id}" data-link="${esc(n.link || '')}"><div class="nic">${SL.i(ic[n.kind] || 'bell')}</div><div class="grow"><div class="nt">${esc(n.title)}</div><p>${esc(n.body || '')}</p><time>${SL.ago(n.created_at)} ago</time></div></div>`).join('') : (j.announcements.length ? '' : SL.empty('bell', 'All caught up', 'New orders, errors and updates will show up here.')));
      SL.setBell(j.unread);
    };
    await load();
    pop.onclick = async (e) => {
      if (e.target.closest('[data-all]')) { await SL.post('/api/notifications/read'); load(); return; }
      if (e.target.closest('[data-clear]')) { await SL.del('/api/notifications'); load(); return; }
      const n = e.target.closest('.ni'); if (n) { await SL.post('/api/notifications/read', { ids: [+n.dataset.id] }); if (n.dataset.link) location.hash = n.dataset.link; pop.remove(); SL.poll(true); }
    };
    setTimeout(() => { const off = (e) => { if (!pop.contains(e.target) && !$('#bellbtn').contains(e.target)) { pop.remove(); document.removeEventListener('mousedown', off); } }; document.addEventListener('mousedown', off); }, 0);
  };
  SL.setBell = (n) => { const d = $('#belldot'); if (!d) return; d.classList.toggle('hidden', !n); if (n > (SL.lastBell || 0)) { const b = $('#bellbtn'); b.classList.remove('ring'); void b.offsetWidth; b.classList.add('ring'); } SL.lastBell = n; };
  SL.setNavBadge = (id, n) => { const a = $(`#nav a[data-r="${id}"] .bdg`); if (!a) return; a.className = n ? 'badge' : 'bdg'; a.textContent = n ? (n > 99 ? '99+' : n) : ''; };
  SL.poll = async (first) => {
    if (document.hidden && !first) return;
    try {
      const j = await SL.get('/api/inbox/poll'); SL.setBell(j.notifications); SL.setNavBadge('inbox', j.unread);
      if (SL.lastMid != null && j.last_message_id !== SL.lastMid && SL.pages.inbox && SL.current === 'inbox' && SL.pages.inbox.refresh) SL.pages.inbox.refresh();
      if (SL.lastMid != null && j.notifications > (SL.lastNotif || 0)) SL.onNewNotif && SL.onNewNotif();
      SL.lastMid = j.last_message_id; SL.lastNotif = j.notifications;
    } catch (e) { /* offline or no permission */ }
  };
  SL.profileModal = () => {
    const m = SL.modal({ icon: 'user', title: 'Profile & password', body: `<div class="col gap14"><div class="field"><label>Name</label><input class="input" id="pf-n" value="${esc(SL.user.name)}"></div><div class="field"><label>Email</label><input class="input" value="${esc(SL.user.email)}" disabled></div><hr style="border:0;border-top:1px solid var(--line);width:100%"><div class="field"><label>Current password</label><input class="input" type="password" id="pf-c" placeholder="Only if changing password"></div><div class="field"><label>New password</label><input class="input" type="password" id="pf-p" placeholder="At least 6 characters"></div></div>`,
      actions: [{ label: 'Cancel', cls: 'btn-ghost', onClick: (c) => c.close() }, { label: 'Save changes', onClick: async (c, b) => { await SL.guard(async () => { const j = await SL.put('/api/profile', { name: $('#pf-n', m.el).value, current_password: $('#pf-c', m.el).value, new_password: $('#pf-p', m.el).value }); SL.user = j.user; $('.profile b').textContent = j.user.name; SL.toast('Profile updated'); c.close(); }, b); } }] });
  };
})();
