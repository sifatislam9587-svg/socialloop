/* Light/Dark theme. Default = light. Saved per browser. */
(function () {
  var K = 'sl_theme', h = document.documentElement;
  function get() { try { return localStorage.getItem(K) || 'light'; } catch (e) { return 'light'; } }
  function apply(t) {
    h.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'dark' ? '#0d111c' : '#eef2ff';
    var b = document.getElementById('themebtn'); if (b) b.innerHTML = t === 'dark' ? SUN : MOON;
  }
  var SUN = '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON = '<svg class="i" viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  window.SLTheme = { SUN: SUN, MOON: MOON, get: get, apply: apply };
  apply(get());
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('#themebtn'); if (!b) return;
    var t = get() === 'dark' ? 'light' : 'dark'; try { localStorage.setItem(K, t); } catch (x) {} apply(t);
  });
  new MutationObserver(function () { var b = document.getElementById('themebtn'); if (b && !b.firstChild) b.innerHTML = get() === 'dark' ? SUN : MOON; }).observe(document.documentElement, { childList: true, subtree: true });
})();
