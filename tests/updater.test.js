'use strict';

/**
 * tests/updater.test.js — ARIES MD 1.0.6
 * lib/updater.js (.update self-update) + lib/zipfile.js (pure-Node zip)
 * + lib/tarball.js (pure-Node tar.gz):
 *  - version comparison (newer / equal / older, leading 'v', missing segments)
 *  - verifyZip rejects a zip with no index.js, accepts root and
 *    one-folder-deep layouts, reads the version
 *  - tarball fallback when a repo has no release: codeload tarball is
 *    offered, release zip preferred when present, older/equal tarball
 *    versions are not applied, tarball without package.json rejected
 *  - tar.gz reader round-trips files incl. one-folder-deep layout and
 *    GNU longname entries, and blocks traversal
 *  - backup / restore round-trip on temp dirs
 *  - sessions/ + data/ + .env preserved across an overlay install
 *  - unconfigured source returns the exact setup instructions
 *  - checkForUpdate with mocked fetch (repo newer / up to date / unreachable)
 *  - full performUpdate flow with mocked fetch/download/exec, including
 *    npm-install-failure-does-not-fail-the-update and syntax-check
 *    failure restores the backup
 *  - config default: UPDATE_REPO defaults to tyrantping/ARIES
 * No real network anywhere in this file.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const updater = require('../lib/updater');
const zipfile = require('../lib/zipfile');
const tarball = require('../lib/tarball');
const { buildConfig } = require('../config');

// --- minimal tar header builder (for building test .tar.gz files) ---
function tarHeader(name, size, typeflag) {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0, 'utf8');
  h.write('0000777\0', 100); // mode
  h.write('0000000\0', 108); // uid
  h.write('0000000\0', 116); // gid
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write('00000000000\0', 136); // mtime
  h.write('        ', 148); // checksum field (spaces while summing)
  h.write(typeflag, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

function tarPad(buf) {
  const r = buf.length % 512;
  return r ? Buffer.alloc(512 - r) : Buffer.alloc(0);
}

/**
 * Build a small valid .tar.gz. files: { 'path/in/tar': string|Buffer }.
 * Names over 100 chars are written with a GNU longname ('L') entry,
 * like GNU tar does for long paths.
 */
function makeTarball(tarGzPath, files) {
  const parts = [];
  for (const [name, spec] of Object.entries(files)) {
    const raw = Buffer.isBuffer(spec) ? spec : Buffer.from(spec || '');
    if (name.length > 100) {
      const longData = Buffer.from(`${name}\0`, 'utf8');
      parts.push(tarHeader('././@LongLink', longData.length, 'L'), longData, tarPad(longData));
    }
    parts.push(tarHeader(name, raw.length, '0'), raw, tarPad(raw));
  }
  parts.push(Buffer.alloc(1024)); // two zero blocks: end of archive
  fs.writeFileSync(tarGzPath, zlib.gzipSync(Buffer.concat(parts)));
}

/** Mock fetch that routes by URL substring; records every URL called. */
function mockFetchByUrl(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    for (const [match, make] of routes) {
      if (String(url).includes(match)) return make();
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  fn.calls = calls;
  return fn;
}

function mockTarballFetch({ releaseStatus = 404, releaseBody = { message: 'Not Found' }, headStatus = 200 } = {}) {
  return mockFetchByUrl([
    ['releases/latest', () => ({ ok: releaseStatus >= 200 && releaseStatus < 300, status: releaseStatus, json: async () => releaseBody })],
    ['codeload.github.com', () => ({ ok: headStatus >= 200 && headStatus < 300, status: headStatus })],
  ]);
}

// --- minimal CRC-32 (for building test zips) ---
const CRC_TABLE = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a small valid zip. files: { 'path/in/zip': string|Buffer |
 * { content, deflate: true } }.
 */
function makeZip(zipPath, files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const names = Object.keys(files);
  for (const name of names) {
    const spec = files[name];
    const raw = Buffer.isBuffer(spec) ? spec
      : Buffer.isBuffer(spec && spec.content) ? spec.content
      : Buffer.from((spec && spec.content) || spec || '');
    const deflate = !!(spec && spec.deflate);
    const data = deflate ? zlib.deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 names
    lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc32(raw), 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    parts.push(lh, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(deflate ? 8 : 0, 10);
    cd.writeUInt32LE(crc32(raw), 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cdStart = offset;
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  fs.writeFileSync(zipPath, Buffer.concat([...parts, ...central, eocd]));
}

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}

function fakeProject(root, version) {
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.js'), `'use strict';\n// old index v${version}\n`);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'aries-md', version }, null, 2));
  fs.writeFileSync(path.join(root, '.env'), 'OWNER_NUMBER=+254700000000\n');
  fs.writeFileSync(path.join(root, 'sessions', 'creds.json'), '{"me":"old-session"}');
  fs.writeFileSync(path.join(root, 'data', 'aries.json'), '{"owner":"old-data"}');
}

// --- version comparison ---

test('compareVersions: newer / equal / older, leading v, missing segments', () => {
  assert.equal(updater.compareVersions('1.0.6', '1.0.5'), 1);
  assert.equal(updater.compareVersions('1.0.5', '1.0.6'), -1);
  assert.equal(updater.compareVersions('1.0.5', '1.0.5'), 0);
  assert.equal(updater.compareVersions('v1.0.6', '1.0.5'), 1);
  assert.equal(updater.compareVersions('1.0.6', 'v1.0.5'), 1);
  assert.equal(updater.compareVersions('v1.0.5', '1.0.5'), 0);
  assert.equal(updater.compareVersions('1.1', '1.0.9'), 1);
  assert.equal(updater.compareVersions('1.0', '1.0.0'), 0);
  assert.equal(updater.compareVersions('2.0.0', '1.9.9'), 1);
});

// --- update source ---

test('getUpdateSource: UPDATE_URL wins, UPDATE_REPO validated, null when unset', () => {
  assert.deepEqual(updater.getUpdateSource({ UPDATE_URL: 'https://example.com/a.zip', UPDATE_REPO: 'o/r' }), { kind: 'url', url: 'https://example.com/a.zip' });
  assert.deepEqual(updater.getUpdateSource({ UPDATE_REPO: 'owner/repo' }), { kind: 'repo', repo: 'owner/repo' });
  assert.equal(updater.getUpdateSource({}), null);
  assert.equal(updater.getUpdateSource({ UPDATE_URL: '  ', UPDATE_REPO: '' }), null);
  const bad = updater.getUpdateSource({ UPDATE_REPO: 'not-a-repo' });
  assert.equal(bad.kind, 'repo');
  assert.equal(bad.invalid, true);
});

test('unconfigured source returns the exact setup instructions', () => {
  const text = updater.setupInstructions();
  assert.doesNotMatch(text, /tyrantping/i);
  assert.doesNotMatch(text, /github\.com/i);
  assert.doesNotMatch(text, /https?:\/\//i);
  assert.match(text, /Push the bot code/);
  assert.match(text, /UPDATE_REPO/);
  assert.match(text, /restart the bot once/i);
  assert.match(text, /No git is needed on the bot host/);
});

// --- zip verification ---

test('verifyZip rejects a zip with no index.js', (t) => {
  const dir = tmpdir(t, 'aries-upd-badzip-');
  const zip = path.join(dir, 'bad.zip');
  makeZip(zip, { 'package.json': JSON.stringify({ version: '9.9.9' }), 'README.md': 'hi' });
  const res = updater.verifyZip(zip);
  assert.equal(res.ok, false);
  assert.match(res.error, /index\.js/);
});

test('verifyZip rejects a non-zip file', (t) => {
  const dir = tmpdir(t, 'aries-upd-notzip-');
  const file = path.join(dir, 'x.zip');
  fs.writeFileSync(file, 'this is not a zip at all');
  assert.equal(updater.verifyZip(file).ok, false);
});

test('verifyZip accepts root layout and one-folder-deep layout, reads version', (t) => {
  const dir = tmpdir(t, 'aries-upd-verify-');
  const rootZip = path.join(dir, 'root.zip');
  makeZip(rootZip, {
    'index.js': "'use strict';\n",
    'package.json': JSON.stringify({ version: '1.0.6' }),
    'lib/x.js': { content: 'deflated lib file', deflate: true },
  });
  const root = updater.verifyZip(rootZip);
  assert.equal(root.ok, true);
  assert.equal(root.version, '1.0.6');
  assert.equal(root.rootPrefix, '');

  const nestedZip = path.join(dir, 'nested.zip');
  makeZip(nestedZip, {
    'aries-md-1.0.6/index.js': "'use strict';\n",
    'aries-md-1.0.6/package.json': JSON.stringify({ version: 'v1.0.6' }),
  });
  const nested = updater.verifyZip(nestedZip);
  assert.equal(nested.ok, true);
  assert.equal(nested.version, 'v1.0.6');
  assert.equal(nested.rootPrefix, 'aries-md-1.0.6/');
});

test('zipfile extracts stored + deflate entries and blocks traversal', (t) => {
  const dir = tmpdir(t, 'aries-upd-extract-');
  const zip = path.join(dir, 'a.zip');
  makeZip(zip, {
    'a.txt': 'stored',
    'sub/b.txt': { content: 'deflated content', deflate: true },
  });
  const out = path.join(dir, 'out');
  const res = zipfile.extractZip(zip, out);
  assert.deepEqual(res.extracted.sort(), ['a.txt', 'sub/b.txt']);
  assert.equal(fs.readFileSync(path.join(out, 'a.txt'), 'utf8'), 'stored');
  assert.equal(fs.readFileSync(path.join(out, 'sub/b.txt'), 'utf8'), 'deflated content');

  const evil = path.join(dir, 'evil.zip');
  makeZip(evil, { '../escape.txt': 'nope' });
  assert.throws(() => zipfile.extractZip(evil, path.join(dir, 'out2')), /Unsafe entry/);
});

// --- checkForUpdate (mocked fetch) ---

function mockFetchJson(status, body) {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
}

test('checkForUpdate repo: newer / up to date / unreachable never throws', async () => {
  const src = { kind: 'repo', repo: 'owner/repo' };
  const newer = await updater.checkForUpdate(src, '1.0.5', mockFetchJson(200, { tag_name: 'v1.0.6', zipball_url: 'https://api.github.com/zip' }));
  assert.equal(newer.available, true);
  assert.equal(newer.latest, '1.0.6');
  assert.equal(newer.url, 'https://api.github.com/zip');

  const same = await updater.checkForUpdate(src, '1.0.6', mockFetchJson(200, { tag_name: 'v1.0.6', zipball_url: 'https://api.github.com/zip' }));
  assert.equal(same.available, false);

  const noRelease = await updater.checkForUpdate(src, '1.0.5', mockFetchJson(404, { message: 'Not Found' }));
  assert.equal(noRelease.available, false);
  assert.match(noRelease.error, /no releases/);

  const down = await updater.checkForUpdate(src, '1.0.5', async () => { throw new Error('socket hang up'); });
  assert.equal(down.available, false);
  assert.match(down.error, /socket hang up/);
});

test('checkForUpdate url: HEAD ok means version unknown; failure reports the reason', async () => {
  const src = { kind: 'url', url: 'https://example.com/aries.zip' };
  const ok = await updater.checkForUpdate(src, '1.0.5', async () => ({ ok: true, status: 200 }));
  assert.equal(ok.available, 'unknown');
  assert.equal(ok.url, src.url);

  const bad = await updater.checkForUpdate(src, '1.0.5', async () => ({ ok: false, status: 404 }));
  assert.equal(bad.available, false);
  assert.match(bad.error, /status 404/);
});

// --- performUpdate full flow ---

function mockExecFactory(failNpm, failCheck) {
  return async (file, args) => {
    if (file === 'npm') {
      if (failNpm) throw new Error('npm install failed (mock)');
      return { stdout: '', stderr: '' };
    }
    if (args && args.includes('--check')) {
      if (failCheck) throw new Error('SyntaxError: Unexpected token (mock)');
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected exec: ${file} ${args}`);
  };
}

test('performUpdate: full flow preserves sessions/data/.env and writes last-update.json', async (t) => {
  const root = tmpdir(t, 'aries-upd-flow-');
  fakeProject(root, '1.0.5');
  const zip = path.join(root, 'new.zip');
  makeZip(zip, {
    'index.js': "'use strict';\n// NEW index v1.0.6\n",
    'package.json': JSON.stringify({ name: 'aries-md', version: '1.0.6' }),
    'lib/newfile.js': "'use strict';\n",
    // A hostile zip entry trying to clobber preserved state:
    'sessions/creds.json': '{"me":"STOLEN"}',
    'data/aries.json': '{"owner":"STOLEN"}',
    '.env': 'OWNER_NUMBER=+1000000000\n',
  });
  const res = await updater.performUpdate({
    projectRoot: root,
    installedVersion: '1.0.5',
    source: { kind: 'repo', repo: 'owner/repo' },
    fetchImpl: mockFetchJson(200, { tag_name: 'v1.0.6', zipball_url: 'https://example.com/x.zip' }),
    downloadFn: async (_url, dest) => { fs.copyFileSync(zip, dest); },
    execFn: mockExecFactory(false, false),
    timestamp: '2026-12-11T13-00-00-000Z',
  });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.from, '1.0.5');
  assert.equal(res.to, '1.0.6');
  // New code landed:
  assert.match(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), /NEW index v1\.0\.6/);
  assert.equal(fs.existsSync(path.join(root, 'lib', 'newfile.js')), true);
  // Preserved state untouched (zip entries for them were ignored):
  assert.equal(fs.readFileSync(path.join(root, 'sessions', 'creds.json'), 'utf8'), '{"me":"old-session"}');
  assert.equal(fs.readFileSync(path.join(root, 'data', 'aries.json'), 'utf8'), '{"owner":"old-data"}');
  assert.equal(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'OWNER_NUMBER=+254700000000\n');
  // Backup holds the old tree:
  const backup = path.join(root, 'backups', 'update-2026-12-11T13-00-00-000Z');
  assert.match(fs.readFileSync(path.join(backup, 'index.js'), 'utf8'), /old index v1\.0\.5/);
  assert.equal(fs.existsSync(path.join(backup, 'node_modules')), false, 'backup excludes node_modules');
  assert.equal(fs.existsSync(path.join(backup, 'sessions')), false, 'backup excludes sessions');
  // Flag file for the post-restart announcement:
  const flag = JSON.parse(fs.readFileSync(path.join(root, 'data', 'last-update.json'), 'utf8'));
  assert.equal(flag.from, '1.0.5');
  assert.equal(flag.to, '1.0.6');
  assert.equal(flag.npmInstall.ok, true);
  updater._resetForTests();
});

test('performUpdate: already up to date touches nothing', async (t) => {
  const root = tmpdir(t, 'aries-upd-uptodate-');
  fakeProject(root, '1.0.6');
  const res = await updater.performUpdate({
    projectRoot: root,
    installedVersion: '1.0.6',
    source: { kind: 'repo', repo: 'owner/repo' },
    fetchImpl: mockFetchJson(200, { tag_name: 'v1.0.6', zipball_url: 'https://example.com/x.zip' }),
    downloadFn: async () => { throw new Error('download must not run when up to date'); },
    execFn: mockExecFactory(false, false),
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /already up to date/);
  assert.equal(fs.existsSync(path.join(root, 'backups')), false, 'no backup when up to date');
  updater._resetForTests();
});

test('performUpdate: npm install failure does NOT fail the update when node --check passes', async (t) => {
  const root = tmpdir(t, 'aries-upd-npmfail-');
  fakeProject(root, '1.0.5');
  const zip = path.join(root, 'new.zip');
  makeZip(zip, {
    'index.js': "'use strict';\n// NEW\n",
    'package.json': JSON.stringify({ version: '1.0.6' }),
  });
  const res = await updater.performUpdate({
    projectRoot: root,
    installedVersion: '1.0.5',
    source: { kind: 'repo', repo: 'owner/repo' },
    fetchImpl: mockFetchJson(200, { tag_name: 'v1.0.6', zipball_url: 'https://example.com/x.zip' }),
    downloadFn: async (_url, dest) => { fs.copyFileSync(zip, dest); },
    execFn: mockExecFactory(true, false),
    timestamp: '2026-12-11T13-00-01-000Z',
  });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.npmInstall.ok, false);
  const flag = JSON.parse(fs.readFileSync(path.join(root, 'data', 'last-update.json'), 'utf8'));
  assert.equal(flag.npmInstall.ok, false);
  updater._resetForTests();
});

test('performUpdate: syntax-check failure restores the backup and aborts', async (t) => {
  const root = tmpdir(t, 'aries-upd-restore-');
  fakeProject(root, '1.0.5');
  const zip = path.join(root, 'new.zip');
  makeZip(zip, {
    'index.js': "'use strict';\n// BROKEN NEW\n",
    'package.json': JSON.stringify({ version: '1.0.6' }),
    'lib/newfile.js': "'use strict';\n",
  });
  const res = await updater.performUpdate({
    projectRoot: root,
    installedVersion: '1.0.5',
    source: { kind: 'repo', repo: 'owner/repo' },
    fetchImpl: mockFetchJson(200, { tag_name: 'v1.0.6', zipball_url: 'https://example.com/x.zip' }),
    downloadFn: async (_url, dest) => { fs.copyFileSync(zip, dest); },
    execFn: mockExecFactory(false, true),
    timestamp: '2026-12-11T13-00-02-000Z',
  });
  assert.equal(res.ok, false);
  assert.equal(res.restored, true);
  assert.match(res.error, /syntax check/);
  // Old code is back, new file is gone:
  assert.match(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), /old index v1\.0\.5/);
  assert.equal(fs.existsSync(path.join(root, 'lib', 'newfile.js')), false);
  // Preserved state still intact:
  assert.equal(fs.readFileSync(path.join(root, 'sessions', 'creds.json'), 'utf8'), '{"me":"old-session"}');
  assert.equal(fs.existsSync(path.join(root, 'data', 'last-update.json')), false);
  updater._resetForTests();
});

test('performUpdate: single-flight — second concurrent call is refused', async (t) => {
  const root = tmpdir(t, 'aries-upd-flight-');
  fakeProject(root, '1.0.5');
  const zip = path.join(root, 'new.zip');
  makeZip(zip, {
    'index.js': "'use strict';\n// NEW\n",
    'package.json': JSON.stringify({ version: '1.0.6' }),
  });
  const slowDownload = async (_url, dest) => {
    await new Promise((r) => setTimeout(r, 150));
    fs.copyFileSync(zip, dest);
  };
  const opts = {
    projectRoot: root,
    installedVersion: '1.0.5',
    source: { kind: 'repo', repo: 'owner/repo' },
    fetchImpl: mockFetchJson(200, { tag_name: 'v1.0.6', zipball_url: 'https://example.com/x.zip' }),
    downloadFn: slowDownload,
    execFn: mockExecFactory(false, false),
    timestamp: '2026-12-11T13-00-03-000Z',
  };
  const [first, second] = await Promise.all([updater.performUpdate(opts), updater.performUpdate(opts)]);
  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, false);
  assert.match(second.error, /already in progress/);
  updater._resetForTests();
});

test('restoreFromBackup round-trips a temp project tree', (t) => {
  const root = tmpdir(t, 'aries-upd-rt-');
  fakeProject(root, '1.0.5');
  const backup = path.join(root, 'backups', 'manual');
  fs.mkdirSync(backup, { recursive: true });
  // Simulate a backup taken by copying everything except the excluded dirs.
  for (const name of fs.readdirSync(root)) {
    if (['sessions', 'data', 'backups'].includes(name)) continue;
    fs.cpSync(path.join(root, name), path.join(backup, name), { recursive: true });
  }
  // Simulate a bad update overwriting index.js and adding a file.
  fs.writeFileSync(path.join(root, 'index.js'), 'BROKEN');
  fs.writeFileSync(path.join(root, 'newfile.js'), 'x');
  assert.equal(updater.restoreFromBackup(root, backup), true);
  assert.match(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), /old index v1\.0\.5/);
  assert.equal(fs.existsSync(path.join(root, 'newfile.js')), false);
  assert.equal(fs.readFileSync(path.join(root, 'sessions', 'creds.json'), 'utf8'), '{"me":"old-session"}');
});

// --- plugin: unconfigured source returns setup instructions ---

test('plugin .checkupdate with no source configured replies with setup steps', async (t) => {
  const plugin = require('../plugins/commands/update');
  assert.ok(plugin.commands.includes('update'));
  assert.ok(plugin.commands.includes('checkupdate'));
  const db = require('../lib/database');
  const replies = [];
  const ctx = {
    sender: '254712345678@s.whatsapp.net',
    config: { OWNER_NUMBER: '+254712345678', UPDATE_URL: '', UPDATE_REPO: '' },
    db,
    sock: null,
    command: 'checkupdate',
    reply: async (text) => { replies.push(text); },
  };
  await plugin.execute(ctx);
  assert.equal(replies.length, 1);
  assert.doesNotMatch(replies[0], /tyrantping/i);
  assert.doesNotMatch(replies[0], /github\.com/i);
  assert.doesNotMatch(replies[0], /https?:\/\//i);
  assert.match(replies[0], /Push the bot code/);
  assert.match(replies[0], /UPDATE_REPO/);
  assert.match(replies[0], /restart the bot once/i);
});

// --- config default update repo (1.0.6) ---

test('buildConfig defaults UPDATE_REPO to tyrantping/ARIES; env wins', () => {
  assert.equal(buildConfig({}).UPDATE_REPO, 'tyrantping/ARIES');
  assert.equal(buildConfig({ UPDATE_REPO: 'owner/repo' }).UPDATE_REPO, 'owner/repo');
  assert.equal(buildConfig({ UPDATE_URL: 'https://example.com/a.zip' }).UPDATE_REPO, 'tyrantping/ARIES');
  assert.equal(buildConfig({ UPDATE_URL: 'https://example.com/a.zip', UPDATE_REPO: 'o/r' }).UPDATE_REPO, 'o/r');
  assert.equal(buildConfig({ UPDATE_REPO: '   ' }).UPDATE_REPO, 'tyrantping/ARIES');
});

// --- tarball fallback in checkForUpdate (1.0.6) ---

test('checkForUpdate repo: 404 releases falls back to the main-branch tarball', async () => {
  const src = { kind: 'repo', repo: 'tyrantping/ARIES' };
  const fetchImpl = mockTarballFetch({ releaseStatus: 404, headStatus: 200 });
  const res = await updater.checkForUpdate(src, '1.0.5', fetchImpl);
  assert.equal(res.available, 'unknown');
  assert.equal(res.via, 'tarball');
  assert.equal(res.url, 'https://codeload.github.com/tyrantping/ARIES/tar.gz/refs/heads/main');
  assert.ok(fetchImpl.calls.some((u) => u.includes('releases/latest')));
  assert.ok(fetchImpl.calls.some((u) => u.includes('codeload.github.com')));
});

test('checkForUpdate repo: release asset is preferred, tarball never fetched', async () => {
  const src = { kind: 'repo', repo: 'tyrantping/ARIES' };
  const fetchImpl = mockTarballFetch({
    releaseStatus: 200,
    releaseBody: { tag_name: 'v1.0.6', zipball_url: 'https://api.github.com/repos/tyrantping/ARIES/zipball/v1.0.6' },
  });
  const res = await updater.checkForUpdate(src, '1.0.5', fetchImpl);
  assert.equal(res.available, true);
  assert.equal(res.latest, '1.0.6');
  assert.equal(res.url, 'https://api.github.com/repos/tyrantping/ARIES/zipball/v1.0.6');
  assert.equal(res.via, undefined);
  assert.equal(fetchImpl.calls.some((u) => u.includes('codeload.github.com')), false);
});

test('checkForUpdate repo: release without a usable zip asset falls back to tarball', async () => {
  const src = { kind: 'repo', repo: 'tyrantping/ARIES' };
  const fetchImpl = mockTarballFetch({
    releaseStatus: 200,
    releaseBody: { tag_name: 'v1.0.6' }, // no zipball_url
    headStatus: 200,
  });
  const res = await updater.checkForUpdate(src, '1.0.5', fetchImpl);
  assert.equal(res.available, 'unknown');
  assert.equal(res.via, 'tarball');
  assert.match(res.url, /codeload\.github\.com\/tyrantping\/ARIES\/tar\.gz\/refs\/heads\/main/);
});

test('checkForUpdate repo: 404 releases AND 404 tarball reports no releases', async () => {
  const src = { kind: 'repo', repo: 'tyrantping/ARIES' };
  const res = await updater.checkForUpdate(src, '1.0.5', mockTarballFetch({ releaseStatus: 404, headStatus: 404 }));
  assert.equal(res.available, false);
  assert.match(res.error, /no releases/);
});

// --- tar.gz reader unit tests (1.0.6) ---

test('tarball reader round-trips files incl. one-folder-deep layout and long names, blocks traversal', (t) => {
  const dir = tmpdir(t, 'aries-upd-tar-');
  const longName = 'aries-md-main/' + 'a'.repeat(120) + '.txt';
  const tg = path.join(dir, 'a.tar.gz');
  makeTarball(tg, {
    'aries-md-main/index.js': "'use strict';\n",
    'aries-md-main/package.json': JSON.stringify({ version: '1.0.6' }),
    'aries-md-main/lib/nested.js': 'nested content',
    [longName]: 'long-name content',
  });
  const listing = tarball.listEntries(tg);
  const names = listing.entries.map((e) => e.name);
  assert.ok(names.includes('aries-md-main/index.js'));
  assert.ok(names.includes(longName));
  assert.equal(
    tarball.readEntry(tg, 'aries-md-main/package.json').toString('utf8'),
    JSON.stringify({ version: '1.0.6' })
  );
  const out = path.join(dir, 'out');
  const res = tarball.extractTarball(tg, out);
  assert.deepEqual(res.extracted.sort(), [
    'aries-md-main/index.js',
    'aries-md-main/lib/nested.js',
    'aries-md-main/package.json',
    longName,
  ].sort());
  assert.equal(fs.readFileSync(path.join(out, 'aries-md-main', 'lib', 'nested.js'), 'utf8'), 'nested content');
  assert.equal(fs.readFileSync(path.join(out, longName), 'utf8'), 'long-name content');

  const evil = path.join(dir, 'evil.tar.gz');
  makeTarball(evil, { '../escape.txt': 'nope' });
  assert.throws(() => tarball.extractTarball(evil, path.join(dir, 'out2')), /Unsafe entry/);

  const notGzip = path.join(dir, 'plain.tar');
  fs.writeFileSync(notGzip, 'not gzip at all');
  assert.throws(() => tarball.listEntries(notGzip), /gzip/);
});

test('verifyTarball accepts one-folder-deep layout and rejects missing package.json', (t) => {
  const dir = tmpdir(t, 'aries-upd-vtar-');
  const good = path.join(dir, 'good.tar.gz');
  makeTarball(good, {
    'ARIES-main/index.js': "'use strict';\n",
    'ARIES-main/package.json': JSON.stringify({ version: '1.0.6' }),
  });
  const ok = updater.verifyTarball(good);
  assert.equal(ok.ok, true);
  assert.equal(ok.version, '1.0.6');
  assert.equal(ok.rootPrefix, 'ARIES-main/');
  assert.equal(ok.format, 'tarball');

  const noPkg = path.join(dir, 'nopkg.tar.gz');
  makeTarball(noPkg, { 'ARIES-main/index.js': "'use strict';\n" });
  const bad = updater.verifyTarball(noPkg);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /index\.js \+ package\.json/);

  // verifyArchive sniffs the format from magic bytes, not the extension.
  const misnamed = path.join(dir, 'weird.zip');
  fs.copyFileSync(good, misnamed);
  const sniffed = updater.verifyArchive(misnamed);
  assert.equal(sniffed.ok, true);
  assert.equal(sniffed.format, 'tarball');
});

// --- performUpdate via tarball (1.0.6) ---

test('performUpdate: tarball fallback installs a newer version, one folder deep, preserving state', async (t) => {
  const root = tmpdir(t, 'aries-upd-tarflow-');
  fakeProject(root, '1.0.5');
  const tg = path.join(root, 'new.tar.gz');
  makeTarball(tg, {
    'ARIES-main/index.js': "'use strict';\n// NEW index v1.0.6 from tarball\n",
    'ARIES-main/package.json': JSON.stringify({ name: 'aries-md', version: '1.0.6' }),
    'ARIES-main/lib/newfile.js': "'use strict';\n",
    'ARIES-main/sessions/creds.json': '{"me":"STOLEN"}',
    'ARIES-main/data/aries.json': '{"owner":"STOLEN"}',
    'ARIES-main/.env': 'OWNER_NUMBER=+1000000000\n',
  });
  const res = await updater.performUpdate({
    projectRoot: root,
    installedVersion: '1.0.5',
    source: { kind: 'repo', repo: 'tyrantping/ARIES' },
    fetchImpl: mockTarballFetch({ releaseStatus: 404, headStatus: 200 }),
    downloadFn: async (_url, dest) => { fs.copyFileSync(tg, dest); },
    execFn: mockExecFactory(false, false),
    timestamp: '2026-12-11T13-00-10-000Z',
  });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.from, '1.0.5');
  assert.equal(res.to, '1.0.6');
  assert.match(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), /NEW index v1\.0\.6 from tarball/);
  assert.equal(fs.existsSync(path.join(root, 'lib', 'newfile.js')), true);
  assert.equal(fs.existsSync(path.join(root, 'ARIES-main')), false, 'one-folder-deep prefix flattened away');
  assert.equal(fs.readFileSync(path.join(root, 'sessions', 'creds.json'), 'utf8'), '{"me":"old-session"}');
  assert.equal(fs.readFileSync(path.join(root, 'data', 'aries.json'), 'utf8'), '{"owner":"old-data"}');
  assert.equal(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'OWNER_NUMBER=+254700000000\n');
  const flag = JSON.parse(fs.readFileSync(path.join(root, 'data', 'last-update.json'), 'utf8'));
  assert.equal(flag.from, '1.0.5');
  assert.equal(flag.to, '1.0.6');
  updater._resetForTests();
});

test('performUpdate: tarball with an older/equal version is not applied', async (t) => {
  const root = tmpdir(t, 'aries-upd-tarold-');
  fakeProject(root, '1.0.6');
  const tg = path.join(root, 'old.tar.gz');
  makeTarball(tg, {
    'ARIES-main/index.js': "'use strict';\n// OLD\n",
    'ARIES-main/package.json': JSON.stringify({ version: '1.0.6' }),
  });
  const res = await updater.performUpdate({
    projectRoot: root,
    installedVersion: '1.0.6',
    source: { kind: 'repo', repo: 'tyrantping/ARIES' },
    fetchImpl: mockTarballFetch({ releaseStatus: 404, headStatus: 200 }),
    downloadFn: async (_url, dest) => { fs.copyFileSync(tg, dest); },
    execFn: mockExecFactory(false, false),
    timestamp: '2026-12-11T13-00-11-000Z',
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /already up to date/);
  assert.match(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), /old index v1\.0\.6/);
  assert.equal(fs.existsSync(path.join(root, 'backups')), false, 'no backup when not newer');
  updater._resetForTests();
});

test('performUpdate: tarball missing package.json is rejected, nothing installed', async (t) => {
  const root = tmpdir(t, 'aries-upd-tarnopkg-');
  fakeProject(root, '1.0.5');
  const tg = path.join(root, 'nopkg.tar.gz');
  makeTarball(tg, { 'ARIES-main/index.js': "'use strict';\n// NEW\n" });
  const res = await updater.performUpdate({
    projectRoot: root,
    installedVersion: '1.0.5',
    source: { kind: 'repo', repo: 'tyrantping/ARIES' },
    fetchImpl: mockTarballFetch({ releaseStatus: 404, headStatus: 200 }),
    downloadFn: async (_url, dest) => { fs.copyFileSync(tg, dest); },
    execFn: mockExecFactory(false, false),
    timestamp: '2026-12-11T13-00-12-000Z',
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /index\.js \+ package\.json/);
  assert.match(fs.readFileSync(path.join(root, 'index.js'), 'utf8'), /old index v1\.0\.5/);
  assert.equal(fs.existsSync(path.join(root, 'backups')), false, 'no backup on verification failure');
  updater._resetForTests();
});

// --- plugin: .checkupdate names the source it checked (1.0.6) ---

test('plugin .checkupdate with the default repo names the repo it checked', async (t) => {
  const plugin = require('../plugins/commands/update');
  const db = require('../lib/database');
  const replies = [];
  const ctx = {
    sender: '254712345678@s.whatsapp.net',
    config: { OWNER_NUMBER: '+254712345678', UPDATE_URL: '', UPDATE_REPO: 'tyrantping/ARIES' },
    db,
    sock: null,
    command: 'checkupdate',
    reply: async (text) => { replies.push(text); },
  };
  const realFetch = globalThis.fetch;
  // No release on the repo, but the main-branch tarball exists.
  globalThis.fetch = mockTarballFetch({ releaseStatus: 404, headStatus: 200 });
  try {
    await plugin.execute(ctx);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(replies.length >= 2, `expected >=2 replies, got ${replies.length}`);
  assert.doesNotMatch(replies[0], /tyrantping/i);
  assert.doesNotMatch(replies[0], /github\.com/i);
  assert.doesNotMatch(replies[0], /https?:\/\//i);
  assert.match(replies[1], /main-branch tarball/);
  assert.doesNotMatch(replies[1], /tyrantping/i);
  assert.doesNotMatch(replies[1], /github\.com/i);
  assert.doesNotMatch(replies[1], /https?:\/\//i);
});
