'use strict';

/**
 * tests/owner-everywhere.test.js — ARIES MD 1.0.7 (Fix 4)
 * Owner detection works everywhere on the linked account, not only in
 * the owner's DM with the bot (RIOT: isOwnerEvent = fromMe, me-sets,
 * _anOwner — reimplemented in ARIES's own modules).
 *   - owner command from the owner in a group (participant = owner LID) passes
 *   - owner command sent fromMe in another DM passes (any device, any chat)
 *   - a non-owner in a group is denied
 *   - no-owner-configured still denies everyone (safety rule unchanged)
 *   - self-healing: a fromMe message persists the detected owner from
 *     the live socket identity when nothing is stored yet
 *   - .owner diagnostics name how the sender matched (phone / LID / fromMe)
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const permissions = require('../lib/permissions');
const ownerAuth = require('../auth/owner');
const commandHandler = require('../lib/commandHandler');
const pluginLoader = require('../lib/pluginLoader');

// The command handler dispatches through the loader: load once so
// .checkupdate resolves (as in tests/viewonce-trigger.test.js).
pluginLoader.load();

const OWNER_DIGITS = '254712345678';
const OWNER_LID = '987654321098';
const OWNER_PHONE_JID = `${OWNER_DIGITS}@s.whatsapp.net`;
const OWNER_LID_JID = `${OWNER_LID}@lid`;
const STRANGER = '254799999999@s.whatsapp.net';
const GROUP = '120363012345678@g.us';

function stubDb(detected) {
  let stored = detected || null;
  return {
    getDetectedOwner: () => stored,
    setDetectedOwner: (digits, lid) => {
      stored = { digits, lid: lid || null, source: 'detected' };
      return stored;
    },
    get: () => null,
    _stored: () => stored,
  };
}

const CONFIG = { OWNER_NUMBER: '', PREFIX: '.' };
const DETECTED = { digits: OWNER_DIGITS, lid: OWNER_LID, source: 'detected' };

function ownerSock() {
  return {
    user: { id: OWNER_PHONE_JID, lid: OWNER_LID_JID },
    sendMessage: async () => ({}),
  };
}

/** Run .checkupdate through the real command handler; it replies with
 * the setup instructions when no update source is configured, so the
 * reply tells us whether the owner gate passed (setup text) or denied
 * (owner-only text) — without touching the network. */
async function runCheckupdate({ msg, config, db, sock }) {
  const replies = [];
  const capturingSock = {
    ...(sock || {}),
    user: sock && sock.user,
    sendMessage: async (jid, content) => {
      replies.push(typeof content === 'string' ? content : content.text || JSON.stringify(content));
      return {};
    },
  };
  await commandHandler.handleMessage(capturingSock, msg, { config: config || CONFIG, db });
  return replies;
}

function cmdMsg(text, key) {
  return {
    key: { remoteJid: GROUP, id: 'm-cmd', fromMe: false, ...(key || {}) },
    message: { conversation: text },
  };
}

// --- unit: fromMe ----------------------------------------------------------

test('fromMe counts as the owner when an owner identity exists (detected)', () => {
  const db = stubDb(DETECTED);
  // Sender JID is a stranger's DM peer — but the message is fromMe.
  assert.equal(permissions.isOwner(STRANGER, CONFIG, db, null, { fromMe: true }), true);
  assert.equal(permissions.matchOwner(STRANGER, CONFIG, db, null, { fromMe: true }).via, 'fromMe');
});

test('fromMe counts as the owner when only the live socket identity exists', () => {
  const db = stubDb(null);
  assert.equal(permissions.isOwner(STRANGER, CONFIG, db, ownerSock(), { fromMe: true }), true);
});

test('fromMe alone grants nothing when NO owner can be resolved at all', () => {
  const db = stubDb(null);
  const bareSock = { sendMessage: async () => ({}) }; // no .user
  assert.equal(permissions.isOwner(STRANGER, CONFIG, db, bareSock, { fromMe: true }), false);
  assert.equal(permissions.isOwner(STRANGER, CONFIG, db, null, { fromMe: true }), false);
  const res = permissions.requireOwner(STRANGER, CONFIG, db, bareSock, { fromMe: true });
  assert.equal(res.ok, false);
  assert.match(res.reason, /No owner is set yet/);
});

test('matchOwner prefers the concrete identity (phone / LID) over fromMe', () => {
  const db = stubDb(DETECTED);
  assert.equal(permissions.matchOwner(OWNER_PHONE_JID, CONFIG, db, null, { fromMe: true }).via, 'phone');
  assert.equal(permissions.matchOwner(OWNER_LID_JID, CONFIG, db, null, { fromMe: true }).via, 'lid');
  assert.equal(permissions.matchOwner(STRANGER, CONFIG, db, null, { fromMe: false }).via, null);
});

test('participantAlt / remoteJidAlt identities also match the owner', () => {
  const db = stubDb(DETECTED);
  assert.equal(
    permissions.isOwner(STRANGER, CONFIG, db, null, { altJids: [OWNER_LID_JID] }),
    true
  );
});

// --- integration: command handler in any chat ------------------------------

test('owner command from the owner in a group (participant = owner LID) passes', async () => {
  const db = stubDb(DETECTED);
  const replies = await runCheckupdate({
    msg: cmdMsg('.checkupdate', { remoteJid: GROUP, participant: OWNER_LID_JID }),
    db,
    sock: ownerSock(),
  });
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Self-update is not set up yet/);
  assert.doesNotMatch(replies[0], /bot owner only/);
});

test('owner command sent fromMe in another DM passes', async () => {
  const db = stubDb(DETECTED);
  const replies = await runCheckupdate({
    msg: cmdMsg('.checkupdate', { remoteJid: STRANGER, fromMe: true }),
    db,
    sock: ownerSock(),
  });
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Self-update is not set up yet/);
  assert.doesNotMatch(replies[0], /bot owner only/);
});

test('a non-owner in a group is denied', async () => {
  const db = stubDb(DETECTED);
  const replies = await runCheckupdate({
    msg: cmdMsg('.checkupdate', { remoteJid: GROUP, participant: STRANGER }),
    db,
    sock: ownerSock(),
  });
  assert.equal(replies.length, 1);
  // 1.0.8: in menu appearance 2 the denial is a command reply, so it is
  // delivered as a themed Rich card (document fallback in this stub
  // socket) whose caption/body carries the denial text — the denial
  // itself is unchanged, only the delivery. Match the text inside the
  // carded payload rather than the raw string.
  assert.match(String(replies[0]), /This command is for the bot owner only\./);
});

test('no-owner-configured still denies everyone (group + DM + fromMe)', async () => {
  const db = stubDb(null);
  const bareSock = { sendMessage: async () => ({}) };
  for (const key of [
    { remoteJid: GROUP, participant: STRANGER },
    { remoteJid: STRANGER, fromMe: false },
    { remoteJid: STRANGER, fromMe: true },
  ]) {
    const replies = await runCheckupdate({ msg: cmdMsg('.checkupdate', key), db, sock: bareSock });
    assert.equal(replies.length, 1);
    assert.match(replies[0], /bot owner only|No owner is set yet/);
  }
});

test('self-healing: a fromMe message persists the detected owner from the live socket', async () => {
  const db = stubDb(null);
  assert.equal(db._stored(), null);
  const replies = await runCheckupdate({
    msg: cmdMsg('.checkupdate', { remoteJid: STRANGER, fromMe: true }),
    db,
    sock: ownerSock(),
  });
  assert.match(replies[0], /Self-update is not set up yet/);
  const stored = db._stored();
  assert.ok(stored, 'detected owner should have been persisted');
  assert.equal(stored.digits, OWNER_DIGITS);
  assert.equal(stored.lid, OWNER_LID);
  // …and the next check now matches by phone digits too.
  assert.equal(permissions.isOwner(OWNER_PHONE_JID, CONFIG, db, null), true);
});

test('self-healing never overwrites a configured env owner', () => {
  const db = stubDb(null);
  const cfg = { OWNER_NUMBER: '254700000001', PREFIX: '.' };
  const ok = commandHandler.maybePersistDetectedOwner(ownerSock(), cfg, db);
  assert.equal(ok, false);
  assert.equal(db._stored(), null);
  assert.equal(ownerAuth.resolveEffectiveOwner(cfg, db).digits, '254700000001');
});

// --- .owner diagnostics ----------------------------------------------------

test('.owner diagnostics name how the sender matched (phone / LID / fromMe)', async () => {
  const plugin = require('../plugins/commands/owner');
  async function runOwner(sender, fromMe) {
    const replies = [];
    const sock = {
      ...ownerSock(),
      sendMessage: async (jid, content) => {
        if (content && content.text) replies.push(content.text);
        return {};
      },
    };
    await plugin.execute({
      sender,
      fromMe: !!fromMe,
      msg: { key: { participantAlt: null, remoteJidAlt: null } },
      chatId: sender,
      sock,
      config: CONFIG,
      db: stubDb(DETECTED),
      reply: async (t) => replies.push(t),
    });
    return replies.join('\n');
  }
  assert.match(await runOwner(OWNER_PHONE_JID, false), /Matched by: phone number/);
  assert.match(await runOwner(OWNER_LID_JID, false), /Matched by: LID/);
  assert.match(await runOwner(STRANGER, true), /Matched by: sent from your linked account/);
  assert.match(await runOwner(STRANGER, false), /Matched by: no match/);
});
