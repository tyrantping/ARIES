'use strict';
/**
 * lib/selfRestart.js — ARIES MD 1.0.16: the bot restarts ITSELF.
 *
 * Why this exists (live report, 2026-12-19): .update installed the new
 * version correctly, then did process.exit(0) and trusted the panel to
 * bring the bot back. The owner's panel does not auto-restart, so the
 * panel simply showed "stopped" and the bot stayed dead until he
 * restarted it by hand. "The bot doesn't have the energy to restart
 * itself" was exactly right.
 *
 * The obvious fix — spawn a detached replacement, then exit — is NOT
 * reliable on Pterodactyl-style panels (bot-hosting.net class): the
 * start command is the container's main process, and when that process
 * exits the panel can stop the whole container, detached children and
 * all. setsid does not save a child from its container being stopped.
 *
 * So the design is the other way round: THE PANEL'S PROCESS NEVER EXITS.
 *
 *   node index.js            <- what the panel runs: a tiny supervisor
 *     └─ node index.js       <- the real bot (ARIES_WORKER=1)
 *
 * The supervisor requires nothing but this file (fs/path/child_process),
 * spawns the bot as its child with stdio inherited (panel console and
 * the "App input" box keep working), and watches it:
 *
 *   - child exits 75  -> intentional restart (.restart / .update).
 *                        Respawn after 750 ms, so the dashboard port
 *                        and the WhatsApp socket are fully released.
 *                        The new child loads whatever code is on disk
 *                        NOW, which is the whole point after an update.
 *   - child crashes   -> respawn with backoff (2s, 5s, 10s, 20s, 30s).
 *   - crash loop      -> more than 5 crashes that each lived under
 *                        30 s (or 8 lightning intentional restarts):
 *                        STOP, log it in plain words, exit 1 so the
 *                        panel honestly shows stopped instead of a bot
 *                        spinning forever.
 *   - panel stops us  -> SIGTERM/SIGINT is forwarded to the child; the
 *                        supervisor exits only after the child is gone
 *                        (SIGKILL after 10 s if it will not go).
 *
 * One supervisor only: data/supervisor.lock.json records the supervisor
 * pid. A second supervisor that finds a VERIFIED live one (pid alive
 * AND, on Linux, /proc/<pid>/cmdline really is this bot — pids get
 * reused in containers) refuses to start a second bot on the same
 * session. A stale or unverifiable lock is simply taken over.
 *
 * If the bot is somehow running WITHOUT the supervisor
 * (ARIES_NO_SUPERVISOR=1, or a host that runs the worker directly),
 * .restart/.update fall back to the detached-replacement trick:
 * spawn a new detached supervisor (detached:true = its own session on
 * POSIX), give it a start delay so the old process has released the
 * port, then exit. Honest caveat: on a panel that stops the container
 * when the main process exits, that fallback child can still be
 * killed. It is a fallback, not the design.
 *
 * Back-online DM: a restart writes data/restart-marker.json before
 * exiting; .update already writes data/last-update.json. On the next
 * WhatsApp connection the worker reads both, sends ONE owner DM
 * ("back online, version X"), and deletes the markers only after the
 * send succeeds.
 *
 * Nothing here touches sessions/, data/aries.json, .env, or
 * data/private/ (the .addkey key). The updater already preserves all
 * of those; a restart is just a new process reading the same disk.
 *
 * Escape hatch: ARIES_NO_SUPERVISOR=1 runs the bot directly, exactly
 * like 1.0.15. --dry-run / --self-test never supervise.
 */

const fs = require('fs');
const path = require('path');
const { spawn: realSpawn } = require('child_process');

const RESTART_EXIT_CODE = 75;
const RAPID_CRASH_MS = 30_000;
const RAPID_RESTART_MS = 10_000;
const MAX_RAPID_CRASHES = 5;
const MAX_RAPID_RESTARTS = 8;
const CRASH_BACKOFF_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
const INTENTIONAL_DELAY_MS = 750;

function projectRootDefault() {
  return path.join(__dirname, '..');
}

function isSupervised(env) {
  const e = env || process.env;
  return e.ARIES_WORKER === '1' && e.ARIES_SUPERVISED === '1';
}

/** Should this process become the supervisor instead of the bot? */
function shouldSupervise(env, argv) {
  const e = env || process.env;
  const args = argv || process.argv;
  if (e.ARIES_WORKER === '1') return false;
  if (e.ARIES_NO_SUPERVISOR === '1') return false;
  if (args.includes('--dry-run') || args.includes('--self-test')) return false;
  return true;
}

/**
 * Decide what to do when the worker exits. Pure and testable.
 * state: { rapidCrashes, rapidRestarts }
 * Returns { action: 'restart'|'stop'|'giveup', delayMs, state, reason }
 */
function planChildExit(input) {
  const o = input || {};
  const state = {
    rapidCrashes: (o.state && o.state.rapidCrashes) || 0,
    rapidRestarts: (o.state && o.state.rapidRestarts) || 0,
  };
  const uptimeMs = Number.isFinite(o.uptimeMs) ? o.uptimeMs : 0;

  if (o.stopping) {
    return { action: 'stop', delayMs: 0, state, reason: 'panel asked us to stop' };
  }

  if (o.code === RESTART_EXIT_CODE && !o.signal) {
    state.rapidRestarts = uptimeMs < RAPID_RESTART_MS ? state.rapidRestarts + 1 : 0;
    state.rapidCrashes = 0;
    if (state.rapidRestarts > MAX_RAPID_RESTARTS) {
      return {
        action: 'giveup',
        delayMs: 0,
        state,
        reason: `the bot asked to restart ${state.rapidRestarts} times in a row, each time within ${RAPID_RESTART_MS / 1000}s of starting — that is a restart loop, not a restart`,
      };
    }
    return { action: 'restart', delayMs: INTENTIONAL_DELAY_MS, state, reason: 'intentional restart (.restart or .update)' };
  }

  // Anything else is a crash — including exit 0: the worker should
  // never simply finish. If it did, something ended it, and the right
  // answer on a panel with no auto-restart is still "come back".
  if (uptimeMs < RAPID_CRASH_MS) {
    state.rapidCrashes += 1;
  } else {
    state.rapidCrashes = 0;
  }
  state.rapidRestarts = 0;
  if (state.rapidCrashes > MAX_RAPID_CRASHES) {
    return {
      action: 'giveup',
      delayMs: 0,
      state,
      reason: `the bot crashed ${state.rapidCrashes} times in a row, each time within ${RAPID_CRASH_MS / 1000}s of starting`,
    };
  }
  const idx = Math.min(Math.max(state.rapidCrashes - 1, 0), CRASH_BACKOFF_MS.length - 1);
  return {
    action: 'restart',
    delayMs: state.rapidCrashes === 0 ? CRASH_BACKOFF_MS[0] : CRASH_BACKOFF_MS[idx],
    state,
    reason: o.signal ? `killed by ${o.signal}` : `exited with code ${o.code}`,
  };
}

// ---- supervisor lock -----------------------------------------------------

function lockPath(root) {
  return path.join(root, 'data', 'supervisor.lock.json');
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function readCmdlineDefault(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
  } catch {
    return null;
  }
}

/**
 * Take the supervisor lock, or report a verified live supervisor.
 * Verified = pid alive AND (no /proc to check, OR the cmdline really
 * contains this bot's entry file). Pids are reused in containers, so
 * "some process with that pid exists" alone must never block a boot.
 */
function acquireLock(root, opts) {
  const o = opts || {};
  const file = lockPath(root);
  const entryName = path.basename(o.entry || 'index.js');
  const alive = o.isPidAlive || pidAlive;
  const cmdline = o.readCmdline || readCmdlineDefault;
  try {
    const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    const pid = Number(existing && existing.pid);
    if (pid && pid !== process.pid && alive(pid)) {
      const cmd = cmdline(pid);
      if (cmd === null || String(cmd).includes(entryName)) {
        return { ok: false, pid, file };
      }
      // Pid was reused by something else — the lock is stale.
    }
  } catch { /* no lock / unreadable lock: take it */ }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, 2));
  } catch { /* a lock we cannot write must never stop the bot booting */ }
  return { ok: true, pid: process.pid, file };
}

function releaseLock(root) {
  try {
    const file = lockPath(root);
    const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number(existing && existing.pid) === process.pid) fs.unlinkSync(file);
  } catch { /* already gone */ }
}

// ---- supervisor ------------------------------------------------------------

/**
 * Run the supervisor. Spawns the worker, respawns it per planChildExit,
 * forwards stop signals. Returns a small controller (tests), or null
 * when another verified supervisor already owns this install.
 */
function runSupervisor(opts) {
  const o = opts || {};
  const root = o.root || projectRootDefault();
  const entry = o.entry || path.join(root, 'index.js');
  const env = o.env || process.env;
  const argv = o.argv || process.argv;
  const spawnImpl = o.spawnImpl || realSpawn;
  const log = o.log || ((m) => console.log(`[aries-supervisor] ${m}`));
  const exitImpl = o.exitImpl || ((code) => process.exit(code));
  const now = o.now || (() => Date.now());
  const setTimeoutImpl = o.setTimeoutImpl || setTimeout;

  const lock = o.skipLock ? { ok: true } : acquireLock(root, { entry, isPidAlive: o.isPidAlive, readCmdline: o.readCmdline });
  if (!lock.ok) {
    log(`Another ARIES supervisor (pid ${lock.pid}) already runs this install — not starting a second bot on the same session.`);
    exitImpl(1);
    return null;
  }

  let child = null;
  let stopping = false;
  let state = { rapidCrashes: 0, rapidRestarts: 0 };
  let respawnTimer = null;
  let killTimer = null;

  function spawnWorker() {
    const workerEnv = {
      ...env,
      ARIES_WORKER: '1',
      ARIES_SUPERVISED: '1',
      ARIES_SUPERVISOR_PID: String(process.pid),
    };
    delete workerEnv.ARIES_START_DELAY_MS;
    const startedAt = now();
    child = spawnImpl(process.execPath, [...(o.execArgv || process.execArgv || []), entry, ...argv.slice(2)], {
      cwd: root,
      env: workerEnv,
      stdio: 'inherit',
    });
    log(`Bot process started (pid ${child.pid || 'unknown'}). This supervisor stays alive, so .restart and .update never need the panel.`);

    child.on('error', (err) => {
      log(`Could not start the bot process: ${err.message}`);
    });
    // 'exit' normally, 'close' as well: after a spawn failure Node may
    // fire only 'close'. The guard makes sure we plan exactly once.
    let planned = false;
    const onGone = (code, signal) => {
      if (planned) return;
      planned = true;
      const uptimeMs = now() - startedAt;
      child = null;
      const plan = planChildExit({ code, signal, uptimeMs, state, stopping });
      state = plan.state;
      if (plan.action === 'stop') {
        releaseLock(root);
        exitImpl(0);
        return;
      }
      if (plan.action === 'giveup') {
        log('STOPPING. ' + plan.reason + '.');
        log('Restarting forever would not fix that, so ARIES is stopping honestly. Read the error above, fix it, then start the bot from the panel once. Sessions, data and your saved key are untouched on disk.');
        releaseLock(root);
        exitImpl(1);
        return;
      }
      log(`Bot process ${plan.reason} after ${Math.round(uptimeMs / 1000)}s — starting it again in ${plan.delayMs} ms, on whatever code is on disk now.`);
      respawnTimer = setTimeoutImpl(() => {
        respawnTimer = null;
        if (!stopping) spawnWorker();
      }, plan.delayMs);
    };
    child.on('exit', onGone);
    child.on('close', onGone);
    return child;
  }

  function stop(signal) {
    if (stopping) return;
    stopping = true;
    if (respawnTimer) clearTimeout(respawnTimer);
    if (!child) {
      releaseLock(root);
      exitImpl(0);
      return;
    }
    log(`Panel sent ${signal || 'stop'} — passing it to the bot and waiting for it to close.`);
    try { child.kill(signal || 'SIGTERM'); } catch { /* already gone */ }
    killTimer = setTimeoutImpl(() => {
      try { if (child) child.kill('SIGKILL'); } catch { /* already gone */ }
    }, 10_000);
    if (killTimer && typeof killTimer.unref === 'function') killTimer.unref();
  }

  if (o.attachSignals !== false) {
    process.on('SIGTERM', () => stop('SIGTERM'));
    process.on('SIGINT', () => stop('SIGINT'));
  }

  const startDelay = Number(env.ARIES_START_DELAY_MS) || 0;
  if (startDelay > 0) {
    log(`Waiting ${startDelay} ms for the old process to release the port and session…`);
    respawnTimer = setTimeoutImpl(() => { respawnTimer = null; if (!stopping) spawnWorker(); }, startDelay);
  } else {
    spawnWorker();
  }

  return { child: () => child, stop, state: () => state };
}

// ---- asking for a restart (worker side) -----------------------------------

function restartMarkerPath(root) {
  return path.join(root, 'data', 'restart-marker.json');
}

function lastUpdatePath(root) {
  return path.join(root, 'data', 'last-update.json');
}

function currentVersion(root) {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || 'unknown');
  } catch {
    return 'unknown';
  }
}

function writeRestartMarker(root, info) {
  const file = restartMarkerPath(root);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      reason: (info && info.reason) || 'restart',
      at: new Date().toISOString(),
      fromVersion: (info && info.fromVersion) || currentVersion(root),
      toVersion: (info && info.toVersion) || null,
    }, null, 2));
    return file;
  } catch {
    return null; // a marker we cannot write must never block the restart
  }
}

/**
 * Detached fallback for an unsupervised process. Returns true when a
 * replacement supervisor was spawned. The replacement waits
 * ARIES_START_DELAY_MS before starting the bot, so this process has
 * released the dashboard port and the WhatsApp session first.
 */
function spawnDetachedReplacement(o) {
  const root = o.root;
  const entry = o.entry || path.join(root, 'index.js');
  const spawnImpl = o.spawnImpl || realSpawn;
  const env = { ...(o.env || process.env), ARIES_START_DELAY_MS: String(o.startDelayMs || 3000) };
  delete env.ARIES_WORKER;
  delete env.ARIES_SUPERVISED;
  delete env.ARIES_SUPERVISOR_PID;
  delete env.ARIES_NO_SUPERVISOR;
  const child = spawnImpl(process.execPath, [...(o.execArgv || process.execArgv || []), entry], {
    cwd: root,
    env,
    detached: true, // own session/process group on POSIX
    stdio: 'inherit',
  });
  if (child && typeof child.unref === 'function') child.unref();
  return child;
}

/**
 * Restart this bot, properly, after `delayMs` (so the reply that
 * announced it has time to send).
 *
 * Supervised (the normal 1.0.16 path): close the WhatsApp socket
 * cleanly and exit 75. The supervisor — the process the panel is
 * actually running — never exited, so it simply starts the bot again.
 * Unsupervised: spawn a detached supervisor first, then exit. If even
 * that throws, exit 1 (a panel that does auto-restart on failure gets
 * its chance; a panel that does not was never going to help anyway).
 */
function requestRestart(opts) {
  const o = opts || {};
  const root = o.root || projectRootDefault();
  const env = o.env || process.env;
  const exitImpl = o.exitImpl || ((code) => process.exit(code));
  const setTimeoutImpl = o.setTimeoutImpl || setTimeout;
  const supervised = isSupervised(env);
  const marker = o.writeMarker === false ? null : writeRestartMarker(root, o);

  setTimeoutImpl(() => {
    // Release WhatsApp cleanly first, so the new process is not
    // fighting the old socket for the session (440 replaced).
    try {
      if (o.sock && typeof o.sock.end === 'function') o.sock.end(undefined);
    } catch { /* socket already down */ }
    setTimeoutImpl(() => {
      if (supervised) {
        exitImpl(RESTART_EXIT_CODE);
        return;
      }
      try {
        spawnDetachedReplacement({ ...o, root, env });
        exitImpl(0);
      } catch (err) {
        console.error(`[aries] Could not spawn a replacement process (${err.message}) — exiting with code 1 so a panel that restarts on failure can bring the bot back.`);
        exitImpl(1);
      }
    }, o.socketCloseMs === undefined ? 300 : o.socketCloseMs);
  }, o.delayMs === undefined ? 1500 : o.delayMs);

  return { mode: supervised ? 'supervisor' : 'detached', marker };
}

// ---- back-online DM ---------------------------------------------------------

function readJsonQuiet(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** No update message may carry a link or a repo name (1.0.7 rule). */
function scrub(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/g, 'the update source')
    .replace(/[\w.-]+\/[\w.-]+/g, 'the update source');
}

function backOnlineText(input) {
  const o = input || {};
  const version = o.version || 'unknown';
  if (o.update && o.update.to) {
    const npmNote = o.update.npmInstall && o.update.npmInstall.ok === false
      ? `\n⚠️ npm install reported a problem during the update (${scrub(o.update.npmInstall.error || 'see logs')}).`
      : '';
    return `✅ ARIES MD is back online — updated to *${o.update.to}* (from ${o.update.from || 'unknown'}).\n`
      + `Version now: ${version}\n`
      + `It restarted itself. No panel restart was needed.${npmNote}`;
  }
  return `✅ ARIES MD is back online.\nVersion: ${version}\nThe restart worked — no panel restart was needed.`;
}

/**
 * On WhatsApp connection: if a restart/update marker is waiting, DM
 * the owner once and clear the markers. Markers are deleted only after
 * a successful send, so a failed send retries on the next connection
 * instead of silently eating the news.
 */
async function announceBackOnline(opts) {
  const o = opts || {};
  const root = o.root || projectRootDefault();
  const update = readJsonQuiet(lastUpdatePath(root));
  const restart = readJsonQuiet(restartMarkerPath(root));
  if (!update && !restart) return { sent: false, reason: 'no marker' };

  let ownerJid = o.ownerJid || null;
  if (!ownerJid) {
    try {
      const { resolveEffectiveOwnerJid } = require('../auth/owner');
      ownerJid = resolveEffectiveOwnerJid(o.config || {}, o.db);
    } catch { /* owner unknown yet */ }
  }
  if (!ownerJid || !o.sock || typeof o.sock.sendMessage !== 'function') {
    return { sent: false, reason: 'owner unknown' };
  }

  const text = backOnlineText({ update, restart, version: o.version || currentVersion(root) });
  await o.sock.sendMessage(ownerJid, { text });
  for (const file of [lastUpdatePath(root), restartMarkerPath(root)]) {
    try { fs.unlinkSync(file); } catch { /* already gone */ }
  }
  return { sent: true, text, ownerJid };
}

module.exports = {
  RESTART_EXIT_CODE,
  MAX_RAPID_CRASHES,
  MAX_RAPID_RESTARTS,
  shouldSupervise,
  isSupervised,
  planChildExit,
  acquireLock,
  releaseLock,
  runSupervisor,
  requestRestart,
  spawnDetachedReplacement,
  writeRestartMarker,
  announceBackOnline,
  backOnlineText,
  currentVersion,
  restartMarkerPath,
  lastUpdatePath,
  lockPath,
};
