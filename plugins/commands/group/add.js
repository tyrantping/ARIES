'use strict';
/**
 * ARIES MD — .add <number>
 * Adds a member by phone number. Checks first: group chat, sender is a
 * group admin, bot is a group admin (via sock.groupMetadata).
 * Note: WhatsApp only lets a bot add someone who allows it and whose
 * privacy settings permit group adds; a failure is reported honestly.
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
  name: 'add',
  category: 'group',
  commands: ['add'],
  aliases: {},
  description: 'Add a member by phone number. Usage: .add <number>',
  execute: async (ctx) => {
    try {
      const meta = await requireGroupAdmin(ctx);
      if (!meta) return;
      const digits = String((ctx.args && ctx.args[0]) || '').replace(/[^0-9]/g, '');
      if (!digits || digits.length < 7) { await ctx.reply('❌ Give a phone number to add.\nUsage: .add 254712345678'); return; }
      const jid = digits + '@s.whatsapp.net';
      if ((meta.participants || []).some((p) => normJid(p.id) === digits)) {
        await ctx.reply('ℹ️ That number is already in this group.');
        return;
      }
      const res = await ctx.sock.groupParticipantsUpdate(ctx.chatId, [jid], 'add');
      const entry = Array.isArray(res) ? res[0] : null;
      const status = entry && (entry.status || entry.attrs && entry.attrs.status);
      if (status && status !== '200' && status !== 200) {
        await ctx.reply('❌ WhatsApp did not add +' + digits + ' (status ' + status + '). Their privacy settings may block group adds, or the number may not be on WhatsApp.');
        return;
      }
      await ctx.reply('✅ Added +' + digits + ' to the group.');
    } catch (err) {
      try { await ctx.reply('❌ Could not add that number. Their privacy settings may block group adds, or the number may not be on WhatsApp.'); } catch (_) {}
    }
  },
};
