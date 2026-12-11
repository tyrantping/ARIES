'use strict';

/**
 * auth/pairing.js — pairing helpers WITHOUT connecting.
 * Nothing in this module opens a socket on load; it only exposes helpers
 * that index.js calls after makeWASocket exists.
 *
 * ROOT CAUSE of "Pairing code failed (Connection Closed)" in 1.0.1:
 * the old readiness check looked at sock.authState.creds.registrationId.
 * Baileys generates that when the credentials are CREATED, so it was
 * "proof" before the socket had even connected — the code request fired
 * on a WebSocket that was still connecting and died with "Connection
 * Closed".
 *
 * The correct signal: for an unregistered session WhatsApp sends the
 * pair-device refs right after the Noise handshake, and Baileys surfaces
 * them as the FIRST `qr` in connection.update. Only from that moment can
 * requestPairingCode succeed. index.js calls markPairReady(sock) on that
 * event; everything here waits for that flag.
 */

const logger = require('../lib/logger');

/** Strip +, spaces, dashes, brackets from a phone number. */
function normaliseNumber(raw) {
  if (!raw) return '';
  return String(raw).replace(/[^0-9]/g, '');
}

/** E.164 allows 7–15 digits (country code included). */
function isValidNumber(digits) {
  return /^[1-9][0-9]{6,14}$/.test(String(digits || ''));
}

/** "ABCD1234" -> "ABCD-1234" (already-dashed codes pass through). */
function formatCode(code) {
  const raw = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (raw.length === 8) return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  return String(code || '');
}

let pairingInFlight = false;

/** Flag the socket as ready for a pairing-code request (first QR seen). */
function markPairReady(sock) {
  if (sock) sock.__pairReady = true;
}

/** True once the socket has proven the handshake finished. */
function isPairReady(sock) {
  return !!(sock && sock.__pairReady === true);
}

// Kept for backwards compatibility with 1.0.1 callers/tests.
const hasHandshakeProof = isPairReady;

/**
 * Is this pairing failure worth retrying (on a live or fresh socket)?
 * "Connection Closed" / timeouts are transient; an empty code or a bad
 * number is not.
 */
function isRetryablePairingError(message) {
  const msg = String(message || '');
  return /connection closed|socket closed|not ready|closed|econnreset|etimedout|timed out/i.test(msg);
}

/**
 * Wait until the socket is ready for a pairing request: the first QR was
 * emitted (pair-device refs received) or the connection opened.
 * Resolves true when ready, false on timeout or if the socket closes first.
 * Never throws.
 */
function waitForHandshake(sock, timeoutMs) {
  const timeout = timeoutMs || 20000;
  return new Promise((resolve) => {
    if (!sock) return resolve(false);
    if (isPairReady(sock)) return resolve(true);
    let done = false;
    let timer = null;
    let onUpdate = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        if (sock.ev && sock.ev.off && onUpdate) sock.ev.off('connection.update', onUpdate);
      } catch { /* ignore */ }
      resolve(ok);
    };
    onUpdate = (update) => {
      if (!update) return;
      if (update.qr || update.connection === 'open') {
        markPairReady(sock);
        finish(true);
      } else if (update.connection === 'close') {
        finish(false);
      }
    };
    if (sock.ev && sock.ev.on) sock.ev.on('connection.update', onUpdate);
    timer = setTimeout(() => finish(isPairReady(sock)), timeout);
  });
}

/**
 * Request a pairing code, guarded:
 * - validates the number
 * - single-flight (a second call while one is running returns an error)
 * - waits for REAL readiness (first QR) before asking WhatsApp
 * - per-attempt timeout (default 30s)
 * Returns { ok, code } or { ok: false, error, retryable }.
 */
async function requestPairingCodeSafe(sock, number, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || 30000;
  const digits = normaliseNumber(number);
  if (!digits) return { ok: false, error: 'No phone number provided for pairing.', retryable: false };
  if (!isValidNumber(digits)) {
    return {
      ok: false,
      error: 'Invalid number — use the full international number, digits only (e.g. 254712345678).',
      retryable: false,
    };
  }
  if (!sock || typeof sock.requestPairingCode !== 'function') {
    return { ok: false, error: 'Socket is not ready for pairing.', retryable: true };
  }
  if (sock.authState && sock.authState.creds && sock.authState.creds.registered) {
    return { ok: false, error: 'This session is already linked.', retryable: false };
  }
  if (pairingInFlight) {
    return { ok: false, error: 'A pairing request is already in progress.', retryable: false };
  }
  pairingInFlight = true;
  try {
    const ready = await waitForHandshake(sock, o.handshakeTimeoutMs || 20000);
    if (!ready) {
      return { ok: false, error: 'Socket not ready — WhatsApp has not finished the handshake yet.', retryable: true };
    }
    let timer = null;
    const code = await Promise.race([
      sock.requestPairingCode(digits),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Pairing code request timed out.')), timeoutMs);
      }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    if (!code) return { ok: false, error: 'WhatsApp returned an empty pairing code.', retryable: false };
    return { ok: true, code: formatCode(code) };
  } catch (err) {
    const message = (err && err.message) || 'Pairing code request failed.';
    logger.debug('pairing', `requestPairingCode threw: ${message}`);
    return { ok: false, error: message, retryable: isRetryablePairingError(message) };
  } finally {
    pairingInFlight = false;
  }
}

/** Fresh pairing state object for the dashboard / pairing page. */
function createPairingState(identity) {
  return {
    status: 'pending', // pending | qr | code | retrying | linked | failed
    code: null,
    qrText: null,
    error: null,
    number: null, // digits the current code was requested for
    codeIssuedAt: null,
    identity: identity || 'Chrome (Ubuntu)',
    updatedAt: new Date().toISOString(),
  };
}

/** 254712345678 -> "+254••••••5678" (never show the full number publicly). */
function maskNumber(digits) {
  const d = normaliseNumber(digits);
  if (d.length < 8) return d ? '••••' : null;
  return `+${d.slice(0, 3)}${'•'.repeat(Math.max(2, d.length - 7))}${d.slice(-4)}`;
}

module.exports = {
  normaliseNumber,
  isValidNumber,
  formatCode,
  maskNumber,
  markPairReady,
  isPairReady,
  waitForHandshake,
  hasHandshakeProof,
  isRetryablePairingError,
  requestPairingCodeSafe,
  createPairingState,
};
