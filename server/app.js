'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { Server } = require('socket.io');
const { openDb } = require('./db');
const S = require('./session');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SHARED_DIR = path.join(ROOT, 'shared');
const VIEWS_DIR = path.join(__dirname, 'views');

/** Content hash of every client-facing file: changes whenever the code changes, busting browser caches. */
function computeBuildId() {
  const h = crypto.createHash('sha256');
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else { h.update(p.slice(ROOT.length)); h.update(fs.readFileSync(p)); }
    }
  };
  [PUBLIC_DIR, SHARED_DIR, VIEWS_DIR].forEach(d => fs.existsSync(d) && walk(d));
  h.update(require('../package.json').version);
  return h.digest('hex').slice(0, 12);
}

function createServer(opts = {}) {
  const dataDir = opts.dataDir || process.env.DATA_DIR || path.join(ROOT, 'data');
  const db = openDb(dataDir);
  const sessions = S.createSessionStore(db);
  const buildId = computeBuildId();
  const hub = {};
  const app = express();
  const server = http.createServer(app);

  app.disable('x-powered-by');
  app.set('trust proxy', opts.trustProxy ?? process.env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal');

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        upgradeInsecureRequests: null
      }
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'same-origin' }
  }));

  const limiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: Number(opts.authRateLimit ?? process.env.AUTH_RATE_LIMIT ?? 40),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts, please wait a few minutes' }
  });

  // session loader
  app.use((req, res, next) => {
    const token = S.parseCookies(req.headers.cookie)[S.COOKIE];
    req.sessionToken = token || null;
    req.user = token ? sessions.lookup(token) : null;
    next();
  });

  // API hardening: no caching, CSRF protection (custom header + same-origin check), JSON only
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('x-requested-with') !== 'your8pool') return res.status(403).json({ error: 'CSRF check failed' });
      const origin = req.get('origin');
      if (origin) {
        let oh = '';
        try { oh = new URL(origin).host; } catch { /* invalid */ }
        if (oh !== (req.get('x-forwarded-host') || req.get('host'))) return res.status(403).json({ error: 'Cross-origin request blocked' });
      }
    }
    next();
  });
  app.use(express.json({ limit: '32kb' }));

  const requireAuth = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Please sign in' });
  const requireApproved = (req, res, next) => req.user.approved ? next() : res.status(403).json({ error: 'Your account is waiting for admin approval', pending: true });
  const requireAdmin = (req, res, next) => req.user.role === 'admin' && req.user.approved ? next() : res.status(403).json({ error: 'Admin only' });

  const ctx = { db, sessions, hub, limiter, buildId, requireAuth, requireApproved, requireAdmin };

  app.get('/api/version', (req, res) => res.json({ version: buildId }));
  app.get('/healthz', (req, res) => res.json({ ok: true, version: buildId }));
  app.use('/api/auth', require('./routes/auth')(ctx));
  app.use('/api', require('./routes/me')(ctx));
  app.use('/api/admin', require('./routes/admin')(ctx));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ---- pages (templated with build id so assets are always fresh) ----
  const pageCache = new Map();
  function sendPage(res, name) {
    let html = process.env.NODE_ENV === 'production' ? pageCache.get(name) : null;
    if (!html) {
      html = fs.readFileSync(path.join(VIEWS_DIR, name), 'utf8').replaceAll('{{V}}', buildId);
      pageCache.set(name, html);
    }
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
    res.type('html').send(html);
  }
  app.get('/', (req, res) => {
    if (db.getSetting('landing_enabled') !== '1') return res.redirect(req.user ? '/app' : '/login');
    sendPage(res, 'landing.html');
  });
  app.get('/login', (req, res) => req.user ? res.redirect('/app') : sendPage(res, 'login.html'));
  app.get('/app', (req, res) => req.user ? sendPage(res, 'app.html') : res.redirect('/login'));

  const staticOpts = {
    index: false, etag: true, lastModified: true,
    setHeaders: res => res.setHeader('Cache-Control', 'no-cache')
  };
  app.use('/shared', express.static(SHARED_DIR, staticOpts));
  app.use(express.static(PUBLIC_DIR, staticOpts));

  app.use((req, res) => res.status(404).type('text').send('Not found'));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ error: 'Invalid request body' });
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  });

  const io = new Server(server, { maxHttpBufferSize: 16 * 1024, pingInterval: 20000, pingTimeout: 20000 });
  const rt = require('./realtime')(ctx, io);
  const purge = setInterval(() => sessions.purgeExpired(), 3600 * 1000);
  purge.unref();

  return {
    app, server, io, db, ctx, buildId,
    listen(port, host) { return new Promise(r => server.listen(port, host, () => r(server.address()))); },
    async close() {
      clearInterval(purge); rt.close();
      // io.close() also closes the underlying HTTP server
      await new Promise(r => io.close(() => r()));
      db.close();
    }
  };
}

module.exports = { createServer, computeBuildId };
