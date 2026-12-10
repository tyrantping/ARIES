'use strict';
/**
 * ARIES MD — .alive
 */

function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(d + 'd');
  if (h) parts.push(h + 'h');
  if (m) parts.push(m + 'm');
  parts.push(sec + 's');
  return parts.join(' ');
}

module.exports = {
  name: 'alive',
  category: 'general',
  commands: ['alive'],
  aliases: {},
  description: 'Check that the bot is alive.',
  execute: async (ctx) => {
    try {
      const cfg = ctx.config || {};
      const name = cfg.BOT_NAME || 'ARIES MD';
      const version = cfg.version || '1.0.0';
      const prefix = ctx.prefix || cfg.PREFIX || '.';
      await ctx.reply(
        '♈ *' + name + '* is alive ✅\n\n' +
        'Version: ' + version + '\n' +
        'Uptime: ' + fmtUptime(process.uptime() * 1000) + '\n' +
        'Prefix: ' + prefix + '\n\n' +
        'Type ' + prefix + 'menu to see what I can do.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Alive check failed.'); } catch (_) {}
    }
  },
};
