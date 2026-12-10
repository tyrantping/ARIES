'use strict';
/**
 * ARIES MD — .groupinfo / .ginfo
 * Group subject, id, participant count, creation date and description.
 * Any member may use it (read-only); admin rights are not needed.
 */

module.exports = {
  name: 'groupinfo',
  category: 'group',
  commands: ['groupinfo'],
  aliases: { groupinfo: ['ginfo'] },
  description: 'Show group details. Usage: .groupinfo',
  execute: async (ctx) => {
    try {
      if (!ctx.isGroup) {
        await ctx.reply('❌ This command only works in groups.');
        return;
      }
      let meta;
      try {
        meta = await ctx.sock.groupMetadata(ctx.chatId);
      } catch (_) {
        await ctx.reply('❌ I could not read this group\'s info. Please try again.');
        return;
      }
      const participants = meta.participants || [];
      const admins = participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin');
      const created = meta.creation ? new Date(meta.creation * 1000) : null;
      const desc = meta.desc || meta.description || '';
      await ctx.reply(
        '👥 *' + (meta.subject || 'Group') + '*\n\n' +
        'ID: ' + (meta.id || ctx.chatId) + '\n' +
        'Members: ' + participants.length + ' (' + admins.length + ' admins)\n' +
        'Created: ' + (created ? created.toLocaleString() : 'unknown') + '\n' +
        'Announce-only: ' + (meta.announce ? 'yes' : 'no') + '\n' +
        'Restricted: ' + (meta.restrict ? 'yes' : 'no') +
        (desc ? '\n\n📝 ' + desc : '\n\n📝 No description set.')
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not get group info.'); } catch (_) {}
    }
  },
};
