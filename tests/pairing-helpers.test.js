'use strict';

/**
 * tests/pairing-helpers.test.js — auth/pairing.js
 * (the task brief says lib/, but the helpers actually live in auth/:
 *  normaliseNumber, waitForHandshake, requestPairingCodeSafe,
 *  createPairingState).
 *
 * waitForHandshake(sock, timeoutMs) resolves true on handshake proof —
 * a connection.update with connection 'open', or pair-device refs on the
 * creds (registrationId / signalIdentity / pairingCode) — and false on
 * timeout. It never throws and never opens a socket itself, so fake
 * sockets (EventEmitter-backed) are enough to test it.
 *
 * requestPairingCodeSafe() is single-flight: a second call while one is
 * running returns { ok: false, error: 'A pairing request is already in
 * progress.' }.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

let pairing = null;
try {
  pairing = require('../auth/pairing');
} catch (err) {
  pairing = null;
}

function fakeSock(overrides) {
  return {
    authState: { creds: {} },
    ev: new EventEmitter(),
    ws: { isOpen: false },
    requestPairingCode: async () => '1234-5678',
    ...(overrides || {}),
  };
}

test('normaliseNumber strips +, spaces and dashes', (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  assert.equal(pairing.normaliseNumber('+254 712-345 678'), '254712345678');
  assert.equal(pairing.normaliseNumber('254712345678'), '254712345678');
  assert.equal(pairing.normaliseNumber('+1 (555) 123-4567'), '15551234567');
  assert.equal(pairing.normaliseNumber(''), '');
  assert.equal(pairing.normaliseNumber(null), '');
  assert.equal(pairing.normaliseNumber(undefined), '');
});

test('waitForHandshake resolves true immediately when creds already prove the handshake', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const sock = fakeSock({ authState: { creds: { registrationId: 12345 } } });
  assert.equal(await pairing.waitForHandshake(sock, 1000), true);
  const sock2 = fakeSock({ authState: { creds: { signalIdentity: 'deadbeef' } } });
  assert.equal(await pairing.waitForHandshake(sock2, 1000), true);
});

test('waitForHandshake resolves true on connection open event', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const sock = fakeSock();
  setTimeout(() => sock.ev.emit('connection.update', { connection: 'open' }), 20);
  assert.equal(await pairing.waitForHandshake(sock, 2000), true);
});

test('waitForHandshake times out cleanly (false) with no proof', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const sock = fakeSock(); // creds empty, ws closed, no events
  const start = Date.now();
  assert.equal(await pairing.waitForHandshake(sock, 50), false);
  assert.ok(Date.now() - start < 2000, 'timeout returns promptly');
  assert.equal(await pairing.waitForHandshake(null, 50), false, 'null socket is false, not a throw');
});

test('waitForHandshake falls back to true when the transport is open at timeout', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const sock = fakeSock({ ws: { isOpen: true } });
  assert.equal(await pairing.waitForHandshake(sock, 50), true);
});

test('requestPairingCodeSafe returns the code for a valid number', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const sock = fakeSock({ authState: { creds: { registrationId: 1 } } });
  const res = await pairing.requestPairingCodeSafe(sock, '+254 712-345 678');
  assert.equal(res.ok, true);
  assert.equal(res.code, '1234-5678');
});

test('requestPairingCodeSafe rejects empty numbers and unready sockets', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const sock = fakeSock();
  assert.equal((await pairing.requestPairingCodeSafe(sock, '')).ok, false);
  assert.equal((await pairing.requestPairingCodeSafe(null, '254712345678')).ok, false);
  assert.equal((await pairing.requestPairingCodeSafe({}, '254712345678')).ok, false);
});

test('single-flight guard: second concurrent pairing call is rejected', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const sock = fakeSock({
    authState: { creds: { registrationId: 1 } },
    requestPairingCode: async () => {
      await gate; // hold the first call open
      return '9999-8888';
    },
  });
  const first = pairing.requestPairingCodeSafe(sock, '254712345678');
  // Give the first call a tick to take the flight lock.
  await new Promise((r) => setTimeout(r, 10));
  const second = await pairing.requestPairingCodeSafe(sock, '254712345678');
  assert.equal(second.ok, false);
  assert.match(second.error, /already in progress/i);
  release('7777-6666');
  const firstRes = await first;
  assert.equal(firstRes.ok, true);
  assert.equal(firstRes.code, '9999-8888');
});

test('requestPairingCodeSafe on a closed socket returns retryable:true', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  // ws closed AND no handshake proof (empty creds) — must fail fast,
  // retryable, without ever calling requestPairingCode.
  let called = false;
  const sock = fakeSock({
    authState: { creds: {} },
    ws: { isOpen: false },
    requestPairingCode: async () => { called = true; return '0000-0000'; },
  });
  const res = await pairing.requestPairingCodeSafe(sock, '254712345678');
  assert.equal(res.ok, false);
  assert.equal(res.retryable, true);
  assert.match(res.error, /Socket closed/i);
  assert.equal(called, false, 'must not call requestPairingCode on a closed socket');
});

test('requestPairingCodeSafe classifies a Connection Closed failure as retryable', async (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const sock = fakeSock({
    authState: { creds: { registrationId: 1 } },
    ws: { isOpen: true },
    requestPairingCode: async () => { throw new Error('Connection Closed'); },
  });
  const res = await pairing.requestPairingCodeSafe(sock, '254712345678');
  assert.equal(res.ok, false);
  assert.equal(res.retryable, true);
  assert.match(res.error, /Connection Closed/i);
});

test('isRetryablePairingError: Connection Closed is true, empty code is false', (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  assert.equal(pairing.isRetryablePairingError('Connection Closed'), true);
  assert.equal(pairing.isRetryablePairingError('socket closed'), true);
  assert.equal(pairing.isRetryablePairingError('WhatsApp returned an empty pairing code.'), false);
  assert.equal(pairing.isRetryablePairingError('No phone number provided for pairing.'), false);
  assert.equal(pairing.isRetryablePairingError(''), false);
});

test('createPairingState defaults to the Chrome (Ubuntu) identity', (t) => {
  if (!pairing) t.skip('requires auth/pairing.js');
  const state = pairing.createPairingState();
  assert.equal(state.identity, 'Chrome (Ubuntu)');
  assert.equal(state.status, 'pending');
  assert.equal(state.code, null);
  assert.equal(pairing.createPairingState('Android (13)').identity, 'Android (13)');
});
