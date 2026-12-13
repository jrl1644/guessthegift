// All saved data lives in one JSON file: families (with their kids), sign-in sessions, and a score cache.
// Writes are atomic (temp file + rename) and coalesced, so a burst of changes is one disk write.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const env = process.env;
const DATA_DIR = env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'state.json');
const CACHE_MAX = 50000;                    // remembered (gift, word) scores

const rid = (prefix, bytes = 6) => prefix + crypto.randomBytes(bytes).toString('hex');
const blank = () => ({ v: 3, families: {}, sessions: {}, cache: {} });
const newFamily = (name, display) => ({ id: rid('f'), name, display, pass: '', adminPin: '', perDay: 5, kids: [], created: new Date().toISOString() });

/* ---------- passwords (scrypt) ---------- */
function hashPass(p) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(p), salt, 32).toString('hex');
}
function checkPass(p, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(String(p), salt, 32), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- load (and upgrade 1.x single-family data) ---------- */
let state = blank();
let dirty = false;
try {
  const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  if (raw.v >= 3) state = Object.assign(blank(), raw);
  else {
    state.cache = raw.cache || {};
    if (raw.kids?.length || raw.adminPin) {
      const name = (env.LEGACY_FAMILY || 'home').toLowerCase();
      const f = Object.assign(newFamily(name, env.LEGACY_FAMILY || 'Home'), { adminPin: raw.adminPin || '', perDay: raw.perDay || 5, kids: raw.kids || [] });
      f.pass = hashPass(env.LEGACY_PASSWORD || raw.adminPin || 'changeme');
      state.families[f.id] = f;
      const pw = env.LEGACY_PASSWORD ? 'LEGACY_PASSWORD' : raw.adminPin ? 'your old grown-up PIN' : 'the password "changeme"';
      console.log(`Moved your existing game into the family "${name}". Sign in with that name and ${pw} as the password, then change it under Grown-ups.`);
    }
    dirty = true;
  }
} catch (e) {
  if (e.code !== 'ENOENT') { console.error(`Could not read ${FILE}: ${e.message}`); process.exit(1); } // never overwrite unreadable data
}

const families = () => Object.values(state.families);
const familyByName = n => families().find(f => f.name === String(n || '').trim().toLowerCase());

/* ---------- recovery switches, read once at startup ----------
   RESET_ADMIN_PIN=<family name>          clears that family's grown-up PIN
   RESET_PASSWORD=<family name>:<new pw>  sets that family's password            */
if (env.RESET_ADMIN_PIN) {
  const f = familyByName(env.RESET_ADMIN_PIN);
  if (f) { f.adminPin = ''; dirty = true; console.log(`Grown-up PIN cleared for "${f.name}". Set a new one in the app, then remove RESET_ADMIN_PIN from .env`); }
  else console.log(`RESET_ADMIN_PIN: no family named "${env.RESET_ADMIN_PIN}"`);
}
if (env.RESET_PASSWORD) {
  const i = env.RESET_PASSWORD.indexOf(':'), f = i > 0 && familyByName(env.RESET_PASSWORD.slice(0, i));
  if (f) { f.pass = hashPass(env.RESET_PASSWORD.slice(i + 1)); dirty = true; console.log(`Password reset for "${f.name}". Remove RESET_PASSWORD from .env now.`); }
  else console.log('RESET_PASSWORD: use <family name>:<new password>');
}

/* ---------- saving ---------- */
let writing = Promise.resolve(), queued = null;
function save() {
  if (queued) return queued;                       // a write is already waiting: it will include this change
  queued = writing.then(async () => {
    queued = null;
    const data = JSON.stringify(state);
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, FILE);
  }).catch(e => { console.error('save failed:', e.message); });
  writing = queued;
  return queued;
}
const flush = () => (queued || writing);
if (dirty) save();

/* ---------- sessions ---------- */
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function createSession(fid, days) {
  const token = crypto.randomBytes(32).toString('hex');
  state.sessions[sha(token)] = { fid, exp: Date.now() + days * 864e5 };
  return token;
}
function sessionFamily(token) {
  const s = token && state.sessions[sha(token)];
  return s && s.exp > Date.now() ? state.families[s.fid] || null : null;
}
const endSession = token => { if (token) delete state.sessions[sha(token)]; };
function endFamilySessions(fid) { for (const [h, s] of Object.entries(state.sessions)) if (s.fid === fid) delete state.sessions[h]; }
function pruneSessions() {
  let n = 0;
  for (const [h, s] of Object.entries(state.sessions)) if (s.exp < Date.now() || !state.families[s.fid]) { delete state.sessions[h]; n++; }
  if (n) save();
}

/* ---------- families ---------- */
function addFamily(display, password, adminPin) {
  const f = newFamily(display.toLowerCase(), display);
  f.pass = hashPass(password); f.adminPin = adminPin;
  state.families[f.id] = f;
  return f;
}
function deleteFamily(fid) { delete state.families[fid]; endFamilySessions(fid); }
const familyExists = fid => !!state.families[fid];

/* ---------- score cache (insertion-ordered, oldest dropped first) ---------- */
const cacheKey = (gift, word) => gift.toLowerCase() + '|' + word;
const cacheGet = (gift, word) => state.cache[cacheKey(gift, word)];
function cacheSet(gift, word, value) {
  state.cache[cacheKey(gift, word)] = value;
  const keys = Object.keys(state.cache);
  for (let i = 0; i < keys.length - CACHE_MAX; i++) delete state.cache[keys[i]];
}

/* ---------- push keys: made once, kept with the data so subscriptions survive restarts ---------- */
function vapidKeys() {
  if (!state.vapid) {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    state.vapid = { pub: ecdh.getPublicKey().toString('base64url'), priv: ecdh.getPrivateKey().toString('base64url') };
    save();
  }
  return state.vapid;
}

module.exports = {
  vapidKeys,
  DATA_DIR, rid, hashPass, checkPass, save, flush,
  families, familyByName, familyExists, addFamily, deleteFamily,
  createSession, sessionFamily, endSession, endFamilySessions, pruneSessions,
  cacheGet, cacheSet,
};
