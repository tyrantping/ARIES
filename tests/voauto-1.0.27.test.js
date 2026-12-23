'use strict';
/** ARIES 1.0.28 VOTEST: official-Baileys view-once auto-forward (DM only). */
const test = require('node:test');
const assert = require('node:assert/strict');
const vo = require('../lib/voAutoTest');
const plugin = require('../plugins/settings/voauto');
const pluginLoader = require('../lib/pluginLoader');

const OWNER = '254712345678@s.whatsapp.net';
const PEER = '254799999999@s.whatsapp.net';
function stubDb(toggles = {}) {
  return {
    getToggle: (n, d) => (n in toggles ? toggles[n] : d),
    setToggle: (n, v) => { toggles[n] = !!v; },
    getDetectedOwner: () => ({ digits: '254712345678', source: 'detected' }),
  };
}
function msg(wrapper, media, opts = {}) {
  return {
    key: { remoteJid: opts.chat || PEER, id: opts.id || 'vo-1', fromMe: !!opts.fromMe, ...(opts.participant ? { participant: opts.participant } : {}) },
    ...(opts.stub ? { messageStubParameters: opts.stub } : {}),
    message: { [wrapper]: { message: media } },
  };
}
const deliveredImg = { imageMessage: { mimetype: 'image/jpeg', caption: 'hi', mediaKey: Buffer.from([1,2,3]), url: 'https://mmg.whatsapp.net/x', directPath: '/v/x' } };

test('extracts v1/v2/v2Extension image/video/audio', () => {
  for (const w of ['viewOnceMessage','viewOnceMessageV2','viewOnceMessageV2Extension']) {
    assert.equal(vo.extract(msg(w, deliveredImg)).type, 'image');
    assert.equal(vo.extract(msg(w, { videoMessage: { mimetype: 'video/mp4' } })).type, 'video');
    assert.equal(vo.extract(msg(w, { audioMessage: { mimetype: 'audio/ogg', ptt: true } })).type, 'audio');
  }
  assert.equal(vo.extract({ message: { conversation: 'x' } }), null);
});

test('classify: stub / empty key / no locator = withheld; key+locator = delivered', () => {
  const m1 = msg('viewOnceMessageV2', deliveredImg, { stub: ['view_once_unavailable'] });
  assert.equal(vo.classify(m1, vo.extract(m1)), 'withheld');
  const m2 = msg('viewOnceMessageV2', { imageMessage: { mediaKey: Buffer.alloc(0), url: 'https://x' } });
  assert.equal(vo.classify(m2, vo.extract(m2)), 'withheld');
  const m3 = msg('viewOnceMessageV2', { imageMessage: { mediaKey: Buffer.from([1]) } });
  assert.equal(vo.classify(m3, vo.extract(m3)), 'withheld');
  const m4 = msg('viewOnceMessageV2', deliveredImg);
  assert.equal(vo.classify(m4, vo.extract(m4)), 'delivered');
});

test('delivered DM forwards to owner once; duplicate and fromMe/group ignored', async () => {
  vo._resetForTests();
  const sent = []; const downloads = [];
  const sock = {
    downloadMediaMessage: async (m, kind) => { downloads.push([m, kind]); return Buffer.from('imgbytes'); },
    sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; },
  };
  const deps = { config: { OWNER_NUMBER: '' }, db: stubDb() };
  assert.equal(await vo.handleArrival(sock, msg('viewOnceMessageV2Extension', deliveredImg), deps), 'forwarded');
  assert.equal(sent.length, 1); assert.equal(sent[0].jid, OWNER);
  assert.match(sent[0].c.caption, /\[View Once Auto-Forward\]/);
  assert.equal(downloads[0][1], 'buffer');
  assert.equal(await vo.handleArrival(sock, msg('viewOnceMessageV2Extension', deliveredImg), deps), 'duplicate');
  assert.equal(sent.length, 1);
  assert.equal(await vo.handleArrival(sock, msg('viewOnceMessageV2', deliveredImg, { id: 'vo-2', fromMe: true }), deps), 'ignored');
  assert.equal(await vo.handleArrival(sock, msg('viewOnceMessageV2', deliveredImg, { id: 'vo-3', chat: '123@g.us', participant: PEER }), deps), 'ignored');
  assert.equal(sent.length, 1);
  assert.equal(vo.counts.forwarded, 1); assert.equal(vo.counts.duplicates, 1);
});

test('withheld DM sends one open-on-phone notice, no download attempted', async () => {
  vo._resetForTests();
  const sent = []; let downloads = 0;
  const sock = { downloadMediaMessage: async () => { downloads += 1; return Buffer.from('x'); },
    sendMessage: async (jid, c) => { sent.push({ jid, c }); return {}; } };
  const deps = { config: { OWNER_NUMBER: '' }, db: stubDb() };
  const m = msg('viewOnceMessageV2', { imageMessage: { mimetype: 'image/jpeg' } }, { stub: ['view_once_unavailable'] });
  assert.equal(await vo.handleArrival(sock, m, deps), 'withheld');
  assert.equal(await vo.handleArrival(sock, m, deps), 'duplicate');
  assert.equal(downloads, 0); assert.equal(sent.length, 1); assert.equal(sent[0].jid, OWNER);
  assert.match(sent[0].c.text, /open it on your phone/i);
  assert.match(sent[0].c.text, /withheld/i);
  assert.equal(vo.counts.withheld, 1);
});

test('toggle off stops arrival handling; plugin commands owner-only and toggle works', async () => {
  vo._resetForTests();
  const sent = [];
  const sock = { downloadMediaMessage: async () => Buffer.from('x'), sendMessage: async (j,c)=>{sent.push({j,c});} };
  const toggles = { voauto: false };
  assert.equal(await vo.handleArrival(sock, msg('viewOnceMessage', deliveredImg), { config: {}, db: stubDb(toggles) }), 'off');
  assert.equal(sent.length, 0);
  assert.equal(plugin.ownerOnly, true);
  const replies = []; const db = stubDb(toggles);
  await plugin.execute({ command: 'voauto', args: ['on'], db, reply: async (t)=>replies.push(t) });
  assert.equal(toggles.voauto, true); assert.match(replies[0], /ON/);
  await plugin.execute({ command: 'vodiag', args: [], db, reply: async (t)=>replies.push(t) });
  assert.match(replies[1], /Withheld by WhatsApp:/);
  const { errors } = pluginLoader.load();
  assert.equal(errors.length, 0);
  assert.ok(pluginLoader.getCommand('voauto')); assert.ok(pluginLoader.getCommand('vodiag'));
});

test('download failure fails soft with one owner DM and failed count', async () => {
  vo._resetForTests();
  const sent = [];
  const sock = { downloadMediaMessage: async () => { throw new Error('cannot derive from empty media key'); },
    sendMessage: async (jid,c)=>{sent.push({jid,c});} };
  const deps = { config: { OWNER_NUMBER: '' }, db: stubDb() };
  assert.equal(await vo.handleArrival(sock, msg('viewOnceMessageV2', deliveredImg), deps), 'failed');
  assert.equal(sent.length, 1); assert.match(sent[0].c.text, /download failed/i);
  assert.equal(vo.counts.failed, 1); assert.equal(vo.counts.delivered, 1);
});

test('1.0.28: ephemeral-wrapped view-once in @lid DM counts as withheld arrival', async () => {
  vo._resetForTests();
  const sent = [];
  const sock = { downloadMediaMessage: async () => { throw new Error('must not download withheld'); },
    sendMessage: async (jid, c) => { sent.push({ jid, c }); } };
  const m = { key: { remoteJid: '241695593607295@lid', id: 'vo-eph-1', fromMe: false },
    messageStubParameters: ['view_once_unavailable'],
    message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg' } } } } } } };
  assert.equal(vo.extract(m).type, 'image');
  assert.equal(await vo.handleArrival(sock, m, { config: { OWNER_NUMBER: '' }, db: stubDb() }), 'withheld');
  assert.equal(vo.counts.seen, 1); assert.equal(vo.counts.withheld, 1);
  assert.equal(sent.length, 1); assert.match(sent[0].c.text, /LID 241695593607295/);
});

test('1.0.28: bare viewOnce-flagged media extracts; ordinary photo does not', () => {
  assert.equal(vo.extract({ message: { imageMessage: { viewOnce: true, mimetype: 'image/jpeg' } } }).type, 'image');
  assert.equal(vo.extract({ message: { imageMessage: { mimetype: 'image/jpeg' } } }), null);
  const trig = require('../lib/viewonceTrigger');
  assert.equal(trig.extractViewOnce({ message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { videoMessage: {} } } } } } }).type, 'video');
  assert.equal(trig.extractViewOnce({ message: { imageMessage: {} } }), null);
});

test('1.0.28: getNotifiedOutcome (.vv path) no longer wipes counters; reply attempts counted separately', async () => {
  vo._resetForTests();
  const sock = { downloadMediaMessage: async () => Buffer.from('x'), sendMessage: async () => {} };
  const m = msg('viewOnceMessageV2', { imageMessage: {} }, { stub: ['view_once_unavailable'] });
  assert.equal(await vo.handleArrival(sock, m, { config: { OWNER_NUMBER: '' }, db: stubDb() }), 'withheld');
  const trig = require('../lib/viewonceTrigger');
  trig.getNotifiedOutcome('vo-1');
  assert.equal(vo.counts.seen, 1); assert.equal(vo.counts.withheld, 1);
  vo.noteReplyAttempt(PEER, 'reply-attempt');
  assert.equal(vo.counts.replyAttempts, 1); assert.equal(vo.counts.seen, 1);
  assert.match(vo.diagText(stubDb()), /Reply\/react attempts \(separate from arrivals\): 1/);
  assert.match(vo.diagText(stubDb()), /1\.0\.29 TEST/);
});

test('1.0.29: stub-only withheld view-once (no message body, key.isViewOnce) counts Seen+Withheld via upsertViewOnce', async () => {
  vo._resetForTests();
  const sent = [];
  const sock = { downloadMediaMessage: async () => { throw new Error('must not download withheld'); },
    sendMessage: async (jid, c) => { sent.push({ jid, c }); } };
  // Exact Baileys 7.2.4 shape for <unavailable type="view_once">: no
  // message body, no stubType, only key.isViewOnce=true.
  const m = { key: { remoteJid: '241695593607295@lid', id: 'vo-stub-1', fromMe: false, isViewOnce: true } };
  assert.equal(vo.isStubOnlyViewOnce(m), true);
  assert.equal(vo.extract(m).stubOnly, true);
  assert.equal(vo.classify(m, vo.extract(m)), 'withheld');
  const trig = require('../lib/viewonceTrigger');
  await trig.upsertViewOnce(sock, m, { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: stubDb() });
  assert.equal(vo.counts.seen, 1); assert.equal(vo.counts.withheld, 1);
  assert.equal(vo.counts.rawDms, 1);
  assert.equal(sent.length, 1); assert.equal(sent[0].jid, OWNER);
  assert.match(sent[0].c.text, /open it on your phone/i);
  // Duplicate arrival: no second DM.
  await trig.upsertViewOnce(sock, m, { config: { OWNER_NUMBER: '', PREFIX: '.' }, db: stubDb() });
  assert.equal(sent.length, 1); assert.equal(vo.counts.duplicates, 1);
  // Raw capture shows shape only.
  const diag = vo.diagText(stubDb());
  assert.match(diag, /Raw DMs seen this boot: 2/);
  assert.match(diag, /lid fromMe=0 isViewOnce=1 keys=\[\(no message body\)\]/);
});

test('1.0.29: raw capture records DM shapes, redacts stub error text, ignores groups; ordinary no-body stub is not view-once', async () => {
  vo._resetForTests();
  vo.observeRaw({ key: { remoteJid: PEER, id: 'a', fromMe: false }, message: { conversation: 'secret text' } });
  vo.observeRaw({ key: { remoteJid: '123@g.us', id: 'b', fromMe: false }, message: { conversation: 'group' } });
  vo.observeRaw({ key: { remoteJid: PEER, id: 'c', fromMe: true }, messageStubType: 2,
    messageStubParameters: ['some decrypt error with spaces'] });
  assert.equal(vo.counts.rawDms, 2);
  const diag = vo.diagText(stubDb());
  assert.match(diag, /pn fromMe=0 keys=\[conversation\]/);
  assert.match(diag, /stubType=CIPHERTEXT stubParams=\[\(redacted\)\]/);
  assert.doesNotMatch(diag, /secret text|decrypt error/);
  assert.equal(vo.isStubOnlyViewOnce({ key: { remoteJid: PEER, id: 'c', fromMe: false }, messageStubType: 2, messageStubParameters: ['boom'] }), false);
  assert.equal(vo.extract({ key: { remoteJid: PEER, id: 'd' }, messageStubParameters: ['view_once_unavailable_fanout'] }).stubOnly, true);
});
