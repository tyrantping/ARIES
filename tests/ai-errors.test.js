'use strict';

/**
 * tests/ai-errors.test.js — AI chat error behaviour.
 *
 * STATUS AT THE TIME OF WRITING: there is no lib/ai.js yet (AI lives only
 * as config keys + the .ai plugin help text; plugins/commands/ai/ is
 * empty). So the chat tests below SKIP with a clear reason until the AI
 * module exists, and the one test that can run today asserts the no-key
 * configuration state directly. When lib/ai.js lands it must export a
 * chat-like function — `chat`, `ask`, `askAI` or `complete` — taking
 * (prompt, opts) and honouring opts.apiKey (or the configured key).
 *
 * Required behaviour once the module exists:
 *  - no key -> a clean error mentioning configuration (never a raw
 *    provider error, and the key must never appear in the error text);
 *  - a second rapid call while rate-limited -> a rate-limit error, not a
 *    second provider call.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildConfig } = require('../config');

let ai = null;
let aiLoadError = null;
try {
  ai = require('../lib/ai');
} catch (err) {
  ai = null;
  aiLoadError = err;
}

function chatFn() {
  if (!ai) return null;
  return ai.chat || ai.ask || ai.askAI || ai.complete || null;
}

test('no-key configuration state is detectable (AI_API_KEY empty by default)', () => {
  const cfg = buildConfig({});
  assert.equal(cfg.AI_API_KEY, '', 'no key configured without env');
  assert.equal(cfg.AI_PROVIDER, '');
});

test('AI chat with no key fails with a clean configuration error', async (t) => {
  const fn = chatFn();
  if (!fn) {
    t.skip(`requires lib/ai.js (not yet created${aiLoadError ? `: ${aiLoadError.code || aiLoadError.message}` : ''})`);
    return;
  }
  const fakeKey = 'sk-test-key-must-never-appear-in-errors';
  let err = null;
  try {
    await fn('hello', { apiKey: '' });
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'chat without a key must fail, not hang or return fake output');
  assert.match(err.message, /config/i, 'error must mention configuration');
  assert.ok(!err.message.includes(fakeKey), 'error must never contain an API key');
  assert.ok(!err.message.includes('sk-test'), 'error must never contain an API key');
});

test('rate limit blocks a second rapid call', async (t) => {
  const fn = chatFn();
  if (!fn) {
    t.skip('requires lib/ai.js (not yet created)');
    return;
  }
  if (!process.env.AI_API_KEY) {
    t.skip('requires a configured AI key — rate limiting only applies to real calls, not to the no-key configuration error');
    return;
  }
  // Fire two calls back to back; at most one may reach the provider.
  const results = await Promise.allSettled([
    fn('Say "one".', {}),
    fn('Say "two".', {}),
  ]);
  const rateLimited = results.some((r) =>
    r.status === 'rejected' && /rate.?limit|too many/i.test(r.reason && r.reason.message || '')
  );
  const succeeded = results.filter((r) => r.status === 'fulfilled');
  assert.ok(
    rateLimited || succeeded.length <= 1,
    'second rapid call must be rate-limited (or only one call may succeed)'
  );
});
