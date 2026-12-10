'use strict';
/**
 * ARIES MD — .ping
 * Latency via a Date.now() round-trip: send a message, measure the time
 * until the send resolves, then report it.
 */

module.exports = {
  name: 'ping',
  category: 'general',
  commands: ['ping'],
  aliases: {},
  description: 'Check bot latency.',
  execute: async (ctx) => {
    try {
      const start = Date.now();
      await ctx.reply('🏓 Pong!');
      const ms = Date.now() - start;
      await ctx.reply('🏓 *Pong!*\nLatency: ' + ms + ' ms');
    } catch (err) {
      try { await ctx.reply('❌ Ping failed. Please try again.'); } catch (_) {}
    }
  },
};
