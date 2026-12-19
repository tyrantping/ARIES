'use strict';

/**
 * tests/status-handler.test.js — ARIES MD 1.0.7
 *  - View uses an explicitly constructed readMessages key
 *    (remoteJid 'status@broadcast', id, participant = sender as given,
 *    fromMe false) — never the raw msg.key when they differ.
 *  - Protocol/deletion stubs and reactions on status@broadcast are skipped.
 *  - A duplicate delivery of the same status id is viewed/reacted once only.
 *  - A LID sender works: the LID is used as given for the key and for
 *    statusJidList.
 *  - Reactions prefer sock.sendReaction with statusJidList and fall back
 *    to sendMessage with statusJidList + broadcast.
 *  - Defaults: view ON, react OFF.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const statusHandler = require('../lib/statusHandler');

function stubDb(toggles, values) {
  return {
    getToggle: (name, def) => (toggles && name in toggles ? toggles[name] : def),
    setToggle: (name, v) => { toggles[name] = !!v; return v; },
    getValue: (k, def) => (values && k in values ? values[k] : def),
    setValue: (k, v) => { values[k] = v; return v; },
  };
}

const logger = { info() {}, warn() {}, error() {} };

function fakeSock() {
  const calls = { readMessages: [], sendMessage: [], sendReaction: [] };
  return {
    calls,
    readMessages: async (keys) => { calls.readMessages.push(keys); },
    sendMessage: async (jid, content, options) => { calls.sendMessage.push({ jid, content, options }); return { key: { id: 'sent-1' } }; },
    sendReaction: async (jid, key, emoji, options) => { calls.sendReaction.push({ jid, key, emoji, options }); },
  };
}

function statusMsg({ id = 'status-1', sender = '254711111111@s.whatsapp.net', message, fromMe = false, stubType } = {}) {
  const msg = {
    key: {
      remoteJid: 'status@broadcast',
      id,
      participant: sender,
      fromMe,
      // Extra junk a real msg.key can carry — the view key must NOT copy this through.
      participantAlt: '99999999999@lid',
      remoteJidAlt: '254711111111@lid',
    },
    participant: sender,
    pushName: 'Tester',
    message: message || { imageMessage: { caption: 'hello' } },
  };
  if (stubType !== undefined) msg.messageStubType = stubType;
  return msg;
}

test('view uses the constructed key, not the raw msg.key', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: false });
  const out = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger });
  assert.equal(out.viewed, true);
  assert.equal(sock.calls.readMessages.length, 1);
  assert.deepEqual(sock.calls.readMessages[0], [{
    remoteJid: 'status@broadcast',
    id: 'status-1',
    participant: '254711111111@s.whatsapp.net',
    fromMe: false,
  }]);
});

test('protocol (deletion) messages on status@broadcast are skipped', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: true });
  const msg = statusMsg({
    message: { protocolMessage: { type: 0, key: { remoteJid: 'status@broadcast', id: 'status-1' } } },
  });
  const out = await statusHandler.handleStatusMessage(sock, msg, { db, logger });
  assert.equal(out.viewed, false);
  assert.equal(out.reacted, null);
  assert.equal(sock.calls.readMessages.length, 0);
  assert.equal(sock.calls.sendMessage.length, 0);
  assert.equal(sock.calls.sendReaction.length, 0);
});

test('reaction messages and REVOKE stubs on status@broadcast are skipped', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: true });
  const reaction = statusMsg({ message: { reactionMessage: { key: { id: 'status-1' }, text: '❤️' } } });
  assert.deepEqual(await statusHandler.handleStatusMessage(sock, reaction, { db, logger }), { viewed: false, reacted: null });
  const stub = statusMsg({ id: 'status-2', stubType: 1 });
  assert.deepEqual(await statusHandler.handleStatusMessage(sock, stub, { db, logger }), { viewed: false, reacted: null });
  assert.equal(sock.calls.readMessages.length, 0);
  assert.equal(sock.calls.sendReaction.length, 0);
});

test('a duplicate delivery of the same status id is viewed/reacted once only', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: true }, { autoreact_emoji: '🔥' });
  const first = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger });
  const second = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger });
  assert.equal(first.viewed, true);
  assert.equal(first.reacted, '🔥');
  assert.deepEqual(second, { viewed: false, reacted: null });
  assert.equal(sock.calls.readMessages.length, 1);
  assert.equal(sock.calls.sendReaction.length, 1);
});

test('the same status id from a different sender is a different status', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: false });
  await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'same-id', sender: '254711111111@s.whatsapp.net' }), { db, logger });
  await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'same-id', sender: '254722222222@s.whatsapp.net' }), { db, logger });
  assert.equal(sock.calls.readMessages.length, 2);
});

test('LID sender works: LID used as given for the key and statusJidList', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: true }, { autoreact_emoji: '❤️' });
  const out = await statusHandler.handleStatusMessage(
    sock,
    statusMsg({ sender: '123456789012345@lid' }),
    { db, logger },
  );
  assert.equal(out.viewed, true);
  assert.equal(out.reacted, '❤️');
  assert.deepEqual(sock.calls.readMessages[0], [{
    remoteJid: 'status@broadcast',
    id: 'status-1',
    participant: '123456789012345@lid',
    fromMe: false,
  }]);
  assert.equal(sock.calls.sendReaction[0].jid, 'status@broadcast');
  assert.deepEqual(sock.calls.sendReaction[0].options, { statusJidList: ['123456789012345@lid'] });
  assert.equal(sock.calls.sendReaction[0].key.participant, '123456789012345@lid');
});

test('react falls back to sendMessage with statusJidList + broadcast when sendReaction is missing', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  delete sock.sendReaction;
  const db = stubDb({ autoviewstatus: false, autoreactstatus: true }, { autoreact_emoji: '😂' });
  const out = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger });
  assert.equal(out.reacted, '😂');
  assert.equal(sock.calls.sendMessage.length, 1);
  const call = sock.calls.sendMessage[0];
  assert.equal(call.jid, 'status@broadcast');
  assert.equal(call.content.react.text, '😂');
  assert.equal(call.content.react.key.remoteJid, 'status@broadcast');
  assert.equal(call.content.react.key.participant, '254711111111@s.whatsapp.net');
  assert.deepEqual(call.options, { statusJidList: ['254711111111@s.whatsapp.net'], broadcast: true });
});

test('own status is never viewed or reacted to', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: true });
  const out = await statusHandler.handleStatusMessage(sock, statusMsg({ fromMe: true }), { db, logger });
  assert.deepEqual(out, { viewed: false, reacted: null });
  assert.equal(sock.calls.readMessages.length, 0);
});

test('defaults: view ON and react OFF when the toggles are unset', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({});
  const out = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger });
  assert.equal(out.viewed, true);
  assert.equal(out.reacted, null);
});

test('non-status messages are ignored', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: true });
  const msg = statusMsg();
  msg.key.remoteJid = '254711111111@s.whatsapp.net';
  const out = await statusHandler.handleStatusMessage(sock, msg, { db, logger });
  assert.deepEqual(out, { viewed: false, reacted: null });
  assert.equal(sock.calls.readMessages.length, 0);
});

/* ---------------- 1.0.8 audit additions ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('sendReceipts fallback is tried best-effort when the socket exposes it (RIOT recipe)', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const receipts = [];
  sock.sendReceipts = async (keys, type) => { receipts.push({ keys, type }); };
  const db = stubDb({ autoviewstatus: true, autoreactstatus: false });
  const out = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger });
  assert.equal(out.viewed, true);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].type, 'read');
  assert.deepEqual(receipts[0].keys, [{
    remoteJid: 'status@broadcast',
    id: 'status-1',
    participant: '254711111111@s.whatsapp.net',
    fromMe: false,
  }]);
});

test('outofview ON delays the read (and the reaction) instead of viewing immediately', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb(
    { autoviewstatus: true, autoreactstatus: true, outofview: true },
    { autoreact_emoji: '🔥', outofview_delay_ms: 30 },
  );
  const out = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger, outOfViewDelayMs: 30 });
  assert.equal(out.viewed, false);
  assert.equal(out.reacted, null);
  assert.equal(out.delayedView, true);
  // Nothing has been read yet: the view is scheduled, not done.
  assert.equal(sock.calls.readMessages.length, 0);
  assert.equal(sock.calls.sendReaction.length, 0);
  await sleep(150);
  assert.equal(sock.calls.readMessages.length, 1);
  assert.deepEqual(sock.calls.readMessages[0], [{
    remoteJid: 'status@broadcast',
    id: 'status-1',
    participant: '254711111111@s.whatsapp.net',
    fromMe: false,
  }]);
  // The reaction follows the delayed view.
  assert.equal(sock.calls.sendReaction.length, 1);
  assert.equal(sock.calls.sendReaction[0].emoji, '🔥');
  // The record is updated when the delayed view fires ("still recorded, only later").
  const report = await statusHandler.getStatusReport(db);
  assert.equal(report.counts.viewed, 1);
  assert.equal(report.counts.reacted, 1);
  assert.equal(report.lastView.ok, true);
  assert.equal(report.lastReact.emoji, '🔥');
});

test('outofview ON with a zero delay views immediately', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb(
    { autoviewstatus: true, autoreactstatus: false, outofview: true },
    { outofview_delay_ms: 0 },
  );
  const out = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger, outOfViewDelayMs: 0 });
  assert.equal(out.viewed, true);
  assert.equal(out.delayedView, undefined);
  assert.equal(sock.calls.readMessages.length, 1);
});

test('outofview OFF views immediately even when a delay value is stored', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb(
    { autoviewstatus: true, autoreactstatus: false, outofview: false },
    { outofview_delay_ms: 60000 },
  );
  const out = await statusHandler.handleStatusMessage(sock, statusMsg(), { db, logger });
  assert.equal(out.viewed, true);
  assert.equal(sock.calls.readMessages.length, 1);
});

test('a duplicate delivery inside the delay window is still viewed once', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb(
    { autoviewstatus: true, autoreactstatus: false, outofview: true },
    { outofview_delay_ms: 30 },
  );
  const deps = { db, logger, outOfViewDelayMs: 30 };
  await statusHandler.handleStatusMessage(sock, statusMsg(), deps);
  await statusHandler.handleStatusMessage(sock, statusMsg(), deps);
  await sleep(150);
  assert.equal(sock.calls.readMessages.length, 1);
});

test('getStatusReport records the last event, last view/react, and counts', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: true }, { autoreact_emoji: '❤️' });
  await statusHandler.handleStatusMessage(sock, statusMsg({ id: 's-1' }), { db, logger });
  // A protocol stub is seen but skipped.
  await statusHandler.handleStatusMessage(
    sock,
    statusMsg({ id: 's-2', message: { protocolMessage: { type: 0, key: { id: 's-2' } } } }),
    { db, logger },
  );
  // A duplicate is seen but skipped.
  await statusHandler.handleStatusMessage(sock, statusMsg({ id: 's-1' }), { db, logger });

  const report = await statusHandler.getStatusReport(db);
  assert.equal(report.counts.seen, 3);
  assert.equal(report.counts.viewed, 1);
  assert.equal(report.counts.reacted, 1);
  assert.equal(report.counts.skipped, 2);
  assert.equal(report.lastEvent.id, 's-1');
  assert.match(report.lastEvent.outcome, /duplicate/);
  assert.equal(report.lastView.id, 's-1');
  assert.equal(report.lastView.ok, true);
  assert.equal(report.lastReact.emoji, '❤️');
  assert.equal(report.toggles.autoviewstatus, true);
  assert.equal(report.toggles.autoreactstatus, true);
  assert.equal(report.toggles.outofview, false);
  assert.equal(report.toggles.autodeletestatus, false);
});

test('resolveOutOfViewDelay clamps and falls back to the 30s default', () => {
  const db = stubDb({}, { outofview_delay_ms: 5000 });
  assert.equal(statusHandler.resolveOutOfViewDelay(db), 5000);
  assert.equal(statusHandler.resolveOutOfViewDelay(stubDb({}, {})), 30000);
  assert.equal(statusHandler.resolveOutOfViewDelay(stubDb({}, { outofview_delay_ms: 'junk' })), 30000);
  assert.equal(statusHandler.resolveOutOfViewDelay(db, 25), 25);
  assert.equal(statusHandler.resolveOutOfViewDelay(db, -5), 0);
  assert.equal(statusHandler.resolveOutOfViewDelay(db, 99999999), 600000);
});


test('selected auto-view only views statuses from the private allow-list', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: true, autoreactstatus: false }, {
    autoview_mode: 'select', autoview_contacts: ['254711111111'],
  });
  const allowed = await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'selected-1' }), { db, logger });
  const denied = await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'selected-2', sender: '254722222222@s.whatsapp.net' }), { db, logger });
  assert.equal(allowed.viewed, true);
  assert.equal(denied.viewed, false);
  assert.equal(sock.calls.readMessages.length, 1);
});

test('auto-react default mode uses the black-heart default', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: false, autoreactstatus: true }, { autoreact_mode: 'default', autoreact_default: '🖤' });
  const out = await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'black-heart' }), { db, logger });
  assert.equal(out.reacted, '🖤');
});

test('ALMEER reaction mode sends the exact two-line design, not a DM message', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: false, autoreactstatus: true }, { autoreact_mode: 'almeer' });
  const out = await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'almeer-mode' }), { db, logger });
  assert.equal(out.reacted, '✧ALMEER✧\n✦•┈┈ ✠ ┈┈•✦');
  assert.equal(sock.calls.sendReaction.length, 1);
  assert.equal(sock.calls.sendMessage.length, 0);
});

test('selected auto-react only reacts to numbers in its selected list', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const db = stubDb({ autoviewstatus: false, autoreactstatus: true }, {
    autoreact_scope: 'select', autoreact_contacts: ['254711111111'], autoreact_mode: 'default', autoreact_default: '🖤',
  });
  const allowed = await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'react-allow' }), { db, logger });
  const denied = await statusHandler.handleStatusMessage(sock, statusMsg({ id: 'react-deny', sender: '254722222222@s.whatsapp.net' }), { db, logger });
  assert.equal(allowed.reacted, '🖤');
  assert.equal(denied.reacted, null);
  assert.equal(sock.calls.sendReaction.length, 1);
});
