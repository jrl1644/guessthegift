// Guess the Gift: a tiny self-hosted server. Node 22+, no dependencies.
// Each family signs in with a name and password and only ever sees its own kids, gifts and guesses.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const store = require('./lib/store');
const scorer = require('./lib/scorer');

const env = process.env;
const PORT = +env.PORT || 8080;
const PUBLIC = path.join(__dirname, 'public');
const VERSION = (() => { try { return fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim() || 'dev'; } catch { return 'dev'; } })();
const SESSION_DAYS = 60;
const ADMIN_HOURS = 12;
const SIGNUP_CODE = env.SIGNUP_CODE || '';
const signupMode = () => (SIGNUP_CODE ? 'code' : env.ALLOW_OPEN_SIGNUP === '1' ? 'open' : 'off');

/* ---------- small helpers ---------- */
const today = () => new Date().toLocaleDateString('en-CA');          // YYYY-MM-DD in the container's TZ
const isChristmasOrLater = () => today().slice(5) >= '12-25';
const clean = (s, n) => String(s ?? '').trim().replace(/\s+/g, ' ').slice(0, n);
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const isPin = s => /^\d{3,8}$/.test(s);
const usedToday = k => k.g.filter(x => x.d === today()).length;

const publicKid = k => ({ id: k.id, name: k.name, won: !!k.won, g: k.g.map(({ r, d }) => ({ r, d })) });
const kidView = (f, k) => ({ id: k.id, name: k.name, won: !!k.won, g: k.g, usedToday: usedToday(k), perDay: f.perDay, gift: k.won || isChristmasOrLater() ? k.gift : null });
const adminView = f => ({ family: f.display, familyLogin: f.name, perDay: f.perDay, kids: f.kids.map(k => ({ id: k.id, name: k.name, gift: k.gift, pin: k.pin, count: k.g.length, won: !!k.won })) });

class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const fail = (status, msg, extra) => { throw new HttpError(status, msg, extra); };

/* ---------- wrong-guess limiter: 5 misses per visitor+target, then a 60 s pause ---------- */
const misses = new Map();
const LOCK_MS = 60000;
function guardTries(key, msg = 'Too many wrong tries. Wait a minute and try again.') {
  const m = misses.get(key);
  if (m && m.n >= 5 && Date.now() - m.t < LOCK_MS) fail(429, msg);
}
function miss(key) { const m = misses.get(key) || { n: 0, t: 0 }; if (Date.now() - m.t > LOCK_MS) m.n = 0; m.n++; m.t = Date.now(); misses.set(key, m); }
// Forwarded headers are only trusted behind a proxy you run (TRUST_PROXY=1); otherwise they can be faked.
const ip = req => ((env.TRUST_PROXY === '1' && (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'])) || req.socket.remoteAddress || '').split(',')[0].trim();

/* ---------- family sign-in cookie ---------- */
const cookie = (req, name) => { const m = String(req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : ''; };
const isHttps = req => req.socket.encrypted || (env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
const setCookie = (req, res, value, maxAge) => res.setHeader('set-cookie', `gtg=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`);
function signIn(req, res, fid) { setCookie(req, res, store.createSession(fid, SESSION_DAYS), SESSION_DAYS * 86400); }
function signOut(req, res) { store.endSession(cookie(req, 'gtg')); setCookie(req, res, '', 0); }

/* ---------- grown-up unlock tokens (in memory, per family) ---------- */
const adminTokens = new Map();
function newAdminToken(fid) { const t = crypto.randomBytes(24).toString('hex'); adminTokens.set(t, { fid, exp: Date.now() + ADMIN_HOURS * 3600e3 }); return t; }
function isAdmin(req, fam) { const e = adminTokens.get(req.headers['x-admin-token']); return !!e && e.exp > Date.now() && e.fid === fam.id; }
function dropAdminTokens(fid) { for (const [t, e] of adminTokens) if (e.fid === fid) adminTokens.delete(t); }

/* ---------- scoring: cached, and identical guesses in flight share one request ---------- */
const inFlight = new Map();
async function score(gift, word) {
  const hit = store.cacheGet(gift, word);
  if (hit) return hit;
  const key = gift.toLowerCase() + '|' + word;
  if (!inFlight.has(key)) inFlight.set(key, scorer.rate(gift, word).then(v => { store.cacheSet(gift, word, v); return v; }).finally(() => inFlight.delete(key)));
  return inFlight.get(key);
}
const scoringKids = new Set();

/* ---------- API ---------- */
const routes = {
  /* family accounts (no sign-in needed) */
  'POST /api/family/signup': async ({ req, res, body }) => {
    const mode = signupMode(), key = ip(req) + '|signup';
    if (mode === 'off') fail(403, 'New families can only join with an invite code. Ask whoever runs this site to set one up.');
    guardTries(key);
    if (mode === 'code' && !same(clean(body.code, 64), SIGNUP_CODE)) { miss(key); fail(403, "That invite code isn't right."); }
    const display = clean(body.name, 30), password = String(body.password || ''), pin = clean(body.adminPin, 8);
    if (!/^[\p{L}\p{N}][\p{L}\p{N} '._-]{1,29}$/u.test(display)) fail(400, 'Family name: 2 to 30 letters or numbers.');
    if (store.familyByName(display)) fail(409, 'That family name is taken. Try another, like adding your town.');
    if (password.length < 6 || password.length > 200) fail(400, 'Password: at least 6 characters.');
    if (!isPin(pin)) fail(400, 'Grown-up PIN: 3 to 8 digits.');
    if (store.families().length >= (+env.MAX_FAMILIES || 200)) fail(403, 'This site is full.');
    const f = store.addFamily(display, password, pin);
    signIn(req, res, f.id); await store.save();
    return { ok: true, token: newAdminToken(f.id) };
  },
  'POST /api/family/login': async ({ req, res, body }) => {
    const name = clean(body.name, 30).toLowerCase(), key = ip(req) + '|fam|' + name;
    guardTries(key);
    const f = store.familyByName(name);
    if (!f || !store.checkPass(String(body.password || ''), f.pass)) { miss(key); fail(401, "That family name or password isn't right."); }
    misses.delete(key); signIn(req, res, f.id); await store.save();
    return { ok: true };
  },
  'POST /api/family/logout': async ({ req, res }) => { signOut(req, res); await store.save(); return { ok: true }; },

  /* everything below needs a family; `fam` is guaranteed */
  'GET /api/public': ({ fam }) => ({ version: VERSION, family: fam.display, setup: !!fam.adminPin, perDay: fam.perDay, today: today(), kids: fam.kids.map(publicKid) }),

  'POST /api/kid/:id/login': ({ req, fam, params, body }) => ({ kid: kidView(fam, checkKid(req, fam, params.id, body.pin)) }),
  'POST /api/kid/:id/guess': async ({ req, fam, params, body }) => {
    const k = checkKid(req, fam, params.id, body.pin);
    const word = clean(body.word, 40).toLowerCase();
    if (!word) fail(400, 'Type a word first.');
    if (k.won || isChristmasOrLater()) fail(409, 'This game is finished!', { kid: kidView(fam, k) });
    const prev = k.g.find(x => x.w === word);
    if (prev) return { result: { dup: true, w: word, r: prev.r }, kid: kidView(fam, k) };
    if (usedToday(k) >= fam.perDay) fail(429, 'All out of guesses today. Come back tomorrow!', { kid: kidView(fam, k) });
    if (scoringKids.has(k.id)) fail(429, 'Still checking your last guess…');
    scoringKids.add(k.id);
    try {
      let s;
      try { s = await score(k.gift, word); }
      catch (e) { console.error('scoring failed:', e.message); fail(502, "The guess checker isn't working right now (that guess didn't count). A grown-up can open ⚙ Grown-ups and tap Test the AI scorer to see why."); }
      if (!s.valid) return { result: { invalid: true, w: word }, kid: kidView(fam, k) };
      if (!store.familyExists(fam.id) || !fam.kids.includes(k)) fail(409, 'The game was changed. Reload the page.');
      k.g.push({ w: word, r: s.rank, d: today() });
      if (s.rank === 1) k.won = true;
      await store.save();
      return { result: { w: word, r: s.rank }, kid: kidView(fam, k) };
    } finally { scoringKids.delete(k.id); }
  },

  /* grown-up unlock */
  'POST /api/admin/init': async ({ fam, body }) => {
    if (fam.adminPin) fail(409, 'Already set up. Use your PIN.');
    const pin = clean(body.pin, 8);
    if (!isPin(pin)) fail(400, 'Use 3 to 8 digits.');
    fam.adminPin = pin; await store.save();
    return { token: newAdminToken(fam.id) };
  },
  'POST /api/admin/login': ({ req, fam, body }) => {
    const key = ip(req) + '|admin|' + fam.id;
    guardTries(key, 'Too many wrong PINs. Wait a minute and try again.');
    if (!fam.adminPin || !same(clean(body.pin, 8), fam.adminPin)) { miss(key); fail(401, 'That PIN is not right.'); }
    misses.delete(key);
    return { token: newAdminToken(fam.id) };
  },

  /* grown-up screen (needs an unlock token too) */
  'GET /api/admin/state': ({ fam }) => adminView(fam),
  'PUT /api/admin/state': async ({ fam, body }) => {
    const perDay = parseInt(body.perDay, 10);
    if (!(perDay >= 1 && perDay <= 50)) fail(400, 'Guesses per day must be 1 to 50.');
    const next = [];
    for (const x of (Array.isArray(body.kids) ? body.kids : []).slice(0, 20)) {
      const name = clean(x.name, 20), gift = clean(x.gift, 40), pin = clean(x.pin, 8);
      if (!name || !gift) fail(400, 'Every kid needs a name and a secret gift.');
      if (!isPin(pin)) fail(400, `${name} needs a PIN of 3 to 8 digits.`);
      const old = fam.kids.find(k => k.id === x.id);
      if (!old) { next.push({ id: store.rid('k', 5), name, gift, pin, g: [], won: false }); continue; }
      if (old.gift.toLowerCase() !== gift.toLowerCase()) { old.g = []; old.won = false; }   // a new gift starts that kid over
      next.push(Object.assign(old, { name, gift, pin }));
    }
    fam.perDay = perDay; fam.kids = next; await store.save();
    return adminView(fam);
  },
  'POST /api/admin/pin': async ({ fam, body }) => {
    const pin = clean(body.pin, 8);
    if (!isPin(pin)) fail(400, 'Use 3 to 8 digits.');
    fam.adminPin = pin; await store.save();
    return { ok: true };
  },
  'POST /api/admin/password': async ({ req, res, fam, body }) => {
    const key = ip(req) + '|pw|' + fam.id;
    guardTries(key);
    if (!store.checkPass(String(body.current || ''), fam.pass)) { miss(key); fail(401, "Your current family password isn't right."); }
    const pw = String(body.password || '');
    if (pw.length < 6 || pw.length > 200) fail(400, 'New password: at least 6 characters.');
    fam.pass = store.hashPass(pw);
    store.endFamilySessions(fam.id);                // other devices must sign in again
    signIn(req, res, fam.id); await store.save();
    return { ok: true };
  },
  'POST /api/admin/reset': async ({ fam, body }) => {
    const list = body.id ? fam.kids.filter(k => k.id === body.id) : fam.kids;
    if (body.id && !list.length) fail(404, 'No such player.');
    for (const k of list) { k.g = []; k.won = false; }
    await store.save();
    return adminView(fam);
  },
  'POST /api/admin/test-scorer': async () => {
    const t = Date.now();
    try {
      const r = await scorer.rate('scooter', 'bike');
      return { ok: true, scorer: scorer.label(), key: scorer.keyHint(), rank: r.rank, ms: Date.now() - t };
    } catch (e) {
      console.error('scorer test failed:', e.message);
      return { ok: false, scorer: scorer.label(), key: scorer.keyHint(), error: e.message, ms: Date.now() - t };
    }
  },
  'POST /api/admin/wipe': async ({ fam }) => { fam.kids = []; fam.perDay = 5; await store.save(); return adminView(fam); },
  'POST /api/admin/delete-family': async ({ req, res, fam, body }) => {
    if (!store.checkPass(String(body.password || ''), fam.pass)) fail(401, "That family password isn't right.");
    store.deleteFamily(fam.id); dropAdminTokens(fam.id); signOut(req, res); await store.save();
    return { ok: true };
  },
};

function checkKid(req, fam, id, pin) {
  const k = fam.kids.find(x => x.id === id);
  if (!k) fail(404, 'No such player.');
  const key = ip(req) + '|' + k.id;
  guardTries(key, 'Too many wrong PINs. Wait a minute and try again.');
  if (k.pin && !same(clean(pin, 8), k.pin)) { miss(key); fail(401, "Oops, that's not your PIN. Try again!"); }
  misses.delete(key);
  return k;
}

// "POST /api/kid/:id/guess" → matcher
const table = Object.entries(routes).map(([spec, fn]) => {
  const [method, pattern] = spec.split(' ');
  const names = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([\\w-]+)'; }) + '$');
  return { method, re, names, fn, open: pattern.startsWith('/api/family/'), admin: pattern.startsWith('/api/admin/') && !/\/(init|login)$/.test(pattern) };
});

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', c => { s += c; if (s.length > 20000) { reject(new HttpError(413, 'Too much data.')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new HttpError(400, 'Bad JSON.')); } });
    req.on('error', reject);
  });
}

function sendJSON(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

async function api(req, res, pathname) {
  try {
    // JSON-only writes: a page on another site can't send these without the browser asking first
    if (req.method !== 'GET' && !/^application\/json/.test(req.headers['content-type'] || '')) fail(415, 'Send JSON.');
    const route = table.find(r => r.method === req.method && r.re.test(pathname));
    if (!route) fail(404, 'Not found');
    const fam = store.sessionFamily(cookie(req, 'gtg'));
    if (!route.open && !fam) fail(401, 'Please sign in to your family again.', { needLogin: true, signup: signupMode(), version: VERSION, today: today() });
    if (route.admin && !isAdmin(req, fam)) fail(401, 'Please unlock again.');
    const m = pathname.match(route.re);
    const params = Object.fromEntries(route.names.map((n, i) => [n, m[i + 1]]));
    const body = req.method === 'GET' ? {} : await readBody(req);
    sendJSON(res, 200, await route.fn({ req, res, fam, params, body }));
  } catch (e) {
    if (!(e instanceof HttpError)) { console.error(e); e = new HttpError(500, 'Something went wrong on the server.'); }
    if (!res.headersSent) sendJSON(res, e.status, { error: e.message, ...e.extra });
  }
}

/* ---------- static files: loaded once, compressed once, revalidated by ETag ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const files = new Map();
for (const name of fs.readdirSync(PUBLIC, { recursive: true })) {
  const type = TYPES[path.extname(name)];
  if (!type) continue;
  const raw = fs.readFileSync(path.join(PUBLIC, name));
  const textual = !type.startsWith('image/png');
  files.set('/' + name.split(path.sep).join('/'), {
    type, raw,
    br: textual ? zlib.brotliCompressSync(raw) : null,
    gz: textual ? zlib.gzipSync(raw, { level: 9 }) : null,
    etag: '"' + crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 16) + '"',
    cache: name.endsWith('.png') ? 'public, max-age=86400' : 'no-cache',   // icons a day; code and page always revalidated
  });
}

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function serveStatic(req, res, pathname) {
  const f = files.get(pathname === '/' ? '/index.html' : pathname);
  if (!f) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
  const headers = { 'content-type': f.type, 'cache-control': f.cache, etag: f.etag, vary: 'accept-encoding' };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, headers); res.end(); return; }
  const accept = String(req.headers['accept-encoding'] || '');
  let body = f.raw;
  if (f.br && /\bbr\b/.test(accept)) { body = f.br; headers['content-encoding'] = 'br'; }
  else if (f.gz && /\bgzip\b/.test(accept)) { body = f.gz; headers['content-encoding'] = 'gzip'; }
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/* ---------- server ---------- */
const server = http.createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/healthz') { res.end('ok'); return; }
  if (pathname.startsWith('/api/')) { api(req, res, pathname); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  serveStatic(req, res, pathname);
});
server.listen(PORT, () => {
  console.log(`Guess the Gift v${VERSION} on :${PORT} (scorer: ${scorer.label()}, sign-up: ${signupMode()}, families: ${store.families().length}, day ${today()})`);
  for (const p of scorer.configProblems()) console.warn(`WARNING: ${p}. Guesses can't be scored until this is fixed in .env.`);
});

// Log anything unexpected instead of crashing the game for everyone
process.on('unhandledRejection', e => console.error('unhandled rejection:', e));
process.on('uncaughtException', e => console.error('uncaught exception:', e));

// Housekeeping every 10 minutes: forget expired sign-ins, unlocks and wrong-try counters
setInterval(() => {
  const now = Date.now();
  store.pruneSessions();
  for (const [t, e] of adminTokens) if (e.exp < now) adminTokens.delete(t);
  for (const [k, m] of misses) if (now - m.t > LOCK_MS) misses.delete(k);
}, 10 * 60e3).unref();

// docker stop sends SIGTERM: finish the last write, then exit
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  server.close();
  store.flush().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});
