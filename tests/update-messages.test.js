'use strict';

/**
 * tests/update-messages.test.js — ARIES MD 1.0.7 (Fix 6)
 * No update-related WhatsApp reply may expose a link or identify the
 * update source: no URLs, no github.com, no repo name. The updater
 * behaviour itself is unchanged (default source, tarball fallback).
 * Every reply string the .checkupdate / .update plugin can send is
 * collected across all reachable branches and checked.
 * (The .update downloading / done branches need a real download and
 * restart, so they are not executed here; their strings contain only
 * version numbers and generic words, verified by reading update.js.)
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const updater = require('../lib/updater');
const plugin = require('../plugins/commands/update');

const FORBIDDEN = ['http', 'github.com', 'tyrantping'];

function assertNoLinks(text, where) {
  assert.equal(typeof text, 'string', `${where}: reply must be a string`);
  for (const bad of FORBIDDEN) {
    assert.ok(
      !text.toLowerCase().includes(bad),
      `${where}: reply must not contain ${JSON.stringify(bad)} — got: ${JSON.stringify(text)}`
    );
  }
}

/** Mock fetch that routes by URL substring; records every URL called. */
function mockFetchByUrl(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push(String(url));
    for (const [match, make] of routes) {
      if (String(url).includes(match)) return make(url, opts);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  fn.calls = calls;
  return fn;
}

function releaseFetch(tag, status = 200) {
  return mockFetchByUrl([
    ['releases/latest', () => ({ ok: status >= 200 && status < 300, status, json: async () => ({ tag_name: tag, zipball_url: 'https://example.invalid/zip' }) })],
    ['codeload', () => ({ ok: true, status: 200 })],
  ]);
}

function tarballFetch(releaseStatus = 404, headStatus = 200) {
  return mockFetchByUrl([
    ['releases/latest', () => ({ ok: false, status: releaseStatus, json: async () => ({ message: 'Not Found' }) })],
    ['codeload', () => ({ ok: headStatus >= 200 && headStatus < 300, status: headStatus })],
  ]);
}

async function runPlugin(command, config, fetchImpl) {
  const replies = [];
  const ctx = {
    sender: '254712345678@s.whatsapp.net',
    config,
    db: require('../lib/database'),
    sock: null,
    command,
    reply: async (text) => { replies.push(text); },
  };
  const realFetch = globalThis.fetch;
  if (fetchImpl) globalThis.fetch = fetchImpl;
  try {
    await plugin.execute(ctx);
  } finally {
    globalThis.fetch = realFetch;
  }
  return replies;
}

const OWNER_CONFIG = (over) => ({
  OWNER_NUMBER: '+254712345678', UPDATE_URL: '', UPDATE_REPO: 'owner/repo', ...(over || {}),
});

// --- setup instructions (the unconfigured reply) ---------------------------

test('setupInstructions() names no source and prints no link', () => {
  const text = updater.setupInstructions();
  assertNoLinks(text, 'setupInstructions');
  assert.doesNotMatch(text, /github\.com/i);
  assert.doesNotMatch(text, /tyrantping/i);
  // Still useful: it says what to do and where the steps live.
  assert.match(text, /Push the bot code/);
  assert.match(text, /UPDATE_REPO/);
  assert.match(text, /UPDATE_SETUP\.md/);
  assert.match(text, /restart the bot once/i);
});

// --- updater error strings (they are interpolated into replies) ------------

test('checkForUpdate error strings name no source and print no link', async () => {
  const cases = [];
  cases.push(await updater.checkForUpdate(null, '1.0.7'));
  cases.push(await updater.checkForUpdate({ kind: 'repo', repo: 'not-a-repo', invalid: true }, '1.0.7'));
  cases.push(await updater.checkForUpdate(
    { kind: 'repo', repo: 'someone/something' }, '1.0.7',
    async () => { throw new Error('boom'); }
  ));
  cases.push(await updater.checkForUpdate(
    { kind: 'repo', repo: 'someone/something' }, '1.0.7',
    mockFetchByUrl([
      ['releases/latest', () => ({ ok: false, status: 404, json: async () => ({}) })],
      ['codeload', () => ({ ok: false, status: 404 })],
    ])
  ));
  cases.push(await updater.checkForUpdate(
    { kind: 'repo', repo: 'someone/something' }, '1.0.7',
    mockFetchByUrl([['releases/latest', () => ({ ok: false, status: 500, json: async () => ({}) })]])
  ));
  cases.push(await updater.checkForUpdate(
    { kind: 'url', url: 'https://example.invalid/a.zip' }, '1.0.7',
    async () => { throw new Error('boom'); }
  ));
  for (const c of cases) {
    assert.ok(c.error, 'expected an error string');
    assertNoLinks(c.error, 'checkForUpdate error');
  }
});

// --- plugin replies, every reachable branch --------------------------------

test('.checkupdate replies contain no link (unconfigured / up-to-date / newer / tarball / error)', async () => {
  const all = [];
  all.push(...await runPlugin('checkupdate', OWNER_CONFIG({ UPDATE_URL: '', UPDATE_REPO: '' }), null));
  all.push(...await runPlugin('checkupdate', OWNER_CONFIG(), releaseFetch('v1.0.7')));
  all.push(...await runPlugin('checkupdate', OWNER_CONFIG(), releaseFetch('v9.9.9')));
  all.push(...await runPlugin('checkupdate', OWNER_CONFIG(), tarballFetch(404, 200)));
  all.push(...await runPlugin('checkupdate', OWNER_CONFIG(), releaseFetch(null, 500)));
  assert.ok(all.length >= 6, `expected replies from every branch, got ${all.length}`);
  for (const [i, r] of all.entries()) assertNoLinks(r, `.checkupdate reply ${i}`);
  assert.ok(all.some((r) => /up to date/i.test(r)), 'up-to-date branch must be present');
  assert.ok(all.some((r) => /Update available/i.test(r)), 'newer-found branch must be present');
  assert.ok(all.some((r) => /main-branch tarball/i.test(r)), 'tarball branch must be present');
  assert.ok(all.some((r) => /Could not check for updates/i.test(r)), 'error branch must be present');
});

test('.update replies contain no link (unconfigured / up-to-date / check-error)', async () => {
  const all = [];
  all.push(...await runPlugin('update', OWNER_CONFIG({ UPDATE_URL: '', UPDATE_REPO: '' }), null));
  all.push(...await runPlugin('update', OWNER_CONFIG(), releaseFetch('v1.0.7')));
  all.push(...await runPlugin('update', OWNER_CONFIG(), releaseFetch(null, 500)));
  assert.ok(all.length >= 3, `expected replies from every reachable branch, got ${all.length}`);
  for (const [i, r] of all.entries()) assertNoLinks(r, `.update reply ${i}`);
  assert.ok(all.some((r) => /Already up to date/i.test(r)), 'up-to-date branch must be present');
  assert.ok(all.some((r) => /Could not check for updates/i.test(r)), 'check-error branch must be present');
});

test('the updater behaviour is unchanged: default source and tarball fallback still work', async () => {
  const { buildConfig } = require('../config');
  assert.equal(buildConfig({}).UPDATE_REPO, 'tyrantping/ARIES');
  const res = await updater.checkForUpdate(
    { kind: 'repo', repo: 'tyrantping/ARIES' }, '1.0.7', tarballFetch(404, 200)
  );
  assert.equal(res.available, 'unknown');
  assert.equal(res.via, 'tarball');
  assert.match(res.url, /codeload\.github\.com/);
});
