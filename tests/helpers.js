'use strict';
const { createServer } = require('../server/app');
const { io: ioClient } = require('socket.io-client');

async function startServer(opts = {}) {
  const srv = createServer({ dataDir: ':memory:', authRateLimit: 10000, ...opts });
  const addr = await srv.listen(0, '127.0.0.1');
  srv.base = `http://127.0.0.1:${addr.port}`;
  return srv;
}

/** Minimal HTTP client with a cookie jar and the CSRF header. */
class Client {
  constructor(base) { this.base = base; this.cookies = {}; }
  cookieHeader() { return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, path, body, extraHeaders = {}) {
    const headers = { 'X-Requested-With': 'your8pool', ...extraHeaders };
    if (this.cookieHeader()) headers.Cookie = this.cookieHeader();
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(this.base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/Max-Age=0/i.test(c)) delete this.cookies[k]; else this.cookies[k] = v;
    }
    let data = null;
    const text = await res.text();
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  get(p, h) { return this.req('GET', p, undefined, h); }
  post(p, b, h) { return this.req('POST', p, b === undefined ? {} : b, h); }
  put(p, b) { return this.req('PUT', p, b); }
  patch(p, b) { return this.req('PATCH', p, b); }
  del(p) { return this.req('DELETE', p); }
  socket() {
    return new Promise((resolve, reject) => {
      const s = ioClient(this.base, { transports: ['websocket'], extraHeaders: { Cookie: this.cookieHeader() }, reconnection: false, forceNew: true });
      // buffer early events so tests can assert on messages sent right after connect
      s.early = [];
      s.onAny((ev, d) => { if (s.early) s.early.push([ev, d]); });
      setTimeout(() => { s.early = null; }, 2000);
      s.once('hello', () => resolve(s));
      s.once('connect_error', reject);
    });
  }
}

async function registered(base, username, password = 'Password123!') {
  const c = new Client(base);
  const r = await c.post('/api/auth/register', { username, password, displayName: username });
  if (r.status !== 201) throw new Error('register failed ' + JSON.stringify(r.data));
  c.user = r.data.user;
  return c;
}

function once(socket, ev, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout waiting for ' + ev)), timeout);
    socket.once(ev, d => { clearTimeout(t); resolve(d); });
  });
}
const emit = (socket, ev, data) => new Promise(r => socket.emit(ev, data || {}, r));

module.exports = { startServer, Client, registered, once, emit };
