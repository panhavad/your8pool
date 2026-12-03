(function () {
  'use strict';
  const { api, toast, esc, fmt } = UI;
  const C = window.PoolConstants, Rules = window.PoolRules;
  const $ = id => document.getElementById(id);
  const view = $('view');

  let me = null, meta = null, socket = null, route = 'lobby', lobbyStats = { online: 0, playing: 0, searching: 0 };
  let match = null, clockOffset = 0, turnDeadline = 0, pendingOver = null, waitingModal = null;
  const QUICK = ['Good luck!', 'Nice shot!', 'Oops!', 'Well played', 'Thanks!', 'Hurry up!'];
  const STAR_COLORS = ['#3f86ff', '#47c93a', '#a24bff', '#ff4d4d', '#ffb21f']; // level badge colour every 5 levels

  // ---------------- helpers ----------------
  function modal(html, opts) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="card modal">${html}</div>`;
    $('modalRoot').appendChild(back);
    const close = () => back.remove();
    if (!opts || !opts.sticky) back.addEventListener('click', e => { if (e.target === back) close(); });
    back.close = close;
    return back;
  }
  function closeModals() { $('modalRoot').innerHTML = ''; waitingModal = null; }
  function ballChip(id, gone) {
    const s = document.createElement('span');
    if (gone) { s.className = 'gball empty'; return s; }
    s.className = 'gball' + (id >= 9 ? ' stripe' : '');
    s.style.setProperty('--c', PoolGame.ballColor(id));
    s.title = String(id);
    const n = document.createElement('i'); n.textContent = id; s.appendChild(n);
    return s;
  }
  function tableById(id) { return C.getTable(id); }
  function levelProgress(u) {
    const cur = C.xpForLevel(u.level), next = C.xpForLevel(u.level + 1);
    return Math.max(0, Math.min(100, ((u.xp - cur) / (next - cur)) * 100));
  }

  // ---------------- animated coin balance ----------------
  let coinShown = null, coinHold = 0, coinRaf = 0;
  function showCoins(v) { coinShown = v; $('hdrCoins').textContent = fmt(Math.round(v)); }
  function pillState(cls) {
    const pill = $('hdrCoins').parentElement;
    pill.classList.remove('gain', 'spend'); if (cls) pill.classList.add(cls);
    clearTimeout(pillState.t); pillState.t = setTimeout(() => pill.classList.remove('gain', 'spend'), 900);
  }
  function coinDelta(amount) {
    if (!amount) return;
    const r = coinPill().getBoundingClientRect();
    const d = document.createElement('div');
    d.className = 'coin-delta ' + (amount > 0 ? 'up' : 'down');
    d.textContent = (amount > 0 ? '+' : '−') + fmt(Math.abs(amount));
    d.style.left = (r.left + r.width / 2 - 20) + 'px'; d.style.top = (r.bottom + 4) + 'px';
    document.body.appendChild(d); setTimeout(() => d.remove(), 1200);
  }
  function tweenCoins(to, ms) {
    cancelAnimationFrame(coinRaf);
    const from = coinShown == null ? to : coinShown;
    if (Math.round(from) === Math.round(to)) { showCoins(to); return; }
    pillState(to > from ? 'gain' : 'spend');
    const t0 = performance.now(), dur = ms || 650;
    const stepFn = now => { const p = Math.min(1, (now - t0) / dur); showCoins(from + (to - from) * (1 - Math.pow(1 - p, 3))); if (p < 1) coinRaf = requestAnimationFrame(stepFn); };
    coinRaf = requestAnimationFrame(stepFn);
  }
  /** Fly `amount` coins between two elements; the header balance moves coin by coin. dir: 'in' to the balance, 'out' from it. */
  function moneyFlow(fromEl, toEl, amount, dir) {
    if (!amount || !fromEl || !toEl) return Promise.resolve();
    coinHold++;
    const start = coinShown == null ? me.coins : coinShown;
    const sign = dir === 'out' ? -1 : 1;
    const n = Math.max(4, Math.min(16, Math.round(Math.log10(Math.abs(amount) + 1) * 4)));
    pillState(sign > 0 ? 'gain' : 'spend');
    if (sign < 0) coinDelta(-amount);
    return UI.coinFlow(fromEl, toEl, n, {
      onEach: (i, total) => {
        if (game && !game.muted) game.coinTick(i);
        cancelAnimationFrame(coinRaf);
        showCoins(start + sign * amount * (i + 1) / total);
      }
    }).then(() => {
      if (sign > 0) coinDelta(amount);
      coinHold = Math.max(0, coinHold - 1);
      if (!coinHold) tweenCoins(me.coins, 300);
    });
  }
  // in a match the header is hidden: coins fly from/to your own avatar in the game HUD instead
  const coinPill = () => {
    const pill = $('hdrCoins').parentElement;
    if (pill.offsetWidth || !match) return pill;
    const mine = $('pc' + (match.myIndex || 0));
    return (mine && mine.querySelector('.avwrap')) || pill;
  };
  /** Freeze the shown balance before an API call so the socket 'me' update cannot jump ahead of the coin flow. */
  function holdCoins() {
    cancelAnimationFrame(coinRaf);
    const value = coinShown == null ? me.coins : coinShown;
    coinHold++;
    let done = false;
    return {
      value,
      release() { if (done) return; done = true; coinHold = Math.max(0, coinHold - 1); if (!coinHold) tweenCoins(me.coins, 300); }
    };
  }

  function renderHeader() {
    if (coinShown == null) showCoins(me.coins);
    else if (!coinHold) tweenCoins(me.coins);
    $('hdrLevel').textContent = me.level;
    $('hdrXp').style.width = levelProgress(me) + '%';
    const av = $('hdrAvatar'); av.innerHTML = ''; const a = UI.avatar(me.displayName, me.id); a.title = me.displayName; av.appendChild(a);
    $('navAdmin').classList.toggle('hidden', !me.isAdmin);
    document.querySelectorAll('#mainnav button').forEach(b => b.classList.toggle('active', b.dataset.nav === route));
  }

  function setMe(u) {
    const wasApproved = me && me.approved;
    me = u; renderHeader();
    if (wasApproved === false && u.approved) { toast('Your account has been approved - have fun!'); render(); }
    else if (wasApproved && !u.approved) render();
    else if (!match && (route === 'lobby' || route === 'shop')) render();
  }

  // ---------------- routing ----------------
  function go(r) { if (location.hash !== '#' + r) location.hash = r; else render(); }
  window.addEventListener('hashchange', () => { if (match && match.local) { match = null; showGameView(false); } render(); });
  document.querySelectorAll('#mainnav button').forEach(b => b.addEventListener('click', () => {
    if (match && !match.local) return toast('Finish or resign your match first', true);
    if (match && match.local) leaveGame();
    go(b.dataset.nav);
  }));
  $('logoutBtn').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ } location.href = '/login'; });

  function render() {
    route = (location.hash.slice(1).split('?')[0]) || 'lobby';
    renderHeader();
    if (match) return;
    if (!me.approved) return renderPending();
    if (route === 'shop') return renderShop();
    if (route === 'leaderboard') return renderLeaderboard();
    if (route === 'profile') return renderProfile();
    if (route === 'admin' && me.isAdmin) return AdminPanel.render(view, { me, onMe: setMe });
    route = 'lobby'; renderHeader();
    renderLobby();
  }

  const icon = (id, cls) => `<svg class="i${cls ? ' ' + cls : ''}"><use href="#i-${id}"/></svg>`;
  const venueName = t => t ? `${t.temple}, ${t.province}` : '';

  function renderPending() {
    view.innerHTML = `<div class="card pending-box">
      <div class="big">${icon('clock')}</div>
      <h2>Waiting for approval</h2>
      <p class="muted">Welcome, <b>${esc(me.displayName)}</b>. Your account has been created and is awaiting administrator approval.
      This page updates automatically the moment you are approved.</p>
      <span class="badge pending">Pending approval</span></div>`;
  }

  // ---------------- lobby ----------------
  function renderLobby() {
    const today = new Date().toISOString().slice(0, 10);
    const dailyReady = me.lastDaily !== today;
    view.innerHTML = `
      <div class="screen-title"><div><h2>Challenge areas of Cambodia</h2><div class="sub">Win the pot at landmark temples across the kingdom. Higher venues unlock as you level up.</div></div>
        <button class="${dailyReady ? 'btn-gold' : ''}" id="dailyBtn" ${dailyReady ? '' : 'disabled'}>${icon('gift')} ${dailyReady ? 'Spin &amp; Win' : 'Come back tomorrow'}</button></div>
      <div class="stats-line" id="lobbyStats"></div>
      <div class="section-label">1 vs 1 venues</div>
      <div class="lobby-grid" id="tables"></div>
      <div class="section-label">More ways to play</div>
      <div class="side-actions">
        <div class="card"><h3>${icon('team')} Co-op Clear <span class="muted km" style="font-weight:400;font-size:13px">· Tonlé Sap</span></h3><p class="muted">Partner up and take turns. Clear all 15 balls and then the 8-ball within ${C.COOP.maxShots} shots. Both players earn up to <span class="coin">${fmt(C.COOP.baseReward + C.COOP.maxShots * C.COOP.perShotLeft)}</span>.</p>
          <button class="btn-green" id="coopBtn" style="width:100%">Find a partner</button></div>
        <div class="card"><h3>${icon('key')} Private room</h3><p class="muted">Create a room and share the code, or enter a friend's code.</p>
          <div class="row"><select id="roomMode"><option value="coop">Co-op Clear</option>${meta.tables.map(t => `<option value="${esc(t.id)}">1v1 · ${esc(t.temple)} (${fmt(t.fee)})</option>`).join('')}</select><button id="createRoomBtn" style="flex:none">Create</button></div>
          <div class="row" style="margin-top:8px"><input id="roomCode" placeholder="Room code" maxlength="6" style="text-transform:uppercase;letter-spacing:3px"><button id="joinRoomBtn" style="flex:none" class="btn-gold">Join</button></div></div>
        <div class="card"><h3>${icon('target')} Practice</h3><p class="muted">Free play on your own to sharpen your break, positional play and spin control. No coins at stake.</p>
          <button id="practiceBtn" style="width:100%">Start practice</button></div>
      </div>`;
    updateLobbyStats();
    const grid = $('tables');
    meta.tables.forEach((t, i) => {
      const lockedLvl = me.level < t.minLevel, poor = me.coins < t.fee;
      const card = document.createElement('div');
      card.className = 'table-card' + (lockedLvl ? ' locked' : '');
      card.style.animationDelay = (i * 40) + 'ms';
      card.innerHTML = `<div class="head"><img class="photo" src="${esc(t.photo)}?v=${UI.APP_VERSION}" alt="${esc(t.temple)}, ${esc(t.province)}" loading="lazy" style="object-position:${esc((t.credit && t.credit.pos) || 'center')}"><div class="shade"></div>
          <div class="txt"><div class="prov">${esc(t.province)}<span class="km">${esc(t.provinceKm)}</span></div><h3>${esc(t.temple)}</h3><div class="tkm km">${esc(t.templeKm)}</div></div>
          ${t.credit ? `<a class="credit" href="${esc(t.credit.source)}" target="_blank" rel="noopener noreferrer" title="Photo: ${esc(t.credit.author)}, ${esc(t.credit.license)} via Wikimedia Commons">© ${esc(t.credit.author)} · ${esc(t.credit.license)}</a>` : ''}</div>`
        + `<div class="felt-strip" style="background:linear-gradient(90deg, ${t.felt}, ${t.accent})"></div>
        <div class="body"><div class="meta"><div><div class="lbl">Prize pot</div><div class="prize coin">${fmt(t.fee * 2)}</div></div>
          <div class="entry"><div class="lbl">Entry</div><span class="coin">${fmt(t.fee)}</span></div></div>
          <div class="muted" style="font-size:12px">${lockedLvl ? icon('lock') + ' ' : ''}Level ${t.minLevel}+</div>
        <button class="${lockedLvl || poor ? '' : 'btn-gold'}" ${lockedLvl || poor ? 'disabled' : ''}>${lockedLvl ? 'Reach level ' + t.minLevel : poor ? 'Not enough coins' : 'Play'}</button></div>`;
      card.querySelector('button').addEventListener('click', () => findMatch({ mode: 'pvp', tableId: t.id }));
      grid.appendChild(card);
    });
    $('dailyBtn').addEventListener('click', collectDaily);
    $('coopBtn').addEventListener('click', () => findMatch({ mode: 'coop' }));
    $('practiceBtn').addEventListener('click', startPractice);
    $('createRoomBtn').addEventListener('click', () => {
      const v = $('roomMode').value;
      const d = v === 'coop' ? { mode: 'coop' } : { mode: 'pvp', tableId: v };
      socket.emit('room:create', d, r => {
        if (r.error) return toast(r.error, true);
        const t = tableById(r.tableId);
        waitingModal = modal(`<h2>Private room</h2><p class="muted">Share this code with your friend:</p><div class="code-big">${esc(r.code)}</div>
          <p class="muted" style="text-align:center">${r.mode === 'coop' ? 'Co-op Clear' : esc(venueName(t)) + ' · entry ' + fmt(t.fee)}</p>
          <div class="spinner"></div><p class="muted" style="text-align:center">Waiting for your friend to join…</p>
          <div class="actions"><button class="btn-red" id="cancelWait">Cancel</button></div>`, { sticky: true });
        $('cancelWait').addEventListener('click', cancelSearch);
      });
    });
    $('joinRoomBtn').addEventListener('click', () => {
      const code = $('roomCode').value.trim().toUpperCase();
      if (!code) return toast('Enter a room code', true);
      socket.emit('room:join', { code }, r => { if (r.error) toast(r.error, true); });
    });
  }
  function updateLobbyStats() {
    const el = $('lobbyStats');
    if (el) el.innerHTML = `<span><span class="dot"></span><b>${fmt(lobbyStats.online)}</b> online</span><span><b>${fmt(lobbyStats.playing)}</b> playing</span><span><b>${fmt(lobbyStats.searching)}</b> searching</span><span>Your record <b>${me.wins}</b>W · <b>${me.losses}</b>L · Co-op <b>${me.coopWins}</b></span>`;
  }

  function findMatch(d) {
    socket.emit('queue:join', d, r => {
      if (r.error) return toast(r.error, true);
      if (r.queued) {
        const t = d.mode === 'pvp' ? tableById(d.tableId) : null;
        const label = d.mode === 'coop' ? 'Looking for a co-op partner…' : `Finding an opponent at <b>${esc(venueName(t))}</b>…`;
        waitingModal = modal(`<h2>Matchmaking</h2><div class="spinner"></div><p style="text-align:center">${label}</p>
          ${t ? `<p class="muted" style="text-align:center">Entry fee <span class="coin">${fmt(t.fee)}</span> is taken when the match starts.</p>` : ''}
          <div class="actions"><button class="btn-red" id="cancelWait">Cancel</button></div>`, { sticky: true });
        $('cancelWait').addEventListener('click', cancelSearch);
      }
    });
  }
  function cancelSearch() { socket.emit('queue:leave', {}, () => {}); closeModals(); }

  // ---------------- Spin & Win (daily) ----------------
  function wheelSvg(values) {
    const n = values.length, cx = 150, cy = 150, r = 140;
    const cols = ['#1a2028', '#232b35'];
    let s = `<svg class="wheel" id="wheelSvg" viewBox="0 0 300 300"><circle cx="150" cy="150" r="148" fill="#c8a44d"/><circle cx="150" cy="150" r="145" fill="#12161b"/>`;
    values.forEach((v, i) => {
      const a0 = (i / n) * Math.PI * 2 - Math.PI / 2, a1 = ((i + 1) / n) * Math.PI * 2 - Math.PI / 2;
      const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0), x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
      const am = (a0 + a1) / 2, tx = cx + r * 0.66 * Math.cos(am), ty = cy + r * 0.66 * Math.sin(am);
      s += `<path d="M${cx} ${cy} L${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)} Z" fill="${cols[i % cols.length]}" stroke="#2f3843" stroke-width="1"/>`;
      s += `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" fill="#e6e9ed" font-size="17" font-weight="600" text-anchor="middle" dominant-baseline="middle" transform="rotate(${(am * 180 / Math.PI + 90).toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)})">${v}</text>`;
    });
    s += `<circle cx="150" cy="150" r="28" fill="#c8a44d"/>`;
    return s + `<text x="150" y="152" text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="700" letter-spacing="1.5" fill="#15110a">SPIN</text></svg>`;
  }
  function collectDaily() {
    const values = meta.dailyWheel || C.DAILY_WHEEL;
    const m = modal(`<h2 style="text-align:center">Spin &amp; Win</h2><p class="muted" style="text-align:center;margin:0">One free spin every day</p>
      <div class="wheel-wrap"><div class="pointer"></div>${wheelSvg(values)}</div>
      <div class="result-big win hidden" id="dailyRes"><span class="coin" id="dailyAmt">0</span></div>
      <div class="actions"><button class="btn-ghost" id="dailyClose">Close</button><button class="btn-gold" id="dailySpin">Spin</button></div>`, { sticky: true });
    $('dailyClose').addEventListener('click', () => m.close());
    $('dailySpin').addEventListener('click', async () => {
      $('dailySpin').disabled = true; $('dailyClose').disabled = true;
      const hold = holdCoins();
      try {
        const r = await api('/api/game/daily', { method: 'POST' });
        const seg = r.segment != null ? r.segment : Math.max(0, values.indexOf(r.amount));
        const deg = 360 * 6 - (seg + 0.5) * (360 / values.length) + (Math.random() - 0.5) * (300 / values.length);
        $('wheelSvg').style.transform = `rotate(${deg}deg)`;
        setTimeout(() => {
          $('dailyRes').classList.remove('hidden');
          let n = 0; const step = Math.max(1, Math.round(r.amount / 30));
          const iv = setInterval(() => { n = Math.min(r.amount, n + step); const el = $('dailyAmt'); if (el) el.textContent = '+' + fmt(n); if (n >= r.amount) clearInterval(iv); }, 25);
          $('dailyClose').disabled = false; $('dailyClose').textContent = 'Collect';
          showCoins(hold.value);
          moneyFlow($('dailyAmt'), coinPill(), r.amount, 'in');
          hold.release();
          setMe(r.user);
        }, 4300);
      } catch (e) { hold.release(); toast(e.message, true); m.close(); }
    });
  }

  // ---------------- shop ----------------
  function cueGradient(c) {
    return `linear-gradient(90deg, #3d6fb0 0 1.5%, #efeadf 1.5% 4%, ${c.color} 4% 62%, #d9c27a 62% 64%, ${c.butt || '#2b1a0e'} 64% 82%, #111 82% 96%, #000 96%)`;
  }
  function renderShop() {
    view.innerHTML = `<div class="screen-title"><div><h2>Cues</h2><div class="sub">Force adds power, Aim extends the guideline, Spin adds English, Time adds seconds to your shot clock.</div></div><span class="coin" style="font-size:20px">${fmt(me.coins)}</span></div><div class="cue-grid" id="cueGrid"></div>`;
    const grid = $('cueGrid');
    meta.cues.forEach((c, i) => {
      const owned = me.cues.includes(c.id), equipped = me.equippedCue === c.id;
      const el = document.createElement('div');
      el.className = 'card';
      el.style.animationDelay = (i * 50) + 'ms';
      const bar = (lbl, pct, txt) => `<div class="stat"><span>${lbl}</span><div class="bar"><div style="width:${Math.max(6, Math.round(pct * 100))}%"></div></div><span class="v">${txt}</span></div>`;
      el.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center"><h3 style="margin:0">${esc(c.name)}</h3>${equipped ? '<span class="badge ok">Equipped</span>' : owned ? '<span class="badge">Owned</span>' : ''}</div>
        <div class="cue-visual" style="background:${cueGradient(c)}"></div>
        ${bar('Force', (c.power - 0.95) / 0.17, '+' + Math.round((c.power - 1) * 100) + '%')}${bar('Aim', (c.aim - 0.9) / 0.9, Math.round(c.aim * 100) + '%')}${bar('Spin', (c.spin - 0.9) / 0.6, Math.round(c.spin * 100) + '%')}${bar('Time', (c.time + 0.5) / 5.5, '+' + c.time + 's')}
        <div style="margin-top:14px">${equipped ? '<button disabled style="width:100%">In use</button>' : owned ? '<button class="btn-green" data-act="equip" style="width:100%">Equip</button>' : `<button class="btn-gold" data-act="buy" style="width:100%" ${me.coins < c.price ? 'disabled' : ''}>Buy <span class="coin">${fmt(c.price)}</span></button>`}</div>`;
      const btn = el.querySelector('button[data-act]');
      if (btn) btn.addEventListener('click', async () => {
        const hold = btn.dataset.act === 'buy' ? holdCoins() : null;
        try {
          const r = await api('/api/game/shop/' + btn.dataset.act, { method: 'POST', body: { cueId: c.id } });
          toast(btn.dataset.act === 'buy' ? `${c.name} purchased` : `${c.name} equipped`);
          if (hold) { showCoins(hold.value); moneyFlow(coinPill(), btn, c.price, 'out'); hold.release(); }
          setMe(r.user);
        }
        catch (e) { if (hold) hold.release(); toast(e.message, true); }
      });
      grid.appendChild(el);
    });
  }

  // ---------------- leaderboard ----------------
  async function renderLeaderboard() {
    view.innerHTML = `<div class="screen-title"><div><h2>Rankings</h2><div class="sub">Top players by wins</div></div></div><div class="card scroll-x"><table class="list"><thead><tr><th>Rank</th><th>Player</th><th>Level</th><th>Wins</th><th>Losses</th><th>Win rate</th><th>Co-op</th><th>Coins</th></tr></thead><tbody id="lbBody"><tr><td colspan="8" class="muted">Loading…</td></tr></tbody></table></div>`;
    try {
      const r = await api('/api/game/leaderboard');
      $('lbBody').innerHTML = r.players.map((p, i) => {
        const games = p.wins + p.losses, rate = games ? Math.round(p.wins / games * 100) + '%' : '–';
        return `<tr${p.id === me.id ? ' style="background:rgba(212,175,55,.06)"' : ''}><td><span class="rank${i < 3 ? ' r' + (i + 1) : ''}">${i + 1}</span></td><td><b>${esc(p.displayName)}</b></td><td>${p.level}</td><td>${fmt(p.wins)}</td><td>${fmt(p.losses)}</td><td>${rate}</td><td>${fmt(p.coopWins)}</td><td><span class="coin">${fmt(p.coins)}</span></td></tr>`;
      }).join('') || '<tr><td colspan="8" class="muted">No players yet</td></tr>';
    } catch (e) { toast(e.message, true); }
  }

  // ---------------- profile ----------------
  async function renderProfile() {
    view.innerHTML = `<div class="screen-title"><h2>Profile</h2></div>
      <div class="grid2">
        <div class="card"><h3 style="margin-top:0">Player</h3>
          <div class="kv"><span class="muted">Username</span><b>${esc(me.username)}</b><span class="muted">Role</span><span>${me.isAdmin ? '<span class="badge admin">Admin</span>' : '<span class="badge">Player</span>'}</span>
          <span class="muted">Level</span><b>${me.level} <span class="muted">(${fmt(me.xp)} XP)</span></b><span class="muted">Record</span><span>${me.wins}W / ${me.losses}L &middot; Co-op ${me.coopWins}</span>
          <span class="muted">Coins</span><span class="coin">${fmt(me.coins)}</span></div>
          <label for="dispName">Display name</label><div class="row"><input id="dispName" maxlength="24" value="${esc(me.displayName)}"><button id="saveName" style="flex:none">Save</button></div>
          <h3>Match history</h3><div class="scroll-x"><table class="list"><tbody id="histBody"><tr><td class="muted">Loading...</td></tr></tbody></table></div>
        </div>
        <div class="card"><h3 style="margin-top:0">Security</h3>
          <h4 style="margin-bottom:4px">${me.hasPassword ? 'Change password' : 'Set a password'}</h4>
          ${me.hasPassword ? '<label for="curPw">Current password</label><input id="curPw" type="password" autocomplete="current-password">' : ''}
          <label for="newPw">New password</label><input id="newPw" type="password" autocomplete="new-password" minlength="8">
          <button id="savePw" style="margin-top:10px">Update password</button>
          <h4 style="margin-bottom:4px">Two-factor authentication ${me.totpEnabled ? '<span class="badge ok">On</span>' : '<span class="badge off">Off</span>'}</h4>
          <div id="twofaArea"></div>
          <h4 style="margin-bottom:4px">Google account ${me.googleLinked ? '<span class="badge ok">Linked</span>' : '<span class="badge off">Not linked</span>'}</h4>
          ${me.googleLinked ? '<button id="unlinkGoogle" class="btn-ghost">Unlink Google</button>' : '<a class="btn btn-ghost" href="/api/auth/google/start?mode=link">Link Google account</a>'}
        </div>
      </div>`;
    $('saveName').addEventListener('click', async () => { try { const r = await api('/api/me/name', { method: 'POST', body: { displayName: $('dispName').value } }); setMe(r.user); toast('Name updated'); } catch (e) { toast(e.message, true); } });
    $('savePw').addEventListener('click', async () => {
      try { await api('/api/me/password', { method: 'POST', body: { current: $('curPw') ? $('curPw').value : undefined, next: $('newPw').value } }); toast('Password updated'); const r = await api('/api/me'); setMe(r.user); renderProfile(); }
      catch (e) { toast(e.message, true); }
    });
    if ($('unlinkGoogle')) $('unlinkGoogle').addEventListener('click', async () => { try { const r = await api('/api/me/google/unlink', { method: 'POST' }); setMe(r.user); renderProfile(); } catch (e) { toast(e.message, true); } });
    render2fa();
    try {
      const h = await api('/api/game/history');
      $('histBody').innerHTML = h.matches.map(m => `<tr><td>${m.mode === 'coop' ? 'Co-op Clear' : esc(venueName(tableById(m.tableId)) || m.tableId)}</td><td>${esc(m.p1 || '?')} vs ${esc(m.p2 || '?')}</td><td>${m.status === 'aborted' ? '<span class="badge off">Aborted</span>' : m.won ? '<span class="badge ok">Won</span>' : '<span class="badge pending">Lost</span>'}</td><td class="muted">${new Date(m.at).toLocaleString()}</td></tr>`).join('') || '<tr><td class="muted">No matches yet</td></tr>';
    } catch { /* ignore */ }
  }
  function render2fa() {
    const area = $('twofaArea');
    if (me.totpEnabled) {
      area.innerHTML = `<p class="muted">Your account is protected with an authenticator app.</p><div class="row"><input id="tfCode" placeholder="6-digit code" maxlength="6" inputmode="numeric"><button id="tfDisable" class="btn-red" style="flex:none">Disable 2FA</button></div>`;
      $('tfDisable').addEventListener('click', async () => { try { const r = await api('/api/me/2fa/disable', { method: 'POST', body: { code: $('tfCode').value.trim() } }); setMe(r.user); renderProfile(); toast('2FA disabled'); } catch (e) { toast(e.message, true); } });
    } else {
      area.innerHTML = `<p class="muted">Use Google Authenticator, Microsoft Authenticator, Authy or similar.</p><button id="tfSetup" class="btn-green">Set up 2FA</button>`;
      $('tfSetup').addEventListener('click', async () => {
        try {
          const r = await api('/api/me/2fa/setup', { method: 'POST' });
          area.innerHTML = `<p class="muted">1. Scan this QR code with your authenticator app:</p><div class="qr"><img src="${r.qr}" width="180" height="180" alt="2FA QR code"></div>
            <p class="muted">or enter the key manually: <code>${esc(r.secret)}</code></p><p class="muted">2. Enter the 6-digit code to confirm:</p>
            <div class="row"><input id="tfCode" placeholder="123456" maxlength="6" inputmode="numeric"><button id="tfEnable" class="btn-green" style="flex:none">Enable</button></div>`;
          $('tfEnable').addEventListener('click', async () => { try { const x = await api('/api/me/2fa/enable', { method: 'POST', body: { code: $('tfCode').value.trim() } }); setMe(x.user); renderProfile(); toast('2FA enabled'); } catch (e) { toast(e.message, true); } });
        } catch (e) { toast(e.message, true); }
      });
    }
  }

  // ---------------- game ----------------
  let game = null;
  const COOP_FELT = '#1a5653';
  function ensureGame() {
    if (game) return game;
    game = new PoolGame({
      canvas: $('poolCanvas'), powerTrack: $('powerTrack'), spinPad: $('spinPad'), spinMini: $('spinBtn'), fineTune: $('fineTune'),
      onShot: (shot, done) => {
        socket.emit('match:shot', shot, r => { done(); if (r.error) toast(r.error, true); });
      },
      onAim: aim => { if (match && !match.local) socket.emit('match:aim', aim); },
      onAnimEnd: state => afterShot(state),
      onNeedCall: () => { banner('Call a pocket for the 8-ball first'); toast('Tap the pocket you want to sink the 8-ball in'); },
      onCall: () => updateHud()
    });
    const pop = (id, on) => { const el = $(id); el.classList.toggle('hidden', on == null ? !el.classList.contains('hidden') : !on); return !el.classList.contains('hidden'); };
    $('menuBtn').addEventListener('click', e => { e.stopPropagation(); pop('spinPop', false); pop('gameMenu'); });
    $('spinBtn').addEventListener('click', e => { e.stopPropagation(); pop('gameMenu', false); if (pop('spinPop')) game._syncSpinUi(); });
    $('gameMenu').addEventListener('click', e => { if (e.target.closest('button')) pop('gameMenu', false); });
    document.addEventListener('pointerdown', e => {
      if (!e.target.closest('#gameMenu, #menuBtn')) pop('gameMenu', false);
      if (!e.target.closest('#spinPop, #spinBtn')) pop('spinPop', false);
    });
    $('spinReset').addEventListener('click', () => game.resetSpin());
    $('muteBtn').addEventListener('click', () => { game.muted = !game.muted; $('muteBtn').innerHTML = icon(game.muted ? 'mute' : 'sound') + `<span>${game.muted ? 'Sound off' : 'Sound on'}</span>`; });
    $('resignBtn').addEventListener('click', () => {
      if (match.local) return leaveGame();
      const m = modal(`<h2>${match.mode === 'coop' ? 'Leave the game?' : 'Resign this frame?'}</h2><p class="muted">${match.mode === 'coop' ? 'The co-op run will fail for both players.' : 'Your opponent will be awarded the pot.'}</p><div class="actions"><button class="btn-ghost" id="rsNo">Keep playing</button><button class="btn-red" id="rsYes">${match.mode === 'coop' ? 'Leave' : 'Resign'}</button></div>`);
      $('rsNo').addEventListener('click', () => m.close());
      $('rsYes').addEventListener('click', () => { m.close(); socket.emit('match:resign', {}, () => {}); });
    });
    $('restartBtn').addEventListener('click', () => startPractice());
    const qc = $('quickChat');
    QUICK.forEach(q => { const b = document.createElement('button'); b.className = 'btn-ghost btn-sm'; b.textContent = q; b.addEventListener('click', () => { if (match && !match.local) socket.emit('match:chat', { text: q }, () => {}); }); qc.appendChild(b); });
    return game;
  }

  function showGameView(on) {
    $('gameView').classList.toggle('hidden', !on);
    view.classList.toggle('hidden', on);
    document.body.classList.toggle('in-game', on);
    if (!on) { $('gameMenu').classList.add('hidden'); $('spinPop').classList.add('hidden'); }
    if (on) setTimeout(() => game && game._resize(), 0);
  }

  function resignLabel(text) { $('resignBtn').innerHTML = icon('flag') + `<span>${text}</span>`; }

  function vsIntro(m) {
    const t = m.mode === 'pvp' ? tableById(m.tableId) : null;
    const [a, b] = m.players;
    const el = document.createElement('div');
    el.className = 'vs-intro';
    if (t && t.photo) el.style.background = `radial-gradient(circle at 50% 50%, rgba(10,14,20,.72), rgba(3,5,8,.94)), url("${t.photo}?v=${UI.APP_VERSION}") center / cover`;
    el.innerHTML = `<div class="vs-inner">
      <div class="vs-side l"><div class="av"></div><div class="n">${esc(a.name)}</div><div class="m">Level ${a.level} · ${esc(a.cue.name)}</div></div>
      <div class="vs-mid"><div class="vs">${m.mode === 'coop' ? '&amp;' : 'VS'}</div>
        <div class="venue">${t ? esc(venueName(t)) : 'Co-op Clear · Tonlé Sap'}${t ? `<span class="km">${esc(t.templeKm)} · ${esc(t.provinceKm)}</span>` : ''}</div>
        ${t ? `<div class="potv"><span class="coin">${fmt(m.pot)}</span></div>` : `<div class="potv muted">${m.state.maxShots} shots</div>`}</div>
      <div class="vs-side r"><div class="av"></div><div class="n">${esc(b.name)}</div><div class="m">Level ${b.level} · ${esc(b.cue.name)}</div></div></div>`;
    el.querySelectorAll('.av')[0].appendChild(UI.avatar(a.name, a.id));
    el.querySelectorAll('.av')[1].appendChild(UI.avatar(b.name, b.id));
    document.body.appendChild(el);
    setTimeout(() => el.classList.add('out'), 1900);
    setTimeout(() => el.remove(), 2350);
  }

  function enterMatch(m, rejoined) {
    closeModals();
    match = m; pendingOver = null;
    match.myIndex = m.players.findIndex(p => p.id === me.id);
    clockOffset = m.serverNow - Date.now();
    turnDeadline = m.turnDeadline;
    ensureGame();
    const t = m.mode === 'pvp' ? tableById(m.tableId) : null;
    game.setTable(t ? { felt: t.felt, plate: t.temple, theme: t.id } : { felt: COOP_FELT, plate: 'Co-op Clear', theme: 'coop' });
    showGameView(true);
    game.load({ state: m.state, myIndex: match.myIndex, local: false, cue: m.players[match.myIndex].cue, players: m.players });
    $('chatLog').innerHTML = '';
    $('restartBtn').classList.add('hidden');
    $('quickChat').classList.remove('hidden');
    resignLabel(m.mode === 'coop' ? 'Leave' : 'Resign');
    updateHud();
    if (!rejoined) {
      vsIntro(m);
      if (m.mode === 'pvp' && m.fee > 0) {
        // the server already took the entry fee; show it leaving the balance and landing in the pot after the intro
        cancelAnimationFrame(coinRaf); showCoins(me.coins + m.fee); coinHold++;
        setTimeout(() => { coinHold = Math.max(0, coinHold - 1); moneyFlow(coinPill(), $('potVal'), m.fee, 'out'); }, 2350);
      }
      setTimeout(() => banner(m.mode === 'coop' ? 'Clear the table together' : (m.state.turn === match.myIndex ? 'Your break' : `${m.players[m.state.turn].name} to break`)), 2300);
    }
  }

  function startPractice() {
    closeModals();
    const cue = C.getCue(me.equippedCue);
    match = { local: true, mode: 'practice', players: [{ id: me.id, name: me.displayName, level: me.level, cue }], myIndex: 0, state: Rules.newGame('practice', Math.floor(Math.random() * 1e9)) };
    ensureGame();
    game.setTable({ felt: '#1f5b40', plate: 'Practice', theme: 'practice' });
    showGameView(true);
    game.load({ state: match.state, myIndex: 0, local: true, cue, players: match.players });
    $('chatLog').innerHTML = '';
    $('restartBtn').classList.remove('hidden');
    $('quickChat').classList.add('hidden');
    resignLabel('Exit');
    updateHud();
    banner('Practice · break when ready');
  }

  function leaveGame() {
    match = null; pendingOver = null; closeModals();
    showGameView(false);
    render();
  }

  function banner(text, ms) {
    const b = $('banner'); b.textContent = text; b.classList.remove('hidden');
    b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
    clearTimeout(banner.t); banner.t = setTimeout(() => b.classList.add('hidden'), ms || 2200);
  }

  function afterShot(state) {
    if (!match) return;
    match.state = state;
    const ls = state.lastShot;
    if (ls) {
      if (ls.fouls.length) banner('Foul · ' + ls.fouls[0] + (state.over ? '' : ' · ball in hand'));
      else if (ls.notes.includes('Groups assigned') && match.mode === 'pvp') { const g = state.groups[match.myIndex]; banner(`You are ${g}`); }
      else if (ls.notes.length) banner(ls.notes[0]);
    }
    if (match.local && state.over) {
      banner(state.success ? `Table cleared in ${state.shots} shots` : state.reason, 4000);
      game.playResult(!!state.success);
    }
    updateHud();
    if (pendingOver) { const o = pendingOver; pendingOver = null; showOver(o); }
  }

  function updateHud() {
    if (!match) return;
    const st = match.state;
    const coop = match.mode !== 'pvp';
    for (let i = 0; i < 2; i++) {
      const pc = $('pc' + i), p = match.players[i];
      pc.classList.toggle('hidden', !p);
      if (!p) continue;
      const av = pc.querySelector('.av'); av.innerHTML = ''; av.appendChild(UI.avatar(p.name, p.id));
      pc.querySelector('.pname').textContent = p.name + (i === match.myIndex && !match.local ? ' (you)' : '');
      pc.querySelector('.lvl-star b').textContent = p.level;
      pc.querySelector('.lvl-star').style.setProperty('--sc', STAR_COLORS[Math.min(STAR_COLORS.length - 1, Math.floor((p.level - 1) / 5))]);
      const meta = p.connected === false ? 'disconnected' : '';
      pc.querySelector('.pmeta').textContent = meta;
      pc.title = `${p.name} \u00b7 Level ${p.level}${p.cue ? ' \u00b7 ' + p.cue.name : ''}`;
      pc.classList.toggle('turn', !st.over && st.turn === i);
      pc.classList.toggle('away', p.connected === false);
      // seven ball slots: your group's balls still on the table, then the 8-ball once the group is cleared
      const gb = pc.querySelector('.groupballs'); gb.innerHTML = '';
      const ids = !coop && st.groups[i] ? (st.groups[i] === 'solids' ? [1, 2, 3, 4, 5, 6, 7] : [9, 10, 11, 12, 13, 14, 15]) : [];
      const left = ids.filter(id => !st.balls.find(b => b.id === id).potted);
      if (ids.length && !left.length) left.push(8);
      for (let k = 0; k < 7; k++) gb.appendChild(k < left.length ? ballChip(left[k], false) : ballChip(0, true));
    }
    const t = match.mode === 'pvp' ? tableById(match.tableId) : null;
    $('potVenue').innerHTML = t ? `${esc(t.temple)} · <span class="km">${esc(t.provinceKm)}</span>` : (match.mode === 'coop' ? 'Co-op Clear · Tonlé Sap' : 'Practice table');
    $('potBox').classList.toggle('coop', coop);
    if (coop) {
      const left = Rules.objectsLeft(st.balls);
      $('potLbl').textContent = (match.mode === 'practice' ? 'shots' : 'shots left') + ` \u00b7 ${left} balls`;
      $('potVal').textContent = String(match.mode === 'practice' ? st.shots : Math.max(0, st.maxShots - st.shots));
    } else { $('potLbl').textContent = 'Prize pot'; $('potVal').textContent = fmt(match.pot); }
    let status;
    if (st.over) status = esc(match.local ? (st.success ? 'Table cleared' : st.reason) : 'Frame over');
    else if (match.local || st.turn === match.myIndex) {
      status = 'Your shot';
      if (st.ballInHand) status += st.kitchen ? ' · place the cue ball behind the head string' : ' · ball in hand';
      const tg = Rules.targetGroup(st, match.local ? 0 : match.myIndex);
      if (Rules.needsCall(st, st.turn)) status += game && game.calledPocket != null ? ' · <span class="hint">8-ball pocket called</span>' : ' · <span class="hint">tap a pocket to call the 8-ball</span>';
      else if (tg === 'eight') status += ' · pot the 8-ball';
      else if (tg && tg !== 'any') status += ` · play the ${tg}`;
    } else status = `${esc(match.players[st.turn].name)} is at the table`;
    $('statusLine').innerHTML = status;
  }

  function tickTimer() {
    requestAnimationFrame(tickTimer);
    const CIRC = 141.4;
    if (!match || !match.state) return;
    for (let i = 0; i < 2; i++) {
      const ring = document.querySelector('#pc' + i + ' .ring .fg');
      if (!ring) continue;
      const p = match.players[i];
      const active = !match.local && !match.state.over && match.state.turn === i && !(game && game.anim) && p;
      if (!active) { ring.style.strokeDashoffset = CIRC; continue; }
      const total = (p.turnSeconds || match.turnSeconds || C.TURN_SECONDS) * 1000;
      const remain = Math.max(0, Math.min(total, turnDeadline - (Date.now() + clockOffset)));
      const f = remain / total;
      ring.style.strokeDashoffset = CIRC * (1 - f);
      ring.style.stroke = f > 0.5 ? '#7be04a' : f > 0.2 ? '#f5c33b' : '#f0565b';
    }
  }
  requestAnimationFrame(tickTimer);

  function countUp(el, to, ms) {
    const t0 = performance.now();
    const stepFn = now => { const p = Math.min(1, (now - t0) / ms); el.textContent = '+' + fmt(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) requestAnimationFrame(stepFn); };
    requestAnimationFrame(stepFn);
  }

  function showOver(o) {
    if (game && game.anim) { pendingOver = o; return; }
    // 1v1: the pot slides over to the winner before the result card appears
    if (o.mode === 'pvp' && !o.aborted && o.winner != null && !o._potDone && match && match.pot && $('pc' + o.winner)) {
      o._potDone = true;
      const target = $('pc' + o.winner).querySelector('.avwrap');
      UI.coinFlow($('potVal'), target, 12, { stagger: 45, onEach: i => { if (game && !game.muted) game.coinTick(i); } })
        .then(() => { $('potVal').textContent = '0'; setTimeout(() => showOver(o), 250); });
      return;
    }
    const mine = o.rewards[me.id] || { coins: 0, xp: 0 };
    let title, cls;
    if (o.aborted) { title = 'Match ended'; cls = ''; }
    else if (o.mode === 'coop') { title = o.success ? 'Table cleared' : 'Run failed'; cls = o.success ? 'win' : 'lose'; }
    else { const won = o.winnerId === me.id; title = won ? 'Victory' : 'Defeat'; cls = won ? 'win' : 'lose'; }
    if (game && cls) game.playResult(cls === 'win');
    const m = modal(`<div class="result-big ${cls}">${esc(title)}</div><p class="muted" style="text-align:center">${esc(o.reason || '')}</p>
      <div class="kv" style="max-width:260px;margin:14px auto"><span class="muted">${mine.refund ? 'Refund' : 'Coins'}</span><span class="coin" id="ovCoins">+0</span><span class="muted">XP</span><b id="ovXp">+0</b></div>
      <div class="actions"><button class="btn-gold" id="overOk" style="width:100%">Back to lobby</button></div>`, { sticky: true });
    countUp($('ovCoins'), mine.coins, 900); countUp($('ovXp'), mine.xp, 900);
    if (o._held) {
      // winnings fly from the result card into the balance once the count-up finishes
      setTimeout(() => {
        o._held = false; coinHold = Math.max(0, coinHold - 1);
        const src = $('ovCoins');
        if (src) moneyFlow(src, coinPill(), mine.coins, 'in'); else if (!coinHold) tweenCoins(me.coins);
      }, 950);
    }
    $('overOk').addEventListener('click', () => { m.close(); leaveGame(); });
  }

  function chatMsg(name, text) {
    const d = document.createElement('div'); d.className = 'msg';
    const b = document.createElement('b'); b.textContent = name + ': ';
    d.appendChild(b); d.appendChild(document.createTextNode(text));
    $('chatLog').appendChild(d);
    while ($('chatLog').children.length > 4) $('chatLog').firstChild.remove();
    setTimeout(() => d.remove(), 6000);
  }

  // ---------------- socket ----------------
  function connect() {
    socket = io({ transports: ['websocket', 'polling'] });
    socket.on('connect_error', err => { if (err && err.message === 'unauthorized') location.href = '/login'; });
    socket.on('hello', d => { UI.checkVersion(d.version); setMe(d.user); });
    socket.on('me', d => setMe(d.user));
    socket.on('kicked', d => { toast(d.message || 'Signed out', true); setTimeout(() => { location.href = '/login'; }, 1500); });
    socket.on('toast', d => toast(d.message, true));
    socket.on('lobby:stats', s => { lobbyStats = s; updateLobbyStats(); });
    socket.on('queue:cancelled', d => { closeModals(); toast(d.message || 'Matchmaking cancelled', true); });
    socket.on('room:expired', () => { closeModals(); toast('Your private room expired', true); });
    socket.on('admin:refresh', () => { if (route === 'admin' && !match && window.AdminPanel) AdminPanel.refresh(); });
    socket.on('match:start', d => enterMatch(d.match, d.rejoined));
    socket.on('match:shot', d => {
      if (!match || match.local) return;
      clockOffset = d.serverNow - Date.now();
      turnDeadline = d.turnDeadline;
      game.playShot(d);
    });
    socket.on('match:timeout', d => {
      if (!match || match.local) return;
      clockOffset = d.serverNow - Date.now(); turnDeadline = d.turnDeadline;
      match.state = d.state; game.setState(d.state);
      banner('Time out - ball in hand'); updateHud();
    });
    socket.on('match:aim', a => { if (game && match && !match.local) game.setRemoteAim(a); });
    socket.on('match:chat', c => { if (match && !match.local) chatMsg(c.name, c.text); });
    socket.on('match:presence', p => {
      if (!match || match.local) return;
      const pl = match.players.find(x => x.id === p.userId); if (pl) pl.connected = p.connected;
      if (p.userId !== me.id) banner(p.connected ? `${pl ? pl.name : 'Opponent'} reconnected` : `${pl ? pl.name : 'Opponent'} disconnected - waiting ${p.graceSeconds}s`, 3000);
      updateHud();
    });
    socket.on('match:over', o => {
      if (!match || match.local) return;
      match.over = true;
      // hold the balance until the winnings visibly arrive (the 'me' update comes right after this event)
      const mine = o.rewards && o.rewards[me.id];
      if (mine && mine.coins > 0) { coinHold++; o._held = true; }
      showOver(o);
    });
    socket.on('disconnect', () => { if (match && !match.local) banner('Connection lost - reconnecting...', 3000); });
  }

  // ---------------- boot ----------------
  (async function boot() {
    try {
      const [m, mt] = await Promise.all([api('/api/me'), api('/api/game/meta')]);
      UI.checkVersion(m.version);
      me = m.user; meta = mt;
    } catch (e) { location.href = '/login'; return; }
    render();
    connect();
  })();
})();
