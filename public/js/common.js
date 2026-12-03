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

  const AVATAR_COLORS = ['#5b3a3a', '#34465e', '#2f4d40', '#4a3e5e', '#5a4a2e', '#2e4f52', '#553a4c', '#3f4452'];
  function avatar(name, id) {
    const d = document.createElement('div');
    d.className = 'avatar';
    d.style.background = AVATAR_COLORS[(id || 0) % AVATAR_COLORS.length];
    d.textContent = String(name || '?').trim().charAt(0).toUpperCase() || '?';
    return d;
  }

  /**
   * "Money flow": small coins fly along an arc from one element to another.
   * onEach(i, n) fires as each coin lands; resolves when the last one lands.
   */
  function coinFlow(from, to, count, opts) {
    opts = opts || {};
    const n = Math.max(1, Math.min(18, count | 0));
    const a = from && from.getBoundingClientRect(), b = to && to.getBoundingClientRect();
    if (!a || !b || !a.width || !b.width || !document.body.animate) {
      for (let i = 0; i < n; i++) if (opts.onEach) opts.onEach(i, n);
      return Promise.resolve();
    }
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2, bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const lift = Math.min(160, 50 + Math.hypot(bx - ax, by - ay) * 0.22);
    const stagger = opts.stagger || 55, dur = opts.duration || 780;
    const jobs = [];
    for (let i = 0; i < n; i++) {
      const el = document.createElement('div');
      el.className = 'coin-fly';
      document.body.appendChild(el);
      // spread the start a little, and bend each arc a bit differently
      const sx = ax + (Math.random() - 0.5) * Math.min(40, a.width * 0.6), sy = ay + (Math.random() - 0.5) * Math.min(24, a.height * 0.6);
      const cx = (sx + bx) / 2 + (Math.random() - 0.5) * 80;
      let cy = Math.min(sy, by) - lift * (0.7 + Math.random() * 0.6);
      // near the top of the screen (in-game HUD) the arc dips down instead of flying off-screen
      if (cy < 12) cy = Math.max(sy, by) + lift * (0.5 + Math.random() * 0.4);
      const frames = [];
      for (let k = 0; k <= 12; k++) {
        const t = k / 12, u = 1 - t;
        const x = u * u * sx + 2 * u * t * cx + t * t * bx, y = u * u * sy + 2 * u * t * cy + t * t * by;
        frames.push({ transform: `translate(${x - 6}px, ${y - 6}px) scale(${1 - 0.35 * t})`, opacity: k === 0 ? 0 : k === 12 ? 0.2 : 1, offset: t });
      }
      const anim = el.animate(frames, { duration: dur + Math.random() * 160, delay: i * stagger, easing: 'cubic-bezier(.45,.05,.35,1)', fill: 'both' });
      jobs.push(anim.finished.catch(() => {}).then(() => {
        el.remove();
        if (opts.onEach) opts.onEach(i, n);
        to.classList.remove('coin-hit'); void to.offsetWidth; to.classList.add('coin-hit');
      }));
    }
    return Promise.all(jobs).then(() => { setTimeout(() => to.classList.remove('coin-hit'), 400); });
  }

  window.UI = { api, toast, esc, fmt, checkVersion, avatar, coinFlow, APP_VERSION };
})();
