'use strict';
/**
 * ARIES MD — .viewoncewatch on|off
 *
 * HONEST view-once handling. There is no code that can force WhatsApp to
 * hand over view-once media it has chosen to withhold: since late 2026
 * WhatsApp withholds view-once media from web-class linked devices, and
 * the media payload simply never arrives. This plugin does not pretend
 * otherwise.
 *
 * What it does when ON: index.js watches for the OWNER replying to, or
 * reacting to, a view-once message (the dual trigger) and calls
 * handleViewOnceEvent(ctx, event) below. That helper then:
 *   - if the media payload WAS provided with the event, forwards it to
 *     the owner; or
 *   - if the media was unavailable, notifies the owner plainly:
 *     "the media payload was unavailable — WhatsApp withholds view-once
 *     media from web-class linked devices and it cannot be recovered
 *     by code".
 *
 * event shape: { chatId, sender, messageId, mediaBuffer?, mimetype?,
 *   mediaType?: 'image'|'video'|'audio', caption? }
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

const UNAVAILABLE_LINE =
  'The media payload was unavailable — WhatsApp withholds view-once media from web-class linked devices and it cannot be recovered by code.';

/**
 * Called by index.js when the owner replies/reacts to a view-once message.
 * Forwards the media when it was actually provided; otherwise tells the
 * owner plainly that it was unavailable. Returns 'forwarded',
 * 'unavailable', 'off' or 'error'.
 */
async function handleViewOnceEvent(ctx, event) {
  try {
    if (!(await getToggle(ctx, 'viewoncewatch', false))) return 'off';
    const owner = ownerJid(ctx);
    if (!owner) return 'error';
    const chatId = (event && event.chatId) || ctx.chatId;
    const buf = event && event.mediaBuffer;
    if (buf && Buffer.isBuffer(buf) && buf.length > 0) {
      const type = (event && event.mediaType) || 'image';
      const caption = '👁️ View-once media (via watch): ' + ((event && event.caption) || '');
      if (type === 'video') {
        await ctx.sock.sendMessage(owner, { video: buf, mimetype: (event && event.mimetype) || 'video/mp4', caption });
      } else if (type === 'audio') {
        await ctx.sock.sendMessage(owner, { audio: buf, mimetype: (event && event.mimetype) || 'audio/mpeg' });
      } else {
        await ctx.sock.sendMessage(owner, { image: buf, caption });
      }
      if (chatId && chatId !== owner) {
        try { await ctx.sock.sendMessage(chatId, { text: '✅ View-once media forwarded to the owner.' }); } catch (_) {}
      }
      return 'forwarded';
    }
    await ctx.sock.sendMessage(owner, {
      text:
        '👁️ *View-once watch:* you replied/reacted to a view-once message in ' + (chatId || 'a chat') + ', but it could not be recovered.\n\n' + UNAVAILABLE_LINE,
    });
    return 'unavailable';
  } catch (_) {
    return 'error';
  }
}

const plugin = {
  name: 'viewoncewatch',
  category: 'settings',
  commands: ['viewoncewatch'],
  aliases: {},
  description: 'Watch for your reply/reaction to a view-once message and report whether its media was recoverable. Usage: .viewoncewatch on|off',
  execute: async (ctx) => {
    try {
      const arg = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'viewoncewatch', false);
        await ctx.reply(
          '👁️ *View-once watch:* ' + (cur ? 'ON' : 'OFF') + '\n\n' +
          'Usage: .viewoncewatch on|off\n\n' +
          'When ON, replying or reacting to a view-once message makes the bot report whether its media was recoverable. ' +
          'Honest limit: if WhatsApp withheld the media payload (as it does for web-class linked devices), no code can recover it — the bot will say so instead of faking a result. ' +
          'Use .vv (owner only) to try a direct quoted download.'
        );
        return;
      }
      await setToggle(ctx, 'viewoncewatch', arg === 'on');
      await ctx.reply(
        arg === 'on'
          ? '✅ View-once watch is now ON. Reply or react to a view-once message and I will report whether its media was recoverable.\n\nNote: if WhatsApp withheld the media, I will tell you plainly — it cannot be recovered by code.'
          : '❌ View-once watch is now OFF.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the view-once watch setting.'); } catch (_) {}
    }
  },
};

plugin.handleViewOnceEvent = handleViewOnceEvent;
module.exports = plugin;
