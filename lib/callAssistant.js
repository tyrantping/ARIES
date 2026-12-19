'use strict';
/**
 * lib/callAssistant.js — ARIES MD 1.0.18 CALLS (prototype, owner only).
 *
 * A WhatsApp voice- and video-call assistant built on the optional `baileys-voip`
 * package (ESM-only, loaded with a dynamic import, never required at boot).
 *
 * Rules that are not negotiable here:
 *   - OFF by default. Only numbers the owner put on the allowlist with
 *     .callallow are ever answered.
 *   - Everyone else is left completely alone: the call is NOT rejected and
 *     NOT answered, it just keeps ringing on the owner's phone like normal.
 *     Group calls and a second call while one is running are also left
 *     ringing. 1:1 VIDEO calls are answered with a pre-encoded ALMEER
 *     logo track instead of a camera (baileys-voip VideoPlayer, H.264
 *     Constrained Baseline passthrough — no ffmpeg needed on the host).
 *   - It waits a configurable delay first (default 3 seconds, 0-30). If
 *     the owner answers or declines on their own phone in that window,
 *     the manager's endedElsewhere/missed events (and its ringing map)
 *     cancel the bot — it never steals a call the owner took. Outgoing
 *     calls are never touched at all: this file only listens for incoming
 *     offers and never places, rejects or joins a call the owner made.
 *   - No Groq key  -> voicemail: greeting, tone, record up to 60s, send the
 *     owner the recording as a WAV.
 *   - Groq key set -> AI receptionist: greeting, then listen / transcribe
 *     (Groq Whisper) / answer (Groq LLM) / speak (Google TTS) for a few
 *     turns, then send the owner the transcript and a summary. If the AI
 *     pipeline breaks mid-call it falls back to recording a voicemail
 *     instead of leaving the caller talking to silence.
 *   - The API key is never logged, never echoed, never put in the database
 *     or a reply. Only "••••" + its last 4 characters are ever shown. It
 *     lives in data/private/groq.json (gitignored, mode 600 best effort) or
 *     in the GROQ_API_KEY environment variable, which wins.
 *   - Call debug events are recorded by TYPE ONLY. Their payloads can carry
 *     ICE passwords and other media secrets, so payloads are never stored
 *     or printed.
 *   - Fail soft everywhere: a missing optional package, a native module
 *     that would not install on the panel, or a dead UDP path must never
 *     crash the bot or stop normal commands. .calldiag says what happened.
 *
 * Audio everywhere in this file is s16le, mono, 16 kHz PCM — what
 * baileys-voip plays (StreamType.Raw) and what its receiver hands back.
 * The spoken clips in assets/calls/ are pre-rendered in that format, so no
 * ffmpeg is needed for calls.
 */

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { Readable } = require('stream');
const { resolveEffectiveOwnerJid } = require('../auth/owner');

const SAMPLE_RATE = 16000;
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000; // 32
const ASSETS_DIR = path.join(__dirname, '..', 'assets', 'calls');
const ASSET_NAMES = ['greeting.pcm', 'greeting-ai.pcm', 'filler.pcm', 'goodbye.pcm', 'tone.pcm'];
const LOUD_RMS = 0.01; // same speech threshold baileys-voip's SpeakingMap uses
const MAX_TURNS = 8;
const MAX_CALL_MS = 5 * 60 * 1000;
const DEFAULT_ANSWER_DELAY_SECONDS = 3;
const MAX_ANSWER_DELAY_SECONDS = 30;
// Pre-encoded at build time: 360x640 portrait, 10 fps, H.264 Constrained
// Baseline Annex-B, an IDR (with SPS/PPS) every second, looped in code.
const VIDEO = { width: 360, height: 640, fps: 10, file: 'almeer-logo.h264' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Timeout arm of a race: never keep the process alive on its own. */
const sleepUnref = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

/* ------------------------------------------------------------------ diag */

const diag = {
  attached: false,
  attachError: null,
  voipLoaded: null, // null = not tried yet, true/false after a real attempt
  voipError: null,
  managerError: null,
  busy: false,
  callsAnswered: 0,
  callsLeftRinging: 0,
  lastCall: null, // { at, caller, mode, result }
  events: [], // { at, type } — types only, never payloads
};

/** Record an event TYPE only. Anything that is not a short safe word dies. */
function recordEvent(type) {
  const t = String(type || 'unknown').replace(/[^A-Za-z0-9_:\-. ]/g, '').slice(0, 60) || 'unknown';
  diag.events.push({ at: new Date().toISOString(), type: t });
  if (diag.events.length > 40) diag.events.splice(0, diag.events.length - 40);
  return t;
}

function errorText(err) {
  if (!err) return 'unknown error';
  const bits = [err.message || String(err)];
  if (err.code) bits.push(`code ${err.code}`);
  return bits.join(' · ').slice(0, 300);
}

/* ------------------------------------------------------------- key store */

function privateDir() {
  return process.env.ARIES_PRIVATE_DIR || path.join(__dirname, '..', 'data', 'private');
}
function keyFile() {
  return path.join(privateDir(), 'groq.json');
}

function maskKey(key) {
  const k = String(key || '');
  return k.length >= 4 ? `••••${k.slice(-4)}` : '••••';
}

/** Loose shape check only: one token, long enough, key-like characters. */
function looksLikeKey(token) {
  const k = String(token || '');
  return k.length >= 20 && k.length <= 300 && !/\s/.test(k) && /^[A-Za-z0-9_\-.]+$/.test(k);
}

/** { key, source: 'env'|'saved' } or null. The env var always wins. */
function getKeyInfo() {
  const env = String(process.env.GROQ_API_KEY || '').trim();
  if (env) return { key: env, source: 'env', validated: null, validatedAt: null, models: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(keyFile(), 'utf8'));
    const key = String((parsed && parsed.key) || '').trim();
    if (key) {
      return {
        key, source: 'saved',
        validated: parsed.validated === true ? true : null,
        validatedAt: parsed.validatedAt || null,
        models: (parsed.models && typeof parsed.models === 'object') ? parsed.models : null,
      };
    }
  } catch { /* no saved key, or an unreadable file — either way, no key */ }
  return null;
}

function saveKey(key, validation) {
  const dir = privateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = keyFile();
  fs.writeFileSync(file, JSON.stringify({
    key: String(key), savedAt: new Date().toISOString(),
    validated: !!(validation && validation.ok),
    validatedAt: (validation && validation.checkedAt) || null,
    models: (validation && validation.models) || null,
  }, null, 2),
    { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* best effort — some panels ignore modes */ }
  try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  return true;
}

function removeSavedKey() {
  try { fs.unlinkSync(keyFile()); return true; } catch { return false; }
}

/** Never let a provider error body carry the key back into a log or reply. */
function scrub(text, key) {
  let s = String(text || '');
  if (key) s = s.split(String(key)).join('[REDACTED]');
  return s.replace(/gsk_[A-Za-z0-9_\-]+/g, '[REDACTED]').slice(0, 300);
}

/* ------------------------------------------------- toggle + allowlist db */

function isEnabled(db) {
  try { return !!(db && db.getToggle('callAssistant', false)); } catch { return false; }
}
function setEnabled(db, on) {
  return db.setToggle('callAssistant', !!on);
}

/** Seconds the phone rings before the bot may answer. Default 3, 0-30. */
function getAnswerDelay(db) {
  try {
    const v = Number(db && db.getValue('callAnswerDelaySeconds', DEFAULT_ANSWER_DELAY_SECONDS));
    if (!Number.isFinite(v)) return DEFAULT_ANSWER_DELAY_SECONDS;
    return Math.min(MAX_ANSWER_DELAY_SECONDS, Math.max(0, v));
  } catch { return DEFAULT_ANSWER_DELAY_SECONDS; }
}
function setAnswerDelay(db, seconds) {
  const v = Number(seconds);
  if (!Number.isFinite(v) || v < 0 || v > MAX_ANSWER_DELAY_SECONDS) return null;
  db.setValue('callAnswerDelaySeconds', v);
  return v;
}

/**
 * "+254 7XX-XXX-XXX" / "002547..." -> "2547..." digits, or null.
 * A local number starting with 0 is refused: without a country code it
 * could never match the number WhatsApp shows for a caller.
 */
function normaliseNumber(input) {
  let d = String(input || '').replace(/[^0-9]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length < 7 || d.length > 15 || d.startsWith('0')) return null;
  return d;
}

function getAllowlist(db) {
  try {
    const v = db && db.getValue('callAllowlist', []);
    return Array.isArray(v) ? v.map(String).filter((d) => /^[0-9]{7,15}$/.test(d)) : [];
  } catch { return []; }
}
function addAllowed(db, digits) {
  const list = getAllowlist(db);
  if (!list.includes(digits)) list.push(digits);
  db.setValue('callAllowlist', list);
  return list;
}
function removeAllowed(db, digits) {
  const list = getAllowlist(db).filter((d) => d !== digits);
  db.setValue('callAllowlist', list);
  return list;
}

function maskDigits(d) {
  const s = String(d || '');
  return s.length > 6 ? `${s.slice(0, 4)}•••${s.slice(-3)}` : s;
}

/* ------------------------------------------------------------ audio bits */

/** Raw s16le mono PCM -> a real WAV file (44-byte RIFF header). */
function pcmToWav(pcm, sampleRate) {
  const rate = sampleRate || SAMPLE_RATE;
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function pcmSeconds(pcm) {
  return Math.round(((pcm && pcm.length) || 0) / (SAMPLE_RATE * 2));
}

/** RMS level of an s16le chunk, 0..1. */
function rmsLevel(chunk) {
  if (!chunk || chunk.length < 2) return 0;
  const n = Math.floor(chunk.length / 2);
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const v = chunk.readInt16LE(i * 2) / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

/**
 * Float samples (-1..1) at fromRate -> s16le PCM at 16 kHz, linear
 * interpolation. Google TTS MP3s decode at 24 kHz; calls need 16 kHz.
 */
function floatToPcm16(samples, fromRate, toRate) {
  const from = fromRate || 24000;
  const to = toRate || SAMPLE_RATE;
  const src = samples || [];
  if (!src.length) return Buffer.alloc(0);
  const outLen = Math.max(1, Math.round((src.length * to) / from));
  const out = Buffer.alloc(outLen * 2);
  for (let i = 0; i < outLen; i += 1) {
    const pos = (i * from) / to;
    const i0 = Math.min(src.length - 1, Math.floor(pos));
    const i1 = Math.min(src.length - 1, i0 + 1);
    const frac = pos - Math.floor(pos);
    let v = src[i0] * (1 - frac) + src[i1] * frac;
    v = Math.max(-1, Math.min(1, v));
    out.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return out;
}

/** Strip what a speech engine should never read out loud. */
function cleanForSpeech(text) {
  return String(text || '')
    .replace(/\[END\]/gi, ' ')
    .replace(/[*_#`~>|]/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split text into Google-TTS-sized pieces on sentence, then word, edges. */
function chunkText(text, max) {
  const limit = max || 180;
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const pieces = [];
  let current = '';
  const push = () => { if (current.trim()) pieces.push(current.trim()); current = ''; };
  for (const sentence of clean.split(/(?<=[.!?])\s+/)) {
    let rest = sentence;
    while (rest.length > limit) {
      let cut = rest.lastIndexOf(' ', limit);
      if (cut <= 0) cut = limit;
      const head = rest.slice(0, cut).trim();
      if (current && (current.length + 1 + head.length) > limit) push();
      if (head) { current = current ? `${current} ${head}` : head; push(); }
      rest = rest.slice(cut).trim();
    }
    if (!rest) continue;
    if (current && (current.length + 1 + rest.length) > limit) push();
    current = current ? `${current} ${rest}` : rest;
  }
  push();
  return pieces.filter(Boolean);
}

const SWAHILI_WORDS = new Set(('habari yako jambo asante sana karibu tafadhali samahani ndio hapana '
  + 'nataka ninataka naomba unaweza anaweza yuko wapi lini nini gani kwanini kwa sababu mimi wewe '
  + 'yeye sisi jina langu nambari simu piga nitapiga mpigie mwambie ujumbe acha niacha kesho leo jana '
  + 'sasa hivi baadaye vizuri sawa pole haraka muhimu kazi pesa bei shilingi nairobi kenya kwaheri '
  + 'tutaonana usiku mwema asubuhi jioni ndugu rafiki mama baba dada kaka').split(' '));

/** Cheap, honest Swahili sniff: two known words, or one very telling one. */
function detectSwahili(text) {
  const words = String(text || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  let hits = 0;
  for (const w of words) if (SWAHILI_WORDS.has(w)) hits += 1;
  return hits >= 2 || (hits === 1 && words.length <= 4);
}

const assetCache = {};
function asset(name) {
  if (!assetCache[name]) assetCache[name] = fs.readFileSync(path.join(ASSETS_DIR, name));
  return assetCache[name];
}

/* -------------------------------------------------------- optional deps */

// Test seams. Production never sets these; tests inject a fake voip module
// and fake network calls so the whole call flow runs with no socket.
const hooks = { voip: undefined, transcribe: null, chat: null, tts: null, fetch: null, validateKey: null };
let voipPromise = null;

async function loadVoip() {
  if (hooks.voip !== undefined) {
    diag.voipLoaded = !!hooks.voip;
    diag.voipError = hooks.voip ? null : 'injected missing (test)';
    return hooks.voip;
  }
  if (!voipPromise) {
    voipPromise = import('baileys-voip')
      .then((mod) => { diag.voipLoaded = true; diag.voipError = null; return mod; })
      .catch((err) => {
        diag.voipLoaded = false;
        diag.voipError = errorText(err);
        voipPromise = null; // a later .calldiag may retry after an install
        return null;
      });
  }
  return voipPromise;
}

let decoderModule = null;
async function decodeMp3ToPcm(mp3) {
  if (!decoderModule) decoderModule = await import('mpg123-decoder');
  const decoder = new decoderModule.MPEGDecoder();
  try {
    await decoder.ready;
    const out = decoder.decode(new Uint8Array(mp3));
    const channels = (out && out.channelData) || [];
    if (!channels.length || !channels[0].length) throw new Error('TTS audio decoded to nothing');
    let mono = channels[0];
    if (channels.length > 1) {
      mono = new Float32Array(channels[0].length);
      for (let i = 0; i < mono.length; i += 1) {
        let v = 0;
        for (const ch of channels) v += ch[i] || 0;
        mono[i] = v / channels.length;
      }
    }
    return floatToPcm16(mono, out.sampleRate || 24000, SAMPLE_RATE);
  } finally {
    try { decoder.free(); } catch { /* nothing to free */ }
  }
}

function resolvable(name) {
  try { return require.resolve(name); } catch { return null; }
}
function installedVersion(name) {
  try { return require(`${name}/package.json`).version || null; } catch { /* exports map may hide it */ }
  try {
    const file = path.join(__dirname, '..', 'node_modules', ...name.split('/'), 'package.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')).version || null;
  } catch { return null; }
}
function onPath(cmd) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    try { fs.accessSync(path.join(dir, cmd), fs.constants.X_OK); return path.join(dir, cmd); } catch { /* next */ }
  }
  return null;
}

/* ------------------------------------------------------------- network */

async function fetchWithTimeout(url, opts, ms) {
  const doFetch = hooks.fetch || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('no global fetch — Node 20 or newer is needed');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms || 20000);
  try {
    return await doFetch(url, { ...(opts || {}), signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error(`request timed out after ${Math.round((ms || 20000) / 1000)}s`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}


/* ------------------------------------------------------- key validation */

let validationCache = null; // { fingerprint, at, result } — memory only

function wrongServiceHint(key) {
  const k = String(key || '');
  if (/^xai-/i.test(k)) return 'That starts with xai- — that is an xAI / Grok key, not Groq. Grok and Groq are different companies.';
  if (/^sk-/i.test(k)) return 'That starts with sk- — that looks like an OpenAI-style key, not Groq.';
  if (/^AIza/.test(k)) return 'That looks like a Google API key, not Groq.';
  return 'Groq keys start with gsk_. This one does not, so it is probably from a different service (Grok/xAI is not Groq).';
}

/* ------------------------------------------------------ model discovery
 *
 * NEVER hardcode one Groq model again. Live lesson, 19 Dec 2026: the key
 * was correct and Whisper heard the caller, then chat died with HTTP 404
 * because llama-3.3-70b-versatile had been shut down for free/developer
 * accounts (16 Aug 2026; enterprise only now). Groq's catalogue moves
 * fast, so the account's OWN /models list is the only source of truth.
 * The names below are a preference ORDER only (Dec 2026 production first:
 * openai/gpt-oss-20b ~1000 t/s, gpt-oss-120b, then qwen/qwen3.8-27b
 * preview) — a model is only ever used if this key's list contains it,
 * unknown future chat models still rank, and the old enterprise Llamas
 * sit at the very bottom in case a list carries them without access.
 */

const CHAT_PREFERENCES = [
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'qwen/qwen3.6-27b',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'moonshotai/kimi-k2-instruct',
  'llama-3.3-70b-versatile', // enterprise only since Aug 2026 — last resort
  'llama-3.1-8b-instant',
  'allam-2-7b',
];
const STT_PREFERENCES = ['whisper-large-v3-turbo', 'whisper-large-v3'];
// Not a receptionist brain: ears, voices, guards, embeddings, rerankers.
const NOT_CHAT = /whisper|orpheus|playai|\btts\b|text-to-speech|guard|safeguard|embed|rerank|moderation|distil|compound/i;

function rankChatModels(ids, exclude) {
  const skip = new Set(exclude || []);
  const unique = [...new Set((ids || []).map(String).filter(Boolean))]
    .filter((id) => !skip.has(id) && !NOT_CHAT.test(id));
  const score = (id) => {
    const exact = CHAT_PREFERENCES.indexOf(id);
    if (exact !== -1) return exact * 10;
    // Unknown future models still get a sane place, fast/instruct first.
    let s = 500;
    if (/gpt-oss/i.test(id)) s -= 120;
    if (/qwen/i.test(id)) s -= 100;
    if (/instruct/i.test(id)) s -= 60;
    if (/llama|kimi|minimax|muse|deepseek|mistral|gemma/i.test(id)) s -= 40;
    if (/vision|scout|maverick/i.test(id)) s += 30;
    if (/preview|beta/i.test(id)) s += 20;
    const size = /(\d+(?:\.\d+)?)b\b/i.exec(id);
    if (size) s += Math.min(60, Number(size[1]) / 2); // smaller = faster on a call
    return s;
  };
  // An explicit host override goes first, but ONLY if this key can see it.
  const override = String(process.env.GROQ_MODEL || '').trim();
  return unique.sort((a, b) => {
    if (override && (a === override || b === override)) return a === override ? -1 : 1;
    return score(a) - score(b) || a.localeCompare(b);
  });
}

function rankSttModels(ids, exclude) {
  const skip = new Set(exclude || []);
  const unique = [...new Set((ids || []).map(String).filter(Boolean))]
    .filter((id) => !skip.has(id) && /whisper/i.test(id));
  const override = String(process.env.GROQ_WHISPER_MODEL || '').trim();
  return unique.sort((a, b) => {
    if (override && (a === override || b === override)) return a === override ? -1 : 1;
    const rank = (id) => {
      const i = STT_PREFERENCES.indexOf(id);
      return i === -1 ? 50 : i;
    };
    return rank(a) - rank(b) || a.localeCompare(b);
  });
}

/** { chat, stt, chatFallbacks, sttFallbacks, available, discoveredAt } */
function chooseModels(ids, exclude) {
  const chat = rankChatModels(ids, exclude && exclude.chat);
  const stt = rankSttModels(ids, exclude && exclude.stt);
  return {
    chat: chat[0] || null,
    stt: stt[0] || null,
    chatFallbacks: chat.slice(1, 5),
    sttFallbacks: stt.slice(1, 3),
    available: [...new Set((ids || []).map(String).filter(Boolean))].length,
    discoveredAt: new Date().toISOString(),
  };
}

let modelCache = null; // { fingerprint, at, ids, models } — memory only

function rememberModels(key, ids, models) {
  modelCache = {
    fingerprint: crypto.createHash('sha256').update(String(key)).digest('hex'),
    at: Date.now(), ids: ids || [], models,
  };
  return models;
}

/**
 * The models THIS key may use, from Groq itself. Cached 30 minutes;
 * force=true re-lists (a mid-call 404). On a network failure the last
 * known choice (memory, then the one saved with the key) is returned
 * rather than a guessed name; null only when we truly know nothing.
 */
async function discoverGroqModels(key, opts) {
  const k = String(key || '').trim();
  const o = opts || {};
  const fingerprint = crypto.createHash('sha256').update(k).digest('hex');
  if (!o.force && modelCache && modelCache.fingerprint === fingerprint
      && Date.now() - modelCache.at < 30 * 60 * 1000 && !o.exclude) {
    return modelCache.models;
  }
  try {
    const res = await fetchWithTimeout('https://api.groq.com/openai/v1/models', {
      method: 'GET', headers: { Authorization: `Bearer ${k}` },
    }, 12000);
    const body = await res.text();
    if (res.status !== 200) throw new Error(`Groq models HTTP ${res.status}`);
    const parsed = JSON.parse(body);
    const ids = (parsed.data || []).map((m) => String((m && m.id) || '')).filter(Boolean);
    if (!ids.length) throw new Error('Groq returned an empty model list');
    return rememberModels(k, ids, chooseModels(ids, o.exclude));
  } catch (err) {
    if (modelCache && modelCache.fingerprint === fingerprint) {
      // Re-rank the last real list, minus anything that just 404ed.
      return o.exclude ? chooseModels(modelCache.ids, o.exclude) : modelCache.models;
    }
    const saved = getKeyInfo();
    if (saved && saved.key === k && saved.models && (saved.models.chat || saved.models.stt)) {
      if (!o.exclude) return saved.models;
      const pool = [saved.models.chat, ...(saved.models.chatFallbacks || []),
        saved.models.stt, ...(saved.models.sttFallbacks || [])].filter(Boolean);
      return chooseModels(pool, o.exclude);
    }
    if (o.required) throw err;
    return null;
  }
}

function isModelMissing(status, body) {
  return status === 404 || /model_not_found|does not exist or you do not have access/i.test(String(body || ''));
}

/** Reasoning models spend max tokens thinking — low effort, real budget. */
function chatRequestBody(model, messages, opts) {
  const want = (opts && opts.maxTokens) || 180;
  const body = {
    model,
    messages,
    temperature: (opts && opts.temperature) ?? 0.6,
  };
  if (/gpt-oss|qwen3/i.test(String(model))) {
    // Groq docs: gpt-oss-20b/120b and qwen3.8 accept reasoning_effort
    // low|medium|high, and reasoning comes out of max_completion_tokens —
    // a 180-token budget can end with finish_reason=length and NO answer.
    body.reasoning_effort = 'low';
    body.max_completion_tokens = Math.max(800, want * 4);
  } else {
    body.max_completion_tokens = want;
  }
  return body;
}

/**
 * Ask Groq itself whether this key is real: GET /openai/v1/models.
 * A key that is not gsk_ is refused WITHOUT sending it anywhere — we never
 * hand another service's key to Groq. Returns
 * { ok, status: validated|invalid|wrong-service|unreachable, message, ... }.
 * The key is never in the result, a log, or an error.
 */
async function validateGroqKey(key) {
  const k = String(key || '').trim();
  const checkedAt = new Date().toISOString();
  if (hooks.validateKey) return hooks.validateKey(k);
  if (!k.startsWith('gsk_')) {
    return { ok: false, status: 'wrong-service', checkedAt, message: wrongServiceHint(k) };
  }
  const fingerprint = crypto.createHash('sha256').update(k).digest('hex');
  if (validationCache && validationCache.fingerprint === fingerprint
      && Date.now() - validationCache.at < 5 * 60 * 1000) {
    return validationCache.result;
  }
  let result;
  try {
    const res = await fetchWithTimeout('https://api.groq.com/openai/v1/models', {
      method: 'GET', headers: { Authorization: `Bearer ${k}` },
    }, 12000);
    const body = await res.text();
    if (res.status === 200) {
      let ids = [];
      try {
        const parsed = JSON.parse(body);
        ids = (parsed.data || []).map((m) => String(m.id || '')).filter(Boolean);
      } catch { /* a 200 is still a 200 */ }
      result = {
        ok: true, status: 'validated', checkedAt, httpStatus: 200,
        modelCount: ids.length,
        hasWhisper: ids.some((id) => /whisper/i.test(id)),
        // Discovery, not a hardcoded name: what THIS key can really use.
        models: ids.length ? rememberModels(k, ids, chooseModels(ids)) : null,
        message: 'Groq accepted this key.',
      };
    } else if (res.status === 401 || res.status === 403) {
      result = {
        ok: false, status: 'invalid', checkedAt, httpStatus: res.status,
        message: `Groq refused this key (HTTP ${res.status}, invalid API key). It may be revoked, copied incompletely, or from a different account/service. Make a fresh one at console.groq.com — it will start with gsk_.`,
      };
    } else if (res.status === 429) {
      result = {
        ok: true, status: 'validated', checkedAt, httpStatus: 429,
        message: 'Groq accepted the key but is rate-limiting right now (HTTP 429).',
      };
    } else {
      result = {
        ok: false, status: 'unreachable', checkedAt, httpStatus: res.status,
        message: `Groq answered HTTP ${res.status}, so the key could not be checked. Try again in a minute.`,
      };
    }
  } catch (err) {
    result = {
      ok: false, status: 'unreachable', checkedAt,
      message: `Groq could not be reached to check the key (${scrub(errorText(err), k)}). Try again.`,
    };
  }
  if (result.status !== 'unreachable') validationCache = { fingerprint, at: Date.now(), result };
  return result;
}

/**
 * The key a call may actually use, with its validation. A key saved as
 * validated is trusted without a network round trip; an old/unknown key
 * (for example the wrong-service key saved before 1.0.17) is checked
 * before the call, so the caller gets clean voicemail, not a broken AI.
 */
async function usableKey() {
  const info = getKeyInfo();
  if (!info) return { info: null, validation: null, models: null };
  if (hooks.validateKey) {
    const validation = await validateGroqKey(info.key);
    return { info, validation, models: (validation && validation.models) || info.models || null };
  }
  // Call start: ask Groq for this key's model list (cached 30 min, and
  // validation cached 5 min). A key saved as validated is not re-proven
  // from scratch, but its models are NEVER assumed from last month.
  const validation = await validateGroqKey(info.key);
  let models = (validation && validation.models) || null;
  if (!models && validation && validation.ok) models = await discoverGroqModels(info.key);
  if (!models) models = info.models || null; // unreachable: last real choice
  return { info, validation, models };
}

async function transcribeGroq(key, pcm) {
  if (hooks.transcribe) return hooks.transcribe(pcm);
  let models = await discoverGroqModels(key);
  let model = models && models.stt;
  if (!model) throw new Error('Groq lists no Whisper model for this key, so the caller cannot be transcribed');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const form = new FormData();
    form.append('file', new Blob([pcmToWav(pcm)], { type: 'audio/wav' }), 'call.wav');
    form.append('model', model);
    form.append('response_format', 'json');
    form.append('temperature', '0');
    const res = await fetchWithTimeout('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    }, 30000);
    const body = await res.text();
    if (!res.ok) {
      if (attempt === 0 && isModelMissing(res.status, body)) {
        // The model vanished between listing and use: re-list, next one.
        recordEvent('stt-model-404-retry');
        models = await discoverGroqModels(key, { force: true, exclude: { stt: [model] } });
        if (models && models.stt && models.stt !== model) { model = models.stt; continue; }
      }
      throw new Error(`Groq transcription HTTP ${res.status} (model ${model}): ${scrub(body, key)}`);
    }
    let parsed = {};
    try { parsed = JSON.parse(body); } catch { /* handled below */ }
    return String(parsed.text || '').trim();
  }
  throw new Error('Groq transcription failed after a model retry');
}

async function chatGroq(key, messages, opts) {
  if (hooks.chat) return hooks.chat(messages, opts || {});
  let models = await discoverGroqModels(key);
  let model = models && models.chat;
  if (!model) {
    throw new Error('Groq lists no chat model for this key (the old Llama models left the free plan in August 2026) — check .calldiag');
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetchWithTimeout('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(chatRequestBody(model, messages, opts || {})),
    }, 30000);
    const body = await res.text();
    if (!res.ok) {
      if (attempt === 0 && isModelMissing(res.status, body)) {
        // Listed but not actually accessible (enterprise Llamas did this),
        // or withdrawn mid-call: re-list without it and use the next one.
        recordEvent('chat-model-404-retry');
        models = await discoverGroqModels(key, { force: true, exclude: { chat: [model] } });
        if (models && models.chat && models.chat !== model) { model = models.chat; continue; }
      }
      throw new Error(`Groq chat HTTP ${res.status} (model ${model}): ${scrub(body, key)}`);
    }
    let parsed = {};
    try { parsed = JSON.parse(body); } catch { /* handled below */ }
    const choice = parsed.choices && parsed.choices[0];
    const text = choice && choice.message
      ? String(choice.message.content || '').replace(/<think>[\s\S]*?<\/think>/gi, ' ').trim() : '';
    if (!text) {
      throw new Error(`Groq chat (${model}) returned no text${choice && choice.finish_reason ? `, finish_reason=${choice.finish_reason}` : ''}`);
    }
    return text;
  }
  throw new Error('Groq chat failed after a model retry');
}

/** Text -> spoken 16 kHz PCM through Google Translate TTS. No key needed. */
async function ttsPcm(text, lang) {
  if (hooks.tts) return hooks.tts(text, lang);
  const pieces = chunkText(cleanForSpeech(text), 180);
  if (!pieces.length) return Buffer.alloc(0);
  const out = [];
  for (const piece of pieces) {
    const url = 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob'
      + `&tl=${encodeURIComponent(lang || 'en')}&q=${encodeURIComponent(piece)}`;
    const res = await fetchWithTimeout(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
        Referer: 'https://translate.google.com/',
      },
    }, 15000);
    if (!res.ok) throw new Error(`Google TTS HTTP ${res.status}`);
    const mp3 = Buffer.from(await res.arrayBuffer());
    if (!mp3.length) throw new Error('Google TTS returned no audio');
    out.push(await decodeMp3ToPcm(mp3));
  }
  return Buffer.concat(out);
}

const RECEPTIONIST_PROMPT = [
  'You are ALMEER\'s AI phone assistant, answering a WhatsApp voice call for him.',
  'ALMEER is not around right now. You are NOT ALMEER and must never claim to be him,',
  'never pretend to be human, and never invent facts about ALMEER, his schedule,',
  'his prices, or his whereabouts. If you do not know, say so and offer to take a message.',
  'Your job: find out who is calling and what they need, take a clear message, and',
  'reassure them ALMEER will get it. Ask for their name if you do not have it yet.',
  'This is spoken aloud, so keep every reply to 1 or 2 short sentences, plain words,',
  'no lists, no markdown, no emojis, no links, no phone numbers read digit by digit.',
  'Reply in the language the caller is using: English or Swahili.',
  'When the caller is done, says goodbye, or you have the full message and there is',
  'nothing more to ask, say a short goodbye and append the exact token [END] at the',
  'very end of your reply. Never say the token out loud in words.',
].join(' ');

/* ---------------------------------------------------------- call session */

function ownerJidFor(sock, config, db) {
  try {
    const j = resolveEffectiveOwnerJid(config || {}, db);
    if (j) return j;
  } catch { /* fall through to the live socket */ }
  const me = sock && sock.user && sock.user.id;
  if (me && String(me).endsWith('@s.whatsapp.net')) {
    const [user, server] = String(me).split('@');
    return `${user.split(':')[0]}@${server}`;
  }
  return null;
}

function jidDigits(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

/**
 * The caller's real phone digits, or null. WhatsApp may ring us with a LID
 * instead of a number; callerPn is the number when WhatsApp shared it, and
 * Baileys' LID mapping is the second chance. A LID's own digits are NEVER
 * treated as a phone number — that could answer the wrong person.
 */
async function resolveCallerDigits(offer, sock) {
  const phoneJids = [offer && offer.callerPn, offer && offer.caller, offer && offer.from]
    .filter((j) => j && String(j).endsWith('@s.whatsapp.net'));
  for (const jid of phoneJids) {
    const d = jidDigits(jid);
    if (d.length >= 7) return d;
  }
  const lid = [offer && offer.caller, offer && offer.from]
    .find((j) => j && String(j).endsWith('@lid'));
  const mapping = sock && sock.signalRepository && sock.signalRepository.lidMapping;
  if (lid && mapping && typeof mapping.getPNForLID === 'function') {
    try {
      const pn = await Promise.race([
        mapping.getPNForLID(String(lid)),
        sleepUnref(3000).then(() => null),
      ]);
      const d = jidDigits(pn);
      if (d.length >= 7) return d;
    } catch { /* unresolved stays unresolved */ }
  }
  return null;
}

const DEFAULT_TIMINGS = {
  activeMs: 30000,
  voicemailMaxMs: 60000,
  voicemailSilenceMs: 4000,
  voicemailWaitMs: 15000,
  utteranceMaxMs: 45000,
  utteranceSilenceMs: 1500, // the 300ms speaking hangover + ~1.2s of real quiet
  utteranceWaitMs: 18000,
  pollMs: 100,
  playbackSlackMs: 6000,
  maxCallMs: MAX_CALL_MS,
};


/* --------------------------------------------------------- ALMEER logo */

/** Can this voip build + this install really send the logo track? */
function canSendLogo(voip) {
  try {
    return !!(voip && typeof voip.createVideoPlayer === 'function'
      && typeof voip.createVideoResource === 'function'
      && fs.statSync(path.join(ASSETS_DIR, VIDEO.file)).size > 10000);
  } catch { return false; }
}

/** The pre-encoded logo, looped forever until the stream is destroyed. */
function logoVideoStream() {
  const data = asset(VIDEO.file);
  let offset = 0;
  return new Readable({
    read(size) {
      const n = Math.min(size || 16384, 16384, data.length - offset);
      this.push(data.subarray(offset, offset + n));
      offset += n;
      if (offset >= data.length) offset = 0;
    },
  });
}

/**
 * Subscribe the ALMEER logo as our camera. H.264 passthrough, so the host
 * needs no ffmpeg and no libx264; an IDR arrives every second, which is
 * what a keyframe request would have asked for anyway. Never throws.
 */
function startLogoVideo(session) {
  if (session.videoPlayer) return true;
  const { voip, call } = session;
  if (!canSendLogo(voip) || !call) return false;
  try {
    const player = voip.createVideoPlayer();
    if (typeof player.on === 'function') {
      player.on('error', (err) => {
        session.videoError = errorText(err);
        recordEvent('video-player-error');
      });
    }
    call.subscribe(player);
    player.play(voip.createVideoResource(logoVideoStream(), {
      width: VIDEO.width, height: VIDEO.height, fps: VIDEO.fps,
      inputType: voip.VideoStreamType ? voip.VideoStreamType.H264 : 'h264',
    }));
    session.videoPlayer = player;
    recordEvent('video-logo-started');
    return true;
  } catch (err) {
    session.videoError = errorText(err);
    recordEvent('video-logo-failed');
    return false;
  }
}

function stopLogoVideo(session) {
  if (!session.videoPlayer) return;
  try { session.videoPlayer.stop(); } catch { /* the call is ending anyway */ }
  session.videoPlayer = null;
}

/** Play PCM into the call and wait for it to finish, the call to end, or time. */
function playPcm(session, pcm) {
  const { voip, call, player } = session;
  if (!pcm || !pcm.length || session.ended) return Promise.resolve(false);
  const expectedMs = pcm.length / BYTES_PER_MS;
  return new Promise((resolve) => {
    let done = false;
    const idleName = (voip.AudioPlayerStatus && voip.AudioPlayerStatus.Idle) || 'idle';
    const endedName = (voip.CallStatus && voip.CallStatus.Ended) || 'ended';
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { player.removeListener(idleName, onIdle); } catch { /* noop */ }
      try { call.removeListener(endedName, onEnded); } catch { /* noop */ }
      session.speaking = false;
      resolve(ok);
    };
    const onIdle = () => finish(true);
    const onEnded = () => finish(false);
    const timer = setTimeout(() => {
      recordEvent('playback-timeout');
      try { player.stop(); } catch { /* noop */ }
      finish(false);
    }, expectedMs + session.timings.playbackSlackMs);
    if (timer.unref) timer.unref();
    // Listeners BEFORE play(): a short clip can finish before we look.
    player.once(idleName, onIdle);
    call.once(endedName, onEnded);
    session.speaking = true;
    try {
      player.play(voip.createAudioResource(Readable.from([pcm]),
        { inputType: voip.StreamType ? voip.StreamType.Raw : 'raw' }));
    } catch (err) {
      recordEvent('playback-error');
      session.lastError = errorText(err);
      finish(false);
    }
  });
}

/**
 * Collect caller audio until they go quiet, hang up, or time runs out.
 * Wall-clock timers on purpose: baileys-voip's speaking "end" only fires
 * while silent frames keep arriving, so a dead UDP path (no frames at all)
 * would otherwise wait forever. Loudness uses the same RMS threshold.
 */
async function collectAudio(session, opts) {
  const t = session.timings;
  const collector = {
    chunks: [], bytes: 0, startedAt: Date.now(),
    firstLoudAt: null, lastLoudAt: null, frames: 0,
  };
  session.collector = collector;
  let reason = 'timeout';
  try {
    for (;;) {
      await sleep(t.pollMs);
      const now = Date.now();
      if (session.ended) { reason = 'call-ended'; break; }
      if (collector.lastLoudAt && now - collector.lastLoudAt >= opts.silenceMs) { reason = 'silence'; break; }
      if (!collector.lastLoudAt && now - collector.startedAt >= opts.waitMs) { reason = 'no-speech'; break; }
      if (now - collector.startedAt >= opts.maxMs) { reason = 'max-length'; break; }
    }
  } finally {
    if (session.collector === collector) session.collector = null;
  }
  return {
    pcm: Buffer.concat(collector.chunks),
    hadSpeech: !!collector.firstLoudAt,
    frames: collector.frames,
    reason,
  };
}

async function hangupQuietly(session) {
  stopLogoVideo(session);
  if (!session.call || session.ended) return;
  try {
    await Promise.race([Promise.resolve(session.call.hangup()), sleepUnref(5000)]);
  } catch { /* the call is over either way */ }
  session.ended = true;
}

async function notifyOwner(session, content) {
  const { sock, config, db, logger } = session.deps;
  const owner = ownerJidFor(sock, config, db);
  if (!owner) {
    if (logger) logger.warn('calls', 'No owner JID known — call report could not be sent.');
    return false;
  }
  try {
    await sock.sendMessage(owner, content);
    return true;
  } catch (err) {
    if (logger) logger.error('calls', `Call report send failed: ${errorText(err)}`);
    return false;
  }
}

function callHeader(session, title) {
  const when = new Date(session.startedAt).toLocaleString('en-GB', { timeZone: 'Africa/Nairobi' });
  const seconds = Math.round((Date.now() - session.startedAt) / 1000);
  return [
    `📞 *${title}*`,
    `From: +${session.callerDigits}${session.callerName ? ` (${session.callerName})` : ''}`,
    `When: ${when} (Nairobi)`,
    `Call length: ${seconds}s`,
    `Type: ${session.isVideo ? (session.videoMode === 'logo' ? 'video call — ALMEER logo shown, no camera' : 'video call — answered audio-only') : 'voice call'}`, 
  ].join('\n');
}

/**
 * Silent caller vs blocked media — from TOTAL frames, not one collector.
 * A caller who spoke to the AI, then said nothing after the voicemail
 * tone, is not a UDP failure and must never be reported as one.
 */
function audioVerdict(session, recorded) {
  const total = session.framesSeen || 0;
  const here = (recorded && recorded.frames) || 0;
  if (!session.receiverSubscribed) {
    return `No message: the audio receiver could not subscribe (${session.receiverError || 'unknown'}). That is a bot/library error, not the caller. Run .calldiag.`;
  }
  if (!total) {
    return `No message and NO audio frames in the whole ${session.isVideo ? 'video ' : ''}call, although the receiver was subscribed before ${session.isVideo ? 'the logo track' : 'playback'}. That points at call media (UDP/relay) or the caller sending no audio — not at recording. Run .calldiag.`;
  }
  if (!here) {
    return `No voicemail message, but the audio path WORKS: ${total} frames arrived earlier in this call (${session.loudFrames || 0} loud), then none during the recording window — the caller had stopped speaking or hung up. Not UDP.`;
  }
  return `No message: ${total} audio frames arrived (${here} while recording, ${session.loudFrames || 0} loud), but nothing loud enough to keep. The audio path works.`;
}

async function sendVoicemail(session, recorded, note) {
  const lines = [callHeader(session, 'ALMEER voicemail')];
  if (note) lines.push(note);
  if (recorded && recorded.hadSpeech && recorded.pcm.length) {
    lines.push(`Message: ${pcmSeconds(recorded.pcm)}s of audio, attached below.`);
    await notifyOwner(session, { text: lines.join('\n') });
    await notifyOwner(session, {
      audio: pcmToWav(recorded.pcm),
      mimetype: 'audio/wav',
      ptt: false,
      seconds: pcmSeconds(recorded.pcm),
    });
    return 'voicemail with audio';
  }
  lines.push(audioVerdict(session, recorded));
  await notifyOwner(session, { text: lines.join('\n') });
  return 'voicemail, silent';
}

async function runVoicemail(session, note) {
  const t = session.timings;
  await playPcm(session, asset('greeting.pcm'));
  await playPcm(session, asset('tone.pcm'));
  const recorded = session.ended
    ? { pcm: Buffer.alloc(0), hadSpeech: false, frames: 0, reason: 'call-ended' }
    : await collectAudio(session, {
      maxMs: t.voicemailMaxMs, silenceMs: t.voicemailSilenceMs, waitMs: t.voicemailWaitMs,
    });
  recordEvent(`voicemail-${recorded.reason}`);
  if (!session.ended) await playPcm(session, asset('goodbye.pcm'));
  await hangupQuietly(session);
  return sendVoicemail(session, recorded, note);
}

async function runReceptionist(session, keyInfo) {
  const t = session.timings;
  const key = keyInfo.key;
  const transcript = [];
  const messages = [{ role: 'system', content: RECEPTIONIST_PROMPT }];
  const deadline = Date.now() + t.maxCallMs;
  let failure = null;
  let modelSaidGoodbye = false;
  let emptyTurns = 0;

  await playPcm(session, asset('greeting-ai.pcm'));

  for (let turn = 0; turn < MAX_TURNS && !session.ended && Date.now() < deadline; turn += 1) {
    const heard = await collectAudio(session, {
      maxMs: t.utteranceMaxMs, silenceMs: t.utteranceSilenceMs, waitMs: t.utteranceWaitMs,
    });
    recordEvent(`utterance-${heard.reason}`);
    if (session.ended) break;
    if (!heard.hadSpeech || !heard.pcm.length) break; // quiet caller: say goodbye below

    let callerText;
    try {
      // Filler plays WHILE Whisper works, so the caller is not left in silence.
      const pending = transcribeGroq(key, heard.pcm);
      pending.catch(() => {}); // handled by the await below
      await playPcm(session, asset('filler.pcm'));
      callerText = await pending;
    } catch (err) {
      failure = `transcription failed: ${scrub(errorText(err), key)}`;
      break;
    }
    if (!callerText) {
      emptyTurns += 1;
      if (emptyTurns >= 2) break;
      continue;
    }
    transcript.push({ who: 'Caller', text: callerText });
    messages.push({ role: 'user', content: callerText });

    let reply;
    try {
      reply = await chatGroq(key, messages, {});
    } catch (err) {
      failure = `AI answer failed: ${scrub(errorText(err), key)}`;
      break;
    }
    modelSaidGoodbye = /\[END\]/i.test(reply);
    const spoken = cleanForSpeech(reply);
    messages.push({ role: 'assistant', content: reply });
    if (spoken) transcript.push({ who: 'ALMEER AI', text: spoken });

    if (spoken && !session.ended) {
      try {
        const lang = detectSwahili(callerText) || detectSwahili(spoken) ? 'sw' : 'en';
        await playPcm(session, await ttsPcm(spoken, lang));
      } catch (err) {
        failure = `speech failed: ${scrub(errorText(err), key)}`;
        break;
      }
    }
    if (modelSaidGoodbye) break;
  }

  // The AI broke before it ever held a conversation: do not waste the
  // caller. Fall back to the plain voicemail so a message still lands.
  if (failure && !transcript.some((l) => l.who === 'ALMEER AI') && !session.ended) {
    recordEvent('ai-fallback-voicemail');
    return runVoicemail(session,
      `⚠️ The AI receptionist could not run (${failure}), so this call was taken as a voicemail instead.`);
  }

  if (!session.ended && !modelSaidGoodbye) await playPcm(session, asset('goodbye.pcm'));
  await hangupQuietly(session);

  let summary = null;
  if (transcript.length) {
    try {
      summary = await chatGroq(key, [
        { role: 'system', content: 'Summarise this phone call for ALMEER in 2 or 3 short lines: who called, what they want, and anything he must do. Plain text, no markdown, never invent details.' },
        { role: 'user', content: transcript.map((l) => `${l.who}: ${l.text}`).join('\n') },
      ], { maxTokens: 160, temperature: 0.2 });
    } catch { summary = null; }
  }

  const lines = [callHeader(session, 'ALMEER AI call')];
  if (failure) lines.push(`⚠️ The AI stopped early: ${failure}`);
  if (!transcript.length) {
    lines.push(audioVerdict(session, null));
  } else {
    lines.push('', `*Summary:* ${summary ? cleanForSpeech(summary) : '(summary unavailable — transcript below is complete)'}`);
    lines.push('', '*Transcript:*');
    for (const line of transcript) lines.push(`${line.who}: ${line.text}`);
  }
  await notifyOwner(session, { text: lines.join('\n') });
  return transcript.length ? 'AI call with transcript' : 'AI call, nothing heard';
}

/** Answer one allowlisted call, start to finish. Never throws. */
async function runCall(offer, callerDigits, deps, prepared) {
  const { voip, logger } = deps;
  const session = {
    deps, voip, call: null, player: null, callerDigits,
    callerName: (offer && offer.name) || null,
    startedAt: Date.now(), ended: false, speaking: false,
    collector: null, framesSeen: 0, framesCollected: 0, loudFrames: 0,
    receiverSubscribed: false, receiverError: null, firstFrameAt: null,
    lastFrameAt: null, lastError: null,
    isVideo: !!(offer && offer.isVideo), videoMode: 'voice',
    videoPlayer: null, videoError: null,
    timings: { ...DEFAULT_TIMINGS, ...(deps.timings || {}) },
  };
  let result = 'unknown';
  try {
    // Preflight BEFORE accepting: a failed accept() consumes the offer in
    // baileys-voip, so we only ask for video when the logo can really be
    // sent. Otherwise a video call is still answered, audio-only.
    const logoPossible = session.isVideo && canSendLogo(voip);
    session.videoMode = session.isVideo ? (logoPossible ? 'logo' : 'audio-only') : 'voice';
    const call = logoPossible
      ? await offer.accept({ video: true, fps: VIDEO.fps })
      : await offer.accept();
    session.call = call;
    recordEvent('accepted');
    call.on('debug', (ev) => recordEvent(ev && ev.type ? ev.type : 'debug'));
    call.on('error', (err) => {
      recordEvent('call-error');
      session.lastError = errorText(err);
      if (logger) logger.warn('calls', `Call error: ${session.lastError}`);
    });
    const endedName = (voip.CallStatus && voip.CallStatus.Ended) || 'ended';
    call.once(endedName, () => { session.ended = true; stopLogoVideo(session); recordEvent('ended'); });

    // AUDIO RECEIVER FIRST, before the audio player and before the logo
    // video track — on voice AND video calls, always. (19 Dec live: a
    // video call was reported "NO audio frames" when transcription had
    // already heard the caller; that count was only the final voicemail
    // collector. Total frames are now counted from this moment, so the
    // report can tell silent caller from blocked media.)
    try {
      const pcmStream = call.receiver.subscribe();
      session.receiverSubscribed = true;
      recordEvent(session.isVideo ? 'audio-receiver-video' : 'audio-receiver-voice');
      pcmStream.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        session.framesSeen += 1;
        if (!session.firstFrameAt) session.firstFrameAt = Date.now();
        session.lastFrameAt = Date.now();
        const loud = rmsLevel(buf) >= LOUD_RMS;
        if (loud) session.loudFrames += 1;
        const c = session.collector;
        if (!c || session.speaking) return; // never record our own voice back
        c.chunks.push(buf);
        c.bytes += buf.length;
        c.frames += 1;
        session.framesCollected += 1;
        if (loud) {
          const now = Date.now();
          if (!c.firstLoudAt) c.firstLoudAt = now;
          c.lastLoudAt = now;
        }
      });
      if (typeof pcmStream.on === 'function') {
        pcmStream.on('error', (err) => {
          session.receiverError = errorText(err);
          recordEvent('receiver-error');
        });
      }
    } catch (err) {
      session.receiverError = errorText(err);
      recordEvent('receiver-subscribe-failed');
      if (logger) logger.warn('calls', `Audio receiver failed: ${session.receiverError}`);
    }

    session.player = voip.createAudioPlayer();
    if (typeof session.player.on === 'function') {
      session.player.on('error', (err) => { session.lastError = errorText(err); recordEvent('player-error'); });
    }
    call.subscribe(session.player);
    if (session.videoMode === 'logo' && !startLogoVideo(session)) session.videoMode = 'audio-only';
    // Caller switches a voice call to video mid-call: same logo, no camera.
    if (typeof call.on === 'function') {
      call.on('videoUpgradeRequest', async () => {
        recordEvent('video-upgrade-request');
        if (!canSendLogo(voip) || typeof call.acceptVideo !== 'function') return;
        try {
          session.isVideo = true;
          if (startLogoVideo(session)) {
            await call.acceptVideo({ fps: VIDEO.fps });
            session.videoMode = 'logo';
            recordEvent('video-upgrade-accepted');
          }
        } catch (err) {
          session.videoError = errorText(err);
          recordEvent('video-upgrade-failed');
        }
      });
    }

    try {
      await voip.entersState(call, (voip.CallStatus && voip.CallStatus.Active) || 'active',
        session.timings.activeMs);
      recordEvent('active');
    } catch (err) {
      recordEvent('never-active');
      await hangupQuietly(session);
      await notifyOwner(session, {
        text: `${callHeader(session, 'ALMEER call — media never connected')}\n`
          + 'The bot answered, but the call audio never became active '
          + `(${errorText(err)}). This is the classic sign that the host blocks `
          + 'outgoing UDP, which WhatsApp call media needs. Normal messages are '
          + 'unaffected. Run .calldiag for the event list.',
      });
      return 'media never active';
    }

    const checked = (prepared && prepared.keyCheck) || await usableKey();
    const { info: keyInfo, validation } = checked;
    if (keyInfo && validation && !validation.ok && validation.status !== 'unreachable') {
      // Known-bad key (wrong service / refused by Groq): clean voicemail,
      // no pretend AI, and the owner is told exactly how to fix it.
      result = await runVoicemail(session,
        `⚠️ The saved AI key is not a working Groq key, so this was taken as voicemail. ${validation.message} Then send .addkey <the new gsk_ key> in your private chat.`);
    } else {
      result = keyInfo ? await runReceptionist(session, keyInfo) : await runVoicemail(session, null);
    }
    return result;
  } catch (err) {
    recordEvent('call-failed');
    if (logger) logger.error('calls', `Call handling failed: ${errorText(err)}`);
    await hangupQuietly(session);
    try {
      await notifyOwner(session, {
        text: `${callHeader(session, 'ALMEER call — failed')}\nThe assistant answered but hit an error: ${errorText(err)}\nRun .calldiag.`,
      });
    } catch { /* already failing soft */ }
    return `failed: ${errorText(err)}`;
  } finally {
    diag.lastCall = {
      at: new Date(session.startedAt).toISOString(),
      caller: maskDigits(callerDigits),
      mode: getKeyInfo() ? 'AI receptionist' : 'voicemail',
      result,
      frames: session.framesSeen,
      framesCollected: session.framesCollected,
      loudFrames: session.loudFrames,
      receiverSubscribed: session.receiverSubscribed,
      receiverError: session.receiverError,
      video: session.isVideo ? session.videoMode : null,
      videoError: session.videoError,
    };
  }
}

/* ------------------------------------------- owner-first answer delay */

/**
 * Calls that stopped ringing here, by id: the owner answered or declined
 * on their own phone (endedElsewhere), or the caller gave up (missed).
 * This is the guard that means the bot can never steal a call the owner
 * took during the answer delay.
 */
const stoppedRinging = new Map(); // id -> { why, at }

function noteStoppedRinging(callId, why) {
  if (!callId) return;
  stoppedRinging.set(String(callId), { why, at: Date.now() });
  recordEvent(`stopped-${why}`);
  for (const [id, v] of stoppedRinging) {
    if (Date.now() - v.at > 5 * 60 * 1000) stoppedRinging.delete(id);
  }
}

/** Why this offer must no longer be answered, or null if it still rings. */
function noLongerRinging(offer, deps) {
  const id = offer && offer.id ? String(offer.id) : null;
  if (id && stoppedRinging.has(id)) return stoppedRinging.get(id).why;
  const ringing = deps && deps.manager && deps.manager.ringing;
  if (id && ringing && typeof ringing.has === 'function' && !ringing.has(id)) {
    return 'stopped-ringing';
  }
  if (!isEnabled(deps.db)) return 'assistant-off';
  return null;
}

/**
 * Wait out the owner's head start, checking the whole time. Returns null
 * when the call is still ours to answer, or the reason it is not.
 * baileys-voip's own accept() also refuses a call that is not ringing,
 * so this is belt and braces, not the only guard.
 */
async function waitBeforeAnswer(offer, deps, delayMs) {
  const until = Date.now() + Math.max(0, delayMs || 0);
  for (;;) {
    const why = noLongerRinging(offer, deps);
    if (why) return why;
    if (Date.now() >= until) return null;
    await sleep(Math.min(100, until - Date.now()));
  }
}

/**
 * One ringing INCOMING call. Returns a short verdict word; anything that
 * is not "answered" means the call was left untouched on the owner's
 * phone. Outgoing calls never reach this function: the manager only emits
 * `incoming` for offers ringing on this device, and this file never
 * places, rejects or joins a call — so calling someone yourself, or
 * answering on your phone, goes through exactly like normal.
 */
async function handleIncoming(offer, deps) {
  const { sock, db, logger } = deps;
  recordEvent('incoming');
  const leave = (why) => {
    diag.callsLeftRinging += 1;
    recordEvent(`left-ringing-${why}`);
    return why;
  };
  if (!isEnabled(db)) return leave('assistant-off');
  if (offer && offer.isGroup) return leave('group-call');
  if (diag.busy) return leave('already-on-a-call');

  const digits = await resolveCallerDigits(offer, sock);
  if (!digits) return leave('caller-number-unresolved');
  if (!getAllowlist(db).includes(digits)) return leave('not-on-allowlist');

  diag.busy = true;
  try {
    // Check the key WHILE the phone rings, so validation costs no time.
    const keyPromise = usableKey().catch(() => ({ info: getKeyInfo(), validation: null }));
    const delayMs = deps.timings && deps.timings.answerDelayMs !== undefined
      ? deps.timings.answerDelayMs
      : getAnswerDelay(db) * 1000;
    const stopped = await waitBeforeAnswer(offer, deps, delayMs);
    if (stopped) return leave(stopped);
    if (!getAllowlist(db).includes(digits)) return leave('not-on-allowlist');

    diag.callsAnswered += 1;
    if (logger) {
      logger.info('calls', `Answering allowlisted ${offer && offer.isVideo ? 'video ' : ''}call from +${maskDigits(digits)} after ${Math.round(delayMs / 100) / 10}s.`);
    }
    await runCall(offer, digits, deps, { keyCheck: await keyPromise });
    return 'answered';
  } finally {
    diag.busy = false;
    if (offer && offer.id) stoppedRinging.delete(String(offer.id));
  }
}

/* ---------------------------------------------------------------- attach */

let active = null; // { manager, sock }

/**
 * Attach the call manager to a fresh socket. Called from index.js right
 * after the socket is created; the previous socket's manager is disposed
 * first so reconnects never stack listeners. Never throws, never blocks
 * boot: a missing optional package just lands in .calldiag.
 */
async function attach(sock, deps) {
  const options = deps || {};
  const logger = options.logger;
  const isCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : () => true;
  if (active && active.manager) {
    try { await Promise.resolve(active.manager.destroy()); } catch { /* old socket is gone anyway */ }
  }
  active = null;
  diag.attached = false;
  try {
    const voip = await loadVoip();
    if (!voip) {
      diag.attachError = diag.voipError || 'baileys-voip not installed';
      if (logger) logger.warn('calls', `Call assistant unavailable: ${diag.attachError}`);
      return null;
    }
    if (!isCurrent()) return null; // socket was replaced while the import ran
    const manager = voip.createCallManager(sock);
    const full = { ...options, sock, voip, manager };
    // The owner took it (or declined it) on their own phone, or the
    // caller gave up: cancel any bot answer still in its delay window.
    manager.on('endedElsewhere', (callId, outcome) => {
      noteStoppedRinging(callId, outcome === 'accepted' ? 'answered-elsewhere' : 'declined-elsewhere');
    });
    manager.on('missed', (callId) => noteStoppedRinging(callId, 'stopped-ringing'));
    manager.on('incoming', (offer) => {
      if (!isCurrent()) return;
      handleIncoming(offer, full).catch((err) => {
        recordEvent('incoming-error');
        if (logger) logger.error('calls', `Incoming call handling failed: ${errorText(err)}`);
      });
    });
    manager.on('error', (err) => {
      diag.managerError = errorText(err);
      recordEvent('manager-error');
      if (logger) logger.warn('calls', `Call manager error: ${diag.managerError}`);
    });
    active = { manager, sock };
    diag.attached = true;
    diag.attachError = null;
    recordEvent('manager-attached');
    return manager;
  } catch (err) {
    diag.attached = false;
    diag.attachError = errorText(err);
    if (logger) logger.warn('calls', `Call assistant could not attach: ${diag.attachError}`);
    return null;
  }
}

async function dispose() {
  if (active && active.manager) {
    try { await Promise.resolve(active.manager.destroy()); } catch { /* noop */ }
  }
  active = null;
  diag.attached = false;
}

/* ------------------------------------------------------------ .calldiag */

async function buildDiag(db) {
  const voip = await loadVoip(); // a real attempt, so the answer is real
  const keyInfo = getKeyInfo();
  const validation = keyInfo ? await validateGroqKey(keyInfo.key) : null;
  const assets = ASSET_NAMES.map((name) => {
    try { return `${name} ${Math.round(fs.statSync(path.join(ASSETS_DIR, name)).size / 1024)}KB`; }
    catch { return `${name} MISSING`; }
  });
  return {
    voipOk: !!voip,
    voipVersion: installedVersion('baileys-voip'),
    voipError: diag.voipError,
    datachannel: !!resolvable('node-datachannel'),
    datachannelVersion: installedVersion('node-datachannel'),
    decoder: !!resolvable('mpg123-decoder'),
    ffmpeg: onPath(process.env.FFMPEG_PATH ? path.basename(process.env.FFMPEG_PATH) : 'ffmpeg'),
    baileysVersion: installedVersion('@whiskeysockets/baileys'),
    node: process.version,
    attached: diag.attached,
    attachError: diag.attachError,
    managerError: diag.managerError,
    enabled: isEnabled(db),
    allowlist: getAllowlist(db),
    key: keyInfo ? {
      masked: maskKey(keyInfo.key), source: keyInfo.source,
      validated: validation ? validation.ok : null,
      validationStatus: validation ? validation.status : null,
      validationMessage: validation ? validation.message : null,
    } : null,
    answerDelaySeconds: getAnswerDelay(db),
    videoLogo: canSendLogo(voip),
    videoAsset: (() => { try { return `${VIDEO.file} ${Math.round(fs.statSync(path.join(ASSETS_DIR, VIDEO.file)).size / 1024)}KB · ${VIDEO.width}x${VIDEO.height} · ${VIDEO.fps}fps`; } catch { return `${VIDEO.file} MISSING`; } })(),
    models: (validation && validation.models) || (keyInfo && keyInfo.models) || null,
    model: ((validation && validation.models) || (keyInfo && keyInfo.models) || {}).chat || null,
    busy: diag.busy,
    callsAnswered: diag.callsAnswered,
    callsLeftRinging: diag.callsLeftRinging,
    lastCall: diag.lastCall,
    events: diag.events.slice(-15),
    assets,
  };
}

function formatDiag(d) {
  const yes = (v) => (v ? '✅' : '❌');
  const lines = [
    '📞 *ARIES MD — call diagnostics*',
    '',
    `Assistant: ${d.enabled ? '🟢 ON' : '⚪ OFF'}${d.busy ? ' (on a call right now)' : ''}`,
    `Mode: ${d.key && d.key.validated !== false ? 'AI receptionist (Groq key set)' : d.key ? 'voicemail (saved key is NOT a working Groq key)' : 'voicemail (no Groq key)'}`,
    `Allowlist: ${d.allowlist.length} number(s)${d.allowlist.length ? '' : ' — nobody will be answered until you .callallow a number'}`,
    `Groq key: ${d.key ? `${d.key.masked} (${d.key.source === 'env' ? 'from GROQ_API_KEY env' : 'saved with .addkey'}) · validated: ${d.key.validated === true ? '✅ yes, Groq accepted it' : d.key.validated === false ? `❌ NO — ${d.key.validationMessage}` : 'unknown'}` : 'not set'}`,
    `Answer delay: ${d.answerDelaySeconds}s — your phone rings first; if you answer or decline, the bot stands down (.callassistant delay <0-30>)`,
    `Video calls: ${d.videoLogo ? '✅ answered with the ALMEER logo, no camera' : '➖ logo track unavailable, answered audio-only'} (${d.videoAsset})`,
    'Outgoing calls: never touched. Calling someone yourself goes through like normal.',
    d.models
      ? `AI models (discovered from this key's own list, never hardcoded): chat ${d.models.chat || 'NONE LISTED'} · ears ${d.models.stt || 'NONE LISTED'}${d.models.chatFallbacks && d.models.chatFallbacks.length ? ` · next if one vanishes: ${d.models.chatFallbacks.join(', ')}` : ''}`
      : 'AI models: not discovered yet (no key, or Groq unreachable) — .addkey or the next call lists what this key can use',
    '',
    `${yes(d.voipOk)} baileys-voip${d.voipVersion ? ` ${d.voipVersion}` : ''}${d.voipOk ? ' loaded' : ` NOT loaded${d.voipError ? ` — ${d.voipError}` : ''}`}`,
    `${yes(d.datachannel)} node-datachannel${d.datachannelVersion ? ` ${d.datachannelVersion}` : ''}${d.datachannel ? '' : ' missing — the native call-media module did not install on this host; calls cannot connect here'}`,
    `${yes(d.decoder)} mpg123-decoder (AI voice)${d.decoder ? '' : ' missing — the AI cannot speak, voicemail still works'}`,
    `${d.ffmpeg ? '✅' : '➖'} ffmpeg ${d.ffmpeg || 'not on PATH (fine — calls do not need it)'}`,
    `Call manager: ${d.attached ? '✅ attached to the live socket' : `❌ not attached${d.attachError ? ` — ${d.attachError}` : ''}`}`,
    ...(d.managerError ? [`Last manager error: ${d.managerError}`] : []),
    `Baileys: ${d.baileysVersion || 'unknown'} · Node ${d.node}`,
    `Voice clips: ${d.assets.join(' · ')}`,
    '',
    `Calls answered: ${d.callsAnswered} · left ringing: ${d.callsLeftRinging}`,
    d.lastCall
      ? `Last call: ${d.lastCall.at} · +${d.lastCall.caller} · ${d.lastCall.mode}${d.lastCall.video ? ` · video/${d.lastCall.video}` : ' · voice'} · ${d.lastCall.result} · ${d.lastCall.frames} audio frames total (${d.lastCall.framesCollected || 0} collected, ${d.lastCall.loudFrames || 0} loud, receiver ${d.lastCall.receiverSubscribed ? 'subscribed' : 'NOT subscribed'})`
      : 'Last call: none yet',
    `Recent events (types only): ${d.events.length ? d.events.map((e) => e.type).join(' → ') : 'none'}`,
    '',
    '🌐 *UDP, the thing that decides this:* WhatsApp call audio travels over UDP to a media relay. '
      + 'Many free panels only allow TCP. If a call is answered but never goes "active", or connects with '
      + '0 audio frames, the host is blocking UDP — that is a host limit, not a bot bug, and no code change '
      + 'fixes it. The same build on a host with open UDP is the real test.',
  ];
  return lines.join('\n');
}

module.exports = {
  attach,
  dispose,
  buildDiag,
  formatDiag,
  isEnabled,
  setEnabled,
  getAllowlist,
  addAllowed,
  removeAllowed,
  normaliseNumber,
  maskDigits,
  getKeyInfo,
  saveKey,
  removeSavedKey,
  maskKey,
  looksLikeKey,
  validateGroqKey,
  usableKey,
  getAnswerDelay,
  setAnswerDelay,
  _internals: {
    diag, hooks, recordEvent, loadVoip, pcmToWav, pcmSeconds, rmsLevel,
    floatToPcm16, chunkText, cleanForSpeech, detectSwahili, scrub,
    resolveCallerDigits, handleIncoming, runCall, collectAudio, playPcm,
    transcribeGroq, chatGroq, ttsPcm, decodeMp3ToPcm, keyFile, privateDir,
    RECEPTIONIST_PROMPT, DEFAULT_TIMINGS, SAMPLE_RATE, VIDEO,
    canSendLogo, logoVideoStream, startLogoVideo, waitBeforeAnswer,
    noteStoppedRinging, stoppedRinging, wrongServiceHint, audioVerdict,
    rankChatModels, rankSttModels, chooseModels, discoverGroqModels, chatRequestBody,
    resetDiag() {
      diag.attached = false; diag.attachError = null; diag.managerError = null;
      diag.busy = false; diag.callsAnswered = 0; diag.callsLeftRinging = 0;
      diag.lastCall = null; diag.events.length = 0; stoppedRinging.clear(); validationCache = null; modelCache = null;
    },
  },
};
