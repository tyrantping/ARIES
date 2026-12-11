'use strict';

/**
 * tests/rich-html-send.test.js — ARIES MD 1.0.7
 * Bug 3: 1.0.3 sent Rich HTML cards as { document } messages, which
 * WhatsApp always shows as a downloadable file. 1.0.4 sent the
 * primitive envelope through sock.relayMessage.
 * 1.0.5/1.0.6: the 1.0.4 FOA typename — and 1.0.5's guess at a
 * different primitive typename ('GenAIaeacdsnwHtmlPrimitive') in the
 * same flat envelope — both render on the user's up-to-date Android
 * WhatsApp as "Update WhatsApp", while another bot's Rich HTML
 * renders fine on the same phone. The difference is the whole
 * transport shape, not the typename alone.
 * 1.0.7: the default ('genai') variant is the full proven shape:
 *   - unifiedResponse.data is a GenAIUnifiedResponse object with a
 *     response_id, a GenAIUnifiedResponseSection, and a
 *     GenAISingleLayoutViewModel holding the FOAHtmlPrimitiveDemoDONOTUSE
 *     primitive (trusted_sources: [] — ARIES has no trusted URL).
 *   - messageContextInfo.botMetadata.botResponseId is the SAME
 *     response_id.
 *   - richResponseMessage.contextInfo carries forwardingScore 1,
 *     isForwarded true, forwardedAiBotMessageInfo { botJid }, and
 *     forwardOrigin 4, plus quoted stanza info when replying.
 *   - The submessage text is `> <short title>`.
 *   - The message is built with Baileys generateWAMessageFromContent
 *     and sent with relayMessage(jid, built.message, { messageId }).
 *     If Baileys lacks generateWAMessageFromContent, the same payload
 *     object is relayed directly.
 * The 'foa' variant is the old 1.0.4 flat-JSON envelope (legacy
 * fallback). Tests assert:
 *   - The proven envelope round-trips through the INSTALLED Baileys
 *     7.2.0 proto with response_id present and the FOA primitive
 *     inside the SingleLayout view model, and botMetadata carries
 *     the same response_id.
 *   - sendRichHtml uses generateWAMessageFromContent when available
 *     (relay receives built.message + a messageId), and falls back
 *     to direct relayMessage with the same payload object when
 *     Baileys lacks it.
 *   - When relayMessage throws, it falls back to the document send
 *     and never sends nothing silently.
 *   - A card >= 500KB fails validation and is never sent.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { proto } = require('@whiskeysockets/baileys');
const richSend = require('../lib/richHtmlSend');

const HTML = '<!DOCTYPE html><html><body><h1>ARIES MD</h1></body></html>';

function roundTrip(msg) {
  const enc = proto.Message.encode(msg).finish();
  assert.ok(enc.length > 0, 'envelope must encode');
  return proto.Message.decode(enc);
}

function decodeUnified(rr) {
  const parsed = richSend.decodeRichResponseData(rr.unifiedResponse.data);
  assert.ok(parsed, 'unifiedResponse.data must decode to JSON');
  return parsed;
}

test('proven genai envelope round-trips through the installed Baileys proto (default variant)', () => {
  const msg = richSend.buildRichResponseMessage('ARIES MD — Menu', HTML);
  const dec = roundTrip(msg);
  const rr = dec.botForwardedMessage.message.richResponseMessage;
  assert.ok(rr, 'richResponseMessage must survive the round-trip');

  // messageContextInfo.botMetadata carries the same response_id.
  const botMetadata = dec.messageContextInfo && dec.messageContextInfo.botMetadata;
  assert.ok(botMetadata, 'messageContextInfo.botMetadata must be present');
  assert.ok(botMetadata.botResponseId, 'botResponseId must be present');
  assert.equal(dec.messageContextInfo.deviceListMetadataVersion, 2);

  // Submessage is `> <short title>`.
  assert.equal(rr.submessages[0].messageText, '> ARIES MD — Menu');

  // Forwarding contextInfo from the proven shape.
  const ci = rr.contextInfo;
  assert.equal(ci.forwardingScore, 1);
  assert.equal(ci.isForwarded, true);
  assert.equal(ci.forwardedAiBotMessageInfo.botJid, '867051314767696@bot');
  // forwardOrigin 4 is the META_AI enum value; protobufjs decodes it
  // to the enum name.
  assert.ok(ci.forwardOrigin === 4 || ci.forwardOrigin === 'META_AI', `forwardOrigin must be 4/META_AI, got ${ci.forwardOrigin}`);

  // The unified JSON is the GenAIUnifiedResponse tree, and its
  // response_id matches botMetadata.botResponseId.
  const parsed = decodeUnified(rr);
  assert.equal(parsed.__typename, 'GenAIUnifiedResponse');
  assert.ok(parsed.response_id, 'response_id must be present');
  assert.equal(parsed.response_id, botMetadata.botResponseId, 'botResponseId must equal the unified response_id');
  assert.equal(parsed.sections[0].__typename, 'GenAIUnifiedResponseSection');
  assert.equal(parsed.sections[0].view_model.__typename, 'GenAISingleLayoutViewModel');
  const primitive = parsed.sections[0].view_model.primitive;
  assert.equal(primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.equal(primitive.payload, HTML);
  assert.deepEqual(primitive.trusted_sources, [], 'ARIES has no trusted URL, so trusted_sources is []');

  // Two builds get different response_ids.
  const parsed2 = decodeUnified(roundTrip(richSend.buildRichResponseMessage('T', HTML)).botForwardedMessage.message.richResponseMessage);
  assert.notEqual(parsed2.response_id, parsed.response_id);
});

test('FOA variant builds the old 1.0.4 flat-JSON shape (legacy fallback)', () => {
  const msg = richSend.buildRichResponseMessage('ARIES MD — Menu', HTML, 'foa');
  const dec = roundTrip(msg);
  // No messageContextInfo on the legacy shape.
  assert.ok(!dec.messageContextInfo || !dec.messageContextInfo.botMetadata, 'legacy shape must not carry botMetadata');
  const rr = dec.botForwardedMessage.message.richResponseMessage;
  assert.ok(rr, 'richResponseMessage must survive the round-trip');
  // Plain title submessage, no `> ` prefix, no forwarding contextInfo.
  assert.equal(rr.submessages[0].messageText, 'ARIES MD — Menu');
  assert.ok(!rr.contextInfo || rr.contextInfo.forwardingScore === undefined, 'legacy shape must not carry forwarding contextInfo');
  // Flat JSON: no response __typename, no response_id.
  const parsed = decodeUnified(rr);
  assert.equal(parsed.__typename, undefined);
  assert.equal(parsed.response_id, undefined);
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.equal(parsed.sections[0].view_model.primitive.payload, HTML);

  // Explicit 'genai' matches the default proven shape.
  const genai = decodeUnified(
    roundTrip(richSend.buildRichResponseMessage('T', HTML, 'genai')).botForwardedMessage.message.richResponseMessage
  );
  assert.equal(genai.__typename, 'GenAIUnifiedResponse');
  assert.ok(genai.response_id);
  // Unknown variant values fall back to genai, never to an unknown shape.
  assert.equal(richSend.resolveRichVariant('bogus'), 'genai');
  assert.equal(richSend.resolveRichTypename('bogus'), 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.equal(richSend.resolveRichTypename('genai'), 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.equal(richSend.resolveRichTypename('foa'), 'FOAHtmlPrimitiveDemoDONOTUSE');
  // PRIMITIVE_TYPENAME is the FOA primitive used by both shapes now.
  assert.equal(richSend.PRIMITIVE_TYPENAME, 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.equal(richSend.GENAI_TYPENAME, 'GenAIUnifiedResponse');
});

test('quoted reply adds stanza info to the proven shape contextInfo', () => {
  const quoted = {
    key: { id: 'Q123', remoteJid: '123@s.whatsapp.net', participant: '254700000001@s.whatsapp.net' },
    message: { conversation: 'hello' },
  };
  const dec = roundTrip(richSend.buildRichResponseMessage('T', HTML, 'genai', { quoted }));
  const ci = dec.botForwardedMessage.message.richResponseMessage.contextInfo;
  assert.equal(ci.stanzaId, 'Q123');
  assert.equal(ci.participant, '254700000001@s.whatsapp.net');
  assert.ok(ci.quotedMessage, 'quotedMessage must be carried when replying');
  assert.equal(ci.forwardingScore, 1, 'forwarding info must survive alongside the stanza info');
});

test('sendRichHtml uses generateWAMessageFromContent when available', async () => {
  const relayed = [];
  const sent = [];
  const sock = {
    relayMessage: async (jid, msg, opts) => { relayed.push({ jid, msg, opts }); return 'msg-id'; },
    sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; },
  };
  const res = await richSend.sendRichHtml(sock, '123@s.whatsapp.net', {
    title: 'ARIES MD', html: HTML, fallbackText: 'plain menu', fileName: 'aries-menu.html',
  });
  assert.equal(res.ok, true);
  assert.equal(res.method, 'inline');
  assert.equal(res.via, 'generate');
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].jid, '123@s.whatsapp.net');
  // The relay call carries the generated message + its messageId.
  assert.ok(relayed[0].opts && typeof relayed[0].opts.messageId === 'string' && relayed[0].opts.messageId.length > 0,
    'relay must be called with { messageId } from generateWAMessageFromContent');
  assert.equal(sent.length, 0, 'no document must be sent on the inline path');
  const msg = relayed[0].msg;
  assert.ok(msg.botForwardedMessage, 'relay payload must be the envelope');
  const botResponseId = msg.messageContextInfo && msg.messageContextInfo.botMetadata
    && msg.messageContextInfo.botMetadata.botResponseId;
  assert.ok(botResponseId, 'generated message must carry botMetadata.botResponseId');
  const parsed = decodeUnified(msg.botForwardedMessage.message.richResponseMessage);
  assert.equal(parsed.__typename, 'GenAIUnifiedResponse');
  assert.equal(parsed.response_id, botResponseId, 'response_id must match botResponseId after generate');
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.equal(msg.botForwardedMessage.message.richResponseMessage.submessages[0].messageText, '> ARIES MD');
});

test('sendRichHtml passes the variant through to the envelope', async () => {
  const relayed = [];
  const sock = {
    relayMessage: async (jid, msg) => { relayed.push(msg); return 'msg-id'; },
    sendMessage: async () => ({}),
  };
  const res = await richSend.sendRichHtml(sock, '123@s.whatsapp.net', {
    title: 'ARIES MD', html: HTML, fallbackText: 'plain', fileName: 'aries-menu.html', variant: 'foa',
  });
  assert.equal(res.ok, true);
  assert.equal(res.method, 'inline');
  const parsed = decodeUnified(relayed[0].botForwardedMessage.message.richResponseMessage);
  assert.equal(parsed.__typename, undefined, 'foa variant must be the flat shape');
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
});

test('sendRichHtml falls back to direct relayMessage when Baileys lacks generateWAMessageFromContent', async () => {
  const relayed = [];
  const sock = {
    relayMessage: async (jid, msg, opts) => { relayed.push({ jid, msg, opts }); return 'msg-id'; },
    sendMessage: async () => ({}),
  };
  richSend.setBaileysOverride({}); // a Baileys build with no generate fn
  try {
    const res = await richSend.sendRichHtml(sock, '123@s.whatsapp.net', {
      title: 'ARIES MD', html: HTML, fallbackText: 'plain', fileName: 'aries-menu.html',
    });
    assert.equal(res.ok, true);
    assert.equal(res.method, 'inline');
    assert.equal(res.via, 'direct-relay');
    assert.equal(relayed.length, 1);
    // Direct relay gets the SAME payload object, with no messageId.
    assert.deepEqual(relayed[0].opts, {});
    assert.ok(relayed[0].msg.botForwardedMessage, 'direct relay payload must be the envelope');
    assert.ok(relayed[0].msg.messageContextInfo.botMetadata.botResponseId, 'direct relay payload must carry botResponseId');
    const parsed = decodeUnified(relayed[0].msg.botForwardedMessage.message.richResponseMessage);
    assert.equal(parsed.__typename, 'GenAIUnifiedResponse');
    assert.equal(parsed.response_id, relayed[0].msg.messageContextInfo.botMetadata.botResponseId);
  } finally {
    richSend.setBaileysOverride(null);
  }
});

test('sendRichHtml falls back to the document send when relayMessage throws', async () => {
  const sent = [];
  const sock = {
    relayMessage: async () => { throw new Error('relay failed'); },
    sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; },
  };
  const res = await richSend.sendRichHtml(sock, '123@s.whatsapp.net', {
    title: 'ARIES MD', html: HTML, fallbackText: 'plain menu', fileName: 'aries-menu.html',
  });
  assert.equal(res.ok, false);
  assert.equal(res.method, 'document-fallback');
  assert.equal(sent.length, 1, 'fallback must still send something');
  assert.equal(sent[0].c.fileName, 'aries-menu.html');
  assert.equal(sent[0].c.caption, 'plain menu');
});

test('sendRichHtml never sends a card >= 500KB', async () => {
  const relayed = [];
  const sent = [];
  const sock = {
    relayMessage: async (jid, msg) => { relayed.push(msg); return 'x'; },
    sendMessage: async (jid, c) => { sent.push(c); return {}; },
  };
  const big = '<html><body>' + 'x'.repeat(600 * 1024) + '</body></html>';
  const res = await richSend.sendRichHtml(sock, '123@s.whatsapp.net', {
    title: 'Big', html: big, fallbackText: 'too big', fileName: 'big.html',
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'validation');
  assert.equal(relayed.length, 0);
  assert.equal(sent.length, 0);
});
