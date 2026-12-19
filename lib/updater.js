'use strict';

/**
 * lib/updater.js — `.update` self-update from GitHub (owner only).
 *
 * The bot updates itself from a zip instead of the owner re-downloading
 * one by hand, and it works for bots installed from a zip — no git is
 * needed on the bot host.
 *
 * Update source (priority order, read from config.js):
 *   1. UPDATE_URL  — direct URL of a zip of the bot (e.g. a GitHub
 *      release asset URL). Version is unknown until the zip is
 *      downloaded and its package.json read.
 *   2. UPDATE_REPO — "owner/repo" on GitHub. The latest release is
 *      found via the GitHub releases API; its zipball is downloaded.
 *      If the repo has NO release (or the release has no usable zip),
 *      the main-branch tarball is used instead
 *      (https://codeload.github.com/<repo>/tar.gz/refs/heads/main),
 *      so pushing to main is enough — no Release needs creating. A
 *      release zip is always preferred when one exists.
 * Neither set => no source configured (see UPDATE_SETUP.md). In
 * practice config.js defaults UPDATE_REPO to tyrantping/ARIES, so a
 * source is always configured unless the env overrides it.
 *
 * Flow (performUpdate):
 *   1. checkForUpdate — skip everything if already up to date.
 *   2. Download the archive to data/tmp/ (streamed, content-length checked).
 *   3. verifyArchive — the archive (zip OR tarball) must contain
 *      index.js + package.json at its root or exactly one folder
 *      deep, and its version must be newer.
 *   4. Back up the current install to backups/update-<timestamp>/
 *      (everything except node_modules, sessions, data, backups, .git).
 *   5. Extract the archive OVER the install, PRESERVING sessions/, data/
 *      (including data/aries.json) and .env — those are never deleted
 *      or overwritten.
 *   6. `npm install --no-fund --no-audit` (best-effort, see the rule
 *      below), then `node --check` on the new index.js.
 *   7. Write data/last-update.json {from, to, at} — index.js announces
 *      it to the owner once on the next connection, then deletes it.
 *   8. The CALLER replies to the owner and restarts the bot ITSELF
 *      (lib/selfRestart.js, 1.0.16): the supervisor the panel runs
 *      never exits, so no panel auto-restart is needed. The old
 *      process.exit(0) left the bot stopped on panels that do not
 *      auto-restart — exactly what happened live on 2026-12-19.
 *
 * npm-install rule (decided, and documented here because it matters):
 * an npm install failure does NOT by itself fail the update — panels
 * often warn or fail on optional/native deps while the bot itself is
 * fine. The update only fails (and restores the backup) when the new
 * index.js ALSO fails `node --check`. The npm result is recorded in
 * data/last-update.json as `npmInstall: {ok, error?}` so the owner can
 * see it in the announcement / logs.
 *
 * On ANY verification failure before the restart step, the backup is
 * restored and the update aborts WITHOUT restarting; the result
 * reports `restored: true/false`.
 *
 * Zip handling is pure Node (lib/zipfile.js, built-in zlib only) —
 * node_modules ships no zip library and the panel has no guaranteed
 * `unzip` binary. Tarball handling is the same idea (lib/tarball.js):
 * zlib.gunzipSync + a minimal tar header parser, no `tar` binary.
 *
 * Test seams: every external effect is injectable via opts —
 * fetchImpl, downloadFn, execFn, projectRoot, timestamp. No WhatsApp,
 * no real network in tests.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { pipeline } = require('stream/promises');

const { listEntries, readEntry, extractZip } = require('./zipfile');
const { listEntries: listTarballEntries, readEntry: readTarballEntry, extractTarball } = require('./tarball');
const logger = require('./logger');

const GITHUB_API_BASE = 'https://api.github.com';
const CODELOAD_BASE = 'https://codeload.github.com';
const CHECK_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const NPM_TIMEOUT_MS = 300_000;
const USER_AGENT = 'ARIES-MD updater';

/** Main-branch tarball URL for a repo — the no-release fallback. */
function tarballUrlForRepo(repo) {
  return `${CODELOAD_BASE}/${repo}/tar.gz/refs/heads/main`;
}

function projectRootDefault() {
  return path.join(__dirname, '..');
}

function installedVersionDefault() {
  try {
    return require('../package.json').version;
  } catch {
    return '0.0.0';
  }
}

/**
 * Resolve the update source from config (UPDATE_URL wins over
 * UPDATE_REPO). Returns {kind:'url',url} | {kind:'repo',repo} | null.
 */
function getUpdateSource(config) {
  const c = config || {};
  const url = (c.UPDATE_URL || '').trim();
  if (url) return { kind: 'url', url };
  const repo = (c.UPDATE_REPO || '').trim();
  if (repo) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
      return { kind: 'repo', repo, invalid: true };
    }
    return { kind: 'repo', repo };
  }
  return null;
}

/** Compare semver-ish "x.y.z" (numeric segments, missing segments = 0, leading 'v' ignored). Returns 1 / 0 / -1. */
function compareVersions(a, b) {
  const parse = (v) => String(v || '0')
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((s) => {
      const n = parseInt(String(s).replace(/[^0-9].*$/, ''), 10);
      return Number.isFinite(n) ? n : 0;
    });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/** Exact setup instructions shown when no update source is configured.
 *  User-facing (sent to the owner on WhatsApp), so it never names the
 *  update source or prints a link — only "the update source",
 *  generically. UPDATE_SETUP.md still has the exact steps. */
function setupInstructions() {
  return [
    '🔄 *Self-update is not set up yet.*',
    '',
    'To make .update work, point the bot at the update source that holds the bot code:',
    '',
    '1. Push the bot code to the update source — see UPDATE_SETUP.md for the exact steps. No env var is needed: the default source is already set.',
    '2. When you have a new version, bump the version in package.json, commit, and push to main — that is enough: the bot falls back to the main-branch file when there is no release. (Creating a release (tag like v1.0.7) also works and is preferred when you want a named release — the release file is used first.)',
    '3. Only if you use a different source, set the env var UPDATE_REPO to owner/repo on the panel and restart the bot once.',
    '   (Or set UPDATE_URL to the direct address of a release file instead — then the version is checked after download.)',
    '4. Then .checkupdate checks for a new release and .update downloads and installs it.',
    '',
    'No git is needed on the bot host — the bot downloads a file and installs it itself. Sessions, data/ and .env are preserved.',
  ].join('\n');
}

function fetchWithTimeout(fetchImpl, url, opts, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchFn = fetchImpl || fetch;
  return fetchFn(url, { ...(opts || {}), signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

/**
 * Check whether a newer version exists.
 * Repo sources: the latest release is preferred; when the repo has
 * no release (404) or the release has no usable zip asset, the
 * main-branch tarball is offered instead — the version is then only
 * known after download, so `available` comes back as 'unknown' with
 * `via: 'tarball'` and performUpdate verifies the version from the
 * downloaded tarball before installing anything.
 * @returns {Promise<{available: boolean|'unknown', latest: string|null, url: string|null, via?: 'tarball', error?: string}>}
 * Never throws on network failure — the reason comes back in `error`.
 */
async function checkForUpdate(source, installedVersion, fetchImpl) {
  if (!source) return { available: false, latest: null, url: null, error: 'No update source configured. Set UPDATE_REPO or UPDATE_URL (see UPDATE_SETUP.md) only if you use a different source.' };
  if (source.invalid) {
    return { available: false, latest: null, url: null, error: 'UPDATE_REPO is not in "owner/repo" format.' };
  }
  const installed = installedVersion || installedVersionDefault();
  if (source.kind === 'repo') {
    let res;
    try {
      res = await fetchWithTimeout(
        fetchImpl,
        `${GITHUB_API_BASE}/repos/${source.repo}/releases/latest`,
        { headers: { Accept: 'application/vnd.github+json', 'User-Agent': USER_AGENT } },
        CHECK_TIMEOUT_MS
      );
    } catch (err) {
      return { available: false, latest: null, url: null, error: `Could not reach the update source (${err.name === 'AbortError' ? 'timed out after 10s' : err.message}).` };
    }
    if (res.ok) {
      let data;
      try {
        data = await res.json();
      } catch {
        return { available: false, latest: null, url: null, error: 'The update source returned an unreadable response.' };
      }
      const latest = String(data.tag_name || '').replace(/^v/i, '').trim();
      const url = data.zipball_url || null;
      if (latest && url) {
        const cmp = compareVersions(latest, installed);
        return { available: cmp > 0, latest, url };
      }
      // Release exists but has no usable zip asset — fall through to
      // the tarball below.
    } else if (res.status !== 404) {
      return { available: false, latest: null, url: null, error: `The update source returned status ${res.status}.` };
    }
    // No release (404) or no usable release asset: fall back to the
    // main-branch tarball. A HEAD first distinguishes "repo exists,
    // just no releases" from "repo does not exist / is private / uses
    // a different default branch" — only the first case is offered.
    const tarballUrl = tarballUrlForRepo(source.repo);
    try {
      const head = await fetchWithTimeout(
        fetchImpl,
        tarballUrl,
        { method: 'HEAD', headers: { 'User-Agent': USER_AGENT } },
        CHECK_TIMEOUT_MS
      );
      if (head.ok) {
        return { available: 'unknown', latest: null, url: tarballUrl, via: 'tarball' };
      }
      if (head.status === 404) {
        return { available: false, latest: null, url: null, error: 'The update source has no releases and no main-branch file (it may not exist, be private, or use a different default branch). Push code to main or create a release first.' };
      }
      // Any other HEAD status: offer the tarball anyway — the download
      // step will surface the real error.
      return { available: 'unknown', latest: null, url: tarballUrl, via: 'tarball' };
    } catch {
      // HEAD itself failed (network/timeout) — offer the tarball; the
      // download step will surface the real error.
      return { available: 'unknown', latest: null, url: tarballUrl, via: 'tarball' };
    }
  }
  // kind 'url': version is unknown until the zip is downloaded.
  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, source.url, { method: 'HEAD', headers: { 'User-Agent': USER_AGENT } }, CHECK_TIMEOUT_MS);
  } catch (err) {
    return { available: false, latest: null, url: source.url, error: `Could not reach the update source (${err.name === 'AbortError' ? 'timed out after 10s' : err.message}).` };
  }
  if (!res.ok) {
    return { available: false, latest: null, url: source.url, error: `The update source returned status ${res.status}.` };
  }
  return { available: 'unknown', latest: null, url: source.url };
}

/**
 * Find where index.js + package.json live inside an archive's file
 * list: at the root, or exactly one top folder deep (GitHub release
 * zips are <repo>-<tag>/, tarballs are <repo>-main/).
 * Returns the root prefix ('' or '<folder>/') or null when neither.
 */
function detectRootPrefix(names) {
  const hasAt = (prefix, file) => names.includes(prefix + file);
  if (hasAt('', 'index.js') && hasAt('', 'package.json')) return '';
  const tops = new Set(names.map((n) => n.split('/')[0]));
  const candidates = [...tops].filter((t) => hasAt(`${t}/`, 'index.js') && hasAt(`${t}/`, 'package.json'));
  return candidates.length === 1 ? `${candidates[0]}/` : null;
}

/**
 * Verify a downloaded update zip.
 * The zip must contain index.js + package.json at its root OR exactly
 * one top folder deep. Returns {ok, version, rootPrefix, format:'zip'} or
 * {ok:false, error}.
 */
function verifyZip(zipPath) {
  let listing;
  try {
    listing = listEntries(zipPath);
  } catch (err) {
    return { ok: false, error: `Invalid zip file: ${err.message}` };
  }
  const names = listing.entries.filter((e) => !e.isDir).map((e) => e.name.replace(/\\/g, '/'));
  const rootPrefix = detectRootPrefix(names);
  if (rootPrefix === null) {
    return {
      ok: false,
      error: 'Zip does not contain index.js + package.json at its root or exactly one folder deep — refusing to install.',
    };
  }
  let pkg;
  try {
    const raw = readEntry(zipPath, `${rootPrefix}package.json`);
    pkg = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    return { ok: false, error: `Could not read package.json from the zip: ${err.message}` };
  }
  const version = String(pkg.version || '').trim();
  if (!version) return { ok: false, error: 'The zip\'s package.json has no version.' };
  return { ok: true, version, rootPrefix, format: 'zip' };
}

/**
 * Verify a downloaded main-branch tarball (.tar.gz).
 * Same rules as verifyZip: index.js + package.json at the root OR
 * exactly one top folder deep (codeload tarballs extract to
 * <repo>-main/). Returns {ok, version, rootPrefix, format:'tarball'}
 * or {ok:false, error}.
 */
function verifyTarball(tarballPath) {
  let listing;
  try {
    listing = listTarballEntries(tarballPath);
  } catch (err) {
    return { ok: false, error: `Invalid tarball: ${err.message}` };
  }
  const names = listing.entries.filter((e) => !e.isDir).map((e) => e.name.replace(/\\/g, '/'));
  const rootPrefix = detectRootPrefix(names);
  if (rootPrefix === null) {
    return {
      ok: false,
      error: 'Tarball does not contain index.js + package.json at its root or exactly one folder deep — refusing to install.',
    };
  }
  let pkg;
  try {
    const raw = readTarballEntry(tarballPath, `${rootPrefix}package.json`);
    pkg = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    return { ok: false, error: `Could not read package.json from the tarball: ${err.message}` };
  }
  const version = String(pkg.version || '').trim();
  if (!version) return { ok: false, error: 'The tarball\'s package.json has no version.' };
  return { ok: true, version, rootPrefix, format: 'tarball' };
}

/**
 * Verify a downloaded update archive of either kind. The format is
 * sniffed from magic bytes (gzip 0x1f 0x8b => tarball, anything else
 * is handed to the zip reader, which rejects non-zips) — never from
 * the file extension, so a misnamed download is still caught.
 * Returns {ok, version, rootPrefix, format:'zip'|'tarball'} or
 * {ok:false, error}.
 */
function verifyArchive(archivePath) {
  let head;
  try {
    const fd = fs.openSync(archivePath, 'r');
    try {
      head = Buffer.alloc(2);
      fs.readSync(fd, head, 0, 2, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    return { ok: false, error: `Cannot read downloaded update: ${err.message}` };
  }
  if (head[0] === 0x1f && head[1] === 0x8b) return verifyTarball(archivePath);
  return verifyZip(archivePath);
}

/** Default zip download: stream to disk, verify content-length when sent. */
async function defaultDownload(url, dest) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: controller.signal });
    if (!res.ok) throw new Error(`Download failed (status ${res.status}).`);
    if (!res.body) throw new Error('Download failed (empty response body).');
    const expected = res.headers.get('content-length');
    await pipeline(res.body, fs.createWriteStream(dest));
    if (expected !== null && expected !== undefined) {
      const got = fs.statSync(dest).size;
      if (got !== Number(expected)) {
        throw new Error(`Download incomplete: got ${got} bytes, expected ${expected}.`);
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

function execFileAsync(execFn, file, args, opts) {
  if (execFn) return execFn(file, args, opts);
  return new Promise((resolve, reject) => {
    execFile(file, args, { ...(opts || {}), maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

const BACKUP_EXCLUDE = new Set(['node_modules', 'sessions', 'data', 'backups', '.git']);
const PRESERVE_ON_RESTORE = new Set(['node_modules', 'sessions', 'data', 'backups', '.env']);

function copyTree(src, dest, excludeNames) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (excludeNames && excludeNames.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(from, to, null);
    else if (entry.isSymbolicLink()) {
      try { fs.symlinkSync(fs.readlinkSync(from), to); } catch { /* skip unreadable links */ }
    } else fs.copyFileSync(from, to);
  }
}

function removeTree(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

/** Restore the pre-update tree from a backup. Preserved dirs are untouched. Returns true on success. */
function restoreFromBackup(projectRoot, backupDir) {
  try {
    for (const entry of fs.readdirSync(projectRoot, { withFileTypes: true })) {
      if (PRESERVE_ON_RESTORE.has(entry.name)) continue;
      removeTree(path.join(projectRoot, entry.name));
    }
    copyTree(backupDir, projectRoot, null);
    return true;
  } catch (err) {
    logger.error('updater', `Backup restore failed: ${err.message}`);
    return false;
  }
}

let updateInProgress = false;

/**
 * Run the full self-update flow.
 * @param {object} [opts]
 * @param {string} [opts.projectRoot] - install dir (default: repo root)
 * @param {string} [opts.installedVersion] - current version (default: package.json)
 * @param {object} [opts.source] - getUpdateSource() result (default: from config.js)
 * @param {function} [opts.fetchImpl] - fetch replacement (tests)
 * @param {function} [opts.downloadFn] - (url, dest) => Promise (tests)
 * @param {function} [opts.execFn] - (file, args, opts) => Promise (tests)
 * @param {string} [opts.timestamp] - backup timestamp override (tests)
 * @returns {Promise<{ok: boolean, from?: string, to?: string, error?: string, restored?: boolean, npmInstall?: object}>}
 */
async function performUpdate(opts) {
  const o = opts || {};
  if (updateInProgress) {
    return { ok: false, error: 'update already in progress' };
  }
  updateInProgress = true;
  const projectRoot = o.projectRoot || projectRootDefault();
  const installed = o.installedVersion || installedVersionDefault();
  const config = (() => { try { return require('../config').config; } catch { return {}; } })();
  const source = o.source || getUpdateSource(config);
  const tmpDir = path.join(projectRoot, 'data', 'tmp');
  const timestamp = o.timestamp || new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(projectRoot, 'backups', `update-${timestamp}`);
  let backupTaken = false;
  try {
    // (1) Check for a newer version first — touch nothing if up to date.
    const check = await checkForUpdate(source, installed, o.fetchImpl);
    if (check.available === false) {
      return { ok: false, error: check.error || 'already up to date' };
    }
    if (!check.url) {
      return { ok: false, error: 'No download URL for the update.' };
    }
    const isTarball = check.via === 'tarball';
    // Extension follows the source kind; the format is re-checked
    // from magic bytes at verify time, so a misnamed download is
    // still caught.
    const archivePath = path.join(tmpDir, `aries-update-${timestamp}${isTarball ? '.tar.gz' : '.zip'}`);

    // (2) Download the archive.
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      const downloadFn = o.downloadFn || defaultDownload;
      await downloadFn(check.url, archivePath);
    } catch (err) {
      return { ok: false, error: `Download failed: ${err.message}` };
    }

    // (3) Verify the archive, then the version (for UPDATE_URL and
    // for the tarball fallback the version is only known now).
    const verified = verifyArchive(archivePath);
    if (!verified.ok) {
      return { ok: false, error: verified.error };
    }
    if (compareVersions(verified.version, installed) <= 0) {
      return { ok: false, error: `already up to date (downloaded version ${verified.version} is not newer than installed ${installed})` };
    }
    const targetVersion = verified.version;

    // (4) Back up the current install.
    fs.mkdirSync(backupDir, { recursive: true });
    copyTree(projectRoot, backupDir, BACKUP_EXCLUDE);
    backupTaken = true;

    // (5) Extract over the install, preserving sessions/, data/, .env
    // (and node_modules/, which npm rebuilds — an archive must not clobber it).
    // Zip and tarball use the same filter; only the extractor differs.
    const extractFilter = (name) => {
      if (!name.startsWith(verified.rootPrefix)) return false;
      const rel = name.slice(verified.rootPrefix.length);
      if (!rel || rel === '/') return false;
      const top = rel.split('/')[0];
      if (['sessions', 'data', 'node_modules', 'backups', '.git'].includes(top)) return false;
      if (rel === '.env') return false;
      return true;
    };
    try {
      if (verified.format === 'tarball') {
        extractTarball(archivePath, projectRoot, { filter: extractFilter });
      } else {
        extractZip(archivePath, projectRoot, { filter: extractFilter });
      }
    } catch (err) {
      const restored = backupTaken ? restoreFromBackup(projectRoot, backupDir) : false;
      return { ok: false, error: `Extraction failed: ${err.message}`, restored };
    }

    // The archive's files landed at the root prefix; move them up if nested.
    // (Extraction writes them under projectRoot/<prefix>/ — flatten.)
    if (verified.rootPrefix) {
      const nested = path.join(projectRoot, verified.rootPrefix);
      if (fs.existsSync(nested)) {
        for (const entry of fs.readdirSync(nested)) {
          const from = path.join(nested, entry);
          const to = path.join(projectRoot, entry);
          fs.cpSync(from, to, { recursive: true, force: true });
        }
        removeTree(nested);
      }
    }

    // (6) npm install (best-effort — see the rule in the header).
    let npmInstall = { ok: true };
    try {
      await execFileAsync(o.execFn, 'npm', ['install', '--no-fund', '--no-audit'], { cwd: projectRoot, timeout: NPM_TIMEOUT_MS });
    } catch (err) {
      npmInstall = { ok: false, error: (err.message || String(err)).slice(0, 500) };
      logger.warn('updater', `npm install failed during update (${npmInstall.error}) — continuing; the update only fails if node --check also fails.`);
    }

    // (7) Syntax-check the new index.js. This is the hard gate: if the
    // new code does not even parse, restore the backup and abort.
    try {
      await execFileAsync(o.execFn, process.execPath, ['--check', path.join(projectRoot, 'index.js')], { cwd: projectRoot, timeout: 30_000 });
    } catch (err) {
      const restored = restoreFromBackup(projectRoot, backupDir);
      const detail = npmInstall.ok
        ? `New index.js failed syntax check (${(err.message || '').slice(0, 300)})`
        : `New index.js failed syntax check and npm install also failed (${npmInstall.error})`;
      return { ok: false, error: detail, restored, npmInstall };
    }

    // (8) Record the update for the post-restart announcement.
    const flagPath = path.join(projectRoot, 'data', 'last-update.json');
    fs.mkdirSync(path.dirname(flagPath), { recursive: true });
    fs.writeFileSync(flagPath, JSON.stringify({
      from: installed,
      to: targetVersion,
      at: new Date().toISOString(),
      npmInstall,
    }, null, 2));
    try { fs.unlinkSync(archivePath); } catch { /* ignore */ }
    logger.info('updater', `Updated ${installed} -> ${targetVersion} (backup: ${backupDir}). Restarting.`);
    return { ok: true, from: installed, to: targetVersion, npmInstall };
  } catch (err) {
    const restored = backupTaken ? restoreFromBackup(projectRoot, backupDir) : false;
    return { ok: false, error: err.message || String(err), restored };
  } finally {
    updateInProgress = false;
  }
}

/** Test helper: clear the single-flight lock. */
function _resetForTests() {
  updateInProgress = false;
}

module.exports = {
  getUpdateSource,
  compareVersions,
  checkForUpdate,
  verifyZip,
  verifyTarball,
  verifyArchive,
  tarballUrlForRepo,
  performUpdate,
  setupInstructions,
  restoreFromBackup,
  _resetForTests,
};
