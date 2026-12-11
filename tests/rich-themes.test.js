'use strict';

/**
 * tests/rich-themes.test.js — ARIES MD 1.0.8
 * Rich themes: lib/richThemes.js (ARIES's own 6 palettes — hacker,
 * classic, neon, vapor, arcade, glass — static-first CSS only: no
 * backdrop-filter/blur, no animation), .richtheme (owner only,
 * persists 'richTheme' in the DB, default 'auto'), sendRichHtml
 * opts.themeName wrapping, and the themed Rich menu card
 * (lib/richHtml.js buildMenuCard, theme injected + named in footer).
 *
 * The theme name does NOT reach .richtest: richtest.js builds its
 * own TEST_HTML and calls sendRichHtml without a themeName, and it
 * must not be edited by this worker — so the theme name is shown in
 * the Rich menu footer only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { THEME_NAMES, THEMES, getTheme, resolveThemeName, themedShell } = require('../lib/richThemes');
const richHtml = require('../lib/richHtml');
const richSend = require('../lib/richHtmlSend');
const richtheme = require('../plugins/commands/richtheme');

function stubDb(values) {
  return {
    getValue: (k, def) => (values && k in values ? values[k] : def),
    setValue: (k, v) => { values[k] = v; return v; },
    getDetectedOwner: () => null,
  };
}

const OWNER = '254700000001@s.whatsapp.net';
const OWNER_CFG = { BOT_NAME: 'ARIES MD', PREFIX: '.', OWNER_NUMBER: '254700000001', version: '1.0.7' };

const MENU_INPUT = {
  botName: 'ARIES MD',
  version: '1.0.7',
  prefix: '.',
  categories: [{ name: 'General', commands: [{ cmd: 'ping' }, { cmd: 'menu' }] }],
};

const FORBIDDEN_IN_THEME_CSS = [
  [/backdrop-filter/i, 'backdrop-filter'],
  [/filter\s*:\s*blur/i, 'blur() filter'],
  [/@keyframes/i, '@keyframes animation'],
  [/animation\s*:/i, 'animation'],
  [/fetch\s*\(/, 'fetch('],
  [/XMLHttpRequest/, 'XMLHttpRequest'],
  [/WebSocket/, 'WebSocket'],
];

test('THEME_NAMES is the six ARIES themes in order', () => {
  assert.deepEqual(THEME_NAMES, ['hacker', 'classic', 'neon', 'vapor', 'arcade', 'glass']);
});

test('each theme renders: getTheme returns name + palette, themedShell output carries them', () => {
  for (const name of THEME_NAMES) {
    const t = getTheme(name);
    assert.ok(t, `${name} must resolve`);
    assert.equal(t.name, name);
    assert.ok(typeof t.label === 'string' && t.label.length > 0, `${name} needs a label`);
    assert.ok(typeof t.accent === 'string' && /^#/.test(t.accent), `${name} needs a hex accent`);
    assert.ok(typeof t.bg === 'string' && t.bg.length > 0, `${name} needs a bg`);
    assert.ok(typeof t.text === 'string' && t.text.length > 0, `${name} needs a text colour`);
    assert.ok(typeof t.css === 'string' && t.css.length > 0, `${name} needs CSS`);
    assert.ok(t.css.includes(t.accent), `${name} CSS must contain its accent ${t.accent}`);
    assert.ok(t.css.includes(`data-aries-theme="${name}"`), `${name} CSS must be scoped to its theme`);

    // Static-first: no blur/backdrop-filter/animation/network in the CSS.
    for (const [re, what] of FORBIDDEN_IN_THEME_CSS) {
      assert.ok(!re.test(t.css), `${name} CSS must not contain ${what}`);
    }

    // Fragment path: <style> block + wrapper div, inner HTML intact.
    const frag = themedShell(name, '<p>hello</p>');
    assert.ok(frag.includes('<style id="aries-theme-css">'), `${name} shell must carry the style block`);
    assert.ok(frag.includes(`data-aries-theme="${name}"`), `${name} shell must carry the theme name`);
    assert.ok(frag.includes('<p>hello</p>'), `${name} shell must keep the inner HTML`);
    assert.ok(frag.includes(t.accent), `${name} shell CSS must contain the palette accent`);
  }
  assert.equal(getTheme('bogus'), null, 'unknown name returns null');
  assert.equal(getTheme(''), null, 'empty name returns null');
  assert.equal(getTheme('HACKER').name, 'hacker', 'lookup is case-insensitive');
});

test('themedShell on a full document injects CSS into <head> and tags <body> (no wrapper div)', () => {
  const doc = '<!DOCTYPE html><html><head><style>.x{color:red}</style></head><body><h1>hi</h1></body></html>';
  const out = themedShell('vapor', doc);
  assert.ok(out.includes('<style id="aries-theme-css">'), 'style block must be injected');
  assert.ok(out.indexOf('aries-theme-css') < out.indexOf('</head>'), 'style must land inside <head>');
  assert.ok(out.includes('<body data-aries-theme="vapor">'), 'body must carry the theme attribute');
  assert.ok(!out.includes('<div class="aries-theme"'), 'a full document must NOT get a wrapper div');
  assert.ok(out.includes('<h1>hi</h1>'), 'document body must be intact');
  assert.ok(out.includes('#ff7ad9'), 'vapor accent must be in the injected CSS');
  // An unknown/'auto' themeName still themes (random pick), never bare.
  const auto = themedShell('auto', doc);
  assert.match(auto, /data-aries-theme="(hacker|classic|neon|vapor|arcade|glass)"/);
});

test('resolveThemeName: auto picks from the theme set, valid names stick, invalid falls back to auto', () => {
  // 'auto' — every pick must be a valid theme name (never a fixed one).
  const db = stubDb({ richTheme: 'auto' });
  const picks = new Set();
  for (let i = 0; i < 30; i++) {
    const r = resolveThemeName(db);
    assert.ok(THEME_NAMES.includes(r), `auto pick ${r} must be a theme name`);
    picks.add(r);
  }
  assert.ok(picks.size > 1, `30 auto picks should vary, got only: ${[...picks]}`);

  // A stored valid name returns itself, every time.
  assert.equal(resolveThemeName(stubDb({ richTheme: 'vapor' })), 'vapor');
  assert.equal(resolveThemeName(stubDb({ richTheme: 'CLASSIC' })), 'classic');

  // A stored invalid name falls back to 'auto' behaviour (random valid pick).
  for (let i = 0; i < 10; i++) {
    assert.ok(THEME_NAMES.includes(resolveThemeName(stubDb({ richTheme: 'bogus' }))));
  }

  // No DB / no stored value -> 'auto' behaviour (random valid pick).
  assert.ok(THEME_NAMES.includes(resolveThemeName(null)));
  assert.ok(THEME_NAMES.includes(resolveThemeName({})));
  assert.ok(THEME_NAMES.includes(resolveThemeName(stubDb({}))));
});

test('.richtheme reports the current theme and lists all names (no argument)', async () => {
  const values = {};
  const replies = [];
  await richtheme.execute({
    sender: OWNER, config: OWNER_CFG, db: stubDb(values),
    args: [], reply: async (t) => { replies.push(t); },
  });
  assert.equal(replies.length, 1);
  assert.match(replies[0], /auto/i, 'default setting is auto');
  for (const n of THEME_NAMES) assert.ok(replies[0].includes(n), `report must list ${n}`);

  // Stored choice is reported instead of auto.
  values.richTheme = 'neon';
  await richtheme.execute({
    sender: OWNER, config: OWNER_CFG, db: stubDb(values),
    args: [], reply: async (t) => { replies.push(t); },
  });
  assert.match(replies[1], /neon/);
  assert.match(replies[1], /Neon Pulse/);
});

test('.richtheme persists a valid choice and rejects an invalid one (owner only)', async () => {
  const values = {};
  const replies = [];
  const ctx = {
    sender: OWNER, config: OWNER_CFG, db: stubDb(values),
    args: ['neon'], reply: async (t) => { replies.push(t); },
  };
  await richtheme.execute(ctx);
  assert.equal(values.richTheme, 'neon', 'choice must persist under DB key richTheme');
  assert.match(replies[0], /Neon Pulse/);

  ctx.args = ['auto'];
  await richtheme.execute(ctx);
  assert.equal(values.richTheme, 'auto');
  assert.match(replies[1], /auto/i);

  ctx.args = ['bogus'];
  await richtheme.execute(ctx);
  assert.equal(values.richTheme, 'auto', 'invalid name must not change the stored theme');
  assert.match(replies[2], /Unknown theme/);
  for (const n of THEME_NAMES) assert.ok(replies[2].includes(n), `rejection must list ${n}`);

  // Non-owner is denied and changes nothing.
  await richtheme.execute({
    sender: '254799999999@s.whatsapp.net', config: OWNER_CFG, db: stubDb(values),
    args: ['hacker'], reply: async (t) => { replies.push(t); },
  });
  assert.equal(values.richTheme, 'auto', 'non-owner must not switch the theme');
  assert.match(replies[3], /owner only/i);
  assert.equal(richtheme.ownerOnly, true);
  assert.deepEqual(richtheme.commands, ['richtheme']);
});

test('sendRichHtml with themeName wraps the HTML, without themeName leaves it unwrapped', async () => {
  const HTML = '<!DOCTYPE html><html><head><style>body{margin:0}</style></head><body><h1>ARIES MD</h1></body></html>';
  const relayed = [];
  const sock = {
    relayMessage: async (jid, msg) => { relayed.push(msg); return 'msg-id'; },
    sendMessage: async () => ({}),
  };
  const payloadOf = (msg) => richSend.decodeRichResponseData(
    msg.botForwardedMessage.message.richResponseMessage.unifiedResponse.data
  ).sections[0].view_model.primitive.payload;

  // With a theme: payload carries the theme shell (style + body attr + palette).
  const res = await richSend.sendRichHtml(sock, '123@s.whatsapp.net', {
    title: 'ARIES MD', html: HTML, fallbackText: 'plain', fileName: 'aries-card.html', themeName: 'neon',
  });
  assert.equal(res.ok, true);
  assert.equal(res.method, 'inline');
  const themed = payloadOf(relayed[0]);
  assert.ok(themed.includes('aries-theme-css'), 'themed payload must carry the theme style block');
  assert.ok(themed.includes('data-aries-theme="neon"'), 'themed payload must carry the theme name');
  assert.ok(themed.includes('#ff5ce1'), 'themed payload must carry the neon accent');
  assert.ok(themed.includes('<h1>ARIES MD</h1>'), 'themed payload must keep the card content');

  // Without a theme: payload is the original HTML, byte for byte.
  relayed.length = 0;
  const res2 = await richSend.sendRichHtml(sock, '123@s.whatsapp.net', {
    title: 'ARIES MD', html: HTML, fallbackText: 'plain', fileName: 'aries-card.html',
  });
  assert.equal(res2.ok, true);
  assert.equal(payloadOf(relayed[0]), HTML, 'no themeName must leave the HTML unwrapped');
});

test('Rich menu card uses the stored theme and names it in the footer', () => {
  // Explicit theme: neon CSS injected, footer names it.
  const neon = richHtml.buildMenuCard({ ...MENU_INPUT, themeName: 'neon' });
  assert.ok(neon.includes('data-aries-theme="neon"'), 'menu card must carry the theme attribute');
  assert.ok(neon.includes('#ff5ce1'), 'menu card must carry the neon palette');
  assert.match(neon, /Theme: Neon Pulse \(neon\)/, 'footer must name the active theme');
  assert.ok(richHtml.validateCard(neon).ok, 'themed menu card must still pass validateCard');
  assert.ok(neon.includes('page active'), 'first page must still be active (static-first)');

  // Classic preserves the 1.0.5 dark/gold look.
  const classic = richHtml.buildMenuCard({ ...MENU_INPUT, themeName: 'classic' });
  assert.ok(classic.includes('data-aries-theme="classic"'));
  assert.match(classic, /Theme: Classic Gold \(classic\)/);
  assert.ok(classic.includes('#d4af37'), 'classic must keep the dark/gold accent');
  assert.ok(classic.includes('#14100a'), 'classic must keep the dark/gold background');

  // Stored theme from the DB is honoured.
  const stored = richHtml.buildMenuCard({ ...MENU_INPUT, db: stubDb({ richTheme: 'arcade' }) });
  assert.ok(stored.includes('data-aries-theme="arcade"'));
  assert.match(stored, /Theme: Arcade Cabinet \(arcade\)/);

  // Default (no themeName, empty DB -> auto) still names a valid theme.
  const auto = richHtml.buildMenuCard({ ...MENU_INPUT, db: stubDb({}) });
  assert.match(auto, /Theme: .+ \((hacker|classic|neon|vapor|arcade|glass)\)/);
  assert.ok(richHtml.validateCard(auto).ok, 'auto-themed menu card must pass validateCard');

  // Every theme's menu card is sandbox-clean and passes validation.
  for (const name of THEME_NAMES) {
    const html = richHtml.buildMenuCard({ ...MENU_INPUT, themeName: name });
    assert.ok(!/backdrop-filter/i.test(html), `${name} menu card must not contain backdrop-filter`);
    assert.ok(richHtml.validateCard(html).ok, `${name} menu card must pass validateCard`);
  }
});
