'use strict';
/**
 * ARIES MD — .outofview on|off
 *
 * HONEST NOTE — WhatsApp has no supported "invisible view" API. There is
 * no way for a bot to view someone's status without WhatsApp recording
 * the view. This toggle does NOT make viewing invisible.
 *
 * What it does when ON: the bot still views eligible statuses through the
 * supported status-read path, but the read is DELAYED (handled by
 * index.js/handler, which must honour the 'outofview' toggle + the
 * 'outofview_delay_ms' value). The delay only changes WHEN the view is
 * recorded, not WHETHER it is recorded.
 * When OFF: statuses are viewed immediately (if autoview is on) or not
 * at all (if autoview is off).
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
  name: 'outofviewstatus',
  category: 'settings',
  commands: ['outofview'],
  aliases: {},
  description: 'Delayed status viewing. NOTE: WhatsApp has no supported invisible-view API — this only delays the read, it does not hide it. Usage: .outofview on|off',
  execute: async (ctx) => {
    try {
      const arg = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'outofview', false);
        await ctx.reply(
          '👁️ *Out-of-view status:* ' + (cur ? 'ON (delayed read)' : 'OFF') + '\n\n' +
          'Usage: .outofview on|off\n\n' +
          'Honest note: WhatsApp has no supported "invisible view" API. ' +
          'When ON, the bot views statuses through the normal supported read path but with a delayed read — ' +
          'the view is still recorded by WhatsApp, just later. It is NOT invisible viewing.'
        );
        return;
      }
      await setToggle(ctx, 'outofview', arg === 'on');
      await ctx.reply(
        arg === 'on'
          ? '✅ Out-of-view (delayed status read) is now ON.\n\nReminder: this only DELAYS the status read — WhatsApp still records the view. There is no supported way to view a status invisibly.'
          : '❌ Out-of-view (delayed status read) is now OFF. Statuses are viewed immediately when auto-view is on.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the out-of-view setting.'); } catch (_) {}
    }
  },
};
