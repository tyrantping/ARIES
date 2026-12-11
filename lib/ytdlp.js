'use strict';

/**
 * lib/ytdlp.js — yt-dlp auto-provisioning (no API key needed).
 *
 * Downloads on panels fail when yt-dlp is not installed, and panel users
 * cannot install system packages. So ARIES provisions yt-dlp itself:
 *   1. Use a system `yt-dlp` if one is already on PATH.
 *   2. Else use a bundled standalone binary in data/bin/yt-dlp if it
 *      already exists and runs.
 *   3. Else download the standalone Linux binary from the official
 *      yt-dlp GitHub releases ("latest/download/yt-dlp_linux") into
 *      data/bin/yt-dlp, chmod 0755, and verify `yt-dlp --version`.
 *   4. If that fails (no network, blocked host), return a clear error —
 *      never a fake file, never a fake download.
 *
 * Env overrides (tests / advanced hosts):
 *   YTDLP_PATH — use this exact binary, skip auto-provisioning.
 *   YTDLP_BIN_DIR — directory for the bundled binary (default data/bin).
 *   YTDLP_DOWNLOAD_URL — override the download URL.
 *
 * Only the standalone yt-dlp release binary is ever downloaded, from
 * github.com/yt-dlp/yt-dlp. No other URL is fetched.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const logger = require('./logger');

const DEFAULT_DOWNLOAD_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';

function binDir() {
  return process.env.YTDLP_BIN_DIR || path.join(__dirname, '..', 'data', 'bin');
}

function binPath() {
  const name = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  return path.join(binDir(), name);
}

function execFileAsync(file, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs || 15000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function binaryWorks(file) {
  try {
    const { stdout } = await execFileAsync(file, ['--version'], 15000);
    const version = stdout.trim().split('\n')[0].trim();
    return version ? { ok: true, version } : { ok: false };
  } catch {
    return { ok: false };
  }
}

function downloadFile(url, dest, redirectsLeft) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'ARIES-MD/1.0.7 (yt-dlp auto-provision)' },
      timeout: 60000,
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        if ((redirectsLeft || 0) <= 0) {
          res.resume();
          return reject(new Error('Too many redirects while downloading yt-dlp.'));
        }
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return downloadFile(next, dest, (redirectsLeft || 3) - 1).then(resolve, reject);
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error(`yt-dlp download failed (HTTP ${status}).`));
      }
      const out = fs.createWriteStream(dest, { mode: 0o755 });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', (err) => reject(err));
      res.on('error', (err) => reject(err));
    });
    req.on('timeout', () => req.destroy(new Error('yt-dlp download timed out.')));
    req.on('error', (err) => reject(err));
  });
}

let inFlight = null; // single-flight promise for ensureYtDlp()
let cached = null; // { path, version, source } once resolved

/**
 * Resolve a working yt-dlp binary, auto-provisioning it if needed.
 * @param {object} [opts] - { download?: boolean, _downloadFn?: (url, dest) => Promise }
 * @returns {Promise<{ ok: boolean, path?: string, version?: string, source?: string, error?: string }>}
 */
async function ensureYtDlp(opts) {
  const o = opts || {};
  if (cached) return cached;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    // 0. Explicit override wins (tests / hosts with their own binary).
    if (process.env.YTDLP_PATH) {
      const p = process.env.YTDLP_PATH;
      const check = await binaryWorks(p);
      if (check.ok) {
        cached = { ok: true, path: p, version: check.version, source: 'env' };
        return cached;
      }
      return { ok: false, error: `YTDLP_PATH is set but ${p} does not run as yt-dlp.` };
    }
    // 1. System yt-dlp.
    const sys = await binaryWorks('yt-dlp');
    if (sys.ok) {
      cached = { ok: true, path: 'yt-dlp', version: sys.version, source: 'system' };
      return cached;
    }
    // 2. Bundled binary already on disk.
    const bundled = binPath();
    if (fs.existsSync(bundled)) {
      try { fs.chmodSync(bundled, 0o755); } catch { /* ignore */ }
      const check = await binaryWorks(bundled);
      if (check.ok) {
        cached = { ok: true, path: bundled, version: check.version, source: 'bundled' };
        return cached;
      }
    }
    // 3. Download the standalone binary (unless the caller said not to).
    if (o.download === false) {
      return { ok: false, error: 'yt-dlp is not installed and auto-download is disabled.' };
    }
    try {
      fs.mkdirSync(binDir(), { recursive: true });
      const tmp = `${bundled}.tmp-${process.pid}`;
      const url = process.env.YTDLP_DOWNLOAD_URL || DEFAULT_DOWNLOAD_URL;
      const downloadFn = o._downloadFn || downloadFile;
      await downloadFn(url, tmp, 3);
      fs.renameSync(tmp, bundled);
      fs.chmodSync(bundled, 0o755);
      const check = await binaryWorks(bundled);
      if (!check.ok) {
        try { fs.unlinkSync(bundled); } catch { /* ignore */ }
        return { ok: false, error: 'The downloaded yt-dlp binary does not run on this host.' };
      }
      logger.info('ytdlp', `yt-dlp auto-installed (${check.version}) — downloads now work without an API key.`);
      cached = { ok: true, path: bundled, version: check.version, source: 'bundled' };
      return cached;
    } catch (err) {
      return {
        ok: false,
        error: `yt-dlp is not installed and could not be downloaded automatically (${err.message}). ` +
          'Install yt-dlp on the host (or set YTDLP_PATH) and restart — no API key is needed for downloads.',
      };
    }
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

/** Test helper: clear the cached resolution. */
function _resetForTests() {
  cached = null;
  inFlight = null;
}

module.exports = { ensureYtDlp, binDir, binPath, binaryWorks, DEFAULT_DOWNLOAD_URL, _resetForTests };
