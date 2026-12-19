'use strict';
/**
 * lib/callAssistant.js — ARIES MD 1.0.15 CALLS (prototype, owner only).
 *
 * A WhatsApp VOICE-call assistant built on the optional `baileys-voip`
 * package (ESM-only, loaded with a dynamic import, never required at boot).
 *
 * Rules that are not negotiable here:
 *   - OFF by default. Only numbers the owner put on the allowlist with
 *     .callallow are ever answered.
 *   - Everyone else is left completely alone: the call is NOT rejected and
 *     NOT answered, it just keeps ringing on the owner's phone like normal.
 *     Group calls, video calls and a second call while one is running are
 *     also left ringing in v1.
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
  if (env) return { key: env, source: 'env' };
  try {
    const parsed = JSON.parse(fs.readFileSync(keyFile(), 'utf8'));
    const key = String((parsed && parsed.key) || '').trim();
    if (key) return { key, source: 'saved' };
  } catch { /* no saved key, or an unreadable file — either way, no key */ }
  return null;
}

function saveKey(key) {
  const dir = privateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = keyFile();
  fs.writeFileSync(file, JSON.stringify({ key: String(key), savedAt: new Date().toISOString() }, null, 2),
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
const hooks = { voip: undefined, transcribe: null, chat: null, tts: null, fetch: null };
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

async function transcribeGroq(key, pcm) {
  if (hooks.transcribe) return hooks.transcribe(pcm);
  const form = new FormData();
  form.append('file', new Blob([pcmToWav(pcm)], { type: 'audio/wav' }), 'call.wav');
  form.append('model', process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  const res = await fetchWithTimeout('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  }, 30000);
  const body = await res.text();
  if (!res.ok) throw new Error(`Groq transcription HTTP ${res.status}: ${scrub(body, key)}`);
  let parsed = {};
  try { parsed = JSON.parse(body); } catch { /* handled below */ }
  return String(parsed.text || '').trim();
}

async function chatGroq(key, messages, opts) {
  if (hooks.chat) return hooks.chat(messages, opts || {});
  const res = await fetchWithTimeout('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      messages,
      max_tokens: (opts && opts.maxTokens) || 180,
      temperature: (opts && opts.temperature) ?? 0.6,
    }),
  }, 30000);
  const body = await res.text();
  if (!res.ok) throw new Error(`Groq chat HTTP ${res.status}: ${scrub(body, key)}`);
  let parsed = {};
  try { parsed = JSON.parse(body); } catch { /* handled below */ }
  const text = parsed.choices && parsed.choices[0] && parsed.choices[0].message
    ? String(parsed.choices[0].message.content || '').trim() : '';
  if (!text) throw new Error('Groq chat returned no text');
  return text;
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
  ].join('\n');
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
  lines.push(recorded && recorded.frames
    ? 'No message: the call connected and audio frames arrived, but the caller never spoke loud enough to record.'
    : 'No message and NO audio frames at all. That usually means the host is blocking the call media (UDP), not that the caller was silent. Run .calldiag.');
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
    lines.push(session.framesSeen
      ? 'The caller never said anything the assistant could hear.'
      : 'NO audio frames arrived at all. That usually means the host is blocking the call media (UDP). Run .calldiag.');
  } else {
    lines.push('', `*Summary:* ${summary ? cleanForSpeech(summary) : '(summary unavailable — transcript below is complete)'}`);
    lines.push('', '*Transcript:*');
    for (const line of transcript) lines.push(`${line.who}: ${line.text}`);
  }
  await notifyOwner(session, { text: lines.join('\n') });
  return transcript.length ? 'AI call with transcript' : 'AI call, nothing heard';
}

/** Answer one allowlisted call, start to finish. Never throws. */
async function runCall(offer, callerDigits, deps) {
  const { voip, logger } = deps;
  const session = {
    deps, voip, call: null, player: null, callerDigits,
    callerName: (offer && offer.name) || null,
    startedAt: Date.now(), ended: false, speaking: false,
    collector: null, framesSeen: 0, lastError: null,
    timings: { ...DEFAULT_TIMINGS, ...(deps.timings || {}) },
  };
  let result = 'unknown';
  try {
    const call = await offer.accept();
    session.call = call;
    recordEvent('accepted');
    call.on('debug', (ev) => recordEvent(ev && ev.type ? ev.type : 'debug'));
    call.on('error', (err) => {
      recordEvent('call-error');
      session.lastError = errorText(err);
      if (logger) logger.warn('calls', `Call error: ${session.lastError}`);
    });
    const endedName = (voip.CallStatus && voip.CallStatus.Ended) || 'ended';
    call.once(endedName, () => { session.ended = true; recordEvent('ended'); });

    session.player = voip.createAudioPlayer();
    if (typeof session.player.on === 'function') {
      session.player.on('error', (err) => { session.lastError = errorText(err); recordEvent('player-error'); });
    }
    call.subscribe(session.player);

    const pcmStream = call.receiver.subscribe();
    pcmStream.on('data', (chunk) => {
      session.framesSeen += 1;
      const c = session.collector;
      if (!c || session.speaking) return; // never record our own voice back
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      c.chunks.push(buf);
      c.bytes += buf.length;
      c.frames += 1;
      if (rmsLevel(buf) >= LOUD_RMS) {
        const now = Date.now();
        if (!c.firstLoudAt) c.firstLoudAt = now;
        c.lastLoudAt = now;
      }
    });
    if (typeof pcmStream.on === 'function') pcmStream.on('error', () => recordEvent('receiver-error'));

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

    const keyInfo = getKeyInfo();
    result = keyInfo ? await runReceptionist(session, keyInfo) : await runVoicemail(session, null);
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
    };
  }
}

/**
 * One ringing call. Returns a short verdict word; anything that is not
 * "answered" means the call was left ringing untouched on the owner's phone.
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
  if (offer && offer.isVideo) return leave('video-call');
  if (diag.busy) return leave('already-on-a-call');

  const digits = await resolveCallerDigits(offer, sock);
  if (!digits) return leave('caller-number-unresolved');
  if (!getAllowlist(db).includes(digits)) return leave('not-on-allowlist');

  diag.busy = true;
  diag.callsAnswered += 1;
  try {
    if (logger) logger.info('calls', `Answering allowlisted call from +${maskDigits(digits)}.`);
    await runCall(offer, digits, deps);
    return 'answered';
  } finally {
    diag.busy = false;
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
    const full = { ...options, sock, voip };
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
    key: keyInfo ? { masked: maskKey(keyInfo.key), source: keyInfo.source } : null,
    model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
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
    `Mode: ${d.key ? 'AI receptionist (Groq key set)' : 'voicemail (no Groq key)'}`,
    `Allowlist: ${d.allowlist.length} number(s)${d.allowlist.length ? '' : ' — nobody will be answered until you .callallow a number'}`,
    `Groq key: ${d.key ? `${d.key.masked} (${d.key.source === 'env' ? 'from GROQ_API_KEY env' : 'saved with .addkey'})` : 'not set'}`,
    `AI model: ${d.model}`,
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
      ? `Last call: ${d.lastCall.at} · +${d.lastCall.caller} · ${d.lastCall.mode} · ${d.lastCall.result} · ${d.lastCall.frames} audio frames`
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
  _internals: {
    diag, hooks, recordEvent, loadVoip, pcmToWav, pcmSeconds, rmsLevel,
    floatToPcm16, chunkText, cleanForSpeech, detectSwahili, scrub,
    resolveCallerDigits, handleIncoming, runCall, collectAudio, playPcm,
    transcribeGroq, chatGroq, ttsPcm, decodeMp3ToPcm, keyFile, privateDir,
    RECEPTIONIST_PROMPT, DEFAULT_TIMINGS, SAMPLE_RATE,
    resetDiag() {
      diag.attached = false; diag.attachError = null; diag.managerError = null;
      diag.busy = false; diag.callsAnswered = 0; diag.callsLeftRinging = 0;
      diag.lastCall = null; diag.events.length = 0;
    },
  },
};
