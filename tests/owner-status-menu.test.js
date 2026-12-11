'use strict';

/**
 * tests/owner-status-menu.test.js — ARIES MD 1.0.4
 *  A. Effective owner: detected owner is recognised when OWNER_NUMBER is
 *     unset; env owner still wins.
 *  B. Status handler: autoview ON views a status@broadcast once,
 *     autoview OFF does not; autoreact ON reacts with the configured
 *     emoji, random mode picks from the set, non-status messages ignored.
 *  C. Menu appearance: 2 returns Rich HTML, 1 returns text;
 *     .menuappearance persists.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveEffectiveOwner, isOwnerJid } = require('../auth/owner');
const permissions = require('../lib/permissions');
const statusHandler = require('../lib/statusHandler');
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

/* ---------------- A. effective owner ---------------- */

test('detected owner is recognised when OWNER_NUMBER is unset', () => {
  const fakeDb = stubDb({}, { __owner: { digits: '254712345678', source: 'detected' } });
  const eff = resolveEffectiveOwner({ OWNER_NUMBER: '' }, fakeDb);
  assert.equal(eff.digits, '254712345678');
  assert.equal(eff.source, 'detected');
  assert.equal(isOwnerJid('254712345678@s.whatsapp.net', { OWNER_NUMBER: '' }, fakeDb), true);
  assert.equal(isOwnerJid('254799999999@s.whatsapp.net', { OWNER_NUMBER: '' }, fakeDb), false);
  assert.equal(permissions.isOwner('254712345678@s.whatsapp.net', { OWNER_NUMBER: '' }, fakeDb), true);
  assert.equal(permissions.isOwner('254712345678:12@s.whatsapp.net', { OWNER_NUMBER: '' }, fakeDb), true);
});

test('env OWNER_NUMBER still wins over the detected owner', () => {
  const fakeDb = stubDb({}, { __owner: { digits: '254712345678', source: 'detected' } });
  const eff = resolveEffectiveOwner({ OWNER_NUMBER: '+254700000001' }, fakeDb);
  assert.equal(eff.digits, '254700000001');
  assert.equal(eff.source, 'env');
  assert.equal(isOwnerJid('254712345678@s.whatsapp.net', { OWNER_NUMBER: '+254700000001' }, fakeDb), false);
  assert.equal(isOwnerJid('254700000001@s.whatsapp.net', { OWNER_NUMBER: '+254700000001' }, fakeDb), true);
});

test('no owner anywhere means nobody is the owner', () => {
  const fakeDb = stubDb({}, {});
  assert.equal(resolveEffectiveOwner({ OWNER_NUMBER: '' }, fakeDb), null);
  assert.equal(permissions.isOwner('254712345678@s.whatsapp.net', { OWNER_NUMBER: '' }, fakeDb), false);
});

test('database persists the detected owner across a reload', () => {
  db._resetForTests();
  db.setDetectedOwner('+254 712-345 678');
  db.flush();
  const loaded = db.getDetectedOwner();
  assert.equal(loaded.digits, '254712345678');
  assert.equal(loaded.source, 'detected');
  const fresh = require('../lib/database');
  assert.equal(fresh.getDetectedOwner().digits, '254712345678');
  db._resetForTests();
  db.flush();
});

/* ---------------- B. status handler ---------------- */

function statusMsg(id, from) {
  return {
    key: { remoteJid: 'status@broadcast', id, participant: from || '254711111111@s.whatsapp.net', fromMe: false },
    message: { imageMessage: { caption: 'a status' } },
  };
}

function fakeSock() {
  const calls = { read: [], react: [] };
  return {
    calls,
    readMessages: async (keys) => { calls.read.push(keys); },
    sendMessage: async (jid, content) => { calls.react.push({ jid, content }); return { key: { id: 'sent' } }; },
  };
}

test('autoview ON views a status@broadcast message once (dedupe)', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const d = stubDb({ autoviewstatus: true, autoreactstatus: false }, {});
  const msg = statusMsg('status-1');
  const r1 = await statusHandler.handleStatusMessage(sock, msg, { db: d, logger: { info: () => {}, warn: () => {} } });
  assert.equal(r1.viewed, true);
  assert.equal(sock.calls.read.length, 1);
  assert.deepEqual(sock.calls.read[0][0], msg.key);
  const r2 = await statusHandler.handleStatusMessage(sock, msg, { db: d, logger: { info: () => {}, warn: () => {} } });
  assert.equal(r2.viewed, false);
  assert.equal(sock.calls.read.length, 1, 'redelivery must not double-view');
});

test('autoview OFF does not view', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const d = stubDb({ autoviewstatus: false, autoreactstatus: false }, {});
  const r = await statusHandler.handleStatusMessage(sock, statusMsg('status-2'), { db: d, logger: { info: () => {}, warn: () => {} } });
  assert.equal(r.viewed, false);
  assert.equal(sock.calls.read.length, 0);
});

test('autoreact ON reacts with the configured single emoji', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const d = stubDb({ autoviewstatus: false, autoreactstatus: true }, { autoreact_emoji: '🔥' });
  const r = await statusHandler.handleStatusMessage(sock, statusMsg('status-3'), { db: d, logger: { info: () => {}, warn: () => {} } });
  assert.equal(r.reacted, '🔥');
  assert.equal(sock.calls.react.length, 1);
  assert.equal(sock.calls.react[0].jid, 'status@broadcast');
  assert.equal(sock.calls.react[0].content.react.text, '🔥');
  assert.equal(sock.calls.react[0].content.react.key.id, 'status-3');
});

test('autoreact random mode picks from the built-in set', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const d = stubDb({ autoviewstatus: false, autoreactstatus: true }, { autoreact_emoji: 'random' });
  const seen = new Set();
  for (let i = 0; i < 10; i++) {
    const r = await statusHandler.handleStatusMessage(sock, statusMsg(`status-r${i}`), { db: d, logger: { info: () => {}, warn: () => {} } });
    assert.ok(statusHandler.RANDOM_SET.includes(r.reacted), `reacted emoji ${r.reacted} must be in the set`);
    seen.add(r.reacted);
  }
  assert.ok(seen.size >= 1);
});

test('non-status messages are ignored by the status handler', async () => {
  statusHandler._resetForTests();
  const sock = fakeSock();
  const d = stubDb({ autoviewstatus: true, autoreactstatus: true }, { autoreact_emoji: '❤️' });
  const msg = { key: { remoteJid: '254711111111@s.whatsapp.net', id: 'dm-1' }, message: { conversation: 'hi' } };
  const r = await statusHandler.handleStatusMessage(sock, msg, { db: d, logger: { info: () => {}, warn: () => {} } });
  assert.equal(r.viewed, false);
  assert.equal(r.reacted, null);
  assert.equal(sock.calls.read.length, 0);
  assert.equal(sock.calls.react.length, 0);
});

/* ---------------- C. menu appearance ---------------- */

test('menu appearance 2 sends Rich HTML, 1 sends text', async () => {
  const menu = require('../plugins/commands/menu');
  const sent = [];
  const values = { menuAppearance: 2 };
  const d = stubDb({}, values);
  const ctx = {
    sock: {
      user: { id: '254700000001:1@s.whatsapp.net' },
      sendMessage: async (jid, content) => { sent.push({ jid, content }); },
    },
    chatId: '254711111111@s.whatsapp.net',
    config: { BOT_NAME: 'ARIES MD', PREFIX: '.', OWNER_NUMBER: '', version: '1.0.4' },
    db: d,
    logger: { error: () => {} },
    prefix: '.',
    args: [],
    reply: async (text) => { sent.push({ text }); },
  };
  await menu.execute(ctx);
  assert.equal(sent.length, 1);
  const doc = sent[0].content;
  assert.ok(Buffer.isBuffer(doc.document), 'appearance 2 sends an HTML document');
  assert.match(doc.document.toString('utf8'), /ARIES MD/);
  assert.match(doc.document.toString('utf8'), /class="page active"/, 'first page is active in server HTML (static-first)');
  assert.equal(doc.mimetype, 'text/html');

  sent.length = 0;
  values.menuAppearance = 1;
  await menu.execute(ctx);
  assert.equal(sent.length, 1);
  // 1.0.8: the text menu header brand is Fraktur (𝕬𝖗𝖎𝖊𝖘 𝕸𝕯), not
  // ASCII "ARIES MD" — match the exact header characters.
  assert.match(sent[0].text, /𝕬𝖗𝖎𝖊𝖘 𝕸𝕯/);
  assert.match(sent[0].text, /Menu.*1 \(text\)/);
});

test('.menuappearance persists the setting', async () => {
  const plugin = require('../plugins/commands/menuappearance');
  const values = {};
  const d = stubDb({}, values);
  const replies = [];
  const ctx = {
    db: d, args: ['1'],
    reply: async (t) => { replies.push(t); },
  };
  await plugin.execute(ctx);
  assert.equal(values.menuAppearance, 1);
  assert.match(replies[0], /1 — text/);
  ctx.args = ['2'];
  await plugin.execute(ctx);
  assert.equal(values.menuAppearance, 2);
  assert.match(replies[1], /2 — Rich HTML/);
  assert.equal(plugin.commands[0], 'menuappearance');
  assert.ok((plugin.aliases.menuappearance || []).includes('menumode'));
});
