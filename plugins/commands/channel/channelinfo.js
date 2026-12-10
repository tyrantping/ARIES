'use strict';
/**
 * ARIES MD — .channelinfo <link|id> / .cinfo
 * Shows metadata for a WhatsApp channel (newsletter).
 *
 * Only the Baileys newsletter API verified against the installed
 * Baileys 7.2.0 package is used: sock.newsletterMetadata('jid', id)
 * (lib/Socket/newsletter.js) — checked with typeof. If the method does
 * not exist in the installed Baileys version, the reply says so honestly
 * instead of inventing a method or fake data.
 */

function extractNewsletterId(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  // Raw newsletter JID, e.g. 1203630...@newsletter
  if (/@newsletter$/.test(raw)) return raw;
  // Channel invite link: https://whatsapp.com/channel/<id>
  const m = raw.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
  if (m) return m[1] + '@newsletter';
  // Bare numeric id
  if (/^\d{10,}$/.test(raw)) return raw + '@newsletter';
  return null;
}

module.exports = {
  name: 'channelinfo',
  category: 'channel',
  commands: ['channelinfo'],
  aliases: { channelinfo: ['cinfo'] },
  description: 'Show information about a WhatsApp channel. Usage: .channelinfo <link|id>',
  execute: async (ctx) => {
    try {
      const input = ((ctx.args && ctx.args[0]) || '').trim();
      if (!input) {
        await ctx.reply(
          '❌ Usage: .channelinfo <channel link or id>\n' +
          'Example: .channelinfo https://whatsapp.com/channel/…'
        );
        return;
      }
      const id = extractNewsletterId(input);
      if (!id) {
        await ctx.reply('❌ I could not understand that channel link or id. Send a whatsapp.com/channel/… link or a channel id.');
        return;
      }
      if (!ctx.sock || typeof ctx.sock.newsletterMetadata !== 'function') {
        await ctx.reply(
          '❌ Channel metadata API is not available in this Baileys version.\n' +
          'The installed Baileys build does not expose sock.newsletterMetadata, so I cannot fetch channel details. ' +
          'Channel id seen: ' + id
        );
        return;
      }
      let meta;
      try {
        meta = await ctx.sock.newsletterMetadata('jid', id);
      } catch (err) {
        await ctx.reply('❌ Could not fetch that channel. It may not exist, may be private, or the request was rejected.');
        return;
      }
      if (!meta) {
        await ctx.reply('❌ No channel data came back for ' + id + '.');
        return;
      }
      const name = meta.name || meta.subject || 'Unknown channel';
      const desc = meta.description || meta.desc || '';
      const subs = meta.subscribers ?? meta.subscriberCount ?? meta.followers;
      const verified = meta.verified ? 'Yes' : 'No';
      const created = meta.creation ? new Date(meta.creation * 1000).toLocaleString() : 'unknown';
      await ctx.reply(
        '📢 *' + name + '*\n\n' +
        'ID: ' + (meta.id || id) + '\n' +
        'Followers: ' + (subs !== undefined && subs !== null ? String(subs) : 'unknown') + '\n' +
        'Verified: ' + verified + '\n' +
        'Created: ' + created +
        (desc ? '\n\n📝 ' + desc : '')
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not get channel info.'); } catch (_) {}
    }
  },
};
