'use strict';
const crypto = require('node:crypto');
const P = require('../shared/physics');
const Rules = require('../shared/rules');
const C = require('../shared/constants');
const S = require('./session');
const Bot = require('./bot');

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

module.exports = function realtime(ctx, io) {
  const { db, sessions, hub } = ctx;
  const userSockets = new Map(); // userId -> Set<socket>
  const queues = new Map(); // key -> [userId]
  const userQueue = new Map(); // userId -> queue key | 'room:CODE'
  const rooms = new Map(); // code -> room
  const matches = new Map(); // matchId -> match
  const userMatch = new Map(); // userId -> matchId
  const queueToken = new Map(); // userId -> token of the current queue entry (bot fallback timer)
  const timers = new Set();
  let botSeq = 0;

  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, Math.max(0, ms)); timers.add(t); return t; };
  const cancel = t => { if (t) { clearTimeout(t); timers.delete(t); } };
  const getUser = id => db.get('SELECT * FROM users WHERE id = ?', id);
  const emitUser = (id, ev, data) => io.to('u:' + id).emit(ev, data);

  // ---------- startup recovery: refund matches interrupted by a restart ----------
  for (const m of db.all("SELECT * FROM matches WHERE status = 'live'")) {
    db.tx(() => {
      if (m.fee > 0) for (const pid of [m.p1, m.p2]) if (pid) db.run('UPDATE users SET coins = coins + ? WHERE id = ?', m.fee, pid);
      db.run("UPDATE matches SET status = 'aborted', reason = 'Server restarted (refunded)', ended_at = ? WHERE id = ?", Date.now(), m.id);
    });
  }

  // ---------- handshake auth ----------
  io.use((socket, next) => {
    const req = socket.request;
    const origin = req.headers.origin;
    if (origin) {
      let oh = '';
      try { oh = new URL(origin).host; } catch { /* invalid */ }
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      if (!oh || oh !== host) return next(new Error('forbidden origin'));
    }
    const token = S.parseCookies(req.headers.cookie)[S.COOKIE];
    const user = sessions.lookup(token);
    if (!user) return next(new Error('unauthorized'));
    socket.data.userId = user.id;
    socket.data.token = token;
    next();
  });

  function freshUser(socket) {
    const u = getUser(socket.data.userId);
    if (!u) { socket.emit('kicked', { message: 'Account removed' }); socket.disconnect(true); return null; }
    // session may have been revoked
    if (!sessions.lookup(socket.data.token)) { socket.emit('kicked', { message: 'Session expired' }); socket.disconnect(true); return null; }
    return u;
  }

  function rateOk(socket, key, perSec) {
    const now = Date.now();
    const b = socket.data.rate || (socket.data.rate = {});
    const e = b[key] || (b[key] = { t: now, n: 0 });
    if (now - e.t > 1000) { e.t = now; e.n = 0; }
    e.n++;
    return e.n <= perSec;
  }

  io.on('connection', socket => {
    const uid = socket.data.userId;
    const user = getUser(uid);
    if (!user) return socket.disconnect(true);
    socket.join('u:' + uid);
    if (user.role === 'admin') socket.join('admins');
    if (!userSockets.has(uid)) userSockets.set(uid, new Set());
    userSockets.get(uid).add(socket);
    socket.emit('hello', { version: ctx.buildId, user: S.publicUser(user), serverNow: Date.now() });
    socket.emit('lobby:stats', { online: userSockets.size + botsLive(), playing: userMatch.size + botsLive(), searching: userQueue.size });
    const mid = userMatch.get(uid);
    if (mid && matches.has(mid)) rejoinMatch(socket, matches.get(mid));

    const on = (ev, handler, perSec = 10) => {
      socket.on(ev, (data, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!rateOk(socket, ev, perSec)) return reply({ error: 'Slow down' });
        const u = freshUser(socket);
        if (!u) return;
        if (!u.approved) return reply({ error: 'Your account is waiting for admin approval' });
        try { handler(u, data && typeof data === 'object' ? data : {}, reply); }
        catch (e) { console.error('socket handler error', ev, e); reply({ error: 'Server error' }); }
      });
    };

    on('queue:join', (u, d, reply) => reply(joinQueue(u, d)));
    on('queue:leave', (u, d, reply) => { leaveQueue(u.id); reply({ ok: true }); });
    on('room:create', (u, d, reply) => reply(createRoom(u, d)));
    on('room:join', (u, d, reply) => reply(joinRoom(u, d)));
    on('match:shot', (u, d, reply) => reply(handleShot(u, d)), 4);
    on('match:aim', (u, d) => handleAim(u, d), 40);
    on('match:chat', (u, d, reply) => reply(handleChat(u, d)), 2);
    on('match:resign', (u, d, reply) => reply(handleResign(u)), 2);
    on('match:sync', (u, d, reply) => { const m = matches.get(userMatch.get(u.id)); reply(m ? { match: matchView(m) } : { match: null }); }, 5);

    socket.on('disconnect', () => {
      const set = userSockets.get(uid);
      if (set) { set.delete(socket); if (!set.size) userSockets.delete(uid); }
      if (!userSockets.has(uid)) {
        leaveQueue(uid);
        const m = matches.get(userMatch.get(uid));
        if (m && !m.over) playerDisconnected(m, uid);
      }
    });
  });

  // ---------- queues & rooms ----------
  function busy(uid) { return userMatch.has(uid) ? 'You are already in a match' : userQueue.has(uid) ? 'You are already searching for a match' : null; }

  function checkEntry(u, mode, tableId) {
    if (mode === 'coop') return null;
    const table = C.getTable(tableId);
    if (!table) return 'Unknown table';
    if (C.levelFromXp(u.xp) < table.minLevel) return `Requires level ${table.minLevel}`;
    if (u.coins < table.fee) return 'Not enough coins for this table';
    return null;
  }

  function joinQueue(u, d) {
    const mode = d.mode === 'coop' ? 'coop' : 'pvp';
    const tableId = mode === 'coop' ? null : ((C.getTable(String(d.tableId || '')) || {}).id || String(d.tableId || ''));
    const err = busy(u.id) || checkEntry(u, mode, tableId);
    if (err) return { error: err };
    const key = mode === 'coop' ? 'coop' : 'pvp:' + tableId;
    const q = queues.get(key) || [];
    queues.set(key, q);
    while (q.length) {
      const other = q.shift();
      userQueue.delete(other);
      if (other === u.id || !userSockets.has(other) || userMatch.has(other)) continue;
      const r = startMatch(mode, tableId, [other, u.id]);
      if (r.ok) return { ok: true, matched: true };
      if (r.failed === u.id || !r.failed) { q.unshift(other); userQueue.set(other, key); return { error: r.error }; }
      // the waiting player can no longer enter; drop them and keep looking
      emitUser(other, 'queue:cancelled', { message: r.error });
    }
    q.push(u.id);
    userQueue.set(u.id, key);
    scheduleBotFallback(u.id, key, mode, tableId);
    return { ok: true, queued: true };
  }

  // ---------- computer opponents ----------
  const botsLive = () => { let n = 0; for (const m of matches.values()) if (!m.over) n += Object.keys(m.bots).length; return n; };

  /** Nobody paired with this player within the configured wait: seat a computer player with a real-sounding name. */
  function scheduleBotFallback(uid, key, mode, tableId) {
    if (db.getSetting('bots_enabled') !== '1') return;
    const token = {};
    queueToken.set(uid, token);
    const wait = Math.max(1, Number(db.getSetting('bot_wait_seconds')) || 8) * 1000;
    later(() => {
      if (queueToken.get(uid) !== token || userQueue.get(uid) !== key || userMatch.has(uid) || !userSockets.has(uid)) return;
      if (db.getSetting('bots_enabled') !== '1') return;
      const u = getUser(uid);
      if (!u) return;
      leaveQueue(uid);
      const r = startMatch(mode, tableId, [uid, makeBot(u, mode, tableId)]);
      if (r.error) emitUser(uid, 'queue:cancelled', { message: r.error });
    }, wait + crypto.randomInt(0, 2500));
  }

  function makeBot(u, mode, tableId) {
    const table = mode === 'pvp' ? C.getTable(tableId) : null;
    const level = Math.max(table ? table.minLevel : 1, C.levelFromXp(u.xp) + crypto.randomInt(-1, 3), 1);
    const taken = new Set([u.display_name.toLowerCase()]);
    for (const m of matches.values()) for (const p of m.players) taken.add(p.name.toLowerCase());
    return { bot: true, id: -(++botSeq), name: Bot.pickName(taken), level, cue: Bot.cueFor(level), skill: Bot.skillFor(level) };
  }

  function botChat(m, p, text, delay) {
    later(() => { if (matches.get(m.id) === m) io.to('m:' + m.id).emit('match:chat', { userId: p.id, name: p.name, text, at: Date.now() }); }, delay);
  }

  /** Plays the bot's turn: think, swing the cue into line (relayed like a human's aim), then shoot. */
  function scheduleBot(m) {
    if (m.over) return;
    const idx = m.state.turn;
    const p = m.players[idx];
    const bot = p && m.bots[p.id];
    if (!bot) return;
    const token = {};
    m.botTurn = token;
    const alive = () => !m.over && m.botTurn === token && m.state.turn === idx && matches.get(m.id) === m;
    const think = 900 + crypto.randomInt(0, 1600) + (m.state.ballInHand ? 700 : 0);
    const startAt = Math.max(Date.now(), m.busyUntil, m.botNotBefore || 0) + think;
    later(() => {
      if (!alive()) return;
      const shot = Bot.plan(m.state, idx, p.cue, bot.skill);
      const cueBall = m.state.balls.find(b => b.id === 0);
      const from = m.lastBotAngle != null ? m.lastBotAngle : Math.atan2(250 - cueBall.y, 500 - cueBall.x);
      let diff = shot.angle - from;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      const steps = 12, base = { cueX: shot.cueX, cueY: shot.cueY, pocket: shot.calledPocket != null ? shot.calledPocket : -1, spinX: 0, spinY: shot.spinY || 0 };
      const frame = i => {
        if (!alive()) return;
        if (i <= steps) {
          const t = i / steps, e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
          const wobble = i < steps ? Math.sin(i * 1.7) * 0.012 * (1 - t) : 0;
          io.to('m:' + m.id).emit('match:aim', { ...base, angle: from + diff * e + wobble, power: 0 });
          later(() => frame(i + 1), 90);
        } else if (i <= steps + 6) {
          io.to('m:' + m.id).emit('match:aim', { ...base, angle: shot.angle, power: shot.power * (i - steps) / 6 });
          later(() => frame(i + 1), i === steps + 6 ? 260 : 85);
        } else {
          m.lastBotAngle = shot.angle;
          const r = executeShot(m, idx, shot);
          if (r.error) executeShot(m, idx, { angle: shot.angle, power: 0.4, cueX: P.HEAD.x, cueY: P.HEAD.y, calledPocket: 0 });
        }
      };
      frame(0);
    }, startAt - Date.now());
  }

  function leaveQueue(uid) {
    const key = userQueue.get(uid);
    if (!key) return;
    userQueue.delete(uid);
    queueToken.delete(uid);
    if (key.startsWith('room:')) rooms.delete(key.slice(5));
    else { const q = queues.get(key); if (q) { const i = q.indexOf(uid); if (i >= 0) q.splice(i, 1); } }
  }

  function createRoom(u, d) {
    const mode = d.mode === 'coop' ? 'coop' : 'pvp';
    const tableId = mode === 'coop' ? null : ((C.getTable(String(d.tableId || 'phnom_penh')) || {}).id || String(d.tableId));
    const err = busy(u.id) || checkEntry(u, mode, tableId);
    if (err) return { error: err };
    let code;
    do { code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join(''); } while (rooms.has(code));
    const room = { code, host: u.id, mode, tableId, expires: Date.now() + 15 * 60000 };
    rooms.set(code, room);
    userQueue.set(u.id, 'room:' + code);
    later(() => { if (rooms.get(code) === room) { rooms.delete(code); userQueue.delete(u.id); emitUser(u.id, 'room:expired', { code }); } }, 15 * 60000);
    return { ok: true, code, mode, tableId };
  }

  function joinRoom(u, d) {
    const code = String(d.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room || room.expires < Date.now()) return { error: 'Room not found or expired' };
    if (room.host === u.id) return { error: 'This is your own room - share the code with a friend' };
    const err = busy(u.id) || checkEntry(u, room.mode, room.tableId);
    if (err) return { error: err };
    rooms.delete(code);
    userQueue.delete(room.host);
    if (!userSockets.has(room.host)) return { error: 'Host is offline' };
    const r = startMatch(room.mode, room.tableId, [room.host, u.id]);
    return r.error ? { error: r.error } : { ok: true };
  }

  // ---------- matches ----------
  function playerInfo(u) {
    const cue = C.getCue(u.equipped_cue);
    return { id: u.id, name: u.display_name, level: C.levelFromXp(u.xp), cue, turnSeconds: C.turnSecondsFor(cue), connected: true };
  }

  function startMatch(mode, tableId, uids) {
    const table = mode === 'pvp' ? C.getTable(tableId) : null;
    const fee = table ? table.fee : 0;
    const users = uids.map(x => typeof x === 'object' ? x : getUser(x));
    for (const u of users) {
      if (u && u.bot) continue;
      if (!u || !u.approved) return { error: 'Opponent unavailable', failed: u?.id };
      const e = checkEntry(u, mode, tableId);
      if (e) { emitUser(u.id, 'toast', { message: e }); return { error: e, failed: u.id }; }
    }
    const id = crypto.randomUUID();
    if (crypto.randomInt(2)) users.reverse();
    const botUser = users.find(u => u.bot);
    try {
      db.tx(() => {
        for (const u of users) {
          if (fee > 0 && !u.bot) {
            const r = db.run('UPDATE users SET coins = coins - ? WHERE id = ? AND coins >= ?', fee, u.id, fee);
            if (!r.changes) throw new Error('coins');
          }
        }
        db.run("INSERT INTO matches (id, mode, table_id, fee, p1, p2, status, created_at, bot_name) VALUES (?, ?, ?, ?, ?, ?, 'live', ?, ?)", id, mode, tableId, fee,
          users[0].bot ? null : users[0].id, users[1].bot ? null : users[1].id, Date.now(), botUser ? botUser.name : null);
      });
    } catch { return { error: 'Not enough coins' }; }
    const m = {
      id, mode, tableId, fee, pot: fee * 2,
      players: users.map(u => u.bot ? { id: u.id, name: u.name, level: u.level, cue: u.cue, turnSeconds: C.turnSecondsFor(u.cue), connected: true } : playerInfo(u)),
      bots: {},
      state: Rules.newGame(mode, crypto.randomInt(1, 2 ** 31)),
      busyUntil: 0, turnDeadline: 0, turnTimer: null, dcTimers: {}, over: false, createdAt: Date.now()
    };
    matches.set(id, m);
    for (const u of users) {
      if (u.bot) { m.bots[u.id] = { skill: u.skill }; continue; }
      userMatch.set(u.id, id);
      for (const s of userSockets.get(u.id) || []) s.join('m:' + id);
      hub.userUpdated(u.id);
    }
    startTurnTimer(m, Date.now() + 1500);
    io.to('m:' + id).emit('match:start', { match: matchView(m) });
    if (botUser) {
      m.botNotBefore = Date.now() + 3200; // let the VS intro finish first
      if (crypto.randomInt(10) < 6) botChat(m, botUser, ['Good luck!', 'Hi, good luck', 'Have fun!'][crypto.randomInt(3)], 2500 + crypto.randomInt(0, 2000));
      scheduleBot(m);
    }
    return { ok: true };
  }

  function matchView(m) {
    return {
      id: m.id, mode: m.mode, tableId: m.tableId, fee: m.fee, pot: m.pot,
      players: m.players, state: m.state, turnDeadline: m.turnDeadline, busyUntil: m.busyUntil,
      serverNow: Date.now(), over: m.over, turnSeconds: C.TURN_SECONDS
    };
  }

  function rejoinMatch(socket, m) {
    socket.join('m:' + m.id);
    const p = m.players.find(x => x.id === socket.data.userId);
    if (p && !p.connected) {
      p.connected = true;
      cancel(m.dcTimers[p.id]); delete m.dcTimers[p.id];
      socket.to('m:' + m.id).emit('match:presence', { userId: p.id, connected: true });
    }
    socket.emit('match:start', { match: matchView(m), rejoined: true });
  }

  function playerDisconnected(m, uid) {
    const p = m.players.find(x => x.id === uid);
    if (!p) return;
    p.connected = false;
    io.to('m:' + m.id).emit('match:presence', { userId: uid, connected: false, graceSeconds: C.RECONNECT_SECONDS });
    m.dcTimers[uid] = later(() => {
      if (m.over || p.connected) return;
      const idx = m.players.indexOf(p);
      if (m.mode === 'pvp') finishMatch(m, { winner: 1 - idx, reason: `${p.name} disconnected` });
      else finishMatch(m, { success: false, reason: `${p.name} disconnected` });
    }, C.RECONNECT_SECONDS * 1000);
  }

  function startTurnTimer(m, startAt) {
    cancel(m.turnTimer);
    const shooter = m.players[m.state.turn];
    m.turnDeadline = startAt + C.turnSecondsFor(shooter && shooter.cue) * 1000;
    m.turnTimer = later(() => onTimeout(m), m.turnDeadline - Date.now());
  }

  function onTimeout(m) {
    if (m.over) return;
    m.state = Rules.applyTimeout(m.state);
    if (m.state.over) return finishMatch(m, { success: false, reason: m.state.reason });
    startTurnTimer(m, Date.now());
    io.to('m:' + m.id).emit('match:timeout', { state: m.state, turnDeadline: m.turnDeadline, serverNow: Date.now() });
    scheduleBot(m);
  }

  const finite = v => typeof v === 'number' && Number.isFinite(v);

  function handleShot(u, d) {
    const m = matches.get(userMatch.get(u.id));
    if (!m || m.over) return { error: 'No active match' };
    return executeShot(m, m.players.findIndex(p => p.id === u.id), d);
  }

  function executeShot(m, idx, d) {
    if (m.over) return { error: 'No active match' };
    if (m.state.turn !== idx) return { error: 'Not your turn' };
    if (Date.now() < m.busyUntil) return { error: 'Balls are still moving' };
    if (!finite(d.angle) || !finite(d.power) || d.power < 0.01 || d.power > 1) return { error: 'Invalid shot' };
    const spinX = finite(d.spinX) ? d.spinX : 0, spinY = finite(d.spinY) ? d.spinY : 0;
    const shot = { angle: d.angle, power: d.power, spinX, spinY };
    const st = m.state;
    if (st.ballInHand) {
      const cue = st.balls.find(b => b.id === 0);
      const cx = finite(d.cueX) ? d.cueX : cue.x, cy = finite(d.cueY) ? d.cueY : cue.y;
      if (!P.isValidCuePlacement(st.balls, cx, cy, st.kitchen)) return { error: st.kitchen ? 'Place the cue ball behind the line' : 'Invalid cue ball position' };
      shot.cueX = cx; shot.cueY = cy;
    }
    let calledPocket = null;
    if (Rules.needsCall(st, idx)) {
      if (!Number.isInteger(d.calledPocket) || d.calledPocket < 0 || d.calledPocket > 5) return { error: 'Call a pocket for the 8-ball first' };
      calledPocket = d.calledPocket;
    }
    const prepared = P.prepareShot(shot, m.players[idx].cue);
    const startBalls = st.balls.map(b => ({ ...b }));
    const result = P.simulate(startBalls, prepared);
    m.state = Rules.applyShot(st, result, { calledPocket });
    const durationMs = Math.ceil(result.events.steps * P.DT * 1000);
    const now = Date.now();
    m.busyUntil = now + durationMs + 300;
    cancel(m.turnTimer);
    if (!m.state.over) startTurnTimer(m, m.busyUntil);
    io.to('m:' + m.id).emit('match:shot', { shooter: idx, calledPocket, prepared, startBalls, state: m.state, durationMs, turnDeadline: m.turnDeadline, serverNow: now });
    if (m.state.over) {
      if (m.mode === 'pvp') finishMatch(m, { winner: m.state.winner, reason: m.state.reason }, durationMs + 300);
      else finishMatch(m, { success: m.state.success, reason: m.state.reason }, durationMs + 300);
    } else scheduleBot(m);
    return { ok: true };
  }

  function handleAim(u, d) {
    const m = matches.get(userMatch.get(u.id));
    if (!m || m.over) return;
    const idx = m.players.findIndex(p => p.id === u.id);
    if (m.state.turn !== idx) return;
    const out = {};
    if (Number.isInteger(d.pocket) && d.pocket >= -1 && d.pocket <= 5) out.pocket = d.pocket;
    for (const k of ['angle', 'power', 'cueX', 'cueY', 'spinX', 'spinY']) if (finite(d[k])) out[k] = Math.round(d[k] * 1000) / 1000;
    io.to('m:' + m.id).except('u:' + u.id).emit('match:aim', out);
  }

  function handleChat(u, d) {
    const m = matches.get(userMatch.get(u.id));
    if (!m) return { error: 'No active match' };
    const text = String(d.text || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
    if (!text) return { error: 'Empty message' };
    io.to('m:' + m.id).emit('match:chat', { userId: u.id, name: u.display_name, text, at: Date.now() });
    return { ok: true };
  }

  function handleResign(u) {
    const m = matches.get(userMatch.get(u.id));
    if (!m) return { error: 'No active match' };
    if (m.over) { userMatch.delete(u.id); return { ok: true }; }
    const idx = m.players.findIndex(p => p.id === u.id);
    if (m.mode === 'pvp') finishMatch(m, { winner: 1 - idx, reason: `${u.display_name} resigned` });
    else finishMatch(m, { success: false, reason: `${u.display_name} left the game` });
    return { ok: true };
  }

  function finishMatch(m, outcome, delayMs = 0, aborted = false) {
    if (m.over) return;
    m.over = true;
    cancel(m.turnTimer);
    for (const t of Object.values(m.dcTimers)) cancel(t);
    const rewards = {};
    let status, winnerId = null;
    db.tx(() => {
      if (aborted) {
        status = 'aborted';
        for (const p of m.players) {
          if (m.bots[p.id]) continue;
          if (m.fee) db.run('UPDATE users SET coins = coins + ? WHERE id = ?', m.fee, p.id);
          rewards[p.id] = { coins: m.fee, xp: 0, refund: true };
        }
      } else if (m.mode === 'pvp') {
        status = 'finished';
        m.players.forEach((p, i) => {
          const won = i === outcome.winner;
          const coins = won ? m.pot : 0, xp = won ? C.XP.win : C.XP.loss;
          if (!m.bots[p.id]) db.run(`UPDATE users SET coins = coins + ?, xp = xp + ?, ${won ? 'wins = wins + 1' : 'losses = losses + 1'}, updated_at = ? WHERE id = ?`, coins, xp, Date.now(), p.id);
          rewards[p.id] = { coins, xp, won };
          if (won) winnerId = p.id;
        });
      } else {
        status = outcome.success ? 'success' : 'failed';
        const left = Math.max(0, (m.state.maxShots || 0) - m.state.shots);
        for (const p of m.players) {
          const coins = outcome.success ? C.COOP.baseReward + left * C.COOP.perShotLeft : 0;
          const xp = outcome.success ? C.COOP.xp : 20;
          if (!m.bots[p.id]) db.run(`UPDATE users SET coins = coins + ?, xp = xp + ?${outcome.success ? ', coop_wins = coop_wins + 1' : ''}, updated_at = ? WHERE id = ?`, coins, xp, Date.now(), p.id);
          rewards[p.id] = { coins, xp, won: !!outcome.success };
        }
      }
      db.run('UPDATE matches SET status = ?, winner = ?, reason = ?, shots = ?, ended_at = ? WHERE id = ?', status, winnerId > 0 ? winnerId : null, outcome.reason || '', m.state.shots, Date.now(), m.id);
    });
    const bot = m.players.find(p => m.bots[p.id]);
    if (bot && !aborted && crypto.randomInt(10) < 7) {
      const botWon = m.mode === 'pvp' ? rewards[bot.id] && rewards[bot.id].won : !!outcome.success;
      botChat(m, bot, m.mode === 'coop' ? (botWon ? 'Great teamwork!' : 'So close!') : (botWon ? 'Good game' : ['Well played', 'Nice shot!', 'GG'][crypto.randomInt(3)]), Math.max(0, delayMs - 200));
    }
    for (const p of m.players) userMatch.delete(p.id);
    later(() => {
      io.to('m:' + m.id).emit('match:over', { matchId: m.id, mode: m.mode, winner: outcome.winner ?? null, winnerId, success: outcome.success ?? null, reason: outcome.reason, rewards, aborted, state: m.state });
      for (const p of m.players) { if (m.bots[p.id]) continue; hub.userUpdated(p.id); for (const s of userSockets.get(p.id) || []) s.leave('m:' + m.id); }
      matches.delete(m.id);
    }, delayMs);
  }

  // ---------- hub API used by REST routes ----------
  Object.assign(hub, {
    userUpdated(id) { const u = getUser(id); if (u) emitUser(id, 'me', { user: S.publicUser(u) }); io.to('admins').emit('admin:refresh'); },
    notifyAdmins() { io.to('admins').emit('admin:refresh'); },
    userRemoved(id, message) {
      leaveQueue(id);
      const m = matches.get(userMatch.get(id));
      if (m && !m.over) {
        const idx = m.players.findIndex(p => p.id === id);
        if (m.mode === 'pvp') finishMatch(m, { winner: 1 - idx, reason: 'Opponent left' });
        else finishMatch(m, { success: false, reason: 'Partner left' });
      }
      emitUser(id, 'kicked', { message: message || 'Your account was removed' });
      for (const s of userSockets.get(id) || []) s.disconnect(true);
    },
    isOnline: id => userSockets.has(id),
    onlineCount: () => userSockets.size,
    userMatchId: id => userMatch.get(id) || null,
    listMatches: () => [...matches.values()].filter(m => !m.over).map(m => ({ id: m.id, mode: m.mode, tableId: m.tableId, fee: m.fee, pot: m.pot, players: m.players.map(p => ({ id: p.id, name: p.name, connected: p.connected, bot: !!m.bots[p.id] })), shots: m.state.shots, turn: m.state.turn, createdAt: m.createdAt })),
    adminEndMatch(id) { const m = matches.get(id); if (!m || m.over) return false; finishMatch(m, { reason: 'Ended by administrator (fees refunded)' }, 0, true); return true; }
  });

  let lastStats = '';
  const statsTimer = setInterval(() => {
    const stats = { online: userSockets.size + botsLive(), playing: userMatch.size + botsLive(), searching: userQueue.size };
    const k = JSON.stringify(stats);
    if (k !== lastStats) { lastStats = k; io.emit('lobby:stats', stats); }
  }, 3000);
  statsTimer.unref();

  return {
    close() { clearInterval(statsTimer); for (const t of timers) clearTimeout(t); timers.clear(); }
  };
};
