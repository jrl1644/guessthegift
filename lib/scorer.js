// Scores a guess: asks an AI model how close a word is to the secret gift.
// Providers: anthropic | groq | grok (xAI) | openai (any OpenAI-compatible API) | gemini | ollama | mock (tests only).
'use strict';
const crypto = require('crypto');

const MAXR = 5000;           // ranks run 1 (the gift itself) to MAXR (unrelated)
const env = process.env;
const trimSlash = s => String(s).trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');   // also drops stray quotes from .env
const ALIASES = { xai: 'grok', claude: 'anthropic', google: 'gemini', 'openai-compatible': 'openai', openrouter: 'openai' };
// API keys pasted into .env often pick up quotes, spaces, line breaks or a "Bearer " prefix
const secret = s => String(s || '').trim().replace(/^["']|["']$/g, '').replace(/^Bearer\s+/i, '').replace(/\s+/g, '');
const clean = s => String(s || '').trim().replace(/^["']|["']$/g, '').trim();
function normalize(s) { s = String(s).trim().replace(/^["']|["']$/g, '').toLowerCase(); return ALIASES[s] || s; }

const config = {
  scorer: normalize(env.SCORER || (env.ANTHROPIC_API_KEY ? 'anthropic' : env.GROQ_API_KEY ? 'groq' : env.XAI_API_KEY ? 'grok' : env.OPENAI_API_KEY ? 'openai' : env.GEMINI_API_KEY ? 'gemini' : 'ollama')),
  anthropic: { key: secret(env.ANTHROPIC_API_KEY), model: clean(env.ANTHROPIC_MODEL) || 'claude-haiku-5-5' },
  openai: { key: secret(env.OPENAI_API_KEY), model: clean(env.OPENAI_MODEL) || '', base: trimSlash(env.OPENAI_BASE_URL || 'https://api.openai.com/v1') },
  groq: { key: secret(env.GROQ_API_KEY), model: clean(env.GROQ_MODEL) || 'openai/gpt-oss-20b', base: trimSlash(env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1') },
  grok: { key: secret(env.XAI_API_KEY), model: clean(env.XAI_MODEL) || '', base: trimSlash(env.XAI_BASE_URL || 'https://api.x.ai/v1') },
  gemini: { key: secret(env.GEMINI_API_KEY), model: clean(env.GEMINI_MODEL) || '', base: trimSlash(env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta') },
  ollama: { model: clean(env.OLLAMA_MODEL) || 'llama3.1:8b', base: trimSlash(env.OLLAMA_URL || 'http://ollama:11434') },
};

function label() {
  const c = config;
  switch (c.scorer) {
    case 'anthropic': return `anthropic ${c.anthropic.model}`;
    case 'openai': return `openai-compatible ${c.openai.model || '(OPENAI_MODEL not set!)'} @ ${c.openai.base}`;
    case 'groq': return `groq ${c.groq.model}`;
    case 'grok': return `grok ${c.grok.model || '(XAI_MODEL not set!)'} @ ${c.grok.base}`;
    case 'gemini': return `gemini ${c.gemini.model || '(GEMINI_MODEL not set!)'}`;
    case 'ollama': return `ollama ${c.ollama.model} @ ${c.ollama.base}`;
    case 'mock': return 'mock (testing)';
    default: return `${c.scorer} (unknown!)`;
  }
}

// Values are JSON-quoted so a guess can't break out of its place in the instructions.
function prompt(gift, word) {
  return `You are the scorer for a Contexto-style guessing game played by children.
The secret word is a Christmas present: ${JSON.stringify(gift)}
The child guessed: ${JSON.stringify(word)}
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

function parseJSON(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON in the model reply');
  return JSON.parse(m[0]);
}

async function post(name, url, headers, body, timeoutMs) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { throw new Error(`${name}: couldn't connect to ${url} (${e.name === 'TimeoutError' ? 'timed out' : e.cause?.code || e.cause?.message || e.message})`); }
  if (!r.ok) {
    const text = (await r.text()).slice(0, 300);
    const hint = /api key/i.test(text) ? 'the API key is wrong, revoked or missing'
      : /credit|balance|billing|quota/i.test(text) ? 'the account is out of credits'
      : { 401: 'the API key is wrong or missing', 403: 'the API key is not allowed to use this model', 404: 'the model name or base URL is wrong', 429: 'rate limited or out of credits' }[r.status];
    throw new Error(`${name} ${r.status}${hint ? ` (${hint})` : ''}: ${text}`);
  }
  return r.json();
}

// OpenAI-style /chat/completions (OpenAI, Grok, OpenRouter, Groq, Mistral, LM Studio…)
async function chatCompletions(name, { key, model, base }, prefix, text) {
  if (!model) throw new Error(`Set ${prefix}_MODEL in .env`);
  if (!key && !/^https?:\/\/(localhost|127\.|10\.|192\.168\.|host\.docker)/.test(base)) throw new Error(`Set ${prefix}_API_KEY in .env`);
  const headers = key ? { authorization: 'Bearer ' + key } : {};
  if (/openrouter\.ai/.test(base)) Object.assign(headers, { 'HTTP-Referer': 'https://github.com/jrl1644/guessthegift', 'X-Title': 'Guess the Gift' });
  const j = await post(name, base + '/chat/completions', headers, { model, messages: [{ role: 'user', content: text }] }, 120000);
  const msg = j.choices?.[0]?.message || {};
  const content = typeof msg.content === 'string' ? msg.content : (msg.content || []).map(c => c.text || '').join('');
  return content || msg.reasoning_content || '';   // some reasoning models leave content empty
}

const providers = {
  async anthropic(text) {
    const { key, model } = config.anthropic;
    const j = await post('Anthropic API', 'https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 100, messages: [{ role: 'user', content: text }] }, 30000);
    return (j.content || []).map(c => c.text || '').join('');
  },
  async openai(text) { return chatCompletions('OpenAI-compatible API', config.openai, 'OPENAI', text); },
  async grok(text) { return chatCompletions('Grok API (xAI)', config.grok, 'XAI', text); },
  async groq(text) { return chatCompletions('Groq API', config.groq, 'GROQ', text); },
  async gemini(text) {
    const { key, model, base } = config.gemini;
    if (!model) throw new Error('Set GEMINI_MODEL in .env');
    const j = await post('Gemini API', `${base}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key },
      { contents: [{ role: 'user', parts: [{ text }] }], generationConfig: { responseMimeType: 'application/json' } }, 60000);
    return (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  },
  async ollama(text) {
    const { model, base } = config.ollama;
    const j = await post('Ollama', base + '/api/chat', {},
      { model, stream: false, format: 'json', options: { temperature: 0.2 }, messages: [{ role: 'user', content: text }] }, 120000);
    return j.message?.content;
  },
  // Tests only: exact match = 1, "asdfgh" is invalid, anything else gets a stable pseudo-rank.
  async mock(text) {
    const [gift, word] = [...text.matchAll(/^The (?:secret word is a Christmas present|child guessed): (.*)$/gm)].map(m => JSON.parse(m[1]).toLowerCase());
    if (word === 'asdfgh') return '{"rank": 5000, "valid": false}';
    const h = crypto.createHash('md5').update(gift + '|' + word).digest().readUInt16BE(0);
    return JSON.stringify({ rank: word === gift ? 1 : 2 + (h % (MAXR - 1)), valid: true });
  },
};

// Groq (groq.com, keys start gsk_) and Grok (xAI, keys start xai-) are easy to mix up
function mixedUpKey() {
  const { scorer: s, grok, groq, openai } = config;
  if (s === 'grok' && grok.key.startsWith('gsk_')) return 'XAI_API_KEY holds a Groq key (gsk_…). Groq (groq.com) and Grok (xAI) are different companies: use SCORER=groq and GROQ_API_KEY instead';
  if (s === 'groq' && groq.key.startsWith('xai-')) return 'GROQ_API_KEY holds an xAI Grok key (xai-…). Grok (xAI) and Groq (groq.com) are different companies: use SCORER=grok and XAI_API_KEY instead';
  if (s === 'openai' && openai.key.startsWith('gsk_') && !/groq\.com/.test(openai.base)) return 'OPENAI_API_KEY holds a Groq key (gsk_…). Use SCORER=groq and GROQ_API_KEY instead';
  return '';
}

/** Ask the configured model. Returns { rank: 1..MAXR, valid: boolean }. */
async function rate(gift, word) {
  const ask = providers[config.scorer];
  if (!ask) throw new Error(`Unknown SCORER "${config.scorer}". Use anthropic, groq, grok, openai, gemini or ollama.`);
  const mixed = mixedUpKey();
  if (mixed) throw new Error(mixed + '.');
  const res = parseJSON(await ask(prompt(gift, word)));
  const exact = word === gift.toLowerCase();
  return {
    rank: exact ? 1 : Math.min(MAXR, Math.max(1, parseInt(res.rank, 10) || MAXR)),
    valid: exact || res.valid !== false,
  };
}

/** Which key is in use, without revealing it: first 4 and last 4 characters plus the length. */
function keyHint() {
  const k = { anthropic: config.anthropic.key, openai: config.openai.key, groq: config.groq.key, grok: config.grok.key, gemini: config.gemini.key }[config.scorer];
  if (k === undefined) return '';
  if (!k) return 'no API key set';
  return k.length < 12 ? `key is only ${k.length} characters` : `key ${k.slice(0, 4)}…${k.slice(-4)} (${k.length} characters)`;
}

/** Problems visible from the settings alone, for the startup log. */
function configProblems() {
  const c = config, p = [];
  if (!providers[c.scorer]) p.push(`SCORER "${c.scorer}" isn't one of: anthropic, groq, grok, openai, gemini, ollama`);
  if (mixedUpKey()) p.push(mixedUpKey());
  if (c.scorer === 'groq' && !c.groq.key) p.push('GROQ_API_KEY is empty');
  if (c.scorer === 'anthropic' && !c.anthropic.key) p.push('ANTHROPIC_API_KEY is empty');
  if (c.scorer === 'grok') { if (!c.grok.key) p.push('XAI_API_KEY is empty'); if (!c.grok.model) p.push('XAI_MODEL is empty'); }
  if (c.scorer === 'openai' && !c.openai.model) p.push('OPENAI_MODEL is empty');
  if (c.scorer === 'gemini') { if (!c.gemini.key) p.push('GEMINI_API_KEY is empty'); if (!c.gemini.model) p.push('GEMINI_MODEL is empty'); }
  return p;
}

module.exports = { MAXR, rate, label, keyHint, config, configProblems };
