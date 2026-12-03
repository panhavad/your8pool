'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const totp = require('../totp');
const S = require('../session');
const C = require('../../shared/constants');

module.exports = function meRoutes(ctx) {
  const { db, sessions, hub, requireAuth, requireApproved, limiter } = ctx;
  const router = express.Router();
  const reload = id => db.get('SELECT * FROM users WHERE id = ?', id);

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: S.publicUser(req.user), version: ctx.buildId });
  });

  router.post('/me/name', requireAuth, requireApproved, (req, res) => {
    const name = S.cleanDisplayName(req.body?.displayName);
    if (!name) return res.status(400).json({ error: 'Display name must be 1-24 characters' });
    db.run('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?', name, Date.now(), req.user.id);
    hub.userUpdated(req.user.id);
    res.json({ user: S.publicUser(reload(req.user.id)) });
  });

  router.post('/me/password', requireAuth, requireApproved, limiter, async (req, res) => {
    const { current, next } = req.body || {};
    if (!S.validPassword(next)) return res.status(400).json({ error: 'New password must be 8-128 characters' });
    if (req.user.password_hash) {
      if (typeof current !== 'string' || !(await bcrypt.compare(current, req.user.password_hash))) return res.status(401).json({ error: 'Current password is incorrect' });
    }
    const hash = await bcrypt.hash(next, 11);
    db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, Date.now(), req.user.id);
    // keep current session, revoke others
    db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', req.user.id, S.hashToken(req.sessionToken));
    db.audit(req.user.id, 'password_change', req.user.id);
    res.json({ ok: true });
  });

  router.post('/me/2fa/setup', requireAuth, requireApproved, async (req, res) => {
    if (req.user.totp_enabled) return res.status(400).json({ error: '2FA is already enabled' });
    const secret = totp.generateSecret();
    db.run('UPDATE users SET totp_pending = ? WHERE id = ?', secret, req.user.id);
    const url = totp.otpauthUrl(secret, req.user.username, 'Your8Pool');
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 220 });
    res.json({ secret, otpauth: url, qr });
  });

  router.post('/me/2fa/enable', requireAuth, requireApproved, limiter, (req, res) => {
    const u = req.user;
    if (!u.totp_pending) return res.status(400).json({ error: 'Start 2FA setup first' });
    const step = totp.verify(u.totp_pending, req.body?.code, 0);
    if (step < 0) return res.status(400).json({ error: 'Invalid code, check your authenticator app time' });
    db.run('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled = 1, totp_last_step = ?, updated_at = ? WHERE id = ?', step, Date.now(), u.id);
    db.audit(u.id, '2fa_enable', u.id);
    res.json({ user: S.publicUser(reload(u.id)) });
  });

  router.post('/me/2fa/disable', requireAuth, requireApproved, limiter, (req, res) => {
    const u = req.user;
    if (!u.totp_enabled) return res.status(400).json({ error: '2FA is not enabled' });
    const step = totp.verify(u.totp_secret, req.body?.code, u.totp_last_step);
    if (step < 0) return res.status(400).json({ error: 'Invalid code' });
    db.run('UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_last_step = 0, updated_at = ? WHERE id = ?', Date.now(), u.id);
    db.audit(u.id, '2fa_disable', u.id);
    res.json({ user: S.publicUser(reload(u.id)) });
  });

  router.post('/me/google/unlink', requireAuth, requireApproved, (req, res) => {
    if (!req.user.password_hash) return res.status(400).json({ error: 'Set a password before unlinking Google' });
    db.run('UPDATE users SET google_sub = NULL, updated_at = ? WHERE id = ?', Date.now(), req.user.id);
    res.json({ user: S.publicUser(reload(req.user.id)) });
  });

  // ---------------- game economy ----------------
  router.get('/game/meta', requireAuth, (req, res) => {
    res.json({ tables: C.TABLES, cues: C.CUES, coop: C.COOP, turnSeconds: C.TURN_SECONDS, daily: C.DAILY, dailyWheel: C.DAILY_WHEEL });
  });

  router.post('/game/daily', requireAuth, requireApproved, (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    if (req.user.last_daily === today) return res.status(400).json({ error: 'Daily reward already collected today' });
    const segment = require('node:crypto').randomInt(C.DAILY_WHEEL.length);
    const amount = C.DAILY_WHEEL[segment];
    const r = db.run('UPDATE users SET coins = coins + ?, last_daily = ?, updated_at = ? WHERE id = ? AND (last_daily IS NULL OR last_daily != ?)', amount, today, Date.now(), req.user.id, today);
    if (!r.changes) return res.status(400).json({ error: 'Daily reward already collected today' });
    hub.userUpdated(req.user.id);
    res.json({ amount, segment, user: S.publicUser(reload(req.user.id)) });
  });

  router.post('/game/shop/buy', requireAuth, requireApproved, (req, res) => {
    const cue = C.CUES.find(c => c.id === req.body?.cueId);
    if (!cue) return res.status(400).json({ error: 'Unknown cue' });
    const result = db.tx(() => {
      const u = reload(req.user.id);
      const owned = JSON.parse(u.cues || '[]');
      if (owned.includes(cue.id)) return { error: 'You already own this cue' };
      if (u.coins < cue.price) return { error: 'Not enough coins' };
      owned.push(cue.id);
      db.run('UPDATE users SET coins = coins - ?, cues = ?, equipped_cue = ?, updated_at = ? WHERE id = ?', cue.price, JSON.stringify(owned), cue.id, Date.now(), u.id);
      return { ok: true };
    });
    if (result.error) return res.status(400).json(result);
    hub.userUpdated(req.user.id);
    res.json({ user: S.publicUser(reload(req.user.id)) });
  });

  router.post('/game/shop/equip', requireAuth, requireApproved, (req, res) => {
    const id = req.body?.cueId;
    const owned = JSON.parse(req.user.cues || '[]');
    if (typeof id !== 'string' || !owned.includes(id)) return res.status(400).json({ error: 'You do not own this cue' });
    db.run('UPDATE users SET equipped_cue = ?, updated_at = ? WHERE id = ?', id, Date.now(), req.user.id);
    hub.userUpdated(req.user.id);
    res.json({ user: S.publicUser(reload(req.user.id)) });
  });

  router.get('/game/leaderboard', requireAuth, (req, res) => {
    const rows = db.all('SELECT id, display_name, xp, wins, losses, coop_wins, coins FROM users WHERE approved = 1 ORDER BY wins DESC, xp DESC, id ASC LIMIT 25');
    res.json({ players: rows.map(r => ({ id: r.id, displayName: r.display_name, level: C.levelFromXp(r.xp), wins: r.wins, losses: r.losses, coopWins: r.coop_wins, coins: r.coins })) });
  });

  router.get('/game/history', requireAuth, (req, res) => {
    const rows = db.all(`SELECT m.*, u1.display_name AS n1, u2.display_name AS n2 FROM matches m
      LEFT JOIN users u1 ON u1.id = m.p1 LEFT JOIN users u2 ON u2.id = m.p2
      WHERE (m.p1 = ? OR m.p2 = ?) AND m.status != 'live' ORDER BY m.created_at DESC LIMIT 20`, req.user.id, req.user.id);
    res.json({ matches: rows.map(m => ({ id: m.id, mode: m.mode, tableId: m.table_id, fee: m.fee, p1: m.n1 || (m.p1 == null ? m.bot_name : null), p2: m.n2 || (m.p2 == null ? m.bot_name : null), winner: m.winner, won: m.mode === 'coop' ? m.status === 'success' : m.winner === req.user.id, status: m.status, reason: m.reason, shots: m.shots, at: m.created_at })) });
  });

  return router;
};
