'use strict';
/**
 * ARIES MD — .autoview on|off
 * Automatically view eligible statuses via the supported status-read path.
 * The actual viewing is done by index.js/handler on status updates; this
 * plugin owns the toggle. Requires the handler to call the status-read
 * path for incoming status messages when this toggle is on.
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
  name: 'autoviewstatus',
  category: 'settings',
  commands: ['autoview'],
  aliases: {},
  description: 'Automatically view eligible statuses. Usage: .autoview on|off',
  execute: async (ctx) => {
    try {
      const arg = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'autoviewstatus', false);
        await ctx.reply('👁️ *Auto-view status:* ' + (cur ? 'ON' : 'OFF') + '\n\nUsage: .autoview on|off');
        return;
      }
      await setToggle(ctx, 'autoviewstatus', arg === 'on');
      await ctx.reply(
        arg === 'on'
          ? '✅ Auto-view status is now ON. The bot will view eligible statuses as they arrive.'
          : '❌ Auto-view status is now OFF. The bot will no longer view statuses automatically.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the auto-view setting.'); } catch (_) {}
    }
  },
};
