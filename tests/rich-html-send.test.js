'use strict';

/**
 * tests/rich-html-send.test.js — ARIES MD 1.0.5
 * Bug 3: 1.0.3 sent Rich HTML cards as { document } messages, which
 * WhatsApp always shows as a downloadable file. 1.0.4 sends the
 * primitive envelope through sock.relayMessage.
 * 1.0.5: the 1.0.4 FOA typename ('FOAHtmlPrimitiveDemoDONOTUSE') renders
 * on the user's up-to-date Android WhatsApp as "Update WhatsApp", while
 * the Sep 2026 audit's verified-working cards used the GenAI form
 * ('GenAIaeacdsnwHtmlPrimitive'). The envelope is otherwise identical;
 * only the __typename switches, defaulting to GenAI, with 'foa' kept as
 * a fallback variant.
 *   - The exact envelope round-trips through the INSTALLED Baileys
 *     7.2.0 proto with the payload intact, with the GenAI typename by
 *     default and the FOA typename for the 'foa' variant.
 *   - sendRichHtml uses relayMessage when available and passes the
 *     variant through.
 *   - When relayMessage throws, it falls back to the document send
 *     and never sends nothing silently.
 *   - A card >= 500KB fails validation and is never sent.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { proto } = require('@whiskeysockets/baileys');
const richSend = require('../lib/richHtmlSend');

const HTML = '<!DOCTYPE html><html><body><h1>ARIES MD</h1></body></html>';

test('GenAI envelope round-trips through the installed Baileys proto (default variant)', () => {
  const msg = richSend.buildRichResponseMessage('ARIES MD — Menu', HTML);
  const enc = proto.Message.encode(msg).finish();
  assert.ok(enc.length > 0, 'envelope must encode');
  const dec = proto.Message.decode(enc);
  const rr = dec.botForwardedMessage.message.richResponseMessage;
  assert.ok(rr, 'richResponseMessage must survive the round-trip');
  assert.equal(rr.submessages[0].messageText, 'ARIES MD — Menu');
  const parsed = richSend.decodeRichResponseData(rr.unifiedResponse.data);
  assert.ok(parsed, 'unifiedResponse.data must decode to JSON');
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'GenAIaeacdsnwHtmlPrimitive');
  assert.equal(parsed.sections[0].view_model.primitive.payload, HTML);
});

test('FOA variant builds the FOA typename (same envelope otherwise)', () => {
  const msg = richSend.buildRichResponseMessage('ARIES MD — Menu', HTML, 'foa');
  const enc = proto.Message.encode(msg).finish();
  const dec = proto.Message.decode(enc);
  const rr = dec.botForwardedMessage.message.richResponseMessage;
  const parsed = richSend.decodeRichResponseData(rr.unifiedResponse.data);
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
  assert.equal(parsed.sections[0].view_model.primitive.payload, HTML);
  // Explicit 'genai' matches the default.
  const genai = richSend.decodeRichResponseData(
    proto.Message.decode(proto.Message.encode(richSend.buildRichResponseMessage('T', HTML, 'genai')).finish())
      .botForwardedMessage.message.richResponseMessage.unifiedResponse.data
  );
  assert.equal(genai.sections[0].view_model.primitive.__typename, 'GenAIaeacdsnwHtmlPrimitive');
  // Unknown variant values fall back to GenAI, never to an unknown typename.
  assert.equal(richSend.resolveRichVariant('bogus'), 'genai');
  assert.equal(richSend.resolveRichTypename('bogus'), 'GenAIaeacdsnwHtmlPrimitive');
  assert.equal(richSend.resolveRichTypename('GenAIaeacdsnwHtmlPrimitive'), 'GenAIaeacdsnwHtmlPrimitive');
  assert.equal(richSend.resolveRichTypename('FOAHtmlPrimitiveDemoDONOTUSE'), 'FOAHtmlPrimitiveDemoDONOTUSE');
  // PRIMITIVE_TYPENAME stays exported for compat and points at GenAI.
  assert.equal(richSend.PRIMITIVE_TYPENAME, 'GenAIaeacdsnwHtmlPrimitive');
});

test('sendRichHtml uses relayMessage (inline card, not a document)', async () => {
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
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].jid, '123@s.whatsapp.net');
  assert.ok(relayed[0].msg.botForwardedMessage, 'relay payload must be the envelope');
  assert.equal(sent.length, 0, 'no document must be sent on the inline path');
  const parsed = richSend.decodeRichResponseData(
    relayed[0].msg.botForwardedMessage.message.richResponseMessage.unifiedResponse.data
  );
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'GenAIaeacdsnwHtmlPrimitive', 'default variant is genai');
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
  const parsed = richSend.decodeRichResponseData(
    relayed[0].botForwardedMessage.message.richResponseMessage.unifiedResponse.data
  );
  assert.equal(parsed.sections[0].view_model.primitive.__typename, 'FOAHtmlPrimitiveDemoDONOTUSE');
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
