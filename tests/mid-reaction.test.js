'use strict';
/** 1.0.11 mid1-mid6 spacers, calibrated + adjustable count in 1.0.12.
 * Live 2026-12-18: 14 Braille blanks wrapped the reaction (heart alone
 * in the middle, name on the next line), so defaults are halved-ish and
 * .autoreact on mid1:5 tunes the count with no new build.
 * The spacers live in lib/statusHandler.js as explicit escapes and only
 * the mode keyword is stored, so copy-paste and trim() cannot eat them.
 * Which spacer WhatsApp honours on a phone is a live test, not a unit test.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const sh = require('../lib/statusHandler');
const autoReact = require('../plugins/settings/autoreactstatus');

const BASE = '\u2727\u1D00\u029F\u1D0D\u1D07\u1D07\u0280\u2727'; // ✧ᴀʟᴍᴇᴇʀ✧ (1.0.13: black hearts removed, name only)
const EXPECTED = {
  mid1: '\u2727' + '\u2800'.repeat(7) + BASE,
  mid2: '\u2727' + '\u3164'.repeat(4) + BASE,
  mid3: '\u2727' + '\u2003'.repeat(4) + BASE,
  mid4: '\u2727' + '\u00A0'.repeat(7) + BASE,
  mid5: '\u2B1B'.repeat(2) + BASE,
  mid6: '\u2508'.repeat(4) + BASE,
};
const SPACERS = { mid1: [0x2800, 7], mid2: [0x3164, 4], mid3: [0x2003, 4], mid4: [0x00A0, 7], mid5: [0x2B1B, 2], mid6: [0x2508, 4] };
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

test('base is the exact small design and each mid mode has exact code points/counts', () => {
  assert.equal(sh.ALMEER_REACTION_SMALL, BASE);
  // 1.0.13: no black heart anywhere in the built-in mid default.
  assert.ok(![...BASE].some((c) => c.codePointAt(0) === 0x1F5A4));
  for (const v of Object.values(sh.MID_REACTIONS)) assert.ok(!v.includes('\u{1F5A4}'));
  assert.deepEqual(Object.keys(sh.MID_REACTIONS).sort(), ['mid1', 'mid2', 'mid3', 'mid4', 'mid5', 'mid6']);
  for (const [mode, expected] of Object.entries(EXPECTED)) {
    assert.equal(sh.MID_REACTIONS[mode], expected, mode);
    const [cp, count] = SPACERS[mode];
    const points = [...sh.MID_REACTIONS[mode]].map((c) => c.codePointAt(0));
    assert.equal(points.filter((p) => p === cp).length, count, mode + ' spacer count');
    assert.ok(sh.MID_REACTIONS[mode].endsWith(BASE), mode + ' ends with base');
  }
  // mid1-mid4: visible anchor first, so the blanks are internal, never leading.
  for (const mode of ['mid1', 'mid2', 'mid3', 'mid4']) assert.equal([...sh.MID_REACTIONS[mode]][0], '\u2727');
});

test('.autoreact on midN stores only the keyword and pickEmoji returns it untrimmed', async () => {
  for (const mode of Object.keys(EXPECTED)) {
    const db = makeDb({}, { autoreact_default: '🖤' });
    await autoReact.execute(ctxFor(db, 'autoreact', ['on', mode]));
    assert.equal(db.toggles.autoreactstatus, true);
    assert.equal(db.values.autoreact_mode, mode);
    assert.equal(sh.pickEmoji(db), EXPECTED[mode]);
    assert.equal(sh.reactionDisplay(db), EXPECTED[mode]);
  }
  // NBSP / em space would die under trim() if they were leading or trimmed here.
  assert.ok(EXPECTED.mid3.includes('\u2003'.repeat(4)));
  assert.ok(EXPECTED.mid4.includes('\u00A0'.repeat(7)));
  const db = makeDb();
  await autoReact.execute(ctxFor(db, 'reactmode', ['mid5']));
  assert.equal(sh.pickEmoji(db), EXPECTED.mid5);
});

test('mock socket receives the exact spacer string (mid1, mid3, mid5)', async () => {
  for (const mode of ['mid1', 'mid3', 'mid5']) {
    sh._resetForTests();
    const sent = [];
    const sock = {
      readMessages: async () => {},
      sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); },
    };
    const db = makeDb({ autoviewstatus: true, autoreactstatus: true }, { autoreact_mode: mode });
    const out = await sh.handleStatusMessage(sock, {
      key: { remoteJid: 'status@broadcast', id: 'mid-' + mode, participant: '254711111111@s.whatsapp.net', fromMe: false },
      participant: '254711111111@s.whatsapp.net',
      message: { imageMessage: { caption: 'x' } },
    }, { db, logger });
    assert.equal(out.reacted, EXPECTED[mode], mode);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, 'status@broadcast');
    assert.equal(sent[0].content.react.text, EXPECTED[mode], mode + ' exact sendMessage text');
    assert.equal((await sh.getStatusReport(db)).toggles.autoreactMode, mode);
  }
});

test('default and existing modes are unchanged by mid1-mid6', async () => {
  assert.equal(sh.pickEmoji(makeDb()), sh.ALMEER_REACTION);
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'almeer' })), sh.ALMEER_REACTION);
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'almeer1' })), sh.ALMEER_REACTION_ONE_LINE);
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_default: '💜' })), '💜');
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'multiple', autoreact_list: ['🔥'] })), '🔥');
  const db = makeDb();
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid9'])); // not a mode: plain custom text, as before
  assert.equal(sh.pickEmoji(db), 'mid9');
});

test('owner writes the name himself: verbatim after the spacer, survives in the store', async () => {
  const db = makeDb();
  // Exact example from the owner, plus a name with a typed space.
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid1', BASE]));
  assert.equal(db.values.autoreact_mid_text, BASE);
  assert.equal(sh.pickEmoji(db), EXPECTED.mid1);
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid1', '✠ALMEER', 'MD✠']));
  assert.equal(db.values.autoreact_mid_text, '✠ALMEER MD✠');
  assert.equal(sh.pickEmoji(db), sh.MID_PREFIXES.mid1 + '✠ALMEER MD✠');
  // Nothing added around his text beyond the anchor+spacer.
  assert.ok(sh.pickEmoji(db).endsWith('✠ALMEER MD✠'));
  assert.equal(sh.pickEmoji(db).slice(sh.MID_PREFIXES.mid1.length), '✠ALMEER MD✠');
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid6', 'ᴀʟᴍᴇᴇʀ']));
  assert.equal(sh.pickEmoji(db), sh.MID_PREFIXES.mid6 + 'ᴀʟᴍᴇᴇʀ');
  // No text = default small design again (custom text cleared).
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid6']));
  assert.equal(db.values.autoreact_mid_text, '');
  assert.equal(sh.pickEmoji(db), EXPECTED.mid6);
});

test('mock socket receives owner-written text byte-for-byte (mid1 and mid6)', async () => {
  for (const [mode, text] of [['mid1', '🖤ALMEER🖤'], ['mid6', '✧ MY NAME ✧']]) {
    sh._resetForTests();
    const sent = [];
    const sock = { readMessages: async () => {}, sendMessage: async (jid, content) => sent.push({ jid, content }) };
    const db = makeDb({ autoviewstatus: true, autoreactstatus: true });
    await autoReact.execute(ctxFor(db, 'autoreact', ['on', mode, ...text.split(' ')]));
    const out = await sh.handleStatusMessage(sock, {
      key: { remoteJid: 'status@broadcast', id: 'custom-' + mode, participant: '254711111111@s.whatsapp.net', fromMe: false },
      participant: '254711111111@s.whatsapp.net',
      message: { imageMessage: { caption: 'x' } },
    }, { db, logger });
    assert.equal(out.reacted, sh.MID_PREFIXES[mode] + text, mode);
    assert.equal(sent[0].content.react.text, sh.MID_PREFIXES[mode] + text, mode);
    assert.deepEqual([...sent[0].content.react.text].map((c) => c.codePointAt(0)),
      [...(sh.MID_PREFIXES[mode] + text)].map((c) => c.codePointAt(0)));
  }
});

test('1.0.12 count override: mid1:5 and mid6:3 exact, stored keyword+count, 0 and 30 allowed', async () => {
  const db = makeDb();
  const ctx = ctxFor(db, 'autoreact', ['on', 'mid1:5']);
  await autoReact.execute(ctx);
  assert.equal(db.values.autoreact_mode, 'mid1');
  assert.equal(db.values.autoreact_mid_count, 5);
  assert.equal(sh.pickEmoji(db), '\u2727' + '\u2800'.repeat(5) + BASE);
  assert.match(ctx.replies[0], /MID1 x5/);
  assert.match(ctx.replies[0], /wraps the name/);
  assert.equal((await sh.getStatusReport(db)).toggles.autoreactMidCount, 5);

  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid6:3']));
  assert.equal(db.values.autoreact_mode, 'mid6');
  assert.equal(db.values.autoreact_mid_count, 3);
  assert.equal(sh.pickEmoji(db), '\u2508'.repeat(3) + BASE);

  // 0 is a real count (anchor only), 30 is the ceiling, case-insensitive.
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'MID1:0']));
  assert.equal(db.values.autoreact_mid_count, 0);
  assert.equal(sh.pickEmoji(db), '\u2727' + BASE);
  assert.equal((await sh.getStatusReport(db)).toggles.autoreactMidCount, 0);
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid4:30']));
  assert.equal(sh.pickEmoji(db), '\u2727' + '\u00A0'.repeat(30) + BASE);

  // No count = calibrated default again, stored count cleared.
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid1']));
  assert.equal(db.values.autoreact_mid_count, '');
  assert.equal(sh.pickEmoji(db), EXPECTED.mid1);
  assert.equal((await sh.getStatusReport(db)).toggles.autoreactMidCount, 7);
  // reactmode takes a count too; non-mid modes report no count.
  await autoReact.execute(ctxFor(db, 'reactmode', ['mid5:1']));
  assert.equal(sh.pickEmoji(db), '\u2B1B' + BASE);
  await autoReact.execute(ctxFor(db, 'reactmode', ['almeer']));
  assert.equal((await sh.getStatusReport(db)).toggles.autoreactMidCount, null);
});

test('1.0.12 custom name + count byte-for-byte; tuning count alone keeps his name', async () => {
  const db = makeDb({ autoviewstatus: true, autoreactstatus: true });
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid1:5', '✠ALMEER', 'MD✠']));
  assert.equal(db.values.autoreact_mid_text, '✠ALMEER MD✠');
  const wanted = '\u2727' + '\u2800'.repeat(5) + '✠ALMEER MD✠';
  assert.equal(sh.pickEmoji(db), wanted);
  assert.deepEqual([...sh.pickEmoji(db)].map((c) => c.codePointAt(0)),
    [...wanted].map((c) => c.codePointAt(0)));
  // Mock socket receives exactly that string.
  sh._resetForTests();
  const sent = [];
  const sock = { readMessages: async () => {}, sendMessage: async (jid, content) => sent.push({ jid, content }) };
  const out = await sh.handleStatusMessage(sock, {
    key: { remoteJid: 'status@broadcast', id: 'mid-count-custom', participant: '254711111111@s.whatsapp.net', fromMe: false },
    participant: '254711111111@s.whatsapp.net',
    message: { imageMessage: { caption: 'x' } },
  }, { db, logger });
  assert.equal(out.reacted, wanted);
  assert.equal(sent[0].content.react.text, wanted);
  // Changing only the number keeps the saved name (no retyping to tune).
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid1:3']));
  assert.equal(db.values.autoreact_mid_text, '✠ALMEER MD✠');
  assert.equal(sh.pickEmoji(db), '\u2727' + '\u2800'.repeat(3) + '✠ALMEER MD✠');
  // No name and no count still clears back to the small design.
  await autoReact.execute(ctxFor(db, 'autoreact', ['on', 'mid1']));
  assert.equal(sh.pickEmoji(db), EXPECTED.mid1);
});

test('1.0.12 out-of-range / malformed counts are rejected clearly, nothing changes', async () => {
  for (const bad of ['mid1:31', 'mid1:100', 'mid1:-1', 'mid1:abc', 'mid1:5.5', 'mid1:', 'mid6:999']) {
    const db = makeDb({ autoreactstatus: false }, { autoreact_mode: 'almeer1', autoreact_mid_count: 4 });
    const ctx = ctxFor(db, 'autoreact', ['on', bad, 'MYNAME']);
    await autoReact.execute(ctx);
    assert.match(ctx.replies[0], /Nothing changed/, bad);
    assert.match(ctx.replies[0], /0 to 30/, bad);
    assert.equal(db.values.autoreact_mode, 'almeer1', bad);
    assert.equal(db.values.autoreact_mid_count, 4, bad);
    assert.equal(db.toggles.autoreactstatus, false, bad + ' toggle untouched');
    assert.equal(sh.pickEmoji(db), sh.ALMEER_REACTION_ONE_LINE);
  }
  const db = makeDb({}, { autoreact_mode: 'mid2' });
  const ctx = ctxFor(db, 'reactmode', ['mid2:31']);
  await autoReact.execute(ctx);
  assert.match(ctx.replies[0], /Nothing changed/);
  assert.equal(db.values.autoreact_mode, 'mid2');
  // Parser itself, and a corrupt stored count falls back to the default.
  assert.deepEqual(sh.parseMidSpec('mid3'), { mode: 'mid3', count: null });
  assert.deepEqual(sh.parseMidSpec('mid3:0'), { mode: 'mid3', count: 0 });
  assert.equal(sh.parseMidSpec('mid7:5'), null);
  assert.equal(sh.parseMidSpec('🔥'), null);
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'mid1', autoreact_mid_count: 'banana' })), EXPECTED.mid1);
  assert.equal(sh.pickEmoji(makeDb({}, { autoreact_mode: 'mid1', autoreact_mid_count: 99 })), EXPECTED.mid1);
});
