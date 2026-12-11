'use strict';

/**
 * tests/dashboard-public.test.js — public landing page (GET /public +
 * GET /api/public).
 *
 * GET / is the authed dashboard (login + app), so the public page lives
 * at /public: a static shell with live public facts filled in by the
 * server (version, online state, uptime, plugin/command counts, grouped
 * command list from the real plugin loader). Nothing secret may appear
 * on it: no owner number, no credentials, no session data, no API keys.
 *
 * Also guards the neighbours: /pair still serves its page, and the
 * authed dashboard still requires a login.
 *
 * Requires `express` (npm install) to run; `node --check` only verifies
 * syntax. Run: node --test tests/dashboard-public.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createServer } = require('../dashboard/server');
const loader = require('../lib/pluginLoader');
const pkg = require('../package.json');

const TEST_PASSWORD = 'test-dashboard-pass-123';

const stubDb = {
  get: (key, fallback) => (key === 'toggles' ? {} : fallback),
  setToggle: () => true,
  getToggle: () => undefined,
  listProposals: () => [],
  listHistory: () => [],
  getLogs: () => [],
};

const testConfig = {
  BOT_NAME: 'ARIES MD',
  PREFIX: '.',
  DASHBOARD_PASS: TEST_PASSWORD,
  PORT: 0,
  WA_BROWSER: 'web',
};

let server;
let base;
// Real command names from the loader (enabled plugins only — exactly
// what the public page renders), so the assertions below are about
// real ARIES commands, not stub names.
let realCommandNames;

test.before(async () => {
  loader.load();
  realCommandNames = loader.listStatus()
    .filter((p) => p.enabled !== false)
    .flatMap((p) => p.commands);
  assert.ok(realCommandNames.length >= 3, 'real loader should provide commands for this test');
  process.env.DASHBOARD_PASS = TEST_PASSWORD;
  server = createServer({
    config: testConfig,
    db: stubDb,
    pluginLoader: loader,
    updateManager: null,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  const port = await server.ready;
  assert.ok(port, 'server reports an ephemeral port');
  base = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (server) await server.close();
  delete process.env.DASHBOARD_PASS;
  try { loader.load(); } catch { /* restore loader state */ }
});

async function get(path) {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, text: await res.text() };
}

const BANNED_STRINGS = ['DASHBOARD_PASS', 'password', 'sessions/', 'OWNER_NUMBER', 'api_key', 'API_KEY'];

test('GET /public returns 200 with the version and real command names', async () => {
  const { status, text } = await get('/public');
  assert.equal(status, 200);
  assert.ok(text.includes(`v${pkg.version}`), `body should show version v${pkg.version}`);
  assert.ok(text.includes('ARIES MD'), 'body should carry ARIES branding');
  assert.ok(text.includes('Uptime'), 'body should show uptime');
  assert.ok(text.includes('Plugins'), 'body should show the plugin count');
  assert.ok(text.includes('Commands'), 'body should show the command count');
  // At least three real command names, rendered with the bot prefix.
  for (const name of realCommandNames.slice(0, 3)) {
    assert.ok(text.includes(`.${name}`), `body should list the real command .${name}`);
  }
  // Links to the pairing page and the dashboard login.
  assert.ok(text.includes('href="/pair"'), 'body should link to /pair');
  assert.ok(text.includes('href="/"'), 'body should link to the dashboard login');
});

test('GET /public leaks no secrets', async () => {
  const { text } = await get('/public');
  for (const banned of BANNED_STRINGS) {
    assert.ok(!text.includes(banned), `public page must not contain "${banned}"`);
  }
  assert.ok(!text.toLowerCase().includes('password'), 'public page must not mention passwords at all');
});

test('GET /api/public returns public facts only, no secrets', async () => {
  const { status, text } = await get('/api/public');
  assert.equal(status, 200);
  const body = JSON.parse(text);
  assert.equal(body.botName, 'ARIES MD');
  assert.equal(body.version, pkg.version);
  assert.equal(typeof body.connection, 'string');
  assert.equal(typeof body.online, 'boolean');
  assert.equal(typeof body.uptimeSeconds, 'number');
  assert.ok(body.uptimeSeconds >= 0);
  assert.equal(body.plugins.count, loader.listStatus().length);
  assert.ok(body.commands.count >= 3, 'command count should cover the real commands');
  assert.ok(Array.isArray(body.commands.groups) && body.commands.groups.length > 0);
  const listed = body.commands.groups.flatMap((g) => g.commands.map((c) => c.name));
  for (const name of realCommandNames.slice(0, 3)) {
    assert.ok(listed.includes(name), `command list should include real command "${name}"`);
  }
  assert.equal(body.botNumber, null, 'bot number is null until the bot links and sets it');
  const flat = JSON.stringify(body);
  for (const banned of BANNED_STRINGS) {
    assert.ok(!flat.includes(banned), `/api/public must not contain "${banned}"`);
  }
  assert.ok(!flat.toLowerCase().includes('password'));
});

test('/pair still serves its page without login', async () => {
  const { status, text } = await get('/pair');
  assert.equal(status, 200);
  assert.match(text, /Get pairing code/);
  assert.match(text, /Scan the QR code/);
});

test('the authed dashboard still requires a login', async () => {
  // The API behind the dashboard stays gated.
  const api = await get('/api/status');
  assert.equal(api.status, 401, 'unauthenticated /api/status must be 401');
  // GET / serves the login gate, not the public page and not dashboard data.
  const { status, text } = await get('/');
  assert.equal(status, 200);
  assert.ok(text.includes('loginView'), 'GET / should show the login view to a logged-out visitor');
  assert.ok(!text.includes('public-landing'), 'GET / must not serve the public landing page');
});

test('bot number is shown only once set via setBotNumber (and never the owner number)', async () => {
  server.setBotNumber('254712345678');
  try {
    const { status, text } = await get('/api/public');
    assert.equal(status, 200);
    assert.equal(JSON.parse(text).botNumber, '254712345678');
    const page = await get('/public');
    assert.ok(page.text.includes('+254712345678'), 'public page should show the linked bot number once set');
    assert.ok(!page.text.includes('OWNER_NUMBER'));
  } finally {
    server.setBotNumber(null);
  }
  const after = await get('/api/public');
  assert.equal(JSON.parse(after.text).botNumber, null, 'bot number clears again when unset');
});
