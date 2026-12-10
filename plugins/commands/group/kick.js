'use strict';
/**
 * ARIES MD — .kick @user
 * Removes a member from the group. Checks first: group chat, sender is a
 * group admin, bot is a group admin (via sock.groupMetadata).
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
function resolveTargets(ctx) {
  const out = [];
  try {
    const m = ctx.msg && ctx.msg.message;
    const info = (m && m.extendedTextMessage && m.extendedTextMessage.contextInfo) || (m && m.imageMessage && m.imageMessage.contextInfo) || (m && m.videoMessage && m.videoMessage.contextInfo);
    if (info && Array.isArray(info.mentionedJid)) for (const j of info.mentionedJid) out.push(j);
  } catch (_) {}
  for (const a of ctx.args || []) {
    const digits = String(a).replace(/[^0-9]/g, '');
    if (digits.length >= 7 && !out.some((j) => normJid(j) === digits)) out.push(digits + '@s.whatsapp.net');
  }
  return out;
}

module.exports = {
  name: 'kick',
  category: 'group',
  commands: ['kick'],
  aliases: {},
  description: 'Remove a member from the group. Usage: .kick @user',
  execute: async (ctx) => {
    try {
      const meta = await requireGroupAdmin(ctx);
      if (!meta) return;
      const targets = resolveTargets(ctx);
      if (!targets.length) { await ctx.reply('❌ Mention the member to remove.\nUsage: .kick @user'); return; }
      const me = normJid(ctx.sock.user.id);
      const clean = targets.filter((t) => normJid(t) !== me);
      if (!clean.length) { await ctx.reply('❌ I cannot remove myself.'); return; }
      const owners = clean.filter((t) => {
        const p = (meta.participants || []).find((x) => normJid(x.id) === normJid(t));
        return p && p.admin === 'superadmin';
      });
      if (owners.length) { await ctx.reply('❌ I cannot remove the group creator.'); return; }
      await ctx.sock.groupParticipantsUpdate(ctx.chatId, clean, 'remove');
      await ctx.reply('✅ Removed ' + clean.length + ' member' + (clean.length === 1 ? '' : 's') + ' from the group.');
    } catch (err) {
      try { await ctx.reply('❌ Could not remove that member. They may have left already, or WhatsApp rejected the action.'); } catch (_) {}
    }
  },
};
