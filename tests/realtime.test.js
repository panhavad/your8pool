'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, registered, once, emit } = require('./helpers');

let srv, admin, p1, p2, s1, s2, sa;
test.before(async () => {
  srv = await startServer();
  admin = await registered(srv.base, 'admin');
  p1 = await registered(srv.base, 'alice');
  p2 = await registered(srv.base, 'bruno');
  sa = await admin.socket();
});
test.after(async () => {
  for (const s of [s1, s2, sa]) if (s) s.close();
  await srv.close();
});

test('pending users can connect but cannot queue', async () => {
  s1 = await p1.socket();
  const r = await emit(s1, 'queue:join', { mode: 'pvp', tableId: 'downtown' });
  assert.match(r.error, /approval/);
});

test('approval is pushed live to the connected user', async () => {
  const meEvt = once(s1, 'me');
  await admin.patch(`/api/admin/users/${p1.user.id}`, { approved: true });
  const d = await meEvt;
  assert.equal(d.user.approved, true);
  await admin.patch(`/api/admin/users/${p2.user.id}`, { approved: true });
  s2 = await p2.socket();
});

test('level-locked and unaffordable tables are rejected', async () => {
  assert.match((await emit(s1, 'queue:join', { mode: 'pvp', tableId: 'tokyo' })).error, /level/i);
  assert.match((await emit(s1, 'queue:join', { mode: 'pvp', tableId: 'nope' })).error, /Unknown/);
});

let matchStart;
test('two players are matched, entry fee deducted', async () => {
  // give alice the Angkor Legend cue (+5 s shot clock)
  await admin.patch(`/api/admin/users/${p1.user.id}`, { cues: ['legend'], equippedCue: 'legend' });
  const q = await emit(s1, 'queue:join', { mode: 'pvp', tableId: 'london' });
  assert.equal(q.queued, true);
  assert.match((await emit(s1, 'queue:join', { mode: 'pvp', tableId: 'london' })).error, /already/);
  const a = once(s1, 'match:start'), b = once(s2, 'match:start');
  const r = await emit(s2, 'queue:join', { mode: 'pvp', tableId: 'london' });
  assert.equal(r.matched, true);
  [matchStart] = await Promise.all([a, b]);
  const m = matchStart.match;
  assert.equal(m.pot, 200);
  assert.equal(m.tableId, 'kampot', 'legacy id "london" maps to Kampot');
  assert.equal(m.players.find(p => p.id === p1.user.id).turnSeconds, 35);
  assert.equal(m.players.find(p => p.id === p2.user.id).turnSeconds, 30);
  const expected = Date.now() + (m.players[m.state.turn].turnSeconds * 1000);
  assert.ok(Math.abs(m.turnDeadline - expected) < 3000, 'shot clock uses the shooter cue time');
  assert.equal(m.players.length, 2);
  assert.equal(m.state.isBreak, true);
  const u1 = (await p1.get('/api/me')).data.user, u2 = (await p2.get('/api/me')).data.user;
  assert.equal(u1.coins, 900);
  assert.equal(u2.coins, 900);
});

test('only the player on turn can shoot; invalid shots rejected; aim is relayed', async () => {
  const m = matchStart.match;
  const shooterIdx = m.state.turn;
  const [sh, other] = m.players[shooterIdx].id === p1.user.id ? [s1, s2] : [s2, s1];
  assert.equal((await emit(other, 'match:shot', { angle: 0, power: 0.5 })).error, 'Not your turn');
  assert.equal((await emit(sh, 'match:shot', { angle: 'x', power: 0.5 })).error, 'Invalid shot');
  assert.equal((await emit(sh, 'match:shot', { angle: 0, power: 5 })).error, 'Invalid shot');
  assert.match((await emit(sh, 'match:shot', { angle: 0, power: 0.5, cueX: 600, cueY: 250 })).error, /behind the line/);
  const aimEvt = once(other, 'match:aim');
  sh.emit('match:aim', { angle: 1.234, power: 0.3 });
  assert.equal((await aimEvt).angle, 1.234);

  const shotA = once(sh, 'match:shot'), shotB = once(other, 'match:shot');
  const ok = await emit(sh, 'match:shot', { angle: 0, power: 1, cueX: 200, cueY: 250 });
  assert.equal(ok.ok, true);
  const [ea, eb] = await Promise.all([shotA, shotB]);
  assert.deepEqual(ea.state, eb.state);
  assert.equal(ea.startBalls.find(b => b.id === 0).x, 250, 'start balls are the pre-shot state');
  assert.ok(ea.durationMs > 0);
  assert.equal(ea.state.shots, 1);
  assert.equal((await emit(sh, 'match:shot', { angle: 0, power: 0.5 })).error !== undefined, true, 'cannot shoot while balls move');
});

test('chat is relayed and sanitised', async () => {
  const c = once(s2, 'match:chat');
  await emit(s1, 'match:chat', { text: 'gl\u0000 hf <b>' });
  const msg = await c;
  assert.equal(msg.text, 'gl hf <b>', 'control chars stripped (UI renders as text)');
});

test('rejoin after reconnect restores the match', async () => {
  s2.close();
  const pres = await once(s1, 'match:presence');
  assert.equal(pres.connected, false);
  s2 = await p2.socket();
  await new Promise(r => setTimeout(r, 200));
  const found = s2.early.find(([ev]) => ev === 'match:start');
  assert.ok(found, 'match:start sent on reconnect');
  const st = found[1];
  assert.equal(st.rejoined, true);
  assert.equal(st.match.id, matchStart.match.id);
});

test('resign gives the pot to the opponent', async () => {
  const over = once(s2, 'match:over');
  await emit(s1, 'match:resign');
  const o = await over;
  assert.equal(o.winnerId, p2.user.id);
  assert.equal(o.rewards[p2.user.id].coins, 200);
  const u1 = (await p1.get('/api/me')).data.user, u2 = (await p2.get('/api/me')).data.user;
  assert.equal(u2.coins, 1100);
  assert.equal(u2.wins, 1);
  assert.equal(u1.coins, 900);
  assert.equal(u1.losses, 1);
  const h = await p2.get('/api/game/history');
  assert.equal(h.data.matches[0].won, true);
});

test('private co-op room via code, admin can end the match', async () => {
  const room = await emit(s1, 'room:create', { mode: 'coop' });
  assert.match(room.code, /^[A-Z0-9]{6}$/);
  assert.match((await emit(s1, 'room:join', { code: room.code })).error, /own room/);
  assert.match((await emit(s2, 'room:join', { code: 'ZZZZZZ' })).error, /not found/);
  const a = once(s1, 'match:start'), b = once(s2, 'match:start');
  assert.equal((await emit(s2, 'room:join', { code: room.code })).ok, true);
  const [m] = await Promise.all([a, b]);
  assert.equal(m.match.mode, 'coop');
  assert.equal(m.match.state.maxShots, 40);
  const live = await admin.get('/api/admin/matches');
  assert.equal(live.data.matches.length, 1);
  const over = once(s1, 'match:over');
  assert.equal((await admin.post(`/api/admin/matches/${m.match.id}/end`)).status, 200);
  const o = await over;
  assert.equal(o.aborted, true);
  assert.equal((await admin.get('/api/admin/matches')).data.matches.length, 0);
});

test('admin ending a paid match refunds both fees', async () => {
  const before = (await p1.get('/api/me')).data.user.coins;
  const room = await emit(s1, 'room:create', { mode: 'pvp', tableId: 'downtown' });
  const a = once(s1, 'match:start');
  await emit(s2, 'room:join', { code: room.code });
  const m = await a;
  assert.equal((await p1.get('/api/me')).data.user.coins, before - 50);
  const over = once(s1, 'match:over');
  await admin.post(`/api/admin/matches/${m.match.id}/end`);
  await over;
  assert.equal((await p1.get('/api/me')).data.user.coins, before);
});

test('deleting a user kicks their socket', async () => {
  const extra = await registered(srv.base, 'temp');
  const s = await extra.socket();
  const kicked = once(s, 'kicked');
  await admin.del(`/api/admin/users/${extra.user.id}`);
  assert.ok((await kicked).message);
  s.close();
});
