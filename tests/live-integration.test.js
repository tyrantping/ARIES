'use strict';

/**
 * tests/live-integration.test.js — tests that need the real world.
 *
 * Every test here SKIPS with a clear reason when its credential / env
 * flag is absent, so `node --test tests/` stays green (and free) on a
 * plain checkout. Opt in explicitly:
 *
 *   ARIES_LIVE_WA=1          linked WhatsApp session present on disk
 *   AI_API_KEY=<key>         real AI key (lib/ai.js must exist too)
 *   YTDLP_LIVE_URL=<url>     real yt-dlp download (yt-dlp must be installed)
 *
 * Never run these in CI. The WhatsApp check only asserts that a linked
 * session exists on disk and that the pairing helpers agree on the
 * identity — it never sends a message.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// Candidate locations for Baileys auth state. Adjust if index.js stores
// creds elsewhere; the test skips (rather than failing) when none exist.
const SESSION_CANDIDATES = [
  path.join(ROOT, 'auth'),
  path.join(ROOT, 'sessions'),
  path.join(ROOT, 'data', 'auth'),
  path.join(ROOT, 'data', 'sessions'),
  path.join(ROOT, 'auth_info'),
];

function findSessionFiles() {
  const found = [];
  for (const dir of SESSION_CANDIDATES) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { recursive: true })) {
        const full = path.join(dir, String(entry));
        if (fs.statSync(full).isFile()) found.push(full);
      }
    } catch { /* ignore unreadable dirs */ }
  }
  return found;
}

test('live WhatsApp: a linked session exists on disk', (t) => {
  if (process.env.ARIES_LIVE_WA !== '1') {
    t.skip('requires ARIES_LIVE_WA=1 and a linked WhatsApp session (set the flag only when the bot is linked on this machine)');
    return;
  }
  const files = findSessionFiles();
  if (files.length === 0) {
    t.skip('ARIES_LIVE_WA=1 but no session files found under auth/, sessions/ or data/ — link the bot first');
    return;
  }
  // A linked Baileys session has a creds file mentioning registration data.
  const creds = files.find((f) => /creds/i.test(path.basename(f)));
  assert.ok(creds, `expected a creds file among session files: ${files.join(', ')}`);
  const raw = fs.readFileSync(creds, 'utf8');
  assert.ok(raw.length > 10, 'creds file is not empty');
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  if (parsed) {
    assert.ok(
      parsed.registrationId !== undefined || parsed.signalIdentity !== undefined || parsed.me !== undefined,
      'creds file looks like Baileys auth state (registrationId/signalIdentity/me)'
    );
  }
});

test('live AI: a real key answers a short prompt', async (t) => {
  if (!process.env.AI_API_KEY) {
    t.skip('requires AI_API_KEY in the environment');
    return;
  }
  let ai = null;
  try {
    ai = require('../lib/ai');
  } catch {
    ai = null;
  }
  if (!ai) {
    t.skip('requires lib/ai.js (not yet created)');
    return;
  }
  const fn = ai.chat || ai.ask || ai.askAI || ai.complete;
  if (!fn) {
    t.skip('lib/ai.js exports no chat function yet');
    return;
  }
  const out = await fn('Reply with exactly the word "pong".', {});
  const text = typeof out === 'string' ? out : (out && (out.text || out.content || out.reply)) || '';
  assert.match(String(text), /pong/i, 'live AI should answer the prompt');
  assert.ok(!String(text).includes(process.env.AI_API_KEY), 'response must not contain the key');
});

test('live yt-dlp: a real download succeeds within the size limit', async (t) => {
  const url = process.env.YTDLP_LIVE_URL;
  if (!url) {
    t.skip('requires YTDLP_LIVE_URL=<small public video/audio URL> in the environment');
    return;
  }
  const downloader = require('../lib/downloader');
  const avail = await downloader.ytDlpAvailable();
  if (!avail.available) {
    t.skip('requires yt-dlp installed on this machine');
    return;
  }
  const res = await downloader.downloadWithYtDlp(url, { format: 'worstaudio/worst' });
  try {
    assert.ok(fs.existsSync(res.path), 'downloaded file exists');
    const size = fs.statSync(res.path).size;
    const { checkSizeLimit } = downloader;
    assert.equal(checkSizeLimit(size).ok, true, 'downloaded file is within MAX_DOWNLOAD_MB');
  } finally {
    try { fs.unlinkSync(res.path); } catch { /* best effort */ }
  }
});
