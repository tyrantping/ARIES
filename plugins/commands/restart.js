'use strict';
/**
 * ARIES MD 1.0.16 — .restart (owner only).
 *
 * The bot restarts ITSELF, with no panel visit: the supervisor process
 * the panel is running never exits, this bot process closes WhatsApp
 * cleanly and exits with the intentional-restart code, and the
 * supervisor starts it again on whatever code is on disk. When it is
 * back on WhatsApp it DMs the owner "back online, version X".
 *
 * This command exists so the owner can PROVE the restart works on his
 * panel before trusting .update with it. Sessions, data, .env and the
 * saved .addkey key are files on disk and are untouched.
 *
 * See lib/selfRestart.js for the full design and the honest fallback
 * caveat for unsupervised processes.
 */

const selfRestart = require('../../lib/selfRestart');

function isOwner(ctx) {
  try {
    const permissions = require('../../lib/permissions');
    if (permissions.isOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock, { fromMe: !!ctx.fromMe })) return true;
  } catch (_) {}
  return false;
}

module.exports = {
  name: 'restart',
  category: 'owner',
  commands: ['restart'],
  aliases: {},
  description: 'Owner only. Restart the bot itself — no panel restart needed. It DMs you when it is back online.',
  ownerOnly: true,
  execute: async (ctx) => {
    if (!isOwner(ctx)) {
      await ctx.reply('❌ Only the bot owner can use this command.');
      return;
    }
    const supervised = selfRestart.isSupervised();
    await ctx.reply(
      '🔄 Restarting myself now.\n\n'
      + (supervised
        ? 'The supervisor is running, so I do not need the panel. '
        : 'Note: I am running without the supervisor this time, so I will spawn a replacement first — on some panels that child can still be stopped with the container. ')
      + 'Give me about 20–60 seconds. I will DM you "back online" with my version when I am connected again.\n\n'
      + 'Sessions, settings and your saved key stay exactly as they are.'
    );
    selfRestart.requestRestart({ reason: 'restart', sock: ctx.sock, delayMs: 2000 });
  },
};
