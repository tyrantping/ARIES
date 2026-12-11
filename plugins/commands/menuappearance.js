'use strict';
/**
 * ARIES MD — .menuappearance 1|2 (alias: .menumode)
 * Sets the saved menu appearance used by .menu:
 *   1 = normal text menu
 *   2 = Rich HTML menu card (default)
 * The setting is stored in the DB (values.menuAppearance) and survives
 * restarts. .menu 1 / .menu 2 still work as one-off overrides.
 */

module.exports = {
  name: 'menuappearance',
  category: 'general',
  commands: ['menuappearance'],
  aliases: { menuappearance: ['menumode'] },
  description: 'Set the menu style. Usage: .menuappearance 1|2 — 1 = text, 2 = Rich HTML.',
  execute: async (ctx) => {
    try {
      const arg = (ctx.args && ctx.args[0]) || '';
      const current = (() => {
        try {
          if (ctx.db && typeof ctx.db.getValue === 'function') {
            const v = ctx.db.getValue('menuAppearance', 2);
            return v && typeof v.then === 'function' ? 2 : (Number(v) === 1 ? 1 : 2);
          }
        } catch (_) {}
        return 2;
      })();
      if (arg !== '1' && arg !== '2') {
        let cur = current;
        try {
          if (ctx.db && typeof ctx.db.getValue === 'function') {
            cur = Number(await ctx.db.getValue('menuAppearance', 2)) === 1 ? 1 : 2;
          }
        } catch (_) {}
        await ctx.reply(
          '🎛️ *Menu appearance:* ' + cur + (cur === 2 ? ' (Rich HTML)' : ' (text)') + '\n\n' +
          'Usage: .menuappearance 1|2\n' +
          '1 = normal text menu\n' +
          '2 = Rich HTML menu card (default)\n\n' +
          '.menu uses this setting. .menu 1 / .menu 2 override it once.'
        );
        return;
      }
      const n = Number(arg);
      if (ctx.db && typeof ctx.db.setValue === 'function') {
        await ctx.db.setValue('menuAppearance', n);
      }
      await ctx.reply(
        n === 2
          ? '✅ Menu appearance is now *2 — Rich HTML*. .menu will send the Rich HTML card.'
          : '✅ Menu appearance is now *1 — text*. .menu will send the normal text menu.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the menu appearance.'); } catch (_) {}
    }
  },
};
