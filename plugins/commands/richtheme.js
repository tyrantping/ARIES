'use strict';
/**
 * ARIES MD — .richtheme [hacker|classic|neon|vapor|arcade|glass|auto] (owner only)
 *
 * Picks the look of every Rich HTML card. The choice is persisted in
 * the DB ('richTheme', default 'auto') and survives restarts:
 *   hacker  — terminal green on near-black, monospace
 *   classic — ARIES dark/gold (the 1.0.5 menu look), serif
 *   neon    — magenta/cyan glow on deep violet
 *   vapor   — pink/cyan sunset gradient
 *   arcade  — chunky yellow/red on deep indigo, monospace
 *   glass   — translucent panels on a blue/violet gradient
 *   auto    — a different theme every time (default)
 * With no argument it reports the current setting and lists all
 * names. Owner check uses the shared lib/permissions check, like
 * .richvariant (auto-detected owner, digits + LID).
 */

const { THEME_NAMES, getTheme } = require('../../lib/richThemes');
const { requireOwner } = require('../../lib/permissions');

/** The stored setting: a valid theme name or 'auto' (default). */
async function currentSetting(ctx) {
  try {
    if (ctx.db && typeof ctx.db.getValue === 'function') {
      const v = String(await ctx.db.getValue('richTheme', 'auto') || '').trim().toLowerCase();
      return getTheme(v) ? v : 'auto';
    }
  } catch (_) { /* fall through to the default */ }
  return 'auto';
}

function listThemes() {
  return THEME_NAMES.map((n) => {
    const t = getTheme(n);
    return `✚ *${n}* — ${t.label}`;
  }).join('\n');
}

function describe(setting) {
  if (setting === 'auto') return '*auto* — a different look every time';
  const t = getTheme(setting);
  return `*${setting}* — ${t ? t.label : setting}`;
}

module.exports = {
  name: 'richtheme',
  category: 'owner',
  commands: ['richtheme'],
  aliases: {},
  description: 'Owner only. Choose the look of Rich HTML cards. Usage: .richtheme [hacker|classic|neon|vapor|arcade|glass|auto] — no argument shows the current theme.',
  ownerOnly: true,
  execute: async (ctx) => {
    try {
      const gate = requireOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock);
      if (!gate.ok) {
        await ctx.reply('❌ ' + (gate.reason || 'This command is for the bot owner only.'));
        return;
      }
      const arg = String((ctx.args && ctx.args[0]) || '').trim().toLowerCase();
      if (!arg) {
        const cur = await currentSetting(ctx);
        await ctx.reply(
          '🎨 *Rich theme:* ' + describe(cur) + '\n\n' +
          listThemes() + '\n' +
          '🎲 *auto*: a different look every time\n\n' +
          'Choose: .richtheme neon\n' +
          'See it on the menu: .menu 2'
        );
        return;
      }
      if (arg !== 'auto' && !getTheme(arg)) {
        await ctx.reply(
          '❌ Unknown theme "' + arg + '". Choose one of: ' + [...THEME_NAMES, 'auto'].join(', ')
        );
        return;
      }
      if (ctx.db && typeof ctx.db.setValue === 'function') {
        await ctx.db.setValue('richTheme', arg);
      }
      await ctx.reply(
        arg === 'auto'
          ? '🎲 *Rich theme: AUTO*\nA different look every time. See it on the menu: .menu 2'
          : '🎨 *Rich theme: ' + getTheme(arg).label + '*\nSee it on the menu: .menu 2'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the Rich theme.'); } catch (_) {}
      if (ctx.logger && typeof ctx.logger.error === 'function') ctx.logger.error(err);
    }
  },
};
