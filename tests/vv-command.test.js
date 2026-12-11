'use strict';

/**
 * tests/vv-command.test.js — ARIES MD 1.0.5 (Fix 3)
 * .vv reuses the shared extraction from lib/viewonceTrigger.js
 * (extractQuotedViewOnce) instead of its own narrower unwrapping, so it
 * accepts the same quoted shapes the reply trigger does:
 *   - the full view-once message ({ viewOnceMessageV2 })
 *   - the wrapper itself ({ message: { imageMessage } })
 *   - the inner media message itself ({ imageMessage })
 * …and works in LID chats (the download is keyed off the quoted message,
 * not the chat id). The download attempt is mocked at the socket level:
 * Baileys' downloadContentFromMessage throws immediately for a fake
 * media object with no URL/directPath, so the sock.downloadMediaMessage
 * fallback is what the tests drive.
 * Honest wording is unchanged: a withheld payload cannot be recovered
 * by code, and .vv is a chance, not a guarantee.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const vv = require('../plugins/commands/viewonce');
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
const FAKE_BYTES = Buffer.from('fake-image-bytes');

function makeSock(mediaBuffer) {
  const sent = [];
  const downloads = [];
  return {
    sent,
    downloads,
    sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; },
    downloadMediaMessage: async (msg) => { downloads.push(msg); return mediaBuffer; },
  };
}

function makeCtx({ sock, chatId, sender, quoted }) {
  const replies = [];
  return {
    ctx: {
      sock,
      chatId: chatId || '254799999999@s.whatsapp.net',
      sender: sender || OWNER,
      config: { OWNER_NUMBER: '' },
      db: stubDb({}, { __owner: { digits: '254712345678', source: 'detected' } }),
      args: [],
      quoted: quoted === undefined ? null : { message: quoted },
      reply: async (text) => { replies.push(text); },
    },
    replies,
  };
}

const FULL_VO = {
  viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg', caption: 'secret' } } },
};
const WRAPPER_ITSELF = { message: { imageMessage: { mimetype: 'image/jpeg', caption: 'secret' } } };
const INNER_MEDIA = { imageMessage: { mimetype: 'image/jpeg', caption: 'secret' } };

test('.vv with a quoted full view-once message triggers the download attempt and forwards the media', async () => {
  db._resetForTests();
  const sock = makeSock(FAKE_BYTES);
  const { ctx, replies } = makeCtx({ sock, quoted: FULL_VO });
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 1, 'the download attempt must run');
  assert.equal(replies.length, 0, 'no failure reply when the download works');
  assert.equal(sock.sent.length, 1, 'the media must be forwarded to the chat');
  assert.equal(sock.sent[0].jid, ctx.chatId);
  assert.ok(Buffer.isBuffer(sock.sent[0].c.image) && sock.sent[0].c.image.equals(FAKE_BYTES));
});

test('.vv with the quoted view-once WRAPPER itself triggers the download attempt', async () => {
  db._resetForTests();
  const sock = makeSock(FAKE_BYTES);
  const { ctx } = makeCtx({ sock, quoted: WRAPPER_ITSELF });
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 1, 'wrapper-as-quoted must still attempt the download');
  assert.equal(sock.sent.length, 1);
  assert.ok(Buffer.isBuffer(sock.sent[0].c.image) && sock.sent[0].c.image.equals(FAKE_BYTES));
});

test('.vv with the quoted INNER media message itself triggers the download attempt', async () => {
  db._resetForTests();
  const sock = makeSock(FAKE_BYTES);
  const { ctx } = makeCtx({ sock, quoted: INNER_MEDIA });
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 1, 'inner-media-as-quoted must still attempt the download');
  assert.equal(sock.sent.length, 1);
  assert.ok(Buffer.isBuffer(sock.sent[0].c.image));
});

test('.vv in a LID chat forwards the media to that LID chat', async () => {
  db._resetForTests();
  const sock = makeSock(FAKE_BYTES);
  const lidChat = '148499198910493@lid';
  const { ctx } = makeCtx({ sock, chatId: lidChat, quoted: FULL_VO });
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 1);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].jid, lidChat, 'media must go back to the LID chat it was requested in');
});

test('.vv with no downloadable payload keeps the honest wording (chance, not a guarantee)', async () => {
  db._resetForTests();
  const sock = makeSock(Buffer.alloc(0));
  const { ctx, replies } = makeCtx({ sock, quoted: FULL_VO });
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 1, 'the attempt must still have run');
  assert.equal(sock.sent.length, 0, 'nothing fake is sent');
  assert.equal(replies.length, 1);
  assert.match(replies[0], /could not download that view-once media/);
  assert.match(replies[0], /cannot be recovered by code/);
});

test('.vv with a quoted message that has no view-once media says so plainly', async () => {
  db._resetForTests();
  const sock = makeSock(FAKE_BYTES);
  const { ctx, replies } = makeCtx({ sock, quoted: { conversation: 'just text' } });
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 0);
  assert.equal(sock.sent.length, 0);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /no view-once media I can download/);
  assert.match(replies[0], /cannot be recovered by code/);
});

test('.vv from a non-owner is refused', async () => {
  db._resetForTests();
  const sock = makeSock(FAKE_BYTES);
  const { ctx, replies } = makeCtx({ sock, sender: '254799999999@s.whatsapp.net', quoted: FULL_VO });
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 0);
  assert.equal(sock.sent.length, 0);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Only the bot owner can use \.vv/);
});

test('.vv with nothing quoted asks the owner to reply to a view-once message', async () => {
  db._resetForTests();
  const sock = makeSock(FAKE_BYTES);
  const { ctx, replies } = makeCtx({ sock, quoted: null });
  // No ctx.quoted at all (makeCtx passes quoted: null → ctx.quoted null).
  ctx.quoted = null;
  ctx.msg = null;
  await vv.execute(ctx);
  assert.equal(sock.downloads.length, 0);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Reply to a view-once message with \.vv/);
});
