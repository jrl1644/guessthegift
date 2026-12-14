// End-to-end API tests: start the real server with the mock scorer and a throwaway data folder.
// Run with: npm test
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 18000 + Math.floor(Math.random() * 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'gtg-'));
let server;

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, DATA_DIR: DATA, SCORER: 'mock', SIGNUP_CODE: 'elf', TZ: 'America/Los_Angeles' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', d => { if (String(d).includes('Guess the Gift')) resolve(); });
    server.on('exit', code => reject(new Error('server exited ' + code)));
  });
});
after(async () => {
  const exited = new Promise(r => server.once('exit', r));
  server.kill('SIGTERM');
  await exited;                                       // let the final save finish first
  fs.rmSync(DATA, { recursive: true, force: true });
});

// A tiny browser: remembers the family cookie and the grown-up token
function client() {
  let cookie = '', token = '';
  const req = async (method, url, body, raw) => {
    const headers = { 'content-type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    if (token) headers['x-admin-token'] = token;
    const r = await fetch(BASE + url, { method, headers: raw?.headers || headers, body: raw ? raw.body : body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const json = await r.json().catch(() => null);
    if (json?.token) token = json.token;
    return { status: r.status, json, headers: r.headers };
  };
  return { req, get: u => req('GET', u), post: (u, b) => req('POST', u, b), put: (u, b) => req('PUT', u, b), lock: () => { token = ''; } };
}

async function makeFamily(name, kids) {
  const c = client();
  const r = await c.post('/api/family/signup', { name, password: 'password1', adminPin: '1234', code: 'elf' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const s = await c.put('/api/admin/state', { perDay: 3, kids });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  return { c, kids: s.json.kids };
}

test('static files are compressed, cached and locked down', async () => {
  const r = await fetch(BASE + '/', { headers: { 'accept-encoding': 'br' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-encoding'), 'br');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  const again = await fetch(BASE + '/', { headers: { 'if-none-match': r.headers.get('etag') } });
  assert.equal(again.status, 304);
  for (const f of ['/app.js', '/app.css', '/gifts.svg', '/favicon.svg', '/site.webmanifest']) assert.equal((await fetch(BASE + f)).status, 200, f);
  assert.equal((await fetch(BASE + '/../server.js')).status, 404);
});

test('the page knows its own version, so stale copies can reload themselves', async () => {
  const { version } = await (await fetch(BASE + '/api/family/version')).json();
  assert.ok(version);
  const html = await (await fetch(BASE + '/')).text();
  assert.ok(html.includes(`<meta name="app-version" content="${encodeURIComponent(version)}">`));
  assert.ok(html.includes(`app.js?v=${encodeURIComponent(version)}`) && html.includes(`app.css?v=${encodeURIComponent(version)}`));
  assert.equal((await fetch(BASE + `/app.js?v=${version}`)).status, 200, 'versioned URLs still serve the file');
});

test('link previews point at the full address of the site', async () => {
  // fetch() can't set Host, so use node:http
  const get = host => new Promise((ok, bad) => require('node:http').get({ port: PORT, path: '/', headers: { host } }, r => { let b = ''; r.on('data', c => { b += c; }); r.on('end', () => ok(b)); }).on('error', bad));
  const html = await get('gifts.example.com');
  assert.match(html, /<meta property="og:image" content="http:\/\/gifts\.example\.com\/preview\.png">/);
  assert.match(html, /twitter:card" content="summary_large_image"/);
  assert.ok(!html.includes('__ORIGIN__'));
  const odd = await get('bad"host');
  assert.ok(!odd.includes('bad"host'), 'a strange Host header is never echoed into the page');
  const img = await fetch(BASE + '/preview.png');
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
});

test('installable app: manifest, offline worker, icons and launch screens are served', async () => {
  const m = await (await fetch(BASE + '/site.webmanifest')).json();
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some(i => i.purpose === 'maskable'), 'has a maskable icon');
  for (const i of m.icons) assert.equal((await fetch(BASE + i.src)).status, 200, i.src);
  const sw = await fetch(BASE + '/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /javascript/);
  const html = await (await fetch(BASE + '/')).text();
  const splashes = [...html.matchAll(/apple-touch-startup-image" href="([^"]+)"/g)].map(x => x[1]);
  assert.ok(splashes.length >= 5, 'has launch screens');
  for (const s of splashes) assert.equal((await fetch(BASE + s)).status, 200, s);
});

test('nothing is visible without a family sign-in', async () => {
  const r = await client().get('/api/public');
  assert.equal(r.status, 401);
  assert.equal(r.json.needLogin, true);
  assert.equal(r.json.signup, 'code');
});

test('sign-up needs the invite code and valid details', async () => {
  const c = client();
  assert.equal((await c.post('/api/family/signup', { name: 'Nope', password: 'password1', adminPin: '1234', code: 'wrong' })).status, 403);
  assert.equal((await c.post('/api/family/signup', { name: 'Nope', password: '123', adminPin: '1234', code: 'elf' })).status, 400);
  assert.equal((await c.post('/api/family/signup', { name: 'Nope', password: 'password1', adminPin: '12', code: 'elf' })).status, 400);
});

test('form posts from other sites are refused', async () => {
  const r = await client().req('POST', '/api/family/login', null, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=x' });
  assert.equal(r.status, 415);
});

test('a full game: guesses, duplicates, invalid words, daily limit, winning', async () => {
  const { c, kids } = await makeFamily('The Garcias', [{ name: 'Ava', gift: 'Scooter', pin: '111' }]);
  const ava = kids[0].id, guess = word => c.post(`/api/kid/${ava}/guess`, { pin: '111', word });

  assert.equal((await c.post(`/api/kid/${ava}/login`, { pin: '999' })).status, 401);
  const pub = await c.get('/api/public');
  assert.equal(pub.json.family, 'The Garcias');
  assert.ok(!JSON.stringify(pub.json).includes('Scooter'), 'gift must not leak to the public view');
  assert.ok(!JSON.stringify(pub.json).includes('111'), 'PIN must not leak to the public view');

  const first = await guess('bike');
  assert.equal(first.status, 200);
  assert.ok(first.json.result.r > 1);
  assert.equal(first.json.kid.gift, null);
  assert.equal((await guess('  BIKE ')).json.result.dup, true, 'repeat guesses are free');
  assert.equal((await guess('asdfgh')).json.result.invalid, true, 'gibberish is free');
  await guess('toy');
  await guess('wheels');
  const limited = await guess('helmet');
  assert.equal(limited.status, 429, 'perDay is 3');

  await c.post('/api/admin/reset', { id: ava });
  const win = await guess('scooter');
  assert.equal(win.json.result.r, 1);
  assert.equal(win.json.kid.won, true);
  assert.equal(win.json.kid.gift, 'Scooter', 'the gift is revealed once found');
  assert.equal((await guess('car')).status, 409, 'finished games take no more guesses');
});

test('bonus guesses: saved up, used after the daily ones, celebrated once', async () => {
  const { c, kids } = await makeFamily('The Bonuses', [{ name: 'Ava', gift: 'scooter', pin: '111' }]);
  const ava = kids[0].id, guess = word => c.post(`/api/kid/${ava}/guess`, { pin: '111', word });
  for (const w of ['bike', 'toy', 'wheels']) assert.equal((await guess(w)).status, 200);
  assert.equal((await guess('helmet')).status, 429, 'daily guesses used up');

  c.lock();
  assert.equal((await c.post('/api/admin/bonus', { id: ava, add: 1 })).status, 401, 'only grown-ups give bonuses');
  await c.post('/api/admin/login', { pin: '1234' });
  await c.post('/api/admin/bonus', { id: ava, add: 1 });
  await c.post('/api/admin/bonus', { id: ava, add: 1 });
  await c.post('/api/admin/bonus', { id: ava, add: 1 });
  const taken = await c.post('/api/admin/bonus', { id: ava, add: -1 });
  assert.equal(taken.json.kids[0].extra, 2, 'grown-ups can take one back');
  assert.equal((await c.post('/api/admin/bonus', { id: ava, add: 5 })).status, 400, 'one at a time');

  const login = await c.post(`/api/kid/${ava}/login`, { pin: '111' });
  assert.equal(login.json.newBonus, 2, 'the kid is told about the reward');
  assert.equal(login.json.kid.left, 2);
  assert.equal((await c.post(`/api/kid/${ava}/login`, { pin: '111' })).json.newBonus, 0, 'only once');

  const used = await guess('helmet');
  assert.equal(used.status, 200, 'a bonus guess unlocks another try');
  assert.equal(used.json.kid.extra, 1);
  assert.equal(used.json.kid.g.find(x => x.w === 'helmet').b, 1, 'marked as a bonus guess');
  await guess('bell');
  assert.equal((await guess('horn')).status, 429, 'bonuses run out too');
});

test('bonus guesses wait until the regular ones are used', async () => {
  const { c, kids } = await makeFamily('The Savers', [{ name: 'Leo', gift: 'lego', pin: '222' }]);
  const leo = kids[0].id;
  await c.post('/api/admin/bonus', { id: leo, add: 1 });
  const first = await c.post(`/api/kid/${leo}/guess`, { pin: '222', word: 'ball' });
  assert.equal(first.json.kid.extra, 1, 'bonus still saved');
  assert.equal(first.json.kid.left, 3, '2 regular + 1 bonus');
});

test('kids set their own PIN when a grown-up leaves it blank', async () => {
  const { c, kids } = await makeFamily('The Pickers', [{ name: 'Zoe', gift: 'kite', pin: '' }]);
  const zoe = kids[0].id, base = `/api/kid/${zoe}`;
  assert.equal((await c.get('/api/public')).json.kids[0].needsPin, true);
  assert.equal((await c.post(`${base}/guess`, { pin: '', word: 'wind' })).status, 403, 'no guessing until a PIN is picked');
  assert.equal((await c.post(`${base}/set-pin`, { newPin: '12' })).status, 400, 'too short');
  assert.equal((await c.post(`${base}/set-pin`, { newPin: '2468' })).status, 200);
  assert.equal((await c.post(`${base}/set-pin`, { newPin: '1111' })).status, 409, 'only once: after that, change it with the old PIN');
  assert.equal((await c.get('/api/public')).json.kids[0].needsPin, false);
  assert.equal((await c.post(`${base}/login`, { pin: '' })).status, 401);
  assert.equal((await c.post(`${base}/guess`, { pin: '2468', word: 'wind' })).status, 200);
  assert.equal((await c.get('/api/admin/state')).json.kids[0].pin, '2468', 'grown-ups can still see it');
  assert.equal((await client().post(`${base}/set-pin`, { newPin: '9999' })).status, 401, 'needs the family sign-in');
});

test('kids change their own PIN with the current one', async () => {
  const { c, kids } = await makeFamily('The Changers', [{ name: 'Max', gift: 'drone', pin: '111' }]);
  const base = `/api/kid/${kids[0].id}`;
  assert.equal((await c.post(`${base}/change-pin`, { pin: '999', newPin: '5555' })).status, 401, 'wrong current PIN');
  assert.equal((await c.post(`${base}/change-pin`, { pin: '111', newPin: 'abc' })).status, 400);
  assert.equal((await c.post(`${base}/change-pin`, { pin: '111', newPin: '5555' })).status, 200);
  assert.equal((await c.post(`${base}/login`, { pin: '111' })).status, 401, 'old PIN stops working');
  assert.equal((await c.post(`${base}/login`, { pin: '5555' })).status, 200);
});

test('families are completely separate', async () => {
  const a = await makeFamily('The Lees', [{ name: 'Leo', gift: 'lego', pin: '222' }]);
  const b = await makeFamily('The Kims', [{ name: 'Mia', gift: 'paint set', pin: '333' }]);
  const peek = await b.c.post(`/api/kid/${a.kids[0].id}/login`, { pin: '222' });
  assert.equal(peek.status, 404, "one family can't reach another family's kid");
  const pub = await b.c.get('/api/public');
  assert.deepEqual(pub.json.kids.map(k => k.name), ['Mia']);
});

test('grown-up screen needs the PIN, and password changes sign out other devices', async () => {
  const { c } = await makeFamily('The Smiths', [{ name: 'Sam', gift: 'drum', pin: '444' }]);
  c.lock();
  assert.equal((await c.get('/api/admin/state')).status, 401);
  assert.equal((await c.post('/api/admin/login', { pin: '0000' })).status, 401);
  assert.equal((await c.post('/api/admin/login', { pin: '1234' })).status, 200);
  const view = await c.get('/api/admin/state');
  assert.equal(view.json.kids[0].gift, 'drum');

  const other = client();
  assert.equal((await other.post('/api/family/login', { name: 'the smiths', password: 'password1' })).status, 200);
  assert.equal((await other.get('/api/public')).status, 200);
  assert.equal((await c.post('/api/admin/password', { current: 'password1', password: 'newpass99' })).status, 200);
  assert.equal((await other.get('/api/public')).status, 401, 'other device signed out');
  assert.equal((await c.get('/api/public')).status, 200, 'this device stays signed in');
});

test('grown-ups can test the AI scorer', async () => {
  const { c } = await makeFamily('The Testers', []);
  const r = await c.post('/api/admin/test-scorer');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.match(r.json.scorer, /mock/);
  c.lock();
  assert.equal((await c.post('/api/admin/test-scorer')).status, 401, 'needs the grown-up PIN');
});

test('wrong passwords are paused after 5 tries', async () => {
  const c = client();
  for (let i = 0; i < 5; i++) await c.post('/api/family/login', { name: 'the garcias', password: 'nope' });
  assert.equal((await c.post('/api/family/login', { name: 'the garcias', password: 'password1' })).status, 429);
});

test('deleting a family removes it', async () => {
  const { c } = await makeFamily('The Temps', []);
  assert.equal((await c.post('/api/admin/delete-family', { password: 'wrong' })).status, 401);
  assert.equal((await c.post('/api/admin/delete-family', { password: 'password1' })).status, 200);
  assert.equal((await c.get('/api/public')).status, 401);
  assert.equal((await client().post('/api/family/login', { name: 'the temps', password: 'password1' })).status, 401);
});
