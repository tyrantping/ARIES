'use strict';
/**
 * ARIES MD — .antidelete on|off
 * When someone deletes a message, notify the owner with the CACHED copy —
 * but only if the bot saw the message before it was deleted.
 *
 * The cache is real now: lib/messageStore.js records every incoming
 * message (text + media descriptor, never view-once payloads) and
 * lib/antiGuard.js does the reporting. This plugin owns the toggle and
 * re-exports handleDeleteEvent(ctx, event, cache) for index.js to call:
 * event = { key, messageId, chatId, sender } (or { keys: [...] } from
 * Baileys' messages.delete). `cache` is the message store (any object
 * with a .get(id)).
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
 * Called by index.js on a message-delete event. Returns true if a
 * notification was sent.
 */
async function handleDeleteEvent(ctx, event, cache) {
  return antiGuard.handleDeleteEvent(ctx, event, cache);
}

const plugin = {
  name: 'antidelete',
  category: 'settings',
  commands: ['antidelete'],
  aliases: {},
  description: 'Notify the owner with the cached copy when a message is deleted (only if the bot saw it first). Usage: .antidelete on|off',
  execute: async (ctx) => {
    try {
      const arg = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'antidelete', false);
        await ctx.reply(
          '🗑️ *Anti-delete:* ' + (cur ? 'ON' : 'OFF') + '\n\n' +
          'Usage: .antidelete on|off\n\n' +
          'When ON, deleted messages are reported to the owner with the cached copy — but only if the bot saw the message before it was deleted. ' +
          'If the original was never seen by the bot, it cannot be recovered.'
        );
        return;
      }
      await setToggle(ctx, 'antidelete', arg === 'on');
      await ctx.reply(
        arg === 'on'
          ? '✅ Anti-delete is now ON. Deleted messages the bot saw will be reported to the owner with their cached content.'
          : '❌ Anti-delete is now OFF.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the anti-delete setting.'); } catch (_) {}
    }
  },
};

plugin.handleDeleteEvent = handleDeleteEvent;
module.exports = plugin;
