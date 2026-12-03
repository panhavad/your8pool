'use strict';
const crypto = require('node:crypto');
const C = require('../shared/constants');

const SESSION_DAYS = 30;
const COOKIE = 'sid';

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k || out[k] !== undefined) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const randomToken = (n = 32) => crypto.randomBytes(n).toString('base64url');

function cookieString(name, value, { maxAge, secure, httpOnly = true, sameSite = 'Lax' } = {}) {
  let s = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=${sameSite}`;
  if (httpOnly) s += '; HttpOnly';
  if (secure) s += '; Secure';
  if (maxAge != null) s += `; Max-Age=${Math.floor(maxAge)}`;
  return s;
}

function appendCookie(res, str) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, str) : [str]);
}

function createSessionStore(db) {
  return {
    create(userId) {
      const token = randomToken();
      const now = Date.now();
      db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', hashToken(token), userId, now, now + SESSION_DAYS * 86400000);
      return token;
    },
    lookup(token) {
      if (!token || typeof token !== 'string' || token.length > 128) return null;
      const row = db.get('SELECT s.user_id, s.expires_at FROM sessions s WHERE s.token_hash = ?', hashToken(token));
      if (!row) return null;
      if (row.expires_at < Date.now()) { db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token)); return null; }
      return db.get('SELECT * FROM users WHERE id = ?', row.user_id) || null;
    },
    destroy(token) { if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token)); },
    destroyAllForUser(userId) { db.run('DELETE FROM sessions WHERE user_id = ?', userId); },
    purgeExpired() { db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now()); }
  };
}

function setSessionCookie(req, res, token) {
  appendCookie(res, cookieString(COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure: req.secure }));
}
function clearSessionCookie(req, res) {
  appendCookie(res, cookieString(COOKIE, '', { maxAge: 0, secure: req.secure }));
}

function publicUser(u) {
  if (!u) return null;
  let cues = [];
  try { cues = JSON.parse(u.cues || '[]'); } catch { cues = ['standard']; }
  return {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    email: u.email || null,
    role: u.role,
    isAdmin: u.role === 'admin',
    approved: !!u.approved,
    coins: u.coins,
    xp: u.xp,
    level: C.levelFromXp(u.xp),
    wins: u.wins,
    losses: u.losses,
    coopWins: u.coop_wins,
    cues,
    equippedCue: u.equipped_cue,
    totpEnabled: !!u.totp_enabled,
    hasPassword: !!u.password_hash,
    googleLinked: !!u.google_sub,
    lastDaily: u.last_daily || null,
    createdAt: u.created_at
  };
}

// --- validation helpers ---
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,24}$/;
function cleanDisplayName(v) {
  if (typeof v !== 'string') return null;
  // strip control chars and angle brackets; collapse whitespace
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length < 1 || s.length > 24) return null;
  return s;
}
function validPassword(p) { return typeof p === 'string' && p.length >= 8 && p.length <= 128; }
function int(v, min, max) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return null;
  const r = Math.trunc(n);
  if (r < min || r > max) return null;
  return r;
}

module.exports = {
  COOKIE, parseCookies, hashToken, randomToken, cookieString, appendCookie,
  createSessionStore, setSessionCookie, clearSessionCookie, publicUser,
  USERNAME_RE, cleanDisplayName, validPassword, int
};
