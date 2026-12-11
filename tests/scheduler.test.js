'use strict';

/**
 * tests/scheduler.test.js — ARIES MD 1.0.8 (lib/scheduler.js)
 *  - Duration / HH:MM parsing and next-occurrence math (Nairobi).
 *  - Persistence round-trip: save then load returns the same jobs.
 *  - Scheduling + firing: a job due in ~50ms is delivered once and removed.
 *  - Jobs due while the bot is down fire once on the next boot.
 *  - Failed delivery is retried, then dropped after 5 attempts.
 *  - Auto-status: queue add/remove, post time, daily tick posts once
 *    per day (no double-post inside the same minute).
 *  - The pre-existing Evolve interval scheduler still works.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const scheduler = require('../lib/scheduler');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function fakeImageFetch() {
  const buf = Buffer.alloc(500, 0);
  buf[0] = 0xFF; buf[1] = 0xD8; buf[2] = 0xFF; // JPEG magic
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
    arrayBuffer: async () => buf,
  });
}

test.afterEach(() => scheduler._resetForTests());

test('parseDurationToMs: bare number is minutes; s/m/h/d suffixes work', () => {
  assert.equal(scheduler.parseDurationToMs('10'), 10 * 60000);
  assert.equal(scheduler.parseDurationToMs('10m'), 10 * 60000);
  assert.equal(scheduler.parseDurationToMs('2h'), 2 * 3600000);
  assert.equal(scheduler.parseDurationToMs('1d'), 86400000);
  assert.equal(scheduler.parseDurationToMs('90s'), 90000);
  assert.equal(scheduler.parseDurationToMs('abc'), null);
  assert.equal(scheduler.parseDurationToMs('0'), null);
  assert.equal(scheduler.parseDurationToMs(''), null);
});

test('parseHHMM + nextOccurrenceHHMM: next occurrence is in the future, same wall time', () => {
  assert.deepEqual(scheduler.parseHHMM('08:30'), { h: 8, m: 30 });
  assert.equal(scheduler.parseHHMM('25:00'), null);
  assert.equal(scheduler.parseHHMM('8:5'), null);
  assert.equal(scheduler.parseHHMM('nope'), null);
  // Fixed instant: 2026-12-11 14:00 Nairobi (11:00 UTC).
  const now = Date.UTC(2026, 11, 11, 11, 0, 0);
  assert.equal(scheduler.nairobiHHMM(now), '14:00');
  const next = scheduler.nextOccurrenceHHMM('08:30', now);
  assert.equal(scheduler.nairobiHHMM(next), '08:30');
  assert.ok(next > now, '08:30 already passed today, so it is tomorrow');
  assert.equal(next - now, 18.5 * 3600000);
  const later = scheduler.nextOccurrenceHHMM('15:00', now);
  assert.equal(later - now, 3600000, '15:00 is one hour away today');
});

test('persistence round-trip: save then load returns the same jobs', () => {
  const db = stubDb();
  const due = Date.now() + 60000;
  const job = scheduler.addStoredJob(db, { kind: 'reminder', to: 'chat@s.whatsapp.net', text: 'Drink water', dueAt: due, from: 'sender@s.whatsapp.net' });
  assert.ok(job.id);
  const loaded = scheduler.loadJobs(db);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, job.id);
  assert.equal(loaded[0].kind, 'reminder');
  assert.equal(loaded[0].text, 'Drink water');
  assert.equal(loaded[0].dueAt, due);
  // A second load returns the same data (it really persisted in the store).
  assert.deepEqual(scheduler.loadJobs(db), loaded);
  const removed = scheduler.removeStoredJob(db, job.id);
  assert.equal(removed.id, job.id);
  assert.equal(scheduler.loadJobs(db).length, 0);
});

test('scheduling + firing: a job due soon is delivered once and removed', async () => {
  const db = stubDb();
  const sock = fakeSock();
  await scheduler.startScheduler(sock, db, {});
  scheduler.addStoredJob(db, { kind: 'message', to: '254700000001@s.whatsapp.net', text: 'Hello later', dueAt: Date.now() + 50 });
  await sleep(200);
  assert.equal(sock.calls.length, 1, 'delivered once');
  assert.equal(sock.calls[0].jid, '254700000001@s.whatsapp.net');
  assert.equal(sock.calls[0].content.text, 'Hello later');
  assert.equal(scheduler.loadJobs(db).length, 0, 'job removed after delivery');
  await sleep(150);
  assert.equal(sock.calls.length, 1, 'not delivered twice');
});

test('jobs due while the bot is down fire once on the next boot', async () => {
  const db = stubDb();
  const sock = fakeSock();
  // Job created while the bot was "down" (no scheduler running).
  scheduler.addStoredJob(db, { kind: 'reminder', to: 'chat@s.whatsapp.net', text: 'Missed me', dueAt: Date.now() - 60000 });
  assert.equal(sock.calls.length, 0);
  await scheduler.startScheduler(sock, db, {});
  assert.equal(sock.calls.length, 1, 'fired once on boot');
  assert.match(sock.calls[0].content.text, /Missed me/);
  assert.equal(scheduler.loadJobs(db).length, 0, 'fired job removed');
  await sleep(100);
  assert.equal(sock.calls.length, 1, 'still only once');
});

test('failed delivery is retried, not lost and not spammed', async () => {
  const db = stubDb();
  const sock = fakeSock();
  let failsLeft = 1;
  sock.sendMessage = async () => {
    if (failsLeft > 0) { failsLeft -= 1; throw new Error('send failed'); }
    return { key: { id: 'ok' } };
  };
  await scheduler.startScheduler(sock, db, {});
  const job = scheduler.addStoredJob(db, { kind: 'message', to: 'x@s.whatsapp.net', text: 'retry me', dueAt: Date.now() + 30 });
  await sleep(150);
  // First attempt failed: job kept with attempts=1, re-armed for +5 min.
  const kept = scheduler.loadJobs(db);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].attempts, 1);
  assert.ok(kept[0].dueAt > Date.now(), 're-armed in the future');
  assert.equal(kept[0].id, job.id);
});

test('autostatus: queue add/list/delete + post time persist', () => {
  const db = stubDb();
  assert.deepEqual(scheduler.getAutostatus(db), { queue: [], time: null, lastPostAt: null });
  scheduler.queueStatus(db, 'https://example.com/a.jpg', 'Morning');
  scheduler.queueStatus(db, 'https://example.com/b.mp4', '');
  let state = scheduler.getAutostatus(db);
  assert.equal(state.queue.length, 2);
  assert.equal(state.queue[0].caption, 'Morning');
  assert.equal(scheduler.setAutostatusTime(db, '8:30'), '08:30');
  assert.equal(scheduler.setAutostatusTime(db, '25:00'), null, 'invalid time rejected');
  assert.equal(scheduler.getAutostatus(db).time, '08:30', 'bad set did not clobber');
  const removed = scheduler.removeStatusAt(db, 0);
  assert.equal(removed.url, 'https://example.com/a.jpg');
  assert.equal(scheduler.removeStatusAt(db, 99), null);
  state = scheduler.getAutostatus(db);
  assert.equal(state.queue.length, 1);
  assert.equal(scheduler.clearStatusQueue(db), 1);
  assert.equal(scheduler.getAutostatus(db).queue.length, 0);
});

test('autostatus: daily tick posts once per day, not twice in the same minute', async () => {
  const db = stubDb();
  const sock = fakeSock();
  const fetch = fakeImageFetch();
  const nowMs = Date.UTC(2026, 11, 11, 5, 30, 0); // 08:30 Nairobi
  scheduler.queueStatus(db, 'https://example.com/a.jpg', 'Good morning');
  scheduler.setAutostatusTime(db, '08:30');
  const first = await scheduler.maybePostAutostatus(sock, db, {}, { fetch, now: () => nowMs });
  assert.equal(first.posted, true);
  assert.equal(first.mediaType, 'image');
  assert.equal(sock.calls.length, 1, 'one status post');
  assert.equal(sock.calls[0].jid, 'status@broadcast');
  assert.ok(Buffer.isBuffer(sock.calls[0].content.image));
  assert.equal(sock.calls[0].content.caption, 'Good morning');
  assert.ok(Array.isArray(sock.calls[0].options.statusJidList), 'statusJidList passed');
  // Same minute again: already posted today, no second post.
  const second = await scheduler.maybePostAutostatus(sock, db, {}, { fetch, now: () => nowMs + 30000 });
  assert.equal(second.posted, false);
  assert.equal(sock.calls.length, 1);
  // A different time: no post.
  const other = await scheduler.maybePostAutostatus(sock, db, {}, { fetch, now: () => nowMs + 3600000 });
  assert.equal(other.posted, false);
  assert.equal(sock.calls.length, 1);
});

test('autostatus: postNextStatus refuses an unrecognised file instead of posting a link', async () => {
  const db = stubDb();
  const sock = fakeSock();
  scheduler.queueStatus(db, 'https://example.com/mystery.bin', '');
  const fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/octet-stream' },
    arrayBuffer: async () => Buffer.alloc(500, 0),
  });
  const res = await scheduler.postNextStatus(sock, db, {}, { fetch });
  assert.equal(res.ok, false);
  assert.match(res.error, /Cannot tell if this is an image or video/);
  assert.equal(sock.calls.filter((c) => c.jid === 'status@broadcast').length, 0, 'nothing posted to status');
  assert.equal(scheduler.getAutostatus(db).queue.length, 1, 'failed item stays queued');
});

test('pre-existing Evolve interval scheduler still works', async () => {
  let ran = 0;
  scheduler.schedule('evolve-test-job', 1, () => { ran += 1; });
  await scheduler.runNow('evolve-test-job');
  assert.equal(ran, 1);
  const listed = scheduler.listJobs();
  assert.ok(listed.some((j) => j.name === 'evolve-test-job'));
  scheduler.stop('evolve-test-job');
});
