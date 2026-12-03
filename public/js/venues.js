/* Procedural SVG silhouettes of Cambodian landmarks for the venue cards (no image assets). */
(function () {
  'use strict';
  const B = 90; // baseline in a 300x90 viewBox
  const pt = a => a.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');

  // Khmer prang (lotus-bud tower) with stepped tiers
  function prang(cx, base, h, w) {
    const L = [[-0.5, 0], [-0.5, 0.3], [-0.42, 0.3], [-0.42, 0.44], [-0.35, 0.44], [-0.31, 0.6], [-0.24, 0.62], [-0.19, 0.76], [-0.12, 0.8], [-0.07, 0.92], [0, 1]];
    const pts = L.map(([x, y]) => [cx + x * w, base - y * h]);
    const R = L.slice(0, -1).reverse().map(([x, y]) => [cx - x * w, base - y * h]);
    return `<polygon points="${pt(pts.concat(R))}"/>`;
  }
  // modern Khmer pagoda (vihara) with swept roof tiers and chovea horns
  function pagoda(cx, base, w, h) {
    let s = `<rect x="${cx - w * 0.34}" y="${base - h * 0.38}" width="${w * 0.68}" height="${h * 0.38}"/>`;
    const tiers = [[0.5, 0.38, 0.62], [0.4, 0.56, 0.78], [0.28, 0.72, 0.9]];
    for (const [hw, y0, y1] of tiers) {
      const a = [[cx - w * hw - 6, base - h * y0 - 4], [cx - w * hw, base - h * y0], [cx + w * hw, base - h * y0], [cx + w * hw + 6, base - h * y0 - 4], [cx + w * hw * 0.45, base - h * y1], [cx - w * hw * 0.45, base - h * y1]];
      s += `<polygon points="${pt(a)}"/>`;
    }
    s += `<polygon points="${pt([[cx - 2, base - h * 0.9], [cx + 2, base - h * 0.9], [cx, base - h * 1.08]])}"/>`;
    return s;
  }
  function stupa(cx, base, h, w) {
    return `<path d="M${cx - w / 2} ${base} v-${h * 0.18} h${w * 0.1} q${w * 0.05} -${h * 0.32} ${w * 0.4} -${h * 0.36} q${w * 0.35} ${h * 0.04} ${w * 0.4} ${h * 0.36} h${w * 0.1} v${h * 0.18} z"/>` +
      `<polygon points="${pt([[cx - w * 0.12, base - h * 0.52], [cx + w * 0.12, base - h * 0.52], [cx, base - h]])}"/>`;
  }
  function hill(x0, x1, top) { return `<path d="M${x0} ${B} Q${(x0 + x1) / 2} ${top} ${x1} ${B} z"/>`; }
  function brickTower(cx, base, h, w) {
    let s = `<rect x="${cx - w / 2}" y="${base - h * 0.55}" width="${w}" height="${h * 0.55}"/>`;
    [[0.8, 0.55, 0.7], [0.6, 0.7, 0.82], [0.4, 0.82, 0.92], [0.2, 0.92, 1]].forEach(([k, a, b]) => { s += `<rect x="${cx - w * k / 2}" y="${base - h * b}" width="${w * k}" height="${h * (b - a) + 0.5}"/>`; });
    return s;
  }
  function faceTower(cx, base, h, w) {
    return `<path d="M${cx - w / 2} ${base} v-${h * 0.55} q0 -${h * 0.3} ${w / 2} -${h * 0.45} q${w / 2} ${h * 0.15} ${w / 2} ${h * 0.45} v${h * 0.55} z"/>` +
      `<polygon points="${pt([[cx - w * 0.12, base - h * 0.95], [cx + w * 0.12, base - h * 0.95], [cx, base - h * 1.12]])}"/>`;
  }
  const palms = xs => xs.map(([x, h]) => `<path d="M${x} ${B} q2 -${h * 0.5} -1 -${h}"/><path d="M${x - 1} ${B - h} q-9 -2 -14 5 M${x - 1} ${B - h} q9 -3 14 4 M${x - 1} ${B - h} q-4 -7 -12 -7 M${x - 1} ${B - h} q5 -7 13 -6"/>`).join('');

  const SHAPES = {
    angkor: () => `<rect x="40" y="${B - 14}" width="220" height="14"/>` + prang(85, B - 12, 40, 22) + prang(215, B - 12, 40, 22) + prang(115, B - 12, 50, 26) + prang(185, B - 12, 50, 26) + prang(150, B - 12, 70, 34) + palms([[22, 40], [278, 34]]),
    bayon: () => `<rect x="60" y="${B - 16}" width="180" height="16"/>` + [[80, 34], [102, 44], [124, 52], [150, 64], [176, 52], [198, 44], [220, 34]].map(([x, h]) => faceTower(x, B - 14, h, 20)).join('') + palms([[30, 36]]),
    stupa: () => hill(40, 260, 30) + stupa(150, B - 34, 50, 44) + pagoda(208, B - 22, 46, 30) + palms([[70, 30]]),
    hill: () => `<path d="M0 ${B} L60 48 L110 60 L170 30 L240 52 L300 40 V${B} z"/>` + pagoda(168, 33, 46, 26),
    prasat: () => hill(0, 300, 62) + prang(150, B - 22, 48, 28) + `<rect x="118" y="${B - 24}" width="64" height="6"/>` + pagoda(230, B - 14, 44, 30) + palms([[60, 34]]),
    brick: () => brickTower(100, B, 52, 28) + brickTower(155, B, 64, 34) + brickTower(210, B, 48, 26) + palms([[40, 38], [262, 32]]),
    gate: () => `<rect x="70" y="${B - 30}" width="160" height="30"/><rect x="138" y="${B - 22}" width="24" height="22" fill="rgba(0,0,0,0)"/>` + faceTower(150, B - 28, 46, 34) + faceTower(95, B - 28, 26, 20) + faceTower(205, B - 28, 26, 20) + palms([[30, 34], [270, 36]]),
    cliff: () => `<path d="M0 ${B} L0 70 L90 64 L150 46 L200 36 L230 30 L300 22 V${B} z"/>` + prang(228, 32, 36, 22) + `<rect x="160" y="40" width="40" height="6"/><rect x="120" y="52" width="30" height="5"/>`
  };

  function skyline(type) {
    const body = (SHAPES[type] || SHAPES.angkor)();
    return `<svg class="skyline" viewBox="0 0 300 90" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g fill="rgba(4,6,10,0.92)" stroke="rgba(4,6,10,0.92)" stroke-width="1.5">${body}</g></svg>`;
  }
  function sky(t) {
    return `<svg class="sky" viewBox="0 0 300 128" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="g_${t.id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0e1a2e"/><stop offset="0.55" stop-color="${t.felt}"/><stop offset="1" stop-color="${t.accent}"/></linearGradient>
      <radialGradient id="s_${t.id}" cx="0.72" cy="0.7" r="0.25"><stop offset="0" stop-color="${t.accent}" stop-opacity="0.95"/><stop offset="1" stop-color="${t.accent}" stop-opacity="0"/></radialGradient></defs>
      <rect width="300" height="128" fill="url(#g_${t.id})"/><rect width="300" height="128" fill="url(#s_${t.id})"/></svg>`;
  }
  window.Venues = { skyline, sky };
})();
