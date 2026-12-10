'use strict';
/**
 * ARIES MD — .chatbot on|off [+ group/private toggles]
 * Controls the AI chatbot:
 *   .chatbot on|off            — master switch
 *   .chatbot group on|off     — chatbot replies in groups
 *   .chatbot private on|off   — chatbot replies in private chats
 *   .chatbot status           — show all three states
 *
 * The actual replying is done by index.js/handler (it checks the
 * 'chatbot' master toggle plus the per-scope toggle before answering a
 * non-command message with the AI provider). This plugin owns the toggles.
 * With no argument it reports the current state.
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

async function statusText(ctx) {
  const master = await getToggle(ctx, 'chatbot', false);
  const group = await getToggle(ctx, 'chatbot_group', false);
  const priv = await getToggle(ctx, 'chatbot_private', false);
  return (
    '🤖 *Chatbot*\n\n' +
    'Master: ' + (master ? 'ON ✅' : 'OFF ❌') + '\n' +
    'In groups: ' + (group ? 'ON ✅' : 'OFF ❌') + '\n' +
    'In private chats: ' + (priv ? 'ON ✅' : 'OFF ❌') + '\n\n' +
    'Usage:\n.chatbot on|off\n.chatbot group on|off\n.chatbot private on|off'
  );
}

module.exports = {
  name: 'chatbot',
  category: 'settings',
  commands: ['chatbot'],
  aliases: {},
  description: 'Toggle the AI chatbot. Usage: .chatbot on|off | group on|off | private on|off',
  execute: async (ctx) => {
    try {
      const args = (ctx.args || []).map((a) => String(a).toLowerCase());
      if (!args.length || args[0] === 'status') {
        await ctx.reply(await statusText(ctx));
        return;
      }
      if (args[0] === 'group' || args[0] === 'private') {
        const scope = args[0];
        const val = args[1];
        if (val !== 'on' && val !== 'off') {
          await ctx.reply('❌ Usage: .chatbot ' + scope + ' on|off');
          return;
        }
        await setToggle(ctx, 'chatbot_' + scope, val === 'on');
        await ctx.reply(
          (val === 'on' ? '✅ Chatbot is now ON in ' : '❌ Chatbot is now OFF in ') +
          (scope === 'group' ? 'groups.' : 'private chats.') +
          ' (Master switch still applies — turn it on with .chatbot on)'
        );
        return;
      }
      if (args[0] === 'on' || args[0] === 'off') {
        await setToggle(ctx, 'chatbot', args[0] === 'on');
        await ctx.reply(
          args[0] === 'on'
            ? '✅ Chatbot is now ON. (It also needs the group/private scope on: .chatbot group on / .chatbot private on)'
            : '❌ Chatbot is now OFF.'
        );
        return;
      }
      await ctx.reply('❌ Unknown chatbot option.\n\n' + await statusText(ctx));
    } catch (err) {
      try { await ctx.reply('❌ Could not change the chatbot setting.'); } catch (_) {}
    }
  },
};
