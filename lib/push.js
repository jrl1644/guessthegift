// Web Push with no dependencies: VAPID sign-in (RFC 8292) and payload encryption (RFC 8291, aes128gcm).
// Each browser gives us an endpoint on its push service plus two keys; we encrypt the message so only
// that browser can read it, and sign the request so the push service knows it came from this server.
'use strict';
const crypto = require('crypto');
const store = require('./store');

const env = process.env;
const SUBJECT = env.PUSH_CONTACT || 'https://github.com/jrl1644/guessthegift';   // push services want a contact
const b64u = b => Buffer.from(b).toString('base64url');
const fromB64u = s => Buffer.from(String(s), 'base64url');

// Only send to real browser push services, so nobody can point the server at other addresses.
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
function allowedEndpoint(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (env.PUSH_ALLOW_ANY_ENDPOINT === '1') return /^https?:$/.test(u.protocol);   // tests only
  return u.protocol === 'https:' && PUSH_HOSTS.some(re => re.test(u.hostname));
}

const publicKey = () => store.vapidKeys().pub;

// ES256 JWT that tells the push service who is sending
function vapidHeader(endpoint) {
  const { pub, priv } = store.vapidKeys();
  const p = fromB64u(pub);
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: priv, x: b64u(p.subarray(1, 33)), y: b64u(p.subarray(33, 65)) } });
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${pub}`;
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// RFC 8291: encrypt `text` for one browser subscription
function encrypt(sub, text) {
  const uaPublic = fromB64u(sub.p256dh), authSecret = fromB64u(sub.auth);
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, sealed]);
}

/**
 * Send one message to one subscription.
 * Returns { ok } on success, { gone } if the browser unsubscribed (remove it), or { error }.
 */
async function send(sub, message) {
  if (!allowedEndpoint(sub.endpoint)) return { gone: true, error: 'not a browser push service' };
  try {
    const r = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: String(12 * 3600), urgency: 'normal', authorization: vapidHeader(sub.endpoint) },
      body: encrypt(sub, JSON.stringify(message)),
      signal: AbortSignal.timeout(15000),
    });
    if (r.status === 404 || r.status === 410) return { gone: true };
    if (!r.ok) return { error: `push service ${r.status}: ${(await r.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
}

module.exports = { publicKey, send, allowedEndpoint, encrypt, vapidHeader };
