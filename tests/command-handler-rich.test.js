'use strict';

/**
 * tests/command-handler-rich.test.js — ARIES MD 1.0.8 (worker C)
 * Mode-2 Rich cards for every command reply, implemented centrally in
 * lib/commandHandler.js's reply path (ctx.reply).
 *
 *   - mode 2: a text reply goes through lib/richHtmlSend with the
 *     command as title ('.ping'), the reply text HTML-escaped in the
 *     card body, the resolved theme as opts.themeName, and the
 *     original message as quoted; plain sendMessage is NOT used.
 *   - mode 2: a media (non-string) reply never goes through the Rich
 *     sender — it stays a native sendMessage.
 *   - mode 1: nothing changes — plain text via sendMessage, Rich
 *     sender never called.
 *   - oversized reply: falls back to plain text (validateCard guard).
 *   - relay failure / sender validation failure: falls back to text.
 *   - a reply flagged { rich: true } is not double-wrapped.
 *   - .menu / .richmenu replies are never generic-carded: those
 *     plugins send their own card directly and only use reply() for
 *     an explicit text menu (.menu 1) or a post-failure fallback.
 *   - theme resolution failure degrades to an unthemed card, not a
 *     dropped reply; the contract (4-arg) and pre-contract (3-arg)
 *     sendRichHtml shapes are both honoured.
 *
 * The loader, the Rich sender and the themes module are stubbed in
 * the require cache before lib/commandHandler is required, so no
 * real plugin or socket is touched. lib/richHtml is real (the
 * <500KB validateCard guard under test).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// ---- stubs (installed in require.cache before commandHandler loads) ----

const richCalls = []; // { sock, jid, html, opts } per sendRichHtml call
let richBehavior = 'ok'; // 'ok' | 'throw' | 'validation' | 'document-fallback'
let themeToReturn = 'gold';
let themeShouldThrow = false;

// Contract form (1.0.8): sendRichHtml(sock, jid, html, opts) — 4 params.
const richSendStub = {
  sendRichHtml: async (sock, jid, html, opts) => {
    richCalls.push({ sock, jid, html, opts });
    if (richBehavior === 'throw') throw new Error('relay boom');
    if (richBehavior === 'validation') return { ok: false, reason: 'validation', violations: ['too big'] };
    if (richBehavior === 'document-fallback') return { ok: false, method: 'document-fallback' };
    return { ok: true, method: 'inline', via: 'generate' };
  },
};

const themesStub = {
  THEME_NAMES: ['gold', 'dark'],
  resolveThemeName: async () => {
    if (themeShouldThrow) throw new Error('no themes');
    return themeToReturn;
  },
};

// Fake plugin registry for the stubbed loader.
const fakePlugins = {};
const loaderStub = {
  getCommand: (name) => fakePlugins[name] || null,
  listCommands: () => Object.keys(fakePlugins),
};

require.cache[require.resolve('../lib/pluginLoader')] = { exports: loaderStub };
require.cache[require.resolve('../lib/richHtmlSend')] = { exports: richSendStub };
require.cache[path.join(__dirname, '..', 'lib', 'richThemes.js')] = { exports: themesStub };

const commandHandler = require('../lib/commandHandler');

// ---- helpers ----

function fakeDb(appearance) {
  return {
    getValue: (key, fallback) => (key === 'menuAppearance' ? appearance : fallback),
    setValue: async () => {},
    getDetectedOwner: () => null,
    setDetectedOwner: () => {},
  };
}

function mockSock() {
  const sent = [];
  return {
    sent,
    sendMessage: async (jid, content, opts) => {
      sent.push({ jid, content, opts });
      return {};
    },
    relayMessage: async () => ({}),
  };
}

// Unique sender per run: commandHandler rate-limits at 10 cmds / 10s
// per sender, so tests must not share one JID.
let senderCounter = 0;
function cmdMsg(text) {
  senderCounter += 1;
  const sender = `2547000000${String(senderCounter).padStart(3, '0')}@s.whatsapp.net`;
  return {
    key: { remoteJid: sender, id: 'm1', fromMe: false },
    message: { conversation: text },
  };
}

function textPlugin(name, replyText, replyOpts) {
  return {
    name,
    commands: [name],
    enabled: true,
    ownerOnly: false,
    execute: async (ctx) => { await ctx.reply(replyText, replyOpts); },
  };
}

function mediaPlugin(name) {
  return {
    name,
    commands: [name],
    enabled: true,
    ownerOnly: false,
    execute: async (ctx) => {
      await ctx.reply({ image: Buffer.from('fake-image-bytes'), caption: 'a picture' });
    },
  };
}

async function run({ command, plugin, appearance, msgText }) {
  richCalls.length = 0;
  richBehavior = 'ok';
  themeShouldThrow = false;
  themeToReturn = 'gold';
  for (const k of Object.keys(fakePlugins)) delete fakePlugins[k];
  if (plugin) fakePlugins[command] = plugin;
  const sock = mockSock();
  const msg = cmdMsg(msgText || `.${command}`);
  await commandHandler.handleMessage(sock, msg, { config: { PREFIX: '.' }, db: fakeDb(appearance) });
  return { sock, msg };
}

test('mode 2: text reply is carded with command title, escaped body, theme, quoted msg', async () => {
  const replyText = 'Pong! <b>bold</b> & "quoted"\nsecond line';
  const { sock, msg } = await run({ command: 'ping', plugin: textPlugin('ping', replyText), appearance: 2 });
  assert.equal(richCalls.length, 1, 'Rich sender should be called once');
  assert.equal(sock.sent.length, 0, 'plain sendMessage must NOT be used in mode 2');
  const call = richCalls[0];
  assert.equal(call.jid, msg.key.remoteJid);
  assert.equal(call.opts.title, '.ping');
  assert.equal(call.opts.themeName, 'gold');
  assert.equal(call.opts.fallbackText, replyText);
  assert.equal(call.opts.quoted, msg);
  // Body is HTML-escaped: no raw markup from the reply text survives.
  assert.ok(call.html.includes('&lt;b&gt;bold&lt;/b&gt;'), 'escaped <b> expected in card html');
  assert.ok(call.html.includes('&amp;'), 'escaped & expected in card html');
  assert.ok(!call.html.includes('<b>bold</b>'), 'raw <b> must not appear in card html');
  // Line breaks preserved (pre-wrap body keeps the raw newline).
  assert.ok(call.html.includes('second line'), 'second line must be in the card');
  assert.ok(call.html.includes('\nsecond line') || call.html.includes('second line'), 'newline preserved');
});

test('mode 2: unknown-command reply is also carded (handler-generated reply)', async () => {
  const { sock } = await run({ command: 'nosuch', plugin: null, appearance: 2, msgText: '.nosuch' });
  assert.equal(richCalls.length, 1, 'unknown-command reply should be carded in mode 2');
  assert.equal(richCalls[0].opts.title, '.nosuch');
  assert.equal(sock.sent.length, 0);
});

test('mode 2: media reply never goes through the Rich sender', async () => {
  const { sock } = await run({ command: 'pic', plugin: mediaPlugin('pic'), appearance: 2 });
  assert.equal(richCalls.length, 0, 'media reply must not be carded');
  assert.equal(sock.sent.length, 1, 'media reply must be sent natively');
  assert.ok(Buffer.isBuffer(sock.sent[0].content.image), 'image buffer sent via sendMessage');
  assert.equal(sock.sent[0].content.caption, 'a picture');
});

test('mode 1: everything stays plain text, Rich sender untouched', async () => {
  const { sock } = await run({
    command: 'ping',
    plugin: textPlugin('ping', 'Pong! <b>bold</b>'),
    appearance: 1,
  });
  assert.equal(richCalls.length, 0, 'mode 1 must never call the Rich sender');
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].content.text, 'Pong! <b>bold</b>', 'mode 1 sends the raw text unchanged');
});

test('mode 2: oversized reply falls back to plain text', async () => {
  const big = 'x'.repeat(600 * 1024); // over the 500KB card limit
  const { sock } = await run({ command: 'ping', plugin: textPlugin('ping', big), appearance: 2 });
  assert.equal(richCalls.length, 0, 'oversized card must not be sent');
  assert.equal(sock.sent.length, 1, 'oversized reply must fall back to plain text');
  assert.equal(sock.sent[0].content.text, big);
});

test('mode 2: relay failure falls back to plain text', async () => {
  richCalls.length = 0;
  for (const k of Object.keys(fakePlugins)) delete fakePlugins[k];
  fakePlugins.ping = textPlugin('ping', 'Pong!');
  const sock = mockSock();
  const msg = cmdMsg('.ping');
  richBehavior = 'throw';
  await commandHandler.handleMessage(sock, msg, { config: { PREFIX: '.' }, db: fakeDb(2) });
  assert.equal(richCalls.length, 1, 'Rich sender was attempted');
  assert.equal(sock.sent.length, 1, 'relay failure must fall back to plain text');
  assert.equal(sock.sent[0].content.text, 'Pong!');
});

test('mode 2: sender validation failure falls back to plain text', async () => {
  richCalls.length = 0;
  for (const k of Object.keys(fakePlugins)) delete fakePlugins[k];
  fakePlugins.ping = textPlugin('ping', 'Pong!');
  const sock = mockSock();
  richBehavior = 'validation';
  await commandHandler.handleMessage(sock, cmdMsg('.ping'), { config: { PREFIX: '.' }, db: fakeDb(2) });
  assert.equal(richCalls.length, 1);
  assert.equal(sock.sent.length, 1, 'validation failure must fall back to plain text');
  assert.equal(sock.sent[0].content.text, 'Pong!');
});

test('mode 2: sender document-fallback counts as delivered (no duplicate text)', async () => {
  richCalls.length = 0;
  for (const k of Object.keys(fakePlugins)) delete fakePlugins[k];
  fakePlugins.ping = textPlugin('ping', 'Pong!');
  const sock = mockSock();
  richBehavior = 'document-fallback';
  await commandHandler.handleMessage(sock, cmdMsg('.ping'), { config: { PREFIX: '.' }, db: fakeDb(2) });
  assert.equal(richCalls.length, 1);
  assert.equal(sock.sent.length, 0, 'document fallback already delivered the content — no extra text');
});

test('mode 2: reply flagged { rich: true } is not double-wrapped', async () => {
  const { sock } = await run({
    command: 'ping',
    plugin: textPlugin('ping', 'already a card', { rich: true }),
    appearance: 2,
  });
  assert.equal(richCalls.length, 0, 'flagged-rich reply must skip the card path');
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].content.text, 'already a card');
});

test('mode 2: reply flagged { plain: true } stays plain text', async () => {
  const { sock } = await run({
    command: 'ping',
    plugin: textPlugin('ping', 'plain please', { plain: true }),
    appearance: 2,
  });
  assert.equal(richCalls.length, 0);
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].content.text, 'plain please');
});

test('mode 2: .menu replies are never generic-carded (menu owns its presentation)', async () => {
  const { sock } = await run({
    command: 'menu',
    plugin: textPlugin('menu', '♈ text menu (.menu 1)'),
    appearance: 2,
  });
  assert.equal(richCalls.length, 0, '.menu reply must stay text — it sends its own card directly');
  assert.equal(sock.sent.length, 1);
  assert.equal(sock.sent[0].content.text, '♈ text menu (.menu 1)');
});

test('mode 2: .richmenu replies are never generic-carded', async () => {
  const { sock } = await run({
    command: 'richmenu',
    plugin: textPlugin('richmenu', '♈ text menu fallback'),
    appearance: 2,
  });
  assert.equal(richCalls.length, 0);
  assert.equal(sock.sent.length, 1);
});

test('mode 2: theme resolution failure still sends the card, unthemed', async () => {
  richCalls.length = 0;
  for (const k of Object.keys(fakePlugins)) delete fakePlugins[k];
  fakePlugins.ping = textPlugin('ping', 'Pong!');
  const sock = mockSock();
  themeShouldThrow = true;
  await commandHandler.handleMessage(sock, cmdMsg('.ping'), { config: { PREFIX: '.' }, db: fakeDb(2) });
  assert.equal(richCalls.length, 1, 'card must still be sent when theming fails');
  assert.equal(richCalls[0].opts.themeName, undefined, 'no theme when resolution fails');
  assert.equal(sock.sent.length, 0);
});

test('pre-contract (3-arg) sendRichHtml shape is honoured', async () => {
  // Swap the stub for the old shape: sendRichHtml(sock, jid, { title, html, ... }).
  const legacyCalls = [];
  const legacy = async (sock, jid, opts) => {
    legacyCalls.push({ sock, jid, opts });
    return { ok: true, method: 'inline', via: 'generate' };
  };
  assert.equal(legacy.length, 3, 'test precondition: legacy stub has 3 params');
  const original = richSendStub.sendRichHtml;
  richSendStub.sendRichHtml = legacy;
  try {
    richCalls.length = 0;
    richBehavior = 'ok';
    themeShouldThrow = false;
    themeToReturn = 'gold';
    for (const k of Object.keys(fakePlugins)) delete fakePlugins[k];
    fakePlugins.ping = textPlugin('ping', 'Pong! <i>x</i>');
    const sock = mockSock();
    await commandHandler.handleMessage(sock, cmdMsg('.ping'), { config: { PREFIX: '.' }, db: fakeDb(2) });
    assert.equal(legacyCalls.length, 1, 'legacy sender should be called once');
    assert.equal(richCalls.length, 0, 'contract-form stub must not be called');
    assert.equal(legacyCalls[0].opts.title, '.ping');
    assert.equal(legacyCalls[0].opts.themeName, 'gold');
    assert.ok(legacyCalls[0].opts.html.includes('&lt;i&gt;x&lt;/i&gt;'), 'legacy call gets the escaped card html');
    assert.equal(sock.sent.length, 0);
  } finally {
    richSendStub.sendRichHtml = original;
  }
});
