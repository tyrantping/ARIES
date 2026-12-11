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
