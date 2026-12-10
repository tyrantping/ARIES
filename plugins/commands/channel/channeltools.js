'use strict';
/**
 * ARIES MD — .channeltools [follow|unfollow <link|id>] / .ctools
 * Lists the supported channel actions, and follows/unfollows a channel
 * ONLY through Baileys methods that actually exist on the socket
 * (sock.newsletterFollow / sock.newsletterUnfollow, checked with typeof).
 * If a method does not exist in the installed Baileys version, the reply
 * says the action is unsupported instead of inventing a call.
 *
 * NOTE: node_modules was not installed when this plugin was written, so
 * the newsletter method names could NOT be verified against the installed
 * Baileys 7.2.0 package. Every call site is guarded by a typeof check.
 */

function extractNewsletterId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  if (/@newsletter$/.test(raw)) return raw;
  const m = raw.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
  if (m) return m[1] + '@newsletter';
  if (/^\d{10,}$/.test(raw)) return raw + '@newsletter';
  return null;
}

const ACTIONS_TEXT =
  '📢 *ARIES MD — Channel Tools*\n\n' +
  'Supported actions (only where this Baileys version provides them):\n' +
  '• .channelinfo <link|id> — channel details\n' +
  '• .channeltools follow <link|id> — follow a channel\n' +
  '• .channeltools unfollow <link|id> — unfollow a channel\n\n' +
  'If an action is not available in this Baileys version, I will tell you\n' +
  'instead of pretending it worked.';

module.exports = {
  name: 'channeltools',
  category: 'channel',
  commands: ['channeltools'],
  aliases: { channeltools: ['ctools'] },
  description: 'Channel actions: follow/unfollow (only via supported Baileys methods). Usage: .channeltools [follow|unfollow <link|id>]',
  execute: async (ctx) => {
    try {
      const args = ctx.args || [];
      const action = (args[0] || '').toLowerCase();
      if (!action) {
        await ctx.reply(ACTIONS_TEXT);
        return;
      }
      if (action !== 'follow' && action !== 'unfollow') {
        await ctx.reply('❌ Unknown channel action "' + action + '".\n\n' + ACTIONS_TEXT);
        return;
      }
      const id = extractNewsletterId(args[1] || '');
      if (!id) {
        await ctx.reply('❌ Give a channel link or id.\nUsage: .channeltools ' + action + ' https://whatsapp.com/channel/…');
        return;
      }
      const method = action === 'follow' ? 'newsletterFollow' : 'newsletterUnfollow';
      if (!ctx.sock || typeof ctx.sock[method] !== 'function') {
        await ctx.reply(
          '❌ ' + (action === 'follow' ? 'Follow' : 'Unfollow') + ' is not supported by this Baileys version.\n' +
          'The installed build does not expose sock.' + method + ', so I cannot ' + action + ' ' + id + '.\n' +
          'You can still follow/unfollow the channel from the WhatsApp app.'
        );
        return;
      }
      try {
        await ctx.sock[method](id);
      } catch (err) {
        await ctx.reply('❌ WhatsApp rejected the ' + action + ' request for ' + id + '. The channel may not exist or may not allow it.');
        return;
      }
      await ctx.reply('✅ ' + (action === 'follow' ? 'Followed' : 'Unfollowed') + ' channel ' + id + '.');
    } catch (err) {
      try { await ctx.reply('❌ Channel action failed. Please try again.'); } catch (_) {}
    }
  },
};
