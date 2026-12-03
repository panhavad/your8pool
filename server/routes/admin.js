'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const S = require('../session');
const C = require('../../shared/constants');

module.exports = function adminRoutes(ctx) {
  const { db, sessions, hub, requireAuth, requireAdmin } = ctx;
  const router = express.Router();
  router.use(requireAuth, requireAdmin);

  const getUser = id => db.get('SELECT * FROM users WHERE id = ?', id);
  const adminCount = () => db.get("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").n;
  const idParam = req => S.int(req.params.id, 1, Number.MAX_SAFE_INTEGER);

  function adminView(u) {
    return { ...S.publicUser(u), online: hub.isOnline(u.id), inMatch: hub.userMatchId(u.id) };
  }

  router.get('/stats', (req, res) => {
    res.json({
      users: db.get('SELECT COUNT(*) AS n FROM users').n,
      pending: db.get('SELECT COUNT(*) AS n FROM users WHERE approved = 0').n,
      matchesPlayed: db.get("SELECT COUNT(*) AS n FROM matches WHERE status != 'live'").n,
      liveMatches: hub.listMatches().length,
      online: hub.onlineCount(),
      version: ctx.buildId
    });
  });

  router.get('/users', (req, res) => {
    res.json({ users: db.all('SELECT * FROM users ORDER BY approved ASC, id ASC').map(adminView) });
  });

  router.post('/users', async (req, res) => {
    const { username, password } = req.body || {};
    const displayName = S.cleanDisplayName(req.body?.displayName || username);
    if (typeof username !== 'string' || !S.USERNAME_RE.test(username)) return res.status(400).json({ error: 'Username must be 3-24 characters: letters, numbers, _ . -' });
    if (!S.validPassword(password)) return res.status(400).json({ error: 'Password must be 8-128 characters' });
    if (!displayName) return res.status(400).json({ error: 'Invalid display name' });
    if (db.get('SELECT id FROM users WHERE username = ?', username)) return res.status(409).json({ error: 'Username already taken' });
    const role = req.body?.role === 'admin' ? 'admin' : 'user';
    const hash = await bcrypt.hash(password, 11);
    const user = ctx.createUser({ username, displayName, passwordHash: hash, approved: req.body?.approved !== false, role });
    db.audit(req.user.id, 'admin_create_user', user.id, { username, role });
    res.status(201).json({ user: adminView(user) });
  });

  router.patch('/users/:id', (req, res) => {
    const id = idParam(req);
    const u = id && getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    const b = req.body || {};
    const sets = {};
    if (b.displayName !== undefined) { const n = S.cleanDisplayName(b.displayName); if (!n) return res.status(400).json({ error: 'Invalid display name' }); sets.display_name = n; }
    if (b.username !== undefined) {
      if (typeof b.username !== 'string' || !S.USERNAME_RE.test(b.username)) return res.status(400).json({ error: 'Invalid username' });
      const other = db.get('SELECT id FROM users WHERE username = ? AND id != ?', b.username, id);
      if (other) return res.status(409).json({ error: 'Username already taken' });
      sets.username = b.username;
    }
    const intField = (key, col, max) => {
      if (b[key] === undefined) return true;
      const v = S.int(b[key], 0, max);
      if (v === null) return false;
      sets[col] = v; return true;
    };
    if (!intField('coins', 'coins', 1e12)) return res.status(400).json({ error: 'Coins must be 0 or more' });
    if (!intField('xp', 'xp', 1e9)) return res.status(400).json({ error: 'Invalid XP' });
    if (!intField('wins', 'wins', 1e9) || !intField('losses', 'losses', 1e9) || !intField('coopWins', 'coop_wins', 1e9)) return res.status(400).json({ error: 'Invalid stats' });
    if (b.level !== undefined) {
      const lvl = S.int(b.level, 1, 999);
      if (lvl === null) return res.status(400).json({ error: 'Level must be 1-999' });
      if (lvl !== C.levelFromXp(sets.xp ?? u.xp)) sets.xp = C.xpForLevel(lvl);
    }
    if (b.role !== undefined) {
      if (b.role !== 'admin' && b.role !== 'user') return res.status(400).json({ error: 'Invalid role' });
      if (u.role === 'admin' && b.role === 'user' && adminCount() <= 1) return res.status(400).json({ error: 'Cannot demote the last admin' });
      sets.role = b.role;
    }
    if (b.approved !== undefined) {
      if (id === req.user.id && !b.approved) return res.status(400).json({ error: 'You cannot unapprove yourself' });
      sets.approved = b.approved ? 1 : 0;
    }
    if (b.cues !== undefined) {
      if (!Array.isArray(b.cues)) return res.status(400).json({ error: 'Invalid cues' });
      const valid = [...new Set(['standard', ...b.cues.filter(c => C.CUES.some(x => x.id === c))])];
      sets.cues = JSON.stringify(valid);
      if (!valid.includes(u.equipped_cue)) sets.equipped_cue = 'standard';
    }
    if (b.equippedCue !== undefined) {
      const owned = sets.cues ? JSON.parse(sets.cues) : JSON.parse(u.cues || '[]');
      if (!owned.includes(b.equippedCue)) return res.status(400).json({ error: 'User does not own that cue' });
      sets.equipped_cue = b.equippedCue;
    }
    const cols = Object.keys(sets);
    if (!cols.length) return res.status(400).json({ error: 'Nothing to update' });
    sets.updated_at = Date.now();
    const allCols = Object.keys(sets);
    db.run(`UPDATE users SET ${allCols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, ...allCols.map(c => sets[c]), id);
    db.audit(req.user.id, 'admin_update_user', id, Object.fromEntries(cols.map(c => [c, sets[c]])));
    hub.userUpdated(id);
    res.json({ user: adminView(getUser(id)) });
  });

  router.delete('/users/:id', (req, res) => {
    const id = idParam(req);
    const u = id && getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    if (id === req.user.id) return res.status(400).json({ error: 'You cannot remove your own account' });
    if (u.role === 'admin' && adminCount() <= 1) return res.status(400).json({ error: 'Cannot remove the last admin' });
    hub.userRemoved(id);
    db.run('DELETE FROM users WHERE id = ?', id);
    db.audit(req.user.id, 'admin_delete_user', id, { username: u.username });
    res.json({ ok: true });
  });

  router.post('/users/:id/reset-password', async (req, res) => {
    const id = idParam(req);
    const u = id && getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    let password = req.body?.password;
    if (password === undefined || password === null || password === '') password = crypto.randomBytes(9).toString('base64url');
    if (!S.validPassword(password)) return res.status(400).json({ error: 'Password must be 8-128 characters' });
    const hash = await bcrypt.hash(password, 11);
    db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, Date.now(), id);
    if (id !== req.user.id) { sessions.destroyAllForUser(id); hub.userRemoved(id, 'Your password was reset by an administrator'); }
    db.audit(req.user.id, 'admin_reset_password', id);
    res.json({ password, username: u.username });
  });

  router.post('/users/:id/reset-2fa', (req, res) => {
    const id = idParam(req);
    const u = id && getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    db.run('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled = 0, totp_last_step = 0, updated_at = ? WHERE id = ?', Date.now(), id);
    db.audit(req.user.id, 'admin_reset_2fa', id);
    res.json({ user: adminView(getUser(id)) });
  });

  router.post('/users/:id/logout', (req, res) => {
    const id = idParam(req);
    if (!id || !getUser(id)) return res.status(404).json({ error: 'User not found' });
    if (id === req.user.id) return res.status(400).json({ error: 'Use the normal logout for yourself' });
    sessions.destroyAllForUser(id);
    hub.userRemoved(id, 'You were signed out by an administrator');
    db.audit(req.user.id, 'admin_logout_user', id);
    res.json({ ok: true });
  });

  function settingsView(req) {
    return {
      googleClientId: db.getSetting('google_client_id'),
      googleClientSecretSet: !!db.getSetting('google_client_secret'),
      publicBaseUrl: db.getSetting('public_base_url'),
      landingEnabled: db.getSetting('landing_enabled') === '1',
      registrationEnabled: db.getSetting('registration_enabled') === '1',
      startingCoins: Number(db.getSetting('starting_coins')) || 0,
      botsEnabled: db.getSetting('bots_enabled') === '1',
      botWaitSeconds: Number(db.getSetting('bot_wait_seconds')) || 8,
      googleRedirectUri: ctx.googleRedirectUri(req)
    };
  }

  router.get('/settings', (req, res) => res.json({ settings: settingsView(req) }));

  router.put('/settings', (req, res) => {
    const b = req.body || {};
    const changes = [];
    if (b.googleClientId !== undefined) {
      if (typeof b.googleClientId !== 'string' || b.googleClientId.length > 256 || /\s/.test(b.googleClientId.trim())) return res.status(400).json({ error: 'Invalid Google client ID' });
      db.setSetting('google_client_id', b.googleClientId.trim()); changes.push('google_client_id');
    }
    if (b.googleClientSecret !== undefined && b.googleClientSecret !== null && b.googleClientSecret !== '') {
      if (typeof b.googleClientSecret !== 'string' || b.googleClientSecret.length > 256) return res.status(400).json({ error: 'Invalid Google client secret' });
      db.setSetting('google_client_secret', b.googleClientSecret.trim()); changes.push('google_client_secret');
    }
    if (b.clearGoogleSecret === true) { db.setSetting('google_client_secret', ''); changes.push('google_client_secret_cleared'); }
    if (b.publicBaseUrl !== undefined) {
      const v = String(b.publicBaseUrl || '').trim();
      if (v && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(v)) return res.status(400).json({ error: 'Public URL must start with http:// or https://' });
      db.setSetting('public_base_url', v.replace(/\/+$/, '')); changes.push('public_base_url');
    }
    if (b.landingEnabled !== undefined) { db.setSetting('landing_enabled', b.landingEnabled ? '1' : '0'); changes.push('landing_enabled'); }
    if (b.registrationEnabled !== undefined) { db.setSetting('registration_enabled', b.registrationEnabled ? '1' : '0'); changes.push('registration_enabled'); }
    if (b.startingCoins !== undefined) {
      const v = S.int(b.startingCoins, 0, 1e9);
      if (v === null) return res.status(400).json({ error: 'Invalid starting coins' });
      db.setSetting('starting_coins', v); changes.push('starting_coins');
    }
    if (b.botsEnabled !== undefined) { db.setSetting('bots_enabled', b.botsEnabled ? '1' : '0'); changes.push('bots_enabled'); }
    if (b.botWaitSeconds !== undefined) {
      const v = S.int(b.botWaitSeconds, 1, 300);
      if (v === null) return res.status(400).json({ error: 'Bot wait must be 1-300 seconds' });
      db.setSetting('bot_wait_seconds', v); changes.push('bot_wait_seconds');
    }
    db.audit(req.user.id, 'admin_settings', null, { changes });
    res.json({ settings: settingsView(req) });
  });

  router.get('/matches', (req, res) => res.json({ matches: hub.listMatches() }));

  router.post('/matches/:id/end', (req, res) => {
    const ok = hub.adminEndMatch(String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Match not found' });
    db.audit(req.user.id, 'admin_end_match', req.params.id);
    res.json({ ok: true });
  });

  router.get('/audit', (req, res) => {
    const rows = db.all(`SELECT a.*, u.username AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 100`);
    res.json({ entries: rows.map(r => ({ id: r.id, at: r.at, actor: r.actor, action: r.action, target: r.target, detail: r.detail })) });
  });

  return router;
};
