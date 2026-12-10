'use strict';
/**
 * ARIES MD — .shorturl <url>
 * Shortens a link with the is.gd API (format=simple). Real shortening only;
 * if is.gd is unreachable or rejects the URL, the error is reported.
 */

module.exports = {
  name: 'shorturl',
  category: 'general',
  commands: ['shorturl'],
  aliases: {},
  description: 'Shorten a link with is.gd. Usage: .shorturl <url>',
  execute: async (ctx) => {
    try {
      const raw = ((ctx.args && ctx.args[0]) || '').trim();
      if (!raw) {
        await ctx.reply('❌ Usage: .shorturl <url>\nExample: .shorturl https://example.com/some/long/page');
        return;
      }
      let url;
      try {
        url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
      } catch (_) {
        await ctx.reply('❌ That does not look like a valid URL.');
        return;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        await ctx.reply('❌ Only http:// and https:// links can be shortened.');
        return;
      }
      let res;
      try {
        res = await fetch(
          'https://is.gd/create.php?format=simple&url=' + encodeURIComponent(url.href),
          { signal: AbortSignal.timeout(20000) }
        );
      } catch (err) {
        await ctx.reply('❌ Could not reach the is.gd service. Please try again later.');
        return;
      }
      const body = (await res.text()).trim();
      if (!res.ok || !/^https:\/\/is\.gd\/[A-Za-z0-9]+$/.test(body)) {
        await ctx.reply('❌ is.gd could not shorten that link' + (body ? ': ' + body.slice(0, 200) : '.') + ' The link may be blocked or invalid.');
        return;
      }
      await ctx.reply('🔗 *Short link*\n\nOriginal: ' + url.href + '\nShort: ' + body);
    } catch (err) {
      try { await ctx.reply('❌ Could not shorten that link.'); } catch (_) {}
    }
  },
};
