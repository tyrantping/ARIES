'use strict';
/**
 * ARIES MD — .toimage
 * Reply to a sticker with .toimage to get it back as an image.
 * Downloads the quoted sticker with Baileys downloadContentFromMessage.
 */

function getQuotedMessage(ctx) {
  if (ctx.quoted) {
    if (ctx.quoted.message) return ctx.quoted.message;
    return ctx.quoted;
  }
  try {
    const m = ctx.msg && ctx.msg.message;
    const info =
      (m && m.extendedTextMessage && m.extendedTextMessage.contextInfo) ||
      (m && m.imageMessage && m.imageMessage.contextInfo) ||
      (m && m.videoMessage && m.videoMessage.contextInfo) ||
      (m && m.stickerMessage && m.stickerMessage.contextInfo);
    if (info && info.quotedMessage) return info.quotedMessage;
  } catch (_) {}
  return null;
}

module.exports = {
  name: 'toimage',
  category: 'general',
  commands: ['toimage'],
  aliases: { toimage: ['toimg'] },
  description: 'Turn a quoted sticker back into an image. Usage: reply to a sticker with .toimage',
  execute: async (ctx) => {
    try {
      const quoted = getQuotedMessage(ctx);
      if (!quoted || !quoted.stickerMessage) {
        await ctx.reply('❌ Reply to a sticker with .toimage to turn it into an image.');
        return;
      }
      let buffer = null;
      try {
        const baileys = require('@whiskeysockets/baileys');
        if (typeof baileys.downloadContentFromMessage === 'function') {
          const stream = await baileys.downloadContentFromMessage(quoted.stickerMessage, 'sticker');
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          buffer = Buffer.concat(chunks);
        }
      } catch (_) {
        buffer = null;
      }
      if (!buffer && ctx.sock && typeof ctx.sock.downloadMediaMessage === 'function') {
        try {
          const out = await ctx.sock.downloadMediaMessage({ message: quoted });
          buffer = Buffer.isBuffer(out) ? out : Buffer.from(out || []);
        } catch (_) {}
      }
      if (!buffer || buffer.length === 0) {
        await ctx.reply('❌ Could not download that sticker. It may have expired, or media download is unavailable in this Baileys build.');
        return;
      }
      await ctx.sock.sendMessage(ctx.chatId, {
        image: buffer,
        caption: '🖼️ Here is your sticker as an image.',
      });
    } catch (err) {
      try { await ctx.reply('❌ Could not convert the sticker to an image.'); } catch (_) {}
    }
  },
};
