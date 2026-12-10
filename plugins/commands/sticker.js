'use strict';
/**
 * ARIES MD — .sticker
 * Reply to an image or short video with .sticker to turn it into a sticker.
 * Downloads the quoted media with Baileys downloadContentFromMessage and
 * sends it back as a sticker. Honest errors when there is no quoted media
 * or the download/conversion fails (video stickers need a WebP-capable
 * conversion; if the send fails the error is reported, not faked).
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

async function downloadQuotedBuffer(ctx, quotedMsg) {
  const types = ['imageMessage', 'videoMessage', 'stickerMessage'];
  let media = null;
  let type = null;
  for (const t of types) {
    if (quotedMsg && quotedMsg[t]) {
      media = quotedMsg[t];
      type = t.replace('Message', '');
      break;
    }
  }
  if (!media) throw new Error('NO_MEDIA');

  let downloader = null;
  try {
    const baileys = require('@whiskeysockets/baileys');
    downloader = baileys.downloadContentFromMessage;
  } catch (_) {}

  if (typeof downloader === 'function') {
    const stream = await downloader(media, type);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return { buffer: Buffer.concat(chunks), type, mimetype: media.mimetype || '' };
  }
  if (ctx.sock && typeof ctx.sock.downloadMediaMessage === 'function') {
    const buf = await ctx.sock.downloadMediaMessage({ message: quotedMsg });
    const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
    return { buffer, type, mimetype: media.mimetype || '' };
  }
  throw new Error('NO_DOWNLOADER');
}

module.exports = {
  name: 'sticker',
  category: 'general',
  commands: ['sticker'],
  aliases: { sticker: ['s'] },
  description: 'Turn a quoted image/video into a sticker. Usage: reply to media with .sticker',
  execute: async (ctx) => {
    try {
      const quoted = getQuotedMessage(ctx);
      if (!quoted) {
        await ctx.reply('❌ Reply to an image or short video with .sticker to turn it into a sticker.');
        return;
      }
      let media;
      try {
        media = await downloadQuotedBuffer(ctx, quoted);
      } catch (err) {
        if (err && err.message === 'NO_MEDIA') {
          await ctx.reply('❌ That message has no image or video. Reply to an image or short video with .sticker.');
        } else if (err && err.message === 'NO_DOWNLOADER') {
          await ctx.reply('❌ Media download is not available in this Baileys build, so I cannot make the sticker.');
        } else {
          await ctx.reply('❌ Could not download that media, so no sticker was made. The media may have expired.');
        }
        return;
      }
      if (!media.buffer || media.buffer.length === 0) {
        await ctx.reply('❌ The download came back empty — the media may have expired.');
        return;
      }
      try {
        await ctx.sock.sendMessage(ctx.chatId, { sticker: media.buffer });
      } catch (err) {
        await ctx.reply(
          '❌ WhatsApp rejected the sticker. ' +
          (media.type === 'video'
            ? 'Video stickers need to be short and WebP-compatible; try a still image instead.'
            : 'Try a different image.')
        );
      }
    } catch (err) {
      try { await ctx.reply('❌ Could not create the sticker. Please try again.'); } catch (_) {}
    }
  },
};
