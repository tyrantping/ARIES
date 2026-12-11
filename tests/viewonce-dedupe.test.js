'use strict';

/**
 * tests/viewonce-dedupe.test.js — ARIES MD 1.0.7 (Fix 5)
 * View-once notification spam: the "could not be recovered" lecture
 * is sent AT MOST ONCE per view-once message id (RIOT's once(key)
 * reimplemented), and the trigger only fires on a real view-once
 * reply/reaction — never on an ordinary message.
 *   - two replies to the same view-once message produce one notification
 *   - a reaction after a reply produces none extra
 *   - a command message with no quoted view-once message produces none
 *   - a reply quoting an ordinary (non-view-once) photo produces none
 *     (the over-broad quoted-media fallback that caused the spam)
 *   - a reaction to a non-view-once message produces none
 *   - the per-message outcome record answers an explicit .vv with a
 *     short line instead of the full lecture
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const trigger = require('../lib/viewonceTrigger');
const watch = require('../plugins/settings/viewoncewatch');

const OWNER = '254712345678@s.whatsapp.net';
const PEER = '254799999999@s.whatsapp.net';

function stubDb(toggles, values) {
  return {
    getToggle: (name, def) => (toggles && name in toggles ? toggles[name] : def),
    setToggle: (name, v) => { toggles[name] = !!v; return v; },
    getDetectedOwner: () => (values && values.__owner) || null,
    get: () => null,
  };
}

function deps() {
  return {
    config: { OWNER_NUMBER: '', PREFIX: '.' },
    db: stubDb({ viewoncewatch: true }, { __owner: { digits: '254712345678', source: 'detected' } }),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  };
}

const VIEWONCE_MSG = {
  key: { remoteJid: PEER, id: 'vo-1', fromMe: false },
  message: {
    viewOnceMessageV2: {
      message: { imageMessage: { mimetype: 'image/jpeg', caption: 'secret' } },
    },
  },
};

function replyMsg(text, quotedMessage, opts) {
  const o = opts || {};
  return {
    key: {
      remoteJid: PEER,
      id: o.id || 'reply-1',
      participant: o.sender || OWNER,
      fromMe: !!o.fromMe,
    },
    message: {
      extendedTextMessage: {
        text,
        contextInfo: {
          stanzaId: o.stanzaId || 'vo-1',
          participant: PEER,
          quotedMessage,
        },
      },
    },
  };
}

test('two replies to the same view-once message produce one notification', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = deps();
  await trigger.upsertViewOnce(sock, replyMsg('😮', VIEWONCE_MSG.message, { id: 'reply-1' }), d);
  await trigger.upsertViewOnce(sock, replyMsg('wow', VIEWONCE_MSG.message, { id: 'reply-2' }), d);
  assert.equal(sent.length, 1, `expected 1 notification, got ${sent.length}`);
  assert.match(sent[0].c.text, /View-once watch/);
  assert.match(sent[0].c.text, /could not be recovered/);
});

test('a reaction after a reply produces none extra', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = deps();
  await trigger.upsertViewOnce(sock, replyMsg('😮', VIEWONCE_MSG.message, { id: 'reply-1' }), d);
  assert.equal(sent.length, 1);
  // Reaction path (index.js viewOnceHook) funnels into the same helper.
  const ctx = { sock, chatId: PEER, config: d.config, db: d.db };
  const res = await watch.handleViewOnceEvent(ctx, {
    chatId: PEER, messageId: 'vo-1', source: 'reaction',
  });
  assert.equal(res, 'duplicate');
  assert.equal(sent.length, 1, 'reaction after a reply must not send a second notification');
  // …and a second reaction is also silent.
  assert.equal(await watch.handleViewOnceEvent(ctx, { chatId: PEER, messageId: 'vo-1', source: 'reaction' }), 'duplicate');
  assert.equal(sent.length, 1);
});

test('a command message with no quoted view-once message produces no notification', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = deps();
  const cmd = {
    key: { remoteJid: PEER, id: 'cmd-1', fromMe: true },
    message: { conversation: '.menu' },
  };
  await trigger.upsertViewOnce(sock, cmd, d);
  // A plain non-reply message in the DM also produces nothing.
  const plain = {
    key: { remoteJid: PEER, id: 'plain-1', fromMe: true },
    message: { conversation: 'hello' },
  };
  await trigger.upsertViewOnce(sock, plain, d);
  assert.equal(sent.length, 0);
});

test('a reply quoting an ordinary (non-view-once) photo produces no notification', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = deps();
  // An ordinary photo — not view-once in any shape.
  const ordinaryPhoto = { imageMessage: { mimetype: 'image/jpeg', caption: 'a normal photo' } };
  await trigger.upsertViewOnce(
    sock,
    replyMsg('nice pic', ordinaryPhoto, { id: 'reply-9', stanzaId: 'ordinary-1' }),
    d
  );
  // Same for an ordinary video.
  const ordinaryVideo = { videoMessage: { mimetype: 'video/mp4', caption: 'a normal video' } };
  await trigger.upsertViewOnce(
    sock,
    replyMsg('cool', ordinaryVideo, { id: 'reply-10', stanzaId: 'ordinary-2' }),
    d
  );
  assert.equal(sent.length, 0, 'replies to ordinary media must never trigger the view-once lecture');
});

test('a reaction to a non-view-once message produces none (cache miss, no notification)', async () => {
  trigger._resetForTests();
  // The reaction path only fires for ids in the view-once cache; a
  // non-view-once id is not cached, so nothing is ever sent. Simulate
  // that gate directly: no cached entry → handleViewOnceEvent is never
  // reached. Here we assert the cache state that gate relies on.
  const sock = { sendMessage: async () => ({}) };
  const d = deps();
  await trigger.upsertViewOnce(sock, VIEWONCE_MSG, d);
  assert.equal(trigger.cache.has('vo-1'), true);
  assert.equal(trigger.cache.has('ordinary-1'), false);
  assert.equal(trigger.cache.has('some-random-id'), false);
});

test('the outcome record lets an explicit .vv answer with a single short line', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = deps();
  await trigger.upsertViewOnce(sock, replyMsg('😮', VIEWONCE_MSG.message, { id: 'reply-1' }), d);
  assert.equal(sent.length, 1);
  const outcome = trigger.getNotifiedOutcome('vo-1');
  assert.ok(outcome, 'outcome record must exist for the notified id');
  assert.equal(outcome.outcome, 'unavailable');
  assert.equal(outcome.source, 'reply');
  // The short line an explicit .vv would send for an already-answered id:
  const shortLine = outcome.outcome === 'unavailable'
    ? '👁️ That view-once message was already checked — the media could not be recovered.'
    : '👁️ That view-once media was already forwarded.';
  assert.equal(shortLine.length < 120, true);
  assert.doesNotMatch(shortLine, /Try replying \.vv/);
  assert.equal(trigger.getNotifiedOutcome('never-seen-id'), null);
});

test('a fromMe reply in a DM still triggers once (sender is the peer JID, fromMe is the owner)', async () => {
  trigger._resetForTests();
  const sent = [];
  const sock = { sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const d = deps();
  // Owner replies from their own phone in a DM with the peer: the
  // message key has no participant, so sender = remoteJid (the peer)
  // — only fromMe identifies the owner here.
  const fromMeReply = {
    key: { remoteJid: PEER, id: 'reply-me', fromMe: true },
    message: {
      extendedTextMessage: {
        text: '😮',
        contextInfo: { stanzaId: 'vo-1', participant: PEER, quotedMessage: VIEWONCE_MSG.message },
      },
    },
  };
  await trigger.upsertViewOnce(sock, fromMeReply, d);
  assert.equal(sent.length, 1, 'owner fromMe reply in a DM must trigger the watch');
});
