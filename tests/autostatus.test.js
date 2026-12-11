'use strict';

/**
 * tests/autostatus.test.js — ARIES MD 1.0.8 (plugins/commands/autostatus.js)
 *  - .setatime validates HH:MM and persists the daily post time.
 *  - .addstatus rejects a bad URL, rejects an unreachable URL, and
 *    queues a valid one (HEAD validation stubbed — no live network).
 *  - .liststatus / .delstatus / .clearstatusqueue manage the queue.
 *  - .testpost posts the next queued item immediately (owner-only plugin).
 *  - .statusqueue shows the schedule summary.
 * Media download in .testpost is stubbed via global fetch.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const autostatus = require('../plugins/commands/autostatus');
const scheduler = require('../lib/scheduler');

function stubDb() {
  const store = {};
  return {
    get: (k, fb) => (k in store ? store[k] : fb),
    set: (k, v) => { store[k] = v; return v; },
    _store: store,
  };
}

function fakeSock() {
  const calls = [];
  return {
    calls,
    user: { id: '254700000000@s.whatsapp.net' },
    contacts: {},
    groupFetchAllParticipating: async () => ({}),
    sendMessage: async (jid, content, options) => {
      calls.push({ jid, content, options });
      return { key: { id: 'sent-1' } };
    },
  };
}

function makeCtx(db, sock, overrides) {
  const replies = [];
  return {
    ctx: {
      command: 'setatime',
      args: [],
      chatId: '254700000000@s.whatsapp.net',
      sender: '254700000000@s.whatsapp.net',
      msg: { key: { id: 'm1' } },
      config: {},
      db,
      sock,
      prefix: '.',
      reply: async (text) => { replies.push(text); },
      ...overrides,
    },
    replies,
  };
}

function jpegBuffer() {
  const buf = Buffer.alloc(500, 0);
  buf[0] = 0xFF; buf[1] = 0xD8; buf[2] = 0xFF;
  return buf;
}

test.afterEach(() => {
  scheduler._resetForTests();
});

test('plugin shape: owner-only, all seven commands registered', () => {
  assert.equal(autostatus.ownerOnly, true);
  for (const cmd of ['addstatus', 'liststatus', 'delstatus', 'setatime', 'statusqueue', 'clearstatusqueue', 'testpost']) {
    assert.ok(autostatus.commands.includes(cmd), `missing ${cmd}`);
  }
});

test('setatime: valid time persists (padded), invalid time is rejected', async () => {
  const db = stubDb();
  const { ctx, replies } = makeCtx(db, fakeSock(), { command: 'setatime', args: ['8:30'] });
  await autostatus.execute(ctx);
  assert.equal(scheduler.getAutostatus(db).time, '08:30');
  assert.ok(replies.some((r) => /08:30/.test(r)));
  const bad = makeCtx(db, fakeSock(), { command: 'setatime', args: ['25:00'] });
  await autostatus.execute(bad.ctx);
  assert.equal(scheduler.getAutostatus(db).time, '08:30', 'bad time did not clobber');
  assert.ok(bad.replies.some((r) => /Usage/.test(r)));
});

test('addstatus: bad URL rejected, unreachable URL rejected, valid URL queued', async () => {
  const db = stubDb();
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes('unreachable')) throw new Error('fetch failed');
      return { ok: true, headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'image/jpeg' : null) } };
    };
    const bad = makeCtx(db, fakeSock(), { command: 'addstatus', args: ['not-a-url'] });
    await autostatus.execute(bad.ctx);
    assert.ok(bad.replies.some((r) => /Usage/.test(r)));
    assert.equal(scheduler.getAutostatus(db).queue.length, 0);

    const dead = makeCtx(db, fakeSock(), { command: 'addstatus', args: ['https://unreachable.example/x.jpg'] });
    await autostatus.execute(dead.ctx);
    assert.ok(dead.replies.some((r) => /Could not reach URL/.test(r)));
    assert.equal(scheduler.getAutostatus(db).queue.length, 0);

    const good = makeCtx(db, fakeSock(), { command: 'addstatus', args: ['https://files.catbox.moe/abc123.jpg', 'Good', 'morning'] });
    await autostatus.execute(good.ctx);
    assert.equal(scheduler.getAutostatus(db).queue.length, 1);
    assert.equal(scheduler.getAutostatus(db).queue[0].caption, 'Good morning');
    assert.ok(good.replies.some((r) => /Added to Queue/.test(r)));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('liststatus / delstatus / clearstatusqueue manage the queue', async () => {
  const db = stubDb();
  scheduler.queueStatus(db, 'https://example.com/a.jpg', 'One');
  scheduler.queueStatus(db, 'https://example.com/b.jpg', 'Two');
  const list = makeCtx(db, fakeSock(), { command: 'liststatus', args: [] });
  await autostatus.execute(list.ctx);
  assert.ok(list.replies.some((r) => /a\.jpg/.test(r) && /b\.jpg/.test(r)));

  const del = makeCtx(db, fakeSock(), { command: 'delstatus', args: ['1'] });
  await autostatus.execute(del.ctx);
  assert.equal(scheduler.getAutostatus(db).queue.length, 1);
  assert.equal(scheduler.getAutostatus(db).queue[0].url, 'https://example.com/b.jpg');

  const badDel = makeCtx(db, fakeSock(), { command: 'delstatus', args: ['9'] });
  await autostatus.execute(badDel.ctx);
  assert.ok(badDel.replies.some((r) => /Invalid number/.test(r)));

  const clear = makeCtx(db, fakeSock(), { command: 'clearstatusqueue', args: [] });
  await autostatus.execute(clear.ctx);
  assert.equal(scheduler.getAutostatus(db).queue.length, 0);
  assert.ok(clear.replies.some((r) => /Removed 1 item/.test(r)));
});

test('statusqueue: shows time and count', async () => {
  const db = stubDb();
  scheduler.queueStatus(db, 'https://example.com/a.jpg', '');
  scheduler.setAutostatusTime(db, '08:30');
  const { ctx, replies } = makeCtx(db, fakeSock(), { command: 'statusqueue', args: [] });
  await autostatus.execute(ctx);
  assert.ok(replies.some((r) => /08:30/.test(r) && /1 item/.test(r)));
});

test('testpost: posts the next queued item immediately via status@broadcast', async () => {
  const db = stubDb();
  const sock = fakeSock();
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
      arrayBuffer: async () => jpegBuffer(),
    });
    scheduler.queueStatus(db, 'https://example.com/a.jpg', 'Hello status');
    scheduler.queueStatus(db, 'https://example.com/b.jpg', 'Second');
    const { ctx, replies } = makeCtx(db, sock, { command: 'testpost', args: [] });
    await autostatus.execute(ctx);
    const posts = sock.calls.filter((c) => c.jid === 'status@broadcast');
    assert.equal(posts.length, 1, 'one status post');
    assert.ok(Buffer.isBuffer(posts[0].content.image));
    assert.equal(posts[0].content.caption, 'Hello status');
    assert.ok(replies.some((r) => /Status Posted/.test(r)));
    // Round-robin: the posted item went to the back of the queue.
    const state = scheduler.getAutostatus(db);
    assert.equal(state.queue[0].url, 'https://example.com/b.jpg');
    assert.equal(state.queue[1].url, 'https://example.com/a.jpg');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('testpost: empty queue says so and posts nothing', async () => {
  const db = stubDb();
  const sock = fakeSock();
  const { ctx, replies } = makeCtx(db, sock, { command: 'testpost', args: [] });
  await autostatus.execute(ctx);
  assert.equal(sock.calls.length, 0);
  assert.ok(replies.some((r) => /Queue is empty/.test(r)));
});
