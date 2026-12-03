'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioClient } = require('socket.io-client');
const { startServer, Client, registered } = require('./helpers');

let srv, admin, user;
test.before(async () => {
  srv = await startServer();
  admin = await registered(srv.base, 'root');
  user = await registered(srv.base, 'mallory');
  await admin.patch(`/api/admin/users/${user.user.id}`, { approved: true });
});
test.after(async () => { await srv.close(); });

test('security headers: CSP, frame-ancestors, nosniff, referrer policy, no x-powered-by', async () => {
  const r = await new Client(srv.base).get('/login');
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('session cookie is HttpOnly + SameSite=Lax and not readable by scripts', async () => {
  const res = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'your8pool' }, body: JSON.stringify({ username: 'mallory', password: 'Password123!' }) });
  const c = res.headers.getSetCookie().find(x => x.startsWith('sid='));
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Lax/);
  assert.match(c, /Path=\//);
});

test('CSRF: state-changing requests need the custom header and same origin', async () => {
  const noHeader = await fetch(srv.base + '/api/game/daily', { method: 'POST', headers: { Cookie: user.cookieHeader() } });
  assert.equal(noHeader.status, 403);
  const cross = await user.post('/api/game/daily', {}, { Origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  const form = await fetch(srv.base + '/api/auth/logout', { method: 'POST', headers: { Cookie: user.cookieHeader(), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'x=1' });
  assert.equal(form.status, 403);
});

test('authorization: anonymous gets 401, non-admin gets 403 on every admin endpoint', async () => {
  const anon = new Client(srv.base);
  assert.equal((await anon.get('/api/me')).status, 401);
  assert.equal((await anon.get('/api/admin/users')).status, 401);
  const routes = [['GET', '/api/admin/users'], ['POST', '/api/admin/users'], ['PATCH', `/api/admin/users/${admin.user.id}`], ['DELETE', `/api/admin/users/${admin.user.id}`],
    ['POST', `/api/admin/users/${admin.user.id}/reset-password`], ['POST', `/api/admin/users/${admin.user.id}/reset-2fa`], ['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings'],
    ['GET', '/api/admin/matches'], ['GET', '/api/admin/audit'], ['GET', '/api/admin/stats']];
  for (const [m, p] of routes) {
    const r = await user.req(m, p, m === 'GET' ? undefined : { role: 'admin', coins: 1e9, password: 'hacked123' });
    assert.equal(r.status, 403, `${m} ${p}`);
  }
  const me = await user.get('/api/me');
  assert.equal(me.data.user.role, 'user', 'no privilege escalation');
});

test('users cannot escalate via profile endpoints (mass assignment)', async () => {
  const r = await user.post('/api/me/name', { displayName: 'M', role: 'admin', coins: 999999, approved: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'user');
  assert.notEqual(r.data.user.coins, 999999);
});

test('sensitive fields never leak (password hash, TOTP secret, Google secret)', async () => {
  await admin.put('/api/admin/settings', { googleClientSecret: 'TOPSECRET-123' });
  const list = await admin.get('/api/admin/users');
  const raw = JSON.stringify(list.data);
  assert.ok(!/password_hash|\$2[aby]\$|totp_secret/.test(raw));
  const s = await admin.get('/api/admin/settings');
  assert.ok(!JSON.stringify(s.data).includes('TOPSECRET'));
  const me = await user.get('/api/me');
  assert.ok(!/password_hash|totp/.test(JSON.stringify(me.data).replace('totpEnabled', '')));
});

test('XSS: display names are stripped of markup characters', async () => {
  const r = await user.post('/api/me/name', { displayName: '<img src=x onerror=1>' });
  assert.equal(r.status, 200);
  assert.ok(!/[<>]/.test(r.data.user.displayName));
  const reg = await new Client(srv.base).post('/api/auth/register', { username: 'xss_user', password: 'Password123!', displayName: '<script>x</script>' });
  assert.ok(!/[<>]/.test(reg.data.user.displayName));
  const long = await user.post('/api/me/name', { displayName: '<img src=x onerror=alert(document.cookie)>' });
  assert.equal(long.status, 400, 'over-long names rejected');
});

test('injection: SQL-like usernames are rejected by validation, login is parameterised', async () => {
  const c = new Client(srv.base);
  assert.equal((await c.post('/api/auth/register', { username: "x' OR '1'='1", password: 'Password123!' })).status, 400);
  assert.equal((await c.post('/api/auth/login', { username: "root' --", password: 'anything' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { username: { $ne: null }, password: 'x' })).status, 400);
  assert.equal((await admin.patch('/api/admin/users/1 OR 1=1', { coins: 1 })).status, 404);
});

test('malformed and oversized bodies are rejected cleanly', async () => {
  const bad = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'your8pool' }, body: '{bad json' });
  assert.equal(bad.status, 400);
  const big = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'your8pool' }, body: JSON.stringify({ username: 'a'.repeat(100000) }) });
  assert.equal(big.status, 400);
  const body = await big.text();
  assert.ok(!/at .*\.js/.test(body), 'no stack traces');
});

test('forged / expired session tokens are rejected', async () => {
  const c = new Client(srv.base); c.cookies.sid = 'forged-token-value';
  assert.equal((await c.get('/api/me')).status, 401);
  c.cookies.sid = 'x'.repeat(5000);
  assert.equal((await c.get('/api/me')).status, 401);
});

test('path traversal on static files is blocked', async () => {
  for (const p of ['/../server/app.js', '/%2e%2e/package.json', '/shared/..%2fserver%2fdb.js', '/js/..%5c..%5cpackage.json']) {
    const r = await fetch(srv.base + p);
    const t = await r.text();
    assert.ok(r.status === 404 || r.status === 400 || r.status === 403, `${p} -> ${r.status}`);
    assert.ok(!t.includes('createServer') && !t.includes('"dependencies"'));
  }
});

test('websocket: requires a valid session and same origin', async () => {
  const tryConnect = headers => new Promise(resolve => {
    const s = ioClient(srv.base, { transports: ['websocket'], extraHeaders: headers, reconnection: false, forceNew: true });
    s.once('hello', () => { s.close(); resolve('ok'); });
    s.once('connect_error', e => { s.close(); resolve(e.message); });
  });
  assert.equal(await tryConnect({}), 'unauthorized');
  assert.equal(await tryConnect({ Cookie: 'sid=forged' }), 'unauthorized');
  assert.equal(await tryConnect({ Cookie: user.cookieHeader(), Origin: 'https://evil.example' }), 'forbidden origin');
  assert.equal(await tryConnect({ Cookie: user.cookieHeader() }), 'ok');
});

test('cache: HTML is no-store and asset URLs carry the build version', async () => {
  const r = await user.get('/app');
  assert.match(r.headers.get('cache-control'), /no-store/);
  const v = (await user.get('/api/version')).data.version;
  assert.ok(v && r.data.includes(`/js/app.js?v=${v}`));
  const js = await fetch(srv.base + '/js/app.js');
  assert.equal(js.headers.get('cache-control'), 'no-cache');
  assert.ok(js.headers.get('etag'));
  assert.match((await user.get('/api/me')).headers.get('cache-control'), /no-store/);
});

test('brute force: auth endpoints are rate limited', async () => {
  const s2 = await startServer({ authRateLimit: 5 });
  try {
    const c = new Client(s2.base);
    const codes = [];
    for (let i = 0; i < 8; i++) codes.push((await c.post('/api/auth/login', { username: 'nobody', password: 'wrongpass' })).status);
    assert.ok(codes.includes(429), codes.join(','));
  } finally { await s2.close(); }
});

test('pending users are blocked from every gameplay action', async () => {
  const p = await registered(srv.base, 'pendingguy');
  for (const [m, path, b] of [['POST', '/api/game/daily'], ['POST', '/api/game/shop/buy', { cueId: 'oak' }], ['POST', '/api/game/shop/equip', { cueId: 'standard' }], ['POST', '/api/me/name', { displayName: 'x' }], ['POST', '/api/me/password', { next: 'whatever123' }]]) {
    assert.equal((await p.req(m, path, b || {})).status, 403, path);
  }
});
