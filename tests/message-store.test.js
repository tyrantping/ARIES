'use strict';

/**
 * tests/message-store.test.js — ARIES MD 1.0.7
 *  - Incoming text is cached with sender / chat / text.
 *  - View-once payloads (wrapped or flagged) are never stored.
 *  - Protocol messages, reactions, own messages and statuses are never stored.
 *  - Media is stored as a descriptor, never as bytes, unless a downloader
 *    is supplied and the declared size is small.
 *  - The store evicts the oldest entries past its cap (entries and bytes).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createMessageStore, messageStore, _resetForTests } = require('../lib/messageStore');

function textMsg({ id = 'm1', chat = '254711111111@s.whatsapp.net', sender = '254711111111@s.whatsapp.net', text = 'hello world', fromMe = false } = {}) {
  return {
    key: { remoteJid: chat, id, participant: sender, fromMe },
    pushName: 'Tester',
    message: { conversation: text },
  };
}

test('caches an incoming text message with sender, chat and text', () => {
  _resetForTests();
  const rec = messageStore.cacheIncomingMessage(textMsg());
  assert.ok(rec);
  assert.equal(rec.id, 'm1');
  assert.equal(rec.chatId, '254711111111@s.whatsapp.net');
  assert.equal(rec.sender, '254711111111@s.whatsapp.net');
  assert.equal(rec.text, 'hello world');
  assert.equal(rec.kind, 'text');
  assert.equal(messageStore.get('m1').text, 'hello world');
});

test('redelivery keeps the first copy', () => {
  _resetForTests();
  messageStore.cacheIncomingMessage(textMsg({ text: 'first' }));
  const second = messageStore.cacheIncomingMessage(textMsg({ text: 'second' }));
  assert.equal(second.text, 'first');
  assert.equal(messageStore.get('m1').text, 'first');
});

test('view-once payloads are never stored (wrapped or flagged)', () => {
  _resetForTests();
  const wrapped = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'vo-1', fromMe: false },
    message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg', caption: 'secret' } } } },
  };
  assert.equal(messageStore.cacheIncomingMessage(wrapped), null);
  assert.equal(messageStore.get('vo-1'), null);

  const flagged = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'vo-2', fromMe: false },
    message: { imageMessage: { mimetype: 'image/jpeg', caption: 'secret', viewOnce: true } },
  };
  assert.equal(messageStore.cacheIncomingMessage(flagged), null);
  assert.equal(messageStore.get('vo-2'), null);
});

test('protocol messages, reactions, own messages and statuses are never stored', () => {
  _resetForTests();
  const protocol = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'p-1', fromMe: false },
    message: { protocolMessage: { type: 0, key: { id: 'm1' } } },
  };
  assert.equal(messageStore.cacheIncomingMessage(protocol), null);
  const reaction = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'r-1', fromMe: false },
    message: { reactionMessage: { text: '❤️' } },
  };
  assert.equal(messageStore.cacheIncomingMessage(reaction), null);
  assert.equal(messageStore.cacheIncomingMessage(textMsg({ id: 'own-1', fromMe: true })), null);
  const status = textMsg({ id: 's-1', chat: 'status@broadcast' });
  assert.equal(messageStore.cacheIncomingMessage(status), null);
  assert.equal(messageStore.stats().entries, 0);
});

test('media is stored as a descriptor with no bytes by default', () => {
  _resetForTests();
  const msg = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'img-1', fromMe: false },
    pushName: 'Tester',
    message: { imageMessage: { mimetype: 'image/jpeg', caption: 'look', fileLength: 500000 } },
  };
  const rec = messageStore.cacheIncomingMessage(msg);
  assert.ok(rec);
  assert.equal(rec.kind, 'image');
  assert.equal(rec.text, 'look');
  assert.equal(rec.media.kind, 'image');
  assert.equal(rec.media.mimetype, 'image/jpeg');
  assert.equal(rec.mediaBuffer, null);
});

test('small media bytes are kept when a downloader is supplied; large media is not fetched', async () => {
  const store = createMessageStore({ maxSmallMediaBytes: 1024 });
  let downloaded = 0;
  const downloader = async () => { downloaded++; return Buffer.from('tiny-bytes'); };
  const small = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'small-1', fromMe: false },
    message: { imageMessage: { mimetype: 'image/jpeg', caption: 'small', fileLength: 512 } },
  };
  store.cacheIncomingMessage(small, { downloader });
  const big = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'big-1', fromMe: false },
    message: { videoMessage: { mimetype: 'video/mp4', caption: 'big', fileLength: 50 * 1024 * 1024 } },
  };
  store.cacheIncomingMessage(big, { downloader });
  // Let the fire-and-forget download settle.
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(downloaded, 1);
  assert.ok(store.get('small-1').mediaBuffer);
  assert.equal(store.get('small-1').mediaBuffer.toString(), 'tiny-bytes');
  assert.equal(store.get('big-1').mediaBuffer, null);
  assert.equal(store.get('big-1').media.kind, 'video');
});

test('the store evicts the oldest entries past its entry cap', () => {
  const store = createMessageStore({ maxEntries: 3 });
  store.cacheIncomingMessage(textMsg({ id: 'a' }));
  store.cacheIncomingMessage(textMsg({ id: 'b' }));
  store.cacheIncomingMessage(textMsg({ id: 'c' }));
  store.cacheIncomingMessage(textMsg({ id: 'd' }));
  assert.equal(store.get('a'), null);
  assert.ok(store.get('b'));
  assert.ok(store.get('c'));
  assert.ok(store.get('d'));
  assert.equal(store.stats().entries, 3);
});

test('the store evicts the oldest entries past its byte cap', () => {
  const store = createMessageStore({ maxEntries: 100, maxTotalBytes: 10 });
  store.cacheIncomingMessage(textMsg({ id: 'x', text: '12345678' })); // 8 bytes
  store.cacheIncomingMessage(textMsg({ id: 'y', text: '12345678' })); // 8 bytes -> over 10, oldest evicted
  assert.equal(store.get('x'), null);
  assert.ok(store.get('y'));
  assert.ok(store.stats().bytes <= 10);
});

test('ephemeral wrappers are peeled so the real text is cached', () => {
  _resetForTests();
  const msg = {
    key: { remoteJid: '254711111111@s.whatsapp.net', id: 'eph-1', fromMe: false },
    message: { ephemeralMessage: { message: { conversation: 'disappearing hello' } } },
  };
  const rec = messageStore.cacheIncomingMessage(msg);
  assert.ok(rec);
  assert.equal(rec.text, 'disappearing hello');
});
