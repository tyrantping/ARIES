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
 *   4. Request Host header (x-forwarded-host || host) — the most reliable
 *      on panels behind a proxy; the dashboard remembers the first
 *      non-localhost Host it sees and re-logs it.
 *   5. Panel port env (SERVER_PORT / ALLOCATED_PORT / PANEL_PORT) + LAN IP
 *   6. Fallback: http://localhost:<port> (plus the LAN IP variant in lanUrl)
 *
 * Never includes a password, API key or any secret in its output.
 * Pure functions of (env, port, req) — no network, no side effects.
 */

const os = require('node:os');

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
  const h = String(host).trim().toLowerCase().split(':')[0];
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h === '';
}

/**
 * Panel port: if PORT is set use it, otherwise SERVER_PORT /
 * ALLOCATED_PORT / PANEL_PORT. Returns a number or null.
 */
function detectPanelPort(env) {
  const e = env || process.env;
  // Do NOT use || here: port 0 (ephemeral) is valid and falsy.
  for (const name of ['PORT', ...PANEL_PORT_VARS]) {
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

  // 3. Panel IP env + port.
  for (const name of PANEL_IP_VARS) {
    if (e[name]) {
      const ip = String(e[name]).trim();
      const url = `http://${ip}:${p}`;
      return { url, lanUrl, port: p, host: `${ip}:${p}`, source: name };
    }
  }

  // 4. Request Host header (non-loopback only — localhost adds nothing).
  const reqHost = hostFromReq(req);
  if (reqHost && !isLoopbackHost(reqHost.host)) {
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

module.exports = {
  resolvePublicUrl,
  detectPanelPort,
  resolvedPort,
  lanIp,
  isLoopbackHost,
  stripTrailingSlash,
};
