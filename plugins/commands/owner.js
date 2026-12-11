'use strict';
/**
 * ARIES MD — .owner
 * Sends the owner as a WhatsApp contact card (vCard). The owner is the
 * effective owner: OWNER_NUMBER from the environment when set, otherwise
 * the auto-detected linked account (the person who linked the bot).
 * Never invents a number.
 */

module.exports = {
  name: 'owner',
  category: 'general',
  commands: ['owner'],
  aliases: {},
  description: 'Show the owner contact card.',
  execute: async (ctx) => {
    try {
      const cfg = ctx.config || {};
      let ownerNumber = '';
      let source = null;
      try {
        const { resolveEffectiveOwner } = require('../../auth/owner');
        const eff = resolveEffectiveOwner(cfg, ctx.db);
        if (eff) {
          ownerNumber = eff.digits;
          source = eff.source;
        }
      } catch (_) {}
      if (!ownerNumber) {
        ownerNumber = String(cfg.OWNER_NUMBER || process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
        if (ownerNumber) source = 'env';
      }
      const ownerName = cfg.OWNER_NAME || process.env.OWNER_NAME || 'ARIES MD Owner';

      if (!ownerNumber) {
        await ctx.reply(
          '♈ *' + (cfg.BOT_NAME || 'ARIES MD') + '*\n\n' +
          'No owner is known yet.\n' +
          'The owner is detected automatically when the bot is linked — ' +
          'link the bot first, or set OWNER_NUMBER on the host.\n' +
          'Your number as the bot sees it: ' + (ctx.sender || 'unknown')
        );
        return;
      }

      const vcard =
        'BEGIN:VCARD\n' +
        'VERSION:3.0\n' +
        'FN:' + ownerName + '\n' +
        'TEL;type=CELL;type=VOICE;waid=' + ownerNumber + ':+' + ownerNumber + '\n' +
        'END:VCARD';

      await ctx.sock.sendMessage(ctx.chatId, {
        contacts: {
          displayName: ownerName,
          contacts: [{ vcard }],
        },
      });
      // Diagnostics (1.0.4): so an owner mismatch is never a mystery again.
      // Shows the detected owner + source, YOUR number as the bot sees it,
      // and whether the two match.
      try {
        const permissions = require('../../lib/permissions');
        const match = permissions.matchOwner
          ? permissions.matchOwner(ctx.sender, cfg, ctx.db, ctx.sock, {
              fromMe: !!ctx.fromMe,
              altJids: [ctx.msg && ctx.msg.key && ctx.msg.key.participantAlt, ctx.msg && ctx.msg.key && ctx.msg.key.remoteJidAlt].filter(Boolean),
            })
          : { matched: permissions.isOwner(ctx.sender, cfg, ctx.db, ctx.sock), via: null };
        const eff = require('../../auth/owner').resolveEffectiveOwner(cfg, ctx.db);
        const lid = eff && eff.lid ? ` (LID ${eff.lid})` : '';
        const how = match.matched
          ? (match.via === 'phone'
            ? 'Matched by: phone number'
            : match.via === 'lid'
              ? 'Matched by: LID'
              : match.via === 'fromMe'
                ? 'Matched by: sent from your linked account (fromMe — any device, any chat)'
                : 'Matched by: owner identity')
          : 'Matched by: no match';
        await ctx.reply(
          '👑 *Owner check*\n' +
          'Owner: +' + ownerNumber + lid + ' — source: ' + (source || 'unknown') + '\n' +
          'You (as the bot sees you): ' + (ctx.sender || 'unknown') + (ctx.fromMe ? ' (fromMe — sent from the linked account)' : '') + '\n' +
          how + '\n' +
          (match.matched
            ? '✅ You match the owner — owner commands will work for you.'
            : '❌ You do NOT match the owner — owner commands will be denied. ' +
              'If you linked the bot, restart it so it re-detects the owner, or set OWNER_NUMBER to your number.')
        );
      } catch (_) {}
    } catch (err) {
      try {
        await ctx.reply('❌ Could not send the owner contact. Please try again.');
      } catch (_) {}
    }
  },
};
