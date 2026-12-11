'use strict';

/**
 * tests/evolve-discovery.test.js — ARIES MD 1.0.4
 * Change 4: the EVOLVE discovery pass runs on the first successful
 * connection (and on the periodic timer), logs started/finished with
 * the pending-proposal count, never installs anything, and records
 * the last-discovery time for `.evolve status` and /api/status.
 *   - runDiscoveryPass returns a record with at/finishedAt/pending
 *   - a newer Baileys on the registry is reported, not installed
 *   - a blocked registry is logged in the record, not fatal
 *   - getLastDiscovery returns the stored record
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const updateManager = require('../lib/updateManager');
const db = require('../lib/database');

test('discovery pass records pending proposals and a newer Baileys version', async () => {
  db._resetForTests();
  const realFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ version: '9.9.9' }),
  });
  try {
    const rec = await updateManager.runDiscoveryPass();
    assert.ok(rec.at, 'record must have a start time');
    assert.ok(rec.finishedAt, 'record must have a finish time');
    assert.equal(typeof rec.pending, 'number');
    assert.equal(rec.baileysLatest, '9.9.9');
    assert.equal(rec.registryOk, true);
    assert.equal(rec.baileysUpdateAvailable, true);
    const stored = updateManager.getLastDiscovery();
    assert.equal(stored.at, rec.at);
  } finally {
    global.fetch = realFetch;
    db._resetForTests();
  }
});

test('discovery pass survives a blocked registry (no throw, record kept)', async () => {
  db._resetForTests();
  const realFetch = global.fetch;
  global.fetch = async () => { throw new Error('network blocked'); };
  try {
    const rec = await updateManager.runDiscoveryPass();
    assert.ok(rec.at, 'record must still be produced');
    assert.equal(rec.registryOk, false);
    assert.ok(rec.registryError, 'the block must be recorded, not swallowed silently');
    assert.equal(typeof rec.pending, 'number');
  } finally {
    global.fetch = realFetch;
    db._resetForTests();
  }
});

test('1.0.5: status text shows Baileys versions, registry state and "checked, nothing pending" when pending is 0', () => {
  const evolve = require('../plugins/commands/evolve/evolve');
  const text = evolve.buildStatusText({
    pending: [],
    approved: [],
    rejected: [],
    rolledBack: [],
    lastDisc: {
      at: '2026-12-11T09:47:14.777Z',
      finishedAt: '2026-12-11T09:47:15.000Z',
      pending: 0,
      baileysInstalled: '7.2.0',
      baileysLatest: '7.3.0',
      baileysUpdateAvailable: true,
      registryOk: true,
      registryError: null,
      pluginErrors: 0,
    },
    pluginCount: 49,
    pluginErrors: 0,
  });
  assert.match(text, /Pending: 0 — Checked, nothing pending/);
  assert.match(text, /Last discovery: 2026-12-11T09:47:14\.777Z/);
  assert.match(text, /Baileys: installed 7\.2\.0, latest known 7\.3\.0/);
  assert.match(text, /update available/);
  assert.match(text, /Registry: reachable/);
  assert.match(text, /Plugins: 49 loaded, 0 load errors/);
});

test('1.0.5: status text shows the exact registry error when the panel network blocks npmjs.org', () => {
  const evolve = require('../plugins/commands/evolve/evolve');
  const text = evolve.buildStatusText({
    pending: [],
    approved: [],
    rejected: [],
    rolledBack: [],
    lastDisc: {
      at: '2026-12-11T09:47:14.777Z',
      finishedAt: '2026-12-11T09:47:15.000Z',
      pending: 0,
      baileysInstalled: '7.2.0',
      baileysLatest: null,
      baileysUpdateAvailable: false,
      registryOk: false,
      registryError: 'registry check timed out (panel network may block npmjs.org)',
      pluginErrors: 0,
    },
    pluginCount: 49,
    pluginErrors: 0,
  });
  assert.match(text, /Pending: 0 — Checked, nothing pending/);
  assert.match(text, /Baileys: installed 7\.2\.0, latest known unknown/);
  assert.match(text, /Registry: unreachable — registry check timed out \(panel network may block npmjs\.org\)/);
});

test('1.0.5: status text reports plugin load errors and pending proposals plainly', () => {
  const evolve = require('../plugins/commands/evolve/evolve');
  const text = evolve.buildStatusText({
    pending: [{ id: 'EV-1', status: 'pending', title: 'Add a ping game', risk: 'low' }],
    approved: [{ id: 'EV-0', status: 'approved' }],
    rejected: [],
    rolledBack: [],
    lastDisc: {
      at: '2026-12-11T09:47:14.777Z',
      finishedAt: '2026-12-11T09:47:15.000Z',
      pending: 1,
      baileysInstalled: '7.2.0',
      baileysLatest: '7.2.0',
      baileysUpdateAvailable: false,
      registryOk: true,
      registryError: null,
      pluginErrors: 2,
    },
    pluginCount: 49,
    pluginErrors: 2,
  });
  assert.match(text, /Pending: 1\n/);
  assert.doesNotMatch(text, /nothing pending/);
  assert.match(text, /Baileys: installed 7\.2\.0, latest known 7\.2\.0 — up to date/);
  assert.match(text, /Plugins: 49 loaded, 2 load errors/);
});

test('1.0.5: status text before any discovery pass says so instead of "0 pending"', () => {
  const evolve = require('../plugins/commands/evolve/evolve');
  const text = evolve.buildStatusText({
    pending: [],
    approved: [],
    rejected: [],
    rolledBack: [],
    lastDisc: null,
    pluginCount: null,
    pluginErrors: null,
  });
  assert.match(text, /Pending: 0 — Checked, nothing pending/);
  assert.match(text, /Last discovery: never yet/);
  assert.match(text, /Baileys: unknown — no discovery pass has run yet/);
  assert.match(text, /Registry: not checked yet/);
  assert.match(text, /Plugins: not checked yet/);
});

test('1.0.5: .evolve status via execute wires the discovery record, plugin count and Commands block', async () => {
  db._resetForTests();
  const pluginLoader = require('../lib/pluginLoader');
  const { plugins } = pluginLoader.load();
  assert.ok(plugins.length >= 48, `expected 48+ plugins, got ${plugins.length}`);
  const evolve = require('../plugins/commands/evolve/evolve');
  const discovery = {
    at: '2026-12-11T09:47:14.777Z',
    finishedAt: '2026-12-11T09:47:15.000Z',
    pending: 0,
    baileysInstalled: '7.2.0',
    baileysLatest: '7.3.0',
    baileysUpdateAvailable: true,
    registryOk: false,
    registryError: 'registry check failed: network blocked',
    pluginErrors: 0,
  };
  // The status branch reads the discovery record through the update
  // manager's store first, so seed the real DB (not just the stub ctx).
  db.setValue('evolveDiscovery', discovery);
  const replies = [];
  const ctx = {
    sender: '254712345678@s.whatsapp.net',
    chatId: '254712345678@s.whatsapp.net',
    config: { OWNER_NUMBER: '' },
    db: {
      get: async () => [],
      getValue: async (k) => (k === 'evolveDiscovery' ? discovery : null),
      getDetectedOwner: () => ({ digits: '254712345678', source: 'detected' }),
    },
    args: ['status'],
    reply: async (text) => { replies.push(text); },
  };
  await evolve.execute(ctx);
  assert.equal(replies.length, 1);
  const text = replies[0];
  assert.match(text, /Pending: 0 — Checked, nothing pending/);
  assert.match(text, /Baileys: installed 7\.2\.0, latest known 7\.3\.0/);
  assert.match(text, /update available/);
  assert.match(text, /Registry: unreachable — registry check failed: network blocked/);
  assert.match(text, new RegExp(`Plugins: ${plugins.length} loaded, 0 load errors`));
  assert.match(text, /Commands:/);
  assert.match(text, /\.evolve generate <description>/);
  db._resetForTests();
});
