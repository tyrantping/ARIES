'use strict';

/**
 * tests/rich-html.test.js — lib/richHtml.js
 *
 *   buildMenuCard({ botName, version, prefix, categories: [{ name, commands: [{ cmd, desc }] }] })
 *   buildVideoPreviewCard({ title, note })
 *   buildPlayerCard({ title, tracks: [{ title, artist, duration }] })
 *   validateCard(html) -> { ok, size, violations[] }
 *   MAX_CARD_BYTES = 500 * 1024
 *
 * The sandbox rules under test: no fetch()/XMLHttpRequest/WebSocket, no
 * remote http src/href, no backdrop-filter/blur, no animated conic
 * gradients, and the whole card under 500KB. The first page must be the
 * active one so the card renders even if its script never runs
 * (static-first).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const richHtml = require('../lib/richHtml');

const MENU_INPUT = {
  botName: 'ARIES MD',
  version: '1.0.0',
  prefix: '.',
  categories: [
    {
      name: 'General',
      commands: [
        { cmd: 'ping', desc: 'Check latency' },
        { cmd: 'menu', desc: 'Show this menu' },
      ],
    },
    {
      name: 'AI',
      commands: [{ cmd: 'ai', desc: 'Chat with AI' }],
    },
  ],
};

const FORBIDDEN = [
  [/fetch\s*\(/, 'fetch('],
  [/XMLHttpRequest/, 'XMLHttpRequest'],
  [/WebSocket/, 'WebSocket'],
  [/\bsrc\s*=\s*["']https?:\/\//i, 'remote src'],
  [/\bhref\s*=\s*["']https?:\/\//i, 'remote href'],
  [/backdrop-filter/i, 'backdrop-filter'],
];

function assertSandboxClean(html, label) {
  for (const [re, name] of FORBIDDEN) {
    assert.ok(!re.test(html), `${label} must not contain ${name}`);
  }
}

test('buildMenuCard renders the first page as active (static-first)', () => {
  const html = richHtml.buildMenuCard(MENU_INPUT);
  assert.equal(typeof html, 'string');
  assert.ok(html.includes('page active'), 'first page carries the active class');
  assert.ok(html.includes('ARIES MD'), 'bot name is rendered');
  assert.ok(html.includes('.ping'), 'commands render with the prefix');
  assert.ok(html.includes('General'), 'category names render');
  // Exactly one page is active — the first one.
  assert.equal((html.match(/class="page active"/g) || []).length, 1);
});

test('menu card contains no sandbox-forbidden network/remote code', () => {
  const html = richHtml.buildMenuCard(MENU_INPUT);
  assertSandboxClean(html, 'menu card');
});

test('menu card is under 500KB and passes validateCard', () => {
  const html = richHtml.buildMenuCard(MENU_INPUT);
  const size = Buffer.byteLength(html, 'utf8');
  assert.ok(size < 500 * 1024, `card is ${size} bytes, must be < 500KB`);
  assert.ok(size < richHtml.MAX_CARD_BYTES);
  const check = richHtml.validateCard(html);
  assert.equal(check.ok, true, `validateCard should pass: ${(check.violations || []).join('; ')}`);
  assert.equal(check.size, size);
});

test('video preview and player cards are sandbox-clean and honest about playback', () => {
  const video = richHtml.buildVideoPreviewCard({ title: 'Test Video', note: 'A test clip.' });
  assertSandboxClean(video, 'video card');
  assert.equal(richHtml.validateCard(video).ok, true);
  assert.match(video, /native WhatsApp/i, 'video card says playback is native');

  const player = richHtml.buildPlayerCard({
    title: 'Test Player',
    tracks: [
      { title: 'Song One', artist: 'Artist A', duration: '3:12' },
      { title: 'Song Two', artist: 'Artist B' },
    ],
  });
  assertSandboxClean(player, 'player card');
  assert.equal(richHtml.validateCard(player).ok, true);
  assert.ok(player.includes('Song One') && player.includes('Song Two'));
  assert.match(player, /native WhatsApp/i, 'player card says audio is native');
});

test('validateCard flags a violating card', () => {
  const bad = '<!DOCTYPE html><html><body>' +
    '<img src="https://example.com/x.jpg">' +
    '<a href="https://example.com">link</a>' +
    '<script>fetch("https://example.com/api"); new WebSocket("wss://x"); new XMLHttpRequest();</script>' +
    '<div style="backdrop-filter: blur(8px)">x</div>' +
    '</body></html>';
  const check = richHtml.validateCard(bad);
  assert.equal(check.ok, false);
  assert.ok(check.violations.length >= 4, `expected several violations, got: ${check.violations.join(' | ')}`);
  assert.ok(check.violations.some((v) => /fetch/i.test(v)));
  assert.ok(check.violations.some((v) => /src/i.test(v)));
});

test('validateCard flags an oversize card', () => {
  const big = `<!DOCTYPE html><html><body><!-- ${'x'.repeat(600 * 1024)} --></body></html>`;
  const check = richHtml.validateCard(big);
  assert.equal(check.ok, false);
  assert.ok(check.violations.some((v) => /500KB/i.test(v)));
  assert.ok(check.size >= richHtml.MAX_CARD_BYTES);
});

test('cards escape user-controlled text', () => {
  const html = richHtml.buildMenuCard({
    botName: '<script>alert(1)</script>',
    categories: [{ name: 'X', commands: [{ cmd: 'a', desc: '<b>bold</b>' }] }],
  });
  assert.ok(!html.includes('<script>alert(1)</script>'), 'bot name is escaped');
  assert.ok(!html.includes('<b>bold</b>'), 'command descriptions are escaped');
});
