'use strict';
/**
 * ARIES MD — .menu
 * Text menu: branding, version, uptime, owner, prefix, connection status,
 * commands grouped by category. Pure text — works on every client.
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
  name: 'menu',
  category: 'general',
  commands: ['menu'],
  aliases: { menu: ['allmenu'] },
  description: 'Show the ARIES MD command menu.',
  execute: async (ctx) => {
    try {
      const cfg = ctx.config || {};
      const name = cfg.BOT_NAME || 'ARIES MD';
      const version = cfg.version || '1.0.0';
      const prefix = ctx.prefix || cfg.PREFIX || '.';
      const owner = cfg.OWNER_NUMBER || process.env.OWNER_NUMBER || 'not set';
      const uptime = fmtUptime(process.uptime() * 1000);
      const connected = ctx.sock && ctx.sock.user ? 'Connected' : 'Unknown';
      const me = ctx.sock && ctx.sock.user ? ctx.sock.user.id.split(':')[0] : '—';

      const lines = [
        '♈ *' + name + '*',
        '╭─────────────────',
        '│ Version : ' + version,
        '│ Prefix  : ' + prefix,
        '│ Uptime  : ' + uptime,
        '│ Status  : ' + connected,
        '│ Bot No. : ' + me,
        '│ Owner   : ' + owner,
        '╰─────────────────',
        '',
        '╭─ *GENERAL*',
        '│ ' + prefix + 'menu — this menu',
        '│ ' + prefix + 'help [command] — help',
        '│ ' + prefix + 'ping — latency check',
        '│ ' + prefix + 'alive — bot is alive',
        '│ ' + prefix + 'info — bot & system info',
        '│ ' + prefix + 'uptime — bot uptime',
        '│ ' + prefix + 'runtime — process stats',
        '│ ' + prefix + 'owner — owner contact',
        '│ ' + prefix + 'settings — toggle states',
        '│ ' + prefix + 'sticker — image/video to sticker',
        '│ ' + prefix + 'toimage — sticker to image',
        '│ ' + prefix + 'translate <lang> <text>',
        '│ ' + prefix + 'weather <city>',
        '│ ' + prefix + 'calc <expression>',
        '│ ' + prefix + 'shorturl <url>',
        '╰─────────────────',
        '',
        '╭─ *DOWNLOAD*',
        '│ ' + prefix + 'instagram <url>',
        '│ ' + prefix + 'facebook <url>',
        '│ ' + prefix + 'tiktok <url>',
        '│ ' + prefix + 'youtube <url>',
        '│ ' + prefix + 'mediafire <url>',
        '╰─────────────────',
        '',
        '╭─ *GROUP* (admins only)',
        '│ ' + prefix + 'kick @user — remove member',
        '│ ' + prefix + 'add <number> — add member',
        '│ ' + prefix + 'promote @user',
        '│ ' + prefix + 'demote @user',
        '│ ' + prefix + 'tagall [text] — mention all',
        '│ ' + prefix + 'hidetag [text] — hidden mention',
        '│ ' + prefix + 'groupinfo — group details',
        '╰─────────────────',
        '',
        '╭─ *CHANNEL*',
        '│ ' + prefix + 'channelinfo <link|id>',
        '│ ' + prefix + 'channeltools [follow|unfollow]',
        '╰─────────────────',
        '',
        '╭─ *AI*',
        '│ ' + prefix + 'ai <text> — chat with AI',
        '│ ' + prefix + 'ai on|off|reset|settings',
        '│ ' + prefix + 'imagine <prompt>',
        '│ ' + prefix + 'summarize — summarise quoted text',
        '╰─────────────────',
        '',
        '╭─ *RICH HTML*',
        '│ ' + prefix + 'richmenu — Rich HTML menu card',
        '│ ' + prefix + 'richvideo <url|title>',
        '│ ' + prefix + 'richplayer — audio player card',
        '╰─────────────────',
        '',
        '╭─ *STATUS / PRIVACY*',
        '│ ' + prefix + 'outofview on|off',
        '│ ' + prefix + 'autoview on|off',
        '│ ' + prefix + 'autoreact on|off [emoji]',
        '│ ' + prefix + 'autodeletestatus on|off',
        '│ ' + prefix + 'antidelete on|off',
        '│ ' + prefix + 'antiedit on|off',
        '│ ' + prefix + 'viewoncewatch on|off',
        '│ ' + prefix + 'chatbot on|off',
        '╰─────────────────',
        '',
        '╭─ *OWNER*',
        '│ ' + prefix + 'vv — retrieve quoted view-once media',
        '│ ' + prefix + 'evolve status — update proposals',
        '╰─────────────────',
        '',
        'Type ' + prefix + 'help <command> for details on a command.',
      ];
      await ctx.reply(lines.join('\n'));
    } catch (err) {
      try { await ctx.reply('❌ Could not build the menu. Please try again.'); } catch (_) {}
      if (ctx.logger && typeof ctx.logger.error === 'function') ctx.logger.error(err);
    }
  },
};
