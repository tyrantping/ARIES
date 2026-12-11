'use strict';

/**
 * tests/statusdiag.test.js — ARIES MD 1.0.8
 *  .statusdiag (owner only) reports toggle states (autoview / autoreact /
 *  outofview + delay / autodeletestatus), the last status event seen, the
 *  last view/react results, and totals — all backed by the in-memory
 *  record in lib/statusHandler.js. Non-owners are refused.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const statusdiag = require('../plugins/commands/statusdiag');
const statusHandler = require('../lib/statusHandler');

const logger = { info() {}, warn() {}, error() {} };

function stubDb(toggles, values) {
  return {
    getToggle: (name, def) => (toggles && name in toggles ? toggles[name] : def),
    setToggle: (name, v) => { toggles[name] = !!v; return v; },
    getValue: (k, def) => (values && k in values ? values[k] : def),
    setValue: (k, v) => { values[k] = v; return v; },
    getDetectedOwner: () => (values && values.__owner) || null,
  };
}

function fakeSock() {
  return {
    readMessages: async () => {},
    sendReaction: async () => {},
  };
}

function statusMsg({ id = 'status-1', sender = '254711111111@s.whatsapp.net' } = {}) {
  return {
    key: { remoteJid: 'status@broadcast', id, participant: sender, fromMe: false },
    participant: sender,
    pushName: 'Tester',
    message: { imageMessage: { caption: 'hello' } },
  };
}

function ownerCtx(db, replies) {
  return {
    sender: '254712345678@s.whatsapp.net',
    config: { OWNER_NUMBER: '+254712345678' },
    db,
    sock: fakeSock(),
    fromMe: false,
    command: 'statusdiag',
    reply: async (text) => { replies.push(text); },
    logger,
  };
}

test('statusdiag reports toggles, last event, last view/react, and counts', async () => {
  statusHandler._resetForTests();
  const db = stubDb(
    { autoviewstatus: true, autoreactstatus: true, outofview: true, autodeletestatus: true },
    { autoreact_emoji: '🔥', outofview_delay_ms: 45000 },
  );
  // Seed the record with one real viewed + reacted status.
  await statusHandler.handleStatusMessage(
    fakeSock(),
    statusMsg({ id: 's-9', sender: '254711111111@s.whatsapp.net' }),
    { db, logger, outOfViewDelayMs: 0 },
  );

  const replies = [];
  await statusdiag.execute(ownerCtx(db, replies));
  assert.equal(replies.length, 1);
  const text = replies[0];
  assert.match(text, /Status diagnostics/);
  assert.match(text, /Auto-view status: ON/);
  assert.match(text, /Auto-react status: ON.*🔥/);
  assert.match(text, /Out-of-view.*ON.*45s/);
  assert.match(text, /Auto-delete own status: ON/);
  assert.match(text, /254711111111@s\.whatsapp\.net/);
  assert.match(text, /s-9/);
  assert.match(text, /Last view:.*viewed/);
  assert.match(text, /Last react:.*🔥.*reacted/);
  assert.match(text, /seen: 1 · viewed: 1 · reacted: 1 · skipped: 0/);
});

test('statusdiag with no event since boot says so and shows defaults', async () => {
  statusHandler._resetForTests();
  const db = stubDb({}, {});
  const replies = [];
  await statusdiag.execute(ownerCtx(db, replies));
  assert.equal(replies.length, 1);
  const text = replies[0];
  assert.match(text, /Auto-view status: ON/);
  assert.match(text, /Auto-react status: OFF/);
  assert.match(text, /Out-of-view.*OFF/);
  assert.match(text, /Last status event: none since boot/);
  assert.match(text, /Last view: none yet/);
  assert.match(text, /Last react: none yet/);
  assert.match(text, /seen: 0 · viewed: 0 · reacted: 0 · skipped: 0/);
});

test('statusdiag refuses non-owners', async () => {
  statusHandler._resetForTests();
  const db = stubDb({}, {});
  const replies = [];
  const ctx = ownerCtx(db, replies);
  ctx.sender = '254799999999@s.whatsapp.net'; // not the configured owner
  await statusdiag.execute(ctx);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Only the bot owner/);
});
