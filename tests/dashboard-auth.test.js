'use strict';

/**
 * tests/dashboard-auth.test.js — dashboard login + secret hygiene.
 *
 * Starts the real dashboard (dashboard/server.js) on an ephemeral port
 * (PORT=0) with a throwaway DASHBOARD_PASS, using stub db/pluginLoader/
 * updateManager objects so no real bot state is involved.
 *
 * Requires `express` (npm install) to run; `node --check` only verifies
 * syntax. Run: node --test tests/dashboard-auth.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createServer } = require('../dashboard/server');

const TEST_PASSWORD = 'test-dashboard-pass-123';

const stubDb = {
  get: (key, fallback) => (key === 'toggles' ? {} : fallback),
  setToggle: () => true,
  getToggle: () => undefined,
  listProposals: () => [],
  listHistory: () => [],
  getLogs: () => [],
};

const stubLoader = {
  listStatus: () => [
    { name: 'ping', category: 'general', commands: ['ping'], enabled: true, file: 'plugins/commands/ping.js' },
  ],
  listCommands: () => ['ping'],
  getErrors: () => [],
  setEnabled: (name, enabled) => ({ name, enabled }),
  reload: () => ({}),
};

const stubUpdateManager = {
  listProposals: () => [],
  listHistory: () => [],
};

const testConfig = {
  BOT_NAME: 'ARIES MD',
  PREFIX: '.',
  DASHBOARD_PASS: TEST_PASSWORD,
  PORT: 0,
  AI_PROVIDER: 'test-provider',
  AI_API_KEY: 'sk-test-key-that-must-never-leak',
  AI_MODEL: 'test-model',
  AI_BASE_URL: '',
  MAX_DOWNLOAD_MB: 50,
  EVOLVE_CHECK_INTERVAL_HOURS: 24,
  WA_BROWSER: 'web',
};

let server;
let base;

test.before(async () => {
  process.env.DASHBOARD_PASS = TEST_PASSWORD;
  server = createServer({
    config: testConfig,
    db: stubDb,
    pluginLoader: stubLoader,
    updateManager: stubUpdateManager,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  const port = await server.ready;
  assert.ok(port, 'server reports an ephemeral port');
  base = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (server) await server.close();
  delete process.env.DASHBOARD_PASS;
});

async function postLogin(password) {
  return fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
}

test('/health works without auth and leaks nothing', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.version, require('../package.json').version);
  assert.ok(!JSON.stringify(body).toLowerCase().includes('password'));
});

test('wrong password -> 401 with no hint', async () => {
  const res = await postLogin('definitely-wrong');
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(typeof body.error, 'string');
  assert.ok(!body.error.toLowerCase().includes('test-dashboard-pass'));
  assert.ok(!res.headers.get('set-cookie'), 'no session cookie on failure');
});

test('correct password -> 200 + httpOnly session cookie', async () => {
  const res = await postLogin(TEST_PASSWORD);
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie') || '';
  assert.match(setCookie, /aries_session=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.ok(!setCookie.includes(TEST_PASSWORD), 'cookie must not contain the password');
});

test('unauthenticated /api/* is rejected', async () => {
  for (const p of ['/api/status', '/api/plugins', '/api/toggles', '/api/logs', '/api/diagnostics', '/api/evolve/proposals', '/api/pairing']) {
    const res = await fetch(`${base}${p}`);
    assert.equal(res.status, 401, `${p} should require auth`);
  }
});

test('authenticated /api/status contains no secrets', async () => {
  const login = await postLogin(TEST_PASSWORD);
  const cookie = login.headers.get('set-cookie');
  assert.ok(cookie, 'login sets a cookie');
  const res = await fetch(`${base}/api/status`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.botName, 'ARIES MD');
  assert.equal(body.connection, 'unknown');
  assert.equal(body.plugins.count, 1);
  assert.equal(body.commands, 1);
  const text = JSON.stringify(body).toLowerCase();
  for (const banned of ['password', 'api_key', 'api-key', 'sk-test', 'dashboard_pass', 'session', 'aries_session']) {
    assert.ok(!text.includes(banned), `/api/status must not contain "${banned}"`);
  }
});

test('authenticated /api/plugins and /api/toggles work', async () => {
  const login = await postLogin(TEST_PASSWORD);
  const cookie = login.headers.get('set-cookie');
  const plugins = await fetch(`${base}/api/plugins`, { headers: { cookie } });
  assert.equal(plugins.status, 200);
  const pluginsBody = await plugins.json();
  assert.equal(pluginsBody.plugins.length, 1);

  const toggles = await fetch(`${base}/api/toggles`, { headers: { cookie } });
  assert.equal(toggles.status, 200);
  assert.deepEqual((await toggles.json()).toggles, {});
});

test('logout invalidates the session', async () => {
  const login = await postLogin(TEST_PASSWORD);
  const cookie = login.headers.get('set-cookie');
  const out = await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie } });
  assert.equal(out.status, 200);
  const after = await fetch(`${base}/api/status`, { headers: { cookie } });
  assert.equal(after.status, 401);
});
