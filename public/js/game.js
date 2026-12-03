/* Pool table renderer + input controller (online matches, offline practice and landing-page demo).
 * Rendering: a pre-rendered 3D-shaded table layer + per-pixel shaded balls whose 3D orientation
 * follows rolling-without-slipping, so numbers and stripes roll realistically over the sphere. */
(function () {
  'use strict';
  const P = window.PoolPhysics, Rules = window.PoolRules;
  const W = P.W, H = P.H, R = P.R, JL = P.JL, CG = P.CG, SG = P.SG;
  const M = 70; // wooden rail margin around the cushions (world units)
  // ball-return tray to the right of the table (world units)
  const TRAY = 56, TW = R + 4, TX = W + M + TRAY / 2 - 1, TY0 = -M + 10, TY1 = H + M - 10;
  const TRAY_FELT = [38, 34, 30];
  const COLORS = { 0: '#f4f1e8', 1: '#f2b705', 2: '#1747b8', 3: '#d12b1f', 4: '#5a2a9c', 5: '#ef6a10', 6: '#0d7a3a', 7: '#7a1a1a', 8: '#121212' };
  const ballColor = id => COLORS[id > 8 ? id - 8 : id];
  const LAMPS = [{ x: W * 0.27, y: H / 2 }, { x: W * 0.73, y: H / 2 }];
  const LAMP_H = 650;
  const STRIKE_MS = 110;
  const hexRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const shade = (hex, amt) => { const [r, g, b] = hexRgb(hex); const c = v => Math.max(0, Math.min(255, Math.round(v + amt))); return `rgb(${c(r)},${c(g)},${c(b)})`; };
  function hslHex(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    const t = v => Math.round((v + m) * 255).toString(16).padStart(2, '0');
    return '#' + t(r) + t(g) + t(b);
  }
  /** Saturated, brighter version of a cloth colour (keeps the hue) for the arcade-style spot-lit table. */
  function vivid(hex) {
    const [r, g, b] = hexRgb(hex).map(v => v / 255);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    let h = 0;
    if (d) h = (mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
    if (h < 0) h += 360;
    const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    return hslHex(h, Math.max(s, 0.62), Math.min(0.44, Math.max(l, 0.36)));
  }

  // ---------------- table themes: spot-lit cloth + decorated rails (one look per venue) ----------------
  const METALS = { silver: ['#ffffff', '#c9cad2', '#5d5e68'], gold: ['#fff1bd', '#e0b24a', '#76541a'] };
  const RAILS = {
    tribal: { top: '#93501f', mid: '#6d3713', bot: '#3f1c08', lip: '#1e0c03', band: ['#f39b2f', '#f6e6c4', '#2a1206', '#c94f1a'] }, // wood + woven band
    filigree: { top: '#34343b', mid: '#1b1b20', bot: '#060608', lip: '#000000' }, // black lacquer + metal scrolls
    leather: { top: '#b23a2f', mid: '#86231c', bot: '#4c0e0b', lip: '#220504', stitch: 'rgba(255,220,196,0.6)' } // padded leather + stitching
  };
  const THEMES = {
    practice: { felt: '#1f9b47', rail: 'tribal', metal: 'gold' },
    coop: { felt: '#13968f', rail: 'leather', metal: 'silver' },
    phnom_penh: { felt: '#1f9b47', rail: 'tribal', metal: 'gold' },
    kampot: { felt: '#2489c9', rail: 'leather', metal: 'silver' },
    battambang: { felt: '#13968f', rail: 'filigree', metal: 'silver' },
    kampong_thom: { felt: '#609d26', rail: 'tribal', metal: 'gold' },
    banteay_meanchey: { felt: '#c4291f', rail: 'filigree', metal: 'silver' },
    preah_vihear: { felt: '#6b42b8', rail: 'filigree', metal: 'gold' },
    siem_reap_bayon: { felt: '#c75c1d', rail: 'tribal', metal: 'gold' },
    angkor_wat: { felt: '#1f62a6', rail: 'filigree', metal: 'gold' }
  };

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

  // ---------------- win / lose jingles (synthesised, with a short echo for depth) ----------------
  let musicBus = null;
  function bus() {
    const a = actx;
    if (musicBus) return musicBus;
    const out = a.createGain(); out.gain.value = 0.55;
    const delay = a.createDelay(1); delay.delayTime.value = 0.18;
    const fb = a.createGain(); fb.gain.value = 0.28;
    const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
    out.connect(a.destination); out.connect(delay); delay.connect(lp); lp.connect(fb); fb.connect(delay); lp.connect(a.destination);
    musicBus = out;
    return out;
  }
  function note(freq, t0, dur, vol, type, glideTo) {
    const a = actx, o = a.createOscillator(), g = a.createGain();
    o.type = type || 'triangle';
    o.frequency.setValueAtTime(freq, t0);
    if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0006, t0 + dur);
    o.connect(g); g.connect(bus()); o.start(t0); o.stop(t0 + dur + 0.05);
  }
  const hz = n => 440 * Math.pow(2, (n - 69) / 12); // MIDI note -> Hz
  const JINGLES = {
    // rising major arpeggio into a bright held chord, plus a coin sparkle
    win() {
      const t = actx.currentTime + 0.05;
      [72, 76, 79, 84].forEach((n, i) => { note(hz(n), t + i * 0.11, 0.32, 0.22, 'triangle'); note(hz(n + 12), t + i * 0.11, 0.18, 0.05, 'sine'); });
      [72, 76, 79, 84, 88].forEach(n => note(hz(n), t + 0.48, 1.3, 0.11, n > 80 ? 'sine' : 'triangle'));
      for (let k = 0; k < 6; k++) note(hz(96 + (k % 3) * 4), t + 0.55 + k * 0.07, 0.12, 0.035, 'sine');
    },
    // descending minor phrase that sags at the end
    lose() {
      const t = actx.currentTime + 0.05;
      [[67, 0], [63, 0.24], [60, 0.48]].forEach(([n, d]) => note(hz(n), t + d, 0.36, 0.2, 'triangle'));
      note(hz(55), t + 0.74, 1.1, 0.18, 'triangle', hz(53));
      note(hz(43), t + 0.74, 1.1, 0.12, 'sine', hz(41));
    }
  };

  // ---------------- 3x3 orientation helpers (row-major) ----------------
  // Rodrigues rotation about unit axis (ax, ay, az), pre-multiplied onto the orientation.
  function rotAxis(Mx, ax, ay, az, ang) {
    const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
    const r00 = c + ax * ax * t, r01 = ax * ay * t - az * s, r02 = ax * az * t + ay * s;
    const r10 = ay * ax * t + az * s, r11 = c + ay * ay * t, r12 = ay * az * t - ax * s;
    const r20 = az * ax * t - ay * s, r21 = az * ay * t + ax * s, r22 = c + az * az * t;
    const m = Mx.slice();
    for (let j = 0; j < 3; j++) {
      Mx[j] = r00 * m[j] + r01 * m[3 + j] + r02 * m[6 + j];
      Mx[3 + j] = r10 * m[j] + r11 * m[3 + j] + r12 * m[6 + j];
      Mx[6 + j] = r20 * m[j] + r21 * m[3 + j] + r22 * m[6 + j];
    }
    orthonormalize(Mx);
  }
  const rotApply = (Mx, ax, ay, ang) => rotAxis(Mx, ax, ay, 0, ang);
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
    sprite(id, Mx, bx, by, felt, blur) {
      let e = this.cache.get(id);
      if (!e) {
        const c = document.createElement('canvas'); c.width = c.height = this.S;
        const ctx = c.getContext('2d');
        e = { c, ctx, img: ctx.createImageData(this.S, this.S), key: '' };
        this.cache.set(id, e);
      }
      let key = Math.round(bx / 12) + ',' + Math.round(by / 12);
      for (let i = 0; i < 9; i++) key += ',' + Math.round(Mx[i] * 500);
      if (blur) key += ',b' + Math.round(blur.angle * 20);
      if (e.key !== key) { e.key = key; this.paint(e.img.data, id, Mx, bx, by, felt, blur); e.ctx.putImageData(e.img, 0, 0); }
      return e.c;
    }
    /** blur = { ax, ay, az, angle }: rotation during the last frame, averaged over a few samples (motion blur). */
    paint(data, id, Mx, bx, by, felt, blur) {
      const S = this.S, r = this.r, c = S / 2, G = this.G;
      const base = hexRgb(ballColor(id)), white = [247, 245, 238], ink = [18, 18, 18];
      const glyph = id > 0 ? this.glyph(id) : null;
      const SIN_D = 0.5, COS_D = Math.sqrt(1 - SIN_D * SIN_D), BAND = 0.6;
      const Ls = LAMPS.map(l => { const x = l.x - bx, y = l.y - by, z = LAMP_H, n = Math.hypot(x, y, z); return [x / n, y / n, z / n]; });
      const Hs = Ls.map(L => { const n = Math.hypot(L[0], L[1], L[2] + 1); return [L[0] / n, L[1] / n, (L[2] + 1) / n]; });
      const fr = felt[0], fg = felt[1], fb = felt[2];
      // orientation samples spread back over the last frame's rotation
      const Ms = [Mx];
      if (blur && blur.angle > 0.25) {
        const n = Math.min(5, Math.ceil(blur.angle / 0.22));
        for (let k = 1; k < n; k++) { const m = Mx.slice(); rotAxis(m, blur.ax, blur.ay, blur.az, -blur.angle * 0.9 * k / (n - 1)); Ms.push(m); }
      }
      const ns = Ms.length, inv = 1 / ns;
      const glyphAt = (u, v) => {
        // bilinear sample of the number glyph (u, v in -1..1)
        const fx = (u + 1) * 0.5 * G - 0.5, fy = (v + 1) * 0.5 * G - 0.5;
        const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
        const at = (x, y) => (x < 0 || y < 0 || x >= G || y >= G) ? 0 : glyph[y * G + x];
        return ((at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty) / 255;
      };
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
          let cr = 0, cg = 0, cb = 0;
          for (let si = 0; si < ns; si++) {
            const m = Ms[si];
            // surface normal in ball-local coordinates
            const lx = m[0] * nx + m[3] * ny + m[6] * nz;
            const ly = m[1] * nx + m[4] * ny + m[7] * nz;
            const lz = m[2] * nx + m[5] * ny + m[8] * nz;
            let sr, sg, sb;
            if (id === 0) { sr = white[0]; sg = white[1]; sb = white[2]; }
            else {
              let t = 1; // 1 = ball colour, 0 = white
              if (id > 8) { const a = ly < 0 ? -ly : ly; t = (BAND - a) * 40 + 0.5; t = t < 0 ? 0 : t > 1 ? 1 : t; }
              sr = white[0] + (base[0] - white[0]) * t; sg = white[1] + (base[1] - white[1]) * t; sb = white[2] + (base[2] - white[2]) * t;
              const az = lz < 0 ? -lz : lz;
              if (az > COS_D - 0.02) {
                let k = (az - COS_D) * 60 + 0.5; k = k < 0 ? 0 : k > 1 ? 1 : k; // number disk edge
                const a = glyphAt((lz > 0 ? lx : -lx) / SIN_D, ly / SIN_D);
                const dr = white[0] + (ink[0] - white[0]) * a, dg = white[1] + (ink[1] - white[1]) * a, db = white[2] + (ink[2] - white[2]) * a;
                sr += (dr - sr) * k; sg += (dg - sg) * k; sb += (db - sb) * k;
              }
            }
            cr += sr; cg += sg; cb += sb;
          }
          cr *= inv; cg *= inv; cb *= inv;
          // lighting: two overhead lamps, Blinn-Phong + edge darkening + felt bounce
          let diff = 0, spec = 0, sheen = 0;
          for (let k = 0; k < 2; k++) {
            const L = Ls[k], Hh = Hs[k];
            const nd = nx * L[0] + ny * L[1] + nz * L[2]; if (nd > 0) diff += nd * 0.55;
            let h = nx * Hh[0] + ny * Hh[1] + nz * Hh[2];
            if (h > 0) { let s = h * h; s *= s; s *= s; sheen += s; s *= s; s *= s; s *= s; spec += s; }
          }
          const ao = 0.66 + 0.34 * nz;
          const lum = (0.4 + 0.74 * diff) * ao;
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
      this.spinMini = opts.spinMini || null;
      this.theme = THEMES.practice; this.felt = this.theme.felt; this.plate = '';
      this.art = new BallArt();
      this.view = new Map(); // id -> {x, y, potted, M}
      this.drops = [];
      this.trayOn = !this.demo && opts.tray !== false;
      this.tray = []; // potted balls in the return tray, in potting order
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

    /** theme: venue id (or 'practice' / 'coop') choosing the cloth colour and rail decoration. */
    setTable({ felt, plate, theme }) {
      const t = THEMES[theme];
      this.theme = t || { felt: vivid(felt || this.felt), rail: 'tribal', metal: 'gold' };
      this.felt = this.theme.felt;
      this.plate = plate || '';
      this.tableLayer = null;
    }

    load({ state, myIndex, local, cue, players }) {
      this.state = state; this.myIndex = myIndex || 0; this.local = !!local; this.cue = cue || this.cue;
      this.players = players || [];
      this.anim = null; this.after = null; this.remoteAim = null; this.power = 0; this.spin = { x: 0, y: 0 }; this.calledPocket = null;
      this.view.clear(); this.drops = [];
      // rejoining or reloading: balls already potted sit settled in the tray
      this.tray = this.state ? this.state.balls.filter(b => b.potted && b.id !== 0).map(b => ({ id: b.id, M: initialOrientation(b.id), y: null, vy: 0, t0: 0, blur: null })) : [];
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
        spin: { x: prepared.spinX || 0, y: prepared.spinY || 0, speed },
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

    /** Plays the victory or defeat jingle (respects the mute button). */
    playResult(won) {
      if (this.muted || !audio()) return;
      JINGLES[won ? 'win' : 'lose']();
    }

    /** Soft metallic tick as a coin lands (pitch steps up slightly per coin). */
    coinTick(i) {
      if (this.muted || !audio()) return;
      const t = actx.currentTime;
      note(hz(93 + (i % 4)), t, 0.09, 0.035, 'sine');
      note(hz(105 + (i % 4)), t, 0.05, 0.012, 'sine');
    }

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
      const place = (pad, k) => {
        if (!pad) return;
        const dot = pad.querySelector('.dot'); if (!dot) return;
        const w = pad.clientWidth / 2 || 40;
        dot.style.transform = `translate(${this.spin.x * k * w}px, ${-this.spin.y * k * w}px)`;
      };
      place(this.spinPad, 0.8); place(this.spinMini, 0.7);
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
      const fullW = W + 2 * M + (this.trayOn ? TRAY : 0);
      const cssH = cssW * (H + 2 * M) / fullW;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
      if (this.canvas.width === pw && this.canvas.height === ph && this.tableLayer) return;
      this.canvas.style.height = cssH + 'px';
      this.canvas.width = pw; this.canvas.height = ph;
      this.scale = cssW / fullW;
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
            // side spin (English) twists the cue ball about the vertical axis
            const cv = this.view.get(0);
            if (cv && a.spin) cv.wz = a.spin.x * 25 * Math.min(1, a.spin.speed / 900);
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
      const dt = Math.min(0.05, Math.max(0.001, (now - (this._viewT || now)) / 1000 || 1 / 60));
      this._viewT = now;
      const a = this.anim;
      for (const b of balls) {
        let v = this.view.get(b.id);
        let x = b.x, y = b.y;
        if (b.id === 0 && !this.anim && !b.potted) {
          if (mine && this.cuePos) { x = this.cuePos.x; y = this.cuePos.y; }
          else if (this.state.ballInHand && ra && ra.cueX != null) { x = ra.cueX; y = ra.cueY; }
        }
        if (b.id === 0 && strikeHold) { x = this.anim.strike.x; y = this.anim.strike.y; }
        if (!v) { v = { x, y, potted: b.potted, M: initialOrientation(b.id), vx: 0, vy: 0, wx: 0, wy: 0, wz: 0, blur: null }; this.view.set(b.id, v); continue; }
        if (b.potted && !v.potted) {
          // start the drop-into-pocket animation from the last visible position
          let k = 0, bd = Infinity;
          P.POCKETS.forEach((p, i) => { const d = (p.x - v.x) ** 2 + (p.y - v.y) ** 2; if (d < bd) { bd = d; k = i; } });
          this.drops.push({ id: b.id, x: v.x, y: v.y, k, t0: now, M: v.M.slice() });
          // object balls reappear at the top of the return tray and roll down to the end of the line
          if (this.trayOn && b.id !== 0 && !this.tray.some(t => t.id === b.id)) {
            this.tray.push({ id: b.id, M: v.M.slice(), y: TY0 - R, vy: 90, t0: now + 420 + this.drops.length * 60, blur: null });
          }
          v.potted = true; v.wx = v.wy = v.wz = 0; v.blur = null; continue;
        }
        if (!b.potted && v.potted) { v.potted = false; v.x = x; v.y = y; this.tray = this.tray.filter(t => t.id !== b.id); continue; }
        if (b.potted) continue;
        const dx = x - v.x, dy = y - v.y, d = Math.hypot(dx, dy);
        const teleport = d >= 4 * R;
        // Angular velocity relaxes toward rolling-without-slipping (ω = ẑ × v / R): balls skid briefly after
        // being struck, keep turning after collisions and spin down smoothly instead of snapping.
        let tx = 0, ty = 0;
        if (!teleport && d > 1e-4) { tx = -dy / dt / R; ty = dx / dt / R; }
        if (b.id === 0 && a && a.struck && a.spin && a.sim.events.firstHit === null) {
          // top spin overspins, back spin turns the ball backwards until it meets the first object ball
          const decay = Math.exp(-0.7 * (now - a.start) / 1000), sy = a.spin.y;
          const f = 1 + sy * (sy > 0 ? 1.0 : 1.8) * decay;
          tx *= f; ty *= f;
        }
        const moving = !teleport && d / dt > 4;
        const kRoll = 1 - Math.exp(-dt / (moving ? 0.09 : 0.28));
        v.wx += (tx - v.wx) * kRoll; v.wy += (ty - v.wy) * kRoll;
        v.wz *= Math.exp(-dt / 0.9);
        const wm = Math.hypot(v.wx, v.wy, v.wz);
        if (!moving && wm < 0.05) { v.wx = v.wy = v.wz = 0; v.blur = null; }
        else {
          const ang = wm * dt;
          rotAxis(v.M, v.wx / wm, v.wy / wm, v.wz / wm, ang);
          v.blur = ang > 0.25 ? { ax: v.wx / wm, ay: v.wy / wm, az: v.wz / wm, angle: Math.min(ang, 2.5) } : null;
        }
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
          const spr = this.art.sprite(id, v.M, v.x, v.y, feltRgb, v.blur);
          const stp = Math.min(sp, R * 1.2) * 0.3, ux = v.vx / sp, uy = v.vy / sp;
          for (let k = 3; k >= 1; k--) {
            g.globalAlpha = 0.08 * (4 - k);
            g.drawImage(spr, v.x - ux * stp * k - half, v.y - uy * stp * k - half, full, full);
          }
          g.globalAlpha = 1;
        }
        this._drawBall(g, id, v, feltRgb);
      }

      this._drawTray(g, now);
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

    _drawTray(g, now) {
      if (!this.trayOn) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - (this._trayT || now)) / 1000 || 1 / 60));
      this._trayT = now;
      const s = this.scale * this.dpr, S = this.art.S, bottom = TY1 - R - 1.5;
      g.save();
      roundRect(g, TX - TW, TY0, 2 * TW, TY1 - TY0, TW); g.clip();
      this.tray.forEach((t, i) => {
        const target = bottom - i * (2 * R + 0.8);
        if (now < t.t0) return;
        if (t.y == null) t.y = target;
        const y0 = t.y;
        if (t.y < target - 0.3 || t.vy < 0) {
          // gravity down the sloped channel, a small bounce against the ball (or end stop) below
          t.vy += 2300 * dt; t.y += t.vy * dt;
          if (t.y >= target) {
            t.y = target;
            if (t.vy > 170) { if (!this.muted) SFX.ball(Math.min(800, t.vy * 0.5)); t.vy = -t.vy * 0.26; } else t.vy = 0;
          }
        } else { t.y = target; t.vy = 0; }
        const dy = t.y - y0;
        if (Math.abs(dy) > 1e-3) rotAxis(t.M, -1, 0, 0, dy / R);
        t.blur = Math.abs(dy / R) > 0.25 ? { ax: dy > 0 ? -1 : 1, ay: 0, az: 0, angle: Math.min(Math.abs(dy / R), 2.5) } : null;
        g.fillStyle = 'rgba(0,0,0,0.3)';
        g.beginPath(); g.ellipse(TX + 1, t.y + 1.5, R * 0.85, R * 0.8, 0, 0, Math.PI * 2); g.fill();
        const spr = this.art.sprite(t.id, t.M, TX, t.y, TRAY_FELT, t.blur);
        g.drawImage(spr, TX - S / 2 / s, t.y - S / 2 / s, S / s, S / s);
      });
      // faint glass sheen over the channel
      const gl = g.createLinearGradient(TX - TW, 0, TX + TW, 0);
      gl.addColorStop(0, 'rgba(255,255,255,0)'); gl.addColorStop(0.22, 'rgba(255,255,255,0.07)'); gl.addColorStop(0.3, 'rgba(255,255,255,0)');
      g.fillStyle = gl; g.fillRect(TX - TW, TY0, 2 * TW, TY1 - TY0);
      g.restore();
    }

    _drawBall(g, id, v, feltRgb) {
      const s = this.scale * this.dpr, S = this.art.S;
      const spr = this.art.sprite(id, v.M, v.x, v.y, feltRgb, v.blur);
      g.drawImage(spr, v.x - S / 2 / s, v.y - S / 2 / s, S / s, S / s);
    }

    _drawShadow(g, x, y) {
      // light contact shadow + a faint soft shadow per lamp, cast away from the lamp
      g.fillStyle = 'rgba(0,0,0,0.2)';
      g.beginPath(); g.ellipse(x, y + 1.2, R * 0.82, R * 0.72, 0, 0, Math.PI * 2); g.fill();
      for (const l of LAMPS) {
        const dx = x - l.x, dy = y - l.y, dist = Math.hypot(dx, dy) || 1;
        const off = R * dist / (LAMP_H - R) * 1.4 + 1.5;
        const sx = x + dx / dist * off, sy = y + dy / dist * off;
        const grd = g.createRadialGradient(sx, sy, R * 0.2, sx, sy, R * 1.2);
        grd.addColorStop(0, 'rgba(0,0,0,0.1)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd;
        g.beginPath(); g.ellipse(sx, sy, R * 1.2 + off * 0.2, R * 1.1, Math.atan2(dy, dx), 0, Math.PI * 2); g.fill();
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
        g.beginPath(); g.arc(pk.x, pk.y, pk.r + 3, 0, Math.PI * 2); g.clip();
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
      g.fillStyle = 'rgba(255,255,255,0.6)'; g.font = '500 9.5px "Segoe UI", sans-serif'; g.textAlign = 'center';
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
        g.beginPath(); g.arc(p.x, p.y, p.r + 6, 0, Math.PI * 2); g.stroke();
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
      g.fillStyle = 'rgba(0,0,0,0.16)';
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

    /** Pre-renders the static table (decorated rails, spot-lit cloth, cushions, pockets) for the current size. */
    _renderTable() {
      const c = document.createElement('canvas'); c.width = this.canvas.width; c.height = this.canvas.height;
      const g = c.getContext('2d'), s = this.scale * this.dpr;
      g.setTransform(s, 0, 0, s, M * s, M * s);
      const th = this.theme || THEMES.practice, felt = this.felt;
      const rail = RAILS[th.rail] || RAILS.tribal, metal = METALS[th.metal] || METALS.silver;
      const rnd = P.mulberry32(7);
      const OUT = 30, ox = -M + 6, oy = -M + 6, ow = W + 2 * M - 12, oh = H + 2 * M - 12;
      const railMid = (M - JL) / 2 + JL - 3; // distance from the cloth edge to the rail's centre line (nudged outward)
      const outerPath = () => roundRect(g, ox, oy, ow, oh, OUT);

      // table drop shadow onto the floor
      g.save(); g.shadowColor = 'rgba(0,0,0,0.6)'; g.shadowBlur = 26 * s; g.shadowOffsetY = 9 * s;
      g.fillStyle = rail.bot; outerPath(); g.fill(); g.restore();

      // rails: four mitred slabs, each with a bevel gradient across its width
      g.save(); outerPath(); g.clip();
      const slab = (pts, x0, y0, x1, y1) => {
        const gr = g.createLinearGradient(x0, y0, x1, y1);
        gr.addColorStop(0, rail.bot); gr.addColorStop(0.1, rail.top); gr.addColorStop(0.28, rail.mid);
        gr.addColorStop(0.85, rail.mid); gr.addColorStop(1, rail.bot);
        g.fillStyle = gr; g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath(); g.fill();
      };
      const X0 = -M, Y0 = -M, X1 = W + M, Y1 = H + M;
      slab([[X0, Y0], [X1, Y0], [W + JL, -JL], [-JL, -JL]], 0, oy, 0, -JL);
      slab([[X0, Y1], [X1, Y1], [W + JL, H + JL], [-JL, H + JL]], 0, oy + oh, 0, H + JL);
      slab([[X0, Y0], [-JL, -JL], [-JL, H + JL], [X0, Y1]], ox, 0, -JL, 0);
      slab([[X1, Y0], [W + JL, -JL], [W + JL, H + JL], [X1, Y1]], ox + ow, 0, W + JL, 0);
      // material texture
      if (th.rail === 'tribal') {
        const grain = (x0, y0, w, h, vertical) => {
          g.save(); g.beginPath(); g.rect(x0, y0, w, h); g.clip();
          const n = vertical ? w / 1.6 : h / 1.6;
          for (let i = 0; i < n; i++) {
            const o = i * 1.6 + rnd();
            g.strokeStyle = rnd() < 0.6 ? `rgba(20,6,0,${0.08 + rnd() * 0.1})` : `rgba(255,190,120,${0.04 + rnd() * 0.05})`;
            g.lineWidth = 0.5 + rnd() * 0.8;
            g.beginPath();
            const amp = 0.6 + rnd() * 2, freq = 0.003 + rnd() * 0.008, ph = rnd() * 6;
            if (vertical) { for (let t = 0; t <= h; t += 8) { const xx = x0 + o + Math.sin(t * freq + ph) * amp; t ? g.lineTo(xx, y0 + t) : g.moveTo(xx, y0 + t); } }
            else { for (let t = 0; t <= w; t += 8) { const yy = y0 + o + Math.sin(t * freq + ph) * amp; t ? g.lineTo(x0 + t, yy) : g.moveTo(x0 + t, yy); } }
            g.stroke();
          }
          g.restore();
        };
        grain(X0, Y0, X1 - X0, M - JL, false); grain(X0, H + JL, X1 - X0, M - JL, false);
        grain(X0, -JL, M - JL, H + 2 * JL, true); grain(W + JL, -JL, M - JL, H + 2 * JL, true);
      } else if (th.rail === 'leather') {
        // soft padded bulge along each rail
        const pad = (x0, y0, x1, y1) => {
          const gr = g.createLinearGradient(x0, y0, x1, y1);
          gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.45, 'rgba(255,210,190,0.13)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
          return gr;
        };
        g.fillStyle = pad(0, Y0 + 6, 0, -JL); g.fillRect(X0, Y0, X1 - X0, M - JL);
        g.fillStyle = pad(0, Y1 - 6, 0, H + JL); g.fillRect(X0, H + JL, X1 - X0, M - JL);
        g.fillStyle = pad(X0 + 6, 0, -JL, 0); g.fillRect(X0, -JL, M - JL, H + 2 * JL);
        g.fillStyle = pad(X1 - 6, 0, W + JL, 0); g.fillRect(W + JL, -JL, M - JL, H + 2 * JL);
      } else {
        // lacquer: long soft reflections
        const gl = g.createLinearGradient(0, Y0, 0, -JL);
        gl.addColorStop(0, 'rgba(255,255,255,0)'); gl.addColorStop(0.35, 'rgba(255,255,255,0.09)'); gl.addColorStop(0.5, 'rgba(255,255,255,0)');
        g.fillStyle = gl; g.fillRect(X0, Y0, X1 - X0, M - JL);
      }
      g.restore();
      // outer bevel highlight + crisp dark edge, inner lip where rail meets cushion
      g.lineWidth = 1.6; g.strokeStyle = 'rgba(255,255,255,0.16)'; roundRect(g, ox + 2, oy + 2, ow - 4, oh - 4, OUT - 2); g.stroke();
      g.lineWidth = 1.2; g.strokeStyle = 'rgba(0,0,0,0.7)'; outerPath(); g.stroke();
      g.lineWidth = 3; g.strokeStyle = rail.lip; g.strokeRect(-JL - 1.5, -JL - 1.5, W + 2 * JL + 3, H + 2 * JL + 3);
      g.lineWidth = 1; g.strokeStyle = 'rgba(255,255,255,0.1)'; g.strokeRect(-JL - 3.5, -JL - 3.5, W + 2 * JL + 7, H + 2 * JL + 7);

      // decoration, drawn in a local frame per rail run: u along the rail, v across it (v = 0 on the rail centre line)
      const runs = []; // [x, y, angle, length]
      const sights = [];
      for (let i = 1; i < 8; i++) { if (i === 4) continue; sights.push([(W / 8) * i, -railMid], [(W / 8) * i, H + railMid]); }
      for (let i = 1; i < 4; i++) { if (!(this.plate && i === 2)) sights.push([-railMid, (H / 4) * i]); sights.push([W + railMid, (H / 4) * i]); }
      const metalStroke = (draw, lw) => {
        g.save(); g.lineCap = 'round'; g.lineJoin = 'round';
        g.translate(0.7, 1.1); g.strokeStyle = 'rgba(0,0,0,0.75)'; g.fillStyle = 'rgba(0,0,0,0.75)'; g.lineWidth = lw + 1; draw();
        g.translate(-0.7, -1.1); g.strokeStyle = metal[1]; g.fillStyle = metal[1]; g.lineWidth = lw; draw();
        g.translate(-0.35, -0.45); g.strokeStyle = metal[0]; g.fillStyle = 'rgba(0,0,0,0)'; g.globalAlpha = 0.55; g.lineWidth = lw * 0.35; draw();
        g.restore();
      };
      if (th.rail === 'tribal') {
        const segsH = [[CG + 6, W / 2 - SG - 14], [W / 2 + SG + 14, W - CG - 6]], segsV = [[CG + 6, H - CG - 6]];
        for (const [a, b] of segsH) { runs.push([a, -railMid, 0, b - a], [a, H + railMid, 0, b - a]); }
        for (const [a, b] of segsV) { runs.push([-railMid, a, Math.PI / 2, b - a], [W + railMid, a, Math.PI / 2, b - a]); }
        const [orange, cream, dark, rust] = rail.band;
        for (const [x, y, ang, len] of runs) {
          g.save(); g.translate(x, y); g.rotate(ang);
          g.fillStyle = 'rgba(25,8,2,0.55)'; g.fillRect(0, -10, len, 20);
          g.strokeStyle = cream; g.lineWidth = 1.4; g.beginPath(); g.moveTo(0, -9.5); g.lineTo(len, -9.5); g.moveTo(0, 9.5); g.lineTo(len, 9.5); g.stroke();
          g.strokeStyle = orange; g.lineWidth = 1; g.beginPath(); g.moveTo(0, -6.8); g.lineTo(len, -6.8); g.moveTo(0, 6.8); g.lineTo(len, 6.8); g.stroke();
          const n = Math.max(1, Math.round(len / 21)), step = len / n;
          for (let i = 0; i < n; i++) {
            const uc = (i + 0.5) * step;
            const wx = x + Math.cos(ang) * uc, wy = y + Math.sin(ang) * uc;
            if (sights.some(([sx, sy]) => Math.hypot(sx - wx, sy - wy) < 13)) continue;
            g.fillStyle = i % 2 ? rust : orange; g.strokeStyle = dark; g.lineWidth = 1;
            g.beginPath(); g.moveTo(uc - 7.5, 0); g.lineTo(uc, -4.6); g.lineTo(uc + 7.5, 0); g.lineTo(uc, 4.6); g.closePath(); g.fill(); g.stroke();
            g.fillStyle = cream; g.beginPath(); g.arc(uc, 0, 1.4, 0, Math.PI * 2); g.fill();
            g.fillStyle = cream;
            const ue = uc + step / 2;
            if (i < n - 1) { g.beginPath(); g.moveTo(ue - 2.6, -5.6); g.lineTo(ue + 2.6, -5.6); g.lineTo(ue, -1.6); g.closePath(); g.fill(); g.beginPath(); g.moveTo(ue - 2.6, 5.6); g.lineTo(ue + 2.6, 5.6); g.lineTo(ue, 1.6); g.closePath(); g.fill(); }
          }
          g.restore();
        }
        // sights: woven "eye" medallions
        for (const [x, y] of sights) {
          const vert = x < 0 || x > W;
          g.save(); g.translate(x, y); if (vert) g.rotate(Math.PI / 2);
          g.fillStyle = 'rgba(0,0,0,0.45)'; g.beginPath(); g.ellipse(0.6, 1, 9.5, 6.2, 0, 0, Math.PI * 2); g.fill();
          g.fillStyle = cream; g.beginPath(); g.ellipse(0, 0, 9.5, 6.2, 0, 0, Math.PI * 2); g.fill();
          g.fillStyle = dark; g.beginPath(); g.ellipse(0, 0, 7, 4.3, 0, 0, Math.PI * 2); g.fill();
          g.fillStyle = orange; g.beginPath(); g.arc(0, 0, 2.6, 0, Math.PI * 2); g.fill();
          g.restore();
        }
      } else if (th.rail === 'filigree') {
        // metal scrollwork growing out of every pocket along the rails
        const spiral = (cx, cy, r0, a0, turns, dir) => {
          g.beginPath();
          for (let t = 0; t <= 1.0001; t += 0.04) {
            const a = a0 + dir * t * turns * Math.PI * 2, r = r0 * (1 - 0.8 * t);
            const px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r;
            t ? g.lineTo(px, py) : g.moveTo(px, py);
          }
          g.stroke();
        };
        const leaf = (u, v, ang, len) => {
          g.save(); g.translate(u, v); g.rotate(ang);
          g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(len * 0.5, -len * 0.32, len, 0); g.quadraticCurveTo(len * 0.5, len * 0.32, 0, 0); g.fill();
          g.restore();
        };
        const scrollRun = (len, flip) => {
          // two interlaced vines with alternating curls and leaves
          for (const ph of [0, Math.PI]) {
            const vAt = u => Math.sin(u / len * Math.PI * 2 + ph) * 7 * (1 - u / len * 0.45);
            g.beginPath();
            for (let u = 0; u <= len; u += 3) { const v = vAt(u); u ? g.lineTo(u, v) : g.moveTo(u, v); }
            g.stroke();
          }
          const k = Math.max(2, Math.round(len / 30));
          for (let i = 0; i < k; i++) {
            const u = (i + 0.55) * len / (k + 0.3), side = (i % 2 ? 1 : -1) * flip, r = 8.5 * (1 - i / (k + 2.5));
            spiral(u + r * 0.4, side * (r * 0.85 + 2.5), r, side > 0 ? -Math.PI / 2 : Math.PI / 2, 1.2, side);
            leaf(u - 3, -side * 3, -side * 0.7 - Math.PI * 0.85, 9.5 * (1 - i / (k + 3)));
          }
          spiral(len + 3, 0, 5, Math.PI, 1.3, flip);
        };
        const pocketRun = (x, y, ang, len, flip) => {
          g.save(); g.translate(x, y); g.rotate(ang);
          metalStroke(() => scrollRun(len, flip), 2);
          g.restore();
        };
        // crown: an arc of scrollwork hugging each pocket on the rail side, curled at both ends with a leaf on top
        const crown = p => {
          const R0 = p.r + 1 + 8 + 6, TAU = Math.PI * 2;
          const ok = a => {
            const x = p.x + Math.cos(a) * R0, y = p.y + Math.sin(a) * R0;
            return (x < -JL - 5 || x > W + JL + 5 || y < -JL - 5 || y > H + JL + 5) && x > -M + 12 && x < W + M - 12 && y > -M + 12 && y < H + M - 12;
          };
          let a0 = 0;
          for (let i = 0; i < 64; i++) if (!ok(i / 64 * TAU)) { a0 = i / 64 * TAU; break; }
          const ranges = []; let cur = null;
          for (let i = 1; i <= 128; i++) {
            const a = a0 + i / 128 * TAU;
            if (ok(a)) { if (cur) cur[1] = a; else cur = [a, a]; } else if (cur) { ranges.push(cur); cur = null; }
          }
          metalStroke(() => {
            for (const [s0, e0] of ranges) {
              const s1 = s0 + 0.1, e1 = e0 - 0.1; if (e1 <= s1) continue;
              g.beginPath(); g.arc(p.x, p.y, R0, s1, e1); g.stroke();
              g.beginPath(); g.arc(p.x, p.y, R0 + 5, s1 + 0.35, e1 - 0.35); g.stroke();
              for (const [a, d] of [[s1, 1], [e1, -1]]) {
                const ex = p.x + Math.cos(a) * (R0 + 5), ey = p.y + Math.sin(a) * (R0 + 5);
                spiral(ex, ey, 5, a + Math.PI, 1.25, d);
              }
              const m = (s1 + e1) / 2;
              leaf(p.x + Math.cos(m) * (R0 + 5), p.y + Math.sin(m) * (R0 + 5), m, 11);
              leaf(p.x + Math.cos(m - 0.3) * (R0 + 5), p.y + Math.sin(m - 0.3) * (R0 + 5), m - 0.6, 8);
              leaf(p.x + Math.cos(m + 0.3) * (R0 + 5), p.y + Math.sin(m + 0.3) * (R0 + 5), m + 0.6, 8);
            }
          }, 2);
        };
        P.POCKETS.forEach(crown);
        const CL = 140, CV = 112, SL = 84;
        // corners: along the long rail and down the short rail
        pocketRun(CG + 14, -railMid, 0, CL, 1); pocketRun(W - CG - 14, -railMid, Math.PI, CL, -1);
        pocketRun(CG + 14, H + railMid, 0, CL, -1); pocketRun(W - CG - 14, H + railMid, Math.PI, CL, 1);
        pocketRun(-railMid, CG + 14, Math.PI / 2, CV, -1); pocketRun(-railMid, H - CG - 14, -Math.PI / 2, CV, 1);
        pocketRun(W + railMid, CG + 14, Math.PI / 2, CV, 1); pocketRun(W + railMid, H - CG - 14, -Math.PI / 2, CV, -1);
        // side pockets: both directions
        pocketRun(W / 2 + SG + 18, -railMid, 0, SL, -1); pocketRun(W / 2 - SG - 18, -railMid, Math.PI, SL, 1);
        pocketRun(W / 2 + SG + 18, H + railMid, 0, SL, 1); pocketRun(W / 2 - SG - 18, H + railMid, Math.PI, SL, -1);
        for (const [x, y] of sights) {
          const gr = g.createRadialGradient(x - 1, y - 1, 0.3, x, y, 3.6);
          gr.addColorStop(0, metal[0]); gr.addColorStop(0.6, metal[1]); gr.addColorStop(1, metal[2]);
          g.fillStyle = 'rgba(0,0,0,0.6)'; g.beginPath(); g.arc(x + 0.5, y + 0.9, 3.6, 0, Math.PI * 2); g.fill();
          g.fillStyle = gr; g.beginPath(); g.arc(x, y, 3.4, 0, Math.PI * 2); g.fill();
        }
      } else {
        // leather: double stitching along both edges + pearl sights
        g.save(); outerPath(); g.clip();
        g.strokeStyle = rail.stitch; g.lineWidth = 1.1; g.setLineDash([4, 3]);
        roundRect(g, ox + 7, oy + 7, ow - 14, oh - 14, OUT - 7); g.stroke();
        g.strokeRect(-JL - 8, -JL - 8, W + 2 * JL + 16, H + 2 * JL + 16);
        g.setLineDash([]);
        g.restore();
        for (const [x, y] of sights) {
          const gr = g.createRadialGradient(x - 1.2, y - 1.2, 0.3, x, y, 4.4);
          gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.7, '#e7ddd2'); gr.addColorStop(1, '#9d8f82');
          g.fillStyle = 'rgba(0,0,0,0.5)'; g.beginPath(); g.arc(x + 0.5, y + 1, 4.2, 0, Math.PI * 2); g.fill();
          g.fillStyle = gr; g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
        }
      }

      // venue name on a metal plaque in the head rail
      if (this.plate) {
        g.save(); g.translate(-railMid, H / 2); g.rotate(-Math.PI / 2);
        g.font = '700 9.5px "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        const txt = this.plate.toUpperCase().split('').join('\u2009');
        const tw = g.measureText(txt).width + 24, ph = 19;
        const pg = g.createLinearGradient(0, -ph / 2, 0, ph / 2);
        pg.addColorStop(0, metal[0]); pg.addColorStop(0.45, metal[1]); pg.addColorStop(1, metal[2]);
        g.fillStyle = 'rgba(0,0,0,0.55)'; roundRect(g, -tw / 2 + 0.8, -ph / 2 + 1.4, tw, ph, 5); g.fill();
        g.fillStyle = pg; roundRect(g, -tw / 2, -ph / 2, tw, ph, 5); g.fill();
        g.strokeStyle = 'rgba(0,0,0,0.3)'; g.lineWidth = 0.8; roundRect(g, -tw / 2 + 2.5, -ph / 2 + 2.5, tw - 5, ph - 5, 3); g.stroke();
        g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillText(txt, 0, 1.3);
        g.fillStyle = 'rgba(38,26,8,0.9)'; g.fillText(txt, 0, 0.5);
        g.restore();
      }

      // cloth: vivid colour under a big elliptical spotlight, darker toward the cushions
      g.save(); g.beginPath(); g.rect(-JL, -JL, W + 2 * JL, H + 2 * JL); g.clip();
      g.save(); g.translate(W / 2, H / 2); g.scale(1, 0.64);
      const spot = g.createRadialGradient(0, 0, 0, 0, 0, W * 0.64);
      spot.addColorStop(0, shade(felt, 46)); spot.addColorStop(0.35, shade(felt, 22)); spot.addColorStop(0.75, shade(felt, -6)); spot.addColorStop(1, shade(felt, -30));
      g.fillStyle = spot; g.fillRect(-W, -H * 2, W * 2, H * 4);
      g.restore();
      const nc = document.createElement('canvas'); nc.width = nc.height = 96;
      const nx = nc.getContext('2d'), nd = nx.createImageData(96, 96);
      for (let i = 0; i < nd.data.length; i += 4) { const v = rnd() * 255; nd.data[i] = nd.data[i + 1] = nd.data[i + 2] = v; nd.data[i + 3] = 6; }
      nx.putImageData(nd, 0, 0);
      g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = g.createPattern(nc, 'repeat'); g.fillRect(0, 0, c.width, c.height); g.restore();
      g.restore();
      // markings: head string and spots
      g.strokeStyle = 'rgba(255,255,255,0.2)'; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(P.KITCHEN_X, 0); g.lineTo(P.KITCHEN_X, H); g.stroke();
      g.fillStyle = 'rgba(255,255,255,0.35)';
      g.beginPath(); g.arc(P.FOOT.x, P.FOOT.y, 2, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.arc(P.HEAD.x, P.HEAD.y, 2, 0, Math.PI * 2); g.fill();

      // cushion shadows cast onto the bed
      const shadowStrip = (x, y, w, h, dir) => {
        const gr = dir === 'v' ? g.createLinearGradient(x, 0, x + w, 0) : g.createLinearGradient(0, y, 0, y + h);
        gr.addColorStop(0, 'rgba(0,0,0,0.28)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = gr;
        g.fillRect(Math.min(x, x + w), Math.min(y, y + h), Math.abs(w), Math.abs(h));
      };
      shadowStrip(CG, 0, W - 2 * CG, 9, 'h'); shadowStrip(CG, H, W - 2 * CG, -9, 'h');
      shadowStrip(0, CG, 9, H - 2 * CG, 'v'); shadowStrip(W, CG, -9, H - 2 * CG, 'v');

      // cushions: cloth-covered rubber with a bright nose and a darker back
      const cush = [
        [[CG, 0], [W / 2 - SG, 0], [W / 2 - SG + 5, -JL], [CG - JL + 2, -JL], 0, -1],
        [[W / 2 + SG, 0], [W - CG, 0], [W - CG + JL - 2, -JL], [W / 2 + SG - 5, -JL], 0, -1],
        [[CG, H], [W / 2 - SG, H], [W / 2 - SG + 5, H + JL], [CG - JL + 2, H + JL], 0, 1],
        [[W / 2 + SG, H], [W - CG, H], [W - CG + JL - 2, H + JL], [W / 2 + SG - 5, H + JL], 0, 1],
        [[0, CG], [0, H - CG], [-JL, H - CG + JL - 2], [-JL, CG - JL + 2], -1, 0],
        [[W, CG], [W, H - CG], [W + JL, H - CG + JL - 2], [W + JL, CG - JL + 2], 1, 0]
      ];
      for (const q of cush) {
        const [a, b, cc, d, ox2, oy2] = q;
        const gr = g.createLinearGradient(a[0], a[1], a[0] + ox2 * JL, a[1] + oy2 * JL);
        gr.addColorStop(0, shade(felt, 34)); gr.addColorStop(0.18, shade(felt, 4)); gr.addColorStop(1, shade(felt, -44));
        g.fillStyle = gr;
        g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(cc[0], cc[1]); g.lineTo(d[0], d[1]); g.closePath(); g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.22)'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
        g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 0.8;
        g.beginPath(); g.moveTo(b[0], b[1]); g.lineTo(cc[0], cc[1]); g.moveTo(d[0], d[1]); g.lineTo(a[0], a[1]); g.stroke();
      }

      // pockets: deep black holes in a liner cup that is cut into the rail (the jaws on the cloth stay visible)
      P.POCKETS.forEach(p => {
        const pr = p.r + 1, cup = pr + 8;
        g.save();
        g.beginPath(); g.rect(-M, -M, W + 2 * M, H + 2 * M); g.rect(0, 0, W, H); g.clip('evenodd');
        g.fillStyle = 'rgba(0,0,0,0.45)'; g.beginPath(); g.arc(p.x + 1, p.y + 2, cup + 2, 0, Math.PI * 2); g.fill();
        const lg = g.createRadialGradient(p.x - cup * 0.3, p.y - cup * 0.35, 1, p.x, p.y, cup);
        lg.addColorStop(0, '#3a3a3e'); lg.addColorStop(0.7, '#141416'); lg.addColorStop(1, '#050506');
        g.fillStyle = lg; g.beginPath(); g.arc(p.x, p.y, cup, 0, Math.PI * 2); g.fill();
        g.strokeStyle = metal[2]; g.lineWidth = 1.2; g.beginPath(); g.arc(p.x, p.y, cup - 0.6, 0, Math.PI * 2); g.stroke();
        g.strokeStyle = metal[0]; g.globalAlpha = 0.5; g.lineWidth = 1;
        g.beginPath(); g.arc(p.x, p.y, cup - 0.6, Math.PI * 1.05, Math.PI * 1.65); g.stroke();
        g.restore();
        const hole = g.createRadialGradient(p.x, p.y + pr * 0.25, pr * 0.2, p.x, p.y, pr);
        hole.addColorStop(0, '#000'); hole.addColorStop(0.75, '#020202'); hole.addColorStop(1, '#1d1d20');
        g.fillStyle = hole; g.beginPath(); g.arc(p.x, p.y, pr, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(0,0,0,0.8)'; g.lineWidth = 1.2;
        g.beginPath(); g.arc(p.x, p.y, pr + 0.4, 0, Math.PI * 2); g.stroke();
      });

      // ball-return tray: a tube beside the foot rail (same rail finish) where potted balls roll down and line up
      if (this.trayOn) {
        g.save(); g.shadowColor = 'rgba(0,0,0,0.5)'; g.shadowBlur = 12 * s; g.shadowOffsetY = 4 * s;
        const housing = g.createLinearGradient(TX - TW - 7, 0, TX + TW + 7, 0);
        housing.addColorStop(0, rail.bot); housing.addColorStop(0.3, rail.top); housing.addColorStop(0.7, rail.mid); housing.addColorStop(1, rail.bot);
        g.fillStyle = housing; roundRect(g, TX - TW - 7, TY0 - 7, 2 * TW + 14, TY1 - TY0 + 14, TW + 7); g.fill(); g.restore();
        const ch = g.createLinearGradient(TX - TW, 0, TX + TW, 0);
        ch.addColorStop(0, '#020202'); ch.addColorStop(0.45, '#1e1e22'); ch.addColorStop(0.55, '#1e1e22'); ch.addColorStop(1, '#020202');
        g.fillStyle = ch; roundRect(g, TX - TW, TY0, 2 * TW, TY1 - TY0, TW); g.fill();
        g.strokeStyle = metal[1]; g.globalAlpha = 0.55; g.lineWidth = 1.2; roundRect(g, TX - TW - 1, TY0 - 1, 2 * TW + 2, TY1 - TY0 + 2, TW + 1); g.stroke(); g.globalAlpha = 1;
        g.strokeStyle = 'rgba(255,255,255,0.14)'; g.lineWidth = 1; roundRect(g, TX - TW - 6, TY0 - 6, 2 * TW + 12, TY1 - TY0 + 12, TW + 6); g.stroke();
      }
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
