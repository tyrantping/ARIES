'use strict';
/**
 * ARIES MD — .translate <lang> <text>
 * LibreTranslate public endpoint, with LIBRETRANSLATE_URL env override.
 * Honest error if the service is unreachable or rejects the request.
 * Usage: .translate es Hello, how are you?
 */

module.exports = {
  name: 'translate',
  category: 'general',
  commands: ['translate'],
  aliases: { translate: ['tr'] },
  description: 'Translate text. Usage: .translate <lang> <text>',
  execute: async (ctx) => {
    try {
      const args = ctx.args || [];
      if (args.length < 2) {
        await ctx.reply(
          '❌ Usage: .translate <language code> <text>\n' +
          'Example: .translate es Hello, how are you?\n' +
          'Common codes: en, es, fr, de, sw, ar, zh, hi, pt'
        );
        return;
      }
      const target = String(args[0]).toLowerCase().replace(/[^a-z-]/g, '').slice(0, 10);
      const text = args.slice(1).join(' ');
      if (!target || !text) {
        await ctx.reply('❌ Usage: .translate <language code> <text>');
        return;
      }
      const base = (process.env.LIBRETRANSLATE_URL || 'https://libretranslate.com').replace(/\/$/, '');
      const apiKey = process.env.LIBRETRANSLATE_API_KEY || '';
      let res;
      try {
        res = await fetch(base + '/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            q: text,
            source: 'auto',
            target,
            format: 'text',
            ...(apiKey ? { api_key: apiKey } : {}),
          }),
          signal: AbortSignal.timeout(20000),
        });
      } catch (err) {
        await ctx.reply('❌ Could not reach the translation service. Please check your connection and try again.');
        return;
      }
      if (!res.ok) {
        await ctx.reply('❌ The translation service returned an error (HTTP ' + res.status + '). It may need an API key — set LIBRETRANSLATE_API_KEY or LIBRETRANSLATE_URL.');
        return;
      }
      const data = await res.json().catch(() => null);
      if (!data || typeof data.translatedText !== 'string' || !data.translatedText) {
        await ctx.reply('❌ The translation service gave an empty reply. Try again or use a different language code.');
        return;
      }
      await ctx.reply('🌐 *Translation (' + target + ')*\n\n' + data.translatedText);
    } catch (err) {
      try { await ctx.reply('❌ Translation failed. Please try again.'); } catch (_) {}
    }
  },
};
