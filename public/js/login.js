(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  let mode = 'login', ticket = null;

  function setMode(m) {
    mode = m;
    $('tabLogin').classList.toggle('active', m === 'login');
    $('tabRegister').classList.toggle('active', m === 'register');
    $('displayWrap').classList.toggle('hidden', m !== 'register');
    $('regNote').classList.toggle('hidden', m !== 'register');
    $('submitBtn').textContent = m === 'login' ? 'Sign in' : 'Create account';
    $('password').autocomplete = m === 'login' ? 'current-password' : 'new-password';
    $('err').textContent = '';
  }
  function showTwofa(t) {
    ticket = t;
    $('mainStep').classList.add('hidden');
    $('twofaStep').classList.remove('hidden');
    $('totpCode').value = '';
    $('totpCode').focus();
  }

  $('tabLogin').onclick = () => setMode('login');
  $('tabRegister').onclick = () => setMode('register');
  $('twofaBack').onclick = () => { ticket = null; $('twofaStep').classList.add('hidden'); $('mainStep').classList.remove('hidden'); };

  $('authForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('err').textContent = '';
    const body = { username: $('username').value.trim(), password: $('password').value };
    if (mode === 'register') body.displayName = $('displayName').value.trim() || body.username;
    try {
      const r = await UI.api(mode === 'login' ? '/api/auth/login' : '/api/auth/register', { method: 'POST', body });
      if (r.twofa) return showTwofa(r.ticket);
      location.href = '/app';
    } catch (err) { $('err').textContent = err.message; }
  });

  $('twofaStep').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await UI.api('/api/auth/login/2fa', { method: 'POST', body: { ticket, code: $('totpCode').value.trim() } });
      location.href = '/app';
    } catch (err) { $('err').textContent = err.message; }
  });

  UI.api('/api/auth/config').then(cfg => {
    if (cfg.googleEnabled) { $('googleBtn').classList.remove('hidden'); $('googleDivider').classList.remove('hidden'); }
    if (cfg.firstUser) { $('firstNotice').classList.remove('hidden'); setMode('register'); }
    if (!cfg.registrationEnabled) $('tabRegister').classList.add('hidden');
  }).catch(() => {});

  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('error')) $('err').textContent = hash.get('error');
  if (hash.get('ticket')) showTwofa(hash.get('ticket'));
  if (location.hash) history.replaceState(null, '', location.pathname);
})();
