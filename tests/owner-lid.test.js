'use strict';

/**
 * tests/owner-lid.test.js — ARIES MD 1.0.4
 * Bug 2: owner commands denied the owner. Two causes: the evolve
 * plugins had their own env-only isOwner, and a sender arriving as a
 * LID JID (123…@lid) or with a :device suffix never matched the
 * detected owner (phone digits only).
 *   - phone-JID sender matches the detected owner by digits
 *   - LID-JID sender matches the detected owner by LID
 *   - :device suffixes are stripped before comparing
 *   - the live socket identity matches even when the DB has no owner
 *   - requireOwner denies everyone (with a helpful reason) when no
 *     owner can be resolved at all — "no owner" is never "everyone"
 *   - a stranger is still denied when an owner exists
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const permissions = require('../lib/permissions');
const owner = require('../auth/owner');

function stubDb(detected) {
  return {
    getDetectedOwner: () => detected || null,
    get: () => null,
  };
}

const CONFIG = { OWNER_NUMBER: '', PREFIX: '.' };
const DETECTED = { digits: '254712345678', lid: '987654321098', source: 'detected' };

test('phone-JID sender matches the detected owner by digits', () => {
  assert.equal(permissions.isOwner('254712345678@s.whatsapp.net', CONFIG, stubDb(DETECTED)), true);
});

test('LID-JID sender matches the detected owner by LID', () => {
  assert.equal(permissions.isOwner('987654321098@lid', CONFIG, stubDb(DETECTED)), true);
});

test('device-suffixed sender JIDs still match', () => {
  assert.equal(permissions.isOwner('254712345678:12@s.whatsapp.net', CONFIG, stubDb(DETECTED)), true);
  assert.equal(permissions.isOwner('987654321098:3@lid', CONFIG, stubDb(DETECTED)), true);
});

test('live socket identity matches even when the DB has no owner', () => {
  const sock = { user: { id: '254712345678@s.whatsapp.net', lid: '987654321098@lid' } };
  assert.equal(permissions.isOwner('254712345678@s.whatsapp.net', CONFIG, stubDb(null), sock), true);
  assert.equal(permissions.isOwner('987654321098@lid', CONFIG, stubDb(null), sock), true);
});

test('a stranger is denied when an owner exists', () => {
  assert.equal(permissions.isOwner('254799999999@s.whatsapp.net', CONFIG, stubDb(DETECTED)), false);
  assert.equal(permissions.isOwner('111222333@lid', CONFIG, stubDb(DETECTED)), false);
});

test('requireOwner denies with a link-the-bot reason when no owner exists at all', () => {
  const res = permissions.requireOwner('254799999999@s.whatsapp.net', CONFIG, stubDb(null), null);
  assert.equal(res.ok, false);
  assert.match(res.reason, /link the bot|OWNER_NUMBER/);
});

test('requireOwner denies a stranger with the owner-only reason when an owner exists', () => {
  const res = permissions.requireOwner('254799999999@s.whatsapp.net', CONFIG, stubDb(DETECTED));
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'This command is for the bot owner only.');
});

test('auth/owner resolveEffectiveOwner returns the stored LID', () => {
  const eff = owner.resolveEffectiveOwner(CONFIG, stubDb(DETECTED));
  assert.equal(eff.digits, '254712345678');
  assert.equal(eff.lid, '987654321098');
  assert.equal(eff.source, 'detected');
});

test('env OWNER_NUMBER still wins over the detected owner', () => {
  const cfg = { OWNER_NUMBER: '254700000001', PREFIX: '.' };
  const eff = owner.resolveEffectiveOwner(cfg, stubDb(DETECTED));
  assert.equal(eff.digits, '254700000001');
  assert.equal(eff.source, 'env');
  assert.equal(permissions.isOwner('254700000001@s.whatsapp.net', cfg, stubDb(DETECTED)), true);
  assert.equal(permissions.isOwner('254712345678@s.whatsapp.net', cfg, stubDb(DETECTED)), false);
});
