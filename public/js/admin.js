/* Admin panel: users (approve/edit/remove/reset), settings (Google SSO, landing page), live matches, audit log. */
(function () {
  'use strict';
  const { api, toast, esc, fmt } = UI;
  const C = window.PoolConstants;
  let root = null, ctx = null, tab = 'users', users = [], filter = '';

  function modal(html) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="card modal">${html}</div>`;
    document.getElementById('modalRoot').appendChild(back);
    back.addEventListener('click', e => { if (e.target === back) back.remove(); });
    back.close = () => back.remove();
    return back;
  }
  const q = (sel, el) => (el || root).querySelector(sel);

  async function render(container, c) {
    root = container; ctx = c;
    root.innerHTML = `<div class="screen-title"><h2>Administration</h2><div class="stats-line" id="admStats" style="margin:0"></div></div>
      <div class="admin-tabs">${['users', 'settings', 'matches', 'audit'].map(t => `<button data-tab="${t}" class="${t === tab ? 'active' : ''}">${{ users: 'Users', settings: 'Settings', matches: 'Live matches', audit: 'Audit log' }[t]}</button>`).join('')}</div>
      <div id="admBody"></div>`;
    root.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; render(root, ctx); }));
    refresh();
  }

  async function refresh() {
    if (!root || !document.body.contains(root) || !q('#admBody')) return;
    try {
      const s = await api('/api/admin/stats');
      q('#admStats').innerHTML = `<span><b>${s.users}</b> users</span><span><b>${s.pending}</b> pending</span><span><b>${s.online}</b> online</span><span><b>${s.liveMatches}</b> live</span><span><b>${s.matchesPlayed}</b> played</span><span class="muted">build ${esc(s.version)}</span>`;
    } catch (e) { /* ignore */ }
    if (tab === 'users') return renderUsers();
    if (tab === 'settings') return renderSettings();
    if (tab === 'matches') return renderMatches();
    if (tab === 'audit') return renderAudit();
  }

  // ---------- users ----------
  async function renderUsers() {
    const body = q('#admBody');
    if (!q('#userTable')) {
      body.innerHTML = `<div class="card"><div class="row" style="margin-bottom:12px"><input id="userFilter" placeholder="Search users..." value="${esc(filter)}"><button class="btn-green" id="addUser" style="flex:none">+ Add user</button></div>
        <div class="scroll-x"><table class="list" id="userTable"><thead><tr><th>ID</th><th>User</th><th>Role</th><th>Status</th><th>Level</th><th>Coins</th><th>W/L</th><th>2FA</th><th>Login</th><th></th></tr></thead><tbody></tbody></table></div></div>`;
      q('#userFilter').addEventListener('input', e => { filter = e.target.value; drawUsers(); });
      q('#addUser').addEventListener('click', addUserModal);
    }
    try { users = (await api('/api/admin/users')).users; drawUsers(); } catch (e) { toast(e.message, true); }
  }

  function drawUsers() {
    const tb = q('#userTable tbody'); if (!tb) return;
    const f = filter.toLowerCase();
    const list = users.filter(u => !f || u.username.toLowerCase().includes(f) || u.displayName.toLowerCase().includes(f) || String(u.email || '').toLowerCase().includes(f));
    tb.innerHTML = list.map(u => `<tr data-id="${u.id}">
      <td class="muted">${u.id}</td>
      <td><b>${esc(u.displayName)}</b><br><span class="muted" style="font-size:12px">@${esc(u.username)}${u.email ? ' &middot; ' + esc(u.email) : ''}</span></td>
      <td>${u.isAdmin ? '<span class="badge admin">Admin</span>' : '<span class="badge">User</span>'}</td>
      <td>${u.approved ? '<span class="badge ok">Approved</span>' : '<span class="badge pending">Pending</span>'} ${u.online ? '<span class="badge ok" title="online">Online</span>' : ''}${u.inMatch ? ' <span class="badge">In match</span>' : ''}</td>
      <td>${u.level}</td><td><span class="coin">${fmt(u.coins)}</span></td><td>${u.wins}/${u.losses}</td>
      <td>${u.totpEnabled ? '<span class="badge ok">On</span>' : '<span class="muted">-</span>'}</td>
      <td class="muted" style="font-size:12px">${u.hasPassword ? 'pw' : ''}${u.hasPassword && u.googleLinked ? ' + ' : ''}${u.googleLinked ? 'google' : ''}</td>
      <td style="white-space:nowrap">${u.approved ? '' : '<button class="btn-sm btn-green" data-act="approve">Approve</button> '}<button class="btn-sm" data-act="edit">Edit</button> <button class="btn-sm btn-ghost" data-act="more">&#8943;</button></td></tr>`).join('') || '<tr><td colspan="10" class="muted">No users</td></tr>';
    tb.querySelectorAll('button[data-act]').forEach(b => b.addEventListener('click', () => {
      const u = users.find(x => x.id === Number(b.closest('tr').dataset.id));
      if (b.dataset.act === 'approve') patch(u.id, { approved: true }, 'Approved ' + u.displayName);
      if (b.dataset.act === 'edit') editModal(u);
      if (b.dataset.act === 'more') moreModal(u);
    }));
  }

  async function patch(id, body, msg) {
    try { await api('/api/admin/users/' + id, { method: 'PATCH', body }); if (msg) toast(msg); await renderUsers(); if (id === ctx.me.id) { const r = await api('/api/me'); ctx.onMe(r.user); } return true; }
    catch (e) { toast(e.message, true); return false; }
  }

  function editModal(u) {
    const m = modal(`<h2>Edit ${esc(u.displayName)}</h2>
      <div class="grid2" style="gap:0 12px">
        <div><label>Display name</label><input id="eName" maxlength="24" value="${esc(u.displayName)}"></div>
        <div><label>Username</label><input id="eUser" maxlength="24" value="${esc(u.username)}"></div>
        <div><label>Level</label><input id="eLevel" type="number" min="1" max="999" value="${u.level}"></div>
        <div><label>XP</label><input id="eXp" type="number" min="0" value="${u.xp}"></div>
        <div><label>Coins</label><input id="eCoins" type="number" min="0" value="${u.coins}"></div>
        <div><label>Role</label><select id="eRole"><option value="user"${u.isAdmin ? '' : ' selected'}>User</option><option value="admin"${u.isAdmin ? ' selected' : ''}>Admin</option></select></div>
        <div><label>Wins</label><input id="eWins" type="number" min="0" value="${u.wins}"></div>
        <div><label>Losses</label><input id="eLosses" type="number" min="0" value="${u.losses}"></div>
        <div><label>Co-op wins</label><input id="eCoop" type="number" min="0" value="${u.coopWins}"></div>
        <div><label>Equipped cue</label><select id="eEquip">${C.CUES.map(c => `<option value="${c.id}"${u.equippedCue === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      </div>
      <label>Owned cues</label><div class="row" style="flex-wrap:wrap;gap:4px 14px">${C.CUES.map(c => `<label class="toggle" style="flex:none;margin:4px 0"><input type="checkbox" class="eCue" value="${c.id}"${u.cues.includes(c.id) ? ' checked' : ''}${c.id === 'standard' ? ' disabled' : ''}> ${esc(c.name)}</label>`).join('')}</div>
      <label class="toggle"><input type="checkbox" id="eApproved"${u.approved ? ' checked' : ''}> Approved (can play)</label>
      <p class="muted" style="font-size:12px">Changing the level sets XP to the start of that level.</p>
      <div class="actions"><button class="btn-ghost" id="eCancel">Cancel</button><button class="btn-gold" id="eSave">Save</button></div>`);
    const lvl0 = u.level, xp0 = u.xp;
    q('#eCancel', m).addEventListener('click', () => m.close());
    q('#eSave', m).addEventListener('click', async () => {
      const cues = [...m.querySelectorAll('.eCue')].filter(x => x.checked).map(x => x.value);
      const equip = q('#eEquip', m).value;
      if (!cues.includes(equip)) cues.push(equip);
      const body = {
        displayName: q('#eName', m).value, username: q('#eUser', m).value, coins: Number(q('#eCoins', m).value),
        wins: Number(q('#eWins', m).value), losses: Number(q('#eLosses', m).value), coopWins: Number(q('#eCoop', m).value),
        role: q('#eRole', m).value, approved: q('#eApproved', m).checked, cues, equippedCue: equip
      };
      const lvl = Number(q('#eLevel', m).value), xp = Number(q('#eXp', m).value);
      if (xp !== xp0) body.xp = xp;
      if (lvl !== lvl0) body.level = lvl;
      if (await patch(u.id, body, 'Saved ' + body.displayName)) m.close();
    });
  }

  function moreModal(u) {
    const self = u.id === ctx.me.id;
    const m = modal(`<h2>${esc(u.displayName)} <span class="muted" style="font-size:14px">@${esc(u.username)}</span></h2>
      <div style="display:grid;gap:8px">
        <button id="mReset">Reset password</button>
        <button id="mReset2fa" ${u.totpEnabled ? '' : 'disabled'}>Reset 2FA</button>
        ${self ? '' : '<button id="mLogout" class="btn-ghost">Sign out everywhere</button>'}
        ${u.approved && !self ? '<button id="mRevoke" class="btn-ghost">Revoke approval</button>' : ''}
        ${self ? '' : '<button id="mDelete" class="btn-red">Remove user</button>'}
      </div><div class="actions"><button class="btn-ghost" id="mClose">Close</button></div>`);
    q('#mClose', m).addEventListener('click', () => m.close());
    q('#mReset', m).addEventListener('click', () => {
      m.close();
      const r = modal(`<h2>Reset password</h2><p class="muted">For <b>${esc(u.username)}</b>. Leave empty to generate a random password. ${self ? '' : 'The user will be signed out.'}</p>
        <label>New password</label><input id="rpPw" type="text" minlength="8" placeholder="(generate)"><div class="actions"><button class="btn-ghost" id="rpCancel">Cancel</button><button class="btn-gold" id="rpGo">Reset</button></div>`);
      q('#rpCancel', r).addEventListener('click', () => r.close());
      q('#rpGo', r).addEventListener('click', async () => {
        try {
          const res = await api(`/api/admin/users/${u.id}/reset-password`, { method: 'POST', body: { password: q('#rpPw', r).value } });
          r.close();
          const done = modal(`<h2>Password reset</h2><p>New password for <b>${esc(res.username)}</b>:</p><div class="code-big" style="font-size:22px;letter-spacing:1px">${esc(res.password)}</div><p class="muted">Share it securely. It will not be shown again.</p><div class="actions"><button class="btn-gold" id="dOk">Done</button></div>`);
          q('#dOk', done).addEventListener('click', () => done.close());
          renderUsers();
        } catch (e) { toast(e.message, true); }
      });
    });
    q('#mReset2fa', m).addEventListener('click', async () => { try { await api(`/api/admin/users/${u.id}/reset-2fa`, { method: 'POST' }); toast('2FA reset'); m.close(); renderUsers(); } catch (e) { toast(e.message, true); } });
    if (q('#mLogout', m)) q('#mLogout', m).addEventListener('click', async () => { try { await api(`/api/admin/users/${u.id}/logout`, { method: 'POST' }); toast('Signed out'); m.close(); renderUsers(); } catch (e) { toast(e.message, true); } });
    if (q('#mRevoke', m)) q('#mRevoke', m).addEventListener('click', () => { m.close(); patch(u.id, { approved: false }, 'Approval revoked'); });
    if (q('#mDelete', m)) q('#mDelete', m).addEventListener('click', () => {
      m.close();
      const c = modal(`<h2>Remove ${esc(u.displayName)}?</h2><p class="muted">This permanently deletes the account. This cannot be undone.</p><div class="actions"><button class="btn-ghost" id="cNo">Cancel</button><button class="btn-red" id="cYes">Remove</button></div>`);
      q('#cNo', c).addEventListener('click', () => c.close());
      q('#cYes', c).addEventListener('click', async () => { try { await api('/api/admin/users/' + u.id, { method: 'DELETE' }); toast('User removed'); c.close(); renderUsers(); } catch (e) { toast(e.message, true); } });
    });
  }

  function addUserModal() {
    const m = modal(`<h2>Add user</h2>
      <label>Username</label><input id="aUser" maxlength="24"><label>Display name</label><input id="aName" maxlength="24">
      <label>Password</label><input id="aPw" type="text" minlength="8">
      <label>Role</label><select id="aRole"><option value="user">User</option><option value="admin">Admin</option></select>
      <label class="toggle"><input type="checkbox" id="aApproved" checked> Approved</label>
      <div class="actions"><button class="btn-ghost" id="aCancel">Cancel</button><button class="btn-green" id="aGo">Create</button></div>`);
    q('#aCancel', m).addEventListener('click', () => m.close());
    q('#aGo', m).addEventListener('click', async () => {
      try {
        await api('/api/admin/users', { method: 'POST', body: { username: q('#aUser', m).value.trim(), displayName: q('#aName', m).value.trim() || undefined, password: q('#aPw', m).value, role: q('#aRole', m).value, approved: q('#aApproved', m).checked } });
        toast('User created'); m.close(); renderUsers();
      } catch (e) { toast(e.message, true); }
    });
  }

  // ---------- settings ----------
  async function renderSettings() {
    const body = q('#admBody');
    let s;
    try { s = (await api('/api/admin/settings')).settings; } catch (e) { return toast(e.message, true); }
    body.innerHTML = `<div class="grid2">
      <div class="card"><h3 style="margin-top:0">Google Sign-In (SSO)</h3>
        <p class="muted" style="font-size:13px">Create an OAuth 2.0 Client ID (type <b>Web application</b>) in Google Cloud Console &rarr; APIs &amp; Services &rarr; Credentials, and add this <b>Authorized redirect URI</b>:</p>
        <code id="sRedirect">${esc(s.googleRedirectUri)}</code>
        <label>Client ID</label><input id="sCid" value="${esc(s.googleClientId)}" placeholder="xxxx.apps.googleusercontent.com" autocomplete="off">
        <label>Client secret</label><input id="sSecret" type="password" placeholder="${s.googleClientSecretSet ? '******** (saved - leave empty to keep)' : 'GOCSPX-...'}" autocomplete="new-password">
        ${s.googleClientSecretSet ? '<label class="toggle"><input type="checkbox" id="sClear"> Remove saved secret</label>' : ''}
        <label>Public base URL <span class="muted">(optional, e.g. https://pool.example.com)</span></label><input id="sBase" value="${esc(s.publicBaseUrl)}" placeholder="auto-detect from request">
        <p class="muted" style="font-size:13px">Status: ${s.googleClientId && s.googleClientSecretSet ? '<span class="badge ok">Enabled</span>' : '<span class="badge off">Not configured</span>'}</p>
      </div>
      <div class="card"><h3 style="margin-top:0">General</h3>
        <label class="toggle"><input type="checkbox" id="sLanding"${s.landingEnabled ? ' checked' : ''}> Show landing page at <code>/</code></label>
        <label class="toggle"><input type="checkbox" id="sReg"${s.registrationEnabled ? ' checked' : ''}> Allow new sign-ups (need approval)</label>
        <label>Starting coins for new players</label><input id="sCoins" type="number" min="0" value="${s.startingCoins}">
        <label class="toggle"><input type="checkbox" id="sBots"${s.botsEnabled ? ' checked' : ''}> Computer opponents when no one else is available</label>
        <label>Seconds to search before a computer player joins</label><input id="sBotWait" type="number" min="1" max="300" value="${s.botWaitSeconds}">
      </div></div>
      <div style="margin-top:14px;text-align:right"><button class="btn-gold" id="sSave">Save settings</button></div>`;
    q('#sSave').addEventListener('click', async () => {
      const b = { googleClientId: q('#sCid').value, publicBaseUrl: q('#sBase').value, landingEnabled: q('#sLanding').checked, registrationEnabled: q('#sReg').checked, startingCoins: Number(q('#sCoins').value), botsEnabled: q('#sBots').checked, botWaitSeconds: Number(q('#sBotWait').value) };
      const sec = q('#sSecret').value; if (sec) b.googleClientSecret = sec;
      if (q('#sClear') && q('#sClear').checked) b.clearGoogleSecret = true;
      try { await api('/api/admin/settings', { method: 'PUT', body: b }); toast('Settings saved'); renderSettings(); } catch (e) { toast(e.message, true); }
    });
  }

  // ---------- matches ----------
  async function renderMatches() {
    const body = q('#admBody');
    try {
      const { matches } = await api('/api/admin/matches');
      body.innerHTML = `<div class="card scroll-x"><table class="list"><thead><tr><th>Mode</th><th>Players</th><th>Pot</th><th>Shots</th><th>Started</th><th></th></tr></thead><tbody>${matches.map(m => `<tr data-id="${esc(m.id)}"><td>${m.mode === 'coop' ? 'Co-op' : esc((C.getTable(m.tableId) || {}).name || m.tableId)}</td><td>${m.players.map(p => esc(p.name) + (p.bot ? ' <span class="badge">computer</span>' : '') + (p.connected ? '' : ' (dc)')).join(' vs ')}</td><td><span class="coin">${fmt(m.pot)}</span></td><td>${m.shots}</td><td class="muted">${new Date(m.createdAt).toLocaleTimeString()}</td><td><button class="btn-sm btn-red" data-end>End &amp; refund</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No live matches</td></tr>'}</tbody></table></div>`;
      body.querySelectorAll('[data-end]').forEach(b => b.addEventListener('click', async () => {
        try { await api(`/api/admin/matches/${encodeURIComponent(b.closest('tr').dataset.id)}/end`, { method: 'POST' }); toast('Match ended, fees refunded'); renderMatches(); } catch (e) { toast(e.message, true); }
      }));
    } catch (e) { toast(e.message, true); }
  }

  // ---------- audit ----------
  async function renderAudit() {
    const body = q('#admBody');
    try {
      const { entries } = await api('/api/admin/audit');
      body.innerHTML = `<div class="card scroll-x"><table class="list"><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead><tbody>${entries.map(e => `<tr><td class="muted" style="white-space:nowrap">${new Date(e.at).toLocaleString()}</td><td>${esc(e.actor || '-')}</td><td><code>${esc(e.action)}</code></td><td>${esc(e.target || '')}</td><td class="muted" style="font-size:12px">${esc(e.detail || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Empty</td></tr>'}</tbody></table></div>`;
    } catch (e) { toast(e.message, true); }
  }

  window.AdminPanel = { render, refresh };
})();
