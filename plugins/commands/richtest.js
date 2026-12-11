'use strict';
/**
 * ARIES MD — .richtest
 *
 * Sends a tiny known-good Rich HTML card (one heading + one line of
 * text, static-first, no scripts that matter) using the CURRENT
 * 'richVariant' DB value via sendRichHtml, so the user can test in
 * seconds whether the current variant renders on their phone without
 * waiting for the full menu. 'genai' (default) is the full proven
 * shape (GenAIUnifiedResponse + FOA HTML primitive, built with
 * generateWAMessageFromContent); 'foa' is the old 1.0.4 flat-JSON
 * envelope. If the card renders, the variant works; if WhatsApp
 * says "Update WhatsApp", switch with .richvariant genai|foa and
 * test again.
 */

const { sendRichHtml, getStoredRichVariant } = require('../../lib/richHtmlSend');
const { resolveThemeName } = require('../../lib/richThemes');

const TEST_HTML = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<style>body{font-family:system-ui,sans-serif;background:#14100a;color:#f5eeda;padding:16px;margin:0}' +
  '.card{max-width:480px;margin:0 auto;background:#1a1710;border:1px solid #c9a227;border-radius:16px;padding:20px}' +
  'h1{font-size:20px;color:#d4af37;margin:0 0 8px}.x{color:#d4af37}' +
  'p{font-size:14px;line-height:1.5;margin:0}</style></head>' +
  '<body><div class="card"><h1><span class="x">✚</span> ARIES MD — Rich test</h1>' +
  '<p>If you can read this card, Rich HTML renders on your WhatsApp. If you see "Update WhatsApp" instead, run .richvariant to switch the card variant and try again.</p>' +
  '</div></body></html>';

module.exports = {
  name: 'richtest',
  category: 'richhtml',
  commands: ['richtest'],
  aliases: {},
  description: 'Send a tiny test Rich HTML card with the current variant, to check whether Rich HTML renders on your phone. Usage: .richtest',
  execute: async (ctx) => {
    try {
      const cfg = ctx.config || {};
      const variant = await getStoredRichVariant(ctx.db);
      let themeName;
      try { themeName = await resolveThemeName(ctx.db); } catch (_) { themeName = undefined; }
      const res = await sendRichHtml(ctx.sock, ctx.chatId, {
        title: (cfg.BOT_NAME || 'ARIES MD') + ' — Rich test',
        html: TEST_HTML,
        fallbackText: '✚ ARIES MD — Rich test: the inline card did not render on this client. Current variant: ' + variant + (themeName ? '. Theme: ' + themeName + '.' : '') + ' Try .richvariant to switch it.',
        fileName: 'aries-rich-test.html',
        variant,
        ...(themeName ? { themeName } : {}),
      });
      if (!res.ok && res.method !== 'document-fallback') {
        await ctx.reply('❌ The test card failed validation and was not sent. Current variant: ' + variant + (themeName ? ', theme: ' + themeName : '') + '.');
      }
    } catch (err) {
      try { await ctx.reply('❌ Could not send the Rich test card. Please try again.'); } catch (_) {}
      if (ctx.logger && typeof ctx.logger.error === 'function') ctx.logger.error(err);
    }
  },
};
