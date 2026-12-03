'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_SETTINGS = {
  google_client_id: '',
  google_client_secret: '',
  public_base_url: '',
  landing_enabled: '1',
  registration_enabled: '1',
  starting_coins: '1000',
  bots_enabled: '1',
  bot_wait_seconds: '8'
};

function openDb(dataDir) {
  let file = ':memory:';
  if (dataDir !== ':memory:') {
    fs.mkdirSync(dataDir, { recursive: true });
    file = path.join(dataDir, 'your8pool.db');
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return wrap(db);
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT,
      email TEXT,
      google_sub TEXT UNIQUE,
      role TEXT NOT NULL DEFAULT 'user',
      approved INTEGER NOT NULL DEFAULT 0,
      coins INTEGER NOT NULL DEFAULT 1000,
      xp INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      coop_wins INTEGER NOT NULL DEFAULT 0,
      cues TEXT NOT NULL DEFAULT '["standard"]',
      equipped_cue TEXT NOT NULL DEFAULT 'standard',
      totp_secret TEXT,
      totp_pending TEXT,
      totp_enabled INTEGER NOT NULL DEFAULT 0,
      totp_last_step INTEGER NOT NULL DEFAULT 0,
      last_daily TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      table_id TEXT,
      fee INTEGER NOT NULL DEFAULT 0,
      p1 INTEGER, p2 INTEGER,
      winner INTEGER,
      status TEXT NOT NULL,
      reason TEXT,
      shots INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      ended_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_matches_p1 ON matches(p1);
    CREATE INDEX IF NOT EXISTS idx_matches_p2 ON matches(p2);
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      actor_id INTEGER,
      action TEXT NOT NULL,
      target TEXT,
      detail TEXT
    );
  `);
  const row = db.prepare('SELECT version FROM schema_version').get();
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (1)').run();
  // v2: computer opponents are not users; their display name is kept on the match row
  if (!db.prepare('PRAGMA table_info(matches)').all().some(c => c.name === 'bot_name')) db.exec('ALTER TABLE matches ADD COLUMN bot_name TEXT');
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);
}

function wrap(db) {
  const cache = new Map();
  const stmt = sql => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  const api = {
    raw: db,
    get: (sql, ...p) => stmt(sql).get(...p),
    all: (sql, ...p) => stmt(sql).all(...p),
    run: (sql, ...p) => stmt(sql).run(...p),
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    getSetting(key) { const r = api.get('SELECT value FROM settings WHERE key = ?', key); return r ? r.value : (DEFAULT_SETTINGS[key] ?? ''); },
    setSetting(key, value) { api.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value)); },
    audit(actorId, action, target, detail) {
      api.run('INSERT INTO audit_log (at, actor_id, action, target, detail) VALUES (?, ?, ?, ?, ?)', Date.now(), actorId ?? null, action, target == null ? null : String(target), detail ? JSON.stringify(detail) : null);
    },
    close() { db.close(); }
  };
  return api;
}

module.exports = { openDb, DEFAULT_SETTINGS };
