'use strict';
/**
 * ARIES MD — .antiedit on|off
 * When someone edits a message, notify the owner with the ORIGINAL text —
 * but only if the bot saw the message before the edit.
 *
 * Same cache principle as anti-delete: index.js/handler MUST cache every
 * seen message (messageId -> { sender, chatId, text, timestamp }). On an
 * edit event the handler compares the cached original with the new text.
 * If the message was never cached, the honest reply is that the original
 * was never seen by the bot and cannot be recovered.
 *
 * This plugin owns the toggle. It also exports handleEditEvent(ctx, event,
 * cache) for index.js to call: event = { messageId, chatId, sender,
 * newText }.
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
 * Called by index.js on a message-edit event. `cache` is a Map (or any
 * object with a .get(id)) of messageId -> cached message.
 * Returns true if a notification was sent.
 */
async function handleEditEvent(ctx, event, cache) {
  try {
    if (!(await getToggle(ctx, 'antiedit', false))) return false;
    const id = (event && event.messageId) || '';
    const cached = cache && typeof cache.get === 'function' ? cache.get(id) : null;
    const owner = ownerJid(ctx);
    if (!owner) return false;
    if (!cached || !cached.text) {
      await ctx.sock.sendMessage(owner, {
        text:
          '✏️ *Anti-edit:* a message was edited in ' + (event.chatId || 'a chat') + '.\n' +
          'The original was never seen by the bot, so I cannot show what it said before.',
      });
      return true;
    }
    if (cached.text === event.newText) return false; // no real change
    await ctx.sock.sendMessage(owner, {
      text:
        '✏️ *Anti-edit:* @' + String(cached.sender || '').split('@')[0] + ' edited a message in ' + (cached.chatId || event.chatId) + '.\n\n' +
        'Before:\n' + cached.text + '\n\nAfter:\n' + (event.newText || '[empty]'),
      mentions: cached.sender ? [cached.sender] : [],
    });
    return true;
  } catch (_) {
    return false;
  }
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
