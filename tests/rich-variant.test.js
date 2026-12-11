'use strict';

/**
 * tests/rich-variant.test.js — ARIES MD 1.0.7
 * .richvariant (owner only) switches/persists the Rich HTML variant
 * ('richVariant' DB value, default 'genai'); .richtest sends a tiny
 * card with the current variant so rendering can be tested in seconds.
 * 1.0.7: the variant selects the ENVELOPE shape — 'genai' (default)
 * is the full proven shape (GenAIUnifiedResponse + FOA HTML
 * primitive, built with generateWAMessageFromContent), 'foa' is the
 * old 1.0.4 flat-JSON envelope. Both shapes use the FOA primitive.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const richSend = require('../lib/richHtmlSend');
const richvariant = require('../plugins/commands/richvariant');
const richtest = require('../plugins/commands/richtest');

function stubDb(values) {
  return {
    getValue: (k, def) => (values && k in values ? values[k] : def),
    setValue: (k, v) => { values[k] = v; return v; },
    getDetectedOwner: () => null,
  };
}

const OWNER = '254700000001@s.whatsapp.net';
const OWNER_CFG = { BOT_NAME: 'ARIES MD', PREFIX: '.', OWNER_NUMBER: '254700000001', version: '1.0.7' };

test('.richvariant reports the current variant with no argument', async () => {
  const values = {};
  const replies = [];
  await richvariant.execute({
    sender: OWNER, config: OWNER_CFG, db: stubDb(values),
    args: [], reply: async (t) => { replies.push(t); },
  });
  assert.equal(replies.length, 1);
  assert.match(replies[0], /genai/);
  assert.match(replies[0], /GenAIUnifiedResponse/);
});

test('.richvariant switches and persists the variant (owner only)', async () => {
  const values = {};
  const replies = [];
  const ctx = {
    sender: OWNER, config: OWNER_CFG, db: stubDb(values),
    args: ['foa'], reply: async (t) => { replies.push(t); },
  };
  await richvariant.execute(ctx);
  assert.equal(values.richVariant, 'foa');
  assert.match(replies[0], /foa/);
  assert.match(replies[0], /FOAHtmlPrimitiveDemoDONOTUSE/);

  ctx.args = ['bogus'];
  await richvariant.execute(ctx);
  assert.equal(values.richVariant, 'foa', 'invalid arg must not change the variant');
  assert.match(replies[1], /Unknown variant/);

  ctx.args = ['genai'];
  await richvariant.execute(ctx);
  assert.equal(values.richVariant, 'genai');
  assert.match(replies[2], /GenAIUnifiedResponse/);
});

test('.richvariant denies non-owners', async () => {
  const values = { richVariant: 'genai' };
  const replies = [];
  await richvariant.execute({
    sender: '254799999999@s.whatsapp.net', config: OWNER_CFG, db: stubDb(values),
    args: ['foa'], reply: async (t) => { replies.push(t); },
  });
  assert.equal(values.richVariant, 'genai', 'non-owner must not switch the variant');
  assert.match(replies[0], /owner only/i);
  assert.equal(richvariant.ownerOnly, true);
  assert.deepEqual(richvariant.commands, ['richvariant']);
});

test('.richtest sends a tiny card with the stored variant', async () => {
  const values = { richVariant: 'foa' };
  const relayed = [];
  const replies = [];
  const ctx = {
    sock: {
      relayMessage: async (jid, msg) => { relayed.push(msg); return 'msg-id'; },
      sendMessage: async () => ({}),
    },
    chatId: '123@s.whatsapp.net',
    config: OWNER_CFG,
    db: stubDb(values),
    reply: async (t) => { replies.push(t); },
  };
  await richtest.execute(ctx);
  assert.equal(relayed.length, 1);
  // The relay receives the generated message (generateWAMessageFromContent
  // path); the envelope is inside it.
  const parsed = richSend.decodeRichResponseData(
    relayed[0].botForwardedMessage.message.richResponseMessage.unifiedResponse.data
  );
  assert.equal(parsed.__typename, undefined, 'foa variant must be the flat shape');
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.match(parsed.sections[0].view_model.primitive.payload, /Rich test/);
  assert.match(parsed.sections[0].view_model.primitive.payload, /✚/);
  assert.equal(replies.length, 0, 'no fallback text on the inline path');

  // No stored variant -> genai default: the full proven shape.
  const relayed2 = [];
  ctx.db = stubDb({});
  ctx.sock.relayMessage = async (jid, msg) => { relayed2.push(msg); return 'msg-id'; };
  await richtest.execute(ctx);
  const parsed2 = richSend.decodeRichResponseData(
    relayed2[0].botForwardedMessage.message.richResponseMessage.unifiedResponse.data
  );
  assert.equal(parsed2.__typename, 'GenAIUnifiedResponse');
  assert.ok(parsed2.response_id, 'proven shape must carry a response_id');
  assert.equal(parsed2.sections[0].view_model.primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.match(parsed2.sections[0].view_model.primitive.payload, /Rich test/);
  assert.deepEqual(richtest.commands, ['richtest']);
});

test('getStoredRichVariant reads the DB value and defaults to genai', async () => {
  assert.equal(await richSend.getStoredRichVariant(stubDb({ richVariant: 'foa' })), 'foa');
  assert.equal(await richSend.getStoredRichVariant(stubDb({})), 'genai');
  assert.equal(await richSend.getStoredRichVariant(null), 'genai');
  assert.equal(await richSend.getStoredRichVariant({ getValue: () => { throw new Error('db down'); } }), 'genai');
});
