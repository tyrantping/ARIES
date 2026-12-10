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
const { resolvePublicUrl } = require('./lib/publicUrl');

const DRY_RUN = process.argv.includes('--dry-run') || process.argv.includes('--self-test');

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

/** Evolve periodic check stub — lists pending proposals for the owner. */
function evolvePeriodicCheck() {
  try {
    const pending = updateManager.listProposals('pending');
    logger.info('evolve', `Periodic check: ${pending.length} pending proposal(s).`);
  } catch (err) {
    logger.error('evolve', `Periodic check failed: ${err.message}`);
  }
}

/** View-once watcher hook (messages.update / messages.reaction). Guarded. */
async function viewOnceHook(sock, event, payload) {
  try {
    if (!db.getToggle('viewonceWatcher', true)) return;
    const plugin = pluginLoader.getCommand('viewonce');
    if (!plugin) return;
    const ctx = {
      sock,
      msg: null,
      sender: null,
      chatId: null,
      isGroup: false,
      args: [],
      text: '',
      quoted: null,
      reply: async () => {},
      config,
      db,
      logger,
      prefix: config.PREFIX,
      command: 'viewonce',
      hookEvent: event,
      hookPayload: payload,
    };
    await plugin.execute(ctx);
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
  // panel console is where the user looks). Re-log when the dashboard
  // first sees a real public Host header (proxy) that differs.
  let currentPublicUrl = null;
  function logPublicUrl(pub) {
    if (!pub || !pub.url) return;
    currentPublicUrl = pub.url;
    logger.info('public-url', `detected via ${pub.source}: ${pub.url}`);
    console.log(`Dashboard: ${pub.url}`);
    console.log(`Pairing page: ${pub.url}/  (login, then Pairing)`);
    if (pub.lanUrl && pub.lanUrl !== pub.url) {
      console.log(`Dashboard (LAN): ${pub.lanUrl}`);
    }
  }
  let actualPort = port;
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
    logPublicUrl(resolvePublicUrl(process.env, actualPort));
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
  await connectWhatsApp(dashboardServer);
}

async function connectWhatsApp(dashboardServer) {
  const {
    default: makeWASocket,
    fetchLatestBaileysVersion,
    DisconnectReason,
    useMultiFileAuthState,
  } = require('@whiskeysockets/baileys');
  void useMultiFileAuthState; // auth handled via auth/session.js

  let attempt = 0;
  let codeAttempts = 0; // max 2 pairing-code attempts per boot
  const pairingState = pairing.createPairingState(browserLabel());

  // Keep the dashboard pairing page in sync with the live state — this
  // was missing in 1.0.0 (the dashboard never received the code or QR).
  function syncPairing() {
    pairingState.updatedAt = new Date().toISOString();
    try {
      if (dashboardServer && typeof dashboardServer.setPairingState === 'function') {
        dashboardServer.setPairingState({ ...pairingState, identity: browserLabel() });
      }
    } catch { /* dashboard sync must never break pairing */ }
  }
  function syncConnection(state) {
    try {
      if (dashboardServer && typeof dashboardServer.setConnectionState === 'function') {
        dashboardServer.setConnectionState(state);
      }
    } catch { /* ignore */ }
  }

  async function startSocket() {
    attempt += 1;
    const { state, saveCreds } = await loadAuth();

    // fetchLatestBaileysVersion with a 10s timeout; fall back to Baileys'
    // built-in default version (omit `version`) on any failure.
    let version;
    try {
      const fetched = await Promise.race([
        fetchLatestBaileysVersion(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('version fetch timeout')), 10000)),
      ]);
      version = fetched.version;
      logger.info('boot', `Using Baileys version ${version.join('.')}`);
    } catch (err) {
      logger.warn('boot', `Version fetch failed (${err.message}) — using Baileys default version.`);
      version = undefined;
    }

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: state,
      browser: getBrowserIdentity(),
      printQRInTerminal: false,
      logger: require('pino')({ level: 'silent' }),
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        logger.info('pairing', 'QR code received — scan it from the dashboard pairing page.');
        pairingState.status = 'qr';
        pairingState.qrText = qr; // dashboard /api/pairing reads qrText, not code
        pairingState.code = null;
        pairingState.error = null;
        syncPairing();
      }

      if (connection === 'close') {
        syncConnection('close');
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        if (statusCode === DisconnectReason?.loggedOut || statusCode === 401) {
          logger.error('connection', 'Logged out (401) — clearing session.');
          clearSession();
          pairingState.status = 'failed';
          pairingState.error = 'Logged out — re-link required.';
          pairingState.code = null;
          pairingState.qrText = null;
          syncPairing();
          return;
        }
        // 515 / restart and other transient closes: reconnect with backoff.
        // A fresh socket is also when a retryable pairing-code failure
        // gets its one retry (see the pairing-code flow below).
        const delay = Math.min(5000 * attempt, 30000);
        logger.warn('connection', `Connection closed (code ${statusCode}) — reconnecting in ${delay}ms.`);
        setTimeout(() => startSocket().catch((e) => logger.error('boot', e.message)), delay);
      } else if (connection === 'open') {
        attempt = 0;
        pairingState.status = 'linked';
        pairingState.code = null;
        pairingState.qrText = null;
        pairingState.error = null;
        syncPairing();
        syncConnection('open');
        logger.info('connection', 'WhatsApp connected.');
      }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
      for (const msg of messages || []) {
        try {
          await commandHandler.handleMessage(sock, msg, { config, db });
        } catch (err) {
          logger.error('messages', `upsert handling failed: ${err.message}`);
        }
      }
    });

    sock.ev.on('messages.update', async (updates) => {
      await viewOnceHook(sock, 'messages.update', updates);
    });

    sock.ev.on('messages.reaction', async (reactions) => {
      await viewOnceHook(sock, 'messages.reaction', reactions);
    });

    // Pairing-code flow (only when no session is registered yet).
    // PAIRING_METHOD=qr skips the code entirely (QR only). Otherwise the
    // code is requested ONCE per socket generation; a retryable failure
    // ("Connection Closed") is NOT permanent — it retries once on the
    // next fresh socket (max 2 attempts per boot), then falls back to QR.
    if (!state.creds || !state.creds.registered) {
      if (config.PAIRING_METHOD === 'qr') {
        logger.info('pairing', 'PAIRING_METHOD=qr — skipping pairing code, use the QR code on the dashboard pairing page.');
      } else if (pairingState.status === 'code' || pairingState.status === 'linked') {
        // Already have a live code / already linked — do not re-request.
      } else if (codeAttempts >= 2) {
        logger.warn('pairing', 'Pairing code already tried twice — use the QR code on the dashboard pairing page.');
      } else {
        const ownerNumber = (config.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
        if (!ownerNumber) {
          logger.warn('pairing', 'OWNER_NUMBER not set — pairing code cannot be requested automatically.');
        } else {
          codeAttempts += 1;
          const res = await pairing.requestPairingCodeSafe(sock, ownerNumber, { timeoutMs: 30000 });
          if (res.ok) {
            pairingState.status = 'code';
            pairingState.code = res.code;
            pairingState.qrText = null;
            pairingState.error = null;
            syncPairing();
            logger.info('pairing', `Pairing code: ${res.code} (linking as ${browserLabel()})`);
          } else if (res.retryable && codeAttempts < 2) {
            pairingState.status = 'retrying';
            pairingState.code = null;
            pairingState.qrText = null;
            pairingState.error = res.error;
            syncPairing();
            logger.warn('pairing', `Pairing code failed (${res.error}) — will retry once after reconnect.`);
          } else if (res.retryable) {
            pairingState.status = 'failed';
            pairingState.code = null;
            pairingState.qrText = null;
            pairingState.error = res.error;
            syncPairing();
            logger.error('pairing', 'Pairing code failed twice — use the QR code on the dashboard pairing page.');
          } else {
            pairingState.status = 'failed';
            pairingState.code = null;
            pairingState.qrText = null;
            pairingState.error = res.error;
            syncPairing();
            logger.error('pairing', `Pairing code failed: ${res.error}`);
          }
        }
      }
    }

    return sock;
  }

  await startSocket();
}

boot().catch((err) => {
  logger.error('boot', `Fatal boot error: ${err.message}`);
  process.exit(1);
});
