'use strict';

/**
 * tests/anti-guard.test.js — ARIES MD 1.0.7
 *  - Delete of a cached message reports the original text (owner DM for
 *    a private chat, same chat for a group).
 *  - Delete of an uncached message reports honestly that it cannot be
 *    recovered — never invented content.
 *  - Edit reports old vs new text; a no-change edit reports nothing;
 *    a second edit chains from the previous new text.
 *  - Protocol revoke/edit inside messages.upsert is handled, as are
 *    messages.delete keys and messages.update REVOKE stubs / edited
 *    envelopes.
 *  - The same delete arriving twice is reported once; toggles off mean
 *    nothing is sent.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const antiGuard = require('../lib/antiGuard');
const { createMessageStore } = require('../lib/messageStore');

const OWNER = '254700111222@s.whatsapp.net';
const PEER = '254711111111@s.whatsapp.net';
const GROUP = '120363012345678@g.us';

function stubDb(toggles) {
  return {
    getToggle: (name, def) => (toggles && name in toggles ? toggles[name] : def),
    setToggle: (name, v) => { toggles[name] = !!v; return v; },
    getValue: (k, def) => def,
    setValue: (k, v) => v,
  };
}

function fakeSock() {
  const sent = [];
  return {
    sent,
    sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: 'sent-1' } }; },
  };
}

function ctxFor(sock, toggles) {
  return { sock, db: stubDb(toggles), config: { OWNER_NUMBER: '254700111222' }, logger: { info() {}, warn() {}, error() {} } };
}

function cacheText(store, { id = 'm1', chat = PEER, sender = PEER, text = 'original hello' } = {}) {
  store.cacheIncomingMessage({
    key: { remoteJid: chat, id, participant: sender, fromMe: false },
    pushName: 'Peer',
    message: { conversation: text },
  });
}

test('delete of a cached message reports the original text to the owner DM', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store);
  const ctx = ctxFor(sock, { antidelete: true });
  const ok = await antiGuard.handleDeleteEvent(ctx, { key: { remoteJid: PEER, id: 'm1', fromMe: false } }, store);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].jid, OWNER);
  assert.match(sock.sent[0].content.text, /Anti-delete/);
  assert.match(sock.sent[0].content.text, /original hello/);
  assert.match(sock.sent[0].content.text, /Peer/);
});

test('delete of a cached group message reports to the same group chat', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store, { id: 'g1', chat: GROUP, sender: PEER });
  const ctx = ctxFor(sock, { antidelete: true });
  const ok = await antiGuard.handleDeleteEvent(ctx, { key: { remoteJid: GROUP, id: 'g1', participant: PEER, fromMe: false } }, store);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].jid, GROUP);
  assert.match(sock.sent[0].content.text, /original hello/);
});

test('delete of an uncached message reports honestly that it cannot be recovered', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  const ctx = ctxFor(sock, { antidelete: true });
  const ok = await antiGuard.handleDeleteEvent(ctx, { key: { remoteJid: PEER, id: 'never-seen', fromMe: false } }, store);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].jid, OWNER);
  assert.match(sock.sent[0].content.text, /never seen by the bot/);
  assert.match(sock.sent[0].content.text, /cannot show what it said/);
});

test('the same delete arriving twice is reported once', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store);
  const ctx = ctxFor(sock, { antidelete: true });
  const event = { key: { remoteJid: PEER, id: 'm1', fromMe: false } };
  assert.equal(await antiGuard.handleDeleteEvent(ctx, event, store), true);
  assert.equal(await antiGuard.handleDeleteEvent(ctx, event, store), false);
  assert.equal(sock.sent.length, 1);
});

test('toggle off means nothing is sent for a delete', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store);
  const ctx = ctxFor(sock, { antidelete: false });
  assert.equal(await antiGuard.handleDeleteEvent(ctx, { key: { remoteJid: PEER, id: 'm1', fromMe: false } }, store), false);
  assert.equal(sock.sent.length, 0);
});

test('messages.delete with a keys array is handled; own deletions are skipped', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store, { id: 'k1' });
  cacheText(store, { id: 'k2' });
  const ctx = ctxFor(sock, { antidelete: true });
  const ok = await antiGuard.handleDeleteEvent(ctx, {
    keys: [
      { remoteJid: PEER, id: 'k1', fromMe: false },
      { remoteJid: PEER, id: 'k2', fromMe: true },
      { remoteJid: 'status@broadcast', id: 's1', fromMe: false },
    ],
  }, store);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 1);
  assert.match(sock.sent[0].content.text, /original hello/);
});

test('edit reports old vs new text', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store);
  const ctx = ctxFor(sock, { antiedit: true });
  const ok = await antiGuard.handleEditEvent(ctx, { messageId: 'm1', chatId: PEER, newText: 'edited hello' }, store);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].jid, OWNER);
  assert.match(sock.sent[0].content.text, /Anti-edit/);
  assert.match(sock.sent[0].content.text, /original hello/);
  assert.match(sock.sent[0].content.text, /edited hello/);
});

test('a no-change edit reports nothing; a second edit chains from the previous text', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store);
  const ctx = ctxFor(sock, { antiedit: true });
  assert.equal(await antiGuard.handleEditEvent(ctx, { messageId: 'm1', chatId: PEER, newText: 'original hello' }, store), false);
  assert.equal(await antiGuard.handleEditEvent(ctx, { messageId: 'm1', chatId: PEER, newText: 'second version' }, store), true);
  assert.equal(await antiGuard.handleEditEvent(ctx, { messageId: 'm1', chatId: PEER, newText: 'third version' }, store), true);
  assert.equal(sock.sent.length, 2);
  assert.match(sock.sent[1].content.text, /second version/);
  assert.match(sock.sent[1].content.text, /third version/);
});

test('edit of an uncached message reports honestly', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  const ctx = ctxFor(sock, { antiedit: true });
  const ok = await antiGuard.handleEditEvent(ctx, { messageId: 'never-seen', chatId: PEER, newText: 'something new' }, store);
  assert.equal(ok, true);
  assert.equal(sock.sent.length, 1);
  assert.match(sock.sent[0].content.text, /never seen by the bot/);
});

test('messages.update routes REVOKE stubs to delete and edited envelopes to edit', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store, { id: 'u1' });
  cacheText(store, { id: 'u2' });
  const ctx = ctxFor(sock, { antidelete: true, antiedit: true });
  const sent = await antiGuard.handleUpdateEvent(ctx, [
    { key: { remoteJid: PEER, id: 'u1', fromMe: false }, update: { messageStubType: 1 } },
    {
      key: { remoteJid: PEER, id: 'u2', fromMe: false },
      update: { message: { editedMessage: { message: { conversation: 'u2 edited' } } } },
    },
  ], store);
  assert.equal(sent, true);
  assert.equal(sock.sent.length, 2);
  assert.match(sock.sent[0].content.text, /Anti-delete/);
  assert.match(sock.sent[1].content.text, /Anti-edit/);
  assert.match(sock.sent[1].content.text, /u2 edited/);
});

test('protocol revoke inside messages.upsert is reported; a normal message is cached', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store, { id: 'orig-1' });
  const ctx = ctxFor(sock, { antidelete: true, antiedit: true });
  const revoke = {
    key: { remoteJid: PEER, id: 'rev-1', fromMe: false },
    message: { protocolMessage: { type: 0, key: { remoteJid: PEER, id: 'orig-1' } } },
  };
  assert.equal(await antiGuard.observeUpsertMessage(ctx, revoke, store), true);
  assert.equal(sock.sent.length, 1);
  assert.match(sock.sent[0].content.text, /original hello/);

  const normal = {
    key: { remoteJid: PEER, id: 'fresh-1', participant: PEER, fromMe: false },
    pushName: 'Peer',
    message: { conversation: 'fresh text' },
  };
  assert.equal(await antiGuard.observeUpsertMessage(ctx, normal, store), false);
  assert.equal(store.get('fresh-1').text, 'fresh text');
  assert.equal(sock.sent.length, 1);
});

test('protocol edit inside messages.upsert reports old vs new', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store, { id: 'e1' });
  const ctx = ctxFor(sock, { antidelete: true, antiedit: true });
  const edit = {
    key: { remoteJid: PEER, id: 'edit-1', fromMe: false },
    message: {
      protocolMessage: {
        type: 14,
        key: { remoteJid: PEER, id: 'e1' },
        editedMessage: { conversation: 'edited via protocol' },
      },
    },
  };
  assert.equal(await antiGuard.observeUpsertMessage(ctx, edit, store), true);
  assert.equal(sock.sent.length, 1);
  assert.match(sock.sent[0].content.text, /original hello/);
  assert.match(sock.sent[0].content.text, /edited via protocol/);
});

test('observeUpsertMessage does not cache when both toggles are off', async () => {
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  const ctx = ctxFor(sock, { antidelete: false, antiedit: false });
  const normal = {
    key: { remoteJid: PEER, id: 'nc-1', participant: PEER, fromMe: false },
    message: { conversation: 'not cached' },
  };
  assert.equal(await antiGuard.observeUpsertMessage(ctx, normal, store), false);
  assert.equal(store.get('nc-1'), null);
});

test('plugin wrappers still expose handleDeleteEvent / handleEditEvent', async () => {
  const antidelete = require('../plugins/settings/antidelete');
  const antiedit = require('../plugins/settings/antiedit');
  assert.equal(typeof antidelete.handleDeleteEvent, 'function');
  assert.equal(typeof antiedit.handleEditEvent, 'function');
  antiGuard._resetForTests();
  const sock = fakeSock();
  const store = createMessageStore();
  cacheText(store);
  const ctx = ctxFor(sock, { antidelete: true, antiedit: true });
  assert.equal(await antidelete.handleDeleteEvent(ctx, { key: { remoteJid: PEER, id: 'm1', fromMe: false } }, store), true);
  assert.equal(await antiedit.handleEditEvent(ctx, { messageId: 'm1', chatId: PEER, newText: 'via plugin' }, store), true);
  assert.equal(sock.sent.length, 2);
});
