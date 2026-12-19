'use strict';
/** tests/lab.test.js — ARIES MD 1.0.14 LAB: registration, payload shapes
 *  against a mock socket, safe audiences, honest errors, capture redaction.
 *  No network: every "send" is recorded, nothing leaves the process. */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const lab = require('../plugins/lab/lab');
const capture = require('../lib/labCapture');
const responses = require('../lib/labResponses');
const { WAVEFORM, phoneJid } = lab._internals;

const ME = '254700000001@s.whatsapp.net';
const TESTER = '254700000002';

function makeCtx(command, opts) {
  opts = opts || {};
  const sent = [];
  const replies = [];
  let n = 0;
  const sock = {
    user: { id: '254700000001:5@s.whatsapp.net' },
    sendMessage: async (jid, content, options) => {
      if (opts.failOn && opts.failOn(jid, content, options, sent.length)) {
        const e = new Error('bad-request from server'); e.statusCode = 400; throw e;
      }
      const msg = { key: { id: `LAB${++n}`, remoteJid: jid }, message: opts.sentMessage || {} };
      sent.push({ jid, content, options, msg });
      return msg;
    },
    updateMemberLabel: async (jid, label) => { sent.push({ label: { jid, label } }); return 'ok'; },
    relayMessage: async (jid, message, options) => {
      if (opts.failRelay) { const e = new Error('relay refused'); e.statusCode = 400; throw e; }
      sent.push({ relay: { jid, message, options } }); return options.messageId;
    },
    sendGroupHistory: async (jid, receivers, messages, options) => {
      sent.push({ history: { jid, receivers, messages, options } });
      if (opts.historyError) throw opts.historyError;
      return opts.historyResult || {
        bundle: { key: { id: 'BUNDLE1' } }, notice: { key: { id: 'NOTICE1' } },
        noticeError: null, sharedMessageKeys: messages.map((m) => m.key),
      };
    },
    fetchAccountReachoutTimelock: async () => {
      if (opts.lockError) throw opts.lockError;
      return opts.lock !== undefined ? opts.lock : { isActive: false, enforcementType: 'DEFAULT' };
    },
    fetchNewChatMessageCap: async () => {
      if (opts.capError) throw opts.capError;
      return opts.cap !== undefined ? opts.cap : {};
    },
    groupMetadata: async (jid) => ({ id: jid, participants: [{ id: ME }, { id: `${TESTER}@s.whatsapp.net` }] }),
  };
  return {
    ctx: {
      sock, command, chatId: opts.chatId || ME, isGroup: !!opts.isGroup,
      args: opts.args || [], text: (opts.args || []).join(' '),
      sender: ME, fromMe: true, config: {}, db: null, prefix: '.',
      logger: { error: () => {} },
      reply: async (text, o) => { replies.push({ text: String(text), opts: o }); },
    },
    sent, replies,
  };
}
const run = async (command, opts) => { const h = makeCtx(command, opts); await lab.execute(h.ctx); return h; };
const lastReply = (h) => h.replies[h.replies.length - 1].text;

test('lab registers owner-only, category lab, all 27 commands, plain replies', async () => {
  assert.equal(lab.ownerOnly, true);
  assert.equal(lab.category, 'lab');
  assert.deepEqual([...lab.commands].sort(), ['accounthealth', 'addresstest', 'albumtest',
    'cardtest', 'channelstats', 'channelstatuscapture', 'closefriendstest', 'collage', 'copytest',
    'covertest', 'datepoll', 'eventtest', 'groupstatus', 'imagepoll', 'lab', 'labcapture', 'livetest',
    'loctest', 'mentionstatus', 'sharehistory', 'sheettest', 'statusdiary', 'statuslinktest',
    'statustest', 'statusviewers', 'tagtest', 'waveart']);
  const h = await run('lab');
  assert.equal(h.sent.length, 0);
  assert.match(lastReply(h), /ARIES MD LAB/);
  assert.match(lastReply(h), /\.labcapture/);
  assert.ok(h.replies.every((r) => r.opts && r.opts.plain === true), 'lab replies are never Rich cards');
});

test('loader finds the lab with no duplicates and the menu puts Lab last', () => {
  const loader = require('../lib/pluginLoader');
  loader.load();
  for (const c of lab.commands) {
    const entry = loader.getCommand(c);
    assert.ok(entry, `.${c} registered`);
    assert.equal(entry.ownerOnly, true, `.${c} owner only`);
    assert.equal(entry.category, 'lab');
  }
  const menu = require('../plugins/commands/menu');
  const cats = menu.buildMenuCategories();
  assert.deepEqual(cats.map((c) => c.name).slice(0, 8),
    ['General', 'Download', 'Group', 'AI', 'Status', 'Owner', 'Channel', 'Rich HTML']);
  const labCat = cats.find((c) => c.name === 'Lab');
  // 20 lab tests (13 from 1.0.14 + 7 Phase 1 in 1.0.22) + the 5 CALLS
  // commands (.addkey, .callassistant, .callallow, .callblock, .calldiag).
  assert.ok(labCat && labCat.commands.length === 65); // 32 before + 33 FULL (1.0.26)
  assert.equal(menu.TEXT_CATEGORY_TITLES.Lab, '✠ 𝕷𝖆𝖇:');
});

test('assets are real files: PNG/JPEG/PDF/Ogg signatures', () => {
  const dir = path.join(__dirname, '..', 'assets', 'lab');
  const head = (f, n) => fs.readFileSync(path.join(dir, f)).subarray(0, n);
  for (const f of ['lab-a.png', 'lab-b.png', 'lab-c.png']) {
    assert.deepEqual([...head(f, 8)], [137, 80, 78, 71, 13, 10, 26, 10], f);
  }
  for (const f of ['almeer-cover.jpg', 'almeer-status.jpg', 'almeer-thumb.jpg']) {
    assert.deepEqual([...head(f, 3)], [0xff, 0xd8, 0xff], f);
  }
  assert.equal(head('ALMEER-LAB-GUIDE.pdf', 5).toString(), '%PDF-');
  assert.equal(head('lab-tone.ogg', 4).toString(), 'OggS');
});

test('waveform is 64 bars, 0-100; waveart sends real ogg ptt', async () => {
  assert.equal(WAVEFORM.length, 64);
  assert.ok([...WAVEFORM].every((v) => v >= 0 && v <= 100));
  const h = await run('waveart');
  const c = h.sent[0].content;
  assert.equal(h.sent[0].jid, ME);
  assert.equal(c.ptt, true);
  assert.equal(c.seconds, 3);
  assert.equal(c.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(c.waveform.length, 64);
  assert.equal(c.audio.subarray(0, 4).toString(), 'OggS');
});

test('groupstatus refuses outside a group, sends groupStatus:true inside', async () => {
  const dm = await run('groupstatus', { args: ['hi'] });
  assert.equal(dm.sent.length, 0);
  assert.match(lastReply(dm), /only works inside a group/);
  const g = await run('groupstatus', { args: ['hello', 'lab'], chatId: '123@g.us', isGroup: true });
  assert.equal(g.sent[0].jid, '123@g.us');
  assert.deepEqual(g.sent[0].content, { text: 'hello lab' });
  assert.equal(g.sent[0].options.groupStatus, true);
  const img = await run('groupstatus', { args: ['image'], chatId: '123@g.us', isGroup: true });
  assert.ok(Buffer.isBuffer(img.sent[0].content.image));
  assert.equal(img.sent[0].options.groupStatus, true);
});

test('status audience is you only by default, +1 named tester, never more', async () => {
  const solo = await run('statustest', { args: ['color'] });
  assert.equal(solo.sent[0].jid, 'status@broadcast');
  assert.deepEqual(solo.sent[0].options.statusJidList, [ME]);
  assert.equal(solo.sent[0].options.backgroundColor, '#7C3AED');
  assert.equal(solo.sent[0].options.font, 6);
  assert.match(lastReply(solo), /audience 1 \(you only/);

  const duo = await run('statustest', { args: ['audio', TESTER] });
  assert.deepEqual(duo.sent[0].options.statusJidList, [ME, `${TESTER}@s.whatsapp.net`]);
  assert.equal(duo.sent[0].content.ptt, true);
  assert.equal(duo.sent[0].options.backgroundColor, '#7C3AED');
  assert.match(lastReply(duo), /audience 2/);
  assert.ok(!lastReply(duo).includes(TESTER), 'full number is masked in replies');
  assert.equal(phoneJid('hello'), null);
  assert.equal(phoneJid('123'), null);
});

test('mentionstatus: person in audience, group mention adds nobody', async () => {
  const p = await run('mentionstatus', { args: [TESTER] });
  assert.deepEqual(p.sent[0].options.statusMentions, [`${TESTER}@s.whatsapp.net`]);
  assert.ok(p.sent[0].options.statusJidList.includes(`${TESTER}@s.whatsapp.net`));
  const g = await run('mentionstatus', { chatId: '123@g.us', isGroup: true });
  assert.deepEqual(g.sent[0].options.statusMentions, ['123@g.us']);
  assert.deepEqual(g.sent[0].options.statusJidList, [ME], 'group members never added');
  const none = await run('mentionstatus');
  assert.equal(none.sent.length, 0);
});

test('imagepoll: sha256 hashes in order, MEDIA_POLL children captioned as values', async () => {
  const h = await run('imagepoll');
  assert.equal(h.sent.length, 4);
  const poll = h.sent[0].content.poll;
  assert.equal(poll.contentType, 'IMAGE');
  assert.equal(poll.selectableCount, 1);
  assert.deepEqual(poll.values, ['Violet', 'Teal', 'Ember']);
  h.sent.slice(1).forEach((s, i) => {
    assert.equal(s.content.caption, poll.values[i]);
    assert.equal(s.content.association.type, 'MEDIA_POLL');
    assert.equal(s.content.association.parent, h.sent[0].msg);
    assert.ok(crypto.createHash('sha256').update(s.content.image).digest().equals(poll.optionImageHashes[i]));
  });
});

test('album, cover, cards, copy, event shapes', async () => {
  const a = await run('albumtest');
  assert.deepEqual(a.sent[0].content, { album: { expectedImageCount: 3, expectedVideoCount: 0 } });
  assert.ok(a.sent.slice(1).every((s) => s.content.association.type === 'MEDIA_ALBUM'
    && s.content.association.parent === a.sent[0].msg));

  const c = await run('covertest');
  const d = c.sent[0].content;
  assert.equal(d.mimetype, 'application/pdf');
  assert.equal(d.pageCount, 1);
  assert.equal(d.document.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual([...d.jpegThumbnail.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.equal(d.thumbnailWidth, 240);

  const cards = await run('cardtest');
  const car = cards.sent[0].content.interactive.carousel;
  assert.equal(car.cardType, 1);
  assert.equal(car.cards.length, 3);
  assert.ok(car.cards.every((x) => Buffer.isBuffer(x.header.image)
    && x.buttons.every((b) => b.type === 'quick_reply')), 'button types never mixed');

  const copy = await run('copytest');
  assert.deepEqual(copy.sent[0].content.interactive.nativeFlow.buttons,
    [{ type: 'cta_copy', text: 'Copy', code: '✧ᴀʟᴍᴇᴇʀ✧' }]);

  const ev = await run('eventtest', { sentMessage: { eventMessage: { joinLink: 'https://call.whatsapp.com/video/undefined' } } });
  const e = ev.sent[0].content.event;
  assert.ok(e.startDate instanceof Date && e.endDate > e.startDate);
  assert.equal(e.call, 'video');
  assert.equal(e.extraGuestsAllowed, true);
  assert.equal(e.location.name, 'Nairobi');
  assert.match(lastReply(ev), /BROKEN/, 'a token-less call link is called out, not hidden');
});

test('tagtest is group-only, own tag, capped at 30 characters', async () => {
  assert.equal((await run('tagtest')).sent.length, 0);
  const g = await run('tagtest', { chatId: '123@g.us', isGroup: true });
  assert.deepEqual(g.sent[0].label, { jid: '123@g.us', label: '✧ᴀʟᴍᴇᴇʀ✧' });
  const long = await run('tagtest', { chatId: '123@g.us', isGroup: true, args: ['x'.repeat(50)] });
  assert.equal(Array.from(long.sent[0].label.label).length, 30);
});

test('status poll is a labelled experiment; refusal prints the exact error', async () => {
  const h = await run('statustest', { args: ['poll', TESTER] });
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].content.association.type, 'STATUS_POLL');
  assert.equal(h.sent[1].content.association.parent, h.sent[0].msg);
  assert.deepEqual(h.sent[1].options.statusJidList, h.sent[0].options.statusJidList,
    'audience repeated on the child');
  assert.match(lastReply(h), /EXPERIMENT/);

  const refused = await run('statustest', { args: ['poll'], failOn: (j, c) => !!c.poll });
  assert.match(lastReply(refused), /REFUSED/);
  assert.match(lastReply(refused), /bad-request from server · statusCode 400/);

  const boom = await run('albumtest', { failOn: () => true });
  assert.match(lastReply(boom), /Exact error: bad-request from server/);
});

test('question / Add Yours send nothing fake and arm capture', async () => {
  for (const mode of ['question', 'addyours']) {
    capture.setEnabled(false); capture.clear();
    const h = await run('statustest', { args: [mode] });
    assert.equal(h.sent.length, 0, `${mode} posts nothing`);
    assert.equal(capture.isEnabled(), true);
    assert.match(lastReply(h), /NOT sent/);
  }
  capture.setEnabled(false); capture.clear();
});

test('capture: off by default, redacts secrets, skips ordinary chats, never throws', () => {
  capture.setEnabled(false); capture.clear();
  const statusPoll = {
    key: { remoteJid: 'status@broadcast', participant: '254700000002@s.whatsapp.net', id: 'X1' },
    statusKind: 'personal', messageTimestamp: 1766000000,
    message: {
      messageContextInfo: {
        messageSecret: Buffer.alloc(32, 7),
        messageAssociation: { associationType: 4, parentMessageKey: { id: 'P1' }, messageIndex: 1 },
      },
      pollCreationMessage: { name: 'Which?', mediaKey: Buffer.alloc(32, 9), url: 'https://secret.example/x' },
    },
  };
  assert.equal(capture.observe(statusPoll, 'notify'), false, 'off = nothing kept');
  capture.setEnabled(true);
  assert.equal(capture.observe({ key: { remoteJid: ME }, message: { conversation: 'private chat' } }, 'notify'), false);
  assert.equal(capture.observe(statusPoll, 'notify'), true);
  assert.equal(capture.observe(null), false);
  assert.equal(capture.observe({ key: {}, message: { get boom() { throw new Error('x'); } } }), false);
  const [row] = capture.list(1);
  const json = JSON.stringify(row);
  assert.ok(!json.includes('secret.example'));
  assert.ok(!json.includes('private chat'));
  assert.match(json, /"messageSecret":"<redacted>"/);
  assert.match(json, /"mediaKey":"<redacted>"/);
  assert.equal(row.messageAssociation.associationType, 4);
  assert.equal(row.upsertType, 'notify');
  assert.ok(row.topKeys.includes('pollCreationMessage'));
  assert.deepEqual(capture.sanitise({ b: Buffer.alloc(5) }), { b: '<5b>' });
  capture.setEnabled(false); capture.clear();
  assert.equal(capture.status().stored, 0);
});

test('.labcapture show prints the sanitised shape, empty state is honest', async () => {
  capture.setEnabled(false); capture.clear();
  assert.match(lastReply(await run('labcapture', { args: ['show'] })), /Nothing kept yet/);
  await run('labcapture', { args: ['on'] });
  capture.observe({
    key: { remoteJid: 'status@broadcast', id: 'X2' },
    message: { imageMessage: { caption: 'hi', mediaKey: Buffer.alloc(32) } },
  }, 'notify');
  const h = await run('labcapture', { args: ['show', '1'] });
  assert.match(h.replies.map((r) => r.text).join('\n'), /imageMessage/);
  assert.match(h.replies.map((r) => r.text).join('\n'), /<redacted>/);
  await run('labcapture', { args: ['off'] });
  capture.clear();
});

/* ------------------------- 1.0.22 Phase 1 ------------------------- */

const groupMsg = (id, extra) => ({
  key: { id, remoteJid: '123@g.us', participant: `${TESTER}@s.whatsapp.net` },
  messageTimestamp: Math.floor(Date.now() / 1000) - 60,
  message: { conversation: `hello ${id}` },
  ...(extra || {}),
});

test('.sheettest: single_select alone, 2 sections/5 rows, arms the chat', async () => {
  responses._resetForTests();
  const h = await run('sheettest');
  const buttons = h.sent[0].content.interactive.nativeFlow.buttons;
  assert.equal(buttons.length, 1, 'CTA alone, never mixed with quick_reply');
  assert.equal(buttons[0].type, 'single_select');
  assert.equal(buttons[0].title, 'Open menu');
  assert.equal(buttons[0].sections.length, 2);
  const rows = buttons[0].sections.flatMap((x) => x.rows);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.id && r.title && r.description));
  assert.equal(new Set(rows.map((r) => r.id)).size, 5);
  assert.equal(responses.isArmed(ME, 'sheet'), true);
  assert.match(lastReply(h), /armed for 10 minutes/);
});

test('sheet tap-back: real getInteractiveResponse shape, fromMe kept, deduped, unarmed no-op', async () => {
  responses._resetForTests();
  const out = [];
  const sock = { sendMessage: async (jid, c) => { out.push({ jid, c }); return { key: { id: 'R1' } }; } };
  const tap = {
    key: { id: 'TAP1', remoteJid: ME, fromMe: true },
    message: { interactiveResponseMessage: {
      body: { text: 'Play a song' },
      nativeFlowResponseMessage: { name: 'single_select', paramsJson: JSON.stringify({ id: 'lab_sheet_play' }) },
      contextInfo: { stanzaId: 'LAB1' },
    } },
  };
  assert.equal(await responses.observe(sock, tap, { type: 'notify' }), null, 'not armed = no-op');
  assert.equal(out.length, 0);
  responses.arm(ME, 'sheet', { messageId: 'LAB1' });
  assert.equal(await responses.observe(sock, tap, { type: 'append' }), null, 'live only');
  assert.equal(await responses.observe(sock, tap, { type: 'notify' }), 'sheet');
  assert.equal(out.length, 1);
  assert.match(out[0].c.text, /You picked: lab_sheet_play/);
  assert.match(out[0].c.text, /name: single_select/);
  assert.match(out[0].c.text, /your own phone/, 'owner tapping own phone is not dropped');
  assert.equal(await responses.observe(sock, tap, { type: 'notify' }), null, 'dedupe/cooldown');
  assert.equal(out.length, 1);
  assert.equal(await responses.observe(sock, null, {}), null);
  assert.equal(await responses.observe(sock, { key: {}, message: { get x() { throw new Error('x'); } } }, {}), null);
});

test('.loctest button + location read-back; .addresstest generic long shot and exact refusal', async () => {
  responses._resetForTests();
  const h = await run('loctest');
  assert.deepEqual(h.sent[0].content.interactive.nativeFlow.buttons,
    [{ type: 'send_location', text: 'Send location' }]);
  const out = [];
  const sock = { sendMessage: async (jid, c) => { out.push(c.text); return {}; } };
  const pin = { key: { id: 'PIN1', remoteJid: ME, fromMe: true },
    message: { locationMessage: { degreesLatitude: -1.286389, degreesLongitude: 36.817223, name: 'Nairobi' } } };
  assert.equal(await responses.observe(sock, pin, { type: 'notify' }), 'location');
  assert.match(out[0], /-1\.28639, 36\.81722/);
  assert.match(out[0], /Nairobi/);

  responses._resetForTests();
  const a = await run('addresstest');
  assert.deepEqual(a.sent[0].content.interactive.nativeFlow.buttons,
    [{ name: 'address_message', params: { display_text: 'Add address', id: 'lab_address' } }],
    'generic name+params, no typed button exists in 7.2.0');
  assert.match(lastReply(a), /LONG SHOT/);
  assert.match(lastReply(a), /Do NOT type a real home address/);
  const refused = await run('addresstest', { failOn: () => true });
  assert.match(lastReply(refused), /Exact error: bad-request from server · statusCode 400/);
});

test('installed Baileys builder really accepts sheet/location/generic address buttons', async () => {
  const { buildInteractiveMessage } = require('@whiskeysockets/baileys');
  const build = (buttons) => buildInteractiveMessage(
    { body: 'x', footer: 'f', nativeFlow: { buttons } }, async () => ({}), null);
  const sheet = await build([{ type: 'single_select', title: 'Open menu', sections: lab._internals.SHEET_SECTIONS }]);
  assert.equal(sheet.nativeFlowMessage.buttons[0].name, 'single_select');
  assert.match(sheet.nativeFlowMessage.buttons[0].buttonParamsJson, /lab_sheet_play/);
  const loc = await build([{ type: 'send_location', text: 'Send location' }]);
  assert.equal(loc.nativeFlowMessage.buttons[0].name, 'send_location');
  const addr = await build([{ name: 'address_message', params: { display_text: 'Add address', id: 'lab_address' } }]);
  assert.equal(addr.nativeFlowMessage.buttons[0].name, 'address_message',
    'generic path passes the builder; WhatsApp rendering is the live question');
});

test('group recorder: capped ring, view-once/protocol/reaction/DM never kept', async () => {
  responses._resetForTests();
  const sock = { sendMessage: async () => ({}) };
  await responses.observe(sock, groupMsg('A1'), { type: 'notify' });
  await responses.observe(sock, groupMsg('A1'), { type: 'notify' });
  await responses.observe(sock, { ...groupMsg('V1'), message: { viewOnceMessageV2: { message: { imageMessage: {} } } } }, { type: 'notify' });
  await responses.observe(sock, { ...groupMsg('P1'), message: { protocolMessage: {} } }, { type: 'notify' });
  await responses.observe(sock, { ...groupMsg('RE1'), message: { reactionMessage: {} } }, { type: 'notify' });
  await responses.observe(sock, { key: { id: 'D1', remoteJid: ME }, message: { conversation: 'dm' } }, { type: 'notify' });
  assert.equal(responses.groupCount('123@g.us'), 1, 'dedupe + exclusions');
  for (let i = 0; i < 150; i++) responses.record(groupMsg(`B${i}`));
  assert.equal(responses.groupCount('123@g.us'), 120);
  assert.equal(responses.groupMessages('123@g.us')[119].key.id, 'B149');
});

test('.sharehistory: group-only, explicit number, too-few honest, bundle + notice failure', async () => {
  responses._resetForTests();
  assert.equal((await run('sharehistory', { args: [TESTER] })).sent.length, 0);
  const noNum = await run('sharehistory', { chatId: '123@g.us', isGroup: true });
  assert.equal(noNum.sent.length, 0);
  assert.match(lastReply(noNum), /ONE member/);
  responses.record(groupMsg('H1'));
  const few = await run('sharehistory', { chatId: '123@g.us', isGroup: true, args: [TESTER] });
  assert.equal(few.sent.length, 0, 'nothing sent with too little history');
  assert.match(lastReply(few), /recorded 1 message/);
  assert.match(lastReply(few), /Send a few messages in this group first/);

  responses.record(groupMsg('H2')); responses.record(groupMsg('H3'));
  const h = await run('sharehistory', { chatId: '123@g.us', isGroup: true, args: [TESTER] });
  assert.equal(h.sent[0].history.jid, '123@g.us');
  assert.deepEqual(h.sent[0].history.receivers, [`${TESTER}@s.whatsapp.net`], 'one explicit member, never mass');
  assert.equal(h.sent[0].history.messages.length, 3);
  assert.equal(h.sent[0].history.messages[0].message.conversation, 'hello H1', 'full WAMessages, not descriptors');
  assert.match(lastReply(h), /bundled 3/);
  assert.ok(!lastReply(h).includes(TESTER), 'number masked');

  const noticeFail = await run('sharehistory', { chatId: '123@g.us', isGroup: true, args: [TESTER],
    historyResult: { bundle: { key: { id: 'B2' } }, notice: null,
      noticeError: new Error('notice refused'), sharedMessageKeys: [{}, {}, {}] } });
  assert.match(lastReply(noticeFail), /notice failed \(that does not undo the bundle\): notice refused/);

  const notMember = new Error('none of the receivers is a participant of the group');
  notMember.statusCode = 400;
  const nm = await run('sharehistory', { chatId: '123@g.us', isGroup: true, args: [TESTER], historyError: notMember });
  assert.match(lastReply(nm), /Exact error: none of the receivers is a participant/);
});

test('.accounthealth: sparse personal answer, lock, warnings, separate errors', async () => {
  const sparse = await run('accounthealth');
  assert.match(lastReply(sparse), /No active reach-out time lock/);
  assert.match(lastReply(sparse), /no capping_status \(sparse/);
  assert.match(lastReply(sparse), /New-chat cap \(raw\): \{\}/);
  assert.match(lastReply(sparse), /NOT a promise/);

  const locked = await run('accounthealth', {
    lock: { isActive: true, enforcementType: 'WEB_COMPANION_ONLY', timeEnforcementEnds: '2026-12-25T00:00:00.000Z' },
    cap: { capping_status: 'SECOND_WARNING', total_quota: 10, used_quota: 8 },
  });
  assert.match(lastReply(locked), /RESTRICTED/);
  assert.match(lastReply(locked), /WEB_COMPANION_ONLY/);
  assert.match(lastReply(locked), /SECOND_WARNING — a warning, not yet capped/);
  assert.match(lastReply(locked), /"used_quota":8/, 'raw fields printed');

  const capped = await run('accounthealth', { cap: { capping_status: 'CAPPED' } });
  assert.match(lastReply(capped), /CAPPED — WhatsApp is limiting/);

  const half = await run('accounthealth', { lockError: new Error('iq refused'), cap: { capping_status: 'NONE' } });
  assert.match(lastReply(half), /Reach-out lock: ❌ iq refused/);
  assert.match(lastReply(half), /New-chat cap: NONE/, 'one refusal never hides the other answer');
});

test('.datepoll: raw V3, optionDatetime kept, meta node, ms and s variants, Nairobi evenings', async () => {
  const h = await run('datepoll');
  const { relay } = h.sent[0];
  assert.equal(relay.jid, ME);
  assert.deepEqual(relay.options.additionalNodes, [{ tag: 'meta', attrs: { polltype: 'creation' } }]);
  assert.ok(relay.options.messageId);
  const poll = relay.message.pollCreationMessageV3;
  assert.equal(poll.selectableOptionsCount, 1);
  assert.equal(poll.pollContentType, 1);
  assert.equal(poll.options.length, 3);
  assert.ok(relay.message.messageContextInfo.messageSecret, 'poll secret present');
  for (const o of poll.options) {
    assert.ok(Number(o.optionDatetime) > Date.now(), 'future ms datetime survives (typed helper would strip it)');
    assert.ok(o.optionName.length > 5, 'human date fallback in the name');
  }
  const hours = poll.options.map((o) => Number(new Intl.DateTimeFormat('en-GB',
    { timeZone: 'Africa/Nairobi', hour: '2-digit', hour12: false }).format(new Date(Number(o.optionDatetime)))));
  assert.deepEqual(hours, [19, 19, 15]);
  assert.match(lastReply(h), /EXPERIMENT/);
  assert.match(lastReply(h), /milliseconds/);

  const s = await run('datepoll', { args: ['s'] });
  const sp = s.sent[0].relay.message.pollCreationMessageV3;
  assert.ok(Number(sp.options[0].optionDatetime) < 1e11, 'seconds variant');
  assert.match(lastReply(s), /seconds variant/);
  const refused = await run('datepoll', { failRelay: true });
  assert.match(lastReply(refused), /Exact error: relay refused/);
});

test('.livetest: one message then 5 edits of the same key, final full time', async () => {
  const gaps = [];
  lab._internals._setSleepForTests(async (ms) => { gaps.push(ms); });
  try {
    const h = await run('livetest');
    assert.equal(h.sent.length, 6);
    assert.equal(h.sent[0].content.edit, undefined);
    assert.deepEqual(gaps, [3000, 3000, 3000, 3000, 3000]);
    assert.ok(h.sent.slice(1).every((x) => x.content.edit === h.sent[0].msg.key), 'same key every edit');
    assert.match(h.sent[5].content.text, /FULL TIME/);
    assert.match(lastReply(h), /1 message, 5 edits/);
  } finally {
    lab._internals._setSleepForTests((ms) => new Promise((r) => setTimeout(r, ms)));
  }
});

test('Phase 1 replies are plain and .lab lists the new tests', async () => {
  responses._resetForTests();
  for (const c of ['sheettest', 'accounthealth', 'loctest', 'addresstest']) {
    const h = await run(c);
    assert.ok(h.replies.every((r) => r.opts && r.opts.plain === true), c);
  }
  const list = await run('lab');
  assert.match(lastReply(list), /ARIES MD LAB — 1\.0\.26/);
  for (const c of ['.sheettest', '.sharehistory', '.accounthealth', '.datepoll', '.loctest', '.addresstest', '.livetest']) {
    assert.ok(lastReply(list).includes(c), c);
  }
});

test('Phase2 close friends explicit audience + proto meta', async () => {
  let h=await run('closefriendstest'); assert.equal(h.sent.length,0);
  h=await run('closefriendstest',{args:[TESTER]});
  assert.equal(h.sent[0].content.contextInfo.statusAudienceMetadata.audienceType,1);
  assert.equal(h.sent[0].options.statusJidList.length,2);
  h=await run('closefriendstest',{args:[TESTER,'custom']});
  assert.equal(h.sent[0].content.contextInfo.statusAudienceMetadata.audienceType,2);
});
test('Phase2 immersive link raw, diary, collage, capture', async () => {
  let h=await run('statuslinktest',{args:[TESTER,'https://example.com']});
  assert.equal(h.sent[0].relay.message.statusLinkPreviewMetadata.style,3);
  const d=require('../lib/statusDiary'); d._reset();
  d.observeReceipts([{key:{remoteJid:'status@broadcast',id:'S1'},receipt:{userJid:TESTER+'@s.whatsapp.net'}}]);
  d.observeNewsletter('view',{id:'1@newsletter',server_id:'9',count:42});
  h=await run('statusviewers'); assert.match(lastReply(h),/Views delivered: 1/); assert.match(lastReply(h),/read receipts OFF stay hidden/);
  h=await run('collage',{args:[TESTER]}); assert.ok(Buffer.isBuffer(h.sent[0].content.image));
  h=await run('channelstatuscapture'); assert.match(lastReply(h),/CAPTURE-FIRST/); capture.setEnabled(false);
  h=await run('channelstats'); assert.match(lastReply(h),/Usage/);
});
