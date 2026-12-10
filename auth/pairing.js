'use strict';

/**
 * auth/pairing.js — pairing helpers WITHOUT connecting.
 * Nothing in this module opens a socket on load; it only exposes helpers
 * that index.js calls after makeWASocket exists.
 *
 * Key rule (learned the hard way on earlier bots): never call
 * requestPairingCode before the Noise handshake has finished. Firing while
 * sock.ws.isOpen is true but the handshake is incomplete sends the pairing
 * message unencrypted and WhatsApp drops it — the bot shows a code WhatsApp
 * never registered. waitForHandshake() waits for real proof.
 */

const logger = require('../lib/logger');

/** Strip +, spaces, dashes from a phone number. */
function normaliseNumber(raw) {
  if (!raw) return '';
  return String(raw).replace(/[^0-9]/g, '');
}

let pairingInFlight = false;

/** Pair-device refs / registration data appear only after the handshake. */
function hasHandshakeProof(sock) {
  try {
    const creds = sock && sock.authState && sock.authState.creds;
    if (!creds) return false;
    if (creds.registrationId !== undefined && creds.registrationId !== null) return true;
    if (creds.signalIdentity) return true;
    if (creds.pairingCode) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Is this pairing failure worth retrying after a reconnect?
 * "Connection Closed" / socket-closed failures are transient (the socket
 * died before / during the request); an empty code or a bad number is not.
 */
function isRetryablePairingError(message) {
  const msg = String(message || '');
  return /connection closed|socket closed|closed|econnreset|etimedout|timed out/i.test(msg);
}

/**
 * Wait for handshake proof: the socket's connection opening, or the
 * appearance of pair-device refs (sock.authState.creds.pairingCode /
 * signalIdentity / registrationId are set once the handshake completes).
 * Resolves true on proof, false on timeout.
 */
function waitForHandshake(sock, timeoutMs) {
  const timeout = timeoutMs || 8000;
  return new Promise((resolve) => {
    if (!sock) return resolve(false);
    let done = false;
    let timer = null;
    let onUpdate = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (sock.ev && sock.ev.off && onUpdate) sock.ev.off('connection.update', onUpdate);
      resolve(ok);
    };
    const hasProof = () => hasHandshakeProof(sock);
    onUpdate = (update) => {
      if (update && update.connection === 'open') finish(true);
      else if (hasProof()) finish(true);
    };
    if (hasProof()) return finish(true);
    if (sock.ev && sock.ev.on) sock.ev.on('connection.update', onUpdate);
    timer = setTimeout(() => {
      // 8s floor fallback: if the socket is at least open at the transport
      // level, proceed — but prefer real proof above.
      if (sock.ws && sock.ws.isOpen) finish(true);
      else finish(false);
    }, timeout);
    if (timer.unref) timer.unref();
  });
}

/**
 * Request a pairing code, guarded:
 * - single-flight (a second call while one is running returns an error)
 * - waits for handshake proof first
 * - per-attempt timeout (default 30s)
 * Returns { ok, code } or { ok: false, error }.
 */
async function requestPairingCodeSafe(sock, number, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || 30000;
  const digits = normaliseNumber(number);
  if (!digits) return { ok: false, error: 'No phone number provided for pairing.', retryable: false };
  if (!sock || typeof sock.requestPairingCode !== 'function') {
    return { ok: false, error: 'Socket is not ready for pairing.', retryable: true };
  }
  // Socket already closed and no handshake proof: the request would die
  // with "Connection Closed". Fail fast and retryable instead.
  if (sock.ws && sock.ws.isOpen === false && !hasHandshakeProof(sock)) {
    return { ok: false, error: 'Socket closed before the pairing code could be requested.', retryable: true };
  }
  if (pairingInFlight) {
    return { ok: false, error: 'A pairing request is already in progress.', retryable: false };
  }
  pairingInFlight = true;
  try {
    const shook = await waitForHandshake(sock, o.handshakeTimeoutMs || 8000);
    if (!shook) {
      logger.warn('pairing', 'Handshake proof not seen before pairing code request; proceeding anyway after timeout.');
    }
    // Re-check after the handshake wait: the socket may have closed meanwhile.
    if (sock.ws && sock.ws.isOpen === false && !hasHandshakeProof(sock)) {
      return { ok: false, error: 'Socket closed before the pairing code could be requested.', retryable: true };
    }
    const code = await Promise.race([
      sock.requestPairingCode(digits),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Pairing code request timed out.')), timeoutMs)
      ),
    ]);
    if (!code) return { ok: false, error: 'WhatsApp returned an empty pairing code.', retryable: false };
    return { ok: true, code: String(code) };
  } catch (err) {
    const message = err.message || 'Pairing code request failed.';
    return { ok: false, error: message, retryable: isRetryablePairingError(message) };
  } finally {
    pairingInFlight = false;
  }
}

/** Fresh pairing state object for the dashboard / pairing page. */
function createPairingState(identity) {
  return {
    status: 'pending', // pending | code | qr | retrying | linked | failed
    code: null,
    qrText: null,
    error: null,
    identity: identity || 'Chrome (Ubuntu)',
    updatedAt: new Date().toISOString(),
  };
}

module.exports = {
  normaliseNumber,
  waitForHandshake,
  hasHandshakeProof,
  isRetryablePairingError,
  requestPairingCodeSafe,
  createPairingState,
};
