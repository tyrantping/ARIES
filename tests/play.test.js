'use strict';

/**
 * tests/play.test.js — ARIES MD 1.0.8 (.play / .stop)
 *  - .play with a mocked downloader sends a native audio message with
 *    the right shape (audio Buffer, audio mimetype, caption with title
 *    / duration / size, fileName with the right extension).
 *  - .play with no query replies with usage.
 *  - A second .play in the same chat while one is running is refused.
 *  - .stop cancels an in-progress download: no audio is ever sent.
 *  - .stop with nothing running says so.
 * No live downloads: the yt-dlp downloader is replaced with a fake.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const play = require('../plugins/commands/download/play');
const { _setDownloaderForTests, activeJobs } = play._internals;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeSock() {
  const calls = [];
  return {
    calls,
    sendMessage: async (jid, content, options) => {
      calls.push({ jid, content, options });
      return { key: { id: 'sent-1' } };
    },
  };
}

function makeCtx(overrides) {
  const sock = fakeSock();
  const replies = [];
  return {
    ctx: {
      command: 'play',
      text: 'faded alan walker',
      args: ['faded', 'alan', 'walker'],
      chatId: '254700000001@s.whatsapp.net',
      sender: '254700000001@s.whatsapp.net',
      msg: { key: { id: 'm1' } },
      config: { MAX_DOWNLOAD_MB: 50 },
      sock,
      reply: async (text) => { replies.push(text); },
      ...overrides,
    },
    sock,
    replies,
  };
}

function fakeSong(overrides) {
  return {
    buffer: Buffer.alloc(50000, 0x41),
    mimetype: 'audio/mpeg',
    ext: 'mp3',
    title: 'Faded',
    artist: 'Alan Walker',
    duration: 212,
    thumbnail: '',
    ...overrides,
  };
}

test('play: mocked downloader sends a native audio message with the right shape', async () => {
  _setDownloaderForTests(async () => fakeSong());
  try {
    const { ctx, sock, replies } = makeCtx();
    await play.execute(ctx);
    assert.equal(sock.calls.length, 1, 'exactly one message sent');
    const sent = sock.calls[0];
    assert.equal(sent.jid, ctx.chatId);
    assert.ok(Buffer.isBuffer(sent.content.audio), 'audio is a Buffer');
    assert.equal(sent.content.mimetype, 'audio/mpeg');
    assert.equal(sent.content.fileName, 'Faded.mp3');
    assert.match(sent.content.caption, /Faded/);
    assert.match(sent.content.caption, /Alan Walker/);
    assert.match(sent.content.caption, /3:32/); // 212s
    assert.match(sent.content.caption, /MB/);
    assert.equal(sent.options.quoted, ctx.msg);
    assert.ok(replies.some((r) => /Searching/.test(r)), 'searching reply sent');
    assert.equal(activeJobs.size, 0, 'job cleaned up');
  } finally {
    _setDownloaderForTests(null);
  }
});

test('play: no query replies with usage and sends nothing', async () => {
  const { ctx, sock, replies } = makeCtx({ text: '', args: [] });
  await play.execute(ctx);
  assert.equal(sock.calls.length, 0);
  assert.ok(replies.some((r) => /Usage/.test(r)));
});

test('play: second .play in the same chat while one is running is refused', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  _setDownloaderForTests(() => gate.then(() => fakeSong()));
  try {
    const first = makeCtx();
    const p1 = play.execute(first.ctx);
    await sleep(20);
    assert.equal(activeJobs.size, 1);
    const second = makeCtx();
    await play.execute(second.ctx);
    assert.equal(second.sock.calls.length, 0, 'second play sent no audio');
    assert.ok(second.replies.some((r) => /already on the way/.test(r)), 'busy reply sent');
    release();
    await p1;
    assert.equal(first.sock.calls.length, 1, 'first play completed');
  } finally {
    _setDownloaderForTests(null);
  }
});

test('stop: cancels an in-progress download, no audio is sent', async () => {
  let aborted = false;
  _setDownloaderForTests(async (_query, { signal }) => {
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('stopped'), { stopped: true }));
      }, { once: true });
    });
  });
  try {
    const { ctx, sock } = makeCtx();
    const p = play.execute(ctx);
    await sleep(20);
    assert.equal(activeJobs.size, 1, 'download is running');
    const stopCtx = makeCtx({ command: 'stop', text: '', args: [] });
    await play.execute(stopCtx.ctx);
    assert.ok(stopCtx.replies.some((r) => /Stopped/.test(r)), 'stop reply sent');
    await p;
    assert.equal(aborted, true, 'downloader saw the abort');
    assert.equal(sock.calls.length, 0, 'no audio was sent after stop');
    assert.equal(activeJobs.size, 0, 'job cleaned up');
  } finally {
    _setDownloaderForTests(null);
  }
});

test('stop: with nothing running says so', async () => {
  const { ctx, replies } = makeCtx({ command: 'stop', text: '', args: [] });
  await play.execute(ctx);
  assert.ok(replies.some((r) => /Nothing is downloading/.test(r)));
});

test('play: oversize song is refused, not sent', async () => {
  _setDownloaderForTests(async () => fakeSong({ buffer: Buffer.alloc(60 * 1024 * 1024, 0x41) }));
  try {
    const { ctx, sock, replies } = makeCtx({ config: { MAX_DOWNLOAD_MB: 50 } });
    await play.execute(ctx);
    assert.equal(sock.calls.length, 0);
    assert.ok(replies.some((r) => /over the 50 MB/.test(r)));
  } finally {
    _setDownloaderForTests(null);
  }
});
