// Guess the Gift: the page. Talks to server.js through /api/*.
// Screens: family sign-in → who's playing (with progress chart) → one kid's game.

const MAXR = 5000;                 // ranks run 1 (the gift) to MAXR (unrelated)
const BULB_GAP = 40;               // px between light bulbs (matches wire-*.svg)
const LIGHT_COLORS = ['#ff3b3b', '#ffd23f', '#3ddc84', '#3fa7ff', '#ff7ad9', '#ff9f1c'];
const KID_COLORS = ['#c8102e', '#1fa463', '#e8a317', '#2a7fd4', '#8a4fbf', '#e0609a', '#0aa5a5', '#7a5230'];

/* ---------- helpers ---------- */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (el, on) => el.classList.toggle('hide', !on);
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const closeness = r => Math.max(0, 1 - Math.log(r) / Math.log(MAXR));   // 0 = cold … 1 = the gift
const rankClass = r => (r <= 300 ? 'hot' : r <= 1500 ? 'warm' : 'cold');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const focus = id => { try { $(id).focus(); } catch { /* not on screen */ } };

/* ---------- state ---------- */
let pub = { loading: true, kids: [] }; // the signed-in family's public view (or { needLogin })
let pubJSON = '';                  // last rendered copy, to skip needless redraws
let me = null, myPin = '';         // the kid who is playing, and their PIN
let admin = null, token = '';      // grown-up view and unlock token
let busy = false, lastWord = null;

/* ---------- server calls ---------- */
async function call(method, url, data) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers['x-admin-token'] = token;
  let r;
  try { r = await fetch(url, { method, headers, body: data ? JSON.stringify(data) : undefined }); }
  catch { throw { error: "Can't reach the game server. Check the connection." }; }
  const j = await r.json().catch(() => null);
  if (j === null) {   // not from the game: usually a proxy or tunnel error page, or the server restarting
    throw { status: r.status, error: `The game server didn't answer properly (error ${r.status}). Try again in a minute. If it keeps happening, check the server logs.` };
  }
  if (!r.ok) {
    if (j.needLogin && !url.startsWith('/api/family/')) signedOut(j);
    throw Object.assign({ status: r.status }, j);
  }
  return j;
}

function signedOut(j = {}) {
  pub = { needLogin: true, kids: [], ...j };
  me = null; myPin = ''; token = ''; admin = null;
  closeDialog(false);
  render(true);
}

/* ---------- stay current: reload when the server has a newer version ----------
   Installed apps (especially on iPhone) resume from memory instead of reloading, so after a redeploy
   they'd keep running the old page. Each time the app comes back we compare versions. */
const PAGE_VERSION = document.querySelector('meta[name="app-version"]')?.content || '';
function reloadIfStale(serverVersion) {
  if (!serverVersion || !PAGE_VERSION || PAGE_VERSION.startsWith('__') || serverVersion === PAGE_VERSION) return false;
  let tried = '';
  try { tried = sessionStorage.getItem('gtg-reloaded-for') || ''; sessionStorage.setItem('gtg-reloaded-for', serverVersion); } catch { /* private mode */ }
  if (tried === serverVersion) return false;           // already reloaded once for this version: don't loop
  navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
  location.reload();
  return true;
}
async function checkVersion() {
  try { reloadIfStale((await call('GET', '/api/family/version')).version); } catch { /* offline: try next time */ }
}

async function refresh(force = false) {
  try {
    const next = await call('GET', '/api/public');
    if (reloadIfStale(next.version)) return;
    $('verTxt').textContent = `Version ${next.version || 'unknown'}`;
    pub = next;
    if (!busy && !dialogOpen()) render(force);
    autoReminders();
  } catch (e) {
    if (e.needLogin) { if (reloadIfStale(e.version)) return; $('verTxt').textContent = `Version ${e.version || 'unknown'}`; }
    else $('msg').textContent = e.error || 'Could not load the game.';
  }
}

/* ---------- banner decorations ---------- */
$('snow').innerHTML = Array.from({ length: 28 }, (_, i) =>
  `<i style="left:${(i * 37) % 100}%;animation-duration:${7 + (i * 13) % 9}s;animation-delay:-${(i * 7) % 11}s;transform:scale(${0.5 + (i % 4) * 0.25})"></i>`).join('')
  + Array.from({ length: 7 }, (_, i) => // a few big, realistic flakes drifting and turning
    `<b style="left:${(i * 53 + 11) % 100}%;--s:${22 + (i * 7) % 20}px;--t:${16 + (i * 5) % 9}s;--d:-${((i * 3.1) % 16).toFixed(1)}s;--sway:${i % 2 ? 26 : -26}px"></b>`).join('');

{ // one bulb at each sag of the wire, rebuilt only when the bulb count changes
  const top = document.querySelector('.top');
  let lastKey = '';
  const hang = () => {
    const across = Math.floor(top.clientWidth / BULB_GAP), down = Math.floor(top.clientHeight / BULB_GAP);
    const key = across + 'x' + down;
    if (key === lastKey) return;
    lastKey = key;
    let n = 0;
    for (const el of top.querySelectorAll('.lights')) {
      const horiz = el.classList.contains('t') || el.classList.contains('b');
      let html = '';
      for (let i = 0; i < (horiz ? across : down); i++, n++) {
        const at = i * BULB_GAP + BULB_GAP / 2, rot = (i % 2 ? 14 : -14) + (horiz ? 0 : -90);
        const pos = horiz ? `left:${at}px;top:12px` : `top:${at}px;left:12px`;
        html += `<span class="bulb" style="${pos};--c:${LIGHT_COLORS[n % LIGHT_COLORS.length]};transform:rotate(${rot}deg);animation-delay:-${((n * 0.37) % 1.8).toFixed(2)}s"></span>`;
      }
      el.innerHTML = html;
    }
  };
  new ResizeObserver(hang).observe(top);
}

/* ---------- screens ---------- */
function daysLeft() {
  const t = pub.today ? parseDay(pub.today) : new Date();
  return Math.round((new Date(t.getFullYear(), 11, 25) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5);
}

// The countdown is drawn as a tear-off calendar page
function calendar(dl) {
  const page = (top, num, sub, label) => `<div class="cal" role="img" aria-label="${label}"><div class="cal-top">${top}</div><div class="cal-num">${num}</div><div class="cal-sub">${sub}</div></div>`;
  if (dl > 0) return page('Christmas in', dl, dl === 1 ? 'sleep' : 'sleeps', `${dl} ${dl === 1 ? 'sleep' : 'sleeps'} until Christmas`);
  if (dl === 0) return page('December', 25, 'Merry Christmas!', 'Merry Christmas! Time to open presents!') + '<span class="cal-note">Time to open presents!</span>';
  return '<span class="cal-note">Christmas is over. See you next year!</span>';
}

function countdown() {
  return calendar(daysLeft()) + (pub.family ? `<span class="fam">${esc(pub.family)}</span>` : '');
}

// Which banner parts each screen shows
function layout(screen) {
  show($('auth'), screen === 'signin');
  show($('gearBtn'), screen !== 'signin' && screen !== 'loading');
  show($('who'), screen === 'pick');
  show($('stage'), screen === 'play');
  show($('legendBar'), screen === 'play' || screen === 'empty');
  $('kids').classList.toggle('pick', screen === 'pick');
  if (screen !== 'play') { show($('form'), false); show($('dots').parentElement, false); $('winBox').innerHTML = ''; }
  if (screen !== 'signin') { $('auth').dataset.mode = ''; $('auth').innerHTML = ''; }
}

function render(force = true) {
  const json = JSON.stringify([pub, me, busy, lastWord]);
  if (!force && json === pubJSON) return;
  pubJSON = json;
  $('count').innerHTML = countdown();

  if (pub.loading) {
    layout('loading');
    $('kids').innerHTML = '';
    $('list').innerHTML = '<div class="empty">Unwrapping…</div>';
    return;
  }
  if (pub.needLogin) {
    me = null; layout('signin');
    $('kids').innerHTML = '';
    $('list').innerHTML = '<div class="empty">Every family has its own private game. Sign in above to see yours.</div>';
    if (!$('auth').dataset.mode) authForm('in');
    return;
  }
  if (!pub.kids.length) {
    me = null; layout('empty');
    $('kids').innerHTML = '';
    $('list').innerHTML = '<div class="empty">No players yet. A grown-up needs to tap <b>⚙ Grown-ups</b> and add each kid with their secret gift.</div>';
    return;
  }
  if (me && !pub.kids.some(k => k.id === me.id)) me = null;
  if (!me) {
    layout('pick');
    $('kids').innerHTML = pub.kids.map(k => `<button type="button" data-id="${esc(k.id)}">${esc(k.name || 'Player')}${k.won ? ' 🎁' : ''}</button>`).join('');
    renderChart();
    return;
  }
  layout('play');
  renderGame(me);
}

function renderGame(k) {
  $('kids').innerHTML = `<span class="as">Playing as <b>${esc(k.name)}</b></span><button type="button" class="glass" data-switch>Switch player</button><button type="button" class="glass" data-chpin>Change PIN</button>`;
  const guesses = [...k.g].sort((a, b) => a.r - b.r);
  const best = guesses[0]?.r ?? null;
  const done = !!k.gift;                               // server only sends the gift once it's won or Christmas
  const c = done ? 1 : best ? closeness(best) : 0;

  // the present opens as guesses get warmer
  $('lid').setAttribute('transform', done ? 'translate(40,-70) rotate(18 150 110)' : `translate(0,${-c * 46}) rotate(${-c * 10} 60 110)`);
  const glow = $('glowE');
  glow.setAttribute('rx', 20 + c * 120); glow.setAttribute('ry', 10 + c * 70); glow.setAttribute('opacity', c * 0.9);

  $('best').innerHTML = k.won ? `Found it in <span>${k.g.length}</span> guesses!`
    : best ? `Closest so far: <span>#${best}</span>` : `${esc(k.name)}, make your first guess!`;

  const regularLeft = Math.max(0, k.perDay - k.usedToday), extra = k.extra || 0;
  const left = k.left ?? regularLeft + extra;
  show($('form'), !done); show($('dots').parentElement, !done);
  $('dots').innerHTML = Array.from({ length: k.perDay }, (_, i) => `<i${i < k.perDay - regularLeft ? ' class="used"' : ''}></i>`).join('')
    + '<b class="star" aria-hidden="true">★</b>'.repeat(Math.min(extra, 12))                    // saved-up bonus guesses
    + `<span>${left} left today${extra ? ` (${extra} bonus)` : ''}</span>`;
  $('gIn').disabled = $('gBtn').disabled = busy || left === 0;
  $('gIn').placeholder = left === 0 ? 'All out! Come back tomorrow' : 'Type a guess…';

  $('winBox').innerHTML = done ? `<div class="win"><h2>${k.won ? 'You got it!' : 'Merry Christmas!'}</h2><p>${esc(k.name)}'s gift is: ${esc(k.gift)}</p></div>` : '';
  $('list').innerHTML = guesses.length
    ? guesses.map(x => `<div class="row${x.w === lastWord ? ' latest' : ''}"><div class="fill ${rankClass(x.r)}" style="width:${x.r === 1 ? 100 : Math.max(4, Math.round(100 * closeness(x.r)))}%"></div><span class="w">${esc(x.w)}</span><span class="r">#${x.r}</span></div>`).join('')
    : '<div class="empty">Your guesses will show up here, closest at the top.</div>';
}

/* ---------- who's getting closest (who's playing screen) ---------- */
function renderChart() {
  const rows = pub.kids.map((k, i) => {
    const best = k.g.length ? Math.min(...k.g.map(x => x.r)) : null;
    return { k, col: KID_COLORS[i % KID_COLORS.length], best, n: k.g.length };
  }).sort((a, b) => (b.k.won - a.k.won) || ((a.best ?? Infinity) - (b.best ?? Infinity)));

  $('list').innerHTML = `<section class="prog"><h2>Who's getting closest?</h2><p>Each bar is a child's best guess so far. Longer is closer, and the end of the bar is the Gift itself!</p>
    <div class="bars" role="list">${rows.map(({ k, col, best, n }) => {
      const pct = k.won ? 100 : best ? Math.max(3, Math.round(100 * closeness(best))) : 0;
      const label = k.won ? '<b>Found it!</b>' : best ? `Best <b>#${best}</b> · ${plural(n, 'guess', 'guesses')}` : 'No guesses yet';
      return `<div class="bar-row${k.won ? ' won' : ''}" role="listitem">
        <div class="bar-head"><div><i style="background:${col}"></i>${esc(k.name || 'Player')}</div><span>${label}</span></div>
        <div class="bar-track"><div class="bar-fill" data-w="${pct}" style="background-color:${col}"></div>${pct ? '' : '<span class="bar-none">Make a guess to start your bar</span>'}<svg class="bar-gift" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="10" width="18" height="11" rx="2" fill="#c8102e"/><rect x="2" y="7" width="20" height="4" rx="1" fill="#e01a3a"/><rect x="10.5" y="7" width="3" height="14" fill="#f2c14e"/><path d="M12 7C9 2 5 4 7 6.5 8 7.5 12 7 12 7zM12 7c3-5 7-3 5-.5C16 7.5 12 7 12 7z" fill="#f2c14e"/></svg></div>
      </div>`;
    }).join('')}
    <div class="bar-axis"><span>Cold</span><span>Warm</span><span>The Gift!</span></div></div></section>`;
  // grow the bars in
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const el of document.querySelectorAll('.bar-fill')) el.style.width = el.dataset.w + '%';
  }));
}

/* ---------- family sign in / create a family ---------- */
function authForm(mode) {
  const A = $('auth'), signup = pub.signup || 'off';
  A.dataset.mode = mode;
  const signingIn = mode === 'in';
  A.innerHTML = `<form id="af">
    <h2>${signingIn ? 'Family sign in' : 'Create a family'}</h2>
    <p>${signingIn ? 'Sign in once on this device. Then each kid uses their own PIN.' : "You'll use the family name and password to sign in. The grown-up PIN keeps the kids out of the setup screen."}</p>
    <label for="aN">Family name</label><input id="aN" autocomplete="username" maxlength="30" autocapitalize="none"${signingIn ? '' : ' placeholder="e.g. The Garcias"'}>
    <label for="aP">Family password</label><input id="aP" type="password" maxlength="200" autocomplete="${signingIn ? 'current-password' : 'new-password'}"${signingIn ? '' : ' placeholder="At least 6 characters"'}>
    ${signingIn ? '' : '<label for="aPin">Grown-up PIN</label><input id="aPin" type="password" inputmode="numeric" maxlength="8" placeholder="3 to 8 digits">'}
    ${!signingIn && signup === 'code' ? '<label for="aC">Invite code</label><input id="aC" maxlength="64" autocapitalize="none">' : ''}
    <div class="err" id="aE"></div>
    <div class="row2"><button class="pri" id="aGo">${signingIn ? 'Sign in' : 'Create family'}</button>
      ${signingIn && signup === 'off' ? '' : `<button type="button" class="lnk" id="aSw">${signingIn ? 'Create a new family' : 'I already have one'}</button>`}</div>
  </form>`;
  $('aSw')?.addEventListener('click', () => authForm(signingIn ? 'up' : 'in'));
  $('af').addEventListener('submit', async e => {
    e.preventDefault();
    $('aGo').disabled = true; $('aE').textContent = '';
    try {
      const creds = { name: $('aN').value, password: $('aP').value };
      if (signingIn) await call('POST', '/api/family/login', creds);
      else token = (await call('POST', '/api/family/signup', { ...creds, adminPin: $('aPin').value, code: $('aC')?.value || '' })).token;
      A.dataset.mode = '';
      await refresh(true);
      if (!signingIn) { admin = await call('GET', '/api/admin/state'); setup('Welcome! Add each kid with a secret gift and a PIN.'); }
    } catch (err) { $('aE').textContent = err.error || 'Try again.'; $('aGo').disabled = false; }
  });
  focus('aN');
}

/* ---------- kids: pick a player, then guess ---------- */
/* ---------- kids: pick a player, set or change a PIN, then guess ---------- */
const PIN_FIELD = (id, label) => `<label for="${id}">${label}</label><input id="${id}" class="pinbig" type="password" inputmode="numeric" maxlength="8" autocomplete="off">`;
const onEnter = (ids, fn) => ids.forEach(id => { $(id).onkeydown = e => { if (e.key === 'Enter') fn(); }; });

async function startPlaying(k, pin) {
  const r = await call('POST', `/api/kid/${encodeURIComponent(k.id)}/login`, { pin });
  me = r.kid; myPin = pin; lastWord = null; $('msg').textContent = '';
  closeDialog(false); render(); focus('gIn');
  if (r.newBonus) showReaction(1, `⭐ You earned ${plural(r.newBonus, 'bonus guess', 'bonus guesses')}! ⭐`);
}

// Two boxes for a new PIN, so a typo can't lock a kid out
function readNewPin(a, b) {
  const p1 = $(a).value.trim(), p2 = $(b).value.trim();
  if (!/^\d{3,8}$/.test(p1)) throw { error: 'Use 3 to 8 numbers.' };
  if (p1 !== p2) throw { error: "Those two PINs don't match. Try again!" };
  return p1;
}

function enterPin(k) {
  openDialog(`<h2 id="pTitle">Hi, ${esc(k.name)}!</h2><p>Type your secret PIN.</p>
    <label for="kp" class="hide">PIN</label><input id="kp" class="pinbig" type="password" inputmode="numeric" maxlength="8" autocomplete="off">
    <div class="err" id="pe"></div>
    <div class="p-act"><button class="pri" id="kOk">Let's play</button><button class="sec" id="kX">Not me</button></div>`);
  const go = async () => {
    $('kOk').disabled = true;
    try { await startPlaying(k, $('kp').value.trim()); }
    catch (err) { $('pe').textContent = err.error || 'Try again.'; $('kp').value = ''; focus('kp'); $('kOk').disabled = false; }
  };
  $('kOk').onclick = go; onEnter(['kp'], go); $('kX').onclick = () => closeDialog();
}

function makePin(k) {
  openDialog(`<h2 id="pTitle">Hi, ${esc(k.name)}!</h2><p>Make up a secret PIN, 3 to 8 numbers. You'll type it each time you play, so pick one you'll remember!</p>
    ${PIN_FIELD('np1', 'Your new PIN')}${PIN_FIELD('np2', 'Type it again')}
    <div class="err" id="pe"></div>
    <div class="p-act"><button class="pri" id="kOk">Save my PIN</button><button class="sec" id="kX">Not me</button></div>`);
  const go = async () => {
    $('kOk').disabled = true;
    try {
      const pin = readNewPin('np1', 'np2');
      await call('POST', `/api/kid/${encodeURIComponent(k.id)}/set-pin`, { newPin: pin });
      k.needsPin = false;
      await startPlaying(k, pin);
      $('msg').textContent = 'PIN saved! Now make your first guess.';
    } catch (err) { $('pe').textContent = err.error || 'Try again.'; $('kOk').disabled = false; }
  };
  $('kOk').onclick = go; onEnter(['np1', 'np2'], go); $('kX').onclick = () => closeDialog();
}

function changePin() {
  const k = me;
  openDialog(`<h2 id="pTitle">Change your PIN</h2><p>First type the PIN you use now, then make up a new one.</p>
    ${PIN_FIELD('cp0', 'Your PIN now')}${PIN_FIELD('cp1', 'New PIN (3 to 8 numbers)')}${PIN_FIELD('cp2', 'Type the new PIN again')}
    <div class="err" id="pe"></div>
    <div class="p-act"><button class="pri" id="kOk">Change my PIN</button><button class="sec" id="kX">Cancel</button></div>`);
  const go = async () => {
    $('kOk').disabled = true;
    try {
      const pin = readNewPin('cp1', 'cp2');
      await call('POST', `/api/kid/${encodeURIComponent(k.id)}/change-pin`, { pin: $('cp0').value.trim(), newPin: pin });
      myPin = pin; closeDialog(false); render();
      $('msg').textContent = 'Your PIN is changed. Use the new one next time!';
    } catch (err) { $('pe').textContent = err.error || 'Try again.'; $('kOk').disabled = false; }
  };
  $('kOk').onclick = go; onEnter(['cp0', 'cp1', 'cp2'], go); $('kX').onclick = () => closeDialog(false);
}

$('kids').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.hasAttribute('data-switch')) { me = null; myPin = ''; lastWord = null; $('msg').textContent = ''; refresh(true); return; }
  if (b.hasAttribute('data-chpin')) { changePin(); return; }
  const k = pub.kids.find(x => x.id === b.dataset.id);
  if (k) (k.needsPin ? makePin : enterPin)(k);
});

// Animated reaction: icy for cold guesses, on fire for close ones
const temperature = r => (r === 1 ? 'win' : r <= 50 ? 'hot' : r <= 300 ? 'warm' : r <= 1500 ? 'chilly' : 'cold');
function particles(temp) {
  const rnd = (a, b) => a + Math.random() * (b - a);
  const make = (n, cls, f) => Array.from({ length: n }, (_, i) => { const v = f(i, n); return `<span class="fxp ${cls}" style="--x:${v.x}%;--s:${v.s}px;--t:${v.t}s;--d:${v.d}s;--dx:${v.dx}px;--dy:${v.dy}px">${v.ch || ''}</span>`; }).join('');
  if (temp === 'cold' || temp === 'chilly') {
    const flakes = ['✻', '✼', '❅', '✱'];
    return make(temp === 'cold' ? 12 : 5, 'flake', (i, n) => ({ x: 5 + (90 * i) / n + rnd(-4, 4), s: rnd(11, 20), t: rnd(1.4, 2.2), d: rnd(0, 0.5), dx: rnd(-50, 50), dy: rnd(40, 90), ch: flakes[i % flakes.length] }));
  }
  if (temp === 'hot') {
    return make(5, 'flame', (i, n) => ({ x: 10 + (80 * i) / (n - 1), s: rnd(14, 22), t: 0, d: rnd(0, 0.2), dx: 0, dy: 0 }))
      + make(14, 'ember', () => ({ x: rnd(5, 95), s: rnd(4, 8), t: rnd(1, 1.8), d: rnd(0, 1), dx: rnd(-25, 25), dy: rnd(-90, -50) }));
  }
  if (temp === 'warm') return make(6, 'ember', () => ({ x: rnd(10, 90), s: rnd(3, 6), t: rnd(1.2, 1.8), d: rnd(0, 0.8), dx: rnd(-15, 15), dy: rnd(-55, -35) }));
  return make(18, 'spark', () => ({ x: rnd(10, 90), s: rnd(5, 9), t: rnd(0.9, 1.5), d: rnd(0, 0.4), dx: rnd(-90, 90), dy: rnd(-110, -30) }));
}
function showReaction(r, text) {
  const t = temperature(r);
  $('msg').innerHTML = `<span class="fx fx-${t}"><span class="fx-text">${esc(text)}</span>${particles(t)}</span>`;
}

const reaction = n => (n === 1 ? '🎉 YOU FOUND IT! 🎉' : n <= 50 ? `Ooh, so close! #${n}` : n <= 300 ? `Getting warm… #${n}` : n <= 1500 ? `A little chilly. #${n}` : `Brrr, cold! #${n}`);

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  const word = $('gIn').value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!me || busy || !word) return;
  busy = true; $('msg').textContent = 'Checking under the tree…'; render();
  try {
    const { kid, result: x } = await call('POST', `/api/kid/${encodeURIComponent(me.id)}/guess`, { pin: myPin, word });
    me = kid; $('gIn').value = '';
    if (x.dup) { lastWord = x.w; $('msg').textContent = `You already tried "${x.w}". It was #${x.r}.`; }
    else if (x.invalid) $('msg').textContent = "Hmm, I don't know that word. Try another (it didn't count).";
    else { lastWord = x.w; showReaction(x.r, reaction(x.r)); }
  } catch (err) {
    if (err.kid) me = err.kid;
    if (err.status === 401) { me = null; myPin = ''; }
    $('msg').textContent = err.error || "Something went wrong. Try again (it didn't count).";
  }
  busy = false; render(); focus('gIn');
});

/* ---------- dialogs ---------- */
const P = $('panel');
const dialogOpen = () => !$('ov').classList.contains('hide');
function openDialog(html) { P.innerHTML = html; show($('ov'), true); P.querySelector('input')?.focus(); }
function closeDialog(reload = true) { show($('ov'), false); P.innerHTML = ''; if (reload) refresh(true); }
$('ov').addEventListener('click', e => { if (e.target.id === 'ov') closeDialog(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && dialogOpen()) closeDialog(); });

const actions = (...btns) => `<div class="p-act">${btns.join('')}</div>`;
const btn = (id, cls, text) => `<button class="${cls}" id="${id}">${text}</button>`;

function confirmDialog(title, text, yes, fn) {
  openDialog(`<h2 id="pTitle">${title}</h2><p>${text}</p><div class="err" id="pe"></div>` + actions(btn('cY', 'bigwarn', esc(yes)), btn('cN', 'sec', 'Cancel')));
  $('cN').onclick = () => setup();
  focus('cN');
  $('cY').onclick = async () => {
    $('cY').disabled = true;
    try { await fn(); } catch (e) { $('pe').textContent = e.error || 'Something went wrong. Try again.'; $('cY').disabled = false; }
  };
}

// A small form inside the grown-up screen: fields, a submit button, and what to do with the values
function formDialog(title, text, fields, submit, cls, fn) {
  openDialog(`<h2 id="pTitle">${title}</h2><p>${text}</p>` +
    fields.map(f => `<label for="${f.id}">${f.label}</label><input id="${f.id}" type="password" autocomplete="${f.auto}"${f.hint ? ` placeholder="${f.hint}"` : ''}>`).join('') +
    '<div class="err" id="pe"></div>' + actions(btn('fGo', cls, submit), btn('fX', 'sec', 'Cancel')));
  $('fX').onclick = () => setup();
  $('fGo').onclick = async () => {
    $('fGo').disabled = true;
    try { await fn(Object.fromEntries(fields.map(f => [f.id, $(f.id).value]))); }
    catch (err) { $('pe').textContent = err.error || 'Try again.'; $('fGo').disabled = false; }
  };
}

/* ---------- grown-up screen ---------- */
$('gearBtn').addEventListener('click', async () => {
  if (token) { try { admin = await call('GET', '/api/admin/state'); setup(); return; } catch { token = ''; } }
  const first = !pub.setup;
  openDialog(`<h2 id="pTitle">${first ? 'Grown-up setup' : 'Grown-ups only'}</h2>
    <p>${first ? "Pick a PIN so the kids can't peek at the secret gifts." : 'Enter the PIN to see the setup.'}</p>
    <label for="p1">${first ? 'New PIN' : 'PIN'}</label><input id="p1" type="password" inputmode="numeric" maxlength="8">
    <div class="err" id="pe"></div>` + actions(btn('pOk', 'pri', first ? 'Continue' : 'Unlock'), btn('pX', 'sec', 'Cancel')));
  const go = async () => {
    try {
      token = (await call('POST', first ? '/api/admin/init' : '/api/admin/login', { pin: $('p1').value.trim() })).token;
      admin = await call('GET', '/api/admin/state');
      setup();
    } catch (err) { $('pe').textContent = err.error || 'Try again.'; }
  };
  $('pOk').onclick = go;
  $('p1').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('pX').onclick = () => closeDialog();
});

function kidRow(k, i) {
  const status = k.id
    ? `${plural(k.count || 0, 'guess', 'guesses')} so far${k.won ? ' · found it!' : ''} · <button class="del inline" data-reset="${i}">Reset ${esc(k.name || 'this kid')}'s game</button>
       <span class="bonus-row"><span class="bonus-count">⭐ ${plural(k.extra || 0, 'bonus guess', 'bonus guesses')} saved</span>
       <button class="bonus-btn" data-bonus="${i}" data-add="1" aria-label="Give ${esc(k.name)} a bonus guess">+1 bonus</button>${k.extra ? `<button class="bonus-btn minus" data-bonus="${i}" data-add="-1" aria-label="Take back one of ${esc(k.name)}'s bonus guesses">−1</button>` : ''}</span>`
    : 'New, not saved yet';
  return `<div class="krow">
    <div class="nm"><label for="n${i}">Name</label><input id="n${i}" value="${esc(k.name)}" maxlength="20"></div>
    <div class="gf"><label for="s${i}">Secret gift</label><input id="s${i}" type="password" value="${esc(k.gift)}" maxlength="40" data-peek></div>
    <div class="pn"><label for="p${i}">Kid's PIN</label><input id="p${i}" type="password" inputmode="numeric" maxlength="8" value="${esc(k.pin)}" placeholder="Kid picks" data-peek autocomplete="off"></div>
    <button class="del" data-del="${i}" aria-label="Remove ${esc(k.name)}">Remove</button>
    <small>${status}</small></div>`;
}

function setup(msg) {
  openDialog(`<h2 id="pTitle">Grown-up setup</h2>
    <p>Give each kid one secret gift: one or two words work best, like "scooter" or "art set", and a PIN they'll type to play. Leave the PIN blank to let the kid make up their own. Kids can change their PIN while playing. Changing a gift starts that kid over.</p>
    <div id="krows">${admin.kids.map(kidRow).join('') || '<p>No kids yet.</p>'}</div>
    ${actions(btn('addK', 'sec', '+ Add a kid'), btn('peek', 'sec', 'Show gifts &amp; PINs'))}
    <label for="per">Guesses per day</label><select id="per">${[1, 2, 3, 4, 5, 6, 8, 10, 15].map(n => `<option${n === admin.perDay ? ' selected' : ''}>${n}</option>`).join('')}</select>
    <div class="err" id="pe">${esc(msg || '')}</div>
    ${actions(btn('pSave', 'pri', 'Save'), btn('pX', 'sec', 'Close'), btn('lock', 'sec', 'Lock'))}
    <div class="danger"><h3>Daily reminder</h3><p id="rInfo">Checking this device…</p>
      <div id="rCtl" class="hide">
        <label for="rAt">Remind at</label><select id="rAt">${reminderTimes(admin.remindAt || '16:00')}</select>
        ${actions(btn('rOn', 'pri', 'Turn on for this device'), btn('rOff', 'sec hide', 'Turn off for this device'), btn('rTest', 'sec hide', 'Send a test'))}
      </div><div id="rOut" class="test-out" role="status"></div></div>
    <div class="danger"><h3>AI scorer</h3><p>Check that guesses can be scored. Shows the exact problem if not.</p>
      ${actions(btn('tScore', 'sec', 'Test the AI scorer'))}<div id="tOut" class="test-out" role="status"></div></div>
    <div class="danger"><h3>Family account</h3><p>Signed in as <b>${esc(admin.family)}</b> (sign-in name: ${esc(admin.familyLogin)}).</p>
      ${actions(btn('fOut', 'sec', 'Sign out of this device'), btn('fPw', 'sec', 'Change family password'))}</div>
    <div class="danger"><h3>Grown-up PIN</h3>
      ${actions('<input id="newPin" type="password" inputmode="numeric" maxlength="8" placeholder="New grown-up PIN" aria-label="New grown-up PIN">', btn('pinBtn', 'sec', 'Change'))}</div>
    <div class="danger"><h3>Reset the whole game</h3><p>Use a reset button under a kid's name to reset just that kid.</p>
      ${actions(btn('rAll', 'warnbtn', "Clear everyone's guesses"), btn('rWipe', 'warnbtn', 'Start over from scratch'))}
      ${actions(btn('fDel', 'warnbtn', 'Delete this family'))}</div>`);

  $('pX').onclick = () => closeDialog();
  $('lock').onclick = () => { token = ''; admin = null; closeDialog(); };
  $('pSave').onclick = () => { keep(); saveAdmin(); };
  $('peek').onclick = () => P.querySelectorAll('[data-peek]').forEach(x => { x.type = x.type === 'password' ? 'text' : 'password'; });
  $('addK').onclick = () => {
    keep(); admin.kids.push({ name: '', gift: '', pin: '' }); setup();
    const last = P.querySelector('#krows .krow:last-child');
    last?.scrollIntoView({ block: 'nearest' }); last?.querySelector('input').focus();
  };

  P.querySelectorAll('[data-del]').forEach(b => { b.onclick = () => {
    keep();
    const i = +b.dataset.del, k = admin.kids[i];
    if (!k.id) { admin.kids.splice(i, 1); setup(); return; }
    confirmDialog(`Remove ${esc(k.name || 'this kid')}?`, `${esc(k.name || 'Their')} game, guesses and gift will be deleted.`, 'Yes, remove',
      () => { admin.kids.splice(i, 1); return saveAdmin(`${k.name || 'That kid'} was removed.`); });
  }; });
  P.querySelectorAll('[data-bonus]').forEach(b => { b.onclick = async () => {
    keep();
    const k = admin.kids[+b.dataset.bonus], add = +b.dataset.add;
    try {
      const r = await call('POST', '/api/admin/bonus', { id: k.id, add });
      k.extra = r.kids.find(x => x.id === k.id)?.extra ?? k.extra;    // keep any unsaved edits on screen
      setup(add > 0 ? `⭐ ${k.name || 'They'} got a bonus guess! ${admin.remindDevices ? 'A notification goes out in a few seconds.' : "They'll see it next time they play."}` : `Took back one of ${k.name || 'their'} bonus guesses.`);
    } catch (err) { $('pe').textContent = err.error || 'Could not change bonus guesses.'; }
  }; });
  P.querySelectorAll('[data-reset]').forEach(b => { b.onclick = () => {
    keep();
    const k = admin.kids[+b.dataset.reset];
    confirmDialog(`Reset ${esc(k.name || 'this kid')}'s game?`, `All of ${esc(k.name || 'their')}'s guesses will be erased and they get today's guesses back. Their gift and PIN stay the same.`, 'Yes, reset',
      () => resetGuesses({ id: k.id }, `${k.name || 'That kid'}'s game was reset.`));
  }; });

  $('rAll').onclick = () => { keep(); confirmDialog("Clear everyone's guesses?", "Every kid's guesses are erased and everyone starts fresh today. Names, gifts and PINs stay.", 'Yes, clear all',
    () => resetGuesses({}, "Everyone's guesses were cleared.")); };
  $('rWipe').onclick = () => confirmDialog('Start over from scratch?', 'This removes every kid, gift and guess in your family. Your family sign-in and grown-up PIN stay. It cannot be undone.', 'Yes, erase everything',
    async () => { admin = await call('POST', '/api/admin/wipe'); me = null; setup('Everything was erased. Add your kids again.'); });
  $('tScore').onclick = async () => {
    const out = $('tOut');
    $('tScore').disabled = true; out.className = 'test-out'; out.textContent = 'Asking the AI to score a test guess…';
    try {
      const r = await call('POST', '/api/admin/test-scorer');
      out.classList.add(r.ok ? 'good' : 'bad');
      out.textContent = (r.ok ? `Working! ${r.scorer} scored a test guess as #${r.rank} in ${(r.ms / 1000).toFixed(1)}s.` : `Not working. ${r.scorer}\n${r.error}`) + (r.key ? `\nUsing ${r.key}.` : '');
    } catch (err) { out.classList.add('bad'); out.textContent = err.error || 'Could not run the test.'; }
    $('tScore').disabled = false;
  };
  setupReminders();
  $('pinBtn').onclick = async () => {
    keep();
    try { await call('POST', '/api/admin/pin', { pin: $('newPin').value.trim() }); setup('Grown-up PIN changed.'); }
    catch (err) { $('pe').textContent = err.error || 'Try again.'; }
  };
  $('fOut').onclick = async () => { try { await stopReminders(); } catch { /* fine */ } try { await call('POST', '/api/family/logout'); } catch { /* signing out anyway */ } signedOut({ signup: pub.signup }); refresh(true); };
  $('fPw').onclick = () => { keep(); formDialog('Change family password', 'Other devices will be signed out and need the new password.',
    [{ id: 'cpO', label: 'Current password', auto: 'current-password' }, { id: 'cpN', label: 'New password', auto: 'new-password', hint: 'At least 6 characters' }],
    'Change password', 'pri', async v => { await call('POST', '/api/admin/password', { current: v.cpO, password: v.cpN }); setup('Family password changed.'); }); };
  $('fDel').onclick = () => { keep(); formDialog('Delete this family?', `This permanently deletes ${esc(admin.family || 'your family')}: every kid, gift, guess and PIN. Type the family password to confirm.`,
    [{ id: 'dP', label: 'Family password', auto: 'current-password' }],
    'Delete forever', 'bigwarn', async v => { await call('POST', '/api/admin/delete-family', { password: v.dP }); signedOut({ signup: pub.signup }); refresh(true); $('msg').textContent = 'Your family was deleted.'; }); };
}

// Copy what's typed in the grown-up screen into `admin`, so redraws don't lose unsaved edits
function keep() {
  admin.kids.forEach((k, i) => {
    if (!$('n' + i)) return;
    k.name = $('n' + i).value.trim(); k.gift = $('s' + i).value.trim(); k.pin = $('p' + i).value.trim();
  });
  if ($('per')) admin.perDay = +$('per').value;
}

// Reset guesses on the server but keep any unsaved edits on screen
async function resetGuesses(which, msg) {
  const pending = admin.kids;
  admin = await call('POST', '/api/admin/reset', which);
  for (const k of admin.kids) { const p = pending.find(x => x.id === k.id); if (p) Object.assign(k, { name: p.name, gift: p.gift, pin: p.pin }); }
  admin.kids.push(...pending.filter(x => !x.id));
  setup(msg);
}

async function saveAdmin(msg) {
  try {
    admin = await call('PUT', '/api/admin/state', { perDay: admin.perDay, kids: admin.kids.map(({ id, name, gift, pin }) => ({ id, name, gift, pin })) });
    if (msg) setup(msg); else closeDialog();
  } catch (err) {
    if (err.status === 401) { token = ''; closeDialog(); $('msg').textContent = 'Please unlock the grown-up setup again.'; return; }
    setup(); $('pe').textContent = err.error || 'Could not save.';
  }
}

/* ---------- install as an app ---------- */
// Chrome, Edge and Android hand us an install prompt; iPhone, iPad and Mac Safari need the steps shown.
let installPrompt = null;
const ua = navigator.userAgent;
const isIOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);   // iPads say "Macintosh"
const isMacSafari = !isIOS && /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(ua);
const runningAsApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const updateInstall = () => show($('installBtn'), !runningAsApp() && !!(installPrompt || isIOS || isMacSafari));

addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; updateInstall(); });
addEventListener('appinstalled', () => { installPrompt = null; updateInstall(); });
matchMedia('(display-mode: standalone)').addEventListener?.('change', updateInstall);

const SHARE_ICON = '<svg class="share" viewBox="0 0 24 24" aria-label="Share"><path d="M12 3v12M8 7l4-4 4 4M7 11H5.5A1.5 1.5 0 0 0 4 12.5v7A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function installSteps() {
  if (isIOS) {
    const iPad = /iPad/.test(ua) || /Macintosh/.test(ua);
    const otherBrowser = /CriOS|FxiOS|EdgiOS/.test(ua);
    return `<h2 id="pTitle">Put the game on your home screen</h2><p>It opens full screen like any other app, and stays signed in.</p>
      <ol class="steps">
        <li><span>Tap the Share button ${SHARE_ICON} ${otherBrowser ? 'next to the address bar' : iPad ? 'at the top of the screen' : 'at the bottom of the screen'}.</span></li>
        <li><span>Scroll down and tap <b>Add to Home Screen</b>.</span></li>
        <li><span>Tap <b>Add</b>. Then open <b>Guess the Gift</b> from your home screen.</span></li>
      </ol>
      <p class="note">Don't see Add to Home Screen? Tap <b>Edit Actions</b> at the bottom of the Share list and add it.</p>`;
  }
  return `<h2 id="pTitle">Add the game to your Dock</h2><p>It opens in its own window like any other app.</p>
    <ol class="steps"><li><span>In the menu bar, choose <b>File</b>, then <b>Add to Dock</b>.</span></li><li><span>Click <b>Add</b>.</span></li></ol>`;
}

$('installBtn').addEventListener('click', async () => {
  if (installPrompt) {
    const p = installPrompt;
    installPrompt = null;
    p.prompt();
    await p.userChoice.catch(() => null);
    updateInstall();
    return;
  }
  openDialog(installSteps() + actions(btn('iOk', 'pri', 'Got it')));
  $('iOk').onclick = () => closeDialog(false);
});
updateInstall();

// Offline support (also what lets browsers offer to install the game)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { /* still works without it */ });

/* ---------- daily reminders (grown-up screen) ---------- */
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const keyBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));

function reminderTimes(selected) {
  let html = '';
  for (let m = 7 * 60; m <= 20 * 60; m += 30) {
    const v = `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
    const label = new Date(2000, 0, 1, m / 60, m % 60).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    html += `<option value="${v}"${v === selected ? ' selected' : ''}>${label}</option>`;
  }
  return html;
}

async function deviceSubscription() {
  try { return await (await navigator.serviceWorker.ready).pushManager.getSubscription(); } catch { return null; }
}

/* Automatic sign-up: every device where the game is installed gets reminders.
   Browsers only let a page ask for notifications from a tap, so the first tap in the installed
   app asks; once allowed, the device signs itself up silently every time the app opens. */
const OPT_OUT = 'gtg-reminders-off';
const optedOut = () => { try { return localStorage.getItem(OPT_OUT) === '1'; } catch { return false; } };
const setOptOut = on => { try { on ? localStorage.setItem(OPT_OUT, '1') : localStorage.removeItem(OPT_OUT); } catch { /* private mode */ } };
const remindable = () => canPush() && runningAsApp() && !pub.needLogin && !pub.loading && !optedOut();
let signedUpEndpoint = '', askedThisLaunch = false;

async function signUpForReminders() {
  if (!remindable() || Notification.permission !== 'granted') return null;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.endpoint === signedUpEndpoint) return sub;      // already done this launch
  const { publicKey } = await call('GET', '/api/push/key');
  // a subscription made with old server keys can't be used: replace it
  if (sub && sub.options?.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== publicKey) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await call('POST', '/api/push/subscribe', sub.toJSON());
  signedUpEndpoint = sub.endpoint;
  return sub;
}
const autoReminders = () => signUpForReminders().catch(() => { /* try again next launch */ });

// The first tap in the installed app asks for permission (once per launch, until answered)
document.addEventListener('click', () => {
  if (askedThisLaunch || !remindable() || Notification.permission !== 'default') return;
  askedThisLaunch = true;
  Notification.requestPermission().then(p => { if (p === 'granted') autoReminders(); });   // called straight from the tap, as iPhone requires
}, true);

async function stopReminders() {
  const sub = await deviceSubscription();
  if (sub) { try { await call('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }); } catch { /* already gone */ } await sub.unsubscribe(); }
  signedUpEndpoint = '';
}

/* Grown-up screen: time, a test, and turning one device off */
async function setupReminders() {
  const info = $('rInfo'), out = $('rOut');
  const say = (text, cls = '') => { out.className = 'test-out' + (cls ? ' ' + cls : ''); out.textContent = text; };
  const devices = n => (n ? `Reminders are on for ${plural(n, 'device', 'devices')} in your family.` : 'No devices have reminders yet.');
  const intro = 'Every device where the game is installed gets a reminder each day there are guesses left. ';
  show($('rCtl'), true);
  show($('rOn'), false); show($('rOff'), false); show($('rTest'), false);

  $('rAt').onchange = async () => {
    try { const r = await call('POST', '/api/admin/push/time', { at: $('rAt').value }); admin.remindAt = r.remindAt; say('Reminder time saved for the whole family.', 'good'); }
    catch (err) { say(err.error || 'Could not save the time.', 'bad'); }
  };

  if (!canPush()) {
    info.textContent = intro + (isIOS ? 'On iPhone and iPad, install it with the Install app button and open it from the home screen. ' : '') + devices(admin.remindDevices);
    return;
  }
  if (!runningAsApp()) { info.textContent = intro + 'This browser tab isn’t the installed app, so it won’t get them. ' + devices(admin.remindDevices); return; }
  if (Notification.permission === 'denied') { info.textContent = 'Notifications are blocked on this device. Allow them for Guess the Gift in your device settings to get reminders. ' + devices(admin.remindDevices); return; }

  const sub = await deviceSubscription();
  if (!$('rCtl')) return;                                   // the screen changed while we checked
  const on = !!sub && !optedOut();
  info.textContent = intro + (on ? 'This device is getting them. ' : optedOut() ? 'They are turned off on this device. ' : 'This device will ask the first time someone taps. ') + devices(admin.remindDevices);
  show($('rOn'), optedOut()); show($('rOff'), on); show($('rTest'), on);
  $('rOn').textContent = 'Turn back on for this device';

  $('rOn').onclick = async () => {
    setOptOut(false);
    try {
      if (Notification.permission === 'default' && await Notification.requestPermission() !== 'granted') { say("Notifications weren't allowed, so reminders can't be sent.", 'bad'); return; }
      await signUpForReminders();
      { const r = await call('GET', '/api/admin/state'); admin.remindAt = r.remindAt; admin.remindDevices = r.remindDevices; }
      await setupReminders(); say('Reminders are back on for this device.', 'good');
    } catch (err) { say(err.error || err.message || 'Could not turn reminders on.', 'bad'); }
  };
  $('rOff').onclick = async () => {
    try {
      setOptOut(true); await stopReminders();
      { const r = await call('GET', '/api/admin/state'); admin.remindAt = r.remindAt; admin.remindDevices = r.remindDevices; }
      await setupReminders(); say('Reminders are off for this device.', 'good');
    } catch (err) { say(err.error || 'Could not turn reminders off.', 'bad'); }
  };
  $('rTest').onclick = async () => {
    $('rTest').disabled = true;
    try { const s = await deviceSubscription(); await call('POST', '/api/admin/push/test', { endpoint: s?.endpoint }); say('Sent! It should pop up in a few seconds.', 'good'); }
    catch (err) { say(err.error || 'Could not send a test.', 'bad'); }
    $('rTest').disabled = false;
  };
}

/* ---------- version popover ---------- */
$('verBtn').addEventListener('click', e => {
  e.stopPropagation();
  $('verBtn').setAttribute('aria-expanded', $('ver').classList.toggle('open'));
});
document.addEventListener('click', e => {
  if (!$('ver').contains(e.target)) { $('ver').classList.remove('open'); $('verBtn').setAttribute('aria-expanded', 'false'); }
});

/* ---------- start ---------- */
render();
refresh(true);
// keep the who's-playing chart fresh while it's on screen (redraws only if something changed)
setInterval(() => { if (!me && !document.hidden) refresh(); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.hidden) return; checkVersion(); if (!me) refresh(); });
addEventListener('pageshow', e => { if (e.persisted) checkVersion(); });   // restored from the back/forward cache
