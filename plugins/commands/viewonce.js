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
  // Effective owner: env OWNER_NUMBER wins, else the auto-detected
  // linked account (digits + LID, see auth/owner.js), plus the live
  // socket identity. OWNER_NUMBERS is handled inside permissions too.
  try {
    const permissions = require('../../lib/permissions');
    // 1.0.7: forward ctx.fromMe so an owner command sent by the linked
    // account itself (any chat) matches, like the command handler does.
    return permissions.isOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock, { fromMe: !!ctx.fromMe });
  } catch (_) {}
  return false;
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
      // Shared extraction (lib/viewonceTrigger.js): handles the full
      // view-once message, the wrapper itself, and the inner media
      // message — the same shapes the reply trigger accepts. Do not
      // re-implement extraction here; the trigger and .vv must agree on
      // what counts as a quoted view-once message.
      const { extractQuotedViewOnce, tryDownloadViewOnce } = require('../../lib/viewonceTrigger');
      // 1.0.7: if this view-once message was already checked (the watch
      // already notified for it), an explicit .vv answers with one short
      // line instead of the full lecture.
      const alreadyChecked = async () => {
        try {
          const { messageContextInfo, getNotifiedOutcome } = require('../../lib/viewonceTrigger');
          const ci = messageContextInfo(ctx.msg);
          const id = ci && ci.stanzaId ? String(ci.stanzaId) : null;
          if (id && getNotifiedOutcome(id)) {
            await ctx.reply('👁️ That view-once message was already checked — the media could not be recovered.');
            return true;
          }
        } catch (_) {}
        return false;
      };
      const extracted = extractQuotedViewOnce(quoted, { allowBareMedia: true });
      if (!extracted || !extracted.media) {
        if (await alreadyChecked()) return;
        await ctx.reply(
          '❌ That message has no view-once media I can download.\n' +
          'The media payload was unavailable — WhatsApp withholds view-once media from web-class linked devices and it cannot be recovered by code.'
        );
        return;
      }
      const { wrapper, media, type, mimetype } = extracted;
      // A view-once message wraps the real content in viewOnceMessage (v2:
      // viewOnceMessageV2). If the inner content is missing or marked
      // unavailable, there is no payload to download.
      let buffer = null;
      try {
        buffer = await tryDownloadViewOnce(ctx.sock, wrapper);
      } catch (_) {
        buffer = null;
      }
      if (!buffer || !buffer.length) {
        if (await alreadyChecked()) return;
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
