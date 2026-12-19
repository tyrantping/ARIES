'use strict';
/** 1.0.10 — the owner's exact ALMEER status-reaction design. */
const test = require('node:test');
const assert = require('node:assert/strict');
const sh = require('../lib/statusHandler');
const autoReact = require('../plugins/settings/autoreactstatus');

const TWO = '✧ALMEER✧\n✦•┈┈ ✠ ┈┈•✦';
const ONE = '✧ALMEER✧';
const logger = { info() {}, warn() {}, error() {} };

function makeDb(toggles = {}, values = {}) {
  return {
    toggles, values,
    getToggle: (k, d) => (k in toggles ? toggles[k] : d),
    setToggle: (k, v) => { toggles[k] = !!v; },
    getValue: (k, d) => (k in values ? values[k] : d),
    setValue: (k, v) => { values[k] = v; },
  };
}
function ctxFor(db, command, args) {
  const replies = [];
  return { command, args, db, replies, reply: async (m) => replies.push(m) };
}
function statusMsg(id) {
  return {
    key: { remoteJid: 'status@broadcast', id, participant: '254711111111@s.whatsapp.net', fromMe: false },
    participant: '254711111111@s.whatsapp.net',
    message: { imageMessage: { caption: 'x' } },
  };
}

test('constants are the exact confirmed design, newline and spaces included', () => {
  assert.equal(sh.ALMEER_REACTION, TWO);
  assert.equal(sh.ALMEER_REACTION_ONE_LINE, ONE);
  assert.equal(TWO.split('\n').length, 2);
  assert.ok(TWO.includes('┈┈ ✠ ┈┈'));
});

test('fresh install (nothing stored) reacts with the two-line design', () => {
  assert.equal(sh.pickEmoji(makeDb()), TWO);
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'default' })), TWO);
});

test('an explicitly owner-stored emoji is never overwritten by the new default', () => {
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_default: '🖤' })), '🖤');
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_emoji: '🔥' })), '🔥');
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'default', autoreact_default: '💜' })), '💜');
});

test('.autoreact on almeer / almeer1 set the exact designs', async () => {
  const db = makeDb({}, { autoreact_default: '🖤' });
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'almeer']));
  assert.equal(db.toggles.autoreactstatus, true);
  assert.equal(sh.pickEmoji(db), TWO);
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'almeer1']));
  assert.equal(sh.pickEmoji(db), ONE);
  await autoReact.execute(ctxFor(db, 'reactmode', ['almeer']));
  assert.equal(sh.pickEmoji(db), TWO);
});

test('mock socket receives the exact two-line string as the reaction text', async () => {
  sh._resetForTests();
  const sent = [];
  const sock = {
    readMessages: async () => {},
    sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); },
  };
  const db = makeDb({ autoviewstatus: true, autoreactstatus: true });
  const out = await sh.handleStatusMessage(sock, statusMsg('almeer-1'), { db, logger });
  assert.equal(out.reacted, TWO);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jid, 'status@broadcast');
  assert.equal(sent[0].content.react.text, TWO);
  const report = await sh.getStatusReport(db);
  assert.equal(report.toggles.autoreactEmoji, TWO);
  assert.equal(report.lastReact.emoji, TWO);
});

test('single emoji, random and comma-list still work', async () => {
  const db = makeDb();
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', '🔥']));
  assert.equal(sh.pickEmoji(db), '🔥');
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', '❤️,🔥,😂']));
  for (let i = 0; i < 30; i++) assert.ok(['❤️', '🔥', '😂'].includes(sh.pickEmoji(db)));
  const db2 = makeDb();
  await autoReact.execute(ctxFor(db2, 'autoreact', ['on', 'random']));
  for (let i = 0; i < 30; i++) assert.ok(sh.RANDOM_SET.includes(sh.pickEmoji(db2)));
  await autoReact.execute(ctxFor(db2, 'autoreact', ['off']));
  assert.equal(db2.toggles.autoreactstatus, false);
});

test('1.0.9 modes are preserved (normal/multiple/custom/select scope)', () => {
  assert.ok(['❤️', '😂', '🔥', '😍', '💯', '🥰'].includes(sh.pickEmoji(makeDb({}, { autoreact_mode: 'normal' }))));
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'multiple', autoreact_list: ['💜'] })), '💜');
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'custom', autoreact_custom_emojis: ['✨'] })), '✨');
  assert.equal(sh.isAutoReactAllowed('254722222222@s.whatsapp.net',
    makeDb({}, { autoreact_scope: 'select', autoreact_contacts: ['254711111111'] }), []), false);
});
