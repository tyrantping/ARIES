'use strict';
/**
 * ARIES MD — .uptime
 */

function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(d + ' day' + (d === 1 ? '' : 's'));
  if (h) parts.push(h + ' hour' + (h === 1 ? '' : 's'));
  if (m) parts.push(m + ' minute' + (m === 1 ? '' : 's'));
  parts.push(sec + ' second' + (sec === 1 ? '' : 's'));
  return parts.join(', ');
}

module.exports = {
  name: 'uptime',
  category: 'general',
  commands: ['uptime'],
  aliases: {},
  description: 'Show how long the bot has been running.',
  execute: async (ctx) => {
    try {
      await ctx.reply('⏱️ *Uptime:* ' + fmtUptime(process.uptime() * 1000));
    } catch (err) {
      try { await ctx.reply('❌ Could not get uptime.'); } catch (_) {}
    }
  },
};
