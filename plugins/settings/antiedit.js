'use strict';
/**
 * ARIES MD — .antiedit on|off
 * When someone edits a message, notify the owner with the ORIGINAL text —
 * but only if the bot saw the message before the edit.
 *
 * The cache is real now: lib/messageStore.js records every incoming
 * message and lib/antiGuard.js does the reporting. This plugin owns the
 * toggle and re-exports handleEditEvent(ctx, event, cache) for index.js
 * to call: event = { messageId, chatId, sender, newText } (or a
 * messages.update entry). `cache` is the message store (any object with
 * a .get(id)).
 *
 * Destination: the owner DM for a private chat, the same chat for a
 * group. Miss (never cached) → an honest "cannot be recovered" report;
 * content is never invented.
 */

const antiGuard = require('../../lib/antiGuard');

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

/**
 * Called by index.js on a message-edit event. Returns true if a
 * notification was sent.
 */
async function handleEditEvent(ctx, event, cache) {
  return antiGuard.handleEditEvent(ctx, event, cache);
}

const plugin = {
  name: 'antiedit',
  category: 'settings',
  commands: ['antiedit'],
  aliases: {},
  description: 'Notify the owner of the original text when a message is edited (only if the bot saw it first). Usage: .antiedit on|off',
  execute: async (ctx) => {
    try {
      const arg = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'antiedit', false);
        await ctx.reply(
          '✏️ *Anti-edit:* ' + (cur ? 'ON' : 'OFF') + '\n\n' +
          'Usage: .antiedit on|off\n\n' +
          'When ON, edited messages are reported to the owner with the original text — but only if the bot saw the message before it was edited. ' +
          'If the original was never seen by the bot, it cannot be recovered.'
        );
        return;
      }
      await setToggle(ctx, 'antiedit', arg === 'on');
      await ctx.reply(
        arg === 'on'
          ? '✅ Anti-edit is now ON. Edited messages the bot saw will be reported to the owner with the original text.'
          : '❌ Anti-edit is now OFF.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the anti-edit setting.'); } catch (_) {}
    }
  },
};

plugin.handleEditEvent = handleEditEvent;
module.exports = plugin;
