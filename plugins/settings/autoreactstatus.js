'use strict';
/**
 * ARIES MD — .autoreact on|off [emoji|random|emoji1,emoji2,...]
 * Automatically react to statuses with an emoji. The emoji choice is
 * stored in the db:
 *   - a single emoji: always react with it (default ❤️)
 *   - "random": pick a random emoji from a built-in set each time
 *   - a comma list (e.g. ❤️,🔥,😂): pick one at random from the list
 * The actual reacting is done by index.js/handler on status updates; this
 * plugin owns the toggle + emoji config.
 */

const RANDOM_SET = ['❤️', '🔥', '😂', '😮', '😢', '🙏', '👍', '🥰'];

async function getToggle(ctx, name, def) {
  try {
    if (ctx.db && typeof ctx.db.getToggle === 'function') return await ctx.db.getToggle(name, def);
  } catch (_) {}
  return def;
}
async function setToggle(ctx, name, val) {
  try {
    if (ctx.db && typeof ctx.db.setToggle === 'function') { await ctx.db.setToggle(name, val); return true; }
  } catch (_) {}
  return false;
}
/* Emoji config is a STRING, not a boolean — db.setToggle() coerces to
 * true/false and would destroy it. It lives in the values store. */
async function getValue(ctx, name, def) {
  try {
    if (ctx.db && typeof ctx.db.getValue === 'function') {
      const v = await ctx.db.getValue(name, def);
      return v === undefined ? def : v;
    }
  } catch (_) {}
  return def;
}
async function setValue(ctx, name, val) {
  try {
    if (ctx.db && typeof ctx.db.setValue === 'function') { await ctx.db.setValue(name, val); return true; }
  } catch (_) {}
  return false;
}

module.exports = {
  name: 'autoreactstatus',
  category: 'settings',
  commands: ['autoreact'],
  aliases: {},
  description: 'Auto-react to statuses. Usage: .autoreact on|off [emoji|random|emoji1,emoji2]',
  execute: async (ctx) => {
    try {
      const args = ctx.args || [];
      const arg = (args[0] || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'autoreactstatus', false);
        const emoji = await getValue(ctx, 'autoreact_emoji', '❤️');
        await ctx.reply(
          '💬 *Auto-react to status:* ' + (cur ? 'ON' : 'OFF') + '\n' +
          'Emoji: ' + emoji + '\n\n' +
          'Usage: .autoreact on|off [emoji|random|emoji1,emoji2]\n' +
          'Examples:\n.autoreact on ❤️\n.autoreact on random\n.autoreact on ❤️,🔥,😂'
        );
        return;
      }
      await setToggle(ctx, 'autoreactstatus', arg === 'on');
      const choice = (args[1] || '').trim();
      if (arg === 'on' && choice) {
        if (choice.toLowerCase() === 'random') {
          await setValue(ctx, 'autoreact_emoji', 'random');
          await setValue(ctx, 'autoreact_list', RANDOM_SET.join(','));
          await ctx.reply('✅ Auto-react to status is now ON with a RANDOM emoji each time.');
        } else if (choice.includes(',')) {
          const list = choice.split(',').map((e) => e.trim()).filter(Boolean);
          if (!list.length) {
            await ctx.reply('❌ Give at least one emoji, e.g. .autoreact on ❤️,🔥,😂');
            return;
          }
          await setValue(ctx, 'autoreact_emoji', 'list');
          await setValue(ctx, 'autoreact_list', list.join(','));
          await ctx.reply('✅ Auto-react to status is now ON, picking randomly from: ' + list.join(' '));
        } else {
          await setValue(ctx, 'autoreact_emoji', choice);
          await ctx.reply('✅ Auto-react to status is now ON with emoji: ' + choice);
        }
        return;
      }
      await ctx.reply(
        arg === 'on'
          ? '✅ Auto-react to status is now ON.'
          : '❌ Auto-react to status is now OFF.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the auto-react setting.'); } catch (_) {}
    }
  },
};
