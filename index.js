'use strict';

/**
 * index.js — ARIES MD boot.
 *
 *   node index.js                  connect WhatsApp + dashboard
 *   node index.js --dry-run        load plugins, validate config, start the
 *                                  dashboard on an ephemeral port, print
 *                                  "DRY RUN OK: N plugins, M commands",
 *                                  exit 0 WITHOUT connecting to WhatsApp.
 *   node index.js --self-test      alias of --dry-run
 *
 * Browser identity:
 *   WA_BROWSER=web (default)     → Browsers.ubuntu('Chrome') — "Chrome (Ubuntu)"
 *   WA_BROWSER=android (opt-in)  → Browsers.android('Chrome') — "Android (Chrome)"
 *   If the Browsers helpers are missing in the installed Baileys version,
 *   falls back to the raw array form ['Ubuntu','Chrome','22.04.4'].
 */

// 1.0.16 SELF-RESTART: the process the panel runs becomes a tiny
// supervisor and NEVER exits; the bot runs as its child. That is the
// whole fix for ".update installed, then the panel showed stopped" —
// the old code exited and trusted the panel to restart it, and the
// owner's panel does not. A detached replacement would not be safe
// either: Pterodactyl-style panels can stop the container when the
// main process exits, children and all. See lib/selfRestart.js.
// --dry-run / --self-test and ARIES_NO_SUPERVISOR=1 run the bot directly.
const selfRestart = require('./lib/selfRestart');
if (selfRestart.shouldSupervise()) {
  selfRestart.runSupervisor({ root: __dirname, entry: __filename });
  return;
}

try {
  require('dotenv').config();
} catch {
  // dotenv not installed yet (coordinator runs npm install) — env vars
  // are still read from process.env.
}

const { config, validateConfig } = require('./config');
const logger = require('./lib/logger');
const db = require('./lib/database');
const pluginLoader = require('./lib/pluginLoader');
const commandHandler = require('./lib/commandHandler');
const scheduler = require('./lib/scheduler');
const updateManager = require('./lib/updateManager');
const pairing = require('./auth/pairing');
const { loadAuth, clearSession } = require('./auth/session');
const { resolvePublicUrl, resolvePublicUrlAsync } = require('./lib/publicUrl');
const statusHandler = require('./lib/statusHandler');
const antiGuard = require('./lib/antiGuard');
const { messageStore } = require('./lib/messageStore');
const permissions = require('./lib/permissions');
const viewonceTrigger = require('./lib/viewonceTrigger');
const labCapture = require('./lib/labCapture'); // 1.0.14 LAB: off by default, in-memory only
const labResponses = require('./lib/labResponses'); // 1.0.22: armed tap-back proof + in-memory group recorder
const statusDiary = require('./lib/statusDiary'); // 1.0.23: in-memory status/channel diary
const callAssistant = require('./lib/callAssistant'); // 1.0.15 CALLS: optional voip, off by default, fail soft
const { extractViewOnce, tryDownloadViewOnce, upsertViewOnce } = viewonceTrigger;
const viewOnceCache = viewonceTrigger.cache; // recent view-once messages, by id
const cacheViewOnce = viewonceTrigger.cacheViewOnce;

const DRY_RUN = process.argv.includes('--dry-run') || process.argv.includes('--self-test');

// Latest public URL known to the boot code (read by the pairing banner).
const publicUrlHolder = { url: null };

function getBrowserIdentity() {
  // Defensive: verify the Browsers API of the installed Baileys at runtime.
  let Browsers = null;
  try {
    ({ Browsers } = require('@whiskeysockets/baileys'));
  } catch (err) {
    logger.warn('boot', `Could not load Baileys Browsers API: ${err.message}`);
  }
  if (config.WA_BROWSER === 'android') {
    if (Browsers && typeof Browsers.android === 'function') return Browsers.android('Chrome');
    logger.warn('boot', 'Browsers.android missing in installed Baileys — using array fallback ["Android","Chrome",""]');
    return ['Android', 'Chrome', ''];
  }
  if (Browsers && typeof Browsers.ubuntu === 'function') return Browsers.ubuntu('Chrome');
  logger.warn('boot', 'Browsers.ubuntu missing in installed Baileys — using array fallback ["Ubuntu","Chrome","22.04.4"]');
  return ['Ubuntu', 'Chrome', '22.04.4'];
}

function browserLabel() {
  return config.WA_BROWSER === 'android' ? 'Android (Chrome)' : 'Chrome (Ubuntu)';
}

/** Start the dashboard server (owned by dashboard/server.js). */
function startDashboard(port) {
  try {
    const { createServer } = require('./dashboard/server');
    // createServer listens itself (opts.port; PORT=0 = ephemeral) and
    // returns { app, server, port, ready, setConnectionState,
    // setPairingState, close }.
    // createServer logs "Dashboard listening on port …" itself when it
    // starts listening — index.js must not log it a second time.
    const dash = createServer({ config, db, logger, pluginLoader, updateManager }, { port });
    return dash;
  } catch (err) {
    logger.warn('dashboard', `Dashboard unavailable: ${err.message}`);
    return null;
  }
}

/** Evolve periodic check — a discovery pass (pending proposals, Baileys
 * version check, plugin health). Never installs anything and never
 * changes code; that still needs owner approval. */
function evolvePeriodicCheck() {
  try {
    if (updateManager && typeof updateManager.runDiscoveryPass === 'function') {
      updateManager.runDiscoveryPass().catch((err) => {
        logger.error('evolve', `Periodic discovery failed: ${err.message}`);
      });
    } else {
      const pending = updateManager.listProposals('pending');
      logger.info('evolve', `Periodic check: ${pending.length} pending proposal(s).`);
    }
  } catch (err) {
    logger.error('evolve', `Periodic check failed: ${err.message}`);
  }
}

/** View-once watcher hook (messages.update / messages.reaction). Guarded.
 *
 * The old hook looked up a 'viewonce' command that no plugin registers
 * and read toggle 'viewonceWatcher' that no plugin sets, so it always
 * returned early. This one uses the real pieces:
 *   - toggle 'viewoncewatch' (plugins/settings/viewoncewatch.js)
 *   - handleViewOnceEvent from that same plugin
 *   - the view-once cache filled by messages.upsert (see below)
 * Reactions carry no message body, so a reaction can only trigger when
 * the reacted message id is in the cache (i.e. the view-once arrived
 * while the bot was running).
 */
async function viewOnceHook(sock, event, payload) {
  try {
    if (!db.getToggle('viewoncewatch', true)) return;
    const watch = require('./plugins/settings/viewoncewatch');
    if (!watch || typeof watch.handleViewOnceEvent !== 'function') return;
    const entries = Array.isArray(payload) ? payload : [payload];
    for (const entry of entries) {
      if (!entry) continue;
      if (event === 'messages.reaction') {
        // Baileys reaction shape: { key, reaction: { key, text } }.
        const reactedKey = (entry.reaction && entry.reaction.key) || entry.key;
        // In a DM the reactor is the peer — unless the reaction is fromMe
        // (the linked account itself), in which case there is no peer JID
        // to match; the owner check then uses the fromMe flag (1.0.7).
        const fromMe = !!(entry.key && entry.key.fromMe);
        const reactor = fromMe ? null : ((entry.key && (entry.key.participant || entry.key.remoteJid)) || null);
        if (!reactedKey || !reactedKey.id) continue;
        const cached = viewOnceCache.get(reactedKey.id);
        if (!cached) continue;
        if (!permissions.isOwner(reactor, config, db, sock, { fromMe })) continue;
        const buf = await tryDownloadViewOnce(sock, cached.wrapper);
        await watch.handleViewOnceEvent(
          { sock, chatId: cached.chatId, config, db },
          { chatId: cached.chatId, messageId: reactedKey.id, source: 'reaction', mediaBuffer: buf || undefined, mediaType: cached.type, mimetype: cached.mimetype }
        );
      } else if (event === 'messages.update') {
        // An update that carries view-once content (rare) — cache it.
        const upd = entry.update || entry;
        const wrapped = extractViewOnce(upd && upd.message ? { message: upd.message } : null);
        if (wrapped && entry.key && entry.key.id) {
          cacheViewOnce(entry.key.id, { chatId: entry.key.remoteJid, ...wrapped, at: Date.now() });
        }
      }
    }
  } catch (err) {
    logger.error('viewonce', `Watcher hook failed: ${err.message}`);
  }
}

async function boot() {
  logger.setLevel(config.LOG_LEVEL);

  // 1. Validate config (dashboard password required when starting dashboard).
  const { warnings } = validateConfig(config, { requireDashboardPass: true });
  for (const w of warnings) logger.warn('config', w);

  // 2. Load plugins.
  const { plugins, errors } = pluginLoader.load();
  const commandCount = pluginLoader.listCommands().length;
  if (errors.length > 0) {
    logger.warn('boot', `${errors.length} plugin file(s) failed to load (isolated, continuing).`);
  }

  // 3. Dashboard.
  const port = DRY_RUN ? 0 : config.PORT;
  const dashboardServer = startDashboard(port);

  // 3b. Public URL — log it as plain clickable lines for panel consoles
  // (bot-hosting.net / KataBump / Pterodactyl have no own domain; the
  // panel console is where the user looks). It is resolved in two steps:
  // instantly from env, then (async, a few seconds max) from the machine's
  // real public IP. It is re-logged when the dashboard first sees a real
  // public Host header (proxy) that differs.
  let currentPublicUrl = null;
  function logPublicUrl(pub) {
    if (!pub || !pub.url) return;
    currentPublicUrl = pub.url;
    publicUrlHolder.url = pub.url;
    logger.info('public-url', `detected via ${pub.source}: ${pub.url}`);
    console.log(`Dashboard: ${pub.url}`);
    console.log(`Pairing page: ${pub.url}/pair   (no login needed)`);
    if (pub.lanUrl && pub.lanUrl !== pub.url) {
      console.log(`Dashboard (LAN): ${pub.lanUrl}`);
    }
  }
  let actualPort = port;
  let urlReady = Promise.resolve();
  if (dashboardServer) {
    if (typeof dashboardServer.setPublicUrlListener === 'function') {
      dashboardServer.setPublicUrlListener((pub) => {
        if (pub && pub.url && pub.url !== currentPublicUrl) {
          logger.info('public-url', `Public URL updated via request Host: ${pub.url}`);
          logPublicUrl(pub);
        }
      });
    }
    try {
      const readyPort = await Promise.race([
        dashboardServer.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (readyPort) actualPort = readyPort;
    } catch { /* dashboard may be unavailable; boot continues */ }
    if (DRY_RUN) {
      // No network in dry-run / tests: env-only resolution.
      logPublicUrl(resolvePublicUrl(process.env, actualPort));
    } else {
      urlReady = resolvePublicUrlAsync(process.env, actualPort)
        .catch(() => resolvePublicUrl(process.env, actualPort))
        .then((pub) => {
          if (dashboardServer && typeof dashboardServer.setDetectedPublicUrl === 'function') {
            dashboardServer.setDetectedPublicUrl(pub);
          }
          if (!currentPublicUrl) logPublicUrl(pub);
        });
    }
  }

  // 4. Scheduler (Evolve periodic checks).
  scheduler.schedule('evolve-check', config.EVOLVE_CHECK_INTERVAL_HOURS, evolvePeriodicCheck);
  scheduler.start('evolve-check');

  if (DRY_RUN) {
    if (dashboardServer) dashboardServer.close();
    scheduler.stopAll();
    console.log(`DRY RUN OK: ${plugins.length} plugins, ${commandCount} commands`);
    process.exit(0);
    return;
  }

  // 5. Connect WhatsApp.
  await connectWhatsApp(dashboardServer, urlReady);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Render a QR string as compact terminal blocks (best effort). */
async function qrForTerminal(text) {
  try {
    const QRCode = require('qrcode');
    return await QRCode.toString(text, { type: 'terminal', small: true });
  } catch {
    return null;
  }
}

async function connectWhatsApp(dashboardServer, urlReady) {
  const {
    default: makeWASocket,
    fetchLatestBaileysVersion,
    DisconnectReason,
  } = require('@whiskeysockets/baileys');

  const pairingState = pairing.createPairingState(browserLabel());
  const MAX_AUTO_OWNER_CODES = 3; // auto codes for OWNER_NUMBER per boot

  let sock = null;
  let gen = 0; // socket generation — events from old sockets are ignored
  let attempt = 0; // consecutive failed connects (backoff)
  let reconnectTimer = null;
  let cachedVersion; // Baileys WA-web version, fetched once
  let versionTried = false;
  let wantNumber = null; // number a code was asked for (web / console / owner)
  let autoOwnerCodes = 0;
  let linked = false;
  let stdinAttached = false;
  let evolveDiscoveryDone = false; // discovery runs once, on first open

  // ---- dashboard sync ---------------------------------------------------
  function syncPairing() {
    pairingState.updatedAt = new Date().toISOString();
    try {
      if (dashboardServer && typeof dashboardServer.setPairingState === 'function') {
        dashboardServer.setPairingState({ ...pairingState, identity: browserLabel() });
      }
    } catch { /* dashboard sync must never break pairing */ }
  }
  function setPairing(patch) {
    Object.assign(pairingState, patch || {});
    syncPairing();
  }
  function syncConnection(state) {
    try {
      if (dashboardServer && typeof dashboardServer.setConnectionState === 'function') {
        dashboardServer.setConnectionState(state);
      }
    } catch { /* ignore */ }
  }

  // ---- console UX -----------------------------------------------------------
  function pairUrl() {
    const base = publicUrlHolder.url
      || (dashboardServer && dashboardServer.getPublicUrl && dashboardServer.getPublicUrl().url)
      || null;
    return base ? `${base}/pair` : null;
  }

  function printOptions() {
    const url = pairUrl();
    const line = '═'.repeat(46);
    const out = [
      '',
      line,
      '  ♈ ARIES MD — LINK YOUR WHATSAPP',
      line,
      '  Pick ONE option:',
      '',
      '  OPTION 1 · QR code',
      url ? `     Open  ${url}` : '     Open the dashboard link above, then add /pair',
      '     and scan the QR with WhatsApp → Linked devices.',
      '',
      '  OPTION 2 · Pairing code (enter your number)',
      url ? `     a) Open  ${url}  and type your number, OR` : '     a) Open the pairing page and type your number, OR',
      '     b) Type your number below (panel "App input" box),',
      '        press Enter, e.g.  254712345678',
      '        (also: "qr" = reprint QR, "new" = fresh QR)',
      line,
      '',
    ];
    for (const l of out) console.log(l);
  }

  function printCodeBox(code, number) {
    const line = '─'.repeat(46);
    console.log('');
    console.log(line);
    console.log(`  PAIRING CODE for +${number}:   ${code}`);
    console.log('  WhatsApp → Linked devices → Link a device');
    console.log('  → "Link with phone number instead" → type the code');
    console.log(line);
    console.log('');
  }

  async function printConsoleQr() {
    if (!pairingState.qrText) {
      console.log('No QR available yet — wait a few seconds and type "qr" again.');
      return;
    }
    const art = await qrForTerminal(pairingState.qrText);
    if (art) {
      console.log('');
      console.log(art);
    }
  }

  async function announcePairing(myGen) {
    // Give the public-IP lookup a moment so the banner shows a real link.
    try {
      await Promise.race([urlReady || Promise.resolve(), sleep(6000)]);
    } catch { /* ignore */ }
    if (myGen !== gen || linked) return;
    await printConsoleQr();
    printOptions();
  }

  // ---- pairing code requests ----------------------------------------------
  /**
   * Request a pairing code for `rawNumber` on the CURRENT socket. Waits for
   * the socket to be genuinely ready (first QR) and retries across socket
   * restarts, so a transient "Connection Closed" never reaches the user
   * unless it keeps happening.
   */
  async function requestCode(rawNumber, source) {
    const digits = pairing.normaliseNumber(rawNumber);
    if (!pairing.isValidNumber(digits)) {
      return {
        ok: false,
        error: 'Invalid number — use the full international number, digits only (e.g. 254712345678).',
      };
    }
    if (linked) return { ok: false, error: 'Already linked.' };
    wantNumber = digits;

    let last = { ok: false, error: 'Pairing is not ready yet — try again in a few seconds.' };
    for (let i = 0; i < 4; i += 1) {
      const target = sock;
      const targetGen = gen;
      if (!target) {
        await sleep(1500);
        continue;
      }
      const res = await pairing.requestPairingCodeSafe(target, digits, {
        timeoutMs: 30000,
        handshakeTimeoutMs: 20000,
      });
      if (res.ok) {
        if (targetGen !== gen) {
          // Socket was replaced while WhatsApp was answering — code is dead.
          last = { ok: false, error: 'Connection restarted — trying again.' };
          await sleep(1000);
          continue;
        }
        setPairing({
          status: 'code',
          code: res.code,
          number: digits,
          codeIssuedAt: new Date().toISOString(),
          error: null,
        });
        logger.info('pairing', `Pairing code issued for +${digits.slice(0, 3)}…${digits.slice(-3)} (${source || 'api'}) — linking as ${browserLabel()}`);
        printCodeBox(res.code, digits);
        return { ok: true, code: res.code };
      }
      last = res;
      if (!res.retryable) break;
      logger.warn('pairing', `Pairing code attempt ${i + 1} failed (${res.error}) — retrying.`);
      await sleep(1500);
    }
    setPairing({ error: last.error });
    logger.warn('pairing', `Pairing code failed: ${last.error}`);
    return { ok: false, error: last.error };
  }

  async function restartSocket(reason) {
    logger.info('connection', `Restarting WhatsApp socket${reason ? ` (${reason})` : ''}.`);
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    const old = sock;
    gen += 1; // invalidate the old socket's handlers
    sock = null;
    try {
      if (old && typeof old.end === 'function') old.end(undefined);
    } catch { /* ignore */ }
    setPairing({ status: 'pending', code: null, qrText: null, number: null, codeIssuedAt: null, error: null });
    await startSocket();
  }

  function scheduleReconnect(delayMs, myGen) {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (myGen !== gen) return;
      startSocket().catch((e) => {
        logger.error('boot', `Reconnect failed: ${e.message}`);
        scheduleReconnect(Math.min(5000 * (attempt + 1), 30000), gen);
      });
    }, delayMs);
  }

  // ---- console input (panel "App input" / terminal) -------------------------
  function attachConsoleInput() {
    if (stdinAttached || !process.stdin) return;
    stdinAttached = true;
    try {
      const rl = require('node:readline').createInterface({ input: process.stdin });
      rl.on('error', () => {});
      rl.on('line', async (raw) => {
        const line = String(raw || '').trim();
        if (!line) return;
        try {
          const cmd = line.toLowerCase();
          if (cmd === 'qr') return await printConsoleQr();
          if (cmd === 'new' || cmd === 'restart') return await restartSocket('console');
          if (cmd === 'help' || cmd === '?') return printOptions();
          const m = /^(?:pair|code)?\s*\+?([0-9][0-9\s\-().]{5,})$/i.exec(line);
          if (m) {
            if (linked) return console.log('Already linked — nothing to pair.');
            console.log('Requesting pairing code…');
            const res = await requestCode(m[1], 'console');
            if (!res.ok) console.log(`Could not get a code: ${res.error}`);
            return undefined;
          }
          console.log('Type your WhatsApp number with country code (e.g. 254712345678), "qr" or "new".');
        } catch (err) {
          logger.error('pairing', `Console input failed: ${err.message}`);
        }
        return undefined;
      });
    } catch (err) {
      logger.warn('pairing', `Console input unavailable: ${err.message}`);
    }
  }

  // Let the dashboard drive pairing (public /pair page).
  if (dashboardServer && typeof dashboardServer.setPairController === 'function') {
    dashboardServer.setPairController({
      requestCode: (number, source) => requestCode(number, source),
      restart: () => restartSocket('pairing page'),
    });
  }

  // ---- socket lifecycle ----------------------------------------------------
  async function startSocket() {
    gen += 1;
    const myGen = gen;
    const { state, saveCreds } = await loadAuth();
    if (myGen !== gen) return null; // superseded while loading auth

    // Fetch the latest WA-web version once (10s timeout); on failure fall
    // back to Baileys' built-in default.
    if (!versionTried) {
      versionTried = true;
      try {
        const fetched = await Promise.race([
          fetchLatestBaileysVersion(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('version fetch timeout')), 10000)),
        ]);
        cachedVersion = fetched.version;
        logger.info('boot', `Using Baileys version ${cachedVersion.join('.')}`);
      } catch (err) {
        logger.warn('boot', `Version fetch failed (${err.message}) — using Baileys default version.`);
      }
      if (myGen !== gen) return null;
    }

    const registered = !!(state.creds && state.creds.registered);
    const thisSock = makeWASocket({
      ...(cachedVersion ? { version: cachedVersion } : {}),
      auth: state,
      browser: getBrowserIdentity(),
      printQRInTerminal: false,
      logger: require('pino')({ level: 'silent' }),
    });
    sock = thisSock;
    // 1.0.15 CALLS: attach the optional voice-call manager to THIS socket
    // (the previous socket's manager is disposed inside, so reconnects
    // never stack listeners). Not awaited and fully guarded: a missing
    // optional package or a native module the panel could not install
    // must never delay or break the link — .calldiag reports it instead.
    // The assistant itself is off by default and only ever answers
    // allowlisted numbers; every other call keeps ringing on the phone.
    try {
      Promise.resolve(callAssistant.attach(thisSock, {
        config, db, logger, isCurrent: () => myGen === gen,
      })).catch((err) => logger.warn('calls', `Call assistant attach failed: ${err.message}`));
    } catch (err) {
      logger.warn('calls', `Call assistant attach failed: ${err.message}`);
    }
    let announced = false;

    thisSock.ev.on('creds.update', saveCreds);

    thisSock.ev.on('connection.update', async (update) => {
      if (myGen !== gen) return; // stale socket
      const { connection, lastDisconnect, qr } = update;

      if (connection === 'connecting') syncConnection('connecting');

      if (qr) {
        // First QR == the Noise handshake is done and WhatsApp sent the
        // pair-device refs. ONLY NOW can a pairing code be requested.
        pairing.markPairReady(thisSock);
        setPairing({
          status: pairingState.code ? 'code' : 'qr',
          qrText: qr,
          error: pairingState.code ? pairingState.error : null,
        });
        if (!announced) {
          announced = true;
          logger.info('pairing', 'Ready to pair — QR received. Open the pairing page or use the number option.');
          announcePairing(myGen).catch(() => {});
          attachConsoleInput();
          // Re-issue a code for a number that was already requested (the
          // socket restarted under it), or auto-issue one for the owner.
          if (wantNumber) {
            requestCode(wantNumber, 'auto-retry').catch(() => {});
          } else if (
            config.PAIRING_METHOD === 'code'
            && pairing.isValidNumber(pairing.normaliseNumber(config.OWNER_NUMBER))
            && autoOwnerCodes < MAX_AUTO_OWNER_CODES
          ) {
            autoOwnerCodes += 1;
            requestCode(config.OWNER_NUMBER, 'owner').catch(() => {});
          }
        }
      }

      if (connection === 'close') {
        syncConnection('close');
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason?.loggedOut || statusCode === 401;
        linked = false;

        if (loggedOut) {
          logger.error('connection', 'Logged out (401) — clearing session; a fresh pairing will start.');
          clearSession();
          wantNumber = null;
          setPairing({
            status: 'pending',
            code: null,
            qrText: null,
            number: null,
            error: 'Logged out — scan the new QR or enter your number to link again.',
          });
          scheduleReconnect(3000, myGen);
          return;
        }
        if (statusCode === DisconnectReason?.connectionReplaced || statusCode === 440) {
          logger.error('connection', 'Connection replaced — this session was opened elsewhere. Not reconnecting.');
          setPairing({ status: 'failed', code: null, qrText: null, error: 'Session opened elsewhere (connection replaced).' });
          return;
        }

        // Any other close (515 restart-required after a successful link,
        // QR timeout 408, network blips): reconnect. 515 is instant.
        const restartRequired = statusCode === (DisconnectReason?.restartRequired || 515);
        attempt += 1;
        const delay = restartRequired ? 500 : Math.min(2000 * attempt, 30000);
        if (pairingState.code) {
          // The code belonged to the dead socket.
          setPairing({ status: 'pending', code: null, qrText: null, number: null, codeIssuedAt: null });
        } else if (!registered) {
          setPairing({ status: 'pending', qrText: null });
        }
        logger.warn('connection', `Connection closed (code ${statusCode}) — reconnecting in ${delay}ms.`);
        scheduleReconnect(delay, myGen);
      } else if (connection === 'open') {
        attempt = 0;
        linked = true;
        wantNumber = null;
        setPairing({ status: 'linked', code: null, qrText: null, number: null, codeIssuedAt: null, error: null });
        syncConnection('open');
        // Auto-detect owner: the linked account becomes the owner when
        // OWNER_NUMBER is not set in the environment. Persisted in the
        // DB, so it survives restarts; env OWNER_NUMBER always wins.
        // Both the phone digits AND the LID are stored: a sender may
        // arrive as a LID JID (123…@lid), which digits alone cannot match.
        // LID sources: the live socket user (Baileys 7.2 sets user.lid)
        // and the saved credentials (creds.me.lid).
        try {
          const identityCandidates = [
            thisSock.user && thisSock.user.id,
            state.creds && state.creds.me && state.creds.me.id,
          ].filter(Boolean).map(String);
          // Prefer the phone JID as the canonical owner number when the
          // socket exposes both phone and LID identities.
          const meId = identityCandidates.find((id) => id.includes('@s.whatsapp.net'))
            || identityCandidates.find((id) => !id.includes('@lid'))
            || identityCandidates[0] || '';
          const digits = meId ? String(meId).split(':')[0].replace(/[^0-9]/g, '') : '';
          const meLid = (thisSock.user && thisSock.user.lid)
            || (state.creds && state.creds.me && state.creds.me.lid)
            || identityCandidates.find((id) => id.includes('@lid')) || '';
          const lidDigits = meLid ? String(meLid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '') : '';
          const envDigits = (config.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
          if (digits && !envDigits) {
            const existing = db.getDetectedOwner ? db.getDetectedOwner() : null;
            if (!existing || existing.digits !== digits || (lidDigits && existing.lid !== lidDigits)) {
              if (db.setDetectedOwner) db.setDetectedOwner(digits, lidDigits || undefined);
              logger.info('owner', `Owner auto-detected: +${digits}${lidDigits ? ` (LID ${lidDigits})` : ''} (linked account)`);
              console.log(`👑 Owner auto-detected: +${digits}${lidDigits ? ` (LID ${lidDigits})` : ''} (linked account) — owner commands now work for this number.`);
            } else {
              logger.info('owner', `Owner (detected): +${digits}${existing.lid ? ` (LID ${existing.lid})` : ''} — source: detected`);
            }
          } else if (envDigits) {
            logger.info('owner', `Owner (env): +${envDigits} — source: env`);
          }
        } catch { /* owner detection must never break the link */ }
        logger.info('connection', 'WhatsApp connected.');
        console.log('');
        console.log('✅ WhatsApp linked — ARIES MD is online. Send .menu to the bot.');
        console.log('');
        // 1.0.4: ARIES EVOLVE discovers immediately on the first
        // successful connection — no waiting for the periodic timer.
        // Fire-and-forget: the pass is best-effort and never blocks
        // or crashes boot (it logs clearly when the panel network
        // blocks the registry check).
        if (!evolveDiscoveryDone) {
          evolveDiscoveryDone = true;
          try {
            if (updateManager && typeof updateManager.runDiscoveryPass === 'function') {
              updateManager.runDiscoveryPass().catch((err) => {
                logger.error('evolve', `Discovery on connect failed: ${err.message}`);
              });
            }
          } catch { /* discovery must never break the link */ }
        }
        // 1.0.16: back-online DM. .restart writes
        // data/restart-marker.json and .update writes
        // data/last-update.json before the bot restarts itself; on the
        // next connection the owner gets ONE DM saying the bot is back
        // and on which version, and the markers are cleared only after
        // that send succeeds. Best-effort and fully guarded — it must
        // never break the link.
        try {
          await selfRestart.announceBackOnline({ sock: thisSock, config, db, root: __dirname });
        } catch { /* back-online DM must never break the link */ }
        // 1.0.8: persistent scheduler — .schedule / .remind / autostatus.
        // Reloads stored jobs on every (re)connect and fires any that
        // came due while the bot was down. Best-effort: never breaks
        // the link. startScheduler is idempotent (re-calling stops old
        // timers first), so reconnects are safe.
        try {
          const { startScheduler } = require('./lib/scheduler');
          startScheduler(thisSock, db, config).catch((err) => {
            logger.error('scheduler', `startScheduler failed: ${err.message}`);
          });
        } catch { /* scheduler must never break the link */ }
      }
    });

    thisSock.ev.on('messages.upsert', async ({ messages, type }) => {
      for (const msg of messages || []) {
        try {
          // 1.0.14 LAB capture: first, fast, no I/O, never throws, and a
          // no-op unless the owner armed it with .labcapture on.
          labCapture.observe(msg, type);
          statusDiary.observeMessage(msg);
        } catch { /* a diagnostic must never break message handling */ }
        try {
          // 1.0.22 Phase 1: records group messages in memory (capped,
          // for .sharehistory) and, only in a chat the owner armed with
          // .sheettest/.loctest/.addresstest, prints what they tapped.
          // Never throws; own try/catch anyway.
          await labResponses.observe(thisSock, msg, { config, db, logger, type });
        } catch { /* a lab observer must never break message handling */ }
        try {
          // Status automation runs for every message, not only commands.
          await statusHandler.handleStatusMessage(thisSock, msg, { config, db, logger });
        } catch (err) {
          logger.error('status', `Status handling failed: ${err.message}`);
        }
        try {
          // View-once arrival + owner reply trigger (no prefix needed).
          await upsertViewOnce(thisSock, msg, { config, db, logger });
        } catch (err) {
          logger.error('viewonce', `View-once handling failed: ${err.message}`);
        }
        try {
          // Anti-delete / anti-edit observer: caches the message (1.0.7)
          // and handles protocol REVOKE / MESSAGE_EDIT seen in upsert.
          await antiGuard.observeUpsertMessage(
            { sock: thisSock, db, config, logger }, msg, messageStore,
          );
        } catch (err) {
          logger.error('antiguard', `Observe failed: ${err.message}`);
        }
        try {
          await commandHandler.handleMessage(thisSock, msg, { config, db });
        } catch (err) {
          logger.error('messages', `upsert handling failed: ${err.message}`);
        }
      }
    });

    thisSock.ev.on('messages.update', async (updates) => {
      await viewOnceHook(thisSock, 'messages.update', updates);
      await antiGuard.handleUpdateEvent(
        { sock: thisSock, db, config, logger }, updates, messageStore,
      ).catch((err) => logger.error('antiguard', `Update handling failed: ${err.message}`));
    });

    thisSock.ev.on('messages.delete', async (item) => {
      await antiGuard.handleDeleteEvent(
        { sock: thisSock, db, config, logger }, item, messageStore,
      ).catch((err) => logger.error('antiguard', `Delete handling failed: ${err.message}`));
    });

    thisSock.ev.on('messages.reaction', async (reactions) => {
      try { statusDiary.observeReactions(reactions); } catch {}
      await viewOnceHook(thisSock, 'messages.reaction', reactions);
    });
    thisSock.ev.on('message-receipt.update', (u) => { try { statusDiary.observeReceipts(u); } catch {} });
    thisSock.ev.on('newsletter.view', (e) => statusDiary.observeNewsletter('view', e));
    thisSock.ev.on('newsletter.reaction', (e) => statusDiary.observeNewsletter('reaction', e));

    if (registered) {
      logger.info('connection', 'Existing session found — reconnecting (no pairing needed).');
    } else if (config.PAIRING_METHOD === 'qr') {
      logger.info('pairing', 'PAIRING_METHOD=qr — no automatic pairing code; use the QR (or enter a number on the pairing page).');
    }

    return thisSock;
  }

  await startSocket();
}

boot().catch((err) => {
  logger.error('boot', `Fatal boot error: ${err.message}`);
  process.exit(1);
});
