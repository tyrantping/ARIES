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

test('lab registers owner-only, category lab, all 13 commands, plain replies', async () => {
  assert.equal(lab.ownerOnly, true);
  assert.equal(lab.category, 'lab');
  assert.deepEqual([...lab.commands].sort(), ['albumtest', 'cardtest', 'copytest', 'covertest',
    'eventtest', 'groupstatus', 'imagepoll', 'lab', 'labcapture', 'mentionstatus',
    'statustest', 'tagtest', 'waveart']);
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
  // 13 lab tests + the 4 CALLS commands from 1.0.15 (.addkey,
  // .callassistant, .callallow, .calldiag), which live in Lab on purpose.
  assert.ok(labCat && labCat.commands.length === 17);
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
