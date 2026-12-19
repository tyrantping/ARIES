'use strict';
/**
 * ARIES MD — song sources with honest, legal fallbacks (1.0.25).
 *
 * Why: on the live panel YouTube answered yt-dlp with "Sign in to confirm
 * you're not a bot". ARIES does NOT fight that: no cookies, no sign-in, no
 * anti-bot evasion of any kind. Instead, when YouTube blocks this panel,
 * ARIES remembers the block for 6 hours (so every song does not waste time
 * re-hitting the wall) and tries sources that actually offer the file:
 *
 *   1. Local cache (data/song-cache, last 30 songs) — a song you already
 *      got once comes back instantly, even while YouTube is blocking.
 *   2. A direct audio link you sent (.mp3/.m4a/.ogg/.wav/.opus/.flac),
 *      public http/https only — private/local addresses are refused,
 *      redirects included (SSRF guard), 50 MB cap while streaming.
 *   3. An Audius track link you sent — only if the artist marked it
 *      downloadable. A non-downloadable Audius track is refused, never
 *      ripped from its stream.
 *   4. The existing yt-dlp path (search, or a link you supplied such as
 *      SoundCloud/YouTube) — skipped for YouTube while a bot-block is
 *      remembered.
 *   5. Audius search (keyless public API) — downloadable + streamable
 *      tracks only, strict title/artist match. Never a random song.
 *   6. Internet Archive — Creative Commons / public-domain audio only,
 *      strict match, size/duration caps.
 *
 * Honest limit, stated in the error itself: mainstream songs (a Faded,
 * say) usually are NOT in the downloadable/licensed catalogues — checked
 * live 2026-12-19: Audius had 10 Faded remixes/covers, none downloadable.
 * The always-works route is sending the audio file yourself and replying
 * .circlepost. Failures are never cached and never faked.
 *
 * Everything network-shaped is injectable (fetchImpl, ytDlp, cacheDir,
 * now) so the test suite runs fully mocked.
 */

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const DEFAULT_CACHE_DIR = path.join(__dirname, '..', 'data', 'song-cache');
const MAX_BYTES = 50 * 1024 * 1024;
const MIN_BYTES = 20000;
const MAX_CACHE_FILES = 30;
const BLOCK_MS = 6 * 60 * 60 * 1000;
const MIN_SECONDS = 30;
const MAX_SECONDS = 25 * 60;
const AUDIUS = 'https://discoveryprovider.audius.co';
const ARCHIVE = 'https://archive.org';
const AUDIO_EXTS = ['mp3', 'm4a', 'ogg', 'wav', 'opus', 'flac', 'aac', 'webm'];

const isUrl = (s) => /^https?:\/\//i.test(String(s || '').trim());

function mimetypeForExt(ext) {
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'opus' || ext === 'webm') return 'audio/ogg; codecs=opus';
  if (ext === 'ogg') return 'audio/ogg';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'flac') return 'audio/flac';
  return 'audio/mp4'; // m4a / aac
}

function extForContentType(ct) {
  const c = String(ct || '').toLowerCase();
  if (c.includes('mpeg') || c.includes('mp3')) return 'mp3';
  if (c.includes('ogg')) return 'ogg';
  if (c.includes('wav')) return 'wav';
  if (c.includes('flac')) return 'flac';
  if (c.includes('opus')) return 'opus';
  if (c.includes('mp4') || c.includes('m4a') || c.includes('aac')) return 'm4a';
  return '';
}

const stoppedError = () => Object.assign(new Error('stopped'), { stopped: true });
function throwIfStopped(signal) { if (signal && signal.aborted) throw stoppedError(); }

/* --------------------------- relevance --------------------------- */

const STOPWORDS = new Set(['the', 'a', 'an', 'official', 'audio', 'video', 'lyrics', 'lyric',
  'song', 'music', 'hd', 'hq', 'ft', 'feat', 'featuring', 'with', 'by', 'full', 'version']);

function normalizeText(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function queryTokens(query) {
  const tokens = normalizeText(query).split(' ').filter(Boolean);
  const significant = tokens.filter((t) => !STOPWORDS.has(t));
  return significant.length ? [...new Set(significant)] : [...new Set(tokens)];
}

/**
 * Strict match, or null. Every significant word must be in title+artist
 * (one may be missing on a 5+ word query), and at least one word must be
 * in the TITLE — an artist-only hit is a random song by that artist, and
 * ARIES never posts a random song. Returns a score for ordering.
 */
function relevanceScore(query, title, artist) {
  const tokens = queryTokens(query);
  if (!tokens.length) return null;
  const titleWords = new Set(normalizeText(title).split(' ').filter(Boolean));
  const allWords = new Set([...titleWords, ...normalizeText(artist).split(' ').filter(Boolean)]);
  const hit = (set, t) => set.has(t) || (t.length >= 4 && [...set].some((w) => w.startsWith(t) || t.startsWith(w) && w.length >= 4));
  const matched = tokens.filter((t) => hit(allWords, t));
  const needed = tokens.length <= 4 ? tokens.length : Math.ceil(tokens.length * 0.8);
  if (matched.length < needed) return null;
  if (!tokens.some((t) => hit(titleWords, t))) return null;
  return matched.length * 10 + tokens.filter((t) => hit(titleWords, t)).length;
}

/* --------------------------- SSRF guard --------------------------- */

function isPrivateIpv4(ip) {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || b === 0 || b === 88))
    || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0) || a >= 224;
}

function isPrivateIp(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return isPrivateIpv4(h);
  if (h.includes(':')) {
    if (h === '::' || h === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateIpv4(mapped[1]);
    return /^(fc|fd|fe[89ab]|ff)/.test(h) || h.startsWith('2001:db8');
  }
  return false;
}

/** Public http/https URL or throw. The URL parser already normalises
 *  obfuscated IPv4 forms (2130706433, 0x7f000001, 0177.0.0.1) to dotted. */
function validatePublicUrl(raw) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { throw new Error('That is not a valid link.'); }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Only http/https links are allowed.');
  if (url.username || url.password) throw new Error('Links with a built-in login are refused.');
  const host = url.hostname.toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|home|lan|intranet|corp)$/.test(host)) {
    throw new Error('Local/private addresses are refused.');
  }
  if (isPrivateIp(host)) throw new Error('Local/private addresses are refused.');
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':');
  if (!isIp && !host.includes('.')) throw new Error('Local/private addresses are refused.');
  return url;
}

/** Production-only extra: a public name that resolves to a private
 *  address is refused too. Skipped when a fetch is injected (tests). */
async function checkDns(url, opts) {
  if (opts.fetchImpl || opts.checkDns === false) return;
  const host = url.hostname;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return;
  const lookup = opts.lookupImpl || require('dns').promises.lookup;
  const rows = await lookup(host, { all: true });
  if (!rows.length || rows.some((r) => isPrivateIp(r.address))) {
    throw new Error('That link resolves to a local/private address, so it is refused.');
  }
}

/* --------------------------- fetch helpers --------------------------- */

async function fetchOnce(url, opts, timeoutMs) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available on this Node.');
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) throw stoppedError();
    opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  // The timer stays armed until done(): it must cover the BODY too,
  // not just the headers, or a trickling server hangs the song forever.
  const done = () => {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  };
  try {
    const res = await fetchImpl(String(url), {
      redirect: 'manual',
      signal: ctl.signal,
      headers: { 'user-agent': 'ARIES-MD (personal WhatsApp bot)', accept: '*/*' },
    });
    return { res, done, ctl };
  } catch (err) {
    done();
    if (opts.signal && opts.signal.aborted) throw stoppedError();
    if (err && (err.name === 'AbortError' || ctl.signal.aborted)) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)}s`);
    throw err;
  }
}

/** GET following at most 5 redirects, re-validating every hop. */
async function fetchPublic(raw, opts, { timeoutMs = 30000, dns = false } = {}) {
  let url = validatePublicUrl(raw);
  for (let hop = 0; hop <= 5; hop += 1) {
    if (dns) await checkDns(url, opts);
    const { res, done, ctl } = await fetchOnce(url, opts, timeoutMs);
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers && res.headers.get && res.headers.get('location');
      done();
      if (res.body && typeof res.body.cancel === 'function') { try { await res.body.cancel(); } catch { /* fine */ } }
      if (!loc) throw new Error(`HTTP ${res.status} with no destination`);
      url = validatePublicUrl(new URL(loc, url).href); // a redirect into the LAN dies here
      continue;
    }
    return { res, url, done, ctl, timeoutMs };
  }
  throw new Error('Too many redirects.');
}

async function readCapped(res, maxBytes, signal) {
  const declared = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (declared && declared > maxBytes) throw new Error(`file is ${(declared / 1048576).toFixed(1)} MB — over the ${Math.round(maxBytes / 1048576)} MB cap`);
  const chunks = [];
  let total = 0;
  const push = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error(`file is over the ${Math.round(maxBytes / 1048576)} MB cap`);
    chunks.push(buf);
  };
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    try {
      for (;;) {
        throwIfStopped(signal);
        const { done, value } = await reader.read();
        if (done) break;
        if (value) push(value);
      }
    } catch (err) {
      try { await reader.cancel(); } catch { /* already closed */ }
      throw err;
    }
  } else if (res.body && typeof res.body[Symbol.asyncIterator] === 'function') {
    for await (const chunk of res.body) { throwIfStopped(signal); push(chunk); }
  } else if (typeof res.arrayBuffer === 'function') {
    push(Buffer.from(await res.arrayBuffer()));
  } else {
    throw new Error('empty response body');
  }
  return Buffer.concat(chunks);
}

async function withBody(got, opts, fn) {
  try { return await fn(got.res); } catch (err) {
    if (opts.signal && opts.signal.aborted) throw stoppedError();
    if (got.ctl && got.ctl.signal.aborted && !(err && err.stopped)) {
      throw new Error(`timed out after ${Math.round(got.timeoutMs / 1000)}s`);
    }
    throw err;
  } finally { got.done(); }
}

async function fetchJson(url, opts, timeoutMs = 15000) {
  const got = await fetchPublic(url, opts, { timeoutMs });
  return withBody(got, opts, async (res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (typeof res.json === 'function' && !res.body) return res.json();
    const buf = await readCapped(res, 2 * 1024 * 1024, opts.signal);
    return JSON.parse(buf.toString('utf8'));
  });
}

async function fetchAudio(url, opts, { timeoutMs = 60000, dns = false, expectExt = '' } = {}) {
  const got = await fetchPublic(url, opts, { timeoutMs, dns });
  const finalUrl = got.url;
  return withBody(got, opts, async (res) => {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
  if (ct && !ct.startsWith('audio/') && !ct.includes('octet-stream') && !ct.includes('binary')) {
    throw new Error(`that link gave ${ct.split(';')[0]}, not audio`);
  }
  const buffer = await readCapped(res, opts.maxBytes || MAX_BYTES, opts.signal);
  if (buffer.length < MIN_BYTES) throw new Error('the audio came back empty or too small');
  const urlExt = path.extname(finalUrl.pathname).slice(1).toLowerCase();
  const ext = (AUDIO_EXTS.includes(urlExt) && urlExt) || extForContentType(ct) || expectExt || 'mp3';
  return { buffer, ext, mimetype: mimetypeForExt(ext), finalUrl };
  });
}

/* --------------------------- cache --------------------------- */

function cacheKey(query) {
  const q = String(query || '').trim();
  const norm = isUrl(q) ? `url:${q}` : `q:${normalizeText(q)}`;
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 32);
}

async function cacheRead(dir, key) {
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(dir, `${key}.json`), 'utf8'));
    const buffer = await fsp.readFile(path.join(dir, `${key}.audio`));
    if (buffer.length < MIN_BYTES || !meta.title) return null;
    const now = new Date();
    await fsp.utimes(path.join(dir, `${key}.json`), now, now).catch(() => {});
    return { ...meta, buffer, cached: true };
  } catch { return null; }
}

async function cacheWrite(dir, key, song) {
  try {
    await fsp.mkdir(dir, { recursive: true });
    const { buffer, cached, ...meta } = song;
    await fsp.writeFile(path.join(dir, `${key}.audio`), buffer);
    await fsp.writeFile(path.join(dir, `${key}.json`), JSON.stringify(meta));
    // Prune to the last 30 songs (the block file is not a song).
    const names = (await fsp.readdir(dir)).filter((n) => /^[0-9a-f]{32}\.json$/.test(n));
    if (names.length > MAX_CACHE_FILES) {
      const rows = [];
      for (const n of names) {
        try { rows.push({ n, m: (await fsp.stat(path.join(dir, n))).mtimeMs }); } catch { /* gone */ }
      }
      rows.sort((a, b) => b.m - a.m);
      for (const row of rows.slice(MAX_CACHE_FILES)) {
        await fsp.rm(path.join(dir, row.n), { force: true }).catch(() => {});
        await fsp.rm(path.join(dir, row.n.replace(/\.json$/, '.audio')), { force: true }).catch(() => {});
      }
    }
  } catch { /* cache is a bonus, never a failure */ }
}

/* --------------------- YouTube bot-block memory --------------------- */

const blockMemory = new Map(); // cacheDir -> until (ms)

const isBotBlock = (err) => /sign in to confirm (you'?re|you are) not a bot|not a bot|bot check|unusual traffic/i
  .test(String((err && err.message) || err || ''));

async function youtubeBlockedUntil(dir, now) {
  const mem = blockMemory.get(dir);
  if (mem && mem > now) return mem;
  try {
    const row = JSON.parse(await fsp.readFile(path.join(dir, 'youtube-blocked.json'), 'utf8'));
    if (Number(row.until) > now) { blockMemory.set(dir, Number(row.until)); return Number(row.until); }
  } catch { /* no block remembered */ }
  return 0;
}

async function rememberYoutubeBlock(dir, now) {
  const until = now + BLOCK_MS;
  blockMemory.set(dir, until);
  try {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'youtube-blocked.json'),
      JSON.stringify({ at: new Date(now).toISOString(), until, reason: 'YouTube bot check on this panel' }));
  } catch { /* in-memory still holds */ }
  return until;
}

/* --------------------------- sources --------------------------- */

async function fromDirectUrl(url, opts) {
  const ext = path.extname(url.pathname).slice(1).toLowerCase();
  const got = await fetchAudio(url.href, opts, { dns: true, expectExt: ext });
  let title = 'Audio';
  try {
    title = decodeURIComponent(path.basename(url.pathname)).replace(/\.[a-z0-9]+$/i, '')
      .replace(/[_-]+/g, ' ').trim() || 'Audio';
  } catch { /* keep Audio */ }
  return { ...got, buffer: got.buffer, title, artist: '', duration: 0, thumbnail: '', source: 'direct link' };
}

function audiusSong(track, got) {
  const art = track.artwork || {};
  return {
    buffer: got.buffer, ext: got.ext, mimetype: got.mimetype,
    title: String(track.title || 'Audius track'),
    artist: String((track.user && (track.user.name || track.user.handle)) || ''),
    duration: Number(track.duration) || 0,
    thumbnail: art['480x480'] || art['150x150'] || '',
    source: 'Audius (artist marked it downloadable)',
  };
}

async function downloadAudiusTrack(track, opts) {
  // Only ever called after is_downloadable === true was checked.
  const got = await fetchAudio(`${AUDIUS}/v1/tracks/${encodeURIComponent(track.id)}/stream?app_name=ARIES`,
    opts, { expectExt: 'mp3' });
  return audiusSong(track, got);
}

async function fromAudiusUrl(url, opts) {
  // Live-checked 2026-12-19: /v1/resolve 302s to /v1/tracks/<id>,
  // which fetchPublic follows (re-validating the hop).
  const json = await fetchJson(`${AUDIUS}/v1/resolve?url=${encodeURIComponent(url.href)}&app_name=ARIES`, opts);
  const track = json && (Array.isArray(json.data) ? json.data[0] : json.data);
  if (!track || !track.id) throw new Error('Audius could not find a track at that link.');
  if (track.is_downloadable !== true) {
    throw Object.assign(new Error('That Audius track is not marked downloadable by its artist, so ARIES will not rip its stream.'),
      { userMessage: 'That Audius track is not marked downloadable by its artist, so I will not rip it. Send the audio file yourself (then reply .circlepost for a circle status), or send a downloadable Audius / direct audio link.' });
  }
  return downloadAudiusTrack(track, opts);
}

async function fromAudiusSearch(query, opts) {
  const json = await fetchJson(`${AUDIUS}/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=ARIES`, opts);
  const tracks = Array.isArray(json && json.data) ? json.data : [];
  const ranked = tracks
    .filter((t) => t && t.id && t.is_downloadable === true && t.is_streamable !== false)
    .filter((t) => { const d = Number(t.duration) || 0; return d >= MIN_SECONDS && d <= MAX_SECONDS; })
    .map((t) => ({ t, score: relevanceScore(query, t.title, t.user && `${t.user.name || ''} ${t.user.handle || ''}`) }))
    .filter((r) => r.score !== null)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) throw new Error('no downloadable Audius track strictly matches that name');
  let last = null;
  for (const { t } of ranked.slice(0, 3)) {
    throwIfStopped(opts.signal);
    try { return await downloadAudiusTrack(t, opts); } catch (err) {
      if (err && err.stopped) throw err;
      last = err;
    }
  }
  throw last || new Error('Audius download failed');
}

function parseLength(v) {
  if (v === undefined || v === null || v === '') return 0;
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const parts = s.split(':').map(Number);
  return parts.some((n) => !Number.isFinite(n)) ? 0 : parts.reduce((a, n) => a * 60 + n, 0);
}

async function fromArchiveSearch(query, opts) {
  const tokens = queryTokens(query);
  if (!tokens.length) throw new Error('nothing to search for');
  const q = `(${tokens.join(' AND ')}) AND mediatype:(audio) AND licenseurl:(*creativecommons* OR *publicdomain*)`;
  const p = new URLSearchParams({ q, rows: '10', page: '1', output: 'json' });
  ['identifier', 'title', 'creator', 'licenseurl'].forEach((f) => p.append('fl[]', f));
  const json = await fetchJson(`${ARCHIVE}/advancedsearch.php?${p}`, opts, 20000);
  const docs = (json && json.response && json.response.docs) || [];
  const ranked = docs
    .filter((d) => d && d.identifier && /creativecommons|publicdomain/i.test(String(d.licenseurl || '')))
    .map((d) => ({ d, score: relevanceScore(query, d.title, Array.isArray(d.creator) ? d.creator.join(' ') : d.creator) }))
    .filter((r) => r.score !== null)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) throw new Error('no Creative Commons / public-domain Archive item strictly matches that name');

  let last = null;
  for (const { d } of ranked.slice(0, 3)) {
    throwIfStopped(opts.signal);
    try {
      const meta = await fetchJson(`${ARCHIVE}/metadata/${encodeURIComponent(d.identifier)}`, opts, 20000);
      const files = (Array.isArray(meta && meta.files) ? meta.files : [])
        .filter((f) => /\.(mp3|ogg)$/i.test(String(f.name || '')))
        .filter((f) => !Number(f.size) || Number(f.size) <= (opts.maxBytes || MAX_BYTES))
        .filter((f) => { const s = parseLength(f.length); return !s || (s >= MIN_SECONDS && s <= MAX_SECONDS); });
      if (!files.length) throw new Error('no mp3/ogg within the caps in that item');
      // An album whose title matches is not enough: with several tracks,
      // the FILE itself must match, or ARIES would post a random track.
      const creator = Array.isArray(d.creator) ? d.creator.join(' ') : String(d.creator || '');
      const scored = files.map((f) => ({
        f, score: relevanceScore(query, f.title || String(f.name).replace(/\.[a-z0-9]+$/i, ''), `${creator} ${d.title || ''}`),
      })).filter((r) => r.score !== null).sort((a, b) => b.score - a.score);
      const pick = scored.length ? scored[0].f : (files.length === 1 ? files[0] : null);
      if (!pick) throw new Error('that item has several tracks and none strictly matches');
      const filePath = String(pick.name).split('/').map(encodeURIComponent).join('/');
      const got = await fetchAudio(`${ARCHIVE}/download/${encodeURIComponent(d.identifier)}/${filePath}`,
        opts, { expectExt: path.extname(pick.name).slice(1).toLowerCase() });
      return {
        buffer: got.buffer, ext: got.ext, mimetype: got.mimetype,
        title: String(pick.title || d.title || query),
        artist: creator,
        duration: parseLength(pick.length),
        thumbnail: '',
        source: 'Internet Archive (Creative Commons / public domain)',
        license: String(d.licenseurl || ''),
      };
    } catch (err) {
      if (err && err.stopped) throw err;
      last = err;
    }
  }
  throw last || new Error('Archive download failed');
}

async function fromYtDlp(query, opts, timeoutMs = 90000) {
  if (typeof opts.ytDlp !== 'function') throw new Error('yt-dlp path not available');
  const ctl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) throw stoppedError();
    opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  if (timer.unref) timer.unref();
  try {
    const song = await Promise.race([
      opts.ytDlp(query, { signal: ctl.signal, onChild: opts.onChild }),
      new Promise((_, reject) => ctl.signal.addEventListener('abort',
        () => reject(new Error(timedOut ? 'yt-dlp timed out' : 'stopped')), { once: true })),
    ]);
    if (!song || !song.buffer || song.buffer.length < MIN_BYTES) throw new Error('yt-dlp came back empty');
    return { thumbnail: '', artist: '', duration: 0, ...song, source: song.source || (isUrl(query) ? 'your link (yt-dlp)' : 'YouTube') };
  } catch (err) {
    if (opts.signal && opts.signal.aborted) throw stoppedError();
    if (timedOut) throw new Error(`yt-dlp timed out after ${Math.round(timeoutMs / 1000)}s`);
    throw err;
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
}

/* --------------------------- the chain --------------------------- */

const SEND_FILE = 'Send the audio file and reply .circlepost, or send a direct audio/SoundCloud/Audius link.';

function plainFailure(message, attempts, extra = {}) {
  return Object.assign(new Error(message), { userMessage: message, attempts, ...extra });
}

const attemptOf = (source, err) => ({
  source,
  // Classified, never the raw yt-dlp text (no cookie instructions, ever).
  error: isBotBlock(err) ? 'YouTube bot check' : String((err && err.message) || err).slice(0, 160),
});

/**
 * downloadSong(query, { signal, onChild, ytDlp, fetchImpl, cacheDir,
 *   now, maxBytes, ytTimeoutMs })
 * -> { buffer, mimetype, ext, title, artist, duration, thumbnail,
 *      source, cached }  or throws an Error whose .userMessage is the
 *      plain sentence to show the user (.attempts stays internal).
 */
async function downloadSong(query, opts = {}) {
  const q = String(query || '').trim();
  if (!q) throw plainFailure('Tell me a song name or send a link.', []);
  const dir = opts.cacheDir || DEFAULT_CACHE_DIR;
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const key = cacheKey(q);
  const attempts = [];

  const cached = await cacheRead(dir, key);
  if (cached) return cached;
  throwIfStopped(opts.signal);

  const finish = async (song) => {
    const out = { cached: false, ...song };
    delete out.finalUrl;
    await cacheWrite(dir, key, out);
    return out;
  };

  if (isUrl(q)) {
    let url;
    try { url = validatePublicUrl(q); } catch (err) {
      throw plainFailure(`${err.message} ${SEND_FILE}`, [attemptOf('link', err)]);
    }
    const host = url.hostname.toLowerCase();
    const ext = path.extname(url.pathname).slice(1).toLowerCase();
    try {
      if (['mp3', 'm4a', 'ogg', 'wav', 'opus', 'flac'].includes(ext)) {
        return await finish(await fromDirectUrl(url, opts));
      }
      if (host === 'audius.co' || host.endsWith('.audius.co')) {
        return await finish(await fromAudiusUrl(url, opts));
      }
      const youtube = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(host);
      if (youtube && await youtubeBlockedUntil(dir, now)) {
        throw plainFailure(`YouTube is blocking this panel (bot check), so I did not try that link again. ${SEND_FILE}`,
          [{ source: 'YouTube', error: 'bot-block remembered' }], { youtubeBlocked: true });
      }
      await checkDns(url, opts); // yt-dlp never gets a private address either
      try {
        return await finish(await fromYtDlp(q, opts, opts.ytTimeoutMs || 120000));
      } catch (err) {
        if (youtube && isBotBlock(err)) {
          await rememberYoutubeBlock(dir, now);
          throw plainFailure(`YouTube is blocking this panel (bot check) — no cookies or sign-in tricks, so that link cannot work from here right now. ${SEND_FILE}`,
            [attemptOf('YouTube', err)], { youtubeBlocked: true });
        }
        throw err;
      }
    } catch (err) {
      if (err && (err.stopped || err.userMessage)) throw err;
      throw plainFailure(`Could not get audio from that link (${attemptOf('link', err).error}). ${SEND_FILE}`,
        [attemptOf('link', err)]);
    }
  }

  // Search by name.
  let blocked = Boolean(await youtubeBlockedUntil(dir, now));
  if (blocked) {
    attempts.push({ source: 'YouTube', error: 'bot-block remembered, skipped' });
  } else if (typeof opts.ytDlp === 'function') {
    try {
      return await finish(await fromYtDlp(q, opts, opts.ytTimeoutMs || 90000));
    } catch (err) {
      if (err && err.stopped) throw err;
      attempts.push(attemptOf('YouTube', err));
      if (isBotBlock(err)) { blocked = true; await rememberYoutubeBlock(dir, now); }
    }
  }

  for (const [name, fn] of [['Audius', fromAudiusSearch], ['Internet Archive', fromArchiveSearch]]) {
    throwIfStopped(opts.signal);
    try {
      return await finish(await fn(q, opts));
    } catch (err) {
      if (err && err.stopped) throw err;
      attempts.push(attemptOf(name, err));
    }
  }

  const head = blocked
    ? "YouTube is blocking this panel (bot check) — tried Audius downloadable and Internet Archive licensed; no matching legal copy."
    : 'Could not get that song — tried YouTube, Audius downloadable and Internet Archive licensed; no matching legal copy.';
  throw plainFailure(
    `${head} Mainstream songs often aren't there. ${SEND_FILE}`,
    attempts, { youtubeBlocked: blocked });
}

module.exports = {
  downloadSong,
  _internals: {
    cacheKey, relevanceScore, queryTokens, validatePublicUrl, isPrivateIp, isBotBlock,
    parseLength, fromAudiusSearch, fromArchiveSearch, fromDirectUrl, fromAudiusUrl,
    rememberYoutubeBlock, youtubeBlockedUntil, MAX_BYTES, MAX_CACHE_FILES, BLOCK_MS,
    _clearBlockMemoryForTests: () => blockMemory.clear(),
  },
};
