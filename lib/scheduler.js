'use strict';

/**
 * lib/scheduler.js — simple setInterval-based scheduler.
 * schedule(name, hours, fn), start/stop. Used by Evolve periodic checks.
 * No extra dependencies.
 */

const logger = require('./logger');

const jobs = new Map(); // name -> { hours, fn, timer, lastRun }

function schedule(name, hours, fn) {
  if (typeof fn !== 'function') throw new Error('scheduler: fn must be a function');
  if (!hours || hours <= 0) throw new Error('scheduler: hours must be > 0');
  stop(name);
  const job = { name, hours, fn, timer: null, lastRun: null };
  jobs.set(name, job);
  return job;
}

function start(name) {
  const job = jobs.get(name);
  if (!job) throw new Error(`scheduler: no job named "${name}"`);
  if (job.timer) return job; // already running
  const intervalMs = job.hours * 60 * 60 * 1000;
  job.timer = setInterval(() => {
    job.lastRun = new Date().toISOString();
    Promise.resolve()
      .then(() => job.fn())
      .catch((err) => logger.error('scheduler', `Job "${name}" failed: ${err.message}`));
  }, intervalMs);
  if (job.timer.unref) job.timer.unref();
  logger.info('scheduler', `Started job "${name}" (every ${job.hours}h)`);
  return job;
}

function startAll() {
  for (const name of jobs.keys()) start(name);
}

function stop(name) {
  const job = jobs.get(name);
  if (job && job.timer) {
    clearInterval(job.timer);
    job.timer = null;
  }
}

function stopAll() {
  for (const name of jobs.keys()) stop(name);
}

/** Run a job once immediately (used by tests / manual triggers). */
async function runNow(name) {
  const job = jobs.get(name);
  if (!job) throw new Error(`scheduler: no job named "${name}"`);
  job.lastRun = new Date().toISOString();
  return job.fn();
}

function listJobs() {
  return [...jobs.values()].map((j) => ({
    name: j.name,
    hours: j.hours,
    running: !!j.timer,
    lastRun: j.lastRun,
  }));
}

/* =====================================================================
 * Persistent one-off jobs + auto-status (ARIES MD 1.0.8).
 *
 * .schedule / .remind create one-off jobs stored in the ARIES DB
 * (top-level key 'schedulerJobs'), so they survive restarts.
 * Auto-status state (queue + daily post time) lives under 'autostatus'.
 * startScheduler(sock, db, config) reloads pending jobs on boot,
 * fires jobs that came due while the bot was down exactly once, and
 * re-arms the rest with Node timers. A 60-second ticker checks the
 * daily auto-status time (Africa/Nairobi wall clock).
 *
 * Timers/clock/fetch are injectable via opts for tests:
 *   { now, setTimeout, clearTimeout, setInterval, clearInterval, fetch }
 * ===================================================================== */

const TZ = 'Africa/Nairobi';
const JOBS_KEY = 'schedulerJobs';
const AUTOSTATUS_KEY = 'autostatus';
const MAX_ATTEMPTS = 5;
const RETRY_DELAY_MS = 5 * 60 * 1000;
const STATUS_IMAGE_MAX = 5 * 1024 * 1024;
const STATUS_VIDEO_MAX = 16 * 1024 * 1024;

const IMAGE_MIMES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'];
const VIDEO_MIMES = ['video/mp4', 'video/mpeg', 'video/quicktime', 'video/x-msvideo', 'video/webm', 'video/3gpp', 'video/x-matroska'];
const IMAGE_EXTS = /\.(jpe?g|png|webp|gif|bmp|tiff?)(\?.*)?$/i;
const VIDEO_EXTS = /\.(mp4|mov|avi|mkv|webm|3gp|flv|wmv)(\?.*)?$/i;

let persistent = null; // { sock, db, config, timers, nowFn, fetchFn, log, jobTimers, ticker }

function defaultDb() {
  return require('./database');
}

function logMsg(level, text) {
  try {
    if (persistent && persistent.log && typeof persistent.log[level] === 'function') {
      persistent.log[level]('scheduler', text);
      return;
    }
    logger[level]('scheduler', text);
  } catch { /* logging never breaks scheduling */ }
}

function newJobId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/* ---- time helpers (Africa/Nairobi wall clock) ---- */

/** "HH:MM" (24h) -> { h, m } or null. */
function parseHHMM(raw) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, m: min };
}

/** Nairobi wall-clock parts for an epoch-ms instant. */
function nairobiParts(ms) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const parts = fmt.formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const hour = get('hour') % 24; // en-GB can report midnight as 24
  return { year: get('year'), month: get('month'), day: get('day'), hour, minute: get('minute') };
}

/** Offset (ms) between the Nairobi wall clock and UTC at this instant. */
function nairobiOffsetMs(ms) {
  const p = nairobiParts(ms);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0);
  return wallAsUtc - Math.floor(ms / 60000) * 60000;
}

/** Epoch ms of the next occurrence of HH:MM in Nairobi time. */
function nextOccurrenceHHMM(hhmm, nowMs) {
  const parsed = parseHHMM(hhmm);
  if (!parsed) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  const off = nairobiOffsetMs(now);
  const p = nairobiParts(now);
  let target = Date.UTC(p.year, p.month - 1, p.day, parsed.h, parsed.m, 0) - off;
  if (target <= now) target += 24 * 60 * 60 * 1000;
  return target;
}

/** Current Nairobi wall clock as "HH:MM". */
function nairobiHHMM(ms) {
  const p = nairobiParts(ms == null ? Date.now() : ms);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** Current Nairobi wall clock as "YYYY-MM-DD" (for once-per-day dedupe). */
function nairobiDate(ms) {
  const p = nairobiParts(ms == null ? Date.now() : ms);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Parse a duration the user typed: bare number = minutes (RIOT .remind
 * semantics), or a suffixed value: 30s, 10m, 2h, 1d. Returns ms or null.
 */
function parseDurationToMs(raw) {
  if (raw == null) return null;
  const m = /^(\d+(?:\.\d+)?)\s*([smhd]?)$/.exec(String(raw).trim().toLowerCase());
  if (!m) return null;
  const n = Number(m[1]);
  const mult = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2] || 'm'];
  const ms = n * mult;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** "in 2h 15m" style human delay for confirmations. */
function formatDelay(ms) {
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'}`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

/* ---- persistent one-off jobs ---- */

/** Load all stored one-off jobs (array, sorted by dueAt). */
function loadJobs(db) {
  const store = db || defaultDb();
  const raw = store.get ? store.get(JOBS_KEY, []) : [];
  if (!Array.isArray(raw)) return [];
  return raw.filter((j) => j && typeof j.dueAt === 'number').sort((a, b) => a.dueAt - b.dueAt);
}

function saveJobs(db, jobs) {
  const store = db || defaultDb();
  if (store.set) store.set(JOBS_KEY, jobs);
  return jobs;
}

/**
 * Persist a one-off job and arm its timer when the scheduler is running.
 * job: { kind: 'message'|'reminder', to, text, dueAt, from? }
 * Returns the stored job (with id + createdAt).
 */
function addStoredJob(db, jobInput) {
  const store = db || defaultDb();
  const job = {
    id: newJobId(),
    kind: jobInput.kind || 'message',
    to: String(jobInput.to || ''),
    text: String(jobInput.text || ''),
    dueAt: Number(jobInput.dueAt),
    from: jobInput.from || null,
    createdAt: Date.now(),
    attempts: 0,
  };
  if (!job.to || !job.text || !Number.isFinite(job.dueAt)) {
    throw new Error('scheduler: job needs to, text and a numeric dueAt');
  }
  const jobs = loadJobs(store);
  jobs.push(job);
  saveJobs(store, jobs);
  armJob(job);
  return job;
}

/** Remove a stored job by id (and disarm its timer). Returns the removed job or null. */
function removeStoredJob(db, id) {
  const store = db || defaultDb();
  const jobs = loadJobs(store);
  const idx = jobs.findIndex((j) => j.id === id);
  if (idx === -1) return null;
  const [removed] = jobs.splice(idx, 1);
  saveJobs(store, jobs);
  disarmJob(id);
  return removed;
}

/** Stored jobs, optionally filtered by kind and/or sender. */
function listStoredJobs(db, filter) {
  const f = filter || {};
  return loadJobs(db).filter((j) => {
    if (f.kind && j.kind !== f.kind) return false;
    if (f.from && j.from !== f.from) return false;
    return true;
  });
}

function armJob(job) {
  if (!persistent) return;
  disarmJob(job.id);
  const delay = Math.max(0, job.dueAt - persistent.nowFn());
  const t = persistent.timers.setTimeout(() => {
    persistent.jobTimers.delete(job.id);
    fireStoredJob(job).catch((err) => logMsg('error', `Job ${job.id} failed: ${err.message}`));
  }, delay);
  if (t && typeof t.unref === 'function') t.unref();
  persistent.jobTimers.set(job.id, t);
}

function disarmJob(id) {
  if (!persistent) return;
  const t = persistent.jobTimers.get(id);
  if (t) {
    persistent.timers.clearTimeout(t);
    persistent.jobTimers.delete(id);
  }
}

/**
 * Deliver one stored job. On success it is deleted. On failure it is
 * kept, retried after RETRY_DELAY_MS, and dropped after MAX_ATTEMPTS.
 */
async function fireStoredJob(job) {
  const store = persistent ? persistent.db : defaultDb();
  const sock = persistent ? persistent.sock : null;
  if (!sock) {
    logMsg('warn', `No socket — job ${job.id} left queued.`);
    return { ok: false, reason: 'no socket' };
  }
  try {
    const prefix = job.kind === 'reminder' ? '⏰ *ARIES REMINDER*\n\n' : '';
    await sock.sendMessage(job.to, { text: `${prefix}${job.text}` });
    const jobs = loadJobs(store).filter((j) => j.id !== job.id);
    saveJobs(store, jobs);
    logMsg('info', `Fired ${job.kind} job ${job.id} to ${job.to}.`);
    return { ok: true };
  } catch (err) {
    logMsg('warn', `Job ${job.id} delivery failed (${err.message}) — attempt ${(job.attempts || 0) + 1}/${MAX_ATTEMPTS}.`);
    const jobs = loadJobs(store);
    const kept = jobs.find((j) => j.id === job.id);
    if (!kept) return { ok: false, reason: err.message };
    kept.attempts = (kept.attempts || 0) + 1;
    if (kept.attempts >= MAX_ATTEMPTS) {
      saveJobs(store, jobs.filter((j) => j.id !== job.id));
      return { ok: false, reason: err.message, dropped: true };
    }
    kept.dueAt = persistent.nowFn() + RETRY_DELAY_MS;
    saveJobs(store, jobs);
    armJob(kept);
    return { ok: false, reason: err.message, retried: true };
  }
}

/** Fire every stored job that is already due (used on boot). Returns fired count. */
async function fireDueJobs(sock, db) {
  const store = db || defaultDb();
  const now = Date.now();
  const jobs = loadJobs(store);
  let fired = 0;
  for (const job of jobs) {
    if (job.dueAt > now) continue;
    // Temporarily bind the socket so fireStoredJob can deliver.
    const prev = persistent;
    if (!prev) persistent = { sock, db: store, nowFn: Date.now, timers: { setTimeout, clearTimeout, setInterval, clearInterval }, jobTimers: new Map(), log: logger };
    try {
      const res = await fireStoredJob(job);
      if (res.ok) fired += 1;
    } finally {
      if (!prev) persistent = null;
    }
  }
  return fired;
}

/* ---- auto-status ---- */

/** { queue: [{url, caption, addedAt}], time: 'HH:MM'|null, lastPostAt: ms|null } */
function getAutostatus(db) {
  const store = db || defaultDb();
  const raw = store.get ? store.get(AUTOSTATUS_KEY, null) : null;
  if (raw && typeof raw === 'object') {
    return { queue: Array.isArray(raw.queue) ? raw.queue : [], time: raw.time || null, lastPostAt: raw.lastPostAt || null };
  }
  return { queue: [], time: null, lastPostAt: null };
}

function saveAutostatus(db, state) {
  const store = db || defaultDb();
  if (store.set) store.set(AUTOSTATUS_KEY, state);
  return state;
}

function queueStatus(db, url, caption) {
  const state = getAutostatus(db);
  const item = { url: String(url), caption: String(caption || ''), addedAt: Date.now() };
  state.queue.push(item);
  saveAutostatus(db, state);
  return item;
}

function removeStatusAt(db, index) {
  const state = getAutostatus(db);
  if (index < 0 || index >= state.queue.length) return null;
  const [removed] = state.queue.splice(index, 1);
  saveAutostatus(db, state);
  return removed;
}

function clearStatusQueue(db) {
  const state = getAutostatus(db);
  const count = state.queue.length;
  state.queue = [];
  saveAutostatus(db, state);
  return count;
}

function setAutostatusTime(db, hhmm) {
  const parsed = parseHHMM(hhmm);
  if (!parsed) return null;
  const padded = `${String(parsed.h).padStart(2, '0')}:${String(parsed.m).padStart(2, '0')}`;
  const state = getAutostatus(db);
  state.time = padded;
  saveAutostatus(db, state);
  return padded;
}

/** Resolve the owner's JID for statusJidList / failure notices. */
function resolveOwnerJid(config, db, sock) {
  try {
    const owner = require('../auth/owner');
    if (owner && typeof owner.resolveEffectiveOwnerJid === 'function') {
      const jid = owner.resolveEffectiveOwnerJid(config || {}, db);
      if (jid) return jid;
    }
  } catch { /* fall through */ }
  try {
    const me = sock && sock.user && sock.user.id;
    if (me) return String(me).split(':')[0];
  } catch { /* ignore */ }
  return null;
}

/** Who can see an auto-status: known contacts, else group participants, always + owner. */
async function buildStatusJidList(sock, ownerJid) {
  const list = [];
  try {
    if (sock && sock.contacts) {
      for (const jid of Object.keys(sock.contacts)) {
        if (jid.endsWith('@s.whatsapp.net')) list.push(jid);
      }
    }
  } catch { /* ignore */ }
  if (!list.length && sock && typeof sock.groupFetchAllParticipating === 'function') {
    try {
      const chats = await sock.groupFetchAllParticipating();
      const seen = new Set();
      for (const g of Object.values(chats || {})) {
        for (const p of g.participants || []) {
          if (p.id && p.id.endsWith('@s.whatsapp.net')) seen.add(p.id);
        }
      }
      list.push(...seen);
    } catch { /* ignore */ }
  }
  if (ownerJid) list.push(ownerJid);
  return [...new Set(list)];
}

function detectMediaType(contentType, url, buf) {
  const ct = String(contentType || '').toLowerCase().split(';')[0].trim();
  if (IMAGE_MIMES.includes(ct) || ct.startsWith('image/')) return 'image';
  if (VIDEO_MIMES.includes(ct) || ct.startsWith('video/')) return 'video';
  if (IMAGE_EXTS.test(url || '')) return 'image';
  if (VIDEO_EXTS.test(url || '')) return 'video';
  if (buf && buf.length >= 12) {
    const h = buf.subarray(0, 12);
    if (h[0] === 0xFF && h[1] === 0xD8 && h[2] === 0xFF) return 'image'; // JPEG
    if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4E && h[3] === 0x47) return 'image'; // PNG
    if (h[0] === 0x47 && h[1] === 0x49 && h[2] === 0x46) return 'image'; // GIF
    if (h[0] === 0x52 && h[1] === 0x49 && h[2] === 0x46 && h[3] === 0x46
      && h[8] === 0x57 && h[9] === 0x45 && h[10] === 0x42 && h[11] === 0x50) return 'image'; // WEBP
    if (h[4] === 0x66 && h[5] === 0x74 && h[6] === 0x79 && h[7] === 0x70) return 'video'; // ftyp (MP4/MOV/3GP)
    if (h[0] === 0x1A && h[1] === 0x45 && h[2] === 0xDF && h[3] === 0xA3) return 'video'; // MKV/WEBM
  }
  return null;
}

/**
 * Post the next queued status item (round-robin: it goes to the back of
 * the queue on success, stays put on failure). Works standalone —
 * startScheduler is not required. Returns { ok, mediaType, size, reached }
 * or { ok: false, error }.
 */
async function postNextStatus(sock, db, config, opts) {
  const o = opts || {};
  const store = db || defaultDb();
  const fetchFn = o.fetch || globalThis.fetch;
  const state = getAutostatus(store);
  if (!state.queue.length) return { ok: false, error: 'Status queue is empty.' };
  const item = state.queue[0];
  const ownerJid = resolveOwnerJid(config, store, sock);
  try {
    if (typeof fetchFn !== 'function') throw new Error('fetch is not available on this host.');
    const res = await fetchFn(item.url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(40000),
      headers: { 'User-Agent': 'ARIES-MD/1.0.8 (auto-status)' },
    });
    if (!res.ok) throw new Error(`Media fetch failed: HTTP ${res.status}`);
    const contentType = (res.headers && typeof res.headers.get === 'function')
      ? res.headers.get('content-type') || '' : '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 100) throw new Error(`Response too small (${buf.length} bytes) — the link may be broken or expired.`);
    const mediaType = detectMediaType(contentType, item.url, buf);
    if (!mediaType) throw new Error(`Cannot tell if this is an image or video (Content-Type: "${contentType || 'not set'}"). Re-upload it so the link has a proper extension.`);
    const max = mediaType === 'image' ? STATUS_IMAGE_MAX : STATUS_VIDEO_MAX;
    if (buf.length > max) {
      throw new Error(`${mediaType === 'image' ? 'Image' : 'Video'} is ${(buf.length / 1048576).toFixed(1)} MB — max ${max / 1048576} MB for status.`);
    }
    const statusJidList = await buildStatusJidList(sock, ownerJid);
    await sock.sendMessage(
      'status@broadcast',
      {
        [mediaType]: buf,
        caption: item.caption || '',
        ...(mediaType === 'image' ? { jpegThumbnail: buf.subarray(0, 10000) } : {}),
      },
      { statusJidList, backgroundColor: '#000000' }
    );
    // Success: rotate to the back of the queue and record the post.
    state.queue.push(state.queue.shift());
    state.lastPostAt = o.now ? o.now() : Date.now();
    saveAutostatus(store, state);
    logMsg('info', `Auto-status posted (${mediaType}, ${(buf.length / 1048576).toFixed(2)} MB) to ${statusJidList.length} contact(s).`);
    return { ok: true, mediaType, size: buf.length, reached: statusJidList.length, url: item.url, caption: item.caption || '' };
  } catch (err) {
    logMsg('error', `Auto-status post failed: ${err.message}`);
    if (ownerJid && sock) {
      try {
        await sock.sendMessage(ownerJid, { text: `❌ *Auto-Status Failed!*\n\n🔗 URL: ${item.url}\n❗ Error: ${err.message}` });
      } catch { /* owner notice is best-effort */ }
    }
    return { ok: false, error: err.message };
  }
}

/**
 * One tick of the daily auto-status check. Posts when the Nairobi wall
 * clock matches the stored time and nothing was posted for that time
 * today yet (so a missed post while the bot was down is skipped — the
 * queue item simply posts at the next scheduled time).
 */
async function maybePostAutostatus(sock, db, config, opts) {
  const o = opts || {};
  const store = db || defaultDb();
  const now = o.now ? o.now() : Date.now();
  const state = getAutostatus(store);
  if (!state.time || !state.queue.length) return { posted: false };
  if (nairobiHHMM(now) !== state.time) return { posted: false };
  if (state.lastPostAt && nairobiDate(state.lastPostAt) === nairobiDate(now)
    && nairobiHHMM(state.lastPostAt) === state.time) {
    return { posted: false, reason: 'already posted today' };
  }
  const res = await postNextStatus(sock, store, config, o);
  return { posted: res.ok, ...res };
}

/* ---- lifecycle ---- */

/**
 * Start the persistent scheduler. Reloads stored jobs, fires jobs that
 * came due while the bot was down exactly once, re-arms the rest, and
 * starts the 60-second auto-status ticker. Idempotent: calling it again
 * stops the previous timers first. Returns a controller.
 */
async function startScheduler(sock, db, config, opts) {
  const o = opts || {};
  stopScheduler();
  const store = db || defaultDb();
  const timers = o.timers || { setTimeout, clearTimeout, setInterval, clearInterval };
  persistent = {
    sock,
    db: store,
    config: config || {},
    timers,
    nowFn: o.now || Date.now,
    fetchFn: o.fetch || globalThis.fetch,
    log: o.logger || logger,
    jobTimers: new Map(),
    ticker: null,
  };
  const now = persistent.nowFn();
  const jobs = loadJobs(store);
  let missed = 0;
  for (const job of jobs) {
    if (job.dueAt <= now) {
      // Due while the bot was down: fire once, now, instead of dropping it.
      const res = await fireStoredJob(job);
      if (res.ok) missed += 1;
    } else {
      armJob(job);
    }
  }
  if (missed) logMsg('info', `Fired ${missed} job(s) that came due while the bot was down.`);
  persistent.ticker = timers.setInterval(() => {
    maybePostAutostatus(sock, store, config || {}, { fetch: persistent.fetchFn, now: persistent.nowFn })
      .catch((err) => logMsg('error', `Auto-status tick failed: ${err.message}`));
  }, 60000);
  if (persistent.ticker && typeof persistent.ticker.unref === 'function') persistent.ticker.unref();
  logMsg('info', `Persistent scheduler started (${loadJobs(store).length} pending job(s), auto-status ${getAutostatus(store).time || 'not set'}).`);
  return {
    stop: stopScheduler,
    list: () => loadJobs(store),
    add: (jobInput) => addStoredJob(store, jobInput),
    remove: (id) => removeStoredJob(store, id),
    fireDue: () => fireDueJobs(sock, store),
    postNextStatus: (postOpts) => postNextStatus(sock, store, config || {}, postOpts || { fetch: persistent.fetchFn }),
    maybePostAutostatus: (tickOpts) => maybePostAutostatus(sock, store, config || {}, tickOpts || {}),
  };
}

/** Stop all persistent-scheduler timers. Safe to call when not started. */
function stopScheduler() {
  if (!persistent) return;
  for (const t of persistent.jobTimers.values()) {
    try { persistent.timers.clearTimeout(t); } catch { /* ignore */ }
  }
  persistent.jobTimers.clear();
  if (persistent.ticker) {
    try { persistent.timers.clearInterval(persistent.ticker); } catch { /* ignore */ }
  }
  persistent = null;
}

function _resetForTests() {
  stopScheduler();
  jobs.clear();
}

module.exports = { schedule, start, startAll, stop, stopAll, runNow, listJobs, startScheduler, stopScheduler, addStoredJob, removeStoredJob, listStoredJobs, loadJobs, saveJobs, fireStoredJob, fireDueJobs, getAutostatus, saveAutostatus, queueStatus, removeStatusAt, clearStatusQueue, setAutostatusTime, postNextStatus, maybePostAutostatus, buildStatusJidList, detectMediaType, parseHHMM, parseDurationToMs, nextOccurrenceHHMM, nairobiHHMM, nairobiDate, nairobiParts, formatDelay, _resetForTests };

