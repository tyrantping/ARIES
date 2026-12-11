'use strict';

/**
 * tests/menu-text.test.js — ARIES MD 1.0.8 text menu (appearance 1).
 *
 * Spec: the text menu is ONE plain text message:
 *   HEADER + readMore + CATEGORIES + FOOTER
 * Header placeholders are filled from live values (package.json
 * version, config prefix, process uptime, live connection state,
 * linked bot number, effective owner) — nothing hardcoded.
 * readMore is 4001 × U+200E, present exactly once, between the header
 * and the first category. Category titles are byte-exact Fraktur
 * lines; commands are " ⇛ " + prefix + name, one per line below the
 * title; one blank line between categories; the footer is exact.
 * The category lists come from the real plugin loader, so a new
 * command appears automatically under its mapped category, and a
 * listed-but-unregistered command is omitted (never a dead command).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const loader = require('../lib/pluginLoader');
const menu = require('../plugins/commands/menu');
const pkg = require('../package.json');

const LRM = '‎';
const DIVIDER = '✠ ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈ ✠';

/** Exact Fraktur category titles, in display order. */
const EXPECTED_TITLES = [
  '✠ 𝕲𝖊𝖓𝖊𝖗𝖆𝖑:',
  '✠ 𝕯𝖔𝖜𝖓𝖑𝖔𝖆𝖉:',
  '✠ 𝕲𝖗𝖔𝖚𝖕:',
  '✠ 𝕬𝕴:',
  '✠ 𝕾𝖙𝖆𝖙𝖚𝖘:',
  '✠ 𝕺𝖜𝖓𝖊𝖗:',
  '✠ 𝕮𝖍𝖆𝖓𝖓𝖊𝖑:',
  '✠ 𝕽𝖎𝖈𝖍 𝕳𝕿𝕸𝕷:',
];

/** The user-specified command list, per category (alphabetical). */
const EXPECTED_COMMANDS = {
  General: ['alive', 'calc', 'calculator', 'getsettings', 'help', 'info', 'menu', 'menuappearance', 'owner', 'ping', 'runtime', 'settings', 'shorturl', 'sticker', 'toimage', 'translate', 'uptime', 'weather'],
  Download: ['facebook', 'instagram', 'mediafire', 'tiktok', 'youtube'],
  Group: ['add', 'demote', 'groupinfo', 'hidetag', 'kick', 'promote', 'tagall'],
  AI: ['ai', 'imagine', 'summarize'],
  Status: ['antidelete', 'antiedit', 'autodeletestatus', 'autoreact', 'autoview', 'chatbot', 'outofview', 'viewoncewatch'],
  Owner: ['checkupdate', 'evolve status', 'richvariant', 'update', 'vv'],
  Channel: ['channelinfo', 'channeltools'],
  'Rich HTML': ['richmenu', 'richplayer', 'richtest', 'richvideo'],
};

/** Commands other 1.0.8 workers are adding (registered as they land). */
const NEW_COMMANDS = [
  'play', 'schedule', 'remind', 'richtheme', 'statusdiag',
  'addstatus', 'liststatus', 'delstatus', 'setatime',
  'statusqueue', 'clearstatusqueue', 'testpost',
];

function stubDb(values, detectedOwner) {
  return {
    getValue: (k, def) => (values && k in values ? values[k] : def),
    setValue: (k, v) => { values[k] = v; return v; },
    getDetectedOwner: () => (detectedOwner === undefined ? null : detectedOwner),
  };
}

/**
 * Minimal ctx for textMenu. The config version is deliberately a
 * fake ('9.9.9') so a hardcoded-version bug would show up: the real
 * header must carry package.json's version instead.
 */
function textCtx(overrides = {}) {
  return {
    sock: overrides.sock !== undefined
      ? overrides.sock
      : { user: { id: '254712345678:1@s.whatsapp.net' } },
    config: {
      BOT_NAME: 'ARIES MD',
      PREFIX: overrides.prefix || '.',
      OWNER_NUMBER: overrides.ownerNumber || '',
      version: '9.9.9',
    },
    db: stubDb({}, overrides.detectedOwner === undefined
      ? { digits: '254799988877', lid: null }
      : overrides.detectedOwner),
    prefix: overrides.prefix || '.',
    ...(overrides.connectionState !== undefined
      ? { connectionState: overrides.connectionState } : {}),
  };
}

function menuCtx(overrides) {
  return {
    sock: {
      user: { id: '254700000001:1@s.whatsapp.net' },
      relayMessage: async (jid, msg, opts) => { (overrides.relayed || []).push({ jid, msg, opts }); return 'msg-id'; },
      sendMessage: async (jid, content) => { (overrides.sent || []).push({ jid, content }); return {}; },
    },
    chatId: '254711111111@s.whatsapp.net',
    config: { BOT_NAME: 'ARIES MD', PREFIX: '.', OWNER_NUMBER: '', version: '1.0.7' },
    db: stubDb(overrides.values || {}, { digits: '254700000001', lid: null }),
    logger: { error: () => {} },
    prefix: '.',
    args: overrides.args || [],
    reply: async (text) => { (overrides.replies || []).push(text); },
  };
}

function headerLines(text) {
  return text.split('\n').slice(0, 9);
}

function commandRows(text) {
  return text.split('\n').filter((l) => l.startsWith(' ⇛ '));
}

/* ---------------- header placeholders are live values ---------------- */

test('header placeholders are filled from live values, nothing hardcoded', () => {
  const text = menu.textMenu(textCtx(), 1);
  const h = headerLines(text);
  assert.equal(h[0], '✠ ┈┈┈┈ ❮ 𝕬𝖗𝖎𝖊𝖘 𝕸𝕯 ❯ ┈┈┈┈ ✠', 'top header line is byte-exact');
  assert.equal(h[1], '┊ ✝ Version : ' + pkg.version, 'version comes from package.json, not the fake config version');
  assert.ok(!h[1].includes('9.9.9'), 'fake config version must not leak into the header');
  assert.equal(h[2], '┊ ✝ Prefix  : .', 'prefix comes from the live config');
  assert.match(h[3], /^┊ ✝ Uptime  : (\d+d )?(\d+h )?(\d+m )?\d+s$/, 'uptime is a human process-uptime value');
  assert.equal(h[4], '┊ ✝ Status  : Online', 'status is Online on a live authenticated socket');
  assert.equal(h[5], '┊ ✝ Bot No. : 254712345678', 'bot number is the digits of the fake sock user id');
  assert.equal(h[6], '┊ ✝ Owner   : 254799988877', 'owner is the digits of the fake detected owner');
  assert.equal(h[7], '┊ ✝ Menu    : 1 (text)', 'menu mode is the appearance number plus " (text)"');
  assert.equal(h[8], DIVIDER, 'header bottom divider is byte-exact');
  assert.equal((h[8].match(/┈/g) || []).length, 16, 'header divider has 16 ┈');
  assert.equal((h[0].match(/┈/g) || []).length, 8, 'top line has 4 + 4 ┈');
});

test('header falls back honestly when owner / bot are absent', () => {
  const noOwner = menu.textMenu(textCtx({ detectedOwner: null }), 1);
  assert.ok(headerLines(noOwner).includes('┊ ✝ Owner   : not set'), 'no owner resolves to "not set"');
  const noSock = menu.textMenu(textCtx({ sock: null }), 1);
  const h = headerLines(noSock);
  assert.ok(h.includes('┊ ✝ Bot No. : not linked'), 'no sock user resolves to "not linked"');
  assert.ok(h.includes('┊ ✝ Status  : Not connected'), 'no sock resolves to "Not connected", never a guessed Online');
});

test('a custom prefix is used in the header and in every command row', () => {
  const text = menu.textMenu(textCtx({ prefix: '!' }), 1);
  assert.ok(headerLines(text).includes('┊ ✝ Prefix  : !'), 'header shows the live prefix');
  assert.ok(commandRows(text).every((r) => r.startsWith(' ⇛ !')), 'every command row uses the live prefix');
  assert.ok(commandRows(text).includes(' ⇛ !alive'), 'rows carry the live prefix');
});

/* ---------------- readMore ---------------- */

test('readMore is present exactly once, 4001 × U+200E, between header and first category', () => {
  const text = menu.textMenu(textCtx(), 1);
  const lrmCount = [...text].filter((c) => c === LRM).length;
  assert.equal(lrmCount, 4001, 'exactly 4001 left-to-right marks in the whole message');
  assert.equal(menu.readMore.length, 4001, 'exported readMore is 4001 chars');
  assert.ok(text.includes(menu.readMore), 'the readMore run is one contiguous block');
  const lines = text.split('\n');
  assert.equal(lines[8], DIVIDER, 'line 8 is the header bottom divider');
  assert.equal(lines[9], menu.readMore, 'line 9 is the readMore run');
  assert.equal(lines[10], EXPECTED_TITLES[0], 'line 10 is the first category title');
});

/* ---------------- categories, rows, footer ---------------- */

test('category titles are byte-exact and commands sit below their title', () => {
  loader.load();
  const text = menu.textMenu(textCtx(), 1);
  const lines = text.split('\n');
  for (const title of EXPECTED_TITLES) {
    assert.ok(lines.includes(title), `title must appear byte-exact: ${title}`);
  }
  // Every category title is followed by its command rows, never by a
  // command on the same line.
  for (const title of EXPECTED_TITLES) {
    const i = lines.indexOf(title);
    assert.ok(i >= 0, `title present: ${title}`);
    assert.ok(lines[i + 1].startsWith(' ⇛ '), `first line under ${title} is a command row`);
  }
  const rows = commandRows(text);
  // Every user-listed command is present; other workers' commands may
  // also be present (the loader build is live), so assert inclusion
  // and uniqueness rather than an exact total.
  const expectedRows = Object.values(EXPECTED_COMMANDS).flat().map((c) => ' ⇛ .' + c);
  for (const row of expectedRows) {
    assert.ok(rows.includes(row), `row must be listed: ${row}`);
  }
  assert.equal(new Set(rows).size, rows.length, 'no duplicate command rows');
  for (const row of rows) {
    assert.match(row, /^ ⇛ \.[a-z0-9-]+( [a-z]+)?$/, `row must be " ⇛ .<name>": ${row}`);
    assert.ok(!row.includes('<'), `row must not contain a placeholder: ${row}`);
  }
  assert.ok(rows.includes(' ⇛ .evolve status'), '"evolve status" renders as one row');
  assert.equal(rows.filter((r) => r === ' ⇛ .evolve status').length, 1, '.evolve status appears once');
});

test('loader-built categories match the user-specified list exactly', () => {
  loader.load();
  const cats = menu.buildMenuCategories();
  // The eight specified categories come first, in order; extra
  // categories from other workers' plugins are appended after them.
  assert.deepEqual(cats.map((c) => c.name).slice(0, 8), Object.keys(EXPECTED_COMMANDS));
  for (const [name, cmds] of Object.entries(EXPECTED_COMMANDS)) {
    const cat = cats.find((c) => c.name === name);
    assert.ok(cat, `${name} category must exist`);
    for (const cmd of cmds) {
      assert.ok(cat.commands.some((c) => c.cmd === cmd), `${name} must list .${cmd}`);
    }
  }
  // Every specified command appears exactly once across the menu.
  const all = cats.flatMap((c) => c.commands.map((x) => x.cmd));
  for (const cmd of Object.values(EXPECTED_COMMANDS).flat()) {
    assert.equal(all.filter((c) => c === cmd).length, 1, `.${cmd} must appear exactly once`);
  }
});

test('one blank line between categories, and the footer is exact', () => {
  const text = menu.textMenu(textCtx(), 1);
  assert.ok(!text.includes('\n\n\n'), 'never two blank lines in a row');
  const lines = text.split('\n');
  assert.equal(lines[lines.length - 2], DIVIDER, 'second-to-last line is the footer divider');
  assert.equal(lines[lines.length - 1], 'Type .help <command> for details on a command.', 'footer help line is exact');
  // One double-newline per category boundary plus one before the
  // footer — i.e. exactly as many double-newlines as categories
  // rendered (other workers' categories included).
  const titleCount = EXPECTED_TITLES.filter((t) => lines.includes(t)).length
    + lines.filter((l) => l.startsWith('✠ ') && l.endsWith(':') && !EXPECTED_TITLES.includes(l)).length;
  assert.equal((text.match(/\n\n/g) || []).length, titleCount, 'one blank line per category boundary plus one before the footer');
  const titleIdx = EXPECTED_TITLES.map((t) => lines.indexOf(t));
  for (let i = 1; i < titleIdx.length; i++) {
    assert.equal(lines[titleIdx[i] - 1], '', `exactly one blank line before ${EXPECTED_TITLES[i]}`);
    assert.notEqual(lines[titleIdx[i] - 2], '', 'no second blank line before the category');
  }
});

/* ---------------- loader-driven generation ---------------- */

test('a fake loader command appears under its mapped category', () => {
  const fakeLoader = { plugins: [
    { name: 'fakeplay', category: 'general', commands: ['play'], enabled: true, description: 'Fake play.' },
    { name: 'faketestpost', category: 'general', commands: ['testpost'], enabled: true, description: 'Fake test post.' },
    { name: 'faketheme', category: 'general', commands: ['richtheme'], enabled: true, description: 'Fake theme.' },
    { name: 'fakesched', category: 'general', commands: ['schedule'], enabled: true, description: 'Fake schedule.' },
    { name: 'fakeremind', category: 'general', commands: ['remind'], enabled: true, description: 'Fake remind.' },
    { name: 'fakediag', category: 'general', commands: ['statusdiag'], enabled: true, description: 'Fake diag.' },
    { name: 'fakedl', category: 'download', commands: ['fakeload'], enabled: true, description: 'Fake download.' },
  ] };
  const cats = menu.buildMenuCategories(fakeLoader);
  const inCat = (name, cmd) => {
    const cat = cats.find((c) => c.name === name);
    return !!cat && cat.commands.some((c) => c.cmd === cmd);
  };
  assert.ok(inCat('Download', 'play'), '.play maps to Download even though its plugin category is general');
  assert.ok(inCat('Download', 'fakeload'), 'a download-category command lands in Download');
  assert.ok(inCat('Status', 'testpost'), '.testpost maps to Status');
  assert.ok(inCat('Status', 'statusdiag'), '.statusdiag maps to Status');
  assert.ok(inCat('Rich HTML', 'richtheme'), '.richtheme maps to Rich HTML');
  assert.ok(inCat('Owner', 'schedule'), '.schedule maps to Owner');
  assert.ok(inCat('General', 'remind'), '.remind maps to General');

  const text = menu.textMenu(textCtx(), 1, cats);
  assert.ok(text.includes(' ⇛ .play'), 'rendered menu lists .play once registered');
  assert.ok(text.includes(' ⇛ .testpost'), 'rendered menu lists .testpost once registered');
});

test('new commands appear once registered and are omitted while unregistered', () => {
  loader.load();
  const registered = new Set(loader.listCommands());
  const text = menu.textMenu(textCtx(), 1);
  // Dynamic check: each of the other workers' commands is listed iff
  // it is registered — never a dead command, never a missing one.
  for (const cmd of NEW_COMMANDS) {
    if (registered.has(cmd)) {
      assert.ok(text.includes(' ⇛ .' + cmd), `.${cmd} is registered so it must be listed`);
    } else {
      assert.ok(!text.includes(' ⇛ .' + cmd), `.${cmd} must be omitted while unregistered`);
    }
  }
  // Omission is structural, not luck: a loader that lacks them omits
  // them even when the names are known to the menu builder.
  const sparseLoader = { plugins: [
    { name: 'fakea', category: 'general', commands: ['alive'], enabled: true, description: 'x' },
    { name: 'fakeb', category: 'download', commands: ['youtube'], enabled: true, description: 'x' },
  ] };
  const sparseText = menu.textMenu(textCtx(), 1, menu.buildMenuCategories(sparseLoader));
  for (const cmd of NEW_COMMANDS) {
    assert.ok(!sparseText.includes(' ⇛ .' + cmd), `sparse loader must not list .${cmd}`);
  }
  // The fallback (loader unavailable) also only lists real commands.
  const fallbackText = menu.textMenu(textCtx(), 1, menu.buildMenuCategories(null));
  for (const cmd of NEW_COMMANDS) {
    assert.ok(!fallbackText.includes(' ⇛ .' + cmd), `fallback must not list .${cmd}`);
  }
});

test('new commands land under their mapped category', () => {
  loader.load();
  const registered = new Set(loader.listCommands());
  const cats = menu.buildMenuCategories();
  const inCat = (name, cmd) => {
    const cat = cats.find((c) => c.name === name);
    return !!cat && cat.commands.some((c) => c.cmd === cmd);
  };
  const mapping = {
    play: 'Download', schedule: 'Owner', remind: 'General',
    richtheme: 'Rich HTML', statusdiag: 'Status',
    addstatus: 'Status', liststatus: 'Status', delstatus: 'Status',
    setatime: 'Status', statusqueue: 'Status',
    clearstatusqueue: 'Status', testpost: 'Status',
  };
  for (const [cmd, cat] of Object.entries(mapping)) {
    if (registered.has(cmd)) {
      assert.ok(inCat(cat, cmd), `.${cmd} must be under ${cat} once registered`);
    }
  }
});

/* ---------------- connection state ---------------- */

test('connectionStatus reports the real state, never an invented Online', () => {
  assert.equal(menu.connectionStatus({}), 'Not connected', 'no sock at all');
  assert.equal(menu.connectionStatus({ sock: {} }), 'Not connected', 'sock without a user is not Online');
  assert.equal(menu.connectionStatus({ sock: { user: { id: '2547@s.whatsapp.net' } } }), 'Online', 'live authenticated socket');
  assert.equal(menu.connectionStatus({ sock: { user: { id: '2547@s.whatsapp.net' }, ws: { readyState: 1 } } }), 'Online', 'ws OPEN');
  assert.equal(menu.connectionStatus({ sock: { user: { id: '2547@s.whatsapp.net' }, ws: { readyState: 3 } } }), 'Not connected', 'ws CLOSED beats a stale sock.user');
  assert.equal(menu.connectionStatus({ sock: { ws: { readyState: 0 } } }), 'Connecting', 'ws CONNECTING');
  assert.equal(menu.connectionStatus({ connectionState: 'open' }), 'Online', 'explicit open state');
  assert.equal(menu.connectionStatus({ connectionState: 'connecting' }), 'Connecting', 'explicit connecting state');
  assert.equal(menu.connectionStatus({ connectionState: 'close' }), 'Close', 'explicit close state is reported as-is');

  const connecting = menu.textMenu(textCtx({ connectionState: 'connecting' }), 1);
  assert.ok(headerLines(connecting).includes('┊ ✝ Status  : Connecting'), 'header shows the explicit state');
});

/* ---------------- .menu 1|2 overrides and saved appearance ---------------- */

test('.menu 1 forces text, .menu 2 forces Rich, saved appearance is honoured', async () => {
  loader.load();
  // Saved appearance 1, no arg -> text.
  const replies1 = [];
  await menu.execute(menuCtx({ args: [], replies: replies1, values: { menuAppearance: 1 } }));
  assert.equal(replies1.length, 1);
  assert.ok(replies1[0].includes(menu.readMore), 'saved appearance 1 sends the text menu');

  // Saved appearance 1, explicit .menu 2 -> Rich card via relay.
  const relayed = [];
  await menu.execute(menuCtx({ args: ['2'], relayed, values: { menuAppearance: 1 } }));
  assert.equal(relayed.length, 1, '.menu 2 overrides the saved appearance');

  // Saved appearance 2, explicit .menu 1 -> text, one plain reply.
  const replies2 = [];
  const relayed2 = [];
  await menu.execute(menuCtx({ args: ['1'], replies: replies2, relayed: relayed2, values: { menuAppearance: 2 } }));
  assert.equal(replies2.length, 1, '.menu 1 overrides the saved appearance');
  assert.equal(relayed2.length, 0, '.menu 1 must not relay a Rich card');
  assert.ok(replies2[0].includes(' ⇛ .menu'), 'the text menu lists .menu itself');
});
