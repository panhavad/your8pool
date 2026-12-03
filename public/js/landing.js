(function () {
  'use strict';
  const strip = document.getElementById('venuesStrip');
  for (const t of PoolConstants.TABLES) {
    const s = document.createElement('span');
    s.textContent = `${t.temple} · ${t.province}`;
    strip.appendChild(s);
  }
  // Attract mode: the real renderer playing practice frames by itself
  const game = new PoolGame({ canvas: document.getElementById('demoCanvas'), demo: true, muted: true });
  game.setTable({ felt: '#26343c', plate: 'Angkor Wat', theme: 'angkor_wat' });
  game.load({ state: PoolRules.newGame('practice', Math.floor(Math.random() * 1e9)), local: true, cue: PoolConstants.getCue('legend') });
  game.nextDemo = performance.now() + 1200;
})();
