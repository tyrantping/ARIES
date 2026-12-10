'use strict';

/**
 * tests/public-url.test.js — lib/publicUrl.js
 *
 * Pure functions: no network, no side effects. resolvePublicUrl(env, port,
 * req) must never leak a password / API key, must honour explicit env
 * first, then host-provided env, then panel IP/port, then the request Host
 * header, and fall back to localhost.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  resolvePublicUrl,
  detectPanelPort,
  resolvedPort,
  lanIp,
  isLoopbackHost,
} = require('../lib/publicUrl');

function fakeReq(host, proto) {
  return {
    protocol: proto || 'http',
    headers: { host, 'x-forwarded-proto': proto || 'http' },
  };
}

test('explicit PUBLIC_URL wins over everything', () => {
  const r = resolvePublicUrl({ PUBLIC_URL: 'https://bot.example.com/' }, 3000);
  assert.equal(r.url, 'https://bot.example.com');
  assert.equal(r.source, 'PUBLIC_URL');
  const r2 = resolvePublicUrl(
    { PUBLIC_URL: 'https://explicit.example.com', RENDER_EXTERNAL_URL: 'https://render.example.com' },
    3000
  );
  assert.equal(r2.url, 'https://explicit.example.com');
});

test('RENDER_EXTERNAL_URL and RAILWAY_PUBLIC_DOMAIN map to https URLs', () => {
  const r = resolvePublicUrl({ RENDER_EXTERNAL_URL: 'https://aries-abc.onrender.com' }, 3000);
  assert.equal(r.url, 'https://aries-abc.onrender.com');
  assert.equal(r.source, 'RENDER_EXTERNAL_URL');
  const r2 = resolvePublicUrl({ RAILWAY_PUBLIC_DOMAIN: 'aries.up.railway.app' }, 3000);
  assert.equal(r2.url, 'https://aries.up.railway.app');
  assert.equal(r2.source, 'RAILWAY_PUBLIC_DOMAIN');
  const r3 = resolvePublicUrl({ FLY_APP_NAME: 'aries-md' }, 3000);
  assert.equal(r3.url, 'https://aries-md.fly.dev');
  const r4 = resolvePublicUrl({ KOYEB_PUBLIC_DOMAIN: 'aries-123.koyeb.app' }, 3000);
  assert.equal(r4.url, 'https://aries-123.koyeb.app');
});

test('panel SERVER_IP + SERVER_PORT give http://<ip>:<port>', () => {
  // Port comes from the caller (config.PORT = resolvedPort(env)); pass
  // undefined here so SERVER_PORT is the port source, as in real boot.
  const r = resolvePublicUrl({ SERVER_IP: '103.12.34.56', SERVER_PORT: '8123' }, undefined);
  assert.equal(r.url, 'http://103.12.34.56:8123');
  assert.equal(r.port, 8123);
  assert.equal(r.source, 'SERVER_IP');
});

test('PORT=0 (ephemeral) is preserved, not replaced by 3000', () => {
  assert.equal(detectPanelPort({ PORT: '0' }), 0);
  assert.equal(resolvedPort({ PORT: '0' }), 0);
  assert.equal(resolvedPort({ PORT: '3000' }), 3000);
});

test('SERVER_PORT is used as the port when PORT is unset', () => {
  assert.equal(detectPanelPort({ SERVER_PORT: '4000' }), 4000);
  assert.equal(detectPanelPort({ PORT: '', SERVER_PORT: '4000' }), 4000);
  assert.equal(detectPanelPort({ PORT: '3000', SERVER_PORT: '4000' }), 3000);
  assert.equal(resolvedPort({ SERVER_PORT: '4000' }), 4000);
  assert.equal(resolvedPort({}), 3000);
  const r = resolvePublicUrl({ SERVER_PORT: '4000' }, undefined);
  assert.equal(r.port, 4000);
  assert.ok(r.url.includes(':4000'), 'url carries the panel port');
});

test('request Host header beats the localhost fallback', () => {
  const r = resolvePublicUrl({}, 3000, fakeReq('bot-hosting.net:3000', 'http'));
  assert.equal(r.source, 'request-host');
  assert.ok(r.url.includes('bot-hosting.net'), 'url uses the request host');
  const r2 = resolvePublicUrl({}, 3000, fakeReq('panel.example.com', 'https'));
  assert.equal(r2.url, 'https://panel.example.com');
});

test('localhost fallback when nothing is set', () => {
  const r = resolvePublicUrl({}, 3000);
  assert.equal(r.url, 'http://localhost:3000');
  assert.equal(r.source, 'localhost');
  assert.equal(r.port, 3000);
  // A loopback Host header adds nothing — still localhost.
  const r2 = resolvePublicUrl({}, 3000, fakeReq('localhost:3000', 'http'));
  assert.equal(r2.url, 'http://localhost:3000');
});

test('resolvePublicUrl never includes a password or API key', () => {
  const r = resolvePublicUrl(
    { PUBLIC_URL: 'https://bot.example.com', DASHBOARD_PASS: 'ALMEER', AI_API_KEY: 'sk-secret-123' },
    3000
  );
  const text = JSON.stringify(r);
  assert.ok(!text.includes('ALMEER'), 'no password in output');
  assert.ok(!text.includes('sk-secret-123'), 'no API key in output');
  assert.ok(!text.toLowerCase().includes('password'), 'no password key in output');
});

test('lanIp / isLoopbackHost helpers behave', () => {
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('bot-hosting.net'), false);
  assert.equal(isLoopbackHost(''), true);
  const lan = lanIp();
  assert.ok(lan === null || /^(\d+\.){3}\d+$/.test(lan), 'lanIp is null or an IPv4 address');
});
