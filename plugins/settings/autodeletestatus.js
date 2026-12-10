'use strict';
/**
 * ARIES MD — .autodeletestatus on|off
 * Auto-deletes ONLY the bot's OWN statuses, via the supported status
 * delete path (handled by index.js/handler when this toggle is on).
 *
 * Stated plainly: this CANNOT delete other people's statuses. WhatsApp
 * gives no account the ability to delete someone else's status — only
 * the person who posted it (or WhatsApp itself) can remove it.
 */

async function getToggle(ctx, name, def) {
  try {
    if (ctx.db && typeof ctx.db.getToggle === 'function') return !!(await ctx.db.getToggle(name, def));
  } catch (_) {}
  return def;
}
async function setToggle(ctx, name, val) {
  try {
    if (ctx.db && typeof ctx.db.setToggle === 'function') { await ctx.db.setToggle(name, val); return true; }
  } catch (_) {}
  return false;
}

module.exports = {
  name: 'autodeletestatus',
  category: 'settings',
  commands: ['autodeletestatus'],
  aliases: {},
  description: 'Auto-delete the bot\'s OWN statuses only. It cannot delete other people\'s statuses. Usage: .autodeletestatus on|off',
  execute: async (ctx) => {
    try {
      const arg = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'autodeletestatus', false);
        await ctx.reply(
          '🗑️ *Auto-delete status:* ' + (cur ? 'ON' : 'OFF') + '\n\n' +
          'Usage: .autodeletestatus on|off\n\n' +
          'This deletes ONLY the bot\'s own statuses. It cannot delete other people\'s statuses — WhatsApp does not allow that for any account.'
        );
        return;
      }
      await setToggle(ctx, 'autodeletestatus', arg === 'on');
      await ctx.reply(
        arg === 'on'
          ? '✅ Auto-delete of the bot\'s OWN statuses is now ON.\n\nNote: this cannot delete other people\'s statuses — only the bot\'s own.'
          : '❌ Auto-delete of the bot\'s own statuses is now OFF.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the auto-delete-status setting.'); } catch (_) {}
    }
  },
};
