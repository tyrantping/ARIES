'use strict';
/**
 * ARIES MD — .antidelete on|off
 * When someone deletes a message, notify the owner with the CACHED copy —
 * but only if the bot saw the message before it was deleted.
 *
 * Cache principle (index.js/handler MUST cache every seen message, with
 * sender, chat, text/media reference and timestamp, for this to work):
 * on a message-delete event the handler looks the message id up in the
 * cache. Hit → the owner is notified with the cached content. Miss →
 * the honest reply is "the original was never seen by the bot", because
 * a deleted message the bot never received cannot be recovered by code.
 *
 * This plugin owns the toggle. It also exports handleDeleteEvent(ctx,
 * event) for index.js to call: event = { key, messageId, chatId, sender }.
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

function ownerJid(ctx) {
  const cfg = ctx.config || {};
  const num = String(cfg.OWNER_NUMBER || process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
  return num ? num + '@s.whatsapp.net' : null;
}

/**
 * Called by index.js on a message-delete event. `cache` is a Map (or any
 * object with a .get(id)) of messageId -> cached message { sender, chatId,
 * text, type, timestamp }. Returns true if a notification was sent.
 */
async function handleDeleteEvent(ctx, event, cache) {
  try {
    if (!(await getToggle(ctx, 'antidelete', false))) return false;
    const id = (event && (event.messageId || (event.key && event.key.id))) || '';
    const cached = cache && typeof cache.get === 'function' ? cache.get(id) : null;
    const owner = ownerJid(ctx);
    if (!owner) return false;
    if (!cached) {
      await ctx.sock.sendMessage(owner, {
        text:
          '🗑️ *Anti-delete:* a message was deleted in ' + (event.chatId || 'a chat') + '.\n' +
          'The original was never seen by the bot, so I cannot show what it said.',
      });
      return true;
    }
    const when = cached.timestamp ? new Date(cached.timestamp).toLocaleString() : 'unknown time';
    await ctx.sock.sendMessage(owner, {
      text:
        '🗑️ *Anti-delete:* @' + String(cached.sender || '').split('@')[0] + ' deleted a message in ' + (cached.chatId || event.chatId) + ' (' + when + ').\n\n' +
        'Original (' + (cached.type || 'text') + '):\n' + (cached.text || '[media message — text not cached]'),
      mentions: cached.sender ? [cached.sender] : [],
    });
    return true;
  } catch (_) {
    return false;
  }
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
