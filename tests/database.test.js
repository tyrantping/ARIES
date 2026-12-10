'use strict';

/**
 * tests/database.test.js — persistence round-trips for lib/database.js.
 *
 * The database is a singleton bound to data/aries.json. Tests snapshot
 * that file and restore it afterwards, and use the exported
 * _resetForTests()/flush()/load() helpers to simulate a fresh process.
 * Run with `node --test --test-concurrency=1 tests/` if several test
 * files touch data/aries.json at the same time.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const db = require('../lib/database');

const DB_FILE = path.join(__dirname, '..', 'data', 'aries.json');

function snapshotDb() {
  try {
    return fs.existsSync(DB_FILE) ? fs.readFileSync(DB_FILE) : null;
  } catch {
    return null;
  }
}

function restoreDb(snap) {
  try {
    if (snap === null) {
      try { fs.unlinkSync(DB_FILE); } catch { /* already gone */ }
    } else {
      fs.writeFileSync(DB_FILE, snap);
    }
  } catch { /* best effort */ }
  try { db._resetForTests(); db.load(); } catch { /* best effort */ }
}

test('config get/set round-trips through disk', () => {
  const snap = snapshotDb();
  try {
    db._resetForTests();
    assert.equal(db.get('missing-key', 'fallback'), 'fallback');
    db.set('config', { botName: 'TEST BOT', prefix: '!' });
    db.flush();
    db._resetForTests();
    db.load();
    assert.deepEqual(db.get('config'), { botName: 'TEST BOT', prefix: '!' });
  } finally {
    restoreDb(snap);
  }
});

test('toggles round-trip through disk', () => {
  const snap = snapshotDb();
  try {
    db._resetForTests();
    db.setToggle('welcome', true);
    db.setToggle('antilink', false);
    db.flush();
    db._resetForTests();
    db.load();
    assert.equal(db.getToggle('welcome'), true);
    assert.equal(db.getToggle('antilink'), false);
  } finally {
    restoreDb(snap);
  }
});

test('proposals: add / get / list / update round-trip', () => {
  const snap = snapshotDb();
  try {
    db._resetForTests();
    const proposal = {
      id: 'test-proposal-1',
      title: 'Test proposal',
      status: 'pending',
      files: [{ path: 'data/__db_test.txt', content: 'hello' }],
      createdAt: Date.now(),
      expiresAt: Date.now() + 3600_000,
    };
    db.addProposal(proposal);
    db.flush();
    db._resetForTests();
    db.load();
    const got = db.getProposal('test-proposal-1');
    assert.ok(got, 'proposal survives a reload');
    assert.equal(got.title, 'Test proposal');
    assert.equal(got.status, 'pending');
    assert.equal(db.listProposals().length, 1);
    assert.equal(db.listProposals().filter((p) => p.status === 'pending').length, 1);

    db.updateProposal('test-proposal-1', { status: 'approved' });
    db.flush();
    db._resetForTests();
    db.load();
    assert.equal(db.getProposal('test-proposal-1').status, 'approved');
    assert.equal(db.getProposal('no-such-id'), null, 'unknown proposal id returns null');
  } finally {
    restoreDb(snap);
  }
});

test('history: addHistory / listHistory round-trip', () => {
  const snap = snapshotDb();
  try {
    db._resetForTests();
    db.addHistory({ type: 'proposal-created', proposalId: 'x', title: 'T' });
    db.addHistory({ type: 'proposal-approved', proposalId: 'x', title: 'T' });
    db.flush();
    db._resetForTests();
    db.load();
    const history = db.listHistory();
    assert.equal(history.length, 2);
    assert.equal(history[0].type, 'proposal-created');
    assert.equal(history[1].type, 'proposal-approved');
  } finally {
    restoreDb(snap);
  }
});

test('plugin state round-trips', () => {
  const snap = snapshotDb();
  try {
    db._resetForTests();
    db.setPluginState('ping', { enabled: false });
    db.flush();
    db._resetForTests();
    db.load();
    assert.equal(db.getPluginState('ping').enabled, false);
    assert.equal(db.getPluginState('never-seen-plugin').enabled, true);
  } finally {
    restoreDb(snap);
  }
});
