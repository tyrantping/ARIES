'use strict';

/**
 * tests/ytdlp.test.js — ARIES MD 1.0.4
 * yt-dlp auto-provisioning (lib/ytdlp.js):
 *  - a stubbed download writes a fake binary → ensureYtDlp returns it
 *    as 'bundled' and it runs --version.
 *  - a failing download → { ok: false } with a clear error, never a
 *    fake file or a fake success.
 *  - YTDLP_PATH override is honoured.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ytdlp = require('../lib/ytdlp');

function fakeBinaryScript() {
  return '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2099.01.01-test"; exit 0; fi\necho "fake yt-dlp"\n';
}

test('stubbed auto-download provisions a working bundled binary', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aries-ytdlp-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const prevBinDir = process.env.YTDLP_BIN_DIR;
  const prevPath = process.env.YTDLP_PATH;
  delete process.env.YTDLP_PATH;
  process.env.YTDLP_BIN_DIR = dir;
  ytdlp._resetForTests();
  try {
    const res = await ytdlp.ensureYtDlp({
      _downloadFn: async (url, dest) => {
        assert.match(url, /github\.com\/yt-dlp\/yt-dlp/, 'download must come from the official yt-dlp releases');
        fs.writeFileSync(dest, fakeBinaryScript(), { mode: 0o755 });
      },
    });
    // If the host already has a system yt-dlp, that wins — still a real binary.
    assert.equal(res.ok, true);
    assert.ok(res.version, 'a version string must be reported');
    assert.ok(res.path, 'a binary path must be reported');
    if (res.source === 'bundled') {
      assert.ok(fs.existsSync(path.join(dir, 'yt-dlp')), 'bundled binary must exist on disk');
      assert.equal(res.version, '2099.01.01-test');
    }
  } finally {
    if (prevBinDir === undefined) delete process.env.YTDLP_BIN_DIR;
    else process.env.YTDLP_BIN_DIR = prevBinDir;
    if (prevPath === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = prevPath;
    ytdlp._resetForTests();
  }
});

test('failed auto-download returns a clear error, never a fake success', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aries-ytdlp-fail-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const prevBinDir = process.env.YTDLP_BIN_DIR;
  const prevPath = process.env.YTDLP_PATH;
  delete process.env.YTDLP_PATH;
  process.env.YTDLP_BIN_DIR = dir;
  ytdlp._resetForTests();
  try {
    const res = await ytdlp.ensureYtDlp({
      _downloadFn: async () => { throw new Error('no network here'); },
    });
    if (res.source === 'system') {
      t.skip('host already has a system yt-dlp, so no download was attempted');
      return;
    }
    assert.equal(res.ok, false);
    assert.match(res.error, /yt-dlp is not installed/);
    assert.ok(!res.path, 'no binary path on failure');
  } finally {
    if (prevBinDir === undefined) delete process.env.YTDLP_BIN_DIR;
    else process.env.YTDLP_BIN_DIR = prevBinDir;
    if (prevPath === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = prevPath;
    ytdlp._resetForTests();
  }
});

test('YTDLP_PATH override is honoured', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aries-ytdlp-env-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const fake = path.join(dir, 'my-ytdlp');
  fs.writeFileSync(fake, fakeBinaryScript(), { mode: 0o755 });
  const prev = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = fake;
  ytdlp._resetForTests();
  try {
    const res = await ytdlp.ensureYtDlp();
    assert.equal(res.ok, true);
    assert.equal(res.path, fake);
    assert.equal(res.source, 'env');
  } finally {
    if (prev === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = prev;
    ytdlp._resetForTests();
  }
});
