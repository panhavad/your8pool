'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, Client, registered } = require('./helpers');
const totp = require('../server/totp');
const C = require('../shared/constants');

let srv, admin, bob;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv.close(); });

test('first registered user becomes approved admin', async () => {
  const cfg = await new Client(srv.base).get('/api/auth/config');
  assert.equal(cfg.data.firstUser, true);
  admin = await registered(srv.base, 'boss');
  assert.equal(admin.user.role, 'admin');
  assert.equal(admin.user.approved, true);
  assert.equal(admin.user.coins, 1000);
});

test('later users are pending and cannot perform actions', async () => {
  bob = await registered(srv.base, 'bob');
  assert.equal(bob.user.role, 'user');
  assert.equal(bob.user.approved, false);
  const me = await bob.get('/api/me');
  assert.equal(me.status, 200, 'pending users can still log in');
  const daily = await bob.post('/api/game/daily');
  assert.equal(daily.status, 403);
  assert.equal(daily.data.pending, true);
  assert.equal((await bob.post('/api/game/shop/buy', { cueId: 'oak' })).status, 403);
  assert.equal((await bob.post('/api/me/2fa/setup')).status, 403);
});

test('duplicate usernames and invalid input are rejected', async () => {
  const c = new Client(srv.base);
  assert.equal((await c.post('/api/auth/register', { username: 'BOB', password: 'Password123!' })).status, 409);
  assert.equal((await c.post('/api/auth/register', { username: 'x', password: 'Password123!' })).status, 400);
  assert.equal((await c.post('/api/auth/register', { username: 'okname', password: 'short' })).status, 400);
});

test('login with password, wrong password rejected, logout clears session', async () => {
  const c = new Client(srv.base);
  assert.equal((await c.post('/api/auth/login', { username: 'bob', password: 'nope-nope' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { username: 'ghost', password: 'Password123!' })).status, 401);
  const ok = await c.post('/api/auth/login', { username: 'bob', password: 'Password123!' });
  assert.equal(ok.status, 200);
  assert.equal((await c.get('/api/me')).status, 200);
  await c.post('/api/auth/logout');
  assert.equal((await c.get('/api/me')).status, 401);
});

test('admin approves a user, who can then collect the daily reward once', async () => {
  const r = await admin.patch(`/api/admin/users/${bob.user.id}`, { approved: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.approved, true);
  const d = await bob.post('/api/game/daily');
  assert.equal(d.status, 200);
  assert.ok(d.data.amount >= C.DAILY.min && d.data.amount <= C.DAILY.max);
  assert.equal(d.data.amount, C.DAILY_WHEEL[d.data.segment], 'amount matches the wheel segment');
  assert.equal((await bob.post('/api/game/daily')).status, 400);
});

test('shop: buy and equip a cue, insufficient coins rejected', async () => {
  const buy = await bob.post('/api/game/shop/buy', { cueId: 'oak' });
  assert.equal(buy.status, 200);
  assert.ok(buy.data.user.cues.includes('oak'));
  assert.equal(buy.data.user.equippedCue, 'oak');
  assert.equal((await bob.post('/api/game/shop/buy', { cueId: 'legend' })).status, 400);
  assert.equal((await bob.post('/api/game/shop/equip', { cueId: 'legend' })).status, 400);
  assert.equal((await bob.post('/api/game/shop/equip', { cueId: 'standard' })).data.user.equippedCue, 'standard');
});

test('admin can modify name, level, coins, stats, cues and role', async () => {
  const r = await admin.patch(`/api/admin/users/${bob.user.id}`, { displayName: 'Bobby', level: 7, coins: 123456, wins: 9, losses: 2, cues: ['oak', 'viper', 'fake'], equippedCue: 'viper' });
  assert.equal(r.status, 200);
  const u = r.data.user;
  assert.equal(u.displayName, 'Bobby');
  assert.equal(u.level, 7);
  assert.equal(u.xp, C.xpForLevel(7));
  assert.equal(u.coins, 123456);
  assert.equal(u.wins, 9);
  assert.deepEqual(u.cues.sort(), ['oak', 'standard', 'viper']);
  assert.equal(u.equippedCue, 'viper');
  assert.equal((await admin.patch(`/api/admin/users/${bob.user.id}`, { coins: -5 })).status, 400);
  assert.equal((await admin.patch(`/api/admin/users/${bob.user.id}`, { level: 0 })).status, 400);
  const me = await bob.get('/api/me');
  assert.equal(me.data.user.coins, 123456);
});

test('last admin cannot be demoted or deleted; admin cannot delete self', async () => {
  assert.equal((await admin.patch(`/api/admin/users/${admin.user.id}`, { role: 'user' })).status, 400);
  assert.equal((await admin.del(`/api/admin/users/${admin.user.id}`)).status, 400);
});

test('admin adds a user (approved) and resets their password', async () => {
  const add = await admin.post('/api/admin/users', { username: 'carol', password: 'CarolPass1!', displayName: 'Carol' });
  assert.equal(add.status, 201);
  assert.equal(add.data.user.approved, true);
  const carol = new Client(srv.base);
  assert.equal((await carol.post('/api/auth/login', { username: 'carol', password: 'CarolPass1!' })).status, 200);
  const reset = await admin.post(`/api/admin/users/${add.data.user.id}/reset-password`, {});
  assert.equal(reset.status, 200);
  assert.ok(reset.data.password.length >= 8);
  assert.equal((await carol.get('/api/me')).status, 401, 'existing sessions revoked');
  assert.equal((await new Client(srv.base).post('/api/auth/login', { username: 'carol', password: 'CarolPass1!' })).status, 401);
  assert.equal((await new Client(srv.base).post('/api/auth/login', { username: 'carol', password: reset.data.password })).status, 200);
  const custom = await admin.post(`/api/admin/users/${add.data.user.id}/reset-password`, { password: 'NewCarol123' });
  assert.equal(custom.data.password, 'NewCarol123');
});

test('admin removes a user', async () => {
  const add = await admin.post('/api/admin/users', { username: 'dave', password: 'DavePass1!' });
  const dave = new Client(srv.base);
  await dave.post('/api/auth/login', { username: 'dave', password: 'DavePass1!' });
  assert.equal((await admin.del(`/api/admin/users/${add.data.user.id}`)).status, 200);
  assert.equal((await dave.get('/api/me')).status, 401);
  assert.equal((await admin.del(`/api/admin/users/${add.data.user.id}`)).status, 404);
});

test('2FA: setup, enable, login requires code, replay rejected, admin reset', async () => {
  const setup = await bob.post('/api/me/2fa/setup');
  assert.equal(setup.status, 200);
  assert.match(setup.data.qr, /^data:image\/png;base64,/);
  assert.match(setup.data.otpauth, /^otpauth:\/\/totp\//);
  assert.equal((await bob.post('/api/me/2fa/enable', { code: '000000' })).status, 400);
  const step0 = Date.now() - 30000; // use previous window so the next login code is a fresh step
  const en = await bob.post('/api/me/2fa/enable', { code: totp.generate(setup.data.secret, step0) });
  assert.equal(en.status, 200);
  assert.equal(en.data.user.totpEnabled, true);

  const c = new Client(srv.base);
  const l1 = await c.post('/api/auth/login', { username: 'bob', password: 'Password123!' });
  assert.equal(l1.data.twofa, true);
  assert.ok(l1.data.ticket);
  assert.equal((await c.get('/api/me')).status, 401, 'no session before 2FA');
  assert.equal((await c.post('/api/auth/login/2fa', { ticket: l1.data.ticket, code: '123456' })).status, 401);
  const code = totp.generate(setup.data.secret);
  const l2 = await c.post('/api/auth/login/2fa', { ticket: l1.data.ticket, code });
  assert.equal(l2.status, 200);
  assert.equal((await c.get('/api/me')).status, 200);

  const c2 = new Client(srv.base);
  const t2 = (await c2.post('/api/auth/login', { username: 'bob', password: 'Password123!' })).data.ticket;
  assert.equal((await c2.post('/api/auth/login/2fa', { ticket: t2, code })).status, 401, 'same code cannot be replayed');

  const r = await admin.post(`/api/admin/users/${bob.user.id}/reset-2fa`);
  assert.equal(r.data.user.totpEnabled, false);
  const l3 = await new Client(srv.base).post('/api/auth/login', { username: 'bob', password: 'Password123!' });
  assert.ok(l3.data.user, 'login without 2FA after reset');
});

test('settings: Google secret is write-only, landing page can be toggled', async () => {
  const put = await admin.put('/api/admin/settings', { googleClientId: 'abc.apps.googleusercontent.com', googleClientSecret: 'super-secret', landingEnabled: false });
  assert.equal(put.status, 200);
  assert.equal(put.data.settings.googleClientSecretSet, true);
  assert.equal(JSON.stringify(put.data).includes('super-secret'), false);
  assert.match(put.data.settings.googleRedirectUri, /\/api\/auth\/google\/callback$/);
  const anon = new Client(srv.base);
  const home = await anon.get('/');
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/login');
  assert.equal((await anon.get('/api/auth/config')).data.googleEnabled, true);
  await admin.put('/api/admin/settings', { landingEnabled: true });
  assert.equal((await anon.get('/')).status, 200);
  assert.equal((await admin.put('/api/admin/settings', { publicBaseUrl: 'javascript:alert(1)' })).status, 400);
  assert.equal((await bob.get('/api/admin/settings')).status, 403);
});

test('Google SSO: state check, token exchange, account creation (pending)', async () => {
  let nonce = null;
  const mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const p = new URLSearchParams(body);
      assert.equal(p.get('client_secret'), 'super-secret');
      const claims = { iss: 'https://accounts.google.com', aud: 'abc.apps.googleusercontent.com', sub: 'g-123', email: 'gina@example.com', email_verified: true, name: 'Gina G', nonce, exp: Math.floor(Date.now() / 1000) + 300 };
      const tok = ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id_token: tok, access_token: 'x' }));
    });
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  process.env.GOOGLE_TOKEN_URL = `http://127.0.0.1:${mock.address().port}/token`;
  try {
    const c = new Client(srv.base);
    const start = await c.get('/api/auth/google/start');
    assert.equal(start.status, 302);
    const loc = new URL(start.headers.get('location'));
    assert.equal(loc.hostname, 'accounts.google.com');
    assert.equal(loc.searchParams.get('client_id'), 'abc.apps.googleusercontent.com');
    nonce = loc.searchParams.get('nonce');
    const state = loc.searchParams.get('state');
    // forged state is rejected
    const bad = await c.get(`/api/auth/google/callback?code=abc&state=forged`);
    assert.match(bad.headers.get('location'), /^\/login#error=/);
    // state without matching cookie is rejected (login CSRF)
    const start2 = await c.get('/api/auth/google/start');
    const st2 = new URL(start2.headers.get('location')).searchParams.get('state');
    const other = new Client(srv.base);
    const csrf = await other.get(`/api/auth/google/callback?code=abc&state=${st2}`);
    assert.match(csrf.headers.get('location'), /^\/login#error=/);
    nonce = new URL(start2.headers.get('location')).searchParams.get('nonce');
    const ok = await c.get(`/api/auth/google/callback?code=abc&state=${st2}`);
    assert.equal(ok.headers.get('location'), '/app');
    const me = await c.get('/api/me');
    assert.equal(me.status, 200);
    assert.equal(me.data.user.displayName, 'Gina G');
    assert.equal(me.data.user.googleLinked, true);
    assert.equal(me.data.user.approved, false, 'Google sign-ups also need approval');
    assert.ok(state);
  } finally { delete process.env.GOOGLE_TOKEN_URL; mock.close(); }
});

test('leaderboard and history endpoints respond', async () => {
  const lb = await bob.get('/api/game/leaderboard');
  assert.equal(lb.status, 200);
  assert.ok(lb.data.players.some(p => p.displayName === 'Bobby'));
  assert.equal((await bob.get('/api/game/history')).status, 200);
  assert.equal((await bob.get('/api/game/meta')).data.tables.length, C.TABLES.length);
});

test('admin audit log records actions', async () => {
  const a = await admin.get('/api/admin/audit');
  const actions = a.data.entries.map(e => e.action);
  for (const x of ['bootstrap_admin', 'admin_update_user', 'admin_reset_password', 'admin_delete_user', 'admin_settings']) assert.ok(actions.includes(x), x);
});
