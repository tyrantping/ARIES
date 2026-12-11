'use strict';

/**
 * lib/publicUrl.js — resolve the public URL the dashboard is reachable at.
 *
 * Panels (bot-hosting.net, KataBump, Pterodactyl, Render, Railway, …)
 * give the bot a port and sometimes an IP/domain, but never tell the bot
 * its own public URL. Without it the user cannot reach the dashboard to
 * pair — the console only shows "listening on port 3000", which is not
 * clickable. This module resolves the best URL we can, in priority order:
 *
 *   1. Explicit env: PUBLIC_URL / APP_URL / DASHBOARD_URL / BASE_URL
 *   2. Host-provided env: RENDER_EXTERNAL_URL, RAILWAY_PUBLIC_DOMAIN,
 *      RAILWAY_STATIC_URL, KOYEB_PUBLIC_DOMAIN, FLY_APP_NAME, VERCEL_URL
 *   3. Panel IP env: SERVER_IP / PANEL_IP / HOST_IP / PUBLIC_IP + port
 *      (ignored when it is 0.0.0.0 / loopback / a private LAN address —
 *      Pterodactyl sets SERVER_IP to the bind address 0.0.0.0, which is
 *      not a reachable URL)
 *   4. Request Host header (x-forwarded-host || host) — the most reliable
 *      on panels behind a proxy; the dashboard remembers the first
 *      public Host it sees and re-logs it.
 *   5. resolvePublicUrlAsync() only: the machine's real public IP, looked
 *      up from a few IP-echo services (cached, can be disabled with
 *      DISABLE_IP_LOOKUP=1) + the allocated port.
 *   6. Panel port env + LAN IP (private — last resort)
 *   7. Fallback: http://localhost:<port> (plus the LAN IP variant in lanUrl)
 *
 * Never includes a password, API key or any secret in its output.
 * resolvePublicUrl() is a pure function of (env, port, req) — no network.
 * Only detectPublicIp() / resolvePublicUrlAsync() touch the network.
 */

const os = require('node:os');
const https = require('node:https');

const EXPLICIT_VARS = ['PUBLIC_URL', 'APP_URL', 'DASHBOARD_URL', 'BASE_URL'];
const PANEL_IP_VARS = ['SERVER_IP', 'PANEL_IP', 'HOST_IP', 'PUBLIC_IP'];
const PANEL_PORT_VARS = ['SERVER_PORT', 'ALLOCATED_PORT', 'PANEL_PORT'];

function stripTrailingSlash(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function parsePort(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = parseInt(String(value), 10);
  // 0 is valid: it means "pick an ephemeral port" (used by tests/dry-run).
  return Number.isFinite(n) && n >= 0 && n <= 65535 ? n : null;
}

/** First non-internal IPv4 address, or null. */
function lanIp() {
  try {
    const ifaces = os.networkInterfaces() || {};
    for (const addrs of Object.values(ifaces)) {
      for (const a of addrs || []) {
        if (a && a.family === 'IPv4' && !a.internal) return a.address;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function isLoopbackHost(host) {
  if (!host) return true;
  const raw = String(host).trim().toLowerCase();
  if (raw === '::1' || raw === '::' || raw === '[::1]' || raw === '[::]') return true;
  const h = raw.split(':')[0];
  return h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '';
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isIPv4(value) {
  const m = IPV4_RE.exec(String(value || '').trim());
  return !!m && m.slice(1).every((o) => Number(o) >= 0 && Number(o) <= 255);
}

/** RFC1918 / link-local / CGNAT / loopback / unspecified — not reachable from outside. */
function isPrivateIp(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = String(ip).trim().split('.').map(Number);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** Host part of "host:port" (IPv4 / hostname only). */
function bareHost(host) {
  return String(host || '').trim().replace(/^https?:\/\//i, '').split('/')[0].split(':')[0];
}

/** True when a host string could be opened from outside the machine. */
function isPubliclyReachableHost(host) {
  const h = bareHost(host);
  if (!h || isLoopbackHost(h)) return false;
  if (isIPv4(h)) return !isPrivateIp(h);
  return true; // a real hostname
}

/**
 * Panel port: the panel-allocated port (SERVER_PORT / ALLOCATED_PORT /
 * PANEL_PORT) wins over PORT. On a panel only the allocated port is
 * reachable from outside, and a PORT=3000 copied in from .env.example
 * would otherwise silently hide the dashboard. Without a panel port,
 * PORT is used. Returns a number or null.
 */
function detectPanelPort(env) {
  const e = env || process.env;
  // Do NOT use || here: port 0 (ephemeral) is valid and falsy.
  for (const name of [...PANEL_PORT_VARS, 'PORT']) {
    const p = parsePort(e[name]);
    if (p !== null) return p;
  }
  return null;
}

/** Effective port: PORT, else panel port, else 3000. (0 = ephemeral.) */
function resolvedPort(env) {
  const p = detectPanelPort(env);
  return p === null ? 3000 : p;
}

function ensureScheme(value, scheme) {
  const v = stripTrailingSlash(value);
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  return `${scheme || 'https'}://${v}`;
}

function hostFromReq(req) {
  if (!req) return null;
  const headers = req.headers || {};
  const host = headers['x-forwarded-host'] || headers.host || '';
  if (!host) return null;
  const proto = headers['x-forwarded-proto']
    || req.protocol
    || (String(host).includes('https') ? 'https' : 'http');
  const protocol = String(proto).split(',')[0].trim().toLowerCase() || 'http';
  return { host: String(host).trim(), protocol: protocol === 'https' ? 'https' : 'http' };
}

/**
 * Resolve the public URL.
 * @param {object} [env] - process.env by default
 * @param {number} [port] - effective port (falls back to resolvedPort(env))
 * @param {object} [req] - Express req (for Host header), optional
 * @returns {{ url: string, lanUrl: string|null, port: number, host: string|null, source: string }}
 */
function resolvePublicUrl(env, port, req) {
  const e = env || process.env;
  const p = parsePort(port) || resolvedPort(e);
  const lan = lanIp();
  const lanUrl = lan ? `http://${lan}:${p}` : null;

  // 1. Explicit env.
  for (const name of EXPLICIT_VARS) {
    if (e[name]) {
      const url = ensureScheme(e[name], 'https');
      return { url, lanUrl, port: p, host: url.replace(/^https?:\/\//, '').split('/')[0], source: name };
    }
  }

  // 2. Host-provided env.
  if (e.RENDER_EXTERNAL_URL) {
    const url = ensureScheme(e.RENDER_EXTERNAL_URL, 'https');
    return { url, lanUrl, port: p, host: url.replace(/^https?:\/\//, '').split('/')[0], source: 'RENDER_EXTERNAL_URL' };
  }
  for (const name of ['RAILWAY_PUBLIC_DOMAIN', 'RAILWAY_STATIC_URL', 'KOYEB_PUBLIC_DOMAIN']) {
    if (e[name]) {
      const url = ensureScheme(e[name], 'https');
      return { url, lanUrl, port: p, host: url.replace(/^https?:\/\//, '').split('/')[0], source: name };
    }
  }
  if (e.FLY_APP_NAME) {
    const url = `https://${String(e.FLY_APP_NAME).trim()}.fly.dev`;
    return { url, lanUrl, port: p, host: `${String(e.FLY_APP_NAME).trim()}.fly.dev`, source: 'FLY_APP_NAME' };
  }
  if (e.VERCEL_URL) {
    const url = ensureScheme(e.VERCEL_URL, 'https');
    return { url, lanUrl, port: p, host: url.replace(/^https?:\/\//, '').split('/')[0], source: 'VERCEL_URL' };
  }

  // 3. Panel IP env + port (skip 0.0.0.0 / loopback / private addresses —
  // Pterodactyl's SERVER_IP is the bind address, not a public one).
  for (const name of PANEL_IP_VARS) {
    if (e[name]) {
      const ip = String(e[name]).trim();
      if (!isPubliclyReachableHost(ip)) continue;
      const url = `http://${ip}:${p}`;
      return { url, lanUrl, port: p, host: `${ip}:${p}`, source: name };
    }
  }

  // 4. Request Host header (public hosts only — localhost / LAN add nothing).
  const reqHost = hostFromReq(req);
  if (reqHost && isPubliclyReachableHost(reqHost.host)) {
    const hasPort = /:\d+$/.test(reqHost.host);
    const url = hasPort
      ? `${reqHost.protocol}://${reqHost.host}`
      : (reqHost.protocol === 'https' || p === 443 ? `${reqHost.protocol}://${reqHost.host}` : `${reqHost.protocol}://${reqHost.host}:${p}`);
    return { url, lanUrl, port: p, host: reqHost.host, source: 'request-host' };
  }

  // 5. Panel port env present (no IP env) — LAN IP is the best we have.
  if (lan && (e.SERVER_PORT || e.ALLOCATED_PORT || e.PANEL_PORT)) {
    return { url: lanUrl, lanUrl, port: p, host: `${lan}:${p}`, source: 'LAN_IP' };
  }

  // 6. Fallback: localhost (+ LAN variant for the console).
  return { url: `http://localhost:${p}`, lanUrl, port: p, host: `localhost:${p}`, source: 'localhost' };
}

// ---- public IP lookup (network) -------------------------------------------

const IP_SERVICES = [
  'https://api.ipify.org',
  'https://ipv4.icanhazip.com',
  'https://checkip.amazonaws.com',
  'https://ifconfig.me/ip',
];
const IP_CACHE_MS = 10 * 60 * 1000;
let ipCache = null; // { ip, at }

function fetchText(url, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    try {
      const req = https.get(url, { headers: { 'User-Agent': 'aries-md' }, timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return done(null); }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; if (body.length > 256) req.destroy(); });
        res.on('end', () => done(body));
        res.on('error', () => done(null));
      });
      req.on('timeout', () => { req.destroy(); done(null); });
      req.on('error', () => done(null));
    } catch {
      done(null);
    }
  });
}

/**
 * Find this machine's public IPv4 address. Tries several IP-echo
 * services in turn; never throws; null when offline / disabled.
 * @param {object} [opts] - { env, timeoutMs, fetchText (test hook), force }
 */
async function detectPublicIp(opts) {
  const o = opts || {};
  const e = o.env || process.env;
  if (e.DISABLE_IP_LOOKUP === '1' || String(e.DISABLE_IP_LOOKUP).toLowerCase() === 'true') return null;
  if (!o.force && ipCache && Date.now() - ipCache.at < IP_CACHE_MS) return ipCache.ip;
  const getter = o.fetchText || fetchText;
  for (const svc of IP_SERVICES) {
    const text = await getter(svc, o.timeoutMs || 4000);
    const ip = String(text || '').trim();
    if (isIPv4(ip) && !isPrivateIp(ip)) {
      ipCache = { ip, at: Date.now() };
      return ip;
    }
  }
  return null;
}

/** Sources that were configured on purpose / by the host — never overridden. */
function isAuthoritativeSource(source) {
  return EXPLICIT_VARS.includes(source)
    || PANEL_IP_VARS.includes(source)
    || ['RENDER_EXTERNAL_URL', 'RAILWAY_PUBLIC_DOMAIN', 'RAILWAY_STATIC_URL', 'KOYEB_PUBLIC_DOMAIN', 'FLY_APP_NAME', 'VERCEL_URL'].includes(source);
}

/**
 * Like resolvePublicUrl(), but when nothing authoritative is configured it
 * looks up the machine's real public IP instead of settling for LAN /
 * localhost. Same return shape (source 'public-ip' when it was looked up).
 */
async function resolvePublicUrlAsync(env, port, req, opts) {
  const e = env || process.env;
  const base = resolvePublicUrl(e, port, req);
  if (isAuthoritativeSource(base.source) || base.source === 'request-host') return base;
  const ip = await detectPublicIp({ ...(opts || {}), env: e });
  if (!ip) return base;
  return { url: `http://${ip}:${base.port}`, lanUrl: base.lanUrl, port: base.port, host: `${ip}:${base.port}`, source: 'public-ip' };
}

module.exports = {
  resolvePublicUrl,
  resolvePublicUrlAsync,
  detectPublicIp,
  isAuthoritativeSource,
  isIPv4,
  isPrivateIp,
  isPubliclyReachableHost,
  detectPanelPort,
  resolvedPort,
  lanIp,
  isLoopbackHost,
  stripTrailingSlash,
};
