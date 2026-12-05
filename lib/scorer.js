// Scores a guess: asks an AI model how close a word is to the secret gift.
// Providers: anthropic | openai (any OpenAI-compatible API) | gemini | ollama | mock (tests only).
'use strict';
const crypto = require('crypto');

const MAXR = 5000;           // ranks run 1 (the gift itself) to MAXR (unrelated)
const env = process.env;
const trimSlash = s => s.replace(/\/+$/, '');

const config = {
  scorer: (env.SCORER || (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : env.GEMINI_API_KEY ? 'gemini' : 'ollama')).toLowerCase(),
  anthropic: { key: env.ANTHROPIC_API_KEY || '', model: env.ANTHROPIC_MODEL || 'claude-haiku-5-5' },
  openai: { key: env.OPENAI_API_KEY || '', model: env.OPENAI_MODEL || '', base: trimSlash(env.OPENAI_BASE_URL || 'https://api.openai.com/v1') },
  gemini: { key: env.GEMINI_API_KEY || '', model: env.GEMINI_MODEL || '', base: trimSlash(env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta') },
  ollama: { model: env.OLLAMA_MODEL || 'llama3.1:8b', base: trimSlash(env.OLLAMA_URL || 'http://ollama:11434') },
};

function label() {
  const c = config;
  switch (c.scorer) {
    case 'anthropic': return `anthropic ${c.anthropic.model}`;
    case 'openai': return `openai-compatible ${c.openai.model || '(OPENAI_MODEL not set!)'} @ ${c.openai.base}`;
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
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`${name} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

const providers = {
  async anthropic(text) {
    const { key, model } = config.anthropic;
    const j = await post('Anthropic API', 'https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 100, messages: [{ role: 'user', content: text }] }, 30000);
    return (j.content || []).map(c => c.text || '').join('');
  },
  async openai(text) {
    const { key, model, base } = config.openai;
    if (!model) throw new Error('Set OPENAI_MODEL in .env');
    const headers = key ? { authorization: 'Bearer ' + key } : {};
    if (/openrouter\.ai/.test(base)) Object.assign(headers, { 'HTTP-Referer': 'https://github.com/jrl1644/guessthegift', 'X-Title': 'Guess the Gift' });
    const j = await post('OpenAI-compatible API', base + '/chat/completions', headers, { model, messages: [{ role: 'user', content: text }] }, 60000);
    const content = j.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : (content || []).map(c => c.text || '').join('');
  },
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

/** Ask the configured model. Returns { rank: 1..MAXR, valid: boolean }. */
async function rate(gift, word) {
  const ask = providers[config.scorer];
  if (!ask) throw new Error(`Unknown SCORER "${config.scorer}". Use anthropic, openai, gemini or ollama.`);
  const res = parseJSON(await ask(prompt(gift, word)));
  const exact = word === gift.toLowerCase();
  return {
    rank: exact ? 1 : Math.min(MAXR, Math.max(1, parseInt(res.rank, 10) || MAXR)),
    valid: exact || res.valid !== false,
  };
}

module.exports = { MAXR, rate, label, config };
