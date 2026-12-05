// Guess the Gift: a tiny self-hosted server.
// No dependencies: Node 20+ built-ins only.
// Secrets (gifts, PINs) stay in DATA_DIR/state.json and are only sent to the grown-up screen.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC = path.join(__dirname, 'public');
const env = process.env;
// Which AI scores guesses: anthropic | openai (any OpenAI-compatible API) | gemini | ollama.
// If SCORER isn't set, the first API key found decides.
const SCORER = (env.SCORER || (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : env.GEMINI_API_KEY ? 'gemini' : 'ollama')).toLowerCase();
const OPENAI_BASE_URL = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const OPENAI_MODEL = env.OPENAI_MODEL || '';
const GEMINI_MODEL = env.GEMINI_MODEL || '';
const GEMINI_BASE_URL = (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://ollama:11434').replace(/\/$/, '');
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'llama3.1:8b';
const MAXR = 5000;
let VERSION = 'dev';
try { VERSION = fs.readFileSync(path.join(__dirname, 'VERSION'), 'utf8').trim() || VERSION; } catch (e) { /* no VERSION file */ }

/* ---------- storage ---------- */
const blank = () => ({ v: 2, adminPin: '', perDay: 5, kids: [], cache: {} });
let state = blank();
try { state = Object.assign(blank(), JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* first run */ }
if (process.env.RESET_ADMIN_PIN === '1') { state.adminPin = ''; console.log('Grown-up PIN cleared: set a new one in the app, then remove RESET_ADMIN_PIN from .env'); }
let saving = Promise.resolve();
function save() {
  const data = JSON.stringify(state, null, 1);
  saving = saving.then(async () => {
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, FILE);
  }).catch(e => console.error('save failed', e));
  return saving;
}

/* ---------- helpers ---------- */
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in the container's TZ
const isChristmasOrLater = () => { const t = today(); return t.slice(5) >= '12-25'; };
const clean = (s, n) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').slice(0, n);
const norm = s => clean(s, 40).toLowerCase();
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const used = k => k.g.filter(x => x.d === today()).length;

function publicKid(k) { return { id: k.id, name: k.name, won: !!k.won, g: k.g.map(x => ({ r: x.r, d: x.d })) }; }
function kidView(k) {
  return { id: k.id, name: k.name, won: !!k.won, g: k.g, usedToday: used(k), perDay: state.perDay,
    gift: (k.won || isChristmasOrLater()) ? k.gift : null };
}

/* brute-force guard: 5 wrong PINs per IP+target -> 60 s pause */
const fails = new Map();
function locked(key) { const f = fails.get(key); return f && f.n >= 5 && Date.now() - f.t < 60000; }
function fail(key) { const f = fails.get(key) || { n: 0, t: 0 }; if (Date.now() - f.t > 60000) f.n = 0; f.n++; f.t = Date.now(); fails.set(key, f); }

const tokens = new Map(); // grown-up sessions
function newToken() { const t = crypto.randomBytes(24).toString('hex'); tokens.set(t, Date.now() + 12 * 3600e3); return t; }
function isAdmin(req) { const t = req.headers['x-admin-token']; const e = t && tokens.get(t); if (!e || e < Date.now()) { if (t) tokens.delete(t); return false; } return true; }

/* ---------- scoring ---------- */
function scorePrompt(gift, word) {
  return `You are the scorer for a Contexto-style guessing game played by children. The secret word is a Christmas present: "${gift}".
The child guessed: "${word}".
Imagine ranking about ${MAXR} common English words and short phrases by how closely related each is to the secret present (what it is, what kind of thing it is, what you do with it, its parts, where it's used). Return where the guess would land.
- rank 1: the guess names the present itself (exact, a synonym, singular/plural, a common nickname, or an obvious misspelling of it).
- 2-50: the same kind of thing or a key part of it.
- 51-300: clearly related.
- 301-1500: loosely related.
- 1501-${MAXR}: unrelated.
Spread scores naturally (don't round to tidy numbers). Treat misspellings as the word the child meant.
Set "valid" to false only if the guess is gibberish or not appropriate for kids.
Reply with JSON only: {"rank": <integer>, "valid": <true|false>}`;
}
function parseJSON(text) { const m = String(text).match(/\{[\s\S]*\}/); if (!m) throw new Error('no JSON in reply'); return JSON.parse(m[0]); }

async function askModel(prompt) {
  if (SCORER === 'mock') { // for testing only: exact match = 1, otherwise a stable pseudo-rank
    const g = prompt.match(/present: "(.*)"/)[1].toLowerCase(), w = prompt.match(/guessed: "(.*)"/)[1];
    if (w === 'asdfgh') return { rank: 5000, valid: false };
    const h = crypto.createHash('md5').update(g + '|' + w).digest().readUInt16BE(0);
    return { rank: w === g ? 1 : 2 + (h % 4999), valid: true };
  }
  if (SCORER === 'anthropic') {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY || '', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 100, messages: [{ role: 'user', content: prompt }] }),
      signal: AbortSignal.timeout(30000)
    });
    if (!r.ok) throw new Error('Anthropic API ' + r.status + ': ' + (await r.text()).slice(0, 300));
    const j = await r.json();
    return parseJSON((j.content || []).map(c => c.text || '').join(''));
  }
  if (SCORER === 'openai') {
    if (!OPENAI_MODEL) throw new Error('Set OPENAI_MODEL in .env');
    const h = { 'content-type': 'application/json' };
    if (env.OPENAI_API_KEY) h.authorization = 'Bearer ' + env.OPENAI_API_KEY;
    if (/openrouter\.ai/.test(OPENAI_BASE_URL)) { h['HTTP-Referer'] = 'https://github.com/jrl1644/guessthegift'; h['X-Title'] = 'Guess the Gift'; }
    const r = await fetch(OPENAI_BASE_URL + '/chat/completions', {
      method: 'POST', headers: h,
      body: JSON.stringify({ model: OPENAI_MODEL, messages: [{ role: 'user', content: prompt }] }),
      signal: AbortSignal.timeout(60000)
    });
    if (!r.ok) throw new Error('OpenAI-compatible API ' + r.status + ': ' + (await r.text()).slice(0, 300));
    const j = await r.json();
    const msg = j.choices && j.choices[0] && j.choices[0].message;
    const text = msg && (typeof msg.content === 'string' ? msg.content : (msg.content || []).map(c => c.text || '').join(''));
    return parseJSON(text);
  }
  if (SCORER === 'gemini') {
    if (!GEMINI_MODEL) throw new Error('Set GEMINI_MODEL in .env');
    const r = await fetch(`${GEMINI_BASE_URL}/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY || '' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } }),
      signal: AbortSignal.timeout(60000)
    });
    if (!r.ok) throw new Error('Gemini API ' + r.status + ': ' + (await r.text()).slice(0, 300));
    const j = await r.json();
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    return parseJSON(parts.map(p => p.text || '').join(''));
  }
  if (SCORER !== 'ollama') throw new Error('Unknown SCORER "' + SCORER + '". Use anthropic, openai, gemini or ollama.');
  const r = await fetch(OLLAMA_URL + '/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL, stream: false, format: 'json', options: { temperature: 0.2 }, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(120000)
  });
  if (!r.ok) throw new Error('Ollama ' + r.status + ': ' + (await r.text()).slice(0, 300));
  const j = await r.json();
  return parseJSON(j.message && j.message.content);
}
async function score(gift, word) {
  const key = gift.toLowerCase() + '|' + word;
  if (state.cache[key]) return state.cache[key];
  const res = await askModel(scorePrompt(gift, word));
  const out = { rank: Math.min(MAXR, Math.max(1, parseInt(res.rank, 10) || MAXR)), valid: res.valid !== false };
  if (word === gift.toLowerCase()) out.rank = 1, out.valid = true;
  state.cache[key] = out;
  return out;
}

/* ---------- http ---------- */
function send(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(b); }
function body(req) {
  return new Promise((ok, bad) => {
    let s = ''; req.on('data', c => { s += c; if (s.length > 20000) { bad(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { bad(e); } });
  });
}
const busy = new Set();
// Only trust forwarded headers behind a proxy you run (set TRUST_PROXY=1), otherwise they can be faked.
const ip = req => (process.env.TRUST_PROXY === '1' && (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) || req.socket.remoteAddress || '').split(',')[0].trim();

async function api(req, res, url) {
  const p = url.pathname, m = req.method;

  if (p === '/api/public' && m === 'GET')
    return send(res, 200, { version: VERSION, setup: !!state.adminPin, perDay: state.perDay, today: today(), kids: state.kids.map(publicKid) });

  let mm;
  if ((mm = p.match(/^\/api\/kid\/([\w-]+)\/(login|guess)$/)) && m === 'POST') {
    const k = state.kids.find(x => x.id === mm[1]); if (!k) return send(res, 404, { error: 'No such player.' });
    const b = await body(req), lk = ip(req) + '|' + k.id;
    if (locked(lk)) return send(res, 429, { error: 'Too many wrong PINs. Wait a minute and try again.' });
    if (k.pin && !same(clean(b.pin, 8), k.pin)) { fail(lk); return send(res, 401, { error: "Oops, that's not your PIN. Try again!" }); }
    fails.delete(lk);
    if (mm[2] === 'login') return send(res, 200, { kid: kidView(k) });

    const w = norm(b.word);
    if (!w) return send(res, 400, { error: 'Type a word first.' });
    if (k.won || isChristmasOrLater()) return send(res, 409, { error: 'This game is finished!', kid: kidView(k) });
    const prev = k.g.find(x => x.w === w);
    if (prev) return send(res, 200, { result: { dup: true, w, r: prev.r }, kid: kidView(k) });
    if (used(k) >= state.perDay) return send(res, 429, { error: 'All out of guesses today. Come back tomorrow!', kid: kidView(k) });
    if (busy.has(k.id)) return send(res, 429, { error: 'Still checking your last guess…' });
    busy.add(k.id);
    try {
      const s = await score(k.gift, w);
      if (!s.valid) return send(res, 200, { result: { invalid: true, w }, kid: kidView(k) });
      if (!state.kids.includes(k)) return send(res, 409, { error: 'The game was changed. Reload the page.' });
      k.g.push({ w, r: s.rank, d: today() });
      if (s.rank === 1) k.won = true;
      await save();
      return send(res, 200, { result: { w, r: s.rank }, kid: kidView(k) });
    } catch (e) {
      console.error('scoring failed:', e.message);
      return send(res, 502, { error: "The scorer isn't answering. Try again in a minute (it didn't count)." });
    } finally { busy.delete(k.id); }
  }

  if (p === '/api/admin/init' && m === 'POST') {
    if (state.adminPin) return send(res, 409, { error: 'Already set up. Use your PIN.' });
    const pin = clean((await body(req)).pin, 8);
    if (pin.length < 3) return send(res, 400, { error: 'Use at least 3 digits.' });
    state.adminPin = pin; await save();
    return send(res, 200, { token: newToken() });
  }
  if (p === '/api/admin/login' && m === 'POST') {
    const lk = ip(req) + '|admin';
    if (locked(lk)) return send(res, 429, { error: 'Too many wrong PINs. Wait a minute and try again.' });
    if (!state.adminPin || !same(clean((await body(req)).pin, 8), state.adminPin)) { fail(lk); return send(res, 401, { error: 'That PIN is not right.' }); }
    fails.delete(lk);
    return send(res, 200, { token: newToken() });
  }

  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return send(res, 401, { error: 'Please unlock again.' });
    const adminView = () => ({ perDay: state.perDay, kids: state.kids.map(k => ({ id: k.id, name: k.name, gift: k.gift, pin: k.pin, count: k.g.length, won: !!k.won })) });

    if (p === '/api/admin/state' && m === 'GET') return send(res, 200, adminView());

    if (p === '/api/admin/state' && m === 'PUT') {
      const b = await body(req);
      const per = parseInt(b.perDay, 10);
      if (!(per >= 1 && per <= 50)) return send(res, 400, { error: 'Guesses per day must be 1 to 50.' });
      const list = Array.isArray(b.kids) ? b.kids.slice(0, 20) : [];
      const next = [];
      for (const x of list) {
        const name = clean(x.name, 20), gift = clean(x.gift, 40), pin = clean(x.pin, 8);
        if (!name || !gift) return send(res, 400, { error: 'Every kid needs a name and a secret gift.' });
        if (!/^\d{3,8}$/.test(pin)) return send(res, 400, { error: `${name} needs a PIN of 3 to 8 digits.` });
        const old = state.kids.find(k => k.id === x.id);
        if (old) { if (old.gift.toLowerCase() !== gift.toLowerCase()) { old.g = []; old.won = false; } Object.assign(old, { name, gift, pin }); next.push(old); }
        else next.push({ id: 'k' + crypto.randomBytes(5).toString('hex'), name, gift, pin, g: [], won: false });
      }
      state.perDay = per; state.kids = next; await save();
      return send(res, 200, adminView());
    }
    if (p === '/api/admin/pin' && m === 'POST') {
      const pin = clean((await body(req)).pin, 8);
      if (pin.length < 3) return send(res, 400, { error: 'Use at least 3 digits.' });
      state.adminPin = pin; await save(); return send(res, 200, { ok: true });
    }
    if (p === '/api/admin/reset' && m === 'POST') {
      const b = await body(req);
      const list = b.id ? state.kids.filter(k => k.id === b.id) : state.kids;
      if (b.id && !list.length) return send(res, 404, { error: 'No such player.' });
      list.forEach(k => { k.g = []; k.won = false; });
      await save(); return send(res, 200, adminView());
    }
    if (p === '/api/admin/wipe' && m === 'POST') {
      state = blank(); tokens.clear(); await save(); return send(res, 200, { ok: true });
    }
  }
  send(res, 404, { error: 'Not found' });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') { res.end('ok'); return; }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    let f = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    if (!f.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'x-content-type-options': 'nosniff' });
      res.end(data);
    });
  } catch (e) {
    console.error(e); if (!res.headersSent) send(res, 400, { error: 'Bad request' });
  }
}).listen(PORT, () => console.log(`Guess the Gift v${VERSION} on :${PORT} (scorer: ${scorerLabel()}, day ${today()})`));
function scorerLabel() {
  return { anthropic: 'anthropic ' + ANTHROPIC_MODEL, openai: 'openai-compatible ' + (OPENAI_MODEL || '(OPENAI_MODEL not set!)') + ' @ ' + OPENAI_BASE_URL,
    gemini: 'gemini ' + (GEMINI_MODEL || '(GEMINI_MODEL not set!)'), ollama: 'ollama ' + OLLAMA_MODEL + ' @ ' + OLLAMA_URL, mock: 'mock (testing)' }[SCORER] || SCORER + ' (unknown!)';
}
