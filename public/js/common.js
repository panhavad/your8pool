/* Shared browser helpers: API calls (with CSRF header), toasts, cache/version guard. */
(function () {
  'use strict';
  const APP_VERSION = document.documentElement.dataset.version || '';

  async function api(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', credentials: 'same-origin', headers: { 'X-Requested-With': 'your8pool' }, cache: 'no-store' };
    if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    const res = await fetch(path, init);
    let data = null;
    try { data = await res.json(); } catch { data = {}; }
    if (!res.ok) {
      const err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      err.status = res.status; err.data = data;
      throw err;
    }
    return data;
  }

  function toast(msg, isErr) {
    let wrap = document.querySelector('.toast-wrap');
    if (!wrap) { wrap = document.createElement('div'); wrap.className = 'toast-wrap'; document.body.appendChild(wrap); }
    const t = document.createElement('div');
    t.className = 'toast' + (isErr ? ' err' : '');
    t.textContent = msg;
    wrap.appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }

  // Reload as soon as the server runs a newer build so users never keep stale code.
  function checkVersion(v) {
    if (v && APP_VERSION && v !== APP_VERSION) {
      if (sessionStorage.getItem('reloadFor') === v) return; // avoid reload loops
      sessionStorage.setItem('reloadFor', v);
      location.reload();
    }
  }
  setInterval(() => { fetch('/api/version', { cache: 'no-store' }).then(r => r.json()).then(d => checkVersion(d.version)).catch(() => {}); }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') fetch('/api/version', { cache: 'no-store' }).then(r => r.json()).then(d => checkVersion(d.version)).catch(() => {});
  });

  const AVATAR_COLORS = ['#e5484d', '#3b7ddd', '#2fbf4f', '#8a3ffc', '#f5a300', '#00a3a3', '#d6409f', '#6e56cf'];
  function avatar(name, id) {
    const d = document.createElement('div');
    d.className = 'avatar';
    d.style.background = AVATAR_COLORS[(id || 0) % AVATAR_COLORS.length];
    d.textContent = String(name || '?').trim().charAt(0).toUpperCase() || '?';
    return d;
  }

  window.UI = { api, toast, esc, fmt, checkVersion, avatar, APP_VERSION };
})();
