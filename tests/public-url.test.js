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
  resolvePublicUrlAsync,
  detectPublicIp,
  isPrivateIp,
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
  // Panel-allocated port wins over a PORT copied in from .env.example.
  assert.equal(detectPanelPort({ PORT: '3000', SERVER_PORT: '4000' }), 4000);
  assert.equal(detectPanelPort({ PORT: '3000' }), 3000);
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

test('SERVER_IP=0.0.0.0 / loopback / private is ignored (Pterodactyl bind address)', () => {
  for (const ip of ['0.0.0.0', '127.0.0.1', '172.18.133.5', '192.168.1.4', '10.0.0.2']) {
    const r = resolvePublicUrl({ SERVER_IP: ip, SERVER_PORT: '8123' }, undefined);
    assert.notEqual(r.source, 'SERVER_IP', `${ip} must not be used`);
    assert.ok(!r.url.includes('0.0.0.0'));
  }
  assert.equal(isPrivateIp('172.18.133.5'), true);
  assert.equal(isPrivateIp('103.12.34.56'), false);
});

test('a private LAN Host header is not treated as the public URL', () => {
  const r = resolvePublicUrl({}, 3000, fakeReq('172.18.133.5:3000', 'http'));
  assert.notEqual(r.source, 'request-host');
});

test('resolvePublicUrlAsync falls back to the looked-up public IP + panel port', async () => {
  const r = await resolvePublicUrlAsync(
    { SERVER_IP: '0.0.0.0', SERVER_PORT: '8123' }, undefined, undefined,
    { fetchText: async () => '203.0.113.9\n', force: true }
  );
  assert.equal(r.url, 'http://203.0.113.9:8123');
  assert.equal(r.source, 'public-ip');
});

test('resolvePublicUrlAsync keeps explicit PUBLIC_URL and never hits the network', async () => {
  let called = false;
  const r = await resolvePublicUrlAsync(
    { PUBLIC_URL: 'https://bot.example.com' }, 3000, undefined,
    { fetchText: async () => { called = true; return '203.0.113.9'; } }
  );
  assert.equal(r.url, 'https://bot.example.com');
  assert.equal(called, false);
});

test('detectPublicIp tries the next service and rejects junk / private answers', async () => {
  const answers = ['<html>nope</html>', '10.0.0.5', '198.51.100.7'];
  let i = 0;
  const ip = await detectPublicIp({ env: {}, force: true, fetchText: async () => answers[i++] });
  assert.equal(ip, '198.51.100.7');
  assert.equal(await detectPublicIp({ env: { DISABLE_IP_LOOKUP: '1' }, force: true, fetchText: async () => '1.2.3.4' }), null);
});
