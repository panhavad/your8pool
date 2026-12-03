'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const totp = require('../totp');
const S = require('../session');

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);
const TICKET_TTL = 5 * 60 * 1000;

module.exports = function authRoutes(ctx) {
  const { db, sessions, limiter, hub } = ctx;
  const router = express.Router();
  const tickets = new Map(); // 2FA pending login tickets
  const gStates = new Map(); // Google OAuth state

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k);
    for (const [k, v] of gStates) if (v.exp < now) gStates.delete(k);
  }, 60000).unref();

  function userCount() { return db.get('SELECT COUNT(*) AS n FROM users').n; }

  function createUser({ username, displayName, passwordHash, email, googleSub, approved, role }) {
    return db.tx(() => {
      const first = userCount() === 0;
      const now = Date.now();
      const coins = Number(db.getSetting('starting_coins')) || 1000;
      const r = db.run(
        `INSERT INTO users (username, display_name, password_hash, email, google_sub, role, approved, coins, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        username, displayName, passwordHash || null, email || null, googleSub || null,
        first ? 'admin' : (role || 'user'), first ? 1 : (approved ? 1 : 0), coins, now, now
      );
      const id = Number(r.lastInsertRowid);
      if (first) db.audit(id, 'bootstrap_admin', id, { username });
      return db.get('SELECT * FROM users WHERE id = ?', id);
    });
  }
  ctx.createUser = createUser;

  function startSession(req, res, user) {
    const token = sessions.create(user.id);
    S.setSessionCookie(req, res, token);
  }

  function issueTicket(userId) {
    const ticket = S.randomToken(24);
    tickets.set(ticket, { userId, exp: Date.now() + TICKET_TTL, attempts: 0 });
    return ticket;
  }

  router.get('/config', (req, res) => {
    res.json({
      googleEnabled: !!(db.getSetting('google_client_id') && db.getSetting('google_client_secret')),
      registrationEnabled: db.getSetting('registration_enabled') === '1' || userCount() === 0,
      firstUser: userCount() === 0
    });
  });

  router.post('/register', limiter, async (req, res) => {
    const { username, password } = req.body || {};
    const displayName = S.cleanDisplayName(req.body?.displayName || username);
    if (typeof username !== 'string' || !S.USERNAME_RE.test(username)) return res.status(400).json({ error: 'Username must be 3-24 characters: letters, numbers, _ . -' });
    if (!S.validPassword(password)) return res.status(400).json({ error: 'Password must be 8-128 characters' });
    if (!displayName) return res.status(400).json({ error: 'Invalid display name' });
    if (userCount() > 0 && db.getSetting('registration_enabled') !== '1') return res.status(403).json({ error: 'Registration is disabled' });
    if (db.get('SELECT id FROM users WHERE username = ?', username)) return res.status(409).json({ error: 'Username already taken' });
    const hash = await bcrypt.hash(password, 11);
    let user;
    try { user = createUser({ username, displayName, passwordHash: hash }); }
    catch (e) { return res.status(409).json({ error: 'Username already taken' }); }
    db.audit(user.id, 'register', user.id, { username, via: 'password' });
    startSession(req, res, user);
    hub.notifyAdmins();
    res.status(201).json({ user: S.publicUser(user) });
  });

  router.post('/login', limiter, async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 64 || password.length > 128) {
      return res.status(400).json({ error: 'Invalid credentials' });
    }
    const user = db.get('SELECT * FROM users WHERE username = ?', username);
    const ok = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
    if (!user || !user.password_hash || !ok) return res.status(401).json({ error: 'Invalid username or password' });
    if (user.totp_enabled) return res.json({ twofa: true, ticket: issueTicket(user.id) });
    startSession(req, res, user);
    res.json({ user: S.publicUser(user) });
  });

  router.post('/login/2fa', limiter, (req, res) => {
    const { ticket, code } = req.body || {};
    const t = typeof ticket === 'string' ? tickets.get(ticket) : null;
    if (!t || t.exp < Date.now()) return res.status(401).json({ error: 'Login expired, please sign in again' });
    const user = db.get('SELECT * FROM users WHERE id = ?', t.userId);
    if (!user) { tickets.delete(ticket); return res.status(401).json({ error: 'Login expired' }); }
    const step = totp.verify(user.totp_secret, code, user.totp_last_step);
    if (step < 0) {
      t.attempts++;
      if (t.attempts >= 5) tickets.delete(ticket);
      return res.status(401).json({ error: 'Invalid authenticator code' });
    }
    tickets.delete(ticket);
    db.run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, user.id);
    startSession(req, res, user);
    res.json({ user: S.publicUser(user) });
  });

  router.post('/logout', (req, res) => {
    sessions.destroy(req.sessionToken);
    S.clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // ---- Google SSO (OAuth 2.0 authorization code flow + OpenID Connect) ----
  function baseUrl(req) {
    const configured = (db.getSetting('public_base_url') || '').trim().replace(/\/+$/, '');
    return configured || `${req.protocol}://${req.get('host')}`;
  }
  ctx.googleRedirectUri = req => `${baseUrl(req)}/api/auth/google/callback`;

  router.get('/google/start', limiter, (req, res) => {
    const clientId = db.getSetting('google_client_id');
    if (!clientId || !db.getSetting('google_client_secret')) return res.redirect('/login#error=' + encodeURIComponent('Google sign-in is not configured'));
    const state = S.randomToken(24), nonce = S.randomToken(16);
    const link = req.query.mode === 'link' && req.user ? req.user.id : null;
    gStates.set(state, { nonce, link, exp: Date.now() + 10 * 60000 });
    S.appendCookie(res, S.cookieString('g_state', state, { maxAge: 600, secure: req.secure }));
    const params = new URLSearchParams({
      client_id: clientId, redirect_uri: ctx.googleRedirectUri(req), response_type: 'code',
      scope: 'openid email profile', state, nonce, prompt: 'select_account'
    });
    res.redirect((process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth') + '?' + params);
  });

  router.get('/google/callback', limiter, async (req, res) => {
    const fail = msg => res.redirect('/login#error=' + encodeURIComponent(msg));
    const { code, state } = req.query;
    const cookieState = S.parseCookies(req.headers.cookie).g_state;
    S.appendCookie(res, S.cookieString('g_state', '', { maxAge: 0, secure: req.secure }));
    const st = typeof state === 'string' ? gStates.get(state) : null;
    if (!st || state !== cookieState || st.exp < Date.now()) return fail('Google sign-in expired, try again');
    gStates.delete(state);
    if (typeof code !== 'string') return fail('Google sign-in was cancelled');
    const clientId = db.getSetting('google_client_id');
    let claims;
    try {
      const r = await fetch(process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: clientId, client_secret: db.getSetting('google_client_secret'), redirect_uri: ctx.googleRedirectUri(req), grant_type: 'authorization_code' })
      });
      if (!r.ok) return fail('Google rejected the sign-in (check client ID/secret and redirect URI)');
      const tok = await r.json();
      // id_token comes directly from Google's token endpoint over TLS (OIDC Core 3.1.3.7)
      const part = String(tok.id_token || '').split('.')[1];
      claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    } catch (e) { return fail('Google sign-in failed'); }
    const issOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
    if (!issOk || claims.aud !== clientId || !(claims.exp * 1000 > Date.now()) || claims.nonce !== st.nonce || !claims.sub) return fail('Invalid Google token');
    if (claims.email && claims.email_verified === false) return fail('Google email is not verified');
    const sub = String(claims.sub);

    if (st.link) {
      const other = db.get('SELECT id FROM users WHERE google_sub = ?', sub);
      if (other && other.id !== st.link) return res.redirect('/app#profile');
      db.run('UPDATE users SET google_sub = ?, email = COALESCE(email, ?), updated_at = ? WHERE id = ?', sub, claims.email || null, Date.now(), st.link);
      db.audit(st.link, 'google_link', st.link);
      return res.redirect('/app#profile');
    }

    let user = db.get('SELECT * FROM users WHERE google_sub = ?', sub);
    if (!user) {
      if (userCount() > 0 && db.getSetting('registration_enabled') !== '1') return fail('Registration is disabled');
      const base = String(claims.email || claims.name || 'player').split('@')[0].replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 16) || 'player';
      let username = base.length >= 3 ? base : base + 'pool';
      while (db.get('SELECT id FROM users WHERE username = ?', username)) username = `${base.slice(0, 16)}${Math.floor(Math.random() * 9000 + 1000)}`;
      const displayName = S.cleanDisplayName(claims.name || username) || username;
      user = createUser({ username, displayName, email: claims.email, googleSub: sub });
      db.audit(user.id, 'register', user.id, { username, via: 'google' });
      hub.notifyAdmins();
    }
    if (user.totp_enabled) return res.redirect('/login#ticket=' + issueTicket(user.id));
    startSession(req, res, user);
    res.redirect('/app');
  });

  return router;
};
