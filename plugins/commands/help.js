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
  autoview: 'Automatically view statuses from all contacts or your private selected list.\nUsage: .autoview on|off|all|select; .addview number; .delview number; .listview',
  autoreact: 'Automatically react to statuses with configurable ALMEER/default/custom emoji modes.\nUsage: .autoreact on|off; .autoreact on almeer|almeer1|mid1|mid2|mid3|mid4|mid5|mid6|emoji|random|emoji,emoji (mid1-mid6 push the small ALMEER design right into the empty space, calibrated to stay on one line; choose the spacer count with mid1:5, 0-30 — if WhatsApp wraps the name to the next line the number is too big, lower it, too far left raise it; mid5/mid6 always take width; add your own name after the mode, e.g. .autoreact on mid1:5 ✧ᴀʟᴍᴇᴇʀ✧, and it is kept exactly as written); .reactmode default|normal|multiple|almeer|almeer1|mid1-mid6|custom; .setreact emoji; .addreact emoji; .listreact; .reactscope all|select',
  autodeletestatus: 'Auto-delete the bot\'s OWN statuses. It cannot delete other people\'s statuses.\nUsage: .autodeletestatus on|off',
  antidelete: 'Notify the owner with the cached copy when a message is deleted (only if the bot saw it first).\nUsage: .antidelete on|off',
  antiedit: 'Notify the owner of the original text when a message is edited (only if the bot saw it first).\nUsage: .antiedit on|off',
  viewoncewatch: 'Watch for your reply/reaction to a view-once message and report whether its media was recoverable.\nUsage: .viewoncewatch on|off',
  chatbot: 'Toggle the AI chatbot in chats.\nUsage: .chatbot on|off | group on|off | private on|off',  lab: 'Owner only. ARIES MD LAB (1.0.14): every live test and the capture state.\nUsage: .lab',
  groupstatus: 'Owner only, in a group. Post a group status.\nUsage: .groupstatus <text>  |  .groupstatus image [caption]',
  mentionstatus: 'Owner only. Status that mentions a person, or this group when run in a group with no number. Audience is you plus at most that number.\nUsage: .mentionstatus [number]',
  imagepoll: 'Owner only. Poll whose options are pictures.\nUsage: .imagepoll',
  eventtest: 'Owner only. Test event tomorrow in Nairobi with a video call link.\nUsage: .eventtest',
  waveart: 'Owner only. 3-second voice note with designed waveform bars.\nUsage: .waveart',
  statustest: 'Owner only. color|audio post a status to you only (add one test number to include a second phone); poll is a labelled experiment; question/addyours are capture-first and post nothing fake.\nUsage: .statustest color|audio|poll|question|addyours [number] [text]',
  covertest: 'Owner only. Real 1-page PDF with an ALMEER cover thumbnail.\nUsage: .covertest',
  tagtest: 'Owner only, in a group. Set your OWN member tag (max 30 characters).\nUsage: .tagtest [text]  |  .tagtest clear',
  cardtest: 'Owner only. Swipeable carousel cards (business shape - may not render on a personal account).\nUsage: .cardtest',
  copytest: 'Owner only. Copy-button card (business shape - may not render).\nUsage: .copytest [text]',
  albumtest: 'Owner only. Three pictures sent as one album.\nUsage: .albumtest',
  labcapture: 'Owner only. Record the real shape of incoming special messages (in memory only, secrets stripped, off by default).\nUsage: .labcapture on|off|show [n]|clear',
  calldiag: 'Owner only. Can this host really do WhatsApp voice calls? Voip/native module, key, allowlist, last call events, and the UDP limit.\nUsage: .calldiag',
  addkey: 'Owner only, private chat only. Validate and save a Groq key (gsk_..., not Grok/xAI) for the AI call receptionist. A wrong or refused key is never saved. The message is deleted for everyone and the key is never shown or logged.\nUsage: .addkey <key> | status | remove',
  callallow: 'Owner only. The only numbers the call assistant may answer. Everyone else rings on your phone like normal.\nUsage: .callallow 2547XXXXXXXX | list | remove 2547XXXXXXXX',
  callassistant: 'Owner only. Voice and video call assistant (ALMEER logo, no camera): voicemail, or an AI receptionist with a validated Groq key. Your phone rings first (default 3s); answer it yourself and the bot stands down. Outgoing calls never touched.\nUsage: .callassistant on|off|status|delay <0-30>',
  restart: 'Owner only. Restart the bot itself, no panel visit. It DMs you back online with its version.\nUsage: .restart',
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
