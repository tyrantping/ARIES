'use strict';
/**
 * ARIES MD — .vv (owner only)
 * Reply to a view-once message with .vv to try downloading its media
 * directly from the quoted message (downloadContentFromMessage on the
 * quoted view-once message) and forwarding it.
 *
 * Honest limits, stated in the reply when they apply:
 *  - WhatsApp withholds view-once media from web-class linked devices, so
 *    the quoted message often arrives as an unavailable placeholder with
 *    no downloadable payload. In that case this command says so plainly.
 *  - Media download links are short-lived; an expired link also fails
 *    with a clear message instead of a fake file.
 */

function isOwner(ctx) {
  const owners = [];
  const cfg = ctx.config || {};
  if (cfg.OWNER_NUMBER) owners.push(String(cfg.OWNER_NUMBER));
  if (cfg.OWNER_NUMBERS) owners.push(...[].concat(cfg.OWNER_NUMBERS));
  if (process.env.OWNER_NUMBER) owners.push(process.env.OWNER_NUMBER);
  if (!owners.length) return false;
  const sender = String(ctx.sender || '').replace(/[^0-9]/g, '');
  return owners.some((o) => {
    const n = String(o).replace(/[^0-9]/g, '');
    return n && (sender === n || sender.endsWith(n));
  });
}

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
      (m && m.videoMessage && m.videoMessage.contextInfo);
    if (info && info.quotedMessage) return info.quotedMessage;
  } catch (_) {}
  return null;
}

module.exports = {
  name: 'vv',
  category: 'viewonce',
  commands: ['vv'],
  aliases: {},
  description: 'Owner only. Retrieve a quoted view-once message\'s media. Usage: reply to a view-once message with .vv',
  ownerOnly: true,
  execute: async (ctx) => {
    try {
      if (!isOwner(ctx)) {
        await ctx.reply('❌ Only the bot owner can use .vv.');
        return;
      }
      const quoted = getQuotedMessage(ctx);
      if (!quoted) {
        await ctx.reply('❌ Reply to a view-once message with .vv to try retrieving its media.');
        return;
      }
      // A view-once message wraps the real content in viewOnceMessage (v2:
      // viewOnceMessageV2). Unwrap it; if the inner content is missing or
      // marked unavailable, there is no payload to download.
      const inner = quoted.viewOnceMessage || quoted.viewOnceMessageV2 || quoted;
      const content = inner.message || inner;
      const mediaTypes = ['imageMessage', 'videoMessage', 'audioMessage'];
      let media = null;
      let type = null;
      for (const t of mediaTypes) {
        if (content && content[t]) { media = content[t]; type = t.replace('Message', ''); break; }
      }
      if (!media) {
        await ctx.reply(
          '❌ That message has no view-once media I can download.\n' +
          'The media payload was unavailable — WhatsApp withholds view-once media from web-class linked devices and it cannot be recovered by code.'
        );
        return;
      }
      if (media.viewOnce === false && !quoted.viewOnceMessage && !quoted.viewOnceMessageV2) {
        // Not actually a view-once message, but still try the download.
      }
      let buffer = null;
      try {
        const baileys = require('@whiskeysockets/baileys');
        if (typeof baileys.downloadContentFromMessage === 'function') {
          const stream = await baileys.downloadContentFromMessage(media, type);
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
      if (!buffer || !buffer.length) {
        await ctx.reply(
          '❌ I could not download that view-once media.\n' +
          'The media payload was unavailable — WhatsApp withholds view-once media from web-class linked devices and it cannot be recovered by code. ' +
          'If the media link had simply expired, that also gives this same empty result.'
        );
        return;
      }
      const caption = '👁️ View-once media retrieved';
      if (type === 'video') {
        await ctx.sock.sendMessage(ctx.chatId, { video: buffer, mimetype: media.mimetype || 'video/mp4', caption });
      } else if (type === 'audio') {
        await ctx.sock.sendMessage(ctx.chatId, { audio: buffer, mimetype: media.mimetype || 'audio/mpeg' });
      } else {
        await ctx.sock.sendMessage(ctx.chatId, { image: buffer, caption });
      }
    } catch (err) {
      try { await ctx.reply('❌ Could not retrieve that view-once media. The media payload was unavailable.'); } catch (_) {}
    }
  },
};
