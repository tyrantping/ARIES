'use strict';
/**
 * ARIES MD — .help [command]
 * Shows help for one command, or a short index when no command is given.
 */

const HELP = {
  menu: 'Show the full ARIES MD menu.\nUsage: .menu',
  help: 'Show help for a command.\nUsage: .help [command]',
  ping: 'Check bot latency.\nUsage: .ping',
  alive: 'Check that the bot is alive and responding.\nUsage: .alive',
  info: 'Show bot and system information.\nUsage: .info',
  uptime: 'Show how long the bot has been running.\nUsage: .uptime',
  runtime: 'Show process uptime, memory use and platform.\nUsage: .runtime',
  owner: 'Show the owner contact card.\nUsage: .owner',
  settings: 'List all feature toggles and their on/off state.\nUsage: .settings',
  sticker: 'Turn a quoted image or short video into a sticker. Reply to the media with .sticker\nUsage: .sticker (reply to image/video)',
  toimage: 'Turn a quoted sticker back into an image. Reply to the sticker with .toimage\nUsage: .toimage (reply to sticker)',
  translate: 'Translate text with LibreTranslate.\nUsage: .translate <lang> <text>\nExample: .translate es Hello, how are you?',
  weather: 'Current weather for a city (Open-Meteo, no key needed).\nUsage: .weather <city>\nExample: .weather Nairobi',
  calc: 'Safe calculator (no eval). Supports + - * / % ^ and parentheses.\nUsage: .calc <expression>\nExample: .calc (12 + 8) * 3 / 2',
  shorturl: 'Shorten a link with is.gd.\nUsage: .shorturl <url>',
  instagram: 'Download an Instagram post/reel video.\nUsage: .instagram <url>',
  facebook: 'Download a Facebook video.\nUsage: .facebook <url>',
  tiktok: 'Download a TikTok video (no watermark when the source allows it).\nUsage: .tiktok <url>',
  youtube: 'Download a YouTube video or audio.\nUsage: .youtube <url>',
  mediafire: 'Download a MediaFire file from a direct or file-page link.\nUsage: .mediafire <url>',
  kick: 'Remove a member from the group (admins only, bot must be admin).\nUsage: .kick @user',
  add: 'Add a member by phone number (admins only, bot must be admin).\nUsage: .add <number>',
  promote: 'Make a member a group admin.\nUsage: .promote @user',
  demote: 'Remove admin rights from a member.\nUsage: .demote @user',
  tagall: 'Mention every group member.\nUsage: .tagall [message]',
  hidetag: 'Mention every group member without a visible list.\nUsage: .hidetag [message]',
  groupinfo: 'Show group subject, id, member count, creation date and description.\nUsage: .groupinfo',
  channelinfo: 'Show information about a WhatsApp channel.\nUsage: .channelinfo <channel link or id>',
  channeltools: 'List channel actions, or follow/unfollow a channel.\nUsage: .channeltools [follow|unfollow <link|id>]',
  ai: 'Chat with the AI assistant. Needs AI_API_KEY to be set on the host.\nUsage: .ai <text>\n.ai reset — clear this chat\'s history\n.ai on / .ai off — enable/disable AI in this chat\n.ai settings — show AI settings',
  imagine: 'Generate an image from a text prompt (needs an image-capable AI provider).\nUsage: .imagine <prompt>',
  summarize: 'Summarise quoted text or long text.\nUsage: .summarize (reply to a message) or .summarize <text>',
  richmenu: 'Send the Rich HTML menu card (with a plain-text menu as fallback).\nUsage: .richmenu',
  richvideo: 'Send a video preview card. The real video is always sent as native WhatsApp media below the card.\nUsage: .richvideo <url|title>',
  richplayer: 'Send an audio player preview card. Audio itself is sent natively.\nUsage: .richplayer',
  vv: 'Owner only. Reply to a view-once message with .vv to try downloading and forwarding its media.\nUsage: .vv (reply to a view-once message)',
  evolve: 'Owner only. Manage self-update proposals.\nUsage: .evolve status | generate <description> | updates | approve <id> | reject <id> | rollback <id>',
  outofview: 'Toggle delayed status viewing. Note: WhatsApp has no supported "invisible view" API — this only delays the read.\nUsage: .outofview on|off',
  autoview: 'Automatically view eligible statuses.\nUsage: .autoview on|off',
  autoreact: 'Automatically react to statuses.\nUsage: .autoreact on|off [emoji|random|emoji1,emoji2]',
  autodeletestatus: 'Auto-delete the bot\'s OWN statuses. It cannot delete other people\'s statuses.\nUsage: .autodeletestatus on|off',
  antidelete: 'Notify the owner with the cached copy when a message is deleted (only if the bot saw it first).\nUsage: .antidelete on|off',
  antiedit: 'Notify the owner of the original text when a message is edited (only if the bot saw it first).\nUsage: .antiedit on|off',
  viewoncewatch: 'Watch for your reply/reaction to a view-once message and report whether its media was recoverable.\nUsage: .viewoncewatch on|off',
  chatbot: 'Toggle the AI chatbot in chats.\nUsage: .chatbot on|off | group on|off | private on|off',
};

module.exports = {
  name: 'help',
  category: 'general',
  commands: ['help'],
  aliases: {},
  description: 'Show help for a command. Usage: .help [command]',
  execute: async (ctx) => {
    try {
      const prefix = ctx.prefix || (ctx.config && ctx.config.PREFIX) || '.';
      const target = (ctx.args && ctx.args[0] ? String(ctx.args[0]).toLowerCase() : '').replace(/^\./, '');
      if (!target) {
        await ctx.reply(
          '♈ *ARIES MD — Help*\n\n' +
          'Type ' + prefix + 'help <command> for details.\n' +
          'Example: ' + prefix + 'help sticker\n\n' +
          'Or type ' + prefix + 'menu to see every command grouped by category.'
        );
        return;
      }
      const text = HELP[target];
      if (!text) {
        await ctx.reply('❌ No help found for "' + target + '". Try ' + prefix + 'menu to see all commands.');
        return;
      }
      await ctx.reply('♈ *' + prefix + target + '*\n\n' + text);
    } catch (err) {
      try { await ctx.reply('❌ Could not show help. Please try again.'); } catch (_) {}
    }
  },
};
