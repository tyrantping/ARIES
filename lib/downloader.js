'use strict';

/**
 * lib/downloader.js — shared download helpers.
 * - validateUrl(url, allowedHosts)
 * - checkSizeLimit(bytes)
 * - temp dir data/tmp cleanup (files older than 1h)
 * - ytDlpAvailable() / downloadWithYtDlp(url, opts)
 * Never returns fake files: a missing tool or failed download is an error.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const logger = require('./logger');
const { config } = require('../config');
const { ensureYtDlp } = require('./ytdlp');

const TMP_DIR = path.join(__dirname, '..', 'data', 'tmp');
const TMP_MAX_AGE_MS = 60 * 60 * 1000; // 1h

let ytDlpCache = null; // { available: boolean, version: string|null, path: string|null, at: number }
const YTDLP_CACHE_TTL_MS = 10 * 60 * 1000;

/** Resolve the yt-dlp binary (system, bundled, or auto-downloaded). */
async function resolveYtDlp() {
  const res = await ensureYtDlp();
  return res;
}

function ensureTmpDir() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  return TMP_DIR;
}

/** Delete files in data/tmp older than 1 hour. Returns number removed. */
function cleanupTmp() {
  let removed = 0;
  try {
    ensureTmpDir();
    const now = Date.now();
    for (const name of fs.readdirSync(TMP_DIR)) {
      const full = path.join(TMP_DIR, name);
      try {
        const stat = fs.statSync(full);
        if (stat.isFile() && now - stat.mtimeMs > TMP_MAX_AGE_MS) {
          fs.unlinkSync(full);
          removed += 1;
        }
      } catch { /* skip unreadable entries */ }
    }
  } catch (err) {
    logger.warn('downloader', `tmp cleanup failed: ${err.message}`);
  }
  return removed;
}

/**
 * Validate a URL against an allow-list of hostnames.
 * @param {string} url
 * @param {string[]} allowedHosts - e.g. ['youtube.com', 'youtu.be']; suffix match
 * @returns {{ ok: boolean, reason?: string, parsed?: URL }}
 */
function validateUrl(url, allowedHosts) {
  if (!url || typeof url !== 'string') return { ok: false, reason: 'No URL provided.' };
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: 'Not a valid URL.' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, reason: 'Only http(s) URLs are allowed.' };
  }
  if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
    const host = parsed.hostname.toLowerCase();
    const allowed = allowedHosts.some(
      (h) => host === h.toLowerCase() || host.endsWith('.' + h.toLowerCase())
    );
    if (!allowed) return { ok: false, reason: `Host "${parsed.hostname}" is not allowed.` };
  }
  return { ok: true, parsed };
}

/** Check a byte size against the configured MAX_DOWNLOAD_MB. */
function checkSizeLimit(bytes) {
  const maxBytes = (config.MAX_DOWNLOAD_MB || 50) * 1024 * 1024;
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) {
    return { ok: false, reason: 'Unknown file size.' };
  }
  if (bytes > maxBytes) {
    return {
      ok: false,
      reason: `File is ${(bytes / 1024 / 1024).toFixed(1)}MB — limit is ${config.MAX_DOWNLOAD_MB}MB.`,
    };
  }
  return { ok: true };
}

function execFileAsync(file, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs || 15000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/**
 * Check whether yt-dlp is usable (cached for 10 minutes). Auto-provisions
 * the standalone binary when it is missing — no API key needed.
 */
async function ytDlpAvailable() {
  const now = Date.now();
  if (ytDlpCache && now - ytDlpCache.at < YTDLP_CACHE_TTL_MS) return ytDlpCache;
  const res = await ensureYtDlp();
  ytDlpCache = {
    available: !!res.ok,
    version: res.version || null,
    path: res.path || null,
    error: res.error || null,
    at: now,
  };
  return ytDlpCache;
}

/**
 * Download with yt-dlp into data/tmp.
 * @param {string} url
 * @param {object} [opts] - { format, maxSizeBytes, allowedHosts, filename }
 * @returns {Promise<{ path: string, title: string }>} — throws on any failure.
 */
async function downloadWithYtDlp(url, opts) {
  const o = opts || {};
  const valid = validateUrl(url, o.allowedHosts);
  if (!valid.ok) throw new Error(valid.reason);

  const avail = await ytDlpAvailable();
  if (!avail.available) {
    throw new Error(avail.error || 'yt-dlp is not available on this server. Install yt-dlp to use downloads.');
  }
  const ytDlpBin = avail.path || 'yt-dlp';

  ensureTmpDir();
  cleanupTmp();
  const outTemplate = path.join(TMP_DIR, '%(title)s-%(id)s.%(ext)s');
  const args = [
    '--no-playlist',
    '--no-warnings',
    '-o', outTemplate,
  ];
  if (o.format) args.push('-f', o.format);
  if (o.maxSizeBytes) args.push('--max-filesize', String(o.maxSizeBytes));
  args.push(url);

  let result;
  try {
    result = await execFileAsync(ytDlpBin, args, o.timeoutMs || 120000);
  } catch (err) {
    throw new Error(`yt-dlp download failed: ${(err.message || 'unknown error').trim()}`);
  }

  // Find the newest file in tmp that appeared from this run.
  const files = fs.readdirSync(TMP_DIR)
    .map((name) => ({ name, full: path.join(TMP_DIR, name), mtime: fs.statSync(path.join(TMP_DIR, name)).mtimeMs }))
    .filter((f) => f.mtime > Date.now() - 5 * 60 * 1000)
    .sort((a, b) => b.mtime - a.mtime);
  if (files.length === 0) {
    throw new Error('yt-dlp finished but produced no file.');
  }
  const file = files[0];
  const sizeCheck = checkSizeLimit(fs.statSync(file.full).size);
  if (!sizeCheck.ok) {
    try { fs.unlinkSync(file.full); } catch { /* best effort */ }
    throw new Error(sizeCheck.reason);
  }
  return { path: file.full, title: file.name, stdout: result.stdout };
}

module.exports = {
  TMP_DIR,
  ensureTmpDir,
  cleanupTmp,
  validateUrl,
  checkSizeLimit,
  ytDlpAvailable,
  resolveYtDlp,
  downloadWithYtDlp,
};
