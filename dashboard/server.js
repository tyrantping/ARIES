'use strict';

/**
 * dashboard/server.js — ARIES MD web dashboard.
 *
 * Self-contained Express app. No external CDN JS/CSS — the frontend in
 * dashboard/public/ is all local. Secrets are never logged or returned.
 *
 * Wiring (index.js):
 *   const { createServer } = require('./dashboard/server');
 *   const dash = createServer({ config, db, pluginLoader, updateManager, logger });
 *   // dash.setConnectionState('open' | 'connecting' | 'close' | 'unknown')
 *   // dash.setPairingState({ status: 'code', code: '1234-5678', qrText: '...', identity: 'Chrome (Ubuntu)' })
 *   // await dash.ready  -> resolves to the actual listening port (PORT=0 supported)
 *   // await dash.close() -> stop the server (tests / shutdown)
 *
 * Auth: POST /api/login { password } compared timing-safely against
 * DASHBOARD_PASS (env only, via config). Success sets an httpOnly session
 * cookie; the token lives only in memory with a 12h expiry.
 *
 * The dashboard never serves session files, passwords, or API keys.
 * GET /api/pairing returns the live code only while a pairing is in
 * progress, only to an authenticated caller, with Cache-Control: no-store.
 *
 * PUBLIC PAIRING PAGE (no login): GET /pair serves a standalone page that
 * shows the live QR and lets the owner enter a phone number to get a
 * pairing code (GET /api/pair/state, POST /api/pair/code,
 * POST /api/pair/restart). These routes are only live while the bot is
 * NOT linked — once WhatsApp is linked they return "linked" and refuse to
 * issue anything, so a stranger who finds the URL cannot hijack a linked
 * bot. They are rate limited per IP.
 *
 * PUBLIC LANDING PAGE (no login): GET /public serves dashboard/public/
 * public.html with live public facts filled in (bot name, version, online
 * state, uptime, plugin/command counts, grouped command list) and
 * GET /api/public returns the same facts as JSON for the page's live
 * refresh. GET / stays the authed dashboard. Nothing secret is ever
 * rendered or returned here: no owner number, no credentials, no session
 * data, no API keys. The bot's own linked number is shown only if
 * index.js sets it via dash.setBotNumber().
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const express = require('express');
const {
  resolvePublicUrl,
  isPubliclyReachableHost,
  isAuthoritativeSource,
} = require('../lib/publicUrl');

let QRCode = null;
try {
  QRCode = require('qrcode');
} catch {
  QRCode = null; // QR is optional; pairing still works with the code alone.
}

const VERSION = '1.0.8';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const COOKIE_NAME = 'aries_session';
const LOGIN_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LIMIT_MAX = 10;

const PROJECT_ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const LOG_FILE = path.join(PROJECT_ROOT, 'data', 'logs.txt');
const DB_FILE = path.join(PROJECT_ROOT, 'data', 'aries.json');

function readPackageJson() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

/** Timing-safe string comparison via hashed buffers (equal length always). */
function passwordsEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

const SENSITIVE_VALUE_RE =
  /((?:api[_-]?key|password|passwd|secret|token|bearer)\s*[:=]\s*)([^\s,;}"']+)/gi;

/** Redact secret-looking values from a log line before it leaves the server. */
function redactLine(line) {
  return String(line).replace(SENSITIVE_VALUE_RE, '$1[REDACTED]');
}

function identityLabelFor(config) {
  const browser = String((config && config.WA_BROWSER) || 'web').toLowerCase();
  return browser === 'android' ? 'Android (13)' : 'Chrome (Ubuntu)';
}

/** Statuses in which a live pairing code / QR may be shown (and only then). */
function pairingInProgress(status) {
  return status === 'code' || status === 'qr' || status === 'retrying' || status === 'waiting' || status === 'in-progress';
}

function createServer(deps, options) {
  const d = deps || {};
  const config = d.config || {};
  const db = d.db || null;
  const pluginLoader = d.pluginLoader || null;
  const updateManager = d.updateManager || null;
  const logger = d.logger || console;
  const opts = options || {};

  const pkg = readPackageJson();
  const version = pkg.version || VERSION;
  const startedAt = Date.now();

  const log = (level, tag, msg) => {
    try {
      if (logger && typeof logger[level] === 'function') logger[level](tag, msg);
      else if (logger && typeof logger.info === 'function' && level !== 'info') logger.info(tag, msg);
    } catch { /* logging must never crash the dashboard */ }
  };

  // ---- mutable state set by the main app -------------------------------
  let connectionState = 'unknown';
  let pairingState = {
    status: 'idle', // idle | pending | code | waiting | linked | failed
    identityLabel: identityLabelFor(config),
    code: null,
    qrText: null,
    number: null,
    codeIssuedAt: null,
    error: null,
    updatedAt: new Date().toISOString(),
  };

  function setConnectionState(state) {
    connectionState = String(state || 'unknown');
  }
  function getConnectionState() {
    return connectionState;
  }
  function setPairingState(patch) {
    const p = patch || {};
    pairingState = {
      ...pairingState,
      ...p,
      identityLabel: p.identityLabel || p.identity || pairingState.identityLabel,
      updatedAt: new Date().toISOString(),
    };
    if (!pairingInProgress(pairingState.status)) {
      // Never retain a live code once pairing is no longer in progress.
      pairingState.code = null;
      pairingState.qrText = null;
      pairingState.number = null;
      pairingState.codeIssuedAt = null;
    }
  }
  function getPairingState() {
    return { ...pairingState };
  }

  // The bot's own linked number (its public WhatsApp identity), set by
  // index.js once WhatsApp links. Null until linked — and never the
  // owner's number, which is never shown on any public surface.
  let botNumber = null;
  function setBotNumber(number) {
    const digits = String(number || '').replace(/[^0-9]/g, '');
    botNumber = digits || null;
  }

  // ---- sessions (in-memory only) ---------------------------------------
  const sessions = new Map(); // token -> { expiresAt }
  const loginAttempts = new Map(); // ip -> { count, resetAt }

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [token, s] of sessions) {
      if (s.expiresAt <= now) sessions.delete(token);
    }
    for (const [ip, a] of loginAttempts) {
      if (a.resetAt <= now) loginAttempts.delete(ip);
    }
  }, 60 * 1000);
  if (cleanupTimer.unref) cleanupTimer.unref();

  function newSession(res, req) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { expiresAt: Date.now() + SESSION_TTL_MS });
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    const parts = [
      `${COOKIE_NAME}=${token}`,
      'HttpOnly',
      'Path=/',
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
      'SameSite=Lax',
    ];
    if (secure) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
    return token;
  }

  // ---- public URL: remember the first real (non-localhost) Host seen --
  // Panels put the dashboard behind a proxy; the Host header is the most
  // reliable public address. Remember it (never log secrets with it).
  let rememberedPublicUrl = null; // { url, source } — first real public Host seen
  let detectedPublicUrl = null; // { url, source } — set by index.js (public-IP lookup)
  let publicUrlListener = null;
  function getPublicUrl() {
    const resolved = resolvePublicUrl(process.env, actualPort || listenPort);
    // Env the owner / host set on purpose always wins.
    if (isAuthoritativeSource(resolved.source)) {
      return { url: resolved.url, source: resolved.source, port: resolved.port, host: resolved.host };
    }
    if (rememberedPublicUrl) return rememberedPublicUrl;
    if (detectedPublicUrl) return detectedPublicUrl;
    return { url: resolved.url, source: resolved.source, port: resolved.port, host: resolved.host };
  }
  function setDetectedPublicUrl(pub) {
    if (pub && pub.url) {
      detectedPublicUrl = { url: pub.url, source: pub.source || 'public-ip', port: pub.port, host: pub.host };
    }
  }
  function rememberPublicHost(req) {
    try {
      const resolved = resolvePublicUrl(process.env, actualPort || listenPort, req);
      if (resolved.source !== 'request-host') return;
      // Panel health checks / proxies hit us with loopback or private LAN
      // hosts — never remember those as "the public URL".
      if (!resolved.url || !isPubliclyReachableHost(resolved.host)) return;
      if (!rememberedPublicUrl || rememberedPublicUrl.url !== resolved.url) {
        rememberedPublicUrl = { url: resolved.url, source: 'request-host', port: resolved.port, host: resolved.host };
        if (typeof publicUrlListener === 'function') {
          try { publicUrlListener(rememberedPublicUrl); } catch { /* never crash on a listener */ }
        }
      }
    } catch { /* remembering must never break a request */ }
  }
  function setPublicUrlListener(fn) {
    publicUrlListener = typeof fn === 'function' ? fn : null;
  }

  function authMiddleware(req, res, next) {
    if (req.path === '/health' || req.path === '/api/login' || req.path === '/api/public-url' || req.path === '/api/public') return next();
    // Public pairing page API (guarded by link-state + rate limits instead).
    if (req.path.startsWith('/api/pair/')) return next();
    if (req.path.startsWith('/api/')) {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[COOKIE_NAME];
      const session = token && sessions.get(token);
      if (session && session.expiresAt > Date.now()) return next();
      if (session) sessions.delete(token);
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    return next();
  }

  function dbGet(key, fallback) {
    try {
      if (db && typeof db.get === 'function') return db.get(key, fallback);
    } catch { /* fall through */ }
    return fallback;
  }
  function togglesObject() {
    const t = dbGet('toggles', {});
    return t && typeof t === 'object' ? t : {};
  }
  function pluginStatusList() {
    try {
      if (pluginLoader && typeof pluginLoader.listStatus === 'function') {
        const list = pluginLoader.listStatus();
        return Array.isArray(list) ? list : [];
      }
    } catch { /* fall through */ }
    return [];
  }
  function commandCount() {
    try {
      if (pluginLoader && typeof pluginLoader.listCommands === 'function') {
        const cmds = pluginLoader.listCommands();
        if (Array.isArray(cmds)) return cmds.length;
      }
    } catch { /* fall through */ }
    return pluginStatusList().reduce((n, p) => n + (Array.isArray(p.commands) ? p.commands.length : 0), 0);
  }

  /** Escape a string for safe inclusion in server-rendered HTML. */
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  /** Short human uptime, e.g. "2h 5m", "3m 12s", "45s". */
  function formatUptime(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s % 60}s`;
    return `${s}s`;
  }

  function connectionLabel(state) {
    if (state === 'open') return 'Online';
    if (state === 'connecting') return 'Connecting…';
    if (state === 'close') return 'Offline';
    return 'Unknown';
  }

  /**
   * Public command list from the loader: enabled plugins only, grouped by
   * category (sorted), commands + aliases inside each group (sorted,
   * de-duplicated). Only public facts — name + description, no internals.
   */
  function publicCommandGroups() {
    const groups = new Map(); // category -> Map(name -> description)
    for (const p of pluginStatusList()) {
      if (p.enabled === false) continue;
      const category = String(p.category || 'general');
      if (!groups.has(category)) groups.set(category, new Map());
      const list = groups.get(category);
      const desc = String(p.description || '');
      for (const name of (Array.isArray(p.commands) ? p.commands : [])) {
        const n = String(name).toLowerCase();
        if (!list.has(n)) list.set(n, desc);
      }
      for (const alias of Object.keys(p.aliases || {})) {
        const n = String(alias).toLowerCase();
        if (!list.has(n)) list.set(n, desc);
      }
    }
    return [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([category, byName]) => ({
        category,
        commands: [...byName.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, description]) => ({ name, description })),
      }));
  }

  /** Server-rendered grouped command list HTML for the public page. */
  function renderPublicCommandsHtml(groups) {
    const prefix = escapeHtml(config.PREFIX || '.');
    if (!groups.length) return '<p class="muted">No commands loaded yet.</p>';
    return groups.map((g) => {
      const items = g.commands.map((c) => {
        const desc = c.description
          ? ` <span class="cmd-desc">${escapeHtml(c.description)}</span>` : '';
        return `<li><code>${prefix}${escapeHtml(c.name)}</code>${desc}</li>`;
      }).join('');
      return `<section class="cmd-group"><h3>${escapeHtml(g.category)}</h3>` +
        `<ul class="cmd-list">${items}</ul></section>`;
    }).join('');
  }
  function proposalsList(status) {
    try {
      if (updateManager && typeof updateManager.listProposals === 'function') {
        const list = updateManager.listProposals(status);
        return Array.isArray(list) ? list : [];
      }
      if (db && typeof db.listProposals === 'function') {
        const all = db.listProposals();
        return status ? all.filter((p) => p.status === status) : all;
      }
    } catch { /* fall through */ }
    return [];
  }
  function historyList() {
    try {
      if (updateManager && typeof updateManager.listHistory === 'function') return updateManager.listHistory();
      if (db && typeof db.listHistory === 'function') return db.listHistory();
    } catch { /* fall through */ }
    return [];
  }

  // ---- app -------------------------------------------------------------
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => { rememberPublicHost(req); next(); });
  app.use(authMiddleware);

  // Public assets (login page + dashboard UI). No CDN anywhere.
  app.use(express.static(PUBLIC_DIR));
  app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // ---- public landing page (no login) ------------------------------------
  // GET / is the authed dashboard (login + app), so the public page lives
  // at /public. The shell is static HTML in dashboard/public/public.html;
  // the server only fills in live public facts (version, state, uptime,
  // counts, command list) via {{TOKENS}} on each request, so the raw body
  // already contains them — no JavaScript needed to read the page. A
  // small script in the page refreshes the live numbers from /api/public.
  // Nothing secret is ever rendered here: no owner number, no credentials,
  // no session data, no API keys.
  let publicTemplateCache = null; // { mtimeMs, template }
  function publicTemplate() {
    const file = path.join(PUBLIC_DIR, 'public.html');
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return null;
    }
    if (publicTemplateCache && publicTemplateCache.mtimeMs === stat.mtimeMs) {
      return publicTemplateCache.template;
    }
    const template = fs.readFileSync(file, 'utf8');
    publicTemplateCache = { mtimeMs: stat.mtimeMs, template };
    return template;
  }

  app.get('/public', (req, res) => {
    const template = publicTemplate();
    if (template === null) {
      return res.status(500).send('Public page is not available.');
    }
    const groups = publicCommandGroups();
    const commandTotal = groups.reduce((n, g) => n + g.commands.length, 0);
    const uptimeSeconds = Math.floor((Date.now() - startedAt) / 1000);
    const botNumberRow = botNumber
      ? `<p><span class="kv-key">Bot number</span> <span class="kv-val" id="botNumber">+${escapeHtml(botNumber)}</span></p>`
      : '';
    const html = template
      .replaceAll('{{ARIES_BOT_NAME}}', escapeHtml(config.BOT_NAME || 'ARIES MD'))
      .replaceAll('{{ARIES_VERSION}}', escapeHtml(version))
      .replaceAll('{{ARIES_PREFIX}}', escapeHtml(config.PREFIX || '.'))
      .replaceAll('{{ARIES_STATE}}', escapeHtml(connectionLabel(connectionState)))
      .replaceAll('{{ARIES_STATE_CLASS}}', connectionState === 'open' ? 'ok' : (connectionState === 'connecting' ? 'warn' : 'bad'))
      .replaceAll('{{ARIES_UPTIME}}', escapeHtml(formatUptime(uptimeSeconds)))
      .replaceAll('{{ARIES_PLUGIN_COUNT}}', String(pluginStatusList().length))
      .replaceAll('{{ARIES_COMMAND_COUNT}}', String(commandTotal))
      .replaceAll('{{ARIES_BOT_NUMBER_ROW}}', botNumberRow)
      .replaceAll('{{ARIES_COMMANDS}}', renderPublicCommandsHtml(groups));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });


  // ---- public pairing page (no login) ------------------------------------
  // See the header comment: live only while the bot is NOT linked.
  let pairController = null; // { requestCode(number), restart() } from index.js
  function setPairController(ctrl) {
    pairController = ctrl && typeof ctrl === 'object' ? ctrl : null;
  }

  const pairLimits = new Map(); // `${bucket}:${ip}` -> { count, resetAt }
  function pairRateLimited(bucket, req, max) {
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    let a = pairLimits.get(key);
    if (!a || a.resetAt <= now) a = { count: 0, resetAt: now + 10 * 60 * 1000 };
    a.count += 1;
    pairLimits.set(key, a);
    return a.count > max;
  }

  let qrCache = { text: null, url: null };
  async function qrDataUrl(text) {
    if (!text || !QRCode) return null;
    if (qrCache.text === text) return qrCache.url;
    try {
      const url = await QRCode.toDataURL(text, { margin: 1, width: 320 });
      qrCache = { text, url };
      return url;
    } catch {
      return null;
    }
  }

  function maskedNumber(digits) {
    const d = String(digits || '').replace(/[^0-9]/g, '');
    if (!d) return null;
    if (d.length < 8) return '••••';
    return `+${d.slice(0, 3)}${'•'.repeat(Math.max(2, d.length - 7))}${d.slice(-4)}`;
  }

  app.get('/pair', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(PUBLIC_DIR, 'pair.html'));
  });

  app.get('/api/pair/state', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const state = getPairingState();
    const linked = state.status === 'linked' || connectionState === 'open';
    if (linked) {
      return res.json({
        status: 'linked',
        linked: true,
        connection: connectionState,
        botName: config.BOT_NAME || 'ARIES MD',
        identityLabel: state.identityLabel,
        updatedAt: state.updatedAt,
      });
    }
    const inProgress = pairingInProgress(state.status);
    res.json({
      status: state.status,
      linked: false,
      connection: connectionState,
      botName: config.BOT_NAME || 'ARIES MD',
      identityLabel: state.identityLabel,
      qr: inProgress ? await qrDataUrl(state.qrText) : null,
      code: inProgress ? (state.code || null) : null,
      codeIssuedAt: inProgress ? (state.codeIssuedAt || null) : null,
      number: inProgress && state.code ? maskedNumber(state.number) : null,
      error: state.error || null,
      canRequestCode: !!pairController,
      ownerHint: config.OWNER_NUMBER ? maskedNumber(config.OWNER_NUMBER) : null,
      publicUrl: getPublicUrl().url,
      updatedAt: state.updatedAt,
    });
  });

  app.post('/api/pair/code', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (pairRateLimited('code', req, 12)) {
      return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
    }
    const state = getPairingState();
    if (state.status === 'linked' || connectionState === 'open') {
      return res.status(409).json({ error: 'Already linked.', linked: true });
    }
    if (!pairController || typeof pairController.requestCode !== 'function') {
      return res.status(503).json({ error: 'Pairing is not ready yet — try again in a few seconds.' });
    }
    const number = req.body && req.body.number;
    try {
      const result = await pairController.requestCode(number, 'web');
      if (!result || result.ok === false) {
        return res.status(400).json({ error: (result && result.error) || 'Could not get a pairing code.' });
      }
      return res.json({ ok: true, code: result.code });
    } catch (err) {
      log('error', 'pairing', `Web pairing request failed: ${err && err.message}`);
      return res.status(500).json({ error: 'Could not get a pairing code. Try again.' });
    }
  });

  app.post('/api/pair/restart', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (pairRateLimited('restart', req, 8)) {
      return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
    }
    const state = getPairingState();
    if (state.status === 'linked' || connectionState === 'open') {
      return res.status(409).json({ error: 'Already linked.', linked: true });
    }
    if (!pairController || typeof pairController.restart !== 'function') {
      return res.status(503).json({ error: 'Pairing is not ready yet — try again in a few seconds.' });
    }
    try {
      await pairController.restart();
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({ error: 'Could not restart pairing.' });
    }
  });

  // ---- health (no auth, no secrets) ------------------------------------
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', version });
  });

  // ---- public URL (no auth, no secrets — like /health) ------------------
  // Lets the dashboard UI (and a panel user) find the clickable public
  // link even before logging in.
  app.get('/api/public-url', (req, res) => {
    const pub = getPublicUrl();
    res.json({ url: pub.url, source: pub.source, port: pub.port, host: pub.host || null });
  });

  // ---- public landing data (no auth, no secrets — like /health) ---------
  // Powers the live refresh on GET /public. Only safe, public facts:
  // bot name, version, online state, uptime, plugin/command counts and
  // the command list. Never: owner number, credentials, session data,
  // API keys.
  app.get('/api/public', (req, res) => {
    const groups = publicCommandGroups();
    res.json({
      botName: config.BOT_NAME || 'ARIES MD',
      version,
      connection: connectionState,
      online: connectionState === 'open',
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      plugins: { count: pluginStatusList().length },
      commands: {
        count: groups.reduce((n, g) => n + g.commands.length, 0),
        groups,
      },
      botNumber: botNumber,
      prefix: config.PREFIX || '.',
      timestamp: new Date().toISOString(),
    });
  });

  // ---- login -----------------------------------------------------------
  app.post('/api/login', (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const attempt = loginAttempts.get(ip) || { count: 0, resetAt: now + LOGIN_LIMIT_WINDOW_MS };
    if (attempt.resetAt <= now) {
      attempt.count = 0;
      attempt.resetAt = now + LOGIN_LIMIT_WINDOW_MS;
    }
    if (attempt.count >= LOGIN_LIMIT_MAX) {
      return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
    }
    attempt.count += 1;
    loginAttempts.set(ip, attempt);

    const password = req.body && req.body.password;
    const expected = config.DASHBOARD_PASS || process.env.DASHBOARD_PASS || '';
    if (!expected || !passwordsEqual(password, expected)) {
      log('warn', 'dashboard', `Login failed from ${ip}.`);
      return res.status(401).json({ error: 'Invalid password.' });
    }
    loginAttempts.delete(ip);
    newSession(res, req);
    return res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME]) sessions.delete(cookies[COOKIE_NAME]);
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`);
    return res.json({ ok: true });
  });

  // ---- status ----------------------------------------------------------
  app.get('/api/status', (req, res) => {
    const toggles = togglesObject();
    const plugins = pluginStatusList();
    const pub = getPublicUrl();
    res.json({
      botName: config.BOT_NAME || 'ARIES MD',
      version,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      connection: connectionState,
      publicUrl: pub.url,
      publicUrlSource: pub.source,
      plugins: {
        count: plugins.length,
        enabled: plugins.filter((p) => p.enabled !== false).length,
      },
      commands: commandCount(),
      // Effective owner (digits + source) and last EVOLVE discovery pass.
      owner: (() => {
        try {
          const { resolveEffectiveOwner } = require('../auth/owner');
          const eff = resolveEffectiveOwner(config, db);
          return eff ? { digits: eff.digits, source: eff.source } : { digits: null, source: null };
        } catch {
          return { digits: null, source: null };
        }
      })(),
      evolve: (() => {
        try {
          const last = updateManager && typeof updateManager.getLastDiscovery === 'function'
            ? updateManager.getLastDiscovery()
            : (db && typeof db.getValue === 'function' ? db.getValue('evolveDiscovery', null) : null);
          const pending = updateManager && typeof updateManager.listProposals === 'function'
            ? updateManager.listProposals('pending').length : null;
          return { lastDiscovery: last ? last.at : null, pendingProposals: pending };
        } catch {
          return { lastDiscovery: null, pendingProposals: null };
        }
      })(),
      toggles: {
        count: Object.keys(toggles).length,
        enabled: Object.entries(toggles).filter(([, v]) => v === true).map(([k]) => k),
      },
      prefix: config.PREFIX || '.',
      timestamp: new Date().toISOString(),
    });
  });

  // ---- settings (flags only — never secret values) ----------------------
  app.get('/api/settings', (req, res) => {
    res.json({
      botName: config.BOT_NAME || 'ARIES MD',
      prefix: config.PREFIX || '.',
      version,
      waBrowser: config.WA_BROWSER || 'web',
      identityLabel: identityLabelFor(config),
      maxDownloadMb: config.MAX_DOWNLOAD_MB || 50,
      evolveCheckIntervalHours: config.EVOLVE_CHECK_INTERVAL_HOURS || 24,
      // Effective owner: env OWNER_NUMBER wins, else the auto-detected
      // linked account. Digits only — never a secret.
      owner: (() => {
        try {
          const { resolveEffectiveOwner } = require('../auth/owner');
          const eff = resolveEffectiveOwner(config, db);
          return eff ? { digits: eff.digits, source: eff.source } : { digits: null, source: null };
        } catch {
          return { digits: null, source: null };
        }
      })(),
      ai: {
        provider: config.AI_PROVIDER || '',
        model: config.AI_MODEL || '',
        keySet: !!(config.AI_API_KEY || process.env.AI_API_KEY),
        baseUrlSet: !!(config.AI_BASE_URL || process.env.AI_BASE_URL),
      },
    });
  });

  // ---- plugins ---------------------------------------------------------
  app.get('/api/plugins', (req, res) => {
    const list = pluginStatusList();
    let errors = [];
    try {
      if (pluginLoader && typeof pluginLoader.getErrors === 'function') errors = pluginLoader.getErrors();
    } catch { /* ignore */ }
    res.json({ plugins: list, errors });
  });

  app.post('/api/plugins/:name/toggle', (req, res) => {
    const name = req.params.name;
    const enabled = req.body && req.body.enabled;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must be { enabled: boolean }.' });
    }
    try {
      if (pluginLoader && typeof pluginLoader.setEnabled === 'function') {
        const entry = pluginLoader.setEnabled(name, enabled);
        if (!entry) return res.status(404).json({ error: `No plugin named "${name}".` });
        return res.json({ name, enabled: !!entry.enabled });
      }
      if (db && typeof db.setToggle === 'function') {
        db.setToggle(`plugin:${name}`, enabled);
        if (pluginLoader && typeof pluginLoader.reload === 'function') pluginLoader.reload();
        return res.json({ name, enabled });
      }
      return res.status(503).json({ error: 'Plugin toggling is not available.' });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to toggle plugin.' });
    }
  });

  // ---- toggles ---------------------------------------------------------
  app.get('/api/toggles', (req, res) => {
    res.json({ toggles: togglesObject() });
  });

  app.post('/api/toggles', (req, res) => {
    const body = req.body || {};
    // Accept { name, enabled }, { key, value }, or a { name: boolean } map.
    const pairs = [];
    if (typeof body.name === 'string' && typeof body.enabled === 'boolean') {
      pairs.push([body.name, body.enabled]);
    } else if (typeof body.key === 'string' && typeof body.value === 'boolean') {
      pairs.push([body.key, body.value]);
    } else {
      for (const [k, v] of Object.entries(body)) {
        if (typeof v === 'boolean') pairs.push([k, v]);
      }
    }
    if (pairs.length === 0) {
      return res.status(400).json({ error: 'Body must be { name, enabled: boolean }.' });
    }
    if (!db || typeof db.setToggle !== 'function') {
      return res.status(503).json({ error: 'Toggle storage is not available.' });
    }
    const out = {};
    for (const [name, enabled] of pairs) {
      db.setToggle(name, enabled);
      out[name] = enabled;
    }
    return res.json({ toggles: out });
  });

  // ---- logs (redacted, last 100 lines) ----------------------------------
  app.get('/api/logs', (req, res) => {
    let lines = [];
    try {
      if (fs.existsSync(LOG_FILE)) {
        const text = fs.readFileSync(LOG_FILE, 'utf8');
        lines = text.split('\n').filter((l) => l.length > 0).slice(-100).map(redactLine);
      } else if (db && typeof db.getLogs === 'function') {
        lines = db.getLogs().slice(-100).map((e) => redactLine(
          typeof e === 'string' ? e : JSON.stringify(e)
        ));
      }
    } catch {
      lines = [];
    }
    res.json({ lines, count: lines.length });
  });

  // ---- diagnostics ------------------------------------------------------
  app.get('/api/diagnostics', (req, res) => {
    const deps = pkg.dependencies || {};
    let pluginErrors = [];
    try {
      if (pluginLoader && typeof pluginLoader.getErrors === 'function') pluginErrors = pluginLoader.getErrors();
    } catch { /* ignore */ }
    res.json({
      version,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      memory: process.memoryUsage(),
      connection: connectionState,
      versions: {
        baileys: deps['@whiskeysockets/baileys'] || 'unknown',
        express: deps.express || 'unknown',
        qrcode: deps.qrcode || 'unknown',
      },
      pluginErrors,
    });
  });

  // ---- pairing ----------------------------------------------------------
  // Never cached: the code is live only while pairing is in progress.
  app.get('/api/pairing', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const state = getPairingState();
    const inProgress = pairingInProgress(state.status);
    let qr = null;
    if (inProgress && state.qrText && QRCode) {
      try {
        qr = await QRCode.toDataURL(state.qrText);
      } catch {
        qr = null;
      }
    }
    res.json({
      status: state.status,
      identityLabel: state.identityLabel,
      code: inProgress ? (state.code || null) : null,
      qr,
      error: state.error || null,
      updatedAt: state.updatedAt,
    });
  });

  // ---- evolve -----------------------------------------------------------
  app.get('/api/evolve/proposals', (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json({
      version,
      pluginCount: pluginStatusList().length,
      proposals: proposalsList(status),
      history: historyList(),
      updatesAvailable: null, // placeholder: EVOLVE reports real updates when a check has run
      note: 'Updates are proposed by ARIES EVOLVE and only applied after owner approval.',
    });
  });

  function evolveErrorStatus(result) {
    const msg = (result && result.error) || '';
    if (/No proposal/i.test(msg)) return 404;
    if (/already/i.test(msg)) return 409;
    if (/expired/i.test(msg)) return 410;
    return 400;
  }

  app.post('/api/evolve/:id/approve', async (req, res) => {
    if (!updateManager || typeof updateManager.approveProposal !== 'function') {
      return res.status(503).json({ error: 'EVOLVE is not available.' });
    }
    const by = (req.body && req.body.by) || 'dashboard';
    const result = await updateManager.approveProposal(req.params.id, by);
    if (!result || result.ok === false) {
      return res.status(evolveErrorStatus(result)).json({ error: (result && result.error) || 'Approval failed.' });
    }
    return res.json({ ok: true, id: req.params.id });
  });

  app.post('/api/evolve/:id/reject', (req, res) => {
    if (!updateManager || typeof updateManager.rejectProposal !== 'function') {
      return res.status(503).json({ error: 'EVOLVE is not available.' });
    }
    const by = (req.body && req.body.by) || 'dashboard';
    const result = updateManager.rejectProposal(req.params.id, by);
    if (!result || result.ok === false) {
      return res.status(evolveErrorStatus(result)).json({ error: (result && result.error) || 'Rejection failed.' });
    }
    return res.json({ ok: true, id: req.params.id });
  });

  app.post('/api/evolve/:id/rollback', (req, res) => {
    if (!updateManager || typeof updateManager.rollbackProposal !== 'function') {
      return res.status(503).json({ error: 'EVOLVE is not available.' });
    }
    const result = updateManager.rollbackProposal(req.params.id);
    if (!result || result.ok === false) {
      return res.status(evolveErrorStatus(result)).json({ error: (result && result.error) || 'Rollback failed.' });
    }
    return res.json({ ok: true, id: req.params.id });
  });

  // ---- backup / restore --------------------------------------------------
  // Export only. Restore is deliberately manual: stop the bot, replace
  // data/aries.json with the exported file, restart. That avoids an
  // authenticated endpoint that can overwrite live state.
  app.get('/api/backup', (req, res) => {
    let payload;
    try {
      if (fs.existsSync(DB_FILE)) {
        payload = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      }
    } catch { /* fall through to built export */ }
    if (!payload) {
      payload = {
        exportedAt: new Date().toISOString(),
        version,
        botName: config.BOT_NAME || 'ARIES MD',
        toggles: togglesObject(),
        proposals: proposalsList(),
        history: historyList(),
      };
    }
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="aries-backup-${stamp}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  });

  // ---- errors / 404 -------------------------------------------------------
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });
  app.use((err, req, res, next) => {
    log('error', 'dashboard', `Request failed: ${err && err.message ? 'see server log' : 'unknown'}`);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: 'Internal error.' });
  });

  // ---- listen -------------------------------------------------------------
  const listenPort = opts.port !== undefined ? opts.port
    : (config.PORT !== undefined ? config.PORT : 3000);
  let server = null;
  let actualPort = listenPort === 0 ? null : listenPort;

  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });

  function close() {
    return new Promise((resolve) => {
      clearInterval(cleanupTimer);
      if (!server) return resolve();
      server.close(() => resolve());
    });
  }

  if (opts.listen === false) {
    resolveReady(null);
  } else {
    server = app.listen(listenPort, () => {
      try {
        actualPort = server.address().port;
      } catch { /* keep configured port */ }
      log('info', 'dashboard', `Dashboard listening on port ${actualPort}.`);
      resolveReady(actualPort);
    });
    server.on('error', (err) => {
      log('error', 'dashboard', `Dashboard failed to listen: ${err.code || 'error'}`);
      resolveReady(null);
    });
  }

  return {
    app,
    server,
    get port() { return actualPort; },
    ready,
    setConnectionState,
    getConnectionState,
    setPairingState,
    getPairingState,
    setBotNumber,
    getPublicUrl,
    setDetectedPublicUrl,
    setPublicUrlListener,
    setPairController,
    close,
  };
}

module.exports = { createServer };
