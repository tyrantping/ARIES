'use strict';
/**
 * ARIES MD — .tagall [text]
 * Mentions every group member with a visible list. Checks: group chat,
 * sender admin, bot admin.
 */
function normJid(jid) { return String(jid || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, ''); }
function isAdminOf(meta, jid) {
  const n = normJid(jid);
  return (meta.participants || []).some((p) => normJid(p.id) === n && (p.admin === 'admin' || p.admin === 'superadmin'));
}
async function requireGroupAdmin(ctx) {
  if (!ctx.isGroup) { await ctx.reply('❌ This command only works in groups.'); return null; }
  let meta;
  try { meta = await ctx.sock.groupMetadata(ctx.chatId); } catch (_) { await ctx.reply('❌ I could not read this group\'s info. Please try again.'); return null; }
  if (!isAdminOf(meta, ctx.sender)) { await ctx.reply('❌ Only group admins can use this command.'); return null; }
  const me = ctx.sock && ctx.sock.user ? ctx.sock.user.id : '';
  if (!isAdminOf(meta, me)) { await ctx.reply('❌ I need to be a group admin to do that. Please make me an admin first.'); return null; }
  return meta;
}

module.exports = {
  name: 'tagall',
  category: 'group',
  commands: ['tagall'],
  aliases: {},
  description: 'Mention every group member. Usage: .tagall [message]',
  execute: async (ctx) => {
    try {
      const meta = await requireGroupAdmin(ctx);
      if (!meta) return;
      const participants = meta.participants || [];
      if (!participants.length) { await ctx.reply('❌ This group has no members I can mention.'); return; }
      const extra = (ctx.text || '').trim();
      const lines = ['📣 *' + (meta.subject || 'Group') + '*'];
      if (extra) lines.push('', extra, '');
      for (const p of participants) lines.push('@' + normJid(p.id));
      lines.push('', '👥 ' + participants.length + ' members');
      await ctx.sock.sendMessage(ctx.chatId, {
        text: lines.join('\n'),
        mentions: participants.map((p) => p.id),
      });
    } catch (err) {
      try { await ctx.reply('❌ Could not mention everyone. Please try again.'); } catch (_) {}
    }
  },
};
