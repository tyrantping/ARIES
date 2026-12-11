'use strict';

/**
 * tests/menu.test.js — ARIES MD 1.0.8
 * The menu is rebuilt from the plugin loader on every call, so a new
 * command (from .update or .evolve generate) appears automatically;
 * the hardcoded MENU_CATEGORIES list is only the fallback when the
 * loader is unavailable or returns nothing. Text-menu rows are
 * " ⇛ .command" (one per line, below a Fraktur category title);
 * Rich card rows are "✚ .command". The ✚ "Chromate cross" motif is
 * the menu bullet/separator with a dark/gold ARIES theme in the card.
 *
 *   (a) a fake extra command registered in the loader appears in both
 *       the text menu and the Rich card categories;
 *   (b) menu rows contain no '<' argument placeholders and no ' — '
 *       descriptions;
 *   (c) the ✚ motif is present in the Rich card HTML;
 *   (d) loader-unavailable falls back to the hardcoded list.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const loader = require('../lib/pluginLoader');
const menu = require('../plugins/commands/menu');
const richHtml = require('../lib/richHtml');
const richSend = require('../lib/richHtmlSend');

function stubDb(values) {
  return {
    getValue: (k, def) => (values && k in values ? values[k] : def),
    setValue: (k, v) => { values[k] = v; return v; },
    getDetectedOwner: () => null,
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
    config: { BOT_NAME: 'ARIES MD', PREFIX: '.', OWNER_NUMBER: '', version: '1.0.5' },
    db: stubDb(overrides.values || {}),
    logger: { error: () => {} },
    prefix: '.',
    args: overrides.args || [],
    reply: async (text) => { (overrides.replies || []).push(text); },
  };
}

/** Decode the HTML payload out of a relayed envelope message. */
function relayedHtml(msg) {
  const parsed = richSend.decodeRichResponseData(
    msg.botForwardedMessage.message.richResponseMessage.unifiedResponse.data
  );
  return parsed.sections[0].view_model.primitive.payload;
}

/** Command rows of the text menu: lines starting with ' ⇛ '. */
function textMenuRows(text) {
  return text.split('\n').filter((l) => l.startsWith(' ⇛ '));
}

/** Command rows of a Rich card: stripped text of each .cmd div. */
function cardRows(html) {
  const rows = [];
  for (const m of html.matchAll(/<div class="cmd">([\s\S]*?)<\/div>/g)) {
    rows.push(m[1].replace(/<[^>]+>/g, '').trim());
  }
  return rows;
}

/* ---------------- (a) loader-registered command appears ---------------- */

test('(a) a fake command registered in the loader appears in the text menu and the Rich card', async () => {
  loader.load();
  const fake = {
    name: 'faketest',
    category: 'general',
    commands: ['fakecmd'],
    aliases: {},
    description: 'Fake test command.',
    ownerOnly: false,
    enabled: true,
    execute: async () => {},
    file: 'test/faketest.js',
    error: null,
  };
  loader.plugins.push(fake);
  try {
    // Directly: the category builder sees it.
    const cats = menu.buildMenuCategories();
    const general = cats.find((c) => c.name === 'General');
    assert.ok(general, 'General category must exist');
    assert.ok(general.commands.some((c) => c.cmd === 'fakecmd'), 'fakecmd must be in the General category');
    assert.ok(!general.commands.some((c) => c.cmd === 'evolve-generate'), 'hidden evolve subcommands must not leak in');

    // Text menu (appearance 1).
    const replies = [];
    const ctx1 = menuCtx({ args: ['1'], replies, values: { menuAppearance: 1 } });
    await menu.execute(ctx1);
    assert.equal(replies.length, 1);
    assert.ok(replies[0].includes(' ⇛ .fakecmd'), 'text menu must list .fakecmd');
    assert.ok(!replies[0].includes('evolve-generate'), 'text menu must not list hidden subcommands');

    // Rich card (appearance 2) via the relayed envelope.
    const relayed = [];
    const ctx2 = menuCtx({ args: ['2'], relayed, values: { menuAppearance: 2 } });
    await menu.execute(ctx2);
    assert.equal(relayed.length, 1, 'appearance 2 must relay the inline card');
    const html = relayedHtml(relayed[0].msg);
    assert.ok(html.includes('.fakecmd'), 'Rich card must list .fakecmd');
    assert.ok(!html.includes('evolve-generate'), 'Rich card must not list hidden subcommands');
  } finally {
    const i = loader.plugins.indexOf(fake);
    if (i !== -1) loader.plugins.splice(i, 1);
  }
});

/* ---------------- (b) rows are command-name only ---------------- */

test('(b) menu rows contain no argument placeholders and no descriptions', async () => {
  loader.load();
  const cats = menu.buildMenuCategories();
  const html = richHtml.buildMenuCard({ botName: 'ARIES MD', version: '1.0.5', prefix: '.', categories: cats });

  // Text menu rows.
  const replies = [];
  const ctx = menuCtx({ args: ['1'], replies, values: { menuAppearance: 1 } });
  await menu.execute(ctx);
  const rows = textMenuRows(replies[0]);
  assert.ok(rows.length >= 30, `expected many command rows, got ${rows.length}`);
  for (const row of rows) {
    assert.ok(!row.includes('<'), `row must not contain an argument placeholder: ${row}`);
    assert.ok(!row.includes(' — '), `row must not contain a description: ${row}`);
    assert.match(row, /^ ⇛ \.[a-z0-9-]+( [a-z]+)?$/, `row must be just the command name: ${row}`);
  }

  // Rich card rows: command name only (✚ bullet + .command).
  const card = cardRows(html);
  assert.ok(card.length >= 30, `expected many card rows, got ${card.length}`);
  for (const row of card) {
    assert.ok(!row.includes('<'), `card row must not contain an argument placeholder: ${row}`);
    assert.ok(!row.includes(' — '), `card row must not contain a description: ${row}`);
    assert.match(row, /^✚\s*\.[a-z0-9-]+( [a-z]+)?$/, `card row must be just the command name: ${row}`);
  }

  // The evolve dispatcher is listed once, as its status subcommand.
  const ownerRows = rows.filter((r) => r.includes('evolve'));
  assert.deepEqual(ownerRows, [' ⇛ .evolve status']);
  assert.ok(card.some((r) => /^✚\s*\.evolve status$/.test(r.trim())), 'Rich card must list .evolve status');
});

/* ---------------- (c) ✚ motif in the Rich card ---------------- */

test('(c) the ✚ Chromate-cross motif is present in the Rich card HTML', () => {
  loader.load();
  const cats = menu.buildMenuCategories();
  const html = richHtml.buildMenuCard({ botName: 'ARIES MD', version: '1.0.5', prefix: '.', categories: cats });
  assert.ok(html.includes('✚'), 'card must contain the ✚ cross');
  assert.ok(html.includes('class="crosses"'), 'card header must carry the ✚ accent pattern');
  assert.ok(html.includes('#d4af37'), 'card must use the dark/gold ARIES theme');
  const check = richHtml.validateCard(html);
  assert.equal(check.ok, true, `menu card must pass validation: ${(check.violations || []).join('; ')}`);
});

/* ---------------- (d) loader fallback ---------------- */

test('(d) loader-unavailable falls back to the hardcoded list', () => {
  const cats = menu.buildMenuCategories(null);
  assert.ok(Array.isArray(cats) && cats.length > 0, 'fallback must return categories');
  const names = cats.map((c) => c.name);
  assert.deepEqual(names, ['General', 'Download', 'Group', 'AI', 'Status', 'Owner', 'Channel', 'Rich HTML']);
  const general = cats.find((c) => c.name === 'General');
  // Fallback rows are bare command names too — args stripped.
  assert.ok(general.commands.some((c) => c.cmd === 'weather'), 'fallback keeps .weather (args stripped)');
  assert.ok(!general.commands.some((c) => c.cmd.includes('<')), 'fallback rows must not contain placeholders');
  const owner = cats.find((c) => c.name === 'Owner');
  assert.ok(owner.commands.some((c) => c.cmd === 'evolve status'), 'fallback keeps the evolve status row');
  const rich = cats.find((c) => c.name === 'Rich HTML');
  assert.ok(rich.commands.some((c) => c.cmd === 'richtest'), 'fallback keeps the Rich HTML category');
  // Text menu renders from the fallback without crashing.
  const text = menu.textMenu(
    { config: { BOT_NAME: 'ARIES MD', PREFIX: '.', version: '1.0.5' }, prefix: '.', db: stubDb({}) },
    1,
    cats
  );
  assert.ok(text.includes(' ⇛ .weather'));
  assert.ok(text.includes(' ⇛ .evolve status'));
  assert.ok(!textMenuRows(text).some((r) => r.includes('<')));
});

/* ---------------- category mapping ---------------- */

test('loader categories map to display categories in the right order', () => {
  loader.load();
  const cats = menu.buildMenuCategories();
  const names = cats.map((c) => c.name);
  // The eight main categories first, in order; the rest alphabetical.
  assert.deepEqual(names.slice(0, 8), ['General', 'Download', 'Group', 'AI', 'Status', 'Owner', 'Channel', 'Rich HTML']);
  assert.deepEqual(names.slice(8), [...names.slice(8)].sort());
  // settings -> Status, evolve/viewonce -> Owner, richhtml -> Rich HTML.
  const status = cats.find((c) => c.name === 'Status');
  assert.ok(status.commands.some((c) => c.cmd === 'autoview'), 'settings plugins map to Status');
  assert.ok(status.commands.some((c) => c.cmd === 'viewoncewatch'), 'viewoncewatch maps to Status');
  const owner = cats.find((c) => c.name === 'Owner');
  assert.ok(owner.commands.some((c) => c.cmd === 'vv'), 'viewonce plugins map to Owner');
  assert.ok(owner.commands.some((c) => c.cmd === 'richvariant'), 'owner-category plugins map to Owner');
  const rich = cats.find((c) => c.name === 'Rich HTML');
  assert.ok(rich.commands.some((c) => c.cmd === 'richtest'), 'richhtml plugins map to Rich HTML');
  // No hidden subcommand registrations anywhere.
  const all = cats.flatMap((c) => c.commands.map((x) => x.cmd));
  assert.ok(!all.some((c) => /^evolve-/.test(c)), 'no evolve-* hidden registrations in the menu');
  assert.equal(new Set(all).size, all.length, 'no duplicate commands in the menu');
});
