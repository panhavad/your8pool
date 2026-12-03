/* Shared game constants (server + browser). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PoolConstants = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Challenge areas: Cambodian provinces and their landmark temples (felt colour per venue, like the original's cities)
  const TABLES = [
    { id: 'phnom_penh', province: 'Phnom Penh', provinceKm: 'ភ្នំពេញ', temple: 'Wat Phnom', templeKm: 'វត្តភ្នំ', fee: 50, minLevel: 1, felt: '#1d7a48', accent: '#c9a227', skyline: 'stupa' },
    { id: 'kampot', province: 'Kampot', provinceKm: 'កំពត', temple: 'Wat Sampov Pram', templeKm: 'វត្តសំពៅប្រាំ', fee: 100, minLevel: 1, felt: '#1b5f8c', accent: '#d8b45a', skyline: 'hill' },
    { id: 'battambang', province: 'Battambang', provinceKm: 'បាត់ដំបង', temple: 'Wat Ek Phnom', templeKm: 'វត្តឯកភ្នំ', fee: 250, minLevel: 2, felt: '#14706f', accent: '#cfa64a', skyline: 'prasat' },
    { id: 'kampong_thom', province: 'Kampong Thom', provinceKm: 'កំពង់ធំ', temple: 'Sambor Prei Kuk', templeKm: 'សំបូរព្រៃគុក', fee: 500, minLevel: 3, felt: '#4f6b25', accent: '#d9a441', skyline: 'brick' },
    { id: 'banteay_meanchey', province: 'Banteay Meanchey', provinceKm: 'បន្ទាយមានជ័យ', temple: 'Banteay Chhmar', templeKm: 'បន្ទាយឆ្មារ', fee: 1000, minLevel: 4, felt: '#6d1f2c', accent: '#e0b75e', skyline: 'gate' },
    { id: 'preah_vihear', province: 'Preah Vihear', provinceKm: 'ព្រះវិហារ', temple: 'Prasat Preah Vihear', templeKm: 'ប្រាសាទព្រះវិហារ', fee: 2500, minLevel: 5, felt: '#46306d', accent: '#e3c06b', skyline: 'cliff' },
    { id: 'siem_reap_bayon', province: 'Siem Reap', provinceKm: 'សៀមរាប', temple: 'Bayon', templeKm: 'ប្រាសាទបាយ័ន', fee: 10000, minLevel: 8, felt: '#7a2418', accent: '#f0c96e', skyline: 'bayon' },
    { id: 'angkor_wat', province: 'Siem Reap', provinceKm: 'សៀមរាប', temple: 'Angkor Wat', templeKm: 'អង្គរវត្ត', fee: 50000, minLevel: 12, felt: '#263943', accent: '#f5d27a', skyline: 'angkor' }
  ].map(t => ({ ...t, name: t.temple, city: t.province }));

  // Table ids used by earlier versions (kept so old match history and clients keep working)
  const LEGACY_TABLES = { downtown: 'phnom_penh', london: 'kampot', sydney: 'kampong_thom', moscow: 'preah_vihear', tokyo: 'siem_reap_bayon', vegas: 'angkor_wat' };

  // aim: guideline length multiplier, power (Force): max speed multiplier, spin: spin multiplier, time: extra shot-clock seconds
  const CUES = [
    { id: 'standard', name: 'Standard Cue', price: 0, aim: 1.0, power: 1.0, spin: 1.0, time: 0, color: '#c8a165', butt: '#2b1a0e', tip: '#e8e0d0' },
    { id: 'oak', name: 'Mekong Oak', price: 1000, aim: 1.15, power: 1.03, spin: 1.1, time: 1, color: '#9a6232', butt: '#3a2210', tip: '#f5f5f5' },
    { id: 'viper', name: 'Naga Strike', price: 5000, aim: 1.3, power: 1.06, spin: 1.2, time: 2, color: '#2f6f4f', butt: '#14281d', tip: '#d4e157' },
    { id: 'dragon', name: 'Garuda Wing', price: 20000, aim: 1.5, power: 1.1, spin: 1.3, time: 3, color: '#8e2a22', butt: '#2a0c08', tip: '#ffca28' },
    { id: 'legend', name: 'Angkor Legend', price: 100000, aim: 1.8, power: 1.12, spin: 1.5, time: 5, color: '#b88a2e', butt: '#1a1208', tip: '#ffffff' }
  ];

  const COOP = { maxShots: 40, baseReward: 200, perShotLeft: 10, xp: 80 };
  const XP = { win: 100, loss: 25 };
  const TURN_SECONDS = 30;
  const RECONNECT_SECONDS = 30;
  const DAILY = { min: 50, max: 500 };
  // Spin & Win wheel segments (server picks one, client spins to it)
  const DAILY_WHEEL = [50, 100, 250, 75, 500, 150, 300, 100];
  const STARTING_COINS = 1000;

  // Total XP needed to reach a level: L1=0, L2=100, L3=300, L4=600 ...
  function xpForLevel(level) {
    const l = Math.max(1, Math.floor(level));
    return 50 * l * (l - 1);
  }
  function levelFromXp(xp) {
    let l = 1;
    while (xpForLevel(l + 1) <= xp && l < 999) l++;
    return l;
  }

  function getTable(id) { const real = LEGACY_TABLES[id] || id; return TABLES.find(t => t.id === real) || null; }
  function getCue(id) { return CUES.find(c => c.id === id) || CUES[0]; }
  function turnSecondsFor(cue) { return TURN_SECONDS + Math.max(0, Math.min(10, Number(cue && cue.time) || 0)); }

  return { TABLES, LEGACY_TABLES, CUES, COOP, XP, TURN_SECONDS, RECONNECT_SECONDS, DAILY, DAILY_WHEEL, STARTING_COINS, xpForLevel, levelFromXp, getTable, getCue, turnSecondsFor };
});
