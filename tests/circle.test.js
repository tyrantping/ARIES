'use strict';
/** tests/circle.test.js — 1.0.24 Inner Circle: list storage, proven
 *  audience shape, empty-circle refusal, media/song paths. Mock socket,
 *  injected downloaders — no network, no ffmpeg in the suite. */
const test = require('node:test');
const assert = require('node:assert/strict');
const circle = require('../plugins/commands/circle');
const I = circle._internals;
const ME = '254700000001@s.whatsapp.net';

function harness(opts = {}) {
  const sent = []; const replies = [];
  const store = opts.store || {};
  const db = { getValue: (k, f) => (k in store ? store[k] : f), setValue: (k, v) => { store[k] = v; return v; } };
  const run = async (command, text = '', extra = {}) => {
    const ctx = {
      sock: { user: { id: '254700000001:5@s.whatsapp.net' },
        sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); return { key: { id: `C${sent.length}` } }; } },
      command, chatId: ME, isGroup: false, args: text ? text.split(/\s+/) : [], text,
      sender: ME, fromMe: true, config: {}, db, logger: { error: () => {} },
      quoted: extra.quoted || null, msg: extra.msg || {},
      reply: async (t, o) => replies.push({ text: String(t), opts: o }),
    };
    await circle.execute(ctx);
    return replies[replies.length - 1].text;
  };
  return { sent, replies, store, run };
}

test('circle: owner only, Status category, empty circle posts nothing', async () => {
  assert.equal(circle.ownerOnly, true);
  assert.deepEqual(circle.commands.sort(), ['circle', 'circlehelp', 'circlepost', 'circlesong']);
  const h = harness();
  assert.match(await h.run('circlepost', 'hello'), /empty.*nothing/is);
  assert.match(await h.run('circlesong', 'faded'), /empty/);
  assert.equal(h.sent.length, 0);
  assert.match(await h.run('circlehelp'), /\.circlesong faded alan walker/);
});

test('circle add/list/remove/name/clear: masked, persisted, Kenyan 07, dedupe', async () => {
  const h = harness();
  let r = await h.run('circle', 'add 254711111111 0722222222 254711111111 254700000001 nonsense');
  assert.match(r, /Added/); assert.doesNotMatch(r, /254711111111/);
  assert.deepEqual(h.store.innerCircle.members, ['254711111111', '254722222222']);
  r = await h.run('circle', 'list'); assert.match(r, /2 people/); assert.doesNotMatch(r, /1111111/);
  r = await h.run('circle', 'name ✧MY PEOPLE✧'); assert.equal(h.store.innerCircle.name, '✧MY PEOPLE✧');
  r = await h.run('circle', 'remove 0722222222'); assert.deepEqual(h.store.innerCircle.members, ['254711111111']);
  assert.match(await h.run('circle', 'clear'), /clear yes/);
  assert.equal(h.store.innerCircle.members.length, 1);
  await h.run('circle', 'clear yes'); assert.equal(h.store.innerCircle.members.length, 0);
});

test('circlepost text: exact live-proven shape, circle + owner only', async () => {
  const h = harness({ store: { innerCircle: { name: I.DEFAULT_NAME, members: ['254711111111', '254722222222'] } } });
  const r = await h.run('circlepost', 'Studio tonight');
  assert.equal(h.sent.length, 1);
  const s = h.sent[0];
  assert.equal(s.jid, 'status@broadcast');
  assert.deepEqual(s.content.contextInfo.statusAudienceMetadata,
    { audienceType: 1, listName: '✧ALMEER INNER CIRCLE✧', listEmoji: '✧' });
  assert.deepEqual(s.options.statusJidList, [ME, '254711111111@s.whatsapp.net', '254722222222@s.whatsapp.net']);
  assert.equal(s.options.backgroundColor, '#7C3AED');
  assert.match(r, /purple ring/);
});

test('circlepost quoted image/video/audio', async () => {
  const h = harness({ store: { innerCircle: { name: I.DEFAULT_NAME, members: ['254711111111'] } } });
  I._setMediaDownloaderForTests(async () => Buffer.alloc(30000, 7));
  I._setVideoMakerForTests(async (b, ext, o) => { assert.equal(o.seconds, 89); return Buffer.alloc(50000, 9); });
  try {
    await h.run('circlepost', 'look', { quoted: { message: { imageMessage: { mimetype: 'image/jpeg' } } } });
    assert.ok(h.sent[0].content.image); assert.equal(h.sent[0].content.caption, 'look');
    assert.equal(h.sent[0].content.contextInfo.statusAudienceMetadata.audienceType, 1);
    const r = await h.run('circlepost', '', { quoted: { message: { videoMessage: { mimetype: 'video/mp4', seconds: 200 } } } });
    assert.ok(h.sent[1].content.video); assert.match(r, /90 seconds/);
    await h.run('circlepost', 'my song', { quoted: { message: { audioMessage: { mimetype: 'audio/mpeg', seconds: 210 } } } });
    assert.ok(h.sent[2].content.video, 'audio goes up as logo video');
    assert.match(h.sent[2].content.caption, /my song/);
    assert.deepEqual(h.sent[2].options.statusJidList, [ME, '254711111111@s.whatsapp.net']);
  } finally { I._setMediaDownloaderForTests(null); I._setVideoMakerForTests(null); }
});

test('circlesong: download, start=, honest clip note, failure posts nothing', async () => {
  const h = harness({ store: { innerCircle: { name: I.DEFAULT_NAME, members: ['254711111111'] } } });
  let seen = null;
  I._setSongDownloaderForTests(async (q) => { seen = q; return { buffer: Buffer.alloc(100000, 3), ext: 'm4a', mimetype: 'audio/mp4', title: 'Faded', artist: 'Alan Walker', duration: 212 }; });
  I._setVideoMakerForTests(async (b, ext, o) => { assert.equal(o.start, 45); return Buffer.alloc(50000, 9); });
  try {
    const r = await h.run('circlesong', 'faded alan walker start=0:45');
    assert.equal(seen, 'faded alan walker');
    assert.ok(h.sent[0].content.video);
    assert.match(h.sent[0].content.caption, /Faded — Alan Walker/);
    assert.match(r, /0:45–2:14 of 3:32/);
    assert.match(await h.run('circlesong', 'faded start=9:99'), /past the end/);
    I._setSongDownloaderForTests(async () => { throw new Error('yt-dlp: no results'); });
    const before = h.sent.length;
    const r2 = await h.run('circlesong', 'zzzz');
    assert.equal(h.sent.length, before);
    assert.match(r2, /Nothing was posted/); assert.doesNotMatch(r2, /yt-dlp|cookie/i, '1.0.25: never raw downloader text'); assert.match(r2, /reply \.circlepost/);
  } finally { I._setSongDownloaderForTests(null); I._setVideoMakerForTests(null); }
});

test('circlesong ffmpeg missing: labelled audio fallback, never silent', async () => {
  const h = harness({ store: { innerCircle: { name: I.DEFAULT_NAME, members: ['254711111111'] } } });
  I._setSongDownloaderForTests(async () => ({ buffer: Buffer.alloc(100000, 3), ext: 'm4a', mimetype: 'audio/mp4', title: 'X', artist: '', duration: 60 }));
  I._setVideoMakerForTests(async () => { const e = new Error('spawn ffmpeg ENOENT'); e.ffmpegMissing = true; throw e; });
  try {
    const r = await h.run('circlesong', 'x');
    assert.ok(h.sent[0].content.audio);
    assert.match(r, /NOT live-proven/);
  } finally { I._setSongDownloaderForTests(null); I._setVideoMakerForTests(null); }
});

test('parseStart / phoneDigits', () => {
  assert.equal(I.parseStart('start=0:45'), 45);
  assert.equal(I.parseStart('start=90'), 90);
  assert.equal(I.parseStart('faded'), null);
  assert.equal(I.phoneDigits('0712345678'), '254712345678');
  assert.equal(I.phoneDigits('+254712345678'), '254712345678');
  assert.equal(I.phoneDigits('hello'), null);
});
