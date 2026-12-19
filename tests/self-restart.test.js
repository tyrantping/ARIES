'use strict';
/**
 * tests/self-restart.test.js — ARIES MD 1.0.16.
 *
 * The live bug: .update installed the new version, process.exit(0),
 * and the owner's panel (no auto-restart) showed "stopped" until he
 * restarted by hand. These tests pin the fix: the panel's process is
 * a supervisor that never exits, intentional restarts exit 75, crashes
 * back off and eventually stop honestly, and — for real, with real
 * processes — a worker that replaces its own code on disk and exits 75
 * comes back running the NEW code on the SAME port.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const sr = require('../lib/selfRestart');

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aries-restart-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'aries-md', version: '1.0.16' }));
  return root;
}

const immediate = (fn) => { fn(); return { unref() {} }; };

test('shouldSupervise: panel run yes; worker, dry-run and opt-out no', () => {
  assert.equal(sr.shouldSupervise({}, ['node', 'index.js']), true);
  assert.equal(sr.shouldSupervise({ ARIES_WORKER: '1' }, ['node', 'index.js']), false);
  assert.equal(sr.shouldSupervise({ ARIES_NO_SUPERVISOR: '1' }, ['node', 'index.js']), false);
  assert.equal(sr.shouldSupervise({}, ['node', 'index.js', '--dry-run']), false);
  assert.equal(sr.shouldSupervise({}, ['node', 'index.js', '--self-test']), false);
  assert.equal(sr.isSupervised({ ARIES_WORKER: '1', ARIES_SUPERVISED: '1' }), true);
  assert.equal(sr.isSupervised({ ARIES_WORKER: '1' }), false);
});

test('planChildExit: 75 restarts fast, crashes back off, loops give up', () => {
  let p = sr.planChildExit({ code: 75, uptimeMs: 60_000, state: {} });
  assert.equal(p.action, 'restart');
  assert.equal(p.delayMs, 750);

  // Exit 0 is NOT "finished" — the worker should never finish.
  p = sr.planChildExit({ code: 0, uptimeMs: 60_000, state: {} });
  assert.equal(p.action, 'restart');

  // Rapid crashes: 2s, 5s, 10s, 20s, 30s, then stop honestly.
  let state = {};
  const delays = [];
  for (let i = 0; i < 5; i += 1) {
    p = sr.planChildExit({ code: 1, uptimeMs: 1000, state });
    assert.equal(p.action, 'restart', `crash ${i + 1}`);
    delays.push(p.delayMs);
    state = p.state;
  }
  assert.deepEqual(delays, [2000, 5000, 10000, 20000, 30000]);
  p = sr.planChildExit({ code: 1, uptimeMs: 1000, state });
  assert.equal(p.action, 'giveup');
  assert.match(p.reason, /crashed 6 times/);

  // A long healthy run clears the crash count.
  p = sr.planChildExit({ code: 1, uptimeMs: 3_600_000, state: { rapidCrashes: 4, rapidRestarts: 0 } });
  assert.equal(p.action, 'restart');
  assert.equal(p.state.rapidCrashes, 0);

  // Lightning intentional restarts are a loop too.
  state = {};
  for (let i = 0; i < 8; i += 1) {
    p = sr.planChildExit({ code: 75, uptimeMs: 500, state });
    assert.equal(p.action, 'restart');
    state = p.state;
  }
  p = sr.planChildExit({ code: 75, uptimeMs: 500, state });
  assert.equal(p.action, 'giveup');

  // Panel stop always wins.
  assert.equal(sr.planChildExit({ code: 75, uptimeMs: 1, state: {}, stopping: true }).action, 'stop');
});

test('lock: verified live supervisor blocks; reused pid does not', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(sr.lockPath(root), JSON.stringify({ pid: 424242 }));

  const blocked = sr.acquireLock(root, {
    entry: path.join(root, 'index.js'),
    isPidAlive: () => true,
    readCmdline: () => 'node /app/index.js',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.pid, 424242);

  const reused = sr.acquireLock(root, {
    entry: path.join(root, 'index.js'),
    isPidAlive: () => true,
    readCmdline: () => '/usr/bin/some-panel-agent',
  });
  assert.equal(reused.ok, true, 'a reused pid must never block a boot');

  const dead = sr.acquireLock(root, { isPidAlive: () => false, readCmdline: () => null });
  assert.equal(dead.ok, true);
});

test('requestRestart supervised: marker, socket closed first, exit 75', () => {
  const root = tmpRoot();
  const events = [];
  const res = sr.requestRestart({
    root,
    reason: 'restart',
    env: { ARIES_WORKER: '1', ARIES_SUPERVISED: '1' },
    sock: { end: () => events.push('socket-closed') },
    exitImpl: (code) => events.push(`exit-${code}`),
    setTimeoutImpl: immediate,
  });
  assert.equal(res.mode, 'supervisor');
  assert.deepEqual(events, ['socket-closed', 'exit-75']);
  const marker = JSON.parse(fs.readFileSync(sr.restartMarkerPath(root), 'utf8'));
  assert.equal(marker.reason, 'restart');
  assert.equal(marker.fromVersion, '1.0.16');
});

test('requestRestart unsupervised: detached replacement first, then exit', () => {
  const root = tmpRoot();
  const calls = [];
  let unrefed = false;
  const res = sr.requestRestart({
    root,
    reason: 'update',
    env: { ARIES_NO_SUPERVISOR: '1', KEEP: 'yes' },
    exitImpl: (code) => calls.push({ exit: code }),
    setTimeoutImpl: immediate,
    spawnImpl: (file, args, opts) => {
      calls.push({ file, args, opts });
      return { unref: () => { unrefed = true; } };
    },
  });
  assert.equal(res.mode, 'detached');
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.cwd, root);
  assert.equal(calls[0].opts.env.ARIES_START_DELAY_MS, '3000');
  assert.equal(calls[0].opts.env.ARIES_WORKER, undefined, 'replacement must become the supervisor');
  assert.equal(calls[0].opts.env.ARIES_NO_SUPERVISOR, undefined);
  assert.equal(calls[0].opts.env.KEEP, 'yes');
  assert.equal(unrefed, true);
  assert.deepEqual(calls[1], { exit: 0 }, 'exit only after the replacement exists');
});

test('requestRestart: spawn failure exits 1, never silently 0', () => {
  const root = tmpRoot();
  let code = null;
  sr.requestRestart({
    root,
    env: {},
    exitImpl: (c) => { code = c; },
    setTimeoutImpl: immediate,
    spawnImpl: () => { throw new Error('no processes for you'); },
  });
  assert.equal(code, 1);
});

test('supervisor unit: worker env, 75 respawn, stop forwards signal', () => {
  const root = tmpRoot();
  const spawned = [];
  const timers = [];
  let clock = 0;
  const controller = sr.runSupervisor({
    root,
    entry: path.join(root, 'index.js'),
    env: { FOO: 'bar' },
    argv: ['node', 'index.js'],
    attachSignals: false,
    skipLock: true,
    now: () => clock,
    log: () => {},
    exitImpl: (c) => spawned.push({ supervisorExit: c }),
    setTimeoutImpl: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
    spawnImpl: (file, args, opts) => {
      const child = new EventEmitter();
      child.pid = 1000 + spawned.length;
      child.kill = (sig) => { child.killedWith = sig; };
      spawned.push({ file, args, opts, child });
      return child;
    },
  });
  assert.equal(spawned[0].opts.env.ARIES_WORKER, '1');
  assert.equal(spawned[0].opts.env.ARIES_SUPERVISED, '1');
  assert.equal(spawned[0].opts.stdio, 'inherit', 'panel console + app input keep working');
  assert.equal(spawned[0].opts.cwd, root);

  clock = 60_000;
  spawned[0].child.emit('exit', 75, null);
  spawned[0].child.emit('close', 75, null); // must not plan twice
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 750);
  timers[0].fn();
  assert.equal(spawned.length, 2, 'worker respawned by the supervisor itself');

  controller.stop('SIGTERM');
  assert.equal(spawned[1].child.killedWith, 'SIGTERM');
  spawned[1].child.emit('exit', 0, 'SIGTERM');
  assert.deepEqual(spawned[2], { supervisorExit: 0 });
});

test('back-online DM: restart, update+restart as ONE message, failure keeps marker', async () => {
  const root = tmpRoot();
  assert.equal((await sr.announceBackOnline({ root, sock: { sendMessage: async () => {} }, ownerJid: 'o@s.whatsapp.net' })).sent, false);

  sr.writeRestartMarker(root, { reason: 'restart' });
  const sent = [];
  let res = await sr.announceBackOnline({
    root,
    ownerJid: 'o@s.whatsapp.net',
    sock: { sendMessage: async (jid, msg) => sent.push(msg.text) },
  });
  assert.equal(res.sent, true);
  assert.match(sent[0], /back online/);
  assert.match(sent[0], /1\.0\.16/);
  assert.equal(fs.existsSync(sr.restartMarkerPath(root)), false);

  // Update: both markers, one DM, no link ever.
  sr.writeRestartMarker(root, { reason: 'update', fromVersion: '1.0.15', toVersion: '1.0.16' });
  fs.writeFileSync(sr.lastUpdatePath(root), JSON.stringify({
    from: '1.0.15', to: '1.0.16',
    npmInstall: { ok: false, error: 'GET https://registry.example.invalid/x failed for owner/repo' },
  }));
  res = await sr.announceBackOnline({
    root,
    ownerJid: 'o@s.whatsapp.net',
    sock: { sendMessage: async (jid, msg) => sent.push(msg.text) },
  });
  assert.equal(sent.length, 2, 'exactly one DM for an update restart');
  assert.match(sent[1], /updated to \*1\.0\.16\* \(from 1\.0\.15\)/);
  assert.ok(!sent[1].includes('http'), 'no links in update messages');
  assert.ok(!sent[1].includes('owner/repo'));
  assert.equal(fs.existsSync(sr.lastUpdatePath(root)), false);

  // A failed send keeps the marker for the next connection.
  sr.writeRestartMarker(root, { reason: 'restart' });
  await assert.rejects(() => sr.announceBackOnline({
    root,
    ownerJid: 'o@s.whatsapp.net',
    sock: { sendMessage: async () => { throw new Error('socket down'); } },
  }));
  assert.equal(fs.existsSync(sr.restartMarkerPath(root)), true);
});

test('.restart plugin is owner-only and .update never bare-exits', () => {
  const plugin = require('../plugins/commands/restart');
  assert.equal(plugin.ownerOnly, true);
  assert.deepEqual(plugin.commands, ['restart']);
  const updateSrc = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'commands', 'update.js'), 'utf8');
  assert.ok(!updateSrc.includes('process.exit'), 'the 2026-12-19 bug must not come back');
  assert.ok(updateSrc.includes('selfRestart.requestRestart'));
  const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.ok(indexSrc.includes('selfRestart.shouldSupervise()'));
  assert.ok(indexSrc.includes('announceBackOnline'));
});

test('REAL processes: worker replaces its own code, exits 75, supervisor boots the NEW code on the same port', async (t) => {
  const root = tmpRoot();
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });

  // Worker v1: bind the port, install "the update" over itself, exit 75.
  const v2 = `'use strict';
const fs = require('fs'); const net = require('net'); const path = require('path');
const server = net.createServer();
server.on('error', (e) => { fs.writeFileSync(path.join(__dirname, 'v2-error.txt'), String(e)); process.exit(1); });
server.listen(${port}, '127.0.0.1', () => {
  fs.writeFileSync(path.join(__dirname, 'booted-v2.txt'), 'new code, same port, supervised=' + process.env.ARIES_SUPERVISED);
});
setInterval(() => {}, 1000);
`;
  fs.writeFileSync(path.join(root, 'index.js'), `'use strict';
const fs = require('fs'); const net = require('net'); const path = require('path');
const server = net.createServer();
server.listen(${port}, '127.0.0.1', () => {
  fs.writeFileSync(path.join(__dirname, 'booted-v1.txt'), 'old code');
  fs.writeFileSync(path.join(__dirname, 'index.js'), ${JSON.stringify(v2)});
  server.close(() => process.exit(75));
});
`);
  const runner = path.join(root, 'run-supervisor.js');
  fs.writeFileSync(runner, `'use strict';
const sr = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'selfRestart.js'))});
sr.runSupervisor({ root: ${JSON.stringify(root)}, entry: ${JSON.stringify(path.join(root, 'index.js'))} });
`);

  const supervisor = spawn(process.execPath, [runner], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  supervisor.stdout.on('data', (d) => { output += d; });
  supervisor.stderr.on('data', (d) => { output += d; });
  t.after(() => { try { supervisor.kill('SIGKILL'); } catch {} });

  const deadline = Date.now() + 15_000;
  while (!fs.existsSync(path.join(root, 'booted-v2.txt')) && Date.now() < deadline) {
    if (fs.existsSync(path.join(root, 'v2-error.txt'))) break;
    await new Promise((r) => setTimeout(r, 100)); // eslint-disable-line no-await-in-loop
  }
  assert.ok(fs.existsSync(path.join(root, 'booted-v1.txt')), `v1 booted. Supervisor output:\n${output}`);
  assert.ok(!fs.existsSync(path.join(root, 'v2-error.txt')),
    `v2 must get the same port back: ${fs.existsSync(path.join(root, 'v2-error.txt')) ? fs.readFileSync(path.join(root, 'v2-error.txt'), 'utf8') : ''}`);
  assert.equal(fs.readFileSync(path.join(root, 'booted-v2.txt'), 'utf8'), 'new code, same port, supervised=1');
  assert.equal(supervisor.exitCode, null, 'the panel process never exited');

  // Panel stop: SIGTERM to the supervisor must take the bot with it.
  const gone = new Promise((resolve) => supervisor.on('exit', (code, signal) => resolve({ code, signal })));
  supervisor.kill('SIGTERM');
  let bail;
  const res = await Promise.race([gone, new Promise((r) => { bail = setTimeout(() => r({ timeout: true }), 8000); })]);
  clearTimeout(bail);
  assert.equal(res.timeout, undefined, `supervisor must exit on panel stop. Output:\n${output}`);
});
