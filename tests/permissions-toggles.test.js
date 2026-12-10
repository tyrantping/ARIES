'use strict';

/**
 * tests/permissions-toggles.test.js
 * - Owner check: lib/permissions.js isOwner/requireOwner + auth/owner.js
 *   normaliseNumber/resolveOwnerJid. Numbers are normalised (strip +, spaces,
 *   dashes) and JIDs compare after stripping the ":device" suffix.
 * - Toggle persistence: the database is a singleton bound to
 *   data/aries.json (lib/database.js exports _resetForTests/flush/load for
 *   tests). The test snapshots data/aries.json and restores it afterwards
 *   so the real bot state is untouched. Run with
 *   `node --test --test-concurrency=1 tests/` if other test files also
 *   touch data/aries.json at the same time.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let permissions = null;
let owner = null;
try {
  permissions = require('../lib/permissions');
  owner = require('../auth/owner');
} catch (err) {
  permissions = null; // auth/owner.js not present yet — tests skip below.
}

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

const OWNER_CONFIG = { OWNER_NUMBER: '+254 712-345 678' };
const OWNER_JID = '254712345678@s.whatsapp.net';

test('normaliseNumber strips formatting', (t) => {
  if (!owner) t.skip('requires auth/owner.js');
  assert.equal(owner.normaliseNumber('+254 712-345 678'), '254712345678');
  assert.equal(owner.normaliseNumber('254712345678'), '254712345678');
  assert.equal(owner.normaliseNumber(''), '');
  assert.equal(owner.normaliseNumber(null), '');
});

test('resolveOwnerJid builds the owner JID from a formatted number', (t) => {
  if (!owner) t.skip('requires auth/owner.js');
  assert.equal(owner.resolveOwnerJid(OWNER_CONFIG), OWNER_JID);
  assert.equal(owner.resolveOwnerJid({ OWNER_NUMBER: '254712345678@s.whatsapp.net' }), OWNER_JID);
  assert.equal(owner.resolveOwnerJid({}), null);
  assert.equal(owner.resolveOwnerJid({ OWNER_NUMBER: '' }), null);
});

test('owner check matches the owner JID (incl. device suffix) and rejects others', (t) => {
  if (!permissions) t.skip('requires lib/permissions.js + auth/owner.js');
  assert.equal(permissions.isOwner(OWNER_JID, OWNER_CONFIG), true);
  assert.equal(permissions.isOwner('254712345678:12@s.whatsapp.net', OWNER_CONFIG), true);
  assert.equal(permissions.isOwner('254799999999@s.whatsapp.net', OWNER_CONFIG), false);
  assert.equal(permissions.isOwner('', OWNER_CONFIG), false);
  assert.equal(permissions.isOwner(OWNER_JID, {}), false);
  assert.equal(permissions.isOwner(OWNER_JID, null), false);
});

test('requireOwner returns ok for owner, a clean reason for non-owner', (t) => {
  if (!permissions) t.skip('requires lib/permissions.js + auth/owner.js');
  assert.deepEqual(permissions.requireOwner(OWNER_JID, OWNER_CONFIG), { ok: true });
  const denied = permissions.requireOwner('254799999999@s.whatsapp.net', OWNER_CONFIG);
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /owner only/i);
});

test('toggle set/get persists across a fresh load (flush + load round-trip)', () => {
  const snap = snapshotDb();
  try {
    db._resetForTests();
    db.setToggle('autovoice', true);
    db.setToggle('antidelete', false);
    db.flush(); // force the debounced write to disk
    db._resetForTests();
    db.load(); // re-read data/aries.json from disk
    assert.equal(db.getToggle('autovoice'), true);
    assert.equal(db.getToggle('antidelete'), false);
    assert.equal(db.getToggle('never-set-toggle', 'fallback'), 'fallback');

    // Flip and re-persist.
    db.setToggle('autovoice', false);
    db.flush();
    db._resetForTests();
    db.load();
    assert.equal(db.getToggle('autovoice'), false);
  } finally {
    restoreDb(snap);
  }
});
