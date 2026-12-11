'use strict';
/**
 * ARIES MD — .info
 * Bot and system information. All values come from the live process.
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
  name: 'info',
  category: 'general',
  commands: ['info'],
  aliases: { info: ['botinfo'] },
  description: 'Show bot and system information.',
  execute: async (ctx) => {
    try {
      const cfg = ctx.config || {};
      const mem = process.memoryUsage();
      const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';
      const botJid = ctx.sock && ctx.sock.user ? ctx.sock.user.id.split(':')[0] : '—';
      await ctx.reply(
        '♈ *' + (cfg.BOT_NAME || 'ARIES MD') + ' — Info*\n\n' +
        'Version: ' + (cfg.version || '1.0.6') + '\n' +
        'Prefix: ' + (ctx.prefix || cfg.PREFIX || '.') + '\n' +
        'Bot number: ' + botJid + '\n' +
        'Owner: ' + (cfg.OWNER_NUMBER || process.env.OWNER_NUMBER || 'not set') + '\n' +
        'Uptime: ' + fmtUptime(process.uptime() * 1000) + '\n\n' +
        '*System*\n' +
        'Node.js: ' + process.version + '\n' +
        'Platform: ' + process.platform + ' (' + process.arch + ')\n' +
        'Memory: ' + mb(mem.rss) + ' RSS, ' + mb(mem.heapUsed) + ' heap used\n' +
        'Chat: ' + (ctx.isGroup ? 'Group' : 'Private')
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not get bot info.'); } catch (_) {}
    }
  },
};
