'use strict';

/**
 * tests/viewonce-trigger.test.js — ARIES MD 1.0.4
 *  - pluginLoader resolves 'vv' (the old hook looked up 'viewonce', which
 *    no plugin registers).
 *  - The toggle read by the trigger is 'viewoncewatch' (the old hook read
 *    'viewonceWatcher', which no plugin sets).
 *  - A fake owner reply (plain text, no prefix) quoting a view-once
 *    message triggers handleViewOnceEvent; a non-owner reply does not;
 *    a prefixed command quoting one does not (it is .vv's job).
 *  - The download path is stubbed: with a payload it forwards, without
 *    one it reports honestly that the media was unavailable.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const pluginLoader = require('../lib/pluginLoader');
const trigger = require('../lib/viewonceTrigger');
const watch = require('../plugins/settings/viewoncewatch');
const db = require('../lib/database');

function stubDb(toggles, values) {
  return {
    getToggle: (name, def) => (toggles && name in toggles ? toggles[name] : def),
    setToggle: (name, v) => { toggles[name] = !!v; return v; },
    getValue: (k, def) => (values && k in values ? values[k] : def),
    setValue: (k, v) => { values[k] = v; return v; },
    getDetectedOwner: () => (values && values.__owner) || null,
  };
}

const OWNER = '254712345678@s.whatsapp.net';
const VIEWONCE_MSG = {
  key: { remoteJid: '254799999999@s.whatsapp.net', id: 'vo-1', fromMe: false },
  message: {
    viewOnceMessageV2: {
      message: { imageMessage: { mimetype: 'image/jpeg', caption: 'secret' } },
    },
  },
};

function replyMsg(text, quotedMessage, sender) {
  return {
    key: { remoteJid: '254799999999@s.whatsapp.net', id: 'reply-1', participant: sender || OWNER, fromMe: false },
    message: {
      extendedTextMessage: {
        text,
        contextInfo: { stanzaId: 'vo-1', participant: '254799999999@s.whatsapp.net', quotedMessage },
      },
    },
  };
}

test("pluginLoader resolves 'vv' and there is no 'viewonce' command", () => {
  const { plugins, errors } = pluginLoader.load();
  assert.ok(plugins.length >= 48, `expected 48+ plugins, got ${plugins.length}`);
  assert.equal(errors.length, 0);
  assert.ok(pluginLoader.getCommand('vv'), "'vv' must resolve");
  assert.equal(pluginLoader.getCommand('viewonce'), null, "no plugin registers 'viewonce'");
  assert.ok(pluginLoader.getCommand('menuappearance'), "'menuappearance' must resolve");
});

test("the trigger reads toggle 'viewoncewatch'", async () => {
  // handleViewOnceEvent honours the toggle: OFF → 'off', ON → proceeds.
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); } };
  const offDb = stubDb({ viewoncewatch: false }, { __owner: { digits: '254712345678', source: 'detected' } });
  const ctx = { sock, chatId: '254799999999@s.whatsapp.net', config: { OWNER_NUMBER: '' }, db: offDb };
  assert.equal(await watch.handleViewOnceEvent(ctx, { chatId: ctx.chatId }), 'off');
  assert.equal(sent.length, 0);

  const onDb = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const ctxOn = { sock, chatId: '254799999999@s.whatsapp.net', config: { OWNER_NUMBER: '' }, db: onDb };
  const res = await watch.handleViewOnceEvent(ctxOn, { chatId: ctxOn.chatId });
  assert.equal(res, 'unavailable');
  assert.equal(sent.length, 1);
  assert.match(sent[0].c.text, /payload was unavailable/);
  assert.match(sent[0].c.text, /cannot be recovered by code/);
});

test('owner plain-text reply quoting a view-once message triggers the watch', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const deps = { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: d, logger: { info: () => {}, warn: () => {}, error: () => {} } };
  // The quoted view-once message as it arrives in contextInfo.
  const quoted = VIEWONCE_MSG.message;
  await trigger.upsertViewOnce(sock, replyMsg('😮', quoted), deps);
  assert.equal(sent.length, 1, 'owner reply should notify the owner');
  assert.match(sent[0].c.text, /View-once watch/);
  assert.match(sent[0].c.text, /payload was unavailable/);
});

test('non-owner reply quoting a view-once message does nothing', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const deps = { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: d, logger: { info: () => {}, warn: () => {}, error: () => {} } };
  await trigger.upsertViewOnce(sock, replyMsg('wow', VIEWONCE_MSG.message, '254799999999@s.whatsapp.net'), deps);
  assert.equal(sent.length, 0);
});

test('prefixed command quoting a view-once message does not trigger the watch (it is .vv’s job)', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const deps = { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: d, logger: { info: () => {}, warn: () => {}, error: () => {} } };
  await trigger.upsertViewOnce(sock, replyMsg('.vv', VIEWONCE_MSG.message), deps);
  assert.equal(sent.length, 0);
});

test('view-once arrival is cached so a later reaction can find it', async () => {
  trigger._resetForTests();
  const sock = { sendMessage: async () => ({}) };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const deps = { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: d, logger: { info: () => {}, warn: () => {}, error: () => {} } };
  await trigger.upsertViewOnce(sock, VIEWONCE_MSG, deps);
  assert.ok(trigger.cache.has('vo-1'), 'arrival must cache the view-once message');
  assert.equal(trigger.cache.get('vo-1').type, 'image');
});

test('handleViewOnceEvent forwards real media when a payload is provided', async () => {
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const ctx = { sock, chatId: '254799999999@s.whatsapp.net', config: { OWNER_NUMBER: '' }, db: d };
  const buf = Buffer.from('fake-image-bytes');
  const res = await watch.handleViewOnceEvent(ctx, {
    chatId: ctx.chatId, mediaBuffer: buf, mediaType: 'image', mimetype: 'image/jpeg', caption: 'x',
  });
  assert.equal(res, 'forwarded');
  assert.ok(sent.some((s) => Buffer.isBuffer(s.c.image) && s.c.image.equals(buf)), 'image buffer must be forwarded to the owner');
});

test('1.0.4 regression: reply quoting a CACHED view-once stanzaId triggers (no viewOnceCache crash)', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const deps = { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: d, logger: { info: () => {}, warn: () => {}, error: () => {} } };
  // Arrival populates the cache.
  await trigger.upsertViewOnce(sock, VIEWONCE_MSG, deps);
  assert.ok(trigger.cache.has('vo-1'));
  // Reply whose quoted message is NOT itself view-once (e.g. WhatsApp
  // stripped the wrapper) but whose stanzaId is the cached view-once.
  const plainQuoted = { conversation: 'look at this' };
  await trigger.upsertViewOnce(sock, replyMsg('😮', plainQuoted), deps);
  assert.equal(sent.length, 1, 'cached-stanzaId reply must attempt the download and notify the owner');
  assert.match(sent[0].c.text, /View-once watch/);
});

test('1.0.5: the watch "unavailable" message points the owner at .vv as a second chance', async () => {
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const ctx = { sock, chatId: '254799999999@s.whatsapp.net', config: { OWNER_NUMBER: '' }, db: d };
  const res = await watch.handleViewOnceEvent(ctx, { chatId: ctx.chatId });
  assert.equal(res, 'unavailable');
  assert.equal(sent.length, 1);
  // The honest limit stays: the withheld payload cannot be recovered by code.
  assert.match(sent[0].c.text, /cannot be recovered by code/);
  // …and the owner is now told about the second chance.
  assert.match(sent[0].c.text, /Try replying \.vv to the view-once message/);
  assert.match(sent[0].c.text, /downloads directly from the quoted message/);
  assert.match(sent[0].c.text, /sometimes works when WhatsApp still has the payload/);
});

test('1.0.4 regression: reply quoting the view-once WRAPPER itself triggers', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } });
  const deps = { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: d, logger: { info: () => {}, warn: () => {}, error: () => {} } };
  // Quoted message is the wrapper object itself ({ message: { imageMessage } }),
  // without the outer viewOnceMessage key.
  const wrapperItself = { message: { imageMessage: { mimetype: 'image/jpeg', caption: 'secret' } } };
  await trigger.upsertViewOnce(sock, replyMsg('wow', wrapperItself), deps);
  assert.equal(sent.length, 1, 'wrapper-as-quoted reply must trigger the watch');
  assert.match(sent[0].c.text, /View-once watch/);
});
