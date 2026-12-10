'use strict';

/**
 * tests/downloader-validation.test.js — lib/downloader.js
 *
 *   validateUrl(url, allowedHosts) -> { ok, reason, parsed }
 *   checkSizeLimit(bytes)          -> { ok, reason } (uses MAX_DOWNLOAD_MB)
 *   ytDlpAvailable()               -> { available, version }
 *   downloadWithYtDlp(url, opts)  -> throws a clean error when yt-dlp is
 *                                     missing; never a raw spawn error.
 *
 * The real API takes no binary-path override, so "yt-dlp missing" is
 * tested through the real availability check: when yt-dlp IS installed
 * the missing-binary test skips (it would otherwise start a real
 * download). No real download is attempted here — see
 * tests/live-integration.test.js for the opt-in live download test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const downloader = require('../lib/downloader');
const { config } = require('../config');

const YOUTUBE_HOSTS = ['youtube.com', 'youtu.be', 'www.youtube.com'];
const TIKTOK_HOSTS = ['tiktok.com', 'www.tiktok.com'];

test('validateUrl accepts valid https URLs on allowed hosts', () => {
  const ok = downloader.validateUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', YOUTUBE_HOSTS);
  assert.equal(ok.ok, true);
  assert.equal(ok.parsed.hostname, 'www.youtube.com');

  const short = downloader.validateUrl('https://youtu.be/dQw4w9WgXcQ', YOUTUBE_HOSTS);
  assert.equal(short.ok, true);

  const sub = downloader.validateUrl('https://m.tiktok.com/@user/video/123', TIKTOK_HOSTS);
  assert.equal(sub.ok, true, 'subdomains of an allowed host are accepted');
});

test('validateUrl rejects bad hosts, non-http schemes and garbage', () => {
  const wrongHost = downloader.validateUrl('https://evil.example.com/video', YOUTUBE_HOSTS);
  assert.equal(wrongHost.ok, false);
  assert.match(wrongHost.reason, /not allowed/i);

  const ftp = downloader.validateUrl('ftp://youtube.com/file', YOUTUBE_HOSTS);
  assert.equal(ftp.ok, false);
  assert.match(ftp.reason, /http/i);

  const garbage = downloader.validateUrl('not a url at all', YOUTUBE_HOSTS);
  assert.equal(garbage.ok, false);

  assert.equal(downloader.validateUrl('', YOUTUBE_HOSTS).ok, false);
  assert.equal(downloader.validateUrl(null, YOUTUBE_HOSTS).ok, false);
});

test('validateUrl with no allow-list accepts any http(s) URL', () => {
  assert.equal(downloader.validateUrl('https://example.com/x.mp4').ok, true);
  assert.equal(downloader.validateUrl('http://example.com/x.mp4').ok, true);
});

test('checkSizeLimit enforces MAX_DOWNLOAD_MB', () => {
  const maxBytes = (config.MAX_DOWNLOAD_MB || 50) * 1024 * 1024;
  assert.equal(downloader.checkSizeLimit(1024).ok, true);
  assert.equal(downloader.checkSizeLimit(maxBytes).ok, true, 'exactly at the limit is allowed');
  const over = downloader.checkSizeLimit(maxBytes + 1);
  assert.equal(over.ok, false);
  assert.match(over.reason, new RegExp(`${config.MAX_DOWNLOAD_MB}`), 'error names the limit');
  assert.equal(downloader.checkSizeLimit(NaN).ok, false);
  assert.equal(downloader.checkSizeLimit(undefined).ok, false);
});

test('yt-dlp missing produces a clean error (skips when yt-dlp is installed)', async (t) => {
  const avail = await downloader.ytDlpAvailable();
  if (avail.available) {
    t.skip(`yt-dlp is installed here (${avail.version}) — missing-binary case cannot be tested without a real download`);
    return;
  }
  await assert.rejects(
    () => downloader.downloadWithYtDlp('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
    (err) => {
      assert.match(err.message, /yt-dlp is not installed/i);
      assert.ok(!/ENOENT/.test(err.message), 'no raw spawn error leaks through');
      assert.ok(!/spawn/.test(err.message), 'no raw spawn error leaks through');
      return true;
    }
  );
});
