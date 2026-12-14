// Daily reminder tests. A stand-in push service decrypts every message the way a browser would
// (RFC 8291) and checks the server's VAPID signature (RFC 8292), so the real crypto is exercised.
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 20000 + Math.floor(Math.random() * 2000);
const PUSH_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gtg-push-'));
const TZ = 'America/Los_Angeles';
let server, pushService;
const inbox = [];            // decrypted messages: { device, message }

/* ---------- a fake device: its own keys, decrypts what arrives ---------- */
function device(name) {
  const ecdh = crypto.createECDH('prime256v1');
  const pub = ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { name, ecdh, sub: { endpoint: `http://127.0.0.1:${PUSH_PORT}/push/${name}`, keys: { p256dh: pub.toString('base64url'), auth: auth.toString('base64url') } }, pub, auth };
}
const devices = {};
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

function decrypt(dev, body) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), sealed = body.subarray(21 + idlen);
  const shared = dev.ecdh.computeSecret(asPub);
  const ikm = hmac(hmac(dev.auth, shared), Buffer.concat([Buffer.from('WebPush: info\0'), dev.pub, asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2, 'last-record delimiter');
  return JSON.parse(plain.subarray(0, -1).toString());
}

function checkVapid(header) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(header || '');
  assert.ok(m, 'VAPID authorization header');
  const [h, p, s] = m[1].split('.');
  const pub = Buffer.from(m[2], 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), 'VAPID signature verifies');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.aud, `http://127.0.0.1:${PUSH_PORT}`);
  assert.ok(claims.exp > Date.now() / 1000 && claims.sub);
}

before(async () => {
  pushService = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const name = req.url.split('/').pop();
      if (name === 'gone') { res.writeHead(410); res.end(); return; }
      try {
        assert.equal(req.headers['content-encoding'], 'aes128gcm');
        checkVapid(req.headers.authorization);
        inbox.push({ device: name, message: decrypt(devices[name], Buffer.concat(chunks)) });
        res.writeHead(201); res.end();
      } catch (e) { inbox.push({ device: name, error: e.message }); res.writeHead(400); res.end(); }
    });
  }).listen(PUSH_PORT);
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, DATA_DIR: DATA, SCORER: 'mock', SIGNUP_CODE: 'elf', TZ, PUSH_ALLOW_ANY_ENDPOINT: '1', REMIND_INTERVAL_MS: '300', BONUS_NOTIFY_DELAY_MS: '400' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', d => { if (String(d).includes('Guess the Gift')) resolve(); });
    server.on('exit', code => reject(new Error('server exited ' + code)));
  });
});
after(async () => {
  const exited = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM'); pushService.close();
  await exited;                                       // let the final save finish first
  fs.rmSync(DATA, { recursive: true, force: true });
});

function client() {
  let cookie = '', token = '';
  const req = async (method, url, body) => {
    const headers = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    if (token) headers['x-admin-token'] = token;
    const r = await fetch(BASE + url, { method, headers, body: body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const json = await r.json().catch(() => null); if (json?.token) token = json.token;
    return { status: r.status, json };
  };
  return { get: u => req('GET', u), post: (u, b) => req('POST', u, b), put: (u, b) => req('PUT', u, b) };
}
async function family(name, kids, perDay = 3) {
  const c = client();
  assert.equal((await c.post('/api/family/signup', { name, password: 'password1', adminPin: '1234', code: 'elf' })).status, 200);
  const s = await c.put('/api/admin/state', { perDay, kids });
  return { c, kids: s.json.kids };
}
const nowHHMM = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ });
const waitFor = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
const isXmas = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ }).slice(5) >= '12-25';

test('only real browser push services are accepted (outside tests)', () => {
  delete process.env.PUSH_ALLOW_ANY_ENDPOINT;
  const { allowedEndpoint } = require('../lib/push');
  assert.ok(allowedEndpoint('https://web.push.apple.com/QGv7'));
  assert.ok(allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  assert.ok(allowedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert.ok(!allowedEndpoint('http://fcm.googleapis.com/x'), 'https only');
  assert.ok(!allowedEndpoint('https://192.168.1.10/admin'), 'no other servers');
  assert.ok(!allowedEndpoint('https://evil.example/push.apple.com'));
});

test('a device can turn reminders on, get a test, and the message decrypts', async () => {
  const { c } = await family('The Pushers', [{ name: 'Ava', gift: 'scooter', pin: '111' }]);
  assert.equal((await c.get('/api/push/key')).json.publicKey.length, 87);
  devices.phone = device('phone');
  const r = await c.post('/api/push/subscribe', devices.phone.sub);
  assert.equal(r.status, 200);
  assert.equal(r.json.remindDevices, 1);
  assert.equal(r.json.remindAt, '16:00', 'sensible default time');
  assert.equal((await c.post('/api/admin/push/test', { endpoint: devices.phone.sub.endpoint })).status, 200);
  assert.ok(await waitFor(() => inbox.some(m => m.device === 'phone')));
  const got = inbox.find(m => m.device === 'phone');
  assert.equal(got.error, undefined, got.error);
  assert.match(got.message.body, /working/);
});

test('any signed-in device of the family can sign itself up, without the grown-up PIN', async () => {
  const { c } = await family('The Autos', [{ name: 'Zoe', gift: 'kite', pin: '555' }]);
  const kidDevice = client();
  assert.equal((await kidDevice.post('/api/family/login', { name: 'the autos', password: 'password1' })).status, 200);
  devices.kidpad = device('kidpad');
  const r = await kidDevice.post('/api/push/subscribe', devices.kidpad.sub);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['remindAt', 'remindDevices'], 'no gifts or PINs in the reply');
  assert.equal((await c.get('/api/admin/state')).json.remindDevices, 1);
  assert.equal((await client().post('/api/push/subscribe', devices.kidpad.sub)).status, 401, 'needs a family sign-in');
  assert.equal((await kidDevice.post('/api/admin/push/time', { at: '09:00' })).status, 401, 'only grown-ups change the time');
  assert.equal((await kidDevice.post('/api/push/unsubscribe', { endpoint: devices.kidpad.sub.endpoint })).json.remindDevices, 0);
});

test('broken or foreign subscriptions are refused', async () => {
  const { c } = await family('The Refusers', []);
  assert.equal((await c.post('/api/push/subscribe', { endpoint: 'ftp://x/y', keys: devices.phone.sub.keys })).status, 400);
  assert.equal((await c.post('/api/push/subscribe', { endpoint: devices.phone.sub.endpoint, keys: { p256dh: 'abc', auth: 'def' } })).status, 400);
  const notOnCurve = Buffer.concat([Buffer.from([4]), crypto.randomBytes(64)]).toString('base64url');
  assert.equal((await c.post('/api/push/subscribe', { endpoint: devices.phone.sub.endpoint, keys: { p256dh: notOnCurve, auth: devices.phone.sub.keys.auth } })).status, 400, 'key must be a real P-256 point');
  assert.equal((await c.post('/api/admin/push/time', { at: '25:00' })).status, 400);
  assert.equal((await client().post('/api/admin/push/test', {})).status, 401, 'needs a family and the grown-up PIN');
});

test('the daily reminder names the kids who still have guesses', { skip: isXmas() && 'only before Christmas' }, async () => {
  const { c } = await family('The Dailies', [{ name: 'Ava', gift: 'scooter', pin: '111' }, { name: 'Leo', gift: 'lego', pin: '222' }]);
  devices.tablet = device('tablet');
  await c.post('/api/push/subscribe', devices.tablet.sub);
  await c.post('/api/admin/push/time', { at: nowHHMM() });
  assert.ok(await waitFor(() => inbox.some(m => m.device === 'tablet')), 'reminder arrives at the chosen time');
  const msg = inbox.find(m => m.device === 'tablet').message;
  assert.match(msg.body, /Ava and Leo still have guesses today\. \d+ sleeps? until Christmas!/);
  await new Promise(r => setTimeout(r, 1200));
  assert.equal(inbox.filter(m => m.device === 'tablet').length, 1, 'only once a day');
});

test('no reminder when every kid has used today\'s guesses', { skip: isXmas() && 'only before Christmas' }, async () => {
  const { c, kids } = await family('The Finishers', [{ name: 'Mia', gift: 'paint set', pin: '333' }], 1);
  await c.post(`/api/kid/${kids[0].id}/guess`, { pin: '333', word: 'brush' });
  devices.laptop = device('laptop');
  await c.post('/api/push/subscribe', devices.laptop.sub);
  await c.post('/api/admin/push/time', { at: nowHHMM() });
  assert.equal(await waitFor(() => inbox.some(m => m.device === 'laptop'), 1500), false);
});

test('bonus guesses pop up as one notification with the total', async () => {
  const { c, kids } = await family('The Stars', [{ name: 'Ava', gift: 'scooter', pin: '111' }]);
  devices.starphone = device('starphone');
  await c.post('/api/push/subscribe', devices.starphone.sub);
  for (const add of [1, 1, 1, -1]) await c.post('/api/admin/bonus', { id: kids[0].id, add });   // quick taps
  assert.ok(await waitFor(() => inbox.some(m => m.device === 'starphone')));
  await new Promise(r => setTimeout(r, 700));
  const got = inbox.filter(m => m.device === 'starphone');
  assert.equal(got.length, 1, 'one notification for several taps');
  assert.equal(got[0].message.title, '⭐ Bonus guesses!');
  assert.equal(got[0].message.body, 'Ava earned 2 bonus guesses! Tap to use them.');
});

test('no bonus notification if the kid already saw it', async () => {
  const { c, kids } = await family('The Quick', [{ name: 'Leo', gift: 'lego', pin: '222' }]);
  devices.quickpad = device('quickpad');
  await c.post('/api/push/subscribe', devices.quickpad.sub);
  await c.post('/api/admin/bonus', { id: kids[0].id, add: 1 });
  await c.post(`/api/kid/${kids[0].id}/login`, { pin: '222' });            // opened the game right away
  assert.equal(await waitFor(() => inbox.some(m => m.device === 'quickpad'), 1200), false);
});

test('devices that unsubscribed in the browser are forgotten', async () => {
  const { c } = await family('The Leavers', [{ name: 'Sam', gift: 'drum', pin: '444' }]);
  devices.gone = device('gone');
  assert.equal((await c.post('/api/push/subscribe', devices.gone.sub)).json.remindDevices, 1);
  await c.post('/api/admin/push/test', {});
  assert.equal((await c.get('/api/admin/state')).json.remindDevices, 0);
});
