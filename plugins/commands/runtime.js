'use strict';
/**
 * ARIES MD — .runtime
 * Process uptime, memory use and platform, straight from process.*.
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
  name: 'runtime',
  category: 'general',
  commands: ['runtime'],
  aliases: {},
  description: 'Show process uptime, memory and platform.',
  execute: async (ctx) => {
    try {
      const mem = process.memoryUsage();
      const mb = (n) => (n / 1024 / 1024).toFixed(2) + ' MB';
      await ctx.reply(
        '⚙️ *Runtime*\n\n' +
        'Uptime: ' + fmtUptime(process.uptime() * 1000) + '\n' +
        'Node.js: ' + process.version + '\n' +
        'Platform: ' + process.platform + ' / ' + process.arch + '\n' +
        'PID: ' + process.pid + '\n\n' +
        'Memory\n' +
        'RSS: ' + mb(mem.rss) + '\n' +
        'Heap total: ' + mb(mem.heapTotal) + '\n' +
        'Heap used: ' + mb(mem.heapUsed) + '\n' +
        'External: ' + mb(mem.external)
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not get runtime stats.'); } catch (_) {}
    }
  },
};
