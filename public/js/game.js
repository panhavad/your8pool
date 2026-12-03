/* Pool table renderer + input controller (online matches, offline practice and landing-page demo).
 * Rendering: a pre-rendered 3D-shaded table layer + per-pixel shaded balls whose 3D orientation
 * follows rolling-without-slipping, so numbers and stripes roll realistically over the sphere. */
(function () {
  'use strict';
  const P = window.PoolPhysics, Rules = window.PoolRules;
  const W = P.W, H = P.H, R = P.R, JL = P.JL, CG = P.CG, SG = P.SG;
  const M = 70; // wooden rail margin around the cushions (world units)
  const COLORS = { 0: '#f4f1e8', 1: '#f2b705', 2: '#1747b8', 3: '#d12b1f', 4: '#5a2a9c', 5: '#ef6a10', 6: '#0d7a3a', 7: '#7a1a1a', 8: '#121212' };
  const ballColor = id => COLORS[id > 8 ? id - 8 : id];
  const LAMPS = [{ x: W * 0.27, y: H / 2 }, { x: W * 0.73, y: H / 2 }];
  const LAMP_H = 650;
  const STRIKE_MS = 110;
  const hexRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const shade = (hex, amt) => { const [r, g, b] = hexRgb(hex); const c = v => Math.max(0, Math.min(255, Math.round(v + amt))); return `rgb(${c(r)},${c(g)},${c(b)})`; };

  // ---------------- sound: filtered noise bursts (no audio assets) ----------------
  let actx = null, noiseBuf = null;
  function audio() {
    if (!actx) {
      try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
      noiseBuf = actx.createBuffer(1, actx.sampleRate * 0.3, actx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function knock(freq, q, dur, vol, type) {
    const a = actx; if (!a || vol < 0.01) return;
    const src = a.createBufferSource(); src.buffer = noiseBuf;
    const f = a.createBiquadFilter(); f.type = type || 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = a.createGain(); const t = a.currentTime;
    g.gain.setValueAtTime(Math.min(0.9, vol), t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(f); f.connect(g); g.connect(a.destination); src.start(t); src.stop(t + dur + 0.02);
  }
  const SFX = {
    ball: s => knock(3200 + Math.random() * 900, 4, 0.06, Math.min(0.8, s / 1800)),
    rail: s => knock(260, 1.2, 0.12, Math.min(0.5, s / 2800), 'lowpass'),
    pocket: () => { knock(140, 1, 0.25, 0.55, 'lowpass'); setTimeout(() => knock(900, 3, 0.12, 0.15), 90); },
    cue: p => knock(1800, 2, 0.05, 0.25 + p * 0.5)
  };

  // ---------------- 3x3 orientation helpers (row-major) ----------------
  function rotApply(Mx, ax, ay, ang) {
    const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
    // rotation about unit axis (ax, ay, 0)
    const r00 = c + ax * ax * t, r01 = ax * ay * t, r02 = ay * s;
    const r10 = ay * ax * t, r11 = c + ay * ay * t, r12 = -ax * s;
    const r20 = -ay * s, r21 = ax * s, r22 = c;
    const m = Mx.slice();
    for (let j = 0; j < 3; j++) {
      Mx[j] = r00 * m[j] + r01 * m[3 + j] + r02 * m[6 + j];
      Mx[3 + j] = r10 * m[j] + r11 * m[3 + j] + r12 * m[6 + j];
      Mx[6 + j] = r20 * m[j] + r21 * m[3 + j] + r22 * m[6 + j];
    }
    orthonormalize(Mx);
  }
  function orthonormalize(m) {
    // Gram-Schmidt on columns
    let x0 = m[0], x1 = m[3], x2 = m[6]; let l = Math.hypot(x0, x1, x2); x0 /= l; x1 /= l; x2 /= l;
    let y0 = m[1], y1 = m[4], y2 = m[7]; const d = x0 * y0 + x1 * y1 + x2 * y2; y0 -= d * x0; y1 -= d * x1; y2 -= d * x2;
    l = Math.hypot(y0, y1, y2); y0 /= l; y1 /= l; y2 /= l;
    const z0 = x1 * y2 - x2 * y1, z1 = x2 * y0 - x0 * y2, z2 = x0 * y1 - x1 * y0;
    m[0] = x0; m[3] = x1; m[6] = x2; m[1] = y0; m[4] = y1; m[7] = y2; m[2] = z0; m[5] = z1; m[8] = z2;
  }
  function initialOrientation(id) {
    const m = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const rnd = P.mulberry32(id * 7919 + 13);
    // random in-plane turn of the number + a slight tilt, like a hand-racked set
    const a = (rnd() - 0.5) * 1.6, c = Math.cos(a), s = Math.sin(a);
    const z = [c, -s, 0, s, c, 0, 0, 0, 1];
    for (let i = 0; i < 9; i++) m[i] = z[i];
    rotApply(m, 1, 0, (rnd() - 0.5) * 0.5);
    return m;
  }

  // ---------------- per-pixel ball shader ----------------
  class BallArt {
    constructor() { this.r = 0; this.cache = new Map(); this.glyphs = new Map(); this.G = 48; }
    resize(rPx) {
      rPx = Math.max(5, rPx);
      if (Math.abs(rPx - this.r) < 0.05) return;
      this.r = rPx; this.S = Math.ceil(rPx * 2) + 2; this.cache.clear();
    }
    glyph(id) {
      let g = this.glyphs.get(id);
      if (g) return g;
      const G = this.G, c = document.createElement('canvas'); c.width = c.height = G;
      const x = c.getContext('2d');
      x.fillStyle = '#000'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.font = `bold ${id > 9 ? 25 : 31}px "Segoe UI", Arial, sans-serif`;
      x.save(); x.translate(G / 2, G / 2 + 2); if (id > 9) x.scale(0.86, 1); x.fillText(String(id), 0, 0); x.restore();
      const d = x.getImageData(0, 0, G, G).data;
      g = new Uint8Array(G * G);
      for (let i = 0; i < G * G; i++) g[i] = d[i * 4 + 3];
      this.glyphs.set(id, g);
      return g;
    }
    sprite(id, Mx, bx, by, felt) {
      let e = this.cache.get(id);
      if (!e) {
        const c = document.createElement('canvas'); c.width = c.height = this.S;
        const ctx = c.getContext('2d');
        e = { c, ctx, img: ctx.createImageData(this.S, this.S), key: '' };
        this.cache.set(id, e);
      }
      let key = Math.round(bx / 12) + ',' + Math.round(by / 12);
      for (let i = 0; i < 9; i++) key += ',' + Math.round(Mx[i] * 500);
      if (e.key !== key) { e.key = key; this.paint(e.img.data, id, Mx, bx, by, felt); e.ctx.putImageData(e.img, 0, 0); }
      return e.c;
    }
    paint(data, id, Mx, bx, by, felt) {
      const S = this.S, r = this.r, c = S / 2, G = this.G;
      const base = hexRgb(ballColor(id)), white = [247, 245, 238], ink = [18, 18, 18];
      const glyph = id > 0 ? this.glyph(id) : null;
      const SIN_D = 0.5, COS_D = Math.sqrt(1 - SIN_D * SIN_D), BAND = 0.6;
      const Ls = LAMPS.map(l => { const x = l.x - bx, y = l.y - by, z = LAMP_H, n = Math.hypot(x, y, z); return [x / n, y / n, z / n]; });
      const Hs = Ls.map(L => { const n = Math.hypot(L[0], L[1], L[2] + 1); return [L[0] / n, L[1] / n, (L[2] + 1) / n]; });
      const fr = felt[0], fg = felt[1], fb = felt[2];
      for (let py = 0; py < S; py++) {
        const ny = (py + 0.5 - c) / r;
        for (let px = 0; px < S; px++) {
          const nx = (px + 0.5 - c) / r;
          const i4 = (py * S + px) * 4;
          const d2 = nx * nx + ny * ny;
          let cov = r - Math.sqrt(d2) * r + 0.5;
          if (cov <= 0) { data[i4 + 3] = 0; continue; }
          if (cov > 1) cov = 1;
          const nz = d2 < 1 ? Math.sqrt(1 - d2) : 0;
          // surface normal in ball-local coordinates
          const lx = Mx[0] * nx + Mx[3] * ny + Mx[6] * nz;
          const ly = Mx[1] * nx + Mx[4] * ny + Mx[7] * nz;
          const lz = Mx[2] * nx + Mx[5] * ny + Mx[8] * nz;
          let cr, cg, cb;
          if (id === 0) { cr = white[0]; cg = white[1]; cb = white[2]; }
          else {
            let t = 1; // 1 = ball colour, 0 = white
            if (id > 8) { const a = ly < 0 ? -ly : ly; t = (BAND - a) * 40 + 0.5; t = t < 0 ? 0 : t > 1 ? 1 : t; }
            cr = white[0] + (base[0] - white[0]) * t; cg = white[1] + (base[1] - white[1]) * t; cb = white[2] + (base[2] - white[2]) * t;
            const az = lz < 0 ? -lz : lz;
            if (az > COS_D - 0.02) {
              let k = (az - COS_D) * 60 + 0.5; k = k < 0 ? 0 : k > 1 ? 1 : k; // number disk edge
              let dr = white[0], dg = white[1], db = white[2];
              const u = (lz > 0 ? lx : -lx) / SIN_D, v = ly / SIN_D;
              const gx = ((u + 1) * 0.5 * G) | 0, gy = ((v + 1) * 0.5 * G) | 0;
              if (gx >= 0 && gx < G && gy >= 0 && gy < G) {
                const a = glyph[gy * G + gx] / 255;
                dr += (ink[0] - dr) * a; dg += (ink[1] - dg) * a; db += (ink[2] - db) * a;
              }
              cr += (dr - cr) * k; cg += (dg - cg) * k; cb += (db - cb) * k;
            }
          }
          // lighting: two overhead lamps, Blinn-Phong + edge darkening + felt bounce
          let diff = 0, spec = 0, sheen = 0;
          for (let k = 0; k < 2; k++) {
            const L = Ls[k], Hh = Hs[k];
            const nd = nx * L[0] + ny * L[1] + nz * L[2]; if (nd > 0) diff += nd * 0.55;
            let h = nx * Hh[0] + ny * Hh[1] + nz * Hh[2];
            if (h > 0) { let s = h * h; s *= s; s *= s; sheen += s; s *= s; s *= s; s *= s; spec += s; }
          }
          const ao = 0.55 + 0.45 * nz;
          const lum = (0.3 + 0.8 * diff) * ao;
          const bounce = (ny > 0 ? ny : 0) * (1 - nz) * 0.22;
          const hi = spec * 235 + sheen * 18;
          let R_ = cr * lum + fr * bounce + hi, G_ = cg * lum + fg * bounce + hi, B_ = cb * lum + fb * bounce + hi;
          data[i4] = R_ > 255 ? 255 : R_; data[i4 + 1] = G_ > 255 ? 255 : G_; data[i4 + 2] = B_ > 255 ? 255 : B_;
          data[i4 + 3] = cov * 255;
        }
      }
    }
  }

  // ---------------- game controller ----------------
  class PoolGame {
    constructor(opts) {
      this.canvas = opts.canvas;
      this.ctx = this.canvas.getContext('2d');
      this.powerTrack = opts.powerTrack || null;
      this.spinPad = opts.spinPad || null;
      this.fineTune = opts.fineTune || null;
      this.demo = !!opts.demo;
      this.cb = opts;
      this.state = null; this.myIndex = 0; this.local = false; this.cue = { aim: 1, power: 1, spin: 1, color: '#c8a165', butt: '#2b1a0e', tip: '#eee' };
      this.angle = Math.PI; this.power = 0; this.spin = { x: 0, y: 0 }; this.calledPocket = null;
      this.anim = null; this.remoteAim = null; this.dragging = null; this.cuePos = null; this.lastAimSent = 0;
      this.muted = !!opts.muted;
      this.felt = '#1d7a48'; this.plate = '';
      this.art = new BallArt();
      this.view = new Map(); // id -> {x, y, potted, M}
      this.drops = [];
      this.after = null; // cue follow-through animation
      if (!this.demo) this._bind();
      this._resize();
      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(this.canvas.parentElement);
      const loop = () => { this.raf = requestAnimationFrame(loop); if (!document.hidden) this._frame(); };
      this.raf = requestAnimationFrame(loop);
      // rAF does not run in background tabs: finish pending shots instantly so turn/result state stays current
      this._bg = setInterval(() => {
        const a = this.anim;
        if (!document.hidden || !a) return;
        while (!a.sim.isDone()) a.sim.step();
        a.sounds.length = 0;
        this._finishAnim();
      }, 300);
    }

    setTable({ felt, plate }) {
      if (felt) this.felt = felt;
      this.plate = plate || '';
      this.tableLayer = null;
    }

    load({ state, myIndex, local, cue, players }) {
      this.state = state; this.myIndex = myIndex || 0; this.local = !!local; this.cue = cue || this.cue;
      this.players = players || [];
      this.anim = null; this.after = null; this.remoteAim = null; this.power = 0; this.spin = { x: 0, y: 0 }; this.calledPocket = null;
      this.view.clear(); this.drops = [];
      this._resetCuePos(); this._aimAtRack(); this._syncPowerUi(); this._syncSpinUi(); this._resize();
    }

    setState(state) {
      if (!this.anim) { this.state = state; this._resetCuePos(); this.calledPocket = null; }
      else this.anim.final = state;
    }

    isMyTurn() { return !this.demo && !!this.state && !this.state.over && !this.anim && (this.local || this.state.turn === this.myIndex); }
    needsCall() { return !!this.state && Rules.needsCall(this.state, this.state.turn); }

    _resetCuePos() {
      const cue = this.state && this.state.balls.find(b => b.id === 0);
      this.cuePos = cue ? { x: cue.x, y: cue.y } : null;
    }
    _aimAtRack() {
      if (!this.cuePos) return;
      const cp = this.cuePos;
      const t = this.state.balls.filter(b => b.id !== 0 && !b.potted).sort((a, b) => ((a.x - cp.x) ** 2 + (a.y - cp.y) ** 2) - ((b.x - cp.x) ** 2 + (b.y - cp.y) ** 2))[0];
      if (t) this.angle = Math.atan2(t.y - cp.y, t.x - cp.x);
    }

    /** Animate a shot exactly as the server simulated it, then snap to the authoritative final state. */
    playShot({ startBalls, prepared, state }) {
      if (this.anim) this._finishAnim();
      const sounds = [];
      const sim = P.createSim(startBalls, prepared, { onEvent: e => sounds.push(e) });
      const now = performance.now();
      const cueStart = startBalls.find(b => b.id === 0);
      const cx = prepared.cueX != null ? prepared.cueX : cueStart.x, cy = prepared.cueY != null ? prepared.cueY : cueStart.y;
      const speed = Math.hypot(prepared.vx, prepared.vy);
      const pull = Math.max(0.05, Math.min(1, (speed - P.MIN_SPEED) / (P.MAX_SPEED - P.MIN_SPEED)));
      const shooter = this.players && this.state ? this.players[this.state.turn] : null;
      this.anim = { sim, start: now + STRIKE_MS, steps: 0, final: state, sounds, struck: false,
        strike: { t0: now, x: cx, y: cy, angle: Math.atan2(prepared.vy, prepared.vx), pull, cue: (shooter && shooter.cue) || this.cue } };
      // show the cue ball at its placed position before the strike
      const v = this.view.get(0); if (v) { v.x = cx; v.y = cy; }
      this.remoteAim = null; this.power = 0; this.calledPocket = null; this._syncPowerUi();
      if (!this.muted) audio();
    }

    _finishAnim() {
      const a = this.anim; if (!a) return;
      this.anim = null;
      this.state = a.final;
      this._resetCuePos();
      this.spin = { x: 0, y: 0 }; this._syncSpinUi();
      if (this.cb.onAnimEnd) this.cb.onAnimEnd(this.state);
    }

    setRemoteAim(aim) { this.remoteAim = Object.assign(this.remoteAim || {}, aim, { at: performance.now() }); }

    // ---------------- input ----------------
    _toWorld(e) {
      const r = this.canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) / this.scale - M, y: (e.clientY - r.top) / this.scale - M };
    }
    _pocketAt(p) {
      for (let k = 0; k < P.POCKETS.length; k++) { const q = P.POCKETS[k]; if (Math.hypot(p.x - q.x, p.y - q.y) < q.r + 26) return k; }
      return -1;
    }
    _bind() {
      const c = this.canvas;
      c.addEventListener('pointerdown', e => {
        if (!this.isMyTurn() || !this.cuePos) return;
        audio();
        const p = this._toWorld(e);
        if (this.needsCall()) {
          const k = this._pocketAt(p);
          if (k >= 0) { this.calledPocket = k; this._sendAim(true); if (this.cb.onCall) this.cb.onCall(k); return; }
        }
        c.setPointerCapture(e.pointerId);
        if (this.state.ballInHand && Math.hypot(p.x - this.cuePos.x, p.y - this.cuePos.y) < R * 2.6) { this.dragging = 'cue'; this._moveCue(p); }
        else { this.dragging = 'aim'; this._aimTo(p); }
      });
      c.addEventListener('pointermove', e => {
        const p = this._toWorld(e);
        this.hoverPocket = this.isMyTurn() && this.needsCall() ? this._pocketAt(p) : -1;
        if (!this.dragging) return;
        if (this.dragging === 'cue') this._moveCue(p); else this._aimTo(p);
      });
      const end = () => { this.dragging = null; };
      c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
      c.addEventListener('wheel', e => { if (!this.isMyTurn()) return; e.preventDefault(); this.angle += (e.deltaY > 0 ? 1 : -1) * (e.shiftKey ? 0.01 : 0.0015); this._sendAim(); }, { passive: false });
      window.addEventListener('keydown', e => {
        if (!this.isMyTurn() || e.target.tagName === 'INPUT') return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { this.angle += (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 0.01 : 0.002); this._sendAim(); e.preventDefault(); }
      });

      const pt = this.powerTrack;
      if (pt) {
        const setPower = e => {
          const r = pt.getBoundingClientRect();
          this.power = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
          this._syncPowerUi(); this._sendAim();
        };
        pt.addEventListener('pointerdown', e => { if (!this.isMyTurn()) return; audio(); pt.setPointerCapture(e.pointerId); this.powerDrag = true; setPower(e); });
        pt.addEventListener('pointermove', e => { if (this.powerDrag) setPower(e); });
        pt.addEventListener('pointerup', () => {
          if (!this.powerDrag) return;
          this.powerDrag = false;
          if (this.power > 0.03 && this.isMyTurn()) this.shoot();
          else { this.power = 0; this._syncPowerUi(); }
        });
        pt.addEventListener('pointercancel', () => { this.powerDrag = false; this.power = 0; this._syncPowerUi(); });
      }

      const sp = this.spinPad;
      if (sp) {
        const setSpin = e => {
          const r = sp.getBoundingClientRect();
          let x = ((e.clientX - r.left) / r.width) * 2 - 1, y = ((e.clientY - r.top) / r.height) * 2 - 1;
          const m = Math.hypot(x, y); if (m > 0.8) { x *= 0.8 / m; y *= 0.8 / m; }
          this.spin = { x: x / 0.8, y: -y / 0.8 };
          this._syncSpinUi();
        };
        sp.addEventListener('pointerdown', e => { sp.setPointerCapture(e.pointerId); this.spinDrag = true; setSpin(e); });
        sp.addEventListener('pointermove', e => { if (this.spinDrag) setSpin(e); });
        sp.addEventListener('pointerup', () => { this.spinDrag = false; this._sendAim(true); });
      }

      // fine-tune wheel: precise aim rotation (like the aiming wheel in the original)
      const ft = this.fineTune;
      if (ft) {
        let lastY = 0, off = 0;
        const axisPos = e => (ft.clientWidth > ft.clientHeight ? e.clientX : e.clientY);
        ft.addEventListener('pointerdown', e => { if (!this.isMyTurn()) return; ft.setPointerCapture(e.pointerId); this.ftDrag = true; lastY = axisPos(e); });
        ft.addEventListener('pointermove', e => {
          if (!this.ftDrag) return;
          const p = axisPos(e), dy = p - lastY; lastY = p;
          this.angle += dy * 0.0007; off += dy;
          ft.style.backgroundPosition = ft.clientWidth > ft.clientHeight ? `${off}px 0` : `0 ${off}px`;
          this._sendAim();
        });
        const stop = () => { this.ftDrag = false; this._sendAim(true); };
        ft.addEventListener('pointerup', stop); ft.addEventListener('pointercancel', stop);
      }
    }
    resetSpin() { this.spin = { x: 0, y: 0 }; this._syncSpinUi(); }

    _aimTo(p) {
      const a = Math.atan2(p.y - this.cuePos.y, p.x - this.cuePos.x);
      if (isFinite(a)) { this.angle = a; this._sendAim(); }
    }
    _moveCue(p) {
      const x = Math.max(R, Math.min(this.state.kitchen ? P.KITCHEN_X : W - R, p.x));
      const y = Math.max(R, Math.min(H - R, p.y));
      if (P.isValidCuePlacement(this.state.balls, x, y, this.state.kitchen)) { this.cuePos = { x, y }; this._sendAim(true); }
    }
    _sendAim(force) {
      const now = performance.now();
      if (!force && now - this.lastAimSent < 50) return;
      this.lastAimSent = now;
      if (this.cb.onAim && !this.local && this.cuePos) this.cb.onAim({ angle: this.angle, power: this.power, cueX: this.cuePos.x, cueY: this.cuePos.y, spinX: this.spin.x, spinY: this.spin.y, pocket: this.calledPocket == null ? -1 : this.calledPocket });
    }

    shoot(override) {
      const shot = Object.assign({ angle: this.angle, power: this.power, spinX: this.spin.x, spinY: this.spin.y }, override || {});
      if (this.state.ballInHand) { shot.cueX = this.cuePos.x; shot.cueY = this.cuePos.y; }
      if (this.needsCall()) {
        if (this.calledPocket == null) { this.power = 0; this._syncPowerUi(); if (this.cb.onNeedCall) this.cb.onNeedCall(); return; }
        shot.calledPocket = this.calledPocket;
      }
      if (this.local) {
        const prepared = P.prepareShot(shot, this.cue);
        const startBalls = this.state.balls.map(b => ({ ...b }));
        const final = Rules.applyShot(this.state, P.simulate(startBalls, prepared), { calledPocket: shot.calledPocket });
        this.playShot({ startBalls, prepared, state: final });
      } else if (this.cb.onShot) {
        this.cb.onShot(shot, () => { this.power = 0; this._syncPowerUi(); });
      }
    }

    _syncPowerUi() {
      if (!this.powerTrack) return;
      const fill = this.powerTrack.querySelector('.fill'), cue = this.powerTrack.querySelector('.cueimg');
      if (fill) fill.style.height = (this.power * 100) + '%';
      if (cue) cue.style.transform = `translateY(${this.power * 72}%)`;
      const pct = this.powerTrack.parentElement.querySelector('.pct');
      if (pct) pct.textContent = Math.round(this.power * 100) + '%';
    }
    _syncSpinUi() {
      if (!this.spinPad) return;
      const dot = this.spinPad.querySelector('.dot');
      const w = this.spinPad.clientWidth / 2 || 40;
      dot.style.transform = `translate(${this.spin.x * 0.8 * w}px, ${-this.spin.y * 0.8 * w}px)`;
    }

    // ---------------- demo / attract mode (landing page) ----------------
    /** Picks a reasonable pot for the current shooter (used by the landing-page demo). */
    autoShot() {
      const st = this.state; if (!st || this.anim || st.over) return false;
      const cue = st.balls.find(b => b.id === 0);
      let best = null;
      for (const b of st.balls) {
        if (b.potted || b.id === 0 || (b.id === 8 && Rules.objectsLeft(st.balls) > 0)) continue;
        P.POCKETS.forEach((pk, k) => {
          const dx = pk.x - b.x, dy = pk.y - b.y, dl = Math.hypot(dx, dy);
          const gx = b.x - dx / dl * 2 * R, gy = b.y - dy / dl * 2 * R;
          const ax = gx - cue.x, ay = gy - cue.y, al = Math.hypot(ax, ay);
          const cut = (ax * dx + ay * dy) / (al * dl);
          if (cut < 0.5) return;
          const hit = P.raycast(st.balls, cue.x, cue.y, ax / al, ay / al);
          if (!hit || hit.type !== 'ball' || hit.ball.id !== b.id) return;
          const score = cut * 2 - (al + dl) / 1500;
          if (!best || score > best.score) best = { score, angle: Math.atan2(ay, ax), pocket: k, dist: al + dl };
        });
      }
      const angle = best ? best.angle : Math.random() * Math.PI * 2;
      this.angle = angle;
      const power = best ? Math.min(0.75, 0.22 + best.dist / 2600) : 0.5;
      const shot = { angle, power, spinX: 0, spinY: (Math.random() - 0.5) * 0.6 };
      if (st.isBreak) { shot.power = 1; shot.angle = Math.atan2(P.FOOT.y - cue.y + (Math.random() - 0.5) * 4, P.FOOT.x - cue.x); }
      const prepared = P.prepareShot(shot, this.cue);
      const startBalls = st.balls.map(x => ({ ...x }));
      const final = Rules.applyShot(st, P.simulate(startBalls, prepared));
      this.playShot({ startBalls, prepared, state: final });
      return true;
    }

    // ---------------- rendering ----------------
    _resize() {
      const holder = this.canvas.parentElement;
      const cssW = Math.max(300, holder.clientWidth || 800);
      const cssH = cssW * (H + 2 * M) / (W + 2 * M);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
      if (this.canvas.width === pw && this.canvas.height === ph && this.tableLayer) return;
      this.canvas.style.height = cssH + 'px';
      this.canvas.width = pw; this.canvas.height = ph;
      this.scale = cssW / (W + 2 * M);
      this.dpr = dpr;
      this.tableLayer = null;
      this.art.resize(R * this.scale * dpr);
      this._syncSpinUi();
    }

    _frame() {
      const now = performance.now();
      const a = this.anim;
      if (a) {
        if (now >= a.start) {
          if (!a.struck) {
            a.struck = true;
            if (!this.muted) SFX.cue(a.strike.pull);
            this.after = { t0: now, ...a.strike };
          }
          const target = Math.floor((now - a.start) / 1000 / P.DT);
          let n = 0;
          while (a.steps < target && !a.sim.isDone() && n < 2400) { a.sim.step(); a.steps++; n++; }
          if (!this.muted && a.sounds.length) {
            let played = 0;
            for (const e of a.sounds) { if (played++ > 4) break; if (SFX[e.type]) SFX[e.type](e.strength || 0); }
          }
          a.sounds.length = 0;
          if (a.sim.isDone()) this._finishAnim();
        }
      }
      if (this.demo && !this.anim && this.state && now > (this.nextDemo || 0)) {
        if (this.state.over || Rules.objectsLeft(this.state.balls) < 4) {
          this.load({ state: Rules.newGame('practice', Math.floor(Math.random() * 1e9)), local: true, cue: this.cue });
          this.nextDemo = now + 1500;
        } else { this.autoShot(); this.nextDemo = now + 1800; }
      }
      this._draw(now);
    }

    _currentBalls() { return this.anim ? this.anim.sim.balls : (this.state ? this.state.balls : []); }

    _updateView(balls, now) {
      const strikeHold = this.anim && now < this.anim.start;
      const mine = this.isMyTurn(), ra = this.remoteAim;
      for (const b of balls) {
        let v = this.view.get(b.id);
        let x = b.x, y = b.y;
        if (b.id === 0 && !this.anim && !b.potted) {
          if (mine && this.cuePos) { x = this.cuePos.x; y = this.cuePos.y; }
          else if (this.state.ballInHand && ra && ra.cueX != null) { x = ra.cueX; y = ra.cueY; }
        }
        if (b.id === 0 && strikeHold) { x = this.anim.strike.x; y = this.anim.strike.y; }
        if (!v) { v = { x, y, potted: b.potted, M: initialOrientation(b.id), vx: 0, vy: 0 }; this.view.set(b.id, v); continue; }
        if (b.potted && !v.potted) {
          // start the drop-into-pocket animation from the last visible position
          let k = 0, bd = Infinity;
          P.POCKETS.forEach((p, i) => { const d = (p.x - v.x) ** 2 + (p.y - v.y) ** 2; if (d < bd) { bd = d; k = i; } });
          this.drops.push({ id: b.id, x: v.x, y: v.y, k, t0: now, M: v.M.slice() });
          v.potted = true; continue;
        }
        if (!b.potted && v.potted) { v.potted = false; v.x = x; v.y = y; continue; }
        if (b.potted) continue;
        const dx = x - v.x, dy = y - v.y, d = Math.hypot(dx, dy);
        if (d > 1e-4 && d < 4 * R) rotApply(v.M, -dy / d, dx / d, d / R);
        v.vx = v.vx * 0.5 + dx * 0.5; v.vy = v.vy * 0.5 + dy * 0.5;
        v.x = x; v.y = y;
      }
    }

    _draw(now) {
      const g = this.ctx, s = this.scale * this.dpr;
      if (!this.tableLayer) this.tableLayer = this._renderTable();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, this.canvas.width, this.canvas.height);
      g.drawImage(this.tableLayer, 0, 0);
      g.setTransform(s, 0, 0, s, M * s, M * s);
      if (!this.state) return;
      const balls = this._currentBalls();
      this._updateView(balls, now);
      const feltRgb = hexRgb(this.felt);
      const myTurn = this.isMyTurn();

      if (!this.anim && this.state.ballInHand && myTurn) this._drawBallInHand(g);
      if (this.needsCall() && !this.state.over && !this.anim) this._drawPocketCall(g, now, myTurn);

      // shadows first (from both lamps), then pocket drops, then balls
      for (const [id, v] of this.view) if (!v.potted) this._drawShadow(g, v.x, v.y);
      this._drawDrops(g, now);
      const S = this.art.S, half = S / 2 / s, full = S / s;
      for (const [id, v] of this.view) {
        if (v.potted) continue;
        const sp = Math.hypot(v.vx, v.vy);
        if (sp > 6) {
          // short motion trail for fast balls (spacing capped so slow frames don't smear)
          const spr = this.art.sprite(id, v.M, v.x, v.y, feltRgb);
          const stp = Math.min(sp, R * 1.2) * 0.3, ux = v.vx / sp, uy = v.vy / sp;
          for (let k = 3; k >= 1; k--) {
            g.globalAlpha = 0.08 * (4 - k);
            g.drawImage(spr, v.x - ux * stp * k - half, v.y - uy * stp * k - half, full, full);
          }
          g.globalAlpha = 1;
        }
        this._drawBall(g, id, v, feltRgb);
      }

      if (this.state.over && !this.anim) return;
      const cueV = this.view.get(0);
      if (this.anim) { this._drawStrike(g, now); return; }
      if (this.after) this._drawStrike(g, now);
      if (!cueV || cueV.potted) return;
      if (myTurn) {
        this._drawGuide(g, this.cuePos.x, this.cuePos.y, this.angle);
        this._drawCue(g, this.cuePos.x, this.cuePos.y, this.angle, this.power, this.cue, 1);
      } else if (this.remoteAim && this.remoteAim.angle != null && !this.demo) {
        const ra = this.remoteAim;
        const opp = this.players[this.state.turn];
        this._drawCue(g, cueV.x, cueV.y, ra.angle, ra.power || 0, (opp && opp.cue) || this.cue, 0.9);
      }
    }

    _drawBall(g, id, v, feltRgb) {
      const s = this.scale * this.dpr, S = this.art.S;
      const spr = this.art.sprite(id, v.M, v.x, v.y, feltRgb);
      g.drawImage(spr, v.x - S / 2 / s, v.y - S / 2 / s, S / s, S / s);
    }

    _drawShadow(g, x, y) {
      // contact shadow + one soft shadow per lamp, cast away from the lamp
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.beginPath(); g.ellipse(x, y + 1.5, R * 0.85, R * 0.75, 0, 0, Math.PI * 2); g.fill();
      for (const l of LAMPS) {
        const dx = x - l.x, dy = y - l.y, dist = Math.hypot(dx, dy) || 1;
        const off = R * dist / (LAMP_H - R) * 1.6 + 2;
        const sx = x + dx / dist * off, sy = y + dy / dist * off;
        const grd = g.createRadialGradient(sx, sy, R * 0.2, sx, sy, R * 1.35);
        grd.addColorStop(0, 'rgba(0,0,0,0.28)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd;
        g.beginPath(); g.ellipse(sx, sy, R * 1.35 + off * 0.25, R * 1.2, Math.atan2(dy, dx), 0, Math.PI * 2); g.fill();
      }
    }

    _drawDrops(g, now) {
      const DUR = 380;
      this.drops = this.drops.filter(d => now - d.t0 < DUR);
      const s = this.scale * this.dpr;
      for (const d of this.drops) {
        if (!d.spr) d.spr = this._paintStatic(d.id, d.M, d.x, d.y);
        const p = Math.min(1, (now - d.t0) / DUR), e = p * p;
        const pk = P.POCKETS[d.k], m = Math.min(1, p * 1.6);
        const x = d.x + (pk.x - d.x) * m, y = d.y + (pk.y - d.y) * m;
        const sc = 1 - 0.45 * e, sz = this.art.S / s * sc;
        g.save();
        g.beginPath(); g.arc(pk.x, pk.y, pk.r + 7, 0, Math.PI * 2); g.clip();
        g.drawImage(d.spr, x - sz / 2, y - sz / 2, sz, sz);
        g.fillStyle = `rgba(0,0,0,${0.8 * e})`;
        g.beginPath(); g.arc(x, y, R * sc, 0, Math.PI * 2); g.fill();
        g.restore();
      }
    }
    _paintStatic(id, Mx, x, y) {
      const S = this.art.S, c = document.createElement('canvas'); c.width = c.height = S;
      const ctx = c.getContext('2d'), img = ctx.createImageData(S, S);
      this.art.paint(img.data, id, Mx, x, y, hexRgb(this.felt));
      ctx.putImageData(img, 0, 0);
      return c;
    }

    _drawBallInHand(g) {
      if (this.state.kitchen) {
        g.fillStyle = 'rgba(255,255,255,0.045)'; g.fillRect(0, 0, P.KITCHEN_X, H);
        g.strokeStyle = 'rgba(255,255,255,0.35)'; g.setLineDash([6, 6]); g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(P.KITCHEN_X, 0); g.lineTo(P.KITCHEN_X, H); g.stroke(); g.setLineDash([]);
      }
      if (!this.cuePos) return;
      const t = performance.now() / 600;
      g.strokeStyle = `rgba(255,255,255,${0.45 + 0.25 * Math.sin(t * 3)})`; g.lineWidth = 1.5;
      g.beginPath(); g.arc(this.cuePos.x, this.cuePos.y, R * 2, 0, Math.PI * 2); g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.8)'; g.font = '600 11px "Segoe UI", sans-serif'; g.textAlign = 'center';
      g.fillText('BALL IN HAND', this.cuePos.x, this.cuePos.y - R * 2.5);
    }

    _drawPocketCall(g, now, mine) {
      const called = mine ? this.calledPocket : (this.remoteAim && this.remoteAim.pocket >= 0 ? this.remoteAim.pocket : null);
      P.POCKETS.forEach((p, k) => {
        const isCalled = called === k;
        if (!isCalled && !mine) return;
        const pulse = 0.5 + 0.5 * Math.sin(now / 220);
        g.lineWidth = isCalled ? 3 : 1.5;
        g.strokeStyle = isCalled ? `rgba(245,210,122,${0.7 + 0.3 * pulse})` : (this.hoverPocket === k ? 'rgba(255,255,255,0.8)' : `rgba(255,255,255,${0.15 + 0.2 * pulse})`);
        g.beginPath(); g.arc(p.x, p.y, p.r + 9, 0, Math.PI * 2); g.stroke();
        if (isCalled) {
          const cx = p.x + (p.x < W / 2 ? 34 : p.x > W / 2 ? -34 : 0), cy = p.y + (p.y < 0 ? 38 : -38);
          g.fillStyle = 'rgba(10,14,20,0.8)'; g.beginPath(); g.arc(cx, cy, 11, 0, Math.PI * 2); g.fill();
          g.strokeStyle = '#f5d27a'; g.lineWidth = 1.5; g.stroke();
          g.fillStyle = '#fff'; g.font = 'bold 11px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('8', cx, cy + 0.5);
        }
      });
    }

    _targetLegal(ballId) {
      const st = this.state;
      if (st.isBreak) return true;
      const tg = Rules.targetGroup(st, this.local ? st.turn : this.myIndex);
      const grp = Rules.groupOf(ballId);
      if (tg === null || tg === 'any') return grp !== 'eight';
      return grp === tg;
    }

    _drawGuide(g, x, y, ang) {
      const dx = Math.cos(ang), dy = Math.sin(ang);
      const hit = P.raycast(this.state.balls, x, y, dx, dy);
      if (!hit) return;
      const aim = this.cue.aim || 1;
      g.save();
      g.lineCap = 'round';
      g.shadowColor = 'rgba(0,0,0,0.5)'; g.shadowBlur = 3;
      g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(x + dx * R, y + dy * R); g.lineTo(hit.x - dx * R, hit.y - dy * R); g.stroke();
      if (hit.type === 'ball') {
        const legal = this._targetLegal(hit.ball.id);
        g.strokeStyle = legal ? 'rgba(255,255,255,0.95)' : '#ff5a5f'; g.lineWidth = 1.6;
        g.fillStyle = legal ? 'rgba(255,255,255,0.12)' : 'rgba(255,60,60,0.15)';
        g.beginPath(); g.arc(hit.x, hit.y, R, 0, Math.PI * 2); g.fill(); g.stroke();
        if (!legal) {
          g.beginPath(); g.moveTo(hit.x - 5, hit.y - 5); g.lineTo(hit.x + 5, hit.y + 5); g.moveTo(hit.x + 5, hit.y - 5); g.lineTo(hit.x - 5, hit.y + 5); g.stroke();
          g.restore(); return;
        }
        let nx = hit.ball.x - hit.x, ny = hit.ball.y - hit.y; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
        const along = dx * nx + dy * ny;
        const L = 95 * aim * Math.max(0.25, along);
        g.strokeStyle = 'rgba(255,255,255,0.9)';
        g.beginPath(); g.moveTo(hit.ball.x + nx * R, hit.ball.y + ny * R); g.lineTo(hit.ball.x + nx * (R + L), hit.ball.y + ny * (R + L)); g.stroke();
        const tx = dx - along * nx, ty = dy - along * ny, tl = Math.hypot(tx, ty);
        if (tl > 0.02) {
          g.strokeStyle = 'rgba(170,205,255,0.75)'; g.setLineDash([4, 4]);
          g.beginPath(); g.moveTo(hit.x, hit.y); g.lineTo(hit.x + (tx / tl) * 60 * aim * tl, hit.y + (ty / tl) * 60 * aim * tl); g.stroke(); g.setLineDash([]);
        }
      } else if (hit.type === 'rail') {
        g.fillStyle = 'rgba(255,255,255,0.1)';
        g.beginPath(); g.arc(hit.x, hit.y, R, 0, Math.PI * 2); g.fill(); g.stroke();
        const dot = dx * hit.nx + dy * hit.ny;
        const rx = dx - 2 * dot * hit.nx, ry = dy - 2 * dot * hit.ny;
        g.strokeStyle = 'rgba(255,255,255,0.45)';
        g.beginPath(); g.moveTo(hit.x, hit.y); g.lineTo(hit.x + rx * 60 * aim, hit.y + ry * 60 * aim); g.stroke();
      }
      g.restore();
    }

    _drawStrike(g, now) {
      const a = this.anim, f = this.after;
      if (a && now < a.start) {
        const st = a.strike, p = (now - st.t0) / STRIKE_MS;
        this._drawCue(g, st.x, st.y, st.angle, st.pull * (1 - p * p), st.cue, 1);
        return;
      }
      if (!f) return;
      const t = (now - f.t0) / 420;
      if (t >= 1) { this.after = null; return; }
      // follow-through then fade out
      this._drawCue(g, f.x, f.y, f.angle, -0.12 * Math.min(1, t * 4), f.cue, 1 - t);
    }

    _drawCue(g, x, y, ang, power, cue, alpha) {
      const start = R + 4 + power * 100, len = 470;
      g.save(); g.globalAlpha = alpha == null ? 1 : alpha;
      g.translate(x, y); g.rotate(ang + Math.PI);
      // shadow on the cloth (lamp from above)
      g.fillStyle = 'rgba(0,0,0,0.28)';
      g.beginPath(); g.moveTo(start + 8, 5); g.lineTo(start + len + 8, 9); g.lineTo(start + len + 8, 17); g.lineTo(start + 8, 9); g.closePath(); g.fill();
      const body = (x0, x1, r0, r1, col, hiAmt) => {
        const gr = g.createLinearGradient(0, -r1, 0, r1);
        gr.addColorStop(0, shade(col, -35)); gr.addColorStop(0.3, shade(col, hiAmt)); gr.addColorStop(0.55, col); gr.addColorStop(1, shade(col, -60));
        g.fillStyle = gr;
        g.beginPath(); g.moveTo(x0, -r0); g.lineTo(x1, -r1); g.lineTo(x1, r1); g.lineTo(x0, r0); g.closePath(); g.fill();
      };
      const rAt = t => 2.6 + t * 3.4; // taper from tip to butt
      const tipL = 3.5, ferL = 9;
      body(start, start + tipL, rAt(0), rAt(0.005), '#3d6fb0', 40); // chalked tip
      body(start + tipL, start + tipL + ferL, rAt(0.005), rAt(0.03), '#efeadf', 30); // ferrule
      body(start + tipL + ferL, start + len * 0.62, rAt(0.03), rAt(0.62), cue.color || '#c8a165', 45); // shaft
      body(start + len * 0.62, start + len * 0.64, rAt(0.62), rAt(0.64), '#d9c27a', 60); // joint ring
      body(start + len * 0.64, start + len, rAt(0.64), rAt(1), cue.butt || '#2b1a0e', 30); // butt
      // decorative points on the butt
      g.fillStyle = shade(cue.color || '#c8a165', 20);
      for (let k = 0; k < 2; k++) {
        const bx = start + len * 0.66, w2 = rAt(0.66);
        g.beginPath(); g.moveTo(bx, k ? w2 * 0.2 : -w2 * 0.2); g.lineTo(bx + len * 0.14, 0); g.lineTo(bx, k ? w2 * 0.9 : -w2 * 0.9); g.closePath(); g.fill();
      }
      body(start + len * 0.82, start + len * 0.95, rAt(0.82), rAt(0.95), '#151515', 25); // wrap
      g.fillStyle = '#0c0c0c'; g.fillRect(start + len - 2, -rAt(1), 2, rAt(1) * 2); // bumper
      g.restore();
    }

    /** Pre-renders the static 3D table (rails, cushions, cloth, pockets) for the current size. */
    _renderTable() {
      const c = document.createElement('canvas'); c.width = this.canvas.width; c.height = this.canvas.height;
      const g = c.getContext('2d'), s = this.scale * this.dpr;
      g.setTransform(s, 0, 0, s, M * s, M * s);
      const felt = this.felt;
      const rnd = P.mulberry32(7);

      // table body drop shadow
      g.save(); g.shadowColor = 'rgba(0,0,0,0.6)'; g.shadowBlur = 30 * s; g.shadowOffsetY = 10 * s;
      g.fillStyle = '#2a160a'; roundRect(g, -M + 4, -M + 4, W + 2 * M - 8, H + 2 * M - 8, 34); g.fill(); g.restore();

      // wooden rails with grain
      g.save(); roundRect(g, -M + 4, -M + 4, W + 2 * M - 8, H + 2 * M - 8, 34); g.clip();
      const wood = g.createLinearGradient(0, -M, 0, H + M);
      wood.addColorStop(0, '#6e3d1d'); wood.addColorStop(0.5, '#55290f'); wood.addColorStop(1, '#3f1d09');
      g.fillStyle = wood; g.fillRect(-M, -M, W + 2 * M, H + 2 * M);
      const grain = (x0, y0, w, h, vertical) => {
        g.save(); g.beginPath(); g.rect(x0, y0, w, h); g.clip();
        const n = vertical ? w / 1.6 : h / 1.6;
        for (let i = 0; i < n; i++) {
          const o = i * 1.6 + rnd() * 1.2;
          g.strokeStyle = rnd() < 0.5 ? `rgba(30,12,2,${0.08 + rnd() * 0.12})` : `rgba(160,95,50,${0.04 + rnd() * 0.08})`;
          g.lineWidth = 0.6 + rnd() * 1.1;
          g.beginPath();
          const amp = 1 + rnd() * 3, freq = 0.004 + rnd() * 0.01, ph = rnd() * 6;
          if (vertical) { for (let t = 0; t <= h; t += 8) { const xx = x0 + o + Math.sin(t * freq + ph) * amp; t ? g.lineTo(xx, y0 + t) : g.moveTo(xx, y0 + t); } }
          else { for (let t = 0; t <= w; t += 8) { const yy = y0 + o + Math.sin(t * freq + ph) * amp; t ? g.lineTo(x0 + t, yy) : g.moveTo(x0 + t, yy); } }
          g.stroke();
        }
        g.restore();
      };
      grain(-M, -M, W + 2 * M, M - JL, false); grain(-M, H + JL, W + 2 * M, M - JL, false);
      grain(-M, -JL, M - JL, H + 2 * JL, true); grain(W + JL, -JL, M - JL, H + 2 * JL, true);
      // lacquer gloss & bevels
      const gloss = g.createLinearGradient(0, -M, 0, -JL);
      gloss.addColorStop(0, 'rgba(255,235,210,0.18)'); gloss.addColorStop(0.45, 'rgba(255,235,210,0.04)'); gloss.addColorStop(1, 'rgba(0,0,0,0.15)');
      g.fillStyle = gloss; g.fillRect(-M, -M, W + 2 * M, M - JL);
      const glossB = g.createLinearGradient(0, H + JL, 0, H + M);
      glossB.addColorStop(0, 'rgba(0,0,0,0.25)'); glossB.addColorStop(0.5, 'rgba(255,235,210,0.06)'); glossB.addColorStop(1, 'rgba(0,0,0,0.25)');
      g.fillStyle = glossB; g.fillRect(-M, H + JL, W + 2 * M, M - JL);
      g.restore();
      g.lineWidth = 2; g.strokeStyle = 'rgba(255,220,180,0.25)'; roundRect(g, -M + 5, -M + 5, W + 2 * M - 10, H + 2 * M - 10, 33); g.stroke();
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.45)'; roundRect(g, -M + 9, -M + 9, W + 2 * M - 18, H + 2 * M - 18, 29); g.stroke();
      // inner rail edge (where wood meets cushion) - shadowed lip
      g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,0.5)'; roundRect(g, -JL - 2.5, -JL - 2.5, W + 2 * JL + 5, H + 2 * JL + 5, 6); g.stroke();

      // diamonds (mother-of-pearl inlays)
      const diamond = (x, y) => {
        const gr = g.createLinearGradient(x - 4, y - 5, x + 4, y + 5);
        gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.5, '#dfe8ee'); gr.addColorStop(1, '#a9b8c2');
        g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.moveTo(x + 0.8, y - 4.2); g.lineTo(x + 4, y + 0.8); g.lineTo(x + 0.8, y + 5.8); g.lineTo(x - 2.4, y + 0.8); g.closePath(); g.fill();
        g.fillStyle = gr; g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 3.4, y); g.lineTo(x, y + 5); g.lineTo(x - 3.4, y); g.closePath(); g.fill();
      };
      const railMid = (M - JL) / 2 + JL;
      for (let i = 1; i < 8; i++) { if (i === 4) continue; diamond((W / 8) * i, -railMid); diamond((W / 8) * i, H + railMid); }
      for (let i = 1; i < 4; i++) { if (!(this.plate && i === 2)) diamond(-railMid, (H / 4) * i); diamond(W + railMid, (H / 4) * i); }

      // brass name plate on the head rail (rotated, as on real tables)
      if (this.plate) {
        const pw = Math.min(170, Math.max(96, this.plate.length * 8.5 + 26));
        g.save(); g.translate(-railMid, H / 2); g.rotate(-Math.PI / 2);
        const br = g.createLinearGradient(0, -9, 0, 9);
        br.addColorStop(0, '#f3dc9a'); br.addColorStop(0.45, '#c9a24a'); br.addColorStop(1, '#8a6a22');
        g.fillStyle = 'rgba(0,0,0,0.45)'; roundRect(g, -pw / 2 + 1.5, -9 + 2, pw, 18, 3); g.fill();
        g.fillStyle = br; roundRect(g, -pw / 2, -9, pw, 18, 3); g.fill();
        g.strokeStyle = 'rgba(70,50,10,0.7)'; g.lineWidth = 0.8; g.stroke();
        g.fillStyle = '#3d2c08'; g.font = '700 10px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(this.plate.toUpperCase().split('').join('\u200A'), 0, 0.5);
        g.restore();
      }

      // cloth: base colour + grain + lamp light pools + vignette
      g.fillStyle = shade(felt, -18); g.fillRect(-JL, -JL, W + 2 * JL, H + 2 * JL);
      g.fillStyle = felt; g.fillRect(0, 0, W, H);
      g.save(); g.beginPath(); g.rect(-JL, -JL, W + 2 * JL, H + 2 * JL); g.clip();
      const nc = document.createElement('canvas'); nc.width = nc.height = 96;
      const nx = nc.getContext('2d'), nd = nx.createImageData(96, 96);
      for (let i = 0; i < nd.data.length; i += 4) { const v = rnd() * 255; nd.data[i] = nd.data[i + 1] = nd.data[i + 2] = v; nd.data[i + 3] = 18; }
      nx.putImageData(nd, 0, 0);
      g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = g.createPattern(nc, 'repeat'); g.fillRect(0, 0, c.width, c.height); g.restore();
      g.globalCompositeOperation = 'soft-light';
      for (const l of LAMPS) {
        const lg = g.createRadialGradient(l.x, l.y, 20, l.x, l.y, 420);
        lg.addColorStop(0, 'rgba(255,250,230,0.55)'); lg.addColorStop(1, 'rgba(255,250,230,0)');
        g.fillStyle = lg; g.fillRect(-JL, -JL, W + 2 * JL, H + 2 * JL);
      }
      g.globalCompositeOperation = 'source-over';
      const vg = g.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.65);
      vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.38)');
      g.fillStyle = vg; g.fillRect(-JL, -JL, W + 2 * JL, H + 2 * JL);
      g.restore();
      // markings
      g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(P.KITCHEN_X, 0); g.lineTo(P.KITCHEN_X, H); g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.22)';
      g.beginPath(); g.arc(P.FOOT.x, P.FOOT.y, 2.2, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(P.HEAD.x, P.HEAD.y, 2.2, 0, Math.PI * 2); g.fill();

      // cushion shadows cast onto the bed
      const shadowStrip = (x, y, w, h, dir) => {
        const gr = dir === 'v' ? g.createLinearGradient(x, 0, x + w, 0) : g.createLinearGradient(0, y, 0, y + h);
        gr.addColorStop(0, 'rgba(0,0,0,0.42)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h));
      };
      shadowStrip(CG, 0, W - 2 * CG, 12, 'h'); shadowStrip(CG, H, W - 2 * CG, -12, 'h');
      shadowStrip(0, CG, 12, H - 2 * CG, 'v'); shadowStrip(W, CG, -12, H - 2 * CG, 'v');

      // cushions: rubber nose highlight + body shading
      const cush = [
        [[CG, 0], [W / 2 - SG, 0], [W / 2 - SG + 4, -JL], [CG - JL, -JL], 0, -1],
        [[W / 2 + SG, 0], [W - CG, 0], [W - CG + JL, -JL], [W / 2 + SG - 4, -JL], 0, -1],
        [[CG, H], [W / 2 - SG, H], [W / 2 - SG + 4, H + JL], [CG - JL, H + JL], 0, 1],
        [[W / 2 + SG, H], [W - CG, H], [W - CG + JL, H + JL], [W / 2 + SG - 4, H + JL], 0, 1],
        [[0, CG], [0, H - CG], [-JL, H - CG + JL], [-JL, CG - JL], -1, 0],
        [[W, CG], [W, H - CG], [W + JL, H - CG + JL], [W + JL, CG - JL], 1, 0]
      ];
      for (const q of cush) {
        const [a, b, cc, d, ox, oy] = q;
        const gr = g.createLinearGradient(a[0], a[1], a[0] + ox * JL, a[1] + oy * JL);
        gr.addColorStop(0, shade(felt, 16)); gr.addColorStop(0.15, shade(felt, -4)); gr.addColorStop(0.7, shade(felt, -26)); gr.addColorStop(1, shade(felt, -48));
        g.fillStyle = gr;
        g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(cc[0], cc[1]); g.lineTo(d[0], d[1]); g.closePath(); g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.16)'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      }

      // pockets: brass plates on the rail, leather rim, deep hole
      P.POCKETS.forEach((p, k) => {
        const corner = k !== 1 && k !== 4;
        const pr = p.r + 6;
        // brass/chrome plate
        const plateR = pr + (corner ? 15 : 11);
        const pg = g.createRadialGradient(p.x - 6, p.y - 8, 2, p.x, p.y, plateR);
        pg.addColorStop(0, '#fff1c4'); pg.addColorStop(0.35, '#d6b45e'); pg.addColorStop(0.75, '#8d6a24'); pg.addColorStop(1, '#5a4214');
        g.save();
        // only the part of the plate lying on the wood (outside the cushion line) is visible
        g.beginPath();
        g.rect(-M, -M, W + 2 * M, H + 2 * M);
        g.rect(-JL - 1, -JL - 1, W + 2 * JL + 2, H + 2 * JL + 2);
        g.clip('evenodd');
        g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.arc(p.x + 1.5, p.y + 3, plateR, 0, Math.PI * 2); g.fill();
        g.fillStyle = pg; g.beginPath(); g.arc(p.x, p.y, plateR, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(60,40,10,0.6)'; g.lineWidth = 1; g.stroke();
        g.restore();
        // leather/rubber rim + deep hole
        g.fillStyle = '#1a1410'; g.beginPath(); g.arc(p.x, p.y, pr + 2.5, 0, Math.PI * 2); g.fill();
        const hole = g.createRadialGradient(p.x + 2, p.y + 3, 1, p.x, p.y, pr);
        hole.addColorStop(0, '#000'); hole.addColorStop(0.65, '#050505'); hole.addColorStop(0.92, '#1d1d1d'); hole.addColorStop(1, '#3a3a3a');
        g.fillStyle = hole; g.beginPath(); g.arc(p.x, p.y, pr, 0, Math.PI * 2); g.fill();
        // inner depth: lit far wall
        const toC = Math.atan2(H / 2 - p.y, W / 2 - p.x);
        g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 2;
        g.beginPath(); g.arc(p.x, p.y, pr - 2, toC + Math.PI - 1.1, toC + Math.PI + 1.1); g.stroke();
      });
      return c;
    }

    destroy() { cancelAnimationFrame(this.raf); clearInterval(this._bg); if (this._ro) this._ro.disconnect(); }
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }

  window.PoolGame = PoolGame;
  window.PoolGame.ballColor = ballColor;
})();
