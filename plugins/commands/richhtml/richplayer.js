'use strict';
/**
 * ARIES MD — .richplayer
 * Sends an audio player preview card (via lib/richHtml.js buildPlayerCard
 * when available, else a static inline fallback) and notes plainly that
 * the audio itself is sent as native WhatsApp audio below the card.
 *
 * The card's play/pause/seek/volume controls are static preview controls:
 * they do NOT claim in-card playback works, because WhatsApp's Rich HTML
 * sandbox does not reliably play audio in-card. If the command is used as
 * a reply to an audio message, that audio is downloaded and sent natively
 * below the card; otherwise only the card is sent, with an explanation.
 */

function loadRichHtml() {
  try { return require('../../../lib/richHtml.js'); } catch (_) { return null; }
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fallbackPlayerHtml(title) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Audio player</title></head>' +
    '<body style="margin:0;padding:16px;font-family:sans-serif;background:#111;color:#fff;">' +
    '<div style="border:1px solid #c9a227;border-radius:12px;padding:16px;">' +
    '<div style="font-size:28px;">🎵</div>' +
    '<h1 style="margin:8px 0;">' + esc(title) + '</h1>' +
    '<div style="display:flex;gap:8px;margin:12px 0;">' +
    '<span style="border:1px solid #888;border-radius:20px;padding:6px 14px;">⏮ Prev</span>' +
    '<span style="border:1px solid #c9a227;border-radius:20px;padding:6px 14px;">▶ Play</span>' +
    '<span style="border:1px solid #888;border-radius:20px;padding:6px 14px;">⏭ Next</span>' +
    '</div>' +
    '<div style="height:6px;background:#333;border-radius:3px;"><div style="width:0%;height:6px;background:#c9a227;border-radius:3px;"></div></div>' +
    '<p style="color:#bbb;margin:12px 0 0;">Seek · Volume · Play/Pause — preview controls. ' +
    'Audio plays from the native WhatsApp audio message sent below this card, not from inside the card.</p>' +
    '</div></body></html>';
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
      (m && m.videoMessage && m.videoMessage.contextInfo) ||
      (m && m.audioMessage && m.audioMessage.contextInfo);
    if (info && info.quotedMessage) return info.quotedMessage;
  } catch (_) {}
  return null;
}

module.exports = {
  name: 'richplayer',
  category: 'richhtml',
  commands: ['richplayer'],
  aliases: {},
  description: 'Audio player preview card + native audio below it. Usage: .richplayer [title] (reply to audio to attach it)',
  execute: async (ctx) => {
    try {
      const title = (ctx.text || '').trim() || 'ARIES MD Player';
      const lib = loadRichHtml();
      let html = null;
      if (lib && typeof lib.buildPlayerCard === 'function') {
        try { html = await lib.buildPlayerCard({ title }); } catch (_) { html = null; }
      }
      if (!html || typeof html !== 'string') html = fallbackPlayerHtml(title);

      const caption =
        '🎵 *' + title + '*\n\n' +
        'Player preview card — the controls in the card are a static preview. ' +
        'Audio is sent as a native WhatsApp audio message below this card.';

      // 1.0.5: inline card (GenAI primitive via relayMessage by default;
      // the variant is persisted in the DB as 'richVariant').
      const { sendRichHtml, getStoredRichVariant } = require('../../../lib/richHtmlSend');
      const variant = await getStoredRichVariant(ctx.db);
      const res = await sendRichHtml(ctx.sock, ctx.chatId, {
        title,
        html,
        fallbackText: caption,
        fileName: 'aries-player.html',
        variant,
      });
      if (!res.ok && res.method !== 'document-fallback') {
        await ctx.reply(caption);
      }

      // If replying to audio, send it natively below the card.
      const quoted = getQuotedMessage(ctx);
      const audioMsg = quoted && (quoted.audioMessage || quoted.pttMessage);
      if (!audioMsg) {
        await ctx.reply('ℹ️ No audio was attached. Reply to an audio message with .richplayer to send that audio natively below the card.');
        return;
      }
      let buffer = null;
      try {
        const baileys = require('@whiskeysockets/baileys');
        if (typeof baileys.downloadContentFromMessage === 'function') {
          const type = quoted.audioMessage ? 'audio' : 'audio';
          const stream = await baileys.downloadContentFromMessage(audioMsg, type);
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          buffer = Buffer.concat(chunks);
        }
      } catch (_) { buffer = null; }
      if (!buffer && ctx.sock && typeof ctx.sock.downloadMediaMessage === 'function') {
        try {
          const out = await ctx.sock.downloadMediaMessage({ message: quoted });
          buffer = Buffer.isBuffer(out) ? out : Buffer.from(out || []);
        } catch (_) {}
      }
      if (!buffer || !buffer.length) {
        await ctx.reply('ℹ️ I could not download the quoted audio (it may have expired), so only the player card above was sent.');
        return;
      }
      await ctx.sock.sendMessage(ctx.chatId, {
        audio: buffer,
        mimetype: audioMsg.mimetype || 'audio/mpeg',
        fileName: title.slice(0, 60) || 'audio',
      });
    } catch (err) {
      try { await ctx.reply('❌ Could not send the player card. Please try again.'); } catch (_) {}
    }
  },
};
