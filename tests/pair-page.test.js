'use strict';

/**
 * tests/pair-page.test.js — public pairing page (/pair + /api/pair/*).
 *
 * These routes need no login, so the safety properties matter:
 *  - they issue codes only while the bot is NOT linked,
 *  - once linked they reveal nothing and refuse to issue anything,
 *  - the rest of the API stays behind the login.
 * Requires `express` (npm install). Run: node --test tests/pair-page.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createServer } = require('../dashboard/server');

const cfg = { BOT_NAME: 'ARIES MD', DASHBOARD_PASS: 'pw-for-tests', PORT: 0, WA_BROWSER: 'web' };
let dash;
let base;

test.before(async () => {
  dash = createServer({ config: cfg, db: null, pluginLoader: null, updateManager: null, logger: { info() {}, warn() {}, error() {} } }, { port: 0 });
  const port = await dash.ready;
  base = `http://127.0.0.1:${port}`;
});
test.after(async () => { await dash.close(); });

async function get(p) { const r = await fetch(base + p); return { status: r.status, text: await r.text() }; }
async function post(p, body) {
  const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  let json = null; try { json = await r.json(); } catch { /* none */ }
  return { status: r.status, json };
}

test('/pair serves the standalone page without login', async () => {
  const r = await get('/pair');
  assert.equal(r.status, 200);
  assert.match(r.text, /Get pairing code/);
  assert.match(r.text, /Scan the QR code/);
});

test('/api/pair/state is public and exposes the QR while pairing', async () => {
  dash.setPairingState({ status: 'qr', qrText: 'REF,KEY,KEY', identity: 'Chrome (Ubuntu)' });
  const r = await get('/api/pair/state');
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.status, 'qr');
  assert.equal(j.linked, false);
  assert.ok(j.qr === null || String(j.qr).startsWith('data:image'));
});

test('POST /api/pair/code: 503 without controller, then works, then validates', async () => {
  assert.equal((await post('/api/pair/code', { number: '254712345678' })).status, 503);
  dash.setPairController({
    requestCode: async (n) => (/^[0-9]{10,}$/.test(String(n).replace(/\D/g, '')) ? { ok: true, code: 'ABCD-1234' } : { ok: false, error: 'Invalid number' }),
    restart: async () => {},
  });
  const ok = await post('/api/pair/code', { number: '254712345678' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.code, 'ABCD-1234');
  assert.equal((await post('/api/pair/code', { number: '12' })).status, 400);
});

test('once linked: state reveals no code/QR and code requests are refused (409)', async () => {
  dash.setPairingState({ status: 'code', code: 'ABCD-1234', qrText: 'REF,KEY,KEY' });
  dash.setPairingState({ status: 'linked' });
  dash.setConnectionState('open');
  const j = JSON.parse((await get('/api/pair/state')).text);
  assert.equal(j.linked, true);
  assert.equal(j.code, undefined);
  assert.equal(j.qr, undefined);
  assert.equal((await post('/api/pair/code', { number: '254712345678' })).status, 409);
  assert.equal((await post('/api/pair/restart')).status, 409);
});

test('the rest of the API still needs a login', async () => {
  assert.equal((await get('/api/status')).status, 401);
  assert.equal((await get('/api/pairing')).status, 401);
});
